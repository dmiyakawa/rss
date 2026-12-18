<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { api, ApiError, onAuthLost, type Article, type ArticleSummary, type Settings, type Tree } from './api'
import ArticleList from './components/ArticleList.vue'
import ArticleView from './components/ArticleView.vue'
import KeyHelp from './components/KeyHelp.vue'
import SettingsView from './components/SettingsView.vue'
import Sidebar from './components/Sidebar.vue'
import { clampListWidth, LIST_WIDTH_BASE, loadListWidth, saveListWidth } from './layout'
import { buildLookup, isTypingTarget, keyName, type Action } from './keys'
import { adjacentUnreadFeed, groupFeeds, hashOf, routeFromHash, viewTitle, type Route } from './views'

const tree = ref<Tree | null>(null)
const settings = ref<Settings | null>(null)
const route = ref<Route>(routeFromHash(location.hash))
const groups = computed(() => (tree.value ? groupFeeds(tree.value) : []))
const currentView = computed(() => (route.value.kind === 'view' ? route.value.view : null))

// ---- 知らせ ----
const toast = ref('')
let toastTimer: ReturnType<typeof setTimeout> | undefined
function showToast(text: string) {
  toast.value = text
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => (toast.value = ''), 3000)
}
function errorText(e: unknown): string {
  return e instanceof ApiError ? e.message : String(e)
}
const authLost = ref(false)
onAuthLost(() => (authLost.value = true))

// ---- 左 ----
async function loadTree() {
  try {
    tree.value = await api.tree()
  } catch (e) {
    showToast(errorText(e))
  }
}

// ---- 一覧 ----
// 一覧の中身は数百件になるので、要素ごとの反応は持たせない。
// 要素を書き換えたら touch() で配列を作り直し、一覧の部品に変わったことを知らせる
const items = shallowRef<ArticleSummary[]>([])
function touch() {
  items.value = items.value.slice()
}
const next = ref<string | null>(null)
const maxId = ref(0)
const listLoading = ref(false)
const listError = ref('')
const selectedIndex = ref(-1)
let listToken = 0
const listRef = ref<InstanceType<typeof ArticleList> | null>(null)

const selected = computed(() => items.value[selectedIndex.value] ?? null)
const unreadOnly = computed(() => settings.value?.unread_only ?? true)

async function loadList() {
  const view = currentView.value
  if (view === null || settings.value === null) return
  const token = ++listToken
  listLoading.value = true
  listError.value = ''
  items.value = []
  next.value = null
  selectedIndex.value = -1
  article.value = null
  articleError.value = ''
  listRef.value?.scrollTop()
  try {
    const page = await api.articles(view, unreadOnly.value, null)
    if (token !== listToken) return
    items.value = page.items
    next.value = page.next
    maxId.value = page.max_id
  } catch (e) {
    if (token === listToken) listError.value = errorText(e)
  } finally {
    if (token === listToken) listLoading.value = false
  }
}

async function loadMore(): Promise<void> {
  const view = currentView.value
  if (view === null || next.value === null || listLoading.value) return
  const token = listToken
  listLoading.value = true
  try {
    const page = await api.articles(view, unreadOnly.value, next.value)
    if (token !== listToken) return
    // 読み込みの間に届いた記事と重ならないよう、ID で重複を除く
    const have = new Set(items.value.map((a) => a.id))
    items.value = [...items.value, ...page.items.filter((a) => !have.has(a.id))]
    next.value = page.next
  } catch (e) {
    if (token === listToken) listError.value = errorText(e)
  } finally {
    if (token === listToken) listLoading.value = false
  }
}

// ---- 本文 ----
const article = ref<Article | null>(null)
const articleLoading = ref(false)
const articleError = ref('')
const articleRef = ref<InstanceType<typeof ArticleView> | null>(null)
const cache = new Map<number, Promise<Article>>()
const CACHE_MAX = 60

function fetchArticle(id: number): Promise<Article> {
  let p = cache.get(id)
  if (!p) {
    p = api.article(id)
    p.catch(() => cache.delete(id))
    cache.set(id, p)
    // 古いものから捨てる(Map は入れた順)
    while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value as number)
  }
  return p
}

/** 本文の表示。既読とクリップは一覧の状態を正とする(操作するとそちらが変わるため) */
const shownArticle = computed<Article | null>(() => {
  const a = article.value
  // selected を通すと、同じ要素のまま中身が変わったときに計算し直されないので、配列から直接読む
  const s = items.value[selectedIndex.value]
  if (!a || !s || a.id !== s.id) return null
  return { ...a, is_read: s.is_read, clipped: s.clipped }
})

