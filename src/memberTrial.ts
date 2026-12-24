// The 7-day free trial of the membership (`trial-7d`, docs/member-trial.md): who is offered it, the
// A/B arm of this device and of the signed-in account, and the words of the offer. The server owns
// the window (`membership_promos`), the account's arm and its eligibility; `asaas-checkout` re-checks
// everything. This module only decides what the website promises.
//
// It stays out of the OTA billing pin on purpose: the store apps never offer a trial, and every rule
// here answers false there before anything else.
import { useEffect, useEffectEvent, useSyncExternalStore } from 'react'
import { deviceFirstSeen, setExperimentArms, trackExperimentExposure } from './analytics'
import { useAuth } from './authContext'
import { asaasCardOffersAvailable, isBrazilBillingHost, priceLabel, type CheckoutResult } from './billing'
import { useBlackFridayAccountOffers } from './blackFriday'
import { refreshMembershipPromoStatus } from './promoStatus'
import { L } from './i18n'
import { getSupabase, type RpcAnswer } from './lib/supabase'
import type { MemberPlan } from './memberPlans'
import { brasiliaDay, trialFirstChargeAt } from './memberTrialDates'
import type { MembershipPromoStatus } from './membershipTiers'
import { isNativeExperience, nativeStoreProvider } from './native'
import { isTrialRefusal, offerErrorMessage, STORE_SUBSCRIPTION_ACTIVE, type TrialRefusalCode } from './offerErrors'

export const TRIAL_DAYS = 7
export const TRIAL_PROMO_KEY = 'trial-7d'

export type MemberTrialVariant = 'trial' | 'control'
export type MemberTrialCohort = 'new' | 'existing'

export interface MemberTrialArm {
  variant: MemberTrialVariant
  cohort: MemberTrialCohort
  /** ISO time of the draw (device) or of the server's answer (account). */
  at: string
}

export interface MemberTrial {
  /** True when every surface of this visitor offers the trial on the monthly card plan. */
  offered: boolean
  days: number
  /** The first charge as the offer says it before the checkout: noon in Brasília, 7 Brasília days from today. */
  firstChargeAt: Date
  /** The arm that applies to this visitor (the account's once signed in), or null before the draw. */
  variant: MemberTrialVariant | null
  cohort: MemberTrialCohort | null
}

const DEVICE_KEY = '38-0:trial-7d'
const accountKey = (userId: string) => `${DEVICE_KEY}:${userId}`
const refusedKey = (userId: string) => `${DEVICE_KEY}:refused:${userId}`

/**
 * How long a trial checkout waits for the account's arm claim before it gives up. A visitor who
 * picked the trial signed out reaches the checkout as soon as the profile loads, often before the
 * claim answered, and the server refuses a trial to an account without an arm.
 */
export const TRIAL_CLAIM_WAIT_MS = 4_000

// ─── Storage ───

function storageGet(key: string): string | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage.getItem(key)
  } catch {
    return null
  }
}

function storageSet(key: string, value: string): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(key, value)
  } catch {
    // Without storage the device is drawn again on the next visit; the account keeps its arm on the server.
  }
}

function storageRemove(key: string): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.removeItem(key)
  } catch {
    // Nothing to remove.
  }
}

function parseArm(value: unknown, fallbackAt?: string): MemberTrialArm | null {
  const entry: unknown = Array.isArray(value) ? value[0] : value
  if (!entry || typeof entry !== 'object') return null
  const { variant, cohort, at } = entry as { variant?: unknown; cohort?: unknown; at?: unknown }
  if (variant !== 'trial' && variant !== 'control') return null
  if (cohort !== 'new' && cohort !== 'existing') return null
  const when = typeof at === 'string' && Number.isFinite(Date.parse(at)) ? at : fallbackAt
  return when ? { variant, cohort, at: when } : null
}

