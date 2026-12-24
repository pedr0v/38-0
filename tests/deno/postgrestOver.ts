// The part of PostgREST the billing code uses, over one postgres.js transaction. Shared by the
// database suites that run the real billing code against the db:verify database
// (tests/deno/blackFridayBillingDb.ts, tests/deno/wooviRenewalDb.ts, tests/deno/stripeWebhookSavedPeriodDb.ts).
import type { BillingDbClient, BillingDbResult } from '../../supabase/functions/_shared/billing.ts'

export type Row = Record<string, unknown>
export interface Tx { unsafe: (query: string, params?: unknown[]) => Promise<Row[]> }

const IDENT = /^[a-z_][a-z0-9_]*$/

function ident(name: string): string {
  if (!IDENT.test(name)) throw new Error(`unexpected identifier ${name}`)
  return name
}

/** A column of `t`, or a text key of one of its jsonb columns (`context->>lookAt`), as PostgREST takes it. */
function columnOf(column: string): string {
  const [name, key, ...rest] = column.split('->>')
  if (rest.length || (key !== undefined && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(key))) throw new Error(`unexpected column ${column}`)
  return key === undefined ? `t.${ident(name)}` : `(t.${ident(name)}->>'${key}')`
}

function pick(row: Row, columns: string): Row {
  if (columns === '*' || !columns.trim()) return row
  return Object.fromEntries(columns.split(',').map((column) => column.trim()).filter(Boolean).map((column) => [column, row[column]]))
}

function failure(error: unknown): BillingDbResult<never> {
  const err = error as { code?: string; message?: string }
  return { data: null, error: { code: err.code ?? 'unknown', message: err.message ?? String(error) } }
}

