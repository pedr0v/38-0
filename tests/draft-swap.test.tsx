// @vitest-environment jsdom
//
// "Drag to swap" on the XI draft (Draft with `allowSwap`): a signed player moves to another slot he
// can hold, on the pitch of the tray in the app shell and on the rows of the line-up outside it.
// A move changes the picks and nothing else: no re-roll, no new squad. Where a server replays the
// draft (a Daily run, a room) each move is its own op of the trace, reported through `onTraceSwap`,
// and a move the trace has no room for (`swapLimitReached`) is refused with a notice.
import './dom-setup'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { useState } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const feedback = vi.hoisted(() => ({ impact: vi.fn(async () => {}), notify: vi.fn(async () => {}) }))
vi.mock('../src/nativeFeedback', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/nativeFeedback')>()),
  nativeImpact: feedback.impact,
  nativeNotify: feedback.notify,
}))

import { AppShellProvider } from '../src/appShell'
import { AuthCtx, type AuthValue } from '../src/authContext'
import type { Player, Pos, Squad } from '../src/data/types'
import { DRAFT_TRACE_SWAPS_MAX } from '../src/draftTraceSwaps'
import { isDraftDone, type DraftState, type PickedPlayer } from '../src/engine/draft'
import { setLang } from '../src/i18n'
import { ImpactStyle, NotificationType } from '../src/nativeFeedback'
import { Draft } from '../src/screens/Draft'
import { F433 } from './harness'

const auth = {
  ready: true, paidResolved: true, membershipReady: true, session: null, userId: null, email: null,
  isRegistered: false, paid: false, renewsAt: null, paidUntil: null, patron: false, patronUntil: null,
  lifetimeMember: false, lifetimePatron: false, provider: null, subscriptionActive: false,
  subscriptionCanceled: false, discordId: null, displayName: null, displayNameChangedAt: null,
  favoriteClub: null, favoriteClubPrompted: true, cloudEnabled: false,
  wakeAuth: () => {},
  signInWithEmail: async () => ({ ok: false }),
  verifyEmailCode: async () => ({ ok: false }),
  signInWithGoogle: async () => ({ ok: false }),
  signInWithApple: async () => ({ ok: false }),
  signOut: async () => {},
  deleteAccount: async () => ({ ok: false }),
  refreshProfile: async () => false,
  updateDisplayName: async () => ({ ok: false }),
  setFavoriteClub: async () => ({ ok: false }),
} as AuthValue

const player = (name: string, pos: Pos[], overall = 80): Player => ({ name, pos, overall, facts: { role: 'titular' } })

const squad = (id: string, players: Player[]): Squad => ({
  id, club: id, year: 2000, shortName: id, titleType: 'guest',
  title: { pt: id, en: id, es: id }, curiosity: { pt: id, en: id, es: id },
  colors: { primary: '#000000', secondary: '#ffffff' }, players,
})

// The squad the signed players came from, and the one on the table.
const past = squad('past', [
  player('Keeper', ['GOL']),
  player('Both Flanks', ['LD', 'LE']),
  player('Flanks Too', ['LE', 'LD']),
  player('Stopper One', ['ZAG']),
  player('Stopper Two', ['ZAG']),
  player('Holder', ['VOL', 'MEI']),
  player('Playmaker', ['MEI']),
  player('Second Playmaker', ['MEI']),
  player('Right Winger', ['PD']),
  player('Striker', ['CA']),
  player('Left Winger', ['PE']),
])
const table = squad('table', [player('Spare Winger', ['PD', 'PE']), player('Spare Striker', ['CA']), player('Spare Mid', ['MEI'])])

const signed = (name: string): PickedPlayer => ({
  name, overall: 80, squadId: past.id, club: past.club, year: past.year, title: past.title, colors: past.colors,
})

// 4-3-3: 0 GOL · 1 LD · 2 ZAG 1 · 3 ZAG 2 · 4 LE · 5 VOL · 6 MEI 1 · 7 MEI 2 · 8 PD · 9 CA · 10 PE
function draftOf(picks: Record<number, string>): DraftState {
  const slots: (PickedPlayer | null)[] = F433.slots.map(() => null)
  for (const [slot, name] of Object.entries(picks)) slots[Number(slot)] = signed(name)
  return {
    formation: F433, pots: [[past, table]], potPos: [1], potSchedule: F433.slots.map(() => 0), pot: 0, stars: false,
    current: table, rerolls: 2, rerollsTotal: 3, adGated: 0, picks: slots, skipped: [],
  }
}

