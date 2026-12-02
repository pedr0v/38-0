// "Jogar agora" (single queue): the rotation of the competition, the seats held for a Patrono and the
// queue mark of a room. The server runs these rules (supabase/functions/_shared/multiplayerQuickPlay.ts);
// the router behaviour is in tests/multiplayer-room-behavior.test.ts.
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { REPLAY_POOL_CONFIGS } from '../src/engine/dailyReplay'
import { ENGINE_VERSION, PREVIOUS_ENGINE_VERSION } from '../src/engine/engineVersion'
import {
  MULTIPLAYER_ROOM_SIZES,
  multiplayerCompetitionRequiresMemberToCreate,
} from '../src/multiplayer'
import { multiplayerRoomKind } from '../src/multiplayerAnalytics'
import { quickPlayStatusOf } from '../src/multiplayerQuickPlay'
import { leagueFirstEngineVersion, leaguePlaysOnEngineVersion } from '../supabase/functions/_shared/competitionLaunch'
import { multiplayerReplayPoolGroup } from '../supabase/functions/_shared/multiplayerAutoDrafts'
import { multiplayerCreateLockAt, multiplayerCreateLockError } from '../supabase/functions/_shared/multiplayerCreateLock'
import { validCompetition, type Competition } from '../supabase/functions/_shared/multiplayerResultRows'
import {
  MULTIPLAYER_ROOM_SIZES as SERVER_ROOM_SIZES,
  multiplayerCompetitionConfig,
  multiplayerHostNeedsMember,
} from '../supabase/functions/_shared/multiplayerRoomCreate'
import { isQueueRoom } from '../supabase/functions/_shared/multiplayerRoomSession'
import {
  QUICK_PLAY_CAPACITY,
  QUICK_PLAY_EMPTY_LOBBY_TRIES,
  QUICK_PLAY_FIRST_ENGINE_VERSION,
  QUICK_PLAY_PATRON_SEATS,
  QUICK_PLAY_ROTATION,
  QUICK_PLAY_SLOT_MS,
  QUICK_PLAY_V1_COMPETITIONS,
  QUICK_PLAY_VERSION,
  isQuickPlayCompetition,
  isQuickPlayRoom,
  quickPlayFormingLobby,
  quickPlayHasSeatFor,
  quickPlayLobbyOrder,
  quickPlayMarkCompetition,
  quickPlayOpensAtMs,
  quickPlayRoomCompetition,
  quickPlayRotation,
  quickPlaySeatIsHeld,
  quickPlaySeatLimit,
  quickPlaySettings,
  quickPlaySlot,
  roomQuickPlay,
  type QuickPlayCompetition,
} from '../supabase/functions/_shared/multiplayerQuickPlay'
import { SEASON_7_DAY, SEASON_7_EVE, SEASON_8_DAY } from './season7'

// Every room competition but the Weekend League: the table createRoom reads its sizes from.
const ROOM_COMPETITIONS = (Object.keys(SERVER_ROOM_SIZES) as Competition[]).filter((competition) => competition !== 'weekend')
// The competitions the queue did not play in version 1.
const NEW_IN_V2 = ROOM_COMPETITIONS.filter((competition) => !QUICK_PLAY_V1_COMPETITIONS.includes(competition as QuickPlayCompetition))
const turns = (competition: string, rotation: readonly string[] = QUICK_PLAY_ROTATION) => rotation.filter((entry) => entry === competition).length

