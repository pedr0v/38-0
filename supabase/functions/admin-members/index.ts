// Private billing/member dashboard. Called by the hidden /admin/members screen with the signed-in
// user's JWT, then guarded again server-side by email before any service-role data is returned.
//
// Deploy: `supabase functions deploy admin-members`.
// Optional secret: ADMIN_EMAIL (defaults to the shared server-only administrator identity).
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.108.2'
import { DEFAULT_ADMIN_EMAIL, isAdminEmail } from '../_shared/admin.ts'
import { updateChatBan } from '../_shared/chatBan.ts'
import { accountDeleted, resolveOpenChatReports } from '../_shared/adminChatReports.ts'
import { listChatModerationLog } from '../_shared/chatModerators.ts'
import { applyModerationNameReset, findModerationUsers, listModerationNameResets } from '../_shared/moderationNameReset.ts'
import {
  addCalendarDays,
  adminAnalyticsHeadline,
  BILLING_PROFILE_OR_FILTER,
  buildAdminBusinessMetrics,
  bucketFirstPaymentsBySaoPauloDay,
  bucketPaymentsBySaoPauloDay,
  buildRenewalProjection,
  compareAdminMembers,
  createGa4JwtAssertion,
  effectiveMemberStatus,
  fetchAllOrderedPages,
  filterAnalyticsMembers,
  ga4RunReportRequests,
  ga4RunReportUrl,
  ga4TokenExchangeRequest,
  hasAsaasUnconvertedAttempt,
  inclusiveDayKeys,
  isStoreSandboxAttempt,
  memberStatus,
  paymentMethodFor,
  saoPauloDayKey,
  sequenceSuccessfulPayments,
  sequenceDeletedPayments,
  storeSandboxOnlyUserIds,
  summarizeAdminRevenue,
  summarizeMemberAttempts,
  type Ga4ServiceAccount,
  type OrderedPageQuery,
  type DeletedPaymentHistory,
} from '../_shared/adminMembers.ts'
import { asaasAttemptStatus, stripeAttemptStatus } from '../_shared/billingAudit.ts'
import { checkoutHealth } from '../_shared/adminCheckoutHealth.ts'
import { adminCheckoutAttempts } from '../_shared/adminPayments.ts'
import { membershipOf } from '../_shared/membership.ts'
import { withSentry } from '../_shared/sentry.ts'

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })

// Keep this manually refreshed, private dashboard predictable even as the user table grows: the
// scan loads only billing-relevant profiles and resolves emails for that id set instead of
// enumerating auth.users. Every local analytics table is paginated exhaustively with deterministic
// ordering, so old members and payments never fall out of a silent recency window.
// Provider snapshots are an explicit diagnostic opt-in; the durable local audit tables are the
// normal source of truth.
const EMAIL_LOOKUP_CONCURRENCY = 8
const PROVIDER_SNAPSHOT_HARD_LIMIT = 12
const PROVIDER_SNAPSHOT_CONCURRENCY = 4
const PROVIDER_RESULT_LIMIT = 25
const PROVIDER_TIMEOUT_MS = 6_000
const PROVIDER_SNAPSHOT_DEADLINE_MS = 20_000
const GA4_CACHE_TTL_MS = 60 * 60 * 1_000
const PROFILE_COLUMNS = [
  'id',
  'created_at',
  'paid',
  'paid_until',
  'patron_until',
  'renews_at',
  'stripe_customer_id',
  'asaas_customer_id',
  'asaas_subscription_id',
  'asaas_checkout_id',
  'asaas_canceled',
  'abacatepay_customer_id',
  'abacatepay_subscription_id',
  'abacatepay_checkout_id',
  'abacatepay_canceled',
  'woovi_customer_id',
  'woovi_subscription_id',
  'woovi_charge_id',
  'woovi_canceled',
  'native_store_platform',
  'native_subscription_product_id',
  'apple_original_transaction_id',
  'apple_transaction_id',
  'google_purchase_token',
  'google_order_id',
].join(',')

type Row = Record<string, unknown>
type QueryResult = { data: unknown; error: { code?: string; message?: string } | null }
type CountResult = { count: number | null; error: { code?: string; message?: string } | null }
type ProfilesQuery = {
  select: (columns: string, options?: { count: 'exact'; head: boolean }) => {
    or: (filters: string) => {
      order: (
        column: string,
        options: { ascending: boolean },
      ) => {
        range: (from: number, to: number) => PromiseLike<QueryResult>
      }
    }
  } & PromiseLike<CountResult>
}
type ProfilesClient = { from: (table: 'profiles') => ProfilesQuery }
type RatingSuggestionsQuery = {
  select: (columns: string) => {
    eq: (column: string, value: string) => {
      order: (
        column: string,
        options: { ascending: boolean },
      ) => {
        limit: (count: number) => PromiseLike<QueryResult>
      }
    }
  }
}
type RatingSuggestionsClient = { from: (table: 'rating_suggestions') => RatingSuggestionsQuery }
type ChatReportsListQuery = PromiseLike<QueryResult & { count: number | null }> & {
  eq: (column: string, value: string) => ChatReportsListQuery
}
type ChatReportLookupQuery = {
  eq: (column: string, value: string) => {
    maybeSingle: () => PromiseLike<QueryResult>
  }
}
type ChatReportsClient = {
  from: (table: 'multiplayer_chat_reports') => {
    select: {
      (columns: string, options: { count: 'exact' }): {
        order: (column: string, options: { ascending: boolean }) => {
          range: (from: number, to: number) => ChatReportsListQuery
        }
      }
      (columns: string): ChatReportLookupQuery
    }
  }
}
type ChatBansClient = {
  from: (table: 'multiplayer_chat_bans') => {
    select: (columns: string) => {
      in: (column: string, values: string[]) => PromiseLike<QueryResult>
      or: (filters: string) => {
        order: (column: string, options: { ascending: boolean }) => PromiseLike<QueryResult>
      }
    }
  }
}
type ChatBanProfilesClient = {
  from: (table: 'profiles') => {
    select: (columns: string) => {
      in: (column: string, values: string[]) => PromiseLike<QueryResult>
    }
  }
}
type AuthUser = {
  id: string
  email?: string | null
  created_at?: string | null
  last_sign_in_at?: string | null
}
type AuthClient = {
  auth: {
    admin: {
      getUserById: (id: string) => Promise<{
        data: { user: AuthUser | null }
        error: { message: string } | null
      }>
    }
  }
}
type AdminRpcClient = {
  rpc: (fn: 'admin_user_emails', args: { user_ids: string[] }) => PromiseLike<QueryResult>
}
type UserDetails = { id: string; email: string | null; createdAt: string | null; lastSignInAt: string | null }

function text(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? v : null
}

function iso(v: unknown): string | null {
  const s = text(v)
  return s && !Number.isNaN(new Date(s).getTime()) ? s : null
}

function epoch(v: unknown): string | null {
  return typeof v === 'number' && Number.isFinite(v) ? new Date(v * 1000).toISOString() : null
}

function amount(v: unknown, scale = 1): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v / scale : undefined
}

function integer(v: unknown): number {
  if (typeof v === 'number' && Number.isFinite(v)) return Math.trunc(v)
  if (typeof v === 'string' && v.trim()) {
    const parsed = Number.parseInt(v, 10)
    if (Number.isFinite(parsed)) return parsed
  }
  return 0
}

type AnalyticsFilterBy = 'payment' | 'paid_until'
type AnalyticsFilters = { filterBy: AnalyticsFilterBy; from: string; to: string }

type Ga4ReportResponse = {
  rows?: Array<{
    dimensionValues?: Array<{ value?: string }>
    metricValues?: Array<{ value?: string }>
  }>
}

type Ga4LivePanel = {
  status: 'ok'
  fetchedAt: string
  cacheExpiresAt: string
  activeUsers: { oneDay: number; sevenDays: number; twentyEightDays: number }
  timeline30d: Array<{ date: string; sessions: number; newUsers: number }>
  events30d: {
    membership_cta_clicked: number
    checkout_started: number
    membership_purchased: number
  }
}

type Ga4Panel = Ga4LivePanel | {
  status: 'not_configured'
  measurementId: 'G-8T30V27K6X'
} | {
  status: 'error'
  warning: string
}

let ga4Cache: { propertyId: string; expiresAt: number; value: Ga4LivePanel } | null = null

function analyticsFilters(body: Row, nowMs = Date.now()): AnalyticsFilters {
  const today = saoPauloDayKey(nowMs)
  if (!today) throw new Error('invalid-server-time')
  const filterBy = text(body.filter_by) ?? 'payment'
  if (filterBy !== 'payment' && filterBy !== 'paid_until') throw new Error('invalid-filter-by')
  const from = text(body.date_from) ?? addCalendarDays(today, -29)
  const to = text(body.date_to) ?? today
  inclusiveDayKeys(from, to)
  return { filterBy, from, to }
}

