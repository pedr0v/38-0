import { fmtNum, L } from '../i18n'
import {
  multiplayerSeriesLabel,
  multiplayerSeriesMark,
  multiplayerSeriesMovementLabel,
  multiplayerSeriesPositionLabel,
  multiplayerSeriesStatusKind,
  multiplayerSeriesStatusLabel,
  multiplayerSeriesStatusLine,
  type MultiplayerSeries,
  type MultiplayerSeriesStanding,
} from '../multiplayerSeries'
import { useReviewPromptMoment } from '../reviewPrompt'
import './MultiplayerSeriesStatus.css'

// The séries replace the old point divisions. These two components show them on every screen:
// the chip marks a ranking row, and the status card tells the player where they are in their série.

/** The série mark of one ranking row: "B" in Portuguese, "2" in English and Spanish. */
export function MultiplayerSeriesChip({ series, className = '' }: { series: MultiplayerSeries; className?: string }) {
  const label = multiplayerSeriesLabel(series)
  return (
    <span className={`mp-series-chip ${className}`.trim()} data-series={series} title={label} aria-label={label}>
      {multiplayerSeriesMark(series)}
    </span>
  )
}

/**
 * The caller's série: the série, the position, the title or the zone, and the line that tells what
 * happens at the season end. The card reads the standing that multiplayer_series_table() returns.
 */
export function MultiplayerSeriesStatus({
  standing,
  points = null,
  showMovement = true,
  className = '',
}: {
  standing: MultiplayerSeriesStanding
  /** The season points of the caller. Null hides them. */
  points?: number | null
  showMovement?: boolean
  className?: string
}) {
  const kind = multiplayerSeriesStatusKind(standing)
  const line = multiplayerSeriesStatusLine(standing)
  const movement = showMovement ? multiplayerSeriesMovementLabel(standing) : null
  // The standing is always the player's own (multiplayerSeriesStanding reads the caller). A
  // promotion that closed the last season ("subiu da Divisão C", the acesso) is a good moment for
  // the store review request, where the card shows it.
  useReviewPromptMoment(movement && standing.movement === 'promoted' ? 'division_promotion' : null, { key: standing.seasonNumber })
  return (
    <div className={`mp-series-status is-${kind ?? 'unplaced'} ${className}`.trim()} data-series={standing.series}>
      <div className="mp-series-status-top">
        <span className="mp-series-status-name">{multiplayerSeriesLabel(standing.series)}</span>
        {kind && <span className={`mp-series-status-kind is-${kind}`}>{multiplayerSeriesStatusLabel(kind)}</span>}
      </div>
      <p className="mp-series-status-place">
        <strong>{multiplayerSeriesPositionLabel(standing)}</strong>
        {points !== null && <span> · {fmtNum(points)} {L('pts', 'pts', 'pts')}</span>}
      </p>
      {line && <p className="mp-series-status-line">{line}</p>}
      {movement && <p className="mp-series-status-movement">{movement}</p>}
    </div>
  )
}
