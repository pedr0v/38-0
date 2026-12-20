import { MembershipBadge } from './MembershipBadge'
import { membershipBadgeTier } from './membershipBadgeTier'
import type { WeekendRankingRow } from '../multiplayerClient'
import { useState } from 'react'
import { L } from '../i18n'
import { isWeekendBlackEdition, onWeekendPodium, weekendChampionPix, weekendMemberChampionPix, weekendPointsMultiplier, type useWeekendLeague } from '../weekendLeague'
import { weekendBlackLabel, weekendDateLabel, weekendMultiplierPoints, weekendMultiplierRule, weekendPaidPlanRule, weekendPixPrize, weekendPixPrizes } from '../weekendEditionLabels'
import { weekendRotationNews } from '../weekendRotationLabels'
import { useReviewPromptMoment } from '../reviewPrompt'
import './WeekendLeague.css'

function LeagueName({ row }: { row: WeekendRankingRow }) {
  return <span className={`team-name-label ${row.is_member || row.is_patron ? 'is-member' : ''} ${row.is_patron ? 'is-patron' : ''}`}><span className="team-name-copy">{row.display_name}</span><MembershipBadge tier={membershipBadgeTier(row)} /></span>
}

export function WeekendLeague({ busy, onJoin, onWatch, onRanking, league, queue, userId = null }: { busy: boolean; onJoin: () => void; onWatch?: () => void; onRanking?: () => void; league: ReturnType<typeof useWeekendLeague>; queue: { loaded: boolean; error: boolean; humans: number | null; capacity: number; timer: string; mode?: string | null }; userId?: string | null }) {
  const { event, rows, error, loaded, open, watchCode, rotation } = league
  // The final result with the player in the top 3 below: a good moment for the store review request.
  useReviewPromptMoment(onWeekendPodium(event, rows, userId) ? 'weekend_podium' : null, { key: event?.id })
  const multiplier = weekendPointsMultiplier(event)
  const black = isWeekendBlackEdition(event)
  const pix = weekendChampionPix(event)
  // An edition of the Pix by paid tier (0193). Without it the texts of the Patron-only Pix stay.
  const memberPix = pix != null ? weekendMemberChampionPix(event) : null
  const [rulesOpen, setRulesOpen] = useState(false)
  const date = weekendDateLabel
  // A phone shows the card compact (WeekendLeague.css): "Como funciona?" opens the rest. With the
  // queue closed and no room running the card is idle, and the top 3 waits with the details too.
  const idle = loaded && !error && !open && !watchCode
  // The status line would only repeat the label of the button below.
  const queueEchoesButton = idle && queue.loaded && !queue.error
  return <section className={`weekend-league${idle ? ' is-idle' : ''}${rulesOpen ? ' is-expanded' : ''}`} aria-labelledby="weekend-title">
    <div className="mpl-arena-notice weekend-league-card">
      <div>
        {/* The prize tag goes with the Pix: the store apps show neither (weekendChampionPix). */}
        {(black || pix != null || multiplier > 1) && <div className="weekend-league-tags">
          {black && <span className="weekend-league-black-tag">{weekendBlackLabel()}</span>}
          {pix != null && <span className="weekend-league-prize-tag">🏆 {L('VALE PRÊMIO', 'WIN PRIZES', 'HAY PREMIO')}</span>}
          {multiplier > 1 && <span className="weekend-league-multiplier-tag">⚡ {L('MULTIPLICADOR ATIVO', 'MULTIPLIER ACTIVE', 'MULTIPLICADOR ACTIVO')} · {weekendMultiplierPoints(multiplier)}</span>}
        </div>}
        <p className="mpl-kicker">★ {L('DESAFIO MULTIPLAYER DO FIM DE SEMANA', 'WEEKEND MULTIPLAYER CHALLENGE', 'DESAFÍO MULTIJUGADOR DEL FIN DE SEMANA')}</p>
        <h2 id="weekend-title">{L('Liga do Fim de Semana', 'Weekend League', 'Liga del Fin de Semana')}</h2>
        <p className="weekend-league-about">{rotation
          ? L('Modo sorteado em cada sala · 16 técnicos · Jogo único · Prêmio para o campeão geral', 'Mode drawn in every room · 16 managers · Single matches · Prize for the overall champion', 'Modo sorteado en cada sala · 16 técnicos · Partido único · Premio para el campeón general')
          : L('Draft ao vivo · 16 técnicos · 4 grupos + mata-mata · Prêmio para o campeão geral', 'Live draft · 16 managers · 4 groups + knockout · Prize for the overall champion', 'Draft en vivo · 16 técnicos · 4 grupos + eliminatoria · Premio para el campeón general')}</p>
        <p className={`weekend-league-queue${queueEchoesButton ? ' is-echo' : ''}`} role="status">
          {queue.error ? L('Não foi possível atualizar a fila. Tentando novamente…', 'Could not refresh the queue. Retrying…', 'No se pudo actualizar la cola. Reintentando…')
            : !queue.loaded ? L('Buscando sala em formação…', 'Looking for a forming room…', 'Buscando sala en formación…')
            : watchCode ? L('Sala em andamento · A próxima abre quando esta terminar.', 'Room in progress · The next opens when this one ends.', 'Sala en curso · La próxima abre cuando termine esta.')
            : !open ? L('Fila fechada', 'Queue closed', 'Cola cerrada')
            : queue.humans == null ? L('Nenhuma sala em formação. Entre na fila para abrir a próxima!', 'No room forming. Join the queue to open the next one!', 'No hay sala en formación. ¡Entra a la cola para abrir la próxima!')
            : <><strong>{L('Sala em formação', 'Room forming', 'Sala en formación')}</strong>{' · '}{L(`${queue.humans}/${queue.capacity} pessoas`, `${queue.humans}/${queue.capacity} people`, `${queue.humans}/${queue.capacity} personas`)}{queue.mode && <span>{queue.mode}</span>}<span>{queue.timer}</span></>}
        </p>
        <div className="weekend-league-links">
          <button type="button" aria-expanded={rulesOpen} aria-controls="weekend-rules" onClick={() => setRulesOpen(!rulesOpen)}>{L('Como funciona?', 'How does it work?', '¿Cómo funciona?')}</button>
          <button type="button" onClick={onRanking}>{L('Ranking da Liga →', 'League ranking →', 'Ranking de la Liga →')}</button>
        </div>

      </div>
      <button className="mpl-btn weekend-league-join" type="button" disabled={busy || (!watchCode && (!open || error))} onClick={watchCode ? onWatch : onJoin}>{watchCode ? L('Sala em andamento — Assistir →', 'Room in progress — Watch →', 'Sala en curso — Mirar →') : open ? L('Jogar desafio do fim de semana →', 'Play weekend challenge →', 'Jugar desafío del fin de semana →') : !loaded ? L('Carregando…', 'Loading…', 'Cargando…') : L('Fila fechada', 'Queue closed', 'Cola cerrada')}</button>
    </div>
    <footer className="weekend-league-footer">
        {rows.length > 0 ? <ol className="weekend-league-top" aria-label={L('Top 3 da Liga', 'League top 3', 'Top 3 de la Liga')}>{rows.slice(0, 3).map(row => <li key={row.user_id}><b>{row.rank}º</b><LeagueName row={row} /><strong>{row.total_points} pts</strong></li>)}</ol> : loaded && !error && <p className="weekend-league-empty">{L('O primeiro lugar pode ser seu. O ranking começa com os primeiros resultados.', 'First place could be yours. The ranking starts with the first results.', 'El primer puesto puede ser tuyo. El ranking empieza con los primeros resultados.')}</p>}
    </footer>
    {error && <p role="status">{L('Não foi possível atualizar a Liga. Tentando novamente…', 'Could not refresh the League. Retrying…', 'No se pudo actualizar la Liga. Reintentando…')}</p>}
    {rulesOpen && <div id="weekend-rules" className="weekend-league-rules">
    <button type="button" className="weekend-rules-close" aria-label={L('Fechar como funciona', 'Close how it works', 'Cerrar cómo funciona')} onClick={() => setRulesOpen(false)}>×</button>
    {rotation
      ? <p>{L('Entre na fila e já está inscrito.', 'Join the queue to enter.', 'Entra a la cola y estás inscrito.')} {weekendRotationNews(rotation.liveDraft)} {L('O modo sorteado aparece na sala antes do início. Na Champions de 16, cada time faz 6 jogos na fase de liga: 1º ao 4º vão às quartas, 5º ao 12º jogam o play-off e 13º ao 16º saem. Empate no mata-mata vai direto aos pênaltis. Sala lotou, começa na hora e a próxima abre.', 'The drawn mode shows in the room before kickoff. In Champions 16, each team plays 6 league-phase matches: 1st to 4th reach the quarter-finals, 5th to 12th play the play-off and 13th to 16th are out. A knockout draw goes straight to penalties. A full room starts at once and the next one opens.', 'El modo sorteado aparece en la sala antes del inicio. En la Champions de 16, cada equipo juega 6 partidos en la fase de liga: del 1º al 4º van a cuartos, del 5º al 12º juegan el play-off y del 13º al 16º quedan fuera. El empate en la eliminatoria va directo a penales. Si la sala se llena, empieza al instante y abre la próxima.')}</p>
      : <p>{L('Entre na fila e já está inscrito. Draft ao vivo: até 16 técnicos disputam o mesmo elenco de craques a cada rodada. Depois, 4 grupos de 4 em ida e volta; os 2 primeiros de cada grupo vão ao mata-mata, ida e volta até a final. Sala lotou, começa na hora e a próxima abre.', 'Join the queue to enter. Live draft: up to 16 managers compete for the same all-star squad each round. Then 4 groups of 4, home and away; the top 2 of each group go to the knockout, two legs through the final. A full room starts at once and the next one opens.', 'Entra a la cola y estás inscrito. Draft en vivo: hasta 16 técnicos se disputan el mismo plantel de estrellas en cada ronda. Después, 4 grupos de 4 en ida y vuelta; los 2 primeros de cada grupo van a la eliminatoria, ida y vuelta hasta la final. Si la sala se llena, empieza al instante y abre la próxima.')}</p>}
    <p>{multiplier > 1 && event ? weekendMultiplierRule(multiplier, event) : L('Sala cheia vale mais: pontuação normal do passaporte.', 'Full rooms earn more: normal passport scoring.', 'Las salas llenas valen más: puntos normales del pasaporte.')} {L('Com menos de 4 humanos, a partida não pontua. Vagas vazias viram CPU após 5 minutos com pelo menos 2 humanos.', 'Fewer than 4 humans means no points. Empty seats become CPUs after 5 minutes with at least 2 humans.', 'Con menos de 4 humanos no hay puntos. Los cupos vacíos pasan a CPU tras 5 minutos con al menos 2 humanos.')}</p>
    <p className="weekend-league-prize">{pix != null && memberPix != null
      ? [L('Um campeão geral.', 'One overall champion.', 'Un campeón general.'), `${weekendPixPrizes(pix, memberPix)}.`, L('Sem Pix? 1 mês de membro.', 'No Pix? 1 month of membership.', '¿Sin Pix? 1 mes de miembro.'), L('Para o Pix vale o plano que você paga até o prazo.', 'The Pix goes by the plan you pay for by the deadline.', 'Para el Pix cuenta el plan que pagas hasta el plazo.'), weekendPaidPlanRule()].join(' ')
      : [L('Um campeão geral: 1 mês de membro.', 'One overall champion: 1 month of membership.', 'Un campeón general: 1 mes de miembro.'), pix != null && L(`Patrono dentro do prazo? ${weekendPixPrize(pix)}.`, `Patron by the deadline? ${weekendPixPrize(pix)}.`, `¿Patrono dentro del plazo? ${weekendPixPrize(pix)}.`)].filter(Boolean).join(' ')} {black
      ? L('+ moldura exclusiva FDS BLACK. Quem jogar ao menos uma sala ganha a moldura FDS BLACK de participante.', '+ exclusive FDS BLACK frame. Play at least one room to get the FDS BLACK participant frame.', '+ marco exclusivo FDS BLACK. Quien juegue al menos una sala gana el marco FDS BLACK de participante.')
      : L('+ moldura exclusiva.', '+ exclusive frame.', '+ marco exclusivo.')}</p>
    {event && <p>{L('Abertura', 'Opens', 'Apertura')}: {date(event.starts_at)} · {L('Fim', 'Ends', 'Fin')}: {date(event.ends_at)}{pix != null && <> · {memberPix != null ? L('Prazo para ser Membro ou Patrono e concorrer ao Pix', 'Deadline to be a Member or Patron and qualify for Pix', 'Plazo para ser Miembro o Patrono y optar al Pix') : L('Prazo para ser Patrono e concorrer ao Pix', 'Deadline to be a Patron and qualify for Pix', 'Plazo para ser Patrono y optar al Pix')}: {date(event.patron_cutoff_at)}</>} (Brasília)</p>}
    </div>}

  </section>
}
