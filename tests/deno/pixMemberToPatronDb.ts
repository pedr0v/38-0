// A member on Pix Automático subscribes to Patrono on Pix Automático, end to end against the
// db:verify database (0224).
//
// Run by scripts/verify-migrations.mjs right after the migrations, like tests/deno/doubleChargeBillingDb.ts:
//   MP_SETTLEMENT_DB_URL=postgres://...@127.0.0.1:<port>/postgres \
//     deno test --allow-net --allow-env --allow-read --allow-import tests/deno/pixMemberToPatronDb.ts
// Not a Vitest file (no .test.ts suffix): it needs Deno and a database.
//
// 1. The member mandate is a real one: the real claim, the real payment code and the real grant
//    put it on the profile. The rule woovi-checkout asks (`pixMandateTakeoverAllowed`) reads the
//    real table: a Patrono mandate may take its place, nothing else may.
// 2. The first installment of the Patrono mandate is granted by the real SQL, which points the
//    profile at the new mandate (0224), and then the member mandate is cancelled at Woovi. Replays,
//    the next Patrono installment and a member installment Woovi had already charged change neither
//    the profile nor the number of mandates that charge: one.
// 3. Woovi refuses the cancel: the profile still moves, a member installment charged meanwhile does
//    not move it back, and the billing worker cancels the member mandate later.
// 4. The start of #141: with a Patrono clock running the mandate starts after it. Its approval does
//    not take the place of the member mandate (bind_woovi_mandate keeps a running one); its first
//    charge does, and adds its month after the Patrono clock.
// 5. The grant alone: only a Patrono installment that names the mandate on the profile moves it.
//
// Only HTTP is replaced: PostgREST by a small adapter over the same database connection, and Woovi by
// an in-memory fake. Everything runs inside one transaction that is rolled back at the end.
import { assert, assertEquals } from 'jsr:@std/assert@1'
import { connectSettlementSql } from '../../supabase/functions/_shared/mpSettlement/postgres.ts'
import { BR_CHECKOUT_PLANS } from '../../supabase/functions/_shared/brPlans.ts'
import {
  mandateReplacementKey,
  pixMandateTakeoverAllowed,
  type RailDeps,
} from '../../supabase/functions/_shared/membershipRails.ts'
import { retryMandateReplacements } from '../../supabase/functions/_shared/railReplacementRetry.ts'
import { bindDeferredWooviMandate, wooviRecurringStartFor, type WooviPlan } from '../../supabase/functions/_shared/woovi.ts'
import { processWooviPayment } from '../../supabase/functions/_shared/wooviBilling.ts'
import { doubleChargeProviders } from '../double-charge-providers.ts'
import { postgrestOver, type Row, type Tx } from './postgrestOver.ts'

const url = Deno.env.get('MP_SETTLEMENT_DB_URL')
const ROLLBACK = new Error('pix-member-to-patron-rollback')
const DAY_MS = 86_400_000

const USERS = {
  up: '00000000-0000-4000-8000-000000022401',
  refused: '00000000-0000-4000-8000-000000022402',
  deferred: '00000000-0000-4000-8000-000000022403',
  guard: '00000000-0000-4000-8000-000000022404',
}

const MEMBER = BR_CHECKOUT_PLANS['pix-recurring'] as WooviPlan
const PATRON = BR_CHECKOUT_PLANS['patron-pix-recurring'] as WooviPlan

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

const at = (iso: unknown) => Date.parse(String(iso))
const daysAfter = (later: unknown, earlier: unknown) => (at(later) - at(earlier)) / DAY_MS

