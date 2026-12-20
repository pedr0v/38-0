import { buildCopaAmericaPool } from './copaAmericaPool'
import { buildClubWorldCupPool } from './clubWorldCupPool'
import { buildSudamericanaExpansionPool, buildSudamericanaPool } from './sudamericanaPool'
import type { Squad, League } from './types'
import { buildChampionsPool } from './championsPool'
import { buildEuropeanLeaguePool, europeanLeagueChampions, isEuropeanLeague } from './europeanLeagues'
import { argentineLeagueChampions, buildAmericasLeaguePool, isAmericasLeague } from './americasLeagues'
import { hasV7Edition, squadIdsAddedInV8, type V7EditionChunk } from './squadEditions'
import { BUNDESLIGA_POSITIONS_CATALOG_REVISION, isPositionCatalogLeague, POSITION_CATALOG_LEAGUES } from '../../supabase/functions/_shared/catalogRevision'
import { usesBundesligaHistoryCatalog, usesPositionCatalog, usesSudamericanaExpansionCatalog } from '../engine/positionCatalog'
import { PREVIOUS_ENGINE_VERSION } from '../engine/engineVersion'
import {
  createLocalizedTextRef,
  getLang,
  registerLocalizedTextRefResolver,
  type Lang,
} from '../i18n'

// Squad data is split into lazy chunks, fetched on demand so a player only ever downloads the
// pool they actually use:
//   brasileirao → regular Brazilian sides (all Brasileirão modes)
//   brasileirao2026 → the 20 verified current-club squads for Brasileirão 2026
//   cup         → Série B/C/D fodder (added ON TOP of brasileirao, only for Copa do Brasil)
//   english     → English top-flight/European/FA Cup champions (FA Cup / Premier League)
//   englishcup  → lower-division English fodder (added ON TOP of english, only for the FA Cup)
//   selecoes    → historical national teams (Classic World Cup)
//   wc2026      → the 48 national teams of the 2026 World Cup
//   euro        → sourced European Championship squads
//   libertadores→ the great South American champion clubs (Copa Libertadores mode)
//   champions   → PL pool + European expansion; English club-years already in the PL pool reuse
//                 that squad/OVR instead of a duplicated generated version.
//   clubworldcup→ world finalists that are not represented by another historical club chunk.
//   bundesliga / seriea / ligue1 → champions and runners-up of the three leagues; each pool also
//                 plays the Champions squads of the same club-years (src/data/europeanLeagues.ts),
//                 and their league champions join the Champions pool.
//   mls         → the MLS Cup finalists; a pool of its own, in no other pool.
//   ligamx / argentina → champions and runners-up of the two leagues; each pool also plays the
//                 Libertadores squads of the clubs of its country (src/data/americasLeagues.ts).
//                 From engine v8 on the Argentine league champions also play the Libertadores pool;
//                 no other squad of these two chunks is in another pool.
//   sudamericana→ Copa Sudamericana finalists that the libertadores chunk does not have.
const CHUNKS = [
  'brasileirao',
  'brasileirao2026',
  'cup',
  'english',
  'englishcup',
  'selecoes',
  'wc2026',
  'euro',
  'copaamerica',
  'libertadores',
  'champions',
  'clubworldcup',
  'bundesliga',
  'seriea',
  'ligue1',
  'mls',
  'ligamx',
  'argentina',
  'sudamericana',
] as const
type Chunk = typeof CHUNKS[number]
// A chunk as one engine version plays it: `english` is the current English chunk, `english.v7` the
// one of PREVIOUS_ENGINE_VERSION (src/data/squadEditions.ts). Chunks that v8 did not change have no
// `.v7` source: both versions read the same one.
type LegacyChunk = typeof POSITION_CATALOG_LEAGUES[number]
// Revision C's Bundesliga: B's chunk plus the frozen German history additions.
const BUNDESLIGA_HISTORY_SOURCE = 'bundesliga.v8-bundesliga-history'
// Revision D's Sudamericana: A's chunk plus the frozen campaigns of the expansion.
const SUDAMERICANA_EXPANSION_SOURCE = 'sudamericana.v8-sudamericana-expansion'
const BUNDESLIGA_POSITIONS_SOURCE = `bundesliga.${BUNDESLIGA_POSITIONS_CATALOG_REVISION}` as const
type FrozenRevisionSource = typeof BUNDESLIGA_HISTORY_SOURCE | typeof SUDAMERICANA_EXPANSION_SOURCE | typeof BUNDESLIGA_POSITIONS_SOURCE
type Source = Chunk | `${V7EditionChunk}.v7` | `${LegacyChunk}.v8-legacy` | FrozenRevisionSource

