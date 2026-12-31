// The volume alert of the Durable Object rooms, mp-api's side (workers/mp-api/src/roomWriterVolume.ts;
// migrations 0281 to 0283): the limits of each MP_ROOM_RUNTIME, the repetition, a change of runtime,
// a failed measurement, and the cron that runs it after the deletion queue (cron.ts). The SQL runs
// against Postgres in tests/deno/mpRoomWriterVolumeDb.ts and tests/deno/mpRoomWriterChangesDb.ts
// (db:verify); here the database, KV and the clock are fakes, one run per simulated minute.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MP_SCORING_FORMULA_VERSION, PASSPORT_FAMILIES } from '../supabase/functions/_shared/mpScoring/index'
import { DEFAULT_FLAGS, resetFlagsCacheForTests, roomRuntime, type RoomRuntime } from '../workers/mp-api/src/flags'
import { ROOM_DELETION_CLAIM_SQL, ROOM_DELETION_DONE_SQL } from '../workers/mp-api/src/roomDeletions'
import {
  ADDITIONS_PER_RESULT,
  CHANGES_PER_RESULT,
  FORMULA_VERSION,
  RESULTS_SLACK,
  ROOM_DRAIN_MS,
  VOLUME_EXCEEDED,
  VOLUME_REPEAT_MS,
  VOLUME_SQL,
  VOLUME_STATE_KEY,
  VOLUME_UNMEASURED,
  checkRoomWriterVolume,
  parseVolumeState,
  roomVolumeLimits,
  type VolumeCounts,
  type VolumeState,
} from '../workers/mp-api/src/roomWriterVolume'

const dbs = vi.hoisted(() => ({ read: null as unknown, write: null as unknown }))
vi.mock('../workers/mp-api/src/db.ts', () => ({ openReadDb: () => dbs.read, openWriteDb: () => dbs.write }))

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const START = Date.UTC(2026, 11, 27, 12)
const SECRET = '0b6f1c8e-3f0a-4b1e-9c2d-7a5e8f9d1c2b'

const pgError = (code: string) => Object.assign(new Error(`detail naming ${SECRET}`), { name: 'PostgresError', code })

type Row = { rooms: number; rooms_inserted_total: number; rooms_unreported: number; reported_seats: number; results: number; moderations: number; changes: number; changes_irregular: number; name_resets: number; additions: number; changes_unrecorded: number }

