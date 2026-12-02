import { readdirSync, readFileSync } from 'fs'
import { resolve } from 'path'
import { describe, expect, it } from 'vitest'

import {
  EMAIL_SEND_WINDOW_END_HOUR,
  EMAIL_SEND_WINDOW_START_HOUR,
  isWithinEmailSendWindow,
} from '../supabase/functions/_shared/emailSendWindow'
import { EMAIL_CAMPAIGN_IDS } from '../supabase/functions/_shared/emailTemplates'

const rootDir = resolve(__dirname, '..')
const read = (path: string) => readFileSync(resolve(rootDir, path), 'utf8')

/** The body of the latest definition of a function across the migrations, and its file. */
function latestDefinition(name: string): { file: string; body: string } {
  const files = readdirSync(resolve(rootDir, 'supabase/migrations')).filter((file) => file.endsWith('.sql')).sort()
  let found: { file: string; body: string } | null = null
  for (const file of files) {
    const sql = read(`supabase/migrations/${file}`)
    const pattern = new RegExp(`create (?:or replace )?function public\\.${name}\\(`, 'g')
    for (const match of sql.matchAll(pattern)) {
      found = { file, body: sql.slice(match.index, sql.indexOf('\n$$;', match.index)) }
    }
  }
  if (!found) throw new Error(`no migration defines ${name}`)
  return found
}

