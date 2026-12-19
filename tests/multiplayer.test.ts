import { multiplayerPendingCupEntry } from '../src/multiplayerPresentation'
import { FORMATIONS } from '../src/engine/formations'
import { describe, expect, it, vi } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { XIEntry } from '../src/engine/sim'
import { mulberry32 } from '../src/engine/rng'
import { BR_WINS_TIEBREAK_FROM_ENGINE_VERSION, ENGINE_VERSION } from '../src/engine/engineVersion'
import { decideTwoLegScores } from '../src/engine/season'
import { ratingsFromXI, type TeamInfo } from '../src/engine/team'
import { FIFA_2026_KNOCKOUT_WINNER_ORDER, FIFA_2026_ROUND_OF_32_SLOTS, FIFA_2026_THIRD_PLACE_ASSIGNMENTS, FIFA_2026_THIRD_TARGETS } from '../src/fifa2026'
import { getLang, L, setLang } from '../src/i18n'
import {
  defaultMultiplayerGameConfig,
  localizeMultiplayerSnapshot,
  deriveMultiplayerDraftSeed,
  engineSkewBlockMessage,
  isBrasileiraoMultiplayerCompetition,
  isDraftAbandonmentError,
  isExpiredMultiplayerSessionError,
  isRoundRobinMultiplayerCompetition,
  isValidMultiplayerRoomSize,
  isWorldCupMultiplayerCompetition,
  MIN_MULTIPLAYER_HUMANS,
  MULTIPLAYER_DEFAULT_FORMATION_ID,
  MULTIPLAYER_PRESENCE_ABSENCE_DEBOUNCE_MS,
  MULTIPLAYER_PRESENCE_OFFLINE_AFTER_MS,
  MULTIPLAYER_TIMING,
  multiplayerCampaignRecord,
  multiplayerBroadcastNow,
  multiplayerCompetitionLabel,
  multiplayerCompetitionRequiresMemberToCreate,
  multiplayerCpuName,
  multiplayerFixtureBroadcastComplete,
  multiplayerFixtureBroadcastDuration,
  multiplayerLiveBracketNote,
  multiplayerLiveDurationMs,
  multiplayerLiveStateBroadcastComplete,
  multiplayerLiveTickMs,
  multiplayerPlayerIdleForMs,
  multiplayerPresenceTransitionEvents,
  multiplayerVisibleBracketRounds,
  multiplayerCompetitionConfig,
  multiplayerErrorMessage,
  multiplayerPlayerFormationId,
  multiplayerRoomFormationId,
  multiplayerRoomSizes,
  multiplayerSnapshotTransitionEvents,
  revealedMultiplayerAssists,
  revealedMultiplayerLiveState,
  revealedMultiplayerScorers,
  shouldRenderMultiplayerBracket,
  shouldRenderMultiplayerTables,
  sortMultiplayerAssistRows,
  type MultiplayerAssistRow,
  type MultiplayerGroupState,
  type MultiplayerLiveFixture,
  type MultiplayerLiveState,
  type MultiplayerPlayer,
  type MultiplayerPresenceNoticeState,
  type MultiplayerRoom,
  type MultiplayerScorerRow,
  type MultiplayerSnapshot,
} from '../src/multiplayer'
import { buildCpuAutoDrafts } from '../src/multiplayerDraft'
import { buildMultiplayerLiveRound, nextMultiplayerOpponent, nextMultiplayerRoundAvailable, nextMultiplayerRoundLabel, sortMultiplayerTableRows } from '../src/multiplayerLive'
import { noteServerTime, resetServerClock, serverClockOffsetMs, serverNow } from '../src/serverClock'
import { multiplayerHeartbeatLastSeenAt } from '../supabase/functions/_shared/multiplayerPresence'
import { multiplayerResultStatsByPlayer } from '../supabase/functions/_shared/multiplayerResultStats'
import { multiplayerHostNeedsMember } from '../supabase/functions/_shared/multiplayerRoomCreate'
import { buildAuthoritativeMultiplayerLiveRound } from '../supabase/functions/_shared/engineBundle.mjs'
import {
  loadRoomSession,
  multiplayerRoomTokenHash,
  type RoomSessionDb,
  type RoomSessionRow,
} from '../supabase/functions/_shared/multiplayerRoomSession'
import {
  beatMultiplayerPresence,
  listPublicMultiplayerRooms,
  recordMultiplayerDraftProgress,
  sendMultiplayerChat,
  type MultiplayerWriteRpcAdapter,
} from '../supabase/functions/_shared/multiplayerWriteRpcs'

const makeXi = (overall: number): XIEntry[] => [
  { pos: 'GOL', name: 'Goleiro', overall },
  { pos: 'LD', name: 'Lateral D', overall },
  { pos: 'ZAG', name: 'Zagueiro 1', overall },
  { pos: 'ZAG', name: 'Zagueiro 2', overall },
  { pos: 'LE', name: 'Lateral E', overall },
  { pos: 'VOL', name: 'Volante', overall },
  { pos: 'MEI', name: 'Meia 1', overall },
  { pos: 'MEI', name: 'Meia 2', overall },
  { pos: 'PD', name: 'Ponta D', overall },
  { pos: 'CA', name: 'Centroavante', overall },
  { pos: 'PE', name: 'Ponta E', overall },
]

const xi = makeXi(82)

function testTeam(id: string, overall = 82): TeamInfo {
  return {
    id,
    name: id,
    shortName: id,
    colors: { primary: '#19713a', secondary: '#f0b313' },
    ratings: ratingsFromXI(makeXi(overall)),
    mods: { own: 1, opp: 1 },
    form: 0,
    isUser: false,
  }
}

function room(overrides: Partial<MultiplayerRoom> = {}): MultiplayerRoom {
  return {
    id: 'room-1',
    code: 'ABC123',
    visibility: 'private',
    competition: 'brasileirao',
    league: 'brasileirao',
    mode: 'roundRobin',
    capacity: 4,
    status: 'ready',
    seed: 12345,
    host_player_id: 'p1',
    current_round: 0,
    live_state: null,
    created_at: '2026-06-29T00:00:00.000Z',
    updated_at: '2026-06-29T00:00:00.000Z',
    started_at: null,
    ...overrides,
  }
}

function liveRoom(overrides: Partial<MultiplayerRoom> = {}): MultiplayerRoom {
  const base = room({
    status: 'live',
    current_round: 1,
    started_at: '2026-06-29T00:00:00.000Z',
    live_state: {
      roundNumber: 1,
      label: '1ª rodada',
      createdAt: '2026-06-29T00:00:00.000Z',
      status: 'complete',
      phase: 'league',
      speed: 'normal',
      fixtures: [{
        id: 'r1-m1',
        homePlayerId: 'p1',
        awayPlayerId: 'p2',
        homeName: 'Ana',
        awayName: 'Bia',
        homeGoals: 0,
        awayGoals: 0,
        events: [],
        winnerPlayerId: null,
      }],
      readyPlayerIds: [],
    },
  })
  return { ...base, ...overrides, live_state: overrides.live_state === undefined ? base.live_state : overrides.live_state }
}

function player(slot: number, overrides: Partial<MultiplayerPlayer> = {}): MultiplayerPlayer {
  return {
    id: `p${slot}`,
    room_id: 'room-1',
    user_key: null,
    slot_number: slot,
    display_name: `Jogador ${slot}`,
    draft_status: 'confirmed',
    picks_count: 11,
    average: 82,
    xi,
    confirmed_at: '2026-06-29T00:00:00.000Z',
    joined_at: '2026-06-29T00:00:00.000Z',
    last_seen_at: '2026-06-29T00:00:00.000Z',
    ...overrides,
  }
}

function rankedGroupRows(group: MultiplayerGroupState) {
  return [...group.table].sort((a, b) =>
    b.pts - a.pts || (b.gf - b.ga) - (a.gf - a.ga) || b.gf - a.gf || group.playerIds.indexOf(a.playerId) - group.playerIds.indexOf(b.playerId),
  )
}

function scorerKey(row: Pick<MultiplayerScorerRow, 'playerId' | 'scorer'>): string {
  return `${row.playerId}|${row.scorer}`
}

function scorerTotals(rows?: MultiplayerScorerRow[] | null): Map<string, number> {
  return new Map((rows ?? []).map((row) => [scorerKey(row), row.goals]))
}

function addFixtureGoals(into: Map<string, number>, fixtures: MultiplayerLiveFixture[], maxMinute = Infinity): Map<string, number> {
  for (const fixture of fixtures) {
    for (const event of fixture.events ?? []) {
      if (event.ownGoal || event.minute > maxMinute) continue
      const key = `${event.team === 'home' ? fixture.homePlayerId : fixture.awayPlayerId}|${event.scorer}`
      into.set(key, (into.get(key) ?? 0) + 1)
    }
  }
  return into
}

function assistKey(row: Pick<MultiplayerAssistRow, 'playerId' | 'scorer'>): string {
  return `${row.playerId}|${row.scorer}`
}

function assistTotals(rows?: MultiplayerAssistRow[] | null): Map<string, number> {
  return new Map((rows ?? []).map((row) => [assistKey(row), row.assists]))
}

function addFixtureAssists(into: Map<string, number>, fixtures: MultiplayerLiveFixture[], maxMinute = Infinity): Map<string, number> {
  for (const fixture of fixtures) {
    for (const event of fixture.events ?? []) {
      if (!event.assist || event.penalty || event.ownGoal || event.minute > maxMinute) continue
      const key = `${event.team === 'home' ? fixture.homePlayerId : fixture.awayPlayerId}|${event.assist}`
      into.set(key, (into.get(key) ?? 0) + 1)
    }
  }
  return into
}

