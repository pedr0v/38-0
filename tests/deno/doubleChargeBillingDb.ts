// Double charges, end to end against the db:verify database.
//
// Run by scripts/verify-migrations.mjs right after the migrations, like tests/deno/blackFridayBillingDb.ts:
//   MP_SETTLEMENT_DB_URL=postgres://...@127.0.0.1:<port>/postgres \
//     deno test --allow-net --allow-env --allow-read --allow-import tests/deno/doubleChargeBillingDb.ts
// Not a Vitest file (no .test.ts suffix): it needs Deno and a database.
//
// 1. A lifetime purchase ends the recurring rail (0196): the real Pix claim records the rails, the
//    real payment code grants the lifetime clock and then pauses the card subscription or cancels
//    the Pix mandate.
// 2. A new card subscription takes the place of the earlier one: the first payment is granted by
//    the real SQL, then the earlier subscription is removed at Asaas and one billing_attempts row
//    says so. The paid clock only ever grows.
//
// 3. The lifetime Membro plan ends the member rails only: a Patrono the account pays on a card or
//    on a Pix mandate keeps running, the real grant leaves the Patrono clock alone, and the next
//    charge of that rail renews the Patrono of a lifetime member.
// 4. One open card checkout per account: the open checkouts are read from, and closed on, the
//    real table.
// 5. A rail the provider refused to stop: the real table takes the pending row and each of its
//    states, and the retry stops the rail with no grant, or gives up after its limit of tries. A
//    row closes only when it is about the rail that stopped.
// 6. A change of rail between the card and Pix Automático: the real Pix claim sells a mandate to an
//    account that holds a card subscription, the real grants give the access first, and then the
//    rail of the other provider ends when the new plan covers what it bills (the card subscription
//    removed at Asaas, or the mandate cancelled at Woovi): the same tier, and the member rail under
//    a new Patrono plan, never the Patrono rail under a member plan. The paid clocks only ever
//    grow, and every row the step writes is one the real table accepts.
//
// Only HTTP is replaced: PostgREST by a small adapter over the same database connection, and the
// Asaas and Woovi APIs by an in-memory fake. Everything runs inside one transaction that is rolled
// back at the end.
import { repairCheckouts } from '../../scripts/repair-asaas-checkouts.mjs'
import { assert, assertEquals } from 'jsr:@std/assert@1'
import { connectSettlementSql } from '../../supabase/functions/_shared/mpSettlement/postgres.ts'
import { applyAsaasPayment } from '../../supabase/functions/_shared/asaasPayments.ts'
import { BR_CHECKOUT_PLANS, LIFETIME_UNTIL } from '../../supabase/functions/_shared/brPlans.ts'
import {
  CARD_SUPERSEDED,
  closeOpenCardCheckouts,
  openCardCheckouts,
  otherOpenCardCheckout,
} from '../../supabase/functions/_shared/cardCheckouts.ts'
import { recordBillingAttempt } from '../../supabase/functions/_shared/membership.ts'
import {
  cardReplacementKey,
  mandateReplacementKey,
  RAIL_RETRY_LIMIT,
  railReplacementKey,
  replaceMembershipRails,
  type RailDeps,
} from '../../supabase/functions/_shared/membershipRails.ts'
import { retryCardReplacements, retryMandateReplacements, retryRailReplacements } from '../../supabase/functions/_shared/railReplacementRetry.ts'
import { processWooviPayment } from '../../supabase/functions/_shared/wooviBilling.ts'
import { doubleChargeProviders } from '../double-charge-providers.ts'
import { postgrestOver, type Row, type Tx } from './postgrestOver.ts'

const url = Deno.env.get('MP_SETTLEMENT_DB_URL')
const ROLLBACK = new Error('double-charge-e2e-rollback')
const DAY_MS = 86_400_000

const USERS = {
  lifeCard: '00000000-0000-4000-8000-000000019611',
  lifeWoovi: '00000000-0000-4000-8000-000000019612',
  lifeFree: '00000000-0000-4000-8000-000000019613',
  lifePatron: '00000000-0000-4000-8000-000000019614',
  lifeCanceled: '00000000-0000-4000-8000-000000019615',
  cardLapsed: '00000000-0000-4000-8000-000000019616',
  cardMember: '00000000-0000-4000-8000-000000019617',
  cardRefused: '00000000-0000-4000-8000-000000019618',
  patronCard: '00000000-0000-4000-8000-000000019619',
  patronWoovi: '00000000-0000-4000-8000-00000001961a',
  openCheckout: '00000000-0000-4000-8000-00000001961b',
  railCard: '00000000-0000-4000-8000-00000001961c',
  railWoovi: '00000000-0000-4000-8000-00000001961d',
  toPix: '00000000-0000-4000-8000-00000001961e',
  toCard: '00000000-0000-4000-8000-00000001961f',
  toCardPatron: '00000000-0000-4000-8000-000000019620',
  toCardRefused: '00000000-0000-4000-8000-000000019621',
  memberToPatronCard: '00000000-0000-4000-8000-000000019622',
  memberToPatronPix: '00000000-0000-4000-8000-000000019623',
}