describe('bounded email automation', () => {
  it('maintains compact indexed candidate state and exposes it only to the service role', () => {
    const sql = read('supabase/migrations/0037_bounded_email_candidates.sql')

    expect(sql).toContain('create table if not exists public.email_automation_candidate_state')
    expect(sql).toContain('primary key (user_id, campaign)')
    expect(sql).toContain('email_automation_candidate_due_idx')
    expect(sql).toContain('create or replace function public.email_automation_candidates')
    expect(sql).toContain("if coalesce(auth.role() = 'service_role', false) is not true")
    expect(sql).toContain('limit greatest(1, least(coalesce(p_limit, 100), 400))')
    expect(sql).toContain('revoke execute on function public.email_automation_candidates(text, integer)')
    expect(sql).toContain('grant execute on function public.email_automation_candidates(text, integer)')
    expect(sql).toContain('to service_role')
  })

  it('serializes workers and counts completed failures rather than crashable claims', () => {
    const sql = read('supabase/migrations/0037_bounded_email_candidates.sql')

    expect(sql).toContain('create table if not exists public.email_automation_job_lease')
    expect(sql).toContain('create or replace function public.claim_email_automation_job')
    expect(sql).toContain('public.email_automation_job_lease.lease_until <= now()')
    expect(sql).toContain('create or replace function public.release_email_automation_job')
    expect(sql).toContain('add column if not exists next_attempt_at timestamptz')
    expect(sql).toContain('add column if not exists dead_lettered_at timestamptz')
    expect(sql).toContain("update public.email_sends set attempts = 0, dead_lettered_at = null\nwhere status = 'pending'")
    expect(sql).toContain('public.email_sends.dead_lettered_at is null')
    expect(sql).toContain('retry.dead_lettered_at is not null')
    expect(sql).toContain("p_user_id, p_campaign, p_variant, 'pending', now(), now(), 0")
    expect(sql).not.toContain('attempts = public.email_sends.attempts + 1')
    expect(sql).toContain('else attempts + 1')
    expect(sql).toContain('attempts >= 4 then now()')
    expect(sql).toContain('power(2, attempts)')
    expect(sql).toContain("p_error = 'runtime-budget-exhausted'")
  })

  it('queues each activity source and removes sent, suppressed, or paid candidates', () => {
    const sql = read('supabase/migrations/0037_bounded_email_candidates.sql')

    expect(sql).toContain('queue_email_candidate_from_billing_attempt')
    expect(sql).toContain('queue_email_candidate_from_asaas_session')
    expect(sql).toContain('queue_email_candidate_from_daily_activity')
    expect(sql).toContain('queue_email_candidate_from_multiplayer_activity')
    expect(sql).toContain('remove_paid_email_candidates')
    expect(sql).toContain('remove_sent_email_candidate')
    expect(sql).toContain('remove_suppressed_email_candidates')
    expect(sql).toContain("recent.sent_at >= now() - interval '7 days'")
  })

  it('holds active nonmembers for seven account days without changing campaign activity windows', () => {
    const sql = read('supabase/migrations/0072_active_nonmember_account_age.sql')

    expect(sql).toContain(
      "(p_campaign = 'checkout-abandoned-v1' and candidate.attempted_at <= now() - interval '1 day')",
    )
    expect(sql).toContain(
      "or (p_campaign = 'active-nonmember-v1' and candidate.attempted_at >= now() - interval '21 days'\n" +
        "        and users.created_at <= now() - interval '7 days')",
    )
  })

  it('uses one capped send/runtime budget without bulk auth or table scans in Edge', () => {
    const fn = read('supabase/functions/email-automation/index.ts')

    expect(fn).toContain("admin.rpc('email_automation_candidates'")
    expect(fn).toContain("select('id,paid,paid_until')")
    expect(fn).toContain('membershipOf(profile).active')
    expect(fn).not.toContain('auth.admin.listUsers')
    expect(fn).not.toContain('pagedRows')
    expect(fn).not.toContain('.range(from, to)')
    expect(fn).toContain('const HARD_MAX_SENDS = 100')
    expect(fn).toContain('const HARD_MAX_RUNTIME_MS = 50_000')
    expect(fn).toContain("boundedIntEnv('EMAIL_AUTOMATION_MAX_SENDS'")
    expect(fn).toContain("boundedIntEnv('EMAIL_AUTOMATION_RUNTIME_MS'")
    expect(fn).toContain('remainingSends--')
    expect(fn).toContain('Date.now() >= deadline')
    expect(fn).toContain('const controller = new AbortController()')
    expect(fn).toContain('signal: controller.signal')
    expect(fn).toContain("admin.rpc('claim_email_automation_job'")
    expect(fn).toContain("skipped: 'job-already-running'")
    expect(fn).toContain("leaseAdmin.rpc('release_email_automation_job'")
  })

  it('recognizes Woovi candidates while keeping recurring PIX out of renewal emails', () => {
    const fn = read('supabase/functions/email-automation/index.ts')
    const sql = read('supabase/migrations/0112_woovi_billing.sql')

    expect(fn).toContain("type Provider = 'asaas' | 'abacatepay' | 'stripe' | 'woovi'")
    expect(fn).toContain("const PROVIDERS = new Set<Provider>(['asaas', 'abacatepay', 'stripe', 'woovi'])")
    expect(fn).toContain("return 'woovi'")
    expect(fn.match(/\.is\('woovi_subscription_id', null\)/g)).toHaveLength(2)
    expect(fn.match(/'woovi_charge_id\.not\.is\.null'/g)).toHaveLength(2)
    expect(sql).toContain("check (provider in ('asaas', 'abacatepay', 'stripe', 'woovi', 'activity'))")
    expect(sql).toContain("p_provider not in ('asaas', 'abacatepay', 'stripe', 'woovi', 'activity')")
    expect(sql).toContain("new.provider not in ('asaas', 'abacatepay', 'stripe', 'woovi')")
    expect(sql).toContain("attempt.provider = 'woovi'")
  })
})

