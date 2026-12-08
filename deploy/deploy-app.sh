#!/bin/sh
# 画面をビルドし、API と一緒に置き場所へ置く。置き場所はこのマシン上のパスか、ssh で入れる「ホスト:パス」。
# ビルドは手元で行うので、置き場所のホストに Node やソースは要らない(rsync だけ要る)。
# 置き場所は利用者の所有なので sudo は要らない。データ(/var/lib/rss)には触らない。
# 使い方: deploy/deploy-app.sh [-n] [置き場所]   (既定: /var/www/html/restricted/rss。例: myhost:/var/www/html/restricted/rss)
#   -n  何も変えずに、置き換わるファイルを表示するだけ(rsync --dry-run)
set -eu
here=$(cd "$(dirname "$0")/.." && pwd)
dry=
if [ "${1:-}" = "-n" ]; then dry=1; shift; fi
dest=${1:-/var/www/html/restricted/rss}
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

# Node の版を .nvmrc に合わせる(違う版でビルドしたものを置かないように)
want=$(tr -d ' v\n' < "$here/.nvmrc")
have=$(node -v 2>/dev/null | sed 's/^v//; s/\..*//')
[ "$have" = "$want" ] || { echo "Node $want が要ります(今は ${have:-なし})。先に nvm use を実行してください" >&2; exit 1; }

(cd "$here/web" && npm run -s build >/dev/null)
"$here/scripts/stage.sh" "$work/stage" >/dev/null

# assets/ のファイル名は中身のハッシュ付きなので、古いものは消してよい
case "$dest" in
    /*) local_dest=1 ;;
    *:*) local_dest= ;;
    *) local_dest=1 ;;
esac
if [ -n "$dry" ]; then
    # 毎回ビルドし直すので時刻と権限は比べず、中身が変わるファイルだけを出す
    rsync -rl --delete --checksum --dry-run --itemize-changes "$work/stage/" "$dest/"
    echo "(確認のみ。置き場所は変えていません: $dest)"
    exit 0
fi
if [ -n "$local_dest" ]; then
    mkdir -p "$dest"
else
    ssh "${dest%%:*}" mkdir -p "${dest#*:}"
fi
rsync -a --delete "$work/stage/" "$dest/"
echo "配置しました: $dest"
