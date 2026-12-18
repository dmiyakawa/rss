// 画面の通し確認。ビルドして scripts/stage.sh でまとめたディレクトリを php -S で配信し、
// ヘッドレス Chromium で操作する。テスト用のフィードも同じサーバの /fixtures/ から配る。
//
// 使い方: node tests/e2e/app.e2e.mjs <stage ディレクトリ> <スクリーンショットの出力先ディレクトリ>
// Playwright は ~/work-misc/browser-check に入っているものを使う(このリポジトリには入れない)。
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'

const require = createRequire(join(process.env.HOME, 'work-misc/browser-check/'))
const { chromium } = require('playwright')

const [stageDir, shotDir] = process.argv.slice(2)
if (!stageDir || !shotDir) {
  console.error('usage: node tests/e2e/app.e2e.mjs <stage> <shots>')
  process.exit(2)
}

const dataDir = mkdtempSync(join(tmpdir(), 'rss-e2e-'))
const fixtureDir = join(dataDir, 'fixtures')
mkdirSync(fixtureDir)
const port = 8890 + Math.floor(Math.random() * 100)
const router = new URL('../../scripts/dev-router.php', import.meta.url).pathname
const php = spawn('php', ['-S', `127.0.0.1:${port}`, '-t', stageDir, router], {
  env: { ...process.env, RSS_DATA_DIR: dataDir, RSS_DEV_USER: 'e2e@example.com', RSS_FIXTURE_DIR: fixtureDir, PHP_CLI_SERVER_WORKERS: '4' },
  stdio: 'ignore',
})
const base = `http://127.0.0.1:${port}/`

