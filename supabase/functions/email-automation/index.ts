// Generic scheduled email automation runner.
// Campaigns: checkout-abandoned-v1, pix-renewal-v1, trial-ending-v1, daily-lost-v1, welcome-d0-v1,
// member-expired-v1, cta-winback-v1, annual-switch-v1 (0216: the annual card plan offered once to a
// member who pays every month, from the 3rd day after the second payment). (welcome-d2-v1,
// welcome-d5-v1 and active-nonmember-v1 were turned off on 18/11/2026: 18.5k emails in 60 days for
// 4 visits.)
// It sends from 9h to 21h in Brasília, only to confirmed addresses, and holds 10% of the
// candidates of each sales campaign out as a control group (migration 0192). The Pix renewal
// reminder and the free trial warning (trial-ending-v1, migration 0260) are account notices: no
// control group, every account they are due to gets them.
//
// Invoke with a valid Supabase gateway JWT plus x-cron-secret.
// Deploy: `supabase functions deploy email-automation`.
// Secrets needed: RESEND_API_KEY, EMAIL_UNSUB_SECRET, DISCORD_CRON_SECRET.
// Optional secret: EMAIL_MARKETING_DOMAIN, the domain the emails are sent from (_shared/emailSender.ts).
import { createClient, type SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.108.2'
import { BR_CHECKOUT_PLANS, type BrCheckoutPlanKey } from '../_shared/brPlans.ts'
import { cors, isCronAuthorizedRequest, json, record, requiredEnv, sleep, text } from '../_shared/discord.ts'
import {
  EMAIL_CAMPAIGN_IDS,
  type EmailCampaignId,
  type EmailLanguage,
  type EmailVariant,
  renderEmailTemplate,
  type TrialEndingFacts,
} from '../_shared/emailTemplates.ts'
import { emailCampaignUrl } from '../_shared/emailFunnel.ts'
import {
  EMAIL_MARKETING_DOMAIN_ENV,
  EMAIL_REPLY_TO,
  emailMarketingDomain,
  emailMarketingSender,
} from '../_shared/emailSender.ts'
import { isWithinEmailSendWindow } from '../_shared/emailSendWindow.ts'
import { signEmailUnsubscribeToken } from '../_shared/emailTokens.ts'
import { emailUnsubscribeLinks } from '../_shared/emailUnsubscribe.ts'
import { membershipOf } from '../_shared/membership.ts'
// @deno-types="../_shared/engineBundle.d.ts"
import { challengeDayIndex } from '../_shared/engineBundle.mjs'
import { withSentry } from '../_shared/sentry.ts'

type Provider = 'asaas' | 'abacatepay' | 'stripe' | 'woovi'
type CandidateProvider = Provider | 'activity'
type Row = Record<string, unknown>

interface Candidate {
  userId: string
  email: string
  provider: CandidateProvider
  language: EmailLanguage
  attemptedAt: string
  attemptKey: string
  source: string
  sendLogCampaign: string
  variant?: EmailVariant
  trial?: TrialEndingFacts
}

interface Campaign {
  id: EmailCampaignId
}

interface CandidateDraft {
  userId: string
  provider: CandidateProvider
  attemptedAt: string
  attemptKey: string
  source: string
  sendLogCampaign: string
  variant?: EmailVariant
  trial?: TrialEndingFacts
}

interface CandidateState {
  suppressedUsers: Set<string>
  recentSenders: Set<string>
  sends: Row[]
  sendsByKey: Map<string, Row>
}


const DEFAULT_MAX_SENDS = 50
const HARD_MAX_SENDS = 100
const DEFAULT_SEND_DELAY_MS = 750
const HARD_MAX_SEND_DELAY_MS = 2_000
const DEFAULT_RUNTIME_MS = 40_000
const HARD_MAX_RUNTIME_MS = 50_000
const RESEND_REQUEST_TIMEOUT_MS = 10_000
const MAX_CANDIDATE_FETCH = 400
const DAY_MS = 24 * 60 * 60 * 1_000
const EMAIL_GLOBAL_COOLDOWN_DAYS = 7
const DAILY_LOST_COOLDOWN_DAYS = 14
const PIX_RENEWAL_WINDOW_DAYS = 4
const TRIAL_ENDING_COOLDOWN_DAYS = 1
const LOOKUP_CHUNK_SIZE = 100
const JOB_LEASE_TTL_SECONDS = Math.ceil((HARD_MAX_RUNTIME_MS + 15_000) / 1_000)
const SAMPLE_LIMIT = 20
const PROVIDERS = new Set<Provider>(['asaas', 'abacatepay', 'stripe', 'woovi'])
const CAMPAIGN_IDS = new Set<EmailCampaignId>(EMAIL_CAMPAIGN_IDS)
// A row of the control group counts as a send for every cooldown (migration 0192).
const SETTLED_SEND_STATUSES = ['sent', 'holdout']

function iso(v: unknown): string | null {
  const s = text(v)
  return s && !Number.isNaN(Date.parse(s)) ? s : null
}

function boundedIntEnv(
  name: string,
  fallback: number,
  min: number,
  max: number,
): number {
  const parsed = Number.parseInt(Deno.env.get(name) ?? '', 10)
  return Number.isFinite(parsed) ? Math.max(min, Math.min(max, parsed)) : fallback
}

function isEmailCampaignId(id: unknown): id is EmailCampaignId {
  return typeof id === 'string' && CAMPAIGN_IDS.has(id as EmailCampaignId)
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(value),
  )
  return Array.from(
    new Uint8Array(digest),
    (byte) => byte.toString(16).padStart(2, '0'),
  ).join('')
}

async function scopedSendLogCampaign(
  campaign: string,
  userId: string,
  scope: string,
): Promise<string> {
  const contentHash = await sha256Hex(
    JSON.stringify([campaign, userId, scope]),
  )
  return `${campaign}:${contentHash}`
}

function pixProvider(profile: Row): Provider | null {
  if (text(profile.woovi_customer_id) || text(profile.woovi_charge_id)) {
    return 'woovi'
  }
  if (
    text(profile.abacatepay_customer_id) || text(profile.abacatepay_checkout_id)
  ) return 'abacatepay'
  if (text(profile.asaas_customer_id) || text(profile.asaas_checkout_id)) {
    return 'asaas'
  }
  return null
}

