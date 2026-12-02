import { WeekendLeagueRanking } from '../components/WeekendLeagueRanking'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { scopedStorageKey } from '../storageScope'
import { useAuth } from '../authContext'
import { trackScreen } from '../analytics'
import { fmtNum, getLang, L } from '../i18n'
import { BackButton } from '../components/BackButton'
import { MultiplayerSeriesChip } from '../components/MultiplayerSeriesStatus'
import { MultiplayerHeadToHeadRecord } from '../components/MultiplayerHeadToHead'
import { MultiplayerSeriesBoard, type MultiplayerSeriesLoad } from '../components/MultiplayerSeriesBoard'
import { RankingExplainer } from '../components/RankingExplainer'
import { RankingLeaguesCard, RankingOwnCard, RankingPassportCard } from '../components/RankingSide'
import {
  RankingPodium,
  RankingTable,
  type RankingTableColumn,
  type RankingTableIdentity,
} from '../components/RankingTable'
import {
  dailyClubLabel,
  fetchDailyChallengeClubRanking,
  fetchDailyChallengeEraOverallRanking,
  fetchDailyChallengeOverallRanking,
  fetchDailyChallengeMonthlyRanking,
  fetchDailyChallengeWeeklyRanking,
  fetchMultiplayerAssistsRanking,
  fetchMultiplayerClassicRanking,
  fetchMultiplayerCompetitionRanking,
  fetchMultiplayerDailyRanking,
  fetchMultiplayerGoalsRanking,
  fetchMultiplayerHeadToHead,
  fetchMultiplayerPassport,
  fetchMultiplayerPreviousSeasonRanking,
  fetchMultiplayerSeasonRanking,
  fetchMultiplayerSeasonWindow,
  multiplayerRoomsPlayedLabel,
  multiplayerSeasonPointsLabel,
  OVERALL_RANKING_LIMIT,
  rankingHasNextPage,
  type DailyChallengeClassicChampionRow,
  type DailyChallengeClubRankingRow,
  type DailyChallengeOverallRankingRow,
  type MultiplayerOverallRankingRow,
  type MultiplayerHeadToHeadRow,
  type MultiplayerDailyRankingRow,
  type MultiplayerPassportRow,
  type MultiplayerRankingBoard,
  type MultiplayerSeasonRankingRow,
  type MultiplayerTotalRankingRow,
  type OverallRankingMode,
  type OverallRankingPeriod,
} from '../overallRanking'
import { fetchDailyHomeClassicChampion } from '../dailyHome'
import { MULTIPLAYER_ROOM_SIZES, multiplayerCompetitionLabel, type MultiplayerCompetition } from '../multiplayer'
import { multiplayerDailyAttemptLimit, multiplayerDailyChallenge, multiplayerDailyScheduleLabel } from '../multiplayerDaily'
import { fetchMyMultiplayerLeagues, type MultiplayerLeagueSummary } from '../multiplayerLeagues'
import { fetchMultiplayerPass, type MultiplayerPassStatus } from '../multiplayerPass'
import { passportSeasonCompetitionCount } from '../multiplayerPassport'
import {
  fetchMultiplayerSeriesTable,
  MULTIPLAYER_SERIES_D_LIMIT,
  multiplayerSeasonLastDay,
  multiplayerSeasonTurnoverNote,
  multiplayerSeriesBoardLabel,
  multiplayerSeriesStanding,
} from '../multiplayerSeries'
import { isMultiplayerSeasonRow, rankingIdentity } from '../rankingIdentity'
import './Ranking.css'
import { AppLoadingNote } from '../components/appShell/AppKit'

interface Props {
  onBack: () => void
  onSignIn?: () => void
  onOpenProfile?: (userKey: string) => void
  /** Opens the screen on the board the player came from. */
  initialMode?: OverallRankingMode
  initialMultiplayerView?: 'weekend'
  onMultiplayer?: () => void
  onMedals?: () => void
  onPlayDaily?: () => void
  onLeagues?: () => void
  onPassport?: () => void
}

type RankingState = {
  status: 'loading' | 'ready' | 'error'
  rows: RankingRow[]
  ownRow: RankingRow | null
}

type RankingRow = DailyChallengeOverallRankingRow | MultiplayerOverallRankingRow | MultiplayerSeasonRankingRow | MultiplayerDailyRankingRow | MultiplayerTotalRankingRow

type HeadToHeadState = {
  status: 'idle' | 'loading' | 'ready' | 'error'
  rows: MultiplayerHeadToHeadRow[]
}

type ClubRankingState = {
  status: 'idle' | 'loading' | 'ready' | 'error'
  rows: DailyChallengeClubRankingRow[]
}

type LoadStatus = 'idle' | 'loading' | 'ready' | 'error'

type SeasonView = 'current' | 'previous'
/** The two chips of the Daily Challenge level-2 navigation. */
type DailyView = 'players' | 'clubs'
/** The five chips of the multiplayer level-2 navigation. */
type MultiplayerView = 'weekend' | 'season' | 'series' | 'daily' | 'head-to-head' | 'stats'
/** The boards that live inside the "Estatísticas" select. */
type MultiplayerStatsBoard = Extract<MultiplayerRankingBoard, 'goals' | 'assists' | 'points' | 'competition'>

const MULTIPLAYER_VIEWS: MultiplayerView[] = ['season', 'series', 'daily', 'weekend', 'head-to-head', 'stats']
const DAILY_VIEWS: DailyView[] = ['players', 'clubs']
const MULTIPLAYER_STATS_BOARDS: MultiplayerStatsBoard[] = ['goals', 'assists', 'points', 'competition']
const RANKING_MODES: OverallRankingMode[] = ['multiplayer', 'daily']
const RANKING_WINDOW_PERIODS: OverallRankingPeriod[] = ['all', 'month', 'week', 'day']
// Every room competition has a competition board.
const MULTIPLAYER_RANKING_COMPETITIONS = Object.keys(MULTIPLAYER_ROOM_SIZES) as MultiplayerCompetition[]

