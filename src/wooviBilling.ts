import { invokeConfirmed, SESSION_UNAVAILABLE, type Confirmation } from './confirmedRequest'
import { billingCountry, billingRegionPayload } from './billingRegion'
import { getSupabase, type InvokeAnswer } from './lib/supabase'
import { nativeStoreProvider } from './native'
import { hasJsonBody } from './rpcAnswer'
import { L } from './i18n'
import { clearWooviAttempt, replaceWooviAttempt } from './wooviAttempt'
import { isOfferErrorCode, offerErrorMessage, STORE_SUBSCRIPTION_ACTIVE } from './offerErrors'

import type { CheckoutContext, CheckoutPlan } from './billing'
import type { MembershipTier } from './membershipTiers'

/** Every plan Woovi charges over PIX. The server owns the price for each one. */
export type WooviPlan = Extract<CheckoutPlan,
  | 'pix'
  | 'pix-recurring'
  | 'patron-pix'
  | 'patron-pix-recurring'
  | 'patron-pix-lifetime-member'
  | 'patron-pix-recurring-lifetime-member'
  | 'gift-pix'
  | 'gift-patron-pix'
  | 'lifetime-member'
  | 'lifetime-patron'
  | 'patron-pix-annual'
  | 'black-2026-member-annual-pix'
  | 'black-2026-patron-annual-pix'
  | 'black-2026-patron-upgrade-pix'
>
/**
 * The payer of a PIX Automático. Woovi registers the authorization with the name and the CPF/CNPJ
 * (the e-mail comes from the account, on the server). The address goes only when Woovi refused a
 * request without it and the form then asked for one.
 */
export type WooviCustomer = {
  name: string
  taxId: string
  phone?: string
  address?: {
    zipcode: string
    street: string
    number: string
    neighborhood: string
    city: string
    state: string
    complement?: string
    country: 'BR'
  }
}
/**
 * A PIX Automático asked to start when the period the account already paid for ends (the offer made
 * to a one-off PIX payer). Only recurring plans read it; the server decides and says what it did.
 */
export type WooviCheckoutStartRequest = 'after-paid-period'
/**
 * When the first charge of the code on screen happens. `deferred`: the bank app only authorizes the
 * mandate, nothing is charged, and the first charge is made on `firstChargeAt`. `now`: the first
 * charge is made on approval; `append` says its month is added after the period that is running.
 */
export type WooviCheckoutStart =
  | { mode: 'deferred'; firstChargeAt: string }
  | { mode: 'now'; append: boolean }
/**
 * A request that brought no charge and no status. `error` is the text the player reads. For an App
 * Store or Google Play subscription that renews (0184) it says where the plan changes.
 */
type Failure = {
  ok: false
  error: string
  resumeAttemptId?: string
  /**
   * The error code the server answered with, as it sent it. Absent when the request never got an
   * answer from the function (no session, no network, a store build). The screens read it to tell a
   * refusal from an answer that only asks to wait, as `woovi-checkout-in-progress` does.
   */
  code?: string
  /** The form field the server could not use, for the PIX Automático form to mark. */
  field?: 'name' | 'taxId'
  /** Woovi refused a PIX Automático without an address: the form asks for it and tries again. */
  askAddress?: true
}
export type WooviCheckoutResult = Failure | {
  ok: true
  provider: 'woovi'
  plan: WooviPlan
  attemptId: string
  status: 'pending'
  brCode: string
  qrCodeImage?: string
  expiresAt?: string
  tier?: MembershipTier
  gift?: boolean
  /** Public display name of a gift recipient. The server never returns their account id. */
  recipientName?: string
  /** The gift charge was open already and keeps the note it was opened with, not the one of this request. */
  giftMessageKept?: boolean
  /** What the player pays, after any pro-rata upgrade credit. The server decides it. */
  amountBrl?: number
  creditBrl?: number
  creditDays?: number
  upgradeFrom?: 'pix' | 'card' | 'pix-recurring'
  /** Absent on one-off plans and on a server older than the field: read it as `now`, no `append`. */
  start?: WooviCheckoutStart
}
export type WooviStatusResult = Failure | {
  ok: true
  /**
   * `authorized`: the mandate of a `deferred` checkout was approved in the bank. No payment exists
   * yet, so `paid` stays false; the account keeps its paid time and now renews by PIX Automático.
   */
  status: 'pending' | 'paid' | 'authorized' | 'expired' | 'canceled' | 'failed'
  /** With `authorized`: when the first charge will be made. */
  firstChargeAt?: string
  /** Why a canceled Black Friday PIX ended: `superseded`, the player chose the card for the same offer. */
  reason?: 'superseded'
  paid: boolean
  paidUntil?: string
  patronUntil?: string
  tier?: MembershipTier
  gift?: boolean
  lifetime?: boolean
}

