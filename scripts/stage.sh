#!/bin/sh
# ビルド済みの画面(web/dist)と API(api/)、cron の処理(bin/)を、本番と同じ並びで1つのディレクトリにまとめる。
# 使い方: scripts/stage.sh <出力先>   (出力先の中身は消して作り直す)
set -eu
here=$(cd "$(dirname "$0")/.." && pwd)
out=${1:?出力先を指定してください}
[ -f "$here/web/dist/index.html" ] || { echo "web/dist がありません。先に web で npm run build を実行してください" >&2; exit 1; }
mkdir -p "$out"
find "$out" -mindepth 1 -delete
cp -R "$here/web/dist/." "$out/"
cp "$here/api/api.php" "$out/"
cp -R "$here/api/lib" "$out/lib"
cp -R "$here/bin" "$out/bin"
echo "staged: $out"
