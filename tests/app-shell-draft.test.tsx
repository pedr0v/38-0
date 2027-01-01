// @vitest-environment jsdom
//
// The XI draft in the app shell (mobile rework, phase 2): the squad in a tray fixed to the bottom,
// with the pitch map, the count, the clock of a room and the start button; the buttons of the draw
// at the top of the page; the position choice in a sheet; a tap of the phone on every signing.
// With the shell off the screen is the page it was: the dock, the line-up list and the dialog.
import './dom-setup'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { useState } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AppShellProvider } from '../src/appShell'
import { AuthCtx, type AuthValue } from '../src/authContext'
import type { Player } from '../src/data/types'
import {
  canSign, eligibleSlotsFor, isDraftDone, pickPlayer, potPicksFor, startDraft, startRosterDraft, type DraftState,
} from '../src/engine/draft'
import { mulberry32 } from '../src/engine/rng'
import { posLabel, setLang } from '../src/i18n'
import { NATIVE_BACK_REQUEST } from '../src/native'
import { Draft } from '../src/screens/Draft'
import { RosterDraft } from '../src/screens/RosterDraft'
import { F433, POOLS } from './harness'

const mocks = vi.hoisted(() => ({ sheetOpen: vi.fn(), impact: vi.fn(async () => {}) }))

vi.mock('../src/shellEvents', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/shellEvents')>()),
  trackSheetOpen: mocks.sheetOpen,
}))
vi.mock('../src/nativeFeedback', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/nativeFeedback')>()),
  nativeImpact: mocks.impact,
}))

function authValue(paid = false): AuthValue {
  return {
    ready: true, paidResolved: true, membershipReady: true, session: null, userId: paid ? 'member-1' : null,
    email: null, isRegistered: paid, paid, renewsAt: null, paidUntil: null, patron: false, patronUntil: null,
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
    refreshProfile: async () => paid,
    updateDisplayName: async () => ({ ok: false }),
    setFavoriteClub: async () => ({ ok: false }),
  } as AuthValue
}

// A real draft of the English league with `picks` signings: always the strongest player that fits.
function draftWith(picks: number, seed = 42): DraftState {
  let draft = startDraft(POOLS.english(), F433, mulberry32(seed), 3, false, potPicksFor('roundRobin'))
  let guard = 0
  while (draft.picks.filter(Boolean).length < picks && guard++ < 80) {
    const fits = draft.current.players
      .map((player) => ({ player, slots: eligibleSlotsFor(player, draft) }))
      .filter((fit) => fit.slots.length > 0)
      .sort((a, b) => b.player.overall - a.player.overall)
    draft = pickPlayer(draft, fits[0].player, fits[0].slots[0])
  }
  return draft
}

interface HostProps {
  initial: DraftState
  shell: boolean
  paid?: boolean
  encyclopedia?: boolean
  clock?: string | null
  autoDoneOnComplete?: boolean
  onChange?: (draft: DraftState) => void
  onDone?: (draft?: DraftState) => void
  onUpsell?: (surface: string) => void
  onTracePick?: (playerIndex: number, slotIndex: number, stage: string) => void
  onTraceReroll?: (stage: string) => void
  inDialog?: boolean
}

// The screen with the draft in a state of its own, as App holds it, inside the page of the shell.
function Host({ initial, shell, paid = false, onChange, onDone = () => {}, ...rest }: HostProps) {
  const [draft, setDraft] = useState(initial)
  return (
    <AuthCtx.Provider value={authValue(paid)}>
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
            {...rest}
          />
        </div>
      </AppShellProvider>
    </AuthCtx.Provider>
  )
}

// The label of a slot as the screen writes it ("CB 1" in English).
const label = (index: number) => F433.slots[index].label.replace(F433.slots[index].pos, posLabel(F433.slots[index].pos))
const tray = () => document.querySelector<HTMLElement>('.app-bottombar.draft-tray')!
const sticker = (player: Player) => [...document.querySelectorAll<HTMLButtonElement>('button.sticker')]
  .find((button) => button.querySelector('.sticker-name')?.textContent === player.name)!
// A player of the squad on the table with that many slots to choose from.
const playerWithSlots = (draft: DraftState, count: number) =>
  draft.current.players.find((player) => eligibleSlotsFor(player, draft).length === count)!