function readRankingSelection(key: string) {
  let saved: Record<string, unknown> = {}
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) ?? '{}')
    if (value && typeof value === 'object' && !Array.isArray(value)) saved = value as Record<string, unknown>
  } catch { /* A blocked or invalid cache uses the defaults. */ }
  const pick = <T extends string>(field: string, values: readonly T[], fallback: T): T => values.find((value) => value === saved[field]) ?? fallback
  return {
    mode: pick('mode', RANKING_MODES, 'daily'),
    multiplayerView: pick('multiplayerView', MULTIPLAYER_VIEWS, 'season'),
    statsBoard: pick('statsBoard', MULTIPLAYER_STATS_BOARDS, 'goals'),
    competition: pick('competition', MULTIPLAYER_RANKING_COMPETITIONS, 'worldcup'),
    dailyView: pick('dailyView', DAILY_VIEWS, 'players'),
    period: pick('period', RANKING_WINDOW_PERIODS, 'month'),
  }
}


function signedGoalDiff(n: number): string {
  return n > 0 ? `+${fmtNum(n)}` : fmtNum(n)
}

function modeLabel(mode: OverallRankingMode): string {
  return mode === 'multiplayer'
    ? L('Multiplayer', 'Multiplayer', 'Multijugador')
    : L('Desafio do Dia', 'Daily Challenge', 'Desafío del Día')
}

/** The small line above each mode tab. */
function modeKicker(mode: OverallRankingMode, seasonNumber: number | null): string {
  if (mode === 'daily') return L('Principal + extra', 'Main + extra', 'Principal + extra')
  return seasonNumber
    ? L(`Temporada ${seasonNumber} · salas`, `Season ${seasonNumber} · rooms`, `Temporada ${seasonNumber} · salas`)
    : L('Temporada · salas', 'Season · rooms', 'Temporada · salas')
}

function periodLabel(period: OverallRankingPeriod): string {
  if (period === 'month') return L('Mensal', 'Monthly', 'Mensual')
  if (period === 'week') return L('Semanal', 'Weekly', 'Semanal')
  if (period === 'day') return L('Diário', 'Daily', 'Diario')
  return L('Geral', 'Overall', 'General')
}

function dailyViewLabel(view: DailyView): string {
  return view === 'clubs'
    ? L('Times', 'Clubs', 'Equipos')
    : L('Jogadores', 'Players', 'Jugadores')
}

/** The club board columns. The name column shows the club. */
function clubRankingColumns(): RankingTableColumn<DailyChallengeClubRankingRow>[] {
  return [
    {
      key: 'score',
      header: L('pontos', 'points', 'puntos'),
      cell: (row) => <strong>{numberCell(row.total_points)}</strong>,
    },
    {
      key: 'players',
      header: L('torcedores', 'fans', 'hinchas'),
      cell: (row) => numberCell(row.players),
    },
    {
      key: 'best',
      header: L('destaque', 'top fan', 'destacado'),
      cell: (row) => row.best_display_name || '—',
    },
  ]
}

function clubIdentity(row: DailyChallengeClubRankingRow): RankingTableIdentity {
  return {
    rank: row.rank,
    displayName: dailyClubLabel(row.club_id) ?? row.club_id,
    userKey: null,
    isMember: false,
    isCurrentUser: false,
  }
}

function multiplayerViewLabel(view: MultiplayerView): string {
  if (view === 'weekend') return L('Liga do Fim de Semana', 'Weekend League', 'Liga del Fin de Semana')
  if (view === 'season') return L('Temporada', 'Season', 'Temporada')
  if (view === 'series') return multiplayerSeriesBoardLabel()
  if (view === 'daily') return L('Arena do Dia', 'Arena of the Day', 'Arena del Día')
  if (view === 'head-to-head') return L('Retrospecto', 'Head-to-head', 'Historial')
  return L('Estatísticas', 'Stats', 'Estadísticas')
}

function multiplayerBoardLabel(board: MultiplayerRankingBoard): string {
  if (board === 'season') return L('Temporada', 'Season', 'Temporada')
  if (board === 'series') return multiplayerSeriesBoardLabel()
  if (board === 'daily') return L('Arena do Dia', 'Arena of the Day', 'Arena del Día')
  if (board === 'goals') return L('Gols', 'Goals', 'Goles')
  if (board === 'assists') return L('Assistências', 'Assists', 'Asistencias')
  if (board === 'competition') return L('Por Competição', 'By Competition', 'Por Competición')
  if (board === 'head-to-head') return L('Retrospecto', 'Head-to-head', 'Historial')
  return L('Era Clássica', 'Classic Era', 'Era Clásica')
}

function multiplayerScoreLabel(board: MultiplayerRankingBoard): string {
  if (board === 'season') return multiplayerSeasonPointsLabel()
  if (board === 'daily') return L('pontos na quinzena', 'fortnight points', 'puntos quincenales')
  if (board === 'points') return L('pontos finais', 'final points', 'puntos finales')
  return multiplayerBoardLabel(board)
}

/** The unit after the score on the "Sua posição" card. */
function scoreUnit(mode: OverallRankingMode, board: MultiplayerRankingBoard): string {
  if (mode === 'multiplayer' && board === 'goals') return L('gols', 'goals', 'goles')
  if (mode === 'multiplayer' && board === 'assists') return L('assist.', 'assists', 'asist.')
  return L('pts', 'pts', 'pts')
}

function rankingExplainerVariant(mode: OverallRankingMode, board: MultiplayerRankingBoard) {
  if (mode === 'daily') return 'daily' as const
  if (board === 'daily') return 'multiplayer-arena' as const
  if (board === 'points') return 'multiplayer-classic' as const
  return 'multiplayer-season' as const
}

function rankingTotal(row: RankingRow): number | undefined {
  return 'total' in row ? row.total : row.total_points
}

/**
 * Prints a number, or a dash. A board keeps its own columns while the next board loads, so a cell
 * can read a field the current rows do not have.
 */
function numberCell(value: number | undefined): string {
  return typeof value === 'number' && Number.isFinite(value) ? fmtNum(value) : '—'
}

/**
 * One descriptor per board. The header and the cell come from the same definition, so a board can
 * never print a column under the wrong header.
 */
type RankingColumn = RankingTableColumn<RankingRow>

function scoreColumn(header: string): RankingColumn {
  return { key: 'score', header, cell: (row) => <strong>{numberCell(rankingTotal(row))}</strong> }
}

