// The volume alert of the Durable Object rooms (Phase 3; migrations 0281 to 0283): each minute
// mp-api's cron (cron.ts) counts what mp_api_writer added in the last hour (rooms in the directory,
// results of those rooms, standings rows, chat moderations, name resets) and the result and standings
// rows it changed, and compares them with what MP_ROOM_RUNTIME should produce. Over a limit it sends one
// Sentry event, `mp-room-writer-volume-exceeded`, with the counts and the limits.
//
// Limits per hour (roomVolumeLimits):
//
//                 rooms     unreported    results                                    moderations
//   edge          0         -             0                                          0
//   do-staff      20        10            min(200, reported seats + 128)             20
//   do-percent:N  20 + N    half          min(10 x rooms, reported seats + 128)      20
//   do-all        120       60            min(1200, reported seats + 128)            20
//
//                 changes            irregular changes    additions        name resets
//   edge          0                  0                    0                0
//   any other     300 x rooms        0                    4 x results      20
//
//   - rooms: the larger of the rows dated in the hour and the growth of Postgres' own insert counter,
//     which a backdated created_at does not escape. Growth is judged per hour since its baseline.
//   - unreported: rooms older than 10 minutes that their Durable Object never reported. A row that
//     no room stands behind is the mark of a write that did not come from mp-api. Under `edge` every
//     room is already over the limit, so this one is not judged apart.
//   - results: 10 per room, and never more than the seats of the rooms reported finished plus two
//     full rooms (128), whose finish may still wait in their outbox.
//   - changes: rows, not accounts. A result rewrites at most CHANGES_PER_RESULT rows of its account,
//     and 10 results per room are allowed, whatever the reported seats: a settlement tried again may
//     write its standings long after its results.
//   - irregular changes: what no settlement does (0282 has the rule of each table, 0283 the one of an
//     added standing), or a row scored with a version above FORMULA_VERSION. One is over the
//     limit under every runtime, also while a change of runtime settles. After mp-api goes back to a
//     lower version, the rows of the higher one count for up to an hour.
//   - additions: standings rows. A result adds at most ADDITIONS_PER_RESULT, so the limit is that many
//     for each result the hour may have (the column above, not the results counted: a settlement tried
//     again may write its standings after the hour of its results).
//   - name resets: player names that moderators of the rooms reset.
//
// A change of MP_ROOM_RUNTIME to a lower limit does not count what the old value allowed: other
// isolates and KV follow within RUNTIME_SETTLE_MS, so until then the old limits hold, and from then
// on the hour starts at that moment. The rooms already open keep playing (a room never changes
// runtime), so between live values the old limit of results holds for the lifetime of a room. After
// a change to `edge` it does not: `edge` with rooms still open is the emergency stop, and results
// written after it are reported. The planned way out is do-staff with an empty staff list first.
//
// Repetition: the state lives in KV (`memory`) and in the isolate. While an excess lasts it is sent
// again after VOLUME_REPEAT_MS, or sooner when a count doubles or another limit falls.
// KV may answer an old value for a minute in another place, so a second event of the same excess is
// possible, not one per minute.
//
// A failed measurement is never silent: each failed run logs a line, and at most once per
// VOLUME_REPEAT_MS it sends `mp-room-writer-volume-unmeasured`. When KV fails, `edge` may only be the
// default of the flags, so the limits of do-all hold for that run and it counts as a failure.
// The same goes for a change that the database could not record: the limits are still judged, on counts
// that may be short. A deploy without the reader binding (dev, staging) only logs.
//
// What stays out of reach: a result dated in the past, inside a directory room that already exists.
//
// Logs and events carry counts, limits and error classes only: never an account, a room or a code.
//
// Deno-clean (tests/deno/mpRoomWriterVolumeDb.ts runs it against the db:verify database): relative
// imports only, no Worker, Node or npm import.
import { errorClass, intIn, isObject, own, sqlState } from './effectValues.ts'
import { roomRuntime, type RoomRuntime } from './roomRuntimeFlag.ts'
import type { ReadSql } from './seasonRanking.ts'
import { errorName } from '../../../supabase/functions/_shared/errorLabel.ts'

