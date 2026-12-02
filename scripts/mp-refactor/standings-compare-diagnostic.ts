// Diagnostic export of standings-compare.ts: every difference of a compare, kept in a private
// directory, while the terminal (and the cron log) shows only counts.
//
// Why: the nightly compare prints at most COMPARE_SAMPLE_SIZE differences per window, in one line
// per window. A log that keeps a bounded part of each line (the operator's cron keeps 300
// characters) holds one complete difference per window, and the rest of the run's evidence goes
// away with the working directory. tests/mp-standings-compare-diagnostic.test.ts reproduces it.
//
// Opt-in: --diagnostic-dir <absolute directory outside any git work tree>. With the flag:
//
// - stdout and stderr carry counts only: per window, per field, and one line about the export.
//   No user id, no name, no value, no path. A weekend event id in a window name is shown as an
//   alias. Every line stays far below 300 characters.
// - one JSON file per run that found a difference (explained or not) holds every difference by
//   window, field and user alias, with the time, the versions and the outcome of the run.
//   Names are never written ("name differs" is the presence of the delta), nor is any value that
//   is not a number, a boolean or present/missing.
// - the alias of a user is the first hex digits of HMAC-SHA256(key, user id). The key is a random
//   file in the same directory (standings-compare-alias.key), created at the first run: the same
//   user has the same alias in every window and in every export written while the key stays, and
//   who holds the key and a user id (multiplayer_standings_compare_mismatches.differing_user_ids,
//   the --mismatch-ids-file) finds the alias with aliasOf. Losing the key loses only that link
//   between two exports: it is not a credential of anything.
// - the directory must be 0700 and owned by the user that runs the compare; the files are 0600,
//   written to a temporary name, synced and then linked to their final name (never over a file).
// - retention: an export leaves after DIAGNOSTIC_KEEP_DAYS, or when more than
//   DIAGNOSTIC_KEEP_FILES are kept, or when they pass DIAGNOSTIC_KEEP_BYTES together. The clean-up
//   runs at the end of every run with the flag, removes only regular files of this user whose
//   name it wrote itself, directly in the directory, and never follows a link.
// - the file with the user ids of a dirty run (--mismatch-ids-file) goes into the same directory,
//   0600, when the flag does not place it: the working directory of the nightly run does not
//   outlive it. It leaves DIAGNOSTIC_KEEP_DAYS after it was written, by the same clean-up. With
//   it the directory holds real user ids beside the alias key: whoever reads the directory can
//   tell which alias is which user. That is what 0700 is for; never copy the directory whole.
//
// Fail-open: nothing here changes what the compare decides. A directory it refuses, a write that
// fails or a clean-up that fails is one line of the output (a reason code, never a path); the
// exit code, the mismatch row and the release row are the same as without the flag, and so is
// the text of the ids file. A refused directory leaves that file where it goes without the flag
// (the working directory). The differences are then only in the counts of that run: run it again.
//
// Without the flag (plainCompareLines): the lines keep the shape they always had, one per window
// with a sample of its differences, but name nobody. A user is an alias under a key that lives
// only as long as the run: the same user has the same alias in every window of that run, and no
// other run can be matched with it. (The alias is not lengthened as in an export: two users of
// one run sharing its DIAGNOSTIC_ALIAS_HEX digits is too rare to pay a second pass for.) A weekend
// event id is an alias too, and the values follow the same rule as the file: a name is only "it
// differs". Who needs to know which user it was reads the ids file, or runs with the flag.
//
// Runs under Deno (the compare) and under Node (Vitest), so it uses the node: modules both have.
import { Buffer } from 'node:buffer'
import { createHash, createHmac, randomBytes } from 'node:crypto'
import { link, lstat, mkdir, open, readdir, readFile, realpath, rename, unlink } from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { StandingsDiff } from '../../supabase/functions/_shared/mpSettlement/compare.ts'
import { COMPARE_SAMPLE_SIZE, defaultMismatchIdsFile } from './standings-compare-args.ts'

export const DIAGNOSTIC_SCHEMA_VERSION = 1