function roomsColumn(): RankingColumn {
  return {
    key: 'rooms',
    header: multiplayerRoomsPlayedLabel(),
    cell: (row) => numberCell((row as MultiplayerOverallRankingRow).rooms_played),
  }
}

function titlesColumn(): RankingColumn {
  return {
    key: 'titles',
    header: `🏆 ${L('títulos', 'titles', 'títulos')}`,
    cell: (row) => numberCell((row as MultiplayerOverallRankingRow).titles),
  }
}

function rankingColumns(mode: OverallRankingMode, board: MultiplayerRankingBoard): RankingColumn[] {
  if (mode !== 'multiplayer') {
    return [
      scoreColumn(L('pontos', 'points', 'puntos')),
      {
        key: 'goal-difference',
        header: L('saldo', 'GD', 'dif.'),
        cell: (row) => {
          const diff = (row as DailyChallengeOverallRankingRow).goal_difference
          return typeof diff === 'number' ? signedGoalDiff(diff) : '—'
        },
      },
      {
        key: 'challenges',
        header: L('desafios jogados', 'challenges played', 'desafíos jugados'),
        cell: (row) => numberCell((row as DailyChallengeOverallRankingRow).challenges_played),
      },
      titlesColumn(),
    ]
  }
  if (board === 'season') {
    return [
      scoreColumn(multiplayerScoreLabel(board)),
      {
        key: 'competitions',
        header: L('competições', 'competitions', 'competiciones'),
        cell: (row) => `${numberCell((row as MultiplayerSeasonRankingRow).families_played)}/${passportSeasonCompetitionCount((row as MultiplayerSeasonRankingRow).season_key)}`,
      },
      roomsColumn(),
    ]
  }
  if (board === 'daily') {
    return [
      scoreColumn(multiplayerScoreLabel(board)),
      {
        key: 'stars',
        header: L('estrelas', 'stars', 'estrellas'),
        cell: (row) => {
          const stars = (row as MultiplayerDailyRankingRow).stars
          return typeof stars === 'number' && stars > 0 ? `⭐ ${fmtNum(stars)}` : '—'
        },
      },
      {
        key: 'attempts',
        header: L('tentativas', 'attempts', 'intentos'),
        cell: (row) => numberCell((row as MultiplayerDailyRankingRow).attempts_used),
      },
    ]
  }
  if (board === 'points') {
    return [scoreColumn(multiplayerScoreLabel(board)), titlesColumn(), roomsColumn()]
  }
  return [scoreColumn(multiplayerScoreLabel(board)), roomsColumn()]
}

/** The first column after the score. The podium and the phone line show it under the name. */
function detailColumnOf(columns: RankingColumn[]): RankingColumn | null {
  return columns.find((column) => column.key !== 'score') ?? null
}

