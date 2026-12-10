#!/usr/bin/env bash
# レビューの段（autopilot/review）の同梱のレビュー役（reviewer: codex）。step.sh が呼ぶ。
# 入力（環境変数）: AUTOPILOT_PROMPT（頼み方のファイル）、AUTOPILOT_SNAPSHOT（HEAD を切り出した読むだけの checkout）
# 出力: 標準出力に {"findings":[{"level","issue"}]}。失敗したら 0 以外で終わる。
set -euo pipefail
command -v codex >/dev/null || { echo 'codex が見つからない' >&2; exit 1; }
codex login status >/dev/null 2>&1 || { echo 'Codex にログインしていない。codex login を実行する' >&2; exit 1; }
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
cat >"$tmp/schema.json" <<'JSON'
{"type":"object","additionalProperties":false,"required":["findings"],"properties":{"findings":{"type":"array","items":{"type":"object","additionalProperties":false,"required":["level","issue"],"properties":{"level":{"type":"string","enum":["must","should","want","nit"]},"issue":{"type":"string"}}}}}}
JSON
codex exec --ephemeral --sandbox read-only -C "$AUTOPILOT_SNAPSHOT" \
  --output-schema "$tmp/schema.json" -o "$tmp/result.json" - <"$AUTOPILOT_PROMPT" >"$tmp/codex.log" 2>&1 || {
  tail -n 20 "$tmp/codex.log" >&2
  exit 1
}
cat "$tmp/result.json"
