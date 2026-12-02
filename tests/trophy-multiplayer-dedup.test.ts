// @vitest-environment jsdom
import './dom-setup'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  loadCareer,
  loadRecords,
  mergeCareer,
  mergeRecords,
  RECORDS_CHANGED,
  saveRecord,
  emptyCareer,
  type CareerStats,
  type RecordEntry,
} from '../src/records'
import { scopedStorageKey } from '../src/storageScope'

// The cloud copy of the trophy room: what daily_home_snapshot returns and what the push upserts.
const cloud = vi.hoisted(() => ({
  row: null as Record<string, unknown> | null,
  pushes: [] as Array<Record<string, unknown>>,
}))

vi.mock('../src/dailyHome', () => ({
  currentDailyHomeDayKey: () => '2026-11-06',
  loadDailyHomeSnapshot: vi.fn(async () => ({ ok: true, trophyRoom: cloud.row })),
}))

vi.mock('../src/lib/supabase', () => ({
  getSupabase: vi.fn(async () => ({
    from: () => ({
      upsert: async (row: Record<string, unknown>) => {
        cloud.pushes.push(row)
        cloud.row = row
        return { error: null }
      },
    }),
  })),
}))

const { syncTrophyRoom } = await import('../src/cloud')

const WORLD_CUP = 'multiplayer|selecoes|worldcup'

// What the end-of-room effect in src/screens/Multiplayer.tsx saves for the viewer's seat.
const roomEntry = (overrides: Partial<RecordEntry> = {}): RecordEntry => ({
  kind: 'multiplayer',
  teamName: 'Host',
  mode: 'worldcup',
  league: 'selecoes',
  w: 1,
  d: 0,
  l: 3,
  outcome: 'ELIMINADO',
  date: '2026-11-05',
  games: 4,
  streak: 0,
  competition: 'worldcup',
  roomCode: 'C4SP8T',
  roomPlayerId: 'seat-host',
  roomCapacity: 4,
  multiplayerPlayers: 2,
  multiplayerChampion: 'Rival',
  multiplayerResult: 'Você caiu nas Oitavas',
  ...overrides,
})

// A card written by a client from before roomPlayerId existed.
const legacyEntry = (overrides: Partial<RecordEntry> = {}): RecordEntry => {
  const entry = roomEntry(overrides)
  delete entry.roomPlayerId
  return entry
}

const played = (scope: string | null, key = WORLD_CUP) => loadCareer(scope).byComp[key]?.played ?? 0
const roomCards = (scope: string | null, roomCode = 'C4SP8T') =>
  loadRecords(scope).filter((record) => record.kind === 'multiplayer' && record.roomCode === roomCode)
// The counted-rooms ledger as stored, not as loadCareer reads it back.
const storedLedger = (scope: string | null) =>
  (JSON.parse(localStorage.getItem(scopedStorageKey('38-0:carreira', scope)) ?? '{}') as Partial<CareerStats>).multiplayerRooms

// The state an old client leaves behind: the card on the wall and the campaign counted once,
// without the multiplayerRooms ledger.
function legacyTrophyRoom(records: RecordEntry[], scope: string | null): void {
  const career = emptyCareer()
  for (const record of records) {
    const key = `multiplayer|${record.league}|${record.mode}`
    career.campaigns += 1
    career.games += record.games ?? 0
    career.wins += record.w
    career.draws += record.d
    career.losses += record.l
    career.byComp[key] = { played: (career.byComp[key]?.played ?? 0) + 1, titles: 0 }
  }
  localStorage.setItem(scopedStorageKey('38-0:campanhas', scope), JSON.stringify(records))
  localStorage.setItem(scopedStorageKey('38-0:carreira', scope), JSON.stringify(career))
}

beforeEach(() => {
  localStorage.clear()
  cloud.row = null
  cloud.pushes = []
})