/** A database that holds dated writes, KV, one isolate and a clock. `answer` replaces the counts. */
function world(runtime: string) {
  const w = {
    now: START,
    runtime,
    rooms: [] as number[],
    backdated: 0,
    unreported: 0,
    seats: 0,
    results: [] as number[],
    moderations: [] as number[],
    changes: [] as number[],
    irregular: [] as number[],
    additions: [] as number[],
    unrecorded: [] as number[],
    nameResets: [] as number[],
    counterOffset: 1_000,
    answer: null as (() => Promise<Record<string, unknown>[]>) | null,
    kv: null as string | null,
    kvFails: false,
    kvWrites: 0,
    noDb: false,
    fixed: false,
    reportFails: false,
    callMs: 50,
    local: { state: null as VolumeState | null },
    events: [] as Array<{ name: string; counts: VolumeCounts | null; at: number }>,
    lines: [] as Record<string, unknown>[],
    windows: [] as number[],
    opened: 0,
    closed: 0,
    put(list: 'rooms' | 'results' | 'moderations' | 'changes' | 'irregular' | 'additions' | 'unrecorded' | 'nameResets', n: number) {
      for (let i = 0; i < n; i += 1) w[list].push(w.now)
    },
    run() {
      return checkRoomWriterVolume({
        openDb: () => {
          if (w.noDb) return null
          w.opened += 1
          return {
            sql: {
              unsafe: async (text: string, params: unknown[] = []) => {
                expect(text).toBe(VOLUME_SQL)
                expect(params).toEqual([expect.stringMatching(/^\d+$/), String(MP_SCORING_FORMULA_VERSION)])
                const seconds = Number(params[0])
                w.windows.push(seconds)
                if (w.answer) return w.answer()
                const recent = (list: number[]) => list.filter((at) => at >= w.now - seconds * 1000).length
                const row: Row = {
                  rooms: recent(w.rooms),
                  rooms_inserted_total: w.counterOffset + w.rooms.length + w.backdated,
                  rooms_unreported: w.unreported,
                  reported_seats: w.seats,
                  results: recent(w.results),
                  moderations: recent(w.moderations),
                  changes: recent(w.changes),
                  changes_irregular: recent(w.irregular),
                  name_resets: recent(w.nameResets),
                  additions: recent(w.additions),
                  changes_unrecorded: recent(w.unrecorded),
                }
                return [Object.fromEntries(Object.entries(row).map(([key, value]) => [key, String(value)]))]
              },
            },
            close: async () => {
              w.closed += 1
            },
          }
        },
        runtime: async (): Promise<RoomRuntime> => roomRuntime(w.kvFails ? null : w.runtime),
        runtimeFixed: w.fixed,
        memory: {
          read: async () => {
            if (w.kvFails) throw new TypeError('kv')
            return w.kv
          },
          write: async (text) => {
            if (w.kvFails) throw new TypeError('kv')
            w.kvWrites += 1
            w.kv = text
          },
        },
        local: w.local,
        report: (name, counts) => {
          if (w.reportFails) throw new Error('sentry')
          w.events.push({ name, counts, at: w.now })
        },
        log: (line) => w.lines.push(line),
        now: () => w.now,
        callMs: w.callMs,
      })
    },
    async minutes(n: number) {
      for (let i = 0; i < n; i += 1) {
        w.now += MINUTE
        await w.run()
      }
    },
    names: () => w.events.map((event) => event.name),
  }
  return w
}

describe('limits', () => {
  it('are the ones the pull request explains', () => {
    expect(roomVolumeLimits(roomRuntime('edge'))).toEqual({ rooms: 0, unreported: 0, results: 0, moderations: 0, changes: 0, irregular: 0, additions: 0, nameResets: 0 })
    expect(roomVolumeLimits(roomRuntime('do-staff'))).toEqual({ rooms: 20, unreported: 10, results: 200, moderations: 20, changes: 6_000, irregular: 0, additions: 800, nameResets: 20 })
    expect(roomVolumeLimits(roomRuntime('do-percent:5'))).toEqual({ rooms: 25, unreported: 12, results: 250, moderations: 20, changes: 7_500, irregular: 0, additions: 1_000, nameResets: 20 })
    expect(roomVolumeLimits(roomRuntime('do-percent:100'))).toEqual({ rooms: 120, unreported: 60, results: 1200, moderations: 20, changes: 36_000, irregular: 0, additions: 4_800, nameResets: 20 })
    expect(roomVolumeLimits(roomRuntime('do-all'))).toEqual({ rooms: 120, unreported: 60, results: 1200, moderations: 20, changes: 36_000, irregular: 0, additions: 4_800, nameResets: 20 })
  })
})

it('the highest version a row may have is the one the settlement writes', () => {
  expect(FORMULA_VERSION).toBe(MP_SCORING_FORMULA_VERSION)
})

