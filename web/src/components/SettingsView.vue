<script setup lang="ts">
// 設定画面(R1, R2, R9, R10)
import { computed, onBeforeUnmount, ref } from 'vue'
import { api, ApiError, type Feed, type Settings, type Tree } from '../api'
import { ACTIONS, conflicts, displayKey, keyName, type Action } from '../keys'
import { groupFeeds } from '../views'

const props = defineProps<{ tree: Tree | null; settings: Settings }>()
const emit = defineEmits<{ treeChanged: []; settingsChanged: [settings: Settings]; back: [] }>()

const message = ref('')
const error = ref('')
let messageTimer: ReturnType<typeof setTimeout> | undefined
function notify(text: string) {
  error.value = ''
  message.value = text
  clearTimeout(messageTimer)
  messageTimer = setTimeout(() => (message.value = ''), 4000)
}
function fail(e: unknown) {
  message.value = ''
  error.value = e instanceof ApiError ? e.message : String(e)
}

const groups = computed(() => (props.tree ? groupFeeds(props.tree) : []))
const categories = computed(() => props.tree?.categories ?? [])

// ---- フィードの追加 ----
const newUrl = ref('')
const newCategory = ref<number | null>(null)
const adding = ref(false)
async function addFeed() {
  if (newUrl.value.trim() === '') return
  adding.value = true
  try {
    const f = await api.subscribe(newUrl.value.trim(), newCategory.value)
    newUrl.value = ''
    notify(`「${f.title}」を登録しました(記事 ${f.added} 件)`)
    emit('treeChanged')
  } catch (e) {
    fail(e)
  } finally {
    adding.value = false
  }
}

// ---- フィードの編集 ----
async function updateFeed(f: Feed, patch: { title?: string; url?: string; category_id?: number | null }) {
  try {
    await api.updateFeed(f.id, patch)
    notify('保存しました')
    emit('treeChanged')
  } catch (e) {
    fail(e)
    emit('treeChanged') // 入力欄を元に戻す
  }
}
function onTitleChange(f: Feed, ev: Event) {
  const v = (ev.target as HTMLInputElement).value.trim()
  if (v !== '' && v !== f.title) updateFeed(f, { title: v })
}
function onUrlChange(f: Feed, ev: Event) {
  const v = (ev.target as HTMLInputElement).value.trim()
  if (v !== '' && v !== f.url) updateFeed(f, { url: v })
}
function onCategoryChange(f: Feed, ev: Event) {
  const v = (ev.target as HTMLSelectElement).value
  updateFeed(f, { category_id: v === '' ? null : Number(v) })
}
const fetching = ref<Set<number>>(new Set())
async function fetchNow(f: Feed) {
  fetching.value = new Set([...fetching.value, f.id])
  try {
    const r = await api.fetchFeed(f.id)
    if (r.last_error) fail(new Error(`「${r.title}」の取得に失敗しました: ${r.last_error}`))
    else notify(`「${r.title}」を取得しました(新着 ${r.added} 件)`)
    emit('treeChanged')
  } catch (e) {
    fail(e)
  } finally {
    const next = new Set(fetching.value)
    next.delete(f.id)
    fetching.value = next
  }
}
async function deleteFeed(f: Feed) {
  if (!confirm(`「${f.title}」を削除しますか?\nクリップした記事は残ります。それ以外の記事は消えます。`)) return
  try {
    await api.deleteFeed(f.id)
    notify(`「${f.title}」を削除しました`)
    emit('treeChanged')
  } catch (e) {
    fail(e)
  }
}

