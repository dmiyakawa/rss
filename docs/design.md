# rss 設計

要件は [requirements.md](./requirements.md) を参照。項目番号(R1 など)はそちらと対応する。

## 全体構成

```
ブラウザ
  └─ https://example.com/restricted/rss/          (mod_auth_openidc で保護)
       ├─ index.html, assets/*     … Vite でビルドした静的ファイル
       └─ api.php/...              … PHP の API(PATH_INFO で振り分け)

cron(www-data、15 分ごと)
  └─ php bin/fetch.php             … 取得の時期が来たフィードを取りに行き、古い記事を削除する

/var/lib/rss/                (www-data 所有、Web からは見えない)
  ├─ rss.sqlite
  └─ fetch.lock              … 取得処理が重ならないようにするためのロック
```

- 常駐プロセスは持たない。Node はビルドと開発にだけ使う(N1)
- `bin/fetch.php` はアプリと同じ所(`/var/www/html/restricted/rss/bin/`)に置き、`lib/` と一緒に Web から隠す。同じ `lib/` を使えるので、配置の手順が1つで済む。cron からは CLI の PHP で直接実行する

## フロントエンド

- Vue 3 + TypeScript + Vite。エディタなどの大きな部品は使わない
- 画面の切り替えはハッシュを使ったルーティング
  - `#/all`(すべての記事)、`#/clips`(クリップ)、`#/cat/<id>`(カテゴリ)、`#/uncat`(未分類)、`#/feed/<id>`(フィード)
  - `#/settings`(設定画面)
  - `#/` は `#/all` と同じ
- 画面の構成(R4)
  - 左上:アプリ名の左に `《` を置き、`../`(`/restricted/` の一覧)へ上がるリンクにする
  - 左:すべての記事、クリップ、カテゴリと、その下のフィード。それぞれに未読数を出す。カテゴリは折りたためる(折りたたみの状態はブラウザの localStorage に覚える)。取得に失敗しているフィードには印を付ける。下に設定画面へのリンク
  - 中央:記事の一覧。上の1行目に見出しと読み直しのボタン、2行目に「未読だけ/すべて」と並び順の切り替え、「クリア」「すべて既読」のボタン。1行に、クリップの印、タイトル、フィード名、日時。未読は太字
  - 中央と右の境目は仕切りになっていて、ドラッグで中央の幅を既定の 400px から 800px(100%〜200%)まで広げられる。本文には少なくとも 360px を残す。幅は端末ごとに localStorage に覚え、ダブルクリックで既定に戻す。狭い画面(1 ペインずつ出すとき)には出さない
  - 右:選んだ記事のタイトル(元の記事へのリンク)、フィード名、著者、日時、本文
- 幅が 800px より狭いときは、3つを横に並べず、1つずつ出す(左 → 一覧 → 本文)。戻るボタンで1つ前に戻る
- 一覧は 100 件ずつ読む。最後の方まで進んだら続きを読む
- 本文は一覧には含めず、選んだときに 1 件ずつ取る。選んだ記事の前後 1 件も先に取っておき、`n`/`p` で待たないようにする
- 既読にしたり、クリップしたりするときは、画面を先に変えてから API を呼ぶ。失敗したら元に戻して知らせる。同じ記事への保存は、送った順に1つずつ送る(`u` を続けて押したときなどに、サーバに届く順が入れ替わって、最後に押したのと違う状態が残らないように)
- 「未読だけ」の表示でも、読んだ記事はすぐには一覧から消さない。読み直したときに消える(読んだ記事の位置がずれて `p` で戻れなくなるのを避けるため)
- 「クリア」(`c` と一覧の上のボタン)は、既読の記事を一覧から外す。今選んでいる記事は既読でも残す(読んでいる途中の本文が消えないように)。画面の上だけの操作で、DB の記事は消さない。読み直すと、一覧の条件(未読だけ/すべて)に合うものは再び出る
- 一覧の上で、並び順(新しい順/古い順)も切り替えられる。設定画面の「一覧の並び順」と同じ設定(`sort_order`)で、サーバが一覧を作るときに使うため、保存してから一覧を読み直す
- 「未読だけ/すべて」の切り替えは設定(`unread_only`)に保存する。クリップの一覧では、この切り替えを使わず常にすべてを出す
- 左の未読数は、5 分ごとと、タブに戻ったときに読み直す(cron が取ってきた記事の数を、開いたままでも見られるように)。一覧は読み直さない(読んでいる途中で並びが変わらないように)。タブの題名に未読数を出す
- ログインの期限が切れて API が 401 を返したら、画面の上に知らせと「ログインし直す」(ページの再読み込み)を出す。読むだけのアプリで、失われる入力がないため、既存のアプリのように別のタブでログインし直す仕組みは持たない
- アイコンは `web/public/favicon.svg`(角の丸いオレンジの四角に白い R)。SVG のアイコンを使えないブラウザ向けの `favicon-32.png` と、iOS のホーム画面向けの `apple-touch-icon.png` は、`node scripts/make-icons.mjs` で SVG から作り、コミットしておく。`/restricted/` の他のページや既存のアプリと見分けられるようにするため
- 配色は OS の設定に従う(R11)。色は `web/src/style.css` の CSS 変数にまとめ、`prefers-color-scheme: dark` のときに差し替える。本文中の `style` 属性は無害化で落とすので、記事の配色もこれに従う