describe('with the rooms off (edge)', () => {
  it('says nothing while nothing is written, and writes its state once an hour at most', async () => {
    const w = world('edge')
    await w.minutes(180)
    expect(w.events).toEqual([])
    expect(w.lines).toEqual([])
    expect(w.kvWrites).toBe(3)
    expect(w.closed).toBe(w.opened)
  })

  it.each([
    ['rooms', 'rooms'],
    ['results', 'results'],
    ['moderations', 'moderations'],
    ['changes', 'changes'],
    ['irregular', 'changes_irregular'],
    ['additions', 'additions'],
    ['nameResets', 'name_resets'],
  ] as const)('one row in %s is one event, and only one', async (list, key) => {
    const w = world('edge')
    await w.minutes(5)
    w.put(list, 1)
    await w.minutes(180)
    expect(w.names()).toEqual([VOLUME_EXCEEDED])
    expect(w.events[0].at).toBe(START + 6 * MINUTE)
    expect(w.events[0].counts).toMatchObject({
      [key]: 1, limit_rooms: 0, limit_results: 0, limit_moderations: 0, limit_changes: 0, limit_changes_irregular: 0, limit_additions: 0, limit_name_resets: 0, window_minutes: 60,
    })
  })

  it('a row written before the first run ever counts too', async () => {
    const w = world('edge')
    w.put('rooms', 1)
    await w.minutes(1)
    expect(w.names()).toEqual([VOLUME_EXCEEDED])
  })

  it('a room dated in the past is caught by the insert counter, once', async () => {
    const w = world('edge')
    await w.minutes(90)
    w.backdated = 1
    await w.minutes(180)
    expect(w.names()).toEqual([VOLUME_EXCEEDED])
    expect(w.events[0].counts).toMatchObject({ rooms: 0, rooms_inserted: 1, limit_rooms: 0 })
  })

  it('a backdated room while another event is muted is told once the mute ends', async () => {
    const w = world('edge')
    await w.minutes(5)
    w.put('rooms', 3)
    await w.minutes(30)
    w.backdated = 1
    await w.minutes(180)
    expect(w.names()).toEqual([VOLUME_EXCEEDED, VOLUME_EXCEEDED])
    expect(w.events[1].counts).toMatchObject({ rooms: 0, rooms_inserted: 1 })
  })

  it('a counter that went back is a new baseline, not an event', async () => {
    const w = world('edge')
    await w.minutes(5)
    w.counterOffset = 0
    await w.minutes(90)
    expect(w.events).toEqual([])
  })
})

