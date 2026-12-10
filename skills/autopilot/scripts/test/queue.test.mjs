// queue.mjs の決まり（副作用のない関数）と、コマンド（git と、偽の gh）を確かめる
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { nextStatus, overlaps, plan, problems, shares, strandedIds, summary } from '../queue.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const node = (id, deps = [], status = 'pending', files = [`src/${id}/**`]) => ({ id, url: `https://example.com/${id}`, deps, files, status });

test('入れる点の形: 欄、ID、URL、依存、輪、パスを確かめる', () => {
  assert.deepEqual(problems([{ id: '1', url: 'https://x/1', deps: [], files: ['src/a'] }]), []);
  assert.deepEqual(problems([]), ['点が1つもない']);
  const bad = problems([
    { id: 'a b', url: 'http://x', deps: 'x', files: [] },
    { id: '2', url: 'https://x/2', deps: ['9'], files: ['/abs'], extra: 1 },
  ]);
  for (const s of ['ID は', 'url は', 'deps は', 'files は', '依存する点がない', 'リポジトリの中の相対パス', 'extra']) {
    assert.ok(bad.some((x) => x.includes(s)), s);
  }
  assert.ok(problems([node('1', ['2']), node('2', ['1'])].map(({ status, ...n }) => n)).some((x) => x.includes('輪')));
  assert.ok(problems([{ ...node('1'), status: undefined }].map(({ status, ...n }) => n), [node('1')]).some((x) => x.includes('もうキューにある')));
});

test('重なり: glob の前置きで比べる', () => {
  assert.ok(overlaps(['src/lib/**'], ['src/lib/a.ts']));
  assert.ok(overlaps(['src/feat*'], ['src/feature/x.ts']));
  assert.ok(!overlaps(['src/a/**'], ['src/b/**']));
});

test('上限: 作業中とレビュー待ちを合わせて数える', () => {
  const q = [node('1', [], 'running'), node('2', [], 'in_review'), node('3'), node('4'), node('5')];
  assert.deepEqual(plan(q, 4).start, ['3', '4']);
  assert.deepEqual(plan(q, 4).waiting, [{ id: '5', waiting_for: 'limit', on: [] }]);
  assert.deepEqual(plan(q, 2).start, []);
});

test('依存: マージされた（done）ものだけを満ちたとみなす。レビュー待ちは満ちていない', () => {
  const q = [node('1', [], 'in_review'), node('2', ['1']), node('3', [], 'done'), node('4', ['3'])];
  const p = plan(q, 4);
  assert.deepEqual(p.start, ['4']);
  assert.deepEqual(p.waiting, [{ id: '2', waiting_for: 'deps', on: ['1'] }]);
});

test('取り残し: consult に間接にでも依存する pending の点は立てない', () => {
  const q = [node('1', [], 'consult'), node('2', ['1']), node('3', ['2']), node('4')];
  assert.deepEqual([...strandedIds(q)].sort(), ['2', '3']);
  assert.deepEqual(plan(q, 4).start, ['4']);
});

test('PR の状態から次の状態を決める', () => {
  assert.equal(nextStatus('running', 'OPEN'), 'in_review');
  assert.equal(nextStatus('running', 'MERGED'), 'done');
  assert.equal(nextStatus('running', null), 'consult');
  assert.equal(nextStatus('running', 'CLOSED'), 'consult');
  assert.equal(nextStatus('consult', 'OPEN'), 'in_review');
  assert.equal(nextStatus('in_review', 'OPEN'), 'in_review');
  assert.equal(nextStatus('in_review', 'MERGED'), 'done');
  assert.equal(nextStatus('in_review', 'CLOSED'), 'consult');
  assert.equal(nextStatus('done', 'CLOSED'), 'done');
});

test('まとめ: レビュー待ちだけが残れば idle、何も残らなければ finished', () => {
  assert.equal(summary([node('1', [], 'in_review'), node('2', ['1'])], 4).idle, true);
  assert.equal(summary([node('1', [], 'in_review'), node('2', ['1'])], 4).finished, false);
  assert.equal(summary([node('1', [], 'done'), node('2', [], 'consult'), node('3', ['2'])], 4).finished, true);
  assert.equal(summary([node('1', [], 'running')], 4).idle, false);
});

test('重なる点: 作業中とレビュー待ちの点から出す', () => {
  const q = [node('1', [], 'running', ['src/a/**']), node('2', [], 'in_review', ['src/a/x.ts']), node('3', [], 'running', ['src/a/**']), node('4', [], 'done', ['src/a/**'])];
  assert.deepEqual(shares(q, '3'), ['1', '2']);
});

// --- コマンド ---

