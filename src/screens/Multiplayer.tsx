import { effectiveClubIdentity } from '../clubIdentity'
import { teamNameLabel, ChatAuthorLabel } from '../components/TeamNameLabel'
import { RoomAchievementNotice } from '../components/RoomAchievementNotice'
import { ClubMedal, ClubCrest, clubTitle } from '../components/ClubIdentity'
import { ClubEntrances } from '../components/ClubEntrances'
import { formatWeekendMultiplier, isWeekendBlackEdition, useWeekendLeague, weekendEditionMultiplier, weekendEditionNumber } from '../weekendLeague'
import { weekendBlackLabel, weekendDateLabel } from '../weekendEditionLabels'
import { WEEKEND_FORMAT_ROUNDS, weekendRotationOf, type WeekendFormat } from '../weekendRotation'
import { weekendFormatRules, weekendRotationLabel } from '../weekendRotationLabels'
import { WeekendLeague } from '../components/WeekendLeague'
// The lobby beside the side rail of a desktop (D3): the head and the columns of the page.
import { AppDeskAside, AppDeskCols, AppDeskHead } from '../components/appShell/AppDesk'
import './MultiplayerLobbyDesk.css'
import { isMultiplayerLeagueRoom, multiplayerLeagueFinalPlace, multiplayerPendingCupEntry } from '../multiplayerPresentation'
import { MultiplayerRoundRail } from '../components/MultiplayerRoundRail'
import { doubleRoundRobin } from '../engine/schedule'
import { stageLabel } from '../engine/season'
import { CampaignMembershipOffer, titleWinOfferCopy } from '../components/CampaignMembershipOffer'
import { canListPrivateMultiplayerRooms } from '../../supabase/functions/_shared/multiplayerRoomVisibility'
import { canHostMultiplayerVisibility } from '../../supabase/functions/_shared/multiplayerPrivateRooms'
import { multiplayerCreateUpsellSurface, privateRoomInviteCopy } from '../membershipCopy'
import { App as CapacitorApp } from '@capacitor/app'
import { Fragment, useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Draft } from './Draft'
import { LiveDraft } from './LiveDraft'
import { FORMATIONS } from '../engine/formations'
import type { DraftState } from '../engine/draft'
import { isDraftDone } from '../engine/draft'
import { startDraftFlow, xiFromDraft } from '../gameFlow'
import { useAuth } from '../authContext'
import { openBenefits } from '../adblock'
import { DialogOverlay } from '../components/DialogOverlay'
import { MultiplayerHeadToHead } from '../components/MultiplayerHeadToHead'
import { PlayerActionsSheet } from '../components/PlayerActionsSheet'
import { PATRON_ROOM_CARD_SURFACE, patronRoomCallHeld } from '../patronOffer'
import { MultiplayerGiftDialog } from '../components/MultiplayerGiftDialog'
import { RatingSuggestionDialog } from '../components/RatingSuggestionDialog'
import { RankingExplainer } from '../components/RankingExplainer'
import { MultiplayerSeriesChip, MultiplayerSeriesStatus } from '../components/MultiplayerSeriesStatus'
import { MULTIPLAYER_SERIES, loadOwnMultiplayerSeriesTable, multiplayerSeriesLabel, multiplayerSeriesMovementLabel, multiplayerSeriesOrdinal, multiplayerSeriesStanding, multiplayerSeriesStatusLine, multiplayerSeriesText, type MultiplayerSeriesTable } from '../multiplayerSeries'
import { BroadcastClock } from '../components/Broadcast'
import { MultiplayerBroadcast, type MultiplayerPresentationState } from '../components/MultiplayerBroadcast'
import { broadcastClockLabel, fixtureMatchDuration, scoreAt, shootoutKicksShown, shootoutScoreAt } from '../multiplayerBroadcastFrame'
import { StandingsCard, type StandingsTableCell, type StandingsTableRow } from '../components/StandingsTable'
import { Bracket, BracketRound, BracketTie } from '../components/Bracket'
import { scopedStorageKey } from '../storageScope'
import {
  chatFilterEnabled,
  getAutoReady,
  getAutoStart,
  grantChatConsent,
  hasChatConsent,
  isMuted,
  setAutoReady,
  setAutoStart,
  setChatFilterEnabled,
} from '../chatModeration'
import { getAcquisitionContext, trackEvent, type AnalyticsEventName } from '../analytics'
import { multiplayerFinalRank, multiplayerRoomKind } from '../multiplayerAnalytics'
import {
  multiplayerRoomLeftSent,
  multiplayerSeatLossExit,
  trackMultiplayerRoomLeft,
  type MultiplayerRoomExit,
  type MultiplayerRoomLeftSeat,
} from '../multiplayerRoomLeft'
import { multiplayerLastMatchLost, multiplayerRoomTopThree } from '../multiplayerReviewMoment'
import { setReviewPromptHold, useReviewPromptMoment } from '../reviewPrompt'
import { isValidUserKey } from '../friends'
import { priceLabel, wooviPixAvailable } from '../billing'
import { memberCallPromise, useMemberCallPrice, type MemberCallPromise, type MemberUpsell } from '../memberCallPrice'
import type { MembershipTier } from '../membershipTiers'
import {
  multiplayerGiftEvents,
  multiplayerGiftTransitionEvents,
  withCurrentMultiplayerGiftNames,
  withoutMultiplayerGiftEvents,
} from '../multiplayerGifts'
import {
  chatAuthorWithoutSeat,
  chatLineAuthor,
  chatNoticeEvent,
  chatNoticeName,
  roomEventChatMessage,
  type ChatLineAuthor,
  type ChatNoticeEvent,
  type ChatTimelineMessage,
} from '../multiplayerChatEvents'
import { fmtNum, getLang, L, teamLabel } from '../i18n'
import { listText } from '../listText'
import type { Player, Squad } from '../data/types'
import {
  autoCompleteMultiplayerDraft,
  replayDraftTraceOps,
  sanitizeDraftTraceOps,
  type MultiplayerDraftTraceOp,
} from '../multiplayerDraft'
import { DRAFT_TRACE_SWAPS_MAX, draftTraceSwapsLeft, serverReplaysDraftTraceSwap } from '../draftTraceSwaps'
import { isNativeApp, isNativeExperience, nativeStoreProvider } from '../native'
import { nativeBillingConfigured } from '../nativeBilling'
import { leagueIsLive } from '../competitionLaunch'
import { useCompetitionLaunch } from '../useCompetitionLaunch'
import { multiplayerCreateLockTier, multiplayerCreateMissingTier, patronLockedMultiplayerCompetitions, useMultiplayerCreateLocks } from '../multiplayerCreateLock'
import { engineSkew, serverEngineIdentity } from '../engineSkew'
import { reloadForCurrentClientBuild } from '../clientBuildReload'
import { CLIENT_BUILD_STALE_ERROR } from '../clientBuild'
import { applyLatestOtaUpdateNow } from '../ota'
import { isProfaneDisplayName, maskProfanity, sanitizeDisplayName } from '../profanity'
import { isDisplayNameNotAllowed } from '../nameFilter'
import { isNameNotAllowedError, nameNotAllowedMessage } from '../nameNotAllowed'
import {
  buildHeadlineCard,
  cardFileName,
  downloadBlob,
  facebookShareUrl,
  nativeShareCard,
  nativeShareText,
  openShareUrl,
  roomInviteUrl,
  siteUrl,
  tweetIntentUrl,
  whatsappShareUrl,
  type HeadlineCard,
} from '../share'
import {
  defaultMultiplayerGameConfig,
  deriveMultiplayerDraftSeed,
  engineSkewBlockMessage,
  isBrasileiraoMultiplayerCompetition,
  isDraftAbandonmentError,
  isExpiredMultiplayerSessionError,
  isLeagueKnockoutMultiplayerCompetition,
  isRoundRobinMultiplayerCompetition,
  isWorldCupMultiplayerCompetition,
  MIN_MULTIPLAYER_HUMANS,
  MULTIPLAYER_DEFAULT_FORMATION_ID,
  MULTIPLAYER_PRESENCE_ABSENCE_DEBOUNCE_MS,
  MULTIPLAYER_PRESENCE_OFFLINE_AFTER_MS,
  MULTIPLAYER_TIMING,
  multiplayerCampaignRecord,
  multiplayerBroadcastNow,
  multiplayerCompetitionConfig,
  multiplayerCompetitionRequiresMemberToCreate,
  multiplayerFixtureBroadcastComplete,
  multiplayerFixtureBroadcastDuration,
  multiplayerFixtureClock,
  multiplayerLiveBracketNote,
  multiplayerLiveDurationMs,
  multiplayerLiveStateBroadcastComplete,
  multiplayerLiveStateBroadcastDuration,
  multiplayerLiveTickMs,
  localizeMultiplayerSnapshot,
  multiplayerPlayerIdleForMs,
  multiplayerDraftTimeoutMs,
  multiplayerPlayerOnline,
  multiplayerRoomMinimumHumans,
  multiplayerPresenceTransitionEvents,
  multiplayerVisibleBracketRounds,
  multiplayerCompetitionLabel,
  multiplayerErrorMessage as baseMultiplayerErrorMessage,
  multiplayerPlayerFormationId,
  multiplayerRoomSizes,
  multiplayerSnapshotTransitionEvents,
  normalizeRoomCode,
  revealedMultiplayerAssists,
  revealedMultiplayerLiveState,
  revealedMultiplayerScorers,
  shouldRenderMultiplayerBracket,
  shouldRenderMultiplayerTables,
  sortMultiplayerAssistRows,
  type MultiplayerAssistRow,
  type MultiplayerBracketFixture,
  type MultiplayerBracketRound,
  type MultiplayerChatMessage,
  type MultiplayerCompetition,
  type MultiplayerFixtureClock,
  type MultiplayerLiveFixture,
  type MultiplayerLiveState,
  type MultiplayerLiveSpeed,
  type MultiplayerMatchIncident,
  type MultiplayerPlayer,
  type MultiplayerPresenceNoticeState,
  type MultiplayerRoomEvent,
  type MultiplayerScorerRow,
  type MultiplayerTableRow,
  type MultiplayerRoom,
  type MultiplayerSession,
  type MultiplayerVisibility,
} from '../multiplayer'
import {
  clearMultiplayerSessions,
  connectMultiplayerRoom,
  fetchMyMultiplayerRooms,
  loadMultiplayerSessions,
  loadMultiplayerSession,
  multiplayerRequest,
  removeMultiplayerSession,
  saveMultiplayerSession,
  transientFunctionError,
  type MultiplayerOwnRoom,
  type MultiplayerRoomSummary,
} from '../multiplayerClient'
import { MULTIPLAYER_CATALOG_UNAVAILABLE, multiplayerRoomCatalogRevision, multiplayerRoomUsesPositionCatalog, type MultiplayerSnapshot } from '../multiplayerCatalog'
import { createMultiplayerDraftSync, type MultiplayerDraftSync } from '../multiplayerDraftSync'
import {
  fetchMultiplayerDailyStatus,
  multiplayerDailyAttemptLimit,
  multiplayerDailyChallenge,
  multiplayerDailyCountdownLabel,
  multiplayerDailyHourLabel,
  multiplayerDailyScheduleLabel,
  multiplayerDailyWindowState,
  type MultiplayerDailyStatus,
} from '../multiplayerDaily'
import {
  MULTIPLAYER_MEMBER_FRAME_KEY,
  isMultiplayerPatronFrameKey,
  multiplayerPlayerFrameKey,
} from '../multiplayerMedals'
import { HdCardPerk } from '../components/HdCardPerk'
import { HeadlineCardFailed } from '../components/HeadlineCardFailed'
import { headlineCardWaitingLabel, useHeadlineCardOnDemand } from '../useHeadlineCardOnDemand'
import { MembershipBadge, membershipTier } from '../components/MembershipBadge'
import { PlayerFrameIcon, playerFrameClasses } from '../components/PlayerFrame'
import { MULTIPLAYER_POLLING, multiplayerJitteredDelay, multiplayerLobbyAutoStartKey } from '../multiplayerPolling'
import { compareBoardRooms, publicLobbyStartAt } from '../multiplayerBoardOrder'
import {
  isLiveDraftRoom,
  LIVE_DRAFT_VERSION,
  liveDraftAwareDraftTimeoutMs,
  liveDraftHumanCap,
  liveDraftLobbyTimeoutMs,
} from '../multiplayerLiveDraft'
import { formatClock } from '../multiplayerLiveDraftClient'
import { serverNow } from '../serverClock'
import {
  multiplayerFixtureHoldEvents,
  nextMultiplayerOpponent,
  nextMultiplayerRoundAvailable,
  nextMultiplayerRoundLabel,
  sortMultiplayerTableRows,
} from '../multiplayerLive'
import {
  isSoundOn,
  playFullTimeWhistle,
  playKickoffWhistle,
  toggleSound,
} from '../engine/sound'
import { saveRecord } from '../records'
import { BR2026_READY } from '../libertadores'
import { DISCORD_INVITE_URL } from '../discord'
import { AD_SIZES, AD_SLOTS } from '../ads'
import { PaperInsert } from '../components/PaperInsert'
import { FriendsDock, type FriendsDockTab } from '../components/FriendsDock'
import {
  MultiplayerLobbyFrame,
  type MultiplayerLobbySection,
  type MultiplayerLobbyTab,
} from '../components/MultiplayerLobbyFrame'
import { LOBBY_ROOMS_ORDER, useMultiplayerLobbyLayout } from './multiplayerLobbyLayout'
import { QUICK_PLAY_PATRON_SEATS, isQuickPlayRoom, quickPlaySlot, quickPlayStatusOf, type QuickPlayStatus } from '../multiplayerQuickPlay'
import { appTabLabel, useAppShell, useAppShellPhone, useAppShellRail, useShellPageUnits } from '../appShell'
import { haptic } from '../haptics'
import { AppHeaderActions } from '../components/appShell/AppHeaderActions'
import { AppBottomBar } from '../components/appShell/AppBottomBar'
import { AppSegments, type AppSegment } from '../components/appShell/AppSegments'
import { appSegmentPanel } from '../components/appShell/appSegmentPanel'
import { OverlaySheet } from '../components/OverlaySheet'
import { MultiplayerSeatSheet } from '../components/MultiplayerSeatSheet'
import { forgetSeatAfterSignIn, rememberSeatAfterSignIn, takeSeatAfterSignIn, type SeatAfterSignInSource } from '../multiplayerSeatResume'
import { trackSheetOpen } from '../shellEvents'
import { confirmThen } from '../confirm'
import { AppChips, AppErrorCard, AppGroup, AppMark, AppPill, AppRow, AppSection, AppSkeletonRows } from '../components/appShell/AppKit'
import { MpRoomCreatePendingCard } from '../components/MpRoomCreatePending'
import { isMpRoomCode, mpRoomCreateUsesRecord, mpRoomRoutes } from '../mpRoomRoute'
import { mpRoomPlayerConnected, mpRoomPresenceSnapshot } from '../mpRoomPresence'
import { loadMpRoomCreateFlow } from '../mpRoomCreateFlowLoad'
import { mpRoomCreateBlockedMessage, mpRoomCreateGiveUpFailedMessage } from '../mpRoomCreateCopy'
import type { MpRoomCreateBlock, MpRoomCreateOutcome } from '../mpRoomCreateFlow'
import type { MpRoomCreatePending } from '../mpRoomCreateRequest'
import { appAvatarInitials } from '../components/appShell/appKitAvatar'
import { PullToRefresh } from '../components/appShell/PullToRefresh'
import { useAppRefresh } from '../appRefresh'
import { MultiBoardRow, MultiLobbyChatButton, MultiMineRow } from './MultiplayerLobbyPhone'
import { MultiplayerRoomChatBar } from './MultiplayerRoomChatBar'
import './MultiplayerLobby.css'
import './GameEditorial.css'
import './MultiplayerShell.css'
import './MultiplayerRail.css'

interface Props {
  initialCode?: string | null
  onBack: () => void
  onSignIn: () => void
  onOpenProfile?: (userKey: string) => void
  myUserKey?: string | null
  // Opens the membership page. The argument is the CTA surface, for example 'multiplayer_euro',
  // then what the call promised when it printed a price.
  onUpsell?: MemberUpsell
  onRanking?: () => void
  onWeekendRanking?: () => void
  onMedals?: () => void
  onPassport?: () => void
  // Opens the "Minhas ligas" tab. That tab is its own route (/ligas).
  onLeagues?: () => void
  onRoomViewActiveChange?: (active: boolean) => void
  // The lobby tab to show. The screen reports each tab change, so App can restore it.
  lobbyTab?: MultiplayerLobbySection
  onLobbyTabChange?: (tab: MultiplayerLobbySection) => void
  // "Jogar agora" from another screen (the Home): a new number asks the lobby to enter the queue
  // once the account is ready. The lobby reports it back, so App clears it and a later visit to
  // the lobby does not enter again.
  quickPlayRequest?: number | null
  onQuickPlayRequestHandled?: () => void
  // The guest lobby (remote flag onboarding_v1): a visitor sees the lobby and its open rooms, and
  // is asked for an account only on taking a seat (MultiplayerSeatSheet). Off: the sign-in panel.
  guestLobby?: boolean
  // "Criar sala" from another screen: a new number asks for a public room with the lobby's
  // settings, then the invite share. The screen reports how it ended, so App clears it.
  createRoomRequest?: number | null
  onCreateRoomRequestHandled?: (outcome: 'created' | 'failed' | 'signin') => void
}

// The app shell: the sheets of a room, and the segments of its segmented control.
type RoomSheet = 'settings' | 'chat'
type RoomSegment = 'room' | 'table' | 'roster' | 'ranking'
// Where a share button of the headline paper sends the headline.
type HeadlineShareTarget = 'native' | 'wa' | 'x' | 'ig' | 'fb'
// The taps that hand over the headline image: the save button, "share headline" and the share buttons.
type HeadlineCardAction = 'save' | 'share' | HeadlineShareTarget

const NAME_KEY = '38-0:multiplayer-name'
const MULTIPLAYER_PREFERENCES_KEY = '38-0:multiplayer-preferences'
const DISPLAY_NAME_COOLDOWN_MS = 30 * 24 * 60 * 60 * 1000
const PLAYER_OFFLINE_AFTER_MS = MULTIPLAYER_PRESENCE_OFFLINE_AFTER_MS
const PLAYER_AFK_AFTER_MS = 2 * 60_000
const CHAT_MAX_MESSAGES = 40
const CHAT_REPORT_PREVIEW_LENGTH = 80
const FINISHED_ROOM_AUTO_ABANDON_MS = MULTIPLAYER_TIMING.finishedAutoAbandonMs
// Bounded client retries for the automatic round-ready call; past this the server-side ready
// timeout force-readies the seat, so giving up locally is safe.
const AUTO_ROUND_READY_MAX_ATTEMPTS = 3
// Past the server's end of a round, for the clock offset the server-time estimate still carries.
const READY_AFTER_SERVER_END_MARGIN_MS = 500
// Between two of those readies of the same round: a server-time estimate ahead of the server by more
// than the margin gets answers before the end, and each one would send the ready again.
const READY_AFTER_SERVER_END_RESEND_MS = 1_000
const RESTORE_ROOM_MAX_ATTEMPTS = 3
const RESTORE_ROOM_RETRY_BASE_MS = 1_000
const RESTORE_ROOM_RETRY_JITTER_MS = 250
const MULTIPLAYER_MESSAGE_DISMISS_MS = 8_000

// Queue rooms have no host: the Weekend League, the daily Arena and "Jogar agora". Mirrors
// isQueueRoom() in supabase/functions/_shared/multiplayerRoomSession.ts. It stays here, not in
// src/multiplayer.ts, because that file is an engine bundle source.
function multiplayerQueueRoom(room: Pick<MultiplayerRoom, 'competition' | 'settings'> | Pick<MultiplayerRoomSummary['room'], 'competition' | 'settings'>): boolean {
  return room.competition === 'weekend' || !!room.settings?.dailyChallenge?.key || isQuickPlayRoom(room)
}

// Milliseconds a seat waited in the lobby: the room's start minus the seat's join (server times).
function seatWaitMsec(startedAt: string | null | undefined, joinedAt: string | null | undefined): number | undefined {
  const started = startedAt ? Date.parse(startedAt) : NaN
  const joined = joinedAt ? Date.parse(joinedAt) : NaN
  return Number.isFinite(started) && Number.isFinite(joined) ? Math.max(0, started - joined) : undefined
}

// The Patrono lock in one line: a phone reads it beside the create button.
function patronRoomLockShortCopy(): string {
  return L(
    'Só Patronos criam esta sala. Qualquer um entra pelo convite.',
    'Only Patrons create this room. Anyone joins by invite.',
    'Solo los Patronos crean esta sala. Cualquiera entra por invitación.',
  )
}

// Only a Patrono creates a room of the competitions locked now (src/multiplayerCreateLock.ts). The
// lock of the create form and the server's 'patron-required' error say it the same way, naming the
// ones this client offers, in the order of the table.
function patronCompetitionLockCopy(): string {
  const names = patronLockedMultiplayerCompetitions().filter(multiplayerCompetitionIsLive).map(multiplayerCompetitionLabel)
  // A refusal that arrives with no lock on this clock (the lock ended a moment ago) names none.
  if (names.length === 0) return patronRoomLockShortCopy()
  const list = listText(names)
  return L(
    `Só Patronos criam salas de ${list}. Qualquer um pode entrar pelo convite.`,
    `Only Patrons create ${list} rooms. Anyone can join through an invite.`,
    `Solo los Patronos crean salas de ${list}. Cualquiera puede entrar por invitación.`,
  )
}

// The texts multiplayerErrorMessage gave: a message of the screen that is one of them is the error of
// a request, felt in the app shell (the haptic map). They are few; the cap guards unknown codes.
const multiplayerErrorTexts = new Set<string>()

function multiplayerErrorMessage(error: unknown): string {
  const text = multiplayerErrorText(error)
  if (multiplayerErrorTexts.size >= 64) multiplayerErrorTexts.clear()
  multiplayerErrorTexts.add(text)
  return text
}

function multiplayerErrorText(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error)
  if (raw === CLIENT_BUILD_STALE_ERROR) {
    return L(
      'Esta versão do jogo ficou desatualizada. Recarregue antes de entrar ou continuar na sala.',
      'This game build is out of date. Reload before joining or continuing in the room.',
      'Esta versión del juego quedó desactualizada. Recarga antes de entrar o continuar en la sala.',
    )
  }
  // This mapping stays here, not in src/multiplayer.ts: that file is an engine bundle source.
  // A Weekend League room needs 16 humans live or 32 after the WEEKEND_LIVE_DRAFT=0 rollback, so no number.
  if (raw === MULTIPLAYER_CATALOG_UNAVAILABLE) return L(
    'O catálogo desta sala está indisponível. Sua vaga e seu draft salvo foram mantidos.',
    'This room’s catalog is unavailable. Your seat and saved draft are kept.',
    'El catálogo de esta sala no está disponible. Se conservan tu cupo y tu draft guardado.',
  )
  if (raw === 'patron-required') return patronCompetitionLockCopy()
  if (raw === 'competition-not-live') return L('Esta competição ainda não abriu.', 'This competition has not opened yet.', 'Esta competición todavía no abrió.')
  if (raw === 'quick-play-not-live') return L('O Jogar agora ainda não abriu.', 'Play now has not opened yet.', 'Jugar ahora todavía no abrió.')
  if (raw === 'app-update-required') {
    return L(
      'Esta sala é de uma competição que esta versão do app ainda não tem. Atualize o app na loja para entrar.',
      'This room plays a competition this version of the app does not have yet. Update the app in the store to join.',
      'Esta sala es de una competición que esta versión de la app todavía no tiene. Actualiza la app en la tienda para entrar.',
    )
  }
  if (raw === 'arena-waiting' || raw === 'weekend-waiting') return L('Aguardando a sala encher ou o fim do tempo.', 'Waiting for the room to fill or the timer.', 'Esperando a que la sala se llene o el fin del tiempo.')
  if (raw === 'live-draft-room') return L('Esta sala usa o draft ao vivo. Recarregue a página.', 'This room uses the live draft. Reload the page.', 'Esta sala usa el draft en vivo. Recarga la página.')
  if (raw === 'live-draft-missing') return L('O draft ao vivo ainda está sendo preparado. Tente de novo em instantes.', 'The live draft is still being prepared. Try again in a moment.', 'El draft en vivo todavía se está preparando. Inténtalo de nuevo en un momento.')
  if (raw === 'arena-closed') {
    const nextHour = multiplayerDailyWindowState(serverNow()).next.startHour
    return L(
      `A Arena está fechada agora. Ela abre às ${multiplayerDailyHourLabel(nextHour, 'pt')}. Janelas: ${multiplayerDailyScheduleLabel('pt')} (horário de Brasília).`,
      `The Arena is closed now. It opens at ${multiplayerDailyHourLabel(nextHour, 'en')}. Windows: ${multiplayerDailyScheduleLabel('en')} (Brasília time).`,
      `La Arena está cerrada ahora. Abre a las ${multiplayerDailyHourLabel(nextHour, 'es')}. Franjas: ${multiplayerDailyScheduleLabel('es')} (hora de Brasilia).`,
    )
  }
  return baseMultiplayerErrorMessage(error)
}

type WorldCupMultiplayerCompetition = 'worldcup' | 'worldcup2026'
type BrasileiraoMultiplayerCompetition = 'brasileirao' | 'brasileirao2026' | 'brasileirao_knockout' | 'copadobrasil'
type MultiplayerPlayStyle = 'defensive' | 'balanced' | 'offensive'

// What one create asks for, fixed when the create starts: the form as it was, or the visibility,
// competition and size of a request from another screen. A create that sent nothing (`blocked`)
// keeps it, and its "try again" sends it as it was, never the form as it is now.
interface RoomCreateAsk {
  visibility: MultiplayerVisibility
  competition: MultiplayerCompetition
  capacity: number
  formationId: string
  speed: MultiplayerLiveSpeed
  encyclopedia: boolean
  stars: boolean
  playStyle: MultiplayerPlayStyle
}

type MultiplayerPreferences = {
  formationId: string
  roomStyle: MultiplayerPlayStyle
  roomStars: boolean
  roomEncyclopedia: boolean
  roomSpeed: MultiplayerLiveSpeed
  competition: MultiplayerCompetition
}

const multiplayerPlayStyles: readonly MultiplayerPlayStyle[] = ['defensive', 'balanced', 'offensive']
const multiplayerCompetitions: readonly MultiplayerCompetition[] = [
  'worldcup',
  'worldcup2026',
  'brasileirao',
  'brasileirao_knockout',
  'copadobrasil',
  'brasileirao2026',
  'english',
  'bundesliga',
  'seriea',
  'ligue1',
  'ligamx',
  'argentina',
  'mls',
  'champions',
  'libertadores',
  'euro',
  'copaamerica',
  'clubworldcup',
  'sudamericana',
]
const multiplayerFormationIds = new Set(FORMATIONS.map((formation) => formation.id))

// A room competition has the id of its league where the league is new (src/competitionLaunch.ts):
// before its date, or in a store app that does not declare it, the lobby does not offer it.
const multiplayerCompetitionIsLive = (competition: string): boolean => leagueIsLive(competition)

const launchVisibleCompetition = (competition: MultiplayerCompetition): MultiplayerCompetition => {
  if (!multiplayerCompetitionIsLive(competition)) return 'worldcup'
  if (BR2026_READY) return competition
  if (competition === 'worldcup2026') return 'worldcup'
  if (competition === 'brasileirao2026') return 'brasileirao'
  return competition
}

function defaultMultiplayerPreferences(): MultiplayerPreferences {
  return {
    formationId: MULTIPLAYER_DEFAULT_FORMATION_ID,
    roomStyle: 'balanced',
    roomStars: false,
    roomEncyclopedia: false,
    roomSpeed: 'fast',
    competition: 'worldcup',
  }
}

function loadMultiplayerPreferences(userId: string | null): MultiplayerPreferences {
  const defaults = defaultMultiplayerPreferences()
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(scopedStorageKey(MULTIPLAYER_PREFERENCES_KEY, userId)) ?? 'null')
    if (!parsed || typeof parsed !== 'object') return defaults
    const value = parsed as Record<string, unknown>
    const competition = typeof value.competition === 'string' && multiplayerCompetitions.includes(value.competition as MultiplayerCompetition)
      ? launchVisibleCompetition(value.competition as MultiplayerCompetition)
      : defaults.competition
    return {
      formationId: typeof value.formationId === 'string' && multiplayerFormationIds.has(value.formationId)
        ? value.formationId
        : defaults.formationId,
      roomStyle: typeof value.roomStyle === 'string' && multiplayerPlayStyles.includes(value.roomStyle as MultiplayerPlayStyle)
        ? value.roomStyle as MultiplayerPlayStyle
        : defaults.roomStyle,
      roomStars: value.roomStars === true,
      roomEncyclopedia: value.roomEncyclopedia === true,
      roomSpeed: value.roomSpeed === 'normal' || value.roomSpeed === 'fast'
        ? value.roomSpeed
        : defaults.roomSpeed,
      competition,
    }
  } catch {
    return defaults
  }
}

function saveMultiplayerPreferences(userId: string | null, preferences: MultiplayerPreferences): void {
  try {
    localStorage.setItem(scopedStorageKey(MULTIPLAYER_PREFERENCES_KEY, userId), JSON.stringify(preferences))
  } catch { /* preferences are best effort */ }
}

function clientRequestId(prefix: string): string {
  const id = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
  return `${prefix}-${id}`
}

function suggestedName(): string {
  return ''
}

function cleanProfileNameInput(value: string): string {
  return sanitizeDisplayName(value).slice(0, 24)
}

/** A chat message with an abuse term: the form refuses it before the send, and the server after it. */
function chatMessageNotAllowedWarning(): string {
  return L(
    'Manda uma mensagem sem ofensa para manter a sala leve.',
    'Send a message without insults to keep the room friendly.',
    'Envía un mensaje sin insultos para mantener la sala tranquila.',
  )
}

function fmtProfileNameWait(ms: number): string {
  const totalHours = Math.max(1, Math.ceil(ms / (60 * 60 * 1000)))
  if (totalHours < 48) return `${totalHours}h`
  return L(`${Math.ceil(totalHours / 24)} dias`, `${Math.ceil(totalHours / 24)} days`, `${Math.ceil(totalHours / 24)} días`)
}

function playerAverage(draft: DraftState): number | null {
  const picks = draft.picks.filter(Boolean)
  if (!picks.length) return null
  return Math.round(picks.reduce((sum, p) => sum + p!.overall, 0) / picks.length)
}

function ratingSuggestionPool(competition: MultiplayerCompetition): string {
  if (competition === 'worldcup') return 'selecoes'
  if (competition === 'worldcup2026') return 'wc2026'
  if (String(competition) === 'copadobrasil') return 'copa-do-brasil'
  if (String(competition) === 'brasileirao_knockout') return 'brasileirao'
  return competition
}

type RatingSuggestionTarget = {
  pool: string
  team: string
  player: Player
}

function roomProgress(players: MultiplayerPlayer[]): { active: number; confirmed: number } {
  const humans = players.filter((p) => p.draft_status !== 'left' && !p.is_cpu)
  const confirmed = humans.filter((p) => p.draft_status === 'confirmed').length
  return { active: humans.length, confirmed }
}

function chatReportPreview(body: string): string {
  const compact = body.trim().replace(/\s+/g, ' ')
  if (compact.length <= CHAT_REPORT_PREVIEW_LENGTH) return compact
  return `${compact.slice(0, CHAT_REPORT_PREVIEW_LENGTH - 1).trimEnd()}…`
}

function sortRoomSummaries(summaries: MultiplayerRoomSummary[]): MultiplayerRoomSummary[] {
  return [...summaries].sort(compareBoardRooms)
}

function lobbyWaitingHint(onlineHumans: number, minimumHumans = MIN_MULTIPLAYER_HUMANS): string {
  return L(
    `Esperando jogadores (${onlineHumans}/${minimumHumans}) — o cronômetro arma quando tiver ${minimumHumans}.`,
    `Waiting for players (${onlineHumans}/${minimumHumans}) — the countdown activates when there are ${minimumHumans}.`,
    `Esperando jugadores (${onlineHumans}/${minimumHumans}) — la cuenta regresiva se activa cuando haya ${minimumHumans}.`,
  )
}

function starRoomBadge(room: MultiplayerRoomSummary['room']) {
  if (!room.settings?.stars) return null
  return (
    <span className="star-room-badge" title={L('Modo Estrela: só craques no sorteio', 'Star mode: stars only in the draft', 'Modo Estrella: solo cracks en el sorteo')}> ⭐ {L('Estrelas', 'Stars', 'Estrellas')}</span>
  )
}

function encyclopediaRoomBadge(room: MultiplayerRoomSummary['room']) {
  if (!room.settings?.encyclopedia) return null
  return (
    <span className="encyclopedia-room-badge" title={L('Modo Enciclopédia: OVRs e pistas ocultos', 'Encyclopedia mode: hidden OVRs and clues', 'Modo Enciclopedia: OVR y pistas ocultos')}> 📚 {L('Enciclopédia', 'Encyclopedia', 'Enciclopedia')}</span>
  )
}

function publicLobbyTimerText(summary: MultiplayerRoomSummary, now: number): string {
  if (summary.room.status !== 'lobby') return ''
  const minimumHumans = multiplayerRoomMinimumHumans(summary.room)
  if (summary.onlineHumans < minimumHumans) {
    return lobbyWaitingHint(summary.onlineHumans, minimumHumans)
  }
  const startAt = publicLobbyStartAt(summary)
  if (startAt == null) {
    return L('Timer inicia quando a sala sincronizar', 'Timer starts when the room syncs', 'El timer empieza cuando la sala sincronice')
  }
  const msLeft = startAt - now
  return msLeft <= 0
    ? L('Começando agora', 'Starting now', 'Empezando ahora')
    : L(`Começa em ${formatClock(msLeft)}`, `Starts in ${formatClock(msLeft)}`, `Empieza en ${formatClock(msLeft)}`)
}

// Only a live draft room (Weekend League) drafts live. Every other room, the classic Weekend draft
// included, drafts at once, each seat on its own deck.
function statusLabel(status: MultiplayerRoom['status'], liveDraft = false): string {
  if (status === 'lobby') return L('aguardando', 'waiting', 'esperando')
  if (status === 'drafting') return liveDraft ? L('draft ao vivo', 'live draft', 'draft en vivo') : L('draft em andamento', 'drafting', 'draft en curso')
  if (status === 'ready') return L('todos confirmados', 'all confirmed', 'todos confirmados')
  if (status === 'live') return L('rodada ao vivo', 'live round', 'jornada en vivo')
  return L('encerrada', 'finished', 'cerrada')
}

function ownRoomCompetitionLabel(competition: string): string {
  switch (competition) {
    case 'worldcup':
    case 'worldcup2026':
    case 'brasileirao':
    case 'brasileirao2026':
    case 'english':
    case 'bundesliga':
    case 'seriea':
    case 'ligue1':
    case 'ligamx':
    case 'argentina':
    case 'mls':
    case 'champions':
    case 'libertadores':
    case 'euro':
    case 'copaamerica':
    case 'clubworldcup':
    case 'sudamericana':
      return multiplayerCompetitionLabel(competition)
    default:
      return L('Competição multiplayer', 'Multiplayer competition', 'Competición multijugador')
  }
}

function ownRoomStatusLabel(status: string): string {
  switch (status) {
    case 'lobby':
    case 'drafting':
    case 'ready':
    case 'live':
    case 'finished':
      return statusLabel(status)
    default:
      return L('em andamento', 'in progress', 'en curso')
  }
}

function formationLabel(name: string): string {
  return name.includes('(raiz)') ? name.replace('(raiz)', L('(raiz)', '(old-school)', '(clásico)')) : name
}

function dailyPlayStyleLabel(style: 'defensive' | 'balanced' | 'offensive'): string {
  if (style === 'defensive') return L('Defensivo', 'Defensive', 'Defensivo')
  if (style === 'offensive') return L('Ofensivo', 'Offensive', 'Ofensivo')
  return L('Equilibrado', 'Balanced', 'Equilibrado')
}

type LobbyCompetitionKey = 'worldcup' | 'brasileirao' | 'english' | 'bundesliga' | 'seriea' | 'ligue1' | 'ligamx' | 'argentina' | 'mls' | 'champions' | 'libertadores' | 'sudamericana' | 'euro' | 'clubworldcup' | 'copaamerica'

// The competition cards of the create form, in the design order. The Copa and Brasileirão cards
// open a family: the edition row under the cards selects the exact competition.
const LOBBY_COMPETITION_KEYS: readonly LobbyCompetitionKey[] = [
  'worldcup',
  'brasileirao',
  'english',
  'bundesliga',
  'seriea',
  'ligue1',
  'ligamx',
  'argentina',
  'mls',
  'champions',
  'libertadores',
  'sudamericana',
  'euro',
  'clubworldcup',
  'copaamerica',
]

// The card shows the short label. The full name is the accessible name of the card. Every name goes
// through L(), even when the three languages agree: the native app shows the generic names of
// NATIVE_COMPETITION_NAMES.md through it.
function lobbyCompetitionNames(key: LobbyCompetitionKey): { short: string; full: string } {
  switch (key) {
    case 'worldcup': {
      const name = L('Copa do Mundo', 'World Cup', 'Copa del Mundo')
      return { short: name, full: name }
    }
    case 'brasileirao': {
      const name = L('Brasileirão', 'Brasileirão', 'Brasileirão')
      return { short: name, full: name }
    }
    case 'english': {
      const name = L('Premier League', 'Premier League', 'Premier League')
      return { short: name, full: name }
    }
    case 'bundesliga': {
      const name = L('Bundesliga', 'Bundesliga', 'Bundesliga')
      return { short: name, full: name }
    }
    case 'seriea': {
      const name = L('Serie A', 'Serie A', 'Serie A')
      return { short: name, full: name }
    }
    case 'ligue1': {
      const name = L('Ligue 1', 'Ligue 1', 'Ligue 1')
      return { short: name, full: name }
    }
    case 'ligamx': {
      const name = L('Liga MX', 'Liga MX', 'Liga MX')
      return { short: name, full: name }
    }
    case 'argentina': {
      const name = L('Campeonato Argentino', 'Argentine League', 'Campeonato Argentino')
      return { short: name, full: name }
    }
    case 'mls': {
      const name = L('MLS', 'MLS', 'MLS')
      return { short: name, full: name }
    }
    case 'champions':
      return { short: L('Champions', 'Champions', 'Champions'), full: L('Champions League', 'Champions League', 'Champions League') }
    case 'libertadores':
      return { short: L('Libertadores', 'Libertadores', 'Libertadores'), full: L('Copa Libertadores', 'Copa Libertadores', 'Copa Libertadores') }
    case 'sudamericana': {
      const full = L('Copa Sul-Americana', 'Copa Sudamericana', 'Copa Sudamericana')
      // "Sul-Americana" alone is no alias of src/competitionBranding.ts, so the app would keep it beside
      // the generic full name. The app shows the full generic name on the card instead.
      return { short: isNativeExperience() ? full : L('Sul-Americana', 'Sudamericana', 'Sudamericana'), full }
    }
    case 'euro':
      return { short: L('Eurocopa', 'Euro', 'Eurocopa'), full: L('Eurocopa', 'UEFA Euro', 'Eurocopa') }
    case 'clubworldcup': {
      const name = L('Mundial de Clubes', 'Club World Cup', 'Mundial de Clubes')
      return { short: name, full: name }
    }
    case 'copaamerica': {
      const name = L('Copa América', 'Copa América', 'Copa América')
      return { short: name, full: name }
    }
  }
}

function competitionSeatsLabel(competition: MultiplayerCompetition): string {
  const seats = fmtNum(multiplayerRoomSizes(competition)[0])
  const nations = isWorldCupMultiplayerCompetition(competition) || competition === 'euro' || competition === 'copaamerica'
  return nations
    ? L(`${seats} seleções`, `${seats} teams`, `${seats} selecciones`)
    : L(`${seats} clubes`, `${seats} clubs`, `${seats} clubes`)
}

// The format of each competition, under the competition cards.
function competitionHelperText(competition: MultiplayerCompetition): string {
  if (competition === 'english') return L('Liga completa: 20 clubes. Vagas vazias viram CPU quando o host inicia.', 'Full league: 20 clubs. Empty seats become CPU when the host starts.', 'Liga completa: 20 clubes. Los cupos vacíos se vuelven CPU cuando inicia el host.')
  if (competition === 'bundesliga' || competition === 'ligue1') return L('Liga completa: 18 clubes. Vagas vazias viram CPU quando o host inicia.', 'Full league: 18 clubs. Empty seats become CPU when the host starts.', 'Liga completa: 18 clubes. Los cupos vacíos se vuelven CPU cuando inicia el host.')
  if (competition === 'seriea') return L('Liga completa: 20 clubes. Vagas vazias viram CPU quando o host inicia.', 'Full league: 20 clubs. Empty seats become CPU when the host starts.', 'Liga completa: 20 clubes. Los cupos vacíos se vuelven CPU cuando inicia el host.')
  if (competition === 'brasileirao2026') return L('Brasileirão 2026: 20 clubes atuais. Vagas vazias viram CPU quando o host inicia.', 'Brasileirão 2026: 20 current clubs. Empty seats become CPU when the host starts.', 'Brasileirão 2026: 20 clubes actuales. Los cupos vacíos se vuelven CPU cuando inicia el host.')
  if (competition === 'ligamx') return L('Liga MX: 18 clubes, turno único e os 8 melhores na liguilla de ida e volta.', 'Liga MX: 18 clubs, one league round and the top 8 in a two-legged liguilla.', 'Liga MX: 18 clubes, una rueda y los 8 mejores en la liguilla de ida y vuelta.')
  if (competition === 'argentina') return L('Campeonato Argentino: 30 clubes em duas zonas; os 8 melhores de cada zona no mata-mata de jogo único.', 'Argentine League: 30 clubs in two zones; the top 8 of each zone in a single-game knockout.', 'Campeonato Argentino: 30 clubes en dos zonas; los 8 mejores de cada zona en la eliminatoria a partido único.')
  if (competition === 'mls') return L('MLS: 30 clubes em duas conferências; os 8 melhores de cada uma nos playoffs de jogo único.', 'MLS: 30 clubs in two conferences; the top 8 of each in single-game play-offs.', 'MLS: 30 clubes en dos conferencias; los 8 mejores de cada una en playoffs a partido único.')
  if (competition === 'brasileirao_knockout') return L('Brasileirão 2002: 26 times, turno único e os 8 melhores no mata-mata.', 'Brasileirão 2002: 26 teams, one league round and the top 8 in the knockout stage.', 'Brasileirão 2002: 26 equipos, una rueda y los 8 mejores en la fase eliminatoria.')
  if (competition === 'copadobrasil') return L('Copa do Brasil: 64 clubes em entrada escalonada, com os gigantes chegando na 5ª fase.', 'Copa do Brasil: 64 clubs enter in stages, with the giants joining in round 5.', 'Copa de Brasil: 64 clubes entran por etapas, con los grandes llegando en la 5.ª fase.')
  if (competition === 'brasileirao') return L('Campeonato completo: 20 times. Vagas vazias viram CPU quando o host inicia.', 'Full tournament: 20 teams. Empty seats become CPU when the host starts.', 'Torneo completo: 20 equipos. Los cupos vacíos se vuelven CPU cuando inicia el host.')
  if (competition === 'champions') return L('Champions completa: 36 clubes. Vagas vazias viram CPU quando o host inicia.', 'Full Champions: 36 clubs. Empty seats become CPU when the host starts.', 'Champions completa: 36 clubes. Los cupos vacíos se vuelven CPU cuando inicia el host.')
  if (competition === 'euro') return L('Eurocopa completa: 24 seleções. Vagas vazias viram CPU quando o host inicia.', 'Full UEFA Euro: 24 teams. Empty seats become CPU when the host starts.', 'Eurocopa completa: 24 selecciones. Los cupos vacíos se vuelven CPU cuando inicia el host.')
  if (competition === 'copaamerica') return L('Copa América completa: 16 seleções. Vagas vazias viram CPU quando o host inicia.', 'Full Copa América: 16 teams. Empty seats become CPU when the host starts.', 'Copa América completa: 16 selecciones. Los cupos vacíos se vuelven CPU cuando inicia el host.')
  if (competition === 'clubworldcup') return L('Copa do Mundo de Clubes completo: 32 clubes. Vagas vazias viram CPU quando o host inicia.', 'Full Club World Cup: 32 clubs. Empty seats become CPU when the host starts.', 'Copa Mundial de Clubes completo: 32 clubes. Los cupos vacíos se vuelven CPU cuando inicia el host.')
  if (competition === 'sudamericana') return L('Copa Sul-Americana: 32 clubes em 8 grupos. O 1º vai às oitavas; 2º e 3º jogam a repescagem. Vagas vazias viram CPU quando o host inicia.', 'Copa Sudamericana: 32 clubs in 8 groups. Group winners go to the round of 16; 2nd and 3rd play a play-off. Empty seats become CPU when the host starts.', 'Copa Sudamericana: 32 clubes en 8 grupos. El 1º va a octavos; 2º y 3º juegan el repechaje. Los cupos vacíos se vuelven CPU cuando inicia el host.')
  if (competition === 'libertadores') return L('Libertadores completa: 32 clubes. Vagas vazias viram CPU quando o host inicia.', 'Full Libertadores: 32 clubs. Empty seats become CPU when the host starts.', 'Libertadores completa: 32 clubes. Los cupos vacíos se vuelven CPU cuando inicia el host.')
  if (competition === 'worldcup2026') return L('Copa 2026 completa: 48 seleções. Vagas vazias viram CPU quando o host inicia.', 'Full 2026 cup: 48 teams. Empty seats become CPU when the host starts.', 'Copa 2026 completa: 48 selecciones. Los cupos vacíos se vuelven CPU cuando inicia el host.')
  return L('Copa completa: 48 seleções. Vagas vazias viram CPU quando o host inicia.', 'Full cup: 48 teams. Empty seats become CPU when the host starts.', 'Copa completa: 48 selecciones. Los cupos vacíos se vuelven CPU cuando inicia el host.')
}

// The live line above the lobby title. Before the first list arrives the line shows no number.
function openRoomsLabel(count: number | null): string {
  if (count == null) return L('Salas ao vivo', 'Live rooms', 'Salas en vivo')
  if (count === 0) return L('Nenhuma sala aberta agora', 'No open room right now', 'Ninguna sala abierta ahora')
  if (count === 1) return L('1 sala aberta agora', '1 open room right now', '1 sala abierta ahora')
  const n = fmtNum(count)
  return L(`${n} salas abertas agora`, `${n} open rooms right now`, `${n} salas abiertas ahora`)
}

// The public board shows these rooms first. "See all" opens the rest.
const PUBLIC_BOARD_OPEN_LIMIT = 5
const PUBLIC_BOARD_ACTIVE_LIMIT = 3
// A phone shows this many active seats before "Todas" (the nth-child rule of MultiplayerLobby.css).
const SAVED_ROOMS_PHONE_LIMIT = 2

function multiplayerErrorCode(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export type ParsedChatBanError = { bannedUntil: string | null }

export function parseChatBanError(error: unknown): ParsedChatBanError | null {
  const code = multiplayerErrorCode(error)
  if (code === 'chat_banned') return { bannedUntil: null }
  if (!code.startsWith('chat_banned:')) return null
  const rawExpiry = code.slice('chat_banned:'.length)
  const expiryMs = Date.parse(rawExpiry)
  return { bannedUntil: Number.isFinite(expiryMs) ? new Date(expiryMs).toISOString() : null }
}

function chatBanErrorMessage(error: ParsedChatBanError): string {
  if (error.bannedUntil === null) {
    return L(
      'Você está proibido de usar o chat permanentemente.',
      'You are permanently banned from using the chat.',
      'Tienes prohibido usar el chat permanentemente.',
    )
  }
  const lang = getLang()
  const locale = lang === 'pt' ? 'pt-BR' : lang === 'es' ? 'es-ES' : 'en-US'
  const until = new Date(error.bannedUntil).toLocaleString(locale, {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
  return L(
    `Você está proibido de usar o chat até ${until}.`,
    `You are banned from using the chat until ${until}.`,
    `Tienes prohibido usar el chat hasta ${until}.`,
  )
}

function spectatorOfferReason(error: unknown): 'full' | 'started' | null {
  const raw = multiplayerErrorCode(error)
  if (raw === 'room-full') return 'full'
  if (raw === 'room-already-started') return 'started'
  return null
}

function spectatorOfferMessage(reason: 'full' | 'started'): string {
  if (reason === 'full') {
    return L(
      'A sala está cheia. Você pode assistir sem ocupar vaga.',
      'The room is full. You can watch without taking a seat.',
      'La sala está llena. Puedes mirar sin ocupar cupo.',
    )
  }
  return L(
    'A sala já começou. Você pode assistir ao vivo.',
    'The room has already started. You can watch live.',
    'La sala ya empezó. Puedes mirar en vivo.',
  )
}

function multiplayerPenaltyIncidentText(incident: MultiplayerMatchIncident, mySide: 'home' | 'away'): string {
  if (!incident.penalty || !incident.team || !incident.taker) return incident.text
  const ours = incident.team === mySide
  if (incident.penalty === 'call') {
    return ours
      ? L(
          `PÊNALTI! ${incident.taker} ajeita a bola...`,
          `PENALTY! ${incident.taker} places the ball...`,
          `¡PENAL! ${incident.taker} acomoda la pelota...`,
        )
      : L(
          `PÊNALTI CONTRA! ${incident.taker} vai pra bola...`,
          `PENALTY AGAINST! ${incident.taker} steps up...`,
          `¡PENAL EN CONTRA! ${incident.taker} va al balón...`,
        )
  }
  if (incident.penalty === 'scored') {
    return ours
      ? L(
          `${incident.taker} bate... GOOOOOL!`,
          `${incident.taker} steps up... GOOOAL!`,
          `${incident.taker} le pega... ¡GOOOOL!`,
        )
      : L(
          `${incident.taker} bate... gol deles.`,
          `${incident.taker} strikes... they score.`,
          `${incident.taker} remata... gol de ellos.`,
        )
  }
  return ours
    ? L(
        `${incident.taker} bate... PERDEEEU!`,
        `${incident.taker} steps up... MISSES!`,
        `${incident.taker} le pega... ¡FALLÓ!`,
      )
    : L(
        `${incident.taker} bate... PRA FORA!`,
        `${incident.taker} strikes... WIDE!`,
        `${incident.taker} remata... ¡AFUERA!`,
      )
}

function liveClockFrom(createdAt: string, speed: MultiplayerLiveSpeed, duration = 90, now = Date.now(), fixture?: MultiplayerLiveFixture | null): number {
  const created = Date.parse(createdAt)
  if (!Number.isFinite(created)) return 0
  let elapsed = Math.max(0, now - created)
  const tickMs = multiplayerLiveTickMs(speed)
  const maxClock = Math.max(90, duration)
  const holds = new Map((fixture ? multiplayerFixtureHoldEvents(fixture) : []).map((event) => [event.minute, event.holdMs]))
  let clock = 0
  while (clock < maxClock) {
    if (elapsed < tickMs) break
    elapsed -= tickMs
    clock += 1
    const holdMs = holds.get(clock) ?? 0
    if (elapsed < holdMs) break
    elapsed -= holdMs
  }
  return clock
}

function liveFixtureNote(fixture: Pick<MultiplayerLiveFixture, 'groupId' | 'tieLeg' | 'note' | 'duration' | 'penaltyHomeGoals' | 'penaltyAwayGoals' | 'aggregateHomeGoals' | 'aggregateAwayGoals' | 'shootout'>, final: boolean, clock: number): string {
  const parts: string[] = []
  if (fixture.groupId) parts.push(`Grupo ${fixture.groupId}`)
  if (fixture.tieLeg === 1) parts.push(L('ida', '1st leg', 'ida'))
  if (fixture.tieLeg === 2) parts.push(L('volta', '2nd leg', 'vuelta'))
  if (final && fixture.aggregateHomeGoals != null && fixture.aggregateAwayGoals != null) {
    parts.push(L(`agg. ${fixture.aggregateHomeGoals}-${fixture.aggregateAwayGoals}`, `agg. ${fixture.aggregateHomeGoals}-${fixture.aggregateAwayGoals}`, `global ${fixture.aggregateHomeGoals}-${fixture.aggregateAwayGoals}`))
  }
  const shown = shootoutKicksShown(fixture, clock)
  const settled = multiplayerFixtureBroadcastComplete(fixture as MultiplayerLiveFixture, clock)
  if ((fixture.shootout?.length ?? 0) > 0 && clock >= fixtureMatchDuration(fixture)) {
    const pens = final && fixture.penaltyHomeGoals != null && fixture.penaltyAwayGoals != null
      ? { home: fixture.penaltyHomeGoals, away: fixture.penaltyAwayGoals }
      : shootoutScoreAt(fixture, shown)
    parts.push(L(`Pênaltis ${pens.home}-${pens.away}`, `Pens ${pens.home}-${pens.away}`, `Penales ${pens.home}-${pens.away}`))
  }
  else if (final && settled && fixture.note === 'prorrogacao') parts.push(L('prorrog.', 'a.e.t.', 'prórroga'))
  else if (!final && settled && (fixture.duration ?? 90) > 90) parts.push(L('prorrog.', 'extra time', 'prórroga'))
  return parts.join(' · ')
}

// The seat has nothing left to play: knocked out, or any seat but the champion's once the room ends.
// That includes every seat of a finished league room, which readies itself like after any final.
function isPlayerCampaignOver(liveState: MultiplayerLiveState | null, playerId: string | undefined): boolean {
  if (!liveState || !playerId || liveState.phase === 'league') return false
  if (liveState.championPlayerId === playerId) return false
  if (liveState.eliminatedPlayerIds?.includes(playerId)) return true
  if (liveState.advancingPlayerIds?.length) return !liveState.advancingPlayerIds.includes(playerId)
  if (liveState.tournamentComplete) return liveState.championPlayerId !== playerId
  return false
}

// The seat was knocked out. A league room (isMultiplayerLeagueRoom: brasileirao, brasileirao2026,
// english or a Weekend league16 room) knocks nobody out, not even when it ends; the copy names each
// seat's final place in the table instead (multiplayerLeagueFinalPlace).
function isPlayerEliminated(liveState: MultiplayerLiveState | null, playerId: string | undefined, leagueRoom: boolean): boolean {
  return !leagueRoom && isPlayerCampaignOver(liveState, playerId)
}

type MultiplayerLegLabel = {
  stage: string
  separator: '—' | '·'
  leg: 'ida' | 'volta'
}

function multiplayerLegLabel(label: string): MultiplayerLegLabel | null {
  const match = /^(.*?)\s*([—·])\s*(ida|volta)$/i.exec(label.trim())
  if (!match) return null
  return {
    stage: match[1].trim(),
    separator: match[2] as MultiplayerLegLabel['separator'],
    leg: match[3].toLowerCase() as MultiplayerLegLabel['leg'],
  }
}

// The server labels the stage after the groups 'play-off' in a Copa Sudamericana room and in a
// Champions League room. The Copa Sudamericana calls it what the solo game does (stageLabel in
// src/engine/season.ts: Repescagem, Knockout play-off, Repechaje), like the description of the room.
function soloPlayoffStageName(competition: MultiplayerCompetition | undefined): string | null {
  return competition === 'sudamericana' ? stageLabel('playoff') : null
}

function localizedMultiplayerStageLabel(label: string, competition?: MultiplayerCompetition): string | null {
  switch (label.trim().toLowerCase()) {
    case 'groups': return L(label, 'Group stage', 'Fase de grupos')
    case 'grupos': return L(label, 'Groups', 'Grupos')
    case 'fase de liga': return L(label, 'League phase', 'Fase de liga')
    case 'play-off': return soloPlayoffStageName(competition) ?? L(label, 'Play-off', 'Play-off')
    case '16 avos': return L(label, 'Round of 32', 'Dieciseisavos')
    case 'oitavas': return L(label, 'Round of 16', 'Octavos')
    case 'quartas': return L(label, 'Quarter-finals', 'Cuartos')
    case 'semis':
    case 'semifinais': return L(label, 'Semi-finals', 'Semifinales')
    case 'semifinal': return L(label, 'Semi-final', 'Semifinal')
    case 'final': return L(label, 'Final', 'Final')
    case 'campeão definido': return L(label, 'Champion decided', 'Campeón definido')
    default: return null
  }
}

function localizedMultiplayerRoundLabel(label: string, competition?: MultiplayerCompetition): string {
  const trimmed = label.trim()
  const round = /^Rodada\s+(\d+)$/i.exec(trimmed)
  if (round) return L(label, `Round ${round[1]}`, `Jornada ${round[1]}`)

  const leagueRound = /^Fase de liga\s*·\s*(\d+)(?:ª|a)?\s+rodada$/i.exec(trimmed)
  if (leagueRound) return L(label, `League phase · Round ${leagueRound[1]}`, `Fase de liga · Jornada ${leagueRound[1]}`)

  const groupRound = /^Grupos\s*·\s*(\d+)(?:ª|a)?\s+rodada$/i.exec(trimmed)
  if (groupRound) return L(label, `Group stage · Round ${groupRound[1]}`, `Fase de grupos · Jornada ${groupRound[1]}`)

  const leg = multiplayerLegLabel(trimmed)
  if (leg) {
    const stage = localizedMultiplayerStageLabel(leg.stage, competition)
    if (stage) {
      const legLabel = leg.leg === 'ida' ? L('ida', '1st leg', 'ida') : L('volta', '2nd leg', 'vuelta')
      return `${stage} ${leg.separator} ${legLabel}`
    }
  }

  return localizedMultiplayerStageLabel(trimmed, competition) ?? label
}

export function multiplayerRailLabel(label: string, competition?: MultiplayerCompetition): string {
  const leg = multiplayerLegLabel(label)
  if (leg) return `${localizedMultiplayerStageLabel(leg.stage, competition) ?? leg.stage} (${leg.leg === 'ida' ? '1/2' : '2/2'})`
  return localizedMultiplayerRoundLabel(label, competition)
}

function localizedEliminationLabel(label: string, competition?: MultiplayerCompetition): string {
  const trimmed = label.trim()
  const leg = multiplayerLegLabel(trimmed)
  if (leg) {
    const stage = localizedEliminationLabel(leg.stage, competition)
    if (stage !== leg.stage) {
      const legLabel = leg.leg === 'ida' ? L('ida', '1st leg', 'ida') : L('volta', '2nd leg', 'vuelta')
      return `${stage} ${leg.separator} ${legLabel}`
    }
  }
  switch (trimmed.toLowerCase()) {
    case 'groups':
    case 'grupos': return L('na fase de grupos', 'in the group stage', 'en la fase de grupos')
    case 'fase de liga': return L('na fase de liga', 'in the league phase', 'en la fase de liga')
    case 'play-off': {
      // "Você caiu na repescagem", as the solo game says it (stagePhrase in src/shareMeta.ts).
      const solo = soloPlayoffStageName(competition)?.toLowerCase()
      return solo ? L(`na ${solo}`, `in the ${solo}`, `en el ${solo}`) : L('no play-off', 'in the play-off', 'en el play-off')
    }
    case '16 avos': return L('nos 16 avos', 'in the round of 32', 'en dieciseisavos')
    case 'oitavas': return L('nas Oitavas', 'in the round of 16', 'en octavos')
    case 'quartas': return L('nas Quartas', 'in the quarter-finals', 'en cuartos')
    case 'semis':
    case 'semifinais':
    case 'semifinal': return L('na Semifinal', 'in the semi-final', 'en semifinales')
    case 'final': return L('na Final', 'in the final', 'en la final')
    default: return label
  }
}

function eliminationStageLabel(liveState: MultiplayerLiveState, playerId: string | undefined, competition: MultiplayerCompetition | undefined): string {
  if (playerId && liveState.eliminationLabels?.[playerId]) return localizedEliminationLabel(liveState.eliminationLabels[playerId], competition)
  if (liveState.humanEliminationLabel) return localizedEliminationLabel(liveState.humanEliminationLabel, competition)
  if (liveState.humanEliminationPhase === 'groups') return localizedEliminationLabel('groups')
  if (liveState.phase === 'groups') return localizedEliminationLabel('groups')
  const label = liveState.label || L('mata-mata', 'knockout', 'eliminatoria')
  const localized = localizedEliminationLabel(label, competition)
  return localized === label ? L(`em ${label}`, `in ${label}`, `en ${label}`) : localized
}

function eliminationNotice(liveState: MultiplayerLiveState | null, playerId: string | undefined, leagueRoom: boolean, competition: MultiplayerCompetition | undefined): string | null {
  // A league knocks nobody out; the headline names the final place instead.
  if (!liveState || !isPlayerEliminated(liveState, playerId, leagueRoom)) return null
  const stage = eliminationStageLabel(liveState, playerId, competition)
  const champion = liveState.championName
  if (champion) {
    return L(
      `Você caiu ${stage}. O campeão foi ${champion}.`,
      `You went out ${stage}. ${champion} won it.`,
      `Caíste ${stage}. El campeón fue ${champion}.`,
    )
  }
  return L(
    `Você caiu ${stage}. Pode acompanhar o resto da sala ao vivo.`,
    `You went out ${stage}. You can keep watching the room live.`,
    `Caíste ${stage}. Puedes seguir viendo la sala en vivo.`,
  )
}

type PendingRoomEvent = {
  roundKey: string
  event: MultiplayerRoomEvent & { userKey?: string | null }
}

type SpectateOffer = {
  code: string
  reason: 'full' | 'started'
}

type MultiplayerSavedRoom = {
  code: string
  competition?: string
  capacity?: number
  status?: string
  session: MultiplayerSession | null
}

async function abandonRoomSeat(code: string, saved: MultiplayerSession | null): Promise<void> {
  const res = await multiplayerRequest('leave_room', saved
    ? {
        code,
        playerId: saved.playerId,
        playerToken: saved.playerToken,
        abandon: true,
      }
    : { code, abandon: true })
  if (!res.ok && !isExpiredMultiplayerSessionError(res.error)) {
    throw new Error(res.error ?? 'leave-room-failed')
  }
}

function roomEventRoundKey(roomId: string | undefined, liveState: Pick<MultiplayerLiveState, 'roundNumber' | 'createdAt'> | null | undefined): string | null {
  return roomId && liveState ? `${roomId}:${liveState.roundNumber}:${liveState.createdAt}` : null
}

// The first snapshot of a room has no predecessor. This baseline removes the eliminations and the
// gift notices, so the chat shows the ones that already exist when the player opens the room.
function initialTransitionSnapshot(snapshot: MultiplayerSnapshot): MultiplayerSnapshot | null {
  const liveState = snapshot.room.live_state
  const hasEliminations = !!liveState?.eliminatedPlayerIds?.length
  const hasGifts = multiplayerGiftEvents(snapshot).length > 0
  if (!hasEliminations && !hasGifts) return null
  const baseline = hasGifts ? withoutMultiplayerGiftEvents(snapshot) : snapshot
  if (!liveState || !hasEliminations) return baseline
  return {
    ...baseline,
    room: {
      ...baseline.room,
      live_state: {
        ...liveState,
        eliminatedPlayerIds: [],
      },
    },
  }
}

const BROADCAST_COMMENTARY_MIN_ROWS = 8
const BROADCAST_COMMENTARY_MAX_ROWS = 14
const BROADCAST_SHOOTOUT_RESERVED_ROWS = 6

function broadcastCommentaryRows(fixture: MultiplayerLiveFixture, hasMe: boolean): number {
  const visibleGoalRows = (fixture.events ?? []).filter((event) => !event.penalty).length
  const incidentRows = fixture.incidents?.length ?? 0
  const feedRows = Math.max(1, visibleGoalRows + incidentRows)
  const extraTimeRows = fixtureMatchDuration(fixture) > 90 ? 1 : 0
  const shootoutRows = (fixture.shootout?.length ?? 0) > 0 ? BROADCAST_SHOOTOUT_RESERVED_ROWS : 0
  const finalRows = (fixture.note === 'prorrogacao' ? 1 : 0) + (hasMe && fixture.winnerPlayerId ? 1 : 0)
  return Math.min(
    BROADCAST_COMMENTARY_MAX_ROWS,
    Math.max(BROADCAST_COMMENTARY_MIN_ROWS, feedRows + extraTimeRows + shootoutRows + finalRows),
  )
}

function broadcastCommentaryStyle(rows = BROADCAST_COMMENTARY_MIN_ROWS): CSSProperties {
  return {
    '--broadcast-commentary-rows': String(rows),
    '--broadcast-commentary-height': `${rows * 1.58}em`,
  } as CSSProperties
}

// Whose broadcast holds the round. A seated player's actions wait only for their own fixture: a match
// they watch after their own has ended never closes Ready, and a seat with no fixture this round waits
// for none. A spectator has no actions, and the match they watch keeps its ending on screen.
function presentationGatesFixture(
  liveState: Pick<MultiplayerLiveState, 'fixtures'>,
  fixtureId: string,
  seatPlayerId: string | null | undefined,
): boolean {
  if (!seatPlayerId) return true
  const fixture = liveState.fixtures.find((f) => f.id === fixtureId)
  return !!fixture && (fixture.homePlayerId === seatPlayerId || fixture.awayPlayerId === seatPlayerId)
}

function renderBroadcastFixture(
  fixture: MultiplayerLiveFixture,
  meId: string | undefined,
  clock: number,
  label: string,
  options: { room: Pick<MultiplayerRoom, 'id' | 'seed' | 'settings'>; speed: MultiplayerLiveSpeed; spectator?: boolean; playSounds?: boolean; onPresentation?: (fixtureId: string, state: MultiplayerPresentationState | null) => void; memberIds?: Set<string>; adminIds?: Set<string>; patronIds?: Set<string>; players?: MultiplayerPlayer[]; competition?: MultiplayerCompetition },
) {
  const hasMe = !!meId && (fixture.homePlayerId === meId || fixture.awayPlayerId === meId)
  const perspectiveHome = hasMe ? fixture.homePlayerId === meId : true
  const mySide = perspectiveHome ? 'home' : 'away'
  const duration = fixtureMatchDuration(fixture)
  const final = multiplayerFixtureBroadcastComplete(fixture, clock)
  const shownKicks = shootoutKicksShown(fixture, clock)
  const penaltyScore = shootoutScoreAt(fixture, final ? (fixture.shootout?.length ?? 0) : shownKicks)
  const score = scoreAt(fixture, clock)
  const homeMember = options.memberIds?.has(fixture.homePlayerId)
  const awayMember = options.memberIds?.has(fixture.awayPlayerId)
  const homeAdmin = options.adminIds?.has(fixture.homePlayerId)
  const awayAdmin = options.adminIds?.has(fixture.awayPlayerId)
  const homePatron = options.patronIds?.has(fixture.homePlayerId)
  const awayPatron = options.patronIds?.has(fixture.awayPlayerId)
  const homePlayer = options.players?.find(player => player.id === fixture.homePlayerId)
  const awayPlayer = options.players?.find(player => player.id === fixture.awayPlayerId)
  const showViewerTag = hasMe && !options.spectator
  const localizedRoundLabel = localizedMultiplayerRoundLabel(label, options.competition)
  const localizedExitLabel = localizedEliminationLabel(label, options.competition)
  return (
    <MultiplayerBroadcast
      key={`${options.room.id}:${fixture.id}`}
      fixture={fixture}
      homePatron={homePatron}
      awayPatron={awayPatron}
      seed={options.room.seed}
      formationId={multiplayerPlayerFormationId(homePlayer, options.room)}
      speed={options.speed}
      homeIdentity={effectiveClubIdentity(homePlayer?.club_identity, !!homeMember, !!homePatron)}
      awayIdentity={effectiveClubIdentity(awayPlayer?.club_identity, !!awayMember, !!awayPatron)}
      meId={meId}
      clock={clock}
      clockLabel={broadcastClockLabel(fixture, clock)}
      duration={duration}
      final={final}
      shownKicks={shownKicks}
      penaltyScore={penaltyScore}
      score={score}
      localizedRoundLabel={localizedRoundLabel}
      localizedExitLabel={localizedExitLabel}
      isFinal={label === 'Final'}
      hasMe={hasMe}
      perspectiveHome={perspectiveHome}
      mySide={mySide}
      style={broadcastCommentaryStyle(broadcastCommentaryRows(fixture, hasMe))}
      homeLabel={broadcastTeamLabel(
        fixture.homeName,
        homeMember,
        homeAdmin,
        showViewerTag && mySide === 'home' ? L('você', 'you', 'tú') : null,
        homePatron,
      )}
      awayLabel={broadcastTeamLabel(
        fixture.awayName,
        awayMember,
        awayAdmin,
        showViewerTag && mySide === 'away' ? L('você', 'you', 'tú') : null,
        awayPatron,
      )}
      incidentText={multiplayerPenaltyIncidentText}
      playSounds={!!options.playSounds && hasMe && !options.spectator}
      onPresentation={options.onPresentation}
    />
  )
}

function playerName(players: MultiplayerPlayer[], playerId: string): string {
  return players.find((player) => player.id === playerId)?.display_name ?? playerId.slice(0, 6)
}


function profileNameContent(
  displayName: string,
  userKey: unknown,
  onOpenProfile?: (userKey: string) => void,
): ReactNode {
  if (!onOpenProfile || !isValidUserKey(userKey)) return displayName
  return (
    <button
      type="button"
      className="link-btn"
      aria-label={L(`abrir perfil de ${displayName}`, `open ${displayName}'s profile`, `abrir perfil de ${displayName}`)}
      onClick={(event) => {
        event.stopPropagation()
        onOpenProfile(userKey)
      }}
    >
      {displayName}
    </button>
  )
}

function seatNameLabel(
  player: MultiplayerPlayer,
  isHost: boolean,
): ReactNode {
  const showMemberBadge = player.is_member && !player.is_admin
  // The name is the player's own text: it hyphenates as Portuguese in every UI language (GameEditorial.css).
  return (
    <span className={`team-name-label seat-name-label ${player.is_member ? 'is-member' : ''} ${player.is_patron ? 'is-patron' : ''} ${player.is_admin ? 'is-admin' : ''}`}>
      <span className="seat-name-line">
        <span className="team-name-copy" lang="pt-BR">
          {player.display_name}
        </span>
        {player.is_member && <span className="member-flourish" aria-hidden="true">✦</span>}
      </span>
      {(showMemberBadge || player.is_admin || isHost) && (
        <span className="seat-badge-row">
          {showMemberBadge && <MembershipBadge tier={membershipTier(player)} />}
          {player.is_admin && <span className="admin-badge">ADMIN</span>}
          {isHost && <span className="host-badge">HOST</span>}
        </span>
      )}
    </span>
  )
}

function largeDisplayNameLabel(
  name: ReactNode,
  options: {
    className: string
    copyClassName: string
    isMember?: boolean
    isPatron?: boolean
    isAdmin?: boolean
    viewerTag?: ReactNode
  },
): ReactNode {
  const showMemberBadge = options.isMember && !options.isAdmin
  return (
    <span className={`large-display-name ${options.className} ${options.isMember ? 'is-member' : ''} ${options.isPatron ? 'is-patron' : ''} ${options.isAdmin ? 'is-admin' : ''}`}>
      <span className="large-display-name-line">
        {options.isMember && <span className="member-flourish large-display-flourish" aria-hidden="true">✦</span>}
        <span className={`large-display-name-copy ${options.copyClassName}`}>{name}</span>
        {showMemberBadge && (
          <MembershipBadge
            tier={membershipTier({ is_member: options.isMember, is_patron: options.isPatron })}
            className="large-display-badge"
          />
        )}
        {options.isAdmin && <span className="admin-badge large-display-badge">ADMIN</span>}
      </span>
      {options.viewerTag && <span className="large-display-viewer-tag">{options.viewerTag}</span>}
    </span>
  )
}

function rosterAverage(player: MultiplayerPlayer): number | null {
  if (Number.isFinite(player.average)) return Math.round(Number(player.average))
  const ratings = (player.xi ?? []).map((entry) => entry.overall).filter((value) => Number.isFinite(value))
  if (!ratings.length) return null
  return Math.round(ratings.reduce((sum, value) => sum + value, 0) / ratings.length)
}

function multiplayerRosterRevealReady(status: MultiplayerRoom['status'] | undefined): boolean {
  return status === 'ready' || status === 'live' || status === 'finished'
}

/** Why the squad panel has no squad to show. */
function rosterHiddenNote(revealReady: boolean): string {
  return revealReady
    ? L('elenco indisponível no momento', 'squad unavailable right now', 'plantilla no disponible ahora')
    : L('elenco revelado após o draft', 'squad revealed after the draft', 'plantilla revelada después del draft')
}

function renderRosterPlaceholderPanel(message: string) {
  return (
    <section className="paper-panel multiplayer-roster-panel multiplayer-roster-placeholder-panel">
      <div>
        <p className="kicker">{L('elenco', 'roster', 'plantilla')}</p>
        <h2>{L('Elenco', 'Roster', 'Plantilla')}</h2>
        <p className="multiplayer-roster-placeholder">{message}</p>
      </div>
    </section>
  )
}

function renderRosterPanel(
  rosterPlayers: MultiplayerPlayer[],
  selectedPlayer: MultiplayerPlayer | null,
  meId: string | undefined,
  onSelect: (playerId: string) => void,
  revealReady: boolean,
  encyclopedia: boolean,
) {
  // While the room is still drafting, the server redacts every other player's XI
  // (xi: null). Only the viewer's own confirmed roster may render; everyone else
  // gets an explicit notice instead of a broken/empty list.
  const visiblePlayers = revealReady
    ? rosterPlayers.filter((player) => Array.isArray(player.xi) && player.xi.length > 0)
    : rosterPlayers.filter((player) => player.id === meId && Array.isArray(player.xi) && player.xi.length > 0)
  const activePlayer = revealReady
    ? (selectedPlayer && visiblePlayers.some((player) => player.id === selectedPlayer.id) ? selectedPlayer : visiblePlayers[0] ?? null)
    : visiblePlayers[0] ?? null
  const draftLockNote = L(
    'Os elencos dos outros jogadores ficam disponíveis quando todos terminarem o draft.',
    "Other players' lineups become available once everyone finishes the draft.",
    'Las alineaciones de los demás estarán disponibles cuando todos terminen el draft.',
  )
  if (!activePlayer?.xi?.length) {
    if (!rosterPlayers.length && !selectedPlayer) return null
    return renderRosterPlaceholderPanel(rosterHiddenNote(revealReady))
  }
  const average = rosterAverage(activePlayer)
  return (
    <section className={`paper-panel multiplayer-roster-panel ${activePlayer.is_member ? 'is-member-roster' : ''}`}>
      <div className="panel-title-row">
        <div>
          <p className="kicker">{L('elenco', 'roster', 'plantilla')}</p>
          <h2>{activePlayer.id === meId ? L('Seu elenco', 'Your roster', 'Tu plantilla') : activePlayer.display_name}</h2>
        </div>
        {visiblePlayers.length > 1 && (
          <select
            className="paper-select roster-select"
            value={activePlayer.id}
            onChange={(event) => onSelect(event.target.value)}
            aria-label={L('Ver elenco', 'View roster', 'Ver plantilla')}
          >
            {visiblePlayers.map((player) => (
              <option key={player.id} value={player.id}>
                {player.display_name}{player.id === meId ? ` (${L('você', 'you', 'tú')})` : ''}
              </option>
            ))}
          </select>
        )}
      </div>
      <p className="multiplayer-roster-meta">
        {L('Esquema', 'Formation', 'Formación')} {multiplayerPlayerFormationId(activePlayer)}{!encyclopedia && average != null ? ` · ${L('média', 'avg', 'media')} ${average}` : ''}
      </p>
      <ol className="multiplayer-roster-list">
        {activePlayer.xi.slice(0, 11).map((entry, index) => (
          <li key={`${entry.name}-${index}`}>
            <span className="roster-pos">{entry.pos}</span>
            <strong>{entry.name}</strong>
            {!encyclopedia && <span className="roster-overall">{entry.overall}</span>}
          </li>
        ))}
      </ol>
      {!revealReady && <p className="multiplayer-roster-placeholder">{draftLockNote}</p>}
    </section>
  )
}

function renderNextOpponentChip(nextOpponent: MultiplayerPlayer | null, onSelect: (playerId: string) => void) {
  if (!nextOpponent) return null
  return (
    <button
      type="button"
      className="next-opponent-chip"
      onClick={() => onSelect(nextOpponent.id)}
    >
      {L('Próxima partida contra', 'Next match against', 'Próximo partido contra')} <strong>{nextOpponent.display_name}</strong>
      {nextOpponent.xi?.length ? <span>{L('ver elenco', 'view roster', 'ver plantilla')}</span> : null}
    </button>
  )
}

function multiplayerNextRoundFixtures(
  room: MultiplayerRoom | null,
  players: MultiplayerPlayer[],
  revealKnockout: boolean,
): Array<readonly [MultiplayerPlayer, MultiplayerPlayer]> {
  if (!room) return []
  const seen = new Set<string>()
  const fixtures: Array<readonly [MultiplayerPlayer, MultiplayerPlayer]> = []
  for (const player of players) {
    if (player.draft_status === 'left') continue
    const opponent = nextMultiplayerOpponent(room, players, player.id, { revealKnockout })
    if (!opponent) continue
    const key = [player.id, opponent.id].sort().join(':')
    if (seen.has(key)) continue
    seen.add(key)
    fixtures.push(player.slot_number <= opponent.slot_number ? [player, opponent] : [opponent, player])
  }
  return fixtures.sort((left, right) => left[0].slot_number - right[0].slot_number)
}

function broadcastTeamLabel(
  name: ReactNode,
  isMember?: boolean,
  isAdmin?: boolean,
  viewerTag?: ReactNode,
  isPatron?: boolean,
): ReactNode {
  const className = `broadcast-team-label ${isMember ? 'is-member' : ''} ${isAdmin ? 'is-admin' : ''}`
  return largeDisplayNameLabel(name, {
    className,
    copyClassName: 'broadcast-team-text',
    isMember,
    isPatron,
    isAdmin,
    viewerTag,
  })
}

function finalHeadlineTeamLabel(name: ReactNode, isMember?: boolean, isAdmin?: boolean, isPatron?: boolean): ReactNode {
  return largeDisplayNameLabel(name, {
    className: 'headline-team-label',
    copyClassName: 'headline-team-text',
    isMember,
    isPatron,
    isAdmin,
  })
}

function renderLiveTicker(
  fixtures: MultiplayerLiveFixture[],
  meId: string | undefined,
  clock: MultiplayerFixtureClock,
  options: {
    selectable?: boolean
    selectedFixtureId?: string | null
    onSelect?: (fixture: MultiplayerLiveFixture) => void
    memberIds?: Set<string>
    patronIds?: Set<string>
    adminIds?: Set<string>
  } = {},
) {
  if (fixtures.length === 0) return null
  return (
    <div className="live-ticker" aria-label={L('Outros jogos ao vivo', 'Other live matches', 'Otros partidos en vivo')}>
      {fixtures.map((fixture) => {
        const fixtureClockValue = multiplayerFixtureClock(clock, fixture)
        const score = scoreAt(fixture, fixtureClockValue)
        const final = multiplayerFixtureBroadcastComplete(fixture, fixtureClockValue)
        const homeWinner = final && fixture.winnerPlayerId === fixture.homePlayerId
        const awayWinner = final && fixture.winnerPlayerId === fixture.awayPlayerId
        const note = liveFixtureNote(fixture, final, fixtureClockValue)
        const memberFixture = options.memberIds?.has(fixture.homePlayerId) || options.memberIds?.has(fixture.awayPlayerId)
        const rowClass = [
          'live-ticker-row',
          fixture.homePlayerId === meId || fixture.awayPlayerId === meId ? 'is-me' : '',
          memberFixture ? 'has-member' : '',
          options.selectable ? 'is-selectable' : '',
          options.selectedFixtureId === fixture.id ? 'is-selected' : '',
        ].filter(Boolean).join(' ')
        const row = (
          <>
            <span className={homeWinner ? 'winner' : ''}>{teamNameLabel(fixture.homeName, options.memberIds?.has(fixture.homePlayerId), options.adminIds?.has(fixture.homePlayerId), options.patronIds?.has(fixture.homePlayerId))}</span>
            <strong>{score.home}×{score.away}</strong>
            <span className={awayWinner ? 'winner' : ''}>{teamNameLabel(fixture.awayName, options.memberIds?.has(fixture.awayPlayerId), options.adminIds?.has(fixture.awayPlayerId), options.patronIds?.has(fixture.awayPlayerId))}</span>
            {note && <small>{note}</small>}
          </>
        )
        return options.selectable ? (
          <button
            type="button"
            className={rowClass}
            key={fixture.id}
            aria-pressed={options.selectedFixtureId === fixture.id}
            onClick={() => options.onSelect?.(fixture)}
          >
            {row}
          </button>
        ) : (
          <div className={rowClass} key={fixture.id}>{row}</div>
        )
      })}
    </div>
  )
}

function renderStandingsTable(
  title: ReactNode,
  rows: MultiplayerTableRow[] | undefined,
  players: MultiplayerPlayer[],
  meId: string | undefined,
  markTop = 0,
  note?: string,
) {
  if (!rows?.length) return null
  const headers: StandingsTableCell[] = [
    { content: '#' },
    { content: L('Time', 'Team', 'Equipo'), className: 'name' },
    { content: L('P', 'Pt', 'Pts') },
    { content: L('V', 'W', 'G') },
    { content: L('E', 'D', 'E') },
    { content: L('D', 'L', 'P') },
    { content: L('SG', 'GD', 'DG') },
  ]
  const tableRows: StandingsTableRow[] = rows.map((row, index) => {
    const player = players.find((candidate) => candidate.id === row.playerId)
    return {
      key: row.playerId,
      className: `${row.playerId === meId ? 'me' : ''} ${index < markTop ? 'g8' : ''}`,
      cells: [
        { content: index + 1 },
        {
          className: 'name',
          content: teamNameLabel(player?.display_name ?? playerName(players, row.playerId), player?.is_member, player?.is_admin, player?.is_patron),
        },
        { content: row.pts },
        { content: row.w },
        { content: row.d },
        { content: row.l },
        { content: row.gf - row.ga },
      ],
    }
  })
  return <StandingsCard
    className="multiplayer-table-box multiplayer-standings-box"
    title={title}
    headers={headers}
    rows={tableRows}
    note={note}
  />
}

function applyLiveRowSide(row: MultiplayerTableRow | undefined, goalsFor: number, goalsAgainst: number, sign: 1 | -1) {
  if (!row) return
  row.played += sign
  row.gf += sign * goalsFor
  row.ga += sign * goalsAgainst
  if (goalsFor > goalsAgainst) {
    row.w += sign
    row.pts += sign * 3
  } else if (goalsFor < goalsAgainst) {
    row.l += sign
  } else {
    row.d += sign
    row.pts += sign
  }
}

// Each side on its own: the table of a zone (Argentina, MLS) has only one of the two clubs of a game
// between the zones, and that club's row follows the game like any other.
function applyLiveRowResult(rows: MultiplayerTableRow[], homePlayerId: string, awayPlayerId: string, homeGoals: number, awayGoals: number, sign: 1 | -1) {
  applyLiveRowSide(rows.find((row) => row.playerId === homePlayerId), homeGoals, awayGoals, sign)
  applyLiveRowSide(rows.find((row) => row.playerId === awayPlayerId), awayGoals, homeGoals, sign)
}

function liveTableRows(
  finalRows: MultiplayerTableRow[] | undefined,
  fixtures: MultiplayerLiveFixture[],
  clock: MultiplayerFixtureClock,
  order: string[],
  league: MultiplayerRoom['league'],
  engineVersion?: number,
): MultiplayerTableRow[] | undefined {
  if (!finalRows?.length) return finalRows
  const rows = finalRows.map((row) => ({ ...row }))
  for (const fixture of fixtures) {
    applyLiveRowResult(rows, fixture.homePlayerId, fixture.awayPlayerId, fixture.homeGoals, fixture.awayGoals, -1)
    const liveScore = scoreAt(fixture, multiplayerFixtureClock(clock, fixture))
    applyLiveRowResult(rows, fixture.homePlayerId, fixture.awayPlayerId, liveScore.home, liveScore.away, 1)
  }
  return sortMultiplayerTableRows(rows.map((row) => ({
    ...row,
    played: Math.max(0, row.played),
    w: Math.max(0, row.w),
    d: Math.max(0, row.d),
    l: Math.max(0, row.l),
    gf: Math.max(0, row.gf),
    ga: Math.max(0, row.ga),
    pts: Math.max(0, row.pts),
  })), order, league, engineVersion)
}

function renderScorersTable(scorers: MultiplayerScorerRow[] | undefined, players: MultiplayerPlayer[], meId: string | undefined) {
  if (!scorers?.length) return null
  const headers: StandingsTableCell[] = [
    { content: '#' },
    { content: L('Jogador (dono)', 'Player (owner)', 'Jugador (dueño)'), className: 'name' },
    { content: L('Gols', 'Goals', 'Goles') },
  ]
  const rows: StandingsTableRow[] = scorers.slice(0, 12).map((row, index) => {
    const player = players.find((candidate) => candidate.id === row.playerId)
    return {
      key: `${row.playerId}-${row.scorer}`,
      className: row.playerId === meId ? 'me' : '',
      cells: [
        { content: index + 1 },
        {
          className: 'name',
          content: <>{row.scorer} <span className="ranking-club">({teamNameLabel(playerName(players, row.playerId), player?.is_member, player?.is_admin, player?.is_patron)})</span></>,
        },
        { content: row.goals },
      ],
    }
  })
  return <StandingsCard
    className="multiplayer-table-box multiplayer-scorers-box"
    title={L('Artilharia', 'Top scorers', 'Goleadores')}
    headers={headers}
    rows={rows}
  />
}

function renderMultiplayerScorers(
  liveState: MultiplayerLiveState | null,
  players: MultiplayerPlayer[],
  meId: string | undefined,
  clock?: MultiplayerFixtureClock,
) {
  if (!liveState) return null
  const scorers = revealedMultiplayerScorers(liveState, clock)
  const table = renderScorersTable(scorers, players, meId)
  return table ? <div className="multiplayer-scorers-row">{table}</div> : null
}

function renderAssistsTable(assists: MultiplayerAssistRow[] | undefined, players: MultiplayerPlayer[], meId: string | undefined) {
  if (!assists?.length) return null
  const headers: StandingsTableCell[] = [
    { content: '#' },
    { content: L('Jogador (dono)', 'Player (owner)', 'Jugador (dueño)'), className: 'name' },
    { content: L('Assistências', 'Assists', 'Asistencias') },
  ]
  const rows: StandingsTableRow[] = assists.slice(0, 12).map((row, index) => {
    const player = players.find((candidate) => candidate.id === row.playerId)
    return {
      key: `${row.playerId}-${row.scorer}`,
      className: row.playerId === meId ? 'me' : '',
      cells: [
        { content: index + 1 },
        {
          className: 'name',
          content: <>{row.scorer} <span className="ranking-club">({teamNameLabel(playerName(players, row.playerId), player?.is_member, player?.is_admin, player?.is_patron)})</span></>,
        },
        { content: row.assists },
      ],
    }
  })
  return <StandingsCard
    className="multiplayer-table-box multiplayer-scorers-box"
    title={L('Assistências', 'Assists', 'Asistencias')}
    headers={headers}
    rows={rows}
  />
}

function renderMultiplayerAssists(
  liveState: MultiplayerLiveState | null,
  players: MultiplayerPlayer[],
  meId: string | undefined,
  clock?: MultiplayerFixtureClock,
) {
  if (!liveState) return null
  const assists = sortMultiplayerAssistRows([...(revealedMultiplayerAssists(liveState, clock) ?? [])])
  const table = renderAssistsTable(assists, players, meId)
  return table ? <div className="multiplayer-scorers-row">{table}</div> : null
}

interface MultiplayerRoomRankingProps {
  liveState: MultiplayerLiveState | null
  players: MultiplayerPlayer[]
  meId: string | undefined
  clock?: MultiplayerFixtureClock
}

function MultiplayerRoomRanking({ liveState, players, meId, clock }: MultiplayerRoomRankingProps) {
  const [activeTab, setActiveTab] = useState<'scorers' | 'assists'>('scorers')
  const activeLabel = activeTab === 'scorers'
    ? L('Artilharia', 'Top scorers', 'Goleadores')
    : L('Assistências', 'Assists', 'Asistencias')
  const ranking = activeTab === 'scorers'
    ? renderMultiplayerScorers(liveState, players, meId, clock)
    : renderMultiplayerAssists(liveState, players, meId, clock)

  return (
    <section className="paper-panel multiplayer-room-ranking" aria-labelledby="multiplayer-room-ranking-title">
      <div className="panel-title-row multiplayer-ranking-head">
        <div>
          <p className="kicker">{L('números da competição', 'competition numbers', 'números de la competición')}</p>
          <h2 id="multiplayer-room-ranking-title">{L('Ranking da sala', 'Room ranking', 'Ranking de la sala')}</h2>
        </div>
        <div className="multiplayer-ranking-tabs" role="tablist" aria-label={L('Ranking da sala', 'Room ranking', 'Ranking de la sala')}>
          <button
            type="button"
            className={`chip ${activeTab === 'scorers' ? 'active' : ''}`}
            role="tab"
            aria-selected={activeTab === 'scorers'}
            aria-controls="multiplayer-room-ranking-panel"
            onClick={() => setActiveTab('scorers')}
          >
            {L('Artilharia', 'Top scorers', 'Goleadores')}
          </button>
          <button
            type="button"
            className={`chip ${activeTab === 'assists' ? 'active' : ''}`}
            role="tab"
            aria-selected={activeTab === 'assists'}
            aria-controls="multiplayer-room-ranking-panel"
            onClick={() => setActiveTab('assists')}
          >
            {L('Assistências', 'Assists', 'Asistencias')}
          </button>
        </div>
      </div>
      <div id="multiplayer-room-ranking-panel" role="tabpanel" aria-label={activeLabel}>
        {ranking ?? (
          <div className="multiplayer-scorers-row">
            <aside className="table-box multiplayer-table-box multiplayer-scorers-box multiplayer-ranking-empty">
              <h3>{activeLabel}</h3>
              <p className="muted">
                {activeTab === 'scorers'
                  ? L('Nenhum gol registrado ainda.', 'No goals recorded yet.', 'Aún no hay goles registrados.')
                  : L('Nenhuma assistência registrada ainda.', 'No assists recorded yet.', 'Aún no hay asistencias registradas.')}
              </p>
            </aside>
          </div>
        )}
      </div>
    </section>
  )
}

function renderMultiplayerNextRoundPanel(
  room: MultiplayerRoom,
  nextOpponent: MultiplayerPlayer | null,
  fixtures: Array<readonly [MultiplayerPlayer, MultiplayerPlayer]>,
  meId: string | undefined,
  onSelectRoster: (playerId: string) => void,
  nextRoundLabel: string,
  roundStartMsLeft: number | null,
  liveReadyMsLeft: number | null,
  liveComplete: boolean,
  isSpectating: boolean,
  headToHeadOpponentKey: string | null,
  onToggleHeadToHead: (opponentKey: string) => void,
) {
  const tournamentComplete = room.status === 'finished' || room.live_state?.tournamentComplete === true
  const timerMs = room.status === 'ready'
    ? roundStartMsLeft
    : room.status === 'live' && liveComplete
      ? liveReadyMsLeft
      : null
  return (
    <section className="paper-panel multiplayer-next-round-panel">
      <div className="panel-title-row">
        <div>
          <p className="kicker">{tournamentComplete
            ? L('fim de campeonato', 'tournament complete', 'fin del campeonato')
            : nextRoundLabel || L('agenda da sala', 'room schedule', 'agenda de la sala')}</p>
          <h2>{L('Próxima rodada', 'Next round', 'Próxima jornada')}</h2>
        </div>
        {timerMs != null && (
          <span className="ready-timer">⏱ {formatClock(timerMs)}</span>
        )}
      </div>
      {tournamentComplete ? (
        <p className="muted">{L('Campeonato encerrado. Não há outra rodada.', 'Tournament finished. There is no next round.', 'Campeonato terminado. No hay otra jornada.')}</p>
      ) : (
        <>
          {nextOpponent && (
            <>
              <div className="multiplayer-next-opponent-actions">
                {renderNextOpponentChip(nextOpponent, onSelectRoster)}
                {!nextOpponent.is_cpu && nextOpponent.user_key && (
                  <button
                    type="button"
                    className="btn mini ghost"
                    aria-expanded={headToHeadOpponentKey === nextOpponent.user_key}
                    onClick={() => onToggleHeadToHead(nextOpponent.user_key!)}
                  >
                    {headToHeadOpponentKey === nextOpponent.user_key
                      ? L('Ocultar retrospecto', 'Hide head-to-head', 'Ocultar historial')
                      : L('Ver retrospecto', 'View head-to-head', 'Ver historial')}
                  </button>
                )}
              </div>
              {!nextOpponent.is_cpu && nextOpponent.user_key && headToHeadOpponentKey === nextOpponent.user_key && (
                <MultiplayerHeadToHead
                  opponentKey={nextOpponent.user_key}
                  opponentDisplayName={nextOpponent.display_name}
                  className="multiplayer-next-head-to-head"
                />
              )}
            </>
          )}
          {fixtures.length > 0 ? (
            <div className="live-ticker multiplayer-next-round-fixtures" aria-label={L('Jogos da próxima rodada', 'Next-round fixtures', 'Partidos de la próxima jornada')}>
              {fixtures.map(([left, right]) => (
                <div className={`live-ticker-row ${left.id === meId || right.id === meId ? 'is-me' : ''}`} key={`${left.id}:${right.id}`}>
                  <span>{teamNameLabel(left.display_name, left.is_member, left.is_admin, left.is_patron)}</span>
                  <strong>×</strong>
                  <span>{teamNameLabel(right.display_name, right.is_member, right.is_admin, right.is_patron)}</span>
                </div>
              ))}
            </div>
          ) : !nextOpponent ? (
            <p className="muted">
              {isSpectating
                ? L('O próximo confronto aparece quando a sala o definir.', 'The next fixture appears when the room sets it.', 'El próximo partido aparece cuando la sala lo defina.')
                : room.status === 'live' && !liveComplete
                  ? L('O próximo confronto aparece depois do apito final.', 'The next fixture appears after full time.', 'El próximo partido aparece después del pitazo final.')
                  : L('A sala está definindo os próximos confrontos.', 'The room is setting the next fixtures.', 'La sala está definiendo los próximos partidos.')}
            </p>
          ) : null}
        </>
      )}
    </section>
  )
}

function bracketPenaltyNote(homeGoals: number, awayGoals: number): string {
  return L(`pên. ${homeGoals}-${awayGoals}`, `pens ${homeGoals}-${awayGoals}`, `pen. ${homeGoals}-${awayGoals}`)
}

function bracketExtraTimeNote(): string {
  return L('após prorrog.', 'a.e.t.', 'tras prórroga')
}

function bracketFixtureNote(fixture: MultiplayerBracketFixture): string | null {
  const parts: string[] = []
  if (fixture.tieLeg === 1) parts.push(L('ida', '1st leg', 'ida'))
  if (fixture.tieLeg === 2) parts.push(L('volta', '2nd leg', 'vuelta'))
  if (fixture.aggregateHomeGoals != null && fixture.aggregateAwayGoals != null) {
    parts.push(L(`agg. ${fixture.aggregateHomeGoals}-${fixture.aggregateAwayGoals}`, `agg. ${fixture.aggregateHomeGoals}-${fixture.aggregateAwayGoals}`, `global ${fixture.aggregateHomeGoals}-${fixture.aggregateAwayGoals}`))
  }
  if (fixture.penaltyHomeGoals != null && fixture.penaltyAwayGoals != null) {
    parts.push(bracketPenaltyNote(fixture.penaltyHomeGoals, fixture.penaltyAwayGoals))
  }
  if (fixture.note === 'prorrogacao') parts.push(bracketExtraTimeNote())
  return parts.length ? parts.join(' · ') : null
}

function liveBracketFixture(fixture: MultiplayerLiveFixture, clock: number): MultiplayerBracketFixture {
  const score = scoreAt(fixture, clock)
  const final = multiplayerFixtureBroadcastComplete(fixture, clock)
  const shownKicks = shootoutKicksShown(fixture, clock)
  const inShootout = (fixture.shootout?.length ?? 0) > 0 && clock >= fixtureMatchDuration(fixture)
  const livePens = inShootout ? shootoutScoreAt(fixture, final ? (fixture.shootout?.length ?? 0) : shownKicks) : null
  return {
    id: fixture.id,
    tieId: fixture.tieId ?? null,
    tieLeg: fixture.tieLeg ?? null,
    homePlayerId: fixture.homePlayerId,
    awayPlayerId: fixture.awayPlayerId,
    homeName: fixture.homeName,
    awayName: fixture.awayName,
    homeGoals: score.home,
    awayGoals: score.away,
    regularHomeGoals: fixture.regularHomeGoals ?? null,
    regularAwayGoals: fixture.regularAwayGoals ?? null,
    extraHomeGoals: fixture.extraHomeGoals ?? null,
    extraAwayGoals: fixture.extraAwayGoals ?? null,
    penaltyHomeGoals: livePens?.home ?? null,
    penaltyAwayGoals: livePens?.away ?? null,
    aggregateHomeGoals: final ? fixture.aggregateHomeGoals ?? null : null,
    aggregateAwayGoals: final ? fixture.aggregateAwayGoals ?? null : null,
    duration: fixture.duration ?? 90,
    winnerPlayerId: final ? fixture.winnerPlayerId ?? null : null,
    note: multiplayerLiveBracketNote(fixture, clock, final),
  }
}

function bracketScoreCell(score: number | null | undefined): string {
  return score == null ? '—' : String(score)
}

function isChampionsTwoLegPreviewRound(label: string, competition: MultiplayerCompetition | undefined): boolean {
  return (competition === 'champions' || competition === 'libertadores' || competition === 'sudamericana') && label.trim().toLowerCase() !== 'final'
}

function renderBracketFixture(
  fixture: MultiplayerBracketFixture,
  meId: string | undefined,
  memberIds?: Set<string>,
  adminIds?: Set<string>,
  patronIds?: Set<string>,
  options: { twoLegPreview?: boolean } = {},
) {
  const hasMe = fixture.homePlayerId === meId || fixture.awayPlayerId === meId
  const homeWinner = fixture.winnerPlayerId === fixture.homePlayerId
  const awayWinner = fixture.winnerPlayerId === fixture.awayPlayerId
  const memberTie = memberIds?.has(fixture.homePlayerId) || memberIds?.has(fixture.awayPlayerId)
  const note = bracketFixtureNote(fixture)
  const pendingFixture = fixture.homeGoals == null && fixture.awayGoals == null && !fixture.winnerPlayerId
  if (options.twoLegPreview && pendingFixture) {
    return (
      <BracketTie key={fixture.id} className={`two-leg-tie pending-two-leg-tie ${hasMe ? 'my-tie' : ''} ${memberTie ? 'member-tie' : ''}`}>
        <div className="tie-grid-head" aria-hidden="true">
          <span />
          <span>{L('ida', '1st leg', 'ida')}</span>
          <span>{L('volta', '2nd leg', 'vuelta')}</span>
          <span>{L('agg.', 'agg.', 'global')}</span>
        </div>
        <div className={`tie-team-line ${homeWinner ? 'winner' : ''}`}>
          <span className="tie-team-name">{teamNameLabel(fixture.homeName, memberIds?.has(fixture.homePlayerId), adminIds?.has(fixture.homePlayerId), patronIds?.has(fixture.homePlayerId))}</span>
          <strong className="tie-score-placeholder">{bracketScoreCell(null)}</strong>
          <strong className="tie-score-placeholder">{bracketScoreCell(null)}</strong>
          <strong className="tie-aggregate-score tie-score-placeholder">{bracketScoreCell(null)}</strong>
        </div>
        <div className={`tie-team-line ${awayWinner ? 'winner' : ''}`}>
          <span className="tie-team-name">{teamNameLabel(fixture.awayName, memberIds?.has(fixture.awayPlayerId), adminIds?.has(fixture.awayPlayerId), patronIds?.has(fixture.awayPlayerId))}</span>
          <strong className="tie-score-placeholder">{bracketScoreCell(null)}</strong>
          <strong className="tie-score-placeholder">{bracketScoreCell(null)}</strong>
          <strong className="tie-aggregate-score tie-score-placeholder">{bracketScoreCell(null)}</strong>
        </div>
        {note && <div className="rule-2002">{note}</div>}
      </BracketTie>
    )
  }
  return (
    <BracketTie key={fixture.id} className={`single-leg-tie ${hasMe ? 'my-tie' : ''} ${memberTie ? 'member-tie' : ''}`}>
      <div className={`tie-team-line ${homeWinner ? 'winner' : ''}`}>
        <span className="tie-team-name">{teamNameLabel(fixture.homeName, memberIds?.has(fixture.homePlayerId), adminIds?.has(fixture.homePlayerId), patronIds?.has(fixture.homePlayerId))}</span>
        <strong className="tie-single-score">{bracketScoreCell(fixture.homeGoals)}</strong>
      </div>
      <div className={`tie-team-line ${awayWinner ? 'winner' : ''}`}>
        <span className="tie-team-name">{teamNameLabel(fixture.awayName, memberIds?.has(fixture.awayPlayerId), adminIds?.has(fixture.awayPlayerId), patronIds?.has(fixture.awayPlayerId))}</span>
        <strong className="tie-single-score">{bracketScoreCell(fixture.awayGoals)}</strong>
      </div>
      {note && <div className="rule-2002">{note}</div>}
    </BracketTie>
  )
}

type BracketRoundEntry =
  | { kind: 'fixture'; fixture: MultiplayerBracketFixture }
  | { kind: 'tie'; tieId: string; fixtures: MultiplayerBracketFixture[] }

function bracketRoundEntries(fixtures: MultiplayerBracketFixture[]): BracketRoundEntry[] {
  const entries: BracketRoundEntry[] = []
  const tieEntries = new Map<string, Extract<BracketRoundEntry, { kind: 'tie' }>>()
  for (const fixture of fixtures) {
    if (!fixture.tieId || !fixture.tieLeg) {
      entries.push({ kind: 'fixture', fixture })
      continue
    }
    let entry = tieEntries.get(fixture.tieId)
    if (!entry) {
      entry = { kind: 'tie', tieId: fixture.tieId, fixtures: [] }
      tieEntries.set(fixture.tieId, entry)
      entries.push(entry)
    }
    entry.fixtures.push(fixture)
  }
  return entries
}

function bracketGoalForPlayer(fixture: MultiplayerBracketFixture | undefined, playerId: string): number | null {
  if (!fixture || fixture.homeGoals == null || fixture.awayGoals == null) return null
  if (fixture.homePlayerId === playerId) return fixture.homeGoals
  if (fixture.awayPlayerId === playerId) return fixture.awayGoals
  return null
}

function bracketPenaltyForPlayer(fixture: MultiplayerBracketFixture | undefined, playerId: string): number | null {
  if (!fixture || fixture.penaltyHomeGoals == null || fixture.penaltyAwayGoals == null) return null
  if (fixture.homePlayerId === playerId) return fixture.penaltyHomeGoals
  if (fixture.awayPlayerId === playerId) return fixture.penaltyAwayGoals
  return null
}

function bracketAggregateForPlayer(fixture: MultiplayerBracketFixture | undefined, playerId: string): number | null {
  if (!fixture || fixture.aggregateHomeGoals == null || fixture.aggregateAwayGoals == null) return null
  if (fixture.homePlayerId === playerId) return fixture.aggregateHomeGoals
  if (fixture.awayPlayerId === playerId) return fixture.aggregateAwayGoals
  return null
}

function bracketComputedAggregate(fixtures: MultiplayerBracketFixture[], playerId: string): number | null {
  if (fixtures.length < 2) return null
  let goals = 0
  for (const fixture of fixtures) {
    const legGoals = bracketGoalForPlayer(fixture, playerId)
    if (legGoals == null) return null
    goals += legGoals
  }
  return goals
}

function renderBracketTwoLegTie(fixtures: MultiplayerBracketFixture[], meId: string | undefined, memberIds?: Set<string>, adminIds?: Set<string>, patronIds?: Set<string>) {
  const ordered = [...fixtures].sort((a, b) => (a.tieLeg ?? 0) - (b.tieLeg ?? 0))
  const firstLeg = ordered.find((fixture) => fixture.tieLeg === 1) ?? ordered[0]
  const secondLeg = ordered.find((fixture) => fixture.tieLeg === 2)
  const aggregateFixture = ordered.find((fixture) => fixture.aggregateHomeGoals != null && fixture.aggregateAwayGoals != null)
  const displayFixture = aggregateFixture ?? secondLeg ?? firstLeg
  if (!displayFixture) return null

  const homePlayerId = displayFixture.homePlayerId
  const awayPlayerId = displayFixture.awayPlayerId
  const winnerPlayerId = displayFixture.winnerPlayerId ?? null
  const homeWinner = winnerPlayerId === homePlayerId
  const awayWinner = winnerPlayerId === awayPlayerId
  const hasMe = ordered.some((fixture) => fixture.homePlayerId === meId || fixture.awayPlayerId === meId)
  const memberTie = ordered.some((fixture) => memberIds?.has(fixture.homePlayerId) || memberIds?.has(fixture.awayPlayerId))
  const homeAggregate = bracketAggregateForPlayer(aggregateFixture, homePlayerId) ?? bracketComputedAggregate(ordered, homePlayerId)
  const awayAggregate = bracketAggregateForPlayer(aggregateFixture, awayPlayerId) ?? bracketComputedAggregate(ordered, awayPlayerId)
  const penaltyFixture = [...ordered].reverse().find((fixture) => fixture.penaltyHomeGoals != null && fixture.penaltyAwayGoals != null)
  const homePens = bracketPenaltyForPlayer(penaltyFixture, homePlayerId)
  const awayPens = bracketPenaltyForPlayer(penaltyFixture, awayPlayerId)
  const decidedInExtraTime = ordered.some((fixture) => fixture.note === 'prorrogacao')
  const note = homePens != null && awayPens != null
    ? bracketPenaltyNote(homePens, awayPens)
    : decidedInExtraTime ? bracketExtraTimeNote() : null
  const key = displayFixture.tieId ?? ordered.map((fixture) => fixture.id).join('-')

  return (
    <BracketTie key={key} className={`two-leg-tie ${hasMe ? 'my-tie' : ''} ${memberTie ? 'member-tie' : ''}`}>
      <div className="tie-grid-head" aria-hidden="true">
        <span />
        <span>{L('ida', '1st leg', 'ida')}</span>
        <span>{L('volta', '2nd leg', 'vuelta')}</span>
        <span>{L('agg.', 'agg.', 'global')}</span>
      </div>
      <div className={`tie-team-line ${homeWinner ? 'winner' : ''}`}>
        <span className="tie-team-name">{teamNameLabel(displayFixture.homeName, memberIds?.has(homePlayerId), adminIds?.has(homePlayerId), patronIds?.has(homePlayerId))}</span>
        <strong>{bracketScoreCell(bracketGoalForPlayer(firstLeg, homePlayerId))}</strong>
        <strong>{bracketScoreCell(bracketGoalForPlayer(secondLeg, homePlayerId))}</strong>
        <strong className="tie-aggregate-score">{bracketScoreCell(homeAggregate)}</strong>
      </div>
      <div className={`tie-team-line ${awayWinner ? 'winner' : ''}`}>
        <span className="tie-team-name">{teamNameLabel(displayFixture.awayName, memberIds?.has(awayPlayerId), adminIds?.has(awayPlayerId), patronIds?.has(awayPlayerId))}</span>
        <strong>{bracketScoreCell(bracketGoalForPlayer(firstLeg, awayPlayerId))}</strong>
        <strong>{bracketScoreCell(bracketGoalForPlayer(secondLeg, awayPlayerId))}</strong>
        <strong className="tie-aggregate-score">{bracketScoreCell(awayAggregate)}</strong>
      </div>
      {note && <div className="rule-2002">{note}</div>}
    </BracketTie>
  )
}

function renderBracketRound(round: MultiplayerBracketRound, meId: string | undefined, memberIds?: Set<string>, adminIds?: Set<string>, patronIds?: Set<string>, competition?: MultiplayerCompetition) {
  const twoLegPreview = isChampionsTwoLegPreviewRound(round.label, competition)
  return (
    <BracketRound key={round.label} title={<>{localizedMultiplayerRoundLabel(round.label, competition)}{round.simulated ? ` · ${L('CPU', 'CPU', 'CPU')}` : ''}</>}>
      {bracketRoundEntries(round.fixtures).map((entry) =>
        entry.kind === 'tie'
          ? renderBracketTwoLegTie(entry.fixtures, meId, memberIds, adminIds, patronIds)
          : renderBracketFixture(entry.fixture, meId, memberIds, adminIds, patronIds, { twoLegPreview }))}
    </BracketRound>
  )
}

function renderMultiplayerBracket(liveState: MultiplayerLiveState | null, meId: string | undefined, liveClock?: MultiplayerFixtureClock, memberIds?: Set<string>, adminIds?: Set<string>, patronIds?: Set<string>, competition?: MultiplayerCompetition, weekendFormat?: WeekendFormat | null) {
  if (!liveState?.bracket?.length && !liveState?.tournamentComplete) return null
  const bracketComplete = liveClock == null || multiplayerLiveStateBroadcastComplete(liveState, liveClock)
  const visibleRounds = multiplayerVisibleBracketRounds(liveState, bracketComplete)
  const liveFixtureById = new Map(liveState.fixtures.map((fixture) => [fixture.id, fixture]))
  const rounds = liveClock == null
    ? visibleRounds
    : visibleRounds.map((round) => round.fixtures.some((fixture) => liveFixtureById.has(fixture.id))
      ? {
        ...round,
        fixtures: round.fixtures.map((fixture) => {
          const liveFixture = liveFixtureById.get(fixture.id)
          return liveFixture ? liveBracketFixture(liveFixture, multiplayerFixtureClock(liveClock, liveFixture)) : fixture
        }),
      }
      : round)
  const champion = liveState?.championName ?? null
  const hasTwoLeggedTie = rounds.some((round) =>
    round.fixtures.some((fixture) => fixture.tieLeg) ||
    isChampionsTwoLegPreviewRound(round.label, competition))
  const note = liveState?.allHumansEliminated
    ? L(
      `Todo mundo caiu. Simulamos o resto do torneio e o campeão foi ${champion ?? 'CPU'}.`,
      `Everyone is out. We simulated the rest of the tournament and ${champion ?? 'CPU'} won.`,
      `Todos quedaron fuera. Simulamos el resto del torneo y salió campeón ${champion ?? 'CPU'}.`,
    )
    : champion
      ? L(`Campeão definido: ${champion}.`, `Champion decided: ${champion}.`, `Campeón definido: ${champion}.`)
      : weekendFormat
        // Weekend rotation rooms: one match per tie, the final included, and no extra time.
        ? L('Mata-mata: jogo único, inclusive a final. Empate vai direto aos pênaltis.', 'Knockout: one match per tie, the final included. A draw goes straight to penalties.', 'Eliminatoria: partido único, incluida la final. El empate va directo a penales.')
      : hasTwoLeggedTie
        ? competition === 'weekend'
          ? L('Mata-mata: ida e volta até a final; agregado sem gol fora. Empate no agregado vai direto aos pênaltis.', 'Knockout: two legs through the final; aggregate with no away goals. Level aggregate goes straight to penalties.', 'Eliminatoria: ida y vuelta hasta la final; global sin gol de visitante. Igualdad global va directo a penales.')
          : competition === 'libertadores' || competition === 'sudamericana'
            ? L('Mata-mata: ida e volta até a semifinal; agregado sem gol fora. Empate no agregado vai direto aos pênaltis.', 'Knockout: two legs through the semifinals; aggregate with no away goals. Level aggregate goes straight to penalties.', 'Eliminatoria: ida y vuelta hasta semifinales; global sin gol de visitante. Igualdad global va directo a penales.')
            : L('Mata-mata: ida e volta até a semifinal; agregado sem gol fora. Empate no agregado vai à prorrogação e pênaltis.', 'Knockout: two legs through the semifinals; aggregate with no away goals. Level aggregate goes to extra time and penalties.', 'Eliminatoria: ida y vuelta hasta semifinales; global sin gol de visitante. Igualdad global va a prórroga y penales.')
        : L('Mata-mata: jogo único, prorrogação e pênaltis se persistir o empate.', 'Knockout: one match, extra time and penalties if still level.', 'Eliminatoria: partido único, prórroga y penales si sigue el empate.')
  return (
    <Bracket className="multiplayer-bracket" note={note}>
      {rounds.length
        ? rounds.map((round) => renderBracketRound(round, meId, memberIds, adminIds, patronIds, competition))
        : null}
    </Bracket>
  )
}

function renderMultiplayerTables(
  liveState: MultiplayerLiveState | null,
  players: MultiplayerPlayer[],
  meId: string | undefined,
  competition: MultiplayerCompetition,
  engineVersion: number | undefined,
  liveClock?: MultiplayerFixtureClock,
  selectedGroupId?: string | null,
  onSelectGroup?: (groupId: string) => void,
  weekendFormat?: WeekendFormat | null,
) {
  if (!liveState) return null
  const league = multiplayerCompetitionConfig(competition).league
  const showFinalStats = liveClock == null || multiplayerLiveStateBroadcastComplete(liveState, liveClock)
  let standings: ReactNode = null
  if (weekendFormat === 'league16' || weekendFormat === 'champions16') {
    // Weekend rotation: the 15-round league, or the 6-match league phase of Champions 16.
    const rows = showFinalStats
      ? liveState.table
      : liveTableRows(liveState.table, liveState.fixtures, liveClock, players.map((player) => player.id), league, engineVersion)
    standings = renderStandingsTable(
      weekendFormat === 'champions16' ? L('Fase de liga', 'League phase', 'Fase de liga') : L('Classificação', 'Table', 'Tabla'),
      rows,
      players,
      meId,
      weekendFormat === 'champions16' ? 12 : 1,
      weekendFormat === 'champions16'
        ? L('1º ao 4º vão às quartas; 5º ao 12º jogam o play-off; 13º ao 16º saem.', '1st to 4th reach the quarter-finals; 5th to 12th play the play-off; 13th to 16th are out.', 'Del 1º al 4º van a cuartos; del 5º al 12º juegan el play-off; del 13º al 16º quedan fuera.')
        : L('Turno único: o líder após a 15ª rodada é o campeão.', 'One round robin: the leader after round 15 is the champion.', 'Una vuelta: el líder tras la 15ª jornada es el campeón.'),
    )
  } else if (isRoundRobinMultiplayerCompetition(competition) || competition === 'champions' || (isLeagueKnockoutMultiplayerCompetition(competition) && !liveState.groups?.length)) {
    const rows = showFinalStats
      ? liveState.table
      : liveTableRows(liveState.table, liveState.fixtures, liveClock, players.map((player) => player.id), league, engineVersion)
    standings = renderStandingsTable(
      L('Classificação', 'Table', 'Tabla'),
      rows,
      players,
      meId,
      competition === 'champions' ? 24 : isLeagueKnockoutMultiplayerCompetition(competition) ? 8 : 1,
      competition === 'champions'
        ? L('Top 8 vai direto às oitavas; 9º a 24º jogam o play-off.', 'Top 8 go straight to the round of 16; 9th to 24th play the play-off.', 'Top 8 va directo a octavos; 9º a 24º juega el play-off.')
        : isLeagueKnockoutMultiplayerCompetition(competition)
          ? L('Os 8 primeiros avançam ao mata-mata.', 'The top 8 advance to the knockout stage.', 'Los 8 primeros avanzan a la fase eliminatoria.')
        : undefined,
    )
  } else if (liveState.groups?.length) {
    const myGroup = liveState.groups.find((group) => !!meId && group.playerIds.includes(meId)) ?? liveState.groups[0]
    const selectedGroup = liveState.groups.find((group) => group.id === selectedGroupId) ?? myGroup
    // The zones of a league phase + knockout format (Argentina, MLS): an interzone game counts in both.
    const zones = isLeagueKnockoutMultiplayerCompetition(competition)
    const groupFixtures = zones
      ? liveState.fixtures.filter((fixture) => selectedGroup.playerIds.includes(fixture.homePlayerId) || selectedGroup.playerIds.includes(fixture.awayPlayerId))
      : liveState.fixtures.filter((fixture) => fixture.groupId === selectedGroup.id)
    const groupWord = zones ? L('Zona', 'Zone', 'Zona') : L('Grupo', 'Group', 'Grupo')
    const rows = showFinalStats
      ? selectedGroup.table
      : liveTableRows(selectedGroup.table, groupFixtures, liveClock, selectedGroup.playerIds, league, engineVersion)
    const groupTitle = (
      <span className="table-title-with-select">
        <span>{selectedGroup.id === myGroup.id ? (zones ? L('Sua zona', 'Your zone', 'Tu zona') : L('Seu grupo', 'Your group', 'Tu grupo')) : groupWord} {selectedGroup.id}</span>
        {liveState.groups.length > 1 && onSelectGroup && (
          <select
            className="paper-select group-select"
            value={selectedGroup.id}
            onChange={(event) => onSelectGroup(event.target.value)}
            aria-label={zones ? L('Ver zona', 'View zone', 'Ver zona') : L('Ver grupo', 'View group', 'Ver grupo')}
          >
            {liveState.groups.map((group) => (
              <option key={group.id} value={group.id}>
                {groupWord} {group.id}
              </option>
            ))}
          </select>
        )}
      </span>
    )
    standings = renderStandingsTable(
      groupTitle,
      rows,
      players,
      meId,
      zones ? 8 : 2,
      zones
        ? L('Os 8 primeiros de cada zona avançam ao mata-mata.', 'The top 8 of each zone advance to the knockout stage.', 'Los 8 primeros de cada zona avanzan a la fase eliminatoria.')
        : competition === 'euro'
        ? L('Os 2 primeiros de cada grupo (+ os 4 melhores 3os) avançam às oitavas.', 'The top 2 in each group (+ the 4 best third-placed teams) reach the round of 16.', 'Los 2 primeros de cada grupo (+ los 4 mejores terceros) avanzan a octavos.')
        : isWorldCupMultiplayerCompetition(competition)
          ? L('Os 2 primeiros de cada grupo (+ os 8 melhores 3os) avançam ao mata-mata.', 'The top 2 in each group (+ the 8 best 3rd-placed) reach the knockout.', 'Los 2 primeros de cada grupo (+ los 8 mejores 3os) avanzan.')
          : L('Os 2 primeiros de cada grupo avançam ao mata-mata.', 'The top 2 in each group advance to the knockout stage.', 'Los 2 primeros de cada grupo avanzan a la fase eliminatoria.'),
    )
  }
  return standings ? (
    <div className="multiplayer-season-side">
      {standings}
    </div>
  ) : null
}

interface MultiplayerHeadlineOutcome {
  key: string
  headline: string
  summary: string
  shareText: string
  card: HeadlineCard
  record: MultiplayerTableRow | null
  outcome: string
  championName: string | null
  championIsMember: boolean
  isChampion: boolean
}

function multiplayerHeadlineOutcome(
  liveState: MultiplayerLiveState | null,
  players: MultiplayerPlayer[],
  meId: string | undefined,
  room: MultiplayerRoom | null,
  options: { revealChampion?: boolean; pendingEntry?: boolean } = {},
): MultiplayerHeadlineOutcome | null {
  if (!liveState || !meId || !room) return null
  const competition = room.competition
  const me = players.find((player) => player.id === meId)
  if (!me?.xi?.length || options.pendingEntry) return null
  const revealChampion = options.revealChampion !== false
  const championName = revealChampion ? liveState.championName ?? null : null
  const championPlayer = revealChampion && liveState.championPlayerId ? players.find((player) => player.id === liveState.championPlayerId) : null
  const championIsMember = championPlayer?.is_member === true
  const isChampion = revealChampion && liveState.championPlayerId === meId
  // Pontos corridos knocks nobody out: once the league ends, every other seat gets its final place.
  const leagueRoom = isMultiplayerLeagueRoom(room)
  const eliminated = isPlayerEliminated(liveState, meId, leagueRoom)
  if (!isChampion && !eliminated && !liveState.tournamentComplete) return null
  const finalPlace = leagueRoom && revealChampion && !isChampion ? multiplayerLeagueFinalPlace(room, liveState, players, meId) : null
  const place = finalPlace ? multiplayerSeriesOrdinal(finalPlace) : null
  const stage = eliminationStageLabel(liveState, meId, competition)
  const headline = isChampion
    ? L('É CAMPEÃO!', 'CHAMPIONS!', '¡CAMPEÓN!')
    : eliminated
      ? L(`Você caiu ${stage}`, `You went out ${stage}`, `Caíste ${stage}`)
      : place
        ? L(`Você terminou em ${place}`, `You finished ${place}`, `Terminaste ${place}`)
        : championName
          ? L(`O campeão foi ${championName}`, `${championName} won it`, `El campeón fue ${championName}`)
          : L('Campanha encerrada', 'Campaign over', 'Campaña terminada')
  const summary = isChampion
    ? L(`${me.display_name} levantou a taça no multiplayer.`, `${me.display_name} lifted the multiplayer trophy.`, `${me.display_name} levantó la copa multijugador.`)
    : championName
      ? L(`${headline}. O campeão foi ${championName}.`, `${headline}. The champion was ${championName}.`, `${headline}. El campeón fue ${championName}.`)
      : L(`${headline}. O campeão ainda está em disputa.`, `${headline}. The champion is still undecided.`, `${headline}. El campeón sigue en disputa.`)
  const record = multiplayerCampaignRecord(liveState, meId)
  const gd = record ? record.gf - record.ga : 0
  const scorer = liveState.scorers?.find((entry) => entry.playerId === meId)
  const outcome = isChampion
    ? record && record.l === 0 && record.d === 0
      ? 'PERFEITO'
      : record && record.l === 0
        ? 'CAMPEÃO INVICTO'
        : 'CAMPEÃO'
    : eliminated
      ? 'ELIMINADO'
      : record && record.l === 0
        ? 'INVICTO SEM TAÇA'
        : 'SEM TÍTULO'
  const shareText = [
    `38-0 — ${multiplayerCompetitionLabel(competition).toUpperCase()} MULTIPLAYER`,
    `${me.display_name}: ${headline}`,
    championName ? L(`Campeão: ${championName}`, `Champion: ${championName}`, `Campeón: ${championName}`) : L('Campeão em aberto', 'Champion undecided', 'Campeón pendiente'),
  ].join('\n')
  const card: HeadlineCard = {
    brand: '38',
    // A league finish without the title gets Season's league stamp, never the knockout one.
    stamp: isChampion
      ? `★ ${L('CAMPEÃO', 'CHAMPION', 'CAMPEÓN')} ★`
      : place ? L('EDIÇÃO EXTRA', 'EXTRA EDITION', 'EDICIÓN EXTRA') : L('FIM DE LINHA', 'END OF THE ROAD', 'FIN DEL CAMINO'),
    headline,
    tone: isChampion ? 'perfect' : 'bad',
    team: me.display_name,
    comp: `${multiplayerCompetitionLabel(competition)} · Multiplayer`,
    blurb: summary,
    rec: record ? `${record.w}-${record.d}-${record.l}` : '-',
    pts: record ? String(record.pts) : '-',
    gd: gd > 0 ? `+${gd}` : String(gd),
    resultIcon: isChampion ? '🏆' : place ?? '❌',
    resultLabel: isChampion
      ? L('Campeão', 'Champion', 'Campeón')
      : place ? L('Posição', 'Position', 'Posición') : L('Eliminado', 'Knocked out', 'Eliminado'),
    note: championName ? L(`Campeão: ${championName}`, `Champion: ${championName}`, `Campeón: ${championName}`) : undefined,
    // The image puts the result icon before the note, and a place is no icon there: a league finish
    // gets the trophy before the champion's name, like the champion's own card.
    noteIcon: place ? '🏆' : undefined,
    highlight: scorer ? { name: scorer.scorer, detail: L(`${scorer.goals} gols`, `${scorer.goals} goals`, `${scorer.goals} goles`) } : undefined,
    xi: me.xi.slice(0, 11).map((player) => ({ name: player.name, meta: player.pos, ovr: player.overall })),
  }
  return {
    key: `${liveState.roundNumber}:${liveState.label}:${meId}:${championName ?? 'open'}:${headline}`,
    headline,
    summary,
    shareText,
    card,
    record,
    outcome,
    championName,
    championIsMember,
    isChampion,
  }
}

function multiplayerRankingPointsNotice(liveState: MultiplayerLiveState | null, meId: string | undefined): string | null {
  if (!liveState || !meId) return null
  const points = liveState.rankingPointsByPlayerId?.[meId]
  if (typeof points !== 'number' || !Number.isSafeInteger(points)) return null
  const signedPoints = points >= 0 ? `+${points}` : String(points)
  return L(
    `Saldo da temporada: ${signedPoints} pts`,
    `Season balance: ${signedPoints} pts`,
    `Saldo de la temporada: ${signedPoints} pts`,
  )
}

// A seat whose saved token the server refused (recoverExpiredSeat). `retry`: ask for the reclaim
// again when it fails for the network, because no other request of the seat will.
interface ExpiredSeat {
  ownerId: string | null
  roomCode: string
  roomId: string
  playerToken: string | null
  retry?: boolean
}
const SEAT_RECLAIM_RETRY_MS = 3_000
const SEAT_RECLAIM_MAX_RETRIES = 2

interface LobbyShellActionsProps {
  createSheet: (close: () => void) => ReactNode
  joinSheet: (close: () => void) => ReactNode
  /** The offer to watch a room that takes no more players: on the page while its sheet is closed. */
  joinOffer: ReactNode
  /** The phone shell (phase 4): the pair of the new design, in place of the lobby buttons. */
  phone?: boolean
  /** The phone shell: what comes under the pair, which can open a sheet too ("Criar uma sala" of an empty listing). */
  below?: (open: (sheet: 'create' | 'join') => void) => ReactNode
  /** Which sheet is open, and null when none is or when the lobby leaves the screen: the screen shows its message inside the code sheet. */
  onSheetChange?: (sheet: 'create' | 'join' | null) => void
}

/**
 * The lobby of the app shell opens with two buttons, and each form is a sheet. The open sheet is
 * state of this component, which lives and dies with the lobby: no sheet waits open behind a room.
 */
function LobbyShellActions({ createSheet, joinSheet, joinOffer, phone = false, below, onSheetChange }: LobbyShellActionsProps) {
  const [sheet, setSheet] = useState<'create' | 'join' | null>(null)
  useEffect(() => {
    onSheetChange?.(sheet)
    return () => onSheetChange?.(null)
  }, [sheet, onSheetChange])
  const open = (next: 'create' | 'join') => {
    trackSheetOpen(next === 'create' ? 'create_room' : 'join_room', 'multiplayer')
    setSheet(next)
  }
  const close = () => setSheet(null)
  return (
    <>
    {/* The pair of the phone lobby has no lobby frame above it: the class gives the offer to watch its colours. */}
    <div className={phone ? 'mpl-shell-actions app-btn-pair multi-actions mpl-frame' : 'mpl-shell-actions'}>
      <button type="button" className={phone ? 'app-btn is-green' : 'mpl-btn is-green'} aria-haspopup="dialog" onClick={() => open('create')}>
        {L('Criar sala', 'Create room', 'Crear sala')}
      </button>
      <button type="button" className={phone ? 'app-btn is-ghost' : 'mpl-btn'} aria-haspopup="dialog" onClick={() => open('join')}>
        {L('Tenho um código', 'I have a code', 'Tengo un código')}
      </button>
      {sheet !== 'join' && joinOffer}
      <OverlaySheet open={sheet === 'create'} onClose={close} desktop="modal" labelledBy="mpl-create-title" className="mpl-sheet mpl-create-sheet">
        {sheet === 'create' && createSheet(close)}
      </OverlaySheet>
      <OverlaySheet open={sheet === 'join'} onClose={close} desktop="modal" labelledBy="mpl-join-title" className="mpl-sheet mpl-join-sheet-panel">
        {sheet === 'join' && joinSheet(close)}
      </OverlaySheet>
    </div>
    {below?.(open)}
    </>
  )
}

export function Multiplayer({ initialCode, onBack, onSignIn, onOpenProfile, myUserKey = null, onUpsell, onRanking, onWeekendRanking, onMedals, onPassport, onLeagues, onRoomViewActiveChange, lobbyTab: requestedLobbyTab, onLobbyTabChange, quickPlayRequest = null, onQuickPlayRequestHandled, guestLobby = false, createRoomRequest = null, onCreateRoomRequestHandled }: Props) {
  const auth = useAuth()
  // The lobby gains the cards of a competition at the moment it opens.
  useCompetitionLaunch()
  // The lock on the creation of a room starts and ends by the clock, with the lobby open.
  useMultiplayerCreateLocks()
  // The one price of the membership (null in the store apps), for the notes of the member locks.
  const memberPrice = useMemberCallPrice()
  // The lock reason beside the create button prints that price; a phone drops the reason
  // (MultiplayerLobby.css), and a lock without the price promises none.
  const createLockReasonRef = useRef<HTMLSpanElement | null>(null)
  const weekendLeague = useWeekendLeague()
  const [initialMultiplayerPreferences] = useState(() => loadMultiplayerPreferences(auth.userId))
  const [displayName, setDisplayName] = useState('')
  const [profileNameNextAt, setProfileNameNextAt] = useState<string | null>(null)
  const [visibility, setVisibility] = useState<MultiplayerVisibility>('public')
  const [competition, setCompetition] = useState<MultiplayerCompetition>(initialMultiplayerPreferences.competition)
  const [worldCupCompetition, setWorldCupCompetition] = useState<WorldCupMultiplayerCompetition>(
    isWorldCupMultiplayerCompetition(initialMultiplayerPreferences.competition) ? initialMultiplayerPreferences.competition : 'worldcup',
  )
  const [brasileiraoCompetition, setBrasileiraoCompetition] = useState<BrasileiraoMultiplayerCompetition>(
    isBrasileiraoMultiplayerCompetition(initialMultiplayerPreferences.competition) ? initialMultiplayerPreferences.competition : 'brasileirao',
  )
  const [formationId, setFormationId] = useState(initialMultiplayerPreferences.formationId)
  const [capacity, setCapacity] = useState(multiplayerRoomSizes(initialMultiplayerPreferences.competition)[0])
  const [roomStyle, setRoomStyle] = useState<MultiplayerPlayStyle>(initialMultiplayerPreferences.roomStyle)
  const [roomStars, setRoomStars] = useState(initialMultiplayerPreferences.roomStars)
  const [roomEncyclopedia, setRoomEncyclopedia] = useState(initialMultiplayerPreferences.roomEncyclopedia)
  const [roomSpeed, setRoomSpeed] = useState<MultiplayerLiveSpeed>(initialMultiplayerPreferences.roomSpeed)
  const [joinCode, setJoinCode] = useState(() => normalizeRoomCode(initialCode ?? ''))
  // A custom room asked from mp-api that may exist (src/mpRoomCreateFlow.ts): the create form shows
  // it with "try again" and "give it up". And a create that sent nothing (`blocked`), with its reason.
  const [createPending, setCreatePending] = useState<{ pending: MpRoomCreatePending; error: string | null } | null>(null)
  const [createBlocked, setCreateBlocked] = useState<{ error: MpRoomCreateBlock; ask: RoomCreateAsk } | null>(null)
  const [rooms, setRooms] = useState<MultiplayerRoomSummary[]>([])
  const [activeRooms, setActiveRooms] = useState<MultiplayerRoomSummary[]>([])
  const includePrivateRooms = canListPrivateMultiplayerRooms(auth.email)
  // A store app that does not declare a competition lists no room of it.
  const visibleRooms = rooms.filter(item => (item.room.visibility !== 'private' || includePrivateRooms) && multiplayerCompetitionIsLive(item.room.competition))
  const visibleActiveRooms = activeRooms.filter(item => (item.room.visibility !== 'private' || includePrivateRooms) && multiplayerCompetitionIsLive(item.room.competition))
  const [snapshot, setSnapshot] = useState<MultiplayerSnapshot | null>(null)
  const [session, setSession] = useState<MultiplayerSession | null>(null)
  const [spectating, setSpectating] = useState(false)
  const [spectateOffer, setSpectateOffer] = useState<SpectateOffer | null>(null)
  const [pendingSpectateCode, setPendingSpectateCode] = useState<string | null>(null)
  const [savedSessions, setSavedSessions] = useState<MultiplayerSession[]>([])
  const [myRooms, setMyRooms] = useState<MultiplayerOwnRoom[]>([])
  const [myRoomsAuthoritative, setMyRoomsAuthoritative] = useState(false)
  // The account's list holds the legacy rooms only (mp-api did not answer its rooms): the seats of
  // Durable Object rooms saved in this browser are added, and the note says it may be incomplete.
  const [myRoomsPartial, setMyRoomsPartial] = useState(false)
  const [loadedDraft, setDraft] = useState<DraftState | null>(null)
  const [loadedDraftKey, setLoadedDraftKey] = useState<string | null>(null)
  const [catalogReadBlockedRoomId, setCatalogReadBlockedRoomId] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [dailyEntering, setDailyEntering] = useState(false)
  // "Jogar agora": the queue as the last listing showed it, and the entry in flight. The listing
  // carries the queue only from a server that has it and once it is open (the start of season 7),
  // so without it the lobby shows no queue block.
  const [quickPlay, setQuickPlay] = useState<QuickPlayStatus | null>(null)
  const [quickEntering, setQuickEntering] = useState(false)
  const quickPlayRequestRef = useRef<number | null>(null)
  // A visitor in the guest lobby, and the account sheet it opens on a seat (askSeatSignIn).
  const guestVisitor = guestLobby && auth.ready && !auth.isRegistered
  const [seatSheet, setSeatSheet] = useState<{ code: string | null } | null>(null)
  const createRoomRequestRef = useRef<number | null>(null)
  const inviteShareAfterCreateRef = useRef(false)
  const [msg, setMsg] = useState<string | null>(null)
  // The sheet the lobby of the app shell has open (LobbyShellActions): the code sheet shows `msg` itself.
  const [lobbySheet, setLobbySheet] = useState<'create' | 'join' | null>(null)
  const [leaveChoiceOpen, setLeaveChoiceOpen] = useState(false)
  const [draftAbandonedCode, setDraftAbandonedCode] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const [nowMs, setNowMs] = useState(() => serverNow())
  const dailyChallenge = multiplayerDailyChallenge(nowMs)
  const dailyWindow = multiplayerDailyWindowState(nowMs)
  const [dailyStatus, setDailyStatus] = useState<MultiplayerDailyStatus>({
    attemptsUsed: 0,
    bestPoints: 0,
    bestStars: 0,
    rank: null,
  })
  const [dailyStatusState, setDailyStatusState] = useState<'loading' | 'ready' | 'error'>('loading')
  const [playersOpen, setPlayersOpen] = useState(true)
  const [liveSpeed, setLiveSpeed] = useState<MultiplayerLiveSpeed>(initialMultiplayerPreferences.roomSpeed)
  const [spectatorFixture, setSpectatorFixture] = useState<{ key: string | null; fixtureId: string | null }>({ key: null, fixtureId: null })
  // The broadcast on screen and whether it has shown the end of its fixture (MultiplayerBroadcast
  // onPresentation). The 3D scene can trail the room clock; the round it presents is kept, so
  // a snapshot that already moved the room on cannot replace it before the last play and whistle.
  const [presentation, setPresentation] = useState<{
    roomId: string; key: string; fixtureId: string; state: MultiplayerPresentationState; liveState: MultiplayerLiveState
  } | null>(null)
  const [soundOn, setSoundOn] = useState(isSoundOn())
  const [headlineOpen, setHeadlineOpen] = useState(false)
  const [headlineSharedKey, setHeadlineSharedKey] = useState<string | null>(null)
  const [headlineCard, setHeadlineCard] = useState<{ key: string; patron: boolean; blob: Blob } | null>(null)
  const [lobbyChatOpen, setLobbyChatOpen] = useState(false)
  // On a phone the lobby opens compact: the create form and the lines under the série stay closed
  // until the player asks for them. A wider screen always shows both (MultiplayerLobby.css).
  const [createFormOpen, setCreateFormOpen] = useState(false)
  const [seriesDetailsOpen, setSeriesDetailsOpen] = useState(false)
  const [savedDetailsOpen, setSavedDetailsOpen] = useState(false)
  // The page lists the blocks of the lobby in the order the screen shows them at this width.
  const lobbyLayout = useMultiplayerLobbyLayout()
  const [chatOpen, setChatOpen] = useState(false)
  // The app shell (mobile rework, phase 2). In a room, the header has the code and the share
  // button; the settings and the chat open as sheets; the squads are a segment of the room and its
  // one action is a bar fixed to the bottom, over the bar of the chat (roomChatBar). In the lobby,
  // the create form and the code box open as sheets. Outside the shell none of this is on the page,
  // and the screen is as it was.
  const shell = useAppShell()
  // The shell of a phone (phase 4): the lobby is drawn in the new design, with the same state.
  const phone = useAppShellPhone()
  // The shell of a desktop, with the side rail (desktop rework). The lobby is the phone's, in two
  // columns under the head of the page (D3, renderDeskLobby). A room is two columns there (D2):
  // its seats, its draft or its match on the left; the code, the one action and the chat in a
  // column on the right that follows the scroll. Nothing of it is fixed to the bottom of the window.
  const rail = useAppShellRail()
  // The sheet a room has open. It belongs to that room: the next room starts with none.
  const [roomSheet, setRoomSheet] = useState<{ roomId: string; sheet: RoomSheet } | null>(null)
  const [roomSegmentSelection, setRoomSegmentSelection] = useState<{ roomId: string; moment: string | null; segment: RoomSegment } | null>(null)
  // Where the bottom bar of the room is drawn: a node outside the segments (see roomActionBar).
  const [roomBarSlot, setRoomBarSlot] = useState<HTMLDivElement | null>(null)
  // Where the XI draft of a room draws its side column beside the rail (roomDraftSide).
  const [roomDraftSideHost, setRoomDraftSideHost] = useState<HTMLElement | null>(null)
  // The two columns of a room beside the rail. The side column ends above the strip of the anchor
  // ad, so it has to know where the columns start on the page (--room-cols-top).
  const [roomCols, setRoomCols] = useState<HTMLDivElement | null>(null)
  useLayoutEffect(() => {
    if (!roomCols) return
    const publish = () => roomCols.style.setProperty('--room-cols-top', `${Math.max(0, Math.round(roomCols.getBoundingClientRect().top + window.scrollY))}px`)
    publish()
    window.addEventListener('resize', publish)
    // What is above the room (the announcement bar, a notice) can come and go after the room opens.
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(publish)
    observer?.observe(document.body)
    return () => {
      window.removeEventListener('resize', publish)
      observer?.disconnect()
    }
  }, [roomCols])
  const [wideRoom, setWideRoom] = useState(() => typeof window.matchMedia === 'function' && window.matchMedia('(min-width: 1100px)').matches)
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return
    const media = window.matchMedia('(min-width: 1100px)')
    const sync = () => setWideRoom(media.matches)
    media.addEventListener('change', sync)
    return () => media.removeEventListener('change', sync)
  }, [])
  const [chatTab, setChatTab] = useState<FriendsDockTab>('room')
  const [chatConsent, setChatConsent] = useState(() => hasChatConsent(auth.userId))
  const [chatFilterOn, setChatFilterOn] = useState(chatFilterEnabled)
  const [autoReady, setAutoReadyEnabled] = useState(() => getAutoReady(auth.userId))
  const [autoStart, setAutoStartEnabled] = useState(() => getAutoStart(auth.userId))
  const [chatText, setChatText] = useState('')
  const [chatWarning, setChatWarning] = useState('')
  // The timeline and its badge change together. Updating another state or a ref from a chat
  // updater would count a line twice if React replays the updater (as in StrictMode).
  const [roomChat, setRoomChat] = useState<{
    roomId: string | undefined
    messages: MultiplayerChatMessage[]
    notices: ChatNoticeEvent[]
    unread: number
    unreadLineIds: string[]
  }>({ roomId: undefined, messages: [], notices: [], unread: 0, unreadLineIds: [] })
  const [pendingRoomEvents, setPendingRoomEvents] = useState<PendingRoomEvent[]>([])
  const [chatSending, setChatSending] = useState(false)
  // Scoped to the room it was opened in (like headToHeadSelection) instead of being cleared by a
  // passive effect on room change: under load React can flush that effect after the first tap on a
  // seat, silently wiping the selection the tap just made.
  // It also keeps who it was opened for: the account that held the seat `playerId` then, since a
  // seat row of the lobby goes to the next player once its owner leaves. `author` is the author of
  // a chat line who holds no seat in the room (`playerId` is then null).
  const [playerActionsSelection, setPlayerActionsSelection] = useState<{
    roomId: string
    playerId: string | null
    userKey: string | null
    author: MultiplayerPlayer | null
    reportMessage: { id: string; bodyPreview: string } | null
  } | null>(null)
  const [giftTarget, setGiftTarget] = useState<{ tier: MembershipTier; userKey: string; displayName: string } | null>(null)
  const [muteRevision, setMuteRevision] = useState(0)
  const [publicRoomsRefreshing, setPublicRoomsRefreshing] = useState(false)
  const [publicRoomsUpdatedAt, setPublicRoomsUpdatedAt] = useState<number | null>(null)
  const [publicRoomsError, setPublicRoomsError] = useState(false)
  const [restoringRoom, setRestoringRoom] = useState(false)
  const [restoreResumeRevision, setRestoreResumeRevision] = useState(0)
  const [selectedRosterPlayerId, setSelectedRosterPlayerId] = useState<string | null>(null)
  const [headToHeadSelection, setHeadToHeadSelection] = useState<{ roomId: string; opponentKey: string | null } | null>(null)
  const [ratingSuggestionTarget, setRatingSuggestionTarget] = useState<RatingSuggestionTarget | null>(null)
  const [selectedGroupId, setSelectedGroupId] = useState<string | null>(null)
  const [lobbyTab, setLobbyTab] = useState<MultiplayerLobbySection>(requestedLobbyTab ?? 'rooms')
  const [visitedLobbyTabs, setVisitedLobbyTabs] = useState<readonly MultiplayerLobbySection[]>(() => [requestedLobbyTab ?? 'rooms'])
  // The divisão of the player shows under the lobby title on every tab.
  const [ownSeriesTable, setOwnSeriesTable] = useState<MultiplayerSeriesTable | null>(null)
  useEffect(() => {
    if (!auth.isRegistered || !auth.userId) {
      setOwnSeriesTable(null)
      return
    }
    let active = true
    loadOwnMultiplayerSeriesTable(auth.userId).then((result) => {
      if (active) setOwnSeriesTable(result.ok ? result.table : null)
    }, () => {
      if (active) setOwnSeriesTable(null)
    })
    return () => { active = false }
  }, [auth.isRegistered, auth.userId])
  const ownSeriesStanding = ownSeriesTable ? multiplayerSeriesStanding(ownSeriesTable) : null
  const [moreOptionsOpen, setMoreOptionsOpen] = useState(false)
  const [nickEditorOpen, setNickEditorOpen] = useState(false)
  const [roomBoardExpanded, setRoomBoardExpanded] = useState({ open: false, live: false })
  const [lobbySideInsert] = useState(() => {
    try {
      return typeof window !== 'undefined' && !window.matchMedia('(max-width: 900px)').matches
    } catch {
      return true
    }
  })
  const roomViewActive = snapshot !== null
  const draftSyncRef = useRef<MultiplayerDraftSync | null>(null)
  // How many moves of a signed player ("drag to swap") this seat's draft trace still takes. The
  // draft screen refuses the move at zero (and says why), so the trace keeps room for the signings.
  const [draftSwapsLeft, setDraftSwapsLeft] = useState(DRAFT_TRACE_SWAPS_MAX)
  const roomConnectionRef = useRef<Awaited<ReturnType<typeof connectMultiplayerRoom>> | null>(null)
  const restoreInFlightRef = useRef(false)
  const restoreRetryTimerRef = useRef<number | null>(null)
  const copiedTimerRef = useRef<number | null>(null)
  // A section on the site, a div in the phone lobby: the narrower type fits both.
  const savedRoomsRef = useRef<HTMLDivElement>(null)
  const joinCodeInputRef = useRef<HTMLInputElement>(null)
  const myRoomsRequestIdRef = useRef(0)
  const scrollSavedRoomsAfterRefreshRef = useRef(false)

  const refreshMyRooms = useCallback(async () => {
    const requestId = ++myRoomsRequestIdRef.current
    if (!auth.userId) {
      setMyRooms([])
      setMyRoomsAuthoritative(false)
      setMyRoomsPartial(false)
      return { ok: false, rooms: [] }
    }
    const next = await fetchMyMultiplayerRooms()
    if (requestId === myRoomsRequestIdRef.current) {
      setMyRooms([...next.rooms])
      setMyRoomsAuthoritative(next.ok)
      setMyRoomsPartial(next.ok && next.partial === true)
    }
    return next
  }, [auth.userId])

  useEffect(() => {
    onRoomViewActiveChange?.(roomViewActive)
  }, [onRoomViewActiveChange, roomViewActive])

  // App keeps the last lobby tab, so a return from /ligas or /medals lands on the same tab.
  useEffect(() => {
    if (requestedLobbyTab) setLobbyTab(requestedLobbyTab)
  }, [requestedLobbyTab])

  useEffect(() => {
    setVisitedLobbyTabs((visited) => visited.includes(lobbyTab) ? visited : [...visited, lobbyTab])
  }, [lobbyTab])

  useEffect(() => {
    if (!msg) return
    const timer = window.setTimeout(() => {
      setMsg((current) => current === msg ? null : current)
    }, MULTIPLAYER_MESSAGE_DISMISS_MS)
    return () => window.clearTimeout(timer)
  }, [msg])

  useEffect(() => {
    if (!auth.userId || roomViewActive) {
      myRoomsRequestIdRef.current += 1
      setMyRooms([])
      setMyRoomsAuthoritative(false)
      setMyRoomsPartial(false)
      return
    }
    void refreshMyRooms()
  }, [auth.userId, refreshMyRooms, roomViewActive])

  useEffect(() => () => {
    onRoomViewActiveChange?.(false)
  }, [onRoomViewActiveChange])

  // The seat on screen, for multiplayer_room_left (src/multiplayerRoomLeft.ts): the ways out below
  // read the seat of the last render, including the ones that run after the room left the screen.
  const roomLeftSeatRef = useRef<MultiplayerRoomLeftSeat | null>(null)
  // Code of the room whose "Abandonar de vez" waits for the server. The server records the leave
  // before it answers, so a snapshot or a refusal can report the lost seat first: still an abandon.
  const abandoningRoomRef = useRef<string | null>(null)
  const trackRoomLeft = useCallback((exit: MultiplayerRoomExit, options?: { roomCode?: string; roomId?: string; beacon?: boolean }) => {
    const seat = roomLeftSeatRef.current
    if (!seat) return
    if (options?.roomCode && seat.room.code !== options.roomCode) return
    if (options?.roomId && seat.room.id !== options.roomId) return
    const abandoning = abandoningRoomRef.current === seat.room.code && (exit === 'draft_abandoned' || exit === 'seat_lost')
    trackMultiplayerRoomLeft(seat, abandoning ? 'abandoned' : exit, options?.beacon ? { beacon: true } : undefined)
  }, [])

  const clearRoomTimers = useCallback(() => {
    draftSyncRef.current?.reset()
    if (restoreRetryTimerRef.current != null) {
      window.clearTimeout(restoreRetryTimerRef.current)
      restoreRetryTimerRef.current = null
    }
    if (copiedTimerRef.current != null) {
      window.clearTimeout(copiedTimerRef.current)
      copiedTimerRef.current = null
    }
  }, [])
  const showDraftAbandonment = useCallback((code: string) => {
    trackRoomLeft('draft_abandoned', { roomCode: code })
    clearRoomTimers()
    removeMultiplayerSession(code, auth.userId)
    setSavedSessions(loadMultiplayerSessions(auth.userId))
    setSession(null)
    setSnapshot(null)
    setDraft(null)
    setSpectating(false)
    setSpectateOffer(null)
    setDraftAbandonedCode(code)
    setMsg(null)
  }, [auth.userId, clearRoomTimers, trackRoomLeft])
  const autoConfirmedRef = useRef(false)
  const autoLobbyStartRef = useRef<string | null>(null)
  // Auto-ready guard: `settled` blocks re-entry while a request is in flight (and permanently
  // after a success); a failed attempt re-arms so the next clock tick retries, bounded by
  // AUTO_ROUND_READY_MAX_ATTEMPTS — past that the server-side ready timeout takes over.
  const autoRoundReadyRef = useRef<{ key: string; attempts: number; settled: boolean } | null>(null)
  const roundReadyRequestRef = useRef<string | null>(null)
  // The round and local time of the last ready a seat whose campaign is over sent.
  const campaignOverReadySentRef = useRef<{ key: string; at: number } | null>(null)
  const autoRoundStartRef = useRef<string | null>(null)
  const restoreInitialRoomRef = useRef<string | null>(null)
  const silentRejoinAttemptedRoomsRef = useRef(new Set<string>())
  // Code of the room the player intentionally left this mount. Leaving clears the snapshot,
  // which re-runs the initial-URL restore effect while `initialCode` still points at the room
  // (and, for in-progress rooms, the seat stays saved on purpose) — without this marker the
  // effect would silently rejoin the room the player just asked to leave.
  const intentionalLeaveRef = useRef<string | null>(null)
  const savedMultiplayerRecordRef = useRef<string | null>(null)
  const analyticsTransitionsRef = useRef(new Set<string>())
  const analyticsRoomStatusRef = useRef<{ id: string; status: MultiplayerRoom['status'] } | null>(null)
  const inviteOpenedRef = useRef(false)
  const liveSoundClockRef = useRef<{ key: string; clock: number } | null>(null)
  const liveRoundAnchorRef = useRef<{ key: string; localAt: number } | null>(null)
  const chatMessagesRef = useRef<HTMLDivElement | null>(null)
  const chatFollowBottomRef = useRef(true)
  const chatOpenRef = useRef(false)
  const snapshotRef = useRef<MultiplayerSnapshot | null>(null)
  const transitionSnapshotRef = useRef<MultiplayerSnapshot | null>(null)
  const presenceNoticeStateRef = useRef<MultiplayerPresenceNoticeState>({})
  const pendingSpectateRef = useRef<string | null>(null)
  const authUserRef = useRef(auth.userId)
  const [roomAuthUserId, setRoomAuthUserId] = useState(auth.userId)
  const identityTransitionInitializedRef = useRef(false)
  const previousInitialCodeRef = useRef(normalizeRoomCode(initialCode ?? ''))
  const preferencesScopeRef = useRef(auth.userId)
  const skipPreferencesSaveRef = useRef(false)
  const lastActivityAtRef = useRef(0)
  const markPlayerActive = useCallback(() => { lastActivityAtRef.current = Date.now() }, [])
  const playerIdleForMs = useCallback(
    () => multiplayerPlayerIdleForMs(lastActivityAtRef.current, Date.now(), PLAYER_AFK_AFTER_MS),
    [],
  )
  const trackMultiplayerTransition = useCallback((
    key: string,
    event: AnalyticsEventName,
    params: Record<string, unknown>,
    posthogParams?: Record<string, unknown>,
  ) => {
    if (analyticsTransitionsRef.current.has(key)) return
    analyticsTransitionsRef.current.add(key)
    trackEvent(event, params, posthogParams)
  }, [])

  useEffect(() => { lastActivityAtRef.current = Date.now() }, [])

  useEffect(() => {
    if (preferencesScopeRef.current === auth.userId) return
    const preferences = loadMultiplayerPreferences(auth.userId)
    preferencesScopeRef.current = auth.userId
    skipPreferencesSaveRef.current = true
    setCompetition(preferences.competition)
    setWorldCupCompetition(isWorldCupMultiplayerCompetition(preferences.competition) ? preferences.competition : 'worldcup')
    setBrasileiraoCompetition(isBrasileiraoMultiplayerCompetition(preferences.competition) ? preferences.competition : 'brasileirao')
    setFormationId(preferences.formationId)
    setCapacity(multiplayerRoomSizes(preferences.competition)[0])
    setRoomStyle(preferences.roomStyle)
    setRoomStars(preferences.roomStars)
    setRoomEncyclopedia(preferences.roomEncyclopedia)
    setRoomSpeed(preferences.roomSpeed)
    setLiveSpeed(preferences.roomSpeed)
  }, [auth.userId])

  useEffect(() => {
    if (skipPreferencesSaveRef.current) {
      skipPreferencesSaveRef.current = false
      return
    }
    saveMultiplayerPreferences(auth.userId, { formationId, roomStyle, roomStars, roomEncyclopedia, roomSpeed, competition })
  }, [auth.userId, competition, formationId, roomEncyclopedia, roomSpeed, roomStars, roomStyle])

  useEffect(() => {
    if (inviteOpenedRef.current || !initialCode) return
    if (getAcquisitionContext().entry_type !== 'multiplayer_invite') return
    inviteOpenedRef.current = true
    trackEvent('multiplayer_invite_opened', { join_source: 'invite_link' })
  }, [initialCode])

  // Bearer tokens are account-scoped, so an identity transition always drops the previous
  // account's room. A route transition does the same when it targets a different loaded room or
  // browser Back clears a deep-link code; the room itself writes its code into the URL after
  // joining from the lobby and must survive that steady empty-code state.
  const readLoadedRoomCode = useEffectEvent(() => normalizeRoomCode(snapshot?.room.code ?? ''))
  useEffect(() => {
    const firstRun = !identityTransitionInitializedRef.current
    const identityChanged = authUserRef.current !== auth.userId
    const nextInitialCode = normalizeRoomCode(initialCode ?? '')
    const loadedRoomCode = readLoadedRoomCode()
    const previousInitialCode = previousInitialCodeRef.current
    previousInitialCodeRef.current = nextInitialCode
    const clearedLoadedDeepLink = !!previousInitialCode && !nextInitialCode && !!loadedRoomCode
    if (!firstRun && !identityChanged && !clearedLoadedDeepLink && (!nextInitialCode || nextInitialCode === loadedRoomCode)) return
    if (!firstRun && loadedRoomCode) trackRoomLeft('navigated_away', { roomCode: loadedRoomCode })
    identityTransitionInitializedRef.current = true
    authUserRef.current = auth.userId
    setRoomAuthUserId(auth.userId)
    restoreInitialRoomRef.current = null
    intentionalLeaveRef.current = null
    setSession(null)
    setSnapshot(null)
    setDraft(null)
    setDraftAbandonedCode(null)
    draftSyncRef.current?.reset()
    setSpectating(false)
    if (!auth.userId) {
      setSavedSessions([])
      setRestoringRoom(false)
      return
    }
    const saved = loadMultiplayerSessions(auth.userId)
    setSavedSessions(initialCode ? [] : saved)
    setRestoringRoom(!!initialCode && !!loadMultiplayerSession(initialCode, auth.userId))
  }, [auth.userId, initialCode, trackRoomLeft])

  // Render from a display-localized copy of the snapshot (CPU squad names via tr()); the raw
  // snapshot state keeps the server-canonical strings that snapshot-version hashing relies on.
  // localizeMultiplayerSnapshot reads the language through getLang(): the copy is kept with the
  // language it was made in, so the language toggle makes a new one.
  const lang = getLang()
  const localized = useMemo(
    () => ({ lang, snapshot: localizeMultiplayerSnapshot(snapshot) }),
    [snapshot, lang],
  )
  const localizedSnapshot = localized.snapshot
  const room = localizedSnapshot?.room ?? null
  // The lobby of a phone, the lobby of the site and the lobby beside the rail are three trees, so a
  // window that crosses 640px or 1024px swaps them and would request the band and the 300×250 again
  // at every crossing. The units are those of the lobby that mounted them (the rule of the Home,
  // `useShellPageUnits`); a room has none of them on the page, so the lobby a player comes back to
  // starts over.
  const lobbyUnits = useShellPageUnits(!room)
  const headToHeadOpponentKey = headToHeadSelection?.roomId === room?.id ? headToHeadSelection?.opponentKey ?? null : null
  const roomPlayerActionsSelection = playerActionsSelection && playerActionsSelection.roomId === room?.id ? playerActionsSelection : null
  const selectedPlayerActionsId = roomPlayerActionsSelection?.playerId ?? null
  const selectedPlayerActionsUserKey = roomPlayerActionsSelection?.userKey ?? null
  const selectedChatAuthor = roomPlayerActionsSelection?.author ?? null
  const selectedChatReportMessage = roomPlayerActionsSelection?.reportMessage ?? null
  // The challenge object is new at every render; its key, the account and the room's status say
  // when the status is read again.
  const fetchDailyStatus = useEffectEvent(() => fetchMultiplayerDailyStatus(dailyChallenge))
  useEffect(() => {
    let active = true
    if (!auth.isRegistered) {
      setDailyStatus({ attemptsUsed: 0, bestPoints: 0, bestStars: 0, rank: null })
      setDailyStatusState('ready')
      return () => { active = false }
    }
    setDailyStatusState('loading')
    void fetchDailyStatus().then((result) => {
      if (!active) return
      setDailyStatus(result.status)
      setDailyStatusState(result.ok || result.error === 'cloud-disabled' ? 'ready' : 'error')
    }).catch(() => {
      if (active) setDailyStatusState('error')
    })
    return () => { active = false }
  }, [auth.isRegistered, auth.userId, dailyChallenge.key, room?.status])
  useEffect(() => () => clearRoomTimers(), [room?.id, clearRoomTimers])
  const savedRooms = useMemo<MultiplayerSavedRoom[]>(() => {
    if (room) return []
    const sessionsByCode = new Map(savedSessions.map((saved) => [normalizeRoomCode(saved.roomCode), saved]))
    const roomsByCode = new Map<string, MultiplayerSavedRoom>()
    if (!myRoomsAuthoritative) {
      for (const saved of savedSessions) {
        const code = normalizeRoomCode(saved.roomCode)
        if (!code) continue
        roomsByCode.set(code, { code, session: saved })
      }
      return [...roomsByCode.values()]
    }
    for (const ownRoom of myRooms) {
      const code = normalizeRoomCode(ownRoom.code)
      if (!code) continue
      roomsByCode.set(code, { ...ownRoom, code, session: sessionsByCode.get(code) ?? null })
    }
    // A list without the Durable Object rooms: the legacy rooms are all there (a legacy seat saved
    // here and missing from them is over), the seats of Durable Object rooms saved here are added.
    if (myRoomsPartial) {
      for (const [code, saved] of sessionsByCode) {
        if (code && isMpRoomCode(code) && !roomsByCode.has(code)) roomsByCode.set(code, { code, session: saved })
      }
    }
    return [...roomsByCode.values()]
  }, [myRooms, myRoomsAuthoritative, myRoomsPartial, room, savedSessions])
  useEffect(() => {
    if (!scrollSavedRoomsAfterRefreshRef.current) return
    scrollSavedRoomsAfterRefreshRef.current = false
    if (savedRooms.length > 0) {
      savedRoomsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    }
  }, [savedRooms])
  const players = useMemo(() => localizedSnapshot?.players ?? [], [localizedSnapshot])
  const me = useMemo(() => players.find((p) => p.id === session?.playerId) ?? null, [players, session])
  const catalogRevision = snapshot ? multiplayerRoomCatalogRevision(snapshot.room) : undefined
  // Only the private draft this seat still has to play reads the room's catalog (its offers come from
  // the pool). A ready, live or finished room, a live-draft room (the server holds the offers) and a
  // seat that confirmed or left play on without it: no catalog alert there. The snapshot keeps the
  // server's catalogRevisionUnavailable and pin as they came; only the alert is scoped.
  const catalogBlocked = !!room && room.status === 'drafting' && !isLiveDraftRoom(room)
    && !!me && me.draft_status !== 'confirmed' && me.draft_status !== 'left'
    && (catalogRevision === null || catalogReadBlockedRoomId === room.id)
  const draftKey = room?.status === 'drafting' && me
    ? JSON.stringify([room.id, room.seed, room.started_at, room.engine_version, catalogRevision, me.id, me.slot_number])
    : null
  // A poll can change the pin while the previous pool is loading. Never render that draft.
  const draft = !catalogBlocked && draftKey !== null && draftKey === loadedDraftKey ? loadedDraft : null
  // The seat of the sheet, while the account it was opened for holds it: the sheet closes when the
  // seat row goes to another player.
  const selectedPlayerActions = useMemo(
    () => players.find((p) => p.id === selectedPlayerActionsId && !p.is_cpu && p.id !== me?.id
      && (!isValidUserKey(selectedPlayerActionsUserKey) || p.user_key === selectedPlayerActionsUserKey)) ?? null,
    [me?.id, players, selectedPlayerActionsId, selectedPlayerActionsUserKey],
  )
  const playerActionsTarget = selectedPlayerActions ?? selectedChatAuthor
  useEffect(() => {
    if (!room || room.status === 'lobby' || !session || me?.draft_status !== 'left') return
    showDraftAbandonment(room.code)
  }, [me?.draft_status, room, session, showDraftAbandonment])
  const isSpectating = !!room && spectating && (!session || !me)
  const canChooseLeaveMode = room != null
    && (room.status === 'drafting' || room.status === 'ready' || room.status === 'live')
    && session != null
    && me != null
    && !isSpectating
  const rosterPlayers = useMemo(() => players
    // Confirmed players stay listed even when the server redacted their XI
    // (drafting anti-cheat) so the roster panel can show an explicit notice.
    .filter((p) => p.draft_status !== 'left' && ((Array.isArray(p.xi) && p.xi.length >= 11) || p.draft_status === 'confirmed'))
    .sort((a, b) => a.slot_number - b.slot_number), [players])
  const selectedRosterPlayer = useMemo(() => {
    if (!rosterPlayers.length) return null
    return rosterPlayers.find((p) => p.id === selectedRosterPlayerId)
      ?? rosterPlayers.find((p) => p.id === me?.id)
      ?? rosterPlayers[0]
  }, [me?.id, rosterPlayers, selectedRosterPlayerId])
  const memberPlayerIds = useMemo(() => new Set(players.filter((p) => p.is_member).map((p) => p.id)), [players])
  const adminPlayerIds = useMemo(() => new Set(players.filter((p) => p.is_admin).map((p) => p.id)), [players])
  // Standings, the live header and the bracket read tiers from id sets, so Patrono needs its own.
  const patronPlayerIds = useMemo(() => new Set(players.filter((p) => p.is_patron).map((p) => p.id)), [players])
  const nativeApp = isNativeApp()
  useEffect(() => {
    let active = true
    let removeNativeStateListener: (() => void) | null = null
    const recover = () => {
      roomConnectionRef.current?.recover()
      if (!roomConnectionRef.current && !restoreInFlightRef.current) {
        setRestoreResumeRevision((revision) => revision + 1)
      }
    }
    window.addEventListener('online', recover)
    if (nativeApp) {
      void CapacitorApp.addListener('appStateChange', (state) => {
        if (active && state.isActive) recover()
      }).then((handler) => {
        if (!active) {
          void handler.remove()
          return
        }
        removeNativeStateListener = () => { void handler.remove() }
      })
    }
    return () => {
      active = false
      window.removeEventListener('online', recover)
      removeNativeStateListener?.()
    }
  }, [nativeApp])
  // Gifts settle over the Brazilian PIX rail only. The native app never shows them (rule 3.1.1).
  const webBilling = !nativeApp && !isNativeExperience() && !nativeStoreProvider()
  const nativeBillingUnavailable = !webBilling && !nativeBillingConfigured()
  const giftCheckoutAvailable = webBilling && wooviPixAvailable()
  const isHost = !!room && !multiplayerQueueRoom(room) && !!me && !isSpectating && room.host_player_id === me.id
  const progress = room ? roomProgress(players) : { active: 0, confirmed: 0 }
  const roomUsesDoPresence = mpRoomRoutes(room?.code)
  const isPlayerOnline = (player: MultiplayerPlayer) => (roomUsesDoPresence && mpRoomPlayerConnected(player))
    || multiplayerPlayerOnline(player, nowMs, PLAYER_OFFLINE_AFTER_MS)
  const onlineHumanCount = room?.status === 'lobby'
    ? players.filter((p) => p.draft_status !== 'left' && !p.is_cpu && isPlayerOnline(p)).length
    : progress.active
  const roomMinimumHumans = room ? multiplayerRoomMinimumHumans(room) : MIN_MULTIPLAYER_HUMANS
  const enoughHumansToStart = onlineHumanCount >= roomMinimumHumans
  const hostPlayer = room && !multiplayerQueueRoom(room) ? players.find((p) => p.id === room.host_player_id) ?? null : null
  const roomLink = room ? room.competition === 'weekend' ? new URL('/multi', roomInviteUrl(room.code)).href : roomInviteUrl(room.code) : ''
  const roomLiveState = room?.live_state ?? null
  const heldPresentation = presentation && presentation.roomId === room?.id && presentation.state !== 'ended' ? presentation : null
  // The room moved to another round while the broadcast has not shown the end of this one, whether
  // its own clock is still short of full time ('playing': the local timer and the room snapshot tick
  // apart) or the 3D scene still holds the last moments ('held'): the screen stays on that round,
  // with its actions closed, until the broadcast reports 'ended'. The same round written again (a new
  // createdAt for the same round number) is not the room moving on: the screen follows it.
  const liveHeldOver = !!heldPresentation &&
    heldPresentation.key !== roomEventRoundKey(room?.id, roomLiveState) &&
    roomLiveState?.roundNumber !== heldPresentation.liveState.roundNumber
  const liveState = liveHeldOver && heldPresentation ? heldPresentation.liveState : roomLiveState
  const liveCreatedAt = liveState?.createdAt
  const liveRoundKey = roomEventRoundKey(room?.id, liveState)
  const presentationHeld = !!heldPresentation && heldPresentation.key === liveRoundKey
  // The broadcast reports from its own effects, which run before this screen's effects in the same
  // commit: the ref lets the automatic actions see a report the state does not hold yet.
  const presentationRef = useRef<typeof presentation>(null)
  const presentationRoomId = room?.id
  const reportPresentation = useCallback((fixtureId: string, state: MultiplayerPresentationState | null) => {
    const current = presentationRef.current
    let next = current
    if (state == null) {
      if (current?.fixtureId === fixtureId) next = null
    } else if (presentationRoomId !== undefined && liveState && liveRoundKey &&
      presentationGatesFixture(liveState, fixtureId, isSpectating ? null : me?.id) &&
      !(current?.key === liveRoundKey && current.fixtureId === fixtureId && current.state === state)) {
      next = { roomId: presentationRoomId, key: liveRoundKey, fixtureId, state, liveState }
    }
    if (next === current) return
    presentationRef.current = next
    setPresentation(next)
  }, [presentationRoomId, liveRoundKey, liveState, isSpectating, me?.id])
  const presentationStillPlaying = () => {
    const current = presentationRef.current
    return !!current && current.roomId === room?.id && current.key === liveRoundKey && current.state !== 'ended'
  }
  const spectatorFixtureId = spectatorFixture.key === liveRoundKey ? spectatorFixture.fixtureId : null
  const liveStateSpeed = liveState?.speed ?? 'normal'
  const liveDuration = liveState?.duration ?? 90
  const liveBroadcastDuration = multiplayerLiveStateBroadcastDuration(liveState)
  const myLiveFixture = liveState?.fixtures.find((f) => f.homePlayerId === me?.id || f.awayPlayerId === me?.id) ?? null
  const primaryLiveFixture = myLiveFixture ?? liveState?.fixtures[0] ?? null
  const primaryLiveBroadcastDuration = primaryLiveFixture ? multiplayerFixtureBroadcastDuration(primaryLiveFixture) : liveBroadcastDuration
  const broadcastNow = useCallback(() => multiplayerBroadcastNow(
    liveCreatedAt,
    serverNow(),
    liveRoundAnchorRef.current?.key === liveRoundKey ? liveRoundAnchorRef.current : null,
    Date.now(),
  ), [liveCreatedAt, liveRoundKey])
  const liveClock = liveCreatedAt && liveRoundKey
    ? liveClockFrom(liveCreatedAt, liveStateSpeed, primaryLiveBroadcastDuration, nowMs, primaryLiveFixture)
    : 0
  const liveClockForFixture = (fixture: MultiplayerLiveFixture) => liveCreatedAt
    ? liveClockFrom(liveCreatedAt, liveStateSpeed, multiplayerFixtureBroadcastDuration(fixture), nowMs, fixture)
    : liveClock
  const liveReadyIds = liveState?.readyPlayerIds ?? []
  const liveReady = !!me && !isSpectating && liveReadyIds.includes(me.id)
  const nextRoundLabel = room ? nextMultiplayerRoundLabel(room) : ''
  const localizedNextRoundLabel = localizedMultiplayerRoundLabel(nextRoundLabel, room?.competition)
  const openRoomSheet = roomSheet && roomSheet.roomId === room?.id ? roomSheet.sheet : null
  const showRoomSheet = (sheet: RoomSheet) => {
    if (!room) return
    trackSheetOpen(sheet === 'chat' ? 'room_chat' : 'room_settings', 'multiplayer')
    setRoomSheet({ roomId: room.id, sheet })
  }
  // The shell of a phone opens the chat as a sheet from its bar at the bottom of the room. The page
  // has the floating button, and a wide waiting room keeps the chat open beside the seats.
  // Beside the rail the room has its side column, with the chat docked in it. A draft is the
  // exception: the side of the screen is the draft's, so the code and the chat button are in the
  // head of the room while a draft is on screen. A live draft takes the whole width (one column).
  // The XI draft draws its own side column, the pitch card and its ad, in the side of the room
  // (roomDraftSide), so the pitch starts at the top of the page and not under the head of the room,
  // where it would start in the strip of the anchor ad. The column is there from the first render
  // of the draft, before the squads load, so the room does not change shape when they do.
  const roomDraftOnScreen = room?.status === 'drafting' && (isLiveDraftRoom(room) || (!!me && !isSpectating && me.draft_status !== 'confirmed'))
  const roomAside = rail && !!room && !roomDraftOnScreen
  const roomDraftSide = rail && roomDraftOnScreen && !isLiveDraftRoom(room)
  const roomChatOpen = shell ? roomAside || openRoomSheet === 'chat' : chatOpen || (wideRoom && room?.status === 'lobby')
  const setRoomChatOpen = (open: boolean) => {
    if (!shell) setChatOpen(open)
    else if (roomAside) return
    else if (open) showRoomSheet('chat')
    else setRoomSheet(null)
  }
  const cpuCount = players.filter((p) => p.draft_status !== 'left' && p.is_cpu).length
  const humanCount = players.filter((p) => p.draft_status !== 'left' && !p.is_cpu).length
  // The app shell (the haptic map): someone joining the room while I wait in it is felt. The count
  // starts once I am in, so my own join taps nothing; a room left or started forgets it.
  const waitingRoomId = room?.status === 'lobby' && me && !isSpectating ? room.id : null
  const waitingHumansRef = useRef<{ roomId: string; count: number } | null>(null)
  useEffect(() => {
    const previous = waitingHumansRef.current
    waitingHumansRef.current = waitingRoomId ? { roomId: waitingRoomId, count: humanCount } : null
    if (shell && waitingRoomId && previous?.roomId === waitingRoomId && humanCount > previous.count) haptic('join')
  }, [waitingRoomId, humanCount, shell])
  // The app shell: the error of a request is felt (the haptic map), once per message on screen.
  useEffect(() => {
    if (shell && msg && multiplayerErrorTexts.has(msg)) haptic('error')
  }, [msg, shell])
  const lobbyReadyAt = room?.status === 'lobby' ? Date.parse(room.settings?.lobbyReadyAt ?? '') : NaN
  // A live draft room (Weekend League) has a shorter lobby and a longer, server-driven draft.
  const liveDraftRoom = isLiveDraftRoom(room)
  // The Weekend draw (draft, pool, format) of a rotation room. The server stores it; the screen only reads it.
  const roomRotation = weekendRotationOf(room)
  const roomRotationFormat = roomRotation?.format ?? null
  // Pontos corridos (a round-robin room or a Weekend league16 room) knocks nobody out.
  const leagueRoom = isMultiplayerLeagueRoom(room)
  const refreshRoomConnection = useCallback(() => roomConnectionRef.current?.refresh(), [])
  const lobbyDeadlineAt = enoughHumansToStart && Number.isFinite(lobbyReadyAt) ? lobbyReadyAt + liveDraftLobbyTimeoutMs(room, MULTIPLAYER_TIMING.lobbyTimeoutMs) : null
  const lobbyMsLeft = lobbyDeadlineAt == null ? null : lobbyDeadlineAt - nowMs
  const roomDraftTimeoutMs = liveDraftAwareDraftTimeoutMs(room, multiplayerDraftTimeoutMs(room))
  const draftEndsAt = room?.status === 'drafting' && room.started_at ? Date.parse(room.started_at) + roomDraftTimeoutMs : null
  const draftMsLeft = draftEndsAt ? draftEndsAt - (nowMs || draftEndsAt - roomDraftTimeoutMs) : null
  const roundStartUpdatedAt = room?.status === 'ready' ? Date.parse(room.updated_at) : NaN
  const roundStartDeadlineAt = Number.isFinite(roundStartUpdatedAt) ? roundStartUpdatedAt + MULTIPLAYER_TIMING.roundStartTimeoutMs : null
  const roundStartMsLeft = roundStartDeadlineAt ? roundStartDeadlineAt - nowMs : null
  // The server ends a round at the room clock plus the stoppage of every match of it (holdMs), and
  // answers a ready sent before that with the room as it is.
  const liveServerBroadcastEndsAt = room?.status === 'live' && liveState
    ? Date.parse(liveState.createdAt) + multiplayerLiveDurationMs(liveState.speed, liveBroadcastDuration) + (liveState.holdMs ?? 0)
    : null
  const liveReadyDeadlineAt = liveServerBroadcastEndsAt != null && liveState?.tournamentComplete !== true
    ? liveServerBroadcastEndsAt + MULTIPLAYER_TIMING.roundReadyTimeoutMs
    : null
  const liveReadyMsLeft = liveReadyDeadlineAt ? liveReadyDeadlineAt - nowMs : null
  // The round ends on screen when the room clock and the broadcast on screen have both ended it.
  const liveComplete = multiplayerLiveStateBroadcastComplete(liveState, liveClockForFixture) && !presentationHeld
  const showLiveReplay = !!liveState && !liveComplete && (liveHeldOver || (room?.status !== 'live' && (room?.status === 'ready' || room?.status === 'finished')))
  const liveDisplayStatus = showLiveReplay ? 'live' : room?.status
  const revealedLiveState = revealedMultiplayerLiveState(liveState, liveDisplayStatus, liveComplete)
  const transitionSnapshot = useMemo<MultiplayerSnapshot | null>(() => {
    if (!localizedSnapshot) return null
    return {
      ...localizedSnapshot,
      room: {
        ...localizedSnapshot.room,
        live_state: revealedLiveState,
      },
    }
  }, [localizedSnapshot, revealedLiveState])
  const finalLiveRound = liveState?.tournamentComplete === true
  const effectiveLiveReady = liveComplete && liveReady
  const pendingCupEntry = multiplayerPendingCupEntry(room, players, me?.id, revealedLiveState)
  const meEliminated = !pendingCupEntry && isPlayerEliminated(revealedLiveState, me?.id, leagueRoom)
  // Knocked out, or the room ended (a league room included): the seat readies itself after the round.
  const meCampaignOver = !pendingCupEntry && isPlayerCampaignOver(revealedLiveState, me?.id)
  const alreadyEliminatedSpectator = !!revealedLiveState && meEliminated && !myLiveFixture
  const canStartLiveRound = !!room && room.status === 'ready' && (!liveState || liveComplete) && nextMultiplayerRoundAvailable(room, players)

  // Store review request (src/reviewPrompt.ts). A room view whose tournament has not ended on screen
  // holds every request ("sala ao vivo"). Once it has, a seat in the top 3 is a good moment, unless
  // its last match was a defeat; only when the end happens here, not when a finished room reopens.
  const roomOverOnScreen = finalLiveRound && liveComplete
  useEffect(() => {
    setReviewPromptHold('live-room', roomViewActive && !roomOverOnScreen)
  }, [roomViewActive, roomOverOnScreen])
  useEffect(() => () => setReviewPromptHold('live-room', false), [])
  const reviewTopThree = useMemo(
    () => roomOverOnScreen && !!session && !!me && !isSpectating && multiplayerRoomTopThree(room, players, me.id),
    [roomOverOnScreen, session, me, isSpectating, room, players],
  )
  useReviewPromptMoment(reviewTopThree ? 'room_top3' : null, {
    key: room?.id ?? null,
    afterLoss: reviewTopThree && multiplayerLastMatchLost(liveState, me?.id),
    onlyAfterTransition: true,
  })

  // multiplayer_room_left: the seat of this render, and the ways out that are not a button or a
  // refusal of the server (src/multiplayerRoomLeft.ts lists them all).
  useEffect(() => {
    roomLeftSeatRef.current = room && session && me
      ? {
          room,
          me,
          spectating: isSpectating,
          participantRole: isHost ? 'host' : 'guest',
          humanCount,
          cpuCount,
          campaignOver: isPlayerCampaignOver(room.live_state ?? null, me.id),
        }
      : null
  })
  useEffect(() => {
    const onPageHide = () => trackRoomLeft('page_closed', { beacon: true })
    window.addEventListener('pagehide', onPageHide)
    return () => {
      window.removeEventListener('pagehide', onPageHide)
      // The screen went away with the room on it: another tab or screen of the app, or another
      // account (App keys the screen by the account).
      trackRoomLeft('navigated_away')
    }
  }, [trackRoomLeft])

  // Every seated player emits the same low-cardinality lifecycle boundaries. The local room/player
  // IDs are used only for in-memory duplicate suppression and are never included in GA payloads.
  const trackRoomStatus = useEffectEvent(() => {
    if (!room) {
      analyticsRoomStatusRef.current = null
      return
    }
    const previous = analyticsRoomStatusRef.current
    const sameRoom = previous?.id === room.id
    if (session && me && !isSpectating && sameRoom && previous.status === 'lobby' && room.status !== 'lobby') {
      trackMultiplayerTransition(`started:${room.id}:${session.playerId}`, 'multiplayer_room_started', {
        visibility: room.visibility,
        competition: room.competition,
        capacity: room.capacity,
        human_count: humanCount,
        cpu_count: cpuCount,
        participant_role: isHost ? 'host' : 'guest',
        lobby_duration_msec: Math.max(0, Date.now() - Date.parse(room.created_at)),
      }, {
        room_kind: multiplayerRoomKind(room),
        // How long this seat waited in the lobby: the room's start minus the seat's join, both
        // server times. "Jogar agora" is measured against the other rooms with it.
        seat_wait_msec: seatWaitMsec(room.started_at, me.joined_at),
      })
    }
    if (session && me && !isSpectating && sameRoom && previous.status !== 'finished' && room.status === 'finished') {
      const startedAt = room.started_at ? Date.parse(room.started_at) : NaN
      trackMultiplayerTransition(`completed:${room.id}:${session.playerId}`, 'multiplayer_room_completed', {
        visibility: room.visibility,
        competition: room.competition,
        capacity: room.capacity,
        human_count: humanCount,
        cpu_count: cpuCount,
        participant_role: isHost ? 'host' : 'guest',
        tournament_duration_msec: Number.isFinite(startedAt) ? Math.max(0, Date.now() - startedAt) : undefined,
      }, {
        room_kind: multiplayerRoomKind(room),
        final_rank: multiplayerFinalRank(room, players, me.id),
        // The seat sent multiplayer_room_left (a way out that kept the seat) and came back.
        returned_after_exit: multiplayerRoomLeftSent(room.id, me.id),
      })
    }
    analyticsRoomStatusRef.current = { id: room.id, status: room.status }
  })
  useEffect(() => {
    trackRoomStatus()
  }, [room?.id, room?.status, session?.playerId, me?.id, isSpectating, humanCount, cpuCount, isHost])
  const headlineOutcome = multiplayerHeadlineOutcome(revealedLiveState, players, me?.id, room, { revealChampion: liveComplete, pendingEntry: !!pendingCupEntry })
  const headlineReady = !!headlineOutcome && (liveComplete || alreadyEliminatedSpectator)
  // The app shell: a room won is felt (a title, the haptic map), once, when its headline shows after
  // the last round. The seat is armed while the headline is not ready, so a finished room opened
  // again taps nothing.
  const titleSeat = room && me ? `${room.id}:${me.id}` : null
  const roomWon = headlineReady && headlineOutcome?.isChampion === true
  const titleHapticArmedRef = useRef<string | null>(null)
  useEffect(() => {
    if (!titleSeat) return
    if (!headlineReady) {
      titleHapticArmedRef.current = titleSeat
      return
    }
    if (!shell || !roomWon || titleHapticArmedRef.current !== titleSeat) return
    titleHapticArmedRef.current = null
    haptic('title')
  }, [titleSeat, headlineReady, roomWon, shell])
  const rankingPointsNotice = multiplayerRankingPointsNotice(revealedLiveState, me?.id)
  const showLivePanel = !!liveState && (room?.status === 'live' || showLiveReplay)
  const liveSideClock = liveDisplayStatus === 'live' ? liveClockForFixture : undefined
  const showLiveBracket = !!revealedLiveState && shouldRenderMultiplayerBracket(revealedLiveState, liveDisplayStatus, liveComplete)
  const showLiveTables = !!room && !!revealedLiveState && shouldRenderMultiplayerTables(revealedLiveState, liveDisplayStatus, liveComplete)
  // Scoped to its room, so a new room starts on 'table' without a passive reset effect that could
  // land after (and undo) the first tab click once the room has rendered.
  const [championshipTabSelection, setChampionshipTabSelection] = useState<{ roomId: string; tab: string } | null>(null)
  const showRoomMagazine = room?.status === 'ready' || room?.status === 'live' || room?.status === 'finished'
  // Beside the rail the room is laid out in columns (roomColumns), another tree than the room of
  // the site: a window that crosses 1024px mounts the whole room again, and its unit with it, a new
  // request at every crossing. As in the lobby (`lobbyUnits`), a unit is of the page that mounted
  // it. A room has one unit at a time and each stage is a page of its own, so the next stage
  // starts over at the width the window has then: the waiting room, the XI draft (the unit is the
  // draft's, which takes the answer as `adUnits`) and the room from its first round on.
  // In the phone shell the waiting room and the XI draft are a segment of the room, so 640px mounts
  // them again too. From the first round on the phone shell keeps the tree of the site, and the
  // unit with it: that stage keeps the rule across 1024px only.
  const waitingRoomUnits = useShellPageUnits(room?.status === 'lobby' && !isSpectating)
  const roomDraftUnits = useShellPageUnits(room?.status === 'drafting' && !isLiveDraftRoom(room) && !!me && me.draft_status !== 'confirmed')
  const roomMagazineUnits = useShellPageUnits(showRoomMagazine, 'rail')
  // The segments of a room in the app shell: the room itself (the seats, the draft, the match) and
  // the squads; from the first round on, the table and the scorers too. A choice lasts until the room
  // calls the player back: a draft or a round that starts shows itself.
  const roomSegments: readonly RoomSegment[] = showRoomMagazine ? ['room', 'table', 'roster', 'ranking'] : ['room', 'roster']
  const roomMoment = room?.status === 'live' ? liveRoundKey : room?.status === 'drafting' ? 'drafting' : null
  const roomSegment: RoomSegment = roomSegmentSelection && roomSegmentSelection.roomId === room?.id
    && (roomMoment == null || roomSegmentSelection.moment === roomMoment)
    && roomSegments.includes(roomSegmentSelection.segment)
    ? roomSegmentSelection.segment
    : 'room'
  const setRoomSegment = (segment: RoomSegment) => { if (room) setRoomSegmentSelection({ roomId: room.id, moment: roomMoment, segment }) }
  // In the shell the three panels of the tournament are segments of the room. The table also sits
  // under the matches in the first segment, as the default tab of the site had it.
  const roomTableUnderMatches = shell && showRoomMagazine && roomSegment === 'room'
  const championshipTab = shell
    ? roomSegment === 'room' ? 'table' : roomSegment
    : championshipTabSelection && championshipTabSelection.roomId === room?.id ? championshipTabSelection.tab : 'table'
  const setChampionshipTab = (tab: string) => { if (room) setChampionshipTabSelection({ roomId: room.id, tab }) }
  const selectChampionshipRoster = (playerId: string) => {
    setSelectedRosterPlayerId(playerId)
    if (shell) setRoomSegment('roster')
    else setChampionshipTab('roster')
    // In the shell the squads open under the segmented control, so the page goes back to it.
    const target = shell ? 'room-tab-roster' : 'room-championship'
    requestAnimationFrame(() => document.getElementById(target)?.scrollIntoView?.({ block: 'start', behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }))
  }
  const confirmedRoomPlayers = players.filter((player) => player.draft_status === 'confirmed').length
  const railCompetition = room?.competition
  const railCurrentRound = room?.current_round
  const railRoundCount = useMemo(() => railCurrentRound !== undefined && roomRotationFormat === 'league16'
    ? Math.max(railCurrentRound, WEEKEND_FORMAT_ROUNDS.league16)
    : railCurrentRound !== undefined && railCompetition !== undefined && isRoundRobinMultiplayerCompetition(railCompetition) &&
      confirmedRoomPlayers >= 2 && confirmedRoomPlayers % 2 === 0
      ? Math.max(railCurrentRound, doubleRoundRobin(confirmedRoomPlayers).length)
      : Math.max(1, (railCurrentRound ?? 0) + (liveComplete && finalLiveRound ? 0 : 1)),
  [railCompetition, railCurrentRound, roomRotationFormat, confirmedRoomPlayers, liveComplete, finalLiveRound])
  const nextOpponent = nextMultiplayerOpponent(room, players, isSpectating ? undefined : me?.id, { revealKnockout: room?.status !== 'live' || liveComplete })
  const nextRoundFixtures = useMemo(
    () => multiplayerNextRoundFixtures(room, players, room?.status !== 'live' || liveComplete),
    [liveComplete, players, room],
  )
  const profileName = cleanProfileNameInput(displayName)
  const currentProfileName = auth.displayName ?? ''
  // The rule of the profile-name function, on the nick as it was typed: cleaning it drops the
  // symbols of "p0rr@", so the form answers before it cleans. The nick the account already has is
  // not judged.
  const profileNameNotAllowed = useMemo(
    () => profileName.length >= 2 && profileName !== currentProfileName && isDisplayNameNotAllowed(displayName, profileName),
    [displayName, profileName, currentProfileName],
  )
  // The name a room request carries, which the server takes as the first nick of an account that
  // has none: never a refused one.
  const roomProfileName = profileNameNotAllowed ? '' : profileName
  const profileNameChangedAtMs = auth.displayNameChangedAt ? Date.parse(auth.displayNameChangedAt) : NaN
  const profileNameCooldownAt = profileNameNextAt ?? (!auth.paid && Number.isFinite(profileNameChangedAtMs)
    ? new Date(profileNameChangedAtMs + DISPLAY_NAME_COOLDOWN_MS).toISOString()
    : null)
  const profileNameMsLeft = profileNameCooldownAt ? Date.parse(profileNameCooldownAt) - nowMs : 0
  const profileNameBlocked = !auth.paid && profileNameMsLeft > 0 && profileName !== currentProfileName
  const canSaveProfileName = auth.cloudEnabled && auth.isRegistered && profileName.length >= 2 && profileName !== currentProfileName && !profileNameBlocked && !profileNameNotAllowed
  const profileNameConfirmed = profileName.length >= 2 && profileName === currentProfileName
  // While the launch lock of a competition lasts, only its tier creates a room of it: in season 7
  // the six leagues and the Copa Sudamericana stay locked for a member who is not a Patrono. The
  // Libertadores has no launch lock: a member creates its room, a free account does not. The
  // server decides (multiplayer-room createRoom); this is what the form shows.
  const createMissingTier = multiplayerCreateMissingTier(competition, auth)
  const createCompetitionPatronLocked = createMissingTier === 'patron'
  const createCompetitionLocked = createMissingTier !== null
  const createPrivateRoomLocked = !canHostMultiplayerVisibility(visibility, auth.paid)
  const dailyAttemptLimit = multiplayerDailyAttemptLimit(auth.paid)
  const dailyAttemptsLeft = Math.max(0, dailyAttemptLimit - dailyStatus.attemptsUsed)
  const weekendRoomSummary = rooms.find(summary => summary.room.competition === 'weekend' && summary.room.status === 'lobby') ?? null
  // The forming "Jogar agora" lobby, as the listing shows it (online humans, timer).
  const quickRoomSummary = rooms.find(summary => summary.room.status === 'lobby' && isQuickPlayRoom(summary.room)) ?? null
  const dailyRoomSummary = rooms.find((summary) => summary.room.settings?.dailyChallenge?.key === dailyChallenge.key) ?? null
  const roomDailyChallenge = room?.settings?.dailyChallenge?.key === dailyChallenge.key
    ? room.settings.dailyChallenge
    : null
  const profileNameTimerVisible = !room && !auth.paid && profileNameMsLeft > 0 && profileName !== currentProfileName
  const publicLobbyTimersVisible = !room && rooms.some((summary) => summary.room.status === 'lobby' && !!summary.room.settings?.lobbyReadyAt)
  const roomTimersVisible = !!room && (
    room.status === 'lobby' ||
    room.status === 'drafting' ||
    room.status === 'ready' ||
    room.status === 'live' ||
    showLiveReplay
  )
  const needsNowTicker = profileNameTimerVisible || publicLobbyTimersVisible || roomTimersVisible
  const chatRoomId = room?.id
  const chatCanWrite = !!room && !isSpectating && !!session && !!me

  // A room change empties the chat in the render that changes the room, before the next room's
  // connection exists. A timer or an effect would run at some point after that render, with nothing
  // ordering it against the first chat answer of the next room: when the answer came first, the
  // clean-up emptied a history that later reads never bring back (they send the chat cursor).
  if (roomChat.roomId !== chatRoomId) {
    setRoomChat({ roomId: chatRoomId, messages: [], notices: [], unread: 0, unreadLineIds: [] })
    setPendingRoomEvents([])
    setChatTab('room')
    setChatText('')
    setChatWarning('')
    setChatSending(false)
  }
  const { messages: chatMessages, notices: roomEvents, unread: chatUnread } = roomChat
  const markRoomChatRead = useCallback(() => {
    setRoomChat((chat) => chat.unread === 0 && chat.unreadLineIds.length === 0
      ? chat
      : { ...chat, unread: 0, unreadLineIds: [] })
  }, [])
  // The name a line shows: the name its author has in the room now, so a name reset shows on the
  // lines the chat already has (it never reads them again). A line whose author holds no seat keeps
  // the name it was stored with, and so does every line of an answer that names no author.
  const chatLineName = (message: ChatTimelineMessage, author = chatLineAuthor(players, message)) =>
    !message.system && author.known && author.seat ? author.seat.display_name : message.display_name
  // The viewer's own line: the account of the viewer's seat wrote it, in whatever seat row (a
  // player who left a seat and took another has lines in both). An answer that names no author
  // gives the seat of the line, so it is then the line of the viewer's seat, as before.
  const mySeatUserKey = isValidUserKey(me?.user_key) ? me.user_key : null
  const ownChatLine = useCallback((author: ChatLineAuthor) => author.known
    ? mySeatUserKey !== null && author.userKey === mySeatUserKey
    : !!author.seat && author.seat.id === me?.id, [me?.id, mySeatUserKey])
  // What a player line is to the viewer, by the account that wrote it, whoever holds its seat row
  // now: the viewer's own, a line of an account the viewer muted, or a line of somebody else. The
  // chat hides a muted line, and only a line of somebody else counts as unread.
  // The mutes live in storage, read when a line is weighed. The scope is new when the account
  // changes or the viewer mutes or unmutes someone, so whatever weighs the lines weighs them again.
  const muteScope = useMemo(() => ({ userId: auth.userId, revision: muteRevision }), [auth.userId, muteRevision])
  const chatLineStanding = useCallback((message: ChatTimelineMessage, atMs: number): 'own' | 'muted' | 'other' => {
    const author = chatLineAuthor(players, message)
    if (ownChatLine(author)) return 'own'
    return author.userKey && isMuted(muteScope.userId, author.userKey, atMs) ? 'muted' : 'other'
  }, [muteScope, ownChatLine, players])
  // The connection of the room keeps the appender of the render that opened it: the appender reads
  // the players and the mutes of now through this ref.
  const chatLineStandingRef = useRef(chatLineStanding)
  useEffect(() => {
    chatLineStandingRef.current = chatLineStanding
  }, [chatLineStanding])

  // roomId is the room the messages come from. The connection of the room the player left is closed
  // by an effect, and a message sent there can be answered later still: neither may reach the chat
  // of the next room, or count as unread there.
  const appendChatMessages = useCallback((roomId: string, messages: MultiplayerChatMessage[], incoming = false) => {
    if (messages.length === 0) return
    // Sample visibility, authors and mutes at delivery, not during a replay of the updater.
    const arrivedAt = Date.now()
    const unreadIds = incoming && !chatOpenRef.current
      ? new Set(messages.filter((message) => chatLineStandingRef.current(message, arrivedAt) === 'other').map((message) => message.id))
      : null
    setRoomChat((chat) => {
      if (chat.roomId !== roomId) return chat
      const seen = new Set(chat.messages.map((item) => item.id))
      const added = messages.filter((message) => !seen.has(message.id))
      if (added.length === 0) return chat
      const unread = added.filter((message) => unreadIds?.has(message.id)).map((message) => message.id)
      return {
        ...chat,
        unread: Math.min(99, chat.unread + unread.length),
        // Keep the ids for lines the DO room may take back. As with the badge, cap this at 99.
        unreadLineIds: unread.length > 0 ? [...new Set([...chat.unreadLineIds, ...unread])].slice(-99) : chat.unreadLineIds,
        messages: [...chat.messages, ...added]
          .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at) || a.id.localeCompare(b.id))
          .slice(-CHAT_MAX_MESSAGES),
      }
    })
  }, [])

  // A Durable Object room took lines back (it forgot a deleted account). `history` is every line
  // the room's socket holds: a line of the chat that is not among them leaves the page, and so does
  // the actions sheet opened from it, which quotes it. Nothing here is a new message, and a line
  // taken back stops counting as unread. The legacy chat never calls this.
  const keepChatMessages = useCallback((roomId: string, history: MultiplayerChatMessage[]) => {
    const inRoom = new Set(history.map((message) => message.id))
    // A sheet can still quote a line that has already aged out of the page's chat window.
    setPlayerActionsSelection((selection) => (
      selection?.roomId === roomId && selection.reportMessage && !inRoom.has(selection.reportMessage.id)
        ? null
        : selection
    ))
    // A history that fills the chat by itself pushes every older line out of it, taken back or not
    // (the cap of appendChatMessages, which gets the same lines next): such a line keeps its count,
    // as any line the cap drops.
    const fullFrom = history.length >= CHAT_MAX_MESSAGES
      ? Math.min(...history.map((message) => Date.parse(message.created_at)))
      : Number.NEGATIVE_INFINITY
    setRoomChat((chat) => {
      if (chat.roomId !== roomId) return chat
      const messages = chat.messages.filter((message) => inRoom.has(message.id))
      if (messages.length === chat.messages.length) return chat
      const gone = new Set(chat.messages.filter((message) =>
        !inRoom.has(message.id) && Date.parse(message.created_at) >= fullFrom,
      ).map((message) => message.id))
      const unreadLineIds = chat.unreadLineIds.filter((id) => !gone.has(id))
      return {
        ...chat,
        messages,
        unread: Math.max(0, chat.unread - (chat.unreadLineIds.length - unreadLineIds.length)),
        unreadLineIds,
      }
    })
  }, [])

  const releaseRoomEvents = useCallback((events: ChatNoticeEvent[], incoming = true) => {
    if (events.length === 0 || !chatRoomId) return
    const releasedAt = new Date().toISOString()
    const countAsUnread = incoming && !chatOpenRef.current
    setRoomChat((chat) => {
      if (chat.roomId !== chatRoomId) return chat
      const seen = new Set(chat.notices.map((event) => event.id))
      // A gift notice keeps its server time, like a chat message. Other notices take the moment
      // the screen reveals them.
      const added = events
        .filter((event) => !seen.has(event.id))
        .map((event) => event.kind === 'gift' ? event : { ...event, createdAt: releasedAt })
      if (added.length === 0) return chat
      return {
        ...chat,
        notices: [...chat.notices, ...added].slice(-CHAT_MAX_MESSAGES),
        unread: countAsUnread ? Math.min(99, chat.unread + added.length) : chat.unread,
      }
    })
  }, [chatRoomId])

  const queueRoomEvents = useCallback((events: PendingRoomEvent[]) => {
    if (events.length === 0) return
    setPendingRoomEvents((prev) => {
      const seen = new Set(prev.map((item) => item.event.id))
      const added = events.filter((item) => !seen.has(item.event.id))
      if (added.length === 0) return prev
      return [...prev, ...added].slice(-CHAT_MAX_MESSAGES)
    })
  }, [])

  useEffect(() => {
    setChatConsent(hasChatConsent(auth.userId))
    setAutoReadyEnabled(getAutoReady(auth.userId))
    setAutoStartEnabled(getAutoStart(auth.userId))
  }, [auth.userId])

  useEffect(() => {
    let stored = ''
    try { stored = auth.userId ? localStorage.getItem(scopedStorageKey(NAME_KEY, auth.userId)) ?? '' : '' } catch { /* ignore */ }
    setDisplayName(auth.displayName || stored || suggestedName())
    if (auth.displayName) setProfileNameNextAt(null)
  }, [auth.displayName, auth.userId])

  useEffect(() => {
    try {
      if (auth.userId && displayName.trim()) {
        localStorage.setItem(scopedStorageKey(NAME_KEY, auth.userId), displayName.trim())
      }
    } catch { /* ignore */ }
  }, [displayName, auth.userId])

  useEffect(() => {
    // Drop selections that belong to another room (so leaving and coming back never reopens them),
    // but keep one already made for this room: this effect can flush after the first tap.
    const roomId = room?.id
    setPlayerActionsSelection((current) => current && current.roomId !== roomId ? null : current)
    setChampionshipTabSelection((current) => current && current.roomId !== roomId ? null : current)
    setGiftTarget(null)
    transitionSnapshotRef.current = null
    presenceNoticeStateRef.current = {}
  }, [room?.id])

  useEffect(() => {
    if (!transitionSnapshot) {
      transitionSnapshotRef.current = null
      presenceNoticeStateRef.current = {}
      return
    }
    const firstSnapshot = transitionSnapshotRef.current === null
    const previousSnapshot = transitionSnapshotRef.current ?? initialTransitionSnapshot(transitionSnapshot)
    // Each notice keeps the account of its seat, so its name follows that account only (a seat row
    // of the lobby goes to the next player).
    const events: ChatNoticeEvent[] = [
      ...multiplayerSnapshotTransitionEvents(previousSnapshot, transitionSnapshot)
        .filter((event) => event.kind !== 'left' || !presenceNoticeStateRef.current[event.playerId]?.absentNotified)
        .map((event) => chatNoticeEvent(event, transitionSnapshot, previousSnapshot)),
      ...multiplayerGiftTransitionEvents(previousSnapshot, transitionSnapshot),
    ]
    transitionSnapshotRef.current = transitionSnapshot
    // A gift notice already in the chat takes the names the server sends now (a name reset).
    setRoomChat((chat) => {
      if (chat.roomId !== transitionSnapshot.room.id) return chat
      const notices = withCurrentMultiplayerGiftNames(chat.notices, transitionSnapshot)
      return notices === chat.notices ? chat : { ...chat, notices }
    })
    if (events.length === 0) return
    const roundKey = roomEventRoundKey(transitionSnapshot.room.id, transitionSnapshot.room.live_state)
    const immediateEvents: ChatNoticeEvent[] = []
    const pendingEvents: PendingRoomEvent[] = []
    const giftHistory: ChatNoticeEvent[] = []
    for (const event of events) {
      // Gifts that were already in the room when it opened are history, like the chat backlog.
      if (event.kind === 'gift' && firstSnapshot) {
        giftHistory.push(event)
      } else if (event.kind !== 'eliminated' || !roundKey || liveComplete) {
        immediateEvents.push(event)
      } else {
        pendingEvents.push({ roundKey, event })
      }
    }
    releaseRoomEvents(giftHistory, false)
    // An elimination already settled when the room opened is history too: it shows in the chat and
    // does not count as unread.
    releaseRoomEvents(immediateEvents, !firstSnapshot)
    queueRoomEvents(pendingEvents)
  }, [liveComplete, queueRoomEvents, releaseRoomEvents, transitionSnapshot])

  useEffect(() => {
    const presenceSnapshot = roomUsesDoPresence && transitionSnapshot
      ? mpRoomPresenceSnapshot(transitionSnapshot, nowMs)
      : transitionSnapshot
    const result = multiplayerPresenceTransitionEvents(presenceNoticeStateRef.current, presenceSnapshot, nowMs, {
      offlineAfterMs: PLAYER_OFFLINE_AFTER_MS,
      debounceMs: MULTIPLAYER_PRESENCE_ABSENCE_DEBOUNCE_MS,
    })
    presenceNoticeStateRef.current = result.state
    releaseRoomEvents(result.events.map((event) => chatNoticeEvent(event, transitionSnapshot)))
  }, [nowMs, releaseRoomEvents, roomUsesDoPresence, transitionSnapshot])

  useEffect(() => {
    const releasableEvents = pendingRoomEvents.filter((item) =>
      !liveRoundKey || item.roundKey !== liveRoundKey || liveComplete,
    )
    if (releasableEvents.length === 0) return
    const releasableIds = new Set(releasableEvents.map((item) => item.event.id))
    setPendingRoomEvents((prev) => prev.filter((item) => !releasableIds.has(item.event.id)))
    releaseRoomEvents(releasableEvents.map((item) => item.event))
  }, [liveComplete, liveRoundKey, pendingRoomEvents, releaseRoomEvents])

  const fullChatTimeline = useMemo<ChatTimelineMessage[]>(() => {
    const systemMessages = chatRoomId
      ? roomEvents
        .map((event) => ({ ...event, playerName: chatNoticeName(players, event, roomUsesDoPresence) }))
        .map((event) => roomEventChatMessage(chatRoomId, event))
      : []
    return [
      ...chatMessages,
      ...systemMessages,
    ].sort((a, b) =>
      Date.parse(a.created_at) - Date.parse(b.created_at) ||
      a.id.localeCompare(b.id),
    ).slice(-CHAT_MAX_MESSAGES)
  }, [chatMessages, chatRoomId, players, roomEvents, roomUsesDoPresence])

  // A mute is of an account: it hides the lines that account wrote, whoever holds their seat now.
  const chatTimeline = useMemo(
    () => fullChatTimeline.filter((message) => message.system || chatLineStanding(message, nowMs) !== 'muted'),
    [chatLineStanding, fullChatTimeline, nowMs],
  )

  const saveProfileName = async () => {
    if (profileNameNotAllowed) return
    const name = cleanProfileNameInput(displayName)
    setDisplayName(name)
    if (!canSaveProfileName || name.length < 2) return
    setBusy(true)
    setMsg(null)
    const result = await auth.updateDisplayName(name)
    setBusy(false)
    setProfileNameNextAt(result.nextDisplayNameChangeAt ?? null)
    if (!result.ok) {
      setMsg(result.error === 'display-name-locked'
        ? L('A troca de nome está bloqueada para esta conta.', 'Name changes are blocked for this account.', 'El cambio de nombre está bloqueado para esta cuenta.')
        : result.error === 'display-name-cooldown'
          ? L('Ainda não liberou trocar o nick.', 'Nickname change is not available yet.', 'Todavía no puedes cambiar el nick.')
          : result.error === 'display-name-taken'
            ? L('Esse nick já está em uso.', 'That nickname is already taken.', 'Ese nick ya está en uso.')
            : isNameNotAllowedError(result.error)
              ? nameNotAllowedMessage()
              : L('Não consegui trocar o nick agora.', 'Could not change the nickname right now.', 'No pude cambiar el nick ahora.'))
      return
    }
    setDisplayName(name)
    setMsg(L('Nick atualizado.', 'Nickname updated.', 'Nick actualizado.'))
  }

  useEffect(() => {
    snapshotRef.current = snapshot
  }, [snapshot])

  useEffect(() => {
    chatOpenRef.current = roomChatOpen && chatTab === 'room'
    if (chatOpenRef.current) markRoomChatRead()
  }, [roomChatOpen, chatTab, markRoomChatRead])

  useEffect(() => {
    chatFollowBottomRef.current = true
  }, [roomChatOpen, chatTab, chatRoomId])

  useEffect(() => {
    if (!roomChatOpen || chatTab !== 'room' || !chatFollowBottomRef.current) return
    const node = chatMessagesRef.current
    if (!node) return
    // Only move the message pane. scrollIntoView also moves the page and interrupted readers
    // whenever a player joined (presence notices are part of the chat timeline).
    const frame = window.requestAnimationFrame(() => {
      if (chatFollowBottomRef.current) node.scrollTop = node.scrollHeight
    })
    return () => window.cancelAnimationFrame(frame)
  }, [roomChatOpen, chatTab, chatTimeline.length, chatRoomId, chatConsent])

  const loadPublicRooms = async () => {
    if (!auth.isRegistered && !guestVisitor) return
    setPublicRoomsRefreshing(true)
    try {
      const res = await multiplayerRequest('list_public', { includePrivate: canListPrivateMultiplayerRooms(auth.email) })
      if (res.ok) {
        setRooms(sortRoomSummaries(res.rooms ?? []))
        setActiveRooms(sortRoomSummaries(res.activeRooms ?? []))
        setQuickPlay(quickPlayStatusOf(res.quickPlay))
        setPublicRoomsUpdatedAt(Date.now())
        setPublicRoomsError(false)
      } else {
        setPublicRoomsError(true)
        setMsg(multiplayerErrorMessage(new Error(res.error ?? 'list-public-failed')))
      }
    } finally {
      setPublicRoomsRefreshing(false)
    }
  }
  // Pull to refresh (and "Tentar" of the offline bar): the lobby of a phone reads its rooms again.
  useAppRefresh(phone && !roomViewActive ? () => Promise.all([loadPublicRooms(), refreshMyRooms()]) : null)

  useEffect(() => {
    if (!auth.cloudEnabled || !(auth.isRegistered || guestVisitor) || room?.id) return
    let cancelled = false
    let timer: number | null = null
    let consecutiveErrors = 0

    const hidden = () => typeof document !== 'undefined' && document.visibilityState === 'hidden'

    const clearTimer = () => {
      if (!timer) return
      window.clearTimeout(timer)
      timer = null
    }

    const scheduleRefresh = () => {
      if (cancelled) return
      clearTimer()
      if (hidden()) return
      const backoff = Math.min(consecutiveErrors, 2)
      timer = window.setTimeout(
        () => { void refresh() },
        multiplayerJitteredDelay(
          MULTIPLAYER_POLLING.publicRoomRefreshMs * (2 ** backoff),
          MULTIPLAYER_POLLING.publicRoomRefreshJitterMs,
        ),
      )
    }

    const refresh = async () => {
      if (hidden()) {
        scheduleRefresh()
        return
      }
      const res = await multiplayerRequest('list_public', { includePrivate: canListPrivateMultiplayerRooms(auth.email) })
      if (!cancelled && res.ok) {
        consecutiveErrors = 0
        setRooms(sortRoomSummaries(res.rooms ?? []))
        setActiveRooms(sortRoomSummaries(res.activeRooms ?? []))
        setQuickPlay(quickPlayStatusOf(res.quickPlay))
        setPublicRoomsUpdatedAt(Date.now())
        setPublicRoomsError(false)
      } else if (!cancelled) {
        consecutiveErrors += 1
        setPublicRoomsError(true)
      }
      scheduleRefresh()
    }

    const refreshIfVisible = () => {
      if (hidden()) {
        scheduleRefresh()
        return
      }
      clearTimer()
      void refresh()
    }

    void refresh()
    window.addEventListener('focus', refreshIfVisible)
    window.addEventListener('online', refreshIfVisible)
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', refreshIfVisible)
    return () => {
      cancelled = true
      clearTimer()
      window.removeEventListener('focus', refreshIfVisible)
      window.removeEventListener('online', refreshIfVisible)
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', refreshIfVisible)
    }
  }, [auth.cloudEnabled, auth.isRegistered, guestVisitor, auth.userId, auth.email, room?.id])

  useEffect(() => {
    if (!needsNowTicker) return
    setNowMs(serverNow())
    const timer = window.setInterval(() => setNowMs(serverNow()), 1000)
    return () => window.clearInterval(timer)
  }, [needsNowTicker])

  // The idle lobby has no 1-second ticker. This slow timer keeps the Arena window countdown current
  // and wakes up exactly at the next open or close boundary.
  useEffect(() => {
    if (room || needsNowTicker) return
    const now = serverNow()
    const windowState = multiplayerDailyWindowState(now)
    const boundaryMs = (windowState.currentEnd ?? windowState.nextStart) - now
    const timer = window.setTimeout(() => setNowMs(serverNow()), Math.max(250, Math.min(30_000, boundaryMs + 50)))
    return () => window.clearTimeout(timer)
  }, [room, needsNowTicker, nowMs])

  useEffect(() => {
    liveRoundAnchorRef.current = liveRoundKey ? { key: liveRoundKey, localAt: Date.now() } : null
  }, [liveRoundKey])

  useEffect(() => {
    if (room?.status !== 'live' || !liveCreatedAt || !liveRoundKey) {
      autoRoundReadyRef.current = null
      return
    }
    autoRoundReadyRef.current = null
    liveSoundClockRef.current = null
  }, [room?.status, liveCreatedAt, liveRoundKey, liveStateSpeed, primaryLiveBroadcastDuration, primaryLiveFixture])

  const handleLiveBroadcastClock = (clock: number) => {
    if (room?.status !== 'live' || !liveState || !me) return
    const roundKey = `${room.id}:${liveState.roundNumber}:${liveState.createdAt}`
    const previous = liveSoundClockRef.current?.key === roundKey ? liveSoundClockRef.current.clock : null
    if (previous == null) {
      if (clock <= 1) playKickoffWhistle()
      liveSoundClockRef.current = { key: roundKey, clock }
      return
    }
    if (clock <= previous) {
      liveSoundClockRef.current = { key: roundKey, clock }
      return
    }
    // The crowd and the whistles of the player's own match go off in its broadcast, with the 3D
    // scene and the scoreboard (MultiplayerBroadcast): the room clock runs ahead of them.
    const mine = liveState.fixtures.some((f) => f.homePlayerId === me.id || f.awayPlayerId === me.id)
    if (!mine && previous < liveDuration && clock >= liveDuration) {
      playFullTimeWhistle()
    }
    liveSoundClockRef.current = { key: roundKey, clock }
  }

  const rememberSession = useCallback((next: MultiplayerSession): boolean => {
    const ownerId = auth.userId
    if (!ownerId || authUserRef.current !== ownerId) return false
    // Taking a seat on purpose (create/join/resume) supersedes an earlier intentional leave.
    if (intentionalLeaveRef.current === next.roomCode) intentionalLeaveRef.current = null
    setDraftAbandonedCode(null)
    saveMultiplayerSession(next, auth.userId)
    setSavedSessions(loadMultiplayerSessions(auth.userId))
    setSession(next)
    return true
  }, [auth.userId])

  const forgetSavedSeat = useCallback((code: string) => {
    removeMultiplayerSession(code, auth.userId)
    setSavedSessions(loadMultiplayerSessions(auth.userId))
  }, [auth.userId])

  const reclaimRoomSeatByCode = useCallback(async (code: string) => {
    return multiplayerRequest('join_room', {
      code,
      formationId,
      displayName: roomProfileName || undefined,
    })
  }, [formationId, roomProfileName])

  // A request of the seat was refused because the saved seat is gone: another device or tab of the
  // account took it (the server rotates the seat's token), or the room closed. The heartbeat, the
  // draft sync and the draft confirmation all end here, so the screen settles on the one state the
  // server decides. One silent reclaim per room and mount gives the account's seat back with a new
  // token and the draft the server stored (the draft effect rebuilds it from those ops); a refused
  // reclaim, or the loss of the reclaimed seat, ends in the lobby, where the message of the error is
  // the only state. Several requests can report one loss: while its reclaim is out the others join
  // it, and a refusal on a token whose loss already ended here is that loss again, not a new one.
  // `isCancelled` says the room the caller acted on is no longer the one on screen.
  // A reclaim that fails for the network keeps the seat, and a later request tries again. After a
  // refusal in the draft no later request comes soon: the draft sync stopped for good and the
  // heartbeat is a minute away, while the draft on screen takes signings nobody records. Those
  // callers request bounded retries on the shared recovery, even when the heartbeat started it.
  const seatRecoveryInFlightRef = useRef(new Map<string, ExpiredSeat>())
  const settledSeatLossRef = useRef(new Map<string, string>())
  // The effects below keep the callbacks of the render that created them (narrow dependency lists).
  // They reach the recovery through this ref, so it runs with the formation, the nickname and the
  // account of the render in which the refusal arrives.
  const recoverExpiredSeatRef = useRef<(
    lost: ExpiredSeat,
    expiredError: string,
    isCancelled: () => boolean,
  ) => Promise<void>>(async () => {})
  const recoverExpiredSeat = async (
    lost: ExpiredSeat,
    expiredError: string,
    isCancelled: () => boolean,
  ) => {
    const { ownerId, roomCode, roomId, playerToken } = lost
    const cancelled = () => isCancelled() || authUserRef.current !== ownerId || intentionalLeaveRef.current === roomCode
    if (cancelled()) return
    if (playerToken && settledSeatLossRef.current.get(roomCode) === playerToken) return
    const inFlight = seatRecoveryInFlightRef.current.get(roomCode)
    if (inFlight) {
      if (lost.retry && inFlight.ownerId === ownerId && inFlight.roomId === roomId && inFlight.playerToken === playerToken) {
        inFlight.retry = true
      }
      return
    }
    const settleLoss = () => {
      if (playerToken) settledSeatLossRef.current.set(roomCode, playerToken)
    }
    const canReclaim = expiredError !== 'room-not-found'
      && !silentRejoinAttemptedRoomsRef.current.has(roomCode)
    if (canReclaim) {
      const recovery = { ...lost }
      // Keep ownership through the retry delay too: another refusal must not start a second loop.
      seatRecoveryInFlightRef.current.set(roomCode, recovery)
      try {
        for (let attempt = 0; ; attempt++) {
          silentRejoinAttemptedRoomsRef.current.add(roomCode)
          const reclaimed = await reclaimRoomSeatByCode(roomCode).catch(() => null)
          if (!reclaimed || (!reclaimed.ok && transientFunctionError(reclaimed.error))) {
            silentRejoinAttemptedRoomsRef.current.delete(roomCode)
            if (cancelled() || !recovery.retry || attempt >= SEAT_RECLAIM_MAX_RETRIES) return
            await new Promise<void>((resolve) => window.setTimeout(resolve, SEAT_RECLAIM_RETRY_MS))
            if (cancelled()) return
            continue
          }
          if (cancelled()) return
          if (!reclaimed.ok && isDraftAbandonmentError(reclaimed.error)) {
            settleLoss()
            showDraftAbandonment(roomCode)
            return
          }
          if (reclaimed.ok && reclaimed.snapshot && reclaimed.session) {
            if (!rememberSession(reclaimed.session)) return
            settleLoss()
            setSnapshot(reclaimed.snapshot)
            setDraft(null)
            setMsg(null)
            return
          }
          if (!reclaimed.ok && reclaimed.error === MULTIPLAYER_CATALOG_UNAVAILABLE) {
            // A later heartbeat must retry the reclaim, not treat this refusal as seat loss.
            silentRejoinAttemptedRoomsRef.current.delete(roomCode)
            setCatalogReadBlockedRoomId(roomId)
            return
          }
          break
        }
      } finally {
        seatRecoveryInFlightRef.current.delete(roomCode)
      }
    }
    settleLoss()
    trackRoomLeft(multiplayerSeatLossExit(expiredError), { roomId })
    forgetSavedSeat(roomCode)
    setSession(null)
    setSnapshot(null)
    setDraft(null)
    setMsg(multiplayerErrorMessage(new Error(expiredError)))
    history.replaceState(null, '', '/multi')
  }
  useEffect(() => {
    recoverExpiredSeatRef.current = recoverExpiredSeat
  })

  const connectionSession = room && session && me && !isSpectating ? session : null

  // The draft sync opens again only when the room or the seat changes; its refusals are handled
  // with the account and the handlers of the render that opened it.
  const openDraftSync = useEffectEvent(() => {
    // The live draft has no private draft ops to sync.
    if (!room || !session || liveDraftRoom) return
    let cancelled = false
    const sync = createMultiplayerDraftSync({
      code: room.code,
      playerId: session.playerId,
      playerToken: session.playerToken,
      onSnapshot: (next) => setSnapshot(next),
      onError: (error) => {
        if (isDraftAbandonmentError(error.message)) {
          showDraftAbandonment(room.code)
          return
        }
        // The seat is gone, and the draft on screen holds picks the server never took: it must not
        // stay there under the notice. The recovery puts the state of the server on screen.
        if (isExpiredMultiplayerSessionError(error.message)) {
          void recoverExpiredSeatRef.current(
            { ownerId: auth.userId, roomCode: room.code, roomId: room.id, playerToken: session.playerToken, retry: true },
            error.message,
            () => cancelled,
          )
          return
        }
        setMsg(multiplayerErrorMessage(error))
      },
    })
    draftSyncRef.current = sync
    return () => {
      cancelled = true
      sync.reset()
      if (draftSyncRef.current === sync) draftSyncRef.current = null
    }
  })
  useEffect(() => openDraftSync(), [room?.id, room?.code, session?.playerId, session?.playerToken, liveDraftRoom])

  const connectionSeated = connectionSession !== null
  useEffect(() => {
    if (!connectionSeated) return
    window.addEventListener('pointerdown', markPlayerActive)
    window.addEventListener('pointermove', markPlayerActive)
    window.addEventListener('keydown', markPlayerActive)
    window.addEventListener('scroll', markPlayerActive, { passive: true })
    return () => {
      window.removeEventListener('pointerdown', markPlayerActive)
      window.removeEventListener('pointermove', markPlayerActive)
      window.removeEventListener('keydown', markPlayerActive)
      window.removeEventListener('scroll', markPlayerActive)
    }
  }, [connectionSeated, markPlayerActive])

  // The connection of the room opens again only when the room or the seat changes. The seat and its
  // account are read when it opens; how a refusal is handled later (a draft abandonment, an expired
  // seat) is that of the latest render, and acts only while that account is still signed in.
  const connectionRoomId = room?.id
  const connectionRoomCode = room?.code
  const connectionPlayerId = connectionSession?.playerId
  const connectionPlayerToken = connectionSession?.playerToken
  const readConnectionSession = useEffectEvent(() => connectionSession ?? undefined)
  const readConnectionOwner = useEffectEvent(() => auth.userId)
  const recoverConnectionError = useEffectEvent(async (
    ownerId: string | null,
    roomId: string,
    roomCode: string,
    playerToken: string | null,
    error: Error,
    cancelled: () => boolean,
  ) => {
    // The seat was of the account that opened the connection: after a switch of account, its loss
    // must not touch the saved seats or the screen of the next one.
    if (ownerId !== auth.userId) return
    if (isDraftAbandonmentError(error.message)) {
      showDraftAbandonment(roomCode)
      return
    }
    if (!isExpiredMultiplayerSessionError(error.message)) return
    await recoverExpiredSeatRef.current(
      { ownerId, roomCode, roomId, playerToken },
      error.message,
      cancelled,
    )
  })
  useEffect(() => {
    if (connectionRoomId === undefined || connectionRoomCode === undefined) return
    const ownerId = readConnectionOwner()
    let cancelled = false
    let connection: Awaited<ReturnType<typeof connectMultiplayerRoom>> | null = null
    void connectMultiplayerRoom({
      roomId: connectionRoomId,
      code: connectionRoomCode,
      session: readConnectionSession(),
      getCachedSnapshot: () => snapshotRef.current,
      getIdleState: () => {
        const idleForMs = playerIdleForMs()
        return { idle: idleForMs > 0, idleForMs }
      },
      onResume: markPlayerActive,
    }, {
      onSnapshot: (next) => {
        if (cancelled) return
        snapshotRef.current = next
        setCatalogReadBlockedRoomId(null)
        setSnapshot(next)
      },
      onChat: (messages, incoming) => appendChatMessages(connectionRoomId, messages, incoming),
      onChatHistory: (messages) => keepChatMessages(connectionRoomId, messages),
      onError: async (error, requestClass) => {
        if (cancelled) return
        if (error.message === MULTIPLAYER_CATALOG_UNAVAILABLE) {
          if (requestClass === 'get_room' || requestClass === 'heartbeat') setCatalogReadBlockedRoomId(connectionRoomId)
          return
        }
        if (requestClass !== 'heartbeat') return
        await recoverConnectionError(ownerId, connectionRoomId, connectionRoomCode, connectionPlayerToken ?? null, error, () => cancelled)
      },
    }).then((nextConnection) => {
      if (cancelled) nextConnection.dispose()
      else {
        connection = nextConnection
        roomConnectionRef.current = nextConnection
      }
    })
    return () => {
      cancelled = true
      if (roomConnectionRef.current === connection) roomConnectionRef.current = null
      connection?.dispose()
    }
  }, [
    connectionRoomId,
    connectionRoomCode,
    connectionPlayerId,
    connectionPlayerToken,
    appendChatMessages,
    keepChatMessages,
    markPlayerActive,
    playerIdleForMs,
  ])

  const finishedRoomCode = !room || room.status !== 'finished' ? undefined : room.code
  const finishedPlayerId = session?.playerId
  const finishedPlayerToken = session?.playerToken
  useEffect(() => {
    if (finishedRoomCode === undefined || finishedPlayerId === undefined || finishedPlayerToken === undefined) return
    const timer = window.setTimeout(() => {
      void multiplayerRequest('leave_room', {
        code: finishedRoomCode,
        playerId: finishedPlayerId,
        playerToken: finishedPlayerToken,
        abandon: true,
      })
      removeMultiplayerSession(finishedRoomCode, auth.userId)
      setSavedSessions(loadMultiplayerSessions(auth.userId))
      setSession(null)
    }, FINISHED_ROOM_AUTO_ABANDON_MS)
    return () => window.clearTimeout(timer)
  }, [finishedRoomCode, finishedPlayerId, finishedPlayerToken, auth.userId])

  const openCompetitionMembershipCta = (lockedCompetition: MultiplayerCompetition, promised?: MemberCallPromise) => {
    if (nativeBillingUnavailable) return
    // The surface of a Patrono lock ('patron_multiplayer_bundesliga', 'patron_multiplayer_sudamericana', ...)
    // has no in-place member offer: it opens the membership page on its Patrono section.
    const surface = multiplayerCreateUpsellSurface(lockedCompetition, multiplayerCreateMissingTier(lockedCompetition, auth) ?? 'member')
    trackEvent('membership_cta_clicked', { surface })
    onUpsell?.(surface, promised)
  }

  const openPrivateRoomMembershipCta = (promised?: MemberCallPromise) => {
    if (nativeBillingUnavailable) {
      setMsg(L('Sala privada é vantagem de membro.', 'A private room is a member perk.', 'La sala privada es ventaja de miembro.'))
      return
    }
    trackEvent('membership_cta_clicked', { surface: 'multiplayer_private_room' })
    if (onUpsell) onUpsell('multiplayer_private_room', promised)
    else if (onSignIn) onSignIn()
    else setMsg(L('Vire membro para criar uma sala privada. ', 'Become a member to create a private room. ', 'Hazte miembro para crear una sala privada. ') + privateRoomInviteCopy())
  }

  // A free player can select a member competition. The create button then turns into the member
  // offer (see createRoom), so the choice stays visible and clickable.
  const chooseCompetition = (next: MultiplayerCompetition) => {
    const visibleCompetition = launchVisibleCompetition(next)
    if (isWorldCupMultiplayerCompetition(visibleCompetition)) setWorldCupCompetition(visibleCompetition)
    if (isBrasileiraoMultiplayerCompetition(visibleCompetition)) setBrasileiraoCompetition(visibleCompetition)
    setCompetition(visibleCompetition)
    setCapacity(multiplayerRoomSizes(visibleCompetition)[0])
  }

  // Salas and Arena are sections of this screen. Minhas ligas and Meu perfil open their own routes.
  // "weekend" is the Liga FdS segment of the phone shell; the site shows that block in the rooms tab.
  const selectLobbyTab = (tab: MultiplayerLobbyTab | MultiplayerLobbySection) => {
    if (tab === 'ranking') {
      onRanking?.()
      return
    }
    if (tab === 'leagues') {
      onLeagues?.()
      return
    }
    if (tab === 'profile') {
      onMedals?.()
      return
    }
    setLobbyTab(tab)
    onLobbyTabChange?.(tab)
  }

  // One pre-flight for every path that puts a player into a room. The block belongs here and not
  // at confirm_draft: the server's trace verifier only objects once a full XI exists, so a version
  // problem surfaces exactly when the player has the most work to lose. The lobby already knows —
  // engineVersion/engineFingerprint ride on every multiplayer-room response.
  //
  // Not applied to reclaimRoomSeatByCode: that is a recovery primitive reached from the already
  // gated paths above plus heartbeat recovery, where refusing would strand a player mid-room.
  // Both read only module state (engineSkew, the request client) and the msg setter, so they are
  // stable across renders: the restore effect lists blockedBeforeJoining without ever rerunning
  // (and cancelling an in-flight restore) because of it.
  const blockedByEngineSkew = useCallback((compatibleRoom?: MultiplayerSnapshot['room']): boolean => {
    const skew = engineSkew()
    if (!skew || (skew === 'content-drift' && compatibleRoom && multiplayerRoomUsesPositionCatalog(compatibleRoom))) return false
    setMsg(engineSkewBlockMessage(skew, isNativeApp()))
    return true
  }, [])

  // On cross-build entry, read the authoritative room before making a seat write. The
  // fingerprint still gates A and new allocations; this exception is just for a known B room.
  const blockedBeforeJoining = useCallback(async (code: string): Promise<boolean> => {
    if (engineSkew() !== 'content-drift') return blockedByEngineSkew()
    const res = await multiplayerRequest('get_room', { code })
    return blockedByEngineSkew(res.snapshot?.room)
  }, [blockedByEngineSkew])

  // A visitor of the guest lobby has no account to take a seat with: every seat action asks for
  // one through the sheet instead of calling the server, and the room asked for waits for the
  // sign-in (src/multiplayerSeatResume.ts). True when the sheet opened.
  const askSeatSignIn = (code: string | null = null, source?: SeatAfterSignInSource): boolean => {
    if (!guestVisitor) return false
    if (code) rememberSeatAfterSignIn(code, source)
    else forgetSeatAfterSignIn()
    trackSheetOpen('seat_account', 'multi')
    setSeatSheet({ code })
    return true
  }

  const refreshMyRoomsAfterLimit = async (error: unknown) => {
    const code = multiplayerErrorCode(error)
    if (code !== 'join-limit-active' && code !== 'create-limit-active') return
    // The phone lobby keeps "Suas salas" in the Salas segment, and the limit can be met in the Arena:
    // the seats the message points at come on screen. The segment mounts in this same commit, so
    // the scroll below finds the list even when Salas was never opened.
    if (phone) {
      selectLobbyTab('rooms')
      setVisitedLobbyTabs((visited) => visited.includes('rooms') ? visited : [...visited, 'rooms'])
    }
    scrollSavedRoomsAfterRefreshRef.current = true
    const refreshed = await refreshMyRooms()
    // If the active-seat panel was already mounted, refreshing it may preserve the same memoized
    // room list and therefore never retrigger the savedRooms effect. Scroll immediately in that
    // stable-list case; a newly mounted panel still uses the effect after React commits the ref.
    if (refreshed.rooms.length > 0 && savedRoomsRef.current) {
      scrollSavedRoomsAfterRefreshRef.current = false
      savedRoomsRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' })
    }
  }

  // A room this account just created, on either runtime: the seat, the room on screen, the event.
  const enterCreatedRoom = (snapshot: MultiplayerSnapshot, created: MultiplayerSession): boolean => {
    setSpectating(false)
    setSpectateOffer(null)
    if (!rememberSession(created)) return false
    setSnapshot(snapshot)
    setDraft(null)
    history.replaceState(null, '', `/multi/${snapshot.room.code}`)
    const activePlayers = snapshot.players.filter((player) => player.draft_status !== 'left')
    trackMultiplayerTransition(`created:${snapshot.room.id}:${created.playerId}`, 'multiplayer_room_created', {
      visibility: snapshot.room.visibility,
      competition: snapshot.room.competition,
      capacity: snapshot.room.capacity,
      human_count: activePlayers.filter((player) => !player.is_cpu).length,
      cpu_count: activePlayers.filter((player) => player.is_cpu).length,
      participant_role: 'host',
    }, { room_kind: multiplayerRoomKind(snapshot.room) })
    return true
  }

  // What a create through the record of mp-api requests ended in (src/mpRoomCreateFlow.ts). `legacy`
  // is the only outcome that lets the legacy create run. A refusal throws, for the caller's catch.
  // A new create keeps what it asked (`ask`) with a `blocked`, for its "try again"; a try again of a
  // request on record has none (its `blocked` keeps the request on screen: see retryRoomCreateRequest).
  const applyRoomCreateOutcome = async (outcome: MpRoomCreateOutcome, roomVisibility: MultiplayerVisibility, ask: RoomCreateAsk | null): Promise<boolean | 'legacy'> => {
    if (outcome.kind === 'pending') {
      setCreatePending({ pending: outcome.pending, error: outcome.error })
      return false
    }
    setCreatePending(null)
    if (outcome.kind === 'legacy') return 'legacy'
    if (outcome.kind === 'blocked') {
      if (ask) setCreateBlocked({ error: outcome.error, ask })
      return false
    }
    if (outcome.kind === 'refused') {
      if (roomVisibility === 'private' && outcome.error === 'member-required') {
        openPrivateRoomMembershipCta()
        return false
      }
      throw new Error(outcome.error)
    }
    // The room is on mp-api and its socket opened with the creator's ticket: the creator's seat.
    const res = await multiplayerRequest('join_room', { code: outcome.code, formationId, displayName: roomProfileName || undefined })
    if (!res.ok || !res.snapshot || !res.session) {
      // The room exists: its code stays in the box to enter it.
      setJoinCode(outcome.code)
      throw new Error(res.error ?? 'join-room-failed')
    }
    return enterCreatedRoom(res.snapshot, res.session)
  }

  // The create button sends the form as it is. A request from another screen (createRoomRequest)
  // sends its own visibility, competition and size, already ones this account creates.
  const createRoom = async (overrides?: { visibility: MultiplayerVisibility; competition: MultiplayerCompetition; capacity: number }): Promise<boolean> => {
    if (askSeatSignIn()) return false
    // A locked create button sits beside the lock reason, which prints the member price. The 7-day
    // trial is printed on the button itself, which is always on screen.
    const promised = memberCallPromise(memberPrice, memberPrice?.source === 'trial' ? undefined : createLockReasonRef.current)
    if (!overrides && createPrivateRoomLocked) {
      openPrivateRoomMembershipCta(promised)
      return false
    }
    if (blockedByEngineSkew()) return false
    if (!overrides && createCompetitionLocked) {
      // The Patrono lock prints no member price, so it promises nothing.
      openCompetitionMembershipCta(competition, createCompetitionPatronLocked ? undefined : promised)
      return false
    }
    return sendRoomCreate({
      visibility: overrides?.visibility ?? visibility,
      competition: overrides?.competition ?? competition,
      capacity: overrides?.capacity ?? capacity,
      formationId,
      speed: roomSpeed,
      encyclopedia: roomEncyclopedia,
      stars: roomStars,
      playStyle: roomStyle,
    })
  }

  // "Try again" on a create that sent nothing: what that create asked for, as it was (a request from
  // another screen included), not the form as it is now.
  const retryBlockedRoomCreate = async (): Promise<boolean> => {
    if (!createBlocked || busy) return false
    if (askSeatSignIn()) return false
    if (blockedByEngineSkew()) return false
    return sendRoomCreate(createBlocked.ask)
  }

  const sendRoomCreate = async (ask: RoomCreateAsk): Promise<boolean> => {
    setBusy(true)
    setMsg(null)
    setCreateBlocked(null)
    try {
      // With `mp_room_do` on (or a request of this account on record), the room is asked from mp-api
      // first, through the record; with the switch off and no record nothing of it runs.
      if (auth.userId && mpRoomCreateUsesRecord(auth.userId)) {
        const flow = await loadMpRoomCreateFlow()
        const outcome = await flow.startRoomCreate(auth.userId, {
          competition: ask.competition,
          visibility: ask.visibility,
          capacity: ask.capacity,
          formationId: ask.formationId,
          speed: ask.speed,
          ...(ask.encyclopedia ? { encyclopedia: true } : {}),
          ...(ask.stars ? { stars: true } : {}),
          ...(ask.playStyle !== 'balanced' ? { playStyle: ask.playStyle } : {}),
        })
        const applied = await applyRoomCreateOutcome(outcome, ask.visibility, ask)
        if (applied !== 'legacy') return applied
      }
      const res = await multiplayerRequest('create_room', {
        visibility: ask.visibility,
        competition: ask.competition,
        capacity: ask.capacity,
        formationId: ask.formationId,
        displayName: roomProfileName || undefined,
        playerToken: clientRequestId('player'),
        clientRequestId: clientRequestId('room'),
        encyclopedia: ask.encyclopedia,
        speed: ask.speed,
        ...(ask.stars ? { stars: true } : {}),
        ...(ask.playStyle !== 'balanced' ? { playStyle: ask.playStyle } : {}),
      })
      if (!res.ok && ask.visibility === 'private' && res.error === 'member-required') {
        openPrivateRoomMembershipCta()
        return false
      }
      if (!res.ok || !res.snapshot || !res.session) throw new Error(res.error ?? 'create-room-failed')
      return enterCreatedRoom(res.snapshot, res.session)
    } catch (e) {
      setMsg(multiplayerErrorMessage(e))
      await refreshMyRoomsAfterLimit(e)
      return false
    } finally {
      setBusy(false)
    }
  }

  // "Try again" on the request on record: the same request id and settings (the room of the first
  // try, if mp-api has it). Never a legacy create.
  const retryRoomCreateRequest = async () => {
    if (!createPending || !auth.userId || busy) return
    const { pending } = createPending
    setBusy(true)
    setMsg(null)
    setCreateBlocked(null)
    try {
      const flow = await loadMpRoomCreateFlow()
      const outcome = await flow.retryRoomCreate(auth.userId, pending.clientRequestId)
      // Nothing on record any more (given up in another tab): the form creates again.
      if (!outcome || outcome.kind === 'legacy') {
        setCreatePending(null)
        return
      }
      // Nothing was sent this time (the lock, the session, the store): the request stays on screen,
      // and its "try again" is again that request, never the form.
      if (outcome.kind === 'blocked') {
        setCreatePending({ pending, error: outcome.error })
        return
      }
      await applyRoomCreateOutcome(outcome, pending.settings.visibility, null)
    } catch (e) {
      setMsg(multiplayerErrorMessage(e))
      await refreshMyRoomsAfterLimit(e)
    } finally {
      setBusy(false)
    }
  }

  // "Give it up": the player does not want that room; the next create is a new request.
  const giveUpRoomCreateRequest = async () => {
    if (!createPending || !auth.userId || busy) return
    const { pending } = createPending
    setBusy(true)
    setMsg(null)
    try {
      const flow = await loadMpRoomCreateFlow()
      if (await flow.giveUpRoomCreate(auth.userId, pending.clientRequestId)) setCreatePending(null)
      else setMsg(mpRoomCreateGiveUpFailedMessage())
    } catch {
      setMsg(mpRoomCreateGiveUpFailedMessage())
    } finally {
      setBusy(false)
    }
  }

  // After a reload: a request of this account still on record shows in the create form. Read only
  // while the record is in use (src/mpRoomRoute.ts, mpRoomCreateUsesRecord).
  useEffect(() => {
    const userId = auth.userId
    if (!userId || !mpRoomCreateUsesRecord(userId)) return
    let cancelled = false
    void loadMpRoomCreateFlow()
      .then((flow) => flow.pendingRoomCreate(userId))
      .then((pending) => {
        if (!cancelled && pending) setCreatePending((current) => current ?? { pending, error: null })
      })
      .catch(() => {})
    return () => { cancelled = true }
  }, [auth.userId])

  const enterWeekendLeague = async () => {
    if (askSeatSignIn()) return
    if (blockedByEngineSkew()) return
    setBusy(true)
    setMsg(null)
    try {
      const res = await multiplayerRequest('enter_weekend', {
        displayName: roomProfileName || undefined,
        liveDraft: LIVE_DRAFT_VERSION,
        weekendGroups: 1,
        weekendRotation: 1,
        playerToken: clientRequestId('weekend-player'),
        clientRequestId: clientRequestId('weekend-room'),
      })
      if (res.ok && res.weekendWatchCode) {
        await startSpectatingRoom(res.weekendWatchCode, 'public_list')
        return
      }
      if (!res.ok || !res.snapshot || !res.session) throw new Error(res.error ?? 'join-room-failed')
      setSpectating(false)
      setSpectateOffer(null)
      if (!rememberSession(res.session)) return
      setSnapshot(res.snapshot)
      setDraft(null)
      history.replaceState(null, '', `/multi/${res.snapshot.room.code}`)
    } catch (error) {
      setMsg(multiplayerErrorMessage(error))
    } finally {
      setBusy(false)
    }
  }

  const enterDailyArena = async () => {
    if (askSeatSignIn()) return
    if (blockedByEngineSkew()) return
    if (!multiplayerDailyWindowState(serverNow()).open) {
      setMsg(multiplayerErrorMessage(new Error('arena-closed')))
      return
    }
    if (dailyAttemptsLeft <= 0) {
      setMsg(L(
        `Suas ${dailyAttemptLimit} tentativas de hoje já foram usadas. A Arena renova amanhã.`,
        `You have used all ${dailyAttemptLimit} attempts today. The Arena refreshes tomorrow.`,
        `Ya usaste tus ${dailyAttemptLimit} intentos de hoy. La Arena se renueva mañana.`,
      ))
      return
    }
    setBusy(true)
    setDailyEntering(true)
    setMsg(null)
    try {
      const res = await multiplayerRequest('enter_daily', {
        formationId: dailyChallenge.formationId,
        displayName: roomProfileName || undefined,
        playerToken: clientRequestId('daily-player'),
        clientRequestId: clientRequestId('daily-room'),
      })
      if (!res.ok || !res.snapshot || !res.session) throw new Error(res.error ?? 'join-room-failed')
      setSpectating(false)
      setSpectateOffer(null)
      if (!rememberSession(res.session)) return
      setSnapshot(res.snapshot)
      setDraft(null)
      history.replaceState(null, '', `/multi/${res.snapshot.room.code}`)
      const activePlayers = res.snapshot.players.filter((player) => player.draft_status !== 'left')
      const participantRole = res.snapshot.room.host_player_id === res.session.playerId ? 'host' : 'guest'
      trackMultiplayerTransition(`daily:${res.snapshot.room.id}:${res.session.playerId}`, participantRole === 'host' ? 'multiplayer_room_created' : 'multiplayer_join_completed', {
        visibility: 'public',
        competition: res.snapshot.room.competition,
        capacity: res.snapshot.room.capacity,
        human_count: activePlayers.filter((player) => !player.is_cpu).length,
        cpu_count: activePlayers.filter((player) => player.is_cpu).length,
        participant_role: participantRole,
        join_source: 'daily_arena',
      }, { room_kind: multiplayerRoomKind(res.snapshot.room) })
    } catch (error) {
      setMsg(multiplayerErrorMessage(error))
      await refreshMyRoomsAfterLimit(error)
    } finally {
      setDailyEntering(false)
      setBusy(false)
    }
  }

  // "Jogar agora": the server seats the player in the queue's open lobby or opens the next one. The
  // player picks no competition; the formation is the player's own.
  const enterQuickPlay = async () => {
    if (askSeatSignIn()) return
    if (blockedByEngineSkew()) return
    setBusy(true)
    setQuickEntering(true)
    setMsg(null)
    try {
      const res = await multiplayerRequest('enter_quick', {
        formationId,
        displayName: roomProfileName || undefined,
        playerToken: clientRequestId('quick-player'),
        clientRequestId: clientRequestId('quick-room'),
      })
      if (!res.ok || !res.snapshot || !res.session) throw new Error(res.error ?? 'join-room-failed')
      setSpectating(false)
      setSpectateOffer(null)
      if (!rememberSession(res.session)) return
      setSnapshot(res.snapshot)
      setDraft(null)
      history.replaceState(null, '', `/multi/${res.snapshot.room.code}`)
      const activePlayers = res.snapshot.players.filter((player) => player.draft_status !== 'left')
      // The entrant that opens a lobby is its first seat (createRoom stores it as host_player_id).
      const opened = res.snapshot.room.host_player_id === res.session.playerId
      trackMultiplayerTransition(`quick:${res.snapshot.room.id}:${res.session.playerId}`, opened ? 'multiplayer_room_created' : 'multiplayer_join_completed', {
        visibility: 'public',
        competition: res.snapshot.room.competition,
        capacity: res.snapshot.room.capacity,
        human_count: activePlayers.filter((player) => !player.is_cpu).length,
        cpu_count: activePlayers.filter((player) => player.is_cpu).length,
        participant_role: opened ? 'host' : 'guest',
        join_source: 'quick_play',
      }, { room_kind: multiplayerRoomKind(res.snapshot.room) })
    } catch (error) {
      setMsg(multiplayerErrorMessage(error))
      await refreshMyRoomsAfterLimit(error)
    } finally {
      setQuickEntering(false)
      setBusy(false)
    }
  }

  // "Jogar agora" asked from the Home: enter once the account can play. A player already in a room
  // stays there. Either way the request is handed back, so it never fires twice. The Home asks only
  // while the server offers the queue (src/quickPlayLaunch.ts).
  const takeQuickPlayRequest = useEffectEvent(() => {
    if (quickPlayRequest == null || quickPlayRequestRef.current === quickPlayRequest) return
    if (!auth.ready || !auth.cloudEnabled || !auth.isRegistered || restoringRoom || busy) return
    quickPlayRequestRef.current = quickPlayRequest
    onQuickPlayRequestHandled?.()
    if (room || initialCode) return
    void enterQuickPlay()
  })
  useEffect(() => {
    takeQuickPlayRequest()
  }, [quickPlayRequest, auth.ready, auth.cloudEnabled, auth.isRegistered, restoringRoom, busy, room?.id, initialCode])

  type JoinSource = 'invite_link' | 'manual_code' | 'public_list' | 'resume'

  const joinRoom = async (codeInput = joinCode, requestedSource?: JoinSource) => {
    const code = normalizeRoomCode(codeInput)
    if (!code) return
    if (askSeatSignIn(code, requestedSource === 'resume' ? undefined : requestedSource)) return
    const joinSource: JoinSource = requestedSource ?? (
      initialCode && code === normalizeRoomCode(initialCode) && getAcquisitionContext().entry_type === 'multiplayer_invite'
        ? 'invite_link'
        : 'manual_code'
    )
    setBusy(true)
    setMsg(null)
    try {
      if (await blockedBeforeJoining(code)) return
      const saved = loadMultiplayerSession(code, auth.userId)
      let res = await multiplayerRequest('join_room', {
        code,
        formationId,
        displayName: roomProfileName || undefined,
        playerId: saved?.playerId,
        playerToken: saved?.playerToken,
      })
      if (saved && !res.ok && isDraftAbandonmentError(res.error)) {
        showDraftAbandonment(code)
        return
      }
      if (saved && !res.ok && isExpiredMultiplayerSessionError(res.error)) {
        if (res.error === 'room-not-found' || res.error === 'room-engine-version-mismatch') {
          forgetSavedSeat(code)
        } else {
          res = await reclaimRoomSeatByCode(code)
          if (!res.ok && res.error !== MULTIPLAYER_CATALOG_UNAVAILABLE && !transientFunctionError(res.error)) forgetSavedSeat(code)
        }
      }
      if (!res.ok || !res.snapshot || !res.session) throw new Error(res.error ?? 'join-room-failed')
      setSpectating(false)
      setSpectateOffer(null)
      if (!rememberSession(res.session)) return
      setSnapshot(res.snapshot)
      setDraft(null)
      history.replaceState(null, '', `/multi/${res.snapshot.room.code}`)
      const activePlayers = res.snapshot.players.filter((player) => player.draft_status !== 'left')
      trackMultiplayerTransition(`joined:${res.snapshot.room.id}:${res.session.playerId}`, 'multiplayer_join_completed', {
        visibility: res.snapshot.room.visibility,
        competition: res.snapshot.room.competition,
        capacity: res.snapshot.room.capacity,
        human_count: activePlayers.filter((player) => !player.is_cpu).length,
        cpu_count: activePlayers.filter((player) => player.is_cpu).length,
        participant_role: res.snapshot.room.host_player_id === res.session.playerId ? 'host' : 'guest',
        join_source: joinSource,
      }, { room_kind: multiplayerRoomKind(res.snapshot.room) })
    } catch (e) {
      const reason = spectatorOfferReason(e)
      if (reason) {
        setSpectateOffer({ code, reason })
        setMsg(spectatorOfferMessage(reason))
      } else {
        setMsg(multiplayerErrorMessage(e))
        await refreshMyRoomsAfterLimit(e)
      }
    } finally {
      setBusy(false)
    }
  }

  const startSpectatingRoom = async (codeInput = joinCode, surface: 'code' | 'join_offer' | 'public_list' = 'code') => {
    const code = normalizeRoomCode(codeInput)
    if (!code) return
    if (busy || pendingSpectateRef.current) return
    pendingSpectateRef.current = code
    setPendingSpectateCode(code)
    setBusy(true)
    setMsg(null)
    try {
      const res = await multiplayerRequest('get_room', { code })
      if (!res.ok || !res.snapshot) throw new Error(res.error ?? 'room-not-found')
      setSpectating(true)
      setSpectateOffer(null)
      setSession(null)
      setSnapshot(res.snapshot)
      setDraft(null)
      history.replaceState(null, '', `/multi/${res.snapshot.room.code}`)
      trackEvent('spectate_started', {
        surface,
        visibility: res.snapshot.room.visibility,
        competition: res.snapshot.room.competition,
        room_status: res.snapshot.room.status,
        capacity: res.snapshot.room.capacity,
      }, { room_kind: multiplayerRoomKind(res.snapshot.room) })
    } catch (e) {
      setMsg(multiplayerErrorMessage(e))
    } finally {
      pendingSpectateRef.current = null
      setPendingSpectateCode(null)
      setBusy(false)
    }
  }

  useEffect(() => {
    const code = normalizeRoomCode(initialCode ?? '')
    if (!code || !auth.ready || !auth.cloudEnabled || !auth.isRegistered || snapshot?.room.code === code) return
    // The player explicitly left this room during this mount: never auto-rejoin it, even though
    // `initialCode` still points at it and (for in-progress rooms) the seat is still saved.
    if (intentionalLeaveRef.current === code) return
    const saved = loadMultiplayerSession(code, auth.userId)
    if (!saved) return
    const restoreKey = `${code}:${saved.playerId}:${saved.playerToken}`
    if (restoreInitialRoomRef.current === restoreKey) return
    restoreInitialRoomRef.current = restoreKey
    let cancelled = false
    let restoreRetrySafe = true
    restoreInFlightRef.current = true
    setRestoringRoom(true)
    setMsg(null)
    const waitForRestoreRetry = (delay: number) => new Promise<void>((resolve) => {
      restoreRetryTimerRef.current = window.setTimeout(() => {
        restoreRetryTimerRef.current = null
        resolve()
      }, delay)
    })
    const restoreOnce = async () => {
      restoreRetrySafe = true
      if (await blockedBeforeJoining(code) || cancelled) return
      let res = await multiplayerRequest('join_room', {
        code,
        formationId,
        displayName: roomProfileName || undefined,
        playerId: saved.playerId,
        playerToken: saved.playerToken,
      })
      if (cancelled) return
      if (!res.ok && isDraftAbandonmentError(res.error)) {
        showDraftAbandonment(code)
        return
      }
      if (!res.ok && isExpiredMultiplayerSessionError(res.error)) {
        // Keep the saved token until the server confirms a replacement. A network failure during
        // fresh reclaim must not erase the only local path back to the existing seat.
        if (res.error === 'room-not-found' || res.error === 'room-engine-version-mismatch') {
          forgetSavedSeat(code)
          history.replaceState(null, '', '/multi')
          throw new Error(res.error)
        }
        restoreRetrySafe = false
        res = await reclaimRoomSeatByCode(code)
        if (cancelled) return
        if (!res.ok && res.error !== MULTIPLAYER_CATALOG_UNAVAILABLE && !transientFunctionError(res.error)) forgetSavedSeat(code)
      }
      if (!res.ok && isDraftAbandonmentError(res.error)) {
        showDraftAbandonment(code)
        return
      }
      if (!res.ok || !res.snapshot || !res.session) throw new Error(res.error ?? 'join-room-failed')
      setSpectating(false)
      setSpectateOffer(null)
      if (!rememberSession(res.session)) return
      setSnapshot(res.snapshot)
      setDraft(null)
      history.replaceState(null, '', `/multi/${res.snapshot.room.code}`)
      const activePlayers = res.snapshot.players.filter((player) => player.draft_status !== 'left')
      trackMultiplayerTransition(`joined:${res.snapshot.room.id}:${res.session.playerId}`, 'multiplayer_join_completed', {
        visibility: res.snapshot.room.visibility,
        competition: res.snapshot.room.competition,
        capacity: res.snapshot.room.capacity,
        human_count: activePlayers.filter((player) => !player.is_cpu).length,
        cpu_count: activePlayers.filter((player) => player.is_cpu).length,
        participant_role: res.snapshot.room.host_player_id === res.session.playerId ? 'host' : 'guest',
        join_source: 'resume',
      }, { room_kind: multiplayerRoomKind(res.snapshot.room) })
    }
    const restore = async () => {
      for (let attempt = 1; attempt <= RESTORE_ROOM_MAX_ATTEMPTS; attempt += 1) {
        try {
          await restoreOnce()
          return
        } catch (e) {
          if (cancelled) return
          const errorCode = multiplayerErrorCode(e)
          const terminal = errorCode === 'room-not-found'
            || errorCode === 'join-limit-active'
            || isDraftAbandonmentError(errorCode)
            || spectatorOfferReason(e) != null
          if (!restoreRetrySafe || terminal || !transientFunctionError(errorCode) || attempt === RESTORE_ROOM_MAX_ATTEMPTS) throw e
          // Release the latch while this run backs off. If dependencies cancel it, the next
          // effect owns the restore instead of inheriting a permanently blocked key.
          if (restoreInitialRoomRef.current === restoreKey) restoreInitialRoomRef.current = null
          await waitForRestoreRetry(multiplayerJitteredDelay(
            RESTORE_ROOM_RETRY_BASE_MS * (2 ** (attempt - 1)),
            RESTORE_ROOM_RETRY_JITTER_MS,
          ))
          if (cancelled) return
          restoreInitialRoomRef.current = restoreKey
        }
      }
    }
    void restore().catch((e) => {
      if (cancelled) return
      if (transientFunctionError(multiplayerErrorCode(e)) && restoreInitialRoomRef.current === restoreKey) {
        restoreInitialRoomRef.current = null
      }
      setSession(null)
      const reason = spectatorOfferReason(e)
      if (reason) {
        setSpectateOffer({ code, reason })
        setMsg(spectatorOfferMessage(reason))
      } else {
        setMsg(multiplayerErrorMessage(e))
      }
    }).finally(() => {
      if (!cancelled) {
        restoreInFlightRef.current = false
        setRestoringRoom(false)
      }
    })
    return () => {
      cancelled = true
      restoreInFlightRef.current = false
      if (restoreRetryTimerRef.current != null) {
        window.clearTimeout(restoreRetryTimerRef.current)
        restoreRetryTimerRef.current = null
      }
      // A dependency change (profile name loading, auth settling) cancels this run before its
      // finally can clear the overlay. Release the key and the overlay so the rerun retries the
      // join instead of leaving "Reconnecting to room" stuck forever.
      if (restoreInitialRoomRef.current === restoreKey) restoreInitialRoomRef.current = null
      setRestoringRoom(false)
    }
  }, [initialCode, auth.ready, auth.cloudEnabled, auth.isRegistered, auth.userId, snapshot?.room.code, roomProfileName, formationId, rememberSession, forgetSavedSeat, reclaimRoomSeatByCode, restoreResumeRevision, showDraftAbandonment, trackMultiplayerTransition, blockedBeforeJoining])

  // The guest lobby, a room link: the visitor lands in the lobby with the account sheet open for
  // that room (the code box holds it too). After the sign-in the room is joined, as below.
  const linkSeatAskedRef = useRef<string | null>(null)
  const askLinkSeatSignIn = useEffectEvent((code: string) => {
    askSeatSignIn(code, getAcquisitionContext().entry_type === 'multiplayer_invite' ? 'invite_link' : 'manual_code')
  })
  useEffect(() => {
    const code = normalizeRoomCode(initialCode ?? '')
    if (!guestVisitor || !code || linkSeatAskedRef.current === code) return
    linkSeatAskedRef.current = code
    askLinkSeatSignIn(code)
  }, [guestVisitor, initialCode])

  // The guest lobby: the room a visitor asked to sit in before signing in. App mounts the screen
  // again with the account (keyed by user), and this mount joins that room once, through the join
  // of the code box. A link to another room wins, and a seat saved for the room is the restore's.
  const seatResumeCheckedRef = useRef(false)
  const joinSeatAskedBeforeSignIn = useEffectEvent(() => {
    if (seatResumeCheckedRef.current || !auth.ready || !auth.cloudEnabled || !auth.isRegistered) return
    if (restoringRoom || busy || room) return
    seatResumeCheckedRef.current = true
    const pending = takeSeatAfterSignIn()
    if (!pending) return
    const linkCode = normalizeRoomCode(initialCode ?? '')
    if (linkCode && linkCode !== pending.code) return
    if (loadMultiplayerSession(pending.code, auth.userId)) return
    void joinRoom(pending.code, pending.source)
  })
  useEffect(() => {
    joinSeatAskedBeforeSignIn()
  }, [auth.ready, auth.cloudEnabled, auth.isRegistered, restoringRoom, busy, room?.id, initialCode])

  const startRoomDraft = async (auto = false) => {
    if (!room || !session) return
    if (blockedByEngineSkew(snapshot?.room)) return
    if (!enoughHumansToStart) {
      setMsg(multiplayerErrorMessage(new Error('room-needs-players')))
      return
    }
    setBusy(true)
    setMsg(null)
    try {
      setMsg(auto
        ? L('Tempo do lobby esgotado: preenchendo CPU e iniciando...', 'Lobby time is up: filling CPU and starting...', 'Se acabó el tiempo del lobby: rellenando CPU e iniciando...')
        : L('Montando CPUs com jogadores reais...', 'Building CPU teams with real players...', 'Armando CPUs con jugadores reales...'))
      const res = await multiplayerRequest('start_draft', {
        code: room.code,
        playerId: session.playerId,
        playerToken: session.playerToken,
      })
      if (!res.ok || !res.snapshot) throw new Error(res.error ?? 'start-draft-failed')
      setSnapshot(res.snapshot)
      setMsg(null)
    } catch (e) {
      const raw = e instanceof Error ? e.message : String(e)
      // An automatic attempt that finds the queue not full yet is normal. The timer attempt follows.
      setMsg(auto && (raw === 'weekend-waiting' || raw === 'arena-waiting') ? null : multiplayerErrorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  const scheduleLobbyAutoStart = useEffectEvent(() => {
    if (!room || room.status !== 'lobby' || !session || busy || !enoughHumansToStart) return
    const key = multiplayerLobbyAutoStartKey({
      roomId: room.id,
      readyKey: room.settings?.lobbyReadyAt ?? room.updated_at,
      queueRoom: multiplayerQueueRoom(room),
      onlineHumans: onlineHumanCount,
      humanCap: liveDraftHumanCap(room, room.capacity),
      lobbyMsLeft,
    })
    if (!key || autoLobbyStartRef.current === key) return
    autoLobbyStartRef.current = key
    const timer = window.setTimeout(() => void startRoomDraft(true), 0)
    return () => window.clearTimeout(timer)
  })
  useEffect(
    () => scheduleLobbyAutoStart(),
    [room?.status, room?.id, room?.settings?.lobbyReadyAt, session?.playerId, busy, enoughHumansToStart, lobbyMsLeft, onlineHumanCount],
  )

  const syncDraftProgress = (next: DraftState) => {
    if (blockedByEngineSkew(snapshot?.room)) return
    setDraft(next)
  }

  const confirmDraft = async (finalDraft = draft) => {
    if (!room || !session || catalogBlocked || !finalDraft || !isDraftDone(finalDraft)) return
    if (blockedByEngineSkew(snapshot?.room)) return
    setBusy(true)
    setMsg(null)
    // The draft sync of this room and seat: another one in its place (or none) means the answer
    // below is of a room the player left or of a seat that was already replaced.
    const confirmingSync = draftSyncRef.current
    try {
      if (await draftSyncRef.current?.flush() === false) return
      const draftOps = draftSyncRef.current?.operations() ?? []
      const xi = xiFromDraft(finalDraft)
      const res = await multiplayerRequest('confirm_draft', {
        code: room.code,
        playerId: session.playerId,
        playerToken: session.playerToken,
        average: playerAverage(finalDraft),
        xi,
        draftOps,
      })
      if (!res.ok || !res.snapshot) throw new Error(res.error ?? 'confirm-draft-failed')
      setSnapshot(res.snapshot)
      setDraft(null)
      draftSyncRef.current?.reset()
    } catch (e) {
      if (e instanceof Error && isDraftAbandonmentError(e.message)) showDraftAbandonment(room.code)
      else if (e instanceof Error && isExpiredMultiplayerSessionError(e.message)) {
        // The confirmation itself was refused for the seat: the same recovery as the draft sync.
        void recoverExpiredSeatRef.current(
          { ownerId: auth.userId, roomCode: room.code, roomId: room.id, playerToken: session.playerToken, retry: true },
          e.message,
          () => draftSyncRef.current !== confirmingSync,
        )
      } else setMsg(multiplayerErrorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  // The seat's server-stored ops come only in the seat's own answers (join, reclaim, draft_progress):
  // the poll (get_room) strips them from every seat. Keep the last ops the server gave this draft
  // (same room, seed, start and seat; not the pin, which a poll can mark unread and then restore),
  // so a draft built from a poll (the retry after a failed catalog read) replays them instead of
  // starting over. Declared before the effect below, so it sees the ops of the same commit.
  const draftOpsIdentity = room?.status === 'drafting' && me
    ? JSON.stringify([room.id, room.seed, room.started_at, me.id])
    : null
  const serverDraftOpsRef = useRef<{ identity: string; ops: MultiplayerSnapshot['players'][number]['draft_ops'] } | null>(null)
  const meDraftOps = me?.draft_ops
  useEffect(() => {
    if (draftOpsIdentity && meDraftOps !== undefined) serverDraftOpsRef.current = { identity: draftOpsIdentity, ops: meDraftOps }
  }, [draftOpsIdentity, meDraftOps])

  // Declared after confirmDraft: resuming a draft whose ops already cover all 11 picks re-submits
  // the confirmation immediately (see below).
  const startPrivateDraft = useEffectEvent(() => {
    if (!room || !me || !session) return
    if (room.status !== 'drafting') return
    // The server runs the live draft. There is no private draft to start or resume.
    if (liveDraftRoom) return
    if (me.draft_status === 'confirmed' || me.draft_status === 'left') return
    if (draft || !draftKey || catalogBlocked || catalogRevision === null) return
    let cancelled = false
    const seed = deriveMultiplayerDraftSeed(room.seed, me.slot_number)
    const cfg = { ...defaultMultiplayerGameConfig(room, me, seed), paid: auth.paid, catalogRevision }
    // F5 resume: the snapshot carries this seat's server-stored ops (own seat only). Replaying
    // them over the same seeded draft puts the player back exactly where they were — same picks,
    // same current squad, same spent re-rolls — instead of a fresh full-budget draft that could
    // be re-scouted. Old functions may omit draft_ops; an unreadable v8 trace may not be
    // rebuilt from scratch or written over. A snapshot without the field (a poll) takes the ops
    // the server last gave this draft, kept above.
    const known = serverDraftOpsRef.current
    const serverOps = me.draft_ops !== undefined ? me.draft_ops
      : known && known.identity === draftOpsIdentity ? known.ops : undefined
    const storedOps = serverOps == null ? [] : sanitizeDraftTraceOps(serverOps)
    void startDraftFlow(cfg, auth.paid).then((started) => {
      if (cancelled || !started.draft) return
      let resumed = started.draft
      let resumedOps: MultiplayerDraftTraceOp[] = []
      if (!storedOps && catalogRevision !== undefined) throw new Error(MULTIPLAYER_CATALOG_UNAVAILABLE)
      if (storedOps?.length) {
        const replayed = replayDraftTraceOps(started.draft, storedOps, 'resume')
        if (replayed.ok) {
          resumed = replayed.draft
          resumedOps = storedOps
        } else if (catalogRevision !== undefined) {
          throw new Error(MULTIPLAYER_CATALOG_UNAVAILABLE)
        }
      }
      autoConfirmedRef.current = false
      draftSyncRef.current?.reset(resumedOps)
      setDraftSwapsLeft(draftTraceSwapsLeft(resumedOps))
      setLoadedDraftKey(draftKey)
      setDraft(resumed)
      // Resumed past the 11th pick (the confirm request itself was the part that got cut off):
      // re-submit right away instead of stranding a completed draft until the timeout.
      if (isDraftDone(resumed)) void confirmDraft(resumed)
    }).catch((e) => {
      if (cancelled) return
      // The room's own catalog could not be read (or its ops do not replay on it): keep the seat,
      // the server's ops and the pin, show the catalog alert, and read it again on the next
      // snapshot of the room (onSnapshot clears the block), so the draft comes back without a reload.
      if (multiplayerErrorCode(e) === MULTIPLAYER_CATALOG_UNAVAILABLE) setCatalogReadBlockedRoomId(room.id)
      else setMsg(multiplayerErrorMessage(e))
    })
    return () => { cancelled = true }
  })
  useEffect(
    () => startPrivateDraft(),
    [draftKey, catalogBlocked, catalogRevision, me?.draft_status, session?.playerId, draft, auth.paid, liveDraftRoom],
  )

  const confirmDraftOnTimeout = useEffectEvent(() => {
    if (!room || room.status !== 'drafting' || !draft || !session || me?.draft_status === 'confirmed') return
    if (liveDraftRoom) return
    if (draftMsLeft == null || draftMsLeft > 0 || autoConfirmedRef.current) return
    autoConfirmedRef.current = true
    const completed = autoCompleteMultiplayerDraft(draft, (operation) => draftSyncRef.current?.record(operation))
    setDraft(completed)
    setMsg(L('Tempo esgotado: completamos seu draft automaticamente.', 'Time is up: your draft was completed automatically.', 'Tiempo agotado: completamos tu draft automáticamente.'))
    void confirmDraft(completed)
  })
  useEffect(() => {
    confirmDraftOnTimeout()
  }, [room?.status, draftMsLeft, draft, session?.playerId, me?.draft_status, liveDraftRoom])

  // The speed toggle persists immediately as a room setting (host-only), so every kickoff path —
  // manual start, another client's auto-start after the deadline, or the server's auto-advance —
  // starts the round with the host's choice instead of whichever request happens to win.
  const chooseLiveSpeed = (value: MultiplayerLiveSpeed) => {
    setLiveSpeed(value)
    if (!room || !session || !isHost || isSpectating) return
    void multiplayerRequest('set_speed', {
      code: room.code,
      playerId: session.playerId,
      playerToken: session.playerToken,
      speed: value,
    }).then((res) => {
      if (res.ok && res.snapshot) setSnapshot(res.snapshot)
    }).catch(() => {
      // Keep the local choice: the host's manual start still submits it as the source of truth.
    })
  }

  const toggleAutoStart = () => {
    const enabled = !autoStart
    setAutoStartEnabled(enabled)
    setAutoStart(auth.userId, enabled)
  }
  const autoStartLabel = autoStart
    ? L('Auto iniciar: ligado', 'Auto-start: on', 'Inicio automático: activado')
    : L('Auto iniciar: desligado', 'Auto-start: off', 'Inicio automático: desactivado')

  const startLiveRound = async () => {
    if (!room || !session) return
    setBusy(true)
    setMsg(null)
    try {
      const res = await multiplayerRequest('start_live_round', {
        code: room.code,
        playerId: session.playerId,
        playerToken: session.playerToken,
        speed: liveSpeed,
      })
      if (!res.ok || !res.snapshot) throw new Error(res.error ?? 'start-live-round-failed')
      setSnapshot(res.snapshot)
    } catch (e) {
      setMsg(multiplayerErrorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  const scheduleRoundAutoStart = useEffectEvent(() => {
    if (!room || isSpectating || !session || room.status !== 'ready' || !canStartLiveRound || busy) return
    const hostStartsImmediately = multiplayerQueueRoom(room) || (isHost && autoStart)
    if (!hostStartsImmediately && (roundStartMsLeft == null || roundStartMsLeft > 0)) return
    const key = `${room.id}:${room.current_round}:${room.updated_at}`
    if (autoRoundStartRef.current === key) return
    autoRoundStartRef.current = key
    const timer = window.setTimeout(() => void startLiveRound(), 0)
    return () => window.clearTimeout(timer)
  })
  useEffect(
    () => scheduleRoundAutoStart(),
    [room?.status, room?.id, room?.current_round, room?.updated_at, canStartLiveRound, busy, roundStartMsLeft, isSpectating, session?.playerId, isHost, autoStart],
  )

  // The toggle mirrors the room's host-owned speed setting, so it survives reloads and every seat
  // (host included) sees the speed the next round will actually use.
  const roomRoundSpeed = room?.settings?.roundSpeed
  const roundSpeedRoomId = room?.id
  useEffect(() => {
    if (roomRoundSpeed === 'fast' || roomRoundSpeed === 'normal') {
      setLiveSpeed(roomRoundSpeed)
    } else if (roundSpeedRoomId !== undefined) {
      // Rooms created before the host-owned setting keep the server's legacy fallback.
      setLiveSpeed('normal')
    }
  }, [roundSpeedRoomId, roomRoundSpeed])

  const markRoundReady = async (force = false): Promise<boolean> => {
    if (!room || !session || liveReady) return true
    if (!liveState || (!force && !liveComplete)) return false
    const requestKey = `${room.id}:${liveState.roundNumber}:${liveState.createdAt}`
    if (roundReadyRequestRef.current === requestKey) return false
    roundReadyRequestRef.current = requestKey
    setBusy(true)
    setMsg(null)
    try {
      const res = await multiplayerRequest('mark_live_ready', {
        code: room.code,
        playerId: session.playerId,
        playerToken: session.playerToken,
      })
      if (!res.ok || !res.snapshot) throw new Error(res.error ?? 'mark-live-ready-failed')
      setSnapshot(res.snapshot)
      return true
    } catch (e) {
      setMsg(multiplayerErrorMessage(e))
      return false
    } finally {
      if (roundReadyRequestRef.current === requestKey) roundReadyRequestRef.current = null
      setBusy(false)
    }
  }

  const fireAutoRoundReady = (force: boolean) => {
    if (!room || !liveState) return
    const key = `${room.id}:${liveState.roundNumber}:${liveState.createdAt}`
    const state = autoRoundReadyRef.current?.key === key
      ? autoRoundReadyRef.current
      : { key, attempts: 0, settled: false }
    if (state.settled || state.attempts >= AUTO_ROUND_READY_MAX_ATTEMPTS) return
    // Mark settled before the request so overlapping effect runs cannot double-send; a failure
    // re-arms below and the next wall-clock tick retries.
    autoRoundReadyRef.current = { key, attempts: state.attempts + 1, settled: true }
    void markRoundReady(force).then((ok) => {
      const current = autoRoundReadyRef.current
      if (current?.key !== key) return
      autoRoundReadyRef.current = { ...current, settled: ok }
    })
  }

  const autoReadyAfterRound = useEffectEvent(() => {
    if (!room || room.status !== 'live' || !liveState || !session || isSpectating || !autoReady || !liveComplete || liveReady || busy) return
    if (presentationStillPlaying()) return
    fireAutoRoundReady(false)
  })
  useEffect(() => {
    autoReadyAfterRound()
  }, [room?.status, room?.id, liveState?.roundNumber, liveState?.createdAt, session?.playerId, isSpectating, autoReady, liveComplete, liveReady, busy])

  const readyOnReadyTimeout = useEffectEvent(() => {
    if (!room || room.status !== 'live' || !liveState || !session || liveReady || busy || liveHeldOver) return
    if (liveReadyMsLeft == null || liveReadyMsLeft > 0) return
    fireAutoRoundReady(true)
  })
  useEffect(() => {
    readyOnReadyTimeout()
  }, [room?.status, room?.id, liveState?.roundNumber, liveState?.createdAt, liveReadyMsLeft, session?.playerId, liveReady, busy, liveHeldOver])

  const readyAfterCampaignOver = useEffectEvent(() => {
    if (!room || room.status !== 'live' || !liveState || !session || liveReady || busy) return
    if (!meCampaignOver || !liveComplete || presentationStillPlaying()) return
    // Each answer runs this again: a ready sent before the server ends the round would be sent
    // again on every answer until it does, so it waits for that end, and a ready sent again for the
    // same round waits a while after the previous one.
    const key = `${room.id}:${liveState.roundNumber}:${liveState.createdAt}`
    const lastSent = campaignOverReadySentRef.current
    const serverEndWaitMs = liveServerBroadcastEndsAt == null ? 0 : liveServerBroadcastEndsAt + READY_AFTER_SERVER_END_MARGIN_MS - serverNow()
    const resendWaitMs = lastSent?.key === key ? lastSent.at + READY_AFTER_SERVER_END_RESEND_MS - Date.now() : 0
    const waitMs = Math.max(0, serverEndWaitMs, resendWaitMs)
    const timer = window.setTimeout(() => {
      campaignOverReadySentRef.current = { key, at: Date.now() }
      void markRoundReady(true)
    }, waitMs)
    return () => window.clearTimeout(timer)
  })
  useEffect(
    () => readyAfterCampaignOver(),
    [room?.status, room?.id, liveState?.roundNumber, liveState?.createdAt, meCampaignOver, liveComplete, session?.playerId, liveReady, busy],
  )

  useEffect(() => {
    const record = headlineOutcome?.record
    if (!headlineReady || !headlineOutcome || !liveComplete || !record || record.played <= 0) return
    if (!room || !me || !revealedLiveState?.tournamentComplete) return
    const key = `${room.id}:${me.id}:${headlineOutcome.key}`
    if (savedMultiplayerRecordRef.current === key) return
    savedMultiplayerRecordRef.current = key
    saveRecord({
      kind: 'multiplayer',
      teamName: me.display_name,
      mode: room.mode,
      league: room.league,
      w: record.w,
      d: record.d,
      l: record.l,
      outcome: headlineOutcome.outcome,
      date: new Date().toISOString().slice(0, 10),
      games: record.played,
      streak: headlineOutcome.outcome === 'PERFEITO' ? record.played : 0,
      competition: room.competition,
      roomCode: room.code,
      roomPlayerId: me.id,
      roomCapacity: room.capacity,
      multiplayerPlayers: players.filter((player) => !player.is_cpu && player.draft_status !== 'left').length,
      multiplayerChampion: headlineOutcome.championName,
      multiplayerResult: headlineOutcome.headline,
    })
  }, [
    headlineReady,
    headlineOutcome?.key,
    headlineOutcome?.outcome,
    liveComplete,
    room?.id,
    me?.id,
    revealedLiveState?.tournamentComplete,
    players,
    headlineOutcome,
    room,
    me,
  ])

  // The taps that find no PNG drawn beforehand: they wait for the profile of the account, and say
  // when the image cannot be generated.
  const headlineCardOnDemand = useHeadlineCardOnDemand<HeadlineCardAction>(headlineOutcome?.key ?? null)
  const headlineCardFailedAction = headlineCardOnDemand.failed
  // The PNG drawn for this headline and for the print the account has now. The tier is read when the
  // card is drawn: a Patrono gets the Patrono print, everybody else the standard one. Until the
  // account is known no PNG counts: the standard print is not the card of a Patrono.
  const headlineCardBlob = headlineOutcome && headlineCard?.key === headlineOutcome.key && headlineCard.patron === headlineCardOnDemand.print?.patron
    ? headlineCard.blob
    : null

  // Draw the headline PNG once per headline and tier. headlineOutcome is a new object on every
  // render, and storing the PNG renders again, so the effect follows the headline key, never the object.
  const drawHeadlineCard = useEffectEvent(() => {
    if (!headlineOutcome || !headlineReady || headlineCardBlob) return
    let cancelled = false
    const patron = auth.patron
    buildHeadlineCard(headlineOutcome.card, { patron })
      .then((blob) => { if (!cancelled) setHeadlineCard({ key: headlineOutcome.key, patron, blob }) })
      .catch(() => {})
    // A newer headline, or a change of tier, drops a PNG still being drawn for this one.
    return () => { cancelled = true }
  })
  useEffect(() => drawHeadlineCard(), [headlineOutcome?.key, headlineReady, auth.patron])

  const copyLink = async () => {
    if (!roomLink) return
    const roomId = room?.id
    await navigator.clipboard?.writeText(roomLink)
    if (!roomId || snapshotRef.current?.room.id !== roomId) return
    trackEvent('multiplayer_invite_shared', {
      visibility: room?.visibility,
      competition: room?.competition,
      capacity: room?.capacity,
      human_count: humanCount,
      cpu_count: cpuCount,
      participant_role: isHost ? 'host' : 'guest',
      invite_method: 'copy',
    }, { room_kind: multiplayerRoomKind(room) })
    setCopied(true)
    if (copiedTimerRef.current != null) window.clearTimeout(copiedTimerRef.current)
    copiedTimerRef.current = window.setTimeout(() => {
      copiedTimerRef.current = null
      setCopied(false)
    }, 1400)
  }

  // The share button of the app header: the share sheet of the phone where there is one (the store
  // app, then the browser), else the WhatsApp link of the room page.
  const shareRoomInvite = async () => {
    if (!room || !roomLink) return
    if (await nativeShareText(L(`Sala ${room.code} no 38-0`, `Room ${room.code} on 38-0`, `Sala ${room.code} en 38-0`), roomLink)) return
    if (typeof navigator.share === 'function') {
      await navigator.share({ title: '38-0', url: roomLink }).catch(() => {})
      return
    }
    openShareUrl(whatsappShareUrl(roomLink))
  }

  // "Criar sala" asked from another screen: a public room (a free account hosts it) with the
  // lobby's settings, in the lobby's competition or, when this account cannot create that one, the
  // first one it can. The invite share opens once the room is on screen. A visitor is asked for an
  // account instead, and a player already in a room shares that room. Each request runs once.
  const takeCreateRoomRequest = useEffectEvent(() => {
    if (createRoomRequest == null || createRoomRequestRef.current === createRoomRequest || !auth.ready) return
    if (!auth.isRegistered || !auth.cloudEnabled) {
      createRoomRequestRef.current = createRoomRequest
      if (!auth.isRegistered) askSeatSignIn()
      onCreateRoomRequestHandled?.(auth.isRegistered ? 'failed' : 'signin')
      return
    }
    if (restoringRoom || busy) return
    createRoomRequestRef.current = createRoomRequest
    if (room) {
      void shareRoomInvite()
      onCreateRoomRequestHandled?.('created')
      return
    }
    const hostable = (option: MultiplayerCompetition) => multiplayerCompetitionIsLive(option) && multiplayerCreateMissingTier(option, auth) === null
    const target = hostable(competition) ? competition : multiplayerCompetitions.map(launchVisibleCompetition).find(hostable)
    if (!target) {
      onCreateRoomRequestHandled?.('failed')
      return
    }
    inviteShareAfterCreateRef.current = true
    void createRoom({ visibility: 'public', competition: target, capacity: target === competition ? capacity : multiplayerRoomSizes(target)[0] }).then((created) => {
      if (!created) inviteShareAfterCreateRef.current = false
      onCreateRoomRequestHandled?.(created ? 'created' : 'failed')
    })
  })
  useEffect(() => {
    takeCreateRoomRequest()
  }, [createRoomRequest, auth.ready, auth.isRegistered, auth.cloudEnabled, restoringRoom, busy, room?.id])

  const shareCreatedRoom = useEffectEvent(() => {
    if (!inviteShareAfterCreateRef.current || !room) return
    inviteShareAfterCreateRef.current = false
    void shareRoomInvite()
  })
  useEffect(() => {
    shareCreatedRoom()
  }, [room?.id])

  const multiplayerHeadlineUrl = () => `https://${siteUrl()}`
  const multiplayerHeadlineShareText = () => headlineOutcome
    ? `${headlineOutcome.shareText}\n${multiplayerHeadlineUrl()}`
    : ''
  // The image of a tap: the PNG drawn beforehand, else the card drawn now for the print of the
  // account. Null when it cannot be generated; the paper then shows the notice with "Tentar de novo".
  const multiplayerHeadlineBlob = async (action: HeadlineCardAction) => {
    if (!headlineOutcome) return null
    const card = headlineOutcome.card
    return headlineCardOnDemand.draw(action, headlineCardBlob, (print) => buildHeadlineCard(card, print))
  }

  const shareMultiplayerHeadline = async () => {
    if (!headlineOutcome) return
    const url = multiplayerHeadlineUrl()
    const text = multiplayerHeadlineShareText()
    // An unknown account shares text within the tap, even past the save deadline. Waiting for a
    // PNG would lose the gesture on Safari and could hand a Patrono the standard print.
    if (headlineCardOnDemand.accountKnown) {
      const blob = await multiplayerHeadlineBlob('share')
      if (!blob) return
      if (nativeShareCard(blob, cardFileName(), text)) {
        setHeadlineSharedKey(headlineOutcome.key)
        return
      }
    }
    if (nativeApp && await nativeShareText(headlineOutcome.shareText, url)) {
      setHeadlineSharedKey(headlineOutcome.key)
      return
    }
    if (navigator.share) {
      await navigator.share({ title: '38-0', text: headlineOutcome.shareText, url }).catch(() => {})
      setHeadlineSharedKey(headlineOutcome.key)
      return
    }
    await navigator.clipboard?.writeText(text)
    setHeadlineSharedKey(headlineOutcome.key)
  }

  const shareMultiplayerTo = async (where: HeadlineShareTarget) => {
    if (!headlineOutcome) return
    const url = multiplayerHeadlineUrl()
    const text = multiplayerHeadlineShareText()
    if (nativeApp || where === 'native') {
      const blob = await multiplayerHeadlineBlob(where)
      if (!blob) return
      if (nativeShareCard(blob, cardFileName(), text)) {
        setHeadlineSharedKey(headlineOutcome.key)
        return
      }
      if (await nativeShareText(headlineOutcome.shareText, url)) {
        setHeadlineSharedKey(headlineOutcome.key)
        return
      }
      downloadBlob(blob, cardFileName())
      setHeadlineSharedKey(headlineOutcome.key)
      return
    }

    if (where === 'x') {
      openShareUrl(tweetIntentUrl(text))
      setHeadlineSharedKey(headlineOutcome.key)
      return
    }

    const cachedBlob = headlineCardBlob
    if (cachedBlob && nativeShareCard(cachedBlob, cardFileName(), text)) {
      setHeadlineSharedKey(headlineOutcome.key)
      return
    }

    const intent =
      where === 'wa' ? whatsappShareUrl(text)
        : where === 'fb' ? facebookShareUrl(url)
          : ''
    if (intent) {
      openShareUrl(intent)
      setHeadlineSharedKey(headlineOutcome.key)
      return
    }

    const blob = await multiplayerHeadlineBlob(where)
    if (!blob) return
    downloadBlob(blob, cardFileName())
    setHeadlineSharedKey(headlineOutcome.key)
  }

  const saveMultiplayerHeadline = async () => {
    if (!headlineOutcome) return
    const blob = await multiplayerHeadlineBlob('save')
    if (!blob) return
    downloadBlob(blob, cardFileName())
    setHeadlineSharedKey(headlineOutcome.key)
  }

  const leaveLocalRoom = () => {
    // Mark the leave as intentional before any state update: clearing the snapshot re-runs the
    // initial-URL restore effect, which must not put the player back into this room.
    if (room) intentionalLeaveRef.current = room.code
    // In a room in progress the seat stays saved ("Só sair"); in the lobby or a finished room no
    // event goes (multiplayerRoomPhase).
    if (room) trackRoomLeft('left_kept_seat', { roomId: room.id })
    clearRoomTimers()
    setCopied(false)
    setLeaveChoiceOpen(false)
    const shouldForgetSeat = room?.status === 'lobby' || room?.status === 'finished'
    if (shouldForgetSeat && room && session) {
      void multiplayerRequest('leave_room', {
        code: room.code,
        playerId: session.playerId,
        playerToken: session.playerToken,
        abandon: room.status === 'finished',
      })
      removeMultiplayerSession(room.code, auth.userId)
      setSavedSessions(loadMultiplayerSessions(auth.userId))
    }
    setSnapshot(null)
    setSession(null)
    setSpectating(false)
    setSpectateOffer(null)
    setDraft(null)
    setDraftAbandonedCode(null)
    setMsg(null)
    history.replaceState(null, '', '/multi')
  }

  const requestLeaveLocalRoom = () => {
    if (canChooseLeaveMode) {
      setLeaveChoiceOpen(true)
      return
    }
    leaveLocalRoom()
  }

  const abandonCurrentRoom = async () => {
    if (!canChooseLeaveMode || !session) return
    const abandonedSession = session
    const abandonedSeat = roomLeftSeatRef.current
    abandoningRoomRef.current = abandonedSession.roomCode
    setBusy(true)
    setMsg(null)
    let errorMessage: string | null = null
    try {
      await abandonRoomSeat(abandonedSession.roomCode, abandonedSession)
    } catch (e) {
      errorMessage = multiplayerErrorMessage(e)
    } finally {
      // A refused abandon leaves the seat on the server, like "Só sair" (leaveLocalRoom below).
      if (abandonedSeat) trackMultiplayerRoomLeft(abandonedSeat, errorMessage ? 'left_kept_seat' : 'abandoned')
      if (abandoningRoomRef.current === abandonedSession.roomCode) abandoningRoomRef.current = null
      removeMultiplayerSession(abandonedSession.roomCode, auth.userId)
      setSavedSessions(loadMultiplayerSessions(auth.userId))
      leaveLocalRoom()
      if (errorMessage) setMsg(errorMessage)
      setBusy(false)
    }
  }

  const resumeSavedRoom = async (saved: MultiplayerSavedRoom) => {
    await joinRoom(saved.code, 'resume')
  }

  const clearSavedRooms = () => {
    clearMultiplayerSessions(auth.userId)
    setSavedSessions([])
    setSession(null)
    setMsg(null)
  }

  const abandonSavedRoom = async (saved: MultiplayerSavedRoom) => {
    setBusy(true)
    setMsg(null)
    let abandoned = false
    try {
      await abandonRoomSeat(saved.code, saved.session)
      abandoned = true
    } catch (e) {
      setMsg(multiplayerErrorMessage(e))
    } finally {
      removeMultiplayerSession(saved.code, auth.userId)
      setSavedSessions(loadMultiplayerSessions(auth.userId))
      if (abandoned) await refreshMyRooms()
      setBusy(false)
    }
  }

  const sendChatMessage = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!room || !session || !me || isSpectating || chatSending) return
    const text = chatText.trim().replace(/\s+/g, ' ').slice(0, 180)
    if (!text) return
    if (isProfaneDisplayName(text)) {
      setChatWarning(chatMessageNotAllowedWarning())
      return
    }
    setChatWarning('')
    setChatText('')
    setChatSending(true)
    void multiplayerRequest('send_chat', {
      code: room.code,
      playerId: session.playerId,
      playerToken: session.playerToken,
      body: text,
      clientMessageId: clientRequestId('chat'),
    }).then((res) => {
      if (!res.ok || !res.messages?.[0]) throw new Error(res.error ?? 'chat-send-failed')
      appendChatMessages(room.id, [res.messages[0]])
    }).catch((error) => {
      setChatText(text)
      if (error instanceof Error && error.message === 'chat_rate_limited') {
        setChatWarning(L(
          'Calma lá — espera uns segundos pra mandar de novo.',
          'Easy there — wait a few seconds before sending again.',
          'Calma — espera unos segundos para enviar de nuevo.',
        ))
        return
      }
      const chatBan = parseChatBanError(error)
      if (chatBan) {
        setChatWarning(chatBanErrorMessage(chatBan))
        return
      }
      // The server holds the same rule as the check above (a client with an older word list).
      if (error instanceof Error && error.message === 'chat-message-not-allowed') {
        setChatWarning(chatMessageNotAllowedWarning())
        return
      }
      setMsg(L('Não consegui enviar a mensagem do chat.', 'Could not send the chat message.', 'No pude enviar el mensaje del chat.'))
    }).finally(() => setChatSending(false))
  }

  // The insert after the main content of the lobby and of its sign-in and "you left" screens. App shows
  // no footer unit on this screen, so this band is the only unit there. A member sees none.
  // It is a unit of the lobby that mounted it: none after the window crossed 640px or 1024px (`lobbyUnits`).
  const endInsert = lobbyUnits ? (
    <PaperInsert
      slot={AD_SLOTS.multiplayerLobby}
      slotKey="multiplayerLobby"
      format="horizontal"
      className="mpl-insert mpl-insert-end"
      size={AD_SIZES.band}
      onRemoveAds={(promised) => openBenefits('ad_slot', promised)}
    />
  ) : null

  if (!auth.cloudEnabled) {
    return (
      <div className="multiplayer-screen">
        <div className="paper-panel">
          <h1 className="display">{L('Multiplayer', 'Multiplayer', 'Multijugador')}</h1>
          <p>{L('O multiplayer precisa do Supabase configurado neste build.', 'Multiplayer needs Supabase configured in this build.', 'El multijugador necesita Supabase configurado en este build.')}</p>
          <button className="btn" onClick={onBack}>{L('Voltar', 'Back', 'Volver')}</button>
        </div>
      </div>
    )
  }

  if (!auth.ready) {
    // The phone shell: the heading is the large title of the tab, and the wait is grey rows. Beside
    // the rail, under the head of the page.
    if (phone || rail) {
      return (
        <div className="multiplayer-screen">
          <div className={rail ? 'app-page multi-page multi-desk' : 'app-page multi-page'}>
            {rail && <AppDeskHead title={appTabLabel('multi')} edition={<span>{L('Salas · Arena · Liga FdS', 'Rooms · Arena · Weekend League', 'Salas · Arena · Liga FdS')}</span>} />}
            <AppSkeletonRows rows={3} label={L('Carregando sua conta...', 'Loading your account...', 'Cargando tu cuenta...')} />
          </div>
        </div>
      )
    }
    return (
      <div className="multiplayer-screen">
        <div className="paper-panel">
          <h1 className="display">{L('Multiplayer', 'Multiplayer', 'Multijugador')}</h1>
          <p>{L('Carregando sua conta...', 'Loading your account...', 'Cargando tu cuenta...')}</p>
        </div>
      </div>
    )
  }

  if (!auth.isRegistered && !guestLobby) {
    const gateTitle = L('Crie uma conta para jogar online', 'Create an account to play online', 'Crea una cuenta para jugar online')
    const gateText = L('O multiplayer precisa de conta para manter sua sala, reconectar pelo link e evitar salas anônimas abandonadas.', 'Multiplayer needs an account to keep your room, reconnect from links, and avoid abandoned anonymous rooms.', 'El multijugador necesita cuenta para guardar tu sala, reconectar por link y evitar salas anónimas abandonadas.')
    const gateAction = L('Entrar ou criar conta', 'Sign in or create account', 'Entrar o crear cuenta')
    // The phone shell: the same gate as a card of the new design (the tab has no Back). Beside the
    // rail, under the head of the page, with the band at the end.
    if (phone || rail) {
      return (
        <div className="multiplayer-screen">
          <div className={rail ? 'app-page multi-page multi-desk' : 'app-page multi-page'}>
            {rail && <AppDeskHead title={appTabLabel('multi')} edition={<span>{L('Salas · Arena · Liga FdS', 'Rooms · Arena · Weekend League', 'Salas · Arena · Liga FdS')}</span>} />}
            <section className="app-card multi-gate" aria-labelledby="multi-gate-title">
              <p className="app-section-note">BETA</p>
              <h2 id="multi-gate-title" className="multi-display">{gateTitle}</h2>
              <p className="multi-lede">{gateText}</p>
              <button type="button" className="app-btn is-green" onClick={onSignIn}>{gateAction} <span className="app-btn-arrow">→</span></button>
            </section>
            <div className="multi-insert">{endInsert}</div>
          </div>
        </div>
      )
    }
    return (
      <div className="multiplayer-screen">
        <div className="paper-panel multiplayer-login-panel">
          <p className="kicker">BETA</p>
          <h1 className="display">{gateTitle}</h1>
          <p>{gateText}</p>
          <div className="room-actions">
            <button className="btn green" onClick={onSignIn}>{gateAction} →</button>
            <button className="btn ghost" onClick={onBack}>{L('Voltar', 'Back', 'Volver')}</button>
          </div>
        </div>
        {endInsert}
      </div>
    )
  }

  if (draftAbandonedCode && !room) {
    return (
      <div className="multiplayer-screen">
        <div className="paper-panel multiplayer-abandonment-panel">
          <p className="kicker">{L('draft encerrado', 'draft ended', 'draft terminado')}</p>
          <h1 className="display">{L('Você saiu da sala', 'You left the room', 'Saliste de la sala')}</h1>
          <p>{L(
            'Você não completou o draft e saiu da sala.',
            "You didn't complete the draft and left the room.",
            'No completaste el draft y saliste de la sala.',
          )}</p>
          <p className="muted">{L(
            'Sua vaga virou CPU para o campeonato continuar.',
            'Your seat became a CPU so the tournament could continue.',
            'Tu cupo se convirtió en CPU para que el campeonato continuara.',
          )}</p>
          <button className="btn green" onClick={() => {
            setDraftAbandonedCode(null)
            history.replaceState(null, '', '/multi')
          }}>
            {L('Voltar ao lobby', 'Back to lobby', 'Volver al lobby')} →
          </button>
        </div>
        {endInsert}
      </div>
    )
  }

  if (restoringRoom && !room) {
    return (
      <div className="multiplayer-screen">
        <div className="paper-panel">
          <h1 className="display">{L('Reconectando à sala', 'Reconnecting to room', 'Reconectando a la sala')}</h1>
          <p>{L('Voltando para sua partida...', 'Returning to your match...', 'Volviendo a tu partida...')}</p>
        </div>
      </div>
    )
  }

  const staleClientBuild = engineSkew() === 'client-build-stale'

  // ── lobby (no room): the Salas and Arena tabs. Minhas ligas (/ligas) and Meu perfil (/medals) are routes. ──
  const createLocked = createPrivateRoomLocked || createCompetitionLocked
  // The 7-day trial goes on the locked button (`memberTrialLock`), not in the reason.
  const memberTrialLock = webBilling && memberPrice?.source === 'trial' ? memberPrice.label : null
  const lobbyPriceNote = !webBilling || memberTrialLock ? '' : ` (${memberPrice?.label ?? priceLabel()})`
  const lockedCompetitionName = multiplayerCompetitionLabel(competition)
  const createLockReason = createPrivateRoomLocked
    ? L(
      `Sala privada é vantagem de membro${lobbyPriceNote}.`,
      `A private room is a member perk${lobbyPriceNote}.`,
      `La sala privada es ventaja de miembro${lobbyPriceNote}.`,
    )
    : createCompetitionPatronLocked
      ? patronCompetitionLockCopy()
      : L(
        `Criar sala de ${lockedCompetitionName} é vantagem de membro${lobbyPriceNote}.`,
        `Hosting ${lockedCompetitionName} is a member perk${lobbyPriceNote}.`,
        `Crear sala de ${lockedCompetitionName} es ventaja de miembro${lobbyPriceNote}.`,
      )
  const openRoomCount = publicRoomsUpdatedAt == null ? null : visibleRooms.length
  // A player without a nickname sees the editor at once. A player with one opens it on demand. A
  // visitor of the guest lobby has no account to keep one, and sees none.
  const nickEditorVisible = !guestVisitor && (nickEditorOpen || !currentProfileName)
  const currentFormation = FORMATIONS.find((formation) => formation.id === formationId)
  const moreOptionsSummary = [
    currentFormation ? formationLabel(currentFormation.name) : formationId,
    dailyPlayStyleLabel(roomStyle),
    roomSpeed === 'fast' ? L('⚡ rápido', '⚡ fast', '⚡ rápido') : L('📻 normal', '📻 normal', '📻 normal'),
  ].join(' · ')
  // Each list of the board opens in full by itself: the rooms to join and the rooms already playing.
  const boardOpenRooms = roomBoardExpanded.open ? visibleRooms : visibleRooms.slice(0, PUBLIC_BOARD_OPEN_LIMIT)
  const boardActiveRooms = roomBoardExpanded.live ? visibleActiveRooms : visibleActiveRooms.slice(0, PUBLIC_BOARD_ACTIVE_LIMIT)
  const boardHiddenOpenRooms = visibleRooms.length - boardOpenRooms.length
  const boardHiddenActiveRooms = visibleActiveRooms.length - boardActiveRooms.length
  const boardHiddenRooms = boardHiddenOpenRooms + boardHiddenActiveRooms

  // "Jogar agora": the single queue, first thing on the lobby at every width, drawn only while the
  // listing carries it. The competition is the forming lobby's, or the one the next lobby opens with;
  // the player picks nothing.
  const quickCompetition = quickPlay?.competition ?? quickPlaySlot(nowMs).competition
  const quickHumans = quickRoomSummary?.onlineHumans ?? quickPlay?.humans ?? 0
  const quickTimer = quickRoomSummary ? publicLobbyTimerText(quickRoomSummary, nowMs) : ''
  // The queue plays every launched competition. A store app older than the binary that declares
  // the one on turn never names it (src/competitionLaunch.ts); the server asks that app to update
  // when it tries to enter ('app-update-required').
  const quickCompetitionName = multiplayerCompetitionIsLive(quickCompetition) ? multiplayerCompetitionLabel(quickCompetition) : null
  const quickStatus = quickHumans > 0
    ? quickCompetitionName
      ? L(
        `Sala formando: ${quickCompetitionName} · ${fmtNum(quickHumans)} na fila`,
        `Room forming: ${quickCompetitionName} · ${fmtNum(quickHumans)} in the queue`,
        `Sala formándose: ${quickCompetitionName} · ${fmtNum(quickHumans)} en la fila`,
      )
      : L(
        `Sala formando · ${fmtNum(quickHumans)} na fila`,
        `Room forming · ${fmtNum(quickHumans)} in the queue`,
        `Sala formándose · ${fmtNum(quickHumans)} en la fila`,
      )
    : quickCompetitionName
      ? L(
        `Próxima sala: ${quickCompetitionName}`,
        `Next room: ${quickCompetitionName}`,
        `Próxima sala: ${quickCompetitionName}`,
      )
      : L(
        'Próxima sala: atualize o app para jogar',
        'Next room: update the app to play',
        'Próxima sala: actualiza la app para jugar',
      )
  const quickPatronNote = L(
    `Patrono: as últimas ${quickPlay?.patronSeats ?? QUICK_PLAY_PATRON_SEATS} vagas de cada sala da fila são suas.`,
    `Patrono: the last ${quickPlay?.patronSeats ?? QUICK_PLAY_PATRON_SEATS} seats of every queue room are yours.`,
    `Patrono: los últimos ${quickPlay?.patronSeats ?? QUICK_PLAY_PATRON_SEATS} cupos de cada sala de la fila son tuyos.`,
  )
  const renderQuickPlay = () => !quickPlay ? null : (
    <section className="mpl-quick" aria-labelledby="mpl-quick-title">
      <div className="mpl-quick-copy">
        <p className="mpl-kicker">⚡ {L('fila única', 'one queue', 'fila única')}</p>
        <h2 id="mpl-quick-title" className="mpl-quick-title">{L('Jogar agora', 'Play now', 'Jugar ahora')}</h2>
        <p className="mpl-quick-lede">{L(
          'Entre na próxima sala que vai começar, com todo mundo que está na fila. A competição é a da vez; vaga vazia vira CPU.',
          'Join the next room to start, with everyone in the queue. The competition is the one on turn; empty seats become CPU.',
          'Entra en la próxima sala que va a empezar, con todos los de la fila. La competición es la del turno; los cupos vacíos son CPU.',
        )}</p>
      </div>
      <div className="mpl-quick-action">
        <p className="mpl-quick-status">
          <span>{quickStatus}</span>
          {quickTimer && quickHumans > 0 && <span className="mpl-quick-timer"> · {quickTimer}</span>}
        </p>
        <button type="button" className="mpl-btn is-yellow mpl-quick-cta" disabled={busy} onClick={() => void enterQuickPlay()}>
          {quickEntering ? L('Entrando...', 'Joining...', 'Entrando...') : L('Jogar agora', 'Play now', 'Jugar ahora')} →
        </button>
        {auth.patron && (
          <p className="mpl-quick-patron">★ {quickPatronNote}</p>
        )}
      </div>
    </section>
  )

  // What the seats are and what the two actions of a seat do: the card of the site and the phone lobby say it.
  const savedRoomsNote = (myRoomsAuthoritative
              ? L(
                  savedRooms.length > 1
                    ? `Sua conta tem ${savedRooms.length} vagas ativas. Volte para uma sala ou abandone a vaga para liberar espaço.`
                    : 'Sua conta tem uma vaga ativa. Volte para a sala ou abandone a vaga para liberar espaço.',
                  savedRooms.length > 1
                    ? `Your account has ${savedRooms.length} active seats. Return to a room or abandon a seat to free a slot.`
                    : 'Your account has one active seat. Return to the room or abandon the seat to free a slot.',
                  savedRooms.length > 1
                    ? `Tu cuenta tiene ${savedRooms.length} cupos activos. Vuelve a una sala o abandona el cupo para liberar espacio.`
                    : 'Tu cuenta tiene un cupo activo. Vuelve a la sala o abandona el cupo para liberar espacio.',
                )
              : L(
                  savedRooms.length > 1
                    ? `Você tem ${savedRooms.length} vagas salvas neste navegador. Volte para uma sala ou abandone uma vaga para liberar espaço.`
                    : 'Você tem uma vaga salva neste navegador. Volte para a sala ou abandone a vaga para liberar espaço.',
                  savedRooms.length > 1
                    ? `You have ${savedRooms.length} saved seats in this browser. Return to a room or abandon a seat to free a slot.`
                    : 'You have a saved seat in this browser. Return to the room or abandon the seat to free a slot.',
                  savedRooms.length > 1
                    ? `Tienes ${savedRooms.length} cupos guardados en este navegador. Vuelve a una sala o abandona un cupo para liberar espacio.`
                    : 'Tienes un cupo guardado en este navegador. Vuelve a la sala o abandona el cupo para liberar espacio.',
                ))
    + (myRoomsAuthoritative && myRoomsPartial
      ? ` ${L(
        'A lista pode estar incompleta agora. Atualize daqui a pouco.',
        'This list may be incomplete right now. Refresh in a moment.',
        'Puede que la lista esté incompleta ahora. Actualiza en un momento.',
      )}`
      : '')
  const renderSavedRooms = () => savedRooms.length === 0 ? null : (
    <section ref={savedRoomsRef} className={`mpl-card mpl-saved${savedDetailsOpen ? ' is-open' : ''}`} aria-labelledby="mpl-saved-title">
      <div className="mpl-saved-head">
        <div className="mpl-saved-intro">
          <p className="mpl-kicker">
            {myRoomsAuthoritative
              ? L('vagas ativas', 'active seats', 'cupos activos')
              : L('vagas salvas', 'saved seats', 'cupos guardados')}
          </p>
          <h2 id="mpl-saved-title">{L('Suas salas', 'Your rooms', 'Tus salas')}</h2>
          <p className="mpl-saved-note">{savedRoomsNote}</p>
        </div>
        {/* A phone shows two seats, each on one line; this button opens the note, the other seats
            and "Limpar salvas". A wider screen always shows them (MultiplayerLobby.css). */}
        <button
          type="button"
          className="mpl-inline-link mpl-saved-toggle"
          aria-expanded={savedDetailsOpen}
          onClick={() => setSavedDetailsOpen((open) => !open)}
        >
          <span aria-hidden="true">{savedDetailsOpen ? '− ' : '+ '}</span>
          {savedRooms.length > SAVED_ROOMS_PHONE_LIMIT
            ? L(`Todas (${savedRooms.length})`, `All (${savedRooms.length})`, `Todas (${savedRooms.length})`)
            : L('Detalhes', 'Details', 'Detalles')}
        </button>
        {savedSessions.length > 1 && (
          <button type="button" className="mpl-btn is-flat mpl-saved-clear" disabled={busy} onClick={clearSavedRooms}>
            {L('Limpar salvas', 'Clear saved', 'Limpiar guardadas')}
          </button>
        )}
      </div>
      <ul className="mpl-saved-list">
        {savedRooms.map((saved) => (
          <li key={saved.code} className="mpl-saved-row">
            <div className="mpl-saved-room">
              <strong>{saved.code}</strong>
              {saved.competition != null && saved.capacity != null && saved.status != null && (
                <span>{ownRoomCompetitionLabel(saved.competition)} · {saved.capacity} · {ownRoomStatusLabel(saved.status)}</span>
              )}
            </div>
            <div className="mpl-saved-actions">
              <button type="button" className="mpl-btn is-green" disabled={busy} onClick={() => void resumeSavedRoom(saved)}>
                {/* On a phone the room is on the same line, so the button shows only "Voltar". */}
                <span className="mpl-saved-back-full">{L('Voltar para sala', 'Return to room', 'Volver a sala')} →</span>
                <span className="mpl-saved-back-short" aria-hidden="true">{L('Voltar', 'Return', 'Volver')}</span>
              </button>
              <button type="button" className="mpl-btn is-flat" disabled={busy} onClick={() => void abandonSavedRoom(saved)}>
                {L('Abandonar', 'Abandon', 'Abandonar')}
              </button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  )

  // The message of the screen with its button, which closes it, or brings the current version when
  // this one is out of date. It is the toast at the bottom of the page; while the code sheet of the
  // app shell is open it is drawn inside the sheet instead, which would cover the toast.
  const renderScreenMessage = (className: string) => msg && (
    <div className={className} role="alert" aria-live="assertive">
      <span>{msg}</span>
      <button
        type="button"
        onClick={() => {
          if (staleClientBuild) {
            if (isNativeApp()) {
              void applyLatestOtaUpdateNow().then((applied) => {
                if (!applied) {
                  setMsg(L(
                    'A atualização ainda não pôde ser aplicada. Tente novamente em instantes.',
                    'The update could not be applied yet. Try again in a moment.',
                    'La actualización todavía no pudo aplicarse. Inténtalo de nuevo en un momento.',
                  ))
                }
              })
            } else {
              void reloadForCurrentClientBuild(serverEngineIdentity().clientBuildId)
            }
            return
          }
          setMsg(null)
        }}
        aria-label={staleClientBuild
          ? L('Atualizar versão atual', 'Update current version', 'Actualizar versión actual')
          : L('Fechar aviso', 'Dismiss notice', 'Cerrar aviso')}
        style={staleClientBuild ? { width: 'auto', height: 'auto', padding: '8px 10px', fontSize: 13 } : undefined}
      >{staleClientBuild ? L('ATUALIZAR AGORA', 'UPDATE NOW', 'ACTUALIZAR AHORA') : '×'}</button>
    </div>
  )

  // The code box: the form and its note, then the offer to watch a room that takes no more players.
  // The lobby shows them in a card, and the app shell in a sheet, with the message of the screen
  // right under the code.
  const renderJoinForm = (message: ReactNode = null) => (
    <>
      <form
        className="mpl-code mpl-join-code"
        onSubmit={(event) => {
          event.preventDefault()
          if (busy) return
          if (!joinCode) {
            joinCodeInputRef.current?.focus()
            return
          }
          void joinRoom()
        }}
      >
        <input
          ref={joinCodeInputRef}
          value={joinCode}
          maxLength={8}
          aria-label={L('Código da sala', 'Room code', 'Código de sala')}
          placeholder="ABC123"
          autoCapitalize="characters"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          onChange={(e) => {
            setJoinCode(normalizeRoomCode(e.target.value))
            setSpectateOffer(null)
          }}
        />
        <button type="submit" className="mpl-join-submit" disabled={busy} aria-label={L('Entrar na sala', 'Join room', 'Entrar en sala')}>
          {L('Entrar', 'Join', 'Entrar')}
        </button>
      </form>
      {message}
      <p className="mpl-join-note">{L('Entrar por convite é grátis, até em sala de membro.', 'Joining by invite is free, even in a member room.', 'Entrar por invitación es gratis, incluso en una sala de miembro.')}</p>
    </>
  )

  // `announced`: the sentence of the offer is the alert (the code sheet, which shows it once).
  const renderJoinOffer = (announced = false) => spectateOffer && spectateOffer.code === joinCode && (
    <div className="mpl-join-offer">
      <span role={announced ? 'alert' : undefined}>{spectatorOfferMessage(spectateOffer.reason)}</span>
      <button type="button" className="mpl-btn is-yellow" disabled={busy} onClick={() => void startSpectatingRoom(spectateOffer.code, 'join_offer')}>
        {pendingSpectateCode === spectateOffer.code
          ? L('entrando...', 'joining...', 'entrando...')
          : L('Assistir 👁', 'Watch 👁', 'Mirar 👁')}
      </button>
    </div>
  )

  const renderJoinBox = () => (
    <section className="mpl-card mpl-join" aria-labelledby="mpl-join-title">
      <h2 id="mpl-join-title" className="mpl-join-title">{L('Tem um código?', 'Got a code?', '¿Tienes un código?')}</h2>
      {renderJoinForm()}
      {renderJoinOffer()}
    </section>
  )

  const renderCompetitionCards = () => (
    // Beside the rail the competitions are a grid of cards (MultiplayerLobbyDesk.css).
    <div className={rail ? 'mpl-comps is-desk-grid' : 'mpl-comps'} role="group" aria-labelledby="mpl-step-competition">
      {LOBBY_COMPETITION_KEYS.filter(multiplayerCompetitionIsLive).map((key) => {
        const target: MultiplayerCompetition = key === 'worldcup'
          ? worldCupCompetition
          : key === 'brasileirao'
            ? brasileiraoCompetition
            : key
        const active = key === 'worldcup'
          ? isWorldCupMultiplayerCompetition(competition)
          : key === 'brasileirao'
            ? isBrasileiraoMultiplayerCompetition(competition)
            : competition === key
        // The star marks a family that only members create. Brasileirão 2026 carries its own star.
        // A competition only a Patrono creates now carries the Patrono badge instead.
        const lockTier = key === 'worldcup' || key === 'brasileirao' ? null : multiplayerCreateLockTier(key)
        const patronOnly = lockTier === 'patron'
        const memberOnly = !patronOnly && key !== 'worldcup' && key !== 'brasileirao' && (lockTier === 'member' || multiplayerCompetitionRequiresMemberToCreate(key))
        const names = lobbyCompetitionNames(key)
        return (
          <button
            key={key}
            type="button"
            className={`mpl-comp${active ? ' active' : ''}`}
            aria-pressed={active}
            aria-label={patronOnly && !auth.patron
              ? L(`${names.full} · vantagem de Patrono`, `${names.full} · Patron perk`, `${names.full} · ventaja de Patrono`)
              : memberOnly && !auth.paid
                ? L(`${names.full} · vantagem de membro`, `${names.full} · member perk`, `${names.full} · ventaja de miembro`)
                : names.full}
            onClick={() => chooseCompetition(target)}
          >
            <span className="mpl-comp-top">
              <span className="mpl-comp-name">
                {/* One piece for each word, kept on one line: a name breaks at a space, never at a hyphen. */}
                {names.short.split(' ').flatMap((word, index) => [
                  index ? ' ' : null,
                  <span key={index} className="mpl-comp-word">{word}</span>,
                ])}
              </span>
              {memberOnly && <span className="mpl-star" aria-hidden="true">★</span>}
              {patronOnly && (
                <span className="mpl-comp-patron" aria-hidden="true">
                  <MembershipBadge tier="patron" />
                </span>
              )}
            </span>
            <span className="mpl-comp-seats">{competitionSeatsLabel(target)}</span>
          </button>
        )
      })}
    </div>
  )

  const renderCompetitionVariants = () => {
    if (BR2026_READY && isWorldCupMultiplayerCompetition(competition)) {
      return (
        <div className="mpl-variant" role="group" aria-labelledby="mpl-variant-edition">
          <span id="mpl-variant-edition" className="mpl-variant-label">{L('Edição', 'Edition', 'Edición')}</span>
          <button type="button" className={`mpl-chip${competition === 'worldcup' ? ' active' : ''}`} aria-pressed={competition === 'worldcup'} onClick={() => chooseCompetition('worldcup')}>
            {L('Clássica', 'Classic', 'Clásica')}
          </button>
          <button type="button" className={`mpl-chip${competition === 'worldcup2026' ? ' active' : ''}`} aria-pressed={competition === 'worldcup2026'} onClick={() => chooseCompetition('worldcup2026')}>
            2026
          </button>
        </div>
      )
    }
    if (isBrasileiraoMultiplayerCompetition(competition)) {
      return (
        <div className="mpl-variant" role="group" aria-labelledby="mpl-variant-brazil">
          <span id="mpl-variant-brazil" className="mpl-variant-label">{L('Torneio', 'Tournament', 'Torneo')}</span>
          <button type="button" className={`mpl-chip${competition === 'brasileirao' ? ' active' : ''}`} aria-pressed={competition === 'brasileirao'} onClick={() => chooseCompetition('brasileirao')}>
            {L('Pontos corridos', 'League', 'Liga')}
          </button>
          <button type="button" className={`mpl-chip${competition === 'brasileirao_knockout' ? ' active' : ''}`} aria-pressed={competition === 'brasileirao_knockout'} onClick={() => chooseCompetition('brasileirao_knockout')}>
            {L('Mata-mata 2002', '2002 knockout', 'Eliminación 2002')}
          </button>
          <button type="button" className={`mpl-chip${competition === 'copadobrasil' ? ' active' : ''}`} aria-pressed={competition === 'copadobrasil'} onClick={() => chooseCompetition('copadobrasil')}>
            {L('Copa do Brasil', 'Copa do Brasil', 'Copa de Brasil')}
          </button>
          {BR2026_READY && (
            <button type="button" className={`mpl-chip${competition === 'brasileirao2026' ? ' active' : ''}`} aria-pressed={competition === 'brasileirao2026'} onClick={() => chooseCompetition('brasileirao2026')}>
              2026<span className="mpl-star" aria-hidden="true">★</span>
            </button>
          )}
        </div>
      )
    }
    return null
  }

  const renderMoreOptions = () => (
    <div className="mpl-more">
      <button
        type="button"
        className="mpl-more-toggle"
        aria-expanded={moreOptionsOpen}
        aria-controls="mpl-more-panel"
        aria-describedby="mpl-more-summary"
        onClick={() => setMoreOptionsOpen((open) => !open)}
      >
        <span className="mpl-step">
          <span aria-hidden="true">{moreOptionsOpen ? '− ' : '+ '}</span>
          {L('Mais opções', 'More options', 'Más opciones')}
        </span>
        <span id="mpl-more-summary" className="mpl-more-summary" aria-hidden="true">{moreOptionsSummary}</span>
      </button>
      {moreOptionsOpen && (
        <div id="mpl-more-panel" className="mpl-more-panel">
          <div className="mpl-option" role="group" aria-labelledby="mpl-option-formation">
            <p id="mpl-option-formation" className="mpl-option-label">{L('Esquema', 'Formation', 'Formación')}</p>
            <div className="mpl-chips">
              {FORMATIONS.map((formation) => (
                <button
                  key={formation.id}
                  type="button"
                  className={`mpl-chip${formationId === formation.id ? ' active' : ''}`}
                  aria-pressed={formationId === formation.id}
                  onClick={() => setFormationId(formation.id)}
                >
                  {formationLabel(formation.name)}
                </button>
              ))}
            </div>
          </div>
          <div className="mpl-option" role="group" aria-labelledby="mpl-option-style">
            <p id="mpl-option-style" className="mpl-option-label">{L('Estilo de jogo', 'Play style', 'Estilo de juego')}</p>
            <div className="mpl-chips">
              {multiplayerPlayStyles.map((style) => (
                <button
                  key={style}
                  type="button"
                  className={`mpl-chip${roomStyle === style ? ' active' : ''}`}
                  aria-pressed={roomStyle === style}
                  onClick={() => setRoomStyle(style)}
                >
                  {dailyPlayStyleLabel(style)}
                </button>
              ))}
            </div>
          </div>
          <div className="mpl-option" role="group" aria-labelledby="mpl-option-speed">
            <p id="mpl-option-speed" className="mpl-option-label">{L('Ritmo da transmissão', 'Broadcast pace', 'Ritmo de transmisión')}</p>
            <div className="mpl-chips">
              <button type="button" className={`mpl-chip${roomSpeed === 'normal' ? ' active' : ''}`} aria-pressed={roomSpeed === 'normal'} onClick={() => setRoomSpeed('normal')}>
                {L('📻 Normal', '📻 Normal', '📻 Normal')}
              </button>
              <button type="button" className={`mpl-chip${roomSpeed === 'fast' ? ' active' : ''}`} aria-pressed={roomSpeed === 'fast'} onClick={() => setRoomSpeed('fast')}>
                {L('⚡ Rápido', '⚡ Fast', '⚡ Rápido')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )

  const renderNickEditor = () => (
    <div id="mpl-nick-editor" className="mpl-nick">
      <label className="mpl-step" htmlFor="multiplayer-display-name">{L('Seu nick', 'Your nickname', 'Tu nick')}</label>
      <div className="mpl-nick-row">
        <input
          id="multiplayer-display-name"
          value={displayName}
          maxLength={24}
          placeholder={L('seu nick', 'your nickname', 'tu nick')}
          onChange={(e) => setDisplayName(e.target.value)}
          aria-invalid={profileNameNotAllowed ? 'true' : undefined}
          aria-describedby={profileNameNotAllowed ? 'mpl-nick-status' : undefined}
          onBlur={() => {
            // A refused nick stays as it was typed: cleaned, "p0rr@" would read "p0rr".
            if (!profileNameNotAllowed) setDisplayName(profileName)
          }}
          onKeyDown={(e) => { if (e.key === 'Enter' && canSaveProfileName && !busy) void saveProfileName() }}
        />
        {canSaveProfileName ? (
          <button type="button" className="mpl-btn is-green mpl-nick-action" disabled={busy} onClick={() => void saveProfileName()}>
            {busy ? L('Verificando...', 'Checking...', 'Verificando...') : L('Verificar nick →', 'Check nickname →', 'Verificar nick →')}
          </button>
        ) : (
          <span id="mpl-nick-status" className={`mpl-nick-status${profileNameConfirmed ? ' is-available' : profileNameNotAllowed ? ' is-refused' : ''}`} aria-live="polite">
            {profileNameConfirmed
              ? L('Nick livre ✓', 'Nickname available ✓', 'Nick libre ✓')
              : profileNameNotAllowed
                ? nameNotAllowedMessage()
                : profileNameBlocked
                ? L('Troca bloqueada', 'Nickname locked', 'Cambio bloqueado')
                : L('Mínimo 2 letras', 'At least 2 letters', 'Mínimo 2 letras')}
          </span>
        )}
      </div>
      <p className="mpl-nick-note">
        {auth.paid
          ? L('Membro muda de nick à vontade.', 'Members can change nickname anytime.', 'Los miembros pueden cambiar el nick cuando quieran.')
          : profileNameMsLeft > 0
            ? L(`Próxima mudança em ${fmtProfileNameWait(profileNameMsLeft)}.`, `Next change in ${fmtProfileNameWait(profileNameMsLeft)}.`, `Próximo cambio en ${fmtProfileNameWait(profileNameMsLeft)}.`)
            : L('Usuário grátis muda 1 vez por mês.', 'Free users can change it once a month.', 'Los usuarios gratis pueden cambiarlo una vez al mes.')}
        {!auth.paid && (
          <>{' '}<button type="button" className="mpl-inline-link" onClick={onSignIn}>{L('virar membro', 'become a member', 'hazte miembro')}</button></>
        )}
      </p>
    </div>
  )

  // The create form in its parts: the lobby shows them in a card, and the app shell in a sheet.
  const renderCreateAs = () => (
    <p className="mpl-create-as">
      {currentProfileName
        ? <>{L('você joga como', 'you play as', 'juegas como')} <strong>{currentProfileName}</strong></>
        : L('você ainda não tem nick', 'you have no nickname yet', 'todavía no tienes nick')}
      {currentProfileName && (
        <>
          {' · '}
          <button
            type="button"
            className="mpl-inline-link"
            aria-expanded={nickEditorVisible}
            aria-controls="mpl-nick-editor"
            onClick={() => setNickEditorOpen((open) => !open)}
          >
            {nickEditorOpen ? L('fechar', 'close', 'cerrar') : L('trocar nick', 'change nickname', 'cambiar nick')}
          </button>
        </>
      )}
    </p>
  )

  const renderCreateForm = () => (
      <div id="mpl-create-form" className="mpl-create-form">
      <div className="mpl-create-body">
        {nickEditorVisible && renderNickEditor()}
        <div className="mpl-field">
          <p id="mpl-step-who" className="mpl-step">01 · {L('Quem entra', 'Who joins', 'Quién entra')}</p>
          <div className="mpl-vis" role="group" aria-labelledby="mpl-step-who">
            <button
              type="button"
              className={`mpl-vis-option${visibility === 'public' ? ' active' : ''}`}
              aria-pressed={visibility === 'public'}
              aria-describedby="mpl-vis-public-note"
              onClick={() => setVisibility('public')}
            >
              <b>{L('Sala pública', 'Public room', 'Sala pública')}</b>
              <span id="mpl-vis-public-note" className="mpl-option-note" aria-hidden="true">{L('qualquer um entra pela lista', 'anyone joins from the list', 'cualquiera entra desde la lista')}</span>
            </button>
            <button
              type="button"
              className={`mpl-vis-option${visibility === 'private' ? ' active' : ''}`}
              aria-pressed={visibility === 'private'}
              aria-describedby="mpl-vis-private-note"
              onClick={() => setVisibility('private')}
            >
              <b><span className="mpl-star-mark" aria-hidden="true">★ </span>{L('Sala privada', 'Private room', 'Sala privada')}</b>
              <span id="mpl-vis-private-note" className="mpl-option-note" aria-hidden="true">{L('só quem tem o código · amigos entram grátis', 'code only · friends join free', 'solo con el código · los amigos entran gratis')}</span>
            </button>
          </div>
        </div>
        <div className="mpl-field">
          <p id="mpl-step-competition" className="mpl-step">02 · {L('Competição', 'Competition', 'Competición')}</p>
          {renderCompetitionCards()}
          {renderCompetitionVariants()}
          <p className="mpl-comp-note">{competitionHelperText(competition)}</p>
          <div className="mpl-explainer">
            <RankingExplainer variant="multiplayer-competition" />
          </div>
        </div>
        <div className="mpl-pair">
          <div className="mpl-field">
            <p id="mpl-step-mode" className="mpl-step">03 · {L('Modo', 'Mode', 'Modo')}</p>
            <div className="mpl-mode" role="group" aria-labelledby="mpl-step-mode">
              <button
                type="button"
                className={`mpl-mode-option${!roomEncyclopedia ? ' active' : ''}`}
                aria-pressed={!roomEncyclopedia}
                aria-describedby="mpl-mode-classic-note"
                onClick={() => setRoomEncyclopedia(false)}
              >
                <b>{L('Clássico', 'Classic', 'Clásico')}</b>
                <span id="mpl-mode-classic-note" className="mpl-option-note" aria-hidden="true">{L('OVR e histórias à vista', 'OVRs and stories shown', 'OVR e historias a la vista')}</span>
              </button>
              <button
                type="button"
                className={`mpl-mode-option${roomEncyclopedia ? ' active' : ''}`}
                aria-pressed={roomEncyclopedia}
                aria-describedby="mpl-mode-encyclopedia-note"
                onClick={() => setRoomEncyclopedia(true)}
              >
                <b>{L('Enciclopédia', 'Encyclopedia', 'Enciclopedia')}</b>
                <span id="mpl-mode-encyclopedia-note" className="mpl-option-note" aria-hidden="true">{L('OVR e pistas escondidos', 'OVRs and clues hidden', 'OVR y pistas ocultos')}</span>
              </button>
            </div>
            {/* The star mode is independent of the edition. A room can be Encyclopedia and Stars at once. */}
            <button
              type="button"
              role="switch"
              aria-checked={roomStars}
              className={`mpl-stars${roomStars ? ' active' : ''}`}
              onClick={() => setRoomStars((current) => !current)}
            >
              <span className="mpl-stars-text">
                <b>⭐ {L('Estrelas', 'Stars', 'Estrellas')}</b>
                <span className="mpl-option-note">{L('Só craques no sorteio', 'Only stars in the draft', 'Solo cracks en el sorteo')}</span>
              </span>
              <span className="mpl-stars-switch" aria-hidden="true" />
            </button>
          </div>
          <div className="mpl-field">
            <p id="mpl-step-seats" className="mpl-step">04 · {L('Vagas', 'Seats', 'Cupos')}</p>
            <div className="mpl-seats" role="group" aria-labelledby="mpl-step-seats">
              <b>{fmtNum(capacity)}</b>
              <span>{L(
                `mín. ${MIN_MULTIPLAYER_HUMANS} humanos · o resto vira CPU`,
                `min. ${MIN_MULTIPLAYER_HUMANS} humans · the rest are CPU`,
                `mín. ${MIN_MULTIPLAYER_HUMANS} humanos · el resto es CPU`,
              )}</span>
            </div>
          </div>
        </div>
        {renderMoreOptions()}
      </div>
      <div className={`mpl-cta${createPending || createBlocked ? ' has-notice' : ''}`}>
        {/* A room asked from mp-api that may exist, or a create that sent nothing (src/mpRoomCreateFlow.ts):
            in the bar of the call to action, which stays on screen on a phone. */}
        {createPending ? (
          <div className="mpl-create-notice">
            <MpRoomCreatePendingCard
              error={createPending.error}
              busy={busy}
              onRetry={() => void retryRoomCreateRequest()}
              onGiveUp={() => void giveUpRoomCreateRequest()}
            />
          </div>
        ) : createBlocked ? (
          <div className="mpl-create-notice">
            <AppErrorCard title={mpRoomCreateBlockedMessage(createBlocked.error)} onRetry={() => void retryBlockedRoomCreate()} />
          </div>
        ) : null}
        <p className="mpl-cta-note">
          {createLocked
            ? createCompetitionPatronLocked && !createPrivateRoomLocked
              // The sentence that names the locked competitions takes four lines of a phone, where
              // this bar stays on screen: a phone reads the short one (MultiplayerLobby.css).
              ? <>
                <span ref={createLockReasonRef} className="mpl-cta-reason">{createLockReason}</span>
                <span className="mpl-cta-reason-short">{patronRoomLockShortCopy()}</span>
              </>
              : <><span ref={createLockReasonRef} className="mpl-cta-reason">{createLockReason} </span>{privateRoomInviteCopy()}</>
            : L('Você recebe um código e um link pra mandar no grupo.', 'You get a code and a link to send to the group.', 'Recibes un código y un enlace para mandar al grupo.')}
        </p>
        {(!createLocked || !nativeBillingUnavailable) && (
          <button
            type="button"
            className={`mpl-btn mpl-create-cta ${createLocked ? 'is-yellow' : 'is-green'}`}
            disabled={busy}
            onClick={() => void createRoom()}
          >
            {createLocked
              ? createCompetitionPatronLocked && !createPrivateRoomLocked
                ? L('Vire Patrono e crie sua sala →', 'Become a Patron and host →', 'Hazte Patrono y crea tu sala →')
                : memberTrialLock
                  ? L(`★ Crie sua sala · ${memberTrialLock} →`, `★ Host it · ${memberTrialLock} →`, `★ Crea tu sala · ${memberTrialLock} →`)
                  : L('★ Vire membro e crie sua sala →', '★ Become a member and host →', '★ Hazte miembro y crea tu sala →')
              : L('Criar sala ao vivo →', 'Create live room →', 'Crear sala en vivo →')}
          </button>
        )}
      </div>
      </div>
  )

  const renderCreateCard = () => (
    <section className={`mpl-card mpl-create${createLocked ? ' is-locked' : ''}${createFormOpen ? ' is-open' : ''}`} aria-labelledby="mpl-create-title">
      <div className="mpl-create-head">
        <h2 id="mpl-create-title">{L('Criar sala', 'Create room', 'Crear sala')}</h2>
        {/* Only a phone shows this button: there the form opens from it and closes again. */}
        <button
          type="button"
          className={`mpl-btn mpl-create-toggle ${createFormOpen ? 'is-flat' : 'is-green'}`}
          aria-expanded={createFormOpen}
          aria-controls="mpl-create-form"
          onClick={() => setCreateFormOpen((open) => !open)}
        >
          <span aria-hidden="true">{createFormOpen ? '− ' : '+ '}</span>
          {createFormOpen
            ? L('Fechar', 'Close', 'Cerrar')
            : L('Criar sala', 'Create room', 'Crear sala')}
        </button>
        {renderCreateAs()}
      </div>
      {renderCreateForm()}
    </section>
  )

  // The app shell: the two forms of the lobby as the content of their sheets (LobbyShellActions).
  const renderCreateSheet = (close: () => void) => (
    <div className="mpl-frame mpl-sheet-frame">
      <section className={`mpl-create is-open${createLocked ? ' is-locked' : ''}`} aria-labelledby="mpl-create-title">
        <div className="mpl-create-head">
          <h2 id="mpl-create-title">{L('Criar sala', 'Create room', 'Crear sala')}</h2>
          <button type="button" className="mpl-sheet-close" onClick={close} aria-label={L('Fechar', 'Close', 'Cerrar')}>×</button>
          {renderCreateAs()}
        </div>
        {renderCreateForm()}
      </section>
    </div>
  )

  // A room that takes no more players: the offer to watch already says the message of the screen,
  // so the code sheet shows the sentence once, in the offer.
  const joinOfferIsMessage = !!spectateOffer && spectateOffer.code === joinCode && msg === spectatorOfferMessage(spectateOffer.reason)

  const renderJoinSheet = (close: () => void) => (
    <div className="mpl-frame mpl-sheet-frame">
      <section className="mpl-join-sheet" aria-labelledby="mpl-join-title">
        <div className="mpl-create-head">
          <h2 id="mpl-join-title">{L('Entrar com código', 'Join with a code', 'Entrar con código')}</h2>
        </div>
        {/* The code field is the first control of the sheet, so the sheet opens with the focus on it. */}
        <div className="mpl-join-sheet-body">
          {renderJoinForm(joinOfferIsMessage ? null : renderScreenMessage('mpl-join-msg'))}
          {renderJoinOffer(joinOfferIsMessage)}
          <button type="button" className="mpl-btn is-flat" onClick={close}>{L('Fechar', 'Close', 'Cerrar')}</button>
        </div>
      </section>
    </div>
  )

  // The pieces of a public room that the row of the site and the row of the phone lobby both print.
  const boardRoomBadges = (r: MultiplayerRoomSummary['room']) => (
    <>
      {r.settings?.dailyChallenge && <span className="multiplayer-daily-room-badge">⚡ {L(`Arena #${r.settings.dailyChallenge.number}`, `Arena #${r.settings.dailyChallenge.number}`, `Arena #${r.settings.dailyChallenge.number}`)}</span>}
      {isQuickPlayRoom(r) && <span className="multiplayer-daily-room-badge">⚡ {L('Jogar agora', 'Play now', 'Jugar ahora')}</span>}
      {r.competition === 'weekend' && <span className="multiplayer-daily-room-badge">★ {L('DESAFIO FDS', 'WEEKEND CHALLENGE', 'DESAFÍO FDS')} #{weekendEditionNumber(weekendLeague.event?.starts_at ?? r.updated_at)}</span>}
    </>
  )
  const boardRoomName = (r: MultiplayerRoomSummary['room']) => (
    <>{r.competition === 'weekend' ? L('DESAFIO DO FIM DE SEMANA', 'WEEKEND CHALLENGE', 'DESAFÍO DEL FIN DE SEMANA') : multiplayerCompetitionLabel(r.competition)}{starRoomBadge(r)}{encyclopediaRoomBadge(r)}</>
  )
  const boardMemberLabel = (summary: MultiplayerRoomSummary) => summary.memberRoom ? L('sala de membro', 'member room', 'sala de miembro') : L('host membro', 'member host', 'host miembro')
  const boardRoomHost = (summary: MultiplayerRoomSummary, queueRoom: boolean) => queueRoom
    ? L('Fila automática', 'Automatic queue', 'Cola automática')
    : teamNameLabel(summary.hostName ?? '-', summary.hostIsMember, summary.hostIsAdmin)
  const boardRoomSeats = (summary: MultiplayerRoomSummary, watch: boolean) => {
    const r = summary.room
    // A private room is on the board of the one account that may list them (`canListPrivateMultiplayerRooms`,
    // checked by the server too): the mark says nobody else sees the row.
    return `${summary.onlineHumans}/${liveDraftHumanCap(r, r.capacity)}${watch ? ` · ${statusLabel(r.status, isLiveDraftRoom(r))}` : ''} · ${r.code}${r.visibility === 'private' ? ` · ${L('Privada (só você vê)', 'Private (only you see it)', 'Privada (solo tú la ves)')}` : ''}`
  }

  // A room of the public board: what the row of the site and the row of the phone lobby both show and do.
  const boardRoomFacts = (summary: MultiplayerRoomSummary, watch: boolean) => {
    const r = summary.room
    const queueRoom = multiplayerQueueRoom(r)
    return {
      r,
      queueRoom,
      memberRoom: !queueRoom && (summary.memberRoom || summary.hostIsMember),
      pending: watch && pendingSpectateCode === normalizeRoomCode(r.code),
      timer: watch ? '' : publicLobbyTimerText(summary, nowMs),
      rotationLabel: weekendRotationLabel(weekendRotationOf(r)),
    }
  }
  // The button of a public room: watch it, or join it through the queue it belongs to.
  const enterBoardRoom = (r: MultiplayerRoomSummary['room'], watch: boolean) => void (watch
    ? startSpectatingRoom(r.code, 'public_list')
    : r.competition === 'weekend' ? enterWeekendLeague() : isQuickPlayRoom(r) ? enterQuickPlay() : joinRoom(r.code, 'public_list'))

  const renderBoardRoom = (summary: MultiplayerRoomSummary, watch: boolean) => {
    const { r, queueRoom, memberRoom, pending, timer, rotationLabel } = boardRoomFacts(summary, watch)
    return (
      <li key={r.id} className={`mpl-room${memberRoom ? ' member-host-public' : ''}${watch ? ' is-watch' : ''}`}>
        <div className="mpl-room-copy">
          <strong id={`mpl-room-${r.id}`} className="mpl-room-name">
            {boardRoomBadges(r)}
            {boardRoomName(r)}
            {memberRoom && <span className="member-room-badge">{boardMemberLabel(summary)}</span>}
          </strong>
          <span className="mpl-room-meta">
            <span className="mpl-room-host">
              {memberRoom && <span className="member-room-star" aria-hidden="true">★</span>}
              {boardRoomHost(summary, queueRoom)}
            </span>
            <span>{boardRoomSeats(summary, watch)}</span>
          </span>
          {rotationLabel && <small className="mpl-room-mode">{rotationLabel}</small>}
          {timer && <small className="mpl-room-timer">{timer}</small>}
        </div>
        {watch ? (
          <button type="button" className="mpl-btn is-flat mpl-room-action" disabled={busy} aria-describedby={`mpl-room-${r.id}`} onClick={() => enterBoardRoom(r, true)}>
            {pending ? L('entrando...', 'joining...', 'entrando...') : L('Assistir 👁', 'Watch 👁', 'Mirar 👁')}
          </button>
        ) : (
          <button type="button" className="mpl-btn is-flat mpl-room-action" aria-describedby={`mpl-room-${r.id}`} disabled={busy} onClick={() => enterBoardRoom(r, false)}>
            {L('Entrar', 'Join', 'Entrar')}
          </button>
        )}
      </li>
    )
  }

  const boardNoOpenRoom = L('Nenhuma sala pública aberta agora.', 'No public room open right now.', 'No hay salas públicas abiertas ahora.')
  const boardMoreLabel = L(
    `ver as ${fmtNum(visibleRooms.length + visibleActiveRooms.length)} salas →`,
    `see all ${fmtNum(visibleRooms.length + visibleActiveRooms.length)} rooms →`,
    `ver las ${fmtNum(visibleRooms.length + visibleActiveRooms.length)} salas →`,
  )
  const renderPublicBoard = () => (
    <section className="mpl-board" aria-labelledby="mpl-board-title">
      <div className="mpl-board-head">
        <h2 id="mpl-board-title">{L('Salas públicas', 'Public rooms', 'Salas públicas')}</h2>
        <span className="mpl-board-live">{publicRoomsError ? L('Atualização indisponível', 'Update unavailable', 'Actualización no disponible') : L('Atualiza ao vivo', 'Live updates', 'En vivo')}</span>
        <button
          type="button"
          className="mpl-board-refresh"
          disabled={busy || publicRoomsRefreshing}
          aria-label={publicRoomsRefreshing ? L('Atualizando', 'Refreshing', 'Actualizando') : L('Atualizar a lista', 'Refresh the list', 'Actualizar la lista')}
          onClick={() => void loadPublicRooms()}
        >
          <span aria-hidden="true">↻</span>
        </button>
      </div>
      {publicRoomsError && <p className="mpl-board-empty" role="alert">{L('Não foi possível atualizar as salas. Tente atualizar a lista.', 'Could not refresh rooms. Try refreshing the list.', 'No se pudieron actualizar las salas. Intenta actualizar la lista.')}</p>}
      {publicRoomsUpdatedAt == null ? (
        !publicRoomsError && <p className="mpl-board-empty" role="status">{L('Buscando salas ao vivo…', 'Loading live rooms…', 'Buscando salas en vivo…')}</p>
      ) : <>
      <h3 className="mpl-board-sub">{L('Abertas — dá pra entrar', 'Open rooms — join now', 'Abiertas — puedes entrar')}</h3>
      {visibleRooms.length === 0 ? (
        <p className="mpl-board-empty">
          <strong>{boardNoOpenRoom}</strong>{' '}
          {L('Crie a sua e ela aparece aqui pra todo mundo.', 'Create yours and it will appear here for everyone.', 'Crea la tuya y aparecerá aquí para todos.')}
        </p>
      ) : (
        <ul className="mpl-board-list">{boardOpenRooms.map((summary) => renderBoardRoom(summary, false))}</ul>
      )}
      <h3 className="mpl-board-sub">{L('Em andamento — assista ao vivo', 'In progress — watch live', 'En marcha — mira en vivo')}</h3>
      {visibleActiveRooms.length === 0 ? (
        <p className="mpl-board-empty">
          <strong>{L('Nenhuma sala em andamento agora.', 'No room in progress right now.', 'No hay salas en marcha ahora.')}</strong>{' '}
          {L('As transmissões ao vivo aparecem aqui.', 'Live broadcasts will appear here.', 'Las transmisiones en vivo aparecerán aquí.')}
        </p>
      ) : (
        <ul className="mpl-board-list">{boardActiveRooms.map((summary) => renderBoardRoom(summary, true))}</ul>
      )}
      </>}
      {boardHiddenRooms > 0 && (
        <button type="button" className="mpl-board-more" onClick={() => setRoomBoardExpanded({ open: true, live: true })}>
          {boardMoreLabel}
        </button>
      )}
    </section>
  )

  const renderLeaguesPromo = () => (
    <section className="mpl-promo" aria-labelledby="mpl-promo-title">
      <p className="mpl-promo-kicker">{L('Novo · ligas privadas', 'New · private leagues', 'Nuevo · ligas privadas')}</p>
      <h2 id="mpl-promo-title">{L('A resenha vale pontos a temporada inteira.', 'The banter is worth points all season.', 'El cotorreo vale puntos toda la temporada.')}</h2>
      <p>{L(
        'Os pontos da temporada de cada um contam na classificação da liga. ★ O Patrono cria, amigo entra grátis.',
        'Everyone’s season points count in the league standings. ★ A Patron creates it, friends join free.',
        'Los puntos de temporada de cada uno cuentan en la clasificación de la liga. ★ El Patrono la crea, los amigos entran gratis.',
      )}</p>
      <button type="button" className="mpl-link" onClick={() => selectLobbyTab('leagues')}>
        {L('Ver minhas ligas →', 'See my leagues →', 'Ver mis ligas →')}
      </button>
    </section>
  )

  const renderCommunityNote = () => (
    <p className="mpl-footnote">
      <span className="mpl-footnote-kicker">{L('Comunidade', 'Community', 'Comunidad')}</span>
      {L('Combine salas e ache adversários no Discord:', 'Coordinate rooms and find opponents on Discord:', 'Combina salas y encuentra rivales en Discord:')}{' '}
      <a href={DISCORD_INVITE_URL} target="_blank" rel="noopener noreferrer">{DISCORD_INVITE_URL}</a>
      <span className="mpl-footnote-sep" aria-hidden="true"> · </span>
      {L('Achou bug?', 'Found a bug?', '¿Encontraste un bug?')}{' '}
      <a href="mailto:pedro@38zero.com.br?subject=Bug%20multiplayer%2038-0">pedro@38zero.com.br</a>
    </p>
  )

  const renderWeekendLeague = () => (
    <WeekendLeague onRanking={onWeekendRanking} userId={auth.userId} busy={busy} onJoin={() => void enterWeekendLeague()} onWatch={() => { if (weekendLeague.watchCode) void startSpectatingRoom(weekendLeague.watchCode, 'public_list') }} league={weekendLeague} queue={{ loaded: publicRoomsUpdatedAt != null, error: publicRoomsError, humans: weekendRoomSummary?.onlineHumans ?? null, capacity: weekendRoomSummary ? liveDraftHumanCap(weekendRoomSummary.room, weekendRoomSummary.room.capacity) : 32, timer: weekendRoomSummary ? publicLobbyTimerText(weekendRoomSummary, nowMs) : '', mode: weekendRotationLabel(weekendRotationOf(weekendRoomSummary?.room)) }} />
  )

  // The state of the Arena in one line: the notice of the rooms tab and the card of the phone lobby.
  const arenaStateLine = dailyWindow.open ? L('A Arena está aberta', 'The Arena is open', 'La Arena está abierta') : L(`Abre às ${multiplayerDailyHourLabel(dailyWindow.next.startHour, 'pt')}`, `Opens at ${multiplayerDailyHourLabel(dailyWindow.next.startHour, 'en')}`, `Abre a las ${multiplayerDailyHourLabel(dailyWindow.next.startHour, 'es')}`)
  const renderArenaNotice = () => (
    <section className="mpl-arena-notice" aria-label={L('Arena do dia', 'Daily Arena', 'Arena del día')}>
      <div>
        <p className="mpl-kicker">⚡ {L(`Arena #${dailyChallenge.number}`, `Arena #${dailyChallenge.number}`, `Arena #${dailyChallenge.number}`)}</p>
        <h2>{arenaStateLine}</h2>
        <p>{multiplayerCompetitionLabel(dailyChallenge.competition)} · {L('3 tentativas por dia; membro tem 5.', '3 attempts per day; members get 5.', '3 intentos al día; miembros tienen 5.')}</p>
      </div>
      <button type="button" className="mpl-btn" onClick={() => selectLobbyTab('arena')}>{L('Ver Arena →', 'See Arena →', 'Ver Arena →')}</button>
    </section>
  )

  // The app shell opens the lobby with two buttons: each form is a sheet. They take the place of
  // the create card, and the code box has no block of its own.
  const renderShellActions = () => (
    <LobbyShellActions createSheet={renderCreateSheet} joinSheet={renderJoinSheet} joinOffer={renderJoinOffer()} onSheetChange={setLobbySheet} />
  )
  const lobbyRoomsBlocks = shell
    ? { create: renderShellActions, join: () => null, weekend: renderWeekendLeague, arena: renderArenaNotice }
    : { create: renderCreateCard, join: renderJoinBox, weekend: renderWeekendLeague, arena: renderArenaNotice }

  // The 300×250 of the lobby: in the side column of the site, and beside the rail in the column at
  // the right. Like the band, a unit of the lobby that mounted it (`lobbyUnits`).
  const renderLobbySideInsert = (className: string) => lobbyUnits && (
    <PaperInsert
      slot={AD_SLOTS.multiplayerRail}
      slotKey="multiplayerRail"
      format="rectangle"
      className={className}
      size={AD_SIZES.multiplayerRail}
      onRemoveAds={(promised) => openBenefits('ad_slot', promised)}
    />
  )

  // The side-column insert shows only where the side column exists (above 900px). The choice is
  // made once, at mount, because AdSense needs stable dimensions for a requested unit.
  const renderRoomsTab = () => (
    <div className="mpl-rooms">
      {/* Create a room and join by code come first on a phone; the two columns of a wide screen
          open with the Weekend League and the Arena. The page lists them as the screen shows them. */}
      {(shell ? LOBBY_ROOMS_ORDER.phone : LOBBY_ROOMS_ORDER[lobbyLayout]).map((block) => <Fragment key={block}>{lobbyRoomsBlocks[block]()}</Fragment>)}
      {renderPublicBoard()}
      {renderLeaguesPromo()}
      {renderCommunityNote()}
      {lobbySideInsert && renderLobbySideInsert('mpl-insert')}
    </div>
  )

  // The pieces of the Arena tab that the phone lobby shows too, in its own card.
  const arenaLede = L(
    'Uma configuração oficial, a mesma para todo mundo. Entre na sala mais cheia e faça sua melhor campanha.',
    'One official setup, the same for everyone. Join the fullest room and play your best campaign.',
    'Una configuración oficial, igual para todos. Entra en la sala más llena y juega tu mejor campaña.',
  )
  const renderArenaSpecs = () => (
    <div className="mpl-arena-specs" aria-label={L('Configuração da Arena', 'Arena setup', 'Configuración de la Arena')}>
      <span><strong>{multiplayerCompetitionLabel(dailyChallenge.competition)}</strong></span>
      <span>{dailyChallenge.formationId}</span>
      <span>{dailyPlayStyleLabel(dailyChallenge.playStyle)}</span>
      <span>{dailyChallenge.stars ? L('⭐ só estrelas', '⭐ stars only', '⭐ solo estrellas') : L('elenco completo', 'full pool', 'plantel completo')}</span>
    </div>
  )
  const renderArenaNotes = () => (
    <>
      <p className="mpl-arena-small">{L(
        `Mínimo de ${dailyChallenge.minimumHumans} humanos. A tentativa só é usada quando o draft começa. São 3 por dia; membros têm 5.`,
        `Minimum ${dailyChallenge.minimumHumans} humans. An attempt is used only when the draft starts. Everyone gets 3 per day; members get 5.`,
        `Mínimo de ${dailyChallenge.minimumHumans} humanos. El intento solo se usa cuando empieza el draft. Todos tienen 3 al día; los miembros tienen 5.`,
      )}</p>
      <p className="mpl-arena-small">🕘 {L(
        `Janelas: ${multiplayerDailyScheduleLabel('pt')} (horário de Brasília)`,
        `Windows: ${multiplayerDailyScheduleLabel('en')} (Brasília time)`,
        `Franjas: ${multiplayerDailyScheduleLabel('es')} (hora de Brasilia)`,
      )}</p>
    </>
  )
  const renderArenaStatus = () => (
    <>
      <p className="mpl-arena-attempts">{dailyStatusState === 'loading'
        ? L('consultando tentativas...', 'checking attempts...', 'consultando intentos...')
        : dailyStatusState === 'error'
          ? L('tentativas indisponíveis', 'attempts unavailable', 'intentos no disponibles')
          : L(`${dailyAttemptsLeft}/${dailyAttemptLimit} tentativas`, `${dailyAttemptsLeft}/${dailyAttemptLimit} attempts`, `${dailyAttemptsLeft}/${dailyAttemptLimit} intentos`)}</p>
      {dailyStatus.bestPoints > 0 && (
        <p className="mpl-arena-best">{L(`Melhor hoje: ${dailyStatus.bestPoints} pts`, `Best today: ${dailyStatus.bestPoints} pts`, `Mejor hoy: ${dailyStatus.bestPoints} pts`)}{dailyStatus.rank ? ` · ${L('quinzena', 'fortnight', 'quincena')} #${dailyStatus.rank}` : ''}</p>
      )}
      <p className={`mpl-arena-window${dailyWindow.open ? ' is-open' : ''}`}>
        {dailyWindow.open && dailyWindow.current
          ? L(
            `Fecha às ${multiplayerDailyHourLabel(dailyWindow.current.endHour, 'pt')}`,
            `Closes at ${multiplayerDailyHourLabel(dailyWindow.current.endHour, 'en')}`,
            `Cierra a las ${multiplayerDailyHourLabel(dailyWindow.current.endHour, 'es')}`,
          )
          : L(
            `Abre às ${multiplayerDailyHourLabel(dailyWindow.next.startHour, 'pt')} · em ${multiplayerDailyCountdownLabel(dailyWindow.nextStart - nowMs)}`,
            `Opens at ${multiplayerDailyHourLabel(dailyWindow.next.startHour, 'en')} · in ${multiplayerDailyCountdownLabel(dailyWindow.nextStart - nowMs)}`,
            `Abre a las ${multiplayerDailyHourLabel(dailyWindow.next.startHour, 'es')} · en ${multiplayerDailyCountdownLabel(dailyWindow.nextStart - nowMs)}`,
          )}
      </p>
      {dailyRoomSummary && (
        <p className="mpl-arena-forming">🟢 {L(
          `Sala formando: ${dailyRoomSummary.onlineHumans}/${dailyChallenge.minimumHumans}`,
          `Room forming: ${dailyRoomSummary.onlineHumans}/${dailyChallenge.minimumHumans}`,
          `Sala formándose: ${dailyRoomSummary.onlineHumans}/${dailyChallenge.minimumHumans}`,
        )}{dailyRoomSummary.onlineHumans >= dailyChallenge.minimumHumans && ` · ${publicLobbyTimerText(dailyRoomSummary, nowMs)}`}</p>
      )}
    </>
  )
  const renderArenaCta = (className: string) => (
    <button
      type="button"
      className={className}
      disabled={busy || dailyStatusState === 'loading' || dailyAttemptsLeft <= 0 || !dailyWindow.open}
      onClick={() => void enterDailyArena()}
    >
      {dailyEntering
        ? L('Entrando...', 'Joining...', 'Entrando...')
        : busy
          ? L('Aguarde...', 'Please wait...', 'Espera...')
          : dailyAttemptsLeft <= 0
            ? L('Volte amanhã', 'Come back tomorrow', 'Vuelve mañana')
            : !dailyWindow.open
              ? L('Arena fechada', 'Arena closed', 'Arena cerrada')
              : dailyRoomSummary
                ? L('Entrar na Arena', 'Join the Arena', 'Entrar a la Arena')
                : L('Abrir a Arena', 'Open the Arena', 'Abrir la Arena')} →
    </button>
  )
  const renderSeasonLadder = () => (
    <>
      <div className="mpl-series-ladder" aria-label={L('Séries da temporada', 'Season divisions', 'Divisiones de la temporada')}>
        {MULTIPLAYER_SERIES.map((series) => (
          <span key={series} data-series={series} className={`mpl-series-ladder-step${ownSeriesStanding?.series === series ? ' is-own' : ''}`}>
            <MultiplayerSeriesChip series={series} />
            <small>{multiplayerSeriesLabel(series)}</small>
          </span>
        ))}
      </div>
      <p className="mpl-series-rule">{multiplayerSeriesText(
        'No fim da temporada, sobem 8 da {d}, 6 da C e 4 da B, e o mesmo número cai da série de cima. Quem termina sem pontos na A, B ou C cai direto. O líder da {a} leva o título.',
        'At the season end, 8 go up from {d}, 6 from {c} and 4 from {b}, and the same number goes down from the division above. A player in Divisions 1 to 3 who ends without points goes down. The {a} leader takes the title.',
        'Al final de la temporada, suben 8 de la {d}, 6 de la 3 y 4 de la 2, y el mismo número baja de la división de arriba. Quien termina sin puntos en las Divisiones 1 a 3 baja directo. El líder de la {a} se lleva el título.',
        { a: multiplayerSeriesLabel('A'), b: multiplayerSeriesLabel('B'), c: multiplayerSeriesLabel('C'), d: multiplayerSeriesLabel('D') },
      )}</p>
      <div className="mpl-explainer">
        <RankingExplainer variant="multiplayer-season" />
      </div>
    </>
  )
  const renderArenaTab = () => (
    <div className="mpl-stack">
      <section className="mpl-card mpl-arena" aria-labelledby="mpl-arena-title">
        <div className="mpl-arena-copy">
          <p className="mpl-kicker">⚡ {L('desafio multiplayer do dia', 'daily multiplayer challenge', 'desafío multijugador del día')}</p>
          <h2 id="mpl-arena-title" className="mpl-arena-title">{L(`Arena #${dailyChallenge.number}`, `Arena #${dailyChallenge.number}`, `Arena #${dailyChallenge.number}`)}</h2>
          <p>{arenaLede}</p>
          {renderArenaSpecs()}
          {renderArenaNotes()}
        </div>
        <div className="mpl-arena-action">
          {renderArenaStatus()}
          {renderArenaCta('mpl-btn is-green mpl-arena-cta')}
        </div>
      </section>
      <section className="mpl-card mpl-season" aria-labelledby="mpl-season-title">
        <div className="mpl-season-copy">
          <p className="mpl-kicker">{L('ranking da temporada', 'season ranking', 'ranking de temporada')}</p>
          <h2 id="mpl-season-title">{L('Suba de série', 'Climb the divisions', 'Sube de división')}</h2>
          {renderSeasonLadder()}
        </div>
        <div className="mpl-season-links">
          {onRanking && <button type="button" className="mpl-btn is-green" onClick={onRanking}>{L('Ver temporada', 'View season', 'Ver temporada')}</button>}
          {onMedals && <button type="button" className="mpl-btn" onClick={onMedals}>{L('Minhas medalhas', 'My medals', 'Mis medallas')}</button>}
        </div>
      </section>
    </div>
  )

  // On a phone the chat button closes the bar, which stays on screen while the lobby scrolls. A
  // wider screen keeps the button floating in its corner, after everything else on the page.
  const lobbyChat = (
    <aside className={`multiplayer-chat ${lobbyChatOpen ? 'is-open' : ''}`}>
      <FriendsDock
        myUserKey={myUserKey}
        onOpenProfile={onOpenProfile}
        onSignIn={onSignIn}
        open={lobbyChatOpen}
        onOpenChange={setLobbyChatOpen}
      />
    </aside>
  )

  // The site has no Liga FdS section: that block is in its rooms tab.
  const siteLobbyTab: Exclude<MultiplayerLobbySection, 'weekend'> = lobbyTab === 'weekend' ? 'rooms' : lobbyTab

  const renderSiteLobby = () => (
    <>
      <MultiplayerLobbyFrame
        tab={siteLobbyTab}
        onTab={selectLobbyTab}
        onBack={onBack}
        barEnd={lobbyLayout === 'phone' ? lobbyChat : null}
        barNote={openRoomCount == null ? null : L(
          `${fmtNum(openRoomCount)} ${openRoomCount === 1 ? 'sala' : 'salas'}`,
          `${fmtNum(openRoomCount)} ${openRoomCount === 1 ? 'room' : 'rooms'}`,
          `${fmtNum(openRoomCount)} ${openRoomCount === 1 ? 'sala' : 'salas'}`,
        )}
      >
        <header className="mpl-head mpl-lobby-head">
          <div className="mpl-head-copy">
            <p className="mpl-live">{openRoomsLabel(openRoomCount)}</p>
            <h1 className="mpl-title">{L('Multiplayer', 'Multiplayer', 'Multijugador')}</h1>
          </div>
          <p className="mpl-lede">{L(
            'Cada um faz o próprio sorteio e joga o mesmo campeonato. Vaga vazia vira CPU quando a sala começa.',
            'Everyone drafts their own team and plays the same tournament. An empty seat becomes a CPU when the room starts.',
            'Cada uno hace su propio sorteo y juega el mismo torneo. Un cupo vacío se vuelve CPU cuando empieza la sala.',
          )}</p>
        </header>
        {renderQuickPlay()}
        {ownSeriesStanding && (
          <section className={`mpl-series-strip${seriesDetailsOpen ? ' is-open' : ''}`} aria-label={L('Sua série', 'Your division', 'Tu división')}>
            <MultiplayerSeriesStatus standing={ownSeriesStanding} points={ownSeriesTable?.caller?.totalPoints ?? null} />
            {/* A phone shows the série and the place; this button opens the lines under them. */}
            {(multiplayerSeriesStatusLine(ownSeriesStanding) || multiplayerSeriesMovementLabel(ownSeriesStanding)) && (
              <button
                type="button"
                className="mpl-inline-link mpl-series-strip-toggle"
                aria-expanded={seriesDetailsOpen}
                onClick={() => setSeriesDetailsOpen((open) => !open)}
              >
                <span aria-hidden="true">{seriesDetailsOpen ? '− ' : '+ '}</span>
                {L('Detalhes', 'Details', 'Detalles')}
              </button>
            )}
            {onRanking && (
              <button type="button" className="mpl-inline-link mpl-series-strip-link" onClick={onRanking}>
                {L('Ver ranking →', 'View ranking →', 'Ver ranking →')}
              </button>
            )}
          </section>
        )}
        {renderSavedRooms()}
        {/* A visited tab stays mounted and only hides. A tab switch then never requests a new ad unit. */}
        {(visitedLobbyTabs.includes('rooms') || visitedLobbyTabs.includes('weekend')) && (
          <div className="mpl-section" hidden={siteLobbyTab !== 'rooms'}>{renderRoomsTab()}</div>
        )}
        {visitedLobbyTabs.includes('arena') && (
          <div className="mpl-section" hidden={siteLobbyTab !== 'arena'}>{renderArenaTab()}</div>
        )}
      </MultiplayerLobbyFrame>
      {/* One insert after the main content, on every screen width. Keep it clear of the buttons above. */}
      {endInsert}
      {lobbyLayout !== 'phone' && lobbyChat}
    </>
  )

  // ── the lobby in the app shell of a phone (mobile rework, phase 4): the same state, in the new
  // design. Salas · Arena · Liga FdS are segments; the leagues, the ranking and the medals are rows
  // at the end of Salas; the chat is in the app header. ──
  const lobbySegments: readonly AppSegment<MultiplayerLobbySection>[] = [
    { key: 'rooms', label: L('Salas', 'Rooms', 'Salas') },
    { key: 'arena', label: 'Arena' },
    { key: 'weekend', label: L('Liga FdS', 'Weekend', 'Liga FdS') },
  ]

  const savedRoomPill = (saved: MultiplayerSavedRoom) => {
    if (saved.status == null) return null
    if (saved.status === 'live') return <AppPill kind="live">{L('Ao vivo', 'Live', 'En vivo')}</AppPill>
    if (saved.status === 'finished') return <AppPill kind="soft">{ownRoomStatusLabel(saved.status)}</AppPill>
    if (saved.status === 'lobby') {
      // The public listing knows how many players wait in the room; a private room is not on it.
      const listed = visibleRooms.find((item) => normalizeRoomCode(item.room.code) === saved.code)
      return <AppPill kind="wait">{listed ? `${listed.onlineHumans}/${liveDraftHumanCap(listed.room, listed.room.capacity)}` : L('Espera', 'Waiting', 'Espera')}</AppPill>
    }
    if (saved.status === 'drafting') return <AppPill kind="wait">Draft</AppPill>
    if (saved.status === 'ready') return <AppPill kind="wait">{L('Pronta', 'Ready', 'Lista')}</AppPill>
    return <AppPill kind="wait">{ownRoomStatusLabel(saved.status)}</AppPill>
  }

  // The button that gives a seat up is small and beside the row that opens the room: it asks first.
  const askAbandonSavedRoom = (saved: MultiplayerSavedRoom) => confirmThen({
    title: L(`Abandonar a vaga na sala ${saved.code}?`, `Abandon your seat in room ${saved.code}?`, `¿Abandonar tu cupo en la sala ${saved.code}?`),
    text: L('Você sai da sala e libera a vaga na sua conta.', 'You leave the room and free the seat on your account.', 'Sales de la sala y liberas el cupo de tu cuenta.'),
    confirmLabel: L('Abandonar', 'Abandon', 'Abandonar'),
    danger: true,
    surface: 'multiplayer',
  }, () => void abandonSavedRoom(saved))

  // "Limpar salvas" is a small link beside the title: it asks before this device forgets every seat.
  const askClearSavedRooms = () => confirmThen({
    title: L('Limpar as salas salvas neste aparelho?', 'Clear the rooms saved on this device?', '¿Limpiar las salas guardadas en este dispositivo?'),
    text: L(
      'O aparelho esquece as salas. As vagas da sua conta continuam: para liberar uma, abandone a vaga.',
      'This device forgets the rooms. The seats of your account stay: to free one, abandon the seat.',
      'El dispositivo olvida las salas. Los cupos de tu cuenta siguen: para liberar uno, abandona el cupo.',
    ),
    confirmLabel: L('Limpar', 'Clear', 'Limpiar'),
    danger: true,
    surface: 'multiplayer',
  }, clearSavedRooms)

  const renderPhoneSavedRoom = (saved: MultiplayerSavedRoom) => {
    const known = saved.competition != null && saved.capacity != null
    const competitionLabel = saved.competition != null ? ownRoomCompetitionLabel(saved.competition) : ''
    return (
      <MultiMineRow
        key={saved.code}
        leading={<AppMark tone={saved.status === 'live' ? 'red' : known ? 'green' : 'ink'}>{known ? appAvatarInitials(competitionLabel) : '#'}</AppMark>}
        title={known ? competitionLabel : L(`Sala ${saved.code}`, `Room ${saved.code}`, `Sala ${saved.code}`)}
        sub={known
          ? `${saved.code} · ${saved.capacity} ${L('vagas', 'seats', 'cupos')}`
          : L('Vaga salva neste aparelho', 'Seat saved on this device', 'Cupo guardado en este dispositivo')}
        pill={savedRoomPill(saved)}
        openLabel={L(`Voltar para a sala ${saved.code}`, `Return to room ${saved.code}`, `Volver a la sala ${saved.code}`)}
        leaveLabel={L(`Abandonar a vaga na sala ${saved.code}`, `Abandon your seat in room ${saved.code}`, `Abandonar tu cupo en la sala ${saved.code}`)}
        disabled={busy}
        onOpen={() => void resumeSavedRoom(saved)}
        onLeave={() => askAbandonSavedRoom(saved)}
      />
    )
  }

  // A room to join says who is in it and when it starts. A room already playing is a shorter row: its
  // section says it is live, so the row carries no pill of its own (a member host keeps the mark by the name).
  const renderPhoneBoardRoom = (summary: MultiplayerRoomSummary, watch: boolean) => {
    const { r, queueRoom, memberRoom, pending, timer, rotationLabel } = boardRoomFacts(summary, watch)
    const notes = [rotationLabel, timer].filter(Boolean).join(' · ')
    return (
      <MultiBoardRow
        key={r.id}
        nameId={`multi-room-${r.id}`}
        name={<>{boardRoomBadges(r)}{boardRoomName(r)}</>}
        marks={memberRoom && !watch && <AppPill kind="member">★ {boardMemberLabel(summary)}</AppPill>}
        sub={<>{boardRoomHost(summary, queueRoom)} · {boardRoomSeats(summary, watch)}</>}
        notes={notes && <span className="app-row-sub multi-board-note">{notes}</span>}
        member={memberRoom}
        compact={watch}
        action={(
          <button type="button" className={`app-btn is-small is-auto${watch ? ' is-ghost' : ''}`} disabled={busy} aria-describedby={`multi-room-${r.id}`} onClick={() => enterBoardRoom(r, watch)}>
            {watch
              ? pending ? L('entrando...', 'joining...', 'entrando...') : L('Assistir', 'Watch', 'Mirar')
              : L('Entrar', 'Join', 'Entrar')}
          </button>
        )}
      />
    )
  }

  // "Jogar agora": one row under the pair, while the listing carries the queue.
  const renderPhoneQuickPlay = () => !quickPlay ? null : (
    <AppGroup className="multi-quick" ariaLabel={L('Fila única', 'One queue', 'Fila única')}>
      <AppRow
        leading={<AppMark tone="ink">⚡</AppMark>}
        title={L('Jogar agora', 'Play now', 'Jugar ahora')}
        sub={(
          <>
            {quickStatus}{quickTimer && quickHumans > 0 ? ` · ${quickTimer}` : ''}
            {auth.patron && <span className="multi-quick-patron">★ {quickPatronNote}</span>}
          </>
        )}
        trailing={(
          <button type="button" className="app-btn is-small is-auto" disabled={busy} onClick={() => void enterQuickPlay()}>
            {quickEntering ? L('Entrando...', 'Joining...', 'Entrando...') : L('Jogar', 'Play', 'Jugar')}
          </button>
        )}
      />
    </AppGroup>
  )

  // A player with no room is shown the ways into a room of someone else first: the open rooms, the
  // code (in the pair) and the Arena, which is this one row. Beside the rail the Arena is a card at
  // the right of the page.
  const renderPhoneArenaRow = () => (
    <AppGroup className="multi-arena-way">
      <AppRow
        leading={<AppMark tone={dailyWindow.open ? 'green' : 'ink'}>⚡</AppMark>}
        title="Arena"
        sub={`${dailyWindow.open ? L('Aberta agora', 'Open now', 'Abierta ahora') : arenaStateLine} · ${L('a partida rápida do dia', 'the quick match of the day', 'la partida rápida del día')}`}
        onClick={() => selectLobbyTab('arena')}
      />
    </AppGroup>
  )

  // The pair opens the sheets, and so does the line of an empty listing under it: the rest of Salas is drawn by the pair.
  const renderPhoneRooms = () => (
    <LobbyShellActions createSheet={renderCreateSheet} joinSheet={renderJoinSheet} joinOffer={renderJoinOffer()} phone below={renderPhoneRoomsBody} onSheetChange={setLobbySheet} />
  )

  // The formation the player takes into a room, created or joined: on the face of Salas, since a
  // player who only joins never opens the create sheet where "Mais opções" lives.
  const renderPhoneFormation = () => (
    <AppSection minor title={L('Seu esquema nas salas', 'Your formation in rooms', 'Tu formación en las salas')} className="multi-formation">
      <AppChips
        ariaLabel={L('Seu esquema nas salas', 'Your formation in rooms', 'Tu formación en las salas')}
        options={FORMATIONS.map((formation) => ({ key: formation.id, label: formationLabel(formation.name) }))}
        value={formationId}
        onChange={setFormationId}
      />
    </AppSection>
  )

  const renderPhoneRoomsBody = (openSheet: (sheet: 'create' | 'join') => void) => (
    <>
      {renderPhoneQuickPlay()}
      {renderPhoneFormation()}
      {/* "Suas salas" exists from the first room on: with none there is no heading, no count and no
          empty block, and the open rooms come right under the pair. */}
      {savedRooms.length > 0 ? (
        <div className="multi-mine" ref={savedRoomsRef}>
          <AppSection
            title={L('Suas salas', 'Your rooms', 'Tus salas')}
            titleId="multi-mine-title"
            action={savedSessions.length > 1 && (
              <button type="button" className="app-section-link" disabled={busy} onClick={askClearSavedRooms}>
                {L('Limpar salvas', 'Clear saved', 'Limpiar guardadas')}
              </button>
            )}
          >
            <AppGroup>{savedRooms.map(renderPhoneSavedRoom)}</AppGroup>
            <p className="multi-note">{savedRoomsNote}</p>
          </AppSection>
        </div>
      ) : phone && renderPhoneArenaRow()}
      {/* The public board is two lists, each with its heading and its card: the rooms that still take
          players come first, the rooms already playing under them. "Atualizar" reads both. */}
      <AppSection
        title={L('Para entrar', 'Open to join', 'Para entrar')}
        titleId="multi-board-title"
        action={(
          <button type="button" className="app-section-link" disabled={busy || publicRoomsRefreshing} onClick={() => void loadPublicRooms()}>
            {publicRoomsRefreshing ? L('Atualizando…', 'Refreshing…', 'Actualizando…') : L('Atualizar', 'Refresh', 'Actualizar')}
          </button>
        )}
      >
        {publicRoomsError && (
          <AppErrorCard
            title={L('Não deu para carregar as salas', 'Could not load the rooms', 'No se pudieron cargar las salas')}
            onRetry={() => void loadPublicRooms()}
          >
            {L(
              'Sem conexão com o servidor. Suas salas continuam guardadas.',
              'No connection to the server. Your rooms are still saved.',
              'Sin conexión con el servidor. Tus salas siguen guardadas.',
            )}
          </AppErrorCard>
        )}
        {publicRoomsUpdatedAt == null ? (
          !publicRoomsError && <AppSkeletonRows rows={3} label={L('Buscando salas ao vivo…', 'Loading live rooms…', 'Buscando salas en vivo…')} />
        ) : visibleRooms.length === 0 ? (
          // One line and a link, not a block: the pair above already creates a room.
          <p className="multi-board-none">
            {L('Nenhuma sala esperando agora.', 'No room is waiting right now.', 'Ninguna sala esperando ahora.')}{' '}
            <button type="button" className="app-section-link" aria-haspopup="dialog" onClick={() => openSheet('create')}>
              {L('Criar uma sala', 'Create a room', 'Crear una sala')}
            </button>
          </p>
        ) : (
          <>
            <ul className="app-group multi-board" aria-labelledby="multi-board-title">
              {boardOpenRooms.map((summary) => renderPhoneBoardRoom(summary, false))}
            </ul>
            {boardHiddenOpenRooms > 0 && (
              <button type="button" className="app-btn is-plain multi-board-more" onClick={() => setRoomBoardExpanded((expanded) => ({ ...expanded, open: true }))}>
                {L(
                  `ver as ${fmtNum(visibleRooms.length)} salas para entrar →`,
                  `see all ${fmtNum(visibleRooms.length)} rooms to join →`,
                  `ver las ${fmtNum(visibleRooms.length)} salas para entrar →`,
                )}
              </button>
            )}
          </>
        )}
      </AppSection>
      {/* No room playing: no section at all, rather than a heading over an empty card. */}
      {publicRoomsUpdatedAt != null && visibleActiveRooms.length > 0 && (
        <AppSection
          title={L('Ao vivo', 'Live', 'En vivo')}
          titleId="multi-live-title"
          className="multi-live"
          action={(
            <span className="app-section-note">
              {visibleActiveRooms.length === 1
                ? L('1 sala em jogo', '1 room playing', '1 sala en juego')
                : L(`${fmtNum(visibleActiveRooms.length)} salas em jogo`, `${fmtNum(visibleActiveRooms.length)} rooms playing`, `${fmtNum(visibleActiveRooms.length)} salas en juego`)}
            </span>
          )}
        >
          <ul className="app-group multi-board is-live" aria-labelledby="multi-live-title">
            {boardActiveRooms.map((summary) => renderPhoneBoardRoom(summary, true))}
          </ul>
          {boardHiddenActiveRooms > 0 && (
            <button type="button" className="app-btn is-plain multi-board-more" onClick={() => setRoomBoardExpanded((expanded) => ({ ...expanded, live: true }))}>
              {L(
                `ver as ${fmtNum(visibleActiveRooms.length)} salas ao vivo →`,
                `see all ${fmtNum(visibleActiveRooms.length)} live rooms →`,
                `ver las ${fmtNum(visibleActiveRooms.length)} salas en vivo →`,
              )}
            </button>
          )}
        </AppSection>
      )}
      <AppSection title={L('Temporada', 'Season', 'Temporada')} titleId="multi-season-title">
        {ownSeriesStanding && (
          <div className="app-card multi-series" role="group" aria-label={L('Sua série', 'Your division', 'Tu división')}>
            <MultiplayerSeriesStatus standing={ownSeriesStanding} points={ownSeriesTable?.caller?.totalPoints ?? null} />
          </div>
        )}
        {(onRanking || onLeagues || onMedals) && (
          <AppGroup>
            {onRanking && (
              <AppRow
                title={L('Ranking da temporada', 'Season ranking', 'Ranking de la temporada')}
                sub={L('Sua posição e a classificação geral', 'Your place and the overall table', 'Tu posición y la clasificación general')}
                onClick={onRanking}
              />
            )}
            {onLeagues && (
              <AppRow
                title={L('Ligas de amigos', "Friends' leagues", 'Ligas de amigos')}
                sub={L(
                  'Os pontos da temporada contam na liga. ★ O Patrono cria, amigo entra grátis.',
                  'Season points count in the league. ★ A Patron creates it, friends join free.',
                  'Los puntos de temporada cuentan en la liga. ★ El Patrono la crea, los amigos entran gratis.',
                )}
                onClick={onLeagues}
              />
            )}
            {onMedals && (
              <AppRow
                title={L('Minhas medalhas', 'My medals', 'Mis medallas')}
                sub={L('Seu perfil de jogador', 'Your player profile', 'Tu perfil de jugador')}
                onClick={onMedals}
              />
            )}
          </AppGroup>
        )}
      </AppSection>
    </>
  )

  const renderPhoneArena = () => (
    <>
      <section className="app-card multi-arena" aria-labelledby="multi-arena-title">
        <p className="app-section-note">⚡ {L(`Arena #${dailyChallenge.number}`, `Arena #${dailyChallenge.number}`, `Arena #${dailyChallenge.number}`)}</p>
        <h2 id="multi-arena-title" className="multi-display">
          {arenaStateLine}
          {!dailyWindow.open && (
            <span className="multi-arena-countdown">{L(
              `em ${multiplayerDailyCountdownLabel(dailyWindow.nextStart - nowMs)}`,
              `in ${multiplayerDailyCountdownLabel(dailyWindow.nextStart - nowMs)}`,
              `en ${multiplayerDailyCountdownLabel(dailyWindow.nextStart - nowMs)}`,
            )}</span>
          )}
        </h2>
        <p className="multi-lede">{arenaLede}</p>
        {renderArenaSpecs()}
        <div className="multi-arena-status">{renderArenaStatus()}</div>
        {renderArenaCta('app-btn is-green multi-arena-cta')}
        <div className="multi-arena-notes">{renderArenaNotes()}</div>
      </section>
      <AppSection
        title={L('Suba de série', 'Climb the divisions', 'Sube de división')}
        titleId="multi-ladder-title"
        action={<span className="app-section-note">{L('ranking da temporada', 'season ranking', 'ranking de temporada')}</span>}
      >
        <div className="app-card multi-ladder">{renderSeasonLadder()}</div>
        {(onRanking || onMedals) && (
          <div className={`multi-ladder-links${onRanking && onMedals ? ' app-btn-pair' : ''}`}>
            {onRanking && <button type="button" className="app-btn is-green is-small" onClick={onRanking}>{L('Ver temporada', 'View season', 'Ver temporada')}</button>}
            {onMedals && <button type="button" className="app-btn is-ghost is-small" onClick={onMedals}>{L('Minhas medalhas', 'My medals', 'Mis medallas')}</button>}
          </div>
        )}
      </AppSection>
    </>
  )

  const lobbySegmentControl = (className?: string) => (
    <AppSegments
      segments={lobbySegments}
      value={lobbyTab}
      onChange={selectLobbyTab}
      ariaLabel={L('Multiplayer', 'Multiplayer', 'Multijugador')}
      idPrefix="multi-lobby"
      className={className}
    />
  )

  // The segments of the lobby, in the shell of a phone and beside the rail of a desktop.
  const renderLobbyPanels = () => (
    <>
      {/* A visited segment stays mounted and only hides, as the tabs of the site do. */}
      {visitedLobbyTabs.includes('rooms') && (
        <div className="multi-panel" hidden={lobbyTab !== 'rooms'} {...appSegmentPanel('multi-lobby', 'rooms')}>{renderPhoneRooms()}</div>
      )}
      {visitedLobbyTabs.includes('arena') && (
        <div className="multi-panel" hidden={lobbyTab !== 'arena'} {...appSegmentPanel('multi-lobby', 'arena')}>{renderPhoneArena()}</div>
      )}
      {visitedLobbyTabs.includes('weekend') && (
        <div className="multi-panel mpl-frame" hidden={lobbyTab !== 'weekend'} {...appSegmentPanel('multi-lobby', 'weekend')}>{renderWeekendLeague()}</div>
      )}
    </>
  )

  // The chat of the friends: a sheet on a phone, the drawer at the right of a desktop.
  const lobbyChatSheet = (
    <OverlaySheet open={lobbyChatOpen} onClose={() => setLobbyChatOpen(false)} desktop="drawer" labelledBy="multi-chat-title" className="room-chat-sheet multi-chat-sheet">
      {lobbyChatOpen && (
        <>
          <span id="multi-chat-title" className="mpl-sr">{L('Chat com amigos', 'Chat with friends', 'Chat con amigos')}</span>
          <FriendsDock myUserKey={myUserKey} onOpenProfile={onOpenProfile} onSignIn={onSignIn} open onOpenChange={setLobbyChatOpen} />
        </>
      )}
    </OverlaySheet>
  )

  const renderPhoneLobby = () => (
    <>
      <AppHeaderActions>
        <MultiLobbyChatButton onOpen={() => setLobbyChatOpen(true)} />
      </AppHeaderActions>
      <PullToRefresh />
      <div className="app-page multi-page">
        <div className="app-seg-sticky">
          {lobbySegmentControl()}
        </div>
        {renderLobbyPanels()}
        {/* The one insert of the lobby, after everything else. */}
        <div className="multi-insert">{endInsert}</div>
      </div>
      {lobbyChatSheet}
    </>
  )

  // ── the lobby beside the side rail of a desktop (desktop rework, D3): the segments of the phone
  // in the head of the page, the segment on the left, and on the right the cards of the Arena and
  // of the Liga FdS (each opens its segment) over the 300×250. The band closes the page. The chat of
  // the friends is a button of the head that opens the drawer: nothing is fixed to the bottom of
  // the window, where the anchor ad shows. ──
  const deskEditionRooms = [
    savedRooms.length > 0 && L(
      `${fmtNum(savedRooms.length)} ${savedRooms.length === 1 ? 'sala sua' : 'salas suas'}`,
      `${fmtNum(savedRooms.length)} ${savedRooms.length === 1 ? 'room of yours' : 'rooms of yours'}`,
      `${fmtNum(savedRooms.length)} ${savedRooms.length === 1 ? 'sala tuya' : 'salas tuyas'}`,
    ),
    openRoomCount == null
      ? L('buscando salas', 'loading rooms', 'buscando salas')
      // No count of zero: an empty listing is said in words.
      : openRoomCount === 0
        ? L('nenhuma sala aberta agora', 'no room open now', 'ninguna sala abierta ahora')
        : L(
          `${fmtNum(openRoomCount)} ${openRoomCount === 1 ? 'aberta' : 'abertas'} agora`,
          `${fmtNum(openRoomCount)} open now`,
          `${fmtNum(openRoomCount)} ${openRoomCount === 1 ? 'abierta' : 'abiertas'} ahora`,
        ),
  ].filter(Boolean).join(' · ')
  const deskEditionArena = dailyWindow.open
    ? L('a Arena está aberta', 'the Arena is open', 'la Arena está abierta')
    : L(
      `a Arena abre às ${multiplayerDailyHourLabel(dailyWindow.next.startHour, 'pt')}`,
      `the Arena opens at ${multiplayerDailyHourLabel(dailyWindow.next.startHour, 'en')}`,
      `la Arena abre a las ${multiplayerDailyHourLabel(dailyWindow.next.startHour, 'es')}`,
    )

  const renderDeskArenaCard = () => (
    <section className="app-card multi-desk-card is-arena" aria-labelledby="multi-desk-arena-title">
      <p className="multi-desk-kicker">⚡ {L(`Arena do dia · #${dailyChallenge.number}`, `Daily Arena · #${dailyChallenge.number}`, `Arena del día · #${dailyChallenge.number}`)}</p>
      <h2 id="multi-desk-arena-title" className="multi-desk-card-title">{arenaStateLine}</h2>
      <p className="multi-desk-card-sub">
        {multiplayerCompetitionLabel(dailyChallenge.competition)}
        {' · '}
        {dailyStatusState === 'ready'
          ? L(`${dailyAttemptsLeft}/${dailyAttemptLimit} tentativas`, `${dailyAttemptsLeft}/${dailyAttemptLimit} attempts`, `${dailyAttemptsLeft}/${dailyAttemptLimit} intentos`)
          : L(`${dailyAttemptLimit} tentativas por dia`, `${dailyAttemptLimit} attempts per day`, `${dailyAttemptLimit} intentos al día`)}
      </p>
      <button type="button" className="app-btn is-ghost is-small is-auto" onClick={() => selectLobbyTab('arena')}>
        {L('Ver a Arena', 'See the Arena', 'Ver la Arena')}
      </button>
    </section>
  )

  const renderDeskWeekendCard = () => {
    const { event, loaded, error, open, watchCode } = weekendLeague
    const black = isWeekendBlackEdition(event)
    const multiplier = weekendEditionMultiplier(event)
    const title = !loaded
      ? L('Carregando…', 'Loading…', 'Cargando…')
      : error
        ? L('Indisponível agora', 'Unavailable now', 'No disponible ahora')
        : watchCode
          ? L('Sala em andamento', 'Room in progress', 'Sala en curso')
          : open
            ? L('Fila aberta', 'Queue open', 'Cola abierta')
            : event && nowMs < Date.parse(event.starts_at)
              ? weekendDateLabel(event.starts_at)
              : L('Fila fechada', 'Queue closed', 'Cola cerrada')
    return (
      <section className={`app-card multi-desk-card is-weekend${black ? ' is-black' : ''}`} aria-labelledby="multi-desk-weekend-title">
        <p className="multi-desk-kicker">★ {L('Liga FdS', 'Weekend League', 'Liga FdS')}{black && <> · {weekendBlackLabel()}</>}</p>
        <h2 id="multi-desk-weekend-title" className="multi-desk-card-title">{title}</h2>
        <p className="multi-desk-card-sub">{multiplier > 1
          ? L(`Pontos ${formatWeekendMultiplier(multiplier)} na edição`, `${formatWeekendMultiplier(multiplier)} points this edition`, `Puntos ${formatWeekendMultiplier(multiplier)} en la edición`)
          : L('16 técnicos · prêmio para o campeão geral', '16 managers · prize for the overall champion', '16 técnicos · premio para el campeón general')}</p>
        <button type="button" className="app-btn is-small is-auto multi-desk-weekend-cta" onClick={() => selectLobbyTab('weekend')}>
          {L('Ver a Liga', 'See the League', 'Ver la Liga')}
        </button>
      </section>
    )
  }

  const renderDeskLobby = () => (
    <>
      <div className="app-page multi-page multi-desk">
        <AppDeskHead
          title={appTabLabel('multi')}
          titleId="multi-desk-title"
          side={(
            <>
              {lobbySegmentControl('multi-desk-seg')}
              <MultiLobbyChatButton desk onOpen={() => setLobbyChatOpen(true)} />
            </>
          )}
          edition={<><span>{deskEditionRooms}</span><span>{deskEditionArena}</span></>}
        />
        <AppDeskCols className="multi-desk-cols">
          <div className="multi-desk-main">{renderLobbyPanels()}</div>
          <AppDeskAside className="multi-desk-aside" ariaLabel={L('Arena e Liga FdS', 'Arena and Weekend League', 'Arena y Liga FdS')}>
            {renderDeskArenaCard()}
            {renderDeskWeekendCard()}
            {renderLobbySideInsert('mpl-insert multi-desk-insert')}
          </AppDeskAside>
        </AppDeskCols>
        {/* The band closes the page, under both columns. */}
        <div className="multi-insert multi-desk-end">{endInsert}</div>
      </div>
      {lobbyChatSheet}
    </>
  )

  const renderLobby = () => phone ? renderPhoneLobby() : rail ? renderDeskLobby() : renderSiteLobby()

  // Opens or closes the room chat: the floating button of the page, the chat bar of a room on a
  // phone (roomChatBar), or the chat button in the head of a room in its draft beside the rail.
  const changeRoomChatOpen = (nextOpen: boolean) => {
    if (nextOpen) {
      setChatTab('room')
      markRoomChatRead()
    }
    setRoomChatOpen(nextOpen)
  }
  // The dialogs the chat opens (the player actions of "⋯", then the gift checkout) are drawn over
  // the chat sheet, and the sheet still hears the back button of Android and an Escape pressed
  // outside the two: they close what is on top first.
  const closeRoomChatSheet = () => {
    if (playerActionsTarget) setPlayerActionsSelection(null)
    else if (giftTarget) setGiftTarget(null)
    else setRoomChatOpen(false)
  }

  const roomChatDock = room && (
          <FriendsDock
            myUserKey={myUserKey}
            onOpenProfile={onOpenProfile}
            onSignIn={onSignIn}
            open={roomChatOpen}
            activeTab={chatTab}
            roomUnread={chatUnread}
            // Docked in the side column of the room it is always open: no button opens or closes it.
            onOpenChange={roomAside ? undefined : changeRoomChatOpen}
            onTabChange={(tab) => {
              setChatTab(tab)
              if (tab === 'room') markRoomChatRead()
            }}
            roomContent={(
              <>
              <div className="chat-head">
                <strong id={shell ? 'room-chat-title' : undefined}>{L('Chat da sala', 'Room chat', 'Chat de sala')}</strong>
                <div className="chat-head-actions">
                  <button
                    type="button"
                    className="chat-filter-toggle"
                    aria-pressed={chatFilterOn}
                    onClick={() => {
                      const enabled = !chatFilterOn
                      setChatFilterOn(enabled)
                      setChatFilterEnabled(enabled)
                    }}
                  >
                    {chatFilterOn
                      ? L('Filtro de palavrões: ativado', 'Profanity filter: on', 'Filtro de groserías: activado')
                      : L('Filtro de palavrões: desativado', 'Profanity filter: off', 'Filtro de groserías: desactivado')}
                  </button>
                  {!roomAside && <button type="button" className="chat-collapse" onClick={() => setRoomChatOpen(false)} aria-label={L('recolher chat', 'collapse chat', 'colapsar chat')}>–</button>}
                </div>
              </div>
              {!chatConsent ? (
                <div className="chat-consent">
                  <p>
                    {L(
                      'Respeite os outros jogadores. Ofensas podem levar a silenciamento, restrição do chat ou banimento, conforme os ',
                      'Respect other players. Abuse can lead to muting, chat restrictions or a ban, as described in the ',
                      'Respeta a los demás jugadores. Las ofensas pueden llevar a silenciamiento, restricciones del chat o baneo, según los ',
                    )}
                    <a href={L('/termos.html', '/terms.html', '/terms.html')} target="_blank" rel="noreferrer">
                      {L('Termos de Uso', 'Terms of Use', 'Términos de Uso')}
                    </a>.
                  </p>
                  <button
                    type="button"
                    className="btn green"
                    onClick={() => {
                      grantChatConsent(auth.userId)
                      setChatConsent(true)
                    }}
                  >
                    {L('Concordo', 'I agree', 'Acepto')}
                  </button>
                </div>
              ) : (
                <div className="chat-messages" ref={chatMessagesRef} onScroll={(event) => {
                  const node = event.currentTarget
                  chatFollowBottomRef.current = node.scrollHeight - node.clientHeight - node.scrollTop <= 48
                }}>
                  {chatTimeline.length === 0 ? (
                    <p>{L('Sem mensagens ainda.', 'No messages yet.', 'Sin mensajes todavía.')}</p>
                  ) : chatTimeline.map((message) => {
                    const author = chatLineAuthor(players, message)
                    const authorSeat = author.seat
                    const systemVariant = message.systemKind === 'eliminated'
                      ? 'is-elimination'
                      : message.systemKind === 'gift'
                        ? 'is-gift'
                        : 'is-disconnect'
                    const systemClass = message.system ? `is-system ${systemVariant}` : ''
                    const ownLine = !message.system && ownChatLine(author)
                    // The actions of a line are those of its author's seat. An author who holds no seat
                    // can still be muted, and the line reported; an answer that names no author
                    // gives nobody to act on then.
                    const canOpenAuthorActions = !message.system && !ownLine && (authorSeat ? !authorSeat.is_cpu : author.known)
                    const authorName = chatLineName(message, author)
                    // The sheet is named after its target: the seat, or the author as the message stored it.
                    const actionsName = authorSeat?.display_name ?? authorName
                    return (
                      <div key={message.id} className={`chat-line ${systemClass} ${chatCanWrite && ownLine ? 'is-me' : ''}`}>
                        <div className="chat-line-head">
                          <strong>
                            {message.system
                              ? message.display_name
                              : <ChatAuthorLabel message={message} player={authorSeat ?? undefined}>
                                  {profileNameContent(authorName, author.userKey, onOpenProfile)}
                                </ChatAuthorLabel>}
                          </strong>
                          {canOpenAuthorActions && (
                            <button
                              type="button"
                              className="chat-player-actions"
                              onClick={() => {
                                setPlayerActionsSelection({
                                  roomId: room.id,
                                  playerId: authorSeat?.id ?? null,
                                  userKey: authorSeat?.user_key ?? null,
                                  author: authorSeat ? null : chatAuthorWithoutSeat(message, author.userKey),
                                  reportMessage: {
                                    id: message.id,
                                    bodyPreview: chatReportPreview(chatFilterOn ? maskProfanity(message.body) : message.body),
                                  },
                                })
                              }}
                              aria-label={L(`Ações para ${actionsName}`, `Actions for ${actionsName}`, `Acciones para ${actionsName}`)}
                            >
                              ⋯
                            </button>
                          )}
                        </div>
                        <span>{chatFilterOn ? maskProfanity(message.body) : message.body}</span>
                      </div>
                    )
                  })}
                </div>
              )}
              {chatCanWrite ? (
                <form className="chat-form" onSubmit={sendChatMessage}>
                  <input
                    value={chatText}
                    maxLength={180}
                    disabled={!chatConsent}
                    aria-invalid={chatWarning ? true : undefined}
                    onChange={(e) => {
                      setChatText(e.target.value)
                      if (chatWarning) setChatWarning('')
                    }}
                    placeholder={L('Mandar mensagem...', 'Send a message...', 'Enviar mensaje...')}
                  />
                  <button type="submit" className="btn mini green" disabled={!chatConsent || !chatText.trim() || chatSending}>
                    {chatSending ? L('Enviando', 'Sending', 'Enviando') : L('Enviar', 'Send', 'Enviar')}
                  </button>
                </form>
              ) : (
                <p className="chat-readonly-note">{L('Chat somente leitura enquanto você assiste.', 'Chat is read-only while you watch.', 'Chat solo lectura mientras miras.')}</p>
              )}
              {chatWarning && <p className="chat-warning" role="alert">{chatWarning}</p>}
              </>
            )}
          />
      )

  // The same chat in its containers: the floating panel of the page, or a sheet in the app shell.
  // Beside the rail it is docked in the side column of the room (roomSideColumn), and no sheet holds it.
  const roomChatPanel = room && !roomAside && (shell
    ? (
        <OverlaySheet open={roomChatOpen} onClose={closeRoomChatSheet} desktop="drawer" labelledBy="room-chat-title" className="room-chat-sheet">
          {roomChatDock}
        </OverlaySheet>
      )
    : (
        <aside className={`multiplayer-chat ${roomChatOpen ? 'is-open' : ''}`}>
          {roomChatDock}
        </aside>
      ))

  // The chat of a room on a phone: a bar on the bottom edge of the room in every state of it (the
  // wait, the draft, a round, the end, watching), where the tab bar is on the other screens. It
  // shows the last line the chat shows, once the player agreed to its rules, and counts the unread
  // ones. A tap opens the chat sheet. Beside the rail the chat is docked or a drawer, and the page
  // outside the shell has its floating button.
  const lastChatLine = chatConsent ? chatTimeline[chatTimeline.length - 1] : undefined
  const roomChatBar = room && phone && (
    <MultiplayerRoomChatBar
      last={lastChatLine
        ? { author: chatLineName(lastChatLine), body: chatFilterOn ? maskProfanity(lastChatLine.body) : lastChatLine.body }
        : null}
      unread={chatUnread}
      onOpen={() => changeRoomChatOpen(true)}
    />
  )

  const roomPlayers = room && (
    <section className="paper-panel player-list-panel">
      <div className="panel-title-row">
        <h2>{L('Na sala', 'In the room', 'En la sala')} · {progress.active} {L('humanos', 'humans', 'humanos')}</h2>
        <button className="btn mini ghost" onClick={() => setPlayersOpen((open) => !open)}>
          {playersOpen
            ? L('Ocultar', 'Hide', 'Ocultar')
            : L(`Mostrar ${progress.active + cpuCount}`, `Show ${progress.active + cpuCount}`, `Mostrar ${progress.active + cpuCount}`)}
        </button>
      </div>
      {playersOpen && (
        <div className="player-grid">
          {Array.from({ length: room.capacity }, (_, i) => {
            const p = players.find((pl) => pl.slot_number === i + 1 && pl.draft_status !== 'left')
            if (room.status === 'lobby' && !p) return null
            const idle = p?.presence_idle === true
            const online = p ? idle || nowMs === 0 || isPlayerOnline(p) : false
            const canOpenActions = !!p && !p.is_cpu && p.id !== me?.id
            const frameKey = p ? multiplayerPlayerFrameKey(p) : null
            // A patron frame paints its own border, so it never takes the plain medal treatment.
            const hasMedalFrame = frameKey !== null
              && frameKey !== MULTIPLAYER_MEMBER_FRAME_KEY
              && !isMultiplayerPatronFrameKey(frameKey)
            const seatReady = p && (showRoomMagazine ? liveComplete && liveReadyIds.includes(p.id) : p.draft_status === 'confirmed')
            const seatClassName = `player-seat ${p ? p.draft_status : 'empty'} ${idle ? 'is-idle' : p && !online ? 'is-offline' : ''} ${p?.id === me?.id ? 'is-me' : ''} ${p?.is_member ? 'is-member' : ''} ${seatReady ? 'is-ready' : ''} ${playerFrameClasses(frameKey, { isMember: p?.is_member, isPatron: p?.is_patron })} ${hasMedalFrame ? 'has-equipped-medal-frame' : ''} ${canOpenActions ? 'is-actionable' : ''}`
            const openPlayerActions = () => {
              if (!p) return
              setPlayerActionsSelection({ roomId: room.id, playerId: p.id, userKey: p.user_key, author: null, reportMessage: null })
            }
            const seatContent = (
              <>
                {p?.club_identity ? <ClubCrest identity={p.club_identity} name={p.display_name}/> : <span className="seat-num" aria-hidden="true">{p ? p.display_name.slice(0, 1).toUpperCase() : i + 1}</span>}
                {frameKey && <PlayerFrameIcon frameKey={frameKey} variant="seat" medalKey={p?.equipped_medal_key} />}
                <strong className="seat-player-name">
                  {p?.club_identity?.clubName && <span className="seat-club-primary" lang="pt-BR">{p.club_identity.clubName}</span>}
                  <span className={p?.club_identity?.clubName ? 'seat-owner-name' : undefined}>
                    {p ? seatNameLabel(p, p.id === hostPlayer?.id) : L('vaga aberta', 'open seat', 'vacante')}
                  </span>
                </strong>
                {p?.club_identity && <small className="club-seat-name"><span className="club-player-title">{clubTitle(p.club_identity.title)}</span></small>}
                <ClubMedal medalKey={p?.club_identity?.featuredMedalKey}/><small className="seat-status">{p ? (p.is_cpu ? 'CPU' : idle ? L('ausente', 'away', 'ausente') : !online ? L('reconectando...', 'reconnecting...', 'reconectando...') : showRoomMagazine ? room.status === 'finished' ? L('campanha encerrada', 'campaign over', 'campaña terminada') : liveComplete && liveReadyIds.includes(p.id) ? L('✓ pronto', '✓ ready', '✓ listo') : L('aguardando', 'waiting', 'esperando') : p.draft_status === 'confirmed' ? L('confirmado', 'confirmed', 'confirmado') : `${p.picks_count}/11`) : '-'}</small>
                {p?.id === me?.id && room.status === 'lobby' && onMedals && (
                  <button type="button" className="player-seat-frame-change" onClick={onMedals}>
                    {L('Trocar moldura', 'Change frame', 'Cambiar marco')}
                  </button>
                )}
              </>
            )
            return canOpenActions ? (
              <button
                key={i}
                type="button"
                className={seatClassName}
                onClick={openPlayerActions}
                aria-label={L(`Ações para ${p.display_name}`, `Actions for ${p.display_name}`, `Acciones para ${p.display_name}`)}
              >
                {seatContent}
              </button>
            ) : <div key={i} className={seatClassName}>{seatContent}</div>
          })}
        </div>
      )}
      {room.status === 'lobby' && <p className="room-capacity-note">{L(`${progress.active}/${liveDraftHumanCap(room, room.capacity)} humanos · ${Math.max(0, room.capacity - progress.active)} vagas para CPU ao iniciar`, `${progress.active}/${liveDraftHumanCap(room, room.capacity)} humans · ${Math.max(0, room.capacity - progress.active)} CPU seats at start`, `${progress.active}/${liveDraftHumanCap(room, room.capacity)} humanos · ${Math.max(0, room.capacity - progress.active)} plazas CPU al iniciar`)}</p>}
    </section>
  )

  // ── the parts of the room that the page and the app shell both show, each in its own place ──

  const roomHeading = room?.status === 'lobby' ? L('Sala de espera', 'Waiting room', 'Sala de espera') : L('Multiplayer ao vivo', 'Live Multiplayer', 'Multijugador en vivo')
  const roomLeaveButton = (
            <button className="btn mini ghost" onClick={requestLeaveLocalRoom}>
              {isSpectating
                ? L('Sair da transmissão', 'Leave broadcast', 'Salir de transmisión')
                : L('Sair da sala', 'Leave room', 'Salir de sala')}
            </button>
  )
  const roomBetaNote = (
          <p className="multiplayer-beta-note">
            <strong>BETA</strong> · {L('O modo está sendo desenvolvido ao vivo, com feedback dos usuários. Instabilidades são esperadas. Achou bug?', 'This mode is being developed live with user feedback. Instability is expected. Found a bug?', 'Este modo se está desarrollando en vivo con feedback de usuarios. Es normal que haya inestabilidades. ¿Encontraste un bug?')}{' '}
            <a href="mailto:pedro@38zero.com.br?subject=Bug%20multiplayer%2038-0">pedro@38zero.com.br</a>
          </p>
  )
  const closeLeaveChoice = () => { if (!busy) setLeaveChoiceOpen(false) }
  const leaveChoice = (
    <>
          <h4 id={shell ? 'room-leave-title' : undefined}>{L('Sair da sala', 'Leave the room', 'Salir de la sala')}</h4>
          <p>{L(
            'Se você abandonar, seu time continua na disputa controlado pela CPU e a vaga é liberada pra você jogar em outra sala. Se só sair, sua vaga fica guardada pra voltar.',
            'If you abandon, your team keeps playing under CPU control and your slot is freed so you can play in another room. If you just leave, your seat is kept for you to come back.',
            'Si abandonas, tu equipo sigue jugando controlado por la CPU y tu plaza queda libre para jugar en otra sala. Si solo sales, tu asiento queda guardado para volver.',
          )}</p>
          <div className="slots">
            <button type="button" className="btn red" disabled={busy} onClick={() => void abandonCurrentRoom()}>
              {L('Abandonar de vez', 'Abandon for good', 'Abandonar del todo')}
            </button>
            <button type="button" className="btn" disabled={busy} onClick={leaveLocalRoom}>
              {L('Só sair (guardar vaga)', 'Just leave (keep my seat)', 'Solo salir (guardar asiento)')}
            </button>
            <button type="button" className="btn ghost" disabled={busy} onClick={() => setLeaveChoiceOpen(false)}>
              {L('Cancelar', 'Cancel', 'Cancelar')}
            </button>
          </div>
    </>
  )

  // The table, the next round and the bracket of a room from its first round on: the panel
  // "Tabela e confrontos" of the site, the segment "Tabela" of the app shell, and the block under
  // the matches in its first segment.
  const roomTableAside = room && (
    <aside className="multiplayer-live-side multiplayer-room-side">
      {showLiveTables && revealedLiveState && renderMultiplayerTables(revealedLiveState, players, me?.id, room.competition, room.engine_version, liveSideClock, selectedGroupId, setSelectedGroupId, roomRotationFormat)}
      {renderMultiplayerNextRoundPanel(
        room,
        nextOpponent,
        nextRoundFixtures,
        me?.id,
        selectChampionshipRoster,
        localizedNextRoundLabel,
        roundStartMsLeft,
        liveReadyMsLeft,
        liveComplete,
        isSpectating,
        headToHeadOpponentKey,
        (opponentKey) => setHeadToHeadSelection((current) => ({ roomId: room.id, opponentKey: current?.roomId === room.id && current.opponentKey === opponentKey ? null : opponentKey })),
      )}
      {showLiveBracket && revealedLiveState && renderMultiplayerBracket(revealedLiveState, me?.id, liveSideClock, memberPlayerIds, adminPlayerIds, patronPlayerIds, room.competition, roomRotationFormat)}
    </aside>
  )

  const roomRail = room && (
              <MultiplayerRoundRail roomId={room.id} playerId={me?.id} liveState={liveState} current={Math.max(1, room.current_round)}
                total={railRoundCount} nextLabel={nextRoundLabel} formatLabel={(label) => multiplayerRailLabel(label, room.competition)}
                complete={liveComplete && room.current_round > 0} nextOpponent={nextOpponent?.display_name} />
  )
  const rosterPanel = room && renderRosterPanel(rosterPlayers, selectedRosterPlayer, me?.id, setSelectedRosterPlayerId, multiplayerRosterRevealReady(room.status), room.settings?.encyclopedia === true)

  // The settings of the room: the pace and the sound of the broadcast, and the two automatic
  // toggles. The page shows each one beside the action it changes; the app shell in one sheet.
  const speedChips = ([
                        ['normal', L('📻 normal', '📻 normal', '📻 normal')],
                        ['fast', L('⚡ rápido', '⚡ fast', '⚡ rápido')],
                      ] as [MultiplayerLiveSpeed, string][]).map(([value, label]) => (
                        <button key={value} className={`chip ${liveSpeed === value ? 'active' : ''}`} onClick={() => chooseLiveSpeed(value)}>
                          {label}
                        </button>
                      ))
  const soundChip = (
                      <button
                        className="chip"
                        title={soundOn ? L('Silenciar a transmissão', 'Mute the broadcast', 'Silenciar la transmisión') : L('Ligar o som', 'Turn sound on', 'Activar el sonido')}
                        onClick={() => setSoundOn(toggleSound())}
                      >
                        {soundOn ? '🔊' : '🔇'}
                      </button>
  )
  const autoStartToggle = (
                    <button
                      type="button"
                      className="chat-filter-toggle multiplayer-auto-ready-toggle"
                      aria-pressed={autoStart}
                      onClick={toggleAutoStart}
                    >
                      {autoStartLabel}
                    </button>
  )
  const autoReadyToggle = (
                        <button
                          type="button"
                          className="chat-filter-toggle multiplayer-auto-ready-toggle"
                          aria-pressed={autoReady}
                          onClick={() => {
                            const enabled = !autoReady
                            setAutoReadyEnabled(enabled)
                            setAutoReady(auth.userId, enabled)
                          }}
                        >
                          {autoReady
                            ? L('Pronto automatico: ligado', 'Auto-ready: on', 'Listo automatico: activado')
                            : L('Pronto automatico: desligado', 'Auto-ready: off', 'Listo automatico: desactivado')}
                        </button>
  )
  const startRoundButton = (
                <button className="btn green" disabled={busy || !canStartLiveRound} onClick={() => void startLiveRound()}>
                  {canStartLiveRound
                    ? `${L('Iniciar', 'Start', 'Iniciar')} ${localizedNextRoundLabel}`
                    : L('Sem próxima rodada', 'No next round', 'Sin próxima jornada')} →
                </button>
  )

  // ── the app shell ──

  // The one action the room gives the player now, fixed to the bottom edge. It is drawn in a node
  // outside the segments of the room, so it stays on screen in every one of them.
  const roomActionBar = (note: ReactNode, action: ReactNode) => roomBarSlot && createPortal(
    <AppBottomBar className="room-bottombar" ariaLabel={L('Próxima ação', 'Next action', 'Próxima acción')}>
      {note && <span className="room-bottombar-note">{note}</span>}
      {action}
    </AppBottomBar>,
    roomBarSlot,
  )
  // The waiting room has a bar for who can act in it: the host starts, a guest calls more players.
  // A queue room starts by itself, and a spectator only watches.
  const lobbyActionBar = !!room && room.status === 'lobby' && !isSpectating && !multiplayerQueueRoom(room)
  // Over its button: how many players the room still waits for, or the time left of the wait.
  const lobbyBarNote = room?.status !== 'lobby'
    ? null
    : !enoughHumansToStart
      ? lobbyWaitingHint(onlineHumanCount, roomMinimumHumans)
      : lobbyMsLeft != null ? `⏱ ${formatClock(lobbyMsLeft)}` : null
  const roomSegmentLabel = (segment: RoomSegment): string => {
    switch (segment) {
      case 'room':
        return room?.status === 'lobby'
          ? L('Sala', 'Room', 'Sala')
          : room?.status === 'drafting' ? L('Draft', 'Draft', 'Draft') : L('Jogo', 'Match', 'Partido')
      case 'table': return L('Tabela', 'Table', 'Tabla')
      case 'roster': return L('Elencos', 'Squads', 'Plantillas')
      case 'ranking': return L('Gols', 'Goals', 'Goles')
    }
  }
  const roomKicker = room && (
    <>
                {roomDailyChallenge
                  ? L(`⚡ Arena do Dia #${roomDailyChallenge.number}`, `⚡ Arena of the Day #${roomDailyChallenge.number}`, `⚡ Arena del Día #${roomDailyChallenge.number}`)
                  : isQuickPlayRoom(room)
                    ? L('⚡ Jogar agora · fila única', '⚡ Play now · one queue', '⚡ Jugar ahora · fila única')
                  : room.visibility === 'public' ? L('sala pública', 'public room', 'sala pública') : L('sala privada', 'private room', 'sala privada')}
                {isSpectating && <span className="spectator-badge">{L('assistindo', 'watching', 'mirando')}</span>}
    </>
  )
  const roomTitle = room && (
    <>
                {multiplayerCompetitionLabel(room.competition)}
                {room.settings?.stars && <span className="star-room-badge"> ⭐ {L('Estrelas', 'Stars', 'Estrellas')}</span>}
                {room.settings?.encyclopedia && <span className="encyclopedia-room-badge"> 📚 {L('Enciclopédia', 'Encyclopedia', 'Enciclopedia')}</span>}
    </>
  )
  // What the room is: its state, its seats, its rules and its host.
  const roomFacts = room && (
    <>
              <p className="muted">
                {isSpectating
                  ? `${statusLabel(room.status, liveDraftRoom)} · ${L('assistindo sem ocupar vaga', 'watching without taking a seat', 'mirando sin ocupar cupo')} · ${progress.active} ${L('humanos', 'humans', 'humanos')} · ${cpuCount} CPU · ${progress.confirmed}/${progress.active || 1} ${L('confirmados', 'confirmed', 'confirmados')}`
                  : `${statusLabel(room.status, liveDraftRoom)} · ${L('seu esquema', 'your formation', 'tu formación')} ${multiplayerPlayerFormationId(me, room)} · ${progress.active} ${L('humanos', 'humans', 'humanos')} · ${cpuCount} CPU · ${progress.confirmed}/${progress.active || 1} ${L('confirmados', 'confirmed', 'confirmados')}`}
              </p>
              <p className="room-specs"><span>{room.capacity} {L('vagas', 'seats', 'plazas')}</span>{roomRotation && <span>{weekendRotationLabel(roomRotation)}</span>}<span>{L('Narração ao vivo', 'Live commentary', 'Narración en vivo')}</span></p>
              {roomRotation && <p className="muted room-rotation-rules">{weekendFormatRules(roomRotation.format)}</p>}
              {!multiplayerQueueRoom(room) && <p className="muted room-owner">
                {L('Host da sala', 'Room host', 'Host de la sala')}: <strong>{hostPlayer ? teamNameLabel(hostPlayer.display_name, hostPlayer.is_member, hostPlayer.is_admin, hostPlayer.is_patron) : L('transferindo...', 'transferring...', 'transfiriendo...')}</strong>
              </p>}
              {roomDailyChallenge && !isSpectating && (
                <p className="multiplayer-daily-room-note">
                  {room.status === 'lobby'
                    ? L('Sua tentativa só será usada quando o draft começar.', 'Your attempt will only be used when the draft starts.', 'Tu intento solo se usará cuando empiece el draft.')
                    : room.status === 'finished'
                      ? L('Resultado enviado. A melhor tentativa de hoje soma no ranking da quinzena.', 'Result sent. Today’s best attempt adds to the fortnight leaderboard.', 'Resultado enviado. El mejor intento de hoy suma en el ranking quincenal.')
                      : L(`Tentativa da Arena em jogo · ${dailyStatus.attemptsUsed}/${dailyAttemptLimit} usadas`, `Arena attempt in play · ${dailyStatus.attemptsUsed}/${dailyAttemptLimit} used`, `Intento de Arena en juego · ${dailyStatus.attemptsUsed}/${dailyAttemptLimit} usados`)}
                </p>
              )}
    </>
  )
  const lobbyWaitingChip = room?.status === 'lobby' && !enoughHumansToStart && (
                  <span className="ready-timer waiting">👥 {onlineHumanCount}/{roomMinimumHumans}</span>
  )
  const lobbyTimerChip = room?.status === 'lobby' && enoughHumansToStart && lobbyMsLeft != null && (
                  <span className="ready-timer">⏱ {formatClock(lobbyMsLeft)}</span>
  )
  const lobbyStartHint = room?.status === 'lobby' && !enoughHumansToStart && (
                  <small className="room-start-hint">
                    {lobbyWaitingHint(onlineHumanCount, roomMinimumHumans)}
                  </small>
  )
  const startDraftLabel = busy ? L('Preenchendo...', 'Filling...', 'Rellenando...') : L('Preencher CPU e iniciar', 'Fill CPU and start', 'Rellenar CPU e iniciar')
  // When the tournament starts, and what happens to the open seats.
  const lobbyStartNote = lobbyMsLeft != null
    ? L(`Com pelo menos ${roomMinimumHumans} jogadores online, o campeonato começa em até ${formatClock(lobbyMsLeft)}. Vagas abertas viram CPU automaticamente.`, `With at least ${roomMinimumHumans} players online, the tournament starts within ${formatClock(lobbyMsLeft)}. Open seats become CPU automatically.`, `Con al menos ${roomMinimumHumans} jugadores online, el torneo empieza en un máximo de ${formatClock(lobbyMsLeft)}. Los cupos libres se vuelven CPU automáticamente.`)
    : L('Vagas abertas viram CPU quando o campeonato começar.', 'Open seats become CPU when the tournament starts.', 'Los cupos libres se vuelven CPU cuando empiece el torneo.')
  // The action of the waiting room in the app shell (roomActionBar): the host starts the draft, and
  // a guest has one thing to do while the room waits, which is to call more players.
  const lobbyShellAction = !!room && room.status === 'lobby' && !isSpectating && (isHost
    ? roomActionBar(lobbyBarNote, (
        <button className="btn green" disabled={busy || !enoughHumansToStart} onClick={() => void startRoomDraft()}>
          {startDraftLabel}
        </button>
      ))
    : lobbyActionBar && roomActionBar(lobbyBarNote, (
        <button className="btn" onClick={() => void shareRoomInvite()}>
          {L('Convidar amigos', 'Invite friends', 'Invitar amigos')}
        </button>
      )))
  // The ad of the waiting room: after the seats on the page; beside the rail it is a block of the
  // two columns, which places it (under the seats, or under both columns in a narrow window).
  // A unit of the waiting room that mounted it: none after the window crossed 640px or 1024px.
  const lobbyInsert = room?.status === 'lobby' && !isSpectating && waitingRoomUnits && (
            <PaperInsert
              slot={AD_SLOTS.multiplayerLobby}
              format="horizontal"
              className="ad-multiplayer-lobby"
            />
  )
  const headlinePaper = room && headlineOutcome && (
    <>
                    <div className="mini-header">
                      <span>38-0 · {L('edição multiplayer', 'multiplayer edition', 'edición multijugador')}</span>
                      <button className="close-paper" onClick={() => setHeadlineOpen(false)}>
                        ✕ {L('voltar à sala', 'back to room', 'volver a sala')}
                      </button>
                    </div>
                    <div style={{ marginTop: 16 }} className="perfect-stamp">{headlineOutcome.card.stamp}</div>
                    <p className="campaign-team">{headlineOutcome.card.team}</p>
                    <h1 id={shell ? 'room-headline-title' : undefined} className={`final-headline ${headlineOutcome.card.tone}`}>{headlineOutcome.headline}</h1>
                    {headlineOutcome.championIsMember && (
                      <div className="member-victory-flourish">
                        <span aria-hidden="true">👑</span>
                        <strong>{L('campeão membro', 'member champion', 'campeón miembro')}</strong>
                      </div>
                    )}
                    <p className="subtitle">{headlineOutcome.summary}</p>
                    {rankingPointsNotice && <p className="multiplayer-ranking-points-notice">🏅 {rankingPointsNotice}</p>}
                    <div className="daily-result">
                      <div className="dr-head">
                        <span className="dr-id">{headlineOutcome.card.comp}</span>
                        <span className="dr-club">{finalHeadlineTeamLabel(headlineOutcome.card.team, me?.is_member, me?.is_admin, me?.is_patron)}</span>
                      </div>
                      {(room.settings?.stars || room.settings?.encyclopedia) && (
                        <div className="multiplayer-final-mode-badges">
                          {room.settings?.stars && <span className="star-room-badge">⭐ {L('Estrelas', 'Stars', 'Estrellas')}</span>}
                          {room.settings?.encyclopedia && <span className="encyclopedia-room-badge">📚 {L('Enciclopédia', 'Encyclopedia', 'Enciclopedia')}</span>}
                        </div>
                      )}
                      <div className="dr-stats">
                        <div className="dr-stat">
                          <span className="dr-v">{headlineOutcome.card.rec}</span>
                          <span className="dr-k">{L('V-E-D', 'W-D-L', 'G-E-P')}</span>
                        </div>
                        <div className="dr-stat">
                          <span className="dr-v">{headlineOutcome.card.pts}</span>
                          <span className="dr-k">{L('Pontos', 'Points', 'Puntos')}</span>
                        </div>
                        <div className="dr-stat">
                          <span className="dr-v">{headlineOutcome.card.gd}</span>
                          <span className="dr-k">{L('Saldo', 'Goal diff.', 'Diferencia')}</span>
                        </div>
                        <div className="dr-stat">
                          <span className="dr-v">{headlineOutcome.card.resultIcon}</span>
                          <span className="dr-k">{headlineOutcome.card.resultLabel}</span>
                        </div>
                      </div>
                      {headlineOutcome.card.note && <div className="dr-verdict">{headlineOutcome.card.note}</div>}
                      {headlineOutcome.card.highlight && (
                        <div className="dr-standout">
                          ⭐ {L('Destaque', 'Standout', 'Figura')}: <strong>{headlineOutcome.card.highlight.name}</strong> ({headlineOutcome.card.highlight.detail})
                        </div>
                      )}
                    </div>
                    <div className="final-actions">
                      <button className="btn green" onClick={() => void shareMultiplayerHeadline()}>
                        {L('Compartilhar manchete', 'Share headline', 'Compartir titular')} →
                      </button>
                      <button className="btn" onClick={() => void saveMultiplayerHeadline()} disabled={headlineCardOnDemand.waiting} aria-busy={headlineCardOnDemand.waiting || undefined}>
                        {headlineCardOnDemand.waiting
                          ? headlineCardWaitingLabel()
                          : L('Salvar imagem', 'Save image', 'Guardar imagen')}
                      </button>
                      <HdCardPerk onUpsell={onUpsell} />
                      {headlineCardFailedAction ? (
                        <HeadlineCardFailed onRetry={() => void (
                          headlineCardFailedAction === 'save' ? saveMultiplayerHeadline()
                            : headlineCardFailedAction === 'share' ? shareMultiplayerHeadline()
                              : shareMultiplayerTo(headlineCardFailedAction)
                        )} />
                      ) : headlineSharedKey === headlineOutcome.key && <small className="copied-note">{L('Manchete pronta.', 'Headline ready.', 'Titular listo.')}</small>}
                      <div className="share-socials">
                        <span className="share-socials-label">{L('Compartilhar', 'Share', 'Compartir')}</span>
                        {nativeApp ? (
                          <button className="btn social-btn" onClick={() => void shareMultiplayerTo('native')}>
                            {L('Compartilhar no app', 'Share from app', 'Compartir desde la app')}
                          </button>
                        ) : (
                          <>
                            <button className="btn social-btn social-wa" onClick={() => void shareMultiplayerTo('wa')} title="WhatsApp" aria-label="WhatsApp">WhatsApp</button>
                            <button className="btn social-btn social-x" onClick={() => void shareMultiplayerTo('x')} title="X (Twitter)" aria-label="X">
                              <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true" style={{ verticalAlign: 'middle' }}>
                                <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" />
                              </svg>
                            </button>
                            <button className="btn social-btn social-ig" onClick={() => void shareMultiplayerTo('ig')} title="Instagram" aria-label="Instagram">Instagram</button>
                            <button className="btn social-btn social-fb" onClick={() => void shareMultiplayerTo('fb')} title="Facebook" aria-label="Facebook">Facebook</button>
                          </>
                        )}
                      </div>
                    </div>
                    {!auth.paid && onUpsell && !nativeBillingUnavailable && ['PERFEITO', 'CAMPEÃO INVICTO', 'CAMPEÃO'].includes(headlineOutcome.outcome) && (
                      <CampaignMembershipOffer {...titleWinOfferCopy()} onClick={() => onUpsell('title_win')} />
                    )}
                    <details className="campaign-squad">
                      <summary>{L('O time da campanha', 'The campaign squad', 'El equipo de la campaña')}</summary>
                      <div className="final-xi">
                        {headlineOutcome.card.xi.map((player, index) => (
                          <div key={`${player.name}-${index}`} className="player-line">
                            <span>
                              <strong>{player.name}</strong> <span className="from">{player.meta}</span>
                            </span>
                            <span className="mono">{player.ovr}</span>
                          </div>
                        ))}
                      </div>
                    </details>
    </>
  )
  // The notices above the room: who only watches, a cup entry still to come, the headline.
  const roomNotices = room && (
    <>
          {isSpectating && (
            <section className="paper-panel spectator-panel">
              <div>
                <p className="kicker">{L('assistindo', 'watching', 'mirando')}</p>
                <h2>{L('Transmissão da sala', 'Room broadcast', 'Transmisión de sala')}</h2>
                <p>{L('Você está vendo a sala sem ocupar vaga. O chat fica somente leitura.', 'You are watching without taking a seat. Chat is read-only.', 'Estás mirando sin ocupar cupo. El chat queda solo lectura.')}</p>
              </div>
            </section>
          )}

          {pendingCupEntry && (
            <section className="paper-panel multiplayer-headline-panel">
              <p className="kicker">{L('manchete', 'headline', 'titular')}</p>
              <h2>{L(`Você entra na ${pendingCupEntry}`, `You enter in round ${pendingCupEntry[0]}`, `Entras en la fase ${pendingCupEntry[0]}`)}</h2>
              <p>{L('Seu time aguarda a estreia. Acompanhe os jogos enquanto isso.', 'Your team is waiting for its first match. Watch the games in the meantime.', 'Tu equipo espera su debut. Mientras tanto, sigue los partidos.')}</p>
            </section>
          )}

          {headlineReady && headlineOutcome && (
            <section className="paper-panel multiplayer-headline-panel">
              <div className="panel-title-row">
                <div>
                  <p className="kicker">{L('manchete', 'headline', 'titular')}</p>
                  <h2>{headlineOutcome.headline}</h2>
                  {headlineOutcome.championIsMember && (
                    <span className="member-victory-chip">👑 {L('campeão membro', 'member champion', 'campeón miembro')}</span>
                  )}
                </div>
                <button className="btn mini green" onClick={() => setHeadlineOpen((open) => !open)}>
                  {headlineOpen ? L('Fechar manchete', 'Close headline', 'Cerrar titular') : L('Abrir manchete', 'Open headline', 'Abrir titular')}
                </button>
              </div>
              <p>{headlineOutcome.summary}</p>
              {rankingPointsNotice && <p className="multiplayer-ranking-points-notice">🏅 {rankingPointsNotice}</p>}
              {headlineOpen && (shell
                ? (
                    <OverlaySheet open onClose={() => setHeadlineOpen(false)} desktop="modal" labelledBy="room-headline-title" mobileTop={0} className="room-sheet room-headline-sheet">
                      <div className="final-paper campaign-edition multiplayer-final-paper">{headlinePaper}</div>
                    </OverlaySheet>
                  )
                : (
                    <DialogOverlay
                      panelClassName="final-paper campaign-edition multiplayer-final-paper"
                      ariaLabel={L('Manchete multiplayer', 'Multiplayer headline', 'Titular multijugador')}
                      onClose={() => setHeadlineOpen(false)}
                    >
                      {headlinePaper}
                    </DialogOverlay>
                  ))}
            </section>
          )}
          <RoomAchievementNotice
            roomId={room.id}
            // Do not attribute the old seat to the new account before the identity effect clears it.
            userId={auth.isRegistered && roomAuthUserId === auth.userId ? auth.userId : null}
            finished={room.status === 'finished'}
            revealed={!liveState || liveComplete}
            seated={!!session && !!me && !isSpectating && !me.is_cpu}
            visible={(!shell || roomSegment === 'room') && !headlineOpen}
            onPassport={onPassport}
          />
    </>
  )
  // The waiting room, then the draft.
  const roomStage = room && (
    <>
          {room.status === 'lobby' && (
            <div className="room-waiting-layout">
              <div className="room-waiting-main">
              {roomPlayers}

          {/* Beside the rail the side column of the room says this under the action (roomSideColumn). */}
          {room.status === 'lobby' && !isSpectating && !rail && (
            <section className="paper-panel room-start-panel">
              <h2>{multiplayerQueueRoom(room) ? L('Sua vaga está garantida', 'Your seat is reserved', 'Tu plaza está reservada') : isHost ? L('Você é o dono da sala', 'You host this room', 'Eres el anfitrión') : L('Convide quem quiser', 'Invite whoever you want', 'Invita a quien quieras')}</h2>
              {isHost && !shell && (
                    <button className="btn mini green" disabled={busy || !enoughHumansToStart} onClick={() => void startRoomDraft()}>
                      {startDraftLabel}
                    </button>
              )}
              {shell && lobbyShellAction}

              <p>{lobbyStartNote}
              </p>
            </section>
          )}
          {rail && lobbyShellAction}

              </div>
              {roomChatPanel}
            </div>
          )}

          {!rail && lobbyInsert}

          {catalogBlocked && (
            <p className="paper-panel draft-callout" role="alert">{multiplayerErrorText(MULTIPLAYER_CATALOG_UNAVAILABLE)}</p>
          )}

          {room.status === 'drafting' && liveDraftRoom && (
            <LiveDraft
              code={room.code}
              playerId={!isSpectating && me ? session?.playerId : null}
              playerToken={!isSpectating && me ? session?.playerToken : null}
              onRoomChanged={refreshRoomConnection}
            />
          )}

          {room.status === 'drafting' && !liveDraftRoom && me && me.draft_status !== 'confirmed' && draft && (
            <section className="multiplayer-draft">
              <div className="paper-panel draft-callout">
                <div className="panel-title-row">
                  <h2>{L('Seu draft da sala', 'Your room draft', 'Tu draft de sala')}</h2>
                  {draftMsLeft != null && (
                    <span className="draft-timer">⏱ {formatClock(draftMsLeft)}</span>
                  )}
                </div>
                <p>{L('Monte seu XI. Ao escolher o 11º jogador, o draft confirma sozinho.', 'Build your XI. Once you pick the 11th player, the draft confirms itself.', 'Arma tu XI. Al elegir el jugador 11, el draft se confirma solo.')}</p>
                <p className="muted">{L('Se o tempo acabar antes da confirmação, você sai da sala e uma CPU assume a vaga.', 'If time runs out before you confirm, you leave the room and a CPU takes the seat.', 'Si se acaba el tiempo antes de confirmar, sales de la sala y una CPU ocupa el cupo.')}</p>
              </div>
              <Draft
                draft={draft}
                teamName={me.display_name}
                encyclopedia={room.settings?.encyclopedia === true}
                onChange={syncDraftProgress}
                onDone={(completed) => void confirmDraft(completed)}
                onTraceReroll={() => draftSyncRef.current?.record(['r'])}
                onTracePick={(playerIndex, slotIndex) => draftSyncRef.current?.record(['p', playerIndex, slotIndex])}
                // The server replays this seat's draft, moves included: each one is an op of the
                // trace. Offered while the server says it knows the op; with no room left in the
                // trace the draft refuses the move and says why.
                allowSwap={serverReplaysDraftTraceSwap()}
                swapLimitReached={draftSwapsLeft <= 0}
                onTraceSwap={(fromSlot, toSlot) => {
                  draftSyncRef.current?.record(['s', fromSlot, toSlot])
                  setDraftSwapsLeft((left) => Math.max(0, left - 1))
                }}
                onUpsell={onUpsell ?? onSignIn}
                clock={draftMsLeft != null ? formatClock(draftMsLeft) : null}
                sideHost={roomDraftSide ? roomDraftSideHost : undefined}
                adUnits={roomDraftUnits}
                onSuggestPlayerOverall={(player: Player, squad: Squad) => {
                  if (!auth.paid || !auth.userId) {
                    trackEvent('membership_cta_clicked', { surface: 'multiplayer_rating_suggestion' })
                    if (onUpsell) onUpsell('multiplayer_rating_suggestion')
                    else onSignIn()
                    return
                  }
                  setRatingSuggestionTarget({
                    pool: ratingSuggestionPool(room.competition),
                    team: teamLabel(squad.club, squad.year),
                    player,
                  })
                }}
                autoDoneOnComplete
              />
            </section>
          )}

          {room.status === 'drafting' && !liveDraftRoom && me?.draft_status === 'confirmed' && (
            <section className="paper-panel">
              <div className="panel-title-row">
                <h2>{L('Draft confirmado', 'Draft confirmed', 'Draft confirmado')}</h2>
                {draftMsLeft != null && (
                  <span className="draft-timer">⏱ {formatClock(draftMsLeft)}</span>
                )}
              </div>
              <p>{L('Agora é esperar o resto da sala fechar o XI.', 'Now wait for the rest of the room to finish their XI.', 'Ahora espera a que el resto cierre su XI.')}</p>
              {draftMsLeft != null && (
                <p className="muted">{L(`Tempo restante para os drafts: ${formatClock(draftMsLeft)}. Quem não confirmar sai e dá lugar a uma CPU.`, `Draft time left: ${formatClock(draftMsLeft)}. Anyone who does not confirm leaves and is replaced by a CPU.`, `Tiempo restante para los drafts: ${formatClock(draftMsLeft)}. Quien no confirme sale y deja su lugar a una CPU.`)}</p>
              )}
            </section>
          )}
    </>
  )

  const roomShareButton = (
      <button
        type="button"
        className="app-header-icon room-header-share"
        aria-label={L('Convidar para a sala', 'Invite to the room', 'Invitar a la sala')}
        onClick={() => void shareRoomInvite()}
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 15V4M8 8l4-4 4 4" /><path d="M5 12v7h14v-7" /></svg>
      </button>
  )
  // The code (a tap copies the link) and the share button: the right side of the app header and,
  // beside the rail, the head of a room in its draft, where the chat button is between the two. On
  // a phone the chat is the bar at the bottom of the room (roomChatBar).
  const roomHeaderButtons = room && (
    <>
      <button
        type="button"
        className="app-header-chip room-header-code"
        aria-label={L(`Copiar o link da sala ${room.code}`, `Copy the link of room ${room.code}`, `Copiar el enlace de la sala ${room.code}`)}
        onClick={() => void copyLink()}
      >
        {copied ? L('Copiado!', 'Copied!', 'Copiado!') : room.code}
      </button>
      {rail && (
        <button
          type="button"
          className="app-header-icon room-header-chat"
          aria-haspopup="dialog"
          aria-label={chatUnread > 0
            ? L(`Chat da sala, ${fmtNum(chatUnread)} mensagens novas`, `Room chat, ${fmtNum(chatUnread)} new messages`, `Chat de sala, ${fmtNum(chatUnread)} mensajes nuevos`)
            : L('Chat da sala', 'Room chat', 'Chat de sala')}
          onClick={() => changeRoomChatOpen(true)}
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden="true"><path d="M4 5h16v11H9l-5 4z" /></svg>
          {chatUnread > 0 && <span className="app-shell-badge" aria-hidden="true">{fmtNum(chatUnread)}</span>}
        </button>
      )}
      {roomShareButton}
    </>
  )
  const roomHeaderActions = room && <AppHeaderActions>{roomHeaderButtons}</AppHeaderActions>
  const roomSettingsSummary = room && (
    <>
            {room.capacity} {L('vagas', 'seats', 'plazas')}
            {!isSpectating && <> · {L('esquema', 'formation', 'formación')} {multiplayerPlayerFormationId(me, room)}</>}
    </>
  )
  // The top of the room in the app shell: what the room is, how the wait goes, and the way to its
  // settings. The code and the invitation are in the header.
  const roomShellHead = room && (
    <section className="room-shell-head">
      <div className="room-shell-head-row">
        <p className="kicker room-kicker">{roomKicker} · {statusLabel(room.status, liveDraftRoom)}</p>
        {roomLeaveButton}
      </div>
      <h1 className="room-shell-title">{roomTitle}</h1>
      {/* Who waits with no bar under the room (a queue room, a spectator) reads the wait here. */}
      {!lobbyActionBar && (lobbyWaitingChip || lobbyTimerChip) && (
        <p className="room-shell-wait">
          {lobbyWaitingChip}
          {lobbyTimerChip}
          {lobbyStartHint}
        </p>
      )}
      <button type="button" className="room-shell-settings" aria-haspopup="dialog" onClick={() => showRoomSheet('settings')}>
        <span className="room-shell-settings-copy">
          <b>{L('Ajustes da sala', 'Room settings', 'Ajustes de la sala')}</b>
          <span>
            {roomSettingsSummary}
          </span>
        </span>
        <span className="room-shell-settings-arrow" aria-hidden="true">›</span>
      </button>
    </section>
  )
  // The same top beside the rail, as the head of a page: the name of the room with its state on the
  // right, and a thin line with its settings. The code and the invitation are in the side column;
  // a room in its draft has no side column, so they are here, with the chat button.
  const roomRailHead = room && (
    <section className="room-rail-head">
      <div className="room-rail-head-row">
        <div className="room-rail-head-name">
          <p className="kicker room-kicker">{roomKicker}</p>
          <h1 className="room-shell-title">{roomTitle}</h1>
        </div>
        <div className="room-rail-head-side">
          <span className={`room-rail-status is-${room.status}`}>
            {statusLabel(room.status, liveDraftRoom)}
            {room.status === 'lobby' && <> · {progress.active}/{liveDraftHumanCap(room, room.capacity)}</>}
          </span>
          {!roomAside && roomHeaderButtons}
          {roomLeaveButton}
        </div>
      </div>
      <div className="room-rail-edition">
        <span className="room-rail-edition-copy">
          {roomSettingsSummary}
          {roomRotation && <> · {weekendRotationLabel(roomRotation)}</>}
        </span>
        <ClubEntrances roomId={room.id} players={players} viewerId={me?.id} />
        <button type="button" className="room-rail-settings" aria-haspopup="dialog" onClick={() => showRoomSheet('settings')}>
          {L('Ajustes da sala', 'Room settings', 'Ajustes de la sala')}
        </button>
      </div>
    </section>
  )
  // The side column of a room beside the rail: the code and the invitation, the one action of the
  // moment (roomActionBar draws it in the slot here) and the chat, docked. It follows the scroll.
  const roomSideColumn = room && roomAside && (
    <aside className="room-aside" aria-label={L('Convite, próxima ação e chat', 'Invitation, next action and chat', 'Invitación, próxima acción y chat')}>
      <section className="room-aside-card">
        <div className="room-aside-invite">
          <p className="room-aside-code">
            <span className="kicker">{L('Código da sala', 'Room code', 'Código de sala')}</span>
            <strong>{room.code}</strong>
          </p>
          <div className="room-aside-share">
            <button type="button" className="btn mini ghost room-aside-copy" onClick={() => void copyLink()}>
              {copied ? L('Copiado!', 'Copied!', 'Copiado!') : L('Copiar link', 'Copy link', 'Copiar link')}
            </button>
            {roomShareButton}
          </div>
        </div>
        {/* Who waits with no action (a queue room, a spectator) reads the wait in its place. */}
        {!lobbyActionBar && (lobbyWaitingChip || lobbyTimerChip) && (
          <p className="room-shell-wait">
            {lobbyWaitingChip}
            {lobbyTimerChip}
            {lobbyStartHint}
          </p>
        )}
        <div ref={setRoomBarSlot} className="room-bottombar-slot" />
        {room.status === 'lobby' && !isSpectating && <p className="room-aside-note">{lobbyStartNote}</p>}
      </section>
      <div className="room-aside-chat">{roomChatDock}</div>
    </aside>
  )
  const closeRoomSheet = () => setRoomSheet(null)
  const roomSettingsSheet = room && (
    <OverlaySheet open={openRoomSheet === 'settings'} onClose={closeRoomSheet} desktop="modal" labelledBy="room-settings-title" className="room-sheet room-settings-sheet">
      <div className="room-sheet-body">
        <div className="room-sheet-head">
          <h2 id="room-settings-title">{L('Ajustes da sala', 'Room settings', 'Ajustes de la sala')}</h2>
          <button type="button" className="room-sheet-close" onClick={closeRoomSheet} aria-label={L('Fechar', 'Close', 'Cerrar')}>×</button>
        </div>
        <section className="room-sheet-section room-sheet-facts">
          <p className="kicker room-kicker">{roomKicker}</p>
          <h3>{roomTitle}</h3>
          {roomFacts}
        </section>
        <section className="room-sheet-section" aria-labelledby="room-settings-broadcast">
          <h3 id="room-settings-broadcast">{L('Transmissão', 'Broadcast', 'Transmisión')}</h3>
          <div className="room-sheet-row">
            <span>{L('Som', 'Sound', 'Sonido')}</span>
            {soundChip}
          </div>
          {/* The host sets the pace between two rounds, as on the page. */}
          {isHost && room.status === 'ready' && !showLiveReplay && (
            <div className="room-sheet-row">
              <span>{L('Ritmo', 'Pace', 'Ritmo')}</span>
              <div className="speed-row multiplayer-speed">{speedChips}</div>
            </div>
          )}
        </section>
        {!isSpectating && me && (
          <section className="room-sheet-section" aria-labelledby="room-settings-rounds">
            <h3 id="room-settings-rounds">{L('Rodadas', 'Rounds', 'Jornadas')}</h3>
            <div className="room-sheet-toggles">
              {autoReadyToggle}
              {isHost && autoStartToggle}
            </div>
          </section>
        )}
        {roomBetaNote}
      </div>
    </OverlaySheet>
  )

  // Beside the rail the room is laid out in columns: the room itself, the side column and, in the
  // waiting room, its ad as a block of the grid. Everywhere else the room is the page as it is.
  const roomColumns = (roomPage: ReactNode) => !rail ? roomPage : (
    <div ref={setRoomCols} className={`room-cols${roomAside ? '' : roomDraftSide ? ' has-draft-side' : ' is-single'}`}>
      <div className="room-cols-main">{roomPage}</div>
      {roomSideColumn}
      {roomDraftSide && <div ref={setRoomDraftSideHost} className="room-draft-side" />}
      {lobbyInsert && <div className="room-cols-insert">{lobbyInsert}</div>}
    </div>
  )

  return (
    <div className={room ? `multiplayer-screen room-edition${room.status === 'lobby' ? ' is-waiting' : showRoomMagazine ? ' is-playing' : ''}` : 'multiplayer-screen is-lobby'}>
      {room && !shell && (
        <>
          <div className="multiplayer-head">
            <div>
              <p className="kicker">{L('tempo real', 'real time', 'tiempo real')}</p>
              <h1 className="display">{roomHeading}</h1>
            </div>
            {roomLeaveButton}
          </div>

          {roomBetaNote}
        </>
      )}

      {room && shell && roomHeaderActions}
      {/* Beside the rail the toggle of the entrances is in the settings line of the room (roomRailHead). */}
      {room && !rail && <ClubEntrances roomId={room.id} players={players} viewerId={me?.id} />}
      {leaveChoiceOpen && canChooseLeaveMode && (shell
        ? (
            <OverlaySheet open onClose={closeLeaveChoice} desktop="modal" labelledBy="room-leave-title" className="room-sheet room-choice-sheet">
              <div className="choice-box">{leaveChoice}</div>
            </OverlaySheet>
          )
        : (
            <DialogOverlay
              overlayClassName="choice-overlay"
              panelClassName="choice-box"
              ariaLabel={L('Sair da sala', 'Leave the room', 'Salir de la sala')}
              onClose={closeLeaveChoice}
            >
              {leaveChoice}
            </DialogOverlay>
          ))}

      {/* The code sheet of the app shell shows the message itself: the toast would sit behind it. */}
      {lobbySheet !== 'join' && renderScreenMessage('multiplayer-msg')}

      {!room && renderLobby()}
      {seatSheet && (
        <MultiplayerSeatSheet
          open
          code={seatSheet.code}
          onClose={() => {
            forgetSeatAfterSignIn()
            setSeatSheet(null)
          }}
          onSignIn={() => {
            setSeatSheet(null)
            onSignIn()
          }}
        />
      )}

      {room && roomColumns(
        <>
          {shell ? (rail ? roomRailHead : roomShellHead) : (
          <section className="paper-panel room-panel">
            <div>
              <p className="kicker room-kicker">
                {roomKicker}
              </p>
              <h2>
                {roomTitle}
              </h2>
              {roomFacts}
            </div>
            <div className="room-invitation">
              <span className="room-code-label">{L('Código da sala', 'Room code', 'Código de sala')}</span>
              <strong className="room-code">{room.code}</strong>
              <div className="room-actions">
                <button className="btn mini" onClick={() => openShareUrl(whatsappShareUrl(roomLink))}>WhatsApp</button>
                {lobbyWaitingChip}
                {lobbyTimerChip}
                <button className="btn mini ghost" onClick={() => void copyLink()}>{copied ? L('Copiado!', 'Copied!', 'Copiado!') : L('Copiar link', 'Copy link', 'Copiar link')}</button>
                {lobbyStartHint}
              </div>
            </div>
          </section>
          )}
          {shell && (
            <AppSegments
              segments={roomSegments.map((key): AppSegment<RoomSegment> => ({ key, label: roomSegmentLabel(key) }))}
              value={roomSegment}
              onChange={setRoomSegment}
              ariaLabel={L('Sala', 'Room', 'Sala')}
              idPrefix="room"
              className="room-segments"
            />
          )}
          {!shell && roomNotices}
          {shell && !showRoomMagazine
            ? <div className="room-seg-panel" {...appSegmentPanel('room', 'room')} hidden={roomSegment !== 'room'}>{roomNotices}{roomStage}</div>
            : roomStage}
          {showRoomMagazine && (
            <div className="multiplayer-room-grid">
              {!shell && roomRail}
              {/* In the app shell this column is the first segment of the room: the notices, the
                  rounds, then the match. */}
              <div className="multiplayer-room-main" {...(shell ? { ...appSegmentPanel('room', 'room'), hidden: roomSegment !== 'room' } : null)}>
              {shell && roomNotices}
              {shell && roomRail}
          {room.status === 'ready' && !showLiveReplay && (
            <section className="paper-panel ready-panel live-panel">
              <div>
                <div className="panel-title-row">
                  <h2>{room.current_round > 0 ? L('Próxima rodada liberada', 'Next round unlocked', 'Próxima jornada liberada') : L('Todos confirmados', 'Everyone confirmed', 'Todos confirmados')}</h2>
                </div>
                <p>{multiplayerQueueRoom(room)
                  ? L('Prontos suficientes: a rodada começa automaticamente, sem host.', 'Enough players ready: the round starts automatically, without a host.', 'Listos suficientes: la ronda empieza automáticamente, sin anfitrión.')
                  : room.current_round > 0
                  ? L('Os humanos fecharam a rodada anterior. O host pode soltar a próxima rodada ao vivo.', 'The humans closed the previous round. The host can release the next live round.', 'Los humanos cerraron la jornada anterior. El host puede soltar la próxima jornada en vivo.')
                  : L('A sala está pronta para a partida ao vivo. O host inicia a rodada; cada um acompanha seu jogo e vê os outros resultados embaixo.', 'The room is ready for live play. The host starts the round; everyone watches their own match and sees the other results below.', 'La sala está lista para la partida en vivo. El host inicia la jornada; cada uno ve su partido y los otros resultados abajo.')}</p>
                {/* In the app shell the pace, the sound and the auto-start are in the settings sheet. */}
                {isHost && !shell && (
                  <>
                    <div className="speed-row multiplayer-speed">
                      {speedChips}
                      {soundChip}
                    </div>
                    {autoStartToggle}
                  </>
                )}
              </div>
              {liveState && renderLiveTicker(liveState.fixtures, me?.id, liveBroadcastDuration, { memberIds: memberPlayerIds, adminIds: adminPlayerIds, patronIds: patronPlayerIds })}
              {multiplayerQueueRoom(room) ? (
                <p className="muted">{L('A rodada começa automaticamente.', 'The round starts automatically.', 'La jornada empieza automáticamente.')}</p>
              ) : isSpectating ? (
                <p className="muted">{roundStartMsLeft != null
                  ? L(`A rodada começa quando o host iniciar ou em ${formatClock(roundStartMsLeft)}.`, `The round starts when the host starts it or in ${formatClock(roundStartMsLeft)}.`, `La jornada empieza cuando el host la inicie o en ${formatClock(roundStartMsLeft)}.`)
                  : L('Aguardando a sala liberar a transmissão.', 'Waiting for the room to release the broadcast.', 'Esperando a que la sala libere la transmisión.')}</p>
              ) : isHost ? (
                shell ? roomActionBar(null, startRoundButton) : startRoundButton
              ) : (
                <p className="muted">{roundStartMsLeft != null
                  ? L(`O host inicia ou a rodada começa automaticamente em ${formatClock(roundStartMsLeft)}.`, `The host starts it or the round starts automatically in ${formatClock(roundStartMsLeft)}.`, `El host la inicia o la jornada empieza automáticamente en ${formatClock(roundStartMsLeft)}.`)
                  : L('Esperando o host iniciar a rodada.', 'Waiting for the host to start the round.', 'Esperando al host para iniciar la jornada.')}</p>
              )}
            </section>
          )}

          {showLivePanel && revealedLiveState && (
            <BroadcastClock
              clockKey={liveRoundKey ?? `${room.id}:${revealedLiveState.roundNumber}`}
              active={room.status === 'live' || showLiveReplay}
              intervalMs={multiplayerLiveTickMs(liveStateSpeed)}
              nowSource={broadcastNow}
              getClock={(broadcastNow) => liveCreatedAt
                ? liveClockFrom(liveCreatedAt, liveStateSpeed, primaryLiveBroadcastDuration, broadcastNow, primaryLiveFixture)
                : liveClock}
              onClock={handleLiveBroadcastClock}
            >
              {({ clock: broadcastClock, now: broadcastNow }) => {
                const liveClock = broadcastClock
                const liveClockForFixture = (fixture: MultiplayerLiveFixture) => liveCreatedAt
                  ? liveClockFrom(liveCreatedAt, liveStateSpeed, multiplayerFixtureBroadcastDuration(fixture), broadcastNow, fixture)
                  : liveClock
                const liveComplete = multiplayerLiveStateBroadcastComplete(liveState, liveClockForFixture) && !presentationHeld
                // The one action of the round. The page shows it in the panel "A seguir"; the app
                // shell fixes it to the bottom of the room, in every segment.
                const finalRecapLabel = <>
                          {!liveComplete
                            ? L('Aguarde o apito final', 'Wait for full time', 'Espera el pitazo final')
                            : L('Ver resumo final', 'See final recap', 'Ver resumen final')} →
                </>
                const spectatorRecapButton = (
                        <button className="btn green" disabled={!liveComplete} onClick={() => setHeadlineOpen(true)}>
                          {finalRecapLabel}
                        </button>
                )
                const finalRecapButton = (
                      <button className="btn green" disabled={busy || !liveComplete} onClick={() => { setHeadlineOpen(true); void markRoundReady(true) }}>
                        {finalRecapLabel}
                      </button>
                )
                const roundReadySummary = <>{liveReadyIds.length}/{progress.confirmed} {L('prontos', 'ready', 'listos')} · {liveComplete && liveReadyMsLeft != null ? formatClock(liveReadyMsLeft) : localizedMultiplayerRoundLabel(revealedLiveState.label, room.competition)}</>
                const roundReadyButton = (
                        <button className="btn green" disabled={busy || effectiveLiveReady || !liveComplete} onClick={() => void markRoundReady()}>
                          {!liveComplete
                            ? L('Aguarde todos os jogadores', 'Wait for all players', 'Espera a todos los jugadores')
                            : effectiveLiveReady
                              ? L('Você já confirmou', 'You are ready', 'Ya confirmaste')
                              : L('Pronto para próxima rodada', 'Ready for next round', 'Listo para próxima jornada')} →
                        </button>
                )
                return <section className="paper-panel live-panel room-now-panel">
                <div className="panel-title-row">
                  <div>
                    <p className="kicker">{L('partida ao vivo', 'live play', 'partida en vivo')}</p>
                    <h2>{localizedMultiplayerRoundLabel(revealedLiveState.label, room.competition)}</h2>
                  </div>
                  <div className="room-actions">
                    {soundChip}
                    <span className="daily-num">{liveReadyIds.length}/{progress.confirmed} {L('prontos', 'ready', 'listos')}</span>
                  </div>
                </div>
                {(() => {
                  const mine = revealedLiveState.fixtures.find((f) => f.homePlayerId === me?.id || f.awayPlayerId === me?.id)
                  const mineClock = mine && room.status === 'live' && mine.id === primaryLiveFixture?.id ? liveClock : mine ? liveClockForFixture(mine) : liveClock
                  const mineDone = mine ? multiplayerFixtureBroadcastComplete(mine, mineClock) : false
                  // Another fixture opens once the viewer's own broadcast has shown its ending.
                  const canSpectateOtherFixtures = !mine || (mineDone && !(presentationHeld && heldPresentation?.fixtureId === mine.id))
                  const selectedFixture = canSpectateOtherFixtures
                    ? revealedLiveState.fixtures.find((f) => f.id === spectatorFixtureId) ?? (!mine ? revealedLiveState.fixtures[0] ?? null : null)
                    : null
                  const displayFixture = selectedFixture ?? mine ?? null
                  const displayClock = displayFixture
                    ? displayFixture.id === mine?.id ? mineClock : liveClockForFixture(displayFixture)
                    : liveClock
                  const tickerFixtures = revealedLiveState.fixtures.filter((f) => f.id !== displayFixture?.id)
                  const eliminated = meEliminated
                  const notice = liveComplete && !pendingCupEntry ? eliminationNotice(revealedLiveState, me?.id, leagueRoom, room.competition) : null
                  return (
                    <>
                      <div className="room-broadcast-grid">
                      {displayFixture ? renderBroadcastFixture(displayFixture, me?.id, displayClock, revealedLiveState.label, {
                        room,
                        speed: liveStateSpeed,
                        spectator: displayFixture.id !== mine?.id,
                        // The held ending keeps its crowd and whistles after the room moved on.
                        playSounds: room.status === 'live' || presentationHeld,
                        onPresentation: reportPresentation,
                        memberIds: memberPlayerIds,
                        adminIds: adminPlayerIds,
                        patronIds: patronPlayerIds,
                        players,
                        competition: room.competition,
                      }) : (
                        <div className="match-card live multiplayer-broadcast" style={broadcastCommentaryStyle()}>
                          <div className="round-label">
                            <span className="live-dot" /> {L('AO VIVO', 'LIVE', 'EN VIVO')} · {localizedMultiplayerRoundLabel(revealedLiveState.label, room.competition)} · <span className="mono">{Math.min(liveBroadcastDuration, revealedLiveState.fixtures[0] ? liveClockForFixture(revealedLiveState.fixtures[0]) : liveClock)}′</span>
                          </div>
                          <div className="scoreline">
                            <span>{me?.display_name ?? L('Você', 'You', 'Tú')}</span>
                            <span className="score">-</span>
                            <span>{eliminated ? L('campanha encerrada', 'campaign over', 'campaña terminada') : L('assistindo', 'watching', 'mirando')}</span>
                        </div>
                        <div className="commentary">
                          <div className="event ours">{eliminated
                            ? L('Você saiu da disputa, mas pode acompanhar a sala ao vivo.', 'You are out, but you can keep watching the room live.', 'Quedaste fuera, pero puedes seguir mirando la sala en vivo.')
                            : L('Acompanhe os jogos restantes da rodada.', 'Follow the remaining matches in this round.', 'Sigue los partidos restantes de la jornada.')}</div>
                        </div>
                      </div>
                    )}
                    {tickerFixtures.length > 0 && <aside className="room-other-matches">
                    <h3>{L('Na sala', 'In the room', 'En la sala')} · {localizedMultiplayerRoundLabel(revealedLiveState.label, room.competition)}</h3>
                    {renderLiveTicker(tickerFixtures, me?.id, liveClockForFixture, {
                      selectable: canSpectateOtherFixtures,
                      selectedFixtureId: selectedFixture?.id ?? null,
                      memberIds: memberPlayerIds,
                      adminIds: adminPlayerIds,
                        patronIds: patronPlayerIds,
                      onSelect: (fixture) => setSpectatorFixture({ key: liveRoundKey, fixtureId: fixture.id }),
                    })}
                    </aside>}
                    </div>
                    {notice && (
                      <div className="multiplayer-elimination-note">
                        <strong>{L('Eliminado', 'Knocked out', 'Eliminado')}</strong>
                        <span>{notice}</span>
                      </div>
                      )}
                    </>
                  )
                })()}
                <aside className="room-ready-panel" aria-label={L('Próxima ação', 'Next action', 'Próxima acción')}>
                  <p className="kicker">{finalLiveRound && liveComplete ? L('Apito final', 'Full time', 'Pitazo final') : L('A seguir', 'Up next', 'A continuación')}</p>
                  <h2>{finalLiveRound && liveComplete ? L('Campeonato encerrado', 'Tournament finished', 'Campeonato terminado') : localizedNextRoundLabel}</h2>
                  {!finalLiveRound && renderNextOpponentChip(nextOpponent, selectChampionshipRoster)}
                  {!finalLiveRound && <>
                    <div className="room-ready-meter"><strong>{liveReadyIds.length}/{progress.confirmed} {L('prontos', 'ready', 'listos')}</strong>
                      <span>{liveComplete && liveReadyMsLeft != null ? formatClock(liveReadyMsLeft) : '—'}</span>
                    </div>
                    <ul className="room-ready-list">{players.filter((player) => !player.is_cpu && player.draft_status === 'confirmed').map((player) =>
                      <li key={player.id}><span>{player.display_name}</span><strong>{liveComplete && liveReadyIds.includes(player.id) ? L('✓ Pronto', '✓ Ready', '✓ Listo') : L('Aguardando', 'Waiting', 'Esperando')}</strong></li>
                    )}</ul>
                  </>}
                {room.status === 'live' && !liveHeldOver ? (
                  isSpectating ? (
                    finalLiveRound ? (
                      <>
                        {shell ? roomActionBar(null, spectatorRecapButton) : spectatorRecapButton}
                        <p className="muted">{liveComplete
                          ? L('Campeonato encerrado. A manchete final da sala está disponível.', 'Tournament finished. The room final headline is available.', 'Campeonato terminado. El titular final de la sala está disponible.')
                          : L('Aguarde o fim da final para abrir a manchete da sala.', 'Wait for the final to end before opening the room headline.', 'Espera el final para abrir el titular de la sala.')}</p>
                      </>
                    ) : (
                      <p className="muted">{liveComplete && liveReadyMsLeft != null && liveReadyMsLeft > 0
                        ? L(`Próxima rodada em até ${formatClock(liveReadyMsLeft)}.`, `Next round in up to ${formatClock(liveReadyMsLeft)}.`, `Próxima jornada en hasta ${formatClock(liveReadyMsLeft)}.`)
                        : L('Você está assistindo à transmissão da sala.', 'You are watching the room broadcast.', 'Estás mirando la transmisión de la sala.')}</p>
                    )
                  ) : (
                  finalLiveRound ? (
                    <>
                      {shell ? roomActionBar(null, finalRecapButton) : finalRecapButton}
                      <p className="muted">{liveComplete
                        ? L('Campeonato encerrado. Abra a manchete final da sala.', 'Tournament finished. Open the room final headline.', 'Campeonato terminado. Abre el titular final de la sala.')
                        : L('Aguarde o fim da final para abrir a manchete da sala.', 'Wait for the final to end before opening the room headline.', 'Espera el final para abrir el titular de la sala.')}</p>
                    </>
                  ) : (
                    <>
                      {/* The app shell: the ready bar of a phone is the bottom bar of the room, and
                          the two automatic toggles are in the settings sheet. */}
                      {shell ? roomActionBar(roundReadySummary, roundReadyButton) : (
                      <div className="multiplayer-ready-actions">
                        <div className="room-ready-submit">
                          <span className="room-mobile-ready-summary">{roundReadySummary}</span>
                        {roundReadyButton}
                        </div>
                        {autoReadyToggle}
                        {isHost && autoStartToggle}
                      </div>
                      )}
                      <p className="muted">{autoReady
                        ? L('Você confirma automaticamente cada rodada.', 'You auto-confirm every round.', 'Confirmas automáticamente cada jornada.')
                        : liveComplete && liveReadyMsLeft != null && liveReadyMsLeft > 0
                          ? L(`Pronto automático em ${formatClock(liveReadyMsLeft)}.`, `Auto-ready in ${formatClock(liveReadyMsLeft)}.`, `Listo automático en ${formatClock(liveReadyMsLeft)}.`)
                          : L('A próxima rodada libera quando todos confirmarem ou quando o tempo de pronto acabar.', 'The next round unlocks when everyone is ready or the ready timer expires.', 'La próxima jornada se libera cuando todos confirman o se acaba el tiempo de listo.')}</p>
                    </>
                  )
                  )
                ) : (
                  <p className="muted">{L('Terminando a transmissão desta rodada antes de liberar a sala.', 'Finishing this round broadcast before unlocking the room.', 'Terminando la transmisión de esta jornada antes de liberar la sala.')}</p>
                )}
                </aside>
              </section>
              }}
            </BroadcastClock>
          )}

              </div>
              {/* In the app shell the segmented control of the room names these three panels. In its first
                  segment the table and the fixtures follow the matches, under a heading of their own. */}
              <section id="room-championship" className="room-championship">
                {roomTableUnderMatches && (
                  <AppSection title={L('Tabela e confrontos', 'Standings and fixtures', 'Tabla y partidos')} titleId="room-table-title" className="room-table-section">
                    {roomTableAside}
                  </AppSection>
                )}
                {!shell && <div className="room-championship-tabs" role="tablist" aria-label={L('Campeonato', 'Tournament', 'Campeonato')}>
                  {[
                    ['table', L('Tabela e confrontos', 'Standings and fixtures', 'Tabla y partidos')],
                    ['roster', L('Elencos', 'Squads', 'Plantillas')],
                    ['ranking', L('Artilharia e assistências', 'Goals and assists', 'Goles y asistencias')],
                  ].map(([id, label], index) => <button type="button" key={id} role="tab" id={`room-tab-${id}`} aria-controls={`room-panel-${id}`}
                    aria-selected={championshipTab === id} tabIndex={championshipTab === id ? 0 : -1}
                    onClick={() => setChampionshipTab(id)} onKeyDown={(event) => {
                      const ids = ['table', 'roster', 'ranking']
                      const next = event.key === 'ArrowRight' ? (index + 1) % 3 : event.key === 'ArrowLeft' ? (index + 2) % 3 : event.key === 'Home' ? 0 : event.key === 'End' ? 2 : -1
                      if (next < 0) return
                      event.preventDefault()
                      setChampionshipTab(ids[next])
                      document.getElementById(`room-tab-${ids[next]}`)?.focus()
                    }}>{label}</button>)}
                </div>}
                <div role="tabpanel" id="room-panel-table" aria-labelledby="room-tab-table" hidden={roomTableUnderMatches || championshipTab !== 'table'}>
                  {!roomTableUnderMatches && roomTableAside}
                </div>
                <div role="tabpanel" id="room-panel-roster" aria-labelledby="room-tab-roster" hidden={championshipTab !== 'roster'}>
                  {rosterPanel}
                  {shell && roomPlayers}
                </div>
                <div role="tabpanel" id="room-panel-ranking" aria-labelledby="room-tab-ranking" hidden={championshipTab !== 'ranking'}>
                  <MultiplayerRoomRanking liveState={revealedLiveState} players={players} meId={me?.id} clock={liveSideClock} />
                </div>
              </section>
              {roomMagazineUnits && <PaperInsert slot={AD_SLOTS.multiplayerRail} slotKey="multiplayerRail" format="rectangle" className="ad-multiplayer-rail" size={AD_SIZES.multiplayerRail} />}
            </div>
          )}

          {/* The squad: the last block of the page, or a segment of the room in the app shell, where
              the seats follow it once the room has left the waiting room. */}
          {!showRoomMagazine && (shell
            ? (
                <div className="room-seg-panel" {...appSegmentPanel('room', 'roster')} hidden={roomSegment !== 'roster'}>
                  {rosterPanel ?? renderRosterPlaceholderPanel(rosterHiddenNote(false))}
                  {room.status !== 'lobby' && roomPlayers}
                </div>
              )
            : rosterPanel)}

          {!showRoomMagazine && showLiveBracket && revealedLiveState && renderMultiplayerBracket(revealedLiveState, me?.id, liveSideClock, memberPlayerIds, adminPlayerIds, patronPlayerIds, room.competition, roomRotationFormat)}

          {!showRoomMagazine && revealedLiveState && renderMultiplayerScorers(revealedLiveState, players, me?.id, liveSideClock)}

          {!showRoomMagazine && showLiveTables && revealedLiveState && renderMultiplayerTables(revealedLiveState, players, me?.id, room.competition, room.engine_version, liveSideClock, selectedGroupId, setSelectedGroupId, roomRotationFormat)}

          {!shell && room.status !== 'lobby' && roomPlayers}
          {shell && roomSettingsSheet}
          {/* The bar of the room (roomActionBar) is drawn here, outside the segments, so it stays
              when the player looks at another one. Beside the rail its slot is in the side column. */}
          {shell && !rail && <div ref={setRoomBarSlot} className="room-bottombar-slot" />}
        </>,
      )}
      {/* FriendsDock owns the collapsed chat-fab and chat-unread-dot while this screen owns room chat state. */}
      {room?.status !== 'lobby' && roomChatPanel}
      {roomChatBar}

      {room && playerActionsTarget && (
        <PlayerActionsSheet
          userId={auth.userId}
          session={session}
          roomCode={room.code}
          target={playerActionsTarget}
          detached={!selectedPlayerActions}
          reportMessage={selectedChatReportMessage}
          header={selectedPlayerActions
            ? seatNameLabel(selectedPlayerActions, selectedPlayerActions.id === hostPlayer?.id)
            : teamNameLabel(playerActionsTarget.display_name, playerActionsTarget.is_member)}
          canAdmin={me?.is_admin === true}
          viewerPlayerId={me?.id ?? null}
          onOpenProfile={onOpenProfile}
          onGift={selectedPlayerActions && giftCheckoutAvailable && isValidUserKey(selectedPlayerActions.user_key)
            ? (tier) => {
                setGiftTarget({
                  tier,
                  userKey: selectedPlayerActions.user_key as string,
                  displayName: selectedPlayerActions.display_name,
                })
                setPlayerActionsSelection(null)
              }
            : undefined}
          onPatronOffer={onUpsell ? () => onUpsell(PATRON_ROOM_CARD_SURFACE) : undefined}
          patronOfferHeld={patronRoomCallHeld(room.status, showLiveReplay)}
          onClose={() => {
            setPlayerActionsSelection(null)
          }}
          onSnapshot={setSnapshot}
          onMuteChange={() => setMuteRevision((revision) => revision + 1)}
        />
      )}
      {room && giftTarget && (
        <MultiplayerGiftDialog
          key={`${giftTarget.userKey}:${giftTarget.tier}`}
          tier={giftTarget.tier}
          recipient={giftTarget}
          roomCode={session && me && !isSpectating ? room.code : null}
          onPaid={() => {
            // A legacy room shows the notice from its next snapshot. A Durable Object room reads
            // the gifts paid in it when a seated payer asks (src/mpRoomTransport.ts, mpRoomGiftSync).
            if (!session || !me || isSpectating || !mpRoomRoutes(room.code)) return
            const code = room.code
            void import('../mpRoomTransport').then(({ mpRoomGiftSync }) => mpRoomGiftSync(code)).catch(() => {})
          }}
          onClose={() => setGiftTarget(null)}
          onSignIn={() => {
            setGiftTarget(null)
            onSignIn()
          }}
        />
      )}
      {auth.userId && ratingSuggestionTarget && (
        <RatingSuggestionDialog
          userId={auth.userId}
          pool={ratingSuggestionTarget.pool}
          team={ratingSuggestionTarget.team}
          player={ratingSuggestionTarget.player}
          onClose={() => setRatingSuggestionTarget(null)}
        />
      )}
    </div>
  )
}
