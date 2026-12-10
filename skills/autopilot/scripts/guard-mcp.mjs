#!/usr/bin/env node
// 作業員の PreToolUse の hook（MCP）。作業員は外の道具（Notion、GitHub など）を読むだけにする。SBI を作る、状態を書き換えるのはまとめ役。
// MCP のサーバーの名前は環境ごとに違うので、道具の名前の末尾（fetch、search、get-、list-、query- など）で、読む道具だけを通す。
// 使い方（作業員の定義の hooks から）: node guard-mcp.mjs。標準入力に hook の JSON が来る。止めるときは終了コード 2。
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const READ = /__(?:[a-z0-9-]*-)?(?:fetch|search|get|list|query|read|view|wait)(?:-[a-z0-9-]*)?$/;

export function verdict(tool) {
  const name = String(tool ?? '');
  if (!name.startsWith('mcp__')) return null;
  if (READ.test(name) && !/(?:create|update|delete|move|duplicate|upload|restore|resolve|set|send|spawn|stop|cancel|complete|convert|link)/.test(name.split('__').at(-1))) return null;
  return `作業員は外へ書き込まない（読む道具だけを使う。要ることは報告に書く）: ${name}`;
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
  const reason = verdict(event?.tool_name);
  if (reason) {
    process.stderr.write(`${reason}\n`);
    process.exit(2);
  }
}
