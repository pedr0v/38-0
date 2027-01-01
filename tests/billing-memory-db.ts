// PostgREST and the billing RPCs in memory, for tests that run the real billing code and the real
// edge entrypoints with only the database and the provider HTTP faked. It is the database of
// tests/double-charge-rails.test.ts taken out into a module, so another suite can use it; that file
// still holds its own copy while a sibling branch rewrites its retry tests, and should import this
// one afterwards.
import { vi } from 'vitest'
import * as brPlans from '../supabase/functions/_shared/brPlans'

const { BR_CHECKOUT_PLANS } = brPlans

export type Row = Record<string, unknown>
export const MEMORY_DB_USER = '00000000-0000-4000-8000-000000021401'

const CONFLICT_KEYS: Record<string, string[]> = {
  billing_attempts: ['provider', 'attempt_key'],
  profiles: ['id'],
  asaas_checkout_sessions: ['checkout_id'],
}

/**
 * PostgREST as the billing code uses it, over tables in memory: filters, order, limit, upsert by
 * the conflict key and updates that change only the rows they match. `timeline` records the grant
 * next to the provider calls, so a test can tell which came first. The grant RPCs do what the SQL
 * does to the profile: one grant per payment, days added to the paid clock (a Pix Automático
 * installment raises it to its own period instead), the provider columns. The Pix claim writes the
 * attempt row woovi-checkout then works on.
 *
 * The member clock follows `grant_billing_entitlement` on one more point: a member with an open
 * clock (`paid` with no `paid_until`, which is a Stripe member) keeps it open through a timed
 * payment, and only the Patrono clock moves. The payment saves where the open clock would end
 * (0273), a gift included (0276). `settle_replaced_stripe_clock` (0274) is the one call that closes the
 * clock, and it counts from that end or the Patrono's. A recovered Asaas payment (`p_recovery`, 0277)
 * counts its period from the payment, fills only the provider ids the profile lacks and leaves
 * `asaas_canceled`. `failing.rpc` makes one RPC answer an error.
 */
