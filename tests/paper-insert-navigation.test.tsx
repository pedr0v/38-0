// @vitest-environment jsdom
import './dom-setup'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { AD_SLOTS } from '../src/ads'
import type { AuthValue } from '../src/authContext'
import type { DraftState } from '../src/engine/draft'
import { FORMATIONS } from '../src/engine/formations'
import { setLang } from '../src/i18n'
import { saveDraftSnapshot, saveGame, type DraftSnapshot, type SaveData } from '../src/persistence'

const insertHarness = vi.hoisted(() => ({ mounts: 0 }))

vi.mock('../src/components/PaperInsert', async () => {
  const React = await import('react')
  const { openBenefits } = await import('../src/adblock')
  return {
    PaperInsert: ({ slot, className }: { slot: string; className?: string }) => {
      const [instance] = React.useState(() => ++insertHarness.mounts)
      return React.createElement(
        'div',
        {
          'data-testid': 'paper-insert',
          'data-instance': instance,
          'data-slot': slot,
          'data-class-name': className,
        },
        React.createElement('button', { type: 'button', onClick: () => openBenefits('filled_ad') }, "Don't want to see ads? Become a member"),
      )
    },
  }
})

// Continuing a saved campaign makes App preload the league squad pool, and that dynamic JSON import
// resolves AFTER this file's environment is torn down — Vitest reports it as an unhandled rejection
// and fails the whole run even though every test passes. This file only cares whether the FOOTER slot
// renders per screen, so the pool loader is stubbed out entirely.
vi.mock('../src/data/squads', () => ({
  loadPool: async () => [],
  loadChampionsPool: async () => [],
  getPool: () => [],
  getChampionsPool: () => [],
}))

// Stubbed for the same reason as Multiplayer below: this file never exercises the Season itself.
vi.mock('../src/screens/Season', async () => {
  const React = await import('react')
  return {
    Season: () => React.createElement('div', { 'data-testid': 'season-screen-stub' }, 'Season'),
  }
})

vi.mock('../src/screens/Multiplayer', async () => {
  const React = await import('react')
  return {
    Multiplayer: ({ onRoomViewActiveChange }: { onRoomViewActiveChange?: (active: boolean) => void }) => React.createElement(
      'div',
      { 'data-testid': 'multiplayer-screen-stub' },
      React.createElement('button', { onClick: () => onRoomViewActiveChange?.(true) }, 'Enter test room'),
      React.createElement('button', { onClick: () => onRoomViewActiveChange?.(false) }, 'Leave test room'),
    ),
  }
})

function authValue(): AuthValue {
  return {
    ready: true,
    session: null,
    userId: null,
    email: null,
    isRegistered: false,
    paid: false,
    renewsAt: null,
    paidUntil: null,
    provider: null,
    subscriptionActive: false,
    discordId: null,
    displayName: null,
    displayNameChangedAt: null,
    cloudEnabled: false,
    wakeAuth: () => {},
    signInWithEmail: async () => ({ ok: false }),
    verifyEmailCode: async () => ({ ok: false }),
    signInWithGoogle: async () => ({ ok: false }),
    signInWithApple: async () => ({ ok: false }),
    signOut: async () => {},
    deleteAccount: async () => ({ ok: false }),
    refreshProfile: async () => false,
    updateDisplayName: async () => ({ ok: false }),
  } as unknown as AuthValue
}