describe('with rooms live', () => {
  it.each([
    ['do-staff', 20],
    ['do-percent:30', 50],
    ['do-all', 120],
  ])('%s: %i rooms in an hour are fine, one more is not', async (runtime, limit) => {
    const w = world(runtime)
    await w.minutes(1)
    w.put('rooms', limit)
    await w.minutes(1)
    expect(w.events).toEqual([])
    w.put('rooms', 1)
    await w.minutes(1)
    expect(w.names()).toEqual([VOLUME_EXCEEDED])
    expect(w.events[0].counts).toMatchObject({ rooms: limit + 1, limit_rooms: limit })
  })

  it('results: the seats of the finished rooms plus two full rooms, and never more than 10 per room', async () => {
    const w = world('do-staff')
    w.seats = 16
    w.put('results', 16 + RESULTS_SLACK)
    await w.minutes(1)
    expect(w.events).toEqual([])
    w.put('results', 1)
    await w.minutes(1)
    expect(w.events[0].counts).toMatchObject({ results: 17 + RESULTS_SLACK, limit_results: 16 + RESULTS_SLACK })

    const full = world('do-staff')
    full.seats = 10_000
    full.put('results', 200)
    await full.minutes(1)
    expect(full.events).toEqual([])
    full.put('results', 1)
    await full.minutes(1)
    expect(full.events[0].counts).toMatchObject({ results: 201, limit_results: 200 })
  })

  it('rooms their Durable Object never reported: half of the limit of rooms', async () => {
    const w = world('do-staff')
    w.unreported = 10
    await w.minutes(1)
    expect(w.events).toEqual([])
    w.unreported = 11
    await w.minutes(1)
    expect(w.events[0].counts).toMatchObject({ rooms_unreported: 11, limit_unreported: 10 })
  })

  it('moderations: 20 are fine, 21 are not', async () => {
    const w = world('do-all')
    w.put('moderations', 20)
    await w.minutes(1)
    expect(w.events).toEqual([])
    w.put('moderations', 1)
    await w.minutes(1)
    expect(w.events[0].counts).toMatchObject({ moderations: 21, limit_moderations: 20 })
  })

  it('player names reset: 20 are fine, 21 are not', async () => {
    const w = world('do-all')
    w.put('nameResets', 20)
    await w.minutes(1)
    expect(w.events).toEqual([])
    w.put('nameResets', 1)
    await w.minutes(1)
    expect(w.events[0].counts).toMatchObject({ name_resets: 21, limit_name_resets: 20 })
  })

  it.each([
    ['do-staff', 6_000],
    ['do-percent:30', 15_000],
    ['do-all', 36_000],
  ])('%s: %i changed rows in an hour are fine, one more is not, whatever the reported seats', async (runtime, limit) => {
    const w = world(runtime)
    w.put('changes', limit)
    await w.minutes(1)
    expect(w.events).toEqual([])
    w.put('changes', 1)
    await w.minutes(1)
    expect(w.events[0].counts).toMatchObject({ changes: limit + 1, limit_changes: limit, reported_seats: 0 })
  })

  it('a full room of accounts with every row to rewrite fits in the smallest live limit', () => {
    // The result, the season, the day, the 7 days of its competition's week, and each family.
    expect(CHANGES_PER_RESULT).toBe(10 + PASSPORT_FAMILIES.length)
    expect(64 * CHANGES_PER_RESULT).toBeLessThanOrEqual(roomVolumeLimits(roomRuntime('do-staff')).changes)
  })

  it('standings added: four for each result the hour may have', async () => {
    const w = world('do-all')
    w.seats = 16
    w.put('additions', (16 + RESULTS_SLACK) * ADDITIONS_PER_RESULT)
    await w.minutes(1)
    expect(w.events).toEqual([])
    w.put('additions', 1)
    await w.minutes(1)
    expect(w.events[0].counts).toMatchObject({ additions: 577, limit_additions: 576, results: 0 })

    const full = world('do-staff')
    full.seats = 10_000
    full.put('additions', 800)
    await full.minutes(1)
    expect(full.events).toEqual([])
    full.put('additions', 1)
    await full.minutes(1)
    expect(full.events[0].counts).toMatchObject({ additions: 801, limit_additions: 800 })
  })

  it.each(['do-staff', 'do-percent:30', 'do-all'])('%s: a full room of new accounts fits before it is reported finished', async (runtime) => {
    const w = world(runtime)
    w.put('rooms', 1)
    w.put('results', 64)
    w.put('changes', 64)
    w.put('additions', 64 * ADDITIONS_PER_RESULT)
    await w.minutes(120)
    expect(w.events).toEqual([])
    expect(w.lines).toEqual([])
  })

  it.each(['do-staff', 'do-percent:30', 'do-all'])('%s: one irregular change is an event', async (runtime) => {
    const w = world(runtime)
    await w.minutes(5)
    w.put('changes', 1)
    await w.minutes(1)
    expect(w.events).toEqual([])
    w.put('changes', 1)
    w.put('irregular', 1)
    await w.minutes(120)
    expect(w.names()).toEqual([VOLUME_EXCEEDED])
    expect(w.events[0].counts).toMatchObject({ changes: 2, changes_irregular: 1, limit_changes_irregular: 0 })
  })

  it('the growth of the counter is judged per hour, also after a gap without runs', async () => {
    const w = world('do-staff')
    await w.minutes(1)
    w.now += 5 * HOUR
    w.backdated = 100
    await w.minutes(1)
    expect(w.events).toEqual([])
    w.now += 5 * HOUR
    w.backdated += 101
    await w.minutes(1)
    expect(w.events[0].counts).toMatchObject({ rooms: 0, rooms_inserted: 101 })
  })
})