/** Two rounds of the seven nights the Phase 1 drop gate (0168) looks back. */
export const DIAGNOSTIC_KEEP_DAYS = 14
/** One a night for the days above, with room for runs by hand. */
export const DIAGNOSTIC_KEEP_FILES = 30
export const DIAGNOSTIC_KEEP_BYTES = 256 * 1024 * 1024
/** A temporary file older than this belongs to a run that died. */
export const DIAGNOSTIC_TEMP_MAX_AGE_MS = 60 * 60 * 1000

export const DIAGNOSTIC_ALIAS_KEY_FILE = 'standings-compare-alias.key'
/** Hex digits of an alias; an export uses more when two of its users would share one. */
export const DIAGNOSTIC_ALIAS_HEX = 12

const EXPORT_PREFIX = 'standings-compare-diagnostic-'
const EXPORT_NAME = /^standings-compare-diagnostic-(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z-[0-9a-f]{8}\.json$/
/** defaultMismatchIdsFile of a mismatch row (its id is a bigint). */
const IDS_NAME = /^standings-compare-mismatch-\d{1,19}\.txt$/
const TEMP_NAME = /^\.(?:standings-compare-diagnostic-\d{8}T\d{6}Z-[0-9a-f]{8}\.json|standings-compare-diagnostic-probe|standings-compare-alias\.key|standings-compare-mismatch-\d{1,19}\.txt)\.tmp-[0-9a-f]{8}$/
const ALIAS_KEY_TEXT = /^[0-9a-f]{64}\n?$/
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
/** What a compared value may look like to be written: a number, a boolean, or a row's presence. */
const SAFE_VALUE = /^(?:-?\d{1,18}(?:\.\d{1,12})?|true|false|t|f|present|missing)$/
/** Fields whose values are never written, whatever they look like. */
const NAME_FIELDS = new Set(['display_name'])

export type DiagnosticRefusal =
  | 'not-absolute' | 'inside-git' | 'symlink' | 'not-a-directory' | 'mode' | 'owner' | 'key-invalid' | `io-${string}`

export interface DiagnosticDir {
  /** The directory, with its links resolved. */
  dir: string
  /** Owner of the directory and of what this run writes in it. */
  uid: number
  key: Uint8Array
  /** Tells two exports made with the same key from two made with different ones. Not the key. */
  keyId: string
}

export interface DiagnosticLimits {
  keepDays: number
  keepFiles: number
  keepBytes: number
  tempMaxAgeMs: number
}

export const DIAGNOSTIC_LIMITS: DiagnosticLimits = {
  keepDays: DIAGNOSTIC_KEEP_DAYS,
  keepFiles: DIAGNOSTIC_KEEP_FILES,
  keepBytes: DIAGNOSTIC_KEEP_BYTES,
  tempMaxAgeMs: DIAGNOSTIC_TEMP_MAX_AGE_MS,
}

/** The alias of a user ('u') or of a weekend event ('e') under a key. */
export function aliasOf(key: Uint8Array, kind: 'u' | 'e', id: string, hex: number = DIAGNOSTIC_ALIAS_HEX): string {
  return `${kind}-${createHmac('sha256', key).update(`${kind}:${id.toLowerCase()}`).digest('hex').slice(0, hex)}`
}

/** A window name as the terminal and the export show it: ids as aliases, bounded, plain characters. */
export function windowLabel(key: Uint8Array, name: string): string {
  return name.replace(UUID, (id) => aliasOf(key, 'e', id)).replace(/[^A-Za-z0-9_:.-]/g, '_').slice(0, 80)
}

function fieldLabel(field: string): string {
  return field.replace(/[^A-Za-z0-9_()-]/g, '_').slice(0, 40)
}

/** A reason code for a failure: the errno name, never the message (it may hold a path). */
function ioReason(error: unknown): DiagnosticRefusal {
  const code = (error as { code?: unknown } | null)?.code
  return `io-${typeof code === 'string' && /^[A-Z0-9_]{1,24}$/.test(code) ? code : 'error'}`
}

function hex8(): string {
  return randomBytes(4).toString('hex')
}

async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path)
    return true
  } catch (error) {
    // ENOTDIR: a name under something that is a file.
    const code = (error as { code?: unknown }).code
    if (code === 'ENOENT' || code === 'ENOTDIR') return false
    throw error
  }
}

