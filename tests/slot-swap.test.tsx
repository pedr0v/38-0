// @vitest-environment jsdom
//
// The gesture of "drag to swap" (src/slotSwap.ts) on the pitch map (src/components/PitchMap.tsx):
// a mouse drags at once, a finger holds first, a tap on the player and a tap on the slot do the same
// without a drag, the slots that take the player are marked and the others refuse the drop.
import './dom-setup'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PitchMap } from '../src/components/PitchMap'
import { FORMATIONS } from '../src/engine/formations'
import { setLang } from '../src/i18n'
import { pitchLines } from '../src/pitchLayout'
import { SLOT_SWAP_HOLD_MS, useSlotSwap } from '../src/slotSwap'

const F433 = FORMATIONS.find((formation) => formation.id === '4-3-3')!
// 0 GOL · 1 LD · 2 ZAG 1 · 3 ZAG 2 · 4 LE · 5 VOL · 6 MEI 1 · 7 MEI 2 · 8 PD · 9 CA · 10 PE
const NAMES = ['Raul', 'Leandro', 'Mozer', 'Marinho', 'Júnior', 'Andrade', 'Adílio', null, 'Tita', 'Nunes', 'Lico']
// Who goes where in these tests: the full backs change sides, the centre backs too, Adílio may take the open MEI 2.
const TARGETS: Record<number, number[]> = { 1: [4], 4: [1], 2: [3], 3: [2], 6: [7] }

interface HarnessProps {
  onSwap?: (from: number, to: number) => void
  onSlot?: (slot: number) => void
  enabled?: boolean
}

function Harness({ onSwap = () => {}, onSlot, enabled = true }: HarnessProps) {
  const swap = useSlotSwap({ targetsFor: (from) => TARGETS[from] ?? [], onSwap, enabled })
  return (
    <PitchMap
      formation={F433}
      slots={F433.slots.map((slot, index) => ({ label: slot.label, name: NAMES[index] }))}
      ariaLabel="XI"
      swap={swap}
      onSlot={onSlot}
    />
  )
}

const slot = (name: string) => screen.getByRole('button', { name: new RegExp(name) })
const mouse = { pointerId: 1, pointerType: 'mouse', isPrimary: true, button: 0 }
const finger = { pointerId: 7, pointerType: 'touch', isPrimary: true, button: 0 }

// jsdom has no layout: the tests say which element is under the pointer.
let under: Element | null = null
beforeEach(() => {
  setLang('pt')
  under = null
  document.elementFromPoint = () => under
})
afterEach(() => {
  vi.useRealTimers()
})

function touchMove(target: Element): Event {
  const event = new Event('touchmove', { bubbles: true, cancelable: true })
  target.dispatchEvent(event)
  return event
}

describe('pitch map', () => {
  it('lays a formation out as on a pitch: attack at the top, the keeper at the bottom, the left side on the left', () => {
    // The drawing of every formation is in tests/pitch-layout.test.tsx.
    const rowsOf = (formation: typeof F433) => pitchLines(formation).map((line) => line.map((cell) => cell.slot))
    const labels = rowsOf(F433).map((row) => row.map((index) => F433.slots[index].label))
    expect(labels).toEqual([['PE', 'CA', 'PD'], ['MEI 1', 'VOL', 'MEI 2'], ['LE', 'ZAG 1', 'ZAG 2', 'LD'], ['GOL']])
    for (const formation of FORMATIONS) {
      const rows = rowsOf(formation)
      expect(rows.flat().sort((a, b) => a - b)).toEqual(formation.slots.map((_, index) => index))
      expect(formation.slots[rows[rows.length - 1][0]].pos).toBe('GOL')
      expect(Math.max(...rows.map((row) => row.length))).toBeLessThanOrEqual(5)
    }
  })

  it('is a picture of the XI when nothing can be done with it', () => {
    render(<PitchMap formation={F433} slots={F433.slots.map((s, index) => ({ label: s.label, name: NAMES[index] }))} ariaLabel="XI" />)
    expect(screen.queryAllByRole('button')).toHaveLength(0)
    expect(screen.getByRole('img', { name: 'CA: Nunes' })).toBeTruthy()
    expect(screen.getByRole('img', { name: 'MEI 2: vaga aberta' })).toBeTruthy()
    expect(document.querySelector('[data-swap-slot]')).toBeNull()
    expect(document.querySelector('.pitch-map-hint')).toBeNull()
  })
})