function settledSend(send: Row): boolean {
  return SETTLED_SEND_STATUSES.includes(String(send.status))
}

function retryBlocked(send: Row, now: number): boolean {
  if (settledSend(send) || iso(send.dead_lettered_at)) return true
  const nextAttemptAt = iso(send.next_attempt_at)
  if (
    send.status === 'failed' && nextAttemptAt && Date.parse(nextAttemptAt) > now
  ) return true
  const claimedAt = iso(send.claimed_at)
  return send.status === 'pending' && !!claimedAt &&
    Date.parse(claimedAt) >= now - 15 * 60 * 1_000
}

function sendStateKey(userId: string, campaign: string): string {
  return `${userId}\u0000${campaign}`
}

async function memberUsers(
  admin: SupabaseClient,
  userIds: string[],
): Promise<Set<string>> {
  const paidUsers = new Set<string>()
  const uniqueIds = [...new Set(userIds)].sort()
  for (let offset = 0; offset < uniqueIds.length; offset += LOOKUP_CHUNK_SIZE) {
    const chunk = uniqueIds.slice(offset, offset + LOOKUP_CHUNK_SIZE)
    const { data, error } = await admin.from('profiles')
      .select('id,paid,paid_until')
      .in('id', chunk)
      .order('id', { ascending: true })
    if (error) {
      throw new Error(`candidate-membership:${error.message ?? error.code}`)
    }
    for (const raw of data ?? []) {
      const profile = record(raw)
      const userId = text(profile.id)
      if (userId && membershipOf(profile).active) paidUsers.add(userId)
    }
  }
  return paidUsers
}

async function candidateState(
  admin: SupabaseClient,
  userIds: string[],
  campaignPattern: string,
  cooldownIso: string,
  label: string,
): Promise<CandidateState> {
  const suppressedUsers = new Set<string>()
  const recentSenders = new Set<string>()
  const sends: Row[] = []
  const sendsByKey = new Map<string, Row>()
  const uniqueIds = [...new Set(userIds)].sort()
  for (let offset = 0; offset < uniqueIds.length; offset += LOOKUP_CHUNK_SIZE) {
    const chunk = uniqueIds.slice(offset, offset + LOOKUP_CHUNK_SIZE)
    const [suppressionsResult, campaignSendsResult, recentSendsResult] = await Promise.all([
      admin.from('email_suppressions')
        .select('user_id')
        .in('user_id', chunk)
        .order('user_id', { ascending: true }),
      admin.from('email_sends')
        .select(
          'user_id,campaign,status,claimed_at,sent_at,next_attempt_at,dead_lettered_at',
        )
        .in('user_id', chunk)
        .like('campaign', campaignPattern)
        .order('user_id', { ascending: true })
        .order('campaign', { ascending: true }),
      admin.from('email_sends')
        .select('user_id')
        .in('user_id', chunk)
        .in('status', SETTLED_SEND_STATUSES)
        .gte('sent_at', cooldownIso)
        .order('user_id', { ascending: true }),
    ])
    if (suppressionsResult.error) {
      throw new Error(
        `${label}-suppressions:${suppressionsResult.error.message ?? suppressionsResult.error.code}`,
      )
    }
    if (campaignSendsResult.error) {
      throw new Error(
        `${label}-sends:${campaignSendsResult.error.message ?? campaignSendsResult.error.code}`,
      )
    }
    if (recentSendsResult.error) {
      throw new Error(
        `${label}-cooldown:${recentSendsResult.error.message ?? recentSendsResult.error.code}`,
      )
    }
    for (const raw of suppressionsResult.data ?? []) {
      const userId = text(record(raw).user_id)
      if (userId) suppressedUsers.add(userId)
    }
    for (const raw of campaignSendsResult.data ?? []) {
      const send = record(raw)
      const userId = text(send.user_id)
      const campaign = text(send.campaign)
      if (!userId || !campaign) continue
      sends.push(send)
      sendsByKey.set(sendStateKey(userId, campaign), send)
    }
    for (const raw of recentSendsResult.data ?? []) {
      const userId = text(record(raw).user_id)
      if (userId) recentSenders.add(userId)
    }
  }
  return { suppressedUsers, recentSenders, sends, sendsByKey }
}

type EdgeBuiltCampaign = 'pix-renewal-v1' | 'trial-ending-v1' | 'member-expired-v1' | 'daily-lost-v1' | 'cta-winback-v1'

// The address and the language come from one SQL function, which answers only for the accounts
// that may get the campaign: a confirmed address and, in a sales campaign, not a school one.
async function hydrateCandidates(
  admin: SupabaseClient,
  drafts: CandidateDraft[],
  limit: number,
  campaign: EdgeBuiltCampaign,
): Promise<Candidate[]> {
  const candidates: Candidate[] = []
  for (
    let offset = 0;
    offset < drafts.length && candidates.length < limit;
    offset += LOOKUP_CHUNK_SIZE
  ) {
    const chunk = drafts.slice(offset, offset + LOOKUP_CHUNK_SIZE)
    const { data, error } = await admin.rpc('email_automation_recipients', {
      p_user_ids: chunk.map((draft) => draft.userId),
      p_campaign: campaign,
    })
    if (error) throw new Error(`${campaign}-recipients:${error.message ?? error.code}`)
    const recipients = new Map<string, { email: string; language: EmailLanguage }>()
    for (const raw of Array.isArray(data) ? data : []) {
      const row = record(raw)
      const userId = text(row.user_id)
      const email = text(row.email)
      if (userId && email) recipients.set(userId, { email, language: row.language === 'en' ? 'en' : 'pt' })
    }
    for (const draft of chunk) {
      const recipient = recipients.get(draft.userId)
      if (!recipient || candidates.length >= limit) continue
      candidates.push({
        userId: draft.userId,
        email: recipient.email,
        provider: draft.provider,
        language: recipient.language,
        attemptedAt: draft.attemptedAt,
        attemptKey: draft.attemptKey,
        source: draft.source,
        sendLogCampaign: draft.sendLogCampaign,
        variant: draft.variant,
        trial: draft.trial,
      })
    }
  }
  return candidates
}