async function select(index: number, fromClick = false) {
  const a = items.value[index]
  if (!a) return
  selectedIndex.value = index
  if (fromClick) pane.value = 'article'
  articleError.value = ''
  if (settings.value?.mark_read_on_open && !a.is_read) setRead(a, true)
  const id = a.id
  const cached = cache.has(id)
  if (!cached) articleLoading.value = true
  try {
    const full = await fetchArticle(id)
    if (selected.value?.id === id) article.value = full
  } catch (e) {
    if (selected.value?.id === id) {
      article.value = null
      articleError.value = errorText(e)
    }
  } finally {
    if (selected.value?.id === id) articleLoading.value = false
  }
  // 前後の記事を先に取っておく
  for (const j of [index + 1, index - 1]) {
    const b = items.value[j]
    if (b) fetchArticle(b.id).catch(() => {})
  }
  if (index >= items.value.length - 5) loadMore()
}

async function goNext() {
  if (items.value.length === 0) return
  if (selectedIndex.value < items.value.length - 1) {
    await select(selectedIndex.value + 1)
    return
  }
  if (next.value !== null) {
    await loadMore()
    if (selectedIndex.value < items.value.length - 1) await select(selectedIndex.value + 1)
    return
  }
  showToast('最後の記事です')
}

async function goPrev() {
  if (selectedIndex.value > 0) await select(selectedIndex.value - 1)
  else if (items.value.length > 0) showToast('最初の記事です')
}

/** 未読数を、記事 1 件の既読・未読の変化に合わせて増減する */
function adjustUnread(a: ArticleSummary, delta: number) {
  const t = tree.value
  if (!t) return
  t.unread = Math.max(0, t.unread + delta)
  const f = t.feeds.find((x) => x.id === a.feed_id)
  if (f) f.unread = Math.max(0, f.unread + delta)
}

// 同じ記事への保存は、送った順に1つずつ送る。続けて押したとき(u を2回など)に、
// サーバに届く順が入れ替わって、最後に押した状態と違う状態が残るのを防ぐ
const patchChains = new Map<number, Promise<unknown>>()
function patchInOrder(id: number, patch: { read?: boolean; clipped?: boolean }) {
  const prev = patchChains.get(id) ?? Promise.resolve()
  const p = prev.catch(() => {}).then(() => api.patchArticle(id, patch))
  patchChains.set(id, p)
  p.finally(() => {
    if (patchChains.get(id) === p) patchChains.delete(id)
  }).catch(() => {})
  return p
}

async function setRead(a: ArticleSummary, read: boolean) {
  if (a.is_read === read) return
  a.is_read = read
  adjustUnread(a, read ? -1 : 1)
  touch()
  try {
    await patchInOrder(a.id, { read })
  } catch (e) {
    a.is_read = !read
    adjustUnread(a, read ? 1 : -1)
    touch()
    showToast(`既読の状態を保存できませんでした: ${errorText(e)}`)
  }
}

async function setClipped(a: ArticleSummary, clipped: boolean) {
  a.clipped = clipped
  if (tree.value) tree.value.clips += clipped ? 1 : -1
  touch()
  try {
    await patchInOrder(a.id, { clipped })
    showToast(clipped ? 'クリップしました' : 'クリップを外しました')
  } catch (e) {
    a.clipped = !clipped
    if (tree.value) tree.value.clips += clipped ? -1 : 1
    touch()
    showToast(`クリップを保存できませんでした: ${errorText(e)}`)
  }
}

function openOriginal() {
  const a = selected.value
  if (!a?.url) return
  window.open(a.url, '_blank', 'noopener,noreferrer')
}

async function markAllRead() {
  const view = currentView.value
  if (view === null || view === 'clips') return
  const unread = items.value.filter((a) => !a.is_read).length
  const label = viewTitle(tree.value, view)
  if (!confirm(`「${label}」の記事をすべて既読にしますか?${next.value ? '' : `(この一覧の未読 ${unread} 件)`}`)) return
  try {
    const r = await api.markRead(view, maxId.value)
    for (const a of items.value) if (a.id <= maxId.value) a.is_read = true
    touch()
    showToast(`${r.marked} 件を既読にしました`)
    await loadTree()
  } catch (e) {
    showToast(errorText(e))
  }
}

/**
 * 一覧のクリア。既読の記事を一覧から外す(DB からは消さない)。
 * 今選んでいる記事は、既読でも残す
 */
