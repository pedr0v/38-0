// Full compare of the standings tables with the legacy ranking SQL (issue #1, Phase 1).
//
// The read switch is gated on a clean run of this script over every backfilled window, and the
// shadow period runs it nightly. It only reads the ranking tables. Output: one JSON line per window
// with the number of differing users, plus up to 20 differences. The lines name nobody: a user is
// an alias that lasts the run, a weekend event id too, and a name that differs is shown only as
// "redacted" (standings-compare-diagnostic.ts, plainCompareLines).
//
//   MP_SETTLEMENT_DB_URL=postgres://... deno run --allow-net --allow-env --allow-read --allow-write --allow-import \
//     scripts/mp-refactor/standings-compare.ts [--seasons <n>] [--load-legacy] [--mismatch-ids-file <path>] \
//     [--explained-users <id,id> | --explained-users-file <path>] [--note <text>] \
//     [--diagnostic-dir <absolute directory>]
// MP_SETTLEMENT_DB_URL: the pooler connection string, as for standings-backfill.ts.
//
// A dirty run prints the number of differing users and no id, and writes every one of them, one
// per line, to --mismatch-ids-file (default standings-compare-mismatch-<mismatch id>.txt, in the
// directory of --diagnostic-dir when the run has one, else in the working directory). Explain
// them with --explained-users-file <that file>: a release that leaves one user of the mismatch
// out does not explain it for 0168. The mismatch row keeps the same list (up to 1000 ids) in
// multiplayer_standings_compare_mismatches.differing_user_ids.
//
// After the read switch (migration 0244) the Weekend, goals, assists and competition RPCs read the
// standings themselves, so pass --load-legacy: it loads supabase/rollback/legacy_ranking_reads.sql
// into the scratch schema mp_legacy (needs CREATE on the database) and compares with that.
//
// Exit code 1 when any window differs. Known differences: a room where an account was deleted
// after the settlement (the legacy reads re-rank the room, the frozen scores do not; Pedro's
// decision 4). Explain those by hand: --explained-users (or --explained-users-file, ids separated
// by commas, spaces or new lines) lists the user ids whose differences were checked, --note says why (both required together, note up to 500 characters); those users no
// longer count as differing. If none of them had a difference, nor is in a mismatch of the last
// 24 hours, the run exits 64 and records nothing: run it again without the two flags. --seasons
// below the default (2) is refused: a release must cover every season.
//
// A compare that catches a room in the middle of its settlement (between the writer's two
// transactions, or waiting for the sweeper) records a mismatch for that room's users. Once the
// sweeper applied the standings, run again with those users in --explained-users-file and a --note:
// the run is clean, and its release lists them as explained, which clears the mismatch for 0168.
//
// A run with no unexplained difference writes a release row in multiplayer_standings_read_gate
// (migration 0166). The read switch migration refuses to apply on a database with results unless
// such a row is less than 24 hours old, so run this right before `supabase db push`. A run with
// unexplained differences writes a row in multiplayer_standings_compare_mismatches (user ids, no
// names) and exits 1. The Phase 1 drop (0168) needs a release in each of the last 7 nights and no
// mismatch left unexplained: a mismatch counts as explained only when a release within the next
// 24 hours lists every one of its users in --explained-users. Run it at the same hour every
// night: the nights are 24-hour slots counted back from the drop.
//
// --diagnostic-dir <absolute directory, outside any git work tree> keeps every difference of the
// run in a private file there (aliases instead of user ids, no names) and makes the terminal
// print counts only: no ids, no values, no paths. The ids file goes there too, unless
// --mismatch-ids-file places it. It changes nothing else: same exit code, same mismatch and
// release rows, same text in the ids file. See standings-compare-diagnostic.ts.
import { seasonWindowAt, type SeasonWindow } from '../../supabase/functions/_shared/mpScoring/index.ts'
import {
  compareArenaWindow,
  compareCompetitionRanking,
  compareSeasonWindow,
  compareStatRanking,
  compareWeekendEvent,
  type LegacySchema,
  type StandingsDiff,
} from '../../supabase/functions/_shared/mpSettlement/compare.ts'
import { connectSettlementSql, MP_SETTLEMENT_DB_URL } from '../../supabase/functions/_shared/mpSettlement/postgres.ts'
import { MP_SCORING_FORMULA_VERSION } from '../../supabase/functions/_shared/mpSettlement/compute.ts'
import type { SqlClient } from '../../supabase/functions/_shared/mpSettlement/writer.ts'
import {
  AGGREGATE_MISMATCH_HINT,
  aggregateIdsFileWarning,
  aggregateMismatchReport,
  defaultMismatchIdsFile,
  mismatchReport,
  parseCompareArgs,
  releaseExplainedUsers,
  userIdsFileText,
} from './standings-compare-args.ts'
import {
  comparatorSources, openCompareDiagnostic, plainCompareLines, type CompareDiagnostic, type DiagnosticOutcome,
} from './standings-compare-diagnostic.ts'
import { LEGACY_READS_PATH, legacyReadsSql } from './legacy-reads.mjs'