/** True when the directory, or one above it, is a git work tree or sits inside a .git directory. */
async function insideGit(path: string): Promise<boolean> {
  let at = path
  // The directory may not exist yet: start from the nearest one that does.
  while (!(await exists(at))) {
    const up = dirname(at)
    if (up === at) return false
    at = up
  }
  at = await realpath(at)
  for (;;) {
    if (await exists(join(at, '.git'))) return true
    const up = dirname(at)
    if (up === at) return false
    at = up
  }
}

/** Writes a new 0600 file under a temporary name, synced. The caller links or removes it. */
async function writeTemp(dir: string, base: string, text: string): Promise<{ path: string; uid: number }> {
  const path = join(dir, `.${base}.tmp-${hex8()}`)
  const handle = await open(path, 'wx', 0o600)
  try {
    await handle.writeFile(text)
    await handle.sync()
    return { path, uid: (await handle.stat()).uid }
  } catch (error) {
    await unlink(path).catch(() => {})
    throw error
  } finally {
    await handle.close()
  }
}

async function aliasKey(dir: string, uid: number): Promise<Uint8Array | null> {
  const path = join(dir, DIAGNOSTIC_ALIAS_KEY_FILE)
  if (!(await exists(path))) {
    const temp = await writeTemp(dir, DIAGNOSTIC_ALIAS_KEY_FILE, `${randomBytes(32).toString('hex')}\n`)
    try {
      // link() refuses an existing name: of two first runs at once, both read the key of one.
      await link(temp.path, path)
    } catch (error) {
      if ((error as { code?: unknown }).code !== 'EEXIST') throw error
    } finally {
      await unlink(temp.path).catch(() => {})
    }
  }
  const stat = await lstat(path)
  if (!stat.isFile() || stat.uid !== uid || (stat.mode & 0o077) !== 0) return null
  const text = await readFile(path, 'utf8')
  return ALIAS_KEY_TEXT.test(text) ? new Uint8Array(Buffer.from(text.trim(), 'hex')) : null
}

/**
 * Checks (and creates) the directory of --diagnostic-dir and its alias key. Never throws: a
 * directory it will not write to comes back as a reason code.
 */
export async function prepareDiagnosticDir(path: string): Promise<DiagnosticDir | { refused: DiagnosticRefusal }> {
  try {
    if (!isAbsolute(path) || path.includes('\0')) return { refused: 'not-absolute' }
    const wanted = resolve(path)
    if (await insideGit(wanted)) return { refused: 'inside-git' }
    if (!(await exists(wanted))) await mkdir(wanted, { recursive: true, mode: 0o700 })
    const stat = await lstat(wanted)
    if (stat.isSymbolicLink()) return { refused: 'symlink' }
    if (!stat.isDirectory()) return { refused: 'not-a-directory' }
    if ((stat.mode & 0o077) !== 0) return { refused: 'mode' }
    const dir = await realpath(wanted)
    // A file this process creates is owned by the user it runs as: no --allow-sys needed for the uid.
    const probe = await writeTemp(dir, `${EXPORT_PREFIX}probe`, '')
    await unlink(probe.path)
    // Only root can write into a 0700 directory of someone else: this is for a compare run as root.
    if (probe.uid !== stat.uid) return { refused: 'owner' }
    const key = await aliasKey(dir, probe.uid)
    if (!key) return { refused: 'key-invalid' }
    return { dir, uid: probe.uid, key, keyId: createHash('sha256').update(key).digest('hex').slice(0, 8) }
  } catch (error) {
    return { refused: ioReason(error) }
  }
}

/** standings-compare-diagnostic-<UTC time>-<run id>.json */
export function diagnosticFileName(now: Date, runId: string): string {
  return `${EXPORT_PREFIX}${now.toISOString().replace(/\.\d{3}Z$/, 'Z').replace(/[-:]/g, '')}-${runId}.json`
}

