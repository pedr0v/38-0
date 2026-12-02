// One open one-off Pix charge per account and plan, against the db:verify database.
//
// Run by scripts/verify-migrations.mjs right after the migrations, like tests/deno/doubleChargeBillingDb.ts:
//   MP_SETTLEMENT_DB_URL=postgres://...@127.0.0.1:<port>/postgres \
//     deno test --allow-net --allow-env --allow-read --allow-import tests/deno/onePixChargeDb.ts
// Not a Vitest file (no .test.ts suffix): it needs Deno and a database.
//
// What only the database can show of that rule (tests/woovi-one-open-pix.test.ts covers the rest):
//
// 1. The e-mail of an abandoned checkout. Its candidate row follows the newest attempt of the
//    account, through the real trigger on `billing_attempts`. A second browser puts a claim on
//    record, which takes the candidate, and that claim closes as `ignored`, which drops it. The real
//    `closeDuplicatePixClaim` must leave the candidate on the charge that is still open.
// 2. A gift keeps the note it was opened with: the real claim of an attempt that exists never
//    rewrites it. woovi-checkout tells the page so (`giftMessageKept`) by comparing with that row.
//
// Only HTTP is replaced: PostgREST by a small adapter over the same database connection, and the
// Woovi API by an in-memory fake. Everything runs inside one transaction that is rolled back.
import { assertEquals } from 'jsr:@std/assert@1'
import { connectSettlementSql } from '../../supabase/functions/_shared/mpSettlement/postgres.ts'
import type { RailDeps } from '../../supabase/functions/_shared/membershipRails.ts'
import { closeDuplicatePixClaim, settleOpenPixCharge } from '../../supabase/functions/_shared/promoCharges.ts'
import { wooviPlan } from '../../supabase/functions/_shared/woovi.ts'
import { postgrestOver, type Row, type Tx } from './postgrestOver.ts'

const url = Deno.env.get('MP_SETTLEMENT_DB_URL')
const ROLLBACK = new Error('one-pix-charge-e2e-rollback')

const USERS = {
  payer: '00000000-0000-4000-8000-000000014501',
  friend: '00000000-0000-4000-8000-000000014502',
  paid: '00000000-0000-4000-8000-000000014503',
}
const TAB = {
  a: '00000000-0000-4000-8000-0000000145aa',
  b: '00000000-0000-4000-8000-0000000145bb',
  c: '00000000-0000-4000-8000-0000000145cc',
  d: '00000000-0000-4000-8000-0000000145dd',
  gift: '00000000-0000-4000-8000-0000000145ee',
}
const keyOf = (user: string, tab: string) => `attempt:${user}:${tab}`
const correlationOf = (user: string, tab: string) => `${user}:${tab}`

/** Woovi as the rule reads it: the state of one charge per correlation ID. */
function fakeWoovi() {
  const charges = new Map<string, string>()
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(input, init)
    const id = decodeURIComponent(new URL(request.url).pathname.split('/').pop() ?? '')
    const status = charges.get(id)
    return status
      ? Response.json({ charge: { correlationID: id, status } })
      : Response.json({ error: 'Cobrança não encontrada' }, { status: 400 })
  }) as typeof fetch
  const deps: RailDeps = { wooviApiUrl: 'https://api.woovi.com', wooviAppId: 'woovi-test-app', fetchImpl }
  return { charges, deps }
}

