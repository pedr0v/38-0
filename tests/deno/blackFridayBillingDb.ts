// End-to-end check of Black Friday 2026 billing (0178) against the db:verify database.
//
// Run by scripts/verify-migrations.mjs right after the migrations, like tests/deno/mpSettlementDb.ts:
//   MP_SETTLEMENT_DB_URL=postgres://...@127.0.0.1:<port>/postgres \
//     deno test --allow-net --allow-env --allow-read --allow-import tests/deno/blackFridayBillingDb.ts
// Not a Vitest file (no .test.ts suffix): it needs Deno and a database.
//
// The real SQL (claim_woovi_checkout_attempt, membership_card_offer, the grants) and the real
// webhook code (processWooviPayment, applyAsaasPayment, membershipRails) run together. Only HTTP is
// replaced: PostgREST by a small adapter over the same database connection, and the Asaas and Woovi
// APIs by an in-memory fake. Everything runs inside one transaction that is rolled back at the end.
import { assert, assertEquals } from 'jsr:@std/assert@1'
import { connectSettlementSql } from '../../supabase/functions/_shared/mpSettlement/postgres.ts'
import type { BillingDbClient, BillingDbResult } from '../../supabase/functions/_shared/billing.ts'
import { applyAsaasPayment } from '../../supabase/functions/_shared/asaasPayments.ts'
import { openPromoInvoice } from '../../supabase/functions/_shared/asaasPromoInvoice.ts'
import { BR_CHECKOUT_PLANS, brRenewalPlan, type BrCheckoutPlanKey } from '../../supabase/functions/_shared/brPlans.ts'
import {
  appleSubscriptionEntitlementPaid,
  googlePlaySubscriptionEntitlementPaid,
  stripeAttemptStatus,
} from '../../supabase/functions/_shared/billingAudit.ts'
import { processWooviPayment } from '../../supabase/functions/_shared/wooviBilling.ts'
import {
  applyBillingEvent,
  recordBillingAttempt,
  resolveBillingPlan,
  resolveBillingUser,
  type BillingEvent,
} from '../../supabase/functions/_shared/membership.ts'
import { pendingRenewalPriceSteps, reopenRenewalPriceStep, retryRenewalPriceSteps, type RailDeps } from '../../supabase/functions/_shared/membershipRails.ts'
import {
  closePromoCharge,
  openPromoChargeOf,
  recordPromoInvoice,
  reusableCardCheckout,
  settlePromoChargeForCard,
  settlePromoChargeForPix,
  sweepPromoInvoices,
} from '../../supabase/functions/_shared/promoCharges.ts'
import { fakeAsaasInvoices, PAID_INVOICE_REFUSAL } from '../asaas-invoice-fake.ts'
import { postgrestOver, type Row, type Tx } from './postgrestOver.ts'

const url = Deno.env.get('MP_SETTLEMENT_DB_URL')
const ROLLBACK = new Error('black-friday-e2e-rollback')
const DAY_MS = 86_400_000

/** Asaas and Woovi as the webhook code sees them. Every call is recorded. */
function fakeProviders() {
  const calls: string[] = []
  // `wooviRead` runs when Woovi is asked about a charge, before it answers (a create landing then).
  const hooks: { wooviRead?: () => Promise<void> } = {}
  const subscriptions = new Map<string, { value: number; status: string; nextDueDate?: string }>()
  const pending = new Map<string, Row[]>()
  // Woovi one-off charges by correlation ID, and Asaas hosted checkouts by ID (0178 open charges).
  const charges = new Map<string, { status: string; value: number; globalID: string }>()
  const checkouts = new Map<string, { status: string }>()
  const checkoutPayments = new Map<string, Row[]>()
  // Asaas refusing a new subscription price. `valueChange`: for a reason that may pass (it names
  // tokenization). `paidInvoices`: with the answer production gave on 17/11/2026, for good, because
  // the subscription has a paid invoice. `invoiceChange`: refusing a new value on an invoice by itself.
  const refuse = { valueChange: false, paidInvoices: false, invoiceChange: false }
  const reply = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(input, init)
    const target = new URL(request.url)
    calls.push(`${request.method} ${target.origin}${target.pathname}`)
    const body = request.method === 'PUT' ? await request.clone().json().catch(() => ({})) as Row : {}
    const subscription = target.pathname.match(/^\/v3\/subscriptions\/([^/]+)$/)
    if (target.origin === 'https://api.asaas.com' && subscription) {
      const current = subscriptions.get(decodeURIComponent(subscription[1]))
      if (!current) return reply({ errors: [{ code: 'not_found' }] }, 404)
      if (request.method === 'PUT') {
        if (refuse.paidInvoices && typeof body.value === 'number') return reply({ errors: [PAID_INVOICE_REFUSAL] }, 400)
        if (refuse.valueChange && typeof body.value === 'number') {
          return reply({ errors: [{ code: 'invalid_action', description: 'Para alterar o valor da assinatura a tokenização deve estar habilitada.' }] }, 400)
        }
        if (typeof body.value === 'number') current.value = body.value
        if (typeof body.status === 'string') current.status = body.status
        if (body.updatePendingPayments === true) {
          for (const payment of pending.get(decodeURIComponent(subscription[1])) ?? []) payment.value = current.value
        }
      }
      return reply({ id: decodeURIComponent(subscription[1]), ...current })
    }
    if (target.origin === 'https://api.asaas.com' && target.pathname === '/v3/payments') {
      const session = target.searchParams.get('checkoutSession')
      if (session) return reply({ data: checkoutPayments.get(session) ?? [], hasMore: false })
      const sub = target.searchParams.get('subscription') ?? ''
      return reply({ data: (pending.get(sub) ?? []).filter((payment) => payment.status === 'PENDING'), hasMore: false })
    }
    const payment = target.pathname.match(/^\/v3\/payments\/([^/]+)$/)
    if (target.origin === 'https://api.asaas.com' && payment && (request.method === 'PUT' || request.method === 'GET')) {
      const invoice = [...pending.values()].flat().find((item) => item.id === decodeURIComponent(payment[1]))
      if (!invoice) return reply({ errors: [{ code: 'not_found' }] }, 404)
      if (request.method === 'PUT') {
        if (refuse.invoiceChange || invoice.status !== 'PENDING') {
          return reply({ errors: [{ code: 'invalid_action', description: 'Não é possível alterar esta cobrança.' }] }, 400)
        }
        Object.assign(invoice, { value: body.value, dueDate: body.dueDate })
      }
      return reply(invoice)
    }
    if (target.origin === 'https://api.asaas.com' && payment && request.method === 'DELETE') {
      for (const list of pending.values()) {
        for (const item of list) if (item.id === decodeURIComponent(payment[1])) item.status = 'DELETED'
      }
      return reply({ deleted: true, id: decodeURIComponent(payment[1]) })
    }
    const checkoutCancel = target.pathname.match(/^\/v3\/checkouts\/([^/]+)\/cancel$/)
    if (target.origin === 'https://api.asaas.com' && checkoutCancel && request.method === 'POST') {
      const id = decodeURIComponent(checkoutCancel[1])
      const checkout = checkouts.get(id)
      if (!checkout) return reply({ errors: [{ code: 'not_found' }] }, 404)
      if (checkout.status !== 'ACTIVE') return reply({ errors: [{ code: 'invalid_action', description: 'Checkout não pode ser cancelado' }] }, 400)
      checkout.status = 'CANCELED'
      return reply({ id, status: 'CANCELED' })
    }
    const charge = target.pathname.match(/^\/api\/v1\/charge\/([^/]+)$/)
    if (target.origin === 'https://api.woovi.com' && charge) {
      if (request.method === 'GET' && hooks.wooviRead) await hooks.wooviRead()
      const id = decodeURIComponent(charge[1])
      const entry = [...charges.entries()].find(([correlationID, item]) => correlationID === id || item.globalID === id)
      if (!entry) return reply({ error: 'Cobrança não encontrada' }, 400)
      const [correlationID, item] = entry
      if (request.method === 'DELETE') {
        if (item.status !== 'ACTIVE') return reply({ error: 'Cobrança não pode ser removida' }, 400)
        charges.delete(correlationID)
        return reply({ status: 'OK', id })
      }
      return reply({ charge: { correlationID, status: item.status, value: item.value, globalID: item.globalID } })
    }
    if (/\/api\/v1\/subscriptions\/[^/]+\/cancel$/.test(target.pathname) && request.method === 'PUT') {
      return reply({ subscription: { status: 'CANCELED' } })
    }
    return reply({ error: 'unexpected call' }, 599)
  }) as typeof fetch
  const deps: RailDeps = { asaasApiKey: 'asaas-test-key', wooviAppId: 'woovi-test-app', fetchImpl }
  return { calls, subscriptions, pending, charges, checkouts, checkoutPayments, deps, hooks, refuse }
}

const USERS = {
  free: '00000000-0000-4000-8000-000000017851',
  monthly: '00000000-0000-4000-8000-000000017852',
  woovi: '00000000-0000-4000-8000-000000017853',
  late: '00000000-0000-4000-8000-000000017854',
  refused: '00000000-0000-4000-8000-000000017855',
  byInvoice: '00000000-0000-4000-8000-000000017856',
}

function wooviPaid(correlationID: string, cents: number, globalID: string): Row {
  return {
    event: 'OPENPIX:CHARGE_COMPLETED',
    charge: { status: 'COMPLETED', value: cents, correlationID, globalID, paidAt: new Date().toISOString() },
  }
}

function asaasPaid(id: string, value: number, subscription: string, checkoutSession: string): Row {
  const today = new Date().toISOString().slice(0, 10)
  return {
    id, value, subscription, checkoutSession, status: 'CONFIRMED', billingType: 'CREDIT_CARD',
    customer: 'cus_bf_e2e', dueDate: today, confirmedDate: today,
  }
}

async function profile(tx: Tx, id: string): Promise<Row> {
  const rows = await tx.unsafe('select to_jsonb(p) as row from public.profiles p where id = $1', [id])
  return rows[0].row as Row
}

async function attempt(tx: Tx, provider: string, key: string): Promise<Row | null> {
  const rows = await tx.unsafe(
    'select to_jsonb(a) as row from public.billing_attempts a where provider = $1 and attempt_key = $2',
    [provider, key],
  )
  return (rows[0]?.row as Row | undefined) ?? null
}

const days = (iso: unknown) => (Date.parse(String(iso)) - Date.now()) / DAY_MS

