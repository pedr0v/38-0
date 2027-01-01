import { assert, assertEquals, assertRejects, AssertionError } from 'jsr:@std/assert@1'
import { applyAsaasPayment } from '../../supabase/functions/_shared/asaasPayments.ts'
import { connectSettlementSql } from '../../supabase/functions/_shared/mpSettlement/postgres.ts'
import type { SqlTx } from '../../supabase/functions/_shared/mpSettlement/writer.ts'
import { postgrestOver } from './postgrestOver.ts'

const url = Deno.env.get('MP_SETTLEMENT_DB_URL')
const user = '00000000-0000-4000-8000-00000000d901'
const origin = '2080-01-01T00:00:00Z'
const day = 86_400_000
const events = ['confirm', 'reconcile', 'renew'] as const
type Event = typeof events[number]

function connect() {
  if (!url || new URL(url).hostname !== '127.0.0.1' || new URL(url).search) {
    throw new Error('Expected the local verification database')
  }
  return connectSettlementSql(url, 1) as ReturnType<typeof connectSettlementSql> & { end(): Promise<void> }
}

async function seed(tx: SqlTx) {
  await tx.unsafe(`insert into auth.users (id, email) values ($1, 'payment-model@example.invalid')`, [user])
  await tx.unsafe(`insert into public.profiles (id, paid, paid_until) values ($1, true, $2::text::timestamptz)
    on conflict (id) do update set paid = true, paid_until = excluded.paid_until`, [user, origin])
}

async function claims(tx: SqlTx) {
  await tx.unsafe(`select set_config('request.jwt.claims', '{"role":"service_role"}', true)`)
  await tx.unsafe(`set local statement_timeout = '12s'`)
}

function adapter(tx: SqlTx) {
  return postgrestOver({ unsafe: async (query, params) => await tx.unsafe(query, params) })
}

async function deliver(tx: SqlTx, event: Event, position: number) {
  const date = event === 'renew' ? '2027-02-01' : '2027-01-01'
  return await applyAsaasPayment(adapter(tx), {
    id: event === 'renew' ? 'pay_second' : 'pay_first', subscription: 'sub_model', checkoutSession: 'chk_model',
    billingType: 'CREDIT_CARD', value: 10, status: event === 'reconcile' ? 'RECEIVED' : 'CONFIRMED',
    confirmedDate: date, dueDate: date,
  }, {
    userId: user, initialPaymentId: 'pay_first', eventId: event === 'reconcile' ? undefined : `evt_${position}`,
    eventType: event === 'reconcile' ? 'RECONCILE' : 'PAYMENT_CONFIRMED', railDeps: {},
  })
}

// Each invoice buys one period. The order and source of its notifications have no value.
function model(trace: Event[]) {
  const invoices = new Set(trace.map(event => event === 'renew' ? 'pay_second' : 'pay_first'))
  return {
    expires: Date.parse(origin) + invoices.size * 33 * day,
    keys: [...invoices].sort().map(id => `payment:${id}`),
  }
}

async function checkState(tx: SqlTx, trace: Event[]) {
  const expected = model(trace)
  const [profile] = await tx.unsafe(`select paid, (extract(epoch from paid_until) * 1000)::float8 as expires
    from public.profiles where id = $1`, [user])
  const grants = await tx.unsafe(`select grant_key from public.billing_webhook_events
    where user_id = $1 and provider = 'asaas' and grant_key like 'payment:%' order by grant_key`, [user])
  const attempts = await tx.unsafe(`select attempt_key, status from public.billing_attempts
    where user_id = $1 and provider = 'asaas' and attempt_key like 'payment:%' order by attempt_key`, [user])
  const label = `payment trace ${trace.join(' -> ')}`
  assertEquals(profile.paid, true, label)
  assertEquals(profile.expires, expected.expires, label)
  assertEquals(grants.map(row => row.grant_key), expected.keys, label)
  assertEquals(attempts.map(row => [row.attempt_key, row.status]), expected.keys.map(key => [key, 'approved']), label)
}

