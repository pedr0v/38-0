// @vitest-environment jsdom
//
// The XI draft beside the side rail of a desktop (desktop rework D2): the tray is a card in a column
// of its own at the right of the album (AppBottomBar `is-docked`), the pitch is always open, the
// mouse on a sticker lights the slots that take him, and the hint of the swap speaks of a mouse.
// The ad of the draft is the last block of that column, level with the end of the album, and a
// screen that hosts the draft under its own head (a room) has the column drawn in a node it gives.
// The phone shell and the page without the shell are covered by tests/app-shell-draft.test.tsx.
import './dom-setup'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fireEvent, render, within } from '@testing-library/react'
import { useState } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AppShellProvider } from '../src/appShell'
import { AuthCtx, type AuthValue } from '../src/authContext'
import type { Player } from '../src/data/types'
import { eligibleSlotsFor, pickPlayer, potPicksFor, startDraft, type DraftState } from '../src/engine/draft'
import { mulberry32 } from '../src/engine/rng'
import { setLang } from '../src/i18n'
import { Draft } from '../src/screens/Draft'
import { createCssResolver } from './css-computed'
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

function Host({ initial, rail = true, allowSwap = true }: { initial: DraftState; rail?: boolean; allowSwap?: boolean }) {
  const [draft, setDraft] = useState(initial)
  return (
    <AuthCtx.Provider value={authValue()}>
      <AppShellProvider value rail={rail}>
        <div className={rail ? 'app app-shell-on app-shell-rail' : 'app app-shell-on'}>
          <Draft draft={draft} teamName="TEST XI" encyclopedia={false} onChange={setDraft} onDone={() => {}} allowSwap={allowSwap} />
        </div>
      </AppShellProvider>
    </AuthCtx.Provider>
  )
}

// A screen that hosts the draft under a head of its own, as a room does: the head and the draft at
// the left, and a node of its side column that the draft fills. `hosted` false keeps the node off
// the page, as it is in the render before the node exists.
function HostWithSide({ initial, rail = true, hosted = true }: { initial: DraftState; rail?: boolean; hosted?: boolean }) {
  const [draft, setDraft] = useState(initial)
  const [side, setSide] = useState<HTMLElement | null>(null)
  return (
    <AuthCtx.Provider value={authValue()}>
      <AppShellProvider value rail={rail}>
        <div className={rail ? 'app app-shell-on app-shell-rail' : 'app app-shell-on'}>
          <div className="host-cols">
            <div className="host-main">
              <h1>Room</h1>
              <Draft draft={draft} teamName="TEST XI" encyclopedia={false} onChange={setDraft} onDone={() => {}} allowSwap sideHost={rail ? side : undefined} />
            </div>
            {hosted && <div ref={setSide} className="host-side" />}
          </div>
        </div>
      </AppShellProvider>
    </AuthCtx.Provider>
  )
}

const tray = () => document.querySelector<HTMLElement>('.app-bottombar.draft-tray')!
const sticker = (player: Player) => [...document.querySelectorAll<HTMLButtonElement>('button.sticker')]
  .find((button) => button.querySelector('.sticker-name')?.textContent === player.name)!
// The slots lit on the pitch, by their index in the formation (the pitch draws them by rows).
const lit = () => [...tray().querySelectorAll('.pitch-slot.is-lit')].map((slot) => Number(slot.getAttribute('data-swap-slot'))).sort((a, b) => a - b)

const stylesheets = [
  'src/index.css', 'src/components/DraftAlbum.css', 'src/components/appShell/AppShell.css', 'src/screens/DraftShell.css',
].map((file) => readFileSync(resolve(__dirname, '..', file), 'utf8'))
const side = () => document.querySelector<HTMLElement>('.draft-side')!
const ad = () => document.querySelector<HTMLElement>('.insert-draft')!
// The blocks of a node, by their first class.
const blocks = (node: Element) => Array.from(node.children, (child) => child.classList[0])

beforeEach(() => {
  setLang('en')
})