Deno.test({
  name: 'Black Friday: Pix and card checkouts, webhooks and kill switch against the database',
  ignore: !url,
  sanitizeOps: false,
  sanitizeResources: false,
  async fn() {
    const sql = connectSettlementSql(url!, 1) as unknown as { begin: <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>; end: () => Promise<void> }
    try {
      await sql.begin(async (tx) => {
        await tx.unsafe(`select set_config('request.jwt.claims', '{"role":"service_role"}', true)`)
        await tx.unsafe(`insert into auth.users (id, email) select id::uuid, 'bf-e2e-' || n || '@example.invalid'
          from unnest($1::text[]) with ordinality as u(id, n)`, [Object.values(USERS)])
        await tx.unsafe(`insert into public.profiles (id, paid, paid_until, asaas_subscription_id, asaas_canceled,
            woovi_subscription_id, woovi_canceled)
          values ($1::uuid, false, null, null, false, null, false),
                 ($2::uuid, true, now() + interval '20 days', 'sub_bf_e2e_monthly', false, null, false),
                 ($3::uuid, true, now() + interval '10 days', null, false, 'woovi_bf_e2e', false),
                 ($4::uuid, false, null, null, false, null, false),
                 ($5::uuid, false, null, null, false, null, false),
                 ($6::uuid, false, null, null, false, null, false)
          on conflict (id) do update set paid = excluded.paid, paid_until = excluded.paid_until,
            asaas_subscription_id = excluded.asaas_subscription_id, asaas_canceled = excluded.asaas_canceled,
            woovi_subscription_id = excluded.woovi_subscription_id, woovi_canceled = excluded.woovi_canceled`,
          [USERS.free, USERS.monthly, USERS.woovi, USERS.late, USERS.refused, USERS.byInvoice])
        await tx.unsafe(`update public.membership_promos set starts_at = now() - interval '1 hour',
          ends_at = now() + interval '1 day', sold = 0, quota = 1000000 where key like 'black-2026-%'`)

        const db = postgrestOver(tx)
        const providers = fakeProviders()
        const quiet = { log: console.log, warn: console.warn, error: console.error }
        console.log = console.warn = console.error = () => {}
        try {
          // A. Pix: a monthly card member buys the R$59 year. The claim prices it and records the
          // card subscription; the webhook grants 370 days on top of the paid ones and pauses it.
          providers.subscriptions.set('sub_bf_e2e_monthly', { value: 10, status: 'ACTIVE' })
          providers.pending.set('sub_bf_e2e_monthly', [{ id: 'pay_bf_e2e_next', subscription: 'sub_bf_e2e_monthly', status: 'PENDING', value: 10 }])
          const before = await profile(tx, USERS.monthly)
          const correlation = `${USERS.monthly}:pix-year`
          const claim = await db.rpc('claim_woovi_checkout_attempt', {
            p_attempt_key: `attempt:${correlation}`, p_user_id: USERS.monthly, p_email: 'bf@example.invalid',
            p_correlation_id: correlation, p_plan: 'black-2026-member-annual-pix', p_amount: 59,
          })
          assertEquals(claim.error, null)
          assertEquals((claim.data as Row).amount, 59)
          await tx.unsafe(`update public.billing_attempts set payment_id = 'charge_bf_e2e_year'
            where provider = 'woovi' and attempt_key = $1`, [`attempt:${correlation}`])
          const paid = await processWooviPayment(db, wooviPaid(correlation, 5900, 'charge_bf_e2e_year'), { railDeps: providers.deps })
          assertEquals(paid.state, 'paid')
          assertEquals(paid.tier, 'member')
          const after = await profile(tx, USERS.monthly)
          const gained = (Date.parse(String(after.paid_until)) - Date.parse(String(before.paid_until))) / DAY_MS
          assert(Math.abs(gained - 370) < 0.01, `the year stacks on the paid days (+${gained} days)`)
          assertEquals((await attempt(tx, 'woovi', 'payment:charge_bf_e2e_year'))?.plan, 'black-2026-member-annual-pix')
          assertEquals(providers.subscriptions.get('sub_bf_e2e_monthly')?.status, 'INACTIVE')
          assertEquals(providers.pending.get('sub_bf_e2e_monthly')?.[0].status, 'DELETED')
          assertEquals(after.asaas_canceled, true)

          // The same webhook again: no second grant and no second pause.
          const callsBefore = providers.calls.filter((call) => call.startsWith('PUT') || call.startsWith('DELETE')).length
          assertEquals((await processWooviPayment(db, wooviPaid(correlation, 5900, 'charge_bf_e2e_year'), { railDeps: providers.deps })).state, 'duplicate')
          assertEquals(providers.calls.filter((call) => call.startsWith('PUT') || call.startsWith('DELETE')).length, callsBefore)

          // B. A Pix paid at the full price for a promo plan never becomes the promo grant.
          const freeCorrelation = `${USERS.free}:pix-mismatch`
          await db.rpc('claim_woovi_checkout_attempt', {
            p_attempt_key: `attempt:${freeCorrelation}`, p_user_id: USERS.free, p_email: 'bf@example.invalid',
            p_correlation_id: freeCorrelation, p_plan: 'black-2026-member-annual-pix', p_amount: 59,
          })
          let mismatch = ''
          try {
            await processWooviPayment(db, wooviPaid(freeCorrelation, 9000, 'charge_bf_e2e_mismatch'), { railDeps: providers.deps })
          } catch (error) {
            mismatch = error instanceof Error ? error.message : String(error)
          }
          assertEquals(mismatch, 'woovi-payment-amount-mismatch')
          assertEquals((await profile(tx, USERS.free)).paid, false)

          // C. Card: a Pix Automático member takes the R$15 Patrono month by card. The offer gives
          // the price and the mandate to cancel; the first payment grants Patrono, moves the
          // subscription to R$30 and cancels the member mandate. The renewal maps to patron-card.
          const offer = await db.rpc('membership_card_offer', { p_user_id: USERS.woovi, p_plan: 'black-2026-patron-upgrade-card' })
          assertEquals(offer.error, null)
          assertEquals((offer.data as Row).amount, 15)
          assertEquals((offer.data as Row).replaces, { woovi: 'woovi_bf_e2e' })
          await recordBillingAttempt(db, 'asaas', {
            attempt_key: 'checkout:chk_bf_e2e_upgrade', status: 'started', user_id: USERS.woovi,
            checkout_id: 'chk_bf_e2e_upgrade', plan: 'black-2026-patron-upgrade-card', tier: 'patron',
            amount: 15, context: { replaces: (offer.data as Row).replaces },
          })
          providers.subscriptions.set('sub_bf_e2e_upgrade', { value: 15, status: 'ACTIVE' })
          providers.pending.set('sub_bf_e2e_upgrade', [{ id: 'pay_bf_e2e_upgrade_2', subscription: 'sub_bf_e2e_upgrade', status: 'PENDING', value: 15 }])
          assert(await applyAsaasPayment(db, asaasPaid('pay_bf_e2e_upgrade_1', 15, 'sub_bf_e2e_upgrade', 'chk_bf_e2e_upgrade'), {
            userId: USERS.woovi, initialPaymentId: 'pay_bf_e2e_upgrade_1', eventType: 'PAYMENT_CONFIRMED', railDeps: providers.deps,
          }))
          let woovi = await profile(tx, USERS.woovi)
          assert(Math.abs(days(woovi.patron_until) - 33) < 0.01, 'the R$15 buys one Patrono month')
          assertEquals(woovi.asaas_subscription_id, 'sub_bf_e2e_upgrade')
          assertEquals(woovi.asaas_plan, 'patron-card')
          assertEquals(woovi.woovi_canceled, true)
          assertEquals(providers.subscriptions.get('sub_bf_e2e_upgrade')?.value, 30)
          assertEquals(providers.pending.get('sub_bf_e2e_upgrade')?.[0].value, 30)
          assert(providers.calls.includes('PUT https://api.woovi.com/api/v1/subscriptions/woovi_bf_e2e/cancel'))
          assertEquals((await attempt(tx, 'asaas', 'payment:pay_bf_e2e_upgrade_1'))?.plan, 'black-2026-patron-upgrade-card')
          assertEquals((await attempt(tx, 'asaas', 'plan-switch:sub_bf_e2e_upgrade'))?.plan, 'patron-card')

          const putsBefore = providers.calls.filter((call) => call.startsWith('PUT https://api.asaas.com')).length
          assert(await applyAsaasPayment(db, asaasPaid('pay_bf_e2e_upgrade_2', 30, 'sub_bf_e2e_upgrade', 'chk_bf_e2e_upgrade'), {
            userId: USERS.woovi, initialPaymentId: 'pay_bf_e2e_upgrade_1', eventType: 'PAYMENT_CONFIRMED', railDeps: providers.deps,
          }))
          assertEquals((await attempt(tx, 'asaas', 'payment:pay_bf_e2e_upgrade_2'))?.plan, 'patron-card')
          woovi = await profile(tx, USERS.woovi)
          assert(Math.abs(days(woovi.patron_until) - 66) < 0.01, 'the R$30 renewal adds the next Patrono month')
          // A late event of the first payment keeps its plan and never touches the price again.
          await applyAsaasPayment(db, { ...asaasPaid('pay_bf_e2e_upgrade_1', 15, 'sub_bf_e2e_upgrade', 'chk_bf_e2e_upgrade'), status: 'RECEIVED' }, {
            userId: USERS.woovi, initialPaymentId: 'pay_bf_e2e_upgrade_1', eventType: 'PAYMENT_RECEIVED', railDeps: providers.deps,
          })
          assertEquals((await attempt(tx, 'asaas', 'payment:pay_bf_e2e_upgrade_1'))?.plan, 'black-2026-patron-upgrade-card')
          assertEquals(providers.calls.filter((call) => call.startsWith('PUT https://api.asaas.com')).length, putsBefore)

          // D. Card: a free account takes the R$179 Patrono year; it renews at R$360.
          const yearOffer = await db.rpc('membership_card_offer', { p_user_id: USERS.free, p_plan: 'black-2026-patron-annual-card' })
          assertEquals((yearOffer.data as Row).amount, 179)
          await recordBillingAttempt(db, 'asaas', {
            attempt_key: 'checkout:chk_bf_e2e_patron_year', status: 'started', user_id: USERS.free,
            checkout_id: 'chk_bf_e2e_patron_year', plan: 'black-2026-patron-annual-card', tier: 'patron', amount: 179,
          })
          providers.subscriptions.set('sub_bf_e2e_patron_year', { value: 179, status: 'ACTIVE' })
          assert(await applyAsaasPayment(db, asaasPaid('pay_bf_e2e_patron_year_1', 179, 'sub_bf_e2e_patron_year', 'chk_bf_e2e_patron_year'), {
            userId: USERS.free, initialPaymentId: 'pay_bf_e2e_patron_year_1', eventType: 'PAYMENT_CONFIRMED', railDeps: providers.deps,
          }))
          const patronYear = await profile(tx, USERS.free)
          assert(Math.abs(days(patronYear.patron_until) - 370) < 0.01 && Math.abs(days(patronYear.paid_until) - 370) < 0.01,
            'the Patrono year covers both clocks')
          assertEquals(patronYear.asaas_plan, 'patron-card-annual')
          assertEquals(providers.subscriptions.get('sub_bf_e2e_patron_year')?.value, 360)
          await applyAsaasPayment(db, asaasPaid('pay_bf_e2e_patron_year_2', 360, 'sub_bf_e2e_patron_year', 'chk_bf_e2e_patron_year'), {
            userId: USERS.free, initialPaymentId: 'pay_bf_e2e_patron_year_1', eventType: 'PAYMENT_CONFIRMED', railDeps: providers.deps,
          })
          assertEquals((await attempt(tx, 'asaas', 'payment:pay_bf_e2e_patron_year_2'))?.plan, 'patron-card-annual')

          // D2. Card: Asaas refuses the new price of a R$59 member year, for a reason that is not a
          // paid invoice. The payment is granted all the same and the refusal stays on a pending
          // row, a failure in sight; the retry repeats only the Asaas step until it holds, and never
          // grants a second time.
          await recordBillingAttempt(db, 'asaas', {
            attempt_key: 'checkout:chk_bf_e2e_refused', status: 'started', user_id: USERS.refused,
            checkout_id: 'chk_bf_e2e_refused', plan: 'black-2026-member-annual-card', tier: 'member', amount: 59,
          })
          providers.subscriptions.set('sub_bf_e2e_refused', { value: 59, status: 'ACTIVE' })
          providers.refuse.valueChange = true
          assert(await applyAsaasPayment(db, asaasPaid('pay_bf_e2e_refused_1', 59, 'sub_bf_e2e_refused', 'chk_bf_e2e_refused'), {
            userId: USERS.refused, initialPaymentId: 'pay_bf_e2e_refused_1', eventType: 'PAYMENT_CONFIRMED', railDeps: providers.deps,
          }))
          const refusedGranted = await profile(tx, USERS.refused)
          assert(Math.abs(days(refusedGranted.paid_until) - 370) < 0.01, 'a refused price change never costs the access')
          const refusedKey = `rail:renewal-price:${USERS.refused}:black-2026-member-annual-card`
          const refusal = 'asaas-subscription-update-http-400 | invalid_action: Para alterar o valor da assinatura a tokenização deve estar habilitada.'
          let refusedRow = await attempt(tx, 'asaas', refusedKey)
          assertEquals([refusedRow?.status, refusedRow?.provider_status, refusedRow?.subscription_id, refusedRow?.checkout_id, refusedRow?.error],
            ['error', 'RAIL_STEP_FAILED', 'sub_bf_e2e_refused', 'chk_bf_e2e_refused', refusal])
          // Nothing marks the subscription as one whose invoices move instead.
          assertEquals(refusedRow?.context, null)
          assertEquals(await attempt(tx, 'asaas', 'plan-switch:sub_bf_e2e_refused'), null)
          assertEquals(providers.subscriptions.get('sub_bf_e2e_refused')?.value, 59)
          const refusedLedger = async () => (await tx.unsafe(
            `select (select count(*) from public.billing_webhook_events where user_id = $1::uuid)::int as grants,
                    (select count(*) from public.billing_attempts where user_id = $1::uuid and status = 'approved'
                      and attempt_key like 'payment:%')::int as payments,
                    (select count(*) from public.billing_attempts where user_id = $1::uuid and status = 'approved'
                      and event_type = 'CHECKOUT_PAYMENT_ALIAS' and attempt_key = 'checkout:chk_bf_e2e_refused')::int as checkouts`,
            [USERS.refused],
          ))[0]
          const ledgerBefore = await refusedLedger()
          assertEquals(ledgerBefore.payments, 1)
          assertEquals(ledgerBefore.checkouts, 1)
          // The row production holds was written before rows carried the subscription: drop it here,
          // so the retry has to find the subscription through the approved payment of the plan.
          await tx.unsafe(`update public.billing_attempts set subscription_id = null, checkout_id = null
            where provider = 'asaas' and attempt_key = $1`, [refusedKey])
          const mine = async (round: ReturnType<typeof retryRenewalPriceSteps>) =>
            (await round).outcomes.filter((outcome) => outcome.userId === USERS.refused)
          // Asaas still refuses: the step stays pending, with the answer on the row.
          assertEquals((await mine(retryRenewalPriceSteps(db, providers.deps, { force: true }))).map((outcome) => outcome.result), ['failed'])
          refusedRow = await attempt(tx, 'asaas', refusedKey)
          assertEquals([refusedRow?.provider_status, refusedRow?.subscription_id, refusedRow?.error], ['RAIL_STEP_FAILED', 'sub_bf_e2e_refused', refusal])
          // The player pauses the subscription (asaas-cancel): nothing is left to move, so the step
          // closes with the reason and no later run takes it or calls Asaas for it.
          providers.subscriptions.get('sub_bf_e2e_refused')!.status = 'INACTIVE'
          assertEquals((await mine(retryRenewalPriceSteps(db, providers.deps, { force: true }))).map((outcome) => outcome.result), ['closed'])
          refusedRow = await attempt(tx, 'asaas', refusedKey)
          assertEquals([refusedRow?.status, refusedRow?.provider_status, refusedRow?.subscription_id, refusedRow?.error],
            ['ignored', 'RAIL_STEP_CLOSED', 'sub_bf_e2e_refused', 'asaas-subscription-inactive'])
          assertEquals(await attempt(tx, 'asaas', 'plan-switch:sub_bf_e2e_refused'), null)
          const callsWhenClosed = providers.calls.length
          assertEquals(await mine(retryRenewalPriceSteps(db, providers.deps, { force: true })), [])
          assertEquals(providers.calls.length, callsWhenClosed)
          // The player resumes it (asaas-reactivate): the step is pending again, due like a new one.
          providers.subscriptions.get('sub_bf_e2e_refused')!.status = 'ACTIVE'
          await reopenRenewalPriceStep(db, { userId: USERS.refused, subscriptionId: 'sub_bf_e2e_refused' })
          refusedRow = await attempt(tx, 'asaas', refusedKey)
          assertEquals([refusedRow?.status, refusedRow?.provider_status, refusedRow?.error, refusedRow?.created_at === refusedRow?.updated_at],
            ['error', 'RAIL_STEP_FAILED', 'asaas-subscription-reactivated', true])
          // Asaas takes the price: the subscription moves, the switch is recorded and the row closes.
          providers.refuse.valueChange = false
          assertEquals(await mine(retryRenewalPriceSteps(db, providers.deps, { force: true })),
            [{ userId: USERS.refused, plan: 'black-2026-member-annual-card', subscriptionId: 'sub_bf_e2e_refused', result: 'done' }])
          assertEquals(providers.subscriptions.get('sub_bf_e2e_refused')?.value, 90)
          assertEquals((await attempt(tx, 'asaas', 'plan-switch:sub_bf_e2e_refused'))?.plan, 'card-annual')
          refusedRow = await attempt(tx, 'asaas', refusedKey)
          assertEquals([refusedRow?.status, refusedRow?.provider_status, refusedRow?.error], ['ignored', 'RAIL_STEP_DONE', null])
          // Nothing was granted by the retries: same grants, same payments, same clocks.
          assertEquals(await refusedLedger(), ledgerBefore)
          const refusedAfter = await profile(tx, USERS.refused)
          assertEquals([refusedAfter.paid_until, refusedAfter.patron_until, refusedAfter.renews_at],
            [refusedGranted.paid_until, refusedGranted.patron_until, refusedGranted.renews_at])
          assertEquals(refusedAfter.asaas_plan, 'card-annual')
          // Closed for good: another run has nothing to do, and the renewal bills the full-price plan.
          const refusedPuts = providers.calls.filter((call) => call.startsWith('PUT https://api.asaas.com')).length
          assertEquals(await mine(retryRenewalPriceSteps(db, providers.deps, { force: true })), [])
          assertEquals(providers.calls.filter((call) => call.startsWith('PUT https://api.asaas.com')).length, refusedPuts)
          await applyAsaasPayment(db, asaasPaid('pay_bf_e2e_refused_2', 90, 'sub_bf_e2e_refused', 'chk_bf_e2e_refused'), {
            userId: USERS.refused, initialPaymentId: 'pay_bf_e2e_refused_1', eventType: 'PAYMENT_CONFIRMED', railDeps: providers.deps,
          })
          assertEquals((await attempt(tx, 'asaas', 'payment:pay_bf_e2e_refused_2'))?.plan, 'card-annual')

          // D3. Card: the subscription Asaas never lets change price (a paid invoice on it, the
          // first real sale). It keeps R$59 for good, so each invoice Asaas generates is moved to
          // R$90 by itself and the row waits in between. The renewal is granted as the yearly plan.
          const dueIn = (count: number) => new Date(Date.now() + count * DAY_MS).toISOString().slice(0, 10)
          const lookAt = (due: string) => new Date(Date.parse(`${due}T00:00:00Z`) - 60 * DAY_MS).toISOString()
          const SUB = 'sub_bf_e2e_by_invoice'
          const byInvoiceKey = `rail:renewal-price:${USERS.byInvoice}:black-2026-member-annual-card`
          await recordBillingAttempt(db, 'asaas', {
            attempt_key: 'checkout:chk_bf_e2e_by_invoice', status: 'started', user_id: USERS.byInvoice,
            checkout_id: 'chk_bf_e2e_by_invoice', plan: 'black-2026-member-annual-card', tier: 'member', amount: 59,
          })
          providers.subscriptions.set(SUB, { value: 59, status: 'ACTIVE', nextDueDate: dueIn(365) })
          providers.refuse.paidInvoices = true
          const paidRefusal = `asaas-subscription-update-http-400 | ${PAID_INVOICE_REFUSAL.code}: ${PAID_INVOICE_REFUSAL.description}`
          assert(await applyAsaasPayment(db, asaasPaid('pay_bf_e2e_by_invoice_1', 59, SUB, 'chk_bf_e2e_by_invoice'), {
            userId: USERS.byInvoice, initialPaymentId: 'pay_bf_e2e_by_invoice_1', eventType: 'PAYMENT_CONFIRMED', railDeps: providers.deps,
          }))
          const firstYear = await profile(tx, USERS.byInvoice)
          assert(Math.abs(days(firstYear.paid_until) - 370) < 0.01)
          // The row waits: out of the error funnel, with what Asaas said and the day to look again.
          let waitingRow = await attempt(tx, 'asaas', byInvoiceKey)
          assertEquals([waitingRow?.status, waitingRow?.provider_status, waitingRow?.subscription_id, waitingRow?.error],
            ['ignored', 'RAIL_STEP_WAITING', SUB, paidRefusal])
          assertEquals(waitingRow?.context, { renewalByInvoice: true, lookAt: lookAt(dueIn(365)) })
          const byInvoice = async (round: ReturnType<typeof retryRenewalPriceSteps>) =>
            (await round).outcomes.filter((outcome) => outcome.userId === USERS.byInvoice).map((outcome) => outcome.result)
          // Ten months of scheduled runs: not due, so no Asaas call is made for it.
          const callsAsleep = providers.calls.length
          assertEquals(await byInvoice(retryRenewalPriceSteps(db, providers.deps, { now: Date.now() + 300 * DAY_MS })), [])
          assertEquals(providers.calls.length, callsAsleep)
          // Asaas generates the invoice of the renewal 40 days before it is due, at R$59. The
          // scheduled run that finds it moves it to R$90 and never asks the subscription again.
          providers.pending.set(SUB, [{ id: 'pay_bf_e2e_by_invoice_2', subscription: SUB, status: 'PENDING', value: 59,
            dueDate: dueIn(365), billingType: 'CREDIT_CARD' }])
          const subscriptionPuts = () => providers.calls.filter((call) => call === `PUT https://api.asaas.com/v3/subscriptions/${SUB}`).length
          const putsAsleep = subscriptionPuts()
          assertEquals(await byInvoice(retryRenewalPriceSteps(db, providers.deps, { now: Date.now() + 326 * DAY_MS })), ['waiting'])
          assertEquals(providers.pending.get(SUB)?.[0], { id: 'pay_bf_e2e_by_invoice_2', subscription: SUB, status: 'PENDING', value: 90,
            dueDate: dueIn(365), billingType: 'CREDIT_CARD' })
          assertEquals(subscriptionPuts(), putsAsleep)
          assertEquals(providers.subscriptions.get(SUB)?.value, 59)
          waitingRow = await attempt(tx, 'asaas', byInvoiceKey)
          // While that invoice waits to be charged the row names no day: it looks again tomorrow.
          assertEquals([waitingRow?.status, waitingRow?.provider_status, waitingRow?.error, waitingRow?.context],
            ['ignored', 'RAIL_STEP_WAITING', paidRefusal, { renewalByInvoice: true }])
          // Nothing was granted by any of it, and no plan switch is on record.
          assertEquals(await attempt(tx, 'asaas', `plan-switch:${SUB}`), null)
          const sameYear = await profile(tx, USERS.byInvoice)
          assertEquals([sameYear.paid_until, sameYear.renews_at, sameYear.asaas_plan], [firstYear.paid_until, firstYear.renews_at, firstYear.asaas_plan])
          // The webhook put the invoice on record when Asaas created it, as the promo plan. Paid at
          // R$90, it is granted as the yearly plan the subscription renews on, a year on top.
          await recordBillingAttempt(db, 'asaas', {
            attempt_key: 'payment:pay_bf_e2e_by_invoice_2', user_id: USERS.byInvoice, payment_id: 'pay_bf_e2e_by_invoice_2',
            checkout_id: 'chk_bf_e2e_by_invoice', subscription_id: SUB, plan: 'black-2026-member-annual-card', status: 'started',
            provider_status: 'PENDING', event_type: 'PAYMENT_CREATED', amount: 59,
          })
          providers.pending.get(SUB)![0].status = 'CONFIRMED'
          assert(await applyAsaasPayment(db, asaasPaid('pay_bf_e2e_by_invoice_2', 90, SUB, 'chk_bf_e2e_by_invoice'), {
            userId: USERS.byInvoice, initialPaymentId: 'pay_bf_e2e_by_invoice_1', eventType: 'PAYMENT_CONFIRMED', railDeps: providers.deps,
          }))
          const renewed = await attempt(tx, 'asaas', 'payment:pay_bf_e2e_by_invoice_2')
          assertEquals([renewed?.plan, renewed?.status, Number(renewed?.amount), renewed?.error], ['card-annual', 'approved', 90, null])
          assert(Math.abs(days((await profile(tx, USERS.byInvoice)).paid_until) - 740) < 0.01, 'the R$90 renewal adds the next year')
          // The renewal is not a first payment: the step did not run from it.
          assertEquals(subscriptionPuts(), putsAsleep)
          // The year after: the subscription still holds R$59, so the next invoice is born at R$59.
          // This time Asaas refuses the invoice too: the answer goes on the row, which is a failure
          // again (listed by --rail-steps, retried), and still marked to go straight to the invoices.
          providers.subscriptions.get(SUB)!.nextDueDate = dueIn(730)
          assertEquals(await byInvoice(retryRenewalPriceSteps(db, providers.deps, { now: Date.now() + 2 * DAY_MS })), ['waiting'])
          assertEquals((await attempt(tx, 'asaas', byInvoiceKey))?.context, { renewalByInvoice: true, lookAt: lookAt(dueIn(730)) })
          providers.pending.set(SUB, [{ id: 'pay_bf_e2e_by_invoice_3', subscription: SUB, status: 'PENDING', value: 59,
            dueDate: dueIn(730), billingType: 'CREDIT_CARD' }])
          providers.refuse.invoiceChange = true
          assertEquals(await byInvoice(retryRenewalPriceSteps(db, providers.deps, { now: Date.now() + 700 * DAY_MS })), ['failed'])
          waitingRow = await attempt(tx, 'asaas', byInvoiceKey)
          assertEquals([waitingRow?.status, waitingRow?.provider_status, waitingRow?.error, (waitingRow?.context as Row).renewalByInvoice],
            ['error', 'RAIL_STEP_FAILED', 'asaas-renewal-invoice-update-http-400 | invalid_action: Não é possível alterar esta cobrança.', true])
          assertEquals(providers.pending.get(SUB)?.[0].value, 59)
          // The day Asaas takes it, the invoice moves and the row waits again.
          providers.refuse.invoiceChange = false
          assertEquals(await byInvoice(retryRenewalPriceSteps(db, providers.deps, { now: Date.now() + 702 * DAY_MS })), ['waiting'])
          assertEquals(providers.pending.get(SUB)?.[0].value, 90)
          waitingRow = await attempt(tx, 'asaas', byInvoiceKey)
          assertEquals([waitingRow?.status, waitingRow?.provider_status, waitingRow?.error], ['ignored', 'RAIL_STEP_WAITING', 'asaas-subscription-price-refused'])
          assertEquals(subscriptionPuts(), putsAsleep)
          providers.refuse.paidInvoices = false

          // D4. The rows that wait are read the nearest invoice first, by the database: the ones
          // with an invoice generated (they name no day), then by the day each one starts to look.
          // A scheduled round leaves out a row looked at less than a day ago, so one that sleeps
          // for a year never takes the place of one that is due.
          const waits = async (userId: string, subscriptionId: string, lookedDaysAgo: number, lookInDays?: number) => {
            await tx.unsafe(
              `insert into public.billing_attempts (provider, attempt_key, user_id, plan, subscription_id, status, provider_status,
                 event_type, error, context, currency, created_at, updated_at)
               values ('asaas', $1, $2::uuid, 'black-2026-patron-upgrade-card', $3, 'ignored', 'RAIL_STEP_WAITING', 'renewal-price',
                 'asaas-subscription-price-refused', $4::text::jsonb, 'BRL', now() - interval '400 days', now() - make_interval(secs => $5::int))`,
              [`rail:renewal-price:${userId}:black-2026-patron-upgrade-card`, userId, subscriptionId,
                JSON.stringify({ renewalByInvoice: true, ...(lookInDays === undefined ? {} : { lookAt: new Date(Date.now() + lookInDays * DAY_MS).toISOString() }) }),
                Math.round(lookedDaysAgo * 86_400)],
            )
            providers.subscriptions.set(subscriptionId, { value: 15, status: 'ACTIVE', nextDueDate: dueIn(20) })
          }
          await waits(USERS.free, 'sub_bf_e2e_asleep', 300, 300)
          await waits(USERS.monthly, 'sub_bf_e2e_near', 9, -2)
          await waits(USERS.woovi, 'sub_bf_e2e_invoice', 1.01)
          await waits(USERS.late, 'sub_bf_e2e_today', 0.04)
          const D4 = ['sub_bf_e2e_asleep', 'sub_bf_e2e_near', 'sub_bf_e2e_invoice', 'sub_bf_e2e_today']
          const listed = async (limit: number, options?: { dueBy: number }) => (await pendingRenewalPriceSteps(db, limit, options))
            .map((step) => String(step.subscriptionId)).filter((id) => D4.includes(id))
          assertEquals(await listed(100), ['sub_bf_e2e_invoice', 'sub_bf_e2e_today', 'sub_bf_e2e_near', 'sub_bf_e2e_asleep'])
          assertEquals(await listed(100, { dueBy: Date.now() }), ['sub_bf_e2e_invoice', 'sub_bf_e2e_near', 'sub_bf_e2e_asleep'])
          // A list of two is the two that are due: the one asleep, looked at the longest ago, is not in it.
          assertEquals(await listed(2, { dueBy: Date.now() }), ['sub_bf_e2e_invoice', 'sub_bf_e2e_near'])
          const callsD4 = providers.calls.length
          const roundD4 = await retryRenewalPriceSteps(db, providers.deps, { limit: 2, budgetMs: 20_000 })
          assertEquals(roundD4.outcomes.map((outcome) => [outcome.subscriptionId, outcome.result]),
            [['sub_bf_e2e_invoice', 'waiting'], ['sub_bf_e2e_near', 'waiting']])
          assertEquals(roundD4.left, 0)
          assertEquals(providers.calls.slice(callsD4).filter((call) => call.includes('asleep') || call.includes('today')), [])
          await tx.unsafe(`delete from public.billing_attempts where provider = 'asaas' and subscription_id = any($1::text[])`, [D4])

          // E. Kill switch: a claim made inside the window can still be paid (fail-open), but no
          // new checkout at the promo price exists once the window closes in the database.
          const lateCorrelation = `${USERS.late}:pix-late`
          await db.rpc('claim_woovi_checkout_attempt', {
            p_attempt_key: `attempt:${lateCorrelation}`, p_user_id: USERS.late, p_email: 'bf@example.invalid',
            p_correlation_id: lateCorrelation, p_plan: 'black-2026-patron-annual-pix', p_amount: 179,
          })
          await tx.unsafe(`update public.membership_promos set ends_at = now() - interval '1 second' where key like 'black-2026-%'`)
          const closedClaim = await db.rpc('claim_woovi_checkout_attempt', {
            p_attempt_key: `attempt:${USERS.late}:pix-closed`, p_user_id: USERS.late, p_email: 'bf@example.invalid',
            p_correlation_id: `${USERS.late}:pix-closed`, p_plan: 'black-2026-member-annual-pix', p_amount: 59,
          })
          assertEquals(closedClaim.error?.message, 'billing-promo-closed')
          const closedOffer = await db.rpc('membership_card_offer', { p_user_id: USERS.late, p_plan: 'black-2026-member-annual-card' })
          assertEquals(closedOffer.error?.message, 'billing-promo-closed')
          assertEquals((await processWooviPayment(db, wooviPaid(lateCorrelation, 17900, 'charge_bf_e2e_late'), { railDeps: providers.deps })).state, 'paid')
          assert(Math.abs(days((await profile(tx, USERS.late)).patron_until) - 370) < 0.01,
            'a charge created inside the window still becomes access when it is paid')
        } finally {
          console.log = quiet.log
          console.warn = quiet.warn
          console.error = quiet.error
        }
        throw ROLLBACK
      })
    } catch (error) {
      if (error !== ROLLBACK) throw error
    } finally {
      await sql.end()
    }
  },
})