function ga4Number(value: string | undefined): number {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : 0
}

function ga4Metric(report: Ga4ReportResponse, metricIndex = 0): number {
  return ga4Number(report.rows?.[0]?.metricValues?.[metricIndex]?.value)
}

function ga4Date(value: string | undefined): string | null {
  if (!value || !/^\d{8}$/.test(value)) return null
  return `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}`
}

async function ga4ResponseJson(response: Response, label: string): Promise<Row> {
  const body = record(await response.json().catch(() => ({})))
  if (!response.ok) {
    const detail = text(record(body.error).message) ?? text(body.error_description) ?? text(body.error) ?? 'erro da API'
    throw new Error(`${label}: ${response.status} ${detail}`)
  }
  return body
}

async function fetchGa4Live(propertyId: string, serviceAccountJson: string, nowMs: number): Promise<Ga4LivePanel> {
  let serviceAccount: Ga4ServiceAccount
  try {
    const parsed = record(JSON.parse(serviceAccountJson))
    const clientEmail = text(parsed.client_email)
    const privateKey = text(parsed.private_key)
    if (!clientEmail || !privateKey) throw new Error('client_email/private_key ausentes')
    serviceAccount = { client_email: clientEmail, private_key: privateKey }
  } catch (error) {
    throw new Error(`credencial inválida: ${error instanceof Error ? error.message : String(error)}`, { cause: error })
  }

  const assertion = await createGa4JwtAssertion(serviceAccount, nowMs)
  const tokenRequest = ga4TokenExchangeRequest(assertion)
  const tokenResponse = await fetch(tokenRequest.url, {
    method: tokenRequest.method,
    headers: tokenRequest.headers,
    body: tokenRequest.body,
    signal: AbortSignal.timeout(8_000),
  })
  const tokenBody = await ga4ResponseJson(tokenResponse, 'token GA4')
  const accessToken = text(tokenBody.access_token)
  if (!accessToken) throw new Error('token GA4: access_token ausente')

  const reportUrl = ga4RunReportUrl(propertyId)
  const requests = ga4RunReportRequests()
  const responses = await Promise.all(requests.map(async (request) => {
    const response = await fetch(reportUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(request.body),
      signal: AbortSignal.timeout(8_000),
    })
    return [request.id, await ga4ResponseJson(response, `GA4 ${request.id}`)] as const
  }))
  const reports = new Map(responses) as Map<string, Ga4ReportResponse>
  const today = saoPauloDayKey(nowMs)
  if (!today) throw new Error('data local do GA4 inválida')
  const timelineByDay = new Map<string, { sessions: number; newUsers: number }>()
  for (const row of reports.get('timeline30d')?.rows ?? []) {
    const date = ga4Date(row.dimensionValues?.[0]?.value)
    if (!date) continue
    timelineByDay.set(date, {
      sessions: ga4Number(row.metricValues?.[0]?.value),
      newUsers: ga4Number(row.metricValues?.[1]?.value),
    })
  }
  const eventCounts: Ga4LivePanel['events30d'] = {
    membership_cta_clicked: 0,
    checkout_started: 0,
    membership_purchased: 0,
  }
  for (const row of reports.get('events30d')?.rows ?? []) {
    const eventName = row.dimensionValues?.[0]?.value
    if (eventName && Object.prototype.hasOwnProperty.call(eventCounts, eventName)) {
      eventCounts[eventName as keyof typeof eventCounts] = ga4Number(row.metricValues?.[0]?.value)
    }
  }
  const cacheExpiresAt = nowMs + GA4_CACHE_TTL_MS
  return {
    status: 'ok',
    fetchedAt: new Date(nowMs).toISOString(),
    cacheExpiresAt: new Date(cacheExpiresAt).toISOString(),
    activeUsers: {
      oneDay: ga4Metric(reports.get('activeUsers1d') ?? {}),
      sevenDays: ga4Metric(reports.get('activeUsers7d') ?? {}),
      twentyEightDays: ga4Metric(reports.get('activeUsers28d') ?? {}),
    },
    timeline30d: Array.from({ length: 30 }, (_, index) => {
      const date = addCalendarDays(today, index - 29)
      return { date, ...(timelineByDay.get(date) ?? { sessions: 0, newUsers: 0 }) }
    }),
    events30d: eventCounts,
  }
}

async function getGa4Panel(nowMs = Date.now()): Promise<Ga4Panel> {
  const propertyId = Deno.env.get('GA4_PROPERTY_ID')?.trim()
  const serviceAccountJson = Deno.env.get('GA4_SERVICE_ACCOUNT_JSON')?.trim()
  if (!propertyId || !serviceAccountJson) return { status: 'not_configured', measurementId: 'G-8T30V27K6X' }
  if (ga4Cache?.propertyId === propertyId && ga4Cache.expiresAt > nowMs) return ga4Cache.value
  try {
    const value = await fetchGa4Live(propertyId, serviceAccountJson, nowMs)
    ga4Cache = { propertyId, expiresAt: nowMs + GA4_CACHE_TTL_MS, value }
    return value
  } catch (error) {
    const warning = error instanceof Error ? error.message : String(error)
    console.warn('[admin-members] GA4 indisponível', warning)
    return { status: 'error', warning: `GA4 indisponível: ${warning}` }
  }
}

function record(v: unknown): Row {
  return v && typeof v === 'object' ? v as Row : {}
}

function uuid(v: unknown): string | null {
  const value = text(v)
  return value && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
    ? value
    : null
}

function isMissingTable(error: { code?: string } | null): boolean {
  return error?.code === '42P01'
}

async function maybeRows(query: PromiseLike<{ data: unknown; error: { code?: string; message?: string } | null }>, label: string): Promise<Row[]> {
  const { data, error } = await query
  if (isMissingTable(error)) {
    console.warn(`[admin-members] ${label} table missing`)
    return []
  }
  if (error) throw new Error(`${label}: ${error.message ?? error.code ?? 'query failed'}`)
  return Array.isArray(data) ? data as Row[] : []
}

// The profiles of a set of accounts, by id. Null when the table is missing (a database without the
// migrations): then no account is said to be deleted (accountDeleted).
async function profilesByIdOf(
  query: PromiseLike<{ data: unknown; error: { code?: string; message?: string } | null }>,
  label: string,
): Promise<Map<string, Row> | null> {
  const { data, error } = await query
  if (isMissingTable(error)) {
    console.warn(`[admin-members] ${label} table missing`)
    return null
  }
  if (error) throw new Error(`${label}: ${error.message ?? error.code ?? 'query failed'}`)
  const byId = new Map<string, Row>()
  for (const profile of Array.isArray(data) ? data as Row[] : []) {
    const id = uuid(profile.id)
    if (id) byId.set(id, profile)
  }
  return byId
}

// profiles is 1:1 with auth.users (signup trigger + backfill in migration 0036), so a head-only
// count is the cheap, exact total-user metric.
async function countProfiles(admin: ProfilesClient): Promise<number> {
  const { count, error } = await admin.from('profiles').select('id', { count: 'exact', head: true })
  if (error) throw new Error(`profiles count: ${error.message ?? error.code ?? 'query failed'}`)
  return count ?? 0
}

// Only profiles with a billing trail matter to the dashboard. The shared paginator owns every
// order()+range() call, including stable id tie-breaking, and stops only on a short page.
async function listBillingProfiles(admin: ProfilesClient): Promise<Row[]> {
  return fetchAllOrderedPages(
    () => admin
      .from('profiles')
      .select(PROFILE_COLUMNS)
      .or(BILLING_PROFILE_OR_FILTER) as unknown as OrderedPageQuery<Row>,
    {
      label: 'profiles',
      order: [
        { column: 'created_at', ascending: false },
        { column: 'id', ascending: true },
      ],
    },
  )
}

async function listPendingRatingSuggestions(admin: RatingSuggestionsClient) {
  const rows = await maybeRows(
    admin
      .from('rating_suggestions')
      .select('id,user_id,pool,team,player,suggested_overall,reason,status,created_at')
      .eq('status', 'pending')
      .order('created_at', { ascending: true })
      .limit(200),
    'rating_suggestions',
  )

  return rows.map((row) => ({
    id: text(row.id) ?? '',
    user_id: text(row.user_id) ?? '',
    pool: text(row.pool) ?? '',
    team: text(row.team) ?? '',
    player: text(row.player) ?? '',
    suggested_overall: integer(row.suggested_overall),
    reason: text(row.reason) ?? '',
    status: text(row.status) ?? 'pending',
    created_at: iso(row.created_at),
  }))
}

