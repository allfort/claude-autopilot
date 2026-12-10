# autopilot のスクリプトが共有するもの。source して使う。
# 状態と記録は Git の共通のディレクトリ（<.git>/autopilot）に置く。worktree からも同じ記録を読み書きでき、コミットには入らない。

scripts_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
skill_dir=$(dirname "$scripts_dir")

die() {
  printf 'autopilot: %s\n' "$*" >&2
  exit "${die_code:-2}"
}

say() {
  printf 'autopilot: %s\n' "$*" >&2
}

state_dir() {
  local dir
  dir="$(git rev-parse --path-format=absolute --git-common-dir)/autopilot"
  mkdir -p "$dir"
  printf '%s\n' "$dir"
}

project() {
  node "$scripts_dir/project.mjs" "$@"
}

# origin/<base> を取り直す。並べた作業が同じ参照を同時に取ると参照の鍵がぶつかるので、少し待ってやり直す
fetch_base() {
  local base=$1 i err
  for i in 1 2 3 4 5 6 7 8 9 10; do
    if err=$(git fetch --quiet origin "refs/heads/$base:refs/remotes/origin/$base" 2>&1); then return 0; fi
    grep -qE 'cannot lock ref|unable to (create|update)|\.lock' <<<"$err" || break
    sleep $((1 + RANDOM % 2))
  done
  printf '%s\n' "$err" >&2
  return 1
}

# 秒を区切って動かす。macOS には timeout がないので、perl の alarm で止める（止めたら終了コード 142）
run_with_timeout() {
  local seconds=$1
  shift
  perl -e 'alarm shift @ARGV; exec @ARGV or die "exec: $!"' "$seconds" "$@"
}

# 未追跡のファイルとサブモジュールの変更も数え（設定で隠さない）、git status が失敗したら 1
clean() {
  local s
  s=$(git -c status.showUntrackedFiles=all status --porcelain --untracked-files=all --ignore-submodules=none) || return 1
  [ -z "$s" ]
}

# origin/<base> を取り込む。ぶつかったら、取り込みをやめて元に戻し、止める（作業員に解かせる）
merge_base() {
  local base=$1 conflicts
  if ! git merge --quiet --no-edit "origin/$base" >&2; then
    conflicts=$(git diff --name-only --diff-filter=U | paste -sd, -)
    git merge --abort || true
    die "origin/$base を取り込むとぶつかる: ${conflicts}。git merge origin/$base でぶつかりを解いてコミットし、走らせ直す"
  fi
  say "origin/$base を取り込んだ"
}

# ブランチの名前を、ファイルの名前に使える形にする
slug() {
  printf '%s' "$1" | tr '/' '_' | tr -c 'A-Za-z0-9._-' '-'
}

# 検査の段 <id> が、<SHA> で、いまの定義（<指紋>）のまま通った記録があるか
step_passed() {
  local sha=$1 name=$2 hash=$3 record
  record="$(state_dir)/steps/$sha/$name.json"
  [ -f "$record" ] && jq -e --arg sha "$sha" --arg hash "$hash" '.sha == $sha and .verdict == "pass" and .hash == $hash' "$record" >/dev/null
}

# gh pr view <ブランチ> を、PR の HEAD が <SHA> になるまで読み直す（push の直後は、GitHub への反映が遅れる）。
# 最後に読んだ JSON を出す。HEAD が <SHA> なら 0、読み直しきっても違えば 1、PR を読めなければ 2。
pr_view_head() {
  local ref=$1 want=$2 fields=$3 info i tries=${AUTOPILOT_PR_HEAD_TRIES:-6}
  for ((i = 1; ; i++)); do
    info=$(run_with_timeout 60 "${AUTOPILOT_GH:-gh}" pr view "$ref" --json "$fields" 2>/dev/null) || return 2
    [ "$(jq -r .headRefOid <<<"$info")" != "$want" ] && [ "$i" -lt "$tries" ] || break
    sleep "${AUTOPILOT_PR_HEAD_WAIT:-5}"
  done
  printf '%s\n' "$info"
  [ "$(jq -r .headRefOid <<<"$info")" = "$want" ]
}
