#!/usr/bin/env node
// プロジェクトの割り出しと、設定と作業員のワークフロー（worker.yml）の読み込み。スクリプトと hook が共有する。
// キーは origin の owner/repo を owner-repo にしたもの。知識は <スキル>/projects/<キー>/ に置く。
// 設定は defaults.json に projects/<キー>/config.json を重ねる（項目ごとに上書き）。
// 作業員の手順は projects/<キー>/worker.yml に、GitHub Actions の steps のように書く（既定の段はない）。
//
// 使い方（カレントディレクトリは、使うプロジェクトの checkout か worktree）:
//   node project.mjs key            キーを出す
//   node project.mjs dir            知識のディレクトリを出す（ないときも出す）
//   node project.mjs exists         知識のディレクトリに worker.yml があれば 0、なければ 1
//   node project.mjs config         重ねた設定を JSON で出す（base は既定のブランチに解決する）
//   node project.mjs workflow       worker.yml を確かめ、段を整えた JSON で出す
//   node project.mjs step <id>      段を1つ、整えた JSON で出す（検査の段には指紋 hash を足す）
//   node project.mjs checks-before <id>   その段より前の検査の段の id を、1行ずつ出す
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { load as loadYaml } from './vendor/js-yaml.mjs';

export const SKILL_ROOT = path.dirname(path.dirname(fs.realpathSync(fileURLToPath(import.meta.url))));
const ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const CONFIG_KEYS = ['$schema', 'allow', 'base', 'deny', 'limit', 'max_rounds', 'timeout'];
const COMMON = ['id', 'name'];
const CHECK = ['paths', 'on-fix', 'max-rounds', 'timeout-minutes'];
const STEP_KEYS = {
  prompt: [...COMMON, 'prompt', 'if'],
  run: [...COMMON, 'run', ...CHECK],
  'autopilot/review': [...COMMON, 'uses', 'with', ...CHECK],
  'autopilot/open-pr': [...COMMON, 'uses'],
};
const REVIEW_WITH = ['reviewer', 'run', 'rules', 'focus', 'focus-file'];
export const USES = ['autopilot/review', 'autopilot/open-pr'];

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

function relative(p) {
  return typeof p === 'string' && p !== '' && !p.startsWith('/') && !p.split('/').includes('..');
}

