<?php
declare(strict_types=1);

// フィードの本文(外部の HTML)の無害化。許可した要素と属性だけを残す。
// 画面ではこの結果を v-html で描くので、ここを通らない HTML を DB に入れてはいけない。

/** 中身ごと捨てる要素 */
const SANITIZE_DROP = [
    'script', 'style', 'iframe', 'frame', 'frameset', 'object', 'embed', 'applet', 'param',
    'form', 'input', 'button', 'select', 'option', 'optgroup', 'textarea', 'label', 'fieldset', 'legend',
    'template', 'noscript', 'noembed', 'noframes', 'head', 'title', 'meta', 'link', 'base',
    'svg', 'math', 'canvas', 'dialog', 'portal', 'slot',
];

/** 残す要素と、その要素で残す属性 */
const SANITIZE_ALLOW = [
    'a' => ['href', 'title'],
    'abbr' => ['title'],
    'b' => [], 'bdi' => [], 'bdo' => ['dir'], 'big' => [], 'blockquote' => ['cite'], 'br' => [],
    'caption' => [], 'center' => [], 'cite' => [], 'code' => [], 'col' => ['span'], 'colgroup' => ['span'],
    'dd' => [], 'del' => [], 'details' => ['open'], 'dfn' => [], 'div' => [], 'dl' => [], 'dt' => [],
    'em' => [], 'figcaption' => [], 'figure' => [],
    'h1' => [], 'h2' => [], 'h3' => [], 'h4' => [], 'h5' => [], 'h6' => [], 'hr' => [],
    'i' => [], 'img' => ['src', 'alt', 'title', 'width', 'height'], 'ins' => [], 'kbd' => [],
    'li' => ['value'], 'mark' => [], 'ol' => ['start', 'reversed', 'type'], 'p' => [], 'pre' => [], 'q' => ['cite'],
    'rp' => [], 'rt' => [], 'ruby' => [], 's' => [], 'samp' => [], 'small' => [], 'span' => [], 'strike' => [],
    'strong' => [], 'sub' => [], 'summary' => [], 'sup' => [],
    'table' => [], 'tbody' => [], 'td' => ['colspan', 'rowspan'], 'tfoot' => [], 'th' => ['colspan', 'rowspan', 'scope'],
    'thead' => [], 'time' => ['datetime'], 'tr' => [], 'tt' => [], 'u' => [], 'ul' => [], 'var' => [], 'wbr' => [],
];

/** URL を取る属性 */
const SANITIZE_URL_ATTRS = ['href', 'src', 'cite'];

/**
 * HTML の断片を無害化する。$baseUrl は相対 URL を解決する基準(記事のリンク)。
 */
function sanitize_html(string $html, string $baseUrl = ''): string
{
    if (trim($html) === '') {
        return '';
    }
    if (!mb_check_encoding($html, 'UTF-8')) {
        $html = mb_convert_encoding($html, 'UTF-8', 'UTF-8');
    }
    $doc = Dom\HTMLDocument::createFromString(
        '<!DOCTYPE html><html><head><meta charset="utf-8"></head><body>' . $html,
        LIBXML_NOERROR,
        'UTF-8',
    );
    $body = $doc->body;
    if ($body === null) {
        return '';
    }
    sanitize_children($body, $baseUrl);
    return trim($body->innerHTML);
}

function sanitize_children(Dom\Node $parent, string $baseUrl): void
{
    $child = $parent->firstChild;
    while ($child !== null) {
        $next = $child->nextSibling;
        if ($child instanceof Dom\Element) {
            $name = strtolower($child->localName);
            // HTML 以外の名前空間(SVG や MathML の中身)は、要素名が同じでも別物なので捨てる
            $foreign = $child->namespaceURI !== null && $child->namespaceURI !== 'http://www.w3.org/1999/xhtml';
            if ($foreign || in_array($name, SANITIZE_DROP, true)) {
                $child->remove();
            } elseif (!array_key_exists($name, SANITIZE_ALLOW)) {
                // 知らない要素は外して中身だけ残す。中身は先に処理しておくので、
                // 移した後はもとの次の兄弟から続ける($next のまま)
                sanitize_children($child, $baseUrl);
                while ($child->firstChild !== null) {
                    $parent->insertBefore($child->firstChild, $child);
                }
                $child->remove();
            } else {
                sanitize_attributes($child, $name, $baseUrl);
                sanitize_children($child, $baseUrl);
            }
        } elseif (!($child instanceof Dom\Text)) {
            // コメント、処理命令など
            $child->remove();
        }
        $child = $next;
    }
}

