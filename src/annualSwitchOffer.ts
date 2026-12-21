// The annual plan offered to a member who pays the monthly membership on PIX Automático or on a
// monthly card subscription: "12 meses pelo preço de 9". It is the annual card plan that already
// exists (`card-annual`, an Asaas card subscription), not a new price. Migration 0216 holds the rule
// (membership_annual_switch_state): who gets it, from when, and the 90 days after a dismissal.
//
// The website only: App Store 3.1.1/3.1.3 forbid selling a website plan inside the store apps. The
// client asks the server only when its own gates pass, prints the prices of the answer and never
// prices anything. Every failure renders nothing.
import { useCallback, useEffect, useRef, useState } from 'react'
import { useAuth, type AuthValue } from './authContext'
import { getSupabase, type RpcAnswer } from './lib/supabase'
import { isNativeExperience, nativeStoreProvider } from './native'
import { asaasCardOffersAvailable } from './billing'
import { rememberAnnualSwitchClick, trackPosthogEvent } from './analytics'
import { L, fmtNum } from './i18n'

export type AnnualSwitchRail = 'woovi-pix-recurring' | 'asaas-card'
export type AnnualSwitchSurface = 'subscription' | 'account_drawer'
export type AnnualSwitchEvent = 'seen' | 'clicked' | 'dismissed'

/** The answer of membership_annual_switch_offer(). */
export interface AnnualSwitchOffer {
  plan: 'card-annual'
  rail: AnnualSwitchRail
  annualBrl: number
  monthlyBrl: number
  paidUntil: string | null
}

/** The server answer, or null for anything that is not a complete offer. */
export function parseAnnualSwitchOffer(data: unknown): AnnualSwitchOffer | null {
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return null
  const row = data as Record<string, unknown>
  if (row.plan !== 'card-annual') return null
  if (row.rail !== 'woovi-pix-recurring' && row.rail !== 'asaas-card') return null
  const annualBrl = Number(row.annualBrl)
  const monthlyBrl = Number(row.monthlyBrl)
  const offer: AnnualSwitchOffer = {
    plan: 'card-annual',
    rail: row.rail,
    annualBrl,
    monthlyBrl,
    paidUntil: typeof row.paidUntil === 'string' ? row.paidUntil : null,
  }
  return annualSwitchPaidMonths(offer) === null ? null : offer
}

/** The months the year costs (9 for R$90 against R$10), or null when the numbers make no offer. */
export function annualSwitchPaidMonths({ annualBrl, monthlyBrl }: AnnualSwitchOffer): number | null {
  if (!Number.isFinite(annualBrl) || !Number.isFinite(monthlyBrl) || annualBrl <= 0 || monthlyBrl <= 0) return null
  const months = Math.round(annualBrl / monthlyBrl)
  return months > 0 && months < 12 ? months : null
}

/**
 * The account may get the offer: a signed-in member on a timed clock, no Patrono, no store
 * subscription, on the website where the Asaas card sells the annual plan. The cheap fields come
 * first; the platform and billing gates last. A guest, a free player, a Patrono, a lifetime member and
 * the store apps cause no request at all.
 */
export function annualSwitchClientGate(auth: AuthValue): boolean {
  if (!auth.isRegistered || !auth.userId || !auth.paidResolved || !auth.paid) return false
  if (auth.patron || auth.lifetimeMember || auth.lifetimePatron || auth.storeSubscriptionRenews) return false
  if (isNativeExperience() || nativeStoreProvider()) return false
  return asaasCardOffersAvailable()
}

// One request per account per page load, shared by the two surfaces. A single entry: another account
// (or a sign-out) replaces it, a dismissal turns it into "no offer", a failed request is forgotten so
// the next mount asks again.
let cached: { userId: string; offer: Promise<AnnualSwitchOffer | null> } | null = null

function loadAnnualSwitchOffer(userId: string): Promise<AnnualSwitchOffer | null> {
  if (cached?.userId === userId) return cached.offer
  const entry = {
    userId,
    offer: (async () => {
      const client = await getSupabase()
      if (!client) return null
      const reply: RpcAnswer = await client.rpc('membership_annual_switch_offer')
      const { data, error } = reply
      if (error) throw error
      return parseAnnualSwitchOffer(data)
    })().catch((error: unknown) => {
      console.warn('[annual-switch] offer read failed', error)
      if (cached === entry) cached = null
      return null
    }),
  }
  cached = entry
  return entry.offer
}

/** Forgets the cached answer (tests, sign-out). */
export function forgetAnnualSwitchOffer(): void {
  cached = null
}

/** Records what the player did with the card. Fail-soft: false when it was not recorded. */
export async function recordAnnualSwitchEvent(event: AnnualSwitchEvent, surface: AnnualSwitchSurface): Promise<boolean> {
  try {
    const client = await getSupabase()
    if (!client) return false
    const reply: RpcAnswer = await client.rpc('membership_annual_switch_event', { p_event: event, p_surface: surface })
    const { data, error } = reply
    if (error) {
      console.warn(`[annual-switch] ${event} not recorded`, error)
      return false
    }
    return data === true
  } catch (error) {
    console.warn(`[annual-switch] ${event} not recorded`, error)
    return false
  }
}

