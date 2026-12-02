// End-to-end check of Pix Automático (Woovi) renewals against the db:verify database.
//
// Run by scripts/verify-migrations.mjs right after the migrations, like tests/deno/blackFridayBillingDb.ts:
//   MP_SETTLEMENT_DB_URL=postgres://...@127.0.0.1:<port>/postgres \
//     deno test --allow-net --allow-env --allow-read --allow-import tests/deno/wooviRenewalDb.ts
// Not a Vitest file (no .test.ts suffix): it needs Deno and a database.
//
// The real webhook code (processWooviPayment) and the real grant SQL run together, so this covers
// the seam where the renewal bug lived: the TypeScript read the period from the installment's
// `createdAt`, which Woovi stamps inside the month already paid (installment 2 is created with the
// subscription, every later one when the previous is paid), and the SQL kept the larger of the two
// clocks, so a renewal recomputed the period that was already paid and moved nothing. The payloads
// below have the documented shape with the createdAt production recorded (installment 2 about 50 ms
// after installment 1). Everything runs inside one transaction that is rolled back at the end.
import { assert, assertEquals } from 'jsr:@std/assert@1'
import postgres from 'https://deno.land/x/postgresjs@v3.4.7/mod.js'
import { connectSettlementSql } from '../../supabase/functions/_shared/mpSettlement/postgres.ts'
import { wooviRecurringPeriod } from '../../supabase/functions/_shared/woovi.ts'
import { processWooviPayment, repairWooviRenewalGaps } from '../../supabase/functions/_shared/wooviBilling.ts'
import { postgrestOver, type Row, type Tx } from './postgrestOver.ts'

const url = Deno.env.get('MP_SETTLEMENT_DB_URL')
const ROLLBACK = new Error('woovi-renewal-e2e-rollback')
const HOUR_MS = 3_600_000
const DAY_MS = 24 * HOUR_MS
const GRACE_MS = 3 * DAY_MS

const USERS = {
  monthly: '00000000-0000-4000-8000-000000018201',
  due: '00000000-0000-4000-8000-000000018208',
  gift: '00000000-0000-4000-8000-000000018202',
  lapsed: '00000000-0000-4000-8000-000000018203',
  patron: '00000000-0000-4000-8000-000000018204',
  stuck: '00000000-0000-4000-8000-000000018205',
  fixed: '00000000-0000-4000-8000-000000018206',
  revoked: '00000000-0000-4000-8000-000000018207',
  late: '00000000-0000-4000-8000-000000018209',
  deferred: '00000000-0000-4000-8000-000000018210',
  appended: '00000000-0000-4000-8000-000000018211',
  restarted: '00000000-0000-4000-8000-000000018212',
}

/** One calendar month later, in UTC, clamped to the end of a shorter month (as Woovi bills). */
function addMonth(time: number): number {
  return Date.parse(wooviRecurringPeriod(new Date(time).toISOString()).renewsAt)
}

/** The PIX_AUTOMATIC_COBR_COMPLETED body Woovi posts for installment `n` (documented shape). */
function installment(
  n: number,
  globalID: string,
  correlationID: string,
  subscription: string,
  createdAt: number,
  dueAt: number,
  value = 1000,
): Row {
  const due = new Date(dueAt).toISOString()
  return {
    event: 'PIX_AUTOMATIC_COBR_COMPLETED',
    dateGenerateCharge: due,
    expiration: 259200,
    installmentNumber: n,
    value,
    status: 'COMPLETED',
    createdAt: new Date(createdAt).toISOString(),
    cobr: {
      identifierId: `cobr_${globalID}`,
      recurrencyId: 'RN_e2e_renewal',
      status: 'COMPLETED',
      endToEndId: `E2E_${globalID}`,
      tries: [{ tryStatus: 'PAID', value, finalityPurpose: 'AGND', requestedExecutionDate: due }],
      value,
      createdAt: new Date(Math.max(createdAt, dueAt - 4 * DAY_MS)).toISOString(),
    },
    correlationID,
    paymentSubscriptionGlobalID: subscription,
    globalID,
  }
}

