// Behaviour tests for the email-automation runner (email review of 18/11/2026).
//
// The runner imports Deno-only modules, so vitest cannot import it. Each test runs the real
// supabase/functions/email-automation/index.ts under `deno run` through
// tests/deno/email-automation-harness.ts, with a fake Supabase API and a fake Resend, and checks
// the response, the API calls and the emails handed to the provider. No network and no email:
// modules come from the Deno cache, pinned by deno.lock, and every other host answers 599.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DENO_MODULE_FLAGS } from '../scripts/denoModules.mjs'

import { verifyEmailUnsubscribeToken } from '../supabase/functions/_shared/emailTokens'

const root = process.cwd()
const harness = join(root, 'tests/deno/email-automation-harness.ts')
const RESULT_MARKER = '@@email-automation-harness@@'
const LOCK_FLAGS = DENO_MODULE_FLAGS
const RUN_FLAGS = ['--allow-env', '--allow-read', '--allow-import', ...LOCK_FLAGS, '--no-check']

type Row = Record<string, unknown>
type RpcAnswer =
  | { body: unknown }
  | { byArg: string; bodies: Record<string, unknown> }
  | { rowsFor: string; key: string; rows: Row[] }
type Scenario = {
  env?: Record<string, string>
  tables?: Record<string, Row[]>
  rpc?: Record<string, RpcAnswer>
  resend?: { status: number; body?: unknown }[]
  requests: { now: string; body?: Row }[]
}
type Email = {
  idempotencyKey: string | null
  raw: string
  body: { from: string; to: string; reply_to: string; subject: string; html: string; text: string; headers: Record<string, string>; tags: Row[] }
}
type StepResult = { status: number; body: Row & { results: Row[] }; calls: string[]; rpcCalls: { name: string; args: Row | null }[]; emails: Email[] }

const denoAvailable = spawnSync('deno', ['--version'], { stdio: 'ignore' }).status === 0

function runDeno(scenario: Scenario) {
  return spawnSync('deno', ['run', '--cached-only', ...RUN_FLAGS, harness, JSON.stringify(scenario)], {
    cwd: root,
    encoding: 'utf8',
    timeout: 60_000,
    // Keep the machine's own environment (a real RESEND_API_KEY, for one) out of the run.
    env: Object.fromEntries(['PATH', 'HOME', 'DENO_DIR', 'XDG_CACHE_HOME']
      .filter((name) => process.env[name])
      .map((name) => [name, process.env[name] as string])),
  })
}

function run(scenario: Scenario): StepResult[] {
  let result = runDeno(scenario)
  // First run on a machine whose Deno cache lacks the runner's modules: fetch them once, checked
  // against deno.lock (the same modules `npm run functions:check` downloads), then run offline.
  if (result.status !== 0 && /cache|cached-only/i.test(result.stderr)) {
    const cache = spawnSync('deno', ['cache', '--allow-import', ...LOCK_FLAGS, harness], { cwd: root, encoding: 'utf8', timeout: 120_000 })
    if (cache.status !== 0) throw new Error(`deno cache failed for the email-automation harness:\n${cache.stderr}`)
    result = runDeno(scenario)
  }
  const line = result.stdout.split('\n').find((entry) => entry.startsWith(RESULT_MARKER))
  if (!line) throw new Error(`harness failed (exit ${result.status}):\n${result.stderr}\n${result.stdout}`)
  return JSON.parse(line.slice(RESULT_MARKER.length)) as StepResult[]
}

const SECRET = 'test-unsubscribe-secret'
const ANA = '11111111-1111-4111-8111-111111111111'
const BIA = '22222222-2222-4222-8222-222222222222'
const CAIO = '33333333-3333-4333-8333-333333333333'
const SEND_ANA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const SEND_CAIO = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
const FUNCTION_URL = 'http://supabase.test/functions/v1/email-unsubscribe'
// 18/11/2026, 12:23 in Brasília: the cron minute, inside the sending window.
const NOON = '2026-11-18T15:23:00Z'

const welcome = (userId: string, email: string, language = 'pt') =>
  ({ user_id: userId, email, language, attempted_at: '2026-11-18T12:00:00Z' })
const claimRow = (id: string) => ({ id, attribution_token: id.replace(/^./, 'f') })

