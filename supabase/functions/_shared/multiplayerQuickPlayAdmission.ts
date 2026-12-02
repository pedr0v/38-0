import { LEGACY_CATALOG_REVISION, POSITION_CATALOG_REVISION, catalogRevisionCoversLeague, isCatalogRevision } from './catalogRevision.ts'
import { catalogPoolRef, hasCatalogProtocol, type CatalogPoolRef } from './catalogReplayPool.ts'

// "Jogar agora": the catalog revision a NEW lobby of the queue is born with (migration 0264,
// docs/bundesliga-effective-positions.md). One policy for the whole queue, kept in the database:
// a row of multiplayer_quick_play_catalog_policy per competition that leaves A, switched by
// set_multiplayer_quick_play_catalog_admission. The queue stays one line: the policy never reads
// the entrant's plan, app or revision, and a lobby that exists keeps the revision it was born with.
//
// The function that opens a lobby says how it decided in `settings.quickPlayAdmission`; the insert
// trigger of multiplayer_rooms judges it against the policy row under a lock the switch also takes
// and removes the word. A function from before the policy says nothing, and its insert is refused
// while the policy is on. The trigger's answers are the codes below.

type Row = Record<string, unknown>

export const QUICK_PLAY_CATALOG_POLICY_TABLE = 'multiplayer_quick_play_catalog_policy'
export const QUICK_PLAY_CATALOG_POLICY_SELECT = 'competition,engine_version,catalog_revision,pool_group,pool_digest,enabled,generation'
/** The key of the word in the settings of the row being inserted. No stored room has it. */
export const QUICK_PLAY_ADMISSION_KEY = 'quickPlayAdmission'
/** Why a lobby of a competition whose policy is on was born on A all the same. */
export const QUICK_PLAY_OBJECT_UNAVAILABLE = 'object-unavailable'
/** How many times an opening decides again after the policy moved under it. */
export const QUICK_PLAY_ADMISSION_RETRIES = 2

// SQLSTATEs of guard_multiplayer_quick_play_admission (0264).
const ADMISSION_REQUIRED = 'MPQ01'
const ADMISSION_STALE = 'MPQ02'
const ADMISSION_INVALID = 'MPQ03'

export interface QuickPlayCatalogPolicy {
  competition: string
  engineVersion: number
  revision: string
  group: string
  digest: string
  enabled: boolean
  generation: number
}

/** A row of the policy table as the function reads it; null when it is not one. */
export function quickPlayCatalogPolicy(value: unknown): QuickPlayCatalogPolicy | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const row = value as Row
  const generation = Number(row.generation)
  const engineVersion = Number(row.engine_version)
  if (typeof row.competition !== 'string' || !isCatalogRevision(row.catalog_revision) || typeof row.pool_group !== 'string'
    || typeof row.pool_digest !== 'string' || typeof row.enabled !== 'boolean'
    || !Number.isSafeInteger(generation) || generation < 1 || !Number.isSafeInteger(engineVersion)) return null
  return {
    competition: row.competition,
    engineVersion,
    revision: row.catalog_revision,
    group: row.pool_group,
    digest: row.pool_digest,
    enabled: row.enabled,
    generation,
  }
}

/** What the opening of a lobby does about the catalog, before it reads the object or the app. */
export type QuickPlayAdmissionPlan =
  // No row for this competition (or the row could not be read): the lobby is inserted as before
  // the policy. With the policy on, the trigger refuses that insert and the opening decides again.
  | { kind: 'none' }
  // The policy is off: A, under the generation read.
  | { kind: 'legacy'; generation: number }
  // The policy is on and this function reads its revision: E if the object is readable now and
  // the app reads E; A for the whole lobby if the object is not.
  | { kind: 'revision'; generation: number; ref: CatalogPoolRef }
  // The policy is on with a revision, group or digest this function has no manifest for. It can
  // neither open that lobby nor say the object is missing: nothing is opened.
  | { kind: 'unknown'; generation: number; revision: string }

export function quickPlayAdmissionPlan(policy: QuickPlayCatalogPolicy | null, league: string, group: string | null): QuickPlayAdmissionPlan {
  if (!policy) return { kind: 'none' }
  if (!policy.enabled) return { kind: 'legacy', generation: policy.generation }
  const ref = group !== null && group === policy.group && policy.revision !== LEGACY_CATALOG_REVISION && catalogRevisionCoversLeague(policy.revision, league)
    ? catalogPoolRef(group, policy.revision)
    : null
  if (!ref || ref.contentHash !== policy.digest) return { kind: 'unknown', generation: policy.generation, revision: policy.revision }
  return { kind: 'revision', generation: policy.generation, ref }
}

/** The word of an insert: the generation of the policy the decision was made under, and the decision. */
export function quickPlayAdmissionWord(generation: number, revision: string, reason?: typeof QUICK_PLAY_OBJECT_UNAVAILABLE): Row {
  return { generation, revision, ...(reason ? { reason } : {}) }
}

/** The policy moved between the decision and the insert (or was not read): decide again. */
export function quickPlayAdmissionMoved(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code
  return code === ADMISSION_REQUIRED || code === ADMISSION_STALE
}

/** Any refusal of the admission trigger. None of them is a taken code or a reason to open elsewhere. */
export function quickPlayAdmissionRefused(error: unknown): boolean {
  return quickPlayAdmissionMoved(error) || (error as { code?: unknown } | null)?.code === ADMISSION_INVALID
}

/**
 * The revisions the app of a request reads, as the seat claim takes them (the ninth argument of
 * claim_multiplayer_room_seat): what `supportsCatalogRevision` of the room function answers yes to.
 * Protocol 1 is required; a client of the release of B names only B in the old field.
 */
export function readableCatalogRevisions(body: Row): string[] {
  if (!hasCatalogProtocol(body.catalogRevisionProtocol)) return []
  const listed = Array.isArray(body.catalogRevisionCapabilities) ? body.catalogRevisionCapabilities.filter(isCatalogRevision) : []
  const named = body.catalogRevisionCapability === POSITION_CATALOG_REVISION ? [POSITION_CATALOG_REVISION] : []
  return [...new Set([...named, ...listed])].slice(0, 32)
}