function sh(cmd, cwd) {
  return execFileSync('bash', ['-c', cmd], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function setup() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'autopilot-queue-')));
  sh('git init -q --bare -b main origin.git && git init -q -b main repo', dir);
  const repo = path.join(dir, 'repo');
  sh('git config user.email t@example.com && git config user.name t && git commit -q --allow-empty -m init && git remote add origin ../origin.git && git push -q -u origin main', repo);
  // 偽の gh: prs/<ブランチの / を _ にしたもの> に書いた状態（OPEN など）で、その PR があることにする
  fs.mkdirSync(path.join(dir, 'prs'));
  const gh = path.join(dir, 'gh');
  fs.writeFileSync(gh, `#!/usr/bin/env bash
# pr list --head <branch> ...
b=$(printf '%s' "$4" | tr / _)
f="${dir}/prs/$b"
if [ -f "$f" ]; then printf '[{"number":7,"state":"%s","url":"https://example.com/pr/7"}]' "$(cat "$f")"; else echo '[]'; fi
`);
  fs.chmodSync(gh, 0o755);
  fs.mkdirSync(path.join(dir, 'projects'));
  const env = { ...process.env, AUTOPILOT_GH: gh, AUTOPILOT_PROJECT_KEY: 'test-repo', AUTOPILOT_PROJECTS_DIR: path.join(dir, 'projects') };
  const q = (...args) => {
    const r = spawnSync('node', [path.join(here, '..', 'queue.mjs'), '12', ...args], { cwd: repo, env, encoding: 'utf8' });
    return { status: r.status, out: r.stdout ? JSON.parse(r.stdout) : null, err: r.stderr };
  };
  const pr = (id, state) => fs.writeFileSync(path.join(dir, 'prs', `autopilot_12_${id}`), state);
  return { dir, repo, q, pr };
}

test('コマンド: 立てる、PR でレビュー待ち、マージで依存を満たす、相談と立て直し', () => {
  const { dir, repo, q, pr } = setup();
  try {
    fs.mkdirSync(path.join(repo, 'graph'));
    const g = path.join(dir, 'graph.json');
    fs.writeFileSync(g, JSON.stringify([
      { id: '21', url: 'https://example.com/21', deps: [], files: ['src/a/**'] },
      { id: '22', url: 'https://example.com/22', deps: ['21'], files: ['src/b/**'] },
      { id: '23', url: 'https://example.com/23', deps: [], files: ['src/a/x.ts'] },
    ]));
    assert.equal(q('init', g).status, 0);
    assert.notEqual(q('init', g).status, 0, '同じ ID は入れ直さない');

    let r = q('next');
    assert.equal(r.status, 0, r.err);
    assert.deepEqual(r.out.start.map((s) => s.id), ['21', '23']);
    assert.deepEqual(r.out.start[1].shares, ['21']);
    const wt21 = r.out.start[0].worktree;
    assert.ok(fs.existsSync(wt21));
    assert.equal(r.out.start[0].branch, 'autopilot/12/21');
    assert.ok(fs.readFileSync(path.join(repo, '.git/info/exclude'), 'utf8').includes('/.claude/worktrees/'));
    assert.equal(sh('git status --porcelain', repo), '', '作業員の worktree は本体の git status に出ない');

    // 21 は PR を出した → レビュー待ち。worktree は片付け、ブランチは残す
    pr('21', 'OPEN');
    r = q('settle', '21');
    assert.equal(r.out.status, 'in_review');
    assert.ok(!fs.existsSync(wt21));
    assert.ok(sh('git branch --list autopilot/12/21', repo));
    // 23 は PR を出せなかった → 相談。worktree は残す
    r = q('settle', '23');
    assert.equal(r.out.status, 'consult');
    assert.ok(fs.existsSync(r.out.worktree));

    // 22 は 21 のマージを待つ。レビュー待ちだけが残る
    r = q('next');
    assert.deepEqual(r.out.start, []);
    assert.equal(r.out.idle, true);

    // 人が 21 をマージした → 打ち直すと done になり、22 が立つ
    pr('21', 'MERGED');
    r = q('next');
    assert.deepEqual(r.out.changed.map((c) => [c.id, c.status]), [['21', 'done']]);
    assert.deepEqual(r.out.start.map((s) => s.id), ['22']);
    assert.equal(sh('git branch --list autopilot/12/21', repo), '');

    // 相談の点を立て直す。検査の段の回数は数え直す
    const rounds = path.join(repo, '.git/autopilot/rounds/autopilot_12_23');
    fs.mkdirSync(rounds, { recursive: true });
    fs.writeFileSync(path.join(rounds, 'review'), '3');
    r = q('retry', '23');
    assert.equal(r.status, 0, r.err);
    assert.deepEqual(r.out.start.map((s) => s.id), ['23']);
    assert.ok(!fs.existsSync(rounds));
    assert.notEqual(q('retry', '23').status, 0, 'running は立て直さない');

    // レビュー待ちの PR が閉じられたら相談
    pr('22', 'OPEN');
    q('settle', '22');
    pr('22', 'CLOSED');
    r = q('status');
    assert.deepEqual(r.out.consult, ['22']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('コマンド: 上限は設定の limit に従う', () => {
  const { dir, q } = setup();
  try {
    fs.mkdirSync(path.join(dir, 'projects', 'test-repo'));
    fs.writeFileSync(path.join(dir, 'projects', 'test-repo', 'config.json'), JSON.stringify({ limit: 1 }));
    const g = path.join(dir, 'graph.json');
    fs.writeFileSync(g, JSON.stringify(['1', '2'].map((id) => ({ id, url: `https://example.com/${id}`, deps: [], files: [`src/${id}`] }))));
    q('init', g);
    const r = q('next');
    assert.deepEqual(r.out.start.map((s) => s.id), ['1']);
    assert.deepEqual(r.out.waiting, [{ id: '2', waiting_for: 'limit', on: [] }]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
