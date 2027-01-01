// Database access of mp-api: Hyperdrive in front of Postgres, plain SQL through postgres.js
// (issue #1, "Database access rule").
//
// Two Hyperdrive configs, two roles:
//   - HYPERDRIVE connects as mp_api_reader (migration 0243): read-only, a 5 s statement timeout,
//     and grants on the standings and the ranking boards only (the read API), plus EXECUTE on
//     functions that answer for the tables it cannot read: the room tickets (0245), the room
//     limits and lists (0250, 0251), the account check (0255) and the counts of the volume alert
//     (0281 to 0283);
//   - HYPERDRIVE_WRITER connects as mp_api_writer (migrations 0246 and 0247): the room directory
//     and its members, and what settling a room writes (its settlement row, its results, the
//     standings of its players, its head-to-head rows), plus durable ticket preparation (0255).
//     Its config must not cache: admission and the effect sink need current data
//     (`npm run mp:hyperdrive` creates both with `--caching-disabled`).
// A Worker may not keep a socket from one request to the next, so each request (or RPC call) opens
// its own client and closes it after the answer; Hyperdrive keeps the pool to the database, so that
// costs no new database connection.
//
// Never log the connection string or a query parameter: the callers log the error class only.
import postgres from 'postgres'
import type { Env } from './env.ts'
import type { EffectDb, EffectSql } from './roomEffects.ts'
import type { ReadSql } from './seasonRanking.ts'
import { errorName } from '../../../supabase/functions/_shared/errorLabel.ts'

export type ReadDb = { sql: ReadSql; close: () => Promise<void> }

function open(connectionString: string): { sql: unknown; close: () => Promise<void> } {
  const sql = postgres(connectionString, {
    // One request runs its statements one after the other (a read, an effect, or the two
    // transactions of a settlement).
    max: 1,
    // No type lookup round trip at connect: the statements cast what they need to text.
    fetch_types: false,
    connect_timeout: 5,
    onnotice: () => {},
  })
  return {
    sql,
    close: async () => {
      try {
        await sql.end({ timeout: 1 })
      } catch (error) {
        // The answer is already out; a failed close only loses this client.
        console.warn(JSON.stringify({ evt: 'mp-api-db-close-error', error: errorName(error) }))
      }
    },
  }
}

/** A client for one request, or null when this deploy has no Hyperdrive binding. */
export function openReadDb(env: Env): ReadDb | null {
  const connectionString = env.HYPERDRIVE?.connectionString
  if (!connectionString) return null
  const { sql, close } = open(connectionString)
  return { sql: sql as ReadSql, close }
}

/** A writer client for one request or effect, or null when this deploy has no writer binding. */
export function openWriteDb(env: Env): EffectDb | null {
  const connectionString = env.HYPERDRIVE_WRITER?.connectionString
  if (!connectionString) return null
  const { sql, close } = open(connectionString)
  return { sql: sql as EffectSql, close }
}
