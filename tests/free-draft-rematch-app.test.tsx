// @vitest-environment jsdom
//
// "Play again" at the end of a practice run is the start of another one, so App asks the same rule
// there as where a game starts: only a Patrono gets it. Somebody whose Patrono ended with a practice
// run saved lands on the plans page, on the surface of the free draft lock, and no season is built.
import './dom-setup'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AuthValue } from '../src/authContext'

vi.mock('@capacitor/app', () => ({
  App: { addListener: vi.fn(async () => ({ remove: async () => {} })), getLaunchUrl: vi.fn(async () => null), exitApp: vi.fn(async () => {}) },
}))
vi.mock('../src/accountPlayerSnapshot', () => ({
  loadAccountPlayerSnapshot: vi.fn(async () => ({ profile: null, division: null, titles: null, passport: null })),
  forgetAccountPlayerSnapshots: vi.fn(),
}))
vi.mock('../src/components/PaperInsert', () => ({ PaperInsert: () => null }))
vi.mock('../src/screens/Multiplayer', () => ({ Multiplayer: () => null }))
// The season screen is not what is under test: a marker with the campaign on screen and the "play
// again" button the real screen shows at the end of a campaign.
vi.mock('../src/screens/Season', () => ({
  Season: ({ season, onRematch }: { season: { id: number }; onRematch: () => void }) =>
    createElement('div', { 'data-testid': 'season', 'data-season-id': String(season.id) },
      createElement('button', { type: 'button', onClick: onRematch }, 'play again')),
}))
// The plans page stands in too: what matters here is the surface it was opened with.
vi.mock('../src/screens/Benefits', () => ({
  Benefits: ({ surface }: { surface?: string | null }) => createElement('div', { 'data-testid': 'benefits', 'data-surface': surface ?? '' }),
}))

import { AuthCtx } from '../src/authContext'
import { setLang } from '../src/i18n'
import { saveGame } from '../src/persistence'
import { practiceConfig } from '../src/practiceRun'
import type { GameConfig } from '../src/screens/Home'
import { setActiveStorageUser } from '../src/storageScope'
import { POOLS, startSeason } from './harness'

const USER = 'u-practice'

function account(overrides: Partial<AuthValue> = {}): AuthValue {
  return {
    ready: true, paidResolved: true, membershipReady: true, session: null, userId: USER, email: 'treino@test.local', isRegistered: true,
    paid: true, renewsAt: null, paidUntil: null, patron: false, patronUntil: null, lifetimeMember: false, lifetimePatron: false,
    provider: null, subscriptionActive: false, subscriptionCanceled: false, discordId: null, displayName: 'Treino',
    displayNameChangedAt: null, favoriteClub: null, favoriteClubPrompted: true, cloudEnabled: false,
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

/** A campaign in the account's save, as the season autosave writes it. */
function savedCampaign(config: GameConfig) {
  const started = startSeason('roundRobin', 'english', POOLS.english(), 7, 0)
  if (!started) throw new Error('could not draft an XI')
  const season = started.s
  expect(saveGame({
    config, season, picks: [], userXI: season.xiByTeam[season.userIndex], userTeam: season.teams[season.userIndex], savedAt: 'now',
  }, USER)).toBe(true)
}

async function openSavedCampaign(auth: AuthValue): Promise<string | null> {
  setActiveStorageUser(USER)
  history.replaceState(null, '', '/play')
  const { default: App } = await import('../src/App')
  render(createElement(AuthCtx.Provider, { value: auth }, createElement(App)))
  return (await waitFor(() => screen.getByTestId('season'), { timeout: 20_000 })).getAttribute('data-season-id')
}

// A rematch builds a season a few tasks after the click.
const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 400)) })

const PRACTICE: GameConfig = {
  ...practiceConfig({ league: 'english', mode: 'roundRobin', formationId: '4-4-2', style: 'balanced', teamName: 'Treino FC' }),
  seed: 20261124,
}
const NORMAL: GameConfig = { ...PRACTICE, practice: undefined }

beforeEach(() => {
  localStorage.clear()
  localStorage.setItem('38-0:lang', 'pt')
  setLang('pt')
})

afterEach(() => {
  cleanup()
  history.replaceState(null, '', '/')
  setActiveStorageUser(null)
})

describe('"play again" at the end of a practice run', () => {
  it('sends somebody who is no longer a Patrono to the plans page on the lock surface, and builds no season', async () => {
    savedCampaign(PRACTICE)
    const before = await openSavedCampaign(account())
    fireEvent.click(screen.getByRole('button', { name: 'play again' }))
    expect((await screen.findByTestId('benefits')).getAttribute('data-surface')).toBe('patron_free_draft_lock')
    expect(window.location.pathname).toBe('/benefits')
    await settle()
    expect(screen.queryByTestId('season')).toBeNull()
    // The save is the practice run that ended, untouched: nothing new was started over it.
    expect(JSON.parse(localStorage.getItem(`38-0:save:user:${USER}`)!).config.practice).toBe(true)
    expect(before).not.toBeNull()
  }, 60_000)

  it('starts another practice run for a Patrono', async () => {
    savedCampaign(PRACTICE)
    const before = await openSavedCampaign(account({ patron: true }))
    fireEvent.click(screen.getByRole('button', { name: 'play again' }))
    await waitFor(() => expect(screen.getByTestId('season').getAttribute('data-season-id')).not.toBe(before), { timeout: 20_000 })
    expect(screen.queryByTestId('benefits')).toBeNull()
  }, 60_000)

  it('still starts the new campaign of an account that is not a Patrono when the run counts', async () => {
    savedCampaign(NORMAL)
    const before = await openSavedCampaign(account())
    fireEvent.click(screen.getByRole('button', { name: 'play again' }))
    await waitFor(() => expect(screen.getByTestId('season').getAttribute('data-season-id')).not.toBe(before), { timeout: 20_000 })
    expect(screen.queryByTestId('benefits')).toBeNull()
  }, 60_000)
})
