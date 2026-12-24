// Patrono streak shield: one missed Daily Challenge a week does not break the Daily streak. It is
// spent automatically and the server applies it (daily_streak_shield_use, migration 0240): the
// server checks the tier, that the missed day is yesterday on its own clock and that the week of
// that day has no other shield. This module only asks for it when the local streak has the one-day
// gap, and on an "ok" covers that day in the saved streak (coveredStreak, also when the answer lands
// after today's Daily started without it) and syncs it like a play.
//
// The streak is not ranked anywhere: a shield changes no points, ranking or result.

import { useEffect, useState } from 'react'
import type { AuthValue } from './authContext'
import { trackEvent } from './analytics'
import { TROPHY_ROOM_SYNCED, trophyRoomSynced } from './cloud'
import { challengeDayFromNumber, challengeDayIndex, challengeNumber } from './engine/daily'
import { getSupabase, type RpcAnswer } from './lib/supabase'
import { advanceStreak, coverStreakDay, loadDailyStreak, normalizeStreakShields, writeDailyStreak, type DailyStreak } from './persistence'
import { RECORDS_CHANGED } from './records'
import { serverMoment } from './serverClock'

/**
 * The Monday-to-Sunday week (São Paulo) of a Daily day index (`challengeDayIndex`). Day index 0 is
 * Thursday 1970-01-01, so the week turns between a day with `(day + 3) % 7 === 6` (Sunday) and the
 * next one. The SQL of 0240 uses the same formula (`daily_streak_shield_week`).
 *
 * It lives here and not in src/engine/daily.ts: that file is part of the engine fingerprint, and a
 * change there would need a new engine bundle for a helper the engine never uses.
 */
export function dailyWeekIndex(dayIndex: number): number {
  return Math.floor((dayIndex + 3) / 7)
}

/**
 * The day a shield would cover today, or null. Only the gap of exactly one missed day ("last play
 * the day before yesterday, nothing yesterday") is covered, only on a running streak, and never in
 * a week that already has a covered day (the server would refuse it anyway).
 */
export function shieldableMissedDay(streak: DailyStreak, today: number): number | null {
  if (streak.current < 1 || streak.last < 0 || today - streak.last !== 2) return null
  const missedDay = today - 1
  const week = dailyWeekIndex(missedDay)
  if ((streak.shields ?? []).some((day) => dailyWeekIndex(day) === week)) return null
  return missedDay
}

export type StreakShieldAnswer =
  | { ok: true; missedDay: number; weekIndex: number; usedAt: string | null; repeated: boolean }
  | { ok: false; error: string }

function parseUseAnswer(data: unknown): StreakShieldAnswer {
  if (!data || typeof data !== 'object') return { ok: false, error: 'bad-answer' }
  const row = data as Record<string, unknown>
  if (row.ok !== true) return { ok: false, error: typeof row.error === 'string' ? row.error : 'bad-answer' }
  if (!Number.isInteger(row.missed_day) || !Number.isInteger(row.week_index)) return { ok: false, error: 'bad-answer' }
  return {
    ok: true,
    missedDay: row.missed_day as number,
    weekIndex: row.week_index as number,
    usedAt: typeof row.used_at === 'string' ? row.used_at : null,
    repeated: row.repeated === true,
  }
}

export type StreakShieldAccount = Pick<AuthValue, 'userId' | 'ready' | 'paidResolved' | 'patron'>
export type StreakShieldTrigger = 'app_open' | 'daily_start'
/** covered: the day is covered now; skipped: nothing to ask; refused: the server said no; failed: no answer. */
export type StreakShieldOutcome = 'covered' | 'skipped' | 'refused' | 'failed'

// One request per account and missed day at a time, and a refusal is not asked again in this page.
const inFlight = new Map<string, Promise<StreakShieldOutcome>>()
const refused = new Set<string>()

/** Test-only: forget the requests and refusals of this page. */
export function resetStreakShieldForTests(): void {
  inFlight.clear()
  refused.clear()
}

