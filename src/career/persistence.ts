import { CLUBS } from '../data/clubs'
import { CAREER_KEY, clearCareerSeason, loadCareerSeasonCheckpoint, type SaveData } from '../persistence'
import { scopedStorageKey, type StorageScope } from '../storageScope'
import type { CareerDraftState } from './careerDraft'
import { isCareerCompetition, isCareerCompetitionResults, isCareerRegion, matchesCareerCompetition } from './fixtures'
import { careerRosterId, remapCareerLineup } from './seasonRoster'
import { applyCareerMatchPrep } from './tactics'
import type {
  CareerBoardState, CareerFinances, CareerMarketOffer, CareerNewsItem, CareerPlayer,
  CareerPressEvent, CareerScoutMission, CareerScoutReport, CareerSeasonSummary, CareerState, CareerTactics,
  TrainingGrowthEntry, TrainingPlan, YouthProspect,
} from './types'

const CAREER_DRAFT_KEY = '38-0:career-draft'
const CLUB_IDS = new Set(CLUBS.map((club) => club.id))
const OUTCOMES = new Set(['champion', 'eliminated', 'failed'])
const BOARD_OBJECTIVES = new Set(['title', 'top4', 'midtable', 'avoid-relegation', 'promotion'])
const BOARD_STATUSES = new Set(['secure', 'under-pressure', 'sacked'])
const NEWS_KINDS = new Set(['season-end', 'board', 'transfer-in', 'transfer-out', 'youth', 'training', 'scout', 'press', 'finance'])
const SCOUT_SECTORS = new Set(['all', 'GOL', 'DEF', 'MID', 'ATT'])
const PRESS_TRIGGERS = new Set(['debut', 'big-win', 'slump', 'knockout', 'star-contract', 'title-race', 'tactical-check'])
const PLAY_STYLES = new Set(['defensive', 'balanced', 'offensive'])

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function isDeparture(value: unknown): boolean {
  return isObject(value) &&
    typeof value.playerName === 'string' && value.playerName.length > 0 && value.playerName.length <= 100 &&
    (value.reason === 'retired' || value.reason === 'contract-expired')
}

function isSeasonSummary(value: unknown): value is CareerSeasonSummary {
  if (!isObject(value)) return false
  return Number.isInteger(value.seasonNumber) && (value.seasonNumber as number) > 0 &&
    Number.isInteger(value.seed) && (value.seed as number) >= 0 && (value.seed as number) <= 0xffffffff &&
    typeof value.outcome === 'string' && OUTCOMES.has(value.outcome) &&
    Number.isInteger(value.matches) && (value.matches as number) >= 0 &&
    typeof value.finishedAt === 'string' &&
    Number.isInteger(value.position) && (value.position as number) >= 1 && (value.position as number) <= 30 &&
    (value.division === 'A' || value.division === 'B') &&
    (value.divisionAfter === 'A' || value.divisionAfter === 'B') &&
    (value.competitions === undefined || isCareerCompetitionResults(value.competitions)) &&
    (value.movement === undefined || value.movement === 'promoted' || value.movement === 'relegated') &&
    (value.departures === undefined || (Array.isArray(value.departures) && value.departures.length <= 60 && value.departures.every(isDeparture)))
}

function isScoutMission(value: unknown): value is CareerScoutMission {
  return isObject(value) &&
    typeof value.id === 'string' && value.id.length > 0 && value.id.length <= 140 &&
    typeof value.sector === 'string' && SCOUT_SECTORS.has(value.sector) &&
    Number.isInteger(value.roundsLeft) && (value.roundsLeft as number) >= 0 && (value.roundsLeft as number) <= 10
}

function isPressEvent(value: unknown): value is CareerPressEvent {
  return isObject(value) &&
    typeof value.id === 'string' && value.id.length > 0 && value.id.length <= 140 &&
    Number.isInteger(value.round) && (value.round as number) >= 0 && (value.round as number) <= 120 &&
    typeof value.trigger === 'string' && PRESS_TRIGGERS.has(value.trigger) &&
    (value.subjectPlayer === undefined || (typeof value.subjectPlayer === 'string' && value.subjectPlayer.length <= 100))
}

