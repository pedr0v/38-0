// The 7-day free trial of the membership once it started (docs/member-trial.md): the server's
// status of the caller's trial, its phase on the clock, the words of every surface that shows it
// and the one-time marks of this device. The offer and the checkout start live in src/memberTrial.ts.
//
// Not in the OTA billing pin, so the gate of the store apps comes in as an argument (`webBilling`,
// the gate of Minha assinatura): inside the apps no word here names a price or a payment method.
import { useEffect, useState, useSyncExternalStore } from 'react'
import { clearPendingMembershipPurchase, hasPendingMembershipPurchase, trackPosthogEvent } from './analytics'
import { useAuth, type AuthValue } from './authContext'
import { L } from './i18n'
import { getSupabase, type RpcAnswer } from './lib/supabase'
import { atNoonBrasilia, brasiliaDay } from './memberTrialDates'
import { DAY_MS } from './planExpiry'
import { errorName } from '../supabase/functions/_shared/errorLabel'

/** The answer of `membership_trial_status()`: the caller's trial, cancelled or converted ones too. */
export interface MemberTrialStatus {
  provider: string
  plan: string
  startedAt: string
  /** When the provider charges the first month. The trial runs until then. */
  firstChargeAt: string
  /** The end of the member clock: a cancelled trial keeps its 7 days, to `firstChargeAt`. */
  accessUntil: string
  canceledAt: string | null
  convertedAt: string | null
  /** The first charge, in reais. Null when the server did not send it. */
  amountBrl: number | null
}

export type MemberTrialPhase = 'running' | 'ending' | 'canceled' | 'converted' | 'over'

/** The game warns the player this many days before the first charge (`membership_trial_reminders_due`). */
export const TRIAL_REMINDER_DAYS = 2

/**
 * The member clock of a trial ends within this many days of now: 7 days to the first charge and the
 * 3 days of grace after it make at most 10, and one more absorbs the hours of the day it started.
 * Any longer clock is a paid period: its account is never asked.
 */
export const TRIAL_CLOCK_DAYS = 11

/** The grace after the first charge (`start_membership_trial`: `paid_until` = first charge + 3 days). */
const TRIAL_GRACE_DAYS = 3

/** A cancelled trial ends at its first charge, at most 7 days and a half after it started. */
const CANCELED_TRIAL_CLOCK_DAYS = 8

/** A paid return whose reconcile said nothing of a trial reads one started this recently as its own. */
const CHECKOUT_TRIAL_WINDOW_MS = 2 * 60 * 60 * 1000

const isoOrNull = (value: unknown): string | null =>
  typeof value === 'string' && Number.isFinite(Date.parse(value)) ? value : null

/** The status as the server sent it, or null when it is not a trial (no row, or a shape we cannot read). */
export function parseMemberTrialStatus(data: unknown): MemberTrialStatus | null {
  const row: unknown = Array.isArray(data) ? data[0] : data
  if (typeof row !== 'object' || row === null) return null
  const entry = row as Record<string, unknown>
  const startedAt = isoOrNull(entry.startedAt)
  const firstChargeAt = isoOrNull(entry.firstChargeAt)
  const accessUntil = isoOrNull(entry.accessUntil)
  if (!startedAt || !firstChargeAt || !accessUntil) return null
  const amount = typeof entry.amountBrl === 'number' ? entry.amountBrl : Number(entry.amountBrl)
  return {
    provider: typeof entry.provider === 'string' ? entry.provider : '',
    plan: typeof entry.plan === 'string' ? entry.plan : '',
    startedAt,
    firstChargeAt,
    accessUntil,
    canceledAt: isoOrNull(entry.canceledAt),
    convertedAt: isoOrNull(entry.convertedAt),
    amountBrl: entry.amountBrl !== null && Number.isFinite(amount) && amount > 0 ? amount : null,
  }
}

/** The caller's trial, or null without one. Throws when the read fails: a failure is not a "no". */
export async function fetchMemberTrialStatus(): Promise<MemberTrialStatus | null> {
  const supabase = await getSupabase()
  if (!supabase) throw new Error('cloud-disabled')
  const reply: RpcAnswer = await supabase.rpc('membership_trial_status')
  const { data, error } = reply
  if (error) throw error
  return parseMemberTrialStatus(data)
}

/**
 * Where a trial stands at `now`. `running` until the first charge, `ending` in its last
 * TRIAL_REMINDER_DAYS, `canceled` while a cancelled trial still gives access. A converted trial is
 * a paid subscription like any other, and a trial whose dates passed is `over`: neither shows.
 */