describe('repetition', () => {
  it('sends a lasting excess once an hour, not once a minute', async () => {
    const w = world('do-staff')
    // One room every two minutes: 30 an hour, always over 20 once there.
    for (let i = 0; i < 180; i += 1) {
      w.put('rooms', i % 2)
      await w.minutes(1)
    }
    const gaps = w.events.slice(1).map((event, i) => event.at - w.events[i].at)
    expect(w.events.length).toBe(3)
    for (const gap of gaps) expect(gap).toBeGreaterThanOrEqual(VOLUME_REPEAT_MS)
    expect(w.lines.filter((line) => line.outcome === 'muted').length).toBeGreaterThan(100)
    expect(w.lines.filter((line) => line.outcome === 'muted').every((line) => line.level === 'info')).toBe(true)
  })

  it('does not wait when the count doubles or another limit falls', async () => {
    const w = world('edge')
    await w.minutes(1)
    w.put('rooms', 2)
    await w.minutes(1)
    w.put('rooms', 1)
    await w.minutes(1)
    expect(w.events).toHaveLength(1)
    w.put('rooms', 1)
    await w.minutes(1)
    expect(w.events).toHaveLength(2)
    w.put('results', 1)
    await w.minutes(1)
    expect(w.events).toHaveLength(3)
    await w.minutes(20)
    expect(w.events).toHaveLength(3)
  })

  it('a new isolate finds the last event in KV', async () => {
    const w = world('edge')
    w.put('rooms', 1)
    await w.minutes(1)
    w.local = { state: null }
    await w.minutes(10)
    expect(w.events).toHaveLength(1)
  })

  it('the isolate remembers when KV cannot save or answers an old state', async () => {
    const w = world('edge')
    await w.minutes(1)
    const old = w.kv
    w.put('rooms', 1)
    await w.minutes(1)
    w.kv = old
    await w.minutes(1)
    expect(w.events).toHaveLength(1)
    expect(parseVolumeState(w.kv)?.alert).not.toBeNull()
  })

  it('an event that could not be sent is tried again', async () => {
    const w = world('edge')
    w.put('rooms', 1)
    w.reportFails = true
    await w.minutes(3)
    expect(w.events).toEqual([])
    expect(w.lines.length).toBeGreaterThan(0)
    w.reportFails = false
    await w.minutes(3)
    expect(w.names()).toEqual([VOLUME_EXCEEDED])
  })
})

describe('a change of MP_ROOM_RUNTIME', () => {
  it('rooms made while live do not count against edge, and a row after it does', async () => {
    const w = world('do-all')
    await w.minutes(10)
    w.put('rooms', 60)
    w.put('results', 100)
    w.runtime = 'edge'
    await w.minutes(1)
    // An isolate that still reads the old flag creates one more.
    w.put('rooms', 1)
    await w.minutes(120)
    expect(w.events).toEqual([])

    w.runtime = 'do-all'
    await w.minutes(10)
    w.runtime = 'edge'
    await w.minutes(5)
    w.put('rooms', 1)
    await w.minutes(1)
    expect(w.events[0].counts).toMatchObject({ rooms: 1, limit_rooms: 0 })
    expect(w.events[0].counts?.window_minutes).toBeLessThan(5)
  })

  it('while the change settles, the old limits hold', async () => {
    const w = world('do-staff')
    await w.minutes(1)
    w.runtime = 'edge'
    w.put('rooms', 21)
    await w.minutes(1)
    expect(w.events[0].counts).toMatchObject({ rooms: 21, limit_rooms: 20 })
  })

  it('do-all to do-staff: the open rooms may still finish, a new room counts against 20', async () => {
    const w = world('do-all')
    await w.minutes(1)
    w.put('rooms', 100)
    w.seats = 10_000
    await w.minutes(1)
    w.runtime = 'do-staff'
    await w.minutes(5)
    w.put('results', 600)
    await w.minutes(1)
    expect(w.events).toEqual([])
    w.put('rooms', 21)
    await w.minutes(1)
    expect(w.events[0].counts).toMatchObject({ rooms: 21, limit_rooms: 20 })

    w.now += ROOM_DRAIN_MS
    w.put('results', 201)
    await w.minutes(1)
    expect(w.events[1].counts).toMatchObject({ results: 201, limit_results: 200 })
  })

  it('do-all to do-staff: the standings of the open rooms may still change', async () => {
    const w = world('do-all')
    await w.minutes(1)
    w.runtime = 'do-staff'
    await w.minutes(5)
    w.put('changes', 6_001)
    await w.minutes(1)
    expect(w.events).toEqual([])

    w.now += ROOM_DRAIN_MS
    w.put('changes', 6_001)
    await w.minutes(1)
    expect(w.events[0].counts).toMatchObject({ changes: 6_001, limit_changes: 6_000 })
  })

  it('do-all to do-staff: the standings the open rooms add still fit', async () => {
    const w = world('do-all')
    w.seats = 10_000
    await w.minutes(1)
    w.runtime = 'do-staff'
    await w.minutes(5)
    w.put('additions', 801)
    await w.minutes(1)
    expect(w.events).toEqual([])

    w.now += ROOM_DRAIN_MS
    w.put('additions', 801)
    await w.minutes(1)
    expect(w.events[0].counts).toMatchObject({ additions: 801, limit_additions: 800 })
  })

  it('an irregular change is an event while the change settles', async () => {
    const w = world('do-all')
    await w.minutes(1)
    w.runtime = 'edge'
    w.put('changes', 1)
    w.put('irregular', 1)
    await w.minutes(1)
    expect(w.events[0].counts).toMatchObject({ changes_irregular: 1, limit_changes: 36_000, limit_changes_irregular: 0 })
  })

  it('a raise after a drop does not bring the rooms of before back', async () => {
    const w = world('do-all')
    w.put('rooms', 100)
    await w.minutes(1)
    w.runtime = 'edge'
    await w.minutes(5)
    w.runtime = 'do-staff'
    await w.minutes(60)
    expect(w.events).toEqual([])
  })

  it('one wrong reading of the flags does not change the limits', async () => {
    const w = world('do-all')
    w.put('rooms', 100)
    await w.minutes(1)
    w.runtime = 'edge'
    await w.minutes(1)
    w.runtime = 'do-all'
    await w.minutes(60)
    expect(w.events).toEqual([])
    expect(w.local.state).toMatchObject({ runtime: 'do-all', before: null, since: 0 })
  })
})

