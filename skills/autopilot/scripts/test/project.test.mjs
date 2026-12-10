// project.mjs の決まり（キーの割り出し、設定の重ね合わせと確かめ）を確かめる
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { gateHash, gateOf, keyFromUrl, merge, problems, SKILL_ROOT } from '../project.mjs';

const defaults = JSON.parse(fs.readFileSync(path.join(SKILL_ROOT, 'defaults.json'), 'utf8'));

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

test('既定の設定は、そのままで正しい', () => {
  assert.deepEqual(problems(defaults), []);
});

test('重ね合わせ: 項目ごとに上書きし、gates は丸ごと置き換える', () => {
  const c = merge(defaults, { limit: 2, gates: [{ name: 'test', kind: 'pass', run: 'npm test' }] });
  assert.equal(c.limit, 2);
  assert.equal(c.max_rounds, defaults.max_rounds);
  assert.deepEqual(c.gates.map((g) => g.name), ['test']);
  assert.deepEqual(problems(c), []);
});

test('確かめ: 形の違う設定を、理由をつけて断る', () => {
  const bad = (over) => problems(merge(defaults, over));
  assert.ok(bad({ limit: 0 }).some((x) => x.includes('limit')));
  assert.ok(bad({ gates: [] }).some((x) => x.includes('gates')));
  assert.ok(bad({ extra: 1 }).some((x) => x.includes('extra')));
  assert.ok(bad({ gates: [{ name: 'A b', kind: 'pass', run: 'x' }] }).some((x) => x.includes('name')));
  assert.ok(bad({ gates: [{ name: 'a', kind: 'lint', run: 'x' }] }).some((x) => x.includes('kind')));
  assert.ok(bad({ gates: [{ name: 'a', kind: 'pass', run: '' }] }).some((x) => x.includes('run')));
  assert.ok(bad({ gates: [{ name: 'a', kind: 'pass', run: 'x' }, { name: 'a', kind: 'pass', run: 'y' }] }).some((x) => x.includes('重なる')));
  assert.ok(bad({ gates: [{ name: 'a', kind: 'pass', run: 'x', rules: ['r.md'] }] }).some((x) => x.includes('findings')));
  assert.ok(bad({ gates: [{ name: 'a', kind: 'findings', run: 'x', paths: ['../x'] }] }).some((x) => x.includes('paths')));
  assert.ok(bad({ gates: [{ name: 'a', kind: 'findings', run: 'x', prompt: '/etc/x' }] }).some((x) => x.includes('prompt')));
  assert.ok(bad({ gates: [{ name: 'a', kind: 'pass', run: 'x', timeout: 0 }] }).some((x) => x.includes('timeout')));
  assert.ok(bad({ gates: [{ name: 'a', kind: 'pass', run: 'x', when: 1 }] }).some((x) => x.includes('when')));
  assert.ok(bad({ deny: ['x'] }).some((x) => x.includes('deny')));
  assert.ok(bad({ deny: [{ pattern: '(' }] }).some((x) => x.includes('正規表現')));
  assert.ok(bad({ allow: [''] }).some((x) => x.includes('allow')));
  assert.ok(bad({ base: '' }).some((x) => x.includes('base')));
});

test('関所の定義: 既定で埋め、定義が変われば指紋も変わる', () => {
  const c = merge(defaults, { gates: [{ name: 'a', kind: 'pass', run: 'x' }, { name: 'b', kind: 'pass', run: 'y', max_rounds: 5 }] });
  const a = gateOf(c, 'a');
  assert.equal(a.max_rounds, defaults.max_rounds);
  assert.equal(a.timeout, defaults.timeout);
  assert.equal(gateOf(c, 'b').max_rounds, 5);
  assert.equal(gateOf(c, 'z'), null);
  assert.equal(gateHash(a), gateHash({ ...a }));
  assert.equal(gateHash(a), gateHash(Object.fromEntries(Object.entries(a).reverse())));
  assert.notEqual(gateHash(a), gateHash({ ...a, run: 'x2' }));
});
