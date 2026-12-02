import { useState } from 'react'
import {
  annualBillingAvailable,
  pixAvailable,
  pixPriceLabel,
  pixRecurringAvailable,
  pixRecurringPriceLabel,
  priceLabel,
  wooviPixAvailable,
  type BillingCycle,
  type CheckoutIntent,
  type CheckoutPlan,
} from './billing'
import { fmtNum, L } from './i18n'
import { pricePeriodLabel } from './membershipTiers'
import { trackEvent } from './analytics'
import { nativeBillingConfigured } from './nativeBilling'
import { isNativeExperience, nativeStoreProvider } from './native'
import { useNativeMembershipPrices } from './useNativeMembershipPrices'

// The member plans, in one place. The membership page and the in-place offer list the same plans
// with the same prices, words and checkout intents. Every price comes from billing.ts or from the
// store; this file only formats it.

export type MemberPlanId = 'annual' | 'monthly' | 'pix-recurring' | 'pix' | 'pix-annual'

export interface MemberPlan {
  id: MemberPlanId
  /** What the account flow receives. It picks the provider and signs a signed-out player in first. */
  intent: CheckoutIntent
  name: string
  /** The amount without the period: `R$90`. The native build shows the store price. */
  amount: string
  /** The period after the amount: `/ano`. */
  period: string
  detail: string
  /** A short badge, for example the free months of the annual plan. */
  tag: string | null
  cta: string
  /** The payment line under the main button. */
  note: string
  /** False while the store price of a native plan is still missing. */
  ready: boolean
  /** A promotional price: the full amount it replaces, struck out next to `amount`. */
  was?: string
  /**
   * A plan the checkout takes by its key and not by `intent`: a campaign price the server sells
   * under a plan of its own (the Black Friday year). The store builds never carry one.
   */
  planKey?: CheckoutPlan
  /** The 7-day free trial sits on this plan (`withMemberTrial`, src/memberTrial.ts). Website only. */
  trial?: { days: number }
}

/**
 * `page` lists every plan the market sells. `offer` lists the choice of the in-place offer: the same
 * plans, PIX Automático included, without the yearly PIX of the legacy rail.
 */
export type MemberPlanScope = 'page' | 'offer'

/** Extra analytics fields of the events of one surface. */
export type MemberPlanEventFields = Record<string, string | number | boolean>

/** What a surface opened with: its list, whether it is the store list of the apps, and the plan selected. */
export interface MemberPlanOpening {
  plans: MemberPlan[]
  native: boolean
  preselected: MemberPlan | null
}

function splitPriceLabel(label: string): { amount: string; period: string } {
  const slash = label.indexOf('/')
  return slash > 0 ? { amount: label.slice(0, slash), period: label.slice(slash) } : { amount: label, period: '' }
}

// `priceLabel` already writes the period in the language of the player, as the PIX plans do.
function cardPrice(cycle: BillingCycle): { amount: string; period: string } {
  return splitPriceLabel(priceLabel(cycle))
}

function brlAmount(label: string): number | null {
  const match = /^R\$\s?(\d+(?:[.,]\d+)?)/.exec(label)
  return match ? Number(match[1].replace(',', '.')) : null
}

// An amount in reais with two decimals when it has cents: R$7,50. The engine fingerprint covers
// i18n.ts, so this helper reads the decimal mark from fmtNum instead of changing it.
function brl(value: number): string {
  const cents = Math.round(value * 100)
  const whole = Math.trunc(cents / 100)
  const rest = cents % 100
  if (rest === 0) return `R$${fmtNum(whole)}`
  const decimalMark = fmtNum(0.5).charAt(1)
  return `R$${fmtNum(whole)}${decimalMark}${String(rest).padStart(2, '0')}`
}

function annualName(): string {
  return L('Anual', 'Yearly', 'Anual')
}

function monthlyName(): string {
  return L('Mensal', 'Monthly', 'Mensual')
}

// Beside a PIX plan a card plan says how it is paid. "Mensal R$10/mês" next to "PIX Automático
// R$10/mês" reads as the same plan listed twice, and the tiles of the offer show no detail line.
function cardName(name: string): string {
  return L(`${name} (cartão)`, `${name} (card)`, `${name} (tarjeta)`)
}

function nativePlan(cycle: BillingCycle, price: string | undefined): MemberPlan {
  const annual = cycle === 'annual'
  const amount = price ?? '—'
  return {
    id: annual ? 'annual' : 'monthly',
    intent: { method: 'card', cycle },
    name: annual ? annualName() : monthlyName(),
    amount,
    period: pricePeriodLabel(cycle),
    detail: annual
      ? L('renova todo ano pela loja', 'renews every year through the store', 'se renueva cada año en la tienda')
      : L('renova todo mês pela loja', 'renews every month through the store', 'se renueva cada mes en la tienda'),
    tag: null,
    cta: price
      ? annual
        ? L(`Assinar anual · ${price} →`, `Subscribe yearly · ${price} →`, `Suscribirse anual · ${price} →`)
        : L(`Assinar mensal · ${price} →`, `Subscribe monthly · ${price} →`, `Suscribirse mensual · ${price} →`)
      : annual
        ? L('Assinar anual →', 'Subscribe yearly →', 'Suscribirse anual →')
        : L('Assinar mensal →', 'Subscribe monthly →', 'Suscribirse mensual →'),
    note: L('Renovação automática pela loja · cancela quando quiser', 'Renews automatically through the store · cancel anytime', 'Renovación automática en la tienda · cancela cuando quieras'),
    ready: !!price,
  }
}

