import { L } from '../i18n'
import { onWeekendPodium, useWeekendLeague } from '../weekendLeague'
import type { WeekendRankingRow } from '../multiplayerClient'
import { useReviewPromptMoment } from '../reviewPrompt'
import { RankingPodium, RankingTable } from './RankingTable'
import { type RankingTableIdentity } from './rankingFrameIdentity'
import { AppLoadingNote } from './appShell/AppKit'

export function WeekendLeagueRanking({ userId }: { userId: string | null }) {
  const { event, rows, error, loaded } = useWeekendLeague()
  // The final result with the player on the podium: a good moment for the store review request.
  useReviewPromptMoment(onWeekendPodium(event, rows, userId) ? 'weekend_podium' : null, { key: event?.id })
  const identity = (row: WeekendRankingRow): RankingTableIdentity => ({ rank: row.rank, displayName: row.display_name, userKey: null, isMember: !!row.is_member, isPatron: !!row.is_patron, isCurrentUser: row.user_id === userId, sub: L(`${row.titles} títulos · ${row.rooms_played} salas`, `${row.titles} titles · ${row.rooms_played} rooms`, `${row.titles} títulos · ${row.rooms_played} salas`) })
  return <section className="ranking-board weekend-ranking-board" aria-live="polite">
    <div className="daily-leaderboard-head ranking-board-head"><strong>{L('Liga do Fim de Semana', 'Weekend League', 'Liga del Fin de Semana')}</strong></div>
    <p className="daily-ranking-note">{event?.settled_at ? L('Resultado final · campeão geral', 'Final result · overall champion', 'Resultado final · campeón general') : L('Ranking em andamento · pontos acumulados', 'Live ranking · cumulative points', 'Ranking en curso · puntos acumulados')}</p>
    <p className="daily-ranking-note">{L('Desempate: títulos, menos partidas, primeiro resultado e ID da conta.', 'Ties: titles, fewer games, earliest result, then account ID.', 'Desempate: títulos, menos partidas, primer resultado e ID de cuenta.')}</p>
    {error ? <p className="daily-ranking-note" role="alert">{L('Não foi possível atualizar o ranking. Tentando novamente…', 'Could not refresh the ranking. Retrying…', 'No se pudo actualizar el ranking. Reintentando…')}</p>
      : !loaded ? <AppLoadingNote rows={6} className="daily-ranking-note">{L('Carregando ranking…', 'Loading ranking…', 'Cargando ranking…')}</AppLoadingNote>
      : !rows.length ? <p className="daily-ranking-note">{L('Nenhum resultado pontuado ainda.', 'No scoring results yet.', 'Aún no hay resultados con puntos.')}</p>
      : <><RankingPodium rows={rows.slice(0, 3)} rowKey={row => row.user_id} identity={identity} score={row => `${row.total_points} pts`} />
        <RankingTable rows={rows} rowKey={row => row.user_id} identity={identity} columns={[
          { key: 'score', header: L('Pontos', 'Points', 'Puntos'), cell: row => row.total_points },
          { key: 'titles', header: L('Títulos', 'Titles', 'Títulos'), cell: row => row.titles },
          { key: 'rooms', header: L('Salas', 'Rooms', 'Salas'), cell: row => row.rooms_played },
        ]} /></>}
  </section>
}
