import { LEGACY_CATALOG_REVISION, catalogRevisionCoversLeague, isCatalogRevision } from '../supabase/functions/_shared/catalogRevision'
import { usesPositionCatalog, usesSudamericanaExpansionCatalog } from './engine/positionCatalog'
import { getPool, loadPool } from './data/squads'
import type { League, Squad } from './data/types'

export class CatalogPoolUnavailable extends Error {
  constructor(options?: ErrorOptions) {
    super('catalog-pool-unavailable', options)
  }
}

// The injected source only returns pools for known immutable revisions and groups. A release
// source is responsible for verifying the artifact before returning it; a save is not a manifest.
export type CatalogPoolLoader = (
  league: League, isCup: boolean, engineVersion: number, catalogRevision: string,
) => Promise<Squad[] | undefined>

function isBundled(engineVersion: number, revision: string | undefined): boolean {
  return revision === undefined || (engineVersion === 8 && revision === LEGACY_CATALOG_REVISION)
}

/** Each reader owns its cache, independently of allocation policy and the bundled pools. */
export function createCatalogPoolReader(loadRevision?: CatalogPoolLoader) {
  const loaded = new Map<string, Squad[]>()
  const pending = new Map<string, Promise<Squad[]>>()

  function revisionPoolKey(league: League, isCup: boolean, engineVersion: number, revision: string): string {
    if (engineVersion !== 8 || !isCatalogRevision(revision)) throw new CatalogPoolUnavailable()
    return JSON.stringify([engineVersion, revision, league, isCup])
  }

  return {
    loadCatalogPool: async (league: League, isCup: boolean, engineVersion: number, catalogRevision?: string): Promise<Squad[]> => {
      if (isBundled(engineVersion, catalogRevision)) return loadPool(league, isCup, engineVersion)
      if (!loadRevision || catalogRevision === undefined) throw new CatalogPoolUnavailable()
      const key = revisionPoolKey(league, isCup, engineVersion, catalogRevision)
      const existing = loaded.get(key)
      if (existing) return existing
      const inFlight = pending.get(key)
      if (inFlight) return inFlight
      const request = Promise.resolve()
        .then(() => loadRevision(league, isCup, engineVersion, catalogRevision))
        .then((pool) => {
          if (!pool?.length) throw new CatalogPoolUnavailable()
          loaded.set(key, pool)
          return pool
        })
        .catch((cause: unknown) => {
          throw cause instanceof CatalogPoolUnavailable ? cause : new CatalogPoolUnavailable({ cause })
        })
        .finally(() => { pending.delete(key) })
      pending.set(key, request)
      return request
    },

    getCatalogPool: (league: League, isCup: boolean, engineVersion: number, catalogRevision?: string): Squad[] => {
      if (isBundled(engineVersion, catalogRevision)) return getPool(league, isCup, engineVersion)
      if (catalogRevision === undefined) throw new CatalogPoolUnavailable()
      const pool = loaded.get(revisionPoolKey(league, isCup, engineVersion, catalogRevision))
      if (!pool) throw new CatalogPoolUnavailable()
      return pool
    },
  }
}

// The app ships the sources of the non-legacy catalogs in lazy chunks; the Edge separately verifies its exported
// replay artifacts. An unknown revision, or a revision outside its own leagues (C is the Bundesliga
// only, D the Sudamericana only), can never fall back to another catalog.
const reader = createCatalogPoolReader((league, isCup, engineVersion, revision) =>
  (usesPositionCatalog(revision, engineVersion) || usesSudamericanaExpansionCatalog(revision, engineVersion))
    && catalogRevisionCoversLeague(revision, league)
    ? loadPool(league, isCup, engineVersion, revision)
    : Promise.resolve(undefined))
export const { loadCatalogPool, getCatalogPool } = reader
