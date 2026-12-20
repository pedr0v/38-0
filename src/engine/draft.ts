import type { LocalizedText, Player, Squad } from '../data/types'
import { dailyDuelDateForDayIndex, type DailyDuel, type DailyDuelSide } from '../data/dailyDuels'
import type { Formation } from './formations'
import { shuffle, type Rng } from './rng'
import { squadRatings } from './team'
import { ENGINE_VERSION, PREVIOUS_ENGINE_VERSION } from './engineVersion'
import { usesBundesligaHistoryCatalog, usesPositionCatalog, usesSudamericanaExpansionCatalog } from './positionCatalog'

export const REROLLS = 3

// How many re-rolls a draft gets. Members (profile.paid) get one extra. Almanaque (encyclopedia)
// is the harder, no-ratings mode, so it gets fewer: 1 base vs 3. So:
//   normal:    3 (member 4)
//   almanaque: 1 (member 2)
// Rewarded video ads are removed, so `adGated` is a legacy compatibility field and always 0.
// The engine's reroll()/rerollSquad() don't care about it.
export interface RerollBudget {
  total: number // rerollsTotal: how many re-rolls in all
  adGated: number // legacy ad gate count; always 0
}

export function rerollBudget(encyclopedia: boolean, paid: boolean): RerollBudget {
  const base = encyclopedia ? 1 : 3
  return { total: base + (paid ? 1 : 0), adGated: 0 }
}

// Strength pots (0 = weakest … 3 = strongest). The counts say how many of your XI come from each.
// League play gets a helping hand (fewer minnows, more quality); the cup/World Cup modes draft a
// weaker squad on purpose, so lifting a trophy stays an achievement instead of a near-certainty.
// Both sum to 11 (the XI). Order is weakest→strongest.
export const POT_PICKS = [2, 4, 3, 2] as const // league: 2 minnows, 4, 3, 2 elite — a real leg-up
export const CUP_POT_PICKS = [3, 4, 2, 2] as const // cups: 3 minnows, 4, 2, 2 elite — winning stays earned
// Libertadores draws from the deepest pool (85 continental champions + every Brazilian side), so it
// gets the harshest spread — 4 minnows, a single elite — keeping the continental title the hardest
// trophy to lift (~5%). Sums to 11.
export const LIBERTADORES_POT_PICKS = [4, 4, 2, 1] as const

// The pot distribution for a given mode. Cups draft the weaker spread; the Libertadores, harsher still.
export function potPicksFor(mode: string): readonly number[] {
  if (mode === 'libertadores') return LIBERTADORES_POT_PICKS
  return mode === 'copadobrasil' || mode === 'facup' || mode === 'worldcup' || mode === 'euro' ? CUP_POT_PICKS : POT_PICKS
}

export function splitPots(squads: Squad[]): Squad[][] {
  // Computing a squad XI is the expensive part. Cache it once instead of repeating it throughout
  // Array.sort's comparator (hundreds of full XI builds for the larger cup pools).
  const sorted = squads
    .map((squad, index) => ({ squad, index, overall: squadRatings(squad).overall }))
    .sort((a, b) => a.overall - b.overall || a.index - b.index)
    .map(({ squad }) => squad)
  const pots: Squad[][] = [[], [], [], []]
  const per = Math.max(1, Math.ceil(sorted.length / 4))
  sorted.forEach((s, i) => pots[Math.min(3, Math.floor(i / per))].push(s))
  return pots
}

// The order you draft the pots in is SHUFFLED (not weakest→strongest), so the draw keeps you
// guessing — an elite pick might land first, a zebra last. Only the counts are fixed (2-4-3-2),
// so the final squad's balance is identical; just the sequence is a surprise.
export function buildPotSchedule(rng: Rng, potPicks: readonly number[] = POT_PICKS): number[] {
  const schedule: number[] = []
  potPicks.forEach((count, pot) => {
    for (let i = 0; i < count; i++) schedule.push(pot)
  })
  return shuffle(schedule, rng)
}

function buildStarsDeck(tiers: Squad[][], rng: Rng, minimumSquads: number): Squad[] {
  // Stars mode prefers Pots 1 & 2. Small 20-team pools contain only ten clubs there, though, so a
  // full XI needs the strongest available fallback instead of repeating the tenth club.
  const elite = [...tiers[3], ...tiers[2]]
  const fallbackNeeded = Math.max(0, minimumSquads - elite.length)
  const strongTierThree = fallbackNeeded > 0 ? tiers[1].slice(-fallbackNeeded) : []
  const remaining = Math.max(0, fallbackNeeded - strongTierThree.length)
  return shuffle([
    ...elite,
    ...strongTierThree,
    ...(remaining > 0 ? tiers[0].slice(-remaining) : []),
  ], rng)
}

