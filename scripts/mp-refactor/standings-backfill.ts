// Standings backfill and rescore (issue #1, Phase 1). Uses the settlement writer's own procedure
// (supabase/functions/_shared/mpSettlement/writer.ts), so a backfilled row and a live row are
// computed the same way, under the same upsert guard. Safe to run while rooms settle: freezes
// lock rooms in a fixed order, and a standings row only moves forward in
// (formula_version, results_counted).
//
// Backfill (run once after migration 0166, with MP_STANDINGS_WRITE=shadow already live):
//   MP_SETTLEMENT_DB_URL=postgres://... deno run --allow-net --allow-env --allow-read --allow-import \
//     scripts/mp-refactor/standings-backfill.ts
// MP_SETTLEMENT_DB_URL is the operator's copy of the Dashboard > Connect > Transaction pooler
// string (the session pooler on port 5432 works too); the script opens up to 4 connections.
//
// Rescore (after a scoring formula change that bumped MP_SCORING_FORMULA_VERSION to N, and after
// the Edge Functions with that change are live):
//   ... scripts/mp-refactor/standings-backfill.ts --rescore N
// It rewrites the frozen columns of every result with an older formula_version, then rebuilds every
// window below with version N. Standings rows of version N win over older ones by the guard.
//
// Results leaving a window: the standings guard only moves forward in (formula_version,
// results_counted), so an operation that removes or moves results out of a window (for example
// moving results to another season, as migrations 0155 and 0158 did) leaves the old, larger rows
// in place. After such an operation, bump MP_SCORING_FORMULA_VERSION and run --rescore N.
//
// Windows: daily stats and competition weeks from all history (the 'all' period is all-time);
// season and Arena standings for the current and previous season (--seasons to change); every
// Weekend event. Options: --freeze-only, --standings-only, --seasons <n>, --batch-rooms <n>,
// --batch-users <n>. Output: counts only (no names or e-mails).
import { MP_SCORING_FORMULA_VERSION, standingsKeyId } from '../../supabase/functions/_shared/mpSettlement/compute.ts'
import { connectSettlementSql, MP_SETTLEMENT_DB_URL } from '../../supabase/functions/_shared/mpSettlement/postgres.ts'
import { backfillKeys, freezeNextRooms, rebuildKey, type SqlClient } from '../../supabase/functions/_shared/mpSettlement/writer.ts'

export interface BackfillOptions {
  freeze?: boolean
  standings?: boolean
  rescore?: number | null
  seasons?: number
  batchRooms?: number
  batchUsers?: number
  now?: string
  log?: (line: string) => void
}

export async function runBackfill(sql: SqlClient, options: BackfillOptions = {}): Promise<{ frozenRows: number; keys: number; users: number }> {
  const log = options.log ?? ((line: string) => console.log(line))
  const formulaVersion = options.rescore ?? MP_SCORING_FORMULA_VERSION
  if (options.rescore != null && options.rescore !== MP_SCORING_FORMULA_VERSION) {
    throw new Error(`--rescore ${options.rescore} needs mp-scoring with MP_SCORING_FORMULA_VERSION = ${options.rescore} (this checkout has ${MP_SCORING_FORMULA_VERSION})`)
  }
  let frozenRows = 0
  if (options.freeze !== false) {
    for (;;) {
      const batch = await freezeNextRooms(sql, options.batchRooms ?? 200, { formulaVersion, force: options.rescore != null })
      if (batch.rooms === 0) break
      frozenRows += batch.rows
      log(`froze ${batch.rows} results in ${batch.rooms} rooms`)
    }
  }
  let users = 0
  let keyCount = 0
  if (options.standings !== false) {
    const keys = await backfillKeys(sql, options.now ?? new Date().toISOString(), { seasons: options.seasons })
    for (const key of keys) {
      const count = await rebuildKey(sql, key, { formulaVersion, batchUsers: options.batchUsers })
      users += count
      keyCount++
      log(`${standingsKeyId(key)}: ${count} users`)
    }
  }
  return { frozenRows, keys: keyCount, users }
}

function option(args: string[], name: string): string | null {
  const index = args.indexOf(name)
  return index >= 0 && args[index + 1] ? args[index + 1] : null
}

if (import.meta.main) {
  const args = Deno.args
  // Same variable as the Edge Functions' secret (postgres.ts). Never printed: it carries the password.
  const url = Deno.env.get(MP_SETTLEMENT_DB_URL)?.trim()
  if (!url) {
    console.error(`Set ${MP_SETTLEMENT_DB_URL} (the pooler connection string).`)
    Deno.exit(64)
  }
  const sql = connectSettlementSql(url, 4)
  const rescore = option(args, '--rescore')
  const seasons = option(args, '--seasons')
  const batchRooms = option(args, '--batch-rooms')
  const batchUsers = option(args, '--batch-users')
  try {
    const summary = await runBackfill(sql, {
      freeze: !args.includes('--standings-only'),
      standings: !args.includes('--freeze-only'),
      rescore: rescore == null ? null : Number(rescore),
      seasons: seasons == null ? undefined : Number(seasons),
      batchRooms: batchRooms == null ? undefined : Number(batchRooms),
      batchUsers: batchUsers == null ? undefined : Number(batchUsers),
    })
    console.log(JSON.stringify(summary))
  } finally {
    await (sql as unknown as { end(): Promise<void> }).end()
  }
}