export const VOLUME_EXCEEDED = 'mp-room-writer-volume-exceeded'
export const VOLUME_UNMEASURED = 'mp-room-writer-volume-unmeasured'
/** The KV key of the state, next to the flags. */
export const VOLUME_STATE_KEY = 'mp-room-writer-volume'

const VOLUME_WINDOW_MS = 60 * 60_000
/** How long the same excess, or the same failure, stays quiet after its event. */
export const VOLUME_REPEAT_MS = 60 * 60_000
/** The flag cache of an isolate (30 s) plus the propagation of KV (60 s), and room to spare. */
const RUNTIME_SETTLE_MS = 2 * 60_000
/** ROOM_LIFETIME_MS of mpCore/room.ts, plus an hour for its last effects. */
export const ROOM_DRAIN_MS = 7 * 60 * 60_000
/** Results that may arrive before their room is reported finished: two full rooms. */
export const RESULTS_SLACK = 128
/** How long the flags, the state and the database each have to answer. */
const VOLUME_CALL_MS = 8_000

export const VOLUME_SQL = `
  select v.rooms::text as rooms, v.rooms_inserted_total::text as rooms_inserted_total,
    v.rooms_unreported::text as rooms_unreported, v.reported_seats::text as reported_seats,
    v.results::text as results, v.moderations::text as moderations,
    c.changes::text as changes, c.changes_irregular::text as changes_irregular, c.name_resets::text as name_resets,
    c.additions::text as additions, c.unrecorded::text as changes_unrecorded
  from public.mp_room_writer_volume($1::text::integer) v, public.mp_room_writer_changes($1::text::integer, $2::text::integer) c`

/**
 * MP_SCORING_FORMULA_VERSION of mpScoring, the version the settlement of this same Worker writes: a copy,
 * as FAMILIES is, and the same test compares it.
 */
export const FORMULA_VERSION = 1

/** The parameters of VOLUME_SQL: the window, and the highest formula version a row may have. */
export const volumeParams = (seconds: string | null) => [seconds, String(FORMULA_VERSION)]

/** PASSPORT_FAMILIES of mpScoring, which a Worker does not import; tests/mp-api-writer-volume.test.ts compares them. */
const FAMILIES = 20

/**
 * The most existing rows one result rewrites: the result itself, frozen after its insert; and, of its
 * account, the season, each family of the season, the day, and each day of the week of its competition.
 */
export const CHANGES_PER_RESULT = 1 + 1 + FAMILIES + 1 + 7

/** The most standings rows one result adds: the season, its family, the day and the day of its competition. */
export const ADDITIONS_PER_RESULT = 4

export type VolumeLimits = {
  rooms: number
  unreported: number
  results: number
  moderations: number
  changes: number
  irregular: number
  additions: number
  nameResets: number
}

/** Rooms per hour each runtime may add. */
function roomsLimit(runtime: RoomRuntime): number {
  if (runtime.mode === 'edge') return 0
  if (runtime.mode === 'do-staff') return 20
  if (runtime.mode === 'do-percent') return 20 + runtime.percent
  return 120
}

/** What one hour may add. `results` and `additions` are the ceilings before the reported seats lower them. */
export function roomVolumeLimits(runtime: RoomRuntime): VolumeLimits {
  const rooms = roomsLimit(runtime)
  const results = rooms * 10
  const commands = rooms === 0 ? 0 : 20
  return {
    rooms, unreported: Math.floor(rooms / 2), results, moderations: commands,
    changes: results * CHANGES_PER_RESULT, irregular: 0, additions: results * ADDITIONS_PER_RESULT, nameResets: commands,
  }
}

/** The numbers of an event: these keys and nothing else (sentryScrub.ts keeps the same list). */
export type VolumeCounts = {
  rooms: number
  rooms_inserted: number
  rooms_unreported: number
  reported_seats: number
  results: number
  moderations: number
  changes: number
  changes_irregular: number
  additions: number
  name_resets: number
  limit_rooms: number
  limit_unreported: number
  limit_results: number
  limit_moderations: number
  limit_changes: number
  limit_changes_irregular: number
  limit_additions: number
  limit_name_resets: number
  window_minutes: number
}

