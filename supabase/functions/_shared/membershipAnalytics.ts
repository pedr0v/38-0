// PostHog lifecycle events for memberships: membership_activated, membership_renewed and
// membership_ended. Pure classification lives here so tests can pin it without a database.
//
// Definitions (they mirror the SQL truth, not the client):
// - membership_activated: a paid grant landed on an account whose `member_since` was still null.
//   The 0087 trigger sets member_since once, at the first paid transition, so this matches
//   `new_members` in growth_weekly_report. The uuid is keyed by the account alone (never by the
//   payment, provider or time), so every sender of a person's activation sends the same uuid.
//   The timestamp is member_since read after the grant, falling back to the payment time when
//   that read fails or times out. PostHog dedupes on uuid + event + distinct_id + the DAY of the
//   timestamp (toDate), so two racing first payments collapse into one event even when one of
//   them fell back to its own payment time, as long as both land on the same UTC day.
//   The first payment of a subscription that began with a free trial is an activation too (the
//   trial set member_since, `trialConversion`), stamped with the payment's time.
// - membership_renewed: a paid grant for a new approved payment (recurring renewal or a repeat
//   purchase) on an account that already had member_since. Keyed by the payment and stamped with
//   the payment's own time.
// - membership_ended: access actually stopped (active before the event, inactive after it).
//   A cancellation that keeps access until the paid period ends is not an end; the hourly
//   posthog-sync job emits reason=expired when that period runs out.
//
// Everything here is fail-open for the grant: a missing snapshot only skips the event. It never
// throws. The player's opt-out is fail-closed: captureForUser sends nothing for an account whose
// profiles.analytics_opt_out is true or could not be read.

import { type AnalyticsConsentDb, captureForUser, factTimestamp } from './posthog.ts'
import { errorName } from './errorLabel.ts'

export type MembershipLifecycleEventName = 'membership_activated' | 'membership_renewed' | 'membership_ended'

export interface MembershipSnapshot {
  memberSince: string | null
  active: boolean
  tier: string
  /** Last store transaction (Apple transaction id / Google order id). Only compared, never sent. */
  nativeTransactionId: string | null
}

export interface MembershipPurchaseDetails {
  product?: string
  tier?: string
  cycle?: string
  method?: string
  amount?: number
  currency?: string
  gift?: boolean
  lifetime?: boolean
}

export interface MembershipChangeInput {
  provider: string
  userId: string
  eventType: string
  /** The event grants access (true) or removes it (false). */
  paid: boolean
  /** The grant or state change landed. False for a duplicate the database ignored. */
  applied: boolean
  /** Profile state read just before the grant. Null when the read failed or was skipped. */
  before: MembershipSnapshot | null
  /** Profile state read after a removal. Only used for membership_ended. */
  after?: MembershipSnapshot | null
  /** The paid event is a new approved payment (not a status refresh of an old one). */
  renewal: boolean
  /**
   * The payment is the first one of a subscription that began with a free trial. The trial set
   * `paid`, so member_since is already there, yet this payment is the account's activation: it
   * reports membership_activated, stamped with the payment's own time.
   */
  trialConversion?: boolean
  /** Stable payment or provider event id. Only its hash reaches PostHog, inside the uuid. */
  paymentKey: string
  /** Provider status for the end reason (Stripe subscription status, store state). */
  providerStatus?: string
  details?: MembershipPurchaseDetails
}

export interface MembershipAnalyticsEvent {
  event: MembershipLifecycleEventName
  uuidSeed: string
  properties: Record<string, string | number | boolean | null>
}

const PAYMENT_FAILED = new Set(['unpaid', 'past_due', 'incomplete_expired', 'on_hold', 'overdue'])

/** A short, fixed vocabulary for membership_ended.reason. */
export function membershipEndReason(eventType: string, providerStatus?: string): string {
  const status = (providerStatus ?? '').toLowerCase()
  const type = eventType.toLowerCase()
  if (/refund|chargeback|dispute|voided/.test(type) || status === 'refunded') return 'refunded'
  if (/revoke/.test(type) || status === 'revoked') return 'revoked'
  if (PAYMENT_FAILED.has(status) || /on_hold|overdue|payment_failed|fail_to_renew/.test(type)) return 'payment_failed'
  if (/expire/.test(type) || status === 'expired') return 'expired'
  if (/cancel|deleted|inactivated/.test(type) || status === 'canceled' || status === 'cancelled') return 'canceled'
  if (/pause/.test(type) || status === 'paused') return 'paused'
  return 'other'
}