Deno.test({
  name: 'Pix Automático: a Patrono mandate takes the place of the member mandate, and only one charges',
  ignore: !url,
  sanitizeOps: false,
  sanitizeResources: false,
  async fn() {
    const sql = connectSettlementSql(url!, 1) as unknown as { begin: <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>; end: () => Promise<void> }
    try {
      await sql.begin(async (tx) => {
        await tx.unsafe(`select set_config('request.jwt.claims', '{"role":"service_role"}', true)`)
        await tx.unsafe(`insert into auth.users (id, email) select id::uuid, 'pmp-e2e-' || n || '@example.invalid'
          from unnest($1::text[]) with ordinality as u(id, n)`, [Object.values(USERS)])
        await tx.unsafe(`insert into public.profiles (id, paid, paid_until, patron_until, woovi_subscription_id, woovi_canceled)
          select id::uuid, false, null, null, null, false from unnest($1::text[]) as u(id)
          on conflict (id) do update set paid = false, paid_until = null, patron_until = null,
            woovi_subscription_id = null, woovi_canceled = false`, [Object.values(USERS)])

        const db = postgrestOver(tx)
        const providers = doubleChargeProviders()
        const deps: RailDeps = { wooviAppId: 'woovi-test-app', fetchImpl: providers.fetchImpl }
        const writes = () => providers.calls.filter((call) => !call.startsWith('GET')).length
        /** The mandates of one account that Woovi would still charge. */
        const charging = (...mandates: string[]) => mandates.filter((id) => (providers.mandates.get(id) ?? 'ACTIVE') === 'ACTIVE')
        const quiet = { log: console.log, warn: console.warn, error: console.error }
        console.log = console.warn = console.error = () => {}
        try {
          /**
           * The real claim of a Pix Automático plan, then what woovi-checkout writes on it: the mandate
           * Woovi created and the context (the rail it takes the place of, the start). The payment
           * code reads both from the row.
           */
          const subscribe = async (userId: string, plan: WooviPlan, name: string, mandate: string, context: Row | null = null) => {
            const correlation = `${userId}:${name}`
            const claim = await db.rpc('claim_woovi_checkout_attempt', {
              p_attempt_key: `attempt:${correlation}`, p_user_id: userId, p_email: 'pmp@example.invalid',
              p_correlation_id: correlation, p_plan: plan.key, p_amount: plan.amount,
            })
            assertEquals(claim.error, null)
            assertEquals([(claim.data as Row).claimed, Number((claim.data as Row).amount)], [true, plan.amount])
            const named = await db.from('billing_attempts')
              .update({ subscription_id: mandate, ...(context ? { context } : {}) })
              .eq('provider', 'woovi').eq('attempt_key', `attempt:${correlation}`).eq('user_id', userId)
              .in('status', ['started', 'error'])
            assertEquals(named.error, null)
            providers.mandates.set(mandate, 'ACTIVE')
            const pay = (number = 1) => processWooviPayment(db, installmentPaid(correlation, mandate, Math.round(plan.amount * 100), number), { railDeps: deps })
            return { correlation, pay }
          }

          // ─── 1 and 2. A member on Pix Automático subscribes to Patrono on it ───
          const member = await subscribe(USERS.up, MEMBER, 'member', 'woovi_pmp_member')
          assertEquals([(await member.pay()).state, (await member.pay()).state], ['paid', 'duplicate'])
          let account = await profile(tx, USERS.up)
          assertEquals([account.paid, account.woovi_subscription_id, account.woovi_canceled, account.patron_until], [true, 'woovi_pmp_member', false, null])

          // What woovi-checkout asks before it opens a second mandate, read from the real rows.
          assertEquals(await pixMandateTakeoverAllowed(db, { userId: USERS.up, mandate: 'woovi_pmp_member', plan: PATRON }), true)
          assertEquals(await pixMandateTakeoverAllowed(db, { userId: USERS.up, mandate: 'woovi_pmp_member', plan: MEMBER }), false)
          // Rows of another account never tell what this one's mandate bills.
          assertEquals(await pixMandateTakeoverAllowed(db, { userId: USERS.guard, mandate: 'woovi_pmp_member', plan: PATRON }), false)

          const memberBefore = account
          const patron = await subscribe(USERS.up, PATRON, 'patron', 'woovi_pmp_patron', { replaces: { woovi: 'woovi_pmp_member' } })
          const beforePatron = writes()
          const first = await patron.pay()
          assertEquals([first.state, first.tier], ['paid', 'patron'])
          account = await profile(tx, USERS.up)
          // The real grant pointed the profile at the Patrono mandate; then Woovi cancelled the member one.
          assertEquals([account.woovi_subscription_id, account.woovi_canceled], ['woovi_pmp_patron', false])
          assert(daysAfter(account.patron_until, new Date().toISOString()) > 30, `the installment bought its Patrono month (${account.patron_until})`)
          // The Patrono month is a member month too, and it goes after the member days already paid.
          const memberGained = daysAfter(account.paid_until, memberBefore.paid_until)
          assert(memberGained >= 28 && memberGained <= 31, `the installment adds its member month (+${memberGained} days)`)
          assertEquals(writes(), beforePatron + 1, 'one write: the cancel at Woovi')
          assert(providers.calls.includes('PUT /api/v1/subscriptions/woovi_pmp_member/cancel'))
          assertEquals(charging('woovi_pmp_member', 'woovi_pmp_patron'), ['woovi_pmp_patron'], 'one mandate charges')
          const step = await attempt(tx, 'woovi', mandateReplacementKey('woovi_pmp_member'))
          assertEquals([step?.user_id, step?.status, step?.provider_status, step?.event_type, step?.error],
            [USERS.up, 'ignored', 'RAIL_STEP_DONE', 'MANDATE_REPLACED', null])
          assertEquals(step?.context, { removed: 'woovi_pmp_member', replacedBy: 'woovi_pmp_patron', plan: 'patron-pix-recurring' })
          assertEquals([step?.subscription_id, step?.payment_id, step?.amount, step?.plan], [null, null, null, null])
          assertEquals((await attempt(tx, 'woovi', 'subscription:woovi_pmp_member:cancel'))?.event_type, 'CANCEL_REPLACED')
          // One payment in the ledger for the Patrono installment: the step and the cancel are none.
          const ledger = await tx.unsafe(`select count(*)::int as n from public.billing_payments
            where user_id = $1::uuid and payment_key in ('payment:inst_woovi_pmp_patron_1', $2, 'subscription:woovi_pmp_member:cancel')`,
            [USERS.up, mandateReplacementKey('woovi_pmp_member')])
          assertEquals(ledger[0].n, 1)
          // The account is a Patron on Pix Automático now: a second Patrono mandate is refused.
          assertEquals(await pixMandateTakeoverAllowed(db, { userId: USERS.up, mandate: 'woovi_pmp_patron', plan: PATRON }), false)

          // A replay of the installment and the next Patrono installment: Woovi is asked nothing more.
          const afterCancel = providers.calls.length
          const clocks = [account.paid_until, account.patron_until]
          assertEquals((await patron.pay()).state, 'duplicate')
          account = await profile(tx, USERS.up)
          assertEquals([account.paid_until, account.patron_until], clocks, 'a replay adds no day')
          assertEquals((await patron.pay(2)).state, 'paid')
          assertEquals(providers.calls.length, afterCancel)
          account = await profile(tx, USERS.up)
          assertEquals([account.woovi_subscription_id, account.woovi_canceled], ['woovi_pmp_patron', false])
          assert(daysAfter(account.patron_until, clocks[1]) > 27, 'the renewal adds its Patrono month')

          // A member installment Woovi charged before the cancel arrives late: its days count, and
          // the profile stays on the Patrono mandate.
          assertEquals((await member.pay(2)).state, 'paid')
          account = await profile(tx, USERS.up)
          assertEquals([account.woovi_subscription_id, account.woovi_canceled], ['woovi_pmp_patron', false])
          assertEquals(providers.calls.length, afterCancel)

          // ─── 3. Woovi refuses the cancel ───
          const refusedMember = await subscribe(USERS.refused, MEMBER, 'member', 'woovi_pmp_refused_member')
          assertEquals((await refusedMember.pay()).state, 'paid')
          const refusedPatron = await subscribe(USERS.refused, PATRON, 'patron', 'woovi_pmp_refused_patron',
            { replaces: { woovi: 'woovi_pmp_refused_member' } })
          providers.quirks.mandateCancelRefused = true
          assertEquals((await refusedPatron.pay()).state, 'paid')
          account = await profile(tx, USERS.refused)
          assertEquals([account.woovi_subscription_id, account.woovi_canceled], ['woovi_pmp_refused_patron', false], 'the profile does not wait for Woovi')
          let pending = await attempt(tx, 'woovi', mandateReplacementKey('woovi_pmp_refused_member'))
          assertEquals([pending?.status, pending?.provider_status, pending?.error],
            ['error', 'RAIL_STEP_FAILED', 'woovi-api-error (HTTP 500): Erro interno'])
          // The member mandate charges once more meanwhile: the profile is not moved back to it.
          assertEquals((await refusedMember.pay(2)).state, 'paid')
          account = await profile(tx, USERS.refused)
          assertEquals([account.woovi_subscription_id, account.woovi_canceled], ['woovi_pmp_refused_patron', false])
          providers.quirks.mandateCancelRefused = false
          const grants = async () => (await tx.unsafe(
            'select count(*)::int as n from public.billing_webhook_events where user_id = $1::uuid', [USERS.refused]))[0].n
          const grantsBefore = await grants()
          assertEquals(await retryMandateReplacements(db, deps, { now: Date.now() + 6 * 60_000 }), { ran: 1, removed: 1, left: 0 })
          assertEquals(charging('woovi_pmp_refused_member', 'woovi_pmp_refused_patron'), ['woovi_pmp_refused_patron'], 'one mandate charges')
          assertEquals(await grants(), grantsBefore, 'the retry grants nothing')
          account = await profile(tx, USERS.refused)
          // The cancel flag is about the member mandate: the Patrono one on the profile still renews.
          assertEquals([account.woovi_subscription_id, account.woovi_canceled], ['woovi_pmp_refused_patron', false])
          pending = await attempt(tx, 'woovi', mandateReplacementKey('woovi_pmp_refused_member'))
          assertEquals([pending?.status, pending?.provider_status, pending?.error], ['ignored', 'RAIL_STEP_DONE', null])
          assertEquals(await retryMandateReplacements(db, deps, { now: Date.now() + DAY_MS }), { ran: 0, removed: 0, left: 0 })

          // ─── 4. The start after a Patrono clock that runs (#141) ───
          const deferredMember = await subscribe(USERS.deferred, MEMBER, 'member', 'woovi_pmp_deferred_member')
          assertEquals((await deferredMember.pay()).state, 'paid')
          // Twenty days of Patrono the account had from elsewhere (a prize, a one-off Pix).
          await tx.unsafe(`update public.profiles set patron_until = now() + interval '20 days',
            paid_until = greatest(paid_until, now() + interval '20 days') where id = $1::uuid`, [USERS.deferred])
          account = await profile(tx, USERS.deferred)
          const start = wooviRecurringStartFor(account, PATRON, { requested: true, deferralEnabled: true })
          assertEquals(start.mode, 'deferred')
          const deferredContext = { replaces: { woovi: 'woovi_pmp_deferred_member' }, recurringStart: start }
          const deferredPatron = await subscribe(USERS.deferred, PATRON, 'patron', 'woovi_pmp_deferred_patron', deferredContext)
          // The bank app authorizes it: no payment, and the member mandate keeps its place for now.
          const claimRow = await attempt(tx, 'woovi', `attempt:${deferredPatron.correlation}`)
          assertEquals(claimRow?.context, deferredContext)
          assertEquals(await bindDeferredWooviMandate(db, {
            attempt: claimRow, subscriptionId: 'woovi_pmp_deferred_patron', mandateStatus: 'APPROVED',
          }), 'kept')
          const beforeCharge = await profile(tx, USERS.deferred)
          assertEquals([beforeCharge.woovi_subscription_id, beforeCharge.woovi_canceled], ['woovi_pmp_deferred_member', false])
          assertEquals(providers.mandates.get('woovi_pmp_deferred_member'), 'ACTIVE')
          // Its first charge, on the day the Patrono clock ends: a month after that clock, and the
          // member mandate is cancelled.
          assertEquals((await deferredPatron.pay()).state, 'paid')
          account = await profile(tx, USERS.deferred)
          assertEquals([account.woovi_subscription_id, account.woovi_canceled], ['woovi_pmp_deferred_patron', false])
          const patronGained = daysAfter(account.patron_until, beforeCharge.patron_until)
          assert(patronGained >= 28 && patronGained <= 31, `the month goes after the running Patrono clock (+${patronGained} days)`)
          const deferredGained = daysAfter(account.paid_until, beforeCharge.paid_until)
          assert(deferredGained >= 28 && deferredGained <= 31, `the month goes after the running member clock too (+${deferredGained} days)`)
          assertEquals(charging('woovi_pmp_deferred_member', 'woovi_pmp_deferred_patron'), ['woovi_pmp_deferred_patron'], 'one mandate charges')
          assertEquals((await attempt(tx, 'woovi', mandateReplacementKey('woovi_pmp_deferred_member')))?.provider_status, 'RAIL_STEP_DONE')

          // ─── 5. The grant alone ───
          await tx.unsafe(`update public.profiles set paid = true, paid_until = now() + interval '10 days',
            woovi_subscription_id = 'woovi_pmp_guard', woovi_canceled = false where id = $1::uuid`, [USERS.guard])
          const grant = async (key: string, tier: 'member' | 'patron', patch: Row) => {
            const { data, error } = await db.rpc('grant_billing_entitlement', {
              p_provider: 'woovi', p_grant_key: key, p_event_id: key, p_event_type: 'PIX_AUTOMATIC_COBR_COMPLETED',
              p_user_id: USERS.guard, p_access_seconds: 33 * 86_400, p_renews_at: null,
              p_profile_patch: { woovi_canceled: 'false', ...patch }, p_tier: tier, p_lifetime: false,
            })
            assertEquals(error, null)
            const row = await profile(tx, USERS.guard)
            return [data, row.woovi_subscription_id, row.woovi_canceled]
          }
          // A member installment never moves the profile off a running mandate, whatever it names.
          assertEquals(await grant('guard:member', 'member', { woovi_subscription_id: 'woovi_pmp_guard_2', _woovi_replaces: 'woovi_pmp_guard' }),
            [true, 'woovi_pmp_guard', false])
          // A Patrono installment that names another mandate, or none, leaves the running one too.
          assertEquals(await grant('guard:other', 'patron', { woovi_subscription_id: 'woovi_pmp_guard_3', _woovi_replaces: 'woovi_pmp_elsewhere' }),
            [true, 'woovi_pmp_guard', false])
          assertEquals(await grant('guard:none', 'patron', { woovi_subscription_id: 'woovi_pmp_guard_4' }), [true, 'woovi_pmp_guard', false])
          // The one that names the mandate on the profile takes its place, once.
          assertEquals(await grant('guard:takes', 'patron', { woovi_subscription_id: 'woovi_pmp_guard_5', _woovi_replaces: 'woovi_pmp_guard' }),
            [true, 'woovi_pmp_guard_5', false])
          assertEquals(await grant('guard:takes', 'patron', { woovi_subscription_id: 'woovi_pmp_guard_6', _woovi_replaces: 'woovi_pmp_guard_5' }),
            [false, 'woovi_pmp_guard_5', false])
          // And never the mandate a Patrono installment took the place of: it names one that is gone.
          assertEquals(await grant('guard:back', 'patron', { woovi_subscription_id: 'woovi_pmp_guard', _woovi_replaces: 'woovi_pmp_guard' }),
            [true, 'woovi_pmp_guard_5', false])
          // An installment of a mandate its checkout had ended is access, but never a running mandate:
          // it leaves the one on the profile, and on an empty profile the next one paid takes its place.
          const ended = { woovi_subscription_id: 'woovi_pmp_guard_ended', woovi_canceled: 'true' }
          assertEquals(await grant('guard:ended-late', 'member', ended), [true, 'woovi_pmp_guard_5', false])
          await tx.unsafe('update public.profiles set woovi_subscription_id = null where id = $1::uuid', [USERS.guard])
          assertEquals(await grant('guard:ended', 'member', ended), [true, 'woovi_pmp_guard_ended', true])
          assertEquals(await grant('guard:next', 'patron', { woovi_subscription_id: 'woovi_pmp_guard_next' }), [true, 'woovi_pmp_guard_next', false])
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
