import { describe, expect, it } from 'vitest'
import type { Feed, Tree } from './api'
import { adjacentUnreadFeed, groupFeeds, hashOf, routeFromHash } from './views'

const feed = (id: number, category_id: number | null, unread: number): Feed => ({
  id,
  category_id,
  title: `f${id}`,
  url: `https://e.example/${id}`,
  site_url: '',
  last_fetched_at: null,
  last_error: null,
  error_count: 0,
  unread,
})

const tree: Tree = {
  categories: [
    { id: 1, title: 'A', position: 1 },
    { id: 2, title: 'B', position: 2 },
  ],
  feeds: [feed(10, 1, 3), feed(11, 1, 0), feed(20, 2, 0), feed(30, null, 5), feed(31, 99, 1)],
  unread: 9,
  clips: 0,
}

describe('経路', () => {
  it('ハッシュと行き来できる。知らないものはすべての記事', () => {
    for (const h of ['#/all', '#/clips', '#/uncat', '#/cat/3', '#/feed/12', '#/settings']) {
      expect(hashOf(routeFromHash(h))).toBe(h)
    }
    expect(routeFromHash('#/')).toEqual({ kind: 'view', view: 'all' })
    expect(routeFromHash('#/feed/abc')).toEqual({ kind: 'view', view: 'all' })
    expect(routeFromHash('')).toEqual({ kind: 'view', view: 'all' })
  })
})

describe('左の並び', () => {
  it('カテゴリごとにまとめ、未読を合計する。カテゴリのないフィードは最後の未分類へ', () => {
    const groups = groupFeeds(tree)
    expect(groups.map((g) => [g.title, g.unread, g.feeds.map((f) => f.id)])).toEqual([
      ['A', 3, [10, 11]],
      ['B', 0, [20]],
      ['未分類', 6, [30, 31]],
    ])
  })

  it('未読のある次・前のフィードへ。端では反対の端から続ける', () => {
    const groups = groupFeeds(tree)
    expect(adjacentUnreadFeed(groups, 'feed:10', 1)?.id).toBe(30)
    expect(adjacentUnreadFeed(groups, 'feed:30', 1)?.id).toBe(31)
    expect(adjacentUnreadFeed(groups, 'feed:31', 1)?.id).toBe(10)
    expect(adjacentUnreadFeed(groups, 'feed:10', -1)?.id).toBe(31)
    // フィードでない場所からも探せる
    expect(adjacentUnreadFeed(groups, 'all', 1)?.id).toBe(10)
    expect(adjacentUnreadFeed(groups, 'cat:2', 1)?.id).toBe(30)
    expect(adjacentUnreadFeed(groups, 'all', -1)?.id).toBe(31)
  })

  it('未読のあるフィードが今のものしかなければ null', () => {
    const only = groupFeeds({ ...tree, feeds: [feed(10, 1, 2), feed(11, 1, 0)] })
    expect(adjacentUnreadFeed(only, 'feed:10', 1)).toBeNull()
    expect(adjacentUnreadFeed(only, 'all', 1)?.id).toBe(10)
  })
})
