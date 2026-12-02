import { useEffect, useState } from 'react'
import { useNoticeDialog } from './useNoticeDialog'
import { useAuth } from '../authContext'
import { L } from '../i18n'
import { isNativeExperience } from '../native'
import { APP_LAUNCH_CAMPAIGN, APP_STORE_URL, APP_STORE_REVIEW_URL } from '../appLaunch'
import { claimCampaignNotice, markCampaignNoticeShown } from '../campaignNotice'
import { LifetimePromoModal } from './LifetimePromoModal'
import { useLifetimePromos, usePromoClock, promoCountdownLabel } from '../lifetimeCampaign'
import type { CheckoutPlan } from '../billing'

function AppLaunchLifetimeReminder({ onBuy }: { onBuy: (plan: CheckoutPlan) => void }) {
  const auth = useAuth()
  const promos = useLifetimePromos()
  const now = usePromoClock()
  const member = promos.find(promo => promo.key === 'lifetime-member')
  const countdown = member ? promoCountdownLabel(member.endsAt, now) : null
  if (!auth.paidResolved || auth.lifetimeMember || auth.lifetimePatron || !member) return null
  return <aside className="app-launch-lifetime" aria-label={L('Lembrete de membro vitalício', 'Lifetime membership reminder', 'Recordatorio de miembro vitalicio')}>
    <p className="app-launch-kicker">★ {L('MEMBRO VITALÍCIO · OFERTA LIMITADA', 'LIFETIME MEMBER · LIMITED OFFER', 'MIEMBRO VITALICIO · OFERTA LIMITADA')}</p>
    <div className="app-launch-offer-stats">
      {countdown && <div><span>{L('TERMINA EM', 'ENDS IN', 'TERMINA EN')}</span><strong data-testid="app-launch-countdown">{countdown}</strong></div>}
      <div><span>{L('VAGAS RESTANTES', 'PLACES LEFT', 'PLAZAS RESTANTES')}</span><strong>{member.remaining}</strong></div>
    </div>
    <button type="button" onClick={() => onBuy('lifetime-member')}>
      {L('Membro vitalício', 'Lifetime member', 'Miembro vitalicio')} · R$ {member.amountBrl} →
    </button>
    <p className="app-launch-offer-limit">{L('Até o prazo acabar ou as vagas esgotarem. Paga uma vez, sem mensalidade.', 'Until time or places run out. One payment, no monthly fee.', 'Hasta agotar el plazo o las plazas. Un pago, sin mensualidad.')}</p>
    <small>{L('Pagamento único no PIX. Enquanto o 38-0 existir. Oferta sujeita à disponibilidade.', 'One PIX payment. For as long as 38-0 exists. Offer subject to availability.', 'Pago único por PIX. Mientras exista 38-0. Oferta sujeta a disponibilidad.')}</small>
  </aside>
}