function isFrozenRevisionSource(source: string): source is FrozenRevisionSource {
  return source === BUNDESLIGA_HISTORY_SOURCE || source === SUDAMERICANA_EXPANSION_SOURCE || source === BUNDESLIGA_POSITIONS_SOURCE
}

const legacyModules = import.meta.glob<{ default: Squad[] }>(['./v8-legacy/*.json', '!./v8-legacy/homonyms.json'])
type LoreField = 'title' | 'curiosity'
type LanguageProjectedSquad = Omit<Squad, LoreField> & Record<LoreField, string>
type LanguageProjectedModule = { SQUADS: Squad[] }
type ProjectedPoolData = {
  squads: LanguageProjectedSquad[]
  lore: Map<string, Record<LoreField, string>>
}

function sourceFor(chunk: Chunk, engineVersion: number | undefined, revision?: string): Source {
  // A revision belongs to engine generation 8 only; an unknown version reads A, as it did before.
  const v8Revision = engineVersion === 8 ? revision : undefined
  if (chunk === 'bundesliga' && usesBundesligaHistoryCatalog(v8Revision, 8)) return BUNDESLIGA_HISTORY_SOURCE
  if (chunk === 'bundesliga' && v8Revision === BUNDESLIGA_POSITIONS_CATALOG_REVISION) return BUNDESLIGA_POSITIONS_SOURCE
  if (chunk === 'sudamericana' && usesSudamericanaExpansionCatalog(v8Revision, 8)) return SUDAMERICANA_EXPANSION_SOURCE
  if (isPositionCatalogLeague(chunk) && !usesPositionCatalog(v8Revision, 8)) return `${chunk}.v8-legacy`
  return engineVersion === PREVIOUS_ENGINE_VERSION && hasV7Edition(chunk) ? `${chunk}.v7` : chunk
}

function isSource(value: string): value is Source {
  const [chunk, edition, extra] = value.split('.')
  if (extra !== undefined || !CHUNKS.includes(chunk as Chunk)) return false
  return edition === undefined || (edition === 'v7' && hasV7Edition(chunk)) || (edition === 'v8-legacy' && isPositionCatalogLeague(chunk))
    || isFrozenRevisionSource(value)
}

// Vite turns each queried module into a separate lazy chunk. The custom plugin replaces only
// title/curiosity with the requested language; every other squad/player byte comes from the same
// source object. SSR (including replay-pool export) deliberately uses the unqueried modules below.
const projectedModules: Record<Lang, Record<string, () => Promise<LanguageProjectedModule>>> =
  import.meta.env.SSR
    ? { pt: {}, en: {}, es: {} }
    : {
        pt: import.meta.glob<LanguageProjectedModule>('./squadsData.*.ts', { query: '?squad-lang=pt' }),
        en: import.meta.glob<LanguageProjectedModule>('./squadsData.*.ts', { query: '?squad-lang=en' }),
        es: import.meta.glob<LanguageProjectedModule>('./squadsData.*.ts', { query: '?squad-lang=es' }),
      }

const cache: Partial<Record<Source, Squad[]>> = {}
const projectedCache: Partial<Record<Source, Partial<Record<Lang, ProjectedPoolData>>>> = {}
const projectedLoads: Partial<Record<Source, Partial<Record<Lang, Promise<ProjectedPoolData>>>>> = {}
const championsPoolCache = new Map<string, Squad[]>()

function projectedData(source: Source, lang: Lang): ProjectedPoolData | undefined {
  return projectedCache[source]?.[lang]
}