const ONCE = {
  pix: '00000000-0000-4000-8000-000000017861',
  card: '00000000-0000-4000-8000-000000017862',
  race: '00000000-0000-4000-8000-000000017863',
  repeat: '00000000-0000-4000-8000-000000017864',
  creating: '00000000-0000-4000-8000-000000017865',
}

/** A Pix claim of a Black Friday plan, as woovi-checkout makes it, with the Woovi charge it opened. */
async function openPixClaim(
  db: BillingDbClient,
  providers: ReturnType<typeof fakeProviders>,
  userId: string,
  attemptId: string,
  plan: string,
  amount: number,
): Promise<{ claim: BillingDbResult; correlation: string; attemptKey: string }> {
  const correlation = `${userId}:${attemptId}`
  const attemptKey = `attempt:${correlation}`
  const claim = await db.rpc('claim_woovi_checkout_attempt', {
    p_attempt_key: attemptKey, p_user_id: userId, p_email: 'bf@example.invalid',
    p_correlation_id: correlation, p_plan: plan, p_amount: amount,
  })
  if (!claim.error) {
    const globalID = `charge_${attemptId}`
    await db.from('billing_attempts').update({ payment_id: globalID, provider_status: 'ACTIVE' })
      .eq('provider', 'woovi').eq('attempt_key', attemptKey)
    providers.charges.set(correlation, { status: 'ACTIVE', value: Math.round(amount * 100), globalID })
  }
  return { claim, correlation, attemptKey }
}

