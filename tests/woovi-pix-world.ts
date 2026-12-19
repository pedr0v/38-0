// One account's Pix checkouts as the server sees them: the real `woovi-checkout` entrypoint over one
// in-memory `billing_attempts` table and one fake Woovi, both shared by every request of a test. Two
// browsers of one account meet here the way they do in production: each with its own attempt ID,
// against the same rows and the same provider.
import { vi } from 'vitest'
import * as billing from '../supabase/functions/_shared/billing'
import * as brPlans from '../supabase/functions/_shared/brPlans'
import * as membershipRails from '../supabase/functions/_shared/membershipRails'
import * as promoCharges from '../supabase/functions/_shared/promoCharges'
import * as roomGift from '../supabase/functions/_shared/roomGift'
import * as woovi from '../supabase/functions/_shared/woovi'
import { loadEdgeFunction } from './edge-function'
import * as errorLabel from '../supabase/functions/_shared/errorLabel'

;(globalThis as typeof globalThis & { Deno?: unknown }).Deno ??= { env: { get: () => undefined } }

export type Row = Record<string, unknown>
export const account = '00000000-0000-4000-8000-000000000001'
export const otherAccount = '00000000-0000-4000-8000-000000000002'
export const tabA = '00000000-0000-4000-8000-0000000000aa'
export const tabB = '00000000-0000-4000-8000-0000000000bb'
export const tabC = '00000000-0000-4000-8000-0000000000cc'
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const REMINDER_COLUMNS = ['user_id', 'provider', 'attempt_key', 'status', 'created_at']

