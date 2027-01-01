// @vitest-environment jsdom
//
// Screen integration tests. These mount every screen with REAL squad data for every
// (league, mode) and assert nothing throws while rendering. They exist because of a production
// "blank screen" regression: a player field (facts.legado) was localized to {pt,en,es} but a
// component rendered it as a raw React child, which crashes the whole tree. A render-time crash
// is invisible to the engine tests (the engine never touches the DOM), so it shipped. These tests
// close that gap — if any squad/player field is rendered as an object, or any screen throws on
// mount, this suite fails before it can reach production.
import './dom-setup'
import { afterEach, beforeEach, describe, it, expect, onTestFinished, vi } from 'vitest'
import { openSeason7, SEASON_7_EVE, setCreateLockClock } from './season7'
import { act, fireEvent, render, waitFor, within } from '@testing-library/react'
import { createElement, Fragment } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

const launchFlags = vi.hoisted(() => ({ br2026Ready: false, squadBankReady: false }))
// The local .env can hold a real Supabase URL. A test that turns `offline` on gets no client, so
// the screen takes its cloud-disabled path and sends no request. The other tests keep the real
// loader.
const supabaseSwitch = vi.hoisted(() => ({ offline: false }))

vi.mock('../src/lib/supabase', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/lib/supabase')>()
  return {
    ...actual,
    getSupabase: () => (supabaseSwitch.offline ? Promise.resolve(null) : actual.getSupabase()),
  }
})

vi.mock('../src/libertadores', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/libertadores')>()),
  get BR2026_READY() {
    return launchFlags.br2026Ready
  },
  get SQUAD_BANK_READY() {
    return launchFlags.squadBankReady
  },
}))

import { StickerCard } from '../src/components/StickerCard'
import { PaperInsert } from '../src/components/PaperInsert'
import { Draft } from '../src/screens/Draft'
import { RosterDraft } from '../src/screens/RosterDraft'
import { Season } from '../src/screens/Season'
import { DAILY_RETRY_OFFER_DELAY_MS, resetDailyRetryOfferForTests } from '../src/memberOffer'
import { REMOTE_FLAGS_OVERRIDE_KEY, resetRemoteFlagsForTests } from '../src/remoteFlags'
import { Home } from '../src/screens/Home'
import { ENGINE_VERSION } from '../src/engine/engineVersion'
import { noteServerEngineSchedule, resetEngineScheduleForTests } from '../src/engineSchedule'
import { QUICK_PLAY_LAUNCH_KEY, noteServerQuickPlay, resetQuickPlayLaunchForTests } from '../src/quickPlayLaunch'
import { BackButton } from '../src/components/BackButton'
import { Trophies } from '../src/screens/Trophies'
import { Challenge } from '../src/screens/Challenge'
import { Ranking } from '../src/screens/Ranking'
import { Passport } from '../src/screens/Passport'
import { makeChallenge } from '../src/engine/challenge'
import { AuthCtx, type AuthValue } from '../src/authContext'
import { AD_SLOTS } from '../src/ads'
import {
  challengeDayIndex,
  DAILY_DUEL_CUTOVER_DAY_INDEX,
  dailyChallengeFor,
  dailyExtraChallengeFor,
  todaysChallenge,
} from '../src/engine/daily'
import { DAILY_DUEL_EXTRA_FIRST_DAY_INDEX } from '../src/data/dailyDuels'
import { scopedStorageKey } from '../src/storageScope'
import { recordDailyPlay } from '../src/persistence'

import {
  startDraft, startRosterDraft, splitPots, potPicksFor, isDraftDone, eligibleSlotsFor, pickPlayer,
  type DraftState, type PickedPlayer,
} from '../src/engine/draft'
import { createSeason, playGroupRound, playLeagueRound, playPlayoffLeg, playSeasonRound, type UserMatch } from '../src/engine/season'
import { squadToTeam, xiEntries } from '../src/engine/team'
import { mulberry32, shuffle } from '../src/engine/rng'
import { MODE_CONFIG, type Mode, type League, type XIEntry } from '../src/engine/sim'
import { L, LANGS, setLang } from '../src/i18n'
import type { Squad } from '../src/data/types'
import type { GameConfig } from '../src/screens/Home'
import { F433, buildUser, fieldFor, POOLS } from './harness'
import { nativeRuntimeOf, nativeStoreName, STORE_APPS, STORELESS_NATIVE, type NativeStore } from './native-runtime'

// Every competition exactly as the menu offers it, paired with the pool the game actually loads
// (the cups merge a fodder chunk on top of the base league — see src/data/squads.ts).
const MATRIX: { league: League; mode: Mode; pool: () => Squad[] }[] = [
  { league: 'brasileirao', mode: 'season', pool: POOLS.brasileirao },
  { league: 'brasileirao', mode: 'roundRobin', pool: POOLS.brasileirao },
  { league: 'brasileirao', mode: 'knockout2002', pool: POOLS.brasileirao },
  { league: 'brasileirao', mode: 'copadobrasil', pool: POOLS.brasileiraoCup },
  { league: 'brasileirao2026', mode: 'roundRobin', pool: POOLS.brasileirao2026 },
  { league: 'english', mode: 'season', pool: POOLS.english },
  { league: 'english', mode: 'roundRobin', pool: POOLS.english },
  { league: 'english', mode: 'facup', pool: POOLS.englishCup },
  { league: 'champions', mode: 'champions', pool: POOLS.champions },
  { league: 'selecoes', mode: 'worldcup', pool: POOLS.selecoes },
  { league: 'wc2026', mode: 'worldcup', pool: POOLS.wc2026 },
  { league: 'copaamerica', mode: 'copaamerica', pool: POOLS.copaamerica },
  { league: 'clubworldcup', mode: 'clubworldcup', pool: POOLS.clubworldcup },
]

const caseName = (m: { league: League; mode: Mode }) => `${m.league}/${m.mode}`

beforeEach(() => {
  launchFlags.br2026Ready = false
  launchFlags.squadBankReady = false
  // Home mirrors the menu selection into ?play= and reads it back at mount, so a leftover URL from
  // a previous test would deep-link the next Home mount. Each test starts from a clean address.
  history.replaceState(null, '', '/')
  delete (window as unknown as { gtag?: unknown }).gtag
})

function cfgFor(league: League, mode: Mode, over: Partial<GameConfig> = {}): GameConfig {
  return {
    league, mode, formationId: '4-3-3', style: 'balanced', teamName: 'TEST XI',
    encyclopedia: false, manager: false, stars: false, ...over,
  }
}

// Greedy auto-draft to a complete XI, returning the full DraftState (so we get both the XI and the
// PickedPlayer list the Season screen renders).
function fullDraft(pool: Squad[], seed: number): DraftState {
  const rng = mulberry32(seed)
  let d = startDraft(pool, F433, rng, 0, false, potPicksFor('worldcup'))
  let guard = 0
  while (!isDraftDone(d) && guard++ < 60) {
    const cands = d.current.players
      .map((p) => ({ p, slots: eligibleSlotsFor(p, d) }))
      .filter((x) => x.slots.length > 0)
    if (!cands.length) break
    cands.sort((a, b) => b.p.overall - a.p.overall)
    d = pickPlayer(d, cands[0].p, cands[0].slots[0])
  }
  return d
}

function draftUntil(pool: Squad[], seed: number, picks: number): DraftState {
  const rng = mulberry32(seed)
  let d = startDraft(pool, F433, rng, 0, false, potPicksFor('worldcup'))
  let guard = 0
  while (d.picks.filter(Boolean).length < picks && guard++ < 60) {
    const cands = d.current.players
      .map((p) => ({ p, slots: eligibleSlotsFor(p, d) }))
      .filter((x) => x.slots.length > 0)
    if (!cands.length) break
    cands.sort((a, b) => b.p.overall - a.p.overall)
    d = pickPlayer(d, cands[0].p, cands[0].slots[0])
  }
  return d
}

function xiFrom(d: DraftState): XIEntry[] {
  return d.picks.map((p, i) => ({ pos: d.formation.slots[i].pos, name: p!.name, overall: p!.overall }))
}

function seasonOpponent(q: Squad, seasonCompetition: 'league' | 'domesticCup' | 'continental' | 'worldCup') {
  const team = squadToTeam(q)
  team.seasonCompetition = seasonCompetition
  return { team, xi: xiEntries(q) }
}

// Build the season exactly the way App.buildSeason does, so the screen sees a real state.
function buildSeason(mode: Mode, league: League, pool: Squad[], seed: number, xi: XIEntry[]) {
  const rng = mulberry32(seed * 7 + 1)
  const team = buildUser(xi, mode === 'worldcup' && league === 'wc2026' ? 3 : 0)
  const need = mode === 'season' && league === 'english' ? 102 : MODE_CONFIG[mode].teams - 1
  const opp = mode === 'season'
    ? league === 'english'
      ? [
          ...shuffle(POOLS.english(), rng).slice(0, 19).map((q) => seasonOpponent(q, 'league')),
          ...shuffle(POOLS.englishCup(), rng).slice(0, 63).map((q) => seasonOpponent(q, 'domesticCup')),
          ...shuffle(POOLS.champions(), rng).slice(0, 35).map((q) => seasonOpponent(q, 'continental')),
          ...shuffle(POOLS.wc2026(), rng).slice(0, 8).map((q) => seasonOpponent(q, 'worldCup')),
        ]
      : [
          ...shuffle(POOLS.brasileirao(), rng).slice(0, 19).map((q) => seasonOpponent(q, 'league')),
          ...shuffle(POOLS.brasileiraoCup(), rng).slice(0, 31).map((q) => seasonOpponent(q, 'domesticCup')),
          ...shuffle(POOLS.libertadores().filter((q) => q.league === 'libertadores' || q.titleType === 'libertadores'), rng).slice(0, 7).map((q) => seasonOpponent(q, 'continental')),
          ...shuffle(POOLS.wc2026(), rng).slice(0, 8).map((q) => seasonOpponent(q, 'worldCup')),
        ]
    : fieldFor(mode, splitPots(pool).map((p) => shuffle(p, rng)), need).slice(0, need).map((q) => ({ team: squadToTeam(q), xi: xiEntries(q) }))
  return { season: createSeason(mode, league, team, xi, opp, rng), team, rng }
}

function playToEnd(s: ReturnType<typeof buildSeason>['season'], rng: ReturnType<typeof mulberry32>) {
  let guard = 0
  while (s.phase === 'league' && guard++ < 80) ((s.mode === 'season' || s.mode === 'champions') ? playSeasonRound : s.groups ? playGroupRound : playLeagueRound)(s, rng)
  guard = 0
  while (s.phase === 'playoffs' && guard++ < 60) playPlayoffLeg(s, rng)
  return s
}

function titleWinSeason(league: League, mode: Mode) {
  const pool = league === 'brasileirao' ? POOLS.brasileirao() : POOLS.english()
  const d = fullDraft(pool, 731)
  const xi = xiFrom(d).map((entry) => ({ ...entry, overall: 99 }))
  const picks = (d.picks.filter(Boolean) as PickedPlayer[]).map((pick) => ({ ...pick, overall: 99 }))
  const built = buildSeason(mode, league, pool, 731, xi)
  const scorer = xi[0]?.name ?? 'Teste'
  const opener: UserMatch = {
    opponent: 1,
    home: true,
    score: { homeGoals: 3, awayGoals: 0 },
    scorers: [scorer],
    oppScorers: [],
    events: [{ minute: 12, team: 'user', scorer }],
    label: mode === 'season' ? `${league === 'brasileirao' ? 'Brasileirão' : 'Premier League'} · 1ª rodada` : 'Rodada 1',
  }
  built.season.phase = 'champion'
  built.season.history = [opener]
  built.season.goals = { [`0|${scorer}`]: 1 }
  return { ...built, picks }
}

function dailyPenaltyLossSeason() {
  const built = titleWinSeason('english', 'roundRobin')
  const lastMatch = built.season.history[0]!
  built.season.phase = 'eliminated'
  built.season.history = [{
    ...lastMatch,
    score: { homeGoals: 1, awayGoals: 1 },
    pens: { won: false, us: 3, them: 4 },
    label: 'Final',
  }]
  return built
}

const noop = () => {}
const DAY_MS = 24 * 3_600_000
const ROLLOVER_MS = 3 * 3_600_000

function authValue(paid: boolean): AuthValue {
  return {
    ready: true, session: null, userId: paid ? 'member' : null, email: paid ? 'member@test.local' : null,
    isRegistered: paid, paid, renewsAt: null, provider: null, subscriptionActive: false,
    displayName: paid ? 'Member' : null, displayNameChangedAt: null, cloudEnabled: false,
    wakeAuth: () => {},
    signInWithEmail: async () => ({ ok: false }),
    verifyEmailCode: async () => ({ ok: false }),
    signInWithGoogle: async () => ({ ok: false }),
    signInWithApple: async () => ({ ok: false }),
    signOut: async () => {},
    deleteAccount: async () => ({ ok: false }),
    refreshProfile: async () => paid,
    updateDisplayName: async () => ({ ok: false }),
  } as unknown as AuthValue
}

function authValueWith(overrides: Partial<AuthValue>): AuthValue {
  return { ...authValue(false), ...overrides }
}

// What a purchase call prints: a price in either currency or the store wording, and its verbs.
const PURCHASE_COPY = /R\$|US\$|store price|preço da loja|precio de tienda|become a 38-0 member|vire membro do 38-0|hazte miembro de 38-0|remove ads|remover anúncios|quitar anuncios/i

function seasonDailyTimeFor(league: 'brasileirao' | 'english'): number {
  const start = challengeDayIndex(Date.UTC(2026, 5, 25, 12, 0, 0))
  for (let i = 0; i < 60; i++) {
    const day = start + i
    if (dailyChallengeFor('season', day).league === league) return day * DAY_MS + ROLLOVER_MS + 60_000
  }
  throw new Error(`no ${league} season daily found`)
}

// 16:00 UTC of a day whose extra Daily is a members-only Brazilian Season, already open (the extra
// opens at 15:00 UTC): with the main one on view, it rides in the strip at the foot of the 1A card.
function seasonExtraDailyTime(): number {
  for (let i = 0; i < 365; i++) {
    const day = DAILY_DUEL_EXTRA_FIRST_DAY_INDEX + i
    const extra = dailyExtraChallengeFor(day)
    if (extra?.league === 'brasileirao' && extra.mode === 'season') return day * DAY_MS + 16 * 3_600_000
  }
  throw new Error('no Brazilian season extra daily found')
}

function euroDailyTime(): number {
  for (let i = 0; i < 365; i++) {
    const day = DAILY_DUEL_CUTOVER_DAY_INDEX + i
    const challenge = dailyChallengeFor('euro', day)
    if (challenge.league === 'euro' && challenge.mode === 'euro') {
      return day * DAY_MS + ROLLOVER_MS + 60_000
    }
  }
  throw new Error('no post-cutover Eurocopa daily found')
}

function competitionButton(view: ReturnType<typeof render>, id: string): HTMLButtonElement {
  const button = view.container.querySelector<HTMLButtonElement>(`[data-competition="${id}"]`)
  if (!button) throw new Error(`competition card ${id} not rendered`)
  return button
}

function campaignChip(view: ReturnType<typeof render>, index: number): HTMLButtonElement {
  const chips = view.container.querySelector<HTMLElement>('.home-campaign-chips')
  if (!chips) throw new Error('campaign chips not rendered')
  return within(chips).getAllByRole<HTMLButtonElement>('button')[index]
}

function configSheet(view: ReturnType<typeof render>) {
  return within(view.getByRole('dialog', { name: /Ficha da campanha|Campaign ticket|Ficha de campaña/i }))
}

// The season 7 competitions are open in this file (tests/season7.ts), and the lock on the creation
// of a room is read on the eve of season 7, whatever the day the file runs: a member creates the
// Libertadores rooms. Season 7 itself: tests/libertadores-member-cup.test.tsx.
beforeEach(async () => {
  await openSeason7()
  await setCreateLockClock(SEASON_7_EVE)
})
afterEach(() => setCreateLockClock(null))

// ─────────────────────────────────────────────────────────────────────────────────────────────
// The surgical regression guard: render the sticker for EVERY player of EVERY squad in EVERY pool.
// The blank-screen bug was a single player field ({pt,en,es}) rendered as a React child; this would
// have caught it on the very first wc2026 squad.
//
// The stickers of a squad go through the server renderer, one tree per squad: it runs the same
// component and refuses an object as a React child with the same error, and it builds no DOM. It
// used to be one `render` per player, all left mounted until the end of the test: 4,000 to 6,000
// React roots in jsdom for a large pool, which held the worker's heap at 2 GB after the fourth pool
// and got the run killed at 3 GB. The stickers mounted in the DOM are in the Draft tests below.
function renderSquadStickers(squad: Squad): void {
  renderToStaticMarkup(createElement(Fragment, null, squad.players.map((player, index) =>
    createElement(StickerCard, { key: index, player, hidden: false, disabled: false, onClick: noop }),
  )))
}

