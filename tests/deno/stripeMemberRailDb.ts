// A Patrono paid in Brazil ends the Stripe subscription of the member, end to end against the
// db:verify database.
//
// Run by scripts/verify-migrations.mjs right after the migrations, like tests/deno/doubleChargeBillingDb.ts:
//   MP_SETTLEMENT_DB_URL=postgres://...@127.0.0.1:<port>/postgres \
//     deno test --allow-net --allow-env --allow-read --allow-import tests/deno/stripeMemberRailDb.ts
// Not a Vitest file (no .test.ts suffix): it needs Deno and a database.
//
// The accounts are members the way Stripe makes them: the real grant of a Stripe event leaves
// `paid` with no `paid_until`. Then the real payment code runs:
// 1. Patrono by card (Asaas): the real grant moves the Patrono clock and leaves the member clock
//    open; the step ends the Stripe subscription and the real `settle_replaced_stripe_clock` (0274)
//    gives the member clock its end, the days Stripe was paid for after the Patrono. The row of the
//    step is one the real table accepts. A replay asks Stripe nothing and moves no clock.
// 2. Patrono by Pix Automático (Woovi): the same on the first installment of the mandate the real
//    claim sold.
// 3. A cancel Stripe refuses: the pending row in the real table, and the retry that finishes it.
// 4. A member plan: nothing ends, and the clock stays open.
// 5. A Pix month paid before the Patrono by card: its days are on the settled clock too.
//
// Only HTTP is replaced: PostgREST by a small adapter over the same database connection, and the
// Asaas, Woovi and Stripe APIs by in-memory fakes. Everything runs inside one transaction that is
// rolled back at the end.
import { assert, assertEquals } from 'jsr:@std/assert@1'
import { connectSettlementSql } from '../../supabase/functions/_shared/mpSettlement/postgres.ts'
import { applyAsaasPayment } from '../../supabase/functions/_shared/asaasPayments.ts'
import { recordBillingAttempt } from '../../supabase/functions/_shared/membership.ts'
import type { RailDeps } from '../../supabase/functions/_shared/membershipRails.ts'
import { retryStripeRails, stripeRailKey } from '../../supabase/functions/_shared/stripeMemberRail.ts'
import { processWooviPayment } from '../../supabase/functions/_shared/wooviBilling.ts'
import { doubleChargeProviders } from '../double-charge-providers.ts'
import { fakeStripe } from '../stripe-rail-fake.ts'
import { postgrestOver, type Row, type Tx } from './postgrestOver.ts'

const url = Deno.env.get('MP_SETTLEMENT_DB_URL')
const ROLLBACK = new Error('stripe-member-rail-e2e-rollback')
const DAY_MS = 86_400_000
const MINUTE = 60_000

const USERS = {
  card: '00000000-0000-4000-8000-000000021411',
  pix: '00000000-0000-4000-8000-000000021412',
  refused: '00000000-0000-4000-8000-000000021413',
  memberPlan: '00000000-0000-4000-8000-000000021414',
  pixMonth: '00000000-0000-4000-8000-000000021415',
}
const customerOf = (userId: string) => `cus_e2e_${userId.slice(-4)}`

function cardPaid(id: string, value: number, subscription: string, checkoutSession: string): Row {
  const today = new Date().toISOString().slice(0, 10)
  return {
    id, value, subscription, checkoutSession, status: 'CONFIRMED', billingType: 'CREDIT_CARD',
    customer: 'cus_asaas_e2e', dueDate: today, confirmedDate: today,
  }
}