/** App launch gets this visit's notice slot; never stack two promotional dialogs. */
export function AppLaunchNotice({ eligible, onBuy, manual = false, onClose }: { eligible: boolean; onBuy: (plan: CheckoutPlan) => void; manual?: boolean; onClose?: () => void }) {
  const auth = useAuth()
  const native = isNativeExperience()
  const [status, setStatus] = useState<'pending' | 'open' | 'dismissed' | 'skip'>('pending')
  const allowed = eligible && auth.ready && !native
  useEffect(() => {
    if (manual || !allowed || status !== 'pending') return
    let cancelled = false
    const { key, result } = claimCampaignNotice(APP_LAUNCH_CAMPAIGN, auth.userId, 'claim_app_launch_notice')
    void result.then(show => {
      if (cancelled) return
      if (show) markCampaignNoticeShown(key)
      setStatus(show ? 'open' : 'skip')
    })
    return () => { cancelled = true }
  }, [allowed, auth.userId, status, manual])
  const open = allowed && status !== 'dismissed' && (manual || status === 'open')
  const dialog = useNoticeDialog(open)
  const dismiss = () => { setStatus('dismissed'); onClose?.() }
  if (native) return null
  if (!manual && status === 'skip') return <LifetimePromoModal eligible={eligible} onBuy={onBuy} />
  if (!open) return null
  return <dialog ref={dialog} className="lifetime-dialog app-launch-dialog" aria-labelledby="app-launch-title" aria-describedby="app-launch-description" onCancel={dismiss}>
    <header className="app-launch-masthead">
      <span className="app-launch-wordmark"><b>38<span>-0</span></b> · {L('AGORA NO IPHONE', 'NOW ON IPHONE', 'AHORA EN IPHONE')}</span>
      <button type="button" autoFocus onClick={dismiss} aria-label={L('Fechar aviso do app', 'Close app announcement', 'Cerrar aviso de la app')}>×</button>
    </header>
    <div className="app-launch-hero">
      <p>{L('EXTRA! EXTRA! · AGORA NA APP STORE', 'EXTRA! EXTRA! · NOW ON THE APP STORE', '¡EXTRA! ¡EXTRA! · AHORA EN APP STORE')}</p>
      <h1 id="app-launch-title">{L('Seu próximo título.\nNo seu bolso.', 'Your next title.\nIn your pocket.', 'Tu próximo título.\nEn tu bolsillo.')}</h1>
      <a className="app-launch-download" href={APP_STORE_URL} target="_blank" rel="noopener noreferrer" onClick={dismiss}>{L('Baixar para iPhone', 'Download for iPhone', 'Descargar para iPhone')} ↗</a>
    </div>
    <div className="app-launch-content">
      <p id="app-launch-description">{L('O 38-0 chegou à App Store. Baixe o app, entre na sua conta e venha jogar com a gente.', '38-0 is on the App Store. Download the app, sign in and come play with us.', '38-0 llegó a la App Store. Descarga la app, entra en tu cuenta y ven a jugar.')}</p>

      <section className="app-launch-review-block">
        <h2>{L('Sua avaliação faz MUITA diferença.', 'Your review makes a HUGE difference.', 'Tu reseña hace una GRAN diferencia.')}</h2>
        <p>{L('Já jogou no app? Reserve um minuto e conte o que achou na App Store. Sua avaliação ajuda outras pessoas a descobrir o 38-0 e apoia diretamente o crescimento do jogo. É muito importante pra gente!', 'Already played in the app? Take a minute to share your experience on the App Store. Your review helps others discover 38-0 and directly supports the game’s growth. It means a lot to us!', '¿Ya jugaste en la app? Dedica un minuto a contar qué te pareció en la App Store. Tu reseña ayuda a otras personas a descubrir 38-0 y apoya directamente el crecimiento del juego. ¡Es muy importante para nosotros!')}</p>
        <a className="app-launch-review-link" href={APP_STORE_REVIEW_URL} target="_blank" rel="noopener noreferrer" onClick={dismiss}>{L('Já joguei · quero avaliar o app', 'I’ve played · review the app', 'Ya jugué · quiero valorar la app')} ↗</a>
      </section>
      <section className="app-launch-surprise">
        <strong>{L('Tem surpresa pra quem chegar agora.', 'A surprise for those joining now.', 'Hay sorpresa para quienes lleguen ahora.')}</strong>
        <p>{L('Use o app nesse período inicial e fique de olho. Os detalhes vêm em breve!', 'Use the app during this early period and stay tuned. Details soon!', 'Usa la app en este período inicial y estate atento. ¡Pronto contaremos los detalles!')}</p>
      </section>
      <small>{L('A surpresa é para quem usar o app. Avaliar é opcional.', 'The surprise is for app users. Reviewing is optional.', 'La sorpresa es para quienes usen la app. La reseña es opcional.')}</small>
      <p className="app-launch-android">{L('Usa Android? Quer testar antes do lançamento?', 'On Android? Want to test before launch?', '¿Usas Android? ¿Quieres probar antes del lanzamiento?')} <a href="mailto:pedro@38zero.com.br?subject=Quero%20testar%20o%2038-0%20no%20Android">{L('Manda um email pra gente →', 'Email us →', 'Escríbenos →')}</a></p>
    </div>
    <AppLaunchLifetimeReminder onBuy={plan => { dismiss(); onBuy(plan) }} />
    <button type="button" className="lifetime-dialog-skip" onClick={dismiss}>{L('Agora não, vou jogar', 'Not now, let’s play', 'Ahora no, voy a jugar')}</button>
  </dialog>
}
