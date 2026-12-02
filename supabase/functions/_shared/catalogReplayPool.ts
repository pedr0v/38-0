import {
  BUNDESLIGA_HISTORY_CATALOG_REVISION,
  BUNDESLIGA_POSITIONS_CATALOG_REVISION,
  LEGACY_CATALOG_REVISION,
  POSITION_CATALOG_REVISION,
  SUDAMERICANA_EXPANSION_CATALOG_REVISION,
  isCatalogRevision,
} from './catalogRevision.ts'
import { BUNDESLIGA_HISTORY_V8_DIGESTS } from './bundesligaHistoryCatalogV8.generated.ts'
import { SUDAMERICANA_EXPANSION_V8_DIGESTS } from './sudamericanaExpansionCatalogV8.generated.ts'
import { BUNDESLIGA_POSITIONS_V8_DIGESTS } from './bundesligaPositionsCatalogV8.generated.ts'
import { LEGACY_V8_DIGESTS } from './legacyCatalogV8.generated.ts'
import { POSITION_V8_DIGESTS } from './positionCatalogV8.generated.ts'
import { isReplayPoolHash } from './replayPoolHash.ts'

export interface CatalogPoolRef {
  revision: string
  group: string
  contentHash: string
  path: string
}

type CatalogRelease = {
  format: 1
  // Identifies the engine + identity-map policy, not just the bytes of the squads.
  ruleset:
    | typeof LEGACY_CATALOG_REVISION
    | typeof POSITION_CATALOG_REVISION
    | typeof BUNDESLIGA_HISTORY_CATALOG_REVISION
    | typeof SUDAMERICANA_EXPANSION_CATALOG_REVISION
    | typeof BUNDESLIGA_POSITIONS_CATALOG_REVISION
  groups: Readonly<Record<string, string>>
}

// The revision binds its ruleset as well as the pool bytes. Allocation is separate.
const releases: Readonly<Record<string, CatalogRelease>> = {
  [LEGACY_CATALOG_REVISION]: { format: 1, ruleset: LEGACY_CATALOG_REVISION, groups: LEGACY_V8_DIGESTS },
  [POSITION_CATALOG_REVISION]: { format: 1, ruleset: POSITION_CATALOG_REVISION, groups: POSITION_V8_DIGESTS },
  // C registers only the Bundesliga room: it is never allocated to another competition, whose
  // rooms keep reading the objects of A or B (src/data/catalogAdmission.ts).
  [BUNDESLIGA_HISTORY_CATALOG_REVISION]: { format: 1, ruleset: BUNDESLIGA_HISTORY_CATALOG_REVISION, groups: BUNDESLIGA_HISTORY_V8_DIGESTS },
  // D registers only the Sudamericana room, the same way: the 48 finalists of A plus the expansion.
  [SUDAMERICANA_EXPANSION_CATALOG_REVISION]: { format: 1, ruleset: SUDAMERICANA_EXPANSION_CATALOG_REVISION, groups: SUDAMERICANA_EXPANSION_V8_DIGESTS },
  [BUNDESLIGA_POSITIONS_CATALOG_REVISION]: { format: 1, ruleset: BUNDESLIGA_POSITIONS_CATALOG_REVISION, groups: BUNDESLIGA_POSITIONS_V8_DIGESTS },
}

/** A revision this function has a manifest for: it can read and verify its objects. */
export function isKnownCatalogRevision(revision: unknown): revision is string {
  return isCatalogRevision(revision) && Object.hasOwn(releases, revision)
}

// The immutable object of one group in one revision. The room function also keys its pool cache
// by this path, so it has to tell revisions, groups and contents apart on its own.
export function catalogPoolPath(revision: string, group: string, contentHash: string): string {
  return `v8/revisions/${revision}/${group}-${contentHash}.json`
}

export function catalogPoolRef(group: string, revision: unknown): CatalogPoolRef | null {
  if (!isCatalogRevision(revision) || !Object.hasOwn(releases, revision)) return null
  const release = releases[revision]
  if (!Object.hasOwn(release.groups, group)) return null
  const contentHash = release.groups[group]
  if (!isReplayPoolHash(contentHash)) return null
  return { revision, group, contentHash, path: catalogPoolPath(revision, group, contentHash) }
}

export function roomCatalogPoolRef(group: string, storedRevision: unknown, storedHash: unknown): CatalogPoolRef | null {
  // A missing pin on a v8 room selects A only; a hash never selects the current default or another release.
  const ref = catalogPoolRef(group, storedRevision === undefined ? LEGACY_CATALOG_REVISION : storedRevision)
  if (!ref) return null
  return storedRevision === undefined && storedHash == null || storedHash === ref.contentHash ? ref : null
}

export function hasCatalogProtocol(value: unknown): boolean {
  return value === 1
}