describe('XI draft beside the side rail', () => {
  it('draws the tray as a docked card with the pitch always open and no fold button', () => {
    render(<Host initial={draftWith(3)} />)
    expect(document.querySelectorAll('.app-bottombar')).toHaveLength(1)
    expect(tray().classList.contains('is-docked')).toBe(true)
    expect(within(tray()).queryByRole('button', { name: 'Fold the pitch away' })).toBeNull()
    expect(tray().querySelector('.draft-tray-pitch')?.hasAttribute('hidden')).toBe(false)
    expect(tray().querySelectorAll('.pitch-slot')).toHaveLength(11)
    // Nothing fixed: the page keeps no room for a bar at the bottom.
    expect(document.documentElement.style.getPropertyValue('--shell-bottombar-h')).toBe('')
  })

  it('lights the slots of the sticker under the mouse, and of the one with the keyboard focus', () => {
    const draft = draftWith(2)
    render(<Host initial={draft} />)
    const player = draft.current.players.find((p) => eligibleSlotsFor(p, draft).length > 0)!
    expect(lit()).toEqual([])
    fireEvent.mouseEnter(sticker(player))
    expect(lit()).toEqual([...eligibleSlotsFor(player, draft)].sort((a, b) => a - b))
    fireEvent.mouseLeave(sticker(player))
    expect(lit()).toEqual([])
    fireEvent.focus(sticker(player))
    expect(lit().length).toBeGreaterThan(0)
    fireEvent.blur(sticker(player))
    expect(lit()).toEqual([])
  })

  it('lights nothing for a sticker that cannot be signed', () => {
    const draft = draftWith(3)
    render(<Host initial={draft} />)
    const blocked = draft.current.players.find((p) => eligibleSlotsFor(p, draft).length === 0)
    if (!blocked) return
    fireEvent.mouseEnter(sticker(blocked))
    expect(lit()).toEqual([])
  })

  it('tells how to move a player with a mouse', () => {
    render(<Host initial={draftWith(6)} />)
    expect(tray().querySelector('.pitch-map-hint')?.textContent).toBe('Drag a player to change his position.')
  })

  it('keeps the phone tray as it was in the phone shell: the fold button, no lit slots, the hint of a finger', () => {
    const draft = draftWith(6)
    render(<Host initial={draft} rail={false} />)
    expect(tray().classList.contains('is-docked')).toBe(false)
    expect(within(tray()).getByRole('button', { name: 'Fold the pitch away' })).toBeTruthy()
    expect(tray().querySelector('.pitch-map-hint')?.textContent).toBe('Hold and drag a player to change his position.')
    const player = draft.current.players.find((p) => eligibleSlotsFor(p, draft).length > 0)!
    fireEvent.mouseEnter(sticker(player))
    expect(tray().querySelector('.is-lit')).toBeNull()
  })

  it.each([1024, 1280, 1440])('lays the album and the side column out in two columns at %ipx, the tray sticky', (width) => {
    render(<Host initial={draftWith(3)} />)
    const resolver = createCssResolver(stylesheets, { width })
    const screen = document.querySelector('.draft-screen')!
    const declared = (element: Element, property: string) => resolver.winners(element).get(property)?.value
    expect(declared(screen, 'grid-template-columns')).toBe('minmax(0, 1fr) var(--shell-aside-w)')
    expect(declared(screen, 'grid-template-areas')?.replace(/\s+/g, ' ')).toBe("'controls controls' 'main side'")
    expect(declared(side(), 'grid-area')).toBe('side')
    expect(declared(tray(), 'position')).toBe('sticky')
    expect(declared(tray(), 'top')).toBe('var(--shell-aside-top)')
  })

  // The bar of a phone is fixed with `bottom: 0`. A sticky tray that kept it also held on to the
  // bottom of the window, inside the strip of the anchor ad, wherever its place was lower than the
  // window (the draft of a room at 1024 x 768, where it covered the re-roll button).
  it('never holds the tray to the bottom of the window', () => {
    render(<Host initial={draftWith(3)} />)
    const resolver = createCssResolver(stylesheets, { width: 1024 })
    const declared = (property: string) => resolver.winners(tray()).get(property)?.value
    expect(declared('position')).toBe('sticky')
    expect(declared('bottom')).toBe('auto')
    expect(declared('left')).toBe('auto')
    expect(declared('right')).toBe('auto')
  })

  it.each([3, 11])('draws the ad as the last block of the side column, under the track of the tray (%i signings)', (picks) => {
    render(<Host initial={draftWith(picks)} />)
    const screen = document.querySelector('.draft-screen')!
    // One ad, in the side column: the track of the tray, then the ad. Nothing of it is left in the album column.
    expect(document.querySelectorAll('.insert-draft')).toHaveLength(1)
    expect(blocks(side())).toEqual(['draft-side-track', 'ad-slot'])
    expect(side().lastElementChild).toBe(ad())
    expect(tray().parentElement?.className).toBe('draft-side-track')
    expect(side().parentElement).toBe(screen)
    expect(side().classList.contains('is-done')).toBe(picks === 11)
    const resolver = createCssResolver(stylesheets, { width: 1440 })
    const declared = (element: Element, property: string) => resolver.winners(element).get(property)?.value
    // The column is as tall as the album and the track takes what the ad leaves: the tray follows the
    // scroll inside the track, so it stops above the ad and never covers it.
    expect(declared(side(), 'display')).toBe('flex')
    expect(declared(side(), 'flex-direction')).toBe('column')
    expect(declared(side(), 'align-self')).toBe('stretch')
    expect(declared(tray().parentElement!, 'flex')).toBe('1 1 auto')
    // The ad never follows the scroll, and keeps the double margin over it.
    expect(declared(ad(), 'position')).not.toBe('sticky')
    expect(declared(ad(), 'position')).not.toBe('fixed')
    expect(declared(ad(), 'margin')).toBe('56px auto 24px')
  })

  it('puts the complete XI at the left and the tray with the start button at the right', () => {
    render(<Host initial={draftWith(11)} />)
    const screen = document.querySelector('.draft-screen')!
    expect(screen.classList.contains('is-done')).toBe(true)
    expect(within(tray()).getByRole('button', { name: /Start the season/ })).toBeTruthy()
    const resolver = createCssResolver(stylesheets, { width: 1280 })
    expect(resolver.winners(screen).get('grid-template-areas')?.value.replace(/\s+/g, ' ')).toBe("'controls controls' 'lineup side'")
    expect(resolver.winners(document.querySelector('.draft-main')!).get('display')?.value).toBe('none')
  })

  it('keeps the ad and the tray where they were in the phone shell: blocks of the draft screen, the ad first', () => {
    render(<Host initial={draftWith(3)} rail={false} />)
    const screen = document.querySelector('.draft-screen')!
    expect(document.querySelector('.draft-side')).toBeNull()
    expect(screen.classList.contains('has-side-host')).toBe(false)
    expect(blocks(screen).slice(-2)).toEqual(['ad-slot', 'app-bottombar'])
  })
})

