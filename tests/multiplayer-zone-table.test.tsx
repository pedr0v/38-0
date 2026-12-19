// @vitest-environment jsdom
//
// The table of a league room, on the room page, drawn from the round the server stores. A room of
// the Argentine league or of MLS plays in two zones of 15: the page shows the viewer's zone with its
// 15 clubs, during the broadcast of a round and after it, and the other zone through the selector.
// Liga MX (18) and the Brasileirão Mata-Mata (26) show one table with every club.
//
// The round is the one the legacy runtime stores: simulateLiveRound
// (supabase/functions/_shared/multiplayerLiveRound.ts) over the engine bundle, round after round
// with the previous live_state, as advanceLiveRound does. The screen is the real one over a mocked
// client, as in tests/haptic-map-room.test.tsx.
import './dom-setup'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AppShellProvider } from '../src/appShell'
import { AuthCtx, type AuthValue } from '../src/authContext'
import { ENGINE_VERSION } from '../src/engine/engineVersion'
import { leagueProfile, regularPhaseShape } from '../src/engine/leagues'
import { setLang } from '../src/i18n'
import {
  MULTIPLAYER_ROOM_SIZES,
  multiplayerCompetitionConfig,
  type MultiplayerCompetition,
  type MultiplayerSession,
  type MultiplayerSnapshot,
} from '../src/multiplayer'
import type { RoomConnectionHandlers } from '../src/multiplayerClient'
import { Multiplayer } from '../src/screens/Multiplayer'
import { resetServerClock } from '../src/serverClock'
import { simulateLiveRound } from '../supabase/functions/_shared/multiplayerLiveRound.ts'
// The engine bundle with its limits, as both room runtimes load it.
import { roomEngine as engine } from '../workers/mp-rooms/src/roomDeps.ts'
import { SEASON_7_DAY, openSeason7, setCreateLockClock } from './season7'

type Row = Record<string, unknown>
type Zone = { id: string; playerIds: string[]; table: Row[] }

const room = vi.hoisted(() => ({
  request: vi.fn(),
  handlers: null as RoomConnectionHandlers | null,
  sessions: new Map<string, { roomCode: string; playerId: string; playerToken: string }>(),
}))

vi.mock('@capacitor/app', () => ({ App: { addListener: vi.fn(async () => ({ remove: async () => {} })) } }))
vi.mock('../src/lib/supabase', () => ({ getSupabase: vi.fn(async () => null) }))
vi.mock('../src/multiplayerClient', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/multiplayerClient')>()),
  multiplayerRequest: room.request,
  fetchMyMultiplayerRooms: vi.fn(async () => ({ ok: true, rooms: [] })),
  clearMultiplayerSessions: vi.fn(() => room.sessions.clear()),
  loadMultiplayerSessions: vi.fn(() => Array.from(room.sessions.values())),
  loadMultiplayerSession: vi.fn((code: string) => room.sessions.get(code.toUpperCase()) ?? null),
  removeMultiplayerSession: vi.fn((code: string) => room.sessions.delete(code.toUpperCase())),
  saveMultiplayerSession: vi.fn((session: MultiplayerSession) => room.sessions.set(session.roomCode.toUpperCase(), session)),
  connectMultiplayerRoom: vi.fn(async (_options: unknown, handlers: RoomConnectionHandlers) => {
    room.handlers = handlers
    return { refresh: () => {}, flushChat: () => {}, recover: () => {}, dispose: () => {} }
  }),
}))
vi.mock('../src/friends', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/friends')>()),
  fetchFriendsOverview: vi.fn(async () => ({ ok: true, me: { userKey: 'a'.repeat(64) }, friends: [], incoming: [], outgoing: [], blocked: [] })),
  watchDmInvalidations: vi.fn(() => () => {}),
}))
vi.mock('../src/engine/sound', () => ({
  isSoundOn: () => false,
  playConcededGroan: vi.fn(),
  playFullTimeWhistle: vi.fn(),
  playGoalRoar: vi.fn(),
  playKickoffWhistle: vi.fn(),
  playPenaltyWhistle: vi.fn(),
  toggleSound: () => false,
}))

