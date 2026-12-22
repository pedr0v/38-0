import { invokeConfirmed, type Confirmation } from './confirmedRequest'
import { getSupabase, type InvokeAnswer, type RpcAnswer } from './lib/supabase'
import type {
  MembershipDowngradeResult,
  SubscriptionGift,
  SubscriptionPayment,
  SubscriptionRail,
  SubscriptionStatus,
  MembershipTierName,
} from './membershipTiers'

type Row = Record<string, unknown>

function isRecord(value: unknown): value is Row {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

function num(value: unknown): number {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : 0
}

const RAILS: readonly string[] = [
  'stripe-card', 'asaas-card', 'woovi-pix-recurring', 'pix-once', 'native', 'lifetime', 'none',
]

export function toSubscriptionStatus(value: unknown): SubscriptionStatus | null {
  const row = isRecord(value) ? (Array.isArray(value) ? null : value) : null
  if (!row) return null
  const rail = text(row.rail)
  const tier = text(row.tier)
  const change = isRecord(row.pendingChange) ? row.pendingChange : null
  const kind = change && (change.kind === 'downgrade-member' || change.kind === 'upgrade-patron')
    ? change.kind
    : null
  return {
    tier: (tier === 'patron' || tier === 'member' ? tier : 'free') as MembershipTierName,
    rail: (rail && RAILS.includes(rail) ? rail : 'none') as SubscriptionRail,
    lifetimeMember: row.lifetimeMember === true,
    lifetimePatron: row.lifetimePatron === true,
    renewsAt: text(row.renewsAt),
    paidUntil: text(row.paidUntil),
    patronUntil: text(row.patronUntil),
    memberSince: text(row.memberSince),
    subscriptionActive: row.subscriptionActive === true,
    subscriptionCanceled: row.subscriptionCanceled === true,
    currentPlanKey: text(row.currentPlanKey),
    savedMemberDays: num(row.savedMemberDays),
    pendingChange: kind ? { kind, effectiveAt: change ? text(change.effectiveAt) : null } : null,
    payments: (Array.isArray(row.payments) ? row.payments : []).flatMap((entry): SubscriptionPayment[] => {
      if (!isRecord(entry)) return []
      const plan = text(entry.plan)
      if (!plan) return []
      return [{
        plan,
        amountBrl: num(entry.amount ?? entry.amountBrl),
        status: text(entry.status) ?? 'unknown',
        createdAt: text(entry.createdAt),
      }]
    }),
    gifts: (Array.isArray(row.gifts) ? row.gifts : []).flatMap((entry): SubscriptionGift[] => {
      if (!isRecord(entry)) return []
      const id = text(entry.id)
      if (!id) return []
      return [{
        id,
        payerName: text(entry.payerName) ?? 'alguém',
        tier: entry.tier === 'patron' ? 'patron' : 'member',
        days: num(entry.days),
        message: text(entry.message),
        createdAt: text(entry.createdAt),
        seenAt: text(entry.seenAt),
      }]
    }),
  }
}

/** Everything the manage page shows, in one read. The RPC never returns an account id. */
export async function fetchSubscriptionStatus(): Promise<SubscriptionStatus | null> {
  const supabase = await getSupabase()
  if (!supabase) return null
  const reply: RpcAnswer = await supabase.rpc('membership_subscription_status')
  const { data, error } = reply
  if (error) return null
  return toSubscriptionStatus(data)
}

async function manage(body: Row, origin?: Confirmation): Promise<MembershipDowngradeResult> {
  const supabase = await getSupabase()
  if (!supabase) return { ok: false, error: 'cloud-disabled' }
  const reply: InvokeAnswer = origin
    ? await invokeConfirmed(supabase, 'membership-manage', body, origin)
    : await supabase.functions.invoke('membership-manage', { body })
  const { data, error } = reply
  if (error) {
    const detail = await (error as { context?: { json?: () => Promise<unknown> } }).context?.json?.()
      .catch(() => null)
    const code = isRecord(detail) ? text(detail.error) : null
    return { ok: false, error: code ?? 'membership-manage-failed' }
  }
  const result = isRecord(data) ? data : {}
  const action = text(result.action)
  return {
    ok: true,
    action: action === 'authorize-mandate' || action === 'store-managed' ? action : 'scheduled',
    effectiveAt: text(result.effectiveAt),
    brCode: text(result.brCode) ?? undefined,
    qrCodeImage: text(result.qrCodeImage) ?? undefined,
    attemptId: text(result.attemptId) ?? undefined,
    status: toSubscriptionStatus(result.status),
  }
}

/**
 * Schedule the move back to Membro at the end of the paid cycle. A PIX mandate rail returns a QR
 * code: the player must authorize the replacement R$10 mandate for the change to take effect.
 */
export function scheduleDowngrade(input: {
  attemptId?: string
  customer?: unknown
} = {}, origin?: Confirmation): Promise<MembershipDowngradeResult> {
  return manage({ action: 'schedule_downgrade', ...input }, origin)
}

export function cancelDowngrade(origin?: Confirmation): Promise<MembershipDowngradeResult> {
  return manage({ action: 'cancel_downgrade' }, origin)
}
