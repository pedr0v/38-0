import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  ADMIN_PATH,
  adminProviderPaymentMethod,
  compareMemberTableRows,
  isAdminPath,
  isDeletedAccountError,
  nameResetErrorText,
  type MemberTableRow,
} from '../src/admin'
import { getLang, setLang } from '../src/i18n'
import { accountDeleted } from '../supabase/functions/_shared/adminChatReports'
import { DEFAULT_ADMIN_EMAIL, isAdminEmail as isServerAdminEmail } from '../supabase/functions/_shared/admin'
import {
  adminAnalyticsHeadline,
  BILLING_PROFILE_OR_FILTER,
  bucketMonthlyRevenueByMethod,
  bucketFirstPaymentsBySaoPauloDay,
  bucketPaymentsBySaoPauloDay,
  buildAdminBusinessMetrics,
  buildRenewalProjection,
  calculateChurn30d,
  calculateMemberFunnel,
  calculateRenewalByMethod,
  compareAdminMembers,
  createGa4JwtAssertion,
  effectiveMemberStatus,
  fetchAllOrderedPages,
  filterAnalyticsMembers,
  ga4RunReportRequests,
  ga4RunReportUrl,
  ga4TokenExchangeRequest,
  hasAsaasUnconvertedAttempt,
  isBillingRelevantProfile,
  isStoreSandboxAttempt,
  memberStatus,
  memberUntil,
  paymentMethodFor,
  saoPauloDayKey,
  sequenceSuccessfulPayments,
  sequenceDeletedPayments,
  storeSandboxOnlyUserIds,
  summarizeAdminRevenue,
  summarizeMemberAttempts,
  type OrderedPageQuery,
} from '../supabase/functions/_shared/adminMembers'
import {
  abacatepayAttemptStatus,
  appleSubscriptionEntitlementPaid,
  appleTransactionAudit,
  asaasAttemptStatus,
  googlePlaySubscriptionEntitlementPaid,
  nativeAttemptStatus,
  stripeAttemptStatus,
  isFailedAttemptStatus,
  isUnsuccessfulAttempt,
} from '../supabase/functions/_shared/billingAudit'

const adminMembersSource = readFileSync(join(process.cwd(), 'supabase/functions/admin-members/index.ts'), 'utf8')
const adminChatReportsSource = readFileSync(join(process.cwd(), 'supabase/functions/_shared/adminChatReports.ts'), 'utf8')
const adminClientSource = readFileSync(join(process.cwd(), 'src/admin.ts'), 'utf8')
const adminDashboardSource = readFileSync(join(process.cwd(), 'src/screens/AdminDashboard.tsx'), 'utf8')

function readSourceTree(path: string): string {
  return readdirSync(path, { withFileTypes: true }).map((entry) => {
    const child = join(path, entry.name)
    return entry.isDirectory() ? readSourceTree(child) : readFileSync(child, 'utf8')
  }).join('\n')
}

