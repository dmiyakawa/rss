import { describe, expect, it } from 'vitest'
import { buildLookup, conflicts, keyName, type Keymap } from './keys'

const ev = (key: string, mods: Partial<{ shiftKey: boolean; ctrlKey: boolean; altKey: boolean; metaKey: boolean; isComposing: boolean }> = {}) => ({
  key,
  shiftKey: false,
  ctrlKey: false,
  altKey: false,
  metaKey: false,
  isComposing: false,
  ...mods,
})

const keymap = (over: Partial<Keymap>): Keymap =>
  ({
    next: ['n', 'j'],
    prev: ['p', 'k'],
    toggle_clip: ['s'],
    toggle_read: ['u'],
    open_original: ['o', 'v'],
    scroll_down: ['Space'],
    scroll_up: ['Shift+Space'],
    mark_all_read: ['A'],
    next_feed: ['N'],
    prev_feed: ['P'],
    reload: ['r'],
    clear_read: ['c'],
    help: ['?'],
    ...over,
  }) as Keymap

describe('keyName', () => {
  it('文字のキーは key のまま。Shift は大文字や記号に表れるので付けない', () => {
    expect(keyName(ev('n'))).toBe('n')
    expect(keyName(ev('N', { shiftKey: true }))).toBe('N')
    expect(keyName(ev('?', { shiftKey: true }))).toBe('?')
  })

  it('空白は Space。名前の長いキーは Shift+ を付けて区別する', () => {
    expect(keyName(ev(' '))).toBe('Space')
    expect(keyName(ev(' ', { shiftKey: true }))).toBe('Shift+Space')
    expect(keyName(ev('ArrowDown'))).toBe('ArrowDown')
    expect(keyName(ev('Enter', { shiftKey: true }))).toBe('Shift+Enter')
  })

  it('Ctrl・Alt・Meta つき、IME の変換中、修飾キーだけのときは操作にしない', () => {
    expect(keyName(ev('r', { ctrlKey: true }))).toBeNull()
    expect(keyName(ev('n', { metaKey: true }))).toBeNull()
    expect(keyName(ev('n', { altKey: true }))).toBeNull()
    expect(keyName(ev('n', { isComposing: true }))).toBeNull()
    expect(keyName(ev('Shift', { shiftKey: true }))).toBeNull()
  })
})

describe('割り当て', () => {
  it('キーから操作を引ける。小文字と大文字は別のキー', () => {
    const lookup = buildLookup(keymap({}))
    expect(lookup.get('n')).toBe('next')
    expect(lookup.get('N')).toBe('next_feed')
    expect(lookup.get('Shift+Space')).toBe('scroll_up')
    expect(lookup.get('x')).toBeUndefined()
  })

  it('同じキーが複数の操作にあれば、衝突として返し、先の操作を使う', () => {
    const km = keymap({ toggle_clip: ['s', 'n'] })
    expect(conflicts(km)).toEqual(new Map([['n', ['next', 'toggle_clip']]]))
    expect(buildLookup(km).get('n')).toBe('next')
    expect(conflicts(keymap({}))).toEqual(new Map())
  })
})