type Measure = {
  rooms: number
  insertedTotal: number
  unreported: number
  reportedSeats: number
  results: number
  moderations: number
  changes: number
  irregular: number
  additions: number
  nameResets: number
  /** Changes and additions the database could not record: the two counts may be short by them. */
  unrecorded: number
}

type Metric = keyof VolumeLimits
const METRICS: readonly Metric[] = ['rooms', 'unreported', 'results', 'moderations', 'changes', 'irregular', 'additions', 'nameResets']
type Excess = Partial<Record<Metric, number>>

/** What one run leaves for the next. */
export type VolumeState = {
  /** When this state was written: the newest of KV and the isolate wins. */
  at: number
  /** MP_ROOM_RUNTIME of the last run, as flags.ts reads it. */
  runtime: string
  /** The runtime a lower one replaced, while its rooms may still be playing. */
  before: string | null
  /** Nothing before this moment counts against `runtime`. */
  since: number
  /** The reading of the insert counter that growth is measured from. */
  baseline: { inserted: number; at: number } | null
  /** The last `exceeded` event: when, and the count of each limit it broke. */
  alert: { at: number; values: Excess } | null
  /** When the last `unmeasured` event went out. */
  unmeasuredAt: number | null
}

type VolumeDb = { sql: ReadSql; close: () => Promise<void> }

export interface VolumeDeps {
  /** A client of mp_api_reader, or null when the deploy has no reader binding. */
  openDb: () => VolumeDb | null
  runtime: () => Promise<RoomRuntime>
  /** The runtime does not come from KV (MP_FORCE_LEGACY, or no FLAGS binding). */
  runtimeFixed: boolean
  /** The state across isolates; null without a FLAGS binding. */
  memory: { read: () => Promise<string | null>; write: (text: string) => Promise<void> } | null
  /** The state of this isolate. */
  local: { state: VolumeState | null }
  /** Sends a Sentry event of a fixed name. */
  report: (name: typeof VOLUME_EXCEEDED | typeof VOLUME_UNMEASURED, counts: VolumeCounts | null) => void
  log: (line: Record<string, unknown>) => void
  waitUntil?: (promise: Promise<unknown>) => void
  now?: () => number
  callMs?: number
}

export type VolumeRun = 'within' | 'alerted' | 'muted' | 'unmeasured' | 'db-unavailable'

const runtimeText = (runtime: RoomRuntime) => (runtime.mode === 'do-percent' ? `do-percent:${runtime.percent}` : runtime.mode)

class Timeout extends Error {
  override name = 'TimeoutError'
}

async function within<T>(promise: PromiseLike<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, fail) => {
        timer = setTimeout(() => fail(new Timeout('volume')), ms)
      }),
    ])
  } finally {
    if (timer !== null) clearTimeout(timer)
  }
}

const time = (value: unknown) => intIn(value, 0, Number.MAX_SAFE_INTEGER)

/** The state as KV holds it, or null when it is not one (the run then starts afresh). */
export function parseVolumeState(text: string | null): VolumeState | null {
  if (text === null) return null
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return null
  }
  const at = time(own(raw, 'at'))
  const runtime = own(raw, 'runtime')
  const before = own(raw, 'before')
  const since = time(own(raw, 'since'))
  if (at === null || since === null || typeof runtime !== 'string') return null
  const base = own(raw, 'baseline')
  const inserted = time(own(base, 'inserted'))
  const baseAt = time(own(base, 'at'))
  const alert = own(raw, 'alert')
  const alertAt = time(own(alert, 'at'))
  const alertValues = own(alert, 'values')
  const values: Excess = {}
  for (const metric of METRICS) {
    const value = time(own(alertValues, metric))
    if (value !== null) values[metric] = value
  }
  return {
    at,
    runtime: runtimeText(roomRuntime(runtime)),
    before: typeof before === 'string' ? runtimeText(roomRuntime(before)) : null,
    since,
    baseline: inserted !== null && baseAt !== null ? { inserted, at: baseAt } : null,
    alert: alertAt !== null && isObject(alertValues) ? { at: alertAt, values } : null,
    unmeasuredAt: time(own(raw, 'unmeasuredAt')),
  }
}

