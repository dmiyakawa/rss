// フィードの登録と読み取り(R1, R3)、カテゴリ(R2)、OPML(R10)
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { rss2, startServer, type ApiServer } from './server'

let s: ApiServer
beforeAll(async () => {
  s = await startServer()
})
afterAll(async () => {
  await s.stop()
})

async function articlesOf(feedId: number) {
  const r = await s.call('GET', `articles?view=feed:${feedId}&unread=0`)
  expect(r.status).toBe(200)
  return r.json.items as { id: number; title: string; url: string; author: string; published_at: string }[]
}

async function content(id: number): Promise<string> {
  return (await s.call('GET', `articles/${id}`)).json.content
}

describe('フィードの登録と読み取り', () => {
  it('RSS 2.0 を登録すると、その場で記事を取り込む', async () => {
    const url = s.fixture(
      'rss2.xml',
      rss2([
        { guid: 'a2', title: '二つ目 &amp; 実体', date: 'Mon, 30 Nov 2026 10:00:00 +0900' },
        { guid: 'a1', title: '一つ目', date: 'Sun, 29 Nov 2026 10:00:00 GMT' },
      ], 'RSS2 のフィード'),
    )
    const r = await s.call('POST', 'feeds', { url, category_id: null })
    expect(r.status).toBe(201)
    expect(r.json).toMatchObject({ title: 'RSS2 のフィード', url, site_url: 'https://example.com/', added: 2, last_error: null })
    const items = await articlesOf(r.json.id)
    // 新しい順。二重にエスケープされたタイトルは文字に戻す
    expect(items.map((i) => i.title)).toEqual(['二つ目 & 実体', '一つ目'])
    expect(items[0].published_at).toBe('2026-11-30T01:00:00Z')
  })

  it('RSS 1.0(RDF)を読める。content:encoded を本文にし、無害化する', async () => {
    const r = await s.call('POST', 'feeds', { url: s.staticFixture('rdf.xml'), category_id: null })
    expect(r.status).toBe(201)
    expect(r.json.title).toBe('RDF のテスト')
    const [item] = await articlesOf(r.json.id)
    expect(item).toMatchObject({ title: 'はてな風の記事', url: 'https://rdf.example.jp/entry/1', author: '書いた人', published_at: '2026-11-30T03:00:00Z' })
    const html = await content(item.id)
    expect(html).toContain('本文です')
    expect(html).not.toContain('onerror')
    expect(html).toContain('referrerpolicy="no-referrer"')
  })

  it('Atom を読める。相対リンクはフィードの URL で解決し、type="text" はエスケープする', async () => {
    const r = await s.call('POST', 'feeds', { url: s.staticFixture('atom.xml'), category_id: null })
    expect(r.status).toBe(201)
    expect(r.json).toMatchObject({ title: 'Atom のテスト', site_url: 'https://atom.example.com/' })
    const items = await articlesOf(r.json.id)
    expect(items.map((i) => i.title)).toEqual(['二つ目 太字', '一つ目'])
    expect(items[0].url).toBe(`${s.base}/posts/2`)
    expect(items[0].author).toBe('著者A')
    const second = await content(items[0].id)
    expect(second).toContain('<em>本文</em>')
    expect(second).toContain(`src="${s.base}/posts/img/2.png"`)
    expect(await content(items[1].id)).toBe('&lt;script&gt;は文字として出る')
  })

  it('XML 宣言がなく、HTTP で Shift_JIS と書かれたフィードを読める', async () => {
    const r = await s.call('POST', 'feeds', { url: s.staticFixture('feed.sjis.xml'), category_id: null })
    expect(r.status).toBe(201)
    expect(r.json.title).toBe('シフトJISのフィード')
    const [item] = await articlesOf(r.json.id)
    expect(item.title).toBe('日本語のタイトル')
    expect(await content(item.id)).toBe('本文も日本語')
  })

  it('壊れた XML も、読めるところまで読む', async () => {
    const r = await s.call('POST', 'feeds', { url: s.staticFixture('broken.xml'), category_id: null })
    expect(r.status).toBe(201)
    const items = await articlesOf(r.json.id)
    expect(items.length).toBeGreaterThanOrEqual(1)
  })

  it('外部の実体(XXE)を読み込まない', async () => {
    const r = await s.call('POST', 'feeds', { url: s.staticFixture('xxe.xml'), category_id: null })
    if (r.status === 201) {
      for (const item of await articlesOf(r.json.id)) {
        expect(item.title).not.toContain('root:')
        expect(await content(item.id)).not.toContain('root:')
      }
    } else {
      expect(r.status).toBe(422)
    }
  })

  it('YouTube のように本文がないフィードは、説明とサムネイルを本文にする', async () => {
    const r = await s.call('POST', 'feeds', { url: s.staticFixture('youtube.xml'), category_id: null })
    expect(r.status).toBe(201)
    const [item] = await articlesOf(r.json.id)
    expect(item.url).toBe('https://www.youtube.com/watch?v=abc123')
    const html = await content(item.id)
    expect(html).toContain('src="https://i.ytimg.com/vi/abc123/hqdefault.jpg"')
    expect(html).toMatch(/動画の説明<br>\s*2行目/)
  })

  it('サイトのページの URL から、書かれているフィードを見つけて登録する', async () => {
    s.staticFixture('atom.xml')
    // atom.xml は上で登録済みなので、別の名前で置く
    s.fixture('found.xml', (await (await fetch(s.fixtureUrl('atom.xml'))).text()).replace('Atom のテスト', '見つけたフィード'))
    s.fixture('site.html', '<html><head><link rel="alternate" type="application/rss+xml" href="found.xml"></head><body></body></html>')
    const r = await s.call('POST', 'feeds', { url: s.fixtureUrl('site.html'), category_id: null })
    expect(r.status).toBe(201)
    expect(r.json).toMatchObject({ title: '見つけたフィード', url: s.fixtureUrl('found.xml') })
  })

  it('登録済みの URL、フィードでないもの、取れないものは登録しない', async () => {
    const dup = await s.call('POST', 'feeds', { url: s.fixtureUrl('rss2.xml'), category_id: null })
    expect(dup.status).toBe(409)
    s.fixture('plain.html', '<html><body>フィードなし</body></html>')
    const notFeed = await s.call('POST', 'feeds', { url: s.fixtureUrl('plain.html'), category_id: null })
    expect(notFeed.status).toBe(422)
    const missing = await s.call('POST', 'feeds', { url: s.fixtureUrl('nothing.xml'), category_id: null })
    expect(missing.status).toBe(422)
    expect(missing.json.error.message).toContain('404')
    const js = await s.call('POST', 'feeds', { url: 'javascript:alert(1)', category_id: null })
    expect(js.status).toBe(400)
    const before = (await s.call('GET', 'tree')).json.feeds.length
    expect(before).toBe(8)
  })
})

