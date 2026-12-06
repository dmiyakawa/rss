<?php
declare(strict_types=1);

// フィードとカテゴリの管理(R1, R2)、OPML(R10)

function tree(): array
{
    $pdo = db();
    $categories = $pdo->query('SELECT id, title, position FROM categories ORDER BY position, id')->fetchAll();
    $feeds = $pdo->query('SELECT f.id, f.category_id, f.title, f.url, f.site_url, f.last_fetched_at, f.last_error,
            f.error_count, COALESCE(u.n, 0) AS unread
        FROM feeds f
        LEFT JOIN (SELECT feed_id, COUNT(*) AS n FROM articles WHERE is_read = 0 GROUP BY feed_id) u ON u.feed_id = f.id
        ORDER BY f.title COLLATE NOCASE, f.id')->fetchAll();
    foreach ($categories as &$c) {
        $c['id'] = (int)$c['id'];
        $c['position'] = (int)$c['position'];
    }
    unset($c);
    foreach ($feeds as &$f) {
        $f['id'] = (int)$f['id'];
        $f['category_id'] = $f['category_id'] === null ? null : (int)$f['category_id'];
        $f['unread'] = (int)$f['unread'];
        $f['error_count'] = (int)$f['error_count'];
    }
    unset($f);
    return [
        'categories' => $categories,
        'feeds' => $feeds,
        'unread' => (int)$pdo->query('SELECT COUNT(*) FROM articles WHERE is_read = 0')->fetchColumn(),
        'clips' => (int)$pdo->query('SELECT COUNT(*) FROM articles WHERE clipped = 1')->fetchColumn(),
    ];
}

function get_feed(int $id): array
{
    $st = db()->prepare('SELECT id, category_id, title, url, site_url, last_fetched_at, last_error, error_count FROM feeds WHERE id = ?');
    $st->execute([$id]);
    $f = $st->fetch();
    if ($f === false) {
        throw new HttpError(404, 'not_found', 'フィードがありません');
    }
    $f['id'] = (int)$f['id'];
    $f['category_id'] = $f['category_id'] === null ? null : (int)$f['category_id'];
    $f['error_count'] = (int)$f['error_count'];
    return $f;
}

/** 入力された URL を http(s) の URL にする。スキームがなければ https を補う */
function normalize_feed_url(string $url): string
{
    $url = trim($url);
    if ($url !== '' && !preg_match('#^[a-z][a-z0-9+.\-]*://#i', $url)) {
        $url = 'https://' . $url;
    }
    $parts = parse_url($url);
    if (!is_array($parts) || !isset($parts['host']) || !in_array(strtolower($parts['scheme'] ?? ''), ['http', 'https'], true)) {
        throw new HttpError(400, 'invalid_url', 'http か https の URL を入れてください');
    }
    return $url;
}

function require_category(?int $id): void
{
    if ($id === null) {
        return;
    }
    $st = db()->prepare('SELECT 1 FROM categories WHERE id = ?');
    $st->execute([$id]);
    if ($st->fetchColumn() === false) {
        throw new HttpError(400, 'invalid_field', 'カテゴリがありません');
    }
}

function feed_url_taken(string $url, ?int $exceptId = null): bool
{
    $st = db()->prepare('SELECT id FROM feeds WHERE url = ?');
    $st->execute([$url]);
    $id = $st->fetchColumn();
    return $id !== false && (int)$id !== $exceptId;
}

/**
 * フィードを登録する(R1)。その場で取りに行き、読めなければ登録しない。
 * HTML のページなら、書かれているフィードを探して登録する。
 */
function subscribe(array $data): array
{
    $url = normalize_feed_url(req_string($data, 'url', 2000));
    $categoryId = opt_id($data, 'category_id');
    require_category($categoryId);
    if (feed_url_taken($url)) {
        throw new HttpError(409, 'duplicate', 'このフィードは登録済みです');
    }

    $r = http_get($url);
    $parsed = null;
    if ($r->status >= 200 && $r->status < 300) {
        try {
            $parsed = parse_feed($r->body, $r->finalUrl, $r->charset);
        } catch (FeedParseError) {
            // HTML のページなら、フィードへのリンクを探す
            foreach (discover_feed_links($r->body, $r->finalUrl) as $candidate) {
                if (feed_url_taken($candidate)) {
                    throw new HttpError(409, 'duplicate', "このページのフィード($candidate)は登録済みです");
                }
                $r2 = http_get($candidate);
                if ($r2->status >= 200 && $r2->status < 300) {
                    try {
                        $parsed = parse_feed($r2->body, $r2->finalUrl, $r2->charset);
                        $url = $candidate;
                        $r = $r2;
                        break;
                    } catch (FeedParseError) {
                    }
                }
            }
        }
    }
    if ($parsed === null) {
        $why = $r->status === 0 ? '取得できません: ' . $r->error
            : ($r->status >= 300 ? "HTTP {$r->status} が返りました" : 'フィードが見つかりません');
        throw new HttpError(422, 'not_a_feed', $why);
    }

    $title = plain_text($parsed['title'], 200);
    if ($title === '') {
        $title = (string)parse_url($url, PHP_URL_HOST);
    }
    $siteUrl = $parsed['site_url'] !== '' ? (resolve_url($parsed['site_url'], $r->finalUrl) ?? '') : '';
    $id = with_write_tx(function (PDO $pdo) use ($url, $categoryId, $title, $siteUrl) {
        $st = $pdo->prepare('INSERT INTO feeds(category_id, title, url, site_url, created_at) VALUES (?, ?, ?, ?, ?)');
        $st->execute([$categoryId, $title, $url, $siteUrl, now_utc()]);
        return (int)$pdo->lastInsertId();
    });
    $parsed['feed_url'] = $r->finalUrl;
    $added = ingest_items($id, $parsed);
    record_fetch($id, null, $r, now_utc());
    return get_feed($id) + ['added' => $added];
}

function update_feed(int $id, array $data): array
{
    get_feed($id);
    $sets = [];
    $params = [];
    if (array_key_exists('title', $data)) {
        $sets[] = 'title = ?';
        $params[] = mb_substr(req_name($data, 'title'), 0, 200);
    }
    if (array_key_exists('url', $data)) {
        $url = normalize_feed_url(req_string($data, 'url', 2000));
        if (feed_url_taken($url, $id)) {
            throw new HttpError(409, 'duplicate', 'この URL のフィードは登録済みです');
        }
        // URL を変えたら、前の URL の ETag は意味がない
        $sets[] = 'url = ?, etag = NULL, last_modified = NULL';
        $params[] = $url;
    }
    if (array_key_exists('category_id', $data)) {
        $cid = opt_id($data, 'category_id');
        require_category($cid);
        $sets[] = 'category_id = ?';
        $params[] = $cid;
    }
    if ($sets !== []) {
        with_write_tx(function (PDO $pdo) use ($sets, $params, $id) {
            $pdo->prepare('UPDATE feeds SET ' . implode(', ', $sets) . ' WHERE id = ?')->execute([...$params, $id]);
        });
    }
    return get_feed($id);
}

/** フィードを削除する。クリップした記事は、フィード名を写して残す(R7) */
function delete_feed(int $id): void
{
    $feed = get_feed($id);
    with_write_tx(function (PDO $pdo) use ($id, $feed) {
        $pdo->prepare('UPDATE articles SET feed_title = ? WHERE feed_id = ? AND clipped = 1')->execute([$feed['title'], $id]);
        $pdo->prepare('DELETE FROM articles WHERE feed_id = ? AND clipped = 0')->execute([$id]);
        $pdo->prepare('DELETE FROM purged WHERE feed_id = ?')->execute([$id]);
        // 残ったクリップの feed_id は外部キーの ON DELETE SET NULL で NULL になる
        $pdo->prepare('DELETE FROM feeds WHERE id = ?')->execute([$id]);
    });
}

function create_category(array $data): array
{
    $title = mb_substr(req_name($data, 'title'), 0, 200);
    return with_write_tx(function (PDO $pdo) use ($title) {
        $pos = (int)$pdo->query('SELECT COALESCE(MAX(position), 0) + 1 FROM categories')->fetchColumn();
        $pdo->prepare('INSERT INTO categories(title, position) VALUES (?, ?)')->execute([$title, $pos]);
        return ['id' => (int)$pdo->lastInsertId(), 'title' => $title, 'position' => $pos];
    });
}

function update_category(int $id, array $data): array
{
    $title = mb_substr(req_name($data, 'title'), 0, 200);
    return with_write_tx(function (PDO $pdo) use ($id, $title) {
        $st = $pdo->prepare('UPDATE categories SET title = ? WHERE id = ?');
        $st->execute([$title, $id]);
        if ($st->rowCount() === 0) {
            throw new HttpError(404, 'not_found', 'カテゴリがありません');
        }
        return ['id' => $id, 'title' => $title];
    });
}

/** カテゴリを削除する。中のフィードは未分類になる(外部キーの ON DELETE SET NULL) */
function delete_category(int $id): void
{
    with_write_tx(function (PDO $pdo) use ($id) {
        $st = $pdo->prepare('DELETE FROM categories WHERE id = ?');
        $st->execute([$id]);
        if ($st->rowCount() === 0) {
            throw new HttpError(404, 'not_found', 'カテゴリがありません');
        }
    });
}

/** カテゴリの並べ替え。$data['ids'] はすべてのカテゴリの ID を新しい順に並べたもの */
function order_categories(array $data): void
{
    $ids = $data['ids'] ?? null;
    if (!is_array($ids) || !array_is_list($ids)) {
        throw new HttpError(400, 'invalid_field', 'ids は配列にしてください');
    }
    with_write_tx(function (PDO $pdo) use ($ids) {
        $all = array_map('intval', $pdo->query('SELECT id FROM categories')->fetchAll(PDO::FETCH_COLUMN));
        $given = $ids;
        sort($all);
        sort($given);
        if ($all !== $given) {
            throw new HttpError(400, 'invalid_field', 'ids にはすべてのカテゴリを1回ずつ入れてください');
        }
        $st = $pdo->prepare('UPDATE categories SET position = ? WHERE id = ?');
        foreach ($ids as $i => $id) {
            $st->execute([$i + 1, $id]);
        }
    });
}

function export_opml(): string
{
    $tree = tree();
    $doc = new DOMDocument('1.0', 'UTF-8');
    $doc->formatOutput = true;
    $opml = $doc->appendChild($doc->createElement('opml'));
    $opml->setAttribute('version', '2.0');
    $head = $opml->appendChild($doc->createElement('head'));
    $head->appendChild($doc->createElement('title'))->appendChild($doc->createTextNode('rss'));
    $head->appendChild($doc->createElement('dateCreated'))->appendChild($doc->createTextNode(gmdate(DATE_RFC2822, now_ts())));
    $body = $opml->appendChild($doc->createElement('body'));
    $outline = function (array $f) use ($doc): DOMElement {
        $o = $doc->createElement('outline');
        $o->setAttribute('type', 'rss');
        $o->setAttribute('text', $f['title']);
        $o->setAttribute('title', $f['title']);
        $o->setAttribute('xmlUrl', $f['url']);
        if ($f['site_url'] !== '') {
            $o->setAttribute('htmlUrl', $f['site_url']);
        }
        return $o;
    };
    foreach ($tree['categories'] as $c) {
        $co = $body->appendChild($doc->createElement('outline'));
        $co->setAttribute('text', $c['title']);
        $co->setAttribute('title', $c['title']);
        foreach ($tree['feeds'] as $f) {
            if ($f['category_id'] === $c['id']) {
                $co->appendChild($outline($f));
            }
        }
    }
    foreach ($tree['feeds'] as $f) {
        if ($f['category_id'] === null) {
            $body->appendChild($outline($f));
        }
    }
    return (string)$doc->saveXML();
}

/**
 * OPML を取り込む(R10)。xmlUrl を持たない outline をカテゴリとみなす(入れ子は一番近いものを使う)。
 * 同じ URL のフィードは飛ばす。取り込んだフィードは次の定期取得で取る。
 */
function import_opml(array $data): array
{
    $xml = req_string($data, 'opml', 5 * 1024 * 1024);
    $prev = libxml_use_internal_errors(true);
    $doc = new DOMDocument();
    $ok = $doc->loadXML($xml, LIBXML_NONET);
    libxml_clear_errors();
    libxml_use_internal_errors($prev);
    if (!$ok || $doc->documentElement === null || strtolower($doc->documentElement->localName) !== 'opml') {
        throw new HttpError(400, 'invalid_opml', 'OPML として読めません');
    }
    $entries = [];
    $walk = function (DOMElement $el, ?string $category) use (&$walk, &$entries) {
        foreach ($el->childNodes as $c) {
            if (!$c instanceof DOMElement || strtolower($c->localName) !== 'outline') {
                continue;
            }
            $xmlUrl = trim($c->getAttribute('xmlUrl'));
            $name = trim($c->getAttribute('title') ?: $c->getAttribute('text'));
            if ($xmlUrl !== '') {
                $entries[] = [$xmlUrl, $name, trim($c->getAttribute('htmlUrl')), $category];
            } else {
                $walk($c, $name !== '' ? $name : $category);
            }
        }
    };
    $body = null;
    foreach ($doc->documentElement->childNodes as $c) {
        if ($c instanceof DOMElement && strtolower($c->localName) === 'body') {
            $body = $c;
        }
    }
    if ($body === null) {
        throw new HttpError(400, 'invalid_opml', 'OPML に body がありません');
    }
    $walk($body, null);

    return with_write_tx(function (PDO $pdo) use ($entries) {
        $cats = [];
        foreach ($pdo->query('SELECT id, title FROM categories') as $row) {
            $cats[$row['title']] = (int)$row['id'];
        }
        $exists = $pdo->prepare('SELECT 1 FROM feeds WHERE url = ?');
        $insert = $pdo->prepare('INSERT INTO feeds(category_id, title, url, site_url, created_at) VALUES (?, ?, ?, ?, ?)');
        $added = 0;
        $skipped = 0;
        foreach ($entries as [$url, $name, $site, $cat]) {
            try {
                $url = normalize_feed_url($url);
            } catch (HttpError) {
                $skipped++;
                continue;
            }
            $exists->execute([$url]);
            if ($exists->fetchColumn() !== false) {
                $exists->closeCursor();
                $skipped++;
                continue;
            }
            $cid = null;
            if ($cat !== null) {
                $cat = mb_substr(plain_text($cat), 0, 200);
                if (!isset($cats[$cat])) {
                    $pos = (int)$pdo->query('SELECT COALESCE(MAX(position), 0) + 1 FROM categories')->fetchColumn();
                    $pdo->prepare('INSERT INTO categories(title, position) VALUES (?, ?)')->execute([$cat, $pos]);
                    $cats[$cat] = (int)$pdo->lastInsertId();
                }
                $cid = $cats[$cat];
            }
            $title = mb_substr(plain_text($name), 0, 200);
            $insert->execute([$cid, $title !== '' ? $title : (string)parse_url($url, PHP_URL_HOST), $url, $site, now_utc()]);
            $added++;
        }
        return ['added' => $added, 'skipped' => $skipped];
    });
}