/** The time in an export's name, or null when the name is not one this module writes. */
function exportTime(name: string): number | null {
  const match = EXPORT_NAME.exec(name)
  if (!match) return null
  const [year, month, day, hour, minute, second] = match.slice(1).map(Number)
  const time = Date.UTC(year, month - 1, day, hour, minute, second)
  return name.startsWith(diagnosticFileName(new Date(time), '').slice(0, -'.json'.length)) ? time : null
}

/**
 * Writes one export: temporary file (0600, synced), then link() to the final name, which fails
 * instead of replacing a file. Throws on failure, with no partial file under the final name.
 */
export async function writeDiagnosticFile(target: DiagnosticDir, name: string, text: string): Promise<{ bytes: number; sha256: string }> {
  if (exportTime(name) === null) throw Object.assign(new Error('diagnostic-name'), { code: 'EINVAL' })
  const temp = await writeTemp(target.dir, name, text)
  try {
    await link(temp.path, join(target.dir, name))
  } finally {
    await unlink(temp.path).catch(() => {})
  }
  // The new name survives a crash only once the directory is synced; not every platform lets a
  // directory be opened for that.
  try {
    const handle = await open(target.dir, 'r')
    try {
      await handle.sync()
    } finally {
      await handle.close()
    }
  } catch { /* the file itself is synced */ }
  const bytes = Buffer.from(text, 'utf8')
  return { bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }
}

/**
 * Writes the ids file of a dirty run into the directory: 0600, temporary file, synced, then
 * renamed to its name. Unlike an export it takes the place of a file of the same name, as the
 * write into the working directory does: the name is the id of the mismatch row, whose list is
 * one. Throws on failure, with no partial file under the final name.
 */
export async function writeMismatchIdsFile(target: Pick<DiagnosticDir, 'dir'>, name: string, text: string): Promise<void> {
  if (!IDS_NAME.test(name)) throw Object.assign(new Error('diagnostic-name'), { code: 'EINVAL' })
  const temp = await writeTemp(target.dir, name, text)
  try {
    await rename(temp.path, join(target.dir, name))
  } catch (error) {
    await unlink(temp.path).catch(() => {})
    throw error
  }
}

/**
 * Applies the retention to the directory. Removes only what this module wrote: a regular file
 * of this user, directly in the directory, with an export's name (past the limits), the name of
 * an ids file (written more than keepDays ago) or a temporary name (older than an hour). A link,
 * a directory, a file of another user or any other name stays. `keep` (the export just written)
 * always stays. Never throws.
 */
export async function cleanDiagnosticDir(
  target: Pick<DiagnosticDir, 'dir' | 'uid'>,
  now: Date,
  keep: string | null = null,
  limits: DiagnosticLimits = DIAGNOSTIC_LIMITS,
): Promise<{ removed: number; kept: number; failed: number }> {
  const result = { removed: 0, kept: 0, failed: 0 }
  let names: string[]
  try {
    names = await readdir(target.dir)
  } catch {
    return { ...result, failed: 1 }
  }
  const exports: Array<{ name: string; time: number; size: number }> = []
  const remove: string[] = []
  for (const name of names) {
    const time = exportTime(name)
    const temporary = TEMP_NAME.test(name)
    if (time === null && !temporary && !IDS_NAME.test(name)) continue
    try {
      const stat = await lstat(join(target.dir, name))
      if (!stat.isFile() || stat.uid !== target.uid) continue
      if (time !== null) exports.push({ name, time, size: stat.size })
      // An ids file has no time in its name: its age is the time it was written.
      else if (now.getTime() - stat.mtimeMs > (temporary ? limits.tempMaxAgeMs : limits.keepDays * 86_400_000)) remove.push(name)
    } catch {
      result.failed++
    }
  }
  // Newest first; the oldest leave first.
  exports.sort((a, b) => b.time - a.time || (a.name < b.name ? 1 : -1))
  const oldest = now.getTime() - limits.keepDays * 86_400_000
  let kept = exports.filter((file) => file.name === keep || file.time >= oldest)
  const dropOldest = () => {
    const index = kept.findLastIndex((file) => file.name !== keep)
    if (index < 0) return false
    kept = kept.filter((_, at) => at !== index)
    return true
  }
  while (kept.length > limits.keepFiles && dropOldest()) { /* one at a time */ }
  while (kept.reduce((sum, file) => sum + file.size, 0) > limits.keepBytes && dropOldest()) { /* one at a time */ }
  const staying = new Set(kept.map((file) => file.name))
  for (const file of exports) if (!staying.has(file.name)) remove.push(file.name)
  for (const name of remove) {
    try {
      await unlink(join(target.dir, name))
      result.removed++
    } catch {
      result.failed++
    }
  }
  result.kept = kept.length
  return result
}

