// One-off PIX -> PIX Automático. A member who paid the one-off PIX is offered PIX Automático of the
// same tier without paying the month again: the mandate is authorized now and its first charge
// waits for the end of the period already paid (woovi-checkout, `start: 'after-paid-period'`).
//
// What the paid screen, the PIX Automático checkout and "Minha assinatura" share lives here: the
// plan that matches, the page's mirror of the server's date rule, and the words. Pure helpers: no
// DOM, no network and no clock of their own (the caller passes `now`). The server decides every
// charge; whatever this file says before the request, the checkout screen shows the server's terms.

import { L, getLang } from './i18n'
import { membershipPlan, membershipPriceLabel, type MembershipTier } from './membershipTiers'
import type { WooviCheckoutStartRequest, WooviPlan } from './wooviBilling'

/** `offer_variant` of every event this offer sends. */
export const PIX_AUTO_OFFER_VARIANT = 'pix_auto_renewal'
/** What the recurring checkout asks the server for. */
export const PIX_AUTO_START: WooviCheckoutStartRequest = 'after-paid-period'

/** The recurring plans this offer sells. */
export type PixAutoPlan = Extract<WooviPlan, 'pix-recurring' | 'patron-pix-recurring'>
/** Where the offer is shown, or what opened it (`email_link`: `/assinatura?renew=auto`). */
export type PixAutoSurface = 'pix_paid' | 'subscription' | 'email_link'

/** What the paid screen asks its host to open. */
export interface PixAutoRenewRequest {
  plan: PixAutoPlan
  start: WooviCheckoutStartRequest
  /** The first charge by the page's mirror of the date rule, or null when it has none to promise. */
  firstChargeAt: string | null
}

const DAY_MS = 86_400_000
// The same constants as the server (woovi-checkout). A clock (`paid_until`, `patron_until`) ends
// GRACE days after the period the member paid for, and a mandate can only start after that period
// when its first charge is MIN_LEAD days or more ahead.
export const PIX_AUTO_GRACE_DAYS = 3
export const PIX_AUTO_MIN_LEAD_DAYS = 4

/**
 * The PIX Automático plan of the same tier as a one-off PIX plan, or null when the offer does not
 * apply. Only the plain 30-day plans have a match: never a gift, a lifetime plan, a year, a Black
 * Friday offer or an upgrade.
 */
export function pixAutoRecurringPlan(plan: string | null | undefined): PixAutoPlan | null {
  if (plan === 'pix') return 'pix-recurring'
  if (plan === 'patron-pix') return 'patron-pix-recurring'
  return null
}

/** The PIX Automático plan of a tier, for a page that knows the tier and not the plan last paid. */
export function pixAutoPlanForTier(tier: MembershipTier): PixAutoPlan {
  return tier === 'patron' ? 'patron-pix-recurring' : 'pix-recurring'
}

/** The clock a tier runs on: `patron_until` for Patrono, `paid_until` for Membro. */
export function pixAutoClockEnd(
  tier: MembershipTier | null | undefined,
  clocks: { paidUntil?: string | null; patronUntil?: string | null },
): string | null {
  return (tier === 'patron' ? clocks.patronUntil : clocks.paidUntil) ?? null
}

function parseTime(iso: string | null | undefined): number | null {
  const parsed = typeof iso === 'string' ? Date.parse(iso) : NaN
  return Number.isFinite(parsed) ? parsed : null
}

/**
 * Mirror of the server rule. The first charge of a mandate that starts after the paid period is the
 * end of that period (the clock minus the grace days). Null when the clock is unknown or that date is
 * less than MIN_LEAD days ahead: the server then charges on approval.
 */
export function pixAutoFirstChargeAt(clockEnd: string | null | undefined, now: number): string | null {
  const end = parseTime(clockEnd)
  if (end === null) return null
  const firstCharge = end - PIX_AUTO_GRACE_DAYS * DAY_MS
  return firstCharge >= now + PIX_AUTO_MIN_LEAD_DAYS * DAY_MS ? new Date(firstCharge).toISOString() : null
}