async function profile(tx: Tx, id: string): Promise<Row> {
  const rows = await tx.unsafe('select to_jsonb(p) as row from public.profiles p where id = $1', [id])
  return rows[0].row as Row
}

const ms = (iso: unknown) => Date.parse(String(iso))
const near = (actual: number, expected: number, slackMs = 60_000) => Math.abs(actual - expected) <= slackMs

/**
 * Where a renewal charged at `dueAt` and paid now ends (0182): the larger of a month and the grace
 * from the payment (the floor the webhook asks for) and a month after the charge date with the
 * grace (the running clock minus its grace). With the charge an hour before the payment the two
 * are the same instant, except in the first hour of a day whose month runs past the next one's end
 * (29-31/01, 31/03, ...): a month after 30/01 23:00 is 28/02 23:00, after 31/01 00:00 it is 28/02 00:00.
 */
const renewedFrom = (dueAt: number) => Math.max(addMonth(Date.now()), addMonth(dueAt)) + GRACE_MS

/** A Pix Automático checkout as woovi-checkout leaves it, for the webhook to find. */
async function subscribe(tx: Tx, userId: string, plan: 'pix-recurring' | 'patron-pix-recurring') {
  const correlation = `${userId}:renewal-e2e`
  const subscription = `sub_${userId.slice(-4)}`
  await tx.unsafe(`insert into public.billing_attempts (provider, attempt_key, user_id, email, checkout_id,
      subscription_id, plan, status, amount, currency, tier)
    values ('woovi', $1, $2::uuid, 'renewal-e2e@example.invalid', $3, $4, $5, 'started', $6, 'BRL', $7)`,
  [`attempt:${correlation}`, userId, correlation, subscription, plan,
    plan === 'pix-recurring' ? 10 : 30, plan === 'pix-recurring' ? 'member' : 'patron'])
  return { correlation, subscription, cents: plan === 'pix-recurring' ? 1000 : 3000 }
}