// The keeper stays, the centre backs change places, the holder may step into either open MEI.
const BUILDING = { 0: 'Keeper', 2: 'Stopper One', 3: 'Stopper Two', 5: 'Holder' }
const COMPLETE = {
  0: 'Keeper', 1: 'Both Flanks', 2: 'Stopper One', 3: 'Stopper Two', 4: 'Flanks Too', 5: 'Holder',
  6: 'Playmaker', 7: 'Second Playmaker', 8: 'Right Winger', 9: 'Striker', 10: 'Left Winger',
}

interface HostProps {
  initial: DraftState
  shell: boolean
  allowSwap?: boolean
  swapLimitReached?: boolean
  /** As a host with a trace: the moves the trace of this draft still takes, counted down by each one. */
  swapsLeft?: number
  onChange?: (draft: DraftState) => void
  onDone?: (draft?: DraftState) => void
  onTracePick?: () => void
  onTraceReroll?: () => void
  onTraceSwap?: (fromSlot: number, toSlot: number, stage: 'draft' | 'worldCup') => void
  traceStage?: 'draft' | 'worldCup'
  inDialog?: boolean
}

function Host({ initial, shell, onChange, onDone = () => {}, onTraceSwap, swapLimitReached, swapsLeft, ...rest }: HostProps) {
  const [draft, setDraft] = useState(initial)
  const [left, setLeft] = useState(swapsLeft ?? Infinity)
  return (
    <AuthCtx.Provider value={auth}>
      <AppShellProvider value={shell}>
        <div className={shell ? 'app app-shell-on' : 'app'}>
          <Draft
            draft={draft}
            teamName="TEST XI"
            encyclopedia={false}
            onChange={(next) => {
              onChange?.(next)
              setDraft(next)
            }}
            onDone={onDone}
            swapLimitReached={swapLimitReached ?? left <= 0}
            onTraceSwap={(fromSlot, toSlot, stage) => {
              onTraceSwap?.(fromSlot, toSlot, stage)
              setLeft((count) => count - 1)
            }}
            {...rest}
          />
        </div>
      </AppShellProvider>
    </AuthCtx.Provider>
  )
}

const mouse = { pointerId: 1, pointerType: 'mouse', isPrimary: true, button: 0 }
const names = (draft: DraftState) => draft.picks.map((pick) => pick?.name ?? null)
const pitchSlot = (name: RegExp) => within(document.querySelector<HTMLElement>('.draft-tray')!).getByRole('button', { name })
const row = (index: number) => document.querySelectorAll<HTMLElement>('.lineup-panel .slot-row')[index]

// jsdom has no layout: the tests say which element is under the pointer.
let under: Element | null = null
beforeEach(() => {
  setLang('en')
  feedback.impact.mockClear()
  feedback.notify.mockClear()
  under = null
  document.elementFromPoint = () => under
})

function drag(from: Element, to: Element) {
  fireEvent.pointerDown(from, { ...mouse, clientX: 100, clientY: 100 })
  under = to
  fireEvent.pointerMove(window, { ...mouse, clientX: 160, clientY: 100 })
  fireEvent.pointerUp(window, { ...mouse, clientX: 160, clientY: 100 })
}