const ROOM_ID = '11111111-1111-4111-8111-111111111111'
const CODE = 'ZONA234'
const HUMANS = 6
const POSITIONS = ['GOL', 'LD', 'ZAG', 'ZAG', 'LE', 'VOL', 'MEI', 'MEI', 'PD', 'PE', 'CA']
const seatId = (slot: number) => `00000000-0000-4000-8000-${String(slot).padStart(12, '0')}`
const seatName = (slot: number) => slot <= HUMANS ? `Técnica ${slot}` : `Clube ${String(slot).padStart(2, '0')}`

type LeagueRoom = Extract<MultiplayerCompetition, 'argentina' | 'mls' | 'ligamx' | 'brasileirao_knockout'>

// The rows of multiplayer_players: the room of the report, 6 accounts and the rest CPUs.
function playerRows(competition: LeagueRoom): Row[] {
  return Array.from({ length: MULTIPLAYER_ROOM_SIZES[competition][0] }, (_, index) => {
    const slot = index + 1
    return {
      id: seatId(slot),
      room_id: ROOM_ID,
      user_key: null,
      slot_number: slot,
      display_name: seatName(slot),
      draft_status: 'confirmed',
      is_cpu: slot > HUMANS,
      picks_count: 11,
      average: 70 + (slot % 15),
      xi: POSITIONS.map((pos, at) => ({ pos, name: `Jogador ${slot}-${at}`, overall: 68 + ((slot * 7 + at * 3) % 26) })),
      formation_id: '4-3-3',
      confirmed_at: '2026-11-30T12:00:00.000Z',
      joined_at: '2026-11-30T12:00:00.000Z',
      last_seen_at: new Date().toISOString(),
    }
  })
}

function roomRow(competition: LeagueRoom, seed: number, currentRound: number, liveState: Row | null): Row {
  return {
    id: ROOM_ID,
    code: CODE,
    visibility: 'private',
    competition,
    ...multiplayerCompetitionConfig(competition),
    capacity: MULTIPLAYER_ROOM_SIZES[competition][0],
    status: 'ready',
    seed,
    engine_version: ENGINE_VERSION,
    host_player_id: seatId(1),
    current_round: currentRound,
    live_state: liveState,
    settings: { roundSpeed: 'fast' },
    created_at: '2026-11-30T12:00:00.000Z',
    updated_at: '2026-11-30T12:00:00.000Z',
    started_at: '2026-11-30T12:00:00.000Z',
  }
}

// The live_state after `rounds` kickoffs, each from the row the previous one left (advanceLiveRound).
function storedRound(competition: LeagueRoom, seed: number, rounds: number): Row {
  const players = playerRows(competition)
  let liveState: Row | null = null
  for (let currentRound = 0; currentRound < rounds; currentRound += 1) {
    liveState = simulateLiveRound(engine, roomRow(competition, seed, currentRound, liveState), players, 'fast', currentRound + 1)
  }
  return liveState!
}

// The zones as the engine draws them for this seed, before the server stores anything.
function drawnZones(competition: LeagueRoom, seed: number): Zone[] {
  const first = engine.buildAuthoritativeMultiplayerLiveRound(roomRow(competition, seed, 0, null), playerRows(competition), 'fast') as Row
  return first.groups as Zone[]
}

// A seed whose zone B has an account drawn after its fourth seat: the viewer of the report, whose
// zone the page could not find while a zone kept only its first four ids.
function reportRoom(competition: 'argentina' | 'mls'): { seed: number; viewer: string; zones: Zone[] } {
  for (let seed = 1; seed < 200; seed += 1) {
    const zones = drawnZones(competition, seed)
    const viewer = zones[1].playerIds.find((id, at) => at >= 4 && Number(id.slice(-12)) <= HUMANS)
    if (viewer) return { seed, viewer, zones }
  }
  throw new Error('no seed puts an account after the fourth seat of zone B')
}

// The snapshot of a room in `live`: `ago` is how long ago the round kicked off.
function liveSnapshot(competition: LeagueRoom, seed: number, liveState: Row, agoMs: number): MultiplayerSnapshot {
  const createdAt = new Date(Date.now() - agoMs).toISOString()
  return {
    room: { ...roomRow(competition, seed, Number(liveState.roundNumber), { ...liveState, createdAt }), status: 'live', updated_at: createdAt },
    players: playerRows(competition),
  } as unknown as MultiplayerSnapshot
}