function errorMessage(code?: string): string {
  if (code === 'not-authenticated' || code === 'unauthorized') {
    return L('Entre na sua conta para continuar.', 'Sign in to continue.', 'Inicia sesión para continuar.')
  }
  if (code === 'billing-gift-recipient-mismatch') {
    return L('Este PIX é de outro destinatário. Feche e abra o presente novamente.', 'This PIX belongs to another recipient. Close and reopen the gift.', 'Este PIX es de otro destinatario. Cierra y vuelve a abrir el regalo.')
  }
  if (code === 'billing-gift-self') {
    return L('Esse presente é para outra pessoa. Escolha outro jogador.', 'A gift goes to another player. Pick someone else.', 'Un regalo es para otra persona. Elige a otro jugador.')
  }
  if (code === 'billing-gift-recipient-not-found' || code === 'billing-gift-recipient-required') {
    return L('Não achei esse jogador. Confira o apelido ou a chave pública.', 'That player was not found. Check the nickname or public key.', 'No encontré a ese jugador. Revisa el apodo o la clave pública.')
  }
  if (code === 'billing-gift-message-too-long') {
    return L('O recado passa de 140 caracteres.', 'The note is longer than 140 characters.', 'La nota supera los 140 caracteres.')
  }
  if (code === STORE_SUBSCRIPTION_ACTIVE) return offerErrorMessage(code)
  if (code === 'billing-plan-not-eligible') {
    return L('Esse preço é só para membro vitalício.', 'That price is only for a lifetime member.', 'Ese precio es solo para miembro vitalicio.')
  }
  if (code === 'billing-promo-closed') {
    return L('Essa promoção está fechada.', 'That promo is closed.', 'Esa promoción está cerrada.')
  }
  if (code === 'billing-promo-sold-out') {
    return L('Essa promoção esgotou.', 'That promo sold out.', 'Esa promoción se agotó.')
  }
  if (code === 'woovi-recurring-refused') {
    return L('A Woovi não aceitou esses dados. Confira o nome e o CPF ou CNPJ e tente de novo.', 'Woovi did not accept these details. Check the name and the CPF or CNPJ and try again.', 'Woovi no aceptó estos datos. Revisa el nombre y el CPF o CNPJ e inténtalo de nuevo.')
  }
  if (code?.includes('customer') || code?.includes('tax-id')) {
    return L('Confira os dados informados e tente novamente.', 'Check your details and try again.', 'Revisa tus datos e inténtalo de nuevo.')
  }
  if (code?.includes('unavailable') || code?.includes('not-configured') || code?.includes('disabled')) {
    return L('Pix indisponível no momento. Tente novamente ou escolha outra forma de pagamento.', 'PIX is currently unavailable. Try again or choose another payment method.', 'PIX no está disponible. Inténtalo de nuevo o elige otro método de pago.')
  }
  if (code?.includes('active-subscription')) {
    return L('Você já tem uma assinatura ativa. Gerencie-a na sua conta.', 'You already have an active subscription. Manage it in your account.', 'Ya tienes una suscripción activa. Gestiónala en tu cuenta.')
  }
  if (code === 'woovi-active-checkout') {
    return L('Você tem um Pix Automático pendente. Retome a autorização no navegador onde começou ou cancele-a no app do banco antes de iniciar outra.', 'You have a pending Automatic PIX. Resume it in the original browser or cancel it in your bank app before starting another.', 'Tienes un PIX Automático pendiente. Retómalo en el navegador original o cancélalo en tu banco antes de iniciar otro.')
  }
  if (code === 'woovi-checkout-in-progress') {
    return L('Seu PIX está sendo preparado. Aguarde alguns segundos e tente novamente.', 'Your PIX is being prepared. Wait a few seconds and try again.', 'Tu PIX se está preparando. Espera unos segundos e inténtalo de nuevo.')
  }
  return L('Não foi possível consultar a Woovi. Tente novamente.', 'Unable to reach Woovi. Please try again.', 'No se pudo consultar Woovi. Inténtalo de nuevo.')
}

function failureFromResponse(data: unknown, plan?: unknown): Failure {
  const response = data && typeof data === 'object' ? data as Record<string, unknown> : {}
  const code = typeof response.error === 'string' ? response.error : undefined
  const resumeAttemptId = code === 'woovi-active-checkout' && typeof response.resumeAttemptId === 'string'
    && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(response.resumeAttemptId)
    ? response.resumeAttemptId : undefined
  // The annual Patrono plan and Black Friday share their own reasons (window closed, not eligible).
  const offerPlan = plan === 'patron-pix-annual' || (typeof plan === 'string' && plan.startsWith('black-2026-'))
  const error = offerPlan && isOfferErrorCode(code) ? offerErrorMessage(code) : errorMessage(code)
  const field = code === 'invalid-recurring-customer' && (response.field === 'name' || response.field === 'taxId')
    ? response.field : undefined
  return {
    ok: false,
    error,
    ...(code ? { code } : {}),
    ...(resumeAttemptId ? { resumeAttemptId } : {}),
    ...(field ? { field } : {}),
    ...(code === 'woovi-recurring-refused' && response.askAddress === true ? { askAddress: true as const } : {}),
  }
}

type WooviEndpoint = 'woovi-checkout' | 'woovi-status' | 'woovi-cancel'

