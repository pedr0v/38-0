import { ENGINE_VERSION } from './engineVersion'

import {
  BUNDESLIGA_HISTORY_CATALOG_REVISION, BUNDESLIGA_POSITIONS_CATALOG_REVISION, POSITION_CATALOG_REVISION, SUDAMERICANA_EXPANSION_CATALOG_REVISION,
} from '../../supabase/functions/_shared/catalogRevision'

export function usesPositionCatalog(catalogRevision?: string, engineVersion = ENGINE_VERSION): boolean {
  // The revision belongs to engine generation 8; do not apply it to v7 or a future generation.
  // C keeps every rule of B (reviewed lineups, natural CPU XI, B's identity map) and adds its own.
  return engineVersion === 8 && (catalogRevision === POSITION_CATALOG_REVISION || catalogRevision === BUNDESLIGA_HISTORY_CATALOG_REVISION
    || catalogRevision === BUNDESLIGA_POSITIONS_CATALOG_REVISION)
}

/** Revision C's own rules on top of B's: the German history pool, its identities and calibration. */
export function usesBundesligaHistoryCatalog(catalogRevision?: string, engineVersion = ENGINE_VERSION): boolean {
  return engineVersion === 8 && catalogRevision === BUNDESLIGA_HISTORY_CATALOG_REVISION
}

/**
 * Revision D's own rules on top of A's (not B's: the Sudamericana was never a reviewed league): the
 * expanded Sudamericana pool, its identities and its rivalEdge.
 */
export function usesSudamericanaExpansionCatalog(catalogRevision?: string, engineVersion = ENGINE_VERSION): boolean {
  return engineVersion === 8 && catalogRevision === SUDAMERICANA_EXPANSION_CATALOG_REVISION
}