Deno.test({
  name: 'Woovi Pix Automático: every paid renewal adds a month, against the database',
  ignore: !url,
  sanitizeOps: false,
  sanitizeResources: false,
  async fn() {
    const sql = connectSettlementSql(url!, 1) as unknown as { begin: <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>; end: () => Promise<void> }
    try {
      await sql.begin(async (tx) => {
        await tx.unsafe(`select set_config('request.jwt.claims', '{"role":"service_role"}', true)`)
        await tx.unsafe(`insert into auth.users (id, email) select id::uuid, 'renewal-e2e-' || n || '@example.invalid'
          from unnest($1::text[]) with ordinality as u(id, n)`, [Object.values(USERS)])
        const db = postgrestOver(tx)
        const quiet = { log: console.log, warn: console.warn, error: console.error }
        console.log = console.warn = console.error = () => {}
        try {
          // A. The production case. Installment 1 was paid 20 days ago and Woovi created installment
          // 2 56 ms after it, so installment 2's createdAt points at the month already paid. The
          // first grant anchors the period to that payment, as before.
          const monthly = await subscribe(tx, USERS.monthly, 'pix-recurring')
          const firstPaidAt = Date.now() - 20 * DAY_MS
          const first = installment(1, 'inst_monthly_1', monthly.correlation, monthly.subscription, firstPaidAt, firstPaidAt)
          assertEquals((await processWooviPayment(db, first)).state, 'paid')
          const firstEnd = ms((await profile(tx, USERS.monthly)).paid_until)
          assertEquals(firstEnd, addMonth(firstPaidAt) + GRACE_MS)

          // Installment 2 is paid: one more month on top of the running one. Before the fix the
          // access moved by the 56 ms between the two createdAt values.
          const second = installment(2, 'inst_monthly_2', monthly.correlation, monthly.subscription, firstPaidAt + 56,
            addMonth(firstPaidAt))
          assertEquals((await processWooviPayment(db, second)).state, 'paid')
          const afterSecond = await profile(tx, USERS.monthly)
          const gained = (ms(afterSecond.paid_until) - firstEnd) / DAY_MS
          assert(gained >= 27.9, `installment 2 must add a month to the access (+${gained.toFixed(4)} days)`)
          assertEquals(ms(afterSecond.paid_until), addMonth(firstEnd - GRACE_MS) + GRACE_MS)
          assertEquals(afterSecond.paid, true)

          // The same webhook again, and the reconcile's replay of installment 1: nothing moves.
          assertEquals((await processWooviPayment(db, second)).state, 'duplicate')
          assertEquals((await processWooviPayment(db, first)).state, 'duplicate')
          assertEquals((await profile(tx, USERS.monthly)).paid_until, afterSecond.paid_until)

          // Installment 3, created when installment 2 was paid: another month on top.
          const third = installment(3, 'inst_monthly_3', monthly.correlation, monthly.subscription, Date.now(),
            addMonth(addMonth(firstPaidAt)))
          assertEquals((await processWooviPayment(db, third)).state, 'paid')
          const afterThird = await profile(tx, USERS.monthly)
          assertEquals(ms(afterThird.paid_until), addMonth(ms(afterSecond.paid_until) - GRACE_MS) + GRACE_MS)

          // On the due date: the charge lands an hour after it was due, three days before the access
          // ends. The new month runs from the payment, with the grace, and the next charge is a month
          // away.
          const due = await subscribe(tx, USERS.due, 'pix-recurring')
          const dueAt = Date.now() - HOUR_MS
          const previousPaidAt = ms((await tx.unsafe(
            `select (((now() - interval '1 hour') at time zone 'UTC' - interval '1 month') at time zone 'UTC')::text as t`,
          ))[0].t)
          await tx.unsafe(`insert into public.profiles (id, paid, paid_until, renews_at) values ($1::uuid, true, $2::timestamptz, $3::timestamptz)
            on conflict (id) do update set paid = excluded.paid, paid_until = excluded.paid_until, renews_at = excluded.renews_at`,
          [USERS.due, new Date(dueAt + GRACE_MS).toISOString(), new Date(dueAt).toISOString()])
          assertEquals((await processWooviPayment(db, installment(2, 'inst_due_2', due.correlation, due.subscription,
            previousPaidAt + 52, dueAt))).state, 'paid')
          const afterDue = await profile(tx, USERS.due)
          const dueGained = (ms(afterDue.paid_until) - (dueAt + GRACE_MS)) / DAY_MS
          assert(dueGained >= 27.9, `the renewal on its due date must add a month (+${dueGained.toFixed(4)} days)`)
          assert(near(ms(afterDue.paid_until), renewedFrom(dueAt)),
            `the month and the grace run from the payment (${afterDue.paid_until})`)
          assert(near(ms(afterDue.renews_at), addMonth(Date.now())), `the next charge is a month away (${afterDue.renews_at})`)

          // B. Extra days on the account (a gift landed during the month): the renewal keeps them and
          // adds its month after them.
          const gift = await subscribe(tx, USERS.gift, 'pix-recurring')
          const giftPaidAt = Date.now() - 25 * DAY_MS
          await processWooviPayment(db, installment(1, 'inst_gift_1', gift.correlation, gift.subscription, giftPaidAt, giftPaidAt))
          const giftEnd = Date.now() + 23 * DAY_MS
          await tx.unsafe('update public.profiles set paid_until = $2::timestamptz where id = $1',
            [USERS.gift, new Date(giftEnd).toISOString()])
          assertEquals((await processWooviPayment(db, installment(2, 'inst_gift_2', gift.correlation, gift.subscription,
            giftPaidAt + 61, Date.now()))).state, 'paid')
          assertEquals(ms((await profile(tx, USERS.gift)).paid_until), addMonth(giftEnd - GRACE_MS) + GRACE_MS)

          // C. The access already lapsed (the charge succeeded on a retry, after the grace): the
          // month counts from the payment, never from the expired end.
          const lapsed = await subscribe(tx, USERS.lapsed, 'pix-recurring')
          const lapsedPaidAt = Date.now() - 40 * DAY_MS
          await processWooviPayment(db, installment(1, 'inst_lapsed_1', lapsed.correlation, lapsed.subscription, lapsedPaidAt, lapsedPaidAt))
          await tx.unsafe(`update public.profiles set paid_until = now() - interval '2 days' where id = $1`, [USERS.lapsed])
          assertEquals((await processWooviPayment(db, installment(2, 'inst_lapsed_2', lapsed.correlation, lapsed.subscription,
            lapsedPaidAt + 48, Date.now() - 7 * DAY_MS))).state, 'paid')
          const afterLapse = await profile(tx, USERS.lapsed)
          assert(near(ms(afterLapse.paid_until), addMonth(Date.now()) + GRACE_MS),
            `a lapsed member gets the month from the payment (${afterLapse.paid_until})`)

          // D. Patrono by Pix Automático: both clocks move by a month, and the member clock never
          // runs shorter than the patron clock.
          const patron = await subscribe(tx, USERS.patron, 'patron-pix-recurring')
          const patronPaidAt = Date.now() - 20 * DAY_MS
          assertEquals((await processWooviPayment(db, installment(1, 'inst_patron_1', patron.correlation, patron.subscription,
            patronPaidAt, patronPaidAt, patron.cents))).tier, 'patron')
          const patronDue = Date.now() - HOUR_MS
          await tx.unsafe(`update public.profiles set paid_until = $2::timestamptz, patron_until = $2::timestamptz where id = $1`,
            [USERS.patron, new Date(patronDue + GRACE_MS).toISOString()])
          assertEquals((await processWooviPayment(db, installment(2, 'inst_patron_2', patron.correlation, patron.subscription,
            patronPaidAt + 50, patronDue, patron.cents))).state, 'paid')
          const afterPatron = await profile(tx, USERS.patron)
          assert(near(ms(afterPatron.patron_until), renewedFrom(patronDue)),
            `the patron month renews too (${afterPatron.patron_until})`)
          assert(ms(afterPatron.paid_until) >= ms(afterPatron.patron_until), 'the member clock covers the patron clock')

          // The guard finds nothing to repair after correct renewals.
          assertEquals(await repairWooviRenewalGaps(db), [])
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

Deno.test({
  name: 'Woovi renewal guard: a paid installment that did not extend the access is repaired once',
  ignore: !url,
  sanitizeOps: false,
  sanitizeResources: false,
  async fn() {
    const sql = connectSettlementSql(url!, 1) as unknown as { begin: <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>; end: () => Promise<void> }
    try {
      await sql.begin(async (tx) => {
        await tx.unsafe(`select set_config('request.jwt.claims', '{"role":"service_role"}', true)`)
        await tx.unsafe(`insert into auth.users (id, email) select id::uuid, 'renewal-guard-' || n || '@example.invalid'
          from unnest($1::text[]) with ordinality as u(id, n)`, [Object.values(USERS)])
        // What the old code left behind: installment 2 granted three days ago, the access still
        // ending three days after its due date (stuck); the same after a manual +1 month (fixed);
        // and an account whose access was revoked by hand (paid = false).
        await tx.unsafe(`insert into public.profiles (id, paid, paid_until, renews_at)
          values ($1::uuid, true, now(), now() - interval '3 days'),
                 ($2::uuid, true, now() + interval '1 month', now() - interval '3 days'),
                 ($3::uuid, false, now(), now() - interval '3 days')
          on conflict (id) do update set paid = excluded.paid, paid_until = excluded.paid_until, renews_at = excluded.renews_at`,
        [USERS.stuck, USERS.fixed, USERS.revoked])
        await tx.unsafe(`insert into public.billing_webhook_events (provider, grant_key, event_id, event_type, user_id, created_at)
          select 'woovi', 'installment:' || g, g, 'PIX_AUTOMATIC_COBR_COMPLETED', u::uuid, now() - interval '3 days'
          from unnest($1::text[], $2::text[]) as t(g, u)`,
        [['inst_stuck_2', 'inst_fixed_2', 'inst_revoked_2'], [USERS.stuck, USERS.fixed, USERS.revoked]])
        const grantedAt = ms((await tx.unsafe(`select (now() - interval '3 days')::text as t`))[0].t)
        const before = await profile(tx, USERS.stuck)

        const db = postgrestOver(tx)
        const logged: string[] = []
        const quiet = { log: console.log, warn: console.warn, error: console.error }
        console.log = console.error = () => {}
        console.warn = (...args: unknown[]) => { logged.push(args.map(String).join(' ')) }
        let repaired: Awaited<ReturnType<typeof repairWooviRenewalGaps>>
        let again: Awaited<ReturnType<typeof repairWooviRenewalGaps>>
        try {
          repaired = await repairWooviRenewalGaps(db)
          again = await repairWooviRenewalGaps(db)
        } finally {
          console.log = quiet.log
          console.warn = quiet.warn
          console.error = quiet.error
        }
        assertEquals(repaired.map((row) => row.userId), [USERS.stuck])
        assertEquals(repaired[0].grantKey, 'installment:inst_stuck_2')
        assertEquals(ms(repaired[0].paidUntilBefore), ms(before.paid_until))
        const stuck = await profile(tx, USERS.stuck)
        assertEquals(ms(stuck.paid_until), addMonth(grantedAt) + GRACE_MS)
        assertEquals(ms(repaired[0].paidUntilAfter), ms(stuck.paid_until))
        assert(logged.some((line) => line.includes('[woovi-renewal-gap]') && line.includes(USERS.stuck)
          && line.includes('installment:inst_stuck_2')), `the repair is logged with its tag (${logged.join(' | ')})`)
        // Idempotent: the next run (every five minutes) finds nothing.
        assertEquals(again, [])
        assertEquals((await profile(tx, USERS.stuck)).paid_until, stuck.paid_until)
        // The manual fix already covers the month, and a revoked account stays revoked.
        assertEquals(ms((await profile(tx, USERS.fixed)).paid_until) >= addMonth(grantedAt), true)
        assertEquals((await profile(tx, USERS.revoked)).paid, false)
        throw ROLLBACK
      })
    } catch (error) {
      if (error !== ROLLBACK) throw error
    } finally {
      await sql.end()
    }
  },
})

Deno.test({
  name: 'Woovi renewal guard: a first installment granted days after its payment is no gap',
  ignore: !url,
  sanitizeOps: false,
  sanitizeResources: false,
  async fn() {
    // Its own client, to read the WARNING the database raises with each repair.
    const notices: string[] = []
    const sql = postgres(url!, {
      prepare: false,
      max: 1,
      onnotice: (notice: { message?: string }) => { notices.push(String(notice.message)) },
    }) as unknown as { begin: <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>; end: () => Promise<void> }
    try {
      await sql.begin(async (tx) => {
        await tx.unsafe(`select set_config('request.jwt.claims', '{"role":"service_role"}', true)`)
        await tx.unsafe(`insert into auth.users (id, email) select id::uuid, 'renewal-late-' || n || '@example.invalid'
          from unnest($1::text[]) with ordinality as u(id, n)`, [Object.values(USERS)])
        const db = postgrestOver(tx)
        const logged: string[] = []
        const quiet = { log: console.log, warn: console.warn, error: console.error }
        console.log = console.error = () => {}
        console.warn = (...args: unknown[]) => { logged.push(args.map(String).join(' ')) }
        const gapLogs = () => [...logged, ...notices].filter((line) => line.includes('[woovi-renewal-gap]'))
        try {
          // Installment 1 was paid eight days ago, its webhook lost, and granted now by reconcile
          // (card t_e0471431). Use the transaction clock: even if adding a calendar month clamps away
          // three days, the old end (including grace) is still short of a month from the grant.
          const late = await subscribe(tx, USERS.late, 'pix-recurring')
          const grantedAt = ms((await tx.unsafe('select now()::text as t'))[0].t)
          const paidAt = grantedAt - 8 * DAY_MS
          const first = installment(1, 'inst_late_1', late.correlation, late.subscription, paidAt, paidAt)
          assertEquals((await processWooviPayment(db, first)).state, 'paid')
          const granted = await profile(tx, USERS.late)
          assertEquals(ms(granted.paid_until), addMonth(paidAt) + GRACE_MS)
          assert(ms(granted.paid_until) < addMonth(grantedAt), 'the fixture would have a gap if anchored to the grant')

          // The guard instead anchors installment 1 to its payment: no repair, no extra day,
          // nothing logged by the function or the database.
          assertEquals(await repairWooviRenewalGaps(db), [])
          assertEquals((await profile(tx, USERS.late)).paid_until, granted.paid_until)
          assertEquals(gapLogs(), [])

          // Installment 2 of the same subscription is a renewal: its month counts from the grant. Left
          // where the old webhook left it (the clock of installment 1, the audit row dated by the
          // installment's createdAt), it is repaired once, and both logs say so. The whole test is one
          // transaction, so the grant is restamped to tell it from installment 1's.
          const second = installment(2, 'inst_late_2', late.correlation, late.subscription, paidAt + 56, addMonth(paidAt))
          assertEquals((await processWooviPayment(db, second)).state, 'paid')
          await tx.unsafe(`update public.billing_webhook_events set created_at = clock_timestamp()
            where provider = 'woovi' and grant_key = 'installment:inst_late_2'`)
          await tx.unsafe(`update public.profiles set paid_until = $2::timestamptz where id = $1`,
            [USERS.late, granted.paid_until])
          await tx.unsafe(`update public.billing_attempts set created_at = $1::timestamptz
            where provider = 'woovi' and attempt_key = 'payment:inst_late_2'`, [new Date(paidAt + 56).toISOString()])
          const repaired = await repairWooviRenewalGaps(db)
          assertEquals(repaired.map((row) => row.grantKey), ['installment:inst_late_2'])
          assertEquals(repaired[0].monthFrom, repaired[0].grantedAt)
          assertEquals(ms((await profile(tx, USERS.late)).paid_until), addMonth(ms(repaired[0].grantedAt)) + GRACE_MS)
          assertEquals(gapLogs().length, 2, `the function and the database log the repair (${gapLogs().join(' | ')})`)
          assertEquals(await repairWooviRenewalGaps(db), [])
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

// 0222. A member who paid the one-off Pix (30 days sold, 33 of access) turns on Pix Automático.
// Before: the first installment, paid on approval, restarted the clock from the payment and the
// days already paid were charged twice. Now the checkout stores how the mandate starts on its
// attempt (`context.recurringStart`) and the payment adds its month after the paid period, whether
// the mandate is charged on approval (`now` + `append`) or only when that period ends (`deferred`,
// Woovi's journey 2: authorized today, nothing charged). The real payment code and the real SQL.
Deno.test({
  name: 'Woovi Pix Automático over a one-off Pix: the paid month is never charged twice, against the database',
  ignore: !url,
  sanitizeOps: false,
  sanitizeResources: false,
  async fn() {
    const sql = connectSettlementSql(url!, 1) as unknown as { begin: <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>; end: () => Promise<void> }
    try {
      await sql.begin(async (tx) => {
        await tx.unsafe(`select set_config('request.jwt.claims', '{"role":"service_role"}', true)`)
        await tx.unsafe(`insert into auth.users (id, email) select id::uuid, 'renewal-once-' || n || '@example.invalid'
          from unnest($1::text[]) with ordinality as u(id, n)`, [Object.values(USERS)])
        const db = postgrestOver(tx)
        const quiet = { log: console.log, warn: console.warn, error: console.error }
        console.log = console.warn = console.error = () => {}
        /** The account after its one-off Pix: paid until `end`, which already holds the grace. */
        const oneOff = (userId: string, end: number) => tx.unsafe(
          `insert into public.profiles (id, paid, paid_until, renews_at, woovi_charge_id)
            values ($1::uuid, true, $2::timestamptz, $3::timestamptz, 'charge_once')
            on conflict (id) do update set paid = excluded.paid, paid_until = excluded.paid_until,
              renews_at = excluded.renews_at, woovi_charge_id = excluded.woovi_charge_id`,
          [userId, new Date(end).toISOString(), new Date(end - GRACE_MS).toISOString()])
        const startOf = (correlation: string, start: Row | null) => tx.unsafe(
          `update public.billing_attempts set context = $2::text::jsonb where provider = 'woovi' and attempt_key = $1`,
          [`attempt:${correlation}`, start ? JSON.stringify({ recurringStart: start }) : null])
        const grantsOf = async (userId: string) => Number((await tx.unsafe(
          `select count(*)::int as n from public.billing_webhook_events where user_id = $1::uuid`, [userId]))[0].n)
        try {
          const now = Date.now()
          const paidEnd = now + 33 * DAY_MS
          const firstChargeAt = paidEnd - GRACE_MS

          // A. Charged on approval, the way it was: no stored start. The first installment takes a
          // month and the grace from its payment, and the 33 paid days disappear inside it.
          await oneOff(USERS.restarted, paidEnd)
          const restarted = await subscribe(tx, USERS.restarted, 'pix-recurring')
          assertEquals((await processWooviPayment(db, installment(1, 'inst_restarted_1', restarted.correlation,
            restarted.subscription, now, now))).state, 'paid')
          const restartedEnd = ms((await profile(tx, USERS.restarted)).paid_until)
          // The grant keeps the larger clock: when the month from the payment is shorter than 30 days
          // (paid from 30/01 to 28/02) it ends before the 33 paid days, and the clock does not move.
          assertEquals(restartedEnd, Math.max(paidEnd, addMonth(now) + GRACE_MS))
          assert((restartedEnd - paidEnd) / DAY_MS < 3, 'without a stored start the paid days are charged twice')

          // B. Charged on approval with the month appended (the page that did not ask to wait, the
          // D-3 reminder, or a refusal of the deferred mandate): exactly one month after the paid period.
          await oneOff(USERS.appended, paidEnd)
          const appended = await subscribe(tx, USERS.appended, 'pix-recurring')
          await startOf(appended.correlation, { mode: 'now', append: true })
          const appendedFirst = installment(1, 'inst_appended_1', appended.correlation, appended.subscription, now, now)
          assertEquals((await processWooviPayment(db, appendedFirst)).state, 'paid')
          const afterAppended = await profile(tx, USERS.appended)
          assertEquals(ms(afterAppended.paid_until), addMonth(paidEnd - GRACE_MS) + GRACE_MS)
          assertEquals(afterAppended.woovi_subscription_id, appended.subscription)
          assertEquals((await processWooviPayment(db, appendedFirst)).state, 'duplicate')
          assertEquals((await profile(tx, USERS.appended)).paid_until, afterAppended.paid_until)

          // C. The mandate that starts after the paid period. Its approval arrives today: the
          // mandate goes onto the profile, no clock moves, nothing is granted.
          await oneOff(USERS.deferred, paidEnd)
          const deferred = await subscribe(tx, USERS.deferred, 'pix-recurring')
          await startOf(deferred.correlation, { mode: 'deferred', firstChargeAt: new Date(firstChargeAt).toISOString() })
          const approval = {
            event: 'PIX_AUTOMATIC_APPROVED', status: 'ACTIVE', value: deferred.cents, dayGenerateCharge: 18,
            correlationID: deferred.correlation, globalID: deferred.subscription,
            customer: { name: 'E2E', correlationID: 'customer-correlation' },
            pixRecurring: { recurrencyId: 'RN_e2e_deferred', journey: 'ONLY_RECURRENCY', status: 'APPROVED' },
          }
          assertEquals((await processWooviPayment(db, approval)).state, 'pending')
          const authorized = await profile(tx, USERS.deferred)
          assertEquals(authorized.woovi_subscription_id, deferred.subscription)
          assertEquals(authorized.woovi_canceled, false)
          assertEquals(ms(authorized.paid_until), paidEnd)
          assertEquals(ms(authorized.renews_at), firstChargeAt)
          assertEquals(await grantsOf(USERS.deferred), 0)
          assertEquals((await tx.unsafe(`select public.membership_subscription_rail(p) as rail from public.profiles p
            where id = $1::uuid`, [USERS.deferred]))[0].rail, 'woovi-pix-recurring')
          // The event again (Woovi resends): the same profile.
          assertEquals((await processWooviPayment(db, approval)).state, 'pending')
          assertEquals((await profile(tx, USERS.deferred)).renews_at, authorized.renews_at)

          // Thirty days later the first charge is paid. The transaction cannot wait, so the clock is
          // set to what it reads on that day: the paid period ends now and the grace is what is left.
          // Woovi created installment 1 with the mandate, so its createdAt is the day of the
          // authorization: read as a payment date it would give a month that is already over.
          const chargeDay = Date.now()
          await tx.unsafe(`update public.profiles set paid_until = $2::timestamptz where id = $1::uuid`,
            [USERS.deferred, new Date(chargeDay + GRACE_MS).toISOString()])
          const deferredFirst = installment(1, 'inst_deferred_1', deferred.correlation, deferred.subscription,
            chargeDay - 30 * DAY_MS, chargeDay)
          assertEquals((await processWooviPayment(db, deferredFirst)).state, 'paid')
          const afterDeferred = await profile(tx, USERS.deferred)
          const gained = (ms(afterDeferred.paid_until) - (chargeDay + GRACE_MS)) / DAY_MS
          assert(gained >= 27.9, `the first charge of a deferred mandate must add a month (+${gained.toFixed(4)} days)`)
          assert(near(ms(afterDeferred.paid_until), addMonth(chargeDay) + GRACE_MS),
            `one month and the grace after the paid period (${afterDeferred.paid_until})`)
          assertEquals(await grantsOf(USERS.deferred), 1)
          // The payment is dated by its charge, not by the day the mandate was created.
          const audit = (await tx.unsafe(`select created_at, status, amount::float8 as amount from public.billing_attempts
            where provider = 'woovi' and attempt_key = 'payment:inst_deferred_1'`))[0]
          assertEquals(audit.status, 'approved')
          assertEquals(audit.amount, 10)
          assert(near(ms(audit.created_at), chargeDay, 1_000), `the payment is dated by its charge (${audit.created_at})`)
          // Replays of the payment and of the approval change nothing.
          assertEquals((await processWooviPayment(db, deferredFirst)).state, 'duplicate')
          await processWooviPayment(db, approval)
          assertEquals((await profile(tx, USERS.deferred)).paid_until, afterDeferred.paid_until)
          assertEquals(await grantsOf(USERS.deferred), 1)

          // The account cancels; a late approval event never turns the mandate back on.
          await tx.unsafe(`select public.mark_woovi_subscription_canceled($1::uuid, $2)`, [USERS.deferred, deferred.subscription])
          await processWooviPayment(db, approval)
          assertEquals((await profile(tx, USERS.deferred)).woovi_canceled, true)

          // The guard finds nothing to repair in any of the three accounts.
          assertEquals(await repairWooviRenewalGaps(db), [])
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
