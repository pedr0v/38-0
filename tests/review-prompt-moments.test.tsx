// @vitest-environment jsdom
//
// Where the app asks for the store review (src/reviewPrompt.ts), screen by screen: a solo campaign
// that closes with a title, the Weekend League podium, a promotion in the divisions ("acesso") and
// the top 3 of a multiplayer room (the moment helpers, on rooms played to the end by the server
// engine). The rule and the limits themselves are in tests/review-prompt.test.tsx.
import './dom-setup'
import { act, cleanup, render, screen } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const device = vi.hoisted(() => ({ native: true }))
const store = vi.hoisted(() => ({ requestReview: vi.fn(async () => {}) }))
const weekend = vi.hoisted(() => ({ request: vi.fn(), now: vi.fn(() => Date.parse('2026-11-17T12:00:00Z')) }))
const shareHarness = vi.hoisted(() => ({ createShortLink: vi.fn(), buildHeadlineCard: vi.fn() }))

vi.mock('@capacitor/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@capacitor/core')>()
  return {
    ...actual,
    Capacitor: {
      ...actual.Capacitor,
      getPlatform: () => (device.native ? 'ios' : 'web'),
      isNativePlatform: () => device.native,
      isPluginAvailable: (name: string) => device.native && name === 'InAppReview',
    },
  }
})
vi.mock('@capacitor-community/in-app-review', () => ({ InAppReview: { requestReview: () => store.requestReview() } }))
// The Season screen listens to the app state in the app.
vi.mock('@capacitor/app', () => ({ App: { addListener: vi.fn(async () => ({ remove: async () => {} })) } }))
vi.mock('../src/multiplayerClient', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/multiplayerClient')>()),
  multiplayerRequest: weekend.request,
}))
vi.mock('../src/serverClock', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/serverClock')>()),
  serverNow: weekend.now,
}))
// No backend and no canvas in tests: the final paper's short link and card are doubles.
vi.mock('../src/share', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/share')>()),
  createShortLink: shareHarness.createShortLink,
  buildHeadlineCard: shareHarness.buildHeadlineCard,
}))

import * as analytics from '../src/analytics'
import { MultiplayerSeriesStatus } from '../src/components/MultiplayerSeriesStatus'
import { WeekendLeague } from '../src/components/WeekendLeague'
import { WeekendLeagueRanking } from '../src/components/WeekendLeagueRanking'
import { splitPots, type PickedPlayer } from '../src/engine/draft'
import { mulberry32, shuffle } from '../src/engine/rng'
import { ENGINE_VERSION } from '../src/engine/engineVersion'
import { createSeason, type SeasonState, type UserMatch } from '../src/engine/season'
import { MODE_CONFIG } from '../src/engine/sim'
import { squadToTeam, xiEntries } from '../src/engine/team'
import { setLang } from '../src/i18n'
import {
  isRoundRobinMultiplayerCompetition,
  MULTIPLAYER_ROOM_SIZES,
  multiplayerCompetitionConfig,
  type MultiplayerCompetition,
  type MultiplayerLiveFixture,
  type MultiplayerLiveState,
  type MultiplayerPlayer,
  type MultiplayerRoom,
} from '../src/multiplayer'
import type { WeekendEvent, WeekendRankingRow } from '../src/multiplayerClient'
import { multiplayerLastMatchLost, multiplayerRoomTopThree } from '../src/multiplayerReviewMoment'
import type { MultiplayerSeriesStanding } from '../src/multiplayerSeries'
import { REVIEW_PROMPT_DELAY_MS, resetReviewPromptForTests } from '../src/reviewPrompt'
import { Season } from '../src/screens/Season'
import type { GameConfig } from '../src/screens/Home'
import { onWeekendPodium, useWeekendLeague } from '../src/weekendLeague'
import { buildAuthoritativeMultiplayerLiveRound } from '../supabase/functions/_shared/engineBundle.mjs'
import { buildMultiplayerResultRows } from '../supabase/functions/_shared/multiplayerResultRows'
import type { Row } from '../supabase/functions/_shared/rowValues'
import { buildUser, draftXI, fieldFor, POOLS } from './harness'

const USER = 'user-me'

