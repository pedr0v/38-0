// Client half of the server-authoritative Daily agenda.
//
// The problem this solves is not "the client might be wrong". It is that two builds can BOTH be
// right about their own code and still disagree: publishing one curated duel shifts the fallback
// queue for every later day (scheduledDaysBefore), so the same calendar day resolves differently
// depending on which dailyDuels.ts you are running. Two agendas mean two challenge_key values,
// which means the same person could submit twice — which is why the server rejects the mismatch.
//
// So the agenda is fetched, not derived. Two rules make that safe:
//
//   1. HARD TIMEOUT. The Daily is on the first screen and was previously computed synchronously.
//      A slow network must never hold the Home render hostage, so the fetch is bounded and the
//      built-in agenda takes over when it expires.
//   2. NO SUBMIT ON FALL-THROUGH. If we fell back to the built-in agenda we cannot know whether it
//      matches what the server published. Submitting anyway is what creates the duplicate entry.
//      Playing offline stays fine; only the score upload is withheld.

import { getSupabase } from './lib/supabase'

export type DailyAgendaSlot = 'main' | 'extra'

export interface DailyAgendaEntry {
  slot: DailyAgendaSlot
  challengeDate: string
  dayIndex: number
  dailyNumber: number
  pool: string
  league: string
  mode: string
  formationId: string
  style: string
  seed: number
  stars: boolean
  encyclopedia: boolean | null
  duel: unknown
  etag: string
}

export type DailyAgendaState =
  // Nothing attempted yet this session.
  | { status: 'idle' }
  // The server told us what today is. Scores may be submitted, carrying the etag.
  | { status: 'published'; entries: Record<DailyAgendaSlot, DailyAgendaEntry | null> }
  // Offline, too slow, or nothing published for today. Play from the built-in agenda; do NOT submit.
  | { status: 'fallback'; reason: 'timeout' | 'unavailable' | 'empty' }

// 1.5s. Long enough for a normal mobile round-trip, short enough that a bad network costs a
// noticeable pause rather than a broken first paint.
const FETCH_TIMEOUT_MS = 1500

let state: DailyAgendaState = { status: 'idle' }
let inFlight: Promise<DailyAgendaState> | null = null
let inFlightDate: string | null = null
let loadedForDate: string | null = null

export function dailyAgendaState(): DailyAgendaState {
  return state
}

/**
 * True when the played descriptor is provably the published one.
 *
 * NOT used to withhold submission, deliberately. The original design blocked uploads whenever the
 * agenda could not be confirmed, to stop one player getting two ranked entries in a day from two
 * different agendas. That turned out to be already impossible: the submission quota is scoped to
 * the DATE, not the challenge_key —
 *   split_part(quota.challenge_key, ':', 1) = p_challenge_date::text
 *   (supabase/migrations/0052_daily_challenge_extra_slot.sql)
 * — so two pools on one day share one quota and cannot both rank.
 *
 * Withholding would therefore have bought no anticheat benefit while breaking offline play, which
 * works today through the outbox. Unconfirmed submissions go up and the server fails them open as
 * `indeterminate:agenda-etag`.
 *
 * Kept because it is the honest name for "did we confirm today's agenda", and the boot/telemetry
 * path is the natural consumer if you ever want to alarm on how often confirmation fails.
 */
export function dailyAgendaConfirmed(slot: DailyAgendaSlot): boolean {
  return state.status === 'published' && state.entries[slot] !== null
}

/**
 * The etag for a slot, but only when the published row is for `dayIndex`.
 *
 * Requiring the day to match is what stops a recovered outbox entry from attaching today's etag to
 * a submission for an older challenge_date — which the server would read as skew and downgrade a
 * perfectly honest, replayable score to permanently unverified.
 */
export function dailyAgendaEtag(slot: DailyAgendaSlot, dayIndex: number): string | null {
  const entry = dailyAgendaEntry(slot)
  return entry && entry.dayIndex === dayIndex ? entry.etag : null
}

export function dailyAgendaEntry(slot: DailyAgendaSlot): DailyAgendaEntry | null {
  return state.status === 'published' ? state.entries[slot] ?? null : null
}

/**
 * True when the server published a descriptor for this slot and it is NOT the one this build
 * derived — i.e. we are demonstrably on a different agenda.
 *
 * Only a *known* disagreement counts. Not-yet-loaded and fell-back both return false, because
 * "unverified" is not the same as "wrong", and treating them alike would block offline play for a
 * mismatch that probably is not happening.
 */