async function pixCandidatesFromProfiles(
  admin: SupabaseClient,
  profiles: unknown[],
  campaign: 'pix-renewal-v1' | 'member-expired-v1',
  now: number,
  cooldownIso: string,
  limit: number,
): Promise<Candidate[]> {
  const rawDrafts = await Promise.all(
    profiles.map(async (raw): Promise<CandidateDraft | null> => {
      const profile = record(raw)
      const userId = text(profile.id)
      const paidUntilRaw = iso(profile.paid_until)
      const provider = pixProvider(profile)
      if (!userId || !paidUntilRaw || !provider) return null
      const paidUntil = new Date(Date.parse(paidUntilRaw)).toISOString()
      return {
        userId,
        provider,
        attemptedAt: paidUntil,
        attemptKey: `paid-until:${paidUntil}`,
        source: 'profiles.paid_until',
        sendLogCampaign: await scopedSendLogCampaign(
          campaign,
          userId,
          paidUntil,
        ),
      } satisfies CandidateDraft
    }),
  )
  const drafts = rawDrafts.filter((draft): draft is CandidateDraft => draft !== null)
  if (!drafts.length) return []
  const state = await candidateState(
    admin,
    drafts.map((draft) => draft.userId),
    `${campaign}:%`,
    cooldownIso,
    campaign,
  )
  const eligible = drafts.filter((draft) => {
    if (
      state.suppressedUsers.has(draft.userId) ||
      state.recentSenders.has(draft.userId)
    ) return false
    const existingSend = state.sendsByKey.get(
      sendStateKey(draft.userId, draft.sendLogCampaign),
    )
    return !existingSend || !retryBlocked(existingSend, now)
  })
  return hydrateCandidates(admin, eligible, limit, campaign)
}

async function pixRenewalCandidates(
  admin: SupabaseClient,
  limit: number,
): Promise<Candidate[]> {
  const now = Date.now()
  const nowIso = new Date(now).toISOString()
  const expiresByIso = new Date(now + PIX_RENEWAL_WINDOW_DAYS * DAY_MS)
    .toISOString()
  const cooldownIso = new Date(now - DAY_MS)
    .toISOString()
  const pageSize = Math.min(MAX_CANDIDATE_FETCH, Math.max(100, limit))
  const candidates: Candidate[] = []

  for (let from = 0; candidates.length < limit; from += pageSize) {
    const { data, error } = await admin
      .from('profiles')
      .select([
        'id',
        'paid_until',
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
      ].join(','))
      .eq('paid', true)
      .not('paid_until', 'is', null)
      .gt('paid_until', nowIso)
      .lte('paid_until', expiresByIso)
      .is('asaas_subscription_id', null)
      .is('abacatepay_subscription_id', null)
      .is('woovi_subscription_id', null)
      .is('native_store_platform', null)
      .or([
        'asaas_customer_id.not.is.null',
        'asaas_checkout_id.not.is.null',
        'abacatepay_customer_id.not.is.null',
        'abacatepay_checkout_id.not.is.null',
        'woovi_customer_id.not.is.null',
        'woovi_charge_id.not.is.null',
      ].join(','))
      .order('paid_until', { ascending: true })
      .order('id', { ascending: true })
      .range(from, from + pageSize - 1)
    if (error) {
      throw new Error(`pix-renewal-profiles:${error.message ?? error.code}`)
    }
    const profiles = Array.isArray(data) ? data : []
    candidates.push(
      ...await pixCandidatesFromProfiles(
        admin,
        profiles,
        'pix-renewal-v1',
        now,
        cooldownIso,
        limit - candidates.length,
      ),
    )
    if (profiles.length < pageSize) break
  }

  return candidates
}

// The free trial warning (docs/member-trial.md): every trial still running whose first charge is at
// most 2 days ahead, from the one SQL audience the push reads too. One email per trial: the send key
// is scoped by the first charge, as the Pix renewal reminder is by the paid period. The amount is the
// plan's in the catalog; a plan the catalog does not know gets no email (and a log line).
async function trialEndingCandidates(
  admin: SupabaseClient,
  limit: number,
): Promise<Candidate[]> {
  const now = Date.now()
  const cooldownIso = new Date(now - TRIAL_ENDING_COOLDOWN_DAYS * DAY_MS).toISOString()
  const { data, error } = await admin.rpc('membership_trial_reminders_due', {
    p_now: new Date(now).toISOString(),
  })
  if (error) throw new Error(`trial-ending-due:${error.message ?? error.code}`)
  const seenUsers = new Set<string>()
  const rawDrafts = await Promise.all(
    (Array.isArray(data) ? data : []).map(async (raw): Promise<CandidateDraft | null> => {
      const row = record(raw)
      const userId = text(row.user_id)
      const firstChargeRaw = iso(row.first_charge_at)
      const provider = row.provider === 'asaas' || row.provider === 'woovi' ? row.provider : null
      const plan = text(row.plan)
      if (!userId || !firstChargeRaw || !provider || !plan || seenUsers.has(userId)) return null
      seenUsers.add(userId)
      const catalog = Object.hasOwn(BR_CHECKOUT_PLANS, plan) ? BR_CHECKOUT_PLANS[plan as BrCheckoutPlanKey] : null
      if (!catalog || catalog.cycle !== 'monthly' || !(catalog.amount > 0)) {
        console.warn('[email-automation] trial-ending: plan outside the catalog', JSON.stringify({ plan }))
        return null
      }
      const firstChargeAt = new Date(Date.parse(firstChargeRaw)).toISOString()
      return {
        userId,
        provider,
        attemptedAt: firstChargeAt,
        attemptKey: `first-charge:${firstChargeAt}`,
        source: 'membership_trials.first_charge_at',
        sendLogCampaign: await scopedSendLogCampaign('trial-ending-v1', userId, firstChargeAt),
        trial: { firstChargeAt, amountBrl: catalog.amount, method: catalog.method },
      } satisfies CandidateDraft
    }),
  )
  const drafts = rawDrafts.filter((draft): draft is CandidateDraft => draft !== null)
  if (!drafts.length) return []
  const state = await candidateState(
    admin,
    drafts.map((draft) => draft.userId),
    'trial-ending-v1:%',
    cooldownIso,
    'trial-ending-v1',
  )
  const eligible = drafts.filter((draft) => {
    if (state.suppressedUsers.has(draft.userId) || state.recentSenders.has(draft.userId)) return false
    const existingSend = state.sendsByKey.get(sendStateKey(draft.userId, draft.sendLogCampaign))
    return !existingSend || !retryBlocked(existingSend, now)
  })
  return hydrateCandidates(admin, eligible, limit, 'trial-ending-v1')
}

