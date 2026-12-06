// 定期取得(R3)、記事の重複の防止、古い記事の削除(R8)、クリップ(R7)
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { rss2, startServer, T0, type ApiServer } from './server'

let s: ApiServer
beforeEach(async () => {
  s = await startServer()
})
afterEach(async () => {
  await s.stop()
})

const DAY = 86400
const rfc = (ts: number) => new Date(ts * 1000).toUTCString()

async function subscribe(name: string, xml: string): Promise<number> {
  const r = await s.call('POST', 'feeds', { url: s.fixture(name, xml), category_id: null })
  expect(r.status).toBe(201)
  return r.json.id
}

async function titles(view = 'all', unread = false): Promise<string[]> {
  const r = await s.call('GET', `articles?view=${view}&unread=${unread ? 1 : 0}`)
  return r.json.items.map((i: { title: string }) => i.title)
}

async function feedState(id: number) {
  return (await s.call('GET', 'tree')).json.feeds.find((f: { id: number }) => f.id === id)
}

describe('定期取得', () => {
  it('間隔が来るまで取りに行かず、来たら新しい記事だけを足す', async () => {
    const id = await subscribe('f.xml', rss2([{ guid: '1', title: 'A', date: rfc(T0 - 100) }]))
    s.fixture('f.xml', rss2([
      { guid: '2', title: 'B', date: rfc(T0 + 60) },
      { guid: '1', title: 'A', date: rfc(T0 - 100) },
    ]))
    // 既定の間隔は 30 分。10 分後では取りに行かない
    s.setNow(T0 + 600)
    expect(s.runCron().status).toBe(0)
    expect(await titles()).toEqual(['A'])
    s.setNow(T0 + 1800)
    const r = s.runCron()
    expect(r.status).toBe(0)
    expect(r.stdout).toContain('フィード 1 件を取得(新着 1、失敗 0)')
    expect(await titles()).toEqual(['B', 'A'])
    expect((await feedState(id)).last_fetched_at).toBe(new Date((T0 + 1800) * 1000).toISOString().replace('.000', ''))
  })

  it('取り直しても、既読とクリップは変わらない。本文が変わった記事は書き換える', async () => {
    await subscribe('f.xml', rss2([{ guid: '1', title: 'A', body: '<p>古い本文</p>' }]))
    const [item] = (await s.call('GET', 'articles?view=all')).json.items
    await s.call('PATCH', `articles/${item.id}`, { read: true, clipped: true })
    s.fixture('f.xml', rss2([{ guid: '1', title: 'A 改', body: '<p>新しい本文</p>' }]))
    s.setNow(T0 + 3600)
    s.runCron()
    const after = (await s.call('GET', `articles/${item.id}`)).json
    expect(after).toMatchObject({ title: 'A 改', is_read: true, clipped: true })
    expect(after.content).toBe('<p>新しい本文</p>')
    expect((await s.call('GET', 'articles?view=all')).json.items).toHaveLength(1)
  })

  it('同じフィードの中で guid が重複していても、1 件にする。guid がなければリンクで区別する', async () => {
    const xml = `<?xml version="1.0"?><rss version="2.0"><channel><title>t</title>
      <item><title>x</title><guid>same</guid></item><item><title>x2</title><guid>same</guid></item>
      <item><title>l1</title><link>https://e.example/1</link></item>
      <item><title>l2</title><link>https://e.example/2</link></item></channel></rss>`
    await subscribe('d.xml', xml)
    expect((await titles()).sort()).toEqual(['l1', 'l2', 'x'])
  })

  it('304 が返ったら何もせず、成功として記録する', async () => {
    const id = await subscribe('f.xml', rss2([{ guid: '1', title: 'A' }]))
    s.setNow(T0 + 3600)
    s.runCron() // ETag を覚える
    s.setNow(T0 + 7200)
    s.runCron() // 304
    const f = await feedState(id)
    expect(f.last_error).toBeNull()
    expect(f.last_fetched_at).toBe(new Date((T0 + 7200) * 1000).toISOString().replace('.000', ''))
  })

  it('失敗は記録し、続けて失敗すると間隔を延ばす。成功すると元に戻る', async () => {
    const id = await subscribe('f.xml', rss2([{ guid: '1', title: 'A' }]))
    s.fixture('f.xml', 'これはフィードではない')
    s.setNow(T0 + 1800)
    s.runCron()
    let f = await feedState(id)
    expect(f.last_error).toContain('フィードとして読めません')
    expect(f.error_count).toBe(1)
    // 失敗 1 回なら間隔は 2 倍(60 分)。30 分後には取りに行かない
    s.setNow(T0 + 1800 + 1800)
    s.runCron()
    expect((await feedState(id)).error_count).toBe(1)
    s.fixture('f.xml', rss2([{ guid: '1', title: 'A' }]))
    s.setNow(T0 + 1800 + 3600)
    s.runCron()
    f = await feedState(id)
    expect(f.last_error).toBeNull()
    expect(f.error_count).toBe(0)
  })

  it('今すぐ取得は、間隔に関係なく取りに行く', async () => {
    const id = await subscribe('f.xml', rss2([{ guid: '1', title: 'A' }]))
    s.fixture('f.xml', rss2([{ guid: '2', title: 'B' }, { guid: '1', title: 'A' }]))
    const r = await s.call('POST', `feeds/${id}/fetch`)
    expect(r.status).toBe(200)
    expect(r.json.added).toBe(1)
  })

  it('前の回が動いている間は、何もせずに終わる', async () => {
    await subscribe('f.xml', rss2([{ guid: '1', title: 'A' }]))
    const { openSync, closeSync } = await import('node:fs')
    const { spawn } = await import('node:child_process')
    // 別のプロセスでロックを持ち続ける
    const holder = spawn('php', ['-r', `$f = fopen('${s.dataDir}/fetch.lock', 'c'); flock($f, LOCK_EX); echo "locked\\n"; sleep(5);`])
    await new Promise<void>((ok) => holder.stdout.once('data', () => ok()))
    try {
      const r = s.runCron()
      expect(r.status).toBe(0)
      expect(r.stderr).toContain('前回の取得がまだ終わっていません')
    } finally {
      holder.kill()
    }
    closeSync(openSync(`${s.dataDir}/fetch.lock`, 'r'))
  })
})