/**
 * Loads the legacy bodies of the shims into the scratch schema mp_legacy (see legacy-reads.mjs).
 * Drop it with `drop schema mp_legacy cascade`.
 */
export async function loadLegacyReads(sql: SqlClient): Promise<void> {
  const text = legacyReadsSql(await Deno.readTextFile(LEGACY_READS_PATH))
  const simple = sql as unknown as { unsafe(query: string): { simple(): Promise<unknown> } }
  await simple.unsafe(text).simple()
}

export interface CompareSummary {
  windows: number
  differing: number
  /** Users left out of `differing` because the operator explained their differences. */
  explainedUsers: number
  windowNames: string[]
  /** Distinct users with an unexplained difference, sorted. */
  differingUserIds: string[]
  /** Distinct explained users that had a difference, sorted (explainedUsers of them). */
  explainedUserIds: string[]
}

/** Same bound as multiplayer_standings_compare_mismatches.differing_user_ids (migration 0166). */
export const MISMATCH_USER_IDS_MAX = 1000

export interface CompareRelease {
  /** Schema of the legacy bodies the standings were compared with. */
  legacySchema: 'public' | 'mp_legacy'
  /** Required when summary.explainedUsers > 0. */
  note?: string
}

/**
 * Records a clean compare in multiplayer_standings_read_gate: the release the read switch
 * migration checks. Refuses a summary with any unexplained difference. Returns the row id.
 */
export async function recordRelease(sql: SqlClient, summary: CompareSummary, release: CompareRelease): Promise<string> {
  if (summary.differing !== 0) throw new Error('mp-read-gate-differing')
  if (summary.windows <= 0) throw new Error('mp-read-gate-no-windows')
  const note = release.note?.trim() || null
  if ((summary.explainedUsers > 0) !== (note !== null)) throw new Error('mp-read-gate-note')
  if (summary.explainedUserIds.length !== summary.explainedUsers) throw new Error('mp-read-gate-explained-ids')
  const [row] = await sql.unsafe(`
    insert into public.multiplayer_standings_read_gate
      (windows, window_names, differing, explained_users, note, formula_version, legacy_schema, explained_user_ids)
    values ($1::integer, array(select jsonb_array_elements_text($2::text::jsonb)), 0, $3::integer, $4, $5::smallint, $6,
      array(select jsonb_array_elements_text($7::text::jsonb))::uuid[])
    returning id::text as id`,
  [String(summary.windows), JSON.stringify(summary.windowNames), String(summary.explainedUsers), note,
    String(MP_SCORING_FORMULA_VERSION), release.legacySchema, JSON.stringify(summary.explainedUserIds)])
  return String(row.id)
}

/**
 * Records a compare with unexplained differences in multiplayer_standings_compare_mismatches, so
 * the Phase 1 drop gate (0168) sees the dirty night. Keeps the first MISMATCH_USER_IDS_MAX user
 * ids; a mismatch with more users can never be explained. Returns the row id.
 */
export async function recordMismatch(
  sql: SqlClient,
  summary: CompareSummary,
  legacySchema: CompareRelease['legacySchema'],
): Promise<string> {
  if (summary.differing <= 0 || summary.differingUserIds.length === 0) throw new Error('mp-compare-mismatch-clean')
  const [row] = await sql.unsafe(`
    insert into public.multiplayer_standings_compare_mismatches
      (windows, window_names, differing, differing_users, differing_user_ids, formula_version, legacy_schema)
    values ($1::integer, array(select jsonb_array_elements_text($2::text::jsonb)), $3::integer, $4::integer,
      array(select jsonb_array_elements_text($5::text::jsonb))::uuid[], $6::smallint, $7)
    returning id::text as id`,
  [String(summary.windows), JSON.stringify(summary.windowNames), String(summary.differing),
    String(summary.differingUserIds.length), JSON.stringify(summary.differingUserIds.slice(0, MISMATCH_USER_IDS_MAX)),
    String(MP_SCORING_FORMULA_VERSION), legacySchema])
  return String(row.id)
}

/**
 * Users of the mismatches recorded in the last 24 hours: the ones a release can still explain
 * for the Phase 1 drop gate (0168), which accepts a release within 24 hours of the mismatch.
 */
export async function openMismatchUserIds(sql: SqlClient, now?: string): Promise<Set<string>> {
  const rows = await sql.unsafe(`
    select distinct unnest(mismatch.differing_user_ids)::text as user_id
    from public.multiplayer_standings_compare_mismatches mismatch
    where mismatch.checked_at > coalesce($1::text::timestamptz, now()) - interval '24 hours'
      and mismatch.checked_at <= coalesce($1::text::timestamptz, now())`, [now ?? null])
  return new Set(rows.map((row) => String(row.user_id)))
}