/** The part of PostgREST the billing code uses, over one database transaction. */
export function postgrestOver(tx: Tx): BillingDbClient {
  // Each PostgREST request is its own transaction: an error must not abort the next request.
  async function exec(query: string, params: unknown[] = []): Promise<Row[]> {
    await tx.unsafe('savepoint postgrest_request')
    try {
      const rows = await tx.unsafe(query, params)
      await tx.unsafe('release savepoint postgrest_request')
      return rows
    } catch (error) {
      await tx.unsafe('rollback to savepoint postgrest_request')
      throw error
    }
  }
  const signatures = new Map<string, { name: string; type: string }[][]>()
  async function overloads(name: string) {
    if (!signatures.has(name)) {
      const rows = await exec(
        `select pg_get_function_identity_arguments(p.oid) as args from pg_proc p
         join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = $1`,
        [name],
      )
      signatures.set(name, rows.map((row) => String(row.args).split(', ').filter(Boolean).map((arg) => {
        const [argName, ...type] = arg.split(' ')
        return { name: argName, type: type.join(' ') }
      })))
    }
    return signatures.get(name)!
  }
  const text = (value: unknown) => value === null || value === undefined ? null
    : typeof value === 'object' ? JSON.stringify(value) : String(value)

  return {
    from(table: string) {
      const name = ident(table)
      return {
        select(columns = '*') {
          const filters: [string, 'eq' | 'in' | 'lte', unknown][] = []
          const order: string[] = []
          let limit: number | null = null
          const run = async (single: boolean) => {
            const params: unknown[] = []
            const where = filters.map(([column, op, value]) => {
              params.push(op === 'in' ? JSON.stringify((value as unknown[]).map(String)) : String(value))
              if (op === 'in') return `t.${ident(column)}::text in (select jsonb_array_elements_text($${params.length}::text::jsonb))`
              // The billing code compares only timestamps this way.
              if (op === 'lte') return `t.${ident(column)} <= $${params.length}::timestamptz`
              // `eq` also takes a text key of a jsonb column (`context->>trialSweep`).
              return `${columnOf(column)}::text = $${params.length}`
            })
            const query = `select to_jsonb(t) as row from public.${name} t`
              + (where.length ? ` where ${where.join(' and ')}` : '')
              + (order.length ? ` order by ${order.join(', ')}` : '')
              + (limit !== null ? ` limit ${limit}` : '')
            try {
              const rows = (await exec(query, params)).map((row) => pick(row.row as Row, columns))
              return single ? { data: rows[0] ?? null, error: null } : { data: rows, error: null }
            } catch (error) {
              return failure(error)
            }
          }
          const query = {
            eq(column: string, value: unknown) { filters.push([column, 'eq', value]); return query },
            in(column: string, values: readonly unknown[]) { filters.push([column, 'in', values]); return query },
            lte(column: string, value: unknown) { filters.push([column, 'lte', value]); return query },
            order(column: string, options?: Record<string, unknown>) {
              const nulls = options?.nullsFirst === undefined ? '' : options.nullsFirst ? ' nulls first' : ' nulls last'
              order.push(`${columnOf(column)} ${options?.ascending !== false ? 'asc' : 'desc'}${nulls}`)
              return query
            },
            limit(count: number) { limit = count; return query },
            maybeSingle() { return run(true) },
            then<A, B>(resolve: (value: BillingDbResult<Row[]>) => A, reject?: (reason: unknown) => B) {
              return (run(false) as Promise<BillingDbResult<Row[]>>).then(resolve, reject)
            },
          }
          return query
        },
        async insert(row: Row | Row[]) {
          try {
            for (const item of Array.isArray(row) ? row : [row]) {
              const columns = Object.keys(item).map(ident)
              await exec(
                `insert into public.${name} (${columns.join(', ')}) select ${columns.join(', ')}
                 from jsonb_populate_record(null::public.${name}, $1::text::jsonb)`,
                [JSON.stringify(item)],
              )
            }
            return { error: null }
          } catch (error) {
            return failure(error)
          }
        },
        async upsert(row: Row | Row[], options?: Record<string, unknown>) {
          try {
            const conflict = String(options?.onConflict ?? 'id').split(',').map((column) => ident(column.trim()))
            for (const item of Array.isArray(row) ? row : [row]) {
              const columns = Object.keys(item).map(ident)
              const updates = columns.filter((column) => !conflict.includes(column))
              await exec(
                `insert into public.${name} (${columns.join(', ')}) select ${columns.join(', ')}
                 from jsonb_populate_record(null::public.${name}, $1::text::jsonb)
                 on conflict (${conflict.join(', ')}) do ${updates.length
                   ? `update set ${updates.map((column) => `${column} = excluded.${column}`).join(', ')}`
                   : 'nothing'}`,
                [JSON.stringify(item)],
              )
            }
            return { error: null }
          } catch (error) {
            return failure(error)
          }
        },
        update(patch: Row) {
          const filters: [string, 'eq' | 'in' | 'is' | 'lt', unknown][] = []
          // `returning`: the columns of the changed rows to answer with (PostgREST `return=representation`).
          const run = async (returning: string | null) => {
            const columns = Object.keys(patch).map(ident)
            const params: unknown[] = [JSON.stringify(patch)]
            // `eq` and `is` also take a text key of a jsonb column (`context->>subscription`).
            const where = filters.map(([column, op, value]) => {
              if (op === 'is') return `${columnOf(column)} is null`
              params.push(op === 'in' ? JSON.stringify((value as unknown[]).map(String)) : String(value))
              // The billing code compares only timestamps this way.
              if (op === 'lt') return `t.${ident(column)} < $${params.length}::timestamptz`
              return op === 'in'
                ? `t.${ident(column)}::text in (select jsonb_array_elements_text($${params.length}::text::jsonb))`
                : `${columnOf(column)}::text = $${params.length}`
            })
            try {
              const rows = await exec(
                `update public.${name} t set (${columns.join(', ')}) = (select ${columns.map((column) => `r.${column}`).join(', ')}
                 from jsonb_populate_record(null::public.${name}, $1::text::jsonb) r)`
                + (where.length ? ` where ${where.join(' and ')}` : '')
                + (returning !== null ? ' returning to_jsonb(t) as row' : ''),
                params,
              )
              return returning !== null ? { data: rows.map((row) => pick(row.row as Row, returning)), error: null } : { error: null }
            } catch (error) {
              return failure(error)
            }
          }
          const mutation = {
            eq(column: string, value: unknown) { filters.push([column, 'eq', value]); return mutation },
            in(column: string, values: readonly unknown[]) { filters.push([column, 'in', values]); return mutation },
            lt(column: string, value: unknown) { filters.push([column, 'lt', value]); return mutation },
            is(column: string, value: null) {
              if (value !== null) throw new Error('only `is null` is supported')
              filters.push([column, 'is', null])
              return mutation
            },
            select(columns = '*') {
              return {
                then<A, B>(resolve: (value: BillingDbResult<Row[]>) => A, reject?: (reason: unknown) => B) {
                  return (run(columns) as Promise<BillingDbResult<Row[]>>).then(resolve, reject)
                },
              }
            },
            then<A, B>(resolve: (value: BillingDbResult) => A, reject?: (reason: unknown) => B) {
              return run(null).then(resolve, reject)
            },
          }
          return mutation
        },
      }
    },
    async rpc(fn: string, args: Record<string, unknown>) {
      try {
        const given = Object.entries(args).filter(([, value]) => value !== undefined)
        const signature = (await overloads(ident(fn)))
          .find((params) => given.every(([key]) => params.some((param) => param.name === key)))
        if (!signature) throw new Error(`no overload of ${fn} takes ${given.map(([key]) => key).join(', ')}`)
        const params: unknown[] = []
        const named = given.map(([key, value]) => {
          const type = signature.find((param) => param.name === key)!.type
          params.push(text(value))
          return `${ident(key)} => $${params.length}::text::${type}`
        })
        const rows = await exec(`select to_jsonb(public.${ident(fn)}(${named.join(', ')})) as result`, params)
        return { data: rows[0]?.result ?? null, error: null }
      } catch (error) {
        return failure(error)
      }
    },
  } as unknown as BillingDbClient
}
