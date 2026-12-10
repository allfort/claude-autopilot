#!/usr/bin/env bash
# レビューの段（autopilot/review）の同梱のレビュー役（reviewer: claude）。step.sh が呼ぶ。Claude Code を、読む道具と git の読むコマンドだけで、頭から走らせる。
# 入力（環境変数）: AUTOPILOT_PROMPT（頼み方のファイル）、AUTOPILOT_SNAPSHOT（HEAD を切り出した読むだけの checkout）
# 出力: 標準出力に {"findings":[{"level","issue"}]}。失敗したら 0 以外で終わる。
# 環境変数: AUTOPILOT_CLAUDE_MODEL（使うモデル。省くと Claude Code の既定）
set -euo pipefail
command -v claude >/dev/null || { echo 'claude が見つからない' >&2; exit 1; }
schema='{"type":"object","additionalProperties":false,"required":["findings"],"properties":{"findings":{"type":"array","items":{"type":"object","additionalProperties":false,"required":["level","issue"],"properties":{"level":{"type":"string","enum":["must","should","want","nit"]},"issue":{"type":"string"}}}}}}'
model=()
[ -z "${AUTOPILOT_CLAUDE_MODEL:-}" ] || model=(--model "$AUTOPILOT_CLAUDE_MODEL")
cd "$AUTOPILOT_SNAPSHOT"
out=$(claude -p ${model[@]+"${model[@]}"} --output-format json --json-schema "$schema" \
  --tools 'Read,Grep,Glob,Bash' \
  --allowedTools 'Read' 'Grep' 'Glob' 'Bash(git diff:*)' 'Bash(git log:*)' 'Bash(git show:*)' 'Bash(git grep:*)' \
  --permission-mode dontAsk <"$AUTOPILOT_PROMPT") || true
if jq -e '.is_error == true' <<<"$out" >/dev/null 2>&1; then
  echo "Claude が失敗した: $(jq -r '.result // "理由なし"' <<<"$out")（ログインは claude を対話で開いて確かめる）" >&2
  exit 1
fi
# 決めた形の答えは structured_output に入る。なければ result の文字列を JSON として読む
jq -e '.structured_output // (.result | fromjson)' <<<"$out" || {
  echo "Claude の答えを読めない: $(head -c 1000 <<<"$out")" >&2
  exit 1
}