async function memberExpiredCandidates(
  admin: SupabaseClient,
  limit: number,
): Promise<Candidate[]> {
  const now = Date.now()
  const nowIso = new Date(now).toISOString()
  const expiredAfterIso = new Date(now - 6 * DAY_MS).toISOString()
  const expiredBeforeIso = new Date(now - 2 * DAY_MS).toISOString()
  const cooldownIso = new Date(now - EMAIL_GLOBAL_COOLDOWN_DAYS * DAY_MS)
    .toISOString()
  const pageSize = Math.min(MAX_CANDIDATE_FETCH, Math.max(100, limit))
  const candidates: Candidate[] = []

  for (let from = 0; candidates.length < limit; from += pageSize) {
    const { data, error } = await admin
      .from('profiles')
      .select([
        'id',
        'paid_until',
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
      ].join(','))
      .not('paid_until', 'is', null)
      .gte('paid_until', expiredAfterIso)
      .lte('paid_until', expiredBeforeIso)
      .lt('paid_until', nowIso)
      .is('asaas_subscription_id', null)
      .is('abacatepay_subscription_id', null)
      .is('woovi_subscription_id', null)
      .is('native_store_platform', null)
      .or([
        'asaas_customer_id.not.is.null',
        'asaas_checkout_id.not.is.null',
        'abacatepay_customer_id.not.is.null',
        'abacatepay_checkout_id.not.is.null',
        'woovi_customer_id.not.is.null',
        'woovi_charge_id.not.is.null',
      ].join(','))
      .order('paid_until', { ascending: true })
      .order('id', { ascending: true })
      .range(from, from + pageSize - 1)
    if (error) {
      throw new Error(`member-expired-profiles:${error.message ?? error.code}`)
    }
    const profiles = Array.isArray(data) ? data : []
    candidates.push(
      ...await pixCandidatesFromProfiles(
        admin,
        profiles,
        'member-expired-v1',
        now,
        cooldownIso,
        limit - candidates.length,
      ),
    )
    if (profiles.length < pageSize) break
  }
  return candidates
}

async function welcomeCandidates(
  admin: SupabaseClient,
  campaign: 'welcome-d0-v1',
  limit: number,
): Promise<Candidate[]> {
  const { data, error } = await admin.rpc('email_welcome_candidates', {
    p_campaign: campaign, p_limit: limit,
  })
  if (error) throw new Error(`welcome-candidates:${error.message ?? error.code}`)
  return (Array.isArray(data) ? data : []).map((raw) => {
    const row = record(raw)
    return {
      userId: String(row.user_id), email: String(row.email), provider: 'activity' as const,
      language: row.language === 'en' ? 'en' as const : 'pt' as const,
      attemptedAt: String(row.attempted_at), attemptKey: `created-at:${row.attempted_at}`,
      source: 'auth.users.created_at', sendLogCampaign: campaign,
    }
  })
}

// The annual offer (0216). One SQL function holds the whole rule (membership_annual_switch_state) and
// answers the address and the language; claim_email_send asks the rule again before the send.
async function annualSwitchCandidates(
  admin: SupabaseClient,
  limit: number,
): Promise<Candidate[]> {
  const { data, error } = await admin.rpc('email_annual_switch_candidates', { p_limit: limit })
  if (error) throw new Error(`annual-switch-candidates:${error.message ?? error.code}`)
  const candidates: Candidate[] = []
  for (const raw of Array.isArray(data) ? data : []) {
    const row = record(raw)
    const userId = text(row.user_id)
    const email = text(row.email)
    const attemptedAt = iso(row.attempted_at)
    if (!userId || !email || !attemptedAt) continue
    candidates.push({
      userId, email, provider: 'activity', language: row.language === 'en' ? 'en' : 'pt',
      attemptedAt, attemptKey: `second-monthly-payment:${attemptedAt}`,
      source: 'billing_payments.second_monthly_payment', sendLogCampaign: 'annual-switch-v1',
    })
  }
  return candidates
}

async function dailyLostCandidates(
  admin: SupabaseClient,
  limit: number,
): Promise<Candidate[]> {
  const now = Date.now()
  const challengeDate = new Date((challengeDayIndex(now) - 1) * DAY_MS)
    .toISOString().slice(0, 10)
  const cooldownIso = new Date(now - EMAIL_GLOBAL_COOLDOWN_DAYS * DAY_MS)
    .toISOString()
  const dailyCooldownAt = now - DAILY_LOST_COOLDOWN_DAYS * DAY_MS
  const pageSize = Math.min(MAX_CANDIDATE_FETCH, Math.max(100, limit))
  const seenUsers = new Set<string>()
  const candidates: Candidate[] = []

  for (let from = 0; candidates.length < limit; from += pageSize) {
    const { data, error } = await admin.from('daily_challenge_scores')
      .select('user_id,challenge_date,created_at,won_title,is_perfect,verified')
      .eq('challenge_date', challengeDate)
      .eq('won_title', false)
      .eq('is_perfect', false)
      .or('verified.is.null,verified.eq.true')
      .order('created_at', { ascending: true })
      .order('user_id', { ascending: true })
      .range(from, from + pageSize - 1)
    if (error) {
      throw new Error(`daily-lost-scores:${error.message ?? error.code}`)
    }
    const scores = Array.isArray(data) ? data : []
    const rawDrafts = await Promise.all(
      scores.map(async (raw): Promise<CandidateDraft | null> => {
        const score = record(raw)
        const userId = text(score.user_id)
        const attemptedAtRaw = iso(score.created_at)
        if (!userId || !attemptedAtRaw || seenUsers.has(userId)) return null
        seenUsers.add(userId)
        const attemptedAt = new Date(Date.parse(attemptedAtRaw)).toISOString()
        return {
          userId,
          provider: 'activity',
          attemptedAt,
          attemptKey: `challenge-day:${challengeDate}`,
          source: 'daily_challenge_scores.challenge_date',
          sendLogCampaign: await scopedSendLogCampaign(
            'daily-lost-v1',
            userId,
            challengeDate,
          ),
        } satisfies CandidateDraft
      }),
    )
    const drafts = rawDrafts.filter((draft): draft is CandidateDraft => draft !== null)
    if (drafts.length) {
      const userIds = drafts.map((draft) => draft.userId)
      const [state, paidUsers] = await Promise.all([
        candidateState(
          admin,
          userIds,
          'daily-lost-v1%',
          cooldownIso,
          'daily-lost-v1',
        ),
        memberUsers(admin, userIds),
      ])
      const dailyCooldownUsers = new Set<string>()
      for (const send of state.sends) {
        const userId = text(send.user_id)
        const sentAt = iso(send.sent_at)
        if (
          userId && settledSend(send) && sentAt &&
          Date.parse(sentAt) >= dailyCooldownAt
        ) {
          dailyCooldownUsers.add(userId)
        }
      }
      const eligible = drafts.filter((draft) => {
        if (
          paidUsers.has(draft.userId) ||
          state.suppressedUsers.has(draft.userId) ||
          state.recentSenders.has(draft.userId) ||
          dailyCooldownUsers.has(draft.userId)
        ) return false
        const existingSend = state.sendsByKey.get(
          sendStateKey(draft.userId, draft.sendLogCampaign),
        )
        return !existingSend || !retryBlocked(existingSend, now)
      })
      candidates.push(
        ...await hydrateCandidates(
          admin,
          eligible,
          limit - candidates.length,
          'daily-lost-v1',
        ),
      )
    }
    if (scores.length < pageSize) break
  }
  return candidates
}

