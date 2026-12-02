import { currentLifetimePromos, usePromoClock, promoCountdownLabel } from '../lifetimeCampaign'
import { L } from '../i18n'
import {
  membershipTierLabel,
  type MembershipPromoStatus,
} from '../membershipTiers'
import type { CheckoutPlan } from '../billing'

interface Props {
  promos: readonly MembershipPromoStatus[]
  busy?: boolean
  onBuy: (plan: CheckoutPlan) => void
}

// The band only exists while the server reports an open promo. It never invents a price or a quota.
export function LifetimePromoBand({ promos, busy = false, onBuy }: Props) {
  const now = usePromoClock()
  const open = currentLifetimePromos(promos, now)
  if (open.length === 0) return null
  const countdown = promoCountdownLabel(open[0].endsAt, now)

  return (
    <aside className="lifetime-band" aria-label={L('Promoção vitalícia', 'Lifetime promo', 'Promoción vitalicia')}>
      <div className="lifetime-band-head">
        <p className="plan-card-eyebrow">{L('Oferta por tempo limitado', 'Limited-time offer', 'Oferta por tiempo limitado')}</p>
        <h2>{L('Paga uma vez. Fica pra sempre.', 'Pay once. Stay forever.', 'Paga una vez. Quédate para siempre.')}</h2>
        {countdown && <p className="lifetime-band-clock">{L(`termina em ${countdown}`, `ends in ${countdown}`, `termina en ${countdown}`)}</p>}
      </div>
      <p className="lifetime-band-description">{L('Membro: zero anúncios, salas privadas e mais tentativas. Patrono: tudo de Membro + bordas e distintivo exclusivos.', 'Member: zero ads, private rooms and extra attempts. Patron: all Member benefits + exclusive frames and badge.', 'Miembro: cero anuncios, salas privadas y más intentos. Patrono: todo lo de Miembro + marcos y distintivo exclusivos.')}</p>
      <div className="lifetime-band-plans">
        {open.map((promo) => {

          const tier = membershipTierLabel(promo.tier)
          return (
            <button
              key={promo.key}
              type="button"
              className="lifetime-band-plan"
              disabled={busy}
              onClick={() => onBuy(promo.key as CheckoutPlan)}
            >
              <strong>{tier} {L('vitalício', 'for life', 'vitalicio')}</strong>
              <b>{`R$ ${promo.amountBrl}`}</b>
              <span>{L('uma vez só · PIX', 'once only · PIX', 'una sola vez · PIX')}</span>
              <small>{L(`restam ${promo.remaining}`, `${promo.remaining} left`, `quedan ${promo.remaining}`)}</small>
            </button>
          )
        })}
      </div>
      {open[0].endsAt && <p className="lifetime-band-deadline">{L('Até ', 'Until ', 'Hasta ')}{new Date(open[0].endsAt).toLocaleString(L('pt-BR', 'en-GB', 'es-ES'), { timeZone: 'America/Sao_Paulo', weekday: 'long', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })} {L('(Brasília) ou até acabarem as vagas.', '(Brasília time) or until places sell out.', '(hora de Brasilia) o hasta agotar plazas.')}</p>}
      <p className="lifetime-band-terms">{L(
        'Vitalício = enquanto o 38-0 existir. Intransferível. Pagamento único no PIX.',
        'Lifetime = for as long as 38-0 exists. Non-transferable. One-time PIX payment.',
        'Vitalicio = mientras 38-0 exista. Intransferible. Pago único por PIX.',
      )}</p>
    </aside>
  )
}
