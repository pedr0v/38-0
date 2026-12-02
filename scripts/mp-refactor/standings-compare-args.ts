// Command line of standings-compare.ts, kept free of Deno and Postgres so Vitest can test it.
//
// Every check here runs before the compare, so a bad flag costs nothing, except the one that
// needs the compare's result (releaseExplainedUsers), which still runs before any write.

/** Same bound as the multiplayer_standings_read_gate.note check (char_length, migration 0166). */
export const READ_GATE_NOTE_MAX = 500

/**
 * Season windows the compare walks by default (the current and the previous season). A run with
 * fewer compares less than a release vouches for, so --seasons below this is refused.
 */
export const COMPARE_DEFAULT_SEASONS = 2

/**
 * Differences of a window the terminal shows after a dirty compare, under aliases (see
 * plainCompareLines in standings-compare-diagnostic.ts). The user ids themselves go to a file
 * (mismatchReport) and to multiplayer_standings_compare_mismatches, never to the terminal.
 */
export const COMPARE_SAMPLE_SIZE = 20

export interface CompareArgs {
  seasons?: number
  /** --explained-users and the ids of --explained-users-file, together. */
  explainedUsers: Set<string>
  /** Trimmed; present exactly when explainedUsers is not empty. */
  note?: string
  /** --mismatch-ids-file: where a dirty run writes every differing user id. */
  mismatchIdsFile?: string
  /**
   * --diagnostic-dir: present (even empty) when the flag is. The directory is checked by
   * standings-compare-diagnostic.ts, which refuses it without stopping the compare.
   */
  diagnosticDir?: string
}

/** Reads a flag's file; standings-compare.ts passes Deno.readTextFileSync. */
export type ReadText = (path: string) => string

/** User ids separated by commas, spaces or new lines, as --explained-users-file accepts them. */
export function parseUserIds(text: string): string[] {
  return text.split(/[\s,]+/).filter(Boolean)
}

/** The --explained-users-file text for a list of user ids: one per line. */
export function userIdsFileText(userIds: readonly string[]): string {
  return userIds.length > 0 ? `${userIds.join('\n')}\n` : ''
}

/**
 * Default file of a dirty run's differing user ids: in the directory of --diagnostic-dir when
 * the run has one, else in the working directory.
 */
export function defaultMismatchIdsFile(mismatchId: string): string {
  return `standings-compare-mismatch-${mismatchId}.txt`
}

/**
 * The line a dirty run prints: the total and the file with every id (null when it could not be
 * written: then the mismatch row is the only full copy, up to its 1000 ids). No id is printed.
 */
export function mismatchReport(mismatchId: string, differingUserIds: readonly string[], file: string | null) {
  return {
    mismatch: mismatchId,
    differing_users: differingUserIds.length,
    differing_user_ids_file: file,
  }
}

/** Where a dirty run put its ids file, as the line of a run with --diagnostic-dir says it. */
export type MismatchIdsFilePlace = 'diagnostic-dir' | 'mismatch-ids-file' | 'working-directory'

/**
 * The dirty run's line with --diagnostic-dir: the mismatch row and the number of users, without
 * the path of the ids file: only whether it was written, and where (null when it was not).
 */
export function aggregateMismatchReport(report: ReturnType<typeof mismatchReport>, place: MismatchIdsFilePlace) {
  const written = report.differing_user_ids_file !== null
  return {
    mismatch: report.mismatch,
    differing_users: report.differing_users,
    differing_user_ids_file_written: written,
    differing_user_ids_file_in: written ? place : null,
  }
}

/** What stderr says after a dirty run with --diagnostic-dir: the same advice, with no path and no count of ids. */
export const AGGREGATE_MISMATCH_HINT = 'A room caught mid-settlement differs until the sweeper applies its standings: run again within 24 hours '
  + 'with --explained-users-file <the mismatch ids file> and a --note. A release that leaves one user out does not explain the mismatch.'