export interface PickedPlayer {
  name: string
  overall: number
  squadId: string
  club: string
  year: number
  title: LocalizedText
  colors: { primary: string; secondary: string }
  legacy?: LocalizedText
}

export interface BlockedDraftPlayer {
  name: string
  squadId: string
}

export interface DailyDuelDraftState {
  dayIndex: number
  A: PickedPlayer
  B: PickedPlayer
  restoreRerolls: number
  selected?: DailyDuelSide
}

export interface DraftState {
  formation: Formation
  pots: Squad[][] // a shuffled deck per strength pot (Stars mode: a single merged elite deck)
  potPos: number[] // last drawn index within each pot (-1 = not drawn from yet)
  potSchedule: number[] // pot to draw from at each pick (classic: shuffled 4-3-3-1; Stars: all one deck)
  pot: number // pot the current squad was drawn from
  stars: boolean // Stars mode: every squad is a heavyweight, drawn uniformly (no tiers)
  current: Squad
  rerolls: number
  rerollsTotal: number
  adGated: number // legacy ad gate count; always 0
  picks: (PickedPlayer | null)[]
  skipped: string[] // squads skipped for free for having no player that fits
  // The unchosen Duel player stays unavailable if their squad appears later; the rest of that
  // squad remains draftable. Optional so legacy/saved DraftState objects keep working unchanged.
  blockedPlayers?: BlockedDraftPlayer[]
  dailyDuel?: DailyDuelDraftState
  // The engine version the draft is played on: it picks the draft identity map below. Missing on a
  // state saved before engine v8 (those are v7: the app fills it in when it restores the save).
  engineVersion?: number
  catalogRevision?: string
}

export function openSlotIndices(picks: (PickedPlayer | null)[]): number[] {
  return picks.map((p, i) => (p === null ? i : -1)).filter((i) => i >= 0)
}

// The same player can't play twice: "Gustavo Gómez" of Palmeiras 21 and 23 is one person.
// Homonyms (Júnior of Fla 81 ≠ Júnior of Palmeiras 99) are split by the curated map
// in data/homonyms.json: name → groups of squadIds, one group per person.
import HOMONYMS from '../data/homonyms.json'
import HOMONYMS_V8_LEGACY from '../data/v8-legacy/homonyms.json'
import PLAYER_ALIASES from '../data/playerAliases.json'
// Revision C reads B's maps with the reviewed identities of the German history on top
// (data-sources/bundesliga/history-identity-audit.md): `groups` replaces B's groups of a name and
// `aliases` adds entries. Only C reads it, so A and B draft exactly as before.
import BUNDESLIGA_HISTORY_IDENTITY from '../data/v8-bundesliga-history/identity.json'
// Revision D reads A's maps (the Sudamericana was never a B league) with the reviewed identities of
// the Sudamericana expansion on top (data-sources/homonyms/sudamericana-activation.md), written by
// scripts/sudamericana-expansion-identity.mjs. Only D reads it, so A, B and C draft exactly as before.
import SUDAMERICANA_EXPANSION_IDENTITY from '../data/v8-sudamericana-expansion/identity.json'
// The map engine v7 drafted with (PREVIOUS_ENGINE_VERSION). v8 put new squads in its groups and
// moved Danilo of Brazil, Botafogo and Flamengo 2026 into them, which changes v7 drafts, so a v7
// draft keeps the v7 map. v7 had no aliases.
import HOMONYMS_V7 from '../data/v7/homonyms.json'

const norm = (s: string) =>
  s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim()

// One person written in two ways. A squad cannot list one name twice, so the Brazil of 2026, with
// two Danilos, carries the midfielder as "Danilo Santos"; everywhere else he is plain "Danilo".
// data/playerAliases.json: squadId -> normalized name in that squad -> the same person's name and
// squad elsewhere. Identity (the homonym groups included) is then read from that other entry.
interface DraftIdentityMaps {
  groups: Record<string, string[][]>
  aliases: Record<string, Record<string, { name: string; squadId: string }>>
}

const POSITIONS_IDENTITY: DraftIdentityMaps = {
  groups: HOMONYMS as Record<string, string[][]>,
  aliases: PLAYER_ALIASES as DraftIdentityMaps['aliases'],
}
const V8_LEGACY_IDENTITY: DraftIdentityMaps = {
  groups: HOMONYMS_V8_LEGACY as Record<string, string[][]>,
  aliases: POSITIONS_IDENTITY.aliases,
}
const V7_IDENTITY: DraftIdentityMaps = { groups: HOMONYMS_V7 as Record<string, string[][]>, aliases: {} }

function withIdentityOverlay(base: DraftIdentityMaps, overlay: DraftIdentityMaps): DraftIdentityMaps {
  const aliases: DraftIdentityMaps['aliases'] = { ...base.aliases }
  for (const [squadId, names] of Object.entries(overlay.aliases)) {
    aliases[squadId] = { ...(Object.hasOwn(base.aliases, squadId) ? base.aliases[squadId] : {}), ...names }
  }
  return { groups: { ...base.groups, ...overlay.groups }, aliases }
}

