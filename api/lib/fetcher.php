<?php
declare(strict_types=1);

// フィードの取得と、記事の取り込み・削除。cron(bin/fetch.php)と API の両方から使う。

const FETCH_TIMEOUT_SEC = 20;
const FETCH_MAX_BYTES = 5 * 1024 * 1024;
const FETCH_PARALLEL = 4;
/** 削除した記事の印(purged)を、フィードに現れなくなってから残しておく日数 */
const PURGED_KEEP_DAYS = 60;

/** 1 件分の HTTP の結果 */
final class FetchResult
{
    public function __construct(
        public readonly int $status,          // 0 は通信そのものの失敗
        public readonly string $body,
        public readonly string $finalUrl,
        public readonly ?string $etag,
        public readonly ?string $lastModified,
        public readonly ?string $charset,
        public readonly string $contentType,
        public readonly string $error,        // 通信の失敗の内容(status が 0 のとき)
    ) {
    }
}

function fetch_user_agent(): string
{
    return 'rss-reader/1.0 (self-hosted; single user)';
}

/** curl のハンドルを作る。$headers は応答ヘッダーを受け取る配列 */
function make_curl(string $url, ?string $etag, ?string $lastModified, array &$headers, string &$body): CurlHandle
{
    $ch = curl_init($url);
    $req = ['Accept: application/rss+xml, application/atom+xml, application/rdf+xml, application/xml;q=0.9, text/xml;q=0.9, text/html;q=0.5, */*;q=0.1'];
    if ($etag !== null && $etag !== '') {
        $req[] = 'If-None-Match: ' . $etag;
    }
    if ($lastModified !== null && $lastModified !== '') {
        $req[] = 'If-Modified-Since: ' . $lastModified;
    }
    curl_setopt_array($ch, [
        CURLOPT_FOLLOWLOCATION => true,
        CURLOPT_MAXREDIRS => 5,
        CURLOPT_PROTOCOLS_STR => 'http,https',
        CURLOPT_REDIR_PROTOCOLS_STR => 'http,https',
        CURLOPT_CONNECTTIMEOUT => 10,
        CURLOPT_TIMEOUT => FETCH_TIMEOUT_SEC,
        CURLOPT_USERAGENT => fetch_user_agent(),
        CURLOPT_HTTPHEADER => $req,
        CURLOPT_ENCODING => '',
        CURLOPT_HEADERFUNCTION => function ($ch, string $line) use (&$headers) {
            // 転送のたびにヘッダーが来るので、新しい応答が始まったら捨てる
            if (preg_match('#^HTTP/#i', $line)) {
                $headers = [];
            } elseif (str_contains($line, ':')) {
                [$k, $v] = explode(':', $line, 2);
                $headers[strtolower(trim($k))] = trim($v);
            }
            return strlen($line);
        },
        CURLOPT_WRITEFUNCTION => function ($ch, string $chunk) use (&$body) {
            if (strlen($body) + strlen($chunk) > FETCH_MAX_BYTES) {
                return 0; // 大きすぎるものは打ち切る(curl はエラーになる)
            }
            $body .= $chunk;
            return strlen($chunk);
        },
    ]);
    return $ch;
}

function finish_curl(CurlHandle $ch, array $headers, string $body, ?string $error = null): FetchResult
{
    $status = (int)curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
    $err = $error ?? curl_error($ch);
    if ($err !== '' && $status !== 304) {
        if (strlen($body) >= FETCH_MAX_BYTES) {
            $err = '大きすぎます(' . (FETCH_MAX_BYTES >> 20) . 'MB まで)';
        }
        $status = 0;
    }
    $type = $headers['content-type'] ?? '';
    $charset = preg_match('/charset\s*=\s*"?([\w\-]+)/i', $type, $m) ? $m[1] : null;
    return new FetchResult(
        $status,
        $body,
        (string)curl_getinfo($ch, CURLINFO_EFFECTIVE_URL),
        $headers['etag'] ?? null,
        $headers['last-modified'] ?? null,
        $charset,
        strtolower(trim(explode(';', $type)[0])),
        $err,
    );
}