describe('multiplayer campaigns are counted once per room and user', () => {
  it('saving the same room twice for the same user keeps the Multiplayer counter at 1', () => {
    saveRecord(roomEntry(), 'user-1')
    // A new mount of the finished room, the next day, after the player renamed the team.
    saveRecord(roomEntry({ date: '2026-11-06', teamName: 'Host FC', multiplayerResult: 'You went out in the Round of 16' }), 'user-1')
    saveRecord(roomEntry({ date: '2026-11-06' }), 'user-1')

    const career = loadCareer('user-1')
    expect(career.byComp[WORLD_CUP]).toEqual({ played: 1, titles: 0 })
    expect(career).toMatchObject({ campaigns: 1, games: 4, wins: 1, draws: 0, losses: 3 })
    expect(roomCards('user-1')).toHaveLength(1)
    expect(roomCards('user-1')[0]).toMatchObject({ date: '2026-11-05', teamName: 'Host', roomPlayerId: 'seat-host' })
  })

  it('a reopened room that changed nothing writes nothing and pushes nothing', () => {
    saveRecord(roomEntry(), 'user-1')
    const stored = localStorage.getItem(scopedStorageKey('38-0:campanhas', 'user-1'))
    const changes = vi.fn()
    window.addEventListener(RECORDS_CHANGED, changes)
    try {
      saveRecord(roomEntry({ date: '2026-11-06' }), 'user-1')
    } finally {
      window.removeEventListener(RECORDS_CHANGED, changes)
    }
    expect(changes).not.toHaveBeenCalled()
    expect(localStorage.getItem(scopedStorageKey('38-0:campanhas', 'user-1'))).toBe(stored)
  })

  it('the same room with a different outcome leaves a single card, with the precise outcome', () => {
    // An old client read the league room as ELIMINADO; the new one reads SEM TÍTULO.
    legacyTrophyRoom([legacyEntry({ outcome: 'ELIMINADO' })], 'user-1')
    saveRecord(roomEntry({ outcome: 'SEM TÍTULO', date: '2026-11-06' }), 'user-1')

    expect(played('user-1')).toBe(1)
    expect(roomCards('user-1')).toHaveLength(1)
    expect(roomCards('user-1')[0]).toMatchObject({ outcome: 'SEM TÍTULO', date: '2026-11-05', roomPlayerId: 'seat-host' })

    // Both clients write the room key: ELIMINADO still yields, whichever reading came first.
    saveRecord(roomEntry({ roomCode: 'LEAGUE', outcome: 'SEM TÍTULO' }), 'user-2')
    saveRecord(roomEntry({ roomCode: 'LEAGUE', outcome: 'ELIMINADO', date: '2026-11-06' }), 'user-2')
    expect(roomCards('user-2', 'LEAGUE')).toEqual([expect.objectContaining({ outcome: 'SEM TÍTULO', date: '2026-11-05' })])
    expect(played('user-2')).toBe(1)
  })

  it('merging two readings of a room keeps the same card in either order', () => {
    const old = legacyEntry({ outcome: 'ELIMINADO', date: '2026-11-05' })
    const fresh = roomEntry({ outcome: 'INVICTO SEM TAÇA', w: 2, d: 2, l: 0, date: '2026-11-06' })
    const expected = [{ ...fresh, date: '2026-11-05' }]

    expect(mergeRecords([old], [fresh])).toEqual(expected)
    expect(mergeRecords([fresh], [old])).toEqual(expected)
    // Same outcome: the card carrying the room key wins over the old one.
    expect(mergeRecords([legacyEntry({ date: '2026-11-04' })], [roomEntry()])).toEqual([roomEntry({ date: '2026-11-04' })])
  })

  it('different rooms or different users keep counting separately', () => {
    saveRecord(roomEntry(), 'user-1')
    saveRecord(roomEntry({ roomCode: 'XYZ789', outcome: 'CAMPEÃO', w: 4, l: 0 }), 'user-1')
    expect(loadCareer('user-1').byComp[WORLD_CUP]).toEqual({ played: 2, titles: 1 })
    expect(loadRecords('user-1')).toHaveLength(2)

    // Two accounts in the same room, on the same device: each trophy room counts its own seat.
    saveRecord(roomEntry({ roomPlayerId: 'seat-rival', teamName: 'Rival', outcome: 'CAMPEÃO', w: 4, l: 0 }), 'user-2')
    expect(played('user-1')).toBe(2)
    expect(played('user-2')).toBe(1)

    // Two seats of one room in the same trophy room (e.g. anonymous progress merged into the
    // account) are two campaigns.
    saveRecord(roomEntry({ roomPlayerId: 'seat-guest', teamName: 'Guest' }), 'user-1')
    expect(played('user-1')).toBe(3)
    expect(roomCards('user-1')).toHaveLength(2)
  })

  it('solo campaigns still count every save', () => {
    const solo: RecordEntry = { kind: 'single', teamName: 'Solo', mode: 'roundRobin', league: 'english', w: 20, d: 10, l: 8, outcome: 'SEM TÍTULO', date: '2026-11-05', games: 38 }
    saveRecord(solo, 'user-1')
    saveRecord({ ...solo, w: 21, d: 9 }, 'user-1')
    expect(loadCareer('user-1').byComp['single|english|roundRobin']).toEqual({ played: 2, titles: 0 })
  })

  it('a room still counts once after its card left the top-20 wall', () => {
    for (let i = 0; i < 20; i++) {
      saveRecord(roomEntry({ roomCode: `R${String(i).padStart(5, '0')}`, mode: 'roundRobin', league: 'brasileirao', competition: 'brasileirao', outcome: 'PERFEITO', w: 38, l: 0, games: 38 }), 'user-1')
    }
    saveRecord(roomEntry(), 'user-1')
    expect(roomCards('user-1')).toHaveLength(0)
    expect(played('user-1')).toBe(1)

    saveRecord(roomEntry({ date: '2026-11-06' }), 'user-1')
    expect(played('user-1')).toBe(1)
    expect(loadCareer('user-1').campaigns).toBe(21)
  })

  it('reseeding the career from a wall with repeated cards counts each room once', () => {
    localStorage.setItem(scopedStorageKey('38-0:campanhas', 'user-1'), JSON.stringify([
      legacyEntry({ outcome: 'ELIMINADO', date: '2026-11-05' }),
      legacyEntry({ outcome: 'ELIMINADO', date: '2026-11-06' }),
      legacyEntry({ outcome: 'SEM TÍTULO', date: '2026-11-06' }),
    ]))
    expect(loadRecords('user-1')).toEqual([expect.objectContaining({ outcome: 'SEM TÍTULO', date: '2026-11-05' })])
    expect(played('user-1')).toBe(1)
    saveRecord(roomEntry({ outcome: 'SEM TÍTULO' }), 'user-1')
    expect(played('user-1')).toBe(1)
  })

  it('merges the counted-rooms ledger of two devices and ignores a malformed one', () => {
    const a: CareerStats = { ...emptyCareer(), multiplayerRooms: ['AAA111|p1', 'BBB222|p1'] }
    const b: CareerStats = { ...emptyCareer(), multiplayerRooms: ['BBB222|p1', 'CCC333|p1'] }
    expect(mergeCareer(a, b).multiplayerRooms).toEqual(['AAA111|p1', 'BBB222|p1', 'CCC333|p1'])
    expect(mergeCareer(a, { ...emptyCareer(), multiplayerRooms: 'oops' } as unknown as CareerStats).multiplayerRooms).toEqual(a.multiplayerRooms)
    expect(mergeCareer(emptyCareer(), emptyCareer())).not.toHaveProperty('multiplayerRooms')

    localStorage.setItem(scopedStorageKey('38-0:carreira', 'user-1'), JSON.stringify({ ...emptyCareer(), multiplayerRooms: [7, '', 'AAA111|p1'] }))
    expect(loadCareer('user-1').multiplayerRooms).toEqual(['AAA111|p1'])
  })

  it('an old card matched by the reopened seat leaves one ledger key for the room', () => {
    // Review probe (a): an old client's wall with two cards of the room, without the seat, and no
    // saved career. The reseeded career counts the room as ABC234|; the reopening knows seat p1.
    localStorage.setItem(scopedStorageKey('38-0:campanhas', 'user-1'), JSON.stringify([
      legacyEntry({ roomCode: 'ABC234', outcome: 'ELIMINADO', date: '2026-11-05' }),
      legacyEntry({ roomCode: 'ABC234', outcome: 'SEM TÍTULO', date: '2026-11-06' }),
    ]))
    saveRecord(roomEntry({ roomCode: 'ABC234', roomPlayerId: 'p1', outcome: 'SEM TÍTULO', date: '2026-11-07' }), 'user-1')

    expect(played('user-1')).toBe(1)
    expect(roomCards('user-1', 'ABC234')).toEqual([expect.objectContaining({ outcome: 'SEM TÍTULO', date: '2026-11-05', roomPlayerId: 'p1' })])
    expect(storedLedger('user-1')).toEqual(['ABC234|p1'])

    // The same when the old card already left the wall and only its key is left in the ledger.
    localStorage.setItem(scopedStorageKey('38-0:carreira', 'user-2'), JSON.stringify({
      ...emptyCareer(), campaigns: 3, games: 12, wins: 3, losses: 9,
      byComp: { [WORLD_CUP]: { played: 3, titles: 0 } },
      multiplayerRooms: ['AAA111|p1', 'ABC234|', 'BBB222|p1'],
    }))
    saveRecord(roomEntry({ roomCode: 'ABC234', roomPlayerId: 'p1' }), 'user-2')
    expect(played('user-2')).toBe(3)
    expect(storedLedger('user-2')).toEqual(['AAA111|p1', 'BBB222|p1', 'ABC234|p1'])
  })

  it('merging ledgers reduces a seatless key and a seated key of one room to the seated one', () => {
    const seated: CareerStats = { ...emptyCareer(), multiplayerRooms: ['AAA111|p1', 'ABC234|p1'] }
    const seatless: CareerStats = { ...emptyCareer(), multiplayerRooms: ['ABC234|', 'CCC333|'] }
    expect(mergeCareer(seated, seatless).multiplayerRooms).toEqual(['AAA111|p1', 'ABC234|p1', 'CCC333|'])
    expect(mergeCareer(seatless, seated).multiplayerRooms).toEqual(['CCC333|', 'AAA111|p1', 'ABC234|p1'])
    // Two seats of the room in one trophy room (anonymous progress merged into the account) stay two.
    expect(mergeCareer({ ...emptyCareer(), multiplayerRooms: ['ABC234|', 'ABC234|p2'] }, seated).multiplayerRooms)
      .toEqual(['ABC234|p2', 'AAA111|p1', 'ABC234|p1'])

    // The seatless key goes before the newest 100 are kept, so it pushes no other room out.
    const full = Array.from({ length: 100 }, (_, i) => (i === 1 ? 'ABC234|' : `R${String(i).padStart(5, '0')}|p1`))
    expect(mergeCareer({ ...emptyCareer(), multiplayerRooms: full }, { ...emptyCareer(), multiplayerRooms: ['ABC234|p1'] }).multiplayerRooms)
      .toEqual([...full.filter((key) => key !== 'ABC234|'), 'ABC234|p1'])

    // A stored ledger that holds both keys reads back with one.
    localStorage.setItem(scopedStorageKey('38-0:carreira', 'user-1'), JSON.stringify({ ...emptyCareer(), multiplayerRooms: ['ABC234|', 'ABC234|p1'] }))
    expect(loadCareer('user-1').multiplayerRooms).toEqual(['ABC234|p1'])
  })
})

