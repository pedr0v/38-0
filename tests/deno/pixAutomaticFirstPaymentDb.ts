// The first installment of a Pix Automático mandate on an account with member days still to run, end
// to end against the db:verify database (0275, 0278).
//
// Run by scripts/verify-migrations.mjs right after the migrations, like tests/deno/pixMemberToPatronDb.ts:
//   MP_SETTLEMENT_DB_URL=postgres://...@127.0.0.1:<port>/postgres \
//     deno test --allow-net --allow-env --allow-read --allow-import tests/deno/pixAutomaticFirstPaymentDb.ts
// Not a Vitest file (no .test.ts suffix): it needs Deno and a database.
//
// 1. A member with a one-off Pix month subscribes to Patrono on Pix Automático.
// 2. A member whose clock Stripe holds open, with a Pix month saved (0273), subscribes on Pix
//    Automático, and then Stripe ends.
// 3. An account that pays by card at Asaas changes to Pix Automático, which ends the card subscription.
// 4. An account whose store subscription ended keeps the store on its profile.
// 5. Something else pays, or Stripe ends, between the checkout and the first installment.
//
// In all of them the start rule of woovi-checkout does not see those days, the real claim charges the
// full price with no credit for them, and the days must all be there after the first installment. A
// card, a store or an AbacatePay subscription that keeps charging adds nothing (6). The claim,
// the payment code and the grant are the real ones. Only PostgREST is replaced, by a small adapter over
// the same connection. Everything runs inside one transaction that is rolled back at the end.
import { assert, assertEquals } from 'jsr:@std/assert@1'
import { connectSettlementSql } from '../../supabase/functions/_shared/mpSettlement/postgres.ts'
import { BR_CHECKOUT_PLANS } from '../../supabase/functions/_shared/brPlans.ts'
import { cardReplacementKey, type RailDeps } from '../../supabase/functions/_shared/membershipRails.ts'
import { wooviRecurringStartFor, wooviStoreRenews, type WooviPlan } from '../../supabase/functions/_shared/woovi.ts'
import { processWooviPayment } from '../../supabase/functions/_shared/wooviBilling.ts'
import { doubleChargeProviders } from '../double-charge-providers.ts'
import { postgrestOver, type Row, type Tx } from './postgrestOver.ts'

const url = Deno.env.get('MP_SETTLEMENT_DB_URL')
const ROLLBACK = new Error('pix-automatic-first-payment-rollback')
const DAY_MS = 86_400_000

const USERS = {
  patron: '00000000-0000-4000-8000-000000027531',
  stripe: '00000000-0000-4000-8000-000000027532',
  cardMember: '00000000-0000-4000-8000-000000027533',
  cardUp: '00000000-0000-4000-8000-000000027534',
  cardPatron: '00000000-0000-4000-8000-000000027535',
  cardKept: '00000000-0000-4000-8000-000000027536',
  cardUnread: '00000000-0000-4000-8000-000000027537',
  cardOther: '00000000-0000-4000-8000-000000027538',
  storeEnded: '00000000-0000-4000-8000-000000027539',
  storeEndedUp: '00000000-0000-4000-8000-000000027540',
  storeActive: '00000000-0000-4000-8000-000000027541',
  abacate: '00000000-0000-4000-8000-000000027542',
  abacateUp: '00000000-0000-4000-8000-000000027543',
  racePix: '00000000-0000-4000-8000-000000027544',
  raceStripe: '00000000-0000-4000-8000-000000027545',
}

const PIX = BR_CHECKOUT_PLANS.pix as WooviPlan
const MEMBER = BR_CHECKOUT_PLANS['pix-recurring'] as WooviPlan
const PATRON = BR_CHECKOUT_PLANS['patron-pix-recurring'] as WooviPlan

/** What Woovi sends once a one-off charge is paid. */
function chargePaid(correlationID: string, cents: number): Row {
  return {
    event: 'OPENPIX:CHARGE_COMPLETED',
    charge: { status: 'COMPLETED', value: cents, correlationID, globalID: `charge_${correlationID}`, paidAt: new Date().toISOString() },
  }
}

/** What Woovi sends once the first installment of a Pix Automático mandate is paid. */
function firstInstallmentPaid(correlationID: string, mandate: string, cents: number): Row {
  const at = new Date().toISOString()
  return {
    event: 'PIX_AUTOMATIC_COBR_COMPLETED', status: 'COMPLETED', correlationID, globalID: `inst_${mandate}_1`,
    paymentSubscriptionGlobalID: mandate, value: cents, installmentNumber: 1, createdAt: at, dateGenerateCharge: at,
    cobr: { status: 'COMPLETED', value: cents },
  }
}