### キー操作(R5)

キーの割り当ては設定(`keymap`)に持ち、`web/src/keys.ts` で処理する。

| 操作 | 既定のキー |
|---|---|
| 次の記事 | `n`, `j` |
| 前の記事 | `p`, `k` |
| クリップの切り替え | `s` |
| 未読・既読の切り替え | `u` |
| 元の記事を新しいタブで開く | `o`, `v` |
| 本文を下へスクロール(末尾なら次の記事) | `Space` |
| 本文を上へスクロール | `Shift+Space` |
| 表示中の一覧をすべて既読 | `A` |
| 未読のある次のフィード | `N` |
| 未読のある前のフィード | `P` |
| 一覧の読み直し | `r` |
| 一覧のクリア(既読の記事を一覧から外す) | `c` |
| キー一覧の表示 | `?` |

- キーの名前は `KeyboardEvent.key` をもとにする。ただし空白は `Space` と書く。`Shift` は、`Space` や `Enter` のように名前の長いキーにだけ `Shift+` を付けて区別する(文字のキーは `A` のように大文字・記号そのものが `key` に入るため)
- Ctrl、Alt、Meta を押しているときは何もしない(ブラウザのショートカットを邪魔しない)
- 入力欄、テキストエリア、選択欄にフォーカスがあるときは何もしない
- `IME` で変換中(`isComposing`)のときは何もしない
- 「次のフィード」「前のフィード」は、左の並びの順にフィードをたどり、未読のあるものへ移る(カテゴリやすべての記事には止まらない)。端まで来たら反対の端から続ける。今の表示がカテゴリなどなら、その位置から探す。どこにいるかは、画面の状態ではなく URL から決める(続けて押したとき、前の移動の `hashchange` がまだ届いていないことがあるため。E2E で検出)
- 本文を下へスクロールする操作は、すでに末尾にいれば次の記事へ進む。記事を選んでいなければ最初の記事を選ぶ
- 設定画面では、操作ごとにキーを追加・削除できる。割り当てたキーは「キー ×」を1つの枠に入れて並べ、「追加」は行の右端に置く(枠がないと「n × j ×」が掛け算の式に見えたため)。「キーを追加」を押した後に押したキーが登録される。同じキーが複数の操作に割り当てられていれば警告する

### 本文の表示(N3)

- 本文の HTML は、取得したときにサーバ側で無害化してから DB に入れる(`api/lib/sanitize.php`)。画面は DB の HTML を `v-html` で描く
- そのうえで、画面の HTML に CSP(`script-src 'self'`)を `<meta>` で付ける。無害化に漏れがあっても、本文の中のスクリプトやイベント属性は動かない
- 画像は外部のサイトから読み込む(`img-src` は `https:` と `http:` を許す)。`referrerpolicy="no-referrer"` を付ける(直リンクを Referer で断るサイトがあるため。読んでいるページの URL も外に出さない)

## 定期取得(R3)

`bin/fetch.php` を cron から 15 分ごとに実行する(`deploy/cron-rss`)。