/**
 * The summary a release records once releaseExplainedUsers settled who is explained: the users
 * of this run plus the users of open mismatches the operator listed.
 */
export function withExplainedUsers(summary: CompareSummary, userIds: readonly string[]): CompareSummary {
  return { ...summary, explainedUsers: userIds.length, explainedUserIds: [...userIds] }
}

function seasonWindows(now: string, seasons: number): SeasonWindow[] {
  const windows = [seasonWindowAt(now)]
  while (windows.length < seasons) {
    const previous = seasonWindowAt(new Date(Date.parse(windows[windows.length - 1].seasonStart) - 1).toISOString())
    if (previous.seasonKey === windows[windows.length - 1].seasonKey) break
    windows.push(previous)
  }
  return windows
}

export async function runCompare(
  sql: SqlClient,
  options: {
    seasons?: number
    now?: string
    legacy?: LegacySchema
    log?: (line: string) => void
    explainedUsers?: ReadonlySet<string>
    /** --diagnostic-dir: takes every difference of each window and gives the lines to print instead. */
    diagnostic?: Pick<CompareDiagnostic, 'window'>
  } = {},
): Promise<CompareSummary> {
  const log = options.log ?? ((line: string) => console.log(line))
  const legacy = options.legacy ?? 'public'
  // Without --diagnostic-dir: a line per window with a sample of its differences, under aliases.
  const lines = options.diagnostic ?? plainCompareLines()
  const explainedUsers = options.explainedUsers ?? new Set<string>()
  const checks: Array<[string, () => Promise<StandingsDiff[]>]> = []
  for (const window of seasonWindows(options.now ?? new Date().toISOString(), options.seasons ?? 2)) {
    checks.push([`season:${window.seasonKey}`, () => compareSeasonWindow(sql, window)])
    checks.push([`arena:${window.seasonKey}`, () => compareArenaWindow(sql, window)])
  }
  for (const event of await sql.unsafe(`select id from public.weekend_league_events order by starts_at`)) {
    const id = String(event.id)
    checks.push([`weekend:${id}`, () => compareWeekendEvent(sql, id, legacy)])
  }
  checks.push(['goals', () => compareStatRanking(sql, 'goals', legacy)])
  checks.push(['assists', () => compareStatRanking(sql, 'assists', legacy)])
  for (const row of await sql.unsafe(`select distinct competition from public.multiplayer_results order by 1`)) {
    const competition = String(row.competition)
    checks.push([`competition:${competition}`, () => compareCompetitionRanking(sql, competition, legacy)])
  }
  let differing = 0
  const explained = new Set<string>()
  const differingUsers = new Set<string>()
  for (const [name, check] of checks) {
    const all = await check()
    const diffs = all.filter((diff) => !explainedUsers.has(diff.userId))
    const explainedHere = new Set(all.filter((diff) => explainedUsers.has(diff.userId)).map((diff) => diff.userId))
    for (const user of explainedHere) explained.add(user)
    const users = new Set(diffs.map((diff) => diff.userId))
    for (const user of users) differingUsers.add(user)
    if (users.size > 0) differing++
    for (const line of lines.window(name, all, explainedUsers)) log(line)
  }
  return {
    windows: checks.length,
    differing,
    explainedUsers: explained.size,
    windowNames: checks.map(([name]) => name),
    differingUserIds: [...differingUsers].sort(),
    explainedUserIds: [...explained].sort(),
  }
}

/** True once migration 0244 replaced the ranking RPCs with reads of the standings. */
export async function readSwitchApplied(sql: SqlClient): Promise<boolean> {
  const [row] = await sql.unsafe(`
    select to_regprocedure('public.multiplayer_season_standings_rows(timestamptz,timestamptz,text,uuid)') is not null as applied`)
  return row.applied === true
}

/**
 * After recordMismatch: writes every differing user id to the file (one per line) and returns the
 * line the terminal prints, with the total and the file. A failed write leaves the file out
 * (null) and says where else the list is; it never hides the mismatch.
 */
export async function reportMismatch(
  mismatchId: string,
  differingUserIds: readonly string[],
  file: string,
  writeText: (path: string, text: string) => Promise<void>,
  warn: (line: string) => void = (line) => console.error(line),
): Promise<ReturnType<typeof mismatchReport>> {
  try {
    await writeText(file, userIdsFileText(differingUserIds))
    return mismatchReport(mismatchId, differingUserIds, file)
  } catch (error) {
    warn(`Could not write ${file} (${error instanceof Error ? error.message : String(error)}). The full list is in `
      + `multiplayer_standings_compare_mismatches.differing_user_ids where id = ${mismatchId}.`)
    return mismatchReport(mismatchId, differingUserIds, null)
  }
}

