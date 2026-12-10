#!/usr/bin/env bash
# スクリプトのテストを全部走らせる
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
node --test "$here"/*.test.mjs
bash "$here/gate.test.sh"
