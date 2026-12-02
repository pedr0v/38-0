import { useEffect, useState } from 'react'
import { useNoticeDialog } from './useNoticeDialog'
import { useAuth } from '../authContext'
import { claimCampaignNotice, markCampaignNoticeShown } from '../campaignNotice'
import { L } from '../i18n'
import { APP_LAUNCH_CAMPAIGN, APP_STORE_URL, APP_STORE_REVIEW_URL } from '../appLaunch'
import { LIFETIME_CAMPAIGN, useLifetimePromos } from '../lifetimeCampaign'
import { LifetimePromoBand } from './LifetimePromoBand'
import type { CheckoutPlan } from '../billing'

export function LifetimePromoModal({ eligible, onBuy, manual = false, onClose }: { eligible: boolean; onBuy: (plan: CheckoutPlan) => void; manual?: boolean; onClose?: () => void }) {
  const auth = useAuth()
  const promos = useLifetimePromos()
  const [visible, setVisible] = useState(false)
  const [dismissed, setDismissed] = useState(false)
  const canBuy = auth.paidResolved && !auth.lifetimeMember && !auth.lifetimePatron && promos.length > 0
  const allowed = eligible && auth.ready && (manual || canBuy)
  useEffect(() => {
    if (manual || !allowed) return
    let cancelled = false
    const { key, result } = claimCampaignNotice(LIFETIME_CAMPAIGN, auth.userId, 'claim_lifetime_promo_notice')
    void result.then(show => {
      if (cancelled || !show) return
      markCampaignNoticeShown(key)
      markCampaignNoticeShown(`lifetime-2026-10-05:${auth.userId ?? 'guest'}`)
      markCampaignNoticeShown(`${APP_LAUNCH_CAMPAIGN}:${auth.userId ?? 'guest'}`)
      setVisible(true)
    })
    return () => { cancelled = true }
  }, [allowed, auth.userId, manual])
  const open = allowed && (manual || visible) && !dismissed
  const dismiss = () => { setDismissed(true); onClose?.() }
  const dialog = useNoticeDialog(open)
  if (!open) return null
  return <dialog ref={dialog} className="lifetime-dialog" aria-labelledby="lifetime-dialog-title" onCancel={dismiss}>
    <header className="lifetime-dialog-header">
      <span>38-0 · {L('AVISO DO CLUBE', 'CLUB ANNOUNCEMENT', 'AVISO DEL CLUB')}</span>
      <button type="button" autoFocus onClick={dismiss} aria-label={L('Fechar promoção', 'Close offer', 'Cerrar promoción')}>×</button>
    </header>
    <div className="lifetime-dialog-intro">
      <p>{L('Membro vitalício · por tempo limitado', 'Lifetime membership · limited time', 'Miembro vitalicio · por tiempo limitado')}</p>
      <h1 id="lifetime-dialog-title">{L('O prazo tá\nacabando.', 'Time is\nrunning out.', 'El plazo se\nestá acabando.')}</h1>
    </div>
    {canBuy ? <LifetimePromoBand promos={promos} onBuy={plan => { dismiss(); onBuy(plan) }} /> : <p className="lifetime-dialog-skip">{auth.lifetimeMember || auth.lifetimePatron
      ? L('Você já tem acesso vitalício. Obrigado por apoiar o 38-0!', 'You already have lifetime access. Thank you for supporting 38-0!', 'Ya tienes acceso vitalicio. ¡Gracias por apoyar a 38-0!')
      : L('Esta oferta não está disponível no momento.', 'This offer is currently unavailable.', 'Esta oferta no está disponible ahora.')}</p>}
    <aside className="lifetime-dialog-ios">
      <strong>{L('O 38-0 também tá no iPhone.', '38-0 is on iPhone too.', '38-0 también está en iPhone.')}</strong>
      <p>{L('Baixe o app e leve o clube com você. Já jogou por lá? Conte o que achou na App Store. Sua avaliação ajuda muito!', 'Download the app and take the club with you. Already played? Share your experience on the App Store. Your review helps a lot!', 'Descarga la app y lleva el club contigo. ¿Ya jugaste? Cuéntanos qué te pareció en App Store. ¡Tu reseña ayuda mucho!')}</p>
      <div><a href={APP_STORE_URL} target="_blank" rel="noopener noreferrer" onClick={dismiss}>{L('Baixar para iPhone', 'Download for iPhone', 'Descargar para iPhone')} ↗</a><a href={APP_STORE_REVIEW_URL} target="_blank" rel="noopener noreferrer" onClick={dismiss}>{L('Avaliar o app', 'Review the app', 'Valorar la app')} ↗</a></div>
    </aside>
    <button type="button" className="lifetime-dialog-skip" onClick={dismiss}>{L('Agora não, vou jogar', 'Not now, let’s play', 'Ahora no, voy a jugar')}</button>
  </dialog>
}