export function trialPhase(status: MemberTrialStatus | null, now: number): MemberTrialPhase | null {
  if (!status) return null
  if (status.convertedAt) return 'converted'
  if (status.canceledAt) return now < Date.parse(status.accessUntil) ? 'canceled' : 'over'
  const left = Date.parse(status.firstChargeAt) - now
  if (!(left > 0)) return 'over'
  return left <= TRIAL_REMINDER_DAYS * DAY_MS ? 'ending' : 'running'
}

/** True while the first charge is still ahead and nothing cancelled it. */
export function trialRuns(phase: MemberTrialPhase | null): boolean {
  return phase === 'running' || phase === 'ending'
}

/** Whole days to the first charge, for the analytics (`days_left`). */
export function trialDaysLeft(status: MemberTrialStatus, now: number): number {
  return Math.max(0, Math.ceil((Date.parse(status.firstChargeAt) - now) / DAY_MS))
}

// ─── The shared read: one per session and visit ───

/** The provider's `isSessionCurrent`: a new function per session, so it also tells two sessions of one account apart. */
type SessionCheck = AuthValue['isSessionCurrent']

interface TrialSnapshot {
  /** The account of `status`. */
  userId: string | null
  /** The session `status` was read in. The same account in a later session reads again. */
  session: SessionCheck
  status: MemberTrialStatus | null
  loaded: boolean
  /** The latest read of `userId` failed: nothing shows, and the next reader asks again. */
  failed: boolean
  /** Accounts whose trial started on this device in this visit: they are asked before the profile says so. */
  startedHere: readonly string[]
}

const EMPTY: TrialSnapshot = { userId: null, session: undefined, status: null, loaded: false, failed: false, startedHere: [] }
let snapshot = EMPTY
let inflight: { userId: string; session: SessionCheck; promise: Promise<MemberTrialStatus | null | undefined> } | null = null
const listeners = new Set<() => void>()

function publish(next: TrialSnapshot) {
  snapshot = next
  for (const listener of listeners) listener()
}

function read(userId: string, session: SessionCheck): Promise<MemberTrialStatus | null | undefined> {
  const promise: Promise<MemberTrialStatus | null | undefined> = fetchMemberTrialStatus().then(
    (status) => {
      if (inflight?.promise !== promise) return undefined
      inflight = null
      if (session?.() === false) return undefined
      publish({ ...snapshot, userId, session, status, loaded: true, failed: false })
      return status
    },
    (error: unknown) => {
      if (inflight?.promise !== promise) return undefined
      inflight = null
      if (session?.() === false) return undefined
      // A build without the cloud (local dev, a test) has nothing to read: no need to say so.
      if (!(error instanceof Error && error.message === 'cloud-disabled')) console.warn('[member-trial] status failed', error)
      // Not cached: the next reader asks again. Meanwhile nothing shows.
      publish({ ...snapshot, userId, session, status: null, loaded: false, failed: true })
      return undefined
    },
  )
  inflight = { userId, session, promise }
  return promise
}

/**
 * Reads the trial of `userId` again for every reader (after a cancel, after a checkout). A read
 * already on its way may predate the change, so this one follows it. Resolves to the status, null
 * without a trial, or undefined when the read failed.
 */
export function refreshMemberTrialStatus(userId: string, session?: SessionCheck): Promise<MemberTrialStatus | null | undefined> {
  const refresh = () => session?.() === false ? Promise.resolve(undefined) : read(userId, session)
  return inflight?.userId === userId && inflight.session === session ? inflight.promise.then(refresh) : refresh()
}

/**
 * A cancel of `userId` answered after its session left the screen. If the account is back, the read
 * of its return may predate the cancel: reads again in the session that shows it. Any other account
 * on screen is left alone.
 */
export async function rereadReturnedMemberTrial(userId: string): Promise<MemberTrialStatus | null | undefined> {
  const shown = inflight ?? snapshot
  return shown.userId === userId ? refreshMemberTrialStatus(userId, shown.session) : undefined
}

function ensureMemberTrialStatus(userId: string, session: SessionCheck) {
  if (inflight?.userId === userId && inflight.session === session) return
  if (snapshot.userId === userId && snapshot.session === session && snapshot.loaded) return
  void read(userId, session)
}