export function isCareerState(value: unknown): value is CareerState {
  if (!isObject(value) || value.schema !== 1) return false
  if (typeof value.id !== 'string' || value.id.length < 1 || value.id.length > 100) return false
  if (!Number.isInteger(value.seed) || (value.seed as number) < 0 || (value.seed as number) > 0xffffffff) return false
  if (typeof value.createdAt !== 'string' || typeof value.managerName !== 'string' ||
      value.managerName.trim().length < 1 || value.managerName.length > 40) return false
  if (typeof value.clubId !== 'string' || (value.clubId !== 'custom' && !CLUB_IDS.has(value.clubId)) ||
      typeof value.clubName !== 'string' || value.clubName.length < 1 || value.clubName.length > 80) return false
  if (value.division !== 'A' && value.division !== 'B') return false
  if (value.region !== undefined && !isCareerRegion(value.region)) return false
  if (!Number.isInteger(value.seasonNumber) || (value.seasonNumber as number) < 1) return false
  if (value.status !== 'ready' && value.status !== 'drafting' && value.status !== 'in-season') return false
  if ((value.status === 'drafting' || value.status === 'in-season') &&
      (!Number.isInteger(value.activeSeed) || (value.activeSeed as number) < 0 || (value.activeSeed as number) > 0xffffffff)) return false
  if (value.status === 'ready' && value.activeSeed !== undefined) return false
  if (!Number.isInteger(value.matchesPlayedInSeason) || (value.matchesPlayedInSeason as number) < 0 || (value.matchesPlayedInSeason as number) > 120) return false
  if (value.lastMatchRevenue !== null && (!Number.isFinite(value.lastMatchRevenue) || (value.lastMatchRevenue as number) < 0)) return false
  if (!Number.isInteger(value.trainingWeeksUsed) || (value.trainingWeeksUsed as number) < 0 || (value.trainingWeeksUsed as number) > 10) return false
  if (!Number.isInteger(value.morale) || (value.morale as number) < 0 || (value.morale as number) > 100) return false
  return Array.isArray(value.seasons) && value.seasons.every(isSeasonSummary) &&
    Array.isArray(value.squad) && value.squad.length <= 60 && value.squad.every(isCareerPlayer) &&
    isCareerFinances(value.finances) && isTrainingPlan(value.training) &&
    Array.isArray(value.lastTrainingReport) && value.lastTrainingReport.length <= 60 && value.lastTrainingReport.every(isTrainingGrowthEntry) &&
    Array.isArray(value.academy) && value.academy.length <= 8 && value.academy.every(isYouthProspect) &&
    Array.isArray(value.marketOffers) && value.marketOffers.length <= 20 && value.marketOffers.every(isMarketOffer) &&
    isBoardState(value.board) &&
    Array.isArray(value.news) && value.news.length <= 12 && value.news.every(isNewsItem) &&
    Array.isArray(value.scouts) && value.scouts.length <= 12 && value.scouts.every(isScoutReport) &&
    Array.isArray(value.activeScoutMissions) && value.activeScoutMissions.length <= 5 && value.activeScoutMissions.every(isScoutMission) &&
    (value.pendingPress === null || isPressEvent(value.pendingPress)) &&
    isCareerTactics(value.tactics)
}

function isTrainingGrowthEntry(value: unknown): value is TrainingGrowthEntry {
  return isObject(value) &&
    typeof value.playerId === 'string' && value.playerId.length > 0 &&
    typeof value.playerName === 'string' && value.playerName.length > 0 &&
    Number.isInteger(value.fromOverall) && Number.isInteger(value.toOverall) && Number.isInteger(value.delta)
}

function isBoardState(value: unknown): value is CareerBoardState {
  return isObject(value) &&
    Number.isInteger(value.confidence) && (value.confidence as number) >= 0 && (value.confidence as number) <= 100 &&
    typeof value.objective === 'string' && BOARD_OBJECTIVES.has(value.objective) &&
    typeof value.status === 'string' && BOARD_STATUSES.has(value.status)
}