if (import.meta.main) {
  // Flags first: a bad flag must not cost a full compare.
  const args = parseCompareArgs(Deno.args, (path) => Deno.readTextFileSync(path))
  if ('error' in args) {
    console.error(args.error)
    Deno.exit(64)
  }
  // Same variable as the Edge Functions' secret (postgres.ts). Never printed: it carries the password.
  const url = Deno.env.get(MP_SETTLEMENT_DB_URL)?.trim()
  if (!url) {
    console.error(`Set ${MP_SETTLEMENT_DB_URL} (the pooler connection string).`)
    Deno.exit(64)
  }
  // After 0244 the public RPCs read the standings; the old bodies are loaded into mp_legacy.
  const loadLegacy = Deno.args.includes('--load-legacy')
  const legacySchema: LegacySchema = loadLegacy ? 'mp_legacy' : 'public'
  // Before the compare, and never a reason to stop it: a refused directory is one line at the end.
  const diagnostic = args.diagnosticDir === undefined ? null : await openCompareDiagnostic(args.diagnosticDir, {
    formulaVersion: MP_SCORING_FORMULA_VERSION, legacySchema, sources: await comparatorSources(),
  })
  const sql = connectSettlementSql(url, 2)
  let exitCode = 0
  const outcome: DiagnosticOutcome = { complete: false, exitCode: null, mismatch: null, release: null }
  try {
    if (!loadLegacy && await readSwitchApplied(sql)) {
      // After 0244 the public RPCs read the standings: comparing with them proves nothing.
      console.error('The read switch (0244) is applied: pass --load-legacy.')
      exitCode = 64
    } else {
      if (loadLegacy) await loadLegacyReads(sql)
      const summary = await runCompare(sql, {
        seasons: args.seasons, legacy: legacySchema, explainedUsers: args.explainedUsers, diagnostic: diagnostic ?? undefined,
      })
      outcome.complete = true
      console.log(JSON.stringify({ windows: summary.windows, differing: summary.differing, explained_users: summary.explainedUsers }))
      if (summary.differing > 0) {
        // Evidence of the dirty night for the Phase 1 drop gate (0168).
        const id = await recordMismatch(sql, summary, legacySchema)
        outcome.mismatch = id
        // The ids file: where --mismatch-ids-file says; else in the directory of --diagnostic-dir,
        // which outlives the working directory; else (no flag, or a directory it refused) here.
        const kept = args.mismatchIdsFile === undefined ? diagnostic?.mismatchIdsFile(id) ?? null : null
        // With --diagnostic-dir: same row and same list, but the terminal names neither an id nor a path.
        const report = await reportMismatch(id, summary.differingUserIds, args.mismatchIdsFile ?? kept?.path ?? defaultMismatchIdsFile(id),
          kept ? (_path, text) => kept.write(text) : (path, text) => Deno.writeTextFile(path, text),
          diagnostic ? () => console.error(aggregateIdsFileWarning(id)) : undefined)
        console.log(JSON.stringify(diagnostic
          ? aggregateMismatchReport(report, args.mismatchIdsFile !== undefined ? 'mismatch-ids-file' : kept ? 'diagnostic-dir' : 'working-directory')
          : report))
        console.error(diagnostic ? AGGREGATE_MISMATCH_HINT : 'A room caught mid-settlement differs until the sweeper applies its standings: run again within 24 hours '
          + `with --explained-users-file ${report.differing_user_ids_file ?? '<file>'} and a --note. The terminal shows no user id, `
          + `and a release that leaves one of the ${report.differing_users} out does not explain the mismatch.`)
        exitCode = 1
      } else {
        const open = args.explainedUsers.size > 0 ? await openMismatchUserIds(sql) : new Set<string>()
        const explanation = releaseExplainedUsers(summary, args, open)
        if ('error' in explanation) {
          console.error(explanation.error)
          exitCode = 64
        } else {
          const id = await recordRelease(sql, withExplainedUsers(summary, explanation.userIds), { legacySchema, note: args.note })
          outcome.release = id
          console.log(JSON.stringify({ release: id, explained_users: explanation.userIds.length }))
        }
      }
    }
    outcome.exitCode = exitCode
  } finally {
    try {
      // After the rows are written, so the export names them; also when an error ended the run.
      if (diagnostic) console.log(await diagnostic.finish(outcome))
    } finally {
      try {
        if (loadLegacy) await sql.unsafe(`drop schema if exists mp_legacy cascade`)
      } finally {
        await (sql as unknown as { end(): Promise<void> }).end()
      }
    }
  }
  Deno.exit(exitCode)
}