/** The state once this run has read MP_ROOM_RUNTIME. */
function followRuntime(state: VolumeState | null, runtime: RoomRuntime, now: number): VolumeState {
  const text = runtimeText(runtime)
  if (!state) return { at: now, runtime: text, before: null, since: 0, baseline: null, alert: null, unmeasuredAt: null }
  if (state.runtime === text) return state
  const limit = roomsLimit(runtime)
  const last = roomRuntime(state.runtime)
  const older = state.before !== null && now < state.since + ROOM_DRAIN_MS ? roomRuntime(state.before) : null
  const before = older && roomsLimit(older) > roomsLimit(last) ? older : last
  if (roomsLimit(before) <= limit) return { ...state, runtime: text, before: null, since: 0 }
  const lowered = roomsLimit(last) > limit
  return {
    ...state,
    runtime: text,
    before: runtimeText(before),
    since: lowered ? now + RUNTIME_SETTLE_MS : state.since,
    baseline: lowered ? null : state.baseline,
  }
}

const COUNT = /^\d{1,15}$/

function measureOf(rows: Record<string, unknown>[]): Measure | null {
  if (rows.length !== 1) return null
  const row = rows[0]
  const count = (key: string) => (typeof row[key] === 'string' && COUNT.test(row[key]) ? Number(row[key]) : null)
  const rooms = count('rooms')
  const insertedTotal = count('rooms_inserted_total')
  const unreported = count('rooms_unreported')
  const reportedSeats = count('reported_seats')
  const results = count('results')
  const moderations = count('moderations')
  const changes = count('changes')
  const irregular = count('changes_irregular')
  const additions = count('additions')
  const nameResets = count('name_resets')
  const unrecorded = count('changes_unrecorded')
  if (rooms === null || insertedTotal === null || unreported === null || reportedSeats === null || results === null || moderations === null
    || changes === null || irregular === null || additions === null || nameResets === null || unrecorded === null) return null
  return { rooms, insertedTotal, unreported, reportedSeats, results, moderations, changes, irregular, additions, nameResets, unrecorded }
}

/** Whether an excess is news next to the last event. */
function isNews(last: VolumeState['alert'], excess: Excess, now: number): boolean {
  if (!last || now - last.at >= VOLUME_REPEAT_MS || now < last.at) return true
  return METRICS.some((metric) => {
    const value = excess[metric]
    if (value === undefined) return false
    const sent = last.values[metric]
    return sent === undefined || value >= sent * 2
  })
}

/** One run of the cron: measure, compare, report. Never throws. */
export async function checkRoomWriterVolume(deps: VolumeDeps): Promise<VolumeRun> {
  const say = (outcome: VolumeRun, level: 'info' | 'warn' | 'error', extra: Record<string, unknown> = {}): VolumeRun => {
    // A quiet run says nothing: the cron runs every minute.
    if (outcome === 'within') return outcome
    const evt = outcome === 'unmeasured' || outcome === 'db-unavailable' ? VOLUME_UNMEASURED : VOLUME_EXCEEDED
    try {
      deps.log({ evt, level, outcome, ...extra })
    } catch (error) {
      // A log that fails must not reach the cron.
      console.warn(JSON.stringify({ evt: 'mp-room-writer-volume-log-error', error: errorName(error) }))
    }
    return outcome
  }

  let db: VolumeDb | null = null
  try {
    try {
      db = deps.openDb()
    } catch (error) {
      return await unmeasured(deps, say, `open:${errorClass(error)}`)
    }
    if (!db) return say('db-unavailable', 'warn')
    return await measureAndJudge(deps, db, say)
  } catch (error) {
    return say('unmeasured', 'error', { reason: `run:${errorClass(error)}` })
  } finally {
    if (db) {
      const closing = db.close().catch((error: unknown) => {
        console.warn(JSON.stringify({ evt: 'mp-api-db-close-error', error: errorName(error) }))
      })
      if (deps.waitUntil) deps.waitUntil(closing)
      else await closing
    }
  }
}