function projectText(text: Squad[LoreField], lang: Lang): string {
  if (typeof text === 'string') return text
  return text[lang] ?? text.en ?? text.pt
}

async function loadProjectedData(source: Source, lang: Lang): Promise<ProjectedPoolData> {
  const loaded = projectedData(source, lang)
  if (loaded) return loaded
  const pending = projectedLoads[source]?.[lang]
  if (pending) return pending

  const modulePath = `./squadsData.${source}.ts`
  const loader = projectedModules[lang][modulePath]
  // The frozen sources of catalog revisions have no projected module: they load whole.
  if (!loader && !source.endsWith('.v8-legacy') && !isFrozenRevisionSource(source)) throw new Error(`Missing projected squad module: ${modulePath} (${lang})`)
  const promise = (loader ? loader() : loadSourceChunk(source)).then((mod) => {
    // Vitest's SSR module runner may strip custom query transforms; normalizing here keeps the
    // runtime contract test representative while production chunks are already projected.
    const squads: LanguageProjectedSquad[] = mod.SQUADS.map((squad) => ({
      ...squad,
      title: projectText(squad.title, lang),
      curiosity: projectText(squad.curiosity, lang),
    }))
    const lore = new Map<string, Record<LoreField, string>>()
    for (const squad of squads) {
      lore.set(squad.id, { title: squad.title, curiosity: squad.curiosity })
    }
    const data = { squads, lore }
    const byLanguage = projectedCache[source] ??= {}
    byLanguage[lang] = data
    return data
  }).finally(() => {
    const byLanguage = projectedLoads[source]
    if (byLanguage) delete byLanguage[lang]
  })
  const byLanguage = projectedLoads[source] ??= {}
  byLanguage[lang] = promise
  return promise
}

function localizedTextRef(source: Source, squadId: string, field: LoreField) {
  return createLocalizedTextRef(`squad-lore:${source}:${field}:${encodeURIComponent(squadId)}`)
}

function parseLocalizedTextRef(ref: string): { source: Source; field: LoreField; squadId: string } | null {
  const [prefix, source, field, encodedId, extra] = ref.split(':')
  if (prefix !== 'squad-lore' || extra !== undefined || source === undefined || !isSource(source)) return null
  if (field !== 'title' && field !== 'curiosity') return null
  try {
    return { source, field, squadId: decodeURIComponent(encodedId) }
  } catch {
    return null
  }
}

// Saves, draft snapshots and a Season's World Cup draft keep these references for as long as the
// run lasts. A squad that left the pool since then (or a chunk edition this build no longer has)
// leaves the reference with no text: answer undefined, so tr() shows a neutral text, and warn once.
// Throwing here took the screen down on every reload of that save.
const warnedMissingRefs = new Set<string>()

function missingSquadText(ref: string, lang: Lang): undefined {
  if (!warnedMissingRefs.has(ref)) {
    warnedMissingRefs.add(ref)
    console.warn(`[38-0] Squad text not in this build (squad removed from the pool?): ${ref} (${lang})`)
  }
  return undefined
}

function resolveLocalizedSquadText(ref: string, lang: Lang): string | undefined {
  const parsed = parseLocalizedTextRef(ref)
  if (!parsed) return missingSquadText(ref, lang)
  const loaded = projectedData(parsed.source, lang)
  if (loaded) {
    const lore = loaded.lore.get(parsed.squadId)
    return lore ? lore[parsed.field] : missingSquadText(ref, lang)
  }
  throw loadProjectedData(parsed.source, lang).then(() => undefined)
}

if (!import.meta.env.SSR) registerLocalizedTextRefResolver(resolveLocalizedSquadText)