describe('StickerCard renders every player in every pool', () => {
  for (const [name, load] of Object.entries(POOLS)) {
    it(`pool ${name}`, () => {
      for (const squad of load()) {
        expect(() => renderSquadStickers(squad), `squad ${squad.id}`).not.toThrow()
      }
    })
  }

  // Guard the guard: the renderer above does throw for the bug this describe exists for.
  it('fails for a player field rendered as an object', () => {
    const squad = POOLS.wc2026()[0]
    const name = { pt: 'Um', en: 'One', es: 'Uno' } as unknown as string
    const broken: Squad = { ...squad, players: [squad.players[0], { ...squad.players[1], name }] }
    expect(() => renderSquadStickers(broken)).toThrow(/Objects are not valid as a React child/)
  })
})

// ─────────────────────────────────────────────────────────────────────────────────────────────
describe('Draft screen mounts for every competition', () => {
  for (const m of MATRIX) {
    it(caseName(m), () => {
      const d = startDraft(m.pool(), F433, mulberry32(42), 3, false, potPicksFor(m.mode))
      expect(() =>
        render(createElement(Draft, {
          draft: d, teamName: 'TEST XI', encyclopedia: false, onChange: noop, onDone: noop,
        })),
      ).not.toThrow()
    })
  }
})

// The rectangle is not in the album column any more: on a phone it sat between the stickers and the
// XI being built (Pedro, 17/11). It is the last block of the screen, after the line-up; the CSS grid
// keeps it under the album on a wide screen (tests/mobile-declutter.test.ts reads those areas).
it('places the Draft rectangle after the XI table, never between the pick grid and the line-up', () => {
  setLang('en')
  const d = startDraft(POOLS.english(), F433, mulberry32(42), 3, false, potPicksFor('roundRobin'))
  const view = render(createElement(
    AuthCtx.Provider,
    { value: authValue(false) },
    createElement(Draft, {
      draft: d, teamName: 'TEST XI', encyclopedia: false, onChange: noop, onDone: noop,
    }),
  ))
  const album = view.container.querySelector<HTMLElement>('.album-page')
  const insertWrapper = view.container.querySelector<HTMLElement>('.insert-draft')
  const lineup = view.container.querySelector<HTMLElement>('.lineup-panel')
  const insert = insertWrapper?.querySelector<HTMLElement>('ins.adsbygoogle')

  expect(album).toBeTruthy()
  expect(insertWrapper).toBeTruthy()
  expect(lineup).toBeTruthy()
  expect(album?.parentElement?.classList.contains('draft-main')).toBe(true)
  expect(album?.parentElement?.querySelector('.insert-draft')).toBeNull()
  expect(lineup?.nextElementSibling).toBe(insertWrapper)
  expect(insertWrapper?.parentElement?.classList.contains('draft-screen')).toBe(true)
  expect(insert?.getAttribute('data-ad-slot')).toBe(AD_SLOTS.draft)
  expect(insert?.getAttribute('data-ad-format')).toBe('rectangle')
  expect(insertWrapper?.style.width).toBe('300px')
  expect(insert?.style.height).toBe('250px')
})

it('hides ads while auth is unresolved even without a stored session', () => {
  localStorage.removeItem('sb-test-auth-token')
  const { container } = render(createElement(AuthCtx.Provider, {
    value: authValueWith({ ready: false, cloudEnabled: true }),
  }, createElement(PaperInsert, { slot: AD_SLOTS.footer })))
  expect(container.querySelector('.ad-slot')).toBeNull()
})

it('hides the membership ad while a saved auth session is still loading', () => {
  localStorage.setItem('sb-test-auth-token', JSON.stringify({ access_token: 'token' }))
  const { container } = render(createElement(AuthCtx.Provider, {
    value: authValueWith({ ready: false, cloudEnabled: true }),
  }, createElement(PaperInsert, { slot: AD_SLOTS.footer })))
  expect(container.querySelector('.ad-slot')).toBeNull()
})

it('auto-confirms the draft immediately after the 11th pick when requested', () => {
  const d = draftUntil(POOLS.selecoes(), 51, 10)
  const onChange = vi.fn()
  const onDone = vi.fn()
  const { container, queryByText } = render(createElement(Draft, {
    draft: d,
    teamName: 'TEST XI',
    encyclopedia: false,
    onChange,
    onDone,
    autoDoneOnComplete: true,
  }))
  const sticker = container.querySelector('button.sticker:not(:disabled)') as HTMLButtonElement | null
  expect(sticker).not.toBeNull()
  fireEvent.click(sticker!)
  expect(onChange).toHaveBeenCalledOnce()
  expect(onDone).toHaveBeenCalledOnce()
  expect(isDraftDone(onDone.mock.calls[0][0])).toBe(true)
  expect(queryByText('Começar o campeonato →')).toBeNull()
})

// The World Cup 2026 draft is the exact screen that crashed — assert it mounts in all three
// languages, since the localized fields differ per language.
describe('World Cup 2026 draft mounts in every language', () => {
  for (const lang of LANGS) {
    it(`lang ${lang}`, () => {
      setLang(lang)
      const d = startDraft(POOLS.wc2026(), F433, mulberry32(7), 3, false, potPicksFor('worldcup'))
      expect(() =>
        render(createElement(Draft, {
          draft: d, teamName: 'SELEÇÃO', encyclopedia: false, onChange: noop, onDone: noop,
        })),
      ).not.toThrow()
      setLang('pt')
    })
  }
})

// ─────────────────────────────────────────────────────────────────────────────────────────────
describe('RosterDraft (manager mode) mounts for every competition', () => {
  for (const m of MATRIX) {
    it(caseName(m), () => {
      const rd = startRosterDraft(m.pool(), mulberry32(99), 3)
      expect(() =>
        render(createElement(RosterDraft, {
          draft: rd, teamName: 'TEST XI', encyclopedia: false, onChange: noop, onDone: noop,
        })),
      ).not.toThrow()
    })
  }
})

// ─────────────────────────────────────────────────────────────────────────────────────────────
describe('Season screen mounts for every competition (kickoff and final paper)', () => {
  for (const m of MATRIX) {
    it(caseName(m), () => {
      const d = fullDraft(m.pool(), 123)
      const xi = xiFrom(d)
      const picks = d.picks.filter(Boolean) as PickedPlayer[]
      const config = cfgFor(m.league, m.mode)

      // Kickoff: the freshly created season (pre-match newspaper / standings).
      const fresh = buildSeason(m.mode, m.league, m.pool(), 123, xi)
      expect(() =>
        render(createElement(Season, {
          season: fresh.season, config, picks, teamName: config.teamName, encyclopedia: false,
          rng: fresh.rng, onChange: noop, onHome: noop, onRematch: noop,
        })),
      ).not.toThrow()

      // Final paper: play the whole campaign to a terminal phase and render the result screen,
      // which lists the final XI and the champion/eliminated banner.
      const done = buildSeason(m.mode, m.league, m.pool(), 123, xi)
      playToEnd(done.season, done.rng)
      const { queryByText } = render(createElement(Season, {
        season: done.season, config, picks, teamName: config.teamName, encyclopedia: false,
        rng: done.rng, onChange: noop, onHome: noop, onRematch: noop,
      }))
      const seasonRetro = queryByText(/Retrospectiva da temporada|Season retrospective|Retrospectiva de temporada/i)
      if (m.mode === 'season') expect(seasonRetro, `${caseName(m)} should show season retrospective`).not.toBeNull()
      else expect(seasonRetro, `${caseName(m)} must use the normal final card`).toBeNull()
    })
  }
})

it.each([
  { mode: 'copaamerica', groups: 4, stage: 'quarterfinals', label: 'Quarterfinal', qualification: 'quarter-finals' },
  { mode: 'clubworldcup', groups: 8, stage: 'round16', label: 'Round of 16', qualification: 'round of 16' },
] as const)('renders $mode from groups through the knockout stage', ({ mode, groups, stage, label, qualification }) => {
  setLang('en')
  const pool = POOLS[mode]()
  const draft = fullDraft(pool, 123)
  const xi = xiFrom(draft).map((entry) => ({ ...entry, overall: 99 }))
  const built = buildSeason(mode, mode, pool, 123, xi)
  const config = cfgFor(mode, mode)
  const onChange = vi.fn()
  const tree = (season: typeof built.season) => createElement(Season, {
    season, config, picks: draft.picks.filter(Boolean) as PickedPlayer[],
    teamName: config.teamName, encyclopedia: false, rng: built.rng,
    onChange, onHome: noop, onRematch: noop,
  })
  const view = render(tree(built.season))
  expect(built.season.groups?.groups).toHaveLength(groups)
  expect(view.getByText(`The top 2 of each group reach the ${qualification}.`)).toBeTruthy()
  const knockout = structuredClone(built.season)
  for (let round = 0; round < 3; round++) playGroupRound(knockout, built.rng)
  expect(knockout.history).toHaveLength(3)
  expect(knockout.phase).toBe('playoffs')
  expect(knockout.playoffs?.stage).toBe(stage)
  view.rerender(tree(knockout))
  expect(view.container.querySelector('.bracket')).toBeTruthy()
  expect(view.container.querySelector('.bracket-col-title')?.textContent).toContain(label)
  expect(view.container.querySelector('.bracket .bracket-note')?.textContent).toContain('extra time and penalties')
  // The four lines of rules stay folded behind an "i" above the bracket, one tap away.
  const rule = view.container.querySelector<HTMLDetailsElement>('.bracket > details.bracket-rule')
  expect(rule?.open).toBe(false)
  expect(rule?.querySelector('summary')?.textContent).toBe('iKnockout rules')
  expect(rule?.querySelector('summary .bracket-rule-mark')?.getAttribute('aria-hidden')).toBe('true')
  expect(rule?.querySelector(':scope > .bracket-note')?.textContent).toMatch(/^⚖ .+single-match knockout/)
  expect(view.container.querySelector('.bracket > .bracket-note')).toBeNull()
  expect(view.getByText(`The top 2 of each group reach the ${qualification}.`)).toBeTruthy()
  view.rerender(tree(built.season))
  fireEvent.click(view.getByRole('button', { name: 'Straight to the end ⏭' }))
  fireEvent.click(view.getByRole('button', { name: 'Skip anyway ⏭' }))
  const completed = onChange.mock.calls[0][0] as typeof built.season
  expect(['champion', 'eliminated', 'failed']).toContain(completed.phase)
  expect(completed.history.length).toBeGreaterThanOrEqual(3)
  expect(completed.history.length).toBeLessThanOrEqual(MODE_CONFIG[mode].maxGames)
  view.rerender(tree(completed))
  expect(view.container.querySelector('.final-headline')).toBeTruthy()
  // The way out of the extra edition, and the final screen behind it with the rules still folded.
  fireEvent.click(view.getByRole('button', { name: '✕ see the table' }))
  expect(view.container.querySelector('.final-paper')).toBeNull()
  expect(view.container.querySelector<HTMLDetailsElement>('.bracket > details.bracket-rule')?.open).toBe(false)
})

it('renders a real season-end unit for a non-member and nothing for a member', () => {
  setLang('en')
  const title = titleWinSeason('english', 'roundRobin')
  const config = cfgFor('english', 'roundRobin')
  const tree = (paid: boolean) => createElement(
    AuthCtx.Provider,
    { value: authValue(paid) },
    createElement(Season, {
      season: title.season,
      config,
      picks: title.picks,
      teamName: config.teamName,
      encyclopedia: false,
      rng: title.rng,
      onChange: noop,
      onHome: noop,
      onRematch: noop,
      onUpsell: noop,
    }),
  )

  const free = render(tree(false))
  const freeDialog = free.getByRole('dialog', { name: /Final campaign headline/i })
  const insertWrapper = freeDialog.querySelector<HTMLElement>('.insert-final')
  const insert = insertWrapper?.querySelector<HTMLElement>('ins.adsbygoogle')
  expect(within(freeDialog).getByRole('button', { name: /See member benefits/i })).toBeTruthy()
  expect(insertWrapper?.classList.contains('ad-support')).toBe(false)
  expect(insert?.getAttribute('data-ad-slot')).toBe(AD_SLOTS.seasonEnd)
  expect(insert?.getAttribute('data-ad-format')).toBe('horizontal')
  expect(insertWrapper?.querySelector('.ad-membership-line')).toBeTruthy()
  free.unmount()

  const member = render(tree(true))
  const memberDialog = member.getByRole('dialog', { name: /Final campaign headline/i })
  expect(memberDialog.querySelector('.insert-final')).toBeNull()
  expect(memberDialog.querySelector('ins.adsbygoogle')).toBeNull()
  expect(memberDialog.querySelector('.ad-support')).toBeNull()
  expect(memberDialog.querySelector('.ad-membership-line')).toBeNull()
})

it('shows the between-rounds unit and remounts it only when the five-round bucket changes', () => {
  setLang('en')
  const d = fullDraft(POOLS.english(), 806)
  const xi = xiFrom(d)
  const picks = d.picks.filter(Boolean) as PickedPlayer[]
  const config = cfgFor('english', 'roundRobin')
  const built = buildSeason('roundRobin', 'english', POOLS.english(), 806, xi)
  const seasonAt = (round: number) => ({ ...built.season, round })
  const tree = (round: number, paid = false) => createElement(
    AuthCtx.Provider,
    { value: authValue(paid) },
    createElement(Season, {
      season: seasonAt(round), config, picks, teamName: config.teamName, encyclopedia: false,
      rng: built.rng, onChange: noop, onHome: noop, onRematch: noop,
    }),
  )

  const view = render(tree(0))
  const first = view.container.querySelector<HTMLElement>('.season-side > .insert-season-pause')
  expect(first).toBeTruthy()
  expect(first?.querySelector('ins')?.getAttribute('data-ad-slot')).toBe(AD_SLOTS.seasonRoundPause)
  expect(first?.querySelector('ins')?.getAttribute('data-ad-format')).toBe('rectangle')
  expect(first?.getAttribute('style')).toContain('width: 300px')
  expect(first?.querySelector('ins')?.getAttribute('style')).toContain('height: 250px')

  view.rerender(tree(4))
  expect(view.container.querySelector('.insert-season-pause')).toBe(first)

  view.rerender(tree(5))
  const second = view.container.querySelector('.insert-season-pause')
  expect(second).toBeTruthy()
  expect(second).not.toBe(first)

  fireEvent.click(view.container.querySelector<HTMLButtonElement>('.play-primary')!)
  expect(view.container.querySelector('.insert-season-pause')).toBeNull()
  view.unmount()

  const member = render(tree(0, true))
  expect(member.container.querySelector('.insert-season-pause')).toBeNull()
})