type Say = (outcome: VolumeRun, level: 'info' | 'warn' | 'error', extra?: Record<string, unknown>) => VolumeRun

type Remembered = { state: VolumeState | null; text: string | null; failed: string | null }

async function recall(deps: VolumeDeps): Promise<Remembered> {
  const local = deps.local.state
  if (!deps.memory) return { state: local, text: null, failed: null }
  try {
    const text = await within(deps.memory.read(), deps.callMs ?? VOLUME_CALL_MS)
    const stored = parseVolumeState(text)
    return { state: stored && (!local || stored.at >= local.at) ? stored : local, text, failed: null }
  } catch (error) {
    return { state: local, text: null, failed: `state:${errorClass(error)}` }
  }
}

/** Keeps the state in the isolate, and in KV when it differs from what KV holds. */
async function keep(deps: VolumeDeps, remembered: Remembered, state: VolumeState, now: number): Promise<void> {
  const same = remembered.state !== null && JSON.stringify(remembered.state) === JSON.stringify(state)
  const next = same ? state : { ...state, at: now }
  deps.local.state = next
  const text = JSON.stringify(next)
  if (!deps.memory || text === remembered.text) return
  try {
    await within(deps.memory.write(text), deps.callMs ?? VOLUME_CALL_MS)
  } catch (error) {
    // The isolate still holds it, and the next run writes it again.
    deps.log({ evt: VOLUME_UNMEASURED, level: 'warn', outcome: 'state-not-saved', reason: errorClass(error) })
  }
}

/** The state after a failure, once its event went out (at most one per VOLUME_REPEAT_MS). */
function reportUnmeasured(deps: VolumeDeps, state: VolumeState, now: number): VolumeState {
  const last = state.unmeasuredAt
  if (last !== null && now >= last && now - last < VOLUME_REPEAT_MS) return state
  deps.report(VOLUME_UNMEASURED, null)
  return { ...state, unmeasuredAt: now }
}

async function unmeasured(deps: VolumeDeps, say: Say, reason: string): Promise<VolumeRun> {
  // The line first: whatever the state store or the report does next, the failure is on record.
  const run = say('unmeasured', 'error', { reason })
  const now = (deps.now ?? Date.now)()
  const remembered = await recall(deps)
  const state = remembered.state ?? followRuntime(null, { mode: 'edge' }, now)
  await keep(deps, remembered, reportUnmeasured(deps, state, now), now)
  return run
}

