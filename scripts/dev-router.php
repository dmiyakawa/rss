<?php
declare(strict_types=1);

// PHP の組み込みサーバ(php -S)用のルーター。開発とテストでだけ使い、本番には置かない。
//   php -S 127.0.0.1:8080 -t <アプリのディレクトリ> scripts/dev-router.php
// 環境変数 RSS_FIXTURE_DIR があれば、/fixtures/<名前> でそのディレクトリのファイルを返す
// (テストで、取得するフィードの代わりにする)。ETag を付け、If-None-Match が合えば 304 を返す。
// 名前が .sjis.xml で終わるものは、XML 宣言を持たない Shift_JIS のフィードとして
// Content-Type に charset=Shift_JIS を付ける。

if (PHP_SAPI !== 'cli-server') {
    http_response_code(404);
    exit;
}

$path = parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH) ?: '/';
$fixtures = getenv('RSS_FIXTURE_DIR');
if ($fixtures && preg_match('#^/fixtures/([\w.\-]+)$#', $path, $m)) {
    $file = rtrim($fixtures, '/') . '/' . $m[1];
    if (!is_file($file)) {
        http_response_code(404);
        exit;
    }
    if (preg_match('/^status-(\d{3})/', $m[1], $s)) {
        http_response_code((int)$s[1]);
    }
    $body = (string)file_get_contents($file);
    $etag = '"' . md5($body) . '"';
    header('ETag: ' . $etag);
    if (($_SERVER['HTTP_IF_NONE_MATCH'] ?? '') === $etag) {
        http_response_code(304);
        exit;
    }
    $type = match (true) {
        str_ends_with($m[1], '.sjis.xml') => 'application/xml; charset=Shift_JIS',
        str_ends_with($m[1], '.html') => 'text/html; charset=utf-8',
        default => 'application/xml',
    };
    header('Content-Type: ' . $type);
    echo $body;
    exit;
}
// それ以外は組み込みサーバの通常の処理に任せる
return false;