async function openCharge(db: BillingDbClient, userId: string, onceKey: string, except: string) {
  const { data, error } = await db.rpc('membership_promo_open_charge', { p_user_id: userId, p_promo_key: onceKey, p_except_attempt: except })
  assertEquals(error, null)
  return openPromoChargeOf(data)
}

Deno.test({
  name: 'Black Friday: one purchase and one open charge per account and offer, against the database',
  ignore: !url,
  sanitizeOps: false,
  sanitizeResources: false,
  async fn() {
    const sql = connectSettlementSql(url!, 1) as unknown as { begin: <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>; end: () => Promise<void> }
    try {
      await sql.begin(async (tx) => {
        await tx.unsafe(`select set_config('request.jwt.claims', '{"role":"service_role"}', true)`)
        await tx.unsafe(`insert into auth.users (id, email) select id::uuid, 'bf-once-' || n || '@example.invalid'
          from unnest($1::text[]) with ordinality as u(id, n)`, [Object.values(ONCE)])
        await tx.unsafe(`insert into public.profiles (id, paid, paid_until, patron_until)
          select id::uuid, false, null, null from unnest($1::text[]) as u(id)
          on conflict (id) do update set paid = false, paid_until = null, patron_until = null,
            asaas_subscription_id = null, woovi_subscription_id = null`, [Object.values(ONCE)])
        await tx.unsafe(`update public.membership_promos set starts_at = now() - interval '1 hour',
          ends_at = now() + interval '1 day', sold = 0, quota = 1000000 where key like 'black-2026-%'`)

        const db = postgrestOver(tx)
        const providers = fakeProviders()
        const quiet = { log: console.log, warn: console.warn, error: console.error }
        const errors: string[] = []
        console.log = console.warn = () => {}
        console.error = (...args: unknown[]) => { errors.push(args.map(String).join(' ')) }
        try {
          // F. Pix then Pix (another device): the open QR is reused while Woovi still sells it, and the
          // database refuses a second QR of the offer.
          const first = await openPixClaim(db, providers, ONCE.pix, 'a1', 'black-2026-member-annual-pix', 59)
          assertEquals(first.claim.error, null)
          const reuse = await settlePromoChargeForPix(db, {
            userId: ONCE.pix,
            open: await openCharge(db, ONCE.pix, 'black-2026-member-annual', `attempt:${ONCE.pix}:a2`),
          }, providers.deps)
          assertEquals(reuse, { kind: 'resume', attemptKey: first.attemptKey })
          const second = await openPixClaim(db, providers, ONCE.pix, 'a2', 'black-2026-member-annual-pix', 59)
          assertEquals(second.claim.error?.message, 'billing-promo-pending')

          // G. The first QR expired at Woovi: it is closed (and its reconcile target) and the next QR opens.
          providers.charges.get(first.correlation)!.status = 'EXPIRED'
          const expired = await settlePromoChargeForPix(db, {
            userId: ONCE.pix,
            open: await openCharge(db, ONCE.pix, 'black-2026-member-annual', `attempt:${ONCE.pix}:a2`),
          }, providers.deps)
          assertEquals(expired, { kind: 'proceed' })
          const closedFirst = await attempt(tx, 'woovi', first.attemptKey)
          assertEquals([closedFirst?.status, closedFirst?.error], ['canceled', 'promo-expired'])
          assertEquals((await openPixClaim(db, providers, ONCE.pix, 'a2', 'black-2026-member-annual-pix', 59)).claim.error, null)

          // H. Pix then card: the card checkout deletes the open QR at Woovi first, then records itself.
          const pixYear = await openPixClaim(db, providers, ONCE.card, 'p1', 'black-2026-patron-annual-pix', 179)
          assertEquals(pixYear.claim.error, null)
          const offer = await db.rpc('membership_card_offer', { p_user_id: ONCE.card, p_plan: 'black-2026-patron-annual-card' })
          assertEquals(offer.error, null)
          const offerOpen = openPromoChargeOf((offer.data as Row).open)
          assertEquals(offerOpen?.attemptKey, pixYear.attemptKey)
          assertEquals(await settlePromoChargeForCard(db, { userId: ONCE.card, open: offerOpen }, providers.deps), { kind: 'proceed' })
          assert(providers.calls.includes('DELETE https://api.woovi.com/api/v1/charge/charge_p1'), 'the Woovi charge is deleted')
          assert(!providers.charges.has(pixYear.correlation), 'the old QR can no longer be paid')
          assertEquals((await attempt(tx, 'woovi', pixYear.attemptKey))?.status, 'canceled')
          providers.checkouts.set('chk_once_1', { status: 'ACTIVE' })
          const recorded = await db.rpc('record_card_offer_checkout', {
            p_user_id: ONCE.card, p_plan: 'black-2026-patron-annual-card', p_checkout_id: 'chk_once_1',
            p_email: 'bf@example.invalid', p_checkout_url: 'https://www.asaas.com/checkoutSession/show?id=chk_once_1', p_replaces: null,
          })
          assertEquals(recorded.error, null)

          // I. Card then card: the same hosted checkout comes back while it has time left.
          const cardOffer = await db.rpc('membership_card_offer', { p_user_id: ONCE.card, p_plan: 'black-2026-patron-annual-card' })
          const cardOpen = openPromoChargeOf((cardOffer.data as Row).open)
          assertEquals(cardOpen?.attemptKey, 'checkout:chk_once_1')
          assertEquals(await settlePromoChargeForCard(db, { userId: ONCE.card, open: cardOpen }, providers.deps),
            { kind: 'reuse', url: 'https://www.asaas.com/checkoutSession/show?id=chk_once_1' })
          // An hour later it is cancelled at Asaas instead, and a new one may open.
          assertEquals(await settlePromoChargeForCard(db, { userId: ONCE.card, open: cardOpen, now: Date.now() + 50 * 60_000 }, providers.deps),
            { kind: 'proceed' })
          assertEquals(providers.checkouts.get('chk_once_1')?.status, 'CANCELED')
          assertEquals((await attempt(tx, 'asaas', 'checkout:chk_once_1'))?.status, 'canceled')

          // Card then Pix: the hosted checkout of the offer is cancelled before the QR opens.
          providers.checkouts.set('chk_once_2', { status: 'ACTIVE' })
          assertEquals((await db.rpc('record_card_offer_checkout', {
            p_user_id: ONCE.card, p_plan: 'black-2026-patron-annual-card', p_checkout_id: 'chk_once_2',
            p_email: 'bf@example.invalid', p_checkout_url: 'https://www.asaas.com/checkoutSession/show?id=chk_once_2', p_replaces: null,
          })).error, null)
          assertEquals((await openPixClaim(db, providers, ONCE.card, 'p2', 'black-2026-patron-annual-pix', 179)).claim.error?.message,
            'billing-promo-pending', 'no QR opens next to an open card checkout')
          assertEquals(await settlePromoChargeForPix(db, {
            userId: ONCE.card,
            open: await openCharge(db, ONCE.card, 'black-2026-patron-annual', `attempt:${ONCE.card}:p2`),
          }, providers.deps), { kind: 'proceed' })
          assertEquals(providers.checkouts.get('chk_once_2')?.status, 'CANCELED')
          assertEquals((await openPixClaim(db, providers, ONCE.card, 'p2', 'black-2026-patron-annual-pix', 179)).claim.error, null)

          // J. A QR paid while the card checkout tries to close it: nothing new opens, the webhook grants
          // the paid one, and from then on the offer is sold out for the account on both rails. (The
          // member year bought is checked the same way in K.)
          const raced = await openPixClaim(db, providers, ONCE.race, 'r1', 'black-2026-patron-annual-pix', 179)
          providers.charges.get(raced.correlation)!.status = 'COMPLETED'
          const racedOffer = await db.rpc('membership_card_offer', { p_user_id: ONCE.race, p_plan: 'black-2026-patron-annual-card' })
          assertEquals(await settlePromoChargeForCard(db, { userId: ONCE.race, open: openPromoChargeOf((racedOffer.data as Row).open) }, providers.deps),
            { kind: 'refuse', error: 'billing-promo-pending' })
          assertEquals((await attempt(tx, 'woovi', raced.attemptKey))?.status, 'started', 'a paid QR is never closed')
          assertEquals((await processWooviPayment(db, wooviPaid(raced.correlation, 17900, 'charge_r1'), { railDeps: providers.deps })).state, 'paid')
          assertEquals((await db.rpc('membership_card_offer', { p_user_id: ONCE.race, p_plan: 'black-2026-patron-annual-card' })).error?.message,
            'billing-promo-already-used')
          assertEquals((await openPixClaim(db, providers, ONCE.race, 'r2', 'black-2026-patron-annual-pix', 179)).claim.error?.message,
            'billing-promo-already-used')
          assertEquals(await settlePromoChargeForPix(db, {
            userId: ONCE.race,
            open: await openCharge(db, ONCE.race, 'black-2026-patron-annual', `attempt:${ONCE.race}:r3`),
          }, providers.deps), { kind: 'proceed' }, 'nothing of the offer is left open')

          // K. The webhook applies a promotion once: a resent event of the same charge (webhook, status
          // poll, reconcile) grants nothing more. A second paid charge of the offer, if a provider let
          // one through, still becomes access (fail-open) and is marked for a manual refund.
          const bought = await openPixClaim(db, providers, ONCE.repeat, 'k1', 'black-2026-member-annual-pix', 59)
          const paidOnce = await processWooviPayment(db, wooviPaid(bought.correlation, 5900, 'charge_k1'), { railDeps: providers.deps })
          assertEquals(paidOnce.state, 'paid')
          const afterOnce = await profile(tx, ONCE.repeat)
          for (let i = 0; i < 2; i += 1) {
            assertEquals((await processWooviPayment(db, wooviPaid(bought.correlation, 5900, 'charge_k1'), { railDeps: providers.deps })).state, 'duplicate')
          }
          assertEquals((await profile(tx, ONCE.repeat)).paid_until, afterOnce.paid_until, 'a resent event adds no day')
          assertEquals((await attempt(tx, 'woovi', 'payment:charge_k1'))?.error ?? null, null, 'the first purchase carries no evidence')
          assertEquals(errors.filter((line) => line.includes('promo-repeat')).length, 0)
          // The year it granted also takes the account out of the offer rules (more than 45 days of
          // member). Both rails still give the purchase as the reason (QA, 11/11).
          assert(Date.parse(String(afterOnce.paid_until)) > Date.now() + 45 * DAY_MS, 'the member year is on the clock')
          assertEquals((await db.rpc('membership_card_offer', { p_user_id: ONCE.repeat, p_plan: 'black-2026-member-annual-card' })).error?.message,
            'billing-promo-already-used', 'the card refuses the member year again as already used')
          assertEquals((await openPixClaim(db, providers, ONCE.repeat, 'k2', 'black-2026-member-annual-pix', 59)).claim.error?.message,
            'billing-promo-already-used', 'and so does the Pix')

          await tx.unsafe(`insert into public.billing_attempts (provider, attempt_key, user_id, checkout_id, plan, status, amount, currency, tier, error)
            values ('woovi', $1, $2::uuid, $3, 'black-2026-member-annual-pix', 'canceled', 59, 'BRL', 'member', 'promo-superseded')`,
            [`attempt:${ONCE.repeat}:k0`, ONCE.repeat, `${ONCE.repeat}:k0`])
          assertEquals((await processWooviPayment(db, wooviPaid(`${ONCE.repeat}:k0`, 5900, 'charge_k0'), { railDeps: providers.deps })).state, 'paid',
            'a paid charge always becomes access')
          assert(Math.abs((Date.parse(String((await profile(tx, ONCE.repeat)).paid_until)) - Date.parse(String(afterOnce.paid_until))) / DAY_MS - 370) < 0.01)
          assert(String((await attempt(tx, 'woovi', 'payment:charge_k0'))?.error).includes('promo-repeat'), 'the second Pix purchase is marked')
          await recordBillingAttempt(db, 'asaas', {
            attempt_key: 'checkout:chk_once_k', status: 'started', user_id: ONCE.repeat,
            checkout_id: 'chk_once_k', plan: 'black-2026-member-annual-card', tier: 'member', amount: 59,
          })
          providers.subscriptions.set('sub_once_k', { value: 59, status: 'ACTIVE' })
          assert(await applyAsaasPayment(db, asaasPaid('pay_once_k1', 59, 'sub_once_k', 'chk_once_k'), {
            userId: ONCE.repeat, initialPaymentId: 'pay_once_k1', eventType: 'PAYMENT_CONFIRMED', railDeps: providers.deps,
          }))
          assertEquals((await attempt(tx, 'asaas', 'payment:pay_once_k1'))?.error, 'promo-repeat', 'the card purchase of the same offer is marked too')
          assertEquals(errors.filter((line) => line.includes('promo-repeat')).length, 2, 'each one leaves a log line')
          await applyAsaasPayment(db, { ...asaasPaid('pay_once_k1', 59, 'sub_once_k', 'chk_once_k'), status: 'RECEIVED' }, {
            userId: ONCE.repeat, initialPaymentId: 'pay_once_k1', eventType: 'PAYMENT_RECEIVED', railDeps: providers.deps,
          })
          assertEquals(errors.filter((line) => line.includes('promo-repeat')).length, 3, 'a resent event of the marked payment keeps its mark')

          // L. A QR whose status poll failed (`error`) is still payable. Once paid, its claim is approved
          // like a started one, so the offer has no open charge left.
          const polled = await openPixClaim(db, providers, ONCE.pix, 'l1', 'black-2026-patron-annual-pix', 179)
          assertEquals(polled.claim.error, null)
          await tx.unsafe(`update public.billing_attempts set status = 'error', error = 'woovi-api-timeout'
            where provider = 'woovi' and attempt_key = $1`, [polled.attemptKey])
          assertEquals((await openCharge(db, ONCE.pix, 'black-2026-patron-annual', 'none'))?.attemptKey, polled.attemptKey)
          assertEquals((await processWooviPayment(db, wooviPaid(polled.correlation, 17900, 'charge_l1'), { railDeps: providers.deps })).state, 'paid')
          assertEquals((await attempt(tx, 'woovi', polled.attemptKey))?.status, 'approved')
          assertEquals(await openCharge(db, ONCE.pix, 'black-2026-patron-annual', 'none'), null)

          // M. A QR still being created (review, 11/11): its claim has no charge yet, so Woovi answers
          // 404 for it until the create returns. Neither checkout closes it, and no provider is asked.
          const mKey = `attempt:${ONCE.creating}:m1`
          const nextKey = `attempt:${ONCE.creating}:m2`
          assertEquals((await db.rpc('claim_woovi_checkout_attempt', {
            p_attempt_key: mKey, p_user_id: ONCE.creating, p_email: 'bf@example.invalid',
            p_correlation_id: `${ONCE.creating}:m1`, p_plan: 'black-2026-member-annual-pix', p_amount: 59,
          })).error, null)
          // Each PostgREST request is its own transaction in production, so its now() is the wall
          // clock; here one transaction holds the whole test, so stamp the claim like its own request.
          await tx.unsafe(`update public.billing_attempts set updated_at = clock_timestamp()
            where provider = 'woovi' and attempt_key = $1`, [mKey])
          const callsBeforeM = providers.calls.length
          const creatingOpen = await openCharge(db, ONCE.creating, 'black-2026-member-annual', nextKey)
          assertEquals([creatingOpen?.attemptKey, creatingOpen?.providerStatus, creatingOpen?.paymentId], [mKey, 'CREATING', undefined])
          assert(Date.now() - Date.parse(creatingOpen?.updatedAt ?? '') < 30_000, 'the timestamp of the RPC parses as now')
          assertEquals(await settlePromoChargeForPix(db, { userId: ONCE.creating, open: creatingOpen }, providers.deps),
            { kind: 'refuse', error: 'billing-promo-pending' })
          const creatingOffer = await db.rpc('membership_card_offer', { p_user_id: ONCE.creating, p_plan: 'black-2026-member-annual-card' })
          assertEquals(await settlePromoChargeForCard(db, {
            userId: ONCE.creating, open: openPromoChargeOf((creatingOffer.data as Row).open),
          }, providers.deps), { kind: 'refuse', error: 'billing-promo-pending' })
          assertEquals(providers.calls.length, callsBeforeM, 'nobody asks Woovi about a QR still being created')
          assertEquals((await attempt(tx, 'woovi', mKey))?.status, 'started')

          // Its create hangs past the window. Woovi has nothing when asked, but the late create saves
          // its charge right then: the close does not land and nothing new opens.
          await tx.unsafe(`update public.billing_attempts set updated_at = clock_timestamp() - interval '1 minute'
            where provider = 'woovi' and attempt_key = $1`, [mKey])
          const staleOpen = await openCharge(db, ONCE.creating, 'black-2026-member-annual', nextKey)
          providers.hooks.wooviRead = async () => {
            providers.hooks.wooviRead = undefined
            await tx.unsafe(`update public.billing_attempts set payment_id = 'charge_m1', provider_status = 'ACTIVE',
              updated_at = clock_timestamp() where provider = 'woovi' and attempt_key = $1`, [mKey])
          }
          assertEquals(await settlePromoChargeForPix(db, { userId: ONCE.creating, open: staleOpen }, providers.deps),
            { kind: 'refuse', error: 'billing-promo-pending' })
          const kept = await attempt(tx, 'woovi', mKey)
          assertEquals([kept?.status, kept?.payment_id], ['started', 'charge_m1'], 'the claim keeps the charge the late create saved')

          // No late create: the abandoned claim closes, and the next QR of the offer may open.
          await tx.unsafe(`update public.billing_attempts set payment_id = null, provider_status = 'CREATING',
            updated_at = clock_timestamp() - interval '1 minute' where provider = 'woovi' and attempt_key = $1`, [mKey])
          assertEquals(await settlePromoChargeForPix(db, {
            userId: ONCE.creating, open: await openCharge(db, ONCE.creating, 'black-2026-member-annual', nextKey),
          }, providers.deps), { kind: 'proceed' })
          const abandoned = await attempt(tx, 'woovi', mKey)
          assertEquals([abandoned?.status, abandoned?.error], ['canceled', 'promo-abandoned'])
          assertEquals((await openPixClaim(db, providers, ONCE.creating, 'm2', 'black-2026-member-annual-pix', 59)).claim.error, null)
        } finally {
          console.log = quiet.log
          console.warn = quiet.warn
          console.error = quiet.error
        }
        throw ROLLBACK
      })
    } catch (error) {
      if (error !== ROLLBACK) throw error
    } finally {
      await sql.end()
    }
  },
})