describe('古い記事の削除', () => {
  it('既読は 30 日、未読は 90 日で消える。クリップは消えない', async () => {
    const xml = rss2([
      { guid: 'read', title: '既読' },
      { guid: 'unread', title: '未読' },
      { guid: 'clip', title: 'クリップ' },
    ])
    await subscribe('f.xml', xml)
    const items = (await s.call('GET', 'articles?view=all')).json.items as { id: number; title: string }[]
    const byTitle = Object.fromEntries(items.map((i) => [i.title, i.id]))
    await s.call('PATCH', `articles/${byTitle['既読']}`, { read: true })
    await s.call('PATCH', `articles/${byTitle['クリップ']}`, { read: true, clipped: true })

    s.setNow(T0 + 29 * DAY)
    s.runCron()
    expect((await titles()).sort()).toEqual(['クリップ', '既読', '未読'].sort())

    s.setNow(T0 + 31 * DAY)
    expect(s.runCron().stdout).toContain('古い記事を 1 件削除')
    expect((await titles()).sort()).toEqual(['クリップ', '未読'].sort())

    s.setNow(T0 + 91 * DAY)
    s.runCron()
    expect(await titles()).toEqual(['クリップ'])
    expect((await s.call('GET', 'tree')).json).toMatchObject({ unread: 0, clips: 1 })
  })

  it('削除した記事は、フィードに残っていても取り込み直さない', async () => {
    // 日時のない記事は取得した時刻になるので、何日たっても「古い日時」では弾かれない
    await subscribe('f.xml', rss2([{ guid: 'stay', title: '残り続ける記事' }]))
    const [item] = (await s.call('GET', 'articles?view=all')).json.items
    await s.call('PATCH', `articles/${item.id}`, { read: true })
    s.setNow(T0 + 31 * DAY)
    s.runCron() // 取得(既存なので何もしない)の後に削除
    expect(await titles()).toEqual([])
    s.setNow(T0 + 32 * DAY)
    s.runCron()
    expect(await titles()).toEqual([])
    // フィードから消えて 60 日たてば印も消える(その後また現れたら新しい記事として扱う)
    s.fixture('f.xml', rss2([]))
    for (let d = 33; d <= 33 + 62; d += 2) {
      s.setNow(T0 + d * DAY)
      s.runCron()
    }
    s.fixture('f.xml', rss2([{ guid: 'stay', title: '残り続ける記事' }]))
    s.setNow(T0 + 100 * DAY)
    s.runCron()
    expect(await titles()).toEqual(['残り続ける記事'])
  })

  it('未読を残す日数より古い日時の記事は取り込まない', async () => {
    await subscribe('f.xml', rss2([
      { guid: 'new', title: '新しい', date: rfc(T0 - 10 * DAY) },
      { guid: 'old', title: '古い', date: rfc(T0 - 100 * DAY) },
    ]))
    expect(await titles()).toEqual(['新しい'])
  })

  it('日数を 0 にすると、その種類は削除しない', async () => {
    expect((await s.call('PUT', 'settings', { keep_read_days: 0, keep_unread_days: 0 })).status).toBe(200)
    await subscribe('f.xml', rss2([
      { guid: 'r', title: '既読' },
      { guid: 'ancient', title: '大昔', date: rfc(T0 - 3000 * DAY) },
    ]))
    const items = (await s.call('GET', 'articles?view=all')).json.items as { id: number; title: string }[]
    await s.call('PATCH', `articles/${items.find((i) => i.title === '既読')!.id}`, { read: true })
    s.setNow(T0 + 400 * DAY)
    s.runCron()
    expect((await titles()).sort()).toEqual(['大昔', '既読'].sort())
  })

  it('フィードを削除しても、クリップした記事はフィード名と一緒に残る', async () => {
    const id = await subscribe('f.xml', rss2([{ guid: '1', title: '残す' }, { guid: '2', title: '消える' }], '消すフィード'))
    const items = (await s.call('GET', 'articles?view=all')).json.items as { id: number; title: string }[]
    await s.call('PATCH', `articles/${items.find((i) => i.title === '残す')!.id}`, { clipped: true })
    expect((await s.call('DELETE', `feeds/${id}`)).status).toBe(204)
    const all = (await s.call('GET', 'articles?view=all')).json.items
    expect(all).toHaveLength(1)
    expect(all[0]).toMatchObject({ title: '残す', feed_id: null, feed_title: '消すフィード', clipped: true })
    expect((await s.call('GET', 'articles?view=clips')).json.items).toHaveLength(1)
    // フィードがなくても削除の対象にならない
    s.setNow(T0 + 400 * DAY)
    s.runCron()
    expect((await s.call('GET', 'articles?view=all')).json.items).toHaveLength(1)
  })
})