beforeEach(() => {
  setLang('en')
  mocks.sheetOpen.mockClear()
  mocks.impact.mockClear()
})

describe('XI draft in the app shell: the tray', () => {
  it('shows the squad on a pitch map in a bar fixed to the bottom, with the count, the name and the formation', () => {
    const draft = draftWith(3)
    render(<Host initial={draft} shell />)

    expect(document.querySelectorAll('.app-bottombar')).toHaveLength(1)
    expect(tray().querySelector('.draft-tray-count')?.textContent).toBe('3/11')
    expect(tray().querySelector('.draft-tray-team')?.textContent).toBe('TEST XI')
    expect(tray().querySelector('.draft-tray-formation')?.textContent).toBe('4-3-3')

    // The pitch: one slot per position, the signed ones with the name and the overall.
    const pitch = within(tray()).getByRole('group', { name: 'Line-up' })
    expect(pitch.querySelectorAll('.pitch-slot')).toHaveLength(11)
    expect(pitch.querySelectorAll('.pitch-slot.is-filled')).toHaveLength(3)
    draft.picks.forEach((pick, index) => {
      if (!pick) return
      const slot = within(pitch).getByRole('img', { name: `${label(index)}: ${pick.name}` })
      expect(slot.querySelector('.pitch-slot-mark')?.textContent).toBe(String(pick.overall))
    })
    // A slot restored with the draft does not pop.
    expect(pitch.querySelector('.is-fresh')).toBeNull()

    // The average the dock showed.
    const average = Math.round(draft.picks.filter(Boolean).reduce((sum, pick) => sum + pick!.overall, 0) / 3)
    expect(tray().querySelector('.draft-tray-avg')?.textContent).toBe(`avg ${average}`)

    // The tray took the place of the dock and of the list of the XI being built.
    expect(document.querySelector('.draft-dock')).toBeNull()
    expect(document.querySelector('.lineup-panel')).toBeNull()
    expect(document.querySelector('.draft-screen')?.classList.contains('has-tray')).toBe(true)
    // The ad keeps its place: the last block of the page, after the album.
    const page = [...document.querySelector('.draft-screen')!.children].map((node) => node.className)
    expect(page.slice(0, 2)).toEqual(['draft-controls', 'draft-main'])
  })

  it('hides the overall and the average in the encyclopedia mode', () => {
    render(<Host initial={draftWith(3)} shell encyclopedia />)
    expect(tray().querySelector('.draft-tray-avg')).toBeNull()
    const marks = [...tray().querySelectorAll('.pitch-slot.is-filled .pitch-slot-mark')]
    expect(marks).toHaveLength(3)
    expect(marks.every((mark) => mark.textContent === '')).toBe(true)
  })

  it('keeps the buttons of the draw at the top of the page: the re-roll and the member perk', () => {
    const draft = draftWith(0)
    const onChange = vi.fn()
    const onUpsell = vi.fn()
    const onTraceReroll = vi.fn()
    render(<Host initial={draft} shell onChange={onChange} onUpsell={onUpsell} onTraceReroll={onTraceReroll} />)

    const actions = document.querySelector<HTMLElement>('.draft-controls .draft-shell-actions')!
    expect(tray().contains(actions)).toBe(false)
    const reroll = within(actions).getByRole('button', { name: `Re-roll (${draft.rerolls})` })
    fireEvent.click(reroll)
    expect(onTraceReroll).toHaveBeenCalledExactlyOnceWith('draft')
    expect(onChange.mock.calls[0][0].rerolls).toBe(draft.rerolls - 1)
    // A re-roll signs nobody: no tap of the phone.
    expect(mocks.impact).not.toHaveBeenCalled()

    fireEvent.click(within(actions).getByRole('button', { name: /\+1 re-roll/ }))
    expect(onUpsell).toHaveBeenCalledWith('draft', undefined)
  })

  it('shows the room clock in the tray, also with the pitch folded away', () => {
    render(<Host initial={draftWith(2)} shell clock="2:10" autoDoneOnComplete />)
    expect(tray().querySelector('.draft-tray-clock')?.textContent).toBe('⏱ 2:10')
    fireEvent.click(within(tray()).getByRole('button', { name: 'Fold the pitch away' }))
    expect(tray().querySelector('.draft-tray-clock')?.textContent).toBe('⏱ 2:10')
  })

  it('folds the pitch away and brings it back, the count staying in view', () => {
    render(<Host initial={draftWith(4)} shell />)
    const toggle = within(tray()).getByRole('button', { name: 'Fold the pitch away' })
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    const pitch = document.getElementById(toggle.getAttribute('aria-controls')!)!
    expect(pitch.hidden).toBe(false)

    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(toggle.getAttribute('aria-label')).toBe('Show the pitch')
    expect(pitch.hidden).toBe(true)
    expect(tray().querySelector('.pitch-map')).toBeNull()
    expect(tray().querySelector('.draft-tray-count')?.textContent).toBe('4/11')

    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(tray().querySelectorAll('.pitch-slot')).toHaveLength(11)
  })

  it('shows the finished XI as a list, and starts the season from the tray', () => {
    const draft = draftWith(11)
    expect(isDraftDone(draft)).toBe(true)
    const onDone = vi.fn()
    render(<Host initial={draft} shell onDone={onDone} onUpsell={vi.fn()} />)

    expect(tray().querySelector('.draft-tray-count')?.textContent).toBe('11/11')
    expect(document.querySelectorAll('.lineup-panel .slot-row')).toHaveLength(11)
    expect(document.querySelectorAll('.lineup-panel .slot-rating')).toHaveLength(11)
    expect(document.querySelector('.album-page')).toBeNull()
    // Nothing left to draw.
    expect(document.querySelector('.draft-shell-actions')).toBeNull()

    const start = within(tray()).getByRole('button', { name: 'Start the season →' })
    // The button stays with the pitch folded away.
    fireEvent.click(within(tray()).getByRole('button', { name: 'Fold the pitch away' }))
    expect(tray().contains(start)).toBe(true)
    fireEvent.click(start)
    expect(onDone).toHaveBeenCalledExactlyOnceWith(draft)
  })

  it('has no start button where the room confirms the XI by itself', () => {
    render(<Host initial={draftWith(11)} shell autoDoneOnComplete />)
    expect(tray().querySelector('.draft-start')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Start the season →' })).toBeNull()
  })
})

describe('XI draft in the app shell: a signing', () => {
  it('signs a player with one slot at once: the phone taps, the slot fills and pops', () => {
    const draft = draftWith(0)
    const keeper = playerWithSlots(draft, 1)
    const [slotIndex] = eligibleSlotsFor(keeper, draft)
    const onChange = vi.fn()
    const onTracePick = vi.fn()
    render(<Host initial={draft} shell onChange={onChange} onTracePick={onTracePick} />)

    fireEvent.click(sticker(keeper))
    expect(onChange).toHaveBeenCalledOnce()
    expect(onTracePick).toHaveBeenCalledExactlyOnceWith(draft.current.players.indexOf(keeper), slotIndex, 'draft')
    expect(mocks.impact).toHaveBeenCalledExactlyOnceWith('MEDIUM')
    expect(mocks.sheetOpen).not.toHaveBeenCalled()
    expect(screen.queryByRole('dialog')).toBeNull()

    expect(tray().querySelector('.draft-tray-count')?.textContent).toBe('1/11')
    const filled = within(tray()).getByRole('img', { name: `${label(slotIndex)}: ${keeper.name}` })
    expect(filled.classList.contains('is-fresh')).toBe(true)
    expect(tray().querySelectorAll('.is-fresh')).toHaveLength(1)
  })

  it('asks the position in a sheet: one button per slot that takes the player', () => {
    const draft = draftWith(0)
    const player = playerWithSlots(draft, 2)
    const slots = eligibleSlotsFor(player, draft)
    const onChange = vi.fn()
    const onTracePick = vi.fn()
    render(<Host initial={draft} shell onChange={onChange} onTracePick={onTracePick} />)

    fireEvent.click(sticker(player))
    const sheet = screen.getByRole('dialog', { name: `Where does ${player.name} play?` })
    expect(sheet.classList.contains('overlay-sheet-panel')).toBe(true)
    expect(sheet.classList.contains('draft-position-sheet')).toBe(true)
    expect(document.querySelector('.choice-box')).toBeNull()
    expect(mocks.sheetOpen).toHaveBeenCalledExactlyOnceWith('draft_position', 'draft')
    expect([...sheet.querySelectorAll('.draft-position-slots button')].map((button) => button.textContent))
      .toEqual(slots.map(label))
    // Nothing is signed until the slot is chosen.
    expect(onChange).not.toHaveBeenCalled()
    expect(mocks.impact).not.toHaveBeenCalled()

    fireEvent.click(within(sheet).getByRole('button', { name: label(slots[1]) }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(onChange).toHaveBeenCalledOnce()
    expect(onChange.mock.calls[0][0].picks[slots[1]]?.name).toBe(player.name)
    expect(onChange.mock.calls[0][0].picks[slots[0]]).toBeNull()
    expect(onTracePick).toHaveBeenCalledExactlyOnceWith(draft.current.players.indexOf(player), slots[1], 'draft')
    expect(mocks.impact).toHaveBeenCalledExactlyOnceWith('MEDIUM')
    expect(within(tray()).getByRole('img', { name: `${label(slots[1])}: ${player.name}` })).toBeTruthy()
  })

  it('closes the sheet without a signing: its button, Escape and the Android back', () => {
    const draft = draftWith(0)
    const player = playerWithSlots(draft, 2)
    const onChange = vi.fn()
    render(<Host initial={draft} shell onChange={onChange} />)
    const open = () => {
      fireEvent.click(sticker(player))
      return screen.getByRole('dialog')
    }

    fireEvent.click(within(open()).getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('dialog')).toBeNull()

    fireEvent.keyDown(open(), { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()

    open()
    const back = new Event(NATIVE_BACK_REQUEST, { cancelable: true })
    act(() => { window.dispatchEvent(back) })
    expect(back.defaultPrevented).toBe(true)
    expect(screen.queryByRole('dialog')).toBeNull()

    expect(mocks.sheetOpen).toHaveBeenCalledTimes(3)
    expect(onChange).not.toHaveBeenCalled()
    expect(mocks.impact).not.toHaveBeenCalled()
    expect(tray().querySelector('.draft-tray-count')?.textContent).toBe('0/11')
  })

  it('taps the phone on every signing of the roster draft too', () => {
    const roster = startRosterDraft(POOLS.english(), mulberry32(7), 3)
    const player = roster.current.players.find((candidate) => canSign(roster, candidate, roster.current.id))!
    const onChange = vi.fn()
    const view = (shell: boolean) => render(
      <AuthCtx.Provider value={authValue()}>
        <AppShellProvider value={shell}>
          <RosterDraft draft={roster} teamName="TEST XI" encyclopedia={false} onChange={onChange} onDone={() => {}} />
        </AppShellProvider>
      </AuthCtx.Provider>,
    )

    const inShell = view(true)
    fireEvent.click(sticker(player))
    expect(onChange).toHaveBeenCalledOnce()
    expect(mocks.impact).toHaveBeenCalledExactlyOnceWith('MEDIUM')
    // The roster draft keeps its dock: the tray is the XI draft's.
    expect(document.querySelector('.draft-dock')).not.toBeNull()
    expect(document.querySelector('.app-bottombar')).toBeNull()
    inShell.unmount()

    mocks.impact.mockClear()
    view(false)
    fireEvent.click(sticker(player))
    expect(onChange).toHaveBeenCalledTimes(2)
    expect(mocks.impact).not.toHaveBeenCalled()
  })
})

describe('XI draft inside a dialog, in the app shell (the World Cup call-up of a long season)', () => {
  it('keeps the dock, the list and its own dialog: no tray fixed over the dialog that holds it', () => {
    const draft = draftWith(3)
    render(<Host initial={draft} shell inDialog />)
    expect(document.querySelector('.app-bottombar')).toBeNull()
    expect(document.querySelector('.draft-screen')?.classList.contains('has-tray')).toBe(false)
    expect(document.querySelector('.draft-dock')).not.toBeNull()
    expect(document.querySelectorAll('.lineup-panel .slot-row')).toHaveLength(11)

    fireEvent.click(sticker(playerWithSlots(draft, 2)))
    expect(document.querySelector('.choice-overlay .choice-box')).not.toBeNull()
    expect(document.querySelector('.overlay-sheet')).toBeNull()
    expect(mocks.sheetOpen).not.toHaveBeenCalled()

    // It is still the app: a signing taps the phone.
    fireEvent.click(document.querySelector<HTMLButtonElement>('.choice-box .slots .btn')!)
    expect(mocks.impact).toHaveBeenCalledTimes(1)
    expect(document.querySelectorAll('.lineup-panel .slot-name:not(.empty)')).toHaveLength(4)
  })
})

describe('XI draft outside the app shell', () => {
  it('keeps the dock, the list of the XI and the buttons where they were, with no tray', () => {
    const draft = draftWith(3)
    render(<Host initial={draft} shell={false} clock="2:10" onUpsell={vi.fn()} />)

    expect(document.querySelector('.app-bottombar')).toBeNull()
    expect(document.querySelector('.draft-tray-head')).toBeNull()
    expect(document.querySelector('.pitch-map')).toBeNull()
    expect(document.querySelector('.draft-shell-actions')).toBeNull()
    expect(document.querySelector('.draft-screen')?.className).toBe('draft-layout draft-screen')

    const dock = document.querySelector<HTMLElement>('.draft-controls .draft-dock')!
    expect(dock.querySelector('.draft-dock-count')?.textContent).toBe('3/11')
    expect(dock.querySelector('.draft-dock-clock')?.textContent).toBe('⏱ 2:10')
    expect(within(dock).getByRole('button', { name: `Re-roll (${draft.rerolls})` })).toBeTruthy()
    expect(within(dock).getByRole('button', { name: /\+1 re-roll/ })).toBeTruthy()

    // The XI being built is the list.
    expect(document.querySelectorAll('.lineup-panel .slot-row')).toHaveLength(11)
    expect(document.querySelectorAll('.lineup-panel .slot-name.empty')).toHaveLength(8)
  })

  it('asks the position in the dialog of the page, and taps no phone', () => {
    const draft = draftWith(0)
    const player = playerWithSlots(draft, 2)
    const slots = eligibleSlotsFor(player, draft)
    const onChange = vi.fn()
    render(<Host initial={draft} shell={false} onChange={onChange} />)

    fireEvent.click(sticker(player))
    const dialog = screen.getByRole('dialog', { name: 'Choose player position' })
    expect(document.querySelector('.choice-overlay .choice-box')?.contains(dialog.querySelector('h4'))).toBe(true)
    expect(document.querySelector('.overlay-sheet')).toBeNull()
    expect(dialog.querySelector('h4')?.textContent).toBe(`Where does ${player.name} play?`)
    expect([...dialog.querySelectorAll('.slots button.btn.mini')].map((button) => button.textContent))
      .toEqual(slots.map(label))
    expect(mocks.sheetOpen).not.toHaveBeenCalled()

    fireEvent.click(within(dialog).getByRole('button', { name: label(slots[0]) }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(onChange.mock.calls[0][0].picks[slots[0]]?.name).toBe(player.name)
    expect(mocks.impact).not.toHaveBeenCalled()
  })

  it('starts the season from the dock when the XI is complete', () => {
    const draft = draftWith(11)
    const onDone = vi.fn()
    render(<Host initial={draft} shell={false} onDone={onDone} />)
    const dock = document.querySelector<HTMLElement>('.draft-dock')!
    fireEvent.click(within(dock).getByRole('button', { name: 'Start the season →' }))
    expect(onDone).toHaveBeenCalledExactlyOnceWith(draft)
  })
})

describe('DraftShell.css', () => {
  const css = readFileSync(resolve(__dirname, '../src/screens/DraftShell.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')

  it('styles nothing with the shell off: every rule hangs on the shell', () => {
    const selectors = [...css.matchAll(/(^|[{}])\s*([^{}@]+?)\s*\{/g)]
      .flatMap((match) => match[2].split(','))
      .map((selector) => selector.trim())
      .filter(Boolean)
    expect(selectors.length).toBeGreaterThan(20)
    for (const selector of selectors) {
      expect(selector, selector).toMatch(/\.app\.app-shell-on|^html\.app-shell /)
    }
  })

  it('leaves the ad unit alone and keeps the roster draft out of the tray layout', () => {
    expect(css).not.toContain('insert-draft')
    // The layout rules are the XI draft's: the roster draft keeps its dock and its space for it.
    for (const rule of css.match(/[^{}]*\.draft-layout[^{}]*\{/g) ?? []) {
      for (const selector of rule.replace('{', '').split(',')) expect(selector).toContain('.has-tray')
    }
  })
})
