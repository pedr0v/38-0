// `node scripts/reconcile-asaas.mjs --rail-steps` is how a person reads the steps billing could not
// finish at a provider. Its output goes into cards and PRs, so accounts and subscriptions print as a
// short hash and the maintenance key never prints.
//
// The real script runs here as a child process. Only its two ways out are fakes: the `supabase`
// CLI it asks for the key (a stand-in first on PATH) and `fetch` (a preload that answers what the
// test wrote and records what the script sent).
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { NEEDS_DECISION_REASONS } from '../supabase/functions/_shared/trialCheckoutRecovery'
import { TRIAL_RESTART_REASONS } from '../supabase/functions/_shared/trialRestart'

const root = resolve(__dirname, '..')
const KEY = 'fake-maintenance-key-0123456789'
const USER = '00000000-0000-4000-8000-000000019601'
const short = (value: string) => createHash('sha256').update(value).digest('hex').slice(0, 8)

const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })

/** Runs the script against a deployed function that answers `answer`. */
function railSteps(answer: unknown, flags: string[] = []) {
  return runScript(answer, ['--rail-steps', ...flags])
}
function runScript(answer: unknown, flags: string[]) {
  const dir = mkdtempSync(join(tmpdir(), 'reconcile-asaas-'))
  dirs.push(dir)
  writeFileSync(join(dir, 'supabase'), `#!/bin/sh\necho '[{"name":"anon","api_key":"anon"},{"name":"service_role","api_key":"${KEY}"}]'\n`)
  chmodSync(join(dir, 'supabase'), 0o755)
  writeFileSync(join(dir, 'answer.json'), JSON.stringify(answer))
  writeFileSync(join(dir, 'preload.mjs'), `
    import { readFileSync, writeFileSync } from 'node:fs'
    globalThis.fetch = async (url, init) => {
      writeFileSync(${JSON.stringify(join(dir, 'sent.json'))}, JSON.stringify({ url: String(url), headers: init.headers, body: JSON.parse(init.body) }))
      return new Response(readFileSync(${JSON.stringify(join(dir, 'answer.json'))}, 'utf8'), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }
  `)
  const run = spawnSync(process.execPath, ['--import', pathToFileURL(join(dir, 'preload.mjs')).href, join(root, 'scripts/reconcile-asaas.mjs'), ...flags], {
    cwd: root, encoding: 'utf8',
    env: { PATH: `${dir}:${dirname(process.execPath)}:/usr/bin:/bin`, SUPABASE_PROJECT_REF: 'abcdefghijklmnopqrst' },
  })
  const lines = run.stdout.split('\n').filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>)
  const sentFile = join(dir, 'sent.json')
  // Nothing was sent when the script refused its flags.
  const sent = (existsSync(sentFile) ? JSON.parse(readFileSync(sentFile, 'utf8')) : null) as { url: string; headers: Record<string, string>; body: unknown }
  return { run, lines, sent }
}

const pendingCard = {
  userId: USER, rail: 'asaas', step: 'replace-asaas', plan: 'lifetime-member', subscriptionId: 'sub_card_live', state: 'pending', retries: 2,
  error: 'asaas-subscription-pause-http-500', failedAt: '2026-11-18T15:00:00.000Z', lastAttemptAt: '2026-11-18T15:15:00.000Z',
  nextAttemptAt: '2026-11-18T15:30:00.000Z', before: { value: 10, nextDueDate: '2026-12-05', status: 'ACTIVE', pendingPayments: 1 },
}
const givenUpMandate = {
  userId: USER, rail: 'woovi', step: 'replace-woovi', plan: 'lifetime-patron', subscriptionId: 'mandate_pix_live', state: 'gave-up', retries: 10,
  error: 'woovi-api-error (HTTP 500): Erro interno', failedAt: '2026-11-10T15:00:00.000Z', lastAttemptAt: '2026-11-12T09:40:00.000Z',
  before: { status: 'ACTIVE' },
}