describe('drag to swap: mouse', () => {
  it('drags a player, marks the slots that take him and swaps on the drop', () => {
    const onSwap = vi.fn()
    const onSlot = vi.fn()
    render(<Harness onSwap={onSwap} onSlot={onSlot} />)
    const leandro = slot('Leandro')
    const junior = slot('Júnior')

    fireEvent.pointerDown(leandro, { ...mouse, clientX: 100, clientY: 100 })
    // A press alone moves nothing.
    expect(leandro.className).not.toContain('is-swap-dragging')
    fireEvent.pointerMove(window, { ...mouse, clientX: 103, clientY: 101 })
    expect(leandro.className).not.toContain('is-swap-dragging')

    under = junior
    fireEvent.pointerMove(window, { ...mouse, clientX: 40, clientY: 120 })
    expect(leandro.className).toContain('is-swap-dragging')
    expect(leandro.style.transform).toBe('translate3d(-60px, 20px, 0)')
    expect(junior.className).toContain('is-swap-target')
    expect(junior.className).toContain('is-swap-over')
    expect(slot('Mozer').className).toContain('is-swap-refused')
    expect(slot('Nunes').className).toContain('is-swap-refused')

    fireEvent.pointerUp(window, { ...mouse, clientX: 40, clientY: 120 })
    expect(onSwap).toHaveBeenCalledExactlyOnceWith(1, 4)
    expect(leandro.style.transform).toBe('')
    expect(leandro.className).not.toContain('is-swap-dragging')
    expect(junior.className).not.toContain('is-swap-target')

    // The click the browser sends after the release is not a tap on the slot.
    fireEvent.click(leandro)
    expect(onSlot).not.toHaveBeenCalled()
    expect(leandro.getAttribute('aria-pressed')).toBe('false')
  })

  it('refuses the drop on a slot that does not take the player, and outside the pitch', () => {
    const onSwap = vi.fn()
    render(<Harness onSwap={onSwap} />)
    const leandro = slot('Leandro')
    fireEvent.pointerDown(leandro, { ...mouse, clientX: 100, clientY: 100 })
    under = slot('Nunes')
    fireEvent.pointerMove(window, { ...mouse, clientX: 100, clientY: 20 })
    expect(leandro.className).toContain('is-swap-dragging')
    expect(slot('Nunes').className).not.toContain('is-swap-over')
    fireEvent.pointerUp(window, { ...mouse, clientX: 100, clientY: 20 })
    expect(onSwap).not.toHaveBeenCalled()

    fireEvent.pointerDown(leandro, { ...mouse, clientX: 100, clientY: 100 })
    under = document.body
    fireEvent.pointerMove(window, { ...mouse, clientX: 300, clientY: 300 })
    fireEvent.pointerUp(window, { ...mouse, clientX: 300, clientY: 300 })
    expect(onSwap).not.toHaveBeenCalled()
    expect(leandro.style.transform).toBe('')
  })

  it('leaves a slot with nowhere to go alone, and ignores the other mouse buttons', () => {
    const onSwap = vi.fn()
    render(<Harness onSwap={onSwap} />)
    const raul = slot('Raul')
    fireEvent.pointerDown(raul, { ...mouse, clientX: 10, clientY: 10 })
    fireEvent.pointerMove(window, { ...mouse, clientX: 90, clientY: 90 })
    expect(raul.className).not.toContain('is-swap-dragging')
    expect(raul.className).not.toContain('is-swap-movable')
    fireEvent.pointerUp(window, mouse)

    const leandro = slot('Leandro')
    expect(leandro.className).toContain('is-swap-movable')
    fireEvent.pointerDown(leandro, { ...mouse, button: 2, clientX: 10, clientY: 10 })
    fireEvent.pointerMove(window, { ...mouse, clientX: 90, clientY: 90 })
    expect(leandro.className).not.toContain('is-swap-dragging')
  })
})