/** With --diagnostic-dir, the warning of a mismatch ids file that could not be written: no path, no system message. */
export function aggregateIdsFileWarning(mismatchId: string): string {
  return `Could not write the mismatch ids file. The full list is in multiplayer_standings_compare_mismatches.differing_user_ids where id = ${mismatchId}.`
}

function argument(args: readonly string[], name: string): string | undefined {
  const index = args.indexOf(name)
  return index >= 0 ? args[index + 1] : undefined
}

/**
 * Parses and validates the flags. Returns an operator-facing message instead of throwing.
 * readText reads --explained-users-file; without it that flag is refused.
 */
export function parseCompareArgs(args: readonly string[], readText?: ReadText): CompareArgs | { error: string } {
  const seasons = args.includes('--seasons') ? Number(argument(args, '--seasons')) : undefined
  if (seasons !== undefined && !(Number.isInteger(seasons) && seasons >= COMPARE_DEFAULT_SEASONS)) {
    return { error: `--seasons must be a whole number of at least ${COMPARE_DEFAULT_SEASONS} (the default): a release must cover every season the read switch serves.` }
  }
  const explainedUsers = new Set((argument(args, '--explained-users') ?? '').split(',').map((id) => id.trim()).filter(Boolean))
  if (args.includes('--explained-users-file')) {
    const path = argument(args, '--explained-users-file')
    if (!path || !readText) return { error: '--explained-users-file needs the path of a file with the user ids.' }
    let text: string
    try {
      text = readText(path)
    } catch (error) {
      return { error: `--explained-users-file ${path}: ${error instanceof Error ? error.message : String(error)}` }
    }
    const ids = parseUserIds(text)
    if (ids.length === 0) return { error: `--explained-users-file ${path} lists no user id.` }
    for (const id of ids) explainedUsers.add(id)
  }
  const note = argument(args, '--note')?.trim() || undefined
  if ((explainedUsers.size > 0) !== (note !== undefined)) {
    return { error: '--explained-users (or --explained-users-file) and --note go together.' }
  }
  // Postgres char_length counts code points, like the spread below (not UTF-16 units).
  if (note !== undefined && [...note].length > READ_GATE_NOTE_MAX) {
    return { error: `--note has ${[...note].length} characters; the release keeps at most ${READ_GATE_NOTE_MAX}.` }
  }
  if (args.includes('--mismatch-ids-file') && !argument(args, '--mismatch-ids-file')) {
    return { error: '--mismatch-ids-file needs a path.' }
  }
  // Never an error: a compare that cannot keep its diagnostic still has to run (fail-open).
  const diagnosticDir = args.includes('--diagnostic-dir') ? argument(args, '--diagnostic-dir') ?? '' : undefined
  return { seasons, explainedUsers, note, mismatchIdsFile: argument(args, '--mismatch-ids-file'), diagnosticDir }
}

/**
 * After a compare with no unexplained difference: the users the release records as explained, or
 * an operator-facing refusal. Those are the listed users that had a difference in this run, plus
 * the listed users of an open mismatch (recorded in the last 24 hours, see openMismatchUserIds)
 * that no longer differ: a compare that caught a room between the two writer transactions, or
 * waiting for the sweeper, records a mismatch, and the next clean run explains it. Refuses a list
 * that explains nothing, since the release would record a note about nobody.
 */
export function releaseExplainedUsers(
  summary: { differing: number; explainedUserIds: readonly string[] },
  args: Pick<CompareArgs, 'explainedUsers'>,
  openMismatchUsers: ReadonlySet<string>,
): { userIds: string[] } | { error: string } {
  if (summary.differing !== 0 || args.explainedUsers.size === 0) return { userIds: [...summary.explainedUserIds] }
  const userIds = new Set(summary.explainedUserIds)
  for (const user of args.explainedUsers) if (openMismatchUsers.has(user)) userIds.add(user)
  if (userIds.size === 0) {
    return {
      error: 'None of the --explained-users had a difference, nor is in a mismatch of the last 24 hours: the compare is clean without them. '
        + 'Run again without --explained-users and --note to record the release.',
    }
  }
  return { userIds: [...userIds].sort() }
}