/** Two welcome candidates: Ana is claimed, Bia is not (control group, cooldown or refused). */
const dayScenario = (overrides: Partial<Scenario> = {}): Scenario => ({
  rpc: {
    claim_email_automation_job: { body: true },
    email_welcome_candidates: { body: [welcome(ANA, 'ana@example.com'), welcome(BIA, 'bia@example.com')] },
    email_automation_candidates: { body: [] },
    claim_email_send: { byArg: 'p_user_id', bodies: { [ANA]: claimRow(SEND_ANA) } },
  },
  requests: [{ now: NOON }],
  ...overrides,
})

function unsubscribeToken(email: Email): string {
  const target = new URL(email.body.headers['List-Unsubscribe'].replace(/^<|>$/g, ''))
  expect(`${target.origin}${target.pathname}`).toBe(FUNCTION_URL)
  return target.searchParams.get('token') ?? ''
}

describe.skipIf(!denoAvailable)('email-automation runner', () => {
  it('sends only from 9h to 21h in Brasília and does nothing at all outside the window', () => {
    const hours: [string, boolean][] = [
      ['2026-11-18T11:59:59Z', false], // 08:59
      ['2026-11-18T12:00:00Z', true], // 09:00
      ['2026-11-18T23:59:59Z', true], // 20:59
      ['2026-11-19T00:00:00Z', false], // 21:00
      ['2026-11-19T02:23:00Z', false], // 23:23
      ['2026-11-19T06:23:00Z', false], // 03:23
    ]
    const results = run(dayScenario({ requests: hours.map(([now]) => ({ now })) }))
    for (const [index, [now, sends]] of hours.entries()) {
      const result = results[index]
      expect(result.status, now).toBe(200)
      if (sends) {
        expect(result.body.skipped, now).toBeUndefined()
        expect(result.emails, now).toHaveLength(1)
      } else {
        expect(result.body, now).toEqual({ ok: true, dryRun: false, skipped: 'outside-send-window', results: [] })
        // No lease, no query, no claim, no provider call.
        expect(result.calls, now).toEqual([])
      }
    }
  })

  it('still answers a dry run at night, without claiming or sending', () => {
    const [night] = run(dayScenario({ requests: [{ now: '2026-11-19T02:23:00Z', body: { dry_run: true } }] }))
    expect(night.body.dryRun).toBe(true)
    expect(night.body.skipped).toBeUndefined()
    expect(night.rpcCalls.map((call) => call.name)).toContain('email_welcome_candidates')
    expect(night.rpcCalls.map((call) => call.name)).not.toContain('claim_email_send')
    expect(night.emails).toEqual([])
  })

  it('runs the eight campaigns and never the three that were turned off', () => {
    const [result] = run(dayScenario())
    expect(result.body.results.map((entry) => entry.campaign)).toEqual([
      'checkout-abandoned-v1',
      'pix-renewal-v1',
      'trial-ending-v1',
      'daily-lost-v1',
      'welcome-d0-v1',
      'member-expired-v1',
      'cta-winback-v1',
      'annual-switch-v1',
    ])
    const campaignsAsked = result.rpcCalls
      .filter((call) => call.name === 'email_welcome_candidates' || call.name === 'email_automation_candidates')
      .map((call) => String(call.args?.p_campaign))
    expect(campaignsAsked.sort()).toEqual(['checkout-abandoned-v1', 'welcome-d0-v1'])

    // Naming a campaign that is off in the request does not bring it back.
    const [named] = run(dayScenario({
      requests: [{ now: NOON, body: { campaigns: ['welcome-d2-v1', 'welcome-d5-v1', 'active-nonmember-v1'] } }],
    }))
    expect(named.body.results).toEqual([])
    expect(named.rpcCalls.map((call) => call.name)).toEqual(['claim_email_automation_job', 'release_email_automation_job'])
    expect(named.emails).toEqual([])
  })

  it('sends with the one sender name, the one-click headers and a link to the unsubscribe page', async () => {
    const [result] = run(dayScenario())
    expect(result.emails).toHaveLength(1)
    const [email] = result.emails
    expect(email.body.from).toBe('38-0 <naoresponda@38zero.com.br>')
    expect(email.body.to).toBe('ana@example.com')
    // A reply reaches a person, not the sender address.
    expect(email.body.reply_to).toBe('pedro@38zero.com.br')
    expect(result.body).toMatchObject({ senderDomain: '38zero.com.br', replyTo: 'pedro@38zero.com.br' })
    expect(email.idempotencyKey).toBe(SEND_ANA)
    // The provider webhook returns the tags: `send_id` names the email_sends row of this email.
    expect(email.body.tags).toEqual([
      { name: 'campaign', value: 'welcome-d0-v1' },
      { name: 'user_id', value: ANA },
      { name: 'send_id', value: SEND_ANA },
    ])
    expect(Object.keys(email.body.headers).sort()).toEqual(['List-Unsubscribe', 'List-Unsubscribe-Post'])
    expect(email.body.headers['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click')
    const token = unsubscribeToken(email)
    expect(await verifyEmailUnsubscribeToken(token, SECRET))
      .toEqual({ userId: ANA, campaign: 'welcome-d0-v1', sendId: SEND_ANA, issuedAt: null })
    expect(email.body.headers['List-Unsubscribe']).toBe(`<${FUNCTION_URL}?token=${token}&lang=pt>`)
    expect(email.body.text).toContain(`Cancelar a newsletter: https://38zero.com.br/descadastro?token=${token}&lang=pt`)
    expect(email.body.html).toContain(`href="https://38zero.com.br/descadastro?token=${token}&amp;lang=pt"`)
    // The body never links to the function host.
    expect(email.body.html).not.toContain('supabase')
    expect(email.body.text).not.toContain('supabase')
  })

  it('counts a candidate the claim returned no row for and sends it nothing', () => {
    const [result] = run(dayScenario())
    const welcomeResult = result.body.results.find((entry) => entry.campaign === 'welcome-d0-v1')
    expect(welcomeResult).toMatchObject({ eligible: 2, attempted: 1, sent: 1, claimSkipped: 1, failed: 0 })
    expect(result.rpcCalls.filter((call) => call.name === 'claim_email_send').map((call) => call.args?.p_user_id)).toEqual([ANA, BIA])
    expect(result.emails.map((email) => email.body.to)).toEqual(['ana@example.com'])
  })

  it('repeats the same request body when a failed send is retried an hour later', () => {
    const results = run(dayScenario({
      resend: [{ status: 500, body: { message: 'provider down' } }],
      requests: [{ now: NOON }, { now: '2026-11-18T16:23:00Z' }],
    }))
    const [first, retry] = results.map((result) => result.emails[0])
    expect(results[0].body.results.find((entry) => entry.campaign === 'welcome-d0-v1')).toMatchObject({ sent: 0, failed: 1 })
    expect(results[1].body.results.find((entry) => entry.campaign === 'welcome-d0-v1')).toMatchObject({ sent: 1, failed: 0 })
    // Resend refuses an idempotency key whose body changed (409): the retry must be byte-identical.
    expect(retry.idempotencyKey).toBe(first.idempotencyKey)
    expect(retry.raw).toBe(first.raw)
  })

  it('reads the recipients of an Edge-built campaign from SQL and mails only the ones it returns', () => {
    const profile = (id: string, hours: number) => ({
      id,
      paid_until: new Date(Date.parse(NOON) + hours * 3_600_000).toISOString(),
      woovi_customer_id: `customer-${id.slice(0, 4)}`,
      woovi_charge_id: null,
    })
    const [result] = run({
      rpc: {
        claim_email_automation_job: { body: true },
        claim_email_send: { byArg: 'p_user_id', bodies: { [ANA]: claimRow(SEND_ANA), [CAIO]: claimRow(SEND_CAIO), [BIA]: claimRow('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb') } },
        // Bia's address was never confirmed: the SQL function leaves her out.
        email_automation_recipients: {
          rowsFor: 'p_user_ids',
          key: 'user_id',
          rows: [
            { user_id: ANA, email: 'ana@example.com', language: 'pt' },
            { user_id: CAIO, email: 'caio@escola.pr.gov.br', language: 'en' },
          ],
        },
      },
      tables: { profiles: [profile(ANA, 24), profile(BIA, 36), profile(CAIO, 48)] },
      requests: [{ now: NOON, body: { campaigns: ['pix-renewal-v1'] } }],
    })
    const recipients = result.rpcCalls.filter((call) => call.name === 'email_automation_recipients')
    expect(recipients).toHaveLength(1)
    expect(recipients[0].args).toEqual({ p_user_ids: [ANA, BIA, CAIO], p_campaign: 'pix-renewal-v1' })
    expect(result.rpcCalls.filter((call) => call.name === 'claim_email_send').map((call) => call.args?.p_user_id)).toEqual([ANA, CAIO])
    expect(result.emails.map((email) => [email.body.to, email.body.from])).toEqual([
      ['ana@example.com', '38-0 <naoresponda@38zero.com.br>'],
      ['caio@escola.pr.gov.br', '38-0 <noreply@38zero.com.br>'],
    ])
    expect(result.emails[1].body.subject).toBe('Your membership is ending soon. Turn on automatic renewal?')
    expect(result.emails[1].body.headers['List-Unsubscribe']).toContain('&lang=en>')
    // The runner no longer asks the Auth admin API for one account at a time.
    expect(result.calls.filter((call) => call.includes('/auth/'))).toEqual([])
    expect(result.body.results).toMatchObject([{ campaign: 'pix-renewal-v1', eligible: 2, sent: 2, claimSkipped: 0 }])
    expect(result.emails.map((email) => email.body.reply_to)).toEqual(['pedro@38zero.com.br', 'pedro@38zero.com.br'])
  })

  it('mails the annual offer to the accounts its SQL function returns, once, with a link to Minha assinatura', () => {
    const second = (userId: string, email: string, language: string) =>
      ({ user_id: userId, email, language, attempted_at: '2026-11-17T15:00:00Z' })
    const [result] = run({
      rpc: {
        claim_email_automation_job: { body: true },
        email_annual_switch_candidates: { body: [second(ANA, 'ana@example.com', 'pt'), second(CAIO, 'caio@example.com', 'en')] },
        // Caio paid the annual plan meanwhile (or went into the control group): the claim refuses him.
        claim_email_send: { byArg: 'p_user_id', bodies: { [ANA]: claimRow(SEND_ANA) } },
      },
      requests: [{ now: NOON, body: { campaigns: ['annual-switch-v1'] } }],
    })
    const asked = result.rpcCalls.filter((call) => call.name === 'email_annual_switch_candidates')
    expect(asked).toHaveLength(1)
    expect(Number(asked[0].args?.p_limit)).toBeGreaterThan(0)
    // One send key per account, with no scope: the claim's (user, campaign) row makes it once per account.
    expect(result.rpcCalls.filter((call) => call.name === 'claim_email_send').map((call) => call.args))
      .toEqual([
        { p_user_id: ANA, p_campaign: 'annual-switch-v1', p_variant: null },
        { p_user_id: CAIO, p_campaign: 'annual-switch-v1', p_variant: null },
      ])
    expect(result.body.results).toMatchObject([{ campaign: 'annual-switch-v1', eligible: 2, sent: 1, claimSkipped: 1 }])
    expect(result.emails).toHaveLength(1)
    const [email] = result.emails
    expect(email.body.to).toBe('ana@example.com')
    expect(email.body.subject).toBe('12 meses pelo preço de 9: troca pro anual?')
    expect(email.body.tags[0]).toEqual({ name: 'campaign', value: 'annual-switch-v1' })
    const cta = email.body.html.match(/href="(https:\/\/38zero\.com\.br\/assinatura\?[^"]+)"/)?.[1]?.replaceAll('&amp;', '&')
    expect(cta).toBeTruthy()
    const url = new URL(cta!)
    expect(url.searchParams.get('utm_campaign')).toBe('annual-switch')
    expect(url.searchParams.get('email_ref')).toBe(claimRow(SEND_ANA).attribution_token)
    expect(email.body.text).toContain('R$90/ano no cartão, em vez de R$10/mês')
  })

  it('sends from the marketing domain once the secret names it, in every language, with the same reply address', () => {
    /** Ana reads in Portuguese and Caio in English; both get the Pix renewal reminder. */
    const renewal = (env: Record<string, string>): Scenario => ({
      env,
      rpc: {
        claim_email_automation_job: { body: true },
        claim_email_send: { byArg: 'p_user_id', bodies: { [ANA]: claimRow(SEND_ANA), [CAIO]: claimRow(SEND_CAIO) } },
        email_automation_recipients: {
          rowsFor: 'p_user_ids',
          key: 'user_id',
          rows: [
            { user_id: ANA, email: 'ana@example.com', language: 'pt' },
            { user_id: CAIO, email: 'caio@example.com', language: 'en' },
          ],
        },
      },
      tables: {
        profiles: [ANA, CAIO].map((id, index) => ({
          id,
          paid_until: new Date(Date.parse(NOON) + (index + 1) * 24 * 3_600_000).toISOString(),
          woovi_customer_id: `customer-${id.slice(0, 4)}`,
          woovi_charge_id: null,
        })),
      },
      requests: [{ now: NOON, body: { campaigns: ['pix-renewal-v1'] } }],
    })
    const senders = (env: Record<string, string>) => {
      const [result] = run(renewal(env))
      expect(result.emails.map((email) => email.body.reply_to)).toEqual(['pedro@38zero.com.br', 'pedro@38zero.com.br'])
      return { domain: result.body.senderDomain, from: result.emails.map((email) => email.body.from) }
    }
    expect(senders({ EMAIL_MARKETING_DOMAIN: 'news.38zero.com.br' })).toEqual({
      domain: 'news.38zero.com.br',
      from: ['38-0 <naoresponda@news.38zero.com.br>', '38-0 <noreply@news.38zero.com.br>'],
    })
    // Without the secret, and with a secret that is not a domain of ours, the reminder still goes
    // out, from the domain the emails leave today.
    const envs: Record<string, string>[] = [{}, { EMAIL_MARKETING_DOMAIN: '' }, { EMAIL_MARKETING_DOMAIN: 'news.38zer0.com.br' }]
    for (const env of envs) {
      expect(senders(env), JSON.stringify(env)).toEqual({
        domain: '38zero.com.br',
        from: ['38-0 <naoresponda@38zero.com.br>', '38-0 <noreply@38zero.com.br>'],
      })
    }
  })

  describe('the free trial warning (trial-ending-v1)', () => {
    const DANI = '44444444-4444-4444-8444-444444444444'
    const SEND_TRIAL = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'
    // The first charge of Ana's trial: 20/11/2026 at noon in Brasília, two days after NOON.
    const FIRST_CHARGE = '2026-11-20T15:00:00.000Z'
    const trialKey = (userId: string, firstCharge: string) =>
      `trial-ending-v1:${createHash('sha256').update(JSON.stringify(['trial-ending-v1', userId, firstCharge])).digest('hex')}`
    const due = (userId: string, plan: string, firstCharge = FIRST_CHARGE) =>
      ({ user_id: userId, provider: 'asaas', plan, first_charge_at: firstCharge.replace('.000Z', '+00:00') })
    // Ana: a card trial. Bia: her warning went out already. Caio: a plan without a monthly price.
    // Dani: no confirmed address (the SQL recipients leave her out).
    const trialScenario = (requests: Scenario['requests']): Scenario => ({
      rpc: {
        claim_email_automation_job: { body: true },
        membership_trial_reminders_due: { body: [due(ANA, 'card'), due(BIA, 'card'), due(CAIO, 'card-annual'), due(DANI, 'card')] },
        claim_email_send: { byArg: 'p_user_id', bodies: { [ANA]: claimRow(SEND_TRIAL), [DANI]: claimRow(SEND_CAIO) } },
        email_automation_recipients: {
          rowsFor: 'p_user_ids',
          key: 'user_id',
          rows: [{ user_id: ANA, email: 'ana@escola.pr.gov.br', language: 'pt' }],
        },
      },
      tables: {
        email_sends: [{ user_id: BIA, campaign: trialKey(BIA, FIRST_CHARGE), status: 'sent', sent_at: '2026-11-18T12:00:00Z' }],
      },
      requests,
    })

    it('mails each running trial of the audience once, keyed by its first charge, with the date and the amount', async () => {
      const [result, retry] = run(trialScenario([
        { now: NOON, body: { campaigns: ['trial-ending-v1'] } },
        { now: '2026-11-18T16:23:00Z', body: { campaigns: ['trial-ending-v1'] } },
      ]))
      const asked = result.rpcCalls.filter((call) => call.name === 'membership_trial_reminders_due')
      expect(asked).toHaveLength(1)
      // The clock of the request (the harness lets it run on with real time).
      const askedAt = Date.parse(String(asked[0].args?.p_now))
      expect(askedAt - Date.parse(NOON)).toBeGreaterThanOrEqual(0)
      expect(askedAt - Date.parse(NOON)).toBeLessThan(10_000)
      // Caio's plan has no monthly price in the catalog; Bia already got hers.
      expect(result.rpcCalls.filter((call) => call.name === 'email_automation_recipients').map((call) => call.args))
        .toEqual([{ p_user_ids: [ANA, DANI], p_campaign: 'trial-ending-v1' }])
      const claims = result.rpcCalls.filter((call) => call.name === 'claim_email_send').map((call) => call.args)
      expect(claims).toEqual([{ p_user_id: ANA, p_campaign: trialKey(ANA, FIRST_CHARGE), p_variant: null }])
      // The key depends on the first charge alone: the next run claims the same one, and the claim
      // refuses it once it was sent (supabase/tests/member-trial-email.sql).
      expect(retry.rpcCalls.filter((call) => call.name === 'claim_email_send').map((call) => call.args)).toEqual(claims)
      expect(trialKey(ANA, FIRST_CHARGE)).not.toBe(trialKey(ANA, '2026-12-20T15:00:00.000Z'))
      expect(result.body.results).toMatchObject([{ campaign: 'trial-ending-v1', eligible: 1, attempted: 1, sent: 1, failed: 0 }])

      expect(result.emails).toHaveLength(1)
      const [email] = result.emails
      // A school address gets it: a billing notice, not a sale.
      expect(email.body.to).toBe('ana@escola.pr.gov.br')
      expect(email.body.from).toBe('38-0 <naoresponda@38zero.com.br>')
      expect(email.body.subject).toBe('Seu teste grátis do Membro termina em 20/11')
      expect(email.body.text).toContain(
        'Em 20/11 cobramos R$10 no cartão e a assinatura de Membro segue todo mês. Se quiser continuar, não precisa fazer nada. Se não quiser pagar, cancele até lá em Minha assinatura: é um toque e nada é cobrado.',
      )
      const cta = new URL(email.body.text.match(/Ver minha assinatura: (\S+)/)?.[1] ?? '')
      expect(`${cta.origin}${cta.pathname}`).toBe('https://38zero.com.br/assinatura')
      expect(Object.fromEntries(cta.searchParams)).toEqual({
        utm_source: 'email', utm_medium: 'email', utm_campaign: 'trial-ending', utm_content: 'main', lang: 'pt',
        email_ref: claimRow(SEND_TRIAL).attribution_token,
      })
      expect(email.body.html).toContain(`href="${cta.toString().replaceAll('&', '&amp;')}"`)
      expect(email.body.tags).toEqual([
        { name: 'campaign', value: 'trial-ending-v1' },
        { name: 'user_id', value: ANA },
        { name: 'send_id', value: SEND_TRIAL },
      ])
      const token = unsubscribeToken(email)
      expect(await verifyEmailUnsubscribeToken(token, SECRET))
        .toEqual({ userId: ANA, campaign: 'trial-ending-v1', sendId: SEND_TRIAL, issuedAt: null })
      expect(email.body.html).toContain(`href="https://38zero.com.br/descadastro?token=${token}&amp;lang=pt"`)
      expect(email.body.text).toContain(`Cancelar a newsletter: https://38zero.com.br/descadastro?token=${token}&lang=pt`)
    })

    it('answers a dry run with the count and a sample, without claiming or sending', () => {
      const [dry] = run(trialScenario([{ now: '2026-11-19T02:23:00Z', body: { campaigns: ['trial-ending-v1'], dry_run: true } }]))
      expect(dry.body.results).toMatchObject([{
        campaign: 'trial-ending-v1',
        count: 1,
        variantCounts: { none: 1 },
        wouldSendThisRun: 1,
        sample: [{ userId: ANA, email: 'ana@escola.pr.gov.br', provider: 'asaas', language: 'pt', attemptedAt: FIRST_CHARGE, source: 'membership_trials.first_charge_at', variant: null }],
      }])
      expect(dry.rpcCalls.map((call) => call.name)).not.toContain('claim_email_send')
      expect(dry.emails).toEqual([])
    })
  })
})
