// Catalog revision is independent of the engine generation accepted by schema 0243.
export const LEGACY_CATALOG_REVISION = 'v8-legacy'
export const POSITION_CATALOG_REVISION = 'v8-league-positions'
export const POSITION_CATALOG_LEAGUES = ['argentina', 'bundesliga', 'ligamx', 'ligue1', 'mls', 'seriea'] as const
// Revision C: B's Bundesliga plus the German championship history (data-sources/bundesliga/HISTORY.md),
// with its own manifest, identity map and rules. It has a catalog for the Bundesliga only.
export const BUNDESLIGA_HISTORY_CATALOG_REVISION = 'v8-bundesliga-history'
export const BUNDESLIGA_HISTORY_CATALOG_LEAGUES = ['bundesliga'] as const
// Revision D: A's Copa Sudamericana plus the 69 campaigns of the expansion
// (data-sources/sudamericana/expansion.json, docs/sudamericana-pool-cutover.md), with its own manifest, identity map and rivalEdge. It keeps
// every other rule of A and has a catalog for the Sudamericana only.
export const SUDAMERICANA_EXPANSION_CATALOG_REVISION = 'v8-sudamericana-expansion'
export const SUDAMERICANA_EXPANSION_CATALOG_LEAGUES = ['sudamericana'] as const
// Revision E: the corrected 41-squad Bundesliga, without the historical expansion of C.
export const BUNDESLIGA_POSITIONS_CATALOG_REVISION = 'v8-bundesliga-positions'

export function isPositionCatalogLeague(league: string): league is typeof POSITION_CATALOG_LEAGUES[number] {
  return POSITION_CATALOG_LEAGUES.some((entry) => entry === league)
}

export function isCatalogRevision(value: unknown): value is string {
  return typeof value === 'string' && /^[a-z0-9][a-z0-9-]{0,47}$/.test(value)
}

// The revisions after A, each with the leagues it has a catalog for. A revision is only ever
// allocated to a new session of one of its own leagues (src/data/catalogAdmission.ts).
export const CATALOG_REVISION_LEAGUES: Readonly<Record<string, readonly string[]>> = {
  [POSITION_CATALOG_REVISION]: POSITION_CATALOG_LEAGUES,
  [BUNDESLIGA_HISTORY_CATALOG_REVISION]: BUNDESLIGA_HISTORY_CATALOG_LEAGUES,
  [BUNDESLIGA_POSITIONS_CATALOG_REVISION]: BUNDESLIGA_HISTORY_CATALOG_LEAGUES,
  [SUDAMERICANA_EXPANSION_CATALOG_REVISION]: SUDAMERICANA_EXPANSION_CATALOG_LEAGUES,
}

/** A has every league; a later revision only the leagues of its own catalog. */
export function catalogRevisionCoversLeague(revision: string, league: string): boolean {
  if (revision === LEGACY_CATALOG_REVISION) return true
  return Object.hasOwn(CATALOG_REVISION_LEAGUES, revision) && CATALOG_REVISION_LEAGUES[revision].includes(league)
}