describe('scripts/reconcile-asaas.mjs --rail-steps', () => {
  it('prints the rails a paid plan could not stop, one line each, with accounts and subscriptions as a short hash', () => {
    const { run, lines, sent } = railSteps({ railSteps: true, apply: false, steps: [], replacements: [givenUpMandate, pendingCard] })
    expect(run.status, run.stderr).toBe(0)
    expect(sent.url).toBe('https://abcdefghijklmnopqrst.supabase.co/functions/v1/asaas-admin-reconcile')
    expect(sent.body).toEqual({ railSteps: true, apply: false })
    // The first line closes the renewal-price steps, which come before; the rails follow it.
    expect(lines[0]).toMatchObject({ apply: false, pending: 0 })
    expect(lines.slice(1)).toEqual([
      {
        account: short(USER), rail: 'woovi', step: 'replace-woovi', plan: 'lifetime-patron', subscription: short('mandate_pix_live'),
        state: 'gave-up', retries: 10, failure: givenUpMandate.error, failedAt: givenUpMandate.failedAt, lastAttemptAt: givenUpMandate.lastAttemptAt,
        before: { status: 'ACTIVE' },
      },
      {
        account: short(USER), rail: 'asaas', step: 'replace-asaas', plan: 'lifetime-member', subscription: short('sub_card_live'),
        state: 'pending', retries: 2, failure: pendingCard.error, failedAt: pendingCard.failedAt, lastAttemptAt: pendingCard.lastAttemptAt,
        nextAttemptAt: pendingCard.nextAttemptAt, before: pendingCard.before,
      },
      { apply: false, railReplacements: 2, gaveUp: 1, stopped: 0, closed: 0, stillFailing: 0 },
    ])
    // Nothing that names the account, the rail at the provider or the key leaves the script.
    for (const secret of [USER, 'sub_card_live', 'mandate_pix_live', KEY]) expect(run.stdout + run.stderr).not.toContain(secret)
  })

  it('with --apply asks for the steps to run and counts what each one came to', () => {
    const { run, lines, sent } = railSteps({
      railSteps: true, apply: true, steps: [],
      replacements: [
        { ...givenUpMandate, result: 'done', after: { status: 'CANCELED' } },
        { ...pendingCard, result: 'failed', after: pendingCard.before },
        { ...pendingCard, subscriptionId: 'sub_patron_live', result: 'skipped', after: { ...pendingCard.before, value: 30 } },
        { ...givenUpMandate, subscriptionId: 'mandate_ended_live', state: 'pending', result: 'closed', after: { status: 'CANCELED' } },
        { ...pendingCard, subscriptionId: 'sub_paused_live', result: 'already', after: { ...pendingCard.before, status: 'INACTIVE' } },
      ],
    }, ['--apply'])
    expect(run.status, run.stderr).toBe(0)
    expect(sent.body).toEqual({ railSteps: true, apply: true })
    expect(lines[1]).toMatchObject({ rail: 'woovi', result: 'done', after: { status: 'CANCELED' } })
    expect(lines.at(-1)).toEqual({ apply: true, railReplacements: 5, gaveUp: 1, stopped: 2, closed: 2, stillFailing: 1 })
  })

  it('says how many steps the call did not get to in its time, and to run it again', () => {
    const { run, lines } = railSteps({
      railSteps: true, apply: true, stepsLeft: 1, replacementsLeft: 2,
      steps: [
        { userId: USER, plan: 'black-2026-member-annual-card', subscriptionId: 'sub_promo_live', state: 'failed', result: 'done' },
        { userId: USER, plan: 'black-2026-patron-annual-card', subscriptionId: 'sub_left_live', state: 'failed' },
      ],
      replacements: [
        { ...givenUpMandate, result: 'done', after: { readError: 'not-read-out-of-time' } },
        { ...pendingCard },
        { ...pendingCard, subscriptionId: 'sub_other_live', before: { readError: 'not-read-out-of-time' } },
      ],
    }, ['--apply'])
    expect(run.status, run.stderr).toBe(0)
    expect(lines[2]).toEqual({ apply: true, pending: 2, waitingForInvoice: 0, moved: 1, closed: 0, stillFailing: 0, left: 1 })
    expect(lines.at(-2)).toEqual({ apply: true, railReplacements: 3, gaveUp: 1, stopped: 1, closed: 0, stillFailing: 0, left: 2 })
    expect(lines.at(-1)).toEqual({ left: 3, note: 'The time of the call ended before these steps ran. Nothing was changed for them: run the command again.' })
    // A call that got to everything says nothing more after its totals.
    const done = railSteps({ railSteps: true, apply: true, stepsLeft: 0, replacementsLeft: 0, steps: [], replacements: [{ ...givenUpMandate, result: 'done' }] }, ['--apply'])
    expect(done.lines.at(-1)).toEqual({ apply: true, railReplacements: 1, gaveUp: 1, stopped: 1, closed: 0, stillFailing: 0, left: 0 })
  })

  it('says so when the deployed function is older and reports none, instead of printing an empty list', () => {
    const { run, lines } = railSteps({ railSteps: true, apply: false, steps: [] })
    expect(run.status, run.stderr).toBe(0)
    expect(lines[0]).toMatchObject({ apply: false, pending: 0 })
    expect(lines.slice(1)).toEqual([{ railReplacements: null, note: 'The deployed asaas-admin-reconcile does not report them yet.' }])
  })
})

describe('scripts/reconcile-asaas.mjs --trial-checkouts', () => {
  const answer = {
    trialCheckouts: true, since: '2026-03-02', complete: true, notRead: {}, recorded: { trialCheckouts: 1 },
    subscriptions: { trialCheckout: { subscriptions: 1 }, otherCheckout: { subscriptions: 0 }, noCheckout: { subscriptions: 0 } },
    charges: { created: 1 }, listed: [{ subscription: 'a1b2c3d4e5f6', trial: 'none' }], notListed: 0,
    webhooks: [{ isAsaasWebhook: true, events: ['PAYMENT_RECEIVED'] }], trialEvents: { CHECKOUT_PAID: false },
  }

  it('asks for the read of that day, with no apply, and prints what came back', () => {
    const { run, lines, sent } = runScript(answer, ['--trial-checkouts', '--since', '2026-03-02'])
    expect(run.status, run.stderr).toBe(0)
    expect(sent.body).toEqual({ trialCheckouts: true, since: '2026-03-02' })
    expect(lines).toEqual([
      { subscription: 'a1b2c3d4e5f6', trial: 'none' },
      { webhook: { isAsaasWebhook: true, events: ['PAYMENT_RECEIVED'] } },
      { group: 'trialCheckout', subscriptions: 1 }, { group: 'otherCheckout', subscriptions: 0 }, { group: 'noCheckout', subscriptions: 0 },
      {
        since: '2026-03-02', complete: true, notRead: {}, recorded: { trialCheckouts: 1 }, charges: { created: 1 },
        trialEvents: { CHECKOUT_PAID: false }, listed: 1, notListed: 0,
      },
    ])
    expect(run.stdout + run.stderr).not.toContain(KEY)
  })

  it('prints missing creation counts and exits nonzero on a partial read', () => {
    const missingDateCreated = { subscriptions: null, charges: 2 }
    const { run, lines } = runScript({ ...answer, complete: false, subscriptions: null, missingDateCreated }, ['--trial-checkouts', '--since', answer.since])
    expect(run.status).toBe(1)
    expect(lines.at(-1)).toMatchObject({ complete: false, listed: null, missingDateCreated })
  })

  it.each(['2024-02-31', '2999-01-01'])('rejects %s before contacting the function', since => {
    const { run, sent } = runScript(answer, ['--trial-checkouts', '--since', since])
    expect(run.status).not.toBe(0)
    expect(sent).toBeNull()
  })

  it('refuses a missing day before it asks anything', () => {
    for (const flags of [[], ['--since', 'yesterday']]) {
      const { run, sent } = runScript(answer, ['--trial-checkouts', ...flags])
      expect(run.status).not.toBe(0)
      expect(sent).toBeNull()
    }
  })

  it('refuses --apply and every other mode, in any order, before one of them runs', () => {
    const others = [
      ['--apply'], ['--rail-steps'], ['--rail-steps', '--apply'], ['--verify-double-charge', '3ade1cec'],
      ['--verify-double-charge', '3ade1cec', '--refund', '4b376c', '--apply'], ['--refund', '4b376c'], ['--remove-subscription', '3e6333'],
    ]
    const own = ['--trial-checkouts', '--since', '2026-03-02']
    for (const other of others) {
      for (const flags of [[...own, ...other], [...other, ...own]]) {
        const { run, sent } = runScript(answer, flags)
        expect(run.status, flags.join(' ')).not.toBe(0)
        expect(run.stderr).toContain('--trial-checkouts only reads: run it without')
        expect([run.stdout, sent]).toEqual(['', null])
      }
    }
  })

  it('prints nothing of the default read an older deployed function answers with', () => {
    const { run } = runScript({ apply: false, results: [{ subscriptionId: 'sub_live', userId: USER }] }, ['--trial-checkouts', '--since', '2026-03-02'])
    expect(run.status).not.toBe(0)
    expect(run.stderr).toContain('does not have this read yet')
    for (const secret of [USER, 'sub_live', KEY]) expect(run.stdout + run.stderr).not.toContain(secret)
  })
})

