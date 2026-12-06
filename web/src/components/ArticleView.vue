<script setup lang="ts">
// 右:選んだ記事の本文(R4)。本文はサーバで無害化した HTML(N3)
import { nextTick, ref, watch } from 'vue'
import type { Article } from '../api'

const props = defineProps<{
  article: Article | null
  loading: boolean
  error: string
  hasSelection: boolean
}>()
const emit = defineEmits<{ toggleClip: []; toggleRead: []; back: [] }>()

const pane = ref<HTMLElement | null>(null)

// 記事が替わったら先頭から見せる
watch(
  () => props.article?.id,
  async () => {
    await nextTick()
    if (pane.value) pane.value.scrollTop = 0
  },
)

function formatFull(iso: string): string {
  return new Date(iso).toLocaleString('ja-JP', { dateStyle: 'medium', timeStyle: 'short' })
}

defineExpose({
  /**
   * 本文を 1 画面分スクロールする。すでに端にいてスクロールできなければ false
   * (下向きなら、呼んだ側が次の記事へ進む)
   */
  page(dir: 1 | -1): boolean {
    const el = pane.value
    if (!el) return false
    const max = el.scrollHeight - el.clientHeight
    if (dir === 1 && el.scrollTop >= max - 2) return false
    if (dir === -1 && el.scrollTop <= 0) return false
    el.scrollBy({ top: dir * el.clientHeight * 0.85 })
    return true
  },
})
</script>

<template>
  <section class="article-pane pane" ref="pane">
    <div class="article" v-if="article">
      <button class="back" type="button" @click="emit('back')">← 一覧</button>
      <h1>
        <a v-if="article.url" :href="article.url" target="_blank" rel="noopener noreferrer">{{ article.title || '(タイトルなし)' }}</a>
        <template v-else>{{ article.title || '(タイトルなし)' }}</template>
      </h1>
      <div class="byline">
        <span>{{ article.feed_title }}</span>
        <span v-if="article.author">{{ article.author }}</span>
        <span>{{ formatFull(article.published_at) }}</span>
        <span class="actions">
          <button type="button" :class="{ on: article.clipped }" @click="emit('toggleClip')" :title="article.clipped ? 'クリップを外す' : 'クリップする(古い記事の削除の対象から外す)'">
            {{ article.clipped ? '★ クリップ済み' : '☆ クリップ' }}
          </button>
          <button type="button" @click="emit('toggleRead')">{{ article.is_read ? '未読に戻す' : '既読にする' }}</button>
        </span>
      </div>
      <div class="content" v-html="article.content"></div>
    </div>
    <div class="empty" v-else-if="error">{{ error }}</div>
    <div class="empty" v-else-if="loading">読み込み中…</div>
    <div class="empty" v-else-if="!hasSelection">
      記事を選んでください。<kbd>n</kbd> と <kbd>p</kbd> で移れます。<kbd>?</kbd> でキーの一覧を出します。
    </div>
  </section>
</template>