1. `fetch.lock` を `flock` で取る。取れなければ(前の回がまだ動いている)何もせずに終わる
2. 取得の時期が来たフィードを選ぶ。前回の取得から「取得の間隔」(設定。既定 30 分)以上たっているもの。続けて失敗しているフィードは、失敗の回数に応じて間隔を延ばす(最大で 8 倍)
3. curl_multi で同時に 4 件ずつ取る。1 件 20 秒で打ち切る。大きさは 5MB まで。ETag と Last-Modified を覚えておき、次の取得で送る(変わっていなければ 304 が返り、何もしない)
4. 読めた記事を DB に入れる(下の「記事の取り込み」)
5. 古い記事を削除する(R8)

フィードを登録したとき、管理画面で「今すぐ取得」を押したときは、API の処理の中で同じ処理をそのフィードについてだけ行う。

### フィードの読み取り

`api/lib/feed_parse.php`。外部ライブラリは使わず、`DOMDocument` で読む。

- RSS 2.0、RSS 1.0(RDF)、Atom に対応する。要素は名前空間ではなく要素名(localName)で探す。ただし `content:encoded` と Atom の `content` は、名前空間を見て区別する
- 本文は、`content:encoded`、Atom の `content`、`description`、Atom の `summary`、`media:description` の順に、最初にあるものを使う。YouTube のフィードのように本文がなく `media:thumbnail` があるときは、その画像も入れる
- 記事を区別する値(guid)は、`guid`、Atom の `id`、RSS 1.0 の `rdf:about`、リンク、タイトルと日時、の順に最初にあるもの。その SHA-1 を `guid_hash` として持つ
- 日時がない、または 1 日より先の未来なら、取得した時刻を使う
- 外部の実体(XXE)は読まない(`LIBXML_NONET`、実体の展開もしない)。壊れた XML は libxml の回復モードでもう一度読む
- XML 宣言に文字コードがなく、HTTP の `Content-Type` で UTF-8 以外が指定されているときは、UTF-8 に変換してから読む
- 渡された URL が HTML のページなら、`<link rel="alternate" type="application/rss+xml">`(Atom も)を探し、最初に見つかったフィードを取りに行く(R1)

### 記事の取り込み

- `(feed_id, guid_hash)` を一意にする。すでにある記事は、タイトルか本文が変わっていれば書き換える。既読・クリップの状態は変えない
- 削除した記事は `purged` に `(feed_id, guid_hash)` を残し、同じ記事が来ても取り込まない(R8)。フィードを取るたびに、そこに残っている記事の `purged.last_seen_at` を更新する。60 日間フィードに現れなかったものは `purged` から消す
- 未読を残す日数より古い日時の記事は、取り込まない(すぐに削除の対象になるため。過去の記事を何年分も載せているフィードを登録したときに、大量の未読ができるのを避ける)

### 古い記事の削除(R8)

- クリップしていない記事のうち、取得から「既読を残す日数」(既定 30)を過ぎた既読の記事と、「未読を残す日数」(既定 90)を過ぎた記事を削除する。日数が 0 なら、その種類は削除しない
- 日数は記事の日時ではなく、取得した時刻から数える(古い日時の記事を取り込んだ直後に消えないようにするため)

## API

入口は `api/api.php`。レスポンスは JSON、エラーは `{error: {code, message}}`。ログインしていなければ 401。状態を変えるリクエストは、`Content-Type: application/json` と `X-Requested-With: rss` の両方が付いているときだけ受け付ける(N3)。