function authValue(): AuthValue {
  return {
    ready: true,
    paidResolved: true,
    session: null,
    userId: 'user-1',
    email: 'player@test.local',
    isRegistered: true,
    paid: false,
    renewsAt: null,
    patron: false,
    lifetimeMember: false,
    lifetimePatron: false,
    provider: null,
    subscriptionActive: false,
    discordId: null,
    displayName: 'Técnica',
    displayNameChangedAt: null,
    favoriteClub: null,
    favoriteClubPrompted: true,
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
    setFavoriteClub: async () => ({ ok: false }),
  } as AuthValue
}

async function enterRoom(snapshot: MultiplayerSnapshot, viewer: string) {
  room.request.mockImplementation(async (action: string) => {
    if (action === 'join_room') return { ok: true, snapshot, session: { roomCode: CODE, playerId: viewer, playerToken: 'token-1' } }
    if (action === 'list_public') return { ok: true, rooms: [], activeRooms: [] }
    return { ok: true }
  })
  const view = render(
    <AppShellProvider value={false}>
      <div className="app">
        <AuthCtx.Provider value={authValue()}>
          <Multiplayer initialCode={null} onBack={() => {}} onSignIn={() => {}} />
        </AuthCtx.Provider>
      </div>
    </AppShellProvider>,
  )
  fireEvent.change(await screen.findByLabelText('Room code'), { target: { value: CODE } })
  fireEvent.click(screen.getByRole('button', { name: 'Join room' }))
  await waitFor(() => expect(document.querySelector('.multiplayer-screen.room-edition')).not.toBeNull())
  await waitFor(() => expect(room.handlers).not.toBeNull())
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
  await waitFor(() => expect(document.querySelector('.multiplayer-standings-box')).not.toBeNull())
  return view
}

interface ShownRow { place: number; name: string; pts: number; w: number; d: number; l: number; gd: number; me: boolean; top: boolean }

// The standings on the page: every row of the table box.
function shownTable(): { title: string; rows: ShownRow[]; note: string } {
  const box = document.querySelector('.multiplayer-standings-box') as HTMLElement
  const rows = Array.from(box.querySelectorAll('tbody tr')).map((tr) => {
    const cells = Array.from(tr.querySelectorAll('td')).map((td) => td.textContent ?? '')
    return {
      place: Number(cells[0]), name: cells[1], pts: Number(cells[2]), w: Number(cells[3]), d: Number(cells[4]), l: Number(cells[5]), gd: Number(cells[6]),
      me: tr.classList.contains('me'), top: tr.classList.contains('g8'),
    }
  })
  return { title: box.querySelector('h3 .table-title-with-select > span')?.textContent ?? box.querySelector('h3')?.textContent ?? '', rows, note: box.querySelector('.bracket-note')?.textContent ?? '' }
}

const nameOf = (id: string) => seatName(Number(id.slice(-12)))
const byName = (a: string, b: string) => a.localeCompare(b)

beforeEach(() => {
  setLang('en')
  localStorage.clear()
  sessionStorage.clear()
  resetServerClock()
  history.replaceState(null, '', '/multi')
  room.request.mockReset()
  room.handlers = null
  room.sessions.clear()
  Object.defineProperty(window.HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() })
})
beforeEach(openSeason7)
beforeEach(() => setCreateLockClock(SEASON_7_DAY))

