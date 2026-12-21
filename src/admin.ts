import { getSupabase, type InvokeAnswer } from './lib/supabase'
import { hasJsonBody } from './rpcAnswer'
import { L } from './i18n'
import { isDeletedAccountError } from './deletedAccountError'

export { isDeletedAccountError }

export const ADMIN_PATH = '/admin/members'

export function isAdminPath(pathname: string | undefined): boolean {
  return (pathname ?? '').replace(/\/+$/, '') === ADMIN_PATH
}

export interface AdminMember {
  id: string
  email: string | null
  createdAt: string | null
  lastSignInAt: string | null
  memberStatus: 'active' | 'expired' | 'unpaid'
  paid: boolean
  billingPaid?: boolean
  provider: BillingProvider | null
  renewsAt: string | null
  paidUntil: string | null
  patronUntil?: string | null
  tier?: 'free' | 'member' | 'patron'
  lifetimeMember?: boolean
  lifetimePatron?: boolean
  asaasCanceled: boolean
  wooviCanceled?: boolean
  stripeCustomerId: string | null
  asaasCustomerId: string | null
  asaasSubscriptionId: string | null
  asaasCheckoutId: string | null
  wooviCustomerId?: string | null
  wooviSubscriptionId?: string | null
  wooviChargeId?: string | null
  nativeStorePlatform: string | null
  nativeProductId: string | null
  appleOriginalTransactionId: string | null
  googleOrderId: string | null
  attempts: number
  approvedPayments: number
  pendingAttempts: number
  failedAttempts: number
  latestAttemptAt: string | null
  latestAttemptStatus: string | null
  paymentHistory?: AdminPayment[]
}

export type AdminPaymentMethod = 'card' | 'pix' | 'store' | 'unknown'

export function adminProviderPaymentMethod(provider: string | null): AdminPaymentMethod {
  if (provider === 'stripe') return 'card'
  if (provider === 'abacatepay' || provider === 'woovi') return 'pix'
  if (provider === 'apple' || provider === 'google') return 'store'
  return 'unknown'
}

export interface AdminPayment {
  provider: string | null
  attemptKey: string | null
  paymentId?: string | null
  userId: string
  status: 'approved'
  amount?: number | null
  currency?: string | null
  plan: string | null
  paymentAt: string
  paymentDateSource?: 'grant' | 'recorded' | 'updated'
  paymentSequence: number
  method: AdminPaymentMethod
}

export type MemberTableSortKey = 'method' | 'paymentSequence' | 'paymentAt' | 'paidUntil' | 'amount'
export type MemberTableSortDirection = 'asc' | 'desc'
export type MemberTableRow = { member: AdminMember; payment: AdminPayment | null }

const adminPaymentMethodLabels: Record<AdminPaymentMethod, string> = {
  card: 'Cartão',
  pix: 'PIX',
  store: 'Loja',
  unknown: 'Não identificado',
}

function compareNullable<T>(
  a: T | null | undefined,
  b: T | null | undefined,
  direction: MemberTableSortDirection,
  compare: (left: T, right: T) => number,
): number {
  if (a == null && b == null) return 0
  if (a == null) return 1
  if (b == null) return -1
  return compare(a, b) * (direction === 'asc' ? 1 : -1)
}

export function compareMemberTableRows(
  a: MemberTableRow,
  b: MemberTableRow,
  key: MemberTableSortKey,
  direction: MemberTableSortDirection,
): number {
  let primary: number
  if (key === 'method') {
    primary = compareNullable(
      adminPaymentMethodLabels[a.payment?.method ?? adminProviderPaymentMethod(a.member.provider)],
      adminPaymentMethodLabels[b.payment?.method ?? adminProviderPaymentMethod(b.member.provider)],
      direction,
      (left, right) => left.localeCompare(right, 'pt-BR'),
    )
  } else if (key === 'paymentSequence') {
    primary = compareNullable(a.payment?.paymentSequence, b.payment?.paymentSequence, direction, (left, right) => left - right)
  } else if (key === 'paymentAt') {
    primary = compareNullable(a.payment?.paymentAt, b.payment?.paymentAt, direction, (left, right) => new Date(left).getTime() - new Date(right).getTime())
  } else if (key === 'paidUntil') {
    primary = compareNullable(a.member.paidUntil, b.member.paidUntil, direction, (left, right) => new Date(left).getTime() - new Date(right).getTime())
  } else {
    primary = compareNullable(a.payment?.amount, b.payment?.amount, direction, (left, right) => left - right)
  }
  if (primary) return primary
  const leftEmail = a.member.email ?? '\uffff'
  const rightEmail = b.member.email ?? '\uffff'
  return leftEmail.localeCompare(rightEmail, 'pt-BR', { sensitivity: 'base' })
}