const FRAME = {
  pix: '00000000-0000-4000-8000-000000017871',
  card: '00000000-0000-4000-8000-000000017872',
  apple: '00000000-0000-4000-8000-000000017873',
  google: '00000000-0000-4000-8000-000000017874',
  stripe: '00000000-0000-4000-8000-000000017875',
  late: '00000000-0000-4000-8000-000000017876',
  plain: '00000000-0000-4000-8000-000000017877',
  reconciled: '00000000-0000-4000-8000-000000017878',
  stripeRenewal: '00000000-0000-4000-8000-000000017879',
  giftPayer: '00000000-0000-4000-8000-000000017880',
  giftRecipient: '00000000-0000-4000-8000-000000017881',
  killed: '00000000-0000-4000-8000-000000017882',
}

const stripeTime = (created: number) => new Date(created * 1000).toISOString()

/** A checkout event as stripe-webhook applies it: the audit row carries the session's payment_status. */
function stripeCheckout(type: string, userId: string, session: string, created: number, paymentStatus: string): BillingEvent {
  const eventId = `evt_${session}_${created}`
  return {
    provider: 'stripe', grantKey: eventId, eventId, eventType: type, userId, paid: true, tier: 'member',
    expiresAt: new Date(Date.now() + 30 * DAY_MS).toISOString(),
    providerPatch: { stripe_event_created_at: created, stripe_customer_id: `cus_${session}` },
    audit: {
      attempt_key: `checkout:${session}`, user_id: userId, checkout_id: session, customer_id: `cus_${session}`,
      subscription_id: `sub_${session}`, status: stripeAttemptStatus(type, paymentStatus), provider_status: paymentStatus,
      event_id: eventId, event_type: type, amount: 10, currency: 'USD',
      updated_at: stripeTime(created), created_at: stripeTime(created), plan: 'card',
    },
  }
}