function ctaWinbackVariant(source: string): EmailVariant {
  return source === 'multiplayer_champions' || source === 'multiplayer_libertadores'
    ? 'b'
    : 'a'
}

async function recentMembershipCtaUsers(
  admin: SupabaseClient,
  userIds: string[],
  newerThanIso: string,
): Promise<Set<string>> {
  const recentUsers = new Set<string>()
  const uniqueIds = [...new Set(userIds)].sort()
  for (let offset = 0; offset < uniqueIds.length; offset += LOOKUP_CHUNK_SIZE) {
    const chunk = uniqueIds.slice(offset, offset + LOOKUP_CHUNK_SIZE)
    const { data, error } = await admin.from('membership_cta_events')
      .select('id,user_id,created_at')
      .in('user_id', chunk)
      .gt('created_at', newerThanIso)
      .order('user_id', { ascending: true })
      .order('created_at', { ascending: true })
      .order('id', { ascending: true })
    if (error) {
      throw new Error(`cta-winback-recent-events:${error.message ?? error.code}`)
    }
    for (const raw of data ?? []) {
      const userId = text(record(raw).user_id)
      if (userId) recentUsers.add(userId)
    }
  }
  return recentUsers
}

async function checkoutAttemptUsers(
  admin: SupabaseClient,
  userIds: string[],
  windowStartIso: string,
  windowEndIso: string,
): Promise<Set<string>> {
  const attemptedUsers = new Set<string>()
  const uniqueIds = [...new Set(userIds)].sort()
  for (let offset = 0; offset < uniqueIds.length; offset += LOOKUP_CHUNK_SIZE) {
    const chunk = uniqueIds.slice(offset, offset + LOOKUP_CHUNK_SIZE)
    const [attemptsResult, asaasSessionsResult] = await Promise.all([
      admin.from('billing_attempts')
        .select('user_id,provider,attempt_key,created_at')
        .in('user_id', chunk)
        .gte('created_at', windowStartIso)
        .lte('created_at', windowEndIso)
        .order('user_id', { ascending: true })
        .order('created_at', { ascending: true })
        .order('provider', { ascending: true })
        .order('attempt_key', { ascending: true }),
      admin.from('asaas_checkout_sessions')
        .select('user_id,checkout_id,created_at')
        .in('user_id', chunk)
        .gte('created_at', windowStartIso)
        .lte('created_at', windowEndIso)
        .order('user_id', { ascending: true })
        .order('created_at', { ascending: true })
        .order('checkout_id', { ascending: true }),
    ])
    if (attemptsResult.error) {
      throw new Error(
        `cta-winback-billing-attempts:${attemptsResult.error.message ?? attemptsResult.error.code}`,
      )
    }
    if (asaasSessionsResult.error) {
      throw new Error(
        `cta-winback-asaas-sessions:${asaasSessionsResult.error.message ?? asaasSessionsResult.error.code}`,
      )
    }
    for (const raw of [...(attemptsResult.data ?? []), ...(asaasSessionsResult.data ?? [])]) {
      const userId = text(record(raw).user_id)
      if (userId) attemptedUsers.add(userId)
    }
  }
  return attemptedUsers
}

async function ctaWinbackCandidates(
  admin: SupabaseClient,
  limit: number,
): Promise<Candidate[]> {
  const now = Date.now()
  const windowStartIso = new Date(now - 10 * DAY_MS).toISOString()
  const windowEndIso = new Date(now - 3 * DAY_MS).toISOString()
  const cooldownIso = new Date(now - EMAIL_GLOBAL_COOLDOWN_DAYS * DAY_MS)
    .toISOString()
  const pageSize = Math.min(MAX_CANDIDATE_FETCH, Math.max(100, limit))
  const seenUsers = new Set<string>()
  const candidates: Candidate[] = []

  for (let from = 0; candidates.length < limit; from += pageSize) {
    const { data, error } = await admin.from('membership_cta_events')
      .select('id,user_id,source,created_at')
      .gte('created_at', windowStartIso)
      .lte('created_at', windowEndIso)
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .range(from, from + pageSize - 1)
    if (error) {
      throw new Error(`cta-winback-events:${error.message ?? error.code}`)
    }
    const events = Array.isArray(data) ? data : []
    const drafts: CandidateDraft[] = []
    for (const raw of events) {
      const event = record(raw)
      const userId = text(event.user_id)
      const source = text(event.source)
      const attemptedAtRaw = iso(event.created_at)
      const eventId = typeof event.id === 'string' || typeof event.id === 'number'
        ? String(event.id)
        : null
      if (
        !userId || !source || !attemptedAtRaw || !eventId ||
        seenUsers.has(userId)
      ) continue
      seenUsers.add(userId)
      const attemptedAt = new Date(Date.parse(attemptedAtRaw)).toISOString()
      drafts.push({
        userId,
        provider: 'activity',
        attemptedAt,
        attemptKey: `membership-cta:${eventId}`,
        source,
        sendLogCampaign: 'cta-winback-v1',
        variant: ctaWinbackVariant(source),
      })
    }

    if (drafts.length) {
      const userIds = drafts.map((draft) => draft.userId)
      const [state, paidUsers, recentCtaUsers, checkoutUsers] = await Promise.all([
        candidateState(
          admin,
          userIds,
          'cta-winback-v1',
          cooldownIso,
          'cta-winback-v1',
        ),
        memberUsers(admin, userIds),
        recentMembershipCtaUsers(admin, userIds, windowEndIso),
        checkoutAttemptUsers(admin, userIds, windowStartIso, windowEndIso),
      ])
      const eligible = drafts.filter((draft) => {
        if (
          paidUsers.has(draft.userId) ||
          recentCtaUsers.has(draft.userId) ||
          checkoutUsers.has(draft.userId) ||
          state.suppressedUsers.has(draft.userId) ||
          state.recentSenders.has(draft.userId)
        ) return false
        const existingSend = state.sendsByKey.get(
          sendStateKey(draft.userId, draft.sendLogCampaign),
        )
        return !existingSend || !retryBlocked(existingSend, now)
      })
      candidates.push(
        ...await hydrateCandidates(
          admin,
          eligible,
          limit - candidates.length,
          'cta-winback-v1',
        ),
      )
    }
    if (events.length < pageSize) break
  }
  return candidates
}

