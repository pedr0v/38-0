// @vitest-environment jsdom
import './dom-setup'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AuthValue } from '../src/authContext'
import type { CatalogPoolLoader } from '../src/catalogPools'
import type { DraftState } from '../src/engine/draft'
import type { GameConfig } from '../src/screens/Home'
import { BUNDESLIGA_POSITIONS_CATALOG_REVISION as E } from '../supabase/functions/_shared/catalogRevision'
import { closeSeason7, openSeason7 } from './season7'

const loadRevision = vi.fn<CatalogPoolLoader>()

const config: GameConfig = {
  league: 'bundesliga', mode: 'roundRobin', formationId: '4-3-3', style: 'balanced',
  teamName: 'Meu XI', encyclopedia: false, manager: false, stars: false, engineVersion: 8, seed: 38,
}
const revision = 'v8-fixture-retry'
const A = 'v8-legacy'
const C = 'v8-bundesliga-history'
const D = 'v8-sudamericana-expansion'
const draftKey = '38-0:draft-progress'
// The Copa Sudamericana, a member cup in solo play (src/entitlements.ts).
const sudamericana: GameConfig = { ...config, league: 'sudamericana', mode: 'sudamericana' }
const MEMBER = 'member-1'
const member = {
  ready: true, paidResolved: true, membershipReady: true, session: null,
  userId: MEMBER, email: 'membro@test.local', isRegistered: true,
  paid: true, renewsAt: null, paidUntil: null, patron: false, patronUntil: null,
  lifetimeMember: false, lifetimePatron: false, provider: null,
  subscriptionActive: false, subscriptionCanceled: false, discordId: null,
  displayName: 'Membro', displayNameChangedAt: null, favoriteClub: null, favoriteClubPrompted: true,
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
} as unknown as AuthValue

beforeEach(() => {
  vi.resetModules()
  loadRevision.mockReset()
  vi.doMock('../src/catalogPools', async (importOriginal) => {
    const real = await importOriginal<typeof import('../src/catalogPools')>()
    return { ...real, ...real.createCatalogPoolReader(loadRevision) }
  })
  localStorage.clear()
  localStorage.setItem('38-0:lang', 'en')
  history.replaceState(null, '', '/play')
})

afterEach(async () => {
  cleanup()
  await vi.dynamicImportSettled()
  vi.doUnmock('../src/screens/Home')
  vi.doUnmock('../src/catalogPools')
  vi.doUnmock('../supabase/functions/_shared/catalogAllocation')
  vi.restoreAllMocks()
  history.replaceState(null, '', '/')
})

it('resumes the persisted deal after retrying the pinned catalog, without rewriting it while unavailable', async () => {
  const { loadPool } = await import('../src/data/squads')
  const { startDraftFlow } = await import('../src/gameFlow')
  const { eligibleSlotsFor, pickPlayer } = await import('../src/engine/draft')
  const { saveDraftSnapshot, loadDraftSnapshot } = await import('../src/persistence')
  const { draft } = await startDraftFlow(config, false)
  const player = draft!.current.players.find((p) => eligibleSlotsFor(p, draft!).length > 0)!
  const picked = pickPlayer(draft!, player, eligibleSlotsFor(player, draft!)[0])
  expect(picked.picks.filter(Boolean)).toHaveLength(1)
  expect(saveDraftSnapshot({ config: { ...config, catalogRevision: revision }, draft: picked, rosterDraft: null }, null)).toBe(true)
  const key = '38-0:draft-progress'
  const raw = localStorage.getItem(key)

  loadRevision.mockResolvedValueOnce(undefined)
  loadRevision.mockImplementation((league, isCup, version) => loadPool(league, isCup, version))
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const { default: App } = await import('../src/App')
  render(<App />)
  const retry = await screen.findByRole('button', { name: 'Try again' })
  expect(document.querySelector('.album-header')).toBeNull()
  expect(localStorage.getItem(key)).toBe(raw)

  fireEvent.click(retry)
  await waitFor(() => expect(document.querySelector('.album-header')).not.toBeNull())
  expect(loadRevision.mock.calls).toEqual([[config.league, false, 8, revision], [config.league, false, 8, revision]])
  const restored = loadDraftSnapshot(null)!
  expect(restored.config.catalogRevision).toBe(revision)
  expect(restored.draft?.current.id).toBe(picked.current.id)
  expect(restored.draft?.picks).toEqual(picked.picks)
})

