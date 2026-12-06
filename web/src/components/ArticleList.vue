<script setup lang="ts">
// 中央:記事の一覧(R4)
import { nextTick, ref, watch } from 'vue'
import type { ArticleSummary } from '../api'
import { formatDate } from '../views'

const props = defineProps<{
  title: string
  items: ArticleSummary[]
  selectedId: number | null
  loading: boolean
  hasMore: boolean
  unreadOnly: boolean
  sortOrder: 'newest' | 'oldest'
  isClips: boolean
  error: string
}>()
const emit = defineEmits<{
  select: [index: number]
  more: []
  reload: []
  markAllRead: []
  clearRead: []
  setUnreadOnly: [value: boolean]
  setSortOrder: [value: 'newest' | 'oldest']
  back: []
}>()

const body = ref<HTMLElement | null>(null)

// 選んだ記事が見えるように一覧をスクロールする(キーで進んだとき)
watch(
  () => props.selectedId,
  async (id) => {
    if (id === null) return
    await nextTick()
    body.value?.querySelector<HTMLElement>(`[data-id="${id}"]`)?.scrollIntoView({ block: 'nearest' })
  },
)

function onScroll() {
  const el = body.value
  if (!el || !props.hasMore || props.loading) return
  if (el.scrollTop + el.clientHeight > el.scrollHeight - 300) emit('more')
}

defineExpose({
  scrollTop() {
    if (body.value) body.value.scrollTop = 0
  },
})
</script>

<template>
  <section class="list-pane pane">
    <div class="list-head">
      <div class="list-title">
        <button class="back" type="button" @click="emit('back')">←</button>
        <h2 :title="title">{{ title }}</h2>
        <button type="button" title="読み直す" @click="emit('reload')">↻</button>
      </div>
      <div class="list-controls">
        <select
          v-if="!isClips"
          :value="unreadOnly ? 'unread' : 'all'"
          aria-label="表示する記事"
          @change="emit('setUnreadOnly', ($event.target as HTMLSelectElement).value === 'unread')"
        >
          <option value="unread">未読だけ</option>
          <option value="all">すべて</option>
        </select>
        <select
          :value="sortOrder"
          aria-label="並び順"
          @change="emit('setSortOrder', ($event.target as HTMLSelectElement).value as 'newest' | 'oldest')"
        >
          <option value="newest">新しい順</option>
          <option value="oldest">古い順</option>
        </select>
        <span class="spacer"></span>
        <button type="button" title="既読の記事を一覧から外す(今選んでいる記事は残す)" @click="emit('clearRead')">クリア</button>
        <button type="button" v-if="!isClips" title="表示中の一覧をすべて既読にする" @click="emit('markAllRead')">すべて既読</button>
      </div>
    </div>
    <div class="list-body" ref="body" @scroll.passive="onScroll">
      <div
        v-for="(a, i) in items"
        :key="a.id"
        :data-id="a.id"
        class="list-item"
        :class="{ selected: a.id === selectedId, unread: !a.is_read, read: a.is_read }"
        @click="emit('select', i)"
      >
        <span class="clip">{{ a.clipped ? '★' : '' }}</span>
        <span class="title">{{ a.title || '(タイトルなし)' }}</span>
        <span class="meta">{{ a.feed_title }}</span>
        <span class="date">{{ formatDate(a.published_at) }}</span>
      </div>
      <div class="list-end" v-if="error">{{ error }}</div>
      <div class="list-end" v-else-if="loading">読み込み中…</div>
      <div class="list-end" v-else-if="hasMore"><button type="button" @click="emit('more')">続きを読む</button></div>
      <div class="list-end" v-else-if="items.length === 0">
        {{ isClips ? 'クリップした記事はありません' : unreadOnly ? '未読の記事はありません' : '記事はありません' }}
      </div>
    </div>
  </section>
</template>