export interface AdminAttempt {
  provider: string
  attemptKey: string
  userId: string | null
  email: string | null
  checkoutId: string | null
  paymentId: string | null
  customerId: string | null
  subscriptionId: string | null
  plan: string | null
  status: string
  providerStatus: string | null
  eventId: string | null
  eventType: string | null
  amount: number | null
  currency: string | null
  error: string | null
  createdAt: string | null
  updatedAt: string | null
  method?: AdminPaymentMethod
  paymentSequence?: number | null
  paymentAt?: string | null
}

export interface AdminDailyEntry {
  date: string
  entries: number
}

export interface AdminDailyPayment {
  date: string
  payments: number
  newMembers: number
  repeatPayments: number
  deletedAccounts: number
  revenueBrl: number
}

export interface AdminRenewalProjectionMethod {
  count: number
  estimatedBrl: number
}

export interface AdminRenewalProjectionDay {
  date: string
  totalCount: number
  totalEstimatedBrl: number
  byMethod: Record<AdminPaymentMethod, AdminRenewalProjectionMethod>
}

export interface AdminMembersAnalytics {
  version: 1 | 2
  timeZone: 'America/Sao_Paulo'
  successStatuses: string[]
  filters: {
    filterBy: 'payment' | 'paid_until'
    dateFrom: string
    dateTo: string
  }
  headline: {
    activeMembers: number
    newThisWeek: number
    expiringIn7Days: number
    activeByMethod: Record<AdminPaymentMethod, number>
  }
  entriesPerDay: AdminDailyEntry[]
  paymentsPerDay?: AdminDailyPayment[]
  checkoutHealth?: Record<AdminPaymentMethod, { opened: number; completed: number; alert: boolean }>
  renewalProjection: AdminRenewalProjectionDay[]
  filteredMembers: AdminMember[]
}

export interface AdminRatingSuggestion {
  id: string
  user_id: string
  pool: string
  team: string
  player: string
  suggested_overall: number
  reason: string
  status: string
  created_at: string | null
}

export interface AdminDashboardData {
  responseVersion?: 2
  generatedAt: string
  warnings?: string[]
  summary: {
    users: number // exact total signups (cheap profiles head-count; profiles are 1:1 with auth.users)
    profiles: number // billing-relevant profiles loaded by the scan, not all signups
    activeMembers: number
    expiredMembers: number
    attemptedNotPaid: number
    newMembersPerDay: number
    currentRevenueBrl: number
    projectedRevenueBrl: number
    newMembersWindowDays: number
    approvedPayments: number
    rejectedPayments: number
    pendingAttempts: number
  }
  activeMembers: AdminMember[]
  // Members plus anyone who attempted a payment; free signups without a billing trail are not listed.
  members: AdminMember[]
  attemptedNotPaid: AdminMember[]
  attempts: AdminAttempt[]
  ratingSuggestions: AdminRatingSuggestion[]
  webhookEvents: {
    provider: string | null
    grantKey: string | null
    eventId: string | null
    eventType: string | null
    userId: string | null
    createdAt: string | null
  }[]
  analytics?: AdminMembersAnalytics
}

export interface AdminChatContextMessage {
  display_name: string
  body: string
  created_at: string | null
  /** Moderation log only: the message comes from the ban target. */
  is_target?: boolean
}

export interface AdminChatReport {
  id: string
  created_at: string
  reporter_auth_user_id: string
  reporter_name: string | null
  room_id: string
  room_code: string | null
  message_id: string
  author_auth_user_id: string | null
  author_player_id: string | null
  author_name: string
  author_display_name: string | null
  /** The author's account was deleted: its name cannot be reset any more. */
  author_account_deleted?: boolean
  membership_tier: 'free' | 'member' | 'patron'
  author_banned_until?: string | null
  body: string
  message_created_at: string | null
  context: AdminChatContextMessage[] | null
  status: 'open' | 'resolved'
  resolved_at: string | null
}