// The App's real start handler, driven with a config the menu could hand it (a stale pin included),
// without coupling to the menu layout. Answers the draft the App saved. With `as`, the App runs for
// that account (a member, for the member cups) and the draft is the one of its storage.
async function startFromMenu(cfg: GameConfig, as?: AuthValue) {
  history.replaceState(null, '', '/')
  vi.doMock('../src/screens/Home', () => ({
    Home: ({ onStart }: { onStart: (cfg: GameConfig) => void }) => <button onClick={() => onStart(cfg)}>Start fixture</button>,
  }))
  const { default: App } = await import('../src/App')
  const key = as?.userId ? `${draftKey}:user:${as.userId}` : draftKey
  if (as) {
    // The auth provider names the account whose storage is in use; the test stands in for it.
    const [{ AuthCtx }, { setActiveStorageUser }] = await Promise.all([import('../src/authContext'), import('../src/storageScope')])
    setActiveStorageUser(as.userId)
    render(<AuthCtx.Provider value={as}><App /></AuthCtx.Provider>)
  } else render(<App />)
  fireEvent.click(await screen.findByRole('button', { name: 'Start fixture' }))
  await waitFor(() => expect(localStorage.getItem(key)).not.toBeNull(), { timeout: 3500 })
  return JSON.parse(localStorage.getItem(key)!) as { config: GameConfig; draft: Pick<DraftState, 'current'> }
}
// The reader of the app for revisions after A: their real bundled sources (src/catalogPools.ts).
async function readBundledRevisions() {
  const { loadPool } = await import('../src/data/squads')
  loadRevision.mockImplementation((league, isCup, version, pin) => loadPool(league, isCup, version, pin))
}
// Counts what the App asks the rows of src/data/catalogAdmission.ts, with the real answer.
async function spyOnAllocation() {
  const real = await vi.importActual<typeof import('../supabase/functions/_shared/catalogAllocation')>('../supabase/functions/_shared/catalogAllocation')
  const asked = vi.fn(real.allocatedCatalogRevision)
  vi.doMock('../supabase/functions/_shared/catalogAllocation', () => ({ ...real, allocatedCatalogRevision: asked }))
  return asked
}
const dealOn = async (cfg: GameConfig) => (await (await import('../src/gameFlow')).startDraftFlow(cfg, false)).draft!.current.id

it.each([
  [7, 'english'],
  // Leagues without a row in src/data/catalogAdmission.ts, two of them with a catalog in B.
  [8, 'english'], [8, 'ligue1'], [8, 'seriea'],
  // The Libertadores (a member cup) shares its chunk with the Sudamericana and has no row either.
  [8, 'libertadores'],
] as const)('starts a new solo v%s of %s on A, without inheriting a stale catalog pin', async (engineVersion, league) => {
  await (engineVersion === 8 ? openSeason7() : closeSeason7())
  const saved = league === 'libertadores'
    ? (await startFromMenu({ ...config, league, mode: 'libertadores', catalogRevision: revision }, member)).config
    : (await startFromMenu({ ...config, league, catalogRevision: revision })).config
  expect(saved.engineVersion).toBe(engineVersion)
  if (engineVersion === 8) expect(saved.catalogRevision).toBe(A)
  else expect(saved).not.toHaveProperty('catalogRevision')
  expect(loadRevision).not.toHaveBeenCalled()
})

// The Bundesliga row of src/data/catalogAdmission.ts: a new ordinary campaign is pinned to E, in
// both drafts, and deals from E's pool rather than C's or A's.
it.each([false, true])('starts a new solo Bundesliga on E and deals from its pool (stars=%s)', async (stars) => {
  vi.doUnmock('../src/catalogPools')
  await openSeason7()
  // Seed 2 draws a different first album on each of A, C and E in both modes.
  const cfg = { ...config, stars, seed: 2 }
  const saved = await startFromMenu({ ...cfg, catalogRevision: C })
  expect(saved.config).toMatchObject({ league: 'bundesliga', engineVersion: 8, stars, catalogRevision: E })
  const offerOn = async (catalogRevision: string) => {
    const { startDraftFlow } = await import('../src/gameFlow')
    return (await startDraftFlow({ ...cfg, catalogRevision }, false)).draft!.current
  }
  expect(saved.draft.current).toEqual(await offerOn(E))
  expect(saved.draft.current).not.toEqual(await offerOn(C))
  expect(saved.draft.current).not.toEqual(await offerOn(A))
})

// The Sudamericana row of src/data/catalogAdmission.ts: a new ordinary campaign of a member is pinned
// to D, in both drafts, and deals from D's pool. The Bundesliga test above runs on the same maps: the
// two rows live side by side.
it.each([false, true])('starts a new solo Sudamericana on D and deals from its pool (stars=%s)', async (stars) => {
  await openSeason7()
  await readBundledRevisions()
  const asked = await spyOnAllocation()
  const saved = await startFromMenu({ ...sudamericana, stars, catalogRevision: revision }, member)
  expect(saved.config).toMatchObject({ league: 'sudamericana', mode: 'sudamericana', engineVersion: 8, stars, catalogRevision: D })
  expect(asked.mock.calls.map((call) => call.slice(1))).toEqual([['sudamericana', 'sudamericana', stars]])
  // The reader was asked for D only (it keeps a pool it already read), and the deal is D's: another
  // card than A's for the same seed.
  expect(loadRevision.mock.calls.every((call) => call[0] === 'sudamericana' && call[3] === D)).toBe(true)
  const onD = await dealOn({ ...sudamericana, stars, catalogRevision: D })
  expect(saved.draft.current.id).toBe(onD)
  expect(await dealOn({ ...sudamericana, stars, catalogRevision: A })).not.toBe(onD)
  // Nothing was written for the anonymous storage: the campaign is the member's.
  expect(localStorage.getItem(draftKey)).toBeNull()
})

