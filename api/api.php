<?php
declare(strict_types=1);

// API の入口。パスは PATH_INFO で受ける(例: api.php/articles/3)。Apache の書き換え設定を要らなくするため。

require __DIR__ . '/lib/http.php';
require __DIR__ . '/lib/db.php';
require __DIR__ . '/lib/settings.php';
require __DIR__ . '/lib/sanitize.php';
require __DIR__ . '/lib/feed_parse.php';
require __DIR__ . '/lib/fetcher.php';
require __DIR__ . '/lib/feeds.php';
require __DIR__ . '/lib/articles.php';

/** 200 以外を返したいときに処理が返す */
final class Reply
{
    public function __construct(public readonly int $status, public readonly mixed $body = null)
    {
    }
}

/** 処理が JSON 以外を返すとき(OPML の書き出し) */
final class RawReply
{
    public function __construct(
        public readonly string $contentType,
        public readonly string $body,
        public readonly ?string $filename = null,
    ) {
    }
}

/**
 * [メソッド, パスの正規表現, 処理]。処理は正規表現の名前付きグループを受け取る。
 * GET 以外は CSRF ヘッダーを要求する。
 */
function routes(): array
{
    $json = fn() => read_json_body();
    $no = fn() => new Reply(204);
    return [
        ['GET', '#^tree$#', fn() => tree()],
        ['GET', '#^articles$#', fn() => list_articles($_GET)],
        ['POST', '#^articles/mark-read$#', fn() => mark_view_read($json())],
        ['GET', '#^articles/(?<id>\d+)$#', fn($m) => get_article((int)$m['id'])],
        ['PATCH', '#^articles/(?<id>\d+)$#', fn($m) => patch_article((int)$m['id'], $json())],
        ['POST', '#^feeds$#', fn() => new Reply(201, subscribe($json()))],
        ['PATCH', '#^feeds/(?<id>\d+)$#', fn($m) => update_feed((int)$m['id'], $json())],
        ['DELETE', '#^feeds/(?<id>\d+)$#', function ($m) use ($no) {
            delete_feed((int)$m['id']);
            return $no();
        }],
        ['POST', '#^feeds/(?<id>\d+)/fetch$#', fn($m) => ['added' => fetch_feed_now((int)$m['id'])] + get_feed((int)$m['id'])],
        ['POST', '#^categories$#', fn() => new Reply(201, create_category($json()))],
        ['POST', '#^categories/order$#', function () use ($json, $no) {
            order_categories($json());
            return $no();
        }],
        ['PATCH', '#^categories/(?<id>\d+)$#', fn($m) => update_category((int)$m['id'], $json())],
        ['DELETE', '#^categories/(?<id>\d+)$#', function ($m) use ($no) {
            delete_category((int)$m['id']);
            return $no();
        }],
        ['GET', '#^settings$#', fn() => get_settings()],
        ['PUT', '#^settings$#', fn() => put_settings($json())],
        ['GET', '#^opml$#', fn() => new RawReply('text/x-opml; charset=utf-8', export_opml(), 'rss-' . gmdate('Ymd', now_ts()) . '.opml')],
        ['POST', '#^opml$#', fn() => import_opml($json())],
    ];
}

function dispatch(string $method, string $path): void
{
    $allowed = [];
    foreach (routes() as [$routeMethod, $pattern, $handler]) {
        if (!preg_match($pattern, $path, $m)) {
            continue;
        }
        if ($routeMethod !== $method) {
            $allowed[] = $routeMethod;
            continue;
        }
        current_user();
        if ($method !== 'GET') {
            require_csrf_header();
        }
        $result = $handler($m);
        if ($result instanceof RawReply) {
            header('Content-Type: ' . $result->contentType);
            header('X-Content-Type-Options: nosniff');
            header('Cache-Control: no-store');
            if ($result->filename !== null) {
                header('Content-Disposition: attachment; filename="' . $result->filename . '"');
            }
            echo $result->body;
            return;
        }
        $reply = $result instanceof Reply ? $result : new Reply(200, $result);
        if ($reply->status === 204) {
            http_response_code(204);
            return;
        }
        send_json($reply->status, $reply->body);
        return;
    }
    if ($allowed !== []) {
        header('Allow: ' . implode(', ', array_unique($allowed)));
        throw new HttpError(405, 'method_not_allowed', 'このメソッドは使えません');
    }
    throw new HttpError(404, 'not_found', 'API がありません');
}

try {
    dispatch($_SERVER['REQUEST_METHOD'] ?? 'GET', trim($_SERVER['PATH_INFO'] ?? '', '/'));
} catch (HttpError $e) {
    send_json($e->status, ['error' => ['code' => $e->errorCode, 'message' => $e->getMessage()] + $e->extra]);
} catch (Throwable $e) {
    error_log('rss: ' . $e);
    send_json(500, ['error' => ['code' => 'internal', 'message' => 'サーバ内部のエラーです']]);
}
