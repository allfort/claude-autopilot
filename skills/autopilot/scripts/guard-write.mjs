#!/usr/bin/env node
// 作業員の PreToolUse の hook。Edit と Write はサンドボックスの対象外なので、書き込み先を作業員の worktree と一時ディレクトリに限る。
// worktree の中でも、Git の管理用のファイル（.git）と秘密情報（.env）には書かせない。
// 使い方（作業員の定義の hooks から）: node guard-write.mjs [<worktree の絶対パス>]。標準入力に hook の JSON が来る。
// worktree を渡さないときは、まとめ役が切った作業員の worktree（<本体>/.claude/worktrees/autopilot-*）の中だけを通す。
// どの作業員の worktree かまでは見分けないので、ほかの作業員の worktree への書き込みは、作業員の決まりで防ぐ。
// 止めるときは終了コード 2 と理由（stderr）を返す。Claude Code は、その理由を作業員に見せて続ける。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const given = process.argv[2] ? real(process.argv[2]) : null;
let input = '';
for await (const chunk of process.stdin) input += chunk;

function real(p) {
  // まだないファイルは、あるところまで遡って実体を求める（シンボリックリンクで外へ出るのを防ぐ）
  let cur = path.resolve(p);
  const rest = [];
  for (;;) {
    try {
      return path.join(fs.realpathSync(cur), ...rest.reverse());
    } catch {
      const parent = path.dirname(cur);
      if (parent === cur) return path.resolve(p);
      rest.push(path.basename(cur));
      cur = parent;
    }
  }
}

function inside(file, dir) {
  const rel = path.relative(dir, file);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

// 書き込み先を含む、作業員の worktree（.claude/worktrees/autopilot-* の1段目）
function workerWorktree(file) {
  const m = file.match(/^(.*\/\.claude\/worktrees\/autopilot-[^/]+)(?:\/|$)/);
  return m ? m[1] : null;
}

function verdict(event) {
  const ti = event?.tool_input ?? {};
  const target = ti.file_path ?? ti.notebook_path ?? ti.path;
  if (!target) return null;
  const file = real(path.isAbsolute(target) ? target : path.join(event.cwd ?? given ?? '', target));
  const wt = given ?? workerWorktree(file);
  const tmp = [os.tmpdir(), process.env.TMPDIR].filter(Boolean).map(real);
  if (tmp.some((d) => inside(file, d))) return null;
  if (!wt || !inside(file, wt)) return `書き込めるのは、この作業の worktree（${wt ?? '.claude/worktrees/autopilot-*'}）の中だけ: ${file}`;
  const rel = path.relative(wt, file).split(path.sep);
  if (rel[0] === '.git') return `Git の管理用のファイルには書き込まない: ${file}`;
  if (rel.some((s) => /^\.env($|\.)/.test(s) && s !== '.env.example')) return `秘密情報のファイル（.env）には書き込まない: ${file}`;
  return null;
}

let event;
try {
  event = JSON.parse(input || '{}');
} catch {
  process.stderr.write('hook の入力が JSON でない\n');
  process.exit(2);
}
const reason = verdict(event);
if (reason) {
  process.stderr.write(`${reason}\n`);
  process.exit(2);
}
