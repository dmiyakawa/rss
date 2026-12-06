#!/bin/sh
# 画面をビルドし、API と一緒に /var/www/html/restricted/rss/ へ置く。
# 置き場所は利用者の所有なので sudo は要らない。データ(/var/lib/rss)には触らない。
# 使い方: deploy/deploy-app.sh [置き場所]
set -eu
here=$(cd "$(dirname "$0")/.." && pwd)
dest=${1:-/var/www/html/restricted/rss}
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

(cd "$here/web" && npm run -s build >/dev/null)
"$here/scripts/stage.sh" "$work/stage" >/dev/null
mkdir -p "$dest"
# assets/ のファイル名は中身のハッシュ付きなので、古いものは消してよい
rsync -a --delete "$work/stage/" "$dest/"
echo "配置しました: $dest"