function clearRead() {
  const keepId = selected.value?.id ?? null
  const before = items.value.length
  const kept = items.value.filter((a) => !a.is_read || a.id === keepId)
  if (kept.length === before) {
    showToast('外す既読の記事はありません')
    return
  }
  items.value = kept
  selectedIndex.value = keepId === null ? -1 : kept.findIndex((a) => a.id === keepId)
  showToast(`既読の記事 ${before - kept.length} 件を一覧から外しました`)
  // 外した分だけ一覧が短くなったので、続きがあれば読んでおく
  if (kept.length < 20) loadMore()
}

/** 並び順はサーバが一覧を作るときに使うので、保存してから読み直す */
async function setSortOrder(value: 'newest' | 'oldest') {
  if (!settings.value || settings.value.sort_order === value) return
  const prev = settings.value
  settings.value = { ...prev, sort_order: value }
  try {
    settings.value = await api.saveSettings({ sort_order: value })
  } catch (e) {
    settings.value = prev
    showToast(errorText(e))
    return
  }
  loadList()
}

async function setUnreadOnly(value: boolean) {
  if (!settings.value) return
  settings.value = { ...settings.value, unread_only: value }
  loadList()
  try {
    await api.saveSettings({ unread_only: value })
  } catch (e) {
    showToast(errorText(e))
  }
}

async function reload() {
  await Promise.all([loadTree(), loadList()])
}

// ---- 経路 ----
// 狭い画面で出す 1 つ(左・一覧・本文)
const pane = ref<'side' | 'list' | 'article'>('list')

function navigate(r: Route) {
  const h = hashOf(r)
  if (location.hash === h) {
    // 同じものを選び直したときは読み直す
    if (r.kind === 'view') {
      pane.value = 'list'
      reload()
    }
    return
  }
  location.hash = h
}

function onHashChange() {
  route.value = routeFromHash(location.hash)
  if (route.value.kind === 'view') {
    pane.value = 'list'
    loadList()
  }
}

function selectView(view: string) {
  navigate({ kind: 'view', view })
}

function moveFeed(dir: 1 | -1) {
  // 続けて押したとき、前の移動の hashchange がまだ届いていないことがあるので、今の URL から決める
  const r = routeFromHash(location.hash)
  if (r.kind !== 'view') return
  const view = r.view
  const f = adjacentUnreadFeed(groups.value, view, dir)
  if (f) selectView(`feed:${f.id}`)
  else showToast('未読のあるフィードはほかにありません')
}

// ---- 一覧と本文の仕切り ----
const appRef = ref<HTMLElement | null>(null)
const listWidth = ref(loadListWidth())
let dragFrom: { x: number; width: number } | null = null

function onSplitterDown(e: PointerEvent) {
  if (e.button !== 0) return
  const list = appRef.value?.querySelector<HTMLElement>('.list-pane')
  dragFrom = { x: e.clientX, width: list?.getBoundingClientRect().width ?? listWidth.value }
  ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
  e.preventDefault()
}

function onSplitterMove(e: PointerEvent) {
  if (!dragFrom) return
  listWidth.value = clampListWidth(dragFrom.width + e.clientX - dragFrom.x, appRef.value?.clientWidth)
}

function onSplitterUp() {
  if (!dragFrom) return
  dragFrom = null
  saveListWidth(listWidth.value)
}

function resetListWidth() {
  listWidth.value = LIST_WIDTH_BASE
  saveListWidth(listWidth.value)
}

// ---- キー操作(R5) ----
const showHelp = ref(false)
const lookup = computed(() => (settings.value ? buildLookup(settings.value.keymap) : new Map<string, Action>()))

const handlers: Record<Action, () => void> = {
  next: () => void goNext(),
  prev: () => void goPrev(),
  toggle_clip: () => {
    if (selected.value) setClipped(selected.value, !selected.value.clipped)
  },
  toggle_read: () => {
    if (selected.value) setRead(selected.value, !selected.value.is_read)
  },
  open_original: openOriginal,
  scroll_down: () => {
    if (selectedIndex.value < 0 || !articleRef.value?.page(1)) void goNext()
  },
  scroll_up: () => {
    articleRef.value?.page(-1)
  },
  mark_all_read: () => void markAllRead(),
  next_feed: () => moveFeed(1),
  prev_feed: () => moveFeed(-1),
  reload: () => void reload(),
  clear_read: clearRead,
  help: () => (showHelp.value = !showHelp.value),
}