describe('drag to swap: touch', () => {
  it('holds before it drags, keeps the page still under the held player and swaps on the drop', () => {
    vi.useFakeTimers()
    const onSwap = vi.fn()
    render(<Harness onSwap={onSwap} />)
    const mozer = slot('Mozer')
    const marinho = slot('Marinho')

    fireEvent.pointerDown(mozer, { ...finger, clientX: 50, clientY: 200 })
    // Before the hold the finger may still be about to scroll: the page is free.
    expect(touchMove(mozer).defaultPrevented).toBe(false)
    act(() => { vi.advanceTimersByTime(SLOT_SWAP_HOLD_MS) })
    expect(mozer.className).toContain('is-swap-dragging')
    expect(marinho.className).toContain('is-swap-target')
    expect(touchMove(mozer).defaultPrevented).toBe(true)

    under = marinho
    fireEvent.pointerMove(window, { ...finger, clientX: 120, clientY: 204 })
    expect(marinho.className).toContain('is-swap-over')
    fireEvent.pointerUp(window, { ...finger, clientX: 120, clientY: 204 })
    expect(onSwap).toHaveBeenCalledExactlyOnceWith(2, 3)
    expect(touchMove(mozer).defaultPrevented).toBe(false)
  })

  it('lets a finger that moves before the hold scroll the page', () => {
    vi.useFakeTimers()
    const onSwap = vi.fn()
    render(<Harness onSwap={onSwap} />)
    const mozer = slot('Mozer')
    fireEvent.pointerDown(mozer, { ...finger, clientX: 50, clientY: 200 })
    fireEvent.pointerMove(window, { ...finger, clientX: 50, clientY: 170 })
    act(() => { vi.advanceTimersByTime(SLOT_SWAP_HOLD_MS * 2) })
    expect(mozer.className).not.toContain('is-swap-dragging')
    expect(touchMove(mozer).defaultPrevented).toBe(false)
    under = slot('Marinho')
    fireEvent.pointerMove(window, { ...finger, clientX: 120, clientY: 170 })
    fireEvent.pointerUp(window, { ...finger, clientX: 120, clientY: 170 })
    expect(onSwap).not.toHaveBeenCalled()
  })

  it('drops nothing when the browser takes the touch away', () => {
    vi.useFakeTimers()
    const onSwap = vi.fn()
    render(<Harness onSwap={onSwap} />)
    const mozer = slot('Mozer')
    fireEvent.pointerDown(mozer, { ...finger, clientX: 50, clientY: 200 })
    act(() => { vi.advanceTimersByTime(SLOT_SWAP_HOLD_MS) })
    under = slot('Marinho')
    fireEvent.pointerMove(window, { ...finger, clientX: 120, clientY: 204 })
    fireEvent.pointerCancel(window, finger)
    expect(mozer.className).not.toContain('is-swap-dragging')
    expect(mozer.style.transform).toBe('')
    fireEvent.pointerUp(window, { ...finger, clientX: 120, clientY: 204 })
    expect(onSwap).not.toHaveBeenCalled()
  })

  it('keeps a finger that rests on the held player past the long press: no text selection, no menu, and the drop swaps', () => {
    vi.useFakeTimers()
    const onSwap = vi.fn()
    render(<Harness onSwap={onSwap} />)
    const mozer = slot('Mozer')
    const marinho = slot('Marinho')
    // The held slot lets the pointer through, so Android's long press lands on what is beneath it:
    // the row of the pitch map, or anything else on the page.
    const row = mozer.closest('.pitch-map-row')!
    const longPress = (target: Element) => {
      const selection = new Event('selectstart', { bubbles: true, cancelable: true })
      target.dispatchEvent(selection)
      const menu = new MouseEvent('contextmenu', { bubbles: true, cancelable: true })
      target.dispatchEvent(menu)
      return { selection: selection.defaultPrevented, menu: menu.defaultPrevented }
    }
    // With no finger on a player, the page is selectable as always.
    expect(longPress(row).selection).toBe(false)

    fireEvent.pointerDown(mozer, { ...finger, clientX: 50, clientY: 200 })
    act(() => { vi.advanceTimersByTime(SLOT_SWAP_HOLD_MS) })
    expect(mozer.className).toContain('is-swap-dragging')
    // The finger stays still well past the long press of the system (about 500 ms).
    act(() => { vi.advanceTimersByTime(1_000) })
    expect(longPress(row)).toEqual({ selection: true, menu: true })
    expect(longPress(document.body).selection).toBe(true)
    expect(mozer.className).toContain('is-swap-dragging')

    under = marinho
    fireEvent.pointerMove(window, { ...finger, clientX: 120, clientY: 204 })
    fireEvent.pointerUp(window, { ...finger, clientX: 120, clientY: 204 })
    expect(onSwap).toHaveBeenCalledExactlyOnceWith(2, 3)
    // Once the finger is up, text can be selected again.
    expect(longPress(row).selection).toBe(false)
    expect(longPress(document.body).selection).toBe(false)
  })
})