async function loadSourceChunk(source: Source): Promise<{ SQUADS: Squad[] }> {
  if (source.endsWith('.v8-legacy')) {
    const loader = legacyModules[`./v8-legacy/${source.split('.')[0]}.json`]
    if (!loader) throw new Error(`Missing frozen squad module: ${source}`)
    const { default: squads } = await loader()
    return { SQUADS: squads.sort((a, b) => a.year - b.year || a.id.localeCompare(b.id)) }
  }
  if (source === BUNDESLIGA_POSITIONS_SOURCE) {
    const [{ SQUADS: own }, { BAYERN_2008_POSITIONS }] = await Promise.all([
      import('./squadsData.bundesliga'),
      import('./v8-bundesliga-positions/bayern2008'),
    ])
    return { SQUADS: own.map((squad) => {
      if (squad.id === '2016-borussia-dortmund') {
        // The frozen B roster missed Park's five league appearances. Restore his A rating and
        // role in E only, with the dated left-back assignment (see the E roster decisions).
        return {
          ...squad,
          players: [...squad.players, { name: 'Park Joo-ho', pos: ['LE'], overall: 71, facts: { role: 'reserva' } }],
        }
      }
      if (squad.id !== '2008-bayern-munich') return squad
      return {
        ...squad,
        players: squad.players.map((player) => {
          const pos = BAYERN_2008_POSITIONS[player.name]
          return pos ? { ...player, pos } : player
        }),
      }
    }) }
  }
  if (source === BUNDESLIGA_HISTORY_SOURCE) {
    const [{ SQUADS: own }, { default: added }] = await Promise.all([
      import('./squadsData.bundesliga'),
      import('./v8-bundesliga-history/bundesliga.json') as Promise<{ default: Squad[] }>,
    ])
    return { SQUADS: [...own, ...added].sort((a, b) => a.year - b.year || a.id.localeCompare(b.id)) }
  }
  if (source === SUDAMERICANA_EXPANSION_SOURCE) {
    const [{ SQUADS: own }, { default: added }] = await Promise.all([
      import('./squadsData.sudamericana'),
      import('./v8-sudamericana-expansion/sudamericana.json') as Promise<{ default: Squad[] }>,
    ])
    return { SQUADS: [...own, ...added].sort((a, b) => a.year - b.year || a.id.localeCompare(b.id)) }
  }
  if (source === 'copaamerica') return import('./squadsData.copaamerica')
  switch (source) {
    case 'brasileirao.v7': return import('./squadsData.brasileirao.v7')
    case 'brasileirao2026.v7': return import('./squadsData.brasileirao2026.v7')
    case 'cup.v7': return import('./squadsData.cup.v7')
    case 'english.v7': return import('./squadsData.english.v7')
    case 'englishcup.v7': return import('./squadsData.englishcup.v7')
    case 'libertadores.v7': return import('./squadsData.libertadores.v7')
    case 'selecoes.v7': return import('./squadsData.selecoes.v7')
    case 'wc2026.v7': return import('./squadsData.wc2026.v7')
    default: break
  }
  const chunk = source as Chunk
  return (
    chunk === 'brasileirao'
      ? await import('./squadsData.brasileirao')
      : chunk === 'brasileirao2026'
        ? await import('./squadsData.brasileirao2026')
      : chunk === 'cup'
        ? await import('./squadsData.cup')
        : chunk === 'englishcup'
          ? await import('./squadsData.englishcup')
          : chunk === 'selecoes'
            ? await import('./squadsData.selecoes')
            : chunk === 'wc2026'
              ? await import('./squadsData.wc2026')
              : chunk === 'euro'
                ? await import('./squadsData.euro')
                : chunk === 'libertadores'
                  ? await import('./squadsData.libertadores')
                  : chunk === 'clubworldcup'
                    ? await import('./squadsData.clubworldcup')
                  : chunk === 'sudamericana'
                    ? await import('./squadsData.sudamericana')
                  : chunk === 'champions'
                    ? await import('./squadsData.champions')
                    : chunk === 'bundesliga'
                      ? await import('./squadsData.bundesliga')
                      : chunk === 'seriea'
                        ? await import('./squadsData.seriea')
                        : chunk === 'ligue1'
                          ? await import('./squadsData.ligue1')
                          : chunk === 'mls'
                            ? await import('./squadsData.mls')
                            : chunk === 'ligamx'
                              ? await import('./squadsData.ligamx')
                              : chunk === 'argentina'
                                ? await import('./squadsData.argentina')
                                : await import('./squadsData.english')
  )
}

