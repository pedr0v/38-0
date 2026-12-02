import { useEffect, useState } from 'react'
import { useNoticeDialog } from './useNoticeDialog'
import { useAuth } from '../authContext'
import { claimCampaignNotice, markCampaignNoticeShown } from '../campaignNotice'
import { L } from '../i18n'
import type { WeekendEvent } from '../multiplayerClient'
import { isWeekendBlackEdition, isWeekendOpen, weekendChampionPix, weekendEditionMultiplier, weekendEditionTheme, weekendMemberChampionPix, weekendMultiplierWholeEdition, weekendNoticeCampaign, weekendPointsMultiplier, type WeekendRotationStatus } from '../weekendLeague'
import { weekendBlackHeadline, weekendBlackLabel, weekendMultiplierPoints, weekendMultiplierWindow, weekendPaidPlanRule, weekendPixPrize, weekendPixPrizeTiers } from '../weekendEditionLabels'
import { weekendRotationNews } from '../weekendRotationLabels'
import './WeekendLeagueNotice.css'

export function WeekendLeagueNotice({ eligible, event, rotation = null, onJoin, manual = false, onClose }: {
  eligible: boolean; event: WeekendEvent | null; rotation?: WeekendRotationStatus | null; onJoin: () => void; manual?: boolean; onClose?: () => void
}) {
  const auth = useAuth()
  const [visible, setVisible] = useState(false)
  const [dismissed, setDismissed] = useState(false)
  const multiplier = weekendPointsMultiplier(event)
  const black = isWeekendBlackEdition(event)
  const pix = weekendChampionPix(event)
  // An edition of the Pix by paid tier (0193). Without it the texts of the Patron-only Pix stay.
  const memberPix = pix != null ? weekendMemberChampionPix(event) : null
  const tiers = pix != null && memberPix != null ? weekendPixPrizeTiers(pix, memberPix) : null
  const blackHeadline = black ? weekendBlackHeadline(weekendEditionMultiplier(event), pix, memberPix) : null
  const campaign = weekendNoticeCampaign(event?.id, !!rotation, weekendEditionTheme(event))
  const allowed = eligible && auth.ready && (manual || isWeekendOpen(event))
  useEffect(() => {
    if (manual || !allowed || !campaign) return
    let cancelled = false
    const { key, result } = claimCampaignNotice(campaign, auth.userId, 'claim_weekend_league_notice')
    void result.then(show => {
      if (cancelled || !show) return
      markCampaignNoticeShown(key)
      setVisible(true)
    })
    return () => { cancelled = true }
  }, [allowed, auth.userId, campaign, manual])
  const open = allowed && (manual || visible) && !dismissed
  const dismiss = () => { setDismissed(true); onClose?.() }
  const dialog = useNoticeDialog(open)
  if (!open) return null
  return <dialog ref={dialog} className={`lifetime-dialog app-launch-dialog weekend-notice${black ? ' is-black' : ''}`} aria-labelledby="weekend-notice-title" onCancel={dismiss}>
    <header className="app-launch-masthead"><span className="app-launch-wordmark"><b>38<span>-0</span></b> · {L('AVISO DO CLUBE', 'CLUB ANNOUNCEMENT', 'AVISO DEL CLUB')}</span><button type="button" autoFocus onClick={dismiss} aria-label={L('Fechar aviso da Liga', 'Close League announcement', 'Cerrar aviso de la Liga')}>×</button></header>
    <div className="app-launch-hero">
      <p>{black ? `${L('EXTRA! EXTRA!', 'EXTRA! EXTRA!', '¡EXTRA! ¡EXTRA!')} · ${weekendBlackLabel()}` : rotation ? L('EXTRA! EXTRA! · NOVIDADE NA LIGA', 'EXTRA! EXTRA! · LEAGUE NEWS', '¡EXTRA! ¡EXTRA! · NOVEDAD EN LA LIGA') : L('EXTRA! EXTRA! · NOVO NO MULTIPLAYER', 'EXTRA! EXTRA! · NEW IN MULTIPLAYER', '¡EXTRA! ¡EXTRA! · NUEVO EN MULTIJUGADOR')}</p>
      <h1 id="weekend-notice-title">{L('Liga do\nFim de Semana', 'Weekend\nLeague', 'Liga del\nFin de Semana')}</h1>
      {blackHeadline && <p className="weekend-notice-black-headline">{blackHeadline}</p>}
      <button type="button" className="app-launch-download weekend-notice-cta" onClick={() => { dismiss(); onJoin() }}>{isWeekendOpen(event) ? L('Bora disputar a Liga', 'Play the League', 'Vamos a jugar la Liga') : L('Ver a Liga', 'View the League', 'Ver la Liga')} <span aria-hidden="true">→</span></button>
    </div>
    <div className="app-launch-content">
      {rotation ? <>
        <p>{weekendRotationNews(rotation.liveDraft)} {L('Entre na fila e já está inscrito.', 'Join the queue to enter.', 'Entra a la cola y estás inscrito.')}</p>
        <section className="app-launch-review-block"><h2>{L('16 técnicos. 4 formatos. Jogo único.', '16 managers. 4 formats. Single matches.', '16 técnicos. 4 formatos. Partido único.')}</h2><p>{L('O modo sorteado aparece na sala antes do início. Um campeão geral.', 'The drawn mode shows in the room before kickoff. One overall champion.', 'El modo sorteado aparece en la sala antes del inicio. Un campeón general.')}</p></section>
      </> : <>
        <p>{L('Draft ao vivo: até 16 técnicos disputam o mesmo elenco de craques a cada rodada, com jogadores de TODOS os campeonatos. Entre na fila e já está inscrito.', 'Live draft: up to 16 managers compete for the same all-star squad each round, with players from EVERY competition. Join the queue to enter.', 'Draft en vivo: hasta 16 técnicos se disputan el mismo plantel de estrellas en cada ronda, con jugadores de TODOS los torneos. Entra a la cola y estás inscrito.')}</p>
        <section className="app-launch-review-block"><h2>{L('16 técnicos. 4 grupos. Mata-mata ida e volta.', '16 managers. 4 groups. Two-legged knockout.', '16 técnicos. 4 grupos. Eliminatoria de ida y vuelta.')}</h2><p>{L('Todos os craques. Um campeão geral.', 'Every legend. One overall champion.', 'Todas las estrellas. Un campeón general.')}</p></section>
      </>}
      <p className="app-launch-surprise">{L('Carimbo especial no Passaporte. Sala cheia vale mais. Some pontos no ranking da Liga até domingo, 21h.', 'Special Passport stamp. Full rooms earn more. Collect League ranking points until Sunday, 9pm Brasília.', 'Sello especial en el Pasaporte. Las salas llenas valen más. Suma puntos hasta el domingo, 21h de Brasilia.')}</p>
      {multiplier > 1 && <section className="weekend-notice-multiplier">
        <p className="app-launch-kicker">⚡ {L('MULTIPLICADOR ATIVO', 'MULTIPLIER ACTIVE', 'MULTIPLICADOR ACTIVO')}</p>
        <strong>{weekendMultiplierPoints(multiplier)}</strong>
        <p>{weekendMultiplierWindow(multiplier, { pilot: event?.id === 'weekend-001', wholeEdition: weekendMultiplierWholeEdition(event) })}</p>
      </section>}
    </div>
      <aside className="app-launch-lifetime weekend-notice-prizes"><p className="app-launch-kicker">{L('PARA O CAMPEÃO DO RANKING GERAL', 'FOR THE OVERALL RANKING CHAMPION', 'PARA EL CAMPEÓN DEL RANKING GENERAL')}</p>{tiers && <>{/* One tier per line; the " · " stays in the text and out of sight. */}<strong className="weekend-notice-tiers"><span>{tiers[0]}</span><span className="weekend-notice-tiers-dot"> · </span><span>{tiers[1]}</span></strong><p>{L('Vale o plano que você paga na abertura da edição.', 'It goes by the plan you pay for when the edition opens.', 'Cuenta el plan que pagas al abrir la edición.')} {weekendPaidPlanRule()}</p></>}{pix != null && memberPix == null && <><strong>{weekendPixPrize(pix)}</strong><p>{event?.id === 'weekend-001' ? L('Para o campeão geral que já for Patrono até sábado, 03/10, às 15h (Brasília).', 'For the overall champion who is already a Patron by Saturday, Oct 3, 3pm Brasília.', 'Para el campeón general que ya sea Patrono hasta el sábado 03/10, 15h de Brasilia.') : L('Para o campeão geral que já for Patrono na abertura da edição.', 'For the overall champion who is already a Patron when the edition opens.', 'Para el campeón general que ya sea Patrono al abrir la edición.')}</p></>}<p>{/* No champion wins a month of Patrono (0215): whoever gets no Pix gets a month of membership. */}{pix != null
        ? L('Sem Pix? O prêmio é 1 mês de membro.', 'No Pix? Win 1 month of membership.', '¿Sin Pix? Gana 1 mes de miembro.')
        : L('Ainda não é membro? O prêmio é 1 mês de membro.', 'Not a member yet? Win 1 month of membership.', '¿Aún no eres miembro? Gana 1 mes de miembro.')}</p><b>+ {black ? L('moldura exclusiva FDS BLACK de campeão', 'exclusive FDS BLACK champion frame', 'marco exclusivo FDS BLACK de campeón') : L('moldura exclusiva de campeão', 'exclusive champion frame', 'marco exclusivo de campeón')}</b>{black && <p className="weekend-notice-black-frame">{L('Jogou ao menos uma sala da edição? Ganha a moldura FDS BLACK de participante.', 'Played at least one room of the edition? Get the FDS BLACK participant frame.', '¿Jugaste al menos una sala de la edición? Gana el marco FDS BLACK de participante.')}</p>}</aside>
      <p className="weekend-notice-fine">{(event?.id === 'weekend-001'
        ? [pix != null && L('Nesta edição, o prazo para ser Patrono e concorrer ao Pix é sábado, 03/10, às 15h (Brasília).', 'This edition: be a Patron by Saturday, Oct 3, 3pm Brasília to qualify for Pix.', 'En esta edición, debes ser Patrono hasta el sábado 03/10, 15h de Brasilia para optar al Pix.'), L('A fila continua aberta até domingo, 21h.', 'The queue stays open until Sunday, 9pm Brasília.', 'La cola sigue abierta hasta el domingo, 21h.')]
        : [pix != null && (memberPix != null
          ? L('Para concorrer ao Pix, é preciso ser Membro ou Patrono na abertura da edição.', 'To qualify for Pix, be a Member or Patron when the edition opens.', 'Para optar al Pix, debes ser Miembro o Patrono al abrir la edición.')
          : L('Para concorrer ao Pix, é preciso ser Patrono na abertura da edição.', 'To qualify for Pix, be a Patron when the edition opens.', 'Para optar al Pix, debes ser Patrono al abrir la edición.')), L('Horários de Brasília.', 'Brasília time.', 'Horarios de Brasilia.')]).filter(Boolean).join(' ')}</p>
    <button type="button" className="lifetime-dialog-skip" onClick={dismiss}>{L('Agora não, vou jogar', 'Not now, let’s play', 'Ahora no, voy a jugar')}</button>
  </dialog>
}