export interface AnnualSwitchOfferState {
  offer: AnnualSwitchOffer | null
  /** The CTA: records the click (server, PostHog, the mark of the accepted event). */
  click: () => void
  /** "Agora não": hides the card at once and records the dismissal. */
  dismiss: () => void
}

export function useAnnualSwitchOffer(surface: AnnualSwitchSurface): AnnualSwitchOfferState {
  const auth = useAuth()
  const userId = auth.userId
  const eligible = annualSwitchClientGate(auth)
  const [answer, setAnswer] = useState<{ userId: string; offer: AnnualSwitchOffer | null } | null>(null)

  useEffect(() => {
    if (!userId) {
      forgetAnnualSwitchOffer()
      return
    }
    if (!eligible) return
    let live = true
    void loadAnnualSwitchOffer(userId).then((offer) => { if (live) setAnswer({ userId, offer }) })
    return () => { live = false }
  }, [eligible, userId])

  const offer = eligible && answer && answer.userId === userId ? answer.offer : null

  // 'seen' once per mount of a surface, when the card is on screen.
  const seen = useRef(false)
  useEffect(() => {
    if (!offer || seen.current) return
    seen.current = true
    trackPosthogEvent('annual_switch_offer_viewed', { surface, rail: offer.rail })
    void recordAnnualSwitchEvent('seen', surface)
  }, [offer, surface])

  const click = useCallback(() => {
    if (!offer || !userId) return
    trackPosthogEvent('annual_switch_offer_clicked', { surface, rail: offer.rail })
    rememberAnnualSwitchClick(userId, { surface, rail: offer.rail })
    void recordAnnualSwitchEvent('clicked', surface)
  }, [offer, surface, userId])

  const dismiss = useCallback(() => {
    if (!offer || !userId) return
    setAnswer({ userId, offer: null })
    // The server answers null for 90 days now; this page load does not ask again.
    cached = { userId, offer: Promise.resolve(null) }
    trackPosthogEvent('annual_switch_offer_dismissed', { surface, rail: offer.rail })
    void recordAnnualSwitchEvent('dismissed', surface)
  }, [offer, surface, userId])

  return { offer, click, dismiss }
}

/** R$90, R$9,90: whole reais print no cents, as every price of the catalog does (`R$${amountBrl}`). */
function brl(value: number): string {
  const cents = Math.round(value * 100)
  const whole = Math.trunc(cents / 100)
  const rest = cents % 100
  if (rest === 0) return `R$${fmtNum(whole)}`
  return `R$${fmtNum(whole)}${fmtNum(0.5).charAt(1)}${String(rest).padStart(2, '0')}`
}

export interface AnnualSwitchCopy {
  title: string
  body: string
  note: string
  cta: string
  dismiss: string
}

/** The words of the card, from the prices of the answer. Null when the numbers make no offer. */
export function annualSwitchCopy(offer: AnnualSwitchOffer): AnnualSwitchCopy | null {
  const paidMonths = annualSwitchPaidMonths(offer)
  if (paidMonths === null) return null
  const annual = brl(offer.annualBrl)
  const monthly = brl(offer.monthlyBrl)
  return {
    title: L(`12 meses pelo preço de ${paidMonths}`, `12 months for the price of ${paidMonths}`, `12 meses por el precio de ${paidMonths}`),
    body: L(
      `Troque para o anual: ${annual} por ano no cartão, em vez de ${monthly} por mês.`,
      `Switch to yearly: ${annual} a year by card, instead of ${monthly} a month.`,
      `Cámbiate al anual: ${annual} al año con tarjeta, en vez de ${monthly} al mes.`,
    ),
    note: offer.rail === 'woovi-pix-recurring'
      ? L(
          'O anual começa quando acabar o período já pago, e o PIX Automático é cancelado assim que ele for pago.',
          'The year starts when the period you already paid ends, and your automatic PIX is canceled once it is paid.',
          'El año empieza cuando termina el período ya pagado, y el PIX Automático se cancela en cuanto se paga.',
        )
      : L(
          'O anual começa quando acabar o período já pago, e a assinatura mensal no cartão é encerrada assim que ele for pago.',
          'The year starts when the period you already paid ends, and your monthly card subscription ends once it is paid.',
          'El año empieza cuando termina el período ya pagado, y la suscripción mensual con tarjeta termina en cuanto se paga.',
        ),
    cta: L(`Trocar para o anual · ${annual} →`, `Switch to yearly · ${annual} →`, `Cambiar al anual · ${annual} →`),
    dismiss: L('Agora não', 'Not now', 'Ahora no'),
  }
}