/** The trial of this account started on this device: its readers ask before the profile shows the new clock. */
export function noteMemberTrialStarted(userId: string) {
  if (snapshot.startedHere.includes(userId)) return
  publish({ ...snapshot, startedHere: [...snapshot.startedHere, userId] })
}

/** Test seam: a new visit. */
export function resetMemberTrialStatusForTests() {
  snapshot = EMPTY
  inflight = null
  refusedShown.clear()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
const readSnapshot = () => snapshot

/**
 * Whether the profile looks like a trial, the only accounts asked for one. Every date of a trial is
 * noon in Brasília (15:00:00Z), and `start_membership_trial` writes `renews_at` = the first charge and
 * `paid_until` = the first charge + 3 days: a running trial ends within TRIAL_CLOCK_DAYS. The cancel
 * clears `renews_at` and moves `paid_until` to the first charge, within 8 days (the profile read
 * gives `renewsAt` = `paidUntil` when `renews_at` is null). A visitor, a free account, a lifetime or a
 * long paid clock, and any clock of another shape are never asked.
 */
export function memberClockMayBeTrial(
  auth: Pick<AuthValue, 'paidResolved' | 'paid' | 'paidUntil' | 'renewsAt' | 'lifetimeMember' | 'lifetimePatron'>,
  now: number,
): boolean {
  if (!auth.paidResolved || !auth.paid || auth.lifetimeMember || auth.lifetimePatron) return false
  const end = auth.paidUntil ? Date.parse(auth.paidUntil) : NaN
  if (!atNoonBrasilia(end) || end - now > TRIAL_CLOCK_DAYS * DAY_MS) return false
  const charge = auth.renewsAt ? Date.parse(auth.renewsAt) : end
  if (charge === end - TRIAL_GRACE_DAYS * DAY_MS) return true
  return charge === end && end - now <= CANCELED_TRIAL_CLOCK_DAYS * DAY_MS
}

export interface MemberTrialView {
  status: MemberTrialStatus | null
  phase: MemberTrialPhase | null
  /** The clock the phase was read at (the reader's mount). */
  now: number
  /** Nothing more to learn: not asked, read, or the read failed. */
  settled: boolean
}

/**
 * The caller's trial, for the accounts where it can matter (`memberClockMayBeTrial`, or a trial
 * that started on this device in this visit). Every reader shares one read per session and visit.
 */
export function useMemberTrialState(): MemberTrialView {
  const auth = useAuth()
  const userId = auth.ready && auth.isRegistered ? auth.userId : null
  const { isSessionCurrent } = auth
  const [now] = useState(Date.now)
  const state = useSyncExternalStore(subscribe, readSnapshot, readSnapshot)
  const asks = !!userId && (state.startedHere.includes(userId) || memberClockMayBeTrial(auth, now))
  useEffect(() => {
    if (asks && userId) ensureMemberTrialStatus(userId, isSessionCurrent)
  }, [asks, userId, isSessionCurrent])
  const mine = asks && state.userId === userId && state.session === isSessionCurrent
  const status = mine ? state.status : null
  return { status, phase: trialPhase(status, now), now, settled: !asks || (mine && (state.loaded || state.failed)) }
}

/** The status alone: see `useMemberTrialState`. */
export function useMemberTrialStatus(): MemberTrialStatus | null {
  return useMemberTrialState().status
}

// ─── Words ───

/** `R$10`, `R$9,90`. */
export function trialAmount(amountBrl: number | null): string | null {
  if (amountBrl === null || !(amountBrl > 0)) return null
  return `R$${Number.isInteger(amountBrl) ? amountBrl : amountBrl.toFixed(2).replace('.', ',')}`
}

/** What is charged: the amount and the card on the website, only "the monthly fee" inside the apps. */
function chargeWords(amountBrl: number | null, webBilling: boolean): string {
  const amount = webBilling ? trialAmount(amountBrl) : null
  if (amount) return L(`${amount} no cartão`, `${amount} to your card`, `${amount} en tu tarjeta`)
  if (webBilling) return L('a mensalidade no cartão', 'the monthly fee to your card', 'la mensualidad en tu tarjeta')
  return L('a mensalidade', 'the monthly fee', 'la mensualidad')
}

export function trialRunningTitle(status: MemberTrialStatus): string {
  const day = brasiliaDay(status.firstChargeAt)
  return L(`Teste grátis até ${day}`, `Free trial until ${day}`, `Prueba gratis hasta el ${day}`)
}

export function trialRunningText(status: MemberTrialStatus, webBilling: boolean): string {
  const day = brasiliaDay(status.firstChargeAt)
  const charge = chargeWords(status.amountBrl, webBilling)
  return L(
    `Em ${day} cobramos ${charge} e depois todo mês. Para não pagar, cancele até lá.`,
    `On ${day} we charge ${charge}, then every month. To pay nothing, cancel before then.`,
    `El ${day} cobramos ${charge} y luego cada mes. Para no pagar, cancela antes.`,
  )
}

/** A cancel whose answer carried no end still tells that nothing is charged. */
export function trialCanceledText(accessUntil: string | null): string {
  if (!accessUntil) return L('Teste cancelado. Nada será cobrado.', 'Trial canceled. Nothing will be charged.', 'Prueba cancelada. No se cobrará nada.')
  const day = brasiliaDay(accessUntil)
  return L(
    `Teste cancelado. Você continua membro até ${day} e nada será cobrado.`,
    `Trial canceled. You stay a member until ${day} and nothing will be charged.`,
    `Prueba cancelada. Sigues siendo miembro hasta el ${day} y no se cobrará nada.`,
  )
}

/**
 * The plan card of a cancelled trial. Nothing was paid on any rail, so while the member clock is
 * still the trial's own the card names the trial and no payment method. Null for a clock that runs
 * past the trial's end: that time was paid for (or given), and the card keeps the words of its rail.
 */
export function trialCanceledRailLabel(accessUntil: string | null, paidUntil: string | null): string | null {
  const end = accessUntil ? Date.parse(accessUntil) : NaN
  const clock = paidUntil ? Date.parse(paidUntil) : NaN
  if (!Number.isFinite(end) || !Number.isFinite(clock) || clock > end) return null
  return L('Teste grátis · sem cobrança', 'Free trial · no charge', 'Prueba gratis · sin cobro')
}

/** The plan line of the account drawer. */
export function trialPlanLine(status: MemberTrialStatus, webBilling: boolean): string {
  const day = brasiliaDay(status.firstChargeAt)
  const amount = webBilling ? trialAmount(status.amountBrl) : null
  return amount
    ? L(`Teste grátis até ${day} · 1ª cobrança de ${amount} nesse dia`, `Free trial until ${day} · first charge of ${amount} that day`, `Prueba gratis hasta el ${day} · primer cobro de ${amount} ese día`)
    : L(`Teste grátis até ${day} · 1ª cobrança nesse dia`, `Free trial until ${day} · first charge that day`, `Prueba gratis hasta el ${day} · primer cobro ese día`)
}

export function trialCancelLabels() {
  return {
    open: L('Cancelar teste grátis', 'Cancel free trial', 'Cancelar prueba gratis'),
    question: L('Cancelar teste?', 'Cancel the trial?', '¿Cancelar la prueba?'),
    confirm: L('Sim, cancelar', 'Yes, cancel', 'Sí, cancelar'),
    back: L('Voltar', 'Back', 'Volver'),
    busy: L('Cancelando…', 'Canceling…', 'Cancelando…'),
  }
}

/** The notice of day 5 (TRIAL_REMINDER_DAYS before the first charge). */
export function trialReminderWords(status: MemberTrialStatus, webBilling: boolean) {
  const day = brasiliaDay(status.firstChargeAt)
  const charge = chargeWords(status.amountBrl, webBilling)
  return {
    title: L(`Seu teste grátis termina em ${day}`, `Your free trial ends on ${day}`, `Tu prueba gratis termina el ${day}`),
    text: L(
      `Nesse dia cobramos ${charge} e a assinatura segue todo mês. Se não quiser pagar, cancele até lá: é um toque e nada é cobrado.`,
      `That day we charge ${charge} and the subscription goes on every month. If you do not want to pay, cancel before then: it is one tap and nothing is charged.`,
      `Ese día cobramos ${charge} y la suscripción sigue cada mes. Si no quieres pagar, cancela antes: es un toque y no se cobra nada.`,
    ),
    keep: L('Continuar membro', 'Stay a member', 'Seguir siendo miembro'),
    cancel: L('Cancelar teste', 'Cancel trial', 'Cancelar prueba'),
  }
}

/** What the player reads back from a trial checkout. */
export type CheckoutTrialNotice =
  | { kind: 'started'; firstChargeAt: string | null; amountBrl: number | null }
  | { kind: 'refused'; reason: string }

export function checkoutTrialWords(notice: CheckoutTrialNotice, webBilling: boolean): { title: string; text: string } {
  if (notice.kind === 'refused') {
    return {
      title: L('Teste grátis não disponível', 'Free trial not available', 'Prueba gratis no disponible'),
      text: notice.reason === 'billing-trial-payer-used'
        ? L(
            'O teste grátis não vale para este pagador (CPF ou cartão já usado em outro teste). Nada foi cobrado. Você pode assinar normalmente.',
            'The free trial does not apply to this payer (the CPF or card was already used in another trial). Nothing was charged. You can subscribe as usual.',
            'La prueba gratis no vale para este pagador (CPF o tarjeta ya usados en otra prueba). No se cobró nada. Puedes suscribirte normalmente.',
          )
        : L('O teste grátis não vale para esta conta. Nada foi cobrado.', 'The free trial does not apply to this account. Nothing was charged.', 'La prueba gratis no vale para esta cuenta. No se cobró nada.'),
    }
  }
  const title = L('Teste grátis ativado', 'Free trial on', 'Prueba gratis activada')
  if (!notice.firstChargeAt) return { title, text: L('Você já é membro.', 'You are a member now.', 'Ya eres miembro.') }
  const day = brasiliaDay(notice.firstChargeAt)
  const charge = chargeWords(notice.amountBrl, webBilling)
  return {
    title,
    text: L(
      `Você já é membro. Em ${day} cobramos ${charge} e depois todo mês. Avisamos 2 dias antes e você cancela com um toque em Minha assinatura.`,
      `You are a member now. On ${day} we charge ${charge}, then every month. We remind you 2 days before, and you cancel with one tap in My subscription.`,
      `Ya eres miembro. El ${day} cobramos ${charge} y luego cada mes. Te avisamos 2 días antes y cancelas con un toque en Mi suscripción.`,
    ),
  }
}

// ─── The return from a trial checkout ───

export type CheckoutTrialAnswer =
  | { state: 'started'; firstChargeAt: string | null; accessUntil: string | null }
  | { state: 'refused'; reason: string }

/** The `trial` of the `asaas-reconcile` answer, or null for a checkout without a trial. */
export function checkoutTrialAnswer(raw: unknown): CheckoutTrialAnswer | null {
  if (typeof raw !== 'object' || raw === null) return null
  const entry = raw as Record<string, unknown>
  if (entry.state === 'started') return { state: 'started', firstChargeAt: isoOrNull(entry.firstChargeAt), accessUntil: isoOrNull(entry.accessUntil) }
  if (entry.state === 'refused') return { state: 'refused', reason: typeof entry.reason === 'string' ? entry.reason : 'unknown' }
  return null
}

const STARTED_MARK = '38-0:member-trial-started:'
const REMINDER_MARK = '38-0:member-trial-reminder:'
// A refusal is told once per visit: the poll of the return may read the same answer again.
const refusedShown = new Set<string>()

function storedMark(key: string): string | null {
  try { return typeof localStorage === 'undefined' ? null : localStorage.getItem(key) } catch { return null }
}
function storeMark(key: string, value: string) {
  try { if (typeof localStorage !== 'undefined') localStorage.setItem(key, value) } catch { /* private mode */ }
}

/**
 * A paid return whose reconcile said nothing of a trial (another tab, or the webhook was first):
 * a running trial that started within CHECKOUT_TRIAL_WINDOW_MS is the one this checkout started.
 * Asked only when a purchase would otherwise be counted.
 */
async function trialStartedByCheckout(userId: string, session: SessionCheck): Promise<CheckoutTrialAnswer | null> {
  if (!hasPendingMembershipPurchase()) return null
  const status = await refreshMemberTrialStatus(userId, session)
  const now = Date.now()
  if (!status || !trialRuns(trialPhase(status, now))) return null
  if (now - Date.parse(status.startedAt) > CHECKOUT_TRIAL_WINDOW_MS) return null
  return { state: 'started', firstChargeAt: status.firstChargeAt, accessUntil: status.accessUntil }
}

/**
 * The trial side of a return from the checkout (`?paid=1`). `raw` is the `trial` of the reconcile
 * answer, `paid` the profile read after it. Null when the return was no trial: the caller counts
 * the purchase as before. Otherwise a trial is not a payment: no `membership_purchased`, and the
 * pending purchase of the checkout start is dropped. `notice` is what to show, once: the
 * confirmation once per account (a mark in localStorage, with `trial_started`), a refusal once per
 * visit (with `trial_refused`).
 */
export async function settleCheckoutTrial(
  userId: string,
  raw: unknown,
  paid: boolean,
  session?: SessionCheck,
): Promise<{ refused: boolean; notice: CheckoutTrialNotice | null } | null> {
  const answer = checkoutTrialAnswer(raw) ?? (paid ? await trialStartedByCheckout(userId, session) : null)
  if (!answer) return null
  clearPendingMembershipPurchase()
  if (answer.state === 'refused') {
    if (refusedShown.has(userId)) return { refused: true, notice: null }
    refusedShown.add(userId)
    // A lasting refusal (this payer had a trial) stops the "7 days free" offer on this device at
    // once, as a refusal of the checkout itself does; the promo status read again says the rest.
    try {
      const { forgetMemberTrialOffer } = await import('./memberTrial')
      forgetMemberTrialOffer(userId, answer.reason)
    } catch (error) {
      console.warn('[member-trial] refusal not kept', errorName(error))
    }
    trackPosthogEvent('trial_refused', { reason: answer.reason })
    return { refused: true, notice: { kind: 'refused', reason: answer.reason } }
  }
  if (storedMark(STARTED_MARK + userId)) return { refused: false, notice: null }
  // Marked before the read, so a second poll of the same return never counts it twice.
  storeMark(STARTED_MARK + userId, '1')
  noteMemberTrialStarted(userId)
  const status = await refreshMemberTrialStatus(userId, session)
  trackPosthogEvent('trial_started', { provider: status?.provider || 'asaas', plan: status?.plan || undefined })
  return {
    refused: false,
    notice: { kind: 'started', firstChargeAt: answer.firstChargeAt ?? status?.firstChargeAt ?? null, amountBrl: status?.amountBrl ?? null },
  }
}

// ─── The notice of day 5 ───

export interface MemberTrialReminder {
  status: MemberTrialStatus | null
  open: boolean
  /** Nothing (left) to show: the sales notices may follow. */
  settled: boolean
  dismiss: () => void
}

/**
 * The in-game warning TRIAL_REMINDER_DAYS before the first charge: in phase `ending`, once per trial
 * and device (a mark with the trial's `startedAt`), only while `eligible` (the Home, nothing over
 * it). The mark is written when the notice opens, as the account notices count one as shown.
 */
export function useMemberTrialReminder(eligible: boolean): MemberTrialReminder {
  const auth = useAuth()
  const { status, phase, now, settled } = useMemberTrialState()
  const userId = auth.isRegistered ? auth.userId : null
  const key = userId && status ? `${userId}:${status.startedAt}` : null
  const [opened, setOpened] = useState<string | null>(null)
  const [closed, setClosed] = useState<string | null>(null)
  const showing = !!key && opened === key && closed !== key
  const due = !!key && !!status && phase === 'ending' && opened !== key && storedMark(REMINDER_MARK + userId) !== status.startedAt
  useEffect(() => {
    if (!eligible || !due || !key || !userId || !status) return
    storeMark(REMINDER_MARK + userId, status.startedAt)
    trackPosthogEvent('trial_reminder_viewed', { days_left: trialDaysLeft(status, now) })
    setOpened(key)
  }, [eligible, due, key, userId, status, now])
  return {
    status,
    open: eligible && showing,
    settled: settled && !due && !showing,
    dismiss: () => { if (key) setClosed(key) },
  }
}

// A tap on "Cancelar teste" of the notice opens Minha assinatura with the confirm of the trial block
// already open. The page reads the request once.
type TrialSession = Pick<AuthValue, 'userId' | 'isSessionCurrent'>
let cancelRequested: TrialSession | null = null
export function requestTrialCancelConfirm({ userId, isSessionCurrent }: TrialSession) {
  cancelRequested = { userId, isSessionCurrent }
}
export function trialCancelConfirmRequested(auth: TrialSession): boolean {
  return cancelRequested?.userId === auth.userId && cancelRequested.isSessionCurrent === auth.isSessionCurrent
}
export function clearTrialCancelConfirmRequest() { cancelRequested = null }

/** `trial_canceled`, after the server cancelled a running trial. */
export function trackTrialCanceled(status: MemberTrialStatus | null, surface: string, now: number) {
  trackPosthogEvent('trial_canceled', { surface, days_left: status ? trialDaysLeft(status, now) : undefined })
}
