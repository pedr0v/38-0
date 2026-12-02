import type { CatalogAllocation } from '../../supabase/functions/_shared/catalogAllocation.ts'

// Release gates, not reader switches: which catalog revision a NEW eligible session of each
// competition is allocated (supabase/functions/_shared/catalogAllocation.ts). A competition without
// a row stays on A. Every reader (A, B, C, D) ships regardless of these rows.
// - Solo: an ordinary campaign of that league (never a Daily slot or a seed replay).
// - Rooms: a private room of that competition (never public rooms, the queue, the Arena or the
//   Weekend League), decided once by multiplayer-room when the lobby is created.
// Move a row only after the immutable objects of its revision and all its consumers passed the
// rollout checks (docs/league-positions-rollout.md, docs/bundesliga-history-rollout.md,
// docs/sudamericana-pool-cutover.md). Rolling back is moving the row back: pinned rooms and saves
// keep their revision.
//
// The Bundesliga is on C (v8-bundesliga-history) and the Copa Sudamericana on D
// (v8-sudamericana-expansion), each in both drafts, Classic and Stars, in solo and in private rooms.
// A room needs a host that reads the revision of its row and the object of that revision readable
// at the creation, or it is created on A (multiplayer-room createRoom).
export const NEW_SOLO_CATALOG_REVISIONS: CatalogAllocation = {
  bundesliga: 'v8-bundesliga-positions',
  sudamericana: 'v8-sudamericana-expansion',
}
export const NEW_ROOM_CATALOG_REVISIONS: CatalogAllocation = {
  bundesliga: 'v8-bundesliga-positions',
  sudamericana: 'v8-sudamericana-expansion',
}
