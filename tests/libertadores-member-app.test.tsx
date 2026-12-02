// @vitest-environment jsdom
//
// The Libertadores is a member cup in solo play from the start of season 7 (src/entitlements.ts),
// and the lock is on the start of a NEW campaign only. On the real App, with a free player:
// - a draft of the Libertadores left in progress resumes, and a saved campaign opens, after the start;
// - "play again" at the end of that campaign is a new campaign: it opens the member offer under the
//   surface of the Libertadores, and starts nothing.
import './dom-setup'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AuthValue } from '../src/authContext'
import { closeSeason7, openSeason7 } from './season7'

vi.mock('../src/accountPlayerSnapshot', () => ({
  loadAccountPlayerSnapshot: vi.fn(async () => ({ profile: null, division: null, titles: null, passport: null })),
  forgetAccountPlayerSnapshots: vi.fn(),
}))
vi.mock('../src/components/PaperInsert', () => ({ PaperInsert: () => null }))
vi.mock('../src/screens/Multiplayer', () => ({ Multiplayer: () => null }))
// The season screen is not what is under test: a marker with the campaign on screen and its
// "play again" button, which the real screen shows at the end of a campaign.
vi.mock('../src/screens/Season', async () => {
  const React = await import('react')
  return {
    Season: ({ season, onRematch }: { season: { id: number; league: string }; onRematch: () => void }) =>
      React.createElement('div', { 'data-testid': 'season', 'data-league': season.league, 'data-season-id': String(season.id) },
        React.createElement('button', { type: 'button', onClick: onRematch }, 'play again')),
  }
})

import { AuthCtx } from '../src/authContext'
import { encodeChallenge, makeChallenge } from '../src/engine/challenge'
import { setLang } from '../src/i18n'
import { saveDraftSnapshot, saveGame, type SaveData } from '../src/persistence'
import type { GameConfig } from '../src/screens/Home'
import { setActiveStorageUser } from '../src/storageScope'
import { POOLS, startSeason } from './harness'

const LIBERTADORES: GameConfig = {
  league: 'libertadores', mode: 'libertadores', formationId: '4-3-3', style: 'balanced',
  teamName: 'Meu Esquadrão', encyclopedia: false, manager: false, stars: false, seed: 20261129,
}

function player(overrides: Partial<AuthValue> = {}): AuthValue {
  return {
    ready: true, paidResolved: true, membershipReady: true, session: null,
    userId: null, email: null, isRegistered: false,
    paid: false, renewsAt: null, paidUntil: null, patron: false, patronUntil: null,
    lifetimeMember: false, lifetimePatron: false, provider: null,
    subscriptionActive: false, subscriptionCanceled: false, discordId: null,
    displayName: null, displayNameChangedAt: null, favoriteClub: null, favoriteClubPrompted: true,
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
    setFavoriteClub: async () => ({ ok: true }),
    ...overrides,
  } as AuthValue
}

const MEMBER = 'member-1'
const member = () => player({ userId: MEMBER, email: 'membro@test.local', isRegistered: true, paid: true, displayName: 'Membro' })

async function renderApp(auth: AuthValue) {
  history.replaceState(null, '', '/play')
  const { default: App } = await import('../src/App')
  return render(<AuthCtx.Provider value={auth}><App /></AuthCtx.Provider>)
}

/** A Libertadores campaign in progress, in the shape the season autosave writes. */
function savedCampaign(scope: string | null) {
  const started = startSeason('libertadores', 'libertadores', POOLS.libertadores(), 7, 0)
  if (!started) throw new Error('could not draft an XI for the Libertadores')
  const season = started.s
  const save: SaveData = {
    config: LIBERTADORES, season, picks: [], userXI: season.xiByTeam[season.userIndex], userTeam: season.teams[season.userIndex], savedAt: 'now',
  }
  expect(saveGame(save, scope)).toBe(true)
}

let gtag: ReturnType<typeof vi.fn>
const ctaClicks = () => gtag.mock.calls.filter(([, name]) => name === 'membership_cta_clicked').map(([, , payload]) => ({ surface: payload.surface, mode: payload.mode }))
const seasonOnScreen = () => waitFor(() => screen.getByTestId('season'), { timeout: 20_000 })
// The offer is a lazy chunk; a rematch builds a season. Both land a few tasks after the click.
const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 300)) })

beforeEach(async () => {
  localStorage.clear()
  setLang('pt')
  gtag = vi.fn()
  ;(window as unknown as { gtag: unknown }).gtag = gtag
  // Season 7 has started: the Libertadores is a member cup in solo play.
  await openSeason7()
})

afterEach(() => {
  delete (window as unknown as { gtag?: unknown }).gtag
  history.replaceState(null, '', '/')
  setActiveStorageUser(null)
})

