// Postgres connection for the settlement writer (Deno only).
//
// The Edge Functions read their own secret, MP_SETTLEMENT_DB_URL: the Supabase *transaction
// pooler* connection string (port 6543, user postgres.<project-ref>), from Dashboard > Connect >
// Transaction pooler. They never use SUPABASE_DB_URL: the hosted one is the direct connection
// (no pooler) and the CLI cannot set names that start with SUPABASE_, so every isolate would hold
// direct connections next to PostgREST, Auth and Realtime. There is no fallback: without the
// secret settlementSql() throws mp-settlement-no-db-url, the request path fails open to the
// legacy writes and the sweeper answers sweep-failed.
//
// postgres.js runs with prepare: false because the transaction pooler cannot keep prepared
// statements across transactions, and with one connection per isolate. Never log the URL: it
// carries the database password.
//
// The import stays on deno.land/x: npm:postgres@3.4.7 fails `deno check` here because the root
// package.json puts Deno in manual node_modules mode, and adding postgres to package.json (or a
// deno.json with nodeModulesDir) would change the whole project's install for one Deno module.
import postgres from 'https://deno.land/x/postgresjs@v3.4.7/mod.js'
import type { SqlClient } from './writer.ts'

/** Secret with the transaction pooler URL, for the Edge Functions and the operator scripts. */
export const MP_SETTLEMENT_DB_URL = 'MP_SETTLEMENT_DB_URL'

let client: SqlClient | null = null

export function settlementSql(): SqlClient {
  if (client) return client
  const url = Deno.env.get(MP_SETTLEMENT_DB_URL)?.trim() ?? ''
  if (!url) throw new Error('mp-settlement-no-db-url')
  client = connectSettlementSql(url, 1)
  return client
}

/** Edge Functions use settlementSql() (max 1); the backfill, compare and tests pick their pool size. */
export function connectSettlementSql(url: string, max: number): SqlClient {
  return postgres(url, {
    prepare: false,
    max,
    idle_timeout: 20,
    connect_timeout: 10,
    // The writer casts timestamptz and numeric to text in SQL: mp-scoring needs microseconds and
    // exact decimals, which Date and Number would lose.
    onnotice: () => {},
  }) as unknown as SqlClient
}