// Emails come from one id-set RPC (migration 0038) instead of enumerating auth.users. If the RPC
// has not been applied yet, degrade to per-id lookups so the dashboard survives a deploy that
// lands before the migration.
async function lookupUserDetails(
  admin: AdminRpcClient & AuthClient,
  userIds: readonly string[],
  warnings: string[],
): Promise<Map<string, UserDetails>> {
  const users = new Map<string, UserDetails>()
  if (!userIds.length) return users

  // PostgREST caps RPC rows. Small batches preserve every requested user beyond that cap.
  for (let from = 0; from < userIds.length; from += 200) {
    const batch = userIds.slice(from, from + 200)
    const { data, error } = await admin.rpc('admin_user_emails', { user_ids: batch })
    if (error) {
      console.warn('[admin-members] admin_user_emails rpc failed', error.message ?? error.code)
      if (!warnings.includes('Consulta de emails incompleta; usando lookup individual.')) warnings.push('Consulta de emails incompleta; usando lookup individual.')
      continue
    }
    for (const raw of Array.isArray(data) ? data.map(record) : []) {
      const id = text(raw.id)
      if (!id) continue
      users.set(id, {
        id,
        email: text(raw.email),
        createdAt: iso(raw.created_at),
        lastSignInAt: iso(raw.last_sign_in_at),
      })
    }
  }
  await mapWithConcurrency(userIds.filter((id) => !users.has(id)), EMAIL_LOOKUP_CONCURRENCY, async (id) => {
    const { data: byId, error: byIdError } = await admin.auth.admin.getUserById(id)
    const user = byId?.user
    if (byIdError || !user) return null // leave this user without an email instead of failing the dashboard
    users.set(id, {
      id,
      email: user.email ?? null,
      createdAt: user.created_at ?? null,
      lastSignInAt: user.last_sign_in_at ?? null,
    })
    return null
  })
  return users
}

type KnownProvider = 'asaas' | 'stripe' | 'abacatepay' | 'woovi' | 'apple' | 'google'

function providerFor(profile: Row | undefined): KnownProvider | null {
  if (!profile) return null
  if (profile.native_store_platform === 'apple' || profile.apple_original_transaction_id || profile.apple_transaction_id) return 'apple'
  if (profile.native_store_platform === 'google' || profile.google_purchase_token || profile.google_order_id) return 'google'
  if (profile.woovi_customer_id || profile.woovi_subscription_id || profile.woovi_charge_id) return 'woovi'
  if (profile.abacatepay_customer_id || profile.abacatepay_subscription_id || profile.abacatepay_checkout_id) return 'abacatepay'
  if (profile.asaas_customer_id || profile.asaas_subscription_id || profile.asaas_checkout_id) return 'asaas'
  if (profile.stripe_customer_id) return 'stripe'
  return null
}

function knownProvider(v: unknown): KnownProvider | null {
  return v === 'asaas' || v === 'stripe' || v === 'abacatepay' || v === 'woovi' || v === 'apple' || v === 'google' ? v : null
}

async function fetchJson(url: URL, headers: HeadersInit, deadlineAt: number): Promise<{ data: Row; error?: string }> {
  const remainingMs = deadlineAt - Date.now()
  if (remainingMs <= 0) return { data: {}, error: 'deadline-exceeded' }
  try {
    const res = await fetch(url, {
      headers,
      signal: AbortSignal.timeout(Math.min(PROVIDER_TIMEOUT_MS, remainingMs)),
    })
    const data = record(await res.json().catch(() => ({})))
    if (!res.ok) return { data, error: `${res.status} ${text(data.error) ?? text(data.message) ?? 'provider-error'}` }
    return { data }
  } catch (error) {
    if (Date.now() >= deadlineAt) return { data: {}, error: 'deadline-exceeded' }
    const message = error instanceof Error ? error.message : String(error)
    return { data: {}, error: `network-error ${message}` }
  }
}

function providerSnapshotLimit(name: string): { limit: number; capped: boolean } {
  const raw = Deno.env.get(name)?.trim()
  if (!raw) return { limit: 0, capped: false }
  const parsed = Number(raw)
  if (!Number.isSafeInteger(parsed) || parsed <= 0) return { limit: 0, capped: false }
  return {
    limit: Math.min(parsed, PROVIDER_SNAPSHOT_HARD_LIMIT),
    capped: parsed > PROVIDER_SNAPSHOT_HARD_LIMIT,
  }
}

async function mapWithConcurrency<T, R>(
  values: readonly T[],
  concurrency: number,
  work: (value: T) => Promise<R>,
): Promise<R[]> {
  if (!values.length) return []
  const results = new Array<R>(values.length)
  let cursor = 0
  const worker = async () => {
    while (cursor < values.length) {
      const index = cursor++
      results[index] = await work(values[index])
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, values.length) }, () => worker()))
  return results
}

async function fetchAsaasProviderAttempts(
  profiles: Row[],
  usersById: Map<string, { email: string | null }>,
  knownAttempts: ReadonlySet<string>,
  deadlineAt: number,
) {
  const configured = providerSnapshotLimit('ASAAS_ADMIN_SNAPSHOT_LIMIT')
  const warnings: string[] = []
  if (!configured.limit) return { attempts: [] as Row[], warnings }
  if (configured.capped) warnings.push(`ASAAS_ADMIN_SNAPSHOT_LIMIT limitado ao máximo de ${PROVIDER_SNAPSHOT_HARD_LIMIT}`)

  const key = Deno.env.get('ASAAS_API_KEY')
  if (!key) {
    warnings.push('ASAAS_API_KEY ausente; snapshots Asaas indisponíveis')
    return { attempts: [] as Row[], warnings }
  }

  const candidates = profiles.filter((p) => {
    const checkoutId = text(p.asaas_checkout_id)
    return checkoutId && !knownAttempts.has(`asaas:checkout:${checkoutId}`)
  })
  const rows = candidates.slice(0, configured.limit)
  if (candidates.length > configured.limit) {
    warnings.push(`Asaas snapshots limitados a ${configured.limit}/${candidates.length}; usando histórico local no restante`)
  }

  const attempts: Row[] = []
  let rateLimited = false
  let deadlineReached = false
  const batches = await mapWithConcurrency(rows, PROVIDER_SNAPSHOT_CONCURRENCY, async (profile) => {
    const batch = { attempts: [] as Row[], warnings: [] as string[] }
    if (rateLimited || deadlineReached || Date.now() >= deadlineAt) {
      deadlineReached ||= Date.now() >= deadlineAt
      return batch
    }
    const userId = String(profile.id)
    const checkoutId = text(profile.asaas_checkout_id)
    if (!checkoutId) return batch
    const url = new URL('https://api.asaas.com/v3/payments')
    url.searchParams.set('checkoutSession', checkoutId)
    url.searchParams.set('limit', '10')
    const { data, error } = await fetchJson(url, { access_token: key }, deadlineAt)
    if (error) {
      if (error.startsWith('429 ')) {
        rateLimited = true
      } else if (error === 'deadline-exceeded') {
        deadlineReached = true
      } else {
        batch.warnings.push(`Asaas ${checkoutId}: ${error}`)
      }
      return batch
    }
    const payments = Array.isArray(data.data) ? data.data.map(record) : []
    const latest = payments[0]
    const latestStatus = latest ? asaasAttemptStatus('PAYMENT_PROVIDER_SNAPSHOT', text(latest.status) ?? undefined) : 'started'
    const paidPayment = payments.find((p) => asaasAttemptStatus('PAYMENT_PROVIDER_SNAPSHOT', text(p.status) ?? undefined) === 'approved')
    const chosen = paidPayment ?? latest
    const chosenStatus = chosen ? asaasAttemptStatus('PAYMENT_PROVIDER_SNAPSHOT', text(chosen.status) ?? undefined) : 'started'
    const active = memberStatus(profile, Date.now()) === 'active'
    const displayStatus = active && chosenStatus === 'started' ? 'approved' : chosenStatus
    batch.attempts.push({
      provider: 'asaas',
      attempt_key: `checkout:${checkoutId}`,
      user_id: userId,
      email: usersById.get(userId)?.email ?? null,
      checkout_id: checkoutId,
      payment_id: text(chosen?.id),
      customer_id: text(chosen?.customer) ?? text(profile.asaas_customer_id),
      subscription_id: text(chosen?.subscription) ?? text(profile.asaas_subscription_id),
      status: displayStatus,
      provider_status: active && latestStatus === 'started' ? 'ACTIVE_RENEWAL_PENDING' : (text(chosen?.status) ?? 'NO_PAYMENT'),
      event_type: 'PROVIDER_SNAPSHOT',
      amount: amount(chosen?.value),
      currency: 'BRL',
      updated_at: iso(chosen?.dateCreated) ?? iso(profile.created_at) ?? new Date().toISOString(),
      created_at: iso(profile.created_at),
    })
    return batch
  })
  for (const batch of batches) {
    attempts.push(...batch.attempts)
    warnings.push(...batch.warnings)
  }
  if (rateLimited) warnings.push('Asaas snapshots pausados: limite do provedor atingido; usando histórico local')
  if (deadlineReached) warnings.push('Asaas snapshots pausados: orçamento de tempo dos provedores esgotado; usando histórico local')

  return { attempts, warnings }
}