// Past the delay of the request, with every promise settled: the pending loads land (and the
// moment's effect schedules the request) before the clock moves.
async function afterTheDelay() {
  for (let i = 0; i < 3; i++) await act(async () => { await vi.advanceTimersByTimeAsync(0) })
  await act(async () => { await vi.advanceTimersByTimeAsync(REVIEW_PROMPT_DELAY_MS + 50) })
  await act(async () => { await vi.advanceTimersByTimeAsync(0) })
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  device.native = true
  store.requestReview.mockReset().mockImplementation(async () => {})
  weekend.request.mockReset()
  shareHarness.createShortLink.mockReset().mockResolvedValue({ id: 'x7k2m9p', url: 'https://38zero.com.br/d/x7k2m9p' })
  shareHarness.buildHeadlineCard.mockReset().mockImplementation(async () => new Blob(['card'], { type: 'image/png' }))
  localStorage.clear()
  // A device that already played: the first session never asks (tests/review-prompt.test.tsx).
  vi.spyOn(analytics, 'isFirstSession').mockReturnValue(false)
  resetReviewPromptForTests()
  setLang('pt')
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

// ---------------------------------------------------------------------------------------------
// Solo: a campaign that closes with a title
// ---------------------------------------------------------------------------------------------

const SEED = 731

// A Premier League run (pontos corridos) after its 1st match, and the same run closed: with a title
// after a win, with a title whose last match was a defeat, or without a title.
function premierLeagueRun() {
  const pool = POOLS.english()
  const rng = mulberry32(SEED)
  const xi = draftXI(pool, rng).map((entry) => ({ ...entry, overall: 99 }))
  const need = MODE_CONFIG.roundRobin.teams - 1
  const opponents = fieldFor('roundRobin', splitPots(pool).map((pot) => shuffle(pot, rng)), need)
    .slice(0, need)
    .map((squad) => ({ team: squadToTeam(squad), xi: xiEntries(squad) }))
  const season = createSeason('roundRobin', 'english', buildUser(xi), xi, opponents, rng)
  const scorer = xi[0].name
  const win: UserMatch = {
    opponent: 1, home: true, score: { homeGoals: 3, awayGoals: 0 }, scorers: [scorer], oppScorers: [],
    events: [{ minute: 12, team: 'user', scorer }], label: 'Rodada 1',
  }
  const loss: UserMatch = {
    opponent: 2, home: true, score: { homeGoals: 0, awayGoals: 2 }, scorers: [], oppScorers: ['Rival', 'Rival'],
    events: [{ minute: 30, team: 'opp', scorer: 'Rival' }, { minute: 70, team: 'opp', scorer: 'Rival' }], label: 'Rodada 2',
  }
  const playing: SeasonState = { ...season, phase: 'league', history: [win] }
  const closed = (phase: SeasonState['phase'], history: UserMatch[]): SeasonState => ({
    ...season, phase, history, goals: { [`${season.userIndex}|${scorer}`]: 1 },
  })
  return {
    rng,
    playing,
    title: closed('champion', [win, { ...win, opponent: 2, label: 'Rodada 2' }]),
    titleAfterDefeat: closed('champion', [win, loss]),
    noTitle: closed('failed', [win, { ...win, opponent: 2, label: 'Rodada 2' }]),
  }
}

function seasonScreen(season: SeasonState, rng: ReturnType<typeof mulberry32>, over: Partial<GameConfig> = {}) {
  const config: GameConfig = {
    league: season.league, mode: season.mode, formationId: '4-3-3', style: 'balanced', teamName: 'TEST XI',
    encyclopedia: false, manager: false, stars: false, seed: SEED, ...over,
  }
  return createElement(Season, {
    season, config, picks: [] as PickedPlayer[], teamName: config.teamName, encyclopedia: false, rng,
    onChange: () => {}, onHome: () => {}, onRematch: () => {},
  })
}

describe('a solo campaign that closes with a title', () => {
  it('asks a beat after the final paper of a title won in front of the player', async () => {
    const run = premierLeagueRun()
    const view = render(seasonScreen(run.playing, run.rng))
    await afterTheDelay()
    expect(store.requestReview).not.toHaveBeenCalled()

    view.rerender(seasonScreen(run.title, run.rng))
    expect(document.querySelector('.final-paper')).toBeTruthy()
    await afterTheDelay()
    expect(store.requestReview).toHaveBeenCalledTimes(1)
    expect(JSON.parse(localStorage.getItem('38-0:review-prompt:v1')!).requests).toHaveLength(1)
  })

  it.each([
    ['a title whose last match was a defeat', 'titleAfterDefeat'],
    ['a campaign without a title', 'noTitle'],
  ] as const)('does not ask after %s', async (_name, closed) => {
    const run = premierLeagueRun()
    const view = render(seasonScreen(run.playing, run.rng))
    view.rerender(seasonScreen(run[closed], run.rng))
    await afterTheDelay()
    expect(store.requestReview).not.toHaveBeenCalled()
  })

  it('does not ask for the title of a practice run', async () => {
    const run = premierLeagueRun()
    const view = render(seasonScreen(run.playing, run.rng, { practice: true }))
    view.rerender(seasonScreen(run.title, run.rng, { practice: true }))
    expect(document.querySelector('.final-paper')).toBeTruthy()
    await afterTheDelay()
    expect(store.requestReview).not.toHaveBeenCalled()
    expect(localStorage.getItem('38-0:review-prompt:v1')).toBeNull()
  })

  it('does not ask for a finished title campaign that opens already closed (restored at launch)', async () => {
    const run = premierLeagueRun()
    render(seasonScreen(run.title, run.rng))
    await afterTheDelay()
    expect(store.requestReview).not.toHaveBeenCalled()
  })

  it('does not ask on the website', async () => {
    device.native = false
    const run = premierLeagueRun()
    const view = render(seasonScreen(run.playing, run.rng))
    view.rerender(seasonScreen(run.title, run.rng))
    await afterTheDelay()
    expect(store.requestReview).not.toHaveBeenCalled()
    expect(localStorage.getItem('38-0:review-prompt:v1')).toBeNull()
  })
})

// ---------------------------------------------------------------------------------------------
// The Weekend League podium
// ---------------------------------------------------------------------------------------------

const edition: WeekendEvent = {
  id: 'weekend-20261113', starts_at: '2026-11-13T11:00:00Z', ends_at: '2026-11-16T00:00:00Z',
  patron_cutoff_at: '2026-11-13T11:00:00Z', points_multiplier: 1.5, multiplier_starts_at: '2026-11-14T03:00:00Z',
  settled_at: '2026-11-16T00:05:00Z',
}

function ranking(myRank: number): WeekendRankingRow[] {
  return Array.from({ length: 6 }, (_, index) => ({
    rank: index + 1,
    user_id: index + 1 === myRank ? USER : `user-${index + 1}`,
    display_name: `Técnico ${index + 1}`,
    total_points: 300 - index * 10,
    titles: 1,
    rooms_played: 4,
  }))
}

function LobbyCard() {
  return createElement(WeekendLeague, {
    busy: false, onJoin: () => {}, league: useWeekendLeague(), userId: USER,
    queue: { loaded: true, error: false, humans: null, capacity: 16, timer: '' },
  })
}

describe('the Weekend League podium', () => {
  it('onWeekendPodium: 1st to 3rd of a settled edition, for the signed-in player only', () => {
    expect(onWeekendPodium(edition, ranking(1), USER)).toBe(true)
    expect(onWeekendPodium(edition, ranking(3), USER)).toBe(true)
    expect(onWeekendPodium(edition, ranking(4), USER)).toBe(false)
    expect(onWeekendPodium({ ...edition, settled_at: null }, ranking(1), USER)).toBe(false)
    expect(onWeekendPodium(edition, ranking(1), null)).toBe(false)
    expect(onWeekendPodium(null, ranking(1), USER)).toBe(false)
  })

  it.each([
    ['the League ranking', () => createElement(WeekendLeagueRanking, { userId: USER })],
    ['the lobby card', () => createElement(LobbyCard)],
  ])('asks when %s shows the final result with the player in the top 3', async (_surface, element) => {
    weekend.request.mockResolvedValue({ ok: true, event: edition, ranking: ranking(2) })
    render(element())
    await afterTheDelay()
    expect(screen.getAllByText('Técnico 2').length).toBeGreaterThan(0)
    expect(store.requestReview).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['4th place', { ok: true, event: edition, ranking: ranking(4) }],
    ['a ranking still in progress', { ok: true, event: { ...edition, settled_at: null }, ranking: ranking(1) }],
  ])('does not ask for %s', async (_case, response) => {
    weekend.request.mockResolvedValue(response)
    render(createElement(WeekendLeagueRanking, { userId: USER }))
    await afterTheDelay()
    expect(store.requestReview).not.toHaveBeenCalled()
  })

  it('does not ask on the website', async () => {
    device.native = false
    weekend.request.mockResolvedValue({ ok: true, event: edition, ranking: ranking(1) })
    render(createElement(WeekendLeagueRanking, { userId: USER }))
    await afterTheDelay()
    expect(store.requestReview).not.toHaveBeenCalled()
  })
})

// ---------------------------------------------------------------------------------------------
// The divisions: promoted at the end of the season (acesso)
// ---------------------------------------------------------------------------------------------

const promoted: MultiplayerSeriesStanding = {
  series: 'B', position: 12, size: 40, zone: null, movement: 'promoted', previousSeries: 'C',
  seasonNumber: 6, totalPoints: 30, pointsToPromotion: 14,
}

describe('a promotion in the divisions', () => {
  it('asks where the card shows "subiu da Divisão C"', async () => {
    render(createElement(MultiplayerSeriesStatus, { standing: promoted }))
    expect(screen.getByText(/subiu da/)).toBeTruthy()
    await afterTheDelay()
    expect(store.requestReview).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['a player who stayed', { ...promoted, movement: 'stayed' as const }, true],
    ['a player who went down', { ...promoted, movement: 'relegated' as const, previousSeries: 'A' as const }, true],
    ['the Passport card, which hides the movement', promoted, false],
  ])('does not ask for %s', async (_case, standing, showMovement) => {
    render(createElement(MultiplayerSeriesStatus, { standing, showMovement }))
    await afterTheDelay()
    expect(store.requestReview).not.toHaveBeenCalled()
  })
})

// ---------------------------------------------------------------------------------------------
// Multiplayer rooms: the top 3, never after a defeat
// ---------------------------------------------------------------------------------------------

function seat(id: string, slot: number): MultiplayerPlayer {
  return {
    id, room_id: 'room-1', user_key: null, slot_number: slot, display_name: `Jogador ${slot}`,
    draft_status: 'confirmed', picks_count: 11, average: 82,
    xi: ['GOL', 'LD', 'ZAG', 'ZAG', 'LE', 'VOL', 'MEI', 'MEI', 'PD', 'CA', 'PE'].map((pos, index) => ({ pos, name: `Jogador ${slot}.${index}`, overall: 70 + ((slot * 7 + index) % 25) })) as MultiplayerPlayer['xi'],
    confirmed_at: '2026-06-29T00:00:00.000Z', joined_at: '2026-06-29T00:00:00.000Z', last_seen_at: '2026-06-29T00:00:00.000Z',
    auth_user_id: `user-${id}`,
  } as MultiplayerPlayer
}

// A room played round by round with the engine bundle the multiplayer-room function runs.
function playRoom(competition: MultiplayerCompetition, seed: number): { room: MultiplayerRoom; players: MultiplayerPlayer[] } {
  const players = Array.from({ length: MULTIPLAYER_ROOM_SIZES[competition][0] }, (_, index) => seat(`p${index + 1}`, index + 1))
  const room: MultiplayerRoom = {
    id: 'room-1', code: 'ABC123', visibility: 'private', competition, ...multiplayerCompetitionConfig(competition),
    capacity: players.length, status: 'ready', seed, engine_version: ENGINE_VERSION, host_player_id: null, current_round: 0,
    live_state: null, settings: null,
    created_at: '2026-06-29T00:00:00.000Z', updated_at: '2026-06-29T00:00:00.000Z', started_at: '2026-06-29T00:00:00.000Z',
  }
  // multiplayer-room simulates English rooms on the Brasileirão format and keeps the English league.
  const simulated = competition === 'english' ? { ...room, competition: 'brasileirao' as const } : room
  const roundRobin = isRoundRobinMultiplayerCompetition(competition)
  let state: MultiplayerLiveState | null = null
  for (let round = 0; round < 200 && state?.tournamentComplete !== true; round++) {
    state = buildAuthoritativeMultiplayerLiveRound({ ...simulated, current_round: round, live_state: state }, players) as MultiplayerLiveState | null
    if (!state) throw new Error(`${competition}: no round ${round + 1}`)
    // maybeCompleteRoundRobinLiveState (multiplayer-room) closes a league after its last round.
    if (roundRobin && state.roundNumber === (players.length - 1) * 2) state = { ...state, phase: 'finished', tournamentComplete: true }
  }
  return { room: { ...room, status: 'finished', current_round: state!.roundNumber, live_state: state }, players }
}

const fixture = (overrides: Partial<MultiplayerLiveFixture>): MultiplayerLiveFixture => ({
  id: 'f1', homePlayerId: 'me', awayPlayerId: 'rival', homeName: 'Me', awayName: 'Rival',
  homeGoals: 1, awayGoals: 1, events: [], winnerPlayerId: null, ...overrides,
})
const stateWith = (...fixtures: MultiplayerLiveFixture[]): MultiplayerLiveState => ({
  roundNumber: 6, label: 'Final', createdAt: '2026-06-29T00:00:00.000Z', status: 'complete', speed: 'normal',
  fixtures, readyPlayerIds: [], tournamentComplete: true,
})

describe('multiplayerLastMatchLost: the last match of the seat in the final state', () => {
  it('a league match counts its score: a defeat is a defeat, a draw or a win is not', () => {
    expect(multiplayerLastMatchLost(stateWith(fixture({ homeGoals: 0, awayGoals: 2 })), 'me')).toBe(true)
    expect(multiplayerLastMatchLost(stateWith(fixture({ homeGoals: 2, awayGoals: 2 })), 'me')).toBe(false)
    expect(multiplayerLastMatchLost(stateWith(fixture({ homeGoals: 3, awayGoals: 2 })), 'me')).toBe(false)
    expect(multiplayerLastMatchLost(stateWith(fixture({ homePlayerId: 'rival', awayPlayerId: 'me', homeGoals: 3, awayGoals: 2 })), 'me')).toBe(true)
  })

  it('a single-leg knockout counts its winner: a lost shootout is a defeat, a won one is not', () => {
    const shootout = { homeGoals: 1, awayGoals: 1, penaltyHomeGoals: 4, penaltyAwayGoals: 5 }
    expect(multiplayerLastMatchLost(stateWith(fixture({ ...shootout, winnerPlayerId: 'rival' })), 'me')).toBe(true)
    expect(multiplayerLastMatchLost(stateWith(fixture({ ...shootout, homePlayerId: 'rival', awayPlayerId: 'me', winnerPlayerId: 'me' })), 'me')).toBe(false)
  })

  it('a second leg counts its own score, like the results table (a lost leg is a defeat even when the tie is won)', () => {
    expect(multiplayerLastMatchLost(stateWith(fixture({ tieLeg: 2, homeGoals: 1, awayGoals: 2, aggregateHomeGoals: 4, aggregateAwayGoals: 2, winnerPlayerId: 'me' })), 'me')).toBe(true)
  })

  it('a seat with no match in the final state (out before it) counts as after a defeat', () => {
    expect(multiplayerLastMatchLost(stateWith(fixture({ homePlayerId: 'a', awayPlayerId: 'b' })), 'me')).toBe(true)
    expect(multiplayerLastMatchLost(null, 'me')).toBe(true)
    expect(multiplayerLastMatchLost(stateWith(fixture({})), undefined)).toBe(true)
  })
})

describe('rooms played to the end by the server engine', () => {
  it.each(Object.keys(MULTIPLAYER_ROOM_SIZES) as MultiplayerCompetition[])('%s: the top 3 are the seats the server ranks 1st to 3rd', (competition) => {
    for (const seed of [1, 2, 3]) {
      const { room, players } = playRoom(competition, seed)
      const written = buildMultiplayerResultRows({
        room: room as unknown as Row,
        players: players as unknown as Row[],
        liveState: room.live_state as unknown as Row,
        dailyAttemptByUser: new Map(),
        fallbackEngineVersion: ENGINE_VERSION,
        now: '2026-11-13T00:00:00.000Z',
      })
      const finalRank = new Map((written?.rows ?? []).map((row) => [String(row.user_id).replace('user-', ''), Number(row.final_rank)]))
      expect(finalRank.size, `${competition} seed ${seed}`).toBe(players.length)
      for (const player of players) {
        expect(multiplayerRoomTopThree(room, players, player.id), `${competition} seed ${seed} ${player.id}`)
          .toBe(finalRank.get(player.id)! <= 3)
      }
      // Never asked before the end: the same room one round earlier has no final place.
      const playing = { ...room, status: 'live' as const, live_state: { ...room.live_state!, tournamentComplete: undefined } }
      expect(players.some((player) => multiplayerRoomTopThree(playing, players, player.id))).toBe(false)

      const champion = room.live_state!.championPlayerId
      const finalFixture = room.live_state!.fixtures.find((entry) => entry.homePlayerId === champion || entry.awayPlayerId === champion)
      if (champion && finalFixture?.winnerPlayerId && !finalFixture.tieLeg) {
        // A single-match final: the champion won its last match, the runner-up lost it.
        const runnerUp = finalFixture.homePlayerId === champion ? finalFixture.awayPlayerId : finalFixture.homePlayerId
        expect(multiplayerLastMatchLost(room.live_state, champion), `${competition} seed ${seed}`).toBe(false)
        expect(multiplayerLastMatchLost(room.live_state, runnerUp), `${competition} seed ${seed}`).toBe(true)
      }
    }
  })
})
