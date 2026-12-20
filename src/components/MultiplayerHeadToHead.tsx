import { useEffect, useState } from 'react'
import { useAuth } from '../authContext'
import { L } from '../i18n'
import {
  fetchMultiplayerHeadToHead,
  fmtNumOrDash,
  type MultiplayerHeadToHeadRow,
  type OverallRankingPeriod,
} from '../overallRanking'

export function MultiplayerHeadToHeadRecord({
  row,
  className = '',
}: {
  row: MultiplayerHeadToHeadRow
  className?: string
}) {
  return (
    <section className={`daily-ranking-own ranking-own multiplayer-head-to-head ${className}`.trim()}>
      <span>
        {L('Retrospecto contra', 'Record against', 'Historial contra')} <strong>{row.display_name}</strong>
        {row.is_member && <> · 👑</>}
      </span>
      <div className="ranking-table-wrap">
        <table className="ranking-table">
          <thead>
            <tr>
              <th scope="col">{L('jogos', 'matches', 'partidos')}</th>
              <th scope="col">{L('vitórias', 'wins', 'victorias')}</th>
              <th scope="col">{L('empates', 'draws', 'empates')}</th>
              <th scope="col">{L('derrotas', 'losses', 'derrotas')}</th>
              <th scope="col">{L('gols', 'goals', 'goles')}</th>
            </tr>
          </thead>
          <tbody>
            <tr className="ranking-row">
              <td><strong>{fmtNumOrDash(row.encounters)}</strong></td>
              <td>{fmtNumOrDash(row.wins)}</td>
              <td>{fmtNumOrDash(row.draws)}</td>
              <td>{fmtNumOrDash(row.losses)}</td>
              <td>{fmtNumOrDash(row.goals_for)}–{fmtNumOrDash(row.goals_against)}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>
  )
}

type HeadToHeadState =
  | { status: 'loading' }
  | { status: 'ready'; row: MultiplayerHeadToHeadRow | null }
  | { status: 'error' }

export function MultiplayerHeadToHead({
  opponentKey,
  opponentDisplayName,
  period = 'all',
  className,
}: {
  opponentKey: string | null | undefined
  opponentDisplayName: string
  period?: OverallRankingPeriod
  className?: string
}) {
  const auth = useAuth()
  const [state, setState] = useState<HeadToHeadState>({ status: 'loading' })

  useEffect(() => {
    if (!auth.isRegistered || !opponentKey) return
    let active = true
    setState({ status: 'loading' })
    void fetchMultiplayerHeadToHead(period, opponentKey, 1)
      .then((result) => {
        if (!active) return
        setState(result.ok ? { status: 'ready', row: result.rows[0] ?? null } : { status: 'error' })
      })
      .catch(() => {
        if (active) setState({ status: 'error' })
      })
    return () => { active = false }
  }, [auth.isRegistered, opponentKey, period])

  if (!auth.isRegistered || !opponentKey) return null
  if (state.status === 'loading') {
    return <p className={`daily-ranking-note ${className ?? ''}`.trim()}>{L('Carregando retrospecto...', 'Loading record...', 'Cargando historial...')}</p>
  }
  if (state.status === 'error') return null
  if (!state.row) {
    return (
      <p className={`daily-ranking-note ${className ?? ''}`.trim()}>
        {L(
          `Primeiro confronto contra ${opponentDisplayName}.`,
          `First match against ${opponentDisplayName}.`,
          `Primer partido contra ${opponentDisplayName}.`,
        )}
      </p>
    )
  }
  return <MultiplayerHeadToHeadRecord row={state.row} className={className} />
}