function savedCampaign(): SaveData {
  const userTeam: SaveData['userTeam'] = {
    id: 'user', name: 'Test XI', shortName: 'XI', colors: { primary: '#111111', secondary: '#eeeeee' },
    ratings: { def: 80, mid: 80, atk: 80, overall: 80 }, mods: { own: 1, opp: 1 }, form: 0, isUser: true,
  }
  const userXI: SaveData['userXI'] = [{ pos: 'GOL', name: 'Keeper', overall: 80 }]
  const opponent = { ...userTeam, id: 'opponent', name: 'Opponent', shortName: 'OPP', isUser: false }
  return {
    config: {
      league: 'english', mode: 'roundRobin', formationId: '4-3-3', style: 'balanced',
      teamName: 'Test XI', encyclopedia: false, manager: false, stars: false,
    },
    season: {
      id: 1, mode: 'roundRobin', league: 'english', teams: [userTeam, opponent], xiByTeam: [userXI, userXI], playerForm: {},
      userIndex: 0, fixtures: [[{ home: 0, away: 1 }]], round: 0,
      table: [
        { team: 0, pts: 0, w: 0, d: 0, l: 0, gf: 0, ga: 0 },
        { team: 1, pts: 0, w: 0, d: 0, l: 0, gf: 0, ga: 0 },
      ],
      history: [], phase: 'league', goals: {}, assists: {},
    },
    picks: [], userXI, userTeam, savedAt: 'now',
  }
}

function resumableDraft(): DraftSnapshot {
  const squad = {
    id: 'draft-squad', year: 2026, club: 'Draft Club', shortName: 'DRF', title: 'Champion',
    titleType: 'guest' as const, colors: { primary: '#111111', secondary: '#eeeeee' }, curiosity: 'A test squad',
    players: [{
      name: 'Universal Player', pos: ['GOL', 'LD', 'ZAG', 'LE', 'VOL', 'MEI', 'PD', 'PE', 'CA'] as const,
      overall: 80, facts: { role: 'titular' as const },
    }],
  }
  const formation = FORMATIONS[0]
  const draft = {
    formation,
    pots: [[squad]],
    potPos: [0],
    potSchedule: new Array(formation.slots.length).fill(0),
    pot: 0,
    stars: true,
    current: squad,
    rerolls: 3,
    rerollsTotal: 3,
    adGated: 0,
    picks: new Array(formation.slots.length).fill(null),
    skipped: [],
  } as unknown as DraftState
  return {
    config: {
      league: 'english', mode: 'roundRobin', formationId: formation.id, style: 'balanced',
      teamName: 'Test XI', encyclopedia: false, manager: false, stars: true,
    },
    draft,
    rosterDraft: null,
  }
}

afterEach(async () => {
  // The real App asks for lazy chunks as it renders (the screens, the squad pools). One still in flight
  // when the file ends makes vitest exit 1 with every test green (EnvironmentTeardownError). So:
  // unmount, when nothing can ask for another chunk, and wait for the imports in flight.
  cleanup()
  await vi.dynamicImportSettled()
  insertHarness.mounts = 0
  history.replaceState(null, '', '/')
})

// The trophy room lives in the ≡ menu of the header.
async function openTrophiesFromMenu() {
  fireEvent.click(await screen.findByRole('button', { name: 'Open menu' }))
  fireEvent.click(within(await screen.findByRole('dialog', { name: 'Menu' })).getByRole('button', { name: 'Trophies' }))
}

function queryPaperInsertWithClass(className: string): HTMLElement | null {
  return screen.queryAllByTestId('paper-insert')
    .find((node) => node.getAttribute('data-class-name') === className)
    ?? null
}

function paperInsertWithClass(className: string): HTMLElement {
  const insert = queryPaperInsertWithClass(className)
  if (!insert) throw new Error(`Missing PaperInsert with class ${className}`)
  return insert
}

it('remounts the footer unit when genuine screen navigation changes the screen', async () => {
  localStorage.clear()
  setLang('en')
  history.replaceState(null, '', '/ranking')
  const [{ default: App }, { AuthCtx }] = await Promise.all([
    import('../src/App'),
    import('../src/authContext'),
  ])

  render(
    <AuthCtx.Provider value={authValue()}>
      <App />
    </AuthCtx.Provider>,
  )

  await screen.findByTestId('paper-insert')
  const first = paperInsertWithClass('insert-footer')
  const firstInstance = first.getAttribute('data-instance')
  await openTrophiesFromMenu()

  await waitFor(() => expect(location.pathname).toBe('/trophies'))
  expect(queryPaperInsertWithClass('insert-footer')).toBeNull()

  fireEvent.click(await screen.findByRole('button', { name: '← back' }))
  await waitFor(() => expect(location.pathname).toBe('/ranking'))
  await waitFor(() => expect(paperInsertWithClass('insert-footer').getAttribute('data-instance')).not.toBe(firstInstance))
})