function http_get(string $url, ?string $etag = null, ?string $lastModified = null): FetchResult
{
    $headers = [];
    $body = '';
    $ch = make_curl($url, $etag, $lastModified, $headers, $body);
    curl_exec($ch);
    return finish_curl($ch, $headers, $body);
}

/**
 * 複数の URL を同時に取る。$requests は [キー => [url, etag, lastModified]]。
 * 返り値は [キー => FetchResult]。
 * @param array<int|string, array{0:string,1:?string,2:?string}> $requests
 * @return array<int|string, FetchResult>
 */
function http_get_many(array $requests, int $parallel = FETCH_PARALLEL): array
{
    $results = [];
    $queue = $requests;
    $mh = curl_multi_init();
    $active = []; // spl_object_id => [key, ch, &headers, &body]
    $headersStore = [];
    $bodyStore = [];
    $start = function () use (&$queue, &$active, $mh, &$headersStore, &$bodyStore) {
        $key = array_key_first($queue);
        [$url, $etag, $lm] = $queue[$key];
        unset($queue[$key]);
        $headersStore[$key] = [];
        $bodyStore[$key] = '';
        $ch = make_curl($url, $etag, $lm, $headersStore[$key], $bodyStore[$key]);
        curl_multi_add_handle($mh, $ch);
        $active[spl_object_id($ch)] = [$key, $ch];
    };
    while ($queue !== [] && count($active) < $parallel) {
        $start();
    }
    do {
        curl_multi_exec($mh, $running);
        while (($info = curl_multi_info_read($mh)) !== false) {
            $ch = $info['handle'];
            [$key] = $active[spl_object_id($ch)];
            $error = $info['result'] === CURLE_OK ? '' : (curl_error($ch) ?: curl_strerror($info['result']));
            $results[$key] = finish_curl($ch, $headersStore[$key], $bodyStore[$key], $error);
            curl_multi_remove_handle($mh, $ch);
            unset($active[spl_object_id($ch)], $headersStore[$key], $bodyStore[$key]);
            if ($queue !== []) {
                $start();
                $running = true;
            }
        }
        if ($running) {
            curl_multi_select($mh, 1.0);
        }
    } while ($running || $active !== []);
    curl_multi_close($mh);
    return $results;
}

/**
 * 取得の結果をフィードに反映する(記事の取り込みと、成否の記録)。
 * 返り値は新しく入れた記事の数。失敗したときは FeedParseError などではなく、feeds.last_error に残す。
 */
function apply_fetch_result(int $feedId, FetchResult $r): int
{
    $now = now_utc();
    if ($r->status === 304) {
        record_fetch($feedId, null, $r, $now);
        return 0;
    }
    if ($r->status === 0) {
        record_fetch($feedId, '取得できません: ' . $r->error, $r, $now);
        return 0;
    }
    if ($r->status < 200 || $r->status >= 300) {
        record_fetch($feedId, "HTTP {$r->status}", $r, $now);
        return 0;
    }
    try {
        $parsed = parse_feed($r->body, $r->finalUrl, $r->charset);
    } catch (FeedParseError $e) {
        record_fetch($feedId, 'フィードとして読めません: ' . $e->getMessage(), $r, $now);
        return 0;
    }
    // 記事の相対 URL は、転送された後のフィードの URL を基準にする
    $parsed['feed_url'] = $r->finalUrl;
    $added = ingest_items($feedId, $parsed);
    record_fetch($feedId, null, $r, $now);
    return $added;
}

