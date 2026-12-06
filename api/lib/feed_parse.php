<?php
declare(strict_types=1);

// フィード(RSS 2.0 / RSS 1.0 / Atom)の読み取り。
// 要素は名前空間ではなく要素名(localName)で探す。名前空間の書き方がまちまちなフィードが多いため。

const NS_ATOM = 'http://www.w3.org/2005/Atom';
const NS_CONTENT = 'http://purl.org/rss/1.0/modules/content/';
const NS_RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';

final class FeedParseError extends Exception
{
}

/**
 * フィードを読む。フィードでなければ FeedParseError。
 * 返り値: ['title', 'site_url', 'items' => [['guid', 'url', 'title', 'author', 'content', 'published'(Unix 秒 or null)]]]
 * content は無害化前の HTML。
 */
function parse_feed(string $xml, string $feedUrl = '', ?string $httpCharset = null): array
{
    $doc = load_feed_xml($xml, $httpCharset);
    $root = $doc->documentElement;
    if ($root === null) {
        throw new FeedParseError('XML として読めません');
    }
    return match (strtolower($root->localName)) {
        'rss' => parse_rss($root, $feedUrl),
        'rdf' => parse_rdf($root, $feedUrl),
        'feed' => parse_atom($root, $feedUrl),
        default => throw new FeedParseError('RSS でも Atom でもありません'),
    };
}

function load_feed_xml(string $xml, ?string $httpCharset): DOMDocument
{
    // 先頭の BOM と空白は、XML 宣言の前にあると読めなくなる
    $xml = preg_replace('/^(\xEF\xBB\xBF|\s)+/', '', $xml) ?? $xml;
    $head = substr($xml, 0, 200);
    $declared = preg_match('/^<\?xml[^>]*encoding\s*=/i', $head) === 1;
    if (!$declared && $httpCharset !== null && !preg_match('/^utf-?8$/i', $httpCharset)) {
        $converted = @mb_convert_encoding($xml, 'UTF-8', $httpCharset);
        if (is_string($converted)) {
            $xml = $converted;
        }
    }
    $prev = libxml_use_internal_errors(true);
    try {
        // LIBXML_NONET: 外部の DTD や実体を取りに行かない。LIBXML_NOENT は付けない(実体を展開しない)
        $flags = LIBXML_NONET | LIBXML_NOCDATA | LIBXML_COMPACT | LIBXML_BIGLINES;
        $doc = new DOMDocument();
        if (@$doc->loadXML($xml, $flags)) {
            return $doc;
        }
        // 壊れた XML(未定義の実体参照、閉じ忘れなど)は回復モードで読み直す
        $doc = new DOMDocument();
        $doc->recover = true;
        if (@$doc->loadXML($xml, $flags) && $doc->documentElement !== null) {
            return $doc;
        }
        throw new FeedParseError('XML として読めません');
    } finally {
        libxml_clear_errors();
        libxml_use_internal_errors($prev);
    }
}

/** 子要素のうち、要素名が $names のどれかに合うもの(書いた順の優先度で最初の1つ) */
function child_el(DOMElement $parent, string ...$names): ?DOMElement
{
    foreach ($names as $name) {
        foreach ($parent->childNodes as $c) {
            if ($c instanceof DOMElement && strcasecmp($c->localName, $name) === 0) {
                return $c;
            }
        }
    }
    return null;
}

/** @return DOMElement[] */
function child_els(DOMElement $parent, string $name): array
{
    $out = [];
    foreach ($parent->childNodes as $c) {
        if ($c instanceof DOMElement && strcasecmp($c->localName, $name) === 0) {
            $out[] = $c;
        }
    }
    return $out;
}

function child_text(DOMElement $parent, string ...$names): string
{
    foreach ($names as $name) {
        $el = child_el($parent, $name);
        if ($el !== null && trim($el->textContent) !== '') {
            return trim($el->textContent);
        }
    }
    return '';
}

/** 要素の中身を HTML として取り出す(XHTML の中身はそのまま、テキストはそのまま) */
function inner_xml(DOMElement $el): string
{
    $out = '';
    foreach ($el->childNodes as $c) {
        $out .= $el->ownerDocument->saveXML($c);
    }
    return $out;
}

