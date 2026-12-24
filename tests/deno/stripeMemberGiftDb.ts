// A gift paid by Pix for someone whose member clock Stripe holds open, end to end against the
// db:verify database (0276).
//
// Run by scripts/verify-migrations.mjs right after the migrations, like tests/deno/pixAutomaticFirstPaymentDb.ts:
//   MP_SETTLEMENT_DB_URL=postgres://...@127.0.0.1:<port>/postgres \
//     deno test --allow-net --allow-env --allow-read --allow-import tests/deno/stripeMemberGiftDb.ts
// Not a Vitest file (no .test.ts suffix): it needs Deno and a database.
//
// 1. Stripe cancels after the gift: the access goes on to the end of its days.
// 2. The subscription was already over when the gift was paid, and stripe-webhook takes the checkout
//    back: the access ends with the gift, and is not left open.
//
// The claim, the payment code and the grant are the real ones; the two events of Stripe go straight
// to the grant. Only PostgREST is replaced, by a small adapter over the same connection. Everything
// runs inside one transaction that is rolled back at the end.
import { assert, assertEquals } from 'jsr:@std/assert@1'
import { connectSettlementSql } from '../../supabase/functions/_shared/mpSettlement/postgres.ts'
import { BR_CHECKOUT_PLANS } from '../../supabase/functions/_shared/brPlans.ts'
import type { RailDeps } from '../../supabase/functions/_shared/membershipRails.ts'
import { processWooviPayment } from '../../supabase/functions/_shared/wooviBilling.ts'
import { doubleChargeProviders } from '../double-charge-providers.ts'
import { postgrestOver, type Row, type Tx } from './postgrestOver.ts'

const url = Deno.env.get('MP_SETTLEMENT_DB_URL')
const ROLLBACK = new Error('stripe-member-gift-rollback')
const DAY_MS = 86_400_000

const PAYER = '00000000-0000-4000-8000-000000027631'
const CASES = [
  { user: '00000000-0000-4000-8000-000000027632', plan: 'gift-pix', ended: false },
  { user: '00000000-0000-4000-8000-000000027633', plan: 'gift-patron-pix', ended: false },
  { user: '00000000-0000-4000-8000-000000027634', plan: 'gift-pix', ended: true },
  { user: '00000000-0000-4000-8000-000000027635', plan: 'gift-patron-pix', ended: true },
] as const

/** What names the billing of an account: a gift writes none of it. */
const identifiers = (account: Row) =>
  Object.fromEntries(Object.entries(account).filter(([column]) => /^(stripe|woovi|asaas|abacatepay|native)_/.test(column)))

Deno.test({
  name: 'A gift paid by Pix for a Stripe member lasts to the end of its days, and no longer',
  ignore: !url,
  sanitizeOps: false,
  sanitizeResources: false,
  async fn(t) {
    const sql = connectSettlementSql(url!, 1) as unknown as { begin: <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>; end: () => Promise<void> }
    try {
      await sql.begin(async (tx) => {
        const users = [PAYER, ...CASES.map(({ user }) => user)]
        await tx.unsafe(`select set_config('request.jwt.claims', '{"role":"service_role"}', true)`)
        await tx.unsafe(`insert into auth.users (id, email) select id::uuid, 'stripe-gift-' || n || '@example.invalid'
          from unnest($1::text[]) with ordinality as u(id, n)`, [users])
        await tx.unsafe(`insert into public.profiles (id, paid) select id::uuid, false from unnest($1::text[]) as u(id)
          on conflict (id) do nothing`, [users])

        const db = postgrestOver(tx)
        const deps: RailDeps = { wooviAppId: 'woovi-test-app', fetchImpl: doubleChargeProviders().fetchImpl }
        const profile = async (id: string) =>
          (await tx.unsafe('select to_jsonb(p) as row from public.profiles p where id = $1', [id]))[0].row as Row
        const stripe = async (user: string, key: string, created: number, patch: Row) => {
          const { error } = await db.rpc('grant_billing_entitlement', {
            p_provider: 'stripe', p_grant_key: `evt_gift_${user}_${key}`, p_event_id: `evt_gift_${user}_${key}`,
            p_event_type: 'customer.subscription.updated', p_user_id: user, p_access_seconds: 0, p_renews_at: null,
            p_profile_patch: { _stripe_event_created_at: created, ...patch }, p_tier: 'member', p_lifetime: false,
          })
          assertEquals(error, null)
        }
        const quiet = { log: console.log, warn: console.warn, error: console.error }
        console.log = console.warn = console.error = () => {}
        try {
          for (const { user, plan: key, ended } of CASES) {
            await t.step(`${key}, ${ended ? 'the subscription already over' : 'then Stripe cancels'}`, async () => {
              const plan = BR_CHECKOUT_PLANS[key]
              const opened = Math.floor(Date.now() / 1000)
              await stripe(user, 'open', opened, { _membership_paid: true, stripe_customer_id: `cus_gift_${user.slice(-4)}` })
              const before = await profile(user)
              assertEquals([before.paid, before.paid_until], [true, null])

              const correlation = `gift:${user}`
              const { data, error } = await db.rpc('claim_woovi_checkout_attempt', {
                p_attempt_key: `attempt:${correlation}`, p_user_id: PAYER, p_email: 'stripe-gift-1@example.invalid',
                p_correlation_id: correlation, p_plan: plan.key, p_amount: plan.amount, p_recipient: before.user_key,
              })
              assertEquals(error, null)
              assertEquals((data as Row).claimed, true)
              const payment = {
                event: 'OPENPIX:CHARGE_COMPLETED',
                charge: {
                  status: 'COMPLETED', value: Math.round(plan.amount * 100), correlationID: correlation,
                  globalID: `charge_${correlation}`, paidAt: new Date().toISOString(),
                },
              }
              assertEquals((await processWooviPayment(db, payment, { railDeps: deps })).state, 'paid')
              assertEquals((await processWooviPayment(db, payment, { railDeps: deps })).state, 'duplicate')
              const gifted = await profile(user)
              assertEquals([gifted.paid, gifted.paid_until], [true, null], 'the clock stays open while Stripe charges')
              assertEquals(identifiers(gifted), identifiers(before), 'the recipient keeps their own billing')

              if (ended) await stripe(user, 'open:ended', opened, { _membership_paid: false, _stripe_unless_renewing: true })
              else await stripe(user, 'deleted', opened + 60, { _membership_paid: false })
              const account = await profile(user)
              const days = (Date.parse(String(account.paid_until)) - Date.now()) / DAY_MS
              assert(account.paid === true && days > 32.9 && days < 33.1,
                `the access ends with the gift (paid ${account.paid}, paid_until ${account.paid_until})`)
              if (plan.tier === 'patron') assertEquals(account.patron_until, gifted.patron_until, 'the Patrono clock stays')
              else assertEquals(account.patron_until, null)
            })
          }
          const payer = await profile(PAYER)
          assertEquals([payer.paid, payer.paid_until, payer.woovi_charge_id], [false, null, null], 'the payer gets nothing')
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