function isNewsItem(value: unknown): value is CareerNewsItem {
  return isObject(value) &&
    typeof value.id === 'string' && value.id.length > 0 &&
    Number.isInteger(value.seasonNumber) && (value.seasonNumber as number) > 0 &&
    typeof value.kind === 'string' && NEWS_KINDS.has(value.kind) &&
    typeof value.subject === 'string' && value.subject.length > 0 &&
    (value.detail === undefined || typeof value.detail === 'string')
}

function isScoutReport(value: unknown): value is CareerScoutReport {
  return isObject(value) &&
    typeof value.id === 'string' && value.id.length > 0 &&
    isCareerPlayer(value.player) &&
    typeof value.sector === 'string' && SCOUT_SECTORS.has(value.sector) &&
    (value.grade === 'A' || value.grade === 'B' || value.grade === 'C') &&
    Number.isFinite(value.estimatedFee) && (value.estimatedFee as number) >= 0 &&
    Number.isFinite(value.estimatedWage) && (value.estimatedWage as number) >= 0
}

function isCareerTactics(value: unknown): value is CareerTactics {
  if (!isObject(value) || !isObject(value.roles)) return false
  return typeof value.formationId === 'string' && value.formationId.length > 0 &&
    typeof value.style === 'string' && PLAY_STYLES.has(value.style) &&
    (value.pressing === 'low' || value.pressing === 'normal' || value.pressing === 'high') &&
    (value.tempo === 'patient' || value.tempo === 'balanced' || value.tempo === 'direct') &&
    (value.roles.defense === 'solid' || value.roles.defense === 'ball-playing') &&
    (value.roles.midfield === 'anchor' || value.roles.midfield === 'box-to-box' || value.roles.midfield === 'playmaker') &&
    (value.roles.attack === 'poacher' || value.roles.attack === 'pressing-forward' || value.roles.attack === 'wing-play') &&
    Number.isInteger(value.familiarity) && (value.familiarity as number) >= 0 && (value.familiarity as number) <= 100
}

function isCareerPlayer(value: unknown): value is CareerPlayer {
  if (!isObject(value)) return false
  return typeof value.id === 'string' && value.id.length > 0 && value.id.length <= 180 &&
    typeof value.name === 'string' && value.name.length > 0 && value.name.length <= 100 &&
    Array.isArray(value.pos) && value.pos.length > 0 && value.pos.every((pos) =>
      typeof pos === 'string' && ['GOL', 'LD', 'ZAG', 'LE', 'VOL', 'MEI', 'PD', 'PE', 'CA'].includes(pos)) &&
    Number.isInteger(value.overall) && (value.overall as number) >= 20 && (value.overall as number) <= 99 &&
    typeof value.club === 'string' && Number.isInteger(value.year) && typeof value.squadId === 'string' &&
    Number.isInteger(value.yellowCards) && (value.yellowCards as number) >= 0 &&
    Number.isInteger(value.suspendedGames) && (value.suspendedGames as number) >= 0 &&
    Number.isInteger(value.injuredGames) && (value.injuredGames as number) >= 0 &&
    Number.isFinite(value.fatigue) && (value.fatigue as number) >= 0 && (value.fatigue as number) <= 100 &&
    Number.isInteger(value.age) && (value.age as number) >= 16 && (value.age as number) <= 100 &&
    Number.isInteger(value.potential) && (value.potential as number) >= (value.overall as number) && (value.potential as number) <= 99 &&
    Number.isFinite(value.marketValue) && (value.marketValue as number) >= 0 &&
    Number.isFinite(value.monthlyWage) && (value.monthlyWage as number) >= 0 &&
    Number.isInteger(value.contractYears) && (value.contractYears as number) >= 0 && (value.contractYears as number) <= 10 &&
    (value.xp === undefined || (Number.isFinite(value.xp) && (value.xp as number) >= 0 && (value.xp as number) <= 100))
}

function isCareerFinances(value: unknown): value is CareerFinances {
  if (!isObject(value) || !Number.isFinite(value.cash) || !Number.isFinite(value.transferBudget) ||
      !Number.isFinite(value.wageBudget) || (value.transferBudget as number) < 0 ||
      (value.wageBudget as number) < 0 || !Array.isArray(value.ledger) || value.ledger.length > 10) return false
  return value.ledger.every((entry) => isObject(entry) &&
    Number.isInteger(entry.seasonNumber) && (entry.seasonNumber as number) > 0 &&
    Number.isFinite(entry.revenue) && Number.isFinite(entry.wages) &&
    Number.isFinite(entry.net) && Number.isFinite(entry.cashAfter))
}