/**
 * The plans for this market, the preferred plan first. A surface opens with that plan selected.
 * On the Brazilian website it is PIX Automático where it is sold, else the one-time PIX: of the
 * players who opened a payment (06/11 to 17/11/2026), far more finished a PIX than a card. The
 * card plans follow, annual before monthly, with the card in their names. Outside Brazil and in
 * the store builds, which sell no PIX, the order stays annual where it exists, then monthly. Call
 * it during render: the words follow the active language.
 */
export function memberPlanOptions(input: {
  scope: MemberPlanScope
  native: boolean
  storePrices?: Partial<Record<BillingCycle, string>>
}): MemberPlan[] {
  const annual = annualBillingAvailable()
  if (input.native) {
    const prices = input.storePrices ?? {}
    return [
      ...(annual ? [nativePlan('annual', prices.annual)] : []),
      nativePlan('monthly', prices.monthly),
    ]
  }

  const plans: MemberPlan[] = []
  // Only a market that lists a PIX plan names the card: elsewhere every plan is a card plan.
  const besidePix = pixRecurringAvailable() || pixAvailable()
  const monthly = cardPrice('monthly')
  if (annual) {
    const yearly = cardPrice('annual')
    const yearlyBrl = brlAmount(yearly.amount)
    const monthlyBrl = brlAmount(monthly.amount)
    // The two card prices of the Brazilian catalog give the monthly cost and the free months.
    const freeMonths = yearlyBrl !== null && monthlyBrl ? Math.round((12 * monthlyBrl - yearlyBrl) / monthlyBrl) : 0
    const monthlyCost = yearlyBrl !== null ? brl(yearlyBrl / 12) : null
    plans.push({
      id: 'annual',
      intent: { method: 'card', cycle: 'annual' },
      name: besidePix ? cardName(annualName()) : annualName(),
      amount: yearly.amount,
      period: yearly.period,
      detail: monthlyCost
        ? L(`${monthlyCost} por mês · cartão`, `${monthlyCost} a month · card`, `${monthlyCost} al mes · tarjeta`)
        : L('cartão · renova todo ano', 'card · renews every year', 'tarjeta · se renueva cada año'),
      tag: freeMonths >= 1
        ? freeMonths === 1
          ? L('1 mês grátis', '1 month free', '1 mes gratis')
          : L(`${freeMonths} meses grátis`, `${freeMonths} months free`, `${freeMonths} meses gratis`)
        : null,
      cta: L(`Assinar anual · ${yearly.amount} →`, `Subscribe yearly · ${yearly.amount} →`, `Suscribirse anual · ${yearly.amount} →`),
      note: L('Cartão · renova todo ano · cancela quando quiser', 'Card · renews every year · cancel anytime', 'Tarjeta · se renueva cada año · cancela cuando quieras'),
      ready: true,
    })
  }
  plans.push({
    id: 'monthly',
    intent: { method: 'card', cycle: 'monthly' },
    name: besidePix ? cardName(monthlyName()) : monthlyName(),
    amount: monthly.amount,
    period: monthly.period,
    detail: L('cartão · renova todo mês', 'card · renews every month', 'tarjeta · se renueva cada mes'),
    tag: null,
    cta: L(`Assinar mensal · ${monthly.amount} →`, `Subscribe monthly · ${monthly.amount} →`, `Suscribirse mensual · ${monthly.amount} →`),
    note: L('Cartão · renova todo mês · cancela quando quiser', 'Card · renews every month · cancel anytime', 'Tarjeta · se renueva cada mes · cancela cuando quieras'),
    ready: true,
  })
  if (pixRecurringAvailable()) {
    const recurring = splitPriceLabel(pixRecurringPriceLabel())
    plans.push({
      id: 'pix-recurring',
      intent: { method: 'pix-recurring', cycle: 'monthly' },
      name: 'PIX Automático',
      amount: recurring.amount,
      period: recurring.period,
      detail: L('autoriza uma vez no banco', 'authorize once with your bank', 'autoriza una vez en tu banco'),
      tag: null,
      cta: L(`Assinar com PIX Automático · ${recurring.amount} →`, `Subscribe with automatic PIX · ${recurring.amount} →`, `Suscribirse con PIX Automático · ${recurring.amount} →`),
      note: L('PIX Automático · renova todo mês · cancela quando quiser', 'Automatic PIX · renews every month · cancel anytime', 'PIX Automático · se renueva cada mes · cancela cuando quieras'),
      ready: true,
    })
  }
  if (pixAvailable()) {
    const amount = pixPriceLabel('monthly')
    plans.push({
      id: 'pix',
      intent: { method: 'pix', cycle: 'monthly' },
      name: L('PIX avulso', 'One-time PIX', 'PIX por única vez'),
      amount,
      period: L('/30 dias', '/30 days', '/30 días'),
      detail: L('30 dias · sem renovação', '30 days · no renewal', '30 días · sin renovación'),
      tag: null,
      cta: L(`Pagar ${amount} no PIX →`, `Pay ${amount} with PIX →`, `Pagar ${amount} con PIX →`),
      note: L('PIX · pagamento único · não renova sozinho', 'PIX · one-time payment · no automatic renewal', 'PIX · pago único · no se renueva solo'),
      ready: true,
    })
    // The legacy PIX rail also sells one year in a single payment. Woovi sells 30 days only.
    if (input.scope === 'page' && annual && !wooviPixAvailable()) {
      const yearly = pixPriceLabel('annual')
      plans.push({
        id: 'pix-annual',
        intent: { method: 'pix', cycle: 'annual' },
        name: L('PIX anual', 'Yearly PIX', 'PIX anual'),
        amount: yearly,
        period: pricePeriodLabel('annual'),
        detail: L('1 ano · sem renovação', '1 year · no renewal', '1 año · sin renovación'),
        tag: null,
        cta: L(`Pagar ${yearly} no PIX →`, `Pay ${yearly} with PIX →`, `Pagar ${yearly} con PIX →`),
        note: L('PIX · pagamento único · não renova sozinho', 'PIX · one-time payment · no automatic renewal', 'PIX · pago único · no se renueva solo'),
        ready: true,
      })
    }
  }
  const preferred = plans.find((plan) => plan.id === 'pix-recurring') ?? plans.find((plan) => plan.id === 'pix')
  return preferred ? [preferred, ...plans.filter((plan) => plan !== preferred)] : plans
}

