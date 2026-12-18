import { describe, expect, it } from 'vitest'
import { clampListWidth, LIST_WIDTH_BASE, LIST_WIDTH_MAX } from './layout'

describe('clampListWidth', () => {
  it('既定の 100%〜200% に収める', () => {
    expect(clampListWidth(100)).toBe(LIST_WIDTH_BASE)
    expect(clampListWidth(550.4)).toBe(550)
    expect(clampListWidth(5000)).toBe(LIST_WIDTH_MAX)
    expect(clampListWidth(NaN)).toBe(LIST_WIDTH_BASE)
  })
  it('画面が狭いと本文に場所を残すが、既定より狭くはしない', () => {
    expect(clampListWidth(800, 1200)).toBe(600)
    expect(clampListWidth(800, 900)).toBe(LIST_WIDTH_BASE)
    expect(clampListWidth(500, 2000)).toBe(500)
  })
})
