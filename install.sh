#!/usr/bin/env bash
# ~/.claude にシンボリックリンクを張る。もうあるリンクは張り直し、リンクでないファイルがあれば止める。
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
link() {
  local src=$1 dst=$2
  mkdir -p "$(dirname "$dst")"
  if [ -e "$dst" ] && [ ! -L "$dst" ]; then
    echo "install: リンクでないものがある。片付けてから走らせ直す: $dst" >&2
    exit 1
  fi
  ln -sfn "$src" "$dst"
  echo "install: $dst -> $src"
}
link "$here/skills/autopilot" "$HOME/.claude/skills/autopilot"
link "$here/skills/autopilot-plan" "$HOME/.claude/skills/autopilot-plan"
link "$here/agents/autopilot-worker.md" "$HOME/.claude/agents/autopilot-worker.md"
chmod +x "$here"/skills/autopilot/scripts/*.sh "$here"/skills/autopilot/reviewers/*.sh "$here"/skills/autopilot/scripts/test/*.sh