async function loadChunk(chunk: Chunk, engineVersion: number | undefined, revision?: string): Promise<Squad[]> {
  const source = sourceFor(chunk, engineVersion, revision)
  if (cache[source]) {
    if (!import.meta.env.SSR) await loadProjectedData(source, getLang())
    return cache[source]!
  }

  if (import.meta.env.SSR) {
    const mod = await loadSourceChunk(source)
    cache[source] = mod.SQUADS
    return mod.SQUADS
  }

  const projected = await loadProjectedData(source, getLang())
  const squads = projected.squads.map((squad) => ({
    ...squad,
    title: localizedTextRef(source, squad.id, 'title'),
    curiosity: localizedTextRef(source, squad.id, 'curiosity'),
  }))
  cache[source] = squads
  return squads
}

function cachedChunk(chunk: Chunk, engineVersion: number | undefined, revision?: string): Squad[] | undefined {
  return cache[sourceFor(chunk, engineVersion, revision)]
}

// Cup pools converge a base chunk with its fodder: Copa do Brasil = brasileirao ∪ cup,
// FA Cup = english ∪ englishcup. The straight leagues are a single chunk.
// Libertadores converges the EXCLUSIVE continental clubs (Boca, River, Peñarol, …) with the whole
// Brasileirão pool, so every Brazilian side we already have plays the continental cup too — no squad
// is duplicated across the two folders (the Brazilian Libertadores winners live only in brasileirao/).
// The chunks of each league's pool; `cup` adds the lower-division fodder of the cup formats. A new
// League without a row here is a compile error.
const POOL_CHUNKS: Record<League, { base: Chunk[]; cup?: Chunk[] }> = {
  brasileirao: { base: ['brasileirao'], cup: ['brasileirao', 'cup'] },
  brasileirao2026: { base: ['brasileirao2026'] },
  english: { base: ['english'], cup: ['english', 'englishcup'] },
  selecoes: { base: ['selecoes'] },
  wc2026: { base: ['wc2026'] },
  euro: { base: ['euro'] },
  // loadPool and getPool add the Argentine league champions from engine v8 on.
  libertadores: { base: ['libertadores', 'brasileirao'] },
  champions: { base: ['champions'] },
  copaamerica: { base: ['copaamerica', 'selecoes', 'wc2026'] },
  clubworldcup: { base: ['champions', 'english', 'libertadores', 'brasileirao', 'clubworldcup'] },
  bundesliga: { base: ['bundesliga'] },
  seriea: { base: ['seriea'] },
  ligue1: { base: ['ligue1'] },
  mls: { base: ['mls'] },
  // Their own chunk; loadPool and getPool add the Libertadores squads of the country.
  ligamx: { base: ['ligamx'] },
  argentina: { base: ['argentina'] },
  sudamericana: { base: ['libertadores', 'sudamericana'] },
}

function chunksFor(league: League, isCup: boolean): Chunk[] {
  // A value outside the union keeps the old answer: the original pool.
  const chunks = Object.hasOwn(POOL_CHUNKS, league) ? POOL_CHUNKS[league] : POOL_CHUNKS.brasileirao
  return isCup ? chunks.cup ?? chunks.base : chunks.base
}

