#!/usr/bin/env node
// PBI のキュー。点は SBI 1つで、{ id, url, deps, files, status } だけを持つ。実装、検査、レビューの中身は知らない。
// 状態:
//   pending    依存が main に入るのを待つか、上限の空きを待つ
//   running    作業員が作っている
//   in_review  PR を出し、人のレビューを待っている
//   done       PR がマージされた
//   consult    PR を出せずに止まった、または PR が閉じられた（人に相談する）
// consult の点に（間接にでも）依存する pending の点は stranded として出す（立てない）。
// 上限（設定の limit）は、running と in_review を合わせて数える。
// 書くのはまとめ役の会話だけなので、鍵は持たない。置き場所は <git の共通ディレクトリ>/autopilot/pbi-<PBI>/queue.json。
//
// 使い方（カレントディレクトリは、使うプロジェクトの本体の checkout）:
//   node queue.mjs <PBI> init <グラフの JSON のファイル>
//     点の配列 [{ id, url, deps, files }] の形を確かめて入れる。もうあるキューには、新しい ID の点だけを足す。
//   node queue.mjs <PBI> next
//     in_review の点の PR を読み直し（マージされたら done、閉じられたら consult）、取れる点を上限まで running にして、
//     点ごとに origin/<base> から worktree とブランチ autopilot/<PBI>/<SBI> を切る。立てる点といまの状態を JSON で出す。
//   node queue.mjs <PBI> status
//     next と同じく PR を読み直し、いまの状態を出す（点は立てない）。
//   node queue.mjs <PBI> settle <SBI>
//     作業員が終わったら呼ぶ。ブランチの PR を読み、開いていれば in_review（worktree は片付け、ブランチは残す）、
//     マージされていれば done、なければか閉じていれば consult（worktree は残す）にする。
//   node queue.mjs <PBI> retry <SBI>
//     consult の点を running に戻し、残した worktree とブランチのまま立て直す。上限が埋まっていれば止める。
// 環境変数: AUTOPILOT_GH（gh の代わりに呼ぶコマンド。テスト用）
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './project.mjs';

const ID = /^[A-Za-z0-9]+(?:[._-][A-Za-z0-9]+)*$/;
const KEYS = ['deps', 'files', 'id', 'url'];
const HOLDS = new Set(['running', 'in_review']);

// --- 決まり（副作用のない関数。test/queue.test.mjs で確かめる） ---

// 入れようとする点の問題を、理由の一覧で返す。existing はもうキューにある点
export function problems(nodes, existing = []) {
  if (!Array.isArray(nodes) || nodes.length === 0) return ['点が1つもない'];
  const out = [];
  const ids = new Set(existing.map((n) => n.id));
  const seen = new Set();
  for (const n of nodes) {
    if (n === null || typeof n !== 'object' || Array.isArray(n)) {
      out.push(`点はオブジェクトにする: ${JSON.stringify(n)}`);
      continue;
    }
    const extra = Object.keys(n).filter((k) => !KEYS.includes(k));
    if (extra.length) out.push(`${n.id}: 決めた欄（${KEYS.join('、')}）のほかがある: ${extra.join(', ')}`);
    if (typeof n.id !== 'string' || !ID.test(n.id)) out.push(`ID は英数字と、間の .、_、- だけにする: ${n.id}`);
    else if (ids.has(n.id)) out.push(`${n.id}: もうキューにある`);
    else if (seen.has(n.id)) out.push(`${n.id}: ID が重なる`);
    seen.add(n.id);
    if (typeof n.url !== 'string' || !/^https:\/\/\S+$/.test(n.url)) out.push(`${n.id}: url は SBI の https の URL にする`);
    if (!Array.isArray(n.deps) || n.deps.some((d) => typeof d !== 'string')) out.push(`${n.id}: deps は ID の配列にする`);
    if (!Array.isArray(n.files) || n.files.length === 0 || n.files.some((f) => typeof f !== 'string')) {
      out.push(`${n.id}: files は、触るファイルかディレクトリの glob を1つ以上の配列にする`);
    } else {
      for (const f of n.files) {
        if (prefix(f) === '' || f.startsWith('/') || f.split('/').includes('..')) out.push(`${n.id}: files はリポジトリの中の相対パスにする: ${f}`);
      }
    }
  }
  const all = new Set([...ids, ...seen]);
  for (const n of nodes) {
    for (const d of Array.isArray(n?.deps) ? n.deps : []) {
      if (d === n.id) out.push(`${n.id}: 自分に依存している`);
      else if (!all.has(d)) out.push(`${n.id}: 依存する点がない: ${d}`);
    }
  }
  if (!out.length) {
    const cycle = findCycle([...existing, ...nodes]);
    if (cycle) out.push(`依存が輪になっている: ${cycle.join(' → ')}`);
  }
  return out;
}