const BUNDESLIGA_HISTORY_MAPS: DraftIdentityMaps = withIdentityOverlay(
  POSITIONS_IDENTITY,
  BUNDESLIGA_HISTORY_IDENTITY as DraftIdentityMaps,
)

const SUDAMERICANA_EXPANSION_MAPS: DraftIdentityMaps = withIdentityOverlay(
  V8_LEGACY_IDENTITY,
  SUDAMERICANA_EXPANSION_IDENTITY as DraftIdentityMaps,
)

function identityMaps(engineVersion: number | undefined, catalogRevision?: string): DraftIdentityMaps {
  if (engineVersion === PREVIOUS_ENGINE_VERSION) return V7_IDENTITY
  if (usesBundesligaHistoryCatalog(catalogRevision, engineVersion)) return BUNDESLIGA_HISTORY_MAPS
  if (usesSudamericanaExpansionCatalog(catalogRevision, engineVersion)) return SUDAMERICANA_EXPANSION_MAPS
  return usesPositionCatalog(catalogRevision, engineVersion) ? POSITIONS_IDENTITY : V8_LEGACY_IDENTITY
}

interface DraftPlayerIdentity {
  name: string
  squadId: string
}

function canonicalIdentity(maps: DraftIdentityMaps, name: string, squadId: string): { key: string; squadId: string } {
  const key = norm(name)
  const aliases = maps.aliases
  const alias = Object.hasOwn(aliases, squadId) && Object.hasOwn(aliases[squadId], key) ? aliases[squadId][key] : null
  return alias ? { key: norm(alias.name), squadId: alias.squadId } : { key, squadId }
}

function personKeyIn(maps: DraftIdentityMaps, name: string, squadId: string): string {
  const identity = canonicalIdentity(maps, name, squadId)
  const k = identity.key
  const groups = maps.groups[k]
  if (!groups) return k
  const idx = groups.findIndex((g) => g.includes(identity.squadId))
  // Outside the map (new data): treat as a separate person — better to allow than to block wrongly.
  return idx >= 0 ? `${k}#${idx}` : `${k}#${identity.squadId}`
}

export function personKey(name: string, squadId: string, engineVersion: number = ENGINE_VERSION, catalogRevision?: string): string {
  return personKeyIn(identityMaps(engineVersion, catalogRevision), name, squadId)
}

function knownHomonymGroup(maps: DraftIdentityMaps, player: DraftPlayerIdentity): number | null {
  const identity = canonicalIdentity(maps, player.name, player.squadId)
  const groups = maps.groups[identity.key]
  const index = groups?.findIndex((group) => group.includes(identity.squadId)) ?? -1
  return index >= 0 ? index : null
}

function draftPlayersConflict(
  maps: DraftIdentityMaps,
  candidate: DraftPlayerIdentity,
  existing: DraftPlayerIdentity,
): boolean {
  if (personKeyIn(maps, candidate.name, candidate.squadId) === personKeyIn(maps, existing.name, existing.squadId)) {
    return true
  }
  if (canonicalIdentity(maps, candidate.name, candidate.squadId).key !== canonicalIdentity(maps, existing.name, existing.squadId).key) return false
  // Keep the conservative display-name block unless both squads are explicitly mapped to
  // different people. An unlisted squad must not turn a common cross-squad duplicate into two.
  return knownHomonymGroup(maps, candidate) === null || knownHomonymGroup(maps, existing) === null
}

/** Whether two drafted players are one person, on the identity map of `engineVersion`. */
export function samePersonInDraft(
  candidate: DraftPlayerIdentity,
  existing: DraftPlayerIdentity,
  engineVersion: number = ENGINE_VERSION,
  catalogRevision?: string,
): boolean {
  return draftPlayersConflict(identityMaps(engineVersion, catalogRevision), candidate, existing)
}

function alreadyPicked(
  maps: DraftIdentityMaps,
  picks: (PickedPlayer | null)[],
  player: Player,
  squadId: string,
  blockedPlayers: readonly BlockedDraftPlayer[] = [],
): boolean {
  const candidate = { name: player.name, squadId }
  return blockedPlayers.some((blocked) => draftPlayersConflict(maps, candidate, blocked)) ||
    picks.some((pick) => pick !== null && draftPlayersConflict(maps, candidate, pick))
}

export function eligibleSlotsFor(player: Player, state: DraftState): number[] {
  if (alreadyPicked(identityMaps(state.engineVersion, state.catalogRevision), state.picks, player, state.current.id, state.blockedPlayers)) return []
  return openSlotIndices(state.picks).filter((i) =>
    player.pos.includes(state.formation.slots[i].pos),
  )
}

