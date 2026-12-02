import { useEffect, useState } from 'react'
import { useNoticeDialog } from './useNoticeDialog'
import { useAuth } from '../authContext'
import { claimCampaignNotice, markCampaignNoticeShown } from '../campaignNotice'
import { L } from '../i18n'
import { isNativeExperience } from '../native'
import { currentLifetimePromos, useLifetimePromos, usePromoClock } from '../lifetimeCampaign'
import type { MembershipPromoStatus } from '../membershipTiers'
import type { CheckoutPlan } from '../billing'
import { LifetimePromoBand } from './LifetimePromoBand'
import { ClubCrest } from './ClubIdentity'
import { MembershipBadge } from './MembershipBadge'
import { patronNewsOn } from '../patronNewsWindow'
import './PatronNewsNotice.css'

export const PATRON_NEWS_CAMPAIGN = 'patron-club-2026-10-05'

export function isLastPromoDay(endsAt: string | null, now: number): boolean {
  if (!endsAt || Date.parse(endsAt) <= now) return false
  const day = (date: number) => new Date(date).toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' })
  return day(Date.parse(endsAt) - 1) === day(now)
}

/** Shared production content, also rendered by the local visual QA fixture. */
export function PatronNewsContent({ promos, now, onProfile, onBuy }: {
  promos: readonly MembershipPromoStatus[]; now: number; onProfile: () => void; onBuy: (plan: CheckoutPlan) => void
}) {
  const openPromos = currentLifetimePromos(promos, now)
  return <>
    <div className="app-launch-hero patron-news-hero">
      <p>{L('EXTRA! EXTRA! · NOVIDADES DO PATRONO', 'EXTRA! EXTRA! · PATRON NEWS', '¡EXTRA! ¡EXTRA! · NOVEDADES DEL PATRONO')}</p>
      <h1 id="patron-news-title">{L('Seu clube.\nA sua cara.', 'Your club.\nYour identity.', 'Tu club.\nTu identidad.')}</h1>
      <div className="patron-news-preview" aria-label={L('Exemplo de personalização', 'Customization example', 'Ejemplo de personalización')}>
        <ClubCrest name="Seu Clube" identity={{ initials: 'FC', primary: '#245b3d', secondary: '#f4ecd3' }} />
        <div><strong>{L('SEU CLUBE', 'YOUR CLUB', 'TU CLUB')}</strong><span>{L('Identidade de campeão.', 'A champion’s identity.', 'Identidad de campeón.')}</span></div>
        <MembershipBadge tier="patron" />
      </div>
    </div>
    <div className="app-launch-content patron-news-content">
      <p>{L('O perfil ganhou uma casa nova. E o Patrono, mais maneiras de deixar sua marca no jogo.', 'Your profile has a new home. And Patrons have more ways to make their mark on the game.', 'Tu perfil tiene una nueva casa. Y el Patrono, más formas de dejar su marca en el juego.')}</p>
      <dl className="patron-news-features">
        <div><dt>{L('Escudo e cores', 'Crest and colors', 'Escudo y colores')}</dt><dd>{L('Escolha o formato, a sigla e as cores do seu clube.', 'Choose your club’s shape, initials and colors.', 'Elige la forma, las siglas y los colores de tu club.')}</dd></div>
        <div><dt>{L('Seu próprio estádio', 'Your own stadium', 'Tu propio estadio')}</dt><dd>{L('Nome e gramado na transmissão quando você é o mandante.', 'Name and pitch in the broadcast when you play at home.', 'Nombre y césped en la transmisión cuando eres local.')}</dd></div>
        <div><dt>{L('Entrada de respeito', 'Make an entrance', 'Una gran entrada')}</dt><dd>{L('Apito, sinalizador, bandeirão ou fogos ao chegar à sala.', 'Whistle, flare, banner or fireworks when joining a room.', 'Silbato, bengala, bandera o fuegos al entrar en la sala.')}</dd></div>
      </dl>
      <button className="app-launch-download patron-news-profile" onClick={onProfile}>{L('Explorar meu perfil', 'Explore my profile', 'Explorar mi perfil')} →</button>
      <p className="patron-news-caption">{L('Tudo em um lugar: perfil, molduras e conquistas. As novidades acima são exclusivas do Patrono.', 'Profile, frames and achievements, all in one place. The features above are Patron-only.', 'Perfil, marcos y logros en un solo lugar. Las novedades de arriba son exclusivas del Patrono.')}</p>
    </div>
    {openPromos.length > 0 && <section className="patron-news-offer">
      <h2>{openPromos.every(p => isLastPromoDay(p.endsAt, now))
        ? L('Último dia do vitalício!', 'Last day for lifetime!', '¡Último día del vitalicio!')
        : L('Vitalício por tempo limitado', 'Lifetime for a limited time', 'Vitalicio por tiempo limitado')}</h2>
      <LifetimePromoBand promos={openPromos} onBuy={onBuy} />
    </section>}
  </>
}

export function PatronNewsNotice({ eligible, onProfile, onBuy, manual = false, onClose }: {
  eligible: boolean; onProfile: () => void; onBuy: (plan: CheckoutPlan) => void; manual?: boolean; onClose?: () => void
}) {
  const auth = useAuth()
  const promos = useLifetimePromos()
  const now = usePromoClock()
  const [visible, setVisible] = useState(false)
  const [dismissed, setDismissed] = useState(false)
  const allowed = eligible && auth.ready && auth.paidResolved && (manual || patronNewsOn(now))
  useEffect(() => {
    if (manual || !allowed) return
    let cancelled = false
    const { key, result } = claimCampaignNotice(PATRON_NEWS_CAMPAIGN, auth.userId, 'claim_patron_news_notice')
    void result.then(show => {
      if (cancelled || !show) return
      markCampaignNoticeShown(key)
      setVisible(true)
    })
    return () => { cancelled = true }
  }, [allowed, auth.userId, manual])
  const open = allowed && (manual || visible) && !dismissed
  const dismiss = () => { setDismissed(true); onClose?.() }
  const dialog = useNoticeDialog(open)
  if (!open) return null
  const offers = isNativeExperience() || auth.lifetimePatron ? [] : promos.filter(p => !auth.lifetimeMember || p.tier === 'patron')
  return <dialog ref={dialog} className="lifetime-dialog app-launch-dialog patron-news-dialog" aria-labelledby="patron-news-title" onCancel={dismiss}>
    <header className="app-launch-masthead"><span className="app-launch-wordmark"><b>38<span>-0</span></b> · {L('AVISO DO CLUBE', 'CLUB ANNOUNCEMENT', 'AVISO DEL CLUB')}</span><button type="button" autoFocus onClick={dismiss} aria-label={L('Fechar aviso', 'Close announcement', 'Cerrar aviso')}>×</button></header>
    <PatronNewsContent promos={offers} now={now} onProfile={() => { dismiss(); onProfile() }} onBuy={plan => { dismiss(); onBuy(plan) }} />
    <button className="lifetime-dialog-skip" onClick={dismiss}>{L('Agora não, vou jogar', 'Not now, let’s play', 'Ahora no, voy a jugar')}</button>
  </dialog>
}