function parse_date(string $s): ?int
{
    $s = trim($s);
    if ($s === '') {
        return null;
    }
    $ts = strtotime($s);
    if ($ts !== false) {
        return $ts;
    }
    // "Sat, 06 Dec 2026 10:00:00 JST" のように strtotime が知らないタイムゾーン名
    $fixed = preg_replace('/\b(JST)\b/', '+0900', $s);
    $ts = $fixed !== null ? strtotime($fixed) : false;
    return $ts === false ? null : $ts;
}

function parse_rss(DOMElement $root, string $feedUrl): array
{
    $channel = child_el($root, 'channel');
    if ($channel === null) {
        throw new FeedParseError('RSS の channel がありません');
    }
    $items = [];
    foreach (child_els($channel, 'item') as $item) {
        $items[] = rss_item($item);
    }
    return [
        'title' => child_text($channel, 'title'),
        'site_url' => rss_link($channel) ?? '',
        'items' => $items,
    ];
}

/** RSS 1.0。item は channel の外(rdf:RDF の直下)にある */
function parse_rdf(DOMElement $root, string $feedUrl): array
{
    $channel = child_el($root, 'channel');
    $items = [];
    foreach (child_els($root, 'item') as $item) {
        $parsed = rss_item($item);
        if ($parsed['guid'] === '' || $parsed['guid'] === $parsed['url']) {
            $about = $item->getAttributeNS(NS_RDF, 'about');
            if ($about !== '') {
                $parsed['guid'] = $about;
            }
        }
        $items[] = $parsed;
    }
    return [
        'title' => $channel !== null ? child_text($channel, 'title') : '',
        'site_url' => $channel !== null ? (rss_link($channel) ?? '') : '',
        'items' => $items,
    ];
}

/** RSS の link。テキストを持つ link を使い、なければ atom:link の rel=alternate */
function rss_link(DOMElement $el): ?string
{
    foreach (child_els($el, 'link') as $link) {
        $t = trim($link->textContent);
        if ($t !== '') {
            return $t;
        }
    }
    foreach (child_els($el, 'link') as $link) {
        $rel = $link->getAttribute('rel');
        if (($rel === '' || $rel === 'alternate') && $link->getAttribute('href') !== '') {
            return $link->getAttribute('href');
        }
    }
    return null;
}

function rss_item(DOMElement $item): array
{
    $url = rss_link($item) ?? '';
    $guid = child_text($item, 'guid');
    $content = '';
    foreach ($item->childNodes as $c) {
        if ($c instanceof DOMElement && $c->localName === 'encoded' && $c->namespaceURI === NS_CONTENT) {
            $content = $c->textContent;
            break;
        }
    }
    if (trim($content) === '') {
        $content = child_text($item, 'description');
    }
    $content = with_media($item, $content);
    $content .= enclosures_html($item);
    if ($url === '' && $guid !== '' && preg_match('#^https?://#i', $guid)) {
        // permalink としての guid だけがあるフィード
        $url = $guid;
    }
    return [
        'guid' => $guid,
        'url' => $url,
        'title' => child_text($item, 'title'),
        'author' => child_text($item, 'creator', 'author'),
        'content' => $content,
        'published' => parse_date(child_text($item, 'pubDate', 'date', 'published', 'updated')),
    ];
}

function parse_atom(DOMElement $root, string $feedUrl): array
{
    $items = [];
    foreach (child_els($root, 'entry') as $entry) {
        $items[] = atom_entry($entry, $root);
    }
    return [
        'title' => atom_text(child_el($root, 'title')),
        'site_url' => atom_link($root) ?? '',
        'items' => $items,
    ];
}

function atom_link(DOMElement $el): ?string
{
    $fallback = null;
    foreach (child_els($el, 'link') as $link) {
        $rel = $link->getAttribute('rel');
        $href = $link->getAttribute('href');
        if ($href === '') {
            continue;
        }
        if ($rel === '' || $rel === 'alternate') {
            return $href;
        }
        $fallback ??= $rel === 'self' ? null : $href;
    }
    return $fallback;
}

/** Atom のテキスト構造(type="text" / "html" / "xhtml")を HTML にする */
function atom_html(?DOMElement $el): string
{
    if ($el === null) {
        return '';
    }
    $type = strtolower($el->getAttribute('type'));
    if ($type === 'xhtml') {
        return inner_xml($el);
    }
    if ($type === 'html' || $type === 'text/html') {
        return $el->textContent;
    }
    // text(既定)は文字列なので、HTML として解釈されないようにエスケープする
    return nl2br(htmlspecialchars($el->textContent, ENT_QUOTES | ENT_HTML5, 'UTF-8'), false);
}

