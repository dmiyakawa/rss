<?php
declare(strict_types=1);

// 記事の一覧と状態(R4, R6, R7)

const ARTICLE_LIST_MAX = 200;

/**
 * 一覧の範囲(view)を SQL の条件にする。
 * all / clips / uncat / cat:<id> / feed:<id>
 * @return array{0:string,1:array}
 */
function view_condition(string $view): array
{
    if ($view === 'all') {
        return ['1 = 1', []];
    }
    if ($view === 'clips') {
        return ['a.clipped = 1', []];
    }
    if ($view === 'uncat') {
        return ['a.feed_id IN (SELECT id FROM feeds WHERE category_id IS NULL)', []];
    }
    if (preg_match('/^cat:(\d+)$/', $view, $m)) {
        return ['a.feed_id IN (SELECT id FROM feeds WHERE category_id = ?)', [(int)$m[1]]];
    }
    if (preg_match('/^feed:(\d+)$/', $view, $m)) {
        return ['a.feed_id = ?', [(int)$m[1]]];
    }
    throw new HttpError(400, 'invalid_view', 'view が正しくありません');
}

function article_row(array $r): array
{
    $r['id'] = (int)$r['id'];
    $r['feed_id'] = $r['feed_id'] === null ? null : (int)$r['feed_id'];
    $r['is_read'] = (bool)$r['is_read'];
    $r['clipped'] = (bool)$r['clipped'];
    return $r;
}

const ARTICLE_COLUMNS = 'a.id, a.feed_id, COALESCE(f.title, a.feed_title) AS feed_title, a.title, a.url, a.author,
    a.published_at, a.is_read, a.clipped';

/**
 * 記事の一覧(本文なし)。
 * $before は前の結果の next(並び順の続きの位置)。クリップの一覧では、未読だけの指定を無視する。
 */
function list_articles(array $q): array
{
    $view = is_string($q['view'] ?? null) ? $q['view'] : 'all';
    [$where, $params] = view_condition($view);
    $unread = ($q['unread'] ?? '0') === '1' && $view !== 'clips';
    if ($unread) {
        $where .= ' AND a.is_read = 0';
    }
    $limit = max(1, min(ARTICLE_LIST_MAX, (int)($q['limit'] ?? 100)));
    $newest = get_settings()['sort_order'] !== 'oldest';
    $before = is_string($q['before'] ?? null) ? $q['before'] : '';
    if ($before !== '') {
        if (!preg_match('/^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ)\|(\d+)$/', $before, $m)) {
            throw new HttpError(400, 'invalid_cursor', 'before が正しくありません');
        }
        $op = $newest ? '<' : '>';
        $where .= " AND (a.published_at $op ? OR (a.published_at = ? AND a.id $op ?))";
        array_push($params, $m[1], $m[1], (int)$m[2]);
    }
    $dir = $newest ? 'DESC' : 'ASC';
    $pdo = db();
    // max_id は一覧より先に読む。後から届いた記事を「すべて既読」に含めないため
    $maxId = (int)$pdo->query('SELECT COALESCE(MAX(id), 0) FROM articles')->fetchColumn();
    $st = $pdo->prepare('SELECT ' . ARTICLE_COLUMNS . " FROM articles a LEFT JOIN feeds f ON f.id = a.feed_id
        WHERE $where ORDER BY a.published_at $dir, a.id $dir LIMIT " . ($limit + 1));
    $st->execute($params);
    $rows = array_map('article_row', $st->fetchAll());
    $next = null;
    if (count($rows) > $limit) {
        array_pop($rows);
        $last = $rows[count($rows) - 1];
        $next = $last['published_at'] . '|' . $last['id'];
    }
    return ['items' => $rows, 'next' => $next, 'max_id' => $maxId];
}

function get_article(int $id): array
{
    $st = db()->prepare('SELECT ' . ARTICLE_COLUMNS . ', a.content FROM articles a LEFT JOIN feeds f ON f.id = a.feed_id WHERE a.id = ?');
    $st->execute([$id]);
    $row = $st->fetch();
    if ($row === false) {
        throw new HttpError(404, 'not_found', '記事がありません(古い記事として削除された可能性があります)');
    }
    return article_row($row);
}

function patch_article(int $id, array $data): array
{
    $sets = [];
    $params = [];
    if (array_key_exists('read', $data)) {
        $sets[] = 'is_read = ?';
        $params[] = req_bool($data, 'read') ? 1 : 0;
    }
    if (array_key_exists('clipped', $data)) {
        $sets[] = 'clipped = ?';
        $params[] = req_bool($data, 'clipped') ? 1 : 0;
    }
    if ($sets === []) {
        throw new HttpError(400, 'invalid_field', 'read か clipped を指定してください');
    }
    with_write_tx(function (PDO $pdo) use ($sets, $params, $id) {
        $st = $pdo->prepare('UPDATE articles SET ' . implode(', ', $sets) . ' WHERE id = ?');
        $st->execute([...$params, $id]);
        if ($st->rowCount() === 0 && $pdo->query('SELECT 1 FROM articles WHERE id = ' . $id)->fetchColumn() === false) {
            throw new HttpError(404, 'not_found', '記事がありません');
        }
    });
    $st = db()->prepare('SELECT id, is_read, clipped FROM articles WHERE id = ?');
    $st->execute([$id]);
    $r = $st->fetch();
    return ['id' => (int)$r['id'], 'is_read' => (bool)$r['is_read'], 'clipped' => (bool)$r['clipped']];
}

/** view の中で ID が max_id 以下の未読を既読にする。返り値は既読にした数 */
function mark_view_read(array $data): array
{
    $view = req_string($data, 'view', 100);
    $maxId = req_int($data, 'max_id', 0, PHP_INT_MAX);
    [$where, $params] = view_condition($view);
    $n = with_write_tx(function (PDO $pdo) use ($where, $params, $maxId) {
        // UPDATE では別名が使えないので、条件を副問い合わせに入れる
        $st = $pdo->prepare("UPDATE articles SET is_read = 1 WHERE is_read = 0 AND id <= ? AND id IN (
            SELECT a.id FROM articles a WHERE $where)");
        $st->execute([$maxId, ...$params]);
        return $st->rowCount();
    });
    return ['marked' => $n];
}