/** A customer.subscription.* event as stripe-webhook applies it: paid while active or trialing. */
function stripeSubscription(userId: string, session: string, created: number, status: string, periodEnd: string): BillingEvent {
  const eventId = `evt_sub_${session}_${created}`
  const type = 'customer.subscription.updated'
  return {
    provider: 'stripe', grantKey: eventId, eventId, eventType: type, userId, paid: ['active', 'trialing'].includes(status),
    tier: 'member', expiresAt: periodEnd,
    providerPatch: { stripe_event_created_at: created, stripe_customer_id: `cus_${session}` },
    audit: {
      attempt_key: `subscription:sub_${session}`, user_id: userId, customer_id: `cus_${session}`, subscription_id: `sub_${session}`,
      status: stripeAttemptStatus(type, status), provider_status: status, event_id: eventId, event_type: type, currency: 'USD',
      updated_at: stripeTime(created), created_at: stripeTime(created), plan: 'card',
    },
  }
}

/** An invoice event as stripe-webhook records it (recordStripeEvent): the row names no account. */
function stripeInvoice(db: BillingDbClient, type: string, invoice: string, session: string, created: number, invoiceStatus: string) {
  return recordBillingAttempt(db, 'stripe', {
    attempt_key: `invoice:${invoice}`, customer_id: `cus_${session}`, subscription_id: `sub_${session}`,
    status: stripeAttemptStatus(type, invoiceStatus), provider_status: invoiceStatus, event_id: `evt_${invoice}_${created}`,
    event_type: type, amount: 10, currency: 'USD', updated_at: stripeTime(created), created_at: stripeTime(created), plan: 'card',
  })
}

async function frames(tx: Tx, userId: string): Promise<number> {
  const rows = await tx.unsafe(`select count(*)::int as n from public.multiplayer_medal_awards
    where user_id = $1::uuid and medal_key = 'black_2026' and season_key = 'black-2026'`, [userId])
  return Number(rows[0].n)
}

/** A store event as native-store-webhook and native-store-validate build it (billingEvent). */
function storeEvent(
  platform: 'apple' | 'google',
  userId: string,
  eventId: string,
  transaction: string,
  options: { status?: string; expiresAt?: string } = {},
): BillingEvent {
  const expiresAt = options.expiresAt ?? new Date(Date.now() + 30 * DAY_MS).toISOString()
  const status = platform === 'google' ? options.status ?? 'SUBSCRIPTION_STATE_ACTIVE' : options.status
  return {
    provider: platform,
    grantKey: `${platform}:${eventId}`,
    eventId,
    eventType: 'SUBSCRIBED',
    userId,
    expiresAt,
    paid: platform === 'apple'
      ? appleSubscriptionEntitlementPaid(Date.parse(expiresAt), status === 'revoked')
      : googlePlaySubscriptionEntitlementPaid(Date.parse(expiresAt), status),
    tier: 'member',
    providerPatch: platform === 'apple'
      ? {
          native_store_account_id: `acct_${userId}`, native_subscription_product_id: 'ios_member_monthly',
          native_subscription_purchased_at: new Date().toISOString(), native_subscription_status: status,
          native_subscription_expires_at: expiresAt, apple_original_transaction_id: `orig_${userId}`, apple_transaction_id: transaction,
        }
      : {
          native_store_account_id: `acct_${userId}`, native_subscription_product_id: 'play_member_monthly',
          native_subscription_status: status, native_subscription_renews: true,
          native_subscription_expires_at: expiresAt, google_purchase_token: `token_${userId}`, google_order_id: transaction,
        },
    audit: { attempt_key: `${platform}:${eventId}`, user_id: userId, payment_id: transaction, plan: 'store', status: 'approved' },
  }
}