async function replay(tx: SqlTx, trace: Event[]) {
  await tx.unsafe('savepoint trace_start')
  try {
    for (const [index, event] of trace.entries()) {
      const before = model(trace.slice(0, index))
      const after = model(trace.slice(0, index + 1))
      assertEquals(await deliver(tx, event, index), after.keys.length > before.keys.length, `grant trace ${trace.join(' -> ')}`)
    }
    await checkState(tx, trace)
  } finally {
    await tx.unsafe('rollback to trace_start')
    await tx.unsafe('release savepoint trace_start')
  }
}

// The outer transaction rolls back the function change even if a mutant survives.
async function checkGrantMutants(tx: SqlTx) {
  const definitions = await tx.unsafe(`select pg_get_functiondef(oid) as body from pg_proc
    where pronamespace = 'public'::regnamespace and proname = 'grant_asaas_payment'`)
  assertEquals(definitions.length, 1)
  const body = String(definitions[0].body)
  const guard = 'if v_payment_exists then return false; end if;'
  assertEquals(body.split(guard).length, 2, 'Expected exactly one payment guard')
  const mutants: [string, Event][] = [
    ["if v_payment_exists then v_payment_key := v_payment_key || ':duplicate'; end if;", 'reconcile'],
    ['if v_payment_exists or v_checkout_is_alias then return false; end if;', 'renew'],
  ]
  for (const [replacement, next] of mutants) {
    await tx.unsafe(body.replace(guard, () => replacement))
    await replay(tx, ['confirm'])
    await assertRejects(() => replay(tx, ['confirm', next]), AssertionError, `grant trace confirm -> ${next}`)
  }
}

Deno.test('payment prefixes through length three agree with the invoice model', async () => {
  const sql = connect()
  const rollback = new Error('rollback payment fixtures')
  try {
    await sql.begin(async tx => {
      await claims(tx)
      await seed(tx)
      let level: Event[][] = [[]]
      let count = 0
      for (let length = 1; length <= 3; length++) {
        level = level.flatMap(prefix => events.map(event => [...prefix, event]))
        for (const trace of level) {
          await replay(tx, trace)
          count++
        }
      }
      assertEquals(count, 39)
      await checkGrantMutants(tx)
      throw rollback
    })
  } catch (error) {
    if (error !== rollback) throw error
  } finally {
    await sql.end()
  }
})

Deno.test('a payment of the canceled subscription gives access and only a new subscription clears the mark', async () => {
  const sql = connect()
  const rollback = new Error('rollback payment fixtures')
  try {
    await sql.begin(async tx => {
      await claims(tx)
      await seed(tx)
      await tx.unsafe(`update public.profiles set asaas_subscription_id = 'sub_model', asaas_canceled = true where id = $1`, [user])
      const state = async () => {
        const [row] = await tx.unsafe(`select asaas_subscription_id, asaas_canceled,
          (extract(epoch from paid_until) * 1000)::float8 as expires from public.profiles where id = $1`, [user])
        return [row.asaas_subscription_id, row.asaas_canceled, (Number(row.expires) - Date.parse(origin)) / day]
      }
      assertEquals(await deliver(tx, 'renew', 0), true)
      assertEquals(await state(), ['sub_model', true, 33])
      assertEquals(await applyAsaasPayment(adapter(tx), {
        id: 'pay_other', subscription: 'sub_other', billingType: 'CREDIT_CARD', value: 10, status: 'CONFIRMED',
        confirmedDate: '2027-02-02', dueDate: '2027-02-02',
      }, { userId: user, initialPaymentId: 'pay_other', eventType: 'PAYMENT_CONFIRMED', railDeps: {} }), true)
      assertEquals(await state(), ['sub_other', false, 66])
      throw rollback
    })
  } catch (error) {
    if (error !== rollback) throw error
  } finally {
    await sql.end()
  }
})

