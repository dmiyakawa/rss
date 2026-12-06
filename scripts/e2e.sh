#!/bin/sh
# 画面をビルドし、API と一緒にまとめて、ブラウザでの通し確認を実行する。
# 使い方: scripts/e2e.sh [スクリーンショットの出力先]   (省略時は一時ディレクトリ)
set -eu
here=$(cd "$(dirname "$0")/.." && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
shots=${1:-$work/shots}
mkdir -p "$shots"
(cd "$here/web" && npm run -s build >/dev/null)
"$here/scripts/stage.sh" "$work/stage" >/dev/null
node "$here/tests/e2e/app.e2e.mjs" "$work/stage" "$shots"
echo "スクリーンショット: $shots"