// `--verify-double-charge` reads one account that may have paid twice, and with `--refund` /
// `--remove-subscription` asks the function to act on it. The cards name the account by the first 8
// characters of the md5 of its id, and payments and subscriptions by the first 6 of theirs: the
// script finds the real ids in memory and prints only those short forms.
describe('scripts/reconcile-asaas.mjs --verify-double-charge', () => {
  // Ids whose md5 starts like the first case of the script's closed list (account 3ade1cec:
  // subscription 3e6333, payment 4b376c), so the real list is what the test goes through.
  const ACCOUNT = '00000000-0000-4000-8000-000048a5d410'
  const PAYMENT = 'pay_fixture_00000098db7d'
  const COVER = 'pay_cover_000000f4382d'
  const SUBSCRIPTION = 'sub_fixture_000000c55dc1'
  const md5 = (value: string, length: number) => createHash('md5').update(value).digest('hex').slice(0, length)
  const payer = { source: 'asaas-customer', cpf: 'a1b2c3d4e5f6', name: '0f0e0d0c0b0a', card: 'VISA:112233445566', emailIsAccount: true, bank: null }
  const read = {
    doubleCharge: true, apply: false, userId: ACCOUNT, idsInAnotherAccount: 0, actions: [],
    access: { before: { paid: true, paidUntil: '2027-02-17T03:36:18.000Z', patronUntil: null }, after: { paid: true, paidUntil: '2027-02-17T03:36:18.000Z', patronUntil: null }, unchanged: true },
    payments: [
      {
        provider: 'asaas', paymentId: PAYMENT, subscriptionId: SUBSCRIPTION, checkoutId: 'chk_old_live', customerId: 'cus_old_live', plan: 'card',
        gift: false, lifetime: false, method: 'card', amount: 10, paidAt: '2026-08-27T15:00:00.000Z', providerStatus: 'CONFIRMED', paid: true, refunded: false,
        payer, overlaps: [{ paymentId: COVER, samePayer: true, sameCard: true, sameName: true }], coveredBy: COVER, verdict: 'refundable', refundable: true, blockers: [],
      },
      {
        provider: 'asaas', paymentId: COVER, subscriptionId: 'sub_kept_live', checkoutId: 'chk_new_live', customerId: 'cus_new_live', plan: 'card',
        gift: false, lifetime: false, method: 'card', amount: 10, paidAt: '2026-09-05T15:00:00.000Z', providerStatus: 'CONFIRMED', paid: true, refunded: false,
        payer, overlaps: [{ paymentId: PAYMENT, samePayer: true, sameCard: true, sameName: true }], coveredBy: PAYMENT, verdict: 'refundable', refundable: true, blockers: [],
      },
    ],
    subscriptions: [
      { provider: 'asaas', subscriptionId: 'sub_kept_live', plan: 'card', isProfile: true, state: { status: 'ACTIVE', value: 10, nextDueDate: '2026-12-05', pendingPayments: 1 }, removable: false, blockers: ['subscription-of-the-profile'] },
      { provider: 'asaas', subscriptionId: SUBSCRIPTION, plan: 'card', isProfile: false, state: { status: 'ACTIVE', value: 10, nextDueDate: '2026-11-27', pendingPayments: 2 }, removable: true, blockers: [] },
    ],
  }
  const SECRETS = [ACCOUNT, PAYMENT, COVER, SUBSCRIPTION, 'sub_kept_live', 'cus_old_live', 'cus_new_live', 'chk_old_live', KEY, '00000000-0000-4000-8000-000000019601']

  /** Runs the script: `accounts` is what the payments view lists, `answers` what the function says to each call, in order. */
  function doubleCharge(flags: string[], answers: { status?: number; body: unknown }[], accounts: string[] = [ACCOUNT, USER]) {
    const dir = mkdtempSync(join(tmpdir(), 'reconcile-asaas-'))
    dirs.push(dir)
    writeFileSync(join(dir, 'supabase'), `#!/bin/sh\necho '[{"name":"anon","api_key":"anon"},{"name":"service_role","api_key":"${KEY}"}]'\n`)
    chmodSync(join(dir, 'supabase'), 0o755)
    writeFileSync(join(dir, 'answers.json'), JSON.stringify({ accounts, answers }))
    writeFileSync(join(dir, 'sent.json'), '[]')
    writeFileSync(join(dir, 'preload.mjs'), `
      import { readFileSync, writeFileSync } from 'node:fs'
      const { accounts, answers } = JSON.parse(readFileSync(${JSON.stringify(join(dir, 'answers.json'))}, 'utf8'))
      const sent = []
      globalThis.fetch = async (url, init) => {
        sent.push({ url: String(url), auth: init.headers.Authorization, body: init.body ? JSON.parse(init.body) : null })
        writeFileSync(${JSON.stringify(join(dir, 'sent.json'))}, JSON.stringify(sent))
        const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
        if (String(url).includes('/rest/v1/')) return json(accounts.map((user_id) => ({ user_id })))
        const answer = answers[sent.filter((call) => call.url.includes('/functions/v1/')).length - 1]
        return json(answer.body, answer.status)
      }
    `)
    const run = spawnSync(process.execPath, ['--import', pathToFileURL(join(dir, 'preload.mjs')).href, join(root, 'scripts/reconcile-asaas.mjs'), ...flags], {
      cwd: root, encoding: 'utf8',
      env: { PATH: `${dir}:${dirname(process.execPath)}:/usr/bin:/bin`, SUPABASE_PROJECT_REF: 'abcdefghijklmnopqrst' },
    })
    const lines = run.stdout.split('\n').filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>)
    const sent = JSON.parse(readFileSync(join(dir, 'sent.json'), 'utf8')) as { url: string; auth: string; body: Record<string, unknown> | null }[]
    return { run, lines, sent, asked: sent.filter((call) => call.url.includes('/functions/v1/')).map((call) => call.body) }
  }

  it('reads the account and prints payments, payers and subscriptions with no id and no key', () => {
    const { run, lines, sent, asked } = doubleCharge(['--verify-double-charge', '3ade1cec'], [{ body: read }])
    expect(run.status, run.stderr).toBe(0)
    expect(sent[0].url).toBe('https://abcdefghijklmnopqrst.supabase.co/rest/v1/billing_payments?select=user_id&order=user_id,payment_key&limit=1000&offset=0')
    // One read, with nothing to act on and no apply.
    expect(asked).toEqual([{ doubleCharge: { userId: ACCOUNT }, apply: false }])
    expect(lines).toEqual([
      {
        account: '3ade1cec', payment: '4b376c', provider: 'asaas', subscription: '3e6333', customer: md5('cus_old_live', 6), plan: 'card', method: 'card',
        amount: 10, paidAt: '2026-08-27T15:00:00.000Z', status: 'CONFIRMED', paid: true, refunded: false, gift: false, lifetime: false, payer,
        overlaps: [{ samePayer: true, sameCard: true, sameName: true, payment: '12f676' }], coveredBy: '12f676', verdict: 'refundable', refundable: true, blockers: [],
      },
      {
        account: '3ade1cec', payment: '12f676', provider: 'asaas', subscription: md5('sub_kept_live', 6), customer: md5('cus_new_live', 6), plan: 'card', method: 'card',
        amount: 10, paidAt: '2026-09-05T15:00:00.000Z', status: 'CONFIRMED', paid: true, refunded: false, gift: false, lifetime: false, payer,
        overlaps: [{ samePayer: true, sameCard: true, sameName: true, payment: '4b376c' }], coveredBy: '4b376c', verdict: 'refundable', refundable: true, blockers: [],
      },
      { account: '3ade1cec', subscription: md5('sub_kept_live', 6), provider: 'asaas', plan: 'card', isProfile: true, state: read.subscriptions[0].state, removable: false, blockers: ['subscription-of-the-profile'] },
      { account: '3ade1cec', subscription: '3e6333', provider: 'asaas', plan: 'card', isProfile: false, state: read.subscriptions[1].state, removable: true, blockers: [] },
      { account: '3ade1cec', apply: false, payments: 2, refundable: ['4b376c', '12f676'], needsDecision: [], removable: ['3e6333'], idsInAnotherAccount: 0, access: read.access },
    ])
    for (const secret of SECRETS) expect(run.stdout + run.stderr).not.toContain(secret)
  })

  it('prints a payment the function leaves to a person apart, and a refund it did not make fails the run', () => {
    const doubt = { verdict: 'needs-decision', refundable: false, blockers: ['card-not-the-same'], coveredBy: undefined }
    const answer = (apply: boolean) => ({
      ...read, apply,
      payments: [{ ...read.payments[0], ...doubt }, read.payments[1]],
      actions: [{ kind: 'refund', id: PAYMENT, result: 'needs-decision', blockers: ['card-not-the-same'], amount: 10, coveredBy: COVER }],
    })
    for (const apply of [false, true]) {
      const flags = ['--verify-double-charge', '3ade1cec', '--refund', '4b376c', ...(apply ? ['--apply'] : [])]
      const { run, lines } = doubleCharge(flags, [{ body: { ...answer(false), actions: [] } }, { body: answer(apply) }])
      expect(run.status).toBe(1)
      expect(lines[0]).toMatchObject({ payment: '4b376c', verdict: 'needs-decision', refundable: false, blockers: ['card-not-the-same'] })
      expect(lines).toContainEqual({ account: '3ade1cec', action: 'refund', target: '4b376c', result: 'needs-decision', blockers: ['card-not-the-same'], amount: 10, coveredBy: '12f676' })
      expect(lines.at(-1)).toMatchObject({ apply, refundable: ['12f676'], needsDecision: ['4b376c'] })
    }
  })

  it('asks for the refund and the removal by their real ids, and only with --apply does the function act', () => {
    const acted = (apply: boolean) => ({
      ...read, apply,
      actions: [
        { kind: 'remove-subscription', id: SUBSCRIPTION, result: apply ? 'done' : 'would-run', ...(apply ? { after: { status: 'DELETED', pendingPayments: 0 } } : {}) },
        { kind: 'refund', id: PAYMENT, result: apply ? 'done' : 'would-run', amount: 10, coveredBy: COVER, ...(apply ? { after: { status: 'REFUNDED', refunded: true } } : {}) },
      ],
    })
    const flags = ['--verify-double-charge', '3ade1cec', '--refund', '4b376c', '--remove-subscription', '3e6333']
    const dry = doubleCharge(flags, [{ body: read }, { body: acted(false) }])
    expect(dry.run.status, dry.run.stderr).toBe(0)
    // First the read that turns the short forms into ids, then the request itself.
    expect(dry.asked).toEqual([
      { doubleCharge: { userId: ACCOUNT }, apply: false },
      { doubleCharge: { userId: ACCOUNT, refund: [PAYMENT], removeSubscription: [SUBSCRIPTION] }, apply: false },
    ])
    expect(dry.lines.slice(4, 6)).toEqual([
      { account: '3ade1cec', action: 'remove-subscription', target: '3e6333', result: 'would-run' },
      { account: '3ade1cec', action: 'refund', target: '4b376c', result: 'would-run', amount: 10, coveredBy: '12f676' },
    ])
    const applied = doubleCharge([...flags, '--apply'], [{ body: read }, { body: acted(true) }])
    expect(applied.run.status, applied.run.stderr).toBe(0)
    // The read that comes first carries nothing to act on and no apply, even with --apply.
    expect(applied.asked).toEqual([
      { doubleCharge: { userId: ACCOUNT }, apply: false },
      { doubleCharge: { userId: ACCOUNT, refund: [PAYMENT], removeSubscription: [SUBSCRIPTION] }, apply: true },
    ])
    expect(applied.lines.slice(4, 6)).toEqual([
      { account: '3ade1cec', action: 'remove-subscription', target: '3e6333', result: 'done', after: { status: 'DELETED', pendingPayments: 0 } },
      { account: '3ade1cec', action: 'refund', target: '4b376c', result: 'done', amount: 10, coveredBy: '12f676', after: { status: 'REFUNDED', refunded: true } },
    ])
    for (const secret of SECRETS) expect(dry.run.stdout + dry.run.stderr + applied.run.stdout + applied.run.stderr).not.toContain(secret)
  })

  it('asks nothing for a payment or a subscription outside its closed list', () => {
    // The other half of the pair is of the same account, and still not on the list.
    for (const flags of [['--refund', '12f676'], ['--remove-subscription', md5('sub_kept_live', 6)], ['--refund', '4b376c', '--refund', 'zzzzzz']]) {
      const { run, sent } = doubleCharge(['--verify-double-charge', '3ade1cec', ...flags, '--apply'], [{ body: read }])
      expect(run.status).not.toBe(0)
      expect(run.stderr).toMatch(/closed list|6 characters/)
      expect(sent).toEqual([])
    }
    // An account with no case on the list can be read, and nothing of it can be acted on.
    const other = md5(USER, 8)
    const stranger = doubleCharge(['--verify-double-charge', other, '--refund', '4b376c', '--apply'], [{ body: read }])
    expect(stranger.run.status).not.toBe(0)
    expect(stranger.sent).toEqual([])
    expect(doubleCharge(['--verify-double-charge', other], [{ body: { ...read, userId: USER } }]).asked).toEqual([{ doubleCharge: { userId: USER }, apply: false }])
  })

  it.each([
    ['bc94a126', 'fb1e47', '55df25'],
    ['41f766b9', '55df25', 'fb1e47'],
  ])('takes a case that only removes a subscription (%s): the removal passes the closed list, and no refund or other subscription does', (account, leftover, ofAnotherCase) => {
    const only = ['--verify-double-charge', account]
    for (const flags of [['--refund', '4b376c'], ['--remove-subscription', ofAnotherCase], ['--remove-subscription', leftover, '--refund', '4b376c']]) {
      const { run, sent } = doubleCharge([...only, ...flags, '--apply'], [])
      expect(run.status).not.toBe(0)
      expect(run.stderr).toContain(`is not in the closed list of account ${account}: nothing was asked.`)
      expect(sent).toEqual([])
    }
    // Past the list, the script looks for the account among the ones that paid: none here has this digest.
    const { run, sent, asked } = doubleCharge([...only, '--remove-subscription', leftover], [])
    expect(run.stderr).toContain(`0 accounts with a payment match ${account}.`)
    expect([sent.length, asked]).toEqual([1, []])
  })

  it('fails the run when the function refuses, when an action is not confirmed, and when the account is not found', () => {
    const flags = ['--verify-double-charge', '3ade1cec', '--refund', '4b376c', '--apply']
    const refused = doubleCharge(flags, [{ body: read }, { body: { ...read, apply: true, actions: [{ kind: 'refund', id: PAYMENT, result: 'refused', blockers: ['payer-not-the-same'] }] } }])
    expect(refused.run.status).toBe(1)
    expect(refused.lines.at(-2)).toEqual({ account: '3ade1cec', action: 'refund', target: '4b376c', result: 'refused', blockers: ['payer-not-the-same'] })
    const unconfirmed = doubleCharge(flags, [{ body: read }, { body: { ...read, apply: true, actions: [{ kind: 'refund', id: PAYMENT, result: 'unconfirmed', error: 'asaas-refund-unanswered' }] } }])
    expect(unconfirmed.run.status).toBe(1)
    // A function error may carry the account id: only its kind is printed.
    const failed = doubleCharge(['--verify-double-charge', '3ade1cec'], [{ status: 500, body: { error: `Error: double-charge-profile-read-failed:XX000:${ACCOUNT}` } }])
    expect(failed.run.status).not.toBe(0)
    expect(failed.run.stderr).toContain('Double charge read failed (HTTP 500): Error: double-charge-profile-read-failed')
    expect(failed.run.stdout + failed.run.stderr).not.toContain(ACCOUNT)
    const unknown = doubleCharge(['--verify-double-charge', '3ade1cec'], [{ body: read }], [USER])
    expect(unknown.run.status).not.toBe(0)
    expect(unknown.run.stderr).toContain('0 accounts with a payment match 3ade1cec.')
    expect(unknown.asked).toEqual([])
  })
})

