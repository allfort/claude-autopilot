#!/usr/bin/env bash
# worker.yml の uses: autopilot/open-pr の段。作業員のブランチを PR にする。worker.yml の検査の段が全部、いまの HEAD で、
# いまの定義のまま通っているときだけ push し、PR を作るか更新する。
# 作業員は push と gh を直接使わず、これを通す。PR の説明の末尾に、確かめた SHA と通した段を足す。
# 止める場合（どれも 2 で終わり、push しない）:
#   base にいる、ブランチにいない、コミットしていない変更がある、origin/<base> からの差分がない
#   HEAD で通っていない検査の段がある（step.sh で通してから走らせ直す）
#   ブランチの PR が、もう閉じているかマージされている
#   push したあと、PR の HEAD が、読み直しても push した SHA にならない
# 通ったら、標準出力に `pr=<番号> url=<URL> head=<SHA>` を出す。
#
# 使い方: open-pr.sh <PR の題> <PR の説明のファイル>
# 環境変数: AUTOPILOT_GH（gh の代わりに呼ぶコマンド。テスト用）、AUTOPILOT_PR_HEAD_TRIES と AUTOPILOT_PR_HEAD_WAIT（lib.sh）
set -euo pipefail
# shellcheck source=lib.sh
source "$(cd "$(dirname "$0")" && pwd)/lib.sh"

title=${1:-}
body=${2:-}
[ -n "$title" ] || die 'PR の題を渡す'
[ -s "$body" ] || die "PR の説明のファイルが空か、ない: $body"
body=$(cd "$(dirname "$body")" && pwd)/$(basename "$body")
cd "$(git rev-parse --show-toplevel)"
gh=${AUTOPILOT_GH:-gh}

cfg=$(project config) || exit 2
base=$(jq -r .base <<<"$cfg")
branch=$(git symbolic-ref --quiet --short HEAD) || die 'ブランチにいない'
[ "$branch" != "$base" ] || die "$base からは PR にしない。作業のブランチで走らせる"
clean || die 'コミットしていない変更がある。コミットしてから走らせる'
head=$(git rev-parse HEAD)
[ "$(git rev-list --count "origin/$base..HEAD")" -gt 0 ] || die "origin/$base からの差分がない"

missing=()
passed=()
pr_step=$(project workflow | jq -r '.steps[] | select(.kind == "autopilot/open-pr") | .id') || exit 2
while IFS= read -r name; do
  [ -n "$name" ] || continue
  hash=$(project step "$name" | jq -r .hash)
  if step_passed "$head" "$name" "$hash"; then passed+=("$name"); else missing+=("$name"); fi
done < <(project checks-before "$pr_step")
[ ${#missing[@]} = 0 ] ||
  die "HEAD $head で通っていない検査の段がある: ${missing[*]}。step.sh で、並んだ順に通してから走らせ直す"

full=$(mktemp)
trap 'rm -f "$full"' EXIT
{
  cat "$body"
  printf '\n---\nautopilot が確かめた SHA: `%s`（段: %s）\n' "$head" "$(IFS=,; echo "${passed[*]}" | sed 's/,/、/g')"
} >"$full"

existing=$(run_with_timeout 60 "$gh" pr view "$branch" --json number,state,url 2>/dev/null || true)
if [ -n "$existing" ]; then
  [ "$(jq -r .state <<<"$existing")" = OPEN ] || die "ブランチ $branch の PR は $(jq -r .state <<<"$existing")。まとめ役に報告する"
  run_with_timeout 60 "$gh" pr edit "$(jq -r .number <<<"$existing")" --title "$title" --body-file "$full" >&2
fi
git push --quiet -u origin "$branch" >&2
if [ -z "$existing" ]; then
  run_with_timeout 60 "$gh" pr create --base "$base" --head "$branch" --title "$title" --body-file "$full" >&2
fi
rc=0
info=$(pr_view_head "$branch" "$head" number,url,headRefOid) || rc=$?
[ "$rc" != 2 ] || die "push した $branch の PR を読めない"
[ "$rc" = 0 ] ||
  die "PR の HEAD が、${AUTOPILOT_PR_HEAD_TRIES:-6} 回読み直しても push した $head と違う（$(jq -r .headRefOid <<<"$info")）。同じ形で走らせ直す"
say "PR にした: $(jq -r .url <<<"$info")"
printf 'pr=%s url=%s head=%s\n' "$(jq -r .number <<<"$info")" "$(jq -r .url <<<"$info")" "$head"