function record_fetch(int $feedId, ?string $error, FetchResult $r, string $now): void
{
    with_write_tx(function (PDO $pdo) use ($feedId, $error, $r, $now) {
        if ($error === null) {
            $st = $pdo->prepare('UPDATE feeds SET last_fetched_at = ?, last_error = NULL, error_count = 0,
                etag = COALESCE(?, etag), last_modified = COALESCE(?, last_modified) WHERE id = ?');
            $st->execute([$now, $r->etag, $r->lastModified, $feedId]);
        } else {
            $st = $pdo->prepare('UPDATE feeds SET last_fetched_at = ?, last_error = ?, error_count = error_count + 1 WHERE id = ?');
            $st->execute([$now, mb_substr($error, 0, 500), $feedId]);
        }
    });
}

/** 記事を区別する値。guid がなければリンク、それもなければタイトルと日時 */
function item_guid_hash(array $item): string
{
    $key = $item['guid'] !== '' ? $item['guid']
        : ($item['url'] !== '' ? $item['url'] : $item['title'] . "\n" . ($item['published'] ?? ''));
    return sha1($key);
}

/**
 * 読み取った記事を DB に入れる。返り値は新しく入れた記事の数。
 * - すでにある記事は、タイトルか本文が変わっていれば書き換える(既読とクリップはそのまま)
 * - 削除済み(purged にある)記事は入れず、印の最終確認時刻だけ更新する
 * - 未読を残す日数より古い日時の記事は入れない
 */
function ingest_items(int $feedId, array $parsed): int
{
    $settings = get_settings();
    $nowTs = now_ts();
    $now = iso_utc($nowTs);
    $keepUnread = (int)$settings['keep_unread_days'];
    $oldest = $keepUnread > 0 ? $nowTs - $keepUnread * 86400 : null;

    // 無害化は重いので、トランザクションの外で済ませておく
    $rows = [];
    foreach ($parsed['items'] as $item) {
        $hash = item_guid_hash($item);
        if (isset($rows[$hash])) {
            continue; // 同じフィードの中で重複している
        }
        $published = $item['published'];
        if ($published === null || $published > $nowTs + 86400) {
            $published = $nowTs;
        }
        $url = $item['url'] !== '' ? (resolve_url($item['url'], $parsed['feed_url'] ?? '') ?? '') : '';
        if ($url !== '' && !preg_match('#^https?://#i', $url)) {
            $url = '';
        }
        $rows[$hash] = [
            'hash' => $hash,
            'url' => $url,
            'title' => plain_text($item['title'], 500),
            'author' => plain_text($item['author'], 200),
            'content' => sanitize_html($item['content'], $url !== '' ? $url : ($parsed['feed_url'] ?? '')),
            'published_ts' => $published,
            'published' => iso_utc($published),
        ];
    }

    return with_write_tx(function (PDO $pdo) use ($feedId, $rows, $now, $oldest) {
        $isPurged = $pdo->prepare('UPDATE purged SET last_seen_at = ? WHERE feed_id = ? AND guid_hash = ?');
        $existing = $pdo->prepare('SELECT id, title, content, url FROM articles WHERE feed_id = ? AND guid_hash = ?');
        $update = $pdo->prepare('UPDATE articles SET title = ?, content = ?, url = ?, author = ? WHERE id = ?');
        $insert = $pdo->prepare('INSERT INTO articles
            (feed_id, guid_hash, url, title, author, content, published_at, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
        $added = 0;
        // フィードには新しいものから並んでいることが多い。古いものから入れて、ID も古い順にする
        foreach (array_reverse($rows) as $row) {
            $isPurged->execute([$now, $feedId, $row['hash']]);
            if ($isPurged->rowCount() > 0) {
                continue;
            }
            $existing->execute([$feedId, $row['hash']]);
            $cur = $existing->fetch();
            $existing->closeCursor();
            if ($cur !== false) {
                if ($cur['title'] !== $row['title'] || $cur['content'] !== $row['content'] || $cur['url'] !== $row['url']) {
                    $update->execute([$row['title'], $row['content'], $row['url'], $row['author'], $cur['id']]);
                }
                continue;
            }
            if ($oldest !== null && $row['published_ts'] < $oldest) {
                continue;
            }
            $insert->execute([$feedId, $row['hash'], $row['url'], $row['title'], $row['author'], $row['content'], $row['published'], $now]);
            $added++;
        }
        return $added;
    });
}

/**
 * 古い記事を削除する(R8)。返り値は削除した数。
 * 削除した記事は purged に印を残し、フィードに残っていても取り込み直さない。
 */
function purge_old_articles(): int
{
    $settings = get_settings();
    $nowTs = now_ts();
    $conds = [];
    $params = [];
    if ((int)$settings['keep_read_days'] > 0) {
        $conds[] = '(is_read = 1 AND created_at < ?)';
        $params[] = iso_utc($nowTs - (int)$settings['keep_read_days'] * 86400);
    }
    if ((int)$settings['keep_unread_days'] > 0) {
        $conds[] = 'created_at < ?';
        $params[] = iso_utc($nowTs - (int)$settings['keep_unread_days'] * 86400);
    }
    return with_write_tx(function (PDO $pdo) use ($conds, $params, $nowTs) {
        $deleted = 0;
        if ($conds !== []) {
            $where = 'clipped = 0 AND feed_id IS NOT NULL AND (' . implode(' OR ', $conds) . ')';
            $st = $pdo->prepare("INSERT OR REPLACE INTO purged(feed_id, guid_hash, last_seen_at)
                SELECT feed_id, guid_hash, ? FROM articles WHERE $where");
            $st->execute([iso_utc($nowTs), ...$params]);
            $st = $pdo->prepare("DELETE FROM articles WHERE $where");
            $st->execute($params);
            $deleted = $st->rowCount();
        }
        $st = $pdo->prepare('DELETE FROM purged WHERE last_seen_at < ?');
        $st->execute([iso_utc($nowTs - PURGED_KEEP_DAYS * 86400)]);
        return $deleted;
    });
}

/** 取得の時期が来たフィード。失敗が続くものは間隔を延ばす(最大 8 倍) */
function due_feeds(): array
{
    $interval = (int)get_settings()['fetch_interval_minutes'] * 60;
    $nowTs = now_ts();
    $due = [];
    foreach (db()->query('SELECT id, url, etag, last_modified, last_fetched_at, error_count FROM feeds ORDER BY id') as $f) {
        if ($f['last_fetched_at'] !== null) {
            $wait = $interval * min(1 + (int)$f['error_count'], 8);
            // cron の起動時刻の揺れで 1 回分飛ばさないよう、1 分の余裕を見る
            if (strtotime($f['last_fetched_at']) + $wait - 60 > $nowTs) {
                continue;
            }
        }
        $due[] = $f;
    }
    return $due;
}

/** 取得の時期が来たフィードをすべて取る。返り値は [取ったフィードの数, 新しい記事の数, 失敗の数] */
function fetch_due_feeds(): array
{
    $feeds = due_feeds();
    $requests = [];
    foreach ($feeds as $f) {
        $requests[(int)$f['id']] = [$f['url'], $f['etag'], $f['last_modified']];
    }
    $added = 0;
    $failed = 0;
    foreach (http_get_many($requests) as $id => $r) {
        $added += apply_fetch_result((int)$id, $r);
        if (db()->query('SELECT last_error IS NOT NULL FROM feeds WHERE id = ' . (int)$id)->fetchColumn()) {
            $failed++;
        }
    }
    return [count($feeds), $added, $failed];
}

/** 1 件のフィードを今すぐ取る(ETag は送らず、必ず中身を取る) */
function fetch_feed_now(int $feedId): int
{
    $st = db()->prepare('SELECT url FROM feeds WHERE id = ?');
    $st->execute([$feedId]);
    $url = $st->fetchColumn();
    if ($url === false) {
        throw new HttpError(404, 'not_found', 'フィードがありません');
    }
    return apply_fetch_result($feedId, http_get((string)$url));
}
