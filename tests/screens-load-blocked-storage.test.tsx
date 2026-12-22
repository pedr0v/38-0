// @vitest-environment jsdom
//
// The browser refuses localStorage from the start of the page, before any screen module loads: a read
// at the top of a module would then stop the whole screen from opening.
import './dom-setup'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

function refuse(method: 'getItem' | 'setItem') {
  const store = Object.hasOwn(localStorage, method) ? localStorage : Storage.prototype
  return vi.spyOn(store, method).mockImplementation(() => { throw new DOMException('denied', 'SecurityError') })
}

beforeEach(() => {
  localStorage.clear()
  vi.resetModules()
})
afterEach(() => {
  vi.restoreAllMocks()
  localStorage.clear()
})

describe('screen modules loaded after the browser refused to read the storage', () => {
  it('loads Season', async () => {
    refuse('getItem')
    expect((await import('../src/screens/Season')).Season).toBeTypeOf('function')
  })

  it('loads Multiplayer', async () => {
    refuse('getItem')
    expect((await import('../src/screens/Multiplayer')).Multiplayer).toBeTypeOf('function')
  })
})

describe('the sound switch', () => {
  it('starts on and still toggles when the storage is refused', async () => {
    refuse('getItem')
    refuse('setItem')
    const { isSoundOn, toggleSound } = await import('../src/engine/sound')
    expect(isSoundOn()).toBe(true)
    expect(toggleSound()).toBe(false)
    expect(isSoundOn()).toBe(false)
    expect(toggleSound()).toBe(true)
  })

  it('keeps the stored choice when the storage works', async () => {
    localStorage.setItem('38-0:muted', '1')
    const { isSoundOn, toggleSound } = await import('../src/engine/sound')
    expect(isSoundOn()).toBe(false)
    expect(toggleSound()).toBe(true)
    expect(localStorage.getItem('38-0:muted')).toBe('0')
  })
})