function readStoredArm(key: string): MemberTrialArm | null {
  const raw = storageGet(key)
  if (!raw) return null
  try {
    return parseArm(JSON.parse(raw))
  } catch {
    return null
  }
}

/** The arm drawn on this device, or null before the draw. */
export function readDeviceArm(): MemberTrialArm | null {
  return readStoredArm(DEVICE_KEY)
}

/** The arm the server stored for this account, as this device last heard it, or null. */
export function readAccountArm(userId: string): MemberTrialArm | null {
  return readStoredArm(accountKey(userId))
}

// ─── The store that tells the surfaces an arm or a refusal changed ───

let version = 0
const listeners = new Set<() => void>()

function notify(): void {
  version += 1
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

const readVersion = () => version

// ─── The window ───

/** The `trial-7d` row while the server reports its window open, else null. */
export function openTrialRow(rows: readonly MembershipPromoStatus[], now = Date.now()): MembershipPromoStatus | null {
  const row = rows.find((entry) => entry.key === TRIAL_PROMO_KEY)
  if (!row || !row.active) return null
  if (row.startsAt && Date.parse(row.startsAt) > now) return null
  if (row.endsAt && Date.parse(row.endsAt) <= now) return null
  return row
}

// ─── The device arm ───

/** A uniform number in [0, 1) from the browser's cryptographic source: the 50/50 must not be guessable. */
export function cryptoRandom(): number {
  const values = new Uint32Array(1)
  globalThis.crypto.getRandomValues(values)
  return values[0] / 2 ** 32
}

/**
 * The arm of this device, drawn once and only while the window is open. A device first seen before
 * the window opened is `existing` and always gets the trial: it is the audience of the announcement
 * and stays out of the comparison. A device first seen after is `new`, drawn 50/50.
 */
export function drawDeviceArm(
  row: MembershipPromoStatus | null,
  options: { now?: number; random?: () => number; firstSeen?: string | null } = {},
): MemberTrialArm | null {
  const stored = readDeviceArm()
  if (stored) return stored
  if (!row || !row.active) return null
  const now = options.now ?? Date.now()
  const firstSeen = options.firstSeen === undefined ? deviceFirstSeen(now) : options.firstSeen
  const seen = firstSeen ? Date.parse(firstSeen) : NaN
  const opened = row.startsAt ? Date.parse(row.startsAt) : NaN
  const cohort: MemberTrialCohort = Number.isFinite(seen) && Number.isFinite(opened) && seen < opened ? 'existing' : 'new'
  const variant: MemberTrialVariant = cohort === 'existing' || (options.random ?? cryptoRandom)() < 0.5 ? 'trial' : 'control'
  const arm: MemberTrialArm = { variant, cohort, at: new Date(now).toISOString() }
  storageSet(DEVICE_KEY, JSON.stringify(arm))
  notify()
  return arm
}

// ─── The account arm ───

// One claim per account and page load. A failed or empty answer stays here as null, so this page
// asks no more; the next visit asks again, since nothing was written to the device.
const claims = new Map<string, Promise<MemberTrialArm | null>>()

/**
 * The arm the server keeps for the account: the first claim wins, and every device of the account
 * then follows it. The answer is kept on this device for the account and also written over the
 * device arm, so the device stays in the same arm after a sign-out.
 */
export function claimMemberTrialArm(userId: string, arm: Pick<MemberTrialArm, 'variant' | 'cohort'>): Promise<MemberTrialArm | null> {
  const stored = readAccountArm(userId)
  if (stored) return Promise.resolve(stored)
  const pending = claims.get(userId)
  if (pending) return pending
  const claim = (async (): Promise<MemberTrialArm | null> => {
    try {
      const supabase = await getSupabase()
      if (!supabase) return null
      const reply: RpcAnswer = await supabase.rpc('claim_membership_trial_arm', { p_variant: arm.variant, p_cohort: arm.cohort })
      const { data, error } = reply
      if (error) {
        console.warn('[member-trial] arm claim failed', error.message)
        return null
      }
      const answer = parseArm(data, new Date().toISOString())
      if (!answer) return null
      storageSet(accountKey(userId), JSON.stringify(answer))
      storageSet(DEVICE_KEY, JSON.stringify(answer))
      // The row's `eligible` comes from the stored arm, so it was false until now: read it again
      // at once instead of waiting for the next poll.
      refreshMembershipPromoStatus()
      return answer
    } catch (error) {
      console.warn('[member-trial] arm claim failed', error)
      return null
    } finally {
      notify()
    }
  })()
  claims.set(userId, claim)
  return claim
}

// ─── A checkout that refused the trial ───

/** The account was refused the trial by the checkout, on this page or an earlier one. */
function trialRefused(userId: string | null): boolean {
  return !!userId && !!storageGet(refusedKey(userId))
}

/**
 * The refusals that belong to the account for good: it had a trial or a membership, its payer had a
 * trial, or a store subscription renews. Any other (`-not-offered`, `-closed`, `-plan`) says
 * something of the window or of the arm at that moment, and the promo status that follows says the rest.
 */
const LASTING_REFUSALS: ReadonlySet<string> = new Set([
  'billing-trial-used', 'billing-trial-not-new', 'billing-trial-payer-used', STORE_SUBSCRIPTION_ACTIVE,
])

/**
 * The checkout refused the trial (`409 billing-trial-*`, or a store subscription): the promo status
 * is read again, so its `eligible` follows the server. A lasting refusal also drops the cached arm
 * and is kept on this device, and the surfaces stop promising the trial to this account at once. A
 * check that failed on the server's side is not a refusal: the offer stays, and another try may pass.
 */
export function forgetMemberTrialOffer(userId: string | null, code: string): void {
  if (!userId || code === 'billing-trial-check-failed') return
  if (LASTING_REFUSALS.has(code)) {
    storageRemove(accountKey(userId))
    storageSet(refusedKey(userId), code)
    notify()
  }
  refreshMembershipPromoStatus()
}

/**
 * Why a trial checkout of `userId` must not be asked for, or null when it may. Waits for the arm
 * claim of the account (the one in flight, or one from the device's draw) for at most `waitMs`: no
 * arm, or the control arm, is no trial. Never a reason to open a checkout without the trial.
 */
async function trialCheckoutBlock(userId: string | null, waitMs: number): Promise<TrialRefusalCode | typeof STORE_SUBSCRIPTION_ACTIVE | null> {
  if (!userId) return 'billing-trial-not-offered'
  const refused = storageGet(refusedKey(userId))
  if (refused) return isTrialRefusal(refused) || refused === STORE_SUBSCRIPTION_ACTIVE ? refused : 'billing-trial-not-offered'
  const device = readDeviceArm()
  const claim = readAccountArm(userId) ?? claims.get(userId) ?? (device ? claimMemberTrialArm(userId, device) : null)
  if (!claim) return 'billing-trial-not-offered'
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<'late'>((resolve) => { timer = setTimeout(() => resolve('late'), waitMs) })
  const arm = await Promise.race([Promise.resolve(claim), late]).finally(() => clearTimeout(timer))
  if (arm === 'late') {
    console.warn('[member-trial] arm claim still pending at checkout')
    return 'billing-trial-check-failed'
  }
  if (!arm) return 'billing-trial-check-failed'
  return arm.variant === 'trial' ? null : 'billing-trial-not-offered'
}

/**
 * The checkout of a trial intent: `start` runs only once the account holds the trial arm. Otherwise
 * the answer is the refusal sentence, nothing is opened and nothing is charged; the plans stay
 * purchasable. A refusal of the server is passed to `forgetMemberTrialOffer`.
 */
export async function startMemberTrialCheckout(
  userId: string | null,
  start: () => Promise<CheckoutResult>,
  waitMs = TRIAL_CLAIM_WAIT_MS,
): Promise<CheckoutResult> {
  const blocked = await trialCheckoutBlock(userId, waitMs)
  if (blocked) return { ok: false, error: offerErrorMessage(blocked), code: blocked }
  const result = await start()
  if (!result.ok && (isTrialRefusal(result.code) || result.code === STORE_SUBSCRIPTION_ACTIVE)) forgetMemberTrialOffer(userId, result.code)
  return result
}

// ─── The hook ───

/** The website surface that may sell the trial: Brazilian billing with the Asaas card rail, never a store app. */
function trialSurface(): boolean {
  return !isNativeExperience() && !nativeStoreProvider() && isBrazilBillingHost() && asaasCardOffersAvailable()
}

/**
 * Whether this visitor is offered the 7-day trial, and its arm. Signed out: the device arm. Signed
 * in: the account's arm from the server and the row's `eligible`, after the profile resolved; a
 * member is never offered. The promo rows come from the one status read of the page
 * (`useBlackFridayAccountOffers`), which also says whether the Black Friday member year is in play:
 * then the campaign price is the offer and the trial waits.
 */
export function useMemberTrial(): MemberTrial {
  const auth = useAuth()
  // `now` is the clock of the status readers: the time of the first render, moved on only while a
  // campaign window is open. The server's `active` decides the window, so the clock only dates the
  // first charge the words name.
  const { offers, rows, now } = useBlackFridayAccountOffers({ countdown: false })
  useSyncExternalStore(subscribe, readVersion, readVersion)
  const surface = trialSurface()
  const row = surface ? openTrialRow(rows, now) : null
  const userId = auth.isRegistered ? auth.userId : null
  const resolved = !userId || auth.paidResolved
  const member = auth.paid || auth.patron || auth.lifetimeMember || auth.lifetimePatron
  const nonMember = resolved && !member
  const deviceArm = row ? readDeviceArm() : null
  const accountArm = userId ? readAccountArm(userId) : null
  const arm = userId ? accountArm : deviceArm
  const blackFridayYear = offers.some((offer) => offer.key === 'member-annual')
  const offered = !!row && nonMember && !blackFridayYear && arm?.variant === 'trial'
    && (!userId || (row.eligible === true && !trialRefused(userId)))

  // The device is drawn once, while the window is open.
  const drawable = !!row && !deviceArm
  const drawArm = useEffectEvent(() => {
    if (drawable && row) drawDeviceArm(row)
  })
  useEffect(() => { drawArm() }, [drawable])

  // A signed-in non-member claims the arm once per account and device, from the device's draw.
  const claimable = !!row && !!userId && nonMember && !accountArm && !!deviceArm && !trialRefused(userId)
  const claimArm = useEffectEvent(() => {
    if (claimable && userId && deviceArm) void claimMemberTrialArm(userId, deviceArm)
  })
  useEffect(() => { claimArm() }, [claimable, userId])

  // Exposure, and the arm on every membership funnel event of the session (analytics.ts).
  const variant = row && arm ? arm.variant : null
  const cohort = row && arm ? arm.cohort : null
  const eligibility: boolean | string = userId ? row?.eligible === true : 'guest'
  useEffect(() => {
    if (!variant || !cohort || !nonMember) return
    setExperimentArms({ trial_7d: variant, trial_cohort: cohort })
    trackExperimentExposure({ experimentId: 'trial_7d', variant, eligibility })
  }, [variant, cohort, nonMember, eligibility])

  return { offered, days: TRIAL_DAYS, firstChargeAt: trialFirstChargeAt(now, TRIAL_DAYS), variant, cohort }
}

// ─── Words ───

/** The call label, in place of a price on every member call: `7 dias grátis`. */
export function memberTrialCallLabel(): string {
  return L(`${TRIAL_DAYS} dias grátis`, `${TRIAL_DAYS} days free`, `${TRIAL_DAYS} días gratis`)
}

/** The main button of a surface with the trial plan selected. */
export function memberTrialCta(): string {
  return L(`Começar ${TRIAL_DAYS} dias grátis →`, `Start ${TRIAL_DAYS} days free →`, `Empezar ${TRIAL_DAYS} días gratis →`)
}

/** The short button of the Home line. */
export function memberTrialShortCta(): string {
  return L('Começar grátis →', 'Start free →', 'Empezar gratis →')
}

/** What follows the trial on the Home line: the monthly card price and the cancel. */
export function memberTrialThenLine(): string {
  const price = priceLabel('monthly')
  return L(`depois ${price} · cancele quando quiser`, `then ${price} · cancel anytime`, `después ${price} · cancela cuando quieras`)
}

/**
 * The terms under the button: today nothing, the day and amount of the first charge, the reminder
 * and where to cancel (owner: say clearly WHEN the card is charged and HOW to cancel).
 */
export function memberTrialTerms(plan: Pick<MemberPlan, 'amount'>, firstChargeAt: Date): string {
  const day = brasiliaDay(firstChargeAt)
  return L(
    `Hoje você não paga nada. Em ${day} cobramos ${plan.amount} no cartão e depois todo mês. Avisamos 2 dias antes e você cancela com um toque em Minha assinatura.`,
    `You pay nothing today. On ${day} we charge ${plan.amount} to your card, then every month. We remind you 2 days before, and you cancel with one tap in My subscription.`,
    `Hoy no pagas nada. El ${day} cobramos ${plan.amount} en tu tarjeta y luego cada mes. Te avisamos 2 días antes y cancelas con un toque en Mi suscripción.`,
  )
}

/** The purchase line of the sign-in step for a trial intent: `Cartão · Mensal · 7 dias grátis, depois R$10/mês`. */
export function memberTrialCheckoutLabel(): string {
  const price = priceLabel('monthly')
  return L(
    `Cartão · Mensal · ${TRIAL_DAYS} dias grátis, depois ${price}`,
    `Card · Monthly · ${TRIAL_DAYS} days free, then ${price}`,
    `Tarjeta · Mensual · ${TRIAL_DAYS} días gratis, después ${price}`,
  )
}

// ─── The plan ───

/**
 * The plans of a picker with the trial on the monthly card plan: its badge, button and note say
 * the trial, and its intent asks the checkout for it. The order does not change. Any other plan,
 * and every plan while the trial is not offered, stays as it is.
 */
export function withMemberTrial(plans: MemberPlan[], trial: Pick<MemberTrial, 'offered' | 'days'>): MemberPlan[] {
  if (!trial.offered) return plans
  return plans.map((plan) => {
    if (plan.id !== 'monthly' || plan.planKey || plan.intent.method !== 'card' || plan.intent.cycle !== 'monthly') return plan
    return {
      ...plan,
      intent: { ...plan.intent, trial: true },
      trial: { days: trial.days },
      tag: memberTrialCallLabel(),
      cta: memberTrialCta(),
      note: L(
        `Cartão · hoje R$0 · depois ${plan.amount}${plan.period} · cancele quando quiser`,
        `Card · R$0 today · then ${plan.amount}${plan.period} · cancel anytime`,
        `Tarjeta · hoy R$0 · después ${plan.amount}${plan.period} · cancela cuando quieras`,
      ),
    }
  })
}

/** The trial plan of a list `withMemberTrial` wrote, or null: the plan a picker opens on while the trial is offered. */
export function memberTrialPlanIn(plans: readonly MemberPlan[]): MemberPlan | null {
  return plans.find((plan) => !!plan.trial) ?? null
}

/** The line under the main button: the trial terms for the trial plan, the plan's note for any other. */
export function memberPlanFootnote(plan: MemberPlan, trial: Pick<MemberTrial, 'firstChargeAt'>): string {
  return plan.trial ? memberTrialTerms(plan, trial.firstChargeAt) : plan.note
}