describe('scripts/reconcile-asaas.mjs --recover-trial-checkouts', () => {
  const md5 = (value: string, length: number) => createHash('md5').update(value).digest('hex').slice(0, length)
  const recover = (answer: Record<string, unknown>, apply: boolean) =>
    runScript({ recoverTrialCheckouts: true, apply, ...answer }, ['--recover-trial-checkouts', ...(apply ? ['--apply'] : [])])

  it.each([false, true])('sends explicit apply=%s and prints only counters', apply => {
    const counts = { activate: 1, grant: 0, removeDuplicate: 1, already: 0, 'needs-decision': 0, failed: 0 }
    const { run, sent, lines } = recover({ userId: USER, ...counts, needsDecisionReasons: {}, needsDecision: [] }, apply)
    expect(sent.body).toEqual({ recoverTrialCheckouts: true, apply, offset: -1 })
    expect(run.status).toBe(0)
    expect(lines).toEqual([{ apply, ...counts, needsDecisionReasons: {} }])
    expect(run.stdout).not.toContain(USER)
  })

  it.each([false, true])('with apply=%s prints each account left to a person with its reason, by digest only, and fails the run', apply => {
    const counts = { activate: 1, grant: 1, removeDuplicate: 0, already: 0, 'needs-decision': 4, failed: 0 }
    const needsDecision = [
      { account: md5(USER, 8), subscriptions: [md5('sub_a_live', 6), md5('sub_b_live', 6)], reason: 'paid-duplicate' },
      { account: null, subscriptions: [md5('sub_c_live', 6)], reason: 'no-user' },
      { account: md5('00000000-0000-4000-8000-000000019602', 8), subscriptions: [md5('sub_d_live', 6)], reason: 'trial-due-passed' },
      { account: md5('00000000-0000-4000-8000-000000019603', 8), subscriptions: [md5('sub_e_live', 6)], reason: 'trial-due-passed' },
    ]
    const needsDecisionReasons = { 'paid-duplicate': 1, 'no-user': 1, 'trial-due-passed': 2 }
    const { run, lines } = recover({ ...counts, needsDecisionReasons, needsDecision }, apply)
    expect(run.status).toBe(1)
    expect(lines).toEqual([
      ...needsDecision.map(({ reason, account, subscriptions }) => ({ needsDecision: reason, account, subscriptions })),
      { apply, ...counts, needsDecisionReasons },
    ])
    for (const secret of [USER, 'sub_a_live', 'sub_c_live', KEY]) expect(run.stdout + run.stderr).not.toContain(secret)
  })

  it('prints nothing of a list that does not have the shape of digests and fixed reasons', () => {
    const counts = { activate: 0, grant: 0, removeDuplicate: 0, already: 0, 'needs-decision': 1, failed: 0 }
    const entry = { account: md5(USER, 8), subscriptions: [md5('sub_a_live', 6)], reason: 'no-profile' }
    for (const wrong of [
      { needsDecisionReasons: { 'no-profile': 1 }, needsDecision: [{ ...entry, account: USER }] },
      { needsDecisionReasons: { 'no-profile': 1 }, needsDecision: [{ ...entry, subscriptions: ['sub_a_live'] }] },
      { needsDecisionReasons: { 'no-profile': 1 }, needsDecision: [{ ...entry, reason: `no-profile ${USER}` }] },
      { needsDecisionReasons: { 'no-profile': 2 }, needsDecision: [entry] },
      { needsDecisionReasons: { 'no-user': 1 }, needsDecision: [entry] },
      { needsDecisionReasons: { 'no-profile': 1 }, needsDecision: [] },
      { needsDecisionReasons: { 'no-profile': 1 } },
    ]) {
      const { run, lines } = recover({ ...counts, ...wrong }, false)
      expect(run.status).not.toBe(0)
      expect(run.stderr).toContain('Invalid trial recovery response.')
      expect(lines).toEqual([])
      for (const secret of [USER, 'sub_a_live']) expect(run.stdout + run.stderr).not.toContain(secret)
    }
  })

  it('prints neither an unknown reason nor a digest of the wrong type', () => {
    const counts = { activate: 0, grant: 0, removeDuplicate: 0, already: 0, 'needs-decision': 1, failed: 0 }
    const entry = { account: md5(USER, 8), subscriptions: [md5('sub_a_live', 6)], reason: 'no-profile' }
    for (const wrong of [
      { needsDecisionReasons: { 'made-up-reason': 1 }, needsDecision: [{ ...entry, reason: 'made-up-reason' }] },
      { needsDecisionReasons: { 'no-profile': 1 }, needsDecision: [{ ...entry, account: 12345678 }] },
      { needsDecisionReasons: { 'no-profile': 1 }, needsDecision: [{ ...entry, subscriptions: [['abcdef']] }] },
      { needsDecisionReasons: { 'no-profile': 1 }, needsDecision: [{ ...entry, reason: ['no-profile'] }] },
    ]) {
      const { run, lines } = recover({ ...counts, ...wrong }, false)
      expect(run.status).not.toBe(0)
      expect(run.stderr).toContain('Invalid trial recovery response.')
      expect(lines).toEqual([])
    }
  })

  it('knows the same reasons as the recovery', () => {
    const list = /const NEEDS_DECISION_REASONS = \[([^\]]*)\]/.exec(readFileSync(join(root, 'scripts/reconcile-asaas.mjs'), 'utf8'))
    expect([...(list?.[1] ?? '').matchAll(/'([a-z-]+)'/g)].map(match => match[1])).toEqual([...NEEDS_DECISION_REASONS])
  })

  it('says so when the deployed function is older and gives no reasons', () => {
    const counts = { activate: 0, grant: 0, removeDuplicate: 0, already: 0, 'needs-decision': 4, failed: 0 }
    const { run, lines } = recover(counts, false)
    expect(run.status).toBe(1)
    expect(lines).toEqual([{ apply: false, ...counts, needsDecisionReasons: null, note: 'The deployed asaas-admin-reconcile does not say why yet.' }])
  })

  it('refuses mixed recovery flags before any request', () => {
    for (const mode of ['--rail-steps', '--trial-checkouts', '--webhook-queue', '--verify-double-charge', '--refund']) {
      const { run, sent } = runScript({}, ['--recover-trial-checkouts', mode, '--apply'])
      expect(run.status).not.toBe(0)
      expect(sent).toBeNull()
    }
  })
})