const api = async (method, path, body) => {
  const res = await fetch(`${base}api.php/${path}`, {
    method,
    headers: { 'X-Requested-With': 'rss', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  })
  return res.status === 204 ? null : res.json()
}

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
/** items は新しいものから。date は分単位で今から前へずらす */
function feedXml(title, items) {
  const now = Date.now()
  return `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>${esc(title)}</title><link>https://example.com/</link>
${items
  .map(
    (it, i) => `<item><title>${esc(it.title)}</title><link>https://example.com/${encodeURIComponent(it.guid)}</link><guid>${esc(it.guid)}</guid>
<pubDate>${new Date(now - (i + 1) * 60000).toUTCString()}</pubDate><description>${esc(it.body ?? `<p>${it.title} の本文</p>`)}</description></item>`,
  )
  .join('\n')}</channel></rss>`
}

/** 画面は API の応答を待たずに変わるので、サーバ側の記事が条件を満たすまで待つ */
async function waitForArticle(id, pred, timeoutMs = 5000) {
  const until = Date.now() + timeoutMs
  let a
  while (Date.now() < until) {
    a = await api('GET', `articles/${id}`)
    if (pred(a)) return a
    await new Promise((r) => setTimeout(r, 100))
  }
  throw new Error(`記事 ${id} が期待した状態になりません: ${JSON.stringify({ is_read: a?.is_read, clipped: a?.clipped })}`)
}

let browser
let mainPage = null
const results = []
async function step(name, fn) {
  try {
    await fn()
    results.push(`ok   ${name}`)
  } catch (e) {
    if (mainPage) await mainPage.screenshot({ path: join(shotDir, 'failure.png') }).catch(() => {})
    results.push(`FAIL ${name}\n     ${String(e.message).split('\n').join('\n     ')}`)
    throw e
  }
}

try {
  for (let i = 0; i < 50; i++) {
    try {
      await fetch(base)
      break
    } catch {
      await new Promise((r) => setTimeout(r, 100))
    }
  }

  // ---- データの用意 ----
  const longBody = `<p>長い本文の始まり</p>${'<p>段落の文章が続きます。スクロールの確認に使う長さにします。</p>'.repeat(80)}<p id="end">長い本文の終わり</p>`
  writeFileSync(join(fixtureDir, 'tech.xml'), feedXml('技術ブログ', [
    { guid: 't1', title: '技術記事1' },
    { guid: 't2', title: '技術記事2(長い)', body: longBody },
    { guid: 't3', title: '技術記事3' },
  ]))
  writeFileSync(join(fixtureDir, 'news.xml'), feedXml('ニュースサイト', [
    { guid: 'n1', title: 'ニュース1' },
    {
      guid: 'evil',
      title: '<img src=x onerror=alert(1)>危ない記事',
      body: '<p>本文</p><script>alert("script")</script><img src="x" onerror="alert(\'img\')"><a href="javascript:alert(1)">リンク</a><svg onload="alert(1)"></svg>',
    },
  ]))
  writeFileSync(join(fixtureDir, 'later.xml'), feedXml('後から登録するフィード', [{ guid: 'l1', title: '後から1' }]))
  writeFileSync(join(fixtureDir, 'site.html'), '<html><head><link rel="alternate" type="application/rss+xml" href="later.xml"></head></html>')
  const catTech = await api('POST', 'categories', { title: '技術' })
  const catNews = await api('POST', 'categories', { title: 'ニュース' })
  const tech = await api('POST', 'feeds', { url: `${base}fixtures/tech.xml`, category_id: catTech.id })
  const news = await api('POST', 'feeds', { url: `${base}fixtures/news.xml`, category_id: catNews.id })
  assert.equal(tech.added, 3)
  assert.equal(news.added, 2)

  browser = await chromium.launch({ args: ['--disable-dev-shm-usage'] })
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } })
  // 本文の画像や元の記事など、外部への通信はすべてここで返す
  await context.route(/^https?:\/\/(?!127\.0\.0\.1)/, (r) => r.fulfill({ status: 200, contentType: 'text/plain', body: 'external' }))
  const page = await context.newPage()
  mainPage = page
  const errors = []
  const dialogs = []
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`))
  page.on('console', (m) => {
    // 外部の画像(src="x" など)が読めないのは本文の都合なので数えない
    if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(`console: ${m.text()}`)
  })
  page.on('dialog', async (d) => {
    dialogs.push(`${d.type()}: ${d.message()}`)
    if (d.type() === 'confirm') await d.accept()
    else await d.dismiss()
  })
  const selectedTitle = () => page.locator('.list-item.selected .title').innerText()
  const sideCount = (label) => page.locator('.side-item', { hasText: label }).first().locator('.count')

  await step('開くと、すべての記事の未読が一覧に出る', async () => {
    await page.goto(base)
    await page.waitForURL(/#\/all$/)
    await page.locator('.list-item').first().waitFor()
    assert.equal(await page.locator('.list-item').count(), 5)
    assert.equal(await sideCount('すべての記事').innerText(), '5')
    assert.equal(await sideCount('技術ブログ').innerText(), '3')
    await page.screenshot({ path: join(shotDir, 'reader-light.png') })
  })

  await step('n と p で記事を移り、本文が出て既読になる', async () => {
    await page.keyboard.press('n')
    const first = await selectedTitle()
    await page.locator('.article h1').filter({ hasText: first }).waitFor()
    await page.keyboard.press('n')
    const second = await selectedTitle()
    assert.notEqual(first, second)
    await page.locator('.article h1').filter({ hasText: second }).waitFor()
    await page.keyboard.press('p')
    assert.equal(await selectedTitle(), first)
    // 2 件を読んだので未読は 3
    await page.waitForFunction(() => document.querySelector('.side-item .count')?.textContent === '3')
    assert.equal(await page.title(), '(3) rss')
  })

  await step('s でクリップ、もう一度で外す。u で未読に戻す', async () => {
    await page.keyboard.press('s')
    await page.locator('.list-item.selected .clip', { hasText: '★' }).waitFor()
    await page.locator('.article .byline button.on').waitFor()
    assert.equal(await sideCount('クリップ').innerText(), '1')
    const id = Number(await page.locator('.list-item.selected').getAttribute('data-id'))
    await waitForArticle(id, (a) => a.clipped === true)

    await page.keyboard.press('u')
    await page.locator('.list-item.selected.unread').waitFor()
    await page.waitForFunction(() => document.querySelector('.side-item .count')?.textContent === '4')
    await page.keyboard.press('u')
    await page.locator('.list-item.selected.read').waitFor()
    await waitForArticle(id, (a) => a.is_read === true)
  })

  await step('c で既読の記事を一覧から外す。選んでいる記事は残す', async () => {
    const selectedId = await page.locator('.list-item.selected').getAttribute('data-id')
    const readOthers = await page.locator('.list-item.read:not(.selected)').count()
    const total = await page.locator('.list-item').count()
    assert.ok(readOthers > 0, '外す対象の既読の記事がない')
    await page.keyboard.press('c')
    await page.locator('.toast', { hasText: `既読の記事 ${readOthers} 件を一覧から外しました` }).waitFor()
    assert.equal(await page.locator('.list-item').count(), total - readOthers)
    assert.equal(await page.locator('.list-item.read:not(.selected)').count(), 0)
    assert.equal(await page.locator('.list-item.selected').getAttribute('data-id'), selectedId)
    // DB からは消えていない
    assert.equal((await api('GET', 'articles?view=all&unread=0')).items.length, 5)
    // 読み直すと、未読だけの一覧として出し直す(読み直しても選んでいた記事は外れる)
    await page.keyboard.press('r')
    await page.waitForFunction((n) => document.querySelectorAll('.list-item').length === n, total - readOthers - 1)
  })

  await step('危ない本文やタイトルを開いても、スクリプトが動かない', async () => {
    await page.locator('.list-item', { hasText: '危ない記事' }).click()
    await page.locator('.article .content').filter({ hasText: '本文' }).waitFor()
    await page.waitForTimeout(300)
    assert.deepEqual(dialogs, [])
    const html = await page.locator('.article .content').innerHTML()
    assert.doesNotMatch(html, /<script|onerror|javascript:|<svg/i)
    // タイトルは文字として出る
    assert.match(await page.locator('.article h1').innerText(), /危ない記事/)
  })

  await step('Space で本文をスクロールし、末尾では次の記事へ進む', async () => {
    await page.locator('.list-item', { hasText: '技術記事2(長い)' }).click()
    await page.locator('.article .content').filter({ hasText: '長い本文の始まり' }).waitFor()
    const scrollTop = () => page.locator('.article-pane').evaluate((el) => el.scrollTop)
    assert.equal(await scrollTop(), 0)
    await page.keyboard.press('Space')
    await page.waitForFunction(() => document.querySelector('.article-pane').scrollTop > 0)
    await page.keyboard.press('Shift+Space')
    await page.waitForFunction(() => document.querySelector('.article-pane').scrollTop === 0)
    const before = await selectedTitle()
    for (let i = 0; i < 40 && (await selectedTitle()) === before; i++) {
      await page.keyboard.press('Space')
      await page.waitForTimeout(30)
    }
    assert.notEqual(await selectedTitle(), before)
  })

  await step('o で元の記事を新しいタブで開く', async () => {
    const url = await page.locator('.article h1 a').getAttribute('href')
    const [popup] = await Promise.all([context.waitForEvent('page'), page.keyboard.press('o')])
    await popup.waitForURL(url)
    await popup.close()
  })

  await step('N と P で未読のあるフィードへ移る', async () => {
    // ここまでで全部読んでいるので、2 つのフィードに 1 件ずつ未読を作る
    const all = (await api('GET', 'articles?view=all&unread=0')).items
    for (const t of ['技術記事3', 'ニュース1']) {
      await api('PATCH', `articles/${all.find((a) => a.title === t).id}`, { read: false })
    }
    await page.keyboard.press('r')
    await page.waitForFunction(() => document.querySelector('.side-item .count')?.textContent === '2')
    await page.keyboard.press('N')
    await page.waitForURL(/#\/feed\/\d+$/)
    const firstFeed = page.url()
    await page.locator('.list-item').first().waitFor()
    await page.keyboard.press('N')
    await page.waitForURL((u) => u.href !== firstFeed && /#\/feed\/\d+$/.test(u.href))
    await page.keyboard.press('P')
    await page.waitForURL(firstFeed)
  })

  await step('A で表示中の一覧をすべて既読にする', async () => {
    await page.goto(`${base}#/feed/${tech.id}`)
    await page.locator('.list-head h2', { hasText: '技術ブログ' }).waitFor()
    await page.locator('.list-item').first().waitFor()
    await page.keyboard.press('A')
    await page.locator('.toast', { hasText: '既読にしました' }).waitFor()
    assert.ok(dialogs.some((d) => d.startsWith('confirm:')))
    const left = (await api('GET', `articles?view=feed:${tech.id}&unread=1`)).items
    assert.deepEqual(left.map((a) => a.title), [], '既読にならなかった記事がある')
    assert.equal(await page.locator('.side-item', { hasText: '技術ブログ' }).locator('.count').count(), 0)
  })

  await step('未読だけ/すべてを切り替えられ、設定に残る', async () => {
    await page.keyboard.press('r')
    await page.locator('.list-end', { hasText: '未読の記事はありません' }).waitFor()
    await page.locator('.list-head select[aria-label="表示する記事"]').selectOption('all')
    await page.locator('.list-item').first().waitFor()
    assert.equal(await page.locator('.list-item').count(), 3)
    // 設定の保存は一覧の読み直しと並んで走るので、保存されるまで待つ
    for (let i = 0; i < 50 && (await api('GET', 'settings')).unread_only !== false; i++) await page.waitForTimeout(100)
    assert.equal((await api('GET', 'settings')).unread_only, false)
    await page.locator('.list-head select[aria-label="表示する記事"]').selectOption('unread')
    await page.locator('.list-end', { hasText: '未読の記事はありません' }).waitFor()
  })

  await step('一覧の上で並び順を古い順に変えられ、設定に残る', async () => {
    await page.locator('.side-item', { hasText: 'すべての記事' }).click()
    await page.locator('.list-head select[aria-label="表示する記事"]').selectOption('all')
    await page.locator('.list-item').first().waitFor()
    const titles = () => page.locator('.list-item .title').allInnerTexts()
    const newest = await titles()
    await page.locator('.list-head select[aria-label="並び順"]').selectOption('oldest')
    // 読み直しの間は一覧が空になるので、並びが入れ替わるまで待つ
    const reversed = [...newest].reverse()
    await page.waitForFunction(
      (want) => [...document.querySelectorAll('.list-item .title')].map((e) => e.textContent).join('\n') === want,
      reversed.join('\n'),
    )
    assert.equal((await api('GET', 'settings')).sort_order, 'oldest')
    await page.locator('.list-head select[aria-label="並び順"]').selectOption('newest')
    await page.waitForFunction(
      (want) => [...document.querySelectorAll('.list-item .title')].map((e) => e.textContent).join('\n') === want,
      newest.join('\n'),
    )
    await page.locator('.list-head select[aria-label="表示する記事"]').selectOption('unread')
  })

  await step('? でキーの一覧を出し、Esc で閉じる', async () => {
    await page.keyboard.press('?')
    await page.locator('.dialog', { hasText: 'キーの一覧' }).waitFor()
    await page.screenshot({ path: join(shotDir, 'help.png') })
    await page.keyboard.press('Escape')
    await page.locator('.dialog').waitFor({ state: 'detached' })
  })

  await step('設定:サイトの URL からフィードを登録する', async () => {
    await page.locator('.sidebar footer a', { hasText: '設定' }).click()
    await page.waitForURL(/#\/settings$/)
    await page.locator('input[placeholder="フィードかサイトの URL"]').fill(`${base}fixtures/site.html`)
    await page.locator('form', { hasText: '登録' }).locator('select').selectOption({ label: 'ニュース' })
    await page.locator('button[type=submit]', { hasText: '登録' }).click()
    await page.locator('.message', { hasText: '「後から登録するフィード」を登録しました(記事 1 件)' }).waitFor()
    await page.locator('.side-item', { hasText: '後から登録するフィード' }).waitFor()
  })

  await step('設定:フィードの名前とカテゴリ、カテゴリの名前と順番を変える', async () => {
    const row = page.locator(`tr[data-feed-id="${news.id}"]`)
    await row.locator('input[aria-label="フィードの名前"]').fill('ニュース(改名)')
    await row.locator('input[aria-label="フィードの名前"]').press('Tab')
    await page.locator('.side-item', { hasText: 'ニュース(改名)' }).waitFor()
    await page.locator(`tr[data-feed-id="${news.id}"] select`).selectOption({ label: '技術' })
    await page.waitForFunction(async () => true)
    for (let i = 0; i < 50; i++) {
      if ((await api('GET', 'tree')).feeds.find((f) => f.id === news.id).category_id === catTech.id) break
      await page.waitForTimeout(100)
    }
    assert.equal((await api('GET', 'tree')).feeds.find((f) => f.id === news.id).category_id, catTech.id)

    await page.locator('input[aria-label="カテゴリの名前"]').nth(1).fill('話題')
    await page.locator('input[aria-label="カテゴリの名前"]').nth(1).press('Tab')
    await page.locator('.side-item', { hasText: '話題' }).waitFor()
    await page.locator('button[aria-label="上へ"]').nth(1).click()
    await page.waitForFunction(() => document.querySelectorAll('input[aria-label="カテゴリの名前"]')[0]?.value === '話題')
    await page.screenshot({ path: join(shotDir, 'settings.png'), fullPage: true })
  })

  await step('設定:キーを足すと、読む画面でそのキーが効く', async () => {
    const row = page.locator('.settings tr', { hasText: '次の記事' }).first()
    await row.locator('button', { hasText: '追加' }).click()
    await page.keyboard.press('x')
    await row.locator('kbd', { hasText: 'x' }).waitFor()
    assert.deepEqual((await api('GET', 'settings')).keymap.next, ['n', 'j', 'x'])
    // 他の操作と同じキーなら警告する
    const clipRow = page.locator('.settings tr', { hasText: 'クリップの切り替え' })
    await clipRow.locator('button', { hasText: '追加' }).click()
    await page.keyboard.press('x')
    await page.locator('.settings .error', { hasText: '同じキーが複数の操作に' }).waitFor()
    await page.locator('table.keymap').screenshot({ path: join(shotDir, 'settings-keymap.png') })
    await page.locator('.settings table').first().screenshot({ path: join(shotDir, 'settings-feeds.png') })
    await clipRow.locator('button[aria-label="x を外す"]').click()
    await page.locator('.settings .error', { hasText: '同じキーが複数の操作に' }).waitFor({ state: 'detached' })

    await page.locator('.side-item', { hasText: 'すべての記事' }).click()
    await page.waitForURL(/#\/all$/)
    await page.locator('.list-item').first().waitFor()
    await page.keyboard.press('x')
    await page.locator('.list-item.selected').waitFor()
  })

  await step('入力欄にいるときはキー操作をしない', async () => {
    await page.locator('.side-item', { hasText: 'すべての記事' }).click()
    await page.locator('.list-item').first().waitFor()
    await page.locator('.list-head select[aria-label="表示する記事"]').focus()
    await page.keyboard.press('n')
    // select の中での n は操作にしない(選んでいる記事は変わらない)
    assert.equal(await page.locator('.list-item.selected').count(), 0)
    await page.locator('.list-head select[aria-label="表示する記事"]').blur()
  })

  await step('一覧と本文の仕切りをドラッグで動かせる(既定の 100%〜200%)、ダブルクリックで戻る', async () => {
    const listWidth = () => page.locator('.list-pane').evaluate((e) => e.getBoundingClientRect().width)
    const box = await page.locator('.splitter').boundingBox()
    const x = box.x + box.width / 2
    const y = box.y + 200
    assert.equal(await listWidth(), 400)
    const drag = async (dx) => {
      await page.mouse.move(x, y)
      await page.mouse.down()
      await page.mouse.move(x + dx / 2, y)
      await page.mouse.move(x + dx, y)
      await page.mouse.up()
    }
    await drag(150)
    assert.equal(await listWidth(), 550)
    await page.screenshot({ path: join(shotDir, 'list-wide.png') })
    // 1280px の画面では本文に 360px を残すので 680px まで
    await drag(1000)
    assert.equal(await listWidth(), 680)
    await page.mouse.move(x + 280, y)
    await page.mouse.down()
    await page.mouse.move(x - 500, y)
    await page.mouse.up()
    assert.equal(await listWidth(), 400)
    await drag(100)
    // 開き直しても覚えている
    await page.reload()
    await page.locator('.splitter').waitFor()
    assert.equal(await listWidth(), 500)
    await page.locator('.splitter').dblclick()
    assert.equal(await listWidth(), 400)
    assert.equal(await page.evaluate(() => localStorage.getItem('rss.listWidth')), null)
  })

  await step('ダークモードで配色が変わる', async () => {
    await page.emulateMedia({ colorScheme: 'dark' })
    await page.keyboard.press('n')
    await page.locator('.article h1').waitFor()
    const bg = await page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor)
    assert.equal(bg, 'rgb(27, 28, 30)')
    await page.screenshot({ path: join(shotDir, 'reader-dark.png') })
    await page.emulateMedia({ colorScheme: 'light' })
  })

  await step('狭い画面では一覧と本文を 1 つずつ出す', async () => {
    // ここまでで全部読んでいるので、既読も出す
    await api('PUT', 'settings', { unread_only: false })
    const narrow = await context.newPage()
    await narrow.setViewportSize({ width: 390, height: 800 })
    await narrow.goto(`${base}#/all`)
    await narrow.locator('.list-item').first().waitFor()
    assert.equal(await narrow.locator('.article-pane').isVisible(), false)
    await narrow.locator('.list-item').first().click()
    await narrow.locator('.article h1').waitFor()
    assert.equal(await narrow.locator('.list-pane').isVisible(), false)
    await narrow.screenshot({ path: join(shotDir, 'narrow-article.png') })
    await narrow.locator('.article .back').click()
    await narrow.locator('.list-pane').waitFor()
    await narrow.locator('.list-head .back').click()
    await narrow.locator('.sidebar').waitFor()
    await narrow.close()
  })

  await step('コンソールにエラーが出ていない', async () => {
    assert.deepEqual(errors, [])
  })
} finally {
  await browser?.close()
  php.kill()
  rmSync(dataDir, { recursive: true, force: true })
  console.log(results.join('\n'))
}