async function stripeList(path: string, key: string, deadlineAt: number): Promise<{ rows: Row[]; error?: string }> {
  const url = new URL(`https://api.stripe.com${path}`)
  const { data, error } = await fetchJson(url, { Authorization: `Bearer ${key}` }, deadlineAt)
  if (error) return { rows: [], error }
  return { rows: Array.isArray(data.data) ? data.data.map(record) : [] }
}

function latestStripeRefundAt(charge: Row): string | null {
  const refunds = record(charge.refunds)
  const rows = Array.isArray(refunds.data) ? refunds.data.map(record) : []
  return rows.map((r) => epoch(r.created)).filter((d): d is string => !!d).sort().at(-1) ?? null
}

async function fetchStripeProviderAttempts(
  profiles: Row[],
  usersById: Map<string, { email: string | null }>,
  deadlineAt: number,
) {
  const configured = providerSnapshotLimit('STRIPE_ADMIN_SNAPSHOT_LIMIT')
  const warnings: string[] = []
  if (!configured.limit) return { attempts: [] as Row[], warnings }
  if (configured.capped) warnings.push(`STRIPE_ADMIN_SNAPSHOT_LIMIT limitado ao máximo de ${PROVIDER_SNAPSHOT_HARD_LIMIT}`)

  const key = Deno.env.get('STRIPE_SECRET_KEY')
  if (!key) {
    warnings.push('STRIPE_SECRET_KEY ausente; snapshots Stripe indisponíveis')
    return { attempts: [] as Row[], warnings }
  }

  const candidates = profiles.filter((p) => text(p.stripe_customer_id))
  const rows = candidates.slice(0, configured.limit)
  if (candidates.length > configured.limit) {
    warnings.push(`Stripe snapshots limitados a ${configured.limit}/${candidates.length}; usando histórico local no restante`)
  }

  const attempts: Row[] = []
  let rateLimited = false
  let deadlineReached = false
  const batches = await mapWithConcurrency(rows, PROVIDER_SNAPSHOT_CONCURRENCY, async (profile) => {
    const batch = { attempts: [] as Row[], warnings: [] as string[] }
    if (rateLimited || deadlineReached || Date.now() >= deadlineAt) {
      deadlineReached ||= Date.now() >= deadlineAt
      return batch
    }
    const userId = String(profile.id)
    const customerId = text(profile.stripe_customer_id)
    if (!customerId) return batch
    const userEmail = usersById.get(userId)?.email ?? null

    const charges = await stripeList(`/v1/charges?customer=${encodeURIComponent(customerId)}&limit=${PROVIDER_RESULT_LIMIT}`, key, deadlineAt)
    if (charges.error?.startsWith('429 ')) {
      rateLimited = true
      return batch
    }
    if (charges.error === 'deadline-exceeded') {
      deadlineReached = true
      return batch
    }
    if (charges.error) batch.warnings.push(`Stripe charges ${customerId}: ${charges.error}`)
    for (const charge of charges.rows) {
      const refunded = charge.refunded === true
      const disputed = charge.disputed === true
      const providerStatus = refunded ? 'refunded' : disputed ? 'disputed' : text(charge.status)
      batch.attempts.push({
        provider: 'stripe',
        attempt_key: `charge:${text(charge.id) ?? crypto.randomUUID()}`,
        user_id: userId,
        email: text(record(charge.billing_details).email) ?? userEmail,
        payment_id: text(charge.id),
        customer_id: customerId,
        status: stripeAttemptStatus(refunded ? 'charge.refunded' : 'charge.snapshot', providerStatus ?? undefined),
        provider_status: providerStatus,
        event_type: 'PROVIDER_SNAPSHOT',
        amount: amount(charge.amount, 100),
        currency: text(charge.currency)?.toUpperCase() ?? null,
        error: text(charge.failure_message) ?? text(charge.failure_code),
        plan: 'card',
        updated_at: latestStripeRefundAt(charge) ?? epoch(charge.created),
        created_at: epoch(charge.created),
      })
    }

    if (rateLimited || deadlineReached) return batch
    const intents = await stripeList(`/v1/payment_intents?customer=${encodeURIComponent(customerId)}&limit=${PROVIDER_RESULT_LIMIT}`, key, deadlineAt)
    if (intents.error?.startsWith('429 ')) {
      rateLimited = true
      return batch
    }
    if (intents.error === 'deadline-exceeded') {
      deadlineReached = true
      return batch
    }
    if (intents.error) batch.warnings.push(`Stripe payment_intents ${customerId}: ${intents.error}`)
    for (const intent of intents.rows) {
      const latestCharge = text(intent.latest_charge)
      if (text(intent.status) === 'succeeded' && latestCharge) continue
      batch.attempts.push({
        provider: 'stripe',
        attempt_key: `payment_intent:${text(intent.id) ?? crypto.randomUUID()}`,
        user_id: userId,
        email: text(intent.receipt_email) ?? userEmail,
        payment_id: text(intent.id),
        customer_id: customerId,
        status: stripeAttemptStatus('payment_intent.snapshot', text(intent.status) ?? undefined),
        provider_status: text(intent.status),
        event_type: 'PROVIDER_SNAPSHOT',
        amount: amount(intent.amount, 100),
        currency: text(intent.currency)?.toUpperCase() ?? null,
        plan: 'card',
        updated_at: epoch(intent.created),
        created_at: epoch(intent.created),
      })
    }
    return batch
  })
  for (const batch of batches) {
    attempts.push(...batch.attempts)
    warnings.push(...batch.warnings)
  }
  if (rateLimited) warnings.push('Stripe snapshots pausados: limite do provedor atingido; usando histórico local')
  if (deadlineReached) warnings.push('Stripe snapshots pausados: orçamento de tempo dos provedores esgotado; usando histórico local')

  return { attempts, warnings }
}

async function listChatBans(adminClient: unknown) {
  const now = Date.now()
  const nowIso = new Date(now).toISOString()
  const bansAdmin = adminClient as ChatBansClient
  const { data, error } = await bansAdmin
    .from('multiplayer_chat_bans')
    .select('auth_user_id,banned_until,reason,created_at,created_by')
    .or(`banned_until.is.null,banned_until.gt.${nowIso}`)
    .order('created_at', { ascending: false })
  if (error) throw new Error(error.message ?? 'chat-bans-query-failed')

  const bans = Array.isArray(data) ? data.map(record) : []
  const authUserIds = [...new Set(bans.map((ban) => uuid(ban.auth_user_id)).filter((id): id is string => !!id))]
  let profilesById: Map<string, Row> | null = new Map<string, Row>()
  if (authUserIds.length) {
    const profilesAdmin = adminClient as ChatBanProfilesClient
    profilesById = await profilesByIdOf(
      profilesAdmin
        .from('profiles')
        .select('id,display_name,paid,paid_until,patron_until,renews_at')
        .in('id', authUserIds),
      'profiles',
    )
  }

  const usersById = await lookupUserDetails(
    adminClient as AdminRpcClient & AuthClient,
    authUserIds,
    [],
  )
  return {
    bans: bans.map((ban) => {
      const authUserId = uuid(ban.auth_user_id) ?? ''
      const profile = profilesById?.get(authUserId)
      const membership = membershipOf(profile, now)
      return {
        auth_user_id: authUserId,
        display_name: text(profile?.display_name),
        account_deleted: accountDeleted(authUserId, profilesById),
        email: usersById.get(authUserId)?.email ?? null,
        is_member: membership.active,
        is_patron: membership.patron,
        membership_tier: membership.tier,
        banned_until: iso(ban.banned_until),
        reason: text(ban.reason),
        created_at: iso(ban.created_at),
        created_by: text(ban.created_by),
      }
    }),
  }
}