describe('scripts/reconcile-asaas.mjs --restart-trials', () => {
  const digest = createHash('md5').update(USER).digest('hex')
  const entry = {
    account: digest.slice(0, 8), action: 'restart', reason: null, subscription: 'abc123', duplicate: null,
    openCharges: 2, nextCharge: '2026-12-22', paused: null,
  }
  const restart = (accounts: Record<string, unknown>[], flags: string[]) =>
    runScript({ restartTrials: true, apply: flags.includes('--apply'), accounts }, ['--restart-trials', ...flags])

  it('only reads by default, sends the accounts named and prints digests only', () => {
    const { run, sent, lines } = restart([{ ...entry, userId: USER }], [digest.slice(0, 8)])
    expect(sent.body).toEqual({ restartTrials: true, accounts: [digest.slice(0, 8)], offset: -1, apply: false })
    expect(lines).toEqual([entry, { apply: false, restart: 1, already: 0, refused: 0, failed: 0 }])
    expect(run.status).toBe(0)
    expect(run.stdout + run.stderr).not.toContain(USER)
  })

  it('fails the run when a named account was refused or did not finish', () => {
    for (const wrong of [{ action: 'refused', reason: 'paid-charge' }, { action: 'failed', reason: 'date-not-held', paused: true }]) {
      const { run, lines } = restart([{ ...entry, ...wrong }], [digest, '--apply'])
      expect(run.status).toBe(1)
      expect(lines[0]).toEqual({ ...entry, ...wrong })
    }
  })

  it('refuses apply without accounts, an id in clear and any other flag before any request', () => {
    for (const flags of [['--apply'], [USER], [digest.slice(0, 7)], [digest, '--recover-trial-checkouts'], [digest, '--webhook-queue', '--apply'], [digest, '--trial-checkouts']]) {
      const { run, sent } = restart([], flags)
      expect(run.status).not.toBe(0)
      expect(sent).toBeNull()
    }
  })

  it('prints nothing of an answer with another shape or about an account not named', () => {
    for (const wrong of [{ account: USER }, { account: '0123abcd' }, { reason: `paid-charge ${USER}`, action: 'refused' }, { subscription: 'sub_a_live' }, { action: 'failed' }]) {
      const { run, lines } = restart([{ ...entry, ...wrong }], [digest])
      expect(run.status).not.toBe(0)
      expect(run.stderr).toContain('Invalid trial restart response.')
      expect(lines).toEqual([])
    }
  })

  it('knows the same reasons as the function', () => {
    const list = /const TRIAL_RESTART_REASONS = \[([^\]]*)\]/.exec(readFileSync(join(root, 'scripts/reconcile-asaas.mjs'), 'utf8'))
    expect([...(list?.[1] ?? '').matchAll(/'([a-z-]+)'/g)].map(match => match[1])).toEqual([...TRIAL_RESTART_REASONS])
  })
})

