import type { PlayStyle } from '../engine/sim'
import type { RosterPlayer } from '../engine/roster'

export type CareerStatus = 'ready' | 'drafting' | 'in-season'
export type CareerDivision = 'A' | 'B'
export type CareerRegion =
  | 'brazil'
  | 'spain'
  | 'england'
  | 'italy'
  | 'germany'
  | 'france'
  | 'argentina'
  | 'mexico'
  | 'usa'
export type CareerCompetition = 'league' | 'domesticCup' | 'sudamericana' | 'libertadores' | 'champions' | 'clubworldcup'

export interface CareerCompetitionResult {
  competition: CareerCompetition
  outcome: CareerSeasonSummary['outcome']
  matches: number
  position?: number
}

export interface CareerPlayer extends RosterPlayer {
  id: string
  age: number
  potential: number
  marketValue: number
  monthlyWage: number
  contractYears: number
  xp?: number
}

export interface CareerLedgerEntry {
  seasonNumber: number
  revenue: number
  wages: number
  net: number
  cashAfter: number
}

export interface CareerFinances {
  cash: number
  transferBudget: number
  wageBudget: number
  ledger: CareerLedgerEntry[]
}

export type TrainingFocus = 'balanced' | 'attack' | 'defense' | 'midfield'
export type TrainingIntensity = 'light' | 'normal' | 'intense'

export interface TrainingPlan {
  focus: TrainingFocus
  intensity: TrainingIntensity
}

export interface TrainingGrowthEntry {
  playerId: string
  playerName: string
  fromOverall: number
  toOverall: number
  delta: number
}

export type BoardObjective = 'title' | 'top4' | 'midtable' | 'avoid-relegation' | 'promotion'
export type BoardStatus = 'secure' | 'under-pressure' | 'sacked'

export interface CareerBoardState {
  confidence: number
  objective: BoardObjective
  status: BoardStatus
}

export type CareerNewsKind =
  | 'season-end'
  | 'board'
  | 'transfer-in'
  | 'transfer-out'
  | 'youth'
  | 'training'
  | 'scout'
  | 'press'
  | 'finance'

export interface CareerNewsItem {
  id: string
  seasonNumber: number
  kind: CareerNewsKind
  subject: string
  detail?: string
}

export type ScoutSector = 'all' | 'GOL' | 'DEF' | 'MID' | 'ATT'

export interface CareerScoutMission {
  id: string
  sector: ScoutSector
  roundsLeft: number
}

export type CareerPressTrigger = 'debut' | 'big-win' | 'slump' | 'knockout' | 'star-contract' | 'title-race' | 'tactical-check'
export type CareerPressChoiceId = 'protect' | 'demand' | 'praise'

export interface CareerPressEvent {
  id: string
  round: number
  trigger: CareerPressTrigger
  subjectPlayer?: string
}

export interface CareerScoutReport {
  id: string
  player: CareerPlayer
  sector: ScoutSector
  grade: 'A' | 'B' | 'C'
  estimatedFee: number
  estimatedWage: number
}

export type TacticalPressing = 'low' | 'normal' | 'high'
export type TacticalTempo = 'patient' | 'balanced' | 'direct'

export interface CareerTacticalRoles {
  defense: 'solid' | 'ball-playing'
  midfield: 'anchor' | 'box-to-box' | 'playmaker'
  attack: 'poacher' | 'pressing-forward' | 'wing-play'
}

export interface CareerTactics {
  formationId: string
  style: PlayStyle
  pressing: TacticalPressing
  tempo: TacticalTempo
  roles: CareerTacticalRoles
  familiarity: number
}

export interface YouthProspect {
  id: string
  name: string
  pos: RosterPlayer['pos']
  age: number
  overall: number
  potential: number
  marketValue: number
  monthlyWage: number
  year: number
}

export type CareerOfferNegotiationStatus = 'open' | 'countered' | 'accepted' | 'rejected'

export interface CareerOfferNegotiation {
  status: CareerOfferNegotiationStatus
  round: number
  askingFee: number
  askingWage: number
  lastBidFee?: number
  lastBidWage?: number
}

export interface CareerMarketOffer {
  id: string
  player: CareerPlayer
  fee: number
  monthlyWage: number
  contractYears: number
  negotiation?: CareerOfferNegotiation
}

export interface CareerDeparture {
  playerName: string
  reason: 'retired' | 'contract-expired'
}

export interface CareerSeasonSummary {
  seasonNumber: number
  seed: number
  outcome: 'champion' | 'eliminated' | 'failed'
  matches: number
  finishedAt: string
  position: number
  division: CareerDivision
  divisionAfter: CareerDivision
  movement?: 'promoted' | 'relegated'
  departures?: CareerDeparture[]
  competitions?: CareerCompetitionResult[]
}

/**
 * Versioned state for the local Manager Career mode.
 */
export interface CareerState {
  schema: 1
  id: string
  seed: number
  createdAt: string
  managerName: string
  clubId: string
  clubName: string
  region?: CareerRegion
  division: CareerDivision
  seasonNumber: number
  status: CareerStatus
  activeSeed?: number
  matchesPlayedInSeason: number
  lastMatchRevenue: number | null
  seasons: CareerSeasonSummary[]
  squad: CareerPlayer[]
  finances: CareerFinances
  training: TrainingPlan
  trainingWeeksUsed: number
  lastTrainingReport: TrainingGrowthEntry[]
  academy: YouthProspect[]
  marketOffers: CareerMarketOffer[]
  board: CareerBoardState
  morale: number
  news: CareerNewsItem[]
  scouts: CareerScoutReport[]
  activeScoutMissions: CareerScoutMission[]
  pendingPress: CareerPressEvent | null
  tactics: CareerTactics
}

export interface CreateCareerInput {
  managerName: string
  clubId?: string
  clubName: string
  division?: CareerDivision
  region?: CareerRegion
  seed: number
  id?: string
  createdAt?: string
}

export interface CompleteCareerSeasonInput {
  seed: number
  outcome: CareerSeasonSummary['outcome']
  matches: number
  position: number
  roster?: RosterPlayer[]
  finishedAt?: string
  competitions?: CareerCompetitionResult[]
}