async function campaignCandidates(
  admin: SupabaseClient,
  campaign: EmailCampaignId,
  limit: number,
): Promise<Candidate[]> {
  const safeLimit = Math.max(1, Math.min(MAX_CANDIDATE_FETCH, limit))
  if (campaign === 'pix-renewal-v1') {
    return pixRenewalCandidates(admin, safeLimit)
  }
  if (campaign === 'trial-ending-v1') {
    return trialEndingCandidates(admin, safeLimit)
  }
  if (campaign === 'member-expired-v1') {
    return memberExpiredCandidates(admin, safeLimit)
  }
  if (campaign === 'daily-lost-v1') {
    return dailyLostCandidates(admin, safeLimit)
  }
  if (campaign === 'cta-winback-v1') {
    return ctaWinbackCandidates(admin, safeLimit)
  }
  if (campaign === 'welcome-d0-v1') {
    return welcomeCandidates(admin, campaign, safeLimit)
  }
  if (campaign === 'annual-switch-v1') {
    return annualSwitchCandidates(admin, safeLimit)
  }
  const { data, error } = await admin.rpc('email_automation_candidates', {
    p_campaign: campaign,
    p_limit: safeLimit,
  })
  if (error) {
    throw new Error(
      `email-automation-candidates:${error.message ?? error.code}`,
    )
  }
  if (!Array.isArray(data)) return []
  const candidates: Candidate[] = []
  for (const raw of data) {
    const row = record(raw)
    const userId = text(row.user_id)
    const email = text(row.email)
    const candidateProvider = row.provider === 'activity' || PROVIDERS.has(row.provider as Provider)
      ? row.provider as CandidateProvider
      : null
    const language = row.language === 'en' ? 'en' : row.language === 'pt' ? 'pt' : null
    const attemptedAt = iso(row.attempted_at)
    const attemptKey = text(row.attempt_key)
    const source = text(row.source)
    const variant = row.variant === 'a' || row.variant === 'b' ? row.variant : undefined
    if (
      !userId || !email || !candidateProvider || !language || !attemptedAt ||
      !attemptKey || !source
    ) continue
    candidates.push({
      userId,
      email,
      provider: candidateProvider,
      language,
      attemptedAt,
      attemptKey,
      source,
      sendLogCampaign: campaign,
      variant,
    })
  }
  const paidUsers = await memberUsers(
    admin,
    candidates.map((candidate) => candidate.userId),
  )
  return candidates.filter((candidate) => !paidUsers.has(candidate.userId))
}

// welcome-d2-v1, welcome-d5-v1 and active-nonmember-v1 are off (email review, 18/11/2026). A
// campaign that is not on this list cannot be sent, not even by naming it in the request.
const CAMPAIGNS: Campaign[] = [
  { id: 'checkout-abandoned-v1' },
  { id: 'pix-renewal-v1' },
  { id: 'trial-ending-v1' },
  { id: 'daily-lost-v1' },
  { id: 'welcome-d0-v1' },
  { id: 'member-expired-v1' },
  { id: 'cta-winback-v1' },
  { id: 'annual-switch-v1' },
]

async function requestOptions(
  req: Request,
): Promise<{ dryRun: boolean; campaignIds: Set<EmailCampaignId> | null }> {
  let body: Row = {}
  if (req.method !== 'GET') {
    const raw = await req.text()
    if (raw.trim()) body = record(JSON.parse(raw))
  }
  const url = new URL(req.url)
  const dryRun = body.dry_run === true ||
    url.searchParams.get('dry_run') === 'true'
  const rawCampaigns = Array.isArray(body.campaigns) ? body.campaigns : body.campaign ? [body.campaign] : null
  const campaignIds = rawCampaigns ? new Set(rawCampaigns.filter(isEmailCampaignId)) : null
  return { dryRun, campaignIds }
}

function emptyVariantCounts(campaign: EmailCampaignId): Record<string, number> {
  return campaign === 'cta-winback-v1'
    ? { a: 0, b: 0 }
    : { none: 0 }
}

function candidateVariantKey(candidate: Candidate): string {
  return candidate.variant ?? 'none'
}

function countVariants(
  campaign: EmailCampaignId,
  candidates: Candidate[],
): Record<string, number> {
  const counts = emptyVariantCounts(campaign)
  for (const candidate of candidates) {
    const key = candidateVariantKey(candidate)
    counts[key] = (counts[key] ?? 0) + 1
  }
  return counts
}

function incrementVariantCount(
  counts: Record<string, number>,
  candidate: Candidate,
): void {
  const key = candidateVariantKey(candidate)
  counts[key] = (counts[key] ?? 0) + 1
}

function candidateSample(candidate: Candidate): Row {
  return {
    userId: candidate.userId,
    email: candidate.email,
    provider: candidate.provider,
    language: candidate.language,
    attemptedAt: candidate.attemptedAt,
    source: candidate.source,
    variant: candidate.variant ?? null,
  }
}