it('does not render the footer unit on season or trophies', async () => {
  localStorage.clear()
  setLang('en')
  expect(saveGame(savedCampaign())).toBe(true)
  history.replaceState(null, '', '/')
  const [{ default: App }, { AuthCtx }] = await Promise.all([
    import('../src/App'),
    import('../src/authContext'),
  ])

  render(
    <AuthCtx.Provider value={authValue()}>
      <App />
    </AuthCtx.Provider>,
  )

  fireEvent.click((await screen.findAllByRole('button', { name: /Continue/i }))[0])
  expect(await screen.findByTestId('season-screen-stub')).toBeTruthy()
  expect(queryPaperInsertWithClass('insert-footer')).toBeNull()

  await openTrophiesFromMenu()
  expect(await screen.findByRole('heading', { name: 'Trophy Room' })).toBeTruthy()
  expect(queryPaperInsertWithClass('insert-footer')).toBeNull()
})

it('renders the Draft in-content unit without a footer unit', async () => {
  localStorage.clear()
  setLang('en')
  expect(saveDraftSnapshot(resumableDraft())).toBe(true)
  history.replaceState(null, '', '/play')
  const [{ default: App }, { AuthCtx }] = await Promise.all([
    import('../src/App'),
    import('../src/authContext'),
  ])

  render(
    <AuthCtx.Provider value={authValue()}>
      <App />
    </AuthCtx.Provider>,
  )

  await waitFor(() => expect(queryPaperInsertWithClass('insert-draft')).toBeTruthy())
  expect(paperInsertWithClass('insert-draft').getAttribute('data-slot')).toBe(AD_SLOTS.draft)
  expect(queryPaperInsertWithClass('insert-footer')).toBeNull()
})

it('opens the no-ads offer in place from the quiet filled-unit line, and the full page from it', async () => {
  localStorage.clear()
  setLang('en')
  history.replaceState(null, '', '/ranking')
  const [{ default: App }, { AuthCtx }] = await Promise.all([
    import('../src/App'),
    import('../src/authContext'),
  ])

  render(
    <AuthCtx.Provider value={authValue()}>
      <App />
    </AuthCtx.Provider>,
  )

  fireEvent.click(await screen.findByRole('button', { name: "Don't want to see ads? Become a member" }))
  // The event detail reaches the offer: an ad click opens the no-ads offer over the same screen.
  const offer = await screen.findByRole('dialog', { name: 'Zero ads. Just the game.' })
  expect(location.pathname).toBe('/ranking')
  expect(offer.querySelector('[data-offer-variant]')?.getAttribute('data-offer-variant')).toBe('no_ads')

  // "See all plans" opens the full page with the same surface.
  fireEvent.click(screen.getByRole('button', { name: 'See all plans →' }))
  await waitFor(() => expect(location.pathname).toBe('/benefits'))
  expect(screen.queryByRole('dialog', { name: 'Zero ads. Just the game.' })).toBeNull()
  expect(screen.queryByTestId('paper-insert')).toBeNull()
  const page = await waitFor(() => {
    const node = document.querySelector('.benefits-page')
    if (!node) throw new Error('Benefits page is not mounted yet')
    return node
  })
  expect(page.getAttribute('data-offer-variant')).toBe('no_ads')
  expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Zero ads.Just the game.')
})

it('opens the membership page, not the in-place offer, for a generic surface', async () => {
  localStorage.clear()
  setLang('en')
  history.replaceState(null, '', '/ranking')
  const [{ default: App }, { AuthCtx }, { openBenefits }] = await Promise.all([
    import('../src/App'),
    import('../src/authContext'),
    import('../src/adblock'),
  ])

  render(
    <AuthCtx.Provider value={authValue()}>
      <App />
    </AuthCtx.Provider>,
  )

  await screen.findByTestId('paper-insert')
  act(() => openBenefits('header'))
  await waitFor(() => expect(location.pathname).toBe('/benefits'))
  expect(document.querySelector('.member-offer')).toBeNull()
  await waitFor(() => expect(document.querySelector('.benefits-page')?.getAttribute('data-offer-variant')).toBe('default'))
})

