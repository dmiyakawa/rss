// キー操作(R5)。キーの名前と、操作への割り当て。
// 操作の名前と既定のキーは api/lib/settings.php の DEFAULT_KEYMAP と揃える。

export const ACTIONS = [
  { name: 'next', label: '次の記事' },
  { name: 'prev', label: '前の記事' },
  { name: 'toggle_clip', label: 'クリップの切り替え' },
  { name: 'toggle_read', label: '未読・既読の切り替え' },
  { name: 'open_original', label: '元の記事を新しいタブで開く' },
  { name: 'scroll_down', label: '本文を下へスクロール(末尾なら次の記事)' },
  { name: 'scroll_up', label: '本文を上へスクロール' },
  { name: 'mark_all_read', label: '表示中の一覧をすべて既読' },
  { name: 'next_feed', label: '未読のある次のフィード' },
  { name: 'prev_feed', label: '未読のある前のフィード' },
  { name: 'reload', label: '一覧の読み直し' },
  { name: 'clear_read', label: '一覧のクリア(既読の記事を一覧から外す)' },
  { name: 'help', label: 'キー一覧の表示' },
] as const

export type Action = (typeof ACTIONS)[number]['name']
export type Keymap = Record<Action, string[]>

/** 修飾キーだけを押したときの key。これだけでは操作にしない */
const MODIFIER_KEYS = new Set(['Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'AltGraph', 'Fn', 'Process', 'Dead', 'Unidentified'])

/**
 * キーの名前。操作の対象にしないときは null。
 * - Ctrl、Alt、Meta を押しているとき(ブラウザのショートカットを邪魔しない)と、IME で変換中のときは null
 * - 空白は Space。文字のキーは key そのもの(Shift で A や ? になる)
 * - 名前の長いキー(Space、Enter、ArrowDown など)だけ、Shift を押していれば Shift+ を付ける
 */
export function keyName(e: Pick<KeyboardEvent, 'key' | 'shiftKey' | 'ctrlKey' | 'altKey' | 'metaKey' | 'isComposing'>): string | null {
  if (e.ctrlKey || e.altKey || e.metaKey || e.isComposing) return null
  if (MODIFIER_KEYS.has(e.key)) return null
  const name = e.key === ' ' ? 'Space' : e.key
  if (name.length > 1 && e.shiftKey) return `Shift+${name}`
  return name
}

/** キーの名前 → 操作。同じキーが複数にあれば、ACTIONS で先のものを使う */
export function buildLookup(keymap: Keymap): Map<string, Action> {
  const map = new Map<string, Action>()
  for (const { name } of ACTIONS) {
    for (const k of keymap[name] ?? []) {
      if (!map.has(k)) map.set(k, name)
    }
  }
  return map
}

/** 複数の操作に割り当てられているキー → その操作たち */
export function conflicts(keymap: Keymap): Map<string, Action[]> {
  const seen = new Map<string, Action[]>()
  for (const { name } of ACTIONS) {
    for (const k of keymap[name] ?? []) {
      seen.set(k, [...(seen.get(k) ?? []), name])
    }
  }
  return new Map([...seen].filter(([, actions]) => actions.length > 1))
}

/** 入力中の場所。ここでのキーは操作にしない */
export function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  if (target.isContentEditable) return true
  const tag = target.tagName
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true
  if (tag === 'INPUT') {
    const type = (target as HTMLInputElement).type
    return !['checkbox', 'radio', 'button', 'submit', 'reset', 'range', 'color', 'file'].includes(type)
  }
  return false
}

/** 画面に出すときのキーの書き方 */
export function displayKey(k: string): string {
  return k.replace(/^Arrow/, '').replace('Shift+Arrow', 'Shift+')
}