export function squadHasFit(
  squad: Squad,
  formation: Formation,
  picks: (PickedPlayer | null)[],
  blockedPlayers: readonly BlockedDraftPlayer[] = [],
  engineVersion: number = ENGINE_VERSION,
  catalogRevision?: string,
): boolean {
  return squadHasFitIn(identityMaps(engineVersion, catalogRevision), squad, formation, picks, blockedPlayers)
}

function squadHasFitIn(
  maps: DraftIdentityMaps,
  squad: Squad,
  formation: Formation,
  picks: (PickedPlayer | null)[],
  blockedPlayers: readonly BlockedDraftPlayer[] = [],
): boolean {
  const open = picks.map((p, i) => (p === null ? formation.slots[i].pos : null)).filter(Boolean)
  return squad.players.some(
    (pl) => !alreadyPicked(maps, picks, pl, squad.id, blockedPlayers) && pl.pos.some((pos) => open.includes(pos)),
  )
}

function findNextDraftSquad(
  maps: DraftIdentityMaps,
  deck: Squad[],
  from: number,
  formation: Formation,
  picks: (PickedPlayer | null)[],
  skipped: string[],
  blockedPlayers: readonly BlockedDraftPlayer[] = [],
  excludedSquads: ReadonlySet<string> = new Set(picks.flatMap((pick) => pick ? [pick.squadId] : [])),
): { squad: Squad; pos: number } | null {
  if (deck.length === 0) return null
  const start = ((from % deck.length) + deck.length) % deck.length
  for (let offset = 0; offset < deck.length; offset++) {
    const pos = (start + offset) % deck.length
    const squad = deck[pos]
    if (excludedSquads.has(squad.id)) continue
    if (!squadHasFitIn(maps, squad, formation, picks, blockedPlayers)) {
      if (!skipped.includes(squad.id)) skipped.push(squad.id)
      continue
    }
    return { squad, pos }
  }
  return null
}

function drawScheduledSquad(
  maps: DraftIdentityMaps,
  pots: Squad[][],
  potPos: number[],
  requestedPot: number,
  formation: Formation,
  picks: (PickedPlayer | null)[],
  skipped: string[],
  blockedPlayers: readonly BlockedDraftPlayer[] = [],
): { squad: Squad; pot: number; potPos: number[] } | null {
  const nextPotPos = [...potPos]
  const order = [...new Set([requestedPot, 3, 2, 1, 0])]
  for (const pot of order) {
    const deck = pots[pot] ?? []
    const next = findNextDraftSquad(
      maps,
      deck,
      (nextPotPos[pot] ?? -1) + 1,
      formation,
      picks,
      skipped,
      blockedPlayers,
    )
    if (!next) continue
    nextPotPos[pot] = next.pos
    return { squad: next.squad, pot, potPos: nextPotPos }
  }
  return null
}

function pickedPlayerFromSquad(squad: Squad, player: Player, overall = player.overall): PickedPlayer {
  return {
    name: player.name,
    overall,
    squadId: squad.id,
    club: squad.club,
    year: squad.year,
    title: squad.title,
    colors: squad.colors,
    legacy: player.facts.legado,
  }
}

function dailyDuelChoice(
  squads: readonly Squad[],
  duel: DailyDuel,
  side: DailyDuelSide,
): { picked: PickedPlayer; player: Player } {
  const ref = duel[side]
  const squad = squads.find((candidate) => candidate.id === ref.squadId)
  if (!squad) throw new Error(`Daily Duel ${side}: missing squad ${ref.squadId}`)
  const source = squad.players.find((candidate) => candidate.name === ref.playerName)
  if (!source) throw new Error(`Daily Duel ${side}: missing player ${ref.playerName} in ${ref.squadId}`)
  return {
    picked: pickedPlayerFromSquad(squad, source, ref.overall),
    player: { ...source, overall: ref.overall },
  }
}