function sanitize_attributes(Dom\Element $el, string $name, string $baseUrl): void
{
    $allowed = SANITIZE_ALLOW[$name];
    if ($name === 'img') {
        // 遅延読み込みの仕組みでは、本当の画像が data-src などに入っていることが多い
        $src = $el->getAttribute('src') ?? '';
        if ($src === '' || str_starts_with(strtolower(trim($src)), 'data:')) {
            foreach (['data-src', 'data-original', 'data-lazy-src'] as $alt) {
                $v = $el->getAttribute($alt);
                if ($v !== null && $v !== '') {
                    $el->setAttribute('src', $v);
                    break;
                }
            }
        }
    }
    foreach (iterator_to_array($el->attributes) as $attr) {
        $an = strtolower($attr->name);
        if (!in_array($an, $allowed, true)) {
            $el->removeAttribute($attr->name);
            continue;
        }
        if (in_array($an, SANITIZE_URL_ATTRS, true)) {
            $url = safe_url($attr->value, $baseUrl, $name === 'a' && $an === 'href');
            if ($url === null) {
                $el->removeAttribute($attr->name);
            } else {
                $el->setAttribute($attr->name, $url);
            }
        }
    }
    if ($name === 'a') {
        $el->setAttribute('target', '_blank');
        $el->setAttribute('rel', 'noopener noreferrer');
    } elseif ($name === 'img') {
        if (!$el->hasAttribute('src')) {
            $el->remove();
            return;
        }
        $el->setAttribute('loading', 'lazy');
        $el->setAttribute('referrerpolicy', 'no-referrer');
    }
}

/**
 * 許可したスキームの絶対 URL にして返す。使えなければ null。
 * $allowMailto は a の href のときだけ true。
 */
function safe_url(string $url, string $baseUrl, bool $allowMailto = false): ?string
{
    // 制御文字や空白を挟んで "java\tscript:" のように書く手口があるので、先に取り除く
    $url = trim(preg_replace('/[\x00-\x20\x7f]+/', '', $url) ?? '');
    if ($url === '') {
        return null;
    }
    if (str_starts_with($url, '#')) {
        return null;
    }
    $abs = resolve_url($url, $baseUrl);
    if ($abs === null) {
        return null;
    }
    $scheme = strtolower((string)parse_url($abs, PHP_URL_SCHEME));
    if ($scheme === 'http' || $scheme === 'https' || ($allowMailto && $scheme === 'mailto')) {
        return $abs;
    }
    return null;
}

/** 相対 URL を基準の URL で解決する。解決できなければ null */
function resolve_url(string $url, string $baseUrl): ?string
{
    if (preg_match('#^[a-zA-Z][a-zA-Z0-9+.\-]*:#', $url)) {
        return $url;
    }
    if ($baseUrl === '') {
        return null;
    }
    $base = parse_url($baseUrl);
    if (!is_array($base) || !isset($base['scheme'], $base['host'])) {
        return null;
    }
    $origin = $base['scheme'] . '://' . $base['host'] . (isset($base['port']) ? ':' . $base['port'] : '');
    if (str_starts_with($url, '//')) {
        return $base['scheme'] . ':' . $url;
    }
    if (str_starts_with($url, '/')) {
        return $origin . remove_dot_segments_keep_query($url);
    }
    $basePath = $base['path'] ?? '/';
    if (str_starts_with($url, '?')) {
        return $origin . $basePath . $url;
    }
    $dir = substr($basePath, 0, (int)strrpos($basePath, '/') + 1);
    return $origin . remove_dot_segments_keep_query($dir . $url);
}

/** パスの . と .. を整理する(クエリとフラグメントはそのまま) */
function remove_dot_segments_keep_query(string $pathAndRest): string
{
    $cut = strcspn($pathAndRest, '?#');
    $path = substr($pathAndRest, 0, $cut);
    $rest = substr($pathAndRest, $cut);
    $out = [];
    $segments = explode('/', $path);
    foreach ($segments as $i => $seg) {
        if ($seg === '.') {
            if ($i === count($segments) - 1) {
                $out[] = '';
            }
            continue;
        }
        if ($seg === '..') {
            if (count($out) > 1) {
                array_pop($out);
            }
            if ($i === count($segments) - 1) {
                $out[] = '';
            }
            continue;
        }
        $out[] = $seg;
    }
    $joined = implode('/', $out);
    if (!str_starts_with($joined, '/')) {
        $joined = '/' . $joined;
    }
    return $joined . $rest;
}

/** タイトルや著者名など、HTML を含まない短い文字列にする */
function plain_text(string $s, int $maxChars = 1000): string
{
    if (!mb_check_encoding($s, 'UTF-8')) {
        $s = mb_convert_encoding($s, 'UTF-8', 'UTF-8');
    }
    // タイトルに HTML や実体参照が入っているフィードがある(二重にエスケープされていることも多い)。
    // 実体参照を戻してからタグを取り除く。画面は文字列として描くので、ここは見た目のための処理
    for ($i = 0; $i < 2 && preg_match('/&(#?[a-zA-Z0-9]+);/', $s); $i++) {
        $s = html_entity_decode($s, ENT_QUOTES | ENT_HTML5, 'UTF-8');
    }
    if (preg_match('#</?[a-zA-Z]#', $s)) {
        $s = strip_tags($s);
    }
    $s = trim(preg_replace('/\s+/u', ' ', $s) ?? '');
    return mb_substr($s, 0, $maxChars);
}
