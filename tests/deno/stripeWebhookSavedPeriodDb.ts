// stripe-webhook, the real function, over the real grant of the db:verify database: a Pix month paid
// while Stripe held the member clock open, and an active event in the same second as the resent
// checkout that closed the clock (0274).
//
// Run by scripts/verify-migrations.mjs:
//   MP_SETTLEMENT_DB_URL=postgres://...@127.0.0.1:<port>/postgres deno test --no-check --allow-net --allow-env \
//     --allow-read --allow-import --import-map tests/deno/stripe-webhook-import-map.json tests/deno/stripeWebhookSavedPeriodDb.ts
// `--no-check`: the import map puts fakes without the types of the SDKs in their place.
// Everything runs inside one transaction that is rolled back at the end.
import { assert, assertEquals } from 'jsr:@std/assert@1'
import { connectSettlementSql } from '../../supabase/functions/_shared/mpSettlement/postgres.ts'
import { postgrestOver, type Row, type Tx } from './postgrestOver.ts'
import { fakes } from './stripeWebhookFakes.ts'

const url = Deno.env.get('MP_SETTLEMENT_DB_URL')
// Not a literal in the import: `npm run deno:cache` in CI follows literal ones without the import map of
// this test, down to the real Stripe SDK, whose run-time modules deno.lock does not have.
const WEBHOOK = new URL('../../supabase/functions/stripe-webhook/index.ts', import.meta.url).href
const ROLLBACK = new Error('stripe-webhook-e2e-rollback')
const DAY_MS = 86_400_000
const MINUTE = 60_000
const USER = '00000000-0000-4000-8000-000000027451'
const CUSTOMER = 'cus_e2e_7451'

async function loadWebhook(): Promise<(req: Request) => Promise<Response>> {
  for (const name of ['STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET', 'SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY']) {
    Deno.env.set(name, 'test-only')
  }
  let handler: ((req: Request) => Promise<Response>) | undefined
  const serve = Deno.serve
  Object.assign(Deno, { serve: (given: typeof handler) => { handler = given } })
  try {
    await import(WEBHOOK)
  } finally {
    Object.assign(Deno, { serve })
  }
  assert(handler, 'the function registers its handler')
  return handler
}

Deno.test({
  name: 'stripe-webhook closes the clock at the Pix end and opens it again for an active event of that second',
  ignore: !url,
  sanitizeOps: false,
  sanitizeResources: false,
  async fn() {
    const sql = connectSettlementSql(url!, 1) as unknown as { begin: <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>; end: () => Promise<void> }
    const quiet = { log: console.log, warn: console.warn, error: console.error }
    const realFetch = globalThis.fetch
    try {
      await sql.begin(async (tx) => {
        await tx.unsafe(`select set_config('request.jwt.claims', '{"role":"service_role"}', true)`)
        await tx.unsafe(`insert into auth.users (id, email) values ($1::uuid, 'stripe-webhook-e2e@example.invalid')`, [USER])
        fakes.client = postgrestOver(tx)
        const webhook = await loadWebhook()
        console.log = console.warn = console.error = () => {}
        globalThis.fetch = () => Promise.reject(new Error('no network in this test'))

        const paidAt = Math.floor(Date.now() / 1000)
        const periodEnd = paidAt + 31 * 86_400
        const subscription = (status: string): Row => ({
          id: 'sub_e2e_new', status, customer: CUSTOMER, currency: 'usd', current_period_start: paidAt, current_period_end: periodEnd,
          cancel_at_period_end: false, metadata: { user_id: USER, tier: 'member' }, items: { data: [] },
        })
        const deliver = async (id: string, type: string, created: number, object: Row) => {
          const response = await webhook(new Request('https://example.invalid/stripe-webhook', {
            method: 'POST', headers: { 'stripe-signature': 'test' }, body: JSON.stringify({ id, type, created, data: { object } }),
          }))
          return [response.status, await response.text()]
        }
        const checkout = () => deliver('evt_e2e_checkout', 'checkout.session.completed', paidAt, {
          id: 'cs_e2e', client_reference_id: USER, customer: CUSTOMER, subscription: 'sub_e2e_new', status: 'complete', payment_status: 'paid',
          amount_total: 500, currency: 'usd', metadata: { user_id: USER, tier: 'member' },
        })
        const active = (id: string, created: number) =>
          deliver(id, 'customer.subscription.updated', created, subscription('active'))
        const profile = async () => (await tx.unsafe('select to_jsonb(p) as row from public.profiles p where id = $1', [USER]))[0].row as Row
        const pixEnd = Date.now() + 33 * DAY_MS
        const assertPixEnd = async (message: string) => {
          const { paid, paid_until: until } = await profile()
          assert(paid === true && Math.abs(Date.parse(String(until)) - pixEnd) < MINUTE, `${message} (paid ${paid}, until ${until})`)
        }

        // Stripe takes the payment and does not answer the read of the subscription.
        assertEquals((await checkout())[0], 503)
        let account = await profile()
        assertEquals([account.paid, account.paid_until, account.renews_at], [true, null, null])
        await tx.unsafe(`select public.grant_billing_entitlement('woovi', 'pix_e2e_saved', 'pix_e2e_saved', 'OPENPIX:CHARGE_COMPLETED', $1::uuid,
          33 * 86400, now() + interval '30 days', '{"woovi_charge_id":"pix_e2e_saved"}'::jsonb, 'member', false)`, [USER])
        assertEquals((await profile()).paid_until, null, 'the Pix leaves the clock of Stripe open')

        // The resend finds the subscription over: the access ends where the Pix does.
        fakes.subscriptions.set('sub_e2e_new', subscription('canceled'))
        assertEquals(await checkout(), [200, 'ok'])
        await assertPixEnd('the resend closes the clock at the Pix end')

        // The subscription is active after all, and its event has the second of the checkout.
        fakes.subscriptions.set('sub_e2e_new', subscription('active'))
        assertEquals(await active('evt_e2e_active', paidAt), [200, 'ok'])
        account = await profile()
        assertEquals([account.paid, account.paid_until, account.stripe_canceled], [true, null, false], 'the clock is open again')
        assertEquals(Date.parse(String(account.renews_at)), periodEnd * 1000)

        // A repeat, an older event and one more resend of the checkout change nothing.
        assertEquals(await active('evt_e2e_active', paidAt), [200, 'ok'])
        assertEquals(await active('evt_e2e_older', paidAt - 60), [200, 'ok'])
        assertEquals(await checkout(), [200, 'ok'])
        assertEquals(await profile(), account)

        // The end of the subscription, when it comes, still leaves the Pix days.
        fakes.subscriptions.set('sub_e2e_new', subscription('canceled'))
        assertEquals(await deliver('evt_e2e_deleted', 'customer.subscription.deleted', paidAt + 120, subscription('canceled')), [200, 'ok'])
        await assertPixEnd('the subscription ends at the Pix end')
        assertEquals((await profile()).stripe_canceled, true)
        throw ROLLBACK
      })
    } catch (error) {
      if (error !== ROLLBACK) throw error
    } finally {
      Object.assign(console, quiet)
      globalThis.fetch = realFetch
      await sql.end()
    }
  },
})