describe('"Jogar agora" rotation', () => {
  it('plays every launched room competition, each at its one room size', () => {
    expect(new Set(QUICK_PLAY_ROTATION)).toEqual(new Set(ROOM_COMPETITIONS))
    expect(ROOM_COMPETITIONS).toHaveLength(19)
    // By name, so that none leaves the list unnoticed: the member rooms, the Patrono rooms of
    // season 7 and the six any account creates.
    expect([...new Set(QUICK_PLAY_ROTATION)].sort()).toEqual([
      'argentina', 'brasileirao', 'brasileirao2026', 'brasileirao_knockout', 'bundesliga', 'champions', 'clubworldcup',
      'copaamerica', 'copadobrasil', 'english', 'euro', 'libertadores', 'ligamx', 'ligue1', 'mls', 'seriea',
      'sudamericana', 'worldcup', 'worldcup2026',
    ])
    for (const competition of new Set(QUICK_PLAY_ROTATION)) {
      expect(validCompetition(competition), competition).toBe(competition)
      expect(SERVER_ROOM_SIZES[competition], competition).toEqual([QUICK_PLAY_CAPACITY[competition]])
      // The client's table of the same sizes (src/multiplayer.ts).
      expect(MULTIPLAYER_ROOM_SIZES[competition], competition).toEqual([QUICK_PLAY_CAPACITY[competition]])
      expect(isQuickPlayCompetition(competition), competition).toBe(true)
    }
    expect(Object.keys(QUICK_PLAY_CAPACITY).sort()).toEqual([...ROOM_COMPETITIONS].sort())
  })

  it('never plays the Weekend League, the Arena or a competition no room plays', () => {
    // The Weekend League and the daily Arena are events with a queue of their own. The competitions
    // they play are in the rotation as normal rooms; the events themselves are not.
    expect(QUICK_PLAY_ROTATION as readonly string[]).not.toContain('weekend')
    for (const value of ['weekend', 'arena', 'daily', 'season', 'facup', 'selecoes', 'wc2026', '', null, undefined, 7]) {
      expect(isQuickPlayCompetition(value), String(value)).toBe(false)
    }
    // A solo competition is never a room competition (validCompetition is the server's list).
    for (const competition of QUICK_PLAY_ROTATION) expect(validCompetition(competition)).not.toBeNull()
  })

  it('has a replay pool for every competition, of the league and the format its room stores', () => {
    for (const competition of new Set(QUICK_PLAY_ROTATION)) {
      const group = multiplayerReplayPoolGroup(competition)
      expect(group, competition).toBeTruthy()
      const configs = (REPLAY_POOL_CONFIGS as Record<string, readonly { league: string; mode: string }[]>)[group!]
      expect(configs, competition).toHaveLength(1)
      expect({ league: configs[0].league, mode: configs[0].mode }, competition).toEqual(multiplayerCompetitionConfig(competition))
    }
  })

  it('opens only rooms the database of production accepts: the tuples of migration 0208', () => {
    // multiplayer_rooms_check lists the competition, seats, league and mode of every room. Its last
    // definition is in 0208, below the migrations held back (0244 and later): the queue needs no
    // migration to store a room of any competition, nor to store its entries (0209 has no list).
    const migrations = readdirSync(join(process.cwd(), 'supabase/migrations')).filter((name) => name.endsWith('.sql')).sort()
    const defining = migrations.filter((name) => readFileSync(join(process.cwd(), 'supabase/migrations', name), 'utf8').includes('add constraint multiplayer_rooms_check'))
    expect(defining.at(-1)).toBe('0208_americas_league_rooms.sql')
    const sql = readFileSync(join(process.cwd(), 'supabase/migrations', defining.at(-1)!), 'utf8')
    const check = sql.slice(sql.lastIndexOf('add constraint multiplayer_rooms_check'))
    for (const competition of new Set(QUICK_PLAY_ROTATION)) {
      const { league, mode } = multiplayerCompetitionConfig(competition)
      expect(check, competition).toContain(`(competition = '${competition}' and capacity = ${QUICK_PLAY_CAPACITY[competition]} and league = '${league}' and mode = '${mode}')`)
    }
    const entries = readFileSync(join(process.cwd(), 'supabase/migrations/0209_multiplayer_quick_play_entries.sql'), 'utf8')
    expect(entries).toContain('competition text not null,')
    expect(entries).not.toMatch(/check\s*\(/i)
  })

  it('opens competitions a member or a Patrono alone creates: the create rules are not the queue\'s', () => {
    // The member list and the season's create lock still hold for create_room (see the router
    // behaviour, tests/multiplayer-room-behavior.test.ts): the queue reads neither.
    const memberOnly = [...new Set(QUICK_PLAY_ROTATION)].filter((competition) => multiplayerCompetitionRequiresMemberToCreate(competition))
    expect(memberOnly.sort()).toEqual(['brasileirao2026', 'champions', 'clubworldcup', 'copaamerica', 'euro', 'libertadores', 'sudamericana'])
    for (const competition of memberOnly) expect(multiplayerHostNeedsMember(competition), competition).toBe(true)
    const midSeason7 = Date.parse(SEASON_7_DAY)
    const locked = [...new Set(QUICK_PLAY_ROTATION)].filter((competition) => multiplayerCreateLockAt(competition, midSeason7) !== null)
    for (const competition of ['bundesliga', 'seriea', 'ligue1', 'ligamx', 'argentina', 'mls', 'sudamericana']) {
      expect(locked, competition).toContain(competition)
      expect(multiplayerCreateLockError(multiplayerCreateLockAt(competition, midSeason7), { isMember: true, isPatron: false }), competition).toBe('patron-required')
    }
    // The six of version 1 stay free to create, in season 7 and after it.
    for (const competition of QUICK_PLAY_V1_COMPETITIONS) {
      expect(multiplayerCompetitionRequiresMemberToCreate(competition), competition).toBe(false)
      for (const at of [SEASON_7_EVE, SEASON_7_DAY, SEASON_8_DAY]) {
        expect(multiplayerCreateLockAt(competition, Date.parse(at)), `${competition} ${at}`).toBeNull()
      }
    }
  })

  it('changes competition every 20 minutes on the clock and comes back after the whole list', () => {
    const start = Date.parse('2026-11-30T03:00:00.000Z')
    const seen: string[] = []
    for (let slot = 0; slot < QUICK_PLAY_ROTATION.length * 2; slot++) {
      const at = start + slot * QUICK_PLAY_SLOT_MS
      const first = quickPlaySlot(at)
      const last = quickPlaySlot(at + QUICK_PLAY_SLOT_MS - 1)
      expect(last).toEqual(first)
      expect(first.startsAt).toBe(at)
      expect(first.endsAt).toBe(at + QUICK_PLAY_SLOT_MS)
      expect(first.key).toBe(`quick:${new Date(at).toISOString()}`)
      expect(first.capacity).toBe(QUICK_PLAY_CAPACITY[first.competition])
      expect(first.next).toBe(quickPlaySlot(at + QUICK_PLAY_SLOT_MS).competition)
      seen.push(first.competition)
    }
    // Slots start on :00, :20 and :40 (UTC, so also in Brasília).
    expect(new Date(quickPlaySlot(Date.parse('2026-11-19T12:37:00Z')).startsAt).toISOString()).toBe('2026-11-19T12:20:00.000Z')
    expect(seen.slice(QUICK_PLAY_ROTATION.length)).toEqual(seen.slice(0, QUICK_PLAY_ROTATION.length))
    // One turn of the list (7 hours) opens a lobby of every competition.
    expect(new Set(seen.slice(0, QUICK_PLAY_ROTATION.length))).toEqual(new Set(ROOM_COMPETITIONS))
    expect(QUICK_PLAY_ROTATION.length * QUICK_PLAY_SLOT_MS).toBe(7 * 3_600_000)
    // The slot follows the list in its order, from the epoch.
    const index = Math.floor(start / QUICK_PLAY_SLOT_MS)
    expect(seen.slice(0, QUICK_PLAY_ROTATION.length)).toEqual(QUICK_PLAY_ROTATION.map((_, offset) => QUICK_PLAY_ROTATION[(index + offset) % QUICK_PLAY_ROTATION.length]))
  })

  it('keeps the two turns of the popular competitions, and leaves no competition without one', () => {
    expect(turns('brasileirao')).toBe(2)
    expect(turns('worldcup')).toBe(2)
    for (const competition of ROOM_COMPETITIONS) {
      if (competition !== 'brasileirao' && competition !== 'worldcup') expect(turns(competition), competition).toBe(1)
    }
    expect(QUICK_PLAY_ROTATION).toHaveLength(ROOM_COMPETITIONS.length + 2)
    // The two turns of a competition are half a list apart, and no competition follows itself.
    for (const competition of ['brasileirao', 'worldcup']) {
      const [first, second] = QUICK_PLAY_ROTATION.flatMap((entry, at) => entry === competition ? [at] : [])
      expect(second - first, competition).toBe(10)
    }
    QUICK_PLAY_ROTATION.forEach((competition, at) => {
      expect(QUICK_PLAY_ROTATION[(at + 1) % QUICK_PLAY_ROTATION.length], `after slot ${at}`).not.toBe(competition)
    })
  })

  it('lists the competitions of version 1, all of them still in the rotation', () => {
    expect(QUICK_PLAY_V1_COMPETITIONS).toEqual(['brasileirao', 'worldcup', 'english', 'brasileirao_knockout', 'worldcup2026', 'copadobrasil'])
    for (const competition of QUICK_PLAY_V1_COMPETITIONS) expect(turns(competition), competition).toBeGreaterThan(0)
    expect(NEW_IN_V2.sort()).toEqual([
      'argentina', 'brasileirao2026', 'bundesliga', 'champions', 'clubworldcup', 'copaamerica', 'euro', 'libertadores',
      'ligamx', 'ligue1', 'mls', 'seriea', 'sudamericana',
    ])
  })
})

// A competition plays from the engine version of its league on (competitionLaunch.ts). The queue
// opens with engine v8, when every competition of the list has launched; the rotation still asks,
// so a competition listed ahead of its day would wait for its version instead of opening a lobby
// the server refuses ('competition-not-live').
describe('"Jogar agora" rotation and the launch of a competition', () => {
  const V8_LEAGUES = ['sudamericana', 'bundesliga', 'seriea', 'ligue1', 'mls', 'ligamx', 'argentina']

  it('holds only competitions live on the first engine version of the queue', () => {
    expect(QUICK_PLAY_FIRST_ENGINE_VERSION).toBe(ENGINE_VERSION)
    for (const competition of new Set(QUICK_PLAY_ROTATION)) {
      const { league } = multiplayerCompetitionConfig(competition)
      expect(leagueFirstEngineVersion(league), competition).toBeLessThanOrEqual(QUICK_PLAY_FIRST_ENGINE_VERSION)
      expect(leaguePlaysOnEngineVersion(league, ENGINE_VERSION), competition).toBe(true)
    }
    // So the whole list plays from the day the queue opens, in season 7 and in season 8 alike:
    // no slot waits for a date, and the start of a season switches nothing on.
    expect(quickPlayRotation(ENGINE_VERSION)).toEqual(QUICK_PLAY_ROTATION)
    expect(quickPlayRotation(ENGINE_VERSION + 1)).toEqual(QUICK_PLAY_ROTATION)
    expect(quickPlayRotation()).toEqual(QUICK_PLAY_ROTATION)
    for (const at of [SEASON_7_EVE, SEASON_7_DAY, SEASON_8_DAY]) {
      expect(quickPlaySlot(Date.parse(at), ENGINE_VERSION), at).toEqual(quickPlaySlot(Date.parse(at)))
    }
  })

  it('skips a competition whose engine version is not live, in the order of the list', () => {
    // Engine v7 never runs the queue (it opens with v8); it stands here for "a version before the
    // launch of some competitions of the list".
    const before = quickPlayRotation(PREVIOUS_ENGINE_VERSION)
    expect(before).toEqual(QUICK_PLAY_ROTATION.filter((competition) => !V8_LEAGUES.includes(competition)))
    expect(before).toHaveLength(QUICK_PLAY_ROTATION.length - V8_LEAGUES.length)
    for (const competition of V8_LEAGUES) expect(before, competition).not.toContain(competition)
    const start = Date.parse('2026-11-30T03:00:00.000Z')
    for (let slot = 0; slot < before.length * 2; slot++) {
      const at = start + slot * QUICK_PLAY_SLOT_MS
      const now = quickPlaySlot(at, PREVIOUS_ENGINE_VERSION)
      expect(V8_LEAGUES, `slot ${slot}`).not.toContain(now.competition)
      expect(V8_LEAGUES, `slot ${slot}`).not.toContain(now.next)
      expect(now.competition).toBe(before[Math.floor(at / QUICK_PLAY_SLOT_MS) % before.length])
      expect(now.next).toBe(quickPlaySlot(at + QUICK_PLAY_SLOT_MS, PREVIOUS_ENGINE_VERSION).competition)
      expect(now.capacity).toBe(QUICK_PLAY_CAPACITY[now.competition])
    }
  })

  it('still has a rotation when the engine version is unreadable', () => {
    expect(quickPlayRotation(Number.NaN)).toEqual(QUICK_PLAY_V1_COMPETITIONS)
    expect(QUICK_PLAY_V1_COMPETITIONS).toContain(quickPlaySlot(Date.parse(SEASON_7_DAY), Number.NaN).competition)
  })
})

describe('"Jogar agora" seats held for a Patrono', () => {
  it(`keeps the last ${QUICK_PLAY_PATRON_SEATS} seats of a lobby for a Patrono`, () => {
    for (const capacity of new Set(Object.values(QUICK_PLAY_CAPACITY))) {
      expect(quickPlaySeatLimit(capacity, true)).toBe(capacity)
      expect(quickPlaySeatLimit(capacity, false)).toBe(capacity - QUICK_PLAY_PATRON_SEATS)
      expect(quickPlayHasSeatFor(capacity - QUICK_PLAY_PATRON_SEATS - 1, capacity, false)).toBe(true)
      expect(quickPlayHasSeatFor(capacity - QUICK_PLAY_PATRON_SEATS, capacity, false)).toBe(false)
      expect(quickPlayHasSeatFor(capacity - 1, capacity, true)).toBe(true)
      expect(quickPlayHasSeatFor(capacity, capacity, true)).toBe(false)
    }
    // A room always takes the 2 humans it needs to start.
    expect(quickPlaySeatLimit(3, false)).toBe(2)
  })

  // Entrants of one moment all read the same count: the seat the claim gave tells them apart.
  it('reads the seat a claim gave: past the limit of the entrant, it is a held seat', () => {
    for (const capacity of new Set(Object.values(QUICK_PLAY_CAPACITY))) {
      const limit = capacity - QUICK_PLAY_PATRON_SEATS
      for (let slot = 1; slot <= capacity; slot++) {
        expect(quickPlaySeatIsHeld(slot, capacity, false), `${slot}/${capacity}`).toBe(slot > limit)
        expect(quickPlaySeatIsHeld(slot, capacity, true), `${slot}/${capacity}`).toBe(false)
        // The same line as the count read before the claim: seat n is free for an entrant alone
        // exactly when n - 1 are seated and the lobby has a seat for it.
        expect(quickPlaySeatIsHeld(slot, capacity, false)).toBe(!quickPlayHasSeatFor(slot - 1, capacity, false))
      }
    }
    expect(quickPlaySeatIsHeld(2, 3, false)).toBe(false)
    expect(quickPlaySeatIsHeld(3, 3, false)).toBe(true)
  })

  // What that reading stands on, in the database: a claim takes the lock of the room and gives its
  // lowest free seat, and the leave of a lobby runs under the same lock. A migration that redefines
  // either function must keep both, or the seats held for a Patrono need another guard.
  it('stands on a claim that gives the lowest free seat under the lock of the room', () => {
    const dir = join(process.cwd(), 'supabase/migrations')
    const latest = (name: string) => {
      const files = readdirSync(dir).filter((file) => file.endsWith('.sql')).sort()
        .filter((file) => new RegExp(`create (or replace )?function public\\.${name}\\(`).test(readFileSync(join(dir, file), 'utf8')))
      const sql = readFileSync(join(dir, files.at(-1)!), 'utf8')
      const start = sql.search(new RegExp(`create (or replace )?function public\\.${name}\\(`))
      return sql.slice(start, sql.indexOf('\n$$;', start))
    }
    const lock = 'perform pg_advisory_xact_lock(hashtext(p_room_id::text), 3800);'
    const claim = latest('claim_multiplayer_room_seat')
    expect(claim).toContain(lock)
    expect(claim.indexOf(lock)).toBeLessThan(claim.indexOf('from generate_series(1, v_room.capacity) as candidate(slot)'))
    expect(claim).toMatch(/from generate_series\(1, v_room\.capacity\) as candidate\(slot\)\s+where not exists \(\s+select 1\s+from public\.multiplayer_players p\s+where p\.room_id = p_room_id\s+and p\.slot_number = candidate\.slot\s+and p\.is_cpu = false\s+and p\.draft_status <> 'left'\s+\)\s+order by candidate\.slot asc\s+limit 1;/)
    const leave = latest('reconcile_multiplayer_room_presence')
    expect(leave).toContain(lock)
    expect(leave.indexOf(lock)).toBeLessThan(leave.indexOf('if p_leave_player_id is not null then'))
    expect(leave).toMatch(/if v_room\.status = 'lobby' then\s+if p_leave_player_id is not null then\s+update public\.multiplayer_players\s+set draft_status = 'left', last_seen_at = p_now\s+where id = p_leave_player_id/)
  })
})

// What roomQuickPlay was in version 1 (the clients before this rotation): a mark counts only with
// one of the six competitions of that version. The mark of a room of any competition must pass it,
// or such a client takes the queue room for a room with a host.
function v1AcceptsMark(room: { settings?: { quickPlay?: unknown } }): boolean {
  const quick = (room.settings?.quickPlay ?? {}) as { key?: unknown; competition?: unknown }
  return typeof quick.key === 'string' && quick.key.startsWith('quick:')
    && typeof quick.competition === 'string' && (QUICK_PLAY_V1_COMPETITIONS as readonly string[]).includes(quick.competition)
}

describe('"Jogar agora" room mark', () => {
  const slot = quickPlaySlot(Date.parse('2026-11-19T12:00:00Z'))
  const room = { competition: slot.competition, settings: { quickPlay: quickPlaySettings(slot) } }
  // A room of each slot of the list, as createRoom stores it.
  const roomsOfEverySlot = QUICK_PLAY_ROTATION.map((_, offset) => {
    const at = quickPlaySlot(Date.parse('2026-11-30T03:00:00.000Z') + offset * QUICK_PLAY_SLOT_MS)
    return { competition: at.competition, settings: { quickPlay: quickPlaySettings(at) } }
  })

  it('makes a quick room a queue room, of its own kind in the analytics', () => {
    expect(QUICK_PLAY_V1_COMPETITIONS).toContain(slot.competition)
    expect(QUICK_PLAY_VERSION).toBe(2)
    expect(roomQuickPlay(room)).toEqual({ key: 'quick:2026-11-19T12:00:00.000Z', version: 2, competition: slot.competition })
    expect(isQuickPlayRoom(room)).toBe(true)
    expect(isQueueRoom(room)).toBe(true)
    expect(multiplayerRoomKind({ ...room, visibility: 'public' } as never)).toBe('quick_play')
    expect(isQueueRoom({ competition: 'brasileirao', settings: {} })).toBe(false)
    expect(multiplayerRoomKind({ competition: 'brasileirao', visibility: 'public', settings: {} } as never)).toBe('public')
  })

  it('marks a room of every competition, and the room says which one it plays', () => {
    expect(new Set(roomsOfEverySlot.map((entry) => entry.competition))).toEqual(new Set(ROOM_COMPETITIONS))
    for (const entry of roomsOfEverySlot) {
      expect(isQuickPlayRoom(entry), entry.competition).toBe(true)
      expect(isQueueRoom(entry), entry.competition).toBe(true)
      expect(multiplayerRoomKind({ ...entry, visibility: 'public' } as never), entry.competition).toBe('quick_play')
      expect(quickPlayRoomCompetition(entry), entry.competition).toBe(entry.competition)
    }
    // Not a queue room, or read without its competition: no competition of the queue.
    expect(quickPlayRoomCompetition({ competition: 'champions', settings: {} })).toBeNull()
    expect(quickPlayRoomCompetition({ settings: room.settings })).toBeNull()
    expect(quickPlayRoomCompetition({ competition: 'weekend', settings: room.settings })).toBeNull()
    expect(quickPlayRoomCompetition(null)).toBeNull()
  })

  it('writes a mark a client of version 1 still accepts, whatever the competition of the room', () => {
    for (const entry of roomsOfEverySlot) {
      expect(v1AcceptsMark(entry), entry.competition).toBe(true)
      const markCompetition = entry.settings.quickPlay.competition
      // The competition of the room when version 1 knows it; otherwise the first of version 1.
      if (QUICK_PLAY_V1_COMPETITIONS.includes(entry.competition)) expect(markCompetition).toBe(entry.competition)
      else expect(markCompetition, entry.competition).toBe('brasileirao')
      expect(quickPlayMarkCompetition(entry.competition)).toBe(markCompetition)
    }
    // The control: the competition of a newer room, written as it is, is refused by version 1.
    expect(v1AcceptsMark({ settings: { quickPlay: { key: 'quick:x', version: 2, competition: 'champions' } } })).toBe(false)
    // And a room marked by a server of version 1 is still a queue room here.
    const old = { competition: 'english', settings: { quickPlay: { key: 'quick:2026-11-30T03:40:00.000Z', version: 1, competition: 'english' } } }
    expect(roomQuickPlay(old)).toEqual({ key: 'quick:2026-11-30T03:40:00.000Z', version: 1, competition: 'english' })
    expect(quickPlayRoomCompetition(old)).toBe('english')
  })

  it('ignores a mark the server could not have written', () => {
    for (const quickPlay of [
      null, 'quick', { key: 'daily:2026-11-19', competition: 'brasileirao' }, { key: 'quick:x', competition: 'facup' },
      { key: 'quick:x', competition: 'weekend' }, { competition: 'brasileirao' }, { key: 'quick:x' },
    ]) {
      expect(roomQuickPlay({ settings: { quickPlay } }), JSON.stringify(quickPlay)).toBeNull()
      expect(isQueueRoom({ competition: 'brasileirao', settings: { quickPlay } })).toBe(false)
    }
  })

  it('reads the queue status of a listing, of any competition, and nothing from an older server', () => {
    expect(quickPlayStatusOf(undefined)).toBeNull()
    expect(quickPlayStatusOf({ competition: 'weekend' })).toBeNull()
    expect(quickPlayStatusOf({ competition: 'facup' })).toBeNull()
    expect(quickPlayStatusOf({ competition: 'english', humans: 3, capacity: 20, code: 'QUICK1', lobbyReadyAt: null, playing: 2, nextCompetition: 'worldcup', slotEndsAt: '2026-11-19T12:20:00.000Z', patronSeats: 2 }))
      .toEqual({ competition: 'english', humans: 3, capacity: 20, code: 'QUICK1', lobbyReadyAt: null, playing: 2, nextCompetition: 'worldcup', slotEndsAt: '2026-11-19T12:20:00.000Z', patronSeats: 2 })
    expect(quickPlayStatusOf({ competition: 'english', humans: -1, code: '' })).toMatchObject({ humans: 0, code: null, patronSeats: QUICK_PLAY_PATRON_SEATS })
    for (const competition of NEW_IN_V2) {
      const status = { competition, humans: 4, capacity: SERVER_ROOM_SIZES[competition][0], code: 'QUICK2', lobbyReadyAt: null, playing: 0, nextCompetition: 'sudamericana', slotEndsAt: '2026-11-30T12:20:00.000Z', patronSeats: 2 }
      expect(quickPlayStatusOf(status), competition).toEqual(status)
    }
  })
})

// Where the router (supabase/functions/multiplayer-room/index.ts) asks these rules. Its behaviour is
// in tests/multiplayer-room-behavior.test.ts; what no request can show today is pinned here.
describe('"Jogar agora" in the router', () => {
  const router = readFileSync(join(process.cwd(), 'supabase/functions/multiplayer-room/index.ts'), 'utf8')
  const createRoom = router.slice(router.indexOf('async function createRoom'), router.indexOf('async function fillCpuSeats'))
  const enterQuickRoom = router.slice(router.indexOf('async function enterQuickRoom'), router.indexOf('async function recordQuickPlayEntry'))

  it('asks the slot with the engine version live now, for the next lobby and for the status', () => {
    // Every competition of the list is live on the engine version the queue opens with, so no
    // request tells the two calls apart today: a competition listed ahead of its launch would.
    expect(enterQuickRoom).toContain('const slot = quickPlaySlot(Date.now(), liveEngineVersion())')
    expect(router).toContain('const slot = quickPlaySlot(nowMs, liveEngineVersion(nowMs))')
    expect(router.match(/quickPlaySlot\(/g)).toHaveLength(2)
    // The schedule is read before the slot is asked.
    expect(enterQuickRoom.indexOf('await refreshEngineSchedule(engineScheduleDb(admin))')).toBeGreaterThan(0)
    expect(enterQuickRoom.indexOf('await refreshEngineSchedule(engineScheduleDb(admin))')).toBeLessThan(enterQuickRoom.indexOf('quickPlaySlot('))
  })

  it('opens a lobby of the queue from enterQuickRoom alone, and only there skips the rules of a creator', () => {
    expect(router.match(/createRoom\(admin, [^\n]*quickPlay: /g)).toHaveLength(1)
    expect(enterQuickRoom).toContain("return seated(await createRoom(admin, { ...entry, clientRequestId: request, visibility: 'public' }, user, { quickPlay: slot, code }), true)")
    // The request id is the request's own, or none once the lobby it names closed empty.
    expect(enterQuickRoom).toContain('let request: unknown = entry.clientRequestId')
    expect(enterQuickRoom.match(/request = /g)).toHaveLength(1)
    // The code of the next lobby comes from the chain of the queue (or is random), never from the request.
    expect(createRoom).toContain('const lobbyCode = quickPlay ? options.code ?? null : null')
    expect(createRoom).not.toContain('body.code')
    // create_room and the Arena pass no such option, and the request cannot carry it.
    expect(router).toContain('const result = await createRoom(admin, body, actor)')
    expect(createRoom).toContain('const quickPlay = options.quickPlay ?? null')
    expect(createRoom).not.toContain('body.quickPlay')
    expect(createRoom).toContain("if (!dailyChallenge && !quickPlay && multiplayerHostNeedsMember(competition) && !identity.isMember) throw new Error('member-required')")
    expect(createRoom).toContain('if (createLockError && !quickPlay) throw new Error(createLockError)')
    // The launch of the league and the limits of the account still hold for a lobby of the queue.
    expect(createRoom).toContain("if (!leaguePlaysOnEngineVersion(league, liveEngineVersion()) && !storeBinaryDeclaresLeague(league, body.clientPlatform, body.clientStoreVersion)) throw new Error('competition-not-live')")
    expect(createRoom).toContain('if (!room) await (quickPlay ? assertCanJoinRoom(admin, user.id) : assertCanCreateRoom(admin, user.id))')
  })

  it('reads the competition of a quick room from the room, never from its mark', () => {
    expect(router).not.toContain('quick.competition')
    expect(router).not.toMatch(/roomQuickPlay\([^)]*\)\??\.competition/)
    expect(router).toContain('const competition = quickPlayRoomCompetition(room)')
    expect(router).toContain('competition: (forming ? quickPlayRoomCompetition(forming.room) : null) ?? slot.competition,')
    // The lobbies of the queue are read with their competition.
    expect(router).toContain('const QUICK_PLAY_LOBBY_SELECT: string = `id,code,status,competition,capacity,created_at,settings,players:')
  })

  // The chain of lobbies starts from the newest room of the queue (newestQuickRoom), and the prune
  // keeps exactly that room (0258): the same filters and the same order on both sides. Change one
  // and the prune can delete the room the queue reads, which opens two lobbies in a burst.
  it('reads the anchor of the lobby chain as the prune keeps it', () => {
    const newest = router.slice(router.indexOf('async function newestQuickRoom'), router.indexOf('async function quickRoomByCode'))
    expect(newest).toContain(".eq('visibility', 'public')")
    expect(newest).toContain(".in('status', QUICK_PLAY_ROOM_STATUSES)")
    expect(newest).toContain(".not('settings->quickPlay', 'is', null)")
    expect(newest).toMatch(/\.order\('created_at', \{ ascending: false \}\)\s+\.order\('code', \{ ascending: true \}\)\s+\.limit\(1\)/)
    expect(router).toContain("const QUICK_PLAY_ROOM_STATUSES = ['lobby', 'drafting', 'ready', 'live', 'finished']")
    expect(newest.match(/\.(eq|in|not|neq|is|gt|gte|lt|lte|like|filter|or)\(/g)).toHaveLength(3)

    const dir = join(process.cwd(), 'supabase/migrations')
    const files = readdirSync(dir).filter((file) => file.endsWith('.sql')).sort()
      .filter((file) => readFileSync(join(dir, file), 'utf8').includes('create or replace function public.prune_multiplayer_rooms('))
    const sql = readFileSync(join(dir, files.at(-1)!), 'utf8')
    const prune = sql.slice(sql.indexOf('create or replace function public.prune_multiplayer_rooms('), sql.indexOf('\n$$;', sql.indexOf('function public.prune_multiplayer_rooms(')))
    expect(prune).toMatch(/with quick_anchor as \([\s\S]*?select room\.id\s+from public\.multiplayer_rooms room\s+where room\.visibility = 'public'\s+and room\.status in \('lobby', 'drafting', 'ready', 'live', 'finished'\)\s+and room\.settings->'quickPlay' is not null\s+order by room\.created_at desc, room\.code asc\s+limit 1\s+\)/)
    expect(prune).toContain('and not exists (select 1 from quick_anchor where quick_anchor.id = room.id)')
    // A room of the queue the prune closes keeps its mark: with '{}' it would leave the chain as a
    // deleted room does. Both closures, and nothing else in settings.
    const keepMark = "settings = case\n        when room.visibility = 'public' and room.settings->'quickPlay' is not null\n          then jsonb_build_object('quickPlay', room.settings->'quickPlay')\n        else '{}'::jsonb\n      end,"
    expect(prune.split(keepMark)).toHaveLength(3)
    expect(prune).not.toContain("settings = '{}'::jsonb")
  })
})

// The queue is one line: every entrant must land in the same lobby, the one with people in it. Rooms
// nobody is in any more stay unfinished for hours (the cleanup closes them after 6 h idle), and they
// must never take an entrant away from it.
describe('"Jogar agora" lobby order', () => {
  const minute = (n: number) => new Date(Date.parse('2026-11-30T12:00:00.000Z') + n * 60_000).toISOString()
  const lobby = (id: string, createdMinute: number, present: number, humans = present, capacity = 20) => ({ id, createdAt: minute(createdMinute), capacity, humans, present })
  const ids = (list: { id: string }[]) => list.map((item) => item.id)

  it('goes to the fullest lobby with people, then to the oldest', () => {
    const lobbies = [lobby('new-2', 30, 2), lobby('old-2', 10, 2), lobby('mid-5', 20, 5), lobby('new-1', 40, 1)]
    expect(ids(quickPlayLobbyOrder(lobbies, false))).toEqual(['mid-5', 'old-2', 'new-2', 'new-1'])
    expect(quickPlayFormingLobby(lobbies)?.id).toBe('mid-5')
  })

  it('never puts a lobby nobody is in before one with people, however many seats it has taken', () => {
    // 12 seats left behind by closed tabs, in the oldest lobby: the order by age went there first.
    const lobbies = [lobby('abandoned', 0, 0, 12), lobby('open', 50, 1)]
    expect(ids(quickPlayLobbyOrder(lobbies, false))).toEqual(['open', 'abandoned'])
    expect(quickPlayFormingLobby(lobbies)?.id).toBe('open')
  })

  it('finds the lobby with people behind 45 abandoned ones, and tries at most 3 of those', () => {
    const abandoned = Array.from({ length: 45 }, (_, index) => lobby(`abandoned-${index}`, index, 0, 3))
    const order = quickPlayLobbyOrder([...abandoned, lobby('open', 100, 4)], false)
    expect(ids(order)).toEqual(['open', 'abandoned-44', 'abandoned-43', 'abandoned-42'])
    expect(QUICK_PLAY_EMPTY_LOBBY_TRIES).toBe(3)
    // With no lobby with people: the newest abandoned ones, then the entrant opens the next lobby.
    expect(ids(quickPlayLobbyOrder(abandoned, false))).toEqual(['abandoned-44', 'abandoned-43', 'abandoned-42'])
    expect(quickPlayFormingLobby(abandoned)).toBeNull()
  })

  it('counts the people who are there, not the seats of who left without leaving', () => {
    // 19 seats, 2 people present: the 17 others leave at the next reconciliation of the lobby.
    const ghosts = lobby('ghosts', 10, 2, 19)
    expect(ids(quickPlayLobbyOrder([ghosts], false))).toEqual(['ghosts'])
  })

  it(`keeps the last ${QUICK_PLAY_PATRON_SEATS} seats of the fullest lobby for a Patrono, who goes there first`, () => {
    const lobbies = [lobby('almost-full', 10, 20 - QUICK_PLAY_PATRON_SEATS), lobby('next', 20, 3)]
    expect(ids(quickPlayLobbyOrder(lobbies, false))).toEqual(['next'])
    expect(ids(quickPlayLobbyOrder(lobbies, true))).toEqual(['almost-full', 'next'])
    expect(ids(quickPlayLobbyOrder([lobby('full', 10, 20)], true))).toEqual([])
  })
})

describe('"Jogar agora" opening moment', () => {
  it('opens when its first engine version goes live, and stays open in the builds after it', () => {
    const startsAt = Date.parse('2026-11-30T03:00:00.000Z')
    expect(QUICK_PLAY_FIRST_ENGINE_VERSION).toBe(8)
    // The build whose newest engine is v8: the queue opens when v8 starts (season 7).
    expect(quickPlayOpensAtMs(8, startsAt)).toBe(startsAt)
    // A later build (v9 starting some day): the queue has been open since v8, whatever v9's date.
    expect(quickPlayOpensAtMs(9, Date.parse('2027-03-01T03:00:00.000Z'))).toBe(0)
  })
})