describe('a failed measurement', () => {
  it.each([
    ['a database error', () => Promise.reject(pgError('57014')), 'db:PostgresError:57014'],
    ['a missing function', () => Promise.reject(pgError('42883')), 'function-missing'],
    ['no answer in time', () => new Promise<never>(() => {}), 'db:TimeoutError'],
    ['no row', async () => [], 'bad-answer'],
    ['a count that is not one', async () => [{ rooms: '1', rooms_inserted_total: null, rooms_unreported: '0', reported_seats: '0', results: '0', moderations: '0', changes: '0', changes_irregular: '0', name_resets: '0', additions: '0', changes_unrecorded: '0' }], 'bad-answer'],
    ['no count of the additions', async () => [{ rooms: '0', rooms_inserted_total: '0', rooms_unreported: '0', reported_seats: '0', results: '0', moderations: '0', changes: '0', changes_irregular: '0', name_resets: '0', changes_unrecorded: '0' }], 'bad-answer'],
    ['no count of the changes not recorded', async () => [{ rooms: '0', rooms_inserted_total: '0', rooms_unreported: '0', reported_seats: '0', results: '0', moderations: '0', changes: '0', changes_irregular: '0', name_resets: '0', additions: '0' }], 'bad-answer'],
    ['no count of the changes', async () => [{ rooms: '0', rooms_inserted_total: '0', rooms_unreported: '0', reported_seats: '0', results: '0', moderations: '0' }], 'bad-answer'],
  ])('%s: a line per run, an event per hour', async (_name, answer, reason) => {
    const w = world('edge')
    w.callMs = 2
    w.answer = answer
    await w.minutes(61)
    expect(w.names()).toEqual([VOLUME_UNMEASURED, VOLUME_UNMEASURED])
    expect(w.events[1].at - w.events[0].at).toBe(VOLUME_REPEAT_MS)
    expect(w.events[0].counts).toBeNull()
    expect(w.lines).toHaveLength(61)
    expect(w.lines[0]).toEqual({ evt: VOLUME_UNMEASURED, level: 'error', outcome: 'unmeasured', reason })
    expect(JSON.stringify([w.lines, w.events, w.kv])).not.toContain(SECRET)
    expect(w.closed).toBe(w.opened)
  })

  it('does not hide an excess once it measures again', async () => {
    const w = world('edge')
    w.answer = () => Promise.reject(pgError('57014'))
    w.put('rooms', 1)
    await w.minutes(2)
    w.answer = null
    await w.minutes(1)
    expect(w.names()).toEqual([VOLUME_UNMEASURED, VOLUME_EXCEEDED])
  })

  it('a change the database could not record: a line per run while it is in the window, and one event', async () => {
    const w = world('do-all')
    await w.minutes(5)
    w.put('unrecorded', 3)
    w.now += MINUTE
    expect(await w.run()).toBe('unmeasured')
    await w.minutes(120)
    expect(w.names()).toEqual([VOLUME_UNMEASURED])
    expect(w.events[0].counts).toBeNull()
    expect(w.lines[0]).toEqual({ evt: VOLUME_UNMEASURED, level: 'error', outcome: 'unmeasured', reason: 'changes-unrecorded', changes_unrecorded: 3 })
    expect(w.lines).toHaveLength(60)
  })

  it('a change the database could not record does not hide an excess', async () => {
    const w = world('do-all')
    w.put('unrecorded', 1)
    w.put('irregular', 1)
    w.now += MINUTE
    expect(await w.run()).toBe('alerted')
    expect(w.names()).toEqual([VOLUME_EXCEEDED, VOLUME_UNMEASURED])
  })

  it('KV down: edge may be a default, so it says so and only the limits of do-all hold', async () => {
    const w = world('do-all')
    w.kvFails = true
    w.put('rooms', 120)
    await w.minutes(3)
    expect(w.names()).toEqual([VOLUME_UNMEASURED])
    expect(w.lines.some((line) => line.reason === 'runtime-unknown:state:TypeError')).toBe(true)
    w.put('rooms', 1)
    await w.minutes(1)
    expect(w.names()).toEqual([VOLUME_UNMEASURED, VOLUME_EXCEEDED])
  })

  it('KV down: an irregular change is still an event', async () => {
    const w = world('do-all')
    w.kvFails = true
    w.put('irregular', 1)
    await w.minutes(3)
    expect([...w.names()].sort()).toEqual([VOLUME_EXCEEDED, VOLUME_UNMEASURED])
  })

  it('KV down with MP_FORCE_LEGACY: edge is certain, so one room is an event', async () => {
    const w = world('edge')
    w.fixed = true
    w.kvFails = true
    w.put('rooms', 1)
    await w.minutes(3)
    expect(w.names()).toEqual([VOLUME_EXCEEDED])
  })

  it('a deploy without the reader binding logs a warning and sends no event', async () => {
    const w = world('edge')
    w.noDb = true
    await w.minutes(2)
    expect(w.events).toEqual([])
    expect(w.lines).toEqual(Array.from({ length: 2 }, () => ({ evt: VOLUME_UNMEASURED, level: 'warn', outcome: 'db-unavailable' })))
  })

  it('a state in KV that is not one starts afresh', async () => {
    for (const text of ['', '{', '[]', '{"at":1}', '{"at":-1,"since":0,"runtime":"edge"}']) {
      expect(parseVolumeState(text)).toBeNull()
      const w = world('edge')
      w.kv = text
      w.put('rooms', 1)
      await w.minutes(2)
      expect(w.names()).toEqual([VOLUME_EXCEEDED])
    }
  })
})

