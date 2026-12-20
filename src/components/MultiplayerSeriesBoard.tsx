import { useEffect, useState } from 'react'
import { useAuth } from '../authContext'
import { fmtNum, L } from '../i18n'
import {
  fetchMultiplayerSeriesTable,
  MULTIPLAYER_SERIES,
  MULTIPLAYER_SERIES_D_LIMIT,
  multiplayerSeasonLastDay,
  multiplayerSeriesBoardLabel,
  multiplayerSeriesLabel,
  multiplayerSeriesMark,
  multiplayerSeriesMovementLabel,
  multiplayerSeriesPlaceLabel,
  multiplayerSeriesStanding,
  multiplayerSeriesText,
  multiplayerSeriesWord,
  multiplayerSeriesZoneLabel,
  multiplayerSeriesZoneLine,
  multiplayerSeriesZoneRule,
  multiplayerSeriesZeroPointsRule,
  splitMultiplayerSeriesRows,
  type MultiplayerSeries,
  type MultiplayerSeriesRow,
  type MultiplayerSeriesStanding,
  type MultiplayerSeriesTable,
  type MultiplayerSeriesZone,
} from '../multiplayerSeries'
import { multiplayerRoomsPlayedLabel, multiplayerSeasonPointsLabel } from '../overallRanking'
import { RankingTable, type RankingTableColumn } from './RankingTable'
import { rankingFrameIdentity, type RankingTableIdentity } from './rankingFrameIdentity'
import './MultiplayerSeriesBoard.css'
import './MultiplayerSeriesStatus.css'
import { AppLoadingNote } from './appShell/AppKit'

// The Divisões board of the multiplayer Ranking. It shows one divisão table with its two zones,
// and a status card that tells the signed-in player where they stand.

/** The last table stays during a load, so the header and the tabs do not jump. */
export type MultiplayerSeriesLoad = {
  status: 'loading' | 'ready' | 'error'
  table: MultiplayerSeriesTable | null
}

interface Props {
  onSignIn?: () => void
  onOpenProfile?: (userKey: string) => void
  /**
   * The caller's own divisão, loaded by the Ranking screen for its side card. The board shows it
   * and skips its own first request. A click on a divisão tab loads that divisão as before.
   */
  callerTable?: MultiplayerSeriesLoad
}

// Arrows and text mark the zones, so the zones never depend on color alone.
const ZONE_ARROWS: Record<MultiplayerSeriesZone, string> = { promotion: '▲', relegation: '▼' }
const ZONES: MultiplayerSeriesZone[] = ['promotion', 'relegation']

function seriesColumns(): RankingTableColumn<MultiplayerSeriesRow>[] {
  return [
    {
      key: 'score',
      header: multiplayerSeasonPointsLabel(),
      cell: (row) => <strong>{fmtNum(row.totalPoints)}</strong>,
    },
    {
      key: 'rooms',
      header: multiplayerRoomsPlayedLabel(),
      cell: (row) => fmtNum(row.roomsPlayed),
    },
  ]
}

function ZoneMark({ zone, series }: { zone: MultiplayerSeriesZone; series: MultiplayerSeries }) {
  return (
    <span className="multiplayer-series-zone" data-zone={zone}>
      <span aria-hidden="true">{ZONE_ARROWS[zone]}</span>
      <span className="multiplayer-series-zone-text">{multiplayerSeriesZoneLabel(zone, series)}</span>
    </span>
  )
}

function seriesIdentity(row: MultiplayerSeriesRow, series: MultiplayerSeries): RankingTableIdentity {
  return {
    rank: row.position,
    displayName: row.displayName,
    userKey: row.userKey,
    isMember: row.isMember,
    isCurrentUser: row.isCaller,
    ...rankingFrameIdentity(row),
    extra: row.zone ? <ZoneMark zone={row.zone} series={series} /> : undefined,
  }
}

function zoneRowClass(row: MultiplayerSeriesRow): string | null {
  return row.zone ? `is-series-${row.zone}` : null
}

function SeriesTable({
  series,
  rows,
  callerRow,
  onOpenProfile,
}: {
  series: MultiplayerSeries
  rows: MultiplayerSeriesRow[]
  /** The Divisão D caller outside the top rows. It stays at the bottom of the box. */
  callerRow: MultiplayerSeriesRow | null
  onOpenProfile?: (userKey: string) => void
}) {
  return (
    <RankingTable
      columns={seriesColumns()}
      rows={rows}
      rowKey={(row) => row.userId}
      identity={(row) => seriesIdentity(row, series)}
      rowClassName={zoneRowClass}
      onOpenProfile={onOpenProfile}
      className="multiplayer-series-table"
      ownRow={callerRow}
    />
  )
}