describe('scripts/reconcile-asaas.mjs --webhook-queue', () => {
  const interrupted = {
    enabled: true, interrupted: true, penalizedRequests: 15, sendType: 'SEQUENTIALLY', hasAuthToken: true,
    events: ['PAYMENT_CONFIRMED', 'PAYMENT_RECEIVED'], missingEvents: ['PAYMENT_CREATED'],
  }
  const running = { ...interrupted, interrupted: false, penalizedRequests: 0, events: ['PAYMENT_CONFIRMED', 'PAYMENT_CREATED', 'PAYMENT_RECEIVED'], missingEvents: [] }
  // Fields a function could answer by mistake: the script prints none of them.
  const leaky = { url: 'https://abcdefghijklmnopqrst.supabase.co/functions/v1/asaas-webhook', authToken: 'whsec-fake-token', email: 'ops@example.test', id: 'wh_live_1' }

  it('only reads by default, prints states and event names only, and fails the run while the queue is interrupted', () => {
    const { run, lines, sent } = runScript({ webhookQueue: true, apply: false, state: 'interrupted', otherWebhooks: 1, webhooks: [{ ...interrupted, ...leaky }] }, ['--webhook-queue'])
    expect(sent.url).toBe('https://abcdefghijklmnopqrst.supabase.co/functions/v1/asaas-admin-reconcile')
    expect(sent.body).toEqual({ webhookQueue: true, apply: false })
    expect(lines).toEqual([{ apply: false, state: 'interrupted', otherWebhooks: 1, webhooks: [interrupted] }])
    expect(run.status).toBe(1)
    for (const secret of [...Object.values(leaky), KEY]) expect(run.stdout + run.stderr).not.toContain(secret)
  })

  it('exits 0 on a read of a running queue', () => {
    const { run } = runScript({ webhookQueue: true, apply: false, state: 'ok', otherWebhooks: 0, webhooks: [running] }, ['--webhook-queue'])
    expect(run.status, run.stderr).toBe(0)
  })

  it('with --apply asks for the change and exits 0 only when the read after it confirms the queue running', () => {
    const before = { webhookQueue: true, apply: true, state: 'interrupted', otherWebhooks: 0, webhooks: [interrupted] }
    const done = runScript({ ...before, applied: { result: 'updated', confirmed: true, after: { state: 'ok', otherWebhooks: 0, webhooks: [{ ...running, ...leaky }] } } }, ['--webhook-queue', '--apply'])
    expect(done.sent.body).toEqual({ webhookQueue: true, apply: true })
    expect(done.run.status, done.run.stderr).toBe(0)
    expect(done.lines[0].applied).toEqual({ result: 'updated', confirmed: true, after: { state: 'ok', otherWebhooks: 0, webhooks: [running] } })
    expect(done.run.stdout).not.toContain(leaky.url)

    const ignored = runScript({ ...before, applied: { result: 'updated', confirmed: false, after: { state: 'interrupted', otherWebhooks: 0, webhooks: [interrupted] } } }, ['--webhook-queue', '--apply'])
    expect(ignored.run.status).toBe(1)
    const refused = runScript({ ...before, state: 'ambiguous', applied: { result: 'refused', reason: 'webhook-ambiguous', confirmed: false } }, ['--webhook-queue', '--apply'])
    expect(refused.run.status).toBe(1)
    expect(refused.lines[0].applied).toEqual({ result: 'refused', reason: 'webhook-ambiguous', confirmed: false })
  })

  it('refuses every other mode before it asks anything', () => {
    for (const other of ['--trial-checkouts', '--recover-trial-checkouts', '--rail-steps', '--verify-double-charge', '--refund', '--remove-subscription']) {
      const { run, sent } = runScript({ webhookQueue: true }, ['--webhook-queue', other, '--apply'])
      expect(run.status, other).not.toBe(0)
      expect(run.stderr).toContain('--webhook-queue goes alone')
      expect(sent).toBeNull()
    }
  })

  it('prints nothing of the default read an older deployed function answers with', () => {
    const { run, lines } = runScript({ users: [{ userId: USER, email: 'someone@example.test' }] }, ['--webhook-queue'])
    expect(run.status).not.toBe(0)
    expect(lines).toEqual([])
    expect(run.stdout + run.stderr).not.toContain(USER)
    expect(run.stderr).toContain('does not have this mode yet')
  })
})