describe('the cron', () => {
  const USER = '00000901-1111-4111-8111-000000000901'
  const ROOM = '00000101-1111-4111-8111-000000000101'
  let deleted: string[]
  let done: unknown[][]
  let order: string[]
  let runCron: typeof import('../workers/mp-api/src/cron')['runCron']

  beforeEach(async () => {
    resetFlagsCacheForTests()
    vi.resetModules()
    ;({ runCron } = await import('../workers/mp-api/src/cron'))
    for (const method of ['log', 'warn', 'error'] as const) vi.spyOn(console, method).mockImplementation(() => {})
    deleted = []
    done = []
    order = []
    let pending = true
    dbs.write = {
      sql: {
        unsafe: async (text: string, params: unknown[] = []) => {
          if (text === ROOM_DELETION_CLAIM_SQL) {
            const rows = pending ? [{ room_id: ROOM, code: 'R000001', user_id: USER, attempts: 1 }] : []
            pending = false
            return rows
          }
          expect(text).toBe(ROOM_DELETION_DONE_SQL)
          done.push(params)
          order.push('deleted')
          return [{ done: true }]
        },
        begin: async () => { throw new Error('the cron opened a transaction') },
      },
      close: async () => {},
    }
  })

  afterEach(() => {
    vi.restoreAllMocks()
    dbs.read = null
    dbs.write = null
  })

  const env = (extra: Record<string, unknown> = {}) => ({
    ROOMS: { getByName: () => ({ accountDeleted: async (id: string) => { deleted.push(id); return true } }) },
    ...extra,
  }) as never

  const reader = (unsafe: () => Promise<unknown>) => ({ sql: { unsafe: () => { order.push('measured'); return unsafe() } }, close: async () => {} })
  const oneRoom = {
    rooms: '1', rooms_inserted_total: '1', rooms_unreported: '0', reported_seats: '0', results: '0', moderations: '0', changes: '0', changes_irregular: '0', name_resets: '0',
    additions: '0', changes_unrecorded: '0',
  }

  it('delivers the deletions first and then reports the excess', async () => {
    dbs.read = reader(async () => [oneRoom])
    const report = vi.fn()
    await runCron(env(), { waitUntil: () => {}, report })
    expect(deleted).toEqual([USER])
    expect(order).toEqual(['deleted', 'measured'])
    expect(report).toHaveBeenCalledTimes(1)
    expect(report).toHaveBeenCalledWith(VOLUME_EXCEEDED, expect.objectContaining({ rooms: 1, limit_rooms: 0 }))
  })

  it.each([
    ['the measurement fails', () => { dbs.read = reader(async () => { throw pgError('57014') }) }, () => {}],
    ['Sentry throws', () => { dbs.read = reader(async () => [oneRoom]) }, () => { throw new Error('sentry') }],
    ['the reader does not open', () => { Object.defineProperty(dbs, 'read', { configurable: true, get: () => { throw new Error('open') }, set: () => {} }) }, () => {}],
  ])('the deletion is delivered and the cron ends well when %s', async (_name, arrange, report) => {
    arrange()
    try {
      await expect(runCron(env(), { waitUntil: () => {}, report })).resolves.toBeUndefined()
      expect(deleted).toEqual([USER])
      expect(done).toEqual([[ROOM, USER]])
      expect(vi.mocked(console.error)).toHaveBeenCalled()
    } finally {
      Object.defineProperty(dbs, 'read', { configurable: true, writable: true, value: null })
    }
  })

  it('still measures when the deletions throw', async () => {
    dbs.read = reader(async () => [oneRoom])
    dbs.write = { ...(dbs.write as object), close: () => { throw new Error('close') } }
    const report = vi.fn()
    await expect(runCron(env(), { waitUntil: () => {}, report })).rejects.toThrow('close')
    expect(order).toEqual(['deleted', 'measured'])
    expect(report).toHaveBeenCalledTimes(1)
  })

  it('reads the runtime and keeps its state in FLAGS', async () => {
    const kv = new Map([['MP_ROOM_RUNTIME', 'do-staff']])
    dbs.read = reader(async () => [oneRoom])
    const report = vi.fn()
    const FLAGS = { get: async (key: string) => kv.get(key) ?? null, put: async (key: string, value: string) => { kv.set(key, value) } }
    await runCron(env({ FLAGS }), { waitUntil: () => {}, report })
    expect(report).not.toHaveBeenCalled()
    expect(parseVolumeState(kv.get(VOLUME_STATE_KEY) ?? null)).toMatchObject({ runtime: 'do-staff', baseline: { inserted: 1 } })
    expect(DEFAULT_FLAGS.roomRuntime.mode).toBe('edge')
  })
})
