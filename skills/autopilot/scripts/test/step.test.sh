#!/usr/bin/env bash
# step.sh と open-pr.sh を、一時のリポジトリと偽の gh、偽のレビュー役で確かめる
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
  if [ "$rc" = "$want" ]; then ok "$name"; else ng "${name}（終了コード ${rc}、期待 ${want}）"; sed 's/^/  # /' "$tmp/err"; fi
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
echo '{ "max_rounds": 2 }' >"$tmp/projects/test-repo/config.json"
cat >"$tmp/projects/test-repo/worker.yml" <<EOF
name: テスト
steps:
  - id: build
    prompt: 作る
  - id: check
    run: test -f ok.txt
  - id: review
    uses: autopilot/review
    with:
      run: cp "\$AUTOPILOT_PROMPT" $tmp/prompt.md; cat $tmp/findings.json
      focus: 名前の付け方を見る
    on-fix: build
  - id: db
    uses: autopilot/review
    with:
      run: echo '{"findings":[{"level":"must","issue":"制約がない"}]}'
    paths: [db/**]
  - id: pr
    uses: autopilot/open-pr
EOF
echo '受け入れ条件: ok.txt を足す' >"$tmp/criteria.md"
echo 'conventions: テストは先に書く' >"$tmp/projects/test-repo/conventions.md"
export AUTOPILOT_GH="$tmp/gh" AUTOPILOT_PROJECT_KEY=test-repo AUTOPILOT_PROJECTS_DIR="$tmp/projects" AUTOPILOT_PR_HEAD_WAIT=0 AUTOPILOT_STEP_BUDGET=60

expect '差分がなければ止める' 2 "$scripts/step.sh" check "$tmp/criteria.md"
echo wip >wip.txt
expect 'コミットしていない変更があれば止める' 2 "$scripts/step.sh" check "$tmp/criteria.md"
git add . && git commit -qm wip
expect '知らない段は止める' 2 "$scripts/step.sh" nope "$tmp/criteria.md"
expect '指示の段は走らせない' 2 "$scripts/step.sh" build "$tmp/criteria.md"
expect 'コマンドの段: 落ちたら要修正' 1 "$scripts/step.sh" check "$tmp/criteria.md"
grep -q '^- \[must\] check が落ちた' "$tmp/err" && ok '落ちた段を must として出す' || ng '落ちた段を must として出す'

echo ok >ok.txt
git add . && git commit -qm ok
expect 'コマンドの段: 通ったら通過を記録する' 0 "$scripts/step.sh" check "$tmp/criteria.md"
[ "$(cat "$tmp/out")" = "$(git rev-parse HEAD)" ] && ok '通過したら SHA を出す' || ng '通過したら SHA を出す'
expect '同じ SHA では走らせ直さない' 0 "$scripts/step.sh" check "$tmp/criteria.md"
grep -q '走らせ直さない' "$tmp/err" && ok '前の通過を使う' || ng '前の通過を使う'

expect 'レビューの段: should があれば要修正（1回目）' 1 "$scripts/step.sh" review "$tmp/criteria.md"
grep -q '^- \[should\] テストがない' "$tmp/err" && ok 'should を直す指摘として出す' || ng 'should を直す指摘として出す'
grep -q '^  \[nit\] 名前' "$tmp/err" && ok 'nit は直さない指摘として出す' || ng 'nit は直さない指摘として出す'
grep -q 'ok.txt を足す' "$tmp/prompt.md" && grep -q 'テストは先に書く' "$tmp/prompt.md" && grep -q '名前の付け方を見る' "$tmp/prompt.md" &&
  ok '頼み方に受け入れ条件、conventions.md、観点が入る' || ng '頼み方に受け入れ条件、conventions.md、観点が入る'
grep -q '段 build からやり直す' "$tmp/err" && ok '要修正では on-fix の段に戻す' || ng '要修正では on-fix の段に戻す'
expect 'レビューの段: 要修正が上限に達したら相談（2回目）' 3 "$scripts/step.sh" review "$tmp/criteria.md"
grep -q 'Previous rounds of this review' "$tmp/prompt.md" && grep -q '### Round 1 at' "$tmp/prompt.md" && grep -q '^- \[should\] テストがない' "$tmp/prompt.md" &&
  ok '2回目の頼み方に、前の回の指摘を渡す' || ng '2回目の頼み方に、前の回の指摘を渡す'

expect '通っていない検査の段があれば PR にしない' 2 "$scripts/open-pr.sh" '題' "$tmp/criteria.md"
grep -q 'review' "$tmp/err" && ok '通っていない段の名前を出す' || ng '通っていない段の名前を出す'

echo '{"findings":[{"level":"want","issue":"あとで"}]}' >"$tmp/findings.json"
echo fix >>ok.txt
git add . && git commit -qm fix
expect '直した SHA ではコマンドの段を通し直す' 0 "$scripts/step.sh" check "$tmp/criteria.md"
expect 'レビューの段: want だけなら通過' 0 "$scripts/step.sh" review "$tmp/criteria.md"
grep -q "git diff $(git rev-parse HEAD~1) $(git rev-parse HEAD)" "$tmp/prompt.md" &&
  ok '前の回からの差分を示す' || ng '前の回からの差分を示す'
grep -q '### Round 2 at' "$tmp/prompt.md" && ok '回を重ねて残す' || ng '回を重ねて残す'
expect 'paths に触れていない段は通過として記録する' 0 "$scripts/step.sh" db "$tmp/criteria.md"
grep -q 'paths に触れていない' "$tmp/err" && ok '触れていないことを知らせる' || ng '触れていないことを知らせる'

echo '本文' >"$tmp/body-in.md"
expect '全部の検査の段が HEAD で通れば PR にする' 0 "$scripts/open-pr.sh" '題' "$tmp/body-in.md"
grep -q '^pr=5 url=https://example.com/pr/5 head=' "$tmp/out" && ok 'PR の番号と URL を出す' || ng 'PR の番号と URL を出す'
[ "$(git rev-parse origin/autopilot/1/2)" = "$(git rev-parse HEAD)" ] && ok 'ブランチを push した' || ng 'ブランチを push した'
grep -q "autopilot が確かめた SHA: \`$(git rev-parse HEAD)\`（段: check、review、db）" "$tmp/body.md" &&
  ok 'PR の説明に確かめた SHA と段を足す' || ng 'PR の説明に確かめた SHA と段を足す'

mkdir db && echo 'create table x();' >db/1.sql
git add . && git commit -qm db
"$scripts/step.sh" check "$tmp/criteria.md" >/dev/null 2>&1
"$scripts/step.sh" review "$tmp/criteria.md" >/dev/null 2>&1
expect 'paths に触れたら走らせる' 1 "$scripts/step.sh" db "$tmp/criteria.md"
expect 'paths の段が通らなければ PR を更新しない' 2 "$scripts/open-pr.sh" '題' "$tmp/body-in.md"

# main が進んでいたら、段の前に取り込む
git switch -q main
echo other >other.txt && git add . && git commit -qm other && git push -q origin main
git switch -q autopilot/1/2
echo more >>ok.txt && git add . && git commit -qm more
expect 'origin/main が進んでいれば取り込んでから走らせる' 0 "$scripts/step.sh" check "$tmp/criteria.md"
git merge-base --is-ancestor origin/main HEAD && ok '取り込んだ' || ng '取り込んだ'

[ "$fails" = 0 ] || { echo "$fails 件落ちた"; exit 1; }
echo 'step.test.sh: すべて通った'
