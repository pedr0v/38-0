import { isNativeExperience, nativeStoreProvider } from '../native'
import { L, getLang } from '../i18n'
import { isLifetimeUntil } from '../membershipTiers'
import {
  patronPeriodEnd,
  planRenewsByItself,
  type PlanClocks,
} from '../planExpiry'

const DATE_LOCALE: Record<string, string> = { pt: 'pt-BR', en: 'en-US', es: 'es-ES' }

// "27 out" in the current year, "27 out 2027" in another year. The plan chip prints it in capitals.
export function fmtPlanDate(iso: string): string {
  const date = new Date(iso)
  if (!Number.isFinite(date.getTime())) return ''
  const sameYear = date.getFullYear() === new Date().getFullYear()
  return date
    .toLocaleDateString(DATE_LOCALE[getLang()] ?? 'pt-BR', { day: 'numeric', month: 'short', ...(sameYear ? {} : { year: 'numeric' }) })
    .replace(/\./g, '')
    .replace(/ de /g, ' ')
}

export interface AccountPlanStatus {
  /** The plan name: the tier, and "lifetime" when its clock never ends. */
  title: string
  /** The state of the plan: lifetime, renews on, canceled, valid until or a store subscription. */
  state: string | null
  /**
   * The end of `state` that carries its date, in the pieces that each stay on one line, joined by a
   * space: ["renova em 12 dez"], or ["Cancelada —", "membro até 12 dez"] so the line may break after
   * the dash. Empty when the state has no date. A long rail label wraps before them, never inside them.
   */
  stateDate: string[]
  /** A second clock, for example the member days that stay after a one-off Patrono period. */
  detail: string | null
}

/**
 * Inside the apps a website rail is named by where it was made, never by its method (PIX, card): the
 * apps sell through their store only (App Store 3.1.1, Google Play billing). The gate is the
 * `webBilling` of Minha assinatura.
 */
export function webRailHidden(): boolean {
  const webBilling = !isNativeExperience() && !nativeStoreProvider()
  return !webBilling
}

/** The payment rail that the profile shows. Null when the profile does not tell it. */
function planRailLabel(auth: PlanClocks): string | null {
  if (auth.provider === 'apple') return 'App Store'
  if (auth.provider === 'google') return 'Google Play'
  const pixRecurring = auth.provider === 'woovi' && (auth.subscriptionActive || auth.subscriptionCanceled)
  const card = auth.provider === 'stripe' || (auth.provider === 'asaas' && auth.subscriptionActive)
  if (webRailHidden()) {
    if (pixRecurring || card) return L('Assinatura feita fora do app', 'Subscription made outside the app', 'Suscripción hecha fuera de la app')
    if (auth.provider === 'woovi') return L('Pagamento feito fora do app', 'Payment made outside the app', 'Pago hecho fuera de la app')
    return null
  }
  if (pixRecurring) return L('PIX Automático', 'Automatic PIX', 'PIX Automático')
  if (auth.provider === 'woovi') return L('PIX avulso', 'One-time PIX', 'PIX por única vez')
  if (card) return L('Cartão', 'Card', 'Tarjeta')
  return null
}

/**
 * The membership card head: the plan name and its state. The profile row gives every value.
 * A Stripe plan renews until stripe_canceled (0186) says it ends with the paid period.
 */
export function accountPlanStatus(auth: PlanClocks): AccountPlanStatus {
  const lifetimePatron = auth.patron && (auth.lifetimePatron || isLifetimeUntil(auth.patronUntil))
  const title = auth.patron
    ? lifetimePatron ? L('Patrono vitalício', 'Lifetime Patron', 'Patrono vitalicio') : L('Patrono', 'Patron', 'Patrono')
    : auth.lifetimeMember ? L('Membro vitalício', 'Lifetime member', 'Miembro vitalicio') : L('Membro', 'Member', 'Miembro')
  if (lifetimePatron) return { title, state: L('Obrigado de verdade', 'Thank you, really', 'Gracias de verdad'), stateDate: [], detail: null }
  if (!auth.patron && auth.lifetimeMember) {
    return { title, state: L('Pra sempre, sem renovação', 'Forever, no renewal', 'Para siempre, sin renovación'), stateDate: [], detail: null }
  }
  const rail = planRailLabel(auth)
  const recurring = planRenewsByItself(auth)
  const canceled = !recurring && (
    !!auth.subscriptionCanceled || auth.provider === 'asaas' || auth.provider === 'abacatepay' ||
    auth.provider === 'apple' || auth.provider === 'google'
  )
  const memberUntil = auth.renewsAt ?? auth.paidUntil ?? null
  const withRail = (text: string) => rail ? `${rail} · ${text}` : text
  // A state that ends in its date phrase. `cut` splits the phrase where the line may break; each piece
  // stays whole.
  const dated = (text: string, cut?: number) => ({
    state: withRail(text),
    stateDate: cut ? [text.slice(0, cut).trimEnd(), text.slice(cut)] : [text],
  })
  const undated = { state: rail, stateDate: [] }
  if (recurring) {
    const date = memberUntil ?? auth.patronUntil ?? null
    return {
      title,
      ...(date
        ? dated(L(`renova em ${fmtPlanDate(date)}`, `renews ${fmtPlanDate(date)}`, `se renueva el ${fmtPlanDate(date)}`))
        : undated),
      detail: null,
    }
  }
  if (auth.patron) {
    // A one-off Patrono period ends first. The member clock can run past it. A canceled Stripe renewal
    // ends with the period Stripe already charged (renews_at), as Minha assinatura says: see
    // `patronPeriodEnd`, which the "your Patrono ends" notice reads too.
    const patronUntil = patronPeriodEnd(auth)
    const patronDate = patronUntil ? fmtPlanDate(patronUntil) : null
    const memberRunsLonger = auth.lifetimeMember || (!!memberUntil && !!patronUntil && Date.parse(memberUntil) > Date.parse(patronUntil))
    return {
      title,
      ...(patronDate ? dated(L(`até ${patronDate}`, `until ${patronDate}`, `hasta ${patronDate}`)) : undated),
      detail: !memberRunsLonger
        ? null
        : auth.lifetimeMember
          ? L('Depois, Membro vitalício.', 'Then, lifetime member.', 'Después, Miembro vitalicio.')
          : memberUntil
            ? L(`Depois, Membro até ${fmtPlanDate(memberUntil)}.`, `Then, Member until ${fmtPlanDate(memberUntil)}.`, `Después, Miembro hasta ${fmtPlanDate(memberUntil)}.`)
            : null,
    }
  }
  const date = memberUntil ? fmtPlanDate(memberUntil) : null
  if (!date) return { title, ...undated, detail: null }
  if (canceled) {
    const text = L(`Cancelada — membro até ${date}`, `Canceled — member until ${date}`, `Cancelada — miembro hasta ${date}`)
    // The line may break after "Cancelada —", never before the dash nor inside the member clock.
    return { title, ...dated(text, text.indexOf('— ') + 2), detail: null }
  }
  return { title, ...dated(L(`válido até ${date}`, `valid until ${date}`, `válido hasta ${date}`)), detail: null }
}