function SeriesStatus({ standing }: { standing: MultiplayerSeriesStanding }) {
  const movement = multiplayerSeriesMovementLabel(standing)
  const zoneLine = multiplayerSeriesZoneLine(standing)
  const movementArrow = standing.movement === 'promoted' ? '▲' : standing.movement === 'relegated' ? '▼' : null
  return (
    <div className="multiplayer-series-status" data-zone={standing.zone ?? 'none'}>
      <p className="multiplayer-series-place">{multiplayerSeriesPlaceLabel(standing)}</p>
      {movement && (
        <span className="multiplayer-series-movement" data-movement={standing.movement ?? undefined}>
          {movementArrow && <span aria-hidden="true">{movementArrow}</span>}
          {movement}
        </span>
      )}
      {standing.position === null && (
        <p className="multiplayer-series-hint">
          {L(
            'Termine uma sala válida pra entrar na tabela.',
            'Finish an eligible room to enter the table.',
            'Termina una sala válida para entrar en la tabla.',
          )}
        </p>
      )}
      {zoneLine && (
        <p className="multiplayer-series-zone-line">
          {standing.zone && <span aria-hidden="true">{ZONE_ARROWS[standing.zone]} </span>}
          {zoneLine}
        </p>
      )}
    </div>
  )
}

/** The table of the visible divisão, with its legend and the caller row outside the top rows. */
function SeriesBody({
  table,
  onOpenProfile,
}: {
  table: MultiplayerSeriesTable
  onOpenProfile?: (userKey: string) => void
}) {
  const labels = { serie: multiplayerSeriesLabel(table.series) }
  const { rows, callerRow } = splitMultiplayerSeriesRows(table, MULTIPLAYER_SERIES_D_LIMIT)
  const rules: { key: string; zone: MultiplayerSeriesZone; rule: string }[] = ZONES.flatMap((zone) => {
    const spots = zone === 'promotion' ? table.promotionSpots : table.relegationSpots
    const extra = zone === 'promotion' ? table.extraPromotionSpots : 0
    const rule = spots > 0 ? multiplayerSeriesZoneRule(zone, table.series, extra) : null
    return rule ? [{ key: zone, zone, rule }] : []
  })
  const zeroPointsRule = table.relegationSpots > 0 ? multiplayerSeriesZeroPointsRule(table.series) : null
  if (zeroPointsRule) rules.push({ key: 'zero-points', zone: 'relegation', rule: zeroPointsRule })
  return (
    <>
      {rules.length > 0 && (
        <p className="multiplayer-series-legend">
          {rules.map(({ key, zone, rule }) => (
            <span key={key} data-zone={zone}>
              <span aria-hidden="true">{ZONE_ARROWS[zone]}</span> {rule}
            </span>
          ))}
        </p>
      )}
      {rows.length > 0 ? (
        <SeriesTable series={table.series} rows={rows} callerRow={callerRow} onOpenProfile={onOpenProfile} />
      ) : (
        <p className="daily-ranking-note">
          {table.series === 'D'
            ? multiplayerSeriesText('Ninguém pontuou na {serie} ainda.', 'No one in {serie} has scored yet.', 'Nadie sumó puntos en la {serie} todavía.', labels)
            : multiplayerSeriesText('Ninguém na {serie} ainda.', 'No one in {serie} yet.', 'Nadie en la {serie} todavía.', labels)}
        </p>
      )}
      {table.series === 'D' && rows.length > 0 && table.size > rows.length && (
        <p className="daily-ranking-note multiplayer-series-top-note">
          {L(
            `Os ${fmtNum(rows.length)} primeiros de ${fmtNum(table.size)} jogadores.`,
            `Top ${fmtNum(rows.length)} of ${fmtNum(table.size)} players.`,
            `Los ${fmtNum(rows.length)} primeros de ${fmtNum(table.size)} jugadores.`,
          )}
        </p>
      )}
    </>
  )
}