/** The first charge a host promises before the request, from the account's clock of the plan's tier. */
export function pixAutoFirstChargeForPlan(
  plan: string,
  clocks: { paidUntil?: string | null; patronUntil?: string | null },
  now: number,
): string | null {
  return pixAutoFirstChargeAt(pixAutoClockEnd(membershipPlan(plan)?.tier, clocks), now)
}

/**
 * What the page may say before the request.
 * `deferred`: nothing is charged at the authorization; the first charge is on `firstChargeAt`.
 * `now`: the first charge is made on approval. While the paid period runs (`endsAt`: the clock) it
 * ends too soon to wait for, and the charge adds one month after it; once it is over (`endsAt` null)
 * the month counts from the payment.
 * `unknown`: the page has no clock to judge by.
 */
export type PixAutoTerms =
  | { kind: 'deferred'; firstChargeAt: string }
  | { kind: 'now'; endsAt: string | null }
  | { kind: 'unknown' }

export function pixAutoTerms(clockEnd: string | null | undefined, now: number): PixAutoTerms {
  const end = parseTime(clockEnd)
  if (end === null) return { kind: 'unknown' }
  const firstChargeAt = pixAutoFirstChargeAt(clockEnd, now)
  if (firstChargeAt) return { kind: 'deferred', firstChargeAt }
  return { kind: 'now', endsAt: end > now ? new Date(end).toISOString() : null }
}

/**
 * "Minha assinatura" makes the offer while the paid period is the size of a month: a one-off PIX
 * gives 33 days of access. A member who paid a year by PIX is `pix-once` too, and an invitation to
 * a monthly charge eleven months away is noise there; it shows up when the year is near its end.
 */
export const PIX_AUTO_OFFER_WINDOW_DAYS = 45

/** True while the clock is known and ends inside the offer window (an ended clock counts). */
export function pixAutoOfferDue(clockEnd: string | null | undefined, now: number): boolean {
  const end = parseTime(clockEnd)
  return end !== null && end - now <= PIX_AUTO_OFFER_WINDOW_DAYS * DAY_MS
}

const DATE_LOCALE: Record<string, string> = { pt: 'pt-BR', en: 'en-US', es: 'es-ES' }
// A date this far ahead (a member who paid a year) is ambiguous without its year.
const YEAR_FROM_DAYS = 180

/**
 * A day and a month in the page language: "17/12" (pt, es), "12/17" (en). With `now`, a date half a
 * year or more ahead carries its year. Null for a missing or broken date.
 */
export function pixAutoDateLabel(iso: string | null | undefined, now?: number): string | null {
  const time = parseTime(iso)
  if (time === null) return null
  const far = now !== undefined && time - now >= YEAR_FROM_DAYS * DAY_MS
  return new Date(time).toLocaleDateString(DATE_LOCALE[getLang()] ?? 'pt-BR', {
    day: '2-digit',
    month: '2-digit',
    ...(far ? { year: 'numeric' } : {}),
  })
}

/** Catalog prices of the offer: the PIX Automático month and the one-off PIX it replaces. */
export function pixAutoPrices(plan: PixAutoPlan): { monthly: string; oneOff: string } {
  const recurring = membershipPlan(plan)
  const oneOff = membershipPlan(plan === 'patron-pix-recurring' ? 'patron-pix' : 'pix')
  return {
    monthly: recurring ? membershipPriceLabel(recurring) : 'R$',
    oneOff: oneOff ? membershipPriceLabel(oneOff) : 'R$',
  }
}

export interface PixAutoOfferCopy {
  title: string
  body: string
  cta: string
}

/**
 * The offer block. `period` names the time already paid: `thirty-days` right after a one-off PIX,
 * `paid-period` on "Minha assinatura", where the member may hold more than one month.
 */
