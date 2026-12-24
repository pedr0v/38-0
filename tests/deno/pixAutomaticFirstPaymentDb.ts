// The first installment of a Pix Automático mandate on an account with member days still to run, end
// to end against the db:verify database (0275).
//
// Run by scripts/verify-migrations.mjs right after the migrations, like tests/deno/pixMemberToPatronDb.ts:
//   MP_SETTLEMENT_DB_URL=postgres://...@127.0.0.1:<port>/postgres \
//     deno test --allow-net --allow-env --allow-read --allow-import tests/deno/pixAutomaticFirstPaymentDb.ts
// Not a Vitest file (no .test.ts suffix): it needs Deno and a database.
//
// 1. A member with a one-off Pix month subscribes to Patrono on Pix Automático.
// 2. A member whose clock Stripe holds open, with a Pix month saved (0273), subscribes on Pix
//    Automático, and then Stripe ends.
//
// In both the start rule of woovi-checkout does not see those days, the real claim charges the full
// price with no credit for them, and the days must all be there after the first installment. The claim,
// the payment code and the grant are the real ones. Only PostgREST is replaced, by a small adapter over
// the same connection. Everything runs inside one transaction that is rolled back at the end.
import { assert, assertEquals } from 'jsr:@std/assert@1'
import { connectSettlementSql } from '../../supabase/functions/_shared/mpSettlement/postgres.ts'
import { BR_CHECKOUT_PLANS } from '../../supabase/functions/_shared/brPlans.ts'
import type { RailDeps } from '../../supabase/functions/_shared/membershipRails.ts'
import { wooviRecurringStartFor, type WooviPlan } from '../../supabase/functions/_shared/woovi.ts'
import { processWooviPayment } from '../../supabase/functions/_shared/wooviBilling.ts'
import { doubleChargeProviders } from '../double-charge-providers.ts'
import { postgrestOver, type Row, type Tx } from './postgrestOver.ts'

const url = Deno.env.get('MP_SETTLEMENT_DB_URL')
const ROLLBACK = new Error('pix-automatic-first-payment-rollback')
const DAY_MS = 86_400_000

const USERS = {
  patron: '00000000-0000-4000-8000-000000027531',
  stripe: '00000000-0000-4000-8000-000000027532',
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
        const deps: RailDeps = { wooviAppId: 'woovi-test-app', fetchImpl: doubleChargeProviders().fetchImpl }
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
        const pay = async (payload: Row) => (await processWooviPayment(db, payload, { railDeps: deps })).state
        const stripe = async (second: number, paid: boolean) => {
          const { error } = await db.rpc('grant_billing_entitlement', {
            p_provider: 'stripe', p_grant_key: `evt_first_payment_${second}`, p_event_id: `evt_first_payment_${second}`,
            p_event_type: 'customer.subscription.updated', p_user_id: USERS.stripe, p_access_seconds: 0, p_renews_at: null,
            p_profile_patch: {
              _stripe_event_created_at: Math.floor(Date.now() / 1000) + second, _membership_paid: paid,
              stripe_customer_id: 'cus_first_payment',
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