function formatWhen(iso: string | null): string {
  if (!iso) return 'まだ取得していません'
  return new Date(iso).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

// ---- カテゴリ ----
const newCategoryTitle = ref('')
async function addCategory() {
  const t = newCategoryTitle.value.trim()
  if (t === '') return
  try {
    await api.createCategory(t)
    newCategoryTitle.value = ''
    notify(`カテゴリ「${t}」を作りました`)
    emit('treeChanged')
  } catch (e) {
    fail(e)
  }
}
async function renameCategory(id: number, ev: Event) {
  const v = (ev.target as HTMLInputElement).value.trim()
  if (v === '' || v === categories.value.find((c) => c.id === id)?.title) return
  try {
    await api.renameCategory(id, v)
    notify('保存しました')
  } catch (e) {
    fail(e)
  }
  emit('treeChanged')
}
async function moveCategory(index: number, dir: -1 | 1) {
  const ids = categories.value.map((c) => c.id)
  const j = index + dir
  if (j < 0 || j >= ids.length) return
  ;[ids[index], ids[j]] = [ids[j], ids[index]]
  try {
    await api.orderCategories(ids)
    emit('treeChanged')
  } catch (e) {
    fail(e)
  }
}
async function deleteCategory(id: number, title: string) {
  if (!confirm(`カテゴリ「${title}」を削除しますか?\n中のフィードは「未分類」に移ります。`)) return
  try {
    await api.deleteCategory(id)
    notify(`カテゴリ「${title}」を削除しました`)
    emit('treeChanged')
  } catch (e) {
    fail(e)
  }
}

// ---- 動作 ----
async function save(patch: Partial<Settings>) {
  try {
    emit('settingsChanged', await api.saveSettings(patch))
    notify('保存しました')
  } catch (e) {
    fail(e)
  }
}
function saveNumber(key: 'fetch_interval_minutes' | 'keep_read_days' | 'keep_unread_days', ev: Event) {
  const input = ev.target as HTMLInputElement
  const v = Number(input.value)
  if (!Number.isInteger(v) || input.value === '') {
    input.value = String(props.settings[key])
    return
  }
  save({ [key]: v })
}

// ---- キー ----
const capturing = ref<Action | null>(null)
const keyConflicts = computed(() => conflicts(props.settings.keymap))
function saveKeys(action: Action, keys: string[]) {
  save({ keymap: { ...props.settings.keymap, [action]: keys } })
}
function removeKey(action: Action, key: string) {
  saveKeys(action, props.settings.keymap[action].filter((k) => k !== key))
}
function startCapture(action: Action) {
  capturing.value = action
}
function onCaptureKey(e: KeyboardEvent) {
  if (capturing.value === null) return
  e.preventDefault()
  e.stopPropagation()
  if (e.key === 'Escape') {
    capturing.value = null
    return
  }
  const name = keyName(e)
  if (name === null) return // 修飾キーだけ、など。次のキーを待つ
  const action = capturing.value
  capturing.value = null
  if (!props.settings.keymap[action].includes(name)) saveKeys(action, [...props.settings.keymap[action], name])
}
window.addEventListener('keydown', onCaptureKey, true)
onBeforeUnmount(() => window.removeEventListener('keydown', onCaptureKey, true))
async function resetKeys() {
  if (!confirm('キーの割り当てをすべて既定に戻しますか?')) return
  // keymap を空にして保存すると、サーバが既定の値で埋める
  try {
    emit('settingsChanged', await api.saveSettings({ keymap: {} as Settings['keymap'] }))
    notify('既定に戻しました')
  } catch (e) {
    fail(e)
  }
}

// ---- OPML ----
async function importOpml(ev: Event) {
  const input = ev.target as HTMLInputElement
  const file = input.files?.[0]
  if (!file) return
  try {
    const r = await api.importOpml(await file.text())
    notify(`${r.added} 件を登録しました(登録済みなどで ${r.skipped} 件を飛ばしました)。記事は次の定期取得で入ります`)
    emit('treeChanged')
  } catch (e) {
    fail(e)
  } finally {
    input.value = ''
  }
}
</script>

<template>
  <section class="settings-pane pane">
    <div class="settings">
      <button class="back" type="button" @click="emit('back')">← 戻る</button>
      <h1>設定</h1>
      <p class="message" v-if="message">{{ message }}</p>
      <p class="error" v-if="error">{{ error }}</p>

      <h2>フィードの登録</h2>
      <form class="row" @submit.prevent="addFeed">
        <input type="url" v-model="newUrl" placeholder="フィードかサイトの URL" style="flex: 1; min-width: 260px" required />
        <select v-model="newCategory" aria-label="カテゴリ">
          <option :value="null">未分類</option>
          <option v-for="c in categories" :key="c.id" :value="c.id">{{ c.title }}</option>
        </select>
        <button type="submit" :disabled="adding">{{ adding ? '取得中…' : '登録' }}</button>
      </form>
      <p class="muted">サイトの URL を入れたときは、そのページに書かれているフィードを探して登録します。</p>

      <h2>フィード({{ tree?.feeds.length ?? 0 }})</h2>
      <table v-if="tree && tree.feeds.length > 0">
        <thead>
          <tr>
            <th>名前と URL</th>
            <th>カテゴリ</th>
            <th>最後の取得</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          <template v-for="g in groups" :key="g.view">
            <tr class="cat-group">
              <td colspan="4">{{ g.title }}</td>
            </tr>
            <tr v-for="f in g.feeds" :key="f.id" :data-feed-id="f.id">
              <td>
                <input type="text" class="feed-title-input" :value="f.title" aria-label="フィードの名前" @change="onTitleChange(f, $event)" />
                <input type="url" class="feed-title-input feed-url" :value="f.url" aria-label="フィードの URL" @change="onUrlChange(f, $event)" />
              </td>
              <td>
                <select :value="f.category_id ?? ''" aria-label="カテゴリ" @change="onCategoryChange(f, $event)">
                  <option value="">未分類</option>
                  <option v-for="c in categories" :key="c.id" :value="c.id">{{ c.title }}</option>
                </select>
              </td>
              <td class="feed-status">
                {{ formatWhen(f.last_fetched_at) }}
                <div class="error" v-if="f.last_error">⚠ {{ f.last_error }}<br />({{ f.error_count }} 回続けて失敗)</div>
              </td>
              <td>
                <div class="feed-actions">
                  <button type="button" :disabled="fetching.has(f.id)" @click="fetchNow(f)">{{ fetching.has(f.id) ? '取得中…' : '今すぐ取得' }}</button>
                  <button type="button" class="danger" @click="deleteFeed(f)">削除</button>
                </div>
              </td>
            </tr>
          </template>
        </tbody>
      </table>

      <h2>カテゴリ</h2>
      <div class="row" v-for="(c, i) in categories" :key="c.id">
        <input type="text" :value="c.title" aria-label="カテゴリの名前" @change="renameCategory(c.id, $event)" />
        <button type="button" :disabled="i === 0" @click="moveCategory(i, -1)" aria-label="上へ">↑</button>
        <button type="button" :disabled="i === categories.length - 1" @click="moveCategory(i, 1)" aria-label="下へ">↓</button>
        <button type="button" class="danger" @click="deleteCategory(c.id, c.title)">削除</button>
      </div>
      <form class="row" @submit.prevent="addCategory">
        <input type="text" v-model="newCategoryTitle" placeholder="新しいカテゴリの名前" />
        <button type="submit">作成</button>
      </form>

      <h2>動作</h2>
      <div class="row">
        <label>取得の間隔
          <input type="number" min="15" max="1440" step="5" :value="settings.fetch_interval_minutes" @change="saveNumber('fetch_interval_minutes', $event)" style="width: 6em" /> 分
        </label>
        <span class="muted">(15〜1440。cron は 15 分ごとに動きます)</span>
      </div>
      <div class="row">
        <label>既読の記事を残す日数
          <input type="number" min="0" max="3650" :value="settings.keep_read_days" @change="saveNumber('keep_read_days', $event)" style="width: 6em" /> 日
        </label>
        <label>未読の記事を残す日数
          <input type="number" min="0" max="3650" :value="settings.keep_unread_days" @change="saveNumber('keep_unread_days', $event)" style="width: 6em" /> 日
        </label>
      </div>
      <p class="muted">取得してからの日数です。0 にするとその種類は削除しません。クリップした記事は削除しません。</p>
      <div class="row">
        <label>
          <input type="checkbox" :checked="settings.mark_read_on_open" @change="save({ mark_read_on_open: ($event.target as HTMLInputElement).checked })" />
          記事をプレビューに出したら既読にする
        </label>
      </div>
      <div class="row">
        <label>一覧の並び順
          <select :value="settings.sort_order" @change="save({ sort_order: ($event.target as HTMLSelectElement).value as 'newest' | 'oldest' })">
            <option value="newest">新しい順</option>
            <option value="oldest">古い順</option>
          </select>
        </label>
      </div>

      <h2>キーの割り当て</h2>
      <p class="muted">「追加」を押してから、割り当てたいキーを押してください(<kbd>Esc</kbd> でやめる)。Ctrl・Alt・⌘ との組み合わせは使えません。</p>
      <table class="keymap">
        <tbody>
          <tr v-for="a in ACTIONS" :key="a.name">
            <td>{{ a.label }}</td>
            <td>
              <div class="keychips">
                <span v-for="k in settings.keymap[a.name]" :key="k" class="keychip" :class="{ conflict: keyConflicts.has(k) }" :title="keyConflicts.has(k) ? '他の操作にも割り当てられています' : ''">
                  <kbd>{{ displayKey(k) }}</kbd>
                  <button type="button" :aria-label="`${displayKey(k)} を外す`" title="このキーを外す" @click="removeKey(a.name, k)">×</button>
                </span>
                <span class="muted" v-if="settings.keymap[a.name].length === 0">(なし)</span>
              </div>
            </td>
            <td class="keymap-add">
              <button type="button" :class="{ capturing: capturing === a.name }" @click="startCapture(a.name)">
                {{ capturing === a.name ? 'キーを押してください…' : '追加' }}
              </button>
            </td>
          </tr>
        </tbody>
      </table>
      <p class="error" v-if="keyConflicts.size > 0">
        同じキーが複数の操作に割り当てられています({{ [...keyConflicts.keys()].map(displayKey).join(', ') }})。上にある操作が優先されます。
      </p>
      <div class="row"><button type="button" @click="resetKeys">既定に戻す</button></div>

      <h2>OPML</h2>
      <div class="row">
        <a class="button" href="api.php/opml" download>書き出す</a>
        <label>取り込む <input type="file" accept=".opml,.xml,text/xml,application/xml" @change="importOpml" /></label>
      </div>
    </div>
  </section>
</template>