export function MultiplayerSeriesBoard({ onSignIn, onOpenProfile, callerTable }: Props) {
  const auth = useAuth()
  const caller = auth.isRegistered ? auth.userId : null
  // Null asks the server for the caller's divisão, or Divisão A without a caller.
  const [requested, setRequested] = useState<MultiplayerSeries | null>(null)
  const [load, setLoad] = useState<MultiplayerSeriesLoad>({ status: 'loading', table: null })
  // The last table of the caller's own divisão. The status card reads its size and its promotion zone.
  const [ownTable, setOwnTable] = useState<MultiplayerSeriesTable | null>(null)
  // A click on the tab that failed loads it again.
  const [retry, setRetry] = useState(0)
  // Until the player picks a divisão, the board shows the table that the Ranking screen loaded.
  const shared = requested === null ? callerTable : undefined
  const usesShared = shared !== undefined

  useEffect(() => {
    if (usesShared) return
    let active = true
    setLoad((current) => ({ status: 'loading', table: current.table }))
    void fetchMultiplayerSeriesTable(requested, caller, MULTIPLAYER_SERIES_D_LIMIT)
      .then((result) => {
        if (!active) return
        if (!result.ok) {
          setLoad((current) => ({ status: 'error', table: current.table }))
          return
        }
        setLoad({ status: 'ready', table: result.table })
        if (result.table.caller?.series === result.table.series) setOwnTable(result.table)
      })
      .catch(() => {
        if (active) setLoad((current) => ({ status: 'error', table: current.table }))
      })
    return () => { active = false }
  }, [requested, caller, retry, usesShared])

  const current = shared ?? load
  const table = current.table
  const activeSeries = requested ?? table?.series ?? null
  const sharedOwnTable = callerTable?.table && callerTable.table.caller?.series === callerTable.table.series
    ? callerTable.table
    : null
  const standingSource = ownTable ?? sharedOwnTable ?? table
  const standing = auth.isRegistered && standingSource ? multiplayerSeriesStanding(standingSource) : null
  const seasonEnd = multiplayerSeasonLastDay(table?.seasonEndsAt)
  const seasonNumber = table?.seasonNumber ?? null

  const selectSeries = (next: MultiplayerSeries) => {
    const again = next === activeSeries
    if (again && current.status !== 'error') return
    // One render: the pressed tab and the loading note change together. The table on screen
    // stays until the new one arrives.
    setLoad({ status: 'loading', table })
    if (again && requested !== null) setRetry((count) => count + 1)
    else setRequested(next)
  }

  return (
    <section className="paper-panel multiplayer-series" aria-label={multiplayerSeriesBoardLabel()}>
      <div className="multiplayer-series-head">
        <div>
          <p className="kicker">
            {seasonNumber
              ? L(`Temporada ${seasonNumber}`, `Season ${seasonNumber}`, `Temporada ${seasonNumber}`)
              : L('Temporada atual', 'Current season', 'Temporada actual')}
          </p>
          <h2>{multiplayerSeriesBoardLabel()}</h2>
        </div>
        {seasonEnd && (
          <span className="multiplayer-series-deadline">
            {L(`até ${seasonEnd}`, `until ${seasonEnd}`, `hasta ${seasonEnd}`)}
          </span>
        )}
      </div>

      {!auth.isRegistered ? auth.cloudEnabled && (
        <button
          type="button"
          className="link-btn multiplayer-series-signin"
          onClick={() => { auth.wakeAuth(); onSignIn?.() }}
        >
          {L('Entre para ver sua divisão.', 'Sign in to see your division.', 'Entra para ver tu división.')}
        </button>
      ) : standing && <SeriesStatus standing={standing} />}

      {!table ? (
        <p className="daily-ranking-note">
          {current.status === 'error'
            ? L('Divisões indisponíveis agora.', 'Divisions unavailable right now.', 'Divisiones no disponibles ahora.')
            : L('Carregando divisões...', 'Loading divisions...', 'Cargando divisiones...')}
        </p>
      ) : !table.ready ? (
        <p className="daily-ranking-note multiplayer-series-pending">
          {seasonNumber && seasonNumber > 1
            ? L(
              `As divisões da Temporada ${seasonNumber} saem logo depois do fechamento da Temporada ${seasonNumber - 1}.`,
              `The Season ${seasonNumber} divisions come out right after Season ${seasonNumber - 1} closes.`,
              `Las divisiones de la Temporada ${seasonNumber} salen justo después del cierre de la Temporada ${seasonNumber - 1}.`,
            )
            : L(
              'As divisões saem logo depois do fechamento da temporada anterior.',
              'The divisions come out right after the previous season closes.',
              'Las divisiones salen justo después del cierre de la temporada anterior.',
            )}
        </p>
      ) : (
        <>
          <div
            className="multiplayer-series-tabs"
            role="group"
            aria-label={L('Escolha a divisão', 'Choose a division', 'Elige una división')}
          >
            {MULTIPLAYER_SERIES.map((series) => (
              <button
                key={series}
                type="button"
                aria-pressed={activeSeries === series}
                className="multiplayer-series-tab"
                data-series={series}
                onClick={() => selectSeries(series)}
              >
                <small>{multiplayerSeriesWord()}</small>{' '}
                <strong>{multiplayerSeriesMark(series)}</strong>
              </button>
            ))}
          </div>
          <div className="multiplayer-series-body" aria-live="polite">
            {current.status === 'loading' ? (
              <AppLoadingNote rows={6} className="daily-ranking-note">{L('Carregando divisão...', 'Loading division...', 'Cargando división...')}</AppLoadingNote>
            ) : current.status === 'error' ? (
              <p className="daily-ranking-note">{L('Divisão indisponível agora.', 'Division unavailable right now.', 'División no disponible ahora.')}</p>
            ) : (
              <SeriesBody table={table} onOpenProfile={onOpenProfile} />
            )}
          </div>
        </>
      )}
    </section>
  )
}
