import { L } from '../i18n'
import { useLifetimePromos, usePromoClock, promoCountdownLabel } from '../lifetimeCampaign'
import { useAuth } from '../authContext'

export function LifetimePromoNotice() {
  const promos = useLifetimePromos()
  const auth = useAuth()
  const now = usePromoClock()
  if (!promos.length || auth.lifetimeMember || auth.lifetimePatron) return null
  return <span className="lifetime-notice">
    <strong>{L('OFERTA VITALÍCIA', 'LIFETIME OFFER', 'OFERTA VITALICIA')}</strong>
    <span>{promos.map(p => `${p.tier === 'patron' ? L('Patrono', 'Patron', 'Patrono') : L('Membro', 'Member', 'Miembro')} R$ ${p.amountBrl}`).join(' · ')}</span>
    <small>{promos.map(p => `${p.tier === 'patron' ? L('Patrono', 'Patron', 'Patrono') : L('Membro', 'Member', 'Miembro')}: ${p.remaining} ${L('vagas', 'places', 'plazas')}`).join(' · ')}</small>
    <b>{L('Acaba em', 'Ends in', 'Termina en')} {promoCountdownLabel(promos[0].endsAt, now)}</b>
    <small>{L('Até acabar o prazo ou as vagas. Pagamento único.', 'Until time or places run out. One payment.', 'Hasta agotar plazo o plazas. Pago único.')}</small>
  </span>
}
