// project.mjs の決まり（キーの割り出し、設定の重ね合わせ、worker.yml の確かめと整え）を確かめる
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { configProblems, keyFromUrl, merge, normalize, SKILL_ROOT, stepHash, workflowProblems } from '../project.mjs';

const defaults = JSON.parse(fs.readFileSync(path.join(SKILL_ROOT, 'defaults.json'), 'utf8'));
const pr = { id: 'pr', uses: 'autopilot/open-pr' };
const wf = (...steps) => ({ name: 't', steps: [...steps, pr] });

test('キー: origin の URL の形によらず owner-repo にする', () => {
  assert.equal(keyFromUrl('git@github.com:allfort/foo.git'), 'allfort-foo');
  assert.equal(keyFromUrl('https://github.com/allfort/foo'), 'allfort-foo');
  assert.equal(keyFromUrl('https://github.com/allfort/foo.git/'), 'allfort-foo');
  assert.equal(keyFromUrl('ssh://git@github.com:22/allfort/foo.git'), 'allfort-foo');
  assert.equal(keyFromUrl('https://gitlab.example.com/group/sub/foo.git'), 'sub-foo');
  assert.equal(keyFromUrl('https://user:token@github.com/allfort/foo.git'), 'allfort-foo');
  assert.equal(keyFromUrl(''), null);
  assert.equal(keyFromUrl('/tmp/origin.git'), null);
});

test('設定: 既定はそのままで正しく、項目ごとに上書きする', () => {
  assert.deepEqual(configProblems(defaults), []);
  const c = merge(defaults, { limit: 2 });
  assert.equal(c.limit, 2);
  assert.equal(c.max_rounds, defaults.max_rounds);
});

test('設定: 形の違う設定を、理由をつけて断る', () => {
  const bad = (over) => configProblems(merge(defaults, over));
  assert.ok(bad({ limit: 0 }).some((x) => x.includes('limit')));
  assert.ok(bad({ gates: [] }).some((x) => x.includes('worker.yml')));
  assert.ok(bad({ deny: ['x'] }).some((x) => x.includes('deny')));
  assert.ok(bad({ deny: [{ pattern: '(' }] }).some((x) => x.includes('正規表現')));
  assert.ok(bad({ allow: [''] }).some((x) => x.includes('allow')));
  assert.ok(bad({ base: '' }).some((x) => x.includes('base')));
});

test('worker.yml: 指示、コマンド、レビュー、PR の段を自由に並べられる', () => {
  const w = wf(
    { id: 'read', name: '読む', prompt: '読む' },
    { id: 'proto', prompt: '試作を先に直す', if: '画面を変えるとき' },
    { id: 'lint', run: 'npm run lint', paths: ['src/**'] },
    { id: 'review', uses: 'autopilot/review', with: { reviewer: 'claude', rules: ['docs/r.md'], focus: '設計' }, 'on-fix': 'read', 'max-rounds': 5 },
    { id: 'test', run: 'npm test', 'timeout-minutes': 10 },
  );
  assert.deepEqual(workflowProblems(w), []);
});

test('worker.yml: 形の違う段を、理由をつけて断る', () => {
  const bad = (...steps) => workflowProblems(wf(...steps));
  const has = (errs, s) => errs.some((x) => x.includes(s));
  assert.ok(has(workflowProblems({ name: 'x', steps: [] }), 'steps'));
  assert.ok(has(workflowProblems({ steps: [{ id: 'a', run: 'x' }] }), 'open-pr'));
  assert.ok(has(workflowProblems({ steps: [pr, { id: 'a', run: 'x' }] }), 'いちばん最後'));
  assert.ok(has(workflowProblems({ steps: [pr, pr] }), 'ちょうど1つ'));
  assert.ok(has(workflowProblems({ steps: [pr], on: 'push' }), 'on'));
  assert.ok(has(bad({ id: 'A b', run: 'x' }), 'id'));
  assert.ok(has(bad({ id: 'a', run: 'x' }, { id: 'a', run: 'y' }), '重なる'));
  assert.ok(has(bad({ id: 'a', run: 'x', prompt: 'y' }), 'どれか1つ'));
  assert.ok(has(bad({ id: 'a', uses: 'actions/checkout' }), 'どれか1つ'));
  assert.ok(has(bad({ id: 'a', run: '' }), 'run'));
  assert.ok(has(bad({ id: 'a', prompt: 'x', paths: ['a'] }), 'paths'));
  assert.ok(has(bad({ id: 'a', run: 'x', if: 'y' }), 'if'));
  assert.ok(has(bad({ id: 'a', run: 'x', paths: ['../x'] }), 'paths'));
  assert.ok(has(bad({ id: 'a', run: 'x', 'timeout-minutes': 0 }), 'timeout-minutes'));
  assert.ok(has(bad({ id: 'a', run: 'x', 'on-fix': 'b' }, { id: 'b', run: 'y' }), 'on-fix'));
  assert.ok(has(bad({ id: 'a', uses: 'autopilot/review', with: { reviewer: 'gpt' } }), 'reviewer'));
  assert.ok(has(bad({ id: 'a', uses: 'autopilot/review', with: { reviewer: 'codex', run: 'x' } }), '片方'));
  assert.ok(has(bad({ id: 'a', uses: 'autopilot/review', with: { prompt: 'x' } }), 'with'));
  assert.ok(has(bad({ id: 'a', uses: 'autopilot/review', with: { 'focus-file': '/etc/x' } }), 'focus-file'));
});

test('整え: 省いた値を設定で埋め、戻り先の既定は最初の検査の段', () => {
  const steps = normalize(
    wf({ id: 'read', prompt: '読む' }, { id: 'lint', run: 'x' }, { id: 'review', uses: 'autopilot/review', 'max-rounds': 5 }, { id: 'test', run: 'y', 'on-fix': 'read', 'timeout-minutes': 2 }),
    defaults,
  );
  const by = Object.fromEntries(steps.map((s) => [s.id, s]));
  assert.equal(by.read.kind, 'prompt');
  assert.equal(by.lint.on_fix, 'lint');
  assert.equal(by.lint.max_rounds, defaults.max_rounds);
  assert.equal(by.review.on_fix, 'lint');
  assert.equal(by.review.reviewer, 'codex');
  assert.equal(by.review.max_rounds, 5);
  assert.equal(by.test.on_fix, 'read');
  assert.equal(by.test.timeout, 120);
  assert.equal(by.pr.kind, 'autopilot/open-pr');
});

test('指紋: 中身が変われば変わり、名前と戻り先では変わらない', () => {
  const [a] = normalize(wf({ id: 'a', run: 'x' }), defaults);
  assert.equal(stepHash(a), stepHash({ ...a, name: '別の名前', on_fix: 'z' }));
  assert.notEqual(stepHash(a), stepHash({ ...a, run: 'x2' }));
  assert.notEqual(stepHash(a), stepHash({ ...a, paths: ['src/**'] }));
});