describe('カテゴリ', () => {
  it('作成、名前の変更、並べ替えができ、削除すると中のフィードは未分類になる', async () => {
    const a = (await s.call('POST', 'categories', { title: 'ニュース' })).json
    const b = (await s.call('POST', 'categories', { title: '技術' })).json
    const feed = (await s.call('POST', 'feeds', { url: s.fixture('cat.xml', rss2([{ guid: 'c1', title: 'c' }])), category_id: a.id })).json
    expect(feed.category_id).toBe(a.id)

    expect((await s.call('PATCH', `categories/${b.id}`, { title: 'テック' })).status).toBe(200)
    expect((await s.call('POST', 'categories/order', { ids: [b.id, a.id] })).status).toBe(204)
    let tree = (await s.call('GET', 'tree')).json
    expect(tree.categories.map((c: { title: string }) => c.title)).toEqual(['テック', 'ニュース'])
    // 一部だけの並べ替えは受け付けない
    expect((await s.call('POST', 'categories/order', { ids: [b.id] })).status).toBe(400)

    // カテゴリ単位の一覧
    const inCat = (await s.call('GET', `articles?view=cat:${a.id}&unread=1`)).json.items
    expect(inCat.map((i: { title: string }) => i.title)).toEqual(['c'])

    expect((await s.call('DELETE', `categories/${a.id}`)).status).toBe(204)
    tree = (await s.call('GET', 'tree')).json
    expect(tree.feeds.find((f: { id: number }) => f.id === feed.id).category_id).toBeNull()
    expect((await s.call('PATCH', `feeds/${feed.id}`, { category_id: 99999 })).status).toBe(400)
  })

  it('フィードの名前と URL を変えられる。URL の重複は断る', async () => {
    const f = (await s.call('POST', 'feeds', { url: s.fixture('rename.xml', rss2([{ guid: 'r1', title: 'r' }])), category_id: null })).json
    const r = await s.call('PATCH', `feeds/${f.id}`, { title: '  新しい名前 ' })
    expect(r.json.title).toBe('新しい名前')
    expect((await s.call('PATCH', `feeds/${f.id}`, { url: s.fixtureUrl('rss2.xml') })).status).toBe(409)
    expect((await s.call('PATCH', `feeds/${f.id}`, { title: '' })).status).toBe(400)
  })
})

describe('OPML', () => {
  it('書き出したものを、別の環境に取り込める', async () => {
    const out = await s.call('GET', 'opml')
    expect(out.status).toBe(200)
    expect(out.headers.get('content-disposition')).toMatch(/attachment; filename="rss-\d{8}\.opml"/)
    expect(out.text).toContain('<outline text="テック" title="テック"')

    const other = await startServer()
    try {
      const imported = await other.call('POST', 'opml', { opml: out.text })
      expect(imported.status).toBe(200)
      const tree = (await other.call('GET', 'tree')).json
      expect(imported.json.added).toBe(tree.feeds.length)
      expect(tree.feeds.length).toBe((await s.call('GET', 'tree')).json.feeds.length)
      // 2 回目は全部飛ばす
      expect((await other.call('POST', 'opml', { opml: out.text })).json).toEqual({ added: 0, skipped: tree.feeds.length })
    } finally {
      await other.stop()
    }
  })

  it('入れ子のカテゴリは一番近いものに入れる。OPML でないものは断る', async () => {
    const other = await startServer()
    try {
      const opml = `<?xml version="1.0"?><opml version="1.0"><body>
        <outline text="外"><outline text="中"><outline text="A" xmlUrl="https://a.example/feed"/></outline>
        <outline text="B" xmlUrl="https://b.example/feed"/></outline>
        <outline text="C" xmlUrl="https://c.example/feed"/>
        <outline text="bad" xmlUrl="javascript:x"/></body></opml>`
      expect((await other.call('POST', 'opml', { opml })).json).toEqual({ added: 3, skipped: 1 })
      const tree = (await other.call('GET', 'tree')).json
      const cat = (id: number | null) => tree.categories.find((c: { id: number }) => c.id === id)?.title ?? null
      const byTitle = Object.fromEntries(tree.feeds.map((f: { title: string; category_id: number | null }) => [f.title, cat(f.category_id)]))
      expect(byTitle).toEqual({ A: '中', B: '外', C: null })
      expect((await other.call('POST', 'opml', { opml: '<html></html>' })).status).toBe(400)
    } finally {
      await other.stop()
    }
  })
})