export function dailyAgendaConflict(
  slot: DailyAgendaSlot,
  local: { dayIndex: number; pool: string; league: string; mode: string },
): boolean {
  const entry = dailyAgendaEntry(slot)
  if (!entry) return false
  // Compare only when the published row describes the SAME day the player is on.
  //
  // The two slots do not share a day index: between 03:00 and 15:00 UTC the extra slot is still on
  // the previous day's duel while the main slot has rolled over. Matching on the calendar date
  // alone compared the live extra challenge against tomorrow's published extra row and reported a
  // conflict for twelve hours out of every day. The same mismatch appears for the main slot in a
  // session left open across 03:00, where the pinned boot row describes yesterday.
  //
  // A row for a different day is not evidence of disagreement — it is evidence we are looking at
  // the wrong row, so say nothing.
  if (entry.dayIndex !== local.dayIndex) return false
  return entry.pool !== local.pool || entry.league !== local.league || entry.mode !== local.mode
}

function entryFromRow(row: Record<string, unknown>): DailyAgendaEntry | null {
  const slot = row.slot === 'extra' ? 'extra' : row.slot === 'main' ? 'main' : null
  const etag = typeof row.etag === 'string' && /^[0-9a-f]{64}$/.test(row.etag) ? row.etag : null
  if (!slot || !etag) return null
  return {
    slot,
    challengeDate: String(row.challenge_date),
    dayIndex: Number(row.day_index),
    dailyNumber: Number(row.daily_number),
    pool: String(row.pool),
    league: String(row.league),
    mode: String(row.mode),
    formationId: String(row.formation_id),
    style: String(row.style),
    seed: Number(row.seed),
    stars: row.stars === true,
    encyclopedia: row.encyclopedia === null || row.encyclopedia === undefined ? null : row.encyclopedia === true,
    duel: row.duel ?? null,
    etag,
  }
}

// One bounded read of the published agenda of a date. Resolves to a terminal state and never rejects.
async function fetchDailyAgenda(challengeDate: string): Promise<DailyAgendaState> {
  const supabase = await getSupabase()
  if (!supabase) return { status: 'fallback', reason: 'unavailable' }

  // Raced rather than aborted: the point is a bounded wait before falling back, and an in-flight
  // request that lands later is harmless.
  const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), FETCH_TIMEOUT_MS))
  // Promise.resolve because the client returns a thenable, not a real Promise — it has no .catch.
  const query = Promise.resolve(supabase.rpc('daily_agenda_for', { p_challenge_date: challengeDate }))
    .then((result: { data: unknown; error: unknown }) => result)
    .catch(() => null)

  const result = await Promise.race([query, timeout])
  if (!result) return { status: 'fallback', reason: 'timeout' }
  if (result.error || !Array.isArray(result.data)) return { status: 'fallback', reason: 'unavailable' }

  const entries: Record<DailyAgendaSlot, DailyAgendaEntry | null> = { main: null, extra: null }
  for (const raw of result.data as Record<string, unknown>[]) {
    const entry = entryFromRow(raw)
    if (entry) entries[entry.slot] = entry
  }
  // Nothing published for that day — the publisher has not run far enough ahead. The Daily keeps
  // working from the built-in agenda every client already carries; only the confirmation is lost,
  // and the server treats an etag-less submission exactly as it did before any of this existed.
  if (!entries.main && !entries.extra) return { status: 'fallback', reason: 'empty' }
  return { status: 'published', entries }
}

/**
 * Fetch the published agenda for a date. Resolves to a terminal state and never rejects — a boot
 * path that can throw is a boot path that can white-screen.
 */
export async function loadDailyAgenda(challengeDate: string): Promise<DailyAgendaState> {
  if (loadedForDate === challengeDate && state.status !== 'idle') return state
  // The day asked for can change while a request runs: its own answer may be what corrected the clock.
  if (inFlight) return inFlightDate === challengeDate ? inFlight : inFlight.then(() => loadDailyAgenda(challengeDate))

  inFlightDate = challengeDate
  inFlight = fetchDailyAgenda(challengeDate).then((next) => {
    state = next
    loadedForDate = challengeDate
    inFlight = null
    return next
  })

  return inFlight
}

/**
 * What the server published for another day (the archive of past Dailies asks for the day it is
 * about to replay). It reads the same RPC with the same bounded wait and leaves the agenda of today
 * alone: `dailyAgendaState()` and the etag a submission carries never change here.
 */
export function fetchPublishedDailyAgenda(challengeDate: string): Promise<DailyAgendaState> {
  return fetchDailyAgenda(challengeDate).catch((): DailyAgendaState => ({ status: 'fallback', reason: 'unavailable' }))
}

/** Test seam. */
export function resetDailyAgendaForTests(): void {
  state = { status: 'idle' }
  inFlight = null
  inFlightDate = null
  loadedForDate = null
}
