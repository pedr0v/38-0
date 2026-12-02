import {
  BUNDESLIGA_HISTORY_CATALOG_REVISION, BUNDESLIGA_POSITIONS_CATALOG_REVISION, LEGACY_CATALOG_REVISION, POSITION_CATALOG_REVISION, SUDAMERICANA_EXPANSION_CATALOG_REVISION,
  isCatalogRevision,
} from '../supabase/functions/_shared/catalogRevision'
import { gameEngineVersion } from './engineSchedule'
import type { MultiplayerSnapshot as BaseMultiplayerSnapshot } from './multiplayer'

// These fields belong to the legacy Edge snapshot, not the engine bundle's room model.
export type MultiplayerSnapshot = BaseMultiplayerSnapshot & {
  room: BaseMultiplayerSnapshot['room'] & {
    catalogAdmission?: string
    catalogRevision?: string
    catalogRevisionUnavailable?: true
  }
}

export const MULTIPLAYER_CATALOG_UNAVAILABLE = 'catalog-pool-unavailable'

// undefined = the v7 path (or an unpinned lobby); null = never draw from a fallback.
export function multiplayerRoomCatalogRevision(room: MultiplayerSnapshot['room']): string | null | undefined {
  if (room.status === 'lobby') return undefined
  if (room.catalogRevisionUnavailable === true) return null
  if (gameEngineVersion(room.engine_version) !== 8) return room.catalogRevision === undefined ? undefined : null
  if (room.catalogRevision === undefined) return LEGACY_CATALOG_REVISION
  return isCatalogRevision(room.catalogRevision) ? room.catalogRevision : null
}

// The revisions after A that this build reads (src/catalogPools.ts) and tells multiplayer-room it
// reads. A revision only joins this list together with its reader and its immutable manifest.
export const MULTIPLAYER_CATALOG_CAPABILITIES = [
  POSITION_CATALOG_REVISION, BUNDESLIGA_HISTORY_CATALOG_REVISION, SUDAMERICANA_EXPANSION_CATALOG_REVISION,
  BUNDESLIGA_POSITIONS_CATALOG_REVISION,
] as const

function isReadableCatalogRevision(revision: unknown): boolean {
  return MULTIPLAYER_CATALOG_CAPABILITIES.some((entry) => entry === revision)
}

// Only the server's recognized admission/pin permits a room-scoped exception to
// fingerprint skew. An unknown pin, version or digest must not borrow this exception.
export function multiplayerRoomUsesPositionCatalog(room: MultiplayerSnapshot['room']): boolean {
  return room.engine_version === 8 && isReadableCatalogRevision(room.status === 'lobby'
    ? room.catalogAdmission
    : multiplayerRoomCatalogRevision(room))
}