function wooviPaid(correlationID: string, cents: number, globalID: string): Row {
  return {
    event: 'OPENPIX:CHARGE_COMPLETED',
    charge: { status: 'COMPLETED', value: cents, correlationID, globalID, paidAt: new Date().toISOString() },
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

function cardPaid(id: string, value: number, subscription: string, checkoutSession: string): Row {
  const today = new Date().toISOString().slice(0, 10)
  return {
    id, value, subscription, checkoutSession, status: 'CONFIRMED', billingType: 'CREDIT_CARD',
    customer: 'cus_dc_e2e', dueDate: today, confirmedDate: today,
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
const lifetime = (iso: unknown) => Date.parse(String(iso)) === Date.parse(LIFETIME_UNTIL)

Deno.test({
  name: 'Double charges: a lifetime purchase ends the rail, a new card subscription replaces the earlier one, and a change of rail ends the other one',
  ignore: !url,
  sanitizeOps: false,
  sanitizeResources: false,
  async fn() {
    const sql = connectSettlementSql(url!, 1) as unknown as { begin: <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>; end: () => Promise<void> }
    try {
      await sql.begin(async (tx) => {
        await tx.unsafe(`select set_config('request.jwt.claims', '{"role":"service_role"}', true)`)
        await tx.unsafe(`insert into auth.users (id, email) select id::uuid, 'dc-e2e-' || n || '@example.invalid'
          from unnest($1::text[]) with ordinality as u(id, n)`, [Object.values(USERS)])
        await tx.unsafe(`insert into public.profiles (id, paid, paid_until, asaas_subscription_id, asaas_canceled,
            woovi_subscription_id, woovi_canceled)
          values ($1::uuid, true, now() + interval '12 days', 'sub_dc_life_card', false, null, false),
                 ($2::uuid, true, now() + interval '10 days', null, false, 'woovi_dc_life', false),
                 ($3::uuid, false, null, null, false, null, false),
                 ($4::uuid, true, now() + interval '12 days', 'sub_dc_patron_card', false, 'woovi_dc_patron', false),
                 ($5::uuid, true, now() + interval '12 days', 'sub_dc_canceled', true, null, false),
                 ($6::uuid, false, now() - interval '2 days', 'sub_dc_lapsed_old', false, null, false),
                 ($7::uuid, true, now() + interval '12 days', 'sub_dc_member_old', false, null, false),
                 ($8::uuid, false, now() - interval '2 days', 'sub_dc_refused_old', false, null, false)
          on conflict (id) do update set paid = excluded.paid, paid_until = excluded.paid_until,
            asaas_subscription_id = excluded.asaas_subscription_id, asaas_canceled = excluded.asaas_canceled,
            woovi_subscription_id = excluded.woovi_subscription_id, woovi_canceled = excluded.woovi_canceled`,
          Object.values(USERS).slice(0, 8))
        // Two monthly Patrons with 12 paid days on both clocks (one on the card, one on Pix
        // Automático), and a free account for the open checkouts.
        await tx.unsafe(`insert into public.profiles (id, paid, paid_until, patron_until, asaas_subscription_id, asaas_canceled,
            woovi_subscription_id, woovi_canceled)
          values ($1::uuid, true, now() + interval '12 days', now() + interval '12 days', 'sub_dc_keep_card', false, null, false),
                 ($2::uuid, true, now() + interval '12 days', now() + interval '12 days', null, false, 'woovi_dc_keep', false),
                 ($3::uuid, false, null, null, null, false, null, false)
          on conflict (id) do update set paid = excluded.paid, paid_until = excluded.paid_until, patron_until = excluded.patron_until,
            asaas_subscription_id = excluded.asaas_subscription_id, asaas_canceled = excluded.asaas_canceled,
            woovi_subscription_id = excluded.woovi_subscription_id, woovi_canceled = excluded.woovi_canceled`,
          [USERS.patronCard, USERS.patronWoovi, USERS.openCheckout])
        // Two monthly members whose rail the provider will refuse to stop: one on the card, one on Pix Automático.
        await tx.unsafe(`insert into public.profiles (id, paid, paid_until, asaas_subscription_id, asaas_canceled,
            woovi_subscription_id, woovi_canceled)
          values ($1::uuid, true, now() + interval '12 days', 'sub_dc_rail_card', false, null, false),
                 ($2::uuid, true, now() + interval '12 days', null, false, 'woovi_dc_rail', false)
          on conflict (id) do update set paid = excluded.paid, paid_until = excluded.paid_until,
            asaas_subscription_id = excluded.asaas_subscription_id, asaas_canceled = excluded.asaas_canceled,
            woovi_subscription_id = excluded.woovi_subscription_id, woovi_canceled = excluded.woovi_canceled`,
          [USERS.railCard, USERS.railWoovi])
        // The accounts that change rail: a card member whose access ran out two days ago, two
        // members on Pix Automático with 12 paid days, and a Patron on Pix Automático.
        await tx.unsafe(`insert into public.profiles (id, paid, paid_until, patron_until, asaas_subscription_id, asaas_canceled,
            woovi_subscription_id, woovi_canceled)
          values ($1::uuid, false, now() - interval '2 days', null, 'sub_dc_sw_card', false, null, false),
                 ($2::uuid, true, now() + interval '12 days', null, null, false, 'woovi_dc_sw_member', false),
                 ($3::uuid, true, now() + interval '12 days', now() + interval '12 days', null, false, 'woovi_dc_sw_patron', false),
                 ($4::uuid, true, now() + interval '12 days', null, null, false, 'woovi_dc_sw_refused', false)
          on conflict (id) do update set paid = excluded.paid, paid_until = excluded.paid_until, patron_until = excluded.patron_until,
            asaas_subscription_id = excluded.asaas_subscription_id, asaas_canceled = excluded.asaas_canceled,
            woovi_subscription_id = excluded.woovi_subscription_id, woovi_canceled = excluded.woovi_canceled`,
          [USERS.toPix, USERS.toCard, USERS.toCardPatron, USERS.toCardRefused])
        // Two members with 12 paid days who subscribe to Patrono on the other rail: one pays the
        // membership on Pix Automático, the other on the card.
        await tx.unsafe(`insert into public.profiles (id, paid, paid_until, patron_until, asaas_subscription_id, asaas_canceled,
            woovi_subscription_id, woovi_canceled)
          values ($1::uuid, true, now() + interval '12 days', null, null, false, 'woovi_dc_up_member', false),
                 ($2::uuid, true, now() + interval '12 days', null, 'sub_dc_up_member', false, null, false)
          on conflict (id) do update set paid = excluded.paid, paid_until = excluded.paid_until, patron_until = excluded.patron_until,
            asaas_subscription_id = excluded.asaas_subscription_id, asaas_canceled = excluded.asaas_canceled,
            woovi_subscription_id = excluded.woovi_subscription_id, woovi_canceled = excluded.woovi_canceled`,
          [USERS.memberToPatronCard, USERS.memberToPatronPix])
        // The lifetime promo, open at the catalog price (the gate refuses a closed or mispriced row).
        await tx.unsafe(`update public.membership_promos promo set starts_at = now() - interval '1 hour',
            ends_at = now() + interval '1 day', sold = 0, quota = 1000000, amount_brl = catalog.amount
          from public.membership_plan_catalog() catalog
          where promo.key = catalog.plan and catalog.plan in ('lifetime-member', 'lifetime-patron')`)
        const open = await tx.unsafe(`select count(*)::int as n from public.membership_promos
          where key in ('lifetime-member', 'lifetime-patron') and starts_at is not null`)
        assertEquals(open[0].n, 2, 'both lifetime promo rows exist and are open')

        const db = postgrestOver(tx)
        const providers = doubleChargeProviders()
        const deps: RailDeps = { asaasApiKey: 'asaas-test-key', wooviAppId: 'woovi-test-app', fetchImpl: providers.fetchImpl }
        const writes = () => providers.calls.filter((call) => !call.startsWith('GET')).length
        const quiet = { log: console.log, warn: console.warn, error: console.error }
        console.log = console.warn = console.error = () => {}
        try {
          // ─── 1. Lifetime ───
          const replacing = await tx.unsafe(`select public.membership_plan_replaces_rails('lifetime-member') as member,
            public.membership_plan_replaces_rails('lifetime-patron') as patron,
            public.membership_plan_replaces_rails('pix') as pix,
            public.membership_plan_replaces_rails('patron-upgrade-pix') as upgrade`)
          assertEquals(replacing[0], { member: true, patron: true, pix: false, upgrade: false })

          /** The real claim, the charge ID woovi-checkout saves on it, then the paid webhook. */
          const buyLifetime = async (userId: string, plan: 'lifetime-member' | 'lifetime-patron', amount: number, charge: string) => {
            const correlation = `${userId}:${plan}`
            const claim = await db.rpc('claim_woovi_checkout_attempt', {
              p_attempt_key: `attempt:${correlation}`, p_user_id: userId, p_email: 'dc@example.invalid',
              p_correlation_id: correlation, p_plan: plan, p_amount: amount,
            })
            assertEquals(claim.error, null)
            assertEquals((claim.data as Row).claimed, true)
            const claimed = await attempt(tx, 'woovi', `attempt:${correlation}`)
            await tx.unsafe(`update public.billing_attempts set payment_id = $2 where provider = 'woovi' and attempt_key = $1`,
              [`attempt:${correlation}`, charge])
            const pay = () => processWooviPayment(db, wooviPaid(correlation, amount * 100, charge), { railDeps: deps })
            return { context: claimed?.context ?? null, pay }
          }

          // A. A monthly card member buys the lifetime membership: the claim records the card
          // subscription, the payment sets the lifetime clock and pauses it with its next charge.
          providers.subscription('sub_dc_life_card', { pay_dc_life_paid: 'RECEIVED', pay_dc_life_next: 'PENDING' })
          const card = await buyLifetime(USERS.lifeCard, 'lifetime-member', 90, 'charge_dc_life_card')
          assertEquals(card.context, { replaces: { asaas: 'sub_dc_life_card' } })
          const cardResult = await card.pay()
          assertEquals([cardResult.state, cardResult.lifetime], ['paid', true])
          let account = await profile(tx, USERS.lifeCard)
          assert(lifetime(account.paid_until), 'the member clock is the lifetime clock')
          assertEquals(account.asaas_canceled, true)
          assertEquals(providers.asaas.subscriptions.get('sub_dc_life_card')?.status, 'INACTIVE')
          assertEquals(providers.asaas.payments.get('pay_dc_life_next')?.deleted, true)
          assertEquals(providers.asaas.payments.get('pay_dc_life_paid')?.deleted, false)
          // The same webhook again: no second grant and nothing stopped twice.
          const afterFirst = writes()
          assertEquals((await card.pay()).state, 'duplicate')
          assertEquals(writes(), afterFirst)

          // B. A Pix Automático member buys it: the mandate is cancelled, like the player's own cancel.
          const mandate = await buyLifetime(USERS.lifeWoovi, 'lifetime-member', 90, 'charge_dc_life_woovi')
          assertEquals(mandate.context, { replaces: { woovi: 'woovi_dc_life' } })
          assertEquals((await mandate.pay()).state, 'paid')
          account = await profile(tx, USERS.lifeWoovi)
          assert(lifetime(account.paid_until))
          assertEquals(account.woovi_canceled, true)
          assert(providers.calls.includes('PUT /api/v1/subscriptions/woovi_dc_life/cancel'))
          assertEquals((await attempt(tx, 'woovi', 'subscription:woovi_dc_life:cancel'))?.event_type, 'CANCEL_REPLACED')

          // C. The lifetime Patrono ends both rails of an account that pays on two, and both bill
          // Patrono here: what the lifetime Membro leaves running (H, I), the lifetime Patrono ends.
          providers.subscription('sub_dc_patron_card', { pay_dc_patron_next: 'PENDING' }, { value: 30 })
          await recordBillingAttempt(db, 'woovi', {
            attempt_key: 'payment:charge_woovi_dc_patron_1', status: 'approved', user_id: USERS.lifePatron,
            payment_id: 'charge_woovi_dc_patron_1', subscription_id: 'woovi_dc_patron', plan: 'patron-pix-recurring', tier: 'patron',
            amount: 30, provider_status: 'COMPLETED',
          })
          const patron = await buyLifetime(USERS.lifePatron, 'lifetime-patron', 270, 'charge_dc_life_patron')
          assertEquals(patron.context, { replaces: { asaas: 'sub_dc_patron_card', woovi: 'woovi_dc_patron' } })
          assertEquals((await patron.pay()).state, 'paid')
          account = await profile(tx, USERS.lifePatron)
          assert(lifetime(account.paid_until) && lifetime(account.patron_until), 'both clocks are the lifetime clock')
          assertEquals([account.asaas_canceled, account.woovi_canceled], [true, true])
          assertEquals(providers.asaas.subscriptions.get('sub_dc_patron_card')?.status, 'INACTIVE')
          assertEquals(providers.asaas.payments.get('pay_dc_patron_next')?.deleted, true)
          assert(providers.calls.includes('PUT /api/v1/subscriptions/woovi_dc_patron/cancel'))

          // D. Nothing to stop: a free account, and a member whose card subscription is already canceled.
          const before = providers.calls.length
          const free = await buyLifetime(USERS.lifeFree, 'lifetime-member', 90, 'charge_dc_life_free')
          assertEquals(free.context, null)
          assertEquals((await free.pay()).state, 'paid')
          const canceled = await buyLifetime(USERS.lifeCanceled, 'lifetime-member', 90, 'charge_dc_life_canceled')
          assertEquals(canceled.context, null)
          assertEquals((await canceled.pay()).state, 'paid')
          assertEquals(providers.calls.length, before)
          assert(lifetime((await profile(tx, USERS.lifeFree)).paid_until))

          // H. A monthly Patrono on the card buys the lifetime membership. The claim records the
          // rail like any other; the payment sets the lifetime member clock and leaves the Patrono
          // rail and the Patrono clock exactly as they were: the account stays a Patron.
          providers.subscription('sub_dc_keep_card', { pay_dc_keep_1: 'RECEIVED', pay_dc_keep_2: 'PENDING' }, { value: 30 })
          await recordBillingAttempt(db, 'asaas', {
            attempt_key: 'payment:pay_dc_keep_1', status: 'approved', user_id: USERS.patronCard, payment_id: 'pay_dc_keep_1',
            subscription_id: 'sub_dc_keep_card', plan: 'patron-card', tier: 'patron', amount: 30, provider_status: 'RECEIVED',
          })
          const patronBefore = await profile(tx, USERS.patronCard)
          const keptWrites = writes()
          const keepCard = await buyLifetime(USERS.patronCard, 'lifetime-member', 90, 'charge_dc_keep_card')
          assertEquals(keepCard.context, { replaces: { asaas: 'sub_dc_keep_card' } })
          assertEquals((await keepCard.pay()).state, 'paid')
          account = await profile(tx, USERS.patronCard)
          assert(lifetime(account.paid_until), 'the member clock is the lifetime clock')
          assertEquals(account.patron_until, patronBefore.patron_until, 'the Patrono clock is untouched')
          assertEquals([account.asaas_subscription_id, account.asaas_canceled], ['sub_dc_keep_card', false])
          assertEquals(providers.asaas.subscriptions.get('sub_dc_keep_card')?.status, 'ACTIVE')
          assertEquals(providers.asaas.payments.get('pay_dc_keep_2')?.deleted, false)
          assertEquals(writes(), keptWrites, 'Asaas was only read')
          assertEquals(await attempt(tx, 'asaas', `rail:replace-asaas:${USERS.patronCard}:lifetime-member`), null)
          // The next charge of that rail: one more Patrono month for a lifetime member.
          assert(await applyAsaasPayment(db, cardPaid('pay_dc_keep_2', 30, 'sub_dc_keep_card', 'chk_dc_keep'), {
            userId: USERS.patronCard, initialPaymentId: 'pay_dc_keep_1', eventType: 'PAYMENT_CONFIRMED', railDeps: deps,
          }))
          account = await profile(tx, USERS.patronCard)
          assert(lifetime(account.paid_until), 'a Patrono renewal leaves the lifetime member clock alone')
          const patronGained = (Date.parse(String(account.patron_until)) - Date.parse(String(patronBefore.patron_until))) / DAY_MS
          assert(Math.abs(patronGained - 33) < 0.01, `the renewal adds its Patrono month (+${patronGained} days)`)
          assertEquals([account.asaas_subscription_id, account.asaas_canceled], ['sub_dc_keep_card', false])
          assertEquals(writes(), keptWrites)

          // I. The same on Pix Automático: the Patrono mandate is not cancelled and Woovi is not asked.
          await recordBillingAttempt(db, 'woovi', {
            attempt_key: 'payment:charge_woovi_dc_keep_1', status: 'approved', user_id: USERS.patronWoovi,
            payment_id: 'charge_woovi_dc_keep_1', subscription_id: 'woovi_dc_keep', plan: 'patron-pix-recurring', tier: 'patron',
            amount: 30, provider_status: 'COMPLETED',
          })
          const mandateBefore = await profile(tx, USERS.patronWoovi)
          const keptCalls = providers.calls.length
          const keepMandate = await buyLifetime(USERS.patronWoovi, 'lifetime-member', 90, 'charge_dc_keep_woovi')
          assertEquals(keepMandate.context, { replaces: { woovi: 'woovi_dc_keep' } })
          assertEquals((await keepMandate.pay()).state, 'paid')
          account = await profile(tx, USERS.patronWoovi)
          assert(lifetime(account.paid_until))
          assertEquals(account.patron_until, mandateBefore.patron_until)
          assertEquals([account.woovi_subscription_id, account.woovi_canceled], ['woovi_dc_keep', false])
          assertEquals(providers.calls.length, keptCalls)
          assertEquals(await attempt(tx, 'woovi', 'subscription:woovi_dc_keep:cancel'), null)

          // ─── 2. Card ───
          /** The earlier subscription with a payment on record, and the checkout asaas-checkout wrote. */
          const secondPurchase = async (userId: string, old: string, checkout: string, plan: 'card' | 'card-annual') => {
            await recordBillingAttempt(db, 'asaas', {
              attempt_key: `payment:pay_${old}_1`, status: 'approved', user_id: userId, payment_id: `pay_${old}_1`,
              subscription_id: old, plan: 'card', tier: 'member', amount: 10, provider_status: 'RECEIVED',
            })
            await recordBillingAttempt(db, 'asaas', {
              attempt_key: `checkout:${checkout}`, status: 'started', user_id: userId, checkout_id: checkout,
              plan, tier: 'member', amount: plan === 'card' ? 10 : 90, provider_status: 'CHECKOUT_CREATED',
              context: { replaces: { asaas: old } },
            })
            providers.subscription(old, { [`pay_${old}_1`]: 'RECEIVED', [`pay_${old}_2`]: 'OVERDUE', [`pay_${old}_3`]: 'PENDING' })
          }

          // E. The account of the list: its subscription still charges, its access ran out two days
          // ago, it buys the monthly plan again. The first payment grants 33 days from now and the
          // earlier subscription is removed with the charges nobody paid.
          await secondPurchase(USERS.cardLapsed, 'sub_dc_lapsed_old', 'chk_dc_lapsed', 'card')
          providers.subscription('sub_dc_lapsed_new', { pay_dc_lapsed_new_1: 'CONFIRMED', pay_dc_lapsed_new_2: 'PENDING' })
          assert(await applyAsaasPayment(db, cardPaid('pay_dc_lapsed_new_1', 10, 'sub_dc_lapsed_new', 'chk_dc_lapsed'), {
            userId: USERS.cardLapsed, initialPaymentId: 'pay_dc_lapsed_new_1', eventType: 'PAYMENT_CONFIRMED', railDeps: deps,
          }))
          account = await profile(tx, USERS.cardLapsed)
          assert(Math.abs(days(account.paid_until) - 33) < 0.01, `the payment buys its 33 days (${days(account.paid_until)})`)
          assertEquals([account.paid, account.asaas_subscription_id, account.asaas_canceled], [true, 'sub_dc_lapsed_new', false])
          assertEquals(providers.asaas.subscriptions.get('sub_dc_lapsed_old')?.deleted, true)
          assertEquals(providers.asaas.payments.get('pay_sub_dc_lapsed_old_2')?.deleted, true)
          assertEquals(providers.asaas.payments.get('pay_sub_dc_lapsed_old_3')?.deleted, true)
          assertEquals(providers.asaas.payments.get('pay_sub_dc_lapsed_old_1')?.deleted, false)
          assertEquals(providers.asaas.subscriptions.get('sub_dc_lapsed_new')?.deleted, false)
          assertEquals(providers.asaas.payments.get('pay_dc_lapsed_new_2')?.deleted, false)
          // The row the real table accepts: its key, its states and its context (512 bytes at most).
          const replaced = await attempt(tx, 'asaas', cardReplacementKey('sub_dc_lapsed_old'))
          assertEquals([replaced?.user_id, replaced?.status, replaced?.provider_status, replaced?.event_type, replaced?.error],
            [USERS.cardLapsed, 'canceled', 'DELETED', 'CARD_REPLACED', null])
          assertEquals(replaced?.context, { removed: 'sub_dc_lapsed_old', replacedBy: 'sub_dc_lapsed_new', plan: 'card' })
          assertEquals([replaced?.subscription_id, replaced?.payment_id, replaced?.amount, replaced?.plan], [null, null, null, null])
          // One payment in the ledger of the account for this purchase, and the removal is not one.
          const ledger = await tx.unsafe(`select count(*)::int as n from public.billing_payments
            where user_id = $1::uuid and payment_key in ('payment:pay_dc_lapsed_new_1', $2)`,
            [USERS.cardLapsed, cardReplacementKey('sub_dc_lapsed_old')])
          assertEquals(ledger[0].n, 1)

          // A later event of the same payment, then the renewal: nothing more is asked of Asaas to change.
          const afterRemoval = writes()
          assertEquals(await applyAsaasPayment(db, { ...cardPaid('pay_dc_lapsed_new_1', 10, 'sub_dc_lapsed_new', 'chk_dc_lapsed'), status: 'RECEIVED' }, {
            userId: USERS.cardLapsed, initialPaymentId: 'pay_dc_lapsed_new_1', eventType: 'PAYMENT_RECEIVED', railDeps: deps,
          }), false)
          assert(await applyAsaasPayment(db, cardPaid('pay_dc_lapsed_new_2', 10, 'sub_dc_lapsed_new', 'chk_dc_lapsed'), {
            userId: USERS.cardLapsed, initialPaymentId: 'pay_dc_lapsed_new_1', eventType: 'PAYMENT_CONFIRMED', railDeps: deps,
          }))
          assertEquals(writes(), afterRemoval)
          account = await profile(tx, USERS.cardLapsed)
          assert(Math.abs(days(account.paid_until) - 66) < 0.01, 'the renewal adds its month')
          assertEquals(account.asaas_subscription_id, 'sub_dc_lapsed_new')

          // F. A member with 12 paid days moves to the yearly card plan: the year stacks on the days
          // already paid, and the monthly subscription is gone.
          await secondPurchase(USERS.cardMember, 'sub_dc_member_old', 'chk_dc_member', 'card-annual')
          providers.subscription('sub_dc_member_new', { pay_dc_member_new_1: 'CONFIRMED' }, { value: 90, cycle: 'YEARLY' })
          const memberBefore = await profile(tx, USERS.cardMember)
          assert(await applyAsaasPayment(db, cardPaid('pay_dc_member_new_1', 90, 'sub_dc_member_new', 'chk_dc_member'), {
            userId: USERS.cardMember, initialPaymentId: 'pay_dc_member_new_1', eventType: 'PAYMENT_CONFIRMED', railDeps: deps,
          }))
          account = await profile(tx, USERS.cardMember)
          const gained = (Date.parse(String(account.paid_until)) - Date.parse(String(memberBefore.paid_until))) / DAY_MS
          assert(Math.abs(gained - 370) < 0.01, `the year stacks on the paid days (+${gained} days)`)
          assertEquals(providers.asaas.subscriptions.get('sub_dc_member_old')?.deleted, true)
          assertEquals((await attempt(tx, 'asaas', cardReplacementKey('sub_dc_member_old')))?.context,
            { removed: 'sub_dc_member_old', replacedBy: 'sub_dc_member_new', plan: 'card-annual' })

          // G. Asaas refuses the removal: the payment and its days stay, the row says what is pending,
          // and the scheduled worker finishes it (not before five minutes, and with no new grant).
          await secondPurchase(USERS.cardRefused, 'sub_dc_refused_old', 'chk_dc_refused', 'card')
          providers.subscription('sub_dc_refused_new', { pay_dc_refused_new_1: 'CONFIRMED' })
          providers.asaas.refuse.remove = true
          assert(await applyAsaasPayment(db, cardPaid('pay_dc_refused_new_1', 10, 'sub_dc_refused_new', 'chk_dc_refused'), {
            userId: USERS.cardRefused, initialPaymentId: 'pay_dc_refused_new_1', eventType: 'PAYMENT_CONFIRMED', railDeps: deps,
          }))
          account = await profile(tx, USERS.cardRefused)
          assert(account.paid === true && Math.abs(days(account.paid_until) - 33) < 0.01, 'the grant does not wait for the provider')
          assertEquals(providers.asaas.subscriptions.get('sub_dc_refused_old')?.deleted, false)
          let pending = await attempt(tx, 'asaas', cardReplacementKey('sub_dc_refused_old'))
          assertEquals([pending?.status, pending?.provider_status, pending?.error],
            ['error', 'RAIL_STEP_FAILED', 'asaas-subscription-delete-http-500 | internal_error: Erro interno.'])
          // A retry that fails counts on the row and keeps the time of the first failure, so the wait
          // grows; a later event of the payment that fails too leaves the row to the retry.
          const failedAt = pending?.created_at
          assertEquals((pending?.context as Row).retries, 0)
          assertEquals(await retryCardReplacements(db, deps, { now: Date.now() + 6 * 60_000 }), { ran: 1, removed: 0, left: 0 })
          pending = await attempt(tx, 'asaas', cardReplacementKey('sub_dc_refused_old'))
          assertEquals([pending?.provider_status, (pending?.context as Row).retries, pending?.created_at], ['RAIL_STEP_FAILED', 1, failedAt])
          assert(Date.parse(String(pending?.updated_at)) > Date.parse(String(failedAt)), 'the retry moves the time of the last try')
          const retriedAt = pending?.updated_at
          assertEquals(await applyAsaasPayment(db, { ...cardPaid('pay_dc_refused_new_1', 10, 'sub_dc_refused_new', 'chk_dc_refused'), status: 'RECEIVED' }, {
            userId: USERS.cardRefused, initialPaymentId: 'pay_dc_refused_new_1', eventType: 'PAYMENT_RECEIVED', railDeps: deps,
          }), false)
          pending = await attempt(tx, 'asaas', cardReplacementKey('sub_dc_refused_old'))
          assertEquals([pending?.provider_status, (pending?.context as Row).retries, pending?.created_at, pending?.updated_at],
            ['RAIL_STEP_FAILED', 1, failedAt, retriedAt])
          providers.asaas.refuse.remove = false
          const waiting = providers.calls.length
          assertEquals(await retryCardReplacements(db, deps), { ran: 0, removed: 0, left: 0 })
          assertEquals(providers.calls.length, waiting)
          assertEquals(await retryCardReplacements(db, deps, { now: Date.now() + 6 * 60_000 }), { ran: 1, removed: 1, left: 0 })
          assertEquals(providers.asaas.subscriptions.get('sub_dc_refused_old')?.deleted, true)
          assertEquals(providers.asaas.subscriptions.get('sub_dc_refused_new')?.deleted, false)
          pending = await attempt(tx, 'asaas', cardReplacementKey('sub_dc_refused_old'))
          assertEquals([pending?.status, pending?.provider_status, pending?.error], ['canceled', 'DELETED', null])
          // Nothing is left for the next rounds, and a later event of the payment changes nothing.
          const finished = providers.calls.length
          assertEquals(await retryCardReplacements(db, deps, { now: Date.now() + DAY_MS }), { ran: 0, removed: 0, left: 0 })
          assertEquals(await applyAsaasPayment(db, { ...cardPaid('pay_dc_refused_new_1', 10, 'sub_dc_refused_new', 'chk_dc_refused'), status: 'RECEIVED' }, {
            userId: USERS.cardRefused, initialPaymentId: 'pay_dc_refused_new_1', eventType: 'PAYMENT_RECEIVED', railDeps: deps,
          }), false)
          assertEquals(providers.calls.length, finished)
          assert(Math.abs(days((await profile(tx, USERS.cardRefused)).paid_until) - 33) < 0.01, 'a second event of one payment adds no days')

          // ─── 3. One open card checkout per account ───
          const openCard = (id: string, plan: 'card' | 'card-annual') => recordBillingAttempt(db, 'asaas', {
            attempt_key: `checkout:${id}`, status: 'started', user_id: USERS.openCheckout, checkout_id: id, plan,
            tier: 'member', amount: BR_CHECKOUT_PLANS[plan].amount, provider_status: 'CHECKOUT_CREATED',
            context: { replaces: { asaas: 'sub_dc_open_old' } },
          })
          const openKeys = async () => (await openCardCheckouts(db, USERS.openCheckout)).map((checkout) => checkout.attemptKey).sort()

          // J. The open checkout of the account is read from the real table, and only its own.
          await openCard('chk_dc_open_1', 'card')
          providers.checkouts.set('chk_dc_open_1', 'ACTIVE')
          assertEquals(await openKeys(), ['checkout:chk_dc_open_1'])
          assertEquals(await openCardCheckouts(db, USERS.lifeFree), [])

          // K. Before another checkout opens it is cancelled at Asaas and its row closed; then nothing is open.
          assertEquals(await closeOpenCardCheckouts(db, { userId: USERS.openCheckout, plan: BR_CHECKOUT_PLANS['card-annual'] }, deps), true)
          assertEquals(providers.checkouts.get('chk_dc_open_1'), 'CANCELED')
          const closedRow = await attempt(tx, 'asaas', 'checkout:chk_dc_open_1')
          assertEquals([closedRow?.status, closedRow?.error], ['canceled', CARD_SUPERSEDED])
          assertEquals(closedRow?.context, { replaces: { asaas: 'sub_dc_open_old' } })
          assertEquals(await openKeys(), [])

          // L. A granted payment closes its checkout. Older rows can still say started.
          await openCard('chk_dc_open_2', 'card-annual')
          assertEquals(await openKeys(), ['checkout:chk_dc_open_2'])
          assertEquals(await otherOpenCardCheckout(db, { userId: USERS.openCheckout, own: 'checkout:chk_dc_open_2' }), null)
          const reminder = async () => (await tx.unsafe(`select attempt_key from public.email_automation_candidate_state
            where user_id = $1::uuid and campaign = 'checkout-abandoned-v1'`, [USERS.openCheckout]))[0]?.attempt_key
          assertEquals(await reminder(), 'checkout:chk_dc_open_2')
          providers.subscription('sub_dc_open_new', { pay_dc_open_1: 'CONFIRMED' }, { value: 90, cycle: 'YEARLY' })
          const deliver = () => applyAsaasPayment(db, cardPaid('pay_dc_open_1', 90, 'sub_dc_open_new', 'chk_dc_open_2'), {
            userId: USERS.openCheckout, initialPaymentId: 'pay_dc_open_1', eventType: 'PAYMENT_CONFIRMED', railDeps: deps,
          })
          const repair = () => repairCheckouts(['--apply'], (query: string) => tx.unsafe(query))
          const revenue = async () => (await tx.unsafe(`select coalesce(sum(amount), 0)::int as brl
            from public.billing_payments where user_id = $1::uuid`, [USERS.openCheckout]))[0].brl
          for (const paymentId of [null, 'pay_dc_open_1']) {
            await tx.unsafe('savepoint before_delivery')
            await tx.unsafe(`update public.billing_attempts set payment_id = $1
              where provider = 'asaas' and attempt_key = 'checkout:chk_dc_open_2'`, [paymentId])
            assert(await deliver())
            for (const source of ['webhook', 'repair']) {
              if (source === 'repair') {
                await tx.unsafe(`update public.billing_attempts set status = 'started', event_type = null
                  where provider = 'asaas' and attempt_key = 'checkout:chk_dc_open_2'`)
                assertEquals((await repair()).updated, 1)
              }
              const closed = await attempt(tx, 'asaas', 'checkout:chk_dc_open_2')
              assertEquals([closed?.event_type, closed?.payment_id], ['CHECKOUT_PAYMENT_ALIAS', paymentId])
              assertEquals(await revenue(), 90)
              await tx.unsafe('savepoint before_refund')
              await tx.unsafe(`update public.billing_attempts set status = 'canceled', event_type = 'PAYMENT_REFUNDED'
                where provider = 'asaas' and attempt_key = 'payment:pay_dc_open_1'`)
              assertEquals(await revenue(), 0, `refund after ${source} with payment_id=${paymentId}`)
              await tx.unsafe('rollback to before_refund')
            }
            await tx.unsafe('rollback to before_delivery')
          }
          assert(await deliver())
          assertEquals(await reminder(), undefined)
          const paidCheckout = await attempt(tx, 'asaas', 'checkout:chk_dc_open_2')
          assertEquals([paidCheckout?.status, paidCheckout?.event_type], ['approved', 'CHECKOUT_PAYMENT_ALIAS'])
          assertEquals(await openKeys(), [])
          await tx.unsafe(`update public.billing_attempts set status = 'started', event_type = null
            where provider = 'asaas' and attempt_key = 'checkout:chk_dc_open_2'`)
          assertEquals(await openKeys(), [])
          const askedNothing = providers.calls.length
          assertEquals(await closeOpenCardCheckouts(db, { userId: USERS.openCheckout, plan: BR_CHECKOUT_PLANS.card }, deps), true)
          assertEquals(providers.calls.length, askedNothing)

          // M. Two open at once (two requests at the same moment): each sees the other. And a
          // checkout older than the hour Asaas gives it is not open any more.
          // A repair after the membership expires must keep the reminder for the next checkout.
          await tx.unsafe(`update public.profiles set paid = false, paid_until = now() - interval '1 day'
            where id = $1::uuid`, [USERS.openCheckout])
          await openCard('chk_dc_open_3', 'card')
          assertEquals(await reminder(), 'checkout:chk_dc_open_3')
          const expired = (await profile(tx, USERS.openCheckout)).paid_until
          assertEquals((await repair()).updated, 1)
          assertEquals(await reminder(), 'checkout:chk_dc_open_3')
          assertEquals((await profile(tx, USERS.openCheckout)).paid_until, expired)
          assertEquals(await deliver(), false)
          assertEquals(await reminder(), 'checkout:chk_dc_open_3')
          assertEquals((await profile(tx, USERS.openCheckout)).paid_until, expired)
          await openCard('chk_dc_open_4', 'card-annual')
          assertEquals((await otherOpenCardCheckout(db, { userId: USERS.openCheckout, own: 'checkout:chk_dc_open_3' }))?.attemptKey, 'checkout:chk_dc_open_4')
          assertEquals((await otherOpenCardCheckout(db, { userId: USERS.openCheckout, own: 'checkout:chk_dc_open_4' }))?.attemptKey, 'checkout:chk_dc_open_3')
          await tx.unsafe(`update public.billing_attempts set created_at = now() - interval '70 minutes'
            where provider = 'asaas' and attempt_key = 'checkout:chk_dc_open_3'`)
          assertEquals(await openKeys(), ['checkout:chk_dc_open_4'])

          // ─── 4. A rail the provider refused to stop ───
          // N. Asaas refuses the pause after a lifetime purchase. The lifetime clock stands and the
          // real table takes the pending row: its key, its states and the rail in `context`. The
          // retry leaves it until it is due, then pauses the subscription and closes the row.
          providers.subscription('sub_dc_rail_card', { pay_dc_rail_paid: 'RECEIVED', pay_dc_rail_next: 'PENDING' })
          providers.quirks.pauseRefused = true
          const railCard = await buyLifetime(USERS.railCard, 'lifetime-member', 90, 'charge_dc_rail_card')
          assertEquals(railCard.context, { replaces: { asaas: 'sub_dc_rail_card' } })
          assertEquals((await railCard.pay()).state, 'paid')
          account = await profile(tx, USERS.railCard)
          assert(lifetime(account.paid_until), 'the grant does not wait for the provider')
          assertEquals(providers.asaas.subscriptions.get('sub_dc_rail_card')?.status, 'ACTIVE')
          const cardRailKey = railReplacementKey('asaas', USERS.railCard, 'lifetime-member')
          let rail = await attempt(tx, 'asaas', cardRailKey)
          assertEquals([rail?.user_id, rail?.plan, rail?.status, rail?.provider_status, rail?.event_type, rail?.error],
            [USERS.railCard, 'lifetime-member', 'error', 'RAIL_STEP_FAILED', 'replace-asaas', 'asaas-subscription-pause-http-500'])
          assertEquals(rail?.context, { subscription: 'sub_dc_rail_card', retries: 0 })
          assertEquals([rail?.subscription_id, rail?.payment_id, rail?.amount], [null, null, null])
          providers.quirks.pauseRefused = false
          const railWaiting = providers.calls.length
          assertEquals(await retryRailReplacements(db, deps), { outcomes: [], left: 0 })
          assertEquals(providers.calls.length, railWaiting)
          const grantsOf = async (userId: string) => (await tx.unsafe(
            'select count(*)::int as n from public.billing_webhook_events where user_id = $1::uuid', [userId]))[0].n
          const cardGrants = await grantsOf(USERS.railCard)
          assertEquals(await retryRailReplacements(db, deps, { now: Date.now() + 6 * 60_000 }),
            { outcomes: [{ attemptKey: cardRailKey, rail: 'asaas', result: 'done' }], left: 0 })
          assertEquals(providers.asaas.subscriptions.get('sub_dc_rail_card')?.status, 'INACTIVE')
          assertEquals(providers.asaas.payments.get('pay_dc_rail_next')?.deleted, true)
          assertEquals(providers.asaas.payments.get('pay_dc_rail_paid')?.deleted, false)
          account = await profile(tx, USERS.railCard)
          assert(lifetime(account.paid_until))
          assertEquals(account.asaas_canceled, true)
          assertEquals(await grantsOf(USERS.railCard), cardGrants, 'the retry grants nothing')
          rail = await attempt(tx, 'asaas', cardRailKey)
          assertEquals([rail?.status, rail?.provider_status, rail?.error], ['ignored', 'RAIL_STEP_DONE', null])
          // The step is no payment in the ledger, pending or done.
          const railLedger = await tx.unsafe('select count(*)::int as n from public.billing_payments where payment_key = $1', [cardRailKey])
          assertEquals(railLedger[0].n, 0)
          assertEquals(await retryRailReplacements(db, deps, { now: Date.now() + DAY_MS }), { outcomes: [], left: 0 })

          // O. Woovi refuses the mandate cancel every time: each failed retry counts on the row, and at
          // the limit the scheduled retry stops taking it. The maintenance run still does.
          providers.quirks.mandateCancelRefused = true
          const railMandate = await buyLifetime(USERS.railWoovi, 'lifetime-member', 90, 'charge_dc_rail_woovi')
          assertEquals(railMandate.context, { replaces: { woovi: 'woovi_dc_rail' } })
          assertEquals((await railMandate.pay()).state, 'paid')
          const mandateRailKey = railReplacementKey('woovi', USERS.railWoovi, 'lifetime-member')
          rail = await attempt(tx, 'woovi', mandateRailKey)
          assertEquals([rail?.status, rail?.provider_status, rail?.event_type, rail?.error],
            ['error', 'RAIL_STEP_FAILED', 'replace-woovi', 'woovi-api-error (HTTP 500): Erro interno'])
          for (let retry = 1; retry <= RAIL_RETRY_LIMIT; retry++) {
            const failed = await retryRailReplacements(db, deps, { now: Date.now() + 3 * DAY_MS })
            assertEquals(failed, { outcomes: [{ attemptKey: mandateRailKey, rail: 'woovi', result: 'failed' }], left: 0 })
          }
          rail = await attempt(tx, 'woovi', mandateRailKey)
          assertEquals([rail?.status, rail?.provider_status], ['error', 'RAIL_STEP_GAVE_UP'])
          assertEquals(rail?.context, { subscription: 'woovi_dc_rail', retries: RAIL_RETRY_LIMIT })
          assertEquals(await retryRailReplacements(db, deps, { now: Date.now() + 30 * DAY_MS }), { outcomes: [], left: 0 })
          assertEquals((await profile(tx, USERS.railWoovi)).woovi_canceled, false)
          providers.quirks.mandateCancelRefused = false
          assertEquals(await retryRailReplacements(db, deps, { force: true }),
            { outcomes: [{ attemptKey: mandateRailKey, rail: 'woovi', result: 'done' }], left: 0 })
          account = await profile(tx, USERS.railWoovi)
          assert(lifetime(account.paid_until))
          assertEquals(account.woovi_canceled, true)
          assertEquals((await attempt(tx, 'woovi', 'subscription:woovi_dc_rail:cancel'))?.event_type, 'CANCEL_REPLACED')
          rail = await attempt(tx, 'woovi', mandateRailKey)
          assertEquals([rail?.status, rail?.provider_status, rail?.error], ['ignored', 'RAIL_STEP_DONE', null])

          // P. The same plan bought again. The row is one per account, plan and provider, and the
          // real table answers the write that closes it by the rail in `context`: a row an earlier
          // purchase left about another subscription stays as it was, the row of the rail that
          // stopped closes, and so does a row written before rows named their rail.
          const annual = BR_CHECKOUT_PLANS['patron-pix-annual']
          const annualRailKey = railReplacementKey('asaas', USERS.railCard, annual.key)
          const leftBehind = async (context: Row | null, providerStatus: string) => {
            const { error } = await db.from('billing_attempts').upsert({
              provider: 'asaas', attempt_key: annualRailKey, user_id: USERS.railCard, plan: annual.key, status: 'error',
              provider_status: providerStatus, event_type: 'replace-asaas', error: 'asaas-subscription-pause-http-500',
              context, currency: 'BRL',
            }, { onConflict: 'provider,attempt_key' })
            assertEquals(error, null)
            return await attempt(tx, 'asaas', annualRailKey)
          }
          const buyAnnualAgain = (subscriptionId: string) => {
            providers.subscription(subscriptionId, {})
            return replaceMembershipRails(db, { userId: USERS.railCard, plan: annual, replaces: { asaas: subscriptionId } }, deps)
          }
          providers.subscription('sub_dc_last_year', {})
          const lastYear = await leftBehind({ subscription: 'sub_dc_last_year', retries: RAIL_RETRY_LIMIT }, 'RAIL_STEP_GAVE_UP')
          assertEquals(await buyAnnualAgain('sub_dc_this_year'), { asaas: 'done' })
          assertEquals(providers.asaas.subscriptions.get('sub_dc_this_year')?.status, 'INACTIVE')
          assertEquals(providers.asaas.subscriptions.get('sub_dc_last_year')?.status, 'ACTIVE')
          assertEquals(await attempt(tx, 'asaas', annualRailKey), lastYear, 'the row about last year\'s rail is untouched')
          // The maintenance run still takes it, stops that rail and closes its row.
          assertEquals(await retryRailReplacements(db, deps, { force: true }),
            { outcomes: [{ attemptKey: annualRailKey, rail: 'asaas', result: 'done' }], left: 0 })
          assertEquals(providers.asaas.subscriptions.get('sub_dc_last_year')?.status, 'INACTIVE')
          rail = await attempt(tx, 'asaas', annualRailKey)
          assertEquals([rail?.status, rail?.provider_status, rail?.error], ['ignored', 'RAIL_STEP_DONE', null])
          for (const [index, context] of [null, { retries: 2 }].entries()) {
            await leftBehind(context, 'RAIL_STEP_FAILED')
            assertEquals(await buyAnnualAgain(`sub_dc_unnamed_${index}`), { asaas: 'done' })
            rail = await attempt(tx, 'asaas', annualRailKey)
            assertEquals([rail?.status, rail?.provider_status, rail?.error], ['ignored', 'RAIL_STEP_DONE', null])
          }

          // ─── 5. A change of rail between the card and Pix Automático ───
          // Q. Card to Pix Automático. The account still holds a card subscription with a charge
          // overdue. The real claim sells it the mandate (no SQL rule stands in the way), and
          // woovi-checkout names the card subscription on the attempt.
          await recordBillingAttempt(db, 'asaas', {
            attempt_key: 'payment:pay_dc_sw_card_1', status: 'approved', user_id: USERS.toPix, payment_id: 'pay_dc_sw_card_1',
            subscription_id: 'sub_dc_sw_card', plan: 'card', tier: 'member', amount: 10, provider_status: 'RECEIVED',
          })
          providers.subscription('sub_dc_sw_card', { pay_dc_sw_card_1: 'RECEIVED', pay_dc_sw_card_2: 'OVERDUE', pay_dc_sw_card_3: 'PENDING' })
          const pixCorrelation = `${USERS.toPix}:pix-recurring`
          const pixClaim = await db.rpc('claim_woovi_checkout_attempt', {
            p_attempt_key: `attempt:${pixCorrelation}`, p_user_id: USERS.toPix, p_email: 'dc@example.invalid',
            p_correlation_id: pixCorrelation, p_plan: 'pix-recurring', p_amount: 10,
          })
          assertEquals(pixClaim.error, null)
          assertEquals((pixClaim.data as Row).claimed, true)
          assertEquals((await attempt(tx, 'woovi', `attempt:${pixCorrelation}`))?.context, null, 'the claim itself names no rail for a plain plan')
          const named = await db.from('billing_attempts')
            .update({ context: { replaces: { asaas: 'sub_dc_sw_card' } }, subscription_id: 'woovi_dc_sw_new' })
            .eq('provider', 'woovi').eq('attempt_key', `attempt:${pixCorrelation}`).eq('user_id', USERS.toPix)
            .in('status', ['started', 'error'])
          assertEquals(named.error, null)
          const firstInstallment = () => processWooviPayment(db, installmentPaid(pixCorrelation, 'woovi_dc_sw_new', 1000, 1), { railDeps: deps })
          const beforeSwitch = writes()
          assertEquals((await firstInstallment()).state, 'paid')
          account = await profile(tx, USERS.toPix)
          assert(account.paid === true && days(account.paid_until) > 27, `the installment bought its month (${days(account.paid_until)} days)`)
          assertEquals([account.woovi_subscription_id, account.woovi_canceled], ['woovi_dc_sw_new', false])
          // The profile still names the card subscription, and says it no longer renews.
          assertEquals([account.asaas_subscription_id, account.asaas_canceled], ['sub_dc_sw_card', true])
          assertEquals(providers.asaas.subscriptions.get('sub_dc_sw_card')?.deleted, true)
          assertEquals(providers.asaas.payments.get('pay_dc_sw_card_2')?.deleted, true)
          assertEquals(providers.asaas.payments.get('pay_dc_sw_card_3')?.deleted, true)
          assertEquals(providers.asaas.payments.get('pay_dc_sw_card_1')?.deleted, false)
          assertEquals(writes(), beforeSwitch + 1, 'one write: the removal at Asaas')
          const switched = await attempt(tx, 'asaas', cardReplacementKey('sub_dc_sw_card'))
          assertEquals([switched?.user_id, switched?.status, switched?.provider_status, switched?.event_type, switched?.error],
            [USERS.toPix, 'canceled', 'DELETED', 'CARD_REPLACED', null])
          assertEquals(switched?.context, { removed: 'sub_dc_sw_card', replacedBy: 'woovi_dc_sw_new', plan: 'pix-recurring' })
          assertEquals([switched?.subscription_id, switched?.payment_id, switched?.amount, switched?.plan], [null, null, null, null])
          // A replay of the installment and the next installment: nothing more is asked of Asaas at all.
          const afterSwitch = providers.calls.length
          const untilSwitch = (await profile(tx, USERS.toPix)).paid_until
          assertEquals((await firstInstallment()).state, 'duplicate')
          assertEquals(providers.calls.length, afterSwitch)
          assertEquals((await profile(tx, USERS.toPix)).paid_until, untilSwitch, 'a replay adds no days')
          assertEquals((await processWooviPayment(db, installmentPaid(pixCorrelation, 'woovi_dc_sw_new', 1000, 2), { railDeps: deps })).state, 'paid')
          assertEquals(providers.calls.length, afterSwitch)
          assert(Date.parse(String((await profile(tx, USERS.toPix)).paid_until)) > Date.parse(String(untilSwitch)), 'the renewal adds its month')

          /** The mandate with an installment on record, and the card checkout asaas-checkout wrote. */
          const cardAfterPix = async (
            userId: string, mandate: string, mandatePlan: 'pix-recurring' | 'patron-pix-recurring', checkout: string,
            cardPlan: 'card' | 'patron-card' = 'card',
          ) => {
            await recordBillingAttempt(db, 'woovi', {
              attempt_key: `payment:inst_${mandate}_1`, status: 'approved', user_id: userId, payment_id: `inst_${mandate}_1`,
              subscription_id: mandate, plan: mandatePlan, tier: BR_CHECKOUT_PLANS[mandatePlan].tier,
              amount: BR_CHECKOUT_PLANS[mandatePlan].amount, provider_status: 'COMPLETED',
            })
            await recordBillingAttempt(db, 'asaas', {
              attempt_key: `checkout:${checkout}`, status: 'started', user_id: userId, checkout_id: checkout, plan: cardPlan,
              tier: BR_CHECKOUT_PLANS[cardPlan].tier, amount: BR_CHECKOUT_PLANS[cardPlan].amount, provider_status: 'CHECKOUT_CREATED',
              context: { replaces: { woovi: mandate } },
            })
            providers.mandates.set(mandate, 'ACTIVE')
          }

          // R. Pix Automático to card, same tier. The card payment adds its 33 days to the 12 the
          // mandate had paid, and then the mandate is cancelled at Woovi.
          await cardAfterPix(USERS.toCard, 'woovi_dc_sw_member', 'pix-recurring', 'chk_dc_sw_member')
          providers.subscription('sub_dc_sw_new', { pay_dc_sw_new_1: 'CONFIRMED', pay_dc_sw_new_2: 'PENDING' })
          const toCardBefore = await profile(tx, USERS.toCard)
          assert(await applyAsaasPayment(db, cardPaid('pay_dc_sw_new_1', 10, 'sub_dc_sw_new', 'chk_dc_sw_member'), {
            userId: USERS.toCard, initialPaymentId: 'pay_dc_sw_new_1', eventType: 'PAYMENT_CONFIRMED', railDeps: deps,
          }))
          account = await profile(tx, USERS.toCard)
          const cardGained = (Date.parse(String(account.paid_until)) - Date.parse(String(toCardBefore.paid_until))) / DAY_MS
          assert(Math.abs(cardGained - 33) < 0.01, `the card month stacks on the days the mandate paid (+${cardGained} days)`)
          assertEquals([account.asaas_subscription_id, account.asaas_canceled], ['sub_dc_sw_new', false])
          assertEquals([account.woovi_subscription_id, account.woovi_canceled], ['woovi_dc_sw_member', true])
          assertEquals(providers.mandates.get('woovi_dc_sw_member'), 'CANCELED')
          assertEquals(providers.asaas.subscriptions.get('sub_dc_sw_new')?.deleted, false)
          const cancelRow = await attempt(tx, 'woovi', 'subscription:woovi_dc_sw_member:cancel')
          assertEquals([cancelRow?.status, cancelRow?.event_type], ['canceled', 'CANCEL_REPLACED'])
          assertEquals(cancelRow?.context, { removed: 'woovi_dc_sw_member', replacedBy: 'sub_dc_sw_new', plan: 'card' })
          // The step row the real table accepts: done, and no column a plan or user lookup reads.
          let mandateStep = await attempt(tx, 'woovi', mandateReplacementKey('woovi_dc_sw_member'))
          assertEquals([mandateStep?.user_id, mandateStep?.status, mandateStep?.provider_status, mandateStep?.event_type, mandateStep?.error],
            [USERS.toCard, 'ignored', 'RAIL_STEP_DONE', 'MANDATE_REPLACED', null])
          assertEquals(mandateStep?.context, { removed: 'woovi_dc_sw_member', replacedBy: 'sub_dc_sw_new', plan: 'card' })
          assertEquals([mandateStep?.subscription_id, mandateStep?.payment_id, mandateStep?.amount, mandateStep?.plan], [null, null, null, null])
          // One payment in the ledger of the account for this purchase: the step and the cancel are none.
          const switchLedger = await tx.unsafe(`select count(*)::int as n from public.billing_payments
            where user_id = $1::uuid and payment_key in ('payment:pay_dc_sw_new_1', $2, 'subscription:woovi_dc_sw_member:cancel')`,
            [USERS.toCard, mandateReplacementKey('woovi_dc_sw_member')])
          assertEquals(switchLedger[0].n, 1)
          // A later event of the same payment, then the renewal: Woovi is asked nothing more.
          const afterCancel = providers.calls.length
          assertEquals(await applyAsaasPayment(db, { ...cardPaid('pay_dc_sw_new_1', 10, 'sub_dc_sw_new', 'chk_dc_sw_member'), status: 'RECEIVED' }, {
            userId: USERS.toCard, initialPaymentId: 'pay_dc_sw_new_1', eventType: 'PAYMENT_RECEIVED', railDeps: deps,
          }), false)
          assert(await applyAsaasPayment(db, cardPaid('pay_dc_sw_new_2', 10, 'sub_dc_sw_new', 'chk_dc_sw_member'), {
            userId: USERS.toCard, initialPaymentId: 'pay_dc_sw_new_1', eventType: 'PAYMENT_CONFIRMED', railDeps: deps,
          }))
          assertEquals(providers.calls.length, afterCancel)

          // S. Never the other way round: a Patron on Pix Automático adds a member card
          // subscription. The mandate bills Patrono, so it keeps charging, and the row says why.
          await cardAfterPix(USERS.toCardPatron, 'woovi_dc_sw_patron', 'patron-pix-recurring', 'chk_dc_sw_patron')
          providers.subscription('sub_dc_sw_patron_new', { pay_dc_sw_patron_new_1: 'CONFIRMED' })
          const keptPatron = await profile(tx, USERS.toCardPatron)
          const keptBefore = providers.calls.length
          assert(await applyAsaasPayment(db, cardPaid('pay_dc_sw_patron_new_1', 10, 'sub_dc_sw_patron_new', 'chk_dc_sw_patron'), {
            userId: USERS.toCardPatron, initialPaymentId: 'pay_dc_sw_patron_new_1', eventType: 'PAYMENT_CONFIRMED', railDeps: deps,
          }))
          account = await profile(tx, USERS.toCardPatron)
          assertEquals([account.woovi_subscription_id, account.woovi_canceled], ['woovi_dc_sw_patron', false])
          assertEquals(account.patron_until, keptPatron.patron_until, 'a member payment leaves the Patrono clock alone')
          assertEquals(providers.calls.length, keptBefore, 'no provider was asked anything')
          assertEquals(providers.mandates.get('woovi_dc_sw_patron'), 'ACTIVE')
          mandateStep = await attempt(tx, 'woovi', mandateReplacementKey('woovi_dc_sw_patron'))
          assertEquals([mandateStep?.status, mandateStep?.provider_status, mandateStep?.error], ['ignored', 'RAIL_STEP_CLOSED', 'rail-bills-patron'])
          assertEquals(await attempt(tx, 'woovi', 'subscription:woovi_dc_sw_patron:cancel'), null)

          // T. Woovi refuses the cancel: the payment and its days stay, the row says what is
          // pending, and the scheduled worker finishes it (not before five minutes, with no grant).
          await cardAfterPix(USERS.toCardRefused, 'woovi_dc_sw_refused', 'pix-recurring', 'chk_dc_sw_refused')
          providers.subscription('sub_dc_sw_refused_new', { pay_dc_sw_refused_new_1: 'CONFIRMED' })
          providers.quirks.mandateCancelRefused = true
          const refusedBefore = await profile(tx, USERS.toCardRefused)
          assert(await applyAsaasPayment(db, cardPaid('pay_dc_sw_refused_new_1', 10, 'sub_dc_sw_refused_new', 'chk_dc_sw_refused'), {
            userId: USERS.toCardRefused, initialPaymentId: 'pay_dc_sw_refused_new_1', eventType: 'PAYMENT_CONFIRMED', railDeps: deps,
          }))
          account = await profile(tx, USERS.toCardRefused)
          assert(Date.parse(String(account.paid_until)) > Date.parse(String(refusedBefore.paid_until)), 'the grant does not wait for the provider')
          assertEquals(account.woovi_canceled, false)
          mandateStep = await attempt(tx, 'woovi', mandateReplacementKey('woovi_dc_sw_refused'))
          assertEquals([mandateStep?.status, mandateStep?.provider_status, mandateStep?.error],
            ['error', 'RAIL_STEP_FAILED', 'woovi-api-error (HTTP 500): Erro interno'])
          // The same count for a cancel Woovi keeps refusing: the mandate still lives there, so the
          // retry reads it and asks again.
          const cancelFailedAt = mandateStep?.created_at
          const cancelRetry = providers.calls.length
          assertEquals(await retryMandateReplacements(db, deps, { now: Date.now() + 6 * 60_000 }), { ran: 1, removed: 0, left: 0 })
          assertEquals(providers.calls.slice(cancelRetry),
            ['GET /api/v1/subscriptions/woovi_dc_sw_refused', 'PUT /api/v1/subscriptions/woovi_dc_sw_refused/cancel'])
          mandateStep = await attempt(tx, 'woovi', mandateReplacementKey('woovi_dc_sw_refused'))
          assertEquals([mandateStep?.provider_status, (mandateStep?.context as Row).retries, mandateStep?.created_at],
            ['RAIL_STEP_FAILED', 1, cancelFailedAt])
          providers.quirks.mandateCancelRefused = false
          const mandateWaiting = providers.calls.length
          assertEquals(await retryMandateReplacements(db, deps), { ran: 0, removed: 0, left: 0 })
          assertEquals(providers.calls.length, mandateWaiting)
          const untilRefused = account.paid_until
          assertEquals(await retryMandateReplacements(db, deps, { now: Date.now() + 6 * 60_000 }), { ran: 1, removed: 1, left: 0 })
          assertEquals(providers.mandates.get('woovi_dc_sw_refused'), 'CANCELED')
          account = await profile(tx, USERS.toCardRefused)
          assertEquals([account.woovi_canceled, account.paid_until], [true, untilRefused])
          mandateStep = await attempt(tx, 'woovi', mandateReplacementKey('woovi_dc_sw_refused'))
          assertEquals([mandateStep?.status, mandateStep?.provider_status, mandateStep?.error], ['ignored', 'RAIL_STEP_DONE', null])
          // Nothing is left for either queue.
          assertEquals(await retryMandateReplacements(db, deps, { now: Date.now() + DAY_MS }), { ran: 0, removed: 0, left: 0 })
          assertEquals(await retryCardReplacements(db, deps, { now: Date.now() + DAY_MS }), { ran: 0, removed: 0, left: 0 })

          // A mandate the payer ended in the bank app while its cancel was pending: the retry reads
          // it at Woovi, asks for no cancel and closes the row. One the retry gave up on is left
          // to a person: no scheduled round takes it.
          const pendingCancel = (mandate: string, state: string, retries: number) => tx.unsafe(
            `insert into public.billing_attempts (provider, attempt_key, user_id, status, provider_status, event_type, error, context,
               currency, created_at, updated_at)
             values ('woovi', $1, $2::uuid, 'error', $3, 'MANDATE_REPLACED', 'woovi-api-error (HTTP 400): refused', $4::text::jsonb, 'BRL',
               now() - interval '3 days', now() - interval '2 days')`,
            [mandateReplacementKey(mandate), USERS.toCardRefused, state,
              JSON.stringify({ removed: mandate, replacedBy: 'sub_dc_sw_refused_new', plan: 'card', retries })],
          )
          await pendingCancel('woovi_dc_ended', 'RAIL_STEP_FAILED', 3)
          await pendingCancel('woovi_dc_given_up', 'RAIL_STEP_GAVE_UP', RAIL_RETRY_LIMIT)
          providers.mandates.set('woovi_dc_ended', 'CANCELED')
          const endedCalls = providers.calls.length
          assertEquals(await retryMandateReplacements(db, deps), { ran: 1, removed: 0, left: 0 })
          assertEquals(providers.calls.slice(endedCalls), ['GET /api/v1/subscriptions/woovi_dc_ended'])
          const ended = await attempt(tx, 'woovi', mandateReplacementKey('woovi_dc_ended'))
          assertEquals([ended?.status, ended?.provider_status, ended?.error], ['ignored', 'RAIL_STEP_CLOSED', 'woovi-subscription-canceled'])
          const givenUp = await attempt(tx, 'woovi', mandateReplacementKey('woovi_dc_given_up'))
          assertEquals([givenUp?.status, givenUp?.provider_status, (givenUp?.context as Row).retries], ['error', 'RAIL_STEP_GAVE_UP', RAIL_RETRY_LIMIT])

          // U. Patrono takes the place of the membership. A member on Pix Automático subscribes to
          // Patrono by card: the real grant makes the account a Patron and stacks the month on the
          // 12 days the mandate had paid, and then the member mandate is cancelled at Woovi.
          await cardAfterPix(USERS.memberToPatronCard, 'woovi_dc_up_member', 'pix-recurring', 'chk_dc_up_card', 'patron-card')
          providers.subscription('sub_dc_up_patron', { pay_dc_up_patron_1: 'CONFIRMED', pay_dc_up_patron_2: 'PENDING' }, { value: 30 })
          const upCardBefore = await profile(tx, USERS.memberToPatronCard)
          const upCardWrites = writes()
          assert(await applyAsaasPayment(db, cardPaid('pay_dc_up_patron_1', 30, 'sub_dc_up_patron', 'chk_dc_up_card'), {
            userId: USERS.memberToPatronCard, initialPaymentId: 'pay_dc_up_patron_1', eventType: 'PAYMENT_CONFIRMED', railDeps: deps,
          }))
          account = await profile(tx, USERS.memberToPatronCard)
          assert(days(account.patron_until) > 32, `the card payment bought the Patrono month (${days(account.patron_until)} days)`)
          const upCardGained = (Date.parse(String(account.paid_until)) - Date.parse(String(upCardBefore.paid_until))) / DAY_MS
          assert(Math.abs(upCardGained - 33) < 0.01, `no member day is lost: the month stacks on them (+${upCardGained} days)`)
          assertEquals([account.asaas_subscription_id, account.asaas_canceled], ['sub_dc_up_patron', false])
          assertEquals([account.woovi_subscription_id, account.woovi_canceled], ['woovi_dc_up_member', true])
          assertEquals(providers.mandates.get('woovi_dc_up_member'), 'CANCELED')
          assertEquals(providers.asaas.subscriptions.get('sub_dc_up_patron')?.deleted, false)
          assertEquals(writes(), upCardWrites + 1, 'one write: the cancel at Woovi')
          mandateStep = await attempt(tx, 'woovi', mandateReplacementKey('woovi_dc_up_member'))
          assertEquals([mandateStep?.status, mandateStep?.provider_status, mandateStep?.error], ['ignored', 'RAIL_STEP_DONE', null])
          assertEquals(mandateStep?.context, { removed: 'woovi_dc_up_member', replacedBy: 'sub_dc_up_patron', plan: 'patron-card' })

          // V. The same from the card: a member on a card subscription subscribes to Patrono by Pix
          // Automático. The real claim sells the Patrono mandate at its catalog price, the real
          // grant makes the account a Patron, and then the member subscription is removed at Asaas.
          await recordBillingAttempt(db, 'asaas', {
            attempt_key: 'payment:pay_dc_up_card_1', status: 'approved', user_id: USERS.memberToPatronPix, payment_id: 'pay_dc_up_card_1',
            subscription_id: 'sub_dc_up_member', plan: 'card', tier: 'member', amount: 10, provider_status: 'RECEIVED',
          })
          providers.subscription('sub_dc_up_member', { pay_dc_up_card_1: 'RECEIVED', pay_dc_up_card_2: 'PENDING' })
          const upCorrelation = `${USERS.memberToPatronPix}:patron-pix-recurring`
          const upClaim = await db.rpc('claim_woovi_checkout_attempt', {
            p_attempt_key: `attempt:${upCorrelation}`, p_user_id: USERS.memberToPatronPix, p_email: 'dc@example.invalid',
            p_correlation_id: upCorrelation, p_plan: 'patron-pix-recurring', p_amount: 30,
          })
          assertEquals(upClaim.error, null)
          assertEquals([(upClaim.data as Row).claimed, Number((upClaim.data as Row).amount)], [true, 30])
          const upNamed = await db.from('billing_attempts')
            .update({ context: { replaces: { asaas: 'sub_dc_up_member' } }, subscription_id: 'woovi_dc_up_new' })
            .eq('provider', 'woovi').eq('attempt_key', `attempt:${upCorrelation}`).eq('user_id', USERS.memberToPatronPix)
            .in('status', ['started', 'error'])
          assertEquals(upNamed.error, null)
          const upPixBefore = await profile(tx, USERS.memberToPatronPix)
          const upPixWrites = writes()
          const upInstallment = () => processWooviPayment(db, installmentPaid(upCorrelation, 'woovi_dc_up_new', 3000, 1), { railDeps: deps })
          const upPaid = await upInstallment()
          assertEquals([upPaid.state, upPaid.tier], ['paid', 'patron'])
          account = await profile(tx, USERS.memberToPatronPix)
          assert(days(account.patron_until) > 27, `the installment bought the Patrono month (${days(account.patron_until)} days)`)
          assert(Date.parse(String(account.paid_until)) >= Date.parse(String(upPixBefore.paid_until)), 'no member day is lost')
          assertEquals([account.woovi_subscription_id, account.woovi_canceled], ['woovi_dc_up_new', false])
          assertEquals([account.asaas_subscription_id, account.asaas_canceled], ['sub_dc_up_member', true])
          assertEquals(providers.asaas.subscriptions.get('sub_dc_up_member')?.deleted, true)
          assertEquals(providers.asaas.payments.get('pay_dc_up_card_2')?.deleted, true)
          assertEquals(providers.asaas.payments.get('pay_dc_up_card_1')?.deleted, false)
          assertEquals(writes(), upPixWrites + 1, 'one write: the removal at Asaas')
          const upSwitched = await attempt(tx, 'asaas', cardReplacementKey('sub_dc_up_member'))
          assertEquals([upSwitched?.status, upSwitched?.provider_status, upSwitched?.event_type, upSwitched?.error],
            ['canceled', 'DELETED', 'CARD_REPLACED', null])
          assertEquals(upSwitched?.context, { removed: 'sub_dc_up_member', replacedBy: 'woovi_dc_up_new', plan: 'patron-pix-recurring' })
          // A replay of the installment asks Asaas nothing more and adds no day.
          const upAfter = providers.calls.length
          const upUntil = [account.paid_until, account.patron_until]
          assertEquals((await upInstallment()).state, 'duplicate')
          assertEquals(providers.calls.length, upAfter)
          account = await profile(tx, USERS.memberToPatronPix)
          assertEquals([account.paid_until, account.patron_until], upUntil)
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

// The one-off Patrono PIX takes no pro-rata credit (0199): a member is charged the catalog amount, a
// charge claimed at a pro-rata price before 0199 is still resumed and granted at that price, and the
// upgrade charge of a recurring member prices and settles as before.
const CREDIT_USERS = {
  onceMember: '00000000-0000-4000-8000-000000019901',
  claimedBefore: '00000000-0000-4000-8000-000000019902',
  cardMember: '00000000-0000-4000-8000-000000019903',
}

Deno.test({
  name: 'Patrono one-off PIX: no pro-rata credit for a new charge, and a charge claimed pro rata before 0199 still settles',
  ignore: !url,
  sanitizeOps: false,
  sanitizeResources: false,
  async fn() {
    const sql = connectSettlementSql(url!, 1) as unknown as { begin: <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>; end: () => Promise<void> }
    try {
      await sql.begin(async (tx) => {
        await tx.unsafe(`select set_config('request.jwt.claims', '{"role":"service_role"}', true)`)
        await tx.unsafe(`insert into auth.users (id, email) select id::uuid, 'credit-e2e-' || n || '@example.invalid'
          from unnest($1::text[]) with ordinality as u(id, n)`, [Object.values(CREDIT_USERS)])
        // Three members with 15 paid days: two without a recurring rail, one on a card subscription.
        await tx.unsafe(`insert into public.profiles (id, paid, paid_until, asaas_subscription_id, asaas_canceled)
          values ($1::uuid, true, now() + interval '15 days', null, false),
                 ($2::uuid, true, now() + interval '15 days', null, false),
                 ($3::uuid, true, now() + interval '15 days', 'sub_credit_card', false)
          on conflict (id) do update set paid = excluded.paid, paid_until = excluded.paid_until, patron_until = null,
            asaas_subscription_id = excluded.asaas_subscription_id, asaas_canceled = excluded.asaas_canceled`,
          Object.values(CREDIT_USERS))

        const db = postgrestOver(tx)
        const providers = doubleChargeProviders()
        const deps: RailDeps = { asaasApiKey: 'asaas-test-key', wooviAppId: 'woovi-test-app', fetchImpl: providers.fetchImpl }
        const claimOf = (userId: string, name: string, plan: string, amount: number, expected?: unknown) =>
          db.rpc('claim_woovi_checkout_attempt', {
            p_attempt_key: `attempt:${userId}:${name}`, p_user_id: userId, p_email: 'credit@example.invalid',
            p_correlation_id: `${userId}:${name}`, p_plan: plan, p_amount: amount,
            p_expected_updated_at: expected,
          })
        /** woovi-checkout saves the charge ID on the claim once Woovi created the charge. */
        const chargeCreated = (userId: string, name: string, charge: string) =>
          tx.unsafe(`update public.billing_attempts set payment_id = $2, provider_status = 'ACTIVE'
            where provider = 'woovi' and attempt_key = $1`, [`attempt:${userId}:${name}`, charge])
        const quiet = { log: console.log, warn: console.warn, error: console.error }
        console.log = console.warn = console.error = () => {}
        try {
          // A. A member with 15 days left buys the one-off Patrono PIX: R$36, the catalog amount (it
          // was R$30 with a R$6 credit), and nothing about a credit on the attempt.
          const catalog = BR_CHECKOUT_PLANS['patron-pix'].amount
          assertEquals(catalog, 36)
          const fresh = await claimOf(CREDIT_USERS.onceMember, 'new', 'patron-pix', catalog)
          assertEquals(fresh.error, null)
          assertEquals(fresh.data, {
            claimed: true, tier: 'patron', lifetime: false, gift: false, recipientName: null,
            amount: 36, creditBrl: 0, creditDays: 0, upgradeFrom: null,
          })
          let row = await attempt(tx, 'woovi', `attempt:${CREDIT_USERS.onceMember}:new`)
          assertEquals([row?.amount, row?.credit_brl, row?.credit_days, row?.upgrade_from, row?.context], [36, 0, 0, null, null])
          await chargeCreated(CREDIT_USERS.onceMember, 'new', 'charge_credit_new')
          // The old pro-rata amount is not what this charge costs: nothing is granted for it.
          let refused = ''
          await processWooviPayment(db, wooviPaid(`${CREDIT_USERS.onceMember}:new`, 3000, 'charge_credit_new'), { railDeps: deps })
            .catch((error) => { refused = error instanceof Error ? error.message : String(error) })
          assertEquals(refused, 'woovi-payment-amount-mismatch')
          assertEquals((await profile(tx, CREDIT_USERS.onceMember)).patron_until, null)
          const paidNew = await processWooviPayment(db, wooviPaid(`${CREDIT_USERS.onceMember}:new`, 3600, 'charge_credit_new'), { railDeps: deps })
          assertEquals([paidNew.state, paidNew.tier], ['paid', 'patron'])
          let account = await profile(tx, CREDIT_USERS.onceMember)
          // The Patrono month starts now; the 15 member days stay behind it on the member clock.
          assert(Math.abs(days(account.patron_until) - 33) < 0.01, `a Patrono month (${days(account.patron_until)} days)`)
          assert(Math.abs(days(account.paid_until) - 48) < 0.01, `the member days stay behind it (${days(account.paid_until)} days)`)

          // B. A charge claimed BEFORE 0199 at its pro-rata price: this is the row the claim wrote
          // then (15 member days, R$6 of credit, R$30 charged), with the charge Woovi created for it.
          await tx.unsafe(`insert into public.billing_attempts (
              provider, attempt_key, user_id, email, checkout_id, plan, status, provider_status, payment_id,
              amount, currency, tier, lifetime, credit_brl, credit_days, upgrade_from, updated_at
            ) values (
              'woovi', $1, $2::uuid, 'credit@example.invalid', $3, 'patron-pix', 'started', 'ACTIVE', 'charge_credit_before',
              30.00, 'BRL', 'patron', false, 6.00, 15, 'pix', now() - interval '10 minutes'
            )`, [`attempt:${CREDIT_USERS.claimedBefore}:before`, CREDIT_USERS.claimedBefore, `${CREDIT_USERS.claimedBefore}:before`])
          row = await attempt(tx, 'woovi', `attempt:${CREDIT_USERS.claimedBefore}:before`)
          // The page asks for its code again (woovi-checkout passes the row's version): same price.
          const version = (await tx.unsafe(`select updated_at::text as at from public.billing_attempts
            where provider = 'woovi' and attempt_key = $1`, [`attempt:${CREDIT_USERS.claimedBefore}:before`]))[0].at
          const resumed = await claimOf(CREDIT_USERS.claimedBefore, 'before', 'patron-pix', catalog, version)
          assertEquals(resumed.error, null)
          assertEquals(resumed.data, {
            claimed: true, tier: 'patron', lifetime: false, gift: false, recipientName: null,
            amount: 30, creditBrl: 6, creditDays: 15, upgradeFrom: 'pix',
          })
          row = await attempt(tx, 'woovi', `attempt:${CREDIT_USERS.claimedBefore}:before`)
          assertEquals([row?.amount, row?.credit_brl, row?.credit_days, row?.upgrade_from, row?.payment_id],
            [30, 6, 15, 'pix', 'charge_credit_before'])
          // It is paid at that price and granted, once.
          const before = wooviPaid(`${CREDIT_USERS.claimedBefore}:before`, 3000, 'charge_credit_before')
          const paidBefore = await processWooviPayment(db, before, { railDeps: deps })
          assertEquals([paidBefore.state, paidBefore.tier], ['paid', 'patron'])
          account = await profile(tx, CREDIT_USERS.claimedBefore)
          assert(Math.abs(days(account.patron_until) - 33) < 0.01, `a Patrono month (${days(account.patron_until)} days)`)
          assert(Math.abs(days(account.paid_until) - 48) < 0.01)
          assertEquals((await processWooviPayment(db, before, { railDeps: deps })).state, 'duplicate')
          assertEquals((await attempt(tx, 'woovi', 'payment:charge_credit_before'))?.amount, 30)
          // A NEW charge of that same account is the catalog price.
          await tx.unsafe(`update public.profiles set patron_until = null, paid_until = now() + interval '15 days' where id = $1::uuid`,
            [CREDIT_USERS.claimedBefore])
          assertEquals(((await claimOf(CREDIT_USERS.claimedBefore, 'after', 'patron-pix', catalog)).data as Row).amount, 36)

          // C. The upgrade charge of a member who pays every month is not sold by any screen, and the
          // server still takes it as before: 15 days at 10/30 a day credit R$5 of the R$30, the
          // Patrono clock matches the member clock and the rail is moved to the Patrono price.
          const upgrade = await claimOf(CREDIT_USERS.cardMember, 'upgrade', 'patron-upgrade-pix', 30)
          assertEquals(upgrade.error, null)
          assertEquals(upgrade.data, {
            claimed: true, tier: 'patron', lifetime: false, gift: false, recipientName: null,
            amount: 25, creditBrl: 5, creditDays: 15, upgradeFrom: 'card',
          })
          await chargeCreated(CREDIT_USERS.cardMember, 'upgrade', 'charge_credit_upgrade')
          const memberBefore = await profile(tx, CREDIT_USERS.cardMember)
          const moved: Row[] = []
          const paidUpgrade = await processWooviPayment(db, wooviPaid(`${CREDIT_USERS.cardMember}:upgrade`, 2500, 'charge_credit_upgrade'), {
            railDeps: deps,
            onPatronUpgrade: (context) => { moved.push({ ...context }); return Promise.resolve() },
          })
          assertEquals([paidUpgrade.state, paidUpgrade.tier], ['paid', 'patron'])
          account = await profile(tx, CREDIT_USERS.cardMember)
          assertEquals([account.paid_until, account.patron_until], [memberBefore.paid_until, memberBefore.paid_until])
          assertEquals(moved, [{ userId: CREDIT_USERS.cardMember, upgradeFrom: 'card', plan: 'patron-upgrade-pix' }])
          // The one-off Patrono PIX of that same account takes no credit either.
          await tx.unsafe(`update public.profiles set patron_until = null where id = $1::uuid`, [CREDIT_USERS.cardMember])
          const oneOff = await claimOf(CREDIT_USERS.cardMember, 'one-off', 'patron-pix', catalog)
          assertEquals([(oneOff.data as Row).amount, (oneOff.data as Row).creditBrl, (oneOff.data as Row).upgradeFrom], [36, 0, null])
          assertEquals(providers.calls, [], 'no provider is asked: none of these plans replaces a rail')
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
