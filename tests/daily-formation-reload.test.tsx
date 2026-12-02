// @vitest-environment jsdom
//
// A Daily Challenge drafted in another formation than 4-3-3 goes on after a reload. The season
// screen saves the campaign as soon as it is on view; that save used to say 4-3-3 for every
// campaign without a manager, and a Daily save whose trace names another formation is refused on
// the next load: the page came back on the Home and the Daily of the day was lost.
// On the real App, with the real season screen: the campaign is read, saved by the screen, and the
// page is closed and opened again.
import './dom-setup'
import { cleanup, render, waitFor } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AuthValue } from '../src/authContext'
import type { DailyChallengeTrace } from '../src/dailyLeaderboard'
import type { PickedPlayer } from '../src/engine/draft'
import type { GameConfig } from '../src/screens/Home'

vi.mock('../src/accountPlayerSnapshot', () => ({
  loadAccountPlayerSnapshot: vi.fn(async () => ({ profile: null, division: null, titles: null, passport: null })),
  forgetAccountPlayerSnapshots: vi.fn(),
}))
vi.mock('../src/components/PaperInsert', () => ({ PaperInsert: () => null }))
vi.mock('../src/screens/Multiplayer', () => ({ Multiplayer: () => null }))

const SAVE_KEY = '38-0:save'
const FORMATION = '5-4-1'

function visitor(): AuthValue {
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
  } as AuthValue
}

// A Daily campaign drafted in 5-4-1, one round played: what the device holds when the draft ends
// and the first match is over.
async function dailyCampaignAfterRoundOne() {
  const [draft, { mulberry32, shuffle, rngState }, { FORMATIONS }, harness, season, team, sim] = await Promise.all([
    import('../src/engine/draft'),
    import('../src/engine/rng'),
    import('../src/engine/formations'),
    import('./harness'),
    import('../src/engine/season'),
    import('../src/engine/team'),
    import('../src/engine/sim'),
  ])
  const formation = FORMATIONS.find((item) => item.id === FORMATION)!
  const pool = harness.POOLS.english()
  let d = draft.startDraft(pool, formation, mulberry32(163), 0, false, draft.potPicksFor('roundRobin'))
  const ops: ['p', number, number][] = []
  for (let guard = 0; !draft.isDraftDone(d) && guard < 60; guard++) {
    const options = d.current.players
      .map((p, index) => ({ p, index, slots: draft.eligibleSlotsFor(p, d) }))
      .filter((option) => option.slots.length > 0)
      .sort((a, b) => b.p.overall - a.p.overall)
    if (!options.length) break
    ops.push(['p', options[0].index, options[0].slots[0]])
    d = draft.pickPlayer(d, options[0].p, options[0].slots[0])
  }
  expect(draft.isDraftDone(d)).toBe(true)
  const xi = d.picks.map((p, i) => ({ pos: formation.slots[i].pos, name: p!.name, overall: p!.overall }))
  const rng = mulberry32(163 * 7 + 1)
  const need = sim.MODE_CONFIG.roundRobin.teams - 1
  const opponents = harness.fieldFor('roundRobin', draft.splitPots(pool).map((pot) => shuffle(pot, rng)), need).slice(0, need)
    .map((squad) => ({ team: team.squadToTeam(squad), xi: team.xiEntries(squad) }))
  const user = { ...harness.buildUser(xi, 0), mods: sim.combineMods(sim.STYLE_MODS.balanced, sim.formationMods(formation)) }
  const s = season.createSeason('roundRobin', 'english', user, xi, opponents, rng)
  season.playLeagueRound(s, rng)
  const config: GameConfig = {
    league: 'english', mode: 'roundRobin', formationId: FORMATION, style: 'balanced', teamName: 'QA XI',
    encyclopedia: false, manager: false, stars: false, daily: 163, dailyAttempt: 1, seed: 163,
  }
  const trace: DailyChallengeTrace = { v: 1, f: FORMATION, s: 'balanced', a: 1, d: ops }
  return { config, season: s, picks: d.picks.filter(Boolean) as PickedPlayer[], trace, rngState: rngState(rng)! }
}

async function openPage() {
  const [{ default: App }, { AuthCtx }] = await Promise.all([import('../src/App'), import('../src/authContext')])
  return render(createElement(AuthCtx.Provider, { value: visitor() }, createElement(App)))
}

// The page is closed and opened again: same address, same storage, same history entry.
function closePage() {
  cleanup()
  vi.resetModules()
}

const seasonOnView = () => waitFor(() => expect(document.querySelector('.season-layout .play-primary')).toBeTruthy(), { timeout: 20_000 })
const storedSave = () => JSON.parse(localStorage.getItem(SAVE_KEY) ?? 'null') as { savedAt: string; config: GameConfig } | null

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  localStorage.setItem('38-0:lang', 'en')
  history.replaceState(null, '', '/play')
  Object.defineProperty(window, 'scrollTo', { configurable: true, writable: true, value: vi.fn() })
})

afterEach(async () => {
  cleanup()
  await vi.dynamicImportSettled()
  vi.resetModules()
  history.replaceState(null, '', '/')
})

it('a Daily Challenge in 5-4-1 goes on after a reload, in its formation and with its trace', async () => {
  const run = await dailyCampaignAfterRoundOne()
  const { saveGame } = await import('../src/persistence')
  // As the end of the draft leaves it: the config of the Daily, with its formation.
  expect(saveGame({
    config: run.config,
    season: run.season,
    picks: run.picks,
    userXI: run.season.xiByTeam[run.season.userIndex],
    userTeam: run.season.teams[run.season.userIndex],
    dailyTrace: run.trace,
    rngState: run.rngState,
    savedAt: 'draft end',
  }, null)).toBe(true)

  await openPage()
  await seasonOnView()
  // The season screen saves the campaign by itself, with no match played on this page.
  await waitFor(() => expect(storedSave()?.savedAt).not.toBe('draft end'))
  expect.soft(storedSave()?.config.formationId).toBe(FORMATION)
  closePage()

  const { loadGame } = await import('../src/persistence')
  const kept = loadGame(null)
  expect.soft(kept?.config.formationId).toBe(FORMATION)
  expect.soft(kept?.config.daily).toBe(163)
  expect.soft(kept?.dailyTrace).toEqual(run.trace)
  expect.soft(kept?.rngState).toBe(run.rngState)
  expect.soft(kept?.season.history).toHaveLength(1)

  await openPage()
  await seasonOnView()
  expect(document.querySelector('.home-dashboard-screen')).toBeNull()
  expect(location.pathname).toBe('/play')
}, 90_000)