describe('swap without a drag: a tap on the player, a tap on the slot', () => {
  it('selects the player, says what to do and moves him to the slot tapped next', () => {
    const onSwap = vi.fn()
    const onSlot = vi.fn()
    render(<Harness onSwap={onSwap} onSlot={onSlot} />)
    expect(document.querySelector('.pitch-map-hint')?.textContent).toBe('Segure e arraste um jogador para trocar de posição.')

    fireEvent.click(slot('Adílio'))
    expect(slot('Adílio').getAttribute('aria-pressed')).toBe('true')
    expect(slot('Adílio').className).toContain('is-swap-picked')
    expect(screen.getByRole('button', { name: 'MEI 2: vaga aberta' }).className).toContain('is-swap-target')
    expect(slot('Nunes').className).toContain('is-swap-refused')
    expect(document.querySelector('.pitch-map-hint')?.textContent).toBe('Adílio: toque na posição de destino.')

    fireEvent.click(screen.getByRole('button', { name: 'MEI 2: vaga aberta' }))
    expect(onSwap).toHaveBeenCalledExactlyOnceWith(6, 7)
    expect(slot('Adílio').getAttribute('aria-pressed')).toBe('false')
    expect(onSlot).not.toHaveBeenCalled()
  })

  it('lets go on a second tap, on Escape and on a slot that refuses him; another movable player takes the selection', () => {
    const onSwap = vi.fn()
    const onSlot = vi.fn()
    render(<Harness onSwap={onSwap} onSlot={onSlot} />)

    fireEvent.click(slot('Leandro'))
    fireEvent.click(slot('Leandro'))
    expect(slot('Leandro').getAttribute('aria-pressed')).toBe('false')

    fireEvent.click(slot('Leandro'))
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(slot('Leandro').getAttribute('aria-pressed')).toBe('false')

    fireEvent.click(slot('Leandro'))
    fireEvent.click(slot('Nunes')) // refuses him and cannot move itself
    expect(slot('Leandro').getAttribute('aria-pressed')).toBe('false')
    expect(slot('Nunes').getAttribute('aria-pressed')).toBeNull()

    fireEvent.click(slot('Leandro'))
    fireEvent.click(slot('Mozer')) // refuses him, but has somewhere to go
    expect(slot('Mozer').getAttribute('aria-pressed')).toBe('true')
    expect(onSwap).not.toHaveBeenCalled()
    expect(onSlot).not.toHaveBeenCalled()
  })

  it('hands a tap on a slot with nowhere to go to the screen', () => {
    const onSlot = vi.fn()
    render(<Harness onSlot={onSlot} />)
    fireEvent.click(slot('Nunes'))
    expect(onSlot).toHaveBeenCalledExactlyOnceWith(9)
  })
})

describe('swap turned off', () => {
  it('marks nothing, drags nothing and leaves every tap to the screen', () => {
    const onSwap = vi.fn()
    const onSlot = vi.fn()
    render(<Harness onSwap={onSwap} onSlot={onSlot} enabled={false} />)
    const leandro = slot('Leandro')
    expect(leandro.className).not.toContain('is-swap-movable')
    expect(leandro.getAttribute('aria-pressed')).toBeNull()
    expect(document.querySelector('.pitch-map-hint')).toBeNull()

    fireEvent.pointerDown(leandro, { ...mouse, clientX: 100, clientY: 100 })
    under = slot('Júnior')
    fireEvent.pointerMove(window, { ...mouse, clientX: 40, clientY: 120 })
    expect(leandro.className).not.toContain('is-swap-dragging')
    fireEvent.pointerUp(window, mouse)
    fireEvent.click(leandro)
    expect(onSwap).not.toHaveBeenCalled()
    expect(onSlot).toHaveBeenCalledExactlyOnceWith(1)
  })
})