describe('email delivery hygiene (migration 0192)', () => {
  const sql = read('supabase/migrations/0192_email_delivery_hygiene.sql')
  const fn = read('supabase/functions/email-automation/index.ts')
  const body = (name: string) => {
    const start = sql.indexOf(`create or replace function public.${name}(`)
    if (start < 0) throw new Error(`0192 does not define ${name}`)
    return sql.slice(start, sql.indexOf('\n$$;', start))
  }

  it('opens the sending window at 9h and closes it at 21h, Brasília time, every day of the year', () => {
    expect([EMAIL_SEND_WINDOW_START_HOUR, EMAIL_SEND_WINDOW_END_HOUR]).toEqual([9, 21])
    const at = (iso: string) => isWithinEmailSendWindow(Date.parse(iso))
    // Brasília is UTC-3 all year (no daylight saving time since 2019).
    for (const day of ['2026-01-15', '2026-07-15', '2026-11-18', '2026-12-31']) {
      expect(at(`${day}T11:59:59.999Z`), day).toBe(false)
      expect(at(`${day}T12:00:00.000Z`), day).toBe(true)
      expect(at(`${day}T23:59:59.999Z`), day).toBe(true)
    }
    expect(at('2026-11-19T00:00:00.000Z')).toBe(false)
    const open = Array.from({ length: 24 }, (_, hour) => at(`2026-11-18T${String(hour).padStart(2, '0')}:23:00Z`))
    // The hourly cron fires at :23. 12 of its 24 runs send: 09:23 to 20:23 in Brasília.
    expect(open.filter(Boolean)).toHaveLength(12)
    expect(open.indexOf(true)).toBe(12)
    expect(open.lastIndexOf(true)).toBe(23)
  })

  it('checks the window before the job lease and lets a dry run through', () => {
    const gate = fn.indexOf("if (!dryRun && !isWithinEmailSendWindow(Date.now())) {")
    expect(gate).toBeGreaterThan(fn.indexOf('if (!isCronAuthorizedRequest(req)) {'))
    expect(gate).toBeLessThan(fn.indexOf("admin.rpc('claim_email_automation_job'"))
    expect(fn).toContain("skipped: 'outside-send-window'")
  })

  it('keeps welcome-d2, welcome-d5 and active-nonmember out of the campaign list', () => {
    const list = fn.slice(fn.indexOf('const CAMPAIGNS: Campaign[] = ['), fn.indexOf('async function requestOptions('))
    expect(list.match(/\{ id: '[a-z0-9-]+' \}/g)).toEqual([
      "{ id: 'checkout-abandoned-v1' }",
      "{ id: 'pix-renewal-v1' }",
      "{ id: 'trial-ending-v1' }",
      "{ id: 'daily-lost-v1' }",
      "{ id: 'welcome-d0-v1' }",
      "{ id: 'member-expired-v1' }",
      "{ id: 'cta-winback-v1' }",
      "{ id: 'annual-switch-v1' }",
    ])
    for (const off of ['welcome-d2-v1', 'welcome-d5-v1', 'active-nonmember-v1']) {
      expect(fn.replace(/^\s*\/\/.*$/gm, ''), off).not.toContain(off)
    }
    expect(fn).toContain('const activeCampaigns = CAMPAIGNS.filter((campaign) => !campaignIds || campaignIds.has(campaign.id))')
  })

  it('signs the unsubscribe token after the claim, with the send id, and sends the one-click headers', () => {
    const claim = fn.indexOf("admin.rpc('claim_email_send'")
    const sign = fn.indexOf('await signEmailUnsubscribeToken(')
    expect(claim).toBeGreaterThan(0)
    expect(sign).toBeGreaterThan(claim)
    expect(fn.slice(sign, sign + 220)).toContain('claimId,')
    expect(fn).toContain('const unsubscribe = emailUnsubscribeLinks(supabaseUrl, token, candidate.language)')
    expect(fn).toContain('unsubscribeUrl: unsubscribe.pageUrl')
    expect(fn).toContain('headers: unsubscribe.headers,')
    expect(fn).toContain('headers: args.headers,')
    expect(fn).toContain('from: emailMarketingSender(candidate.language, senderDomain),')
    expect(fn).toContain('const senderDomain = emailMarketingDomain(Deno.env.get(EMAIL_MARKETING_DOMAIN_ENV))')
    expect(fn).toContain('reply_to: EMAIL_REPLY_TO,')
    expect(fn).not.toMatch(/trinta e oito|thirty-eight/)
  })

  it('reads the recipients of the Edge-built campaigns from SQL, never one Auth call per account', () => {
    expect(fn).toContain("admin.rpc('email_automation_recipients', {")
    expect(fn).not.toContain('auth.admin')
    expect(fn.match(/hydrateCandidates\(/g)).toHaveLength(5)
    expect(fn).toContain("const SETTLED_SEND_STATUSES = ['sent', 'holdout']")
    expect(fn).toContain(".in('status', SETTLED_SEND_STATUSES)")
  })

  it('requires a confirmed address in the claim and in every candidate list', () => {
    expect(body('claim_email_send')).toContain("if v_confirmed_at is null or nullif(btrim(v_email), '') is null then return; end if;")
    expect(body('email_welcome_candidates')).toContain('and u.email_confirmed_at is not null')
    expect(body('email_automation_candidates')).toContain('and users.email_confirmed_at is not null')
    expect(body('email_automation_recipients')).toContain('and auth_user.email_confirmed_at is not null')
  })

  it('keeps sales email away from school addresses and lets the Pix renewal reminder through', () => {
    expect(body('email_campaign_is_account_notice')).toContain("split_part(p_campaign, ':', 1) = 'pix-renewal-v1'")
    expect(body('claim_email_send')).toContain(
      'if not public.email_campaign_is_account_notice(p_campaign)\n     and public.email_is_school_address(v_email) then',
    )
    expect(body('email_welcome_candidates')).toContain('and not public.email_is_school_address(u.email)')
    expect(body('email_automation_candidates')).toContain('and not public.email_is_school_address(users.email)')
    expect(body('email_automation_recipients')).toContain(
      'public.email_campaign_is_account_notice(p_campaign)\n      or not public.email_is_school_address(auth_user.email)',
    )
  })

  it('keeps the account notices out of the control group: the Pix renewal reminder reaches every member', () => {
    // The 1-in-10 rule is and-ed with "not an account notice", inside the one function the claim asks.
    expect(body('email_automation_holdout')).toContain(
      "not public.email_campaign_is_account_notice(p_campaign)\n      and ('x' || substr(md5(p_user_id::text || ':' || p_campaign), 1, 8))::bit(32)::bigint % 10 = 0",
    )
    const claim = body('claim_email_send')
    expect(claim.match(/'holdout'/g)).toHaveLength(2)
    expect(claim).toContain('if public.email_automation_holdout(p_user_id, p_campaign) and not exists (')
    // Every automation is on one side: the account notices, or the sales list the smoke test checks.
    // The latest definition decides (0260 added the free trial warning).
    const notices = ['pix-renewal-v1', 'trial-ending-v1']
    const sales = EMAIL_CAMPAIGN_IDS.filter((id) => !notices.includes(id))
    const latestNotice = latestDefinition('email_campaign_is_account_notice').body
    for (const id of EMAIL_CAMPAIGN_IDS) {
      expect(latestNotice.includes(`'${id}'`), id).toBe(notices.includes(id))
    }
    expect(sales).toEqual(['checkout-abandoned-v1', 'daily-lost-v1', 'welcome-d0-v1', 'member-expired-v1', 'cta-winback-v1', 'annual-switch-v1'])
    const smoke = read('supabase/tests/smoke.sql')
    for (const id of sales) expect(smoke).toContain(`'${id}'`)
    expect(smoke).toContain("'no Pix renewal reminder is held out, not even the 10% the bucket rule alone would take'")
    expect(smoke).toContain("'the Pix renewal reminder of an account in the 10% bucket is claimed, never held out'")
  })

  it('marks 10% of the claims as the control group and reads is_member() for the checkout candidates', () => {
    expect(sql).toContain("check (status in ('pending', 'sent', 'failed', 'holdout'))")
    expect(body('email_automation_holdout')).toContain('% 10 = 0')
    expect(body('claim_email_send')).toContain("values (p_user_id, p_campaign, p_variant, 'holdout', null, now(), 0);")
    expect(body('email_automation_candidates')).toContain('and not public.is_member(profile)')
    expect(body('email_automation_candidates')).not.toContain('profile.paid')
    for (const name of ['email_is_school_address', 'email_campaign_is_account_notice', 'email_automation_holdout', 'email_automation_recipients']) {
      expect(sql).toMatch(new RegExp(`revoke all on function public\\.${name}\\([a-z, \\[\\]]+\\) from public, anon, authenticated;`))
      expect(sql).toMatch(new RegExp(`grant execute on function public\\.${name}\\([a-z, \\[\\]]+\\) to service_role;`))
    }
  })
})

describe('the free trial warning (trial-ending-v1, migration 0260)', () => {
  const fn = read('supabase/functions/email-automation/index.ts')

  it('is an account notice in the latest definitions the claim and the recipients read', () => {
    const notice = latestDefinition('email_campaign_is_account_notice')
    expect(notice.file).toBe('0260_member_trial_reminders.sql')
    expect(notice.body).toContain("split_part(p_campaign, ':', 1) in ('pix-renewal-v1', 'trial-ending-v1')")
    const claim = latestDefinition('claim_email_send')
    expect(claim.file).toBe('0260_member_trial_reminders.sql')
    // An account in its trial is a member: only the sales automations stop at a member.
    expect(claim.body).toContain('if not public.email_campaign_is_account_notice(p_campaign) and exists (\n    select 1 from public.profiles p where p.id = p_user_id and public.is_member(p)')
    expect(claim.body).not.toContain("p_campaign not like 'pix-renewal-v1:%'")
    expect(latestDefinition('email_automation_recipients').body).toContain("'trial-ending-v1'")
    expect(latestDefinition('email_send_cooldown').body).toContain("or next_campaign like 'trial-ending-v1:%'")
  })

  it('reads its candidates from the audience of 0259 and keys each send by the first charge', () => {
    const start = fn.indexOf('async function trialEndingCandidates(')
    const candidates = fn.slice(start, fn.indexOf('\n}\n', start))
    expect(candidates).toContain("admin.rpc('membership_trial_reminders_due', {")
    expect(candidates).toContain("sendLogCampaign: await scopedSendLogCampaign('trial-ending-v1', userId, firstChargeAt),")
    expect(candidates).toContain("'trial-ending-v1:%'")
    expect(candidates).toContain("return hydrateCandidates(admin, eligible, limit, 'trial-ending-v1')")
    expect(candidates).toContain('BR_CHECKOUT_PLANS[plan as BrCheckoutPlanKey]')
    expect(fn).toContain("if (campaign === 'trial-ending-v1') {\n    return trialEndingCandidates(admin, safeLimit)\n  }")
    expect(fn).toContain('variant: candidate.variant, trial: candidate.trial,')
  })
})

describe('bounded giveaway broadcast', () => {
  it('delegates one deterministic server-side audience page to the shared engine', () => {
    const fn = read('supabase/functions/giveaway-broadcast/index.ts')
    const engine = read('supabase/functions/_shared/emailBroadcast.ts')
    const sql = read('supabase/migrations/0062_email_broadcast_engine.sql')

    expect(fn).toContain('createEmailBroadcastStore')
    expect(fn).toContain('executeEmailBroadcast({ store, payload })')
    expect(fn).not.toContain('auth.admin.listUsers')
    expect(engine).toContain('export const AUTH_PAGE_SIZE = 500')
    expect(engine).toContain('export const LOOKUP_CHUNK_SIZE = 150')
    expect(engine).toContain("admin.rpc('email_broadcast_audience_page'")
    expect(engine).toContain(".in('user_id', chunk)")
    expect(engine).toContain(".eq('campaign', campaign)")
    expect(sql).toContain('order by auth_user.created_at asc, auth_user.id asc')
  })

  it('validates the requested page and returns resumable page-local progress', () => {
    const fn = read('supabase/functions/giveaway-broadcast/index.ts')
    const engine = read('supabase/functions/_shared/emailBroadcast.ts')

    expect(fn).toContain('parseLegacyBroadcastPage(url)')
    expect(engine).toContain("throw new EmailBroadcastValidationError('invalid-page')")
    expect(engine).toContain('pageUsers: plan.pageUsers')
    expect(engine).toContain('emailableUsers: plan.emailableUsers')
    expect(engine).toContain("nextPage: pageDone ? (hasMore ? page + 1 : null) : page")
    expect(engine).toContain("{ onConflict: 'user_id,campaign', ignoreDuplicates: true }")
    expect(engine).toContain('export const RESEND_REQUEST_TIMEOUT_MS = 10_000')
    expect(engine).toContain('const controller = new AbortController()')
    expect(engine).toContain('signal: controller.signal')
    expect(engine).toContain('setTimeout(() => controller.abort(), RESEND_REQUEST_TIMEOUT_MS)')
  })

  // Skipped in the public repository: it reads a private setup or store-review document.
  it.skip('documents sequential dry-run/send pagination and retry behavior', () => {
    const setup = read('SETUP_MONETIZACAO.md')

    expect(setup).toContain('giveaway-broadcast?page=1')
    expect(setup).toContain('giveaway-broadcast?mode=send&page=1')
    expect(setup).toContain('Só avance quando `pageDone` for `true`')
    expect(setup).toContain('Execute uma página por vez, sem chamadas concorrentes.')
    expect(setup).toContain('em blocos de 150 IDs')
  })
})
