// Scheduled PostHog events that have no webhook behind them:
// - division_changed: a player moved up or down a série in the season draw
//   (multiplayer_series_assignments, written by roll_multiplayer_season_series at :07 and :37).
// - membership_ended with reason=expired: a paid period ran out without a renewal.
//
// The hourly job looks back a few hours, so one failed run loses nothing. Every event has a
// deterministic uuid and a fixed timestamp (the draw time, the end of the paid period), so the
// overlapping runs resend identical events and PostHog keeps one.
// Pure builders live here; supabase/functions/posthog-sync/index.ts does the reads and the sends.

import { membershipOf } from './membership.ts'

export const POSTHOG_SYNC_LOOKBACK_MS = 3 * 3600_000
/** A renewal that lands within this grace (late PIX, webhook delay) is not counted as an end. */
export const MEMBERSHIP_EXPIRY_GRACE_MS = 3600_000
/**
 * Budget of the opt-out read of one run (all accounts, 100 per query). A cron can wait longer than
 * a webhook's background task; accounts past it are skipped and retried by the next run.
 */
export const POSTHOG_SYNC_CONSENT_TIMEOUT_MS = 10_000

export interface ScheduledPosthogEvent {
  event: 'division_changed' | 'membership_ended'
  userId: string
  uuidSeed: string
  timestamp: string
  properties: Record<string, string | number | boolean | null>
}

type Row = Record<string, unknown>

const SERIES = new Set(['A', 'B', 'C', 'D'])
const NATIVE_EXPIRED = new Set(['expired', 'subscription_state_expired'])

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function iso(value: unknown): string | undefined {
  const raw = text(value)
  const ms = raw ? Date.parse(raw) : NaN
  return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined
}

/** One division_changed per promoted or relegated player of the draw. */
export function divisionChangeEvents(rows: readonly Row[]): ScheduledPosthogEvent[] {
  const events: ScheduledPosthogEvent[] = []
  for (const row of rows) {
    const userId = text(row.user_id)
    const season = text(row.season_key)
    const to = text(row.series)
    const from = text(row.previous_series)
    const movement = text(row.movement)
    const timestamp = iso(row.assigned_at)
    if (!userId || !season || !timestamp || !to || !from || !SERIES.has(to) || !SERIES.has(from)) continue
    if (movement !== 'promoted' && movement !== 'relegated') continue
    events.push({
      event: 'division_changed',
      userId,
      uuidSeed: `division_changed:${season}:${userId}`,
      timestamp,
      properties: {
        season,
        from_division: from,
        to_division: to,
        direction: movement,
      },
    })
  }
  return events
}

/**
 * membership_ended(reason=expired) for each paid period that ended inside [from, to).
 * A profile that renewed has a later paid_until and drops out of the window by itself.
 * A refund or revocation turned `paid` off earlier and already sent its own end event; only
 * a store row the store itself marked expired is still counted with paid=false.
 */
export function expiredMembershipEvents(rows: readonly Row[], fromMs: number, toMs: number): ScheduledPosthogEvent[] {
  const events: ScheduledPosthogEvent[] = []
  for (const row of rows) {
    const userId = text(row.id)
    const paidUntil = iso(row.paid_until)
    if (!userId || !paidUntil) continue
    const endMs = Date.parse(paidUntil)
    if (endMs < fromMs || endMs >= toMs) continue
    const nativeExpired = NATIVE_EXPIRED.has((text(row.native_subscription_status) ?? '').toLowerCase())
    if (row.paid !== true && !nativeExpired) continue
    // State one millisecond before the end: provider and tier of the period that ran out.
    const lastMoment = membershipOf({ ...row, paid: true }, endMs - 1)
    events.push({
      event: 'membership_ended',
      userId,
      uuidSeed: `membership_ended:expired:${userId}:${endMs}`,
      timestamp: paidUntil,
      properties: {
        provider: lastMoment.provider,
        reason: 'expired',
        tier: lastMoment.tier === 'free' ? 'member' : lastMoment.tier,
      },
    })
  }
  return events
}

export const POSTHOG_SYNC_PAGE = 1000
/** 20k rows per window is far above any real draw or expiry hour; past it the run says so. */
export const POSTHOG_SYNC_MAX_PAGES = 20

export interface PagedRows<T> {
  rows: T[]
  /** True when the page cap stopped the read with more rows left. Logged and reported. */
  truncated: boolean
}

type PageResult<T> = { data: T[] | null; error: { code?: string; message?: string } | null }

/**
 * Reads a window page by page (the caller orders by a unique key and applies `.range(from, to)`).
 * Stops at a short page, or at the page cap, which it reports instead of dropping rows in silence.
 * A failed page throws: the caller logs it and the next run reads the same window again.
 */
export async function readAllPages<T>(
  fetchPage: (from: number, to: number) => PromiseLike<PageResult<T>>,
  pageSize = POSTHOG_SYNC_PAGE,
  maxPages = POSTHOG_SYNC_MAX_PAGES,
): Promise<PagedRows<T>> {
  const rows: T[] = []
  for (let page = 0; page < maxPages; page++) {
    const from = page * pageSize
    const { data, error } = await fetchPage(from, from + pageSize - 1)
    if (error) throw new Error(error.code ?? error.message ?? 'read-failed')
    const batch = data ?? []
    rows.push(...batch)
    if (batch.length < pageSize) return { rows, truncated: false }
  }
  return { rows, truncated: true }
}

/** Columns membershipOf needs to name the provider and the tier. Never sent to PostHog. */
export const EXPIRY_PROFILE_COLUMNS = [
  'id', 'paid', 'paid_until', 'patron_until', 'native_subscription_status',
  'native_store_platform', 'apple_original_transaction_id', 'apple_transaction_id',
  'google_purchase_token', 'google_order_id', 'woovi_customer_id', 'woovi_subscription_id',
  'woovi_charge_id', 'abacatepay_customer_id', 'abacatepay_subscription_id', 'abacatepay_checkout_id',
  'asaas_customer_id', 'asaas_subscription_id', 'asaas_checkout_id', 'stripe_customer_id',
].join(',')