const cents = (plan: WooviPlan) => Math.round(plan.amount * 100)
const daysLeft = (iso: unknown) => (Date.parse(String(iso)) - Date.now()) / DAY_MS
const between = (value: number, low: number, high: number, name: string) =>
  assert(value > low && value < high, `${name}: ${value.toFixed(2)} days, expected ${low} to ${high}`)

Deno.test({
  name: 'Pix Automático: the first installment goes after the member days already paid by Pix',
  ignore: !url,
  sanitizeOps: false,
  sanitizeResources: false,
  async fn(t) {
    const sql = connectSettlementSql(url!, 1) as unknown as { begin: <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>; end: () => Promise<void> }
    try {
      await sql.begin(async (tx) => {
        await tx.unsafe(`select set_config('request.jwt.claims', '{"role":"service_role"}', true)`)
        await tx.unsafe(`insert into auth.users (id, email) select id::uuid, 'first-payment-' || n || '@example.invalid'
          from unnest($1::text[]) with ordinality as u(id, n)`, [Object.values(USERS)])
        await tx.unsafe(`insert into public.profiles (id, paid) select id::uuid, false from unnest($1::text[]) as u(id)
          on conflict (id) do nothing`, [Object.values(USERS)])

        const db = postgrestOver(tx)
        const providers = doubleChargeProviders()
        const deps: RailDeps = { wooviAppId: 'woovi-test-app', asaasApiKey: 'asaas-test-key', fetchImpl: providers.fetchImpl }
        const profile = async (id: string) =>
          (await tx.unsafe('select to_jsonb(p) as row from public.profiles p where id = $1', [id]))[0].row as Row
        /** The real claim. Every plan here is charged in full: the days left give no credit. */
        const claim = async (userId: string, plan: WooviPlan) => {
          const correlation = `${userId}:${plan.key}`
          const { data, error } = await db.rpc('claim_woovi_checkout_attempt', {
            p_attempt_key: `attempt:${correlation}`, p_user_id: userId, p_email: 'first-payment@example.invalid',
            p_correlation_id: correlation, p_plan: plan.key, p_amount: plan.amount,
          })
          assertEquals(error, null)
          assertEquals([(data as Row).claimed, Number((data as Row).amount)], [true, plan.amount])
          const priced = await tx.unsafe(`select coalesce(credit_days, 0)::int as days, coalesce(credit_brl, 0)::float8 as brl
            from public.billing_attempts where provider = 'woovi' and attempt_key = $1`, [`attempt:${correlation}`])
          assertEquals([priced[0].days, priced[0].brl], [0, 0], 'the days left take nothing off the price')
          return correlation
        }
        const pay = async (payload: Row, railDeps = deps) => (await processWooviPayment(db, payload, { railDeps })).state
        const set = (userId: string, fields: Row) => {
          const names = Object.keys(fields)
          return tx.unsafe(`update public.profiles set ${names.map((name, n) => `${name} = $${n + 2}`).join(', ')} where id = $1`,
            [userId, ...Object.values(fields)])
        }
        const inDays = (days: number) => new Date(Date.now() + days * DAY_MS).toISOString()
        const START = { requested: true, deferralEnabled: true }
        const NOT_APPENDED = { mode: 'now', append: false } as const
        /** An account that pays by card at Asaas, with the days its last payment left. */
        const cardAccount = async (userId: string, card: string, tier: 'member' | 'patron', days: number) => {
          const plan = BR_CHECKOUT_PLANS[tier === 'patron' ? 'patron-card' : 'card']
          providers.subscription(card, { [`pay_${card}`]: 'RECEIVED' }, { value: plan.amount })
          await tx.unsafe(`insert into public.billing_attempts (provider, attempt_key, user_id, subscription_id, plan, tier, status, amount, currency)
            values ('asaas', $1, $2, $3, $4, $5, 'approved', $6, 'BRL')`, [`payment:pay_${card}`, userId, card, plan.key, tier, plan.amount])
          await set(userId, {
            paid: true, paid_until: inDays(days), patron_until: tier === 'patron' ? inDays(days) : null,
            asaas_subscription_id: card, asaas_canceled: false,
          })
        }
        /** The claim, and what woovi-checkout writes on it: the card subscription the account holds. */
        const claimOver = async (userId: string, plan: WooviPlan, card: string) => {
          const correlation = await claim(userId, plan)
          const { error } = await db.from('billing_attempts').update({ context: { replaces: { asaas: card } } })
            .eq('provider', 'woovi').eq('attempt_key', `attempt:${correlation}`)
          assertEquals(error, null)
          return correlation
        }
        const cardRemoved = (card: string) => providers.asaas.subscriptions.get(card)?.deleted === true
        const stripe = async (second: number, paid: boolean, userId = USERS.stripe) => {
          const { error } = await db.rpc('grant_billing_entitlement', {
            p_provider: 'stripe', p_grant_key: `evt_first_payment_${userId}_${second}`, p_event_id: `evt_first_payment_${userId}_${second}`,
            p_event_type: 'customer.subscription.updated', p_user_id: userId, p_access_seconds: 0, p_renews_at: null,
            p_profile_patch: {
              _stripe_event_created_at: Math.floor(Date.now() / 1000) + second, _membership_paid: paid,
              stripe_customer_id: `cus_first_payment_${userId.slice(-2)}`,
            },
            p_tier: 'member', p_lifetime: false,
          })
          assertEquals(error, null)
        }
        const quiet = { log: console.log, warn: console.warn, error: console.error }
        console.log = console.warn = console.error = () => {}
        try {
          await t.step('Patrono over a one-off member Pix', async () => {
            assertEquals(await pay(chargePaid(await claim(USERS.patron, PIX), cents(PIX))), 'paid')
            let account = await profile(USERS.patron)
            between(daysLeft(account.paid_until), 32.9, 33.1, 'before the first installment')
            // woovi-checkout reads the Patrono clock, which is empty.
            assertEquals(wooviRecurringStartFor(account, PATRON, { requested: true, deferralEnabled: true }), { mode: 'now', append: false })
            const first = firstInstallmentPaid(await claim(USERS.patron, PATRON), 'woovi_first_patron', cents(PATRON))
            assertEquals(await pay(first), 'paid')
            account = await profile(USERS.patron)
            between(daysLeft(account.patron_until), 30.9, 34.1, 'the Patrono clock is one month and the grace')
            between(daysLeft(account.paid_until), 60.9, 64.1, 'member days after the first Patrono installment')
            const paidUntil = account.paid_until
            assertEquals(await pay(first), 'duplicate')
            assertEquals((await profile(USERS.patron)).paid_until, paidUntil, 'a replay adds no day')
          })

          await t.step('a member mandate while Stripe holds the clock open', async () => {
            await stripe(0, true)
            assertEquals(await pay(chargePaid(await claim(USERS.stripe, PIX), cents(PIX))), 'paid')
            let account = await profile(USERS.stripe)
            assertEquals([account.paid, account.paid_until], [true, null])
            // woovi-checkout reads an open clock: no paid period to start after.
            assertEquals(wooviRecurringStartFor(account, MEMBER, { requested: true, deferralEnabled: true }), { mode: 'now', append: false })
            assertEquals(await pay(firstInstallmentPaid(await claim(USERS.stripe, MEMBER), 'woovi_first_member', cents(MEMBER))), 'paid')
            assertEquals((await profile(USERS.stripe)).paid_until, null, 'the clock stays open while Stripe charges')
            await stripe(60, false)
            account = await profile(USERS.stripe)
            assertEquals(account.paid, true)
            between(daysLeft(account.paid_until), 60.9, 64.1, 'member days once Stripe ends')
          })

          // A month is 28 to 31 days, so 20 days and one more month are 47.9 to 51.1 days.
          await t.step('a member card changed to a member mandate', async () => {
            const card = 'sub_first_member'
            await cardAccount(USERS.cardMember, card, 'member', 20)
            assertEquals(wooviRecurringStartFor(await profile(USERS.cardMember), MEMBER, START), NOT_APPENDED)
            const correlation = await claimOver(USERS.cardMember, MEMBER, card)
            const first = firstInstallmentPaid(correlation, 'woovi_card_member', cents(MEMBER))
            assertEquals(await pay(first), 'paid')
            const account = await profile(USERS.cardMember)
            assertEquals([cardRemoved(card), account.asaas_canceled], [true, true], 'the card subscription ended')
            between(daysLeft(account.paid_until), 47.9, 51.1, 'the card days and one month')
            const calls = providers.calls.length
            assertEquals(await pay(first), 'duplicate')
            assertEquals((await profile(USERS.cardMember)).paid_until, account.paid_until, 'a replay adds no day')
            assertEquals(providers.calls.length, calls, 'a replay asks Asaas nothing')
          })

          await t.step('a member card changed to a Patrono mandate', async () => {
            const card = 'sub_first_up'
            await cardAccount(USERS.cardUp, card, 'member', 20)
            const first = firstInstallmentPaid(await claimOver(USERS.cardUp, PATRON, card), 'woovi_card_up', cents(PATRON))
            assertEquals(await pay(first), 'paid')
            const account = await profile(USERS.cardUp)
            assertEquals(cardRemoved(card), true)
            between(daysLeft(account.paid_until), 47.9, 51.1, 'the card days and one member month')
            between(daysLeft(account.patron_until), 30.9, 34.1, 'the Patrono clock is one month and the grace')
          })

          await t.step('a Patrono card changed to a Patrono mandate', async () => {
            const card = 'sub_first_patron'
            await cardAccount(USERS.cardPatron, card, 'patron', 20)
            assertEquals(wooviRecurringStartFor(await profile(USERS.cardPatron), PATRON, START), NOT_APPENDED)
            const first = firstInstallmentPaid(await claimOver(USERS.cardPatron, PATRON, card), 'woovi_card_patron', cents(PATRON))
            assertEquals(await pay(first), 'paid')
            const account = await profile(USERS.cardPatron)
            assertEquals(cardRemoved(card), true)
            between(daysLeft(account.paid_until), 47.9, 51.1, 'the card days and one member month')
            assertEquals(account.patron_until, account.paid_until, 'both clocks end together: the grace is counted once')
          })

          await t.step('a Patrono card under a member mandate keeps charging, and nothing is added', async () => {
            const card = 'sub_first_kept'
            await cardAccount(USERS.cardKept, card, 'patron', 20)
            const first = firstInstallmentPaid(await claimOver(USERS.cardKept, MEMBER, card), 'woovi_card_kept', cents(MEMBER))
            assertEquals(await pay(first), 'paid')
            const account = await profile(USERS.cardKept)
            assertEquals([cardRemoved(card), account.asaas_canceled], [false, false])
            between(daysLeft(account.paid_until), 30.9, 34.1, 'one month from the payment')
            between(daysLeft(account.patron_until), 19.9, 20.1, 'the Patrono clock is the card alone')
          })

          await t.step('Asaas does not answer: what billing recorded says the card ends', async () => {
            const card = 'sub_first_unread'
            await cardAccount(USERS.cardUnread, card, 'member', 20)
            const down = { ...deps, fetchImpl: (() => Promise.resolve(new Response('{}', { status: 500 }))) as typeof fetch }
            const first = firstInstallmentPaid(await claimOver(USERS.cardUnread, MEMBER, card), 'woovi_card_unread', cents(MEMBER))
            assertEquals(await pay(first, down), 'paid')
            const account = await profile(USERS.cardUnread)
            between(daysLeft(account.paid_until), 47.9, 51.1, 'the card days and one month')
            const pending = await tx.unsafe(`select provider_status from public.billing_attempts where provider = 'asaas' and attempt_key = $1`,
              [cardReplacementKey(card)])
            assertEquals(pending[0].provider_status, 'RAIL_STEP_FAILED', 'the removal is retried')
          })

          await t.step('a card the checkout did not name keeps charging, and nothing is added', async () => {
            await cardAccount(USERS.cardOther, 'sub_first_newer', 'member', 20)
            const first = firstInstallmentPaid(await claimOver(USERS.cardOther, MEMBER, 'sub_first_older'), 'woovi_card_other', cents(MEMBER))
            assertEquals(await pay(first), 'paid')
            between(daysLeft((await profile(USERS.cardOther)).paid_until), 30.9, 34.1, 'one month from the payment')
          })

          const appleStore = (expires: number) => ({
            paid: true, paid_until: inDays(20), native_store_platform: 'apple', native_subscription_status: 'active',
            native_subscription_renews: true, native_subscription_expires_at: inDays(expires),
          })
          await t.step('a store subscription that ended holds nothing back', async () => {
            await set(USERS.storeEnded, appleStore(-5))
            assertEquals(wooviRecurringStartFor(await profile(USERS.storeEnded), MEMBER, START).mode, 'deferred', 'the checkout sees the days')
            assertEquals(await pay(firstInstallmentPaid(await claim(USERS.storeEnded, MEMBER), 'woovi_store_ended', cents(MEMBER))), 'paid')
            between(daysLeft((await profile(USERS.storeEnded)).paid_until), 47.9, 51.1, 'the days left and one month')

            await set(USERS.storeEndedUp, appleStore(-5))
            assertEquals(await pay(firstInstallmentPaid(await claim(USERS.storeEndedUp, PATRON), 'woovi_store_ended_up', cents(PATRON))), 'paid')
            const account = await profile(USERS.storeEndedUp)
            between(daysLeft(account.paid_until), 47.9, 51.1, 'the days left and one member month')
            between(daysLeft(account.patron_until), 30.9, 34.1, 'the Patrono clock is one month and the grace')
          })

          await t.step('a store subscription that renews stays as it was', async () => {
            // The claim refuses an account a store still charges, so the store one starts after it.
            const correlation = await claim(USERS.storeActive, PATRON)
            await set(USERS.storeActive, appleStore(20))
            assertEquals(wooviRecurringStartFor(await profile(USERS.storeActive), MEMBER, START), NOT_APPENDED)
            assertEquals(await pay(firstInstallmentPaid(correlation, 'woovi_store_active', cents(PATRON))), 'paid')
            between(daysLeft((await profile(USERS.storeActive)).paid_until), 30.9, 34.1, 'one month from the payment')
          })

          await t.step('an active AbacatePay subscription keeps charging, and nothing is added', async () => {
            for (const [userId, plan] of [[USERS.abacate, MEMBER], [USERS.abacateUp, PATRON]] as const) {
              await set(userId, {
                paid: true, paid_until: inDays(20), abacatepay_subscription_id: `abacate_${userId.slice(-2)}`, abacatepay_canceled: false,
              })
              assertEquals(wooviRecurringStartFor(await profile(userId), plan, START), NOT_APPENDED)
              assertEquals(await pay(firstInstallmentPaid(await claim(userId, plan), `woovi_abacate_${userId.slice(-2)}`, cents(plan))), 'paid')
              between(daysLeft((await profile(userId)).paid_until), 30.9, 34.1, `${plan.key}: one month from the payment`)
            }
          })

          await t.step('a one-off Pix paid between the checkout and the first installment', async () => {
            assertEquals(wooviRecurringStartFor(await profile(USERS.racePix), MEMBER, START), NOT_APPENDED)
            const mandate = await claim(USERS.racePix, MEMBER)
            assertEquals(await pay(chargePaid(await claim(USERS.racePix, PIX), cents(PIX))), 'paid')
            assertEquals(await pay(firstInstallmentPaid(mandate, 'woovi_race_pix', cents(MEMBER))), 'paid')
            between(daysLeft((await profile(USERS.racePix)).paid_until), 60.9, 64.1, 'the Pix month and the first installment')
          })

          await t.step('Stripe ends between the checkout and the first installment', async () => {
            await stripe(0, true, USERS.raceStripe)
            assertEquals(await pay(chargePaid(await claim(USERS.raceStripe, PIX), cents(PIX))), 'paid')
            assertEquals(wooviRecurringStartFor(await profile(USERS.raceStripe), MEMBER, START), NOT_APPENDED)
            const mandate = await claim(USERS.raceStripe, MEMBER)
            await stripe(60, false, USERS.raceStripe)
            between(daysLeft((await profile(USERS.raceStripe)).paid_until), 32.9, 33.1, 'Stripe closes at the saved end')
            assertEquals(await pay(firstInstallmentPaid(mandate, 'woovi_race_stripe', cents(MEMBER))), 'paid')
            between(daysLeft((await profile(USERS.raceStripe)).paid_until), 60.9, 64.1, 'the Pix month and the first installment')
          })

          await t.step('the store rule of the checkout is the one of the database', async () => {
            const store = (platform: string | null, expires: number | null, fields: Row = {}): Row => ({
              paid: true, paid_until: inDays(10), native_store_platform: platform, native_subscription_status: 'active',
              native_subscription_renews: true, native_subscription_expires_at: expires === null ? null : inDays(expires), ...fields,
            })
            const accounts: Row[] = [
              store(null, null), store(null, 10), store('apple', null), store('apple', 10), store('apple', -1),
              store('apple', 10, { native_subscription_status: 'revoked' }), store('apple', 10, { native_subscription_renews: false }),
              store('apple', 10, { native_subscription_status: null }), store('google', 10), store('google', -1),
              store('google', 10, { native_subscription_renews: false }), store('google', 10, { native_subscription_renews: null }),
              store('google', 10, { native_subscription_status: 'revoked' }),
              store('apple', 10, { paid_until: null }), store('apple', 10, { paid: false }), store('google', 10, { paid_until: inDays(-1) }),
            ]
            const renews: unknown[] = []
            for (const account of accounts) {
              await set(USERS.storeActive, account)
              const row = (await tx.unsafe(`select to_jsonb(p) as row, public.membership_store_subscription_renews(p) as renews
                from public.profiles p where id = $1`, [USERS.storeActive]))[0]
              assertEquals(wooviStoreRenews(row.row as Row), row.renews, JSON.stringify(account))
              renews.push(row.renews)
            }
            assertEquals(renews.filter(Boolean).length, 7, 'the list holds both answers')
          })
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