export interface DiagnosticOutcome {
  /** False when the compare stopped before its last window. */
  complete: boolean
  /** What the process exits with; null when an error ended the run. */
  exitCode: number | null
  /** Id of the multiplayer_standings_compare_mismatches row of this run, if it wrote one. */
  mismatch: string | null
  /** Id of the multiplayer_standings_read_gate row of this run, if it wrote one. */
  release: string | null
}

export interface DiagnosticMeta {
  formulaVersion: number
  legacySchema: string
  /** sha256 of the sources that compared, by repository path (comparatorSources). */
  sources: Record<string, string | null>
}

export interface CollectedWindow {
  label: string
  /** 1-based: window_names[position] of the mismatch or release row is this window's full name. */
  position: number
  diffs: StandingsDiff[]
  explainedUsers: Set<string>
}

export interface DiagnosticDelta {
  window: string
  position: number
  field: string
  user: string
  sql: string | null
  standings: string | null
  /** True for a user of --explained-users: the delta did not count as a difference. */
  explained: boolean
  /** Present when the values were left out (a name, or anything that is not a plain value). */
  redacted?: true
}

function distinctUsers(diffs: readonly StandingsDiff[]): number {
  return new Set(diffs.map((diff) => diff.userId)).size
}

function exportedValue(value: unknown): string | null | undefined {
  if (value == null) return null
  const text = String(value)
  return SAFE_VALUE.test(text) ? text : undefined
}

/** The two values of a difference as a file or a line may hold them: left out, and marked, for a name or anything that is not a plain value. */
function shownValues(diff: StandingsDiff): { sql: string | null; standings: string | null; redacted?: true } {
  const sql = NAME_FIELDS.has(diff.field) ? undefined : exportedValue(diff.sql)
  const standings = NAME_FIELDS.has(diff.field) ? undefined : exportedValue(diff.standings)
  return sql === undefined || standings === undefined ? { sql: null, standings: null, redacted: true } : { sql, standings }
}