export function pixAutoOfferCopy(input: {
  plan: PixAutoPlan
  terms: PixAutoTerms
  period: 'thirty-days' | 'paid-period'
  now?: number
}): PixAutoOfferCopy {
  const { monthly, oneOff } = pixAutoPrices(input.plan)
  const patron = input.plan === 'patron-pix-recurring'
  const title = patron
    ? L(
        'Ative a renovação automática e não perca a moldura de Patrono',
        'Turn on automatic renewal and keep your Patron frame',
        'Activa la renovación automática y no pierdas el marco de Patrono',
      )
    : L(
        'Ative a renovação automática e não perca a borda',
        'Turn on automatic renewal and keep your member frame',
        'Activa la renovación automática y no pierdas el marco de miembro',
      )
  const cta = L('Ativar renovação automática', 'Turn on automatic renewal', 'Activar renovación automática')
  const after = L(
    `Depois, ${monthly} por mês (o PIX avulso custa ${oneOff}). Cancele quando quiser.`,
    `After that, ${monthly} a month (the one-time PIX costs ${oneOff}). Cancel anytime.`,
    `Después, ${monthly} al mes (el PIX por única vez cuesta ${oneOff}). Cancela cuando quieras.`,
  )

  if (input.terms.kind === 'now') {
    const end = pixAutoDateLabel(input.terms.endsAt, input.now)
    // No period is running: the server counts the month from the payment, with nothing to add it to.
    if (!end) {
      return {
        title,
        cta,
        body: L(
          `Ative o PIX Automático: a cobrança de hoje, de ${monthly}, dá 1 mês a partir do pagamento.`,
          `Turn on Automatic PIX: today's charge of ${monthly} gives you 1 month from the payment.`,
          `Activa PIX Automático: el cobro de hoy, de ${monthly}, da 1 mes a partir del pago.`,
        ),
      }
    }
    return {
      title,
      cta,
      body: L(`Seu acesso termina em ${end}. `, `Your access ends on ${end}. `, `Tu acceso termina el ${end}. `) + L(
        `Ative o PIX Automático: a cobrança de hoje, de ${monthly}, soma 1 mês ao fim do período que você já tem.`,
        `Turn on Automatic PIX: today's charge of ${monthly} adds 1 month to the end of the period you already have.`,
        `Activa PIX Automático: el cobro de hoy, de ${monthly}, suma 1 mes al final del período que ya tienes.`,
      ),
    }
  }

  const periodEnds = input.period === 'thirty-days'
    ? L('quando seus 30 dias terminam', 'when your 30 days end', 'cuando terminan tus 30 días')
    : L('quando o período que você já pagou termina', 'when the period you already paid for ends', 'cuando termina el período que ya pagaste')
  const date = input.terms.kind === 'deferred' ? pixAutoDateLabel(input.terms.firstChargeAt, input.now) : null
  const firstCharge = date
    ? L(
        `a 1ª cobrança de ${monthly} é em ${date}, ${periodEnds}`,
        `the first charge of ${monthly} is on ${date}, ${periodEnds}`,
        `el primer cobro de ${monthly} es el ${date}, ${periodEnds}`,
      )
    : L(
        `a 1ª cobrança de ${monthly} só acontece ${periodEnds}`,
        `the first charge of ${monthly} only happens ${periodEnds}`,
        `el primer cobro de ${monthly} solo ocurre ${periodEnds}`,
      )
  return {
    title,
    cta,
    body: L(
      `Autorize o PIX Automático agora. Nada é cobrado hoje: ${firstCharge}. ${after}`,
      `Authorize Automatic PIX now. Nothing is charged today: ${firstCharge}. ${after}`,
      `Autoriza PIX Automático ahora. Hoy no se cobra nada: ${firstCharge}. ${after}`,
    ),
  }
}

// ─── The PIX Automático checkout opened by the offer ───

/** Before the request, when the host's mirror found the date: what the form promises. */
export function pixAutoPromisedTerms(price: string, date: string): string {
  return L(
    `Nada é cobrado hoje. Você autoriza o PIX Automático no app do seu banco e a 1ª cobrança de ${price} é em ${date}.`,
    `Nothing is charged today. You authorize Automatic PIX in your bank app and the first charge of ${price} is on ${date}.`,
    `Hoy no se cobra nada. Autorizas PIX Automático en la app de tu banco y el primer cobro de ${price} es el ${date}.`,
  )
}