/** Call it inside a test: it stubs the global `fetch` (undo with `vi.unstubAllGlobals()`). */
export function pixWorld() {
  const rows: Row[] = []
  let user = account
  let tick = 0
  // Every write gets a later time than the one before, close to the real clock.
  const stamp = () => new Date(Date.now() + (tick += 1)).toISOString()
  const control = {
    /** Fails the reads of the one-open-charge check (they are the only ones that ask for the recipient). */
    failOpenChargeReads: false,
    /** When set, a new claim waits here after its row is on record (two requests at the same moment). */
    afterClaim: null as null | (() => Promise<void>),
    /**
     * When set, the claim of that attempt takes its time (as `now()` of its transaction) and waits here
     * before its row can be read: a transaction that began first and was committed after another one.
     */
    beforeVisible: null as null | ((attemptKey: string) => Promise<void> | undefined),
    wooviDown: false,
  }

  // The reminder of an abandoned checkout the account holds (`email_automation_candidate_state`), kept
  // the way the trigger `queue_email_candidate_from_billing_attempt` (0112) keeps it: it runs on an
  // insert and on an update that names one of `REMINDER_COLUMNS`, whether or not the value changes.
  // tests/deno/onePixChargeDb.ts runs the same steps against the real trigger.
  const reminders = new Map<string, { attemptKey: string; attemptedAt: string }>()
  function announce(row: Row) {
    const owner = String(row.user_id)
    const held = reminders.get(owner)
    if (row.status === 'approved') reminders.delete(owner)
    else if (row.status === 'ignored') { if (held?.attemptKey === row.attempt_key) reminders.delete(owner) }
    else if (!held || String(row.created_at) >= held.attemptedAt) {
      reminders.set(owner, { attemptKey: String(row.attempt_key), attemptedAt: String(row.created_at) })
    }
  }

  function from(table: string) {
    if (table !== 'billing_attempts') throw new Error(`unexpected table ${table}`)
    const filters: Array<(row: Row) => boolean> = []
    let mutation: Row | undefined
    let columns = ''
    let sort: { column: string; ascending: boolean } | undefined
    let cap = Infinity
    const read = () => {
      const hit = rows.filter((row) => filters.every((test) => test(row)))
      if (sort) {
        const { column, ascending } = sort
        hit.sort((a, b) => String(a[column]).localeCompare(String(b[column])) * (ascending ? 1 : -1))
      }
      return hit.slice(0, cap)
    }
    const failed = () => !mutation && control.failOpenChargeReads && columns.includes('beneficiary_user_id')
    const query = {
      select: (value = '') => { columns = value; return query },
      eq: (key: string, value: unknown) => { filters.push((row) => row[key] === value); return query },
      in: (key: string, values: unknown[]) => { filters.push((row) => values.includes(row[key])); return query },
      is: (key: string, value: null) => { filters.push((row) => (row[key] ?? null) === value); return query },
      order: (column: string, options?: { ascending?: boolean }) => { sort = { column, ascending: options?.ascending !== false }; return query },
      limit: (count: number) => { cap = count; return query },
      maybeSingle: async () => failed() ? { data: null, error: { code: 'XX000' } } : { data: read()[0] ?? null, error: null },
      update: (row: Row) => { mutation = row; return query },
      then: (done: (value: { data: Row[] | null; error: unknown }) => unknown) => {
        if (failed()) return Promise.resolve({ data: null, error: { code: 'XX000' } }).then(done)
        const hit = read()
        if (mutation) {
          const announced = Object.keys(mutation).some((column) => REMINDER_COLUMNS.includes(column))
          for (const row of hit) {
            Object.assign(row, mutation)
            if (announced) announce(row)
          }
        }
        return Promise.resolve({ data: hit, error: null }).then(done)
      },
    }
    return query
  }

  const rpc = vi.fn(async (name: string, args: Row): Promise<{ data: unknown; error: unknown }> => {
    if (name !== 'claim_woovi_checkout_attempt') return { data: true, error: null }
    const plan = woovi.wooviPlan(args.p_plan)!
    const row = rows.find((item) => item.attempt_key === args.p_attempt_key)
    if (row) {
      // The claim of an attempt that exists lands only on the row the request read (0132).
      if (row.updated_at !== args.p_expected_updated_at) return { data: { claimed: false }, error: null }
      Object.assign(row, { provider_status: 'CREATING', updated_at: stamp() })
      return { data: { claimed: true, amount: row.amount }, error: null }
    }
    if (args.p_expected_updated_at) return { data: { claimed: false }, error: null }
    const at = stamp()
    await control.beforeVisible?.(String(args.p_attempt_key))
    rows.push({
      provider: 'woovi', attempt_key: args.p_attempt_key, user_id: args.p_user_id, checkout_id: args.p_correlation_id,
      plan: plan.key, status: 'started', provider_status: 'CREATING', amount: plan.amount, payment_id: null,
      beneficiary_user_id: args.p_recipient ? `account-of-${String(args.p_recipient)}` : null,
      gift_message: plan.gift ? woovi.wooviText(args.p_gift_message) ?? null : null, created_at: at, updated_at: at,
    })
    announce(rows[rows.length - 1])
    await control.afterClaim?.()
    return { data: { claimed: true, amount: plan.amount }, error: null }
  })

  // Woovi: one charge per correlation ID. `hold()` keeps the next create pending until `release()`.
  const charges = new Map<string, { globalID: string; status: string; value: number; brCode: string }>()
  const held: Array<() => void> = []
  let holdNext = false
  let serial = 0
  const create = vi.fn(async (_url: string, _appId: string, _path: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as Row
    const correlation = String(body.correlationID)
    const answer = () => {
      if (!charges.has(correlation)) {
        const globalID = `charge-${serial += 1}`
        charges.set(correlation, { globalID, status: 'ACTIVE', value: Number(body.value), brCode: `code-${globalID}` })
      }
      return { charge: { correlationID: correlation, ...charges.get(correlation)! } }
    }
    if (!holdNext) return answer()
    holdNext = false
    return new Promise((done) => { held.push(() => done(answer())) })
  })
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    if (control.wooviDown) return Response.json({ error: 'Unavailable' }, { status: 500 })
    const id = decodeURIComponent(new URL(String(input instanceof Request ? input.url : input)).pathname.split('/').pop() ?? '')
    const charge = charges.get(id)
    if (!charge) return Response.json({ error: 'Cobrança não encontrada' }, { status: 400 })
    return Response.json({ charge: { correlationID: id, ...charge } })
  })
  vi.stubGlobal('fetch', fetchMock)

  const db = { from, rpc, auth: { getUser: async () => ({ data: { user: { id: user, email: 'player@example.invalid' } } }) } }
  const handler = loadEdgeFunction('woovi-checkout', {
    '../_shared/errorLabel.ts': errorLabel,
    'https://esm.sh/@supabase/supabase-js@2.108.2': { createClient: () => db },
    '../_shared/billing.ts': billing,
    '../_shared/brPlans.ts': brPlans,
    '../_shared/membershipRails.ts': membershipRails,
    '../_shared/promoCharges.ts': promoCharges,
    '../_shared/roomGift.ts': roomGift,
    '../_shared/woovi.ts': { ...woovi, wooviApiRequest: create },
  }, { SUPABASE_URL: 'test-only', SUPABASE_ANON_KEY: 'test-only', SUPABASE_SERVICE_ROLE_KEY: 'test-only', WOOVI_APP_ID: 'test-only', WOOVI_API_URL: 'https://api.woovi.com' })

  /** One request to woovi-checkout with the body a page sends. */
  async function request(body: Row) {
    const response = await handler(new Request('https://example.invalid/woovi-checkout', { method: 'POST', body: JSON.stringify(body) }))
    return { status: response.status, body: await response.json() as Row }
  }
  /** One request of a browser that holds `attemptId`. */
  const open = (attemptId: string, plan = 'pix', extra: Row = {}) => request({ plan, attemptId, ...extra })
  const correlationOf = (attemptId: string, owner = account) => `${owner}:${attemptId}`
  return {
    db, rows, rpc, charges, create, fetchMock, control, request, open, correlationOf,
    as: (id: string) => { user = id },
    claimOf: (attemptId: string, owner = account) => rows.find((row) => row.attempt_key === `attempt:${owner}:${attemptId}`),
    chargeOf: (attemptId: string, owner = account) => charges.get(correlationOf(attemptId, owner)),
    /** The attempt the account's abandoned-checkout e-mail is about, if it holds one. */
    reminderOf: (owner = account) => reminders.get(owner)?.attemptKey ?? null,
    payable: () => [...charges.values()].filter((charge) => charge.status === 'ACTIVE'),
    hold: () => { holdNext = true },
    release: () => held.splice(0).forEach((go) => go()),
    /** An open claim written some time ago, as an older checkout left it. */
    seed: (attemptId: string, row: Row = {}, minutesAgo = 10) => {
      const at = new Date(Date.now() - minutesAgo * 60_000).toISOString()
      const claim = {
        provider: 'woovi', attempt_key: `attempt:${account}:${attemptId}`, user_id: account, checkout_id: correlationOf(attemptId),
        plan: 'pix', status: 'started', provider_status: 'ACTIVE', amount: 12, payment_id: null, beneficiary_user_id: null,
        created_at: at, updated_at: at, ...row,
      }
      rows.push(claim)
      announce(claim)
      return claim
    },
  }
}