/** The export of a run, as an object. Pure: the file is JSON.stringify of it. */
export function buildDiagnosticExport(input: {
  generatedAt: string
  runId: string
  key: Uint8Array
  keyId: string
  meta: DiagnosticMeta
  outcome: DiagnosticOutcome
  windows: readonly CollectedWindow[]
  /** Hex digits the aliases start with (DIAGNOSTIC_ALIAS_HEX). */
  aliasHex?: number
}) {
  // Two users of one export never share an alias: lengthen it until they do not.
  const users = new Set(input.windows.flatMap((window) => window.diffs.map((diff) => diff.userId.toLowerCase())))
  let hex = input.aliasHex ?? DIAGNOSTIC_ALIAS_HEX
  while (hex < 64 && new Set([...users].map((user) => aliasOf(input.key, 'u', user, hex))).size < users.size) hex += 4
  const deltas: DiagnosticDelta[] = []
  for (const window of input.windows) {
    for (const diff of window.diffs) {
      const { sql, standings, redacted } = shownValues(diff)
      deltas.push({
        window: window.label,
        position: window.position,
        field: fieldLabel(diff.field),
        user: aliasOf(input.key, 'u', diff.userId, hex),
        sql,
        standings,
        explained: window.explainedUsers.has(diff.userId),
        ...(redacted ? { redacted } : {}),
      })
    }
  }
  deltas.sort((a, b) => a.position - b.position || (a.user < b.user ? -1 : a.user > b.user ? 1 : 0) || (a.field < b.field ? -1 : a.field > b.field ? 1 : 0))
  const open = deltas.filter((delta) => !delta.explained)
  return {
    kind: 'standings-compare-diagnostic',
    schema_version: DIAGNOSTIC_SCHEMA_VERSION,
    generated_at: input.generatedAt,
    run_id: input.runId,
    formula_version: input.meta.formulaVersion,
    legacy_schema: input.meta.legacySchema,
    sources: input.meta.sources,
    alias: { scheme: 'hmac-sha256', hex, key_id: input.keyId },
    outcome: {
      complete: input.outcome.complete,
      exit_code: input.outcome.exitCode,
      mismatch: input.outcome.mismatch,
      release: input.outcome.release,
    },
    summary: {
      windows: input.windows.length,
      differing_windows: new Set(open.map((delta) => delta.position)).size,
      deltas: open.length,
      differing_users: new Set(open.map((delta) => delta.user)).size,
      explained_deltas: deltas.length - open.length,
      explained_users: new Set(deltas.filter((delta) => delta.explained).map((delta) => delta.user)).size,
    },
    windows: input.windows.map((window) => {
      const mine = deltas.filter((delta) => delta.position === window.position)
      const by_field: Record<string, number> = {}
      for (const delta of mine) if (!delta.explained) by_field[delta.field] = (by_field[delta.field] ?? 0) + 1
      return {
        window: window.label,
        position: window.position,
        differing_users: new Set(mine.filter((delta) => !delta.explained).map((delta) => delta.user)).size,
        explained_users: new Set(mine.filter((delta) => delta.explained).map((delta) => delta.user)).size,
        deltas: mine.filter((delta) => !delta.explained).length,
        explained_deltas: mine.filter((delta) => delta.explained).length,
        by_field,
      }
    }),
    deltas_count: deltas.length,
    deltas,
  }
}

export type DiagnosticExport = ReturnType<typeof buildDiagnosticExport>

/** What runCompare and the entry point of standings-compare.ts talk to when --diagnostic-dir is set. */
export interface CompareDiagnostic {
  /**
   * Takes every difference of a window (explained ones included) and returns the lines the
   * terminal prints for it: the counts of the window, then one line per field that differs.
   */
  window(name: string, all: readonly StandingsDiff[], explainedUsers: ReadonlySet<string>): string[]
  /**
   * The ids file of a dirty run that --mismatch-ids-file did not place: its path inside the
   * directory, and the write that puts it there (0600). null when the directory was refused:
   * the file then goes where it goes without the flag.
   */
  mismatchIdsFile(mismatchId: string): { path: string; write(text: string): Promise<void> } | null
  /** Writes the export, applies the retention and returns the line about it. Never throws. */
  finish(outcome: DiagnosticOutcome, now?: Date): Promise<string>
}

/**
 * Opens the diagnostic of a run. Never throws: a directory it refuses gives a diagnostic that
 * still aggregates the terminal lines and says `refused` at the end.
 */
