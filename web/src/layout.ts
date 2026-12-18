// 一覧(中央)の幅。仕切りのドラッグで既定の 100%〜200% の間を動かせる。端末ごとに覚える
export const LIST_WIDTH_BASE = 400
export const LIST_WIDTH_MAX = LIST_WIDTH_BASE * 2
// style.css の左の幅と、本文に最低限残したい幅
const SIDEBAR_WIDTH = 240
const ARTICLE_MIN_WIDTH = 360

/** 幅 w を範囲に収める。画面が狭いときは本文に場所を残すため、上限を下げる(既定より下げはしない) */
export function clampListWidth(w: number, appWidth: number = Infinity): number {
  const max = Math.min(LIST_WIDTH_MAX, Math.max(LIST_WIDTH_BASE, appWidth - SIDEBAR_WIDTH - ARTICLE_MIN_WIDTH))
  if (!Number.isFinite(w)) return LIST_WIDTH_BASE
  return Math.round(Math.min(max, Math.max(LIST_WIDTH_BASE, w)))
}

const KEY = 'rss.listWidth'

export function loadListWidth(): number {
  try {
    const v = Number(localStorage.getItem(KEY))
    return v ? clampListWidth(v) : LIST_WIDTH_BASE
  } catch {
    return LIST_WIDTH_BASE
  }
}

export function saveListWidth(w: number) {
  try {
    if (w === LIST_WIDTH_BASE) localStorage.removeItem(KEY)
    else localStorage.setItem(KEY, String(w))
  } catch {
    // 覚えられなくても動きはする
  }
}