describe('the zone table of an Argentina or MLS room', () => {
  for (const competition of ['argentina', 'mls'] as const) {
    // Round 12, the round of the report.
    const ROUND = 12

    it(`${competition}: during the broadcast of round ${ROUND} the viewer's zone shows its 15 clubs, each with its games`, async () => {
      const { seed, viewer, zones } = reportRoom(competition)
      const stored = storedRound(competition, seed, ROUND)
      // Kicked off 2 s ago: the round is on air.
      const view = await enterRoom(liveSnapshot(competition, seed, stored, 2_000), viewer)
      const table = shownTable()
      expect(table.title).toBe('Your zone B')
      expect(table.rows).toHaveLength(15)
      expect(table.rows.map((row) => row.place)).toEqual(Array.from({ length: 15 }, (_, at) => at + 1))
      expect(table.rows.map((row) => row.name).sort(byName)).toEqual(zones[1].playerIds.map(nameOf).sort(byName))
      expect(table.rows.filter((row) => row.me).map((row) => row.name)).toEqual([nameOf(viewer)])
      expect(table.rows.map((row) => row.top)).toEqual(Array.from({ length: 15 }, (_, at) => at < 8))
      expect(table.note).toBe('The top 8 of each zone advance to the knockout stage.')
      // No club with an empty line: the 11 rounds played and the one on air.
      for (const row of table.rows) expect(row.w + row.d + row.l, row.name).toBe(ROUND)

      // The other zone, through the selector: its 15 clubs.
      // The global Element of @cloudflare/workers-types merges into the DOM one, so its
      // HTMLSelectElement no longer overlaps HTMLElement.
      const select = screen.getByLabelText('View zone') as unknown as HTMLSelectElement
      expect(Array.from(select.options).map((option) => option.textContent)).toEqual(['Zone A', 'Zone B'])
      fireEvent.change(select, { target: { value: 'A' } })
      const other = shownTable()
      expect(other.title).toBe('Zone A')
      expect(other.rows).toHaveLength(15)
      expect(other.rows.map((row) => row.name).sort(byName)).toEqual(zones[0].playerIds.map(nameOf).sort(byName))
      expect(other.rows.some((row) => row.me)).toBe(false)
      for (const row of other.rows) expect(row.w + row.d + row.l, row.name).toBe(ROUND)
      view.unmount()
    })

    it(`${competition}: after the broadcast the zone table is the stored one, 15 rows in the order of the league table`, async () => {
      const { seed, viewer, zones } = reportRoom(competition)
      const stored = storedRound(competition, seed, ROUND)
      // Kicked off an hour ago: the broadcast is over.
      const view = await enterRoom(liveSnapshot(competition, seed, stored, 3_600_000), viewer)
      const leagueTable = stored.table as Row[]
      for (const [zoneId, zone] of [['B', zones[1]], ['A', zones[0]]] as const) {
        if (zoneId === 'A') fireEvent.change(screen.getByLabelText('View zone'), { target: { value: 'A' } })
        const expected = leagueTable.filter((row) => zone.playerIds.includes(String(row.playerId)))
        expect(expected).toHaveLength(15)
        const table = shownTable()
        expect(table.title).toBe(zoneId === 'B' ? 'Your zone B' : 'Zone A')
        expect(table.rows.map((row) => ({ name: row.name, pts: row.pts, w: row.w, d: row.d, l: row.l, gd: row.gd }))).toEqual(expected.map((row) => ({
          name: nameOf(String(row.playerId)), pts: row.pts, w: row.w, d: row.d, l: row.l, gd: Number(row.gf) - Number(row.ga),
        })))
        for (const row of table.rows) expect(row.w + row.d + row.l, row.name).toBe(ROUND)
      }
      view.unmount()
    })

    it(`${competition}: the last round of the league phase marks the 8 of each zone that the round of 16 plays`, async () => {
      const { seed, viewer } = reportRoom(competition)
      const leagueRounds = regularPhaseShape(leagueProfile(competition).regularPhase!).rounds
      const stored = storedRound(competition, seed, leagueRounds)
      const advancing = stored.advancingPlayerIds as string[]
      expect(advancing).toHaveLength(16)
      const view = await enterRoom(liveSnapshot(competition, seed, stored, 3_600_000), viewer)
      const shown: string[] = []
      for (const zoneId of ['B', 'A']) {
        if (zoneId === 'A') fireEvent.change(screen.getByLabelText('View zone'), { target: { value: 'A' } })
        const table = shownTable()
        expect(table.rows).toHaveLength(15)
        expect(table.rows.filter((row) => row.top).map((row) => row.place)).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
        shown.push(...table.rows.filter((row) => row.top).map((row) => row.name))
      }
      // The 16 marked on the page are the 16 the server sends to the knockout...
      expect([...shown].sort(byName)).toEqual(advancing.map(nameOf).sort(byName))
      // ... and the 16 of the next round's games.
      const roundOf16 = simulateLiveRound(engine, roomRow(competition, seed, leagueRounds, stored), playerRows(competition), 'fast', leagueRounds + 1)
      expect(roundOf16.phase).toBe('knockout')
      const playing = (roundOf16.fixtures as Row[]).flatMap((fixture) => [String(fixture.homePlayerId), String(fixture.awayPlayerId)])
      expect(playing.map(nameOf).sort(byName)).toEqual([...shown].sort(byName))
      view.unmount()
    })
  }
})