function findCycle(nodes) {
  const deps = new Map(nodes.map((n) => [n.id, n.deps]));
  const state = new Map();
  const stack = [];
  const visit = (id) => {
    if (state.get(id) === 'done') return null;
    if (state.get(id) === 'open') return [...stack.slice(stack.indexOf(id)), id];
    state.set(id, 'open');
    stack.push(id);
    for (const d of deps.get(id) ?? []) {
      const c = visit(d);
      if (c) return c;
    }
    stack.pop();
    state.set(id, 'done');
    return null;
  };
  for (const id of deps.keys()) {
    const c = visit(id);
    if (c) return c;
  }
  return null;
}

// パスか glob を、比べられる前置きに揃える（「src/lib/**」と「src/lib/a.ts」は重なる）
export function prefix(p) {
  let s = String(p).trim().replace(/^\.\//, '').replace(/\/+/g, '/');
  const star = s.search(/[*?[{]/);
  if (star >= 0) s = s.slice(0, star);
  return s.replace(/\/$/, '');
}

export function overlaps(a, b) {
  for (const x of a.map(prefix)) {
    for (const y of b.map(prefix)) {
      if (x === '' || y === '') return true;
      if (x.startsWith(y) || y.startsWith(x)) return true;
    }
  }
  return false;
}

export function newNode(n) {
  return { id: n.id, url: n.url, deps: [...n.deps], files: [...n.files], status: 'pending' };
}

// 取れる点を決める（キューは変えない）。start は立てる点の ID、waiting は取れない点と理由
export function plan(queue, limit) {
  const byId = new Map(queue.map((n) => [n.id, n]));
  let held = queue.filter((n) => HOLDS.has(n.status)).length;
  const stranded = strandedIds(queue);
  const start = [];
  const waiting = [];
  for (const n of queue) {
    if (n.status !== 'pending' || stranded.has(n.id)) continue;
    const deps = n.deps.filter((d) => byId.get(d)?.status !== 'done');
    if (deps.length) {
      waiting.push({ id: n.id, waiting_for: 'deps', on: deps });
      continue;
    }
    if (held >= limit) {
      waiting.push({ id: n.id, waiting_for: 'limit', on: [] });
      continue;
    }
    start.push(n.id);
    held += 1;
  }
  return { start, waiting };
}

// 触るファイルが重なる、ほかの running か in_review の点の ID
export function shares(queue, id) {
  const n = queue.find((x) => x.id === id);
  return queue.filter((m) => HOLDS.has(m.status) && m.id !== id && overlaps(n.files, m.files)).map((m) => m.id);
}

// consult の点に（間接にでも）依存していて、もう取れない pending の点
export function strandedIds(queue) {
  const byId = new Map(queue.map((n) => [n.id, n]));
  const memo = new Map();
  const blocked = (id) => {
    if (memo.has(id)) return memo.get(id);
    memo.set(id, false);
    const n = byId.get(id);
    const r = n.status === 'consult' || (n.status === 'pending' && n.deps.some(blocked));
    memo.set(id, r);
    return r;
  };
  return new Set(queue.filter((n) => n.status === 'pending' && blocked(n.id)).map((n) => n.id));
}

// PR の状態（OPEN、MERGED、CLOSED、null）から、点の次の状態を決める
export function nextStatus(current, prState) {
  if (current === 'running' || current === 'consult') {
    if (prState === 'OPEN') return 'in_review';
    if (prState === 'MERGED') return 'done';
    return 'consult';
  }
  if (current === 'in_review') {
    if (prState === 'MERGED') return 'done';
    if (prState === 'OPEN') return 'in_review';
    return 'consult';
  }
  return current;
}

// いまの状態。finished は、作業中もレビュー待ちも、取れる点もなくなったこと。
// idle は、作業中の点も取れる点もなく、レビュー待ちだけが残ったこと（まとめ役は報告して止まる）
export function summary(queue, limit) {
  const { start, waiting } = plan(queue, limit);
  const ids = (s) => queue.filter((n) => n.status === s).map((n) => n.id);
  const running = ids('running');
  const inReview = ids('in_review');
  return {
    ready: start,
    running,
    in_review: inReview,
    waiting,
    consult: ids('consult'),
    stranded: [...strandedIds(queue)],
    done: ids('done'),
    idle: running.length === 0 && start.length === 0 && inReview.length > 0,
    finished: running.length === 0 && start.length === 0 && inReview.length === 0,
  };
}

// --- コマンド（ファイル、git、gh を触る） ---

function git(args, opts = {}) {
  try {
    return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...opts }).trim();
  } catch (e) {
    if (opts.allowFail) return null;
    throw new Error(`git ${args.join(' ')}: ${(e.stderr || e.message).trim()}`);
  }
}

// ブランチの PR のうち、いちばん新しいものの { number, state, url }。なければ null
function prOf(branch) {
  const gh = process.env.AUTOPILOT_GH || 'gh';
  let out;
  try {
    out = execFileSync(gh, ['pr', 'list', '--head', branch, '--state', 'all', '--json', 'number,state,url', '--limit', '20'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (e) {
    throw new Error(`PR を読めない（gh のログインを確かめる）: ${(e.stderr || e.message).trim()}`);
  }
  const list = JSON.parse(out || '[]');
  if (!list.length) return null;
  return list.sort((a, b) => b.number - a.number)[0];
}

// origin/<base> を取り直す。並べた作業が同じ参照を同時に取ると参照の鍵がぶつかるので、少し待ってやり直す
function fetchBase(base) {
  for (let i = 0; ; i++) {
    try {
      execFileSync('git', ['fetch', '--quiet', 'origin', `refs/heads/${base}:refs/remotes/origin/${base}`], { stdio: ['ignore', 'ignore', 'pipe'] });
      return;
    } catch (e) {
      const err = String(e.stderr ?? e.message);
      if (i >= 9 || !/cannot lock ref|unable to (create|update)|\.lock/.test(err)) throw new Error(`origin/${base} を取れない: ${err.trim()}`);
      execFileSync('sleep', [String(1 + (i % 2))]);
    }
  }
}

function paths(pbi) {
  const common = git(['rev-parse', '--path-format=absolute', '--git-common-dir']);
  const root = git(['worktree', 'list', '--porcelain']).match(/^worktree (.*)$/m)[1];
  const dir = path.join(common, 'autopilot', `pbi-${pbi}`);
  return {
    common,
    root,
    dir,
    queue: path.join(dir, 'queue.json'),
    worktree: (id) => path.join(root, '.claude', 'worktrees', `autopilot-${pbi}-${id}`.toLowerCase()),
    branch: (id) => `autopilot/${pbi}/${id}`,
  };
}

// 作業員の worktree を、本体の git status から隠す（コミットに入らない .git/info/exclude に書く）
function hideWorktrees(p) {
  const file = path.join(p.common, 'info', 'exclude');
  const line = '/.claude/worktrees/';
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  if (text.split('\n').includes(line)) return;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, `${text && !text.endsWith('\n') ? '\n' : ''}${line}\n`);
}

function load(p) {
  if (!fs.existsSync(p.queue)) return null;
  return JSON.parse(fs.readFileSync(p.queue, 'utf8'));
}

function save(p, queue) {
  fs.mkdirSync(p.dir, { recursive: true });
  const tmp = `${p.queue}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(queue, null, 2)}\n`);
  fs.renameSync(tmp, p.queue);
}

class Stop extends Error {}
const stop = (msg) => {
  throw new Stop(msg);
};

function removeWorktree(p, id) {
  const wt = p.worktree(id);
  if (!fs.existsSync(wt)) return null;
  return git(['worktree', 'remove', wt], { allowFail: true }) === null ? wt : null;
}

// in_review の点の PR を読み直す。変わった点を返す
function sync(p, queue) {
  const changed = [];
  for (const n of queue.filter((x) => x.status === 'in_review')) {
    const pr = prOf(p.branch(n.id));
    const s = nextStatus('in_review', pr?.state ?? null);
    if (s === n.status) continue;
    n.status = s;
    const c = { id: n.id, status: s, pr: pr?.url ?? null };
    if (s === 'done') {
      const left = removeWorktree(p, n.id);
      if (left) c.left = left;
      else git(['branch', '-D', p.branch(n.id)], { allowFail: true });
    }
    changed.push(c);
  }
  if (changed.length) save(p, queue);
  return changed;
}

function init(p, file, cfg) {
  let nodes;
  try {
    nodes = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    stop(`グラフの JSON を読めない: ${e.message}`);
  }
  const queue = load(p) ?? [];
  const errs = problems(nodes, queue);
  if (errs.length) stop(`入れられない:\n${errs.map((x) => `- ${x}`).join('\n')}`);
  queue.push(...nodes.map(newNode));
  save(p, queue);
  return summary(queue, cfg.limit);
}

function status(p, cfg) {
  const queue = load(p) ?? stop('キューがない。init で入れる');
  const changed = sync(p, queue);
  return { ...summary(queue, cfg.limit), changed };
}

function next(p, cfg) {
  const queue = load(p) ?? stop('キューがない。init で入れる');
  const changed = sync(p, queue);
  const { start } = plan(queue, cfg.limit);
  const started = [];
  if (start.length) {
    fetchBase(cfg.base);
    hideWorktrees(p);
  }
  for (const id of start) {
    const n = queue.find((x) => x.id === id);
    const wt = p.worktree(id);
    const br = p.branch(id);
    if (fs.existsSync(wt) || git(['rev-parse', '--verify', '--quiet', `refs/heads/${br}`], { allowFail: true })) {
      save(p, queue);
      stop(`${id} の worktree かブランチ（${br}）がもうある。中身を確かめて片付けてから、next を呼び直す`);
    }
    git(['worktree', 'add', '--quiet', '-b', br, wt, `origin/${cfg.base}`]);
    n.status = 'running';
    started.push({ id, url: n.url, worktree: wt, branch: br });
    save(p, queue);
  }
  for (const s of started) s.shares = shares(queue, s.id);
  return { ...summary(queue, cfg.limit), changed, start: started };
}

function settle(p, id, cfg) {
  const queue = load(p) ?? stop('キューがない。init で入れる');
  const n = queue.find((x) => x.id === id) ?? stop(`点がない: ${id}`);
  if (n.status !== 'running' && n.status !== 'consult') stop(`${id} は ${n.status} なので settle できない（できるのは running か consult）`);
  const br = p.branch(id);
  const hasBranch = git(['rev-parse', '--verify', '--quiet', `refs/heads/${br}`], { allowFail: true });
  const pr = hasBranch ? prOf(br) : null;
  n.status = nextStatus(n.status, pr?.state ?? null);
  const out = { id, status: n.status, pr: pr?.url ?? null };
  if (n.status === 'in_review' || n.status === 'done') {
    // 片付けに失敗しても状態は事実どおりにし、残したものを知らせる
    const left = removeWorktree(p, id);
    if (left) out.left = left;
    if (n.status === 'done' && !left) git(['branch', '-D', br], { allowFail: true });
  } else {
    out.reason = !hasBranch ? `ブランチ ${br} がない` : pr ? `PR ${pr.url} は ${pr.state}` : 'PR がない（検査の段を通りきれなかった）';
    out.worktree = p.worktree(id);
  }
  save(p, queue);
  return { ...out, queue: summary(queue, cfg.limit) };
}

function retry(p, id, cfg) {
  const queue = load(p) ?? stop('キューがない。init で入れる');
  const n = queue.find((x) => x.id === id) ?? stop(`点がない: ${id}`);
  if (n.status !== 'consult') stop(`${id} は ${n.status} なので retry できない（できるのは consult）`);
  const held = queue.filter((x) => HOLDS.has(x.status)).length;
  if (held >= cfg.limit) stop(`上限が埋まっている（作業中とレビュー待ちで ${held}／${cfg.limit}）`);
  const wt = p.worktree(id);
  const br = p.branch(id);
  if (!fs.existsSync(wt)) {
    hideWorktrees(p);
    if (git(['rev-parse', '--verify', '--quiet', `refs/heads/${br}`], { allowFail: true })) git(['worktree', 'add', '--quiet', wt, br]);
    else {
      fetchBase(cfg.base);
      git(['worktree', 'add', '--quiet', '-b', br, wt, `origin/${cfg.base}`]);
    }
  }
  // 人の答えを受けて直し直すので、検査の段の要修正の回数を数え直す（lib.sh の slug と同じ名前）
  const slug = br.replace(/\//g, '_').replace(/[^A-Za-z0-9._-]/g, '-');
  fs.rmSync(path.join(p.common, 'autopilot', 'rounds', slug), { recursive: true, force: true });
  n.status = 'running';
  save(p, queue);
  return { ...summary(queue, cfg.limit), start: [{ id, url: n.url, worktree: wt, branch: br, shares: shares(queue, id) }] };
}

function main(argv) {
  const [pbi, cmd, arg] = argv;
  if (!pbi || !ID.test(pbi)) stop('PBI の ID を渡す（英数字と、間の .、_、-）');
  const cfg = loadConfig();
  const p = paths(pbi);
  if (cmd === 'init' && arg) return init(p, arg, cfg);
  if (cmd === 'next' && !arg) return next(p, cfg);
  if (cmd === 'status' && !arg) return status(p, cfg);
  if (cmd === 'settle' && arg) return settle(p, arg, cfg);
  if (cmd === 'retry' && arg) return retry(p, arg, cfg);
  stop('使い方: queue.mjs <PBI> init <グラフの JSON> | next | status | settle <SBI> | retry <SBI>');
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    console.log(JSON.stringify(main(process.argv.slice(2)), null, 2));
  } catch (e) {
    console.error(`autopilot: ${e instanceof Stop ? e.message : e.stack}`);
    process.exit(1);
  }
}
