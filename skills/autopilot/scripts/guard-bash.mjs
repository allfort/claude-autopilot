#!/usr/bin/env node
// 作業員の PreToolUse の hook（Bash）。push と PR は open-pr.sh だけが行い、コミットの前の hook は飛ばさせない。
// step.sh と open-pr.sh の中の git push と gh は、このコマンドの文字列に現れないので止めない。
// プロジェクトの設定の deny（{ pattern, reason }）で断るものを足し、allow（コマンドの前置き）で前置きが合う区切りを断らない。
// 使い方（作業員の定義の hooks から）: node guard-bash.mjs。標準入力に hook の JSON が来る。
// 止めるときは終了コード 2 と理由（stderr）を返す。Claude Code は、その理由を作業員に見せて続ける。
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './project.mjs';

// git と、そのあとのオプション（-C <dir>、-c <key=value> のように値を取るものも）
const G = String.raw`git\s+(?:-[Cc]\s+\S+\s+|-\S+\s+)*`;

export const DENY = [
  [new RegExp(String.raw`(?:^|[\s(\x60])${G}push\b`), 'push は open-pr.sh で行う'],
  [/(?:^|[\s(`])gh\s/, 'gh は使わない（PR は open-pr.sh。読むだけのコマンドが要るなら、設定の allow に足すよう報告に書く）'],
  [/--no-verify\b/, 'コミットの前の hook を飛ばさない'],
  [new RegExp(String.raw`^${G}commit\b.*\s-[a-zA-Z]*n`), 'コミットの前の hook を飛ばさない（-n）'],
  [/core\.hooksPath|LEFTHOOK=0|LEFTHOOK_EXCLUDE|HUSKY=0/, 'コミットの前の hook を飛ばさない'],
  [new RegExp(String.raw`^${G}(?:switch|worktree|checkout\s+-[bB])\b`), 'ブランチと worktree は、まとめ役が用意したものだけを使う'],
  [new RegExp(String.raw`^${G}branch\s+-[dD]\b`), 'ブランチを消さない'],
  [new RegExp(String.raw`^${G}reset\s+--hard\s+origin`), 'origin に戻して成果を消さない'],
  [/(?:^|\/)queue\.mjs\b/, 'キューを書くのはまとめ役だけ'],
];

// 引用符の外の ; && || | 改行 で分ける（引用符の中の文字は分けない）
export function split(cmd) {
  const parts = [];
  let cur = '';
  let quote = null;
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i];
    if (quote) {
      if (c === quote) quote = null;
      else if (c === '\\' && quote === '"') cur += cmd[++i] ?? '';
      else cur += c;
      continue;
    }
    if (c === "'" || c === '"') {
      quote = c;
      continue;
    }
    if (c === ';' || c === '\n' || c === '|' || c === '&') {
      parts.push(cur);
      cur = '';
      continue;
    }
    cur += c;
  }
  parts.push(cur);
  // 先頭の環境変数の代入（A=b cmd）は外して比べる
  return parts.map((p) => p.trim().replace(/^(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)+/, '')).filter(Boolean);
}

// step.sh と open-pr.sh はフォアグラウンドで走らせ、結果をその場で読む（どれも1回の呼び出しが10分以内に終わる）
const GATE = /autopilot\/scripts\/(?:step|open-pr)\.sh\b/;
export function backgroundVerdict(input) {
  if (!input?.run_in_background) return null;
  return GATE.test(String(input.command ?? ''))
    ? '検査の段と PR（step.sh、open-pr.sh）はフォアグラウンドで走らせる（run_in_background を使わず、timeout を 600000 にする）'
    : null;
}

function allowed(part, allow) {
  return allow.some((a) => part === a || part.startsWith(`${a} `));
}

export function verdict(command, { deny = [], allow = [] } = {}) {
  const raw = String(command ?? '');
  const rules = [...DENY, ...deny.map((d) => [new RegExp(d.pattern), d.reason || 'プロジェクトの設定で断っている'])];
  const parts = split(raw);
  for (const part of parts) {
    if (allowed(part, allow)) continue;
    for (const [re, reason] of rules) if (re.test(part)) return `${reason}: ${part}`;
  }
  // 前置きの代入（LEFTHOOK=0 git commit など）は、区切ると外れるので、そのままの文字列にも当てる
  const whole = raw.trim();
  for (const [re, reason] of rules.filter(([re]) => /=0|hooksPath/.test(re.source))) if (re.test(whole)) return `${reason}: ${whole}`;
  return null;
}

// 設定を読めないときも、共通の禁止だけで守る
function settings(cwd) {
  try {
    const c = loadConfig(cwd);
    return { deny: c.deny, allow: c.allow };
  } catch {
    return {};
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let input = '';
  for await (const chunk of process.stdin) input += chunk;
  let event;
  try {
    event = JSON.parse(input || '{}');
  } catch {
    process.stderr.write('hook の入力が JSON でない\n');
    process.exit(2);
  }
  const reason = verdict(event?.tool_input?.command, settings(event?.cwd)) ?? backgroundVerdict(event?.tool_input);
  if (reason) {
    process.stderr.write(`${reason}\n`);
    process.exit(2);
  }
}
