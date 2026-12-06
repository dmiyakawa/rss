// web/public/favicon.svg から、PNG のアイコンを作る。favicon.svg を変えたら実行して、できた PNG もコミットする。
//   favicon-32.png        … SVG のアイコンを使えないブラウザ向け
//   apple-touch-icon.png  … iOS のホーム画面向け(180x180)。iOS が角を丸めるので、背景を四角いっぱいに広げる
// 使い方: node scripts/make-icons.mjs
// Playwright は ~/work-misc/browser-check に入っているものを使う(このリポジトリには入れない)。
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'

const require = createRequire(join(process.env.HOME, 'work-misc/browser-check/'))
const { chromium } = require('playwright')

const dir = new URL('../web/public/', import.meta.url).pathname
const svg = readFileSync(join(dir, 'favicon.svg'), 'utf8')
// 角を丸めた背景(id="bg")を、四角いっぱいに広げたもの
const fullBleed = svg.replace(/(<rect id="bg"[^>]*?)x="2" y="2" width="60" height="60" rx="14"/, '$1x="0" y="0" width="64" height="64" rx="0"')
if (fullBleed === svg) throw new Error('favicon.svg に id="bg" の角丸の背景が見つかりません')

const browser = await chromium.launch()
try {
  for (const [name, size, source] of [['favicon-32.png', 32, svg], ['apple-touch-icon.png', 180, fullBleed]]) {
    const page = await browser.newPage({ viewport: { width: size, height: size } })
    const src = `data:image/svg+xml;base64,${Buffer.from(source).toString('base64')}`
    await page.setContent(`<body style="margin:0"><img src="${src}" width="${size}" height="${size}" style="display:block"></body>`)
    await page.screenshot({ path: join(dir, name), omitBackground: true })
    await page.close()
    console.log(`作りました: web/public/${name}`)
  }
} finally {
  await browser.close()
}
