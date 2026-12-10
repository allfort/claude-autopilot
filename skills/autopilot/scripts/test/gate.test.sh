#!/usr/bin/env bash
# gate.sh と open-pr.sh を、一時のリポジトリと偽の gh、偽のレビュー役で確かめる
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
scripts=$(dirname "$here")
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
fails=0
ok() { printf 'ok - %s\n' "$1"; }
ng() { printf 'not ok - %s\n' "$1"; fails=$((fails + 1)); }
expect() { # expect <名前> <終了コード> <コマンド...>
  local name=$1 want=$2 rc=0
  shift 2
  "$@" >"$tmp/out" 2>"$tmp/err" || rc=$?
  if [ "$rc" = "$want" ]; then ok "$name"; else ng "$name（終了コード $rc、期待 $want）"; sed 's/^/  # /' "$tmp/err"; fi
}

cd "$tmp"
git init -q --bare -b main origin.git
git init -q -b main repo
cd repo
git config user.email t@example.com
git config user.name t
echo base >README.md
git add . && git commit -qm init
git remote add origin ../origin.git
git push -q -u origin main
git switch -qc autopilot/1/2

# 偽の gh: PR を pr.json に持つ
cat >"$tmp/gh" <<EOF
#!/usr/bin/env bash
f="$tmp/pr.json"
case "\$1 \$2" in
  "pr view") [ -f "\$f" ] || exit 1; jq --arg h "\$(git rev-parse "origin/\$(git symbolic-ref --short HEAD)")" '. + {headRefOid: \$h}' "\$f" ;;
  "pr create") echo '{"number":5,"state":"OPEN","url":"https://example.com/pr/5"}' >"\$f"; cp "\${@: -1}" "$tmp/body.md" ;;
  "pr edit") cp "\${@: -1}" "$tmp/body.md" ;;
  *) exit 1 ;;
esac
EOF
chmod +x "$tmp/gh"
# 偽のレビュー役: findings.json をそのまま返し、頼み方を残す
echo '{"findings":[{"level":"should","issue":"テストがない"},{"level":"nit","issue":"名前"}]}' >"$tmp/findings.json"
mkdir -p "$tmp/projects/test-repo"
cat >"$tmp/projects/test-repo/config.json" <<EOF
{
  "max_rounds": 2,
  "gates": [
    { "name": "check", "kind": "pass", "run": "test -f ok.txt" },
    { "name": "review", "kind": "findings", "run": "cp \"\$AUTOPILOT_PROMPT\" $tmp/prompt.md; cat $tmp/findings.json" },
    { "name": "db", "kind": "findings", "run": "echo '{\"findings\":[{\"level\":\"must\",\"issue\":\"制約がない\"}]}'", "paths": ["db/**"] }
  ]
}
EOF
echo '受け入れ条件: ok.txt を足す' >"$tmp/criteria.md"
echo 'conventions: テストは先に書く' >"$tmp/projects/test-repo/conventions.md"
export AUTOPILOT_GH="$tmp/gh" AUTOPILOT_PROJECT_KEY=test-repo AUTOPILOT_PROJECTS_DIR="$tmp/projects" AUTOPILOT_PR_HEAD_WAIT=0 AUTOPILOT_GATE_BUDGET=60

expect '差分がなければ止める' 2 "$scripts/gate.sh" check "$tmp/criteria.md"
echo wip >wip.txt
expect 'コミットしていない変更があれば止める' 2 "$scripts/gate.sh" check "$tmp/criteria.md"
git add . && git commit -qm wip
expect '知らない関所は止める' 2 "$scripts/gate.sh" nope "$tmp/criteria.md"
expect '合否の関所: 落ちたら要修正' 1 "$scripts/gate.sh" check "$tmp/criteria.md"
grep -q '^- \[must\] check が落ちた' "$tmp/err" && ok '落ちた関所を must として出す' || ng '落ちた関所を must として出す'