/** Before the request, with no date to promise: the whole rule, so neither outcome is a surprise. */
export function pixAutoPendingTerms(price: string): string {
  return L(
    `A 1ª cobrança de ${price} fica para o fim do período que você já pagou. Se ele termina em menos de ${PIX_AUTO_MIN_LEAD_DAYS} dias, a cobrança é feita agora e soma 1 mês ao fim dele.`,
    `The first charge of ${price} waits for the end of the period you already paid for. If it ends in less than ${PIX_AUTO_MIN_LEAD_DAYS} days, the charge is made now and adds 1 month to its end.`,
    `El primer cobro de ${price} queda para el final del período que ya pagaste. Si termina en menos de ${PIX_AUTO_MIN_LEAD_DAYS} días, el cobro se hace ahora y suma 1 mes a su final.`,
  )
}

/** The server answered `deferred`: the terms of the code on screen. */
export function pixAutoDeferredTerms(price: string, date: string | null): string {
  return date
    ? L(
        `Nada é cobrado hoje. 1ª cobrança de ${price} em ${date}.`,
        `Nothing is charged today. First charge of ${price} on ${date}.`,
        `Hoy no se cobra nada. Primer cobro de ${price} el ${date}.`,
      )
    : L(
        `Nada é cobrado hoje. 1ª cobrança de ${price} quando o período que você já pagou terminar.`,
        `Nothing is charged today. First charge of ${price} when the period you already paid for ends.`,
        `Hoy no se cobra nada. Primer cobro de ${price} cuando termine el período que ya pagaste.`,
      )
}

/** The server answered `now` with `append`: the charge is made on approval and extends the running period. */
export function pixAutoAppendTerms(price: string): string {
  return L(
    `A 1ª cobrança de ${price} é feita agora e soma 1 mês ao fim do período que você já pagou.`,
    `The first charge of ${price} is made now and adds 1 month to the end of the period you already paid for.`,
    `El primer cobro de ${price} se hace ahora y suma 1 mes al final del período que ya pagaste.`,
  )
}

/** The screen asked for a later start and the server answered `now`: said above the code. */
export function pixAutoFallbackNote(price: string, append: boolean): string {
  return append
    ? L(
        `Não foi possível agendar a 1ª cobrança para depois. Este código cobra ${price} hoje e soma 1 mês ao fim do período que você já pagou.`,
        `The first charge could not be scheduled for later. This code charges ${price} today and adds 1 month to the end of the period you already paid for.`,
        `No se pudo programar el primer cobro para después. Este código cobra ${price} hoy y suma 1 mes al final del período que ya pagaste.`,
      )
    : L(
        `Não foi possível agendar a 1ª cobrança para depois. Este código cobra ${price} hoje.`,
        `The first charge could not be scheduled for later. This code charges ${price} today.`,
        `No se pudo programar el primer cobro para después. Este código cobra ${price} hoy.`,
      )
}

/** The mandate was approved in the bank and nothing was charged. */
export function pixAutoAuthorizedCopy(price: string, date: string | null): { title: string; body: string } {
  const cancel = L(
    'Você pode cancelar quando quiser em Minha assinatura.',
    'You can cancel anytime in My subscription.',
    'Puedes cancelar cuando quieras en Mi suscripción.',
  )
  const firstCharge = date
    ? L(`A 1ª cobrança de ${price} será em ${date}.`, `The first charge of ${price} will be on ${date}.`, `El primer cobro de ${price} será el ${date}.`)
    : L(
        `A 1ª cobrança de ${price} será no fim do período que você já pagou.`,
        `The first charge of ${price} will be at the end of the period you already paid for.`,
        `El primer cobro de ${price} será al final del período que ya pagaste.`,
      )
  return {
    title: L('Renovação automática ativada', 'Automatic renewal is on', 'Renovación automática activada'),
    body: `${firstCharge} ${cancel}`,
  }
}