function startDraftInternal(
  squads: Squad[],
  formation: Formation,
  rng: Rng,
  rerolls: number,
  stars: boolean,
  potPicks: readonly number[],
  adGated: number,
  engineVersion: number,
  catalogRevision?: string,
  duel?: DailyDuel,
): DraftState {
  const maps = identityMaps(engineVersion, catalogRevision)
  const tiers = splitPots(squads).map((p) => shuffle(p, rng))
  const n = formation.slots.length
  // Stars mode: a single unique deck from the two strongest pots. Classic: scheduled picks across
  // all pots, in a shuffled order.
  const pots = stars ? [buildStarsDeck(tiers, rng, n)] : tiers
  const potSchedule = stars ? new Array<number>(n).fill(0) : buildPotSchedule(rng, potPicks)
  const picks = formation.slots.map(() => null)
  const skipped: string[] = []
  const potPos = stars ? [-1] : [-1, -1, -1, -1]

  if (duel) {
    if (!stars) {
      const zebraIndex = potSchedule.indexOf(0)
      if (zebraIndex < 0) throw new Error('Daily Duel requires a zebra draft slot')
      // The Duel is the first offer and consumes one pot-0 pick. Moving (rather than replacing) the
      // first zebra preserves the relative shuffled order of all ten ordinary offers.
      const [zebra] = potSchedule.splice(zebraIndex, 1)
      potSchedule.unshift(zebra)
    }
    // A Stars Duel keeps the forced A/B opener, then consumes the first slot of the normal
    // heavyweight schedule. That leaves ten ordinary elite offers after the selected duelist.
    const A = dailyDuelChoice(squads, duel, 'A')
    const B = dailyDuelChoice(squads, duel, 'B')
    const current: Squad = {
      id: `daily-duel-${duel.dayIndex}`,
      year: Number(dailyDuelDateForDayIndex(duel.dayIndex).slice(0, 4)),
      club: `${A.picked.club} × ${B.picked.club}`,
      shortName: 'DUEL',
      title: { pt: 'Duelo diário', en: 'Daily Duel', es: 'Duelo diario' },
      titleType: 'guest',
      league: duel.pool,
      colors: { primary: A.picked.colors.primary, secondary: B.picked.colors.primary },
      curiosity: { pt: 'Escolha um lado.', en: 'Choose a side.', es: 'Elige un lado.' },
      // Index is the compact replay contract: 0 = A, 1 = B.
      players: [A.player, B.player],
    }
    return {
      formation,
      pots,
      potPos,
      potSchedule,
      pot: 0,
      stars,
      current,
      // The opening Duel cannot be rerolled. Credits return immediately after the choice.
      rerolls: 0,
      rerollsTotal: 0,
      adGated,
      picks,
      skipped,
      dailyDuel: { dayIndex: duel.dayIndex, A: A.picked, B: B.picked, restoreRerolls: rerolls },
      engineVersion,
      ...(catalogRevision !== undefined ? { catalogRevision } : {}),
    }
  }

  const first = drawScheduledSquad(maps, pots, potPos, potSchedule[0], formation, picks, skipped)
  if (!first) throw new Error('No draft squad can fill the selected formation')
  return {
    formation, pots, potPos: first.potPos, potSchedule, pot: first.pot, stars, current: first.squad,
    rerolls, rerollsTotal: rerolls, adGated, picks, skipped, engineVersion,
    ...(catalogRevision !== undefined ? { catalogRevision } : {}),
  }
}

export function startDraft(
  squads: Squad[],
  formation: Formation,
  rng: Rng,
  rerolls: number = REROLLS,
  stars: boolean = false,
  potPicks: readonly number[] = POT_PICKS,
  adGated: number = 0,
  engineVersion: number = ENGINE_VERSION,
  catalogRevision?: string,
): DraftState {
  return startDraftInternal(squads, formation, rng, rerolls, stars, potPicks, adGated, engineVersion, catalogRevision)
}

export function startDailyDuelDraft(
  squads: Squad[],
  formation: Formation,
  rng: Rng,
  duel: DailyDuel,
  rerolls: number = REROLLS,
  stars: boolean = false,
  potPicks: readonly number[] = POT_PICKS,
  adGated: number = 0,
  engineVersion: number = ENGINE_VERSION,
  catalogRevision?: string,
): DraftState {
  return startDraftInternal(squads, formation, rng, rerolls, stars, potPicks, adGated, engineVersion, catalogRevision, duel)
}

export function pickPlayer(state: DraftState, player: Player, slotIndex: number): DraftState {
  const picks = [...state.picks]
  const pendingDuel = state.dailyDuel && !state.dailyDuel.selected ? state.dailyDuel : undefined
  let dailyDuel = state.dailyDuel
  let blockedPlayers = state.blockedPlayers
  let rerolls = state.rerolls
  let rerollsTotal = state.rerollsTotal
  if (pendingDuel) {
    const choiceIndex = state.current.players.indexOf(player)
    if (choiceIndex !== 0 && choiceIndex !== 1) throw new Error('Daily Duel choice must be player A or B')
    const selected: DailyDuelSide = choiceIndex === 0 ? 'A' : 'B'
    const unchosen: DailyDuelSide = selected === 'A' ? 'B' : 'A'
    picks[slotIndex] = pendingDuel[selected]
    blockedPlayers = [
      ...(state.blockedPlayers ?? []),
      { name: pendingDuel[unchosen].name, squadId: pendingDuel[unchosen].squadId },
    ]
    dailyDuel = { ...pendingDuel, selected }
    rerolls = pendingDuel.restoreRerolls
    rerollsTotal = pendingDuel.restoreRerolls
  } else {
    picks[slotIndex] = pickedPlayerFromSquad(state.current, player)
  }
  if (picks.every((p) => p !== null)) {
    return { ...state, picks, blockedPlayers, dailyDuel, rerolls, rerollsTotal }
  }
  // The pot for the NEXT pick comes from the shuffled schedule (potPos starts at -1, so the
  // first draw from any pot begins at index 0; +1 always advances, even when pots interleave).
  const requestedPot = state.potSchedule[picks.filter((p) => p !== null).length]
  const skipped = [...state.skipped]
  const next = drawScheduledSquad(
    identityMaps(state.engineVersion, state.catalogRevision),
    state.pots,
    state.potPos,
    requestedPot,
    state.formation,
    picks,
    skipped,
    blockedPlayers,
  )
  if (!next) throw new Error('Draft pool exhausted before the formation was complete')
  return {
    ...state,
    picks,
    current: next.squad,
    pot: next.pot,
    potPos: next.potPos,
    skipped,
    blockedPlayers,
    dailyDuel,
    rerolls,
    rerollsTotal,
  }
}