export interface AdminChatReportsPage {
  reports: AdminChatReport[]
  total: number
  limit: number
  offset: number
}

type AdminResult<T> = { ok: true; data: T } | { ok: false; error: string }
async function detailOf(error: NonNullable<InvokeAnswer['error']>): Promise<string> {
  const { context } = error
  if (typeof context === 'object' && context !== null && 'status' in context && context.status === 403) return 'forbidden'
  try {
    const body = hasJsonBody(context) ? await context.json() : undefined
    if (typeof body === 'object' && body !== null && 'error' in body && typeof body.error === 'string' && body.error) return body.error
  } catch { /* keep generic message */ }
  return error.message
}

async function invokeAdminMembers<T>(body: Record<string, unknown>): Promise<AdminResult<T>> {
  const supabase = await getSupabase()
  if (!supabase) return { ok: false, error: 'cloud-disabled' }
  const { data: { session } } = await supabase.auth.getSession()
  if (!session) return { ok: false, error: 'not-signed-in' }
  const reply: InvokeAnswer = await supabase.functions.invoke('admin-members', { body })
  const { data, error } = reply
  if (error) return { ok: false, error: await detailOf(error) }
  return { ok: true, data: data as T }
}

export function fetchAdminDashboard(filters?: {
  filterBy: 'payment' | 'paid_until'
  dateFrom: string
  dateTo: string
}): Promise<AdminResult<AdminDashboardData>> {
  return invokeAdminMembers<AdminDashboardData>(filters ? {
    filter_by: filters.filterBy,
    date_from: filters.dateFrom,
    date_to: filters.dateTo,
  } : {})
}

export function listChatReports(
  status: 'open' | undefined,
  limit = 50,
  offset = 0,
): Promise<AdminResult<AdminChatReportsPage>> {
  return invokeAdminMembers<AdminChatReportsPage>({
    action: 'list_chat_reports',
    ...(status ? { status } : {}),
    limit,
    offset,
  })
}

/** One ban or unban by a chat moderator (migration 0161). */
export interface AdminChatModerationLogEntry {
  id: string
  created_at: string
  actor_auth_user_id: string
  actor_email: string | null
  actor_name: string | null
  action: 'ban' | 'unban'
  target_auth_user_id: string
  target_player_id: string | null
  target_name: string | null
  room_id: string | null
  room_code: string | null
  banned_until: string | null
  ban_permanent: boolean
  reason: string | null
  previous_ban: {
    banned_until: string | null
    reason: string | null
    created_at: string | null
    created_by: string | null
  } | null
  context: AdminChatContextMessage[] | null
}

export function listChatModerationLog(): Promise<AdminResult<{ entries: AdminChatModerationLogEntry[] }>> {
  return invokeAdminMembers({ action: 'list_chat_moderation_log' })
}

export interface AdminChatReportResolution {
  resolved_report_count: number
  resolved_report_ids: string[]
  resolved_at: string | null
}

export function resolveChatReport(reportId: string): Promise<AdminResult<AdminChatReportResolution>> {
  return invokeAdminMembers({ action: 'resolve_chat_report', report_id: reportId })
}

export function resetAdminDisplayName(authUserId: string): Promise<AdminResult<{
  auth_user_id: string
  display_name: string
}>> {
  return invokeAdminMembers({ action: 'reset_display_name', auth_user_id: authUserId })
}

export function deletedAccountText(): string {
  return L('A conta foi excluída', 'The account was deleted', 'La cuenta fue eliminada')
}

/** The text of a failed name reset: the deleted account in words, any other error as it came. */
export function nameResetErrorText(error: string): string {
  return isDeletedAccountError(error) ? deletedAccountText() : error
}

export interface AdminNameResetUser {
  auth_user_id: string
  display_name: string | null
  club_name: string
  initials: string
  stadium: string
  slug: string | null
}

/** Accounts by id, e-mail, or a part of the name, the club name or the profile slug (up to 20). */
export function findNameResetUsers(query: string): Promise<AdminResult<{ users: AdminNameResetUser[] }>> {
  return invokeAdminMembers({ action: 'find_name_reset_users', query })
}

/** Empties the club name, the initials and the stadium name of the account. */
export function resetAdminClubName(authUserId: string): Promise<AdminResult<{
  auth_user_id: string
  changed: boolean
}>> {
  return invokeAdminMembers({ action: 'reset_club_name', auth_user_id: authUserId })
}