describe('drag to swap in the app shell: the pitch of the tray', () => {
  it('swaps two signed players by a drag: the picks change, and nothing else of the draft', () => {
    const draft = draftOf(BUILDING)
    const onChange = vi.fn()
    const onTracePick = vi.fn()
    const onTraceReroll = vi.fn()
    const onTraceSwap = vi.fn()
    render(<Host initial={draft} shell allowSwap onChange={onChange} onTracePick={onTracePick} onTraceReroll={onTraceReroll} onTraceSwap={onTraceSwap} />)

    const one = pitchSlot(/^CB 1: Stopper One$/)
    const two = pitchSlot(/^CB 2: Stopper Two$/)
    expect(one.className).toContain('is-swap-movable')
    // The keeper has nowhere to go.
    expect(pitchSlot(/^GK: Keeper$/).className).not.toContain('is-swap-movable')
    expect(document.querySelector('.draft-tray .pitch-map-hint')?.textContent).toBe('Hold and drag a player to change his position.')

    fireEvent.pointerDown(one, { ...mouse, clientX: 100, clientY: 100 })
    under = two
    fireEvent.pointerMove(window, { ...mouse, clientX: 160, clientY: 100 })
    expect(one.className).toContain('is-swap-dragging')
    expect(two.className).toContain('is-swap-target')
    expect(two.className).toContain('is-swap-over')
    expect(pitchSlot(/^GK: Keeper$/).className).toContain('is-swap-refused')
    // Nothing is written while the player is still in the air.
    expect(onTraceSwap).not.toHaveBeenCalled()
    fireEvent.pointerUp(window, { ...mouse, clientX: 160, clientY: 100 })

    expect(onChange).toHaveBeenCalledOnce()
    const next: DraftState = onChange.mock.calls[0][0]
    expect(names(next)).toEqual(['Keeper', null, 'Stopper Two', 'Stopper One', null, 'Holder', null, null, null, null, null])
    expect(next.rerolls).toBe(draft.rerolls)
    expect(next.rerollsTotal).toBe(draft.rerollsTotal)
    expect(next.current).toBe(draft.current)
    expect(next.pots).toBe(draft.pots)
    expect(next.potPos).toBe(draft.potPos)
    // In the trace a server replays the move is its own op: the two slots, no signing, no re-roll.
    expect(onTraceSwap).toHaveBeenCalledExactlyOnceWith(2, 3, 'draft')
    expect(onTracePick).not.toHaveBeenCalled()
    expect(onTraceReroll).not.toHaveBeenCalled()

    // The tray shows the new places, the count is the same and nothing pops.
    expect(pitchSlot(/^CB 1: Stopper Two$/)).toBeTruthy()
    expect(pitchSlot(/^CB 2: Stopper One$/)).toBeTruthy()
    expect(document.querySelector('.draft-tray-count')?.textContent).toBe('4/11')
    expect(document.querySelector('.draft-tray .is-fresh')).toBeNull()
    expect(document.querySelector('.draft-tray .is-swap-dragging')).toBeNull()
  })

  it('moves a player into an open slot he can hold, also by a tap on him and a tap on the slot', () => {
    const onChange = vi.fn()
    const onTraceSwap = vi.fn()
    render(<Host initial={draftOf(BUILDING)} shell allowSwap onChange={onChange} onTraceSwap={onTraceSwap} />)

    const holder = pitchSlot(/^DM: Holder$/)
    fireEvent.click(holder)
    expect(holder.getAttribute('aria-pressed')).toBe('true')
    expect(document.querySelector('.draft-tray .pitch-map-hint')?.textContent).toBe('Holder: tap the position to move to.')
    expect(pitchSlot(/^CM 2: open slot$/).className).toContain('is-swap-target')
    expect(onTraceSwap).not.toHaveBeenCalled()
    fireEvent.click(pitchSlot(/^CM 2: open slot$/))

    // From the slot he was in to the open one, in that order.
    expect(onTraceSwap).toHaveBeenCalledExactlyOnceWith(5, 7, 'draft')
    expect(onChange).toHaveBeenCalledOnce()
    expect(names(onChange.mock.calls[0][0])).toEqual(['Keeper', null, 'Stopper One', 'Stopper Two', null, null, null, 'Holder', null, null, null])
    expect(pitchSlot(/^CM 2: Holder$/)).toBeTruthy()
    expect(pitchSlot(/^DM: open slot$/)).toBeTruthy()
  })

  it('does nothing on a slot that refuses the player, and for a player with nowhere to go', () => {
    const onChange = vi.fn()
    const onTraceSwap = vi.fn()
    render(<Host initial={draftOf(BUILDING)} shell allowSwap onChange={onChange} onTraceSwap={onTraceSwap} />)

    // A centre back dropped on the striker's slot, then on the keeper.
    drag(pitchSlot(/^CB 1: Stopper One$/), pitchSlot(/^ST: open slot$/))
    drag(pitchSlot(/^CB 1: Stopper One$/), pitchSlot(/^GK: Keeper$/))
    // The keeper does not leave his slot.
    const keeper = pitchSlot(/^GK: Keeper$/)
    drag(keeper, pitchSlot(/^CB 2: Stopper Two$/))
    expect(keeper.className).not.toContain('is-swap-dragging')
    fireEvent.click(keeper)
    expect(keeper.getAttribute('aria-pressed')).toBeNull()

    expect(onChange).not.toHaveBeenCalled()
    // A move that did not happen is not in the trace: the server would refuse the whole run for it.
    expect(onTraceSwap).not.toHaveBeenCalled()
    expect(pitchSlot(/^CB 1: Stopper One$/)).toBeTruthy()
  })

  it('stays on after the eleventh pick, until the season starts', () => {
    const draft = draftOf(COMPLETE)
    expect(isDraftDone(draft)).toBe(true)
    const onChange = vi.fn()
    const onDone = vi.fn()
    const onTraceSwap = vi.fn()
    render(<Host initial={draft} shell allowSwap onChange={onChange} onDone={onDone} onTraceSwap={onTraceSwap} />)

    drag(pitchSlot(/^RB: Both Flanks$/), pitchSlot(/^LB: Flanks Too$/))
    expect(onChange).toHaveBeenCalledOnce()
    // A move with the eleven signed is in the trace too, before the season is built from it.
    expect(onTraceSwap).toHaveBeenCalledExactlyOnceWith(1, 4, 'draft')
    const next: DraftState = onChange.mock.calls[0][0]
    expect(next.picks[1]?.name).toBe('Flanks Too')
    expect(next.picks[4]?.name).toBe('Both Flanks')
    expect(isDraftDone(next)).toBe(true)
    // The list of the finished XI follows the pitch, and is not a second place to drag from.
    expect(row(1).textContent).toContain('Flanks Too')
    expect(row(1).hasAttribute('data-swap-slot')).toBe(false)
    expect(row(1).getAttribute('role')).toBeNull()
    expect(document.querySelector('.lineup-swap-hint')).toBeNull()

    // The season starts with the XI as it was left.
    fireEvent.click(screen.getByRole('button', { name: 'Start the season →' }))
    expect(onDone).toHaveBeenCalledExactlyOnceWith(next)
  })
})