// While a round is on air the table counts the score of each game at that minute, not its final
// score. A game between a club of each zone belongs to both zone tables (the two clubs that rest in
// a round of an odd zone meet, and some rounds are played across the zones only): each table has
// only one of its two clubs, and still follows the game.
describe('the zone table while a round is on air', () => {
  for (const competition of ['argentina', 'mls'] as const) {
    it(`${competition}: at kickoff every club has the record of the previous round plus a goalless draw, a game across the zones included`, async () => {
      const { seed, viewer, zones } = reportRoom(competition)
      const zoneOf = (id: string) => zones.findIndex((zone) => zone.playerIds.includes(id))
      const leagueRounds = regularPhaseShape(leagueProfile(competition).regularPhase!).rounds
      // A round with one game across the zones (the clubs that rest), and a round played across the zones only.
      const across = (state: Row) => (state.fixtures as Row[]).filter((fixture) => zoneOf(String(fixture.homePlayerId)) !== zoneOf(String(fixture.awayPlayerId))).length
      const states = Array.from({ length: leagueRounds }, (_, at) => storedRound(competition, seed, at + 1))
      const restRound = states.findIndex((state, at) => at > 0 && across(state) === 1) + 1
      const interzoneRound = states.findIndex((state, at) => at > 0 && across(state) === 15) + 1
      expect(restRound).toBeGreaterThan(1)
      expect(interzoneRound).toBeGreaterThan(1)

      for (const round of [restRound, interzoneRound]) {
        const before = states[round - 2].table as Row[]
        // The kickoff is 30 s ahead: minute 0, every game 0-0.
        const view = await enterRoom(liveSnapshot(competition, seed, states[round - 1], -30_000), viewer)
        for (const zoneId of ['B', 'A'] as const) {
          if (zoneId === 'A') fireEvent.change(screen.getByLabelText('View zone'), { target: { value: 'A' } })
          const zone = zones[zoneId === 'A' ? 0 : 1]
          const expected = new Map(before.filter((row) => zone.playerIds.includes(String(row.playerId))).map((row) => [nameOf(String(row.playerId)), {
            pts: Number(row.pts) + 1, w: row.w, d: Number(row.d) + 1, l: row.l, gd: Number(row.gf) - Number(row.ga),
          }]))
          const table = shownTable()
          expect(table.rows).toHaveLength(15)
          for (const row of table.rows) expect({ pts: row.pts, w: row.w, d: row.d, l: row.l, gd: row.gd }, `round ${round}, zone ${zoneId}, ${row.name}`).toEqual(expected.get(row.name))
        }
        view.unmount()
        room.handlers = null
        room.sessions.clear()
      }
    })
  }
})

describe('the table of a league room without zones', () => {
  for (const [competition, clubs, round] of [['ligamx', 18, 12], ['brasileirao_knockout', 26, 12]] as const) {
    it(`${competition}: one table with its ${clubs} clubs, on air and after the round`, async () => {
      const stored = storedRound(competition, 20261130, round)
      expect(stored.groups).toBeUndefined()
      for (const agoMs of [2_000, 3_600_000]) {
        const view = await enterRoom(liveSnapshot(competition, 20261130, stored, agoMs), seatId(2))
        const table = shownTable()
        expect(table.title).toBe('Table')
        expect(table.rows).toHaveLength(clubs)
        expect(table.rows.map((row) => row.name).sort(byName)).toEqual(Array.from({ length: clubs }, (_, at) => seatName(at + 1)).sort(byName))
        expect(table.rows.filter((row) => row.me).map((row) => row.name)).toEqual([seatName(2)])
        expect(table.rows.filter((row) => row.top)).toHaveLength(8)
        for (const row of table.rows) expect(row.w + row.d + row.l, row.name).toBe(round)
        expect(screen.queryByLabelText('View zone')).toBeNull()
        view.unmount()
        room.handlers = null
        room.sessions.clear()
      }
    })
  }
})
