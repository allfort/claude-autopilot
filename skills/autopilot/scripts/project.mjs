#!/usr/bin/env node
// プロジェクトの割り出しと、設定の重ね合わせ。スクリプトと hook が共有する。
// キーは origin の owner/repo を owner-repo にしたもの。知識は <スキル>/projects/<キー>/ に置く。
// 設定は defaults.json に projects/<キー>/config.json を重ねる（項目ごとに上書き。gates、deny、allow は丸ごと置き換わる）。
//
// 使い方（カレントディレクトリは、使うプロジェクトの checkout か worktree）:
//   node project.mjs key            キーを出す
//   node project.mjs dir            知識のディレクトリを出す（ないときも出す）
//   node project.mjs exists         知識のディレクトリに config.json があれば 0、なければ 1
//   node project.mjs config         重ねた設定を JSON で出す（base は既定のブランチに解決する）
//   node project.mjs gate <名前>     関所の定義を JSON で出す（max_rounds と timeout は既定で埋める）
//   node project.mjs gate-names     関所の名前を並べた順に1行ずつ出す
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const SKILL_ROOT = path.dirname(path.dirname(fs.realpathSync(fileURLToPath(import.meta.url))));
const NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const GATE_KEYS = ['kind', 'max_rounds', 'name', 'paths', 'prompt', 'rules', 'run', 'timeout'];
const CONFIG_KEYS = ['$schema', 'allow', 'base', 'deny', 'gates', 'limit', 'max_rounds', 'timeout'];

// --- 決まり（副作用のない関数。test/project.test.mjs で確かめる） ---

// origin の URL から owner-repo を作る。読めなければ null
export function keyFromUrl(url) {
  const s = String(url ?? '').trim().replace(/\/+$/, '').replace(/\.git$/, '');
  const m = s.match(/^(?:[a-z+]+:\/\/)?(?:[^@/]+@)?[^/:]+(?::\d+)?[/:](.+)$/i);
  if (!m) return null;
  const parts = m[1].split('/').filter(Boolean);
  if (parts.length < 2) return null;
  const key = parts.slice(-2).join('-').replace(/[^A-Za-z0-9._-]/g, '-');
  return key || null;
}

export function merge(defaults, project) {
  const out = { ...defaults };
  for (const [k, v] of Object.entries(project ?? {})) if (k !== '$schema') out[k] = v;
  return out;
}

// 設定の問題を、理由の一覧で返す
export function problems(config) {
  const out = [];
  const extra = Object.keys(config).filter((k) => !CONFIG_KEYS.includes(k));
  if (extra.length) out.push(`決めた項目（${CONFIG_KEYS.join('、')}）のほかがある: ${extra.join(', ')}`);
  if (config.base !== null && config.base !== undefined && (typeof config.base !== 'string' || !config.base)) out.push('base はブランチの名前か null にする');
  for (const k of ['limit', 'max_rounds', 'timeout']) {
    if (!Number.isInteger(config[k]) || config[k] < 1) out.push(`${k} は 1 以上の整数にする`);
  }
  if (!Array.isArray(config.gates) || config.gates.length === 0) out.push('gates は関所を1つ以上並べた配列にする');
  const seen = new Set();
  for (const g of Array.isArray(config.gates) ? config.gates : []) {
    if (g === null || typeof g !== 'object' || Array.isArray(g)) {
      out.push(`関所はオブジェクトにする: ${JSON.stringify(g)}`);
      continue;
    }
    const name = g.name;
    const ex = Object.keys(g).filter((k) => !GATE_KEYS.includes(k));
    if (ex.length) out.push(`${name}: 決めた項目（${GATE_KEYS.join('、')}）のほかがある: ${ex.join(', ')}`);
    if (typeof name !== 'string' || !NAME.test(name)) out.push(`関所の name は小文字の英数字と - にする: ${name}`);
    else if (seen.has(name)) out.push(`関所の name が重なる: ${name}`);
    seen.add(name);
    if (g.kind !== 'pass' && g.kind !== 'findings') out.push(`${name}: kind は pass か findings にする`);
    if (typeof g.run !== 'string' || !g.run.trim()) out.push(`${name}: run はコマンドの文字列にする`);
    for (const k of ['paths', 'rules']) {
      if (g[k] !== undefined && (!Array.isArray(g[k]) || g[k].length === 0 || g[k].some((p) => typeof p !== 'string' || !relative(p)))) {
        out.push(`${name}: ${k} はリポジトリの中の相対パスを1つ以上並べた配列にする`);
      }
    }
    if (g.kind === 'pass' && (g.rules !== undefined || g.prompt !== undefined)) out.push(`${name}: rules と prompt は findings の関所にだけ書く`);
    if (g.prompt !== undefined && (typeof g.prompt !== 'string' || !relative(g.prompt))) out.push(`${name}: prompt は知識のディレクトリの中の相対パスにする`);
    for (const k of ['max_rounds', 'timeout']) {
      if (g[k] !== undefined && (!Number.isInteger(g[k]) || g[k] < 1)) out.push(`${name}: ${k} は 1 以上の整数にする`);
    }
  }
  if (!Array.isArray(config.deny) || config.deny.some((d) => !d || typeof d.pattern !== 'string' || !d.pattern || (d.reason !== undefined && typeof d.reason !== 'string'))) {
    out.push('deny は { pattern, reason } を並べた配列にする（pattern は正規表現の文字列）');
  } else {
    for (const d of config.deny) {
      try {
        new RegExp(d.pattern);
      } catch {
        out.push(`deny の pattern が正規表現として読めない: ${d.pattern}`);
      }
    }
  }
  if (!Array.isArray(config.allow) || config.allow.some((a) => typeof a !== 'string' || !a.trim())) out.push('allow はコマンドの前置きを並べた配列にする');
  return out;
}