async function listChatReports(adminClient: unknown, body: Row) {
  const admin = adminClient as ChatReportsClient
  const requestedStatus = text(body.status)
  if (requestedStatus && requestedStatus !== 'open' && requestedStatus !== 'resolved') {
    throw new Error('invalid-report-status')
  }
  const requestedLimit = integer(body.limit) || 50
  const limit = Math.min(100, Math.max(1, requestedLimit))
  const offset = Math.max(0, integer(body.offset))
  let query = admin
    .from('multiplayer_chat_reports')
    .select('id,created_at,reporter_auth_user_id,reporter_name,room_id,room_code,message_id,author_auth_user_id,author_player_id,author_name,body,message_created_at,context,reason,reason_detail,status,resolved_at', { count: 'exact' })
    .order('created_at', { ascending: false })
    .range(offset, offset + limit - 1)
  if (requestedStatus) query = query.eq('status', requestedStatus)
  const { data, error, count } = await query
  if (error) throw new Error(error.message)
  const reports = Array.isArray(data) ? data.map(record) : []
  const authorIds = [...new Set(reports.map((report) => uuid(report.author_auth_user_id)).filter((id): id is string => !!id))]
  const bannedUntilByAuthor = new Map<string, string | null>()
  let profilesByAuthor: Map<string, Row> | null = new Map<string, Row>()
  if (authorIds.length) {
    const bansAdmin = adminClient as ChatBansClient
    const profilesAdmin = adminClient as ChatBanProfilesClient
    const [{ data: bans, error: bansError }, profiles] = await Promise.all([
      bansAdmin
        .from('multiplayer_chat_bans')
        .select('auth_user_id,banned_until')
        .in('auth_user_id', authorIds),
      profilesByIdOf(
        profilesAdmin
          .from('profiles')
          .select('id,display_name,paid,paid_until,patron_until')
          .in('id', authorIds),
        'report author profiles',
      ),
    ])
    profilesByAuthor = profiles
    if (bansError) {
      console.warn('admin-members chat ban lookup failed', bansError.message)
    } else {
      const now = Date.now()
      for (const value of Array.isArray(bans) ? bans : []) {
        const ban = record(value)
        const authUserId = uuid(ban.auth_user_id)
        if (!authUserId) continue
        if (ban.banned_until === null) {
          bannedUntilByAuthor.set(authUserId, null)
          continue
        }
        const bannedUntil = text(ban.banned_until)
        if (bannedUntil && Date.parse(bannedUntil) > now) bannedUntilByAuthor.set(authUserId, bannedUntil)
      }
    }
  }
  return {
    reports: reports.map((report) => {
      const authorId = uuid(report.author_auth_user_id)
      if (!authorId) return { ...report, membership_tier: 'free' }
      const profile = profilesByAuthor?.get(authorId)
      const membership = membershipOf(profile)
      return {
        ...report,
        author_display_name: text(profile?.display_name),
        // The reset of the name answers profile-not-found for it: the dashboard says so up front.
        author_account_deleted: accountDeleted(authorId, profilesByAuthor),
        membership_tier: membership.tier,
        ...(bannedUntilByAuthor.has(authorId)
          ? { author_banned_until: bannedUntilByAuthor.get(authorId) ?? null }
          : {}),
      }
    }),
    total: count ?? 0,
    limit,
    offset,
  }
}

async function resolveChatReport(adminClient: unknown, body: Row) {
  const admin = adminClient as ChatReportsClient
  const reportId = uuid(body.report_id)
  if (!reportId) throw new Error('invalid-report-id')
  const { data, error } = await admin
    .from('multiplayer_chat_reports')
    .select('author_auth_user_id,status')
    .eq('id', reportId)
    .maybeSingle()
  if (error) throw new Error(error.message)
  if (!data) throw new Error('chat-report-not-found')
  const report = record(data)
  const authorAuthUserId = uuid(report.author_auth_user_id)
  const resolution = await resolveOpenChatReports(
    admin,
    authorAuthUserId ? { authorAuthUserId } : { reportId },
    reportId,
  )
  return resolution
}

async function chatBanUser(
  admin: unknown,
  body: Row,
  createdBy: string,
) {
  const authUserId = uuid(body.auth_user_id)
  if (!authUserId) throw new Error('invalid-chat-ban-target')
  const reportId = body.report_id === undefined ? null : uuid(body.report_id)
  if (body.report_id !== undefined && !reportId) throw new Error('invalid-report-id')
  const result = await updateChatBan(admin, {
    authUserId,
    banHours: body.ban_hours,
    banPermanent: body.ban_permanent,
    unban: body.unban,
    reason: body.reason,
    createdBy,
  })
  const resolution = await resolveOpenChatReports(admin, { authorAuthUserId: authUserId }, reportId ?? undefined)
  return { ...result, ...resolution }
}

// The club name reset of the dashboard (migration 0234): the free texts of the club (name, initials,
// stadium) go back to empty and moderation_name_resets keeps who did it and what they were.
async function resetClubName(admin: unknown, body: Row, actorId: string, adminEmail: string) {
  const userId = uuid(body.auth_user_id)
  if (!userId) throw new Error('invalid-reset-name-target')
  const result = await applyModerationNameReset(admin, {
    actorUserId: actorId,
    actorIsAdmin: true,
    adminEmail,
    kind: 'club_name',
    targetUserId: userId,
  })
  return { auth_user_id: userId, changed: result.changed }
}

// The name reset of the dashboard goes through the same audited function as the club reset (0234), so
// moderation_name_resets lists it next to the resets made in a room. admin_reset_display_name still
// renames every stored copy and writes display_name_resets.
async function resetDisplayName(admin: unknown, body: Row, actorId: string, adminEmail: string) {
  const userId = uuid(body.auth_user_id)
  if (!userId) throw new Error('invalid-display-name-reset-target')
  const result = await applyModerationNameReset(admin, {
    actorUserId: actorId,
    actorIsAdmin: true,
    adminEmail,
    kind: 'display_name',
    targetUserId: userId,
  }).catch((error: unknown) => {
    // In the panel, the UUID is already validated and there is no room seat to resolve.
    // This RPC error means the profile disappeared; keep the dashboard's original error code.
    if (error instanceof Error && error.message === 'invalid-reset-name-target') {
      throw new Error('profile-not-found')
    }
    throw error
  })
  if (!result.display_name) throw new Error('display-name-reset-failed')
  return { auth_user_id: userId, display_name: result.display_name }
}

// The promo window and quota live in SQL. The dashboard only opens or closes a window.
async function listMembershipPromos(admin: unknown): Promise<Row> {
  const { data, error } = await (admin as {
    rpc: (name: string, args?: Row) => Promise<QueryResult>
  }).rpc('membership_promo_status')
  if (error) throw new Error(error.message ?? 'membership-promo-read-failed')
  return { promos: Array.isArray(data) ? data : [] }
}

async function setMembershipPromo(admin: unknown, body: Row): Promise<Row> {
  const key = text(body.key)
  if (!key) throw new Error('invalid-promo-key')
  const startsAt = text(body.starts_at) ?? null
  const endsAt = text(body.ends_at) ?? null
  for (const value of [startsAt, endsAt]) {
    if (value && !Number.isFinite(Date.parse(value))) throw new Error('invalid-promo-window')
  }
  const { data, error } = await (admin as {
    rpc: (name: string, args?: Row) => Promise<QueryResult>
  }).rpc('open_membership_promo', { p_key: key, p_starts_at: startsAt, p_ends_at: endsAt })
  if (error) throw new Error(error.message ?? 'membership-promo-write-failed')
  if (data !== true) throw new Error('promo-not-found')
  return await listMembershipPromos(admin)
}

type ReferralSingle = { single: () => Promise<QueryResult> }
type ReferralTable = {
  select: (columns: string) => unknown
  insert: (row: Row) => { select: (columns: string) => ReferralSingle }
  update: (row: Row) => { eq: (column: string, value: string) => { select: (columns: string) => ReferralSingle } }
}
type ReferralAdminClient = { from: (table: string) => ReferralTable; rpc: (name: string, args: Row) => Promise<QueryResult> }
async function listReferrals(adminClient: unknown) {
  const admin = adminClient as ReferralAdminClient
  const [codes, attributions, purchases, payouts] = await Promise.all([
    fetchAllOrderedPages(() => admin.from('referral_codes').select('*') as unknown as OrderedPageQuery<Row>,
      { label: 'referral_codes', order: [{ column: 'created_at', ascending: false }, { column: 'id', ascending: true }] }),
    fetchAllOrderedPages(() => admin.from('referral_attributions').select('*') as unknown as OrderedPageQuery<Row>,
      { label: 'referral_attributions', order: [{ column: 'attributed_at', ascending: false }, { column: 'user_id', ascending: true }] }),
    fetchAllOrderedPages(() => admin.from('referral_first_purchases').select('*') as unknown as OrderedPageQuery<Row>,
      { label: 'referral_first_purchases', order: [{ column: 'purchased_at', ascending: false }, { column: 'user_id', ascending: true }] }),
    fetchAllOrderedPages(() => admin.from('referral_payouts').select('*') as unknown as OrderedPageQuery<Row>,
      { label: 'referral_payouts', order: [{ column: 'paid_at', ascending: false }, { column: 'id', ascending: true }] }),
  ])
  return { codes, attributions, purchases, payouts }
}