Deno.test({
  name: 'One open Pix: the abandoned-checkout candidate stays on the open charge, and a gift keeps its note',
  ignore: !url,
  sanitizeOps: false,
  sanitizeResources: false,
  async fn() {
    const sql = connectSettlementSql(url!, 1) as unknown as { begin: <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>; end: () => Promise<void> }
    try {
      await sql.begin(async (tx) => {
        await tx.unsafe(`select set_config('request.jwt.claims', '{"role":"service_role"}', true)`)
        await tx.unsafe(`insert into auth.users (id, email) select id::uuid, 'one-pix-e2e-' || n || '@example.invalid'
          from unnest($1::text[]) with ordinality as u(id, n)`, [Object.values(USERS)])
        await tx.unsafe(`insert into public.profiles (id, paid, paid_until, patron_until)
          select id::uuid, false, null, null from unnest($1::text[]) as u(id)
          on conflict (id) do update set paid = false, paid_until = null, patron_until = null`, [Object.values(USERS)])

        const db = postgrestOver(tx)
        const woovi = fakeWoovi()
        const attempt = async (user: string, tab: string): Promise<Row | null> => {
          const rows = await tx.unsafe(
            `select to_jsonb(a) as row from public.billing_attempts a where provider = 'woovi' and attempt_key = $1`,
            [keyOf(user, tab)],
          )
          return (rows[0]?.row as Row | undefined) ?? null
        }
        /** The abandoned-checkout candidate of the account: the attempt the e-mail is about. */
        const candidate = async (user: string): Promise<Row | null> => {
          const rows = await tx.unsafe(
            `select to_jsonb(c) as row from public.email_automation_candidate_state c
             where user_id = $1::uuid and campaign = 'checkout-abandoned-v1'`,
            [user],
          )
          return (rows[0]?.row as Row | undefined) ?? null
        }
        /** The claim woovi-checkout makes for a new attempt of the plan. */
        const claim = async (user: string, tab: string, plan = 'pix', extra: Row = {}) => {
          const result = await db.rpc('claim_woovi_checkout_attempt', {
            p_attempt_key: keyOf(user, tab), p_user_id: user, p_email: 'one-pix-e2e@example.invalid',
            p_correlation_id: correlationOf(user, tab), p_plan: plan, p_amount: wooviPlan(plan)!.amount, ...extra,
          })
          assertEquals(result.error, null)
          assertEquals((result.data as Row).claimed, true)
        }
        /** The charge Woovi created for the claim, saved on it some minutes ago. */
        const charged = async (user: string, tab: string, minutesAgo: number) => {
          woovi.charges.set(correlationOf(user, tab), 'ACTIVE')
          await tx.unsafe(`update public.billing_attempts
            set payment_id = $2, provider_status = 'ACTIVE',
              created_at = now() - make_interval(mins => $3::int), updated_at = now() - make_interval(mins => $3::int)
            where provider = 'woovi' and attempt_key = $1`, [keyOf(user, tab), `charge-${tab.slice(-2)}`, minutesAgo])
        }
        /** What woovi-checkout does with a new attempt once its claim is on record. */
        const secondBrowser = async (user: string, tab: string) => {
          await claim(user, tab)
          const decision = await settleOpenPixCharge(db, { userId: user, plan: 'pix', attemptKey: keyOf(user, tab) }, woovi.deps)
          if (decision.kind === 'resume') await closeDuplicatePixClaim(db, user, keyOf(user, tab), decision.attemptKey)
          return decision
        }

        const quiet = { log: console.log, warn: console.warn, error: console.error }
        console.log = console.warn = console.error = () => {}
        try {
          // A. The first browser opens the Pix: the candidate is that attempt.
          await claim(USERS.payer, TAB.a)
          await charged(USERS.payer, TAB.a, 10)
          const open = (await attempt(USERS.payer, TAB.a))!
          assertEquals((await candidate(USERS.payer))?.attempt_key, keyOf(USERS.payer, TAB.a))

          // B. A second browser: its claim takes the candidate while it is on record...
          await claim(USERS.payer, TAB.b)
          assertEquals((await candidate(USERS.payer))?.attempt_key, keyOf(USERS.payer, TAB.b), 'the newest attempt holds the candidate')
          // ...and gives way to the open charge. The candidate goes back to it, with its own date.
          const decision = await settleOpenPixCharge(db, { userId: USERS.payer, plan: 'pix', attemptKey: keyOf(USERS.payer, TAB.b) }, woovi.deps)
          assertEquals(decision, { kind: 'resume', attemptKey: keyOf(USERS.payer, TAB.a) })
          await closeDuplicatePixClaim(db, USERS.payer, keyOf(USERS.payer, TAB.b), keyOf(USERS.payer, TAB.a))
          const closed = (await attempt(USERS.payer, TAB.b))!
          assertEquals([closed.status, closed.error, closed.payment_id], ['ignored', 'pix-duplicate', null])
          const kept = (await candidate(USERS.payer)) ?? {}
          assertEquals(kept.attempt_key, keyOf(USERS.payer, TAB.a), 'the candidate is the open charge again')
          assertEquals([kept.provider, kept.language, kept.source], ['woovi', 'pt', 'billing_attempts'])
          assertEquals(Date.parse(String(kept.attempted_at)), Date.parse(String(open.created_at)))
          // The open claim itself is as it was: the same charge, status and last write.
          assertEquals(await attempt(USERS.payer, TAB.a), open)

          // C. The same from a third browser, and with the open claim in `error` (a failed status
          // poll: its code may still be payable).
          assertEquals((await secondBrowser(USERS.payer, TAB.c)).kind, 'resume')
          assertEquals((await candidate(USERS.payer))?.attempt_key, keyOf(USERS.payer, TAB.a))
          await tx.unsafe(`update public.billing_attempts set status = 'error', error = 'woovi-status-read-failed'
            where provider = 'woovi' and attempt_key = $1`, [keyOf(USERS.payer, TAB.a)])
          assertEquals((await secondBrowser(USERS.payer, TAB.d)).kind, 'resume')
          assertEquals((await candidate(USERS.payer))?.attempt_key, keyOf(USERS.payer, TAB.a))
          assertEquals((await attempt(USERS.payer, TAB.a))?.status, 'error')

          // D. A charge that was paid and granted holds no candidate, and announcing it again
          // brings none back.
          await claim(USERS.paid, TAB.a)
          await charged(USERS.paid, TAB.a, 10)
          await tx.unsafe(`update public.billing_attempts set status = 'approved'
            where provider = 'woovi' and attempt_key = $1`, [keyOf(USERS.paid, TAB.a)])
          assertEquals(await candidate(USERS.paid), null)
          await claim(USERS.paid, TAB.b)
          await closeDuplicatePixClaim(db, USERS.paid, keyOf(USERS.paid, TAB.b), keyOf(USERS.paid, TAB.a))
          assertEquals((await attempt(USERS.paid, TAB.b))?.status, 'ignored')
          assertEquals(await candidate(USERS.paid), null)

          // E. A gift keeps the note it was opened with: the claim of the attempt that exists
          // answers for the same charge and never rewrites the note or the recipient.
          const friend = await tx.unsafe('select user_key from public.profiles where id = $1::uuid', [USERS.friend])
          const recipient = String(friend[0].user_key)
          await claim(USERS.payer, TAB.gift, 'gift-pix', { p_recipient: recipient, p_gift_message: 'Parabéns!' })
          const gift = (await attempt(USERS.payer, TAB.gift))!
          assertEquals([gift.gift_message, gift.beneficiary_user_id], ['Parabéns!', USERS.friend])
          const again = await db.rpc('claim_woovi_checkout_attempt', {
            p_attempt_key: keyOf(USERS.payer, TAB.gift), p_user_id: USERS.payer, p_email: 'one-pix-e2e@example.invalid',
            p_correlation_id: correlationOf(USERS.payer, TAB.gift), p_plan: 'gift-pix', p_amount: wooviPlan('gift-pix')!.amount,
            p_expected_updated_at: gift.updated_at, p_recipient: recipient, p_gift_message: 'Feliz aniversário',
          })
          assertEquals(again.error, null)
          assertEquals((again.data as Row).claimed, true)
          assertEquals((await attempt(USERS.payer, TAB.gift))?.gift_message, 'Parabéns!')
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
