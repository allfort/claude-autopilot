// 作業員の守り（guard-bash.mjs、guard-write.mjs、guard-mcp.mjs）を確かめる
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { backgroundVerdict, split, verdict as bash } from '../guard-bash.mjs';
import { verdict as mcp } from '../guard-mcp.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const run = (script, args, input, env = {}) =>
  spawnSync('node', [path.join(here, '..', script), ...args], { input: JSON.stringify(input), encoding: 'utf8', env: { ...process.env, TMPDIR: '/nonexistent-tmp', ...env } });

test('Bash: open-pr.sh を通さない push、gh、hook の飛ばし、ブランチの作り替え、キューを断る', () => {
  for (const c of [
    'git push origin x',
    'git -C /tmp/x push',
    'cd /tmp && git push',
    'gh pr create',
    'echo ok; gh pr merge 1',
    'git commit --no-verify -m x',
    'git commit -nm x',
    'LEFTHOOK=0 git commit -m x',
    'HUSKY=0 git commit -m x',
    'git -c core.hooksPath=/dev/null commit -m x',
    'git switch -c x',
    'git worktree add ../x',
    'git checkout -b x',
    'git branch -D x',
    'git reset --hard origin/main',
    'node ~/.claude/skills/autopilot/scripts/queue.mjs 1 next',
  ]) {
    assert.ok(bash(c), c);
  }
  for (const c of ['git commit -m "no push here"', 'git status', 'npm test', 'git log --oneline -n 3', 'git checkout -- src/a.ts']) {
    assert.equal(bash(c), null, c);
  }
});

test('Bash: 設定の deny で足し、allow で前置きが合う区切りだけを外す', () => {
  const s = { deny: [{ pattern: 'npm run deploy', reason: 'デプロイは人が行う' }], allow: ['gh issue view', 'gh pr view'] };
  assert.match(bash('npm run deploy', s), /デプロイは人が行う/);
  assert.equal(bash('gh issue view 12 --comments', s), null);
  assert.equal(bash('gh pr view 3 --json state', s), null);
  assert.ok(bash('gh issue view 12; gh pr merge 3', s), '許した区切りのあとの gh は断る');
  assert.ok(bash('gh issue edit 12', s));
  assert.ok(bash('gh issue viewer', s), '前置きは語の切れ目まで合わせる');
});

test('Bash: step.sh と open-pr.sh をバックグラウンドで走らせない', () => {
  assert.ok(backgroundVerdict({ command: '~/.claude/skills/autopilot/scripts/step.sh review c.md', run_in_background: true }));
  assert.ok(backgroundVerdict({ command: 'bash ~/.claude/skills/autopilot/scripts/open-pr.sh t b.md', run_in_background: true }));
  assert.equal(backgroundVerdict({ command: '~/.claude/skills/autopilot/scripts/step.sh review c.md' }), null);
  assert.equal(backgroundVerdict({ command: 'npm test', run_in_background: true }), null);
});

test('Bash: 区切りは引用符の外だけで分ける', () => {
  assert.deepEqual(split('A=1 git status && echo "a;b" | cat'), ['git status', 'echo a;b', 'cat']);
});

test('Bash: hook として、設定を読めない場所でも共通の禁止で断る', () => {
  const r = run('guard-bash.mjs', [], { tool_input: { command: 'git push' }, cwd: '/' });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /open-pr\.sh/);
  assert.equal(run('guard-bash.mjs', [], { tool_input: { command: 'ls' }, cwd: '/' }).status, 0);
});

test('書き込み: 作業員の worktree の中だけを通し、.git と .env と外を断る', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'guard-')));
  const wt = path.join(root, '.claude', 'worktrees', 'autopilot-12-21');
  try {
    fs.mkdirSync(path.join(wt, 'src'), { recursive: true });
    fs.symlinkSync(os.homedir(), path.join(wt, 'home-link'));
    const write = (file_path) => run('guard-write.mjs', [], { tool_name: 'Write', tool_input: { file_path }, cwd: wt });
    assert.equal(write(path.join(wt, 'src/a.ts')).status, 0);
    assert.equal(write(path.join(wt, 'src/new/b.ts')).status, 0);
    assert.equal(write(path.join(wt, '.env.example')).status, 0);
    for (const bad of [path.join(os.homedir(), 'x.txt'), path.join(root, 'main.ts'), path.join(wt, '.git/config'), path.join(wt, '.env'), path.join(wt, 'home-link/x.txt')]) {
      assert.equal(write(bad).status, 2, bad);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('MCP: 読む道具だけを通す', () => {
  assert.equal(mcp('mcp__github__get-issue'), null);
  assert.equal(mcp('mcp__notion__notion-fetch'), null);
  assert.equal(mcp('mcp__notion__notion-search'), null);
  assert.ok(mcp('mcp__notion__notion-update-page'));
  assert.ok(mcp('mcp__notion__notion-create-pages'));
  assert.equal(mcp('Bash'), null);
});