function onKeyDown(e: KeyboardEvent) {
  if (showHelp.value && e.key === 'Escape') {
    showHelp.value = false
    return
  }
  if (route.value.kind !== 'view' || isTypingTarget(e.target)) return
  const name = keyName(e)
  if (name === null) return
  const action = lookup.value.get(name)
  if (!action) return
  if (showHelp.value && action !== 'help') showHelp.value = false
  e.preventDefault()
  handlers[action]()
}

// ---- 始まりと定期的な更新 ----
const unreadTitle = computed(() => (tree.value && tree.value.unread > 0 ? `(${tree.value.unread}) rss` : 'rss'))
watch(unreadTitle, (t) => (document.title = t), { immediate: true })

// cron が取ってきた記事の数を、画面を開いたままでも見られるよう、左の未読数だけ時々読み直す
let treeTimer: ReturnType<typeof setInterval> | undefined
function onVisibility() {
  if (document.visibilityState === 'visible') loadTree()
}

onMounted(async () => {
  window.addEventListener('hashchange', onHashChange)
  window.addEventListener('keydown', onKeyDown)
  document.addEventListener('visibilitychange', onVisibility)
  treeTimer = setInterval(() => {
    if (document.visibilityState === 'visible') loadTree()
  }, 5 * 60 * 1000)
  try {
    const [t, s] = await Promise.all([api.tree(), api.settings()])
    tree.value = t
    settings.value = s
  } catch (e) {
    listError.value = errorText(e)
    return
  }
  if (location.hash === '' || location.hash === '#/' || location.hash === '#') history.replaceState(null, '', '#/all')
  loadList()
})

onBeforeUnmount(() => {
  window.removeEventListener('hashchange', onHashChange)
  window.removeEventListener('keydown', onKeyDown)
  document.removeEventListener('visibilitychange', onVisibility)
  clearInterval(treeTimer)
})

function relogin() {
  location.reload()
}

function goBack() {
  history.back()
}

function onSettingsChanged(s: Settings) {
  const reorder = settings.value?.sort_order !== s.sort_order
  settings.value = s
  // 並び順は一覧に効くので、次に一覧を出すときのために読み直しておく
  if (reorder) cache.clear()
}
</script>

<template>
  <div
    ref="appRef"
    class="app"
    :class="{ 'settings-mode': route.kind === 'settings' }"
    :data-pane="pane"
    :style="{ '--list-w': `${listWidth}px` }"
  >
    <div class="banner" v-if="authLost">
      ログインの期限が切れています。<button type="button" @click="relogin">ログインし直す</button>
    </div>
    <Sidebar :tree="tree" :groups="groups" :current-view="currentView" @select="selectView" />
    <template v-if="route.kind === 'view'">
      <ArticleList
        ref="listRef"
        :title="viewTitle(tree, route.view)"
        :items="items"
        :selected-id="selected?.id ?? null"
        :loading="listLoading"
        :has-more="next !== null"
        :unread-only="unreadOnly"
        :sort-order="settings?.sort_order ?? 'newest'"
        :is-clips="route.view === 'clips'"
        :error="listError"
        @select="(i) => select(i, true)"
        @more="loadMore"
        @reload="reload"
        @mark-all-read="markAllRead"
        @clear-read="clearRead"
        @set-unread-only="setUnreadOnly"
        @set-sort-order="setSortOrder"
        @back="pane = 'side'"
      />
      <div
        class="splitter"
        role="separator"
        aria-orientation="vertical"
        title="ドラッグで幅を変える(ダブルクリックで元に戻す)"
        @pointerdown="onSplitterDown"
        @pointermove="onSplitterMove"
        @pointerup="onSplitterUp"
        @pointercancel="onSplitterUp"
        @dblclick="resetListWidth"
      />
      <ArticleView
        ref="articleRef"
        :article="shownArticle"
        :loading="articleLoading"
        :error="articleError"
        :has-selection="selected !== null"
        @toggle-clip="selected && setClipped(selected, !selected.clipped)"
        @toggle-read="selected && setRead(selected, !selected.is_read)"
        @back="pane = 'list'"
      />
    </template>
    <SettingsView
      v-else-if="settings"
      :tree="tree"
      :settings="settings"
      @tree-changed="loadTree"
      @settings-changed="onSettingsChanged"
      @back="goBack"
    />
    <KeyHelp v-if="showHelp && settings" :keymap="settings.keymap" @close="showHelp = false" />
    <div class="toast" v-if="toast" role="status">{{ toast }}</div>
  </div>
</template>