// Reroll stays within the CURRENT pot — you only see another club of the same tier.
export function reroll(state: DraftState): DraftState {
  if (state.dailyDuel && !state.dailyDuel.selected) return state
  if (state.rerolls <= 0) return state
  const skipped = [...state.skipped]
  const potPos = [...state.potPos]
  const excluded = new Set(state.picks.flatMap((pick) => pick ? [pick.squadId] : []))
  excluded.add(state.current.id)
  const next = findNextDraftSquad(
    identityMaps(state.engineVersion, state.catalogRevision),
    state.pots[state.pot],
    state.potPos[state.pot] + 1,
    state.formation,
    state.picks,
    skipped,
    state.blockedPlayers,
    excluded,
  )
  // A re-roll is pot-specific. If that pot has no different legal squad left, keep both the current
  // club and the player's re-roll credit instead of stepping backward to a repeated club.
  if (!next) return state
  potPos[state.pot] = next.pos
  return { ...state, current: next.squad, potPos, skipped, rerolls: state.rerolls - 1 }
}

export function isDraftDone(state: DraftState): boolean {
  return state.picks.every((p) => p !== null)
}

// ───────────── Manager Mode draft: builds a 22-player ROSTER, up to 2 per draw ─────────────

import {
  ROSTER_TARGET, MAX_GOALKEEPERS, MIN_GOALKEEPERS, PICKS_PER_SQUAD, type RosterPlayer,
} from './roster'

export const MIDSEASON_DRAFT_PICKS = 3
export const MIDSEASON_ROSTER_TARGET = ROSTER_TARGET + MIDSEASON_DRAFT_PICKS

export interface RosterDraftState {
  pots?: Squad[][]
  potPos?: number[]
  potSchedule?: number[] // squad-level schedule; each squad grants PICKS_PER_SQUAD signings
  pot?: number
  schedulePos?: number
  stars?: boolean
  // Legacy linear deck fields remain for old localStorage draft snapshots.
  deck: Squad[]
  deckPos: number
  current: Squad
  rerolls: number
  rerollsTotal: number
  adGated: number // legacy ad gate count; always 0
  roster: RosterPlayer[]
  picksInCurrent: number
  engineVersion?: number // as DraftState.engineVersion
  catalogRevision?: string
}

export interface MidSeasonDraftState {
  pots: Squad[][]
  potPos: number[]
  potSchedule: number[]
  pot: number
  schedulePos: number
  current: Squad
  roster: RosterPlayer[]
  baseRosterSize: number
  signings: RosterPlayer[]
  engineVersion?: number // as DraftState.engineVersion
  catalogRevision?: string
}

type DraftEdition = Pick<DraftState, 'engineVersion' | 'catalogRevision'>

function squadHasSignable(squad: Squad, roster: RosterPlayer[], edition: DraftEdition): boolean {
  const state = { engineVersion: edition.engineVersion, catalogRevision: edition.catalogRevision, roster }
  return squad.players.some((p) => canSign(state, p, squad.id))
}

function findNextForRoster(deck: Squad[], from: number, roster: RosterPlayer[], edition: DraftEdition): { squad: Squad; pos: number } | null {
  let i = Math.max(0, from)
  while (i < deck.length && !squadHasSignable(deck[i], roster, edition)) i++
  return i < deck.length ? { squad: deck[i], pos: i } : null
}

function drawRosterSquad(
  state: RosterDraftState,
  roster: RosterPlayer[],
  schedulePos: number,
  forcedPot?: number,
): Partial<RosterDraftState> | null {
  const pots = state.pots
  const potPos = state.potPos
  const potSchedule = state.potSchedule
  if (!pots || !potPos || !potSchedule) {
    const next = findNextForRoster(state.deck, state.deckPos + 1, roster, state)
    return next ? { current: next.squad, deckPos: next.pos } : null
  }

  const nextPotPos = [...potPos]
  const scheduledPot = potSchedule[Math.min(schedulePos, potSchedule.length - 1)] ?? 0
  const order = forcedPot !== undefined
    ? [forcedPot]
    : [...new Set([scheduledPot, 3, 2, 1, 0])]

  for (const pot of order) {
    const deck = pots[pot] ?? []
    const next = findNextForRoster(deck, (nextPotPos[pot] ?? -1) + 1, roster, state)
    if (!next) continue
    nextPotPos[pot] = next.pos
    return {
      current: next.squad,
      pot,
      potPos: nextPotPos,
      schedulePos,
    }
  }

  return null
}