// 設定の問題を、理由の一覧で返す
export function configProblems(config) {
  const out = [];
  const extra = Object.keys(config).filter((k) => !CONFIG_KEYS.includes(k));
  if (extra.length) out.push(`決めた項目（${CONFIG_KEYS.join('、')}）のほかがある: ${extra.join(', ')}（作業員の手順は worker.yml に書く）`);
  if (config.base !== null && config.base !== undefined && (typeof config.base !== 'string' || !config.base)) out.push('base はブランチの名前か null にする');
  for (const k of ['limit', 'max_rounds', 'timeout']) {
    if (!Number.isInteger(config[k]) || config[k] < 1) out.push(`${k} は 1 以上の整数にする`);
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

// 段の種類。prompt、run、autopilot/review、autopilot/open-pr のどれか。決まらなければ null
export function kindOf(step) {
  const has = ['prompt', 'run', 'uses'].filter((k) => step[k] !== undefined);
  if (has.length !== 1) return null;
  if (has[0] === 'uses') return USES.includes(step.uses) ? step.uses : null;
  return has[0];
}

export const isCheck = (kind) => kind === 'run' || kind === 'autopilot/review';

// ワークフローの問題を、理由の一覧で返す
export function workflowProblems(wf) {
  if (wf === null || typeof wf !== 'object' || Array.isArray(wf)) return ['worker.yml は name と steps を持つ対応表にする'];
  const out = [];
  const extra = Object.keys(wf).filter((k) => !['name', 'steps'].includes(k));
  if (extra.length) out.push(`worker.yml に決めた項目（name、steps）のほかがある: ${extra.join(', ')}`);
  if (!Array.isArray(wf.steps) || wf.steps.length === 0) return [...out, 'steps は段を1つ以上並べた配列にする'];
  const seen = [];
  wf.steps.forEach((s, i) => {
    const at = `steps[${i}]${s?.id ? `（${s.id}）` : ''}`;
    if (s === null || typeof s !== 'object' || Array.isArray(s)) {
      out.push(`${at}: 段は対応表にする`);
      return;
    }
    if (typeof s.id !== 'string' || !ID.test(s.id)) out.push(`${at}: id は小文字の英数字と - にする`);
    else if (seen.includes(s.id)) out.push(`${at}: id が重なる`);
    if (s.name !== undefined && (typeof s.name !== 'string' || !s.name.trim())) out.push(`${at}: name は文字列にする`);
    const kind = kindOf(s);
    if (!kind) {
      out.push(`${at}: prompt、run、uses（${USES.join('、')}）のどれか1つを書く`);
      seen.push(s.id);
      return;
    }
    const ex = Object.keys(s).filter((k) => !STEP_KEYS[kind].includes(k));
    if (ex.length) out.push(`${at}: この種類の段に書けない項目がある: ${ex.join(', ')}`);
    if (kind === 'prompt' && (typeof s.prompt !== 'string' || !s.prompt.trim())) out.push(`${at}: prompt は指示の文字列にする`);
    if (s.if !== undefined && (typeof s.if !== 'string' || !s.if.trim())) out.push(`${at}: if は条件の文字列にする`);
    if (kind === 'run' && (typeof s.run !== 'string' || !s.run.trim())) out.push(`${at}: run はコマンドの文字列にする`);
    if (isCheck(kind)) {
      if (s.paths !== undefined && (!Array.isArray(s.paths) || s.paths.length === 0 || !s.paths.every(relative))) out.push(`${at}: paths はリポジトリの中の相対パスの glob を1つ以上並べた配列にする`);
      for (const k of ['max-rounds', 'timeout-minutes']) {
        if (s[k] !== undefined && (!Number.isInteger(s[k]) || s[k] < 1)) out.push(`${at}: ${k} は 1 以上の整数にする`);
      }
      if (s['on-fix'] !== undefined && !seen.includes(s['on-fix']) && s['on-fix'] !== s.id) out.push(`${at}: on-fix は、この段か、前にある段の id にする: ${s['on-fix']}`);
    }
    if (kind === 'autopilot/review') {
      const w = s.with ?? {};
      if (typeof w !== 'object' || Array.isArray(w)) out.push(`${at}: with は対応表にする`);
      else {
        const wx = Object.keys(w).filter((k) => !REVIEW_WITH.includes(k));
        if (wx.length) out.push(`${at}: with に書けない項目がある: ${wx.join(', ')}（${REVIEW_WITH.join('、')}）`);
        if (w.reviewer !== undefined && w.run !== undefined) out.push(`${at}: with には reviewer か run の片方だけを書く`);
        if (w.reviewer !== undefined && !['codex', 'claude'].includes(w.reviewer)) out.push(`${at}: with.reviewer は codex か claude にする（ほかは with.run にコマンドを書く）`);
        if (w.run !== undefined && (typeof w.run !== 'string' || !w.run.trim())) out.push(`${at}: with.run はコマンドの文字列にする`);
        if (w.rules !== undefined && (!Array.isArray(w.rules) || w.rules.length === 0 || !w.rules.every(relative))) out.push(`${at}: with.rules はリポジトリの中の相対パスを並べた配列にする`);
        if (w.focus !== undefined && (typeof w.focus !== 'string' || !w.focus.trim())) out.push(`${at}: with.focus は観点の文字列にする`);
        if (w['focus-file'] !== undefined && !relative(w['focus-file'])) out.push(`${at}: with.focus-file は知識のディレクトリの中の相対パスにする`);
      }
    }
    seen.push(s.id);
  });
  const prs = wf.steps.filter((s) => s && kindOf(s) === 'autopilot/open-pr');
  if (prs.length !== 1) out.push('autopilot/open-pr の段を、ちょうど1つ置く');
  else if (kindOf(wf.steps.at(-1) ?? {}) !== 'autopilot/open-pr') out.push('autopilot/open-pr の段は、いちばん最後に置く');
  return out;
}

// 段を、スクリプトが使う形に整える。検査の段は、省いた値を設定の既定で埋め、戻り先を決める
export function normalize(wf, config) {
  const firstCheck = wf.steps.find((s) => isCheck(kindOf(s)))?.id ?? null;
  return wf.steps.map((s) => {
    const kind = kindOf(s);
    const out = { id: s.id, name: s.name ?? s.id, kind };
    if (kind === 'prompt') return { ...out, prompt: s.prompt, if: s.if ?? null };
    if (kind === 'autopilot/open-pr') return out;
    Object.assign(out, {
      paths: s.paths ?? [],
      on_fix: s['on-fix'] ?? firstCheck,
      max_rounds: s['max-rounds'] ?? config.max_rounds,
      timeout: s['timeout-minutes'] ? s['timeout-minutes'] * 60 : config.timeout,
    });
    if (kind === 'run') return { ...out, run: s.run };
    const w = s.with ?? {};
    return { ...out, reviewer: w.run ? null : (w.reviewer ?? 'codex'), run: w.run ?? null, rules: w.rules ?? [], focus: w.focus ?? null, focus_file: w['focus-file'] ?? null };
  });
}

// 検査の段の定義の指紋。定義が変わったら、前の通過の記録を使わない（名前と戻り先は中身に効かないので入れない）
export function stepHash(step) {
  const { name, on_fix, ...rest } = step;
  const stable = JSON.stringify(Object.keys(rest).sort().map((k) => [k, rest[k]]));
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
  if (!url) throw new Error('origin がない。git remote add origin で足すか、AUTOPILOT_PROJECT_KEY でキーを決めて使う');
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
  const config = merge(defaults, fs.existsSync(file) ? readJson(file) : {});
  const errs = configProblems(config);
  if (errs.length) throw new Error(`設定が正しくない（${file}）:\n${errs.map((x) => `- ${x}`).join('\n')}`);
  return { ...config, base: baseOf(cwd, config.base), key: path.basename(dir), dir };
}

export function loadWorkflow(cwd = process.cwd()) {
  const config = loadConfig(cwd);
  const file = path.join(config.dir, 'worker.yml');
  if (!fs.existsSync(file)) throw new Error(`worker.yml がない: ${file}（初めての準備で作る）`);
  let wf;
  try {
    wf = loadYaml(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    throw new Error(`worker.yml を YAML として読めない: ${e.message}`);
  }
  const errs = workflowProblems(wf);
  if (errs.length) throw new Error(`worker.yml が正しくない（${file}）:\n${errs.map((x) => `- ${x}`).join('\n')}`);
  return { name: wf.name ?? null, steps: normalize(wf, config), config };
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [cmd, arg] = process.argv.slice(2);
  try {
    if (cmd === 'key') console.log(keyOf());
    else if (cmd === 'dir') console.log(dirOf());
    else if (cmd === 'exists') process.exit(fs.existsSync(path.join(dirOf(), 'worker.yml')) ? 0 : 1);
    else if (cmd === 'config') console.log(JSON.stringify(loadConfig(), null, 2));
    else if (cmd === 'workflow') {
      const { name, steps } = loadWorkflow();
      console.log(JSON.stringify({ name, steps }, null, 2));
    } else if (cmd === 'step' && arg) {
      const s = loadWorkflow().steps.find((x) => x.id === arg);
      if (!s) throw new Error(`段がない: ${arg}`);
      console.log(JSON.stringify(isCheck(s.kind) ? { ...s, hash: stepHash(s) } : s));
    } else if (cmd === 'checks-before' && arg) {
      const steps = loadWorkflow().steps;
      const i = steps.findIndex((x) => x.id === arg);
      if (i < 0) throw new Error(`段がない: ${arg}`);
      const ids = steps.slice(0, i).filter((x) => isCheck(x.kind)).map((x) => x.id);
      if (ids.length) console.log(ids.join('\n'));
    } else throw new Error('使い方: project.mjs key | dir | exists | config | workflow | step <id> | checks-before <id>');
  } catch (e) {
    console.error(`autopilot: ${e.message}`);
    process.exit(1);
  }
}