describe('XI draft under the head of another screen, beside the side rail', () => {
  it('draws the side column in the node the screen gives, and the album alone in the draft', () => {
    const draft = draftWith(2)
    render(<HostWithSide initial={draft} />)
    const screen = document.querySelector('.draft-screen')!
    const host = document.querySelector('.host-side')!
    expect(screen.classList.contains('has-side-host')).toBe(true)
    expect(screen.querySelector('.draft-side, .draft-tray, .insert-draft')).toBeNull()
    expect(blocks(host)).toEqual(['draft-side'])
    expect(blocks(side())).toEqual(['draft-side-track', 'ad-slot'])
    expect(document.querySelectorAll('.app-bottombar')).toHaveLength(1)
    expect(document.querySelectorAll('.insert-draft')).toHaveLength(1)

    const resolver = createCssResolver(stylesheets, { width: 1280 })
    const declared = (element: Element, property: string) => resolver.winners(element).get(property)?.value
    // The draft is one column: its side column is the host's.
    expect(declared(screen, 'grid-template-columns')).toBe('minmax(0, 1fr)')
    expect(declared(screen, 'grid-template-areas')?.replace(/\s+/g, ' ')).toBe("'controls' 'main'")
    // Outside the draft screen the tray and the ad keep their look and their margins.
    expect(declared(tray(), 'position')).toBe('sticky')
    expect(declared(tray(), 'bottom')).toBe('auto')
    expect(declared(tray(), 'background')).toBe('var(--ink)')
    expect(declared(ad(), 'margin')).toBe('56px auto 24px')

    // The mouse on a sticker of the album still lights the pitch in the other column, and a click signs.
    const player = draft.current.players.find((p) => eligibleSlotsFor(p, draft).length === 1)!
    fireEvent.mouseEnter(sticker(player))
    expect(lit()).toEqual([...eligibleSlotsFor(player, draft)])
    fireEvent.click(sticker(player))
    expect(tray().querySelector('.draft-tray-count')?.textContent).toBe('3/11')
  })

  it('draws no side column while the node is not on the page, and never a second one in the draft', () => {
    render(<HostWithSide initial={draftWith(2)} hosted={false} />)
    const screen = document.querySelector('.draft-screen')!
    expect(screen.classList.contains('has-side-host')).toBe(true)
    expect(document.querySelector('.draft-side, .draft-tray, .insert-draft')).toBeNull()
    expect(screen.querySelector('.album-page')).not.toBeNull()
  })

  it('ignores the node in the phone shell: the tray is the fixed bar of the draft', () => {
    render(<HostWithSide initial={draftWith(2)} rail={false} />)
    const screen = document.querySelector('.draft-screen')!
    expect(document.querySelector('.host-side')?.childElementCount).toBe(0)
    expect(blocks(screen).slice(-2)).toEqual(['ad-slot', 'app-bottombar'])
    expect(tray().classList.contains('is-docked')).toBe(false)
  })
})
