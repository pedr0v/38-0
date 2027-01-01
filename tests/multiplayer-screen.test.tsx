// @vitest-environment jsdom
import './dom-setup'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { Profiler, useEffect } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SEASON_7_DAY, SEASON_7_EVE, SEASON_8_DAY, closeSeason7, openSeason7, setCreateLockClock } from './season7'
import type { XIEntry } from '../src/engine/sim'
import type { CatalogPoolLoader } from '../src/catalogPools'
import { AuthCtx, type AuthValue } from '../src/authContext'
import { grantChatConsent, isMuted } from '../src/chatModeration'
import { PlayerActionsSheet } from '../src/components/PlayerActionsSheet'
import { getPool, loadPool } from '../src/data/squads'
import { eligibleSlotsFor, pickPlayer, potPicksFor, reroll, rerollBudget, startDraft } from '../src/engine/draft'
import { FORMATIONS } from '../src/engine/formations'
import { mulberry32 } from '../src/engine/rng'
import { L, setLang } from '../src/i18n'
import {
  deriveMultiplayerDraftSeed,
  MULTIPLAYER_PRESENCE_ABSENCE_DEBOUNCE_MS,
  MULTIPLAYER_PRESENCE_OFFLINE_AFTER_MS,
  MULTIPLAYER_TIMING,
  multiplayerFixtureBroadcastDuration,
  multiplayerLiveTickMs,
  type MultiplayerDraftTraceOp,
  type MultiplayerPlayer,
  type MultiplayerRoomSettings,
  type MultiplayerRoomSummary,
  type MultiplayerSnapshot,
  type MultiplayerSession,
} from '../src/multiplayer'
import { multiplayerFixtureHoldMs } from '../src/multiplayerLive'
import { multiplayerRoomCatalogRevision } from '../src/multiplayerCatalog'
import { BR_WINS_TIEBREAK_FROM_ENGINE_VERSION } from '../src/engine/engineVersion'
import { posthogQueueForTests, resetPosthogForTests } from '../src/posthog'
import { resetMultiplayerRoomLeftForTests } from '../src/multiplayerRoomLeft'
import { finalRankByPlayer } from '../supabase/functions/_shared/multiplayerResultRows'
import type { Row } from '../supabase/functions/_shared/rowValues'
import { Multiplayer } from '../src/screens/Multiplayer'
import { parseChatBanError, multiplayerRailLabel } from '../src/screens/multiplayerScreenHelpers'
import type { MultiplayerOwnRoom, RoomConnectionHandlers, RoomConnectionOptions } from '../src/multiplayerClient'
import { scopedStorageKey } from '../src/storageScope'
import { DRAFT_TRACE_SWAPS_MAX, noteServerDraftTraceSwap, resetServerDraftTraceSwapForTests } from '../src/draftTraceSwaps'
import { swapDraftSlots } from '../src/engine/draftSwap'
import { offeredMoves } from './draftSwapRun'
import { stageLabel } from '../src/engine/season'
import { DEFAULT_CLUB_IDENTITY } from '../src/clubIdentity'
import { MULTIPLAYER_PATRON_FRAMES } from '../src/multiplayerMedals'
import { createCssResolver, textContrast } from './css-computed'
import { loadCareer, loadRecords, writeTrophyRoom } from '../src/records'
import { resetServerClock } from '../src/serverClock'
import { AD_SLOTS } from '../src/ads'
import { multiplayerDailyChallenge } from '../src/multiplayerDaily'
import * as nativeRuntime from '../src/native'
import { noteServerEngine, resetEngineSkew } from '../src/engineSkew'
import { ENGINE_VERSION } from '../src/engine/engineVersion'
import { ENGINE_FINGERPRINT } from '../src/engine/engineFingerprint.generated'
import { headlineCardFootLines, recordHeadlineCardCanvas, type HeadlineCardCanvas } from './headline-card-canvas'
import { getSupabase } from '../src/lib/supabase'
import { MP_ROOM_SESSION_TOKEN } from '../src/mpRoomRoute'
import { REMOTE_FLAGS_OVERRIDE_KEY, resetRemoteFlagsForTests } from '../src/remoteFlags'

const roomSocketMocks = vi.hoisted(() => ({
  request: vi.fn<typeof import('../src/mpRoomTransport').mpRoomRequest>(),
  connect: vi.fn<typeof import('../src/mpRoomTransport').connectMpRoom>(),
}))
vi.mock('../src/mpRoomTransport', () => ({
  mpRoomRequest: roomSocketMocks.request,
  connectMpRoom: roomSocketMocks.connect,
}))

const launchFlags = vi.hoisted(() => ({ br2026Ready: false }))
const nativeAppMocks = vi.hoisted(() => ({
  listeners: new Map<string, (state: { isActive: boolean }) => void>(),
  addListener: vi.fn(async (event: string, listener: (state: { isActive: boolean }) => void) => {
    nativeAppMocks.listeners.set(event, listener)
    return {
      remove: async () => {
        if (nativeAppMocks.listeners.get(event) === listener) nativeAppMocks.listeners.delete(event)
      },
    }
  }),
}))
const multiplayerMocks = vi.hoisted(() => ({
  connect: vi.fn(),
  request: vi.fn(),
  watch: vi.fn(),
  sessions: new Map<string, MultiplayerSession>(),
}))
const draftSyncMocks = vi.hoisted(() => ({ create: vi.fn() }))
const loadCatalogFixture = vi.hoisted(() => vi.fn<CatalogPoolLoader>())
vi.mock('../src/catalogPools', async (importOriginal) => {
  const original = await importOriginal<typeof import('../src/catalogPools')>()
  return { ...original, ...original.createCatalogPoolReader(loadCatalogFixture) }
})
const friendsMocks = vi.hoisted(() => ({
  fetchFriendsOverview: vi.fn(),
  fetchPublicProfile: vi.fn(),
  sendFriendRequest: vi.fn(),
}))
const clientBuildReloadMocks = vi.hoisted(() => ({ reload: vi.fn() }))

vi.mock('@capacitor/app', () => ({ App: { addListener: nativeAppMocks.addListener } }))

vi.mock('../src/clientBuildReload', () => ({
  reloadForCurrentClientBuild: clientBuildReloadMocks.reload,
}))

vi.mock('../src/libertadores', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/libertadores')>()),
  get BR2026_READY() {
    return launchFlags.br2026Ready
  },
}))

vi.mock('../src/multiplayerClient', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/multiplayerClient')>()),
  clearMultiplayerSessions: vi.fn(() => multiplayerMocks.sessions.clear()),
  fetchMyMultiplayerRooms: vi.fn(async () => {
    try {
      const res = await multiplayerMocks.request('list_my_rooms') as { ok?: boolean; myRooms?: MultiplayerOwnRoom[] }
      return res.ok === true
        ? { ok: true, rooms: res.myRooms ?? [] }
        : { ok: false, rooms: [] }
    } catch {
      return { ok: false, rooms: [] }
    }
  }),
  loadMultiplayerSessions: vi.fn(() => Array.from(multiplayerMocks.sessions.values())),
  loadMultiplayerSession: vi.fn((code: string) => multiplayerMocks.sessions.get(code.toUpperCase()) ?? null),
  multiplayerRequest: multiplayerMocks.request,
  removeMultiplayerSession: vi.fn((code: string) => multiplayerMocks.sessions.delete(code.toUpperCase())),
  saveMultiplayerSession: vi.fn((session: MultiplayerSession) => multiplayerMocks.sessions.set(session.roomCode.toUpperCase(), session)),
  connectMultiplayerRoom: multiplayerMocks.connect,
  watchMultiplayerRoom: multiplayerMocks.watch,
}))

vi.mock('../src/multiplayerDraftSync', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/multiplayerDraftSync')>()),
  createMultiplayerDraftSync: draftSyncMocks.create,
}))

vi.mock('../src/friends', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/friends')>()),
  fetchFriendsOverview: friendsMocks.fetchFriendsOverview,
  fetchPublicProfile: friendsMocks.fetchPublicProfile,
  sendFriendRequest: friendsMocks.sendFriendRequest,
  watchDmInvalidations: vi.fn(() => () => {}),
}))

vi.mock('../src/lib/supabase', () => ({
  getSupabase: vi.fn(async () => null),
}))

// The member price of the calls. `campaign` makes them print the Black Friday year, as while the
// campaign sells it to the account; otherwise the real hook answers.
const callPriceMocks = vi.hoisted(() => ({ campaign: false, trial: false }))
// jsdom has no billing rail, so the Patrono tier sells to nobody here. A test that needs the call
// beside a Patrono lock turns the sale on (`patronOfferMocks.callAvailable = true`).
const patronOfferMocks = vi.hoisted(() => ({ callAvailable: null as boolean | null }))
vi.mock('../src/patronOffer', async (importOriginal) => {
  const original = await importOriginal<typeof import('../src/patronOffer')>()
  return {
    ...original,
    patronCallAvailable: (...args: Parameters<typeof original.patronCallAvailable>) =>
      patronOfferMocks.callAvailable ?? original.patronCallAvailable(...args),
  }
})

vi.mock('../src/memberCallPrice', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/memberCallPrice')>()
  return {
    ...real,
    useMemberCallPrice: () => (callPriceMocks.campaign
      ? { source: 'black-friday', amount: 'R$59', period: ' no 1º ano', label: 'R$59 no 1º ano', was: 'R$90' }
      : callPriceMocks.trial
        ? { source: 'trial', amount: '7 dias grátis', period: '', label: '7 dias grátis', was: null }
        : real.useMemberCallPrice()),
  }
})

vi.mock('../src/engine/sound', () => ({
  isSoundOn: () => false,
  playConcededGroan: vi.fn(),
  playFullTimeWhistle: vi.fn(),
  playGoalRoar: vi.fn(),
  playKickoffWhistle: vi.fn(),
  playPenaltyWhistle: vi.fn(),
  toggleSound: () => false,
}))

const xi = (overall = 82): XIEntry[] => [
  { pos: 'GOL', name: 'Keeper', overall },
  { pos: 'LD', name: 'Right Back', overall },
  { pos: 'ZAG', name: 'Center Back 1', overall },
  { pos: 'ZAG', name: 'Center Back 2', overall },
  { pos: 'LE', name: 'Left Back', overall },
  { pos: 'VOL', name: 'Midfielder 1', overall },
  { pos: 'MEI', name: 'Midfielder 2', overall },
  { pos: 'MEI', name: 'Midfielder 3', overall },
  { pos: 'PD', name: 'Right Wing', overall },
  { pos: 'CA', name: 'Striker', overall },
  { pos: 'PE', name: 'Left Wing', overall },
]

function authValue(overrides: Partial<AuthValue> = {}): AuthValue {
  return {
    ready: true,
    session: null,
    userId: 'user-1',
    email: 'player@test.local',
    isRegistered: true,
    paid: false,
    renewsAt: null,
    provider: null,
    subscriptionActive: false,
    discordId: null,
    displayName: 'Host',
    displayNameChangedAt: null,
    cloudEnabled: true,
    wakeAuth: () => {},
    signInWithEmail: async () => ({ ok: false }),
    verifyEmailCode: async () => ({ ok: false }),
    signInWithGoogle: async () => ({ ok: false }),
    signInWithApple: async () => ({ ok: false }),
    signOut: async () => {},
    deleteAccount: async () => ({ ok: false }),
    refreshProfile: async () => false,
    updateDisplayName: async () => ({ ok: false }),
    ...overrides,
  } as AuthValue
}

function friendshipProfile(userKey: string, relation: 'self' | 'none' | 'outgoing' | 'incoming' | 'friends' | 'blocked') {
  return {
    ok: true as const,
    profile: {
      userKey,
      slug: 'rival',
      displayName: 'Rival',
      isMember: false,
      createdAt: '2026-08-10T12:00:00.000Z',
      relation,
    },
  }
}

function liveSnapshot(overrides: Partial<MultiplayerSnapshot> = {}): MultiplayerSnapshot {
  const snapshot: MultiplayerSnapshot = {
    room: {
      id: 'room-1',
      code: 'ABC123',
      visibility: 'private',
      competition: 'worldcup',
      league: 'selecoes',
      mode: 'worldcup',
      capacity: 4,
      status: 'live',
      seed: 123,
      host_player_id: 'p1',
      current_round: 4,
      live_state: {
        roundNumber: 5,
        label: 'Oitavas',
        createdAt: '2026-07-02T10:00:00.000Z',
        status: 'complete',
        phase: 'knockout',
        speed: 'normal',
        fixtures: [{
          id: 'r5-m1',
          homePlayerId: 'p1',
          awayPlayerId: 'p2',
          homeName: 'Host',
          awayName: 'Rival',
          homeGoals: 0,
          awayGoals: 0,
          events: [],
          winnerPlayerId: null,
          note: null,
        }],
        readyPlayerIds: [],
        eliminatedPlayerIds: [],
      },
      settings: null,
      created_at: '2026-07-02T09:50:00.000Z',
      updated_at: '2026-07-02T10:00:00.000Z',
      started_at: '2026-07-02T09:55:00.000Z',
    },
    players: [
      {
        id: 'p1',
        room_id: 'room-1',
        user_key: null,
        slot_number: 1,
        display_name: 'Host',
        draft_status: 'confirmed',
        picks_count: 11,
        average: 82,
        xi: xi(),
        confirmed_at: '2026-07-02T09:55:00.000Z',
        joined_at: '2026-07-02T09:50:00.000Z',
        last_seen_at: '2026-07-02T10:00:00.000Z',
      },
      {
        id: 'p2',
        room_id: 'room-1',
        user_key: null,
        slot_number: 2,
        display_name: 'Rival',
        draft_status: 'confirmed',
        picks_count: 11,
        average: 82,
        xi: xi(),
        confirmed_at: '2026-07-02T09:55:00.000Z',
        joined_at: '2026-07-02T09:50:00.000Z',
        last_seen_at: '2026-07-02T10:00:00.000Z',
      },
      {
        id: 'p3',
        room_id: 'room-1',
        user_key: null,
        slot_number: 3,
        display_name: 'Lia',
        draft_status: 'confirmed',
        picks_count: 11,
        average: 82,
        xi: xi(),
        confirmed_at: '2026-07-02T09:55:00.000Z',
        joined_at: '2026-07-02T09:50:00.000Z',
        last_seen_at: '2026-07-02T10:00:00.000Z',
      },
    ],
  }
  return { ...snapshot, ...overrides }
}

function shortBroadcastSnapshot(options: { createdAt?: string; eliminatedPlayerIds?: string[] } = {}): MultiplayerSnapshot {
  const snapshot = liveSnapshot()
  const liveState = snapshot.room.live_state!
  const fixture = liveState.fixtures[0]
  return {
    ...snapshot,
    room: {
      ...snapshot.room,
      live_state: {
        ...liveState,
        createdAt: options.createdAt ?? new Date().toISOString(),
        speed: 'fast',
        duration: 5,
        fixtures: [{
          ...fixture,
          duration: 5,
          broadcastDuration: 5,
          homeGoals: 1,
          awayGoals: 0,
          winnerPlayerId: 'p1',
          events: [{ minute: 1, team: 'home', scorer: 'Host' }],
        }],
        eliminatedPlayerIds: options.eliminatedPlayerIds ?? [],
      },
    },
  }
}

// When the viewer's broadcast of a shortBroadcastSnapshot() round reaches full time: one fast tick
// per broadcast minute plus the hold after the minute-1 goal.
function shortBroadcastEndMs(snapshot: MultiplayerSnapshot): number {
  const liveState = snapshot.room.live_state!
  const fixture = liveState.fixtures[0]!
  return Date.parse(liveState.createdAt) +
    multiplayerFixtureBroadcastDuration(fixture) * multiplayerLiveTickMs(liveState.speed) +
    multiplayerFixtureHoldMs(fixture)
}

function publicSummary(snapshot: MultiplayerSnapshot): MultiplayerRoomSummary {
  const humans = snapshot.players.filter((player) => !player.is_cpu && player.draft_status !== 'left')
  const host = humans.find((player) => player.id === snapshot.room.host_player_id) ?? null
  return {
    room: { ...snapshot.room, live_state: null } as MultiplayerRoomSummary['room'],
    humanCount: humans.length,
    onlineHumans: humans.length,
    confirmedHumans: humans.filter((player) => player.draft_status === 'confirmed').length,
    cpuCount: snapshot.players.filter((player) => player.is_cpu && player.draft_status !== 'left').length,
    memberRoom: snapshot.room.settings?.memberRoom === true || host?.is_member === true,
    hostName: host?.display_name ?? null,
    hostIsMember: host?.is_member === true,
    hostIsAdmin: host?.is_admin === true,
  }
}

function xiWithFuturePlayer(overall = 96): XIEntry[] {
  return xi(overall).map((entry, index) => index === 9 ? { ...entry, name: 'Future Striker' } : entry)
}

function draftingSnapshotWithConfirmedRoster(): MultiplayerSnapshot {
  const base = liveSnapshot()
  return {
    ...base,
    room: {
      ...base.room,
      status: 'drafting',
      current_round: 0,
      live_state: null,
      started_at: '2026-07-02T09:55:00.000Z',
      updated_at: '2026-07-02T09:58:00.000Z',
    },
    players: [
      {
        ...base.players[0]!,
        draft_status: 'confirmed',
        picks_count: 11,
        average: 96,
        xi: xiWithFuturePlayer(),
      },
      {
        ...base.players[1]!,
        draft_status: 'confirmed',
        picks_count: 11,
        average: 82,
        xi: xi(),
      },
      {
        ...base.players[2]!,
        draft_status: 'drafting',
        picks_count: 5,
        average: null,
        xi: null,
        confirmed_at: null,
      },
    ],
  }
}

// A Weekend rotation room drawn as league16 (pontos corridos), after its 15th and last round, as
// buildWeekendLeagueRound stores it: phase 'finished', the champion from the top of the table and
// no eliminatedPlayerIds. Lia won it, Host finished 2nd and Rival 9th; 13 CPUs fill the 16 seats.
function league16FinalSnapshot(status: 'live' | 'finished'): MultiplayerSnapshot {
  const base = liveSnapshot()
  const players: MultiplayerPlayer[] = [
    ...base.players,
    ...Array.from({ length: 13 }, (_, index) => ({
      ...base.players[2]!,
      id: `cpu-${index + 1}`,
      slot_number: index + 4,
      display_name: `CPU ${index + 1}`,
      is_cpu: true,
    })),
  ]
  const order = ['p3', 'p1', 'cpu-1', 'cpu-2', 'cpu-3', 'cpu-4', 'cpu-5', 'cpu-6', 'p2', 'cpu-7', 'cpu-8', 'cpu-9', 'cpu-10', 'cpu-11', 'cpu-12', 'cpu-13']
  const table = order.map((playerId, index) => {
    const w = Math.max(0, 13 - index)
    const d = Math.min(2, 15 - w)
    return { playerId, played: 15, w, d, l: 15 - w - d, gf: 30 - index, ga: 10 + index, pts: 3 * w + d }
  })
  const displayName = (playerId: string) => players.find((player) => player.id === playerId)!.display_name
  // Round 15 pairs table neighbours. A league match has no winnerPlayerId, even when Rival loses 0-2.
  const fixtures = Array.from({ length: 8 }, (_, index) => {
    const homePlayerId = order[2 * index]!
    const awayPlayerId = order[2 * index + 1]!
    const rivalLoses = homePlayerId === 'p2'
    return {
      id: `r15-m${index + 1}`,
      homePlayerId,
      awayPlayerId,
      homeName: displayName(homePlayerId),
      awayName: displayName(awayPlayerId),
      homeGoals: rivalLoses ? 0 : 1,
      awayGoals: rivalLoses ? 2 : 1,
      events: rivalLoses
        ? [{ minute: 20, team: 'away' as const, scorer: 'Striker' }, { minute: 70, team: 'away' as const, scorer: 'Striker' }]
        : [{ minute: 10, team: 'home' as const, scorer: 'Striker' }, { minute: 80, team: 'away' as const, scorer: 'Striker' }],
      winnerPlayerId: null,
      note: null,
    }
  })
  return {
    room: {
      ...base.room,
      competition: 'weekend',
      league: 'brasileirao',
      mode: 'copadobrasil',
      visibility: 'public',
      capacity: 16,
      status,
      current_round: 15,
      host_player_id: null,
      settings: { weekendEventId: 'weekend-001', weekendRotation: 1, draftKind: 'classic', pool: 'clubs', format: 'league16' },
      live_state: {
        ...base.room.live_state!,
        roundNumber: 15,
        label: 'Rodada 15',
        phase: 'finished',
        createdAt: new Date(Date.now() - 3_600_000).toISOString(),
        fixtures,
        table,
        eliminatedPlayerIds: undefined,
        tournamentComplete: true,
        championPlayerId: 'p3',
        championName: 'Lia',
      },
    },
    players,
  }
}

// An old pontos corridos room (brasileirao, brasileirao2026 or english: turno e returno, no
// knockout) with 2 seats, after its 2nd and last round, as the server stores it: the league round of
// buildMultiplayerLiveRound, then maybeCompleteRoundRobinLiveState
// (supabase/functions/multiplayer-room/index.ts) adds phase 'finished', tournamentComplete and the
// champion from the top of rankedLeagueTableRows, with no eliminatedPlayerIds. Host won 1-0 at home
// in round 1 and lost 1-3 away in round 2: both seats have 3 points, Rival takes the title on goal
// difference and Host finishes 2nd.
function roundRobinFinalSnapshot(competition: 'brasileirao' | 'brasileirao2026' | 'english', status: 'live' | 'finished'): MultiplayerSnapshot {
  const base = liveSnapshot()
  return {
    room: {
      ...base.room,
      competition,
      league: competition,
      mode: 'roundRobin',
      capacity: 20,
      status,
      current_round: 2,
      live_state: {
        roundNumber: 2,
        label: 'Rodada 2',
        createdAt: new Date(Date.now() - 3_600_000).toISOString(),
        status: 'complete',
        phase: 'finished',
        speed: 'normal',
        // A league match has no winnerPlayerId, even when Host loses it.
        fixtures: [{
          id: 'r2-m1',
          homePlayerId: 'p2',
          awayPlayerId: 'p1',
          homeName: 'Rival',
          awayName: 'Host',
          homeGoals: 3,
          awayGoals: 1,
          events: [
            { minute: 12, team: 'home', scorer: 'Striker' },
            { minute: 34, team: 'away', scorer: 'Striker' },
            { minute: 58, team: 'home', scorer: 'Striker' },
            { minute: 81, team: 'home', scorer: 'Right Wing' },
          ],
          winnerPlayerId: null,
          note: null,
        }],
        readyPlayerIds: [],
        table: [
          { playerId: 'p2', played: 2, w: 1, d: 0, l: 1, gf: 3, ga: 2, pts: 3 },
          { playerId: 'p1', played: 2, w: 1, d: 0, l: 1, gf: 2, ga: 3, pts: 3 },
        ],
        tournamentComplete: true,
        championPlayerId: 'p2',
        championName: 'Rival',
      },
    },
    players: base.players.slice(0, 2),
  }
}

function readySnapshotWithConfirmedRoster(): MultiplayerSnapshot {
  const snapshot = draftingSnapshotWithConfirmedRoster()
  return {
    ...snapshot,
    room: {
      ...snapshot.room,
      status: 'ready',
      updated_at: '2026-07-02T10:00:00.000Z',
    },
    players: snapshot.players.map((player) => player.id === 'p3'
      ? {
          ...player,
          draft_status: 'confirmed',
          picks_count: 11,
          average: 82,
          xi: xi(),
          confirmed_at: '2026-07-02T09:59:00.000Z',
        }
      : player),
  }
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  const promise = new Promise<T>((res) => { resolve = res })
  return { promise, resolve }
}

// Testing Library's waitFor and findBy* end on a setTimeout, so they never return while setTimeout is
// faked. This polls on the real clock instead and leaves the faked timers where the test put them.
const realSetTimeout = setTimeout
async function untilOnRealClock(check: () => void) {
  const deadline = performance.now() + 10_000
  for (;;) {
    try {
      check()
      return
    } catch (error) {
      if (performance.now() > deadline) throw error
    }
    await act(async () => { await new Promise((resolve) => realSetTimeout(resolve, 5)) })
  }
}

// The draft sync double of this file sends a seat's ops 1.5 s after the last one, as the real sync
// does (tests/multiplayer-connection.test.ts covers that one), and the tests that read what it sent
// gave it 3 s of the real clock. This holds the setTimeout clock while `record` runs and then runs
// those 3 s of timers at once: an op that is not on its way 3 s after it was recorded is not on its
// way here either, and the test reads the requests right after, with no further wait.
async function threeSecondsOfTimersAfter(record: () => void) {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldClearNativeTimers: true })
  try {
    record()
    await act(async () => { await vi.advanceTimersByTimeAsync(3_000) })
  } finally {
    vi.useRealTimers()
  }
}

function renderMultiplayer(auth: AuthValue, props: Partial<Parameters<typeof Multiplayer>[0]> = {}, strict = false) {
  return render(
    <AuthCtx.Provider value={auth}>
      <Multiplayer initialCode={null} onBack={() => {}} onSignIn={() => {}} {...props} />
    </AuthCtx.Provider>,
    { reactStrictMode: strict },
  )
}

// renderMultiplayer plus renderAgain(): when the player switches the language, the app calls setLang
// and renders the whole tree again, with the screen still mounted.
function renderMultiplayerRoom(auth: AuthValue, props: Partial<Parameters<typeof Multiplayer>[0]> = {}) {
  const callbacks = { onBack: () => {}, onSignIn: () => {} }
  const ui = () => (
    <AuthCtx.Provider value={auth}>
      <Multiplayer initialCode={null} {...callbacks} {...props} />
    </AuthCtx.Provider>
  )
  const view = render(ui())
  return { ...view, renderAgain: () => view.rerender(ui()) }
}

// Lets the screen run on its own for ms, as a browser would. Inside act() React holds every update
// until the scope ends, which would hide a render loop.
async function runOutsideAct(ms: number) {
  const scope = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  const actEnvironment = scope.IS_REACT_ACT_ENVIRONMENT
  scope.IS_REACT_ACT_ENVIRONMENT = false
  try {
    await new Promise((resolve) => setTimeout(resolve, ms))
  } finally {
    scope.IS_REACT_ACT_ENVIRONMENT = actEnvironment
  }
}

// Hands the card drawn at this index its PNG and lets the screen store it.
async function exportHeadlineCard(canvas: HeadlineCardCanvas, index: number) {
  await act(async () => {
    canvas.exportCard(index)
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

// downloadBlob (src/share.ts) passes the PNG to URL.createObjectURL and clicks a link, and jsdom has
// neither. This records each saved PNG instead.
function recordSavedImages() {
  const saved: Blob[] = []
  const urlMethods = ['createObjectURL', 'revokeObjectURL'] as const
  const descriptors = urlMethods.map((name) => Object.getOwnPropertyDescriptor(URL, name))
  Object.defineProperty(URL, 'createObjectURL', { configurable: true, writable: true, value: (blob: Blob) => `blob:saved-${saved.push(blob)}` })
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, writable: true, value: () => {} })
  const anchorClick = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  return {
    saved,
    restore: () => {
      anchorClick.mockRestore()
      urlMethods.forEach((name, index) => {
        const descriptor = descriptors[index]
        if (descriptor) Object.defineProperty(URL, name, descriptor)
        else Reflect.deleteProperty(URL, name)
      })
    },
  }
}

// Host, 2nd in the table, back in a league16 Weekend room that has ended.
function renderLeague16FinalAsHost(auth: AuthValue = authValue({ paid: true, displayName: 'Host' }), props: Partial<Parameters<typeof Multiplayer>[0]> = {}) {
  const snapshot = league16FinalSnapshot('finished')
  const session = { roomCode: 'ABC123', playerId: 'p1', playerToken: 'token-p1' }
  multiplayerMocks.sessions.set('ABC123', session)
  multiplayerMocks.request.mockImplementation(async (action: string) => {
    if (action === 'join_room') return { ok: true, snapshot, session }
    if (action === 'list_chat') return { ok: true, messages: [] }
    if (action === 'heartbeat') return { ok: true }
    return { ok: true, rooms: [], activeRooms: [] }
  })
  const view = renderMultiplayerRoom(auth, { initialCode: 'ABC123', ...props })
  return { view, headline: () => view.container.querySelector('.multiplayer-headline-panel h2')?.textContent }
}

// Opens the headline dialog: the newspaper page with the save and share buttons.
async function openHeadlinePaper(container: HTMLElement, openLabel: string) {
  const panel = container.querySelector('.multiplayer-headline-panel') as HTMLElement
  fireEvent.click(within(panel).getByRole('button', { name: openLabel }))
  return waitFor(() => {
    const el = container.querySelector('.multiplayer-final-paper') as HTMLElement | null
    expect(el).toBeTruthy()
    return el!
  })
}

function renderPlayerActionsSheet(target: MultiplayerPlayer, viewerPlayerId = 'p1') {
  const auth = authValue()
  return render(
    <AuthCtx.Provider value={auth}>
      <PlayerActionsSheet
        userId={auth.userId}
        session={null}
        roomCode="ABC123"
        target={target}
        header={<strong>{target.display_name}</strong>}
        canAdmin={false}
        viewerPlayerId={viewerPlayerId}
        onOpenProfile={() => {}}
        onClose={() => {}}
        onSnapshot={() => {}}
        onMuteChange={() => {}}
      />
    </AuthCtx.Provider>,
  )
}

beforeEach(() => {
  launchFlags.br2026Ready = false
  resetServerClock()
  resetEngineSkew()
  clientBuildReloadMocks.reload.mockReset().mockResolvedValue(undefined)
  setLang('en')
  localStorage.clear()
  grantChatConsent('user-1')
  sessionStorage.clear()
  history.replaceState(null, '', '/')
  Reflect.deleteProperty(navigator, 'clipboard')
  Object.defineProperty(window.HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() })
  multiplayerMocks.sessions.clear()
  loadCatalogFixture.mockReset()
  multiplayerMocks.connect.mockReset()
  multiplayerMocks.request.mockReset()
  multiplayerMocks.watch.mockReset()
  nativeAppMocks.listeners.clear()
  nativeAppMocks.addListener.mockClear()
  friendsMocks.fetchFriendsOverview.mockReset().mockResolvedValue({
    ok: true,
    me: { userKey: 'a'.repeat(64) },
    friends: [],
    incoming: [],
    outgoing: [],
    blocked: [],
  })
  friendsMocks.fetchPublicProfile.mockReset().mockImplementation(async (userKey: string) => friendshipProfile(userKey, 'none'))
  friendsMocks.sendFriendRequest.mockReset().mockResolvedValue({ ok: true })
  multiplayerMocks.request.mockImplementation(async (action: string) => {
    if (action === 'list_public') return { ok: true, rooms: [], activeRooms: [] }
    return { ok: false, error: 'test-stop' }
  })
  multiplayerMocks.watch.mockResolvedValue(() => {})
  draftSyncMocks.create.mockReset().mockImplementation((options: {
    code: string
    playerId: string
    playerToken: string
    onSnapshot?: (snapshot: MultiplayerSnapshot) => void
  }) => {
    let operations: MultiplayerDraftTraceOp[] = []
    let acknowledgedCount = 0
    let timer: ReturnType<typeof setTimeout> | null = null
    const clearTimer = () => {
      if (timer) clearTimeout(timer)
      timer = null
    }
    const flush = async () => {
      clearTimer()
      if (acknowledgedCount >= operations.length) return true
      const response = await multiplayerMocks.request('draft_progress', {
        code: options.code,
        playerId: options.playerId,
        playerToken: options.playerToken,
        picksCount: operations.filter((operation) => operation[0] === 'p').length,
        draftOps: operations.map((operation) => [...operation]),
      })
      if (response.ok) {
        acknowledgedCount = operations.length
        if (response.snapshot) options.onSnapshot?.(response.snapshot)
      }
      return response.ok === true
    }
    return {
      record(operation: MultiplayerDraftTraceOp) {
        operations.push([...operation] as MultiplayerDraftTraceOp)
        clearTimer()
        timer = setTimeout(() => { void flush() }, 1_500)
      },
      flush,
      reset(nextOperations: readonly MultiplayerDraftTraceOp[] = []) {
        clearTimer()
        operations = nextOperations.map((operation) => [...operation] as MultiplayerDraftTraceOp)
        acknowledgedCount = operations.length
      },
      operations: () => operations.map((operation) => [...operation] as MultiplayerDraftTraceOp),
    }
  })
  multiplayerMocks.connect.mockImplementation(async (
    options: RoomConnectionOptions,
    handlers: RoomConnectionHandlers,
  ) => {
    let disposed = false
    let chatCursor: { id: string; createdAt: string } | undefined
    let chatRefreshing = false
    let chatPending = false
    const rememberCursor = (next: { id: string; createdAt: string }) => {
      if (!next.id || !Number.isFinite(Date.parse(next.createdAt))) return
      if (!chatCursor || Date.parse(next.createdAt) > Date.parse(chatCursor.createdAt) ||
        (next.createdAt === chatCursor.createdAt && next.id.localeCompare(chatCursor.id) > 0)) {
        chatCursor = next
      }
    }
    const loadChat = async (incoming: boolean) => {
      if (!handlers.onChat) return
      if (chatRefreshing) {
        chatPending = true
        return
      }
      chatRefreshing = true
      let nextIncoming = incoming
      do {
        chatPending = false
        const response = await multiplayerMocks.request('list_chat', options.session ? {
          code: options.code,
          playerId: options.session.playerId,
          playerToken: options.session.playerToken,
          ...(chatCursor ? { chatCursor } : {}),
        } : {
          code: options.code,
          ...(chatCursor ? { chatCursor } : {}),
        })
        if (!disposed && response.ok) {
          const messages = response.messages ?? []
          for (const message of messages) rememberCursor({ id: message.id, createdAt: message.created_at })
          if (response.chatCursor) rememberCursor(response.chatCursor)
          handlers.onChat(messages, nextIncoming)
          chatPending ||= response.chatHasMore === true
        }
        nextIncoming = true
      } while (!disposed && chatPending)
      chatRefreshing = false
    }
    void loadChat(false)
    if (options.session) {
      const idleState = options.getIdleState?.() ?? { idle: false, idleForMs: 0 }
      void multiplayerMocks.request('heartbeat', {
        code: options.code,
        playerId: options.session.playerId,
        playerToken: options.session.playerToken,
        idle: idleState.idle,
        idleForMs: idleState.idle ? idleState.idleForMs : 0,
      }).then((response: { ok: boolean; error?: string }) => {
        if (!disposed && !response.ok) {
          void handlers.onError?.(new Error(response.error ?? 'heartbeat-failed'), 'heartbeat')
        }
      })
    }
    const stopWatching = await multiplayerMocks.watch(
      options.roomId,
      options.code,
      handlers.onSnapshot,
      (error: Error) => handlers.onError?.(error, 'get_room'),
      options.getCachedSnapshot,
      () => { void loadChat(true) },
      handlers.onRealtimeStatus,
    )
    return {
      refresh: () => {},
      flushChat: () => { void loadChat(true) },
      recover: () => {},
      dispose: () => {
        disposed = true
        stopWatching?.()
      },
    }
  })
  delete (window as unknown as { gtag?: unknown }).gtag
})

// The season 7 competitions are open in this file (tests/season7.ts).
beforeEach(openSeason7)
// The lock on the creation of a room is read on the eve of season 7, whatever the day the suite
// runs: its seven competitions are Patrono rooms and the Libertadores is still a member room. A test
// of another moment sets its own.
beforeEach(() => setCreateLockClock(SEASON_7_EVE))

describe('Multiplayer screen', () => {
  it('shows the Weekend room count and timer and joins through the automatic queue', async () => {
    const snapshot = liveSnapshot()
    snapshot.room = { ...snapshot.room, competition: 'weekend', visibility: 'public', status: 'lobby', capacity: 32, live_state: null, settings: { lobbyReadyAt: new Date(Date.now() - 60000).toISOString() } }
    const summary = { ...publicSummary(snapshot), onlineHumans: 9, humanCount: 9 }
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'weekend_status') return { ok: true, event: { id: 'weekend-001', starts_at: '2026-10-02T18:00:00Z', ends_at: '2099-10-05T00:00:00Z', patron_cutoff_at: '2026-10-03T18:00:00Z', points_multiplier: 1.5, multiplier_starts_at: '2026-10-02T18:00:00Z', settled_at: null }, ranking: [] }
      if (action === 'list_public') return { ok: true, rooms: [summary], activeRooms: [] }
      return { ok: true }
    })
    const { container } = renderMultiplayer(authValue({ displayName: 'Host' }))
    await waitFor(() => expect(container.querySelector('.weekend-league-queue')?.textContent).toContain('9/32 people'))
    expect(container.querySelector('.weekend-league-queue')?.textContent).toMatch(/Starts in 0?4:/)
    expect(container.querySelector('.weekend-league-prize-tag')?.textContent).toContain('WIN PRIZES')
    expect(container.querySelector('.weekend-league-multiplier-tag')?.textContent).toContain('MULTIPLIER ACTIVE')
    const row = container.querySelector('.mpl-board-list .mpl-room')!
    expect(row.textContent).toContain('WEEKEND CHALLENGE #1')
    expect(row.textContent).toContain('Automatic queue')
    fireEvent.click(within(row as HTMLElement).getByRole('button', { name: 'Join' }))
    await waitFor(() => expect(multiplayerMocks.request).toHaveBeenCalledWith('enter_weekend', expect.anything()))
    expect(multiplayerMocks.request.mock.calls.some(([action]) => action === 'join_room')).toBe(false)
  })

  it('shows 16 seats and the 5 minute lobby timer for a live draft Weekend room', async () => {
    const snapshot = liveSnapshot()
    snapshot.room = { ...snapshot.room, competition: 'weekend', visibility: 'public', status: 'lobby', capacity: 32, live_state: null, settings: { lobbyReadyAt: new Date(Date.now() - 60000).toISOString(), liveDraft: 1 } as MultiplayerRoomSettings }
    const summary = { ...publicSummary(snapshot), onlineHumans: 9, humanCount: 9 }
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'weekend_status') return { ok: true, event: { id: 'weekend-001', starts_at: '2026-10-02T18:00:00Z', ends_at: '2099-10-05T00:00:00Z', patron_cutoff_at: '2026-10-03T18:00:00Z', points_multiplier: 1.5, multiplier_starts_at: '2026-10-02T18:00:00Z', settled_at: null }, ranking: [] }
      if (action === 'list_public') return { ok: true, rooms: [summary], activeRooms: [] }
      return { ok: true }
    })
    const { container } = renderMultiplayer(authValue({ displayName: 'Host' }))
    await waitFor(() => expect(container.querySelector('.weekend-league-queue')?.textContent).toContain('9/16 people'))
    expect(container.querySelector('.weekend-league-queue')?.textContent).toMatch(/Starts in 0?(4:00|3:5\d)/)
    // The public board row uses the same human cap.
    expect(container.querySelector('.mpl-board-list .mpl-room')?.textContent).toContain('9/16')
  })

  it('enters the Weekend queue without host controls or host badges', async () => {
    const snapshot = liveSnapshot()
    snapshot.room = { ...snapshot.room, competition: 'weekend', mode: 'copadobrasil', league: 'brasileirao', status: 'lobby', capacity: 32, current_round: 0, live_state: null, settings: { weekendEventId: 'weekend-001', lobbyReadyAt: new Date().toISOString() } }
    snapshot.players = snapshot.players.map(player => ({ ...player, draft_status: 'joined', picks_count: 0, xi: null }))
    const session = { roomCode: 'ABC123', playerId: 'p1', playerToken: 'token-1' }
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'weekend_status') return { ok: true, event: { id: 'weekend-001', starts_at: new Date(Date.now() - 60000).toISOString(), ends_at: new Date(Date.now() + 3600000).toISOString(), patron_cutoff_at: new Date().toISOString(), points_multiplier: 1.5, multiplier_starts_at: new Date(Date.now() - 30000).toISOString(), settled_at: null }, ranking: [] }
      if (action === 'enter_weekend') return { ok: true, snapshot, session }
      if (action === 'list_chat') return { ok: true, messages: [] }
      return { ok: true, rooms: [], activeRooms: [] }
    })
    const { container } = renderMultiplayer(authValue({ displayName: 'Host' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Play weekend challenge →' }))
    expect(await screen.findByRole('heading', { name: 'Your seat is reserved' })).toBeTruthy()
    expect(container.querySelector('.room-owner')).toBeNull()
    expect(container.querySelector('.host-badge')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Fill CPU and start' })).toBeNull()
    expect(multiplayerMocks.request).toHaveBeenCalledWith('enter_weekend', expect.anything())
  })

  it('shows the drawn mode of a Weekend rotation room in the queue, the board and the room before kickoff', async () => {
    const snapshot = liveSnapshot()
    const rotation = { weekendRotation: 1, draftKind: 'classic', pool: 'nations', format: 'champions16' } as const
    snapshot.room = { ...snapshot.room, competition: 'weekend', mode: 'copadobrasil', league: 'brasileirao', visibility: 'public', status: 'lobby', capacity: 16, current_round: 0, live_state: null, settings: { weekendEventId: 'weekend-001', lobbyReadyAt: new Date().toISOString(), ...rotation } }
    snapshot.players = snapshot.players.map(player => ({ ...player, draft_status: 'joined', picks_count: 0, xi: null }))
    const summary = { ...publicSummary(snapshot), onlineHumans: 3, humanCount: 3 }
    const session = { roomCode: 'ABC123', playerId: 'p1', playerToken: 'token-1' }
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'weekend_status') return { ok: true, event: { id: 'weekend-001', starts_at: new Date(Date.now() - 60000).toISOString(), ends_at: new Date(Date.now() + 3600000).toISOString(), patron_cutoff_at: new Date().toISOString(), points_multiplier: 1.5, multiplier_starts_at: null, settled_at: null }, ranking: [], weekendRotation: true, weekendLiveDraft: true }
      if (action === 'list_public') return { ok: true, rooms: [summary], activeRooms: [] }
      if (action === 'enter_weekend') return { ok: true, snapshot, session }
      if (action === 'list_chat') return { ok: true, messages: [] }
      return { ok: true }
    })
    const { container } = renderMultiplayer(authValue({ displayName: 'Host' }))
    const mode = 'Classic draft · National teams only · Champions 16'
    await waitFor(() => expect(container.querySelector('.weekend-league-queue')?.textContent).toContain('3/16 people'))
    expect(container.querySelector('.weekend-league-queue')?.textContent).toContain(mode)
    expect(container.querySelector('.mpl-board-list .mpl-room .mpl-room-mode')?.textContent).toBe(mode)
    fireEvent.click(await screen.findByRole('button', { name: 'Play weekend challenge →' }))
    expect(await screen.findByRole('heading', { name: 'Your seat is reserved' })).toBeTruthy()
    // The client only says it can play the drawn formats; it sends no draft, pool or format.
    const [, enterBody] = multiplayerMocks.request.mock.calls.find(([action]) => action === 'enter_weekend')!
    expect(enterBody).toMatchObject({ weekendRotation: 1, weekendGroups: 1 })
    expect(enterBody).not.toHaveProperty('format')
    expect(enterBody).not.toHaveProperty('pool')
    expect(enterBody).not.toHaveProperty('draftKind')
    expect(container.querySelector('.room-specs')?.textContent).toContain(mode)
    expect(container.querySelector('.room-rotation-rules')?.textContent).toContain('5th to 12th play the play-off')
  })

  it('says drafting, not live draft, while a classic Weekend draw drafts, and keeps live draft for the live draft', async () => {
    const session = { roomCode: 'ABC123', playerId: 'p1', playerToken: 'token-1' }
    const cases = [
      { settings: { weekendEventId: 'weekend-001', weekendRotation: 1, draftKind: 'classic', pool: 'full', format: 'league16' }, status: 'drafting', mode: 'Classic draft' },
      { settings: { weekendEventId: 'weekend-001', weekendRotation: 1, draftKind: 'live', pool: 'full', format: 'knockout16', liveDraft: 1, stars: true }, status: 'live draft', mode: 'Live draft' },
    ] as const
    for (const { settings, status, mode } of cases) {
      const base = draftingSnapshotWithConfirmedRoster()
      const snapshot: MultiplayerSnapshot = {
        ...base,
        room: { ...base.room, competition: 'weekend', mode: 'copadobrasil', league: 'brasileirao', visibility: 'public', capacity: 16, host_player_id: null, settings },
      }
      multiplayerMocks.sessions.set('ABC123', session)
      multiplayerMocks.request.mockImplementation(async (action: string) => {
        if (action === 'join_room') return { ok: true, snapshot, session }
        if (action === 'live_draft_state') return { ok: false, error: 'test-stop' }
        if (action === 'list_chat') return { ok: true, messages: [] }
        if (action === 'heartbeat') return { ok: true }
        return { ok: true, rooms: [], activeRooms: [] }
      })
      const view = renderMultiplayer(authValue({ paid: true }), { initialCode: 'ABC123' })

      const statusLine = await waitFor(() => {
        const el = view.container.querySelector('.room-panel p.muted') as HTMLElement | null
        expect(el?.textContent).toContain(' · ')
        return el!
      })
      expect(statusLine.textContent?.split(' · ')[0]).toBe(status)
      expect(view.container.querySelector('.room-specs')?.textContent).toContain(mode)
      view.unmount()
      multiplayerMocks.request.mockReset()
      multiplayerMocks.sessions.clear()
    }
  })

  it('shows the 16 human cap in the lobby of a live draft Weekend room', async () => {
    const snapshot = liveSnapshot()
    snapshot.room = { ...snapshot.room, competition: 'weekend', mode: 'copadobrasil', league: 'brasileirao', status: 'lobby', capacity: 32, current_round: 0, live_state: null, settings: { weekendEventId: 'weekend-001', lobbyReadyAt: new Date().toISOString(), liveDraft: 1 } as MultiplayerRoomSettings }
    snapshot.players = snapshot.players.map(player => ({ ...player, draft_status: 'joined', picks_count: 0, xi: null }))
    const session = { roomCode: 'ABC123', playerId: 'p1', playerToken: 'token-1' }
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'weekend_status') return { ok: true, event: { id: 'weekend-001', starts_at: new Date(Date.now() - 60000).toISOString(), ends_at: new Date(Date.now() + 3600000).toISOString(), patron_cutoff_at: new Date().toISOString(), points_multiplier: 1.5, multiplier_starts_at: new Date(Date.now() - 30000).toISOString(), settled_at: null }, ranking: [] }
      if (action === 'enter_weekend') return { ok: true, snapshot, session }
      if (action === 'list_chat') return { ok: true, messages: [] }
      return { ok: true, rooms: [], activeRooms: [] }
    })
    const { container } = renderMultiplayer(authValue({ displayName: 'Host' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Play weekend challenge →' }))
    expect(await screen.findByRole('heading', { name: 'Your seat is reserved' })).toBeTruthy()
    expect(multiplayerMocks.request).toHaveBeenCalledWith('enter_weekend', expect.objectContaining({ liveDraft: 1 }))
    expect(container.querySelector('.room-capacity-note')?.textContent).toMatch(/\/16 humans · \d+ CPU seats at start/)
  })

  it('names knockout rounds and distinguishes legs without adding a leg to single-match finals', () => {
    setLang('pt')
    expect(multiplayerRailLabel('Oitavas · ida')).toBe('Oitavas (1/2)')
    expect(multiplayerRailLabel('Oitavas · volta')).toBe('Oitavas (2/2)')
    expect(multiplayerRailLabel('Final')).toBe('Final')
    setLang('en')
    expect(multiplayerRailLabel('Quartas · ida')).toBe('Quarter-finals (1/2)')
    setLang('es')
    expect(multiplayerRailLabel('Oitavas · volta')).toBe('Octavos (2/2)')
  })

  it('parses permanent and timed chat-ban errors while ignoring unrelated errors', () => {
    expect(parseChatBanError(new Error('chat_banned'))).toEqual({ bannedUntil: null })
    expect(parseChatBanError(new Error('chat_banned:2026-08-02T17:30:00.000Z'))).toEqual({
      bannedUntil: '2026-08-02T17:30:00.000Z',
    })
    expect(parseChatBanError(new Error('chat-send-failed'))).toBeNull()
  })

  it('renders room and friends tabs, then opens friends with its unread badge', async () => {
    const myUserKey = 'a'.repeat(64)
    const friendUserKey = 'b'.repeat(64)
    const snapshot = liveSnapshot()
    const session = { roomCode: 'ABC123', playerId: 'p1', playerToken: 'token-1' }
    friendsMocks.fetchFriendsOverview.mockResolvedValue({
      ok: true,
      me: { userKey: myUserKey },
      friends: [{
        userKey: friendUserKey,
        displayName: 'Rival DM',
        isMember: true,
        unread: 4,
        lastMessageId: 'dm-4',
        lastMessageAt: '2026-08-10T12:00:00.000Z',
        presence: 'online',
        lastSeenAt: '2026-08-10T12:01:00.000Z',
      }],
      incoming: [],
      outgoing: [],
      blocked: [],
    })
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'join_room') return { ok: true, snapshot, session }
      if (action === 'list_chat') return { ok: true, messages: [] }
      if (action === 'heartbeat') return { ok: true }
      return { ok: true, rooms: [], activeRooms: [] }
    })

    renderMultiplayer(authValue({ paid: true, displayName: 'Host' }), { myUserKey })
    fireEvent.change(screen.getByLabelText(/Room code/i), { target: { value: 'ABC123' } })
    fireEvent.click(screen.getByRole('button', { name: /Join room/i }))

    expect(await screen.findByRole('heading', { name: /World Cup · Classic/ })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /^Chat$/i }))
    const roomTab = screen.getByRole('tab', { name: /^room$/i })
    const friendsTab = screen.getByRole('tab', { name: /friends/i })
    expect(roomTab.getAttribute('aria-selected')).toBe('true')
    expect(await within(friendsTab).findByLabelText('4 unread direct messages')).toBeTruthy()

    fireEvent.click(friendsTab)
    expect(friendsTab.getAttribute('aria-selected')).toBe('true')
    expect(await screen.findByText('Rival DM')).toBeTruthy()
  })

  it('renders the lobby friends dock as a collapsed floating FAB and expands friends only', async () => {
    const myUserKey = 'a'.repeat(64)
    friendsMocks.fetchFriendsOverview.mockResolvedValue({
      ok: true,
      me: { userKey: myUserKey },
      friends: [{
        userKey: 'b'.repeat(64),
        displayName: 'Lobby DM',
        isMember: false,
        unread: 2,
        lastMessageId: 'dm-2',
        lastMessageAt: '2026-08-10T12:00:00.000Z',
        presence: 'online',
        lastSeenAt: '2026-08-10T12:01:00.000Z',
      }],
      incoming: [],
      outgoing: [],
      blocked: [],
    })

    const view = renderMultiplayer(authValue({ paid: true, displayName: 'Host' }), { myUserKey })

    const popup = view.container.querySelector('.multiplayer-chat') as HTMLElement
    const fab = within(popup).getByRole('button', { name: /^Chat/i })
    expect(popup).toBeTruthy()
    expect(view.container.querySelector('.multiplayer-lobby-friends-panel')).toBeNull()
    expect(view.container.querySelector('.friends-chat-panel')).toBeNull()
    expect(await within(fab).findByLabelText('2 new messages')).toBeTruthy()

    fireEvent.click(fab)

    const panel = within(popup).getByRole('region', { name: 'Friends' })
    expect(panel.classList.contains('is-inline')).toBe(false)
    expect(within(panel).getAllByRole('tab')).toHaveLength(1)
    expect(within(panel).getByRole('tab', { name: /^friends/i }).getAttribute('aria-selected')).toBe('true')
    expect(within(panel).queryByRole('tab', { name: /room/i })).toBeNull()
  })

  it('turns the first stale-build mutation rejection into a server-keyed reload action', async () => {
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'list_public') return { ok: true, rooms: [], activeRooms: [] }
      if (action === 'create_room') {
        noteServerEngine(ENGINE_VERSION, ENGINE_FINGERPRINT, '2026-08-08.2')
        return { ok: false, error: 'client-build-stale' }
      }
      return { ok: false, error: 'test-stop' }
    })
    const view = renderMultiplayer(authValue({ paid: true, displayName: 'Host' }))

    const createCard = view.container.querySelector('.mpl-create') as HTMLElement
    fireEvent.click(within(createCard).getByRole('button', { name: /Create live room/i }))

    expect(await screen.findByText(/This game build is out of date/i)).toBeTruthy()
    expect(multiplayerMocks.request.mock.calls.some(([action]) => action === 'create_room')).toBe(true)
    const reload = screen.getByRole('button', { name: 'Update current version' })
    expect(reload.textContent).toBe('UPDATE NOW')
    expect(clientBuildReloadMocks.reload).not.toHaveBeenCalled()
    fireEvent.click(reload)
    expect(clientBuildReloadMocks.reload).toHaveBeenCalledTimes(1)
    expect(clientBuildReloadMocks.reload).toHaveBeenCalledWith('2026-08-08.2')
  })

  it('shows the lobby band only in a joined waiting room and reports the active room view', async () => {
    const base = liveSnapshot()
    const lobby: MultiplayerSnapshot = {
      ...base,
      room: { ...base.room, status: 'lobby', current_round: 0, live_state: null, started_at: null },
    }
    const session = { roomCode: 'ABC123', playerId: 'p1', playerToken: 'token-1' }
    let pushSnapshot: ((snapshot: MultiplayerSnapshot) => void) | null = null
    const onRoomViewActiveChange = vi.fn()
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'join_room') return { ok: true, snapshot: lobby, session }
      if (action === 'list_chat') return { ok: true, messages: [] }
      if (action === 'heartbeat') return { ok: true }
      return { ok: true, rooms: [], activeRooms: [] }
    })
    multiplayerMocks.watch.mockImplementation(async (_roomId: string, _code: string, onChange: (snapshot: MultiplayerSnapshot) => void) => {
      pushSnapshot = onChange
      return () => {}
    })

    const view = renderMultiplayer(authValue(), { onRoomViewActiveChange })
    expect(view.container.querySelector('.insert-multiplayer-lobby')).toBeNull()
    fireEvent.change(screen.getByLabelText(/Room code/i), { target: { value: 'ABC123' } })
    fireEvent.click(screen.getByRole('button', { name: /Join room/i }))

    const lobbyBand = await waitFor(() => {
      const band = view.container.querySelector<HTMLElement>('.insert-multiplayer-lobby')
      expect(band).toBeTruthy()
      return band!
    })
    expect(lobbyBand.parentElement).toBe(view.container.querySelector('.multiplayer-screen'))
    expect(lobbyBand.closest('.paper-panel')).toBeNull()
    expect(lobbyBand.querySelector('ins')?.getAttribute('data-ad-slot')).toBe(AD_SLOTS.multiplayerLobby)
    expect(lobbyBand.querySelector('ins')?.getAttribute('data-ad-format')).toBe('horizontal')
    expect(view.container.querySelector('.insert-multiplayer-rail')).toBeNull()
    // The room-view report comes from an effect, so under load the last call can still be the initial
    // false when asserted synchronously. Wait for it to settle instead of sampling once.
    await waitFor(() => expect(onRoomViewActiveChange).toHaveBeenLastCalledWith(true))
    await waitFor(() => expect(pushSnapshot).toBeTypeOf('function'))

    act(() => { pushSnapshot?.(base) })
    await waitFor(() => expect(view.container.querySelector('.insert-multiplayer-lobby')).toBeNull())
    const rail = await waitFor(() => {
      const node = view.container.querySelector<HTMLElement>('.insert-multiplayer-rail')
      expect(node).toBeTruthy()
      return node!
    })
    const side = view.container.querySelector<HTMLElement>('.multiplayer-room-side')
    expect(side?.closest('.room-championship')).toBeTruthy()
    expect(rail.closest('[hidden]')).toBeNull()
    expect(rail.querySelector('ins')?.getAttribute('data-ad-slot')).toBe(AD_SLOTS.multiplayerRail)
    expect(rail.querySelector('ins')?.getAttribute('data-ad-format')).toBe('rectangle')
    expect(rail.style.width).toBe('300px')
    expect(rail.querySelector<HTMLElement>('ins')?.style.height).toBe('250px')
  })

  it('opens a human player profile from the player-actions sheet, never from a CPU seat', async () => {
    const userKey = 'b'.repeat(64)
    const base = liveSnapshot()
    const snapshot: MultiplayerSnapshot = {
      ...base,
      room: { ...base.room, status: 'lobby', current_round: 0, live_state: null, started_at: null },
      players: base.players.map((player) => player.id === 'p2'
        ? { ...player, user_key: userKey }
        : player.id === 'p3'
          ? { ...player, user_key: 'c'.repeat(64), is_cpu: true }
          : player),
    }
    const session = { roomCode: 'ABC123', playerId: 'p1', playerToken: 'token-1' }
    const onOpenProfile = vi.fn()
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'join_room') return { ok: true, snapshot, session }
      if (action === 'list_chat') return { ok: true, messages: [] }
      if (action === 'heartbeat') return { ok: true }
      return { ok: true, rooms: [], activeRooms: [] }
    })

    renderMultiplayer(authValue(), { onOpenProfile })
    fireEvent.change(screen.getByLabelText(/Room code/i), { target: { value: 'ABC123' } })
    fireEvent.click(screen.getByRole('button', { name: /Join room/i }))

    const actionsButton = await screen.findByRole('button', {
      name: L('Ações para Rival', 'Actions for Rival', 'Acciones para Rival'),
    })
    expect(screen.queryByRole('button', {
      name: L('abrir perfil de Rival', "open Rival's profile", 'abrir perfil de Rival'),
    })).toBeNull()
    fireEvent.click(actionsButton)

    const actionsSheet = await screen.findByRole('dialog', {
      name: L('Ações para Rival', 'Actions for Rival', 'Acciones para Rival'),
    })
    const profileAction = await within(actionsSheet).findByRole('button', {
      name: L('Ver perfil e amizade →', 'View profile & friendship →', 'Ver perfil y amistad →'),
    })
    fireEvent.click(profileAction)

    expect(onOpenProfile).toHaveBeenCalledWith(userKey)
    expect(screen.queryByRole('dialog', {
      name: L('Ações para Rival', 'Actions for Rival', 'Acciones para Rival'),
    })).toBeNull()
    expect(screen.getByText('Lia')).toBeTruthy()
    expect(screen.queryByRole('button', {
      name: L('abrir perfil de Lia', "open Lia's profile", 'abrir perfil de Lia'),
    })).toBeNull()
    expect(screen.queryByRole('button', {
      name: L('Ações para Lia', 'Actions for Lia', 'Acciones para Lia'),
    })).toBeNull()
    expect(screen.queryByRole('button', {
      name: L('Ações para Host', 'Actions for Host', 'Acciones para Host'),
    })).toBeNull()
    expect(screen.queryByRole('button', {
      name: L('Ver perfil e amizade →', 'View profile & friendship →', 'Ver perfil y amistad →'),
    })).toBeNull()
  })

  it('keeps the player-actions sheet scoped to the room it was opened in', async () => {
    const base = liveSnapshot()
    const lobbyFor = (id: string, code: string): MultiplayerSnapshot => ({
      ...base,
      room: { ...base.room, id, code, status: 'lobby', current_round: 0, live_state: null, started_at: null },
      players: base.players.map((player) => player.id === 'p2' ? { ...player, user_key: 'b'.repeat(64) } : player),
    })
    multiplayerMocks.request.mockImplementation(async (action: string, payload?: Record<string, unknown>) => {
      if (action === 'join_room') {
        const code = String(payload?.code ?? 'ABC123').toUpperCase()
        const snapshot = code === 'DEF456' ? lobbyFor('room-2', 'DEF456') : lobbyFor('room-1', 'ABC123')
        return { ok: true, snapshot, session: { roomCode: code, playerId: 'p1', playerToken: 'token-1' } }
      }
      if (action === 'list_chat') return { ok: true, messages: [] }
      if (action === 'heartbeat') return { ok: true }
      return { ok: true, rooms: [], activeRooms: [] }
    })
    multiplayerMocks.sessions.set('ABC123', { roomCode: 'ABC123', playerId: 'p1', playerToken: 'token-1' })
    multiplayerMocks.sessions.set('DEF456', { roomCode: 'DEF456', playerId: 'p1', playerToken: 'token-1' })
    const auth = authValue()
    const actionsName = L('Ações para Rival', 'Actions for Rival', 'Acciones para Rival')
    const view = render(
      <AuthCtx.Provider value={auth}>
        <Multiplayer initialCode="ABC123" onBack={() => {}} onSignIn={() => {}} />
      </AuthCtx.Provider>,
    )
    fireEvent.click(await screen.findByRole('button', { name: actionsName }))
    expect(await screen.findByRole('dialog', { name: actionsName })).toBeTruthy()

    view.rerender(
      <AuthCtx.Provider value={auth}>
        <Multiplayer initialCode="DEF456" onBack={() => {}} onSignIn={() => {}} />
      </AuthCtx.Provider>,
    )
    await waitFor(() => expect(view.container.querySelector('.room-code')?.textContent).toContain('DEF456'))
    // The same player id seats in the new room, but the selection belonged to room-1.
    expect(screen.getByRole('button', { name: actionsName })).toBeTruthy()
    expect(screen.queryByRole('dialog', { name: actionsName })).toBeNull()

    // Coming back to the first room must not reopen the sheet that was left open there.
    view.rerender(
      <AuthCtx.Provider value={auth}>
        <Multiplayer initialCode="ABC123" onBack={() => {}} onSignIn={() => {}} />
      </AuthCtx.Provider>,
    )
    await waitFor(() => expect(view.container.querySelector('.room-code')?.textContent).toContain('ABC123'))
    expect(screen.getByRole('button', { name: actionsName })).toBeTruthy()
    expect(screen.queryByRole('dialog', { name: actionsName })).toBeNull()
    view.unmount()
  })

  it('sends an inline friend request and refetches the sheet relation', async () => {
    const userKey = 'b'.repeat(64)
    const target = { ...liveSnapshot().players[1]!, user_key: userKey }
    friendsMocks.fetchPublicProfile
      .mockReset()
      .mockResolvedValueOnce(friendshipProfile(userKey, 'none'))
      .mockResolvedValueOnce(friendshipProfile(userKey, 'outgoing'))

    renderPlayerActionsSheet(target)

    fireEvent.click(await screen.findByRole('button', {
      name: L('ADICIONAR AMIGO', 'ADD FRIEND', 'AÑADIR AMIGO'),
    }))

    await waitFor(() => expect(friendsMocks.sendFriendRequest).toHaveBeenCalledWith(userKey, 'player_sheet'))
    await waitFor(() => expect(friendsMocks.fetchPublicProfile).toHaveBeenCalledTimes(2))
    expect(await screen.findByRole('button', {
      name: L('CANCELAR PEDIDO', 'CANCEL REQUEST', 'CANCELAR SOLICITUD'),
    })).toBeTruthy()
  })

  it('shows accept and decline actions for an incoming friendship request', async () => {
    const userKey = 'b'.repeat(64)
    const target = { ...liveSnapshot().players[1]!, user_key: userKey }
    friendsMocks.fetchPublicProfile.mockReset().mockResolvedValue(friendshipProfile(userKey, 'incoming'))

    const view = renderPlayerActionsSheet(target)
    const sheet = await within(view.container).findByRole('dialog', {
      name: L('Ações para Rival', 'Actions for Rival', 'Acciones para Rival'),
    })

    expect(await within(sheet).findByRole('button', {
      name: L('ACEITAR', 'ACCEPT', 'ACEPTAR'),
    })).toBeTruthy()
    expect(within(sheet).getByRole('button', {
      name: L('RECUSAR', 'DECLINE', 'RECHAZAR'),
    })).toBeTruthy()
  })

  it('keeps CPU and viewer-owned sheets free of friendship controls', () => {
    const userKey = 'b'.repeat(64)
    const base = liveSnapshot()
    const cpuView = renderPlayerActionsSheet({ ...base.players[1]!, user_key: userKey, is_cpu: true })

    expect(within(cpuView.container).queryByRole('heading', {
      name: L('Amizade', 'Friendship', 'Amistad'),
    })).toBeNull()
    cpuView.unmount()

    const ownView = renderPlayerActionsSheet({ ...base.players[0]!, user_key: userKey }, 'p1')
    expect(within(ownView.container).queryByRole('heading', {
      name: L('Amizade', 'Friendship', 'Amistad'),
    })).toBeNull()
    expect(friendsMocks.fetchPublicProfile).not.toHaveBeenCalled()
  })

  it('gives paid players no lobby unit and native players the membership fallback instead of an ad request', async () => {
    const base = liveSnapshot()
    const lobby: MultiplayerSnapshot = {
      ...base,
      room: { ...base.room, status: 'lobby', current_round: 0, live_state: null, started_at: null },
    }
    const session = { roomCode: 'ABC123', playerId: 'p1', playerToken: 'token-1' }
    let pushSnapshot: ((snapshot: MultiplayerSnapshot) => void) | null = null
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'join_room') return { ok: true, snapshot: lobby, session }
      if (action === 'list_chat') return { ok: true, messages: [] }
      if (action === 'heartbeat') return { ok: true }
      return { ok: true, rooms: [], activeRooms: [] }
    })
    multiplayerMocks.watch.mockImplementation(async (_roomId: string, _code: string, onChange: (snapshot: MultiplayerSnapshot) => void) => {
      pushSnapshot = onChange
      return () => {}
    })

    const member = renderMultiplayer(authValue({ paid: true }))
    fireEvent.change(screen.getByLabelText(/Room code/i), { target: { value: 'ABC123' } })
    fireEvent.click(screen.getByRole('button', { name: /Join room/i }))
    expect(await screen.findByRole('heading', { name: /World Cup · Classic/ })).toBeTruthy()
    expect(member.container.querySelector('.insert-multiplayer-lobby')).toBeNull()
    expect(member.container.querySelector('.ad-support')).toBeNull()
    expect(member.container.querySelector('.ad-membership-line')).toBeNull()
    await waitFor(() => expect(pushSnapshot).toBeTypeOf('function'))
    act(() => { pushSnapshot?.(base) })
    await waitFor(() => expect(member.container.querySelector('.multiplayer-room-side')).toBeTruthy())
    expect(member.container.querySelector('.insert-multiplayer-rail')).toBeNull()
    member.unmount()

    const nativeExperience = vi.spyOn(nativeRuntime, 'isNativeExperience').mockReturnValue(true)
    const nativeApp = vi.spyOn(nativeRuntime, 'isNativeApp').mockReturnValue(true)
    const store = vi.spyOn(nativeRuntime, 'nativeStoreProvider').mockReturnValue('apple')
    try {
      const native = renderMultiplayer(authValue())
      fireEvent.change(screen.getByLabelText(/Room code/i), { target: { value: 'ABC123' } })
      fireEvent.click(screen.getByRole('button', { name: /Join room/i }))
      const fallback = await waitFor(() => {
        const node = native.container.querySelector<HTMLButtonElement>('button.insert-multiplayer-lobby.ad-support')
        expect(node).toBeTruthy()
        return node!
      })
      expect(fallback.querySelector('.ad-tag')?.textContent).toBe('member')
      expect(fallback.textContent).toContain('Become a 38-0 member')
      expect(fallback.querySelector('.ad-membership-line')).toBeNull()
      expect(fallback.querySelector('ins.adsbygoogle')).toBeNull()
    } finally {
      store.mockRestore()
      nativeApp.mockRestore()
      nativeExperience.mockRestore()
    }
  })

  it('shows a localized abandonment state and returns an expired drafter to the lobby without reseating them', async () => {
    const copies = [
      ['pt', 'Você não completou o draft e saiu da sala.', 'Voltar ao lobby', 'Multiplayer'],
      ['en', "You didn't complete the draft and left the room.", 'Back to lobby', 'Multiplayer'],
      ['es', 'No completaste el draft y saliste de la sala.', 'Volver al lobby', 'Multijugador'],
    ] as const

    for (const [lang, message, backLabel, lobbyHeading] of copies) {
      setLang(lang)
      multiplayerMocks.sessions.set('ABC123', { roomCode: 'ABC123', playerId: 'p1', playerToken: 'token-1' })
      multiplayerMocks.request.mockImplementation(async (action: string) => {
        if (action === 'join_room') return { ok: false, error: 'draft-abandoned' }
        if (action === 'list_public') return { ok: true, rooms: [], activeRooms: [] }
        return { ok: false, error: 'test-stop' }
      })

      const view = renderMultiplayer(authValue(), { initialCode: 'ABC123' })
      expect(await screen.findByText(message)).toBeTruthy()
      expect(multiplayerMocks.sessions.has('ABC123')).toBe(false)
      const joinCalls = multiplayerMocks.request.mock.calls.filter(([action]) => action === 'join_room')
      expect(joinCalls.length).toBeGreaterThan(0)
      expect(joinCalls.every(([, payload]) => (payload as { playerId?: string }).playerId === 'p1')).toBe(true)
      expect(multiplayerMocks.request.mock.calls.some(([action]) => action === 'heartbeat')).toBe(false)

      fireEvent.click(screen.getByRole('button', { name: new RegExp(backLabel, 'i') }))
      expect(await screen.findByRole('heading', { name: lobbyHeading })).toBeTruthy()
      expect(window.location.pathname).toBe('/multi')
      view.unmount()
      multiplayerMocks.request.mockReset()
      multiplayerMocks.sessions.clear()
    }
  })

  it('silently reclaims an expired heartbeat seat without leaving or showing an error', async () => {
    const base = liveSnapshot()
    const lobby: MultiplayerSnapshot = {
      ...base,
      room: { ...base.room, status: 'lobby', current_round: 0, live_state: null },
    }
    const staleSession = { roomCode: 'ABC123', playerId: 'p1', playerToken: 'token-stale' }
    const freshSession = { roomCode: 'ABC123', playerId: 'p1', playerToken: 'token-fresh' }
    let joinCalls = 0
    let heartbeatCalls = 0
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'join_room') {
        joinCalls += 1
        return joinCalls === 1
          ? { ok: true, snapshot: lobby, session: staleSession }
          : { ok: true, snapshot: lobby, session: freshSession }
      }
      if (action === 'heartbeat') {
        heartbeatCalls += 1
        return heartbeatCalls === 1 ? { ok: false, error: 'player-not-found' } : { ok: true }
      }
      if (action === 'list_chat') return { ok: true, messages: [] }
      return { ok: true, rooms: [], activeRooms: [] }
    })
    const replaceState = vi.spyOn(history, 'replaceState')

    try {
      const view = renderMultiplayer(authValue({ paid: true, displayName: 'Host' }))
      fireEvent.change(screen.getByLabelText(new RegExp(L('Código da sala', 'Room code', 'Código de sala'), 'i')), {
        target: { value: 'ABC123' },
      })
      fireEvent.click(screen.getByRole('button', { name: new RegExp(L('Entrar na sala', 'Join room', 'Entrar en sala'), 'i') }))

      await waitFor(() => expect(multiplayerMocks.sessions.get('ABC123')?.playerToken).toBe('token-fresh'))
      expect(view.container.querySelector('.room-code')?.textContent).toContain('ABC123')
      expect(screen.queryByText(L(
        'Sua vaga salva expirou. Entre novamente em uma sala aberta.',
        'Your saved seat expired. Join an open room again.',
        'Tu cupo guardado expiró. Entra de nuevo en una sala abierta.',
      ))).toBeNull()
      expect(replaceState.mock.calls.some(([, , url]) => url === '/multi')).toBe(false)
      const rejoinPayload = multiplayerMocks.request.mock.calls
        .filter(([action]) => action === 'join_room')
        .at(-1)?.[1] as { playerId?: string; playerToken?: string }
      expect(rejoinPayload.playerId).toBeUndefined()
      expect(rejoinPayload.playerToken).toBeUndefined()
      view.unmount()
    } finally {
      replaceState.mockRestore()
    }
  })

  it('ejects with the existing message when an expired heartbeat seat cannot be reclaimed', async () => {
    const base = liveSnapshot()
    const lobby: MultiplayerSnapshot = {
      ...base,
      room: { ...base.room, status: 'lobby', current_round: 0, live_state: null },
    }
    const staleSession = { roomCode: 'ABC123', playerId: 'p1', playerToken: 'token-stale' }
    let joinCalls = 0
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'join_room') {
        joinCalls += 1
        return joinCalls === 1
          ? { ok: true, snapshot: lobby, session: staleSession }
          : { ok: false, error: 'room-full' }
      }
      if (action === 'heartbeat') return { ok: false, error: 'player-not-found' }
      if (action === 'list_chat') return { ok: true, messages: [] }
      return { ok: true, rooms: [], activeRooms: [] }
    })

    const view = renderMultiplayer(authValue({ paid: true, displayName: 'Host' }))
    fireEvent.change(screen.getByLabelText(new RegExp(L('Código da sala', 'Room code', 'Código de sala'), 'i')), {
      target: { value: 'ABC123' },
    })
    fireEvent.click(screen.getByRole('button', { name: new RegExp(L('Entrar na sala', 'Join room', 'Entrar en sala'), 'i') }))

    expect(await screen.findByText(L(
      'Sua vaga salva expirou. Entre novamente em uma sala aberta.',
      'Your saved seat expired. Join an open room again.',
      'Tu cupo guardado expiró. Entra de nuevo en una sala abierta.',
    ))).toBeTruthy()
    expect(view.container.querySelector('.room-panel h2')).toBeNull()
    expect(multiplayerMocks.sessions.has('ABC123')).toBe(false)
    expect(window.location.pathname).toBe('/multi')
    expect(joinCalls).toBe(2)
    view.unmount()
  })

  // Two devices on one account: the second holds the seat in the private draft, the first reloads
  // and the server rotates the seat's token. The next request of the second device is refused
  // (player-not-found) while its screen holds picks the server never took. The screen has to settle
  // on one state the server decides: the room with the draft the server stored, the lobby with the
  // notice, or the abandonment panel. Never the local draft together with the notice.
  describe('a seat the server refuses during the private draft', () => {
    const EXPIRED_NOTICE = 'Sua vaga salva expirou. Entre novamente em uma sala aberta.'
    const LINEUP_COMPLETE = 'Escalação fechada!'
    const staleSession = { roomCode: 'ABC123', playerId: 'p1', playerToken: 'token-stale' }
    const freshSession = { roomCode: 'ABC123', playerId: 'p1', playerToken: 'token-fresh' }
    type SeatPayload = { playerId?: string; playerToken?: string; draftOps?: MultiplayerDraftTraceOp[]; picksCount?: number }
    type SeatAnswer = Record<string, unknown> | undefined

    beforeEach(async () => {
      setLang('pt')
      // The real draft sync over the mocked request layer: the double of this file never tells the
      // screen that a draft_progress was refused.
      const actual = await vi.importActual<typeof import('../src/multiplayerDraftSync')>('../src/multiplayerDraftSync')
      draftSyncMocks.create.mockImplementation(actual.createMultiplayerDraftSync)
    })

    const sent = (action: string) => multiplayerMocks.request.mock.calls
      .filter(([name]) => name === action)
      .map(([, payload]) => (payload ?? {}) as SeatPayload)
    // The reclaim is a join by the code alone: no seat id and no token.
    const reclaims = () => sent('join_room').filter((payload) => !payload.playerId && !payload.playerToken)
    // What the player has in front of them: the label of the draft, every notice and the room.
    const seatScreen = () => ({
      draft: document.querySelector('.multiplayer-draft .draft-count')?.textContent ?? null,
      notices: Array.from(document.querySelectorAll('.multiplayer-msg > span')).map((node) => node.textContent),
      room: document.querySelector('.room-code')?.textContent ?? null,
    })

    // A brasileirao room in the draft. The server holds three signings of the seat.
    async function seatFixture() {
      await loadPool('brasileirao', false, ENGINE_VERSION)
      const formation = FORMATIONS.find((f) => f.id === '4-3-3')!
      const budget = rerollBudget(false, false)
      const seed = 515151
      let expected = startDraft(getPool('brasileirao', false, ENGINE_VERSION), formation, mulberry32(deriveMultiplayerDraftSeed(seed, 1)),
        budget.total, false, potPicksFor('roundRobin'), budget.adGated)
      const storedOps: MultiplayerDraftTraceOp[] = []
      const storedNames: string[] = []
      for (let i = 0; i < 3; i++) {
        const option = expected.current.players
          .map((candidate, index) => ({ candidate, index, slots: eligibleSlotsFor(candidate, expected) }))
          .find((entry) => entry.slots.length > 0)!
        storedOps.push(['p', option.index, option.slots[0]])
        storedNames.push(option.candidate.name)
        expected = pickPlayer(expected, option.candidate, option.slots[0])
      }
      const base = liveSnapshot()
      const now = new Date().toISOString()
      // The room as an answer to the seat itself gives it: its own seat carries the stored ops.
      const roomWith = (ops: MultiplayerDraftTraceOp[], confirmed = false): MultiplayerSnapshot => ({
        ...base,
        room: {
          ...base.room, competition: 'brasileirao', league: 'brasileirao', mode: 'roundRobin', capacity: 20,
          status: 'drafting', seed, current_round: 0, live_state: null, started_at: now, updated_at: now,
        },
        players: base.players.slice(0, 2).map((player) => player.id === 'p1'
          ? {
            ...player,
            draft_status: confirmed ? 'confirmed' as const : 'drafting' as const,
            picks_count: ops.filter((op) => op[0] === 'p').length,
            average: confirmed ? 82 : null,
            xi: confirmed ? xi() : null,
            confirmed_at: confirmed ? now : null,
            draft_ops: ops,
          }
          : { ...player, draft_status: 'drafting' as const, picks_count: 0, average: null, xi: null, confirmed_at: null }),
      })
      return { storedOps, storedNames, roomWith }
    }

    // Opens the room from the saved seat. `answer` decides the requests of the scenario; a request it
    // leaves alone gets a plain ok, and a reclaim nobody scripted is refused.
    async function openSavedSeat(
      seat: Awaited<ReturnType<typeof seatFixture>>,
      answer: (action: string, payload: SeatPayload) => SeatAnswer | Promise<SeatAnswer>,
    ) {
      multiplayerMocks.sessions.set('ABC123', staleSession)
      multiplayerMocks.request.mockImplementation(async (action: string, payload: SeatPayload = {}) => {
        const scripted = await answer(action, payload)
        if (scripted) return scripted
        if (action === 'join_room') {
          return payload.playerToken
            ? { ok: true, snapshot: seat.roomWith(seat.storedOps), session: staleSession }
            : { ok: false, error: 'room-full' }
        }
        if (action === 'list_chat') return { ok: true, messages: [] }
        return { ok: true, rooms: [], activeRooms: [], myRooms: [] }
      })
      const view = renderMultiplayer(authValue({ displayName: 'Host' }), { initialCode: 'ABC123' })
      expect(await screen.findByText('Contratação 4/11', undefined, { timeout: 10_000 })).toBeTruthy()
      expect(seatScreen()).toEqual({ draft: 'Contratação 4/11', notices: [], room: 'ABC123' })
      return view
    }

    // The handlers of every room connection the screen opened, to deliver a heartbeat answer by hand.
    function recordRoomConnections() {
      const connections: RoomConnectionHandlers[] = []
      const connect = multiplayerMocks.connect.getMockImplementation()!
      multiplayerMocks.connect.mockImplementation(async (options: RoomConnectionOptions, handlers: RoomConnectionHandlers) => {
        connections.push(handlers)
        return connect(options, handlers)
      })
      return connections
    }

    const signNext = () => {
      const sticker = Array.from(document.querySelectorAll<HTMLButtonElement>('.multiplayer-draft button.sticker'))
        .find((button) => !button.disabled)
      if (!sticker) throw new Error('no player on the table can be signed')
      fireEvent.click(sticker)
      const slot = document.querySelector<HTMLButtonElement>('.choice-box .slots button')
      if (slot) fireEvent.click(slot)
    }
    // Signs on this device until the XI is complete. The eleventh signing confirms the draft by
    // itself, which first sends the ops of the seat (draft_progress).
    const signTheRest = () => {
      for (let guard = 0; guard < 11 && seatScreen().draft !== LINEUP_COMPLETE; guard++) signNext()
      expect(seatScreen().draft).toBe(LINEUP_COMPLETE)
    }
    const picksOf = (payload: SeatPayload) => (payload.draftOps ?? []).filter((op) => op[0] === 'p').length
    // The screen while a reclaim may be out: what the player sees and how many reclaims were sent.
    const pendingScreen = () => ({ ...seatScreen(), reclaims: reclaims().length })

    it('goes back to the draft the server stored when draft_progress is refused and the seat is reclaimed', async () => {
      const seat = await seatFixture()
      await openSavedSeat(seat, (action, payload) => {
        if (action === 'draft_progress' && payload.playerToken === 'token-stale') return { ok: false, error: 'player-not-found' }
        if (action === 'join_room' && !payload.playerToken) return { ok: true, snapshot: seat.roomWith(seat.storedOps), session: freshSession }
      })

      signTheRest()

      // One state, the server's: the room, its three signings, no notice and no finished line-up.
      await waitFor(() => expect(seatScreen()).toEqual({ draft: 'Contratação 4/11', notices: [], room: 'ABC123' }), { timeout: 5_000 })
      expect(screen.queryByText(EXPIRED_NOTICE)).toBeNull()
      expect(screen.queryByText(LINEUP_COMPLETE)).toBeNull()
      expect(screen.getByRole('heading', { name: 'Seu draft da sala' })).toBeTruthy()
      expect(document.querySelectorAll('.lineup-panel .slot-name:not(.empty)')).toHaveLength(3)
      for (const name of seat.storedNames) expect(screen.getAllByText(name).length).toBeGreaterThan(0)
      expect(window.location.pathname).toBe('/multi/ABC123')
      // The eleven local signings went out once, on the dead token, and nothing confirmed them.
      expect(sent('draft_progress').map((payload) => [payload.playerToken, picksOf(payload)])).toEqual([['token-stale', 11]])
      expect(sent('confirm_draft')).toEqual([])
      // One reclaim, and the seat it gave back is the saved one.
      expect(reclaims()).toHaveLength(1)
      expect(multiplayerMocks.sessions.get('ABC123')).toEqual(freshSession)
      await waitFor(() => expect(sent('heartbeat').map((payload) => payload.playerToken)).toEqual(['token-stale', 'token-fresh']))

      // The next signing goes out on the new token, over the ops of the server: 3 + 1, not 11 + 1.
      await threeSecondsOfTimersAfter(signNext)
      const progress = sent('draft_progress').at(-1)!
      expect(progress.playerToken).toBe('token-fresh')
      expect(progress.draftOps).toHaveLength(4)
      expect(progress.draftOps!.slice(0, 3)).toEqual(seat.storedOps)
      expect(progress.picksCount).toBe(4)
      expect(seatScreen()).toEqual({ draft: 'Contratação 5/11', notices: [], room: 'ABC123' })
      expect(reclaims()).toHaveLength(1)
    }, 30_000)

    it('leaves for the lobby with the notice, once, when the reclaim is refused too', async () => {
      const seat = await seatFixture()
      await openSavedSeat(seat, (action, payload) => {
        if (action === 'draft_progress') return { ok: false, error: 'player-not-found' }
        if (action === 'join_room' && !payload.playerToken) return { ok: false, error: 'player-not-found' }
      })

      signTheRest()

      await waitFor(() => expect(seatScreen()).toEqual({ draft: null, notices: [EXPIRED_NOTICE], room: null }), { timeout: 5_000 })
      expect(screen.getByRole('heading', { name: 'Multiplayer' })).toBeTruthy()
      expect(screen.queryByRole('heading', { name: 'Seu draft da sala' })).toBeNull()
      expect(screen.queryByText(LINEUP_COMPLETE)).toBeNull()
      expect(screen.getAllByText(EXPIRED_NOTICE)).toHaveLength(1)
      expect(multiplayerMocks.sessions.has('ABC123')).toBe(false)
      expect(window.location.pathname).toBe('/multi')
      expect(reclaims()).toHaveLength(1)
      expect(sent('confirm_draft')).toEqual([])
    }, 30_000)

    it('reclaims the seat when confirm_draft itself is refused, and confirms the eleven signings the server holds', async () => {
      const seat = await seatFixture()
      // The server took the eleven signings (draft_progress) before the token was rotated.
      let serverOps = seat.storedOps
      await openSavedSeat(seat, (action, payload) => {
        if (action === 'draft_progress') {
          serverOps = payload.draftOps!
          return { ok: true }
        }
        if (action === 'confirm_draft') {
          return payload.playerToken === 'token-fresh'
            ? { ok: true, snapshot: seat.roomWith(serverOps, true) }
            : { ok: false, error: 'player-not-found' }
        }
        if (action === 'join_room' && !payload.playerToken) return { ok: true, snapshot: seat.roomWith(serverOps), session: freshSession }
      })

      signTheRest()

      const confirmedScreen = () => ({ ...seatScreen(), confirmed: screen.queryAllByRole('heading', { name: 'Draft confirmado' }).length })
      await waitFor(() => expect(confirmedScreen()).toEqual({ draft: null, notices: [], room: 'ABC123', confirmed: 1 }), { timeout: 5_000 })
      expect(screen.queryByText(EXPIRED_NOTICE)).toBeNull()
      expect(screen.queryByText(LINEUP_COMPLETE)).toBeNull()
      expect(sent('confirm_draft').map((payload) => [payload.playerToken, picksOf(payload)])).toEqual([
        ['token-stale', 11],
        ['token-fresh', 11],
      ])
      expect(reclaims()).toHaveLength(1)
      expect(multiplayerMocks.sessions.get('ABC123')).toEqual(freshSession)
    }, 30_000)

    it('reclaims once when the draft sync and the heartbeat report the same loss at the same time', async () => {
      const seat = await seatFixture()
      const connections = recordRoomConnections()
      const reclaim = deferred<SeatAnswer>()
      await openSavedSeat(seat, (action, payload) => {
        if (action === 'draft_progress' && payload.playerToken === 'token-stale') return { ok: false, error: 'player-not-found' }
        if (action === 'join_room' && !payload.playerToken) return reclaim.promise
      })
      const roomConnection = connections.at(-1)!

      signTheRest()

      // The reclaim is out and not answered yet: nothing is said about the seat meanwhile.
      await waitFor(() => expect(pendingScreen()).toEqual({ draft: LINEUP_COMPLETE, notices: [], room: 'ABC123', reclaims: 1 }), { timeout: 5_000 })
      // The heartbeat of the same dead token is refused while that reclaim is still out.
      await act(async () => {
        void roomConnection.onError?.(new Error('player-not-found'), 'heartbeat')
        await new Promise((resolve) => setTimeout(resolve, 0))
      })
      expect(pendingScreen()).toEqual({ draft: LINEUP_COMPLETE, notices: [], room: 'ABC123', reclaims: 1 })
      expect(multiplayerMocks.sessions.get('ABC123')).toEqual(staleSession)

      await act(async () => {
        reclaim.resolve({ ok: true, snapshot: seat.roomWith(seat.storedOps), session: freshSession })
        await new Promise((resolve) => setTimeout(resolve, 0))
      })
      await waitFor(() => expect(pendingScreen()).toEqual({ draft: 'Contratação 4/11', notices: [], room: 'ABC123', reclaims: 1 }), { timeout: 5_000 })
      expect(multiplayerMocks.sessions.get('ABC123')).toEqual(freshSession)
      expect(window.location.pathname).toBe('/multi/ABC123')
    }, 30_000)

    // The real draft sync reports the loss only after the heartbeat has started a reclaim.
    // Hold its response and the retry clock so the order does not depend on either request's timing.
    async function withHeartbeatFirst(
      steps: (options: {
        seat: Awaited<ReturnType<typeof seatFixture>>
        view: Awaited<ReturnType<typeof openSavedSeat>>
        firstReclaim: ReturnType<typeof deferred<SeatAnswer>>
        retryReclaim: ReturnType<typeof deferred<SeatAnswer>>
        reportHeartbeatLoss: () => Promise<void>
        advance: (ms: number) => Promise<void>
      }) => Promise<void>,
    ) {
      const seat = await seatFixture()
      const connections = recordRoomConnections()
      const firstReclaim = deferred<SeatAnswer>()
      const retryReclaim = deferred<SeatAnswer>()
      let attempts = 0
      const view = await openSavedSeat(seat, (action, payload) => {
        if (action === 'draft_progress' && payload.playerToken === 'token-stale') return { ok: false, error: 'player-not-found' }
        if (action === 'join_room' && !payload.playerToken) return (++attempts === 1 ? firstReclaim : retryReclaim).promise
      })
      const connection = connections.at(-1)!
      const reportHeartbeatLoss = () => act(async () => { void connection.onError?.(new Error('player-not-found'), 'heartbeat') })
      const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldClearNativeTimers: true })
      try {
        await reportHeartbeatLoss()
        expect(reclaims()).toHaveLength(1)
        expect(sent('draft_progress')).toEqual([])
        signTheRest()
        await act(async () => {})
        expect(sent('draft_progress').map((payload) => [payload.playerToken, picksOf(payload)])).toEqual([['token-stale', 11]])
        expect(sent('confirm_draft')).toEqual([])
        expect(pendingScreen()).toEqual({ draft: LINEUP_COMPLETE, notices: [], room: 'ABC123', reclaims: 1 })
        await steps({ seat, view, firstReclaim, retryReclaim, reportHeartbeatLoss, advance })
      } finally {
        vi.useRealTimers()
      }
      return seat
    }

    it('retries a heartbeat-first reclaim after draft sync is refused and restores the server draft', async () => {
      const seat = await withHeartbeatFirst(async ({ seat, firstReclaim, retryReclaim, reportHeartbeatLoss, advance }) => {
        await act(async () => { firstReclaim.resolve({ ok: false, error: 'Failed to fetch' }) })
        await advance(2_999)
        expect(pendingScreen()).toEqual({ draft: LINEUP_COMPLETE, notices: [], room: 'ABC123', reclaims: 1 })
        await advance(1)
        expect(reclaims()).toHaveLength(2)
        await reportHeartbeatLoss()
        expect(reclaims()).toHaveLength(2)
        await act(async () => { retryReclaim.resolve({ ok: true, snapshot: seat.roomWith(seat.storedOps), session: freshSession }) })
      })
      await waitFor(() => expect(pendingScreen()).toEqual({ draft: 'Contratação 4/11', notices: [], room: 'ABC123', reclaims: 2 }))
      expect(document.querySelectorAll('.lineup-panel .slot-name:not(.empty)')).toHaveLength(3)
      expect(multiplayerMocks.sessions.get('ABC123')).toEqual(freshSession)
      expect(window.location.pathname).toBe('/multi/ABC123')
      await threeSecondsOfTimersAfter(signNext)
      const progress = sent('draft_progress').at(-1)
      expect(progress).toMatchObject({ playerToken: 'token-fresh', picksCount: 4 })
      expect(progress?.draftOps?.slice(0, 3)).toEqual(seat.storedOps)
    }, 30_000)

    it('does not retry a terminal refusal of the shared reclaim', async () => {
      await withHeartbeatFirst(async ({ firstReclaim, reportHeartbeatLoss, advance }) => {
        await act(async () => { firstReclaim.resolve({ ok: false, error: 'room-already-started' }) })
        expect(seatScreen()).toEqual({ draft: null, notices: [EXPIRED_NOTICE], room: null })
        await reportHeartbeatLoss()
        await advance(6_000)
        expect(pendingScreen()).toEqual({ draft: null, notices: [EXPIRED_NOTICE], room: null, reclaims: 1 })
      })
      expect(multiplayerMocks.sessions.has('ABC123')).toBe(false)
      expect(window.location.pathname).toBe('/multi')
    }, 30_000)

    it('does not retry the shared reclaim after leaving during the network backoff', async () => {
      await withHeartbeatFirst(async ({ firstReclaim, advance }) => {
        await act(async () => { firstReclaim.resolve({ ok: false, error: 'Failed to fetch' }) })
        fireEvent.click(screen.getByRole('button', { name: 'Sair da sala' }))
        fireEvent.click(screen.getByRole('button', { name: 'Só sair (guardar vaga)' }))
        await advance(3_000)
        expect(pendingScreen()).toEqual({ draft: null, notices: [], room: null, reclaims: 1 })
      })
      expect(multiplayerMocks.sessions.get('ABC123')).toEqual(staleSession)
      expect(window.location.pathname).toBe('/multi')
    }, 30_000)

    it.each(['room', 'account'] as const)('ignores a successful retry from before the %s changed', async (changed) => {
      await withHeartbeatFirst(async ({ seat, view, firstReclaim, retryReclaim, advance }) => {
        await act(async () => { firstReclaim.resolve({ ok: false, error: 'Failed to fetch' }) })
        await advance(3_000)
        expect(reclaims()).toHaveLength(2)
        const userId = changed === 'account' ? 'user-2' : 'user-1'
        const initialCode = changed === 'room' ? 'DEF456' : null
        view.rerender(
          <AuthCtx.Provider value={authValue({ displayName: 'Host', userId })}>
            <Multiplayer initialCode={initialCode} onBack={() => {}} onSignIn={() => {}} />
          </AuthCtx.Provider>,
        )
        expect(seatScreen()).toEqual({ draft: null, notices: [], room: null })
        await act(async () => { retryReclaim.resolve({ ok: true, snapshot: seat.roomWith(seat.storedOps), session: freshSession }) })
        expect(pendingScreen()).toEqual({ draft: null, notices: [], room: null, reclaims: 2 })
      })
      expect(multiplayerMocks.sessions.get('ABC123')).toEqual(staleSession)
    }, 30_000)

    it('keeps the reclaimed seat when another answer on the dead token lands right after the reclaim', async () => {
      const seat = await seatFixture()
      const connections = recordRoomConnections()
      const reclaim = deferred<SeatAnswer>()
      await openSavedSeat(seat, (action, payload) => {
        if (action === 'draft_progress' && payload.playerToken === 'token-stale') return { ok: false, error: 'player-not-found' }
        if (action === 'join_room' && !payload.playerToken) return reclaim.promise
      })
      const staleConnection = connections.at(-1)!

      signTheRest()
      await waitFor(() => expect(pendingScreen()).toEqual({ draft: LINEUP_COMPLETE, notices: [], room: 'ABC123', reclaims: 1 }), { timeout: 5_000 })

      // The reclaim answers, and before the screen renders the new seat the heartbeat that was still
      // out on the dead token is refused: the same loss, already recovered, not a second one.
      await act(async () => {
        reclaim.resolve({ ok: true, snapshot: seat.roomWith(seat.storedOps), session: freshSession })
        await new Promise((resolve) => setTimeout(resolve, 0))
        expect(multiplayerMocks.sessions.get('ABC123')).toEqual(freshSession)
        void staleConnection.onError?.(new Error('player-not-found'), 'heartbeat')
        await new Promise((resolve) => setTimeout(resolve, 0))
      })

      await waitFor(() => expect(seatScreen()).toEqual({ draft: 'Contratação 4/11', notices: [], room: 'ABC123' }), { timeout: 5_000 })
      expect(multiplayerMocks.sessions.get('ABC123')).toEqual(freshSession)
      expect(reclaims()).toHaveLength(1)
      expect(window.location.pathname).toBe('/multi/ABC123')
    }, 30_000)

    it('leaves for the lobby with the notice when the reclaimed seat is lost again', async () => {
      const seat = await seatFixture()
      await openSavedSeat(seat, (action, payload) => {
        // The other device takes the seat back each time: every token this one gets ends up dead.
        if (action === 'draft_progress') return { ok: false, error: 'player-not-found' }
        if (action === 'join_room' && !payload.playerToken) return { ok: true, snapshot: seat.roomWith(seat.storedOps), session: freshSession }
      })

      signTheRest()
      await waitFor(() => expect(seatScreen()).toEqual({ draft: 'Contratação 4/11', notices: [], room: 'ABC123' }), { timeout: 5_000 })
      expect(multiplayerMocks.sessions.get('ABC123')).toEqual(freshSession)

      await threeSecondsOfTimersAfter(signNext)

      await waitFor(() => expect(seatScreen()).toEqual({ draft: null, notices: [EXPIRED_NOTICE], room: null }), { timeout: 5_000 })
      expect(sent('draft_progress').map((payload) => [payload.playerToken, picksOf(payload)])).toEqual([
        ['token-stale', 11],
        ['token-fresh', 4],
      ])
      expect(screen.getByRole('heading', { name: 'Multiplayer' })).toBeTruthy()
      expect(reclaims()).toHaveLength(1)
      expect(multiplayerMocks.sessions.has('ABC123')).toBe(false)
      expect(window.location.pathname).toBe('/multi')
    }, 30_000)

    it('does not put the player back in a room they left while the reclaim was out', async () => {
      const seat = await seatFixture()
      const reclaim = deferred<SeatAnswer>()
      await openSavedSeat(seat, (action, payload) => {
        if (action === 'draft_progress') return { ok: false, error: 'player-not-found' }
        if (action === 'join_room' && !payload.playerToken) return reclaim.promise
      })

      signTheRest()
      await waitFor(() => expect(pendingScreen()).toEqual({ draft: LINEUP_COMPLETE, notices: [], room: 'ABC123', reclaims: 1 }), { timeout: 5_000 })
      fireEvent.click(screen.getByRole('button', { name: 'Sair da sala' }))
      fireEvent.click(screen.getByRole('button', { name: 'Só sair (guardar vaga)' }))
      expect(seatScreen()).toEqual({ draft: null, notices: [], room: null })

      await act(async () => {
        reclaim.resolve({ ok: true, snapshot: seat.roomWith(seat.storedOps), session: freshSession })
        await new Promise((resolve) => setTimeout(resolve, 0))
      })
      expect(seatScreen()).toEqual({ draft: null, notices: [], room: null })
      expect(multiplayerMocks.sessions.get('ABC123')).toEqual(staleSession)
      expect(window.location.pathname).toBe('/multi')
    }, 30_000)

    it('still shows the abandonment panel when draft_progress says the draft was abandoned', async () => {
      const seat = await seatFixture()
      await openSavedSeat(seat, (action) => {
        if (action === 'draft_progress') return { ok: false, error: 'draft-abandoned' }
      })

      signTheRest()

      expect(await screen.findByRole('heading', { name: 'Você saiu da sala' }, { timeout: 5_000 })).toBeTruthy()
      expect(seatScreen()).toEqual({ draft: null, notices: [], room: null })
      expect(screen.queryByText(EXPIRED_NOTICE)).toBeNull()
      expect(reclaims()).toEqual([])
      expect(multiplayerMocks.sessions.has('ABC123')).toBe(false)
    }, 30_000)

    it('shows the abandonment panel when the heartbeat says the draft was abandoned', async () => {
      const seat = await seatFixture()
      const connections = recordRoomConnections()
      await openSavedSeat(seat, () => undefined)

      await act(async () => { await connections.at(-1)!.onError?.(new Error('draft-abandoned'), 'heartbeat') })

      expect(await screen.findByRole('heading', { name: 'Você saiu da sala' }, { timeout: 5_000 })).toBeTruthy()
      expect(seatScreen()).toEqual({ draft: null, notices: [], room: null })
      expect(reclaims()).toEqual([])
      expect(multiplayerMocks.sessions.has('ABC123')).toBe(false)
    }, 30_000)

    // The account switches while the connection of the previous account's seat is still open: the
    // screen has rendered the next account and its effects run, but the room is not closed yet. A
    // refusal that the heartbeat of the previous seat reports right then is not the next account's.
    it("leaves the next account's saved seats and screen alone when the previous seat's heartbeat is refused during a switch", async () => {
      const seat = await seatFixture()
      const connections = recordRoomConnections()
      const view = await openSavedSeat(seat, () => undefined)
      const connection = connections.at(-1)!
      // Its effect runs after those of the screen, in the commit that renders the next account.
      function RefusedDuringSwitch({ userId }: { userId: string }) {
        useEffect(() => {
          if (userId !== 'user-1') void connection.onError?.(new Error('draft-abandoned'), 'heartbeat')
        }, [userId])
        return null
      }
      const tree = (userId: string) => (
        <AuthCtx.Provider value={authValue({ displayName: 'Host', userId })}>
          <Multiplayer initialCode="ABC123" onBack={() => {}} onSignIn={() => {}} />
          <RefusedDuringSwitch userId={userId} />
        </AuthCtx.Provider>
      )

      await act(async () => { view.rerender(tree('user-2')) })
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })

      expect(screen.queryByRole('heading', { name: 'Você saiu da sala' })).toBeNull()
      expect(multiplayerMocks.sessions.get('ABC123')).toEqual(staleSession)
      expect(reclaims()).toEqual([])
    }, 30_000)

    it('still only shows the message of an error that is not about the seat, and keeps the draft', async () => {
      const seat = await seatFixture()
      await openSavedSeat(seat, (action) => {
        if (action === 'draft_progress') return { ok: false, error: 'rate-limit' }
      })

      await threeSecondsOfTimersAfter(signNext)

      await waitFor(() => expect(seatScreen()).toEqual({
        draft: 'Contratação 5/11',
        notices: ['Muitas solicitações agora. Aguarde alguns segundos e tente de novo.'],
        room: 'ABC123',
      }), { timeout: 5_000 })
      expect(sent('draft_progress').map((payload) => [payload.playerToken, picksOf(payload)])).toEqual([['token-stale', 4]])
      expect(reclaims()).toEqual([])
      expect(multiplayerMocks.sessions.get('ABC123')).toEqual(staleSession)
      expect(window.location.pathname).toBe('/multi/ABC123')
    }, 30_000)

    // The reclaim of a seat refused in the draft, with the wait between two tries on a clock the
    // test moves. `signTheRest` runs with that clock already held, so no wait runs on its own.
    async function refusedDraftWithHeldWaits(reclaim: (attempt: number) => SeatAnswer, steps: (advance: (ms: number) => Promise<void>) => Promise<void>) {
      const seat = await seatFixture()
      let attempts = 0
      await openSavedSeat(seat, (action, payload) => {
        if (action === 'draft_progress' && payload.playerToken === 'token-stale') return { ok: false, error: 'player-not-found' }
        if (action === 'join_room' && !payload.playerToken) return reclaim(++attempts) ?? { ok: true, snapshot: seat.roomWith(seat.storedOps), session: freshSession }
      })
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldClearNativeTimers: true })
      try {
        signTheRest()
        await steps(async (ms) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms) }) })
      } finally {
        vi.useRealTimers()
      }
    }

    it('asks for the seat again a moment later when the reclaim fails for the network', async () => {
      await refusedDraftWithHeldWaits(
        (attempt) => attempt === 1 ? { ok: false, error: 'Failed to fetch' } : undefined,
        async (advance) => {
          // The first reclaim failed for the network: the seat is kept and nothing is said, but the
          // draft sync has stopped and the heartbeat is a minute away.
          await advance(2_900)
          expect(pendingScreen()).toEqual({ draft: LINEUP_COMPLETE, notices: [], room: 'ABC123', reclaims: 1 })
          expect(multiplayerMocks.sessions.get('ABC123')).toEqual(staleSession)
          await advance(200)
          expect(reclaims()).toHaveLength(2)
        },
      )

      // The second try gave the seat back: the draft of the server, no notice.
      await waitFor(() => expect(seatScreen()).toEqual({ draft: 'Contratação 4/11', notices: [], room: 'ABC123' }), { timeout: 5_000 })
      expect(multiplayerMocks.sessions.get('ABC123')).toEqual(freshSession)
      expect(reclaims()).toHaveLength(2)
    }, 30_000)

    it('stops asking after a few tries, and the seat stays for the next heartbeat', async () => {
      await refusedDraftWithHeldWaits(
        () => ({ ok: false, error: 'Failed to fetch' }),
        async (advance) => {
          for (let turn = 0; turn < 10; turn++) await advance(3_000)
        },
      )

      // The first try and two more, then no more: the seat and its saved token are kept.
      expect(pendingScreen()).toEqual({ draft: LINEUP_COMPLETE, notices: [], room: 'ABC123', reclaims: 3 })
      expect(multiplayerMocks.sessions.get('ABC123')).toEqual(staleSession)
      expect(window.location.pathname).toBe('/multi/ABC123')
    }, 30_000)
  })

  it('keeps the loaded room when initialCode catches up, but resets for a different room code', async () => {
    const base = liveSnapshot()
    const lobby: MultiplayerSnapshot = {
      ...base,
      room: { ...base.room, status: 'lobby', current_round: 0, live_state: null },
    }
    const session = { roomCode: 'ABC123', playerId: 'p1', playerToken: 'token-1' }
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'join_room') return { ok: true, snapshot: lobby, session }
      if (action === 'heartbeat') return { ok: true }
      if (action === 'list_chat') return { ok: true, messages: [] }
      return { ok: true, rooms: [], activeRooms: [] }
    })
    const auth = authValue({ paid: true, displayName: '' })
    const view = render(
      <AuthCtx.Provider value={auth}>
        <Multiplayer initialCode={null} onBack={() => {}} onSignIn={() => {}} />
      </AuthCtx.Provider>,
    )
    fireEvent.change(screen.getByLabelText(new RegExp(L('Código da sala', 'Room code', 'Código de sala'), 'i')), {
      target: { value: 'ABC123' },
    })
    fireEvent.click(screen.getByRole('button', { name: new RegExp(L('Entrar na sala', 'Join room', 'Entrar en sala'), 'i') }))
    await waitFor(() => expect(view.container.querySelector('.room-code')?.textContent).toContain('ABC123'))
    const joinsAfterEntry = multiplayerMocks.request.mock.calls.filter(([action]) => action === 'join_room').length

    view.rerender(
      <AuthCtx.Provider value={auth}>
        <Multiplayer initialCode="abc123" onBack={() => {}} onSignIn={() => {}} />
      </AuthCtx.Provider>,
    )
    await act(async () => { await Promise.resolve() })
    expect(view.container.querySelector('.room-code')?.textContent).toContain('ABC123')
    expect(multiplayerMocks.request.mock.calls.filter(([action]) => action === 'join_room')).toHaveLength(joinsAfterEntry)

    view.rerender(
      <AuthCtx.Provider value={auth}>
        <Multiplayer initialCode="DEF456" onBack={() => {}} onSignIn={() => {}} />
      </AuthCtx.Provider>,
    )
    await waitFor(() => expect(view.container.querySelector('.room-panel h2')).toBeNull())
    view.unmount()
  })

  it('returns a loaded deep-link room to the lobby when browser Back clears initialCode', async () => {
    const base = liveSnapshot()
    const lobby: MultiplayerSnapshot = {
      ...base,
      room: { ...base.room, status: 'lobby', current_round: 0, live_state: null },
    }
    const session = { roomCode: 'ABC123', playerId: 'p1', playerToken: 'token-1' }
    multiplayerMocks.sessions.set('ABC123', session)
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'join_room') return { ok: true, snapshot: lobby, session }
      if (action === 'heartbeat') return { ok: true }
      if (action === 'list_chat') return { ok: true, messages: [] }
      return { ok: true, rooms: [], activeRooms: [] }
    })
    const auth = authValue({ paid: true, displayName: '' })
    const loadedRoomHeading = L('Copa do Mundo · Clássica', 'World Cup · Classic', 'Copa del Mundo · Clásica')
    const view = render(
      <AuthCtx.Provider value={auth}>
        <Multiplayer initialCode="ABC123" onBack={() => {}} onSignIn={() => {}} />
      </AuthCtx.Provider>,
    )
    expect(await screen.findByRole('heading', { name: loadedRoomHeading })).toBeTruthy()

    view.rerender(
      <AuthCtx.Provider value={auth}>
        <Multiplayer initialCode={null} onBack={() => {}} onSignIn={() => {}} />
      </AuthCtx.Provider>,
    )

    await waitFor(() => expect(screen.queryByRole('heading', { name: loadedRoomHeading })).toBeNull())
    expect(screen.getByRole('heading', { level: 1, name: L('Multiplayer', 'Multiplayer', 'Multijugador') })).toBeTruthy()
    view.unmount()
  })

  it.each(['pt', 'en', 'es'] as const)('renders an idle seat as localized away instead of reconnecting in %s', async (lang) => {
    setLang(lang)
    const base = liveSnapshot()
    const snapshot: MultiplayerSnapshot = {
      ...base,
      players: base.players.map((player) => player.id === 'p2'
        ? {
            ...player,
            presence_idle: true,
            last_seen_at: '2026-07-02T09:00:00.000Z',
          }
        : player),
    }
    const session = { roomCode: 'ABC123', playerId: 'p1', playerToken: 'token-1' }
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'join_room') return { ok: true, snapshot, session }
      if (action === 'heartbeat') return { ok: true }
      if (action === 'list_chat') return { ok: true, messages: [] }
      return { ok: true, rooms: [], activeRooms: [] }
    })

    const view = renderMultiplayer(authValue({ paid: true, displayName: 'Host' }))
    setLang(lang)
    fireEvent.change(screen.getByLabelText(new RegExp(L('Código da sala', 'Room code', 'Código de sala'), 'i')), {
      target: { value: 'ABC123' },
    })
    fireEvent.click(screen.getByRole('button', { name: new RegExp(L('Entrar na sala', 'Join room', 'Entrar en sala'), 'i') }))

    const away = await screen.findByText(L('ausente', 'away', 'ausente'), { selector: '.player-seat small' })
    const seat = away.closest('.player-seat') as HTMLElement
    expect(seat.classList.contains('is-idle')).toBe(true)
    expect(seat.classList.contains('is-offline')).toBe(false)
    expect(within(seat).queryByText(L('reconectando...', 'reconnecting...', 'reconectando...'))).toBeNull()
    view.unmount()
  })

  describe('room presence', () => {
    const doCode = 'ABC1234'
    const legacyCode = 'ABC123'
    const now = Date.parse('2026-07-02T10:01:00.000Z')
    const fresh = new Date(now).toISOString()
    const stale = new Date(now - MULTIPLAYER_PRESENCE_OFFLINE_AFTER_MS - 1).toISOString()

    beforeEach(async () => {
      vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
      vi.setSystemTime(now)
      roomSocketMocks.request.mockReset().mockResolvedValue({ ok: false, error: 'unexpected-room-request' })
      roomSocketMocks.connect.mockReset().mockResolvedValue({ refresh() {}, flushChat() {}, recover() {}, dispose() {} })

      // Other screen tests stub the client. Run the real routing here and stub only the two backends.
      const client = await vi.importActual<typeof import('../src/multiplayerClient')>('../src/multiplayerClient')
      multiplayerMocks.request.mockImplementation(client.multiplayerRequest)
      multiplayerMocks.connect.mockImplementation(client.connectMultiplayerRoom)
    })

    afterEach(() => {
      vi.useRealTimers()
      vi.mocked(getSupabase).mockResolvedValue(null)
      localStorage.removeItem(REMOTE_FLAGS_OVERRIDE_KEY)
      resetRemoteFlagsForTests()
    })

    function setRoomFlag(enabled: boolean) {
      localStorage.setItem(REMOTE_FLAGS_OVERRIDE_KEY, JSON.stringify({ mp_room_do: enabled }))
      resetRemoteFlagsForTests()
    }

    function lobbySnapshot(code: string) {
      const base = liveSnapshot()
      return {
        ...base,
        room: {
          ...base.room, code, status: 'lobby', live_state: null, current_round: 0,
          started_at: null, settings: { lobbyReadyAt: fresh },
        },
        players: base.players.map((player) => ({ ...player, last_seen_at: fresh })),
      } satisfies MultiplayerSnapshot
    }

    function join(code: string) {
      const view = renderMultiplayer(authValue({ paid: true }))
      fireEvent.change(screen.getByLabelText(/Room code/i), { target: { value: code } })
      fireEvent.click(screen.getByRole('button', { name: /Join room/i }))
      return view
    }

    async function joinSocketRoom(snapshot: MultiplayerSnapshot) {
      setRoomFlag(true)
      const code = snapshot.room.code
      const session = { roomCode: code, playerId: 'p1', playerToken: MP_ROOM_SESSION_TOKEN }
      roomSocketMocks.request.mockImplementation(async (action) => action === 'join_room'
        ? { ok: true, snapshot, session }
        : { ok: false, error: 'unexpected-room-request' })
      const view = join(code)
      await untilOnRealClock(() => expect(roomSocketMocks.connect).toHaveBeenCalledWith(
        expect.objectContaining({ code, session: expect.objectContaining({ playerId: 'p1', playerToken: MP_ROOM_SESSION_TOKEN }) }),
        expect.anything(),
      ))
      const [, handlers] = roomSocketMocks.connect.mock.calls[0]!
      return {
        ...view,
        pushPlayers: (players: MultiplayerPlayer[]) => act(() => handlers.onSnapshot({ ...snapshot, players })),
      }
    }

    function seatStatus(name: string) {
      const seat = screen.getByText(name, { selector: '.player-seat .team-name-copy' }).closest('.player-seat')!
      return seat.querySelector('.seat-status')?.textContent
    }

    function startButton() {
      return screen.getByRole<HTMLButtonElement>('button', { name: 'Fill CPU and start' })
    }

    it('counts stale DO seats with a socket, falls back to last seen when disconnected, and does not count idle alone', async () => {
      const lobby = lobbySnapshot(doCode)
      const [host, rival, lia] = lobby.players
      const connected = { ...rival!, presence_connected: true, last_seen_at: stale }
      const away = { ...lia!, presence_connected: false, presence_idle: true, last_seen_at: stale }
      const room = await joinSocketRoom({ ...lobby, players: [host!, connected, away] })

      expect({ rival: seatStatus('Rival'), lia: seatStatus('Lia'), startDisabled: startButton().disabled }).toEqual({
        rival: 'confirmed', lia: 'away', startDisabled: false,
      })
      expect(room.container.querySelector('.ready-timer:not(.waiting)')?.textContent).toMatch(/^⏱/)

      const disconnected = { ...connected, presence_connected: false }
      room.pushPlayers([host!, disconnected, away])
      expect(seatStatus('Rival')).toBe('reconnecting...')
      expect(screen.getByText(/Waiting for players \(1\/2\)/)).toBeTruthy()
      expect(startButton().disabled).toBe(true)

      room.pushPlayers([host!, { ...disconnected, last_seen_at: fresh }, away])
      expect(seatStatus('Rival')).toBe('confirmed')
      expect(startButton().disabled).toBe(false)

      // Idle does not add a new way into the count, but does not override a real socket either.
      room.pushPlayers([host!, disconnected, { ...away, presence_connected: true }])
      expect(seatStatus('Lia')).toBe('away')
      expect(startButton().disabled).toBe(false)
    })

    it('debounces DO absence notices, suppresses idle notices and announces a socket return once', async () => {
      const base = liveSnapshot()
      const snapshot: MultiplayerSnapshot = {
        ...base,
        room: { ...base.room, code: doCode, live_state: { ...base.room.live_state!, readyPlayerIds: ['p1', 'p2'] } },
        players: base.players.map((player) => ({ ...player, presence_connected: true, last_seen_at: fresh })),
      }
      const [host, rival, lia] = snapshot.players
      const room = await joinSocketRoom(snapshot)
      fireEvent.click(screen.getByRole('button', { name: /^Chat/ }))
      const chat = screen.getByRole('region', { name: /Room chat/i })
      const notices = () => Array.from(chat.querySelectorAll('.chat-line.is-system > span'), (line) => line.textContent)
      const disconnectedCopy = 'Rival disconnected from the match'
      const returnedCopy = 'Rival is back in the match'
      const debounce = MULTIPLAYER_PRESENCE_ABSENCE_DEBOUNCE_MS
      const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
      const connected = { ...rival!, last_seen_at: stale }
      const away = { ...lia!, presence_connected: false, presence_idle: true, last_seen_at: stale }

      // Both timestamps are now stale, but a socket seat and an idle seat are not notice transitions.
      room.pushPlayers([host!, connected, away])
      await tick(debounce + 1_000)
      expect(notices()).toEqual([])
      expect(screen.getByText('2/3 ready', { selector: '.room-ready-meter strong' })).toBeTruthy()

      const disconnected = { ...connected, presence_connected: false }
      room.pushPlayers([host!, disconnected, away])
      await tick(debounce - 1_000)
      expect(notices()).toEqual([])
      await tick(1_000)
      expect(notices()).toEqual([disconnectedCopy])

      await tick(1_000)
      room.pushPlayers([host!, { ...disconnected }, away])
      expect(notices()).toEqual([disconnectedCopy])
      room.pushPlayers([host!, connected, away])
      expect(notices()).toEqual([disconnectedCopy, returnedCopy])

      await tick(1_000)
      room.pushPlayers([host!, { ...connected }, { ...away, presence_idle: false, last_seen_at: new Date().toISOString() }])
      expect(notices()).toEqual([disconnectedCopy, returnedCopy])
      expect(screen.getByText('2/3 ready', { selector: '.room-ready-meter strong' })).toBeTruthy()
    })

    it.each([false, true])('keeps legacy presence on timestamps (mp_room_do=%s), even with a stray socket field', async (flag) => {
      setRoomFlag(flag)
      const lobby = lobbySnapshot(legacyCode)
      const snapshot = {
        ...lobby,
        players: lobby.players.map((player) => player.id === 'p2'
          ? { ...player, last_seen_at: stale, presence_connected: true }
          : player.id === 'p3' ? { ...player, last_seen_at: stale, presence_idle: true } : player),
      }
      const session = { roomCode: legacyCode, playerId: 'p1', playerToken: 'test-legacy-seat' }
      const invoke = vi.fn(async (_name: string, { body }: { body: { action: string } }) => {
        const data = body.action === 'join_room' ? { ok: true, snapshot, session }
          : body.action === 'get_room' ? { ok: true, snapshot }
          : { ok: true, rooms: [], activeRooms: [], messages: [] }
        // Each response is a new wire object: the client must not clean the fixture for the next call.
        return { data: structuredClone(data), error: null }
      })
      vi.mocked(getSupabase).mockResolvedValue({
        functions: { invoke },
        auth: { getSession: async () => ({ data: { session: null } }) },
        rpc: async () => ({ data: [], error: null }),
      } as unknown as NonNullable<Awaited<ReturnType<typeof getSupabase>>>)

      join(legacyCode)
      await untilOnRealClock(() => expect(invoke).toHaveBeenCalledWith('multiplayer-room', {
        body: expect.objectContaining({ action: 'get_room', code: legacyCode }),
        signal: expect.any(AbortSignal),
      }))
      expect(invoke).toHaveBeenCalledWith('multiplayer-room', {
        body: expect.objectContaining({ action: 'join_room', code: legacyCode }),
        signal: expect.any(AbortSignal),
      })
      expect(roomSocketMocks.request).not.toHaveBeenCalled()
      expect(roomSocketMocks.connect).not.toHaveBeenCalled()
      expect({ rival: seatStatus('Rival'), lia: seatStatus('Lia'), startDisabled: startButton().disabled }).toEqual({
        rival: 'reconnecting...', lia: 'away', startDisabled: true,
      })
      expect(screen.getByText(/Waiting for players \(1\/2\)/)).toBeTruthy()
    })
  })

  it('renders the lobby tabs and keeps every lobby section reachable in every language', async () => {
    const copies = [
      [
        'pt', 'Multiplayer', 'Cada um faz o próprio sorteio', 'Nick livre ✓', 'trocar nick',
        'Suba de série', 'como funciona a temporada?', ['Salas', 'Minhas ligas · novo', 'Arena', 'Ranking', 'Meu perfil'],
      ],
      [
        'en', 'Multiplayer', 'Everyone drafts their own team', 'Nickname available ✓', 'change nickname',
        'Climb the divisions', 'how does the season work?', ['Rooms', 'My leagues · new', 'Arena', 'Ranking', 'My profile'],
      ],
      [
        'es', 'Multijugador', 'Cada uno hace su propio sorteo', 'Nick libre ✓', 'cambiar nick',
        'Sube de división', '¿cómo funciona la temporada?', ['Salas', 'Mis ligas · nuevo', 'Arena', 'Ranking', 'Mi perfil'],
      ],
    ] as const

    for (const [lang, heading, drawCopy, nickBadge, nickToggle, rankingHeading, explainerSummary, tabNames] of copies) {
      setLang(lang)
      const view = renderMultiplayer(authValue({ paid: true, displayName: 'Host' }))
      const head = view.container.querySelector('.mpl-lobby-head') as HTMLElement | null

      expect(head).toBeTruthy()
      expect(within(head!).getByRole('heading', { level: 1, name: heading })).toBeTruthy()
      expect(within(head!).getByText(new RegExp(drawCopy))).toBeTruthy()
      expect(screen.queryByText(/mesmo sorteio|same draw|mismo sorteo/i)).toBeNull()
      expect(screen.getAllByRole('tab').map((tab) => tab.getAttribute('aria-label'))).toEqual([...tabNames])
      expect(screen.getByRole('tab', { name: tabNames[0] }).getAttribute('aria-selected')).toBe('true')

      // The rooms tab: the create form, the code box, the public board, the leagues card and the
      // community note.
      const createCard = view.container.querySelector('.mpl-rooms .mpl-create') as HTMLElement
      expect(createCard).toBeTruthy()
      expect(view.container.querySelector('.mpl-rooms .mpl-join')).toBeTruthy()
      expect(view.container.querySelector('.mpl-rooms .mpl-board')).toBeTruthy()
      expect(view.container.querySelector('.mpl-rooms .mpl-promo')).toBeTruthy()
      expect(screen.getByRole('link', { name: 'https://discord.gg/DSvbKmnUPJ' }).getAttribute('href')).toBe('https://discord.gg/DSvbKmnUPJ')
      expect(screen.getByRole('link', { name: 'pedro@38zero.com.br' })).toBeTruthy()

      // The nickname editor opens from the head of the create card.
      expect(within(createCard).queryByRole('textbox')).toBeNull()
      fireEvent.click(within(createCard).getByRole('button', { name: nickToggle }))
      expect(await within(createCard).findByText(nickBadge)).toBeTruthy()
      expect(within(createCard).getByRole('textbox')).toBeTruthy()

      // The Arena tab: the Arena card and the season card. The rooms tab stays mounted, hidden.
      fireEvent.click(screen.getByRole('tab', { name: tabNames[2] }))
      expect(screen.getByRole('tab', { name: tabNames[2] }).getAttribute('aria-selected')).toBe('true')
      expect(view.container.querySelector('.mpl-arena .mpl-arena-cta')).toBeTruthy()
      expect(createCard.closest('[hidden]')).toBeTruthy()
      expect(view.container.querySelector('.mpl-arena')!.closest('[hidden]')).toBeNull()
      const rankingCard = view.container.querySelector('.mpl-season') as HTMLElement | null
      expect(rankingCard).toBeTruthy()
      expect(view.container.querySelectorAll('.mpl-season')).toHaveLength(1)
      expect(within(rankingCard!).getByRole('heading', { name: rankingHeading })).toBeTruthy()
      expect(within(rankingCard!).getByText(explainerSummary, { selector: 'summary' })).toBeTruthy()
      expect(rankingCard!.querySelectorAll('.mpl-series-ladder .mp-series-chip')).toHaveLength(4)
      view.unmount()
    }
  })

  it('opens the nickname editor at once for a player without a nickname', () => {
    const view = renderMultiplayer(authValue({ paid: false, displayName: null }))
    const createCard = view.container.querySelector('.mpl-create') as HTMLElement
    expect(within(createCard).getByText('you have no nickname yet')).toBeTruthy()
    expect(within(createCard).getByLabelText('Your nickname')).toBeTruthy()
    expect(within(createCard).getByText('At least 2 letters')).toBeTruthy()
  })

  it('sends Minhas ligas and Meu perfil to their routes and reports the other tab changes', () => {
    const onRanking = vi.fn()
    const onLeagues = vi.fn()
    const onMedals = vi.fn()
    const onLobbyTabChange = vi.fn()
    const view = renderMultiplayer(authValue({ paid: false, displayName: 'Host' }), { onRanking, onLeagues, onMedals, onLobbyTabChange })

    fireEvent.click(screen.getByRole('tab', { name: 'Ranking' }))
    expect(onRanking).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole('tab', { name: 'My leagues · new' }))
    expect(onLeagues).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('tab', { name: 'Rooms' }).getAttribute('aria-selected')).toBe('true')

    fireEvent.click(screen.getByRole('button', { name: /See my leagues/i }))
    expect(onLeagues).toHaveBeenCalledTimes(2)

    fireEvent.click(screen.getByRole('tab', { name: 'My profile' }))
    expect(onMedals).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('tab', { name: 'Rooms' }).getAttribute('aria-selected')).toBe('true')

    fireEvent.click(screen.getByRole('tab', { name: 'Arena' }))
    expect(onLobbyTabChange).toHaveBeenLastCalledWith('arena')
    // A click on the active tab does nothing.
    fireEvent.click(screen.getByRole('tab', { name: 'Arena' }))
    expect(onLobbyTabChange).toHaveBeenCalledTimes(1)
    // The Arena tab also opens the player page and the season ranking.
    fireEvent.click(screen.getByRole('button', { name: 'My medals' }))
    expect(onMedals).toHaveBeenCalledTimes(2)
    view.unmount()

    // App passes the last tab back, so a return from /ligas or /medals opens it again.
    const again = renderMultiplayer(authValue({ paid: false, displayName: 'Host' }), { lobbyTab: 'arena' })
    expect(screen.getByRole('tab', { name: 'Arena' }).getAttribute('aria-selected')).toBe('true')
    expect(again.container.querySelector('.mpl-arena')).toBeTruthy()
    // The rooms tab mounts only on its first visit.
    expect(again.container.querySelector('.mpl-create')).toBeNull()
  })

  it('shows the framed lobby inserts to a free player and none to a member', async () => {
    const opened: Array<string | undefined> = []
    const onOpen = (event: Event) => { opened.push((event as CustomEvent<{ surface?: string }>).detail?.surface) }
    window.addEventListener('38-0:open-benefits', onOpen)
    try {
      const free = renderMultiplayer(authValue({ paid: false, displayName: 'Host' }))
      const inserts = [...free.container.querySelectorAll<HTMLElement>('.ad-slot')]
      expect(inserts).toHaveLength(2)
      // The side column ends with the rectangle.
      const side = free.container.querySelector<HTMLElement>('.mpl-rooms > .mpl-insert')!
      expect(side.parentElement!.lastElementChild).toBe(side)
      expect(side.querySelector('ins')?.getAttribute('data-ad-slot')).toBe(AD_SLOTS.multiplayerRail)
      // The band follows the main content, after the tab panel.
      const band = free.container.querySelector<HTMLElement>('.mpl-insert-end')!
      expect(band.previousElementSibling?.classList.contains('mpl-frame')).toBe(true)
      expect(band.querySelector('ins')?.getAttribute('data-ad-slot')).toBe(AD_SLOTS.multiplayerLobby)
      expect(band.querySelector('ins')?.getAttribute('data-ad-format')).toBe('horizontal')
      for (const insert of inserts) {
        expect(insert.querySelector('.ad-tag')?.textContent).toBe('advertisement')
        expect(insert.querySelector('.ad-membership-line')).toBeNull()
        fireEvent.click(within(insert).getByRole('button', { name: 'Remove ads →' }))
      }
      expect(opened).toEqual(['ad_slot', 'ad_slot'])

      // A tab switch keeps the same units mounted, so it never requests a new one.
      fireEvent.click(screen.getByRole('tab', { name: 'Arena' }))
      fireEvent.click(screen.getByRole('tab', { name: 'Rooms' }))
      expect(free.container.querySelector('.mpl-rooms > .mpl-insert')).toBe(side)
      expect(free.container.querySelector('.mpl-insert-end')).toBe(band)
      free.unmount()

      const member = renderMultiplayer(authValue({ paid: true, displayName: 'Host' }))
      expect(member.container.querySelector('.ad-slot')).toBeNull()
      expect(screen.queryByText('advertisement')).toBeNull()
      expect(screen.queryByRole('button', { name: 'Remove ads →' })).toBeNull()
      member.unmount()
    } finally {
      window.removeEventListener('38-0:open-benefits', onOpen)
    }
  })

  it('keeps only the band after the content where the side column stacks', () => {
    const matchMedia = vi.spyOn(window, 'matchMedia').mockImplementation((query: string) => ({
      matches: query === '(max-width: 900px)',
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }))
    try {
      const view = renderMultiplayer(authValue({ paid: false, displayName: 'Host' }))
      expect(view.container.querySelectorAll('.ad-slot')).toHaveLength(1)
      expect(view.container.querySelector('.mpl-rooms > .mpl-insert')).toBeNull()
      expect(view.container.querySelector('.mpl-insert-end ins')?.getAttribute('data-ad-slot')).toBe(AD_SLOTS.multiplayerLobby)
    } finally {
      matchMedia.mockRestore()
    }
  })

  it('keeps one framed band on the sign-in and the "you left" screens, and none for a member', async () => {
    const gate = renderMultiplayer(authValue({ isRegistered: false, userId: null, email: null, displayName: null }))
    expect(screen.getByRole('heading', { name: 'Create an account to play online' })).toBeTruthy()
    expect(gate.container.querySelectorAll('.ad-slot')).toHaveLength(1)
    expect(gate.container.querySelector('.mpl-insert-end ins')?.getAttribute('data-ad-slot')).toBe(AD_SLOTS.multiplayerLobby)
    expect(within(gate.container.querySelector('.mpl-insert-end') as HTMLElement).getByRole('button', { name: 'Remove ads →' })).toBeTruthy()
    gate.unmount()

    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'join_room') return { ok: false, error: 'draft-abandoned' }
      if (action === 'list_public') return { ok: true, rooms: [], activeRooms: [] }
      return { ok: false, error: 'test-stop' }
    })
    for (const paid of [false, true]) {
      multiplayerMocks.sessions.set('ABC123', { roomCode: 'ABC123', playerId: 'p1', playerToken: 'token-1' })
      const left = renderMultiplayer(authValue({ paid }), { initialCode: 'ABC123' })
      expect(await screen.findByText("You didn't complete the draft and left the room.")).toBeTruthy()
      expect(left.container.querySelectorAll('.ad-slot')).toHaveLength(paid ? 0 : 1)
      left.unmount()
    }
  })

  it.each([
    [false, '3/3 attempts'],
    [true, '5/5 attempts'],
  ] as const)('gives paid=%s the correct Arena attempt limit and enters the official daily setup', async (paid, attemptCopy) => {
    // 12:30 BRT is inside the 12h–13h Arena window.
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-09-22T12:30:00.000-03:00'))
    try {
    const challenge = multiplayerDailyChallenge()
    const base = liveSnapshot()
    const dailyLobby: MultiplayerSnapshot = {
      ...base,
      room: {
        ...base.room,
        status: 'lobby',
        competition: challenge.competition,
        capacity: challenge.capacity,
        current_round: 0,
        live_state: null,
        settings: {
          ...(base.room.settings ?? {}),
          dailyChallenge: challenge,
          formationId: challenge.formationId,
        },
      },
    }
    const dailySession = { roomCode: 'ABC123', playerId: 'p1', playerToken: 'daily-token' }
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'list_public') return { ok: true, rooms: [], activeRooms: [] }
      if (action === 'enter_daily') return { ok: true, snapshot: dailyLobby, session: dailySession }
      if (action === 'list_chat') return { ok: true, messages: [] }
      return { ok: true }
    })

    const view = renderMultiplayer(authValue({ paid, displayName: 'Arena Player' }))
    fireEvent.click(screen.getByRole('tab', { name: 'Arena' }))

    expect(await screen.findByText(attemptCopy)).toBeTruthy()
    fireEvent.click(await screen.findByRole('button', { name: /Open the Arena/i }))

    await waitFor(() => expect(multiplayerMocks.request).toHaveBeenCalledWith('enter_daily', expect.objectContaining({
      formationId: challenge.formationId,
      displayName: 'Arena Player',
      playerToken: expect.stringMatching(/^daily-player-/),
      clientRequestId: expect.stringMatching(/^daily-room-/),
    })))
    expect(await screen.findByText(`⚡ Arena of the Day #${challenge.number}`, { exact: false })).toBeTruthy()
    // The Arena is a queue room: no host, no host controls, even for the seat stored as host.
    expect(dailyLobby.room.host_player_id).toBe('p1')
    expect(await screen.findByRole('heading', { name: 'Your seat is reserved' })).toBeTruthy()
    expect(view.container.querySelector('.room-owner')).toBeNull()
    expect(view.container.querySelector('.host-badge')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Fill CPU and start' })).toBeNull()
    view.unmount()
    } finally {
      vi.useRealTimers()
    }
  })

  // "Jogar agora": one queue for everyone. The lobby shows it first and the server picks the room.
  function quickLobbySnapshot(): MultiplayerSnapshot {
    const base = liveSnapshot()
    return {
      ...base,
      room: {
        ...base.room,
        visibility: 'public',
        status: 'lobby',
        competition: 'brasileirao',
        capacity: 20,
        current_round: 0,
        live_state: null,
        settings: { quickPlay: { key: 'quick:2026-11-19T12:00:00.000Z', version: 1, competition: 'brasileirao' }, roundSpeed: 'fast' } as MultiplayerSnapshot['room']['settings'],
      },
    }
  }
  const quickSession = { roomCode: 'ABC123', playerId: 'p1', playerToken: 'quick-token' }
  const quickSummary = (humans: number): MultiplayerRoomSummary => ({
    room: {
      id: 'quick-room', code: 'QUICK1', competition: 'brasileirao', capacity: 20, status: 'lobby', visibility: 'public', updated_at: new Date().toISOString(),
      settings: { lobbyReadyAt: null, quickPlay: { key: 'quick:2026-11-19T12:00:00.000Z', version: 1, competition: 'brasileirao' } } as MultiplayerRoomSummary['room']['settings'],
    },
    humanCount: humans, onlineHumans: humans, memberRoom: false, hostName: 'Host', hostIsMember: false, hostIsAdmin: false,
  } as unknown as MultiplayerRoomSummary)

  it('puts "Jogar agora" first in the lobby and enters the single queue, picking no competition', async () => {
    setLang('pt')
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'list_public') {
        return { ok: true, rooms: [quickSummary(3)], activeRooms: [], quickPlay: { competition: 'brasileirao', capacity: 20, code: 'QUICK1', humans: 3, lobbyReadyAt: null, playing: 1, nextCompetition: 'worldcup', slotEndsAt: '2026-11-19T12:20:00.000Z', patronSeats: 2 } }
      }
      if (action === 'enter_quick') return { ok: true, snapshot: quickLobbySnapshot(), session: quickSession }
      if (action === 'list_chat') return { ok: true, messages: [] }
      return { ok: true }
    })
    const view = renderMultiplayer(authValue({ displayName: 'Craque' }))
    // The block comes with the listing that carries the queue.
    const hero = await waitFor(() => {
      const block = view.container.querySelector<HTMLElement>('.mpl-quick')
      expect(block).toBeTruthy()
      return block!
    })
    // First block under the title, before the tab content.
    expect(view.container.querySelector('.mpl-lobby-head')?.nextElementSibling).toBe(hero)
    expect(within(hero).getByRole('heading', { level: 2, name: 'Jogar agora' })).toBeTruthy()
    await waitFor(() => expect(hero.querySelector('.mpl-quick-status')?.textContent).toContain('Sala formando: Brasileirão · Clássico · 3 na fila'))
    // Only a Patrono reads the held seats.
    expect(hero.querySelector('.mpl-quick-patron')).toBeNull()
    // The forming lobby is the queue's in the public list too, and its button enters the queue.
    const board = view.container.querySelector<HTMLElement>('.mpl-board')!
    expect(within(board).getByText('⚡ Jogar agora')).toBeTruthy()

    fireEvent.click(within(hero).getByRole('button', { name: 'Jogar agora →' }))
    await waitFor(() => expect(multiplayerMocks.request).toHaveBeenCalledWith('enter_quick', {
      formationId: expect.any(String),
      displayName: 'Craque',
      playerToken: expect.stringMatching(/^quick-player-/),
      clientRequestId: expect.stringMatching(/^quick-room-/),
    }))
    const [, payload] = multiplayerMocks.request.mock.calls.find(([action]) => action === 'enter_quick')!
    expect(payload).not.toHaveProperty('competition')
    // A queue room: no host, no host controls.
    expect(await screen.findByText('⚡ Jogar agora · fila única', { exact: false })).toBeTruthy()
    expect(await screen.findByRole('heading', { name: 'Sua vaga está garantida' })).toBeTruthy()
    expect(view.container.querySelector('.room-owner')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Preencher CPU e iniciar' })).toBeNull()
    view.unmount()
    setLang('en')
  })

  it('enters the queue from a public-list quick lobby through the queue, not by its code', async () => {
    setLang('pt')
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'list_public') return { ok: true, rooms: [quickSummary(2)], activeRooms: [] }
      if (action === 'enter_quick') return { ok: true, snapshot: quickLobbySnapshot(), session: quickSession }
      if (action === 'list_chat') return { ok: true, messages: [] }
      return { ok: true }
    })
    const view = renderMultiplayer(authValue())
    const board = await waitFor(() => {
      const element = view.container.querySelector<HTMLElement>('.mpl-board .mpl-room')
      if (!element) throw new Error('no room yet')
      return element
    })
    fireEvent.click(within(board).getByRole('button', { name: 'Entrar' }))
    await waitFor(() => expect(multiplayerMocks.request).toHaveBeenCalledWith('enter_quick', expect.anything()))
    expect(multiplayerMocks.request).not.toHaveBeenCalledWith('join_room', expect.anything())
    view.unmount()
    setLang('en')
  })

  it('shows the next room of the rotation before a lobby forms, and the held seats to a Patrono', async () => {
    setLang('pt')
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'list_public') return { ok: true, rooms: [], activeRooms: [], quickPlay: { competition: 'english', capacity: 20, code: null, humans: 0, lobbyReadyAt: null, playing: 0, nextCompetition: 'brasileirao_knockout', slotEndsAt: '2026-11-19T12:20:00.000Z', patronSeats: 2 } }
      return { ok: true }
    })
    const view = renderMultiplayer(authValue({ paid: true, patron: true }))
    const hero = await waitFor(() => {
      const block = view.container.querySelector<HTMLElement>('.mpl-quick')
      expect(block).toBeTruthy()
      return block!
    })
    expect(hero.querySelector('.mpl-quick-status')?.textContent).toBe('Próxima sala: Premier League')
    expect(hero.querySelector('.mpl-quick-patron')?.textContent).toBe('★ Patrono: as últimas 2 vagas de cada sala da fila são suas.')
    view.unmount()
    setLang('en')
  })

  // The rotation plays every launched competition (version 2 of the queue). The mark of a room does
  // not say which: the room does (supabase/functions/_shared/multiplayerQuickPlay.ts).
  const quickRoomOf = (competition: MultiplayerRoomSummary['room']['competition'], capacity: number, humans: number): MultiplayerRoomSummary => {
    const base = quickSummary(humans)
    return {
      ...base,
      room: {
        ...base.room, competition, capacity,
        settings: { lobbyReadyAt: null, quickPlay: { key: 'quick:2026-12-05T15:20:00.000Z', version: 2, competition: 'brasileirao' } } as MultiplayerRoomSummary['room']['settings'],
      },
    }
  }
  const quickStatusOf = (competition: string, capacity: number, humans: number) => ({
    competition, capacity, code: humans > 0 ? 'QUICK1' : null, humans, lobbyReadyAt: null, playing: 0, nextCompetition: 'worldcup', slotEndsAt: '2026-12-05T15:40:00.000Z', patronSeats: 2,
  })

  it('names a competition only a member or a Patrono creates, and enters its lobby through the queue', async () => {
    setLang('pt')
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'list_public') return { ok: true, rooms: [quickRoomOf('champions', 36, 4)], activeRooms: [], quickPlay: quickStatusOf('champions', 36, 4) }
      if (action === 'enter_quick') return { ok: true, snapshot: quickLobbySnapshot(), session: quickSession }
      if (action === 'list_chat') return { ok: true, messages: [] }
      return { ok: true }
    })
    // A free account: the queue has no member or Patrono competition of its own.
    const view = renderMultiplayer(authValue())
    const hero = await waitFor(() => {
      const block = view.container.querySelector<HTMLElement>('.mpl-quick')
      expect(block).toBeTruthy()
      return block!
    })
    await waitFor(() => expect(hero.querySelector('.mpl-quick-status')?.textContent).toContain('Sala formando: Champions League · 4 na fila'))
    // The row of the room is a queue room (no host, entered through the queue), of its competition.
    const row = view.container.querySelector<HTMLElement>('.mpl-board .mpl-room')!
    expect(within(row).getByText('⚡ Jogar agora')).toBeTruthy()
    expect(row.textContent).toContain('Champions League')
    expect(row.textContent).not.toContain('Brasileirão')
    fireEvent.click(within(row).getByRole('button', { name: 'Entrar' }))
    await waitFor(() => expect(multiplayerMocks.request).toHaveBeenCalledWith('enter_quick', expect.anything()))
    expect(multiplayerMocks.request).not.toHaveBeenCalledWith('join_room', expect.anything())
    const [, payload] = multiplayerMocks.request.mock.calls.find(([action]) => action === 'enter_quick')!
    expect(payload).not.toHaveProperty('competition')
    view.unmount()
    setLang('en')
  })

  it.each([
    ['bundesliga', 18, 'Bundesliga'],
    ['sudamericana', 32, 'Copa Sul-Americana'],
    ['libertadores', 32, 'Copa Libertadores'],
    ['mls', 30, 'MLS'],
  ])('shows the next room of the rotation when it is the %s', async (competition, capacity, label) => {
    setLang('pt')
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'list_public') return { ok: true, rooms: [], activeRooms: [], quickPlay: quickStatusOf(competition, capacity, 0) }
      return { ok: true }
    })
    const view = renderMultiplayer(authValue())
    await waitFor(() => expect(view.container.querySelector('.mpl-quick-status')?.textContent).toBe(`Próxima sala: ${label}`))
    view.unmount()
    setLang('en')
  })

  it('never names, in a store app, a competition its binary does not declare', async () => {
    setLang('pt')
    // A store app whose binary version is unknown or older than 1.0.3 does not show the leagues
    // of engine v8 (src/competitionLaunch.ts); the server asks it to update when it enters.
    const nativeApp = vi.spyOn(nativeRuntime, 'isNativeApp').mockReturnValue(true)
    const platform = vi.spyOn(nativeRuntime, 'nativePlatform').mockReturnValue('ios')
    let listing: Record<string, unknown> = { ok: true, rooms: [], activeRooms: [], quickPlay: quickStatusOf('bundesliga', 18, 0) }
    multiplayerMocks.request.mockImplementation(async (action: string) => (action === 'list_public' ? listing : { ok: true }))
    try {
      const view = renderMultiplayer(authValue())
      const status = () => (view.container.querySelector('.mpl-quick-status') ?? view.container.querySelector('.multi-quick'))?.textContent ?? ''
      await waitFor(() => expect(status()).toContain('Próxima sala: atualize o app para jogar'))
      expect(view.container.textContent).not.toContain('Bundesliga')
      // A competition every binary has is named as on the website.
      listing = { ok: true, rooms: [], activeRooms: [], quickPlay: quickStatusOf('champions', 36, 0) }
      fireEvent.click(await screen.findByRole('button', { name: 'Atualizar a lista' }))
      await waitFor(() => expect(status()).toContain('Próxima sala: Champions League'))
      view.unmount()
    } finally {
      nativeApp.mockRestore()
      platform.mockRestore()
      setLang('en')
    }
  })

  it('shows no queue while the listing carries none, and takes the block away when a listing loses it', async () => {
    setLang('pt')
    const queue = { competition: 'english', capacity: 20, code: null, humans: 0, lobbyReadyAt: null, playing: 0, nextCompetition: 'brasileirao_knockout', slotEndsAt: '2026-11-19T12:20:00.000Z', patronSeats: 2 }
    // A server without the queue, or before the queue opens: the listing has no `quickPlay`.
    let listing: Record<string, unknown> = { ok: true, rooms: [quickSummary(2)], activeRooms: [] }
    let listings = 0
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'list_public') {
        listings++
        return listing
      }
      return { ok: true }
    })
    const view = renderMultiplayer(authValue({ paid: true, patron: true }))
    await waitFor(() => expect(within(view.container.querySelector<HTMLElement>('.mpl-board')!).getByText('⚡ Jogar agora')).toBeTruthy())
    expect(view.container.querySelector('.mpl-quick')).toBeNull()
    expect(screen.queryByRole('heading', { name: 'Jogar agora' })).toBeNull()
    expect(view.container.textContent).not.toContain('fila única')
    expect(view.container.textContent).not.toContain('Próxima sala')

    // The listing starts to carry it (the queue opened): the block appears with that listing.
    listing = { ok: true, rooms: [], activeRooms: [], quickPlay: queue }
    fireEvent.click(screen.getByRole('button', { name: 'Atualizar a lista' }))
    await waitFor(() => expect(view.container.querySelector('.mpl-quick-status')?.textContent).toBe('Próxima sala: Premier League'))

    // And a later listing without it (a rollback) takes the block away.
    listing = { ok: true, rooms: [], activeRooms: [] }
    const before = listings
    fireEvent.click(screen.getByRole('button', { name: 'Atualizar a lista' }))
    await waitFor(() => expect(listings).toBeGreaterThan(before))
    await waitFor(() => expect(view.container.querySelector('.mpl-quick')).toBeNull())
    view.unmount()
    setLang('en')
  })

  it('enters the queue once when the Home asks, and hands the request back', async () => {
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'list_public') return { ok: true, rooms: [], activeRooms: [] }
      if (action === 'enter_quick') return { ok: true, snapshot: quickLobbySnapshot(), session: quickSession }
      if (action === 'list_chat') return { ok: true, messages: [] }
      return { ok: true }
    })
    const handled = vi.fn()
    const auth = authValue()
    const view = renderMultiplayer(auth, { quickPlayRequest: 1, onQuickPlayRequestHandled: handled })
    await waitFor(() => expect(multiplayerMocks.request.mock.calls.filter(([action]) => action === 'enter_quick')).toHaveLength(1))
    expect(handled).toHaveBeenCalledTimes(1)
    view.rerender(
      <AuthCtx.Provider value={auth}>
        <Multiplayer initialCode={null} onBack={() => {}} onSignIn={() => {}} quickPlayRequest={1} onQuickPlayRequestHandled={handled} />
      </AuthCtx.Provider>,
    )
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)) })
    expect(multiplayerMocks.request.mock.calls.filter(([action]) => action === 'enter_quick')).toHaveLength(1)
    expect(handled).toHaveBeenCalledTimes(1)
    view.unmount()

    // Signed out: the request waits for the account and enters nothing.
    multiplayerMocks.request.mockClear()
    const waiting = vi.fn()
    const signedOut = renderMultiplayer(authValue({ isRegistered: false, userId: null }), { quickPlayRequest: 2, onQuickPlayRequestHandled: waiting })
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)) })
    expect(multiplayerMocks.request).not.toHaveBeenCalledWith('enter_quick', expect.anything())
    expect(waiting).not.toHaveBeenCalled()
    signedOut.unmount()
  })

  it('closes the Arena outside the Brasília windows and shows the next window countdown', async () => {
    // 15:37 BRT is between the 12h–13h and 17h–18h windows.
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-09-22T15:37:00.000-03:00'))
    try {
      multiplayerMocks.request.mockImplementation(async (action: string) => {
        if (action === 'list_public') return { ok: true, rooms: [], activeRooms: [] }
        return { ok: true }
      })
      const view = renderMultiplayer(authValue({ paid: true, displayName: 'Arena Player' }))
      fireEvent.click(screen.getByRole('tab', { name: 'Arena' }))
      const card = view.container.querySelector('.mpl-arena') as HTMLElement
      expect(within(card).getByText('Windows: 9:00–10:00 · 12:00–13:00 · 17:00–18:00 · 20:00–21:00 (Brasília time)', { exact: false })).toBeTruthy()
      expect(within(card).getByText('Opens at 17:00 · in 1h23')).toBeTruthy()
      const button = await within(card).findByRole('button', { name: /Arena closed/i })
      expect((button as HTMLButtonElement).disabled).toBe(true)
      expect(multiplayerMocks.request).not.toHaveBeenCalledWith('enter_daily', expect.anything())
      view.unmount()

      vi.setSystemTime(new Date('2026-09-22T17:05:00.000-03:00'))
      const openView = renderMultiplayer(authValue({ paid: true, displayName: 'Arena Player' }))
      fireEvent.click(screen.getByRole('tab', { name: 'Arena' }))
      const openCard = openView.container.querySelector('.mpl-arena') as HTMLElement
      expect(within(openCard).getByText('Closes at 18:00')).toBeTruthy()
      openView.unmount()
    } finally {
      vi.useRealTimers()
    }
  })

  it('maps the arena-closed server error to the schedule message when the clocks disagree', async () => {
    // The device clock says 12:30 BRT (open), but the server already closed the window.
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-09-22T12:30:00.000-03:00'))
    try {
      multiplayerMocks.request.mockImplementation(async (action: string) => {
        if (action === 'list_public') return { ok: true, rooms: [], activeRooms: [] }
        if (action === 'enter_daily') return { ok: false, error: 'arena-closed' }
        return { ok: true }
      })
      const view = renderMultiplayer(authValue({ paid: true, displayName: 'Arena Player' }))
      fireEvent.click(screen.getByRole('tab', { name: 'Arena' }))
      fireEvent.click(await screen.findByRole('button', { name: /Open the Arena/i }))
      expect(await screen.findByText(
        'The Arena is closed now. It opens at 17:00. Windows: 9:00–10:00 · 12:00–13:00 · 17:00–18:00 · 20:00–21:00 (Brasília time).',
      )).toBeTruthy()
      view.unmount()
    } finally {
      vi.useRealTimers()
    }
  })

  it('persists multiplayer choices per user and restores the formation for both create and join', async () => {
    const storageKey = scopedStorageKey('38-0:multiplayer-preferences', 'user-1')
    const auth = authValue({ paid: true, displayName: 'Member Host' })
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'list_public') return { ok: true, rooms: [], activeRooms: [] }
      if (action === 'create_room' || action === 'join_room') return { ok: false, error: 'test-stop' }
      return { ok: true }
    })

    let view = renderMultiplayer(auth)
    let createCard = view.container.querySelector('.mpl-create') as HTMLElement
    fireEvent.click(within(createCard).getByRole('button', { name: /More options/i }))
    fireEvent.click(within(createCard).getByRole('button', { name: '4-4-2' }))
    fireEvent.click(within(createCard).getByRole('button', { name: 'Offensive' }))
    fireEvent.click(within(createCard).getByRole('switch', { name: /^⭐ Stars/ }))
    fireEvent.click(within(createCard).getByRole('button', { name: 'Encyclopedia' }))
    expect(within(createCard).getByRole('button', { name: /⚡ Fast/i }).classList.contains('active')).toBe(true)
    fireEvent.click(within(createCard).getByRole('button', { name: 'Premier League' }))

    await waitFor(() => expect(JSON.parse(localStorage.getItem(storageKey) ?? '{}')).toEqual({
      formationId: '4-4-2',
      roomStyle: 'offensive',
      roomStars: true,
      roomEncyclopedia: true,
      roomSpeed: 'fast',
      competition: 'english',
    }))
    view.unmount()

    multiplayerMocks.request.mockClear()
    view = renderMultiplayer(auth)
    createCard = view.container.querySelector('.mpl-create') as HTMLElement
    fireEvent.click(within(createCard).getByRole('button', { name: /More options/i }))
    expect(within(createCard).getByRole('button', { name: '4-4-2' }).classList.contains('active')).toBe(true)
    expect(within(createCard).getByRole('button', { name: 'Offensive' }).classList.contains('active')).toBe(true)
    expect(within(createCard).getByRole('switch', { name: /^⭐ Stars/ }).getAttribute('aria-checked')).toBe('true')
    expect(within(createCard).getByRole('button', { name: 'Encyclopedia' }).classList.contains('active')).toBe(true)
    expect(within(createCard).getByRole('button', { name: /⚡ Fast/i }).classList.contains('active')).toBe(true)
    expect(within(createCard).getByRole('button', { name: 'Premier League' }).classList.contains('active')).toBe(true)

    fireEvent.click(within(createCard).getByRole('button', { name: /Create live room/i }))
    await waitFor(() => expect(multiplayerMocks.request.mock.calls.some(([action, payload]) =>
      action === 'create_room' &&
      payload.formationId === '4-4-2' &&
      payload.playStyle === 'offensive' &&
      payload.stars === true &&
      payload.encyclopedia === true &&
      payload.speed === 'fast' &&
      payload.competition === 'english' &&
      payload.capacity === 20,
    )).toBe(true))

    const joinCard = view.container.querySelector('.mpl-join') as HTMLElement
    fireEvent.change(within(joinCard).getByLabelText(/Room code/i), { target: { value: 'ABC123' } })
    await waitFor(() => expect((within(joinCard).getByRole('button', { name: /Join room/i }) as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(within(joinCard).getByRole('button', { name: /Join room/i }))
    await waitFor(() => expect(multiplayerMocks.request.mock.calls.some(([action, payload]) =>
      action === 'join_room' && payload.formationId === '4-4-2',
    )).toBe(true))
    view.unmount()
  })

  it('sanitizes unknown saved formation, style, star mode, and competition values to defaults', async () => {
    const storageKey = scopedStorageKey('38-0:multiplayer-preferences', 'user-1')
    localStorage.setItem(storageKey, JSON.stringify({
      formationId: '9-9-9',
      roomStyle: 'reckless',
      roomStars: 'yes',
      roomEncyclopedia: 'yes',
      roomSpeed: 'warp',
      competition: 'unknown-cup',
    }))

    const view = renderMultiplayer(authValue({ paid: true, displayName: 'Host' }))
    const createCard = view.container.querySelector('.mpl-create') as HTMLElement
    expect(within(createCard).getByRole('switch', { name: /^⭐ Stars/ }).getAttribute('aria-checked')).toBe('false')
    fireEvent.click(within(createCard).getByRole('button', { name: /More options/i }))
    expect(within(createCard).getByRole('button', { name: '4-3-3' }).classList.contains('active')).toBe(true)
    expect(within(createCard).getByRole('button', { name: 'Balanced' }).classList.contains('active')).toBe(true)
    expect(within(createCard).getByRole('button', { name: 'World Cup' }).classList.contains('active')).toBe(true)
    await waitFor(() => expect(JSON.parse(localStorage.getItem(storageKey) ?? '{}')).toEqual({
      formationId: '4-3-3',
      roomStyle: 'balanced',
      roomStars: false,
      roomEncyclopedia: false,
      roomSpeed: 'fast',
      competition: 'worldcup',
    }))
    view.unmount()
  })

  it('renders the collapsed lobby competition explainer in every language', () => {
    for (const lang of ['pt', 'en', 'es'] as const) {
      setLang(lang)
      const view = renderMultiplayer(authValue({ paid: true, displayName: 'Host' }))
      const hero = view.container.querySelector('.mpl-create') as HTMLElement
      const summaryCopy = L('como funciona a competição?', 'how does the competition work?', '¿cómo funciona la competición?')
      const bodyCopy = L(
        'Cada um sorteia e escala o próprio time, e os XIs se enfrentam em partidas simuladas de verdade — mesmo seed pra sala inteira, ninguém tem vantagem. Brasileirão/Premier League: pontos corridos, melhor campanha leva. Copa/Champions/Libertadores: grupos (ou fase de liga) e depois mata-mata com prorrogação e pênaltis — campeão é quem sobrevive. Vaga vazia vira CPU e joga igual.',
        'Everyone drafts and fields their own team, and the XIs face each other in real simulated matches — the same seed for the entire room, so no one has an advantage. Brasileirão/Premier League: league format, best campaign wins. World Cup/Champions/Libertadores: groups (or league phase), then knockouts with extra time and penalties — the champion is whoever survives. An empty seat becomes a CPU and plays the same way.',
        'Cada uno sortea y arma su propio equipo, y los XI se enfrentan en partidos simulados de verdad — la misma seed para toda la sala, nadie tiene ventaja. Brasileirão/Premier League: liga de todos contra todos, gana la mejor campaña. Copa/Champions/Libertadores: grupos (o fase de liga) y después eliminatorias con prórroga y penales — campeón es quien sobrevive. Un cupo vacío se vuelve CPU y juega igual.',
      )
      const summary = within(hero).getByText(summaryCopy, { selector: 'summary' })
      const details = summary.closest('details') as HTMLDetailsElement

      expect(details.open).toBe(false)
      fireEvent.click(summary)
      expect(details.open).toBe(true)
      expect(within(details).getByText(bodyCopy)).toBeTruthy()
      view.unmount()
    }
  })

  it.each([
    { lang: 'pt' as const, action: 'create_room', code: 'create-limit-active', copy: 'Você já tem uma sala ativa. Termina ou sai dela pra criar outra.' },
    { lang: 'en' as const, action: 'create_room', code: 'create-limit-active', copy: 'You already have an active room. Finish it or leave it to create another.' },
    { lang: 'es' as const, action: 'create_room', code: 'create-limit-active', copy: 'Ya tienes una sala activa. Termínala o sal de ella para crear otra.' },
    { lang: 'pt' as const, action: 'join_room', code: 'join-limit-active', copy: 'Você já tem times ativos em outras salas. Abandone uma delas nos cartões de "salas salvas" aqui embaixo pra liberar a vaga.' },
    { lang: 'en' as const, action: 'join_room', code: 'join-limit-active', copy: 'You already have active teams in other rooms. Abandon one on the "saved rooms" cards below to free a slot.' },
    { lang: 'es' as const, action: 'join_room', code: 'join-limit-active', copy: 'Ya tienes equipos activos en otras salas. Abandona una en las tarjetas de "salas guardadas" abajo para liberar la plaza.' },
  ])('shows the localized $code error in $lang', async ({ lang, action, code, copy }) => {
    setLang(lang)
    multiplayerMocks.request.mockImplementation(async (requestedAction: string) => {
      if (requestedAction === 'list_public') return { ok: true, rooms: [], activeRooms: [] }
      if (requestedAction === action) return { ok: false, error: code }
      return { ok: true }
    })

    const { container } = renderMultiplayer(authValue({ paid: true, displayName: 'Host' }))
    if (action === 'create_room') {
      fireEvent.click(container.querySelector('.mpl-create-cta') as HTMLButtonElement)
    } else {
      fireEvent.change(container.querySelector('.mpl-join input') as HTMLInputElement, { target: { value: 'ABC123' } })
      fireEvent.click(container.querySelector('.mpl-join button[type="submit"]') as HTMLButtonElement)
    }

    expect(await screen.findByText(copy)).toBeTruthy()
  })

  it('scrolls saved rooms into view when the active-seat cap blocks a join', async () => {
    multiplayerMocks.sessions.set('SAVED1', { roomCode: 'SAVED1', playerId: 'p-saved', playerToken: 'token-saved' })
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'list_public') return { ok: true, rooms: [], activeRooms: [] }
      if (action === 'list_my_rooms') return { ok: true, myRooms: [{
        code: 'SAVED1',
        competition: 'worldcup',
        capacity: 4,
        status: 'live',
        role: 'guest',
        playerId: 'p-saved',
        updatedAt: '2026-08-05T12:00:00.000Z',
      }] }
      if (action === 'join_room') return { ok: false, error: 'join-limit-active' }
      return { ok: true }
    })
    const scrollIntoView = vi.mocked(window.HTMLElement.prototype.scrollIntoView)
    const { container } = renderMultiplayer(authValue({ paid: true, displayName: 'Host' }))
    await waitFor(() => expect(container.querySelector('.mpl-saved')).toBeTruthy())

    fireEvent.change(container.querySelector('.mpl-join input') as HTMLInputElement, { target: { value: 'ABC123' } })
    fireEvent.click(container.querySelector('.mpl-join button[type="submit"]') as HTMLButtonElement)

    expect(await screen.findByText(/active teams in other rooms/i)).toBeTruthy()
    expect(scrollIntoView).toHaveBeenCalledWith({ behavior: 'smooth', block: 'center' })
  })

  it('abandons an account seat without a local session using authenticated recovery', async () => {
    const ownRoom: MultiplayerOwnRoom = {
      code: 'REMOTE1',
      competition: 'worldcup',
      capacity: 4,
      status: 'live',
      role: 'guest',
      playerId: 'p-remote',
      updatedAt: '2026-08-05T12:00:00.000Z',
    }
    let active = true
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'list_public') return { ok: true, rooms: [], activeRooms: [] }
      if (action === 'list_my_rooms') return { ok: true, myRooms: active ? [ownRoom] : [] }
      if (action === 'leave_room') {
        active = false
        return { ok: true }
      }
      return { ok: false, error: 'test-stop' }
    })

    const { container } = renderMultiplayer(authValue({ paid: true, displayName: 'Host' }))
    const panel = await waitFor(() => {
      const node = container.querySelector<HTMLElement>('.mpl-saved')
      expect(node).toBeTruthy()
      return node!
    })
    expect(within(panel).getByText('REMOTE1')).toBeTruthy()
    expect(within(panel).getByText(/World Cup · Classic · 4 · live round/i)).toBeTruthy()

    fireEvent.click(within(panel).getByRole('button', { name: 'Abandon' }))

    await waitFor(() => expect(multiplayerMocks.request).toHaveBeenCalledWith('leave_room', {
      code: 'REMOTE1',
      abandon: true,
    }))
    const abandonPayload = multiplayerMocks.request.mock.calls
      .find(([action]) => action === 'leave_room')?.[1] as Record<string, unknown>
    expect(abandonPayload).not.toHaveProperty('playerId')
    expect(abandonPayload).not.toHaveProperty('playerToken')
    await waitFor(() => expect(container.querySelector('.mpl-saved')).toBeNull())
  })

  it('refreshes account seats and surfaces the panel after a create limit failure', async () => {
    const ownRoom: MultiplayerOwnRoom = {
      code: 'HOSTED1',
      competition: 'champions',
      capacity: 8,
      status: 'drafting',
      role: 'host',
      playerId: 'p-host',
      updatedAt: '2026-08-05T12:00:00.000Z',
    }
    let listCalls = 0
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'list_public') return { ok: true, rooms: [], activeRooms: [] }
      if (action === 'list_my_rooms') {
        listCalls += 1
        return { ok: true, myRooms: listCalls > 1 ? [ownRoom] : [] }
      }
      if (action === 'create_room') return { ok: false, error: 'create-limit-active' }
      return { ok: false, error: 'test-stop' }
    })
    const scrollIntoView = vi.mocked(window.HTMLElement.prototype.scrollIntoView)
    const { container } = renderMultiplayer(authValue({ paid: true, displayName: 'Host' }))
    await waitFor(() => expect(listCalls).toBe(1))

    fireEvent.click(container.querySelector('.mpl-create-cta') as HTMLButtonElement)

    const notice = await screen.findByRole('alert')
    expect(notice.textContent).toMatch(/already have an active room/i)
    expect(notice.classList.contains('multiplayer-msg')).toBe(true)
    fireEvent.click(within(notice).getByRole('button', { name: 'Dismiss notice' }))
    expect(screen.queryByRole('alert')).toBeNull()
    const panel = await waitFor(() => {
      const node = container.querySelector<HTMLElement>('.mpl-saved')
      expect(node).toBeTruthy()
      return node!
    })
    expect(within(panel).getByText('HOSTED1')).toBeTruthy()
    expect(listCalls).toBe(2)
    expect(scrollIntoView).toHaveBeenCalledWith({ behavior: 'smooth', block: 'center' })
  })

  it('keeps the lobby usable when the deployed function does not know list_my_rooms', async () => {
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'list_public') return { ok: true, rooms: [], activeRooms: [] }
      if (action === 'list_my_rooms') return { ok: false, error: 'unknown-action' }
      return { ok: false, error: 'test-stop' }
    })

    const { container } = renderMultiplayer(authValue({ paid: true, displayName: 'Host' }))

    expect(await screen.findByRole('heading', { level: 1, name: 'Multiplayer' })).toBeTruthy()
    await waitFor(() => expect(multiplayerMocks.request).toHaveBeenCalledWith('list_my_rooms'))
    expect(container.querySelector('.multiplayer-msg')).toBeNull()
    expect(container.querySelector('.mpl-create')).toBeTruthy()
    expect(container.querySelector('.mpl-join')).toBeTruthy()
  })

  it('falls back to a local session when list_my_rooms is unavailable and abandons with its credentials', async () => {
    multiplayerMocks.sessions.set('LOCAL1', {
      roomCode: 'LOCAL1',
      playerId: 'p-local',
      playerToken: 'token-local',
    })
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'list_public') return { ok: true, rooms: [], activeRooms: [] }
      if (action === 'list_my_rooms') return { ok: false, error: 'unknown-action' }
      if (action === 'leave_room') return { ok: true }
      return { ok: false, error: 'test-stop' }
    })

    const { container } = renderMultiplayer(authValue({ paid: true, displayName: 'Host' }))
    const panel = await waitFor(() => {
      const node = container.querySelector<HTMLElement>('.mpl-saved')
      expect(node).toBeTruthy()
      return node!
    })
    expect(within(panel).getByText('LOCAL1')).toBeTruthy()
    expect(within(panel).getByText(/saved seat in this browser/i)).toBeTruthy()
    expect(panel.querySelector('.mpl-saved-room span')).toBeNull()

    fireEvent.click(within(panel).getByRole('button', { name: 'Abandon' }))

    await waitFor(() => expect(multiplayerMocks.request).toHaveBeenCalledWith('leave_room', {
      code: 'LOCAL1',
      playerId: 'p-local',
      playerToken: 'token-local',
      abandon: true,
    }))
  })

  it.each([
    ['pt', 'Esperando jogadores (1/2) — o cronômetro arma quando tiver 2.'],
    ['en', 'Waiting for players (1/2) — the countdown activates when there are 2.'],
    ['es', 'Esperando jugadores (1/2) — la cuenta regresiva se activa cuando haya 2.'],
  ] as const)('arms the localized lobby countdown only at two online players in %s', async (lang, waitingCopy) => {
    setLang(lang)
    const now = new Date()
    const base = liveSnapshot()
    const lobby: MultiplayerSnapshot = {
      ...base,
      room: {
        ...base.room,
        status: 'lobby',
        live_state: null,
        settings: { lobbyReadyAt: now.toISOString() },
        started_at: null,
        updated_at: now.toISOString(),
      },
      players: base.players
        .slice(0, 1)
        .map((player) => ({ ...player, last_seen_at: now.toISOString() })),
    }
    const withFour: MultiplayerSnapshot = {
      ...lobby,
      players: [
        ...lobby.players,
        {
          ...base.players[1]!,
          last_seen_at: now.toISOString(),
          joined_at: now.toISOString(),
        },
      ],
    }
    const session = { roomCode: 'ABC123', playerId: 'p1', playerToken: 'token-1' }
    let pushSnapshot: ((snapshot: MultiplayerSnapshot) => void) | null = null
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'join_room') return { ok: true, snapshot: lobby, session }
      if (action === 'list_chat') return { ok: true, messages: [] }
      if (action === 'heartbeat') return { ok: true }
      return { ok: true, rooms: [], activeRooms: [] }
    })
    multiplayerMocks.watch.mockImplementation(async (_roomId: string, _code: string, onChange: (snapshot: MultiplayerSnapshot) => void) => {
      pushSnapshot = onChange
      return () => {}
    })

    const { container } = renderMultiplayer(authValue({ paid: true, displayName: 'Host' }))
    fireEvent.change(container.querySelector('.mpl-join input') as HTMLInputElement, { target: { value: 'ABC123' } })
    fireEvent.click(container.querySelector('.mpl-join button[type="submit"]') as HTMLButtonElement)

    expect(await screen.findByText(waitingCopy)).toBeTruthy()
    const startButton = container.querySelector('.room-start-panel .btn.green') as HTMLButtonElement
    expect(startButton.disabled).toBe(true)
    expect(container.querySelector('.ready-timer:not(.waiting)')).toBeNull()
    await waitFor(() => expect(pushSnapshot).toBeTypeOf('function'))

    await act(async () => {
      pushSnapshot?.(withFour)
      await Promise.resolve()
    })

    await waitFor(() => {
      expect(screen.queryByText(waitingCopy)).toBeNull()
      expect(startButton.disabled).toBe(false)
      expect(container.querySelector('.ready-timer:not(.waiting)')?.textContent).toMatch(/^⏱/)
    })
  })

  it('tracks room creation and copied invitations without sending room or player identifiers', async () => {
    const base = liveSnapshot()
    const snapshot: MultiplayerSnapshot = {
      ...base,
      room: { ...base.room, status: 'lobby', live_state: null, started_at: null },
    }
    const session = { roomCode: 'ABC123', playerId: 'p1', playerToken: 'secret-token' }
    const gtag = vi.fn()
    const writeText = vi.fn(async () => {})
    ;(window as unknown as { gtag?: typeof gtag }).gtag = gtag
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'list_public') return { ok: true, rooms: [], activeRooms: [] }
      if (action === 'create_room') return { ok: true, snapshot, session }
      if (action === 'list_chat') return { ok: true, messages: [] }
      if (action === 'heartbeat') return { ok: true }
      return { ok: true }
    })

    renderMultiplayer(authValue({ paid: true, displayName: 'Host' }))
    fireEvent.click(screen.getByRole('button', { name: /Create live room/i }))

    await waitFor(() => expect(gtag).toHaveBeenCalledWith(
      'event',
      'multiplayer_room_created',
      expect.objectContaining({
        visibility: 'private',
        competition: 'worldcup',
        capacity: 4,
        participant_role: 'host',
      }),
    ))
    fireEvent.click(await screen.findByRole('button', { name: /Copy link/i }))
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(`${location.origin}/s/ABC123`))
    expect(gtag).toHaveBeenCalledWith(
      'event',
      'multiplayer_invite_shared',
      expect.objectContaining({ invite_method: 'copy', participant_role: 'host' }),
    )
    const analyticsPayload = JSON.stringify(gtag.mock.calls)
    expect(analyticsPayload).not.toContain('secret-token')
    expect(analyticsPayload).not.toContain('room-1')
    expect(analyticsPayload).not.toContain('ABC123')
  })

  it('tracks manual join, room start, and completion once at real snapshot transitions', async () => {
    const base = liveSnapshot()
    const lobby: MultiplayerSnapshot = {
      ...base,
      room: { ...base.room, status: 'lobby', live_state: null, started_at: null },
    }
    const session = { roomCode: 'ABC123', playerId: 'p2', playerToken: 'secret-token' }
    const gtag = vi.fn()
    let pushSnapshot: ((snapshot: MultiplayerSnapshot) => void) | null = null
    ;(window as unknown as { gtag?: typeof gtag }).gtag = gtag
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'join_room') return { ok: true, snapshot: lobby, session }
      if (action === 'list_chat') return { ok: true, messages: [] }
      if (action === 'heartbeat') return { ok: true }
      return { ok: true, rooms: [], activeRooms: [] }
    })
    multiplayerMocks.watch.mockImplementation(async (_roomId: string, _code: string, onChange: (snapshot: MultiplayerSnapshot) => void) => {
      pushSnapshot = onChange
      return () => {}
    })

    renderMultiplayer(authValue({ paid: true, displayName: 'Guest' }))
    fireEvent.change(screen.getByLabelText(/Room code/i), { target: { value: 'ABC123' } })
    fireEvent.click(screen.getByRole('button', { name: /Join room/i }))

    await waitFor(() => expect(gtag).toHaveBeenCalledWith(
      'event',
      'multiplayer_join_completed',
      expect.objectContaining({ join_source: 'manual_code', participant_role: 'guest' }),
    ))
    await waitFor(() => expect(pushSnapshot).toBeTypeOf('function'))

    const ready: MultiplayerSnapshot = {
      ...lobby,
      room: { ...lobby.room, status: 'ready', started_at: new Date().toISOString() },
    }
    act(() => { pushSnapshot?.(ready) })
    act(() => { pushSnapshot?.(ready) })
    await waitFor(() => expect(gtag.mock.calls.filter((call) => call[1] === 'multiplayer_room_started')).toHaveLength(1))

    const finished: MultiplayerSnapshot = {
      ...ready,
      room: { ...ready.room, status: 'finished' },
    }
    act(() => { pushSnapshot?.(finished) })
    act(() => { pushSnapshot?.(finished) })
    await waitFor(() => expect(gtag.mock.calls.filter((call) => call[1] === 'multiplayer_room_completed')).toHaveLength(1))

    const analyticsPayload = JSON.stringify(gtag.mock.calls)
    expect(analyticsPayload).not.toContain('secret-token')
    expect(analyticsPayload).not.toContain('room-1')
    expect(analyticsPayload).not.toContain('ABC123')
  })

  it('sends the final_rank the server writes for the seat on multiplayer_room_completed (PostHog)', async () => {
    // A finished Brasileirão room on an engine version with the wins tiebreak on. p1 (1W 0D 1L,
    // GD −1) and the viewer p2 (0W 3D 0L, GD 0) tie on points, so the viewer's place depends on the
    // room's league and engine_version: the event must carry what the server's finalRankByPlayer
    // gives this room row, these seats and this live state.
    vi.stubEnv('VITE_POSTHOG_KEY', 'phc_multiplayerScreenTest')
    resetPosthogForTests()
    try {
      const base = liveSnapshot()
      const lobby: MultiplayerSnapshot = {
        ...base,
        room: {
          ...base.room,
          competition: 'brasileirao',
          league: 'brasileirao',
          mode: 'roundRobin',
          capacity: 20,
          engine_version: BR_WINS_TIEBREAK_FROM_ENGINE_VERSION,
          status: 'lobby',
          live_state: null,
          started_at: null,
        },
      }
      const ready: MultiplayerSnapshot = { ...lobby, room: { ...lobby.room, status: 'ready', started_at: new Date().toISOString() } }
      const finished: MultiplayerSnapshot = {
        ...ready,
        room: {
          ...ready.room,
          status: 'finished',
          current_round: 38,
          live_state: {
            ...base.room.live_state!,
            roundNumber: 38,
            label: 'Rodada 38',
            phase: 'finished',
            tournamentComplete: true,
            table: [
              { playerId: 'p1', played: 2, w: 1, d: 0, l: 1, gf: 2, ga: 3, pts: 3 },
              { playerId: 'p2', played: 3, w: 0, d: 3, l: 0, gf: 2, ga: 2, pts: 3 },
              { playerId: 'p3', played: 3, w: 0, d: 1, l: 2, gf: 1, ga: 3, pts: 1 },
            ],
          },
        },
      }
      const session = { roomCode: 'ABC123', playerId: 'p2', playerToken: 'secret-token' }
      let pushSnapshot: ((snapshot: MultiplayerSnapshot) => void) | null = null
      multiplayerMocks.request.mockImplementation(async (action: string) => {
        if (action === 'join_room') return { ok: true, snapshot: lobby, session }
        if (action === 'list_chat') return { ok: true, messages: [] }
        if (action === 'heartbeat') return { ok: true }
        return { ok: true, rooms: [], activeRooms: [] }
      })
      multiplayerMocks.watch.mockImplementation(async (_roomId: string, _code: string, onChange: (snapshot: MultiplayerSnapshot) => void) => {
        pushSnapshot = onChange
        return () => {}
      })

      renderMultiplayer(authValue({ paid: true, displayName: 'Guest' }))
      fireEvent.change(screen.getByLabelText(/Room code/i), { target: { value: 'ABC123' } })
      fireEvent.click(screen.getByRole('button', { name: /Join room/i }))
      await waitFor(() => expect(pushSnapshot).toBeTypeOf('function'))
      act(() => { pushSnapshot?.(ready) })
      act(() => { pushSnapshot?.(finished) })

      const completed = () => posthogQueueForTests().flatMap((call) =>
        call.kind === 'capture' && call.event === 'multiplayer_room_completed' ? [call.properties] : [])
      await waitFor(() => expect(completed()).toHaveLength(1))
      const written = finalRankByPlayer(
        finished.room as unknown as Row,
        finished.players as unknown as Row[],
        finished.room.live_state as unknown as Row,
      ).get('p2')
      expect(written).toBeTypeOf('number')
      expect(completed()[0].final_rank).toBe(written)
    } finally {
      vi.unstubAllEnvs()
      resetPosthogForTests()
    }
  })

  it('does not start the wall-clock interval on the idle multiplayer home', () => {
    vi.useFakeTimers()
    const setIntervalSpy = vi.spyOn(window, 'setInterval')
    try {
      const { unmount } = renderMultiplayer(authValue({ paid: true }))
      expect(setIntervalSpy.mock.calls.some(([, delay]) => delay === 1000)).toBe(false)
      unmount()
    } finally {
      setIntervalSpy.mockRestore()
      vi.useRealTimers()
    }
  })

  it('keeps a future server-stamped live broadcast moving on a slow device clock', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-07-02T10:00:00.000Z'))
    const snapshot = shortBroadcastSnapshot({
      createdAt: new Date(Date.now() + 10_000).toISOString(),
    })
    const session = { roomCode: 'ABC123', playerId: 'p1', playerToken: 'token-1' }
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'join_room') return { ok: true, snapshot, session }
      if (action === 'list_chat') return { ok: true, messages: [] }
      if (action === 'heartbeat') return { ok: true }
      return { ok: true, rooms: [], activeRooms: [] }
    })

    try {
      const view = renderMultiplayer(authValue({ displayName: 'Host' }))
      fireEvent.change(screen.getByLabelText(new RegExp(L('Código da sala', 'Room code', 'Código de sala'), 'i')), {
        target: { value: 'ABC123' },
      })
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: new RegExp(L('Entrar na sala', 'Join room', 'Entrar en sala'), 'i') }))
        await Promise.resolve()
      })
      await act(async () => { await vi.advanceTimersByTimeAsync(0) })

      const clock = view.container.querySelector('.multiplayer-broadcast .round-label .mono')
      expect(clock?.textContent).toBe(L('0′', '0′', '0′'))

      await act(async () => {
        await vi.advanceTimersByTimeAsync(MULTIPLAYER_TIMING.liveTickMs.fast * 2)
      })
      expect(clock?.textContent).not.toBe(L('0′', '0′', '0′'))
      view.unmount()
    } finally {
      vi.useRealTimers()
    }
  })

  it('waits for a successful room list before claiming that no rooms exist', async () => {
    let resolveList!: (value: { ok: boolean; rooms: []; activeRooms: [] }) => void
    const pending = new Promise<{ ok: boolean; rooms: []; activeRooms: [] }>(resolve => { resolveList = resolve })
    multiplayerMocks.request.mockImplementation(async (action: string) => action === 'list_public' ? pending : { ok: false, error: 'test-stop' })
    renderMultiplayer(authValue({ displayName: 'Host' }))
    expect(await screen.findByText('Loading live rooms…')).toBeTruthy()
    expect(screen.queryByText('No public room open right now.')).toBeNull()
    expect(screen.queryByText('No room in progress right now.')).toBeNull()
    await act(async () => { resolveList({ ok: true, rooms: [], activeRooms: [] }) })
    expect(await screen.findByText('No public room open right now.')).toBeTruthy()
  })

  it('shows a listing failure instead of an empty lobby and allows recovery', async () => {
    multiplayerMocks.request.mockImplementation(async () => ({ ok: false, error: 'request-timeout' }))
    renderMultiplayer(authValue({ displayName: 'Host' }))
    expect(await screen.findByText('Could not refresh rooms. Try refreshing the list.')).toBeTruthy()
    expect(screen.queryByText('No public room open right now.')).toBeNull()
    multiplayerMocks.request.mockResolvedValue({ ok: true, rooms: [], activeRooms: [] })
    fireEvent.click(screen.getByRole('button', { name: 'Refresh the list' }))
    expect(await screen.findByText('No public room open right now.')).toBeTruthy()
    expect(screen.queryByText('Could not refresh rooms. Try refreshing the list.')).toBeNull()
  })

  it('pauses public-room polling while hidden and refreshes immediately when visible', async () => {
    vi.useFakeTimers()
    vi.spyOn(Math, 'random').mockReturnValue(0)
    const visibilityDescriptor = Object.getOwnPropertyDescriptor(document, 'visibilityState')
    const setVisibility = (value: 'hidden' | 'visible') => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value })
    }
    setVisibility('hidden')
    try {
      const view = renderMultiplayer(authValue({ paid: true }))
      await act(async () => Promise.resolve())
      expect(multiplayerMocks.request.mock.calls.filter(([action]) => action === 'list_public')).toHaveLength(0)

      setVisibility('visible')
      await act(async () => {
        document.dispatchEvent(new Event('visibilitychange'))
        await Promise.resolve()
      })
      expect(multiplayerMocks.request.mock.calls.filter(([action]) => action === 'list_public')).toHaveLength(1)

      await act(async () => { await vi.advanceTimersByTimeAsync(179_999) })
      expect(multiplayerMocks.request.mock.calls.filter(([action]) => action === 'list_public')).toHaveLength(1)
      await act(async () => { await vi.advanceTimersByTimeAsync(1) })
      expect(multiplayerMocks.request.mock.calls.filter(([action]) => action === 'list_public')).toHaveLength(2)

      setVisibility('hidden')
      document.dispatchEvent(new Event('visibilitychange'))
      await act(async () => { await vi.advanceTimersByTimeAsync(600_000) })
      expect(multiplayerMocks.request.mock.calls.filter(([action]) => action === 'list_public')).toHaveLength(2)

      setVisibility('visible')
      await act(async () => {
        document.dispatchEvent(new Event('visibilitychange'))
        await Promise.resolve()
      })
      expect(multiplayerMocks.request.mock.calls.filter(([action]) => action === 'list_public')).toHaveLength(3)
      view.unmount()
    } finally {
      if (visibilityDescriptor) Object.defineProperty(document, 'visibilityState', visibilityDescriptor)
      else Reflect.deleteProperty(document, 'visibilityState')
      vi.mocked(Math.random).mockRestore()
      vi.useRealTimers()
    }
  })

  it('offers no season 7 competition in the create form, and lists no room of one, before engine v8 starts', async () => {
    await closeSeason7()
    const room = (competition: string, code: string) => ({ room: { id: code, code, competition, visibility: 'public', status: 'lobby', capacity: 18, created_at: new Date().toISOString(), settings: {} }, players: [], humans: 1 })
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'list_public') return { ok: true, rooms: [room('worldcup', 'WCUP01'), room('bundesliga', 'BUND01')], activeRooms: [] }
      return { ok: true }
    })
    const { container } = renderMultiplayer(authValue({ paid: true, patron: true, displayName: 'Patron Host' }))
    const createCard = container.querySelector('.mpl-create') as HTMLElement
    const cards = Array.from(createCard.querySelectorAll('.mpl-comps button')).map((card) => card.getAttribute('aria-label') ?? card.textContent)
    expect(cards).toHaveLength(8)
    for (const name of ['Bundesliga', 'Serie A', 'Ligue 1', 'Liga MX', 'Argentine League', 'MLS', 'Copa Sudamericana']) {
      expect(within(createCard).queryByRole('button', { name: new RegExp(`^${name}`) }), name).toBeNull()
    }
    await waitFor(() => expect(container.textContent).toContain('WCUP01'))
    expect(container.textContent).not.toContain('BUND01')
  })

  it('turns the create button into the member offer for every member competition while joining stays open', async () => {
    const onUpsell = vi.fn()
    const gtag = vi.fn()
    ;(window as unknown as { gtag?: typeof gtag }).gtag = gtag

    const { container } = renderMultiplayer(authValue({ paid: false }), { onUpsell })
    const createCard = container.querySelector('.mpl-create') as HTMLElement
    expect(createCard.classList.contains('is-locked')).toBe(false)
    expect(within(createCard).getByRole('button', { name: /Create live room/i })).toBeTruthy()

    const lockedCompetitions = [
      ['UEFA Euro', 'multiplayer_euro'],
      ['Copa América', 'multiplayer_copaamerica'],
      ['Club World Cup', 'multiplayer_clubworldcup'],
      ['Copa Libertadores', 'multiplayer_libertadores'],
      ['Champions League', 'multiplayer_champions'],
    ] as const
    for (const [index, [label, surface]] of lockedCompetitions.entries()) {
      const card = within(createCard).getByRole('button', { name: `${label} · member perk` })
      fireEvent.click(card)
      // The pick stays visible and selected. It does not open the offer by itself.
      expect(card.classList.contains('active')).toBe(true)
      expect(onUpsell).toHaveBeenCalledTimes(index)
      expect(createCard.classList.contains('is-locked')).toBe(true)
      expect(within(createCard).getByText(/Your friends join free with the invite\./)).toBeTruthy()

      fireEvent.click(within(createCard).getByRole('button', { name: '★ Become a member and host →' }))
      await waitFor(() => expect(onUpsell).toHaveBeenCalledTimes(index + 1))
      expect(onUpsell).toHaveBeenLastCalledWith(surface, undefined)
      expect(gtag).toHaveBeenCalledWith('event', 'membership_cta_clicked', expect.objectContaining({ surface }))
    }
    expect(multiplayerMocks.request.mock.calls.some(([action]) => action === 'create_room')).toBe(false)

    // A free competition turns the button back into the normal create button.
    fireEvent.click(within(createCard).getByRole('button', { name: 'Premier League' }))
    expect(createCard.classList.contains('is-locked')).toBe(false)
    expect(within(createCard).getByRole('button', { name: /Create live room/i })).toBeTruthy()

    // Joining by code stays open to everyone.
    expect(screen.getByText('Joining by invite is free, even in a member room.')).toBeTruthy()
    expect((screen.getByRole('button', { name: /Join room/i }) as HTMLButtonElement).disabled).toBe(false)
  })

  it('lets a member host choose Champions and send a Champions create request', async () => {
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'list_public') return { ok: true, rooms: [], activeRooms: [] }
      if (action === 'create_room') return { ok: false, error: 'test-stop' }
      return { ok: true }
    })

    renderMultiplayer(authValue({ paid: true, displayName: 'Member Host' }))

    fireEvent.click(screen.getByRole('button', { name: 'Champions League' }))
    fireEvent.click(screen.getByRole('button', { name: /Create live room/i }))

    await waitFor(() => expect(multiplayerMocks.request.mock.calls.some(([action, payload]) =>
      action === 'create_room' &&
      payload.competition === 'champions' &&
      payload.capacity === 36,
    )).toBe(true))
  })

  it('lets a member host choose Libertadores and send a 32-team Libertadores create request', async () => {
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'list_public') return { ok: true, rooms: [], activeRooms: [] }
      if (action === 'create_room') return { ok: false, error: 'test-stop' }
      return { ok: true }
    })

    renderMultiplayer(authValue({ paid: true, displayName: 'Member Host' }))

    fireEvent.click(screen.getByRole('button', { name: 'Copa Libertadores' }))
    fireEvent.click(screen.getByRole('button', { name: /Create live room/i }))

    await waitFor(() => expect(multiplayerMocks.request.mock.calls.some(([action, payload]) =>
      action === 'create_room' &&
      payload.competition === 'libertadores' &&
      payload.capacity === 32,
    )).toBe(true))
  })

  it('lets a member host choose Euro and send a 24-team Euro create request', async () => {
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'list_public') return { ok: true, rooms: [], activeRooms: [] }
      if (action === 'create_room') return { ok: false, error: 'test-stop' }
      return { ok: true }
    })

    renderMultiplayer(authValue({ paid: true, displayName: 'Member Host' }))

    fireEvent.click(screen.getByRole('button', { name: 'UEFA Euro' }))
    fireEvent.click(screen.getByRole('button', { name: /Create live room/i }))

    await waitFor(() => expect(multiplayerMocks.request.mock.calls.some(([action, payload]) =>
      action === 'create_room' &&
      payload.competition === 'euro' &&
      payload.capacity === 24,
    )).toBe(true))
  })

  it.each([
    {
      competition: 'copaamerica' as const,
      label: 'Copa América',
      capacity: 16,
      helper: 'Full Copa América: 16 teams. Empty seats become CPU when the host starts.',
    },
    {
      competition: 'clubworldcup' as const,
      label: 'Club World Cup',
      capacity: 32,
      helper: 'Full Club World Cup: 32 clubs. Empty seats become CPU when the host starts.',
    },
  ])('lets a member host create a $competition room', async ({ competition, label, capacity, helper }) => {
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'list_public') return { ok: true, rooms: [], activeRooms: [] }
      if (action === 'create_room') return { ok: false, error: 'test-stop' }
      return { ok: true }
    })

    renderMultiplayer(authValue({ paid: true, displayName: 'Member Host' }))

    fireEvent.click(screen.getByRole('button', { name: label }))
    expect(screen.getByText(helper)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /Create live room/i }))

    await waitFor(() => expect(multiplayerMocks.request.mock.calls.some(([action, payload]) =>
      action === 'create_room' &&
      payload.competition === competition &&
      payload.capacity === capacity,
    )).toBe(true))
  })

  const PATRON_LEAGUES = [
    { competition: 'bundesliga', name: 'Bundesliga', seats: 18 },
    { competition: 'seriea', name: 'Serie A', seats: 20 },
    { competition: 'ligue1', name: 'Ligue 1', seats: 18 },
  ] as const
  const PATRON_LEAGUE_LOCK = 'Only Patrons create Bundesliga, Serie A, Ligue 1, Liga MX, Argentine League, MLS and Copa Sudamericana rooms. Anyone can join through an invite.'

  it.each(PATRON_LEAGUES.flatMap((league) => [
    { ...league, who: 'a free player', auth: { paid: false } },
    { ...league, who: 'a member who is not a Patrono', auth: { paid: true, patron: false } },
  ]))('shows $name with the Patrono lock to $who and sends the create button to the membership page', async ({ competition, name, seats, auth }) => {
    const onUpsell = vi.fn()
    const gtag = vi.fn()
    ;(window as unknown as { gtag?: typeof gtag }).gtag = gtag
    const { container } = renderMultiplayer(authValue({ ...auth, displayName: 'Host' }), { onUpsell })
    const createCard = container.querySelector('.mpl-create') as HTMLElement

    const card = within(createCard).getByRole('button', { name: `${name} · Patron perk` })
    // One piece for each word of the name ("Serie" and "A"): the card reads the whole name.
    expect(card.querySelector('.mpl-comp-name')?.textContent).toBe(name)
    expect(within(card).getByText('PATRON')).toBeTruthy()
    expect(within(card).getByText(`${seats} clubs`)).toBeTruthy()
    // The Patrono badge replaces the member star.
    expect(card.querySelector('.mpl-star')).toBeNull()
    fireEvent.click(card)
    // The pick stays visible and selected: the lock is on the create button.
    expect(card.classList.contains('active')).toBe(true)
    expect(onUpsell).not.toHaveBeenCalled()
    expect(createCard.classList.contains('is-locked')).toBe(true)
    expect(within(createCard).getByText(`Full league: ${seats} clubs. Empty seats become CPU when the host starts.`)).toBeTruthy()
    expect(within(createCard).getByText(new RegExp(PATRON_LEAGUE_LOCK.replace(/\./g, '\\.')))).toBeTruthy()
    expect(within(createCard).queryByText(/Your friends join free with the invite\./)).toBeNull()
    expect(within(createCard).queryByRole('button', { name: /Create live room/i })).toBeNull()

    fireEvent.click(within(createCard).getByRole('button', { name: 'Become a Patron and host →' }))
    await waitFor(() => expect(onUpsell).toHaveBeenCalledTimes(1))
    // A call for the Patrono tier: the plans page opens on its Patrono section.
    expect(onUpsell).toHaveBeenLastCalledWith(`patron_multiplayer_${competition}`, undefined)
    expect(gtag).toHaveBeenCalledWith('event', 'membership_cta_clicked', expect.objectContaining({ surface: `patron_multiplayer_${competition}` }))
    expect(multiplayerMocks.request.mock.calls.some(([action]) => action === 'create_room')).toBe(false)
  })

  it.each(PATRON_LEAGUES)('lets a Patrono create a $seats-club $name room', async ({ competition, name, seats }) => {
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'list_public') return { ok: true, rooms: [], activeRooms: [] }
      if (action === 'create_room') return { ok: false, error: 'test-stop' }
      return { ok: true }
    })
    const onUpsell = vi.fn()
    const { container } = renderMultiplayer(authValue({ paid: true, patron: true, displayName: 'Patron Host' }), { onUpsell })
    const createCard = container.querySelector('.mpl-create') as HTMLElement

    const card = within(createCard).getByRole('button', { name })
    expect(within(card).getByText('PATRON')).toBeTruthy()
    fireEvent.click(card)
    expect(createCard.classList.contains('is-locked')).toBe(false)
    fireEvent.click(within(createCard).getByRole('button', { name: /Create live room/i }))

    await waitFor(() => expect(multiplayerMocks.request.mock.calls.some(([action, payload]) =>
      action === 'create_room' &&
      payload.competition === competition &&
      payload.capacity === seats,
    )).toBe(true))
    expect(onUpsell).not.toHaveBeenCalled()
  })

  it('explains the server patron-required error of a league room', async () => {
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'list_public') return { ok: true, rooms: [], activeRooms: [] }
      if (action === 'create_room') return { ok: false, error: 'patron-required' }
      return { ok: true }
    })
    // The account still reads as a Patrono on this device while the server already disagrees.
    renderMultiplayer(authValue({ paid: true, patron: true, displayName: 'Patron Host' }))

    fireEvent.click(screen.getByRole('button', { name: 'Serie A' }))
    fireEvent.click(screen.getByRole('button', { name: /Create live room/i }))

    expect(await screen.findByText(PATRON_LEAGUE_LOCK)).toBeTruthy()
  })

  it.each([
    { who: 'a free player', auth: { paid: false } },
    { who: 'a member who is not a Patrono', auth: { paid: true, patron: false } },
  ])('shows the Copa Sudamericana with the Patrono lock to $who and sends the create button to the membership page', async ({ auth }) => {
    const onUpsell = vi.fn()
    const gtag = vi.fn()
    ;(window as unknown as { gtag?: typeof gtag }).gtag = gtag
    const { container } = renderMultiplayer(authValue({ ...auth, displayName: 'Host' }), { onUpsell })
    const createCard = container.querySelector('.mpl-create') as HTMLElement

    const card = within(createCard).getByRole('button', { name: 'Copa Sudamericana · Patron perk' })
    expect(within(card).getByText('Sudamericana')).toBeTruthy()
    expect(within(card).getByText('PATRON')).toBeTruthy()
    expect(within(card).getByText('32 clubs')).toBeTruthy()
    fireEvent.click(card)
    // The pick stays visible and selected: the lock is on the create button.
    expect(card.classList.contains('active')).toBe(true)
    expect(onUpsell).not.toHaveBeenCalled()
    expect(createCard.classList.contains('is-locked')).toBe(true)
    expect(within(createCard).getByText('Copa Sudamericana: 32 clubs in 8 groups. Group winners go to the round of 16; 2nd and 3rd play a play-off. Empty seats become CPU when the host starts.')).toBeTruthy()
    expect(within(createCard).getByText(new RegExp(PATRON_LEAGUE_LOCK.replace(/\./g, '\\.')))).toBeTruthy()
    expect(within(createCard).queryByText(/Your friends join free with the invite\./)).toBeNull()
    expect(within(createCard).queryByRole('button', { name: /Create live room/i })).toBeNull()

    fireEvent.click(within(createCard).getByRole('button', { name: 'Become a Patron and host →' }))
    await waitFor(() => expect(onUpsell).toHaveBeenCalledTimes(1))
    expect(onUpsell).toHaveBeenLastCalledWith('patron_multiplayer_sudamericana', undefined)
    expect(gtag).toHaveBeenCalledWith('event', 'membership_cta_clicked', expect.objectContaining({ surface: 'patron_multiplayer_sudamericana' }))
    expect(multiplayerMocks.request.mock.calls.some(([action]) => action === 'create_room')).toBe(false)
  })

  it('lets a Patrono create a 32-club Copa Sudamericana room', async () => {
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'list_public') return { ok: true, rooms: [], activeRooms: [] }
      if (action === 'create_room') return { ok: false, error: 'test-stop' }
      return { ok: true }
    })
    const onUpsell = vi.fn()
    const { container } = renderMultiplayer(authValue({ paid: true, patron: true, displayName: 'Patron Host' }), { onUpsell })
    const createCard = container.querySelector('.mpl-create') as HTMLElement

    const card = within(createCard).getByRole('button', { name: 'Copa Sudamericana' })
    expect(within(card).getByText('PATRON')).toBeTruthy()
    fireEvent.click(card)
    expect(createCard.classList.contains('is-locked')).toBe(false)
    fireEvent.click(within(createCard).getByRole('button', { name: /Create live room/i }))

    await waitFor(() => expect(multiplayerMocks.request.mock.calls.some(([action, payload]) =>
      action === 'create_room' &&
      payload.competition === 'sudamericana' &&
      payload.capacity === 32,
    )).toBe(true))
    expect(onUpsell).not.toHaveBeenCalled()
  })

  it('explains the server patron-required error of a Copa Sudamericana room', async () => {
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'list_public') return { ok: true, rooms: [], activeRooms: [] }
      if (action === 'create_room') return { ok: false, error: 'patron-required' }
      return { ok: true }
    })
    // The account still reads as a Patrono on this device while the server already disagrees.
    renderMultiplayer(authValue({ paid: true, patron: true, displayName: 'Patron Host' }))

    fireEvent.click(screen.getByRole('button', { name: 'Copa Sudamericana' }))
    fireEvent.click(screen.getByRole('button', { name: /Create live room/i }))

    expect(await screen.findByText(PATRON_LEAGUE_LOCK)).toBeTruthy()
  })

  // The launch lock by the date (src/multiplayerCreateLock.ts). The tests above run on the eve of
  // season 7 (the file's setCreateLockClock): these say their own moment. The Libertadores has no
  // launch lock (owner's decision of 2026-11-30): in season 7 it is a member room, as before.

  it('in season 7 shows the Libertadores with the member lock to a free player and sends the create button to the member offer', async () => {
    await setCreateLockClock(SEASON_7_DAY)
    const onUpsell = vi.fn()
    const gtag = vi.fn()
    ;(window as unknown as { gtag?: typeof gtag }).gtag = gtag
    const { container } = renderMultiplayer(authValue({ paid: false, displayName: 'Host' }), { onUpsell })
    const createCard = container.querySelector('.mpl-create') as HTMLElement

    const card = within(createCard).getByRole('button', { name: 'Copa Libertadores · member perk' })
    // The member star, as the Champions beside it; no Patrono badge.
    expect(card.querySelector('.mpl-star')).not.toBeNull()
    expect(card.querySelector('.mpl-comp-patron')).toBeNull()
    expect(within(card).queryByText('PATRON')).toBeNull()
    fireEvent.click(card)
    expect(card.classList.contains('active')).toBe(true)
    expect(onUpsell).not.toHaveBeenCalled()
    expect(createCard.classList.contains('is-locked')).toBe(true)
    expect(within(createCard).getByText(/Hosting .*Libertadores is a member perk/)).toBeTruthy()
    // Not the Patrono lock: a membership creates this room.
    expect(within(createCard).queryByText(/Only Patrons create/)).toBeNull()
    expect(within(createCard).queryByRole('button', { name: 'Become a Patron and host →' })).toBeNull()
    expect(within(createCard).queryByRole('button', { name: /Create live room/i })).toBeNull()

    fireEvent.click(within(createCard).getByRole('button', { name: '★ Become a member and host →' }))
    await waitFor(() => expect(onUpsell).toHaveBeenCalledTimes(1))
    // The surface of the in-place member offer, never the one of a Patrono call.
    expect(onUpsell).toHaveBeenLastCalledWith('multiplayer_libertadores', undefined)
    expect(gtag).toHaveBeenCalledWith('event', 'membership_cta_clicked', expect.objectContaining({ surface: 'multiplayer_libertadores' }))
    expect(multiplayerMocks.request.mock.calls.some(([action]) => action === 'create_room')).toBe(false)

    // The seven competitions of the launch keep the Patrono lock in season 7.
    for (const name of ['Bundesliga', 'Copa Sudamericana']) {
      const locked = within(createCard).getByRole('button', { name: `${name} · Patron perk` })
      expect(within(locked).getByText('PATRON')).toBeTruthy()
    }
  })

  it('in season 7 lets a member who is not a Patrono create a Libertadores room, and keeps the Patrono lock on the rooms of the launch', async () => {
    await setCreateLockClock(SEASON_7_DAY)
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'list_public') return { ok: true, rooms: [], activeRooms: [] }
      if (action === 'create_room') return { ok: false, error: 'test-stop' }
      return { ok: true }
    })
    const onUpsell = vi.fn()
    const { container } = renderMultiplayer(authValue({ paid: true, patron: false, displayName: 'Member Host' }), { onUpsell })
    const createCard = container.querySelector('.mpl-create') as HTMLElement

    // The card of a member room, without the Patrono badge.
    const card = within(createCard).getByRole('button', { name: 'Copa Libertadores' })
    expect(card.querySelector('.mpl-comp-patron')).toBeNull()
    expect(within(card).queryByText('PATRON')).toBeNull()
    fireEvent.click(card)
    expect(createCard.classList.contains('is-locked')).toBe(false)
    expect(within(createCard).queryByText(/Only Patrons create/)).toBeNull()
    expect(within(createCard).queryByRole('button', { name: 'Become a Patron and host →' })).toBeNull()
    fireEvent.click(within(createCard).getByRole('button', { name: /Create live room/i }))
    await waitFor(() => expect(multiplayerMocks.request.mock.calls.some(([action, payload]) =>
      action === 'create_room' && payload.competition === 'libertadores' && payload.capacity === 32,
    )).toBe(true))
    expect(onUpsell).not.toHaveBeenCalled()
    // Joining stays open, as it always was.
    expect((screen.getByRole('button', { name: /Join room/i }) as HTMLButtonElement).disabled).toBe(false)

    // The same member does not create a room of the launch: the Patrono lock, which names the seven
    // competitions and not the Libertadores.
    fireEvent.click(within(createCard).getByRole('button', { name: 'Copa Sudamericana · Patron perk' }))
    expect(createCard.classList.contains('is-locked')).toBe(true)
    expect(within(createCard).getByText(PATRON_LEAGUE_LOCK)).toBeTruthy()
    fireEvent.click(within(createCard).getByRole('button', { name: 'Become a Patron and host →' }))
    await waitFor(() => expect(onUpsell).toHaveBeenCalledTimes(1))
    expect(onUpsell).toHaveBeenLastCalledWith('patron_multiplayer_sudamericana', undefined)
  })

  it('in season 7 lets a Patrono create a Libertadores room, and joining by code stays open to everyone', async () => {
    await setCreateLockClock(SEASON_7_DAY)
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'list_public') return { ok: true, rooms: [], activeRooms: [] }
      if (action === 'create_room') return { ok: false, error: 'test-stop' }
      return { ok: true }
    })
    const onUpsell = vi.fn()
    const { container } = renderMultiplayer(authValue({ paid: true, patron: true, displayName: 'Patron Host' }), { onUpsell })
    const createCard = container.querySelector('.mpl-create') as HTMLElement

    const card = within(createCard).getByRole('button', { name: 'Copa Libertadores' })
    // Not a room of the Patrono: no badge on its card, while the Bundesliga carries one.
    expect(within(card).queryByText('PATRON')).toBeNull()
    expect(within(within(createCard).getByRole('button', { name: 'Bundesliga' })).getByText('PATRON')).toBeTruthy()
    fireEvent.click(card)
    expect(createCard.classList.contains('is-locked')).toBe(false)
    fireEvent.click(within(createCard).getByRole('button', { name: /Create live room/i }))
    await waitFor(() => expect(multiplayerMocks.request.mock.calls.some(([action, payload]) =>
      action === 'create_room' && payload.competition === 'libertadores' && payload.capacity === 32,
    )).toBe(true))
    expect(onUpsell).not.toHaveBeenCalled()
    expect((screen.getByRole('button', { name: /Join room/i }) as HTMLButtonElement).disabled).toBe(false)
  })

  it('in season 7 explains the server patron-required error naming the seven rooms of the launch, without the Libertadores', async () => {
    await setCreateLockClock(SEASON_7_DAY)
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'list_public') return { ok: true, rooms: [], activeRooms: [] }
      if (action === 'create_room') return { ok: false, error: 'patron-required' }
      return { ok: true }
    })
    // The account still reads as a Patrono on this device while the server already disagrees.
    renderMultiplayer(authValue({ paid: true, patron: true, displayName: 'Patron Host' }))
    fireEvent.click(screen.getByRole('button', { name: 'Copa Sudamericana' }))
    fireEvent.click(screen.getByRole('button', { name: /Create live room/i }))
    expect(await screen.findByText(PATRON_LEAGUE_LOCK)).toBeTruthy()
    expect(screen.queryByText(/Copa Libertadores rooms/)).toBeNull()
  })

  it('from season 8 on no room has the Patrono lock: the leagues are free to create and the two cups are member rooms', async () => {
    await setCreateLockClock(SEASON_8_DAY)
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'list_public') return { ok: true, rooms: [], activeRooms: [] }
      if (action === 'create_room') return { ok: false, error: 'test-stop' }
      return { ok: true }
    })
    const onUpsell = vi.fn()
    const { container } = renderMultiplayer(authValue({ paid: false, displayName: 'Host' }), { onUpsell })
    const createCard = container.querySelector('.mpl-create') as HTMLElement
    expect(createCard.querySelector('.mpl-comp-patron')).toBeNull()
    expect(within(createCard).queryByRole('button', { name: /Patron perk/ })).toBeNull()

    // A free player creates a league room.
    for (const [name, competition, seats] of [['Bundesliga', 'bundesliga', 18], ['Liga MX', 'ligamx', 18], ['MLS', 'mls', 30]] as const) {
      const card = within(createCard).getByRole('button', { name })
      expect(card.querySelector('.mpl-star')).toBeNull()
      fireEvent.click(card)
      expect(createCard.classList.contains('is-locked')).toBe(false)
      fireEvent.click(within(createCard).getByRole('button', { name: /Create live room/i }))
      await waitFor(() => expect(multiplayerMocks.request.mock.calls.some(([action, payload]) =>
        action === 'create_room' && payload.competition === competition && payload.capacity === seats,
      )).toBe(true))
    }
    expect(onUpsell).not.toHaveBeenCalled()

    // The Copa Sudamericana and the Libertadores are member cups: the star and the member offer.
    for (const [index, [name, surface]] of ([['Copa Sudamericana', 'multiplayer_sudamericana'], ['Copa Libertadores', 'multiplayer_libertadores']] as const).entries()) {
      const card = within(createCard).getByRole('button', { name: `${name} · member perk` })
      expect(card.querySelector('.mpl-star')).not.toBeNull()
      fireEvent.click(card)
      expect(createCard.classList.contains('is-locked')).toBe(true)
      expect(within(createCard).queryByRole('button', { name: 'Become a Patron and host →' })).toBeNull()
      fireEvent.click(within(createCard).getByRole('button', { name: '★ Become a member and host →' }))
      await waitFor(() => expect(onUpsell).toHaveBeenCalledTimes(index + 1))
      expect(onUpsell).toHaveBeenLastCalledWith(surface, undefined)
    }
  })

  it('from season 8 on a member creates a Libertadores room and a Copa Sudamericana room', async () => {
    await setCreateLockClock(SEASON_8_DAY)
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'list_public') return { ok: true, rooms: [], activeRooms: [] }
      if (action === 'create_room') return { ok: false, error: 'test-stop' }
      return { ok: true }
    })
    const { container } = renderMultiplayer(authValue({ paid: true, patron: false, displayName: 'Member Host' }))
    const createCard = container.querySelector('.mpl-create') as HTMLElement
    for (const [name, competition] of [['Copa Libertadores', 'libertadores'], ['Copa Sudamericana', 'sudamericana']] as const) {
      fireEvent.click(within(createCard).getByRole('button', { name }))
      expect(createCard.classList.contains('is-locked')).toBe(false)
      fireEvent.click(within(createCard).getByRole('button', { name: /Create live room/i }))
      await waitFor(() => expect(multiplayerMocks.request.mock.calls.some(([action, payload]) =>
        action === 'create_room' && payload.competition === competition && payload.capacity === 32,
      )).toBe(true))
    }
  })

  it('a lobby left open keeps the Libertadores open to a member across the start of season 7, and loses the Patrono locks at the start of season 8', async () => {
    // The clock of the lock stands still 400 ms before the start, so what the lobby shows first does
    // not depend on how long the render takes.
    const start = Date.parse('2026-11-30T03:00:00.000Z')
    await setCreateLockClock(new Date(start - 400).toISOString())
    const { container } = renderMultiplayer(authValue({ paid: true, patron: false, displayName: 'Member Host' }))
    const createCard = container.querySelector('.mpl-create') as HTMLElement
    fireEvent.click(within(createCard).getByRole('button', { name: 'Copa Libertadores' }))
    expect(createCard.classList.contains('is-locked')).toBe(false)
    expect(within(createCard).getByRole('button', { name: /Create live room/i })).toBeTruthy()

    // Season 7 starts and nobody touches the screen: the Libertadores had a lock that started here.
    await setCreateLockClock(new Date(start).toISOString())
    fireEvent.click(within(createCard).getByRole('button', { name: 'Copa Sudamericana · Patron perk' }))
    expect(await within(createCard).findByRole('button', { name: 'Become a Patron and host →' })).toBeTruthy()
    fireEvent.click(within(createCard).getByRole('button', { name: 'Copa Libertadores' }))
    expect(createCard.classList.contains('is-locked')).toBe(false)
    expect(within(createCard).getByRole('button', { name: /Create live room/i })).toBeTruthy()
    expect(within(createCard).queryByRole('button', { name: 'Copa Libertadores · Patron perk' })).toBeNull()

    // The last millisecond of season 7, then season 8: the lock of the launch ends. This part only
    // says that the open lobby shows it afterwards: it passes without useMultiplayerCreateLocks too,
    // because the lobby draws itself again for other reasons. The timer of the hook has its own
    // test (tests/multiplayer-create-lock-hook.test.tsx), which fails without it.
    const season8 = Date.parse('2026-12-21T03:00:00.000Z')
    await setCreateLockClock(new Date(season8 - 1).toISOString())
    fireEvent.click(within(createCard).getByRole('button', { name: 'Copa Sudamericana · Patron perk' }))
    expect(createCard.classList.contains('is-locked')).toBe(true)
    await setCreateLockClock(new Date(season8).toISOString())
    fireEvent.click(within(createCard).getByRole('button', { name: 'Copa Libertadores' }))
    expect(await within(createCard).findByRole('button', { name: 'Copa Sudamericana' })).toBeTruthy()
    expect(within(createCard).queryByRole('button', { name: /Patron perk/ })).toBeNull()
    expect(createCard.classList.contains('is-locked')).toBe(false)
  })

  it.each(['pt', 'en', 'es'] as const)('lets a free host create the 20-club English league in %s', async (lang) => {
    setLang(lang)
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'list_public') return { ok: true, rooms: [], activeRooms: [] }
      if (action === 'create_room') return { ok: false, error: 'test-stop' }
      return { ok: true }
    })
    const onUpsell = vi.fn()
    renderMultiplayer(authValue({ paid: false, displayName: 'Host' }), { onUpsell })

    fireEvent.click(screen.getByRole('button', { name: L('Premier League', 'Premier League', 'Premier League') }))
    expect(screen.getByText(L(
      'Liga completa: 20 clubes. Vagas vazias viram CPU quando o host inicia.',
      'Full league: 20 clubs. Empty seats become CPU when the host starts.',
      'Liga completa: 20 clubes. Los cupos vacíos se vuelven CPU cuando inicia el host.',
    ))).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: new RegExp(L('Criar sala ao vivo', 'Create live room', 'Crear sala en vivo'), 'i') }))

    await waitFor(() => expect(multiplayerMocks.request.mock.calls.some(([action, payload]) =>
      action === 'create_room' &&
      payload.competition === 'english' &&
      payload.capacity === 20,
    )).toBe(true))
    expect(onUpsell).not.toHaveBeenCalled()
  })

  it('keeps 2026 hidden while exposing both historical Brazilian knockout formats', async () => {
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'list_public') return { ok: true, rooms: [], activeRooms: [] }
      if (action === 'create_room') return { ok: false, error: 'test-stop' }
      return { ok: true }
    })

    renderMultiplayer(authValue({ paid: false, displayName: 'Host' }))

    expect(screen.queryByRole('button', { name: '2026' })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Brasileirão' }))

    expect(screen.queryByRole('button', { name: '2026' })).toBeNull()
    expect(screen.getByRole('button', { name: '2002 knockout' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Copa do Brasil' })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '2002 knockout' }))
    fireEvent.click(screen.getByRole('button', { name: /Create live room/i }))

    await waitFor(() => expect(multiplayerMocks.request.mock.calls.some(([action, payload]) =>
      action === 'create_room' &&
      payload.competition === 'brasileirao_knockout' &&
      payload.capacity === 26,
    )).toBe(true))

    fireEvent.click(screen.getByRole('button', { name: 'Copa do Brasil' }))
    fireEvent.click(screen.getByRole('button', { name: /Create live room/i }))

    await waitFor(() => expect(multiplayerMocks.request.mock.calls.some(([action, payload]) =>
      action === 'create_room' &&
      payload.competition === 'copadobrasil' &&
      payload.capacity === 64,
    )).toBe(true))
  })

  it('sends the selected Copa and Brasileirão era variants when creating rooms when BR2026_READY is true', async () => {
    launchFlags.br2026Ready = true
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'list_public') return { ok: true, rooms: [], activeRooms: [] }
      if (action === 'create_room') return { ok: false, error: 'test-stop' }
      return { ok: true }
    })

    renderMultiplayer(authValue({ paid: true, displayName: 'Host' }))

    const editionBlock = screen.getByText('Edition').closest('.mpl-variant')
    expect(editionBlock).not.toBeNull()
    expect(within(editionBlock as HTMLElement).getByRole('button', { name: 'Classic' })).not.toBeNull()
    expect(within(editionBlock as HTMLElement).getByRole('button', { name: '2026' })).not.toBeNull()

    fireEvent.click(screen.getByRole('button', { name: '2026' }))
    fireEvent.click(screen.getByRole('button', { name: /Create live room/i }))

    await waitFor(() => expect(multiplayerMocks.request.mock.calls.some(([action, payload]) =>
      action === 'create_room' &&
      payload.competition === 'worldcup2026' &&
      payload.capacity === 48,
    )).toBe(true))

    fireEvent.click(screen.getByRole('button', { name: 'Brasileirão' }))
    fireEvent.click(screen.getByRole('button', { name: '2026' }))
    fireEvent.click(screen.getByRole('button', { name: /Create live room/i }))

    await waitFor(() => expect(multiplayerMocks.request.mock.calls.some(([action, payload]) =>
      action === 'create_room' &&
      payload.competition === 'brasileirao2026' &&
      payload.capacity === 20,
    )).toBe(true))
  })

  it.each([
    {
      competition: 'champions' as const,
      league: 'champions' as const,
      mode: 'champions' as const,
      capacity: 36,
      roomHeading: /Champions League/,
    },
    {
      competition: 'libertadores' as const,
      league: 'libertadores' as const,
      mode: 'libertadores' as const,
      capacity: 32,
      roomHeading: /Copa Libertadores/,
    },
  ])('lets non-members join $competition rooms by code', async ({ competition, league, mode, capacity, roomHeading }) => {
    const base = liveSnapshot()
    const session = { roomCode: 'ABC123', playerId: 'p2', playerToken: 'token-2' }
    const competitionSnapshot: MultiplayerSnapshot = {
      ...base,
      room: {
        ...base.room,
        status: 'lobby',
        competition,
        league,
        mode,
        capacity,
        current_round: 0,
        live_state: null,
        started_at: null,
      },
    }
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'list_public') return { ok: true, rooms: [], activeRooms: [] }
      if (action === 'join_room') return { ok: true, snapshot: competitionSnapshot, session }
      if (action === 'list_chat') return { ok: true, messages: [] }
      if (action === 'heartbeat') return { ok: true }
      return { ok: true }
    })

    renderMultiplayer(authValue({ paid: false }))
    fireEvent.change(screen.getByLabelText(/Room code/i), { target: { value: 'ABC123' } })
    fireEvent.click(screen.getByRole('button', { name: /Join room/i }))

    expect(await screen.findByText(roomHeading)).toBeTruthy()
    expect(multiplayerMocks.request.mock.calls.some(([action, payload]) =>
      action === 'join_room' &&
      payload.code === 'ABC123',
    )).toBe(true)
    expect(multiplayerMocks.request.mock.calls.some(([action]) => action === 'create_room')).toBe(false)
  })

  it('shows only ADMIN for an admin member Champions lobby seat and renders badges after the name', async () => {
    const base = liveSnapshot()
    const session = { roomCode: 'ABC123', playerId: 'p1', playerToken: 'token-1' }
    const championsSnapshot: MultiplayerSnapshot = {
      ...base,
      room: {
        ...base.room,
        status: 'lobby',
        competition: 'champions',
        league: 'champions',
        mode: 'champions',
        capacity: 36,
        current_round: 0,
        live_state: null,
        started_at: null,
      },
      players: base.players.map((player) => player.id === 'p1'
        ? { ...player, display_name: 'Golden Host', is_member: true, is_admin: true }
        : player),
    }
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'list_public') return { ok: true, rooms: [], activeRooms: [] }
      if (action === 'join_room') return { ok: true, snapshot: championsSnapshot, session }
      if (action === 'list_chat') return { ok: true, messages: [] }
      if (action === 'heartbeat') return { ok: true }
      return { ok: true }
    })

    const { container } = renderMultiplayer(authValue({ paid: true }))
    fireEvent.change(screen.getByLabelText(/Room code/i), { target: { value: 'ABC123' } })
    fireEvent.click(screen.getByRole('button', { name: /Join room/i }))

    expect(await screen.findByText(/Champions League/)).toBeTruthy()
    const memberSeat = container.querySelector('.player-seat.is-member') as HTMLElement | null
    expect(memberSeat).toBeTruthy()
    const nameLine = memberSeat!.querySelector('.seat-name-line')
    const badgeRow = memberSeat!.querySelector('.seat-badge-row')
    const labelChildren = Array.from(memberSeat!.querySelector('.seat-name-label')?.children ?? [])
    expect(labelChildren[0]).toBe(nameLine)
    expect(labelChildren[1]).toBe(badgeRow)
    expect(within(nameLine as HTMLElement).getByText('Golden Host', { selector: '.team-name-copy' })).toBeTruthy()
    expect(within(nameLine as HTMLElement).getByText('✦')).toBeTruthy()
    expect(within(memberSeat!).queryByText('member')).toBeNull()
    expect(within(memberSeat!).getByText('ADMIN')).toBeTruthy()
    expect(within(memberSeat!).getByText('HOST')).toBeTruthy()
    expect(screen.getByText(/CPU seats at start/)).toBeTruthy()
    expect(document.querySelectorAll('.player-seat.empty')).toHaveLength(0)
  })

  it('shows MEMBRO for a member-only Champions lobby seat', async () => {
    const base = liveSnapshot()
    const session = { roomCode: 'ABC123', playerId: 'p2', playerToken: 'token-2' }
    const championsSnapshot: MultiplayerSnapshot = {
      ...base,
      room: {
        ...base.room,
        status: 'lobby',
        competition: 'champions',
        league: 'champions',
        mode: 'champions',
        capacity: 36,
        current_round: 0,
        live_state: null,
        started_at: null,
      },
      players: base.players.map((player) => player.id === 'p2'
        ? { ...player, display_name: 'Golden Rival', is_member: true, is_admin: false }
        : player),
    }
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'list_public') return { ok: true, rooms: [], activeRooms: [] }
      if (action === 'join_room') return { ok: true, snapshot: championsSnapshot, session }
      if (action === 'list_chat') return { ok: true, messages: [] }
      if (action === 'heartbeat') return { ok: true }
      return { ok: true }
    })

    const { container } = renderMultiplayer(authValue({ paid: true, displayName: 'Golden Rival' }))
    fireEvent.change(screen.getByLabelText(/Room code/i), { target: { value: 'ABC123' } })
    fireEvent.click(screen.getByRole('button', { name: /Join room/i }))

    expect(await screen.findByText(/Champions League/)).toBeTruthy()
    const memberSeat = Array.from(container.querySelectorAll<HTMLElement>('.player-seat.is-member')).find((seat) =>
      within(seat).queryByText('Golden Rival', { selector: '.team-name-copy' }),
    )
    expect(memberSeat).toBeTruthy()
    const nameLine = memberSeat!.querySelector('.seat-name-line')
    const badgeRow = memberSeat!.querySelector('.seat-badge-row')
    const labelChildren = Array.from(memberSeat!.querySelector('.seat-name-label')?.children ?? [])
    expect(labelChildren[0]).toBe(nameLine)
    expect(labelChildren[1]).toBe(badgeRow)
    expect(within(memberSeat!).getByText('member')).toBeTruthy()
    expect(within(memberSeat!).queryByText('ADMIN')).toBeNull()
  })

  it.each((['light', 'dark'] as const).flatMap((theme) => (['online', 'offline', 'idle'] as const).map((presence) => [presence, theme] as const)))('keeps every text of an %s seat readable over the scene of each Patrono frame, %s theme', async (presence, theme) => {
    const css = createCssResolver(['../src/index.css', '../src/components/ClubIdentity.css', '../src/screens/GameEditorial.css']
      .map((path) => readFileSync(resolve(__dirname, path), 'utf8')), { width: 390 })
    const base = liveSnapshot()
    const session = { roomCode: 'ABC123', playerId: 'p1', playerToken: 'token-1' }
    const lobby: MultiplayerSnapshot = {
      ...base,
      room: { ...base.room, status: 'lobby', capacity: 8, current_round: 0, live_state: null, started_at: null },
      // The last seat has no club, so it shows its letter in place of the crest.
      players: [...MULTIPLAYER_PATRON_FRAMES, MULTIPLAYER_PATRON_FRAMES[0]].map(({ key }, i, all) => ({
        ...base.players[0],
        id: `p${i + 1}`,
        slot_number: i + 1,
        display_name: `Craque ${i + 1}`,
        last_seen_at: new Date(presence === 'offline' ? Date.now() - 3_600_000 : Date.now()).toISOString(),
        presence_idle: presence === 'idle',
        is_member: true,
        is_patron: true,
        // Every badge a Patrono frame can carry: PATRONO, ADMIN on the third seat, HOST on the first.
        is_admin: i === 2,
        draft_status: i % 2 ? 'confirmed' : 'drafting',
        equipped_frame_key: key,
        club_identity: i === all.length - 1 ? undefined : { ...DEFAULT_CLUB_IDENTITY, clubName: 'Vila Nova', featuredMedalKey: 'v3_champion' },
      })),
    }
    setLang('pt')
    multiplayerMocks.sessions.set('ABC123', session)
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'join_room') return { ok: true, snapshot: lobby, session }
      if (action === 'list_chat') return { ok: true, messages: [] }
      if (action === 'heartbeat') return { ok: true }
      return { ok: true, rooms: [], activeRooms: [] }
    })
    document.documentElement.dataset.theme = theme
    try {
      const { container } = renderMultiplayer(authValue({ paid: true, displayName: 'Craque 1' }), { initialCode: 'ABC123' })
      await screen.findByText('Craque 7', { selector: '.player-seat .team-name-copy' })
      const seats = [...container.querySelectorAll('.player-seat.is-patron-frame')]
      expect(seats).toHaveLength(MULTIPLAYER_PATRON_FRAMES.length + 1)
      expect([...container.querySelectorAll('.player-seat.is-patron-frame .seat-badge-row > *')].map((badge) => badge.textContent))
        .toEqual(['PATRONO', 'HOST', 'PATRONO', 'ADMIN', 'PATRONO', 'PATRONO', 'PATRONO', 'PATRONO'])
      for (const seat of seats) {
        expect([...seat.classList].filter((name) => name === 'is-offline' || name === 'is-idle')).toEqual(presence === 'online' ? [] : [`is-${presence}`])
        const texts = [...seat.querySelectorAll('.seat-num, .seat-club-primary, .team-name-copy, .member-flourish, .club-player-title, .club-featured-medal, .seat-status')]
        expect(texts).toHaveLength(seat === seats.at(-1) ? 4 : 6)
        for (const text of texts) {
          const plate = [...seat.children].find((child) => child.contains(text))!
          // The scene moves behind the plate: white is the brightest it can get.
          expect(textContrast(css, text, { r: 255, g: 255, b: 255, a: 1 }, plate), `${seat.className} ${text.className}`).toBeGreaterThanOrEqual(4.5)
          // Its glints pass in front of anything that is not raised above them.
          expect(css.winners(plate).get('position')?.value).toBe('relative')
          expect(css.winners(plate).get('z-index')?.value).toBe('1')
        }
        // An online badge keeps the colors it has on every screen. A faded one has to stay readable.
        for (const badge of presence === 'online' ? [] : seat.querySelectorAll('.seat-badge-row > *')) {
          const plate = [...seat.children].find((child) => child.contains(badge))!
          expect(textContrast(css, badge, { r: 255, g: 255, b: 255, a: 1 }, plate), `${seat.className} ${badge.className}`).toBeGreaterThanOrEqual(4.5)
          if (badge.matches('.is-patron')) expect(css.winners(badge).get('text-shadow')?.value).toBe('none')
        }
        // The tight pink glow of the name is almost as light as its letters.
        expect(css.winners(seat).get('--patron-name-glow')?.value).toBe('0 0 0 transparent')
        // A faded seat has no room for the wide one either.
        expect(css.winners(seat).get('--patron-name-halo')?.value).toBe(presence === 'online' ? undefined : '0 0 0 transparent')
        if (presence !== 'online') expect(css.winners(seat.querySelector('.member-flourish')!).get('text-shadow')?.value).toBe('none')
      }
    } finally {
      delete document.documentElement.dataset.theme
    }
  })

  it('marks the seat name and the club name as Portuguese in every UI language, and not the badges', async () => {
    // GameEditorial.css hyphenates the seat name: at 360px "Fluminense" and "Associação" are wider than
    // the name column (QA t_7130f0ae). The name is the player's own text, so its hyphenation dictionary is
    // Portuguese in an English or Spanish UI too: in English, Chrome hyphenates no word that starts with a
    // capital, and Safari lets long words with few English break points run past the seal. The badges keep
    // <html lang>.
    const base = liveSnapshot()
    const session = { roomCode: 'ABC123', playerId: 'p1', playerToken: 'token-1' }
    const lobby: MultiplayerSnapshot = {
      ...base,
      room: { ...base.room, status: 'lobby', current_round: 0, live_state: null, started_at: null },
      players: base.players.map((player) => player.id === 'p1'
        ? { ...player, display_name: 'Fluminense Football Club RJ', is_member: true }
        : player.id === 'p2'
          ? { ...player, club_identity: { ...DEFAULT_CLUB_IDENTITY, clubName: 'Associação Atlética Ponte Preta' } }
          : player),
    }
    for (const lang of ['en', 'pt', 'es'] as const) {
      setLang(lang)
      multiplayerMocks.sessions.set('ABC123', session)
      multiplayerMocks.request.mockImplementation(async (action: string) => {
        if (action === 'join_room') return { ok: true, snapshot: lobby, session }
        if (action === 'list_chat') return { ok: true, messages: [] }
        if (action === 'heartbeat') return { ok: true }
        return { ok: true, rooms: [], activeRooms: [] }
      })
      const view = renderMultiplayer(authValue({ paid: true, displayName: 'Fluminense Football Club RJ' }), { initialCode: 'ABC123' })

      const name = await screen.findByText('Fluminense Football Club RJ', { selector: '.player-seat .team-name-copy' })
      expect(document.documentElement.lang).toBe(lang === 'pt' ? 'pt-BR' : lang)
      expect(name.getAttribute('lang'), lang).toBe('pt-BR')
      const badges = name.closest('.player-seat')!.querySelector('.seat-badge-row')!
      expect(badges.textContent, lang).toContain('HOST')
      expect(badges.closest('[lang]'), lang).toBe(document.documentElement)
      const club = await screen.findByText('Associação Atlética Ponte Preta', { selector: '.player-seat .seat-club-primary' })
      expect(club.getAttribute('lang'), lang).toBe('pt-BR')
      expect(club.closest('.player-seat')!.querySelector('.team-name-copy')!.getAttribute('lang'), lang).toBe('pt-BR')
      view.unmount()
      multiplayerMocks.request.mockReset()
      multiplayerMocks.sessions.clear()
    }
  })

  it('renders the seat list where the seat CSS expects it in every room state', async () => {
    // tests/seat-seal-margin.test.ts builds a seat in these places. In the waiting room the panel sits in
    // the room's layout. In the draft and once the room plays (ready, live, finished: .is-playing) it sits
    // right under the screen, where index.css narrows the room's panels by 24px up to 640px; GameEditorial.css
    // takes the box and that gutter off the seat list up to 700px, so a seat is as wide as in the waiting
    // room and its name keeps the room the margin before the seal takes (QA t_c7b4b1de).
    const base = liveSnapshot()
    const session = { roomCode: 'ABC123', playerId: 'p1', playerToken: 'token-1' }
    const lobbyRoom = { ...base.room, status: 'lobby' as const, current_round: 0, live_state: null, started_at: null }
    const rooms: [string, MultiplayerSnapshot, string[]][] = [
      ['lobby', { ...base, room: lobbyRoom }, ['multiplayer-screen room-edition is-waiting', 'room-waiting-layout', 'room-waiting-main']],
      ['drafting', draftingSnapshotWithConfirmedRoster(), ['multiplayer-screen room-edition']],
      ['ready', readySnapshotWithConfirmedRoster(), ['multiplayer-screen room-edition is-playing']],
      ['live', base, ['multiplayer-screen room-edition is-playing']],
      ['finished', { ...base, room: { ...base.room, status: 'finished' } }, ['multiplayer-screen room-edition is-playing']],
    ]
    for (const [status, room, outside] of rooms) {
      const snapshot: MultiplayerSnapshot = {
        ...room,
        players: room.players.map((player) => player.id === 'p2' ? { ...player, equipped_frame_key: 'v3_champion' } : player),
      }
      multiplayerMocks.sessions.set('ABC123', session)
      multiplayerMocks.request.mockImplementation(async (action: string) => {
        if (action === 'join_room') return { ok: true, snapshot, session }
        if (action === 'list_chat') return { ok: true, messages: [] }
        if (action === 'heartbeat') return { ok: true }
        return { ok: true, rooms: [], activeRooms: [] }
      })
      const view = renderMultiplayer(authValue({ displayName: 'Host' }), { initialCode: 'ABC123' })

      const name = await screen.findByText('Rival', { selector: '.player-seat .team-name-copy' })
      const seat = name.closest('.player-seat')!
      expect(seat.classList.contains('has-equipped-frame'), status).toBe(true)
      const panel = seat.parentElement!.parentElement!
      expect([seat.parentElement!.className, panel.className], status).toEqual(['player-grid', 'paper-panel player-list-panel'])
      const ancestors: string[] = []
      for (let node = panel.parentElement; node; node = node.parentElement) {
        ancestors.unshift(node.className)
        if (node.classList.contains('multiplayer-screen')) break
      }
      expect(ancestors, status).toEqual(outside)
      view.unmount()
      multiplayerMocks.request.mockReset()
      multiplayerMocks.sessions.clear()
    }
  })

  it('renders watch entry points for active public rooms and starts spectating without a seat', async () => {
    const gtag = vi.fn()
    ;(window as unknown as { gtag?: typeof gtag }).gtag = gtag
    const snapshot = liveSnapshot({
      room: {
        ...liveSnapshot().room,
        visibility: 'public',
      },
    })
    const summary = publicSummary(snapshot)
    const getRoom = deferred<{ ok: true; snapshot: MultiplayerSnapshot }>()
    multiplayerMocks.request.mockImplementation(async (action: string, payload?: Record<string, unknown>) => {
      if (action === 'list_public') return { ok: true, rooms: [], activeRooms: [summary] }
      if (action === 'get_room' && payload?.code === 'ABC123') return getRoom.promise
      if (action === 'list_chat') return { ok: true, messages: [] }
      return { ok: true }
    })

    renderMultiplayer(authValue({ paid: true }))

    const watchButton = await screen.findByRole('button', { name: /Watch/i })
    fireEvent.click(watchButton)
    const pendingButton = await screen.findByRole('button', { name: /joining\.\.\./i }) as HTMLButtonElement

    expect(pendingButton.disabled).toBe(true)
    fireEvent.click(pendingButton)
    expect(multiplayerMocks.request.mock.calls.filter(([action]) => action === 'get_room')).toHaveLength(1)

    await act(async () => {
      getRoom.resolve({ ok: true, snapshot })
      await getRoom.promise
    })

    expect(await screen.findByRole('heading', { name: /World Cup · Classic/ })).toBeTruthy()
    expect(screen.getAllByText(/watching without taking a seat/i).length).toBeGreaterThan(0)
    expect(screen.getByRole('heading', { name: /Room broadcast/i })).toBeTruthy()
    expect(multiplayerMocks.request.mock.calls.some(([action]) => action === 'join_room')).toBe(false)
    await waitFor(() => expect(multiplayerMocks.request.mock.calls.some(([action, payload]) =>
      action === 'list_chat' &&
      !!payload &&
      payload?.code === 'ABC123' &&
      !('playerId' in payload) &&
      !('playerToken' in payload),
    )).toBe(true))
    expect(gtag).toHaveBeenCalledWith('event', 'spectate_started', expect.objectContaining({
      surface: 'public_list',
      room_status: 'live',
      competition: 'worldcup',
    }))
  })

  it('keeps member-room board hooks, badges, and host stars in both lobby columns', async () => {
    const active = liveSnapshot({
      room: {
        ...liveSnapshot().room,
        visibility: 'public',
        settings: { memberRoom: true, encyclopedia: true },
      },
    })
    active.players = active.players.map((player) => player.id === active.room.host_player_id
      ? { ...player, is_member: true }
      : player)
    const open: MultiplayerSnapshot = {
      ...active,
      room: {
        ...active.room,
        id: 'room-open',
        code: 'OPEN38',
        status: 'lobby',
        live_state: null,
        started_at: null,
      },
    }
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'list_public') return { ok: true, rooms: [publicSummary(open)], activeRooms: [publicSummary(active)] }
      return { ok: true }
    })

    const { container } = renderMultiplayer(authValue({ paid: true, displayName: 'Host' }))

    expect(await screen.findByRole('heading', { name: /Open rooms — join now/i })).toBeTruthy()
    expect(screen.getByRole('heading', { name: /In progress — watch live/i })).toBeTruthy()
    await waitFor(() => expect(container.querySelectorAll('.mpl-room.member-host-public')).toHaveLength(2))
    expect(container.querySelectorAll('.member-room-star')).toHaveLength(2)
    expect(container.querySelectorAll('.encyclopedia-room-badge')).toHaveLength(2)
    expect(screen.getAllByText('member room')).toHaveLength(2)
  })

  it('shows equipped frames on player cards, tunes only member frames, and links the owner frame picker', async () => {
    const base = liveSnapshot()
    const snapshot: MultiplayerSnapshot = {
      ...base,
      room: {
        ...base.room,
        status: 'lobby',
        current_round: 0,
        live_state: null,
        started_at: null,
        settings: { encyclopedia: true },
      },
      players: base.players.map((player) => player.id === 'p1'
        ? { ...player, is_member: false, equipped_frame_key: 'v3_fourth_place' }
        : player.id === 'p2'
          ? { ...player, is_member: true, equipped_frame_key: 'v3_fourth_place' }
          : { ...player, is_member: true, equipped_frame_key: 'member' }),
    }
    const session = { roomCode: 'ABC123', playerId: 'p1', playerToken: 'token-1' }
    const onMedals = vi.fn()
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'join_room') return { ok: true, snapshot, session }
      if (action === 'list_chat') return { ok: true, messages: [] }
      if (action === 'heartbeat') return { ok: true }
      return { ok: true, rooms: [], activeRooms: [] }
    })

    const { container } = renderMultiplayer(authValue({ displayName: 'Host' }), { onMedals })
    fireEvent.change(screen.getByLabelText(/Room code/i), { target: { value: 'ABC123' } })
    fireEvent.click(screen.getByRole('button', { name: /Join room/i }))

    expect(await screen.findByRole('heading', { name: /World Cup · Classic/ })).toBeTruthy()
    expect(container.querySelector('.room-panel h2 .encyclopedia-room-badge')).toBeTruthy()

    const ownSeat = container.querySelector<HTMLElement>('.player-seat.is-me')!
    expect(ownSeat.classList.contains('is-fourth-place-frame')).toBe(true)
    expect(ownSeat.classList.contains('is-member-tuned')).toBe(false)
    expect(within(ownSeat).getByRole('img', { name: 'Classic Era fourth place' })).toBeTruthy()
    fireEvent.click(within(ownSeat).getByRole('button', { name: 'Change frame' }))
    expect(onMedals).toHaveBeenCalledOnce()

    const rivalSeat = Array.from(container.querySelectorAll<HTMLElement>('.player-seat')).find((seat) =>
      seat.textContent?.includes('Rival'),
    )!
    expect(rivalSeat.classList.contains('is-fourth-place-frame')).toBe(true)
    expect(rivalSeat.classList.contains('is-member-tuned')).toBe(true)

    const memberSeat = Array.from(container.querySelectorAll<HTMLElement>('.player-seat')).find((seat) =>
      seat.textContent?.includes('Lia'),
    )!
    expect(memberSeat.classList.contains('is-member-frame')).toBe(true)
    expect(memberSeat.classList.contains('is-member-tuned')).toBe(true)
  })

  it('shows only your own confirmed roster while another room draft is incomplete', async () => {
    const snapshot = draftingSnapshotWithConfirmedRoster()
    const session = { roomCode: 'ABC123', playerId: 'p1', playerToken: 'token-1' }
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'join_room') return { ok: true, snapshot, session }
      if (action === 'list_chat') return { ok: true, messages: [] }
      if (action === 'heartbeat') return { ok: true }
      return { ok: true, rooms: [], activeRooms: [] }
    })

    renderMultiplayer(authValue({ displayName: 'Host' }))
    fireEvent.change(screen.getByLabelText(/Room code/i), { target: { value: 'ABC123' } })
    fireEvent.click(screen.getByRole('button', { name: /Join room/i }))

    expect(await screen.findByRole('heading', { name: /World Cup · Classic/ })).toBeTruthy()
    const note = screen.getByText("Other players' lineups become available once everyone finishes the draft.")
    const panel = note.closest('.multiplayer-roster-panel') as HTMLElement | null
    expect(panel).toBeTruthy()
    expect(within(panel!).getByRole('heading', { name: 'Your roster' })).toBeTruthy()
    expect(within(panel!).getByText('Future Striker')).toBeTruthy()
    expect(panel!.querySelectorAll('.multiplayer-roster-list li')).toHaveLength(11)
    expect(panel!.querySelectorAll('.roster-overall')).toHaveLength(11)
    expect(panel!.querySelector('.multiplayer-roster-meta')?.textContent).toMatch(/avg\s+\d/i)
    expect(within(panel!).queryByLabelText(/View roster/i)).toBeNull()
    expect(within(panel!).queryByText('Rival')).toBeNull()
  })

  it('keeps confirmed-roster overall values hidden for every player in an Encyclopedia room', async () => {
    const base = draftingSnapshotWithConfirmedRoster()
    const snapshot: MultiplayerSnapshot = {
      ...base,
      room: {
        ...base.room,
        settings: { ...base.room.settings, encyclopedia: true },
      },
    }
    const session = { roomCode: 'ABC123', playerId: 'p1', playerToken: 'token-1' }
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'join_room') return { ok: true, snapshot, session }
      if (action === 'list_chat') return { ok: true, messages: [] }
      if (action === 'heartbeat') return { ok: true }
      return { ok: true, rooms: [], activeRooms: [] }
    })

    const { container } = renderMultiplayer(authValue({ displayName: 'Host' }))
    fireEvent.change(screen.getByLabelText(/Room code/i), { target: { value: 'ABC123' } })
    fireEvent.click(screen.getByRole('button', { name: /Join room/i }))

    expect(await screen.findByRole('heading', { name: /World Cup · Classic/ })).toBeTruthy()
    expect(container.querySelector('.encyclopedia-room-badge')?.textContent).toContain('Encyclopedia')
    const panel = screen.getByText("Other players' lineups become available once everyone finishes the draft.")
      .closest('.multiplayer-roster-panel') as HTMLElement | null
    expect(panel).toBeTruthy()
    expect(within(panel!).getByText('Future Striker')).toBeTruthy()
    expect(panel!.querySelector('.multiplayer-roster-meta')?.textContent).not.toMatch(/avg\s+\d/i)
    expect(panel!.querySelector('.roster-overall')).toBeNull()
    expect(container.querySelector('.draft-board .sticker-overall')).toBeNull()
  })

  it('shows the draft notice instead of redacted rosters while you are still drafting', async () => {
    const base = draftingSnapshotWithConfirmedRoster()
    const snapshot: MultiplayerSnapshot = {
      ...base,
      players: base.players.map((player) => player.id === 'p1'
        ? { ...player, draft_status: 'drafting' as const, picks_count: 4, average: null, xi: null, confirmed_at: null }
        : player.id === 'p2'
          ? { ...player, average: null, xi: null }
          : player),
    }
    const session = { roomCode: 'ABC123', playerId: 'p1', playerToken: 'token-1' }
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'join_room') return { ok: true, snapshot, session }
      if (action === 'list_chat') return { ok: true, messages: [] }
      if (action === 'heartbeat') return { ok: true }
      return { ok: true, rooms: [], activeRooms: [] }
    })

    renderMultiplayer(authValue({ displayName: 'Host' }))
    fireEvent.change(screen.getByLabelText(/Room code/i), { target: { value: 'ABC123' } })
    fireEvent.click(screen.getByRole('button', { name: /Join room/i }))

    expect(await screen.findByRole('heading', { name: /World Cup · Classic/ })).toBeTruthy()
    const panel = screen.getByText('squad revealed after the draft').closest('.multiplayer-roster-panel') as HTMLElement | null
    expect(panel).toBeTruthy()
    expect(panel!.querySelector('.multiplayer-roster-list')).toBeNull()
    expect(within(panel!).queryByText(/Formation/i)).toBeNull()
  })

  it('hides confirmed player rosters from spectators while the room is drafting', async () => {
    const snapshot = draftingSnapshotWithConfirmedRoster()
    multiplayerMocks.request.mockImplementation(async (action: string, payload?: Record<string, unknown>) => {
      if (action === 'join_room') return { ok: false, error: 'room-already-started' }
      if (action === 'get_room' && payload?.code === 'ABC123') return { ok: true, snapshot }
      if (action === 'list_chat') return { ok: true, messages: [] }
      return { ok: true, rooms: [], activeRooms: [] }
    })

    renderMultiplayer(authValue({ paid: true }))
    fireEvent.change(screen.getByLabelText(/Room code/i), { target: { value: 'ABC123' } })
    fireEvent.click(screen.getByRole('button', { name: /Join room/i }))

    expect((await screen.findAllByText(/The room has already started/i)).length).toBeGreaterThan(0)
    fireEvent.click(screen.getByRole('button', { name: /Watch/i }))

    expect(await screen.findByRole('heading', { name: /World Cup · Classic/ })).toBeTruthy()
    const panel = screen.getByText('squad revealed after the draft').closest('.multiplayer-roster-panel') as HTMLElement | null
    expect(panel).toBeTruthy()
    expect(within(panel!).queryByText('Future Striker')).toBeNull()
  })

  it('reveals player rosters after the multiplayer draft is complete', async () => {
    const snapshot = readySnapshotWithConfirmedRoster()
    const session = { roomCode: 'ABC123', playerId: 'p1', playerToken: 'token-1' }
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'join_room') return { ok: true, snapshot, session }
      if (action === 'list_chat') return { ok: true, messages: [] }
      if (action === 'heartbeat') return { ok: true }
      return { ok: true, rooms: [], activeRooms: [] }
    })

    renderMultiplayer(authValue({ displayName: 'Host' }))
    fireEvent.change(screen.getByLabelText(/Room code/i), { target: { value: 'ABC123' } })
    fireEvent.click(screen.getByRole('button', { name: /Join room/i }))

    expect(await screen.findByRole('heading', { name: /World Cup · Classic/ })).toBeTruthy()
    expect(screen.queryByText('squad revealed after the draft')).toBeNull()
    expect(screen.queryByText(/lineups become available once everyone finishes the draft/i)).toBeNull()
    expect(screen.getByText('Future Striker')).toBeTruthy()
    expect(screen.getByText(/Formation/)).toBeTruthy()
  })

  it('lays out the live room as a magazine grid and switches the room ranking to assists', async () => {
    const base = liveSnapshot()
    const fourthPlayer = {
      ...base.players[2]!,
      id: 'p4',
      slot_number: 4,
      display_name: 'Duda',
    }
    const keyedPlayers = [...base.players, fourthPlayer].map((player, index) => ({
      ...player,
      user_key: String(index + 1).repeat(64),
    }))
    const table = keyedPlayers.map((player, index) => ({
      playerId: player.id,
      played: 3,
      w: index === 0 ? 3 : 1,
      d: index === 0 ? 0 : 1,
      l: index === 0 ? 0 : 1,
      gf: 8 - index,
      ga: index,
      pts: index === 0 ? 9 : 4,
    }))
    const snapshot: MultiplayerSnapshot = {
      ...base,
      room: {
        ...base.room,
        competition: 'brasileirao',
        league: 'brasileirao',
        mode: 'roundRobin',
        live_state: {
          ...base.room.live_state!,
          createdAt: new Date(Date.now() - 3_600_000).toISOString(),
          readyPlayerIds: ['p1'],
          table,
          scorers: [
            { playerId: 'p1', playerName: 'Host', scorer: 'Golden Boot', goals: 5 },
          ],
          assists: [
            { playerId: 'p2', playerName: 'Rival', scorer: 'Second Creator', assists: 1 },
            { playerId: 'p1', playerName: 'Host', scorer: 'Creative Mid', assists: 3 },
          ],
        },
      },
      players: keyedPlayers,
    }
    const session = { roomCode: 'ABC123', playerId: 'p1', playerToken: 'token-1' }
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'join_room') return { ok: true, snapshot, session }
      if (action === 'list_chat') return { ok: true, messages: [] }
      if (action === 'heartbeat') return { ok: true }
      return { ok: true, rooms: [], activeRooms: [] }
    })

    const { container } = renderMultiplayer(authValue({ displayName: 'Host' }))
    fireEvent.change(screen.getByLabelText(/Room code/i), { target: { value: 'ABC123' } })
    fireEvent.click(screen.getByRole('button', { name: /Join room/i }))

    expect(await screen.findByText(/Brasileirão · Classic/)).toBeTruthy()
    const grid = container.querySelector('.multiplayer-room-grid') as HTMLElement | null
    const main = grid?.querySelector(':scope > .multiplayer-room-main') as HTMLElement | null
    const side = grid?.querySelector('.multiplayer-room-side') as HTMLElement | null
    expect(grid).toBeTruthy()
    expect(main?.querySelector('.live-panel')).toBeTruthy()
    expect(grid?.querySelector('#room-panel-roster')?.getAttribute('hidden')).toBe('')
    expect(grid?.querySelector('#room-panel-ranking')?.getAttribute('hidden')).toBe('')
    expect(side?.querySelector('.multiplayer-season-side')).toBeTruthy()
    expect(side?.querySelector('.multiplayer-next-round-panel')).toBeTruthy()
    expect(side?.querySelectorAll('.multiplayer-next-round-fixtures .live-ticker-row')).toHaveLength(2)
    const headToHeadButton = within(side!).getByRole('button', { name: 'View head-to-head' })
    fireEvent.click(headToHeadButton)
    expect((await within(side!).findByRole('button', { name: 'Hide head-to-head' })).getAttribute('aria-expanded')).toBe('true')
    const playersPanel = container.querySelector('.player-list-panel')
    expect(grid!.compareDocumentPosition(playersPanel!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

    fireEvent.click(screen.getByRole('tab', { name: 'Goals and assists' }))
    expect(grid?.querySelector('#room-panel-table')?.getAttribute('hidden')).toBe('')
    fireEvent.keyDown(screen.getByRole('tab', { name: 'Goals and assists' }), { key: 'ArrowLeft' })
    expect(screen.getByRole('tab', { name: 'Squads' }).getAttribute('aria-selected')).toBe('true')
    expect(grid?.querySelector('#room-panel-roster')?.hasAttribute('hidden')).toBe(false)
    fireEvent.click(screen.getByRole('tab', { name: 'Goals and assists' }))
    const ranking = grid!.querySelector('.multiplayer-room-ranking') as HTMLElement
    expect(within(ranking).getByRole('heading', { name: 'Room ranking' })).toBeTruthy()
    expect(ranking.textContent).toContain('Golden Boot')
    fireEvent.click(within(ranking).getByRole('tab', { name: 'Assists' }))
    expect(within(ranking).getByRole('tab', { name: 'Assists' }).getAttribute('aria-selected')).toBe('true')
    expect(within(ranking).getByRole('columnheader', { name: 'Player (owner)' })).toBeTruthy()
    expect(within(ranking).getByRole('columnheader', { name: 'Assists' })).toBeTruthy()
    const assistRows = ranking.querySelectorAll('tbody tr')
    expect(assistRows[0]?.textContent).toContain('Creative Mid')
    expect(assistRows[0]?.textContent).toContain('Host')
    expect(assistRows[0]?.textContent).toContain('3')
  })

  it('shows the Brasileirão 2002 league table and its top-8 cutoff before the knockout stage', async () => {
    const base = liveSnapshot()
    const table = base.players.map((player, index) => ({
      playerId: player.id,
      played: 3,
      w: 2 - Math.min(index, 1),
      d: index === 1 ? 1 : 0,
      l: index,
      gf: 6 - index,
      ga: index,
      pts: 6 - index,
    }))
    const snapshot: MultiplayerSnapshot = {
      ...base,
      room: {
        ...base.room,
        competition: 'brasileirao_knockout',
        league: 'brasileirao',
        mode: 'knockout2002',
        capacity: 26,
        current_round: 3,
        live_state: {
          ...base.room.live_state!,
          label: 'Rodada 4',
          phase: 'league',
          createdAt: new Date(Date.now() - 3_600_000).toISOString(),
          table,
        },
      },
    }
    const session = { roomCode: 'ABC123', playerId: 'p1', playerToken: 'token-1' }
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'join_room') return { ok: true, snapshot, session }
      if (action === 'list_chat') return { ok: true, messages: [] }
      if (action === 'heartbeat') return { ok: true }
      return { ok: true, rooms: [], activeRooms: [] }
    })

    const { container } = renderMultiplayer(authValue({ displayName: 'Host' }))
    fireEvent.change(screen.getByLabelText(/Room code/i), { target: { value: 'ABC123' } })
    fireEvent.click(screen.getByRole('button', { name: /Join room/i }))

    expect(await screen.findByRole('heading', { name: 'Brasileirão · Mata-Mata' })).toBeTruthy()
    const standings = container.querySelector('.multiplayer-standings-box') as HTMLElement | null
    expect(standings).toBeTruthy()
    expect(within(standings!).getByRole('heading', { name: 'Table' })).toBeTruthy()
    expect(within(standings!).getByText('The top 8 advance to the knockout stage.')).toBeTruthy()
    expect(standings!.querySelectorAll('tbody tr.g8')).toHaveLength(3)
    expect(within(standings!).getByText('Host')).toBeTruthy()
  })

  it('shows the league-phase table and the single-match bracket note of a Champions 16 Weekend room', async () => {
    const base = liveSnapshot()
    const table = base.players.map((player, index) => ({ playerId: player.id, played: 6, w: 4 - index, d: index, l: 2, gf: 9 - index, ga: 5, pts: 12 - 2 * index }))
    const fixture = { ...base.room.live_state!.fixtures[0], homeGoals: 1, awayGoals: 1, regularHomeGoals: 1, regularAwayGoals: 1, penaltyHomeGoals: 4, penaltyAwayGoals: 2, winnerPlayerId: 'p1' }
    const snapshot: MultiplayerSnapshot = {
      ...base,
      room: {
        ...base.room,
        competition: 'weekend',
        league: 'brasileirao',
        mode: 'copadobrasil',
        visibility: 'public',
        capacity: 16,
        current_round: 7,
        host_player_id: null,
        settings: { weekendEventId: 'weekend-001', weekendRotation: 1, draftKind: 'classic', pool: 'clubs', format: 'champions16' },
        live_state: {
          ...base.room.live_state!,
          roundNumber: 7,
          label: 'play-off',
          phase: 'knockout',
          createdAt: new Date(Date.now() - 3_600_000).toISOString(),
          fixtures: [fixture],
          table,
          bracket: [{ label: 'play-off', fixtures: [fixture] }],
        },
      },
    }
    const session = { roomCode: 'ABC123', playerId: 'p1', playerToken: 'token-1' }
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'join_room') return { ok: true, snapshot, session }
      if (action === 'list_chat') return { ok: true, messages: [] }
      if (action === 'heartbeat') return { ok: true }
      return { ok: true, rooms: [], activeRooms: [] }
    })

    const { container } = renderMultiplayer(authValue({ displayName: 'Host' }))
    fireEvent.change(screen.getByLabelText(/Room code/i), { target: { value: 'ABC123' } })
    fireEvent.click(screen.getByRole('button', { name: /Join room/i }))

    expect(await screen.findByRole('heading', { name: 'Weekend League' })).toBeTruthy()
    const standings = container.querySelector('.multiplayer-standings-box') as HTMLElement | null
    expect(standings).toBeTruthy()
    expect(within(standings!).getByRole('heading', { name: 'League phase' })).toBeTruthy()
    expect(within(standings!).getByText('1st to 4th reach the quarter-finals; 5th to 12th play the play-off; 13th to 16th are out.')).toBeTruthy()
    expect(standings!.querySelectorAll('tbody tr.g8')).toHaveLength(3)
    expect(container.textContent).toContain('Knockout: one match per tie, the final included. A draw goes straight to penalties.')
    expect(container.textContent).not.toContain('two legs')
  })

  it('keeps the assists tab available for legacy rooms without assists data', async () => {
    const base = liveSnapshot()
    const snapshot: MultiplayerSnapshot = {
      ...base,
      room: {
        ...base.room,
        live_state: {
          ...base.room.live_state!,
          createdAt: new Date(Date.now() - 3_600_000).toISOString(),
          readyPlayerIds: ['p1'],
          assists: undefined,
        },
      },
    }
    const session = { roomCode: 'ABC123', playerId: 'p1', playerToken: 'token-1' }
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'join_room') return { ok: true, snapshot, session }
      if (action === 'list_chat') return { ok: true, messages: [] }
      if (action === 'heartbeat') return { ok: true }
      return { ok: true, rooms: [], activeRooms: [] }
    })

    const { container } = renderMultiplayer(authValue({ displayName: 'Host' }))
    fireEvent.change(screen.getByLabelText(/Room code/i), { target: { value: 'ABC123' } })
    fireEvent.click(screen.getByRole('button', { name: /Join room/i }))

    await screen.findByRole('heading', { name: /World Cup · Classic/ })
    fireEvent.click(screen.getByRole('tab', { name: 'Goals and assists' }))
    const ranking = container.querySelector('.multiplayer-room-ranking') as HTMLElement
    fireEvent.click(within(ranking).getByRole('tab', { name: 'Assists' }))
    expect(within(ranking).getByText('No assists recorded yet.')).toBeTruthy()
  })

  it('persists the host speed toggle as a room setting and starts the round fast within the deadline', async () => {
    const base = readySnapshotWithConfirmedRoster()
    // Brasileirão pairing with two confirmed seats keeps the next round startable, and a fresh
    // updated_at keeps the manual start inside the round-start deadline (no auto-start racing).
    const snapshot: MultiplayerSnapshot = {
      ...base,
      room: {
        ...base.room,
        competition: 'brasileirao',
        league: 'brasileirao',
        mode: 'roundRobin',
        updated_at: new Date().toISOString(),
      },
      players: base.players.slice(0, 2),
    }
    const fastSnapshot: MultiplayerSnapshot = {
      ...snapshot,
      room: {
        ...snapshot.room,
        settings: { roundSpeed: 'fast' },
        updated_at: new Date().toISOString(),
      },
    }
    const session = { roomCode: 'ABC123', playerId: 'p1', playerToken: 'token-1' }
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'join_room') return { ok: true, snapshot, session }
      if (action === 'set_speed') return { ok: true, snapshot: fastSnapshot }
      if (action === 'start_live_round') return { ok: false, error: 'test-stop' }
      if (action === 'list_chat') return { ok: true, messages: [] }
      if (action === 'heartbeat') return { ok: true }
      return { ok: true, rooms: [], activeRooms: [] }
    })

    renderMultiplayer(authValue({ displayName: 'Host' }))
    fireEvent.change(screen.getByLabelText(/Room code/i), { target: { value: 'ABC123' } })
    fireEvent.click(screen.getByRole('button', { name: /Join room/i }))
    expect(await screen.findByText(/Brasileirão · Classic/)).toBeTruthy()

    // The host toggle persists immediately, before any round start request exists.
    fireEvent.click(screen.getByRole('button', { name: /⚡ fast/i }))
    await waitFor(() => expect(multiplayerMocks.request.mock.calls.some(([action, payload]) =>
      action === 'set_speed' && payload.speed === 'fast' && payload.playerId === 'p1',
    )).toBe(true))

    // The toggle reflects the room setting from the snapshot (source of truth for every seat).
    await waitFor(() => expect(screen.getByRole('button', { name: /⚡ fast/i }).className).toContain('active'))

    // Manual start inside the deadline submits the chosen speed as the host.
    fireEvent.click(screen.getByRole('button', { name: /Start Round 1/i }))
    await waitFor(() => expect(multiplayerMocks.request.mock.calls.some(([action, payload]) =>
      action === 'start_live_round' && payload.speed === 'fast',
    )).toBe(true))
  })

  it('localizes CPU squad names through display_names and keeps legacy snapshots untouched', async () => {
    setLang('pt')
    const base = liveSnapshot()
    const snapshot: MultiplayerSnapshot = {
      ...base,
      room: {
        ...base.room,
        live_state: {
          ...base.room.live_state!,
          fixtures: [{
            ...base.room.live_state!.fixtures[0],
            awayName: 'Germany 1990',
          }],
        },
      },
      players: base.players.map((player) => player.id === 'p2'
        ? {
            ...player,
            is_cpu: true,
            display_name: 'Germany 1990',
            display_names: { pt: 'Alemanha 1990', en: 'Germany 1990', es: 'Alemania 1990' },
          }
        : player.id === 'p3'
          ? { ...player, is_cpu: true, display_name: 'Italy 1982' }
          : player),
    }
    const session = { roomCode: 'ABC123', playerId: 'p1', playerToken: 'token-1' }
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'join_room') return { ok: true, snapshot, session }
      if (action === 'list_chat') return { ok: true, messages: [] }
      if (action === 'heartbeat') return { ok: true }
      return { ok: true, rooms: [], activeRooms: [] }
    })

    renderMultiplayer(authValue({ displayName: 'Host' }))
    fireEvent.change(screen.getByLabelText(/Código da sala/i), { target: { value: 'ABC123' } })
    fireEvent.click(screen.getByRole('button', { name: /Entrar na sala/i }))

    expect(await screen.findByText(/ABC123/)).toBeTruthy()
    // CPU seat + live fixture render the PT title from display_names, never the canonical string.
    expect(screen.getAllByText('Alemanha 1990').length).toBeGreaterThan(0)
    expect(screen.queryByText('Germany 1990')).toBeNull()
    // A CPU from an old room (no display_names) keeps its stored single-language name.
    expect(screen.getAllByText('Italy 1982').length).toBeGreaterThan(0)
  })

  it('offers watching when code join finds a started room and keeps spectator chat read-only with delayed elimination notices', async () => {
    // A frozen Date keeps the round broadcast at kickoff, however long the render takes, until the
    // test moves the clock to full time.
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      const snapshot = shortBroadcastSnapshot({ eliminatedPlayerIds: ['p2'] })
      multiplayerMocks.request.mockImplementation(async (action: string, payload?: Record<string, unknown>) => {
        if (action === 'join_room') return { ok: false, error: 'room-already-started' }
        if (action === 'get_room' && payload?.code === 'ABC123') return { ok: true, snapshot }
        if (action === 'list_chat') {
          return {
            ok: true,
            messages: [{
              id: 'msg-1',
              room_id: 'room-1',
              player_id: 'p1',
              display_name: 'Host',
              body: 'good match',
              created_at: '2026-07-02T10:00:01.000Z',
            }],
          }
        }
        return { ok: true, rooms: [], activeRooms: [] }
      })

      renderMultiplayer(authValue({ paid: true }))
      fireEvent.change(screen.getByLabelText(/Room code/i), { target: { value: 'ABC123' } })
      fireEvent.click(screen.getByRole('button', { name: /Join room/i }))

      expect((await screen.findAllByText(/The room has already started/i)).length).toBeGreaterThan(0)
      fireEvent.click(screen.getByRole('button', { name: /Watch/i }))

      expect(await screen.findByRole('heading', { name: /World Cup · Classic/ })).toBeTruthy()
      fireEvent.click(screen.getByRole('button', { name: /Chat/i }))
      const chat = screen.getByRole('region', { name: /Room chat/i })
      expect(await within(chat).findByText('good match')).toBeTruthy()
      expect(within(chat).getByText(/Chat is read-only/i)).toBeTruthy()
      expect(within(chat).queryByPlaceholderText(/Send a message/i)).toBeNull()
      expect(within(chat).queryByRole('button', { name: 'Send' })).toBeNull()
      expect(within(chat).queryByText('Rival was eliminated from the tournament')).toBeNull()
      expect(multiplayerMocks.request.mock.calls.some(([action]) => action === 'send_chat')).toBe(false)

      vi.setSystemTime(shortBroadcastEndMs(snapshot))
      await waitFor(() => {
        expect(within(chat).getByText('Rival was eliminated from the tournament')).toBeTruthy()
      }, { timeout: 2500 })
    } finally {
      vi.useRealTimers()
    }
  })

  it('clears the watch offer pending state on spectate errors without duplicate requests', async () => {
    const getRoom = deferred<{ ok: false; error: string }>()
    multiplayerMocks.request.mockImplementation(async (action: string, payload?: Record<string, unknown>) => {
      if (action === 'join_room') return { ok: false, error: 'room-full' }
      if (action === 'get_room' && payload?.code === 'ABC123') return getRoom.promise
      return { ok: true, rooms: [], activeRooms: [] }
    })

    renderMultiplayer(authValue({ paid: true }))
    fireEvent.change(screen.getByLabelText(/Room code/i), { target: { value: 'ABC123' } })
    fireEvent.click(screen.getByRole('button', { name: /Join room/i }))

    expect((await screen.findAllByText(/The room is full/i)).length).toBeGreaterThan(0)
    fireEvent.click(screen.getByRole('button', { name: /Watch/i }))
    const pendingButton = await screen.findByRole('button', { name: /joining\.\.\./i }) as HTMLButtonElement

    expect(pendingButton.disabled).toBe(true)
    fireEvent.click(pendingButton)
    expect(multiplayerMocks.request.mock.calls.filter(([action]) => action === 'get_room')).toHaveLength(1)

    await act(async () => {
      getRoom.resolve({ ok: false, error: 'spectate-failed' })
      await getRoom.promise
    })

    expect(await screen.findByText('spectate-failed')).toBeTruthy()
    expect((screen.getByRole('button', { name: /Watch/i }) as HTMLButtonElement).disabled).toBe(false)
  })

  it('keeps the home team on the left in the live broadcast for an away viewer', async () => {
    const base = liveSnapshot()
    const session = { roomCode: 'ABC123', playerId: 'p2', playerToken: 'token-2' }
    const fixture = base.room.live_state!.fixtures[0]
    const snapshot: MultiplayerSnapshot = {
      ...base,
      room: {
        ...base.room,
        live_state: {
          ...base.room.live_state!,
          createdAt: new Date(Date.now() - 120_000).toISOString(),
          fixtures: [{
            ...fixture,
            homeGoals: 1,
            awayGoals: 2,
            winnerPlayerId: 'p2',
          }],
        },
      },
      players: base.players.map((player) => player.id === 'p2'
        ? { ...player, is_member: true, is_admin: true }
        : player),
    }
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'join_room') return { ok: true, snapshot, session }
      if (action === 'list_chat') return { ok: true, messages: [] }
      if (action === 'heartbeat') return { ok: true }
      return { ok: true, rooms: [], activeRooms: [] }
    })

    const { container } = renderMultiplayer(authValue({ displayName: 'Rival' }))
    fireEvent.change(screen.getByLabelText(/Room code/i), { target: { value: 'ABC123' } })
    fireEvent.click(screen.getByRole('button', { name: /Join room/i }))

    await screen.findByRole('heading', { name: /World Cup · Classic/ })
    const scoreline = await waitFor(() => {
      const el = container.querySelector('.multiplayer-broadcast .scoreline') as HTMLElement | null
      expect(el).toBeTruthy()
      return el!
    })
    await waitFor(() => expect(scoreline.textContent).toContain('1 × 2'))
    const text = scoreline.textContent?.replace(/\s+/g, ' ') ?? ''
    expect(text.indexOf('Host')).toBeLessThan(text.indexOf('1 × 2'))
    expect(text.indexOf('1 × 2')).toBeLessThan(text.indexOf('Rival'))
    expect(text.indexOf('you')).toBeGreaterThan(text.indexOf('Rival'))
    const awayLabel = scoreline.querySelectorAll<HTMLElement>('.broadcast-team-label')[1]
    expect(awayLabel).toBeTruthy()
    const nameLine = awayLabel.querySelector('.large-display-name-line')
    const viewerTag = awayLabel.querySelector('.large-display-viewer-tag')
    const labelChildren = Array.from(awayLabel.children)
    expect(labelChildren[0]).toBe(nameLine)
    expect(labelChildren[1]).toBe(viewerTag)
    expect(within(nameLine as HTMLElement).getByText('Rival', { selector: '.broadcast-team-text' })).toBeTruthy()
    expect(within(nameLine as HTMLElement).getByText('✦')).toBeTruthy()
    expect(within(nameLine as HTMLElement).getByText('ADMIN')).toBeTruthy()
    expect(within(awayLabel).queryByText('member')).toBeNull()
    expect(within(viewerTag as HTMLElement).getByText('you')).toBeTruthy()
  })

  it('does not finish a Champions shootout broadcast from a stale fixture broadcast duration', async () => {
    const base = liveSnapshot()
    const session = { roomCode: 'ABC123', playerId: 'p1', playerToken: 'token-1' }
    const fixture = base.room.live_state!.fixtures[0]
    const snapshot: MultiplayerSnapshot = {
      ...base,
      room: {
        ...base.room,
        competition: 'champions',
        league: 'champions',
        mode: 'champions',
        capacity: 36,
        live_state: {
          ...base.room.live_state!,
          label: 'play-off — volta',
          phase: 'knockout',
          knockoutStageLabel: 'play-off',
          knockoutLeg: 2,
          createdAt: new Date(Date.now() - 126 * MULTIPLAYER_TIMING.liveTickMs.normal).toISOString(),
          duration: 120,
          fixtures: [{
            ...fixture,
            tieId: 'champions-play-off-1',
            tieLeg: 2,
            duration: 120,
            broadcastDuration: 120,
            homeGoals: 1,
            awayGoals: 1,
            penaltyHomeGoals: 4,
            penaltyAwayGoals: 3,
            winnerPlayerId: 'p1',
            note: 'penaltis',
            events: [],
            shootout: [
              { team: 'home', taker: 'Host 1', scored: true },
              { team: 'away', taker: 'Rival 1', scored: true },
              { team: 'home', taker: 'Host 2', scored: true },
            ],
          }],
        },
      },
    }
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'join_room') return { ok: true, snapshot, session }
      if (action === 'list_chat') return { ok: true, messages: [] }
      if (action === 'heartbeat') return { ok: true }
      return { ok: true, rooms: [], activeRooms: [] }
    })

    const { container } = renderMultiplayer(authValue({ paid: true, displayName: 'Host' }))
    fireEvent.change(screen.getByLabelText(/Room code/i), { target: { value: 'ABC123' } })
    fireEvent.click(screen.getByRole('button', { name: /Join room/i }))

    expect(await screen.findByText(/Champions League/)).toBeTruthy()
    const broadcast = await waitFor(() => {
      const el = container.querySelector('.multiplayer-broadcast') as HTMLElement | null
      expect(el).toBeTruthy()
      return el!
    })

    expect(within(broadcast).getByText('PENALTIES')).toBeTruthy()
    expect(broadcast.querySelector('.shootout')?.parentElement).toBe(broadcast)
    expect(broadcast.querySelector('.commentary .shootout')).toBeNull()
    const waitButton = screen.getByRole('button', { name: /Wait for all players/i }) as HTMLButtonElement
    expect(waitButton.disabled).toBe(true)
    expect(screen.queryByRole('button', { name: /Ready for next round/i })).toBeNull()
    expect(within(broadcast).queryByText(/DECIDED ON PENALTIES/i)).toBeNull()
  })

  it('reserves the live broadcast feed height from kickoff without revealing future events', async () => {
    const base = liveSnapshot()
    const session = { roomCode: 'ABC123', playerId: 'p1', playerToken: 'token-1' }
    const fixture = base.room.live_state!.fixtures[0]
    const events = Array.from({ length: 12 }, (_, index) => ({
      minute: 10 + index,
      team: index % 2 === 0 ? 'home' as const : 'away' as const,
      scorer: `Future scorer ${index + 1}`,
    }))
    const snapshot: MultiplayerSnapshot = {
      ...base,
      room: {
        ...base.room,
        live_state: {
          ...base.room.live_state!,
          createdAt: new Date().toISOString(),
          fixtures: [{
            ...fixture,
            homeGoals: 6,
            awayGoals: 6,
            events,
          }],
        },
      },
    }
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'join_room') return { ok: true, snapshot, session }
      if (action === 'list_chat') return { ok: true, messages: [] }
      if (action === 'heartbeat') return { ok: true }
      return { ok: true, rooms: [], activeRooms: [] }
    })

    const { container } = renderMultiplayer(authValue({ displayName: 'Host' }))
    fireEvent.change(screen.getByLabelText(/Room code/i), { target: { value: 'ABC123' } })
    fireEvent.click(screen.getByRole('button', { name: /Join room/i }))

    await screen.findByRole('heading', { name: /World Cup · Classic/ })
    const broadcast = await waitFor(() => {
      const el = container.querySelector('.multiplayer-broadcast') as HTMLElement | null
      expect(el).toBeTruthy()
      return el!
    })
    const commentary = broadcast.querySelector('.commentary') as HTMLElement | null

    expect(commentary).toBeTruthy()
    expect(broadcast.style.getPropertyValue('--broadcast-commentary-rows')).toBe('12')
    expect(within(commentary!).getByText(/kick-off/i)).toBeTruthy()
    expect(within(commentary!).queryByText(/Future scorer 1/i)).toBeNull()
  })

  it('shows the cup entry phase instead of elimination before the first match', async () => {
    const snapshot = liveSnapshot()
    const basePlayer = snapshot.players[0]
    snapshot.players = Array.from({ length: 64 }, (_, index) => ({
      ...basePlayer, id: index === 63 ? 'p1' : `cpu-${index}`, slot_number: index + 1,
      is_cpu: index !== 63, display_name: index === 63 ? 'Host' : `CPU ${index}`,
    }))
    Object.assign(snapshot.room, { competition: 'copadobrasil', league: 'brasileirao', mode: 'copadobrasil', capacity: 64, current_round: 1, status: 'ready' })
    Object.assign(snapshot.room.live_state!, {
      roundNumber: 1, label: '1ª fase', advancingPlayerIds: ['cpu-1'], eliminatedPlayerIds: ['cpu-0'],
      fixtures: [{ ...snapshot.room.live_state!.fixtures[0], homePlayerId: 'cpu-0', awayPlayerId: 'cpu-1', winnerPlayerId: 'cpu-1' }],
    })
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'join_room') return { ok: true, snapshot, session: { roomCode: 'ABC123', playerId: 'p1', playerToken: 'token-1' } }
      if (action === 'list_chat') return { ok: true, messages: [] }
      if (action === 'heartbeat') return { ok: true }
      return { ok: true, rooms: [], activeRooms: [] }
    })
    const { container } = renderMultiplayer(authValue({ paid: true, displayName: 'Host' }))
    fireEvent.change(screen.getByLabelText(/Room code/i), { target: { value: 'ABC123' } })
    fireEvent.click(screen.getByRole('button', { name: /Join room/i }))
    expect(await screen.findByRole('heading', { name: 'You enter in round 5' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Open headline/i })).toBeNull()
    expect(container.querySelector('.multiplayer-headline-panel')?.textContent).not.toMatch(/went out|eliminated/i)
  })

  it.each([false, true])('renders the final headline with tier badges and a title offer only when unpaid (paid=%s)', async (paid) => {
    const base = liveSnapshot()
    const session = { roomCode: 'ABC123', playerId: 'p1', playerToken: 'token-1' }
    const fixture = base.room.live_state!.fixtures[0]
    const snapshot: MultiplayerSnapshot = {
      ...base,
      room: {
        ...base.room,
        status: 'finished',
        settings: { encyclopedia: true },
        live_state: {
          ...base.room.live_state!,
          label: 'Final',
          createdAt: new Date(Date.now() - 3_600_000).toISOString(),
          phase: 'finished',
          tournamentComplete: true,
          championPlayerId: 'p1',
          championName: 'villas',
          fixtures: [{
            ...fixture,
            homeName: 'villas',
            awayName: 'Rival',
            homeGoals: 2,
            awayGoals: 0,
            winnerPlayerId: 'p1',
            broadcastDuration: 1,
          }],
          table: [
            { playerId: 'p1', played: 1, w: 1, d: 0, l: 0, gf: 2, ga: 0, pts: 3 },
            { playerId: 'p2', played: 1, w: 0, d: 0, l: 1, gf: 0, ga: 2, pts: 0 },
          ],
        },
      },
      players: base.players.map((player) => player.id === 'p1'
        ? { ...player, display_name: 'villas', is_member: true, is_admin: true }
        : player),
    }
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'join_room') return { ok: true, snapshot, session }
      if (action === 'list_chat') return { ok: true, messages: [] }
      if (action === 'heartbeat') return { ok: true }
      return { ok: true, rooms: [], activeRooms: [] }
    })

    const onUpsell = vi.fn()
    const { container } = renderMultiplayer(authValue({ paid, displayName: 'villas' }), { onUpsell })
    fireEvent.change(screen.getByLabelText(/Room code/i), { target: { value: 'ABC123' } })
    fireEvent.click(screen.getByRole('button', { name: /Join room/i }))

    fireEvent.click(await screen.findByRole('button', { name: /Open headline/i }))
    const finalLabel = await waitFor(() => {
      const el = container.querySelector('.multiplayer-final-paper .headline-team-label') as HTMLElement | null
      expect(el).toBeTruthy()
      return el!
    })
    const nameLine = finalLabel.querySelector('.large-display-name-line')
    const labelChildren = Array.from(finalLabel.children)
    expect(labelChildren[0]).toBe(nameLine)
    expect(finalLabel.querySelector('.large-display-viewer-tag')).toBeNull()
    expect(within(nameLine as HTMLElement).getByText('villas', { selector: '.headline-team-text' })).toBeTruthy()
    expect(within(nameLine as HTMLElement).getByText('✦')).toBeTruthy()
    expect(within(nameLine as HTMLElement).getByText('ADMIN')).toBeTruthy()
    expect(within(finalLabel).queryByText('member')).toBeNull()
    expect(container.querySelector('.multiplayer-final-paper .multiplayer-final-mode-badges .encyclopedia-room-badge')).toBeTruthy()
    const offer = within(container.querySelector('.multiplayer-final-paper')!).queryByRole('button', { name: /See member benefits/ })
    if (paid) expect(offer).toBeNull()
    else {
      expect(offer).toBeTruthy()
      fireEvent.click(offer!)
      expect(onUpsell).toHaveBeenCalledWith('title_win')
    }
  })

  // Pontos corridos (league16) knocks nobody out: the end of the room names each seat's final place
  // in the table. The champion keeps the title headline.
  it.each([
    {
      lang: 'pt' as const,
      openHeadline: 'Abrir manchete',
      stamp: 'EDIÇÃO EXTRA',
      champion: { headline: 'É CAMPEÃO!', stamp: '★ CAMPEÃO ★', result: ['🏆', 'Campeão'] },
      runnerUp: { headline: 'Você terminou em 2º', summary: 'Você terminou em 2º. O campeão foi Lia.', result: ['2º', 'Posição'] },
      ninth: { headline: 'Você terminou em 9º', summary: 'Você terminou em 9º. O campeão foi Lia.', result: ['9º', 'Posição'] },
    },
    {
      lang: 'en' as const,
      openHeadline: 'Open headline',
      stamp: 'EXTRA EDITION',
      champion: { headline: 'CHAMPIONS!', stamp: '★ CHAMPION ★', result: ['🏆', 'Champion'] },
      runnerUp: { headline: 'You finished 2nd', summary: 'You finished 2nd. The champion was Lia.', result: ['2nd', 'Position'] },
      ninth: { headline: 'You finished 9th', summary: 'You finished 9th. The champion was Lia.', result: ['9th', 'Position'] },
    },
    {
      lang: 'es' as const,
      openHeadline: 'Abrir titular',
      stamp: 'EDICIÓN EXTRA',
      champion: { headline: '¡CAMPEÓN!', stamp: '★ CAMPEÓN ★', result: ['🏆', 'Campeón'] },
      runnerUp: { headline: 'Terminaste 2º', summary: 'Terminaste 2º. El campeón fue Lia.', result: ['2º', 'Posición'] },
      ninth: { headline: 'Terminaste 9º', summary: 'Terminaste 9º. El campeón fue Lia.', result: ['9º', 'Posición'] },
    },
  ])('names the final table place, not a knockout, when a league16 Weekend room ends ($lang)', async ({ lang, openHeadline, stamp, champion, runnerUp, ninth }) => {
    const knockoutCopy = /caiu|went out|Caíste|Rodada 15|Round 15|Jornada 15|FIM DE LINHA|END OF THE ROAD|FIN DEL CAMINO|Eliminado|Knocked out|❌/
    const snapshot = league16FinalSnapshot('finished')
    const shared: string[] = []
    const anchorClick = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      shared.push(this.href)
    })
    try {
      for (const viewer of [
        { playerId: 'p1', name: 'Host', expected: { ...runnerUp, stamp } },
        { playerId: 'p2', name: 'Rival', expected: { ...ninth, stamp } },
        { playerId: 'p3', name: 'Lia', expected: { ...champion, summary: null } },
      ]) {
        setLang(lang)
        const session = { roomCode: 'ABC123', playerId: viewer.playerId, playerToken: `token-${viewer.playerId}` }
        multiplayerMocks.sessions.set('ABC123', session)
        multiplayerMocks.request.mockImplementation(async (action: string) => {
          if (action === 'join_room') return { ok: true, snapshot, session }
          if (action === 'list_chat') return { ok: true, messages: [] }
          if (action === 'heartbeat') return { ok: true }
          return { ok: true, rooms: [], activeRooms: [] }
        })
        const view = renderMultiplayer(authValue({ paid: true, displayName: viewer.name }), { initialCode: 'ABC123' })

        const panel = await waitFor(() => {
          const el = view.container.querySelector('.multiplayer-headline-panel') as HTMLElement | null
          expect(el).toBeTruthy()
          return el!
        })
        expect(within(panel).getByRole('heading', { level: 2 }).textContent).toBe(viewer.expected.headline)
        if (viewer.expected.summary) expect(panel.textContent).toContain(viewer.expected.summary)
        expect(panel.textContent).not.toMatch(knockoutCopy)

        fireEvent.click(within(panel).getByRole('button', { name: openHeadline }))
        const paper = await waitFor(() => {
          const el = view.container.querySelector('.multiplayer-final-paper') as HTMLElement | null
          expect(el).toBeTruthy()
          return el!
        })
        expect(paper.querySelector('.perfect-stamp')?.textContent).toBe(viewer.expected.stamp)
        expect(paper.querySelector('.final-headline')?.textContent).toBe(viewer.expected.headline)
        const result = paper.querySelectorAll('.dr-stat')[3]
        expect(result?.querySelector('.dr-v')?.textContent).toBe(viewer.expected.result[0])
        expect(result?.querySelector('.dr-k')?.textContent).toBe(viewer.expected.result[1])
        expect(paper.textContent).not.toMatch(knockoutCopy)

        // The shared text carries the same headline.
        fireEvent.click(within(paper).getByRole('button', { name: 'WhatsApp' }))
        await waitFor(() => expect(shared.at(-1)).toMatch(/^https:\/\/wa\.me\//))
        const text = new URL(shared.at(-1)!).searchParams.get('text') ?? ''
        expect(text).toContain(`${viewer.name}: ${viewer.expected.headline}`)
        expect(text).not.toMatch(knockoutCopy)
        shared.length = 0

        view.unmount()
        multiplayerMocks.request.mockReset()
        multiplayerMocks.sessions.clear()
      }
    } finally {
      anchorClick.mockRestore()
    }
  })

  // The image puts an icon before the champion line. In league16 the result cell holds the final
  // place, and that place must not become the icon: "2º Campeão: Lia" reads as a second champion.
  it.each([
    { lang: 'pt' as const, openHeadline: 'Abrir manchete', saveImage: 'Salvar imagem', lineup: 'A ESCALAÇÃO', verdict: '🏆 Campeão: Lia', placeLabel: 'Posição', championLabel: 'Campeão', places: ['2º', '9º'] },
    { lang: 'en' as const, openHeadline: 'Open headline', saveImage: 'Save image', lineup: 'THE LINEUP', verdict: '🏆 Champion: Lia', placeLabel: 'Position', championLabel: 'Champion', places: ['2nd', '9th'] },
    { lang: 'es' as const, openHeadline: 'Abrir titular', saveImage: 'Guardar imagen', lineup: 'LA ALINEACIÓN', verdict: '🏆 Campeón: Lia', placeLabel: 'Posición', championLabel: 'Campeón', places: ['2º', '9º'] },
  ])('draws the champion line, not the final place, on the league16 headline image ($lang)', async ({ lang, openHeadline, saveImage, lineup, verdict, placeLabel, championLabel, places }) => {
    const knockoutCopy = /caiu|went out|Caíste|Rodada 15|Round 15|Jornada 15|FIM DE LINHA|END OF THE ROAD|FIN DEL CAMINO|Eliminado|Knocked out|❌/
    const placeBeforeChampion = /^\d+(?:º|st|nd|rd|th) (?:Campeão|Champion|Campeón)/m
    const snapshot = league16FinalSnapshot('finished')
    const canvas = recordHeadlineCardCanvas()
    try {
      for (const viewer of [
        { playerId: 'p1', name: 'Host', result: [places[0]!, placeLabel] },
        { playerId: 'p2', name: 'Rival', result: [places[1]!, placeLabel] },
        { playerId: 'p3', name: 'Lia', result: ['🏆', championLabel] },
      ]) {
        setLang(lang)
        const session = { roomCode: 'ABC123', playerId: viewer.playerId, playerToken: `token-${viewer.playerId}` }
        multiplayerMocks.sessions.set('ABC123', session)
        multiplayerMocks.request.mockImplementation(async (action: string) => {
          if (action === 'join_room') return { ok: true, snapshot, session }
          if (action === 'list_chat') return { ok: true, messages: [] }
          if (action === 'heartbeat') return { ok: true }
          return { ok: true, rooms: [], activeRooms: [] }
        })
        const view = renderMultiplayer(authValue({ paid: true, displayName: viewer.name }), { initialCode: 'ABC123' })

        const panel = await waitFor(() => {
          const el = view.container.querySelector('.multiplayer-headline-panel') as HTMLElement | null
          expect(el).toBeTruthy()
          return el!
        })
        fireEvent.click(within(panel).getByRole('button', { name: openHeadline }))
        const paper = await waitFor(() => {
          const el = view.container.querySelector('.multiplayer-final-paper') as HTMLElement | null
          expect(el).toBeTruthy()
          return el!
        })
        canvas.cards.length = 0
        fireEvent.click(within(paper).getByRole('button', { name: saveImage }))
        const drawn = await waitFor(() => {
          const card = canvas.cards.at(-1)
          expect(card).toBeTruthy()
          return card!
        })

        // The result cell keeps the place (the trophy for the champion); the line under it names
        // the champion after a trophy, as on the champion's own card.
        const [resultValue, resultLabel] = viewer.result
        expect(drawn[drawn.indexOf(resultLabel!.toUpperCase()) - 1]).toBe(resultValue)
        expect(headlineCardFootLines(drawn, resultLabel!, lineup)).toEqual([verdict])
        expect(drawn.join('\n')).not.toMatch(placeBeforeChampion)
        expect(drawn.join('\n')).not.toMatch(knockoutCopy)

        view.unmount()
        multiplayerMocks.request.mockReset()
        multiplayerMocks.sessions.clear()
      }
    } finally {
      canvas.restore()
    }
  })

  // The headline image is a 1080×1350 PNG with thousands of halftone dots. headlineOutcome is a new
  // object on every render, and storing the PNG renders the screen again: an effect keyed on that
  // object drew the card in a loop (37 draws in 2 s here) for as long as the headline was on screen.
  it('draws the headline image once per headline, and saves and shares that PNG', async () => {
    const canvas = recordHeadlineCardCanvas({ exportAfterMs: 50 })
    const images = recordSavedImages()
    const sharedFiles: File[] = []
    Object.defineProperty(navigator, 'canShare', { configurable: true, value: () => true })
    Object.defineProperty(navigator, 'share', { configurable: true, value: async (data: ShareData) => { sharedFiles.push(...(data.files ?? [])) } })
    try {
      const { view, headline } = renderLeague16FinalAsHost()
      await waitFor(() => expect(headline()).toBe('You finished 2nd'))
      await runOutsideAct(2_000)
      expect(canvas.cards.length).toBe(1)
      expect(canvas.cards[0]).toContain('You finished 2nd')

      // A new headline gets its own image, once: here the player switches the language.
      setLang('pt')
      view.renderAgain()
      expect(headline()).toBe('Você terminou em 2º')
      await runOutsideAct(2_000)
      expect(canvas.cards.length).toBe(2)
      expect(canvas.cards[1]).toContain('Você terminou em 2º')

      // Saving and sharing hand over that PNG without drawing the card again.
      const paper = await openHeadlinePaper(view.container, 'Abrir manchete')
      fireEvent.click(within(paper).getByRole('button', { name: 'Salvar imagem' }))
      await waitFor(() => expect(images.saved).toHaveLength(1))
      expect(images.saved[0]).toBe(canvas.blobs[1])
      fireEvent.click(within(paper).getByRole('button', { name: /Compartilhar manchete/ }))
      await waitFor(() => expect(sharedFiles).toHaveLength(1))
      expect(sharedFiles[0]!.type).toBe('image/png')
      expect(await sharedFiles[0]!.text()).toBe('headline card 1')
      expect(canvas.cards.length).toBe(2)
    } finally {
      Reflect.deleteProperty(navigator, 'share')
      Reflect.deleteProperty(navigator, 'canShare')
      images.restore()
      canvas.restore()
    }
  })

  // The room stores the Brazilian position codes, and the player reads the ones of the game's language.
  it('shows the positions of the squad in the language of the game, on the final screen and on the saved image', async () => {
    const labels = {
      pt: ['GOL', 'LD', 'ZAG', 'ZAG', 'LE', 'VOL', 'MEI', 'MEI', 'PD', 'CA', 'PE'],
      en: ['GK', 'RB', 'CB', 'CB', 'LB', 'DM', 'CM', 'CM', 'RW', 'ST', 'LW'],
      es: ['POR', 'LD', 'DFC', 'DFC', 'LI', 'MCD', 'MC', 'MC', 'ED', 'DC', 'EI'],
    }
    const names = xi().map((entry) => entry.name)
    const canvas = recordHeadlineCardCanvas({ exportAfterMs: 0 })
    const images = recordSavedImages()
    try {
      const { view, headline } = renderLeague16FinalAsHost()
      await waitFor(() => expect(headline()).toBe('You finished 2nd'))
      const paper = await openHeadlinePaper(view.container, 'Open headline')
      const texts = (selector: string) => Array.from(view.container.querySelectorAll(selector), (node) => node.textContent)

      for (const [lang, save] of [['en', 'Save image'], ['es', 'Guardar imagen'], ['pt', 'Salvar imagem']] as const) {
        setLang(lang)
        view.renderAgain()
        expect(texts('.roster-pos')).toEqual(labels[lang])
        expect(texts('.campaign-squad .from')).toEqual(labels[lang])

        const saved = images.saved.length
        await waitFor(() => expect(canvas.blobs).toHaveLength(saved + 1))
        fireEvent.click(within(paper).getByRole('button', { name: save }))
        await waitFor(() => expect(images.saved).toHaveLength(saved + 1))
        const drawn = canvas.cards[canvas.blobs.indexOf(images.saved[saved]!)]!
        expect(names.map((name) => drawn[drawn.indexOf(name) + 1])).toEqual(labels[lang])
      }
    } finally {
      images.restore()
      canvas.restore()
    }
  })

  // A PNG still being drawn when the headline changes is dropped, and going back to a headline whose
  // PNG is stored does not draw it again.
  it('keeps each headline image with its own headline when the headline changes mid-draw', async () => {
    const canvas = recordHeadlineCardCanvas()
    const images = recordSavedImages()
    try {
      const { view, headline } = renderLeague16FinalAsHost()
      await waitFor(() => expect(headline()).toBe('You finished 2nd'))
      await waitFor(() => expect(canvas.cards.length).toBe(1))
      await exportHeadlineCard(canvas, 0)

      // The player switches to Portuguese, and back to English before the Portuguese PNG is ready.
      setLang('pt')
      view.renderAgain()
      await waitFor(() => expect(canvas.cards.length).toBe(2))
      expect(canvas.cards[1]).toContain('Você terminou em 2º')
      setLang('en')
      view.renderAgain()
      expect(headline()).toBe('You finished 2nd')
      await runOutsideAct(200)
      expect(canvas.cards.length).toBe(2)
      await exportHeadlineCard(canvas, 1)

      const paper = await openHeadlinePaper(view.container, 'Open headline')
      fireEvent.click(within(paper).getByRole('button', { name: 'Save image' }))
      await waitFor(() => expect(images.saved).toHaveLength(1))
      expect(images.saved[0]).toBe(canvas.blobs[0])
      expect(canvas.cards.length).toBe(2)
    } finally {
      images.restore()
      canvas.restore()
    }
  })

  // The Patrono print of the headline image: twice the pixels and no site bar (the drawing is in
  // tests/headline-card-print.test.ts). The room draws it only for a Patrono; everybody else keeps
  // the standard print and sees the lock beside the save button, with the call to the plans page.
  it.each([
    ['a free player', { paid: false, patron: false }, 1],
    ['a member', { paid: true, patron: false }, 1],
    ['a Patrono', { paid: true, patron: true }, 2],
  ] as const)('draws the room headline image of %s in the print of the tier', async (_who, tier, scale) => {
    const canvas = recordHeadlineCardCanvas({ exportAfterMs: 0 })
    const images = recordSavedImages()
    const onUpsell = vi.fn()
    patronOfferMocks.callAvailable = true
    try {
      const { view, headline } = renderLeague16FinalAsHost(authValue({ ...tier, paidResolved: true, displayName: 'Host' }), { onUpsell })
      await waitFor(() => expect(headline()).toBe('You finished 2nd'))
      await waitFor(() => expect(canvas.blobs).toHaveLength(1))
      expect(canvas.sizes).toEqual([{ width: 1080 * scale, height: 1350 * scale }])
      // The standard print draws the site bar one character at a time; the Patrono print has none.
      expect(canvas.cards[0]!.join('').includes('PLAY AT 38NIL.FUN')).toBe(!tier.patron)

      const paper = await openHeadlinePaper(view.container, 'Open headline')
      const save = within(paper).getByRole('button', { name: 'Save image' })
      const line = paper.querySelector<HTMLElement>('.final-actions .hd-card-perk')!
      expect(line.previousElementSibling).toBe(save)
      expect(line.querySelector('.member-badge.is-patron')?.textContent).toBe('PATRON')
      if (tier.patron) {
        expect(line.querySelector('.hd-card-perk-text')?.textContent).toBe('High-quality card, no watermark')
        expect(line.querySelector('button')).toBeNull()
      } else {
        expect(line.querySelector('.hd-card-perk-text')?.textContent).toBe('High-quality card with no watermark')
        fireEvent.click(within(line).getByRole('button', { name: 'See how to get it' }))
        expect(onUpsell).toHaveBeenCalledWith('patron_hd_card_lock')
      }

      // Saving hands over that image, without another draw.
      fireEvent.click(save)
      await waitFor(() => expect(images.saved).toHaveLength(1))
      expect(images.saved[0]).toBe(canvas.blobs[0])
      expect(canvas.cards).toHaveLength(1)
    } finally {
      patronOfferMocks.callAvailable = null
      images.restore()
      canvas.restore()
    }
  })

  // The tier is read when the image is drawn. An image drawn before the profile of a Patrono landed
  // is the standard print, and the room draws the Patrono print once the account is one.
  it('draws the room headline image again when the account turns out to be a Patrono', async () => {
    const canvas = recordHeadlineCardCanvas({ exportAfterMs: 0 })
    const images = recordSavedImages()
    const snapshot = league16FinalSnapshot('finished')
    const session = { roomCode: 'ABC123', playerId: 'p1', playerToken: 'token-p1' }
    multiplayerMocks.sessions.set('ABC123', session)
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'join_room') return { ok: true, snapshot, session }
      if (action === 'list_chat') return { ok: true, messages: [] }
      if (action === 'heartbeat') return { ok: true }
      return { ok: true, rooms: [], activeRooms: [] }
    })
    const room = (auth: AuthValue) => (
      <AuthCtx.Provider value={auth}>
        <Multiplayer initialCode="ABC123" onBack={() => {}} onSignIn={() => {}} />
      </AuthCtx.Provider>
    )
    try {
      // The session is in, the profile is not: the account still reads as "not a Patrono".
      const view = render(room(authValue({ paid: false, patron: false, paidResolved: false, displayName: 'Host' })))
      await waitFor(() => expect(canvas.blobs).toHaveLength(1))
      expect(canvas.sizes[0]).toEqual({ width: 1080, height: 1350 })
      const paper = await openHeadlinePaper(view.container, 'Open headline')
      // No lock flashes at the Patrono meanwhile.
      expect(paper.querySelector('.hd-card-perk')).toBeNull()

      view.rerender(room(authValue({ paid: true, patron: true, paidResolved: true, displayName: 'Host' })))
      await waitFor(() => expect(canvas.blobs).toHaveLength(2))
      expect(canvas.sizes[1]).toEqual({ width: 2160, height: 2700 })
      fireEvent.click(within(paper).getByRole('button', { name: 'Save image' }))
      await waitFor(() => expect(images.saved).toHaveLength(1))
      expect(images.saved[0]).toBe(canvas.blobs[1])
      expect(canvas.cards).toHaveLength(2)
    } finally {
      images.restore()
      canvas.restore()
    }
  })

  // A tap on "Save image" before the profile of the account is in. Until then a Patrono reads as "not
  // a Patrono": the save waits for the profile instead of handing over the standard print, which is
  // drawn and ready by then.
  it('holds a save of the room headline tapped before the profile lands: the Patrono gets 2160×2700', async () => {
    const canvas = recordHeadlineCardCanvas({ exportAfterMs: 0 })
    const images = recordSavedImages()
    const snapshot = league16FinalSnapshot('finished')
    const session = { roomCode: 'ABC123', playerId: 'p1', playerToken: 'token-p1' }
    multiplayerMocks.sessions.set('ABC123', session)
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'join_room') return { ok: true, snapshot, session }
      if (action === 'list_chat') return { ok: true, messages: [] }
      if (action === 'heartbeat') return { ok: true }
      return { ok: true, rooms: [], activeRooms: [] }
    })
    const room = (auth: AuthValue) => (
      <AuthCtx.Provider value={auth}>
        <Multiplayer initialCode="ABC123" onBack={() => {}} onSignIn={() => {}} />
      </AuthCtx.Provider>
    )
    try {
      const view = render(room(authValue({ paid: false, patron: false, paidResolved: false, displayName: 'Host' })))
      await waitFor(() => expect(canvas.blobs).toHaveLength(1))
      expect(canvas.sizes[0]).toEqual({ width: 1080, height: 1350 })
      const paper = await openHeadlinePaper(view.container, 'Open headline')
      const save = within(paper).getByRole<HTMLButtonElement>('button', { name: 'Save image' })

      await act(async () => { fireEvent.click(save) })
      expect(images.saved).toHaveLength(0)
      expect(save.disabled).toBe(true)
      expect(save.getAttribute('aria-busy')).toBe('true')
      expect(save.textContent).toBe('Preparing the image…')

      view.rerender(room(authValue({ paid: true, patron: true, paidResolved: true, displayName: 'Host' })))
      await waitFor(() => expect(images.saved).toHaveLength(1))
      const drawn = canvas.blobs.indexOf(images.saved[0]!)
      expect(canvas.sizes[drawn]).toEqual({ width: 2160, height: 2700 })
      expect(canvas.cards[drawn]!.join('').includes('PLAY AT 38NIL.FUN')).toBe(false)
      expect(save.disabled).toBe(false)
      expect(save.hasAttribute('aria-busy')).toBe(false)
      expect(save.textContent).toBe('Save image')
    } finally {
      images.restore()
      canvas.restore()
    }
  })

  it('shares only text within the tap until the room profile lands, then shares the Patrono PNG', async () => {
    const canvas = recordHeadlineCardCanvas({ exportAfterMs: 0 })
    const share = vi.fn<(data: ShareData) => Promise<void>>().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'canShare', { configurable: true, value: () => true })
    Object.defineProperty(navigator, 'share', { configurable: true, value: share })
    try {
      const { view } = renderLeague16FinalAsHost(authValue({ paidResolved: false, displayName: 'Host' }))
      await waitFor(() => expect(canvas.blobs).toHaveLength(1))
      expect(canvas.sizes[0]).toEqual({ width: 1080, height: 1350 })
      const paper = await openHeadlinePaper(view.container, 'Open headline')
      const button = within(paper).getByRole('button', { name: /Share headline/ })
      const save = within(paper).getByRole<HTMLButtonElement>('button', { name: 'Save image' })
      const textShare = { title: '38-0', text: expect.stringContaining('You finished 2nd'), url: expect.stringMatching(/^https:\/\//) }

      fireEvent.click(button)
      expect(share.mock.calls).toEqual([[textShare]])
      expect(save.disabled).toBe(false)

      // The save deadline must neither release a queued share nor let a later tap use the standard PNG.
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 4_000)) })
      expect(share).toHaveBeenCalledTimes(1)
      fireEvent.click(button)
      expect(share.mock.calls).toEqual([[textShare], [textShare]])

      view.rerender(
        <AuthCtx.Provider value={authValue({ paid: true, patron: true, paidResolved: true, displayName: 'Host' })}>
          <Multiplayer initialCode="ABC123" onBack={() => {}} onSignIn={() => {}} />
        </AuthCtx.Provider>,
      )
      await waitFor(() => expect(canvas.blobs).toHaveLength(2))
      expect(canvas.sizes[1]).toEqual({ width: 2160, height: 2700 })
      await act(async () => { fireEvent.click(button) })
      expect(share).toHaveBeenCalledTimes(3)
      const [png] = share.mock.calls[2]![0].files ?? []
      expect(png?.type).toBe('image/png')
      // The canvas stub marks each PNG with its draw index, so this proves which one was shared.
      const content = await new Promise((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(reader.result)
        reader.onerror = () => reject(reader.error)
        reader.readAsText(png!)
      })
      expect(content).toBe('headline card 1')
    } finally {
      Reflect.deleteProperty(navigator, 'share')
      Reflect.deleteProperty(navigator, 'canShare')
      canvas.restore()
    }
  }, 10_000)

  // A phone short of memory hands no PNG back (toBlob calls back with null) and the card rejects.
  // The save and the share then say so, with "Try again", instead of doing nothing.
  it('says that the room headline image could not be generated, and "try again" runs the same action', async () => {
    const canvas = recordHeadlineCardCanvas({ exportAfterMs: 0 })
    canvas.failExports(true)
    const images = recordSavedImages()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const sharedFiles: File[] = []
    Object.defineProperty(navigator, 'canShare', { configurable: true, value: () => true })
    Object.defineProperty(navigator, 'share', { configurable: true, value: async (data: ShareData) => { sharedFiles.push(...(data.files ?? [])) } })
    try {
      const { view, headline } = renderLeague16FinalAsHost(authValue({ paid: true, patron: true, paidResolved: true, displayName: 'Host' }))
      await waitFor(() => expect(headline()).toBe('You finished 2nd'))
      await waitFor(() => expect(canvas.cards).toHaveLength(1))
      const paper = await openHeadlinePaper(view.container, 'Open headline')
      const failedNotice = () => paper.querySelector<HTMLElement>('.final-actions .headline-card-failed')
      expect(failedNotice()).toBeNull()

      const save = within(paper).getByRole<HTMLButtonElement>('button', { name: 'Save image' })
      await act(async () => { fireEvent.click(save) })
      const notice = failedNotice()!
      expect(notice.getAttribute('role')).toBe('alert')
      expect(notice.querySelector('span')?.textContent).toBe('Could not generate the image.')
      expect(notice.previousElementSibling).toBe(paper.querySelector('.final-actions .hd-card-perk'))
      expect(save.disabled).toBe(false)
      expect(images.saved).toHaveLength(0)
      // The failure leaves a trace.
      expect(warn).toHaveBeenCalledWith('[share] headline card not generated:', expect.objectContaining({ message: 'canvas export failed' }))

      canvas.failExports(false)
      await act(async () => { fireEvent.click(within(notice).getByRole('button', { name: 'Try again' })) })
      await waitFor(() => expect(images.saved).toHaveLength(1))
      expect(canvas.sizes[canvas.blobs.indexOf(images.saved[0]!)]).toEqual({ width: 2160, height: 2700 })
      expect(failedNotice()).toBeNull()
      expect(paper.querySelector('.final-actions .copied-note')?.textContent).toBe('Headline ready.')

      // "Share headline" with no image says so too, and its "Try again" shares.
      canvas.failExports(true)
      await act(async () => { fireEvent.click(within(paper).getByRole('button', { name: /Share headline/ })) })
      expect(sharedFiles).toHaveLength(0)
      expect(failedNotice()?.querySelector('span')?.textContent).toBe('Could not generate the image.')
      canvas.failExports(false)
      await act(async () => { fireEvent.click(within(failedNotice()!).getByRole('button', { name: 'Try again' })) })
      await waitFor(() => expect(sharedFiles).toHaveLength(1))
      expect(sharedFiles[0]!.type).toBe('image/png')
      expect(images.saved).toHaveLength(1)
      expect(failedNotice()).toBeNull()
    } finally {
      Reflect.deleteProperty(navigator, 'share')
      Reflect.deleteProperty(navigator, 'canShare')
      warn.mockRestore()
      images.restore()
      canvas.restore()
    }
  })

  it.each([
    ['pt', 'Você terminou em 9º'],
    ['en', 'You finished 9th'],
    ['es', 'Terminaste 9º'],
  ] as const)('shows no knockout notice after the last league16 round and still readies the seat (%s)', async (lang, headline) => {
    setLang(lang)
    const snapshot = league16FinalSnapshot('live')
    const ready: MultiplayerSnapshot = {
      ...snapshot,
      room: { ...snapshot.room, live_state: { ...snapshot.room.live_state!, readyPlayerIds: ['p2'] } },
    }
    const session = { roomCode: 'ABC123', playerId: 'p2', playerToken: 'token-p2' }
    multiplayerMocks.sessions.set('ABC123', session)
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'join_room') return { ok: true, snapshot, session }
      if (action === 'mark_live_ready') return { ok: true, snapshot: ready }
      if (action === 'list_chat') return { ok: true, messages: [] }
      if (action === 'heartbeat') return { ok: true }
      return { ok: true, rooms: [], activeRooms: [] }
    })

    const { container } = renderMultiplayer(authValue({ paid: true, displayName: 'Rival' }), { initialCode: 'ABC123' })

    await waitFor(() => expect(container.querySelector('.multiplayer-headline-panel h2')?.textContent).toBe(headline))
    // Rival lost the last match 0-2, but a league match knocks nobody out.
    const broadcast = container.querySelector('.room-broadcast-grid .multiplayer-broadcast') as HTMLElement | null
    expect(broadcast?.textContent).toContain('Rival')
    expect(broadcast?.textContent).not.toMatch(/caiu|went out|Caíste/)
    expect(container.querySelector('.multiplayer-elimination-note')).toBeNull()
    // The campaign is over all the same, so the seat readies itself for the end of the room.
    await waitFor(() => expect(multiplayerMocks.request).toHaveBeenCalledWith('mark_live_ready', expect.objectContaining({ playerId: 'p2' })))
    expect(container.querySelector('.multiplayer-elimination-note')).toBeNull()
  })

  // The old pontos corridos rooms (brasileirao, brasileirao2026, english) knock nobody out either:
  // the end of the room names the final place in the table, like league16. The champion keeps the
  // title headline.
  it.each((['brasileirao', 'brasileirao2026', 'english'] as const).flatMap((competition) => [
    {
      competition,
      lang: 'pt' as const,
      openHeadline: 'Abrir manchete',
      saveImage: 'Salvar imagem',
      lineup: 'A ESCALAÇÃO',
      verdict: '🏆 Campeão: Rival',
      champion: { headline: 'É CAMPEÃO!', stamp: '★ CAMPEÃO ★', result: ['🏆', 'Campeão'] },
      runnerUp: { headline: 'Você terminou em 2º', summary: 'Você terminou em 2º. O campeão foi Rival.', stamp: 'EDIÇÃO EXTRA', result: ['2º', 'Posição'] },
    },
    {
      competition,
      lang: 'en' as const,
      openHeadline: 'Open headline',
      saveImage: 'Save image',
      lineup: 'THE LINEUP',
      verdict: '🏆 Champion: Rival',
      champion: { headline: 'CHAMPIONS!', stamp: '★ CHAMPION ★', result: ['🏆', 'Champion'] },
      runnerUp: { headline: 'You finished 2nd', summary: 'You finished 2nd. The champion was Rival.', stamp: 'EXTRA EDITION', result: ['2nd', 'Position'] },
    },
    {
      competition,
      lang: 'es' as const,
      openHeadline: 'Abrir titular',
      saveImage: 'Guardar imagen',
      lineup: 'LA ALINEACIÓN',
      verdict: '🏆 Campeón: Rival',
      champion: { headline: '¡CAMPEÓN!', stamp: '★ CAMPEÓN ★', result: ['🏆', 'Campeón'] },
      runnerUp: { headline: 'Terminaste 2º', summary: 'Terminaste 2º. El campeón fue Rival.', stamp: 'EDICIÓN EXTRA', result: ['2º', 'Posición'] },
    },
  ]))('names the final table place, not a knockout, when a $competition room ends ($lang)', async ({ competition, lang, openHeadline, saveImage, lineup, verdict, champion, runnerUp }) => {
    const knockoutCopy = /caiu|went out|Caíste|Rodada 2|Round 2|Jornada 2|FIM DE LINHA|END OF THE ROAD|FIN DEL CAMINO|Eliminado|Knocked out|❌/
    const snapshot = roundRobinFinalSnapshot(competition, 'finished')
    const shared: string[] = []
    const anchorClick = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      shared.push(this.href)
    })
    const canvas = recordHeadlineCardCanvas()
    try {
      for (const viewer of [
        { playerId: 'p1', name: 'Host', expected: runnerUp },
        { playerId: 'p2', name: 'Rival', expected: { ...champion, summary: null } },
      ]) {
        setLang(lang)
        const session = { roomCode: 'ABC123', playerId: viewer.playerId, playerToken: `token-${viewer.playerId}` }
        multiplayerMocks.sessions.set('ABC123', session)
        multiplayerMocks.request.mockImplementation(async (action: string) => {
          if (action === 'join_room') return { ok: true, snapshot, session }
          if (action === 'list_chat') return { ok: true, messages: [] }
          if (action === 'heartbeat') return { ok: true }
          return { ok: true, rooms: [], activeRooms: [] }
        })
        const view = renderMultiplayer(authValue({ paid: true, displayName: viewer.name }), { initialCode: 'ABC123' })

        const panel = await waitFor(() => {
          const el = view.container.querySelector('.multiplayer-headline-panel') as HTMLElement | null
          expect(el).toBeTruthy()
          return el!
        })
        expect(within(panel).getByRole('heading', { level: 2 }).textContent).toBe(viewer.expected.headline)
        if (viewer.expected.summary) expect(panel.textContent).toContain(viewer.expected.summary)
        expect(panel.textContent).not.toMatch(knockoutCopy)

        fireEvent.click(within(panel).getByRole('button', { name: openHeadline }))
        const paper = await waitFor(() => {
          const el = view.container.querySelector('.multiplayer-final-paper') as HTMLElement | null
          expect(el).toBeTruthy()
          return el!
        })
        expect(paper.querySelector('.perfect-stamp')?.textContent).toBe(viewer.expected.stamp)
        expect(paper.querySelector('.final-headline')?.textContent).toBe(viewer.expected.headline)
        const result = paper.querySelectorAll('.dr-stat')[3]
        expect(result?.querySelector('.dr-v')?.textContent).toBe(viewer.expected.result[0])
        expect(result?.querySelector('.dr-k')?.textContent).toBe(viewer.expected.result[1])
        expect(paper.textContent).not.toMatch(knockoutCopy)

        // The shared text carries the same headline.
        fireEvent.click(within(paper).getByRole('button', { name: 'WhatsApp' }))
        await waitFor(() => expect(shared.at(-1)).toMatch(/^https:\/\/wa\.me\//))
        const text = new URL(shared.at(-1)!).searchParams.get('text') ?? ''
        expect(text).toContain(`${viewer.name}: ${viewer.expected.headline}`)
        expect(text).not.toMatch(knockoutCopy)
        shared.length = 0

        // So does the image: the place (the trophy for the champion) in the result cell, and the
        // champion's line after a trophy, never after the place.
        canvas.cards.length = 0
        fireEvent.click(within(paper).getByRole('button', { name: saveImage }))
        const drawn = await waitFor(() => {
          const card = canvas.cards.at(-1)
          expect(card).toBeTruthy()
          return card!
        })
        const [resultValue, resultLabel] = viewer.expected.result
        expect(drawn).toContain(viewer.expected.stamp)
        expect(drawn[drawn.indexOf(resultLabel!.toUpperCase()) - 1]).toBe(resultValue)
        expect(headlineCardFootLines(drawn, resultLabel!, lineup)).toEqual([verdict])
        expect(drawn.join('\n')).not.toMatch(knockoutCopy)

        view.unmount()
        multiplayerMocks.request.mockReset()
        multiplayerMocks.sessions.clear()
      }
    } finally {
      anchorClick.mockRestore()
      canvas.restore()
    }
  })

  it.each((['brasileirao', 'brasileirao2026', 'english'] as const).flatMap((competition) => [
    { competition, lang: 'pt' as const, headline: 'Você terminou em 2º' },
    { competition, lang: 'en' as const, headline: 'You finished 2nd' },
    { competition, lang: 'es' as const, headline: 'Terminaste 2º' },
  ]))('shows no knockout notice after the last $competition round and still readies the seat ($lang)', async ({ competition, lang, headline }) => {
    setLang(lang)
    const snapshot = roundRobinFinalSnapshot(competition, 'live')
    const ready: MultiplayerSnapshot = {
      ...snapshot,
      room: { ...snapshot.room, live_state: { ...snapshot.room.live_state!, readyPlayerIds: ['p1'] } },
    }
    const session = { roomCode: 'ABC123', playerId: 'p1', playerToken: 'token-p1' }
    multiplayerMocks.sessions.set('ABC123', session)
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'join_room') return { ok: true, snapshot, session }
      if (action === 'mark_live_ready') return { ok: true, snapshot: ready }
      if (action === 'list_chat') return { ok: true, messages: [] }
      if (action === 'heartbeat') return { ok: true }
      return { ok: true, rooms: [], activeRooms: [] }
    })

    const { container } = renderMultiplayer(authValue({ paid: true, displayName: 'Host' }), { initialCode: 'ABC123' })

    await waitFor(() => expect(container.querySelector('.multiplayer-headline-panel h2')?.textContent).toBe(headline))
    // Host lost the last match 1-3 away, but a league match knocks nobody out.
    const broadcast = container.querySelector('.room-broadcast-grid .multiplayer-broadcast') as HTMLElement | null
    expect(broadcast?.textContent).toContain('Host')
    expect(broadcast?.textContent).not.toMatch(/caiu|went out|Caíste/)
    expect(container.querySelector('.multiplayer-elimination-note')).toBeNull()
    // The campaign is over all the same, so the seat readies itself for the end of the room.
    await waitFor(() => expect(multiplayerMocks.request).toHaveBeenCalledWith('mark_live_ready', expect.objectContaining({ playerId: 'p1' })))
    expect(container.querySelector('.multiplayer-elimination-note')).toBeNull()
  })

  it.each([
    {
      competition: 'champions' as const,
      league: 'champions' as const,
      mode: 'champions' as const,
      capacity: 36,
      stageLabel: 'play-off',
      nextStageLabel: 'Oitavas',
      roomHeading: /Champions League/,
      knockoutNote: /Level aggregate goes to extra time and penalties/i,
    },
    {
      competition: 'libertadores' as const,
      league: 'libertadores' as const,
      mode: 'libertadores' as const,
      capacity: 32,
      stageLabel: 'Oitavas',
      nextStageLabel: 'Quartas',
      roomHeading: /Copa Libertadores/,
      knockoutNote: /Level aggregate goes straight to penalties/i,
    },
  ])('renders $competition two-legged bracket ties as one aggregate card', async ({
    competition,
    league,
    mode,
    capacity,
    stageLabel,
    nextStageLabel,
    roomHeading,
    knockoutNote,
  }) => {
    const base = liveSnapshot()
    const session = { roomCode: 'ABC123', playerId: 'p1', playerToken: 'token-1' }
    const firstLeg = {
      id: 'r9-m1',
      tieId: `${competition}-knockout-1`,
      tieLeg: 1 as const,
      homePlayerId: 'p2',
      awayPlayerId: 'p1',
      homeName: 'Rival',
      awayName: 'Host',
      homeGoals: 1,
      awayGoals: 0,
      winnerPlayerId: null,
      note: null,
    }
    const secondLeg = {
      id: 'r10-m1',
      tieId: `${competition}-knockout-1`,
      tieLeg: 2 as const,
      homePlayerId: 'p1',
      awayPlayerId: 'p2',
      homeName: 'Host',
      awayName: 'Rival',
      homeGoals: 1,
      awayGoals: 0,
      aggregateHomeGoals: 1,
      aggregateAwayGoals: 1,
      penaltyHomeGoals: 4,
      penaltyAwayGoals: 3,
      winnerPlayerId: 'p1',
      note: 'penaltis',
    }
    const pendingRound = {
      id: 'preview-Oitavas-1',
      homePlayerId: 'p1',
      awayPlayerId: 'p3',
      homeName: 'Host',
      awayName: 'Lia',
      homeGoals: null,
      awayGoals: null,
      winnerPlayerId: null,
      note: null,
    }
    const snapshot: MultiplayerSnapshot = {
      ...base,
      players: base.players.map((player) => player.id === 'p1'
        ? { ...player, is_member: true }
        : player),
      room: {
        ...base.room,
        status: 'ready',
        competition,
        league,
        mode,
        capacity,
        current_round: 10,
        live_state: {
          ...base.room.live_state!,
          roundNumber: 10,
          label: `${stageLabel} — volta`,
          createdAt: new Date(Date.now() - 60_000).toISOString(),
          phase: 'knockout',
          knockoutStageLabel: stageLabel,
          knockoutLeg: 2,
          fixtures: [{ ...secondLeg, events: [] }],
          advancingPlayerIds: ['p1'],
          bracket: [
            { label: stageLabel, fixtures: [firstLeg, secondLeg] },
            { label: nextStageLabel, fixtures: [pendingRound] },
          ],
        },
      },
    }
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'join_room') return { ok: true, snapshot, session }
      if (action === 'list_chat') return { ok: true, messages: [] }
      if (action === 'heartbeat') return { ok: true }
      return { ok: true, rooms: [], activeRooms: [] }
    })

    const { container } = renderMultiplayer(authValue({ paid: true }))
    fireEvent.change(screen.getByLabelText(/Room code/i), { target: { value: 'ABC123' } })
    fireEvent.click(screen.getByRole('button', { name: /Join room/i }))

    expect(await screen.findByText(roomHeading)).toBeTruthy()
    await waitFor(() => expect(container.querySelector('.bracket .tie-row.two-leg-tie')).toBeTruthy())
    const bracketCols = Array.from(container.querySelectorAll<HTMLElement>('.bracket .bracket-col'))
    expect(bracketCols.length).toBeGreaterThan(0)
    expect(bracketCols.every((col) => col.querySelectorAll('.tie-row').length === 1)).toBe(true)

    const tieCard = container.querySelector('.bracket .tie-row.two-leg-tie') as HTMLElement
    expect(Array.from(tieCard.querySelectorAll('.team-name-copy')).map((node) => node.textContent)).toEqual(['Host', 'Rival'])
    expect(within(tieCard).getByText('1st leg')).toBeTruthy()
    expect(within(tieCard).getByText('2nd leg')).toBeTruthy()
    expect(within(tieCard).getByText('agg.')).toBeTruthy()
    expect(within(tieCard).getByText('pens 4-3')).toBeTruthy()

    const [hostRow, rivalRow] = Array.from(tieCard.querySelectorAll<HTMLElement>('.tie-team-line'))
    expect(hostRow.classList.contains('winner')).toBe(true)
    expect(rivalRow.classList.contains('winner')).toBe(false)
    expect(Array.from(hostRow.querySelectorAll('strong')).map((node) => node.textContent)).toEqual(['0', '1', '1'])
    expect(Array.from(rivalRow.querySelectorAll('strong')).map((node) => node.textContent)).toEqual(['1', '0', '1'])

    const pendingTieCard = container.querySelector('.bracket .tie-row.pending-two-leg-tie') as HTMLElement | null
    expect(pendingTieCard).toBeTruthy()
    expect(within(pendingTieCard!).getByText('1st leg')).toBeTruthy()
    expect(within(pendingTieCard!).getByText('2nd leg')).toBeTruthy()
    expect(within(pendingTieCard!).getByText('agg.')).toBeTruthy()
    expect(pendingTieCard!.textContent).not.toContain('×')
    expect(Array.from(pendingTieCard!.querySelectorAll('strong')).map((node) => node.textContent)).toEqual(['—', '—', '—', '—', '—', '—'])
    const memberLabel = pendingTieCard!.querySelector('.team-name-label.is-member') as HTMLElement | null
    expect(memberLabel).toBeTruthy()
    expect(within(memberLabel!).getByText('Host', { selector: '.team-name-copy' })).toBeTruthy()
    expect(screen.getByText(knockoutNote)).toBeTruthy()
  })

  it('blocks profane room chat locally without sending it', async () => {
    const snapshot = liveSnapshot()
    const session = { roomCode: 'ABC123', playerId: 'p1', playerToken: 'token-1' }
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'join_room') return { ok: true, snapshot, session }
      if (action === 'list_chat') return { ok: true, messages: [] }
      if (action === 'heartbeat') return { ok: true }
      if (action === 'send_chat') {
        return {
          ok: true,
          messages: [{
            id: 'msg-1',
            room_id: 'room-1',
            player_id: 'p1',
            display_name: 'Host',
            body: 'should not send',
            created_at: new Date().toISOString(),
          }],
        }
      }
      return { ok: true, rooms: [], activeRooms: [] }
    })

    renderMultiplayer(authValue({ paid: true, displayName: 'Host' }))
    fireEvent.change(screen.getByLabelText(/Room code/i), { target: { value: 'ABC123' } })
    fireEvent.click(screen.getByRole('button', { name: /Join room/i }))

    expect(await screen.findByRole('heading', { name: /World Cup · Classic/ })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /Chat/i }))
    const chat = screen.getByRole('region', { name: /Room chat/i })
    const input = within(chat).getByPlaceholderText(/Send a message/i) as HTMLInputElement

    fireEvent.change(input, { target: { value: 'e5tupr4dor' } })
    fireEvent.click(within(chat).getByRole('button', { name: 'Send' }))

    const warning = await within(chat).findByRole('alert')
    expect(warning.textContent).toContain('Send a message without insults')
    expect(multiplayerMocks.request.mock.calls.some(([action]) => action === 'send_chat')).toBe(false)

    fireEvent.change(input, { target: { value: 'good match' } })
    expect(within(chat).queryByRole('alert')).toBeNull()
  })

  it('keeps chat history and page position when new room activity arrives', async () => {
    const snapshot = liveSnapshot()
    const session = { roomCode: 'ABC123', playerId: 'p1', playerToken: 'token-1' }
    let invalidateChat: (() => void) | undefined
    let count = 1
    multiplayerMocks.watch.mockImplementation(async (_roomId, _code, _onChange, _onError, _getCached, onChatChange) => {
      invalidateChat = onChatChange
      return () => {}
    })
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'join_room') return { ok: true, snapshot, session }
      if (action === 'list_chat') {
        // The chat history answers over the network: after the task in which the screen entered the
        // room and set the timer that empties the chat of the previous room. An answer inside that
        // task would be emptied by the timer.
        await new Promise((resolve) => setTimeout(resolve, 0))
        return { ok: true, messages: Array.from({ length: count }, (_, index) => ({
          id: `reading-${index}`, room_id: 'room-1', player_id: 'p2', display_name: 'Rival',
          body: `reading message ${index}`, created_at: new Date(Date.UTC(2026, 6, 2, 10, 0, index)).toISOString(),
        })) }
      }
      return { ok: true, rooms: [], activeRooms: [] }
    })
    renderMultiplayer(authValue({ paid: true, displayName: 'Host' }))
    fireEvent.change(screen.getByLabelText(/Room code/i), { target: { value: 'ABC123' } })
    fireEvent.click(screen.getByRole('button', { name: /Join room/i }))
    await screen.findByRole('heading', { name: /World Cup · Classic/ })
    fireEvent.click(screen.getByRole('button', { name: /Chat/i }))
    await screen.findByText('reading message 0')
    // The history stays once the room has settled: it is not a text that shows and goes.
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 40)) })
    expect(screen.getByText('reading message 0')).toBeTruthy()
    const pane = document.querySelector('.chat-messages') as HTMLDivElement
    Object.defineProperties(pane, { scrollHeight: { configurable: true, value: 1200 }, clientHeight: { configurable: true, value: 300 } })
    pane.scrollTop = 25
    fireEvent.scroll(pane)
    const pageScroll = vi.mocked(HTMLElement.prototype.scrollIntoView)
    pageScroll.mockClear()
    count = 2
    act(() => invalidateChat?.())
    await screen.findByText('reading message 1')
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 40)) })
    expect(pane.scrollTop).toBe(25)
    expect(pageScroll).not.toHaveBeenCalled()
    pane.scrollTop = 900
    fireEvent.scroll(pane)
    count = 3
    act(() => invalidateChat?.())
    await screen.findByText('reading message 2')
    await waitFor(() => expect(pane.scrollTop).toBe(1200))
    expect(pageScroll).not.toHaveBeenCalled()
  })

  it('caps room chat history to the latest messages', async () => {
    const snapshot = liveSnapshot()
    const session = { roomCode: 'ABC123', playerId: 'p1', playerToken: 'token-1' }
    const messages = Array.from({ length: 45 }, (_, index) => ({
      id: `msg-${index}`,
      room_id: 'room-1',
      player_id: index % 2 === 0 ? 'p1' : 'p2',
      display_name: index % 2 === 0 ? 'Host' : 'Rival',
      body: `message ${String(index).padStart(2, '0')}`,
      created_at: new Date(Date.UTC(2026, 6, 2, 10, 0, index)).toISOString(),
    }))
    const chatHistory = deferred<{ ok: true; messages: typeof messages }>()
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'join_room') return { ok: true, snapshot, session }
      if (action === 'list_chat') return chatHistory.promise
      if (action === 'heartbeat') return { ok: true }
      return { ok: true, rooms: [], activeRooms: [] }
    })

    renderMultiplayer(authValue({ paid: true, displayName: 'Host' }))
    fireEvent.change(screen.getByLabelText(/Room code/i), { target: { value: 'ABC123' } })
    fireEvent.click(screen.getByRole('button', { name: /Join room/i }))

    expect(await screen.findByRole('heading', { name: /World Cup · Classic/ })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /Chat/i }))
    const chat = screen.getByRole('region', { name: /Room chat/i })
    await waitFor(() => expect(multiplayerMocks.request.mock.calls.some(([action]) => action === 'list_chat')).toBe(true))
    await act(async () => {
      chatHistory.resolve({ ok: true, messages })
      await chatHistory.promise
    })

    await waitFor(() => {
      expect(within(chat).getByText('message 44')).toBeTruthy()
      expect(within(chat).queryByText('message 00')).toBeNull()
      expect(within(chat).queryByText('message 04')).toBeNull()
      expect(within(chat).getByText('message 05')).toBeTruthy()
    })
  })

  it('sends the latest chat cursor and merges legacy full responses with cursor deltas', async () => {
    const snapshot = liveSnapshot()
    const session = { roomCode: 'ABC123', playerId: 'p1', playerToken: 'token-1' }
    const messages = [
      {
        id: '10000000-0000-4000-8000-000000000001',
        room_id: 'room-1',
        player_id: 'p1',
        display_name: 'Host',
        body: 'first message',
        created_at: '2026-07-02T10:00:01.000Z',
      },
      {
        id: '10000000-0000-4000-8000-000000000002',
        room_id: 'room-1',
        player_id: 'p2',
        display_name: 'Rival',
        body: 'legacy full response',
        created_at: '2026-07-02T10:00:02.000Z',
      },
      {
        id: '10000000-0000-4000-8000-000000000003',
        room_id: 'room-1',
        player_id: 'p2',
        display_name: 'Rival',
        body: 'delta response',
        created_at: '2026-07-02T10:00:03.000Z',
      },
    ]
    let listChatRequests = 0
    let refreshChat: (() => void) | undefined
    multiplayerMocks.watch.mockImplementation(async (
      _roomId: string,
      _code: string,
      _onChange: (next: MultiplayerSnapshot) => void,
      _onError?: (error: Error) => void,
      _getCached?: () => MultiplayerSnapshot | null,
      onChatChange?: () => void,
    ) => {
      refreshChat = onChatChange
      return () => {}
    })
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'join_room') return { ok: true, snapshot, session }
      if (action === 'list_chat') {
        listChatRequests += 1
        if (listChatRequests === 1) return { ok: true, messages: [messages[0]] }
        if (listChatRequests === 2) return { ok: true, messages: messages.slice(0, 2) }
        return {
          ok: true,
          messages: [messages[2]],
          chatDelta: true,
          chatCursor: { id: messages[2].id, createdAt: messages[2].created_at },
          chatHasMore: false,
        }
      }
      if (action === 'heartbeat') return { ok: true }
      return { ok: true, rooms: [], activeRooms: [] }
    })

    renderMultiplayer(authValue({ paid: true, displayName: 'Host' }))
    fireEvent.change(screen.getByLabelText(/Room code/i), { target: { value: 'ABC123' } })
    fireEvent.click(screen.getByRole('button', { name: /Join room/i }))

    await waitFor(() => expect(listChatRequests).toBe(1))
    expect(refreshChat).toBeTypeOf('function')
    const firstPayload = multiplayerMocks.request.mock.calls.find(([action]) => action === 'list_chat')?.[1]
    expect(firstPayload).not.toHaveProperty('chatCursor')

    act(() => refreshChat?.())
    await waitFor(() => expect(listChatRequests).toBe(2))
    const secondPayload = multiplayerMocks.request.mock.calls.filter(([action]) => action === 'list_chat')[1]?.[1]
    expect(secondPayload).toMatchObject({
      chatCursor: { id: messages[0].id, createdAt: messages[0].created_at },
    })

    act(() => refreshChat?.())
    await waitFor(() => expect(listChatRequests).toBe(3))
    const thirdPayload = multiplayerMocks.request.mock.calls.filter(([action]) => action === 'list_chat')[2]?.[1]
    expect(thirdPayload).toMatchObject({
      chatCursor: { id: messages[1].id, createdAt: messages[1].created_at },
    })

    fireEvent.click(screen.getByRole('button', { name: /Chat/i }))
    const chat = screen.getByRole('region', { name: /Room chat/i })
    expect(within(chat).getAllByText('first message')).toHaveLength(1)
    expect(within(chat).getByText('legacy full response')).toBeTruthy()
    expect(within(chat).getByText('delta response')).toBeTruthy()
  })

  it('coalesces overlapping chat invalidations into one follow-up history request', async () => {
    const snapshot = liveSnapshot()
    const session = { roomCode: 'ABC123', playerId: 'p1', playerToken: 'token-1' }
    const firstHistory = deferred<{ ok: true; messages: [] }>()
    let chatRequests = 0
    let invalidateChat: (() => void) | undefined
    multiplayerMocks.watch.mockImplementation(async (
      _roomId: string,
      _code: string,
      _onChange: (next: MultiplayerSnapshot) => void,
      _onError?: (error: Error) => void,
      _getCached?: () => MultiplayerSnapshot | null,
      onChatChange?: () => void,
    ) => {
      invalidateChat = onChatChange
      return () => {}
    })
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'join_room') return { ok: true, snapshot, session }
      if (action === 'list_chat') {
        chatRequests += 1
        return chatRequests === 1 ? firstHistory.promise : { ok: true, messages: [] }
      }
      if (action === 'heartbeat') return { ok: true }
      return { ok: true, rooms: [], activeRooms: [] }
    })

    renderMultiplayer(authValue({ paid: true, displayName: 'Host' }))
    fireEvent.change(screen.getByLabelText(/Room code/i), { target: { value: 'ABC123' } })
    fireEvent.click(screen.getByRole('button', { name: /Join room/i }))

    expect(await screen.findByRole('heading', { name: /World Cup · Classic/ })).toBeTruthy()
    await waitFor(() => expect(chatRequests).toBe(1))
    expect(invalidateChat).toBeTypeOf('function')
    act(() => {
      invalidateChat?.()
      invalidateChat?.()
    })
    expect(chatRequests).toBe(1)

    await act(async () => {
      firstHistory.resolve({ ok: true, messages: [] })
      await firstHistory.promise
    })
    await waitFor(() => expect(chatRequests).toBe(2))
    await Promise.resolve()
    expect(chatRequests).toBe(2)
  })

  // The tests below share two rooms whose chat the test answers by hand. A room change must empty the
  // room chat and its unread count, and from then on the chat belongs to the next room: nothing that
  // runs or answers late may empty it again or bring a line of the room the player left. setTimeout
  // is faked, so the test decides whether the timers set by a room change run, and when.
  // Call it with setTimeout faked.
  function renderTwoChatRooms({ strict = false } = {}) {
    const roomSnapshot = (id: string, code: string) => {
      const snapshot = liveSnapshot()
      return {
        ...snapshot,
        room: { ...snapshot.room, id, code },
        players: snapshot.players.map((player) => ({ ...player, room_id: id })),
      }
    }
    const rooms: Record<string, MultiplayerSnapshot> = {
      AAA111: roomSnapshot('room-a', 'AAA111'),
      BBB222: roomSnapshot('room-b', 'BBB222'),
    }
    const chatMessage = (code: string, id: string, body: string, second: number, playerId = 'p2') => ({
      id,
      room_id: rooms[code].room.id,
      player_id: playerId,
      display_name: playerId === 'p1' ? 'Host' : 'Rival',
      body,
      created_at: new Date(Date.UTC(2026, 6, 2, 10, 0, second)).toISOString(),
    })
    type ChatAnswer = { ok: true; messages: ReturnType<typeof chatMessage>[] }
    // Every list_chat and send_chat answer is released by hand, in the order the test needs.
    const chatAnswers: Record<string, ReturnType<typeof deferred<ChatAnswer>>[]> = { AAA111: [], BBB222: [] }
    const chatAnswer = (code: string, index: number) => (chatAnswers[code][index] ??= deferred<ChatAnswer>())
    const chatRequests: Record<string, number> = { AAA111: 0, BBB222: 0 }
    const sentAnswers: Record<string, ReturnType<typeof deferred<ChatAnswer>>> = {
      AAA111: deferred<ChatAnswer>(),
      BBB222: deferred<ChatAnswer>(),
    }
    const sendRequests: Record<string, number> = { AAA111: 0, BBB222: 0 }
    const invalidateChat: Record<string, (() => void) | undefined> = {}
    // What each room's connection calls when it has chat to deliver.
    const deliverChat: Record<string, RoomConnectionHandlers['onChat']> = {}
    const connect = multiplayerMocks.connect.getMockImplementation()!
    multiplayerMocks.connect.mockImplementation(async (options: RoomConnectionOptions, handlers: RoomConnectionHandlers) => {
      deliverChat[options.code] = handlers.onChat
      return connect(options, handlers)
    })
    multiplayerMocks.watch.mockImplementation(async (_roomId, code: string, _onChange, _onError, _getCached, onChatChange) => {
      invalidateChat[code] = onChatChange
      return () => {}
    })
    multiplayerMocks.request.mockImplementation(async (action: string, payload?: { code?: string }) => {
      const code = payload?.code ?? ''
      if (action === 'join_room') {
        return { ok: true, snapshot: rooms[code], session: { roomCode: code, playerId: 'p1', playerToken: 'token-1' } }
      }
      if (action === 'list_chat') {
        chatRequests[code] += 1
        return chatAnswer(code, chatRequests[code] - 1).promise
      }
      if (action === 'send_chat') {
        sendRequests[code] += 1
        return sentAnswers[code].promise
      }
      return { ok: true, rooms: [], activeRooms: [] }
    })
    const answerChat = async (code: string, index: number, messages: ChatAnswer['messages']) => {
      await untilOnRealClock(() => expect(chatRequests[code]).toBeGreaterThan(index))
      await act(async () => {
        chatAnswer(code, index).resolve({ ok: true, messages })
        await chatAnswer(code, index).promise
      })
    }
    const answerSentChat = async (code: string, message: ChatAnswer['messages'][number]) => {
      await untilOnRealClock(() => expect(sendRequests[code]).toBe(1))
      await act(async () => {
        sentAnswers[code].resolve({ ok: true, messages: [message] })
        await sentAnswers[code].promise
      })
    }
    const joinByCode = async (code: string) => {
      fireEvent.change(screen.getByLabelText(/Room code/i), { target: { value: code } })
      fireEvent.click(screen.getByRole('button', { name: /Join room/i }))
      await untilOnRealClock(() => expect(screen.getByRole('heading', { name: /World Cup · Classic/ })).toBeTruthy())
    }
    // Back to the lobby, keeping the seat.
    const leaveRoom = async () => {
      fireEvent.click(screen.getByRole('button', { name: /Leave room/i }))
      fireEvent.click(within(screen.getByRole('dialog', { name: 'Leave the room' })).getByRole('button', { name: 'Just leave (keep my seat)' }))
      await untilOnRealClock(() => expect(screen.getByLabelText(/Room code/i)).toBeTruthy())
    }
    const openChat = () => {
      fireEvent.click(screen.getByRole('button', { name: /^Chat/ }))
      return screen.getByRole('region', { name: /Room chat/i })
    }
    const collapseChat = (chat: HTMLElement) => {
      fireEvent.click(within(chat).getByRole('button', { name: 'collapse chat' }))
    }
    // What a player reads in the room chat: the players' lines, without the room notices.
    const chatLines = (chat: HTMLElement) =>
      Array.from(chat.querySelectorAll('.chat-line:not(.is-system) > span'), (line) => line.textContent)
    const unreadBadge = () => document.querySelector('.chat-fab .chat-unread-dot')?.textContent ?? null
    // The chat as the player finds it: the unread count on the closed chat, then its lines.
    const readChat = () => {
      const unread = unreadBadge()
      const chat = openChat()
      const lines = chatLines(chat)
      collapseChat(chat)
      return { unread, lines }
    }

    renderMultiplayer(authValue({ paid: true, displayName: 'Host' }), {}, strict)

    return {
      chatMessage,
      answerChat,
      answerSentChat,
      invalidateChat: (code: string) => act(() => invalidateChat[code]?.()),
      deliverChat: (code: string, messages: ChatAnswer['messages']) => act(() => deliverChat[code]?.(messages, true)),
      joinByCode,
      leaveRoom,
      openChat,
      collapseChat,
      chatLines,
      unreadBadge,
      readChat,
    }
  }

  it('counts each incoming chat line once under StrictMode', async () => {
    const rooms = renderTwoChatRooms({ strict: true })
    await rooms.joinByCode('AAA111')
    await rooms.answerChat('AAA111', 0, [])
    rooms.collapseChat(rooms.openChat())

    const first = rooms.chatMessage('AAA111', 'a-1', 'First new message', 1)
    const second = rooms.chatMessage('AAA111', 'a-2', 'Second new message', 2)
    rooms.deliverChat('AAA111', [first])
    expect(rooms.unreadBadge()).toBe('1')
    rooms.deliverChat('AAA111', [first, second])
    expect(rooms.readChat()).toEqual({ unread: '2', lines: [first.body, second.body] })
    expect(rooms.unreadBadge()).toBeNull()
  })

  // The first room in the usual order (the timers of each room change run before the chat answers),
  // then the next room in the other order: its history and one live message land, and the timers set
  // by that room change have not run yet. The caller decides when they run.
  async function enterNextRoomWithChatAheadOfTimers() {
    const rooms = renderTwoChatRooms()

    await rooms.joinByCode('AAA111')
    act(() => { vi.advanceTimersByTime(1_000) })
    await rooms.answerChat('AAA111', 0, [rooms.chatMessage('AAA111', 'a-1', 'previous room message', 1)])
    const previousChat = rooms.openChat()
    await untilOnRealClock(() => expect(rooms.chatLines(previousChat)).toEqual(['previous room message']))
    rooms.collapseChat(previousChat)

    // Its timers run too, so nothing is left over from this room.
    await rooms.leaveRoom()
    act(() => { vi.advanceTimersByTime(1_000) })

    // From here on no timer runs, and the chat answers.
    await rooms.joinByCode('BBB222')
    await rooms.answerChat('BBB222', 0, [
      rooms.chatMessage('BBB222', 'b-1', 'next room history 1', 2),
      rooms.chatMessage('BBB222', 'b-2', 'next room history 2', 3),
    ])
    rooms.invalidateChat('BBB222')
    await rooms.answerChat('BBB222', 1, [rooms.chatMessage('BBB222', 'b-3', 'next room live message', 4)])

    return rooms
  }

  it('shows the next room chat when its history answers before the room-change timers run', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const room = await enterNextRoomWithChatAheadOfTimers()
      // History does not count as unread, the live message from the rival does.
      await untilOnRealClock(() => expect(room.unreadBadge()).toBe('1'))
      expect(room.chatLines(room.openChat())).toEqual([
        'next room history 1',
        'next room history 2',
        'next room live message',
      ])
    } finally {
      vi.useRealTimers()
    }
  })

  // The room change used to empty the chat on a 0 ms timer. When that timer ran after the next
  // room's chat had answered, it emptied that chat and zeroed its unread count, and the history never
  // came back (later reads send the chat cursor, so the server only returns newer messages).
  it('keeps the next room chat and its unread count when the room-change timers run late', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const room = await enterNextRoomWithChatAheadOfTimers()
      await untilOnRealClock(() => expect(room.unreadBadge()).toBe('1'))

      // The timers of the room change run only now.
      act(() => { vi.advanceTimersByTime(1_000) })

      expect(room.readChat()).toEqual({
        unread: '1',
        lines: ['next room history 1', 'next room history 2', 'next room live message'],
      })
    } finally {
      vi.useRealTimers()
    }
  })

  it('opens the next room with an empty chat and no unread count when no timer runs between the rooms', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const rooms = renderTwoChatRooms()

      await rooms.joinByCode('AAA111')
      await rooms.answerChat('AAA111', 0, [rooms.chatMessage('AAA111', 'a-1', 'previous room history', 1)])
      rooms.invalidateChat('AAA111')
      await rooms.answerChat('AAA111', 1, [rooms.chatMessage('AAA111', 'a-2', 'previous room live message', 2)])
      await untilOnRealClock(() => expect(rooms.unreadBadge()).toBe('1'))

      await rooms.leaveRoom()
      await rooms.joinByCode('BBB222')

      // Before the next room's chat answers.
      expect(rooms.readChat()).toEqual({ unread: null, lines: [] })

      await rooms.answerChat('BBB222', 0, [rooms.chatMessage('BBB222', 'b-1', 'next room history', 3)])
      rooms.invalidateChat('BBB222')
      await rooms.answerChat('BBB222', 1, [
        rooms.chatMessage('BBB222', 'b-2', 'next room live message 1', 4),
        rooms.chatMessage('BBB222', 'b-3', 'next room live message 2', 5),
      ])
      await untilOnRealClock(() => expect(rooms.unreadBadge()).toBe('2'))
      expect(rooms.readChat()).toEqual({
        unread: '2',
        lines: ['next room history', 'next room live message 1', 'next room live message 2'],
      })
    } finally {
      vi.useRealTimers()
    }
  })

  // A room's connection is closed by an effect, after the screen already shows the next room. An
  // answer it was waiting for can be delivered in between.
  it('ignores chat delivered by the previous room connection after the room changed', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const rooms = renderTwoChatRooms()

      await rooms.joinByCode('AAA111')
      act(() => { vi.advanceTimersByTime(1_000) })
      await rooms.answerChat('AAA111', 0, [])
      await rooms.leaveRoom()
      act(() => { vi.advanceTimersByTime(1_000) })
      await rooms.joinByCode('BBB222')
      act(() => { vi.advanceTimersByTime(1_000) })
      await rooms.answerChat('BBB222', 0, [rooms.chatMessage('BBB222', 'b-1', 'next room history', 2)])

      rooms.deliverChat('AAA111', [rooms.chatMessage('AAA111', 'a-1', 'previous room late message', 3)])
      rooms.deliverChat('BBB222', [rooms.chatMessage('BBB222', 'b-2', 'next room live message', 4)])

      await untilOnRealClock(() => expect(rooms.unreadBadge()).toBe('1'))
      expect(rooms.readChat()).toEqual({
        unread: '1',
        lines: ['next room history', 'next room live message'],
      })
    } finally {
      vi.useRealTimers()
    }
  })

  it('ignores the answer to a message sent in the previous room when it lands in the next room', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const rooms = renderTwoChatRooms()

      await rooms.joinByCode('AAA111')
      act(() => { vi.advanceTimersByTime(1_000) })
      await rooms.answerChat('AAA111', 0, [])
      const previousChat = rooms.openChat()
      fireEvent.change(within(previousChat).getByPlaceholderText(/Send a message/i), { target: { value: 'sent in the previous room' } })
      fireEvent.click(within(previousChat).getByRole('button', { name: 'Send' }))
      rooms.collapseChat(previousChat)

      await rooms.leaveRoom()
      act(() => { vi.advanceTimersByTime(1_000) })
      await rooms.joinByCode('BBB222')
      act(() => { vi.advanceTimersByTime(1_000) })
      await rooms.answerChat('BBB222', 0, [rooms.chatMessage('BBB222', 'b-1', 'next room history', 2)])

      await rooms.answerSentChat('AAA111', rooms.chatMessage('AAA111', 'a-sent', 'sent in the previous room', 3, 'p1'))

      const nextChat = rooms.openChat()
      await untilOnRealClock(() => expect(rooms.chatLines(nextChat)).toEqual(['next room history']))
      // The next room's own send still works and shows its line.
      fireEvent.change(within(nextChat).getByPlaceholderText(/Send a message/i), { target: { value: 'sent in the next room' } })
      fireEvent.click(within(nextChat).getByRole('button', { name: 'Send' }))
      await rooms.answerSentChat('BBB222', rooms.chatMessage('BBB222', 'b-sent', 'sent in the next room', 4, 'p1'))
      await untilOnRealClock(() => expect(rooms.chatLines(nextChat)).toEqual(['next room history', 'sent in the next room']))
    } finally {
      vi.useRealTimers()
    }
  })

  // A chat line belongs to the account that wrote it (author_user_key), and the chat shows it
  // through the seat that account holds now. The chat never reads its old messages again
  // (list_chat sends the chat cursor), so the lines the player already has follow the author's seat.
  function renderChatHistoryRoom(
    initial: MultiplayerSnapshot,
    history: Record<string, unknown>[],
    options: { playerId?: string; onOpenProfile?: (userKey: string) => void } = {},
  ) {
    const session = { roomCode: 'ABC123', playerId: options.playerId ?? 'p1', playerToken: 'token-1' }
    let pushSnapshot: ((snapshot: MultiplayerSnapshot) => void) | null = null
    let refreshChat: (() => void) | undefined
    // What the next read after the cursor answers, once.
    let lateMessages: Record<string, unknown>[] = []
    multiplayerMocks.request.mockImplementation(async (action: string, payload?: { chatCursor?: unknown }) => {
      if (action === 'join_room') return { ok: true, snapshot: initial, session }
      if (action === 'list_chat') {
        // The history comes once. Every later read is a delta after the cursor.
        if (!payload?.chatCursor) return { ok: true, messages: history }
        const messages = lateMessages
        lateMessages = []
        return { ok: true, messages, chatDelta: true }
      }
      if (action === 'heartbeat') return { ok: true }
      return { ok: true, rooms: [], activeRooms: [] }
    })
    multiplayerMocks.watch.mockImplementation(async (
      _roomId: string,
      _code: string,
      onChange: (snapshot: MultiplayerSnapshot) => void,
      _onError: unknown,
      _getCached: unknown,
      onChatChange?: () => void,
    ) => {
      pushSnapshot = onChange
      refreshChat = onChatChange
      return () => {}
    })
    renderMultiplayer(authValue({ paid: true, displayName: 'Host' }), { onOpenProfile: options.onOpenProfile ?? (() => {}) })
    fireEvent.change(screen.getByLabelText(/Room code/i), { target: { value: 'ABC123' } })
    fireEvent.click(screen.getByRole('button', { name: /Join room/i }))
    return {
      async openChat() {
        expect(await screen.findByRole('heading', { name: /World Cup · Classic/ })).toBeTruthy()
        await waitFor(() => expect(pushSnapshot).toBeTruthy())
        fireEvent.click(screen.getByRole('button', { name: /^Chat/ }))
        return screen.getByRole('region', { name: /Room chat/i })
      },
      pushSnapshot: (snapshot: MultiplayerSnapshot) => act(() => pushSnapshot?.(snapshot)),
      // A message that was read before the rename reached the database and lands after it.
      deliverLate: (messages: Record<string, unknown>[]) => {
        lateMessages = messages
        act(() => refreshChat?.())
      },
      // [author, text] of each player line, as the chat shows them.
      lines: (chat: HTMLElement) => Array.from(
        chat.querySelectorAll('.chat-line:not(.is-system)'),
        (node) => [node.querySelector('.team-name-copy')?.textContent, node.querySelector(':scope > span')?.textContent],
      ),
      // The player line with this text.
      line: (chat: HTMLElement, body: string) => {
        const node = Array.from(chat.querySelectorAll<HTMLElement>('.chat-line:not(.is-system)'))
          .find((item) => item.querySelector(':scope > span')?.textContent === body)
        expect(node).toBeTruthy()
        return node!
      },
      historyReads: () => multiplayerMocks.request.mock.calls
        .filter(([action, payload]) => action === 'list_chat' && !(payload as { chatCursor?: unknown }).chatCursor).length,
      requests: (action: string) => multiplayerMocks.request.mock.calls
        .filter(([sent]) => sent === action)
        .map(([, payload]) => payload as Record<string, unknown>),
    }
  }
  // `author` is the account the server stored with the message. Left out, the line is one of a
  // function older than the stored author.
  const chatLine = (
    id: string,
    playerId: string,
    displayName: string,
    body: string,
    second: number,
    author?: string | null,
    isMember = false,
  ) => ({
    id,
    room_id: 'room-1',
    player_id: playerId,
    display_name: displayName,
    is_member: isMember,
    ...(author !== undefined ? { author_user_key: author } : {}),
    body,
    created_at: new Date(Date.UTC(2026, 6, 2, 10, 0, second)).toISOString(),
  })
  const RESET_NAME = 'JogadorC849AB12CD34EF56'
  const RIVAL_KEY = 'b'.repeat(64)
  const LIA_KEY = 'c'.repeat(64)
  const GONE_KEY = 'd'.repeat(64)
  // liveSnapshot() with the account of each seat, as the server sends them.
  const keyedSnapshot = (): MultiplayerSnapshot => {
    const base = liveSnapshot()
    const keys: Record<string, string> = { p1: 'e'.repeat(64), p2: RIVAL_KEY, p3: LIA_KEY }
    return { ...base, players: base.players.map((player) => ({ ...player, user_key: keys[player.id] ?? null })) }
  }

  it('shows the new name of an author on the chat lines the player already has', async () => {
    const before = keyedSnapshot()
    const after: MultiplayerSnapshot = {
      ...before,
      room: { ...before.room, updated_at: '2026-07-02T10:01:00.000Z' },
      players: before.players.map((player) => player.id === 'p2' ? { ...player, display_name: RESET_NAME } : player),
    }
    const room = renderChatHistoryRoom(before, [
      chatLine('msg-1', 'p2', 'Rival', 'written before the reset', 1, RIVAL_KEY),
      chatLine('msg-2', 'p3', 'Lia', 'written by another seat', 2, LIA_KEY),
      // The author of this line has no seat in the room any more.
      chatLine('msg-3', 'gone', 'Gone', 'written by a player who left', 3, GONE_KEY),
    ])
    const chat = await room.openChat()
    await waitFor(() => expect(room.lines(chat)).toEqual([
      ['Rival', 'written before the reset'],
      ['Lia', 'written by another seat'],
      ['Gone', 'written by a player who left'],
    ]))
    expect(within(chat).getByRole('button', { name: "open Rival's profile" })).toBeTruthy()

    room.pushSnapshot(after)

    await waitFor(() => expect(room.lines(chat)).toEqual([
      [RESET_NAME, 'written before the reset'],
      ['Lia', 'written by another seat'],
      ['Gone', 'written by a player who left'],
    ]))
    expect(within(chat).getByRole('button', { name: `open ${RESET_NAME}'s profile` })).toBeTruthy()
    expect(within(chat).queryByText('Rival')).toBeNull()
    // The line was not read again: the chat asked for the history once.
    expect(room.historyReads()).toBe(1)

    // A copy with the old name that lands after the rename follows its author too, and a line
    // written after the reset comes with the new name already.
    room.deliverLate([
      chatLine('msg-4', 'p2', 'Rival', 'read before the reset, delivered after', 4, RIVAL_KEY),
      chatLine('msg-5', 'p2', RESET_NAME, 'written after the reset', 5, RIVAL_KEY),
    ])
    await waitFor(() => expect(room.lines(chat).slice(3)).toEqual([
      [RESET_NAME, 'read before the reset, delivered after'],
      [RESET_NAME, 'written after the reset'],
    ]))
    expect(within(chat).queryByText('Rival')).toBeNull()
  })

  // In the lobby the row of a player who left goes to the next player who joins. The lines of the
  // player who left are not the new player's lines.
  it('keeps the name on the lines of a player whose lobby seat went to another player', async () => {
    const base = keyedSnapshot()
    const lobby: MultiplayerSnapshot = {
      ...base,
      room: { ...base.room, status: 'lobby', current_round: 0, live_state: null, started_at: null },
    }
    const taken: MultiplayerSnapshot = {
      ...lobby,
      room: { ...lobby.room, updated_at: '2026-07-02T10:01:00.000Z' },
      players: lobby.players.map((player) => player.id === 'p2'
        ? { ...player, display_name: 'Novato', user_key: GONE_KEY, joined_at: '2026-07-02T10:01:00.000Z' }
        : player),
    }
    const room = renderChatHistoryRoom(lobby, [chatLine('msg-1', 'p2', 'Rival', 'written by the player who left', 1, RIVAL_KEY)])
    const chat = await room.openChat()
    await waitFor(() => expect(room.lines(chat)).toEqual([['Rival', 'written by the player who left']]))

    room.pushSnapshot(taken)
    room.deliverLate([chatLine('msg-2', 'p2', 'Novato', 'written by the next player', 90, GONE_KEY)])
    await waitFor(() => expect(room.lines(chat)).toEqual([
      ['Rival', 'written by the player who left'],
      ['Novato', 'written by the next player'],
    ]))

    // The next player's name is reset: only that player's line follows.
    room.pushSnapshot({
      ...taken,
      room: { ...taken.room, updated_at: '2026-07-02T10:02:00.000Z' },
      players: taken.players.map((player) => player.id === 'p2' ? { ...player, display_name: RESET_NAME } : player),
    })
    await waitFor(() => expect(room.lines(chat)).toEqual([
      ['Rival', 'written by the player who left'],
      [RESET_NAME, 'written by the next player'],
    ]))
  })

  // Autora A wrote in the lobby and left. Ocupante B, a member, joined and took the same seat row
  // (p2): the messages of both carry player_id p2, and only the author says who wrote each.
  const AUTHOR_A_KEY = 'a1'.repeat(32)
  const OCCUPANT_B_KEY = 'b2'.repeat(32)
  const reusedSeatLobby = (viewer: Partial<MultiplayerPlayer> = {}): MultiplayerSnapshot => {
    const base = keyedSnapshot()
    return {
      ...base,
      room: { ...base.room, status: 'lobby', current_round: 0, live_state: null, started_at: null },
      players: base.players.map((player) => player.id === 'p2'
        ? { ...player, display_name: 'Ocupante B', user_key: OCCUPANT_B_KEY, is_member: true, joined_at: '2026-07-02T09:59:00.000Z' }
        : player.id === 'p1' ? { ...player, ...viewer } : player),
    }
  }
  const lineOfA = (author?: string | null) => chatLine('msg-a', 'p2', 'Autora A', 'written by A before leaving', 1, author)
  const lineOfB = (author?: string | null) => chatLine('msg-b', 'p2', 'Ocupante B', 'written by B on the same row', 2, author, true)
  const lineActions = (line: HTMLElement) => line.querySelector<HTMLButtonElement>('.chat-player-actions')

  it('shows the line of a player who left as that player wrote it, not as the next holder of the seat row', async () => {
    const onOpenProfile = vi.fn()
    const room = renderChatHistoryRoom(reusedSeatLobby(), [lineOfA(AUTHOR_A_KEY), lineOfB(OCCUPANT_B_KEY)], { onOpenProfile })
    const chat = await room.openChat()
    await waitFor(() => expect(room.lines(chat)).toEqual([
      ['Autora A', 'written by A before leaving'],
      ['Ocupante B', 'written by B on the same row'],
    ]))

    // The line of A has nothing of B: no member badge, and the profile of A.
    const authorLine = room.line(chat, 'written by A before leaving')
    expect(authorLine.querySelector('.team-name-label')?.classList.contains('is-member')).toBe(false)
    expect(authorLine.querySelector('.member-flourish')).toBeNull()
    fireEvent.click(within(authorLine).getByRole('button', { name: "open Autora A's profile" }))
    expect(onOpenProfile.mock.calls).toEqual([[AUTHOR_A_KEY]])

    // The line of B keeps the badge and the profile of B.
    const occupantLine = room.line(chat, 'written by B on the same row')
    expect(occupantLine.querySelector('.team-name-label')?.classList.contains('is-member')).toBe(true)
    fireEvent.click(within(occupantLine).getByRole('button', { name: "open Ocupante B's profile" }))
    expect(onOpenProfile.mock.calls).toEqual([[AUTHOR_A_KEY], [OCCUPANT_B_KEY]])
  })

  it('opens for a player who left a sheet that reports the line and mutes that player, with no ban and no name reset', async () => {
    // The viewer is the admin: the sheet of a seat would offer the bans and the name resets.
    const room = renderChatHistoryRoom(reusedSeatLobby({ is_admin: true }), [lineOfA(AUTHOR_A_KEY), lineOfB(OCCUPANT_B_KEY)])
    const chat = await room.openChat()
    await waitFor(() => expect(room.lines(chat)).toHaveLength(2))

    const actions = lineActions(room.line(chat, 'written by A before leaving'))!
    expect(actions.getAttribute('aria-label')).toBe('Actions for Autora A')
    fireEvent.click(actions)
    const sheet = await screen.findByRole('dialog', { name: 'Actions for Autora A' })
    expect(within(sheet).getByText('This player left the room.')).toBeTruthy()
    expect(sheet.querySelector('.player-actions-name')?.textContent).toContain('Autora A')
    expect(sheet.querySelector('.player-actions-name .team-name-label')?.classList.contains('is-member')).toBe(false)
    expect(within(sheet).getByRole('heading', { name: 'Report' })).toBeTruthy()
    expect(within(sheet).getByRole('heading', { name: 'Mute' })).toBeTruthy()
    // Nothing that acts on a seat: this author holds none, and the seat of the line is B's.
    expect(within(sheet).queryByRole('heading', { name: /Moderation/ })).toBeNull()
    expect(within(sheet).queryByRole('button', { name: /Reset/ })).toBeNull()
    expect(within(sheet).queryByRole('button', { name: /Ban from chat|Unban/ })).toBeNull()
    expect(within(sheet).queryByRole('heading', { name: 'Medals' })).toBeNull()
    expect(within(sheet).queryByRole('heading', { name: 'Gift' })).toBeNull()
    expect(room.requests('player_profile')).toEqual([])
    expect(room.requests('chat_moderation_role')).toEqual([])

    fireEvent.change(within(sheet).getByLabelText('Report reason'), { target: { value: 'spam' } })
    fireEvent.click(within(sheet).getByRole('button', { name: 'Report this message' }))
    expect(await within(sheet).findByText('Report sent. Thank you!')).toBeTruthy()
    expect(room.requests('report_chat_message')).toEqual([
      { code: 'ABC123', message_id: 'msg-a', reason: 'spam', reason_detail: null },
    ])

    // The mute is of the account of A: the line of A goes away and the line of B stays.
    fireEvent.click(within(sheet).getByRole('button', { name: '1h' }))
    expect(await within(sheet).findByText('Autora A was muted.')).toBeTruthy()
    expect(isMuted('user-1', AUTHOR_A_KEY)).toBe(true)
    expect(isMuted('user-1', OCCUPANT_B_KEY)).toBe(false)
    await waitFor(() => expect(room.lines(chat)).toEqual([['Ocupante B', 'written by B on the same row']]))
    expect(room.requests('admin_chat_ban')).toEqual([])
    expect(room.requests('admin_reset_name')).toEqual([])
  })

  // The connection of the room is opened by an early render and lives through every later one. A
  // mute the viewer makes after it opened still hides what that same connection delivers next, and
  // neither the new snapshots nor the mute open the connection again.
  it('hides a line delivered after a mute on the connection opened before it, and opens that connection once', async () => {
    const lobby = reusedSeatLobby()
    const room = renderChatHistoryRoom(lobby, [lineOfA(AUTHOR_A_KEY), lineOfB(OCCUPANT_B_KEY)])
    const chat = await room.openChat()
    await waitFor(() => expect(room.lines(chat)).toHaveLength(2))
    expect(multiplayerMocks.connect).toHaveBeenCalledTimes(1)

    // Each snapshot is a new room object with the same id, code and seat.
    for (let minute = 1; minute <= 3; minute++) {
      room.pushSnapshot({ ...lobby, room: { ...lobby.room, updated_at: `2026-07-02T10:0${minute}:00.000Z` } })
    }

    fireEvent.click(lineActions(room.line(chat, 'written by A before leaving'))!)
    const sheet = await screen.findByRole('dialog', { name: 'Actions for Autora A' })
    fireEvent.click(within(sheet).getByRole('button', { name: '1h' }))
    expect(await within(sheet).findByText('Autora A was muted.')).toBeTruthy()
    await waitFor(() => expect(room.lines(chat)).toEqual([['Ocupante B', 'written by B on the same row']]))

    room.deliverLate([
      chatLine('msg-a2', 'p2', 'Autora A', 'written by A after the mute', 3, AUTHOR_A_KEY),
      chatLine('msg-b2', 'p2', 'Ocupante B', 'written by B after the mute', 4, OCCUPANT_B_KEY, true),
    ])
    await waitFor(() => expect(room.lines(chat)).toEqual([
      ['Ocupante B', 'written by B on the same row'],
      ['Ocupante B', 'written by B after the mute'],
    ]))
    expect(multiplayerMocks.connect).toHaveBeenCalledTimes(1)
    expect(multiplayerMocks.watch).toHaveBeenCalledTimes(1)
    expect(room.historyReads()).toBe(1)
  })

  it('opens the draft sync of a seat once across new snapshots of the same room', async () => {
    const lobby = reusedSeatLobby()
    const room = renderChatHistoryRoom(lobby, [])
    await waitFor(() => expect(draftSyncMocks.create).toHaveBeenCalledTimes(1))

    for (let minute = 1; minute <= 3; minute++) {
      room.pushSnapshot({ ...lobby, room: { ...lobby.room, updated_at: `2026-07-02T10:0${minute}:00.000Z` } })
    }
    await waitFor(() => expect(document.querySelector('.room-code')).not.toBeNull())
    expect(draftSyncMocks.create).toHaveBeenCalledTimes(1)
    expect(draftSyncMocks.create.mock.calls[0][0]).toMatchObject({ code: 'ABC123', playerId: 'p1' })
    expect(multiplayerMocks.connect).toHaveBeenCalledTimes(1)
  })

  it('bans and resets the name of the holder of a seat row naming the seat and the account', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
    try {
      const room = renderChatHistoryRoom(reusedSeatLobby({ is_admin: true }), [lineOfA(AUTHOR_A_KEY), lineOfB(OCCUPANT_B_KEY)])
      const chat = await room.openChat()
      await waitFor(() => expect(room.lines(chat)).toHaveLength(2))

      const actions = lineActions(room.line(chat, 'written by B on the same row'))!
      expect(actions.getAttribute('aria-label')).toBe('Actions for Ocupante B')
      fireEvent.click(actions)
      const sheet = await screen.findByRole('dialog', { name: 'Actions for Ocupante B' })
      // The sheet of a seat, whole.
      expect(within(sheet).queryByText('This player left the room.')).toBeNull()
      expect(within(sheet).getByRole('heading', { name: 'Medals' })).toBeTruthy()
      expect(within(sheet).getByRole('heading', { name: 'Report' })).toBeTruthy()
      expect(room.requests('player_profile')).toMatchObject([{ target_player_id: 'p2' }])

      fireEvent.click(within(sheet).getByRole('button', { name: 'Ban from chat for 24h' }))
      expect(await within(sheet).findByText('Chat ban applied.')).toBeTruthy()
      expect(room.requests('admin_chat_ban')).toMatchObject([
        { code: 'ABC123', playerId: 'p1', target_player_id: 'p2', target_user_key: OCCUPANT_B_KEY, ban_hours: 24 },
      ])

      fireEvent.click(within(sheet).getByRole('button', { name: 'Reset name' }))
      expect(await within(sheet).findByText('Name reset.')).toBeTruthy()
      expect(room.requests('admin_reset_name')).toMatchObject([
        { code: 'ABC123', target_player_id: 'p2', target_user_key: OCCUPANT_B_KEY, name_kind: 'display_name' },
      ])
    } finally {
      confirm.mockRestore()
    }
  })

  it('does not show the next holder of a seat row the lines of the player who left as their own', async () => {
    // The viewer is B, on the row A left.
    const room = renderChatHistoryRoom(reusedSeatLobby(), [lineOfA(AUTHOR_A_KEY), lineOfB(OCCUPANT_B_KEY)], { playerId: 'p2' })
    const chat = await room.openChat()
    await waitFor(() => expect(room.lines(chat)).toHaveLength(2))

    const authorLine = room.line(chat, 'written by A before leaving')
    expect(authorLine.classList.contains('is-me')).toBe(false)
    expect(lineActions(authorLine)?.getAttribute('aria-label')).toBe('Actions for Autora A')

    const ownLine = room.line(chat, 'written by B on the same row')
    expect(ownLine.classList.contains('is-me')).toBe(true)
    expect(lineActions(ownLine)).toBeNull()

    // A mute of A does not hide the viewer's own line, and hides the line of A.
    fireEvent.click(lineActions(authorLine)!)
    const sheet = await screen.findByRole('dialog', { name: 'Actions for Autora A' })
    fireEvent.click(within(sheet).getByRole('button', { name: '1h' }))
    await waitFor(() => expect(room.lines(chat)).toEqual([['Ocupante B', 'written by B on the same row']]))
  })

  // A player who left a seat of the lobby and took another has two rows: the one left behind, still
  // theirs until someone takes it, and the one they sit in.
  it('shows the viewer their own line of a seat row they left as their own', async () => {
    const lobby = reusedSeatLobby()
    const viewer = lobby.players.find((player) => player.id === 'p1')!
    const room = renderChatHistoryRoom({
      ...lobby,
      players: [...lobby.players, { ...viewer, id: 'p9', slot_number: 9, draft_status: 'left' }],
    }, [chatLine('msg-own', 'p9', 'Host', 'written in the row I left', 1, viewer.user_key), lineOfB(OCCUPANT_B_KEY)])
    const chat = await room.openChat()
    await waitFor(() => expect(room.lines(chat)).toHaveLength(2))

    const ownLine = room.line(chat, 'written in the row I left')
    expect(ownLine.classList.contains('is-me')).toBe(true)
    expect(lineActions(ownLine)).toBeNull()
    expect(lineActions(room.line(chat, 'written by B on the same row'))).not.toBeNull()
  })

  // The front end can run for a while against a function older than the stored author: its
  // answers name no author, and the chat reads each line from its seat, as it did.
  it('reads a line from its seat when the answer names no author', async () => {
    const onOpenProfile = vi.fn()
    const room = renderChatHistoryRoom(reusedSeatLobby({ is_admin: true }), [lineOfA(), lineOfB()], { onOpenProfile })
    const chat = await room.openChat()
    await waitFor(() => expect(room.lines(chat)).toEqual([
      ['Autora A', 'written by A before leaving'],
      ['Ocupante B', 'written by B on the same row'],
    ]))

    const oldLine = room.line(chat, 'written by A before leaving')
    expect(oldLine.querySelector('.team-name-label')?.classList.contains('is-member')).toBe(true)
    fireEvent.click(within(oldLine).getByRole('button', { name: "open Autora A's profile" }))
    expect(onOpenProfile.mock.calls).toEqual([[OCCUPANT_B_KEY]])
    expect(lineActions(oldLine)?.getAttribute('aria-label')).toBe('Actions for Ocupante B')
    fireEvent.click(lineActions(oldLine)!)
    const sheet = await screen.findByRole('dialog', { name: 'Actions for Ocupante B' })
    expect(within(sheet).queryByText('This player left the room.')).toBeNull()
    expect(within(sheet).getByRole('heading', { name: 'Medals' })).toBeTruthy()
    expect(within(sheet).getByRole('button', { name: 'Reset name' })).toBeTruthy()
    expect(within(sheet).getByRole('button', { name: 'Ban from chat for 24h' })).toBeTruthy()

    // The mute is of the seat's account, as it was: it hides both lines of the row.
    fireEvent.click(within(sheet).getByRole('button', { name: '1h' }))
    expect(isMuted('user-1', OCCUPANT_B_KEY)).toBe(true)
    await waitFor(() => expect(room.lines(chat)).toEqual([]))
  })

  it('offers only the report on a line the server stored without an author', async () => {
    const onOpenProfile = vi.fn()
    const room = renderChatHistoryRoom(reusedSeatLobby({ is_admin: true }), [lineOfA(null), lineOfB(OCCUPANT_B_KEY)], { onOpenProfile })
    const chat = await room.openChat()
    await waitFor(() => expect(room.lines(chat)).toHaveLength(2))

    const oldLine = room.line(chat, 'written by A before leaving')
    expect(oldLine.querySelector('.team-name-copy')?.textContent).toBe('Autora A')
    expect(oldLine.querySelector('.team-name-label')?.classList.contains('is-member')).toBe(false)
    expect(within(oldLine).queryByRole('button', { name: /profile/ })).toBeNull()
    expect(lineActions(oldLine)?.getAttribute('aria-label')).toBe('Actions for Autora A')

    fireEvent.click(lineActions(oldLine)!)
    const sheet = await screen.findByRole('dialog', { name: 'Actions for Autora A' })
    expect(within(sheet).getByText('Old message: we do not know who wrote it.')).toBeTruthy()
    expect(within(sheet).getByRole('button', { name: 'Report this message' })).toBeTruthy()
    for (const duration of ['1h', '24h', '7d', 'Forever']) {
      expect((within(sheet).getByRole('button', { name: duration }) as HTMLButtonElement).disabled).toBe(true)
    }
    expect(within(sheet).queryByRole('heading', { name: 'Friendship' })).toBeNull()
    expect(within(sheet).queryByRole('button', { name: /View profile/ })).toBeNull()
    expect(within(sheet).queryByRole('heading', { name: /Moderation/ })).toBeNull()
    expect(within(sheet).queryByRole('button', { name: /Reset|Ban from chat|Unban/ })).toBeNull()
    expect(onOpenProfile).not.toHaveBeenCalled()
  })

  it('closes the sheet of a seat when its row goes to another player', async () => {
    const lobby = reusedSeatLobby({ is_admin: true })
    const room = renderChatHistoryRoom(lobby, [lineOfB(OCCUPANT_B_KEY)])
    const chat = await room.openChat()
    await waitFor(() => expect(room.lines(chat)).toHaveLength(1))
    fireEvent.click(lineActions(room.line(chat, 'written by B on the same row'))!)
    expect(await screen.findByRole('dialog', { name: 'Actions for Ocupante B' })).toBeTruthy()

    // B leaves and the row goes to a third player, with the sheet open.
    room.pushSnapshot({
      ...lobby,
      room: { ...lobby.room, updated_at: '2026-07-02T10:01:00.000Z' },
      players: lobby.players.map((player) => player.id === 'p2'
        ? { ...player, display_name: 'Novato', user_key: GONE_KEY, is_member: false, joined_at: '2026-07-02T10:01:00.000Z' }
        : player),
    })
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /^Actions for/ })).toBeNull())
    // The line of B stays as B wrote it, and its sheet is now the one of a player who left.
    expect(room.lines(chat)).toEqual([['Ocupante B', 'written by B on the same row']])
    fireEvent.click(lineActions(room.line(chat, 'written by B on the same row'))!)
    const sheet = await screen.findByRole('dialog', { name: 'Actions for Ocupante B' })
    expect(within(sheet).getByText('This player left the room.')).toBeTruthy()
    expect(within(sheet).queryByRole('button', { name: /Reset|Ban from chat|Unban/ })).toBeNull()
  })

  it('shows the new name of a seat on a room notice the chat already has', async () => {
    const resetName = RESET_NAME
    const initial = keyedSnapshot()
    const session = { roomCode: 'ABC123', playerId: 'p1', playerToken: 'token-1' }
    let pushSnapshot: ((snapshot: MultiplayerSnapshot) => void) | null = null
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'join_room') return { ok: true, snapshot: initial, session }
      if (action === 'list_chat') return { ok: true, messages: [] }
      if (action === 'heartbeat') return { ok: true }
      return { ok: true, rooms: [], activeRooms: [] }
    })
    multiplayerMocks.watch.mockImplementation(async (_roomId: string, _code: string, onChange: (snapshot: MultiplayerSnapshot) => void) => {
      pushSnapshot = onChange
      return () => {}
    })

    renderMultiplayer(authValue({ paid: true, displayName: 'Host' }))
    fireEvent.change(screen.getByLabelText(/Room code/i), { target: { value: 'ABC123' } })
    fireEvent.click(screen.getByRole('button', { name: /Join room/i }))
    expect(await screen.findByRole('heading', { name: /World Cup · Classic/ })).toBeTruthy()

    const left: MultiplayerSnapshot = {
      ...initial,
      room: { ...initial.room, updated_at: '2026-07-02T10:01:00.000Z' },
      players: initial.players.map((player) => player.id === 'p3' ? { ...player, draft_status: 'left' as const } : player),
    }
    await waitFor(() => expect(pushSnapshot).toBeTruthy())
    act(() => pushSnapshot?.(left))

    fireEvent.click(await screen.findByRole('button', { name: /^Chat/ }))
    const chat = screen.getByRole('region', { name: /Room chat/i })
    expect(await within(chat).findByText('Lia disconnected from the match')).toBeTruthy()

    act(() => pushSnapshot?.({
      ...left,
      room: { ...left.room, updated_at: '2026-07-02T10:02:00.000Z' },
      players: left.players.map((player) => player.id === 'p3' ? { ...player, display_name: resetName } : player),
    }))

    expect(await within(chat).findByText(`${resetName} disconnected from the match`)).toBeTruthy()
    expect(within(chat).queryByText('Lia disconnected from the match')).toBeNull()
    expect(within(chat).getAllByText('Room notice')).toHaveLength(1)
  })

  // In a Durable Object room a notice takes the name of its seat once the seat has no account (the
  // room renamed the seat of a deleted account). A legacy room ends when an account is deleted, and
  // a seat row of its lobby goes to the next player: its notices keep the name they were written with.
  it('keeps the name a legacy room notice was written with when its seat loses the account and the name', async () => {
    const initial = keyedSnapshot()
    const session = { roomCode: 'ABC123', playerId: 'p1', playerToken: 'token-1' }
    let pushSnapshot: ((snapshot: MultiplayerSnapshot) => void) | null = null
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'join_room') return { ok: true, snapshot: initial, session }
      if (action === 'list_chat') return { ok: true, messages: [] }
      if (action === 'heartbeat') return { ok: true }
      return { ok: true, rooms: [], activeRooms: [] }
    })
    multiplayerMocks.watch.mockImplementation(async (_roomId: string, _code: string, onChange: (snapshot: MultiplayerSnapshot) => void) => {
      pushSnapshot = onChange
      return () => {}
    })

    renderMultiplayer(authValue({ paid: true, displayName: 'Host' }))
    fireEvent.change(screen.getByLabelText(/Room code/i), { target: { value: 'ABC123' } })
    fireEvent.click(screen.getByRole('button', { name: /Join room/i }))
    expect(await screen.findByRole('heading', { name: /World Cup · Classic/ })).toBeTruthy()

    const left: MultiplayerSnapshot = {
      ...initial,
      room: { ...initial.room, updated_at: '2026-07-02T10:01:00.000Z' },
      players: initial.players.map((player) => player.id === 'p3' ? { ...player, draft_status: 'left' as const } : player),
    }
    await waitFor(() => expect(pushSnapshot).toBeTruthy())
    act(() => pushSnapshot?.(left))
    fireEvent.click(await screen.findByRole('button', { name: /^Chat/ }))
    const chat = screen.getByRole('region', { name: /Room chat/i })
    expect(await within(chat).findByText('Lia disconnected from the match')).toBeTruthy()

    act(() => pushSnapshot?.({
      ...left,
      room: { ...left.room, updated_at: '2026-07-02T10:02:00.000Z' },
      players: left.players.map((player) => player.id === 'p3' ? { ...player, user_key: null, display_name: 'Jogador', is_cpu: true, draft_status: 'confirmed' as const } : player),
    }))
    await waitFor(() => expect(screen.getAllByText('Jogador').length).toBeGreaterThan(0))
    expect(within(chat).getByText('Lia disconnected from the match')).toBeTruthy()
    expect(within(chat).queryByText('Jogador disconnected from the match')).toBeNull()
    expect(within(chat).getAllByText('Room notice')).toHaveLength(1)
  })

  it('holds elimination notices until the viewer broadcast completes while disconnects render immediately', async () => {
    // A frozen Date keeps the round broadcast at kickoff, however long the render takes, until the
    // test moves the clock to full time.
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      const session = { roomCode: 'ABC123', playerId: 'p1', playerToken: 'token-1' }
      const initial = shortBroadcastSnapshot()
      let pushSnapshot: ((snapshot: MultiplayerSnapshot) => void) | null = null
      multiplayerMocks.request.mockImplementation(async (action: string) => {
        if (action === 'join_room') return { ok: true, snapshot: initial, session }
        if (action === 'list_chat') return { ok: true, messages: [] }
        if (action === 'heartbeat') return { ok: true }
        return { ok: true, rooms: [], activeRooms: [] }
      })
      multiplayerMocks.watch.mockImplementation(async (_roomId: string, _code: string, onChange: (snapshot: MultiplayerSnapshot) => void) => {
        pushSnapshot = onChange
        return () => {}
      })

      renderMultiplayer(authValue({ paid: true }))
      fireEvent.change(screen.getByLabelText(/Room code/i), { target: { value: 'ABC123' } })
      fireEvent.click(screen.getByRole('button', { name: /Join room/i }))

      expect(await screen.findByRole('heading', { name: /World Cup · Classic/ })).toBeTruthy()
      expect(screen.queryByText('Rival was eliminated from the tournament')).toBeNull()

      const next = liveSnapshot({
        room: {
          ...initial.room,
          updated_at: '2026-07-02T10:01:00.000Z',
          live_state: {
            ...initial.room.live_state!,
            eliminatedPlayerIds: ['p2'],
          },
        },
        players: initial.players.map((player) => player.id === 'p3' ? { ...player, draft_status: 'left' as const } : player),
      })
      await waitFor(() => expect(pushSnapshot).toBeTruthy())
      act(() => pushSnapshot?.(next))

      expect(await screen.findByLabelText('1 new messages')).toBeTruthy()
      fireEvent.click(screen.getByRole('button', { name: /Chat/i }))
      const chat = screen.getByRole('region', { name: /Room chat/i })
      expect(within(chat).getAllByText('Room notice')).toHaveLength(1)
      expect(within(chat).queryByText('Rival was eliminated from the tournament')).toBeNull()
      expect(within(chat).getByText('Lia disconnected from the match')).toBeTruthy()

      vi.setSystemTime(shortBroadcastEndMs(initial))
      await waitFor(() => {
        expect(within(chat).getByText('Rival was eliminated from the tournament')).toBeTruthy()
      }, { timeout: 2500 })
      expect(within(chat).getAllByText('Room notice')).toHaveLength(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('shows elimination notices immediately when joining after the round broadcast settled', async () => {
    const session = { roomCode: 'ABC123', playerId: 'p1', playerToken: 'token-1' }
    const settled = shortBroadcastSnapshot({
      createdAt: new Date(Date.now() - 10_000).toISOString(),
      eliminatedPlayerIds: ['p2'],
    })
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'join_room') return { ok: true, snapshot: settled, session }
      if (action === 'list_chat') return { ok: true, messages: [] }
      if (action === 'heartbeat') return { ok: true }
      return { ok: true, rooms: [], activeRooms: [] }
    })

    renderMultiplayer(authValue({ paid: true }))
    fireEvent.change(screen.getByLabelText(/Room code/i), { target: { value: 'ABC123' } })
    fireEvent.click(screen.getByRole('button', { name: /Join room/i }))

    expect(await screen.findByRole('heading', { name: /World Cup · Classic/ })).toBeTruthy()
    // The elimination was settled before the player came in. It is in the chat, like the backlog,
    // and the closed chat does not count it as unread.
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 40)) })
    expect(screen.queryByLabelText(/new messages/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /Chat/i }))
    const chat = screen.getByRole('region', { name: /Room chat/i })
    expect(within(chat).getByText('Rival was eliminated from the tournament')).toBeTruthy()
  })

  it('leaves the reconnect overlay when an engine mismatch blocks saved-room restore', async () => {
    multiplayerMocks.sessions.set('ABC123', { roomCode: 'ABC123', playerId: 'p1', playerToken: 'token-saved' })
    noteServerEngine(ENGINE_VERSION + 1, 'a'.repeat(64))

    renderMultiplayer(authValue({ paid: true }), { initialCode: 'ABC123' })

    expect(await screen.findByText('The game was updated. Reload the page to join rooms.')).toBeTruthy()
    expect(screen.queryByText('Reconnecting to room')).toBeNull()
    expect(multiplayerMocks.request.mock.calls.some(([action]) => action === 'join_room')).toBe(false)
    expect(multiplayerMocks.sessions.get('ABC123')?.playerToken).toBe('token-saved')
  })

  it('retries a transient initial-room restore and succeeds on the second attempt', async () => {
    vi.useFakeTimers()
    const random = vi.spyOn(Math, 'random').mockReturnValue(0)
    const base = liveSnapshot()
    const lobby: MultiplayerSnapshot = {
      ...base,
      room: { ...base.room, status: 'lobby', current_round: 0, live_state: null },
    }
    const saved = { roomCode: 'ABC123', playerId: 'p1', playerToken: 'token-saved' }
    multiplayerMocks.sessions.set('ABC123', saved)
    let joinCalls = 0
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'join_room') {
        joinCalls += 1
        return joinCalls === 1
          ? { ok: false, error: 'request-timeout' }
          : { ok: true, snapshot: lobby, session: saved }
      }
      if (action === 'heartbeat') return { ok: true }
      if (action === 'list_chat') return { ok: true, messages: [] }
      return { ok: true, rooms: [], activeRooms: [] }
    })

    try {
      const view = renderMultiplayer(authValue({ paid: true, displayName: '' }), { initialCode: 'ABC123' })
      await act(async () => { await vi.advanceTimersByTimeAsync(0) })
      expect(joinCalls).toBe(1)

      await act(async () => { await vi.advanceTimersByTimeAsync(999) })
      expect(joinCalls).toBe(1)
      await act(async () => { await vi.advanceTimersByTimeAsync(1) })

      expect(joinCalls).toBe(2)
      expect(view.container.querySelector('.room-code')?.textContent).toContain('ABC123')
      expect(screen.queryByText(L(
        'A sala demorou para responder. Tente novamente.',
        'The room took too long to respond. Try again.',
        'La sala tardó demasiado en responder. Inténtalo de nuevo.',
      ))).toBeNull()
      view.unmount()
    } finally {
      random.mockRestore()
      vi.useRealTimers()
    }
  })

  it('does not retry a terminal initial-room restore error', async () => {
    vi.useFakeTimers()
    const random = vi.spyOn(Math, 'random').mockReturnValue(0)
    multiplayerMocks.sessions.set('ABC123', { roomCode: 'ABC123', playerId: 'p1', playerToken: 'token-saved' })
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'join_room') return { ok: false, error: 'join-limit-active' }
      return { ok: true, rooms: [], activeRooms: [] }
    })

    try {
      const view = renderMultiplayer(authValue({ paid: true, displayName: '' }), { initialCode: 'ABC123' })
      await act(async () => { await vi.advanceTimersByTimeAsync(0) })
      expect(multiplayerMocks.request.mock.calls.filter(([action]) => action === 'join_room')).toHaveLength(1)
      expect(screen.getByText(L(
        'Você já tem times ativos em outras salas. Abandone uma delas nos cartões de "salas salvas" aqui embaixo pra liberar a vaga.',
        'You already have active teams in other rooms. Abandon one on the "saved rooms" cards below to free a slot.',
        'Ya tienes equipos activos en otras salas. Abandona una en las tarjetas de "salas guardadas" abajo para liberar la plaza.',
      ))).toBeTruthy()

      await act(async () => { await vi.advanceTimersByTimeAsync(10_000) })
      expect(multiplayerMocks.request.mock.calls.filter(([action]) => action === 'join_room')).toHaveLength(1)
      view.unmount()
    } finally {
      random.mockRestore()
      vi.useRealTimers()
    }
  })

  it('recovers from a dead saved seat after a refresh by rejoining the room fresh', async () => {
    const base = liveSnapshot()
    const lobby: MultiplayerSnapshot = {
      ...base,
      room: { ...base.room, status: 'lobby', current_round: 0, live_state: null },
    }
    multiplayerMocks.sessions.set('ABC123', { roomCode: 'ABC123', playerId: 'p-dead', playerToken: 'token-dead' })
    const freshSession = { roomCode: 'ABC123', playerId: 'p1', playerToken: 'token-fresh' }
    multiplayerMocks.request.mockImplementation(async (action: string, payload?: { playerId?: string }) => {
      if (action === 'join_room') {
        // The stored seat was cleaned up server-side: rejoin attempts with it must not hang.
        if (payload?.playerId) return { ok: false, error: 'player-not-found' }
        return { ok: true, snapshot: lobby, session: freshSession }
      }
      if (action === 'list_chat') return { ok: true, messages: [] }
      if (action === 'heartbeat') return { ok: true }
      return { ok: true, rooms: [], activeRooms: [] }
    })

    renderMultiplayer(authValue({ paid: true }), { initialCode: 'ABC123' })

    expect(await screen.findByRole('heading', { name: /World Cup · Classic/ })).toBeTruthy()
    expect(screen.queryByText('Reconnecting to room')).toBeNull()
    const joinCalls = multiplayerMocks.request.mock.calls.filter(([action]) => action === 'join_room')
    // Dependency churn (the profile display name loading) cancels the first restore run; the rerun
    // must retry instead of hanging behind the restore-key guard. Every attempt before the last one
    // still used the dead seat, and the final one rejoined fresh.
    expect(joinCalls.length).toBeGreaterThanOrEqual(2)
    for (const call of joinCalls.slice(0, -1)) {
      expect((call[1] as { playerId?: string }).playerId).toBe('p-dead')
    }
    expect((joinCalls.at(-1)?.[1] as { playerId?: string }).playerId).toBeUndefined()
    // The dead seat was replaced by the fresh one.
    expect(multiplayerMocks.sessions.get('ABC123')?.playerToken).toBe('token-fresh')
  })

  it('keeps a saved seat through a failed reclaim and retries when the native app resumes', async () => {
    const nativeApp = vi.spyOn(nativeRuntime, 'isNativeApp').mockReturnValue(true)
    const base = liveSnapshot()
    const lobby: MultiplayerSnapshot = {
      ...base,
      room: { ...base.room, status: 'lobby', current_round: 0, live_state: null },
    }
    const saved = { roomCode: 'ABC123', playerId: 'p-dead', playerToken: 'token-saved' }
    const recovered = { roomCode: 'ABC123', playerId: 'p1', playerToken: 'token-recovered' }
    multiplayerMocks.sessions.set('ABC123', saved)
    let allowRecovery = false
    multiplayerMocks.request.mockImplementation(async (action: string, payload?: { playerId?: string }) => {
      if (action === 'join_room' && payload?.playerId) return { ok: false, error: 'player-not-found' }
      if (action === 'join_room') {
        return allowRecovery
          ? { ok: true, snapshot: lobby, session: recovered }
          : { ok: false, error: 'request-timeout' }
      }
      if (action === 'heartbeat') return { ok: true }
      if (action === 'list_chat') return { ok: true, messages: [] }
      return { ok: true, rooms: [], activeRooms: [] }
    })

    try {
      renderMultiplayer(authValue({ paid: true, displayName: 'Host' }), { initialCode: 'ABC123' })

      expect(await screen.findByText('The room took too long to respond. Try again.')).toBeTruthy()
      expect(screen.queryByText('Reconnecting to room')).toBeNull()
      expect(multiplayerMocks.sessions.get('ABC123')).toEqual(saved)
      await waitFor(() => expect(nativeAppMocks.listeners.get('appStateChange')).toBeTypeOf('function'))

      allowRecovery = true
      act(() => nativeAppMocks.listeners.get('appStateChange')?.({ isActive: true }))

      expect(await screen.findByRole('heading', { name: /World Cup · Classic/ })).toBeTruthy()
      expect(multiplayerMocks.sessions.get('ABC123')).toEqual(recovered)
    } finally {
      nativeApp.mockRestore()
    }
  })

  it('does not auto-rejoin the room after the player intentionally leaves it', async () => {
    // In-progress room: leaving keeps the seat saved on purpose (resumable later), which is
    // exactly the state where the initial-URL restore effect used to snap the player back in.
    const drafting = draftingSnapshotWithConfirmedRoster()
    const session = { roomCode: 'ABC123', playerId: 'p1', playerToken: 'token-1' }
    multiplayerMocks.sessions.set('ABC123', session)
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'join_room') return { ok: true, snapshot: drafting, session }
      if (action === 'leave_room') return { ok: true }
      if (action === 'list_chat') return { ok: true, messages: [] }
      if (action === 'heartbeat') return { ok: true }
      return { ok: true, rooms: [], activeRooms: [] }
    })

    renderMultiplayer(authValue({ paid: true }), { initialCode: 'ABC123' })

    expect(await screen.findByRole('heading', { name: /World Cup · Classic/ })).toBeTruthy()
    const joinsBeforeLeave = multiplayerMocks.request.mock.calls.filter(([action]) => action === 'join_room').length

    fireEvent.click(screen.getByRole('button', { name: /Leave room/i }))
    const leaveDialog = screen.getByRole('dialog', { name: 'Leave the room' })
    expect(within(leaveDialog).getByText('If you abandon, your team keeps playing under CPU control and your slot is freed so you can play in another room. If you just leave, your seat is kept for you to come back.')).toBeTruthy()
    expect(screen.getByRole('heading', { name: /World Cup · Classic/ })).toBeTruthy()
    fireEvent.click(within(leaveDialog).getByRole('button', { name: 'Just leave (keep my seat)' }))

    await waitFor(() => expect(screen.queryByRole('heading', { name: /World Cup · Classic/ })).toBeNull())
    expect(window.location.pathname).toBe('/multi')
    // Clearing the snapshot re-runs the restore effect (its deps changed); give any wrongful
    // rejoin time to land before asserting the player stayed out.
    await act(() => new Promise((resolve) => setTimeout(resolve, 100)))
    expect(screen.queryByRole('heading', { name: /World Cup · Classic/ })).toBeNull()
    expect(multiplayerMocks.request.mock.calls.filter(([action]) => action === 'join_room').length).toBe(joinsBeforeLeave)
    // The seat itself must survive for a later manual resume.
    expect(multiplayerMocks.sessions.get('ABC123')?.playerToken).toBe('token-1')
    expect(multiplayerMocks.request.mock.calls.some(([action]) => action === 'leave_room')).toBe(false)
  })

  it('abandons a mid-game seat from the leave choice and frees the saved slot', async () => {
    const drafting = draftingSnapshotWithConfirmedRoster()
    const session = { roomCode: 'ABC123', playerId: 'p1', playerToken: 'token-1' }
    multiplayerMocks.sessions.set('ABC123', session)
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'join_room') return { ok: true, snapshot: drafting, session }
      if (action === 'leave_room') return { ok: true }
      if (action === 'list_chat') return { ok: true, messages: [] }
      if (action === 'heartbeat') return { ok: true }
      return { ok: true, rooms: [], activeRooms: [] }
    })

    renderMultiplayer(authValue({ paid: true }), { initialCode: 'ABC123' })
    expect(await screen.findByRole('heading', { name: /World Cup · Classic/ })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: /Leave room/i }))
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Leave the room' })).getByRole('button', { name: 'Abandon for good' }))

    await waitFor(() => expect(screen.queryByRole('heading', { name: /World Cup · Classic/ })).toBeNull())
    expect(window.location.pathname).toBe('/multi')
    expect(multiplayerMocks.sessions.has('ABC123')).toBe(false)
    expect(multiplayerMocks.request).toHaveBeenCalledWith('leave_room', {
      code: 'ABC123',
      playerId: 'p1',
      playerToken: 'token-1',
      abandon: true,
    })
  })

  it('drops a saved seat killed by a room engine version mismatch and explains the update', async () => {
    multiplayerMocks.sessions.set('ABC123', { roomCode: 'ABC123', playerId: 'p1', playerToken: 'token-1' })
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      // The server closed the room on deploy: every join attempt fails the same way.
      if (action === 'join_room') return { ok: false, error: 'room-engine-version-mismatch' }
      if (action === 'list_chat') return { ok: true, messages: [] }
      return { ok: true, rooms: [], activeRooms: [] }
    })

    renderMultiplayer(authValue({ paid: true }), { initialCode: 'ABC123' })

    expect(await screen.findByText(/The game was updated and this room was closed/i)).toBeTruthy()
    // The dead seat must not survive as a "saved seat" banner pointing at a recycled room.
    await waitFor(() => expect(multiplayerMocks.sessions.has('ABC123')).toBe(false))
  })

  it('retries the automatic round-ready call after a failure instead of arming once', async () => {
    const session = { roomCode: 'ABC123', playerId: 'p1', playerToken: 'token-1' }
    multiplayerMocks.sessions.set('ABC123', session)
    // Broadcast and ready deadline are long past, and p1 never marked ready.
    const stale = shortBroadcastSnapshot({ createdAt: new Date(Date.now() - 60_000).toISOString() })
    let readyCalls = 0
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'join_room') return { ok: true, snapshot: stale, session }
      if (action === 'mark_live_ready') {
        readyCalls += 1
        if (readyCalls === 1) return { ok: false, error: 'request-timeout' }
        const ready = shortBroadcastSnapshot({ createdAt: stale.room.live_state!.createdAt })
        ready.room.live_state!.readyPlayerIds = ['p1']
        return { ok: true, snapshot: ready }
      }
      if (action === 'list_chat') return { ok: true, messages: [] }
      if (action === 'heartbeat') return { ok: true }
      return { ok: true, rooms: [], activeRooms: [] }
    })

    renderMultiplayer(authValue({ paid: true }), { initialCode: 'ABC123' })

    // The first auto-ready failed; the one-shot guard must re-arm and retry until it lands.
    await waitFor(() => expect(readyCalls).toBeGreaterThanOrEqual(2), { timeout: 5_000 })
    // The success marked the seat ready: later wall-clock ticks must not fire it again.
    const settledCalls = readyCalls
    await act(() => new Promise((resolve) => setTimeout(resolve, 1_300)))
    expect(readyCalls).toBe(settledCalls)
  }, 10_000)

  it('persists the auto-ready toggle and confirms a completed round immediately', async () => {
    const session = { roomCode: 'ABC123', playerId: 'p1', playerToken: 'token-1' }
    const complete = shortBroadcastSnapshot({ createdAt: new Date(Date.now() - 10_000).toISOString() })
    let readyCalls = 0
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'join_room') return { ok: true, snapshot: complete, session }
      if (action === 'mark_live_ready') {
        readyCalls += 1
        const ready = shortBroadcastSnapshot({ createdAt: complete.room.live_state!.createdAt })
        ready.room.live_state!.readyPlayerIds = ['p1']
        return { ok: true, snapshot: ready }
      }
      if (action === 'list_chat') return { ok: true, messages: [] }
      if (action === 'heartbeat') return { ok: true }
      return { ok: true, rooms: [], activeRooms: [] }
    })

    renderMultiplayer(authValue({ paid: true }))
    fireEvent.change(screen.getByLabelText(/Room code/i), { target: { value: 'ABC123' } })
    fireEvent.click(screen.getByRole('button', { name: /Join room/i }))

    const toggle = await screen.findByRole('button', { name: 'Auto-ready: off' })
    expect(toggle.getAttribute('aria-pressed')).toBe('false')
    fireEvent.click(toggle)

    expect(await screen.findByRole('button', { name: 'Auto-ready: on' })).toBeTruthy()
    expect(localStorage.getItem(scopedStorageKey('38-0:multiplayer-auto-ready', 'user-1'))).toBe('true')
    await waitFor(() => expect(readyCalls).toBe(1))
    await act(() => new Promise((resolve) => setTimeout(resolve, 200)))
    expect(readyCalls).toBe(1)
  })

  it('automatically starts a ready Weekend room without a host or auto-start preference', async () => {
    const base = readySnapshotWithConfirmedRoster()
    const ready = { ...base, room: { ...base.room, competition: 'weekend', mode: 'copadobrasil', capacity: 32, updated_at: new Date().toISOString(), host_player_id: null, settings: { roundSpeed: 'fast' } } }
    ready.players = Array.from({ length: 32 }, (_, i) => ({ ...base.players[0], id: i === 0 ? 'p1' : `cpu-${i}`, slot_number: i + 1, is_cpu: i > 0, draft_status: 'confirmed' as const }))
    const session = { roomCode: 'ABC123', playerId: 'p1', playerToken: 'token-1' }
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'join_room') return { ok: true, snapshot: ready, session }
      if (action === 'start_live_round') return { ok: false, error: 'test-stop' }
      if (action === 'list_chat') return { ok: true, messages: [] }
      return { ok: true, rooms: [], activeRooms: [] }
    })
    renderMultiplayer(authValue({ paid: true }))
    fireEvent.change(screen.getByLabelText(/Room code/i), { target: { value: 'ABC123' } })
    fireEvent.click(screen.getByRole('button', { name: /Join room/i }))
    await waitFor(() => expect(multiplayerMocks.request).toHaveBeenCalledWith('start_live_round', expect.objectContaining({ code: 'ABC123', playerId: 'p1', speed: 'fast' })))
    expect(screen.queryByRole('button', { name: 'Auto-start: off' })).toBeNull()
  })

  it('automatically starts a ready Arena room without a host or auto-start preference', async () => {
    const base = readySnapshotWithConfirmedRoster()
    const challenge = multiplayerDailyChallenge()
    const ready = { ...base, room: { ...base.room, competition: challenge.competition, capacity: challenge.capacity, updated_at: new Date().toISOString(), host_player_id: 'p2', settings: { dailyChallenge: challenge } } }
    ready.players = Array.from({ length: challenge.capacity }, (_, i) => ({ ...base.players[0], id: i === 0 ? 'p1' : i === 1 ? 'p2' : `cpu-${i}`, slot_number: i + 1, is_cpu: i > 1, draft_status: 'confirmed' as const }))
    const session = { roomCode: 'ABC123', playerId: 'p1', playerToken: 'token-1' }
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'join_room') return { ok: true, snapshot: ready, session }
      if (action === 'start_live_round') return { ok: false, error: 'test-stop' }
      if (action === 'list_chat') return { ok: true, messages: [] }
      return { ok: true, rooms: [], activeRooms: [] }
    })
    const { container } = renderMultiplayer(authValue({ paid: true }))
    fireEvent.change(screen.getByLabelText(/Room code/i), { target: { value: 'ABC123' } })
    fireEvent.click(screen.getByRole('button', { name: /Join room/i }))
    await waitFor(() => expect(multiplayerMocks.request).toHaveBeenCalledWith('start_live_round', expect.objectContaining({ code: 'ABC123', playerId: 'p1' })))
    expect(container.querySelector('.room-owner')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Auto-start: off' })).toBeNull()
    expect(screen.queryByText(/The host starts it/)).toBeNull()
  })

  it('persists the host auto-start toggle and starts a ready round immediately', async () => {
    const session = { roomCode: 'ABC123', playerId: 'p1', playerToken: 'token-1' }
    const base = readySnapshotWithConfirmedRoster()
    const ready: MultiplayerSnapshot = {
      ...base,
      room: {
        ...base.room,
        competition: 'brasileirao',
        league: 'brasileirao',
        mode: 'roundRobin',
        updated_at: new Date().toISOString(),
        settings: { roundSpeed: 'fast' },
      },
      players: base.players.slice(0, 2),
    }
    let startCalls = 0
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'join_room') return { ok: true, snapshot: ready, session }
      if (action === 'start_live_round') {
        startCalls += 1
        return { ok: false, error: 'test-stop' }
      }
      if (action === 'list_chat') return { ok: true, messages: [] }
      if (action === 'heartbeat') return { ok: true }
      return { ok: true, rooms: [], activeRooms: [] }
    })

    renderMultiplayer(authValue({ paid: true }))
    fireEvent.change(screen.getByLabelText(/Room code/i), { target: { value: 'ABC123' } })
    fireEvent.click(screen.getByRole('button', { name: /Join room/i }))

    const toggle = await screen.findByRole('button', { name: 'Auto-start: off' })
    expect(toggle.getAttribute('aria-pressed')).toBe('false')
    expect(startCalls).toBe(0)
    fireEvent.click(toggle)

    expect(await screen.findByRole('button', { name: 'Auto-start: on' })).toBeTruthy()
    expect(localStorage.getItem(scopedStorageKey('38-0:multiplayer-auto-start', 'user-1'))).toBe('true')
    await waitFor(() => expect(startCalls).toBe(1))
    expect(multiplayerMocks.request).toHaveBeenCalledWith('start_live_round', {
      code: 'ABC123',
      playerId: 'p1',
      playerToken: 'token-1',
      speed: 'fast',
    })
  })

  it.each([37, 0])('shows a %d season-balance delta when the multiplayer tournament ends', async (rankingPoints) => {
    const session = { roomCode: 'ABC123', playerId: 'p1', playerToken: 'token-1' }
    const finished = shortBroadcastSnapshot({ createdAt: new Date(Date.now() - 10_000).toISOString() })
    finished.room.status = 'finished'
    finished.room.live_state = {
      ...finished.room.live_state!,
      tournamentComplete: true,
      championPlayerId: 'p1',
      championName: 'Host',
      rankingPointsByPlayerId: { p1: rankingPoints, p2: 12 },
    }
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'join_room') return { ok: true, snapshot: finished, session }
      if (action === 'list_chat') return { ok: true, messages: [] }
      if (action === 'heartbeat') return { ok: true }
      return { ok: true, rooms: [], activeRooms: [] }
    })

    const { container } = renderMultiplayer(authValue({ paid: true }))
    fireEvent.change(screen.getByLabelText(/Room code/i), { target: { value: 'ABC123' } })
    fireEvent.click(screen.getByRole('button', { name: /Join room/i }))

    await waitFor(() => expect(container.querySelector('.multiplayer-ranking-points-notice')?.textContent)
      .toContain(`Season balance: +${rankingPoints} pts`))
    expect(container.querySelector('.multiplayer-ranking-points-notice')?.textContent).not.toContain('+12 pts')
  })

  it('counts a finished room once in the trophy room, however many times it is reopened', async () => {
    const base = liveSnapshot()
    const session = { roomCode: 'ABC123', playerId: 'p1', playerToken: 'token-1' }
    const fixture = base.room.live_state!.fixtures[0]
    const snapshot: MultiplayerSnapshot = {
      ...base,
      room: {
        ...base.room,
        status: 'finished',
        live_state: {
          ...base.room.live_state!,
          label: 'Final',
          createdAt: new Date(Date.now() - 3_600_000).toISOString(),
          phase: 'finished',
          tournamentComplete: true,
          championPlayerId: 'p2',
          championName: 'Rival',
          fixtures: [{ ...fixture, homeGoals: 0, awayGoals: 2, winnerPlayerId: 'p2', broadcastDuration: 1 }],
          table: [
            { playerId: 'p1', played: 1, w: 0, d: 0, l: 1, gf: 0, ga: 2, pts: 0 },
            { playerId: 'p2', played: 1, w: 1, d: 0, l: 0, gf: 2, ga: 0, pts: 3 },
          ],
        },
      },
    }
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'join_room') return { ok: true, snapshot, session }
      if (action === 'list_chat') return { ok: true, messages: [] }
      if (action === 'heartbeat') return { ok: true }
      return { ok: true, rooms: [], activeRooms: [] }
    })
    // Each mount starts with an empty savedMultiplayerRecordRef, like a reload or another tab.
    const openFinishedRoom = async () => {
      multiplayerMocks.sessions.set('ABC123', session)
      const view = renderMultiplayer(authValue({ paid: true }), { initialCode: 'ABC123' })
      await screen.findByRole('button', { name: /Open headline/i })
      view.unmount()
    }
    const worldCupPlayed = () => loadCareer().byComp['multiplayer|selecoes|worldcup']?.played
    const roomCards = () => loadRecords().filter((record) => record.roomCode === 'ABC123')

    await openFinishedRoom()
    expect(worldCupPlayed()).toBe(1)
    expect(roomCards()).toEqual([expect.objectContaining({ kind: 'multiplayer', outcome: 'ELIMINADO', roomPlayerId: 'p1' })])

    await openFinishedRoom()
    expect(worldCupPlayed()).toBe(1)

    // Another device or an incognito window: empty storage, then the cloud sync writes the trophy room.
    const synced = { records: loadRecords(), career: loadCareer() }
    localStorage.clear()
    writeTrophyRoom(synced.records, synced.career)
    await openFinishedRoom()
    expect(worldCupPlayed()).toBe(1)
    expect(loadCareer().campaigns).toBe(1)
    expect(roomCards()).toHaveLength(1)
  })

  it('does not confirm a completed draft when progress cannot flush', async () => {
    await loadPool('brasileirao', false, ENGINE_VERSION)
    const pool = getPool('brasileirao', false, ENGINE_VERSION)
    const formation = FORMATIONS.find((f) => f.id === '4-3-3')!
    const budget = rerollBudget(false, false)
    const seed = 424242
    let expected = startDraft(
      pool,
      formation,
      mulberry32(deriveMultiplayerDraftSeed(seed, 1)),
      budget.total,
      false,
      potPicksFor('roundRobin'),
      budget.adGated,
    )
    const storedOps: MultiplayerDraftTraceOp[] = [['r']]
    expected = reroll(expected)
    for (let i = 0; i < 11; i++) {
      const option = expected.current.players
        .map((candidate, index) => ({ candidate, index, slots: eligibleSlotsFor(candidate, expected) }))
        .find((entry) => entry.slots.length > 0)!
      storedOps.push(['p', option.index, option.slots[0]])
      expected = pickPlayer(expected, option.candidate, option.slots[0])
    }

    const base = liveSnapshot()
    const now = new Date().toISOString()
    const snapshot: MultiplayerSnapshot = {
      ...base,
      room: {
        ...base.room,
        competition: 'brasileirao',
        league: 'brasileirao',
        mode: 'roundRobin',
        capacity: 20,
        status: 'drafting',
        seed,
        current_round: 0,
        live_state: null,
        started_at: now,
        updated_at: now,
      },
      players: base.players.slice(0, 2).map((player) => player.id === 'p1'
        ? { ...player, draft_status: 'drafting' as const, picks_count: 11, average: null, xi: null, confirmed_at: null, draft_ops: storedOps }
        : { ...player, draft_status: 'drafting' as const, picks_count: 0, average: null, xi: null, confirmed_at: null }),
    }
    const session = { roomCode: 'ABC123', playerId: 'p1', playerToken: 'token-1' }
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'join_room') return { ok: true, snapshot, session }
      if (action === 'draft_progress') return { ok: true }
      if (action === 'list_chat') return { ok: true, messages: [] }
      if (action === 'heartbeat') return { ok: true }
      return { ok: true, rooms: [], activeRooms: [] }
    })

    const flush = vi.fn(async () => false)
    draftSyncMocks.create.mockImplementation(() => ({
      record: vi.fn(), flush, reset: vi.fn(), operations: () => storedOps,
    }))
    renderMultiplayer(authValue({ displayName: 'Host' }))
    fireEvent.change(screen.getByLabelText(/Room code/i), { target: { value: 'ABC123' } })
    fireEvent.click(screen.getByRole('button', { name: /Join room/i }))
    await waitFor(() => expect(flush).toHaveBeenCalled())
    expect(multiplayerMocks.request.mock.calls.some(([action]) => action === 'confirm_draft')).toBe(false)
  })

  it.each([
    { catalog: { catalogRevisionUnavailable: true as const }, reason: 'Edge marks an unknown legacy hash' },
    { catalog: { catalogRevision: 'v8-missing-fixture' }, reason: 'the pinned pool reader cannot load the revision' },
  ])('keeps a saved draft seat when $reason', async ({ catalog }) => {
    const base = liveSnapshot()
    const snapshot = {
      ...base,
      room: {
        ...base.room, status: 'drafting' as const, engine_version: 8,
        live_state: null, started_at: new Date().toISOString(), ...catalog,
      },
      players: base.players.map((player) => player.id === 'p1'
        ? { ...player, draft_status: 'drafting' as const, draft_ops: [['r']] as MultiplayerDraftTraceOp[] }
        : player),
    }
    const session = { roomCode: 'ABC123', playerId: 'p1', playerToken: 'token-1' }
    multiplayerMocks.sessions.set(session.roomCode, session)
    multiplayerMocks.request.mockImplementation(async (action: string) => action === 'join_room'
      ? { ok: true, snapshot, session }
      : { ok: true, rooms: [], activeRooms: [], messages: [] })

    renderMultiplayer(authValue({ displayName: 'Host' }), { initialCode: session.roomCode })

    expect(await screen.findByText('This room’s catalog is unavailable. Your seat and saved draft are kept.')).toBeTruthy()
    expect(screen.queryByText('Your room draft')).toBeNull()
    expect(multiplayerMocks.sessions.get(session.roomCode)).toEqual(session)
    expect(multiplayerMocks.request.mock.calls.filter(([action]) =>
      ['draft_progress', 'confirm_draft', 'leave_room'].includes(action))).toEqual([])
  })

  // The alert belongs to the draft that reads the pool. A room the server marks without a readable
  // catalog (a v8 room started on a pool before A) that is past that draft, or a seat whose draft is
  // done, plays on with no alert: the snapshot still says catalogRevisionUnavailable, and nothing
  // turns it into another revision.
  it.each([
    { status: 'ready', snapshot: () => readySnapshotWithConfirmedRoster() },
    { status: 'live', snapshot: () => liveSnapshot() },
    { status: 'finished', snapshot: () => { const base = liveSnapshot(); return { ...base, room: { ...base.room, status: 'finished' as const } } } },
    { status: 'drafting, seat confirmed', snapshot: () => draftingSnapshotWithConfirmedRoster() },
  ])('shows no catalog alert in a $status v8 room whose catalog the server could not read, and the room stays usable', async ({ status, snapshot: build }) => {
    const base = build()
    const withDiagnostic = (next: MultiplayerSnapshot): MultiplayerSnapshot => ({
      ...next,
      room: { ...next.room, engine_version: 8, catalogRevisionUnavailable: true } as MultiplayerSnapshot['room'],
    })
    const snapshot = withDiagnostic(base)
    // The server's diagnostic reads as it came: no revision, and no fallback to A.
    expect(multiplayerRoomCatalogRevision(snapshot.room)).toBeNull()
    const readySnapshot = withDiagnostic({
      ...base,
      room: { ...base.room, live_state: base.room.live_state ? { ...base.room.live_state, readyPlayerIds: ['p1'] } : null },
    })
    const session = { roomCode: 'ABC123', playerId: 'p1', playerToken: 'token-1' }
    multiplayerMocks.sessions.set(session.roomCode, session)
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'join_room') return { ok: true, snapshot, session }
      if (action === 'mark_live_ready') return { ok: true, snapshot: readySnapshot }
      if (action === 'list_chat') return { ok: true, messages: [] }
      if (action === 'heartbeat') return { ok: true }
      return { ok: true, rooms: [], activeRooms: [] }
    })

    renderMultiplayer(authValue({ displayName: 'Host' }), { initialCode: session.roomCode })

    await screen.findByText('Rival', { selector: '.player-seat .team-name-copy' })
    const alert = 'This room’s catalog is unavailable. Your seat and saved draft are kept.'
    expect(screen.queryByText(alert)).toBeNull()
    expect(screen.getByRole('button', { name: 'Leave room' }).hasAttribute('disabled')).toBe(false)
    if (status === 'live') {
      // The round goes on: the seat marks itself ready and the server's answer lands on screen.
      const ready = screen.queryByRole('button', { name: /Ready for next round/ })
      if (ready) fireEvent.click(ready)
      await waitFor(() => expect(multiplayerMocks.request.mock.calls.some(([action, payload]) =>
        action === 'mark_live_ready' && payload?.playerId === 'p1')).toBe(true))
      await waitFor(() => expect(screen.queryByRole('button', { name: /Ready for next round/ })).toBeNull())
    }
    if (status.startsWith('drafting')) expect(screen.queryByText('Your room draft')).toBeNull()
    expect(screen.queryByText(alert)).toBeNull()
    expect(screen.queryAllByRole('alert')).toEqual([])
    expect(multiplayerMocks.sessions.get(session.roomCode)).toEqual(session)
    expect(multiplayerMocks.request.mock.calls.filter(([action]) =>
      ['draft_progress', 'confirm_draft', 'leave_room'].includes(action))).toEqual([])
  })

  it('keeps the original saved seat if an explicit catalog error prevents reclaim', async () => {
    const session = { roomCode: 'ABC123', playerId: 'p1', playerToken: 'token-1' }
    multiplayerMocks.sessions.set(session.roomCode, session)
    multiplayerMocks.request.mockImplementation(async (action: string, payload?: { playerToken?: string }) => {
      if (action === 'join_room') return { ok: false, error: payload?.playerToken ? 'player-not-found' : 'catalog-pool-unavailable' }
      return { ok: true, rooms: [], activeRooms: [], messages: [] }
    })

    renderMultiplayer(authValue({ displayName: 'Host' }), { initialCode: session.roomCode })

    expect(await screen.findByText('This room’s catalog is unavailable. Your seat and saved draft are kept.')).toBeTruthy()
    expect(multiplayerMocks.sessions.get(session.roomCode)).toEqual(session)
    const joins = multiplayerMocks.request.mock.calls.filter(([action]) => action === 'join_room')
    expect(joins).toEqual(expect.arrayContaining([
      ['join_room', expect.objectContaining({ code: session.roomCode, playerToken: session.playerToken })],
      ['join_room', expect.objectContaining({ code: session.roomCode })],
    ]))
    expect(joins.some(([, payload]) => !payload?.playerToken)).toBe(true)
    expect(multiplayerMocks.request.mock.calls.some(([action]) => action === 'leave_room')).toBe(false)
  })

  it.each([
    { catalogRevision: undefined, revision: 'legacy A (old server)' },
    { catalogRevision: 'v8-fixture-b', revision: 'pinned B (cold reader)' },
  ])('resumes from saved ops on $revision and syncs new rerolls', async ({ catalogRevision }) => {
    // Reproduce a reroll and three picks before F5. Even with A warm, a B room must request
    // and load B before replaying these indices; it cannot use the bundled names.
    await loadPool('brasileirao', false, 8)
    const legacyPool = getPool('brasileirao', false, 8)
    const pool = catalogRevision ? legacyPool.map((squad) => ({
      ...squad, players: squad.players.map((player) => ({ ...player, name: `Fixture ${player.name}` })),
    })) : legacyPool
    if (catalogRevision) loadCatalogFixture.mockResolvedValueOnce(pool)
    const formation = FORMATIONS.find((f) => f.id === '4-3-3')!
    const budget = rerollBudget(false, false)
    const seed = 424242
    let expected = startDraft(
      pool,
      formation,
      mulberry32(deriveMultiplayerDraftSeed(seed, 1)),
      budget.total,
      false,
      potPicksFor('roundRobin'),
      budget.adGated,
    )
    const storedOps: MultiplayerDraftTraceOp[] = [['r']]
    expected = reroll(expected)
    const pickedNames: string[] = []
    for (let i = 0; i < 3; i++) {
      const option = expected.current.players
        .map((candidate, index) => ({ candidate, index, slots: eligibleSlotsFor(candidate, expected) }))
        .find((entry) => entry.slots.length > 0)!
      storedOps.push(['p', option.index, option.slots[0]])
      pickedNames.push(option.candidate.name)
      expected = pickPlayer(expected, option.candidate, option.slots[0])
    }

    const base = liveSnapshot()
    const now = new Date().toISOString()
    const snapshot = {
      ...base,
      room: {
        ...base.room,
        competition: 'brasileirao' as const,
        league: 'brasileirao' as const,
        mode: 'roundRobin' as const,
        capacity: 20,
        status: 'drafting' as const,
        engine_version: 8,
        ...(catalogRevision ? { catalogRevision } : {}),
        seed,
        current_round: 0,
        live_state: null,
        started_at: now,
        updated_at: now,
      },
      players: base.players.slice(0, 2).map((player) => player.id === 'p1'
        ? { ...player, draft_status: 'drafting' as const, picks_count: 3, average: null, xi: null, confirmed_at: null, draft_ops: storedOps }
        : { ...player, draft_status: 'drafting' as const, picks_count: 0, average: null, xi: null, confirmed_at: null }),
    }
    const session = { roomCode: 'ABC123', playerId: 'p1', playerToken: 'token-1' }
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'join_room') return { ok: true, snapshot, session }
      if (action === 'draft_progress') return { ok: true }
      if (action === 'list_chat') return { ok: true, messages: [] }
      if (action === 'heartbeat') return { ok: true }
      return { ok: true, rooms: [], activeRooms: [] }
    })

    renderMultiplayer(authValue({ displayName: 'Host' }))
    fireEvent.change(screen.getByLabelText(/Room code/i), { target: { value: 'ABC123' } })
    fireEvent.click(screen.getByRole('button', { name: /Join room/i }))

    // The draft resumes exactly where it stopped: pick 4 of 11, the same three signings on the
    // sheet, and the spent reroll still spent (2 of 3 left) — never a fresh full-budget draft.
    expect(await screen.findByText('Signing 4/11', undefined, { timeout: 10_000 })).toBeTruthy()
    for (const name of pickedNames) {
      expect(screen.getAllByText(name).length).toBeGreaterThan(0)
    }
    const nextOffer = expected.current.players.find((candidate) => eligibleSlotsFor(candidate, expected).length > 0)!
    expect(screen.getAllByText(nextOffer.name).length).toBeGreaterThan(0)
    if (catalogRevision) {
      expect(loadCatalogFixture).toHaveBeenCalledExactlyOnceWith('brasileirao', false, 8, catalogRevision)
    } else {
      expect(loadCatalogFixture).not.toHaveBeenCalled()
    }
    const rerollButton = screen.getByRole('button', { name: /Re-roll \(2\)/ })

    // A new reroll ships the extended ops list after the trailing debounce. The pick count stays
    // unchanged.
    await threeSecondsOfTimersAfter(() => fireEvent.click(rerollButton))
    const call = multiplayerMocks.request.mock.calls.find(([action, payload]) =>
      action === 'draft_progress' &&
      Array.isArray((payload as { draftOps?: unknown[] }).draftOps) &&
      (payload as { draftOps: unknown[] }).draftOps.length === storedOps.length + 1)
    expect(call).toBeTruthy()
    const sent = call![1] as { draftOps: MultiplayerDraftTraceOp[]; picksCount: number }
    expect(sent.picksCount).toBe(3)
    expect(sent.draftOps.slice(0, storedOps.length)).toEqual(storedOps)
    expect(sent.draftOps[storedOps.length]).toEqual(['r'])
  }, 15_000)

  // The pinned catalog of a draft that cannot be read is a recoverable error, not a lost draft: the
  // seat, the saved ops and the pin stay as they are, nothing is sent, and the next snapshot of the
  // room reads the same catalog again. Once it loads, the draft resumes on the same picks.
  it('retries the pinned catalog on the next snapshot after a failed read, and resumes the same draft', async () => {
    // A revision of its own: the reader of this file keeps what an earlier test loaded.
    const catalogRevision = 'v8-fixture-retry'
    await loadPool('brasileirao', false, 8)
    const pool = getPool('brasileirao', false, 8).map((squad) => ({
      ...squad, players: squad.players.map((player) => ({ ...player, name: `Fixture ${player.name}` })),
    }))
    loadCatalogFixture.mockRejectedValueOnce(new Error('chunk load failed')).mockResolvedValueOnce(pool)
    const formation = FORMATIONS.find((f) => f.id === '4-3-3')!
    const budget = rerollBudget(false, false)
    const seed = 424242
    let expected = startDraft(pool, formation, mulberry32(deriveMultiplayerDraftSeed(seed, 1)), budget.total, false, potPicksFor('roundRobin'), budget.adGated)
    const storedOps: MultiplayerDraftTraceOp[] = []
    const pickedNames: string[] = []
    for (let i = 0; i < 3; i++) {
      const option = expected.current.players
        .map((candidate, index) => ({ candidate, index, slots: eligibleSlotsFor(candidate, expected) }))
        .find((entry) => entry.slots.length > 0)!
      storedOps.push(['p', option.index, option.slots[0]])
      pickedNames.push(option.candidate.name)
      expected = pickPlayer(expected, option.candidate, option.slots[0])
    }
    const base = liveSnapshot()
    const now = new Date().toISOString()
    const snapshot = {
      ...base,
      room: {
        ...base.room, competition: 'brasileirao' as const, league: 'brasileirao' as const, mode: 'roundRobin' as const,
        capacity: 20, status: 'drafting' as const, engine_version: 8, catalogRevision, seed, current_round: 0,
        live_state: null, started_at: now, updated_at: now,
      },
      players: base.players.slice(0, 2).map((player) => player.id === 'p1'
        ? { ...player, draft_status: 'drafting' as const, picks_count: 3, average: null, xi: null, confirmed_at: null, draft_ops: storedOps }
        : { ...player, draft_status: 'drafting' as const, picks_count: 0, average: null, xi: null, confirmed_at: null }),
    }
    const session = { roomCode: 'ABC123', playerId: 'p1', playerToken: 'token-1' }
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'join_room') return { ok: true, snapshot, session }
      if (action === 'list_chat') return { ok: true, messages: [] }
      if (action === 'heartbeat') return { ok: true }
      return { ok: true, rooms: [], activeRooms: [] }
    })
    let pushSnapshot: ((next: MultiplayerSnapshot) => void) | null = null
    multiplayerMocks.watch.mockImplementation(async (_roomId: string, _code: string, onChange: (next: MultiplayerSnapshot) => void) => {
      pushSnapshot = onChange
      return () => {}
    })

    renderMultiplayer(authValue({ displayName: 'Host' }))
    fireEvent.change(screen.getByLabelText(/Room code/i), { target: { value: 'ABC123' } })
    fireEvent.click(screen.getByRole('button', { name: /Join room/i }))

    const alert = 'This room’s catalog is unavailable. Your seat and saved draft are kept.'
    expect(await screen.findByText(alert)).toBeTruthy()
    expect(loadCatalogFixture).toHaveBeenCalledTimes(1)
    expect(screen.queryByText('Your room draft')).toBeNull()
    const draftWrites = () => multiplayerMocks.request.mock.calls.filter(([action]) =>
      ['draft_progress', 'confirm_draft', 'leave_room'].includes(action))
    expect(draftWrites()).toEqual([])

    // The reader is back: the next snapshot of the room (same pin, same ops) reads it again.
    await waitFor(() => expect(pushSnapshot).toBeTypeOf('function'))
    act(() => pushSnapshot!({ ...snapshot, room: { ...snapshot.room } }))
    expect(await screen.findByText('Signing 4/11', undefined, { timeout: 10_000 })).toBeTruthy()
    for (const name of pickedNames) expect(screen.getAllByText(name).length).toBeGreaterThan(0)
    const nextOffer = expected.current.players.find((candidate) => eligibleSlotsFor(candidate, expected).length > 0)!
    expect(screen.getAllByText(nextOffer.name).length).toBeGreaterThan(0)
    expect(loadCatalogFixture.mock.calls).toEqual([
      ['brasileirao', false, 8, catalogRevision],
      ['brasileirao', false, 8, catalogRevision],
    ])
    expect(screen.queryByText(alert)).toBeNull()
    expect(draftWrites()).toEqual([])
  }, 15_000)

  // The poll (get_room) strips every seat's draft_ops, the viewer's own included: only the seat's
  // own answers (join, reclaim, draft_progress) carry them. A retry after a failed catalog read (on
  // this client, or the Edge's) comes from such a poll, and must still replay the ops the server
  // gave the seat, or the draft restarts at 0/11 on other offers and its confirmation is refused.
  it.each([
    { failure: 'the client could not read the pinned catalog', edge: false, revision: 'v8-fixture-retry-poll' },
    { failure: 'the Edge marked the catalog unavailable on entry', edge: true, revision: 'v8-fixture-retry-edge' },
  ])('resumes the saved picks from a poll without draft_ops when $failure', async ({ edge, revision: catalogRevision }) => {
    await loadPool('brasileirao', false, 8)
    const pool = getPool('brasileirao', false, 8).map((squad) => ({
      ...squad, players: squad.players.map((player) => ({ ...player, name: `Fixture ${player.name}` })),
    }))
    if (edge) loadCatalogFixture.mockResolvedValueOnce(pool)
    else loadCatalogFixture.mockRejectedValueOnce(new Error('chunk load failed')).mockResolvedValueOnce(pool)
    const formation = FORMATIONS.find((f) => f.id === '4-3-3')!
    const budget = rerollBudget(false, false)
    const seed = 434343
    let expected = startDraft(pool, formation, mulberry32(deriveMultiplayerDraftSeed(seed, 1)), budget.total, false, potPicksFor('roundRobin'), budget.adGated)
    const storedOps: MultiplayerDraftTraceOp[] = []
    const pickedNames: string[] = []
    for (let i = 0; i < 3; i++) {
      const option = expected.current.players
        .map((candidate, index) => ({ candidate, index, slots: eligibleSlotsFor(candidate, expected) }))
        .find((entry) => entry.slots.length > 0)!
      storedOps.push(['p', option.index, option.slots[0]])
      pickedNames.push(option.candidate.name)
      expected = pickPlayer(expected, option.candidate, option.slots[0])
    }
    const base = liveSnapshot()
    const now = new Date().toISOString()
    const room = {
      ...base.room, competition: 'brasileirao' as const, league: 'brasileirao' as const, mode: 'roundRobin' as const,
      capacity: 20, status: 'drafting' as const, engine_version: 8, catalogRevision, seed, current_round: 0,
      live_state: null, started_at: now, updated_at: now,
    }
    const players = base.players.slice(0, 2).map((player) => player.id === 'p1'
      ? { ...player, draft_status: 'drafting' as const, picks_count: 3, average: null, xi: null, confirmed_at: null, draft_ops: storedOps }
      : { ...player, draft_status: 'drafting' as const, picks_count: 0, average: null, xi: null, confirmed_at: null })
    // The seat's own answer: the join carries its ops (the Edge case also marks the catalog unread).
    const joined = {
      ...base,
      room: edge ? { ...room, catalogRevisionUnavailable: true } as MultiplayerSnapshot['room'] : room,
      players,
    }
    // What the poll returns: the same room, with no draft_ops on any seat.
    const polled = {
      ...base,
      room: { ...room },
      players: players.map((player) => {
        const polledPlayer: Record<string, unknown> = { ...player }
        delete polledPlayer.draft_ops
        return polledPlayer
      }),
    } as unknown as MultiplayerSnapshot
    expect(polled.players.some((player) => 'draft_ops' in player)).toBe(false)
    const session = { roomCode: 'ABC123', playerId: 'p1', playerToken: 'token-1' }
    multiplayerMocks.sessions.set(session.roomCode, session)
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'join_room') return { ok: true, snapshot: joined, session }
      if (action === 'list_chat') return { ok: true, messages: [] }
      if (action === 'heartbeat') return { ok: true }
      return { ok: true, rooms: [], activeRooms: [] }
    })
    let pushSnapshot: ((next: MultiplayerSnapshot) => void) | null = null
    multiplayerMocks.watch.mockImplementation(async (_roomId: string, _code: string, onChange: (next: MultiplayerSnapshot) => void) => {
      pushSnapshot = onChange
      return () => {}
    })

    renderMultiplayer(authValue({ displayName: 'Host' }), { initialCode: session.roomCode })

    const alert = 'This room’s catalog is unavailable. Your seat and saved draft are kept.'
    expect(await screen.findByText(alert)).toBeTruthy()
    expect(screen.queryByText('Your room draft')).toBeNull()
    const draftWrites = () => multiplayerMocks.request.mock.calls.filter(([action]) =>
      ['draft_progress', 'confirm_draft', 'leave_room'].includes(action))
    expect(draftWrites()).toEqual([])

    // The catalog reads again, and the snapshot that triggers the retry is a poll.
    await waitFor(() => expect(pushSnapshot).toBeTypeOf('function'))
    act(() => pushSnapshot!(polled))
    expect(await screen.findByText('Signing 4/11', undefined, { timeout: 10_000 })).toBeTruthy()
    expect(screen.queryByText('Signing 1/11')).toBeNull()
    for (const name of pickedNames) expect(screen.getAllByText(name).length).toBeGreaterThan(0)
    const nextOffer = expected.current.players.find((candidate) => eligibleSlotsFor(candidate, expected).length > 0)!
    expect(screen.getAllByText(nextOffer.name).length).toBeGreaterThan(0)
    expect(loadCatalogFixture.mock.calls).toEqual(edge
      ? [['brasileirao', false, 8, catalogRevision]]
      : [['brasileirao', false, 8, catalogRevision], ['brasileirao', false, 8, catalogRevision]])
    expect(screen.queryByText(alert)).toBeNull()
    expect(draftWrites()).toEqual([])
  }, 15_000)

  // "Drag to swap" in a room: the server replays the seat's draft, so each move of a signed player
  // is an op of the ledger, ['s', fromSlot, toSlot].
  describe('moves of a signed player in a room draft', () => {
    const lineupRow = (slot: number) => document.querySelectorAll<HTMLElement>('.lineup-panel .slot-row')[slot]
    const sentProgress = () => multiplayerMocks.request.mock.calls
      .filter(([action]) => action === 'draft_progress')
      .map(([, payload]) => payload as { draftOps: MultiplayerDraftTraceOp[]; picksCount: number })

    // The room client is mocked here: what its last answer said about the op is set by hand
    // (tests/multiplayer-connection.test.ts covers the real client).
    beforeEach(() => noteServerDraftTraceSwap(1))
    afterEach(() => resetServerDraftTraceSwapForTests())

    // The seat's draft up to the first pair of signed players who can change places, then that
    // pair changing places `exchanges` times, as the ledger of the server holds it.
    async function openDraftWithMoves(exchanges: number) {
      await loadPool('brasileirao', false, ENGINE_VERSION)
      const formation = FORMATIONS.find((f) => f.id === '4-3-3')!
      const budget = rerollBudget(false, false)
      const seed = 424242
      let expected = startDraft(getPool('brasileirao', false, ENGINE_VERSION), formation, mulberry32(deriveMultiplayerDraftSeed(seed, 1)),
        budget.total, false, potPicksFor('roundRobin'), budget.adGated)
      const storedOps: MultiplayerDraftTraceOp[] = []
      const exchange = () => offeredMoves(expected).find(([, to]) => expected.picks[to] !== null)
      while (!exchange()) {
        const option = expected.current.players
          .map((candidate, index) => ({ candidate, index, slots: eligibleSlotsFor(candidate, expected) }))
          .find((entry) => entry.slots.length > 0)!
        storedOps.push(['p', option.index, option.slots[0]])
        expected = pickPlayer(expected, option.candidate, option.slots[0])
        if (storedOps.length >= 10) throw new Error('no pair of signed players can change places in ten signings')
      }
      const picks = storedOps.length
      const [a, b] = exchange()!
      for (let i = 0; i < exchanges; i++) {
        const [from, to] = i % 2 === 0 ? [a, b] : [b, a]
        storedOps.push(['s', from, to])
        const next = swapDraftSlots(expected, from, to)
        expect(next).not.toBe(expected)
        expected = next
      }

      const base = liveSnapshot()
      const now = new Date().toISOString()
      const snapshot: MultiplayerSnapshot = {
        ...base,
        room: {
          ...base.room, competition: 'brasileirao', league: 'brasileirao', mode: 'roundRobin', capacity: 20,
          status: 'drafting', seed, current_round: 0, live_state: null, started_at: now, updated_at: now,
        },
        players: base.players.slice(0, 2).map((player) => player.id === 'p1'
          ? { ...player, draft_status: 'drafting' as const, picks_count: picks, average: null, xi: null, confirmed_at: null, draft_ops: storedOps }
          : { ...player, draft_status: 'drafting' as const, picks_count: 0, average: null, xi: null, confirmed_at: null }),
      }
      const session = { roomCode: 'ABC123', playerId: 'p1', playerToken: 'token-1' }
      multiplayerMocks.request.mockImplementation(async (action: string) => {
        if (action === 'join_room') return { ok: true, snapshot, session }
        if (action === 'draft_progress') return { ok: true }
        if (action === 'list_chat') return { ok: true, messages: [] }
        if (action === 'heartbeat') return { ok: true }
        return { ok: true, rooms: [], activeRooms: [] }
      })
      renderMultiplayer(authValue({ displayName: 'Host' }))
      fireEvent.change(screen.getByLabelText(/Room code/i), { target: { value: 'ABC123' } })
      fireEvent.click(screen.getByRole('button', { name: /Join room/i }))
      expect(await screen.findByText(`Signing ${picks + 1}/11`, undefined, { timeout: 10_000 })).toBeTruthy()
      return { expected, storedOps, picks, a, b }
    }

    it('resumes a draft with moves in the stored ops where it stopped, and sends a new move to the ledger', async () => {
      const { expected, storedOps, picks, a, b } = await openDraftWithMoves(3)
      // Three exchanges: the two players are in each other's slots, as the replay of the ledger says.
      expected.picks.forEach((pick, slot) => {
        if (pick) expect(lineupRow(slot).textContent).toContain(pick.name)
      })
      expect(expected.picks[a]!.name).not.toBe(expected.picks[b]!.name)

      // The move without a drag: a tap on the player, a tap on the slot.
      expect(lineupRow(a).getAttribute('role')).toBe('button')
      fireEvent.click(lineupRow(a))
      expect(lineupRow(b).className).toContain('is-swap-target')
      await threeSecondsOfTimersAfter(() => {
        fireEvent.click(lineupRow(b))
        expect(lineupRow(a).textContent).toContain(expected.picks[b]!.name)
        expect(lineupRow(b).textContent).toContain(expected.picks[a]!.name)
      })

      const sent = sentProgress().find((payload) => payload.draftOps.length === storedOps.length + 1)
      expect(sent).toBeTruthy()
      expect(sent!.draftOps.slice(0, storedOps.length)).toEqual(storedOps)
      expect(sent!.draftOps[storedOps.length]).toEqual(['s', a, b])
      // A move signs nobody.
      expect(sent!.picksCount).toBe(picks)
    }, 15_000)

    const swapsSent = (payload: { draftOps: MultiplayerDraftTraceOp[] }) => payload.draftOps.filter((op) => op[0] === 's').length
    const swapHint = () => document.querySelector('.lineup-panel .lineup-swap-hint')

    it('refuses the move the ledger has no room for, with a notice, and sends nothing for it', async () => {
      const { expected, storedOps, a, b } = await openDraftWithMoves(DRAFT_TRACE_SWAPS_MAX - 1)
      // One move left: the rows take it, and it goes to the ledger like the others.
      expect(document.querySelectorAll('.lineup-panel [data-swap-slot]')).toHaveLength(11)
      fireEvent.click(lineupRow(b))
      await threeSecondsOfTimersAfter(() => fireEvent.click(lineupRow(a)))
      expect(sentProgress().some((payload) => swapsSent(payload) === DRAFT_TRACE_SWAPS_MAX)).toBe(true)
      expect(lineupRow(a).textContent).toContain(expected.picks[b]!.name)
      expect(swapHint()?.textContent).toBe('Hold and drag a player to change his position.')

      // One more: the line-up stays as it is and the line under it says why.
      fireEvent.click(lineupRow(a))
      expect(lineupRow(b).className).toContain('is-swap-target')
      fireEvent.click(lineupRow(b))
      expect(lineupRow(a).textContent).toContain(expected.picks[b]!.name)
      expect(lineupRow(b).textContent).toContain(expected.picks[a]!.name)
      expect(swapHint()?.textContent).toBe('Position swap limit reached.')
      expect(swapHint()?.className).toBe('lineup-swap-hint is-notice')

      // The signings and the re-rolls go on, and the ledger the server replays never got the move.
      await threeSecondsOfTimersAfter(() => fireEvent.click(screen.getByRole('button', { name: /Re-roll \(3\)/ })))
      const sent = sentProgress().find((payload) => payload.draftOps.length === storedOps.length + 2)
      expect(sent).toBeTruthy()
      expect(sent!.draftOps[storedOps.length]).toEqual(['s', b, a])
      expect(sent!.draftOps[storedOps.length + 1]).toEqual(['r'])
      expect(sentProgress().every((payload) => swapsSent(payload) <= DRAFT_TRACE_SWAPS_MAX)).toBe(true)
    }, 15_000)

    it('opens a draft whose ledger is already full of moves, and refuses the first one with the notice', async () => {
      const { expected, a, b } = await openDraftWithMoves(DRAFT_TRACE_SWAPS_MAX)
      expect(document.querySelectorAll('.lineup-panel .slot-row')).toHaveLength(11)
      // Nothing is said before a move is refused.
      expect(swapHint()?.textContent).toBe('Hold and drag a player to change his position.')
      fireEvent.click(lineupRow(a))
      fireEvent.click(lineupRow(b))
      expect(lineupRow(a).textContent).toContain(expected.picks[a]!.name)
      expect(lineupRow(b).textContent).toContain(expected.picks[b]!.name)
      expect(swapHint()?.textContent).toBe('Position swap limit reached.')
      expect(sentProgress().every((payload) => swapsSent(payload) <= DRAFT_TRACE_SWAPS_MAX)).toBe(true)
    }, 15_000)

    it('offers no move while the server has not said it replays one: an older deploy would refuse the whole draft', async () => {
      resetServerDraftTraceSwapForTests()
      const { expected, a, b, storedOps } = await openDraftWithMoves(1)
      // The draft itself resumes, moves of the ledger included (this client knows the op).
      expect(lineupRow(a).textContent).toContain(expected.picks[a]!.name)
      expect(document.querySelector('.lineup-panel [data-swap-slot], .lineup-panel [role="button"], .lineup-swap-hint')).toBeNull()
      fireEvent.click(lineupRow(a))
      fireEvent.click(lineupRow(b))
      expect(lineupRow(a).textContent).toContain(expected.picks[a]!.name)
      // The signings and the re-rolls go on as before, and no move is sent.
      await threeSecondsOfTimersAfter(() => fireEvent.click(screen.getByRole('button', { name: /Re-roll \(3\)/ })))
      expect(sentProgress().some((payload) => payload.draftOps.length === storedOps.length + 1)).toBe(true)
      expect(sentProgress().every((payload) => payload.draftOps.filter((op) => op[0] === 's').length === 1)).toBe(true)
    }, 15_000)
  })

  it.each([
    ['admin@example.invalid', true],
    ['other@gmail.com', false],
  ])('only requests and displays private lobbies for %s', async (email, includePrivate) => {
    setLang('pt')
    const base = liveSnapshot()
    const privateRoom = liveSnapshot({ room: { ...base.room, id: 'private-room', code: 'OWN777', status: 'lobby', visibility: 'private', settings: { ...base.room.settings, waitUntilFull: true } as MultiplayerRoomSettings } })
    const publicRoom = liveSnapshot({ room: { ...base.room, id: 'public-room', code: 'PUB777', status: 'lobby', visibility: 'public', settings: { ...base.room.settings, waitUntilFull: true } as MultiplayerRoomSettings } })
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'list_public') return { ok: true, rooms: [publicSummary(privateRoom), publicSummary(publicRoom)], activeRooms: [] }
      return { ok: true, rooms: [] }
    })
    const { container } = renderMultiplayer(authValue({ email }))
    await waitFor(() => expect(multiplayerMocks.request).toHaveBeenCalledWith('list_public', { includePrivate }))
    const board = container.querySelector('.mpl-board')!
    await waitFor(() => expect(board.textContent).toContain('PUB777'))
    expect(board.textContent?.includes('OWN777')).toBe(includePrivate)
    if (includePrivate) expect(board.textContent).toContain('Privada')
  })

  it('offers membership for private hosting without sending a free account creation request', async () => {
    setLang('pt')
    const onUpsell = vi.fn()
    const gtag = vi.fn()
    ;(window as unknown as { gtag?: typeof gtag }).gtag = gtag
    renderMultiplayer(authValue({ paid: false, displayName: 'Host' }), { onUpsell })
    fireEvent.click(screen.getByRole('button', { name: /Sala privada/ }))
    expect(screen.getByText(/Seus amigos entram grátis pelo convite/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /Vire membro e crie sua sala/ }))
    expect(onUpsell).toHaveBeenCalledOnce()
    expect(onUpsell).toHaveBeenCalledWith('multiplayer_private_room', undefined)
    expect(gtag).toHaveBeenCalledWith('event', 'membership_cta_clicked', expect.objectContaining({ surface: 'multiplayer_private_room' }))
    delete (window as unknown as { gtag?: unknown }).gtag
    expect(multiplayerMocks.request.mock.calls.some(([action]) => action === 'create_room')).toBe(false)
  })

  it('hands the Black Friday year to the member offer while the lock reason of the create button prints its price', async () => {
    setLang('pt')
    callPriceMocks.campaign = true
    try {
      const onUpsell = vi.fn()
      const { container } = renderMultiplayer(authValue({ paid: false, displayName: 'Host' }), { onUpsell })
      fireEvent.click(screen.getByRole('button', { name: /Sala privada/ }))
      const reason = container.querySelector<HTMLElement>('.mpl-cta-reason')!
      expect(reason.textContent).toBe('Sala privada é vantagem de membro (R$59 no 1º ano). ')
      fireEvent.click(screen.getByRole('button', { name: /Vire membro e crie sua sala/ }))
      // A phone drops the reason (MultiplayerLobby.css): without the price on screen, no promise.
      reason.style.display = 'none'
      fireEvent.click(screen.getByRole('button', { name: /Vire membro e crie sua sala/ }))
      expect(onUpsell.mock.calls).toEqual([['multiplayer_private_room', 'black-friday'], ['multiplayer_private_room', undefined]])
    } finally {
      callPriceMocks.campaign = false
    }
  })

  // The 7-day trial (src/memberTrial.ts) goes on the locked button, which every width shows: the
  // reason drops its price note, and the button hands the trial over even where the reason is hidden.
  it('puts the 7-day trial on the locked create button of a private room and hands it to the member offer', async () => {
    setLang('pt')
    callPriceMocks.trial = true
    try {
      const onUpsell = vi.fn()
      const { container } = renderMultiplayer(authValue({ paid: false, displayName: 'Host' }), { onUpsell })
      fireEvent.click(screen.getByRole('button', { name: /Sala privada/ }))
      const reason = container.querySelector<HTMLElement>('.mpl-cta-reason')!
      expect(reason.textContent).toBe('Sala privada é vantagem de membro. ')
      const button = screen.getByRole('button', { name: '★ Crie sua sala · 7 dias grátis →' })
      fireEvent.click(button)
      reason.style.display = 'none'
      fireEvent.click(button)
      expect(onUpsell.mock.calls).toEqual([['multiplayer_private_room', 'trial'], ['multiplayer_private_room', 'trial']])

      // The lock of a members-only cup reads the same.
      fireEvent.click(screen.getByRole('button', { name: /Sala pública/ }))
      fireEvent.click(screen.getByRole('button', { name: 'Copa Libertadores · vantagem de membro' }))
      expect(container.querySelector('.mpl-cta-reason')?.textContent).toBe('Criar sala de Copa Libertadores é vantagem de membro. ')
      fireEvent.click(screen.getByRole('button', { name: '★ Crie sua sala · 7 dias grátis →' }))
      await waitFor(() => expect(onUpsell).toHaveBeenLastCalledWith('multiplayer_libertadores', 'trial'))
    } finally {
      callPriceMocks.trial = false
    }
  })

  it.each([
    [true, 'private'],
    [false, 'public'],
  ] as const)('keeps allowed hosting available: member=%s, visibility=%s', async (paid, visibility) => {
    setLang('pt')
    renderMultiplayer(authValue({ paid, displayName: 'Host' }))
    fireEvent.click(screen.getByRole('button', { name: visibility === 'private' ? /Sala privada/ : /Sala pública/ }))
    fireEvent.click(screen.getByRole('button', { name: /Criar sala ao vivo/ }))
    await waitFor(() => expect(multiplayerMocks.request).toHaveBeenCalledWith('create_room', expect.objectContaining({ visibility })))
  })

  it('shows the membership offer when the server rejects private hosting after membership expires', async () => {
    setLang('pt')
    const onUpsell = vi.fn()
    multiplayerMocks.request.mockImplementation(async (action: string) => action === 'create_room'
      ? { ok: false, error: 'member-required' }
      : { ok: true, rooms: [], activeRooms: [] })
    renderMultiplayer(authValue({ paid: true, displayName: 'Host' }), { onUpsell })
    fireEvent.click(screen.getByRole('button', { name: /Sala privada/ }))
    fireEvent.click(screen.getByRole('button', { name: /Criar sala ao vivo/ }))
    await waitFor(() => expect(onUpsell).toHaveBeenCalledOnce())
    expect(screen.queryByText('member-required')).toBeNull()
  })

  it('allows a free friend to join a private room by invitation', async () => {
    setLang('pt')
    const base = liveSnapshot()
    const lobby = { ...base, room: { ...base.room, visibility: 'private', status: 'lobby', current_round: 0, live_state: null } }
    const onUpsell = vi.fn()
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'join_room') return { ok: true, snapshot: lobby, session: { roomCode: 'ABC123', playerId: 'p1', playerToken: 'invite-token' } }
      if (action === 'list_chat') return { ok: true, messages: [] }
      return { ok: true, rooms: [], activeRooms: [] }
    })
    const view = renderMultiplayer(authValue({ paid: false, displayName: 'Friend' }), { onUpsell })
    fireEvent.change(screen.getByLabelText(/Código da sala/i), { target: { value: 'ABC123' } })
    fireEvent.click(screen.getByRole('button', { name: /Entrar na sala/i }))
    await waitFor(() => expect(view.container.querySelector('.room-code')?.textContent).toContain('ABC123'))
    expect(onUpsell).not.toHaveBeenCalled()
  })

})

// The private draft of a room has a clock. At zero the app completes the XI of a player who is
// still on the screen and confirms it by itself: the trace first (draft_progress), then
// confirm_draft. Those requests leave at or after the deadline, and the server keeps the seat for a
// short grace after it (supabase/functions/_shared/multiplayerDraftDeadline.ts), so the answer of a
// player who is there is the room with the seat confirmed. Only a confirmation that arrives after
// the grace is answered `draft-abandoned`, and then the screen says the player left the room.
describe('Room draft · the clock reaches zero with the player on the screen', () => {
  const T0 = Date.parse('2026-12-01T15:00:00.000Z')
  const DRAFT_MS = MULTIPLAYER_TIMING.draftTimeoutMs

  // A room in the draft whose clock has 10 s left at T0: the viewer's seat with three signings,
  // nobody touching the screen. `answerConfirm` is the server's answer to the app's own confirm.
  async function openDraftNearZero(answerConfirm: (payload: Row, snapshot: MultiplayerSnapshot) => unknown) {
    await loadPool('brasileirao', false, ENGINE_VERSION)
    const formation = FORMATIONS.find((f) => f.id === '4-3-3')!
    const budget = rerollBudget(false, false)
    const seed = 424242
    let expected = startDraft(getPool('brasileirao', false, ENGINE_VERSION), formation, mulberry32(deriveMultiplayerDraftSeed(seed, 1)),
      budget.total, false, potPicksFor('roundRobin'), budget.adGated)
    const storedOps: MultiplayerDraftTraceOp[] = []
    for (let i = 0; i < 3; i++) {
      const option = expected.current.players
        .map((candidate, index) => ({ candidate, index, slots: eligibleSlotsFor(candidate, expected) }))
        .find((entry) => entry.slots.length > 0)!
      storedOps.push(['p', option.index, option.slots[0]])
      expected = pickPlayer(expected, option.candidate, option.slots[0])
    }
    const startedAt = new Date(T0 + 10_000 - DRAFT_MS).toISOString()
    const base = liveSnapshot()
    const snapshot: MultiplayerSnapshot = {
      ...base,
      room: {
        ...base.room, competition: 'brasileirao', league: 'brasileirao', mode: 'roundRobin', capacity: 20, status: 'drafting',
        seed, current_round: 0, live_state: null, host_player_id: 'p2', created_at: startedAt, started_at: startedAt, updated_at: startedAt,
      },
      players: base.players.slice(0, 2).map((player) => player.id === 'p1'
        ? { ...player, draft_status: 'drafting' as const, picks_count: 3, average: null, xi: null, confirmed_at: null, draft_ops: storedOps }
        : { ...player, draft_status: 'drafting' as const, picks_count: 6, average: null, xi: null, confirmed_at: null }),
    }
    const session = { roomCode: 'ABC123', playerId: 'p1', playerToken: 'token-1' }
    multiplayerMocks.sessions.set('ABC123', session)
    multiplayerMocks.request.mockImplementation(async (action: string, payload: Row = {}) => {
      if (action === 'join_room') return { ok: true, snapshot, session }
      if (action === 'draft_progress') return { ok: true }
      if (action === 'confirm_draft') return answerConfirm(payload, snapshot)
      if (action === 'list_chat') return { ok: true, messages: [] }
      if (action === 'heartbeat') return { ok: true }
      return { ok: true, rooms: [], activeRooms: [] }
    })
    setLang('pt')
    const view = renderMultiplayer(authValue({ displayName: 'Host' }), { initialCode: 'ABC123' })
    expect(await screen.findByText('Contratação 4/11', undefined, { timeout: 10_000 })).toBeTruthy()
    return { view, storedOps, deadline: T0 + 10_000 }
  }
  const sent = (action: string) => multiplayerMocks.request.mock.calls.filter(([name]) => name === action).map(([, payload]) => payload as Row)
  const order = () => multiplayerMocks.request.mock.calls.map(([name]) => name as string).filter((name) => name === 'draft_progress' || name === 'confirm_draft')
  // The screen reads the clock on a 1 s tick: two of them.
  const twoTicks = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 2_100)) })

  it('completes the draft, sends the trace and then the confirmation, and keeps the seat when the server accepts it', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(T0)
    try {
      const { view, storedOps, deadline } = await openDraftNearZero((payload, snapshot) => ({
        ok: true,
        snapshot: {
          ...snapshot,
          players: snapshot.players.map((player) => player.id === 'p1'
            ? { ...player, draft_status: 'confirmed' as const, picks_count: 11, xi: payload.xi as XIEntry[], average: Number(payload.average), confirmed_at: new Date(Date.now()).toISOString() }
            : player),
        },
      }))
      expect(view.container.textContent).toContain('Se o tempo acabar antes da confirmação, você sai da sala e uma CPU assume a vaga.')
      // One millisecond before zero the screen waits: nothing is completed or sent for the player.
      vi.setSystemTime(deadline - 1)
      await twoTicks()
      expect(order()).toEqual([])
      expect(screen.getByText('Contratação 4/11')).toBeTruthy()

      vi.setSystemTime(deadline)
      await waitFor(() => expect(sent('confirm_draft')).toHaveLength(1), { timeout: 5_000 })
      // The trace goes first, with the three signings the player made and the eight the app made.
      expect(order()).toEqual(['draft_progress', 'confirm_draft'])
      const [progress] = sent('draft_progress')
      const [confirm] = sent('confirm_draft')
      const trace = progress.draftOps as MultiplayerDraftTraceOp[]
      expect(progress.picksCount).toBe(11)
      expect(trace.slice(0, storedOps.length)).toEqual(storedOps)
      expect(trace.filter((operation) => operation[0] === 'p')).toHaveLength(11)
      expect(confirm.draftOps).toEqual(trace)
      expect(confirm.xi as XIEntry[]).toHaveLength(11)
      expect((confirm.xi as XIEntry[]).every((entry) => !!entry.name && entry.overall > 0)).toBe(true)
      expect(confirm).toMatchObject({ code: 'ABC123', playerId: 'p1', playerToken: 'token-1' })

      // The room stays on the screen with the seat confirmed, waiting for the other player.
      await waitFor(() => expect(view.container.querySelector('.room-panel')?.textContent).toContain('1/2 confirmados'))
      expect(view.container.querySelector('.room-code')?.textContent).toContain('ABC123')
      expect(screen.queryByText('Contratação 4/11')).toBeNull()
      expect(view.container.textContent).not.toContain('Você saiu da sala')
      expect(view.container.querySelector('.multiplayer-abandonment-panel')).toBeNull()
      expect(multiplayerMocks.sessions.has('ABC123')).toBe(true)
      // One confirmation: later ticks send nothing more.
      await twoTicks()
      expect(order()).toEqual(['draft_progress', 'confirm_draft'])
    } finally {
      vi.useRealTimers()
    }
  }, 30_000)

  it('still says the player left the room when the confirmation arrives after the grace (draft-abandoned)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(T0)
    try {
      const { view, deadline } = await openDraftNearZero(() => ({ ok: false, error: 'draft-abandoned' }))
      vi.setSystemTime(deadline)
      await waitFor(() => expect(sent('confirm_draft')).toHaveLength(1), { timeout: 5_000 })
      expect(order()).toEqual(['draft_progress', 'confirm_draft'])
      const panel = await waitFor(() => {
        const element = view.container.querySelector('.multiplayer-abandonment-panel')
        expect(element).toBeTruthy()
        return element as HTMLElement
      })
      expect(within(panel).getByRole('heading', { name: 'Você saiu da sala' })).toBeTruthy()
      expect(panel.textContent).toContain('Sua vaga virou CPU para o campeonato continuar.')
      expect(view.container.querySelector('.room-code')).toBeNull()
      expect(multiplayerMocks.sessions.has('ABC123')).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  }, 30_000)
})

describe('Copa Sudamericana room · the knockout play-off has the name the solo game gives it', () => {
  // The server labels the stage 'play-off' in a Sudamericana room and in a Champions League room.
  // The solo Copa Sudamericana calls it Repescagem / Knockout play-off / Repechaje (stageLabel in
  // src/engine/season.ts), and so does the description of the room; a Champions room keeps Play-off.
  type Lang = 'pt' | 'en' | 'es'
  const LANGS: Lang[] = ['pt', 'en', 'es']
  const STAGE: Record<'sudamericana' | 'champions', Record<Lang, string>> = {
    sudamericana: { pt: 'Repescagem', en: 'Knockout play-off', es: 'Repechaje' },
    champions: { pt: 'play-off', en: 'Play-off', es: 'Play-off' },
  }
  // The words of the solo link preview (stagePhrase in src/shareMeta.ts) after "Você" / "You" / nothing.
  const OUT: Record<'sudamericana' | 'champions', Record<Lang, string>> = {
    sudamericana: { pt: 'Você caiu na repescagem', en: 'You went out in the knockout play-off', es: 'Caíste en el repechaje' },
    champions: { pt: 'Você caiu no play-off', en: 'You went out in the play-off', es: 'Caíste en el play-off' },
  }
  const LEG: Record<1 | 2, Record<Lang, string>> = { 1: { pt: 'ida', en: '1st leg', es: 'ida' }, 2: { pt: 'volta', en: '2nd leg', es: 'vuelta' } }
  const WATCH: Record<Lang, string> = { pt: 'Pode acompanhar o resto da sala ao vivo.', en: 'You can keep watching the room live.', es: 'Puedes seguir viendo la sala en vivo.' }
  const UNDECIDED: Record<Lang, string> = { pt: 'O campeão ainda está em disputa.', en: 'The champion is still undecided.', es: 'El campeón sigue en disputa.' }

  // The second leg of the play-off, an hour ago: the viewer (p1) lost the tie and is out.
  function playoffSnapshot(competition: 'sudamericana' | 'champions', leg: 1 | 2): MultiplayerSnapshot {
    const base = liveSnapshot()
    const fixture = base.room.live_state!.fixtures[0]
    const round = (competition === 'champions' ? 8 : 6) + leg
    const tieId = `${competition}-play-off-1`
    const firstLeg = { ...fixture, id: `r${round - leg + 1}-m1`, tieId, tieLeg: 1 as const, homePlayerId: 'p2', awayPlayerId: 'p1', homeName: 'Rival', awayName: 'Host', homeGoals: 2, awayGoals: 0, winnerPlayerId: null, events: [] }
    const secondLeg = { ...fixture, id: `r${round}-m1`, tieId, tieLeg: 2 as const, homeGoals: 0, awayGoals: 1, aggregateHomeGoals: 0, aggregateAwayGoals: 3, winnerPlayerId: 'p2', events: [] }
    return {
      ...base,
      room: {
        ...base.room,
        competition,
        league: competition,
        mode: competition,
        capacity: competition === 'champions' ? 36 : 32,
        current_round: round,
        live_state: {
          ...base.room.live_state!,
          roundNumber: round,
          label: `play-off — ${leg === 1 ? 'ida' : 'volta'}`,
          createdAt: new Date(Date.now() - 3_600_000).toISOString(),
          phase: 'knockout',
          knockoutStageLabel: 'play-off',
          knockoutLeg: leg,
          fixtures: [leg === 1 ? firstLeg : secondLeg],
          ...(leg === 2 ? { eliminatedPlayerIds: ['p1'], eliminationLabels: { p1: 'play-off' }, advancingPlayerIds: ['p2', 'p3'] } : {}),
          bracket: [{ label: 'play-off', fixtures: leg === 1 ? [firstLeg] : [firstLeg, secondLeg] }],
        },
      },
    }
  }

  async function openRoom(snapshot: MultiplayerSnapshot, lang: Lang) {
    setLang(lang)
    const session = { roomCode: 'ABC123', playerId: 'p1', playerToken: 'token-1' }
    multiplayerMocks.sessions.set('ABC123', session)
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'join_room') return { ok: true, snapshot, session }
      if (action === 'list_chat') return { ok: true, messages: [] }
      if (action === 'heartbeat') return { ok: true }
      return { ok: true, rooms: [], activeRooms: [] }
    })
    const view = renderMultiplayer(authValue({ paid: true, displayName: 'Host' }), { initialCode: 'ABC123' })
    await waitFor(() => expect(view.container.querySelector('.room-now-panel h2')).toBeTruthy())
    return view
  }

  function closeRoom(view: ReturnType<typeof renderMultiplayer>) {
    view.unmount()
    multiplayerMocks.request.mockReset()
    multiplayerMocks.sessions.clear()
    sessionStorage.clear()
  }

  it('is the name of the solo game in the three languages', () => {
    for (const lang of LANGS) {
      setLang(lang)
      expect(stageLabel('playoff'), lang).toBe(STAGE.sudamericana[lang])
      expect(multiplayerRailLabel('play-off — ida', 'sudamericana'), lang).toBe(`${STAGE.sudamericana[lang]} (1/2)`)
      expect(multiplayerRailLabel('play-off — volta', 'sudamericana'), lang).toBe(`${STAGE.sudamericana[lang]} (2/2)`)
      // A Champions League room, a Weekend room and a caller that names no competition keep Play-off.
      for (const other of ['champions', 'weekend', undefined] as const) {
        expect(multiplayerRailLabel('play-off — ida', other), `${lang}/${other}`).toBe(`${STAGE.champions[lang]} (1/2)`)
      }
      // The other stages of a Sudamericana room read as in every room.
      expect(multiplayerRailLabel('Oitavas — volta', 'sudamericana'), lang).toBe(multiplayerRailLabel('Oitavas — volta'))
      expect(multiplayerRailLabel('Grupos · 3ª rodada', 'sudamericana'), lang).toBe(multiplayerRailLabel('Grupos · 3ª rodada'))
    }
  })

  for (const competition of ['sudamericana', 'champions'] as const) {
    it(`${competition}: tab, round title, scoreboard and bracket name the stage during the first leg`, async () => {
      for (const lang of LANGS) {
        const view = await openRoom(playoffSnapshot(competition, 1), lang)
        const { container } = view
        const stage = STAGE[competition][lang]
        const withLeg = `${stage} — ${LEG[1][lang]}`
        expect(container.querySelector('.room-round-rail li.is-current span')?.textContent, lang).toBe(`${stage} (1/2)`)
        expect(container.querySelector('.room-now-panel h2')?.textContent, lang).toBe(withLeg)
        // The scoreboard of the broadcast carries the stage and the leg.
        const broadcast = await waitFor(() => {
          const el = container.querySelector('.multiplayer-broadcast') as HTMLElement | null
          expect(el).toBeTruthy()
          return el!
        })
        expect(within(broadcast).getAllByText(withLeg, { exact: false }).length, lang).toBeGreaterThan(0)
        const titles = Array.from(container.querySelectorAll('.bracket-col-title'), (title) => title.textContent)
        expect(titles, lang).toContain(stage)
        // No other name for the stage anywhere in the room.
        const other = STAGE[competition === 'sudamericana' ? 'champions' : 'sudamericana'][lang]
        const text = container.querySelector('.multiplayer-room-grid')?.textContent ?? ''
        if (competition === 'sudamericana') expect(text.replaceAll(stage, ''), lang).not.toMatch(/play-off/i)
        else expect(text, lang).not.toContain(other)
        closeRoom(view)
      }
    })

    it(`${competition}: the notice, the broadcast and the headline say where the seat went out`, async () => {
      for (const lang of LANGS) {
        const view = await openRoom(playoffSnapshot(competition, 2), lang)
        const { container } = view
        const stage = STAGE[competition][lang]
        const out = OUT[competition][lang]
        expect(container.querySelector('.room-round-rail li.is-current span')?.textContent, lang).toBe(`${stage} (2/2)`)
        expect(container.querySelector('.room-now-panel h2')?.textContent, lang).toBe(`${stage} — ${LEG[2][lang]}`)
        await waitFor(() => expect(container.querySelector('.multiplayer-elimination-note')?.textContent, lang).toContain(`${out}. ${WATCH[lang]}`))
        // The last line of the broadcast names the stage and the leg of the exit.
        const broadcast = container.querySelector('.multiplayer-broadcast') as HTMLElement
        expect(broadcast.querySelector('.event.theirs')?.textContent, lang).toBe(`✕ ${out} — ${LEG[2][lang]}.`)
        await waitFor(() => expect(container.querySelector('.multiplayer-headline-panel h2')?.textContent, lang).toBe(out))
        expect(container.querySelector('.multiplayer-headline-panel > p')?.textContent, lang).toBe(`${out}. ${UNDECIDED[lang]}`)
        closeRoom(view)
      }
    })
  }
})

// multiplayer_room_left (PostHog only): the ways out of a room between its start and its end.
// tests/multiplayer-room-left.test.ts covers the phase, the properties and what each seat may send.
describe('multiplayer_room_left (PostHog)', () => {
  const session = { roomCode: 'ABC123', playerId: 'p1', playerToken: 'token-1' }
  const roomLeft = () => posthogQueueForTests().flatMap((call) =>
    call.kind === 'capture' && call.event === 'multiplayer_room_left' ? [call] : [])

  beforeEach(() => {
    vi.stubEnv('VITE_POSTHOG_KEY', 'phc_multiplayerScreenTest')
    resetPosthogForTests()
    resetMultiplayerRoomLeftForTests()
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    resetPosthogForTests()
    resetMultiplayerRoomLeftForTests()
  })

  function serve(snapshot: MultiplayerSnapshot, answers: Record<string, unknown> = {}) {
    multiplayerMocks.sessions.set('ABC123', session)
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action in answers) return answers[action] as never
      if (action === 'join_room') return { ok: true, snapshot, session }
      if (action === 'leave_room') return { ok: true }
      if (action === 'list_chat') return { ok: true, messages: [] }
      if (action === 'heartbeat') return { ok: true }
      return { ok: true, rooms: [], activeRooms: [] }
    })
  }

  async function openRoom(snapshot: MultiplayerSnapshot, answers: Record<string, unknown> = {}) {
    serve(snapshot, answers)
    const view = renderMultiplayer(authValue({ paid: true }), { initialCode: 'ABC123' })
    expect(await screen.findByRole('heading', { name: /World Cup · Classic/ })).toBeTruthy()
    return view
  }

  function expectNoIds() {
    const payload = JSON.stringify(roomLeft())
    for (const value of ['ABC123', 'room-1', 'token-1', 'p1', 'Host', 'Rival', 'Lia']) expect(payload).not.toContain(value)
  }

  it('sends left_kept_seat once when the player just leaves the draft, and nothing after', async () => {
    const view = await openRoom(draftingSnapshotWithConfirmedRoster())
    fireEvent.click(screen.getByRole('button', { name: /Leave room/i }))
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Leave the room' })).getByRole('button', { name: 'Just leave (keep my seat)' }))
    await waitFor(() => expect(screen.queryByRole('heading', { name: /World Cup · Classic/ })).toBeNull())

    act(() => { window.dispatchEvent(new Event('pagehide')) })
    view.unmount()
    expect(roomLeft()).toHaveLength(1)
    expect(roomLeft()[0].properties).toMatchObject({
      exit: 'left_kept_seat',
      phase: 'draft',
      seat_kept: true,
      participant_role: 'host',
      room_kind: 'private',
    })
    expect(roomLeft()[0].beacon).toBeUndefined()
    expectNoIds()
  })

  it('sends abandoned when the player abandons the seat for good', async () => {
    await openRoom(draftingSnapshotWithConfirmedRoster())
    fireEvent.click(screen.getByRole('button', { name: /Leave room/i }))
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Leave the room' })).getByRole('button', { name: 'Abandon for good' }))
    await waitFor(() => expect(multiplayerMocks.sessions.has('ABC123')).toBe(false))

    expect(roomLeft().map((call) => call.properties)).toEqual([expect.objectContaining({ exit: 'abandoned', phase: 'draft', seat_kept: false })])
    expectNoIds()
  })

  it('sends page_closed with the beacon when the page goes away in a live room', async () => {
    await openRoom(liveSnapshot())
    act(() => { window.dispatchEvent(new Event('pagehide')) })

    expect(roomLeft()).toHaveLength(1)
    expect(roomLeft()[0]).toMatchObject({ beacon: true, properties: { exit: 'page_closed', phase: 'knockout', seat_kept: true } })
    expect(roomLeft()[0].properties.since_start_msec).toBeTypeOf('number')
    expectNoIds()
  })

  // onRender runs inside the commit that shows the room, before React runs the effects of that render.
  it('sends page_closed when the page goes away as soon as the room shows', async () => {
    serve(draftingSnapshotWithConfirmedRoster())
    let closed = false
    const closePageOnceRoomShows = () => {
      if (closed || !screen.queryByRole('heading', { name: /World Cup · Classic/ })) return
      closed = true
      window.dispatchEvent(new Event('pagehide'))
    }
    render(
      <Profiler id="room" onRender={closePageOnceRoomShows}>
        <AuthCtx.Provider value={authValue({ paid: true })}>
          <Multiplayer initialCode="ABC123" onBack={() => {}} onSignIn={() => {}} />
        </AuthCtx.Provider>
      </Profiler>,
    )
    await waitFor(() => expect(closed).toBe(true))

    expect(roomLeft()).toHaveLength(1)
    expect(roomLeft()[0]).toMatchObject({ beacon: true, properties: { exit: 'page_closed', phase: 'draft', seat_kept: true } })
    expectNoIds()
  })

  // App gives the screen the account as its key, so each account gets a screen of its own.
  it.each([['a sign-out', null], ['another account', 'user-2']])('sends navigated_away once on %s', async (_name, nextUserId) => {
    serve(liveSnapshot())
    const ui = (userId: string | null) => (
      <AuthCtx.Provider value={authValue({ paid: true, userId })}>
        <Multiplayer key={userId ?? 'anonymous'} initialCode="ABC123" onBack={() => {}} onSignIn={() => {}} />
      </AuthCtx.Provider>
    )
    const view = render(ui('user-1'))
    expect(await screen.findByRole('heading', { name: /World Cup · Classic/ })).toBeTruthy()
    multiplayerMocks.sessions.clear()
    view.rerender(ui(nextUserId))

    expect(roomLeft().map((call) => call.properties)).toEqual([
      expect.objectContaining({ exit: 'navigated_away', phase: 'knockout', seat_kept: true }),
    ])
    expectNoIds()
  })

  it('sends navigated_away when the screen closes with the seat still in the room', async () => {
    const view = await openRoom(liveSnapshot())
    expect(roomLeft()).toHaveLength(0)
    view.unmount()
    expect(roomLeft().map((call) => call.properties.exit)).toEqual(['navigated_away'])
  })

  it('sends room_gone when the server no longer has the room', async () => {
    await openRoom(liveSnapshot(), { heartbeat: { ok: false, error: 'room-not-found' } })
    await waitFor(() => expect(roomLeft()).toHaveLength(1))
    expect(roomLeft()[0].properties).toMatchObject({ exit: 'room_gone', seat_kept: false, phase: 'knockout' })
  })

  it('sends seat_lost when the server refuses the seat and the reclaim fails', async () => {
    let joins = 0
    const live = liveSnapshot()
    serve(live, {})
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'join_room') {
        joins += 1
        return joins === 1 ? { ok: true, snapshot: live, session } : { ok: false, error: 'room-full' }
      }
      if (action === 'heartbeat') return { ok: false, error: 'player-left' }
      if (action === 'list_chat') return { ok: true, messages: [] }
      return { ok: true, rooms: [], activeRooms: [] }
    })
    renderMultiplayer(authValue({ paid: true }), { initialCode: 'ABC123' })
    await waitFor(() => expect(roomLeft()).toHaveLength(1))
    expect(roomLeft()[0].properties).toMatchObject({ exit: 'seat_lost', seat_kept: false })
  })

  it('sends draft_abandoned when the draft grace ran out for the seat', async () => {
    let joins = 0
    const drafting = draftingSnapshotWithConfirmedRoster()
    serve(drafting)
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'join_room') {
        joins += 1
        return joins === 1 ? { ok: true, snapshot: drafting, session } : { ok: false, error: 'draft-abandoned' }
      }
      if (action === 'heartbeat') return { ok: false, error: 'draft-abandoned' }
      if (action === 'list_chat') return { ok: true, messages: [] }
      return { ok: true, rooms: [], activeRooms: [] }
    })
    renderMultiplayer(authValue({ paid: true }), { initialCode: 'ABC123' })
    await waitFor(() => expect(roomLeft()).toHaveLength(1))
    expect(roomLeft()[0].properties).toMatchObject({ exit: 'draft_abandoned', phase: 'draft', seat_kept: false })
  })

  it('sends nothing for a room that has not started or has ended', async () => {
    const base = liveSnapshot()
    const lobby: MultiplayerSnapshot = { ...base, room: { ...base.room, status: 'lobby', current_round: 0, live_state: null, started_at: null } }
    const lobbyView = await openRoom(lobby)
    act(() => { window.dispatchEvent(new Event('pagehide')) })
    lobbyView.unmount()

    const finished: MultiplayerSnapshot = {
      ...base,
      room: { ...base.room, status: 'finished', live_state: { ...base.room.live_state!, phase: 'finished', tournamentComplete: true } },
    }
    const finishedView = await openRoom(finished)
    act(() => { window.dispatchEvent(new Event('pagehide')) })
    finishedView.unmount()
    expect(roomLeft()).toHaveLength(0)
  })

  async function openRoomWithWatch(snapshot: MultiplayerSnapshot) {
    let pushSnapshot: ((snapshot: MultiplayerSnapshot) => void) | null = null
    multiplayerMocks.watch.mockImplementation(async (_roomId: string, _code: string, onChange: (snapshot: MultiplayerSnapshot) => void) => {
      pushSnapshot = onChange
      return () => {}
    })
    const view = await openRoom(snapshot)
    await waitFor(() => expect(pushSnapshot).toBeTypeOf('function'))
    return { view, push: (next: MultiplayerSnapshot) => act(() => { pushSnapshot?.(next) }) }
  }

  // In a live room the button waits for the request of the round that is out (`busy`).
  // The click goes in the same check that sees it enabled: the next round disables it again.
  async function clickAbandon() {
    fireEvent.click(screen.getByRole('button', { name: /Leave room/i }))
    const button = within(screen.getByRole('dialog', { name: 'Leave the room' })).getByRole('button', { name: 'Abandon for good' })
    await waitFor(() => {
      expect((button as HTMLButtonElement).disabled).toBe(false)
      fireEvent.click(button)
    })
  }

  // "Abandonar de vez" with the answer of the server held back until `answer` runs.
  async function abandonWithoutAnswer() {
    const answerRef: { current: ((value: unknown) => void) | null } = { current: null }
    const served = multiplayerMocks.request.getMockImplementation()!
    multiplayerMocks.request.mockImplementation((async (...args: Parameters<typeof served>) => {
      if (args[0] === 'leave_room') return await new Promise((resolve) => { answerRef.current = resolve })
      return await served(...args)
    }) as typeof served)
    await clickAbandon()
    await waitFor(() => expect(answerRef.current).toBeTypeOf('function'))
    return async (value: unknown) => { await act(async () => { answerRef.current!(value) }) }
  }

  it('sends the abandon in the knockout of a seat that reloaded the page in the draft', async () => {
    const first = await openRoom(draftingSnapshotWithConfirmedRoster())
    act(() => { window.dispatchEvent(new Event('pagehide')) })
    first.unmount()

    const second = await openRoom(liveSnapshot())
    await clickAbandon()
    await waitFor(() => expect(roomLeft()).toHaveLength(2))
    act(() => { window.dispatchEvent(new Event('pagehide')) })
    second.unmount()

    expect(roomLeft().map((call) => call.properties)).toEqual([
      expect.objectContaining({ exit: 'page_closed', phase: 'draft', seat_kept: true }),
      expect.objectContaining({ exit: 'abandoned', phase: 'knockout', seat_kept: false }),
    ])
    expectNoIds()
  })

  it('sends abandoned when a snapshot shows the seat left before the abandon is answered', async () => {
    const drafting = draftingSnapshotWithConfirmedRoster()
    const { view, push } = await openRoomWithWatch(drafting)
    const answer = await abandonWithoutAnswer()
    push({
      ...drafting,
      players: drafting.players.map((player) => player.id === 'p1' ? { ...player, draft_status: 'left' as const } : player),
    })
    await waitFor(() => expect(roomLeft()).toHaveLength(1))
    await answer({ ok: true })
    view.unmount()
    expect(roomLeft().map((call) => call.properties)).toEqual([expect.objectContaining({ exit: 'abandoned', phase: 'draft', seat_kept: false })])
  })

  it('sends abandoned when the server refuses the seat before the abandon is answered', async () => {
    const live = liveSnapshot()
    let refuseSeat: ((value: unknown) => void) | null = null
    let joins = 0
    multiplayerMocks.sessions.set('ABC123', session)
    multiplayerMocks.request.mockImplementation(async (action: string) => {
      if (action === 'join_room') {
        joins += 1
        return joins === 1 ? { ok: true, snapshot: live, session } : { ok: false, error: 'room-full' }
      }
      if (action === 'heartbeat') return await new Promise((resolve) => { refuseSeat = resolve })
      if (action === 'list_chat') return { ok: true, messages: [] }
      return { ok: true, rooms: [], activeRooms: [] }
    })
    renderMultiplayer(authValue({ paid: true }), { initialCode: 'ABC123' })
    expect(await screen.findByRole('heading', { name: /World Cup · Classic/ })).toBeTruthy()
    await waitFor(() => expect(refuseSeat).toBeTypeOf('function'))
    const answer = await abandonWithoutAnswer()
    await act(async () => { refuseSeat!({ ok: false, error: 'player-left' }) })
    await waitFor(() => expect(roomLeft()).toHaveLength(1))
    await answer({ ok: true })
    expect(roomLeft().map((call) => call.properties)).toEqual([expect.objectContaining({ exit: 'abandoned', phase: 'knockout', seat_kept: false })])
  })

  it('sends abandoned after navigated_away when the screen closes before the abandon is answered', async () => {
    const view = await openRoom(liveSnapshot())
    const answer = await abandonWithoutAnswer()
    view.unmount()
    expect(roomLeft().map((call) => call.properties.exit)).toEqual(['navigated_away'])
    await answer({ ok: true })
    await waitFor(() => expect(roomLeft().map((call) => call.properties.exit)).toEqual(['navigated_away', 'abandoned']))
  })

  it('counts the ways out that kept the seat once, and marks the completion of a seat that came back', async () => {
    const live = liveSnapshot()
    const first = await openRoom(live)
    act(() => { window.dispatchEvent(new Event('pagehide')) })
    first.unmount()

    // The player opens the room again (the reload after the pagehide) and plays it to the end.
    let pushSnapshot: ((snapshot: MultiplayerSnapshot) => void) | null = null
    multiplayerMocks.watch.mockImplementation(async (_roomId: string, _code: string, onChange: (snapshot: MultiplayerSnapshot) => void) => {
      pushSnapshot = onChange
      return () => {}
    })
    const second = await openRoom(live)
    await waitFor(() => expect(pushSnapshot).toBeTypeOf('function'))
    act(() => {
      pushSnapshot?.({
        ...live,
        room: { ...live.room, status: 'finished', live_state: { ...live.room.live_state!, phase: 'finished', tournamentComplete: true } },
      })
    })
    const completed = () => posthogQueueForTests().flatMap((call) =>
      call.kind === 'capture' && call.event === 'multiplayer_room_completed' ? [call.properties] : [])
    await waitFor(() => expect(completed()).toHaveLength(1))
    expect(completed()[0].returned_after_exit).toBe(true)
    second.unmount()
    expect(roomLeft().map((call) => call.properties.exit)).toEqual(['page_closed'])
  })
})