export function memoryDb(seed: { profile?: Row; attempts?: Row[]; userId?: string; email?: string } = {}) {
  const userId = seed.userId ?? MEMORY_DB_USER
  const email = seed.email ?? 'member@example.invalid'
  const timeline: string[] = []
  const tables: Record<string, Row[]> = {
    profiles: [{ id: userId, paid: false, paid_until: null, patron_until: null, ...seed.profile }],
    billing_attempts: (seed.attempts ?? []).map((row) => ({ ...row })),
    asaas_checkout_sessions: [],
  }
  const grants = new Set<string>()
  /** Where the open member clock would end without Stripe. */
  let savedUntil: string | null = null
  /** Makes the next read or write of a table fail, like PostgREST answering an error. */
  const failing: { table?: string; op?: 'select' | 'upsert' | 'update'; rpc?: string } = {}
  const rowsOf = (table: string) => (tables[table] ??= [])
  const profile = () => rowsOf('profiles').find((row) => row.id === userId)!
  /** A column, or a text key of a jsonb column (`context->>subscription`), as PostgREST takes it. */
  const cell = (row: Row, column: string) => {
    const [name, key] = column.split('->>')
    if (key === undefined) return row[name]
    const value = (row[name] as Row | null | undefined)?.[key]
    return value === undefined || value === null ? null : typeof value === 'string' ? value : JSON.stringify(value)
  }

  function from(table: string) {
    const filters: ((row: Row) => boolean)[] = []
    let sort: { column: string; ascending: boolean } | undefined
    let max = Number.POSITIVE_INFINITY
    let patch: Row | undefined
    const matching = () => {
      const found = rowsOf(table).filter((row) => filters.every((test) => test(row)))
      if (sort) {
        const { column, ascending } = sort
        found.sort((a, b) => String(a[column] ?? '').localeCompare(String(b[column] ?? '')) * (ascending ? 1 : -1))
      }
      return found.slice(0, max)
    }
    const failed = (op: 'select' | 'upsert' | 'update') => failing.table === table && failing.op === op
    const run = () => {
      if (patch) {
        if (failed('update')) return { data: null, error: { code: 'XX000', message: 'write failed' } }
        const hit = matching()
        hit.forEach((row) => Object.assign(row, patch))
        return { data: hit, error: null }
      }
      if (failed('select')) return { data: null, error: { code: 'XX000', message: 'read failed' } }
      return { data: matching(), error: null }
    }
    const query = {
      select: () => query,
      eq: (column: string, value: unknown) => { filters.push((row) => cell(row, column) === value); return query },
      in: (column: string, values: readonly unknown[]) => { filters.push((row) => values.includes(row[column])); return query },
      is: (column: string, value: null) => { filters.push((row) => (cell(row, column) ?? null) === value); return query },
      // Only times are compared, and every row here holds them as ISO text.
      lte: (column: string, value: unknown) => { filters.push((row) => typeof row[column] === 'string' && String(row[column]) <= String(value)); return query },
      order: (column: string, options?: { ascending?: boolean }) => { sort = { column, ascending: options?.ascending !== false }; return query },
      limit: (count: number) => { max = count; return query },
      maybeSingle: async () => {
        const result = run()
        return { data: result.data?.[0] ?? null, error: result.error }
      },
      update: (row: Row) => { patch = row; return query },
      upsert: async (row: Row) => {
        if (failed('upsert')) return { error: { code: 'XX000', message: 'write failed' } }
        const keys = CONFLICT_KEYS[table] ?? ['id']
        const defined = Object.fromEntries(Object.entries(row).filter(([, value]) => value !== undefined))
        const existing = rowsOf(table).find((item) => keys.every((key) => item[key] === defined[key]))
        const now = new Date().toISOString()
        if (existing) Object.assign(existing, defined)
        else rowsOf(table).push({ created_at: now, updated_at: now, ...defined })
        return { error: null }
      },
      insert: async (row: Row) => { rowsOf(table).push({ ...row }); return { error: null } },
      then: (done: (value: unknown) => unknown, fail?: (reason: unknown) => unknown) => Promise.resolve(run()).then(done, fail),
    }
    return query
  }

  const extend = (clock: unknown, seconds: number) => {
    const from = Math.max(Date.now(), Date.parse(String(clock ?? '')) || 0)
    return new Date(from + seconds * 1000).toISOString()
  }
  /** A Stripe member: the subscription keeps the member clock open, and a timed payment leaves it so. */
  const openClock = (account: Row) => account.paid === true && (account.paid_until === null || account.paid_until === undefined)
  const rpc = vi.fn(async (name: string, args: Row = {}) => {
    if (failing.rpc === name) return { data: null, error: { code: 'XX000', message: 'rpc failed' } }
    if (name === 'grant_asaas_payment') {
      const key = `asaas:${args.p_payment_id}`
      if (grants.has(key)) return { data: false, error: null }
      grants.add(key)
      timeline.push(`grant ${args.p_payment_id}`)
      const patchOf = (args.p_profile_patch ?? {}) as Row
      const account = profile()
      if (args.p_recovery === true) {
        const until = Date.parse(String(args.p_payment_at)) + Number(args.p_access_seconds) * 1000
        const later = (clock: unknown) => new Date(Math.max(until, Date.parse(String(clock ?? '')) || 0)).toISOString()
        Object.assign(account, {
          paid_until: openClock(account) ? null : later(account.paid_until),
          paid: true,
          ...(args.p_tier === 'patron' ? { patron_until: later(account.patron_until) } : {}),
          ...(account.asaas_canceled !== true && until > Date.now() ? { renews_at: args.p_renews_at } : {}),
          asaas_customer_id: account.asaas_customer_id ?? patchOf.asaas_customer_id ?? null,
          asaas_subscription_id: account.asaas_subscription_id ?? patchOf.asaas_subscription_id ?? null,
        })
        return { data: true, error: null }
      }
      if (openClock(account)) savedUntil = extend(savedUntil, Number(args.p_access_seconds))
      Object.assign(account, {
        paid: true,
        paid_until: openClock(account) ? null : extend(account.paid_until, Number(args.p_access_seconds)),
        ...(args.p_tier === 'patron' ? { patron_until: extend(account.patron_until, Number(args.p_access_seconds)) } : {}),
        ...Object.fromEntries(Object.entries(patchOf).filter(([, value]) => value !== undefined && value !== null)),
      })
      return { data: true, error: null }
    }
    if (name === 'grant_billing_entitlement') {
      const key = `${args.p_provider}:${args.p_grant_key}`
      if (grants.has(key)) return { data: false, error: null }
      grants.add(key)
      timeline.push(`grant ${args.p_grant_key}`)
      const account = profile()
      const patchOf = (args.p_profile_patch ?? {}) as Row
      if (args.p_lifetime === true) {
        account.paid = true
        account.paid_until = brPlans.LIFETIME_UNTIL
        if (args.p_tier === 'patron') account.patron_until = brPlans.LIFETIME_UNTIL
      } else {
        // A Pix Automático installment names its period: the clock is the later of the two. Any
        // other payment adds its days after the ones already paid.
        const period = Date.parse(String(patchOf._membership_paid_until ?? ''))
        const grown = (clock: unknown) => Number.isFinite(period)
          ? new Date(Math.max(period, Date.parse(String(clock ?? '')) || 0)).toISOString()
          : extend(clock, Number(args.p_access_seconds))
        if (!openClock(account)) account.paid_until = grown(account.paid_until)
        else savedUntil = grown(savedUntil)
        account.paid = true
        if (args.p_tier === 'patron') account.patron_until = grown(account.patron_until)
      }
      for (const [column, value] of Object.entries(patchOf)) {
        if (!column.startsWith('_') && value !== undefined && value !== null) account[column] = value === 'true' ? true : value === 'false' ? false : value
      }
      return { data: true, error: null }
    }
    if (name === 'claim_woovi_checkout_attempt') {
      const key = String(args.p_attempt_key)
      const existing = rowsOf('billing_attempts').find((row) => row.provider === 'woovi' && row.attempt_key === key)
      if (existing) {
        existing.provider_status = 'CREATING'
        return { data: { claimed: true, amount: existing.amount }, error: null }
      }
      const plan = BR_CHECKOUT_PLANS[args.p_plan as keyof typeof BR_CHECKOUT_PLANS]
      const now = new Date().toISOString()
      rowsOf('billing_attempts').push({
        provider: 'woovi', attempt_key: key, user_id: args.p_user_id, email: args.p_email, checkout_id: args.p_correlation_id,
        plan: plan.key, tier: plan.tier, lifetime: plan.lifetime, amount: args.p_amount, status: 'started', provider_status: 'CREATING',
        created_at: now, updated_at: now,
      })
      return { data: { claimed: true, amount: args.p_amount }, error: null }
    }
    if (name === 'settle_replaced_stripe_clock') {
      const account = profile()
      if (account.stripe_customer_id !== args.p_stripe_customer_id) return { data: null, error: null }
      account.stripe_canceled = true
      if (!openClock(account)) return { data: account.paid_until ?? null, error: null }
      const now = Date.now()
      const credit = Math.max(0, (Date.parse(String(args.p_paid_through ?? '')) || 0) - now)
      const paidFor = [account.patron_until, savedUntil].map((clock) => Date.parse(String(clock ?? '')) || 0)
      account.paid_until = new Date(Math.max(now, ...paidFor) + credit).toISOString()
      timeline.push(`clock ${account.paid_until}`)
      return { data: account.paid_until, error: null }
    }
    if (name === 'mark_woovi_subscription_canceled') {
      const account = profile()
      if (account.woovi_subscription_id === args.p_subscription_id) account.woovi_canceled = true
      return { data: true, error: null }
    }
    return { data: true, error: null }
  })
  const auth = { getUser: async () => ({ data: { user: { id: userId, email } } }) }
  const attempt = (provider: string, key: string) =>
    rowsOf('billing_attempts').find((row) => row.provider === provider && row.attempt_key === key)
  return { from, rpc, auth, tables, timeline, failing, profile, attempt, attempts: () => rowsOf('billing_attempts') }
}

export type MemoryDb = ReturnType<typeof memoryDb>