export function startRosterDraft(
  squads: Squad[],
  rng: Rng,
  rerolls: number = REROLLS,
  adGated: number = 0,
  stars: boolean = false,
  potPicks: readonly number[] = POT_PICKS,
  engineVersion: number = ENGINE_VERSION,
  catalogRevision?: string,
): RosterDraftState {
  const edition = { engineVersion, ...(catalogRevision !== undefined ? { catalogRevision } : {}) }
  const tiers = splitPots(squads).map((p) => shuffle(p, rng))
  const pots = stars ? [buildStarsDeck(tiers, rng, Math.ceil(ROSTER_TARGET / PICKS_PER_SQUAD))] : tiers
  const potSchedule = stars ? new Array<number>(Math.ceil(ROSTER_TARGET / PICKS_PER_SQUAD)).fill(0) : buildPotSchedule(rng, potPicks)
  const potPos = stars ? [-1] : [-1, -1, -1, -1]
  const scheduledPot = potSchedule[0] ?? 0
  let pot = scheduledPot
  let first = findNextForRoster(pots[pot] ?? [], 0, [], edition)
  if (!first) {
    for (const fallbackPot of [...new Set([scheduledPot, 3, 2, 1, 0])]) {
      first = findNextForRoster(pots[fallbackPot] ?? [], 0, [], edition)
      if (!first) continue
      pot = fallbackPot
      break
    }
  }
  if (!first) throw new Error('roster draft requires at least one squad with a signable player')
  const { squad, pos } = first
  potPos[pot] = pos
  const deck = pots.flat()
  return {
    pots, potPos, potSchedule, pot, schedulePos: 0, stars,
    deck, deckPos: 0, current: squad,
    rerolls, rerollsTotal: rerolls, adGated,
    roster: [], picksInCurrent: 0, ...edition,
  }
}

export function canSign(
  state: Pick<RosterDraftState, 'roster' | 'engineVersion' | 'catalogRevision'>,
  player: Player,
  squadId: string,
  maxRoster: number = ROSTER_TARGET,
): boolean {
  const { roster } = state
  if (roster.length >= maxRoster) return false
  const candidate = { name: player.name, squadId }
  const maps = identityMaps(state.engineVersion, state.catalogRevision)
  if (roster.some((entry) => draftPlayersConflict(maps, candidate, entry))) return false
  const isGoalkeeper = player.pos.includes('GOL')
  const goalkeepers = roster.filter((e) => e.pos.includes('GOL')).length
  if (isGoalkeeper && goalkeepers >= MAX_GOALKEEPERS) return false
  // Reserves the last slots for the mandatory minimum of goalkeepers.
  const openSlots = maxRoster - roster.length
  const goalkeepersMissing = Math.max(0, MIN_GOALKEEPERS - goalkeepers)
  if (!isGoalkeeper && openSlots <= goalkeepersMissing) return false
  return true
}

export function sign(state: RosterDraftState, player: Player): RosterDraftState {
  if (!canSign(state, player, state.current.id)) return state
  const roster = [
    ...state.roster,
    {
      name: player.name, pos: player.pos, overall: player.overall,
      club: state.current.club, year: state.current.year, squadId: state.current.id,
      legacy: player.facts.legado,
      yellowCards: 0, suspendedGames: 0, injuredGames: 0, fatigue: 0,
    },
  ]
  const picksInCurrent = state.picksInCurrent + 1
  const isFull = roster.length >= ROSTER_TARGET
  if (!isFull && picksInCurrent >= PICKS_PER_SQUAD) {
    const next = drawRosterSquad(state, roster, (state.schedulePos ?? 0) + 1)
    return next
      ? { ...state, ...next, roster, picksInCurrent: 0 }
      : { ...state, roster, picksInCurrent }
  }
  return { ...state, roster, picksInCurrent }
}

// Signing 2 per squad is MANDATORY: you can only advance manually if the current squad
// has no one left to sign (duplicates/goalkeeper limit).
export function noSignableLeft(state: RosterDraftState): boolean {
  return !state.current.players.some((p) => canSign(state, p, state.current.id))
}

export function nextSquad(state: RosterDraftState): RosterDraftState {
  if (!noSignableLeft(state)) return state
  const next = drawRosterSquad(state, state.roster, (state.schedulePos ?? 0) + 1)
  return next ? { ...state, ...next, picksInCurrent: 0 } : state
}