function isTrainingPlan(value: unknown): value is TrainingPlan {
  return isObject(value) &&
    (value.focus === 'balanced' || value.focus === 'attack' || value.focus === 'defense' ||
      value.focus === 'midfield') &&
    (value.intensity === 'light' || value.intensity === 'normal' || value.intensity === 'intense')
}

function isYouthProspect(value: unknown): value is YouthProspect {
  if (!isObject(value)) return false
  return typeof value.id === 'string' && value.id.length > 0 && value.id.length <= 180 &&
    typeof value.name === 'string' && value.name.length > 0 && value.name.length <= 100 &&
    Array.isArray(value.pos) && value.pos.length > 0 && value.pos.every((pos) =>
      typeof pos === 'string' && ['GOL', 'LD', 'ZAG', 'LE', 'VOL', 'MEI', 'PD', 'PE', 'CA'].includes(pos)) &&
    Number.isInteger(value.age) && (value.age as number) >= 16 && (value.age as number) <= 18 &&
    Number.isInteger(value.overall) && (value.overall as number) >= 40 && (value.overall as number) <= 99 &&
    Number.isInteger(value.potential) && (value.potential as number) >= (value.overall as number) &&
    (value.potential as number) <= 99 && Number.isFinite(value.marketValue) &&
    (value.marketValue as number) >= 0 && Number.isFinite(value.monthlyWage) && (value.monthlyWage as number) >= 0 &&
    Number.isInteger(value.year)
}

function isOfferNegotiation(value: unknown): boolean {
  if (!isObject(value)) return false
  return (value.status === 'open' || value.status === 'countered' || value.status === 'accepted' || value.status === 'rejected') &&
    Number.isInteger(value.round) && (value.round as number) >= 0 && (value.round as number) <= 5 &&
    Number.isFinite(value.askingFee) && (value.askingFee as number) >= 0 &&
    Number.isFinite(value.askingWage) && (value.askingWage as number) >= 0 &&
    (value.lastBidFee === undefined || (Number.isFinite(value.lastBidFee) && (value.lastBidFee as number) >= 0)) &&
    (value.lastBidWage === undefined || (Number.isFinite(value.lastBidWage) && (value.lastBidWage as number) >= 0))
}

function isMarketOffer(value: unknown): value is CareerMarketOffer {
  if (!isObject(value)) return false
  return typeof value.id === 'string' && value.id.length > 0 && value.id.length <= 240 &&
    isCareerPlayer(value.player) && Number.isFinite(value.fee) && (value.fee as number) >= 0 &&
    Number.isFinite(value.monthlyWage) && (value.monthlyWage as number) >= 0 &&
    Number.isInteger(value.contractYears) && (value.contractYears as number) >= 1 && (value.contractYears as number) <= 5 &&
    (value.negotiation === undefined || isOfferNegotiation(value.negotiation))
}

function isCareerDraftState(value: unknown): value is CareerDraftState {
  if (!isObject(value)) return false
  return Number.isInteger(value.seed) && (value.seed as number) >= 0 && (value.seed as number) <= 0xffffffff &&
    Number.isInteger(value.round) && (value.round as number) >= 0 && (value.round as number) <= 30 &&
    Number.isInteger(value.rerolls) && (value.rerolls as number) >= 0 && (value.rerolls as number) <= 10 &&
    Number.isInteger(value.rerollsTotal) && (value.rerollsTotal as number) >= 0 && (value.rerollsTotal as number) <= 10 &&
    Array.isArray(value.potSchedule) && value.potSchedule.length <= 30 &&
    value.potSchedule.every((p) => Number.isInteger(p) && (p as number) >= 0 && (p as number) <= 3) &&
    Array.isArray(value.options) && value.options.length <= 8 && value.options.every(isCareerPlayer) &&
    Array.isArray(value.picked) && value.picked.length <= 30 && value.picked.every(isCareerPlayer)
}

