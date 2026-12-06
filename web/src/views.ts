// 左の並び(すべての記事、クリップ、カテゴリとフィード)と、一覧の範囲(view)の扱い
import type { Feed, Tree } from './api'

/** ハッシュの経路 */
export type Route = { kind: 'view'; view: string } | { kind: 'settings' }

export function routeFromHash(hash: string): Route {
  const h = hash.replace(/^#\/?/, '')
  if (h === 'settings') return { kind: 'settings' }
  if (h === 'clips' || h === 'uncat') return { kind: 'view', view: h }
  const m = /^(cat|feed)\/(\d+)$/.exec(h)
  if (m) return { kind: 'view', view: `${m[1]}:${m[2]}` }
  return { kind: 'view', view: 'all' }
}

export function hashOf(route: Route): string {
  if (route.kind === 'settings') return '#/settings'
  if (route.view === 'all') return '#/all'
  return `#/${route.view.replace(':', '/')}`
}

export interface SidebarGroup {
  /** カテゴリの ID。未分類は null */
  id: number | null
  view: string
  title: string
  unread: number
  feeds: Feed[]
}

/** カテゴリごとにフィードをまとめる。未分類は、フィードがあるときだけ最後に置く */
export function groupFeeds(tree: Tree): SidebarGroup[] {
  const groups: SidebarGroup[] = tree.categories.map((c) => ({ id: c.id, view: `cat:${c.id}`, title: c.title, unread: 0, feeds: [] }))
  const byId = new Map(groups.map((g) => [g.id, g]))
  const uncat: SidebarGroup = { id: null, view: 'uncat', title: '未分類', unread: 0, feeds: [] }
  for (const f of tree.feeds) {
    const g = (f.category_id !== null && byId.get(f.category_id)) || uncat
    g.feeds.push(f)
    g.unread += f.unread
  }
  if (uncat.feeds.length > 0) groups.push(uncat)
  return groups
}

/**
 * 未読のある次(dir=1)・前(dir=-1)のフィード。左の並びの順にたどり、端まで来たら反対の端から続ける。
 * 今の表示がフィードでなければ(すべての記事、カテゴリなど)、その位置から探す。見つからなければ null。
 */
export function adjacentUnreadFeed(groups: SidebarGroup[], currentView: string, dir: 1 | -1): Feed | null {
  // 並び:各グループの見出し(位置の目印)と、その中のフィード
  const order: { view: string; feed: Feed | null }[] = []
  for (const g of groups) {
    order.push({ view: g.view, feed: null })
    for (const f of g.feeds) order.push({ view: `feed:${f.id}`, feed: f })
  }
  if (order.length === 0) return null
  let start = order.findIndex((o) => o.view === currentView)
  if (start < 0) start = dir === 1 ? -1 : order.length
  for (let step = 1; step <= order.length; step++) {
    const i = (((start + dir * step) % order.length) + order.length) % order.length
    const f = order[i].feed
    if (f && f.unread > 0 && `feed:${f.id}` !== currentView) return f
  }
  return null
}

/** view の見出し */
export function viewTitle(tree: Tree | null, view: string): string {
  if (view === 'all') return 'すべての記事'
  if (view === 'clips') return 'クリップ'
  if (view === 'uncat') return '未分類'
  const [kind, idStr] = view.split(':')
  const id = Number(idStr)
  if (kind === 'cat') return tree?.categories.find((c) => c.id === id)?.title ?? 'カテゴリ'
  if (kind === 'feed') return tree?.feeds.find((f) => f.id === id)?.title ?? 'フィード'
  return ''
}

/** 一覧の日時。今日なら時刻だけ、今年なら月日と時刻、それより前は年から */
export function formatDate(iso: string, now = new Date()): string {
  const d = new Date(iso)
  const pad = (n: number) => String(n).padStart(2, '0')
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`
  if (d.toDateString() === now.toDateString()) return time
  if (d.getFullYear() === now.getFullYear()) return `${d.getMonth() + 1}/${d.getDate()} ${time}`
  return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`
}