function RankingSelect({
  label,
  value,
  options,
  onChange,
}: {
  label: string
  value: string
  options: { id: string; label: string }[]
  onChange: (next: string) => void
}) {
  return (
    <label className="ranking-competition-field">
      <span>{label}</span>
      <select value={value} aria-label={label} onChange={(event) => onChange(event.target.value)}>
        {options.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
      </select>
    </label>
  )
}

export function Ranking({
  onBack,
  onSignIn,
  onOpenProfile,
  initialMode,
  initialMultiplayerView,
  onMultiplayer,
  onMedals,
  onPlayDaily,
  onLeagues,
  onPassport,
}: Props) {
  const auth = useAuth()
  const selectionKey = scopedStorageKey('38-0:ranking-selection', auth.userId)
  const [savedSelection] = useState(() => readRankingSelection(selectionKey))
  const [mode, setMode] = useState<OverallRankingMode>(initialMode ?? savedSelection.mode)
  const [multiplayerView, setMultiplayerView] = useState<MultiplayerView>(initialMultiplayerView ?? savedSelection.multiplayerView)
  useEffect(() => {
    document.querySelector('.ranking-board-pill.active')?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
  }, [multiplayerView])
  const [statsBoard, setStatsBoard] = useState<MultiplayerStatsBoard>(savedSelection.statsBoard)
  const [seasonView, setSeasonView] = useState<SeasonView>('current')
  const [competition, setCompetition] = useState<MultiplayerCompetition>(savedSelection.competition)
  const [dailyView, setDailyView] = useState<DailyView>(savedSelection.dailyView)
  const [period, setPeriod] = useState<OverallRankingPeriod>(savedSelection.period)
  useEffect(() => {
    try { localStorage.setItem(selectionKey, JSON.stringify({ mode, multiplayerView, statsBoard, competition, dailyView, period })) } catch { /* Preferences are optional. */ }
  }, [selectionKey, mode, multiplayerView, statsBoard, competition, dailyView, period])
  const [clubRanking, setClubRanking] = useState<ClubRankingState>({ status: 'idle', rows: [] })
  const [page, setPage] = useState(0)
  const [state, setState] = useState<RankingState>({ status: 'loading', rows: [], ownRow: null })
  const [headToHead, setHeadToHead] = useState<HeadToHeadState>({ status: 'idle', rows: [] })
  const [opponentKey, setOpponentKey] = useState<string | null>(null)
  const [classicChampion, setClassicChampion] = useState<DailyChallengeClassicChampionRow | null>(null)
  // The stamps of the season and, from the season of the miles on, the miles (`pass`).
  const [passport, setPassport] = useState<{ status: LoadStatus; rows: MultiplayerPassportRow[]; pass: MultiplayerPassStatus | null }>({ status: 'idle', rows: [], pass: null })
  const [leagues, setLeagues] = useState<{ status: LoadStatus; leagues: MultiplayerLeagueSummary[] }>({ status: 'idle', leagues: [] })
  // The caller's own série. The side card reads the place, and the Séries board reuses the table.
  const [ownSeries, setOwnSeries] = useState<MultiplayerSeriesLoad | null>(null)
  const [seasonRolloverVersion, setSeasonRolloverVersion] = useState(0)
  const [currentSeasonEndsAt, setCurrentSeasonEndsAt] = useState<string | null>(null)
  const dailyChallenge = multiplayerDailyChallenge()
  const trackedModeChange = useRef(false)
  const offset = page * OVERALL_RANKING_LIMIT
  const multiplayerBoard: MultiplayerRankingBoard = multiplayerView === 'stats' ? statsBoard : multiplayerView === 'weekend' ? 'season' : multiplayerView
  const isMultiplayer = mode === 'multiplayer'
  const isSeasonBoard = isMultiplayer && multiplayerView === 'season'
  const isHeadToHead = isMultiplayer && multiplayerView === 'head-to-head'
  // The Séries board loads its own table, so the shared request below skips it.
  const isWeekendBoard = isMultiplayer && multiplayerView === 'weekend'
  const isSeriesBoard = isMultiplayer && multiplayerView === 'series'
  const isClubBoard = !isMultiplayer && dailyView === 'clubs'
  const supportsPeriod = !isMultiplayer
    || multiplayerView === 'head-to-head'
    || (multiplayerView === 'stats' && statsBoard !== 'points')
  const columns = rankingColumns(mode, multiplayerBoard)
  const detailColumn = detailColumnOf(columns)
  const seriesCaller = isMultiplayer && auth.isRegistered ? auth.userId : null

  useEffect(() => {
    let active = true
    void fetchDailyHomeClassicChampion(auth.userId)
      .then((result) => {
        if (active && result.ok) setClassicChampion(result.champion)
      })
      .catch(() => {})
    return () => { active = false }
  }, [auth.userId])

  useEffect(() => {
    if (isHeadToHead || isClubBoard || isSeriesBoard || isWeekendBoard) {
      setState({ status: 'ready', rows: [], ownRow: null })
      return
    }
    let active = true
    setState({ status: 'loading', rows: [], ownRow: null })
    const request = isMultiplayer
      ? multiplayerBoard === 'season'
        ? seasonView === 'previous'
          ? fetchMultiplayerPreviousSeasonRanking(auth.userId, OVERALL_RANKING_LIMIT, offset)
          : fetchMultiplayerSeasonRanking(auth.userId, OVERALL_RANKING_LIMIT, offset)
        : multiplayerBoard === 'daily'
          ? fetchMultiplayerDailyRanking(dailyChallenge.key, auth.userId, OVERALL_RANKING_LIMIT, offset)
          : multiplayerBoard === 'goals'
            ? fetchMultiplayerGoalsRanking(period, auth.userId, OVERALL_RANKING_LIMIT, offset)
            : multiplayerBoard === 'assists'
              ? fetchMultiplayerAssistsRanking(period, auth.userId, OVERALL_RANKING_LIMIT, offset)
              : multiplayerBoard === 'competition'
                ? fetchMultiplayerCompetitionRanking(competition, period, auth.userId, OVERALL_RANKING_LIMIT, offset)
                : fetchMultiplayerClassicRanking(auth.userId, OVERALL_RANKING_LIMIT, offset)
      : period === 'month'
        ? fetchDailyChallengeMonthlyRanking(auth.userId, OVERALL_RANKING_LIMIT, offset)
        : period === 'week'
          ? fetchDailyChallengeWeeklyRanking(auth.userId, OVERALL_RANKING_LIMIT, offset)
          : period === 'day'
            ? fetchDailyChallengeOverallRanking('day', auth.userId, OVERALL_RANKING_LIMIT, offset)
            : fetchDailyChallengeEraOverallRanking(auth.userId, OVERALL_RANKING_LIMIT, offset)
    void request
      .then((result) => {
        if (!active) return
        if (result.ok || result.error === 'cloud-disabled') {
          setState({ status: 'ready', rows: result.rows, ownRow: result.ownRow })
        } else {
          setState({ status: 'error', rows: [], ownRow: null })
        }
      })
      .catch(() => {
        if (active) setState({ status: 'error', rows: [], ownRow: null })
      })
    return () => { active = false }
  }, [isMultiplayer, isHeadToHead, isClubBoard, isSeriesBoard, isWeekendBoard, multiplayerBoard, seasonView, competition, period, offset, auth.userId, dailyChallenge.key, seasonRolloverVersion])

  useEffect(() => {
    if (!isClubBoard) {
      setClubRanking({ status: 'idle', rows: [] })
      return
    }
    let active = true
    setClubRanking({ status: 'loading', rows: [] })
    void fetchDailyChallengeClubRanking(period)
      .then((result) => {
        if (!active) return
        setClubRanking(result.ok || result.error === 'cloud-disabled'
          ? { status: 'ready', rows: result.rows }
          : { status: 'error', rows: [] })
      })
      .catch(() => {
        if (active) setClubRanking({ status: 'error', rows: [] })
      })
    return () => { active = false }
  }, [isClubBoard, period])

  // The season end sits in the header of every multiplayer board.
  useEffect(() => {
    let active = true
    if (!isMultiplayer) return () => { active = false }
    void fetchMultiplayerSeasonWindow().then((result) => {
      if (active && result.ok) setCurrentSeasonEndsAt(result.seasonEndsAt)
    }).catch(() => {})
    return () => { active = false }
  }, [isMultiplayer, seasonRolloverVersion])

  // The Passport card reads the current season on both modes. The stamps and the miles arrive
  // together, so the card never shows the stamps and then the level. A failed read of the miles (a
  // server without them answers with an error) leaves the card of the stamps.
  useEffect(() => {
    let active = true
    if (!auth.isRegistered) {
      setPassport({ status: 'idle', rows: [], pass: null })
      return () => { active = false }
    }
    setPassport({ status: 'loading', rows: [], pass: null })
    void Promise.all([
      fetchMultiplayerPassport(),
      fetchMultiplayerPass().then((result) => (result.ok ? result.pass : null)).catch(() => null),
    ]).then(([result, pass]) => {
      if (!active) return
      setPassport(result.ok
        ? { status: 'ready', rows: result.rows, pass }
        : { status: result.error === 'cloud-disabled' ? 'ready' : 'error', rows: [], pass })
    }).catch(() => {
      if (active) setPassport({ status: 'error', rows: [], pass: null })
    })
    return () => { active = false }
  }, [auth.isRegistered, auth.userId, seasonRolloverVersion])

  const showLeagues = Boolean(onLeagues)
  useEffect(() => {
    let active = true
    if (!showLeagues || !auth.isRegistered) {
      setLeagues({ status: 'idle', leagues: [] })
      return () => { active = false }
    }
    setLeagues({ status: 'loading', leagues: [] })
    void fetchMyMultiplayerLeagues().then((result) => {
      if (!active) return
      setLeagues(result.ok ? { status: 'ready', leagues: result.leagues } : { status: 'error', leagues: [] })
    }).catch(() => {
      if (active) setLeagues({ status: 'error', leagues: [] })
    })
    return () => { active = false }
  }, [showLeagues, auth.isRegistered, auth.userId])

  // One request per account and season. A return to the multiplayer tab keeps the loaded table.
  const ownSeriesKey = seriesCaller ? `${seriesCaller}:${seasonRolloverVersion}` : null
  const loadedSeriesKey = useRef<string | null>(null)
  useEffect(() => {
    if (!ownSeriesKey || !seriesCaller) return
    if (loadedSeriesKey.current === ownSeriesKey) return
    loadedSeriesKey.current = ownSeriesKey
    let active = true
    let settled = false
    setOwnSeries({ status: 'loading', table: null })
    void fetchMultiplayerSeriesTable(null, seriesCaller, MULTIPLAYER_SERIES_D_LIMIT)
      .then((result) => {
        settled = true
        if (!active) return
        setOwnSeries(result.ok ? { status: 'ready', table: result.table } : { status: 'error', table: null })
      })
      .catch(() => {
        settled = true
        if (active) setOwnSeries({ status: 'error', table: null })
      })
    return () => {
      active = false
      // A request that did not finish runs again on the next visit.
      if (!settled && loadedSeriesKey.current === ownSeriesKey) loadedSeriesKey.current = null
    }
  }, [ownSeriesKey, seriesCaller])

  useEffect(() => {
    if (!isHeadToHead) {
      setHeadToHead({ status: 'idle', rows: [] })
      return
    }
    if (!auth.isRegistered) {
      setHeadToHead({ status: 'ready', rows: [] })
      setOpponentKey(null)
      return
    }
    let active = true
    setHeadToHead({ status: 'loading', rows: [] })
    void fetchMultiplayerHeadToHead(period)
      .then((result) => {
        if (!active) return
        if (!result.ok) {
          setHeadToHead({ status: 'error', rows: [] })
          return
        }
        setHeadToHead({ status: 'ready', rows: result.rows })
        setOpponentKey((current) => result.rows.some((row) => row.opponent_key === current)
          ? current
          : result.rows[0]?.opponent_key ?? null)
      })
      .catch(() => {
        if (active) setHeadToHead({ status: 'error', rows: [] })
      })
    return () => { active = false }
  }, [isHeadToHead, period, auth.isRegistered])

  useEffect(() => {
    if (!trackedModeChange.current) {
      trackedModeChange.current = true
      return
    }
    trackScreen('ranking', getLang(), { rankingMode: mode })
  }, [mode])

  const selectMode = (nextMode: OverallRankingMode) => {
    if (nextMode === mode) return
    setPage(0)
    setMode(nextMode)
  }

  const selectPeriod = (nextPeriod: OverallRankingPeriod) => {
    if (nextPeriod === period) return
    setPage(0)
    setPeriod(nextPeriod)
  }

  const selectDailyView = (nextView: DailyView) => {
    if (nextView === dailyView) return
    setPage(0)
    setDailyView(nextView)
  }

  const selectMultiplayerView = (nextView: MultiplayerView) => {
    if (nextView === multiplayerView) return
    setPage(0)
    setMultiplayerView(nextView)
  }

  const selectSeasonView = (nextView: SeasonView) => {
    if (nextView === seasonView) return
    setPage(0)
    setSeasonView(nextView)
  }

  const canGoPrevious = page > 0 && state.status !== 'loading'
  const canGoNext = state.status === 'ready' && rankingHasNextPage(state.rows.length, offset)
  const selectedHeadToHead = headToHead.rows.find((row) => row.opponent_key === opponentKey) ?? null
  const seasonRowEnd = (state.rows.find(isMultiplayerSeasonRow) as MultiplayerSeasonRankingRow | undefined)?.season_ends_at
  const seriesTable = ownSeries?.table ?? null
  const currentSeasonEndTimestamp = currentSeasonEndsAt ?? seriesTable?.seasonEndsAt ?? passport.rows[0]?.season_ends_at ?? passport.pass?.seasonEndsAt
  const seasonEndTimestamp = seasonView === 'previous' && isSeasonBoard
    ? seasonRowEnd
    : currentSeasonEndTimestamp ?? seasonRowEnd
  const seasonEnd = multiplayerSeasonLastDay(seasonEndTimestamp, 'short')
  const currentSeasonEnd = multiplayerSeasonLastDay(currentSeasonEndTimestamp, 'short')
  const seasonNumber = seriesTable?.seasonNumber ?? null
  const seasonTurnover = multiplayerSeasonTurnoverNote(currentSeasonEndTimestamp, seasonNumber)
  const ownRow = auth.userId
    ? [state.ownRow, ...state.rows].find((row) => row?.user_id === auth.userId) ?? null
    : null
  const seriesStanding = seriesTable ? multiplayerSeriesStanding(seriesTable) : null
  // Retrospecto and the club board rank no player, so the side card shows no place there.
  const boardRanksPlayers = !isHeadToHead && !isClubBoard && !isWeekendBoard
  const ownPlace = !boardRanksPlayers
    ? null
    : isSeriesBoard
      ? seriesStanding?.position != null && seriesTable?.caller
        ? { rank: seriesStanding.position, score: fmtNum(seriesTable.caller.totalPoints) }
        : null
      : ownRow
        ? { rank: ownRow.rank, score: numberCell(rankingTotal(ownRow)) }
        : null
  const freeAttempts = multiplayerDailyAttemptLimit(false)
  const memberAttempts = multiplayerDailyAttemptLimit(true)
  const identityFor = (row: RankingRow) => rankingIdentity(row, auth.userId, isSeasonBoard, detailColumn?.cell(row))
  const hasPodium = page === 0
  const podiumRows = hasPodium ? state.rows.slice(0, 3) : []
  const tableRows = hasPodium ? state.rows.slice(3) : state.rows
  const playAction = isMultiplayer ? onMultiplayer : onPlayDaily
  const signIn = () => { auth.wakeAuth(); onSignIn?.() }

  useEffect(() => {
    if (!isSeasonBoard || !currentSeasonEndsAt) return
    const rolloverAt = Date.parse(currentSeasonEndsAt)
    if (!Number.isFinite(rolloverAt)) return
    const delay = rolloverAt - Date.now()
    if (delay <= 0) return
    const timer = window.setTimeout(() => {
      setPage(0)
      setSeasonRolloverVersion((version) => version + 1)
    }, delay + 250)
    return () => window.clearTimeout(timer)
  }, [isSeasonBoard, currentSeasonEndsAt])

  const podiumDetail = (row: RankingRow): ReactNode => {
    const person = identityFor(row)
    return (
      <>
        {person.series && <MultiplayerSeriesChip series={person.series} />}
        {detailColumn && (
          <span className="ranking-podium-stat">
            <span className="ranking-podium-stat-label">{detailColumn.header}</span>{' '}
            <span className="ranking-podium-stat-value">{detailColumn.cell(row)}</span>
          </span>
        )}
      </>
    )
  }

  const headLine: ReactNode = isWeekendBoard ? <p className="ranking-head-line">{L('Liga do Fim de Semana · campeão geral', 'Weekend League · overall champion', 'Liga del Fin de Semana · campeón general')}</p> : isMultiplayer
    ? (
      <p className="ranking-head-line">
        {seasonNumber
          ? L(`Temporada ${seasonNumber}`, `Season ${seasonNumber}`, `Temporada ${seasonNumber}`)
          : L('Temporada atual', 'Current season', 'Temporada actual')}
        {currentSeasonEnd && ` · ${L(`até ${currentSeasonEnd}`, `until ${currentSeasonEnd}`, `hasta ${currentSeasonEnd}`)}`}
        {seasonTurnover && ` · ${seasonTurnover}`}
      </p>
    )
    : classicChampion && (
      <p className="ranking-head-line ranking-classic-champion">
        🏆 {L('Campeão da era clássica', 'Classic era champion', 'Campeón de la era clásica')}:{' '}
        <strong>{classicChampion.display_name}</strong> · {fmtNum(classicChampion.total_points)}{' '}
        {L('pontos', 'points', 'puntos')}
      </p>
    )

  return (
    <main className="ranking-screen">
      <BackButton className="ranking-back" onClick={onBack} />

      <header className="ranking-head">
        <h1 className="display ranking-title">{L('Ranking', 'Ranking', 'Ranking')}</h1>
        {headLine}
      </header>

      <div className="ranking-mode-tabs" role="tablist" aria-label={L('Modo do ranking', 'Ranking mode', 'Modo del ranking')}>
        {RANKING_MODES.map((option) => (
          <button
            key={option}
            type="button"
            role="tab"
            aria-selected={mode === option}
            className={`ranking-mode-pill ${mode === option ? 'active' : ''}`}
            onClick={() => selectMode(option)}
          >
            <span className="ranking-mode-kicker" aria-hidden="true">{modeKicker(option, seasonNumber)}</span>
            <span className="ranking-mode-name">{modeLabel(option)}</span>
          </button>
        ))}
      </div>

      <div className="ranking-subbar">
        {!isMultiplayer && (
          <div className="ranking-board-tabs" role="tablist" aria-label={L('Ranking do Desafio do Dia', 'Daily Challenge leaderboard', 'Ranking del Desafío del Día')}>
            {DAILY_VIEWS.map((option) => (
              <button
                key={option}
                type="button"
                role="tab"
                aria-selected={dailyView === option}
                className={`ranking-board-pill ${dailyView === option ? 'active' : ''}`}
                onClick={() => selectDailyView(option)}
              >
                {dailyViewLabel(option)}
              </button>
            ))}
          </div>
        )}

        {isMultiplayer && (
          <div className="ranking-board-tabs" role="tablist" aria-label={L('Ranking multiplayer', 'Multiplayer leaderboard', 'Ranking multijugador')}>
            {MULTIPLAYER_VIEWS.map((option) => (
              <button
                key={option}
                type="button"
                role="tab"
                aria-selected={multiplayerView === option}
                className={`ranking-board-pill ${multiplayerView === option ? 'active' : ''}`}
                onClick={() => selectMultiplayerView(option)}
              >
                {multiplayerViewLabel(option)}
              </button>
            ))}
          </div>
        )}

        <div className="ranking-subbar-tools">
          {isSeasonBoard && (
            <div className="ranking-period-tabs ranking-segmented ranking-season-history-tabs" role="tablist" aria-label={L('Temporada atual ou encerrada', 'Current or closed season', 'Temporada actual o cerrada')}>
              <button
                type="button"
                role="tab"
                aria-selected={seasonView === 'current'}
                className={`ranking-period-pill ${seasonView === 'current' ? 'active' : ''}`}
                onClick={() => selectSeasonView('current')}
              >
                {L('Atual', 'Current', 'Actual')}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={seasonView === 'previous'}
                className={`ranking-period-pill ${seasonView === 'previous' ? 'active' : ''}`}
                onClick={() => selectSeasonView('previous')}
              >
                {L('Encerrada', 'Closed', 'Cerrada')}
              </button>
            </div>
          )}

          {(supportsPeriod || (isMultiplayer && multiplayerView === 'stats')) && <div className="ranking-filters">
            {isMultiplayer && multiplayerView === 'stats' && (
              <RankingSelect
                label={L('Estatística', 'Stat', 'Estadística')}
                value={statsBoard}
                options={MULTIPLAYER_STATS_BOARDS.map((id) => ({ id, label: multiplayerBoardLabel(id) }))}
                onChange={(next) => {
                  setPage(0)
                  setStatsBoard(next as MultiplayerStatsBoard)
                }}
              />
            )}
            {isMultiplayer && multiplayerView === 'stats' && statsBoard === 'competition' && (
              <RankingSelect
                label={L('Competição', 'Competition', 'Competición')}
                value={competition}
                options={MULTIPLAYER_RANKING_COMPETITIONS.map((id) => ({ id, label: multiplayerCompetitionLabel(id) }))}
                onChange={(next) => {
                  setPage(0)
                  setCompetition(next as MultiplayerCompetition)
                }}
              />
            )}
            {supportsPeriod && (
              <div className="ranking-period-tabs ranking-segmented ranking-period-switch" role="tablist" aria-label={L('Período', 'Period', 'Período')}>
                {RANKING_WINDOW_PERIODS.map((id) => (
                  <button
                    key={id}
                    type="button"
                    role="tab"
                    aria-selected={period === id}
                    className={`ranking-period-pill ${period === id ? 'active' : ''}`}
                    onClick={() => selectPeriod(id)}
                  >
                    {periodLabel(id)}
                  </button>
                ))}
              </div>
            )}
          </div>}
        </div>
      </div>

      <div className="ranking-layout">
        <div className="ranking-main">
          {isMultiplayer && multiplayerView === 'daily' && (
            <section className="paper-panel multiplayer-daily-ranking-summary" aria-label={L('Arena do Dia', 'Arena of the Day', 'Arena del Día')}>
              <strong>⚡ {L(`Arena #${dailyChallenge.number}`, `Arena #${dailyChallenge.number}`, `Arena #${dailyChallenge.number}`)}</strong>
              <span>{multiplayerCompetitionLabel(dailyChallenge.competition)} · {dailyChallenge.formationId} · {L(
                `melhor do dia soma na quinzena · ${freeAttempts} tentativas, ${memberAttempts} para membros`,
                `daily best adds to the fortnight · ${freeAttempts} attempts, ${memberAttempts} for members`,
                `el mejor diario suma en la quincena · ${freeAttempts} intentos, ${memberAttempts} para miembros`,
              )}</span>
              <span className="multiplayer-daily-ranking-windows">{L(
                `Janelas: ${multiplayerDailyScheduleLabel('pt')} (horário de Brasília)`,
                `Windows: ${multiplayerDailyScheduleLabel('en')} (Brasília time)`,
                `Franjas: ${multiplayerDailyScheduleLabel('es')} (hora de Brasilia)`,
              )}</span>
            </section>
          )}

          {isSeasonBoard && seasonView === 'previous' && (
            <p className="daily-ranking-note ranking-season-archive-note">
              {seasonEnd
                ? L(`Temporada encerrada em ${seasonEnd}.`, `Season closed on ${seasonEnd}.`, `Temporada cerrada el ${seasonEnd}.`)
                : L('Temporada encerrada.', 'Season closed.', 'Temporada cerrada.')}
            </p>
          )}

          {isWeekendBoard ? <WeekendLeagueRanking userId={auth.userId} /> : isSeriesBoard ? (
            // A new account gets a new board, so the série tab and the status card start again.
            <MultiplayerSeriesBoard
              key={auth.userId ?? 'anonymous'}
              onSignIn={onSignIn}
              onOpenProfile={onOpenProfile}
              callerTable={seriesCaller ? ownSeries ?? { status: 'loading', table: null } : undefined}
            />
          ) : (
          <section className="ranking-board" aria-live="polite">
            <div className="daily-leaderboard-head ranking-board-head">
              <strong>
                {modeLabel(mode)} · {isMultiplayer
                  ? multiplayerBoardLabel(multiplayerBoard)
                  : isClubBoard ? `${dailyViewLabel('clubs')} · ${periodLabel(period)}` : periodLabel(period)}
                {isSeasonBoard && seasonView === 'previous'
                  ? ` · ${L('Encerrada', 'Closed', 'Cerrada')}`
                  : isMultiplayer && supportsPeriod ? ` · ${periodLabel(period)}` : ''}
              </strong>
              <RankingExplainer variant={rankingExplainerVariant(mode, multiplayerBoard)} />
            </div>

            {isClubBoard ? (
              clubRanking.status === 'error' ? (
                <p className="daily-ranking-note">{L('Ranking indisponível agora.', 'Leaderboard unavailable right now.', 'Ranking no disponible ahora.')}</p>
              ) : clubRanking.status !== 'ready' ? (
                <AppLoadingNote rows={8} className="daily-ranking-note">{L('Carregando ranking...', 'Loading leaderboard...', 'Cargando ranking...')}</AppLoadingNote>
              ) : clubRanking.rows.length > 0 ? (
                <RankingTable
                  columns={clubRankingColumns()}
                  rows={clubRanking.rows}
                  rowKey={(row) => row.club_id}
                  identity={clubIdentity}
                  className="ranking-club-table"
                  avatars={false}
                />
              ) : (
                <p className="daily-ranking-note">
                  {L('Nenhum time pontuou neste período ainda.', 'No club has scored in this period yet.', 'Ningún equipo sumó puntos en este período todavía.')}
                </p>
              )
            ) : isHeadToHead ? (
              !auth.isRegistered ? (
                <p className="daily-ranking-note">
                  {L('Entre para ver seus confrontos.', 'Sign in to see your matchups.', 'Entra para ver tus enfrentamientos.')}
                </p>
              ) : headToHead.status === 'loading' ? (
                <AppLoadingNote rows={4} className="daily-ranking-note">{L('Carregando retrospecto...', 'Loading record...', 'Cargando historial...')}</AppLoadingNote>
              ) : headToHead.status === 'error' ? (
                <p className="daily-ranking-note">{L('Retrospecto indisponível agora.', 'Head-to-head unavailable right now.', 'Historial no disponible ahora.')}</p>
              ) : headToHead.rows.length === 0 ? (
                <p className="daily-ranking-note">
                  {L('Você ainda não enfrentou outro jogador humano neste período.', 'You have not faced another human player in this period yet.', 'Aún no enfrentaste a otro jugador humano en este período.')}
                </p>
              ) : (
                <>
                  <RankingSelect
                    label={L('Escolha um jogador', 'Choose a player', 'Elige un jugador')}
                    value={opponentKey ?? ''}
                    options={headToHead.rows.map((row) => ({
                      id: row.opponent_key,
                      label: `${row.display_name} · ${fmtNum(row.encounters)} ${L('confrontos', 'matchups', 'enfrentamientos')}`,
                    }))}
                    onChange={(next) => setOpponentKey(next)}
                  />
                  {selectedHeadToHead && <MultiplayerHeadToHeadRecord row={selectedHeadToHead} />}
                </>
              )
            ) : state.status === 'loading' ? (
              <AppLoadingNote rows={8} className="daily-ranking-note">{L('Carregando ranking...', 'Loading leaderboard...', 'Cargando ranking...')}</AppLoadingNote>
            ) : state.status === 'error' ? (
              <p className="daily-ranking-note">{L('Ranking indisponível agora.', 'Leaderboard unavailable right now.', 'Ranking no disponible ahora.')}</p>
            ) : state.rows.length > 0 ? (
              <>
                <RankingPodium
                  rows={podiumRows}
                  rowKey={(row) => row.user_id}
                  identity={identityFor}
                  score={(row) => numberCell(rankingTotal(row))}
                  detail={podiumDetail}
                  onOpenProfile={onOpenProfile}
                />
                {(tableRows.length > 0 || state.ownRow) && (
                  <RankingTable
                    columns={columns}
                    rows={tableRows}
                    rowKey={(row) => row.user_id}
                    identity={identityFor}
                    onOpenProfile={onOpenProfile}
                    ownRow={state.ownRow}
                  />
                )}
              </>
            ) : (
              <>
                <p className="daily-ranking-note">
                  {isMultiplayer && multiplayerView === 'daily'
                    ? L('A Arena de hoje ainda espera o primeiro resultado.', 'Today’s Arena is waiting for its first result.', 'La Arena de hoy espera su primer resultado.')
                    : isSeasonBoard && seasonView === 'previous'
                      ? L('A primeira temporada ainda não encerrou.', 'The first season has not closed yet.', 'La primera temporada aún no terminó.')
                      : isSeasonBoard
                        ? L('A temporada está esperando a primeira campanha.', 'The season is waiting for its first campaign.', 'La temporada espera su primera campaña.')
                        : !isMultiplayer && period === 'all'
                          ? L('A nova era começa hoje.', 'The new era starts today.', 'La nueva era empieza hoy.')
                          : L('Ninguém entrou no ranking ainda.', 'No one is ranked yet.', 'Nadie entró al ranking todavía.')}
                </p>
                {state.ownRow && (
                  <RankingTable
                    columns={columns}
                    rows={[]}
                    rowKey={(row) => row.user_id}
                    identity={identityFor}
                    onOpenProfile={onOpenProfile}
                    ownRow={state.ownRow}
                  />
                )}
              </>
            )}

            {auth.cloudEnabled && !auth.isRegistered && (
              <button
                type="button"
                className="link-btn daily-ranking-signin ranking-signin"
                onClick={signIn}
              >
                {isHeadToHead
                  ? L('Entre para ver seu retrospecto.', 'Sign in to see your head-to-head record.', 'Entra para ver tu historial.')
                  : isMultiplayer
                    ? L('Entre para aparecer no ranking depois da sua sala.', 'Sign in to appear in the leaderboard after your room.', 'Entra para aparecer en el ranking después de tu sala.')
                    : L('Entre para aparecer no ranking depois da sua campanha.', 'Sign in to appear in the leaderboard after your run.', 'Entra para aparecer en el ranking después de tu campaña.')}
              </button>
            )}

            {!isHeadToHead && !isClubBoard && <div className="daily-ranking-controls daily-ranking-footer ranking-pager">
              <button
                type="button"
                className="daily-ranking-action"
                onClick={() => setPage((current) => current - 1)}
                disabled={!canGoPrevious}
              >
                {L('← anterior', '← previous', '← anterior')}
              </button>
              <span className="daily-ranking-page">
                <span>{L(`página ${page + 1}`, `page ${page + 1}`, `página ${page + 1}`)}</span>
                <span className="ranking-pager-size"> · {L(`${OVERALL_RANKING_LIMIT} por página`, `${OVERALL_RANKING_LIMIT} per page`, `${OVERALL_RANKING_LIMIT} por página`)}</span>
              </span>
              <button
                type="button"
                className="daily-ranking-action"
                onClick={() => setPage((current) => current + 1)}
                disabled={!canGoNext}
              >
                {L('próxima →', 'next →', 'siguiente →')}
              </button>
            </div>}
          </section>
          )}
        </div>

        <aside className="ranking-side" aria-label={L('Seu resumo', 'Your summary', 'Tu resumen')}>
          <RankingOwnCard
            signedIn={auth.isRegistered}
            showsPlace={boardRanksPlayers}
            rank={ownPlace?.rank ?? null}
            score={ownPlace?.score ?? null}
            unit={scoreUnit(mode, multiplayerBoard)}
            seriesStanding={isMultiplayer && auth.isRegistered ? seriesStanding : null}
            onSignIn={auth.cloudEnabled ? signIn : undefined}
          />
          <RankingPassportCard
            rows={passport.rows}
            status={passport.status}
            signedIn={auth.isRegistered}
            seasonEnd={currentSeasonEnd}
            pass={passport.pass}
            onOpen={onPassport}
          />
          {onLeagues && (
            <RankingLeaguesCard
              signedIn={auth.isRegistered}
              status={leagues.status}
              leagues={leagues.leagues}
              onOpen={onLeagues}
            />
          )}
          {(isMultiplayer ? onMultiplayer || onMedals : onPlayDaily) && (
            <section className="ranking-cta-row" aria-label={L('Jogar agora', 'Play now', 'Jugar ahora')}>
              {isMultiplayer ? (
                <>
                  {onMultiplayer && (
                    <button type="button" className="btn green ranking-play" onClick={onMultiplayer}>
                      {L('Jogar multiplayer', 'Play multiplayer', 'Jugar multijugador')} →
                    </button>
                  )}
                  {onMedals && (
                    <button type="button" className="btn mini ghost ranking-medals" onClick={onMedals}>
                      {L('Minhas medalhas', 'My medals', 'Mis medallas')}
                    </button>
                  )}
                </>
              ) : onPlayDaily && (
                <button type="button" className="btn green ranking-play" onClick={onPlayDaily}>
                  {L('Jogar o Desafio do Dia', 'Play the Daily Challenge', 'Jugar el Desafío del Día')} →
                </button>
              )}
            </section>
          )}
        </aside>
      </div>

      {playAction && (
        <div className="ranking-mobile-bar">
          <p className="ranking-mobile-bar-copy">
            <span>{L('Sua posição', 'Your place', 'Tu posición')}</span>
            <strong>{ownPlace ? `#${fmtNum(ownPlace.rank)} · ${ownPlace.score}` : '—'}</strong>
          </p>
          <button type="button" className="ranking-mobile-bar-play" onClick={playAction}>
            {L('Jogar →', 'Play →', 'Jugar →')}
          </button>
        </div>
      )}
    </main>
  )
}