/** Monthly / annual / lifetime from a plan key or a store product id. */
export function membershipCycleOf(product: string | undefined, lifetime?: boolean): string | undefined {
  if (lifetime) return 'lifetime'
  if (!product) return undefined
  if (/lifetime|vitalic/i.test(product)) return 'lifetime'
  if (/annual|yearly|anual/i.test(product)) return 'annual'
  if (/month|mensal/i.test(product)) return 'monthly'
  return undefined
}

function purchaseProperties(input: MembershipChangeInput): Record<string, string | number | boolean | null> {
  const d = input.details ?? {}
  const currency = d.currency?.toUpperCase()
  const amount = typeof d.amount === 'number' && Number.isFinite(d.amount) && d.amount >= 0 ? d.amount : undefined
  const props: Record<string, string | number | boolean | null> = {
    provider: input.provider,
    product: d.product ?? null,
    tier: d.tier ?? 'member',
    cycle: d.cycle ?? membershipCycleOf(d.product, d.lifetime) ?? null,
    method: d.method ?? null,
    amount_brl: currency === 'BRL' && amount !== undefined ? amount : null,
    currency: currency ?? null,
    gift: d.gift === true,
    lifetime: d.lifetime === true,
  }
  // Non-BRL amounts (Stripe USD) keep their own column so revenue sums never mix currencies.
  if (currency && currency !== 'BRL' && amount !== undefined) props.amount = amount
  return props
}

/** Which lifecycle event (if any) a billing change produces. Pure. */
export function membershipLifecycleEvent(input: MembershipChangeInput): MembershipAnalyticsEvent | null {
  if (!input.userId || !input.applied) return null
  if (input.paid) {
    if (!input.before) return null
    if (!input.before.memberSince || input.trialConversion === true) {
      return {
        event: 'membership_activated',
        uuidSeed: `membership_activated:${input.userId}`,
        properties: purchaseProperties(input),
      }
    }
    if (!input.renewal || !input.paymentKey) return null
    return {
      event: 'membership_renewed',
      uuidSeed: `membership_renewed:${input.provider}:${input.paymentKey}`,
      properties: { ...purchaseProperties(input), lapsed: !input.before.active },
    }
  }
  if (!input.before?.active || !input.after || input.after.active || !input.paymentKey) return null
  return {
    event: 'membership_ended',
    uuidSeed: `membership_ended:${input.provider}:${input.paymentKey}`,
    properties: {
      provider: input.provider,
      reason: membershipEndReason(input.eventType, input.providerStatus),
      tier: input.before.tier,
    },
  }
}

export interface MembershipReportOptions {
  /** Time of the fact (payment confirmed, provider event created). See `factTimestamp`. */
  timestamp?: string
  /**
   * Reads the profile after the grant. Only called for membership_activated: its timestamp is the
   * account's member_since, which the 0087 trigger writes once. Two first payments racing (two
   * providers, two tabs) then send the same uuid AND the same timestamp, and PostHog keeps one.
   */
  readAfterGrant?: () => Promise<MembershipSnapshot | null>
}

/**
 * Timestamp of a lifecycle event. Activation prefers member_since (same value for every sender);
 * the rest use the fact time. Undefined only when the provider gave no time at all: the send then
 * uses "now", and a resend of that one event would not be deduplicated by PostHog (the database
 * still drops the duplicate grant itself, so a plain webhook retry never reaches this point).
 */
export function membershipEventTimestamp(
  event: MembershipLifecycleEventName,
  factTime: string | undefined,
  after: MembershipSnapshot | null | undefined,
): string | undefined {
  if (event === 'membership_activated') return factTimestamp(after?.memberSince, factTime)
  return factTimestamp(factTime)
}

/**
 * Classifies and sends. Never throws and never needs to be awaited. `db` is read only for the
 * player's opt-out (see captureForUsers in posthog.ts).
 */
export async function reportMembershipChange(
  db: AnalyticsConsentDb,
  input: MembershipChangeInput,
  options: MembershipReportOptions = {},
): Promise<void> {
  try {
    const event = membershipLifecycleEvent(input)
    if (!event) return
    // A trial's activation keeps the payment's time: member_since is the day the trial began.
    const after = event.event === 'membership_activated' && input.trialConversion !== true && options.readAfterGrant
      ? await options.readAfterGrant().catch(() => null)
      : null
    const timestamp = membershipEventTimestamp(event.event, options.timestamp, after)
    await captureForUser(db, event.event, input.userId, event.properties, { uuidSeed: event.uuidSeed, timestamp })
  } catch (e) {
    console.warn('[posthog] membership event skipped', errorName(e))
  }
}