describe('multiplayer rules', () => {
  it('gates wins-first Brazilian tables by the room-stable engine version only', () => {
    const playerIds = ['p1', 'p2']
    const tiedRows = [
      { playerId: 'p1', played: 6, pts: 10, w: 3, d: 1, l: 2, gf: 8, ga: 7 },
      { playerId: 'p2', played: 6, pts: 10, w: 2, d: 4, l: 0, gf: 12, ga: 4 },
    ]
    const order = (league: MultiplayerRoom['league'], engineVersion: number) =>
      sortMultiplayerTableRows(tiedRows, playerIds, league, engineVersion).map((row) => row.playerId)

    expect(order('brasileirao', ENGINE_VERSION)).toEqual(['p2', 'p1'])
    expect(order('brasileirao2026', ENGINE_VERSION)).toEqual(['p2', 'p1'])
    expect(order('brasileirao', BR_WINS_TIEBREAK_FROM_ENGINE_VERSION)).toEqual(['p1', 'p2'])
    expect(order('brasileirao2026', BR_WINS_TIEBREAK_FROM_ENGINE_VERSION)).toEqual(['p1', 'p2'])
    expect(order('english', ENGINE_VERSION)).toEqual(['p2', 'p1'])
    expect(order('english', BR_WINS_TIEBREAK_FROM_ENGINE_VERSION)).toEqual(['p2', 'p1'])
  })

  it('keeps allowed room sizes separate per competition', () => {
    expect(isValidMultiplayerRoomSize('worldcup', 48)).toBe(true)
    expect(isValidMultiplayerRoomSize('worldcup', 16)).toBe(false)
    expect(isValidMultiplayerRoomSize('worldcup2026', 48)).toBe(true)
    expect(isValidMultiplayerRoomSize('worldcup2026', 16)).toBe(false)
    expect(isValidMultiplayerRoomSize('brasileirao', 20)).toBe(true)
    expect(isValidMultiplayerRoomSize('brasileirao', 10)).toBe(false)
    expect(multiplayerRoomSizes('brasileirao_knockout')).toEqual([26])
    expect(isValidMultiplayerRoomSize('brasileirao_knockout', 26)).toBe(true)
    expect(isValidMultiplayerRoomSize('brasileirao_knockout', 20)).toBe(false)
    expect(multiplayerRoomSizes('copadobrasil')).toEqual([64])
    expect(isValidMultiplayerRoomSize('copadobrasil', 64)).toBe(true)
    expect(isValidMultiplayerRoomSize('copadobrasil', 32)).toBe(false)
    expect(isValidMultiplayerRoomSize('brasileirao2026', 20)).toBe(true)
    expect(isValidMultiplayerRoomSize('brasileirao2026', 10)).toBe(false)
    expect(multiplayerRoomSizes('english')).toEqual([20])
    expect(isValidMultiplayerRoomSize('english', 20)).toBe(true)
    expect(isValidMultiplayerRoomSize('english', 10)).toBe(false)
    expect(isValidMultiplayerRoomSize('champions', 36)).toBe(true)
    expect(isValidMultiplayerRoomSize('champions', 20)).toBe(false)
    expect(multiplayerRoomSizes('libertadores')).toEqual([32])
    expect(isValidMultiplayerRoomSize('libertadores', 32)).toBe(true)
    expect(isValidMultiplayerRoomSize('libertadores', 36)).toBe(false)
    expect(multiplayerRoomSizes('euro')).toEqual([24])
    expect(isValidMultiplayerRoomSize('euro', 24)).toBe(true)
    expect(isValidMultiplayerRoomSize('euro', 32)).toBe(false)
    expect(multiplayerRoomSizes('copaamerica')).toEqual([16])
    expect(isValidMultiplayerRoomSize('copaamerica', 16)).toBe(true)
    expect(isValidMultiplayerRoomSize('copaamerica', 24)).toBe(false)
    expect(multiplayerRoomSizes('clubworldcup')).toEqual([32])
    expect(isValidMultiplayerRoomSize('clubworldcup', 32)).toBe(true)
    expect(isValidMultiplayerRoomSize('clubworldcup', 16)).toBe(false)
  })

  it('maps competitions to the supported local game configs', () => {
    expect(multiplayerCompetitionConfig('worldcup')).toEqual({ league: 'selecoes', mode: 'worldcup' })
    expect(multiplayerCompetitionConfig('worldcup2026')).toEqual({ league: 'wc2026', mode: 'worldcup' })
    expect(multiplayerCompetitionConfig('brasileirao')).toEqual({ league: 'brasileirao', mode: 'roundRobin' })
    expect(multiplayerCompetitionConfig('brasileirao_knockout')).toEqual({ league: 'brasileirao', mode: 'knockout2002' })
    expect(multiplayerCompetitionConfig('copadobrasil')).toEqual({ league: 'brasileirao', mode: 'copadobrasil' })
    expect(multiplayerCompetitionConfig('brasileirao2026')).toEqual({ league: 'brasileirao2026', mode: 'roundRobin' })
    expect(multiplayerCompetitionConfig('english')).toEqual({ league: 'english', mode: 'roundRobin' })
    expect(multiplayerCompetitionConfig('champions')).toEqual({ league: 'champions', mode: 'champions' })
    expect(multiplayerCompetitionConfig('libertadores')).toEqual({ league: 'libertadores', mode: 'libertadores' })
    expect(multiplayerCompetitionConfig('euro')).toEqual({ league: 'euro', mode: 'euro' })
    expect(multiplayerCompetitionConfig('copaamerica')).toEqual({ league: 'copaamerica', mode: 'copaamerica' })
    expect(multiplayerCompetitionConfig('clubworldcup')).toEqual({ league: 'clubworldcup', mode: 'clubworldcup' })
    expect(multiplayerCompetitionRequiresMemberToCreate('worldcup')).toBe(false)
    expect(multiplayerCompetitionRequiresMemberToCreate('worldcup2026')).toBe(false)
    expect(multiplayerCompetitionRequiresMemberToCreate('brasileirao')).toBe(false)
    expect(multiplayerCompetitionRequiresMemberToCreate('brasileirao_knockout')).toBe(false)
    expect(multiplayerCompetitionRequiresMemberToCreate('copadobrasil')).toBe(false)
    expect(multiplayerCompetitionRequiresMemberToCreate('brasileirao2026')).toBe(true)
    expect(multiplayerCompetitionRequiresMemberToCreate('english')).toBe(false)
    expect(multiplayerCompetitionRequiresMemberToCreate('champions')).toBe(true)
    expect(multiplayerCompetitionRequiresMemberToCreate('libertadores')).toBe(true)
    expect(multiplayerCompetitionRequiresMemberToCreate('euro')).toBe(true)
    expect(multiplayerCompetitionRequiresMemberToCreate('copaamerica')).toBe(true)
    expect(multiplayerCompetitionRequiresMemberToCreate('clubworldcup')).toBe(true)
  })

  it('labels the new competitions in every language and selects their CPU name pattern', () => {
    const previousLang = getLang()
    try {
      const labels = {
        pt: ['Copa América', 'Copa do Mundo de Clubes'],
        en: ['Copa América', 'Club World Cup'],
        es: ['Copa América', 'Copa Mundial de Clubes'],
      } as const
      for (const lang of ['pt', 'en', 'es'] as const) {
        setLang(lang)
        expect(multiplayerCompetitionLabel('copaamerica')).toBe(labels[lang][0])
        expect(multiplayerCompetitionLabel('clubworldcup')).toBe(labels[lang][1])
      }
      expect(multiplayerCpuName('copaamerica', 7)).toBe('Seleção CPU 07')
      expect(multiplayerCpuName('clubworldcup', 7)).toBe('CPU 07')
    } finally {
      setLang(previousLang)
    }
  })

  it('labels Libertadores and keeps its CPU seats club-based', () => {
    const source = readFileSync(join(process.cwd(), 'src/multiplayer.ts'), 'utf8')
    expect(multiplayerCompetitionLabel('libertadores')).toBe('Copa Libertadores')
    expect(source).toContain("if (competition === 'libertadores') return L('Copa Libertadores', 'Copa Libertadores', 'Copa Libertadores')")
    expect(isWorldCupMultiplayerCompetition('libertadores')).toBe(false)
    expect(multiplayerCpuName('libertadores', 7)).toBe('CPU 07')
  })

  it('labels the English league in every language and keeps its CPU seats club-based', () => {
    const previousLang = getLang()
    try {
      for (const lang of ['pt', 'en', 'es'] as const) {
        setLang(lang)
        expect(multiplayerCompetitionLabel('english')).toBe(L('Premier League', 'Premier League', 'Premier League'))
      }
      expect(isRoundRobinMultiplayerCompetition('english')).toBe(true)
      expect(isWorldCupMultiplayerCompetition('english')).toBe(false)
      expect(multiplayerCpuName('english', 7)).toBe('CPU 07')
    } finally {
      setLang(previousLang)
    }
  })

  it('keeps the Brazilian knockout formats distinct from round-robin rooms', () => {
    expect(multiplayerCompetitionLabel('brasileirao_knockout')).toBe('Brasileirão · Mata-Mata')
    expect(multiplayerCompetitionLabel('copadobrasil')).toBe('Copa do Brasil')
    expect(isBrasileiraoMultiplayerCompetition('brasileirao_knockout')).toBe(true)
    expect(isBrasileiraoMultiplayerCompetition('copadobrasil')).toBe(true)
    expect(isRoundRobinMultiplayerCompetition('brasileirao_knockout')).toBe(false)
    expect(isRoundRobinMultiplayerCompetition('copadobrasil')).toBe(false)
  })

  it('runs the era variants through the existing multiplayer formats', () => {
    const leaguePlayers = Array.from({ length: 20 }, (_, i) => player(i + 1))
    const leagueRound = buildMultiplayerLiveRound(room({
      competition: 'brasileirao2026',
      league: 'brasileirao2026',
      mode: 'roundRobin',
      capacity: 20,
    }), leaguePlayers)
    expect(leagueRound?.phase).toBe('league')
    expect(leagueRound?.table).toHaveLength(20)
    expect(nextMultiplayerRoundLabel(room({
      competition: 'brasileirao2026',
      league: 'brasileirao2026',
      mode: 'roundRobin',
      capacity: 20,
    }))).toBe('Rodada 1')

    const worldPlayers = Array.from({ length: 48 }, (_, i) => player(i + 1))
    const worldRound = buildMultiplayerLiveRound(room({
      competition: 'worldcup2026',
      league: 'wc2026',
      mode: 'worldcup',
      capacity: 48,
    }), worldPlayers)
    expect(worldRound?.phase).toBe('groups')
    expect(worldRound?.groups).toHaveLength(12)
    expect(worldRound?.fixtures).toHaveLength(24)
  })

  it('infers shootout broadcast time when fixture broadcastDuration is stale', () => {
    const fixture: MultiplayerLiveFixture = {
      id: 'r9-m1',
      tieId: 'champions-play-off-1',
      tieLeg: 2,
      homePlayerId: 'p1',
      awayPlayerId: 'p2',
      homeName: 'Ana',
      awayName: 'Bia',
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
        { team: 'home', taker: 'Ana 1', scored: true },
        { team: 'away', taker: 'Bia 1', scored: true },
        { team: 'home', taker: 'Ana 2', scored: true },
      ],
    }

    expect(multiplayerFixtureBroadcastDuration(fixture)).toBe(132)
    expect(multiplayerFixtureBroadcastComplete(fixture, 121)).toBe(false)
    expect(multiplayerFixtureBroadcastComplete(fixture, 132)).toBe(true)
  })

  it('detects multiplayer elimination and disconnect transitions from snapshots', () => {
    const previous: MultiplayerSnapshot = {
      room: room({
        status: 'live',
        updated_at: '2026-06-29T00:01:00.000Z',
        live_state: {
          roundNumber: 4,
          label: 'Oitavas',
          createdAt: '2026-06-29T00:00:00.000Z',
          status: 'complete',
          phase: 'knockout',
          speed: 'normal',
          fixtures: [{
            id: 'r4-m1',
            homePlayerId: 'p1',
            awayPlayerId: 'p2',
            homeName: 'Ana',
            awayName: 'Bia',
            homeGoals: 0,
            awayGoals: 0,
            events: [],
            winnerPlayerId: null,
          }],
          readyPlayerIds: [],
          eliminatedPlayerIds: ['p4'],
        },
      }),
      players: [
        player(1, { display_name: 'Ana' }),
        player(2, { display_name: 'Bia' }),
        player(3, { display_name: 'Caio' }),
        player(4, { display_name: 'Duda', draft_status: 'left' }),
        player(5, { display_name: 'CPU 05', is_cpu: true }),
      ],
    }
    const next: MultiplayerSnapshot = {
      room: {
        ...previous.room,
        updated_at: '2026-06-29T00:02:00.000Z',
        live_state: {
          ...previous.room.live_state!,
          eliminatedPlayerIds: ['p4', 'p2', 'p5'],
        },
      },
      players: [
        player(1, { display_name: 'Ana' }),
        player(2, { display_name: 'Bia', is_member: true }),
        player(3, { display_name: 'Caio', draft_status: 'left' }),
        player(4, { display_name: 'Duda', draft_status: 'left' }),
        player(5, { display_name: 'CPU 05', is_cpu: true }),
      ],
    }

    expect(multiplayerSnapshotTransitionEvents(null, next)).toEqual([])
    expect(multiplayerSnapshotTransitionEvents(previous, next)).toMatchObject([
      { kind: 'eliminated', playerId: 'p2', playerName: 'Bia', isMember: true },
      { kind: 'left', playerId: 'p3', playerName: 'Caio' },
    ])
  })

  it('treats the snapshot version as an opaque server token instead of recomputing it locally', () => {
    // The server hashes fields the client cannot see (engine_version, presence cutoffs,
    // presence_idle), so a local recomputation could never match and the `unchanged` fast path
    // would be dead. The client only stores and echoes the token the server returned.
    const client = readFileSync(join(process.cwd(), 'src/multiplayerClient.ts'), 'utf8')
    const shared = readFileSync(join(process.cwd(), 'src/multiplayer.ts'), 'utf8')
    expect(shared).not.toContain('multiplayerSnapshotVersion')
    expect(client).not.toContain('multiplayerSnapshotVersion')
    expect(client).toContain('snapshotVersionTokens = new WeakMap<MultiplayerSnapshot, string>()')
    expect(client).toContain('snapshotVersionTokens.get(cachedSnapshot)')
    expect(client).toContain('snapshotVersionTokens.set(res.snapshot, res.snapshotVersion)')
  })

  it('maps the server error codes to localized messages and classifies dead sessions', () => {
    const lang = getLang()
    setLang('en')
    try {
      expect(multiplayerErrorMessage(new Error('draft-initializing'))).toContain('still preparing the draft')
      expect(multiplayerErrorMessage(new Error('invalid-confirm-xi:reroll-budget'))).toContain('could not validate your team')
      expect(multiplayerErrorMessage(new Error('invalid-confirm-xi:xi:3'))).toContain('could not validate your team')
      expect(multiplayerErrorMessage(new Error('draft-verifier-unavailable'))).toContain('could not load the room player pool')
      expect(multiplayerErrorMessage(new Error('leave-race-lost'))).toContain('Could not leave right now')
      expect(multiplayerErrorMessage(new Error('rate-limit'))).toContain('Too many requests')
      expect(multiplayerErrorMessage(new Error('room-engine-version-mismatch'))).toContain('The game was updated')
      expect(multiplayerErrorMessage(new Error('player-not-found'))).toContain('saved seat expired')
      // Unknown codes still surface raw so bug reports stay actionable.
      expect(multiplayerErrorMessage(new Error('weird-new-code'))).toBe('weird-new-code')
    } finally {
      setLang(lang)
    }

    // A version-mismatch room was closed server-side: the stored seat must be dropped like any
    // other dead session so the player is not stuck rejoining a recycled room forever.
    expect(isExpiredMultiplayerSessionError('room-engine-version-mismatch')).toBe(true)
    expect(isExpiredMultiplayerSessionError('player-not-found')).toBe(true)
    expect(isExpiredMultiplayerSessionError('player-left')).toBe(true)
    expect(isExpiredMultiplayerSessionError('room-not-found')).toBe(true)
    expect(isExpiredMultiplayerSessionError('rate-limit')).toBe(false)
    expect(isExpiredMultiplayerSessionError('client-build-stale')).toBe(false)
    expect(isExpiredMultiplayerSessionError(null)).toBe(false)
  })

  it('tells an engine-skewed client what to do, asymmetrically and per platform', () => {
    const lang = getLang()
    try {
      setLang('en')
      // Stale native client: the store still serves the pre-OTA build during a rollout, so sending
      // the player there finds nothing and earns a one-star review. Never mention the store.
      const nativeBehind = engineSkewBlockMessage('client-behind', true)
      expect(nativeBehind).toContain('Downloading the game update')
      expect(nativeBehind.toLowerCase()).not.toContain('store')
      expect(nativeBehind.toLowerCase()).not.toContain('app store')

      // Stale web client: reloading genuinely fetches the new deploy.
      expect(engineSkewBlockMessage('client-behind', false)).toContain('Reload the page')

      // Client AHEAD of the server: no update exists to fetch, so blocking permanently would
      // deadlock. The copy must promise it is temporary, on both platforms.
      for (const nativeApp of [true, false]) {
        const ahead = engineSkewBlockMessage('client-ahead', nativeApp)
        expect(ahead).toContain('publishing an update')
        expect(ahead).toContain('few minutes')
        expect(ahead.toLowerCase()).not.toContain('reload')
      }

      // Same version, drifted content: direction is unknowable, so the copy must not assert one.
      expect(engineSkewBlockMessage('content-drift', true)).toContain('Downloading the game update')
      expect(engineSkewBlockMessage('content-drift', false)).toContain('Reload the page')
      expect(engineSkewBlockMessage('client-build-stale', true)).toContain('Downloading the game update')
      expect(engineSkewBlockMessage('client-build-stale', false)).toContain('Reload the page')

      setLang('pt')
      expect(engineSkewBlockMessage('client-behind', true)).toContain('Baixando a atualização')
      expect(engineSkewBlockMessage('client-ahead', false)).toContain('publicando uma atualização')
      setLang('es')
      expect(engineSkewBlockMessage('client-behind', false)).toContain('Recarga la página')
    } finally {
      setLang(lang)
    }

    // Deliberately NOT an expired session: that set makes the heartbeat drop the saved seat and
    // silently re-join, which is the opposite of a deliberate pre-draft block.
    expect(isExpiredMultiplayerSessionError('engine-skew')).toBe(false)
  })

  it('keeps the App multiplayer component identity stable across room-code URL updates', () => {
    const app = readFileSync(join(process.cwd(), 'src/App.tsx'), 'utf8')
    expect(app).toContain("<Multiplayer key={auth.userId ?? 'anonymous'} initialCode={multiplayerCode}")
    expect(app).not.toContain("<Multiplayer key={multiplayerCode ?? 'new'}")
  })

  it('keeps explicit leave disconnect notices out of lobby, draft, and ready rooms', () => {
    const previousPlayers = [
      player(1, { display_name: 'Ana' }),
      player(2, { display_name: 'Bia' }),
    ]
    const nextPlayers = [
      previousPlayers[0],
      { ...previousPlayers[1], draft_status: 'left' as const },
    ]

    for (const status of ['lobby', 'drafting', 'ready'] as const) {
      const previous: MultiplayerSnapshot = { room: room({ status }), players: previousPlayers }
      const next: MultiplayerSnapshot = { room: room({ status, updated_at: '2026-06-29T00:02:00.000Z' }), players: nextPlayers }
      expect(multiplayerSnapshotTransitionEvents(previous, next)).toEqual([])
    }

    expect(multiplayerSnapshotTransitionEvents(
      { room: liveRoom(), players: previousPlayers },
      { room: liveRoom({ updated_at: '2026-06-29T00:02:00.000Z' }), players: nextPlayers },
    )).toMatchObject([
      { kind: 'left', playerId: 'p2', playerName: 'Bia' },
    ])
  })

  it('emits presence disconnect and return notices only after a continuous absence debounce', () => {
    const baseMs = Date.parse('2026-06-29T00:10:00.000Z')
    const absentStartMs = baseMs + 5_000
    const offlineSeenAt = new Date(absentStartMs - MULTIPLAYER_PRESENCE_OFFLINE_AFTER_MS - 1).toISOString()
    let state: MultiplayerPresenceNoticeState = {}
    const snapshotWithSeen = (lastSeenAt: string): MultiplayerSnapshot => ({
      room: liveRoom({ updated_at: new Date(baseMs).toISOString() }),
      players: [
        player(1, { display_name: 'Ana', last_seen_at: new Date(baseMs).toISOString() }),
        player(2, { display_name: 'Bia', is_member: true, last_seen_at: lastSeenAt }),
      ],
    })

    let result = multiplayerPresenceTransitionEvents(state, snapshotWithSeen(new Date(baseMs).toISOString()), baseMs)
    state = result.state
    expect(result.events).toEqual([])

    result = multiplayerPresenceTransitionEvents(state, snapshotWithSeen(offlineSeenAt), absentStartMs)
    state = result.state
    expect(result.events).toEqual([])

    result = multiplayerPresenceTransitionEvents(state, snapshotWithSeen(offlineSeenAt), absentStartMs + MULTIPLAYER_PRESENCE_ABSENCE_DEBOUNCE_MS - 1)
    state = result.state
    expect(result.events).toEqual([])

    result = multiplayerPresenceTransitionEvents(state, snapshotWithSeen(offlineSeenAt), absentStartMs + MULTIPLAYER_PRESENCE_ABSENCE_DEBOUNCE_MS)
    state = result.state
    expect(result.events).toMatchObject([
      { kind: 'left', playerId: 'p2', playerName: 'Bia', isMember: true },
    ])

    result = multiplayerPresenceTransitionEvents(state, snapshotWithSeen(offlineSeenAt), absentStartMs + MULTIPLAYER_PRESENCE_ABSENCE_DEBOUNCE_MS + 1_000)
    state = result.state
    expect(result.events).toEqual([])

    const returnedMs = absentStartMs + MULTIPLAYER_PRESENCE_ABSENCE_DEBOUNCE_MS + 5_000
    result = multiplayerPresenceTransitionEvents(state, snapshotWithSeen(new Date(returnedMs).toISOString()), returnedMs)
    expect(result.events).toMatchObject([
      { kind: 'returned', playerId: 'p2', playerName: 'Bia', isMember: true },
    ])
  })

  it('treats an idle heartbeat as present without emitting disconnect or reconnect notices', () => {
    const baseMs = Date.parse('2026-06-29T00:15:00.000Z')
    const staleSeenAt = new Date(baseMs - MULTIPLAYER_PRESENCE_OFFLINE_AFTER_MS - 1).toISOString()
    const snapshotWithPlayer = (overrides: Partial<MultiplayerPlayer>): MultiplayerSnapshot => ({
      room: liveRoom(),
      players: [
        player(1, { display_name: 'Ana', last_seen_at: new Date(baseMs).toISOString() }),
        player(2, { display_name: 'Bia', ...overrides }),
      ],
    })

    let result = multiplayerPresenceTransitionEvents(
      {},
      snapshotWithPlayer({ last_seen_at: new Date(baseMs).toISOString() }),
      baseMs,
    )
    expect(result.events).toEqual([])

    result = multiplayerPresenceTransitionEvents(
      result.state,
      snapshotWithPlayer({ last_seen_at: staleSeenAt, presence_idle: true }),
      baseMs + MULTIPLAYER_PRESENCE_ABSENCE_DEBOUNCE_MS,
    )
    expect(result.events).toEqual([])
    expect(result.state.p2).toMatchObject({ online: true, absentNotified: false })

    result = multiplayerPresenceTransitionEvents(
      result.state,
      snapshotWithPlayer({ last_seen_at: new Date(baseMs + MULTIPLAYER_PRESENCE_ABSENCE_DEBOUNCE_MS + 1).toISOString(), presence_idle: false }),
      baseMs + MULTIPLAYER_PRESENCE_ABSENCE_DEBOUNCE_MS + 1,
    )
    expect(result.events).toEqual([])
  })

  it('does not emit presence notices for quick blips, explicit leaves, CPUs, or pre-tournament rooms', () => {
    const baseMs = Date.parse('2026-06-29T00:20:00.000Z')
    const absentStartMs = baseMs + 1_000
    const onlineSeenAt = new Date(baseMs).toISOString()
    const offlineSeenAt = new Date(absentStartMs - MULTIPLAYER_PRESENCE_OFFLINE_AFTER_MS - 1).toISOString()
    const liveSnapshot = (overrides: Partial<MultiplayerPlayer> = {}): MultiplayerSnapshot => ({
      room: liveRoom(),
      players: [
        player(1, { display_name: 'Ana', last_seen_at: onlineSeenAt }),
        player(2, { display_name: 'Bia', last_seen_at: onlineSeenAt, ...overrides }),
        player(3, { display_name: 'CPU 03', is_cpu: true, last_seen_at: offlineSeenAt }),
      ],
    })

    let result = multiplayerPresenceTransitionEvents({}, liveSnapshot(), baseMs)
    let state = result.state
    expect(result.events).toEqual([])

    result = multiplayerPresenceTransitionEvents(state, liveSnapshot({ last_seen_at: offlineSeenAt }), absentStartMs)
    state = result.state
    expect(result.events).toEqual([])

    result = multiplayerPresenceTransitionEvents(state, liveSnapshot({ last_seen_at: new Date(absentStartMs + 5_000).toISOString() }), absentStartMs + 5_000)
    state = result.state
    expect(result.events).toEqual([])
    expect(state.p2).toMatchObject({ online: true, absentNotified: false })
    expect(state.p3).toBeUndefined()

    result = multiplayerPresenceTransitionEvents(state, liveSnapshot({ draft_status: 'left', last_seen_at: offlineSeenAt }), absentStartMs + MULTIPLAYER_PRESENCE_ABSENCE_DEBOUNCE_MS + 1)
    expect(result.events).toEqual([])
    expect(result.state.p2).toBeUndefined()

    result = multiplayerPresenceTransitionEvents({}, { ...liveSnapshot({ last_seen_at: offlineSeenAt }), room: room({ status: 'drafting' }) }, absentStartMs + MULTIPLAYER_PRESENCE_ABSENCE_DEBOUNCE_MS + 1)
    expect(result.events).toEqual([])
    expect(result.state).toEqual({})

    result = multiplayerPresenceTransitionEvents({}, { ...liveSnapshot({ last_seen_at: offlineSeenAt }), room: room({ status: 'ready' }) }, absentStartMs + MULTIPLAYER_PRESENCE_ABSENCE_DEBOUNCE_MS + 1)
    expect(result.events).toEqual([])
    expect(result.state).toEqual({})
  })

  it('builds real auto-drafts for every multiplayer slot', async () => {
    const drafts = await buildCpuAutoDrafts(
      room({ status: 'lobby', capacity: 4 }),
      [player(1, { display_name: 'Humano', draft_status: 'joined', picks_count: 0, average: null, xi: null, confirmed_at: null })],
    )
    expect(drafts).toHaveLength(4)
    expect(drafts[0].displayName).toBe('Humano')
    expect(drafts[0].displayNames ?? null).toBeNull()
    expect(drafts.slice(1).some((draft) => /\d{4}$/.test(draft.displayName))).toBe(true)
    expect(drafts.slice(1).every((draft) => draft.displayNames?.en === draft.displayName)).toBe(true)
    expect(drafts.slice(1).every((draft) => !!draft.displayNames?.pt && !!draft.displayNames?.es)).toBe(true)
    expect(drafts.every((draft) => draft.xi.length === 11)).toBe(true)
    expect(drafts.flatMap((draft) => draft.xi).every((entry) => !/^CPU \d+-\d+$/.test(entry.name))).toBe(true)
  })

  it('builds a fresh CPU team for an archived draft abandoner instead of carrying their identity or partial XI', async () => {
    const partialXI = xi.slice(0, 4)
    const drafts = await buildCpuAutoDrafts(
      room({ status: 'drafting', capacity: 4 }),
      [
        player(1, {
          id: 'abandoned-player',
          slot_number: 5,
          display_name: 'Abandoning Human',
          draft_status: 'left',
          picks_count: 4,
          average: null,
          xi: partialXI,
          confirmed_at: null,
        }),
        player(2, { display_name: 'Confirmed Human' }),
      ],
    )

    expect(drafts[0].displayName).not.toBe('Abandoning Human')
    expect(drafts[0].displayNames?.en).toBe(drafts[0].displayName)
    expect(drafts[0].displayNames?.pt).toBeTruthy()
    expect(drafts[0].displayNames?.es).toBeTruthy()
    expect(drafts[0].xi).toHaveLength(11)
    expect(drafts[0].xi).not.toEqual(partialXI)
    expect(drafts[1].displayName).toBe('Confirmed Human')
  })

  it('draws different historical CPU squads from the pots for different room seeds', async () => {
    const players = [player(1, { display_name: 'Humano', draft_status: 'joined', picks_count: 0, average: null, xi: null, confirmed_at: null })]
    const a = await buildCpuAutoDrafts(
      room({ competition: 'worldcup', league: 'selecoes', mode: 'worldcup', status: 'lobby', capacity: 48, seed: 1001 }),
      players,
    )
    const b = await buildCpuAutoDrafts(
      room({ competition: 'worldcup', league: 'selecoes', mode: 'worldcup', status: 'lobby', capacity: 48, seed: 2002 }),
      players,
    )

    expect(a.slice(1).map((draft) => draft.displayName)).not.toEqual(b.slice(1).map((draft) => draft.displayName))
  })

  it('derives deterministic but distinct draft seeds by slot', () => {
    expect(deriveMultiplayerDraftSeed(99, 1)).toBe(deriveMultiplayerDraftSeed(99, 1))
    expect(deriveMultiplayerDraftSeed(99, 1)).not.toBe(deriveMultiplayerDraftSeed(99, 2))
  })

  it('localizes CPU display_names across players and live_state, leaving legacy snapshots untouched', () => {
    const cpuNames = { pt: 'Alemanha 1990', en: 'Germany 1990', es: 'Alemania 1990' }
    const base = liveRoom()
    const snapshot: MultiplayerSnapshot = {
      room: liveRoom({
        live_state: {
          ...base.live_state!,
          fixtures: [{ ...base.live_state!.fixtures[0], awayName: 'Germany 1990' }],
          championPlayerId: 'p2',
          championName: 'Germany 1990',
          scorers: [{ playerId: 'p2', playerName: 'Germany 1990', scorer: 'Matthäus', goals: 3 }],
          assists: [{ playerId: 'p2', playerName: 'Germany 1990', scorer: 'Hässler', assists: 3 }],
          previousScorers: [{ playerId: 'p2', playerName: 'Germany 1990', scorer: 'Klinsmann', goals: 2 }],
          previousAssists: [{ playerId: 'p2', playerName: 'Germany 1990', scorer: 'Brehme', assists: 2 }],
          bracket: [{
            label: 'Final',
            fixtures: [{ id: 'f1', homePlayerId: 'p1', awayPlayerId: 'p2', homeName: 'Ana', awayName: 'Germany 1990' }],
          }],
        },
      }),
      players: [
        player(1, { display_name: 'Ana' }),
        player(2, { is_cpu: true, display_name: 'Germany 1990', display_names: cpuNames }),
      ],
    }
    const previousLang = getLang()
    try {
      setLang('pt')
      const localized = localizeMultiplayerSnapshot(snapshot)!
      expect(localized.players[0].display_name).toBe('Ana')
      expect(localized.players[1].display_name).toBe('Alemanha 1990')
      expect(localized.room.live_state?.fixtures[0].awayName).toBe('Alemanha 1990')
      expect(localized.room.live_state?.fixtures[0].homeName).toBe('Ana')
      expect(localized.room.live_state?.championName).toBe('Alemanha 1990')
      expect(localized.room.live_state?.scorers?.[0].playerName).toBe('Alemanha 1990')
      expect(localized.room.live_state?.assists?.[0].playerName).toBe('Alemanha 1990')
      expect(localized.room.live_state?.previousScorers?.[0].playerName).toBe('Alemanha 1990')
      expect(localized.room.live_state?.previousAssists?.[0].playerName).toBe('Alemanha 1990')
      expect(localized.room.live_state?.bracket?.[0].fixtures[0].awayName).toBe('Alemanha 1990')
      // The input snapshot is never mutated — version hashing keeps the canonical strings.
      expect(snapshot.players[1].display_name).toBe('Germany 1990')
      expect(snapshot.room.live_state?.fixtures[0].awayName).toBe('Germany 1990')

      setLang('es')
      expect(localizeMultiplayerSnapshot(snapshot)!.players[1].display_name).toBe('Alemania 1990')

      // Legacy snapshot without display_names: same reference back, nothing rewritten.
      const legacy: MultiplayerSnapshot = {
        room: liveRoom(),
        players: [player(1), player(2, { is_cpu: true, display_name: 'Germany 1990' })],
      }
      expect(localizeMultiplayerSnapshot(legacy)).toBe(legacy)
      expect(localizeMultiplayerSnapshot(null)).toBeNull()
    } finally {
      setLang(previousLang)
    }
  })

  it('builds a shared Brasileirao live round for every player pair', () => {
    const players = Array.from({ length: 20 }, (_, i) => player(i + 1))
    const liveRound = buildMultiplayerLiveRound(room({ capacity: 20 }), players, 'fast')
    expect(liveRound?.roundNumber).toBe(1)
    expect(liveRound?.speed).toBe('fast')
    expect(liveRound?.phase).toBe('league')
    expect(liveRound?.fixtures).toHaveLength(10)
    expect(liveRound?.table).toHaveLength(20)
    expect(liveRound?.table?.reduce((sum, row) => sum + row.played, 0)).toBe(20)
    expect(liveRound?.scorers?.reduce((sum, row) => sum + row.goals, 0)).toBe(liveRound?.fixtures.reduce((sum, f) => sum + f.events.length, 0))
    expect(liveRound?.assists?.reduce((sum, row) => sum + row.assists, 0)).toBe(
      liveRound?.fixtures.reduce((sum, fixture) => sum + fixture.events.filter((event) => !!event.assist && !event.penalty && !event.ownGoal).length, 0),
    )
    expect(liveRound?.fixtures.every((f) =>
      f.events.length === f.homeGoals + f.awayGoals &&
      f.events.every((e) => e.minute >= 1 && e.minute <= 120 && (e.team === 'home' || e.team === 'away')),
    )).toBe(true)
    if ((liveRound?.fixtures.reduce((sum, f) => sum + f.events.length + (f.incidents?.length ?? 0), 0) ?? 0) > 0) {
      expect(liveRound?.holdMs).toBeGreaterThan(0)
    }
    expect(nextMultiplayerRoundAvailable(room(), players)).toBe(true)
    const nextOpponent = nextMultiplayerOpponent(room({ capacity: 20 }), players, 'p1')
    expect(nextOpponent).toBeTruthy()
    expect(nextOpponent?.id).not.toBe('p1')
  })

  it('routes the finished English league through the round-robin champion path', () => {
    const players = Array.from({ length: 20 }, (_, i) => player(i + 1))
    const finalRound = buildMultiplayerLiveRound(room({
      competition: 'english',
      league: 'english',
      mode: 'roundRobin',
      capacity: 20,
      current_round: 37,
    }), players)
    expect(finalRound?.roundNumber).toBe(38)
    expect(finalRound?.phase).toBe('league')
    expect(finalRound?.table).toHaveLength(20)
    expect(nextMultiplayerRoundAvailable(room({
      competition: 'english',
      league: 'english',
      mode: 'roundRobin',
      capacity: 20,
      current_round: 38,
      live_state: finalRound,
    }), players)).toBe(false)

    const fn = readFileSync(join(process.cwd(), 'supabase/functions/multiplayer-room/index.ts'), 'utf8')
    const resultRows = readFileSync(join(process.cwd(), 'supabase/functions/_shared/multiplayerResultRows.ts'), 'utf8')
    const competitionGate = resultRows.slice(resultRows.indexOf('export function isRoundRobinCompetition'), resultRows.indexOf('export function validCompetition'))
    // The round shell both room runtimes run (advanceLiveRound here, RoomDO's round builder).
    const liveRound = readFileSync(join(process.cwd(), 'supabase/functions/_shared/multiplayerLiveRound.ts'), 'utf8')
    const completion = liveRound.slice(liveRound.indexOf('export function maybeCompleteRoundRobinLiveState'), liveRound.indexOf('function cleanLiveFixture'))
    const kickoff = fn.slice(fn.indexOf('async function advanceLiveRound'), fn.indexOf('async function autoAdvanceExpiredRound'))
    expect(competitionGate).toContain("competition === 'english'")
    expect(completion).toContain('if (!isRoundRobinCompetition(validCompetition(room.competition))')
    expect(completion).toContain("phase: 'finished'")
    expect(completion).toContain('tournamentComplete: true')
    expect(completion).toContain('championPlayerId')
    expect(kickoff).toContain('const nextLiveState = simulateLiveRound(LIVE_ROUND_ENGINE, room, players, speed, expectedRound)')
    expect(liveRound).toContain('return maybeCompleteRoundRobinLiveState(room, players, {')
  })

  it('fills persisted campaign stats from a completed round-robin table', () => {
    const players = Array.from({ length: 20 }, (_, i) => player(i + 1, { average: 80 + (i % 4) }))
    const base = room({ capacity: 20 })
    let liveRound: NonNullable<ReturnType<typeof buildMultiplayerLiveRound>> | null = null
    for (let currentRound = 0; currentRound < 38; currentRound++) {
      liveRound = buildMultiplayerLiveRound({ ...base, current_round: currentRound, live_state: liveRound }, players)!
    }

    const tableRow = liveRound!.table!.find((row) => row.playerId === 'p1')!
    const stats = multiplayerResultStatsByPlayer(players, liveRound!, true).get('p1')

    expect(tableRow.played).toBe(38)
    expect(stats).toMatchObject({
      wins: tableRow.w,
      draws: tableRow.d,
      losses: tableRow.l,
      gf: tableRow.gf,
      ga: tableRow.ga,
      camp_pts: tableRow.pts,
      camp_max_pts: tableRow.played * 3,
    })
  })

  it('accumulates the competition top scorers across live rounds', () => {
    const players = Array.from({ length: 20 }, (_, i) => player(i + 1))
    const base = room({ capacity: 20 })
    const round1 = buildMultiplayerLiveRound(base, players)!
    const round2 = buildMultiplayerLiveRound({ ...base, current_round: 1, live_state: round1 }, players)!
    const round3 = buildMultiplayerLiveRound({ ...base, current_round: 2, live_state: round2 }, players)!

    // Round 2 keeps every round 1 goal and round 3 keeps both previous rounds.
    const throughRound2 = addFixtureGoals(addFixtureGoals(new Map(), round1.fixtures), round2.fixtures)
    const throughRound3 = addFixtureGoals(new Map(throughRound2), round3.fixtures)
    expect(scorerTotals(round2.scorers)).toEqual(throughRound2)
    expect(scorerTotals(round3.scorers)).toEqual(throughRound3)

    // A scorer who scores in more than one round keeps summing.
    const round1Goals = addFixtureGoals(new Map(), round1.fixtures)
    const round2Goals = addFixtureGoals(new Map(), round2.fixtures)
    const round3Goals = addFixtureGoals(new Map(), round3.fixtures)
    const repeated = [...round2Goals.keys()].find((key) => round1Goals.has(key)) ??
      [...round3Goals.keys()].find((key) => round1Goals.has(key) || round2Goals.has(key))
    expect(repeated).toBeTruthy()
    expect(scorerTotals(round3.scorers).get(repeated!)).toBe(
      (round1Goals.get(repeated!) ?? 0) + (round2Goals.get(repeated!) ?? 0) + (round3Goals.get(repeated!) ?? 0),
    )

    // A spectator joining mid round 3 rebuilds the accumulated table from the snapshot alone:
    // previous rounds plus only the goals already revealed by the broadcast clock.
    const midClock = 45
    const revealed = revealedMultiplayerScorers(round3, midClock)!
    const expectedMid = addFixtureGoals(new Map(throughRound2), round3.fixtures, midClock)
    expect(revealed.length).toBeGreaterThan(0)
    for (const row of revealed) {
      expect(row.goals).toBe(expectedMid.get(scorerKey(row)))
    }
    expect(revealed[0].goals).toBe(Math.max(...expectedMid.values()))
    expect(revealed.some((row) => row.goals > (addFixtureGoals(new Map(), round3.fixtures, midClock).get(scorerKey(row)) ?? 0))).toBe(true)

    // With no clock, or once the broadcast finished, the stored accumulated list is shown as-is.
    expect(revealedMultiplayerScorers(round3, undefined)).toBe(round3.scorers)
    expect(revealedMultiplayerScorers(round3, 10_000)).toBe(round3.scorers)
  })

  it('accumulates, sorts, and reveals competition assists across live rounds', () => {
    const players = Array.from({ length: 20 }, (_, i) => player(i + 1))
    const base = room({ capacity: 20 })
    const round1 = buildMultiplayerLiveRound(base, players)!
    const round2 = buildMultiplayerLiveRound({ ...base, current_round: 1, live_state: round1 }, players)!
    const round3 = buildMultiplayerLiveRound({ ...base, current_round: 2, live_state: round2 }, players)!

    const throughRound2 = addFixtureAssists(addFixtureAssists(new Map(), round1.fixtures), round2.fixtures)
    const throughRound3 = addFixtureAssists(new Map(throughRound2), round3.fixtures)
    expect(assistTotals(round2.assists)).toEqual(throughRound2)
    expect(assistTotals(round3.assists)).toEqual(throughRound3)

    const midClock = 45
    const revealed = revealedMultiplayerAssists(round3, midClock)!
    const expectedMid = addFixtureAssists(new Map(throughRound2), round3.fixtures, midClock)
    expect(revealed.length).toBeGreaterThan(0)
    for (const row of revealed) {
      expect(row.assists).toBe(expectedMid.get(assistKey(row)))
    }
    expect(revealed[0].assists).toBe(Math.max(...expectedMid.values()))
    expect(revealedMultiplayerAssists(round3, undefined)).toBe(round3.assists)
    expect(revealedMultiplayerAssists(round3, 10_000)).toBe(round3.assists)

    expect(sortMultiplayerAssistRows([
      { playerId: 'p3', playerName: 'Gamma', scorer: 'Bruno', assists: 2 },
      { playerId: 'p2', playerName: 'Beta', scorer: 'Ana', assists: 2 },
      { playerId: 'p4', playerName: 'Delta', scorer: 'Aaron', assists: 1 },
      { playerId: 'p1', playerName: 'Alpha', scorer: 'Ana', assists: 2 },
    ]).map((row) => `${row.playerId}|${row.scorer}|${row.assists}`)).toEqual([
      'p1|Ana|2',
      'p2|Ana|2',
      'p3|Bruno|2',
      'p4|Aaron|1',
    ])

    const specialGoalState = {
      ...round1,
      fixtures: [{
        ...round1.fixtures[0],
        homeGoals: 4,
        awayGoals: 0,
        events: [
          { minute: 10, team: 'home' as const, scorer: 'Finisher', assist: 'Creator' },
          { minute: 20, team: 'home' as const, scorer: 'Penalty taker', assist: 'Penalty helper', penalty: true },
          { minute: 30, team: 'home' as const, scorer: 'Defender', assist: 'Own-goal helper', ownGoal: true },
          { minute: 40, team: 'home' as const, scorer: 'Solo scorer', assist: null },
        ],
      }],
      assists: [{ playerId: round1.fixtures[0].homePlayerId, playerName: round1.fixtures[0].homeName, scorer: 'Creator', assists: 1 }],
      previousAssists: [],
    }
    expect(revealedMultiplayerAssists(specialGoalState, 45)).toEqual(specialGoalState.assists)

    const legacyRound = { ...round1, assists: undefined, previousAssists: undefined }
    expect(revealedMultiplayerAssists(legacyRound, undefined)).toEqual([])
    expect(revealedMultiplayerAssists(legacyRound, 45)).toEqual([])
    const afterLegacyRound = buildMultiplayerLiveRound({ ...base, current_round: 1, live_state: legacyRound }, players)!
    expect(assistTotals(afterLegacyRound.assists)).toEqual(addFixtureAssists(new Map(), afterLegacyRound.fixtures))
  })

  it('runs the 26-team Brasileirão 2002 format through 25 rounds and three two-legged knockout stages', () => {
    const players = Array.from({ length: 26 }, (_, i) => player(i + 1))
    const base = room({
      competition: 'brasileirao_knockout',
      league: 'brasileirao',
      mode: 'knockout2002',
      capacity: 26,
    })
    let liveRound: NonNullable<ReturnType<typeof buildMultiplayerLiveRound>> | null = null
    for (let currentRound = 0; currentRound < 25; currentRound++) {
      liveRound = buildMultiplayerLiveRound({ ...base, current_round: currentRound, live_state: liveRound }, players)!
      expect(liveRound.fixtures).toHaveLength(13)
      expect(liveRound.table).toHaveLength(26)
      expect(liveRound.phase).toBe('league')
    }

    expect(liveRound?.table?.every((row) => row.played === 25)).toBe(true)
    expect(liveRound?.advancingPlayerIds).toHaveLength(8)
    expect(liveRound?.eliminatedPlayerIds).toHaveLength(18)
    expect(liveRound?.bracket?.find((round) => round.label === 'Quartas')?.fixtures).toHaveLength(4)
    expect(nextMultiplayerRoundLabel({ ...base, current_round: 25, live_state: liveRound })).toBe('Quartas — ida')

    const expected = [
      { label: 'Quartas — ida', fixtures: 4, leg: 1 },
      { label: 'Quartas — volta', fixtures: 4, leg: 2 },
      { label: 'Semifinal — ida', fixtures: 2, leg: 1 },
      { label: 'Semifinal — volta', fixtures: 2, leg: 2 },
      { label: 'Final — ida', fixtures: 1, leg: 1 },
      { label: 'Final — volta', fixtures: 1, leg: 2 },
    ] as const
    for (let offset = 0; offset < expected.length; offset++) {
      liveRound = buildMultiplayerLiveRound({ ...base, current_round: 25 + offset, live_state: liveRound }, players)!
      const contract = expected[offset]
      expect(liveRound.label).toBe(contract.label)
      expect(liveRound.fixtures).toHaveLength(contract.fixtures)
      expect(liveRound.fixtures.every((fixture) => fixture.tieLeg === contract.leg)).toBe(true)
      expect(liveRound.fixtures.every((fixture) => contract.leg === 1
        ? fixture.winnerPlayerId == null
        : !!fixture.winnerPlayerId && fixture.aggregateHomeGoals != null && fixture.aggregateAwayGoals != null)).toBe(true)
    }

    expect(liveRound?.advancingPlayerIds).toHaveLength(1)
    expect(liveRound?.tournamentComplete).toBe(true)
    expect(liveRound?.phase).toBe('finished')
    expect(liveRound?.championPlayerId).toBe(liveRound?.advancingPlayerIds?.[0])
    expect(nextMultiplayerRoundAvailable({ ...base, current_round: 31, live_state: liveRound }, players)).toBe(false)
  })

  it('keeps the 26-team Brasileirão running until the final after every human is eliminated', () => {
    const players = Array.from({ length: 26 }, (_, i) => player(i + 1, { is_cpu: i > 0 }))
    const base = room({
      competition: 'brasileirao_knockout',
      league: 'brasileirao',
      mode: 'knockout2002',
      capacity: 26,
      seed: 1,
    })
    let liveRound: NonNullable<ReturnType<typeof buildMultiplayerLiveRound>> | null = null

    for (let currentRound = 0; currentRound < 25; currentRound++) {
      liveRound = buildMultiplayerLiveRound({ ...base, current_round: currentRound, live_state: liveRound }, players)!
    }

    expect(liveRound!.allHumansEliminated).toBe(true)
    expect(liveRound!.phase).toBe('league')
    expect(liveRound!.tournamentComplete).toBeUndefined()
    expect(liveRound!.championPlayerId).toBeNull()
    expect(liveRound!.bracket?.find((round) => round.label === 'Quartas')?.fixtures.every((fixture) =>
      fixture.homeGoals == null && fixture.awayGoals == null && fixture.winnerPlayerId == null,
    )).toBe(true)

    for (let currentRound = 25; currentRound < 31; currentRound++) {
      expect(nextMultiplayerRoundAvailable({ ...base, current_round: currentRound, live_state: liveRound }, players)).toBe(true)
      liveRound = buildMultiplayerLiveRound({ ...base, current_round: currentRound, live_state: liveRound }, players)!
      expect(liveRound.allHumansEliminated).toBe(true)
      if (currentRound < 30) {
        expect(liveRound.tournamentComplete).toBeUndefined()
        expect(liveRound.championPlayerId).toBeNull()
      }
    }

    expect(liveRound!.roundNumber).toBe(31)
    expect(liveRound!.label).toBe('Final — volta')
    expect(liveRound!.phase).toBe('finished')
    expect(liveRound!.tournamentComplete).toBe(true)
    expect(liveRound!.advancingPlayerIds).toEqual([liveRound!.championPlayerId])
    expect(liveRound!.championName).toBeTruthy()
  })

  it.each([[17, 2], [25, 3], [33, 4], [41, 5]])('keeps entrant %s waiting until cup phase %s', (slot, phase) => {
    const players = Array.from({ length: 64 }, (_, i) => player(i + 1, { average: 60 + i }))
    const base = room({ competition: 'copadobrasil', league: 'brasileirao', mode: 'copadobrasil', capacity: 64 })
    const live = buildMultiplayerLiveRound(base, players)!
    const id = players[slot - 1].id
    expect(multiplayerPendingCupEntry(base, players, id, live)).toBe(`${phase}ª fase`)
    expect(multiplayerPendingCupEntry(base, players, id, { ...live, roundNumber: phase })).toBeNull()
    expect(multiplayerPendingCupEntry(base, players, id, { ...live, tournamentComplete: true })).toBeNull()
    expect(multiplayerPendingCupEntry({ ...base, competition: 'worldcup' }, players, id, live)).toBeNull()
    expect(multiplayerPendingCupEntry(base, players, 'spectator', live)).toBeNull()
  })

  it('runs the 64-team Copa do Brasil staggered ladder with the correct entrant waves and leg structure', () => {
    const players = Array.from({ length: 64 }, (_, i) => player(i + 1, { average: 60 + i }))
    const base = room({
      competition: 'copadobrasil',
      league: 'brasileirao',
      mode: 'copadobrasil',
      capacity: 64,
    })
    const expected = [
      { label: '1ª fase', fixtures: 8, leg: null },
      { label: '2ª fase', fixtures: 8, leg: null },
      { label: '3ª fase', fixtures: 8, leg: null },
      { label: '4ª fase', fixtures: 8, leg: null },
      { label: '5ª fase — ida', fixtures: 16, leg: 1 },
      { label: '5ª fase — volta', fixtures: 16, leg: 2 },
      { label: 'Oitavas — ida', fixtures: 8, leg: 1 },
      { label: 'Oitavas — volta', fixtures: 8, leg: 2 },
      { label: 'Quartas — ida', fixtures: 4, leg: 1 },
      { label: 'Quartas — volta', fixtures: 4, leg: 2 },
      { label: 'Semifinal — ida', fixtures: 2, leg: 1 },
      { label: 'Semifinal — volta', fixtures: 2, leg: 2 },
      { label: 'Final', fixtures: 1, leg: null },
    ] as const
    let liveRound: NonNullable<ReturnType<typeof buildMultiplayerLiveRound>> | null = null
    for (let currentRound = 0; currentRound < expected.length; currentRound++) {
      liveRound = buildMultiplayerLiveRound({ ...base, current_round: currentRound, live_state: liveRound }, players)!
      const contract = expected[currentRound]
      expect(liveRound.label).toBe(contract.label)
      expect(liveRound.fixtures).toHaveLength(contract.fixtures)
      expect(liveRound.fixtures.every((fixture) => fixture.tieLeg === contract.leg)).toBe(true)
      if (contract.leg === 1) {
        expect(liveRound.fixtures.every((fixture) => fixture.winnerPlayerId == null)).toBe(true)
      } else {
        expect(liveRound.fixtures.every((fixture) => !!fixture.winnerPlayerId)).toBe(true)
      }
    }

    const phase1Ids = liveRound?.bracket?.find((round) => round.label === '1ª fase')?.fixtures
      .flatMap((fixture) => [fixture.homePlayerId, fixture.awayPlayerId]) ?? []
    expect(new Set(phase1Ids)).toEqual(new Set(players.slice(0, 16).map((entry) => entry.id)))
    expect(liveRound?.bracket?.find((round) => round.label === '5ª fase')?.fixtures).toHaveLength(32)
    expect(liveRound?.advancingPlayerIds).toHaveLength(1)
    expect(liveRound?.tournamentComplete).toBe(true)
    expect(liveRound?.phase).toBe('finished')
    expect(liveRound?.championPlayerId).toBe(liveRound?.advancingPlayerIds?.[0])
    expect(nextMultiplayerRoundAvailable({ ...base, current_round: 13, live_state: liveRound }, players)).toBe(false)
  })

  it('sends a drawn Copa do Brasil single match straight to penalties without extra time', () => {
    const players = Array.from({ length: 64 }, (_, i) => player(i + 1, { average: 60 + i }))
    let drawnFixture: MultiplayerLiveFixture | undefined
    for (let seed = 1; seed <= 80 && !drawnFixture; seed++) {
      const liveRound = buildMultiplayerLiveRound(room({
        competition: 'copadobrasil',
        league: 'brasileirao',
        mode: 'copadobrasil',
        capacity: 64,
        seed,
      }), players)!
      drawnFixture = liveRound.fixtures.find((fixture) =>
        fixture.regularHomeGoals === fixture.regularAwayGoals && (fixture.shootout?.length ?? 0) > 0,
      )
    }
    expect(drawnFixture).toBeTruthy()
    expect(drawnFixture?.duration).toBe(90)
    expect(drawnFixture?.extraHomeGoals).toBe(0)
    expect(drawnFixture?.extraAwayGoals).toBe(0)
    expect(drawnFixture?.note).toBe('penaltis')
  })

  it('does not finish the Copa early while a human is still waiting in a later entrant wave', () => {
    const players = Array.from({ length: 64 }, (_, i) => player(i + 1, {
      average: 60 + i,
      is_cpu: i !== 0 && i !== 63,
    }))
    const base = room({
      competition: 'copadobrasil',
      league: 'brasileirao',
      mode: 'copadobrasil',
      capacity: 64,
    })
    const firstRound = buildMultiplayerLiveRound(base, players)!

    expect(firstRound.advancingPlayerIds).toHaveLength(8)
    expect(firstRound.tournamentComplete).toBeUndefined()
    expect(firstRound.allHumansEliminated).toBeUndefined()
    expect(nextMultiplayerRoundAvailable({ ...base, current_round: 1, live_state: firstRound }, players)).toBe(true)
  })

  it('runs Champions multiplayer as a 36-team league phase into the play-off', () => {
    const players = Array.from({ length: 36 }, (_, i) => player(i + 1))
    const base = room({ competition: 'champions', league: 'champions', mode: 'champions', capacity: 36 })
    let liveRound: NonNullable<ReturnType<typeof buildMultiplayerLiveRound>> | null = null
    for (let currentRound = 0; currentRound < 8; currentRound++) {
      liveRound = buildMultiplayerLiveRound({ ...base, current_round: currentRound, live_state: liveRound }, players)!
      expect(liveRound.fixtures).toHaveLength(18)
      expect(liveRound.table).toHaveLength(36)
      expect(liveRound.phase).toBe(currentRound === 7 ? 'league' : 'league')
    }

    expect(liveRound?.label).toBe('Fase de liga · 8ª rodada')
    expect(liveRound?.advancingPlayerIds).toHaveLength(24)
    expect(liveRound?.eliminatedPlayerIds).toHaveLength(12)
    expect(liveRound?.bracket?.[0]?.label).toBe('play-off')
    expect(nextMultiplayerRoundLabel({ ...base, current_round: 8, live_state: liveRound })).toBe('play-off — ida')
    const qualifiers = liveRound?.advancingPlayerIds ?? []
    const directTop8PlayerId = qualifiers[0]
    const playoffPlayerId = qualifiers[8]
    const eliminatedLeaguePlayerId = liveRound?.table?.[24]?.playerId
    const leaguePlayoffField = liveRound?.bracket?.find((round) => round.label === 'play-off')?.fixtures.flatMap((fixture) => [fixture.homePlayerId, fixture.awayPlayerId]) ?? []
    expect(directTop8PlayerId).toBeTruthy()
    expect(playoffPlayerId).toBeTruthy()
    expect(eliminatedLeaguePlayerId).toBeTruthy()
    expect(liveRound?.eliminatedPlayerIds ?? []).not.toContain(directTop8PlayerId)
    expect(leaguePlayoffField).not.toContain(directTop8PlayerId)
    expect(leaguePlayoffField).toContain(playoffPlayerId)
    expect(liveRound?.eliminatedPlayerIds ?? []).toContain(eliminatedLeaguePlayerId)

    const playoffFirstLeg = buildMultiplayerLiveRound({ ...base, current_round: 8, live_state: liveRound }, players)!
    expect(playoffFirstLeg.label).toBe('play-off — ida')
    expect(playoffFirstLeg.knockoutStageLabel).toBe('play-off')
    expect(playoffFirstLeg.knockoutLeg).toBe(1)
    expect(playoffFirstLeg.fixtures).toHaveLength(8)
    expect(playoffFirstLeg.fixtures.every((fixture) => fixture.tieLeg === 1 && fixture.winnerPlayerId == null)).toBe(true)
    expect(playoffFirstLeg.advancingPlayerIds).toHaveLength(24)
    expect(playoffFirstLeg.eliminatedPlayerIds ?? []).toHaveLength(0)
    expect(playoffFirstLeg.bracket?.find((round) => round.label === 'play-off')?.fixtures).toHaveLength(8)
    expect(playoffFirstLeg.bracket?.some((round) => round.label === 'Oitavas')).toBe(false)
    expect(nextMultiplayerRoundLabel({ ...base, current_round: 9, live_state: playoffFirstLeg })).toBe('play-off — volta')

    const firstPlayoffTie = liveRound?.bracket?.find((round) => round.label === 'play-off')?.fixtures[0]
    expect(firstPlayoffTie).toBeTruthy()
    expect(playoffFirstLeg.fixtures[0].homePlayerId).toBe(firstPlayoffTie?.awayPlayerId)
    expect(playoffFirstLeg.fixtures[0].awayPlayerId).toBe(firstPlayoffTie?.homePlayerId)

    const noEarlyElimination = multiplayerSnapshotTransitionEvents(
      { room: { ...base, status: 'live', current_round: 8, live_state: liveRound }, players },
      { room: { ...base, status: 'live', current_round: 9, live_state: playoffFirstLeg }, players },
    )
    expect(noEarlyElimination.filter((event) => event.kind === 'eliminated')).toHaveLength(0)

    const playoffSecondLeg = buildMultiplayerLiveRound({ ...base, current_round: 9, live_state: playoffFirstLeg }, players)!
    expect(playoffSecondLeg.label).toBe('play-off — volta')
    expect(playoffSecondLeg.knockoutLeg).toBe(2)
    expect(playoffSecondLeg.fixtures).toHaveLength(8)
    expect(playoffSecondLeg.fixtures.every((fixture) =>
      fixture.tieLeg === 2 &&
      fixture.winnerPlayerId &&
      fixture.aggregateHomeGoals != null &&
      fixture.aggregateAwayGoals != null,
    )).toBe(true)
    expect(playoffSecondLeg.advancingPlayerIds).toHaveLength(16)
    expect(playoffSecondLeg.eliminatedPlayerIds).toHaveLength(8)
    expect(playoffSecondLeg.fixtures[0].homePlayerId).toBe(firstPlayoffTie?.homePlayerId)
    expect(playoffSecondLeg.fixtures[0].awayPlayerId).toBe(firstPlayoffTie?.awayPlayerId)
    expect(playoffSecondLeg.bracket?.find((round) => round.label === 'play-off')?.fixtures).toHaveLength(16)
    expect(playoffSecondLeg.bracket?.some((round) => round.label === 'Oitavas')).toBe(true)
    const decidingEliminations = multiplayerSnapshotTransitionEvents(
      { room: { ...base, status: 'live', current_round: 9, live_state: playoffFirstLeg }, players },
      { room: { ...base, status: 'live', current_round: 10, live_state: playoffSecondLeg }, players },
    )
    expect(decidingEliminations.filter((event) => event.kind === 'eliminated')).toHaveLength(8)

    const roundOf16Field = playoffSecondLeg.bracket?.find((round) => round.label === 'Oitavas')?.fixtures.flatMap((fixture) => [fixture.homePlayerId, fixture.awayPlayerId]) ?? []
    expect(roundOf16Field).toContain(directTop8PlayerId)
    expect(playoffSecondLeg.eliminatedPlayerIds ?? []).not.toContain(directTop8PlayerId)
  })

  it('keeps the Champions final as a single neutral knockout match after two-legged earlier rounds', () => {
    const players = Array.from({ length: 36 }, (_, i) => player(i + 1))
    const base = room({ competition: 'champions', league: 'champions', mode: 'champions', capacity: 36 })
    let liveRound: NonNullable<ReturnType<typeof buildMultiplayerLiveRound>> | null = null
    for (let currentRound = 0; currentRound < 17; currentRound++) {
      liveRound = buildMultiplayerLiveRound({ ...base, current_round: currentRound, live_state: liveRound }, players)!
      if (liveRound.label === 'Final') break
    }

    expect(liveRound?.label).toBe('Final')
    expect(liveRound?.fixtures).toHaveLength(1)
    expect(liveRound?.fixtures[0].tieLeg).toBeNull()
    expect(liveRound?.fixtures[0].aggregateHomeGoals).toBeNull()
    expect(liveRound?.fixtures[0].winnerPlayerId).toBeTruthy()
    expect(liveRound?.advancingPlayerIds).toHaveLength(1)
    expect(liveRound?.tournamentComplete).toBe(true)
    expect(readFileSync(join(process.cwd(), 'src/multiplayerLive.ts'), 'utf8')).toContain("return fixtureFor(room, roundNumber, pair, index, { knockout: true, neutral: true })")
  })

  it('starts the next Champions two-legged stage from legacy single-leg knockout snapshots', () => {
    const players = Array.from({ length: 36 }, (_, i) => player(i + 1))
    const base = room({ competition: 'champions', league: 'champions', mode: 'champions', capacity: 36 })
    const advancingPlayerIds = players.slice(0, 16).map((entry) => entry.id)
    const legacyState: MultiplayerRoom['live_state'] = {
      roundNumber: 9,
      label: 'play-off',
      createdAt: '2026-07-02T10:00:00.000Z',
      status: 'complete',
      phase: 'knockout',
      speed: 'normal',
      fixtures: [],
      readyPlayerIds: [],
      advancingPlayerIds,
      bracket: [{
        label: 'play-off',
        fixtures: Array.from({ length: 8 }, (_, index) => ({
          id: `legacy-playoff-${index + 1}`,
          homePlayerId: players[index * 2].id,
          awayPlayerId: players[index * 2 + 1].id,
          homeName: players[index * 2].display_name,
          awayName: players[index * 2 + 1].display_name,
          homeGoals: 1,
          awayGoals: 0,
          winnerPlayerId: players[index * 2].id,
          note: null,
        })),
      }],
    }

    const roundOf16FirstLeg = buildMultiplayerLiveRound({ ...base, current_round: 9, live_state: legacyState }, players)!
    expect(roundOf16FirstLeg.label).toBe('Oitavas — ida')
    expect(roundOf16FirstLeg.fixtures).toHaveLength(8)
    expect(roundOf16FirstLeg.fixtures.every((fixture) => fixture.tieLeg === 1 && fixture.winnerPlayerId == null)).toBe(true)
  })

  it('settles level Champions aggregate with extra time and penalties using the shared knockout helper', () => {
    const aTeam = testTeam('A')
    const bTeam = testTeam('B')
    let decision: ReturnType<typeof decideTwoLegScores> | null = null
    for (let seed = 1; seed < 400 && !decision; seed++) {
      const candidate = decideTwoLegScores(
        { homeGoals: 1, awayGoals: 0 },
        { homeGoals: 1, awayGoals: 0 },
        aTeam,
        bTeam,
        xi,
        xi,
        mulberry32(seed),
        'champions',
      )
      if (candidate.decidedByPens) decision = candidate
    }
    expect(decision).toBeTruthy()
    expect(decision?.aggregate.a).toBe(decision?.aggregate.b)
    expect(decision?.et).toBeTruthy()
    expect(decision?.decidedByPens).toBe(true)
    expect(decision?.pens).toBeTruthy()
    expect(decision?.shootout?.length).toBeGreaterThanOrEqual(5)
  })

  it('starts Libertadores with eight groups of four and a full 32-team matchday', () => {
    const players = Array.from({ length: 32 }, (_, i) => player(i + 1))
    const base = room({ competition: 'libertadores', league: 'libertadores', mode: 'libertadores', capacity: 32 })
    const liveRound = buildMultiplayerLiveRound(base, players)
    const playedIds = liveRound?.fixtures.flatMap((fixture) => [fixture.homePlayerId, fixture.awayPlayerId]) ?? []

    expect(nextMultiplayerRoundAvailable(base, players)).toBe(true)
    expect(nextMultiplayerRoundLabel(base)).toBe('Grupos · 1ª rodada')
    expect(nextMultiplayerOpponent(base, players, 'p1')).toBeTruthy()
    expect(liveRound?.label).toBe('Grupos · 1ª rodada')
    expect(liveRound?.phase).toBe('groups')
    expect(liveRound?.fixtures).toHaveLength(16)
    expect(new Set(playedIds)).toHaveLength(32)
    expect(liveRound?.fixtures.every((fixture) => !fixture.winnerPlayerId)).toBe(true)
    expect(liveRound?.groups).toHaveLength(8)
    expect(liveRound?.groups?.every((group) => group.playerIds.length === 4 && group.table.length === 4)).toBe(true)
  })

  it('advances Libertadores from six group rounds through two-legged knockouts to a single final', () => {
    const players = Array.from({ length: 32 }, (_, i) => player(i + 1))
    const base = room({ competition: 'libertadores', league: 'libertadores', mode: 'libertadores', capacity: 32 })
    let liveRound: NonNullable<ReturnType<typeof buildMultiplayerLiveRound>> | null = null
    const groupMeetings = new Map<string, number>()
    const groupHomeAwayMeetings = new Set<string>()
    for (let currentRound = 0; currentRound < 6; currentRound++) {
      liveRound = buildMultiplayerLiveRound({ ...base, current_round: currentRound, live_state: liveRound }, players)!
      expect(liveRound.fixtures).toHaveLength(16)
      expect(liveRound.groups).toHaveLength(8)
      for (const fixture of liveRound.fixtures) {
        const key = [fixture.homePlayerId, fixture.awayPlayerId].sort().join(':')
        groupMeetings.set(key, (groupMeetings.get(key) ?? 0) + 1)
        groupHomeAwayMeetings.add(`${fixture.homePlayerId}:${fixture.awayPlayerId}`)
      }
    }

    expect(groupMeetings.size).toBe(48)
    expect(groupHomeAwayMeetings.size).toBe(96)
    expect(Array.from(groupMeetings.values()).every((meetings) => meetings === 2)).toBe(true)
    expect(liveRound?.groups?.every((group) => group.table.every((row) => row.played === 6))).toBe(true)
    expect(liveRound?.advancingPlayerIds).toHaveLength(16)
    expect(liveRound?.eliminatedPlayerIds).toHaveLength(16)
    expect(liveRound?.bracket?.[0]?.label).toBe('Oitavas')
    expect(nextMultiplayerRoundLabel({ ...base, current_round: 6, live_state: liveRound })).toBe('Oitavas — ida')

    const firstLeg = buildMultiplayerLiveRound({ ...base, current_round: 6, live_state: liveRound }, players)!
    expect(firstLeg.label).toBe('Oitavas — ida')
    expect(firstLeg.knockoutStageLabel).toBe('Oitavas')
    expect(firstLeg.knockoutLeg).toBe(1)
    expect(firstLeg.fixtures).toHaveLength(8)
    expect(firstLeg.fixtures.every((fixture) => fixture.tieLeg === 1 && fixture.winnerPlayerId == null)).toBe(true)
    expect(firstLeg.advancingPlayerIds).toHaveLength(16)
    expect(firstLeg.eliminatedPlayerIds ?? []).toHaveLength(0)
    expect(nextMultiplayerRoundLabel({ ...base, current_round: 7, live_state: firstLeg })).toBe('Oitavas — volta')

    const secondLeg = buildMultiplayerLiveRound({ ...base, current_round: 7, live_state: firstLeg }, players)!
    expect(secondLeg.label).toBe('Oitavas — volta')
    expect(secondLeg.knockoutLeg).toBe(2)
    expect(secondLeg.fixtures).toHaveLength(8)
    expect(secondLeg.fixtures.every((fixture) =>
      fixture.tieLeg === 2 &&
      fixture.winnerPlayerId &&
      fixture.aggregateHomeGoals != null &&
      fixture.aggregateAwayGoals != null,
    )).toBe(true)
    expect(secondLeg.advancingPlayerIds).toHaveLength(8)
    expect(secondLeg.eliminatedPlayerIds).toHaveLength(8)
    expect(nextMultiplayerRoundLabel({ ...base, current_round: 8, live_state: secondLeg })).toBe('Quartas — ida')

    liveRound = secondLeg
    for (let currentRound = 8; currentRound < 13; currentRound++) {
      liveRound = buildMultiplayerLiveRound({ ...base, current_round: currentRound, live_state: liveRound }, players)!
      if (liveRound.label === 'Final') break
    }
    expect(liveRound?.label).toBe('Final')
    expect(liveRound?.fixtures).toHaveLength(1)
    expect(liveRound?.fixtures[0].tieLeg).toBeNull()
    expect(liveRound?.fixtures[0].aggregateHomeGoals).toBeNull()
    expect(liveRound?.fixtures[0].winnerPlayerId).toBeTruthy()
    expect(liveRound?.advancingPlayerIds).toHaveLength(1)
    expect(liveRound?.tournamentComplete).toBe(true)
  })

  it('plays a 16-seat Weekend room as 4 groups of 4, then two-legged knockouts through the final', () => {
    const players = Array.from({ length: 16 }, (_, i) => player(i + 1))
    const base = room({ competition: 'weekend', league: 'brasileirao', mode: 'copadobrasil', capacity: 16 })
    expect(nextMultiplayerRoundAvailable(base, players)).toBe(true)
    expect(nextMultiplayerRoundLabel(base)).toBe('Grupos · 1ª rodada')
    expect(nextMultiplayerOpponent(base, players, 'p1')).toBeTruthy()
    let liveRound: NonNullable<ReturnType<typeof buildMultiplayerLiveRound>> | null = null
    const groupMeetings = new Map<string, number>()
    for (let currentRound = 0; currentRound < 6; currentRound++) {
      liveRound = buildMultiplayerLiveRound({ ...base, current_round: currentRound, live_state: liveRound }, players)!
      expect(liveRound.label).toBe(`Grupos · ${currentRound + 1}ª rodada`)
      expect(liveRound.fixtures).toHaveLength(8)
      expect(liveRound.groups).toHaveLength(4)
      for (const fixture of liveRound.fixtures) {
        const key = [fixture.homePlayerId, fixture.awayPlayerId].sort().join(':')
        groupMeetings.set(key, (groupMeetings.get(key) ?? 0) + 1)
      }
    }
    // Each group plays home and away: 4 groups x 6 pairs, every pair twice.
    expect(groupMeetings.size).toBe(24)
    expect(Array.from(groupMeetings.values()).every((meetings) => meetings === 2)).toBe(true)
    expect(liveRound?.advancingPlayerIds).toHaveLength(8)
    expect(liveRound?.eliminatedPlayerIds).toHaveLength(8)
    expect(liveRound?.bracket?.[0]?.label).toBe('Quartas')
    // The top 2 of each group go through: one group winner and one runner-up per quarterfinal.
    const groups = liveRound!.groups!
    const winners = groups.map((group) => sortMultiplayerTableRows(group.table, group.playerIds)[0].playerId)
    expect(liveRound!.advancingPlayerIds!.filter((_id, index) => index % 2 === 0)).toEqual(winners)

    const labels: string[] = []
    let currentRound = 6
    while (!liveRound!.tournamentComplete && currentRound < 20) {
      expect(nextMultiplayerRoundAvailable({ ...base, current_round: currentRound, live_state: liveRound }, players)).toBe(true)
      liveRound = buildMultiplayerLiveRound({ ...base, current_round: currentRound, live_state: liveRound }, players)!
      labels.push(liveRound.label)
      currentRound++
    }
    expect(labels).toEqual([
      'Quartas — ida', 'Quartas — volta', 'Semifinal — ida', 'Semifinal — volta', 'Final — ida', 'Final — volta',
    ])
    expect(currentRound).toBe(12)
    const final = liveRound!.fixtures
    expect(final).toHaveLength(1)
    expect(final[0].tieLeg).toBe(2)
    expect(final[0].aggregateHomeGoals).not.toBeNull()
    expect(liveRound!.championPlayerId).toBe(final[0].winnerPlayerId)
    expect(nextMultiplayerRoundAvailable({ ...base, current_round: 12, live_state: liveRound }, players)).toBe(false)

    // The server plays the rounds from the built bundle: it must give the same tournament.
    let serverRound: ReturnType<typeof buildMultiplayerLiveRound> = null
    let clientRound: ReturnType<typeof buildMultiplayerLiveRound> = null
    for (let currentRound = 0; currentRound < 12; currentRound++) {
      serverRound = buildAuthoritativeMultiplayerLiveRound({ ...base, current_round: currentRound, live_state: serverRound }, players) as MultiplayerLiveState
      clientRound = buildMultiplayerLiveRound({ ...base, current_round: currentRound, live_state: clientRound }, players)!
      expect(serverRound.label).toBe(clientRound.label)
      expect(serverRound.fixtures.map((fixture) => fixture.winnerPlayerId)).toEqual(clientRound.fixtures.map((fixture) => fixture.winnerPlayerId))
    }
    expect(serverRound!.tournamentComplete).toBe(true)
    expect(serverRound!.championPlayerId).toBe(clientRound!.championPlayerId)
  })

  it('keeps a 32-seat Weekend room on the single knockout bracket', () => {
    const players = Array.from({ length: 32 }, (_, i) => player(i + 1))
    const base = room({ competition: 'weekend', league: 'brasileirao', mode: 'copadobrasil', capacity: 32 })
    const liveRound = buildMultiplayerLiveRound(base, players)!
    expect(liveRound.label).toBe('16 avos — ida')
    expect(liveRound.groups ?? []).toHaveLength(0)
    expect(liveRound.fixtures).toHaveLength(16)
  })

  it('settles a level Libertadores aggregate directly on penalties without extra time', () => {
    const players = Array.from({ length: 32 }, (_, i) => player(i + 1))
    const qualifiedState: NonNullable<MultiplayerRoom['live_state']> = {
      roundNumber: 6,
      label: 'Grupos · 6ª rodada',
      createdAt: '2026-06-29T00:00:00.000Z',
      status: 'complete',
      phase: 'groups',
      speed: 'normal',
      fixtures: [],
      readyPlayerIds: [],
      advancingPlayerIds: players.slice(0, 16).map((entry) => entry.id),
    }
    let tiedFixture: MultiplayerLiveFixture | null = null
    for (let seed = 1; seed <= 80 && !tiedFixture; seed++) {
      const base = room({
        competition: 'libertadores',
        league: 'libertadores',
        mode: 'libertadores',
        capacity: 32,
        seed,
        current_round: 6,
        live_state: qualifiedState,
      })
      const firstLeg = buildMultiplayerLiveRound(base, players)!
      const secondLeg = buildMultiplayerLiveRound({ ...base, current_round: 7, live_state: firstLeg }, players)!
      tiedFixture = secondLeg.fixtures.find((fixture) => fixture.note === 'penaltis') ?? null
    }

    expect(tiedFixture).toBeTruthy()
    expect(tiedFixture?.aggregateHomeGoals).toBe(tiedFixture?.aggregateAwayGoals)
    expect(tiedFixture?.duration).toBe(90)
    expect(tiedFixture?.extraHomeGoals).toBe(0)
    expect(tiedFixture?.extraAwayGoals).toBe(0)
    expect(tiedFixture?.shootout?.length).toBeGreaterThanOrEqual(10)
    expect(tiedFixture?.winnerPlayerId).toBeTruthy()
  })

  it('starts a 48-team World Cup with a full group matchday and no byes', () => {
    const players = Array.from({ length: 48 }, (_, i) => player(i + 1))
    const liveRound = buildMultiplayerLiveRound(room({ competition: 'worldcup', league: 'selecoes', mode: 'worldcup', capacity: 48 }), players)
    const playedIds = liveRound?.fixtures.flatMap((f) => [f.homePlayerId, f.awayPlayerId]) ?? []
    expect(liveRound?.label).toBe('Grupos · 1ª rodada')
    expect(liveRound?.phase).toBe('groups')
    expect(liveRound?.fixtures).toHaveLength(24)
    expect(new Set(playedIds)).toHaveLength(48)
    expect(liveRound?.fixtures.every((f) => !f.winnerPlayerId)).toBe(true)
    expect(liveRound?.advancingPlayerIds ?? []).toHaveLength(0)
    expect(liveRound?.groups).toHaveLength(12)
    expect(liveRound?.groups?.every((group) => group.playerIds.length === 4 && group.table.every((row) => row.played === 1))).toBe(true)
  })

  it('runs Euro through six groups and four single-leg knockout rounds without a third-place match', () => {
    const players = Array.from({ length: 24 }, (_, i) => player(i + 1))
    const base = room({ competition: 'euro', league: 'euro', mode: 'euro', capacity: 24 })
    let liveRound: NonNullable<ReturnType<typeof buildMultiplayerLiveRound>> | null = null

    for (let currentRound = 0; currentRound < 3; currentRound++) {
      liveRound = buildMultiplayerLiveRound({ ...base, current_round: currentRound, live_state: liveRound }, players)!
      expect(liveRound.label).toBe(`Grupos · ${currentRound + 1}ª rodada`)
      expect(liveRound.fixtures).toHaveLength(12)
      expect(new Set(liveRound.fixtures.flatMap((fixture) => [fixture.homePlayerId, fixture.awayPlayerId]))).toHaveLength(24)
      expect(liveRound.groups).toHaveLength(6)
    }

    expect(liveRound?.groups?.every((group) => group.table.every((row) => row.played === 3))).toBe(true)
    expect(liveRound?.advancingPlayerIds).toHaveLength(16)
    expect(new Set(liveRound?.advancingPlayerIds)).toHaveLength(16)
    expect(liveRound?.eliminatedPlayerIds).toHaveLength(8)
    expect(liveRound?.bracket?.[0]?.label).toBe('Oitavas')
    expect(nextMultiplayerRoundLabel({ ...base, current_round: 3, live_state: liveRound })).toBe('Oitavas')

    const expectedRounds = [
      { currentRound: 3, label: 'Oitavas', fixtures: 8, advancing: 8 },
      { currentRound: 4, label: 'Quartas', fixtures: 4, advancing: 4 },
      { currentRound: 5, label: 'Semifinal', fixtures: 2, advancing: 2 },
      { currentRound: 6, label: 'Final', fixtures: 1, advancing: 1 },
    ] as const
    for (const expected of expectedRounds) {
      liveRound = buildMultiplayerLiveRound({ ...base, current_round: expected.currentRound, live_state: liveRound }, players)!
      expect(liveRound.label).toBe(expected.label)
      expect(liveRound.fixtures).toHaveLength(expected.fixtures)
      expect(liveRound.fixtures.every((fixture) =>
        fixture.homePlayerId !== fixture.awayPlayerId &&
        fixture.tieLeg == null &&
        fixture.winnerPlayerId,
      )).toBe(true)
      expect(liveRound.advancingPlayerIds).toHaveLength(expected.advancing)
    }

    expect(liveRound?.tournamentComplete).toBe(true)
    expect(liveRound?.championPlayerId).toBe(liveRound?.advancingPlayerIds?.[0])
    expect(liveRound?.bracket?.map((round) => round.label)).toEqual(['Oitavas', 'Quartas', 'Semifinal', 'Final'])
    expect(liveRound?.bracket?.some((round) => /terceiro|third/i.test(round.label))).toBe(false)
    expect(nextMultiplayerRoundAvailable({ ...base, current_round: 7, live_state: liveRound }, players)).toBe(false)

    const championId = liveRound!.championPlayerId!
    const stats = multiplayerResultStatsByPlayer(players, liveRound!, false).get(championId)!
    expect(stats.wins! + stats.draws! + stats.losses!).toBe(7)
    expect(stats.camp_pts).toBe(3 * stats.wins! + stats.draws!)
    expect(stats.camp_max_pts).toBe(3 * (stats.wins! + stats.draws! + stats.losses!))
    expect(stats.gf).not.toBeNull()
    expect(stats.ga).not.toBeNull()
  })

  it.each([
    {
      competition: 'copaamerica' as const,
      fieldSize: 16,
      groupCount: 4,
      knockoutRounds: [
        { label: 'Quartas', fixtures: 4, advancing: 4 },
        { label: 'Semifinal', fixtures: 2, advancing: 2 },
        { label: 'Final', fixtures: 1, advancing: 1 },
      ],
    },
    {
      competition: 'clubworldcup' as const,
      fieldSize: 32,
      groupCount: 8,
      knockoutRounds: [
        { label: 'Oitavas', fixtures: 8, advancing: 8 },
        { label: 'Quartas', fixtures: 4, advancing: 4 },
        { label: 'Semifinal', fixtures: 2, advancing: 2 },
        { label: 'Final', fixtures: 1, advancing: 1 },
      ],
    },
  ])('runs $competition through its fixed group pairings to a champion with bundle parity', ({
    competition,
    fieldSize,
    groupCount,
    knockoutRounds,
  }) => {
    const players = Array.from({ length: fieldSize }, (_, index) => player(index + 1))
    const base = room({ competition, league: competition, mode: competition, capacity: fieldSize })
    let liveRound: NonNullable<ReturnType<typeof buildMultiplayerLiveRound>> | null = null

    for (let currentRound = 0; currentRound < 3; currentRound++) {
      const currentRoom: MultiplayerRoom = { ...base, current_round: currentRound, live_state: liveRound }
      expect(nextMultiplayerRoundAvailable(currentRoom, players)).toBe(true)
      expect(nextMultiplayerRoundLabel(currentRoom)).toBe(`Grupos · ${currentRound + 1}ª rodada`)
      const authoritativeRound = buildAuthoritativeMultiplayerLiveRound(currentRoom, players)!
      liveRound = buildMultiplayerLiveRound(currentRoom, players)!
      expect({ ...authoritativeRound, createdAt: liveRound.createdAt }).toEqual(liveRound)
      expect(liveRound.fixtures).toHaveLength(groupCount * 2)
      expect(new Set(liveRound.fixtures.flatMap((fixture) => [fixture.homePlayerId, fixture.awayPlayerId]))).toHaveLength(fieldSize)
      expect(liveRound.groups).toHaveLength(groupCount)
    }

    expect(liveRound?.groups?.every((group) => group.table.every((row) => row.played === 3))).toBe(true)
    const rankedGroups = liveRound!.groups!.map(rankedGroupRows)
    const expectedQualifierIds: string[] = []
    for (let groupIndex = 0; groupIndex < groupCount; groupIndex += 2) {
      const firstGroup = rankedGroups[groupIndex]
      const secondGroup = rankedGroups[groupIndex + 1]
      expectedQualifierIds.push(
        firstGroup[0].playerId,
        secondGroup[1].playerId,
        secondGroup[0].playerId,
        firstGroup[1].playerId,
      )
    }
    expect(liveRound?.advancingPlayerIds).toEqual(expectedQualifierIds)
    expect(liveRound?.eliminatedPlayerIds).toHaveLength(fieldSize - expectedQualifierIds.length)
    expect(liveRound?.bracket?.[0]?.fixtures.flatMap((fixture) => [fixture.homePlayerId, fixture.awayPlayerId])).toEqual(expectedQualifierIds)

    for (const [knockoutIndex, expected] of knockoutRounds.entries()) {
      const currentRound = 3 + knockoutIndex
      const currentRoom = { ...base, current_round: currentRound, live_state: liveRound }
      expect(nextMultiplayerRoundAvailable(currentRoom, players)).toBe(true)
      expect(nextMultiplayerRoundLabel(currentRoom)).toBe(expected.label)
      const authoritativeRound = buildAuthoritativeMultiplayerLiveRound(currentRoom, players)!
      liveRound = buildMultiplayerLiveRound(currentRoom, players)!
      expect({ ...authoritativeRound, createdAt: liveRound.createdAt }).toEqual(liveRound)
      expect(liveRound.label).toBe(expected.label)
      expect(liveRound.fixtures).toHaveLength(expected.fixtures)
      expect(liveRound.fixtures.every((fixture) =>
        fixture.homePlayerId !== fixture.awayPlayerId &&
        fixture.tieLeg == null &&
        !!fixture.winnerPlayerId,
      )).toBe(true)
      expect(liveRound.advancingPlayerIds).toHaveLength(expected.advancing)
    }

    expect(liveRound?.phase).toBe('finished')
    expect(liveRound?.tournamentComplete).toBe(true)
    expect(liveRound?.championPlayerId).toBe(liveRound?.advancingPlayerIds?.[0])
    expect(liveRound?.championName).toBeTruthy()
    expect(liveRound?.bracket?.map((round) => round.label)).toEqual(knockoutRounds.map((round) => round.label))
    expect(liveRound?.bracket?.some((round) => /terceiro|third/i.test(round.label))).toBe(false)
    expect(nextMultiplayerRoundAvailable({
      ...base,
      current_round: 3 + knockoutRounds.length,
      live_state: liveRound,
    }, players)).toBe(false)
  })

  it('spreads humans across World Cup groups before doubling them up', () => {
    const players = [
      ...Array.from({ length: 12 }, (_, i) => player(i + 1)),
      ...Array.from({ length: 36 }, (_, i) => player(i + 13, { is_cpu: true })),
    ]
    const liveRound = buildMultiplayerLiveRound(room({ competition: 'worldcup', league: 'selecoes', mode: 'worldcup', capacity: 48 }), players)
    const playerById = new Map(players.map((p) => [p.id, p]))
    expect(liveRound?.groups).toHaveLength(12)
    expect(liveRound?.groups?.every((group) =>
      group.playerIds.filter((id) => !playerById.get(id)?.is_cpu).length === 1,
    )).toBe(true)
  })

  it('uses humans as World Cup group seeds before filling empty seed slots with strong CPU squads', () => {
    const players = [
      player(1, { average: 70, xi: makeXi(70) }),
      ...Array.from({ length: 47 }, (_, i) => player(i + 2, { is_cpu: true, average: 90 - i, xi: makeXi(90 - i) })),
    ]
    const liveRound = buildMultiplayerLiveRound(room({ competition: 'worldcup', league: 'selecoes', mode: 'worldcup', capacity: 48 }), players)
    const playerById = new Map(players.map((p) => [p.id, p]))
    const firstRow = liveRound?.groups?.map((group) => group.playerIds[0]) ?? []
    expect(firstRow[0]).toBe('p1')
    expect(firstRow.slice(1).every((id) => playerById.get(id)?.is_cpu)).toBe(true)
    expect(firstRow.slice(1).every((id) => (playerById.get(id)?.average ?? 0) >= 79)).toBe(true)
  })

  it('preserves the shuffled CPU slot order inside each World Cup pot', () => {
    const players = [
      player(1, { average: 70, xi: makeXi(70) }),
      player(2, { is_cpu: true, average: 80, xi: makeXi(80) }),
      player(3, { is_cpu: true, average: 99, xi: makeXi(99) }),
      ...Array.from({ length: 45 }, (_, i) => player(i + 4, { is_cpu: true, average: 79 - i, xi: makeXi(79 - i) })),
    ]
    const liveRound = buildMultiplayerLiveRound(room({ competition: 'worldcup', league: 'selecoes', mode: 'worldcup', capacity: 48 }), players)

    expect(liveRound?.groups?.[1]?.playerIds[0]).toBe('p2')
    expect(liveRound?.groups?.[2]?.playerIds[0]).toBe('p3')
  })

  it('plays three World Cup group rounds before opening the round of 32', () => {
    const players = Array.from({ length: 48 }, (_, i) => player(i + 1))
    const base = room({ competition: 'worldcup', league: 'selecoes', mode: 'worldcup', capacity: 48 })
    const round1 = buildMultiplayerLiveRound(base, players)!
    const round2 = buildMultiplayerLiveRound({ ...base, current_round: 1, live_state: round1 }, players)!
    const round3 = buildMultiplayerLiveRound({ ...base, current_round: 2, live_state: round2 }, players)!
    for (const liveRound of [round1, round2, round3]) {
      const playedIds = liveRound.fixtures.flatMap((f) => [f.homePlayerId, f.awayPlayerId])
      expect(liveRound.fixtures).toHaveLength(24)
      expect(new Set(playedIds)).toHaveLength(48)
    }
    expect(round3.advancingPlayerIds).toHaveLength(32)
    expect(round3.bracket?.[0]?.label).toBe('16 avos')
    expect(round3.bracket?.[0]?.fixtures).toHaveLength(16)
    expect(shouldRenderMultiplayerBracket(round3, 'live', false)).toBe(false)
    expect(shouldRenderMultiplayerTables(round3, 'live', false)).toBe(true)
    expect(shouldRenderMultiplayerBracket(round3, 'live', true)).toBe(true)
    const hiddenGroupFinal = revealedMultiplayerLiveState(round3, 'live', false)
    expect(hiddenGroupFinal?.phase).toBe('groups')
    expect(hiddenGroupFinal?.advancingPlayerIds).toBeUndefined()
    expect(hiddenGroupFinal?.eliminatedPlayerIds).toBeUndefined()
    expect(hiddenGroupFinal?.bracket).toBeUndefined()
    expect(multiplayerVisibleBracketRounds(round3, false)).toEqual([])
    expect(multiplayerLiveStateBroadcastComplete(round3, (fixture) =>
      fixture.id === round3.fixtures[0].id
        ? multiplayerFixtureBroadcastDuration(fixture) - 1
        : multiplayerFixtureBroadcastDuration(fixture),
    )).toBe(false)
    expect(nextMultiplayerRoundLabel({ ...base, current_round: 3, live_state: round3 })).toBe('16 avos')
    expect(nextMultiplayerOpponent({ ...base, current_round: 0 }, players, 'p1')).toBeTruthy()
    expect(nextMultiplayerOpponent({ ...base, status: 'live', current_round: 3, live_state: round3 }, players, round3.advancingPlayerIds![0], { revealKnockout: false })).toBeNull()
    expect(nextMultiplayerOpponent({ ...base, status: 'ready', current_round: 3, live_state: round3 }, players, round3.advancingPlayerIds![0], { revealKnockout: true })?.id).toBe(round3.advancingPlayerIds![1])
    const firstKnockout = buildMultiplayerLiveRound({ ...base, current_round: 3, live_state: round3 }, players)!
    const groupByPlayer = new Map(round3.groups?.flatMap((group) => group.playerIds.map((id) => [id, group.id] as const)) ?? [])
    expect(firstKnockout.label).toBe('16 avos')
    expect(firstKnockout.phase).toBe('knockout')
    expect(firstKnockout.fixtures).toHaveLength(16)
    const rankedByGroup = new Map(round3.groups?.map((group) => [group.id, rankedGroupRows(group)] as const) ?? [])
    expect(firstKnockout.fixtures[0].homePlayerId).toBe(rankedByGroup.get('A')?.[1]?.playerId)
    expect(firstKnockout.fixtures[0].awayPlayerId).toBe(rankedByGroup.get('B')?.[1]?.playerId)
    const playersById = new Map(players.map((p) => [p.id, p]))
    const thirdGroups = (round3.groups ?? []).map((group) => {
      const row = rankedGroupRows(group)[2]
      return { groupId: group.id, row, player: playersById.get(row.playerId)! }
    }).sort((a, b) =>
      b.row.pts - a.row.pts ||
      (b.row.gf - b.row.ga) - (a.row.gf - a.row.ga) ||
      b.row.gf - a.row.gf ||
      a.player.slot_number - b.player.slot_number,
    ).slice(0, 8)
    const thirdKey = thirdGroups.map(({ groupId }) => groupId).sort().join('')
    const thirdAssignment = FIFA_2026_THIRD_PLACE_ASSIGNMENTS.get(thirdKey)
    expect(thirdAssignment).toBeTruthy()
    const targetToThirdGroup = new Map(FIFA_2026_THIRD_TARGETS.map((target, index) => [target, thirdAssignment?.[index]] as const))
    for (const [index, slot] of FIFA_2026_ROUND_OF_32_SLOTS.entries()) {
      if (!('awayThirdTarget' in slot)) continue
      expect(groupByPlayer.get(firstKnockout.fixtures[index].awayPlayerId)).toBe(targetToThirdGroup.get(slot.awayThirdTarget))
    }
    expect(firstKnockout.fixtures.every((f) => groupByPlayer.get(f.homePlayerId) !== groupByPlayer.get(f.awayPlayerId))).toBe(true)
    expect(firstKnockout.fixtures.every((f) => !!f.winnerPlayerId)).toBe(true)
    expect(firstKnockout.bracket?.some((r) => r.label === '16 avos' && r.fixtures.every((f) => f.homeGoals != null))).toBe(true)
    expect(firstKnockout.bracket?.some((r) => r.label === 'Oitavas')).toBe(true)
    expect(multiplayerVisibleBracketRounds(firstKnockout, false).map((r) => r.label)).toEqual(['16 avos'])
    expect(multiplayerVisibleBracketRounds(firstKnockout, true).map((r) => r.label)).toContain('Oitavas')
    expect(firstKnockout.advancingPlayerIds).toEqual(FIFA_2026_KNOCKOUT_WINNER_ORDER[32].map((index) => firstKnockout.fixtures[index].winnerPlayerId))
    const roundOf16 = buildMultiplayerLiveRound({ ...base, current_round: 4, live_state: firstKnockout }, players)!
    expect(roundOf16.label).toBe('Oitavas')
    expect(roundOf16.fixtures[0].homePlayerId).toBe(firstKnockout.fixtures[0].winnerPlayerId)
    expect(roundOf16.fixtures[0].awayPlayerId).toBe(firstKnockout.fixtures[2].winnerPlayerId)
  })

  it('hides a completed round-robin result until the live broadcast finishes', () => {
    const leagueFinal = {
      ...liveRoom().live_state!,
      phase: 'finished' as const,
      tournamentComplete: true,
      championPlayerId: 'p1',
      championName: 'Ana',
      table: [
        { playerId: 'p1', played: 38, w: 30, d: 5, l: 3, gf: 80, ga: 20, pts: 95 },
        { playerId: 'p2', played: 38, w: 28, d: 6, l: 4, gf: 75, ga: 24, pts: 90 },
      ],
    }

    const hiddenLeagueFinal = revealedMultiplayerLiveState(leagueFinal, 'live', false)
    expect(hiddenLeagueFinal).not.toBe(leagueFinal)
    expect(hiddenLeagueFinal?.phase).toBe('league')
    expect(hiddenLeagueFinal?.tournamentComplete).toBeUndefined()
    expect(hiddenLeagueFinal?.championPlayerId).toBeNull()
    expect(hiddenLeagueFinal?.championName).toBeNull()
    expect(hiddenLeagueFinal?.table).toBe(leagueFinal.table)
    expect(revealedMultiplayerLiveState(leagueFinal, 'live', true)).toBe(leagueFinal)
    expect(revealedMultiplayerLiveState(leagueFinal, 'finished', false)).toBe(leagueFinal)
  })

  it('keeps completed knockout state intact while its live broadcast runs', () => {
    const knockoutFinal = {
      ...liveRoom().live_state!,
      phase: 'finished' as const,
      tournamentComplete: true,
      championPlayerId: 'p1',
      championName: 'Ana',
      bracket: [{
        label: 'Final',
        fixtures: [{
          id: 'r1-m1',
          homePlayerId: 'p1',
          awayPlayerId: 'p2',
          homeName: 'Ana',
          awayName: 'Bia',
          homeGoals: 1,
          awayGoals: 0,
          winnerPlayerId: 'p1',
        }],
      }],
    }

    const revealedKnockoutFinal = revealedMultiplayerLiveState(knockoutFinal, 'live', false)
    expect(revealedKnockoutFinal).toBe(knockoutFinal)
    expect(revealedKnockoutFinal?.tournamentComplete).toBe(true)
    expect(revealedKnockoutFinal?.championPlayerId).toBe('p1')
    expect(revealedKnockoutFinal?.championName).toBe('Ana')
  })

  it('does not spoil extra time or penalties in the live bracket before the match reaches them', () => {
    expect(multiplayerLiveBracketNote({ duration: 120, note: 'prorrogacao', shootout: [] }, 59, false)).toBe(null)
    expect(multiplayerLiveBracketNote({ duration: 120, note: 'prorrogacao', shootout: [] }, 89, false)).toBe(null)
    expect(multiplayerLiveBracketNote({ duration: 120, note: 'prorrogacao', shootout: [] }, 90, false)).toBe(null)
    expect(multiplayerLiveBracketNote({ duration: 120, note: 'prorrogacao', shootout: [] }, 120, true)).toBe('prorrogacao')
    expect(multiplayerLiveBracketNote({ duration: 120, note: 'penaltis', shootout: [{ team: 'home', taker: 'A', scored: true }] }, 119, false)).toBe(null)
    expect(multiplayerLiveBracketNote({ duration: 120, note: 'penaltis', shootout: [{ team: 'home', taker: 'A', scored: true }] }, 120, false)).toBe('penaltis')
  })

  it('uses extra time and real shootouts for drawn World Cup knockout games', () => {
    const players = Array.from({ length: 48 }, (_, i) => player(i + 1))
    let drawnFixture = null as NonNullable<ReturnType<typeof buildMultiplayerLiveRound>>['fixtures'][number] | null
    for (let seed = 1; seed <= 120 && !drawnFixture; seed++) {
      const base = room({ competition: 'worldcup', league: 'selecoes', mode: 'worldcup', capacity: 48, seed })
      const round1 = buildMultiplayerLiveRound(base, players)!
      const round2 = buildMultiplayerLiveRound({ ...base, current_round: 1, live_state: round1 }, players)!
      const round3 = buildMultiplayerLiveRound({ ...base, current_round: 2, live_state: round2 }, players)!
      const firstKnockout = buildMultiplayerLiveRound({ ...base, current_round: 3, live_state: round3 }, players)!
      drawnFixture = firstKnockout.fixtures.find((f) => f.duration === 120) ?? null
    }
    expect(drawnFixture).toBeTruthy()
    expect(drawnFixture?.regularHomeGoals).toBe(drawnFixture?.regularAwayGoals)
    expect(drawnFixture?.events.every((e) => e.minute >= 1 && e.minute <= 120)).toBe(true)
    if (drawnFixture?.homeGoals === drawnFixture?.awayGoals) {
      expect(drawnFixture!.penaltyHomeGoals).not.toBeNull()
      expect(drawnFixture!.penaltyAwayGoals).not.toBeNull()
      expect(drawnFixture!.note).toBe('penaltis')
      expect(drawnFixture!.winnerPlayerId).toBeTruthy()
      expect(drawnFixture!.shootout?.length).toBeGreaterThan(0)
      expect(drawnFixture!.shootout?.every((kick) => kick.taker && (kick.team === 'home' || kick.team === 'away'))).toBe(true)
      expect(drawnFixture!.broadcastDuration).toBeGreaterThan(drawnFixture!.duration ?? 90)
    } else {
      expect(drawnFixture?.note).toBe('prorrogacao')
      expect((drawnFixture?.extraHomeGoals ?? 0) + (drawnFixture?.extraAwayGoals ?? 0)).toBeGreaterThan(0)
    }
  })

  it('counts resolved knockout games in the multiplayer headline record', () => {
    const liveState = {
      roundNumber: 4,
      label: 'Oitavas',
      createdAt: '2026-06-29T00:00:00.000Z',
      status: 'complete' as const,
      phase: 'knockout' as const,
      speed: 'normal' as const,
      fixtures: [],
      readyPlayerIds: [],
      groups: [{
        id: 'A',
        playerIds: ['p1', 'p2', 'p3', 'p4'],
        table: [
          { playerId: 'p1', played: 3, w: 2, d: 1, l: 0, gf: 5, ga: 2, pts: 7 },
          { playerId: 'p2', played: 3, w: 1, d: 1, l: 1, gf: 3, ga: 3, pts: 4 },
          { playerId: 'p3', played: 3, w: 1, d: 0, l: 2, gf: 2, ga: 4, pts: 3 },
          { playerId: 'p4', played: 3, w: 0, d: 2, l: 1, gf: 2, ga: 3, pts: 2 },
        ],
      }],
      bracket: [{
        label: 'Oitavas',
        fixtures: [{
          id: 'k1',
          homePlayerId: 'p1',
          awayPlayerId: 'p9',
          homeName: 'Jogador 1',
          awayName: 'Jogador 9',
          homeGoals: 1,
          awayGoals: 1,
          penaltyHomeGoals: 3,
          penaltyAwayGoals: 4,
          winnerPlayerId: 'p9',
          note: 'penaltis',
        }],
      }],
    }

    expect(multiplayerCampaignRecord(liveState, 'p1')).toMatchObject({
      played: 4,
      w: 2,
      d: 1,
      l: 1,
      gf: 6,
      ga: 3,
      pts: 7,
    })
  })

  it('sets tied scorer, assister, and best-squad owners on persisted result stats', () => {
    const players = [
      player(1, { average: 86 }),
      player(2, { average: 86 }),
      player(3, { average: 84 }),
    ]
    const stats = multiplayerResultStatsByPlayer(players, {
      table: players.map((entry) => ({
        playerId: entry.id, played: 2, w: 1, d: 1, l: 0, gf: 3, ga: 1, pts: 4,
      })),
      scorers: [
        { playerId: 'p1', goals: 5 },
        { playerId: 'p2', goals: 5 },
        { playerId: 'p3', goals: 4 },
      ],
      assists: [
        { playerId: 'p1', assists: 2 },
        { playerId: 'p1', assists: 1 },
        { playerId: 'p2', assists: 3 },
        { playerId: 'p3', assists: 3 },
      ],
    }, true)

    expect(stats.get('p1')).toMatchObject({ camp_assists: 3, top_scorer: true, top_assister: false, best_squad: true })
    expect(stats.get('p2')).toMatchObject({ camp_assists: 3, top_scorer: true, top_assister: true, best_squad: true })
    expect(stats.get('p3')).toMatchObject({ camp_assists: 3, top_scorer: false, top_assister: true, best_squad: false })
  })

  it('keeps persisted campaign and award stats null when source data is unavailable', () => {
    const stats = multiplayerResultStatsByPlayer([{ id: 'p1', average: null }], {}, false).get('p1')

    expect(stats).toEqual({
      wins: null,
      draws: null,
      losses: null,
      gf: null,
      ga: null,
      camp_pts: null,
      camp_max_pts: null,
      camp_assists: null,
      top_scorer: null,
      top_assister: null,
      best_squad: null,
    })
  })

  it('simulates the rest of the World Cup when all humans are eliminated', () => {
    let completeRound = null as NonNullable<ReturnType<typeof buildMultiplayerLiveRound>> | null
    let priorRound = null as NonNullable<ReturnType<typeof buildMultiplayerLiveRound>> | null
    let baseRoom = room()
    let players: MultiplayerPlayer[] = []
    for (let seed = 1; seed <= 200 && !completeRound; seed++) {
      baseRoom = room({ competition: 'worldcup', league: 'selecoes', mode: 'worldcup', capacity: 48, seed })
      players = [
        player(1, { average: 20, xi: makeXi(20) }),
        ...Array.from({ length: 47 }, (_, i) => player(i + 2, { is_cpu: true, average: 99, xi: makeXi(99) })),
      ]
      const round1 = buildMultiplayerLiveRound(baseRoom, players)!
      const round2 = buildMultiplayerLiveRound({ ...baseRoom, current_round: 1, live_state: round1 }, players)!
      const round3 = buildMultiplayerLiveRound({ ...baseRoom, current_round: 2, live_state: round2 }, players)!
      if (round3.allHumansEliminated) {
        completeRound = round3
        priorRound = round2
      }
    }
    expect(completeRound?.tournamentComplete).toBe(true)
    expect(completeRound?.championName).toBeTruthy()
    expect(completeRound?.humanEliminationLabel).toBe('groups')
    expect(completeRound?.eliminationLabels?.p1).toBe('groups')
    expect(completeRound?.bracket?.some((round) => round.simulated)).toBe(true)
    expect(nextMultiplayerRoundAvailable({ ...baseRoom, current_round: 3, live_state: completeRound }, players)).toBe(false)

    // The stored scorers include the simulated remainder, so the state carries the pre-round
    // accumulation and the mid-broadcast reveal never leaks the simulated goals or assists early.
    expect(completeRound?.previousScorers).toEqual(priorRound?.scorers ?? [])
    expect(completeRound?.previousAssists).toEqual(priorRound?.assists ?? [])
    const withCurrentRound = addFixtureGoals(scorerTotals(priorRound?.scorers), completeRound!.fixtures)
    const withCurrentRoundAssists = addFixtureAssists(assistTotals(priorRound?.assists), completeRound!.fixtures)
    const finalGoals = [...scorerTotals(completeRound?.scorers).values()].reduce((sum, goals) => sum + goals, 0)
    const finalAssists = [...assistTotals(completeRound?.assists).values()].reduce((sum, assists) => sum + assists, 0)
    expect(finalGoals).toBeGreaterThan([...withCurrentRound.values()].reduce((sum, goals) => sum + goals, 0))
    expect(finalAssists).toBeGreaterThan([...withCurrentRoundAssists.values()].reduce((sum, assists) => sum + assists, 0))
    const midClock = 30
    const revealedMid = revealedMultiplayerScorers(completeRound, midClock)!
    const expectedMid = addFixtureGoals(scorerTotals(priorRound?.scorers), completeRound!.fixtures, midClock)
    expect(revealedMid.length).toBeGreaterThan(0)
    for (const row of revealedMid) {
      expect(row.goals).toBe(expectedMid.get(scorerKey(row)))
    }
    expect(revealedMultiplayerScorers(completeRound, 10_000)).toBe(completeRound?.scorers)
    const revealedMidAssists = revealedMultiplayerAssists(completeRound, midClock)!
    const expectedMidAssists = addFixtureAssists(assistTotals(priorRound?.assists), completeRound!.fixtures, midClock)
    for (const row of revealedMidAssists) {
      expect(row.assists).toBe(expectedMidAssists.get(assistKey(row)))
    }
    expect(revealedMultiplayerAssists(completeRound, 10_000)).toBe(completeRound?.assists)
  })

  it('drives the live round speed from the host-owned room setting on every kickoff path', () => {
    const fn = readFileSync(join(process.cwd(), 'supabase/functions/multiplayer-room/index.ts'), 'utf8')

    // settings.roundSpeed is the source of truth; rooms from before the setting fall back to the
    // previous round's broadcast speed and then 'normal' (round 0 has no live_state yet).
    expect(fn).toContain('function roomRoundSpeed(room: Row)')
    expect(fn).toContain("return roomRoundSpeed(room) ?? (record(room.live_state).speed === 'fast' ? 'fast' : 'normal')")

    // Server-driven auto-advance reads the room setting (round 0 included) instead of only the
    // previous live_state, which was null on round 0 and forced 'normal'.
    const autoBlock = fn.slice(fn.indexOf('async function autoAdvanceExpiredRound'), fn.indexOf('async function setRoundSpeed'))
    expect(autoBlock).toContain('const speed = effectiveRoundSpeed(room)')
    expect(autoBlock).not.toContain("record(room.live_state).speed === 'fast'")

    // Only the host can change the room speed, and the write merges into settings under the
    // updated_at guard so concurrent fields (simulationClaim, memberRoom, ...) survive.
    const setBlock = fn.slice(fn.indexOf('async function setRoundSpeed'), fn.indexOf('async function startLiveRound'))
    expect(setBlock).toContain("if (isQueueRoom(room) || room.host_player_id !== playerId) throw new Error('host-only')")
    expect(setBlock).toContain('{ ...roomSettings(room), roundSpeed: speed }')
    expect(setBlock).toContain(".eq('updated_at', String(room.updated_at))")
    expect(fn).toContain("if (action === 'set_speed')")

    // Manual start: the host's explicit request value wins (and is recorded on the room via the
    // kickoff), while a non-host auto-start after the deadline can never impose its client speed.
    const startBlock = fn.slice(fn.indexOf('async function startLiveRound'), fn.indexOf('async function markLiveReady'))
    expect(startBlock).toContain('const speed = isHost ? (submittedSpeed ?? effectiveRoundSpeed(room)) : effectiveRoundSpeed(room)')

    // Every simulated kickoff persists the effective speed back onto settings.roundSpeed.
    const advanceBlock = fn.slice(fn.indexOf('async function advanceLiveRound'), fn.indexOf('async function autoAdvanceExpiredRound'))
    expect(advanceBlock).toContain('roundSpeed: speed,')
  })

  it('persists human-only multiplayer tournament results from complete live states', () => {
    const fn = readFileSync(join(process.cwd(), 'supabase/functions/multiplayer-room/index.ts'), 'utf8')
    const resultRows = readFileSync(join(process.cwd(), 'supabase/functions/_shared/multiplayerResultRows.ts'), 'utf8')
    const rankingPointsMigration = readFileSync(join(process.cwd(), 'supabase/migrations/0078_multiplayer_ranking_points_notice.sql'), 'utf8')
    const seasonPointsMigration = readFileSync(join(process.cwd(), 'supabase/migrations/0086_multiplayer_season_points_notice.sql'), 'utf8')

    expect(fn).toContain('function persistMultiplayerResults')
    expect(fn).toContain(".from('multiplayer_results')")
    expect(fn).toContain("upsert(rows, { onConflict: 'room_id,user_id', ignoreDuplicates: true })")
    expect(fn).toContain('p.is_cpu !== true')
    expect(resultRows).toContain('human_count: humans.length')
    expect(resultRows).toContain('multiplayerResultStatsByPlayer(')
    expect(resultRows).toContain('...statsByPlayer.get(playerId)')
    expect(fn).toContain("'camp_assists',")
    expect(fn).toContain("error.code === 'PGRST204' || error.code === '42703'")
    expect(fn).toContain('for (const column of campaignColumns) delete legacyRow[column]')
    expect(fn).toContain("upsert(legacyRows, { onConflict: 'room_id,user_id', ignoreDuplicates: true })")
    expect(fn).toContain("admin.rpc('multiplayer_ranking_totals_for_users_at', { user_ids: userIds, season_at: seasonAt })")
    expect(resultRows).toContain('season_started_at: seasonStartedAt')
    expect(fn).toContain('pointsByUser.set(userId, (totalsAfter.get(userId) ?? 0) - (totalsBefore.get(userId) ?? 0))')
    expect(fn).toContain('rankingPointsByPlayerId[playerId] = pointsByUser.get(userId) ?? 0')
    expect(fn).toContain('live_state: { ...currentLiveState, rankingPointsByPlayerId }')
    expect(fn).toContain("console.error('multiplayer-ranking-points-before-failed', error)")
    expect(fn).toContain("console.error('multiplayer-ranking-points-after-failed', error)")
    expect(rankingPointsMigration).toContain('create or replace function public.multiplayer_ranking_totals_for_users(user_ids uuid[])')
    expect(rankingPointsMigration).toContain("public.multiplayer_overall_ranking_rows('all')")
    expect(rankingPointsMigration).not.toContain('left join lateral')
    expect(rankingPointsMigration).toContain('grant execute on function public.multiplayer_ranking_totals_for_users(uuid[]) to service_role')
    expect(rankingPointsMigration).toContain('revoke all on function public.multiplayer_ranking_totals_for_users(uuid[]) from public')
    expect(seasonPointsMigration).toContain('create or replace function public.multiplayer_season_ranking_rows()')
    expect(seasonPointsMigration).toContain('cross join lateral public.multiplayer_decay_portfolio(')
    expect(seasonPointsMigration).toContain('create or replace function public.multiplayer_season_ranking(')
    expect(seasonPointsMigration).toContain('left join public.multiplayer_season_ranking_rows() as current_total')
    expect(seasonPointsMigration).not.toContain('multiplayer_overall_ranking_rows')
    expect(readFileSync(join(process.cwd(), 'supabase/functions/_shared/multiplayerLiveRound.ts'), 'utf8')).toContain('maybeCompleteRoundRobinLiveState')
    expect(fn).toContain('simulateLiveRound(LIVE_ROUND_ENGINE')
    const kickoffBlock = fn.slice(fn.indexOf('async function advanceLiveRound'), fn.indexOf('async function autoAdvanceExpiredRound'))
    expect(kickoffBlock).not.toContain('persistMultiplayerResultsSafely')
    expect(fn).toContain('persistMultiplayerResultsSafely(admin, currentRoom, players, mergedState)')
    expect(fn).toContain('persistMultiplayerResultsSafely(admin, mergedRoom, players, mergedState)')
  })

  it('keeps spectator snapshot and chat reads code-only without opening player mutations', () => {
    const fn = readFileSync(join(process.cwd(), 'supabase/functions/multiplayer-room/index.ts'), 'utf8')
    const roomSession = readFileSync(join(process.cwd(), 'supabase/functions/_shared/multiplayerRoomSession.ts'), 'utf8')
    const spectatorBlock = fn.slice(fn.indexOf('async function spectatorSnapshot'), fn.indexOf('async function snapshotIncludingPlayer'))
    const unchangedReturnIndex = spectatorBlock.indexOf('unchanged: true,')
    const cleanupIndex = spectatorBlock.indexOf('await settleAdminRoomSession')
    const getRoomBlock = fn.slice(fn.indexOf("if (action === 'get_room')"), fn.indexOf("if (action === 'create_room')"))
    const listChatBlock = fn.slice(fn.indexOf('async function listChat'), fn.indexOf('async function sendChat'))
    const sendChatBlock = fn.slice(fn.indexOf('async function sendChat'), fn.indexOf('async function leaveRoom'))

    expect(fn).toContain('async function spectatorSnapshot')
    // Unchanged spectator polls must return before presence cleanup; reversing this caused a
    // presence storm that converted active players to CPUs under production polling load.
    expect(unchangedReturnIndex).toBeGreaterThan(-1)
    expect(cleanupIndex).toBeGreaterThan(unchangedReturnIndex)
    expect(getRoomBlock).toContain('cleanSnapshotVersion(body.snapshotVersion),')
    expect(getRoomBlock).toContain('text(body.playerId),')
    expect(listChatBlock).toContain("if (!code) throw new Error('invalid-code')")
    expect(listChatBlock).toContain('if (playerId || playerToken)')
    expect(listChatBlock).toContain("throw new Error('invalid-session')")
    expect(listChatBlock).toContain('const session = await loadAdminRoomSession(admin, code, {')
    expect(listChatBlock).toContain('authUserId: text(body._authUserId) ?? undefined')
    expect(roomSession).toContain("String(candidate.guest_token_hash ?? '') === guestTokenHash")
    expect(roomSession).toContain("throw new Error('session-owner-mismatch')")
    expect(listChatBlock).not.toContain("if (!code || !playerId || !playerToken) throw new Error('invalid-session')")
    expect(sendChatBlock).toContain("if (!code || !playerId || !playerToken) throw new Error('invalid-session')")
  })

  it('keeps account-level chat bans admin-only and stores raw moderation evidence', () => {
    const fn = readFileSync(join(process.cwd(), 'supabase/functions/multiplayer-room/index.ts'), 'utf8')
    const chatBan = readFileSync(join(process.cwd(), 'supabase/functions/_shared/chatBan.ts'), 'utf8')
    const writeMigration = readFileSync(join(process.cwd(), 'supabase/migrations/0100_multiplayer_write_rpcs.sql'), 'utf8')
    const adminChatBanBlock = fn.slice(fn.indexOf('async function adminChatBan'), fn.indexOf('async function listChat'))
    const sendChatBlock = fn.slice(fn.indexOf('async function sendChat'), fn.indexOf('async function leaveRoom'))

    expect(adminChatBanBlock).toContain("if (!isAdminUser(user)) throw new Error('forbidden')")
    expect(fn).toContain("return isAdminEmail(user.email, Deno.env.get('ADMIN_EMAIL') ?? DEFAULT_ADMIN_EMAIL)")
    expect(adminChatBanBlock).toContain('return updateChatBan(admin, {')
    expect(chatBan).toContain("from('multiplayer_chat_bans').upsert")
    expect(chatBan).toContain("from('multiplayer_chat_bans').delete()")
    expect(writeMigration).toContain("raise exception 'chat_banned'")
    expect(writeMigration).toContain("raise exception 'chat_banned:%', v_banned_until")
    expect(sendChatBlock).toContain('p_body: cleanChatBody(body.body)')
    expect(sendChatBlock).toContain('sendMultiplayerChat(multiplayerWriteRpcAdapter(admin), {')
    expect(sendChatBlock).not.toContain('maskProfanity')
  })

  it('keeps legacy full chat history while cursor-aware clients receive ordered deltas', () => {
    const fn = readFileSync(join(process.cwd(), 'supabase/functions/multiplayer-room/index.ts'), 'utf8')
    const client = readFileSync(join(process.cwd(), 'src/multiplayerClient.ts'), 'utf8')
    const screen = readFileSync(join(process.cwd(), 'src/screens/Multiplayer.tsx'), 'utf8')
    const migration = readFileSync(join(process.cwd(), 'supabase/migrations/0017_multiplayer_chat_messages.sql'), 'utf8')
    const writeMigration = readFileSync(join(process.cwd(), 'supabase/migrations/0100_multiplayer_write_rpcs.sql'), 'utf8')
    const listChatBlock = fn.slice(fn.indexOf('async function listChat'), fn.indexOf('async function sendChat'))

    // Message ids are random UUIDs, so the cursor is the total chronological ordering pair
    // (created_at, id), not the id alone. The legacy no-cursor branch stays byte-for-byte shaped
    // as `{ messages }`, while the optional branch advertises and paginates deltas.
    expect(migration).toContain('id uuid primary key default gen_random_uuid()')
    expect(writeMigration).toContain('on public.multiplayer_chat_messages (room_id, created_at, id)')
    expect(writeMigration).toContain('drop index if exists public.multiplayer_chat_messages_room_created_idx')
    expect(fn).toContain('function cleanChatCursor')
    expect(listChatBlock).toContain('.or(`created_at.gt.${cursor.createdAt},and(created_at.eq.${cursor.createdAt},id.gt.${cursor.id})`)')
    expect(listChatBlock).toContain(".order('created_at', { ascending: true })")
    expect(listChatBlock).toContain(".order('id', { ascending: true })")
    expect(listChatBlock).toContain('chatDelta: true')
    expect(listChatBlock).toContain('chatHasMore: messages.length === CHAT_HISTORY_LIMIT')
    expect(listChatBlock).toContain("return { messages: await shapeChatMessages((Array.isArray(data) ? data : []).reverse()) }")
    expect(client).toContain('chatCursor?: MultiplayerChatCursor')
    expect(client).toContain('...(chatCursor ? { chatCursor } : {})')
    expect(client).toContain('handlers.onChat(messages, requestIncoming)')
    expect(screen).toContain('onChat: (messages, incoming) => appendChatMessages(connectionRoomId, messages, incoming)')
  })

  it('returns only public-room summary fields consumed by the lobby board', () => {
    const fn = readFileSync(join(process.cwd(), 'supabase/functions/multiplayer-room/index.ts'), 'utf8')
    const multiplayer = readFileSync(join(process.cwd(), 'src/multiplayer.ts'), 'utf8')
    const cronMigration = readFileSync(join(process.cwd(), 'supabase/migrations/0101_multiplayer_cron_prune.sql'), 'utf8')
    const listBlock = fn.slice(fn.indexOf('async function listPublic'), fn.indexOf('async function listMyRooms'))
    const summaryTypeBlock = multiplayer.slice(multiplayer.indexOf('export interface MultiplayerRoomSummary'), multiplayer.indexOf('export interface MultiplayerSession'))

    expect(listBlock).toContain('listPublicMultiplayerRooms(')
    expect(listBlock).not.toContain("from('multiplayer_rooms')")
    for (const field of ["'id'", "'code'", "'competition'", "'capacity'", "'status'", "'lobbyReadyAt'", "'updated_at'"]) {
      expect(cronMigration).toContain(field)
    }
    for (const field of ["'humanCount'", "'onlineHumans'", "'memberRoom'", "'hostName'", "'hostIsMember'", "'hostIsAdmin'"]) {
      expect(cronMigration).toContain(field)
    }
    expect(cronMigration).not.toContain("'confirmedHumans'")
    expect(cronMigration).not.toContain("'cpuCount'")
    expect(summaryTypeBlock).not.toContain('room: MultiplayerRoom')
    for (const field of ['id: string', 'code: string', 'competition: MultiplayerCompetition', 'capacity: number', 'status: MultiplayerRoomStatus', 'settings: { lobbyReadyAt: string | null; stars?: boolean; encyclopedia?: boolean; dailyChallenge?: MultiplayerDailyChallenge | null }', 'updated_at: string']) {
      expect(summaryTypeBlock).toContain(field)
    }
  })

  it('serves list_public and spectator chat reads before the user auth gate, behind the spectator rate limit', () => {
    const fn = readFileSync(join(process.cwd(), 'supabase/functions/multiplayer-room/index.ts'), 'utf8')
    const serveStart = fn.indexOf('Deno.serve(')
    expect(serveStart).toBeGreaterThan(-1)
    const authGate = fn.indexOf('const actor = await requireUser(req)', serveStart)
    const getRoomDispatch = fn.indexOf("if (action === 'get_room')", serveStart)
    const listPublicDispatch = fn.indexOf("if (action === 'list_public')", serveStart)
    const spectatorChatDispatch = fn.indexOf("if (action === 'list_chat' && !text(body.playerId) && !text(body.playerToken))", serveStart)
    expect(authGate).toBeGreaterThan(-1)
    // Logged-out visitors browse public rooms (acquisition funnel) and spectate without a JWT.
    expect(getRoomDispatch).toBeGreaterThan(-1)
    expect(getRoomDispatch).toBeLessThan(authGate)
    expect(listPublicDispatch).toBeGreaterThan(-1)
    expect(listPublicDispatch).toBeLessThan(authGate)
    expect(spectatorChatDispatch).toBeGreaterThan(-1)
    expect(spectatorChatDispatch).toBeLessThan(authGate)
    // Every anonymous read path keeps the spectator rate limit (per-IP with a verified per-user
    // fallback for shared/CGNAT addresses).
    const rateLimitGuard = "if (!await spectatorRequestAllowed(req)) return respond({ ok: false, error: 'rate-limit' }, 429)"
    for (const dispatch of [getRoomDispatch, listPublicDispatch, spectatorChatDispatch]) {
      expect(fn.slice(dispatch, authGate)).toContain(rateLimitGuard)
    }
    const publicBlock = fn.slice(getRoomDispatch, authGate)
    // Writes and session-backed actions stay behind requireUser.
    for (const gated of ['create_room', 'join_room', 'start_draft', 'confirm_draft', 'send_chat', 'leave_room', 'heartbeat']) {
      expect(publicBlock).not.toContain(`'${gated}'`)
    }
  })

  it('lists only the authenticated caller active rooms after the user auth gate', () => {
    const fn = readFileSync(join(process.cwd(), 'supabase/functions/multiplayer-room/index.ts'), 'utf8')
    const serveStart = fn.indexOf('Deno.serve(')
    const authGate = fn.indexOf('const actor = await requireUser(req)', serveStart)
    const dispatch = fn.indexOf("if (action === 'list_my_rooms')", serveStart)
    const listBlock = fn.slice(fn.indexOf('async function listMyRooms'), fn.indexOf('async function createRoom'))
    const shapedRooms = listBlock.slice(listBlock.indexOf('const myRooms ='), listBlock.indexOf('return { myRooms }'))

    expect(fn.match(/action === 'list_my_rooms'/g)).toHaveLength(1)
    expect(dispatch).toBeGreaterThan(authGate)
    expect(fn.slice(serveStart, authGate)).not.toContain("action === 'list_my_rooms'")
    expect(fn.slice(dispatch, dispatch + 160)).toContain('listMyRooms(admin, actor)')
    expect(listBlock).toContain(".select('id,room_id')")
    expect(listBlock).toContain(".eq('auth_user_id', user.id)")
    expect(listBlock).toContain(".eq('is_cpu', false)")
    expect(listBlock).toContain(".neq('draft_status', 'left')")
    expect(listBlock).toContain(".select('id,code,competition,capacity,status,creator_auth_user_id,updated_at')")
    expect(listBlock).toContain(".neq('status', 'finished')")
    expect(listBlock).toContain(".gte('updated_at', abandonedRoomCutoff())")
    expect(listBlock).not.toContain('guest_token_hash')
    expect(shapedRooms).toContain("role: text(room.creator_auth_user_id) === user.id ? 'host' as const : 'guest' as const")
    for (const field of ['code:', 'competition:', 'capacity:', 'status:', 'role:', 'playerId:', 'updatedAt:']) {
      expect(shapedRooms).toContain(field)
    }
    expect(shapedRooms).toContain('.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))')
  })

  it('excludes abandoned rooms from seat limits and finishes them during pruning', () => {
    const fn = readFileSync(join(process.cwd(), 'supabase/functions/multiplayer-room/index.ts'), 'utf8')
    const cronMigration = readFileSync(join(process.cwd(), 'supabase/migrations/0101_multiplayer_cron_prune.sql'), 'utf8')
    const pruneBlock = cronMigration.slice(
      cronMigration.indexOf('create or replace function public.prune_multiplayer_rooms'),
      cronMigration.indexOf("select cron.schedule(\n  'reconcile-stale-public-multiplayer-rooms'"),
    )
    const createLimitBlock = fn.slice(fn.indexOf('async function assertCanCreateRoom'), fn.indexOf('async function assertCanJoinRoom'))
    const joinLimitBlock = fn.slice(fn.indexOf('async function assertCanJoinRoom'), fn.indexOf('function humanPlayers'))

    expect(fn).toContain("const ABANDONED_ROOM_MS = durationEnv('MULTIPLAYER_ABANDONED_ROOM_MS', 6 * 60 * 60 * 1000)")
    expect(fn).toContain('function abandonedRoomCutoff(): string {')
    expect(fn).toContain('return new Date(Date.now() - ABANDONED_ROOM_MS).toISOString()')
    expect(createLimitBlock).toContain(".neq('status', 'finished')\n      .gte('updated_at', abandonedRoomCutoff())")
    expect(createLimitBlock).toContain("throw new Error('create-limit-active')")
    expect(joinLimitBlock).toContain(".neq('status', 'finished')\n      .gte('updated_at', abandonedRoomCutoff())")
    expect(joinLimitBlock).toContain("throw new Error('join-limit-active')")
    expect(fn).not.toContain('pruneOldMultiplayerRooms')
    expect(pruneBlock).toContain("room.status in ('lobby', 'drafting', 'ready', 'live')")
    expect(pruneBlock).toContain("room.updated_at < p_now - interval '6 hours'")
    expect(pruneBlock).toContain('limit 100')
    expect(pruneBlock).toContain("set status = 'finished',")
    expect(pruneBlock).toContain("settings = '{}'::jsonb")
    expect(pruneBlock).toContain("room.updated_at < p_now - interval '5 minutes'")
    expect(pruneBlock).toContain('delete from public.multiplayer_rooms room')
    expect(cronMigration).toContain("'*/15 * * * *'")
  })

  it('allows only authenticated abandon requests to recover a seat without a player session', () => {
    const fn = readFileSync(join(process.cwd(), 'supabase/functions/multiplayer-room/index.ts'), 'utf8')
    const roomSession = readFileSync(join(process.cwd(), 'supabase/functions/_shared/multiplayerRoomSession.ts'), 'utf8')
    const leaveBlock = fn.slice(fn.indexOf('async function leaveRoom'), fn.indexOf('async function heartbeat'))
    const serveStart = fn.indexOf('Deno.serve(')
    const authGate = fn.indexOf('const actor = await requireUser(req)', serveStart)
    const leaveDispatch = fn.indexOf("if (action === 'leave_room')", serveStart)

    expect(leaveDispatch).toBeGreaterThan(authGate)
    expect(fn.slice(leaveDispatch, leaveDispatch + 240)).toContain('leaveRoom(admin, body, actor)')
    expect(leaveBlock).toContain('const hasSession = !!playerId && !!playerToken')
    expect(leaveBlock).toContain("if (!code || (!hasSession && (!abandon || !user))) throw new Error('invalid-session')")
    expect(leaveBlock).not.toContain("if (!code || !playerId || !playerToken) throw new Error('invalid-session')")
    expect(leaveBlock).toContain('if (hasSession) {')
    expect(leaveBlock).toContain('player = await resolveRoomSessionPlayer(session, {')
    expect(leaveBlock).toContain('authUserId: text(body._authUserId) ?? undefined')
    expect(leaveBlock).toContain('const existing = activeRoomSessionPlayer(session.players, user.id)')
    expect(roomSession).toContain("player.draft_status !== 'left'")
    expect(roomSession).toContain('text(player.auth_user_id) === authUserId')
    expect(leaveBlock).toContain("if (!abandon) {")
    expect(leaveBlock).toContain("await convertHumanSeatToCpuOrLeft(admin, room, player, now, 'leave-race-lost')")
    expect(leaveBlock).toContain("if (room.status === 'drafting') await syncDraftReady(admin, String(room.id), now)")
    expect(leaveBlock).toContain('await reconcileRoomPresence(admin, room)')
  })

  it('only redacts lineups while drafting so every XI is public once the room is ready, live or finished', () => {
    const fn = readFileSync(join(process.cwd(), 'supabase/functions/multiplayer-room/index.ts'), 'utf8')
    // Draft anti-cheat: while drafting, only the viewer keeps their own xi/average. The xi and
    // average wipe is scoped to the drafting window (draft_ops stripping is not — see the
    // draft-ops-lock test).
    const redactBlock = fn.slice(fn.indexOf('function redactDraftSnapshot'), fn.indexOf('function redactSpectatorSnapshot'))
    expect(redactBlock).toContain("const drafting = snapshot.room.status === 'drafting'")
    expect(redactBlock).toContain('if (drafting) {')
    expect(redactBlock).toContain('redacted.xi = null')
    expect(redactBlock).toContain('redacted.average = null')
    // Spectator/get_room path shares the same viewer-aware redaction (v1 parity after the draft).
    expect(fn).toContain('return redactDraftSnapshot(snapshot, null)')
    // The old spectator redaction stripped xi for every status; it must not come back.
    expect(fn).not.toContain('players: snapshot.players.map((player) => ({ ...player, xi: null }))')
  })

  it('auto-advances an expired ready room on the first request that touches it', () => {
    const fn = readFileSync(join(process.cwd(), 'supabase/functions/multiplayer-room/index.ts'), 'utf8')
    const roomSession = readFileSync(join(process.cwd(), 'supabase/functions/_shared/multiplayerRoomSession.ts'), 'utf8')
    expect(fn).toContain('async function advanceLiveRound(')
    expect(fn).toContain('async function autoAdvanceExpiredRound(')
    // get_room polling reaches the session settle path, which kicks expired ready rooms off.
    expect(fn).toContain('room: await autoAdvanceExpiredRound(admin, room)')
    expect(roomSession).toContain("if (status === 'ready' && options.autoAdvanceExpiredRound)")
    // The snapshot-version fast path must not skip the kickoff when the deadline expired.
    expect(roomSession).toContain("if (status === 'ready') {")
    expect(roomSession).toContain('return roundStartExpired(snapshot.room, now, options.roundStartTimeoutMs')
    // Live rooms skip the full path while the projected broadcast timer is active, and after it
    // while the ready merge has no seat to add. A malformed timer takes the full path.
    expect(roomSession).toContain('const broadcastExpired = liveBroadcastExpired(snapshot.room, options)')
    expect(roomSession).toContain('if (broadcastExpired == null) return true')
    expect(roomSession).toContain('return broadcastExpired && liveReadyMergeHasWork(snapshot.room, players, { ...options, now })')
    expect(fn).toContain('live_created_at:live_state->>createdAt,live_speed:live_state->>speed')
    // The lean timer counts the round's own length and stoppage time, as numbers (-> keeps the JSON type).
    expect(fn).toContain('live_duration:live_state->duration,live_hold:live_state->holdMs')
    expect(roomSession).toContain('{ speed: projectedSpeed, duration: room.live_duration, holdMs: room.live_hold }')
    expect(fn).toContain('live_ready:live_state->readyPlayerIds,live_advancing:live_state->advancingPlayerIds,live_eliminated:live_state->eliminatedPlayerIds,live_complete:live_state->tournamentComplete,live_champion:live_state->>championPlayerId')
    // A seated player kickoff still credits presence and honours the host/deadline gate.
    expect(fn).toContain('await advanceLiveRound(admin, code, room, speed, playerId)')
    expect(fn).toContain("if (!isHost && !autoStartAllowed) throw new Error('host-only')")
    // Fast critical polling needs headroom in the public spectator rate limit.
    expect(fn).toContain('PUBLIC_SPECTATOR_REQUESTS_PER_MINUTE = 300')
  })

  it('validates and fail-open heals full live snapshots before returning them', () => {
    const fn = readFileSync(join(process.cwd(), 'supabase/functions/multiplayer-room/index.ts'), 'utf8')
    const hardenBlock = fn.slice(fn.indexOf('function hardenFullSnapshot'), fn.indexOf('function assertRoomSize'))
    const getSnapshotBlock = fn.slice(fn.indexOf('async function getSnapshot'), fn.indexOf('async function getSnapshotVersion'))

    expect(getSnapshotBlock).toContain('return hardenFullSnapshot(snapshot)')
    expect(hardenBlock).toContain("if (text(room.status) !== 'live') return snapshot")
    expect(hardenBlock).toContain('roundNumber === currentRound')
    expect(hardenBlock).toContain('fixtures.length > 0')
    expect(hardenBlock).toContain('Number.isFinite(createdAtMs)')
    expect(hardenBlock).toContain("console.error('[multiplayer-room] invalid-live-snapshot', {")
    expect(hardenBlock).toContain('roomId:')
    expect(hardenBlock).toContain('snapshotVersion: multiplayerSnapshotVersion(snapshot)')
    expect(hardenBlock).toContain('if (roundMatches && hasFixtures && !hasValidCreatedAt)')
    expect(hardenBlock).toContain('const updatedAt = text(room.updated_at)')
    expect(hardenBlock).toContain('room.live_state = { ...liveState, createdAt: updatedAt }')
    expect(hardenBlock).not.toContain('throw new Error')
  })

  it('fails open when the replay pool is missing at confirm and freezes the reroll budget at seat claim', () => {
    const fn = readFileSync(join(process.cwd(), 'supabase/functions/multiplayer-room/index.ts'), 'utf8')
    const confirmBlock = fn.slice(fn.indexOf('async function confirmDraft'), fn.indexOf('const LIVE_ROUND_ENGINE'))
    // Anticheat is fail-open by policy: a missing multi-* pool must not strand the room — a
    // structurally valid XI is accepted with a loud alarm log while the pool is gone.
    expect(confirmBlock).toContain("console.error('[multiplayer-room] pool-unavailable fail-open'")
    // The check both room runtimes share (_shared/multiplayerConfirmDraft.ts): the confirm's XI,
    // else the seat's own, cleaned.
    const check = readFileSync(join(process.cwd(), 'supabase/functions/_shared/multiplayerConfirmDraft.ts'), 'utf8')
    expect(confirmBlock).toContain('xi: body.xi,')
    expect(confirmBlock).toContain('savedXi: player.xi,')
    expect(check).toContain('const fallbackXi = () => safeXI(claim.xi) ?? safeXI(claim.savedXi)')
    expect(confirmBlock).not.toContain("throw new Error('draft-verifier-unavailable')")
    // Trace verification still runs whenever the pool is available.
    expect(confirmBlock).toContain('checkConfirmDraft(CONFIRM_DRAFT_ENGINE, room, player, {')
    expect(check).toContain('engine.verifyMultiplayerDraftTrace(room, player, claim.trace, claim.xi, paidEntitled, pool, claim.storedOps)')
    expect(confirmBlock).toContain('invalid-confirm-xi')
    // The reroll budget follows the membership frozen on the seat (multiplayer_players.is_member),
    // not the live profile: a membership expiring mid-draft must not fail the confirm.
    expect(confirmBlock).toContain('const paidEntitled = player.is_member === true')
    expect(confirmBlock).not.toContain("from('profiles')")
    expect(confirmBlock).not.toContain('paid_until')
    // startDraft keeps the pool as a hard data dependency (CPU squads come from it) but alarms.
    const startBlock = fn.slice(fn.indexOf('async function startDraft'), fn.indexOf('async function updateProgress'))
    expect(startBlock).toContain("console.error('[multiplayer-room] pool-unavailable start-draft blocked'")
    expect(startBlock).toContain("throw new Error('draft-verifier-unavailable')")
  })

  it('runs daily Arena rooms as queue rooms without a host, like the Weekend League', () => {
    const fn = readFileSync(join(process.cwd(), 'supabase/functions/multiplayer-room/index.ts'), 'utf8')
    const startBlock = fn.slice(fn.indexOf('async function startDraft'), fn.indexOf('async function updateProgress'))
    // Nobody hosts a queue room: any seat can start it, but only with every seat online or after the lobby timer.
    // A live draft or Weekend rotation room starts when its 16-human cap is online or seated.
    expect(startBlock).toContain("if (!isQueueRoom(room) && room.host_player_id !== playerId && !lobbyExpired(room)) throw new Error('host-only')")
    expect(startBlock).toContain('const full = onlineHumans >= humanCap || (startsWhenSeatsFill(room) && humanPlayers(currentPlayers).length >= humanCap)')
    expect(fn).toContain('function startsWhenSeatsFill(room: Row): boolean {\n  return isLiveDraftRoom(room) || !!weekendRotationOf(room)\n}')
    expect(startBlock).toContain('if (isQueueRoom(room) && !full && !lobbyExpired(room)) {')
    expect(startBlock).toContain("throw new Error(room.competition === 'weekend' ? 'weekend-waiting' : 'arena-waiting')")
    // Rounds start as soon as the room is ready, and the stored room speed wins over any caller.
    expect(fn).toContain('function roundStartExpired(room: Row): boolean {\n  if (isQueueRoom(room)) return true')
    const liveBlock = fn.slice(fn.indexOf('async function startLiveRound'), fn.indexOf('async function markLiveReady'))
    expect(liveBlock).toContain('const isHost = !isQueueRoom(room) && room.host_player_id === playerId')
    // Nobody chooses the Arena speed: it is always fast, also for rooms created before the rule.
    expect(fn).toContain("roundSpeed: !dailyChallenge && !quickPlay && body.speed === 'normal' ? 'normal' : 'fast',")
    expect(fn).toContain("function roomRoundSpeed(room: Row): 'fast' | 'normal' | null {\n  // Arena rooms have no host to choose, so the speed is always fast, also for rooms made before this rule.\n  if (roomDailyChallenge(room)) return 'fast'")
  })

  it('locks the multiplayer draft against F5 re-scouting: server-stored ops are the source of truth', () => {
    const fn = readFileSync(join(process.cwd(), 'supabase/functions/multiplayer-room/index.ts'), 'utf8')
    const writeMigration = readFileSync(join(process.cwd(), 'supabase/migrations/0100_multiplayer_write_rpcs.sql'), 'utf8')

    // The snapshot select carries the private inputs needed to derive user_key plus draft_ops.
    // auth_user_id is deleted during shaping, while redaction strips draft_ops from every seat
    // except the viewer's own — in every room status, spectators included.
    expect(fn).toContain("is_admin,auth_user_id,draft_ops'")
    const moderationKeyBlock = fn.slice(fn.indexOf('async function playersWithModerationKeys'), fn.indexOf('function competitionConfig'))
    expect(moderationKeyBlock).toContain('await publicUserKey(authUserId)')
    expect(fn).toContain("return tokenHash(`38-0:moderation:${authUserId}`)")
    expect(moderationKeyBlock).toContain('delete shaped.auth_user_id')
    const snapshotShapeBlock = fn.slice(fn.indexOf('function shapeSnapshot'), fn.indexOf('function redactDraftSnapshot'))
    expect(snapshotShapeBlock).toContain('delete settings.kicked_user_ids')
    const redactBlock = fn.slice(fn.indexOf('function redactDraftSnapshot'), fn.indexOf('function redactSpectatorSnapshot'))
    expect(redactBlock).toContain('if (String(player.id) === viewerPlayerId) return player')
    expect(redactBlock).toContain('delete redacted.draft_ops')
    expect(redactBlock).not.toContain("status !== 'drafting') return snapshot")

    // draft_progress only ever extends the stored ops (stored must be a prefix of the submitted
    // list). Non-extending submissions are ignored silently — an out-of-order retry must never
    // punish or block (fail-open) — and nothing about ops throws in the progress path.
    const progressBlock = fn.slice(fn.indexOf('async function updateProgress'), fn.indexOf('async function confirmDraft'))
    expect(progressBlock).toContain("const submittedOps = body.draftOps === undefined ? null : sanitizeDraftTraceOps(body.draftOps)")
    expect(progressBlock).toContain('recordMultiplayerDraftProgress(multiplayerWriteRpcAdapter(admin), {')
    expect(progressBlock).toContain('p_draft_ops: submittedOps')
    expect(writeMigration).toContain('create or replace function public.multiplayer_draft_ops_valid')
    expect(writeMigration).toContain('create or replace function public.multiplayer_draft_ops_prefix')
    expect(writeMigration).toContain('jsonb_array_length(p_ops) > 80')
    expect(writeMigration).toContain('public.multiplayer_draft_ops_prefix(v_stored_ops, p_draft_ops)')

    // confirm_draft enforces the stored ops as a prefix of the submitted trace (verifier param)
    // and is idempotent for already-confirmed seats instead of overwriting the locked XI.
    const confirmBlock = fn.slice(fn.indexOf('async function confirmDraft'), fn.indexOf('const LIVE_ROUND_ENGINE'))
    expect(confirmBlock).toContain('player.draft_ops,')
    expect(confirmBlock).toContain("if (player.draft_status === 'confirmed') return { snapshot: await getSnapshot(admin, code) }")

    // Migration: the ops ledger column exists and the confirmation commit is one-shot.
    const sql = readFileSync(join(process.cwd(), 'supabase/migrations/0043_multiplayer_draft_ops_lock.sql'), 'utf8')
    expect(sql).toContain("add column if not exists draft_ops jsonb not null default '[]'::jsonb")
    expect(sql).toContain("and draft_status <> 'left' and draft_status <> 'confirmed'")
    expect(sql).toContain('revoke execute on function public.commit_multiplayer_draft_confirmation(')
    expect(sql).toContain(') to service_role;')
  })

  it('keeps draft picks out of room invalidation and moves maintenance out of requests', () => {
    const fn = readFileSync(join(process.cwd(), 'supabase/functions/multiplayer-room/index.ts'), 'utf8')
    const writes = readFileSync(join(process.cwd(), 'supabase/migrations/0100_multiplayer_write_rpcs.sql'), 'utf8')
    const maintenance = readFileSync(join(process.cwd(), 'supabase/migrations/0101_multiplayer_cron_prune.sql'), 'utf8')
    const versionBlock = fn.slice(
      fn.indexOf('function multiplayerSnapshotVersion'),
      fn.indexOf('function hardenFullSnapshot'),
    )
    const triggerBlock = writes.slice(
      writes.indexOf('create trigger broadcast_multiplayer_player_state'),
    )
    const profileBlock = fn.slice(
      fn.indexOf('async function multiplayerPlayerProfile'),
      fn.indexOf('async function createRoom'),
    )
    const dailyBlock = fn.slice(
      fn.indexOf('async function enterDailyRoom'),
      fn.indexOf('async function fillCpuSeats'),
    )

    expect(versionBlock).not.toContain('player.picks_count')
    expect(fn).not.toContain("draft_status,picks_count,average,confirmed_at")
    expect(triggerBlock).not.toContain('picks_count')
    expect(triggerBlock).toContain('draft_status')
    expect(triggerBlock).toContain('old.draft_status is distinct from new.draft_status')
    expect(fn).toContain("versionSnapshot.room.status !== 'drafting'")
    expect(profileBlock).toContain('awardClosedDailyArenaChampions(admin)')
    expect(profileBlock).toContain('awardClosedMultiplayerSeasons(admin)')
    expect(profileBlock).toContain('awardClosedArenaSeasons(admin)')
    expect(dailyBlock).toContain('awardClosedDailyArenaChampions(admin)')
    expect(dailyBlock).toContain('awardClosedArenaSeasons(admin)')
    for (const [name, lockedName] of [
      ['award_multiplayer_season_rewards', 'award_multiplayer_season_rewards_with_global_lock'],
      ['award_multiplayer_daily_arena_champions', 'award_multiplayer_daily_arena_champions_with_global_lock'],
      ['award_multiplayer_arena_season_rewards', 'award_multiplayer_arena_season_rewards_with_global_lock'],
    ]) {
      const guardStart = maintenance.indexOf(`create or replace function public.${name}(`)
      const guardEnd = maintenance.indexOf('$$;', guardStart)
      const guardBlock = maintenance.slice(guardStart, guardEnd)
      expect(guardStart).toBeGreaterThan(-1)
      expect(guardBlock).toContain('if not exists (')
      expect(guardBlock.indexOf('if not exists (')).toBeLessThan(
        guardBlock.indexOf(`return public.${lockedName}(`),
      )
      expect(guardBlock).not.toContain('pg_advisory_xact_lock')
    }
    expect(fn).not.toContain('pruneOldMultiplayerRooms')
    expect(maintenance).toContain('create or replace function public.reconcile_stale_public_multiplayer_rooms')
    expect(maintenance.match(/limit 20/g)?.length).toBeGreaterThanOrEqual(4)
    expect(maintenance).toContain("'*/5 * * * *'")
    expect(maintenance).toContain("'*/15 * * * *'")
  })

  it('finalizes unconfirmed drafts as left identities, fills fresh CPU seats, and preserves confirmed humans', () => {
    const fn = readFileSync(join(process.cwd(), 'supabase/functions/multiplayer-room/index.ts'), 'utf8')
    const roomSession = readFileSync(join(process.cwd(), 'supabase/functions/_shared/multiplayerRoomSession.ts'), 'utf8')
    const migration = readFileSync(join(process.cwd(), 'supabase/migrations/0057_multiplayer_draft_abandonment.sql'), 'utf8')
    const finalizeBlock = fn.slice(fn.indexOf('async function finalizeExpiredDraft'), fn.indexOf('async function mergeExpiredLiveReady'))
    const fillBlock = fn.slice(fn.indexOf('async function fillCpuSeats'), fn.indexOf('async function storeHumanFallbackDrafts'))

    // The RPC is the serialized status boundary. Every non-confirmed human becomes left even
    // though draft initialization stored a complete fallback XI, while confirmed rows are excluded.
    expect(migration).toContain("draft_status = 'left'")
    expect(migration).toContain('slot_number = v_room.capacity + player.slot_number')
    expect(migration).toContain("player.draft_status not in ('confirmed', 'left')")
    expect(migration).not.toContain('jsonb_array_length(player.xi)')
    expect(migration).not.toContain("draft_status = 'confirmed'")

    // The caller computes the post-abandonment deterministic auto-draft before the RPC, then
    // uses the same fillCpuSeats path as an initially empty seat. Identity fields are CPU-clean.
    expect(finalizeBlock).toContain("? { ...player, draft_status: 'left', slot_number: capacity + Number(player.slot_number) }")
    expect(finalizeBlock).toContain('buildAuthoritativeMultiplayerAutoDraftsWithFallback(room, projectedFinalizedPlayers, cpuReplayPools(room, replayPools))')
    expect(finalizeBlock).toContain('fillCpuSeats(admin, finalizedRoom, autoDrafts, projectedFinalizedPlayers)')
    expect(finalizeBlock).toContain('await syncDraftReady(admin, String(room.id), now)')
    expect(finalizeBlock).toContain('await reconcileRoomPresence(admin, finalizedRoom, null, now)')
    expect(fillBlock).toContain("display_name: cleanName(draft.displayName ?? cpuName")
    expect(fillBlock).toContain('display_names: cleanDisplayNames(draft.displayNames)')
    expect(fillBlock).toContain('auth_user_id: null')
    expect(fillBlock).toContain('is_cpu: true')
    expect(fillBlock).toContain("draft_status: 'confirmed'")
    expect(fillBlock).toContain('guest_token_hash: `${CPU_TOKEN_PREFIX}${roomId}:${slot}`')
    expect(fillBlock).toContain(".filter((p) => p.draft_status !== 'left')")

    // The archived left row lets the old session receive the precise outcome. Presence
    // reconciliation excludes it and therefore reassigns an abandoning host to a confirmed human.
    expect(roomSession).toContain("throw new Error('draft-abandoned')")
    expect(roomSession).toContain("throw new Error('player-left')")
    expect(isDraftAbandonmentError('draft-abandoned')).toBe(true)
    expect(isExpiredMultiplayerSessionError('draft-abandoned')).toBe(true)
    const presenceMigration = readFileSync(join(process.cwd(), 'supabase/migrations/0054_multiplayer_anti_farm.sql'), 'utf8')
    expect(presenceMigration).toContain("player.is_cpu = false and player.draft_status <> 'left'")
    expect(presenceMigration).toContain('select player.id into v_next_host')
  })

  it('releases abandoned left seats from both active-room caps', () => {
    const fn = readFileSync(join(process.cwd(), 'supabase/functions/multiplayer-room/index.ts'), 'utf8')
    const createCapBlock = fn.slice(fn.indexOf('async function assertCanCreateRoom'), fn.indexOf('async function assertCanJoinRoom'))
    const joinCapBlock = fn.slice(fn.indexOf('async function assertCanJoinRoom'), fn.indexOf('function humanPlayers'))

    expect(createCapBlock).toContain(".from('multiplayer_players')")
    expect(createCapBlock).toContain(".neq('draft_status', 'left')")
    expect(createCapBlock).toContain(".in('id', roomIds)")
    expect(joinCapBlock).toContain(".from('multiplayer_players')")
    expect(joinCapBlock).toContain(".neq('draft_status', 'left')")
    expect(joinCapBlock).toContain(".in('id', roomIds)")
  })

  it('rate-limits spectator reads per IP with a verified per-user fallback and fails open at the key cap', () => {
    const fn = readFileSync(join(process.cwd(), 'supabase/functions/multiplayer-room/index.ts'), 'utf8')
    expect(fn).toContain('function spectatorWindowAllowed(key: string')
    expect(fn).toContain('async function spectatorRequestAllowed(req: Request')
    // Shared IPs (CGNAT) fall back to a per-user window after JWT verification — never a raw,
    // forgeable header — so anonymous scrapers cannot mint unlimited buckets.
    expect(fn).toContain('if (publicSpectatorAllowed(req, now)) return true')
    expect(fn).toContain('const user = await requireUser(req)')
    expect(fn).toContain('spectatorWindowAllowed(`user:${user.id}`, now)')
    expect(fn).toContain('spectatorWindowAllowed(`ip:${key}`, now)')
    // A saturated window map fails open instead of locking out every new visitor.
    expect(fn).toContain("console.error('[multiplayer-room] spectator window map full, failing open')")
    const capBlock = fn.slice(fn.indexOf('PUBLIC_SPECTATOR_WINDOW_MAX_KEYS) {'), fn.indexOf('publicSpectatorWindows.set(key, { startedAt: now, count: 1 })'))
    expect(capBlock).toContain('return true')
    expect(capBlock).not.toContain('return false')
  })

  it('lets any authenticated client receive the data-free invalidation broadcast', () => {
    const migration0039 = readFileSync(join(process.cwd(), 'supabase/migrations/0039_multiplayer_broadcast_read_access.sql'), 'utf8')
    expect(migration0039).toContain('create or replace function public.can_receive_multiplayer_broadcast(p_topic text)')
    expect(migration0039).toContain('room.engine_version >= 2')
    expect(migration0039).toContain("p_topic = 'multiplayer-room:' || room.id::text")
    // The seated-player requirement rejected subscribe races and spectators; it must stay gone.
    expect(migration0039).not.toContain('auth.uid()')
    expect(migration0039).toContain('revoke execute on function public.can_receive_multiplayer_broadcast(text) from public, anon;')
    expect(migration0039).toContain('grant execute on function public.can_receive_multiplayer_broadcast(text) to authenticated;')
  })

  it('keeps multiplayer timers configurable from one shared contract', () => {
    const fn = readFileSync(join(process.cwd(), 'supabase/functions/multiplayer-room/index.ts'), 'utf8')
    expect(MIN_MULTIPLAYER_HUMANS).toBe(2)
    expect(MULTIPLAYER_DEFAULT_FORMATION_ID).toBe('4-3-3')
    expect(MULTIPLAYER_TIMING.lobbyTimeoutMs).toBe(300_000)
    expect(MULTIPLAYER_TIMING.draftTimeoutMs).toBe(180_000)
    expect(MULTIPLAYER_TIMING.roundStartTimeoutMs).toBe(20_000)
    expect(MULTIPLAYER_TIMING.roundReadyTimeoutMs).toBe(20_000)
    expect(MULTIPLAYER_TIMING.finishedAutoAbandonMs).toBe(300_000)
    expect(fn).toContain('const DEFAULT_DRAFT_TIMEOUT_MS = 3 * 60 * 1000')
    expect(fn).toContain("durationEnv('MULTIPLAYER_DRAFT_TIMEOUT_MS', DEFAULT_DRAFT_TIMEOUT_MS)")
    expect(multiplayerLiveTickMs('normal')).toBe(240)
    expect(multiplayerLiveTickMs('fast')).toBe(60)
    expect(multiplayerLiveDurationMs('fast')).toBe(5_400)
    expect(multiplayerLiveDurationMs('fast', 120)).toBe(7_200)
  })

  it('uses server time directly when a live-round anchor is not available', () => {
    expect(multiplayerBroadcastNow('1970-01-01T00:00:10.000Z', 12_000, null, 2_000)).toBe(12_000)
  })

  it('advances a future-stamped live round from its local anchor when server time is behind', () => {
    expect(multiplayerBroadcastNow(
      '1970-01-01T00:00:10.000Z',
      5_000,
      { localAt: 1_000 },
      1_240,
    )).toBe(10_240)
  })

  it('lets corrected server time win once it is ahead of the live-round anchor', () => {
    expect(multiplayerBroadcastNow(
      '1970-01-01T00:00:10.000Z',
      20_000,
      { localAt: 1_000 },
      1_240,
    )).toBe(20_000)
  })

  it('applies a meaningful server-clock offset', () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(10_000)
    try {
      resetServerClock()
      noteServerTime(new Date(15_100).toISOString(), 10_000, 10_200)
      expect(serverClockOffsetMs()).toBe(5_000)
      expect(serverNow()).toBe(15_000)
    } finally {
      resetServerClock()
      now.mockRestore()
    }
  })

  it('ignores a tiny server-clock offset', () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(10_000)
    try {
      resetServerClock()
      noteServerTime(new Date(11_499).toISOString(), 10_000, 10_200)
      expect(serverClockOffsetMs()).toBe(0)
      expect(serverNow()).toBe(10_000)
    } finally {
      resetServerClock()
      now.mockRestore()
    }
  })

  it('ignores a server-clock sample with an absurd round trip', () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(10_000)
    try {
      resetServerClock()
      noteServerTime(new Date(50_000).toISOString(), 10_000, 20_001)
      expect(serverClockOffsetMs()).toBe(0)
    } finally {
      resetServerClock()
      now.mockRestore()
    }
  })

  it('reports player idle duration only after the AFK threshold', () => {
    expect(multiplayerPlayerIdleForMs(10_000, 129_999, 120_000)).toBe(0)
    expect(multiplayerPlayerIdleForMs(10_000, 130_000, 120_000)).toBe(120_000)
    expect(multiplayerPlayerIdleForMs(10_000, 190_000, 120_000)).toBe(180_000)
  })

  it('keeps active and AFK seats fresh until the long-idle eviction threshold', () => {
    const now = Date.parse('2026-07-25T12:00:00.000Z')
    const timing = {
      presenceTimeoutMs: 3 * 60_000,
      lobbyReadyPresenceMs: 90_000,
      idleEvictionMs: 10 * 60_000,
    }
    const cases = [
      { idle: false, idleForMs: 0, elapsedMs: 0 },
      { idle: false, idleForMs: 1, elapsedMs: 0 },
      { idle: false, idleForMs: 90_000, elapsedMs: 0 },
      { idle: false, idleForMs: 600_000, elapsedMs: 0 },
      { idle: true, idleForMs: -1, elapsedMs: 91_000 },
      { idle: true, idleForMs: 0, elapsedMs: 91_000 },
      { idle: true, idleForMs: 89_999, elapsedMs: 91_000 },
      { idle: true, idleForMs: 90_000, elapsedMs: 91_000 },
      { idle: true, idleForMs: 120_000, elapsedMs: 91_000 },
      { idle: true, idleForMs: 599_999, elapsedMs: 91_000 },
      { idle: true, idleForMs: 600_000, elapsedMs: 181_000 },
      { idle: true, idleForMs: 900_000, elapsedMs: 181_000 },
    ]
    for (const value of cases) {
      expect(multiplayerHeartbeatLastSeenAt(now, value.idle, value.idleForMs, timing))
        .toBe(new Date(now - value.elapsedMs).toISOString())
    }

    const writeMigration = readFileSync(
      join(process.cwd(), 'supabase/migrations/0100_multiplayer_write_rpcs.sql'),
      'utf8',
    )
    expect(writeMigration).toContain("when v_idle_for_ms >= 600000 then p_now - interval '181 seconds'")
    expect(writeMigration).toContain("else p_now - interval '91 seconds'")
  })

  it('uses the player formation for multiplayer drafts', () => {
    const customRoom = room({ settings: { formationId: '3-5-2' } })
    expect(multiplayerPlayerFormationId(player(1, { formation_id: '4-2-3-1' }), customRoom)).toBe('4-2-3-1')
    expect(multiplayerRoomFormationId(customRoom)).toBe('3-5-2')
    expect(defaultMultiplayerGameConfig(customRoom, player(1, { formation_id: '4-2-3-1' }), 99).formationId).toBe('4-2-3-1')
    expect(defaultMultiplayerGameConfig(customRoom, player(1), 99).formationId).toBe('3-5-2')
    expect(multiplayerRoomFormationId(room({ settings: { formationId: 'nonsense' } }))).toBe('4-3-3')
  })

  it('releases a returning guest token hash before every seat-claim write', () => {
    const migrationsDir = join(process.cwd(), 'supabase/migrations')
    const baseMigration = readFileSync(join(migrationsDir, '0023_claim_multiplayer_room_seat.sql'), 'utf8')
    const migration = readFileSync(join(migrationsDir, '0075_multiplayer_guest_token_reclaim.sql'), 'utf8')
    const contract = (sql: string) => sql.slice(
      sql.indexOf('create or replace function public.claim_multiplayer_room_seat('),
      sql.indexOf('as $$'),
    )
    const privileges = (sql: string) => sql.slice(
      sql.indexOf('revoke execute on function public.claim_multiplayer_room_seat('),
    )

    expect(contract(migration)).toBe(contract(baseMigration))
    expect(privileges(migration)).toBe(privileges(baseMigration))

    const lockIndex = migration.indexOf('perform pg_advisory_xact_lock')
    const existingPath = migration.slice(
      migration.indexOf('  if found then', migration.indexOf('into v_existing')),
      migration.indexOf('  select candidate.slot'),
    )
    const reusablePath = migration.slice(
      migration.indexOf('  if found then', migration.indexOf('into v_reusable')),
      migration.indexOf('  return next v_player', migration.indexOf('into v_reusable')),
    )
    const releasePrefix = "update public.multiplayer_players\n    set guest_token_hash = 'retired:' || gen_random_uuid()::text\n    where room_id = p_room_id\n      and guest_token_hash = p_guest_token_hash"

    expect(lockIndex).toBeGreaterThan(-1)
    expect(migration.match(/set guest_token_hash = 'retired:' \|\| gen_random_uuid\(\)::text/g)).toHaveLength(3)
    expect(migration.indexOf("set guest_token_hash = 'retired:'")).toBeGreaterThan(lockIndex)
    expect(existingPath).toContain(`${releasePrefix}\n      and id <> v_existing.id;\n\n    update public.multiplayer_players`)
    const existingReleaseIndex = existingPath.indexOf(releasePrefix)
    expect(existingPath.indexOf('guest_token_hash = p_guest_token_hash,', existingReleaseIndex + releasePrefix.length))
      .toBeGreaterThan(existingReleaseIndex)
    expect(reusablePath).toContain(`${releasePrefix}\n      and id <> v_reusable.id;\n\n    update public.multiplayer_players`)
    const reusableReleaseIndex = reusablePath.indexOf(releasePrefix)
    expect(reusablePath.indexOf('guest_token_hash = p_guest_token_hash,', reusableReleaseIndex + releasePrefix.length))
      .toBeGreaterThan(reusableReleaseIndex)
    expect(reusablePath).toContain(`else\n    ${releasePrefix};\n\n    insert into public.multiplayer_players`)
    const insertReleaseIndex = reusablePath.indexOf(releasePrefix, reusablePath.indexOf('else'))
    expect(reusablePath.indexOf('p_guest_token_hash,', reusablePath.indexOf('values (')))
      .toBeGreaterThan(insertReleaseIndex)

    expect(readFileSync(join(migrationsDir, '0014_multiplayer_rooms.sql'), 'utf8'))
      .toContain('unique (room_id, guest_token_hash)')
    for (const file of readdirSync(migrationsDir).filter((name) => name.endsWith('.sql'))) {
      const sql = readFileSync(join(migrationsDir, file), 'utf8')
      expect(sql).not.toMatch(/drop\s+constraint(?:\s+if\s+exists)?\s+"?multiplayer_players_room_id_guest_token_hash_key"?/i)
      expect(sql).not.toMatch(/drop\s+index(?:\s+if\s+exists)?\s+"?multiplayer_players_room_id_guest_token_hash_key"?/i)
    }
  })

  it('keeps the server room controller wired for multiplayer timers', () => {
    const fn = readFileSync(join(process.cwd(), 'supabase/functions/multiplayer-room/index.ts'), 'utf8')
    // What advanceLiveRound keeps of a round: the round shell RoomDO runs too.
    const liveRound = readFileSync(join(process.cwd(), 'supabase/functions/_shared/multiplayerLiveRound.ts'), 'utf8')
    const roomSession = readFileSync(join(process.cwd(), 'supabase/functions/_shared/multiplayerRoomSession.ts'), 'utf8')
    const memberMigration = readFileSync(join(process.cwd(), 'supabase/migrations/0016_multiplayer_member_badge.sql'), 'utf8')
    const chatMigration = readFileSync(join(process.cwd(), 'supabase/migrations/0017_multiplayer_chat_messages.sql'), 'utf8')
    const presenceMigration = readFileSync(join(process.cwd(), 'supabase/migrations/0020_multiplayer_presence.sql'), 'utf8')
    const profileNameMigration = readFileSync(join(process.cwd(), 'supabase/migrations/0021_profile_display_name.sql'), 'utf8')
    const seatClaimMigration = readFileSync(join(process.cwd(), 'supabase/migrations/0023_claim_multiplayer_room_seat.sql'), 'utf8')
    const securityMigration = readFileSync(join(process.cwd(), 'supabase/migrations/0036_backend_security_integrity.sql'), 'utf8')
    const antiFarmMigration = readFileSync(join(process.cwd(), 'supabase/migrations/0054_multiplayer_anti_farm.sql'), 'utf8')
    const chatReportsMigration = readFileSync(join(process.cwd(), 'supabase/migrations/0059_multiplayer_chat_reports.sql'), 'utf8')
    const chatReportReasonsMigration = readFileSync(join(process.cwd(), 'supabase/migrations/0060_multiplayer_chat_report_reasons.sql'), 'utf8')
    const multiplayerClient = readFileSync(join(process.cwd(), 'src/multiplayerClient.ts'), 'utf8')
    const championsMigration = readFileSync(join(process.cwd(), 'supabase/migrations/0026_multiplayer_champions.sql'), 'utf8')
    const libertadoresMigration = readFileSync(join(process.cwd(), 'supabase/migrations/0049_multiplayer_libertadores.sql'), 'utf8')
    const englishMigration = readFileSync(join(process.cwd(), 'supabase/migrations/0061_multiplayer_english.sql'), 'utf8')
    const euroMigration = readFileSync(join(process.cwd(), 'supabase/migrations/0064_multiplayer_euro.sql'), 'utf8')
    const brazilianCupsMigration = readFileSync(join(process.cwd(), 'supabase/migrations/0077_multiplayer_brazilian_cups.sql'), 'utf8')
    const writeMigration = readFileSync(join(process.cwd(), 'supabase/migrations/0100_multiplayer_write_rpcs.sql'), 'utf8')
    const cronMigration = readFileSync(join(process.cwd(), 'supabase/migrations/0101_multiplayer_cron_prune.sql'), 'utf8')
    const newCompetitionsMigration = readFileSync(join(process.cwd(), 'supabase/migrations/0107_seasons_21_days_and_new_competitions.sql'), 'utf8')
    const replayPoolBuilder = readFileSync(join(process.cwd(), 'scripts/build-engine-bundle.mjs'), 'utf8')
    const replayPoolConfig = readFileSync(join(process.cwd(), 'src/engine/dailyReplay.ts'), 'utf8')
    expect(memberMigration).toContain('add column if not exists is_member')
    expect(chatMigration).toContain('create table if not exists public.multiplayer_chat_messages')
    expect(chatMigration).toContain('alter publication supabase_realtime add table public.multiplayer_chat_messages')
    expect(presenceMigration).toContain('create table if not exists public.multiplayer_presence')
    expect(presenceMigration).toContain('on public.multiplayer_presence (room_id, last_seen_at desc)')
    expect(presenceMigration).not.toContain('alter publication supabase_realtime add table public.multiplayer_presence')
    expect(profileNameMigration).toContain('add column if not exists display_name')
    expect(profileNameMigration).toContain('add column if not exists display_name_changed_at')
    expect(profileNameMigration).toContain('add column if not exists formation_id')
    expect(profileNameMigration).toContain('add column if not exists is_admin')
    expect(profileNameMigration).toContain('profiles_display_name_unique_idx')
    expect(profileNameMigration).toContain('lower(btrim(display_name))')
    expect(fn).toContain('MULTIPLAYER_LOBBY_TIMEOUT_MS')
    expect(fn).toContain('ROOM_SNAPSHOT_CACHE_TTL_MS = 1500')
    expect(fn).toContain('PUBLIC_LIST_CACHE_TTL_MS = 5000')
    expect(fn).toContain("'Access-Control-Max-Age': '600'")
    expect(fn).not.toContain('PRESENCE_ROOM_ID_CHUNK_SIZE')
    expect(fn).not.toContain('function applyPresenceToPlayers')
    expect(fn).toContain('function getCachedSnapshot')
    expect(fn).toContain('publicListCache')
    expect(fn).toContain('DEFAULT_ROUND_START_TIMEOUT_MS = 20 * 1000')
    expect(fn).toContain('DEFAULT_ROUND_READY_TIMEOUT_MS = 20 * 1000')
    expect(fn).toContain('function snapshotIncludingPlayer')
    expect(fn).not.toContain('function pruneOldMultiplayerRooms')
    expect(cronMigration).toContain('create or replace function public.prune_multiplayer_rooms')
    expect(cronMigration).toContain("'*/15 * * * *'")
    expect(fn).toContain('MIN_MULTIPLAYER_HUMANS = 2')
    expect(fn).toContain('HOST_RETURN_GRACE_MS = 2 * 60 * 1000')
    expect(fn).toContain("DEFAULT_FORMATION_ID = '4-3-3'")
    expect(fn).toContain('VALID_FORMATION_IDS')
    expect(fn).toContain('function cleanFormationId')
    expect(fn).toContain('...(identity.isMember ? { memberRoom: true } : {})')
    const eraMigration = readFileSync(join(process.cwd(), 'supabase/migrations/0035_multiplayer_era_variants.sql'), 'utf8')
    expect(readFileSync(join(process.cwd(), 'supabase/functions/_shared/multiplayerResultRows.ts'), 'utf8')).toContain("export type Competition = 'worldcup' | 'worldcup2026' | 'brasileirao' | 'brasileirao_knockout' | 'copadobrasil' | 'brasileirao2026' | 'english' | 'champions' | 'libertadores' | 'euro' | 'copaamerica' | 'clubworldcup'")
    // The sizes, league/format and host rule of a new room live in one module both runtimes read
    // (the legacy createRoom and the create route of the Durable Object rooms).
    const roomCreate = readFileSync(join(process.cwd(), 'supabase/functions/_shared/multiplayerRoomCreate.ts'), 'utf8')
    expect(fn).toContain("import { MULTIPLAYER_ROOM_CODE_ALPHABET, multiplayerCompetitionConfig, multiplayerHostNeedsMember, multiplayerRoomSizeAllowed } from '../_shared/multiplayerRoomCreate.ts'")
    expect(roomCreate).toContain('worldcup2026: [48]')
    expect(roomCreate).toContain('brasileirao_knockout: [26]')
    expect(roomCreate).toContain('copadobrasil: [64]')
    expect(roomCreate).toContain('brasileirao2026: [20]')
    expect(roomCreate).toContain('english: [20]')
    expect(roomCreate).toContain('champions: [36]')
    expect(roomCreate).toContain('libertadores: [32]')
    expect(roomCreate).toContain('euro: [24]')
    expect(roomCreate).toContain('copaamerica: [16]')
    expect(roomCreate).toContain('clubworldcup: [32]')
    expect(roomCreate).toContain("if (competition === 'worldcup2026') return { league: 'wc2026', mode: 'worldcup' }")
    expect(roomCreate).toContain("if (competition === 'brasileirao_knockout') return { league: 'brasileirao', mode: 'knockout2002' }")
    expect(roomCreate).toContain("if (competition === 'copadobrasil') return { league: 'brasileirao', mode: 'copadobrasil' }")
    expect(roomCreate).toContain("if (competition === 'brasileirao2026') return { league: 'brasileirao2026', mode: 'roundRobin' }")
    expect(roomCreate).toContain("if (competition === 'english') return { league: 'english', mode: 'roundRobin' }")
    expect(roomCreate).toContain("if (competition === 'champions') return { league: 'champions', mode: 'champions' }")
    expect(roomCreate).toContain("if (competition === 'libertadores') return { league: 'libertadores', mode: 'libertadores' }")
    expect(roomCreate).toContain("if (competition === 'euro') return { league: 'euro', mode: 'euro' }")
    expect(roomCreate).toContain("if (competition === 'copaamerica') return { league: 'copaamerica', mode: 'copaamerica' }")
    expect(roomCreate).toContain("if (competition === 'clubworldcup') return { league: 'clubworldcup', mode: 'clubworldcup' }")
    // The pool file of a competition: the shell both room runtimes run.
    expect(readFileSync(join(process.cwd(), 'supabase/functions/_shared/multiplayerAutoDrafts.ts'), 'utf8')).toContain("return `multi-${key}`")
    expect(readFileSync(join(process.cwd(), 'supabase/functions/_shared/multiplayerLiveRound.ts'), 'utf8')).toContain("const simulationRoom = room.competition === 'english' ? { ...room, competition: 'brasileirao' } : room")
    expect(fn).toContain(": `CPU ${String(slot).padStart(2, '0')}`")
    expect(fn).toContain("return isWorldCupCompetition(competition) || competition === 'euro' || competition === 'copaamerica'")
    // A room someone creates: an Arena room and a lobby of the "Jogar agora" queue have no creator.
    const memberGate = "if (!dailyChallenge && !quickPlay && multiplayerHostNeedsMember(competition) && !identity.isMember) throw new Error('member-required')"
    expect(fn).toContain(memberGate)
    for (const competition of ['champions', 'brasileirao2026', 'libertadores', 'euro', 'copaamerica', 'clubworldcup', 'sudamericana'] as const) {
      expect(multiplayerHostNeedsMember(competition)).toBe(true)
    }
    for (const competition of ['worldcup', 'worldcup2026', 'brasileirao', 'brasileirao_knockout', 'copadobrasil', 'english', 'bundesliga', 'seriea', 'ligue1', 'ligamx', 'argentina', 'mls'] as const) {
      expect(multiplayerHostNeedsMember(competition)).toBe(false)
    }
    // While its launch lock lasts, only a Patrono hosts a league room or a Copa Sudamericana room
    // (_shared/multiplayerCreateLock.ts); anyone joins it. The Libertadores has no launch lock.
    expect(fn.slice(fn.indexOf('async function createRoom'), fn.indexOf('async function fillCpuSeats'))).toContain('multiplayerCreateLockError(multiplayerCreateLockAt(competition, Date.now()), identity)')
    const createRoomBlock = fn.slice(fn.indexOf('async function createRoom'), fn.indexOf('async function fillCpuSeats'))
    const joinRoomBlock = fn.slice(fn.indexOf('async function joinRoom'), fn.indexOf('async function startDraft'))
    expect(createRoomBlock).toContain(memberGate)
    expect(createRoomBlock).not.toContain("competition === 'english'")
    expect(createRoomBlock).toContain("roundSpeed: !dailyChallenge && !quickPlay && body.speed === 'normal' ? 'normal' : 'fast'")
    expect(createRoomBlock).toContain("...(!dailyChallenge && !quickPlay && body.encyclopedia === true ? { encyclopedia: true } : {})")
    expect(joinRoomBlock).not.toContain('member-required')
    expect(joinRoomBlock).not.toContain('patron-required')
    expect(joinRoomBlock).not.toContain('multiplayerCreateLock')
    expect(joinRoomBlock).not.toContain("competition === 'champions'")
    expect(joinRoomBlock).not.toContain("competition === 'libertadores'")
    expect(joinRoomBlock).not.toContain("competition === 'euro'")
    expect(joinRoomBlock).not.toContain("competition === 'copaamerica'")
    expect(joinRoomBlock).not.toContain("competition === 'clubworldcup'")
    expect(championsMigration).toContain("competition in ('worldcup', 'brasileirao', 'champions')")
    expect(championsMigration).toContain("(competition = 'champions' and capacity = 36 and league = 'champions' and mode = 'champions')")
    expect(eraMigration).toContain("competition in ('worldcup', 'worldcup2026', 'brasileirao', 'brasileirao2026', 'champions')")
    expect(eraMigration).toContain("(competition = 'worldcup2026' and capacity = 48 and league = 'wc2026' and mode = 'worldcup')")
    expect(eraMigration).toContain("(competition = 'brasileirao2026' and capacity = 20 and league = 'brasileirao2026' and mode = 'roundRobin')")
    expect(eraMigration).toContain('alter table public.multiplayer_results')
    expect(libertadoresMigration).toContain("competition in ('worldcup', 'worldcup2026', 'brasileirao', 'brasileirao2026', 'champions', 'libertadores')")
    expect(libertadoresMigration).toContain("(competition = 'libertadores' and capacity = 32 and league = 'libertadores' and mode = 'libertadores')")
    expect(libertadoresMigration).toContain('alter table public.multiplayer_results')
    expect(englishMigration).toContain("competition in ('worldcup', 'worldcup2026', 'brasileirao', 'brasileirao2026', 'english', 'champions', 'libertadores')")
    expect(englishMigration).toContain("(competition = 'english' and capacity = 20 and league = 'english' and mode = 'roundRobin')")
    expect(englishMigration).toContain('alter table public.multiplayer_results')
    expect(euroMigration).toContain("(competition = 'euro' and capacity = 24 and league = 'euro' and mode = 'euro')")
    expect(euroMigration).toContain("when 'euro' then 24")
    expect(euroMigration).toContain('alter table public.multiplayer_results')
    expect(brazilianCupsMigration).toContain("(competition = 'brasileirao_knockout' and capacity = 26 and league = 'brasileirao' and mode = 'knockout2002')")
    expect(brazilianCupsMigration).toContain("(competition = 'copadobrasil' and capacity = 64 and league = 'brasileirao' and mode = 'copadobrasil')")
    expect(brazilianCupsMigration).toContain("when 'brasileirao_knockout' then 26")
    expect(brazilianCupsMigration).toContain("when 'copadobrasil' then 64")
    expect(brazilianCupsMigration).toContain('create or replace function public.multiplayer_competition_ranking(')
    expect(newCompetitionsMigration).toContain("(competition = 'copaamerica' and capacity = 16 and league = 'copaamerica' and mode = 'copaamerica')")
    expect(newCompetitionsMigration).toContain("(competition = 'clubworldcup' and capacity = 32 and league = 'clubworldcup' and mode = 'clubworldcup')")
    expect(newCompetitionsMigration).toContain("competition in ('worldcup', 'worldcup2026', 'brasileirao', 'brasileirao_knockout', 'copadobrasil', 'brasileirao2026', 'english', 'champions', 'libertadores', 'euro', 'copaamerica', 'clubworldcup')")
    expect(replayPoolBuilder).toContain("'multi-euro'")
    expect(replayPoolBuilder).toContain("'multi-copaamerica'")
    expect(replayPoolBuilder).toContain("'multi-clubworldcup'")
    expect(replayPoolConfig).toContain("'multi-euro': [{ league: 'euro', mode: 'euro' }]")
    expect(replayPoolConfig).toContain("'multi-copaamerica': [{ league: 'copaamerica', mode: 'copaamerica' }]")
    expect(replayPoolConfig).toContain("'multi-clubworldcup': [{ league: 'clubworldcup', mode: 'clubworldcup' }]")
    expect(replayPoolBuilder).toContain("'multi-brasileirao_knockout'")
    expect(replayPoolBuilder).toContain("'multi-copadobrasil'")
    expect(replayPoolConfig).toContain("'multi-copadobrasil': [{ league: 'brasileirao', mode: 'copadobrasil' }]")
    expect(fn).toContain("throw new Error('room-needs-players')")
    expect(fn).toContain('function lobbyExpired')
    expect(fn).toContain('function syncLobbyReadiness')
    expect(fn).toContain('function lobbyReadyCutoff')
    expect(fn).toContain('lobbyReadyAt')
    expect(fn).toContain('function multiplayerIdentity')
    expect(fn).toContain("import { DEFAULT_ADMIN_EMAIL, isAdminEmail } from '../_shared/admin.ts'")
    expect(fn).toContain("return isAdminEmail(user.email, Deno.env.get('ADMIN_EMAIL') ?? DEFAULT_ADMIN_EMAIL)")
    expect(fn).not.toContain('const ADMIN_EMAILS')
    expect(fn).toContain('function randomDefaultDisplayName')
    expect(fn).toContain('`Jogador${suffix}`')
    expect(fn).toContain('display_name: identity.displayName')
    expect(fn).toContain('formation_id: formationId')
    expect(fn).not.toContain('function assertTemporaryMultiplayerMember')
    expect(fn).not.toContain("throw new Error('members-only')")
    expect(fn).toContain('function activeUserPlayer')
    expect(fn).toContain('auth_user_id: user.id')
    expect(fn).toContain("rpc('claim_multiplayer_room_seat'")
    expect(seatClaimMigration).toContain('create or replace function public.claim_multiplayer_room_seat')
    expect(seatClaimMigration).toContain('pg_advisory_xact_lock')
    expect(seatClaimMigration).toContain('for update')
    expect(seatClaimMigration).toContain("raise exception 'room-full'")
    expect(seatClaimMigration).toContain('revoke execute on function public.claim_multiplayer_room_seat')
    expect(seatClaimMigration).toContain('grant execute on function public.claim_multiplayer_room_seat')
    expect(seatClaimMigration).toContain('to service_role')
    expect(fn).toContain('function cleanClientId')
    expect(fn).toContain('function requestRoom')
    expect(fn).toContain('client_request_id: clientRequestId')
    expect(fn).toContain('creator_auth_user_id: user.id')
    expect(fn).toContain("throw new Error('create-limit-active')")
    expect(fn).toContain("throw new Error('join-limit-active')")
    expect(fn).toContain('client_message_id: clientMessageId')
    expect(writeMigration).toContain('greatest(player.picks_count, greatest(0, least(11, p_picks_count)))')
    expect(fn).toContain("rpc('reconcile_multiplayer_room_presence'")
    expect(fn).toContain('async function restoreCreatorHostDuringGrace')
    expect(fn).toContain('settings.hostReassignedAt')
    expect(fn.match(/restoreCreatorHostDuringGrace\(admin, room,/g)).toHaveLength(3)
    expect(antiFarmMigration).toContain("jsonb_set(v_settings, '{hostReassignedAt}', to_jsonb(p_now), true)")
    expect(antiFarmMigration).toContain("v_room.status = 'lobby' and v_settings ? 'hostReassignedAt'")
    expect(antiFarmMigration).toContain("v_host_reassigned_at >= p_now - interval '2 minutes'")
    expect(antiFarmMigration).toContain("v_settings := v_settings - 'hostReassignedAt'")
    expect(antiFarmMigration).toContain("date_trunc('week', results.created_at at time zone 'America/Sao_Paulo')")
    expect(antiFarmMigration).toContain('partition by post_cutoff_eligible.user_id, post_cutoff_eligible.scoring_week')
    expect(antiFarmMigration).toContain('order by post_cutoff_eligible.raw_points desc,')
    expect(antiFarmMigration).toContain('least(sum(legacy_scoped.points)::bigint, 50::bigint)')
    expect(securityMigration).toContain('perform pg_advisory_xact_lock(hashtext(p_room_id::text), 3800)')
    expect(securityMigration).toContain("and player.draft_status <> 'left'")
    expect(fn).toContain('is_member: identity.isMember')
    expect(fn).toContain('is_admin: identity.isAdmin')
    expect(fn).toContain('is_admin: false')
    expect(fn).toContain('function listChat')
    expect(fn).toContain('function sendChat')
    expect(fn).toContain('const actor = await requireUser(req)')
    expect(fn).toContain('body._authUserId = actor.id')
    const authGateIndex = fn.indexOf('const actor = await requireUser(req)')
    const reportDispatchIndex = fn.indexOf("if (action === 'report_chat_message')")
    const reportBlock = fn.slice(fn.indexOf('async function reportChatMessage'), fn.indexOf('async function leaveRoom'))
    expect(reportDispatchIndex).toBeGreaterThan(authGateIndex)
    expect(reportBlock).toContain("from('multiplayer_chat_reports')")
    expect(reportBlock).toContain("throw new Error('report_rate_limited')")
    expect(fn).toContain("const CHAT_REPORT_REASONS = new Set(['hate', 'harassment', 'spam', 'impersonation', 'other'])")
    expect(reportBlock).toContain('CHAT_REPORT_REASONS.has(reason)')
    expect(reportBlock).toContain("throw new Error('report_invalid_reason')")
    expect(fn).toContain("v.replace(/\\s+/g, ' ').trim().slice(0, 120).trim() || null")
    expect(reportBlock).toContain('reason_detail: reasonDetail')
    expect(reportBlock).toContain('CHAT_REPORT_RATE_LIMIT_MAX')
    expect(reportBlock).toContain("select('display_name,body,created_at')")
    expect(reportBlock).toContain('.limit(CHAT_REPORT_CONTEXT_LIMIT)')
    expect(reportBlock.indexOf('if (existing) return {}')).toBeLessThan(reportBlock.indexOf('recentReportCount'))
    expect(multiplayerClient).toContain("| 'report_chat_message'")
    expect(multiplayerClient).toContain('message_id?: string')
    expect(multiplayerClient).toContain('reason?: string')
    expect(multiplayerClient).toContain('reason_detail?: string | null')
    expect(chatReportsMigration).toContain('create table if not exists public.multiplayer_chat_reports')
    expect(chatReportsMigration).toContain('unique (reporter_auth_user_id, message_id)')
    expect(chatReportsMigration).toContain("check (status in ('open', 'resolved'))")
    expect(chatReportsMigration).toContain('alter table public.multiplayer_chat_reports enable row level security')
    expect(chatReportsMigration).toContain('revoke all on table public.multiplayer_chat_reports from anon, authenticated')
    expect(chatReportsMigration).toContain('grant all on table public.multiplayer_chat_reports to service_role')
    expect(chatReportReasonsMigration).toContain('add column if not exists reason text')
    expect(chatReportReasonsMigration).toContain('add column if not exists reason_detail text')
    expect(chatReportReasonsMigration).toContain("check (reason in ('hate', 'harassment', 'spam', 'impersonation', 'other'))")
    expect(fn).toContain("if (action === 'create_room') {")
    expect(fn).toContain('const result = await createRoom(admin, body, actor)')
    expect(fn).toContain('invalidateCaches(result.snapshot?.room?.code)')
    expect(fn).toContain("if (action === 'join_room') {")
    expect(fn).toContain('const result = await joinRoom(admin, body, actor)')
    expect(fn).toContain('invalidateCaches(result.snapshot?.room?.code ?? body.code)')
    expect(fn).toContain('async function leaveRoom(admin: AdminClient, body: Row, user: AuthedUser | null = null)')
    expect(fn).toContain("if (action === 'leave_room') {")
    expect(fn).toContain('const result = await leaveRoom(admin, body, actor)')
    expect(fn).toContain('invalidateCaches(body.code)')
    expect(fn).toContain('settleAdminRoomSession(admin, session, { force: true, leavePlayerId: playerId })')
    expect(roomSession).toContain('leavePlayerId: options.leavePlayerId ?? null')
    expect(fn).toContain("if (draftInitializing(room))")
    expect(fn).toContain('guest_token_hash: `${CPU_TOKEN_PREFIX}${String(room.id)}:${slot ?? playerId}`')
    expect(fn).toContain('is_cpu: true')
    expect(fn).toContain("draft_status: 'confirmed'")
    expect(fn).toContain("if (room.status === 'drafting') await syncDraftReady(admin, String(room.id), now)")
    expect(fn).toContain('const idle = body.idle === true')
    expect(fn).toContain('const idleForMs = stat(body.idleForMs, IDLE_EVICTION_MS)')
    expect(fn).toContain('beatMultiplayerPresence(multiplayerWriteRpcAdapter(admin), {')
    expect(fn).toContain('if (result.settle_due === true)')
    expect(fn).toContain('settleAdminRoomSession(admin, session, { force: true, refreshPlayers: false })')
    expect(writeMigration).toContain('create or replace function public.multiplayer_presence_beat')
    expect(writeMigration).toContain("p_now - interval '91 seconds'")
    expect(writeMigration).toContain("p_now - interval '181 seconds'")
    const cleanupBlock = fn.slice(fn.indexOf('async function mergeExpiredLiveReady'), fn.indexOf('async function listPublic'))
    expect(cleanupBlock).toContain("!seenAfterCutoff(player, staleCutoff()) || player.presence_idle === true")
    const reconnectStart = fn.indexOf('if (token && playerId)')
    expect(reconnectStart).toBeGreaterThan(-1)
    const reconnectPlayer = fn.indexOf('const player = await resolveRoomSessionPlayer(session, {', reconnectStart)
    const reconnectCleanup = fn.indexOf('session = await settleAdminRoomSession(admin, session)', reconnectStart)
    expect(reconnectPlayer).toBeGreaterThan(reconnectStart)
    expect(reconnectCleanup).toBeGreaterThan(reconnectPlayer)
    expect(fn).toContain("if (action === 'list_chat')")
    expect(fn).toContain("if (action === 'send_chat')")
    expect(fn).toContain('listPublicMultiplayerRooms(')
    expect(cronMigration).toContain("'activeRooms'")
    expect(cronMigration).toContain("room.status in ('drafting', 'ready', 'live')")
    expect(cronMigration).toContain("'lobbyReadyAt'")
    expect(cronMigration).toContain("'dailyChallenge'")
    expect(cronMigration).toContain("'onlineHumans'")
    expect(cronMigration).toContain("'memberRoom'")
    expect(cronMigration).toContain("'hostName'")
    expect(fn).toContain("room.host_player_id !== playerId && !lobbyExpired(room)")
    expect(fn).toContain('onlineHumans < minimumHumans')
    expect(fn).toContain('MULTIPLAYER_DRAFT_TIMEOUT_MS')
    expect(fn).toContain('MULTIPLAYER_ROUND_START_TIMEOUT_MS')
    expect(fn).toContain('MULTIPLAYER_ROUND_READY_TIMEOUT_MS')
    expect(fn).toContain('function roundStartExpired')
    expect(fn).toContain('const autoStartAllowed = roundStartExpired(room)')
    expect(fn).toContain("if (!isHost && !autoStartAllowed) throw new Error('host-only')")
    expect(fn).toContain('finalizeExpiredDraft: (room, players) => finalizeExpiredDraft(admin, room, players)')
    expect(fn).toContain('await reconcileRoomPresence(admin, room)')
    expect(fn).toContain('buildAuthoritativeMultiplayerAutoDraftsWithFallback(room, claimedPlayers, cpuReplayPools(room, replayPools))')
    // The stars fallback is in the shell both room runtimes run (_shared/multiplayerAutoDrafts.ts).
    const autoDrafts = readFileSync(join(process.cwd(), 'supabase/functions/_shared/multiplayerAutoDrafts.ts'), 'utf8')
    expect(fn).toContain('return buildAutoDraftsWithStarsFallback({ buildAuthoritativeMultiplayerAutoDrafts }, room, players, replayPools, (message) => {')
    expect(autoDrafts).toContain("if (roomSettings(room).stars !== true || !message.startsWith('cpu-draft-failed:')) throw error")
    expect(autoDrafts).toContain("settings: { ...roomSettings(room), stars: false }")
    expect(fn).toContain('star auto-draft pool exhausted, using full-pool CPU fallback')
    expect(fn).toContain('const replayPools = await multiplayerReplayPool(admin, room)')
    expect(fn).toContain('missing-cpu-draft')
    expect(fn).toContain('missing-human-fallback-draft')
    expect(fn).toContain('liveReadyExpired(currentRoom)')
    expect(fn).toContain('liveBroadcastExpired(currentRoom)')
    expect(roomSession).toContain('function liveBroadcastMinutes')
    expect(roomSession).toContain('Array.isArray(liveState.fixtures)')
    expect(roomSession).toContain('Math.max(stateMinutes, Math.min(240, fixtureMinutes))')
    expect(fn).toContain('if (!liveBroadcastExpired(currentRoom)) return')
    expect(roomSession).toContain('export function activeLiveHumans')
    expect(fn).toContain('function onlineHumanPlayers')
    expect(securityMigration).toContain("v_room.status <> 'lobby' and v_online_count = 0")
    expect(securityMigration).toContain("status = 'finished', host_player_id = null")
    expect(fn).toContain('function liveMajorityReady')
    // Every formation the client offers must be in the server whitelist, or the server silently
    // rewrites it to the default and the player's choice "doesn't stick" (real report, 30/07).
    const whitelistMatch = fn.match(/const VALID_FORMATION_IDS = new Set\(\[([^\]]+)\]\)/)
    expect(whitelistMatch).not.toBeNull()
    const serverFormationIds = new Set(whitelistMatch![1].split(',').map((id) => id.trim().replace(/'/g, '')))
    for (const formation of FORMATIONS) {
      expect(serverFormationIds.has(formation.id), `server missing formation ${formation.id}`).toBe(true)
    }
    expect(cronMigration).toContain("'stars', coalesce(counted.settings->'stars' = 'true'::jsonb, false)")
    expect(fn).toContain('liveReadyInfo(liveState, players)')
    expect(fn).toContain("p.draft_status !== 'left' && p.is_cpu !== true")
    expect(liveRound).toContain('events: Array.isArray(f.events)')
    expect(liveRound).toContain('groupId: text(f.groupId)')
    expect(liveRound).toContain('tieId: text(f.tieId)')
    expect(liveRound).toContain('tieLeg: cleanTieLeg(f.tieLeg)')
    expect(liveRound).toContain('aggregateHomeGoals: nullableStat(f.aggregateHomeGoals')
    expect(liveRound).toContain('const shootout = Array.isArray(f.shootout)')
    expect(liveRound).toContain('const inferredBroadcastDuration = duration + shootout.length * PENALTY_KICK_BROADCAST_MINUTES')
    expect(liveRound).toContain('broadcastDuration')
    expect(liveRound).toContain('incidents: Array.isArray(f.incidents)')
    expect(liveRound).toContain('penalty: e.penalty === true')
    expect(liveRound).toContain('holdMs: stat(state.holdMs')
    expect(liveRound).toContain('knockoutStageLabel: text(state.knockoutStageLabel)')
    expect(liveRound).toContain('knockoutLeg: cleanTieLeg(state.knockoutLeg)')
    expect(liveRound).toContain('eliminationLabels: textMap(state.eliminationLabels)')
    expect(liveRound).toContain('humanEliminationPhase')
    expect(roomSession).toContain('+ boundedInteger(timingState.holdMs')
    expect(liveRound).toContain('duration: duration == null ? fallbackDuration')
    expect(fn).toContain("message === 'unauthorized' ? 401 : 200")
    expect(liveRound).toContain('bracket: Array.isArray(state.bracket)')
    expect(liveRound).toContain('tournamentComplete: state.tournamentComplete === true')
    expect(liveRound).toContain('groups: Array.isArray(state.groups)')
    expect(liveRound).toContain('scorers: Array.isArray(state.scorers)')
    expect(liveRound).toContain("speed: state.speed === 'fast' ? 'fast' : 'normal'")
    expect(liveRound).toContain('return maybeCompleteRoundRobinLiveState(room, players, {')
    expect(fn).toContain("if (room.status === 'live')")
    expect(fn).toContain("body.speed === 'fast' || (body.speed === undefined && record(body.liveState).speed === 'fast')")
  })

  it('scopes the multiplayer live clock to the current round snapshot', () => {
    const screen = readFileSync(join(process.cwd(), 'src/screens/Multiplayer.tsx'), 'utf8')
    const broadcast = readFileSync(join(process.cwd(), 'src/components/Broadcast.tsx'), 'utf8')
    const multiplayerBroadcast = readFileSync(join(process.cwd(), 'src/components/MultiplayerBroadcast.tsx'), 'utf8')
    const client = readFileSync(join(process.cwd(), 'src/multiplayerClient.ts'), 'utf8')
    const draftSync = readFileSync(join(process.cwd(), 'src/multiplayerDraftSync.ts'), 'utf8')
    const polling = readFileSync(join(process.cwd(), 'src/multiplayerPolling.ts'), 'utf8')
    const css = readFileSync(join(process.cwd(), 'src/index.css'), 'utf8')
    const migration = readFileSync(join(process.cwd(), 'supabase/migrations/0018_multiplayer_one_player_per_user.sql'), 'utf8')
    expect(client).toContain('RETRY_DELAYS_MS')
    expect(client).toContain('REQUEST_TIMEOUT_MS')
    expect(client).toContain('request-timeout')
    expect(client).toContain("} from './multiplayerPolling'")
    expect(client).toContain('multiplayerNextDeadlineDelayMs')
    expect(client).toContain('multiplayerRoomPhaseCritical')
    expect(polling).toContain('criticalFallbackForegroundMs: 10_000')
    expect(polling).toContain('roomJitterMs: 2_500')
    expect(client).toContain('const base = multiplayerSafetyPollBaseMs(realtimeConnected, hidden(), multiplayerRoomPhaseCritical(room))')
    expect(client).toContain('const deadlineDelay = hidden() ? null : multiplayerNextDeadlineDelayMs(room)')
    expect(client).toContain('scheduleResubscribe')
    expect(client).toContain('clearResubscribeTimer()')
    expect(client).not.toContain('postgres_changes')
    expect(client).toContain("channel(`multiplayer-room:${options.roomId}`, { config: { private: true } })")
    expect(client).toContain(".on('broadcast', { event: 'room_changed' }, invalidateRoom)")
    expect(client).toContain(".on('broadcast', { event: 'chat_changed' }, invalidateChat)")
    expect(client).toContain("status === 'SUBSCRIBED'")
    expect(client).toContain("status === 'CHANNEL_ERROR'")
    expect(client).toContain('await supabase.realtime.setAuth()')
    expect(client).toContain('BROADCAST_INVALIDATION_COOLDOWN_MS = 1_500')
    expect(client).toContain('type MultiplayerRoomSummary')
    expect(client).toContain('rooms?: MultiplayerRoomSummary[]')
    expect(client).toContain('activeRooms?: MultiplayerRoomSummary[]')
    expect(polling).toContain('export function multiplayerJitteredDelay')
    expect(client).toContain('const backoff = Math.min(snapshotErrors, 3)')
    expect(client).toContain('snapshotTimer = setTimeout(() => { void refreshSnapshot() }, nextSnapshotDelay())')
    expect(client).not.toContain('timer = setInterval(() => { void refresh() }, ROOM_POLL_FALLBACK_MS)')
    expect(client).toContain('transientFunctionError')
    expect(client).toContain('canRetryAction')
    expect(client).toContain('draftOps?: MultiplayerDraftTraceOp[]')
    const retryableBlock = client.slice(client.indexOf('const retryableActions'), client.indexOf('function sleep'))
    expect(retryableBlock).not.toContain("'list_public'")
    expect(retryableBlock).not.toContain("'get_room'")
    expect(retryableBlock).not.toContain("'list_chat'")
    expect(retryableBlock).not.toContain("'heartbeat'")
    expect(migration).toContain('multiplayer_players_one_active_user_per_room_idx')
    expect(migration).toContain('multiplayer_rooms_client_request_idx')
    expect(migration).toContain('multiplayer_chat_messages_client_message_idx')
    expect(screen).toContain('<BroadcastClock')
    expect(screen).toContain('clockKey={liveRoundKey ??')
    expect(screen).toContain('getClock={(broadcastNow) => liveCreatedAt')
    expect(broadcast).toContain('useEffect(() => {\n    setNow(nowSource())\n  }, [clockKey, nowSource])')
    expect(screen).toContain('const [playersOpen, setPlayersOpen] = useState(true)')
    expect(screen).not.toContain("setPlayersOpen(room.status === 'lobby')")
    expect(screen).toContain("useState<MultiplayerVisibility>('public')")
    expect(screen).toContain('FINISHED_ROOM_AUTO_ABANDON_MS')
    expect(screen).toContain("room.status !== 'finished'")
    expect(screen).toContain("abandon: true")
    expect(screen).toContain('useState(initialMultiplayerPreferences.formationId)')
    expect(screen).toContain("const MULTIPLAYER_PREFERENCES_KEY = '38-0:multiplayer-preferences'")
    expect(screen).toContain('mpl-option-formation')
    expect(screen).toContain('formationId,')
    expect(screen).toContain('multiplayerPlayerFormationId(me, room)')
    // The name a room request carries: the nick of the editor, unless the name filter refuses it.
    expect(screen).toContain("const roomProfileName = profileNameNotAllowed ? '' : profileName")
    expect(screen).toContain('displayName: roomProfileName || undefined')
    expect(screen).not.toContain('displayName: profileName || undefined')
    expect(screen).toContain('liveRoundKey')
    expect(screen).toContain('multiplayerFixtureHoldEvents')
    expect(screen).toContain('multiplayerLiveStateBroadcastComplete')
    expect(screen).toContain('liveTableRows')
    expect(screen).toContain('const liveClock = liveCreatedAt && liveRoundKey')
    expect(screen).toContain('revealedMultiplayerLiveState')
    expect(screen).toContain('const finalLiveRound = liveState?.tournamentComplete === true')
    expect(screen).toContain('finalLiveRound ?')
    expect(screen).toContain('Aguarde o apito final')
    expect(screen).toContain('multiplayerVisibleBracketRounds')
    expect(screen).toContain('shouldRenderMultiplayerBracket')
    expect(screen).toContain('shouldRenderMultiplayerTables')
    expect(screen).toContain('!liveComplete')
    expect(screen).toContain('const alreadyEliminatedSpectator')
    expect(screen).toContain('liveComplete || alreadyEliminatedSpectator')
    expect(screen).toContain('(!liveState || liveComplete) && nextMultiplayerRoundAvailable')
    expect(screen).toContain('shareMultiplayerTo')
    expect(screen).toContain('social-wa')
    expect(screen).toContain('tweetIntentUrl')
    expect(polling).toContain('publicRoomRefreshMs: 180_000')
    expect(polling).not.toContain('publicRoomRefreshBackgroundMs')
    expect(polling).toContain('publicRoomRefreshJitterMs: 10_000')
    expect(screen).toContain("import { MULTIPLAYER_POLLING, multiplayerJitteredDelay, multiplayerLobbyAutoStartKey } from '../multiplayerPolling'")
    expect(polling).toContain('heartbeatJitterMs: 5_000')
    expect(screen).toContain('PLAYER_AFK_AFTER_MS = 2 * 60_000')
    expect(screen).toContain('lastActivityAtRef')
    expect(screen).toContain('const playerIdleForMs = useCallback(')
    expect(screen).toContain('return { idle: idleForMs > 0, idleForMs }')
    expect(screen).toContain('function sortRoomSummaries')
    expect(screen).toContain('useState<MultiplayerRoomSummary[]>([])')
    expect(screen).toContain('setRooms(sortRoomSummaries(res.rooms ?? []))')
    expect(screen).toContain('if (hidden()) return')
    expect(screen).toContain('multiplayerJitteredDelay(')
    expect(screen).toContain('MULTIPLAYER_POLLING.publicRoomRefreshMs * (2 ** backoff)')
    expect(screen).toContain('void connectMultiplayerRoom({')
    expect(screen).toContain('getCachedSnapshot: () => snapshotRef.current')
    expect(screen).not.toContain('chatPollRescheduleRef')
    expect(screen).not.toContain('postgres_changes')
    expect(screen).not.toContain('window.setInterval(() => { void refresh() }')
    expect(screen).toContain('clientRequestId')
    expect(screen).toContain('clientMessageId: clientRequestId')
    expect(screen).toContain('onChat: (messages, incoming) => appendChatMessages(connectionRoomId, messages, incoming)')
    expect(screen).toContain("onTraceReroll={() => draftSyncRef.current?.record(['r'])}")
    expect(screen).toContain("onTracePick={(playerIndex, slotIndex) => draftSyncRef.current?.record(['p', playerIndex, slotIndex])}")
    expect(screen).toContain('const draftOps = draftSyncRef.current?.operations() ?? []')
    expect(screen).toContain('await draftSyncRef.current?.flush()')
    expect(draftSync).toContain("multiplayerRequest('draft_progress'")
    expect(draftSync).toContain('picksCount,')
    expect(screen).toContain('mpl-board-live')
    expect(screen).toContain('O modo está sendo desenvolvido ao vivo, com feedback dos usuários. Instabilidades são esperadas. Achou bug?')
    expect(screen).not.toContain('Campeonato cheio com humanos + CPU. Achou bug?')
    expect(screen).not.toContain('BETA | APENAS MEMBROS')
    expect(screen).not.toContain('Temporariamente, só enquanto atualizamos e estabilizamos os servidores.')
    expect(screen).not.toContain('members-only')
    expect(screen).toContain('restoreInitialRoomRef')
    expect(screen).toContain('Reconectando à sala')
    expect(screen).toContain('loadMultiplayerSessions')
    expect(screen).toContain('removeMultiplayerSession')
    expect(screen).toContain('clearMultiplayerSessions')
    expect(screen).toContain('vagas ativas')
    expect(screen).toContain('Voltar para sala')
    expect(screen).toContain('Abandonar')
    expect(screen).toContain("const shouldForgetSeat = room?.status === 'lobby' || room?.status === 'finished'")
    expect(screen).toContain("abandon: room.status === 'finished'")
    expect(screen).toContain('isExpiredMultiplayerSessionError')
    expect(screen).toContain('sortRoomSummaries')
    expect(screen).toContain('function publicLobbyTimerText')
    expect(screen).toContain('o cronômetro arma quando tiver ${minimumHumans}.')
    expect(screen).toContain('Começa em ${formatClock(msLeft)}')
    expect(screen).toContain('mpl-room-timer')
    expect(screen).toContain('member-host-public')
    expect(screen).toContain('summary.memberRoom || summary.hostIsMember')
    expect(screen).toContain('sala de membro')
    expect(screen).toContain('mpl-room-host')
    expect(screen).toContain('lobbyReadyAt')
    expect(screen).toContain('host-badge')
    expect(screen).toContain('Host da sala')
    expect(screen).toContain('admin-badge')
    expect(screen).toContain('adminPlayerIds')
    expect(screen).toContain('nextMultiplayerOpponent')
    expect(screen).toContain('next-opponent-chip')
    expect(screen).toContain('renderNextOpponentChip(nextOpponent')
    expect(screen).toContain('onSelect(nextOpponent.id)')
    expect(screen).toContain('mpl-nick-row')
    expect(screen).toContain('mpl-nick-status')
    expect(screen).toContain('profileNameConfirmed')
    expect(screen).toContain('auth.updateDisplayName(name)')
    expect(screen).toContain('profileNameMsLeft')
    expect(screen).not.toContain('Seu nome')
    expect(screen).toContain('member-room-badge')
    expect(screen).toContain('is-member')
    expect(screen).toContain('multiplayer-roster-panel')
    const roomGridIndex = screen.indexOf('<div className="multiplayer-room-grid">')
    // The panel of the page, not the row of the settings sheet (that one starts with `isHost &&`).
    const readyPanelIndex = screen.indexOf("{room.status === 'ready' && !showLiveReplay")
    // The roster panel is built once (the page and the app shell both place it) and placed here.
    expect(screen).toContain('const rosterPanel = room && renderRosterPanel(rosterPlayers, selectedRosterPlayer, me?.id, setSelectedRosterPlayerId, multiplayerRosterRevealReady(room.status), room.settings?.encyclopedia === true)')
    const rosterPanelIndex = screen.indexOf('{rosterPanel}')
    const rankingPanelIndex = screen.indexOf('<MultiplayerRoomRanking liveState={revealedLiveState}')
    const sidePanelIndex = screen.indexOf('<aside className="multiplayer-live-side multiplayer-room-side">')
    // The table panel is built once (roomTableAside) and placed after the match: in the first tab of
    // the page, and in the app shell under the matches or in the segment "Table".
    expect(screen).toContain('const roomTableAside = room && (\n    <aside className="multiplayer-live-side multiplayer-room-side">')
    const sidePlacedUnderMatchesIndex = screen.indexOf('{roomTableAside}')
    const sidePlacedInTabIndex = screen.indexOf('{!roomTableUnderMatches && roomTableAside}')
    const railPanelIndex = screen.indexOf('className="ad-multiplayer-rail"')
    const tablesPanelIndex = screen.indexOf('{showLiveTables && revealedLiveState && renderMultiplayerTables')
    const nextRoundPanelIndex = screen.indexOf('{renderMultiplayerNextRoundPanel(')
    const bracketPanelIndex = screen.indexOf('{showLiveBracket && revealedLiveState && renderMultiplayerBracket')
    expect(readyPanelIndex).toBeGreaterThan(roomGridIndex)
    expect(rosterPanelIndex).toBeGreaterThan(readyPanelIndex)
    expect(rankingPanelIndex).toBeGreaterThan(rosterPanelIndex)
    expect(sidePlacedUnderMatchesIndex).toBeGreaterThan(readyPanelIndex)
    expect(sidePlacedInTabIndex).toBeGreaterThan(sidePlacedUnderMatchesIndex)
    expect(rosterPanelIndex).toBeGreaterThan(sidePlacedInTabIndex)
    expect(railPanelIndex).toBeGreaterThan(sidePlacedInTabIndex)
    expect(tablesPanelIndex).toBeGreaterThan(sidePanelIndex)
    expect(nextRoundPanelIndex).toBeGreaterThan(tablesPanelIndex)
    expect(bracketPanelIndex).toBeGreaterThan(nextRoundPanelIndex)
    expect(screen).not.toContain('(e) => setMsg(e.message)')
    expect(screen).toContain("multiplayerRequest('join_room'")
    expect(screen).toContain('spectatorFixture')
    expect(screen).toContain('setSpectatorFixture({ key: liveRoundKey, fixtureId: fixture.id })')
    expect(screen).toContain('canSpectateOtherFixtures')
    expect(screen).toContain('selectedFixtureId')
    expect(screen).toContain('mpl-board')
    expect(screen).toContain('activeRooms')
    expect(screen).toContain('is-watch')
    expect(screen).toContain('Em andamento — assista ao vivo')
    expect(screen).toContain('lobbyMsLeft')
    expect(screen).toContain('enoughHumansToStart')
    expect(screen).toContain('room-needs-players')
    expect(screen).toContain('👥 {onlineHumanCount}/{roomMinimumHumans}')
    expect(screen).toContain('Tempo restante para os drafts')
    expect(screen).toContain('autoLobbyStartRef')
    expect(screen).toContain('startRoomDraft(true)')
    expect(screen).toContain("if (!room || isSpectating || !session || room.status !== 'ready' || !canStartLiveRound || busy) return")
    expect(screen).toContain('multiplayer-chat')
    expect(screen).toContain('chat-fab')
    expect(screen).toContain('chat-unread-dot')
    expect(screen).toContain('chatMessagesRef')
    expect(screen).toContain('requestAnimationFrame')
    expect(screen).toContain('node.scrollTop = node.scrollHeight')
    expect(screen).toContain('send_chat')
    expect(client).toContain("multiplayerRequest('list_chat'")
    expect(screen).not.toContain("table: 'multiplayer_chat_messages'")
    expect(screen).toContain('teamNameLabel')
    // One shared component renders the badge for both paid tiers.
    expect(screen).toContain('MembershipBadge')
    expect(screen).toContain('team-name-label')
    expect(screen).toContain('member-flourish')
    expect(screen).toContain('broadcast-team-label ${isMember')
    expect(screen).toContain('memberFixture ? \'has-member\'')
    expect(screen).toContain('memberTie ? \'member-tie\'')
    expect(screen).toContain('is-member-roster')
    expect(screen).toContain('championIsMember')
    expect(screen).toContain('member-victory-chip')
    expect(screen).toContain('member-victory-flourish')
    expect(screen).toContain('multiplayerSnapshotTransitionEvents')
    expect(screen).toContain('PendingRoomEvent')
    expect(screen).toContain('pendingEvents.push({ roundKey, event })')
    expect(screen).toContain('releaseRoomEvents(releasableEvents.map((item) => item.event))')
    expect(screen).toContain('roomEventChatMessage(chatRoomId, event)')
    expect(screen).toContain('chatTimeline.map((message)')
    expect(screen).not.toContain('renderRoomEventFeed')
    // The lobby lock reads the tier the account lacks (src/multiplayerCreateLock.ts) and the surface of
    // that lock from the shared helper of membershipCopy: a Patrono lock takes the Patrono surface.
    expect(screen).toContain('const createMissingTier = multiplayerCreateMissingTier(competition, auth)')
    expect(screen).toContain("const surface = multiplayerCreateUpsellSurface(lockedCompetition, multiplayerCreateMissingTier(lockedCompetition, auth) ?? 'member')")
    expect(screen).not.toContain('multiplayerCompetitionUpsellSurface(')
    expect(screen).toContain('Criar sala de ${lockedCompetitionName} é vantagem de membro${lobbyPriceNote}.')
    const membershipCopy = readFileSync(join(process.cwd(), 'src/membershipCopy.ts'), 'utf8')
    for (const surface of ['multiplayer_champions', 'multiplayer_euro', 'multiplayer_libertadores', 'multiplayer_copaamerica', 'multiplayer_clubworldcup', 'multiplayer_bundesliga', 'multiplayer_seriea', 'multiplayer_ligue1', 'multiplayer_sudamericana']) {
      expect(membershipCopy).toContain(`'${surface}'`)
    }
    // Every competition card is a button that selects its competition.
    const competitionCards = screen.slice(screen.indexOf('const LOBBY_COMPETITION_KEYS'), screen.indexOf('function lobbyCompetitionNames'))
    for (const key of ['worldcup', 'brasileirao', 'english', 'bundesliga', 'seriea', 'ligue1', 'champions', 'libertadores', 'sudamericana', 'euro', 'clubworldcup', 'copaamerica']) {
      expect(competitionCards).toContain(`'${key}'`)
    }
    expect(screen).toContain('onClick={() => chooseCompetition(target)}')
    expect(css).toContain('.team-name-label.is-member .team-name-copy')
    expect(css).toContain('.broadcast-team-label.is-member')
    expect(css).toContain('text-decoration-line: none !important')
    expect(css).toContain('.live-ticker-row.has-member')
    expect(css).toContain('.chat-line.is-system')
    expect(css).not.toContain('.room-event-feed')
    expect(css).toContain('.multiplayer-locked-create')
    expect(css).toContain('.bracket .tie-row.member-tie')
    expect(css).toContain('.multiplayer-roster-panel.is-member-roster')
    expect(css).toContain('.member-victory-flourish')
    expect(multiplayerBroadcast).toContain('Você ganhou a Final!')
    expect(multiplayerBroadcast).toContain('Você perdeu a Final.')
  })
})

function writeRpcSessionRoom(overrides: RoomSessionRow = {}): RoomSessionRow {
  return {
    id: 'room-1',
    code: 'ABC123',
    capacity: 2,
    status: 'drafting',
    engine_version: ENGINE_VERSION,
    host_player_id: 'player-1',
    settings: {},
    updated_at: '2026-09-02T12:00:00.000Z',
    ...overrides,
  }
}

function writeRpcSessionPlayer(tokenHash: string): RoomSessionRow {
  return {
    id: 'player-1',
    room_id: 'room-1',
    slot_number: 1,
    auth_user_id: 'user-1',
    guest_token_hash: tokenHash,
    draft_status: 'drafting',
    is_cpu: false,
    joined_at: '2026-09-02T12:00:00.000Z',
    last_seen_at: '2026-09-02T12:00:00.000Z',
  }
}

function writeRpcFakeDb(roomRow: RoomSessionRow, playerRow: RoomSessionRow) {
  const calls = { readRoom: 0, reconcile: 0 }
  const db: RoomSessionDb = {
    async readRoom() {
      calls.readRoom += 1
      return { room: roomRow, players: [playerRow] }
    },
    async readPlayers() {
      return [playerRow]
    },
    async readFrames() {
      return new Map()
    },
    async reconcile() {
      calls.reconcile += 1
      return roomRow
    },
    async closeIncompatibleRoom() {},
  }
  return { db, calls }
}

function writeRpcFakeAdapter(result: Record<string, unknown> = {}) {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = []
  const adapter: MultiplayerWriteRpcAdapter = {
    async call(name, args) {
      calls.push({ name, args })
      return result
    },
  }
  return { adapter, calls }
}

describe('multiplayer write RPC call budget', () => {
  it.each(['draft-abandoned', 'rate-limit', 'player-left'])(
    'translates the committed draft failure %s without another RPC', async (error) => {
      const { adapter, calls } = writeRpcFakeAdapter({ error })
      await expect(recordMultiplayerDraftProgress(adapter, {})).rejects.toThrow(error)
      expect(calls).toHaveLength(1)
    },
  )
  async function authenticatedSession(status = 'drafting') {
    const token = 'session-secret'
    const tokenHash = await multiplayerRoomTokenHash(token)
    const playerRow = writeRpcSessionPlayer(tokenHash)
    const fake = writeRpcFakeDb(writeRpcSessionRoom({ status }), playerRow)
    const session = await loadRoomSession(fake.db, 'ABC123', {
      playerId: 'player-1',
      playerToken: token,
      authUserId: 'user-1',
      requirePlayer: true,
      engineVersion: ENGINE_VERSION,
    })
    return { ...fake, session }
  }

  it('records draft progress with one session read and one RPC', async () => {
    const { calls: dbCalls, session } = await authenticatedSession()
    const { adapter, calls: rpcCalls } = writeRpcFakeAdapter({ updated: true })

    await recordMultiplayerDraftProgress(adapter, { p_room_id: session.room.id })

    expect(dbCalls.readRoom + rpcCalls.length).toBeLessThanOrEqual(2)
    expect(rpcCalls.map((call) => call.name)).toEqual(['record_multiplayer_draft_progress'])
  })

  it('sends chat with one session read and one RPC', async () => {
    const { calls: dbCalls, session } = await authenticatedSession('lobby')
    const { adapter, calls: rpcCalls } = writeRpcFakeAdapter({ message: { id: 'message-1' } })

    await sendMultiplayerChat(adapter, { p_room_id: session.room.id })

    expect(dbCalls.readRoom + rpcCalls.length).toBeLessThanOrEqual(2)
    expect(rpcCalls.map((call) => call.name)).toEqual(['multiplayer_chat_send'])
  })

  it('beats non-lobby presence in two calls without reconciliation', async () => {
    const { calls: dbCalls, session } = await authenticatedSession()
    const { adapter, calls: rpcCalls } = writeRpcFakeAdapter({ status: 'drafting', settle_due: false })

    await beatMultiplayerPresence(adapter, { p_room_id: session.room.id })

    expect(dbCalls.readRoom + rpcCalls.length).toBeLessThanOrEqual(2)
    expect(dbCalls.reconcile).toBe(0)
    expect(rpcCalls.map((call) => call.name)).toEqual(['multiplayer_presence_beat'])
  })

  it('lists public rooms with one RPC', async () => {
    const { adapter, calls } = writeRpcFakeAdapter({ rooms: [], activeRooms: [] })

    await listPublicMultiplayerRooms(adapter, '2026-09-02T12:00:00.000Z')

    expect(calls.map((call) => call.name)).toEqual(['list_public_multiplayer_rooms'])
  })
})

describe('lobby countdown minimum', () => {
  it('keeps the SQL lobby-arm threshold fed by the TS minimum, never hardcoded', () => {
    const fn = readFileSync(join(process.cwd(), 'supabase/functions/multiplayer-room/index.ts'), 'utf8')
    expect(fn).toContain('p_min_humans: roomMinimumHumans(room)')

    const migration = readFileSync(
      join(process.cwd(), 'supabase/migrations/0071_lobby_timer_min_humans.sql'), 'utf8')
    expect(migration).toContain('v_online_count >= p_min_humans')
    expect(migration).toContain('p_min_humans integer default 2')
    expect(migration).toContain('drop function if exists public.reconcile_multiplayer_room_presence(uuid, timestamptz, timestamptz, timestamptz, uuid);')
  })
})

describe('Weekend League knockout', () => {
  it.each(Array.from({ length: 33 }, (_, i) => i))('seeds %i humans with the minimum human encounters in round one and server parity', (humans) => {
    const entrants = Array.from({ length: 32 }, (_, i) => player(i + 1, { is_cpu: i >= humans }))
    const current = room({ competition: 'weekend', mode: 'copadobrasil', capacity: 32, engine_version: ENGINE_VERSION, settings: { weekendSeededHumans: true } })
    const first = buildMultiplayerLiveRound(current, entrants, 'fast')!
    const humanIds = new Set(entrants.filter(p => !p.is_cpu).map(p => p.id))
    const humanTies = first.fixtures.filter(f => humanIds.has(f.homePlayerId) && humanIds.has(f.awayPlayerId))
    expect(humanTies).toHaveLength(Math.max(0, humans - 16))
    const pairedIds = first.fixtures.flatMap(f => [f.homePlayerId, f.awayPlayerId])
    expect(new Set(pairedIds).size).toBe(32)
    if (humans === 2) {
      const halves = first.fixtures.flatMap((f, i) => humanIds.has(f.homePlayerId) || humanIds.has(f.awayPlayerId) ? [Math.floor(i / 8)] : [])
      expect(halves.sort()).toEqual([0, 1])
    }
    const authoritative = buildAuthoritativeMultiplayerLiveRound(current, entrants, 'fast')!
    expect({ ...authoritative, createdAt: '' }).toEqual({ ...first, createdAt: '' })
  })

  it('plays 32 seats through ten legs, including a two-legged final, with server parity', () => {
    const entrants = Array.from({ length: 32 }, (_, i) => player(i + 1))
    let current = room({ competition: 'weekend', mode: 'copadobrasil', capacity: 32, engine_version: ENGINE_VERSION })
    for (let leg = 0; leg < 10; leg++) {
      expect(nextMultiplayerRoundAvailable(current, entrants)).toBe(true)
      const next = buildMultiplayerLiveRound(current, entrants, 'fast')!
      expect(next).not.toBeNull()
      expect(next.knockoutLeg).toBe(leg % 2 + 1)
      expect(next.fixtures).toHaveLength(16 / 2 ** Math.floor(leg / 2))
      expect(next.advancingPlayerIds).toHaveLength(32 / 2 ** Math.floor((leg + 1) / 2))
      const authoritative = buildAuthoritativeMultiplayerLiveRound(current, entrants, 'fast')!
      expect({ ...authoritative, createdAt: '' }).toEqual({ ...next, createdAt: '' })
      expect(next.tournamentComplete === true).toBe(leg === 9)
      current = { ...current, current_round: leg + 1, live_state: next }
    }
    expect(current.live_state?.championPlayerId).toBeTruthy()
    expect(current.live_state?.bracket).toHaveLength(5)
    expect(nextMultiplayerRoundAvailable(current, entrants)).toBe(false)
    expect(buildMultiplayerLiveRound(current, entrants)).toBeNull()
  })

  it('finishes the CPU remainder with the same two-leg format when all humans leave', () => {
    const entrants = Array.from({ length: 32 }, (_, i) => player(i + 1, { is_cpu: true }))
    let current = room({ competition: 'weekend', mode: 'copadobrasil', capacity: 32, engine_version: ENGINE_VERSION })
    const first = buildMultiplayerLiveRound(current, entrants, 'fast')!
    current = { ...current, current_round: 1, live_state: first }
    const preview = buildMultiplayerLiveRound(current, entrants, 'fast')!
    const eliminated = preview.eliminatedPlayerIds![0]
    const withHuman = entrants.map((p) => ({ ...p, is_cpu: p.id !== eliminated }))
    const complete = buildMultiplayerLiveRound(current, withHuman, 'fast')!
    expect(complete.tournamentComplete).toBe(true)
    expect(complete.championPlayerId).toBeTruthy()
    expect(complete.bracket).toHaveLength(5)
    expect(complete.bracket?.at(-1)?.fixtures.map((f) => f.tieLeg)).toEqual([1, 2])
  })
})