describe('drag to swap outside the app shell: the rows of the line-up', () => {
  it('makes a row that can move a button, and leaves the others as they were', () => {
    render(<Host initial={draftOf(BUILDING)} shell={false} allowSwap />)

    for (const index of [2, 3, 5]) {
      expect(row(index).getAttribute('role')).toBe('button')
      expect(row(index).tabIndex).toBe(0)
      expect(row(index).getAttribute('aria-pressed')).toBe('false')
      expect(row(index).className).toBe('slot-row swap-slot is-swap-movable')
    }
    // The keeper and the open slots: a drop target at most, never a button at rest.
    for (const index of [0, 1, 4, 6, 7, 8, 9, 10]) {
      expect(row(index).getAttribute('role')).toBeNull()
      expect(row(index).hasAttribute('tabindex')).toBe(false)
      expect(row(index).hasAttribute('aria-pressed')).toBe(false)
      expect(row(index).className).toBe('slot-row swap-slot')
    }
    expect([...document.querySelectorAll('.lineup-panel .slot-row')].map((node) => node.getAttribute('data-swap-slot')))
      .toEqual(F433.slots.map((_, index) => String(index)))
    expect(document.querySelector('.lineup-panel .lineup-swap-hint')?.textContent).toBe('Hold and drag a player to change his position.')
    // No pitch outside the shell.
    expect(document.querySelector('.pitch-map')).toBeNull()
  })

  it('swaps by a tap on the player and a tap on the destination, with Enter and Space too', () => {
    const onChange = vi.fn()
    const onTracePick = vi.fn()
    const onTraceSwap = vi.fn()
    render(<Host initial={draftOf(BUILDING)} shell={false} allowSwap onChange={onChange} onTracePick={onTracePick} onTraceSwap={onTraceSwap} />)

    // Enter picks the centre back up: the slot that takes him is marked, the others refuse.
    fireEvent.keyDown(row(2), { key: 'Enter' })
    expect(row(2).getAttribute('aria-pressed')).toBe('true')
    expect(row(2).className).toContain('is-swap-picked')
    expect(row(3).className).toContain('is-swap-target')
    expect(row(0).className).toContain('is-swap-refused')
    expect(document.querySelector('.lineup-swap-hint')?.textContent).toBe('Stopper One: tap the position to move to.')
    // Another key is not a tap.
    fireEvent.keyDown(row(3), { key: 'a' })
    expect(onChange).not.toHaveBeenCalled()

    const space = new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true })
    act(() => { row(3).dispatchEvent(space) })
    // Space must not scroll the page.
    expect(space.defaultPrevented).toBe(true)
    expect(onChange).toHaveBeenCalledOnce()
    expect(names(onChange.mock.calls[0][0]).slice(2, 4)).toEqual(['Stopper Two', 'Stopper One'])
    expect(row(2).textContent).toContain('Stopper Two')
    expect(row(2).getAttribute('aria-pressed')).toBe('false')
    expect(document.querySelector('.is-swap-picked, .is-swap-target, .is-swap-refused')).toBeNull()

    // An open slot becomes a button only while it is a destination.
    expect(row(7).getAttribute('role')).toBeNull()
    fireEvent.click(row(5))
    expect(row(7).getAttribute('role')).toBe('button')
    expect(row(7).tabIndex).toBe(0)
    expect(row(7).hasAttribute('aria-pressed')).toBe(false)
    fireEvent.click(row(7))
    expect(onChange).toHaveBeenCalledTimes(2)
    expect(names(onChange.mock.calls[1][0])).toEqual(['Keeper', null, 'Stopper Two', 'Stopper One', null, null, null, 'Holder', null, null, null])
    expect(row(7).getAttribute('role')).toBe('button')
    expect(row(5).getAttribute('role')).toBeNull()

    // Escape lets a picked player go.
    fireEvent.click(row(2))
    expect(row(2).getAttribute('aria-pressed')).toBe('true')
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(row(2).getAttribute('aria-pressed')).toBe('false')

    expect(onChange).toHaveBeenCalledTimes(2)
    expect(onTracePick).not.toHaveBeenCalled()
    // One op per move, in the order they were made. A picked player let go with Escape is no move.
    expect(onTraceSwap.mock.calls).toEqual([[2, 3, 'draft'], [5, 7, 'draft']])
  })

  it('keeps the rows inside a dialog of the app shell, and writes the move to the stage of that draft', () => {
    // The World Cup call-up of a season: a draft in a dialog, with its own trace.
    const onChange = vi.fn()
    const onTraceSwap = vi.fn()
    render(<Host initial={draftOf(BUILDING)} shell inDialog allowSwap traceStage="worldCup" onChange={onChange} onTraceSwap={onTraceSwap} />)

    expect(document.querySelector('.draft-tray, .pitch-map')).toBeNull()
    expect(row(2).getAttribute('role')).toBe('button')
    drag(row(2), row(3))
    expect(onChange).toHaveBeenCalledOnce()
    expect(names(onChange.mock.calls[0][0]).slice(2, 4)).toEqual(['Stopper Two', 'Stopper One'])
    expect(onTraceSwap).toHaveBeenCalledExactlyOnceWith(2, 3, 'worldCup')
  })

  it('swaps by a drag of the row, and refuses the drop on a row that does not take the player', () => {
    const onChange = vi.fn()
    render(<Host initial={draftOf(BUILDING)} shell={false} allowSwap onChange={onChange} />)

    drag(row(2), row(9))
    drag(row(0), row(3))
    expect(onChange).not.toHaveBeenCalled()

    fireEvent.pointerDown(row(2), { ...mouse, clientX: 100, clientY: 100 })
    under = row(3).querySelector('.slot-name')
    fireEvent.pointerMove(window, { ...mouse, clientX: 100, clientY: 140 })
    expect(row(2).className).toContain('is-swap-dragging')
    expect(row(2).style.transform).toBe('translate3d(0px, 40px, 0)')
    expect(row(3).className).toContain('is-swap-over')
    fireEvent.pointerUp(window, { ...mouse, clientX: 100, clientY: 140 })
    expect(onChange).toHaveBeenCalledOnce()
    expect(names(onChange.mock.calls[0][0]).slice(2, 4)).toEqual(['Stopper Two', 'Stopper One'])
    expect(row(2).style.transform).toBe('')
    // The click the browser sends after the drop picks nobody up.
    fireEvent.click(row(2))
    expect(row(2).getAttribute('aria-pressed')).toBe('false')
  })

  it('shows no hint when no row can move', () => {
    render(<Host initial={draftOf({ 0: 'Keeper', 9: 'Striker' })} shell={false} allowSwap />)
    expect(document.querySelector('.lineup-swap-hint')).toBeNull()
    expect(document.querySelector('[role="button"].slot-row')).toBeNull()
    expect(document.querySelectorAll('.slot-row.swap-slot')).toHaveLength(11)
  })
})