Deno.test({
  name: 'Black 26 frame: Pix, card, gift, App Store, Google Play and Stripe payments of the window, against the database',
  ignore: !url,
  sanitizeOps: false,
  sanitizeResources: false,
  async fn() {
    const sql = connectSettlementSql(url!, 1) as unknown as { begin: <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>; end: () => Promise<void> }
    try {
      await sql.begin(async (tx) => {
        await tx.unsafe(`select set_config('request.jwt.claims', '{"role":"service_role"}', true)`)
        await tx.unsafe(`insert into auth.users (id, email) select id::uuid, 'black26-e2e-' || n || '@example.invalid'
          from unnest($1::text[]) with ordinality as u(id, n)`, [Object.values(FRAME)])
        await tx.unsafe(`insert into public.profiles (id, paid, paid_until, patron_until)
          select id::uuid, false, null, null from unnest($1::text[]) as u(id)
          on conflict (id) do update set paid = false, paid_until = null, patron_until = null`, [Object.values(FRAME)])
        const window = (open: boolean) => tx.unsafe(`update public.membership_promos
          set starts_at = now() - interval '1 hour', ends_at = ${open ? `now() + interval '1 day'` : `now() - interval '1 second'`}
          where key like 'black-2026-%'`)
        // An iPhone subscriber and a card subscriber (Stripe) from before the window.
        await tx.unsafe(`update public.membership_promos set starts_at = now() + interval '1 hour' where key like 'black-2026-%'`)

        const db = postgrestOver(tx)
        const providers = fakeProviders()
        const quiet = { log: console.log, warn: console.warn, error: console.error }
        console.log = console.warn = console.error = () => {}
        try {
          await applyBillingEvent(db, storeEvent('apple', FRAME.apple, 'notif-before', 'apple_tx_1', { status: 'active' }))
          assertEquals((await profile(tx, FRAME.apple)).paid, true)
          assertEquals(await frames(tx, FRAME.apple), 0, 'a subscription from before the window has no frame')
          const subscribed = Math.floor(Date.now() / 1000)
          await applyBillingEvent(db, stripeCheckout('checkout.session.completed', FRAME.stripeRenewal, 'cs_frame_renewal', subscribed, 'paid'))
          assertEquals((await profile(tx, FRAME.stripeRenewal)).paid, true)
          assertEquals(await frames(tx, FRAME.stripeRenewal), 0, 'a Stripe subscription from before the window has no frame')
          await window(true)

          // Pix (woovi-webhook): a monthly Pix paid in the window.
          const correlation = `${FRAME.pix}:frame-pix`
          await db.rpc('claim_woovi_checkout_attempt', {
            p_attempt_key: `attempt:${correlation}`, p_user_id: FRAME.pix, p_email: 'b26@example.invalid',
            p_correlation_id: correlation, p_plan: 'pix', p_amount: 12,
          })
          assertEquals((await processWooviPayment(db, wooviPaid(correlation, 1200, 'charge_frame_pix'), { railDeps: providers.deps })).state, 'paid')
          assertEquals(await frames(tx, FRAME.pix), 1, 'a Pix payment earns the frame')
          assertEquals((await processWooviPayment(db, wooviPaid(correlation, 1200, 'charge_frame_pix'), { railDeps: providers.deps })).state, 'duplicate')
          assertEquals(await frames(tx, FRAME.pix), 1, 'a resent webhook keeps one frame')

          // Card (asaas-webhook): the monthly card plan.
          await recordBillingAttempt(db, 'asaas', {
            attempt_key: 'checkout:chk_frame_card', status: 'started', user_id: FRAME.card,
            checkout_id: 'chk_frame_card', plan: 'card', tier: 'member', amount: 10,
          })
          providers.subscriptions.set('sub_frame_card', { value: 10, status: 'ACTIVE' })
          assert(await applyAsaasPayment(db, asaasPaid('pay_frame_card_1', 10, 'sub_frame_card', 'chk_frame_card'), {
            userId: FRAME.card, initialPaymentId: 'pay_frame_card_1', eventType: 'PAYMENT_CONFIRMED', railDeps: providers.deps,
          }))
          assertEquals(await frames(tx, FRAME.card), 1, 'a card payment earns the frame')

          // Card, recovered by the reconcile job (asaas-admin-reconcile, recovery: true): the payment's
          // own time counts, not the time the job runs. Asaas reports the day: noon in Brasília.
          await recordBillingAttempt(db, 'asaas', {
            attempt_key: 'checkout:chk_frame_reconcile', status: 'started', user_id: FRAME.reconciled,
            checkout_id: 'chk_frame_reconcile', plan: 'card', tier: 'member', amount: 10,
          })
          providers.subscriptions.set('sub_frame_reconcile', { value: 10, status: 'ACTIVE' })
          const brasiliaDay = (msAgo: number) => new Date(Date.now() - msAgo - 3 * 3600_000).toISOString().slice(0, 10)
          const longAgo = brasiliaDay(20 * DAY_MS)
          assert(await applyAsaasPayment(db, {
            ...asaasPaid('pay_frame_reconcile_old', 10, 'sub_frame_reconcile', 'chk_frame_reconcile'),
            dueDate: longAgo, confirmedDate: longAgo,
          }, {
            userId: FRAME.reconciled, initialPaymentId: 'pay_frame_reconcile_old', eventType: 'ADMIN_RECONCILE',
            recovery: true, railDeps: providers.deps,
          }))
          assertEquals((await profile(tx, FRAME.reconciled)).paid, true, 'the recovered payment becomes access')
          assertEquals(await frames(tx, FRAME.reconciled), 0, 'a payment from before the window, recovered inside it, earns nothing')
          // Yesterday's noon in Brasília, inside a window opened three days ago.
          await tx.unsafe(`update public.membership_promos set starts_at = now() - interval '3 days' where key like 'black-2026-%'`)
          const yesterday = brasiliaDay(DAY_MS)
          assert(await applyAsaasPayment(db, {
            ...asaasPaid('pay_frame_reconcile_new', 10, 'sub_frame_reconcile', 'chk_frame_reconcile'),
            dueDate: yesterday, confirmedDate: yesterday,
          }, {
            userId: FRAME.reconciled, initialPaymentId: 'pay_frame_reconcile_old', eventType: 'ADMIN_RECONCILE',
            recovery: true, railDeps: providers.deps,
          }))
          assertEquals(await frames(tx, FRAME.reconciled), 1, 'a payment of the window, recovered, earns the frame')
          await window(true)

          // App Store: the same transaction validated again earns nothing; the renewal does.
          await applyBillingEvent(db, storeEvent('apple', FRAME.apple, 'validate-same', 'apple_tx_1'))
          assertEquals(await frames(tx, FRAME.apple), 0, 'the transaction the subscriber already held earns nothing')
          await applyBillingEvent(db, storeEvent('apple', FRAME.apple, 'notif-renew', 'apple_tx_2', { status: 'active' }))
          assertEquals(await frames(tx, FRAME.apple), 1, 'an App Store renewal earns the frame')

          // Google Play: a pending purchase earns nothing, the purchase once paid does.
          await applyBillingEvent(db, storeEvent('google', FRAME.google, 'msg-pending', 'GPA.frame..0', { status: 'SUBSCRIPTION_STATE_PENDING' }))
          assertEquals(await frames(tx, FRAME.google), 0, 'a pending Google Play purchase earns nothing')
          await applyBillingEvent(db, storeEvent('google', FRAME.google, 'msg-active', 'GPA.frame..0'))
          assertEquals((await profile(tx, FRAME.google)).paid, true)
          assertEquals(await frames(tx, FRAME.google), 1, 'a Google Play subscription earns the frame')

          // Stripe (stripe-webhook): a completed checkout Stripe reports paid.
          const paidAt = Math.floor(Date.now() / 1000)
          await applyBillingEvent(db, stripeCheckout('checkout.session.completed', FRAME.stripe, 'cs_frame_stripe', paidAt, 'paid'))
          assertEquals(await frames(tx, FRAME.stripe), 1, 'a Stripe subscription earns the frame')

          // Stripe renewal with a declined card. Stripe moves the period about an hour before it
          // charges (the rollover stays active), the charge fails, the subscription goes past due.
          const periodEnd = new Date(Date.now() + 60 * DAY_MS).toISOString()
          await applyBillingEvent(db, stripeSubscription(FRAME.stripeRenewal, 'cs_frame_renewal', subscribed + 10, 'active', periodEnd))
          assertEquals(Date.parse(String((await profile(tx, FRAME.stripeRenewal)).renews_at)), Date.parse(periodEnd), 'the rollover moves the period')
          assertEquals(await frames(tx, FRAME.stripeRenewal), 0, 'a period Stripe moves before it charges earns nothing')
          await stripeInvoice(db, 'invoice.payment_failed', 'in_frame_renewal', 'cs_frame_renewal', subscribed + 20, 'open')
          await applyBillingEvent(db, stripeSubscription(FRAME.stripeRenewal, 'cs_frame_renewal', subscribed + 30, 'past_due', periodEnd))
          assertEquals((await profile(tx, FRAME.stripeRenewal)).paid, false)
          assertEquals(await frames(tx, FRAME.stripeRenewal), 0, 'a declined Stripe renewal earns nothing')
          // A retry charges the card in the window: the invoice is paid.
          await stripeInvoice(db, 'invoice.paid', 'in_frame_renewal', 'cs_frame_renewal', subscribed + 40, 'paid')
          await applyBillingEvent(db, stripeSubscription(FRAME.stripeRenewal, 'cs_frame_renewal', subscribed + 41, 'active', periodEnd))
          assertEquals((await profile(tx, FRAME.stripeRenewal)).paid, true)
          assertEquals(await frames(tx, FRAME.stripeRenewal), 1, 'the renewal Stripe charges in the window earns the frame')

          // A gift (woovi-checkout + woovi-webhook): the payer and the recipient both earn the frame.
          const recipientKey = String((await profile(tx, FRAME.giftRecipient)).user_key)
          const gift = `${FRAME.giftPayer}:frame-gift`
          const giftClaim = await db.rpc('claim_woovi_checkout_attempt', {
            p_attempt_key: `attempt:${gift}`, p_user_id: FRAME.giftPayer, p_email: 'b26@example.invalid',
            p_correlation_id: gift, p_plan: 'gift-pix', p_amount: 12, p_recipient: recipientKey,
          })
          assertEquals(giftClaim.error, null)
          await tx.unsafe(`update public.billing_attempts set payment_id = 'charge_frame_gift'
            where provider = 'woovi' and attempt_key = $1`, [`attempt:${gift}`])
          const giftPaid = await processWooviPayment(db, wooviPaid(gift, 1200, 'charge_frame_gift'), { railDeps: providers.deps })
          assertEquals([giftPaid.state, giftPaid.gift, giftPaid.beneficiaryUserId], ['paid', true, FRAME.giftRecipient])
          assertEquals((await profile(tx, FRAME.giftRecipient)).paid, true)
          assertEquals((await profile(tx, FRAME.giftPayer)).paid, false, 'the gift is the recipient\'s membership')
          assertEquals(await frames(tx, FRAME.giftRecipient), 1, 'the gift recipient earns the frame')
          assertEquals(await frames(tx, FRAME.giftPayer), 1, 'the account that paid for the gift earns the frame')

          // After the window: a QR of a Black Friday offer opened inside it is the campaign itself and
          // still earns the frame; a regular Pix plan does not.
          const late = `${FRAME.late}:frame-late`
          await db.rpc('claim_woovi_checkout_attempt', {
            p_attempt_key: `attempt:${late}`, p_user_id: FRAME.late, p_email: 'b26@example.invalid',
            p_correlation_id: late, p_plan: 'black-2026-member-annual-pix', p_amount: 59,
          })
          await window(false)
          const plain = `${FRAME.plain}:frame-plain`
          await db.rpc('claim_woovi_checkout_attempt', {
            p_attempt_key: `attempt:${plain}`, p_user_id: FRAME.plain, p_email: 'b26@example.invalid',
            p_correlation_id: plain, p_plan: 'pix', p_amount: 12,
          })
          assertEquals((await processWooviPayment(db, wooviPaid(late, 5900, 'charge_frame_late'), { railDeps: providers.deps })).state, 'paid')
          assertEquals((await processWooviPayment(db, wooviPaid(plain, 1200, 'charge_frame_plain'), { railDeps: providers.deps })).state, 'paid')
          assertEquals(await frames(tx, FRAME.late), 1, 'a Black Friday offer paid after the window earns the frame')
          assertEquals(await frames(tx, FRAME.plain), 0, 'a regular payment after the window earns nothing')
          assertEquals((await profile(tx, FRAME.plain)).paid, true, 'and still becomes access')

          // The kill switch in the middle of a day, then a backfill (QA t_ac9887fe). Asaas confirms a
          // card payment two hours ago, inside the window; the webhook records it after the window
          // closed. The trigger judges it then: no frame. grant_asaas_payment dates the row by the
          // payment, inside the window, and the backfill still leaves it alone.
          await tx.unsafe(`update public.membership_promos set starts_at = now() - interval '1 day',
            ends_at = now() - interval '1 minute' where key like 'black-2026-%'`)
          await recordBillingAttempt(db, 'asaas', {
            attempt_key: 'checkout:chk_frame_killed', status: 'started', user_id: FRAME.killed,
            checkout_id: 'chk_frame_killed', plan: 'card', tier: 'member', amount: 10,
          })
          providers.subscriptions.set('sub_frame_killed', { value: 10, status: 'ACTIVE' })
          const confirmed = new Date(Date.now() - 2 * 3600_000).toISOString()
          assert(await applyAsaasPayment(db, {
            ...asaasPaid('pay_frame_killed', 10, 'sub_frame_killed', 'chk_frame_killed'), confirmedDate: confirmed,
          }, { userId: FRAME.killed, initialPaymentId: 'pay_frame_killed', eventType: 'PAYMENT_CONFIRMED', railDeps: providers.deps }))
          assertEquals((await profile(tx, FRAME.killed)).paid, true, 'the payment after the kill switch becomes access')
          assertEquals(await frames(tx, FRAME.killed), 0, 'a card payment the webhook records after the kill switch earns nothing')
          const [row] = await tx.unsafe(`select event.created_at < promo.ends_at as dated_inside,
              event.recorded_at > promo.ends_at as recorded_after
            from public.billing_webhook_events event, public.membership_promos promo
            where event.provider = 'asaas' and event.grant_key = 'payment:pay_frame_killed'
              and promo.key = 'black-2026-member-annual'`)
          assertEquals([row.dated_inside, row.recorded_after], [true, true], 'dated inside the window, recorded after it')
          await tx.unsafe('select public.backfill_black_2026_frames()')
          assertEquals(await frames(tx, FRAME.killed), 0, 'the backfill leaves the payment its trigger judged alone')
        } finally {
          console.log = quiet.log
          console.warn = quiet.warn
          console.error = quiet.error
        }
        throw ROLLBACK
      })
    } catch (error) {
      if (error !== ROLLBACK) throw error
    } finally {
      await sql.end()
    }
  },
})

const INVOICE = {
  year: '00000000-0000-4000-8000-000000017881',
  upgrade: '00000000-0000-4000-8000-000000017882',
  abandoned: '00000000-0000-4000-8000-000000017883',
}

