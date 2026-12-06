// サーバ API の呼び出し。パスは index.html からの相対(api.php/...)で、置き場所に依存しない。
import type { Keymap } from './keys'

export interface Category {
  id: number
  title: string
  position: number
}

export interface Feed {
  id: number
  category_id: number | null
  title: string
  url: string
  site_url: string
  last_fetched_at: string | null
  last_error: string | null
  error_count: number
  unread: number
}

export interface Tree {
  categories: Category[]
  feeds: Feed[]
  unread: number
  clips: number
}

export interface ArticleSummary {
  id: number
  feed_id: number | null
  feed_title: string
  title: string
  url: string
  author: string
  published_at: string
  is_read: boolean
  clipped: boolean
}

export interface Article extends ArticleSummary {
  content: string
}

export interface ArticlePage {
  items: ArticleSummary[]
  next: string | null
  max_id: number
}

export interface Settings {
  fetch_interval_minutes: number
  keep_read_days: number
  keep_unread_days: number
  mark_read_on_open: boolean
  sort_order: 'newest' | 'oldest'
  unread_only: boolean
  keymap: Keymap
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message)
  }
}

// ログインの期限切れ。mod_auth_openidc は、fetch のリクエストにはログイン画面へ転送せずに 401 を返す
const authListeners = new Set<() => void>()
export function onAuthLost(fn: () => void): void {
  authListeners.add(fn)
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = { 'X-Requested-With': 'rss' }
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  let res: Response
  try {
    res = await fetch(`api.php/${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: 'same-origin',
    })
  } catch {
    throw new ApiError(0, 'network', 'サーバに接続できません')
  }
  if (res.status === 401) {
    for (const fn of authListeners) fn()
    throw new ApiError(401, 'unauthenticated', 'ログインの期限が切れています')
  }
  if (res.status === 204) return undefined as T
  const text = await res.text()
  let data: unknown = null
  try {
    data = text === '' ? null : JSON.parse(text)
  } catch {
    throw new ApiError(res.status, 'bad_response', `サーバの応答が読めません (HTTP ${res.status})`)
  }
  if (!res.ok) {
    const err = (data as { error?: { code?: string; message?: string } } | null)?.error
    throw new ApiError(res.status, err?.code ?? 'error', err?.message ?? `HTTP ${res.status}`)
  }
  return data as T
}

export const api = {
  tree: () => call<Tree>('GET', 'tree'),
  articles: (view: string, unread: boolean, before: string | null, limit = 100) => {
    const q = new URLSearchParams({ view, unread: unread ? '1' : '0', limit: String(limit) })
    if (before) q.set('before', before)
    return call<ArticlePage>('GET', `articles?${q}`)
  },
  article: (id: number) => call<Article>('GET', `articles/${id}`),
  patchArticle: (id: number, patch: { read?: boolean; clipped?: boolean }) =>
    call<{ id: number; is_read: boolean; clipped: boolean }>('PATCH', `articles/${id}`, patch),
  markRead: (view: string, maxId: number) => call<{ marked: number }>('POST', 'articles/mark-read', { view, max_id: maxId }),
  subscribe: (url: string, categoryId: number | null) =>
    call<Feed & { added: number }>('POST', 'feeds', { url, category_id: categoryId }),
  updateFeed: (id: number, patch: { title?: string; url?: string; category_id?: number | null }) =>
    call<Feed>('PATCH', `feeds/${id}`, patch),
  deleteFeed: (id: number) => call<void>('DELETE', `feeds/${id}`),
  fetchFeed: (id: number) => call<Feed & { added: number }>('POST', `feeds/${id}/fetch`),
  createCategory: (title: string) => call<Category>('POST', 'categories', { title }),
  renameCategory: (id: number, title: string) => call<Category>('PATCH', `categories/${id}`, { title }),
  deleteCategory: (id: number) => call<void>('DELETE', `categories/${id}`),
  orderCategories: (ids: number[]) => call<void>('POST', 'categories/order', { ids }),
  settings: () => call<Settings>('GET', 'settings'),
  saveSettings: (patch: Partial<Settings>) => call<Settings>('PUT', 'settings', patch),
  importOpml: (opml: string) => call<{ added: number; skipped: number }>('POST', 'opml', { opml }),
}
