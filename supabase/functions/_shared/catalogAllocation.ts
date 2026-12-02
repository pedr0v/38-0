import {
  BUNDESLIGA_HISTORY_CATALOG_REVISION,
  LEGACY_CATALOG_REVISION,
  POSITION_CATALOG_REVISION,
  SUDAMERICANA_EXPANSION_CATALOG_REVISION,
  BUNDESLIGA_POSITIONS_CATALOG_REVISION,
  catalogRevisionCoversLeague,
} from './catalogRevision.ts'

export type AllocatedCatalog =
  | typeof LEGACY_CATALOG_REVISION
  | typeof POSITION_CATALOG_REVISION
  | typeof BUNDESLIGA_HISTORY_CATALOG_REVISION
  | typeof SUDAMERICANA_EXPANSION_CATALOG_REVISION
  | typeof BUNDESLIGA_POSITIONS_CATALOG_REVISION

// One row per competition that leaves A: a revision for both drafts, or one per draft (Classic,
// Stars) when a revision passes its gates in one of them only. A competition without a row is A.
export type CatalogAllocationRow = AllocatedCatalog | { readonly classic: AllocatedCatalog; readonly stars: AllocatedCatalog }
export type CatalogAllocation = Readonly<Record<string, CatalogAllocationRow>>

/**
 * The revision a NEW eligible session of `competition` is allocated (src/data/catalogAdmission.ts).
 * The row of one competition never reaches another, and a revision outside its own leagues
 * (C has the Bundesliga only, D the Sudamericana only) allocates A. Sessions already pinned never come here.
 */
export function allocatedCatalogRevision(
  allocation: CatalogAllocation,
  competition: string,
  league: string,
  stars: boolean,
): AllocatedCatalog {
  if (!Object.hasOwn(allocation, competition)) return LEGACY_CATALOG_REVISION
  const row = allocation[competition]
  const revision = typeof row === 'string' ? row : stars ? row.stars : row.classic
  return catalogRevisionCoversLeague(revision, league) ? revision : LEGACY_CATALOG_REVISION
}