// The promo card plans through the invoice path (asaasPromoInvoice.ts): the subscription holds the
// renewal price before its first invoice is paid, and the buyer pays that invoice at the promo
// price. The real offer, record and grant SQL run with the real checkout and webhook code; Asaas
// is the fake that refuses a price change once an invoice is paid, as production did.
Deno.test({
  name: 'Black Friday card plans: the renewal price is on the subscription before the first invoice is paid, against the database',
  ignore: !url,
  sanitizeOps: false,
  sanitizeResources: false,
  async fn() {
    const sql = connectSettlementSql(url!, 1) as unknown as { begin: <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>; end: () => Promise<void> }
    try {
      await sql.begin(async (tx) => {
        await tx.unsafe(`select set_config('request.jwt.claims', '{"role":"service_role"}', true)`)
        await tx.unsafe(`insert into auth.users (id, email) select id::uuid, 'bf-invoice-' || n || '@example.invalid'
          from unnest($1::text[]) with ordinality as u(id, n)`, [Object.values(INVOICE)])
        await tx.unsafe(`insert into public.profiles (id, paid, paid_until, woovi_subscription_id, woovi_canceled)
          values ($1::uuid, false, null, null, false),
                 ($2::uuid, true, now() + interval '10 days', 'woovi_bf_invoice', false),
                 ($3::uuid, false, null, null, false)
          on conflict (id) do update set paid = excluded.paid, paid_until = excluded.paid_until, patron_until = null,
            asaas_subscription_id = null, asaas_customer_id = null,
            woovi_subscription_id = excluded.woovi_subscription_id, woovi_canceled = excluded.woovi_canceled`,
          [INVOICE.year, INVOICE.upgrade, INVOICE.abandoned])
        await tx.unsafe(`update public.membership_promos set starts_at = now() - interval '1 hour',
          ends_at = now() + interval '1 day', sold = 0, quota = 1000000 where key like 'black-2026-%'`)

        const db = postgrestOver(tx)
        const providers = fakeProviders()
        const asaas = fakeAsaasInvoices()
        const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) =>
          await asaas.handle(input, init) ?? await providers.deps.fetchImpl!(input, init)) as typeof fetch
        const deps: RailDeps = { ...providers.deps, fetchImpl }
        const today = new Date().toISOString().slice(0, 10)
        const payer = { name: 'Maria Souza Lima', cpfCnpj: '52998224725' }
        /** What asaas-checkout does for a promo card plan once the offer answered. */
        const sell = async (userId: string, key: BrCheckoutPlanKey, replaces?: Record<string, string>) => {
          const plan = BR_CHECKOUT_PLANS[key]
          const invoice = await openPromoInvoice({
            userId, email: 'bf@example.invalid', plan, renewal: brRenewalPlan(key)!, payer, dueDate: today,
            successUrl: 'https://38zero.com.br/?paid=1',
          }, deps)
          const recorded = await recordPromoInvoice(db, { userId, email: 'bf@example.invalid', plan, invoice, replaces })
          return { invoice, recorded }
        }
        const puts = () => asaas.calls.filter((call) => call.startsWith('PUT')).length
        const quiet = { log: console.log, warn: console.warn, error: console.error }
        console.log = console.warn = console.error = () => {}
        try {
          // N. A free account takes the R$59 member year by card.
          const offer = await db.rpc('membership_card_offer', { p_user_id: INVOICE.year, p_plan: 'black-2026-member-annual-card' })
          assertEquals([(offer.data as Row).amount, (offer.data as Row).open], [59, null])
          const year = await sell(INVOICE.year, 'black-2026-member-annual-card')
          assertEquals(year.recorded, { ok: true })
          const { subscriptionId, paymentId } = year.invoice
          // Read at Asaas before any payment: the invoice is R$59 and pending, the subscription R$90.
          assertEquals([asaas.payments.get(paymentId)?.value, asaas.payments.get(paymentId)?.status], [59, 'PENDING'])
          assertEquals([asaas.subscriptions.get(subscriptionId)?.value, asaas.subscriptions.get(subscriptionId)?.cycle], [90, 'YEARLY'])
          assertEquals(puts(), 1)
          let recordedRow = await attempt(tx, 'asaas', `checkout:${subscriptionId}`)
          assertEquals(
            [recordedRow?.plan, recordedRow?.status, recordedRow?.amount, recordedRow?.subscription_id, recordedRow?.payment_id, recordedRow?.event_type],
            ['black-2026-member-annual-card', 'started', 59, subscriptionId, paymentId, 'PROMO_INVOICE'],
          )
          // Nothing is granted for an invoice nobody paid: no access and no Black 26 frame.
          assertEquals((await profile(tx, INVOICE.year)).paid, false)
          assertEquals(await frames(tx, INVOICE.year), 0)
          // It is the open charge of the offer: the same invoice comes back, and a second one is refused.
          const again = await db.rpc('membership_card_offer', { p_user_id: INVOICE.year, p_plan: 'black-2026-member-annual-card' })
          assertEquals(reusableCardCheckout(openPromoChargeOf((again.data as Row).open)), year.invoice.url)
          const second = await sell(INVOICE.year, 'black-2026-member-annual-card')
          assertEquals(second.recorded, { ok: false, reason: 'billing-promo-pending', refused: true })
          // asaas-checkout then removes the invoice the database refused; the first one stays payable.
          assertEquals(await closePromoCharge(db, {
            userId: INVOICE.year,
            open: { provider: 'asaas', attemptKey: `checkout:${second.invoice.subscriptionId}`, plan: 'black-2026-member-annual-card', checkoutId: second.invoice.subscriptionId },
            reason: 'promo-duplicate',
          }, deps), 'closed')
          assertEquals(asaas.subscriptions.get(second.invoice.subscriptionId)?.deleted, true)
          assertEquals(asaas.subscriptions.get(subscriptionId)?.deleted, false)

          // The buyer pays the invoice by card. Its payment carries a subscription and no checkout:
          // the account and the plan come from what the checkout recorded.
          const putsWhenOpened = puts()
          const paidInvoice = asaas.pay(paymentId)
          assertEquals(paidInvoice.checkoutSession, undefined)
          const ids = { paymentId, subscriptionId, customerId: String(paidInvoice.customer) }
          assertEquals(await resolveBillingUser(db, 'asaas', ids), INVOICE.year)
          assertEquals((await resolveBillingPlan(db, 'asaas', { ...ids, amount: 59 })).key, 'black-2026-member-annual-card')
          assert(await applyAsaasPayment(db, paidInvoice, {
            userId: INVOICE.year, initialPaymentId: paymentId, eventType: 'PAYMENT_CONFIRMED', railDeps: deps,
          }))
          let member = await profile(tx, INVOICE.year)
          assert(Math.abs(days(member.paid_until) - 370) < 0.01, 'the paid invoice buys the member year')
          assertEquals([member.asaas_subscription_id, member.asaas_plan], [subscriptionId, 'card-annual'])
          assertEquals(await frames(tx, INVOICE.year), 1, 'the confirmed payment earns the Black 26 frame')
          const firstPayment = await attempt(tx, 'asaas', `payment:${paymentId}`)
          assertEquals([firstPayment?.plan, firstPayment?.amount, firstPayment?.status], ['black-2026-member-annual-card', 59, 'approved'])
          recordedRow = await attempt(tx, 'asaas', `checkout:${subscriptionId}`)
          assertEquals([recordedRow?.status, recordedRow?.provider_status], ['approved', 'CONFIRMED'])
          assertEquals((await attempt(tx, 'asaas', `plan-switch:${subscriptionId}`))?.plan, 'card-annual')
          // The renewal price was there already: nothing was sent to Asaas after the payment, and no
          // step is left pending. Asked now, this Asaas would refuse it as production did.
          assertEquals(puts(), putsWhenOpened)
          assertEquals(await attempt(tx, 'asaas', `rail:renewal-price:${INVOICE.year}:black-2026-member-annual-card`), null)
          const late = await fetchImpl(`https://api.asaas.com/v3/subscriptions/${subscriptionId}`, {
            method: 'PUT', body: JSON.stringify({ value: 120, updatePendingPayments: false }),
          })
          assertEquals([late.status, await late.json()], [400, { errors: [PAID_INVOICE_REFUSAL] }])
          const putsAfterProbe = puts()
          // One purchase per account: the offer is gone for this account.
          const used = await db.rpc('membership_card_offer', { p_user_id: INVOICE.year, p_plan: 'black-2026-member-annual-card' })
          assertEquals(used.error?.message, 'billing-promo-already-used')
          // A resent event of the same payment grants nothing more and keeps its plan.
          assertEquals(await applyAsaasPayment(db, { ...paidInvoice, status: 'RECEIVED' }, {
            userId: INVOICE.year, initialPaymentId: paymentId, eventType: 'PAYMENT_RECEIVED', railDeps: deps,
          }), false)
          assertEquals((await attempt(tx, 'asaas', `payment:${paymentId}`))?.plan, 'black-2026-member-annual-card')
          assertEquals(puts(), putsAfterProbe)
          // Next year Asaas charges the subscription's own price, and the payment maps to the full-price plan.
          const renewal = { ...paidInvoice, id: 'pay_bf_invoice_renewal', value: asaas.subscriptions.get(subscriptionId)?.value }
          assert(await applyAsaasPayment(db, renewal, {
            userId: INVOICE.year, initialPaymentId: paymentId, eventType: 'PAYMENT_CONFIRMED', railDeps: deps,
          }))
          const renewed = await attempt(tx, 'asaas', 'payment:pay_bf_invoice_renewal')
          assertEquals([renewed?.plan, renewed?.amount], ['card-annual', 90])
          member = await profile(tx, INVOICE.year)
          assert(Math.abs(days(member.paid_until) - 740) < 0.01, 'the renewal adds the next year')
          // The sweep of unpaid invoices never touches a paid one, however old.
          await tx.unsafe(`update public.billing_attempts set created_at = now() - interval '3 hours'
            where provider = 'asaas' and attempt_key = $1`, [`checkout:${subscriptionId}`])
          assertEquals(await sweepPromoInvoices(db, deps), { closed: 0, kept: 0, left: 0 })
          assertEquals(asaas.subscriptions.get(subscriptionId)?.deleted, false)

          // O. A Pix Automático member takes the R$15 Patrono month by card: R$30 from the second
          // month on, and the member mandate the offer named is cancelled when the invoice is paid.
          const upgradeOffer = await db.rpc('membership_card_offer', { p_user_id: INVOICE.upgrade, p_plan: 'black-2026-patron-upgrade-card' })
          assertEquals((upgradeOffer.data as Row).replaces, { woovi: 'woovi_bf_invoice' })
          const upgrade = await sell(INVOICE.upgrade, 'black-2026-patron-upgrade-card', (upgradeOffer.data as Row).replaces as Record<string, string>)
          assertEquals(upgrade.recorded, { ok: true })
          assertEquals(asaas.payments.get(upgrade.invoice.paymentId)?.value, 15)
          assertEquals([asaas.subscriptions.get(upgrade.invoice.subscriptionId)?.value, asaas.subscriptions.get(upgrade.invoice.subscriptionId)?.cycle], [30, 'MONTHLY'])
          // Asaas generates each charge 40 days before it is due, so the monthly subscription was
          // born with the invoice of the second month too: it holds R$30 before anything is paid.
          const secondMonth = [...asaas.payments.values()].filter((payment) =>
            payment.subscription === upgrade.invoice.subscriptionId && payment.id !== upgrade.invoice.paymentId)
          assertEquals(secondMonth.map((payment) => [payment.value, payment.status, payment.deleted]), [[30, 'PENDING', false]])
          assert(String(secondMonth[0].dueDate) > today, 'the second invoice is due after the first')
          assertEquals((await profile(tx, INVOICE.upgrade)).woovi_canceled, false)
          assert(await applyAsaasPayment(db, asaas.pay(upgrade.invoice.paymentId), {
            userId: INVOICE.upgrade, initialPaymentId: upgrade.invoice.paymentId, eventType: 'PAYMENT_CONFIRMED', railDeps: deps,
          }))
          let patron = await profile(tx, INVOICE.upgrade)
          assert(Math.abs(days(patron.patron_until) - 33) < 0.01, 'the R$15 buys one Patrono month')
          assertEquals([patron.asaas_plan, patron.woovi_canceled], ['patron-card', true])
          assert(providers.calls.includes('PUT https://api.woovi.com/api/v1/subscriptions/woovi_bf_invoice/cancel'))
          const firstMonth = await attempt(tx, 'asaas', `payment:${upgrade.invoice.paymentId}`)
          assertEquals([firstMonth?.plan, firstMonth?.amount], ['black-2026-patron-upgrade-card', 15])
          // The webhook put that second invoice on record when Asaas created it, before any payment
          // and so before any plan switch: its own row carries the promo plan.
          const secondIds = { paymentId: String(secondMonth[0].id), subscriptionId: upgrade.invoice.subscriptionId }
          await recordBillingAttempt(db, 'asaas', {
            attempt_key: `payment:${secondIds.paymentId}`, user_id: INVOICE.upgrade, payment_id: secondIds.paymentId,
            subscription_id: secondIds.subscriptionId, plan: 'black-2026-patron-upgrade-card', status: 'started',
            provider_status: 'PENDING', event_type: 'PAYMENT_CREATED', amount: 15,
          })
          assertEquals((await resolveBillingPlan(db, 'asaas', { ...secondIds, amount: 30 })).key, 'black-2026-patron-upgrade-card')
          // A month later Asaas charges that second invoice: R$30, on the full-price Patrono plan.
          const patronUntil = days(patron.patron_until)
          const secondPaid = asaas.pay(String(secondMonth[0].id))
          assert(await applyAsaasPayment(db, secondPaid, {
            userId: INVOICE.upgrade, initialPaymentId: upgrade.invoice.paymentId, eventType: 'PAYMENT_CONFIRMED', railDeps: deps,
          }))
          const secondRow = await attempt(tx, 'asaas', `payment:${String(secondMonth[0].id)}`)
          assertEquals([secondRow?.plan, secondRow?.amount, secondRow?.status, secondRow?.error], ['patron-card', 30, 'approved', null])
          patron = await profile(tx, INVOICE.upgrade)
          assert(days(patron.patron_until) > patronUntil + 27, 'the second invoice adds the next Patrono month')

          // P. An invoice nobody pays. Choosing Pix instead removes it at Asaas; one left alone is
          // removed by the sweep an hour after it opened. Neither grants anything.
          const dropped = await sell(INVOICE.abandoned, 'black-2026-member-annual-card')
          const openCharge = await db.rpc('membership_promo_open_charge', { p_user_id: INVOICE.abandoned, p_promo_key: 'black-2026-member-annual' })
          assertEquals(await settlePromoChargeForPix(db, { userId: INVOICE.abandoned, open: openPromoChargeOf(openCharge.data) }, deps), { kind: 'proceed' })
          assertEquals(asaas.subscriptions.get(dropped.invoice.subscriptionId)?.deleted, true)
          assertEquals(asaas.payments.get(dropped.invoice.paymentId)?.deleted, true)
          let droppedRow = await attempt(tx, 'asaas', `checkout:${dropped.invoice.subscriptionId}`)
          assertEquals([droppedRow?.status, droppedRow?.error], ['canceled', 'promo-superseded'])

          const stale = await sell(INVOICE.abandoned, 'black-2026-member-annual-card')
          assertEquals(stale.recorded, { ok: true })
          assertEquals(await sweepPromoInvoices(db, deps), { closed: 0, kept: 0, left: 0 })
          assertEquals(asaas.subscriptions.get(stale.invoice.subscriptionId)?.deleted, false)
          await tx.unsafe(`update public.billing_attempts set created_at = now() - interval '61 minutes'
            where provider = 'asaas' and attempt_key = $1`, [`checkout:${stale.invoice.subscriptionId}`])
          assertEquals(await sweepPromoInvoices(db, deps), { closed: 1, kept: 0, left: 0 })
          assertEquals(asaas.subscriptions.get(stale.invoice.subscriptionId)?.deleted, true)
          droppedRow = await attempt(tx, 'asaas', `checkout:${stale.invoice.subscriptionId}`)
          assertEquals([droppedRow?.status, droppedRow?.error], ['canceled', 'promo-expired'])
          const abandoned = await profile(tx, INVOICE.abandoned)
          assertEquals([abandoned.paid, abandoned.asaas_subscription_id], [false, null])
          assertEquals(await frames(tx, INVOICE.abandoned), 0)
          // The offer is still there for this account, with nothing open.
          const free = await db.rpc('membership_card_offer', { p_user_id: INVOICE.abandoned, p_plan: 'black-2026-member-annual-card' })
          assertEquals([(free.data as Row).amount, (free.data as Row).open], [59, null])
        } finally {
          console.log = quiet.log
          console.warn = quiet.warn
          console.error = quiet.error
        }
        throw ROLLBACK
      })
    } catch (error) {
      if (error !== ROLLBACK) throw error
    } finally {
      await sql.end()
    }
  },
})