async function createReferralCode(adminClient: unknown, body: Row) {
  const admin = adminClient as ReferralAdminClient
  const code = (text(body.code) ?? `REF${crypto.randomUUID().replaceAll('-', '').slice(0, 10)}`).toUpperCase()
  const name = text(body.influencer_name)
  const email = text(body.influencer_email)?.toLowerCase() ?? null
  if (!/^[A-Z0-9][A-Z0-9-]{3,23}$/.test(code) || !name || name.length > 120 ||
      !email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
    throw new Error('invalid-referral-code')
  }
  const { data, error } = await admin.from('referral_codes').insert({ code, influencer_name: name, influencer_email: email }).select('*').single()
  if (error) throw new Error(error.code === '23505' ? 'referral-code-exists' : error.message)
  return { code: data }
}

async function setReferralCodeActive(adminClient: unknown, body: Row) {
  const admin = adminClient as ReferralAdminClient
  const id = text(body.code_id)
  if (!id || typeof body.active !== 'boolean') throw new Error('invalid-referral-code')
  const { data, error } = await admin.from('referral_codes').update({ active: body.active }).eq('id', id).select('*').single()
  if (error) throw new Error(error.message)
  return { code: data }
}

async function recordReferralPayout(adminClient: unknown, body: Row, adminEmail: string) {
  const admin = adminClient as ReferralAdminClient
  const amount = Number(body.amount)
  const currency = text(body.currency)?.toUpperCase()
  const reference = text(body.external_reference)
  const paidAt = text(body.paid_at)
  if (!text(body.code_id) || !currency || !/^[A-Z]{3}$/.test(currency) ||
      !Number.isFinite(amount) || amount <= 0 || Math.round(amount * 100) / 100 !== amount ||
      !reference || !paidAt || !Number.isFinite(Date.parse(paidAt))) throw new Error('invalid-payout')
  const { data, error } = await admin.rpc('referral_record_payout', {
    p_code_id: body.code_id, p_currency: currency, p_amount: amount,
    p_external_reference: reference, p_note: text(body.note), p_paid_at: paidAt, p_recorded_by: adminEmail,
  })
  if (error) throw new Error(error.message)
  return { payout_id: data }
}