/** What Woovi sends once an installment of a Pix Automático mandate is paid. */
function installmentPaid(correlationID: string, mandate: string, cents: number, number: number): Row {
  const at = new Date().toISOString()
  return {
    event: 'PIX_AUTOMATIC_COBR_COMPLETED', status: 'COMPLETED', correlationID, globalID: `inst_${mandate}_${number}`,
    paymentSubscriptionGlobalID: mandate, value: cents, installmentNumber: number, createdAt: at, dateGenerateCharge: at,
    cobr: { status: 'COMPLETED', value: cents },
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

const ms = (iso: unknown) => Date.parse(String(iso))

Deno.test({
  name: 'A Patrono paid in Brazil ends the Stripe subscription of the member and settles the member clock',
  ignore: !url,
  sanitizeOps: false,
  sanitizeResources: false,
  async fn() {
    const sql = connectSettlementSql(url!, 1) as unknown as { begin: <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>; end: () => Promise<void> }
    try {
      await sql.begin(async (tx) => {
        await tx.unsafe(`select set_config('request.jwt.claims', '{"role":"service_role"}', true)`)
        await tx.unsafe(`insert into auth.users (id, email) select id::uuid, 'stripe-rail-e2e-' || n || '@example.invalid'
          from unnest($1::text[]) with ordinality as u(id, n)`, [Object.values(USERS)])
        // Stripe charged each of them ten days ago: 20 days of the month are left.
        const periodEnd = Date.now() + 20 * DAY_MS
        for (const userId of Object.values(USERS)) {
          await tx.unsafe(`select public.grant_billing_entitlement('stripe', $1, $1, 'checkout.session.completed', $2::uuid, 0, $3::timestamptz,
            jsonb_build_object('_stripe_event_created_at', extract(epoch from now())::bigint, '_membership_paid', true, 'stripe_customer_id', $4::text),
            'member', false)`, [`evt_e2e_${userId.slice(-4)}`, userId, new Date(periodEnd).toISOString(), customerOf(userId)])
          const member = await profile(tx, userId)
          assertEquals([member.paid, member.paid_until, member.stripe_customer_id], [true, null, customerOf(userId)], 'a Stripe member has an open clock')
        }

        const db = postgrestOver(tx)
        const providers = doubleChargeProviders()
        const stripe = fakeStripe()
        const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
          const request = input instanceof Request ? input : new Request(input, init)
          return (await stripe.handle(request)) ?? providers.fetchImpl(request)
        }) as typeof fetch
        const deps: RailDeps = { asaasApiKey: 'asaas-test-key', wooviAppId: 'woovi-test-app', stripeApiKey: stripe.key, fetchImpl }
        const stripeWrites = () => stripe.calls.filter((call) => !call.startsWith('GET')).length
        const subscribe = (userId: string, id: string) =>
          stripe.subscription(id, customerOf(userId), periodEnd, { metadata: { user_id: userId, tier: 'member' } })
        /** The card checkout of a plan as asaas-checkout records it, with the Stripe customer it named. */
        const cardCheckout = (userId: string, checkoutId: string, plan: string) => recordBillingAttempt(db, 'asaas', {
          attempt_key: `checkout:${checkoutId}`, status: 'started', user_id: userId, email: 'e2e@example.invalid', checkout_id: checkoutId,
          plan, tier: plan.startsWith('patron') ? 'patron' : 'member', provider_status: 'CHECKOUT_CREATED',
          context: { replaces: { stripe: customerOf(userId) } },
        })
        const quiet = { log: console.log, warn: console.warn, error: console.error }
        console.log = console.warn = console.error = () => {}
        try {
          // ─── 1. Patrono by card ───
          subscribe(USERS.card, 'sub_e2e_card')
          await cardCheckout(USERS.card, 'chk_e2e_card', 'patron-card')
          const payCard = () => applyAsaasPayment(db, cardPaid('pay_e2e_card_1', 30, 'sub_e2e_patron', 'chk_e2e_card'), {
            userId: USERS.card, initialPaymentId: 'pay_e2e_card_1', eventType: 'PAYMENT_CONFIRMED', railDeps: deps,
          })
          assertEquals(await payCard(), true)
          assertEquals(stripe.subscriptions.get('sub_e2e_card')?.status, 'canceled')
          assertEquals(stripe.subscriptions.get('sub_e2e_card')?.metadata.replaced_by, 'sub_e2e_patron')
          let account = await profile(tx, USERS.card)
          assertEquals([account.paid, account.stripe_canceled, account.asaas_subscription_id], [true, true, 'sub_e2e_patron'])
          assert(ms(account.patron_until) > Date.now() + 29 * DAY_MS, 'the payment bought the Patrono month')
          // The member clock, open until now, ends after the Patrono by the 20 days Stripe was paid
          // for (a minute of slack: the database counts from the start of the transaction).
          const kept = ms(account.paid_until) - ms(account.patron_until)
          assert(Math.abs(kept - 20 * DAY_MS) < MINUTE, `the days Stripe was paid for run after the Patrono (${kept / DAY_MS} days)`)
          const cardStep = await attempt(tx, 'stripe', stripeRailKey(customerOf(USERS.card), 'sub_e2e_patron'))
          assertEquals([cardStep?.status, cardStep?.provider_status, cardStep?.event_type, cardStep?.error, cardStep?.user_id],
            ['ignored', 'RAIL_STEP_DONE', 'STRIPE_REPLACED', null, USERS.card])
          assertEquals([cardStep?.subscription_id, cardStep?.plan], [null, null], 'the row names no subscription and no plan in its columns')
          assertEquals(cardStep?.context, {
            removed: customerOf(USERS.card), replacedBy: 'sub_e2e_patron', plan: 'patron-card', ended: ['sub_e2e_card'],
            paidUntil: (cardStep?.context as Row).paidUntil,
          })
          assertEquals(ms((cardStep?.context as Row).paidUntil), ms(account.paid_until), 'the row keeps the clock the database set')
          // A later event of the same payment asks Stripe nothing and moves no clock.
          const cardCalls = stripe.calls.length
          const cardClocks = [account.paid_until, account.patron_until]
          await payCard()
          assertEquals(stripe.calls.length, cardCalls)
          account = await profile(tx, USERS.card)
          assertEquals([account.paid_until, account.patron_until], cardClocks)
          // The end of the Stripe subscription, were its event ever applied, leaves the Patron a Patron.
          await tx.unsafe(`select public.grant_billing_entitlement('stripe', 'evt_e2e_card_deleted', 'evt_e2e_card_deleted',
            'customer.subscription.deleted', $1::uuid, 0, null,
            jsonb_build_object('_stripe_event_created_at', extract(epoch from now())::bigint + 60, '_membership_paid', false), 'member', false)`, [USERS.card])
          const tier = await tx.unsafe('select public.membership_tier(p) as tier from public.profiles p where id = $1', [USERS.card])
          assertEquals(tier[0].tier, 'patron')

          // ─── 2. Patrono by Pix Automático ───
          subscribe(USERS.pix, 'sub_e2e_pix')
          const correlation = `${USERS.pix}:patron-pix-recurring`
          const claim = await db.rpc('claim_woovi_checkout_attempt', {
            p_attempt_key: `attempt:${correlation}`, p_user_id: USERS.pix, p_email: 'e2e@example.invalid',
            p_correlation_id: correlation, p_plan: 'patron-pix-recurring', p_amount: 30,
          })
          assertEquals(claim.error, null)
          assertEquals((claim.data as Row).claimed, true)
          // What woovi-checkout writes on the attempt: the mandate it opened and the Stripe customer.
          const named = await db.from('billing_attempts')
            .update({ context: { replaces: { stripe: customerOf(USERS.pix) } }, subscription_id: 'mandate_e2e_patron' })
            .eq('provider', 'woovi').eq('attempt_key', `attempt:${correlation}`).eq('user_id', USERS.pix)
            .in('status', ['started', 'error'])
          assertEquals(named.error, null)
          const installment = (number: number) =>
            processWooviPayment(db, installmentPaid(correlation, 'mandate_e2e_patron', 3000, number), { railDeps: deps })
          const paid = await installment(1)
          assertEquals([paid.state, paid.tier], ['paid', 'patron'])
          assertEquals(stripe.subscriptions.get('sub_e2e_pix')?.status, 'canceled')
          assertEquals(stripe.subscriptions.get('sub_e2e_pix')?.metadata.replaced_by, 'mandate_e2e_patron')
          account = await profile(tx, USERS.pix)
          assertEquals([account.paid, account.stripe_canceled, account.woovi_subscription_id], [true, true, 'mandate_e2e_patron'])
          // The installment buys a calendar month of member access, up to a day longer than the Patrono's.
          const [saved] = await tx.unsafe('select max(access_until) as until from public.billing_webhook_events where user_id = $1', [USERS.pix])
          assert(ms(saved.until) >= ms(account.patron_until), 'the payment saved an end that covers the Patrono')
          const keptPix = ms(account.paid_until) - ms(saved.until)
          assert(Math.abs(keptPix - 20 * DAY_MS) < MINUTE, `the days Stripe was paid for run after the period paid (${keptPix / DAY_MS} days)`)
          const pixStep = await attempt(tx, 'stripe', stripeRailKey(customerOf(USERS.pix), 'mandate_e2e_patron'))
          assertEquals([pixStep?.status, pixStep?.provider_status], ['ignored', 'RAIL_STEP_DONE'])
          // A replay of the installment, and the next one, ask Stripe nothing.
          const pixCalls = stripe.calls.length
          assertEquals((await installment(1)).state, 'duplicate')
          await installment(2)
          assertEquals(stripe.calls.length, pixCalls)
          const renewed = await profile(tx, USERS.pix)
          assert(ms(renewed.patron_until) > ms(account.patron_until), 'the next installment renews the Patrono')
          assert(ms(renewed.paid_until) >= ms(renewed.patron_until), 'the member clock never ends before the Patrono')

          // ─── 3. A cancel Stripe refuses ───
          subscribe(USERS.refused, 'sub_e2e_refused')
          await cardCheckout(USERS.refused, 'chk_e2e_refused', 'patron-card')
          stripe.refuse.cancel = true
          assertEquals(await applyAsaasPayment(db, cardPaid('pay_e2e_refused_1', 30, 'sub_e2e_patron_r', 'chk_e2e_refused'), {
            userId: USERS.refused, initialPaymentId: 'pay_e2e_refused_1', eventType: 'PAYMENT_CONFIRMED', railDeps: deps,
          }), true)
          account = await profile(tx, USERS.refused)
          // The payment and its access stay; the clock waits for the subscription that keeps it open.
          assertEquals([account.paid, account.paid_until, account.stripe_canceled], [true, null, false])
          assert(ms(account.patron_until) > Date.now() + 29 * DAY_MS)
          const key = stripeRailKey(customerOf(USERS.refused), 'sub_e2e_patron_r')
          let pending = await attempt(tx, 'stripe', key)
          assertEquals([pending?.status, pending?.provider_status, pending?.event_type, pending?.error],
            ['error', 'RAIL_STEP_FAILED', 'STRIPE_REPLACED', 'stripe-subscription-not-ended:sub_e2e_refused'])
          assertEquals(pending?.context, { removed: customerOf(USERS.refused), replacedBy: 'sub_e2e_patron_r', plan: 'patron-card', retries: 0 })
          // Not due yet: the retry asks nothing. Then Stripe accepts, and the retry finishes the step.
          const refusedCalls = stripe.calls.length
          assertEquals(await retryStripeRails(db, deps), { ran: 0, ended: 0, left: 0 })
          assertEquals(stripe.calls.length, refusedCalls)
          assertEquals(await retryStripeRails(db, deps, { now: Date.now() + 6 * MINUTE }), { ran: 1, ended: 0, left: 0 })
          pending = await attempt(tx, 'stripe', key)
          assertEquals([pending?.provider_status, (pending?.context as Row).retries], ['RAIL_STEP_FAILED', 1])
          stripe.refuse.cancel = false
          assertEquals(await retryStripeRails(db, deps, { now: Date.now() + DAY_MS }), { ran: 1, ended: 1, left: 0 })
          assertEquals(stripe.subscriptions.get('sub_e2e_refused')?.status, 'canceled')
          pending = await attempt(tx, 'stripe', key)
          assertEquals([pending?.status, pending?.provider_status, pending?.error], ['ignored', 'RAIL_STEP_DONE', null])
          account = await profile(tx, USERS.refused)
          assertEquals(account.stripe_canceled, true)
          assert(Math.abs(ms(account.paid_until) - ms(account.patron_until) - 20 * DAY_MS) < MINUTE, 'the clock is settled on the run that ended the subscription')
          assertEquals(await retryStripeRails(db, deps, { now: Date.now() + 30 * DAY_MS }), { ran: 0, ended: 0, left: 0 })

          // ─── 4. A member plan ends nothing ───
          subscribe(USERS.memberPlan, 'sub_e2e_member')
          await cardCheckout(USERS.memberPlan, 'chk_e2e_member', 'card')
          const before = stripeWrites()
          assertEquals(await applyAsaasPayment(db, cardPaid('pay_e2e_member_1', 10, 'sub_e2e_member_card', 'chk_e2e_member'), {
            userId: USERS.memberPlan, initialPaymentId: 'pay_e2e_member_1', eventType: 'PAYMENT_CONFIRMED', railDeps: deps,
          }), true)
          assertEquals(stripeWrites(), before)
          assertEquals(stripe.subscriptions.get('sub_e2e_member')?.status, 'active')
          account = await profile(tx, USERS.memberPlan)
          // The premise of leaving member plans out: the payment added nothing to the open clock.
          assertEquals([account.paid, account.paid_until, account.stripe_canceled], [true, null, false])

          // ─── 5. A Pix month, then the Patrono by card ───
          subscribe(USERS.pixMonth, 'sub_e2e_pix_month')
          await tx.unsafe(`select public.grant_billing_entitlement('woovi', 'pix_e2e_month', 'pix_e2e_month', 'OPENPIX:CHARGE_COMPLETED', $1::uuid,
            33 * 86400, now() + interval '30 days', '{"woovi_charge_id":"pix_e2e_month"}'::jsonb, 'member', false)`, [USERS.pixMonth])
          await cardCheckout(USERS.pixMonth, 'chk_e2e_pix_month', 'patron-card')
          assertEquals(await applyAsaasPayment(db, cardPaid('pay_e2e_pix_month_1', 30, 'sub_e2e_patron_m', 'chk_e2e_pix_month'), {
            userId: USERS.pixMonth, initialPaymentId: 'pay_e2e_pix_month_1', eventType: 'PAYMENT_CONFIRMED', railDeps: deps,
          }), true)
          assertEquals(stripe.subscriptions.get('sub_e2e_pix_month')?.status, 'canceled')
          account = await profile(tx, USERS.pixMonth)
          const keptMonth = ms(account.paid_until) - ms(account.patron_until)
          assert(Math.abs(keptMonth - 53 * DAY_MS) < MINUTE, `the Pix month and the Stripe days run after the Patrono (${keptMonth / DAY_MS} days)`)
        } finally {
          Object.assign(console, quiet)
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
