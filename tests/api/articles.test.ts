// 記事の一覧と状態(R4, R6, R7)、設定(R9)、CSRF(N3)
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { rss2, startServer, T0, type ApiServer } from './server'

let s: ApiServer
let feedA: number
let feedB: number
beforeAll(async () => {
  s = await startServer()
  const rfc = (ts: number) => new Date(ts * 1000).toUTCString()
  const items = (prefix: string, n: number) =>
    Array.from({ length: n }, (_, i) => ({ guid: `${prefix}${i}`, title: `${prefix}${i}`, date: rfc(T0 - (n - i) * 60) })).reverse()
  feedA = (await s.call('POST', 'feeds', { url: s.fixture('a.xml', rss2(items('a', 5))), category_id: null })).json.id
  feedB = (await s.call('POST', 'feeds', { url: s.fixture('b.xml', rss2(items('b', 3))), category_id: null })).json.id
})
afterAll(async () => {
  await s.stop()
})

type Item = { id: number; title: string; is_read: boolean; clipped: boolean }
async function list(query: string): Promise<{ items: Item[]; next: string | null; max_id: number }> {
  const r = await s.call('GET', `articles?${query}`)
  expect(r.status).toBe(200)
  return r.json
}

describe('一覧', () => {
  it('新しい順に並び、続きの位置で残りを読める', async () => {
    const first = await list(`view=feed:${feedA}&limit=2`)
    expect(first.items.map((i) => i.title)).toEqual(['a4', 'a3'])
    expect(first.next).not.toBeNull()
    const second = await list(`view=feed:${feedA}&limit=2&before=${encodeURIComponent(first.next!)}`)
    expect(second.items.map((i) => i.title)).toEqual(['a2', 'a1'])
    const third = await list(`view=feed:${feedA}&limit=2&before=${encodeURIComponent(second.next!)}`)
    expect(third.items.map((i) => i.title)).toEqual(['a0'])
    expect(third.next).toBeNull()
  })

  it('古い順の設定なら、古い順に並ぶ', async () => {
    await s.call('PUT', 'settings', { sort_order: 'oldest' })
    try {
      const first = await list(`view=feed:${feedB}&limit=2`)
      expect(first.items.map((i) => i.title)).toEqual(['b0', 'b1'])
      const rest = await list(`view=feed:${feedB}&limit=2&before=${encodeURIComponent(first.next!)}`)
      expect(rest.items.map((i) => i.title)).toEqual(['b2'])
    } finally {
      await s.call('PUT', 'settings', { sort_order: 'newest' })
    }
  })

  it('未読だけにできる。クリップの一覧では未読の指定を無視する', async () => {
    const [top] = (await list(`view=feed:${feedB}`)).items
    await s.call('PATCH', `articles/${top.id}`, { read: true, clipped: true })
    expect((await list(`view=feed:${feedB}&unread=1`)).items.map((i) => i.title)).toEqual(['b1', 'b0'])
    expect((await list('view=clips&unread=1')).items.map((i) => i.title)).toEqual(['b2'])
    const tree = (await s.call('GET', 'tree')).json
    expect(tree.feeds.find((f: { id: number }) => f.id === feedB).unread).toBe(2)
    expect(tree.clips).toBe(1)
    // 戻す
    const back = await s.call('PATCH', `articles/${top.id}`, { read: false, clipped: false })
    expect(back.json).toEqual({ id: top.id, is_read: false, clipped: false })
  })

  it('おかしな view や位置は 400、ない記事は 404', async () => {
    expect((await s.call('GET', 'articles?view=feed:abc')).status).toBe(400)
    expect((await s.call('GET', 'articles?view=all&before=xyz')).status).toBe(400)
    expect((await s.call('GET', 'articles/999999')).status).toBe(404)
    expect((await s.call('PATCH', 'articles/999999', { read: true })).status).toBe(404)
    expect((await s.call('PATCH', `articles/1`, { read: 'yes' })).status).toBe(400)
  })
})

describe('すべて既読', () => {
  it('一覧を読んだ時点より後に届いた記事は既読にしない', async () => {
    const before = await list(`view=feed:${feedA}&unread=1`)
    expect(before.items).toHaveLength(5)
    // 一覧を読んだ後に新しい記事が届く
    s.fixture('a.xml', rss2([{ guid: 'late', title: '後から届いた', date: new Date((T0 + 10) * 1000).toUTCString() }]))
    expect((await s.call('POST', `feeds/${feedA}/fetch`)).json.added).toBe(1)
    const r = await s.call('POST', 'articles/mark-read', { view: `feed:${feedA}`, max_id: before.max_id })
    expect(r.json).toEqual({ marked: 5 })
    expect((await list(`view=feed:${feedA}&unread=1`)).items.map((i) => i.title)).toEqual(['後から届いた'])
    // 他のフィードは変わらない
    expect((await list(`view=feed:${feedB}&unread=1`)).items).toHaveLength(3)
  })
})

describe('設定', () => {
  it('既定の値を返し、送った項目だけを変える。おかしな値は断る', async () => {
    const def = (await s.call('GET', 'settings')).json
    expect(def).toMatchObject({ fetch_interval_minutes: 30, keep_read_days: 30, keep_unread_days: 90, mark_read_on_open: true, sort_order: 'newest' })
    expect(def.keymap.next).toEqual(['n', 'j'])

    const r = await s.call('PUT', 'settings', { keymap: { next: ['ArrowDown', 'n', 'n'] }, mark_read_on_open: false })
    expect(r.status).toBe(200)
    expect(r.json.keymap.next).toEqual(['ArrowDown', 'n'])
    // 送らなかった操作は既定のまま
    expect(r.json.keymap.prev).toEqual(['p', 'k'])
    // 保存した keymap にない操作(後から増えた操作など)も既定のキーで埋まる
    expect(r.json.keymap.clear_read).toEqual(['c'])
    expect(r.json.mark_read_on_open).toBe(false)

    expect((await s.call('PUT', 'settings', { fetch_interval_minutes: 5 })).status).toBe(400)
    expect((await s.call('PUT', 'settings', { keymap: { explode: ['x'] } })).status).toBe(400)
    expect((await s.call('PUT', 'settings', { unknown: 1 })).status).toBe(400)
    expect((await s.call('PUT', 'settings', { sort_order: 'random' })).status).toBe(400)
  })
})

describe('CSRF', () => {
  it('X-Requested-With がない、または JSON でない書き込みは断る', async () => {
    const noHeader = await fetch(`${s.base}/api.php/categories`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'x' }),
    })
    expect(noHeader.status).toBe(403)
    const form = await s.call('POST', 'categories', 'title=x', { 'Content-Type': 'application/x-www-form-urlencoded' })
    expect(form.status).toBe(415)
  })
})
