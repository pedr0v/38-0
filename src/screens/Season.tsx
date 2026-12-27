import { CampaignMembershipOffer, DailyRetryAction } from '../components/CampaignMembershipOffer'
import { titleWinOfferCopy } from '../components/titleWinOfferCopy'
import { OnboardingResultCard } from '../components/onboarding/OnboardingResultCard'
import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { App as CapacitorApp } from '@capacitor/app'
import { HdCardPerk } from '../components/HdCardPerk'
import { HeadlineCardFailed } from '../components/HeadlineCardFailed'
import { EnergyBadge, LockerRoom, SeasonDialog } from '../components/LockerRoom'
import { unavailableReason } from '../components/lockerRoomRules'
import { StickerCard } from '../components/StickerCard'
import { DialogOverlay } from '../components/DialogOverlay'
import { MatchResultMark } from '../components/MatchResultMark'
import { LazyMatchPitchViewer, MatchPitchMode, type PresentationFallbackReason } from '../components/LazyMatchPitchViewer'
import type { MatchPitchStatus } from '../components/MatchPitchViewer'
import type { Sim3DFoul, Sim3DPenalty } from '../match3d/sim3d'
import type { PeriodEndRequest } from '../match3d/period'
import { presentationStall, type PresentationStall } from '../match3d/presentationStall'
import { match3dEnabled } from '../match3d/flag'
import { soloMatchKits } from '../match3d/kits'
import type { ClubIdentity } from '../clubIdentity'
import { PitchMap, type PitchMapSlot } from '../components/PitchMap'
import { AppBottomBar } from '../components/appShell/AppBottomBar'
import { AppSection } from '../components/appShell/AppKit'
import { AppSegments, type AppSegment } from '../components/appShell/AppSegments'
import { appSegmentPanel } from '../components/appShell/appSegmentPanel'
import { BroadcastCommentary, BroadcastFrame, BroadcastScoreboard, BroadcastShootout, MatchBroadcastTicker, type MatchBroadcastProgress, type MatchMinutePresentation } from '../components/Broadcast'
import { broadcastGoalText } from '../components/broadcastGoalText'
import { StandingsCard, StandingsTable, type StandingsTableCell, type StandingsTableRow } from '../components/StandingsTable'
import { Bracket, BracketRound, BracketTie } from '../components/Bracket'
import { Draft as PlayerDraft } from './Draft'
import {
  canSignMidSeasonPlayer, midSeasonDraftDone, signMidSeasonPlayer, MIDSEASON_DRAFT_PICKS,
  isDraftDone,
  type DraftState, type MidSeasonDraftState, type PickedPlayer,
} from '../engine/draft'
import {
  applyFatigue, autoPickLineup, isAvailable, projectedFatigue, generateMatchIncidents,
  ratingInSlot, ratingInSlotWith, type RosterPlayer, type MatchIncident,
} from '../engine/roster'
import type { Pos } from '../data/types'
import { FORMATIONS, type Formation } from '../engine/formations'
import { dailyWorldCupLineup } from '../engine/dailyReplay'
import { formationOfXI, inDraftedSlots } from '../xiFormation'
import { useAppShell, useAppShellRail, useShellPageUnits } from '../appShell'
import { haptic } from '../haptics'
import { ImpactStyle, nativeImpact } from '../nativeFeedback'
import { lineupSwapTargets } from '../pitchSwap'
import { useSlotSwap } from '../slotSwap'
import { mergeResimulation, resimulateRest, simulateSegment, maxSubstitutions } from '../engine/liveMatch'
import type { Rng } from '../engine/rng'
import {
  commitUserLeagueMatch, commitUserPlayoffMatch, playLeagueRound, playLeagueRoundPartial,
  formBonus, playPlayoffLeg, playPlayoffLegPartial, userRecord, stageLabel, singleLegStage, seedHostsSingleLeg, singleLegGoals, zoneStandings,
  playGroupRound, playGroupRoundPartial, commitUserGroupMatch, userMatchOutcome,
  playSeasonRound, playSeasonRoundPartial, commitUserSeasonMatch,
  seasonFixtureCompetition, seasonCompetitionName, seasonCompetitionSummaries, seasonCompetitionTable, seasonTrophyCount, requiredSeasonTrophies,
  declineSeasonWorldCup, managerMidSeasonDraftReady, seasonEliminationStage,
  neutralVenueForCompetition, neutralVenueForMatchLabel, neutralVenueForPlayoffStage, neutralVenueForSeasonFixture,
  type GoalEvent, type PendingUserFixture, type SeasonState, type UserMatch, type Tie, type Stage, type SeasonCompetitionKey,
} from '../engine/season'
import {
  toggleSound, playFullTimeWhistle, playKickoffWhistle, isSoundOn, playCardWhistle,
  playGoalRoar, playConcededGroan, playInjuryMurmur, playPenaltyWhistle, playSiren,
} from '../engine/sound'
import {
  combineMods, STYLE_MODS, formationMods, matchOdds, sortTable, MODE_CONFIG, maxGamesFor, competitionName, isCupMode,
  type PlayStyle, type XIEntry,
} from '../engine/sim'
import { ratingsFromXI, type TeamInfo } from '../engine/team'
import { matchVenueCity, bucketFromLabel, bucketFromGameNumber } from '../engine/venues'
import { regularPhaseShape } from '../engine/leagues'
import { fixtureDisplayLabel } from '../fixtureLabel'
import { noticeDisplayText, teamDisplayName } from '../storedNames'
import { saveRecord } from '../records'
import { countsForRecords, practiceEventFlag, practiceRunNotice } from '../practiceRun'
import {
  buildHeadlineCard, siteUrl, facebookShareUrl, tweetIntentUrl, whatsappShareUrl, openShareUrl, nativeShareCard, nativeShareText,
  webShareText, prefersShareSheet, downloadBlob, cardFileName, challengeShareUrl, createShortLink, seasonShareText,
  primaryShareOutcome, primaryShareLabel, type HeadlineCard, type ShortLink,
} from '../share'
import { LEGACY_CATALOG_REVISION } from '../../supabase/functions/_shared/catalogRevision'
import { challengeLinkOutcome } from '../shareMeta'
import { countShortLinkRequest, mayAskShortLinkEarly } from '../shortLinkBudget'
import { challengeDateLabel, challengeDayFromNumber, groupForDaily } from '../engine/daily'
import { makeChallenge, encodeChallenge } from '../engine/challenge'
import { trackEvent, compSlug, getSessionChallengeId, trackPosthogEvent } from '../analytics'
import { useReviewPromptMoment } from '../reviewPrompt'
import { AD_SIZES, AD_SLOTS } from '../ads'
import { PaperInsert } from '../components/PaperInsert'
import { useSeasonAutosave } from '../seasonAutosave'
import { recordDailyPerfectForConfig } from '../dailyLifecycle'
import {
  claimDailyRetryAutoOffer, DAILY_RETRY_CLICK_SURFACE, DAILY_RETRY_OFFER_DELAY_MS, dailyRetryOfferArm, dailyRetryOfferEventFields,
  noteDailyChallengeFinished,
} from '../memberOffer'
import type { StorageScope } from '../storageScope'
import { L, posLabel, posList, teamLabel, getLang, tr, type Lang } from '../i18n'
import { isNativeApp } from '../native'
import { nativeBillingUnavailable } from '../nativeBillingUnavailable'
import { useNativeBackHandler } from '../nativeBack'
import { useAuth } from '../authContext'
import { headlineCardWaitingLabel, useHeadlineCardOnDemand, type HeadlineCardPrint } from '../useHeadlineCardOnDemand'
import { dailyChallengeIdentity, pendingDailySubmissions, settledDailySubmission, submitDailyChallengeScoreWithRetry } from '../dailyLeaderboard'
import { gameEngineVersion } from '../engineSchedule'
import { recordDailyArchiveResult } from '../dailyArchive'
import { campaignSubmissionId, claimCampaignSave } from '../finishedCampaign'
import { dailyReplayLabel, dailyReplayNote, dailyRematchRun, isDailyReplay, isRankedDaily } from '../dailyReplayRun'
import { DailyRematchEntry } from '../components/DailyRematchEntry'
import { DailyRematchOutcome } from '../components/DailyRematchOutcome'
import {
  appendDailyTracePick,
  appendDailyTraceReroll,
  appendDailyTraceSwap,
  dailyTraceAllowsSwap,
  markDailyTraceWorldCupDeclined,
  type DailyChallengeTrace,
  type DailyTraceStage,
} from '../dailyLeaderboard'
import { anonymousPlayerName, displayNameSnapshot } from '../profileName'
import type { GameConfig } from './Home'
import { oddsPercents } from '../oddsDisplay'
import { usesGroupStage } from '../gameModes'
import './SeasonShell.css'

type Speed = 'normal' | 'fast'

// The segments of a match in the app shell: the commentary, the table of its competition, the XI.
type MatchSegment = 'plays' | 'table' | 'lineup'
const matchSegments = (): AppSegment<MatchSegment>[] => [
  { key: 'plays', label: L('Lances', 'Plays', 'Jugadas') },
  { key: 'table', label: L('Tabela', 'Table', 'Tabla') },
  { key: 'lineup', label: L('Escalação', 'Line-up', 'Alineación') },
]

// Where a share starts: the primary share button or one of the share buttons below it.
type ShareSurface = 'primary' | 'native' | 'wa' | 'x' | 'ig' | 'fb'
// Where a share button of the final paper sends the campaign.
type ShareTarget = 'native' | 'wa' | 'x' | 'ig' | 'fb'
// The taps that hand over the headline image: the save button and the share buttons.
type CardAction = 'save' | ShareTarget

// How long the primary share button shows "Copiado" after a copy.
const COPIED_FLASH_MS = 2_000

// The "first phase" (phase === 'league') is a single round-robin for the classic modes, but the
// group-stage modes (see usesGroupStage) run their league phase as GROUPS; everything else is a
// single table. These wrappers dispatch to the right engine call so the rest of the screen treats
// both uniformly. Libertadores and Sudamericana are the group stages played home and away.
const groupMode = (s: SeasonState): boolean => usesGroupStage(s.mode)
const singleMatchGroupMode = (s: SeasonState): boolean => groupMode(s) && s.mode !== 'libertadores' && s.mode !== 'sudamericana'
const seasonMode = (s: SeasonState): boolean => s.mode === 'season' || s.mode === 'champions'
const playRound = (s: SeasonState, rng: Rng): UserMatch =>
  seasonMode(s) ? playSeasonRound(s, rng) : groupMode(s) ? playGroupRound(s, rng) : playLeagueRound(s, rng)
const playRoundPartial = (s: SeasonState, rng: Rng): PendingUserFixture =>
  seasonMode(s) ? playSeasonRoundPartial(s, rng) : groupMode(s) ? playGroupRoundPartial(s, rng) : playLeagueRoundPartial(s, rng)
const commitRound = (
  s: SeasonState, pending: PendingUserFixture, events: GoalEvent[], rng: Rng, incidents?: MatchIncident[],
): UserMatch =>
  seasonMode(s)
    ? commitUserSeasonMatch(s, pending, events, incidents, rng)
    : groupMode(s)
    ? commitUserGroupMatch(s, pending, events, rng, incidents)
    : commitUserLeagueMatch(s, pending, events, incidents)

// Localized lineup-slot label: swaps the position code (ZAG 1 → CB 1) but keeps the number.
const slotLabel = (slot: { pos: string; label: string }) => slot.label.replace(slot.pos, posLabel(slot.pos))

const draftSectors = (): { name: string; pos: Pos[] }[] => [
  { name: L('Gol', 'Goal', 'Portería'), pos: ['GOL'] },
  { name: L('Defesa', 'Defence', 'Defensa'), pos: ['LD', 'ZAG', 'LE'] },
  { name: L('Meio-campo', 'Midfield', 'Mediocampo'), pos: ['VOL', 'MEI'] },
  { name: L('Ataque', 'Attack', 'Ataque'), pos: ['PD', 'PE', 'CA'] },
]

const midSeasonPotLabel = (pot: number): string =>
  pot === 3 ? L('Gigante', 'Giant', 'Gigante')
    : pot === 0 ? L('Zebra', 'Underdog', 'Sorpresa')
      : L('Forte/mediano', 'Strong/mid-table', 'Fuerte/medio')

export interface ManagerConfig {
  roster: RosterPlayer[]
  style: PlayStyle
  initialFormationId: string
}

interface LiveMatchState {
  pending: PendingUserFixture
  kind: 'league' | 'playoff'
  userForm: number
  oppForm: number
  events: GoalEvent[]
  incidents: MatchIncident[]
  clock: number
  hold: number
  paused: boolean
  halftimeDone: boolean
  secondHalfKickoffPending?: boolean
  subsLeft: number
  subbedOut: number[]
  entryMinutes: Record<number, number>
  exitMinutes: Record<number, number>
  sentOff: number
  mustSub: number | null
  dirty: boolean
}

interface FanBroadcastState {
  match: UserMatch
  clock: number
  hold: number
  kicksShown: number
  paused: boolean
}

interface Props {
  season: SeasonState
  config: GameConfig
  picks: PickedPlayer[]
  teamName: string
  encyclopedia: boolean
  manager?: ManagerConfig
  initialLineup?: (number | null)[]
  initialWorldCupDraft?: DraftState | null
  rng: Rng
  dailyTrace?: DailyChallengeTrace | null
  storageScope?: StorageScope
  onDailyTraceChange?: (trace: DailyChallengeTrace) => void
  onChange: (s: SeasonState) => void
  onHome: () => void
  onRematch: () => void
  /** Opens the Daily rematches screen (the entry on the final paper of a ranked Daily). */
  onDailyRematches?: () => void
  // The argument is the CTA surface: 'daily_retry' or 'title_win'.
  onUpsell?: (surface: string) => void
  // Lifted so the OTA gate can refuse to swap the bundle mid-broadcast. Mirrors the existing
  // onRoomViewActiveChange contract in Multiplayer.
  onBroadcastActiveChange?: (active: boolean) => void
  // The first open (onboarding_v1): the result of its Daily asks for the account, with no member
  // offer, and leads to the next step of the flow.
  onboarding?: SeasonOnboarding
  careerDesk?: ReactNode
  careerNextCompetition?: ReactNode
  careerCompetitionLabel?: string
  onLineupChange?: (lineup: (number | null)[]) => void
  onFormationChange?: (formationId: string) => void
}

export interface SeasonOnboarding {
  // The run is over and its final paper is up (once).
  onResult: () => void
  onSave: () => void
  onLater: () => void
  onContinue: () => void
}

function scoreFor(m: UserMatch): [number, number] {
  return m.home ? [m.score.homeGoals, m.score.awayGoals] : [m.score.awayGoals, m.score.homeGoals]
}

function formatMatch(m: UserMatch, teams: SeasonState['teams'], userName: string): string {
  const opp = teamDisplayName(teams[m.opponent])
  const [gf, ga] = scoreFor(m) // already the full 120' score (extra-time goals folded in)
  const base = m.home ? `${userName} ${gf} × ${ga} ${opp}` : `${opp} ${ga} × ${gf} ${userName}`
  const tags: string[] = []
  if (m.aggregate) tags.push(`${L('agregado', 'agg', 'global')} ${m.aggregate.us}×${m.aggregate.them}`)
  if (m.et) tags.push(L('após prorrog.', 'a.e.t.', 'tras prórroga'))
  if (m.pens) tags.push(`${L('pên.', 'pens', 'pen.')} ${m.home ? `${m.pens.us}-${m.pens.them}` : `${m.pens.them}-${m.pens.us}`}`)
  return tags.length ? `${base} · ${tags.join(' · ')}` : base
}

function formatGoal(e: { scorer: string; minute: number; assist?: string; penalty?: boolean }): string {
  return `${e.scorer} ${e.minute}′${e.penalty ? L(' (pên.)', ' (pen.)', ' (pen.)') : e.assist ? ` (${e.assist})` : ''}`
}

type FixtureScorelineSide = {
  name: string
  goals: number
  venue?: string
}

function fixtureScorelineSides(
  userName: string,
  opponentName: string,
  userHome: boolean,
  userGoals: number,
  opponentGoals: number,
  neutralVenue: boolean,
): [FixtureScorelineSide, FixtureScorelineSide] {
  const userSide: FixtureScorelineSide = {
    name: userName,
    goals: userGoals,
    venue: neutralVenue ? undefined : userHome ? L('em casa', 'home', 'local') : L('fora', 'away', 'visitante'),
  }
  const opponentSide: FixtureScorelineSide = {
    name: opponentName,
    goals: opponentGoals,
    venue: neutralVenue ? undefined : userHome ? L('visitante', 'away', 'visitante') : L('mandante', 'home', 'local'),
  }
  return userHome ? [userSide, opponentSide] : [opponentSide, userSide]
}

// Radio-style dramatic pause: the clock holds on a big moment.
function incidentAtMinute(
  events: GoalEvent[],
  incidents: MatchIncident[] | undefined,
  m: number,
): { holdMs: number; sound: () => void } | null {
  const incident = (incidents ?? []).find((n) => n.minute === m)
  if (incident?.icon === '⚽') return { holdMs: 1300, sound: incident.team === 'opp' ? playConcededGroan : playGoalRoar }
  const goal = events.find((e) => e.minute === m && !e.penalty)
  if (goal) return { holdMs: 1300, sound: goal.team === 'user' ? playGoalRoar : playConcededGroan }
  if (!incident) return null
  if (incident.icon === '🚔') return { holdMs: 1600, sound: playSiren }
  if (incident.icon === '⚪' || incident.icon === '🧤') return { holdMs: 1100, sound: playPenaltyWhistle }
  if (incident.icon === '🟥') return { holdMs: 1100, sound: playCardWhistle }
  if (incident.icon === '🚑') return { holdMs: 1000, sound: playInjuryMurmur }
  if (incident.icon === '🟨') return { holdMs: 600, sound: playCardWhistle }
  return null
}

function isCardFoulIncident(incident: MatchIncident): boolean {
  return incident.icon === '🟨' || incident.icon === '🟥'
}

function isPenaltyCallIncident(incident: MatchIncident): boolean {
  return incident.penalty === 'call'
}

function isPenaltyMissIncident(incident: MatchIncident): boolean {
  return incident.penalty === 'missed'
}

function toSim3DPenalty(incident: MatchIncident, index: number, ready: boolean): Sim3DPenalty {
  return {
    incident,
    index,
    kind: incident.penalty === 'missed' ? 'missed' : 'call',
    team: incident.team ?? 'user',
    takerName: incident.taker ?? '',
    ready,
  }
}

function toSim3DFoul(
  incident: MatchIncident,
  index: number,
  ready: boolean,
  lineup: (number | null)[],
  roster: RosterPlayer[] | undefined,
  xi: readonly XIEntry[],
): Sim3DFoul {
  const rosterIdx = incident.sentOffIdx
  const rosterPlayer = rosterIdx !== undefined ? roster?.[rosterIdx] : undefined
  const parsedName = incident.text.split(/\s+(?:amarelado|booked|amonestado|expulso|sent off|expulsado)\b/i)[0]?.trim()
  const playerName = rosterPlayer?.name ?? (parsedName || L('Jogador', 'Player', 'Jugador'))
  const slot = roster
    ? lineup.findIndex((idx) => idx !== null && (rosterIdx === undefined ? roster[idx]?.name === playerName : idx === rosterIdx))
    : xi.findIndex((entry) => entry.name === playerName)
  return {
    incident,
    index,
    team: incident.team ?? 'user',
    playerName,
    slotIndex: slot >= 0 ? slot : null,
    card: incident.icon === '🟥' ? 'red' : 'yellow',
    ready,
  }
}

// The XI a manager fields with a lineup, at a minute of the match (fatigue projected from each
// player's entry), and the team it makes.
function managerLineupXI(
  manager: ManagerConfig, formation: Formation, season: SeasonState,
  l: (number | null)[], minute: number, entryMinutes: Record<number, number>,
): XIEntry[] {
  return formation.slots
    .map((slot, si) => {
      const idx = l[si]
      if (idx === null || idx === undefined) return null
      const p = manager.roster[idx]
      const fat = projectedFatigue(p, minute - (entryMinutes[idx] ?? 0))
      return {
        pos: slot.pos,
        name: p.name,
        overall: Math.max(20, ratingInSlotWith(p, slot.pos, fat) + formBonus(season, p.name)),
      }
    })
    .filter((x): x is XIEntry => x !== null)
}

function managerTeam(manager: ManagerConfig, formation: Formation, season: SeasonState, xi: XIEntry[]): TeamInfo {
  return {
    ...season.teams[season.userIndex],
    ratings: ratingsFromXI(xi),
    mods: combineMods(STYLE_MODS[manager.style], formationMods(formation)),
  }
}

function cloneUserMatch(m: UserMatch): UserMatch {
  return {
    ...m,
    score: { ...m.score },
    scorers: [...m.scorers],
    oppScorers: [...m.oppScorers],
    events: m.events.map((e) => ({ ...e })),
    incidents: m.incidents?.map((n) => ({ ...n })),
    et: m.et ? { ...m.et } : undefined,
    pens: m.pens ? { ...m.pens } : undefined,
    shootout: m.shootout?.map((k) => ({ ...k })),
    aggregate: m.aggregate ? { ...m.aggregate } : undefined,
  }
}

function cloneTie(t: Tie): Tie {
  return {
    ...t,
    g1: t.g1 ? { ...t.g1 } : undefined,
    g2: t.g2 ? { ...t.g2 } : undefined,
    pens: t.pens ? { ...t.pens } : undefined,
    shootout: t.shootout?.map((k) => ({ ...k })),
    et: t.et ? { ...t.et } : undefined,
  }
}

function cloneSeasonForSimulation(s: SeasonState): SeasonState {
  return {
    ...s,
    teams: s.teams.map((t) => ({
      ...t,
      colors: { ...t.colors },
      ratings: { ...t.ratings },
      mods: { ...t.mods },
    })),
    xiByTeam: s.xiByTeam.map((xi) => xi.map((x) => ({ ...x }))),
    playerForm: { ...s.playerForm },
    clubPlayerFormBeforeWorldCup: s.clubPlayerFormBeforeWorldCup ? { ...s.clubPlayerFormBeforeWorldCup } : undefined,
    worldCupPlayerForm: s.worldCupPlayerForm ? { ...s.worldCupPlayerForm } : undefined,
    fixtures: s.fixtures.map((round) => round.map((f) => ({ ...f }))),
    table: s.table.map((r) => ({ ...r })),
    seasonTables: s.seasonTables
      ? Object.fromEntries(Object.entries(s.seasonTables).map(([k, rows]) => [k, rows?.map((r) => ({ ...r }))])) as SeasonState['seasonTables']
      : undefined,
    seasonCompetitionTeams: s.seasonCompetitionTeams
      ? Object.fromEntries(Object.entries(s.seasonCompetitionTeams).map(([k, ids]) => [k, ids ? [...ids] : ids])) as SeasonState['seasonCompetitionTeams']
      : undefined,
    seasonEliminated: s.seasonEliminated ? { ...s.seasonEliminated } : undefined,
    seasonTieScores: s.seasonTieScores
      ? Object.fromEntries(Object.entries(s.seasonTieScores).map(([k, v]) => [k, { ...v }]))
      : undefined,
    history: s.history.map(cloneUserMatch),
    playoffs: s.playoffs
      ? {
          ...s.playoffs,
          ties: s.playoffs.ties.map(cloneTie),
          seedOrder: [...s.playoffs.seedOrder],
          entrants: s.playoffs.entrants ? { ...s.playoffs.entrants } : undefined,
          rounds: s.playoffs.rounds?.map((round) => ({
            stage: round.stage,
            ties: round.ties.map(cloneTie),
          })),
        }
      : undefined,
    groups: s.groups
      ? {
          ...s.groups,
          groups: s.groups.groups.map((g) => ({
            teams: [...g.teams],
            table: g.table.map((r) => ({ ...r })),
          })),
          fixtures: s.groups.fixtures.map((round) => round.map((f) => ({ ...f }))),
        }
      : undefined,
    worldCupTeam: s.worldCupTeam
      ? {
          ...s.worldCupTeam,
          colors: { ...s.worldCupTeam.colors },
          ratings: { ...s.worldCupTeam.ratings },
          mods: { ...s.worldCupTeam.mods },
        }
      : undefined,
    worldCupXI: s.worldCupXI?.map((x) => ({ ...x })),
    goals: { ...s.goals },
    assists: { ...s.assists },
  }
}