// Every pool takes the engine version it is played on (a room's `engine_version`, a game's
// `GameConfig.engineVersion`): PREVIOUS_ENGINE_VERSION reads the frozen v7 chunks, anything else the
// current ones. A screen that only shows squads passes the version live now (activeEngineVersion).
export async function loadPool(league: League, isCup: boolean, engineVersion: number, revision?: string): Promise<Squad[]> {
  if (league === 'champions') return loadChampionsPool(engineVersion, revision)
  if (league === 'clubworldcup') return loadClubWorldCupPool(engineVersion, revision)
  if (league === 'sudamericana') return loadSudamericanaPool(engineVersion, revision)
  if (isEuropeanLeague(league)) {
    const [championsPool, own] = await Promise.all([loadChampionsPool(engineVersion, revision), loadChunk(league, engineVersion, revision)])
    return buildEuropeanLeaguePool(league, own, championsPool)
  }
  if (isAmericasLeague(league)) {
    const [libertadores, own] = await Promise.all([loadChunk('libertadores', engineVersion), loadChunk(league, engineVersion, revision)])
    return buildAmericasLeaguePool(league, own, libertadores, libertadoresSquadsAddedLater(engineVersion))
  }
  if (league === 'libertadores') {
    const [parts, argentineChampions] = await Promise.all([
      Promise.all(chunksFor(league, isCup).map((chunk) => loadChunk(chunk, engineVersion, revision))),
      loadArgentineLeagueChampions(engineVersion, revision),
    ])
    return [...parts.flat(), ...argentineChampions]
  }
  const parts = await Promise.all(chunksFor(league, isCup).map((chunk) => loadChunk(chunk, engineVersion, revision)))
  return league === 'copaamerica' ? buildCopaAmericaPool(parts.flat()) : parts.flat()
}

// Liga MX and the Argentine league read the Libertadores chunk of the engine version they are played
// on. The two chunks of their own have no v7 edition (the leagues are new), but the Libertadores
// chunk has: a v7 game plays the v7 files of its squads and none of the squads v8 added to it.
function libertadoresSquadsAddedLater(engineVersion: number | undefined): readonly string[] {
  return sourceFor('libertadores', engineVersion) === 'libertadores' ? [] : squadIdsAddedInV8('libertadores')
}

// The Libertadores pool (solo, rooms, Daily, the Weekend pool: everything that reads the POOL of the
// league `libertadores`) is the Libertadores chunk, the Brazilian squads and, from engine v8 on, the
// Argentine league champions (src/data/americasLeagues.ts). The v7 pool is the one v7 shipped with,
// so it loads no Argentine chunk. Readers of the Libertadores CHUNK (the Club World Cup pool, the Liga
// MX and Argentine league pools) do not see them. Season mode keeps its continental field: it plays
// only the squads of `league === 'libertadores'` or `titleType === 'libertadores'` of this pool
// (seasonContinentalPool in src/engine/dailyReplay.ts), and the Argentine champions are neither.
async function loadArgentineLeagueChampions(engineVersion: number, revision?: string): Promise<Squad[]> {
  if (engineVersion === PREVIOUS_ENGINE_VERSION) return []
  return argentineLeagueChampions(await loadChunk('argentina', engineVersion, revision))
}

// The league champions of the European league chunks join the Champions pool from engine v8 on: the
// v7 pool is the one v7 shipped with, so it loads no league chunk.
async function loadEuropeanLeagueChampions(engineVersion: number, revision?: string): Promise<Squad[]> {
  if (engineVersion === PREVIOUS_ENGINE_VERSION) return []
  const [bundesliga, seriea, ligue1] = await Promise.all([
    loadChunk('bundesliga', engineVersion, revision), loadChunk('seriea', engineVersion, revision), loadChunk('ligue1', engineVersion, revision),
  ])
  return europeanLeagueChampions({ bundesliga, seriea, ligue1 })
}

// The Champions pool takes the league champions of the revision's chunks (only allowlisted ids:
// EUROPEAN_LEAGUE_POOLS), so each revision that reads other league chunks keeps its own entry.
function championsPoolKey(engineVersion: number, revision?: string): string {
  return JSON.stringify([sourceFor('english', engineVersion), engineVersion === 8 && usesPositionCatalog(revision, 8) ? revision : false])
}

export async function loadChampionsPool(engineVersion: number, revision?: string): Promise<Squad[]> {
  const key = championsPoolKey(engineVersion, revision)
  const loading = Promise.all([
    loadChunk('champions', engineVersion), loadChunk('english', engineVersion), loadEuropeanLeagueChampions(engineVersion, revision),
  ])
  const cached = championsPoolCache.get(key)
  if (cached) {
    await loading
    return cached
  }
  const [champions, english, leagueChampions] = await loading
  const pool = buildChampionsPool(champions, english, engineVersion, leagueChampions)
  championsPoolCache.set(key, pool)
  return pool
}

