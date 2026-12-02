import { isFailedAttemptStatus } from './billingAudit.ts'
import { membershipOf } from './membership.ts'
import { adminPaymentIdentity, canonicalAdminPayments, type AdminPaymentAttempt, type AdminPaymentGrant } from './adminPayments.ts'

export type AdminMemberStatus = 'active' | 'expired' | 'unpaid'

export type MemberAttemptSummaryInput = AdminPaymentAttempt

export type AdminPaymentMethod = 'card' | 'pix' | 'store' | 'unknown'

export interface SequencedAdminPayment extends MemberAttemptSummaryInput {
  provider: string | null
  attemptKey: string | null
  userId: string
  status: 'approved'
  paymentAt: string
  paymentSequence: number
  method: AdminPaymentMethod
  plan: string | null
  accountDeleted?: boolean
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

export interface DeletedPaymentHistory {
  id: string
  attempts: AdminPaymentAttempt[]
  grants: AdminPaymentGrant[]
}

export function sequenceDeletedPayments(histories: readonly DeletedPaymentHistory[]): SequencedAdminPayment[] {
  return histories.flatMap((history) => {
    const userId = `deleted:${history.id}`
    return sequenceSuccessfulPayments(
      history.attempts.map((attempt) => ({ ...attempt, userId })),
      history.grants.map((grant) => ({ ...grant, userId })),
    ).map((payment) => ({ ...payment, accountDeleted: true }))
  })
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

export interface AdminAnalyticsMemberInput extends RevenueMemberInput {
  billingPaid?: boolean
  createdAt?: string | null
  paidUntil?: string | null
  renewsAt?: string | null
  provider?: string | null
}

export interface AdminMonthlyRevenue {
  month: string
  totalBrl: number
  byMethod: Record<AdminPaymentMethod, number>
}

export interface AdminChurn30d {
  status: 'unavailable'
  windowStart: string
  windowEnd: string
  count: number
  activeAtWindowStart: number
  rate: number | null
}

export type AdminRenewalMethod = Exclude<AdminPaymentMethod, 'unknown'>

export interface AdminRenewalMethodMetric {
  eligibleMembers: number
  renewedMembers: number
  rate: number | null
}

export interface AdminRenewalByMethod {
  eligibilityDays: 35
  byMethod: Record<AdminRenewalMethod, AdminRenewalMethodMetric>
}

export interface AdminArpu30d {
  windowStart: string
  windowEnd: string
  revenueBrl: number
  activeMembers: number
  valueBrl: number
}

export interface AdminCycleDistribution {
  first: number
  second: number
  third: number
  fourPlus: number
  totalMembers: number
  unsequenced: number
}

export interface AdminFunnelEventInput {
  createdAt?: string | null
}

export interface AdminFunnelAttemptInput extends AdminFunnelEventInput {
  status?: string | null
}

export interface AdminMemberFunnel {
  windowStart: string
  windowEnd: string
  ctaClicks: number
  billingStarted: number
  approved: number
  ctaToStartedRate: number | null
  startedToApprovedRate: number | null
}

export interface AdminBusinessMetrics {
  monthlyRevenue: AdminMonthlyRevenue[]
  churn30d: AdminChurn30d
  renewalByMethod: AdminRenewalByMethod
  arpu30d: AdminArpu30d
  cycleDistribution: AdminCycleDistribution
  memberFunnel: AdminMemberFunnel
}

export interface Ga4ServiceAccount {
  client_email: string
  private_key: string
}

export interface Ga4RunReportRequest {
  id: 'activeUsers1d' | 'activeUsers7d' | 'activeUsers28d' | 'timeline30d' | 'events30d'
  body: Record<string, unknown>
}

export interface OrderedPageError {
  code?: string
  message?: string
}

export interface OrderedPageResult<T> {
  data: T[] | null
  error: OrderedPageError | null
}

export interface OrderedPageQuery<T> {
  range: (from: number, to: number) => PromiseLike<OrderedPageResult<T>>
  order: (
    column: string,
    options: { ascending: boolean },
  ) => OrderedPageQuery<T>
}

export interface OrderedPageOptions {
  label: string
  order: readonly { column: string; ascending: boolean }[]
  pageSize?: number
  allowMissingTable?: boolean
}

export interface MemberAttemptSummary {
  approvedPayments: number
  pendingAttempts: number
  failedAttempts: number
  latestAttemptAt: string | null
  latestAttemptStatus: string | null
}

export interface MemberSortInput {
  memberStatus: AdminMemberStatus
  paidUntil?: string | null
  renewsAt?: string | null
  latestAttemptAt?: string | null
  createdAt?: string | null
}

export interface RevenueMemberInput {
  id: string
  memberStatus: AdminMemberStatus
}

export interface AdminRevenueSummary {
  newMembersPerDay: number
  currentRevenueBrl: number
  projectedRevenueBrl: number
  newMembersWindowDays: number
}

const DAY_MS = 24 * 60 * 60 * 1000
const REVENUE_WINDOW_DAYS = 30
const DEFAULT_MONTHLY_PRICE_BRL = 10
const DEFAULT_PIX_ONE_OFF_PRICE_BRL = 12
const DEFAULT_ANNUAL_PRICE_BRL = 90
const ADMIN_ANALYTICS_PAGE_SIZE = 1_000
const SAO_PAULO_TIME_ZONE = 'America/Sao_Paulo'
const PAYMENT_METHODS: readonly AdminPaymentMethod[] = ['card', 'pix', 'store', 'unknown']
const RENEWAL_METHODS: readonly AdminRenewalMethod[] = ['card', 'pix', 'store']
export const GA4_TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token'
export const GA4_ANALYTICS_SCOPE = 'https://www.googleapis.com/auth/analytics.readonly'

const saoPauloDayFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: SAO_PAULO_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

function time(v: string | null | undefined): number {
  const n = v ? new Date(v).getTime() : Number.NaN
  return Number.isFinite(n) ? n : 0
}

function roundedMoney(value: number): number {
  return Math.round(value * 100) / 100
}

function validDayKey(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T12:00:00.000Z`))
}

export function saoPauloDayKey(value: string | number | Date): string | null {
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) return null
  const parts = saoPauloDayFormatter.formatToParts(date)
  const year = parts.find((part) => part.type === 'year')?.value
  const month = parts.find((part) => part.type === 'month')?.value
  const day = parts.find((part) => part.type === 'day')?.value
  return year && month && day ? `${year}-${month}-${day}` : null
}

export function saoPauloMonthKey(value: string | number | Date): string | null {
  return saoPauloDayKey(value)?.slice(0, 7) ?? null
}

export function addCalendarDays(dayKey: string, days: number): string {
  if (!validDayKey(dayKey)) throw new Error('invalid-day-key')
  const date = new Date(`${dayKey}T12:00:00.000Z`)
  date.setUTCDate(date.getUTCDate() + days)
  return date.toISOString().slice(0, 10)
}

export function inclusiveDayKeys(from: string, to: string): string[] {
  if (!validDayKey(from) || !validDayKey(to) || from > to) throw new Error('invalid-date-range')
  const days: string[] = []
  for (let day = from; day <= to; day = addCalendarDays(day, 1)) days.push(day)
  return days
}

function addCalendarMonths(monthKey: string, months: number): string {
  if (!/^\d{4}-\d{2}$/.test(monthKey)) throw new Error('invalid-month-key')
  const [year, month] = monthKey.split('-').map(Number)
  const date = new Date(Date.UTC(year, month - 1 + months, 1))
  return date.toISOString().slice(0, 7)
}

function emptyMethodAmounts(): Record<AdminPaymentMethod, number> {
  return { card: 0, pix: 0, store: 0, unknown: 0 }
}

function rate(numerator: number, denominator: number): number | null {
  return denominator ? Math.round((numerator / denominator) * 10_000) / 10_000 : null
}

function inCalendarWindow(value: string | null | undefined, from: string, to: string, nowMs: number): boolean {
  if (!value || time(value) > nowMs) return false
  const day = saoPauloDayKey(value)
  return !!day && day >= from && day <= to
}

// The provider does not determine recurrence: gateways can sell subscriptions and one-off charges.
// The attempt's own plan encodes that truth. A provider fallback identifies only the payment method.
export function paymentMethodFor(provider: string | null | undefined, plan?: string | null): AdminPaymentMethod {
  const planKey = (plan ?? '').toLowerCase()
  if (planKey.includes('pix')) return 'pix'
  if (planKey.includes('card')) return 'card'
  if (provider === 'stripe') return 'card'
  if (provider === 'apple' || provider === 'google') return 'store'
  if (provider === 'abacatepay' || provider === 'woovi') return 'pix'
  return 'unknown'
}

function paymentDate(attempt: MemberAttemptSummaryInput): string | null {
  const value = attempt.paymentAt ?? attempt.updatedAt ?? attempt.createdAt ?? null
  return value && time(value) ? value : null
}

function paymentIdentity(attempt: MemberAttemptSummaryInput): string {
  return adminPaymentIdentity(attempt)
}

export function sequenceSuccessfulPayments(
  attempts: readonly (MemberAttemptSummaryInput & { plan?: string | null })[],
  grants: readonly AdminPaymentGrant[] = [],
): SequencedAdminPayment[] {
  const byUser = new Map<string, (MemberAttemptSummaryInput & { plan?: string | null; paymentAt: string })[]>()
  for (const attempt of canonicalAdminPayments(attempts, grants)) {
    if (attempt.status !== 'approved' || !attempt.userId) continue
    const paymentAt = paymentDate(attempt)
    if (!paymentAt) continue
    const rows = byUser.get(attempt.userId) ?? []
    rows.push({ ...attempt, paymentAt })
    byUser.set(attempt.userId, rows)
  }

  const payments: SequencedAdminPayment[] = []
  for (const [userId, rows] of byUser) {
    rows.sort((a, b) => time(a.paymentAt) - time(b.paymentAt) || paymentIdentity(a).localeCompare(paymentIdentity(b)))
    rows.forEach((attempt, index) => {
      payments.push({
        ...attempt,
        provider: attempt.provider ?? null,
        attemptKey: attempt.attemptKey ?? null,
        userId,
        status: 'approved',
        paymentAt: attempt.paymentAt,
        paymentSequence: index + 1,
        method: paymentMethodFor(attempt.provider, attempt.plan),
        plan: attempt.plan ?? null,
      })
    })
  }
  return payments.sort((a, b) => time(b.paymentAt) - time(a.paymentAt) || b.paymentSequence - a.paymentSequence || paymentIdentity(a).localeCompare(paymentIdentity(b)))
}

export function bucketFirstPaymentsBySaoPauloDay(
  payments: readonly SequencedAdminPayment[],
  from: string,
  to: string,
): AdminDailyEntry[] {
  const counts = new Map<string, number>()
  for (const payment of payments) {
    if (payment.paymentSequence !== 1) continue
    const day = saoPauloDayKey(payment.paymentAt)
    if (!day || day < from || day > to) continue
    counts.set(day, (counts.get(day) ?? 0) + 1)
  }
  return inclusiveDayKeys(from, to).map((date) => ({ date, entries: counts.get(date) ?? 0 }))
}

export function bucketPaymentsBySaoPauloDay(
  payments: readonly SequencedAdminPayment[], from: string, to: string,
): AdminDailyPayment[] {
  const days = new Map(inclusiveDayKeys(from, to).map((date) => [date, {
    date, payments: 0, newMembers: 0, repeatPayments: 0, deletedAccounts: 0, revenueBrl: 0,
  }]))
  for (const payment of payments) {
    const day = days.get(saoPauloDayKey(payment.paymentAt) ?? '')
    if (!day) continue
    day.payments++
    if (payment.accountDeleted) day.deletedAccounts++
    else if (payment.paymentSequence === 1) day.newMembers++
    else day.repeatPayments++
    day.revenueBrl += brlAmount(payment) ?? 0
  }
  return [...days.values()].map((day) => ({ ...day, revenueBrl: round2(day.revenueBrl) }))
}

function latestPaymentByUser(payments: readonly SequencedAdminPayment[]): Map<string, SequencedAdminPayment> {
  const latest = new Map<string, SequencedAdminPayment>()
  for (const payment of payments) {
    const current = latest.get(payment.userId)
    if (!current || payment.paymentSequence > current.paymentSequence) latest.set(payment.userId, payment)
  }
  return latest
}

function isAnnualPlan(plan: string | null | undefined): boolean {
  const value = plan?.toLowerCase() ?? ''
  return value.includes('annual') || value.includes('year') || value.includes('ano')
}

function estimatedRenewalValue(payment: SequencedAdminPayment | undefined, method: AdminPaymentMethod): number {
  if (payment?.currency === 'BRL' && typeof payment.amount === 'number' && Number.isFinite(payment.amount) && payment.amount > 0) {
    return payment.amount
  }
  if (isAnnualPlan(payment?.plan)) return DEFAULT_ANNUAL_PRICE_BRL
  if (payment?.plan?.toLowerCase() === 'pix-recurring') return DEFAULT_MONTHLY_PRICE_BRL
  if (method === 'pix') return DEFAULT_PIX_ONE_OFF_PRICE_BRL
  return DEFAULT_MONTHLY_PRICE_BRL
}

function emptyProjectionMethods(): Record<AdminPaymentMethod, AdminRenewalProjectionMethod> {
  return {
    card: { count: 0, estimatedBrl: 0 },
    pix: { count: 0, estimatedBrl: 0 },
    store: { count: 0, estimatedBrl: 0 },
    unknown: { count: 0, estimatedBrl: 0 },
  }
}

export function buildRenewalProjection(
  members: readonly AdminAnalyticsMemberInput[],
  payments: readonly SequencedAdminPayment[],
  nowMs = Date.now(),
  days = 30,
): AdminRenewalProjectionDay[] {
  if (!Number.isSafeInteger(days) || days < 1) throw new Error('invalid-projection-days')
  const today = saoPauloDayKey(nowMs)
  if (!today) return []
  const dayKeys = Array.from({ length: days }, (_, index) => addCalendarDays(today, index))
  const projection = new Map(dayKeys.map((date) => [date, {
    date,
    totalCount: 0,
    totalEstimatedBrl: 0,
    byMethod: emptyProjectionMethods(),
  } satisfies AdminRenewalProjectionDay]))
  const latestByUser = latestPaymentByUser(payments)

  for (const member of members) {
    if (member.billingPaid !== true || member.memberStatus !== 'active' || !member.paidUntil || time(member.paidUntil) <= nowMs) continue
    const date = saoPauloDayKey(member.paidUntil)
    const day = date ? projection.get(date) : undefined
    if (!day) continue
    const latest = latestByUser.get(member.id)
    const method = latest?.method ?? paymentMethodFor(member.provider)
    const estimatedBrl = estimatedRenewalValue(latest, method)
    day.totalCount += 1
    day.totalEstimatedBrl = roundedMoney(day.totalEstimatedBrl + estimatedBrl)
    day.byMethod[method].count += 1
    day.byMethod[method].estimatedBrl = roundedMoney(day.byMethod[method].estimatedBrl + estimatedBrl)
  }
  return dayKeys.map((date) => projection.get(date)!)
}

export function adminAnalyticsHeadline(
  members: readonly AdminAnalyticsMemberInput[],
  payments: readonly SequencedAdminPayment[],
  nowMs = Date.now(),
) {
  const today = saoPauloDayKey(nowMs)
  if (!today) return {
    activeMembers: 0,
    newThisWeek: 0,
    expiringIn7Days: 0,
    activeByMethod: Object.fromEntries(PAYMENT_METHODS.map((method) => [method, 0])) as Record<AdminPaymentMethod, number>,
  }
  const weekStart = addCalendarDays(today, -6)
  const sevenDaysEnd = addCalendarDays(today, 6)
  const latestByUser = latestPaymentByUser(payments)
  const activeMembers = members.filter((member) => isCurrentAnalyticsMember(member, nowMs))
  const activeByMethod = Object.fromEntries(PAYMENT_METHODS.map((method) => [method, 0])) as Record<AdminPaymentMethod, number>
  for (const member of activeMembers) {
    const method = latestByUser.get(member.id)?.method ?? paymentMethodFor(member.provider)
    activeByMethod[method] += 1
  }
  return {
    activeMembers: activeMembers.length,
    newThisWeek: payments.filter((payment) => {
      if (payment.paymentSequence !== 1) return false
      const day = saoPauloDayKey(payment.paymentAt)
      return !!day && day >= weekStart && day <= today && time(payment.paymentAt) <= nowMs
    }).length,
    expiringIn7Days: activeMembers.filter((member) => {
      if (!member.paidUntil || time(member.paidUntil) <= nowMs) return false
      const day = saoPauloDayKey(member.paidUntil)
      return !!day && day >= today && day <= sevenDaysEnd
    }).length,
    activeByMethod,
  }
}

export function filterAnalyticsMembers<T extends AdminAnalyticsMemberInput & { paymentHistory?: readonly SequencedAdminPayment[] }>(
  members: readonly T[],
  filterBy: 'payment' | 'paid_until',
  from: string,
  to: string,
): T[] {
  inclusiveDayKeys(from, to)
  return members.filter((member) => {
    if (filterBy === 'paid_until') {
      const day = member.paidUntil ? saoPauloDayKey(member.paidUntil) : null
      return !!day && day >= from && day <= to
    }
    return member.paymentHistory?.some((payment) => {
      const day = saoPauloDayKey(payment.paymentAt)
      return !!day && day >= from && day <= to
    }) ?? false
  })
}

export function bucketMonthlyRevenueByMethod(
  payments: readonly SequencedAdminPayment[],
  nowMs = Date.now(),
  months = 12,
): AdminMonthlyRevenue[] {
  if (!Number.isSafeInteger(months) || months < 1) throw new Error('invalid-revenue-months')
  const currentMonth = saoPauloMonthKey(nowMs)
  if (!currentMonth) return []
  const monthKeys = Array.from({ length: months }, (_, index) => addCalendarMonths(currentMonth, index - months + 1))
  const rows = new Map(monthKeys.map((month) => [month, {
    month,
    totalBrl: 0,
    byMethod: emptyMethodAmounts(),
  } satisfies AdminMonthlyRevenue]))

  for (const payment of payments) {
    if (payment.currency?.toUpperCase() !== 'BRL' || typeof payment.amount !== 'number' || !Number.isFinite(payment.amount) || payment.amount <= 0) continue
    const month = saoPauloMonthKey(payment.paymentAt)
    const row = month ? rows.get(month) : undefined
    if (!row || time(payment.paymentAt) > nowMs) continue
    row.byMethod[payment.method] = roundedMoney(row.byMethod[payment.method] + payment.amount)
    row.totalBrl = roundedMoney(row.totalBrl + payment.amount)
  }
  return monthKeys.map((month) => rows.get(month)!)
}

function isCurrentAnalyticsMember(member: AdminAnalyticsMemberInput, nowMs: number): boolean {
  return member.memberStatus === 'active' && membershipOf({ paid: member.billingPaid, paid_until: member.paidUntil }, nowMs).active
}

export function calculateChurn30d(
  _members: readonly AdminAnalyticsMemberInput[],
  _payments: readonly SequencedAdminPayment[],
  nowMs = Date.now(),
): AdminChurn30d {
  const windowEnd = saoPauloDayKey(nowMs)
  // Current expiry dates cannot reconstruct past access after extensions, gaps, or manual grants.
  // A real churn rate requires historical membership intervals or daily membership snapshots.
  return {
    status: 'unavailable', windowStart: windowEnd ? addCalendarDays(windowEnd, -29) : '', windowEnd: windowEnd ?? '',
    count: 0, activeAtWindowStart: 0, rate: null,
  }
}

export function calculateRenewalByMethod(
  payments: readonly SequencedAdminPayment[],
  nowMs = Date.now(),
): AdminRenewalByMethod {
  const cutoffMs = nowMs - 35 * DAY_MS
  const byUser = new Map<string, SequencedAdminPayment[]>()
  for (const payment of payments) {
    const rows = byUser.get(payment.userId) ?? []
    rows.push(payment)
    byUser.set(payment.userId, rows)
  }
  const byMethod = Object.fromEntries(RENEWAL_METHODS.map((method) => [method, {
    eligibleMembers: 0,
    renewedMembers: 0,
    rate: null,
  }])) as Record<AdminRenewalMethod, AdminRenewalMethodMetric>

  for (const rows of byUser.values()) {
    const first = rows.find((payment) => payment.paymentSequence === 1)
    if (!first || !RENEWAL_METHODS.includes(first.method as AdminRenewalMethod)) continue
    const eligibilityMs = isAnnualPlan(first.plan) ? nowMs - 370 * DAY_MS : cutoffMs
    if (!time(first.paymentAt) || time(first.paymentAt) > eligibilityMs) continue
    const metric = byMethod[first.method as AdminRenewalMethod]
    metric.eligibleMembers += 1
    if (rows.some((payment) => payment.paymentSequence >= 2 && time(payment.paymentAt) <= nowMs)) metric.renewedMembers += 1
  }
  for (const method of RENEWAL_METHODS) {
    const metric = byMethod[method]
    metric.rate = rate(metric.renewedMembers, metric.eligibleMembers)
  }
  return { eligibilityDays: 35, byMethod }
}

export function calculateArpu30d(
  members: readonly AdminAnalyticsMemberInput[],
  payments: readonly SequencedAdminPayment[],
  nowMs = Date.now(),
): AdminArpu30d {
  const windowEnd = saoPauloDayKey(nowMs)
  if (!windowEnd) return { windowStart: '', windowEnd: '', revenueBrl: 0, activeMembers: 0, valueBrl: 0 }
  const windowStart = addCalendarDays(windowEnd, -29)
  const revenueBrl = roundedMoney(payments.reduce((sum, payment) => {
    if (!inCalendarWindow(payment.paymentAt, windowStart, windowEnd, nowMs)) return sum
    if (payment.currency?.toUpperCase() !== 'BRL' || typeof payment.amount !== 'number' || !Number.isFinite(payment.amount) || payment.amount <= 0) return sum
    return sum + payment.amount
  }, 0))
  const activeMembers = members.filter((member) => isCurrentAnalyticsMember(member, nowMs)).length
  return {
    windowStart,
    windowEnd,
    revenueBrl,
    activeMembers,
    valueBrl: activeMembers ? roundedMoney(revenueBrl / activeMembers) : 0,
  }
}

export function calculateCycleDistribution(
  members: readonly AdminAnalyticsMemberInput[],
  payments: readonly SequencedAdminPayment[],
  nowMs = Date.now(),
): AdminCycleDistribution {
  const latestByUser = latestPaymentByUser(payments)
  const distribution: AdminCycleDistribution = {
    first: 0,
    second: 0,
    third: 0,
    fourPlus: 0,
    totalMembers: 0,
    unsequenced: 0,
  }
  for (const member of members) {
    if (!isCurrentAnalyticsMember(member, nowMs)) continue
    distribution.totalMembers += 1
    const sequence = latestByUser.get(member.id)?.paymentSequence
    if (!sequence) distribution.unsequenced += 1
    else if (sequence === 1) distribution.first += 1
    else if (sequence === 2) distribution.second += 1
    else if (sequence === 3) distribution.third += 1
    else distribution.fourPlus += 1
  }
  return distribution
}

export function calculateMemberFunnel(
  ctaEvents: readonly AdminFunnelEventInput[],
  attempts: readonly AdminFunnelAttemptInput[],
  nowMs = Date.now(),
): AdminMemberFunnel {
  const windowEnd = saoPauloDayKey(nowMs)
  if (!windowEnd) return {
    windowStart: '', windowEnd: '', ctaClicks: 0, billingStarted: 0, approved: 0,
    ctaToStartedRate: null, startedToApprovedRate: null,
  }
  const windowStart = addCalendarDays(windowEnd, -29)
  const ctaClicks = ctaEvents.filter((event) => inCalendarWindow(event.createdAt, windowStart, windowEnd, nowMs)).length
  const cohort = attempts.filter((attempt) => inCalendarWindow(attempt.createdAt, windowStart, windowEnd, nowMs))
  const billingStarted = cohort.length
  const approved = cohort.filter((attempt) => attempt.status === 'approved').length
  return {
    windowStart,
    windowEnd,
    ctaClicks,
    billingStarted,
    approved,
    ctaToStartedRate: rate(billingStarted, ctaClicks),
    startedToApprovedRate: rate(approved, billingStarted),
  }
}

export function buildAdminBusinessMetrics(
  members: readonly AdminAnalyticsMemberInput[],
  payments: readonly SequencedAdminPayment[],
  attempts: readonly AdminFunnelAttemptInput[],
  ctaEvents: readonly AdminFunnelEventInput[],
  nowMs = Date.now(),
  deletedPayments: readonly SequencedAdminPayment[] = [],
): AdminBusinessMetrics {
  const financialPayments = [...payments, ...deletedPayments]
  return {
    monthlyRevenue: bucketMonthlyRevenueByMethod(financialPayments, nowMs, 12),
    churn30d: calculateChurn30d(members, payments, nowMs),
    renewalByMethod: calculateRenewalByMethod(payments, nowMs),
    arpu30d: calculateArpu30d(members, financialPayments, nowMs),
    cycleDistribution: calculateCycleDistribution(members, payments, nowMs),
    memberFunnel: calculateMemberFunnel(ctaEvents, attempts, nowMs),
  }
}

export async function fetchAllOrderedPages<T>(
  queryFactory: () => OrderedPageQuery<T>,
  options: OrderedPageOptions,
): Promise<T[]> {
  if (!options.order.length) throw new Error(`${options.label}: missing-order`)
  const pageSize = options.pageSize ?? ADMIN_ANALYTICS_PAGE_SIZE
  if (!Number.isSafeInteger(pageSize) || pageSize < 1) throw new Error(`${options.label}: invalid-page-size`)
  const rows: T[] = []
  for (let from = 0; ; from += pageSize) {
    let query = queryFactory()
    for (const order of options.order) query = query.order(order.column, { ascending: order.ascending })
    const { data, error } = await query.range(from, from + pageSize - 1)
    if (error?.code === '42P01' && options.allowMissingTable) {
      console.warn(`[admin-members] ${options.label} table missing`)
      return []
    }
    if (error) throw new Error(`${options.label}: ${error.message ?? error.code ?? 'query failed'}`)
    const page = Array.isArray(data) ? data : []
    rows.push(...page)
    if (page.length < pageSize) return rows
  }
}

function statusScore(s: AdminMemberStatus): number {
  return s === 'active' ? 0 : s === 'expired' ? 1 : 2
}

export function memberBillingDate(member: Pick<MemberSortInput, 'paidUntil' | 'renewsAt'>): string | null {
  return member.paidUntil ?? member.renewsAt ?? null
}

export type AdminProfileRow = Record<string, unknown>

// Column trail that marks a profile as billing-relevant. Kept as data so the PostgREST OR filter
// used by admin-members and the pure mirror below can never drift apart.
const BILLING_TRAIL_COLUMNS = [
  'paid_until',
  'renews_at',
  'stripe_customer_id',
  'asaas_customer_id',
  'asaas_subscription_id',
  'asaas_checkout_id',
  'abacatepay_customer_id',
  'abacatepay_subscription_id',
  'abacatepay_checkout_id',
  'woovi_customer_id',
  'woovi_subscription_id',
  'woovi_charge_id',
  'native_store_platform',
  'apple_original_transaction_id',
  'apple_transaction_id',
  'google_purchase_token',
  'google_order_id',
] as const

export const BILLING_PROFILE_OR_FILTER = [
  'paid.eq.true',
  ...BILLING_TRAIL_COLUMNS.map((column) => `${column}.not.is.null`),
].join(',')

export function isBillingRelevantProfile(profile: AdminProfileRow): boolean {
  if (profile.paid === true) return true
  return BILLING_TRAIL_COLUMNS.some((column) => profile[column] !== null && profile[column] !== undefined)
}

// The App Store grant writes these trail columns itself, so they do not prove a payment outside the sandbox.
const APPLE_GRANT_TRAIL_COLUMNS = new Set<string>([
  'paid_until',
  'renews_at',
  'native_store_platform',
  'apple_original_transaction_id',
  'apple_transaction_id',
])

export function isStoreSandboxAttempt(attempt: AdminProfileRow): boolean {
  const context = attempt.context
  return !!context && typeof context === 'object' && (context as AdminProfileRow).store_environment === 'sandbox'
}

// App Review and TestFlight buy in the App Store sandbox: they get access, but no money moves.
// This returns the accounts whose whole billing trail is sandbox purchases. Any other attempt,
// grant, checkout or provider id keeps an account in the dashboard.
export function storeSandboxOnlyUserIds(
  profiles: readonly AdminProfileRow[],
  attempts: readonly AdminProfileRow[],
  otherBillingRows: readonly AdminProfileRow[],
): Set<string> {
  const userIdByAppleId = new Map<string, string>()
  for (const profile of profiles) {
    for (const appleId of [profile.apple_original_transaction_id, profile.apple_transaction_id]) {
      if (typeof appleId === 'string' && appleId) userIdByAppleId.set(appleId, String(profile.id))
    }
  }
  const appleOwner = (value: unknown) => typeof value === 'string' ? userIdByAppleId.get(value) : undefined
  const sandboxUsers = new Set<string>()
  const otherUsers = new Set<string>()
  for (const row of otherBillingRows) {
    if (typeof row.user_id === 'string' && row.user_id) otherUsers.add(row.user_id)
  }
  for (const attempt of attempts) {
    const owners = [attempt.user_id, attempt.beneficiary_user_id]
    if (attempt.provider === 'apple') owners.push(appleOwner(attempt.subscription_id), appleOwner(attempt.payment_id))
    const target = isStoreSandboxAttempt(attempt) ? sandboxUsers : otherUsers
    for (const owner of owners) {
      if (typeof owner === 'string' && owner) target.add(owner)
    }
  }
  const sandboxOnly = new Set<string>()
  for (const profile of profiles) {
    const userId = String(profile.id)
    const otherTrail = BILLING_TRAIL_COLUMNS.some((column) => (
      !APPLE_GRANT_TRAIL_COLUMNS.has(column) && profile[column] !== null && profile[column] !== undefined
    ))
    if (sandboxUsers.has(userId) && !otherUsers.has(userId) && !otherTrail) sandboxOnly.add(userId)
  }
  return sandboxOnly
}

export function memberUntil(profile: AdminProfileRow | undefined): string | null {
  return membershipOf(profile).until
}

export function memberStatus(profile: AdminProfileRow | undefined, now: number): AdminMemberStatus {
  if (membershipOf(profile, now).active) return 'active'
  return profile?.paid === true ? 'expired' : 'unpaid'
}

export function effectiveMemberStatus(
  profile: AdminProfileRow | undefined,
  attempts: readonly { status: string; updatedAt?: string | null; createdAt?: string | null }[],
  now: number,
): AdminMemberStatus {
  void attempts
  return memberStatus(profile, now)
}

export function compareAdminMembers(a: MemberSortInput, b: MemberSortInput): number {
  const statusDiff = statusScore(a.memberStatus) - statusScore(b.memberStatus)
  if (statusDiff !== 0) return statusDiff

  const billingDiff = time(memberBillingDate(b)) - time(memberBillingDate(a))
  if (billingDiff !== 0) return billingDiff

  return time(b.latestAttemptAt ?? b.createdAt) - time(a.latestAttemptAt ?? a.createdAt)
}

export function summarizeMemberAttempts(
  memberStatus: AdminMemberStatus,
  attempts: readonly MemberAttemptSummaryInput[],
): MemberAttemptSummary {
  const latestAttempt = attempts[0]
  const latestApproved = attempts.find((a) => a.status === 'approved')
  const latestFailed = attempts.find((a) => isFailedAttemptStatus(a.status ?? undefined))
  const approvedPayments = attempts.filter((a) => a.status === 'approved').length
  const converted = memberStatus === 'active' && !!latestApproved
  const displayAttempt = converted ? latestApproved : latestFailed ?? latestAttempt

  return {
    approvedPayments,
    pendingAttempts: converted ? 0 : attempts.filter((a) => a.status === 'started').length,
    failedAttempts: converted ? 0 : attempts.filter((a) => isFailedAttemptStatus(a.status ?? undefined)).length,
    latestAttemptAt: displayAttempt?.updatedAt ?? null,
    latestAttemptStatus: displayAttempt?.status ?? null,
  }
}

export function hasAsaasUnconvertedAttempt(
  memberStatus: AdminMemberStatus,
  attempts: readonly MemberAttemptSummaryInput[],
): boolean {
  return memberStatus !== 'active' &&
    attempts.some((a) => (
      a.provider === 'asaas' ||
      a.provider === 'abacatepay' ||
      a.provider === 'woovi' ||
      a.provider === 'apple' ||
      a.provider === 'google'
    ) && a.status !== 'ignored')
}

function round2(n: number): number {
  return Math.round(n * 100) / 100
}

function attemptTime(a: MemberAttemptSummaryInput): number {
  return time(a.paymentAt) || time(a.updatedAt) || time(a.createdAt)
}

function brlAmount(a: MemberAttemptSummaryInput | undefined): number | null {
  if (!a || a.status !== 'approved' || a.currency !== 'BRL') return null
  return typeof a.amount === 'number' && Number.isFinite(a.amount) && a.amount > 0 ? a.amount : null
}

export function summarizeAdminRevenue(
  members: readonly RevenueMemberInput[],
  attempts: readonly MemberAttemptSummaryInput[],
  nowMs = Date.now(),
): AdminRevenueSummary {
  const activeMembers = members.filter((m) => m.memberStatus === 'active')
  const firstApprovalByUser = new Map<string, number>()
  const latestApprovedBrlByUser = new Map<string, MemberAttemptSummaryInput>()
  const approvedPaymentKeysLastDay = new Set<string>()
  const dayStart = nowMs - DAY_MS

  for (const attempt of canonicalAdminPayments(attempts)) {
    if (attempt.status !== 'approved' || !attempt.userId) continue
    const at = attemptTime(attempt)
    if (!at) continue

    const firstAt = firstApprovalByUser.get(attempt.userId)
    if (!firstAt || at < firstAt) firstApprovalByUser.set(attempt.userId, at)

    const amount = brlAmount(attempt)
    if (amount !== null) {
      const latest = latestApprovedBrlByUser.get(attempt.userId)
      if (!latest || at > attemptTime(latest)) latestApprovedBrlByUser.set(attempt.userId, attempt)
    }
  }

  const firstApprovals = [...firstApprovalByUser.values()]
  for (const [userId, at] of firstApprovalByUser) {
    if (at >= dayStart && at <= nowMs) approvedPaymentKeysLastDay.add(userId)
  }
  const oldestFirstApproval = firstApprovals.length ? Math.min(...firstApprovals) : nowMs - REVENUE_WINDOW_DAYS * DAY_MS
  const windowStart = Math.max(nowMs - REVENUE_WINDOW_DAYS * DAY_MS, oldestFirstApproval)
  const windowDays = Math.max(1, Math.ceil((nowMs - windowStart) / DAY_MS))
  const newMembersPerDay = approvedPaymentKeysLastDay.size

  const currentRevenueBrl = activeMembers.reduce((sum, member) => {
    return sum + (brlAmount(latestApprovedBrlByUser.get(member.id)) ?? DEFAULT_MONTHLY_PRICE_BRL)
  }, 0)
  const averageRevenuePerMember = activeMembers.length ? currentRevenueBrl / activeMembers.length : DEFAULT_MONTHLY_PRICE_BRL
  const projectedRevenueBrl = currentRevenueBrl + newMembersPerDay * REVENUE_WINDOW_DAYS * averageRevenuePerMember

  return {
    newMembersPerDay: round2(newMembersPerDay),
    currentRevenueBrl: round2(currentRevenueBrl),
    projectedRevenueBrl: round2(projectedRevenueBrl),
    newMembersWindowDays: windowDays,
  }
}

function base64Url(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}

function utf8Base64Url(value: string): string {
  return base64Url(new TextEncoder().encode(value))
}

function pkcs8Bytes(privateKey: string): ArrayBuffer {
  const encoded = privateKey
    .replace(/-----BEGIN PRIVATE KEY-----/g, '')
    .replace(/-----END PRIVATE KEY-----/g, '')
    .replace(/\s/g, '')
  if (!encoded) throw new Error('ga4-private-key-empty')
  let binary: string
  try {
    binary = atob(encoded)
  } catch {
    throw new Error('ga4-private-key-invalid-base64')
  }
  return Uint8Array.from(binary, (character) => character.charCodeAt(0)).buffer as ArrayBuffer
}

export async function createGa4JwtAssertion(
  serviceAccount: Ga4ServiceAccount,
  nowMs = Date.now(),
): Promise<string> {
  if (!serviceAccount.client_email?.trim()) throw new Error('ga4-client-email-missing')
  const issuedAt = Math.floor(nowMs / 1_000)
  const header = utf8Base64Url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))
  const claims = utf8Base64Url(JSON.stringify({
    iss: serviceAccount.client_email,
    scope: GA4_ANALYTICS_SCOPE,
    aud: GA4_TOKEN_ENDPOINT,
    iat: issuedAt,
    exp: issuedAt + 3_600,
  }))
  const signingInput = `${header}.${claims}`
  const key = await crypto.subtle.importKey(
    'pkcs8',
    pkcs8Bytes(serviceAccount.private_key),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const signature = await crypto.subtle.sign(
    { name: 'RSASSA-PKCS1-v1_5' },
    key,
    new TextEncoder().encode(signingInput),
  )
  return `${signingInput}.${base64Url(new Uint8Array(signature))}`
}

export function ga4TokenExchangeRequest(assertion: string) {
  return {
    url: GA4_TOKEN_ENDPOINT,
    method: 'POST' as const,
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    }).toString(),
  }
}

export function ga4RunReportUrl(propertyId: string): string {
  if (!/^\d+$/.test(propertyId)) throw new Error('ga4-property-id-invalid')
  return `https://analyticsdata.googleapis.com/v1beta/properties/${propertyId}:runReport`
}

export function ga4RunReportRequests(): Ga4RunReportRequest[] {
  const activeUsers = (id: Ga4RunReportRequest['id'], startDate: string): Ga4RunReportRequest => ({
    id,
    body: {
      dateRanges: [{ startDate, endDate: 'today' }],
      metrics: [{ name: 'activeUsers' }],
    },
  })
  return [
    activeUsers('activeUsers1d', 'today'),
    activeUsers('activeUsers7d', '6daysAgo'),
    activeUsers('activeUsers28d', '27daysAgo'),
    {
      id: 'timeline30d',
      body: {
        dateRanges: [{ startDate: '29daysAgo', endDate: 'today' }],
        dimensions: [{ name: 'date' }],
        metrics: [{ name: 'sessions' }, { name: 'newUsers' }],
        orderBys: [{ dimension: { dimensionName: 'date' }, desc: false }],
        keepEmptyRows: true,
      },
    },
    {
      id: 'events30d',
      body: {
        dateRanges: [{ startDate: '29daysAgo', endDate: 'today' }],
        dimensions: [{ name: 'eventName' }],
        metrics: [{ name: 'eventCount' }],
        dimensionFilter: {
          filter: {
            fieldName: 'eventName',
            inListFilter: {
              values: ['membership_cta_clicked', 'checkout_started', 'membership_purchased'],
            },
          },
        },
        orderBys: [{ dimension: { dimensionName: 'eventName' }, desc: false }],
      },
    },
  ]
}