| メソッドとパス | 内容 |
|---|---|
| `GET tree` | カテゴリ、フィード(未読数、最後の取得と失敗の内容を含む)、すべての未読数、クリップの数 |
| `GET articles?view=&unread=&before=&limit=` | 記事の一覧(本文なし)。`view` は `all`、`clips`、`uncat`、`cat:<id>`、`feed:<id>`。`before` は続きを読むときの位置(前の結果の `next`)。並び順は設定に従う。結果に、その時点の記事の最大 ID(`max_id`)を付ける |
| `GET articles/{id}` | 記事 1 件(本文を含む) |
| `PATCH articles/{id}` | `{read?, clipped?}` |
| `POST articles/mark-read` | `{view, max_id}`。`view` の中で ID が `max_id` 以下の記事を既読にする(一覧を読んだ後に届いた記事は既読にしない) |
| `POST feeds` | 登録 `{url, category_id}`。その場で取得し、読めなければ登録しない |
| `PATCH feeds/{id}` | `{title?, url?, category_id?}` |
| `DELETE feeds/{id}` | 削除。クリップした記事は残し、フィード名を記事に写しておく |
| `POST feeds/{id}/fetch` | 今すぐ取得 |
| `POST categories` | 作成 `{title}` |
| `PATCH categories/{id}` | `{title}` |
| `DELETE categories/{id}` | 削除。中のフィードは未分類へ |
| `POST categories/order` | 並べ替え `{ids}` |
| `GET settings` / `PUT settings` | 設定(R9) |
| `GET opml` | OPML の書き出し(ファイルとしてダウンロードさせる) |
| `POST opml` | 取り込み `{opml}`。同じ URL のフィードは飛ばす。取り込んだフィードは次の cron で取る |

## データベース(SQLite)

```sql
CREATE TABLE categories (
  id        INTEGER PRIMARY KEY,
  title     TEXT    NOT NULL,
  position  INTEGER NOT NULL
);

CREATE TABLE feeds (
  id               INTEGER PRIMARY KEY,
  category_id      INTEGER REFERENCES categories(id) ON DELETE SET NULL,
  title            TEXT NOT NULL,
  url              TEXT NOT NULL UNIQUE,
  site_url         TEXT NOT NULL DEFAULT '',
  etag             TEXT,
  last_modified    TEXT,
  last_fetched_at  TEXT,          -- 最後に取りに行った時刻(成否を問わない)
  last_error       TEXT,          -- NULL なら前回は成功
  error_count      INTEGER NOT NULL DEFAULT 0,
  created_at       TEXT NOT NULL
);

CREATE TABLE articles (
  id            INTEGER PRIMARY KEY,
  feed_id       INTEGER REFERENCES feeds(id) ON DELETE SET NULL,  -- NULL はフィードを削除した後に残ったクリップ
  feed_title    TEXT NOT NULL DEFAULT '',   -- フィードを削除したときに写すフィード名
  guid_hash     TEXT NOT NULL,
  url           TEXT NOT NULL DEFAULT '',
  title         TEXT NOT NULL DEFAULT '',
  author        TEXT NOT NULL DEFAULT '',
  content       TEXT NOT NULL DEFAULT '',   -- 無害化した HTML
  published_at  TEXT NOT NULL,
  created_at    TEXT NOT NULL,              -- 取り込んだ時刻。削除の判定に使う
  is_read       INTEGER NOT NULL DEFAULT 0,
  clipped       INTEGER NOT NULL DEFAULT 0,
  UNIQUE (feed_id, guid_hash)
);

CREATE TABLE purged (
  feed_id       INTEGER NOT NULL,
  guid_hash     TEXT NOT NULL,
  last_seen_at  TEXT NOT NULL,
  PRIMARY KEY (feed_id, guid_hash)
);

CREATE TABLE settings (
  key    TEXT PRIMARY KEY,
  value  TEXT NOT NULL     -- JSON
);
```

- 接続するたびに `PRAGMA journal_mode=WAL; foreign_keys=ON; busy_timeout=5000`。cron の取得と画面の操作が同時に書き込んでも待ち合わせる
- スキーマの版は `PRAGMA user_version` で管理し、足りない移行を順に実行する
- 時刻はすべて UTC の ISO 8601(`2026-12-06T01:02:03Z`)。文字列の大小で前後がわかる

### 設定(R9)

| キー | 既定 | 内容 |
|---|---|---|
| `fetch_interval_minutes` | 30 | 取得の間隔(15〜1440) |
| `keep_read_days` | 30 | 既読を残す日数(0 は削除しない) |
| `keep_unread_days` | 90 | 未読を残す日数(0 は削除しない) |
| `mark_read_on_open` | true | プレビューに出したら既読にする |
| `sort_order` | `newest` | `newest`(新しい順)/ `oldest`(古い順) |
| `unread_only` | true | 一覧を未読だけにする |
| `keymap` | 上の表 | 操作の名前 → キーの配列 |