/**
 * The saved streak once a shield covered `missedDay`, from the save as it is now (`saved`) and as it
 * was when the request left (`before`, with the one-day gap). The answer can land after the start of
 * today's Daily stopped waiting for it (DAILY_START_SHIELD_TIMEOUT_MS): that play restarted the
 * streak at 1, so the run is rebuilt as if the answer had come in time, and the day the server spent
 * the shield on is always covered. Null when the save moved some other way (nothing to cover).
 */
export function coveredStreak(saved: DailyStreak, before: DailyStreak, missedDay: number): DailyStreak | null {
  if (saved.current >= 1 && saved.last === missedDay - 1) return coverStreakDay(saved, missedDay)
  const restarted = saved.last === missedDay + 1 && saved.current === 1
  if (!restarted || before.current < 1 || before.last !== missedDay - 1) return null
  const kept: DailyStreak = {
    current: before.current,
    best: Math.max(before.best, saved.best),
    last: before.last,
    shields: normalizeStreakShields(before.shields, saved.shields),
  }
  return advanceStreak(coverStreakDay(kept, missedDay), saved.last)
}

async function requestShield(userId: string, missedDay: number, before: DailyStreak, trigger: StreakShieldTrigger, key: string): Promise<StreakShieldOutcome> {
  let answer: StreakShieldAnswer
  try {
    const supabase = await getSupabase()
    if (!supabase) return 'skipped'
    // The RPC acts on whoever the client is signed in as: never spend another account's shield.
    const { data: auth } = await supabase.auth.getSession()
    if (auth.session?.user?.id !== userId) return 'skipped'
    const reply: RpcAnswer = await supabase.rpc('daily_streak_shield_use', { p_missed_day: missedDay })
    const { data, error } = reply
    if (error) {
      console.warn('[streak-shield] request failed:', error.code ?? error.message)
      return 'failed'
    }
    answer = parseUseAnswer(data)
  } catch (error) {
    console.warn('[streak-shield] request failed:', error instanceof Error ? error.message : error)
    return 'failed'
  }
  if (!answer.ok) {
    refused.add(key)
    console.warn('[streak-shield] refused:', answer.error)
    return 'refused'
  }
  // The server spent the shield on that day, so the day is covered even when the answer came after
  // the start of today's Daily (which then restarted the streak at 1): coveredStreak rebuilds it.
  const covered = coveredStreak(loadDailyStreak(userId), before, missedDay)
  if (!covered) return 'skipped'
  if (!writeDailyStreak(covered, userId)) return 'failed'
  // Same signal as a Daily play: the auth layer pushes the trophy room (streak included) up, and the
  // screens that show the streak read it again.
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(RECORDS_CHANGED))
  if (!answer.repeated) {
    trackEvent('daily_streak_shield_used', { daily_id: challengeNumber(missedDay), streak: before.current, trigger })
  }
  return 'covered'
}

/**
 * Spends the week's shield when the signed-in Patrono's streak has the one-day gap. Never asks for a
 * visitor, a non-Patrono, an account whose profile has not answered yet, or before the sign-in merge
 * of the trophy room (the local streak may then be behind a play made on another device). Never
 * throws; on any failure the streak stays as it was.
 */
export function applyStreakShield(
  account: StreakShieldAccount,
  trigger: StreakShieldTrigger,
  now = Date.now(),
): Promise<StreakShieldOutcome> {
  const userId = account.userId
  if (!userId || !account.ready || !account.paidResolved || !account.patron) return Promise.resolve('skipped')
  if (!trophyRoomSynced(userId)) return Promise.resolve('skipped')
  const before = loadDailyStreak(userId)
  const missedDay = shieldableMissedDay(before, challengeDayIndex(serverMoment(now)))
  if (missedDay === null) return Promise.resolve('skipped')
  const key = `${userId}:${missedDay}`
  if (refused.has(key)) return Promise.resolve('refused')
  const running = inFlight.get(key)
  if (running) return running
  const request = requestShield(userId, missedDay, before, trigger, key).finally(() => inFlight.delete(key))
  inFlight.set(key, request)
  return request
}

/** How long the start of a Daily waits for the shield before it goes on without it. */
export const DAILY_START_SHIELD_TIMEOUT_MS = 1500