/**
 * The plan choice of one surface: the plans, the selected plan (the plan the surface opens on, the
 * first one unless `opening` names another, until the player picks one), the store prices and the
 * checkout. `surface` and `offerVersion` label the analytics.
 * The checkout click carries `preselected`: true when the plan bought is the plan the surface
 * opened with, false when the player picked another one.
 */
export function useMemberPlans(options: {
  scope: MemberPlanScope
  surface: string
  offerVersion: string
  /**
   * Extra analytics fields, for example the CTA surface that opened the offer. A function reads
   * them from what the surface opened with, when an event is sent.
   */
  context?: MemberPlanEventFields | ((opened: MemberPlanOpening) => MemberPlanEventFields)
  /**
   * Rewrites the website list before the choice reads it: an open campaign puts its price on a plan
   * (`withBlackFridayMemberYear`). The plan the surface opens on stays the first one of the result.
   * The store builds never run it.
   */
  adjust?: (plans: MemberPlan[]) => MemberPlan[]
  /**
   * The plan of the list the surface opens on, when it is not the first one: the campaign year for a
   * player whose call showed its price. Without an answer the first plan stays. `native` is true
   * for the store plans of the apps.
   */
  opening?: (plans: MemberPlan[], native: boolean) => MemberPlan | null
}) {
  const storeConfigured = nativeBillingConfigured()
  const native = storeConfigured || isNativeExperience() || !!nativeStoreProvider()
  const store = useNativeMembershipPrices(storeConfigured)
  const [pickedId, setPickedId] = useState<MemberPlanId | null>(null)
  const listed = native && !storeConfigured ? [] : memberPlanOptions({ scope: options.scope, native, storePrices: store.prices })
  const plans = !native && options.adjust ? options.adjust(listed) : listed
  const preselected = options.opening?.(plans, native) ?? plans[0] ?? null
  const selected = plans.find((plan) => plan.id === pickedId) ?? preselected
  const context = () => (typeof options.context === 'function' ? options.context({ plans, native, preselected }) : options.context)

  const select = (id: MemberPlanId) => {
    const plan = plans.find((entry) => entry.id === id)
    if (!plan) return
    setPickedId(id)
    trackEvent('membership_plan_selected', {
      surface: options.surface,
      method: plan.intent.method,
      cycle: plan.intent.cycle,
      offer_version: options.offerVersion,
      ...context(),
    })
  }

  /** Sends the selected plan to the account flow. A native plan waits for its store price. */
  const checkout = (onCheckout: (intent: CheckoutIntent) => void) => {
    // A plan with a key of its own is sold by that key (`useMemberPlanChoice`), never by its intent:
    // the intent would charge the full price under a campaign price.
    if (!selected || !selected.ready || selected.planKey) return
    trackEvent('membership_cta_clicked', {
      surface: options.surface,
      action: 'subscribe',
      method: selected.intent.method,
      cycle: selected.intent.cycle,
      preselected: selected.id === preselected?.id,
      offer_version: options.offerVersion,
      ...(selected.intent.trial ? { trial: true } : {}),
      ...context(),
    })
    onCheckout(selected.intent)
  }

  return { native, store, plans, preselected, selected, select, checkout }
}