export async function openCompareDiagnostic(path: string, meta: DiagnosticMeta): Promise<CompareDiagnostic> {
  const prepared = await prepareDiagnosticDir(path)
  const target = 'refused' in prepared ? null : prepared
  // Without a directory there is no key: the event aliases of this run's lines use one of its own.
  const key = target?.key ?? new Uint8Array(randomBytes(32))
  const windows: CollectedWindow[] = []
  return {
    window(name, all, explainedUsers) {
      const label = windowLabel(key, name)
      const explainedHere = new Set(all.filter((diff) => explainedUsers.has(diff.userId)).map((diff) => diff.userId))
      const open = all.filter((diff) => !explainedUsers.has(diff.userId))
      windows.push({ label, position: windows.length + 1, diffs: [...all], explainedUsers: explainedHere })
      const lines = [JSON.stringify({
        window: label, differing_users: distinctUsers(open), explained_users: explainedHere.size,
        deltas: open.length, explained_deltas: all.length - open.length,
      })]
      for (const field of [...new Set(open.map((diff) => diff.field))].sort()) {
        const ofField = open.filter((diff) => diff.field === field)
        lines.push(JSON.stringify({ window: label, field: fieldLabel(field), deltas: ofField.length, differing_users: distinctUsers(ofField) }))
      }
      return lines
    },
    mismatchIdsFile(mismatchId) {
      const name = defaultMismatchIdsFile(mismatchId)
      if (!target || !IDS_NAME.test(name)) return null
      return { path: join(target.dir, name), write: (text) => writeMismatchIdsFile(target, name, text) }
    },
    async finish(outcome, now = new Date()) {
      const deltas = windows.reduce((sum, window) => sum + window.diffs.length, 0)
      try {
        if ('refused' in prepared) return JSON.stringify({ diagnostic_export: 'refused', reason: prepared.refused, deltas })
        if (deltas === 0) {
          const cleaned = await cleanDiagnosticDir(prepared, now)
          return JSON.stringify({ diagnostic_export: 'none', deltas: 0, removed: cleaned.removed, kept: cleaned.kept })
        }
        const runId = hex8()
        const name = diagnosticFileName(now, runId)
        const document = buildDiagnosticExport({ generatedAt: now.toISOString(), runId, key: prepared.key, keyId: prepared.keyId, meta, outcome, windows })
        let written: { bytes: number; sha256: string }
        try {
          written = await writeDiagnosticFile(prepared, name, `${JSON.stringify(document, null, 1)}\n`)
        } catch (error) {
          return JSON.stringify({ diagnostic_export: 'failed', reason: ioReason(error), deltas })
        }
        const cleaned = await cleanDiagnosticDir(prepared, now, name)
        return JSON.stringify({
          diagnostic_export: 'written', file: name, bytes: written.bytes, sha256: written.sha256,
          deltas, windows: document.summary.differing_windows, removed: cleaned.removed, kept: cleaned.kept,
        })
      } catch (error) {
        return JSON.stringify({ diagnostic_export: 'failed', reason: ioReason(error), deltas })
      }
    },
  }
}

/**
 * The lines of a run without --diagnostic-dir: one per window, in the shape they always had (the
 * counts and the first COMPARE_SAMPLE_SIZE differences), with nothing that names a person. The
 * key is the run's own and is kept nowhere: the aliases tell the users of one run apart, and
 * mean nothing outside it.
 */
export function plainCompareLines(key: Uint8Array = new Uint8Array(randomBytes(32))): Pick<CompareDiagnostic, 'window'> {
  return {
    window(name, all, explainedUsers) {
      const open = all.filter((diff) => !explainedUsers.has(diff.userId))
      const explainedHere = new Set(all.filter((diff) => explainedUsers.has(diff.userId)).map((diff) => diff.userId))
      return [JSON.stringify({
        window: windowLabel(key, name),
        differing_users: distinctUsers(open),
        explained_users: explainedHere.size,
        diffs: open.slice(0, COMPARE_SAMPLE_SIZE).map((diff) => ({
          check: windowLabel(key, diff.check), userId: aliasOf(key, 'u', diff.userId), field: fieldLabel(diff.field), ...shownValues(diff),
        })),
      })]
    },
  }
}

/** Repository paths of the sources whose sha256 an export records. */
const COMPARATOR_SOURCES = [
  'scripts/mp-refactor/standings-compare.ts',
  'scripts/mp-refactor/standings-compare-args.ts',
  'scripts/mp-refactor/standings-compare-diagnostic.ts',
  'supabase/functions/_shared/mpSettlement/compare.ts',
  'supabase/functions/_shared/mpSettlement/compute.ts',
  'supabase/functions/_shared/mpScoring/index.ts',
  // The legacy bodies --load-legacy compares with, once the read switch (0244) is applied.
  'supabase/rollback/legacy_ranking_reads.sql',
]

/** sha256 of each source that compared, null for one that could not be read. Never throws. */
export async function comparatorSources(): Promise<Record<string, string | null>> {
  const root = new URL('../../', import.meta.url)
  const sources: Record<string, string | null> = {}
  for (const path of COMPARATOR_SOURCES) {
    try {
      sources[path] = createHash('sha256').update(await readFile(fileURLToPath(new URL(path, root)))).digest('hex')
    } catch {
      sources[path] = null
    }
  }
  return sources
}