describe('the cloud sync of the trophy room respects the room key', () => {
  it('a room that came down with the sync is not counted again when opened on this device', async () => {
    // Device A finished the room and pushed its trophy room.
    saveRecord(roomEntry(), 'device-a')
    cloud.row = {
      records: loadRecords('device-a'),
      career: loadCareer('device-a'),
      daily_streak: { current: 0, best: 0, last: -1 },
      daily_played: {},
    }
    localStorage.clear()

    // Device B (or an incognito window): empty storage, the sync brings the wall and the career.
    expect(await syncTrophyRoom('user-1')).toEqual({ ok: true })
    expect(played('user-1')).toBe(1)
    saveRecord(roomEntry({ date: '2026-11-06' }), 'user-1')

    expect(played('user-1')).toBe(1)
    expect(roomCards('user-1')).toHaveLength(1)
  })

  it('a room an old client synced (no room key, other outcome) is not counted again either', async () => {
    cloud.row = {
      records: [legacyEntry({ outcome: 'ELIMINADO' })],
      career: { ...emptyCareer(), campaigns: 1, games: 4, wins: 1, losses: 3, byComp: { [WORLD_CUP]: { played: 1, titles: 0 } } },
    }
    await syncTrophyRoom('user-1')
    saveRecord(roomEntry({ outcome: 'SEM TÍTULO', date: '2026-11-06' }), 'user-1')

    expect(played('user-1')).toBe(1)
    expect(roomCards('user-1')).toEqual([expect.objectContaining({ outcome: 'SEM TÍTULO', date: '2026-11-05', roomPlayerId: 'seat-host' })])
  })

  it('a room whose card fell off the wall is still known through the synced career', async () => {
    for (let i = 0; i < 20; i++) {
      saveRecord(roomEntry({ roomCode: `R${String(i).padStart(5, '0')}`, mode: 'roundRobin', league: 'brasileirao', outcome: 'PERFEITO', w: 38, l: 0, games: 38 }), 'device-a')
    }
    saveRecord(roomEntry(), 'device-a')
    cloud.row = { records: loadRecords('device-a'), career: loadCareer('device-a') }
    localStorage.clear()

    await syncTrophyRoom('user-1')
    saveRecord(roomEntry({ date: '2026-11-06' }), 'user-1')
    expect(played('user-1')).toBe(1)
  })

  it('collapses the repeated cards of a room that came from another device', async () => {
    saveRecord(roomEntry(), 'user-1')
    cloud.row = {
      records: [legacyEntry({ date: '2026-11-04' }), legacyEntry({ date: '2026-11-06' }), legacyEntry({ outcome: 'SEM TÍTULO', date: '2026-11-06' })],
      career: { ...emptyCareer(), campaigns: 1, byComp: { [WORLD_CUP]: { played: 1, titles: 0 } } },
    }
    await syncTrophyRoom('user-1')

    const expected = [expect.objectContaining({ outcome: 'SEM TÍTULO', date: '2026-11-04', roomPlayerId: 'seat-host' })]
    expect(roomCards('user-1')).toEqual(expected)
    expect(cloud.pushes.at(-1)?.records).toEqual(expected)
    expect(played('user-1')).toBe(1)
  })

  it('a save that lands before the sync finishes is still counted once', async () => {
    cloud.row = {
      records: [roomEntry()],
      career: { ...emptyCareer(), campaigns: 1, games: 4, wins: 1, losses: 3, byComp: { [WORLD_CUP]: { played: 1, titles: 0 } }, multiplayerRooms: ['C4SP8T|seat-host'] },
    }
    saveRecord(roomEntry({ date: '2026-11-06' }), 'user-1')
    await syncTrophyRoom('user-1')
    expect(played('user-1')).toBe(1)
    expect(roomCards('user-1')).toEqual([roomEntry()])
  })

  it('the synced ledger keeps one key for a room another device counted without the seat', async () => {
    // Another device reseeded its career from the room's old card (ABC234|) and pushed it; this
    // device reopened the room, seat p1, before the sync.
    cloud.row = {
      records: [legacyEntry({ roomCode: 'ABC234' })],
      career: { ...emptyCareer(), campaigns: 1, games: 4, wins: 1, losses: 3, byComp: { [WORLD_CUP]: { played: 1, titles: 0 } }, multiplayerRooms: ['ABC234|'] },
    }
    saveRecord(roomEntry({ roomCode: 'ABC234', roomPlayerId: 'p1' }), 'user-1')
    await syncTrophyRoom('user-1')

    expect(played('user-1')).toBe(1)
    expect(roomCards('user-1', 'ABC234')).toHaveLength(1)
    expect(storedLedger('user-1')).toEqual(['ABC234|p1'])
    expect((cloud.pushes.at(-1)?.career as CareerStats | undefined)?.multiplayerRooms).toEqual(['ABC234|p1'])
  })
})