Deno.serve(withSentry('admin-members', async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  try {
    const allowedEmail = Deno.env.get('ADMIN_EMAIL') ?? DEFAULT_ADMIN_EMAIL
    const supa = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_ANON_KEY')!,
      { global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } } },
    )
    const { data: { user } } = await supa.auth.getUser()
    if (!user?.email) return json({ error: 'unauthorized' }, 401)
    if (!isAdminEmail(user.email, allowedEmail)) return json({ error: 'forbidden' }, 403)

    const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)
    const body = record(await req.json().catch(() => ({})))
    const action = text(body.action)
    if (action === 'list_chat_bans') return json({ ok: true, ...await listChatBans(admin) })
    if (action === 'list_chat_moderation_log') return json({ ok: true, ...await listChatModerationLog(admin) })
    if (action === 'list_chat_reports') return json({ ok: true, ...await listChatReports(admin, body) })
    if (action === 'resolve_chat_report') return json({ ok: true, ...await resolveChatReport(admin, body) })
    if (action === 'chat_ban_user') return json({ ok: true, ...await chatBanUser(admin, body, user.email) })
    if (action === 'reset_display_name') return json({ ok: true, ...await resetDisplayName(admin, body, user.id, allowedEmail) })
    if (action === 'reset_club_name') return json({ ok: true, ...await resetClubName(admin, body, user.id, allowedEmail) })
    if (action === 'list_name_resets') return json({ ok: true, ...await listModerationNameResets(admin) })
    if (action === 'find_name_reset_users') return json({ ok: true, users: await findModerationUsers(admin, body.query) })
    if (action === 'list_membership_promos') return json({ ok: true, ...await listMembershipPromos(admin) })
    if (action === 'set_membership_promo') return json({ ok: true, ...await setMembershipPromo(admin, body) })
    if (action === 'list_referrals') return json({ ok: true, ...await listReferrals(admin) })
    if (action === 'create_referral_code') return json({ ok: true, ...await createReferralCode(admin, body) })
    if (action === 'set_referral_code_active') return json({ ok: true, ...await setReferralCodeActive(admin, body) })
    if (action === 'record_referral_payout') return json({ ok: true, ...await recordReferralPayout(admin, body, user.email) })
    const filters = analyticsFilters(body)
    const now = Date.now()
    const [profilesTotal, billingProfiles, storedAttempts, webhookEvents, checkoutSessions, pendingRatingSuggestions, ctaEvents, ga4, deletedHistory] = await Promise.all([
      countProfiles(admin),
      listBillingProfiles(admin),
      fetchAllOrderedPages(
        () => admin.from('billing_attempts').select('*') as unknown as OrderedPageQuery<Row>,
        {
          label: 'billing_attempts',
          order: [
            { column: 'updated_at', ascending: false },
            { column: 'provider', ascending: true },
            { column: 'attempt_key', ascending: true },
          ],
          allowMissingTable: true,
        },
      ),
      fetchAllOrderedPages(
        () => admin.from('billing_webhook_events').select('*') as unknown as OrderedPageQuery<Row>,
        {
          label: 'billing_webhook_events',
          order: [
            { column: 'created_at', ascending: false },
            { column: 'provider', ascending: true },
            { column: 'grant_key', ascending: true },
          ],
          allowMissingTable: true,
        },
      ),
      fetchAllOrderedPages(
        () => admin.from('asaas_checkout_sessions').select('*') as unknown as OrderedPageQuery<Row>,
        {
          label: 'asaas_checkout_sessions',
          order: [
            { column: 'created_at', ascending: false },
            { column: 'checkout_id', ascending: true },
          ],
          allowMissingTable: true,
        },
      ),
      listPendingRatingSuggestions(admin as unknown as RatingSuggestionsClient),
      fetchAllOrderedPages(
        () => admin.from('membership_cta_events').select('id,user_id,source,created_at') as unknown as OrderedPageQuery<Row>,
        {
          label: 'membership_cta_events',
          order: [
            { column: 'created_at', ascending: false },
            { column: 'id', ascending: true },
          ],
        },
      ),
      getGa4Panel(now),
      fetchAllOrderedPages(
        () => admin.from('billing_deleted_payment_history').select('id,attempts,grants') as unknown as OrderedPageQuery<DeletedPaymentHistory>,
        { label: 'billing_deleted_payment_history', order: [{ column: 'id', ascending: true }] },
      ),
    ])
    const warnings: string[] = []
    // App Review and TestFlight purchases move no money. Their rows, and the accounts that have only
    // those rows, stay out of every number below.
    const sandboxOnlyUserIds = storeSandboxOnlyUserIds(billingProfiles, storedAttempts, [...webhookEvents, ...checkoutSessions])
    if (sandboxOnlyUserIds.size) {
      warnings.push(`Contas só com compra de teste da App Store (sandbox), fora dos números: ${sandboxOnlyUserIds.size}.`)
    }
    const profiles = billingProfiles.filter((p) => !sandboxOnlyUserIds.has(String(p.id)))
    const attemptsRaw = storedAttempts.filter((row) => !isStoreSandboxAttempt(row))
    // Resolve emails only for the ids the dashboard can surface: billing-relevant profiles plus
    // anyone who left a payment trail in the bounded local audit tables. Attempts matched later via
    // provider-id maps always resolve to profile ids, which are already in this set.
    const lookupIds = new Set<string>(profiles.map((p) => String(p.id)))
    for (const row of [...attemptsRaw, ...webhookEvents, ...checkoutSessions]) {
      const rowUserId = text(row.user_id)
      if (rowUserId) lookupIds.add(rowUserId)
    }
    const usersById = await lookupUserDetails(admin, [...lookupIds], warnings)
    const profilesById = new Map(profiles.map((p) => [String(p.id), p]))
    const userIdByAsaasCheckout = new Map<string, string>()
    const userIdByAsaasCustomer = new Map<string, string>()
    const userIdByAsaasSubscription = new Map<string, string>()
    const userIdByAbacatepayCheckout = new Map<string, string>()
    const userIdByAbacatepayCustomer = new Map<string, string>()
    const userIdByAbacatepaySubscription = new Map<string, string>()
    const userIdByWooviCustomer = new Map<string, string>()
    const userIdByWooviSubscription = new Map<string, string>()
    const userIdByWooviCharge = new Map<string, string>()
    const userIdByStripeCustomer = new Map<string, string>()
    const userIdByAppleOriginal = new Map<string, string>()
    const userIdByAppleTransaction = new Map<string, string>()
    const userIdByGooglePurchaseToken = new Map<string, string>()
    const userIdByGoogleOrder = new Map<string, string>()
    for (const p of profiles) {
      const userId = String(p.id)
      const asaasCheckout = text(p.asaas_checkout_id)
      const asaasCustomer = text(p.asaas_customer_id)
      const asaasSubscription = text(p.asaas_subscription_id)
      const abacatepayCheckout = text(p.abacatepay_checkout_id)
      const abacatepayCustomer = text(p.abacatepay_customer_id)
      const abacatepaySubscription = text(p.abacatepay_subscription_id)
      const wooviCustomer = text(p.woovi_customer_id)
      const wooviSubscription = text(p.woovi_subscription_id)
      const wooviCharge = text(p.woovi_charge_id)
      const stripeCustomer = text(p.stripe_customer_id)
      const appleOriginal = text(p.apple_original_transaction_id)
      const appleTransaction = text(p.apple_transaction_id)
      const googlePurchaseToken = text(p.google_purchase_token)
      const googleOrder = text(p.google_order_id)
      if (asaasCheckout) userIdByAsaasCheckout.set(asaasCheckout, userId)
      if (asaasCustomer) userIdByAsaasCustomer.set(asaasCustomer, userId)
      if (asaasSubscription) userIdByAsaasSubscription.set(asaasSubscription, userId)
      if (abacatepayCheckout) userIdByAbacatepayCheckout.set(abacatepayCheckout, userId)
      if (abacatepayCustomer) userIdByAbacatepayCustomer.set(abacatepayCustomer, userId)
      if (abacatepaySubscription) userIdByAbacatepaySubscription.set(abacatepaySubscription, userId)
      if (wooviCustomer) userIdByWooviCustomer.set(wooviCustomer, userId)
      if (wooviSubscription) userIdByWooviSubscription.set(wooviSubscription, userId)
      if (wooviCharge) userIdByWooviCharge.set(wooviCharge, userId)
      if (stripeCustomer) userIdByStripeCustomer.set(stripeCustomer, userId)
      if (appleOriginal) userIdByAppleOriginal.set(appleOriginal, userId)
      if (appleTransaction) userIdByAppleTransaction.set(appleTransaction, userId)
      if (googlePurchaseToken) userIdByGooglePurchaseToken.set(googlePurchaseToken, userId)
      if (googleOrder) userIdByGoogleOrder.set(googleOrder, userId)
    }
    const attempts = new Map<string, Row>()

    for (const row of attemptsRaw) {
      const provider = text(row.provider) ?? 'unknown'
      const key = text(row.attempt_key) ?? `${text(row.event_id) ?? crypto.randomUUID()}`
      attempts.set(`${provider}:${key}`, row)
    }

    // A checkout session with no payment event is the clearest "tried but did not finish" signal.
    for (const s of checkoutSessions) {
      const checkoutId = text(s.checkout_id)
      if (!checkoutId) continue
      const mapKey = `asaas:checkout:${checkoutId}`
      if (!attempts.has(mapKey)) {
        attempts.set(mapKey, {
          provider: 'asaas',
          attempt_key: `checkout:${checkoutId}`,
          user_id: s.user_id,
          checkout_id: checkoutId,
          status: 'started',
          provider_status: 'CHECKOUT_CREATED',
          updated_at: s.created_at,
          created_at: s.created_at,
        })
      }
    }

    // Business metrics intentionally use only durable first-party rows. Optional provider
    // snapshots may enrich the operational table below, but never alter revenue/retention KPIs.
    const firstPartyAttempts = new Map(attempts)

    const providerDeadlineAt = Date.now() + PROVIDER_SNAPSHOT_DEADLINE_MS
    const asaasProvider = await fetchAsaasProviderAttempts(profiles, usersById, new Set(attempts.keys()), providerDeadlineAt)
    warnings.push(...asaasProvider.warnings)
    for (const row of asaasProvider.attempts) {
      const provider = text(row.provider) ?? 'unknown'
      const key = text(row.attempt_key) ?? `${text(row.event_id) ?? crypto.randomUUID()}`
      attempts.set(`${provider}:${key}`, row)
    }

    // Before billing_attempts/asaas_checkout_sessions existed, the only durable trail for abandoned
    // Asaas checkouts was profiles.asaas_checkout_id.
    for (const p of profiles) {
      const userId = String(p.id)
      const checkoutId = text(p.asaas_checkout_id)
      if (checkoutId && !attempts.has(`asaas:checkout:${checkoutId}`)) {
        attempts.set(`asaas:checkout:${checkoutId}`, {
          provider: 'asaas',
          attempt_key: `checkout:${checkoutId}`,
          user_id: userId,
          checkout_id: checkoutId,
          status: 'started',
          provider_status: 'PROFILE_CHECKOUT_LEGACY',
          updated_at: p.created_at,
          created_at: p.created_at,
        })
      }

      const stripeCustomer = text(p.stripe_customer_id)
      if (stripeCustomer && memberStatus(p, now) !== 'active' && !attempts.has(`stripe:customer:${stripeCustomer}`)) {
        attempts.set(`stripe:customer:${stripeCustomer}`, {
          provider: 'stripe',
          attempt_key: `customer:${stripeCustomer}`,
          user_id: userId,
          customer_id: stripeCustomer,
          status: 'canceled',
          provider_status: 'PROFILE_UNPAID_LEGACY',
          updated_at: p.created_at,
          created_at: p.created_at,
        })
      }
    }

    const stripeProvider = await fetchStripeProviderAttempts(profiles, usersById, providerDeadlineAt)
    warnings.push(...stripeProvider.warnings)
    for (const row of stripeProvider.attempts) {
      const provider = text(row.provider) ?? 'unknown'
      const key = text(row.attempt_key) ?? `${text(row.event_id) ?? crypto.randomUUID()}`
      attempts.set(`${provider}:${key}`, row)
    }

    const userIdForAttempt = (a: Row) => {
      const explicit = text(a.user_id)
      if (explicit) return explicit
      const provider = text(a.provider)
      if (provider === 'asaas') {
        const checkout = text(a.checkout_id)
        const customer = text(a.customer_id)
        const subscription = text(a.subscription_id)
        return (checkout && userIdByAsaasCheckout.get(checkout)) ||
          (subscription && userIdByAsaasSubscription.get(subscription)) ||
          (customer && userIdByAsaasCustomer.get(customer)) ||
          null
      }
      if (provider === 'stripe') {
        const customer = text(a.customer_id)
        return (customer && userIdByStripeCustomer.get(customer)) || null
      }
      if (provider === 'abacatepay') {
        const checkout = text(a.checkout_id)
        const customer = text(a.customer_id)
        const subscription = text(a.subscription_id)
        return (checkout && userIdByAbacatepayCheckout.get(checkout)) ||
          (subscription && userIdByAbacatepaySubscription.get(subscription)) ||
          (customer && userIdByAbacatepayCustomer.get(customer)) ||
          null
      }
      if (provider === 'woovi') {
        const customer = text(a.customer_id)
        const subscription = text(a.subscription_id)
        const charge = text(a.payment_id)
        return (subscription && userIdByWooviSubscription.get(subscription)) ||
          (charge && userIdByWooviCharge.get(charge)) ||
          (customer && userIdByWooviCustomer.get(customer)) ||
          null
      }
      if (provider === 'apple') {
        const original = text(a.subscription_id)
        const transaction = text(a.payment_id)
        return (original && userIdByAppleOriginal.get(original)) ||
          (transaction && userIdByAppleTransaction.get(transaction)) ||
          null
      }
      if (provider === 'google') {
        const token = text(a.subscription_id)
        const order = text(a.payment_id)
        return (token && userIdByGooglePurchaseToken.get(token)) ||
          (order && userIdByGoogleOrder.get(order)) ||
          null
      }
      return null
    }

    const normalizeAttempts = (rows: Iterable<Row>) => [...rows].map((a) => {
      const userId = userIdForAttempt(a)
      const user = userId ? usersById.get(userId) : undefined
      return {
        provider: text(a.provider) ?? 'unknown',
        attemptKey: text(a.attempt_key) ?? '',
        userId,
        email: text(a.email) ?? user?.email ?? null,
        checkoutId: text(a.checkout_id),
        paymentId: text(a.payment_id),
        customerId: text(a.customer_id),
        subscriptionId: text(a.subscription_id),
        plan: text(a.plan),
        status: text(a.status) ?? 'started',
        providerStatus: text(a.provider_status),
        eventId: text(a.event_id),
        eventType: text(a.event_type),
        amount: typeof a.amount === 'number' ? a.amount : null,
        currency: text(a.currency),
        error: text(a.error),
        createdAt: iso(a.created_at),
        updatedAt: iso(a.updated_at) ?? iso(a.created_at),
      }
    }).sort((a, b) => (new Date(b.updatedAt ?? 0).getTime() - new Date(a.updatedAt ?? 0).getTime()))
    const baseAttemptList = normalizeAttempts(attempts.values())
    const firstPartyAttemptList = normalizeAttempts(firstPartyAttempts.values())
    const paymentGrants = webhookEvents.map((event) => ({
      provider: text(event.provider), grantKey: text(event.grant_key),
      eventId: text(event.event_id), eventType: text(event.event_type),
      userId: text(event.user_id), createdAt: iso(event.created_at),
    }))
    // All payment totals and tables use the same durable evidence. Provider snapshots remain diagnostic.
    const successfulPayments = sequenceSuccessfulPayments(firstPartyAttemptList, paymentGrants)
    const deletedPayments = sequenceDeletedPayments(deletedHistory)
    const financialPayments = [...successfulPayments, ...deletedPayments]
    const firstPartyPayments = successfulPayments
    const successfulByAttempt = new Map(successfulPayments.map((payment) => [
      `${payment.provider}:${payment.attemptKey}`,
      payment,
    ]))
    const attemptList = baseAttemptList.map((attempt) => {
      const payment = successfulByAttempt.get(`${attempt.provider}:${attempt.attemptKey}`)
      return {
        ...attempt,
        method: paymentMethodFor(attempt.provider, text(attempt.plan)),
        paymentSequence: payment?.paymentSequence ?? null,
        paymentAt: payment?.paymentAt ?? null,
      }
    })

    // The member universe is now "billing-relevant profiles plus anyone who attempted a payment";
    // free signups without a billing trail are counted in summary.users but not listed.
    const allUserIds = new Set<string>([
      ...profiles.map((p) => String(p.id)),
      ...attemptList.map((a) => a.userId).filter((id): id is string => !!id),
      ...successfulPayments.map((payment) => payment.userId),
    ])
    const attemptsByUser = new Map<string, typeof attemptList>()
    for (const attempt of attemptList) {
      if (!attempt.userId) continue
      const rows = attemptsByUser.get(attempt.userId) ?? []
      rows.push(attempt)
      attemptsByUser.set(attempt.userId, rows)
    }
    const paymentsByUser = new Map<string, typeof successfulPayments>()
    for (const payment of successfulPayments) {
      const rows = paymentsByUser.get(payment.userId) ?? []
      rows.push(payment)
      paymentsByUser.set(payment.userId, rows)
    }

    const members = [...allUserIds].map((id) => {
      const user = usersById.get(id)
      const profile = profilesById.get(id)
      const userAttempts = attemptsByUser.get(id) ?? []
      const status = effectiveMemberStatus(profile, userAttempts, now)
      const provider = knownProvider(paymentsByUser.get(id)?.[0]?.provider) ?? providerFor(profile)
      const attemptSummary = summarizeMemberAttempts(status, userAttempts)
      return {
        id,
        email: user?.email ?? null,
        createdAt: user?.createdAt ?? iso(profile?.created_at),
        lastSignInAt: user?.lastSignInAt ?? null,
        memberStatus: status,
        paid: status === 'active',
        billingPaid: profile?.paid === true,
        provider,
        renewsAt: iso(profile?.renews_at),
        paidUntil: iso(profile?.paid_until),
        patronUntil: iso(profile?.patron_until),
        tier: membershipOf(profile).tier,
        lifetimeMember: membershipOf(profile).lifetimeMember,
        lifetimePatron: membershipOf(profile).lifetimePatron,
        asaasCanceled: !!profile?.asaas_canceled || !!profile?.abacatepay_canceled,
        wooviCanceled: !!profile?.woovi_canceled,
        stripeCustomerId: text(profile?.stripe_customer_id),
        asaasCustomerId: text(profile?.asaas_customer_id),
        asaasSubscriptionId: text(profile?.asaas_subscription_id),
        asaasCheckoutId: text(profile?.asaas_checkout_id),
        wooviCustomerId: text(profile?.woovi_customer_id),
        wooviSubscriptionId: text(profile?.woovi_subscription_id),
        wooviChargeId: text(profile?.woovi_charge_id),
        nativeStorePlatform: text(profile?.native_store_platform),
        nativeProductId: text(profile?.native_subscription_product_id),
        appleOriginalTransactionId: text(profile?.apple_original_transaction_id),
        googleOrderId: text(profile?.google_order_id),
        attempts: userAttempts.length,
        paymentHistory: paymentsByUser.get(id) ?? [],
        ...attemptSummary,
        approvedPayments: paymentsByUser.get(id)?.length ?? 0,
      }
    }).sort(compareAdminMembers)

    const activeMembers = members.filter((m) => m.memberStatus === 'active')
    const attemptedNotPaid = members.filter((m) => hasAsaasUnconvertedAttempt(m.memberStatus, attemptsByUser.get(m.id) ?? []))
    const revenueSummary = summarizeAdminRevenue(members, successfulPayments, now)
    const approvedPayments = financialPayments.length
    const rejectedPayments = attemptList.filter((a) => a.status === 'rejected' || a.status === 'error' || a.status === 'canceled').length
    const pendingAttempts = attemptList.filter((a) => a.status === 'started').length
    const analyticsHeadline = adminAnalyticsHeadline(members, successfulPayments, now)
    const entriesPerDay = bucketFirstPaymentsBySaoPauloDay(successfulPayments, filters.from, filters.to)
    const paymentsPerDay = bucketPaymentsBySaoPauloDay(financialPayments, filters.from, filters.to)
    const renewalProjection = buildRenewalProjection(members, successfulPayments, now, 30)
    const filteredMembers = filterAnalyticsMembers(members, filters.filterBy, filters.from, filters.to)
    const checkouts = adminCheckoutAttempts(firstPartyAttemptList, successfulPayments)
    const business = buildAdminBusinessMetrics(
      members,
      firstPartyPayments,
      checkouts,
      ctaEvents.map((event) => ({ createdAt: iso(event.created_at) })),
      now,
      deletedPayments,
    )
    const unknownAmounts = financialPayments.filter((payment) => payment.amount == null || !payment.currency).length
    const uncertainDates = financialPayments.filter((payment) => payment.paymentDateSource === 'updated').length
    if (unknownAmounts) warnings.push(`${unknownAmounts} cobranças sem valor ou moeda registrados não entram na receita.`)
    if (uncertainDates) warnings.push(`${uncertainDates} cobranças sem data de aprovação preservada usam a última atualização disponível.`)
    if (business.cycleDistribution.unsequenced) warnings.push(`${business.cycleDistribution.unsequenced} membros ativos não têm cobrança no histórico disponível.`)

    return json({
      responseVersion: 2,
      generatedAt: new Date().toISOString(),
      warnings,
      summary: {
        users: profilesTotal,
        profiles: profiles.length,
        activeMembers: activeMembers.length,
        expiredMembers: members.filter((m) => m.memberStatus === 'expired').length,
        attemptedNotPaid: attemptedNotPaid.length,
        newMembersPerDay: revenueSummary.newMembersPerDay,
        currentRevenueBrl: revenueSummary.currentRevenueBrl,
        projectedRevenueBrl: revenueSummary.projectedRevenueBrl,
        newMembersWindowDays: revenueSummary.newMembersWindowDays,
        approvedPayments,
        rejectedPayments,
        pendingAttempts,
      },
      activeMembers,
      members,
      attemptedNotPaid,
      attempts: attemptList,
      analytics: {
        version: 2,
        timeZone: 'America/Sao_Paulo',
        successStatuses: ['approved'],
        filters: {
          filterBy: filters.filterBy,
          dateFrom: filters.from,
          dateTo: filters.to,
        },
        headline: analyticsHeadline,
        entriesPerDay,
        paymentsPerDay,
        checkoutHealth: checkoutHealth(checkouts, firstPartyAttemptList, now),
        renewalProjection,
        filteredMembers,
        business,
        ga4,
      },
      ratingSuggestions: pendingRatingSuggestions,
      webhookEvents: webhookEvents.map((e) => ({
        provider: text(e.provider),
        grantKey: text(e.grant_key),
        eventId: text(e.event_id),
        eventType: text(e.event_type),
        userId: text(e.user_id),
        createdAt: iso(e.created_at),
      })),
    })
  } catch (e) {
    console.error('[admin-members]', e)
    return json({ error: String(e) }, 400)
  }
}))