function atom_text(?DOMElement $el): string
{
    if ($el === null) {
        return '';
    }
    return $el->getAttribute('type') === 'xhtml' ? trim(strip_tags(inner_xml($el))) : trim($el->textContent);
}

function atom_entry(DOMElement $entry, DOMElement $feed): array
{
    $content = null;
    foreach ($entry->childNodes as $c) {
        if ($c instanceof DOMElement && $c->localName === 'content' && $c->getAttribute('src') === '') {
            $content = $c;
            break;
        }
    }
    $html = atom_html($content);
    if (trim($html) === '') {
        $html = atom_html(child_el($entry, 'summary'));
    }
    $html = with_media($entry, $html);
    $html .= enclosures_html($entry);
    $author = child_el($entry, 'author') ?? child_el($feed, 'author');
    return [
        'guid' => child_text($entry, 'id'),
        'url' => atom_link($entry) ?? '',
        'title' => atom_text(child_el($entry, 'title')),
        'author' => $author !== null ? child_text($author, 'name') : '',
        'content' => $html,
        'published' => parse_date(child_text($entry, 'published', 'updated', 'issued', 'modified')),
    ];
}

/**
 * Media RSS(YouTube など)。本文がなければ media:description を本文にし、
 * 本文に画像がなければ media:thumbnail を先頭に置く。
 */
function with_media(DOMElement $item, string $html): string
{
    $group = child_el($item, 'group');
    $scopes = $group !== null ? [$item, $group] : [$item];
    $description = '';
    $thumb = '';
    foreach ($scopes as $scope) {
        foreach ($scope->childNodes as $c) {
            if (!$c instanceof DOMElement) {
                continue;
            }
            if ($c->localName === 'description' && $c->prefix === 'media' && $description === '') {
                $description = trim($c->textContent);
            }
            if ($c->localName === 'thumbnail' && $thumb === '' && $c->getAttribute('url') !== '') {
                $thumb = $c->getAttribute('url');
            }
        }
    }
    if (trim($html) === '' && $description !== '') {
        $html = nl2br(htmlspecialchars($description, ENT_QUOTES | ENT_HTML5, 'UTF-8'), false);
    }
    if ($thumb !== '' && stripos($html, '<img') === false) {
        $html = '<p><img src="' . htmlspecialchars($thumb, ENT_QUOTES | ENT_HTML5, 'UTF-8') . '" alt=""></p>' . $html;
    }
    return $html;
}

/** 添付(ポッドキャストの音声など)へのリンク */
function enclosures_html(DOMElement $item): string
{
    $links = [];
    foreach (child_els($item, 'enclosure') as $enc) {
        $links[] = [$enc->getAttribute('url'), $enc->getAttribute('type')];
    }
    foreach (child_els($item, 'link') as $link) {
        if ($link->getAttribute('rel') === 'enclosure') {
            $links[] = [$link->getAttribute('href'), $link->getAttribute('type')];
        }
    }
    $out = '';
    foreach ($links as [$url, $type]) {
        if ($url === '') {
            continue;
        }
        $e = fn(string $s) => htmlspecialchars($s, ENT_QUOTES | ENT_HTML5, 'UTF-8');
        $label = $type !== '' ? $type : basename((string)parse_url($url, PHP_URL_PATH));
        $out .= '<p>添付: <a href="' . $e($url) . '">' . $e($label) . '</a></p>';
    }
    return $out;
}

/**
 * HTML のページから、フィードへのリンク(<link rel="alternate">)を探す。
 * 見つかったものを、ページの URL で解決した絶対 URL で返す。
 */
function discover_feed_links(string $html, string $pageUrl): array
{
    $doc = Dom\HTMLDocument::createFromString($html, LIBXML_NOERROR, 'UTF-8');
    $found = [];
    foreach ($doc->querySelectorAll('link[rel][href]') as $link) {
        $rels = preg_split('/\s+/', strtolower((string)$link->getAttribute('rel'))) ?: [];
        $type = strtolower(trim((string)$link->getAttribute('type')));
        if (!in_array('alternate', $rels, true)) {
            continue;
        }
        if (!in_array($type, ['application/rss+xml', 'application/atom+xml', 'application/rdf+xml', 'application/feed+xml'], true)) {
            continue;
        }
        $url = resolve_url(trim((string)$link->getAttribute('href')), $pageUrl);
        if ($url !== null && preg_match('#^https?://#i', $url)) {
            $found[] = $url;
        }
    }
    return array_values(array_unique($found));
}