async function responsePayload(res: Response): Promise<unknown> {
  const raw = await res.text()
  if (!raw) return null
  try {
    return JSON.parse(raw)
  } catch {
    return raw
  }
}

function providerError(data: unknown): string {
  if (typeof data === 'string' && data.trim()) return data
  const row = record(data)
  return text(row.message) ?? text(row.error) ?? JSON.stringify(data)
}

async function sendResend(args: {
  apiKey: string
  from: string
  to: string
  subject: string
  html: string
  textBody: string
  headers: Record<string, string>
  campaign: string
  userId: string
  sendId: string
  idempotencyKey: string
  timeoutMs: number
}): Promise<string | null> {
  const controller = new AbortController()
  const timeout = setTimeout(
    () => controller.abort(),
    Math.max(1, args.timeoutMs),
  )
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      signal: controller.signal,
      headers: {
        Authorization: `Bearer ${args.apiKey}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': args.idempotencyKey,
      },
      body: JSON.stringify({
        from: args.from,
        to: args.to,
        // A reply reaches a person. The sender address itself receives nothing.
        reply_to: EMAIL_REPLY_TO,
        subject: args.subject,
        html: args.html,
        text: args.textBody,
        headers: args.headers,
        tags: [
          { name: 'campaign', value: args.campaign },
          { name: 'user_id', value: args.userId },
          // The provider webhook returns the tag, which names the email_sends row of this email.
          { name: 'send_id', value: args.sendId },
        ],
      }),
    })
    const data = await responsePayload(res)
    if (!res.ok) throw new Error(`resend:${res.status}:${providerError(data)}`)
    return text(record(data).id)
  } finally {
    clearTimeout(timeout)
  }
}

Deno.serve(withSentry('email-automation', async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  let leaseAdmin: SupabaseClient | null = null
  let leaseToken: string | null = null
  try {
    if (!isCronAuthorizedRequest(req)) {
      return json({ ok: false, error: 'unauthorized' }, 401)
    }

    const { dryRun, campaignIds } = await requestOptions(req)
    // Checked before the job lease and before any query: a night run does nothing at all.
    if (!dryRun && !isWithinEmailSendWindow(Date.now())) {
      return json({
        ok: true,
        dryRun,
        skipped: 'outside-send-window',
        results: [],
      })
    }
    const admin = createClient(
      requiredEnv('SUPABASE_URL'),
      requiredEnv('SUPABASE_SERVICE_ROLE_KEY'),
      { auth: { persistSession: false } },
    )
    const requestedLeaseToken = crypto.randomUUID()
    const { data: leaseAcquired, error: leaseError } = await admin.rpc('claim_email_automation_job', {
        p_lease_token: requestedLeaseToken,
        p_ttl_seconds: JOB_LEASE_TTL_SECONDS,
      })
    if (leaseError) {
      throw new Error(
        `claim-email-automation-job:${leaseError.message ?? leaseError.code}`,
      )
    }
    if (leaseAcquired !== true) {
      return json({
        ok: true,
        dryRun,
        skipped: 'job-already-running',
        results: [],
      })
    }
    leaseAdmin = admin
    leaseToken = requestedLeaseToken
    const startedAt = Date.now()
    const maxSends = boundedIntEnv('EMAIL_AUTOMATION_MAX_SENDS',
      DEFAULT_MAX_SENDS,
      1,
      HARD_MAX_SENDS,
    )
    const delayMs = boundedIntEnv('EMAIL_AUTOMATION_SEND_DELAY_MS',
      DEFAULT_SEND_DELAY_MS,
      100,
      HARD_MAX_SEND_DELAY_MS,
    )
    const runtimeMs = boundedIntEnv('EMAIL_AUTOMATION_RUNTIME_MS',
      DEFAULT_RUNTIME_MS,
      5_000,
      HARD_MAX_RUNTIME_MS,
    )
    const deadline = startedAt + runtimeMs
    const resendApiKey = dryRun ? null : requiredEnv('RESEND_API_KEY')
    const unsubscribeSecret = dryRun ? null : requiredEnv('EMAIL_UNSUB_SECRET')
    const supabaseUrl = requiredEnv('SUPABASE_URL')
    // The domain the automations send from: the login domain until the secret names another one.
    const senderDomain = emailMarketingDomain(Deno.env.get(EMAIL_MARKETING_DOMAIN_ENV))

    const activeCampaigns = CAMPAIGNS.filter((campaign) => !campaignIds || campaignIds.has(campaign.id))
    const results = []
    let remainingSends = maxSends
    let runtimeExhausted = false
    for (
      let campaignIndex = 0;
      campaignIndex < activeCampaigns.length;
      campaignIndex++
    ) {
      const campaign = activeCampaigns[campaignIndex]
      const campaignsLeft = activeCampaigns.length - campaignIndex
      const campaignBudget = remainingSends > 0 ? Math.ceil(remainingSends / campaignsLeft) : 0
      if (campaignBudget === 0 || Date.now() >= deadline) {
        runtimeExhausted ||= Date.now() >= deadline
        results.push({
          campaign: campaign.id,
          eligible: 0,
          attempted: 0,
          sent: 0,
          failed: 0,
          skipped: runtimeExhausted ? 'runtime-budget' : 'send-budget',
        })
        continue
      }
      try {
        const candidateFetchLimit = Math.min(
          MAX_CANDIDATE_FETCH,
          Math.max(campaignBudget, campaignBudget * 4),
        )
        const candidates = await campaignCandidates(
          admin,
          campaign.id,
          candidateFetchLimit,
        )
        const selected = candidates.slice(0, campaignBudget)
        if (dryRun) {
          remainingSends -= selected.length
          results.push({
            campaign: campaign.id,
            count: candidates.length,
            candidateFetchLimit,
            truncated: candidates.length === candidateFetchLimit,
            variantCounts: countVariants(campaign.id, candidates),
            wouldSendThisRun: selected.length,
            wouldSendThisRunVariantCounts: countVariants(campaign.id, selected),
            sample: selected.slice(0, SAMPLE_LIMIT).map(candidateSample),
          })
          continue
        }

        let sent = 0
        let attempted = 0
        let claimSkipped = 0
        const attemptedCandidates: Candidate[] = []
        const sentVariantCounts = emptyVariantCounts(campaign.id)
        const failures = []
        for (
          let index = 0;
          index < candidates.length && attempted < campaignBudget;
          index++
        ) {
          if (remainingSends <= 0 || Date.now() >= deadline) {
            runtimeExhausted ||= Date.now() >= deadline
            break
          }
          const candidate = candidates[index]
          let claimId: string | null = null
          let attemptedCall = false
          try {
            const { data: claim, error: claimError } = await admin.rpc('claim_email_send', {
                p_user_id: candidate.userId,
                p_campaign: candidate.sendLogCampaign,
                p_variant: candidate.variant ?? null,
              }).maybeSingle()
            if (claimError) {
              throw new Error(
                `claim-email-send:${claimError.message ?? claimError.code}`,
              )
            }
            claimId = text(record(claim).id)
            // No row: another runner owns it, it was already sent, the account went into the
            // control group, or the claim refused it (unsubscribed, member, cooldown, address).
            if (!claimId) {
              claimSkipped++
              continue
            }
            const claimRow = record(Array.isArray(claim) ? claim[0] : claim)
            const attributionToken = text(claimRow.attribution_token)
            if (!attributionToken) throw new Error('missing-email-attribution-token:apply-email-funnel-migration')
            const { error: trackingError } = await admin.from('email_sends').update({ funnel_version: 'v2' }).eq('id', claimId)
            if (trackingError) throw new Error(`email-funnel-prepare:${trackingError.message}`)
            // The send id makes the token the same on every retry of this send, so the provider's
            // idempotency key sees the same body (a token with the clock made retries fail with 409).
            const token = await signEmailUnsubscribeToken(
              candidate.userId,
              campaign.id,
              unsubscribeSecret!,
              claimId,
            )
            const unsubscribe = emailUnsubscribeLinks(supabaseUrl, token, candidate.language)
            const rendered = renderEmailTemplate(campaign.id, candidate.language, {
              ctaUrl: emailCampaignUrl(campaign.id, candidate.language, attributionToken, candidate.variant),
              unsubscribeUrl: unsubscribe.pageUrl, variant: candidate.variant, trial: candidate.trial,
            })
            const remainingRuntimeMs = deadline - Date.now()
            if (remainingRuntimeMs <= 0) {
              runtimeExhausted = true
              const { error: releaseError } = await admin.rpc('complete_email_send', {
                  p_id: claimId,
                  p_sent: false,
                  p_provider_message_id: null,
                  p_error: 'runtime-budget-exhausted',
                })
              if (releaseError) {
                console.warn(
                  '[email-automation] failed to release runtime-exhausted claim',
                  claimId,
                  releaseError.message,
                )
              }
              break
            }
            attemptedCall = true
            attempted++
            remainingSends--
            attemptedCandidates.push(candidate)
            const resendId = await sendResend({
              apiKey: resendApiKey!,
              from: emailMarketingSender(candidate.language, senderDomain),
              to: candidate.email,
              subject: rendered.subject,
              html: rendered.html,
              textBody: rendered.text,
              headers: unsubscribe.headers,
              campaign: campaign.id,
              userId: candidate.userId,
              sendId: claimId,
              idempotencyKey: claimId,
              timeoutMs: Math.min(
                RESEND_REQUEST_TIMEOUT_MS,
                remainingRuntimeMs,
              ),
            })
            const { error: completeError } = await admin.rpc('complete_email_send', {
                p_id: claimId,
                p_sent: true,
                p_provider_message_id: resendId,
                p_error: null,
              })
            if (completeError) {
              throw new Error(
                `complete-email-send:${completeError.message ?? completeError.code}`,
              )
            }
            sent++
            incrementVariantCount(sentVariantCounts, candidate)
            console.info(
              '[email-automation] sent',
              JSON.stringify({
                campaign: campaign.id,
                provider: candidate.provider,
                variant: candidate.variant ?? null,
                resendId,
              }),
            )
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error)
            if (claimId) {
              const { error: settleError } = await admin.rpc('complete_email_send', {
                  p_id: claimId,
                  p_sent: false,
                  p_provider_message_id: null,
                  p_error: message,
                })
              if (settleError) {
                console.warn(
                  '[email-automation] failed to settle outbox',
                  claimId,
                  settleError.message,
                )
              }
            }
            failures.push({
              userId: candidate.userId,
              provider: candidate.provider,
              variant: candidate.variant ?? null,
              error: message,
            })
          }
          if (
            attemptedCall && remainingSends > 0 && attempted < campaignBudget &&
            index < candidates.length - 1
          ) {
            const sleepMs = Math.min(
              delayMs,
              Math.max(0, deadline - Date.now()),
            )
            if (sleepMs > 0) await sleep(sleepMs)
            if (Date.now() >= deadline) runtimeExhausted = true
          }
        }
        results.push({
          campaign: campaign.id,
          eligible: candidates.length,
          candidateFetchLimit,
          truncated: candidates.length === candidateFetchLimit,
          eligibleVariantCounts: countVariants(campaign.id, candidates),
          attempted,
          attemptedVariantCounts: countVariants(
            campaign.id,
            attemptedCandidates,
          ),
          sent,
          sentVariantCounts,
          claimSkipped,
          failed: failures.length,
          failures: failures.slice(0, SAMPLE_LIMIT),
        })
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        console.error(
          '[email-automation] campaign failed',
          campaign.id,
          message,
        )
        results.push({
          campaign: campaign.id,
          eligible: 0,
          attempted: 0,
          sent: 0,
          failed: 1,
          error: message,
        })
      }
    }

    return json({
      ok: true,
      dryRun,
      senderDomain,
      replyTo: EMAIL_REPLY_TO,
      maxSends,
      remainingSends,
      runtimeMs,
      runtimeExhausted,
      elapsedMs: Date.now() - startedAt,
      results,
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    console.error('[email-automation]', message)
    return json({ ok: false, error: message }, 400)
  } finally {
    if (leaseAdmin && leaseToken) {
      try {
        const { error } = await leaseAdmin.rpc('release_email_automation_job', {
          p_lease_token: leaseToken,
        })
        if (error) {
          console.warn(
            '[email-automation] failed to release job lease',
            error.message ?? error.code,
          )
        }
      } catch (error) {
        console.warn(
          '[email-automation] failed to release job lease',
          error instanceof Error ? error.message : String(error),
        )
      }
    }
  }
}))
