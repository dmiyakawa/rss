// API のテスト用に、一時ディレクトリの DB で PHP の組み込みサーバを起動する。
// 取得するフィードも同じサーバが /fixtures/ で返す(scripts/dev-router.php)。
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const ROOT = resolve(import.meta.dirname, '../..')
const API_DIR = join(ROOT, 'api')
const ROUTER = join(ROOT, 'scripts/dev-router.php')
export const TEST_USER = 'tester@example.com'
/** テストの「今」の既定値(2026-12-01T00:00:00Z) */
export const T0 = Date.UTC(2026, 11, 1) / 1000

export interface ApiServer {
  dataDir: string
  base: string
  /** api.php を基準にしたパスで呼ぶ。body を渡すと JSON で送る */
  call(method: string, path: string, body?: unknown, headers?: Record<string, string>): Promise<ApiResponse>
  /** /fixtures/<name> で返すファイルを書く。返り値はその URL */
  fixture(name: string, content: string | Uint8Array): string
  fixtureUrl(name: string): string
  /** tests/api/fixtures/<name> をそのまま /fixtures/<name> で返すようにする。返り値はその URL */
  staticFixture(name: string): string
  /** サーバと cron の「今」を Unix 秒で決める */
  setNow(ts: number): void
  /** bin/fetch.php を cron と同じように実行する */
  runCron(): { status: number | null; stdout: string; stderr: string }
  stop(): Promise<void>
}

export interface ApiResponse {
  status: number
  // テストでは中身を自由に調べたいので any にする
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  json: any
  text: string
  headers: Headers
}

function freePort(): Promise<number> {
  return new Promise((ok, ng) => {
    const s = createServer()
    s.once('error', ng)
    s.listen(0, '127.0.0.1', () => {
      const addr = s.address()
      s.close(() => (typeof addr === 'object' && addr ? ok(addr.port) : ng(new Error('no port'))))
    })
  })
}

async function waitUntilUp(base: string, proc: ChildProcess): Promise<void> {
  for (let i = 0; i < 100; i++) {
    if (proc.exitCode !== null) throw new Error(`php -S が終了しました (code ${proc.exitCode})`)
    try {
      await fetch(`${base}/api.php/tree`)
      return
    } catch {
      await new Promise((r) => setTimeout(r, 50))
    }
  }
  throw new Error('php -S が起動しません')
}

export async function startServer(): Promise<ApiServer> {
  const dataDir = mkdtempSync(join(tmpdir(), 'rss-test-'))
  const fixtureDir = join(dataDir, 'fixtures')
  mkdirSync(fixtureDir)
  const nowFile = join(dataDir, 'now')
  writeFileSync(nowFile, String(T0))
  const port = await freePort()
  const env = {
    ...process.env,
    RSS_DATA_DIR: dataDir,
    RSS_DEV_USER: TEST_USER,
    RSS_FIXTURE_DIR: fixtureDir,
    RSS_NOW_FILE: nowFile,
    // API の処理の中から同じサーバの /fixtures/ を取りに行くので、複数のワーカーで処理させる
    PHP_CLI_SERVER_WORKERS: '4',
  }
  const proc = spawn('php', ['-S', `127.0.0.1:${port}`, '-t', API_DIR, ROUTER], {
    env,
    stdio: ['ignore', 'ignore', 'pipe'],
  })
  let stderr = ''
  proc.stderr?.on('data', (d) => (stderr += String(d)))
  const base = `http://127.0.0.1:${port}`
  await waitUntilUp(base, proc)

  async function toApiResponse(res: Response): Promise<ApiResponse> {
    const text = await res.text()
    let json: unknown = null
    if (text !== '' && (res.headers.get('content-type') ?? '').includes('json')) {
      try {
        json = JSON.parse(text)
      } catch {
        throw new Error(`JSON ではない応答 (${res.status}): ${text}\n--- php stderr ---\n${stderr}`)
      }
    }
    if (res.status === 500) throw new Error(`500: ${text}\n--- php stderr ---\n${stderr}`)
    return { status: res.status, json, text, headers: res.headers }
  }

  return {
    dataDir,
    base,
    async call(method, path, body, headers = {}) {
      const h: Record<string, string> = { 'X-Requested-With': 'rss', ...headers }
      let payload: string | undefined
      if (body !== undefined) {
        h['Content-Type'] ??= 'application/json'
        payload = typeof body === 'string' ? body : JSON.stringify(body)
      }
      return toApiResponse(await fetch(`${base}/api.php/${path}`, { method, headers: h, body: payload }))
    },
    fixture(name, content) {
      writeFileSync(join(fixtureDir, name), content)
      return `${base}/fixtures/${name}`
    },
    fixtureUrl(name) {
      return `${base}/fixtures/${name}`
    },
    staticFixture(name) {
      writeFileSync(join(fixtureDir, name), readFileSync(join(import.meta.dirname, 'fixtures', name)))
      return `${base}/fixtures/${name}`
    },
    setNow(ts) {
      writeFileSync(nowFile, String(ts))
    },
    runCron() {
      const r = spawnSync('php', [join(ROOT, 'bin/fetch.php')], { env, encoding: 'utf8' })
      return { status: r.status, stdout: r.stdout, stderr: r.stderr }
    },
    async stop() {
      proc.kill()
      await new Promise((r) => proc.once('exit', r))
      rmSync(dataDir, { recursive: true, force: true })
    },
  }
}

/** テスト用の RSS 2.0。items は新しいものから */
export function rss2(items: { guid: string; title: string; date?: string; body?: string; link?: string }[], title = 'Test Feed'): string {
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/">
<channel><title>${esc(title)}</title><link>https://example.com/</link>
${items
  .map(
    (i) => `<item><title>${esc(i.title)}</title><link>${esc(i.link ?? `https://example.com/${i.guid}`)}</link>
<guid isPermaLink="false">${esc(i.guid)}</guid>${i.date ? `<pubDate>${i.date}</pubDate>` : ''}
<description>${esc(i.body ?? `<p>${i.title}</p>`)}</description></item>`,
  )
  .join('\n')}
</channel></rss>`
}