/** One name or club name reset by the admin or a chat moderator (migration 0234). */
export interface AdminNameResetLogEntry {
  id: string
  created_at: string | null
  actor_auth_user_id: string | null
  actor_role: 'admin' | 'moderator' | null
  actor_email: string | null
  /** The name the actor has now. */
  actor_name: string | null
  target_auth_user_id: string | null
  /** The name the target has now. */
  target_name: string | null
  kind: 'display_name' | 'club_name' | null
  /** `{ display_name }` for a name reset, `{ clubName, initials, stadium }` for a club reset. */
  previous: Record<string, string>
  /** The new name; '' for a club reset. */
  replacement: string | null
  room_code: string | null
}

/** The latest 100 name resets, newest first. */
export function listNameResets(): Promise<AdminResult<{ entries: AdminNameResetLogEntry[] }>> {
  return invokeAdminMembers({ action: 'list_name_resets' })
}

export interface AdminMembershipPromo {
  key: string
  tier: 'member' | 'patron'
  amount_brl: number
  remaining: number
  starts_at: string | null
  ends_at: string | null
  active: boolean
}

export function fetchMembershipPromos(): Promise<AdminResult<{ promos: AdminMembershipPromo[] }>> {
  return invokeAdminMembers({ action: 'list_membership_promos' })
}

/** Open a promo with a window, or close it by sending null on both ends. */
export function setMembershipPromo(
  key: string,
  window: { startsAt: string | null; endsAt: string | null },
): Promise<AdminResult<{ promos: AdminMembershipPromo[] }>> {
  return invokeAdminMembers({
    action: 'set_membership_promo',
    key,
    starts_at: window.startsAt,
    ends_at: window.endsAt,
  })
}

export interface AdminReferralCode {
  id: string
  code: string
  influencer_name: string
  influencer_email: string | null
  active: boolean
  commission_bps: 2000
  created_at: string
}
export interface AdminReferralAttribution {
  user_id: string
  code_id: string
  source: 'link' | 'manual'
  attributed_at: string
}
export interface AdminReferralPurchase {
  user_id: string
  code_id: string | null
  provider: string
  payment_key: string
  amount: number | null
  currency: string | null
  commission: number
  refunded_amount: number
  purchased_at: string
  reversed_at: string | null
  reversal_reason: string | null
}
export interface AdminReferralPayout {
  id: string
  code_id: string
  currency: string
  amount: number
  external_reference: string
  note: string | null
  paid_at: string
  recorded_by: string
}
export interface AdminReferrals {
  codes: AdminReferralCode[]
  attributions: AdminReferralAttribution[]
  purchases: AdminReferralPurchase[]
  payouts: AdminReferralPayout[]
}

export function fetchAdminReferrals(): Promise<AdminResult<AdminReferrals>> {
  return invokeAdminMembers({ action: 'list_referrals' })
}
export function createAdminReferralCode(name: string, email: string, code: string): Promise<AdminResult<{ code: AdminReferralCode }>> {
  return invokeAdminMembers({ action: 'create_referral_code', influencer_name: name, influencer_email: email, code })
}
export function setAdminReferralCodeActive(codeId: string, active: boolean): Promise<AdminResult<{ code: AdminReferralCode }>> {
  return invokeAdminMembers({ action: 'set_referral_code_active', code_id: codeId, active })
}
export function recordAdminReferralPayout(input: { codeId: string; currency: string; amount: number; reference: string; note?: string; paidAt: string }): Promise<AdminResult<{ payout_id: string }>> {
  return invokeAdminMembers({ action: 'record_referral_payout', code_id: input.codeId, currency: input.currency, amount: input.amount,
    external_reference: input.reference, note: input.note, paid_at: input.paidAt })
}

export function chatBanUser(
  authUserId: string,
  change: { banHours?: number; banPermanent?: boolean; unban?: boolean; reason?: string },
): Promise<AdminResult<{ banned_until?: string | null }>> {
  return invokeAdminMembers({
    action: 'chat_ban_user',
    auth_user_id: authUserId,
    ...(change.banHours !== undefined ? { ban_hours: change.banHours } : {}),
    ...(change.banPermanent ? { ban_permanent: true } : {}),
    ...(change.unban ? { unban: true } : {}),
    ...(change.reason ? { reason: change.reason } : {}),
  })
}
import type { BillingProvider } from './billing'