// One column (a phone): the rectangle used to sit between the result and the next-match card, above
// the play button. It goes below the table now (Pedro, 17/11).
it('places the between-rounds rectangle below the table on a phone, never between the result and the play button', () => {
  const matchMedia = vi.spyOn(window, 'matchMedia').mockImplementation((query) => ({
    matches: query === '(max-width: 940px)',
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  }))
  try {
    const d = fullDraft(POOLS.english(), 808)
    const xi = xiFrom(d)
    const picks = d.picks.filter(Boolean) as PickedPlayer[]
    const config = cfgFor('english', 'roundRobin')
    const built = buildSeason('roundRobin', 'english', POOLS.english(), 808, xi)
    const view = render(createElement(AuthCtx.Provider, { value: authValue(false) }, createElement(Season, {
      season: built.season, config, picks, teamName: config.teamName, encyclopedia: false,
      rng: built.rng, onChange: noop, onHome: noop, onRematch: noop,
    })))

    const insert = view.container.querySelector<HTMLElement>('.season-side > .insert-season-pause-below')
    expect(insert).toBeTruthy()
    expect(view.container.querySelectorAll('.insert-season-pause')).toHaveLength(1)
    // Nothing but the match cards and the play buttons in the match column.
    expect(view.container.querySelector('.season-main .ad-slot')).toBeNull()
    const play = view.container.querySelector<HTMLElement>('.season-main .play-primary')
    expect(play).toBeTruthy()
    expect(play!.compareDocumentPosition(insert!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    // Below the table, not above it.
    expect(insert?.previousElementSibling?.querySelector('table.standings')).toBeTruthy()
    expect(insert?.querySelector('ins')?.getAttribute('data-ad-format')).toBe('rectangle')
    expect(insert?.querySelector('ins')?.getAttribute('data-full-width-responsive')).toBe('false')
  } finally {
    matchMedia.mockRestore()
  }
})

// The pause of the Season in a native bundle: a store app shows the membership card (the store sells
// it), and a bundle without a recognized store shows nothing in its place.
const nativeSeasonPause = (seed: number) => {
  const d = fullDraft(POOLS.english(), seed)
  const xi = xiFrom(d)
  const picks = d.picks.filter(Boolean) as PickedPlayer[]
  const config = cfgFor('english', 'roundRobin')
  const built = buildSeason('roundRobin', 'english', POOLS.english(), seed, xi)
  return render(createElement(AuthCtx.Provider, { value: authValue(false) }, createElement(Season, {
    season: built.season, config, picks, teamName: config.teamName, encyclopedia: false,
    rng: built.rng, onChange: noop, onHome: noop, onRematch: noop,
  })))
}

it.each(STORE_APPS)('renders the Season pause of a store app as the membership fallback without an ad unit ($store)', (native) => {
  const restoreRuntime = nativeRuntimeOf(native)
  try {
    const view = nativeSeasonPause(807)

    const fallback = view.container.querySelector<HTMLButtonElement>('button.insert-season-pause.ad-support')
    expect(fallback).toBeTruthy()
    expect(fallback?.querySelector('.ad-tag')?.textContent).toBe('member')
    expect(fallback?.textContent).toContain('Become a 38-0 member')
    // The store sets the price of the card: no website price and no "store price" placeholder.
    expect(fallback?.querySelector('.support-slot-sub')?.textContent).toMatch(/^Member( · Patron)? · /)
    expect(fallback?.textContent).not.toMatch(/store price/)
    expect(fallback?.textContent).not.toMatch(/R\$|US\$/)
    expect(fallback?.querySelector('.ad-membership-line')).toBeNull()
    expect(fallback?.querySelector('ins.adsbygoogle')).toBeNull()
  } finally {
    restoreRuntime()
  }
})

it.each(STORELESS_NATIVE.map((native) => [nativeStoreName(native), native] as const))(
  'leaves no pause slot, price or purchase call in a native Season without a recognized store (%s)',
  (_name, native) => {
    const restoreRuntime = nativeRuntimeOf(native)
    try {
      const view = nativeSeasonPause(807)

      expect(view.container.querySelector('.insert-season-pause')).toBeNull()
      expect(view.container.querySelector('.ad-slot')).toBeNull()
      expect(view.container.querySelector('ins.adsbygoogle')).toBeNull()
      expect(view.container.textContent).not.toMatch(PURCHASE_COPY)
      // The slot has no box of its own, so the round is whole without it: the match card with its
      // play button, then the table.
      const play = view.container.querySelector<HTMLElement>('.season-main .play-primary')
      const table = view.container.querySelector<HTMLElement>('.season-side table.standings')
      expect(play).toBeTruthy()
      expect(table).toBeTruthy()
      expect(view.container.querySelector('.season-main')?.textContent?.trim()).not.toBe('')
      fireEvent.click(play!)
      expect(view.container.querySelector('.ad-slot')).toBeNull()
    } finally {
      restoreRuntime()
    }
  },
)

it('closes the friend-challenge funnel exactly once on the terminal result', async () => {
  const gtag = vi.fn()
  ;(window as unknown as { gtag?: typeof gtag }).gtag = gtag
  const done = titleWinSeason('english', 'roundRobin')
  const config = cfgFor('english', 'roundRobin', { challenge: true })

  render(createElement(Season, {
    season: done.season,
    config,
    picks: done.picks,
    teamName: config.teamName,
    encyclopedia: false,
    rng: done.rng,
    onChange: noop,
    onHome: noop,
    onRematch: noop,
  }))

  await waitFor(() => {
    const completions = gtag.mock.calls.filter((call) => call[1] === 'friend_challenge_completed')
    expect(completions).toHaveLength(1)
    expect(completions[0][2]).toMatchObject({ mode: 'premier-league', outcome: 'champion' })
  })
})

it('never offers a Daily rematch after the final paper is closed', () => {
  setLang('en')
  const draft = fullDraft(POOLS.english(), 712)
  const xi = xiFrom(draft)
  const picks = draft.picks.filter(Boolean) as PickedPlayer[]
  const config = cfgFor('english', 'roundRobin', { daily: 1 })
  const done = buildSeason('roundRobin', 'english', POOLS.english(), 712, xi)
  playToEnd(done.season, done.rng)

  const view = render(createElement(Season, {
    season: done.season,
    config,
    picks,
    teamName: config.teamName,
    encyclopedia: false,
    rng: done.rng,
    onChange: noop,
    onHome: noop,
    onRematch: noop,
  }))
  fireEvent.keyDown(document, { key: 'Escape' })

  expect(view.getByRole('button', { name: /Reopen the extra edition/i })).toBeTruthy()
  expect(view.queryByRole('button', { name: /Rematch/i })).toBeNull()
  setLang('pt')
})

it('renders away result scorelines with the home side on the left', () => {
  setLang('en')
  const d = fullDraft(POOLS.english(), 456)
  const xi = xiFrom(d)
  const picks = d.picks.filter(Boolean) as PickedPlayer[]
  const config = cfgFor('english', 'roundRobin')
  const built = buildSeason('roundRobin', 'english', POOLS.english(), 456, xi)
  built.season.teams[1].name = 'HOME CLUB'
  built.season.history = [{
    opponent: 1,
    home: false,
    score: { homeGoals: 2, awayGoals: 3 },
    scorers: ['Away One', 'Away Two', 'Away Three'],
    oppScorers: ['Home One', 'Home Two'],
    events: [
      { minute: 12, team: 'opp', scorer: 'Home One' },
      { minute: 24, team: 'opp', scorer: 'Home Two' },
      { minute: 48, team: 'user', scorer: 'Away One' },
      { minute: 70, team: 'user', scorer: 'Away Two' },
      { minute: 88, team: 'user', scorer: 'Away Three' },
    ],
    label: 'Round 1',
  }]

  const { container } = render(createElement(Season, {
    season: built.season,
    config,
    picks,
    teamName: config.teamName,
    encyclopedia: false,
    rng: built.rng,
    onChange: noop,
    onHome: noop,
    onRematch: noop,
  }))

  const result = container.querySelector('.result-word') as HTMLElement | null
  const scoreline = result?.parentElement?.querySelector('.scoreline') as HTMLElement | null
  expect(scoreline).toBeTruthy()
  const text = scoreline?.textContent?.replace(/\s+/g, ' ') ?? ''
  expect(text.indexOf('HOME CLUB')).toBeLessThan(text.indexOf('2 × 3'))
  expect(text.indexOf('2 × 3')).toBeLessThan(text.indexOf('TEST XI'))
  expect(text.indexOf('home')).toBeLessThan(text.indexOf('away'))
})

// The member call of a won campaign in the two native runtimes: a store app keeps it (the store sells
// the membership), and a native bundle without a recognized store ends the paper without it.
it('keeps the title-win membership call in a store app and drops it in a native bundle without a store', () => {
  setLang('pt')
  const title = titleWinSeason('english', 'roundRobin')
  const config = cfgFor('english', 'roundRobin')
  const wonPaper = (onUpsell: () => void) => render(createElement(AuthCtx.Provider, { value: authValue(false) }, createElement(Season, {
    season: title.season, config, picks: title.picks, teamName: config.teamName, encyclopedia: false,
    rng: title.rng, onChange: noop, onHome: noop, onRematch: noop, onUpsell,
  })))

  for (const native of STORE_APPS) {
    const restoreRuntime = nativeRuntimeOf(native)
    try {
      const onUpsell = vi.fn()
      const view = wonPaper(onUpsell)
      fireEvent.click(view.getByRole('button', { name: /Ver benefícios de membro/i }))
      expect(onUpsell).toHaveBeenCalledWith('title_win')
      view.unmount()
    } finally {
      restoreRuntime()
    }
  }

  for (const native of STORELESS_NATIVE) {
    const restoreRuntime = nativeRuntimeOf(native)
    try {
      const onUpsell = vi.fn()
      const view = wonPaper(onUpsell)
      expect(view.container.querySelector('.title-win-upsell')).toBeNull()
      expect(view.queryByRole('button', { name: /Ver benefícios de membro/i })).toBeNull()
      expect(view.queryByText('Todas as temporadas e elencos liberados.')).toBeNull()
      expect(view.container.querySelector('.final-paper .final-headline')).toBeTruthy()
      expect(onUpsell).not.toHaveBeenCalled()
      view.unmount()
    } finally {
      restoreRuntime()
    }
  }
})

it('shows the title-win membership upsell only for non-members outside Brazilian Season', () => {
  setLang('pt')
  const englishTitle = titleWinSeason('english', 'roundRobin')
  const englishConfig = cfgFor('english', 'roundRobin')
  const onUpsell = vi.fn()

  const free = render(createElement(AuthCtx.Provider, { value: authValue(false) }, createElement(Season, {
    season: englishTitle.season,
    config: englishConfig,
    picks: englishTitle.picks,
    teamName: englishConfig.teamName,
    encyclopedia: false,
    rng: englishTitle.rng,
    onChange: noop,
    onHome: noop,
    onRematch: noop,
    onUpsell,
  })))
  expect(free.getByText('Todas as temporadas e elencos liberados.')).toBeTruthy()
  fireEvent.click(free.getByRole('button', { name: /Ver benefícios de membro/i }))
  expect(onUpsell).toHaveBeenCalledOnce()
  free.unmount()

  const member = render(createElement(AuthCtx.Provider, { value: authValue(true) }, createElement(Season, {
    season: englishTitle.season,
    config: englishConfig,
    picks: englishTitle.picks,
    teamName: englishConfig.teamName,
    encyclopedia: false,
    rng: englishTitle.rng,
    onChange: noop,
    onHome: noop,
    onRematch: noop,
    onUpsell: noop,
  })))
  expect(member.queryByText('Todas as temporadas e elencos liberados.')).toBeNull()
  member.unmount()

  const brazilTitle = titleWinSeason('brasileirao', 'season')
  const brazilConfig = cfgFor('brasileirao', 'season')
  const brazil = render(createElement(AuthCtx.Provider, { value: authValue(false) }, createElement(Season, {
    season: brazilTitle.season,
    config: brazilConfig,
    picks: brazilTitle.picks,
    teamName: brazilConfig.teamName,
    encyclopedia: false,
    rng: brazilTitle.rng,
    onChange: noop,
    onHome: noop,
    onRematch: noop,
    onUpsell: noop,
  })))
  expect(brazil.queryByText('Todas as temporadas e elencos liberados.')).toBeNull()
})

it('opens the Daily retry offer by itself once, for a free player who lost the Daily', async () => {
  setLang('pt')
  localStorage.removeItem('38-0:member-offer:daily-end:v1')
  const gtag = vi.fn()
  ;(window as unknown as { gtag?: typeof gtag }).gtag = gtag
  const dailyLoss = dailyPenaltyLossSeason()
  const dailyWin = titleWinSeason('english', 'roundRobin')
  const tree = (auth: AuthValue, onUpsell: (surface: string) => void, daily: number, built = dailyLoss) => {
    const config = cfgFor('english', 'roundRobin', { daily })
    return createElement(AuthCtx.Provider, { value: auth }, createElement(Season, {
      season: built.season,
      config,
      picks: built.picks,
      teamName: config.teamName,
      encyclopedia: false,
      rng: built.rng,
      onChange: noop,
      onHome: noop,
      onRematch: noop,
      onUpsell,
    }))
  }

  const free = vi.fn()
  const member = vi.fn()
  const winner = vi.fn()
  const first = render(tree(authValueWith({ paidResolved: true }), free, 9_031))
  const memberView = render(tree(authValueWith({ paid: true, paidResolved: true, userId: 'member' }), member, 9_032))
  const winnerView = render(tree(authValueWith({ paidResolved: true }), winner, 9_033, dailyWin))
  await waitFor(() => expect(free).toHaveBeenCalledWith('daily_retry_auto'), { timeout: 4_000 })
  expect(free).toHaveBeenCalledOnce()
  expect(member).not.toHaveBeenCalled()
  expect(winner).not.toHaveBeenCalled()
  // The automatic opening is not a click, so it logs no CTA click.
  expect(gtag.mock.calls.some(([, name]) => name === 'membership_cta_clicked')).toBe(false)
  first.unmount()
  memberView.unmount()
  winnerView.unmount()

  // A reload of the same final paper does not open the offer again.
  const again = vi.fn()
  const second = render(tree(authValueWith({ paidResolved: true }), again, 9_031))
  await new Promise((resolve) => setTimeout(resolve, 1_600))
  expect(again).not.toHaveBeenCalled()
  second.unmount()
})

// The A/B test of that moment (`daily_retry_offer_v2`, src/memberOffer.ts): the final paper of a
// lost Daily in each arm. The rule of the automatic opening has its own file
// (tests/daily-retry-offer.test.ts); the offer itself is in tests/member-offer.test.tsx.
describe('the final paper of a lost Daily under the daily_retry_offer_v2 test', () => {
  const START = Date.UTC(2026, 10, 25, 15, 0, 0)
  const dailyLoss = dailyPenaltyLossSeason()
  const dailyWin = titleWinSeason('english', 'roundRobin')
  const free = () => authValueWith({ paidResolved: true })

  // The arm of this device, as QA sets it. `null`: PostHog did not answer about the flag.
  function setArm(arm: 'control' | 'v2' | null) {
    resetRemoteFlagsForTests()
    if (arm) localStorage.setItem(REMOTE_FLAGS_OVERRIDE_KEY, JSON.stringify({ daily_retry_offer_v2: arm }))
    else localStorage.removeItem(REMOTE_FLAGS_OVERRIDE_KEY)
  }

  function forgetDevice() {
    for (const key of [REMOTE_FLAGS_OVERRIDE_KEY, '38-0:member-offer:daily-end:v1', '38-0:member-offer:daily-retry:v2']) localStorage.removeItem(key)
    resetDailyRetryOfferForTests()
    resetRemoteFlagsForTests()
  }

  /** The final paper of a Daily run. `onUpsell` hears the surface of whatever opens the offer. */
  function paper(daily: number, options: { slot?: 'x'; auth?: AuthValue; built?: typeof dailyLoss } = {}) {
    const built = options.built ?? dailyLoss
    const config = cfgFor('english', 'roundRobin', { daily, dailySlot: options.slot })
    const onUpsell = vi.fn()
    const view = render(createElement(AuthCtx.Provider, { value: options.auth ?? free() }, createElement(Season, {
      season: built.season,
      config,
      picks: built.picks,
      teamName: config.teamName,
      encyclopedia: false,
      rng: built.rng,
      onChange: noop,
      onHome: noop,
      onRematch: noop,
      onUpsell,
    })))
    return { ...view, onUpsell }
  }

  /** Lets the wait of the automatic opening pass, with room to spare. */
  function wait() {
    act(() => { vi.advanceTimersByTime(DAILY_RETRY_OFFER_DELAY_MS + 3_000) })
  }

  function track() {
    const gtag = vi.fn()
    ;(window as unknown as { gtag?: typeof gtag }).gtag = gtag
    return gtag
  }
  const ctaClicks = (gtag: ReturnType<typeof vi.fn>) => gtag.mock.calls
    .filter(([, name]) => name === 'membership_cta_clicked')
    .map(([, , payload]) => payload as Record<string, unknown>)

  const retryButton = (view: ReturnType<typeof paper>) => view.queryByRole('button', { name: /Jogar de novo/ })
  const offerCard = (view: ReturnType<typeof paper>) => view.queryByRole('button', { name: /Ver benefícios de membro/ })

  beforeEach(() => {
    setLang('pt')
    forgetDevice()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    vi.setSystemTime(START)
  })
  afterEach(() => {
    vi.useRealTimers()
    forgetDevice()
  })

  it('waits once from the end of the run: a parent that re-renders with a new callback does not restart the wait', () => {
    setArm('control')
    const built = dailyLoss
    const config = cfgFor('english', 'roundRobin', { daily: 9_105 })
    const first = vi.fn()
    const second = vi.fn()
    const tree = (onUpsell: (surface: string) => void) => createElement(AuthCtx.Provider, { value: free() }, createElement(Season, {
      season: built.season,
      config: { ...config },
      picks: built.picks,
      teamName: config.teamName,
      encyclopedia: false,
      rng: built.rng,
      onChange: noop,
      onHome: noop,
      onRematch: noop,
      onUpsell,
    }))
    const view = render(tree(first))
    act(() => { vi.advanceTimersByTime(DAILY_RETRY_OFFER_DELAY_MS - 200) })
    view.rerender(tree(second))
    act(() => { vi.advanceTimersByTime(300) })
    expect(first.mock.calls).toEqual([['daily_retry_auto']])
    expect(second).not.toHaveBeenCalled()
    act(() => { vi.advanceTimersByTime(DAILY_RETRY_OFFER_DELAY_MS + 3_000) })
    expect(first).toHaveBeenCalledOnce()
    expect(second).not.toHaveBeenCalled()
    view.unmount()
  })

  it('waits again under the arm the device turns out to have: the wait opened under one arm does not decide for the other', () => {
    setArm('v2')
    const built = dailyLoss
    const config = cfgFor('english', 'roundRobin', { daily: 9_106 })
    const onUpsell = vi.fn()
    const tree = () => createElement(AuthCtx.Provider, { value: free() }, createElement(Season, {
      season: built.season, config: { ...config }, picks: built.picks, teamName: config.teamName, encyclopedia: false,
      rng: built.rng, onChange: noop, onHome: noop, onRematch: noop, onUpsell,
    }))
    const view = render(tree())
    // A first-time player in the v2 arm is not offered it by itself; the arm then turns out to be control.
    act(() => { vi.advanceTimersByTime(DAILY_RETRY_OFFER_DELAY_MS - 200) })
    setArm('control')
    view.rerender(tree())
    wait()
    expect(onUpsell.mock.calls).toEqual([['daily_retry_auto']])
    view.unmount()
  })

  it.each([['no answer from PostHog', null], ['control', 'control']] as const)('%s: the offer opens by itself on every lost run, main and extra, and the paper keeps its card', (_name, arm) => {
    setArm(arm)
    const gtag = track()

    const first = paper(9_101)
    expect(retryButton(first)).toBeNull()
    expect(offerCard(first)).toBeTruthy()
    expect(first.getByText('Membro tem 2ª tentativa. Revanche agora 👑')).toBeTruthy()
    expect(first.onUpsell).not.toHaveBeenCalled()
    wait()
    expect(first.onUpsell.mock.calls).toEqual([['daily_retry_auto']])
    first.unmount()

    // The extra Daily of the same day, and the Daily of the next day: each opens it again.
    const extra = paper(9_101, { slot: 'x' })
    wait()
    expect(extra.onUpsell.mock.calls).toEqual([['daily_retry_auto']])
    extra.unmount()
    vi.setSystemTime(START + DAY_MS)
    const next = paper(9_102)
    wait()
    expect(next.onUpsell.mock.calls).toEqual([['daily_retry_auto']])
    // The automatic opening is not a click.
    expect(ctaClicks(gtag)).toEqual([])

    // The card of the paper: the surface and the event of before the test.
    fireEvent.click(offerCard(next)!)
    expect(next.onUpsell.mock.calls).toEqual([['daily_retry_auto'], ['daily_retry']])
    const clicks = ctaClicks(gtag)
    expect(clicks).toHaveLength(1)
    expect(clicks[0].surface).toBe('daily_retry')
    if (arm === null) {
      // Outside the test the event has no field of it.
      expect(clicks[0]).not.toHaveProperty('retry_offer_variant')
      expect(clicks[0]).not.toHaveProperty('exposure_n')
    } else {
      // In the control arm it says the arm and the three automatic openings this device saw.
      expect(clicks[0]).toEqual(expect.objectContaining({ retry_offer_variant: 'control', exposure_n: 3 }))
    }
    next.unmount()

    // A reload of a paper already seen opens nothing.
    const again = paper(9_102)
    wait()
    expect(again.onUpsell).not.toHaveBeenCalled()
  })

  it('v2: the first lost Daily opens nothing by itself, and "Jogar de novo" opens the offer', () => {
    setArm('v2')
    const gtag = track()
    const view = paper(9_201)

    wait()
    expect(view.onUpsell).not.toHaveBeenCalled()
    // "Jogar de novo" is the member call of the paper: the card is gone.
    const button = retryButton(view)!
    expect(button.textContent).toBe('★ Jogar de novo')
    expect(button.classList.contains('green')).toBe(true)
    expect(offerCard(view)).toBeNull()
    expect(view.queryByText('Membro tem 2ª tentativa. Revanche agora 👑')).toBeNull()
    // The line under it says whose attempt it is, and a screen reader hears it with the button.
    const line = button.parentElement?.querySelector('p')
    expect(line?.textContent).toBe('Membro joga o desafio de novo hoje, com outro time.')
    expect(button.getAttribute('aria-describedby')).toBe(line?.id)
    expect(line?.id).toBeTruthy()
    // It comes right under the headline: before the result card and before the share button.
    const follows = (node: Element | null) => !!node && !!(button.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING)
    expect(follows(document.querySelector('.final-paper .daily-result'))).toBe(true)
    expect(follows(document.querySelector('.final-paper .share-primary'))).toBe(true)
    expect(follows(document.querySelector('.final-paper .final-headline'))).toBe(false)

    fireEvent.click(button)
    expect(view.onUpsell.mock.calls).toEqual([['daily_retry_click']])
    expect(ctaClicks(gtag)).toEqual([expect.objectContaining({ surface: 'daily_retry_click', retry_offer_variant: 'v2', exposure_n: 0 })])
  })

  it('v2: on the second day the offer opens by itself once, and not again for 7 days', () => {
    setArm('v2')
    // Day 1.
    const day1 = paper(9_301)
    wait()
    expect(day1.onUpsell).not.toHaveBeenCalled()
    day1.unmount()

    // Day 2: the player came back.
    vi.setSystemTime(START + DAY_MS)
    const day2 = paper(9_302)
    expect(retryButton(day2)).toBeTruthy()
    act(() => { vi.advanceTimersByTime(DAILY_RETRY_OFFER_DELAY_MS - 1) })
    expect(day2.onUpsell).not.toHaveBeenCalled()
    act(() => { vi.advanceTimersByTime(1) })
    expect(day2.onUpsell.mock.calls).toEqual([['daily_retry_auto']])
    wait()
    expect(day2.onUpsell).toHaveBeenCalledOnce()
    day2.unmount()
    // The same paper after a reload.
    const reload = paper(9_302)
    wait()
    expect(reload.onUpsell).not.toHaveBeenCalled()
    reload.unmount()

    // Days 3 to 8: nothing.
    for (let day = 2; day <= 7; day++) {
      vi.setSystemTime(START + day * DAY_MS)
      const view = paper(9_301 + day)
      wait()
      expect(view.onUpsell, `day ${day + 1}`).not.toHaveBeenCalled()
      view.unmount()
    }

    // 7 days after the opening it may open again.
    vi.setSystemTime(START + 8 * DAY_MS + 60_000)
    const later = paper(9_309)
    wait()
    expect(later.onUpsell.mock.calls).toEqual([['daily_retry_auto']])
  })

  it('v2: the extra Daily never opens the offer by itself, and still has "Jogar de novo"', () => {
    setArm('v2')
    const day1 = paper(9_401)
    wait()
    day1.unmount()

    vi.setSystemTime(START + DAY_MS)
    const extra = paper(9_402, { slot: 'x' })
    wait()
    expect(extra.onUpsell).not.toHaveBeenCalled()
    fireEvent.click(retryButton(extra)!)
    expect(extra.onUpsell.mock.calls).toEqual([['daily_retry_click']])
    extra.unmount()

    // The main Daily of that day is the one that opens it.
    const main = paper(9_402)
    wait()
    expect(main.onUpsell.mock.calls).toEqual([['daily_retry_auto']])
  })

  // A native bundle without a recognized store sells nothing: the paper makes no second-attempt call
  // in either arm, and the offer does not open by itself.
  it.each(STORELESS_NATIVE.flatMap((native) => (['control', 'v2'] as const).map((arm) => [nativeStoreName(native), arm, native] as const)))(
    'a native bundle without a recognized store (%s), arm %s: no second-attempt call and no offer by itself',
    (_name, arm, native) => {
      const restoreRuntime = nativeRuntimeOf(native)
      try {
        setArm(arm)
        // A device that already came back: v2 would open the offer by itself on this run.
        localStorage.setItem('38-0:member-offer:daily-retry:v2', JSON.stringify({ days: [9_400, 9_450], autoAt: null, autoN: 0 }))
        const view = paper(9_901)
        wait()
        expect(retryButton(view)).toBeNull()
        expect(offerCard(view)).toBeNull()
        expect(view.container.querySelector('.title-win-upsell, .daily-retry-action')).toBeNull()
        expect(view.container.textContent).not.toMatch(/2ª tentativa|Membro joga|Jogar de novo|benefícios de membro|R\$|US\$|preço da loja/)
        expect(view.onUpsell).not.toHaveBeenCalled()
        // The paper is whole without the call: its headline, the result card and the share button.
        for (const part of ['.final-headline', '.daily-result', '.share-primary']) {
          expect(view.container.querySelector(`.final-paper ${part}`)).toBeTruthy()
        }
      } finally {
        restoreRuntime()
      }
    },
  )

  it.each(STORE_APPS.flatMap((native) => (['control', 'v2'] as const).map((arm) => [nativeStoreName(native), arm, native] as const)))(
    'a store app (%s), arm %s: the paper keeps its second-attempt call and the offer opens by itself',
    (_name, arm, native) => {
      const restoreRuntime = nativeRuntimeOf(native)
      try {
        setArm(arm)
        localStorage.setItem('38-0:member-offer:daily-retry:v2', JSON.stringify({ days: [9_400, 9_450], autoAt: null, autoN: 0 }))
        const view = paper(9_902)
        expect(arm === 'v2' ? retryButton(view) : offerCard(view)).toBeTruthy()
        wait()
        expect(view.onUpsell.mock.calls).toEqual([['daily_retry_auto']])
      } finally {
        restoreRuntime()
      }
    },
  )

  it('v2: a member and a player who won the Daily get no "Jogar de novo" and no offer', () => {
    setArm('v2')
    // A device that already came back, so only the player keeps the offer closed.
    localStorage.setItem('38-0:member-offer:daily-retry:v2', JSON.stringify({ days: [9_400, 9_450], autoAt: null, autoN: 0 }))
    const member = paper(9_501, { auth: authValueWith({ paid: true, paidResolved: true, userId: 'member' }) })
    const winner = paper(9_502, { built: dailyWin })
    wait()
    expect(retryButton(member)).toBeNull()
    expect(retryButton(winner)).toBeNull()
    expect(member.onUpsell).not.toHaveBeenCalled()
    expect(winner.onUpsell).not.toHaveBeenCalled()
  })

  it('v2: until the profile of the account answers, the paper is the one of before the test', () => {
    setArm('v2')
    const view = paper(9_601, { auth: authValueWith({ paidResolved: false }) })
    wait()
    expect(retryButton(view)).toBeNull()
    expect(offerCard(view)).toBeTruthy()
    expect(view.onUpsell).not.toHaveBeenCalled()
  })

  it.each([
    ['pt', '★ Jogar de novo', 'Membro joga o desafio de novo hoje, com outro time.'],
    ['en', '★ Play again', 'Members play the challenge again today, with another team.'],
    ['es', '★ Jugar de nuevo', 'Los miembros juegan el desafío otra vez hoy, con otro equipo.'],
  ] as const)('v2 in %s: the button and its line', (lang, label, line) => {
    setArm('v2')
    setLang(lang)
    paper(9_701)
    const action = document.querySelector('.final-paper .daily-retry-action')!
    expect(action.querySelector('button')?.textContent).toBe(label)
    expect(action.querySelector('p')?.textContent).toBe(line)
  })

  it('a Daily that ended notes its day on the device in every arm, also when the player won', () => {
    setArm(null)
    paper(9_801, { built: dailyWin }).unmount()
    paper(9_802, { auth: authValueWith({ paid: true, paidResolved: true, userId: 'member' }) }).unmount()
    expect(JSON.parse(localStorage.getItem('38-0:member-offer:daily-retry:v2')!).days).toEqual([9_801, 9_802])
  })
})

it('shows the Daily retry membership upsell only to non-members after a loss', () => {
  const dailyLoss = dailyPenaltyLossSeason()
  const dailyConfig = cfgFor('english', 'roundRobin', { daily: 25 })

  for (const [lang, kicker, copy] of [
    ['pt', 'faltou pouco demais', 'Membro tem 2ª tentativa. Revanche agora 👑'],
    ['en', 'so close', 'Members get a 2nd attempt. Rematch now 👑'],
    ['es', 'faltó muy poco', 'Los miembros tienen un 2º intento. Revancha ahora 👑'],
  ] as const) {
    setLang(lang)
    const free = render(createElement(AuthCtx.Provider, { value: authValue(false) }, createElement(Season, {
      season: dailyLoss.season,
      config: dailyConfig,
      picks: dailyLoss.picks,
      teamName: dailyConfig.teamName,
      encyclopedia: false,
      rng: dailyLoss.rng,
      onChange: noop,
      onHome: noop,
      onRematch: noop,
      onUpsell: noop,
    })))
    expect(free.getByText(kicker)).toBeTruthy()
    expect(free.getByText(copy)).toBeTruthy()
    free.unmount()
  }

  setLang('pt')
  const gtag = vi.fn()
  ;(window as unknown as { gtag?: typeof gtag }).gtag = gtag
  const onUpsell = vi.fn()
  const free = render(createElement(AuthCtx.Provider, { value: authValue(false) }, createElement(Season, {
    season: dailyLoss.season,
    config: dailyConfig,
    picks: dailyLoss.picks,
    teamName: dailyConfig.teamName,
    encyclopedia: false,
    rng: dailyLoss.rng,
    onChange: noop,
    onHome: noop,
    onRematch: noop,
    onUpsell,
  })))
  fireEvent.click(free.getByRole('button', { name: /Ver benefícios de membro/i }))
  expect(onUpsell).toHaveBeenCalledOnce()
  expect(onUpsell).toHaveBeenCalledWith('daily_retry')
  expect(gtag).toHaveBeenCalledWith('event', 'membership_cta_clicked', expect.objectContaining({ surface: 'daily_retry' }))
  free.unmount()

  const member = render(createElement(AuthCtx.Provider, { value: authValue(true) }, createElement(Season, {
    season: dailyLoss.season,
    config: dailyConfig,
    picks: dailyLoss.picks,
    teamName: dailyConfig.teamName,
    encyclopedia: false,
    rng: dailyLoss.rng,
    onChange: noop,
    onHome: noop,
    onRematch: noop,
    onUpsell: noop,
  })))
  expect(member.queryByText('Membro tem 2ª tentativa. Revanche agora 👑')).toBeNull()
  member.unmount()

  const dailyWin = titleWinSeason('english', 'roundRobin')
  const winner = render(createElement(AuthCtx.Provider, { value: authValue(false) }, createElement(Season, {
    season: dailyWin.season,
    config: dailyConfig,
    picks: dailyWin.picks,
    teamName: dailyConfig.teamName,
    encyclopedia: false,
    rng: dailyWin.rng,
    onChange: noop,
    onHome: noop,
    onRematch: noop,
    onUpsell: noop,
  })))
  expect(winner.queryByText('Membro tem 2ª tentativa. Revanche agora 👑')).toBeNull()
  expect(winner.queryByText('Todas as temporadas e elencos liberados.')).toBeNull()
})

// ─────────────────────────────────────────────────────────────────────────────────────────────
describe('Standalone screens mount', () => {
  it('Home', () => {
    expect(() =>
      render(createElement(Home, {
        onStart: noop, onContinue: noop, onTrophies: noop,
      })),
    ).not.toThrow()
  })

  it('Home cold load defaults to World Cup', async () => {
    localStorage.removeItem('38-0:last-config')
    render(createElement(Home, {
      onStart: noop, onContinue: noop, onTrophies: noop,
    }))
    await waitFor(() => expect(location.search).toBe('?play=world-cup'))
  })

  it('places the Home 1A ad slots after the Jogar block and hides every slot for members', () => {
    setLang('pt')
    const onUpsell = vi.fn()
    const props = {
      onStart: noop,
      onContinue: noop,
      onTrophies: noop,
      onMultiplayer: noop,
      onUpsell,
    }
    const free = render(createElement(AuthCtx.Provider, { value: authValue(false) }, createElement(Home, props)))
    const daily = free.container.querySelector<HTMLElement>('.home-daily-card')
    const bandSection = free.container.querySelector<HTMLElement>('.h1a-insert.is-band')
    const band = free.container.querySelector<HTMLElement>('.insert-home-band')
    const bandInsert = band?.querySelector<HTMLElement>('ins.adsbygoogle')
    const billboard = free.container.querySelector<HTMLElement>('.insert-home-billboard')
    const rail = free.container.querySelector<HTMLElement>('.h1a-rail .insert-home-rail')
    const railInsert = rail?.querySelector<HTMLElement>('ins.adsbygoogle')
    const leaderboard = free.container.querySelector<HTMLElement>('.insert-home-leaderboard')
    const leaderboardInsert = leaderboard?.querySelector<HTMLElement>('ins.adsbygoogle')
    const solo = free.container.querySelector<HTMLElement>('#campeonatos')
    const memberLine = free.container.querySelector<HTMLElement>('.h1a-member')
    const footer = free.container.querySelector<HTMLElement>('.h1a-footer')
    const multiplayer = free.container.querySelector<HTMLElement>('.h1a-multi')

    // The band follows the whole "Jogar" block (owner, 17/11), as a responsive unit.
    expect(daily!.compareDocumentPosition(bandSection!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(multiplayer!.compareDocumentPosition(bandSection!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(bandSection!.compareDocumentPosition(solo!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(bandInsert?.getAttribute('data-ad-slot')).toBe(AD_SLOTS.homeBand)
    expect(bandInsert?.getAttribute('data-ad-format')).toBe('horizontal')
    expect(bandInsert?.getAttribute('data-full-width-responsive')).toBe('true')
    expect(band?.style.width).toBe('')
    expect(bandInsert?.style.height).toBe('')
    // The billboard sits between the solo grid and the member line, so no two ads touch.
    expect(solo!.compareDocumentPosition(billboard!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(billboard!.compareDocumentPosition(memberLine!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(billboard?.querySelector('ins')?.getAttribute('data-ad-slot')).toBe(AD_SLOTS.homeBand)
    // The half-page rail reuses the homeSide unit at 300×600.
    expect(railInsert?.getAttribute('data-ad-slot')).toBe(AD_SLOTS.homeSide)
    expect(rail?.style.width).toBe('300px')
    expect(railInsert?.style.height).toBe('600px')
    // The leaderboard above the footer reuses the footer unit at 728×90.
    expect(leaderboardInsert?.getAttribute('data-ad-slot')).toBe(AD_SLOTS.footer)
    expect(leaderboard?.style.width).toBe('728px')
    expect(leaderboardInsert?.style.height).toBe('90px')
    expect(leaderboard!.compareDocumentPosition(footer!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

    // Every slot names itself and offers the way out of ads, routed to the member offer.
    const slots = [...free.container.querySelectorAll<HTMLElement>('.h1a-insert .ad-slot')]
    expect(slots).toHaveLength(4)
    for (const slot of slots) {
      expect(slot.querySelector('.ad-tag')?.textContent).toBe('publicidade')
      expect(slot.querySelector('.ad-membership-line')).toBeNull()
      fireEvent.click(within(slot).getByRole('button', { name: 'Remover anúncios →' }))
    }
    expect(onUpsell).toHaveBeenCalledTimes(4)
    expect(onUpsell.mock.calls.every(([surface]) => surface === 'ad_slot')).toBe(true)
    free.unmount()

    const member = render(createElement(AuthCtx.Provider, { value: authValue(true) }, createElement(Home, props)))
    expect(member.container.querySelector('.h1a-insert')).toBeNull()
    expect(member.container.querySelector('.ad-slot')).toBeNull()
    expect(member.container.querySelector('ins.adsbygoogle')).toBeNull()
    expect(member.container.querySelector('.h1a-rail')).toBeNull()
    expect(member.container.textContent).not.toMatch(/publicidade|Remover anúncios/i)
    member.unmount()

    let mobileMatches = true
    const mediaListener = vi.fn()
    const matchMedia = vi.spyOn(window, 'matchMedia').mockImplementation((query) => ({
      matches: mobileMatches,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: mediaListener,
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }))
    try {
      const mobileTree = () => createElement(
        AuthCtx.Provider,
        { value: authValue(false) },
        createElement(Home, props),
      )
      const mobile = render(mobileTree())
      // Phone: the band on top, then two rectangles below the fold. No rail, billboard or leaderboard.
      expect(mobile.container.querySelector('.h1a-insert.is-band')).toBeTruthy()
      expect(mobile.container.querySelector('.insert-home-rail')).toBeNull()
      expect(mobile.container.querySelector('.insert-home-billboard')).toBeNull()
      expect(mobile.container.querySelector('.insert-home-leaderboard')).toBeNull()
      const rectangle = mobile.container.querySelector<HTMLElement>('.insert-home-side')
      expect(rectangle?.querySelector('ins')?.getAttribute('data-ad-slot')).toBe(AD_SLOTS.homeSide)
      expect(rectangle?.style.width).toBe('300px')
      const lower = mobile.container.querySelector<HTMLElement>('.insert-home-rectangle')
      expect(lower?.querySelector('ins')?.getAttribute('data-ad-slot')).toBe(AD_SLOTS.footer)
      expect(lower?.querySelector('ins')?.style.height).toBe('250px')
      const mobileBand = mobile.container.querySelector<HTMLElement>(`ins[data-ad-slot="${AD_SLOTS.homeBand}"]`)
      expect(mobileBand?.getAttribute('data-full-width-responsive')).toBe('true')
      expect(mediaListener).not.toHaveBeenCalled()

      // The placements are decided at mount: a resize never adds or moves a requested unit.
      mobileMatches = false
      mobile.rerender(mobileTree())
      expect(mobile.container.querySelector(`ins[data-ad-slot="${AD_SLOTS.homeBand}"]`)).toBe(mobileBand)
      expect(mobile.container.querySelector('.insert-home-rail')).toBeNull()
      mobile.unmount()
    } finally {
      matchMedia.mockRestore()
    }

    // A store app shows the membership card in the place of every unit: the store sells it.
    for (const native of STORE_APPS) {
      const restoreRuntime = nativeRuntimeOf(native)
      try {
        onUpsell.mockClear()
        const fallback = render(createElement(
          AuthCtx.Provider,
          { value: authValue(false) },
          createElement(Home, props),
        ))
        const fallbackRail = fallback.container.querySelector<HTMLButtonElement>('button.insert-home-rail.ad-support')

        expect(fallbackRail?.style.width).toBe('300px')
        expect(fallbackRail?.querySelector('.ad-tag')?.textContent).toBe(L('membro', 'member', 'miembro'))
        expect(fallbackRail?.textContent).toContain(L('Vire membro do 38-0', 'Become a 38-0 member', 'Hazte miembro de 38-0'))
        expect(fallbackRail?.querySelector('.support-slot-sub')?.textContent).toMatch(/^Membro( · Patrono)? · /)
        expect(fallbackRail?.textContent).not.toMatch(/preço da loja/)
        expect(fallbackRail?.textContent).not.toMatch(/R\$|US\$/)
        expect(fallbackRail?.querySelector('ins.adsbygoogle')).toBeNull()
        fireEvent.click(fallbackRail!)
        expect(onUpsell).toHaveBeenCalledWith('ad_slot')
        // The member line stays in a store app, with its button and without a website price: the
        // store shows its own price on the offer.
        const storeLine = fallback.container.querySelector<HTMLElement>('.h1a-member')
        expect(storeLine?.querySelector('h2')?.textContent).toMatch(/Membro 38-0: mais jogo, zero anúncios/)
        expect(storeLine?.querySelector('.h1a-member-price')).toBeNull()
        expect(storeLine?.textContent).not.toMatch(/R\$|US\$|grátis/)
        fireEvent.click(within(storeLine!).getByRole('button', { name: 'Assinar →' }))
        expect(onUpsell).toHaveBeenLastCalledWith('home_member_band', undefined)
        fallback.unmount()
      } finally {
        restoreRuntime()
      }
    }

    // A native bundle without a recognized store sells nothing, so no unit turns into a card. Each
    // placement keeps its empty box, which `.h1a-insert:empty` of Home.css takes out of the page (as it
    // does on the website for a unit with no ad), and the page itself is whole.
    for (const native of STORELESS_NATIVE) {
      const restoreRuntime = nativeRuntimeOf(native)
      try {
        onUpsell.mockClear()
        const storeless = render(createElement(
          AuthCtx.Provider,
          { value: authValue(false) },
          createElement(Home, props),
        ))
        expect(storeless.container.querySelector('.ad-slot')).toBeNull()
        expect(storeless.container.querySelector('.ad-support')).toBeNull()
        expect(storeless.container.querySelector('ins.adsbygoogle')).toBeNull()
        const boxes = [...storeless.container.querySelectorAll<HTMLElement>('.h1a-insert')]
        expect(boxes.length).toBeGreaterThan(0)
        expect(boxes.every((box) => box.matches('.h1a-insert:empty'))).toBe(true)
        // The rail column holds nothing but its empty box, the other selector of that rule.
        expect(storeless.container.querySelector('.h1a-rail')?.matches('.h1a-rail:has(> .h1a-insert:empty)')).toBe(true)
        expect(storeless.container.textContent).not.toMatch(/publicidade|Remover anúncios|Vire membro do 38-0|R\$|US\$|preço da loja/i)
        // Nor a member line: no pitch, no button, no price, no payment method, no trial. The line is
        // not in the page at all, so the column of the solo grid closes over it (its children are
        // spaced by `gap`): what is left in that column is the grid and the empty ad boxes.
        expect(storeless.container.querySelector('.h1a-member, .h1a-member-cta, .h1a-member-price, .h1a-member-lifetime')).toBeNull()
        expect(storeless.container.textContent).not.toMatch(/Assinar|Membro 38-0|Seja membro|Vire membro|grátis|PIX|cartão/i)
        const lowerColumn = [...storeless.container.querySelector('.h1a-lower-main')!.children]
        expect(lowerColumn.filter((child) => !child.matches('.h1a-insert:empty')).map((child) => child.id)).toEqual(['campeonatos'])
        expect(storeless.container.querySelector('.home-daily-card')).toBeTruthy()
        expect(storeless.container.querySelector('.h1a-multi')).toBeTruthy()
        expect(storeless.container.querySelector('#campeonatos')).toBeTruthy()
        expect(onUpsell).not.toHaveBeenCalled()
        storeless.unmount()
      } finally {
        restoreRuntime()
      }
    }
  })

  // 38nil.fun has no AdSense approval: the Home must leave no ad slot, no rail column and no
  // membership fallback in the place of a slot. 38zero.com.br keeps every slot.
  it.each([
    ['a phone', true],
    ['a desktop', false],
  ] as const)('Home shows no ad slot and no rail column on 38nil.fun, on %s', (_name, phone) => {
    setLang('pt')
    const matchMedia = vi.spyOn(window, 'matchMedia').mockImplementation((query) => ({
      matches: phone,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }))
    onTestFinished(() => {
      matchMedia.mockRestore()
      vi.unstubAllGlobals()
    })
    const props = { onStart: noop, onContinue: noop, onTrophies: noop, onMultiplayer: noop, onUpsell: noop }
    const homeOn = (hostname: string) => {
      vi.stubGlobal('location', { ...location, hostname })
      return render(createElement(AuthCtx.Provider, { value: authValue(false) }, createElement(Home, props)))
    }

    for (const hostname of ['38nil.fun', 'www.38nil.fun']) {
      const blocked = homeOn(hostname)
      // The page itself is there: only the ad slots are missing.
      expect(blocked.container.querySelector('.home-daily-card')).toBeTruthy()
      expect(blocked.container.querySelector('.h1a-lower')).toBeTruthy()
      expect(blocked.container.querySelector('.h1a-insert')).toBeNull()
      expect(blocked.container.querySelector('.h1a-rail')).toBeNull()
      expect(blocked.container.querySelector('.has-rail')).toBeNull()
      expect(blocked.container.querySelector('.ad-slot')).toBeNull()
      expect(blocked.container.querySelector('ins.adsbygoogle')).toBeNull()
      expect(blocked.container.textContent).not.toMatch(/publicidade|Remover anúncios/i)
      blocked.unmount()
    }

    const allowed = homeOn('38zero.com.br')
    const placements = [...allowed.container.querySelectorAll<HTMLElement>('.h1a-insert')]
      .map((slot) => slot.className.replace('h1a-insert ', ''))
    expect(placements).toEqual(phone
      ? ['is-band', 'is-rectangle', 'is-rectangleLower']
      : ['is-band', 'is-billboard', 'is-rail', 'is-leaderboard'])
    expect(allowed.container.querySelectorAll('.h1a-insert ins.adsbygoogle')).toHaveLength(placements.length)
    expect(Boolean(allowed.container.querySelector('.h1a-rail'))).toBe(!phone)
    expect(Boolean(allowed.container.querySelector('.h1a-lower.has-rail'))).toBe(!phone)
    allowed.unmount()
  })

  // The Home offers the queue only while the server says it has it and it is open
  // (src/quickPlayLaunch.ts): the last multiplayer answer carried `quickPlayStartsAt`, in the past.
  describe('Home 1A "Jogar agora"', () => {
    const LABELS = [['pt', 'Jogar agora →', 'Jogar →'], ['en', 'Play now →', 'Play →'], ['es', 'Jugar ahora →', 'Jugar →']] as const
    const mountCard = () => {
      const onMultiplayer = vi.fn()
      const onQuickPlay = vi.fn()
      const props = { onStart: noop, onContinue: noop, onTrophies: noop, onMultiplayer, onQuickPlay, onUpsell: noop }
      const view = render(createElement(AuthCtx.Provider, { value: authValue(false) }, createElement(Home, props)))
      return { view, onMultiplayer, onQuickPlay, card: within(view.container.querySelector<HTMLElement>('.h1a-multi')!) }
    }
    beforeEach(() => {
      localStorage.removeItem(QUICK_PLAY_LAUNCH_KEY)
      resetQuickPlayLaunchForTests()
    })
    afterEach(() => {
      vi.useRealTimers()
      localStorage.removeItem(QUICK_PLAY_LAUNCH_KEY)
      resetQuickPlayLaunchForTests()
      setLang('pt')
    })

    it('enters the single queue of the multiplayer, not the lobby, once the server has the queue open', () => {
      noteServerQuickPlay('2026-11-01T03:00:00.000Z')
      for (const [lang, name] of LABELS) {
        setLang(lang)
        const { view, card, onMultiplayer, onQuickPlay } = mountCard()
        fireEvent.click(card.getByRole('button', { name }))
        expect(onQuickPlay).toHaveBeenCalledTimes(1)
        expect(onMultiplayer).not.toHaveBeenCalled()
        view.unmount()
      }
    })

    it.each([
      ['a server that never said it has the queue', null],
      ['a queue that opens later', new Date(Date.now() + 86_400_000).toISOString()],
    ])('keeps "Jogar", which opens the lobby, with %s', (_case, startsAt) => {
      if (startsAt) noteServerQuickPlay(startsAt)
      for (const [lang, quickName, name] of LABELS) {
        setLang(lang)
        const { view, card, onMultiplayer, onQuickPlay } = mountCard()
        expect(card.queryByRole('button', { name: quickName })).toBeNull()
        fireEvent.click(card.getByRole('button', { name }))
        expect(onMultiplayer).toHaveBeenCalledTimes(1)
        expect(onQuickPlay).not.toHaveBeenCalled()
        view.unmount()
      }
    })

    it('changes on the open Home when an answer says the queue is open, and back when a server without it answers', () => {
      setLang('pt')
      const { view, card } = mountCard()
      expect(card.getByRole('button', { name: 'Jogar →' })).toBeTruthy()
      act(() => noteServerQuickPlay('2026-11-01T03:00:00.000Z'))
      expect(card.getByRole('button', { name: 'Jogar agora →' })).toBeTruthy()
      // An answer without the field: an older server took over (a rollback).
      act(() => noteServerQuickPlay(undefined))
      expect(card.getByRole('button', { name: 'Jogar →' })).toBeTruthy()
      expect(card.queryByRole('button', { name: 'Jogar agora →' })).toBeNull()
      view.unmount()
    })

    it('lights up on the open Home at the moment the queue opens, with no request', () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
      setLang('pt')
      noteServerQuickPlay(new Date(Date.now() + 60_000).toISOString())
      const { view, card } = mountCard()
      expect(card.getByRole('button', { name: 'Jogar →' })).toBeTruthy()
      act(() => { vi.advanceTimersByTime(59_000) })
      expect(card.getByRole('button', { name: 'Jogar →' })).toBeTruthy()
      act(() => { vi.advanceTimersByTime(2_000) })
      expect(card.getByRole('button', { name: 'Jogar agora →' })).toBeTruthy()
      view.unmount()
    })
  })

  it('Home 1A sends every ★ member item of a free player to the upsell handler with its surface', () => {
    setLang('pt')
    const gtag = vi.fn()
    ;(window as unknown as { gtag?: typeof gtag }).gtag = gtag
    const onUpsell = vi.fn()
    const onMultiplayer = vi.fn()
    const props = { onStart: noop, onContinue: noop, onTrophies: noop, onMultiplayer, onUpsell }
    const free = render(createElement(AuthCtx.Provider, { value: authValue(false) }, createElement(Home, props)))
    const card = within(free.container.querySelector<HTMLElement>('.h1a-multi')!)

    // A locked item stays visible and clickable, marked with the ★, and the click opens the offer.
    for (const [chip, surface] of [
      ['champions', 'multiplayer_champions'],
      ['libertadores', 'multiplayer_libertadores'],
      ['private', 'multiplayer_private_room'],
    ] as const) {
      const button = free.container.querySelector<HTMLButtonElement>(`[data-multiplayer-chip="${chip}"]`)!
      expect(button.className).toContain('is-member')
      expect(button.textContent).toContain('★')
      fireEvent.click(button)
      expect(onUpsell).toHaveBeenLastCalledWith(surface)
      expect(gtag).toHaveBeenCalledWith('event', 'membership_cta_clicked', expect.objectContaining({ surface }))
    }
    expect(onMultiplayer).not.toHaveBeenCalled()

    // The free competitions and "Jogar" open the lobby; the code box joins a room.
    fireEvent.click(free.container.querySelector<HTMLButtonElement>('[data-multiplayer-chip="worldcup"]')!)
    fireEvent.click(card.getByRole('button', { name: 'Jogar →' }))
    expect(onMultiplayer).toHaveBeenCalledTimes(2)
    fireEvent.change(card.getByRole('textbox', { name: 'Código da sala' }), { target: { value: 'ab-c1 2' } })
    fireEvent.click(card.getByRole('button', { name: 'Entrar na sala' }))
    expect(onMultiplayer).toHaveBeenLastCalledWith('ABC12')

    // The member line sells with the real price and its own surface, in one line: the free × member
    // table is on /benefits only.
    const memberLine = within(free.container.querySelector<HTMLElement>('.h1a-member')!)
    expect(memberLine.getByRole('heading', { name: /Membro 38-0: mais jogo, zero anúncios/ })).toBeTruthy()
    expect(free.container.querySelector('.h1a-member-price')?.textContent).toMatch(/\d/)
    fireEvent.click(memberLine.getByRole('button', { name: 'Assinar →' }))
    expect(onUpsell).toHaveBeenLastCalledWith('home_member_band', undefined)
    expect(free.queryByRole('table')).toBeNull()
    free.unmount()

    // A member meets no lock: the same chips open the lobby and no offer appears.
    onUpsell.mockClear()
    onMultiplayer.mockClear()
    const member = render(createElement(AuthCtx.Provider, { value: authValue(true) }, createElement(Home, props)))
    for (const chip of ['champions', 'libertadores', 'private']) {
      const button = member.container.querySelector<HTMLButtonElement>(`[data-multiplayer-chip="${chip}"]`)!
      expect(button.className).not.toContain('is-member')
      expect(button.textContent).not.toContain('★')
      fireEvent.click(button)
    }
    expect(onUpsell).not.toHaveBeenCalled()
    expect(onMultiplayer).toHaveBeenCalledTimes(3)
    expect(member.container.querySelector('.h1a-member')).toBeNull()
    expect(member.container.textContent).not.toMatch(/Seja membro|Vire membro|Assinar/)
    member.unmount()
  })

  it('Home 1A prints the edition line with the Daily number and the squad collection', () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(Date.UTC(2026, 8, 27, 15, 0, 0))
      setLang('pt')
      const view = render(createElement(Home, { onStart: noop, onContinue: noop, onTrophies: noop }))
      const edition = view.container.querySelector('.h1a-edition')
      expect(edition?.textContent).toContain('domingo, 27 de setembro de 2026')
      expect(edition?.textContent).toContain(`Edição nº ${todaysChallenge('wc', Date.now()).number}`)
      expect(edition?.textContent).toMatch(/1\.400\+ elencos · \d{4}–\d{4}/)
    } finally {
      vi.useRealTimers()
    }
  })

  it('places the Trophies band immediately after the lifetime tiles and hides it for members', () => {
    const free = render(createElement(AuthCtx.Provider, { value: authValue(false) }, createElement(Trophies, { onBack: noop })))
    const tiles = free.container.querySelector<HTMLElement>('.trophy-tiles')
    const band = free.container.querySelector<HTMLElement>('.insert-trophies')
    const insert = band?.querySelector<HTMLElement>('ins.adsbygoogle')

    expect(tiles?.nextElementSibling).toBe(band)
    expect(insert?.getAttribute('data-ad-slot')).toBe(AD_SLOTS.trophies)
    expect(insert?.getAttribute('data-ad-format')).toBe('horizontal')
    expect(band?.style.width).toBe('728px')
    expect(insert?.style.height).toBe('90px')
    free.unmount()

    const member = render(createElement(AuthCtx.Provider, { value: authValue(true) }, createElement(Trophies, { onBack: noop })))
    expect(member.container.querySelector('.insert-trophies')).toBeNull()
  })

  it('Home exposes localized campaign shortcuts in the redesigned panels', () => {
    for (const language of LANGS) {
      setLang(language)
      const onTrophies = vi.fn()
      const view = render(createElement(Home, {
        onStart: noop,
        onContinue: noop,
        onTrophies,
        onMultiplayer: noop,
        onRanking: noop,
      }))

      expect(view.getByRole('heading', { name: L('SUA CAMPANHA', 'YOUR CAMPAIGN', 'TU CAMPAÑA') })).toBeTruthy()
      // "ranking geral" now lives in the expanded leaderboard footer (owner, 16/07), which only
      // renders with leaderboard data — its callback is exercised by the home-leaderboard suite.
      fireEvent.click(view.container.querySelector<HTMLButtonElement>('.home-campaign-best')!)

      expect(onTrophies).toHaveBeenCalledOnce()
      view.unmount()
    }
    setLang('pt')
  })

  it('Home renders localized legal footer links for every language', () => {
    const hrefs = {
      pt: { privacy: '/privacidade', terms: '/termos', about: '/sobre' },
      en: { privacy: '/privacy-policy', terms: '/terms', about: '/about' },
      es: { privacy: '/privacidade', terms: '/termos', about: '/sobre' },
    } as const

    for (const language of LANGS) {
      setLang(language)
      const view = render(createElement(Home, {
        onStart: noop,
        onContinue: noop,
        onTrophies: noop,
      }))

      expect(view.getByRole('link', {
        name: L('Privacidade', 'Privacy', 'Privacidad'),
      }).getAttribute('href')).toBe(hrefs[language].privacy)
      expect(view.getByRole('link', {
        name: L('Termos', 'Terms', 'Términos'),
      }).getAttribute('href')).toBe(hrefs[language].terms)
      expect(view.getByRole('link', {
        name: L('Sobre', 'About', 'Acerca de'),
      }).getAttribute('href')).toBe(hrefs[language].about)
      expect(view.getByRole('link', {
        name: L('Contato', 'Contact', 'Contacto'),
      }).getAttribute('href')).toBe('mailto:pedro@38zero.com.br')

      view.unmount()
    }
    setLang('pt')
  })

  it('Home keeps the extra Daily time-locked before 12:00 in every language', () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(Date.UTC(2026, 6, 18, 14, 0, 0))
      for (const language of LANGS) {
        setLang(language)
        const view = render(createElement(Home, {
          onStart: noop,
          onContinue: noop,
          onTrophies: noop,
          onMultiplayer: noop,
        }))

        const tabs = view.getAllByRole('tab')
        expect(tabs[0].textContent).toBe(L('Principal', 'Main', 'Principal'))
        expect(tabs[1].textContent).toContain(L('Extra · 12h', 'Extra · 12:00', 'Extra · 12h'))
        fireEvent.click(tabs[1])
        expect(view.container.querySelector('.daily-done')?.textContent).toContain(L(
          'LIBERA ÀS 12H DE BRASÍLIA',
          'UNLOCKS AT 12:00 BRASÍLIA',
          'SE ABRE A LAS 12H DE BRASILIA',
        ))
        expect(view.container.querySelector('.home-daily-card.is-locked')).not.toBeNull()
        expect(view.container.querySelector('.home-daily-card .daily-play')).toBeNull()
        view.unmount()
      }
    } finally {
      setLang('pt')
      vi.useRealTimers()
    }
  })

  it('Home solo grid lists no season 7 competition before engine v8 starts, and gains them at the moment it starts', async () => {
    setLang('pt')
    launchFlags.br2026Ready = true
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    try {
      // Five seconds before the start the server reported.
      vi.setSystemTime(Date.parse('2026-11-30T02:59:55.000Z'))
      resetEngineScheduleForTests()
      noteServerEngineSchedule({ version: ENGINE_VERSION, startsAt: '2026-11-30T03:00:00.000Z' })
      const view = render(createElement(AuthCtx.Provider, { value: authValue(true) }, createElement(Home, {
        onStart: noop,
        onContinue: noop,
        onTrophies: noop,
        onMultiplayer: noop,
      })))
      const order = () => Array.from(view.container.querySelectorAll('.h1a-solo-grid [data-competition]'))
        .map((node) => node.getAttribute('data-competition'))
      expect(order()).toEqual([
        'brasileirao', 'libertadores', 'premier-league', 'copa-do-mundo', 'copa-do-brasil', 'fa-cup',
        'champions-league', 'copa-america', 'mundial-de-clubes', 'eurocopa', 'temporada-brasileira', 'temporada-inglesa',
      ])
      // NOVO marks the newest cards of the grid: three before the moment, the seven of season 7 after it.
      const newCards = () => Array.from(view.container.querySelectorAll('.h1a-solo-grid [data-competition]'))
        .filter((node) => within(node as HTMLElement).queryByText(L('NOVO', 'NEW', 'NUEVO')))
        .map((node) => node.getAttribute('data-competition'))
      expect(newCards()).toEqual(['copa-america', 'mundial-de-clubes', 'eurocopa'])
      await act(async () => { await vi.advanceTimersByTimeAsync(5_500) })
      expect(order()).toEqual([
        'brasileirao', 'libertadores', 'sul-americana', 'premier-league', 'bundesliga', 'serie-a', 'ligue-1', 'mls', 'liga-mx', 'argentina', 'copa-do-mundo', 'copa-do-brasil', 'fa-cup',
        'champions-league', 'copa-america', 'mundial-de-clubes', 'eurocopa', 'temporada-brasileira', 'temporada-inglesa',
      ])
      expect(newCards()).toEqual(['sul-americana', 'bundesliga', 'serie-a', 'ligue-1', 'mls', 'liga-mx', 'argentina'])
      view.unmount()
    } finally {
      vi.useRealTimers()
      resetEngineScheduleForTests()
    }
  })

  it('Home solo grid exposes every competition, with ★ locks for free players only', () => {
    setLang('pt')
    launchFlags.br2026Ready = true
    const view = render(createElement(AuthCtx.Provider, { value: authValue(true) }, createElement(Home, {
      onStart: noop,
      onContinue: noop,
      onTrophies: noop,
      onMultiplayer: noop,
    })))

    expect(view.getByRole('heading', { name: 'Jogar sozinho' })).toBeTruthy()
    const order = Array.from(view.container.querySelectorAll('.h1a-solo-grid [data-competition]'))
      .map((node) => node.getAttribute('data-competition'))
    expect(order).toEqual([
      'brasileirao', 'libertadores', 'sul-americana', 'premier-league', 'bundesliga', 'serie-a', 'ligue-1', 'mls', 'liga-mx', 'argentina', 'copa-do-mundo', 'copa-do-brasil', 'fa-cup',
      'champions-league', 'copa-america', 'mundial-de-clubes', 'eurocopa', 'temporada-brasileira', 'temporada-inglesa',
    ])

    // A member sees no lock: the member-only cards carry no ★ MEMBRO badge.
    for (const id of ['temporada-brasileira', 'temporada-inglesa', 'eurocopa', 'sul-americana']) {
      expect(within(competitionButton(view, id)).queryByText('MEMBRO')).toBeNull()
    }
    const euroCard = competitionButton(view, 'eurocopa')
    expect(within(euroCard).getByText(L('Eurocopa', 'UEFA Euro', 'Eurocopa'))).toBeTruthy()
    // With the seven of season 7 on the grid, NOVO is theirs alone: seven badges on the screen.
    for (const id of ['bundesliga', 'serie-a', 'ligue-1', 'mls', 'liga-mx', 'argentina', 'sul-americana']) {
      expect(within(competitionButton(view, id)).getByText('NOVO')).toBeTruthy()
    }
    for (const id of ['copa-america', 'mundial-de-clubes', 'eurocopa']) {
      expect(within(competitionButton(view, id)).queryByText('NOVO')).toBeNull()
    }
    expect(within(view.container.querySelector('.h1a-solo-grid') as HTMLElement).getAllByText('NOVO')).toHaveLength(7)
    // Libertadores has been out since June: its NOVO badge is gone.
    expect(within(competitionButton(view, 'libertadores')).queryByText('NOVO')).toBeNull()
    expect(competitionButton(view, 'copa-america').disabled).toBe(false)
    expect(competitionButton(view, 'mundial-de-clubes').disabled).toBe(false)

    for (const [id, sheetTitle] of [
      ['brasileirao', 'Brasileirão Clássico'],
      ['copa-do-brasil', 'Copa do Brasil'],
      ['temporada-brasileira', 'Temporada Brasileira'],
      ['libertadores', 'Libertadores'],
      ['premier-league', 'Premier League'],
      ['bundesliga', 'Bundesliga'],
      ['serie-a', 'Serie A'],
      ['ligue-1', 'Ligue 1'],
      ['mls', 'MLS'],
      ['liga-mx', 'Liga MX'],
      ['argentina', 'Campeonato Argentino'],
      ['fa-cup', 'FA Cup'],
      ['champions-league', 'Champions League'],
      ['eurocopa', 'Eurocopa'],
      ['temporada-inglesa', 'Temporada Inglesa'],
      ['copa-do-mundo', 'Copa do Mundo'],
      ['copa-america', 'Copa América'],
      ['mundial-de-clubes', 'Copa do Mundo de Clubes'],
      ['sul-americana', 'Copa Sul-Americana'],
    ] as const) {
      const card = competitionButton(view, id)
      expect(card.disabled).toBe(false)
      fireEvent.click(card)
      const sheet = configSheet(view)
      expect(sheet.getByText('FICHA DA CAMPANHA')).toBeTruthy()
      expect(sheet.getByRole('heading', { level: 2, name: sheetTitle })).toBeTruthy()
      if (id === 'brasileirao') {
        expect(sheet.queryByRole('heading', { level: 2, name: 'Pontos Corridos' })).toBeNull()
      }
      fireEvent.click(sheet.getByRole('button', { name: /Fechar/i }))
    }

    // No member line for a member.
    expect(view.queryByRole('heading', { name: /mais jogo, zero anúncios/ })).toBeNull()
    view.unmount()

    const onUpsell = vi.fn()
    const free = render(createElement(AuthCtx.Provider, { value: authValue(false) }, createElement(Home, {
      onStart: noop,
      onContinue: noop,
      onTrophies: noop,
      onMultiplayer: noop,
      onUpsell,
    })))
    expect(free.getByRole('heading', { name: /mais jogo, zero anúncios/ })).toBeTruthy()
    // A locked card stays visible and clickable: the click opens the member offer, never the sheet.
    // The Copa Sudamericana is a member cup in solo play, and from season 7 the Libertadores too
    // (tests/libertadores-member-cup.test.tsx covers both sides of that start).
    for (const id of ['temporada-brasileira', 'temporada-inglesa', 'eurocopa', 'sul-americana', 'libertadores']) {
      const card = competitionButton(free, id)
      expect(within(card).getByText(L('MEMBRO', 'MEMBER', 'MIEMBRO'))).toBeTruthy()
      expect(card.className).toContain('is-member-competition')
      expect(card.disabled).toBe(false)
      fireEvent.click(card)
    }
    // The Libertadores lock has a surface of its own; the others share the one they had.
    expect(onUpsell.mock.calls.map(([surface]) => surface)).toEqual([...Array(4).fill('home_locked_mode'), 'solo_libertadores'])
    expect(free.queryByRole('dialog', { name: /Ficha da campanha/i })).toBeNull()
    for (const id of ['champions-league', 'copa-do-mundo']) {
      expect(within(competitionButton(free, id)).queryByText('MEMBRO')).toBeNull()
    }
  })

  it('Home can return from the standalone Copa do Brasil card to Brasileirão', () => {
    setLang('pt')
    launchFlags.br2026Ready = true
    localStorage.clear()
    const view = render(createElement(Home, {
      onStart: noop,
      onContinue: noop,
      onTrophies: noop,
      onMultiplayer: noop,
    }))

    fireEvent.click(competitionButton(view, 'copa-do-brasil'))
    fireEvent.click(configSheet(view).getByRole('button', { name: /Fechar/i }))
    expect(competitionButton(view, 'copa-do-brasil').className).toContain('is-selected')

    fireEvent.click(competitionButton(view, 'brasileirao'))
    expect(competitionButton(view, 'brasileirao').className).toContain('is-selected')
    expect(competitionButton(view, 'copa-do-brasil').className).not.toContain('is-selected')
  })

  it('Home changes ?play= with the competition and keeps the state of the history entry', () => {
    setLang('pt')
    localStorage.clear()
    const entry = { screen: 'home' }
    history.replaceState(entry, '', '/')
    const view = render(createElement(Home, { onStart: noop, onContinue: noop, onTrophies: noop, onMultiplayer: noop }))

    for (const [cardId, playKey] of [['copa-do-brasil', 'copa-do-brasil'], ['brasileirao', 'brasileirao']]) {
      fireEvent.click(competitionButton(view, cardId))
      expect(location.search).toBe(`?play=${playKey}`)
      expect(history.state).toEqual(entry)
    }
  })

  it.each([
    ['temporada-brasileira', 'temporada-brasileira'],
    ['english-season', 'temporada-inglesa'],
    ['euro', 'eurocopa'],
  ] as const)('Home preserves the locked member intent for ?play=%s', (playKey, cardId) => {
    setLang('pt')
    launchFlags.br2026Ready = true
    localStorage.clear()
    history.replaceState(null, '', `/?play=${playKey}`)
    const onStart = vi.fn()
    const onUpsell = vi.fn()
    const view = render(createElement(AuthCtx.Provider, { value: authValue(false) }, createElement(Home, {
      onStart,
      onContinue: noop,
      onTrophies: noop,
      onMultiplayer: noop,
      onUpsell,
    })))

    expect(competitionButton(view, cardId).className).toContain('is-selected')
    fireEvent.click(view.container.querySelector<HTMLButtonElement>('.home-campaign-start')!)
    expect(onStart).not.toHaveBeenCalled()
    expect(onUpsell).toHaveBeenCalledOnce()
    expect(location.search).toBe(`?play=${playKey}`)
  })

  it.each([
    ['copaamerica', 'copa-america', 'Copa América'],
    ['clubworldcup', 'mundial-de-clubes', 'Club World Cup'],
  ] as const)('lets a non-member start %s from Home in every language', (mode, cardId, englishName) => {
    for (const language of LANGS) {
      setLang(language)
      const onStart = vi.fn()
      const onUpsell = vi.fn()
      const view = render(createElement(AuthCtx.Provider, { value: authValue(false) }, createElement(Home, {
        onStart, onContinue: noop, onTrophies: noop, onMultiplayer: noop, onUpsell,
      })))
      const card = competitionButton(view, cardId)
      expect(card.disabled).toBe(false)
      expect(within(card).queryByText(L('MEMBRO', 'MEMBER', 'MIEMBRO'))).toBeNull()
      expect(within(card).getByText(mode === 'copaamerica' ? 'Copa América' : L('Copa do Mundo de Clubes', englishName, 'Copa Mundial de Clubes'))).toBeTruthy()
      fireEvent.click(card)
      const sheet = configSheet(view)
      expect(sheet.getByRole('button', { name: new RegExp(mode === 'copaamerica' ? '16' : '32') })).toBeTruthy()
      fireEvent.click(sheet.getByRole('button', { name: new RegExp(L('ROLAR O SORTEIO', 'ROLL THE DRAFT', 'TIRAR EL SORTEO')) }))
      expect(onStart).toHaveBeenCalledWith(expect.objectContaining({ league: mode, mode }))
      expect(onUpsell).not.toHaveBeenCalled()
      view.unmount()
    }
  })

  it('lets a member start the Euro campaign from the shared competition card', () => {
    setLang('pt')
    const onStart = vi.fn()
    const view = render(createElement(AuthCtx.Provider, { value: authValue(true) }, createElement(Home, {
      onStart,
      onContinue: noop,
      onTrophies: noop,
      onMultiplayer: noop,
    })))

    fireEvent.click(competitionButton(view, 'eurocopa'))
    fireEvent.click(configSheet(view).getByRole('button', { name: /ROLAR O SORTEIO/i }))

    expect(onStart).toHaveBeenCalledWith(expect.objectContaining({ league: 'euro', mode: 'euro' }))
  })

  it('BackButton preserves link and ghost variants with a localized label', () => {
    setLang('es')
    const onBack = vi.fn()
    const view = render(createElement(BackButton, { onClick: onBack, className: 'ranking-back' }))
    const link = view.getByRole('button', { name: '← volver' })
    expect(link.className).toBe('link-btn ranking-back')
    fireEvent.click(link)
    expect(onBack).toHaveBeenCalledOnce()

    view.rerender(createElement(BackButton, { onClick: onBack, variant: 'ghost' }))
    expect(view.getByRole('button', { name: '← volver' }).className).toBe('btn mini ghost')
    setLang('pt')
  })

  it('Home shows Libertadores open for non-members until season 7, without the NOVO badge', () => {
    // The day the Libertadores opened to everyone, months before engine v8 makes it a member cup:
    // the start is the one the build carries (2026-11-30), not the open season of this file.
    resetEngineScheduleForTests()
    vi.useFakeTimers()
    try {
      vi.setSystemTime(Date.UTC(2026, 5, 26, 12, 0, 0))
      localStorage.setItem('38-0:last-config', JSON.stringify({
        league: 'selecoes',
        modeByLeague: { selecoes: 'worldcup' },
        formationId: '4-3-3',
        style: 'balanced',
        teamName: 'TEST XI',
        encyclopedia: false,
        manager: false,
        stars: false,
      }))
      let started: GameConfig | null = null
      const view = render(createElement(AuthCtx.Provider, { value: authValue(false) }, createElement(Home, {
        onStart: (config: GameConfig) => { started = config },
        onContinue: noop,
        onTrophies: noop,
      })))

      expect(within(competitionButton(view, 'libertadores')).queryByText('NOVO')).toBeNull()
      fireEvent.click(competitionButton(view, 'libertadores'))
      fireEvent.click(configSheet(view).getByRole('button', { name: /ROLAR O SORTEIO/i }))

      expect(started).toMatchObject({ league: 'libertadores', mode: 'libertadores' })
    } finally {
      vi.useRealTimers()
    }
  })

  it('Home applies the season preset without forcing the draft edition', () => {
    localStorage.setItem(scopedStorageKey('38-0:last-config', 'member'), JSON.stringify({
      league: 'selecoes',
      modeByLeague: { selecoes: 'worldcup' },
      formationId: '3-4-3',
      style: 'offensive',
      teamName: 'TEST XI',
      encyclopedia: true,
      manager: true,
      stars: true,
    }))
    let started: GameConfig | null = null
    const view = render(createElement(AuthCtx.Provider, { value: authValue(true) }, createElement(Home, {
      onStart: (config: GameConfig) => { started = config },
      onContinue: noop,
      onTrophies: noop,
    })))

    fireEvent.click(competitionButton(view, 'temporada-brasileira'))
    fireEvent.click(configSheet(view).getByRole('button', { name: /ROLAR O SORTEIO/i }))

    expect(started).toMatchObject({
      league: 'brasileirao',
      mode: 'season',
      formationId: '4-3-3',
      style: 'balanced',
      encyclopedia: true,
      manager: false,
      stars: false,
    })
  })

  it('Home lets non-members start the World Cup in encyclopedia mode', () => {
    localStorage.removeItem('38-0:last-config')
    let started: GameConfig | null = null
    const view = render(createElement(AuthCtx.Provider, { value: authValue(false) }, createElement(Home, {
      onStart: (config: GameConfig) => { started = config },
      onContinue: noop,
      onTrophies: noop,
    })))

    fireEvent.click(campaignChip(view, 3))
    fireEvent.click(configSheet(view).getByRole('button', { name: /^Enciclopédia 🧠/ }))
    fireEvent.click(configSheet(view).getByRole('button', { name: /ROLAR O SORTEIO/i }))

    expect(started).toMatchObject({
      league: 'selecoes',
      mode: 'worldcup',
      encyclopedia: true,
    })
  })

  it('Home hides the 2026 era selectors while BR2026_READY is false', () => {
    setLang('pt')
    localStorage.removeItem('38-0:last-config')
    let started: GameConfig | null = null
    const view = render(createElement(AuthCtx.Provider, { value: authValue(false) }, createElement(Home, {
      onStart: (config: GameConfig) => { started = config },
      onContinue: noop,
      onTrophies: noop,
    })))

    fireEvent.click(competitionButton(view, 'brasileirao'))
    const sheet = configSheet(view)
    expect(sheet.queryByText('Brasileirão 2026')).toBeNull()
    expect(sheet.getByRole('button', { name: /^Mata-Mata/ })).toBeTruthy()
    expect(sheet.getByRole('button', { name: /^Copa do Brasil/ })).toBeTruthy()

    fireEvent.click(sheet.getByRole('button', { name: /ROLAR O SORTEIO/i }))
    expect(started).toMatchObject({ league: 'brasileirao', mode: 'roundRobin' })
  })

  it('Home offers the Brasileirão 2026 era and starts the 20-club pool when ready', () => {
    launchFlags.br2026Ready = true
    localStorage.setItem('38-0:last-config', JSON.stringify({
      league: 'brasileirao',
      modeByLeague: { brasileirao: 'roundRobin' },
      formationId: '4-3-3',
      style: 'balanced',
      teamName: 'TEST XI',
      encyclopedia: false,
      manager: false,
      stars: true,
    }))
    let started: GameConfig | null = null
    const view = render(createElement(AuthCtx.Provider, { value: authValue(false) }, createElement(Home, {
      onStart: (config: GameConfig) => { started = config },
      onContinue: noop,
      onTrophies: noop,
    })))

    fireEvent.click(competitionButton(view, 'brasileirao'))
    fireEvent.click(configSheet(view).getByRole('button', { name: /^Brasileirão 2026/ }))
    expect(configSheet(view).getByRole('heading', { level: 2, name: 'Brasileirão 2026' })).toBeTruthy()
    expect(configSheet(view).queryByRole('button', { name: /^Copa do Brasil/ })).toBeNull()
    expect(configSheet(view).queryByRole('button', { name: /^Mata-Mata/ })).toBeNull()

    fireEvent.click(configSheet(view).getByRole('button', { name: /ROLAR O SORTEIO/i }))
    expect(started).toMatchObject({ league: 'brasileirao2026', mode: 'roundRobin' })
  })

  it('Home hides Stars for the 2026 Brasileirão era and restores it for classic', () => {
    launchFlags.br2026Ready = true
    setLang('pt')
    localStorage.setItem('38-0:last-config', JSON.stringify({
      league: 'brasileirao',
      modeByLeague: { brasileirao: 'roundRobin' },
      formationId: '4-3-3',
      style: 'balanced',
      teamName: 'TEST XI',
      encyclopedia: false,
      manager: false,
      stars: true,
    }))
    let started: GameConfig | null = null
    const view = render(createElement(AuthCtx.Provider, { value: authValue(false) }, createElement(Home, {
      onStart: (config: GameConfig) => { started = config },
      onContinue: noop,
      onTrophies: noop,
    })))

    fireEvent.click(competitionButton(view, 'brasileirao'))
    fireEvent.click(configSheet(view).getByRole('button', { name: /^Mais opções/ }))
    expect(configSheet(view).getByRole('button', { name: /^Estrelas ⭐/ })).toBeTruthy()

    fireEvent.click(configSheet(view).getByRole('button', { name: /^Brasileirão 2026/ }))
    expect(configSheet(view).queryByRole('button', { name: /^Estrelas ⭐/ })).toBeNull()

    fireEvent.click(configSheet(view).getByRole('button', { name: /ROLAR O SORTEIO/i }))
    expect(started).toMatchObject({ league: 'brasileirao2026', stars: false })

    fireEvent.click(configSheet(view).getByRole('button', { name: /^Brasileirão Clássico/ }))
    expect(configSheet(view).getByRole('button', { name: /^Estrelas ⭐/ })).toBeTruthy()
  })

  it('Home hides Stars for World Cup 2026 and restores it for the Classic World Cup', () => {
    launchFlags.br2026Ready = true
    setLang('pt')
    localStorage.setItem('38-0:last-config', JSON.stringify({
      league: 'selecoes',
      modeByLeague: { selecoes: 'worldcup' },
      formationId: '4-3-3',
      style: 'balanced',
      teamName: 'TEST XI',
      encyclopedia: false,
      manager: false,
      stars: true,
    }))
    let started: GameConfig | null = null
    const view = render(createElement(AuthCtx.Provider, { value: authValue(false) }, createElement(Home, {
      onStart: (config: GameConfig) => { started = config },
      onContinue: noop,
      onTrophies: noop,
    })))

    fireEvent.click(competitionButton(view, 'copa-do-mundo'))
    // The squad choice sits behind "Mais opções".
    fireEvent.click(configSheet(view).getByRole('button', { name: /^Mais opções/ }))
    expect(configSheet(view).getByRole('button', { name: /^Estrelas ⭐/ })).toBeTruthy()

    fireEvent.click(configSheet(view).getByRole('button', { name: /^Copa do Mundo 2026/ }))
    expect(configSheet(view).queryByRole('button', { name: /^Estrelas ⭐/ })).toBeNull()

    fireEvent.click(configSheet(view).getByRole('button', { name: /ROLAR O SORTEIO/i }))
    expect(started).toMatchObject({ league: 'wc2026', mode: 'worldcup', stars: false })

    fireEvent.click(configSheet(view).getByRole('button', { name: /^Copa do Mundo Clássica/ }))
    expect(configSheet(view).getByRole('button', { name: /^Estrelas ⭐/ })).toBeTruthy()
  })

  it('Home Daily Challenge starts a complete season for members', () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(Date.UTC(2026, 6, 10, 12, 0, 0))
      localStorage.setItem(scopedStorageKey('38-0:last-config', 'member'), JSON.stringify({
        league: 'selecoes',
        modeByLeague: { selecoes: 'worldcup' },
        formationId: '3-4-3',
        style: 'offensive',
        teamName: 'TEST XI',
        encyclopedia: true,
        manager: true,
        stars: true,
      }))
      let started = null as GameConfig | null
      const view = render(createElement(AuthCtx.Provider, { value: authValue(true) }, createElement(Home, {
        onStart: (config: GameConfig) => { started = config },
        onContinue: noop,
        onTrophies: noop,
      })))

      fireEvent.click(competitionButton(view, 'temporada-brasileira'))
      fireEvent.click(configSheet(view).getByRole('button', { name: /Fechar/i }))
      fireEvent.click(view.getByRole('button', { name: /JOGAR O DESAFIO/i }))

      expect(started).toMatchObject({
        mode: 'season',
        encyclopedia: true,
        manager: false,
        stars: false,
      })
      expect(started?.daily).toBe(25)
      expect(started?.seed).toBeTypeOf('number')
    } finally {
      vi.useRealTimers()
    }
  })

  it('Home offers a tracked Daily rematch CTA only to free players who are out of attempts', () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(Date.UTC(2026, 6, 17, 12, 0, 0))
      localStorage.clear()
      setLang('pt')
      const challenge = todaysChallenge('wc', Date.now())
      recordDailyPlay(challenge.group, challenge.dayIndex)
      const gtag = vi.fn()
      ;(window as unknown as { gtag?: typeof gtag }).gtag = gtag
      const onUpsell = vi.fn()

      const free = render(createElement(AuthCtx.Provider, { value: authValue(false) }, createElement(Home, {
        onStart: noop,
        onContinue: noop,
        onTrophies: noop,
        onMultiplayer: noop,
        onUpsell,
      })))
      expect(free.getByText('✓ feito hoje — volta amanhã')).toBeTruthy()
      fireEvent.click(free.getByRole('button', { name: '2ª tentativa' }))
      expect(onUpsell).toHaveBeenCalledOnce()
      expect(onUpsell).toHaveBeenCalledWith('daily_retry_home')
      expect(gtag).toHaveBeenCalledWith('event', 'membership_cta_clicked', expect.objectContaining({ surface: 'daily_retry_home' }))
      free.unmount()

      localStorage.clear()
      setLang('pt')
      recordDailyPlay(challenge.group, challenge.dayIndex, 'member')
      recordDailyPlay(challenge.group, challenge.dayIndex, 'member')
      const member = render(createElement(AuthCtx.Provider, { value: authValue(true) }, createElement(Home, {
        onStart: noop,
        onContinue: noop,
        onTrophies: noop,
        onMultiplayer: noop,
        onUpsell: noop,
      })))
      expect(member.getByText('✓ feito hoje — volta amanhã')).toBeTruthy()
      expect(member.queryByRole('button', { name: '2ª tentativa' })).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  // The second attempt of the Daily on the Home, in the three runtimes: the website and a store app
  // sell it; a native bundle without a recognized store says the challenge is done, and nothing else.
  it('Home offers the second attempt on the website and in a store app, and never in a native bundle without a store', () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(Date.UTC(2026, 6, 17, 12, 0, 0))
      setLang('pt')
      const challenge = todaysChallenge('wc', Date.now())
      const playedHome = (onUpsell: () => void) => {
        localStorage.clear()
        recordDailyPlay(challenge.group, challenge.dayIndex)
        return render(createElement(AuthCtx.Provider, { value: authValue(false) }, createElement(Home, {
          onStart: noop, onContinue: noop, onTrophies: noop, onMultiplayer: noop, onUpsell,
        })))
      }

      for (const native of STORE_APPS) {
        const restoreRuntime = nativeRuntimeOf(native)
        try {
          const onUpsell = vi.fn()
          const view = playedHome(onUpsell)
          fireEvent.click(view.getByRole('button', { name: '2ª tentativa' }))
          expect(onUpsell).toHaveBeenCalledWith('daily_retry_home')
          expect(view.container.querySelector('.h1a-daily-retry')?.textContent).not.toMatch(/R\$|US\$/)
          view.unmount()
        } finally {
          restoreRuntime()
        }
      }

      for (const native of STORELESS_NATIVE) {
        const restoreRuntime = nativeRuntimeOf(native)
        try {
          const onUpsell = vi.fn()
          const view = playedHome(onUpsell)
          expect(view.getByText('✓ feito hoje — volta amanhã')).toBeTruthy()
          expect(view.queryByRole('button', { name: '2ª tentativa' })).toBeNull()
          expect(view.container.querySelector('.h1a-daily-retry')).toBeNull()
          expect(view.container.querySelector('.home-daily-card')?.textContent).not.toMatch(/2ª tentativa|Dá pra fazer melhor|Membro|membro|R\$|US\$/)
          expect(onUpsell).not.toHaveBeenCalled()
          view.unmount()
        } finally {
          restoreRuntime()
        }
      }
    } finally {
      vi.useRealTimers()
    }
  })

  // A members-only Daily in the same three runtimes. The card is locked in all of them; only where
  // a membership sells does it carry the button that opens the offer.
  it('Home keeps a members-only Daily locked without an unlock button in a native bundle without a store', () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(seasonDailyTimeFor('brasileirao'))
      setLang('pt')
      const lockedHome = (onUpsell: () => void, onStart: () => void) => {
        localStorage.clear()
        localStorage.setItem('38-0:last-config', JSON.stringify({
          league: 'brasileirao', modeByLeague: { brasileirao: 'season' }, formationId: '4-3-3', style: 'balanced',
          teamName: 'TEST XI', encyclopedia: false, manager: false, stars: false,
        }))
        return render(createElement(AuthCtx.Provider, { value: authValue(false) }, createElement(Home, {
          onStart, onContinue: noop, onTrophies: noop, onUpsell,
        })))
      }

      for (const native of STORE_APPS) {
        const restoreRuntime = nativeRuntimeOf(native)
        try {
          const onUpsell = vi.fn()
          const view = lockedHome(onUpsell, noop)
          expect(view.container.querySelector('.home-daily-card.is-locked')).not.toBeNull()
          fireEvent.click(view.getByRole('button', { name: /LIBERAR DESAFIO/i }))
          expect(onUpsell).toHaveBeenCalledOnce()
          view.unmount()
        } finally {
          restoreRuntime()
        }
      }

      for (const native of STORELESS_NATIVE) {
        const restoreRuntime = nativeRuntimeOf(native)
        try {
          const onUpsell = vi.fn()
          const onStart = vi.fn()
          const view = lockedHome(onUpsell, onStart)
          const card = view.container.querySelector<HTMLElement>('.home-daily-card.is-locked')
          expect(card).not.toBeNull()
          expect(view.queryByRole('button', { name: /LIBERAR DESAFIO|JOGAR O DESAFIO/i })).toBeNull()
          expect(card!.querySelector('.h1a-daily-unlock')).toBeNull()
          // The card still says whose challenge it is, in the place of the button and under it.
          expect(card!.querySelector('.h1a-daily-actions .daily-done')?.textContent).toBe('★ SÓ PRA MEMBROS')
          expect(card!.textContent).toContain('Temporadas completas são exclusivas pra membros.')
          expect(card!.textContent).not.toMatch(/R\$|US\$|preço da loja|Assinar|Vire membro|Seja membro/)
          expect(onUpsell).not.toHaveBeenCalled()
          expect(onStart).not.toHaveBeenCalled()
          view.unmount()
        } finally {
          restoreRuntime()
        }
      }
    } finally {
      vi.useRealTimers()
    }
  })

  // A members-only Daily seen from the other slot: the extra of the day is a Season, open, and rides
  // in the strip at the foot of the 1A card. Its ★ is a buy button on the website and in a store
  // app, and only a label in a native bundle without a store.
  it('Home shows the ★ of a members-only Daily in the other-slot strip as a label in a native bundle without a store', () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(seasonExtraDailyTime())
      setLang('pt')
      const stripOf = (onUpsell: () => void, onStart: () => void) => {
        localStorage.clear()
        localStorage.setItem('38-0:last-config', JSON.stringify({
          league: 'brasileirao', modeByLeague: { brasileirao: 'season' }, formationId: '4-3-3', style: 'balanced',
          teamName: 'TEST XI', encyclopedia: false, manager: false, stars: false,
        }))
        const view = render(createElement(AuthCtx.Provider, { value: authValue(false) }, createElement(Home, {
          onStart, onContinue: noop, onTrophies: noop, onUpsell,
        })))
        const strip = view.container.querySelector<HTMLElement>('.home-daily-card .h1a-daily-other')!
        expect(within(strip).getByRole('button', { name: 'Ver o desafio extra' })).toBeTruthy()
        expect(strip.querySelector('.h1a-daily-other-kicker')?.textContent).toMatch(/^DESAFIO EXTRA #\d+$/)
        expect(strip.textContent).not.toContain('🔒')
        return { view, strip }
      }

      const sellingRuntimes: Array<[string, NativeStore | null]> = [['web', null], ...STORE_APPS.map((native) => [nativeStoreName(native), native] as [string, NativeStore])]
      for (const [name, native] of sellingRuntimes) {
        const restoreRuntime = native ? nativeRuntimeOf(native) : noop
        try {
          const onUpsell = vi.fn()
          const onStart = vi.fn()
          const { view, strip } = stripOf(onUpsell, onStart)
          const star = within(strip).getByRole('button', { name: 'Liberar o desafio com Membro' })
          expect(star.classList.contains('is-member'), name).toBe(true)
          expect(star.textContent).toBe('★ Liberar →')
          expect(strip.querySelector('.h1a-daily-other-status'), name).toBeNull()
          fireEvent.click(star)
          expect(onUpsell, name).toHaveBeenCalledOnce()
          expect(onUpsell.mock.calls[0][0]).toBe('daily')
          expect(onStart).not.toHaveBeenCalled()
          // The card of that Daily keeps its own unlock button where a membership sells.
          fireEvent.click(within(strip).getByRole('button', { name: 'Ver o desafio extra' }))
          expect(view.container.querySelector('.home-daily-card.is-locked .h1a-daily-unlock'), name).not.toBeNull()
          view.unmount()
        } finally {
          restoreRuntime()
        }
      }

      for (const native of STORELESS_NATIVE) {
        const restoreRuntime = nativeRuntimeOf(native)
        try {
          const onUpsell = vi.fn()
          const onStart = vi.fn()
          const { view, strip } = stripOf(onUpsell, onStart)
          const name = nativeStoreName(native)
          expect(within(strip).queryByRole('button', { name: 'Liberar o desafio com Membro' }), name).toBeNull()
          expect(strip.querySelector('.h1a-daily-other-play'), name).toBeNull()
          // The only control left in the strip opens the card of that Daily, never the offer.
          expect(within(strip).getAllByRole('button').map((button) => button.getAttribute('aria-label'))).toEqual(['Ver o desafio extra'])
          expect(strip.querySelector('.h1a-daily-other-status')?.textContent, name).toBe('★ membros')
          expect(strip.textContent).not.toMatch(/Liberar|R\$|US\$|Assinar|Vire membro|Seja membro/)
          fireEvent.click(strip.querySelector('.h1a-daily-other-status')!)
          // Opening that Daily from the strip shows the same locked card as the main one, no buy button.
          fireEvent.click(within(strip).getByRole('button', { name: 'Ver o desafio extra' }))
          const card = view.container.querySelector<HTMLElement>('.home-daily-card.is-locked')
          expect(card, name).not.toBeNull()
          expect(card!.querySelector('.h1a-daily-unlock'), name).toBeNull()
          expect(card!.querySelector('.h1a-daily-actions .daily-done')?.textContent, name).toBe('★ SÓ PRA MEMBROS')
          expect(onUpsell, name).not.toHaveBeenCalled()
          expect(onStart, name).not.toHaveBeenCalled()
          view.unmount()
        } finally {
          restoreRuntime()
        }
      }
    } finally {
      vi.useRealTimers()
    }
  })

  it.each([
    ['brasileirao', 'Temporada Brasileira'],
    ['english', 'Temporada Inglesa'],
  ] as const)('Home keeps a saved members-only %s Daily gated for non-members', (savedLeague, expectedCompetition) => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(seasonDailyTimeFor(savedLeague))
      localStorage.setItem('38-0:last-config', JSON.stringify({
        league: savedLeague,
        modeByLeague: { [savedLeague]: 'season' },
        formationId: '4-3-3',
        style: 'balanced',
        teamName: 'TEST XI',
        encyclopedia: false,
        manager: false,
        stars: false,
      }))
      let started: GameConfig | null = null
      const onUpsell = vi.fn()
      const view = render(createElement(AuthCtx.Provider, { value: authValue(false) }, createElement(Home, {
        onStart: (config: GameConfig) => { started = config },
        onContinue: noop,
        onTrophies: noop,
        onUpsell,
      })))

      expect(view.container.querySelector('.daily-comp')?.textContent).toBe(expectedCompetition)
      expect(view.container.querySelector('.home-daily-card.is-locked')).not.toBeNull()
      fireEvent.click(view.getByRole('button', { name: /LIBERAR DESAFIO/i }))
      expect(started).toBeNull()
      expect(onUpsell).toHaveBeenCalledOnce()
    } finally {
      vi.useRealTimers()
    }
  })

  it('Home shows the normal play button when a non-member Daily draws Eurocopa', () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(euroDailyTime())
      localStorage.clear()
      setLang('en')
      localStorage.setItem('38-0:last-config', JSON.stringify({
        league: 'euro',
        modeByLeague: { euro: 'euro' },
        formationId: '4-3-3',
        style: 'balanced',
        teamName: 'TEST XI',
        encyclopedia: false,
        manager: false,
        stars: false,
      }))
      let started: GameConfig | null = null
      const onUpsell = vi.fn()
      const view = render(createElement(AuthCtx.Provider, { value: authValue(false) }, createElement(Home, {
        onStart: (config: GameConfig) => { started = config },
        onContinue: noop,
        onTrophies: noop,
        onUpsell,
      })))

      expect(view.container.querySelector('.home-daily-card.is-locked')).toBeNull()
      expect(view.queryByRole('button', { name: /UNLOCK CHALLENGE/i })).toBeNull()
      fireEvent.click(view.getByRole('button', { name: /PLAY THE CHALLENGE/i }))
      expect(started).toMatchObject({ league: 'euro', mode: 'euro' })
      expect(onUpsell).not.toHaveBeenCalled()
      view.unmount()
    } finally {
      setLang('pt')
      vi.useRealTimers()
    }
  })

  it('World Cup group-phase play button follows the group round counter', () => {
    const d = fullDraft(POOLS.wc2026(), 321)
    const xi = xiFrom(d)
    const picks = d.picks.filter(Boolean) as PickedPlayer[]
    const config = cfgFor('wc2026', 'worldcup')
    const fresh = buildSeason('worldcup', 'wc2026', POOLS.wc2026(), 321, xi)
    fresh.season.groups!.round = 1

    const { getByRole } = render(createElement(Season, {
      season: fresh.season, config, picks, teamName: config.teamName, encyclopedia: false,
      rng: fresh.rng, onChange: noop, onHome: noop, onRematch: noop,
    }))

    expect(getByRole('button', { name: /Jogar rodada 2/i })).toBeTruthy()
  })

  it('Trophies', () => {
    expect(() => render(createElement(Trophies, { onBack: noop }))).not.toThrow()
  })

  it('Trophies includes multiplayer campaigns in the wall', () => {
    const strongSolo = Array.from({ length: 20 }, (_, i) => ({
      kind: 'single',
      teamName: `Solo ${i}`,
      mode: 'roundRobin',
      league: 'english',
      w: 38,
      d: 0,
      l: 0,
      outcome: 'PERFEITO',
      date: `2026-06-${String(i + 1).padStart(2, '0')}`,
      games: 38,
    }))
    localStorage.setItem('38-0:campanhas', JSON.stringify([...strongSolo, {
      kind: 'multiplayer',
      teamName: 'pedro',
      mode: 'libertadores',
      league: 'libertadores',
      w: 4,
      d: 1,
      l: 1,
      outcome: 'ELIMINADO',
      date: '2026-07-01',
      games: 6,
      competition: 'libertadores',
      roomCode: 'ABC123',
      roomCapacity: 32,
      multiplayerPlayers: 8,
      multiplayerChampion: 'Rival FC',
    }]))
    localStorage.setItem('38-0:carreira', JSON.stringify({
      campaigns: 20,
      games: 6,
      wins: 4,
      draws: 1,
      losses: 1,
      titles: 20,
      unbeaten: 0,
      perfects: 0,
      bestStreak: 0,
      byComp: {
        'single|english|roundRobin': { played: 20, titles: 20 },
        'multiplayer|libertadores|libertadores': { played: 1, titles: 0 },
      },
    }))
    try {
      const { getByRole, getByText } = render(createElement(Trophies, { onBack: noop }))
      expect(getByRole('tab', { name: /Tudo/i }).textContent).toContain('21')
      fireEvent.click(getByRole('tab', { name: /Multiplayer/i }))
      expect(getByText(/Copa Libertadores · ABC123/)).toBeTruthy()
      expect(getByText(/campeão: Rival FC/)).toBeTruthy()
    } finally {
      localStorage.removeItem('38-0:campanhas')
      localStorage.removeItem('38-0:carreira')
    }
  })

  it('Trophies uses the localized English competition label for multiplayer campaigns', () => {
    setLang('en')
    localStorage.setItem('38-0:campanhas', JSON.stringify([{
      kind: 'multiplayer',
      teamName: 'alex',
      mode: 'roundRobin',
      league: 'english',
      w: 38,
      d: 0,
      l: 0,
      outcome: 'PERFEITO',
      date: '2026-07-25',
      games: 38,
      competition: 'english',
      roomCode: 'ENG123',
      roomCapacity: 20,
      multiplayerPlayers: 4,
      multiplayerChampion: 'alex',
    }]))
    try {
      const { getByText } = render(createElement(Trophies, { onBack: noop }))
      expect(getByText(new RegExp(`${L('Premier League', 'Premier League', 'Premier League')} · ENG123`))).toBeTruthy()
    } finally {
      localStorage.removeItem('38-0:campanhas')
    }
  })

  it('Challenge landing (valid payload)', () => {
    const payload = makeChallenge({
      league: 'wc2026', mode: 'worldcup', seed: 42, daily: 3, stars: false,
      team: 'TEST XI', pts: 21, w: 7, d: 0, l: 1, gd: 11, pos: 0, star: 'Pelé',
    })
    expect(() => render(createElement(Challenge, { payload, onAccept: noop, onHome: noop }))).not.toThrow()
  })

  it('Challenge landing (broken link → friendly fallback, no crash)', () => {
    expect(() => render(createElement(Challenge, { payload: null, onAccept: noop, onHome: noop }))).not.toThrow()
  })

  it.each([false, true])('Ranking mounts on both modes (member %s)', async (paid) => {
    supabaseSwitch.offline = true
    onTestFinished(() => { supabaseSwitch.offline = false })
    const view = render(createElement(AuthCtx.Provider, { value: authValue(paid) }, createElement(Ranking, {
      onBack: noop, onMultiplayer: noop, onPlayDaily: noop, onLeagues: noop, onPassport: noop, onMedals: noop,
    })))
    await waitFor(() => expect(view.container.querySelector('.ranking-board')).toBeTruthy())
    fireEvent.click(view.getByRole('tab', { name: /Multiplayer/ }))
    await waitFor(() => expect(view.container.querySelector('.ranking-side .ranking-passport-card')).toBeTruthy())
    view.unmount()
  })

  it.each([false, true])('Passport mounts with twenty pages (member %s)', async (paid) => {
    supabaseSwitch.offline = true
    onTestFinished(() => { supabaseSwitch.offline = false })
    const view = render(createElement(AuthCtx.Provider, { value: authValue(paid) }, createElement(Passport, {
      onBack: noop, onUpsell: noop, onMultiplayer: noop,
    })))
    await waitFor(() => expect(view.container.querySelectorAll('.passport-page')).toHaveLength(20))
    expect(view.container.querySelector('.passport-unlock') === null).toBe(paid)
    view.unmount()
  })
})

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Team naming is a signed-in perk (owner, 16/07): logged out the field is locked with a login
// nudge and the squad keeps its generic name; signed in, the account nick becomes the default
// (typed names still win) and flows into the ficha.
describe('Team name follows the account nick', () => {
  it('locks the name field signed out and nudges login', () => {
    localStorage.clear()
    localStorage.setItem('38-0:lang', 'pt')
    setLang('pt')
    const view = render(createElement(AuthCtx.Provider, { value: authValue(false) },
      createElement(Home, { onStart: noop, onContinue: noop, onTrophies: noop })))
    fireEvent.click(competitionButton(view, 'brasileirao'))
    const input = configSheet(view).getByPlaceholderText('FAÇA LOGIN PRA PERSONALIZAR') as HTMLInputElement
    expect(input.disabled).toBe(true)
    expect(view.getByText('MEU ESQUADRÃO')).toBeTruthy()
  })

  it('defaults the placeholder and the ficha name to the nick when signed in', () => {
    localStorage.clear()
    localStorage.setItem('38-0:lang', 'pt')
    setLang('pt')
    const view = render(createElement(AuthCtx.Provider, {
      value: authValueWith({ userId: 'member', isRegistered: true, displayName: 'AndreRodi' }),
    }, createElement(Home, { onStart: noop, onContinue: noop, onTrophies: noop })))
    fireEvent.click(competitionButton(view, 'brasileirao'))
    const input = configSheet(view).getByPlaceholderText('ANDRERODI') as HTMLInputElement
    expect(input.disabled).toBe(false)
    expect(view.getByText('ANDRERODI')).toBeTruthy()
  })
})