export function saveCareerDraft(draft: CareerDraftState, scope?: StorageScope): boolean {
  try {
    localStorage.setItem(scopedStorageKey(CAREER_DRAFT_KEY, scope), JSON.stringify(draft))
    return true
  } catch {
    return false
  }
}

export function loadCareerDraft(scope?: StorageScope): CareerDraftState | null {
  try {
    const raw = localStorage.getItem(scopedStorageKey(CAREER_DRAFT_KEY, scope))
    if (!raw) return null
    const parsed: unknown = JSON.parse(raw)
    return isCareerDraftState(parsed) ? parsed : null
  } catch {
    return null
  }
}

export function clearCareerDraft(scope?: StorageScope): void {
  try { localStorage.removeItem(scopedStorageKey(CAREER_DRAFT_KEY, scope)) } catch { /* ignore */ }
}

export function saveCareer(career: CareerState, scope?: StorageScope): boolean {
  try {
    localStorage.setItem(scopedStorageKey(CAREER_KEY, scope), JSON.stringify(career))
    return true
  } catch {
    return false
  }
}

export function loadCareer(scope?: StorageScope): CareerState | null {
  try {
    const raw = localStorage.getItem(scopedStorageKey(CAREER_KEY, scope))
    if (!raw) return null
    const parsed: unknown = JSON.parse(raw)
    return isCareerState(parsed) ? parsed : null
  } catch {
    return null
  }
}

export function deleteCareer(scope?: StorageScope): void {
  try { localStorage.removeItem(scopedStorageKey(CAREER_KEY, scope)) } catch { /* ignore */ }
  clearCareerDraft(scope)
  clearCareerSeason(scope)
}

export function loadCareerSeason(scope?: StorageScope): SaveData | null {
  return loadCareerSeasonCheckpoint(scope, ({ careerCompetition, careerResults, league, mode }) => (
    isCareerCompetition(careerCompetition) && matchesCareerCompetition(careerCompetition, league, mode) &&
    isCareerCompetitionResults(careerResults) && !careerResults.some((result) => result.competition === careerCompetition) &&
    (careerCompetition === 'league' ? careerResults.length === 0 : careerResults.length > 0)
  ))
}

/** Reject missing/stale checkpoints without resetting the season or preserving replayable rewards. */
export function resumableCareerSeason(career: CareerState, scope?: StorageScope): SaveData | null {
  const save = loadCareerSeason(scope)
  if (!save || career.status !== 'in-season' || save.config.careerId !== career.id || save.config.seed !== career.activeSeed) return null
  const matches = (save.config.careerResults ?? []).reduce((total, result) => total + result.matches, 0) + save.season.history.length
  if (matches < career.matchesPlayedInSeason) return null

  // A sale can reach the Career slot before the season autosave, including on older builds.
  // Reconcile the checkpoint against the committed squad without replaying the transfer.
  const roster = save.roster
  if (!roster?.length || !roster.every((player) => careerRosterId(player) !== undefined)) return save
  if (roster.length === career.squad.length && roster.every((player, index) => careerRosterId(player) === career.squad[index].id)) return save
  const matchRoster = applyCareerMatchPrep(career.squad, career.tactics, career.morale)
  return { ...save, roster: matchRoster, lineup: remapCareerLineup(save.lineup, roster, matchRoster) }
}

/** Transfer the entire anonymous Career together; never combine it with another account's Career. */
export function adoptAnonymousCareer(userId: string): boolean {
  const keys = [CAREER_KEY, CAREER_DRAFT_KEY, '38-0:career-season:v1']
  const written: string[] = []
  try {
    const career = loadCareer(null)
    if (!career) return false
    if (keys.some((key) => localStorage.getItem(scopedStorageKey(key, userId)) !== null)) return false
    if (career.status === 'drafting' && !loadCareerDraft(null)) return false
    if (career.status === 'in-season' && !resumableCareerSeason(career, null)) return false
    for (const key of keys) {
      const raw = localStorage.getItem(key)
      if (raw === null) continue
      const target = scopedStorageKey(key, userId)
      localStorage.setItem(target, raw)
      written.push(target)
    }
    for (const key of keys) localStorage.removeItem(key)
    return true
  } catch {
    for (const key of written) { try { localStorage.removeItem(key) } catch { /* preserve source */ } }
    return false
  }
}