function relative(p) {
  return p && !p.startsWith('/') && !p.split('/').includes('..');
}

// 関所の定義を、既定で埋めた形にする
export function gateOf(config, name) {
  const g = config.gates.find((x) => x.name === name);
  if (!g) return null;
  return { max_rounds: config.max_rounds, timeout: config.timeout, ...g };
}

// 関所の定義の指紋。定義が変わったら、前の通過の記録を使わない
export function gateHash(gate) {
  const stable = JSON.stringify(Object.keys(gate).sort().map((k) => [k, gate[k]]));
  return crypto.createHash('sha256').update(stable).digest('hex').slice(0, 16);
}

// --- git と、ファイルを読むもの ---

function git(args, cwd) {
  try {
    return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return null;
  }
}

// AUTOPILOT_PROJECT_KEY と AUTOPILOT_PROJECTS_DIR は、テストと、origin のないリポジトリのためのもの
export function keyOf(cwd = process.cwd()) {
  if (process.env.AUTOPILOT_PROJECT_KEY) return process.env.AUTOPILOT_PROJECT_KEY;
  const url = git(['remote', 'get-url', 'origin'], cwd);
  if (!url) throw new Error('origin がない。git remote add origin で足すか、知識のキーを決めてから使う');
  const key = keyFromUrl(url);
  if (!key) throw new Error(`origin の URL から owner/repo を読めない: ${url}`);
  return key;
}

export function dirOf(cwd = process.cwd()) {
  return path.join(process.env.AUTOPILOT_PROJECTS_DIR || path.join(SKILL_ROOT, 'projects'), keyOf(cwd));
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    throw new Error(`JSON を読めない: ${file}: ${e.message}`);
  }
}

export function baseOf(cwd, configured) {
  if (configured) return configured;
  const head = git(['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'], cwd);
  if (head?.startsWith('origin/')) return head.slice('origin/'.length);
  return 'main';
}

export function loadConfig(cwd = process.cwd()) {
  const defaults = readJson(path.join(SKILL_ROOT, 'defaults.json'));
  const dir = dirOf(cwd);
  const file = path.join(dir, 'config.json');
  const project = fs.existsSync(file) ? readJson(file) : {};
  const config = merge(defaults, project);
  const errs = problems(config);
  if (errs.length) throw new Error(`設定が正しくない（${file}）:\n${errs.map((x) => `- ${x}`).join('\n')}`);
  return { ...config, base: baseOf(cwd, config.base), key: path.basename(dir), dir };
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [cmd, arg] = process.argv.slice(2);
  try {
    if (cmd === 'key') console.log(keyOf());
    else if (cmd === 'dir') console.log(dirOf());
    else if (cmd === 'exists') process.exit(fs.existsSync(path.join(dirOf(), 'config.json')) ? 0 : 1);
    else if (cmd === 'config') console.log(JSON.stringify(loadConfig(), null, 2));
    else if (cmd === 'gate-names') console.log(loadConfig().gates.map((g) => g.name).join('\n'));
    else if (cmd === 'gate' && arg) {
      const g = gateOf(loadConfig(), arg);
      if (!g) throw new Error(`関所がない: ${arg}`);
      console.log(JSON.stringify({ ...g, hash: gateHash(g) }));
    } else throw new Error('使い方: project.mjs key | dir | exists | config | gate-names | gate <名前>');
  } catch (e) {
    console.error(`autopilot: ${e.message}`);
    process.exit(1);
  }
}