保存されていないキーは既定の値を使う。新しい設定を足しても移行は要らない。

## 無害化(N3)

`api/lib/sanitize.php`。PHP 8.4 からの `Dom\HTMLDocument`(HTML5 のパーサー)で読み、許可した要素と属性だけを残す。

- 中身ごと捨てる要素:`script`、`style`、`iframe`、`object`、`embed`、`form` とその部品、`svg`、`math`、`template`、`noscript`、`head` の中身など
- 許可した要素(`p`、`a`、`img`、見出し、リスト、表、`pre`、`code`、`blockquote` など)はそのまま残し、それ以外の要素は外して中身だけ残す
- 属性は、要素ごとに許可したものだけを残す(`a` の `href`、`img` の `src` と `alt`、表の `colspan` など)。`style`、`class`、`id`、`on*` はすべて落とす
- URL は記事のリンクを基準に絶対 URL にし、`http` と `https`(`a` はそれに加えて `mailto`)以外は落とす
- `a` には `target="_blank" rel="noopener noreferrer"` を付ける。`img` には `loading="lazy" referrerpolicy="no-referrer"` を付ける
- `img` の `src` がない、または `data:` のときは、`data-src`・`data-original`(遅延読み込みでよく使われる)を使う
- タイトルと著者は HTML を取り除いた文字列にする(画面は文字列として描く)

## Apache と cron

設定例は `deploy/apache-rss.conf` と `deploy/cron-rss`。

- `lib/` と `bin/` は Web から読めないようにする。既存のアプリと同じく `RedirectMatch 404` を使う(`<Directory>` の `Require` は `<Location /restricted/>` に上書きされるため)
- mod_auth_openidc のセッションの期限は、既存のアプリのために延ばした設定(`/restricted/` 全体に効く)がそのまま効く
- cron は `/etc/cron.d/rss` に置き、www-data で実行する。出力は `logger -t rss` で syslog に送る(ログファイルの置き場所と回転を持たなくて済む)

開発とテストでは、PHP の組み込みサーバ(`php -S`)で動かす。データの置き場所は環境変数 `RSS_DATA_DIR`、ログインしている人の代わりは `RSS_DEV_USER`(組み込みサーバのときだけ効く)で渡す。

## ディレクトリ構成

```
rss/
  docs/           要件と設計
  web/            フロントエンド(Vite)
  api/            PHP(api.php, lib/*.php)
  bin/            cron から実行する PHP(fetch.php)
  tests/api/      API のテスト(php -S で起動し、Vitest から叩く。フィードも同じサーバから配る)
  tests/e2e/      ブラウザでの通し確認
  deploy/         Apache と cron の設定例、デプロイスクリプト
```

## テスト(N5)

- `npm run test:api`:一時ディレクトリの DB で `php -S` を起動し、Vitest から HTTP で叩く。テスト用のフィードは同じサーバの `tests/api/fixtures/` から配る(取得の処理が同じサーバを呼ぶので、ワーカーを複数にする)
  - RSS 2.0、RSS 1.0、Atom、Shift_JIS、壊れた XML、HTML からのフィードの発見
  - 同じ記事を二重に取り込まない、既読やクリップの状態が取得で変わらない
  - 古い記事の削除と、削除した記事が戻ってこないこと、クリップが消えないこと
  - 無害化(スクリプト、イベント属性、`javascript:` の URL、SVG など)
- `npm run test:web`:キーの名前の扱い、一覧の操作
- `npm run test:e2e`:ビルドした画面をヘッドレス Chromium で操作する(Playwright は `~/work-misc/browser-check` のものを使う)。キー操作、危ない本文でスクリプトが動かないこと、設定画面、キーの割り当ての変更、ダークモード、狭い画面を確かめる。外部への通信(本文の画像、元の記事)は Playwright で横取りして返す
- テストでは時刻を進めたいので、環境変数 `RSS_NOW`(Unix 秒)か `RSS_NOW_FILE`(それを書いたファイル)で「今」を決められる。効くのは CLI と組み込みサーバのときだけ
- Node は 24(`.nvmrc`)。`nvm use` してから実行する