it('passes the surface in the event detail to the in-place offer', async () => {
  localStorage.clear()
  setLang('en')
  history.replaceState(null, '', '/ranking')
  const [{ default: App }, { AuthCtx }, { openBenefits }] = await Promise.all([
    import('../src/App'),
    import('../src/authContext'),
    import('../src/adblock'),
  ])

  render(
    <AuthCtx.Provider value={authValue()}>
      <App />
    </AuthCtx.Provider>,
  )

  await screen.findByTestId('paper-insert')
  act(() => openBenefits('multiplayer_private_room'))
  const variant = () => document.querySelector('.member-offer [data-offer-variant]')?.getAttribute('data-offer-variant')
  await waitFor(() => expect(variant()).toBe('private_room'))
  expect(location.pathname).toBe('/ranking')

  // A click handler can pass its event object. It is not a surface, so the filled-unit default applies.
  act(() => (openBenefits as (value?: unknown) => void)(new MouseEvent('click')))
  await waitFor(() => expect(variant()).toBe('no_ads'))

  // "Not now" closes the offer and keeps the player on the same screen.
  fireEvent.click(screen.getByRole('button', { name: 'Not now' }))
  await waitFor(() => expect(document.querySelector('.member-offer')).toBeNull())
  expect(location.pathname).toBe('/ranking')
})

it.each([
  ['/benefits', 'Benefits paywall'],
  ['/admin/members', 'owner-only Admin'],
])('does not mount a real footer unit on the %s screen (%s)', async (path) => {
  localStorage.clear()
  setLang('en')
  history.replaceState(null, '', path)
  const [{ default: App }, { AuthCtx }] = await Promise.all([
    import('../src/App'),
    import('../src/authContext'),
  ])

  const { container } = render(
    <AuthCtx.Provider value={authValue()}>
      <App />
    </AuthCtx.Provider>,
  )

  await waitFor(() => expect(container.querySelector('.site-footer')).toBeTruthy())
  expect(screen.queryByTestId('paper-insert')).toBeNull()
})

it('keeps the footer unit off Multiplayer, which carries its own lobby and room slots', async () => {
  localStorage.clear()
  setLang('en')
  history.replaceState(null, '', '/multi')
  const [{ default: App }, { AuthCtx }] = await Promise.all([
    import('../src/App'),
    import('../src/authContext'),
  ])

  const { container } = render(
    <AuthCtx.Provider value={authValue()}>
      <App />
    </AuthCtx.Provider>,
  )

  expect(await screen.findByTestId('multiplayer-screen-stub')).toBeTruthy()
  await waitFor(() => expect(container.querySelector('.site-footer')).toBeTruthy())
  // Ranking proves that the footer unit loads; the way back to Multiplayer must drop it again.
  const openFromMenu = async (name: string) => {
    fireEvent.click(await screen.findByRole('button', { name: 'Open menu' }))
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Menu' })).getByRole('button', { name }))
  }
  await openFromMenu('Ranking')
  await waitFor(() => expect(location.pathname).toBe('/ranking'))
  await waitFor(() => expect(queryPaperInsertWithClass('insert-footer')).toBeTruthy())
  await openFromMenu('Multiplayer')
  await waitFor(() => expect(location.pathname).toBe('/multi'))
  expect(await screen.findByTestId('multiplayer-screen-stub')).toBeTruthy()
  expect(queryPaperInsertWithClass('insert-footer')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Enter test room' }))
  expect(queryPaperInsertWithClass('insert-footer')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Leave test room' }))
  expect(queryPaperInsertWithClass('insert-footer')).toBeNull()
})