/**
 * The shield right before today's Daily starts (and ticks the streak): a gap the app-open request
 * did not close yet is closed first, so the play continues the streak. A slow or failed request
 * never holds the Daily: after `timeoutMs` the Daily starts and restarts the streak at 1, and a
 * shield the server grants after that still covers the day (coveredStreak puts the run back). A
 * Daily of another day (a challenge link) is not today's play and asks for nothing.
 */
export async function applyStreakShieldBeforeDaily(
  account: StreakShieldAccount,
  dailyNumber: number,
  timeoutMs = DAILY_START_SHIELD_TIMEOUT_MS,
  now = Date.now(),
): Promise<StreakShieldOutcome | 'timeout'> {
  if (challengeDayFromNumber(dailyNumber) !== challengeDayIndex(serverMoment(now))) return 'skipped'
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<'timeout'>((resolve) => { timer = setTimeout(() => resolve('timeout'), timeoutMs) })
  try {
    return await Promise.race([applyStreakShield(account, 'daily_start', now), timeout])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

/**
 * Asks for the shield once the app knows the account is a Patrono, and again when the trophy room
 * merge lands (the request waits for it).
 */
export function useAutomaticStreakShield(account: StreakShieldAccount): void {
  const [synced, setSynced] = useState(0)
  useEffect(() => {
    const onSynced = () => setSynced((value) => value + 1)
    window.addEventListener(TROPHY_ROOM_SYNCED, onSynced)
    return () => window.removeEventListener(TROPHY_ROOM_SYNCED, onSynced)
  }, [])
  const { userId, ready, paidResolved, patron } = account
  useEffect(() => {
    if (!userId || !ready || !paidResolved || !patron) return
    void applyStreakShield({ userId, ready, paidResolved, patron }, 'app_open')
  }, [userId, ready, paidResolved, patron, synced])
}

export interface StreakShieldStatus {
  /** No shield was used in the current Monday-Sunday week. */
  weekFree: boolean
  /** The covered days, newest first (at most 8). */
  uses: { missedDay: number; usedAt: string | null }[]
}

/** The account's shields from the server (daily_streak_shields_mine), or null when it cannot answer. */
export async function fetchStreakShields(userId: string): Promise<StreakShieldStatus | null> {
  try {
    const supabase = await getSupabase()
    if (!supabase) return null
    const { data: auth } = await supabase.auth.getSession()
    if (auth.session?.user?.id !== userId) return null
    const reply: RpcAnswer = await supabase.rpc('daily_streak_shields_mine')
    const { data, error } = reply
    if (error || !data || typeof data !== 'object') return null
    const row = data as Record<string, unknown>
    if (row.ok !== true || typeof row.week_free !== 'boolean') return null
    const uses = Array.isArray(row.uses)
      ? row.uses.flatMap((use) => {
          const item = use as Record<string, unknown> | null
          return item && Number.isInteger(item.missed_day)
            ? [{ missedDay: item.missed_day as number, usedAt: typeof item.used_at === 'string' ? item.used_at : null }]
            : []
        })
      : []
    return { weekFree: row.week_free, uses: uses.sort((a, b) => b.missedDay - a.missedDay) }
  } catch {
    return null
  }
}

export interface StreakShieldView {
  /** The newest covered day (local save or server), or null when no shield was ever used. */
  lastCovered: number | null
  /** Neither the server nor the local save reports a shield spent in the week of today. */
  weekFree: boolean
}

/** What the streak card shows to a Patrono. */
export function streakShieldView(streak: DailyStreak, server: StreakShieldStatus | null, today: number): StreakShieldView {
  const localDays = streak.shields ?? []
  const days = [...localDays, ...(server?.uses ?? []).map((use) => use.missedDay)]
  const lastCovered = days.length ? Math.max(...days) : null
  const week = dailyWeekIndex(today)
  // A late grant can reach the save after the room read week_free, without changing streak.last.
  const weekFree = server?.weekFree !== false && !localDays.some((day) => dailyWeekIndex(day) === week)
  return { lastCovered, weekFree }
}