export function Season({
  season, config, picks, teamName, encyclopedia, manager, initialLineup, initialWorldCupDraft, rng, dailyTrace, storageScope, onDailyTraceChange, onChange, onHome, onRematch, onDailyRematches, onUpsell, onBroadcastActiveChange, onboarding, careerDesk, careerNextCompetition, careerCompetitionLabel, onLineupChange, onFormationChange,
}: Props) {
  const auth = useAuth()
  const shell = useAppShell()
  // The app shell of a desktop, beside the side rail: a match is two columns with its three panels
  // on view at once, and nothing is fixed to the bottom of the window (SeasonShell.css).
  const rail = useAppShellRail()
  const persistenceScope = storageScope === undefined ? auth.userId : storageScope
  const persistenceReady = storageScope === undefined || storageScope === auth.userId
  const [copied, setCopied] = useState(false) // "Copiado" on the primary share button, for two seconds
  const copiedTimerRef = useRef<number | null>(null)
  useEffect(() => () => {
    if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current)
  }, [])
  const [sharedImage, setSharedImage] = useState(false)
  const [dailyRankingSubmissionFailed, setDailyRankingSubmissionFailed] = useState(false)
  const [card, setCard] = useState<{ seasonId: number; patron: boolean; lang: Lang; blob: Blob } | null>(null) // pre-built share image (see effect below)
  // The taps that find no pre-built image: they wait for the profile of the account, and say when the image cannot be generated.
  const cardOnDemand = useHeadlineCardOnDemand<CardAction>(season.id)
  // A pre-built image only counts for the print it was drawn for: the account may resolve, or change, after it.
  // Until the account is known no image counts: the standard print is not the card of a Patrono.
  // The texts are part of the image, so it only counts for the language it was drawn in.
  const lang = getLang()
  const cardBlob = card?.seasonId === season.id && card.patron === cardOnDemand.print?.patron && card.lang === lang ? card.blob : null
  const latestTapDrawRef = useRef<{ lang: Lang; draw: (print: HeadlineCardPrint) => Promise<Blob> } | null>(null) // see drawTappedCard below
  const [shortLink, setShortLink] = useState<{ token: string; link: ShortLink } | null>(null) // /d/<id>, see prepareShortLink below
  const shortLinkAskedRef = useRef('') // the challenge token of the last request
  // Skip shortcuts (group stage / straight to the end) both work — but every time you
  // reach for one, a cheeky "it's addictive, it ruins the fun" warning pops up first,
  // escalating with each attempt. The nag is shared between both buttons.
  const [skipAttempts, setSkipAttempts] = useState(0)
  const [nagOpen, setNagOpen] = useState(false)
  const [nagAction, setNagAction] = useState<'end' | 'firstStage'>('end')
  const openNag = (action: 'end' | 'firstStage') => {
    setNagAction(action)
    setSkipAttempts((n) => n + 1)
    setNagOpen(true)
  }
  const [speed, setSpeed] = useState<Speed>('normal')
  const [soundOn, setSoundOn] = useState(isSoundOn())
  const [live, setLive] = useState<FanBroadcastState | null>(null) // chairman mode
  const [liveMatch, setLiveMatch] = useState<LiveMatchState | null>(null) // manager mode (interactive)
  const broadcastActive = live !== null || liveMatch !== null
  useEffect(() => {
    onBroadcastActiveChange?.(broadcastActive)
  }, [broadcastActive, onBroadcastActiveChange])
  // Explicit teardown: without it a Season that unmounts mid-broadcast (crash, navigation, a
  // rematch remount) would leave the hold set and block every future OTA update on that device.
  useEffect(() => () => onBroadcastActiveChange?.(false), [onBroadcastActiveChange])
  // The app shell: a broadcast opens with the page at its top, and so does the screen it leaves
  // behind. Only that change moves the page here. Where the season itself opens belongs to App
  // (screenScroll.ts): a new view opens at the top, and a step of the shell lands where the entry
  // was left. A scroll at the mount of this screen would undo that landing whenever its effects
  // run after the ones of App: mounted a commit later, or run twice by StrictMode.
  const scrolledForBroadcast = useRef(broadcastActive)
  useLayoutEffect(() => {
    if (scrolledForBroadcast.current === broadcastActive) return
    scrolledForBroadcast.current = broadcastActive
    if (!shell || typeof window === 'undefined' || !(window.scrollY > 0)) return
    window.scrollTo(0, 0)
  }, [shell, broadcastActive])
  // The segment on view in the app shell, kept per match: every match opens on Lances.
  const matchKey = live ? `fan:${season.id}:${season.history.length}` : liveMatch ? `manager:${season.id}:${season.history.length}` : null
  const pitchEnabled = matchKey !== null && match3dEnabled()
  const pitchMode = config.daily ? 'daily' : config.practice ? 'practice' : config.careerId ? 'career' : manager ? 'manager' : 'campaign'
  const kitAccount = manager && pitchEnabled &&
    auth.isRegistered && auth.patron ? auth.userId : null
  const [clubKitProfile, setClubKitProfile] = useState<{ account: string; matchKey: string; identity: ClubIdentity } | null>(null)
  if (clubKitProfile && (clubKitProfile.account !== kitAccount || clubKitProfile.matchKey !== matchKey)) {
    setClubKitProfile(null)
  }
  useEffect(() => {
    if (!kitAccount || !matchKey) return
    let active = true
    void import('../clubProfile').then(({ fetchClubProfile }) => fetchClubProfile(null)).then((profile) => {
      if (active) setClubKitProfile(profile?.isOwner && profile.isPatron ? { account: kitAccount, matchKey, identity: profile.identity } : null)
    }).catch(() => {})
    return () => { active = false }
  }, [kitAccount, matchKey])
  const [pitchTimedOut, setPitchTimedOut] = useState<string | null>(null)
  const fallBackAfterPitch = useCallback((reason: PresentationFallbackReason, stall?: PresentationStall) => {
    setPitchTimedOut(matchKey)
    trackPosthogEvent('match_3d_fallback', { mode: pitchMode, reason, ...stall })
  }, [matchKey, pitchMode])
  const [pitchStatus, setPitchStatus] = useState<MatchPitchStatus | null>(null)
  const [pitchClock, setPitchClock] = useState<{ matchKey: string; minute: number; label: string } | null>(null)
  const [segmentPick, setSegmentPick] = useState<{ match: string; key: MatchSegment } | null>(null)
  const matchSegment: MatchSegment = matchKey !== null && segmentPick?.match === matchKey ? segmentPick.key : 'plays'
  const pitchOnScreen = !shell || rail || matchSegment === 'plays'
  const pitchReplaying = pitchOnScreen && pitchStatus !== null && pitchStatus.matchKey === matchKey && pitchStatus.replaying
  useEffect(() => {
    if (!liveMatch?.secondHalfKickoffPending || !pitchOnScreen || pitchStatus?.matchKey !== matchKey) return
    const timer = window.setTimeout(() => {
      fallBackAfterPitch('second-half-kickoff-timeout')
      setLiveMatch((match) => match ? { ...match, secondHalfKickoffPending: false } : match)
    }, 10_000)
    return () => window.clearTimeout(timer)
  }, [liveMatch?.secondHalfKickoffPending, pitchOnScreen, pitchStatus?.matchKey, matchKey, fallBackAfterPitch])
  const showMatchSegment = (key: MatchSegment) => {
    if (matchKey !== null) setSegmentPick({ match: matchKey, key })
  }
  // Manager mode: a match that stops (half-time, a tactical pause, an injury, an arrest, a red
  // card) shows the line-up, where the manager acts. When the ball rolls again, the plays.
  const managerPaused = !!liveMatch?.paused
  const [pauseSeen, setPauseSeen] = useState(false)
  if (shell && managerPaused !== pauseSeen) {
    setPauseSeen(managerPaused)
    if (matchKey !== null) setSegmentPick({ match: matchKey, key: managerPaused ? 'lineup' : 'plays' })
  }
  // Chairman mode commits a result before its broadcast, so the season already holds the score the
  // broadcast is about to tell. The Tabela and Escalação segments read this copy, taken before the
  // kick-off, until the final whistle is on screen.
  const [seasonBeforeMatch, setSeasonBeforeMatch] = useState<SeasonState | null>(null)
  // The competition the Tabela segment shows in a long season, when the player picked another one
  // than the one of the match on screen.
  const [matchPanelPick, setMatchPanelPick] = useState<{ match: string; key: SeasonCompetitionKey } | null>(null)
  const fanBroadcastProgressRef = useRef<MatchBroadcastProgress>({ clock: 0, kicksShown: 0, complete: false })
  const managerBroadcastProgressRef = useRef<MatchBroadcastProgress>({ clock: 0, kicksShown: 0, complete: false })
  // The minute of the broadcast when the scene on view entered. A replay keeps its scene.
  const pitchEntryMinute = useRef<number | null>(null)
  const watchingFanMatch = live !== null
  const handlePitchStatus = useCallback((status: MatchPitchStatus | null) => {
    setPitchStatus(status)
    const progress = watchingFanMatch ? fanBroadcastProgressRef : managerBroadcastProgressRef
    pitchEntryMinute.current = status ? pitchEntryMinute.current ?? progress.current.clock : null
  }, [watchingFanMatch])
  // The 3D pitch shows a penalty call before the clock reaches its minute.
  const pitchPenaltyCallsRef = useRef(new WeakSet<MatchIncident>())
  const [subSlotOpen, setSubSlotOpen] = useState<number | null>(null)
  useNativeBackHandler(subSlotOpen !== null, () => setSubSlotOpen(null))
  const [paperOpen, setPaperOpen] = useState(true)
  const [formation, setFormation] = useState<Formation>(
    FORMATIONS.find((f) => f.id === (manager?.initialFormationId ?? config.formationId)) ?? FORMATIONS[0],
  )
  const [localLineup, setLocalLineup] = useState<(number | null)[]>(() =>
    initialLineup && initialLineup.length === formation.slots.length
      ? initialLineup
      : formation.slots.map(() => null),
  )
  // Career changes the roster and its index-based lineup together. Read the controlled lineup
  // in the same render so the dressing room and autosave never see a mix of the two versions.
  const lineup = onLineupChange && initialLineup?.length === formation.slots.length
    ? initialLineup
    : localLineup
  const setLineup = onLineupChange ?? setLocalLineup
  useEffect(() => {
    onFormationChange?.(formation.id)
  }, [formation.id, onFormationChange])
  const [midSeasonDraft, setMidSeasonDraft] = useState<MidSeasonDraftState | null>(null)
  const [midSeasonLoading, setMidSeasonLoading] = useState(false)
  const [worldCupDraft, setWorldCupDraft] = useState<DraftState | null>(() => initialWorldCupDraft ?? null)
  const [worldCupLoading, setWorldCupLoading] = useState(false)
  const worldCupLoadRef = useRef({ id: 0, active: false, mounted: true })
  const [worldCupPreviewSeen, setWorldCupPreviewSeen] = useState(false)
  const [seasonPanelKey, setSeasonPanelKey] = useState<SeasonCompetitionKey>('league')
  // One column (a phone): the between-rounds rectangle goes below the table, never between the
  // result and the play button. Two columns: it keeps the top of the side column. Chosen once, at
  // mount: a unit that was requested never moves.
  const [seasonPauseBelowTable] = useState(() =>
    typeof window !== 'undefined' && window.matchMedia('(max-width: 940px)').matches,
  )

  useEffect(() => {
    const loadState = worldCupLoadRef.current
    loadState.mounted = true
    return () => {
      loadState.mounted = false
      loadState.active = false
      loadState.id += 1
    }
  }, [])

  const rawLastMatch = season.history[season.history.length - 1]
  const rec = userRecord(season)
  const isOver = season.phase === 'champion' || season.phase === 'eliminated' || season.phase === 'failed'
  const broadcasting = live !== null || liveMatch !== null
  // The first open: its flow hears once that the run is over and on screen.
  const onboardingResultRef = useRef(false)
  const onboardingResult = onboarding?.onResult
  useEffect(() => {
    if (!onboardingResult || !isOver || broadcasting || onboardingResultRef.current) return
    onboardingResultRef.current = true
    onboardingResult()
  }, [onboardingResult, isOver, broadcasting])
  // Copa Sudamericana: a perfect campaign wins its group and skips the play-off, so it is two games
  // shorter than the widest path that maxGames holds (13-0, not 15-0).
  const campaignTarget = season.mode === 'champions'
    ? MODE_CONFIG[season.mode].maxGames
    : season.mode === 'sudamericana' ? MODE_CONFIG[season.mode].maxGames - 2
      : season.seasonSchedule ? season.seasonSchedule.length
        // A regular phase + knockout season counts the games of the format it started with.
        : season.regularPhase ? regularPhaseShape(season.regularPhase).maxGames : maxGamesFor(season.league, season.mode)
  // Neutral matches hide home/away. World Cup modes can also show a host city.
  const isWC = season.mode === 'worldcup'
  const neutralVenueLabel = L('campo neutro', 'neutral venue', 'campo neutral')
  const cityByLabel = (label: string, opponent: number) =>
    matchVenueCity(season.league, bucketFromLabel(label), season.id, opponent)
  const cityByGame = (gameNumber: number, opponent: number) =>
    matchVenueCity(season.league, bucketFromGameNumber(gameNumber), season.id, opponent)
  const neutralByLabel = (label: string): boolean =>
    neutralVenueForMatchLabel(season.mode, season.league, label)
  // The final paper is a dialog on the site and a sheet in the app shell (SeasonDialog): a window
  // that leaves or enters a shell, at 640px or at 1024px, mounts its content again, and the unit at
  // its end would be a new request at every crossing. The unit is of the paper that mounted it
  // (`useShellPageUnits`); a paper opened again starts over. A window that goes from one shell to
  // the other keeps the sheet, and the unit with it. The call-up of the World Cup keeps one dialog
  // at every width, so the unit of its draft stays where it is.
  const finalPaperUnits = useShellPageUnits(isOver && !broadcasting && paperOpen, 'shell')
  const leaderboardSubmittedRef = useRef(false)
  const usedFastForwardRef = useRef(false) // did the player skip any matches this campaign?
  const eventMode = compSlug(season.league, season.mode) // analytics: stable competition slug
  // The Daily of its own day, or a Daily played again as practice (src/dailyReplayRun.ts): only the
  // first one uses an attempt, goes to the ranking and enters the trophy room.
  const rankedDaily = isRankedDaily(config)
  const dailyReplay = isDailyReplay(config)
  /** The friend's rematch this replay answers (src/dailyRematch.ts), or null: an archive run. */
  const rematchRun = dailyRematchRun(config)
  /** The Daily number the events of a ranked run carry; a replay sends none. */
  const rankedDailyId = rankedDaily ? config.daily : undefined
  // A practice run (src/practiceRun.ts) leaves no record, link or offer behind, and its events say so.
  const counts = !config.careerId && countsForRecords(config)
  const practiceFlag = practiceEventFlag(config)
  const nextSeasonFixture = seasonMode(season) && season.phase === 'league' ? season.seasonSchedule?.[season.round] : undefined
  const nextSeasonCompetition = nextSeasonFixture ? seasonFixtureCompetition(nextSeasonFixture.label, season.league) : null
  const nextIsSeasonWorldCup = nextSeasonCompetition === 'worldCup'
  const lastMatch = nextIsSeasonWorldCup && rawLastMatch && seasonFixtureCompetition(rawLastMatch.label, season.league) !== 'worldCup'
    ? undefined
    : rawLastMatch
  const needsWorldCupDraft = (s: SeasonState): boolean => {
    const f = s.mode === 'season' && s.phase === 'league' ? s.seasonSchedule?.[s.round] : undefined
    return !!f && seasonFixtureCompetition(f.label, s.league) === 'worldCup' && !s.worldCupDraftDone
  }

  const lineupIssues = manager
    ? !nextIsSeasonWorldCup && (lineup.some((i) => i === null) ||
      lineup.some((i) => i !== null && unavailableReason(manager.roster[i]) !== null)
    )
    : false
  const midSeasonDue = !!manager && !config.careerId && !isOver && !broadcasting && managerMidSeasonDraftReady(season, campaignTarget)
  const midSeasonBlocking = midSeasonDue || midSeasonDraft !== null || midSeasonLoading
  const worldCupDraftDue = !midSeasonBlocking && !isOver && !broadcasting && needsWorldCupDraft(season)
  const worldCupPreviewDue = worldCupDraftDue && season.league === 'english' && !worldCupPreviewSeen
  const worldCupCallupDue = worldCupDraftDue && !worldCupPreviewDue
  const worldCupBlocking = worldCupDraftDue || worldCupDraft !== null || worldCupLoading

  useEffect(() => {
    if (season.mode !== 'season' || !nextSeasonCompetition) return
    let cancelled = false
    queueMicrotask(() => {
      if (!cancelled) setSeasonPanelKey(nextSeasonCompetition)
    })
    return () => { cancelled = true }
  }, [season.id, season.round, season.mode, nextSeasonCompetition])

  useEffect(() => {
    let cancelled = false
    queueMicrotask(() => {
      if (!cancelled) setWorldCupPreviewSeen(false)
    })
    return () => { cancelled = true }
  }, [season.id])

  // Opened when the draft falls due or the manager appears, with the values of that render; a
  // re-render while it loads starts no second draft.
  const hasManager = manager !== undefined
  const openMidSeasonDraft = useEffectEvent(() => {
    if (!manager || !midSeasonDue || midSeasonDraft || midSeasonLoading) return
    let cancelled = false
    queueMicrotask(() => {
      if (!cancelled) setMidSeasonLoading(true)
    })
    void import('../gameFlow')
      .then(({ startMidSeasonDraftFlow }) => startMidSeasonDraftFlow(config, manager.roster, rng))
      .then((draft) => {
        if (!cancelled) {
          trackEvent('midseason_draft_opened', { mode: eventMode, round: season.history.length })
          setMidSeasonDraft(draft)
        }
      })
      .catch(() => {
        const nextSeason = cloneSeasonForSimulation(season)
        nextSeason.midSeasonDraftDone = true
        onChange(nextSeason)
      })
      .finally(() => {
        if (!cancelled) setMidSeasonLoading(false)
      })
    return () => { cancelled = true }
  })
  useEffect(() => openMidSeasonDraft(), [midSeasonDue, hasManager])

  const pickMidSeasonPlayer = (player: Parameters<typeof signMidSeasonPlayer>[1]) => {
    if (!midSeasonDraft || !manager) return
    const next = signMidSeasonPlayer(midSeasonDraft, player)
    if (next === midSeasonDraft) return
    trackEvent('midseason_draft_pick', { mode: eventMode, pick: next.signings.length, pot: midSeasonDraft.pot })
    if (midSeasonDraftDone(next)) {
      manager.roster.splice(0, manager.roster.length, ...next.roster)
      const nextSeason = cloneSeasonForSimulation(season)
      nextSeason.midSeasonDraftDone = true
      trackEvent('midseason_draft_completed', { mode: eventMode, signings: next.signings.length })
      setMidSeasonDraft(null)
      onChange(nextSeason)
      return
    }
    setMidSeasonDraft(next)
  }

  const openWorldCupDraft = () => {
    if (!worldCupCallupDue || worldCupDraft || worldCupLoading || worldCupLoadRef.current.active) return
    worldCupLoadRef.current.active = true
    const requestId = ++worldCupLoadRef.current.id
    const current = () => worldCupLoadRef.current.mounted && worldCupLoadRef.current.id === requestId
    setWorldCupLoading(true)
    void import('../gameFlow')
      .then(({ startWorldCupDraftFlow }) => startWorldCupDraftFlow(config, rng))
      .then((draft) => {
        if (current()) {
          trackEvent('worldcup_callup_opened', { mode: eventMode, round: season.history.length, ...practiceFlag })
          setWorldCupDraft(draft)
        }
      })
      .catch((error) => {
        if (!current()) return
        console.warn('[worldcup-callup] draft load failed; keeping the call-up retryable', error)
      })
      .finally(() => {
        if (!current()) return
        worldCupLoadRef.current.active = false
        setWorldCupLoading(false)
      })
  }

  const declineWorldCupCallup = () => {
    if (!worldCupCallupDue) return
    if (config.daily && dailyTrace) onDailyTraceChange?.(markDailyTraceWorldCupDeclined(dailyTrace))
    const nextSeason = cloneSeasonForSimulation(season)
    declineSeasonWorldCup(nextSeason)
    trackEvent('worldcup_callup_declined', { mode: eventMode, round: season.history.length, ...practiceFlag })
    onChange(nextSeason)
  }

  const completeWorldCupDraft = () => {
    if (!worldCupDraft || !isDraftDone(worldCupDraft)) return
    const draftedXI = worldCupDraft.picks.map((p, i) => ({
      pos: worldCupDraft.formation.slots[i].pos,
      name: p!.name,
      overall: p!.overall,
    }))
    const inDailyOrder = config.daily !== undefined && dailyTrace && !manager
    const xi = inDailyOrder ? dailyWorldCupLineup(draftedXI, dailyTrace) : draftedXI
    const nextSeason = cloneSeasonForSimulation(season)
    nextSeason.worldCupXI = xi
    if (inDailyOrder) nextSeason.worldCupDrafted = draftedXI.map((entry) => entry.name)
    nextSeason.worldCupTeam = {
      ...nextSeason.teams[nextSeason.userIndex],
      name: teamName,
      shortName: nextSeason.teams[nextSeason.userIndex].shortName,
      colors: { primary: '#009c3b', secondary: '#ffdf00' },
      ratings: ratingsFromXI(xi),
      mods: combineMods(STYLE_MODS[manager?.style ?? config.style], formationMods(worldCupDraft.formation)),
    }
    nextSeason.worldCupDraftDone = true
    trackEvent('worldcup_callup_completed', { mode: eventMode, signings: xi.length, ...practiceFlag })
    setWorldCupDraft(null)
    onChange(nextSeason)
  }

  // ───────── Manager Mode helpers ─────────
  const shownClubXI = (s: SeasonState): XIEntry[] => {
    const xi = s.xiByTeam[s.userIndex] ?? []
    return config.daily !== undefined && !manager ? inDraftedSlots(xi, picks) : xi
  }
  const liveXI = (l: (number | null)[], minute: number, entryMinutes: Record<number, number>): XIEntry[] =>
    managerLineupXI(manager!, formation, season, l, minute, entryMinutes)

  const liveTeam = (xi: XIEntry[]): TeamInfo => managerTeam(manager!, formation, season, xi)

  // Simulates a [from, to] segment with the current team (fatigue projected at the starting minute).
  const simulateMatchSegment = (
    pv: Pick<LiveMatchState, 'pending' | 'userForm' | 'oppForm' | 'entryMinutes' | 'sentOff'>,
    l: (number | null)[],
    from: number,
    to: number,
  ) => {
    const xi = liveXI(l, from, pv.entryMinutes)
    return simulateSegment(
      liveTeam(xi), season.teams[pv.pending.opponent], pv.pending.home,
      xi, season.xiByTeam[pv.pending.opponent],
      from, to, pv.userForm, pv.oppForm, pv.sentOff, rng,
      pv.pending.neutral ?? false,
    )
  }

  // ───────── kickoff ─────────
  const kickOff = () => {
    if (broadcasting || lineupIssues || worldCupBlocking || midSeasonBlocking) return
    trackEvent('match_played', { mode: eventMode, round: season.history.length + 1, ...practiceFlag }, {
      manager: config.manager,
      daily: rankedDaily,
      friend_challenge: !!config.challenge,
    })
    playKickoffWhistle()
    if (!manager || nextIsSeasonWorldCup) {
      const before = shell ? cloneSeasonForSimulation(season) : null
      const m = season.phase === 'league' ? playRound(season, rng) : playPlayoffLeg(season, rng)
      onChange({ ...season })
      setSeasonBeforeMatch(m ? before : null)
      if (m) setLive({ match: m, clock: 0, hold: 0, kicksShown: 0, paused: false })
      return
    }
    const kind = season.phase === 'league' ? 'league' : 'playoff'
    const pending =
      kind === 'league' ? playRoundPartial(season, rng) : playPlayoffLegPartial(season, rng)
    const userForm = Math.exp((rng() - 0.5) * 0.5)
    const oppForm = Math.exp((rng() - 0.5) * 0.5)
    const entryMinutes: Record<number, number> = {}
    for (const i of lineup) if (i !== null) entryMinutes[i] = 0
    const base = { pending, userForm, oppForm, entryMinutes, sentOff: 0 }
    // 1st half now; the 2nd is simulated at halftime, with the team already tired.
    const segment = simulateMatchSegment(base, lineup, 0, 45)
    const discipline = generateMatchIncidents(manager.roster, lineup, rng, { narrateSubs: false })
    setLiveMatch({
      ...base, kind,
      events: segment.goals,
      incidents: [...discipline, ...segment.incidents].sort((a, b) => a.minute - b.minute),
      clock: 0, hold: 0, paused: false, halftimeDone: false,
      subsLeft: maxSubstitutions(season.mode, season.regularPhase), subbedOut: [], exitMinutes: {}, mustSub: null, dirty: false,
    })
    onChange({ ...season })
  }

  // The only shortcut: the knockout mode's 1st stage (in Manager Mode the assistant picks and rotates).
  const simulateFirstStage = () => {
    if (broadcasting || lineupIssues) return
    usedFastForwardRef.current = true
    trackEvent('fast_forward_used', { mode: eventMode, surface: 'group_stage', round: season.history.length + 1, ...practiceFlag }, { manager: config.manager, daily: rankedDaily, friend_challenge: !!config.challenge })
    const simSeason = cloneSeasonForSimulation(season)
    let guard = 0
    while (simSeason.phase === 'league' && guard++ < 60) {
      if (needsWorldCupDraft(simSeason)) break
      if (manager) {
        const l = autoPickLineup(manager.roster, formation)
        const xi = liveXI(l, 0, {})
        simSeason.teams[simSeason.userIndex].ratings = ratingsFromXI(xi)
        simSeason.teams[simSeason.userIndex].mods = combineMods(STYLE_MODS[manager.style], formationMods(formation))
        simSeason.xiByTeam[simSeason.userIndex] = xi
        const m = playRound(simSeason, rng)
        if (m) m.incidents = generateMatchIncidents(manager.roster, l, rng)
        applyFatigue(manager.roster, l, {}, {}, rng)
      } else {
        playRound(simSeason, rng)
      }
      if (needsWorldCupDraft(simSeason)) break
      if (manager && !config.careerId && managerMidSeasonDraftReady(simSeason, campaignTarget)) break
    }
    if (manager) setLineup(formation.slots.map(() => null))
    onChange({ ...simSeason })
  }

  // The "skip to the end" shortcut: fast-forward every remaining match (league + playoffs)
  // straight to the final result. It works — the nag popup just warns you first.
  const playToEnd = () => {
    if (broadcasting || lineupIssues) return
    usedFastForwardRef.current = true
    trackEvent('fast_forward_used', { mode: eventMode, surface: 'skip_to_end', round: season.history.length + 1, ...practiceFlag }, { manager: config.manager, daily: rankedDaily, friend_challenge: !!config.challenge })
    const simSeason = cloneSeasonForSimulation(season)
    let guard = 0
    while ((simSeason.phase === 'league' || simSeason.phase === 'playoffs') && guard++ < 200) {
      if (needsWorldCupDraft(simSeason)) break
      const isLeague = simSeason.phase === 'league'
      let l: (number | null)[] | null = null
      if (manager) {
        l = autoPickLineup(manager.roster, formation)
        const xi = liveXI(l, 0, {})
        simSeason.teams[simSeason.userIndex].ratings = ratingsFromXI(xi)
        simSeason.teams[simSeason.userIndex].mods = combineMods(STYLE_MODS[manager.style], formationMods(formation))
        simSeason.xiByTeam[simSeason.userIndex] = xi
      }
      const m = isLeague ? playRound(simSeason, rng) : playPlayoffLeg(simSeason, rng)
      if (!isLeague && !m) break
      if (manager && l) {
        if (m) m.incidents = generateMatchIncidents(manager.roster, l, rng)
        applyFatigue(manager.roster, l, {}, {}, rng)
      }
      if (needsWorldCupDraft(simSeason)) break
      if (manager && !config.careerId && managerMidSeasonDraftReady(simSeason, campaignTarget)) break
    }
    if (manager) setLineup(formation.slots.map(() => null))
    setNagOpen(false)
    onChange({ ...simSeason })
  }

  const confirmNag = () => {
    const action = nagAction
    setNagOpen(false)
    if (action === 'firstStage') simulateFirstStage()
    else playToEnd()
  }

  useEffect(() => {
    if (!isNativeApp()) return
    let active = true
    let removeStateListener: (() => void) | null = null
    void CapacitorApp.addListener('appStateChange', (state) => {
      if (state.isActive) return
      setLive((prev) => prev && !prev.paused
        ? {
            ...prev,
            clock: fanBroadcastProgressRef.current.clock,
            kicksShown: fanBroadcastProgressRef.current.kicksShown,
            paused: true,
          }
        : prev)
      setLiveMatch((prev) => prev && !prev.paused
        ? { ...prev, clock: managerBroadcastProgressRef.current.clock, paused: true }
        : prev)
    }).then((h) => {
      if (!active) {
        void h.remove()
        return
      }
      removeStateListener = () => { void h.remove() }
    })
    return () => {
      active = false
      removeStateListener?.()
    }
  }, [])

  const finishManagerMatch = (match: LiveMatchState) => {
    if (!manager) return
    applyFatigue(manager.roster, lineup, match.entryMinutes, match.exitMinutes, rng)
    // Easter egg aftermath: with the starter behind bars, Marcelo Lomba joins the
    // roster as an emergency signing.
    const incidents = [...match.incidents]
    if (
      match.incidents.some((n) => n.arrestedIdx !== undefined) &&
      !manager.roster.some((p) => p.name === 'Marcelo Lomba' && p.squadId === '2009-flamengo')
    ) {
      manager.roster.push({
        name: 'Marcelo Lomba', pos: ['GOL'], overall: 68,
        club: 'Flamengo', year: 2009, squadId: '2009-flamengo',
        legacy: L('contratado às pressas depois da prisão do titular', 'rushed in after the first-choice keeper was jailed', 'fichado a las prisas tras la detención del portero titular'),
        yellowCards: 0, suspendedGames: 0, injuredGames: 0, fatigue: 0,
      })
      incidents.push({
        minute: 0, icon: '🧤',
        text: L('Marcelo Lomba chega como contratação de emergência e entra pro elenco.', 'Marcelo Lomba arrives as an emergency signing and joins the squad.', 'Marcelo Lomba llega como fichaje de emergencia y se suma a la plantilla.'),
      })
    }
    if (match.kind === 'league') commitRound(season, match.pending, match.events, rng, incidents)
    else commitUserPlayoffMatch(season, match.pending, match.events, rng, incidents)
    setLiveMatch(null)
    setSubSlotOpen(null)
    onChange({ ...season })
  }

  // Tick-level clock state lives in MatchBroadcastTicker. The screen only hears about minutes that
  // change match state: cards/injuries, half-time, a manual pause, or the final whistle.
  const handleManagerMinute = (clock: number) => {
    if (!liveMatch || !manager || liveMatch.paused) return
    const match = { ...liveMatch, clock }
    // Easter egg: the police don't wait for the final whistle. The game stops like an
    // injury — the manager picks the backup keeper (a substitution, as life demands).
    const arrest = match.incidents.find(
      (n) => n.arrestedIdx !== undefined && n.minute === clock && lineup.includes(n.arrestedIdx),
    )
    if (arrest) {
      setLiveMatch({ ...match, paused: true, mustSub: lineup.indexOf(arrest.arrestedIdx!) })
      return
    }

    const red = match.incidents.find(
      (n) => n.sentOffIdx !== undefined && n.minute === clock && lineup.includes(n.sentOffIdx),
    )
    if (red) {
      setLineup(lineup.map((v) => (v === red.sentOffIdx ? null : v)))
      setLiveMatch({
        ...match,
        sentOff: match.sentOff + 1,
        exitMinutes: { ...match.exitMinutes, [red.sentOffIdx!]: clock },
        paused: true,
        dirty: true,
      })
      return
    }

    const injury = match.incidents.find(
      (n) => n.injuredIdx !== undefined && n.minute === clock && lineup.includes(n.injuredIdx),
    )
    if (injury) {
      setLiveMatch({ ...match, paused: true, mustSub: lineup.indexOf(injury.injuredIdx!) })
      return
    }
    if (clock === 45 && !match.halftimeDone) {
      setLiveMatch({ ...match, paused: true })
      return
    }
    if (clock >= 90) {
      playFullTimeWhistle()
      finishManagerMatch(match)
      return true
    }
  }

  // ───────── halftime / tactical pause actions ─────────
  const atHalftime = liveMatch !== null && liveMatch.paused && liveMatch.clock === 45 && !liveMatch.halftimeDone
  const pause = (clock: number) => setLiveMatch((prev) => (prev ? { ...prev, clock, paused: true } : prev))
  const pauseFanBroadcast = (progress: MatchBroadcastProgress) => setLive((prev) => prev
    ? { ...prev, clock: progress.clock, kicksShown: progress.kicksShown, paused: true }
    : prev)
  const resumeFanBroadcast = () => setLive((prev) => (prev ? { ...prev, paused: false } : prev))

  const redrawRest = (match: LiveMatchState, limit: number) => resimulateRest(
    match.events, match.incidents, match.clock,
    (from) => simulateMatchSegment(match, lineup, from, limit),
    (call) => pitchPenaltyCallsRef.current.has(call),
  )

  const resume = () => {
    if (!liveMatch || liveMatch.mustSub !== null) return
    if (!liveMatch.halftimeDone && liveMatch.clock >= 45) {
      // Halftime: simulates the 2nd half with the team as it stands (tiredness included).
      const segment = simulateMatchSegment(liveMatch, lineup, 45, 90)
      const re = mergeResimulation(liveMatch.events, liveMatch.incidents, 45, segment)
      setLiveMatch({
        ...liveMatch, ...re, paused: false, halftimeDone: true, dirty: false,
        secondHalfKickoffPending: pitchStatus !== null && pitchStatus.matchKey === matchKey,
      })
    } else if (liveMatch.dirty) {
      const limit = liveMatch.halftimeDone ? 90 : 45
      setLiveMatch({ ...liveMatch, ...redrawRest(liveMatch, limit), paused: false, dirty: false })
    } else {
      setLiveMatch({ ...liveMatch, paused: false })
    }
    setSubSlotOpen(null)
  }

  // Skip the live match straight to the final whistle. In Cartola the result is already
  // committed (the broadcast is just a replay), so we end the animation; in Manager Mode we
  // simulate whatever's left of the match first, then jump to 90' so it commits.
  const skipMatch = () => {
    if (live) {
      playFullTimeWhistle()
      setLive(null)
      return
    }
    if (!liveMatch || liveMatch.mustSub !== null) return
    let lm = liveMatch
    if (!lm.halftimeDone) {
      const segment = simulateMatchSegment(lm, lineup, 45, 90)
      const re = mergeResimulation(lm.events, lm.incidents, 45, segment)
      lm = { ...lm, ...re, halftimeDone: true }
    } else if (lm.dirty) {
      lm = { ...lm, ...redrawRest(lm, 90), dirty: false }
    }
    playFullTimeWhistle()
    finishManagerMatch({ ...lm, clock: 90, hold: 0, paused: false })
  }

  const makeSubstitution = (slot: number, inIdx: number) => {
    if (!liveMatch || liveMatch.subsLeft <= 0) return
    const outIdx = lineup[slot]
    setLineup(lineup.map((v, i) => (i === slot ? inIdx : v === inIdx ? null : v)))
    setLiveMatch({
      ...liveMatch,
      subsLeft: liveMatch.subsLeft - 1,
      subbedOut: outIdx !== null ? [...liveMatch.subbedOut, outIdx] : liveMatch.subbedOut,
      entryMinutes: { ...liveMatch.entryMinutes, [inIdx]: liveMatch.clock },
      exitMinutes: outIdx !== null ? { ...liveMatch.exitMinutes, [outIdx]: liveMatch.clock } : liveMatch.exitMinutes,
      mustSub: liveMatch.mustSub === slot ? null : liveMatch.mustSub,
      dirty: true,
    })
    setSubSlotOpen(null)
  }

  // Position swap between players ALREADY on the pitch: doesn't spend a substitution. The player
  // who must leave (`mustSub`) takes part in no swap: moved away he would stay on the pitch, and a
  // healthy player moved into his slot would be the one the forced substitution takes off. Only
  // `makeSubstitution` and `playShortHanded` settle it.
  const swapOnPitch = (slot: number, playerIdx: number) => {
    if (!liveMatch) return
    const { mustSub } = liveMatch
    if (mustSub !== null && (slot === mustSub || playerIdx === lineup[mustSub])) return
    const fromSlot = lineup.indexOf(playerIdx)
    if (fromSlot < 0) return
    const next = [...lineup]
    next[fromSlot] = lineup[slot]
    next[slot] = playerIdx
    setLineup(next)
    setLiveMatch({ ...liveMatch, dirty: true })
    setSubSlotOpen(null)
  }

  const playShortHanded = () => {
    if (!liveMatch || liveMatch.mustSub === null) return
    const outIdx = lineup[liveMatch.mustSub]
    setLineup(lineup.map((v, i) => (i === liveMatch.mustSub ? null : v)))
    setLiveMatch({
      ...liveMatch,
      exitMinutes: outIdx !== null ? { ...liveMatch.exitMinutes, [outIdx]: liveMatch.clock } : liveMatch.exitMinutes,
      mustSub: null,
      dirty: true,
    })
    setSubSlotOpen(null)
  }

  const changeFormationInMatch = (f: Formation) => {
    if (!liveMatch || !manager) return
    const players = lineup.filter((v): v is number => v !== null)
    const used = new Set<number>()
    const next: (number | null)[] = f.slots.map(() => null)
    for (const requirePosition of [true, false]) {
      f.slots.forEach((slot, si) => {
        if (next[si] !== null) return
        let best = -1
        let bestVal = -Infinity
        for (const pi of players) {
          if (used.has(pi)) continue
          const p = manager.roster[pi]
          if (requirePosition && !p.pos.includes(slot.pos)) continue
          const v = ratingInSlot(p, slot.pos)
          if (v > bestVal) {
            bestVal = v
            best = pi
          }
        }
        if (best >= 0) {
          used.add(best)
          next[si] = best
        }
      })
    }
    setFormation(f)
    setLineup(next)
    setLiveMatch({ ...liveMatch, dirty: true })
  }

  // Drag to swap while the match is stopped: a player on the pitch takes any other slot, a hole
  // included. It is the "on the pitch" list of the substitute dialog as a gesture: no substitution
  // is spent and the rest of the match is simulated again. The slot of a player who must leave is
  // locked: only the substitute dialog settles it. The rows of the pause panel take the gesture on
  // the site, the pitch map in the app shell.
  const pauseLocked = liveMatch && liveMatch.mustSub !== null ? [liveMatch.mustSub] : []
  const pauseSwap = useSlotSwap({
    targetsFor: (from) => lineupSwapTargets(lineup, from, pauseLocked),
    onSwap: (from, to) => swapOnPitch(to, lineup[from]!),
    enabled: managerPaused,
  })

  const broadcastEvents = live?.match.events ?? liveMatch?.events
  const broadcastIncidents = live?.match.incidents ?? liveMatch?.incidents
  // The broadcast waited 30 s for the scene to act out a moment.
  const fallBackAfterStall = (minute: number, index: number) => {
    const incidents = broadcastIncidents?.filter((incident) => incident.minute === minute) ?? []
    const moments = [
      ...incidents.filter(isPenaltyCallIncident).map(() => 'penalty-call' as const),
      ...(broadcastEvents?.filter((event) => event.minute === minute) ?? []).map(() => 'goal' as const),
      ...incidents.filter(isPenaltyMissIncident).map(() => 'penalty-missed' as const),
      ...incidents.filter(isCardFoulIncident).map(() => 'foul' as const),
    ]
    fallBackAfterPitch('presentation-stall', presentationStall(moments[index] ?? 'period-end', minute, pitchEntryMinute.current ?? 0))
  }
  const presentationCountAtMinute = (minute: number) => {
    if (!pitchOnScreen || pitchStatus?.matchKey !== matchKey) return 0
    const callsCount = broadcastIncidents?.filter((incident) => incident.minute === minute && isPenaltyCallIncident(incident)).length ?? 0
    const goalsCount = broadcastEvents?.filter((event) => event.minute === minute).length ?? 0
    const missedCount = broadcastIncidents?.filter((incident) => incident.minute === minute && isPenaltyMissIncident(incident)).length ?? 0
    const foulsCount = broadcastIncidents?.filter((incident) => incident.minute === minute && isCardFoulIncident(incident)).length ?? 0
    return callsCount + goalsCount + missedCount + foulsCount + (liveMatch && (minute === 45 || minute === 90) ? 1 : 0)
  }
  const goalHaptic = (goal: GoalEvent) => {
    if (!shell) return
    if (goal.team === 'user') haptic('goal')
    else void nativeImpact(ImpactStyle.Medium)
  }
  const announcePresentedGoal = (minute: number, index: number) => {
    const callsAtMinute = broadcastIncidents?.filter((incident) => incident.minute === minute && isPenaltyCallIncident(incident)) ?? []
    if (index < callsAtMinute.length) {
      playPenaltyWhistle()
      return
    }
    const goalsAtMinute = broadcastEvents?.filter((event) => event.minute === minute) ?? []
    const goalIdx = index - callsAtMinute.length
    if (goalIdx < goalsAtMinute.length) {
      const goal = goalsAtMinute[goalIdx]
      if (!goal) return
      if (goal.team === 'user') playGoalRoar()
      else playConcededGroan()
      goalHaptic(goal)
      return
    }
    const missedAtMinute = broadcastIncidents?.filter((incident) => incident.minute === minute && isPenaltyMissIncident(incident)) ?? []
    const missedIdx = goalIdx - goalsAtMinute.length
    if (missedIdx < missedAtMinute.length) {
      playPenaltyWhistle()
      return
    }
    const foul = broadcastIncidents?.filter((incident) => incident.minute === minute && isCardFoulIncident(incident))[missedIdx - missedAtMinute.length]
    if (foul) playCardWhistle()
    else if (liveMatch && minute === 45) playFullTimeWhistle()
  }
  const announceMinute = (
    events: GoalEvent[], incidents: MatchIncident[] | undefined, minute: number, presented: number, whistleTakesPriority: boolean,
  ) => {
    const callsAtMinute = (incidents ?? []).filter((n) => n.minute === minute && isPenaltyCallIncident(n))
    const goalsAtMinute = events.filter((event) => event.minute === minute)
    const missedAtMinute = (incidents ?? []).filter((n) => n.minute === minute && isPenaltyMissIncident(n))
    const cardFouls = (incidents ?? []).filter((n) => n.minute === minute && isCardFoulIncident(n))

    const presentedCalls = Math.min(callsAtMinute.length, presented)
    const afterCalls = Math.max(0, presented - callsAtMinute.length)
    const remaining = goalsAtMinute.slice(afterCalls)
    const afterGoals = Math.max(0, afterCalls - goalsAtMinute.length)
    const presentedMissed = Math.min(missedAtMinute.length, afterGoals)
    const presentedCards = Math.max(0, afterGoals - missedAtMinute.length)

    const unpresentedIncidents = (incidents ?? []).filter((n) => {
      if (n.minute !== minute) return false
      if (isPenaltyCallIncident(n)) return callsAtMinute.indexOf(n) >= presentedCalls
      if (isPenaltyMissIncident(n)) return missedAtMinute.indexOf(n) >= presentedMissed
      if (isCardFoulIncident(n)) return cardFouls.indexOf(n) >= presentedCards
      return true
    })
    if (!whistleTakesPriority && (presented === 0 || remaining.length > 0 || unpresentedIncidents.length > 0)) {
      incidentAtMinute(remaining, unpresentedIncidents, minute)?.sound()
    }
    remaining.forEach(goalHaptic)
  }

  // ───────── upcoming fixtures and odds ─────────
  const nextFixture = useMemo(() => {
    if (isOver) return null
    const me = season.userIndex
    if (season.phase === 'league') {
      if (groupMode(season)) {
        const gs = season.groups!
        const grp = gs.groups[gs.userGroup]
        const local = grp.teams.indexOf(me)
        const f = gs.fixtures[gs.round]?.find((x) => x.home === local || x.away === local)
        if (!f) return null
        const home = f.home === local
        return { opp: home ? grp.teams[f.away] : grp.teams[f.home], home, neutral: neutralVenueForCompetition(season.mode, season.league) }
      }
      if (seasonMode(season)) {
        const f = season.seasonSchedule?.[season.round]
        if (!f) return null
        const home = f.home === me
        return { opp: home ? f.away : f.home, home, neutral: neutralVenueForSeasonFixture(season, f) }
      }
      const f = season.fixtures[season.round]?.find((x) => x.home === me || x.away === me)
      if (!f) return null
      const home = f.home === me
      return { opp: home ? f.away : f.home, home, neutral: false }
    }
    const po = season.playoffs!
    const tie = po.ties.find((t) => t.winner === undefined && (t.a === me || t.b === me))
    if (!tie) return null
    const home = po.leg === 1 ? tie.b === me : tie.a === me
    return { opp: tie.a === me ? tie.b : tie.a, home, neutral: neutralVenueForPlayoffStage(season, po.stage) }
  }, [season, isOver])

  const odds = useMemo(() => {
    if (!nextFixture) return null
    const user =
      nextIsSeasonWorldCup && season.worldCupTeam
        ? season.worldCupTeam
        : manager && !lineupIssues
        ? managerTeam(manager, formation, season, managerLineupXI(manager, formation, season, lineup, 0, {}))
        : season.teams[season.userIndex]
    return matchOdds(user, season.teams[nextFixture.opp], nextFixture.home, nextFixture.neutral)
  }, [nextFixture, nextIsSeasonWorldCup, season, manager, lineup, formation, lineupIssues])

  const table = sortTable(season.table)
  // Rows of the league table that qualify for the knockout (of each zone, when there are zones).
  const qualificationPlaces = season.mode === 'knockout2002' ? season.regularPhase?.qualifiersPerZone ?? 8 : 0
  const seasonPanelOptions: SeasonCompetitionKey[] = season.mode === 'season'
    ? ['league', 'domesticCup', 'continental', 'worldCup']
    : []

  const buildRanking = (rec2: Record<string, number>) =>
    Object.entries(rec2)
      .map(([k, v]) => {
        const sep = k.indexOf('|')
        return { team: Number(k.slice(0, sep)), name: k.slice(sep + 1), v }
      })
      .sort((a, b) => b.v - a.v || a.name.localeCompare(b.name))
      .slice(0, 8)

  // Daily Challenge scoreline — the numbers you take into the brag/leaderboard for the day's shared
  // draw. Points and goal difference work in every mode (a knockout has no league table, but it still
  // has wins and goals); the league position is only shown where a real table exists (the round-robin
  // leagues). The standout is the user's own top scorer of the run.
  const campaignGoals = season.history.reduce(
    (acc, m) => {
      const [gf, ga] = scoreFor(m)
      return { gf: acc.gf + gf, ga: acc.ga + ga }
    },
    { gf: 0, ga: 0 },
  )
  const dailyPoints = rec.w * 3 + rec.d
  const dailyGd = campaignGoals.gf - campaignGoals.ga
  const userTableRow = season.table[season.userIndex]
  const hasLeagueTable = !!userTableRow && userTableRow.w + userTableRow.d + userTableRow.l > 0
  const dailyPosition = hasLeagueTable ? table.findIndex((r) => r.team === season.userIndex) + 1 : 0
  const standout = Object.entries(season.goals)
    .filter(([k]) => k.startsWith(`${season.userIndex}|`))
    .map(([k, v]) => ({ name: k.slice(k.indexOf('|') + 1), goals: v }))
    .sort((a, b) => b.goals - a.goals)[0]
  const summaryMode = season.mode === 'season'
  const seasonSummaries = summaryMode ? seasonCompetitionSummaries(season) : []
  const seasonTrophies = summaryMode ? seasonTrophyCount(season) : 0
  const seasonTrophyTarget = summaryMode ? requiredSeasonTrophies(season) : 0

  const outcome =
    season.mode === 'season'
      ? season.phase === 'champion' && rec.l === 0 && rec.d === 0
        ? 'PERFEITO'
        : season.phase === 'champion' && rec.l === 0
          ? 'CAMPEÃO INVICTO'
          : season.phase === 'champion' || seasonTrophies > 0
            ? 'CAMPEÃO'
            : rec.l === 0
              ? 'INVICTO SEM TAÇA'
              : 'SEM TÍTULO'
      : season.phase === 'champion'
      ? rec.l === 0 && rec.d === 0
        ? 'PERFEITO'
        : rec.l === 0
          ? 'CAMPEÃO INVICTO'
          : 'CAMPEÃO'
      : season.phase === 'eliminated'
        ? 'ELIMINADO'
        : rec.l === 0
          ? 'INVICTO SEM TAÇA'
          : 'SEM TÍTULO'

  const wonTitle = outcome === 'PERFEITO' || outcome === 'CAMPEÃO INVICTO' || outcome === 'CAMPEÃO'
  // The result of a Daily run as its replays keep it: the archive's best mark and the rematch.
  const dailyReplayResult = {
    points: dailyPoints,
    wins: rec.w,
    draws: rec.d,
    losses: rec.l,
    goalDifference: dailyGd,
    finalPosition: dailyPosition || null,
    wonTitle,
    isPerfect: outcome === 'PERFEITO',
  }
  // Store review request (src/reviewPrompt.ts): a campaign that closes with a title in front of the
  // player, once the final broadcast is over. Never when its last match was a defeat, and never for
  // the title of a practice run.
  useReviewPromptMoment(isOver && !broadcasting && wonTitle && counts ? 'campaign_title' : null, {
    key: season.id,
    afterLoss: !!rawLastMatch && userMatchOutcome(rawLastMatch) === 'loss',
    onlyAfterTransition: true,
  })
  // The app shell: a title is felt (the haptic map), once, when the final paper of a campaign won
  // shows after its last match. The campaign is armed while its end cannot show yet, so a finished
  // campaign opened again, or its paper opened a second time, taps nothing.
  const titleHapticArmedRef = useRef<SeasonState['id'] | null>(null)
  const endShows = isOver && !broadcasting
  useEffect(() => {
    if (!endShows) {
      titleHapticArmedRef.current = season.id
      return
    }
    if (!shell || !wonTitle || !paperOpen || titleHapticArmedRef.current !== season.id) return
    titleHapticArmedRef.current = null
    haptic('title')
  }, [endShows, shell, wonTitle, paperOpen, season.id])
  const isBrazilianSeason = season.mode === 'season' && season.league === 'brasileirao'
  // A native bundle without a store sells nothing: the final paper makes no member call there, and
  // the second-attempt offer does not open by itself.
  const memberCalls = !!onUpsell && !nativeBillingUnavailable()
  const showDailyRetryUpsell = memberCalls && rankedDaily && !wonTitle && !auth.paid
  const showTitleWinUpsell = memberCalls && counts && !config.daily && wonTitle && !auth.paid && !isBrazilianSeason
  // A click on a second-attempt call of the final paper: the offer card ('daily_retry') or, in the
  // v2 arm of the offer test, "Jogar de novo" (DAILY_RETRY_CLICK_SURFACE).
  const openDailyRetryOffer = (surface: string) => {
    trackEvent('membership_cta_clicked', { surface, ...dailyRetryOfferEventFields(surface) })
    onUpsell?.(surface)
  }
  // The same offer opens once by itself when the final paper of a free Daily run appears. It is not
  // a click, so it sends no CTA event. The offer logs its own view with the 'daily_retry_auto' surface.
  const dailyRetrySlot = config.dailySlot === 'x' ? 'extra' : 'main'
  const dailyRetryRun = showDailyRetryUpsell && auth.paidResolved && isOver && !broadcasting
    ? `${config.daily}:${dailyRetrySlot}:${persistenceScope ?? 'guest'}`
    : null
  // The test of this moment (`daily_retry_offer_v2`, src/memberOffer.ts), read where its arms
  // differ: once a free player is known to be at the end of a lost Daily run. In the v2 arm the
  // offer opens by itself only for a player who came back, and "Jogar de novo" opens it on a click.
  const dailyRetryArm = dailyRetryRun ? dailyRetryOfferArm() : null
  const dailyRetryV2 = dailyRetryArm === 'v2'
  // A Daily of its own day only: a replay from the archive is not a Daily this device finished.
  const finishedDaily = isOver && !broadcasting && rankedDaily ? config.daily : undefined
  useEffect(() => {
    if (finishedDaily !== undefined) noteDailyChallengeFinished(finishedDaily)
  }, [finishedDaily])
  // Armed once per run and arm: a new upsell callback from the parent does not restart the wait.
  const armDailyRetryOffer = useEffectEvent(() => {
    if (!dailyRetryRun || config.daily === undefined) return
    const run = { key: dailyRetryRun, day: config.daily, slot: dailyRetrySlot } as const
    const timer = window.setTimeout(() => {
      if (claimDailyRetryAutoOffer(run, dailyRetryArm)) onUpsell?.('daily_retry_auto')
    }, DAILY_RETRY_OFFER_DELAY_MS)
    return () => window.clearTimeout(timer)
  })
  useEffect(() => armDailyRetryOffer(), [dailyRetryRun, dailyRetryArm])

  // Checked when the campaign ends, its broadcast stops or its storage is known; the values it
  // saves are those of that render.
  const saveFinishedCampaign = useEffectEvent(() => {
    if (persistenceReady && isOver && !broadcasting && claimCampaignSave(season)) {
      // Career progress is handled by App and the dedicated autosave slot.
      if (config.careerId) return
      // Funnel: the campaign is over. One event with the headline result; daily / deep-link runs also
      // close out their own funnels. No player names — just the scoreline.
      const result = {
        mode: eventMode,
        outcome: season.phase,
        final_position: dailyPosition || undefined, // 0 = no league table (cups/WC) → omit
        points: dailyPoints,
        wins: rec.w, draws: rec.d, losses: rec.l,
        goal_difference: dailyGd,
        used_fast_forward: usedFastForwardRef.current,
      }
      if (!counts) {
        // A practice run writes no record (so nothing reaches the trophy room, the career or the
        // cloud copy) and closes no campaign funnel: its title is not a title in any report.
        trackEvent('practice_completed', result)
        return
      }
      // Best run of wins from the kickoff — the "how close to perfect" number.
      let streak = 0
      for (const m of season.history) {
        if (userMatchOutcome(m) === 'win') streak++
        else break
      }
      // A replay of a Daily is practice: it leaves the trophy room and the career alone. An archive
      // run keeps only its best result for the archive list; a rematch keeps nothing on the device
      // (its result goes to the rematch, on the final paper).
      if (dailyReplay && config.daily !== undefined) {
        if (config.dailyReplay === 'archive') recordDailyArchiveResult(config.daily, dailyReplayResult, persistenceScope)
      } else {
        saveRecord({
          teamName,
          mode: season.mode,
          league: season.league,
          ...rec,
          outcome,
          date: new Date().toISOString().slice(0, 10),
          streak,
          games: season.history.length,
        }, persistenceScope)
      }
      // PostHog merges daily_completed / challenge_completed / friend_challenge_completed into
      // season_completed, so the flags and the Daily fields ride along (PostHog only).
      const sessionChallengeId = getSessionChallengeId()
      trackEvent('season_completed', result, {
        matches_played: season.history.length,
        perfect: outcome === 'PERFEITO',
        won_title: wonTitle,
        manager: config.manager,
        daily: rankedDaily,
        daily_id: rankedDailyId,
        daily_slot: rankedDaily ? (config.dailySlot === 'x' ? 'extra' : 'main') : undefined,
        daily_archive: dailyReplay && !rematchRun ? config.daily : undefined,
        daily_rematch: rematchRun ? config.daily : undefined,
        friend_challenge: !!config.challenge && !config.daily,
        challenge_id: config.daily ? undefined : sessionChallengeId,
      })
      if (rankedDaily) trackEvent('daily_completed', {
        ...result,
        daily_id: config.daily,
        slot: config.dailySlot === 'x' ? 'extra' : 'main',
      })
      if (rankedDaily && outcome === 'PERFEITO') {
        recordDailyPerfectForConfig(config, persistenceScope)
      }
      const challengeId = getSessionChallengeId()
      if (challengeId && !config.daily) trackEvent('challenge_completed', { ...result, challenge_id: challengeId })
      if (config.challenge && !config.daily) trackEvent('friend_challenge_completed', result)
    }
  })
  useEffect(() => saveFinishedCampaign(), [isOver, broadcasting, persistenceReady, persistenceScope])

  useEffect(() => {
    if (!isOver || broadcasting || leaderboardSubmittedRef.current) return
    // Only the ranked Daily of the day is submitted. A replay never reaches the server, nor the
    // outbox that retries a submission.
    if (!persistenceReady || !rankedDaily || config.daily === undefined || !auth.isRegistered || !persistenceScope) return
    if (auth.userId !== persistenceScope) return
    leaderboardSubmittedRef.current = true
    const submissionId = campaignSubmissionId(season)
    const settled = settledDailySubmission(persistenceScope, submissionId)
    if (settled) {
      if (!settled.ok) setDailyRankingSubmissionFailed(true)
      return
    }

    const dayIndex = challengeDayFromNumber(config.daily)
    const identity = dailyChallengeIdentity({
      dayIndex,
      pool: groupForDaily(config.league, config.mode),
      dailyNumber: config.daily,
      league: config.league,
      mode: config.mode,
      slot: config.dailySlot === 'x' ? 'extra' : 'main',
    })
    void submitDailyChallengeScoreWithRetry({
      ...identity,
      submissionId,
      userId: persistenceScope,
      displayName: displayNameSnapshot(auth.displayName, auth.email, anonymousPlayerName(auth.userId, L('Jogador', 'Player', 'Jugador'))),
      isMember: auth.paid,
      points: dailyPoints,
      wins: rec.w,
      draws: rec.d,
      losses: rec.l,
      goalDifference: dailyGd,
      finalPosition: dailyPosition || null,
      wonTitle,
      isPerfect: outcome === 'PERFEITO',
      trace: dailyTrace,
    // The version the run was played on, stamped when it started (a run of the day before engine v8
    // that ends after midnight is still a v7 run).
    }, undefined, gameEngineVersion(config.engineVersion)).then((result) => {
      if (result.ok) return
      console.warn('[daily-leaderboard] submit failed:', result.error)
      const queuedForRetry = pendingDailySubmissions(persistenceScope)
        .some((submission) => submission.submissionId === submissionId)
      if (!queuedForRetry) setDailyRankingSubmissionFailed(true)
    })
  }, [
    season, isOver, broadcasting, rankedDaily, config.daily, config.dailySlot, config.league, config.mode, config.engineVersion, auth.isRegistered, auth.userId,
    auth.displayName, auth.email, auth.paid, dailyPoints, rec.w, rec.d, rec.l, dailyGd, dailyPosition, outcome, wonTitle,
    dailyTrace, persistenceReady, persistenceScope,
  ])

  // Save even before kickoff; formation/lineup are explicit dependencies in the shared hook so a
  // manager change survives an immediate reload without waiting for the next simulated round.
  useSeasonAutosave({
    season,
    config,
    formationId: formation.id,
    lineup,
    managerRoster: manager?.roster,
    picks,
    worldCupDraft,
    rng,
    dailyTrace,
    storageScope: persistenceScope,
    enabled: persistenceReady,
    broadcasting,
    isOver,
  })

  // Name used in the "knocked out" headline — the actual knockout competition being played.
  const koName = careerCompetitionLabel ?? competitionName(season.league, season.mode === 'roundRobin' ? 'knockout2002' : season.mode)
  const isCup = (isCupMode(season.mode) && season.mode !== 'season') || config.careerCompetition === 'domesticCup'
  // Eliminated headline names the exact stage you went out at (lost the final, semis, quarters…).
  const elimHeadline = (() => {
    const st = season.playoffs?.stage
    if (st === 'final') return L('PERDEU A FINAL', 'LOST THE FINAL', 'PERDIÓ LA FINAL')
    if (st === 'semifinals') return L('CAIU NA SEMI', 'OUT IN THE SEMIS', 'FUERA EN LA SEMI')
    if (st === 'quarterfinals') return L('CAIU NAS QUARTAS', 'OUT IN THE QUARTERS', 'FUERA EN CUARTOS')
    if (st === 'round16') return L('CAIU NAS OITAVAS', 'OUT IN THE ROUND OF 16', 'FUERA EN OCTAVOS')
    if (st) return L(`CAIU NA ${stageLabel(st).toUpperCase()}`, `OUT IN ${stageLabel(st).toUpperCase()}`, `FUERA EN ${stageLabel(st).toUpperCase()}`)
    return L(`CAIU ${isCup ? 'NA' : 'NO'} ${koName.toUpperCase()}`, `OUT OF THE ${koName.toUpperCase()}`, `FUERA DEL ${koName.toUpperCase()}`)
  })()
  const finalHeadline =
    season.mode === 'season' && outcome !== 'PERFEITO' && outcome !== 'CAMPEÃO INVICTO'
      ? season.phase === 'champion'
        ? L(`${seasonTrophyTarget} TAÇAS!`, `${seasonTrophyTarget} TROPHIES!`, `${seasonTrophyTarget} TÍTULOS!`)
        : seasonTrophies > 0
          ? L(`${seasonTrophies} TAÇA${seasonTrophies === 1 ? '' : 'S'}!`, `${seasonTrophies} TROPH${seasonTrophies === 1 ? 'Y' : 'IES'}!`, `${seasonTrophies} TÍTULO${seasonTrophies === 1 ? '' : 'S'}!`)
          : L('TEMPORADA SEM TAÇA', 'TROPHYLESS SEASON', 'TEMPORADA SIN TÍTULO')
      : outcome === 'PERFEITO'
      ? L('PERFEITO!', 'PERFECT!', '¡PERFECTO!')
      : outcome === 'CAMPEÃO INVICTO'
        ? L('INVICTO!', 'UNBEATEN!', '¡INVICTO!')
        : outcome === 'CAMPEÃO'
          ? L('É CAMPEÃO!', 'CHAMPIONS!', '¡CAMPEÓN!')
          : outcome === 'ELIMINADO'
            ? elimHeadline
            : outcome === 'INVICTO SEM TAÇA'
              ? singleMatchGroupMode(season)
                ? L('INVICTO... E FORA NA FASE DE GRUPOS', 'UNBEATEN... AND OUT IN THE GROUP STAGE', 'INVICTO... Y FUERA EN FASE DE GRUPOS')
                : L('INVICTO... E SEM TAÇA', 'UNBEATEN... AND NO TROPHY', 'INVICTO... Y SIN TÍTULO')
              : singleMatchGroupMode(season)
                ? L('CAIU NA FASE DE GRUPOS', 'OUT IN THE GROUP STAGE', 'FUERA EN FASE DE GRUPOS')
                : L('NÃO FOI DESSA VEZ', 'NOT THIS TIME', 'NO FUE ESTA VEZ')
  const headlineTone =
    outcome === 'PERFEITO' || outcome === 'CAMPEÃO INVICTO'
      ? ('perfect' as const)
      : outcome === 'CAMPEÃO' || outcome === 'INVICTO SEM TAÇA'
        ? ('good' as const)
        : ('bad' as const)

  const compName = careerCompetitionLabel ?? competitionName(season.league, season.mode)
  // Shares keep the site brand stable even in shorter cup formats.
  const brandWord = '38-0'
  // A Daily Challenge run is stamped with its date everywhere it's shared.
  const dailyTag = config.daily
    ? dailyReplay
      ? dailyReplayLabel(config.daily, rematchRun).toUpperCase()
      : L(`DESAFIO DO DIA (${challengeDateLabel(config.daily)})`, `DAILY CHALLENGE (${challengeDateLabel(config.daily)})`, `DESAFÍO DEL DÍA (${challengeDateLabel(config.daily)})`)
    : undefined

  // The campaign's defining opponent: who you beat in the final, or who knocked you out. Only a
  // knockout finish has one — a league title is decided on points, not a single match — so this is
  // empty for the round-robin leagues. The last match in history is the final (champion) or the
  // elimination tie (eliminated).
  const lastOppName = lastMatch ? teamDisplayName(season.teams[lastMatch.opponent]) : ''
  const lostFinal = season.phase === 'eliminated' && !!lastMatch && bucketFromLabel(lastMatch.label) === 'final'
  const narrowDailyLoss = lostFinal || !!lastMatch?.pens
  // In the v2 arm "Jogar de novo" (DailyRetryAction) takes the place of the offer card.
  const finalMembershipUpsell = showDailyRetryUpsell && dailyRetryV2
    ? null
    : showDailyRetryUpsell
    ? {
        kicker: narrowDailyLoss
          ? L('faltou pouco demais', 'so close', 'faltó muy poco')
          : L('segunda tentativa', 'second attempt', 'segundo intento'),
        headline: narrowDailyLoss
          ? L(
              'Membro tem 2ª tentativa. Revanche agora 👑',
              'Members get a 2nd attempt. Rematch now 👑',
              'Los miembros tienen un 2º intento. Revancha ahora 👑',
            )
          : L(
              'Não termina o dia assim. Membro joga o Desafio 2x por dia 👑',
              "Don't end the day like this. Members play the Challenge twice a day 👑",
              'No termines el día así. Los miembros juegan el Desafío 2 veces al día 👑',
            ),
        body: undefined,
        onClick: () => openDailyRetryOffer('daily_retry'),
      }
    : showTitleWinUpsell
      ? {
          ...titleWinOfferCopy(),
          onClick: () => onUpsell?.('title_win'),
        }
      : null
  const lastStage = lastMatch ? seasonEliminationStage(lastMatch.label) : ''
  const displayFixtureLabel = (label: string): string => fixtureDisplayLabel(season, label)
  const verdict: { icon: string; text: string } | undefined =
    summaryMode
      ? undefined
      : !lastMatch
      ? undefined
      : season.phase === 'champion' && season.mode !== 'roundRobin'
        ? { icon: '🏆', text: L(`Bateu ${lastOppName} na final`, `Beat ${lastOppName} in the final`, `Venció a ${lastOppName} en la final`) }
        : season.phase === 'eliminated'
          ? lostFinal
            ? { icon: '🥈', text: L(`Ficou com o vice contra ${lastOppName}`, `Runner-up against ${lastOppName}`, `Subcampeón contra ${lastOppName}`) }
            : { icon: '❌', text: L(`Eliminado por ${lastOppName}${lastStage ? ` · ${lastStage}` : ''}`, `Knocked out by ${lastOppName}${lastStage ? ` · ${lastStage}` : ''}`, `Eliminado por ${lastOppName}${lastStage ? ` · ${lastStage}` : ''}`) }
          : undefined

  // The pasteable brag — daily runs lead with the challenge number so it reads like a score everyone
  // can compare. The primary button, the share sheet, WhatsApp and X all send the same text.
  const shareTarget = campaignTarget
  // Link to the domain the player is actually on (siteUrl reads location), so the shared link matches
  // where they came from and unfurls that domain's own social card.
  const shareSite = siteUrl()

  // A Daily Challenge is ALREADY the same challenge for everyone that day, so it needs no per-result
  // link — the share just brags the score and points friends to today's daily. A NORMAL campaign gets
  // a personal "beat this" link: a self-contained payload that replays the same draft deal + draw.
  // The short link /d/<id> carries the same token once createShortLink() made it (prepareShortLink below).
  // Practice and Career do not produce campaign challenge links.
  // A seed link replays on A (gameFlow, catalogRevisionForConfig): a campaign of any other catalog
  // revision (B, C, D) makes none, or the friend would play another pool under the same seed.
  const canShareSeed = config.catalogRevision === undefined || config.catalogRevision === LEGACY_CATALOG_REVISION
  const challengeToken = counts && !config.daily && canShareSeed && config.seed !== undefined
    ? encodeChallenge(makeChallenge({
        league: season.league, mode: season.mode, seed: config.seed,
        stars: config.stars,
        team: teamName, pts: dailyPoints, w: rec.w, d: rec.d, l: rec.l, gd: dailyGd,
        pos: dailyPosition, star: standout?.name,
        // The friend replays this deal on the same version (gameFlow.engineVersionForNewGame).
        engineV: gameEngineVersion(config.engineVersion),
      }))
    : ''
  const challengeShortLink = shortLink?.token === challengeToken ? shortLink.link : null
  const challengeLink = challengeToken ? challengeShareUrl(challengeToken, lang, challengeShortLink) : ''
  // The link of every share: the challenge link. A Daily run has none and links the site. So does a
  // save from before campaign seeds (June 2026), which cannot make a challenge link.
  const shareLink = challengeLink || `https://${shareSite}`
  // The headline already says HOW it ended (champion / out in the Round of 16 / group stage), and the
  // perfect-run mark gets the loud "X-0!".
  const shareText = seasonShareText({
    brand: brandWord,
    competition: compName,
    manager: !!manager,
    daily: config.daily,
    archive: dailyReplay,
    rematchRival: rematchRun?.rivalName,
    team: teamName,
    headline: `${finalHeadline}${outcome === 'PERFEITO' ? ` ${shareTarget}-0` : ''}`,
    wins: rec.w,
    draws: rec.d,
    losses: rec.l,
    link: shareLink,
    site: shareSite,
  })

  // When this run is itself a challenge replay, compare the friend's points to the original.
  const origin = config.challengeOrigin
  const challengeCompare = origin
    ? (() => {
        const diff = dailyPoints - origin.pts
        if (diff > 0) return { tone: 'win' as const, text: L(`Você passou por ${diff} ponto${diff === 1 ? '' : 's'}!`, `You beat it by ${diff} point${diff === 1 ? '' : 's'}!`, `¡Lo superaste por ${diff} punto${diff === 1 ? '' : 's'}!`) }
        if (diff < 0) return { tone: 'loss' as const, text: L(`Faltaram ${-diff} ponto${-diff === 1 ? '' : 's'} pra bater`, `You were ${-diff} point${-diff === 1 ? '' : 's'} short`, `Te faltaron ${-diff} punto${-diff === 1 ? '' : 's'}`) }
        return { tone: 'draw' as const, text: L('Empate técnico — mesmos pontos!', 'Dead heat — same points!', '¡Empate técnico — mismos puntos!') }
      })()
    : null

  // The shared artwork — built the same way for the headline button and the X (image) share.
  const buildCardData = (): HeadlineCard => {
    // The rotated certificate stamp mirrors the headline tone.
    const stamp =
      outcome === 'PERFEITO' ? `★ ${shareTarget}-0 ★`
        : outcome === 'CAMPEÃO INVICTO' || outcome === 'INVICTO SEM TAÇA' ? `★ ${L('INVICTO', 'UNBEATEN', 'INVICTO')} ★`
          : outcome === 'CAMPEÃO' ? `★ ${L('CAMPEÃO', 'CHAMPION', 'CAMPEÓN')} ★`
            : outcome === 'ELIMINADO' ? L('FIM DE LINHA', 'END OF THE ROAD', 'FIN DEL CAMINO')
              : L('EDIÇÃO EXTRA', 'EXTRA EDITION', 'EDICIÓN EXTRA')

    // The 4th scorecard cell: trophy / position / runner-up medal / knocked-out cross.
    const [resultIcon, resultLabel] =
      summaryMode ? [`${seasonTrophies}/${seasonTrophyTarget}`, L('Taças', 'Trophies', 'Títulos')]
        : season.phase === 'champion' ? ['🏆', L('Campeão', 'Champion', 'Campeón')]
        : dailyPosition > 0 ? [`${dailyPosition}º`, L('Posição', 'Position', 'Posición')]
          : outcome === 'INVICTO SEM TAÇA' ? ['🛡', L('Invicto', 'Unbeaten', 'Invicto')]
            : lostFinal ? ['🥈', L('Vice', 'Runner-up', 'Subcampeón')]
              : ['❌', L('Eliminado', 'Knocked out', 'Eliminado')]

    const blurb =
      summaryMode
        ? L(`Retrospectiva completa: ${seasonTrophies} de ${seasonTrophyTarget} taças no calendário longo.`,
            `Full retrospective: ${seasonTrophies} of ${seasonTrophyTarget} trophies in the long calendar.`,
            `Retrospectiva completa: ${seasonTrophies} de ${seasonTrophyTarget} títulos en el calendario largo.`)
        : outcome === 'PERFEITO'
        ? season.mode === 'worldcup' || season.mode === 'clubworldcup'
          ? L('Campeão do mundo, invicto — a campanha perfeita.', 'World champion, unbeaten — the perfect run.', 'Campeón del mundo, invicto — la campaña perfecta.')
          : !config.careerCompetition && season.mode === 'copaamerica'
            ? L('Campeão da Copa América, invicto — a campanha perfeita.', 'Copa América champion, unbeaten — the perfect run.', 'Campeón de la Copa América, invicto — la campaña perfecta.')
          : !config.careerCompetition && season.mode === 'euro'
            ? L('Campeão da Eurocopa, invicto — a campanha perfeita.', 'European champion, unbeaten — the perfect run.', 'Campeón de la Eurocopa, invicto — la campaña perfecta.')
          : L('A campanha perfeita que nenhum clube fez.', 'The perfect campaign no club ever managed.', 'La campaña perfecta que ningún club logró.')
        : outcome === 'CAMPEÃO INVICTO'
          ? L('Campeão sem perder um jogo sequer.', 'Champion without losing a single game.', 'Campeón sin perder un solo partido.')
          : outcome === 'CAMPEÃO'
            ? L('Levantou a taça e entrou pra história.', 'Lifted the trophy and made history.', 'Levantó el título y entró en la historia.')
            : outcome === 'INVICTO SEM TAÇA'
              ? L('Ninguém te venceu — e ainda assim a taça escapou.', 'Nobody beat you — and still the trophy slipped away.', 'Nadie te ganó — y aun así el título se escapó.')
              : outcome === 'ELIMINADO'
                ? L('Que campanha — mas parou no detalhe.', 'What a run — but it ended by a whisker.', 'Qué campaña — pero se acabó por un detalle.')
                : L(`Não foi dessa vez. O ${brandWord} segue te esperando.`, `Not this time. ${brandWord} is still waiting.`, `No fue esta vez. El ${brandWord} sigue esperándote.`)

    // The XI with club/year + overall — drawn from the draft picks (chairman) or the roster (manager).
    const xi = shownClubXI(season).map((e) => {
      const src = picks.find((p) => p.name === e.name) ?? manager?.roster.find((p) => p.name === e.name)
      return { name: e.name, meta: src ? teamLabel(src.club, src.year) : posLabel(e.pos), ovr: e.overall }
    })
    const cardSeasonNote = summaryMode
      ? season.worldCupDeclined
        ? L('Convocação da Copa recusada: foco total no clube.',
            'World Cup call-up declined: full focus stayed on the club.',
            'Convocatoria del Mundial rechazada: foco total en el club.')
        : season.worldCupDraftDone
          ? L(`Convocação da Copa: você treinou ${teamName} e voltou ao clube.`,
              `World Cup call-up: you coached ${teamName}, then returned to the club.`,
              `Convocatoria del Mundial: dirigiste a ${teamName} y volviste al club.`)
          : undefined
      : undefined

    return {
      brand: brandWord.split('-')[0],
      stamp,
      headline: finalHeadline,
      tone: outcome === 'INVICTO SEM TAÇA' ? 'bittersweet' : headlineTone,
      team: teamName,
      comp: `${compName}${manager ? L(' · técnico', ' · manager', ' · entrenador') : ''}`,
      blurb,
      rec: `${rec.w}-${rec.d}-${rec.l}`,
      pts: String(dailyPoints),
      gd: dailyGd > 0 ? `+${dailyGd}` : String(dailyGd),
      resultIcon,
      resultLabel,
      note: summaryMode ? undefined : verdict?.text,
      // The verdict line takes the verdict's icon, as on the final paper. The result cell may hold the
      // table place (2002 Mata-Mata), and "5º Eliminado por X" does not read as a knockout.
      noteIcon: summaryMode ? undefined : verdict?.icon,
      highlight: standout
        ? {
            name: standout.name,
            detail: L(`${standout.goals} gol${standout.goals === 1 ? '' : 's'}`,
              `${standout.goals} goal${standout.goals === 1 ? '' : 's'}`,
              `${standout.goals} gol${standout.goals === 1 ? '' : 'es'}`),
          }
        : undefined,
      seasonSummaries: summaryMode ? seasonSummaries : undefined,
      seasonTrophyLabel: summaryMode ? `${seasonTrophies}/${seasonTrophyTarget} ${L('taças', 'trophies', 'títulos')}` : undefined,
      seasonNote: cardSeasonNote,
      xi,
      dailyTag,
      linkId: challengeShortLink?.id,
    }
  }

  const cardName = cardFileName()
  const nativeApp = isNativeApp()
  // The tier is read when the card is drawn: a Patrono gets the Patrono print, everybody else the
  // standard one.
  const drawCard = (print: HeadlineCardPrint) => buildHeadlineCard(buildCardData(), print)
  // A tap may wait for the profile and the fonts. When the language changed meanwhile, the image is
  // drawn again by the render of the new language: the first one holds texts of both.
  const drawTappedCard = async (print: HeadlineCardPrint): Promise<Blob> => {
    const blob = await drawCard(print)
    const latest = latestTapDrawRef.current
    return latest && latest.lang !== lang ? latest.draw(print) : blob
  }
  useEffect(() => { latestTapDrawRef.current = { lang, draw: drawTappedCard } })
  // The image of a tap: the pre-built one, else the card drawn now for the print of the account.
  // Null when it cannot be generated; the paper then shows the notice with "Tentar de novo".
  const cardFor = (action: CardAction) => cardOnDemand.draw(action, cardBlob, drawTappedCard)
  const cardFailedAction = cardOnDemand.failed

  // Pre-build the shareable card the moment the campaign ends, so the share buttons can fire
  // navigator.share() synchronously inside the click — iOS Safari voids the gesture (and silently
  // downloads instead of sharing) if the image is awaited after the tap. When the short link arrives
  // (prepareShortLink below), the card is built again: its footer bar prints the link. It is built
  // again too when the account turns out to be a Patrono, or stops being one, and when the language
  // changes: the last match may still be on screen by then.
  const terminal = season.phase === 'champion' || season.phase === 'eliminated' || season.phase === 'failed'
  const prebuildCard = useEffectEvent(() => {
    // The final papers for practice and Career have no share button.
    if (!terminal || !counts) return
    let alive = true
    const patron = auth.patron
    drawCard({ patron }).then((b) => { if (alive) setCard({ seasonId: season.id, patron, lang, blob: b }) }).catch(() => {})
    return () => { alive = false }
  })
  const shortLinkId = challengeShortLink?.id
  useEffect(() => prebuildCard(), [terminal, season.id, shortLinkId, auth.patron, lang])

  // The short link (/d/<id>) is asked for when the campaign ends, so the first tap already shares it,
  // while this device asked for few links (shortLinkBudget.ts). Past that, only when the player goes
  // for a share button: the server limits the links of a day, and few campaigns are shared. The share
  // never waits for it. Until it exists, or when it fails, the long link is shared.
  const prepareShortLink = () => {
    if (!terminal || !challengeToken || shortLinkAskedRef.current === challengeToken) return
    shortLinkAskedRef.current = challengeToken
    countShortLinkRequest(challengeToken)
    const preview = challengeLinkOutcome({
      phase: season.phase,
      perfect: outcome === 'PERFEITO',
      lostFinal,
      stage: season.playoffs?.stage ?? (groupMode(season) ? 'group' : 'league'),
      trophies: summaryMode ? seasonTrophies : undefined,
    })
    void createShortLink('challenge', { token: challengeToken, ...preview }).then((link) => {
      if (link && shortLinkAskedRef.current === challengeToken) setShortLink({ token: challengeToken, link })
    })
  }
  const prepareShortLinkEarly = useEffectEvent(() => {
    if (mayAskShortLinkEarly(challengeToken)) prepareShortLink()
  })
  useEffect(() => prepareShortLinkEarly(), [terminal, season.id, challengeToken])
  // A mouse moves over the button and the keyboard focus lands before the click, so the link has time
  // to come. A paper that opens under a still cursor is not a share: the browser then sends
  // pointerenter, and Safari also a pointermove with no movement when the page scrolls or changes. A
  // finger gives no such notice, and a swipe that starts on a button is not a share: touch counts on
  // the click. The capture phase also covers a screen reader, which may send the click alone.
  // A button that is off gets none of these: React still sends it the pointer and focus events.
  const shareIntent = {
    onPointerMove: (event: ReactPointerEvent) => {
      if (event.pointerType !== 'touch' && (event.movementX || event.movementY)) prepareShortLink()
    },
    onFocus: prepareShortLink,
    onClickCapture: prepareShortLink,
  }

  // "Save the headline" — saves the card image (download). On mobile the user gets the file; on desktop
  // it downloads. Uses the pre-built blob so it's instant. The event goes out with the file: a tap
  // whose image cannot be generated saves nothing.
  const saveCard = async () => {
    const blob = await cardFor('save')
    if (!blob) return
    trackEvent('share_image_saved', { mode: eventMode, share_method: 'image', daily_id: rankedDailyId, link_id: challengeShortLink?.id }, { outcome: primaryOutcome })
    downloadBlob(blob, cardName)
    setSharedImage(true)
  }

  const trackShareSheet = (surface: ShareSurface) =>
    trackEvent('share_native_clicked', { mode: eventMode, share_method: 'native', surface, daily_id: rankedDailyId, link_id: challengeShortLink?.id }, { outcome: primaryOutcome })

  // The share sheet with the card image and the text. Returns false when the card is not ready or
  // the browser cannot share files. Call it before any await in the tap: iOS Safari drops the tap
  // after an await, and the share then fails.
  const shareCardSheet = (surface: ShareSurface): boolean => {
    if (!cardBlob || !nativeShareCard(cardBlob, cardName, shareText)) return false
    trackShareSheet(surface)
    setSharedImage(true)
    return true
  }

  // The share sheet with the text only. The web share (Web Share API) runs synchronously, for the
  // same iOS Safari rule, and returns a boolean. The native app uses the Capacitor share, which
  // returns a promise.
  const shareTextSheet = (surface: ShareSurface): boolean | Promise<boolean> => {
    const tracked = (shared: boolean) => {
      if (shared) trackShareSheet(surface)
      return shared
    }
    return nativeApp ? nativeShareText(shareText, shareLink).then(tracked) : tracked(webShareText(shareText))
  }

  // WhatsApp / X / Instagram / Facebook on web; platform share sheet in the native app.
  // Native share is the only web path that can carry the generated PNG into apps. If it isn't
  // available inside the native shell, use Capacitor's text/link share instead of web social intents.
  const shareTo = async (where: ShareTarget) => {
    if (nativeApp || where === 'native') {
      if (shareCardSheet(where)) return
      if (await shareTextSheet(where)) {
        setSharedImage(true)
        return
      }
      const blob = await cardFor(where)
      if (!blob) return
      downloadBlob(blob, cardName)
      setSharedImage(true)
      return
    }
    if (where === 'x') {
      trackEvent('share_x_clicked', { mode: eventMode, share_method: 'x', daily_id: rankedDailyId, link_id: challengeShortLink?.id }, { outcome: primaryOutcome })
      openShareUrl(tweetIntentUrl(shareText))
      return
    }
    if (shareCardSheet(where)) return
    if (where === 'wa') trackEvent('share_whatsapp_clicked', { mode: eventMode, share_method: 'whatsapp', daily_id: rankedDailyId, link_id: challengeShortLink?.id }, { outcome: primaryOutcome })
    const intent =
      where === 'wa' ? whatsappShareUrl(shareText)
        : where === 'fb' ? facebookShareUrl(shareLink)
          : ''
    if (intent) { openShareUrl(intent); return }
    const blob = await cardFor(where) // Instagram on desktop: hand over the image
    if (!blob) return
    downloadBlob(blob, cardName)
    setSharedImage(true)
  }

  // The primary share button: "Desafiar um amigo" after a title or a perfect run, "Manda pra quem
  // acha que faz melhor" after a loss. It sends shareText, so it carries the same challenge link as
  // the other buttons.
  // - Phone, tablet or native app: the share sheet, with the card when the browser can share files.
  // - Computer, or no share sheet: copy the text and show "Copiado" for two seconds.
  const primaryOutcome = primaryShareOutcome({ wonTitle, perfect: outcome === 'PERFEITO' })
  const sharePrimary = async () => {
    // The share sheet calls come first. On the web nothing awaits before the clipboard write, so a
    // browser without a share sheet still copies inside the tap (WebKit refuses a later write).
    const sheet = prefersShareSheet() && (shareCardSheet('primary') || shareTextSheet('primary'))
    if (typeof sheet === 'boolean' ? sheet : await sheet) {
      trackEvent('share_primary_clicked', { mode: eventMode, outcome: primaryOutcome, share_method: 'native', daily_id: rankedDailyId, link_id: challengeShortLink?.id })
      return
    }
    trackEvent('share_primary_clicked', { mode: eventMode, outcome: primaryOutcome, share_method: 'copy', daily_id: rankedDailyId, link_id: challengeShortLink?.id })
    trackEvent('share_copy_clicked', { mode: eventMode, share_method: 'copy', surface: 'primary', daily_id: rankedDailyId, link_id: challengeShortLink?.id }, { outcome: primaryOutcome })
    try {
      await navigator.clipboard.writeText(shareText)
    } catch {
      return // No clipboard (an old browser or an insecure page): the button keeps its label.
    }
    setCopied(true)
    if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current)
    copiedTimerRef.current = window.setTimeout(() => {
      copiedTimerRef.current = null
      setCopied(false)
    }, COPIED_FLASH_MS)
  }

  const leaguePhasePlayLabel = nextSeasonFixture
    ? `${L('Jogar', 'Play', 'Jugar')} ${displayFixtureLabel(nextSeasonFixture.label)}`
    : groupMode(season) && season.groups
      ? L(`Jogar rodada ${season.groups.round + 1}`, `Play round ${season.groups.round + 1}`, `Jugar jornada ${season.groups.round + 1}`)
      : L(`Jogar rodada ${season.round + 1}`, `Play round ${season.round + 1}`, `Jugar jornada ${season.round + 1}`)

  const playButtonLabel =
    season.phase === 'league'
      ? leaguePhasePlayLabel
      : season.playoffs
        ? !singleLegStage(season.playoffs.stage, season.mode, season.regularPhase)
          ? L(`Jogar ${stageLabel(season.playoffs.stage)} — ${season.playoffs.leg === 1 ? 'ida' : 'volta'}`,
              `Play ${stageLabel(season.playoffs.stage)} — ${season.playoffs.leg === 1 ? '1st leg' : '2nd leg'}`,
              `Jugar ${stageLabel(season.playoffs.stage)} — ${season.playoffs.leg === 1 ? 'ida' : 'vuelta'}`)
          : L(`Jogar ${stageLabel(season.playoffs.stage)}`, `Play ${stageLabel(season.playoffs.stage)}`, `Jugar ${stageLabel(season.playoffs.stage)}`)
        : L('Jogar', 'Play', 'Jugar')

  const speedChips = (
    <div className="speed-row" style={{ justifyContent: 'center' }}>
      {(
        [
          ['normal', L('📻 normal', '📻 normal', '📻 normal')],
          ['fast', L('⚡ rápido', '⚡ fast', '⚡ rápido')],
        ] as [Speed, string][]
      ).map(([v, label]) => (
        <button key={v} className={`chip ${speed === v ? 'active' : ''}`} onClick={() => setSpeed(v)}>
          {label}
        </button>
      ))}
      <button
        className="chip"
        title={soundOn ? L('Silenciar a transmissão', 'Mute the broadcast', 'Silenciar la transmisión') : L('Ligar o som', 'Turn sound on', 'Activar el sonido')}
        onClick={() => setSoundOn(toggleSound())}
      >
        {soundOn ? '🔊' : '🔇'}
      </button>
    </div>
  )

  // One knockout tie, rendered for the bracket tree. `stage` is the COLUMN's round (so archived
  // two-legged rounds still show ida/volta correctly), not necessarily the current stage.
  const renderTie = (t: Tie, key: number, stage: Stage) => {
    const twoLeg = !singleLegStage(stage, season.mode, season.regularPhase)
    const single = singleLegGoals(t, seedHostsSingleLeg(season.mode, season.regularPhase))
    const aAgg = (t.g1?.awayGoals ?? 0) + (t.g2?.homeGoals ?? 0)
    const bAgg = (t.g1?.homeGoals ?? 0) + (t.g2?.awayGoals ?? 0)
    const mine = t.a === season.userIndex || t.b === season.userIndex
    return (
      <BracketTie key={key} className={mine ? 'my-tie' : undefined}>
        <div className="line">
          <span className={t.winner === t.a ? 'winner' : ''}>
            {teamDisplayName(season.teams[t.a])} <span className="seed-tag">{L('★ cabeça', '★ seed', '★ cabeza de serie')}</span>
          </span>
          <span>
            {!twoLeg
              ? (single ? `${single.a + (t.et?.a ?? 0)}×${single.b + (t.et?.b ?? 0)}${t.aet ? L(' (pror.)', ' (a.e.t.)', ' (pró.)') : ''}` : '—')
              : (
                <>
                  {t.g1 ? `${L('ida', '1st', 'ida')} ${t.g1.awayGoals}×${t.g1.homeGoals}` : '—'}
                  {t.g2 ? ` · ${L('volta', '2nd', 'vuelta')} ${t.g2.homeGoals}×${t.g2.awayGoals}` : ''}
                  {t.g1 && t.g2 ? ' · ' : ''}
                  {t.g1 && t.g2 ? <strong>{L('TOTAL', 'AGG', 'GLOBAL')} {aAgg}×{bAgg}</strong> : ''}
                </>
              )}
          </span>
          <span className={t.winner === t.b ? 'winner' : ''}>{teamDisplayName(season.teams[t.b])}</span>
        </div>
        {t.decidedByCampaign && (
          <div className="rule-2002">
            {isCup
              ? L(`Agregado empatado: ${teamDisplayName(season.teams[t.a])} avançou por ser o melhor cabeça-de-chave — não é bug, é a regra do mata-mata!`,
                   `Aggregate level: ${teamDisplayName(season.teams[t.a])} went through as the higher seed — it's not a bug, it's the knockout rule!`,
                   `Marcador global empatado: ${teamDisplayName(season.teams[t.a])} avanzó por ser la mejor cabeza de serie — no es un bug, ¡es la regla de la eliminatoria!`)
              : L(`Agregado empatado: ${teamDisplayName(season.teams[t.a])} avançou pela vantagem da melhor campanha — não é bug, é a regra raiz de 2002!`,
                   `Aggregate level: ${teamDisplayName(season.teams[t.a])} went through on the better-campaign advantage — it's not a bug, it's the classic 2002 rule!`,
                   `Marcador global empatado: ${teamDisplayName(season.teams[t.a])} avanzó por la ventaja de la mejor campaña — no es un bug, ¡es la regla clásica de 2002!`)}
          </div>
        )}
        {t.decidedByPens && (
          <div className="rule-2002">
            {(() => {
              const sc = t.pens ? ` (${Math.max(t.pens.a, t.pens.b)}–${Math.min(t.pens.a, t.pens.b)})` : ''
              return L(`Empatou até na prorrogação: ${teamDisplayName(season.teams[t.winner!])} venceu nos pênaltis${sc}.`,
                `Level even after extra time: ${teamDisplayName(season.teams[t.winner!])} won on penalties${sc}.`,
                `Empate incluso en la prórroga: ${teamDisplayName(season.teams[t.winner!])} ganó en los penales${sc}.`)
            })()}
          </div>
        )}
      </BracketTie>
    )
  }

  // The bracket of the season `s`: every resolved round + the live one, the columns of the bracket
  // tree. A terminal season has its last round already archived (advanceBracket), so the current
  // one is appended only while still playing.
  const renderBracket = (s: SeasonState) => {
    const po = s.playoffs
    if (!po) return null
    const bracketRounds: { stage: Stage; ties: Tie[] }[] = s.phase === 'playoffs'
      ? [...(po.rounds ?? []), { stage: po.stage, ties: po.ties }]
      : (po.rounds ?? [])
    return (
      <Bracket noteSummary={L('Regras do mata-mata', 'Knockout rules', 'Reglas de la eliminatoria')} note={(() => {
            const st = po.stage
            const lbl = stageLabel(st)
            if (season.mode === 'worldcup') {
              return L(`⚖ Copa do Mundo · ${lbl}: mata-mata de jogo único, empate nos pênaltis. As 32 melhores seleções da fase de grupos, dos 16-avos até a final. Placar no sentido esquerda × direita.`,
                       `⚖ World Cup · ${lbl}: single-match knockout, draws on penalties. The 32 best teams from the group stage, from the round of 32 to the final. Scores read left × right.`,
                       `⚖ Copa del Mundo · ${lbl}: eliminatoria a partido único, empate a penales. Las 32 mejores selecciones de la fase de grupos, de los 16avos a la final. El marcador se lee izquierda × derecha.`)
            }
            if (season.mode === 'euro' || season.mode === 'copaamerica' || season.mode === 'clubworldcup') {
              const qualifiers = season.mode === 'copaamerica' ? 8 : 16
              const firstRound = season.mode === 'copaamerica'
                ? L('quartas', 'quarter-finals', 'cuartos')
                : L('oitavas', 'round of 16', 'octavos')
              const thirdPlaceNote = season.mode === 'copaamerica' ? '' : L(' Sem disputa de terceiro lugar.', ' No third-place play-off.', ' Sin partido por el tercer puesto.')
              return L(`⚖ ${compName} · ${lbl}: mata-mata de jogo único, com prorrogação e pênaltis. Os ${qualifiers} classificados da fase de grupos jogam das ${firstRound} até a final.${thirdPlaceNote} Placar no sentido esquerda × direita.`,
                       `⚖ ${compName} · ${lbl}: single-match knockout with extra time and penalties. The ${qualifiers} group-stage qualifiers play from the ${firstRound} to the final.${thirdPlaceNote} Scores read left × right.`,
                       `⚖ ${compName} · ${lbl}: eliminatoria a partido único, con prórroga y penales. Los ${qualifiers} clasificados de grupos juegan desde ${firstRound} hasta la final.${thirdPlaceNote} El marcador se lee izquierda × derecha.`)
            }
            if (season.mode === 'libertadores') {
              if (st === 'final') {
                return L(`⚖ Libertadores · ${lbl}: jogo único — a decisão. Empatou no tempo normal, vai pra prorrogação e, se persistir, pênaltis. 🏆`,
                         `⚖ Libertadores · ${lbl}: a single match — the decider. Level after 90, extra time and then penalties. 🏆`,
                         `⚖ Libertadores · ${lbl}: partido único — la definición. Si empatan en los 90, alargue y luego penales. 🏆`)
              }
              return L(`⚖ Libertadores · ${lbl}: ida e volta, sem gol qualificado — agregado empatado vai direto pros pênaltis. Os 16 melhores da fase de grupos. Placar no sentido esquerda × direita (a ida é na casa do time da direita).`,
                       `⚖ Libertadores · ${lbl}: two legs, no away-goals rule — a level aggregate goes straight to penalties. The 16 best from the group stage. Scores read left × right (the first leg is at the right-hand team's ground).`,
                       `⚖ Libertadores · ${lbl}: ida y vuelta, sin regla del gol de visitante — un global empatado va directo a penales. Los 16 mejores de la fase de grupos. El marcador se lee izquierda × derecha (la ida es en casa del equipo de la derecha).`)
            }
            if (season.mode === 'sudamericana') {
              if (st === 'final') {
                return L(`⚖ ${compName} · ${lbl}: jogo único em campo neutro. Empatou no tempo normal, vai pra prorrogação e, se persistir, pênaltis. 🏆`,
                         `⚖ ${compName} · ${lbl}: a single match at a neutral ground. Level after 90, extra time and then penalties. 🏆`,
                         `⚖ ${compName} · ${lbl}: partido único en cancha neutral. Si empatan en los 90, alargue y luego penales. 🏆`)
              }
              if (st === 'playoff') {
                return L(`⚖ ${compName} · ${lbl}: ida e volta entre os 2º e os 3º colocados dos grupos (o 2º decide em casa). Agregado empatado vai direto pros pênaltis. Os 8 vencedores enfrentam os líderes dos grupos nas oitavas. Placar no sentido esquerda × direita.`,
                         `⚖ ${compName} · ${lbl}: two legs between the group runners-up and the group thirds (the runner-up hosts the second leg). A level aggregate goes straight to penalties. The 8 winners meet the group winners in the round of 16. Scores read left × right.`,
                         `⚖ ${compName} · ${lbl}: ida y vuelta entre los 2º y los 3º de los grupos (el 2º define en casa). Un global empatado va directo a penales. Los 8 ganadores enfrentan a los líderes de grupo en octavos. El marcador se lee izquierda × derecha.`)
              }
              return L(`⚖ ${compName} · ${lbl}: ida e volta, sem gol qualificado: agregado empatado vai direto pros pênaltis. Os líderes dos grupos e os vencedores da repescagem. Placar no sentido esquerda × direita (a ida é na casa do time da direita).`,
                       `⚖ ${compName} · ${lbl}: two legs, no away-goals rule: a level aggregate goes straight to penalties. The group winners and the play-off winners. Scores read left × right (the first leg is at the right-hand team's ground).`,
                       `⚖ ${compName} · ${lbl}: ida y vuelta, sin regla del gol de visitante: un global empatado va directo a penales. Los líderes de grupo y los ganadores del repechaje. El marcador se lee izquierda × derecha (la ida es en casa del equipo de la derecha).`)
            }
            if (season.mode === 'facup') {
              return L(`⚖ FA Cup · ${lbl}: mata-mata puro, jogo único, empate nos pênaltis. Você entra na 1ª fase com os times de divisão inferior; os gigantes só pintam na 3ª fase. Final em jogo único (Wembley). Placar no sentido esquerda × direita.`,
                       `⚖ FA Cup · ${lbl}: a pure knockout, single matches, draws on penalties. You enter in Round 1 with the lower-division sides; the giants only show up in the 3rd Round. A one-off final at Wembley. Scores read left × right.`,
                       `⚖ FA Cup · ${lbl}: eliminatoria pura, partido único, empate a penales. Entras en la 1ª ronda con los equipos de división inferior; los gigantes solo aparecen en la 3ª ronda. Final a partido único (Wembley). El marcador se lee izquierda × derecha.`)
            }
            if (isCup) {
              if (st === 'final') {
                return L(`⚖ ${lbl} da Copa do Brasil: jogo único — a decisão. Empatou no tempo normal, vai pros pênaltis. 🏆`,
                         `⚖ Copa do Brasil ${lbl}: a single match — the decider. Level after 90, it goes to penalties. 🏆`,
                         `⚖ ${lbl} de la Copa do Brasil: partido único — la definición. Si empatan en los 90, se va a penales. 🏆`)
              }
              if (!singleLegStage(st, season.mode, season.regularPhase)) {
                return L(`⚖ ${lbl} da Copa do Brasil: ida e volta, semeado por força do elenco, sem gol qualificado — agregado empatado vai pros pênaltis. Placar no sentido esquerda × direita (a ida é na casa do time da direita).`,
                         `⚖ Copa do Brasil ${lbl}: two legs, seeded by squad strength, no away-goals rule — a level aggregate goes to penalties. Scores read left × right (the first leg is at the right-hand team's ground).`,
                         `⚖ ${lbl} de la Copa do Brasil: ida y vuelta, con cabezas de serie por fuerza de plantilla, sin regla del gol de visitante — un marcador global empatado se va a penales. El marcador se lee izquierda × derecha (la ida es en casa del equipo de la derecha).`)
              }
              return L(`⚖ ${lbl} da Copa do Brasil: jogo único na casa do time mais fraco, empate vai pros pênaltis. Você entra na 1ª fase; os gigantes da Série A entram em peso só na 5ª fase. Placar no sentido esquerda × direita.`,
                       `⚖ Copa do Brasil ${lbl}: a single match at the weaker side's ground, draws go to penalties. You enter in round 1; the Série A giants only pile in at the 5th phase. Scores read left × right.`,
                       `⚖ ${lbl} de la Copa do Brasil: partido único en casa del equipo más débil, los empates se van a penales. Tú entras en la 1ª fase; los gigantes de la Série A se suman en bloque hasta la 5ª fase. El marcador se lee izquierda × derecha.`)
            }
            if (seedHostsSingleLeg(season.mode, season.regularPhase)) {
              return L(`⚖ ${compName} · ${lbl}: jogo único na casa do time de melhor campanha, empate vai pros pênaltis. Placar no sentido esquerda × direita.`,
                       `⚖ ${compName} · ${lbl}: a single match at the ground of the side with the better campaign, draws go to penalties. Scores read left × right.`,
                       `⚖ ${compName} · ${lbl}: partido único en casa del equipo de mejor campaña, el empate se va a penales. El marcador se lee izquierda × derecha.`)
            }
            return L('⚖ Mata-mata: ida e volta, sem gol qualificado — se o agregado empatar, avança quem fez melhor campanha na 1ª fase. Placar no sentido esquerda × direita (a ida é na casa do time da direita).',
                     '⚖ Knockout: two legs, no away-goals rule — if the aggregate is level, the side with the better group-stage campaign goes through. Scores read left × right (the first leg is at the right-hand team\'s ground).',
                     '⚖ Eliminatoria: ida y vuelta, sin regla del gol de visitante — si el global empata, avanza quien hizo mejor campaña en la 1ª fase. El marcador se lee izquierda × derecha (la ida es en casa del equipo de la derecha).')
          })()}>
        {bracketRounds.map((r) => (
          <BracketRound key={r.stage} title={stageLabel(r.stage)}>
            {r.ties.map((t, i) => renderTie(t, i, r.stage))}
          </BracketRound>
        ))}
      </Bracket>
    )
  }

  const seasonPauseInsert = !broadcasting ? (
    <PaperInsert
      // A completed, user-started match mounts a new unit. Unrelated state changes keep this unit.
      // Never refresh this unit from time, focus, visibility, resize, or another automatic event.
      key={`season-pause-${Math.floor(season.round / 5)}`}
      slot={AD_SLOTS.seasonRoundPause}
      slotKey="seasonRoundPause"
      format="rectangle"
      size={AD_SIZES.seasonPause}
      className={`ad-season-pause${seasonPauseBelowTable ? ' ad-season-pause-below' : ''}`}
    />
  ) : null

  type SeasonStandingRow = { team: number; pts: number; w: number; d: number; l: number; gf: number; ga: number }
  const standingsHeaders = (teamHeading: ReactNode): StandingsTableCell[] => [
    { content: '#' },
    { content: teamHeading, className: 'name' },
    { content: L('P', 'Pt', 'Pts') },
    { content: L('V', 'W', 'G') },
    { content: L('E', 'D', 'E') },
    { content: L('D', 'L', 'P') },
    { content: L('SG', 'GD', 'DG') },
  ]
  const seasonStandingsRows = (
    rows: readonly SeasonStandingRow[],
    mark: (row: SeasonStandingRow, index: number) => boolean = () => false,
  ): StandingsTableRow[] => rows.map((row, index) => ({
    key: row.team,
    className: `${row.team === season.userIndex ? 'me' : ''} ${mark(row, index) ? 'g8' : ''}`,
    cells: [
      { content: index + 1 },
      { content: teamDisplayName(season.teams[row.team]), className: 'name standings-team' },
      { content: row.pts },
      { content: row.w },
      { content: row.d },
      { content: row.l },
      { content: row.gf - row.ga },
    ],
  }))
  const playerRankingRows = (rows: { name: string; team: number; v: number }[]): StandingsTableRow[] => rows.map((row, index) => ({
    key: `${row.team}-${row.name}-${index}`,
    className: row.team === season.userIndex ? 'me' : '',
    cells: [
      { content: index + 1 },
      {
        className: 'name',
        content: <>{row.name} <span className="ranking-club">({season.teams[row.team].shortName})</span></>,
      },
      { content: row.v },
    ],
  }))
  // The tables of the season `s`: the user's group, the competition box of a long season, the league
  // table (one per zone) and the Champions league phase. The side column shows them for the season
  // as it is; the Tabela segment of a match in the app shell, for the season its broadcast may tell
  // (seasonBeforeMatch). `panelKey` is the competition on view in the box of a long season.
  const renderStandings = (s: SeasonState, panelKey: SeasonCompetitionKey, pickPanel: (key: SeasonCompetitionKey) => void) => {
    const groupStandings: SeasonStandingRow[] = s.groups
      ? sortTable(s.groups.groups[s.groups.userGroup].table).map((row) => ({
          ...row,
          team: s.groups!.groups[s.groups!.userGroup].teams[row.team],
        }))
      : []
    // A zoned league phase shows one table per zone, the user's zone first.
    const zoneTables = s.zones
      ? zoneStandings(s)
        .map((rows, zone) => ({ zone, rows, mine: s.zones![zone].includes(s.userIndex) }))
        .sort((x, y) => Number(y.mine) - Number(x.mine))
      : null
    const championsTable = s.mode === 'champions'
      ? seasonCompetitionTable(s, 'continental')
      : []
    const activePanel = seasonPanelOptions.includes(panelKey) ? panelKey : 'league'
    const panelRows = s.seasonSchedule && s.mode === 'season'
      ? seasonCompetitionTable(s, activePanel)
      : []
    const panelMatches = s.seasonSchedule && s.mode === 'season'
      ? s.history.filter((m) => seasonFixtureCompetition(m.label, s.league) === activePanel)
      : []
    return (
      <>
      {/* Show the group table all through the World Cup — NOT only during the group phase — so the
          last group match doesn't make it vanish before you see your final position (and it stays
          visible alongside the knockout bracket). */}
      {s.groups && (
        <StandingsCard
          title={<>{L('Seu grupo', 'Your group', 'Tu grupo')} {String.fromCharCode(65 + s.groups.userGroup)}</>}
          headers={standingsHeaders(season.mode === 'libertadores' || season.mode === 'sudamericana' || season.mode === 'clubworldcup' || config.careerCompetition ? L('Clube', 'Club', 'Club') : L('Seleção', 'Team', 'Selección'))}
          rows={seasonStandingsRows(groupStandings, (_row, index) => index < (season.mode === 'sudamericana' ? 3 : 2))}
          note={season.mode === 'sudamericana'
            ? L('O 1º de cada grupo vai às oitavas, o 2º e o 3º disputam a repescagem.', 'Each group winner reaches the round of 16, the runner-up and the third play the knockout play-off.', 'El 1º de cada grupo va a octavos, el 2º y el 3º juegan el repechaje.')
            : season.mode === 'libertadores' || season.mode === 'clubworldcup'
            ? L('Os 2 primeiros de cada grupo avançam às oitavas de final.', 'The top 2 of each group reach the round of 16.', 'Los 2 primeros de cada grupo avanzan a los octavos de final.')
            : season.mode === 'copaamerica'
              ? L('Os 2 primeiros de cada grupo avançam às quartas de final.', 'The top 2 of each group reach the quarter-finals.', 'Los 2 primeros de cada grupo avanzan a los cuartos de final.')
            : season.mode === 'euro'
              ? L('Os 2 primeiros de cada grupo (+ os 4 melhores 3os) avançam às oitavas.', 'The top 2 of each group (+ the 4 best third-placed teams) reach the round of 16.', 'Los 2 primeros de cada grupo (+ los 4 mejores terceros) avanzan a octavos.')
              : L('Os 2 primeiros de cada grupo (+ os 8 melhores 3os) avançam ao mata-mata.', 'The top 2 of each group (+ the 8 best 3rd-placed) reach the knockout.', 'Los 2 primeros de cada grupo (+ los 8 mejores 3os) avanzan a la eliminatoria.')}
        />
      )}
      {season.mode === 'season' && (
      <aside className="table-box season-competition-box">
        <details className="competition-picker">
          <summary>{seasonCompetitionName(season.league, activePanel)}</summary>
          <div className="competition-menu">
            {seasonPanelOptions.map((key) => (
              <button
                key={key}
                type="button"
                className={key === activePanel ? 'active' : ''}
                onClick={(e) => {
                  pickPanel(key)
                  e.currentTarget.closest('details')?.removeAttribute('open')
                }}
              >
                {seasonCompetitionName(season.league, key)}
              </button>
            ))}
          </div>
        </details>
        {panelRows.length > 0 ? (
          <>
            <StandingsTable
              headers={standingsHeaders(activePanel === 'worldCup' ? L('Seleção', 'Team', 'Selección') : L('Clube', 'Club', 'Club'))}
              rows={seasonStandingsRows(panelRows, (_row, index) =>
                activePanel === 'league'
                  ? index === 0
                  : activePanel === 'continental' && season.league === 'english'
                    ? index < 8
                    : activePanel === 'worldCup' || activePanel === 'continental'
                      ? index < 2
                      : false)}
            />
            <p className="bracket-note">
              {activePanel === 'continental' && season.league === 'english'
                ? L('Top 8 vai direto às oitavas; 9º a 24º joga play-off; 25º a 36º cai fora.',
                    'Top 8 go straight to the round of 16; 9th to 24th play the play-off; 25th to 36th are out.',
                    'Top 8 va directo a octavos; 9º a 24º juega play-off; 25º a 36º queda fuera.')
                : activePanel === 'worldCup' || (activePanel === 'continental' && season.league !== 'english')
                  ? L('Os 2 primeiros do grupo avançam.', 'The top 2 in the group advance.', 'Los 2 primeros del grupo avanzan.')
                  : activePanel === 'league'
                    ? L('Classificação de pontos corridos da temporada.', 'Season league table.', 'Clasificación de liga de la temporada.')
                    : L('Copa em mata-mata: acompanhe os jogos abaixo.', 'Knockout cup: follow the matches below.', 'Copa eliminatoria: sigue los partidos abajo.')}
            </p>
          </>
        ) : panelMatches.length > 0 ? (
          <div className="competition-results">
            {panelMatches.map((m, i) => {
              return (
                <div key={`${m.label}-${i}`}>
                  <MatchResultMark match={m} /> {displayFixtureLabel(m.label)}: {formatMatch(m, season.teams, teamName)}
                </div>
              )
            })}
          </div>
        ) : (
          <p className="competition-empty">{L('Ainda sem jogos nessa competição.', 'No matches in this competition yet.', 'Aún no hay partidos en esta competición.')}</p>
        )}
      </aside>
      )}
      {!isCup && !s.groups && !s.seasonSchedule && (zoneTables
        ? zoneTables.map(({ zone, rows }) => (
          <StandingsCard
            key={zone}
            title={`${L('Zona', 'Zone', 'Zona')} ${String.fromCharCode(65 + zone)}`}
            headers={standingsHeaders(L('Clube', 'Club', 'Club'))}
            rows={seasonStandingsRows(rows, (_row, index) => index < qualificationPlaces)}
          />
        ))
        : (
          <StandingsCard
            title={L('Classificação', 'Table', 'Tabla')}
            headers={standingsHeaders(L('Clube', 'Club', 'Club'))}
            rows={seasonStandingsRows(sortTable(s.table), (_row, index) => index < qualificationPlaces)}
          />
        ))}
      {championsTable.length > 0 && (
        <StandingsCard
          title={L('Champions · fase de liga', 'Champions · league phase', 'Champions · fase de liga')}
          headers={standingsHeaders(L('Clube', 'Club', 'Club'))}
          rows={seasonStandingsRows(championsTable, (_row, index) => index < 8)}
          note={L('Top 8 vai direto às oitavas; 9º a 24º joga o play-off; 25º a 36º cai fora.',
            'Top 8 go straight to the round of 16; 9th to 24th play the play-off; 25th to 36th are out.',
            'Top 8 va directo a octavos; 9º a 24º juega play-off; 25º a 36º queda fuera.')}
        />
      )}
      </>
    )
  }

  // The player rankings of the season `s`: each one is its own card.
  const renderRankings = (s: SeasonState) => {
    const scorers = buildRanking(s.goals)
    const assisters = buildRanking(s.assists)
    return (
      <>
      {scorers.length > 0 && (
        <StandingsCard
          title={L('Artilharia', 'Top scorers', 'Goleadores')}
          rows={playerRankingRows(scorers)}
        />
      )}

      {assisters.length > 0 && (
        <StandingsCard
          title={L('Garçons (assist.)', 'Assists', 'Asistencias')}
          rows={playerRankingRows(assisters)}
        />
      )}
      </>
    )
  }

  // ───────── broadcast ─────────
  const renderSeasonBroadcast = (
    events: GoalEvent[],
    incidents: MatchIncident[] | undefined,
    clock: number,
    opponent: number,
    home: boolean,
    label: string,
    et?: { us: number; them: number },
    shootout?: { side: 'us' | 'them'; taker: string; scored: boolean }[],
    kicksShown = 0,
    presentation: MatchMinutePresentation | null = null,
    options: {
      halftime?: boolean
      sentOff?: number
      /** The site: what the frame shows under the commentary (controls, pause panel, dialogs). */
      footer?: ReactNode
      /** The app shell: the controls of the bottom bar, the two other segments, and the sheets. */
      bar?: ReactNode
      table?: () => ReactNode
      lineup?: () => ReactNode
      sheets?: ReactNode
      /** Beside the side rail: the formation, next to the title of the line-up panel. */
      lineupNote?: ReactNode
      /** Beside the side rail: the line-up is the first panel of the side column (manager mode). */
      lineupFirst?: boolean
      /** The app shell of a phone (manager mode): the table also follows the plays, under the
          match, where the page of the site had it while the match was on. */
      tableUnderPlays?: boolean
    } = {},
  ) => {
    const pendingCalls = presentation ? (incidents ?? []).filter((n) => n.minute === presentation.minute && isPenaltyCallIncident(n)) : []
    const presentedCalls = pendingCalls.slice(0, Math.min(pendingCalls.length, presentation?.shown ?? 0))
    const afterCalls = Math.max(0, (presentation?.shown ?? 0) - pendingCalls.length)
    const pendingGoals = presentation ? events.filter((event) => event.minute === presentation.minute) : []
    const presentedGoals = pendingGoals.slice(0, Math.min(pendingGoals.length, afterCalls))
    const afterGoals = Math.max(0, afterCalls - pendingGoals.length)
    const pendingMissed = presentation ? (incidents ?? []).filter((n) => n.minute === presentation.minute && isPenaltyMissIncident(n)) : []
    const presentedMissed = pendingMissed.slice(0, Math.min(pendingMissed.length, afterGoals))
    const afterMissed = Math.max(0, afterGoals - pendingMissed.length)
    const pendingFouls = presentation ? (incidents ?? []).filter((n) => n.minute === presentation.minute && isCardFoulIncident(n)) : []
    const presentedFouls = pendingFouls.slice(0, afterMissed)
    const boundaryMinute = presentation?.minute
    const periodEnd: PeriodEndRequest | null = liveMatch && presentation && (boundaryMinute === 45 || boundaryMinute === 90) &&
      presentation.shown === pendingCalls.length + pendingGoals.length + pendingMissed.length + pendingFouls.length
      ? {
          minute: boundaryMinute,
          index: presentation.shown,
          addedMinutes: Math.min(5, (boundaryMinute === 45 ? 1 : 2) +
            events.filter((event) => event.minute > boundaryMinute - 45 && event.minute <= boundaryMinute).length +
            Math.floor((incidents ?? []).filter((incident) => incident.minute > boundaryMinute - 45 && incident.minute <= boundaryMinute).length / 2)),
        }
      : null
    const visibleGoals = [...events.filter((event) => event.minute <= clock), ...presentedGoals]
    const displayClock = (periodEnd || presentedCalls.length > 0 || presentedGoals.length > 0 || presentedMissed.length > 0 || presentedFouls.length > 0) && presentation
      ? presentation.minute
      : clock
    const feedGoals = visibleGoals.filter((e) => !e.penalty)
    const visibleIncidents = (incidents ?? []).filter((n) => n.minute > 0 && (n.minute <= clock ||
      presentedCalls.includes(n) ||
      presentedMissed.includes(n) ||
      presentedFouls.includes(n) ||
      (n.icon === '⚽' && presentedGoals.some((goal) => goal.penalty && goal.minute === n.minute && goal.team === n.team))))
    const seasonWorldCupMatch = season.mode === 'season' && seasonFixtureCompetition(label, season.league) === 'worldCup'
    const userDisplayName = seasonWorldCupMatch ? (season.worldCupTeam?.name ?? teamName) : teamName
    const neutralVenue = neutralByLabel(label)
    const feed = [
      ...feedGoals.map((e, index) => ({
        key: `g-${e.minute}-${e.team}-${index}`,
        minute: e.minute,
        className: e.team === 'user' ? 'ours' : 'theirs',
        content: broadcastGoalText({
          ours: e.team === 'user',
          scorer: e.scorer,
          ownGoal: e.ownGoal,
          assist: e.assist,
        }),
      })),
      ...visibleIncidents.map((n, index) => ({
        key: `i-${n.minute}-${index}`,
        minute: n.minute,
        className: 'incident',
        content: `${n.icon} ${noticeDisplayText(n.text)}`,
      })),
    ].sort((a, b) => a.minute - b.minute)
    const gu = visibleGoals.filter((e) => e.team === 'user').length
    const go = visibleGoals.filter((e) => e.team === 'opp').length
    const matchEnd = et ? 120 : 90 // a knockout drawn at 90' plays 30 minutes of extra time
    const [leftSide, rightSide] = fixtureScorelineSides(
      userDisplayName,
      teamDisplayName(season.teams[opponent]),
      home,
      gu,
      go,
      neutralVenue,
    )
    const sceneHome = home || neutralVenue
    const [sceneLeft, sceneRight] = sceneHome === home ? [leftSide, rightSide] : [rightSide, leftSide]
    const city = cityByLabel(label, opponent)
    const shootoutPresentation = shootout && clock >= matchEnd && (() => {
          const shown = shootout.slice(0, kicksShown)
          const usK = shown.filter((k) => k.side === 'us')
          const themK = shown.filter((k) => k.side === 'them')
          const usG = usK.filter((k) => k.scored).length
          const themG = themK.filter((k) => k.scored).length
          const done = kicksShown >= shootout.length
          const last = kicksShown > 0 ? shootout[kicksShown - 1] : null
          return <BroadcastShootout
            ours={{ name: userDisplayName, kicks: usK, score: usG }}
            theirs={{ name: teamDisplayName(season.teams[opponent]), kicks: themK, score: themG }}
            call={!done && last ? {
              className: last.side === 'us' ? 'ours' : 'theirs',
              content: <>{last.taker} — {last.scored ? L('GOL! ⚽', 'SCORES! ⚽', '¡GOL! ⚽') : L('PERDEU! 🧤', 'MISSES! 🧤', '¡FALLA! 🧤')}</>,
            } : undefined}
            banner={done ? {
              className: usG > themG ? 'ours' : 'theirs',
              score: `${usG}–${themG}`,
              content: usG > themG
                ? L('VOCÊ AVANÇOU!', 'YOU GO THROUGH!', '¡AVANZAS!')
                : L('ELIMINADO NOS PÊNALTIS.', 'OUT ON PENALTIES.', 'ELIMINADO EN LOS PENALES.'),
            } : undefined}
          />
        })()
    // In the app shell the two notes after the clock sit on the dark band of the scoreboard: they
    // take a colour that reads on it (SeasonShell.css) in place of the red of the site.
    const clockNote = shell ? { className: 'mono match-board-alert' } : { className: 'mono', style: { color: 'var(--red)' } }
    const pitchReady = pitchStatus !== null && pitchStatus.matchKey === matchKey
    const addedTimeLabel = pitchReady && pitchClock && pitchClock.matchKey === matchKey &&
      (pitchClock.minute !== 45 || !liveMatch?.halftimeDone) &&
      displayClock >= pitchClock.minute - 1 && displayClock <= pitchClock.minute ? pitchClock.label : null
    const sceneClockLabel = addedTimeLabel ?? `${Math.min(matchEnd, displayClock)}′`
    const board = {
      label: displayFixtureLabel(label),
      progress: displayClock / matchEnd,
      labelSuffix: city ? <> · 📍 {city}</> : null,
      clock: options.halftime ? L('INTERVALO', 'HALF-TIME', 'MEDIO TIEMPO')
        : periodEnd && !pitchReady && !addedTimeLabel ? `${periodEnd.minute}′ +${periodEnd.addedMinutes}` : sceneClockLabel,
      afterClock: <>
        {displayClock > 90 && <span {...clockNote}> · {L('PRORROGAÇÃO', 'EXTRA TIME', 'PRÓRROGA')}</span>}
        {!!options.sentOff && (
          <span {...clockNote}>
            {' '}· {L(`jogando com ${11 - options.sentOff}`, `playing with ${11 - options.sentOff}`, `jugando con ${11 - options.sentOff}`)}
          </span>
        )}
      </>,
      left: pitchReady ? sceneLeft : leftSide,
      right: pitchReady ? sceneRight : rightSide,
    }
    const presCall = presentation ? pendingCalls[presentation.shown] : undefined
    const presGoal = presentation && !presCall ? pendingGoals[presentation.shown - pendingCalls.length] : undefined
    const presMissed = presentation && !presCall && !presGoal
      ? pendingMissed[presentation.shown - pendingCalls.length - pendingGoals.length]
      : undefined
    const presFoul = presentation && !presCall && !presGoal && !presMissed
      ? pendingFouls[presentation.shown - pendingCalls.length - pendingGoals.length - pendingMissed.length]
      : undefined

    const lookaheadCall = !presentation
      ? (incidents ?? []).find((n) => n.minute > clock && n.minute <= clock + 3 && isPenaltyCallIncident(n))
      : undefined
    const lookaheadGoal = !presentation
      ? events.find((event) => event.minute > clock && event.minute <= clock + 4)
      : undefined
    const lookaheadMissed = !presentation && !lookaheadGoal
      ? (incidents ?? []).find((n) => n.minute > clock && n.minute <= clock + 3 && isPenaltyMissIncident(n))
      : undefined
    const lookaheadFoul = !presentation && !lookaheadGoal && !lookaheadMissed && !lookaheadCall
      ? (incidents ?? []).find((n) => n.minute > clock && n.minute <= clock + 3 && isCardFoulIncident(n))
      : undefined

    const upcomingGoal = presentation ? presGoal : lookaheadGoal
    const upcomingGoalIndex = upcomingGoal
      ? presentation
        ? presentation.shown
        : (incidents ?? []).filter((n) => n.minute === upcomingGoal.minute && isPenaltyCallIncident(n)).length +
          events.filter((event) => event.minute === upcomingGoal.minute).indexOf(upcomingGoal)
      : 0
    const upcomingPenalty = presentation ? (presCall ?? presMissed) : (lookaheadCall ?? lookaheadMissed)
    const upcomingPenaltyIndex = upcomingPenalty
      ? presentation
        ? presentation.shown
        : isPenaltyCallIncident(upcomingPenalty)
          ? (incidents ?? []).filter((n) => n.minute === upcomingPenalty.minute && isPenaltyCallIncident(n)).indexOf(upcomingPenalty)
          : (incidents ?? []).filter((n) => n.minute === upcomingPenalty.minute && isPenaltyCallIncident(n)).length +
            events.filter((event) => event.minute === upcomingPenalty.minute).length +
            (incidents ?? []).filter((n) => n.minute === upcomingPenalty.minute && isPenaltyMissIncident(n)).indexOf(upcomingPenalty)
      : 0
    const upcomingFoul = presentation ? presFoul : lookaheadFoul
    const upcomingFoulIndex = upcomingFoul
      ? presentation
        ? presentation.shown
        : (incidents ?? []).filter((n) => n.minute === upcomingFoul.minute && (isPenaltyCallIncident(n) || isPenaltyMissIncident(n))).length +
          events.filter((event) => event.minute === upcomingFoul.minute).length +
          (incidents ?? []).filter((n) => n.minute === upcomingFoul.minute && isCardFoulIncident(n)).indexOf(upcomingFoul)
      : 0
    const nextPenalty = upcomingPenalty
      ? toSim3DPenalty(upcomingPenalty, upcomingPenaltyIndex, presentation !== null)
      : null
    // Only a club match of a manager is played by his current line-up.
    const lineupRoster = seasonWorldCupMatch ? undefined : manager?.roster
    const nextFoul = upcomingFoul
      ? toSim3DFoul(
          upcomingFoul,
          upcomingFoulIndex,
          presentation !== null,
          lineup,
          lineupRoster,
          watchedXI(season, label),
        )
      : null
    const halftimeKickoffPending = Boolean(liveMatch && !liveMatch.halftimeDone && clock >= 45)
    const userKitTeam = (seasonWorldCupMatch ? season.worldCupTeam : null) ?? season.teams[season.userIndex]
    const opponentKitTeam = season.teams[opponent]
    const pitchViewer = pitchEnabled && matchKey !== null && pitchTimedOut !== matchKey ? (
      <MatchPitchMode key={matchKey} mode={pitchMode}>{onUnavailable => (
        <LazyMatchPitchViewer
          matchKey={matchKey}
          onUnavailable={onUnavailable}
          onStatusChange={handlePitchStatus}
          nextGoal={upcomingGoal ? { event: upcomingGoal, index: upcomingGoalIndex, ready: presentation !== null } : null}
          nextFoul={nextFoul}
          nextPenalty={nextPenalty}
          periodEnd={periodEnd}
          events={events}
          incidents={incidents}
          onPenaltyCalled={(call) => { pitchPenaltyCallsRef.current.add(call) }}
          onPeriodEnd={(period) => { if (presentation) presentation.showNext(period.index) }}
          onAddedTimeChange={(minute, label) => setPitchClock({ matchKey, minute, label })}
          onGoal={(goal) => { if (presentation && goal.event === upcomingGoal) presentation.showNext(goal.index) }}
          onFoul={(foul) => { if (presentation && foul.incident === upcomingFoul) presentation.showNext(foul.index) }}
          onPenalty={(penalty) => { if (presentation && penalty.incident === upcomingPenalty) presentation.showNext(penalty.index) }}
          canReplay={!halftimeKickoffPending && !liveMatch?.secondHalfKickoffPending && presentation === null && !shootoutPresentation}
          clock={displayClock}
          clockLabel={sceneClockLabel}
          matchEnd={matchEnd}
          halftime={halftimeKickoffPending}
          secondHalf={liveMatch?.halftimeDone ?? clock > 45}
          onSecondHalfKickoff={() => setLiveMatch((match) => match?.secondHalfKickoffPending
            ? { ...match, secondHalfKickoffPending: false }
            : match)}
          home={sceneHome}
          kits={soloMatchKits(
            userKitTeam.colors,
            opponentKitTeam.colors,
            home,
            kitAccount && clubKitProfile?.account === kitAccount && clubKitProfile.matchKey === matchKey ? { patron: true, identity: clubKitProfile.identity } : null,
            { user: userKitTeam.id, opponent: opponentKitTeam.id },
          )}
          leftName={sceneLeft.name}
          rightName={sceneRight.name}
          leftGoals={sceneLeft.goals}
          rightGoals={sceneRight.goals}
          onScreen={pitchOnScreen}
          paused={Boolean(live?.paused || liveMatch?.paused || options.halftime)}
          speed={speed === 'normal' ? 'normal' : 'fast'}
          seed={(config.seed ?? 1) + season.history.length * 31 + opponent}
          formationId={(seasonWorldCupMatch ? watchedFormation(season, label) : null)?.id ?? formation.id}
          style={manager?.style ?? config.style}
          userPlayerNames={lineupRoster
            ? lineup.map((idx) => idx === null ? undefined : lineupRoster[idx]?.name)
            : watchedXI(season, label).map((entry) => entry.name)}
        />
      )}</MatchPitchMode>
    ) : null
    const commentary = (
      <BroadcastCommentary
        // Beside the side rail the plays grow with the page, the latest one on top.
        events={rail ? [...feed].reverse() : feed}
        emptyText={L('bola rolando…', 'kick-off…', 'rueda el balón…')}
      />
    )
    if (rail) {
      // The match beside the side rail of a desktop: two columns, and the three segments of a phone
      // as three panels on view at once. The scoreboard, the controls right under it (the bottom bar
      // of a phone, here a card in the flow of the page) and the plays; beside them the table and
      // the line-up. A manager acts on the line-up, so it comes first in his side column.
      const [playsTitle, tableTitle, lineupTitle] = matchSegments().map((segment) => segment.label)
      const tablePanel = (
        <section key="table" id="match-panel-table" className="match-panel match-table" aria-labelledby="match-title-table">
          <div className="match-panel-head"><h2 id="match-title-table">{tableTitle}</h2></div>
          {options.table?.()}
        </section>
      )
      const lineupPanel = (
        <section key="lineup" id="match-panel-lineup" className="match-panel match-lineup" aria-labelledby="match-title-lineup">
          <div className="match-panel-head">
            <h2 id="match-title-lineup">{lineupTitle}</h2>
            {options.lineupNote != null && <span>{options.lineupNote}</span>}
          </div>
          {options.lineup?.()}
        </section>
      )
      return (
        <div className="match-shell match-cols">
          <div className="match-cols-main">
            <div className="broadcast-edition match-board">
              <BroadcastScoreboard {...board} />
            </div>
            <AppBottomBar className="match-bottombar" ariaLabel={L('Controles da partida', 'Match controls', 'Controles del partido')}>
              {options.bar}
            </AppBottomBar>
            <section id="match-panel-plays" className="match-panel match-plays" aria-labelledby="match-title-plays">
              <div className="match-panel-head">
                <h2 id="match-title-plays">{playsTitle}</h2>
                <span>{L('mais recente em cima', 'latest on top', 'lo más reciente arriba')}</span>
              </div>
              <div className="broadcast-edition match-feed">
                {pitchViewer}
                {shootoutPresentation}
                {commentary}
              </div>
            </section>
          </div>
          <aside className="match-cols-aside">
            {options.lineupFirst ? [lineupPanel, tablePanel] : [tablePanel, lineupPanel]}
          </aside>
          {options.sheets}
        </div>
      )
    }
    if (shell) {
      // The match in the app shell: the scoreboard and the segments fixed under the app header, the
      // commentary, the table and the line-up as segments, and the controls in the bottom bar. In
      // manager mode the table also follows the plays, under the screen of the match (as on the
      // page of the site), so the commentary keeps the first screen.
      const [, tableTitle] = matchSegments().map((segment) => segment.label)
      return (
        <>
        <div className="match-shell">
          <div className="match-top">
            <div className="broadcast-edition match-board">
              <BroadcastScoreboard {...board} />
            </div>
            <AppSegments
              className="match-segments"
              segments={matchSegments()}
              value={matchSegment}
              onChange={showMatchSegment}
              ariaLabel={L('Partida', 'Match', 'Partido')}
              idPrefix="match"
            />
          </div>
          <div className="match-seg-panel broadcast-edition match-feed" {...appSegmentPanel('match', 'plays')} hidden={matchSegment !== 'plays'}>
            {pitchViewer}
            {shootoutPresentation}
            {commentary}
          </div>
          <div className="match-seg-panel match-table" {...appSegmentPanel('match', 'table')} hidden={matchSegment !== 'table'}>
            {matchSegment === 'table' && options.table?.()}
          </div>
          <div className="match-seg-panel match-lineup" {...appSegmentPanel('match', 'lineup')} hidden={matchSegment !== 'lineup'}>
            {matchSegment === 'lineup' && options.lineup?.()}
          </div>
          {options.sheets}
          <AppBottomBar className="match-bottombar" ariaLabel={L('Controles da partida', 'Match controls', 'Controles del partido')}>
            {options.bar}
          </AppBottomBar>
        </div>
        {options.tableUnderPlays && matchSegment === 'plays' && (
          <AppSection title={tableTitle} titleId="match-table-under-title" className="match-table-under">
            <div className="match-table">{options.table?.()}</div>
          </AppSection>
        )}
        </>
      )
    }
    return (
      <BroadcastFrame {...board}>
        {pitchViewer}
        {shootoutPresentation}
        {commentary}
        {options.footer}
      </BroadcastFrame>
    )
  }

  // What the Tabela segment of a match in the app shell shows: the tables, the bracket and the
  // rankings the side column and the page show between rounds, for the season `s`.
  const renderMatchTable = (s: SeasonState, label: string) => {
    const matchPanel = seasonFixtureCompetition(label, s.league)
    const panelKey = matchKey !== null && matchPanelPick?.match === matchKey ? matchPanelPick.key : matchPanel
    const empty = !s.groups && !s.playoffs && s.mode !== 'season' && s.mode !== 'champions' && (isCup || !!s.seasonSchedule)
    return (
      <>
        {renderStandings(s, panelKey, (key) => { if (matchKey !== null) setMatchPanelPick({ match: matchKey, key }) })}
        {renderBracket(s)}
        {empty && <p className="competition-empty">{L('Ainda sem tabela nesta fase.', 'No table at this stage yet.', 'Aún no hay tabla en esta fase.')}</p>}
        {renderRankings(s)}
      </>
    )
  }

  // A picture of the XI on the pitch map, for the Escalação segment of a match the player only
  // watches (chairman mode, and the World Cup matches of a long season).
  const watchedXI = (s: SeasonState, label: string) => {
    const worldCup = s.mode === 'season' && seasonFixtureCompetition(label, s.league) === 'worldCup'
    if (!worldCup || !s.worldCupXI) return shownClubXI(s)
    return s.worldCupDrafted ? inDraftedSlots(s.worldCupXI, s.worldCupDrafted.map((name) => ({ name }))) : s.worldCupXI
  }
  const watchedFormation = (s: SeasonState, label: string) => formationOfXI(watchedXI(s, label))
  const renderWatchedLineup = (s: SeasonState, label: string) => {
    const xi = watchedXI(s, label)
    const xiFormation = formationOfXI(xi)
    const streak = (name: string) => (formBonus(s, name) >= 1 ? ' 🔥' : formBonus(s, name) <= -1 ? ' 🧊' : '')
    if (!xiFormation) {
      return (
        <div className="locker-grid">
          {xi.map((entry, index) => (
            <div key={index} className="slot-row">
              <span className="slot-pos">{posLabel(entry.pos)}</span>
              <span className="slot-name">{entry.name}{streak(entry.name)}</span>
              {!encyclopedia && <span className="slot-rating">{entry.overall}</span>}
            </div>
          ))}
        </div>
      )
    }
    return (
      <div className="pitch-panel match-pitch">
        <PitchMap
          formation={xiFormation}
          ariaLabel={L('Escalação', 'Line-up', 'Alineación')}
          slots={xi.map((entry, index): PitchMapSlot => ({
            label: slotLabel(xiFormation.slots[index]),
            name: entry.name,
            mark: encyclopedia ? posLabel(entry.pos) : entry.overall,
            note: streak(entry.name),
          }))}
        />
      </div>
    )
  }

  const fanBroadcast = live && (
    <MatchBroadcastTicker
      resetKey={`fan-${season.id}-${season.history.length}-${live.match.label}`}
      initialClock={live.clock}
      initialKicksShown={live.kicksShown}
      paused={live.paused || pitchReplaying}
      speed={speed}
      matchEnd={live.match.et ? 120 : 90}
      shootout={live.match.shootout}
      finishWithoutShootout
      holdMsAtMinute={(minute) => {
        const matchEnd = live.match.et ? 120 : 90
        if (minute === 90 || minute === matchEnd) return 900
        return incidentAtMinute(live.match.events, live.match.incidents, minute)?.holdMs ?? 0
      }}
      onPresentationTimeout={fallBackAfterStall}
      presentationCountAtMinute={presentationCountAtMinute}
      onPresentation={announcePresentedGoal}
      onMinute={(minute, presented) => {
        const matchEnd = live.match.et ? 120 : 90
        const whistleTakesPriority = minute === 90 || minute === matchEnd
        if (whistleTakesPriority) playFullTimeWhistle()
        announceMinute(live.match.events, live.match.incidents, minute, presented, whistleTakesPriority)
      }}
      onShootoutKick={(kick) => (kick.scored ? playGoalRoar : playConcededGroan)()}
      onFinish={() => setLive(null)}
      onProgress={(progress) => { fanBroadcastProgressRef.current = progress }}
    >
      {(progress, presentation) => {
        // The controls of the broadcast: under the commentary on the site, in the bottom bar in the
        // app shell. Beside the side rail the bar is a row under the scoreboard: the actions first,
        // then the speed and the sound, at its right end.
        const controls = live.paused ? (
          <>
            <button className="btn mini green" onClick={resumeFanBroadcast}>
              ▶ {L('Retomar', 'Resume', 'Reanudar')}
            </button>
            {speedChips}
          </>
        ) : progress.complete ? (
          <button className="btn mini green" onClick={skipMatch}>
            {L('Continuar', 'Continue', 'Continuar')} →
          </button>
        ) : (
          <>
            <button className="btn mini" onClick={() => pauseFanBroadcast(progress)} disabled={!!presentation?.shown}>
              ⏸ {L('Pausar', 'Pause', 'Pausar')}
            </button>
            {!rail && speedChips}
            <button className="btn mini" onClick={skipMatch}>
              ⏭ {L('Pular pro fim', 'Skip to the end', 'Saltar al final')}
            </button>
            {rail && speedChips}
          </>
        )
        // Until the final whistle is on screen the other segments tell nothing of this match.
        const shown = seasonBeforeMatch && !progress.complete ? seasonBeforeMatch : season
        return renderSeasonBroadcast(
          live.match.events,
          live.match.incidents,
          progress.clock,
          live.match.opponent,
          live.match.home,
          live.match.label,
          live.match.et,
          live.match.shootout,
          progress.kicksShown,
          presentation,
          shell
            ? {
                bar: controls,
                table: () => renderMatchTable(shown, live.match.label),
                lineup: () => renderWatchedLineup(shown, live.match.label),
                lineupNote: watchedFormation(shown, live.match.label)?.id,
              }
            : { footer: <div className="season-actions" style={{ margin: '10px 0 0' }}>{controls}</div> },
        )
      }}
    </MatchBroadcastTicker>
  )

  // One slot of the manager's line-up while a match is on: who holds it, how tired he is by `clock`
  // and what he is worth there. The rows of the pause panel and the pitch map both read it.
  const liveSlot = (match: LiveMatchState, roster: RosterPlayer[], si: number, clock: number) => {
    const slot = formation.slots[si]
    const idx = lineup[si]
    const p = idx !== null && idx !== undefined ? roster[idx] : null
    const isMustSub = match.mustSub === si
    const fat = p ? projectedFatigue(p, clock - (match.entryMinutes[idx!] ?? 0)) : 0
    const bonus = p ? formBonus(season, p.name) : 0
    return {
      slot,
      p,
      isMustSub,
      fat,
      arrested: isMustSub && !!p && p.suspendedGames >= 99,
      streak: bonus >= 1 ? ' 🔥' : bonus <= -1 ? ' 🧊' : '',
      tired: fat >= 70 && !isMustSub ? ' 💤' : '',
      rating: p ? Math.max(20, ratingInSlotWith(p, slot.pos, fat) + bonus) : 0,
    }
  }

  const openSubstitute = (slot: number | null) => {
    pauseSwap.cancel()
    setSubSlotOpen(slot)
  }

  // The line-up as a list of slot rows, with the energy and the rating of each player. `drag`: the
  // rows of the pause panel on the site, which take the swap gesture and open the substitute dialog
  // on a click. `tap`: the same rows under the pitch map of the app shell, where the map takes the
  // gesture. `static`: the list while the ball is rolling, when nothing can be changed.
  const renderLiveRows = (match: LiveMatchState, roster: RosterPlayer[], clock: number, mode: 'drag' | 'tap' | 'static') => (
    <div className="locker-grid" ref={mode === 'drag' ? pauseSwap.containerRef : undefined}>
      {formation.slots.map((_, si) => {
        const { slot, p, isMustSub, fat, arrested, streak, tired, rating } = liveSlot(match, roster, si, clock)
        const body = (
          <>
            <span className="slot-pos">{slotLabel(slot)}</span>
            {p ? (
              <>
                <span className="slot-name">
                  {isMustSub ? (arrested ? '🚔 ' : '🚑 ') : ''}
                  {p.name}
                  {streak}
                  {tired}
                </span>
                <EnergyBadge fatigue={fat} />
                {!encyclopedia && (
                  <span className="slot-rating">
                    {rating}
                  </span>
                )}
              </>
            ) : (
              <span className="slot-name empty">{L('— buraco no time —', '— hole in the team —', '— hueco en el equipo —')}</span>
            )}
          </>
        )
        if (mode === 'static') return <div key={si} className="slot-row">{body}</div>
        const swapProps = mode === 'drag' ? pauseSwap.slotProps(si) : null
        return (
          <button
            key={si}
            className={`slot-row slot-btn ${isMustSub ? 'slot-alert' : ''}${swapProps ? ` ${swapProps.className}` : ''}`}
            data-swap-slot={swapProps?.['data-swap-slot']}
            onClick={() => openSubstitute(si)}
            title={L('Substituir ou remanejar', 'Substitute or reshuffle', 'Sustituir o reacomodar')}
          >
            {body}
          </button>
        )
      })}
    </div>
  )

  // The same line-up on the pitch map: the rating in the marker (the position when ratings are
  // hidden), and the slot of a player who must leave marked for the manager.
  const livePitchSlots = (match: LiveMatchState, roster: RosterPlayer[], clock: number): PitchMapSlot[] =>
    formation.slots.map((_, si) => {
      const { slot, p, isMustSub, arrested, streak, tired, rating } = liveSlot(match, roster, si, clock)
      if (!p) return { label: slotLabel(slot) }
      return {
        label: slotLabel(slot),
        name: p.name,
        mark: encyclopedia ? posLabel(slot.pos) : rating,
        note: `${isMustSub ? (arrested ? ' 🚔' : ' 🚑') : ''}${streak}${tired}`,
        alert: isMustSub,
      }
    })

  const managerBroadcast = liveMatch && manager && (
    <MatchBroadcastTicker
      resetKey={`manager-${season.id}-${season.history.length}-${liveMatch.pending.label}`}
      initialClock={liveMatch.clock}
      paused={liveMatch.paused || pitchReplaying || (Boolean(liveMatch.secondHalfKickoffPending) &&
        pitchOnScreen && pitchStatus !== null && pitchStatus.matchKey === matchKey)}
      speed={speed}
      matchEnd={90}
      holdMsAtMinute={(minute) => incidentAtMinute(liveMatch.events, liveMatch.incidents, minute)?.holdMs ?? 0}
      onPresentationTimeout={fallBackAfterStall}
      presentationCountAtMinute={presentationCountAtMinute}
      onPresentation={announcePresentedGoal}
      onMinute={(minute, presented) => {
        const whistleTakesPriority = handleManagerMinute(minute) === true
        announceMinute(liveMatch.events, liveMatch.incidents, minute, presented, whistleTakesPriority)
      }}
      onProgress={(progress) => { managerBroadcastProgressRef.current = progress }}
    >
      {(progress, presentation) => {
        // The controls: under the commentary on the site, in the bottom bar in the app shell.
        const runningControls = (
          <>
            <button className="btn mini" onClick={() => pause(progress.clock)} disabled={!!presentation?.shown}>
              ⏸ {L('Intervalo técnico', 'Take a break', 'Pausa táctica')}
            </button>
            {!rail && speedChips}
            <button className="btn mini" onClick={skipMatch}>
              ⏭ {L('Pular pro fim', 'Skip to the end', 'Saltar al final')}
            </button>
            {rail && speedChips}
          </>
        )
        const pausedControls = (
          <>
            <button className="btn mini green" onClick={resume} disabled={liveMatch.mustSub !== null}>
              ▶ {L('Bola rolando', 'Play on', 'Que ruede el balón')}
            </button>
            {liveMatch.mustSub !== null && (
              <>
                <button className="btn mini" onClick={() => openSubstitute(liveMatch.mustSub)}>
                  🚑 {L('Escolher substituto', 'Pick a substitute', 'Elegir suplente')}
                </button>
                <button className="btn mini red" onClick={playShortHanded}>
                  {L('Tocar com um a menos', 'Play a man down', 'Jugar con uno menos')}
                </button>
              </>
            )}
          </>
        )
        // The pause panel: its heading, its warnings and the formations. The site puts the slot rows
        // and the controls under them; the app shell, the pitch map (the Escalação segment).
        const pauseHeading = (
          <h4 className="display" style={{ fontSize: 18 }}>
            {atHalftime ? L('🥤 INTERVALO — vestiário aberto', '🥤 HALF-TIME — dressing room open', '🥤 MEDIO TIEMPO — vestidor abierto') : L('⏸ Jogo parado', '⏸ Game paused', '⏸ Juego detenido')} ·{' '}
            {L(`${liveMatch.subsLeft} substituiç${liveMatch.subsLeft === 1 ? 'ão' : 'ões'} restante${liveMatch.subsLeft === 1 ? '' : 's'}`,
               `${liveMatch.subsLeft} sub${liveMatch.subsLeft === 1 ? '' : 's'} left`,
               `${liveMatch.subsLeft} cambio${liveMatch.subsLeft === 1 ? '' : 's'} restante${liveMatch.subsLeft === 1 ? '' : 's'}`)}
          </h4>
        )
        const pauseWarnings = (
          <>
            {liveMatch.mustSub !== null &&
              (() => {
                const idx = lineup[liveMatch.mustSub!]
                const arrested = idx !== null && manager.roster[idx]?.suspendedGames >= 99
                return (
                  <div className="lineup-warning" style={{ display: 'block', margin: '6px 0' }}>
                    {arrested
                      ? L('🚔 Teu goleiro foi PRESO em campo! Escolhe quem assume a meta (ou toca com um a menos).',
                          '🚔 Your keeper was ARRESTED on the pitch! Pick who goes in goal (or play a man down).',
                          '🚔 ¡Tu portero fue DETENIDO en la cancha! Elige quién se pone bajo los tres palos (o juega con uno menos).')
                      : L('🚑 Lesão em campo! Escolhe quem entra (ou toca com um a menos).',
                          '🚑 Injury on the pitch! Pick who comes on (or play a man down).',
                          '🚑 ¡Lesión en la cancha! Elige quién entra (o juega con uno menos).')}
                  </div>
                )
              })()}
            {liveMatch.mustSub === null && liveMatch.sentOff > 0 && lineup.some((v) => v === null) && (
              <div className="lineup-warning" style={{ display: 'block', margin: '6px 0' }}>
                {L(`🟥 Com ${11 - liveMatch.sentOff} em campo — clica nas posições pra remanejar o time (mover quem já está em campo não gasta substituição).`,
                   `🟥 Down to ${11 - liveMatch.sentOff} men — click positions to reshuffle the team (moving players already on the pitch costs no substitution).`,
                   `🟥 Con ${11 - liveMatch.sentOff} en la cancha — haz clic en las posiciones para reacomodar al equipo (mover a quien ya está en la cancha no gasta cambio).`)}
              </div>
            )}
          </>
        )
        const formationChips = (
          <div className="speed-row" style={{ margin: '8px 0' }}>
            {FORMATIONS.map((f) => (
              <button
                key={f.id}
                className={`chip ${formation.id === f.id ? 'active' : ''}`}
                onClick={() => changeFormationInMatch(f)}
              >
                {f.id}
              </button>
            ))}
          </div>
        )
        const substituteDialog = subSlotOpen !== null && liveMatch.paused && (
          <SeasonDialog
            sheet="substitute"
            titleId="season-sub-title"
            overlayClassName="choice-overlay"
            panelClassName="choice-box"
            ariaLabel={L('Escolher substituto', 'Choose substitute', 'Elegir suplente')}
            onClose={() => setSubSlotOpen(null)}
          >
            <h4 id={shell ? 'season-sub-title' : undefined}>{L(`Quem joga de ${slotLabel(formation.slots[subSlotOpen])}?`, `Who plays at ${slotLabel(formation.slots[subSlotOpen])}?`, `¿Quién juega de ${slotLabel(formation.slots[subSlotOpen])}?`)}</h4>
            <div className="choice-list">
              {/* On the pitch: rearrange for free. The player who must leave is in no swap: his
                  slot offers only the bench (or a man down), and no other slot offers him. */}
              {liveMatch.mustSub !== subSlotOpen && manager.roster
                .map((p, i) => ({ p, i }))
                .filter(({ i }) => lineup.includes(i) && i !== lineup[subSlotOpen] &&
                  (liveMatch.mustSub === null || i !== lineup[liveMatch.mustSub]))
                .sort(
                  (a, b) =>
                    ratingInSlot(b.p, formation.slots[subSlotOpen].pos) -
                    ratingInSlot(a.p, formation.slots[subSlotOpen].pos),
                )
                .map(({ p, i }) => (
                  <button key={i} className="slot-row slot-btn" onClick={() => swapOnPitch(subSlotOpen, i)}>
                    <span className="slot-pos">{posList(p.pos)}</span>
                    <span className="slot-name">
                      ↔ {p.name} <span className="already-on">{L('· em campo, troca de posição', '· on the pitch, switches position', '· en la cancha, cambia de posición')}</span>
                    </span>
                    {!encyclopedia && <span className="slot-rating">{ratingInSlot(p, formation.slots[subSlotOpen].pos)}</span>}
                  </button>
                ))}
              {/* Bench: spends a substitution */}
              {liveMatch.subsLeft > 0 &&
                manager.roster
                  .map((p, i) => ({ p, i }))
                  .filter(
                    ({ p, i }) => isAvailable(p) && !lineup.includes(i) && !liveMatch.subbedOut.includes(i),
                  )
                  .sort(
                    (a, b) =>
                      ratingInSlot(b.p, formation.slots[subSlotOpen].pos) -
                      ratingInSlot(a.p, formation.slots[subSlotOpen].pos),
                  )
                  .map(({ p, i }) => (
                    <button key={i} className="slot-row slot-btn" onClick={() => makeSubstitution(subSlotOpen, i)}>
                      <span className="slot-pos">{posList(p.pos)}</span>
                      <span className="slot-name">
                        {p.name}
                        {(p.fatigue ?? 0) >= 70 ? ' 💤' : ''}
                      </span>
                      <EnergyBadge fatigue={p.fatigue ?? 0} />
                      {!encyclopedia && <span className="slot-rating">{ratingInSlot(p, formation.slots[subSlotOpen].pos)}</span>}
                    </button>
                  ))}
              {liveMatch.subsLeft <= 0 && (
                <div className="bracket-note" style={{ marginTop: 8 }}>
                  {liveMatch.mustSub === subSlotOpen
                    ? L('Sem substituições restantes — só resta tocar com um a menos.',
                        'No substitutions left — all that is left is to play a man down.',
                        'Sin cambios restantes — solo queda jugar con uno menos.')
                    : L('Sem substituições restantes — só dá pra remanejar quem já está em campo.',
                        'No substitutions left — you can only reshuffle players already on the pitch.',
                        'Sin cambios restantes — solo puedes reacomodar a quienes ya están en la cancha.')}
                </div>
              )}
              {/* The other way out of a forced substitution, as in the pause panel. */}
              {liveMatch.mustSub === subSlotOpen && (
                <button className="btn mini red" style={{ marginTop: 8 }} onClick={playShortHanded}>
                  {L('Tocar com um a menos', 'Play a man down', 'Jugar con uno menos')}
                </button>
              )}
            </div>
          </SeasonDialog>
        )
        // The app shell: the player picked by a tap on the pitch map, waiting for his destination.
        const picked = pauseSwap.mode === 'tap' && pauseSwap.active !== null ? pauseSwap.active : null
        const pickedName = picked !== null ? liveSlot(liveMatch, manager.roster, picked, liveMatch.clock).p?.name ?? '' : ''
        return renderSeasonBroadcast(
          liveMatch.events,
          liveMatch.incidents,
          progress.clock,
          liveMatch.pending.opponent,
          liveMatch.pending.home,
          liveMatch.pending.label,
          undefined,
          undefined,
          0,
          presentation,
          shell
            ? {
                halftime: atHalftime,
                sentOff: liveMatch.sentOff,
                bar: liveMatch.paused ? pausedControls : runningControls,
                table: () => renderMatchTable(season, liveMatch.pending.label),
                lineup: () => liveMatch.paused ? (
                  <div className="pause-panel match-pause-panel">
                    {pauseHeading}
                    {pauseWarnings}
                    {formationChips}
                    <div className="pitch-panel match-pitch">
                      <PitchMap
                        formation={formation}
                        slots={livePitchSlots(liveMatch, manager.roster, liveMatch.clock)}
                        ariaLabel={L('Escalação', 'Line-up', 'Alineación')}
                        swap={pauseSwap}
                        onSlot={openSubstitute}
                        mouse={rail}
                      />
                    </div>
                    {/* The bench stays one tap away from the player picked on the map. */}
                    {picked !== null && (
                      <button className="btn mini match-substitute" onClick={() => openSubstitute(picked)}>
                        🔁 {L(`Substituir ${pickedName}`, `Substitute ${pickedName}`, `Sustituir a ${pickedName}`)}
                      </button>
                    )}
                    {renderLiveRows(liveMatch, manager.roster, liveMatch.clock, 'tap')}
                  </div>
                ) : (
                  <>
                    <div className="pitch-panel match-pitch">
                      <PitchMap
                        formation={formation}
                        slots={livePitchSlots(liveMatch, manager.roster, progress.clock)}
                        ariaLabel={L('Escalação', 'Line-up', 'Alineación')}
                      />
                    </div>
                    {renderLiveRows(liveMatch, manager.roster, progress.clock, 'static')}
                  </>
                ),
                sheets: substituteDialog,
                lineupNote: formation.id,
                lineupFirst: true,
                tableUnderPlays: !rail,
              }
            : {
                halftime: atHalftime,
                sentOff: liveMatch.sentOff,
                footer: (
                  <>
                    {!liveMatch.paused && (
                      <div className="season-actions" style={{ margin: '10px 0 0' }}>
                        {runningControls}
                      </div>
                    )}

                    {liveMatch.paused && (
                      <div className="pause-panel">
                        {pauseHeading}
                        {pauseWarnings}
                        {formationChips}
                        {renderLiveRows(liveMatch, manager.roster, liveMatch.clock, 'drag')}
                        <div className="season-actions" style={{ margin: '10px 0 0' }}>
                          {pausedControls}
                        </div>
                      </div>
                    )}

                    {substituteDialog}
                  </>
                ),
              },
        )
      }}
    </MatchBroadcastTicker>
  )

  // The next match and the way into it. On the site and on a phone the card of the fixture comes
  // first and the play button after the dressing room. Beside the side rail of a desktop they are
  // one bar under the result: the fixture and the odds at the left, the play button at the right,
  // so the action is in the first screen and above the strip of the anchor ad.
  const nextFixtureCard = !isOver && !broadcasting && nextFixture && (
    <div className="match-card" style={rail ? undefined : { marginTop: 14 }}>
      <div className="round-label">
        {L('Próximo jogo', 'Next match', 'Próximo partido')}
        {nextSeasonFixture ? <> · {displayFixtureLabel(nextSeasonFixture.label)}</> : null}
        {(() => {
          const c = isWC ? cityByGame(season.history.length + 1, nextFixture.opp) : undefined
          return c
            ? <> · 📍 {c}</>
            : nextFixture.neutral
              ? <> · {neutralVenueLabel}</>
              : <> · {nextFixture.home ? L('em casa', 'home', 'local') : L('fora', 'away', 'visitante')}</>
        })()}
      </div>
      <div style={{ fontFamily: 'Anton, sans-serif', fontSize: 22, textTransform: 'uppercase' }}>
        vs {teamDisplayName(season.teams[nextFixture.opp])}
      </div>
      {odds && !encyclopedia && (() => {
        const pct = oddsPercents(odds)
        return (
          <div className="record-strip" style={{ borderTop: 'none', paddingTop: 4 }}>
            <span className="win">{L('vitória', 'win', 'victoria')} {pct.w}%</span>
            <span className="draw">{L('empate', 'draw', 'empate')} {pct.d}%</span>
            <span className="loss">{L('derrota', 'loss', 'derrota')} {pct.l}%</span>
          </div>
        )
      })()}
      {!manager &&
        (() => {
          const streaks = season.xiByTeam[season.userIndex]
            .map((p) => ({ name: p.name, bonus: formBonus(season, p.name) }))
            .filter((p) => p.bonus !== 0)
            .sort((a, b) => b.bonus - a.bonus)
          if (streaks.length === 0) return null
          return (
            <div className="form-strip">
              {streaks.map((p) => (
                <span key={p.name} className={p.bonus > 0 ? 'hot' : 'cold'}>
                  {p.bonus > 0 ? '🔥' : '🧊'} {p.name} {p.bonus > 0 ? `+${p.bonus}` : p.bonus}
                </span>
              ))}
            </div>
          )
        })()}
    </div>
  )

  const playActions = !isOver && !broadcasting && (
    <div className="season-actions play-stack">
      <button
        className="btn green play-primary"
        onClick={kickOff}
        disabled={lineupIssues || midSeasonBlocking || worldCupBlocking}
        title={
          worldCupBlocking
            ? L('Monte a seleção convocada antes do próximo jogo da Copa.', 'Build the called-up national team before the next World Cup match.', 'Arma la selección convocada antes del próximo partido del Mundial.')
            : midSeasonBlocking
            ? L('Fecha a janela de meio de temporada antes do próximo jogo.', 'Finish the mid-season window before the next match.', 'Cierra el mercado de mitad de temporada antes del próximo partido.')
            : lineupIssues ? L('Resolve a escalação no vestiário antes do apito!', 'Sort out the lineup in the dressing room before kick-off!', '¡Arregla la alineación en el vestidor antes del pitazo inicial!') : undefined
        }
      >
        {playButtonLabel}
      </button>
      {worldCupBlocking && (
        <span className="lineup-warning">
          {L('🇧🇷 convocação aberta — faça o draft da seleção da Copa',
             '🇧🇷 call-up open — draft the World Cup national team',
             '🇧🇷 convocatoria abierta — haz el draft de la selección del Mundial')}
        </span>
      )}
      {midSeasonBlocking && (
        <span className="lineup-warning">
          {L('🧾 janela de meio de temporada aberta — contrate 3 reforços',
             '🧾 mid-season window open — sign 3 reinforcements',
             '🧾 mercado de mitad de temporada abierto — ficha 3 refuerzos')}
        </span>
      )}
      {lineupIssues && (
        <span className="lineup-warning">
          {L('⚠ escalação incompleta ou com jogador indisponível — resolve no vestiário',
             '⚠ lineup incomplete or has an unavailable player — sort it in the dressing room',
             '⚠ alineación incompleta o con un jugador no disponible — arréglala en el vestidor')}
        </span>
      )}
      <div className="play-secondary">
        {season.mode === 'knockout2002' && season.phase === 'league' && (
          <button className="btn ghost mini" onClick={() => openNag('firstStage')} disabled={lineupIssues || midSeasonBlocking || worldCupBlocking}>
            {season.regularPhase
              ? L('Simular fase regular ⏩', 'Simulate regular season ⏩', 'Simular fase regular ⏩')
              : L('Simular 1ª fase ⏩', 'Simulate group stage ⏩', 'Simular fase de grupos ⏩')}
          </button>
        )}
        <button className="btn ghost mini" onClick={() => openNag('end')} disabled={lineupIssues || midSeasonBlocking || worldCupBlocking}>
          {season.mode === 'knockout2002'
            ? L('Direto ao título ⏭', 'Straight to the trophy ⏭', 'Directo al título ⏭')
            : L('Direto ao fim ⏭', 'Straight to the end ⏭', 'Directo al final ⏭')}
        </button>
        {speedChips}
      </div>
    </div>
  )

  return (
    <div className={`season-layout${live ? ' is-live' : ''}`}>
      <div className="season-main">
        {fanBroadcast}
        {managerBroadcast}
        {worldCupPreviewDue && !worldCupLoading && !worldCupDraft && !broadcasting && (
          <SeasonDialog
            sheet="club_recap"
            titleId="season-recap-title"
            overlayClassName="final-overlay callup-overlay"
            panelClassName="nag-box callup-preview-box"
            ariaLabel={L('Balanço do clube', 'Club recap', 'Balance del club')}
            closeOnBackdrop={false}
          >
              <div className="nag-stamp">🏁</div>
              <h2 className="nag-head" id={shell ? 'season-recap-title' : undefined}>{L('BALANÇO DO CLUBE', 'CLUB RECAP', 'BALANCE DEL CLUB')}</h2>
              <p className="nag-body">
                {L('O calendário do clube encerrou antes da pausa da Copa. Confere a campanha até aqui antes da federação ligar.',
                   'The club calendar is done before the World Cup break. Check the campaign so far before the federation calls.',
                   'El calendario del club terminó antes de la pausa del Mundial. Revisa la campaña antes de que llame la federación.')}
              </p>
              <div className="season-retro-grid callup-preview-grid">
                {seasonSummaries.filter((c) => c.key !== 'worldCup').map((c) => (
                  <div key={c.key} className={`season-retro-card ${c.trophy ? 'is-title' : ''}`}>
                    <span className="retro-comp">{c.name}</span>
                    <strong>{c.status}</strong>
                    <span className="retro-line">
                      {c.w}-{c.d}-{c.l} · {c.gf}×{c.ga}
                    </span>
                  </div>
                ))}
              </div>
              <div className="nag-actions">
                <button
                  className="btn green"
                  onClick={() => {
                    trackEvent('worldcup_callup_preview_seen', { mode: eventMode, round: season.history.length, ...practiceFlag })
                    setWorldCupPreviewSeen(true)
                  }}
                >
                  {L('Continuar', 'Continue', 'Continuar')}
                </button>
              </div>
          </SeasonDialog>
        )}
        {worldCupCallupDue && !worldCupLoading && !worldCupDraft && !broadcasting && (
          <SeasonDialog
            sheet="worldcup_callup"
            titleId="season-callup-title"
            overlayClassName="final-overlay callup-overlay"
            panelClassName="nag-box"
            ariaLabel={L('Chamada da seleção', 'National team call', 'Llamado de selección')}
            closeOnBackdrop={false}
          >
              <div className="nag-stamp">🇧🇷</div>
              <h2 className="nag-head" id={shell ? 'season-callup-title' : undefined}>{L('CHAMADA DA SELEÇÃO', 'NATIONAL TEAM CALL', 'LLAMADO DE SELECCIÓN')}</h2>
              <p className="nag-body">
                {L('A pausa da Copa chegou. A federação te chamou para treinar uma seleção no Mundial: você pode aceitar a convocação e fazer um draft especial, ou recusar e seguir só no clube.',
                   'The World Cup break is here. The federation wants you to coach a national team: accept the call-up and run a special draft, or decline and continue with your club only.',
                   'Llegó la pausa del Mundial. La federación te llamó para dirigir una selección: acepta la convocatoria y haz un draft especial, o rechaza y sigue solo con el club.')}
              </p>
              <div className="nag-actions">
                <button className="btn green" onClick={openWorldCupDraft}>
                  {L('Aceitar convocação', 'Accept call-up', 'Aceptar convocatoria')}
                </button>
                <button className="btn ghost" onClick={declineWorldCupCallup}>
                  {L('Recusar', 'Decline', 'Rechazar')}
                </button>
              </div>
          </SeasonDialog>
        )}
        {worldCupLoading && (
          <DialogOverlay
            panelClassName="nag-box"
            ariaLabel={L('Carregando convocação', 'Loading national team call', 'Cargando llamado de selección')}
            closeOnBackdrop={false}
          >
              <div className="nag-stamp">🇧🇷</div>
              <h2 className="nag-head">{L('CHAMADA DA SELEÇÃO', 'NATIONAL TEAM CALL', 'LLAMADO DE SELECCIÓN')}</h2>
              <p className="nag-body">
                {L('A CBF ligou: você foi convocado para treinar uma seleção na pausa da Copa. Monte o XI antes de seguir.',
                   'The federation called: you have been appointed to coach a national team during the World Cup break. Build the XI before continuing.',
                   'La federación llamó: fuiste convocado para dirigir una selección en la pausa del Mundial. Arma el XI antes de seguir.')}
              </p>
          </DialogOverlay>
        )}
        {worldCupDraft && !broadcasting && (
          <DialogOverlay
            panelClassName="callup-box"
            ariaLabel={L('Draft da seleção', 'National team draft', 'Draft de selección')}
            closeOnBackdrop={false}
          >
              <div className="mini-header">
                <span>{L('pausa da Copa do Mundo', 'World Cup break', 'pausa del Mundial')}</span>
                <span>{worldCupDraft.picks.filter(Boolean).length}/11</span>
              </div>
              <h2 className="nag-head">{L('VOCÊ FOI CONVOCADO', 'YOU HAVE BEEN CALLED UP', 'FUISTE CONVOCADO')}</h2>
              <p className="nag-body">
                {L('No meio da temporada, a seleção te chama. Faça um draft especial da Copa 2026: esse XI joga só os jogos da Copa, depois o clube volta ao calendário.',
                   'Mid-season, the national team calls. Run a special 2026 World Cup draft: this XI plays only the World Cup matches, then the club calendar resumes.',
                   'A mitad de temporada te llama la selección. Haz un draft especial del Mundial 2026: este XI juega solo los partidos del Mundial y luego vuelve el club.')}
              </p>
              <PlayerDraft
                draft={worldCupDraft}
                teamName={teamName}
                encyclopedia={encyclopedia}
                onChange={setWorldCupDraft}
                onDone={completeWorldCupDraft}
                onUpsell={onUpsell}
                inDialog
                // The call-up XI takes the same moves as the first draft. In a Daily run they go
                // to the call-up's own trace (`w`), up to the count it has room for: the draft
                // refuses the one too many and says why.
                allowSwap
                swapLimitReached={!dailyTraceAllowsSwap(config.daily ? dailyTrace : null, 'worldCup')}
                traceStage="worldCup"
                onTraceReroll={(stage: DailyTraceStage) => {
                  if (!config.daily || !dailyTrace) return
                  onDailyTraceChange?.(appendDailyTraceReroll(dailyTrace, stage))
                }}
                onTracePick={(playerIndex: number, slotIndex: number, stage: DailyTraceStage) => {
                  if (!config.daily || !dailyTrace) return
                  onDailyTraceChange?.(appendDailyTracePick(dailyTrace, playerIndex, slotIndex, stage))
                }}
                onTraceSwap={(fromSlot: number, toSlot: number, stage: DailyTraceStage) => {
                  if (!config.daily || !dailyTrace) return
                  onDailyTraceChange?.(appendDailyTraceSwap(dailyTrace, fromSlot, toSlot, stage))
                }}
              />
          </DialogOverlay>
        )}
        {midSeasonLoading && (
          <DialogOverlay
            panelClassName="nag-box"
            ariaLabel={L('Abrindo a janela', 'Opening the transfer window', 'Abriendo el mercado')}
            closeOnBackdrop={false}
          >
              <div className="nag-stamp">🧾</div>
              <h2 className="nag-head">{L('ABRINDO A JANELA', 'OPENING THE WINDOW', 'ABRIENDO EL MERCADO')}</h2>
              <p className="nag-body">{L('A diretoria está separando três oportunidades de meio de temporada.', 'The board is lining up three mid-season opportunities.', 'La directiva está preparando tres oportunidades de mitad de temporada.')}</p>
          </DialogOverlay>
        )}
        {midSeasonDraft && manager && !broadcasting && (
          <DialogOverlay
            panelClassName="midseason-box"
            ariaLabel={L('Reforços de meio de temporada', 'Mid-season reinforcements', 'Refuerzos de mitad de temporada')}
            closeOnBackdrop={false}
          >
              <div className="mini-header">
                <span>{L('janela de meio de temporada', 'mid-season window', 'mercado de mitad de temporada')}</span>
                <span>{midSeasonDraft.signings.length}/{MIDSEASON_DRAFT_PICKS}</span>
              </div>
              <h2 className="nag-head">{L('REFORÇOS NO VESTIÁRIO', 'DRESSING ROOM REINFORCEMENTS', 'REFUERZOS AL VESTIDOR')}</h2>
              <p className="nag-body">
                {L('Você ganha 3 contratações: uma de gigante, uma de zebra e uma de time forte/mediano. Escolha 1 jogador de cada elenco sorteado.',
                   'You get 3 signings: one from a giant, one from an underdog and one from a strong/mid-table side. Pick 1 player from each drawn squad.',
                   'Tienes 3 fichajes: uno de gigante, uno de sorpresa y uno de equipo fuerte/medio. Elige 1 jugador de cada plantilla sorteada.')}
              </p>
              <div className="midseason-layout">
                <div className="album-page">
                  <div className="album-header">
                    <div
                      className="ribbon"
                      style={{
                        background: `repeating-linear-gradient(90deg, ${midSeasonDraft.current.colors.primary} 0 26px, ${midSeasonDraft.current.colors.secondary} 26px 52px)`,
                      }}
                    />
                    <h2>{teamLabel(midSeasonDraft.current.club, midSeasonDraft.current.year)}</h2>
                    <span className="title-stamp">★ {midSeasonPotLabel(midSeasonDraft.pot)} · {tr(midSeasonDraft.current.title)}</span>
                    <p className="trivia">{tr(midSeasonDraft.current.curiosity)}</p>
                  </div>
                  {draftSectors().map((sector) => {
                    const players = midSeasonDraft.current.players
                      .filter((p) => sector.pos.includes(p.pos[0]))
                      .sort((a, b) => (encyclopedia ? a.name.localeCompare(b.name) : b.overall - a.overall))
                    if (players.length === 0) return null
                    return (
                      <div key={sector.name} className="sector">
                        <h4 className="sector-title">{sector.name}</h4>
                        <div className="sticker-grid">
                          {players.map((p) => (
                            <StickerCard
                              key={p.name}
                              player={p}
                              hidden={encyclopedia}
                              disabled={!canSignMidSeasonPlayer(midSeasonDraft, p)}
                              onClick={() => pickMidSeasonPlayer(p)}
                            />
                          ))}
                        </div>
                      </div>
                    )
                  })}
                </div>
                <aside className="lineup-panel">
                  <h3>
                    <span className="team-name">{L('Contratações', 'Signings', 'Fichajes')}</span>
                    <span className="avg">{midSeasonDraft.signings.length}/{MIDSEASON_DRAFT_PICKS}</span>
                  </h3>
                  {midSeasonDraft.signings.length === 0 && (
                    <div className="slot-row">
                      <span className="slot-name empty">{L('— ninguém ainda —', '— nobody yet —', '— nadie aún —')}</span>
                    </div>
                  )}
                  {midSeasonDraft.signings.map((p, i) => (
                    <div key={`${p.squadId}-${p.name}`} className="slot-row">
                      <span className="slot-pos">{i + 1}</span>
                      <span className="slot-name">{p.name}</span>
                      <span className="slot-from">{teamLabel(p.club, p.year)}</span>
                      {!encyclopedia && <span className="slot-rating">{p.overall}</span>}
                    </div>
                  ))}
                  <p className="bracket-note">
                    {L('A janela é obrigatória: depois da terceira contratação, o calendário volta automaticamente.',
                       'The window is mandatory: after the third signing, the calendar resumes automatically.',
                       'El mercado es obligatorio: tras el tercer fichaje, el calendario continúa automáticamente.')}
                  </p>
                </aside>
              </div>
          </DialogOverlay>
        )}
        {!broadcasting && lastMatch && (
          <div className="match-card">
            <div className="round-label">
              {displayFixtureLabel(lastMatch.label)} · {compName}
              {(() => { const c = cityByLabel(lastMatch.label, lastMatch.opponent); return c ? <> · 📍 {c}</> : null })()}
            </div>
            {(() => {
              const [gf, ga] = scoreFor(lastMatch)
              const pens = lastMatch.pens
              const aggregate = lastMatch.aggregate
              const tieOutcomeLabel = lastMatch.tieOutcome === 'champion'
                ? L('Campeão', 'Champion', 'Campeón')
                : lastMatch.tieOutcome === 'advanced'
                  ? L('Avançou de fase', 'Through to the next round', 'Avanzó de fase')
                  : lastMatch.tieOutcome === 'eliminated'
                    ? L('Eliminado', 'Eliminated', 'Eliminado')
                    : ''
              const seasonWorldCupMatch = season.mode === 'season' && seasonFixtureCompetition(lastMatch.label, season.league) === 'worldCup'
              const userDisplayName = seasonWorldCupMatch ? (season.worldCupTeam?.name ?? teamName) : teamName
              const neutralVenue = neutralByLabel(lastMatch.label)
              const [leftSide, rightSide] = fixtureScorelineSides(
                userDisplayName,
                teamDisplayName(season.teams[lastMatch.opponent]),
                lastMatch.home,
                gf,
                ga,
                neutralVenue,
              )
              // A knockout shootout is a win or a loss, never a draw — use the shared outcome helper.
              const word = userMatchOutcome(lastMatch)
              const headline = pens
                ? (pens.won
                    ? L('PASSOU NOS PÊNALTIS!', 'THROUGH ON PENALTIES!', '¡PASÓ EN LOS PENALES!')
                    : L('FORA NOS PÊNALTIS...', 'OUT ON PENALTIES...', 'FUERA EN LOS PENALES...'))
                : word === 'win' ? (gf - ga >= 3 ? L('GOLEADA!', 'THRASHING!', '¡GOLEADA!') : L('VITÓRIA!', 'WIN!', '¡VICTORIA!'))
                  : word === 'draw' ? L('EMPATE...', 'DRAW...', 'EMPATE...')
                    : L('PERDEU!', 'LOSS!', '¡DERROTA!')
              const ourGoals = lastMatch.events.filter((e) => e.team === 'user')
              const theirGoals = lastMatch.events.filter((e) => e.team === 'opp')
              return (
                <>
                  <div className={`result-word ${word}`}>{headline}</div>
                  <div className="scoreline">
                    <span>
                      {leftSide.name}
                      {leftSide.venue && <span className="venue">{leftSide.venue}</span>}
                    </span>
                    <span className="score">
                      {leftSide.goals} × {rightSide.goals}
                    </span>
                    <span>
                      {rightSide.name}
                      {rightSide.venue && <span className="venue">{rightSide.venue}</span>}
                    </span>
                  </div>
                  {(aggregate || lastMatch.et || pens || tieOutcomeLabel) && (
                    <div className="scoreline-extra">
                      {aggregate && <span>{L('Agregado', 'Aggregate', 'Global')} {aggregate.us}×{aggregate.them}</span>}
                      {lastMatch.et && <span>{L('após a prorrogação', 'after extra time', 'tras la prórroga')}</span>}
                      {pens && <span>🥅 {L('pênaltis', 'penalties', 'penales')} {pens.us}–{pens.them}</span>}
                      {tieOutcomeLabel && <strong>{tieOutcomeLabel}</strong>}
                    </div>
                  )}
                  {ourGoals.length > 0 && (
                    <div className="scorers-line">⚽ {ourGoals.map(formatGoal).join(' · ')}</div>
                  )}
                  {theirGoals.length > 0 && (
                    <div className="scorers-line theirs">🥅 {L('deles', 'theirs', 'de ellos')}: {theirGoals.map(formatGoal).join(' · ')}</div>
                  )}
                  {lastMatch.incidents && lastMatch.incidents.length > 0 && (
                    <div className="match-news">
                      {lastMatch.incidents.map((n, i) => (
                        <div key={i}>
                          {n.minute > 0 ? `${n.minute}′ ` : ''}
                          {n.icon} {noticeDisplayText(n.text)}
                        </div>
                      ))}
                    </div>
                  )}
                </>
              )
            })()}
            <div className="record-strip">
              <span className="win">{rec.w} {L('V', 'W', 'G')}</span>
              <span className="draw">{rec.d} {L('E', 'D', 'E')}</span>
              <span className="loss">{rec.l} {L('D', 'L', 'P')}</span>
              <span>{rec.l === 0 && rec.d === 0 ? L('✦ CAMPANHA PERFEITA', '✦ PERFECT CAMPAIGN', '✦ CAMPAÑA PERFECTA') : rec.l === 0 ? L('AINDA INVICTO', 'STILL UNBEATEN', 'AÚN INVICTO') : ''}</span>
            </div>
          </div>
        )}
        {!broadcasting && !lastMatch && (
          <div className="match-card">
            <div className="round-label">{L('Tudo pronto', 'All set', 'Todo listo')}</div>
            <div className="result-word">{L('A bola vai rolar', 'Kick-off awaits', 'El balón está por rodar')}</div>
            <p style={{ fontStyle: 'italic', color: 'var(--ink-soft)' }}>
              {nextIsSeasonWorldCup
                ? L('Seleção montada, estreia da Copa pela frente.', 'National team set, World Cup opener ahead.', 'Selección armada, debut mundialista por delante.')
                : L(`${season.teams.length} clubes, um objetivo: vencer todas.`, `${season.teams.length} clubs, one goal: win them all.`, `${season.teams.length} clubes, un objetivo: ganarlas todas.`)}
            </p>
          </div>
        )}

        {rail && !isOver && !broadcasting ? <div className="season-next">{nextFixtureCard}{playActions}</div> : nextFixtureCard}

        {!isOver && !broadcasting && careerDesk}

        {manager && !isOver && !broadcasting && !nextIsSeasonWorldCup && (
          <LockerRoom
            roster={manager.roster}
            formation={formation}
            lineup={lineup}
            form={(name) => formBonus(season, name)}
            encyclopedia={encyclopedia}
            onFormation={setFormation}
            onLineup={setLineup}
          />
        )}

        {isOver && !broadcasting && !paperOpen && (
          <div className="season-actions">
            {careerNextCompetition}
            <button className="btn" onClick={() => setPaperOpen(true)}>
              📰 {L('Reabrir edição extra', 'Reopen the extra edition', 'Reabrir la edición extra')}
            </button>
            {!config.daily && !config.careerId && (
              <button className="btn ghost" onClick={onRematch}>
                {L('Revanche (mesmo time)', 'Rematch (same team)', 'Revancha (mismo equipo)')}
              </button>
            )}
            {!onboarding && !config.careerId && (
              <button className="btn green" onClick={onHome}>
                {L('Novo draft', 'New draft', 'Nuevo draft')}
              </button>
            )}
          </div>
        )}

        {!rail && playActions}

        {/* Beside the side rail the chairman sees his XI before the kick-off too, as on the line-up
            panel of a match. A manager has the dressing room in its place. */}
        {rail && !manager && !isOver && !broadcasting && (
          <section className="match-panel season-lineup" aria-labelledby="season-lineup-title">
            <div className="match-panel-head">
              <h2 id="season-lineup-title">{L('Escalação', 'Line-up', 'Alineación')}</h2>
              {watchedFormation(season, nextSeasonFixture?.label ?? '') && <span>{watchedFormation(season, nextSeasonFixture?.label ?? '')?.id}</span>}
            </div>
            {renderWatchedLineup(season, nextSeasonFixture?.label ?? '')}
          </section>
        )}

        {!broadcasting && renderBracket(season)}

      </div>

      {/* In Manager Mode the user's round only hits the table at the final whistle — no spoilers.
          In chairman mode the result is already applied, so the table hides during the game.
          Each ranking is its own card; on mobile they sit ABOVE the match history. */}
      {!live && !(shell && liveMatch) && <div className="season-side">
        {!seasonPauseBelowTable && seasonPauseInsert}
        {renderStandings(season, seasonPanelKey, setSeasonPanelKey)}

        {seasonPauseBelowTable && seasonPauseInsert}

        {renderRankings(season)}
      </div>}

      {!broadcasting && (
        <div className="history-list">
          {season.history.map((m, i) => {
            const goals = m.scorers.length
              ? ` (${[...new Set(m.scorers.map((n) => `${n}${m.scorers.filter((x) => x === n).length > 1 ? ` x${m.scorers.filter((x) => x === n).length}` : ''}`))].join(', ')})`
              : ''
            return (
              <div key={i}>
                <MatchResultMark match={m} /> {displayFixtureLabel(m.label)}:{' '}
                {formatMatch(m, season.teams, teamName)}
                <span className="history-goals">{goals}</span>
              </div>
            )
          })}
        </div>
      )}

      {isOver && !broadcasting && paperOpen && (
        <SeasonDialog
          sheet="final_paper"
          titleId="season-paper-title"
          panelClassName="final-paper campaign-edition"
          ariaLabel={L('Manchete final da campanha', 'Final campaign headline', 'Titular final de la campaña')}
          onClose={() => setPaperOpen(false)}
          mobileTop={0}
        >
            <div className="mini-header">
              <span>{L(`${brandWord} · edição extra`, `${brandWord} · extra edition`, `${brandWord} · edición extra`)}</span>
              <button className="close-paper" onClick={() => setPaperOpen(false)}>
                ✕ {L('ver a tabela', 'see the table', 'ver la tabla')}
              </button>
            </div>
            {dailyTag && <div className="daily-final-stamp">⚡ {dailyTag}</div>}
            {config.practice && <div className="daily-final-stamp practice-final-stamp" role="note">{practiceRunNotice()}</div>}
            {outcome === 'PERFEITO' && <div style={{ marginTop: 16 }} className="perfect-stamp">★ {rec.w}-0 ★</div>}
            <p className="campaign-team">{teamName}</p>
            <h1 className={`final-headline ${headlineTone}`} id={shell ? 'season-paper-title' : undefined}>{finalHeadline}</h1>
            <p className="subtitle">
              {L(`${teamName}: ${rec.w} vitórias, ${rec.d} empates e ${rec.l} derrotas na campanha · ${compName}.`,
                 `${teamName}: ${rec.w} wins, ${rec.d} draws and ${rec.l} losses across the campaign · ${compName}.`,
                 `${teamName}: ${rec.w} victorias, ${rec.d} empates y ${rec.l} derrotas en la campaña · ${compName}.`)}
              {outcome === 'PERFEITO'
                ? season.mode === 'worldcup' || season.mode === 'clubworldcup'
                  ? L(' Campeão do mundo, invicto, com a campanha perfeita. O planeta aos seus pés.', ' World champion, unbeaten, the perfect campaign. The planet at your feet.', ' Campeón del mundo, invicto, con la campaña perfecta. El planeta a tus pies.')
                  : season.mode === 'copaamerica'
                    ? L(' Campeão da Copa América, invicto, com a campanha perfeita.', ' Copa América champion, unbeaten, with the perfect campaign.', ' Campeón de la Copa América, invicto, con la campaña perfecta.')
                  : season.mode === 'euro'
                    ? L(' Campeão da Eurocopa, invicto, com a campanha perfeita.', ' European champion, unbeaten, with the perfect campaign.', ' Campeón de la Eurocopa, invicto, con la campaña perfecta.')
                  : L(' A campanha que nenhum clube da história conseguiu.', ' The campaign no club in history ever managed.', ' La campaña que ningún club en la historia logró.')
                : outcome === 'CAMPEÃO INVICTO'
                  ? L(' Invicto — mas o sonho do placar perfeito segue vivo.', ' Unbeaten — but the dream of the perfect record lives on.', ' Invicto — pero el sueño del marcador perfecto sigue vivo.')
                  : outcome === 'INVICTO SEM TAÇA'
                    ? L(' Ninguém te venceu. E mesmo assim a taça escapou no detalhe — o futebol é cruel.', ' Nobody beat you. And still the trophy slipped away by a whisker — football is cruel.', ' Nadie te ganó. Y aun así el título se escapó por un detalle — el futbol es cruel.')
                    : ''}
            </p>
            {dailyRetryV2 && <DailyRetryAction onClick={() => openDailyRetryOffer(DAILY_RETRY_CLICK_SURFACE)} />}
            {/* The performance card — every terminal campaign in every mode gets one (it used to be
                Daily-only). On a Daily run the header carries the challenge badge; otherwise it names
                the competition. */}
            {challengeCompare && origin && (
              <div className={`challenge-verdict ${challengeCompare.tone}`}>
                <span className="cv-vs">⚔️ {L('Desafio de', 'Challenge from', 'Desafío de')} {origin.team} · {origin.pts} {L('pts', 'pts', 'pts')}</span>
                <strong className="cv-result">{challengeCompare.text}</strong>
              </div>
            )}
            <div className="daily-result">
              <div className="dr-head">
                <span className="dr-id">
                  {config.daily
                    ? dailyReplay
                      ? `${rematchRun ? '🤝' : '📚'} ${dailyReplayLabel(config.daily, rematchRun)}`
                      : `⚡ ${L('Desafio do Dia', 'Daily Challenge', 'Desafío del Día')} #${config.daily}`
                    : compName}
                </span>
                <span className="dr-club">{teamName}</span>
              </div>
              <div className="dr-stats">
                <div className="dr-stat">
                  <span className="dr-v">{rec.w}-{rec.d}-{rec.l}</span>
                  <span className="dr-k">{L('V-E-D', 'W-D-L', 'G-E-P')}</span>
                </div>
                <div className="dr-stat">
                  <span className="dr-v">{dailyPoints}</span>
                  <span className="dr-k">{L('Pontos', 'Points', 'Puntos')}</span>
                </div>
                <div className="dr-stat">
                  <span className="dr-v">{dailyGd > 0 ? `+${dailyGd}` : dailyGd}</span>
                  <span className="dr-k">{L('Saldo', 'Goal diff.', 'Diferencia')}</span>
                </div>
                <div className="dr-stat">
                  <span className="dr-v">{dailyPosition > 0 ? `${dailyPosition}º` : season.phase === 'champion' ? '🏆' : '—'}</span>
                  <span className="dr-k">{dailyPosition > 0 ? L('Posição', 'Position', 'Posición') : L('Resultado', 'Result', 'Resultado')}</span>
                </div>
              </div>
              {verdict && <div className="dr-verdict">{verdict.icon} {verdict.text}</div>}
              {standout && (
                <div className="dr-standout">
                  ⭐ {L('Destaque', 'Standout', 'Figura')}: <strong>{standout.name}</strong>{' '}
                  {L(`(${standout.goals} gol${standout.goals === 1 ? '' : 's'})`,
                     `(${standout.goals} goal${standout.goals === 1 ? '' : 's'})`,
                     `(${standout.goals} gol${standout.goals === 1 ? '' : 'es'})`)}
                </div>
              )}
            </div>
            {rematchRun && (
              <DailyRematchOutcome rematch={rematchRun} result={dailyReplayResult} ready={persistenceReady} />
            )}
            {rankedDaily && <DailyRematchEntry onOpen={onDailyRematches} onUpsell={onUpsell} />}
            {dailyRankingSubmissionFailed && (
              <p className="lineup-warning" role="status" style={{ display: 'block', margin: '12px 0 0', textAlign: 'center' }}>
                {L(
                  'Não foi possível enviar seu resultado — ele não entrou no ranking.',
                  "We couldn't submit your result — it wasn't added to the ranking.",
                  'No pudimos enviar tu resultado — no entró en el ranking.',
                )}
              </p>
            )}
            {onboarding && (
              <OnboardingResultCard
                signedIn={auth.isRegistered}
                onSave={onboarding.onSave}
                onLater={onboarding.onLater}
                onContinue={onboarding.onContinue}
              />
            )}
            {summaryMode && (
              <div className="season-retro">
                <div className="season-retro-head">
                  <span>{L('Retrospectiva da temporada', 'Season retrospective', 'Retrospectiva de temporada')}</span>
                  <strong>{seasonTrophies}/{seasonTrophyTarget} {L('taças', 'trophies', 'títulos')}</strong>
                </div>
                <div className="season-retro-grid">
                  {seasonSummaries.map((c) => (
                    <div key={c.key} className={`season-retro-card ${c.trophy ? 'is-title' : ''}`}>
                      <span className="retro-comp">{c.name}</span>
                      <strong>{c.status}</strong>
                      <span className="retro-line">
                        {c.w}-{c.d}-{c.l} · {c.gf}×{c.ga}
                      </span>
                    </div>
                  ))}
                </div>
                {season.worldCupDeclined ? (
                  <p className="season-retro-note">
                    {L('Na pausa da Copa, veio a convocação — mas você recusou e seguiu focado no clube.',
                       'The World Cup call came mid-campaign, but you declined and stayed focused on the club.',
                       'En la pausa del Mundial llegó la convocatoria, pero la rechazaste y seguiste enfocado en el club.')}
                  </p>
                ) : season.worldCupDraftDone && (
                  <p className="season-retro-note">
                    {L(`No meio da campanha, veio a convocação: você treinou ${teamName} na pausa da Copa e depois voltou ao clube.`,
                       `Mid-campaign came the call-up: you coached ${teamName} during the World Cup break, then returned to the club.`,
                       `A mitad de campaña llegó la convocatoria: dirigiste a ${teamName} en la pausa del Mundial y luego volviste al club.`)}
                  </p>
                )}
              </div>
            )}
            <div className="final-actions">
              {careerNextCompetition}
              {/* A practice run shares nothing: no challenge link, no headline card. */}
              {counts && <>
              {/* The primary share button leads. Both labels sit in one grid cell, so the button keeps
                  its size when "Copiado" replaces the label. aria-live reads the change aloud. */}
              <button type="button" className="btn green share-primary" {...shareIntent} onClick={() => void sharePrimary()} aria-live="polite">
                <span aria-hidden={copied || undefined}>⚔️ {primaryShareLabel(primaryOutcome)}</span>
                <span aria-hidden={!copied || undefined}>✔ {L('Copiado', 'Copied', 'Copiado')}</span>
              </button>
              <p className="challenge-hint">
                {config.daily
                  ? dailyReplay
                    ? dailyReplayNote(rematchRun)
                    : L(`É o Desafio do Dia #${config.daily} — todo mundo joga o mesmo hoje. Manda teu placar e compara.`,
                        `It's Daily Challenge #${config.daily} — everyone plays the same one today. Send your score and compare.`,
                        `Es el Desafío del Día #${config.daily} — hoy todos juegan el mismo. Manda tu marcador y compara.`)
                  : L('Quem abrir o link pega o mesmo sorteio e tenta bater sua campanha.',
                      'Whoever opens the link gets the same draw and tries to beat your run.',
                      'Quien abra el enlace recibe el mismo sorteo e intenta superar tu campaña.')}
              </p>
              <button className="btn" {...(cardOnDemand.waiting ? undefined : shareIntent)} onClick={saveCard} disabled={cardOnDemand.waiting} aria-busy={cardOnDemand.waiting || undefined}>
                {cardOnDemand.waiting
                  ? headlineCardWaitingLabel()
                  : <>💾 {L('Salvar manchete', 'Save the headline', 'Guardar el titular')}</>}
              </button>
              <HdCardPerk onUpsell={onUpsell} />
              {cardFailedAction ? (
                <HeadlineCardFailed onRetry={() => void (cardFailedAction === 'save' ? saveCard() : shareTo(cardFailedAction))} />
              ) : sharedImage && (
                <div className="copied-note">
                  {L('📰 manchete pronta — solta no grupo', '📰 headline ready — drop it in the group', '📰 titular listo — suéltalo en el grupo')}
                </div>
              )}
              <div className="share-socials" {...shareIntent}>
                <span className="share-socials-label">{L('Compartilhar', 'Share', 'Compartir')}</span>
                {nativeApp ? (
                  <button className="btn social-btn" onClick={() => shareTo('native')}>
                    {L('Compartilhar no app', 'Share from app', 'Compartir desde la app')}
                  </button>
                ) : (
                  <>
                    <button className="btn social-btn social-wa" onClick={() => shareTo('wa')} title="WhatsApp" aria-label="WhatsApp">WhatsApp</button>
                    <button className="btn social-btn social-x" onClick={() => shareTo('x')} title="X (Twitter)" aria-label="X">
                      <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true" style={{ verticalAlign: 'middle' }}>
                        <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" />
                      </svg>
                    </button>
                    <button className="btn social-btn social-ig" onClick={() => shareTo('ig')} title="Instagram" aria-label="Instagram">Instagram</button>
                    <button className="btn social-btn social-fb" onClick={() => shareTo('fb')} title="Facebook" aria-label="Facebook">Facebook</button>
                  </>
                )}
              </div>
              </>}
              {/* The Daily Challenge is one shot a day per pool — no rematch with the same team. */}
              {!config.daily && !config.careerId && (
                <button className="btn ghost" onClick={onRematch}>
                  {L('Revanche (mesmo time)', 'Rematch (same team)', 'Revancha (mismo equipo)')}
                </button>
              )}
              {!onboarding && !config.careerId && (
                <button className="btn ghost" onClick={() => { trackEvent('new_draft_clicked', { mode: eventMode, ...practiceFlag }); onHome() }}>
                  {L('Novo draft', 'New draft', 'Nuevo draft')}
                </button>
              )}
            </div>
            {finalMembershipUpsell && <CampaignMembershipOffer {...finalMembershipUpsell} />}
            <details className="campaign-squad"><summary>{L('O time da campanha', 'The campaign squad', 'El equipo de la campaña')}</summary>
              <div className="final-xi">
                {(manager
                  ? manager.roster.map((p) => ({ name: p.name, club: p.club, year: p.year, overall: p.overall }))
                  : picks
                ).map((p, i) => (
                  <div key={i} className="player-line">
                    <span>
                      <strong>{p.name}</strong> <span className="from">{teamLabel(p.club, p.year)}</span>
                    </span>
                    <span className="mono">{p.overall}</span>
                  </div>
                ))}
              </div>
            </details>
            {finalPaperUnits && <PaperInsert slot={AD_SLOTS.seasonEnd} format="horizontal" className="ad-final" />}
        </SeasonDialog>
      )}

      {nagOpen && (() => {
        const nags: { head: string; body: string }[] = [
          {
            head: L('OLHA O AVISO!', 'FAIR WARNING!', '¡QUEDAS AVISADO!'),
            body: L('Pular é tipo contar o final do filme: viciante e estraga a graça. O 38-0 é a jornada, rapaz. Mas se você faz questão… a gente não te impede. 🤷',
                    "Skipping is like spoiling the end of the film: addictive and it ruins the fun. 38-0 is the journey. But if you insist… we won't stop you. 🤷",
                    'Saltar es como contar el final de la película: adictivo y arruina la gracia. El 38-0 es el camino, compa. Pero si insistes… no te lo impedimos. 🤷'),
          },
          {
            head: L('DE NOVO, É?', 'AGAIN, IS IT?', '¿OTRA VEZ?'),
            body: L('Tá pegando gosto em pular, hein. Vai por mim: a emoção tá em cada rodada. Mas a porta tá aí, à vontade.',
                    "Getting a taste for skipping, are we. Trust me: the thrill is in every round. But the door's right there, be my guest.",
                    'Le estás agarrando el gusto a saltar, eh. Hazme caso: la emoción está en cada jornada. Pero ahí está la puerta, adelante.'),
          },
          {
            head: L('VIROU VÍCIO MESMO…', 'IT\'S A FULL-ON HABIT NOW…', 'YA SE TE HIZO VICIO…'),
            body: L('Você quase não joga mais sem pular, né? Eu avisei que era viciante. Enfim… clica aí e vai.',
                    "You can barely play without skipping now, can you? I did warn you it was addictive. Anyway… click it and go.",
                    'Ya casi no juegas sin saltar, ¿verdad? Te avisé que era adictivo. En fin… dale clic y vete.'),
          },
          {
            head: L('TÔ CANSADO DE AVISAR…', "I'M TIRED OF WARNING YOU…", 'YA ME CANSÉ DE AVISARTE…'),
            body: L('Pula logo, vai. Só não vem reclamar depois que perdeu toda a graça. 🙄',
                    "Just skip already. Only don't come crying later that you ruined all the fun. 🙄",
                    'Salta de una vez, ándale. Nomás no vengas a quejarte después de que le quitaste toda la gracia. 🙄'),
          },
        ]
        const nag = nags[Math.min(skipAttempts - 1, nags.length - 1)]
        return (
          <SeasonDialog
            sheet="skip_nag"
            titleId="season-nag-title"
            panelClassName="nag-box"
            ariaLabel={nag.head}
            onClose={() => setNagOpen(false)}
          >
              <div className="nag-stamp">⚠️</div>
              <h2 className="nag-head" id={shell ? 'season-nag-title' : undefined}>{nag.head}</h2>
              <p className="nag-body">{nag.body}</p>
              <div className="nag-actions">
                <button className="btn green" onClick={() => setNagOpen(false)}>
                  {L('Não, vou jogar', "No, I'll play", 'No, voy a jugar')}
                </button>
                <button
                  className="btn ghost"
                  onClick={confirmNag}
                >
                  {nagAction !== 'firstStage' ? L('Pular mesmo assim ⏭', 'Skip anyway ⏭', 'Saltar de todos modos ⏭')
                    : season.regularPhase ? L('Pular a fase regular ⏩', 'Skip the regular season ⏩', 'Saltar la fase regular ⏩')
                      : L('Pular a 1ª fase ⏩', 'Skip the group stage ⏩', 'Saltar la fase de grupos ⏩')}
                </button>
              </div>
          </SeasonDialog>
        )
      })()}
    </div>
  )
}