/**
 * The only Woovi endpoint a store build calls. The apps sell through their store only (App Store
 * 3.1.1, Google Play billing), so the Pix sale (woovi-checkout) and its status poll (woovi-status)
 * stay closed there without a request. Stopping the renewal of a PIX Automático bought on the website
 * sells nothing, and the member must be able to do it from the app, as Asaas and Stripe members do.
 */
const NATIVE_ALLOWED_ENDPOINTS: ReadonlySet<WooviEndpoint> = new Set(['woovi-cancel'])

async function invoke(name: WooviEndpoint, body: Record<string, unknown>, origin?: Confirmation): Promise<Record<string, unknown>> {
  if (nativeStoreProvider() && !NATIVE_ALLOWED_ENDPOINTS.has(name)) return { ok: false, error: errorMessage('unavailable') }
  const sb = await getSupabase()
  if (!sb) return { ok: false, error: errorMessage('not-configured') }
  try {
    let answer: InvokeAnswer
    if (origin) {
      answer = await invokeConfirmed(sb, name, body, origin)
    } else {
      const { data: auth } = await sb.auth.getSession()
      if (!auth.session) return { ok: false, error: errorMessage('not-authenticated') }
      answer = await sb.functions.invoke(name, { body })
    }
    const { data, error } = answer
    if (error?.message === SESSION_UNAVAILABLE) return { ok: false, error: offerErrorMessage(SESSION_UNAVAILABLE), code: SESSION_UNAVAILABLE }
    if (error) {
      try {
        const response: unknown = hasJsonBody(error.context) ? await error.context.json() : undefined
        return failureFromResponse(response, body.plan)
      } catch { /* Network errors may have no JSON response. */ }
      return failureFromResponse(null)
    }
    if (!data || typeof data !== 'object' || !('ok' in data) || data.ok !== true) {
      return failureFromResponse(data, body.plan)
    }
    return data as Record<string, unknown>
  } catch {
    return { ok: false, error: errorMessage() }
  }
}

export async function createWooviCheckout(input: {
  plan: WooviPlan
  attemptId: string
  customer?: WooviCustomer
  recipient?: string
  message?: string
  /** A gift bought inside a multiplayer room. The server drops a room the payer does not sit in. */
  context?: CheckoutContext
  /** PIX Automático only: start the mandate when the period already paid ends. */
  start?: WooviCheckoutStartRequest
  /** The session on screen: the request goes only with it. */
  owner?: Confirmation
}): Promise<WooviCheckoutResult> {
  if (billingCountry() !== undefined && billingCountry() !== 'BR') {
    return { ok: false, error: errorMessage('unavailable') }
  }
  const { owner, ...request } = input
  const result = await invoke('woovi-checkout', { ...request, ...billingRegionPayload() }, owner)
  if (result.ok === false) {
    const failure = result as Failure
    if (failure.resumeAttemptId) replaceWooviAttempt(input.attemptId, failure.resumeAttemptId)
    return failure
  }
  if (result.provider !== 'woovi' || result.plan !== input.plan || result.attemptId !== input.attemptId
    || result.status !== 'pending' || typeof result.brCode !== 'string' || !result.brCode) {
    return { ok: false, error: errorMessage() }
  }
  // Only a well-formed `start` reaches the screen: it prints the terms of the charge from it.
  const checkout = { ...result }
  const start = checkoutStart(result.start)
  if (start) checkout.start = start
  else delete checkout.start
  return checkout as WooviCheckoutResult
}

function checkoutStart(value: unknown): WooviCheckoutStart | undefined {
  if (!value || typeof value !== 'object') return undefined
  const { mode, firstChargeAt, append } = value as Record<string, unknown>
  // A deferred start with a date the page cannot read is still deferred: nothing is charged today.
  if (mode === 'deferred') return { mode, firstChargeAt: typeof firstChargeAt === 'string' ? firstChargeAt : '' }
  if (mode === 'now') return { mode, append: append === true }
  return undefined
}

export async function getWooviCheckoutStatus(attemptId: string, owner?: Confirmation): Promise<WooviStatusResult> {
  const result = await invoke('woovi-status', { attemptId }, owner)
  if (result.ok === false) return result as Failure
  if (!['pending', 'paid', 'authorized', 'expired', 'canceled', 'failed'].includes(String(result.status))) {
    return { ok: false, error: errorMessage() }
  }
  // A mandate approval or any unrelated truthy field never counts as a payment: `authorized` ends
  // the wait of a deferred PIX Automático with `paid` false.
  if (result.status !== 'pending') clearWooviAttempt(attemptId)
  const status = { ...result }
  if (typeof status.firstChargeAt !== 'string') delete status.firstChargeAt
  return { ...status, ok: true, paid: result.status === 'paid' } as WooviStatusResult
}

export async function cancelWooviSubscription(origin?: Confirmation): Promise<{ ok: boolean; error?: string }> {
  const result = await invoke('woovi-cancel', {}, origin)
  if (result.ok === false) return result as Failure
  return result.canceled === true ? { ok: true } : { ok: false, error: errorMessage() }
}