// A seed replay is the same deal for everyone who opens the link: it stays on A, and the row of its
// league is never asked.
it.each([
  ['Bundesliga', config, undefined],
  ['Sudamericana', sudamericana, member],
] as const)('keeps a seed replay of the %s on A, without asking the row', async (_name, cfg, as) => {
  await openSeason7()
  await readBundledRevisions()
  const asked = await spyOnAllocation()
  const saved = await startFromMenu({ ...cfg, challenge: true, catalogRevision: revision }, as)
  expect(saved.config).toMatchObject({ league: cfg.league, engineVersion: 8, challenge: true, catalogRevision: A })
  expect(asked).not.toHaveBeenCalled()
  expect(loadRevision).not.toHaveBeenCalled()
  expect(saved.draft.current.id).toBe(await dealOn({ ...cfg, challenge: true, catalogRevision: A }))
})

// The two Daily slots are one deal per day for everyone, replayed by the server on A: the App stamps
// A on them and never asks a row, whatever league the day plays. (No Daily plays the Sudamericana
// today, DAILY_DUEL_POOLS_V2; the guard does not look at the league. The refusal of a D pin in a
// Daily slot is in tests/sudamericana-expansion-solo.test.ts.)
it.each(['main', 'extra'] as const)('keeps the %s Daily on A, without asking the row', async (slot) => {
  vi.useFakeTimers({ toFake: ['Date'] })
  try {
    vi.setSystemTime(Date.parse('2026-12-05T15:00:00Z'))
    await openSeason7()
    await readBundledRevisions()
    const asked = await spyOnAllocation()
    const { challengeDayIndex, dailyChallengeFor, dailyExtraChallengeFor } = await import('../src/engine/daily')
    const day = challengeDayIndex(Date.now())
    const daily = slot === 'extra' ? dailyExtraChallengeFor(day)! : dailyChallengeFor('en', day)
    const started = await startFromMenu({
      ...config, league: daily.league, mode: daily.mode, formationId: daily.formationId, seed: daily.seed, daily: daily.number,
      ...(slot === 'extra' ? { dailySlot: 'x' as const } : {}), catalogRevision: revision,
    })
    expect(started.config).toMatchObject({ daily: daily.number, engineVersion: 8, catalogRevision: A })
    expect(asked).not.toHaveBeenCalled()
    expect(loadRevision).not.toHaveBeenCalled()
  } finally {
    vi.useRealTimers()
  }
})

// A campaign that already has a pin keeps it: the row is asked only when a campaign starts.
it.each([
  ['Bundesliga', 'A', config, A, E],
  ['Bundesliga', 'B', config, 'v8-league-positions', C],
  ['Bundesliga', 'C', config, C, E],
  ['Bundesliga', 'E', config, E, C],
  ['Sudamericana', 'A', sudamericana, A, D],
  ['Sudamericana', 'D', sudamericana, D, A],
] as const)('resumes a %s draft pinned to %s on its own pool, whatever the row says', async (_league, _name, base, pin, other) => {
  await openSeason7()
  await readBundledRevisions()
  const [{ startDraftFlow }, { eligibleSlotsFor, pickPlayer }, { saveDraftSnapshot, loadDraftSnapshot }] = await Promise.all([
    import('../src/gameFlow'), import('../src/engine/draft'), import('../src/persistence'),
  ])
  const pinned = { ...base, catalogRevision: pin }
  const { draft } = await startDraftFlow(pinned, false)
  const player = draft!.current.players.find((p) => eligibleSlotsFor(p, draft!).length > 0)!
  const picked = pickPlayer(draft!, player, eligibleSlotsFor(player, draft!)[0])
  expect(picked.picks.filter(Boolean)).toHaveLength(1)
  expect(saveDraftSnapshot({ config: pinned, draft: picked, rosterDraft: null }, null)).toBe(true)
  loadRevision.mockClear()
  const asked = await spyOnAllocation()

  const { default: App } = await import('../src/App')
  render(<App />)
  await waitFor(() => expect(document.querySelector('.album-header')).not.toBeNull())
  const restored = loadDraftSnapshot(null)!
  expect(restored.config.catalogRevision).toBe(pin)
  expect(restored.draft?.current).toEqual(picked.current)
  expect(restored.draft?.picks).toEqual(picked.picks)
  expect(asked).not.toHaveBeenCalled()
  expect(loadRevision.mock.calls.every((call) => call[3] === pin)).toBe(true)
  expect(draft!.current.id).toBe(await dealOn(pinned))
  expect(await dealOn({ ...base, catalogRevision: other })).not.toBe(draft!.current.id)
})