describe('a campaign started before the rule goes on to its end', () => {
  it('resumes the draft a free player left in progress', async () => {
    const { startDraftFlow } = await import('../src/gameFlow')
    const started = await startDraftFlow(LIBERTADORES, false)
    expect(saveDraftSnapshot({ config: LIBERTADORES, draft: started.draft, rosterDraft: started.rosterDraft }, null)).toBe(true)

    await renderApp(player())
    await waitFor(() => expect(document.querySelector('.draft-screen .album-page')).toBeTruthy(), { timeout: 20_000 })
    // The draft is on screen with its stickers: no offer over it, nothing sent to the membership.
    expect(document.querySelector('.album-page button.sticker')).toBeTruthy()
    expect(document.querySelector('.member-offer-body')).toBeNull()
    expect(ctaClicks()).toEqual([])
  }, 60_000)

  it('opens the saved campaign of a free player', async () => {
    savedCampaign(null)
    await renderApp(player())
    const season = await seasonOnScreen()
    expect(season.getAttribute('data-league')).toBe('libertadores')
    expect(document.querySelector('.member-offer-body')).toBeNull()
    expect(ctaClicks()).toEqual([])
  }, 60_000)
})

describe('"play again" is a new campaign', () => {
  it('opens the member offer of the Libertadores for a free player, and starts nothing', async () => {
    savedCampaign(null)
    await renderApp(player())
    const before = (await seasonOnScreen()).getAttribute('data-season-id')

    fireEvent.click(screen.getByRole('button', { name: 'play again' }))
    const offer = await waitFor(() => {
      const node = document.querySelector<HTMLElement>('.member-offer-body')
      if (!node) throw new Error('The member offer is not on screen yet')
      return node
    }, { timeout: 20_000 })
    expect(offer.getAttribute('data-offer-variant')).toBe('member_cups')
    expect(offer.querySelector('#member-offer-title')?.textContent).toContain('Libertadores, Copa Sul-Americana e Eurocopa')
    expect(offer.querySelector('#member-offer-title')?.textContent).toContain('liberadas pra jogar sozinho.')
    // The click is logged with the surface of the Libertadores and the competition.
    expect(ctaClicks()).toEqual([{ surface: 'solo_libertadores', mode: 'libertadores' }])
    await settle()
    // The campaign that ended is still the one on screen: no new season was built.
    expect(screen.getByTestId('season').getAttribute('data-season-id')).toBe(before)
  }, 60_000)

  it('starts the new campaign of a member', async () => {
    // The auth provider names the account whose storage is in use; this test stands in for it.
    setActiveStorageUser(MEMBER)
    savedCampaign(MEMBER)
    await renderApp(member())
    const before = (await seasonOnScreen()).getAttribute('data-season-id')
    fireEvent.click(screen.getByRole('button', { name: 'play again' }))
    await waitFor(() => expect(screen.getByTestId('season').getAttribute('data-season-id')).not.toBe(before), { timeout: 20_000 })
    expect(document.querySelector('.member-offer-body')).toBeNull()
    expect(ctaClicks()).toEqual([])
  }, 60_000)

  it('starts the new campaign of a free player until the start of season 7', async () => {
    await closeSeason7()
    savedCampaign(null)
    await renderApp(player())
    const before = (await seasonOnScreen()).getAttribute('data-season-id')
    fireEvent.click(screen.getByRole('button', { name: 'play again' }))
    await waitFor(() => expect(screen.getByTestId('season').getAttribute('data-season-id')).not.toBe(before), { timeout: 20_000 })
    expect(document.querySelector('.member-offer-body')).toBeNull()
    expect(ctaClicks()).toEqual([])
  }, 60_000)
})

describe('a challenge link of a Libertadores campaign is a new campaign too', () => {
  // App reads the challenge of the address when its module loads: a fresh module graph per link.
  async function openChallenge(auth: AuthValue, season7: 'open' | 'closed') {
    const token = encodeChallenge(makeChallenge({
      league: 'libertadores', mode: 'libertadores', seed: 20261129, stars: false,
      team: 'Rival XI', pts: 30, w: 9, d: 3, l: 1, gd: 14, pos: 0,
    }))
    history.replaceState(null, '', `/?challenge=${token}`)
    vi.resetModules()
    // The schedule and the language are module state: set them again in the new graph.
    await (season7 === 'open' ? openSeason7() : closeSeason7())
    const [{ default: App }, { AuthCtx: Ctx }, i18n] = await Promise.all([import('../src/App'), import('../src/authContext'), import('../src/i18n')])
    i18n.setLang('pt')
    render(<Ctx.Provider value={auth}><App /></Ctx.Provider>)
    const accept = await waitFor(() => {
      const button = document.querySelector<HTMLButtonElement>('button.btn.green.big')
      if (!button) throw new Error('The challenge is not on screen yet')
      return button
    }, { timeout: 20_000 })
    fireEvent.click(accept)
  }

  it('opens the member offer of the Libertadores for a free player, and no draft', async () => {
    await openChallenge(player(), 'open')
    const offer = await waitFor(() => {
      const node = document.querySelector<HTMLElement>('.member-offer-body')
      if (!node) throw new Error('The member offer is not on screen yet')
      return node
    }, { timeout: 20_000 })
    expect(offer.getAttribute('data-offer-variant')).toBe('member_cups')
    expect(ctaClicks()).toEqual([{ surface: 'solo_libertadores', mode: 'libertadores' }])
    await settle()
    expect(document.querySelector('.draft-screen')).toBeNull()
  }, 60_000)

  it('starts the draft of a free player until the start of season 7', async () => {
    await openChallenge(player(), 'closed')
    await waitFor(() => expect(document.querySelector('.draft-screen .album-page')).toBeTruthy(), { timeout: 20_000 })
    expect(document.querySelector('.member-offer-body')).toBeNull()
    expect(ctaClicks()).toEqual([])
  }, 60_000)
})