describe('the cap of the trace: a move it has no room for is refused, with a notice', () => {
  const NOTICE = {
    pt: 'Limite de trocas de posição atingido.',
    en: 'Position swap limit reached.',
    es: 'Límite de cambios de posición alcanzado.',
  } as const
  const touch = { pointerId: 2, pointerType: 'touch', isPrimary: true, button: 0 }
  const traySlot = (index: number) => document.querySelector<HTMLElement>(`.draft-tray [data-swap-slot="${index}"]`)!

  for (const lang of ['pt', 'en', 'es'] as const) {
    it(`in the app shell the move after the last one changes nothing and the pitch says why (${lang})`, () => {
      setLang(lang)
      const onChange = vi.fn()
      const onTraceSwap = vi.fn()
      render(<Host initial={draftOf(BUILDING)} shell allowSwap swapsLeft={DRAFT_TRACE_SWAPS_MAX} onChange={onChange} onTraceSwap={onTraceSwap} />)
      const hint = () => document.querySelector('.draft-tray .pitch-map-hint')
      const atRest = hint()!.textContent

      // Every move the trace has room for: the centre backs change places, by a tap and a tap.
      for (let move = 0; move < DRAFT_TRACE_SWAPS_MAX; move++) {
        fireEvent.click(traySlot(2))
        fireEvent.click(traySlot(3))
      }
      expect(onChange).toHaveBeenCalledTimes(DRAFT_TRACE_SWAPS_MAX)
      expect(onTraceSwap).toHaveBeenCalledTimes(DRAFT_TRACE_SWAPS_MAX)
      // The last one went through like the others: no notice before a move is refused.
      expect(hint()!.textContent).toBe(atRest)
      expect(hint()!.className).toBe('pitch-map-hint')
      expect(feedback.notify).not.toHaveBeenCalled()
      const before = names(onChange.mock.calls[DRAFT_TRACE_SWAPS_MAX - 1][0])
      feedback.impact.mockClear()

      // One more: the player is picked up as always, and the move is refused when it is made.
      fireEvent.click(traySlot(2))
      expect(traySlot(2).getAttribute('aria-pressed')).toBe('true')
      expect(traySlot(3).className).toContain('is-swap-target')
      fireEvent.click(traySlot(3))

      expect(onChange).toHaveBeenCalledTimes(DRAFT_TRACE_SWAPS_MAX)
      // Nothing for the trace either: the server never sees a move the screen refused.
      expect(onTraceSwap).toHaveBeenCalledTimes(DRAFT_TRACE_SWAPS_MAX)
      before.forEach((name, index) => {
        expect(traySlot(index).className).toContain(name ? 'is-filled' : 'is-open')
        if (name) expect(traySlot(index).getAttribute('aria-label')).toContain(`: ${name}`)
      })
      expect(before.slice(2, 4)).toEqual(['Stopper One', 'Stopper Two'])
      expect(hint()!.textContent).toBe(NOTICE[lang])
      expect(hint()!.className).toBe('pitch-map-hint is-notice')
      expect(hint()!.getAttribute('aria-live')).toBe('polite')
      expect(traySlot(2).getAttribute('aria-pressed')).toBe('false')
      expect(document.querySelector('.is-swap-picked, .is-swap-target, .is-swap-refused')).toBeNull()
      // The phone answers with the error pattern, not with the tap of a move that was made.
      expect(feedback.notify.mock.calls).toEqual([[NotificationType.Error]])
      expect(feedback.impact.mock.calls).toEqual([[ImpactStyle.Light]])
    })
  }

  it('refuses the drop of a finger too, in a draft that opens with its trace already full', () => {
    vi.useFakeTimers()
    try {
      const onChange = vi.fn()
      const onTraceSwap = vi.fn()
      render(<Host initial={draftOf(BUILDING)} shell allowSwap swapsLeft={0} onChange={onChange} onTraceSwap={onTraceSwap} />)
      expect(document.querySelector('.draft-tray .pitch-map-hint')?.textContent).toBe('Hold and drag a player to change his position.')

      fireEvent.pointerDown(traySlot(2), { ...touch, clientX: 100, clientY: 100 })
      act(() => { vi.advanceTimersByTime(300) })
      under = traySlot(3)
      fireEvent.pointerMove(window, { ...touch, clientX: 160, clientY: 100 })
      expect(traySlot(3).className).toContain('is-swap-over')
      fireEvent.pointerUp(window, { ...touch, clientX: 160, clientY: 100 })

      expect(onChange).not.toHaveBeenCalled()
      expect(onTraceSwap).not.toHaveBeenCalled()
      expect(pitchSlot(/^CB 1: Stopper One$/)).toBeTruthy()
      expect(document.querySelector('.draft-tray .pitch-map-hint')?.textContent).toBe(NOTICE.en)
      // Lifted with the light tap, dropped on the error pattern: no tap of a move that was made.
      expect(feedback.impact.mock.calls).toEqual([[ImpactStyle.Light]])
      expect(feedback.notify.mock.calls).toEqual([[NotificationType.Error]])
      // The stickers of the table are still there to sign.
      expect(screen.getByRole('button', { name: /Spare Striker/ }).hasAttribute('disabled')).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('says it under the rows of the line-up outside the app shell, and in the dialog of the call-up', () => {
    for (const host of [{ shell: false }, { shell: true, inDialog: true }]) {
      const onChange = vi.fn()
      const onTraceSwap = vi.fn()
      const view = render(<Host initial={draftOf(BUILDING)} {...host} allowSwap swapsLeft={1} onChange={onChange} onTraceSwap={onTraceSwap} />)
      const hint = () => document.querySelector('.lineup-panel .lineup-swap-hint')!

      drag(row(2), row(3))
      expect(onChange).toHaveBeenCalledOnce()
      expect(hint().textContent).toBe('Hold and drag a player to change his position.')
      expect(hint().className).toBe('lineup-swap-hint')

      // By a drag, then by the keyboard: refused both times.
      drag(row(2), row(3))
      expect(hint().textContent).toBe(NOTICE.en)
      expect(hint().className).toBe('lineup-swap-hint is-notice')
      fireEvent.keyDown(row(5), { key: 'Enter' })
      fireEvent.keyDown(row(7), { key: 'Enter' })
      expect(hint().textContent).toBe(NOTICE.en)

      expect(onChange).toHaveBeenCalledOnce()
      expect(onTraceSwap).toHaveBeenCalledOnce()
      expect(row(2).textContent).toContain('Stopper Two')
      expect(row(5).textContent).toContain('Holder')
      expect(feedback.notify.mock.calls).toEqual([[NotificationType.Error], [NotificationType.Error]])
      view.unmount()
      feedback.notify.mockClear()
    }
  })

  it('drops the notice with the limit: the next draft on the same screen starts without it', () => {
    const view = render(<Host initial={draftOf(BUILDING)} shell={false} allowSwap swapLimitReached />)
    drag(row(2), row(3))
    expect(document.querySelector('.lineup-swap-hint')?.textContent).toBe(NOTICE.en)

    view.rerender(<Host initial={draftOf(BUILDING)} shell={false} allowSwap swapLimitReached={false} />)
    expect(document.querySelector('.lineup-swap-hint')?.textContent).toBe('Hold and drag a player to change his position.')
    // The limit reached again says nothing until a move is refused.
    view.rerender(<Host initial={draftOf(BUILDING)} shell={false} allowSwap swapLimitReached />)
    expect(document.querySelector('.lineup-swap-hint')?.textContent).toBe('Hold and drag a player to change his position.')
    expect(document.querySelector('.is-notice')).toBeNull()
  })
})

describe('drag to swap is off unless the screen asks for it', () => {
  for (const shell of [true, false]) {
    it(`adds no swap class, attribute or hint ${shell ? 'in' : 'outside'} the app shell`, () => {
      const onChange = vi.fn()
      const onTraceSwap = vi.fn()
      // A host that does not offer the move (a room whose server does not replay it) keeps its handler.
      render(<Host initial={draftOf(BUILDING)} shell={shell} onChange={onChange} onTraceSwap={onTraceSwap} />)

      expect(document.querySelector('[data-swap-slot]')).toBeNull()
      expect(document.querySelector('.swap-slot, .is-swap-movable')).toBeNull()
      expect(document.querySelector('.lineup-swap-hint, .pitch-map-hint')).toBeNull()
      expect(document.querySelector('.slot-row[role], .slot-row[tabindex], .slot-row[aria-pressed]')).toBeNull()
      if (shell) {
        // The pitch is a picture of the XI.
        const tray = document.querySelector<HTMLElement>('.draft-tray')!
        expect(within(tray).queryAllByRole('button', { name: /Stopper/ })).toHaveLength(0)
        const one = within(tray).getByRole('img', { name: 'CB 1: Stopper One' })
        drag(one, within(tray).getByRole('img', { name: 'CB 2: Stopper Two' }))
        fireEvent.click(one)
      } else {
        expect(row(2).className).toBe('slot-row')
        drag(row(2), row(3))
        fireEvent.click(row(2))
        fireEvent.keyDown(row(2), { key: 'Enter' })
      }
      expect(onChange).not.toHaveBeenCalled()
      expect(onTraceSwap).not.toHaveBeenCalled()
    })
  }

  it('is asked for by every screen that hosts the draft, each writing the move to the trace its server replays', () => {
    const source = (file: string) => readFileSync(resolve(__dirname, '..', file), 'utf8')
    const draftCalls = (file: string, tag: string) => source(file).split(`<${tag}\n`).slice(1).map((rest) => rest.split('/>')[0])

    // The first draft: a solo campaign has no trace (null) and no cap, a Daily run writes to `d`.
    // The cap never turns the move off: the draft refuses the one too many and says why.
    const app = draftCalls('src/App.tsx', 'Draft')
    expect(app).toHaveLength(1)
    expect(app[0]).toMatch(/\n\s+allowSwap\n/)
    expect(app[0]).toContain('swapLimitReached={!dailyTraceAllowsSwap(dailyTrace)}')
    expect(app[0]).toContain('setDailyTrace((trace) => (trace ? appendDailyTraceSwap(trace, fromSlot, toSlot, stage) : trace))')
    // The trace of a Daily run exists from its first draw on.
    expect(source('src/App.tsx')).toMatch(/const nextDailyTrace = gameCfg\.daily\s+\? createDailyChallengeTrace\(/)

    // A room: the ledger of the seat, sent with the signings and the re-rolls, and only to a server
    // that said it replays the move.
    const room = draftCalls('src/screens/Multiplayer.tsx', 'Draft')
    expect(room).toHaveLength(1)
    expect(room[0]).toContain('allowSwap={serverReplaysDraftTraceSwap()}')
    expect(room[0]).toContain('swapLimitReached={draftSwapsLeft <= 0}')
    expect(room[0]).toContain("draftSyncRef.current?.record(['s', fromSlot, toSlot])")

    // The World Cup call-up of a season: `w`, and only in a Daily run, as its signings.
    const worldCup = draftCalls('src/screens/Season.tsx', 'PlayerDraft')
    expect(worldCup).toHaveLength(1)
    expect(worldCup[0]).toMatch(/\n\s+allowSwap\n/)
    expect(worldCup[0]).toContain("swapLimitReached={!dailyTraceAllowsSwap(config.daily ? dailyTrace : null, 'worldCup')}")
    expect(worldCup[0]).toContain('onDailyTraceChange?.(appendDailyTraceSwap(dailyTrace, fromSlot, toSlot, stage))')
  })
})
