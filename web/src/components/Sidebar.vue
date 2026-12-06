<script setup lang="ts">
// 左:すべての記事、クリップ、カテゴリとフィード(R4)
import { ref } from 'vue'
import type { Tree } from '../api'
import type { SidebarGroup } from '../views'

const props = defineProps<{
  tree: Tree | null
  groups: SidebarGroup[]
  currentView: string | null
}>()
const emit = defineEmits<{ select: [view: string] }>()

// 折りたたんだカテゴリ。端末ごとに覚える
const COLLAPSED_KEY = 'rss.collapsed'
function loadCollapsed(): Set<string> {
  try {
    const v = JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? '[]')
    return new Set(Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [])
  } catch {
    return new Set()
  }
}
const collapsed = ref(loadCollapsed())
function toggle(view: string) {
  const next = new Set(collapsed.value)
  if (next.has(view)) next.delete(view)
  else next.add(view)
  collapsed.value = next
  localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...next]))
}

function isOpen(g: SidebarGroup): boolean {
  // 今見ているフィードが入っているカテゴリは、たたんでいても開いて見せる
  return !collapsed.value.has(g.view) || g.feeds.some((f) => props.currentView === `feed:${f.id}`)
}

function errorTitle(error: string | null, count: number): string {
  return error ? `取得に失敗しています(${count} 回続けて): ${error}` : ''
}
</script>

<template>
  <aside class="sidebar pane">
    <div class="app-title">
      <a class="up-link" href="../" title="restricted/ に戻る" aria-label="restricted/ に戻る">《</a>
      <a class="app-name" href="#/all">rss</a>
    </div>
    <nav>
      <a class="side-item" :class="{ current: currentView === 'all', 'has-unread': (tree?.unread ?? 0) > 0 }" @click.prevent="emit('select', 'all')" href="#/all">
        <span class="twisty"></span>
        <span class="label">すべての記事</span>
        <span class="count" v-if="tree?.unread">{{ tree.unread }}</span>
      </a>
      <a class="side-item" :class="{ current: currentView === 'clips' }" @click.prevent="emit('select', 'clips')" href="#/clips">
        <span class="twisty">★</span>
        <span class="label">クリップ</span>
        <span class="count" v-if="tree?.clips">{{ tree.clips }}</span>
      </a>
      <div class="section-gap"></div>
      <template v-for="g in groups" :key="g.view">
        <a
          class="side-item"
          :class="{ current: currentView === g.view, 'has-unread': g.unread > 0 }"
          :href="g.id === null ? '#/uncat' : `#/cat/${g.id}`"
          @click.prevent="emit('select', g.view)"
        >
          <span class="twisty toggle" role="button" :aria-label="isOpen(g) ? 'たたむ' : '開く'" @click.stop.prevent="toggle(g.view)">
            {{ isOpen(g) ? '▼' : '▶' }}
          </span>
          <span class="label">{{ g.title }}</span>
          <span class="count" v-if="g.unread">{{ g.unread }}</span>
        </a>
        <template v-if="isOpen(g)">
          <a
            v-for="f in g.feeds"
            :key="f.id"
            class="side-item feed"
            :class="{ current: currentView === `feed:${f.id}`, 'has-unread': f.unread > 0 }"
            :href="`#/feed/${f.id}`"
            :title="errorTitle(f.last_error, f.error_count) || f.title"
            @click.prevent="emit('select', `feed:${f.id}`)"
          >
            <span class="label">{{ f.title }}</span>
            <span class="error-mark" v-if="f.last_error">⚠</span>
            <span class="count" v-if="f.unread">{{ f.unread }}</span>
          </a>
        </template>
      </template>
      <p class="empty" v-if="tree && tree.feeds.length === 0">
        フィードがまだありません。<a href="#/settings">設定</a>から登録してください。
      </p>
    </nav>
    <footer>
      <a class="side-item" href="#/settings"><span class="twisty">⚙</span><span class="label">設定</span></a>
    </footer>
  </aside>
</template>