Deno.test('a recovered payment clears the mark only on a profile that names no subscription', async () => {
  const sql = connect()
  const rollback = new Error('rollback payment fixtures')
  try {
    await sql.begin(async tx => {
      await claims(tx)
      await seed(tx)
      // The card trial, the switch to Pix Automático (it sets the mark) and the cancel of the trial.
      await tx.unsafe(`update public.profiles set asaas_subscription_id = 'sub_trial', asaas_canceled = true, renews_at = null where id = $1`, [user])
      await tx.unsafe(`insert into public.membership_trials (user_id, provider, plan, subscription_id, first_charge_at, access_until)
        values ($1, 'asaas', 'card', 'sub_trial', now() + interval '5 days', now() + interval '6 days')`, [user])
      await tx.unsafe(`select public.cancel_membership_trial($1::text::uuid)`, [user])
      const state = async () => {
        const [row] = await tx.unsafe(`select asaas_subscription_id, asaas_canceled, renews_at is not null as renews
          from public.profiles where id = $1`, [user])
        return [row.asaas_subscription_id, row.asaas_canceled, row.renews]
      }
      assertEquals(await state(), [null, true, false])
      const today = new Date().toISOString().slice(0, 10)
      const recover = (id: string) => applyAsaasPayment(adapter(tx), {
        id, subscription: 'sub_bought', billingType: 'CREDIT_CARD', value: 10, status: 'CONFIRMED',
        confirmedDate: today, dueDate: today,
      }, { userId: user, initialPaymentId: 'pay_bought', eventType: 'ADMIN_RECONCILE', recovery: true, railDeps: {} })
      assertEquals(await recover('pay_bought'), true)
      assertEquals(await state(), ['sub_bought', false, true])
      await tx.unsafe(`update public.profiles set asaas_canceled = true where id = $1`, [user])
      assertEquals(await recover('pay_late'), true)
      assertEquals(await state(), ['sub_bought', true, true])
      throw rollback
    })
  } catch (error) {
    if (error !== rollback) throw error
  } finally {
    await sql.end()
  }
})

// Stop the second request at the real RPC. An audit upsert in the same transaction would lock it earlier.
async function grant(tx: SqlTx, event: Event) {
  const { data, error } = await adapter(tx).rpc('grant_asaas_payment', {
    p_user_id: user, p_payment_id: 'pay_first', p_initial_payment_id: 'pay_first', p_checkout_id: 'chk_model',
    p_event_id: event === 'confirm' ? 'evt_confirm' : null,
    p_event_type: event === 'confirm' ? 'PAYMENT_CONFIRMED' : 'RECONCILE',
    p_payment_at: '2027-01-01T00:00:00Z', p_access_seconds: 33 * 86400, p_renews_at: null, p_profile_patch: {},
  })
  assertEquals(error, null)
  return data
}

for (const first of ['confirm', 'reconcile'] as const) {
  Deno.test(`concurrent payment with ${first} holding the profile lock`, async () => {
    const a = connect()
    const b = connect()
    const second = first === 'confirm' ? 'reconcile' : 'confirm'
    let pending: Promise<unknown> | undefined
    let seeded = false
    try {
      await a.begin(async tx => {
        await seed(tx)
        await claims(tx)
        await tx.unsafe(`insert into public.billing_attempts (provider, attempt_key, user_id, status, payment_id)
          values ('asaas', 'payment:pay_first', $1, 'approved', 'pay_first')`, [user])
      })
      seeded = true
      const [{ pid }] = await b.unsafe('select pg_backend_pid() as pid')
      await a.begin(async tx => {
        await claims(tx)
        assertEquals(await grant(tx, first), true)
        pending = Promise.resolve(b.begin(async other => {
          await claims(other)
          return await grant(other, second)
        }))
        pending.catch(() => {})
        const deadline = performance.now() + 8000
        for (;;) {
          const [lock] = await tx.unsafe('select pg_backend_pid() = any(pg_blocking_pids($1::int)) as held', [pid])
          if (lock.held) break
          assert(performance.now() < deadline, `No contention for ${first} -> ${second}`)
          await new Promise(resolve => setTimeout(resolve, 10))
        }
      })
      assertEquals(await pending, false, `concurrent grant ${first} -> ${second}`)
      await checkState(a, [first, second])
    } finally {
      await pending?.catch(() => {})
      try {
        if (seeded) await a.begin(async tx => {
          await tx.unsafe('delete from public.billing_webhook_events where user_id = $1', [user])
          await tx.unsafe('delete from public.billing_attempts where user_id = $1', [user])
          await tx.unsafe('delete from auth.users where id = $1', [user])
        })
      } finally {
        await Promise.all([a.end(), b.end()])
      }
    }
  })
}
