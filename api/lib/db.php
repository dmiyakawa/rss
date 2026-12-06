<?php
declare(strict_types=1);

/**
 * データディレクトリ。本番では /var/lib/rss。
 * テストや開発では環境変数 RSS_DATA_DIR で差し替える。
 */
function data_dir(): string
{
    $dir = getenv('RSS_DATA_DIR');
    return ($dir !== false && $dir !== '') ? rtrim($dir, '/') : '/var/lib/rss';
}

function db(): PDO
{
    static $pdo = null;
    if ($pdo !== null) {
        return $pdo;
    }
    $pdo = new PDO('sqlite:' . data_dir() . '/rss.sqlite', null, null, [
        PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
        PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
    ]);
    $pdo->exec('PRAGMA busy_timeout = 5000');
    $pdo->exec('PRAGMA journal_mode = WAL');
    $pdo->exec('PRAGMA foreign_keys = ON');
    migrate($pdo);
    return $pdo;
}

/**
 * スキーマの移行。PRAGMA user_version に適用済みの番号を持つ。
 * 移行は追加のみで、適用済みのものは書き換えない。
 */
function migrations(): array
{
    return [
        1 => [
            'CREATE TABLE categories (
                id        INTEGER PRIMARY KEY,
                title     TEXT    NOT NULL,
                position  INTEGER NOT NULL
            )',
            'CREATE TABLE feeds (
                id               INTEGER PRIMARY KEY,
                category_id      INTEGER REFERENCES categories(id) ON DELETE SET NULL,
                title            TEXT NOT NULL,
                url              TEXT NOT NULL UNIQUE,
                site_url         TEXT NOT NULL DEFAULT \'\',
                etag             TEXT,
                last_modified    TEXT,
                last_fetched_at  TEXT,
                last_error       TEXT,
                error_count      INTEGER NOT NULL DEFAULT 0,
                created_at       TEXT NOT NULL
            )',
            'CREATE INDEX feeds_category ON feeds(category_id)',
            'CREATE TABLE articles (
                id            INTEGER PRIMARY KEY,
                feed_id       INTEGER REFERENCES feeds(id) ON DELETE SET NULL,
                feed_title    TEXT NOT NULL DEFAULT \'\',
                guid_hash     TEXT NOT NULL,
                url           TEXT NOT NULL DEFAULT \'\',
                title         TEXT NOT NULL DEFAULT \'\',
                author        TEXT NOT NULL DEFAULT \'\',
                content       TEXT NOT NULL DEFAULT \'\',
                published_at  TEXT NOT NULL,
                created_at    TEXT NOT NULL,
                is_read       INTEGER NOT NULL DEFAULT 0,
                clipped       INTEGER NOT NULL DEFAULT 0,
                UNIQUE (feed_id, guid_hash)
            )',
            'CREATE INDEX articles_feed_published ON articles(feed_id, published_at, id)',
            'CREATE INDEX articles_published ON articles(published_at, id)',
            'CREATE INDEX articles_unread ON articles(is_read, feed_id)',
            'CREATE INDEX articles_created ON articles(created_at)',
            'CREATE INDEX articles_clipped ON articles(clipped) WHERE clipped = 1',
            'CREATE TABLE purged (
                feed_id       INTEGER NOT NULL,
                guid_hash     TEXT NOT NULL,
                last_seen_at  TEXT NOT NULL,
                PRIMARY KEY (feed_id, guid_hash)
            )',
            'CREATE TABLE settings (
                key    TEXT PRIMARY KEY,
                value  TEXT NOT NULL
            )',
        ],
    ];
}

function migrate(PDO $pdo): void
{
    $all = migrations();
    $latest = max(array_keys($all));
    if ((int)$pdo->query('PRAGMA user_version')->fetchColumn() >= $latest) {
        return;
    }
    // 同時に来た最初のリクエスト同士が二重に移行しないよう、書き込みロックを取ってから確かめ直す
    $pdo->exec('BEGIN IMMEDIATE');
    try {
        $current = (int)$pdo->query('PRAGMA user_version')->fetchColumn();
        foreach ($all as $version => $statements) {
            if ($version <= $current) {
                continue;
            }
            foreach ($statements as $sql) {
                $pdo->exec($sql);
            }
            $pdo->exec('PRAGMA user_version = ' . (int)$version);
        }
        $pdo->exec('COMMIT');
    } catch (Throwable $e) {
        $pdo->exec('ROLLBACK');
        throw $e;
    }
}

/** UTC の ISO 8601 文字列(秒まで)。文字列の大小比較で時刻の前後がわかる */
function iso_utc(int $timestamp): string
{
    return gmdate('Y-m-d\TH:i:s\Z', $timestamp);
}

/**
 * 今の時刻(Unix 秒)。テストでは環境変数 RSS_NOW で固定・前進させられる
 * (組み込みサーバと CLI のときだけ効く)。
 */
function now_ts(): int
{
    if (PHP_SAPI === 'cli-server' || PHP_SAPI === 'cli') {
        $fake = getenv('RSS_NOW');
        if ($fake !== false && $fake !== '') {
            return (int)$fake;
        }
        $file = getenv('RSS_NOW_FILE');
        if ($file !== false && $file !== '' && is_file($file)) {
            return (int)trim((string)file_get_contents($file));
        }
    }
    return time();
}

function now_utc(): string
{
    return iso_utc(now_ts());
}

/**
 * 書き込みロックを取ってトランザクションを実行する。
 * 読んでから書くまでの間に他の処理(cron の取得など)が割り込まないよう、常に IMMEDIATE で始める。
 */
function with_write_tx(callable $fn): mixed
{
    $pdo = db();
    $pdo->exec('BEGIN IMMEDIATE');
    try {
        $result = $fn($pdo);
        $pdo->exec('COMMIT');
        return $result;
    } catch (Throwable $e) {
        $pdo->exec('ROLLBACK');
        throw $e;
    }
}
