<?php
declare(strict_types=1);

// 定期取得(R3)と古い記事の削除(R8)。cron から www-data で 15 分ごとに実行する。
//   php /var/www/html/restricted/rss/bin/fetch.php
// 取得の時期が来たフィードだけを取る(間隔は設定の fetch_interval_minutes)。
// 結果は1行だけ標準出力に出す。失敗したフィードの詳細は画面の設定から見る。

if (PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit(1);
}

$lib = __DIR__ . '/../lib';
if (!is_dir($lib)) {
    $lib = __DIR__ . '/../api/lib'; // リポジトリの中から実行したとき
}
require $lib . '/http.php';
require $lib . '/db.php';
require $lib . '/settings.php';
require $lib . '/sanitize.php';
require $lib . '/feed_parse.php';
require $lib . '/fetcher.php';

// 前の回がまだ動いていれば、何もしない
$lock = fopen(data_dir() . '/fetch.lock', 'c');
if ($lock === false || !flock($lock, LOCK_EX | LOCK_NB)) {
    fwrite(STDERR, "rss: 前回の取得がまだ終わっていません\n");
    exit(0);
}

try {
    $started = microtime(true);
    [$feeds, $added, $failed] = fetch_due_feeds();
    $purged = purge_old_articles();
    if ($feeds > 0 || $purged > 0) {
        printf("%s rss: フィード %d 件を取得(新着 %d、失敗 %d)、古い記事を %d 件削除、%.1f 秒\n",
            date('c'), $feeds, $added, $failed, $purged, microtime(true) - $started);
    }
} catch (Throwable $e) {
    fwrite(STDERR, 'rss: ' . $e . "\n");
    exit(1);
} finally {
    flock($lock, LOCK_UN);
}