echo ok >ok.txt
git add . && git commit -qm ok
expect '合否の関所: 通ったら通過を記録する' 0 "$scripts/gate.sh" check "$tmp/criteria.md"
[ "$(cat "$tmp/out")" = "$(git rev-parse HEAD)" ] && ok '通過したら SHA を出す' || ng '通過したら SHA を出す'
expect '同じ SHA では走らせ直さない' 0 "$scripts/gate.sh" check "$tmp/criteria.md"
grep -q '走らせ直さない' "$tmp/err" && ok '前の通過を使う' || ng '前の通過を使う'

expect '指摘の関所: should があれば要修正（1回目）' 1 "$scripts/gate.sh" review "$tmp/criteria.md"
grep -q '^- \[should\] テストがない' "$tmp/err" && ok 'should を直す指摘として出す' || ng 'should を直す指摘として出す'
grep -q '^  \[nit\] 名前' "$tmp/err" && ok 'nit は直さない指摘として出す' || ng 'nit は直さない指摘として出す'
grep -q 'ok.txt を足す' "$tmp/prompt.md" && grep -q 'テストは先に書く' "$tmp/prompt.md" &&
  ok '頼み方に受け入れ条件と conventions.md が入る' || ng '頼み方に受け入れ条件と conventions.md が入る'
expect '指摘の関所: 要修正が上限に達したら相談（2回目）' 3 "$scripts/gate.sh" review "$tmp/criteria.md"

expect '通っていない関所があれば PR にしない' 2 "$scripts/open-pr.sh" '題' "$tmp/criteria.md"
grep -q 'review' "$tmp/err" && ok '通っていない関所の名前を出す' || ng '通っていない関所の名前を出す'

echo '{"findings":[{"level":"want","issue":"あとで"}]}' >"$tmp/findings.json"
echo fix >>ok.txt
git add . && git commit -qm fix
expect '直した SHA では合否の関所を通し直す' 0 "$scripts/gate.sh" check "$tmp/criteria.md"
expect '指摘の関所: want だけなら通過' 0 "$scripts/gate.sh" review "$tmp/criteria.md"
expect 'paths に触れていない関所は通過として記録する' 0 "$scripts/gate.sh" db "$tmp/criteria.md"
grep -q 'paths に触れていない' "$tmp/err" && ok '触れていないことを知らせる' || ng '触れていないことを知らせる'

echo '本文' >"$tmp/body-in.md"
expect '全部の関所が HEAD で通れば PR にする' 0 "$scripts/open-pr.sh" '題' "$tmp/body-in.md"
grep -q '^pr=5 url=https://example.com/pr/5 head=' "$tmp/out" && ok 'PR の番号と URL を出す' || ng 'PR の番号と URL を出す'
[ "$(git rev-parse origin/autopilot/1/2)" = "$(git rev-parse HEAD)" ] && ok 'ブランチを push した' || ng 'ブランチを push した'
grep -q "autopilot が確かめた SHA: \`$(git rev-parse HEAD)\`（関所: check、review、db）" "$tmp/body.md" &&
  ok 'PR の説明に確かめた SHA と関所を足す' || ng 'PR の説明に確かめた SHA と関所を足す'

mkdir db && echo 'create table x();' >db/1.sql
git add . && git commit -qm db
"$scripts/gate.sh" check "$tmp/criteria.md" >/dev/null 2>&1
"$scripts/gate.sh" review "$tmp/criteria.md" >/dev/null 2>&1
expect 'paths に触れたら走らせる' 1 "$scripts/gate.sh" db "$tmp/criteria.md"
expect 'paths の関所が通らなければ PR を更新しない' 2 "$scripts/open-pr.sh" '題' "$tmp/body-in.md"

# main が進んでいたら、関所の前に取り込む
git switch -q main
echo other >other.txt && git add . && git commit -qm other && git push -q origin main
git switch -q autopilot/1/2
echo more >>ok.txt && git add . && git commit -qm more
expect 'origin/main が進んでいれば取り込んでから走らせる' 0 "$scripts/gate.sh" check "$tmp/criteria.md"
git merge-base --is-ancestor origin/main HEAD && ok '取り込んだ' || ng '取り込んだ'

[ "$fails" = 0 ] || { echo "$fails 件落ちた"; exit 1; }
echo 'gate.test.sh: すべて通った'