// Synchronous access once loadPool has resolved for this (league, isCup, engineVersion); empty otherwise.
export function getPool(league: League, isCup: boolean, engineVersion: number, revision?: string): Squad[] {
  if (league === 'champions') return getChampionsPool(engineVersion, revision)
  if (league === 'clubworldcup') {
    const champions = championsPoolCache.get(championsPoolKey(engineVersion, revision))
    const libertadores = cachedChunk('libertadores', engineVersion)
    const brasileirao = cachedChunk('brasileirao', engineVersion)
    const worldClubs = cachedChunk('clubworldcup', engineVersion)
    if (!champions || !libertadores || !brasileirao || !worldClubs) return []
    return buildClubWorldCupPool(champions, libertadores, brasileirao, worldClubs)
  }
  if (isEuropeanLeague(league)) {
    const champions = championsPoolCache.get(championsPoolKey(engineVersion, revision))
    const own = cachedChunk(league, engineVersion, revision)
    if (!champions || !own) return []
    return buildEuropeanLeaguePool(league, own, champions)
  }
  if (isAmericasLeague(league)) {
    const libertadores = cachedChunk('libertadores', engineVersion)
    const own = cachedChunk(league, engineVersion, revision)
    if (!libertadores || !own) return []
    return buildAmericasLeaguePool(league, own, libertadores, libertadoresSquadsAddedLater(engineVersion))
  }
  if (league === 'sudamericana') {
    const libertadores = cachedChunk('libertadores', engineVersion)
    const own = cachedChunk('sudamericana', engineVersion, revision)
    if (!libertadores || !own) return []
    return sudamericanaPoolOf(libertadores, own, engineVersion, revision)
  }
  const chunks = chunksFor(league, isCup)
  if (chunks.some((c) => !cachedChunk(c, engineVersion, revision))) return []
  const pool = chunks.flatMap((c) => cachedChunk(c, engineVersion, revision)!)
  if (league === 'libertadores' && engineVersion !== PREVIOUS_ENGINE_VERSION) {
    const argentina = cachedChunk('argentina', engineVersion, revision)
    return argentina ? [...pool, ...argentineLeagueChampions(argentina)] : []
  }
  return league === 'copaamerica' ? buildCopaAmericaPool(pool) : pool
}

export function getChampionsPool(engineVersion: number, revision?: string): Squad[] {
  return championsPoolCache.get(championsPoolKey(engineVersion, revision)) ?? []
}

export async function loadCopaAmericaPool(engineVersion: number): Promise<Squad[]> {
  return loadPool('copaamerica', false, engineVersion)
}

export async function loadClubWorldCupPool(engineVersion: number, revision?: string): Promise<Squad[]> {
  const [champions, libertadores, brasileirao, worldClubs] = await Promise.all([
    loadChampionsPool(engineVersion, revision),
    loadChunk('libertadores', engineVersion),
    loadChunk('brasileirao', engineVersion),
    loadChunk('clubworldcup', engineVersion),
  ])
  return buildClubWorldCupPool(champions, libertadores, brasileirao, worldClubs)
}

// The Copa Sudamericana is new in engine v8: nothing starts one on v7. Its finalists of the
// Libertadores chunk are all older than v8, so the chunk of either edition has them.
// Revision D (v8-sudamericana-expansion) reads its own source of the chunk: A's finalists plus the
// frozen campaigns of the expansion, which it appends after A's 48 in their order.
export async function loadSudamericanaPool(engineVersion: number, revision?: string): Promise<Squad[]> {
  const [libertadores, sudamericana] = await Promise.all([
    loadChunk('libertadores', engineVersion), loadChunk('sudamericana', engineVersion, revision),
  ])
  return sudamericanaPoolOf(libertadores, sudamericana, engineVersion, revision)
}

function sudamericanaPoolOf(libertadores: Squad[], own: Squad[], engineVersion: number, revision?: string): Squad[] {
  return sourceFor('sudamericana', engineVersion, revision) === SUDAMERICANA_EXPANSION_SOURCE
    ? buildSudamericanaExpansionPool(libertadores, own)
    : buildSudamericanaPool(libertadores, own)
}