// Reroll: rejects the drawn squad (costs 1). Can be used mid-round:
// if you already signed 1, the re-drawn squad only grants the 1 remaining pick.
export function rerollSquad(state: RosterDraftState): RosterDraftState {
  if (state.rerolls <= 0 || state.picksInCurrent >= PICKS_PER_SQUAD) return state
  const next = drawRosterSquad(state, state.roster, state.schedulePos ?? 0, state.pot)
  return next ? { ...state, ...next, rerolls: state.rerolls - 1 } : state
}

export function rosterDraftDone(state: RosterDraftState): boolean {
  return state.roster.length >= ROSTER_TARGET
}

const canSignMidSeason = (state: Pick<MidSeasonDraftState, 'roster' | 'engineVersion' | 'catalogRevision'>, player: Player, squadId: string): boolean =>
  canSign(state, player, squadId, MIDSEASON_ROSTER_TARGET)

function squadHasMidSeasonSignable(squad: Squad, roster: RosterPlayer[], edition: DraftEdition): boolean {
  const state = { engineVersion: edition.engineVersion, catalogRevision: edition.catalogRevision, roster }
  return squad.players.some((p) => canSignMidSeason(state, p, squad.id))
}

function findNextMidSeasonSquad(deck: Squad[], from: number, roster: RosterPlayer[], edition: DraftEdition): { squad: Squad; pos: number } | null {
  let i = Math.max(0, from)
  while (i < deck.length && !squadHasMidSeasonSignable(deck[i], roster, edition)) i++
  return i < deck.length ? { squad: deck[i], pos: i } : null
}

function drawMidSeasonSquad(
  state: Pick<MidSeasonDraftState, 'pots' | 'potPos' | 'potSchedule' | 'engineVersion' | 'catalogRevision'>,
  roster: RosterPlayer[],
  schedulePos: number,
): Partial<MidSeasonDraftState> | null {
  const nextPotPos = [...state.potPos]
  const scheduledPot = state.potSchedule[schedulePos]
  if (scheduledPot === undefined) return null
  const fallback = scheduledPot === 1 || scheduledPot === 2 ? [scheduledPot, scheduledPot === 1 ? 2 : 1] : [scheduledPot]
  for (const pot of fallback) {
    const next = findNextMidSeasonSquad(state.pots[pot] ?? [], (nextPotPos[pot] ?? -1) + 1, roster, state)
    if (!next) continue
    nextPotPos[pot] = next.pos
    return { current: next.squad, pot, potPos: nextPotPos, schedulePos }
  }
  return null
}

export function startMidSeasonDraft(
  squads: Squad[],
  rng: Rng,
  roster: RosterPlayer[],
  engineVersion: number = ENGINE_VERSION,
  catalogRevision?: string,
): MidSeasonDraftState {
  const edition = { engineVersion, ...(catalogRevision !== undefined ? { catalogRevision } : {}) }
  const pots = splitPots(squads).map((p) => shuffle(p, rng))
  const flexiblePot = rng() < 0.5 ? 1 : 2
  const potSchedule = shuffle([3, 0, flexiblePot], rng)
  const potPos = [-1, -1, -1, -1]
  const first = drawMidSeasonSquad({ pots, potPos, potSchedule, ...edition }, roster, 0)
  if (!first) throw new Error('No mid-season draft squad available')
  return {
    pots,
    potPos: first.potPos ?? potPos,
    potSchedule,
    pot: first.pot ?? potSchedule[0],
    schedulePos: 0,
    current: first.current!,
    roster: roster.map((p) => ({ ...p })),
    baseRosterSize: roster.length,
    signings: [],
    ...edition,
  }
}

export function canSignMidSeasonPlayer(state: MidSeasonDraftState, player: Player): boolean {
  return canSignMidSeason(state, player, state.current.id)
}

export function signMidSeasonPlayer(state: MidSeasonDraftState, player: Player): MidSeasonDraftState {
  if (!canSignMidSeasonPlayer(state, player)) return state
  const signing: RosterPlayer = {
    name: player.name, pos: player.pos, overall: player.overall,
    club: state.current.club, year: state.current.year, squadId: state.current.id,
    legacy: player.facts.legado,
    yellowCards: 0, suspendedGames: 0, injuredGames: 0, fatigue: 0,
  }
  const roster = [...state.roster, signing]
  const signings = [...state.signings, signing]
  if (signings.length >= MIDSEASON_DRAFT_PICKS) return { ...state, roster, signings }
  const next = drawMidSeasonSquad(state, roster, state.schedulePos + 1)
  return next ? { ...state, ...next, roster, signings } : { ...state, roster, signings }
}

export function midSeasonDraftDone(state: MidSeasonDraftState): boolean {
  return state.signings.length >= MIDSEASON_DRAFT_PICKS || state.roster.length >= MIDSEASON_ROSTER_TARGET
}