async function measureAndJudge(deps: VolumeDeps, db: VolumeDb, say: Say): Promise<VolumeRun> {
  const callMs = deps.callMs ?? VOLUME_CALL_MS
  const now = (deps.now ?? Date.now)()
  const remembered = await recall(deps)
  let flagged: RoomRuntime = { mode: 'edge' }
  let doubt = remembered.failed
  try {
    flagged = await within(deps.runtime(), callMs)
  } catch (error) {
    doubt = `flags:${errorClass(error)}`
  }
  // The flags read the same store: when it fails, `edge` may only be their default.
  const unknown = doubt !== null && !deps.runtimeFixed && flagged.mode === 'edge'
  let state = unknown
    ? remembered.state ?? followRuntime(null, { mode: 'edge' }, now)
    : followRuntime(remembered.state, flagged, now)

  const settling = now < state.since
  const judged: RoomRuntime = unknown ? { mode: 'do-all' } : settling && state.before !== null ? roomRuntime(state.before) : flagged
  const windowMs = settling ? VOLUME_WINDOW_MS : Math.min(VOLUME_WINDOW_MS, Math.max(1_000, now - state.since))

  let measure: Measure | null
  try {
    measure = measureOf(await within(db.sql.unsafe(VOLUME_SQL, volumeParams(String(Math.floor(windowMs / 1_000)))), callMs))
  } catch (error) {
    // 42883: a function is not there (0281 or 0283 not applied yet).
    return await unmeasured(deps, say, sqlState(error) === '42883' ? 'function-missing' : `db:${errorClass(error)}`)
  }
  if (!measure) return await unmeasured(deps, say, 'bad-answer')

  const limits = roomVolumeLimits(judged)
  // Rooms opened under the old live value still finish under the new one.
  const draining = judged.mode !== 'edge' && state.before !== null && now < state.since + ROOM_DRAIN_MS
  const resultsCeiling = draining ? Math.max(limits.results, roomVolumeLimits(roomRuntime(state.before)).results) : limits.results
  limits.results = judged.mode === 'edge' ? 0 : Math.min(resultsCeiling, measure.reportedSeats + RESULTS_SLACK)
  limits.changes = resultsCeiling * CHANGES_PER_RESULT
  limits.additions = limits.results * ADDITIONS_PER_RESULT

  // A counter below its baseline was reset: this run starts it again.
  const baseline = state.baseline && measure.insertedTotal >= state.baseline.inserted && now >= state.baseline.at ? state.baseline : null
  const inserted = baseline ? measure.insertedTotal - baseline.inserted : 0
  const hours = baseline ? Math.max(1, (now - baseline.at) / VOLUME_WINDOW_MS) : 1

  const excess: Excess = {}
  if (measure.rooms > limits.rooms || inserted > limits.rooms * hours) excess.rooms = Math.max(measure.rooms, inserted)
  if (judged.mode !== 'edge' && measure.unreported > limits.unreported) excess.unreported = measure.unreported
  if (measure.results > limits.results) excess.results = measure.results
  if (measure.moderations > limits.moderations) excess.moderations = measure.moderations
  if (measure.changes > limits.changes) excess.changes = measure.changes
  if (measure.irregular > limits.irregular) excess.irregular = measure.irregular
  if (measure.additions > limits.additions) excess.additions = measure.additions
  if (measure.nameResets > limits.nameResets) excess.nameResets = measure.nameResets

  let run: VolumeRun = 'within'
  if (Object.keys(excess).length > 0) {
    const counts: VolumeCounts = {
      rooms: measure.rooms,
      rooms_inserted: inserted,
      rooms_unreported: measure.unreported,
      reported_seats: measure.reportedSeats,
      results: measure.results,
      moderations: measure.moderations,
      changes: measure.changes,
      changes_irregular: measure.irregular,
      additions: measure.additions,
      name_resets: measure.nameResets,
      limit_rooms: limits.rooms,
      limit_unreported: limits.unreported,
      limit_results: limits.results,
      limit_moderations: limits.moderations,
      limit_changes: limits.changes,
      limit_changes_irregular: limits.irregular,
      limit_additions: limits.additions,
      limit_name_resets: limits.nameResets,
      window_minutes: Math.ceil(windowMs / 60_000),
    }
    if (isNews(state.alert, excess, now)) {
      run = say('alerted', 'error', counts)
      // Marked after the send: a report that throws is tried again by the next run.
      deps.report(VOLUME_EXCEEDED, counts)
      state = { ...state, alert: { at: now, values: excess } }
    } else {
      run = say('muted', 'info', counts)
    }
  }
  // An event has told of the growth so far. While one is muted the growth waits for the next event.
  const renew = !baseline || run === 'alerted' || (run === 'within' && now - baseline.at >= VOLUME_WINDOW_MS)
  if (!settling && !unknown && renew) state = { ...state, baseline: { inserted: measure.insertedTotal, at: now } }
  if (unknown) {
    say('unmeasured', 'error', { reason: `runtime-unknown:${doubt}` })
    state = reportUnmeasured(deps, state, now)
    if (run === 'within') run = 'unmeasured'
  }
  if (measure.unrecorded > 0) {
    say('unmeasured', 'error', { reason: 'changes-unrecorded', changes_unrecorded: measure.unrecorded })
    state = reportUnmeasured(deps, state, now)
    if (run === 'within') run = 'unmeasured'
  }
  await keep(deps, remembered, state, now)
  return run
}
