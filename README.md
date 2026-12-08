# rss

自分用の、1人で使う RSS リーダー。tt-rss の代わりに作った。
キーボードだけで読み進められることと、キーの割り当てを自由に変えられることを重視している。

- 左にカテゴリとフィード(未読数つき)、中央に記事の一覧、右に本文を出す 3 ペインの画面
- `n` / `p` で記事を移り、`s` でクリップ、`c` で既読の記事を一覧から外す。割り当ては設定画面で変えられる
- RSS 2.0、RSS 1.0(RDF)、Atom を読める。サイトの URL を入れると、ページに書かれたフィードを探して登録する
- フィードはカテゴリ(1 階層)に分けられる。OPML で書き出し・取り込みができる
- クリップした記事は自動では消さない。それ以外は、既読・未読ごとに決めた日数がたつと消す
- ライト・ダークの配色は OS の設定に従う

## 構成

| 部分 | 使っているもの |
|---|---|
| 画面 | Vue 3 + TypeScript + Vite(ビルドした静的ファイルを置く) |
| API | PHP(mod_php、外部ライブラリなし) |
| データ | SQLite(ファイル 1 つ。コピーすればバックアップになる) |
| 定期取得 | cron から `bin/fetch.php` を実行する |
| 認証 | アプリには持たず、Apache 側の認証に任せる |

メモリの少ないホスト(1GB)で動かすため、常駐プロセスや DB サーバは持たない。

フィードの本文は外から来る HTML なので、取り込むときにサーバ側で無害化してから保存する(`api/lib/sanitize.php`)。
加えて、画面に CSP を付け、本文の中のスクリプトが動かないようにしている。

## ディレクトリ

```
docs/       要件(requirements.md)と設計(design.md)
web/        画面(Vite)
api/        API(api.php と lib/*.php)
bin/        cron から実行する取得の処理(fetch.php)
tests/api/  API のテスト
tests/e2e/  ブラウザでの通し確認
deploy/     Apache と cron の設定例、デプロイの手順とスクリプト
scripts/    開発用のスクリプト
```

## 開発

Node(バージョンは `.nvmrc`)と、PHP 8.4 以上(pdo_sqlite、curl、dom)が要る。

```sh
nvm use
npm install && npm --prefix web install

# API を PHP の組み込みサーバで動かす
mkdir -p /tmp/rss-data
RSS_DATA_DIR=/tmp/rss-data RSS_DEV_USER=dev php -S 127.0.0.1:8080 -t api scripts/dev-router.php

# 別の端末で画面を動かす(/api.php は上のサーバへ転送される)
npm --prefix web run dev
```

## テスト

```sh
npm run test:api   # フィードの読み取り、重複の防止、古い記事の削除、無害化、API
npm run test:web   # キー操作などの画面の処理
npm run test:e2e   # ビルドしてブラウザで通して確かめる
```

## デプロイ

手順は [deploy/README.md](deploy/README.md) を参照。