describe('scripts/reconcile-asaas.mjs --canceled-charges', () => {
  const account = 'a1b2c3d4', subscription = 'a1b2c3'
  const charge = { status: 'PENDING', dueDate: '2030-01-05', value: 10 }
  const held = { status: 'INACTIVE', openCharges: [charge] }
  const clean = { status: 'INACTIVE', openCharges: [] }
  const answer = (entries: unknown[], apply = false, next: unknown = null) => ({ canceledCharges: true, apply, entries, next })

  it('only reads by default and prints the state and each open charge by digest, and nothing else it was sent', () => {
    const leaky = { userId: USER, email: 'someone@example.test' }
    const { run, lines, sent } = runScript(answer([{ account, subscription, before: { ...held, id: 'sub_live', openCharges: [{ ...charge, id: 'pay_live' }] }, ...leaky }]), ['--canceled-charges'])
    expect(run.status, run.stderr).toBe(0)
    expect(sent.body).toEqual({ canceledCharges: true, offset: -1, apply: false })
    expect(lines).toEqual([
      { account, subscription, before: held },
      { apply: false, accounts: 1, withOpenCharges: 1, openCharges: 1, notRead: 0 },
    ])
    for (const secret of [...Object.values(leaky), 'sub_live', 'pay_live', KEY]) expect(run.stdout + run.stderr).not.toContain(secret)
  })

  it.each([
    ['removed', 0], ['already', 0], ['not-canceled', 0], ['changed', 1], ['unconfirmed', 1], ['failed', 1],
  ])('with --apply prints the result %s and exits %i', (result, status) => {
    const entry = { account, subscription, before: held, result, after: clean }
    const { run, lines, sent } = runScript(answer([entry], true), ['--canceled-charges', '--apply'])
    expect(run.status, run.stderr).toBe(status)
    expect(sent.body).toEqual({ canceledCharges: true, offset: -1, apply: true })
    expect(lines).toEqual([entry, { apply: true, accounts: 1, withOpenCharges: 1, openCharges: 1, notRead: 0, results: { [result]: 1 } }])
  })

  it('fails the run when Asaas could not be read, instead of counting no charges', () => {
    const { run, lines } = runScript(answer([{ account, subscription, before: null, failure: 'asaas-read-http-500' }]), ['--canceled-charges'])
    expect(run.status).toBe(1)
    expect(lines).toEqual([
      { account, subscription, before: null, failure: 'asaas-read-http-500' },
      { apply: false, accounts: 1, withOpenCharges: 0, openCharges: 0, notRead: 1 },
    ])
  })

  it('prints nothing of an answer without the expected shape', () => {
    const entry = { account, subscription, before: held }
    for (const wrong of [
      { ...entry, account: USER }, { ...entry, subscription: 'sub_live' }, { ...entry, result: USER }, { ...entry, failure: `call to ${USER}` },
      { account, subscription }, { ...entry, before: { ...held, status: USER } }, { ...entry, before: { ...held, openCharges: [{ ...charge, status: 'RECEIVED' }] } },
      { ...entry, before: { ...held, openCharges: [{ ...charge, dueDate: USER }] } }, { ...entry, before: { ...held, openCharges: [{ ...charge, value: USER }] } },
    ]) {
      const { run } = runScript(answer([entry, wrong]), ['--canceled-charges'])
      expect(run.status).toBe(1)
      expect(run.stdout).toBe('')
      expect(run.stderr).not.toContain(USER)
    }
  })

  it('stops when the next page does not move forward', () => {
    const { run, lines } = runScript(answer([{ account, subscription, before: clean }], false, 'a'.repeat(32)), ['--canceled-charges'])
    expect(run.status).toBe(1)
    expect(lines).toHaveLength(1)
  })

  it('prints nothing of what an older deployed function, or one that did not follow --apply, answers with', () => {
    for (const wrong of [{ apply: true, results: [{ userId: USER }] }, answer([], false)]) {
      const { run } = runScript(wrong, ['--canceled-charges', '--apply'])
      expect(run.status).toBe(1)
      expect(run.stdout).toBe('')
      expect(run.stderr).not.toContain(USER)
    }
  })

  it('refuses every other flag before any request', () => {
    for (const other of ['--trial-checkouts', '--recover-trial-checkouts', '--webhook-queue', '--rail-steps', '--verify-double-charge', '--refund', '--remove-subscription', '--since']) {
      for (const flags of [['--canceled-charges', other], [other, '--canceled-charges', '--apply']]) {
        const { run, sent } = runScript({}, flags)
        expect(run.status).toBe(1)
        expect(sent).toBeNull()
      }
    }
  })
})