describe('hidden admin access rules', () => {
  it('keeps the administrator identity and gate server-side', () => {
    expect(isServerAdminEmail(DEFAULT_ADMIN_EMAIL)).toBe(true)
    expect(isServerAdminEmail(` ${DEFAULT_ADMIN_EMAIL.toUpperCase()} `)).toBe(true)
    expect(isServerAdminEmail('other@example.com')).toBe(false)
    expect(adminClientSource).not.toContain('isAdminEmail')
    expect(adminDashboardSource).not.toContain('ADMIN_EMAIL')
    expect(adminDashboardSource).toContain('Este painel é restrito ao administrador.')

    const privateLocalPart = 'private-admin-mailbox'
    expect(readSourceTree(join(process.cwd(), 'src')).toLowerCase()).not.toContain(privateLocalPart)
  })

  it('opens only on the hidden admin route', () => {
    expect(isAdminPath(ADMIN_PATH)).toBe(true)
    expect(isAdminPath(`${ADMIN_PATH}/`)).toBe(true)
    expect(isAdminPath('/admin')).toBe(false)
    expect(isAdminPath('/')).toBe(false)
  })

  it('maps admin provider fallbacks without treating every PIX provider as recurring', () => {
    expect(adminProviderPaymentMethod('woovi')).toBe('pix')
    expect(adminProviderPaymentMethod('asaas')).toBe('unknown')
    expect(adminProviderPaymentMethod('stripe')).toBe('card')
    expect(adminProviderPaymentMethod('apple')).toBe('store')
    expect(adminProviderPaymentMethod(null)).toBe('unknown')
  })

  it('keeps dashboard scans and optional provider snapshots server-light', () => {
    expect(adminMembersSource).toContain('const EMAIL_LOOKUP_CONCURRENCY = 8')
    expect(adminMembersSource).toContain('const PROVIDER_SNAPSHOT_HARD_LIMIT = 12')
    expect(adminMembersSource).toContain('const PROVIDER_SNAPSHOT_CONCURRENCY = 4')
    expect(adminMembersSource).toContain('const PROVIDER_RESULT_LIMIT = 25')
    expect(adminMembersSource).toContain('const PROVIDER_SNAPSHOT_DEADLINE_MS = 20_000')
    expect(adminMembersSource).toContain('AbortSignal.timeout(Math.min(PROVIDER_TIMEOUT_MS, remainingMs))')
    expect(adminMembersSource).toContain('const providerDeadlineAt = Date.now() + PROVIDER_SNAPSHOT_DEADLINE_MS')
    expect(adminMembersSource).toContain("providerSnapshotLimit('ASAAS_ADMIN_SNAPSHOT_LIMIT')")
    expect(adminMembersSource).toContain("providerSnapshotLimit('STRIPE_ADMIN_SNAPSHOT_LIMIT')")
    expect(adminMembersSource.match(/if \(!configured\.limit\) return/g)).toHaveLength(2)
    expect(adminMembersSource.match(/mapWithConcurrency\(rows, PROVIDER_SNAPSHOT_CONCURRENCY/g)).toHaveLength(2)
    expect(adminMembersSource).toContain('fetchAllOrderedPages(')
    expect(adminMembersSource).not.toContain('BILLING_PROFILE_ROW_LIMIT')
    expect(adminMembersSource).not.toContain('LOCAL_HISTORY_LIMIT')
    expect(adminMembersSource).not.toContain('.limit(5000)')
    expect(adminMembersSource).not.toContain("envFlag('ASAAS_ADMIN_SNAPSHOTS')")
    expect(adminMembersSource).not.toContain('Promise.all(rows.map')
    expect(adminMembersSource).not.toContain('attemptList.filter((a) => a.userId === id)')
    expect(adminMembersSource).not.toContain('from < 100_000')
    expect(adminMembersSource).not.toContain(".from('profiles')\n        .select('*')")
    expect(adminMembersSource).not.toContain('&limit=100')
  })

  it('counts users cheaply and never enumerates auth.users', () => {
    expect(adminMembersSource).toContain("{ count: 'exact', head: true }")
    expect(adminMembersSource).toContain('users: profilesTotal')
    expect(adminMembersSource).not.toContain('listUsers')
    expect(adminMembersSource).not.toContain('ADMIN_ROW_LIMIT')
  })

  it('loads only billing-relevant profiles and resolves emails for that id set', () => {
    expect(adminMembersSource).toContain('.or(BILLING_PROFILE_OR_FILTER)')
    expect(adminMembersSource).toContain("rpc('admin_user_emails', { user_ids")
    expect(adminMembersSource).toContain('auth.admin.getUserById')
    expect(adminMembersSource).toContain('mapWithConcurrency(userIds.filter((id) => !users.has(id)), EMAIL_LOOKUP_CONCURRENCY')
  })

  it('gates report review, ban listing, resolution and direct chat bans before dispatch', () => {
    const gateIndex = adminMembersSource.indexOf('if (!isAdminEmail(user.email, allowedEmail))')
    expect(gateIndex).toBeGreaterThan(0)
    for (const action of ['list_chat_bans', 'list_chat_reports', 'resolve_chat_report', 'chat_ban_user', 'reset_display_name', 'reset_club_name', 'find_name_reset_users']) {
      expect(adminMembersSource.indexOf(`action === '${action}'`)).toBeGreaterThan(gateIndex)
    }
    expect(adminMembersSource).toContain("from('multiplayer_chat_reports')")
    const listReportsStart = adminMembersSource.indexOf('async function listChatReports(')
    const listReportsEnd = adminMembersSource.indexOf('\n}\n\nasync function resolveOpenChatReports', listReportsStart)
    const listReportsSource = adminMembersSource.slice(listReportsStart, listReportsEnd)
    expect(listReportsSource).toContain('context,reason,reason_detail,status,resolved_at')
    expect(adminMembersSource).toContain("order('created_at', { ascending: false })")
    expect(adminChatReportsSource).toContain("query.select('id,status,resolved_at')")
    expect(adminChatReportsSource).toContain("throw new Error('chat-report-resolution-not-persisted')")
    expect(adminMembersSource).toContain('const result = await updateChatBan(admin, {')
    expect(adminDashboardSource).toContain('Ban chat 7d')
    expect(adminDashboardSource).toContain("{ hours: 24, label: 'Ban 24h' }")
    expect(adminDashboardSource).toContain('placeholder="Motivo do ban (opcional)"')
    expect(adminDashboardSource).toContain("{ reason: banReasons[ban.auth_user_id] ?? '' }")
    expect(adminDashboardSource).toContain('Ban permanente')
    expect(adminDashboardSource).toContain('Desbanir')
    for (const label of ['racismo/ódio', 'ofensas', 'spam', 'impersonação', 'outro']) {
      expect(adminDashboardSource).toContain(label)
    }
    expect(adminDashboardSource).toContain('reason_detail: reasonDetail')
    expect(adminDashboardSource).toContain('admin-report-reason-badge')
  })

  it('lists only permanent or unexpired chat bans with admin enrichment', () => {
    const actionStart = adminMembersSource.indexOf('async function listChatBans(')
    const actionEnd = adminMembersSource.indexOf('\n}\n\nasync function listChatReports', actionStart)
    const actionSource = adminMembersSource.slice(actionStart, actionEnd)

    expect(actionStart).toBeGreaterThan(0)
    expect(actionEnd).toBeGreaterThan(actionStart)
    expect(actionSource).toContain("from('multiplayer_chat_bans')")
    expect(actionSource).toContain('.or(`banned_until.is.null,banned_until.gt.${nowIso}`)')
    expect(actionSource).toContain("order('created_at', { ascending: false })")
    expect(actionSource).toContain("select('id,display_name,paid,paid_until,patron_until,renews_at')")
    expect(actionSource).toContain('lookupUserDetails(')
    expect(actionSource).toContain('is_member: membership.active')
    expect(actionSource).toContain('is_patron: membership.patron')
    expect(actionSource).toContain('membership_tier: membership.tier')
  })

  it('resolves every open report by the selected report author and verifies the selected row', () => {
    const actionStart = adminMembersSource.indexOf('async function resolveChatReport(')
    const actionEnd = adminMembersSource.indexOf('\n}\n\nasync function chatBanUser', actionStart)
    const actionSource = adminMembersSource.slice(actionStart, actionEnd)

    expect(adminChatReportsSource).toContain(".eq('status', 'open')")
    expect(adminChatReportsSource).toContain("query.eq('author_auth_user_id', scope.authorAuthUserId)")
    expect(adminChatReportsSource).toContain("query.eq('id', scope.reportId)")
    expect(adminChatReportsSource).toContain('persistedReportStatus(admin, expectedReportId)')
    expect(actionSource).toContain(".select('author_auth_user_id,status')")
    expect(actionSource).toContain('authorAuthUserId ? { authorAuthUserId } : { reportId }')
    expect(actionSource).toContain('reportId,')
    expect(actionSource).toContain('return resolution')
  })

  it('resolves all open reports by target author only after the chat ban mutation succeeds', () => {
    const actionStart = adminMembersSource.indexOf('async function chatBanUser(')
    const actionEnd = adminMembersSource.indexOf('\n}\n\nDeno.serve', actionStart)
    const actionSource = adminMembersSource.slice(actionStart, actionEnd)
    const banIndex = actionSource.indexOf('const result = await updateChatBan(admin, {')
    const resolveIndex = actionSource.indexOf('await resolveOpenChatReports(admin, { authorAuthUserId: authUserId }, reportId ?? undefined)')

    expect(actionSource).toContain("if (body.report_id !== undefined && !reportId) throw new Error('invalid-report-id')")
    expect(banIndex).toBeGreaterThan(0)
    expect(resolveIndex).toBeGreaterThan(banIndex)
    expect(actionSource).toContain('return { ...result, ...resolution }')
    expect(adminDashboardSource).toContain('report_id: reportId')
  })

  it('resets names through the service-only audited RPC without resolving reports', () => {
    const actionStart = adminMembersSource.indexOf('async function resetDisplayName(')
    const actionEnd = adminMembersSource.indexOf('\n}\n\n// The promo window', actionStart)
    const actionSource = adminMembersSource.slice(actionStart, actionEnd)

    expect(actionStart).toBeGreaterThan(0)
    // moderation_reset_name (0234) calls admin_reset_display_name and writes moderation_name_resets.
    expect(actionSource).toContain('await applyModerationNameReset(admin, {')
    expect(actionSource).toContain("kind: 'display_name'")
    expect(actionSource).not.toContain('resolveOpenChatReports')
    expect(adminDashboardSource).toContain('Resetar nome')
  })
})

describe('billing-relevant profile scan', () => {
  const now = new Date('2026-07-09T12:00:00.000Z').getTime()

  it('keeps an old paid member active regardless of any recency window', () => {
    const oldPaid = {
      id: 'user-old',
      created_at: '2025-08-01T00:00:00.000Z',
      paid: true,
      paid_until: '2026-08-01T00:00:00.000Z',
    }
    expect(isBillingRelevantProfile(oldPaid)).toBe(true)
    expect(effectiveMemberStatus(oldPaid, [], now)).toBe('active')
    expect(effectiveMemberStatus({ paid: true, paid_until: null }, [], now)).toBe('active')
    expect(effectiveMemberStatus({ paid: true, paid_until: '2026-06-01T00:00:00.000Z' }, [], now)).toBe('expired')
    expect(effectiveMemberStatus(
      { paid: false },
      [{ status: 'approved', updatedAt: '2026-06-20T00:00:00.000Z' }],
      now,
    )).toBe('unpaid')
    expect(effectiveMemberStatus(
      { paid: false },
      [{ status: 'approved', updatedAt: '2026-05-01T00:00:00.000Z' }],
      now,
    )).toBe('unpaid')
  })

  it('selects any billing trail and skips clean free profiles', () => {
    expect(isBillingRelevantProfile({ paid: false, stripe_customer_id: 'cus_1' })).toBe(true)
    expect(isBillingRelevantProfile({ paid: false, google_purchase_token: 'token-1' })).toBe(true)
    expect(isBillingRelevantProfile({ paid: false, woovi_charge_id: 'charge-1' })).toBe(true)
    expect(isBillingRelevantProfile({ paid: false, created_at: '2026-07-08T00:00:00.000Z' })).toBe(false)
    for (const clause of [
      'paid.eq.true',
      'paid_until.not.is.null',
      'renews_at.not.is.null',
      'stripe_customer_id.not.is.null',
      'woovi_customer_id.not.is.null',
      'woovi_subscription_id.not.is.null',
      'woovi_charge_id.not.is.null',
      'apple_original_transaction_id.not.is.null',
      'google_purchase_token.not.is.null',
    ]) {
      expect(BILLING_PROFILE_OR_FILTER).toContain(clause)
    }
  })

  it('reads member status straight from profile billing fields', () => {
    expect(memberStatus({ paid: true, renews_at: '2026-09-01T00:00:00.000Z' }, now)).toBe('active')
    expect(memberStatus({ paid: true, paid_until: '2026-09-01T00:00:00.000Z', woovi_canceled: true }, now)).toBe('active')
    expect(memberStatus({ paid: false }, now)).toBe('unpaid')
    expect(memberUntil({ paid_until: '2026-08-01T00:00:00.000Z', renews_at: '2026-09-01T00:00:00.000Z' })).toBe('2026-08-01T00:00:00.000Z')
    expect(memberUntil({ renews_at: '2026-09-01T00:00:00.000Z' })).toBeNull()
  })
})

describe('App Store sandbox purchases', () => {
  const sandbox = { store_environment: 'sandbox', storefront: 'USA' }
  const appleGrant = (id: string, tx: string) => ({
    id,
    paid: true,
    paid_until: '2026-09-26T07:28:31.000Z',
    renews_at: '2026-09-26T07:28:31.000Z',
    native_store_platform: 'apple',
    apple_original_transaction_id: tx,
    apple_transaction_id: tx,
  })
  const sandboxAttempt = (tx: string, userId: string | null) => ({
    provider: 'apple',
    attempt_key: `apple:${tx}`,
    user_id: userId,
    payment_id: tx,
    subscription_id: tx,
    status: 'ignored',
    context: sandbox,
  })

  it('spots sandbox rows only by their store context', () => {
    expect(isStoreSandboxAttempt(sandboxAttempt('tx-1', 'reviewer'))).toBe(true)
    expect(isStoreSandboxAttempt({ provider: 'apple', context: { store_environment: 'production' } })).toBe(false)
    expect(isStoreSandboxAttempt({ provider: 'apple', context: null })).toBe(false)
    expect(isStoreSandboxAttempt({ provider: 'apple', context: 'sandbox' })).toBe(false)
    expect(isStoreSandboxAttempt({ provider: 'woovi', status: 'approved' })).toBe(false)
  })

  it('hides only accounts whose whole billing trail is sandbox purchases', () => {
    const profiles = [
      appleGrant('reviewer', 'tx-reviewer'),
      appleGrant('unmapped-tester', 'tx-unmapped'),
      appleGrant('real-apple', 'tx-real'),
      appleGrant('pix-member', 'tx-pix'),
      appleGrant('gift-recipient', 'tx-gift'),
      appleGrant('granted', 'tx-granted'),
      appleGrant('checkout', 'tx-checkout'),
      { ...appleGrant('stripe-customer', 'tx-stripe'), stripe_customer_id: 'cus_1' },
      { ...appleGrant('play-buyer', 'tx-play'), google_purchase_token: 'token-1' },
      { id: 'web-member', paid: true, paid_until: '2026-10-01T00:00:00.000Z', woovi_charge_id: 'charge-1' },
    ]
    const attempts = [
      sandboxAttempt('tx-reviewer', 'reviewer'),
      sandboxAttempt('tx-unmapped', null),
      sandboxAttempt('tx-real', 'real-apple'),
      {
        provider: 'apple',
        attempt_key: 'apple:tx-real-2',
        payment_id: 'tx-real-2',
        subscription_id: 'tx-real',
        status: 'approved',
        context: { store_environment: 'production', storefront: 'BRA' },
      },
      sandboxAttempt('tx-pix', 'pix-member'),
      { provider: 'woovi', attempt_key: 'charge:1', user_id: 'pix-member', status: 'approved' },
      sandboxAttempt('tx-gift', 'gift-recipient'),
      { provider: 'woovi', attempt_key: 'gift:1', user_id: 'payer', beneficiary_user_id: 'gift-recipient', status: 'approved' },
      sandboxAttempt('tx-granted', 'granted'),
      sandboxAttempt('tx-checkout', 'checkout'),
      sandboxAttempt('tx-stripe', 'stripe-customer'),
      sandboxAttempt('tx-play', 'play-buyer'),
      { provider: 'woovi', attempt_key: 'charge:2', user_id: 'web-member', status: 'approved' },
    ]
    const otherBillingRows = [
      { provider: 'woovi', grant_key: 'grant:1', user_id: 'granted' },
      { checkout_id: 'chk_1', user_id: 'checkout' },
    ]

    expect([...storeSandboxOnlyUserIds(profiles, attempts, otherBillingRows)].sort()).toEqual(['reviewer', 'unmapped-tester'])
  })

  it('drops sandbox rows and accounts before the dashboard builds any number', () => {
    expect(adminMembersSource).toContain('storeSandboxOnlyUserIds(billingProfiles, storedAttempts, [...webhookEvents, ...checkoutSessions])')
    expect(adminMembersSource).toContain('const profiles = billingProfiles.filter((p) => !sandboxOnlyUserIds.has(String(p.id)))')
    expect(adminMembersSource).toContain('const attemptsRaw = storedAttempts.filter((row) => !isStoreSandboxAttempt(row))')
    expect(adminMembersSource.indexOf('const attemptsRaw = storedAttempts')).toBeLessThan(adminMembersSource.indexOf('const lookupIds'))
  })
})

describe('billing attempt classification', () => {
  it('classifies Asaas approvals, pending attempts and failures', () => {
    expect(asaasAttemptStatus('PAYMENT_CONFIRMED', 'CONFIRMED')).toBe('approved')
    expect(asaasAttemptStatus('CHECKOUT_PAID')).toBe('approved')
    expect(asaasAttemptStatus('PAYMENT_CREATED', 'PENDING')).toBe('started')
    expect(asaasAttemptStatus('RECONCILE', 'PENDING')).toBe('started')
    expect(asaasAttemptStatus('PAYMENT_OVERDUE', 'OVERDUE')).toBe('rejected')
    expect(asaasAttemptStatus('PAYMENT_REFUNDED', 'REFUNDED')).toBe('canceled')
  })

  it('classifies Stripe approvals, pending attempts and failures', () => {
    expect(stripeAttemptStatus('checkout.session.completed', 'paid')).toBe('approved')
    expect(stripeAttemptStatus('checkout.session.created', 'open')).toBe('started')
    expect(stripeAttemptStatus('invoice.payment_failed', 'open')).toBe('rejected')
    expect(stripeAttemptStatus('payment_intent.payment_failed', 'requires_payment_method')).toBe('rejected')
    expect(stripeAttemptStatus('charge.refunded', 'refunded')).toBe('canceled')
    expect(stripeAttemptStatus('charge.dispute.created', 'needs_response')).toBe('rejected')
    expect(stripeAttemptStatus('customer.subscription.updated', 'past_due')).toBe('rejected')
    expect(stripeAttemptStatus('checkout.session.expired', 'expired')).toBe('canceled')
  })

  it('classifies AbacatePay approvals, pending attempts and failures', () => {
    expect(abacatepayAttemptStatus('checkout.completed', 'PAID')).toBe('approved')
    expect(abacatepayAttemptStatus('subscription.completed', 'ACTIVE')).toBe('approved')
    expect(abacatepayAttemptStatus('subscription.renewed', 'PAID')).toBe('approved')
    expect(abacatepayAttemptStatus('checkout.created', 'PENDING')).toBe('started')
    expect(abacatepayAttemptStatus('checkout.disputed', 'PAID')).toBe('rejected')
    expect(abacatepayAttemptStatus('subscription.cancelled', 'CANCELLED')).toBe('canceled')
  })

  it('keeps Google Play canceled subscriptions active until their paid period expires', () => {
    const now = Date.parse('2026-06-27T12:00:00.000Z')
    const future = Date.parse('2026-07-27T12:00:00.000Z')
    const past = Date.parse('2026-05-27T12:00:00.000Z')

    expect(googlePlaySubscriptionEntitlementPaid(future, 'SUBSCRIPTION_STATE_ACTIVE', now)).toBe(true)
    expect(googlePlaySubscriptionEntitlementPaid(future, 'SUBSCRIPTION_STATE_IN_GRACE_PERIOD', now)).toBe(true)
    expect(googlePlaySubscriptionEntitlementPaid(future, 'SUBSCRIPTION_STATE_CANCELED', now)).toBe(true)
    expect(googlePlaySubscriptionEntitlementPaid(future, 'SUBSCRIPTION_STATE_ON_HOLD', now)).toBe(false)
    expect(googlePlaySubscriptionEntitlementPaid(past, 'SUBSCRIPTION_STATE_ACTIVE', now)).toBe(false)
    expect(nativeAttemptStatus('SUBSCRIPTION_IN_GRACE_PERIOD', 'SUBSCRIPTION_STATE_IN_GRACE_PERIOD')).toBe('approved')
    expect(nativeAttemptStatus('SUBSCRIPTION_CANCELED', 'SUBSCRIPTION_STATE_CANCELED')).toBe('approved')
    expect(nativeAttemptStatus('VOIDED_PURCHASE', 'REFUND_TYPE_1')).toBe('canceled')
  })

  it('blocks Apple access when a transaction is expired, refunded or revoked', () => {
    const now = Date.parse('2026-06-27T12:00:00.000Z')
    const future = Date.parse('2026-07-27T12:00:00.000Z')
    const past = Date.parse('2026-05-27T12:00:00.000Z')

    expect(appleSubscriptionEntitlementPaid(future, false, now)).toBe(true)
    expect(appleSubscriptionEntitlementPaid(past, false, now)).toBe(false)
    expect(appleSubscriptionEntitlementPaid(future, true, now)).toBe(false)
    expect(nativeAttemptStatus('REFUND', 'refunded')).toBe('canceled')
    expect(nativeAttemptStatus('REVOKE', 'revoked')).toBe('canceled')
  })

  it('reads the App Store price and marks only explicit sandbox purchases as tests', () => {
    expect(appleTransactionAudit({ environment: 'Production', price: 119900, currency: 'BRL', storefront: 'BRA' })).toEqual({
      sandbox: false,
      amount: 119.9,
      currency: 'BRL',
      context: { store_environment: 'production', storefront: 'BRA' },
    })
    expect(appleTransactionAudit({ environment: 'Sandbox', price: 23990, currency: 'USD', storefront: 'USA' })).toEqual({
      sandbox: true,
      amount: 23.99,
      currency: 'USD',
      context: { store_environment: 'sandbox', storefront: 'USA' },
    })
    expect(appleTransactionAudit({ environment: 'Production', price: '2990', currency: 'usd', storefront: 'usa' })).toEqual({
      sandbox: false,
      amount: 2.99,
      currency: 'USD',
      context: { store_environment: 'production', storefront: 'USA' },
    })
    // A payload with no environment counts as production, so the dashboard never hides a real sale.
    const bare = appleTransactionAudit({ price: -1, currency: 'US', storefront: 'BR' })
    expect(bare).toEqual({ sandbox: false, context: { store_environment: 'production' } })
    expect(bare.amount).toBeUndefined()
    expect(bare.currency).toBeUndefined()
    expect(appleTransactionAudit({ environment: 'Sandbox', price: '23.99' }).amount).toBeUndefined()
    expect(nativeAttemptStatus('SUBSCRIPTION_PURCHASED', 'active', true)).toBe('ignored')
    expect(nativeAttemptStatus('SUBSCRIPTION_EXPIRED', 'expired', true)).toBe('ignored')
    expect(nativeAttemptStatus('SUBSCRIPTION_PURCHASED', 'active')).toBe('approved')
  })

  it('marks unresolved attempts as unsuccessful until paid', () => {
    expect(isUnsuccessfulAttempt('started')).toBe(true)
    expect(isUnsuccessfulAttempt('rejected')).toBe(true)
    expect(isUnsuccessfulAttempt('canceled')).toBe(true)
    expect(isUnsuccessfulAttempt('error')).toBe(true)
    expect(isUnsuccessfulAttempt('approved')).toBe(false)
    expect(isFailedAttemptStatus('started')).toBe(false)
    expect(isFailedAttemptStatus('rejected')).toBe(true)
  })
})

describe('admin member attempt summaries', () => {
  it('shows active members as approved even when abandoned checkout attempts exist', () => {
    const summary = summarizeMemberAttempts('active', [
      { status: 'started', updatedAt: '2026-06-22T15:15:00.000Z' },
      { status: 'approved', updatedAt: '2026-06-22T15:14:00.000Z' },
      { status: 'error', updatedAt: '2026-06-22T15:10:00.000Z' },
    ])

    expect(summary).toEqual({
      approvedPayments: 1,
      pendingAttempts: 0,
      failedAttempts: 0,
      latestAttemptAt: '2026-06-22T15:14:00.000Z',
      latestAttemptStatus: 'approved',
    })
  })

  it('keeps unresolved attempts visible for users who did not convert', () => {
    const summary = summarizeMemberAttempts('unpaid', [
      { status: 'rejected', updatedAt: '2026-06-22T15:15:00.000Z' },
      { provider: 'asaas', status: 'started', updatedAt: '2026-06-22T15:10:00.000Z' },
    ])

    expect(summary).toEqual({
      approvedPayments: 0,
      pendingAttempts: 1,
      failedAttempts: 1,
      latestAttemptAt: '2026-06-22T15:15:00.000Z',
      latestAttemptStatus: 'rejected',
    })
  })

  it('orders active members by expiration or renewal date before attempt date', () => {
    const rows = [
      { memberStatus: 'active' as const, paidUntil: '2026-07-21T00:00:00.000Z', renewsAt: null, latestAttemptAt: '2026-06-22T18:00:00.000Z' },
      { memberStatus: 'active' as const, paidUntil: '2026-07-25T00:00:00.000Z', renewsAt: null, latestAttemptAt: '2026-06-22T10:00:00.000Z' },
      { memberStatus: 'active' as const, paidUntil: null, renewsAt: '2026-07-23T00:00:00.000Z', latestAttemptAt: '2026-06-22T22:00:00.000Z' },
      { memberStatus: 'unpaid' as const, paidUntil: null, renewsAt: null, latestAttemptAt: '2026-06-22T20:00:00.000Z' },
    ].sort(compareAdminMembers)

    expect(rows.map((row) => row.memberStatus === 'active' ? row.paidUntil : row.memberStatus)).toEqual([
      '2026-07-25T00:00:00.000Z',
      null,
      '2026-07-21T00:00:00.000Z',
      'unpaid',
    ])
  })

  it('lists unconverted users from domestic provider attempts only', () => {
    expect(hasAsaasUnconvertedAttempt('unpaid', [
      { provider: 'asaas', status: 'started' },
      { provider: 'stripe', status: 'rejected' },
    ])).toBe(true)

    expect(hasAsaasUnconvertedAttempt('unpaid', [
      { provider: 'abacatepay', status: 'started' },
    ])).toBe(true)

    expect(hasAsaasUnconvertedAttempt('unpaid', [
      { provider: 'woovi', status: 'started' },
    ])).toBe(true)

    expect(hasAsaasUnconvertedAttempt('unpaid', [
      { provider: 'stripe', status: 'rejected' },
    ])).toBe(false)

    expect(hasAsaasUnconvertedAttempt('unpaid', [
      { provider: 'asaas', status: 'approved' },
    ])).toBe(true)

    expect(hasAsaasUnconvertedAttempt('active', [
      { provider: 'asaas', status: 'rejected' },
    ])).toBe(false)
  })

  it('summarizes paid memberships in the last 24h and revenue from approved payments', () => {
    const summary = summarizeAdminRevenue([
      { id: 'u1', memberStatus: 'active' },
      { id: 'u2', memberStatus: 'active' },
      { id: 'u3', memberStatus: 'unpaid' },
      { id: 'u4', memberStatus: 'active' },
    ], [
      { provider: 'asaas', paymentId: 'pay_1', userId: 'u1', status: 'approved', amount: 10, currency: 'BRL', updatedAt: '2026-06-22T10:00:00.000Z' },
      { provider: 'asaas', paymentId: 'pay_1', userId: 'u1', status: 'approved', amount: 10, currency: 'BRL', updatedAt: '2026-06-22T10:00:00.000Z' },
      { provider: 'stripe', paymentId: 'pay_2', userId: 'u2', status: 'approved', amount: 10, currency: 'BRL', updatedAt: '2026-06-20T10:00:00.000Z' },
      { provider: 'asaas', paymentId: 'pay_3', userId: 'u3', status: 'approved', amount: 10, currency: 'BRL', updatedAt: '2026-06-21T10:00:00.000Z' },
      { provider: 'asaas', paymentId: 'pay_4', userId: 'u4', status: 'approved', amount: 10, currency: 'BRL', updatedAt: '2026-06-21T13:00:00.000Z' },
    ], new Date('2026-06-22T12:00:00.000Z').getTime())

    expect(summary).toEqual({
      newMembersPerDay: 2,
      currentRevenueBrl: 30,
      projectedRevenueBrl: 630,
      newMembersWindowDays: 3,
    })
  })
})

describe('admin members analytics', () => {
  it('derives a stable method from every supported provider', () => {
    expect(paymentMethodFor('stripe')).toBe('card')
    // asaas is a full gateway: the plan decides; a bare provider is ambiguous
    expect(paymentMethodFor('asaas', 'card')).toBe('card')
    expect(paymentMethodFor('asaas', 'card-annual')).toBe('card')
    expect(paymentMethodFor('asaas', 'pix-annual')).toBe('pix')
    expect(paymentMethodFor('asaas')).toBe('unknown')
    expect(paymentMethodFor('abacatepay')).toBe('pix')
    expect(paymentMethodFor('woovi')).toBe('pix')
    expect(paymentMethodFor('woovi', 'pix-recurring')).toBe('pix')
    expect(paymentMethodFor('apple')).toBe('store')
    expect(paymentMethodFor('google')).toBe('store')
    expect(paymentMethodFor('other')).toBe('unknown')
  })

  it('numbers only approved payments in lifetime date order with deterministic ties', () => {
    const payments = sequenceSuccessfulPayments([
      { userId: 'u1', provider: 'stripe', attemptKey: 'later', status: 'approved', updatedAt: '2026-07-03T12:00:00.000Z' },
      { userId: 'u1', provider: 'asaas', attemptKey: 'b', status: 'approved', updatedAt: '2026-07-01T12:00:00.000Z' },
      { userId: 'u1', provider: 'asaas', attemptKey: 'a', status: 'approved', updatedAt: '2026-07-01T12:00:00.000Z' },
      { userId: 'u1', provider: 'stripe', attemptKey: 'failed', status: 'rejected', updatedAt: '2026-06-01T12:00:00.000Z' },
      { userId: 'u2', provider: 'google', attemptKey: 'first', status: 'approved', updatedAt: '2026-07-02T12:00:00.000Z' },
    ])

    expect(payments.filter((payment) => payment.userId === 'u1').map((payment) => [payment.attemptKey, payment.paymentSequence])).toEqual([
      ['later', 3],
      ['b', 2],
      ['a', 1],
    ])
    expect(payments.find((payment) => payment.userId === 'u2')).toMatchObject({ paymentSequence: 1, method: 'store' })
  })

  it('buckets first payments by America/Sao_Paulo calendar day across UTC midnight', () => {
    expect(saoPauloDayKey('2026-07-01T02:30:00.000Z')).toBe('2026-06-30')
    expect(saoPauloDayKey('2026-07-01T03:30:00.000Z')).toBe('2026-07-01')
    const payments = sequenceSuccessfulPayments([
      { userId: 'u1', provider: 'asaas', attemptKey: 'first', status: 'approved', updatedAt: '2026-07-01T02:30:00.000Z' },
      { userId: 'u1', provider: 'asaas', attemptKey: 'second', status: 'approved', updatedAt: '2026-07-01T03:30:00.000Z' },
      { userId: 'u2', provider: 'stripe', attemptKey: 'first', status: 'approved', updatedAt: '2026-07-01T03:30:00.000Z' },
    ])

    expect(bucketFirstPaymentsBySaoPauloDay(payments, '2026-06-30', '2026-07-02')).toEqual([
      { date: '2026-06-30', entries: 1 },
      { date: '2026-07-01', entries: 1 },
      { date: '2026-07-02', entries: 0 },
    ])
    expect(bucketPaymentsBySaoPauloDay(payments, '2026-06-30', '2026-07-02').map((day) => [day.date, day.payments])).toEqual([
      ['2026-06-30', 1], ['2026-07-01', 2], ['2026-07-02', 0],
    ])
  })

  it('counts every receipt while separating new members, repeats, and deleted accounts', () => {
    const payments = sequenceSuccessfulPayments([
      { userId: 'renewing', provider: 'woovi', attemptKey: 'payment:old', status: 'approved', createdAt: '2026-08-15T14:00:00Z' },
      { userId: 'new-1', provider: 'woovi', attemptKey: 'payment:one', status: 'approved', amount: 12, currency: 'BRL', createdAt: '2026-09-15T12:49:00Z' },
      { userId: 'renewing', provider: 'woovi', attemptKey: 'payment:two', status: 'approved', amount: 10, currency: 'BRL', createdAt: '2026-09-15T14:27:00Z' },
      { userId: 'new-2', provider: 'woovi', attemptKey: 'payment:three', status: 'approved', amount: 12, currency: 'BRL', createdAt: '2026-09-15T15:59:00Z' },
    ])
    const deleted = sequenceDeletedPayments([{
      id: 'anonymous-group',
      attempts: [
        { provider: 'woovi', attemptKey: 'attempt:hashed-checkout', checkoutId: 'hashed-checkout', paymentId: 'hashed-payment', status: 'approved', amount: 12, currency: 'BRL', createdAt: '2026-09-15T13:25:00Z' },
        { provider: 'woovi', attemptKey: 'payment:hashed-payment', paymentId: 'hashed-payment', status: 'approved', amount: 12, currency: 'BRL', createdAt: '2026-09-15T13:26:00Z', updatedAt: '2026-09-16T13:26:00Z' },
      ],
      grants: [{ provider: 'woovi', grantKey: 'charge:hashed-payment', createdAt: '2026-09-15T13:26:00Z' }],
    }])
    expect(deleted).toHaveLength(1)
    expect(bucketPaymentsBySaoPauloDay([...payments, ...deleted], '2026-09-15', '2026-09-16')).toEqual([
      { date: '2026-09-15', payments: 4, newMembers: 2, repeatPayments: 1, deletedAccounts: 1, revenueBrl: 46 },
      { date: '2026-09-16', payments: 0, newMembers: 0, repeatPayments: 0, deletedAccounts: 0, revenueBrl: 0 },
    ])
    const business = buildAdminBusinessMetrics([], payments, [], [], Date.parse('2026-09-15T18:00:00Z'), deleted)
    expect(business.arpu30d).toMatchObject({ revenueBrl: 46, activeMembers: 0 })
    expect(business.monthlyRevenue.at(-1)).toMatchObject({ totalBrl: 46 })
    expect(business.cycleDistribution.totalMembers).toBe(0)
  })

  it('buckets realized BRL revenue into Sao Paulo months across a UTC month boundary', () => {
    const payments = sequenceSuccessfulPayments([
      { userId: 'pix', provider: 'asaas', attemptKey: 'june', status: 'approved', amount: 12, currency: 'BRL', plan: 'pix', updatedAt: '2026-07-01T02:30:00.000Z' },
      { userId: 'card', provider: 'stripe', attemptKey: 'july', status: 'approved', amount: 10, currency: 'BRL', plan: 'card', updatedAt: '2026-07-01T03:30:00.000Z' },
      { userId: 'usd', provider: 'stripe', attemptKey: 'ignored', status: 'approved', amount: 20, currency: 'USD', plan: 'card', updatedAt: '2026-07-02T12:00:00.000Z' },
    ])

    expect(bucketMonthlyRevenueByMethod(payments, Date.parse('2026-07-15T12:00:00.000Z'), 2)).toEqual([
      { month: '2026-06', totalBrl: 12, byMethod: { card: 0, pix: 12, store: 0, unknown: 0 } },
      { month: '2026-07', totalBrl: 10, byMethod: { card: 10, pix: 0, store: 0, unknown: 0 } },
    ])
  })

  it('does not invent historical churn from mutable current expiry dates', () => {
    const now = Date.parse('2026-07-31T15:00:00.000Z')
    const payments = sequenceSuccessfulPayments([
      { userId: 'churned', provider: 'stripe', attemptKey: '1', status: 'approved', updatedAt: '2026-06-01T12:00:00.000Z' },
      { userId: 'renewed', provider: 'asaas', attemptKey: '1', status: 'approved', plan: 'pix', updatedAt: '2026-06-01T12:00:00.000Z' },
      { userId: 'renewed', provider: 'asaas', attemptKey: '2', status: 'approved', plan: 'pix', updatedAt: '2026-07-20T12:00:00.000Z' },
      { userId: 'active', provider: 'stripe', attemptKey: '1', status: 'approved', updatedAt: '2026-06-01T12:00:00.000Z' },
    ])
    const churn = calculateChurn30d([
      { id: 'churned', memberStatus: 'expired', createdAt: '2026-06-01T12:00:00.000Z', paidUntil: '2026-07-10T12:00:00.000Z' },
      { id: 'renewed', memberStatus: 'active', createdAt: '2026-06-01T12:00:00.000Z', paidUntil: '2026-07-15T12:00:00.000Z' },
      { id: 'active', memberStatus: 'active', createdAt: '2026-06-01T12:00:00.000Z', paidUntil: '2026-08-20T12:00:00.000Z' },
      { id: 'old', memberStatus: 'expired', createdAt: '2026-05-01T12:00:00.000Z', paidUntil: '2026-06-20T12:00:00.000Z' },
    ], payments, now)

    expect(churn).toEqual({
      windowStart: '2026-07-02',
      windowEnd: '2026-07-31',
      status: 'unavailable',
      count: 0,
      activeAtWindowStart: 0,
      rate: null,
    })
  })

  it('uses first-payment method and 35-day eligibility for renewal denominators', () => {
    const payments = sequenceSuccessfulPayments([
      { userId: 'card-returned', provider: 'stripe', attemptKey: '1', status: 'approved', plan: 'card', updatedAt: '2026-06-01T12:00:00.000Z' },
      { userId: 'card-returned', provider: 'stripe', attemptKey: '2', status: 'approved', plan: 'card', updatedAt: '2026-07-01T12:00:00.000Z' },
      { userId: 'pix-once', provider: 'asaas', attemptKey: '1', status: 'approved', plan: 'pix', updatedAt: '2026-06-02T12:00:00.000Z' },
      { userId: 'store-too-new', provider: 'apple', attemptKey: '1', status: 'approved', updatedAt: '2026-06-27T12:00:00.000Z' },
      { userId: 'unknown-old', provider: 'other', attemptKey: '1', status: 'approved', updatedAt: '2026-05-01T12:00:00.000Z' },
    ])

    expect(calculateRenewalByMethod(payments, Date.parse('2026-07-31T15:00:00.000Z'))).toEqual({
      eligibilityDays: 35,
      byMethod: {
        card: { eligibleMembers: 1, renewedMembers: 1, rate: 1 },
        pix: { eligibleMembers: 1, renewedMembers: 0, rate: 0 },
        store: { eligibleMembers: 0, renewedMembers: 0, rate: null },
      },
    })
  })

  it('counts a 30-day first-party funnel by Sao Paulo cohort boundaries', () => {
    const funnel = calculateMemberFunnel([
      { createdAt: '2026-07-02T02:30:00.000Z' }, // 01/07 in Sao Paulo: outside
      { createdAt: '2026-07-02T03:30:00.000Z' },
      { createdAt: '2026-07-15T12:00:00.000Z' },
      { createdAt: '2026-07-20T12:00:00.000Z' },
      { createdAt: '2026-07-31T12:00:00.000Z' },
    ], [
      { createdAt: '2026-07-03T12:00:00.000Z', status: 'approved' },
      { createdAt: '2026-07-20T12:00:00.000Z', status: 'started' },
      { createdAt: '2026-07-01T12:00:00.000Z', status: 'approved' },
    ], Date.parse('2026-07-31T15:00:00.000Z'))

    expect(funnel).toEqual({
      windowStart: '2026-07-02',
      windowEnd: '2026-07-31',
      ctaClicks: 4,
      billingStarted: 2,
      approved: 1,
      ctaToStartedRate: 0.5,
      startedToApprovedRate: 0.5,
    })
  })

  it('projects paid_until expirations for 30 Sao Paulo days and splits count/value by method', () => {
    const now = Date.parse('2026-07-01T15:00:00.000Z')
    const payments = sequenceSuccessfulPayments([
      { userId: 'card', provider: 'stripe', attemptKey: '1', status: 'approved', amount: 10, currency: 'BRL', plan: 'card', updatedAt: '2026-06-01T12:00:00.000Z' },
      { userId: 'pix', provider: 'asaas', attemptKey: '1', status: 'approved', amount: 12, currency: 'BRL', plan: 'pix', updatedAt: '2026-06-01T12:00:00.000Z' },
    ])
    const members = [
      { id: 'card', memberStatus: 'active' as const, billingPaid: true, paidUntil: '2026-07-02T12:00:00.000Z', provider: 'stripe' },
      { id: 'pix', memberStatus: 'active' as const, billingPaid: true, paidUntil: '2026-07-02T18:00:00.000Z', provider: 'asaas' },
      { id: 'store', memberStatus: 'active' as const, billingPaid: true, paidUntil: '2026-07-03T12:00:00.000Z', provider: 'apple' },
      { id: 'legacy-open', memberStatus: 'active' as const, billingPaid: true, paidUntil: null, provider: 'stripe' },
      { id: 'not-paid', memberStatus: 'active' as const, billingPaid: false, paidUntil: '2026-07-02T12:00:00.000Z', provider: 'stripe' },
    ]
    const projection = buildRenewalProjection(members, payments, now, 30)

    expect(projection).toHaveLength(30)
    expect(projection.find((day) => day.date === '2026-07-02')).toMatchObject({
      totalCount: 2,
      totalEstimatedBrl: 22,
      byMethod: { card: { count: 1, estimatedBrl: 10 }, pix: { count: 1, estimatedBrl: 12 } },
    })
    expect(projection.find((day) => day.date === '2026-07-03')?.byMethod.store).toEqual({ count: 1, estimatedBrl: 10 })
    expect(adminAnalyticsHeadline(members, payments, now)).toMatchObject({ activeMembers: 4, expiringIn7Days: 3 })
  })

  it('projects recurring Woovi PIX at R$10 and one-off Woovi PIX at R$12 when audit amounts are absent', () => {
    const now = Date.parse('2026-07-01T15:00:00.000Z')
    const paidUntil = '2026-07-02T12:00:00.000Z'
    const payments = sequenceSuccessfulPayments([
      { userId: 'recurring', provider: 'woovi', attemptKey: 'recurring', status: 'approved', currency: 'BRL', plan: 'pix-recurring', updatedAt: '2026-06-01T12:00:00.000Z' },
      { userId: 'one-off', provider: 'woovi', attemptKey: 'one-off', status: 'approved', currency: 'BRL', plan: 'pix', updatedAt: '2026-06-01T12:00:00.000Z' },
    ])
    const projection = buildRenewalProjection([
      { id: 'recurring', memberStatus: 'active', billingPaid: true, paidUntil, provider: 'woovi' },
      { id: 'one-off', memberStatus: 'active', billingPaid: true, paidUntil, provider: 'woovi' },
    ], payments, now, 2)

    expect(projection.find((day) => day.date === '2026-07-02')).toMatchObject({
      totalCount: 2,
      totalEstimatedBrl: 22,
      byMethod: { pix: { count: 2, estimatedBrl: 22 } },
    })
  })

  it('filters members by payment day or paid_until day', () => {
    const paymentHistory = sequenceSuccessfulPayments([
      { userId: 'u1', provider: 'stripe', attemptKey: '1', status: 'approved', updatedAt: '2026-07-01T03:30:00.000Z' },
    ])
    const members = [
      { id: 'u1', memberStatus: 'active' as const, billingPaid: true, paidUntil: '2026-08-01T12:00:00.000Z', paymentHistory },
      { id: 'u2', memberStatus: 'active' as const, billingPaid: true, paidUntil: '2026-07-02T12:00:00.000Z', paymentHistory: [] },
    ]
    expect(filterAnalyticsMembers(members, 'payment', '2026-07-01', '2026-07-01').map((member) => member.id)).toEqual(['u1'])
    expect(filterAnalyticsMembers(members, 'paid_until', '2026-07-02', '2026-07-02').map((member) => member.id)).toEqual(['u2'])
  })

  it('fetches every page and applies every deterministic order before each range', async () => {
    const total = 2_501
    const source = Array.from({ length: total }, (_, index) => ({ id: index }))
    const calls: { orders: string[]; from: number; to: number }[] = []
    const queryFactory = () => {
      const orders: string[] = []
      const query: OrderedPageQuery<{ id: number }> = {
        order(column, options) {
          orders.push(`${column}:${options.ascending ? 'asc' : 'desc'}`)
          return query
        },
        range(from, to) {
          calls.push({ orders: [...orders], from, to })
          return Promise.resolve({ data: source.slice(from, to + 1), error: null })
        },
      }
      return query
    }

    const rows = await fetchAllOrderedPages(queryFactory, {
      label: 'large-history',
      pageSize: 1_000,
      order: [
        { column: 'updated_at', ascending: false },
        { column: 'attempt_key', ascending: true },
      ],
    })

    expect(rows).toHaveLength(total)
    expect(calls).toEqual([
      { orders: ['updated_at:desc', 'attempt_key:asc'], from: 0, to: 999 },
      { orders: ['updated_at:desc', 'attempt_key:asc'], from: 1000, to: 1999 },
      { orders: ['updated_at:desc', 'attempt_key:asc'], from: 2000, to: 2999 },
    ])
  })

  it('sorts every requested member-table column and breaks primary ties by email', () => {
    const row = (
      email: string,
      values: { method: 'card' | 'pix' | 'store'; sequence: number; paymentAt: string; paidUntil: string; amount: number },
    ) => ({
      member: { id: email, email, paidUntil: values.paidUntil, provider: null },
      payment: {
        provider: 'test', attemptKey: email, userId: email, status: 'approved', plan: null,
        method: values.method, paymentSequence: values.sequence, paymentAt: values.paymentAt,
        amount: values.amount, currency: 'BRL',
      },
    }) as MemberTableRow
    const alpha = row('a@example.com', { method: 'pix', sequence: 2, paymentAt: '2026-07-20T12:00:00.000Z', paidUntil: '2026-08-20T12:00:00.000Z', amount: 12 })
    const beta = row('b@example.com', { method: 'card', sequence: 1, paymentAt: '2026-07-10T12:00:00.000Z', paidUntil: '2026-08-10T12:00:00.000Z', amount: 10 })
    const tiedEmail = row('c@example.com', { method: 'pix', sequence: 2, paymentAt: '2026-07-20T12:00:00.000Z', paidUntil: '2026-08-20T12:00:00.000Z', amount: 12 })

    expect([alpha, beta].sort((a, b) => compareMemberTableRows(a, b, 'paymentAt', 'desc')).map((item) => item.member.email)).toEqual(['a@example.com', 'b@example.com'])
    expect([alpha, beta].sort((a, b) => compareMemberTableRows(a, b, 'paidUntil', 'asc')).map((item) => item.member.email)).toEqual(['b@example.com', 'a@example.com'])
    expect([alpha, beta].sort((a, b) => compareMemberTableRows(a, b, 'paymentSequence', 'asc')).map((item) => item.member.email)).toEqual(['b@example.com', 'a@example.com'])
    expect([alpha, beta].sort((a, b) => compareMemberTableRows(a, b, 'amount', 'desc')).map((item) => item.member.email)).toEqual(['a@example.com', 'b@example.com'])
    expect([alpha, beta].sort((a, b) => compareMemberTableRows(a, b, 'method', 'asc')).map((item) => item.member.email)).toEqual(['b@example.com', 'a@example.com'])
    expect([tiedEmail, alpha].sort((a, b) => compareMemberTableRows(a, b, 'paymentAt', 'desc')).map((item) => item.member.email)).toEqual(['a@example.com', 'c@example.com'])
  })

  it('keeps the owner UI contract visible and additive', () => {
    for (const text of ['Pagamento', 'Vencimento', 'Pagamentos por dia', 'Valor estimado se houver renovação', 'Ver tabela', 'º pagamento']) {
      expect(adminDashboardSource).toContain(text)
    }
    expect(adminMembersSource).toContain('responseVersion: 2')
    expect(adminMembersSource).toContain("successStatuses: ['approved']")
    expect(adminMembersSource).toContain("timeZone: 'America/Sao_Paulo'")
    expect(adminClientSource).toContain("provider === 'woovi'")
  })
})

describe('GA4 Data API request construction', () => {
  it('signs the expected RS256 service-account claims without contacting Google', async () => {
    const keyPair = await crypto.subtle.generateKey({
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    }, true, ['sign', 'verify'])
    const pkcs8 = await crypto.subtle.exportKey('pkcs8', keyPair.privateKey)
    const privateKey = `-----BEGIN PRIVATE KEY-----\n${Buffer.from(pkcs8).toString('base64')}\n-----END PRIVATE KEY-----`
    const assertion = await createGa4JwtAssertion({
      client_email: 'dashboard@example.iam.gserviceaccount.com',
      private_key: privateKey,
    }, Date.parse('2026-07-31T12:00:00.000Z'))
    const [encodedHeader, encodedClaims, encodedSignature] = assertion.split('.')
    const header = JSON.parse(Buffer.from(encodedHeader, 'base64url').toString('utf8'))
    const claims = JSON.parse(Buffer.from(encodedClaims, 'base64url').toString('utf8'))

    expect(header).toEqual({ alg: 'RS256', typ: 'JWT' })
    expect(claims).toMatchObject({
      iss: 'dashboard@example.iam.gserviceaccount.com',
      scope: 'https://www.googleapis.com/auth/analytics.readonly',
      aud: 'https://oauth2.googleapis.com/token',
      iat: 1785499200,
      exp: 1785502800,
    })
    expect(encodedSignature.length).toBeGreaterThan(100)
  })

  it('builds the OAuth exchange and all five runReport bodies', () => {
    const token = ga4TokenExchangeRequest('fake.assertion.signature')
    expect(token).toMatchObject({
      url: 'https://oauth2.googleapis.com/token',
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    })
    expect(new URLSearchParams(token.body).get('grant_type')).toBe('urn:ietf:params:oauth:grant-type:jwt-bearer')
    expect(new URLSearchParams(token.body).get('assertion')).toBe('fake.assertion.signature')
    expect(ga4RunReportUrl('123456789')).toBe('https://analyticsdata.googleapis.com/v1beta/properties/123456789:runReport')

    const requests = ga4RunReportRequests()
    expect(requests.map((request) => request.id)).toEqual([
      'activeUsers1d', 'activeUsers7d', 'activeUsers28d', 'timeline30d', 'events30d',
    ])
    expect(requests.find((request) => request.id === 'timeline30d')?.body).toMatchObject({
      dateRanges: [{ startDate: '29daysAgo', endDate: 'today' }],
      dimensions: [{ name: 'date' }],
      metrics: [{ name: 'sessions' }, { name: 'newUsers' }],
    })
    expect(requests.find((request) => request.id === 'events30d')?.body).toMatchObject({
      dimensions: [{ name: 'eventName' }],
      metrics: [{ name: 'eventCount' }],
      dimensionFilter: { filter: { fieldName: 'eventName' } },
    })
  })
})

describe('name reset of a deleted account', () => {
  it('names a deleted author only when the profiles were read and its profile is gone', () => {
    const profiles = new Map([['live-id', {}]])
    expect(accountDeleted('gone-id', profiles)).toBe(true)
    expect(accountDeleted('live-id', profiles)).toBe(false)
    // The profiles table could not be read: nobody is called deleted.
    expect(accountDeleted('gone-id', null)).toBe(false)
    // A report without an author has no account to speak of.
    expect(accountDeleted(null, profiles)).toBe(false)
    expect(accountDeleted('', profiles)).toBe(false)
  })

  it('lists reports and bans with the flag, read from the same profile lookup', () => {
    const reportsStart = adminMembersSource.indexOf('async function listChatReports(')
    const reportsSource = adminMembersSource.slice(reportsStart, adminMembersSource.indexOf('\n}\n\nasync function resolveChatReport', reportsStart))
    const bansStart = adminMembersSource.indexOf('async function listChatBans(')
    const bansSource = adminMembersSource.slice(bansStart, reportsStart)
    expect(reportsSource).toContain('author_account_deleted: accountDeleted(authorId, profilesByAuthor)')
    expect(reportsSource).toContain('profilesByIdOf(')
    expect(bansSource).toContain('account_deleted: accountDeleted(authUserId, profilesById)')
    expect(bansSource).toContain('profilesByIdOf(')
    expect(adminMembersSource).toContain("if (isMissingTable(error)) {\n    console.warn(`[admin-members] ${label} table missing`)\n    return null")
  })

  it('says the account was deleted in pt, en and es, and keeps any other error as it came', () => {
    const previous = getLang()
    try {
      for (const error of ['profile-not-found', 'Error: profile-not-found']) {
        expect(isDeletedAccountError(error)).toBe(true)
        setLang('pt')
        expect(nameResetErrorText(error)).toBe('A conta foi excluída')
        setLang('en')
        expect(nameResetErrorText(error)).toBe('The account was deleted')
        setLang('es')
        expect(nameResetErrorText(error)).toBe('La cuenta fue eliminada')
      }
      for (const error of ['Error: invalid-admin-actor', 'forbidden', 'multiplayer-profile-not-found', 'Error: profile-not-found-x']) {
        expect(isDeletedAccountError(error)).toBe(false)
        expect(nameResetErrorText(error)).toBe(error)
      }
    } finally {
      setLang(previous)
    }
  })
})
