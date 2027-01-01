import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type FormEvent } from 'react'
import { holdPaymentScreen } from '../ads'
import { trackPosthogEvent } from '../analytics'
import { pixRecurringAvailable, type CheckoutContext } from '../billing'
import type { Confirmation } from '../confirmedRequest'
import { L } from '../i18n'
import { membershipPlan, membershipPriceLabel } from '../membershipTiers'
import { isNativeExperience, nativeStoreProvider } from '../native'
import { STORE_SUBSCRIPTION_ACTIVE } from '../offerErrors'
import {
  PIX_AUTO_OFFER_VARIANT,
  PIX_AUTO_START,
  pixAutoAppendTerms,
  pixAutoAuthorizedCopy,
  pixAutoClockEnd,
  pixAutoDateLabel,
  pixAutoDeferredTerms,
  pixAutoFallbackNote,
  pixAutoOfferCopy,
  pixAutoPendingTerms,
  pixAutoPromisedTerms,
  pixAutoRecurringPlan,
  pixAutoTerms,
  type PixAutoRenewRequest,
  type PixAutoTerms,
} from '../pixAutoRenewal'
import { taxIdDigits, taxIdProblem } from '../taxId'
import { replaceWooviAttempt } from '../wooviAttempt'
import {
  createWooviCheckout,
  getWooviCheckoutStatus,
  type WooviCheckoutResult,
  type WooviCheckoutStart,
  type WooviCheckoutStartRequest,
  type WooviCustomer,
  type WooviPlan,
  type WooviStatusResult,
} from '../wooviBilling'
import { payerIsCompany, payerNameComplete } from '../../supabase/functions/_shared/payerName'
import { CheckoutField } from './CheckoutField'
import { PixAutoRenewalOffer } from './PixAutoRenewalOffer'
import './WooviPixCheckout.css'

const STATUS_POLL_MS = 3_000
/**
 * `woovi-checkout` answers this while another request of the account is creating the very charge
 * that was asked for: another tab that came a moment earlier, a second tap. It is no refusal. The
 * code exists as soon as Woovi answers that request, so the screen asks again by itself, up to
 * `IN_PROGRESS_RETRIES` times with `IN_PROGRESS_WAIT_MS` between them, and keeps saying the PIX is
 * being prepared. Only after the last one it shows the error.
 */
const CHECKOUT_IN_PROGRESS = 'woovi-checkout-in-progress'
const IN_PROGRESS_RETRIES = 4
const IN_PROGRESS_WAIT_MS = 1_500

type CustomerPrefill = {
  name?: string
  taxId?: string
  phone?: string
  address?: Partial<WooviCustomer['address']>
}

export interface WooviPixCheckoutProps {
  plan: WooviPlan
  attemptId: string
  customer?: CustomerPrefill
  /** Public identifier of a gift recipient: a 64-hex user key or a multiplayer slug. */
  recipient?: string
  /** Display name of the gift recipient, when the caller already knows it. The server name wins. */
  recipientName?: string
  /** Optional note the recipient reads. */
  message?: string
  /** A gift bought inside a multiplayer room. The server announces it in that room. */
  context?: CheckoutContext
  /** The session on screen: every request of this checkout is only for it. */
  owner?: Confirmation
  /** Label of the link that leaves an unpaid checkout. */
  backLabel?: string
  /** Label of the button that leaves a paid checkout. */
  doneLabel?: string
  onPaid: () => void | Promise<void>
  onBack: () => void
  /**
   * "Voltar aos planos" of a PIX that the card checkout of the same Black Friday offer canceled: the
   * host shows the offers again. Without it, that button calls `onBack`.
   */
  onPlans?: () => void
  /**
   * PIX Automático only: ask the server to start the mandate when the period the account already
   * paid for ends, so nothing is charged at the authorization. The server may still answer with a
   * charge on approval; the screen prints the terms it answered, never the ones it asked for.
   */
  start?: WooviCheckoutStartRequest
  /**
   * With `start`: the first charge by the host's mirror of the date rule (src/pixAutoRenewal.ts),
   * shown before the request. Without it the form states the rule and promises no date.
   */
  firstChargeAt?: string | null
  /**
   * The paid screen of a one-off PIX (`pix`, `patron-pix`) offers PIX Automático of the same tier
   * when the host passes this, on the website and where PIX Automático is sold. The host opens that
   * checkout with the `start` of the request, under a new attempt.
   */
  onAutoRenew?: (request: PixAutoRenewRequest) => void
  /**
   * The mandate of a deferred start was approved in the bank and nothing was charged. Called once.
   * The host reads the account again; it is not a payment.
   */
  onAuthorized?: () => void | Promise<void>
}

type CheckoutDetails = {
  attemptId: string
  brCode: string
  qrCodeImage?: string
  expiresAt?: string
}

type FormFields = {
  name: string
  taxId: string
  zipcode: string
  street: string
  number: string
  neighborhood: string
  city: string
  state: string
}
type FieldKey = keyof FormFields
type FieldReason = 'missing' | 'length' | 'check_digit' | 'too_long' | 'incomplete'

/** PIX Automático asks for two fields. Woovi registers the authorization with them. */
const PAYER_FIELDS: readonly FieldKey[] = ['name', 'taxId']
/** Asked only after Woovi refused a request that had no address (see `askAddress`). */
const ADDRESS_FIELDS: readonly FieldKey[] = ['zipcode', 'state', 'street', 'number', 'neighborhood', 'city']
/** The names PostHog gets. Never what was typed. */
const FIELD_EVENT_NAME: Record<FieldKey, string> = {
  name: 'name',
  taxId: 'tax_id',
  zipcode: 'zipcode',
  street: 'street',
  number: 'number',
  neighborhood: 'neighborhood',
  city: 'city',
  state: 'state',
}

type View = 'customer' | 'creating' | 'waiting' | 'error' | 'paid' | 'authorized'
type CopyState = 'idle' | 'copied' | 'manual'
/**
 * What "Gerar outro código" answered while the code on screen is the open one. `same`: it can still
 * be paid. `checking`: its countdown reached zero and the server has not ended it yet. `failed`: no answer.
 */
type RegenerateNote = 'same' | 'checking' | 'failed'
/**
 * `superseded`: the card checkout of the same Black Friday offer canceled this PIX (0178).
 * `store`: the server sells this account no plan of its own while its App Store or Google Play
 * subscription renews (0184). Another try gets the same answer, so only the way back is offered.
 */
type ErrorKind = 'creation' | 'terminal' | 'superseded' | 'store'
type OpenedCheckout = Extract<WooviCheckoutResult, { ok: true }>
/** A server older than the field, or a one-off plan: the charge is made on approval, as always. */
const CHARGED_NOW: WooviCheckoutStart = { mode: 'now', append: false }

function initialFields(customer?: CustomerPrefill): FormFields {
  return {
    name: customer?.name ?? '',
    taxId: customer?.taxId ?? '',
    zipcode: customer?.address?.zipcode ?? '',
    street: customer?.address?.street ?? '',
    number: customer?.address?.number ?? '',
    neighborhood: customer?.address?.neighborhood ?? '',
    city: customer?.address?.city ?? '',
    state: customer?.address?.state ?? '',
  }
}

function fieldProblem(field: FieldKey, fields: FormFields): FieldReason | null {
  const value = fields[field].trim()
  if (field === 'taxId') return taxIdProblem(value)
  if (!value) return 'missing'
  if (field === 'name') {
    if (value.length > 160) return 'too_long'
    // The document says which name is asked: a full name with a CPF, the registered name of the
    // company with a CNPJ. The name is the first field, so until the document is a whole CPF or CNPJ
    // (its own field holds the form meanwhile) a short name is not judged: a company would be asked
    // for a surname before it could type its CNPJ. Then the rule is the one woovi-checkout applies.
    if (taxIdProblem(fields.taxId)) return null
    return payerNameComplete(value, fields.taxId) ? null : 'incomplete'
  }
  if (field === 'zipcode') return taxIdDigits(value).length === 8 ? null : 'length'
  if (field === 'state') return /^[a-z]{2}$/i.test(value) ? null : 'length'
  return null
}

/** The label of the name field. With a CNPJ in the document field it also names what a company gives. */
function payerNameLabel(company: boolean): string {
  return company
    ? L('Nome completo ou razão social', 'Full name or company name', 'Nombre completo o razón social')
    : L('Nome completo', 'Full name', 'Nombre completo')
}

/** `company`: the document typed is a CNPJ, so the name asked is the registered name of a company. */
function fieldProblemText(field: FieldKey, reason: FieldReason, company = false): string {
  if (field === 'name') {
    if (reason === 'too_long') return L('O nome passa de 160 caracteres.', 'The name is longer than 160 characters.', 'El nombre supera los 160 caracteres.')
    if (company) {
      return reason === 'incomplete'
        ? L('Informe a razão social, com 3 caracteres ou mais e pelo menos uma letra.', 'Enter the legal name of the company, 3 characters or more and at least one letter.', 'Indica la razón social, con 3 caracteres o más y al menos una letra.')
        : L('Informe a razão social.', 'Enter the legal name of the company.', 'Indica la razón social.')
    }
    if (reason === 'incomplete') return L('Informe nome e sobrenome.', 'Enter your first and last name.', 'Indica nombre y apellido.')
    return L('Informe o nome completo.', 'Enter the full name.', 'Indica el nombre completo.')
  }
  if (field === 'taxId') {
    if (reason === 'missing') return L('Informe o CPF ou CNPJ.', 'Enter the CPF or CNPJ.', 'Indica el CPF o CNPJ.')
    if (reason === 'length') return L('O CPF tem 11 dígitos e o CNPJ, 14.', 'A CPF has 11 digits and a CNPJ 14.', 'El CPF tiene 11 dígitos y el CNPJ, 14.')
    return L('Esse número não é um CPF ou CNPJ válido. Confira os dígitos.', 'That number is not a valid CPF or CNPJ. Check the digits.', 'Ese número no es un CPF o CNPJ válido. Revisa los dígitos.')
  }
  if (field === 'zipcode') return L('Informe o CEP com 8 dígitos.', 'Enter the 8-digit postal code.', 'Indica el código postal de 8 dígitos.')
  if (field === 'state' && reason === 'length') return L('Use a sigla do estado, com 2 letras.', 'Use the 2-letter state code.', 'Usa la sigla del estado, con 2 letras.')
  return L('Preencha este campo.', 'Fill in this field.', 'Completa este campo.')
}

/**
 * A phone cannot read a QR code shown on its own screen: there the bank code comes first, on a big
 * button, and the QR stays folded. A browser without matchMedia gets the wide layout.
 */
const PHONE_QUERY = '(max-width: 640px)'

function phoneMedia(): MediaQueryList | null {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia(PHONE_QUERY)
    : null
}

function subscribePhoneLayout(notify: () => void): () => void {
  const media = phoneMedia()
  media?.addEventListener?.('change', notify)
  return () => media?.removeEventListener?.('change', notify)
}

function usePhoneLayout(): boolean {
  return useSyncExternalStore(subscribePhoneLayout, () => phoneMedia()?.matches ?? false, () => false)
}

function remainingLabel(expiresAt: string | undefined, now: number): string | null {
  if (!expiresAt) return null
  const remaining = Math.max(0, Math.ceil((Date.parse(expiresAt) - now) / 1_000))
  if (!Number.isFinite(remaining)) return null
  if (remaining === 0) {
    return L(
      'Código expirado · conferindo o pagamento',
      'Code expired · checking the payment',
      'Código vencido · comprobando el pago',
    )
  }
  // A PIX lasts 24 hours: "23:59:58", not "1439:58". Under one hour the label stays "59:58".
  const pad = (value: number) => value.toString().padStart(2, '0')
  const hours = Math.floor(remaining / 3_600)
  const left = `${hours > 0 ? `${pad(hours)}:` : ''}${pad(Math.floor((remaining % 3_600) / 60))}:${pad(remaining % 60)}`
  return L(`Expira em ${left}`, `Expires in ${left}`, `Vence en ${left}`)
}

export function WooviPixCheckout({
  plan,
  attemptId,
  customer,
  recipient,
  recipientName: recipientNameHint,
  message,
  context,
  owner,
  backLabel,
  doneLabel,
  onPaid,
  onBack,
  onPlans,
  start,
  firstChargeAt,
  onAutoRenew,
  onAuthorized,
}: WooviPixCheckoutProps) {
  const catalogPlan = membershipPlan(plan)
  const recurring = catalogPlan?.cycle === 'monthly'
  const gift = catalogPlan?.gift === true
  const lifetime = catalogPlan?.lifetime === true
  const tier = catalogPlan?.tier
  // Only PIX Automático has a mandate to start later. A one-off plan never sends `start`.
  const deferredStart = recurring ? start : undefined
  // The PIX Automático plan that the paid screen of this plan offers, if any.
  const autoPlan = pixAutoRecurringPlan(plan)
  // The callback below depends on this string, not on the context object. A new object with the
  // same room must not open a second checkout.
  const contextRoomCode = context?.roomCode
  const [recipientName, setRecipientName] = useState<string | null>(null)
  // The gift's charge was open already (another browser, or this one earlier) with another note.
  const [giftNoteKept, setGiftNoteKept] = useState(false)
  // The server prices a pro-rata upgrade per account, so the charge response beats the catalog.
  const [chargedBrl, setChargedBrl] = useState<number | null>(null)
  const [creditBrl, setCreditBrl] = useState<number>(0)
  const price = chargedBrl !== null
    ? `R$ ${chargedBrl}`
    : catalogPlan ? membershipPriceLabel(catalogPlan) : 'R$'
  const recipientLabel = recipientName ?? recipientNameHint ?? recipient ?? L('seu amigo', 'your friend', 'tu amigo')
  const leaveLabel = backLabel ?? L('voltar às formas de pagamento', 'back to payment methods', 'volver a las formas de pago')
  const [fields, setFields] = useState<FormFields>(() => initialFields(customer))
  const [view, setView] = useState<View>(recurring ? 'customer' : 'creating')
  const [checkout, setCheckout] = useState<CheckoutDetails | null>(null)
  const [error, setError] = useState('')
  const [errorKind, setErrorKind] = useState<ErrorKind>('creation')
  const [statusError, setStatusError] = useState(false)
  const [submitted, setSubmitted] = useState(false)
  const [touched, setTouched] = useState<Partial<Record<FieldKey, boolean>>>({})
  // What the server answered to the form: a message above the button, the field it could not use.
  const [formError, setFormError] = useState('')
  const [refusedField, setRefusedField] = useState<FieldKey | null>(null)
  // Woovi refused a PIX Automático request that had no address: the form asks for it and tries again.
  const [addressAsked, setAddressAsked] = useState(false)
  const [copyState, setCopyState] = useState<CopyState>('idle')
  const [qrOpen, setQrOpen] = useState(false)
  const [regenerating, setRegenerating] = useState(false)
  const [regenerateNote, setRegenerateNote] = useState<RegenerateNote | null>(null)
  const [now, setNow] = useState(0)
  // When the first charge of the code on screen happens, as the server answered.
  const [startTerms, setStartTerms] = useState<WooviCheckoutStart>(CHARGED_NOW)
  // The first charge date of an approved mandate, from the status answer.
  const [authorizedCharge, setAuthorizedCharge] = useState<string | null>(null)
  // What the offer of the paid screen may promise, judged when the payment was confirmed.
  const [autoTerms, setAutoTerms] = useState<PixAutoTerms | null>(null)
  // Only tells a date half a year ahead from a near one (it then carries its year).
  const [openedAt] = useState(() => Date.now())
  const phone = usePhoneLayout()
  const layout = phone ? 'phone' : 'desktop'
  // Read when a code arrives, so a rotated phone never starts the checkout again.
  const layoutRef = useRef(layout)
  useEffect(() => { layoutRef.current = layout }, [layout])
  // Each render of the host brings a new object: a ref keeps it from opening the checkout again.
  const ownerRef = useRef(owner)
  useEffect(() => { ownerRef.current = owner }, [owner])
  const requestGeneration = useRef(0)
  const paidNotified = useRef(false)
  const authorizedNotified = useRef(false)
  const autoOfferViewed = useRef(false)
  const lastCustomer = useRef<WooviCustomer | undefined>(undefined)
  // The attempt of the last request: the host's own, or the one "Gerar outro código" made.
  const lastAttempt = useRef(attemptId)
  // The attempt of a code that ended, while the code that replaces it is being asked for.
  const replacedAttempt = useRef<string | null>(null)
  const brCodeRef = useRef<HTMLTextAreaElement>(null)
  const formRef = useRef<HTMLFormElement>(null)
  const rootRef = useRef<HTMLElement>(null)
  // True when the view that is about to change held the keyboard focus (see `showView`).
  const focusHeld = useRef(false)
  const reportedFieldErrors = useRef<Set<string>>(new Set())

  // No floating AdSense format may cover the payment form, the QR code or the bank code.
  useEffect(() => holdPaymentScreen(), [])

  /**
   * Every change of view goes through here. A new view removes the controls of the old one, and a
   * focused control that leaves the page drops the keyboard focus to the top of the document. So
   * the change notes whether the focus was in this checkout, and the effect below hands it to the
   * new view. Focus anywhere else on the page is never taken.
   */
  const showView = useCallback((next: View) => {
    focusHeld.current = rootRef.current?.contains(document.activeElement) ?? false
    setView(next)
  }, [])

  useEffect(() => {
    if (!focusHeld.current) return
    focusHeld.current = false
    const root = rootRef.current
    // A control that is still on the page keeps the focus.
    if (!root || root.contains(document.activeElement)) return
    const target = root.querySelector<HTMLElement>('[data-pix-focus]')
      ?? formRef.current?.querySelector<HTMLElement>('input')
    target?.focus()
  }, [view])

  const setField = (field: FieldKey, value: string) => {
    setFields((current) => ({ ...current, [field]: value }))
    if (refusedField === field) setRefusedField(null)
  }
  const touch = (field: FieldKey) => {
    setTouched((current) => current[field] ? current : { ...current, [field]: true })
  }

  /**
   * The bank code of an attempt, following the server to the attempt it resumes and waiting for a
   * charge another request is creating (`CHECKOUT_IN_PROGRESS`). `wanted` turns false once the page
   * left this request (another plan, the way back): nothing more is asked then.
   */
  const requestCheckout = useCallback(async (
    requestAttemptId: string,
    checkoutCustomer: WooviCustomer | undefined,
    wanted: () => boolean,
  ): Promise<WooviCheckoutResult> => {
    const roomContext = contextRoomCode ? { context: { roomCode: contextRoomCode } } : {}
    const startRequest = deferredStart ? { start: deferredStart } : {}
    const ask = (askedAttemptId: string) => createWooviCheckout({
      plan,
      attemptId: askedAttemptId,
      customer: checkoutCustomer,
      recipient,
      message,
      ...roomContext,
      ...startRequest,
      owner: ownerRef.current,
    })
    let askedAttemptId = requestAttemptId
    let result = await ask(askedAttemptId)
    let retries = 0
    // One hop per answer: the server names the attempt that holds the open code, and that one is asked.
    let followed = false
    while (!result.ok) {
      if (!followed && result.resumeAttemptId && result.resumeAttemptId !== askedAttemptId) {
        followed = true
        askedAttemptId = result.resumeAttemptId
      } else if (result.code === CHECKOUT_IN_PROGRESS && retries < IN_PROGRESS_RETRIES) {
        retries += 1
        followed = false
        await new Promise<void>((done) => { window.setTimeout(done, IN_PROGRESS_WAIT_MS) })
        if (!wanted()) return result
      } else {
        return result
      }
      result = await ask(askedAttemptId)
    }
    if (result.qrCodeImage) return result
    try {
      const { toDataURL } = await import('qrcode')
      return {
        ...result,
        qrCodeImage: await toDataURL(result.brCode, { errorCorrectionLevel: 'M', margin: 1, width: 320 }),
      }
    } catch {
      // The copy-and-paste code remains a complete payment path.
      return result
    }
  }, [plan, recipient, message, contextRoomCode, deferredStart])

  /** Puts a bank code on the screen. `regenerated`: it replaces a code that ended. */
  const showCheckout = useCallback((result: OpenedCheckout, regenerated: boolean) => {
    setRecipientName(result.recipientName ?? null)
    setGiftNoteKept(result.giftMessageKept === true)
    setChargedBrl(typeof result.amountBrl === 'number' ? result.amountBrl : null)
    setCreditBrl(typeof result.creditBrl === 'number' ? result.creditBrl : 0)
    setCheckout({
      attemptId: result.attemptId,
      brCode: result.brCode,
      qrCodeImage: result.qrCodeImage,
      expiresAt: result.expiresAt,
    })
    // The terms of this code are the server's: a later start it granted, or a charge on approval.
    const answered = result.start ?? CHARGED_NOW
    setStartTerms(answered)
    setNow(Date.now())
    setCopyState('idle')
    setStatusError(false)
    showView('waiting')
    trackPosthogEvent('pix_qr_generated', {
      plan,
      layout: layoutRef.current,
      regenerated,
      // A checkout opened by the PIX Automático offer says which start the server gave it.
      ...(deferredStart ? { start: answered.mode, offer_variant: PIX_AUTO_OFFER_VARIANT } : {}),
    })
  }, [plan, deferredStart, showView])

  const startCheckout = useCallback(async (checkoutCustomer?: WooviCustomer, requestAttemptId = attemptId) => {
    if (checkoutCustomer) lastCustomer.current = checkoutCustomer
    lastAttempt.current = requestAttemptId
    const generation = ++requestGeneration.current
    showView('creating')
    setError('')
    setErrorKind('creation')
    setStatusError(false)
    setCopyState('idle')
    setFormError('')
    setRefusedField(null)
    setRegenerating(false)
    setRegenerateNote(null)

    // PIX Automático: a refusal brings the form back with everything that was typed, the reason above
    // the button and the field marked. A one-off PIX has no form, so it keeps its own error state.
    const fail = (message: string, failure?: Extract<WooviCheckoutResult, { ok: false }>) => {
      if (failure?.code === STORE_SUBSCRIPTION_ACTIVE) {
        setError(message)
        setErrorKind('store')
        showView('error')
        return
      }
      if (!recurring) {
        setError(message)
        showView('error')
        return
      }
      if (failure?.askAddress) setAddressAsked(true)
      // What was sent had passed the form's own checks: fields that join it now start unmarked.
      setSubmitted(false)
      setRefusedField(failure?.field ?? null)
      setFormError(failure?.askAddress
        ? L(
            'A Woovi não aceitou o pedido só com nome e CPF. Confira os dois e informe o endereço para tentar de novo.',
            'Woovi did not accept the request with the name and CPF alone. Check both and enter the address to try again.',
            'Woovi no aceptó la solicitud solo con nombre y CPF. Revisa ambos e indica la dirección para intentarlo de nuevo.',
          )
        : message)
      trackPosthogEvent('pix_form_field_error', {
        plan,
        field: failure?.field ? FIELD_EVENT_NAME[failure.field] : failure?.askAddress ? 'address' : 'form',
        reason: failure?.askAddress ? 'provider_asked' : 'server',
      })
      showView('customer')
    }

    try {
      const result = await requestCheckout(requestAttemptId, checkoutCustomer, () => generation === requestGeneration.current)
      if (generation !== requestGeneration.current) return
      if (!result.ok) {
        fail(result.error, result)
        return
      }
      // The code that replaces one that ended takes its place in the browser: a reload resumes it
      // instead of opening one more charge.
      const replaced = replacedAttempt.current
      replacedAttempt.current = null
      if (replaced && replaced !== result.attemptId) replaceWooviAttempt(replaced, result.attemptId)
      setQrOpen(false)
      showCheckout(result, replaced !== null)
    } catch {
      if (generation !== requestGeneration.current) return
      fail(L(
        'Não foi possível gerar o PIX agora.',
        'Could not create the PIX payment right now.',
        'No se pudo generar el pago PIX ahora.',
      ))
    }
  }, [attemptId, plan, recurring, requestCheckout, showCheckout, showView])

  useEffect(() => {
    requestGeneration.current += 1
    paidNotified.current = false
    authorizedNotified.current = false
    autoOfferViewed.current = false
    lastCustomer.current = undefined
    lastAttempt.current = attemptId
    replacedAttempt.current = null
    reportedFieldErrors.current = new Set()
    setCheckout(null)
    // Nothing of the checkout that was here before carries over: its price, its terms, its offer.
    setRecipientName(null)
    setChargedBrl(null)
    setCreditBrl(0)
    setStartTerms(CHARGED_NOW)
    setAuthorizedCharge(null)
    setAutoTerms(null)
    setError('')
    setErrorKind('creation')
    setStatusError(false)
    setSubmitted(false)
    setTouched({})
    setFormError('')
    setRefusedField(null)
    setAddressAsked(false)
    setCopyState('idle')
    setQrOpen(false)
    setRegenerating(false)
    setRegenerateNote(null)

    // Only PIX Automático needs the customer form. Every one-off plan (PIX, Patrono, gift and the
    // lifetime promo) opens the QR code at once. The server ignores customer data for those plans.
    if (recurring) {
      showView('customer')
    } else {
      void startCheckout()
    }

    return () => {
      requestGeneration.current += 1
    }
  }, [attemptId, plan, recurring, showView, startCheckout])

  /**
   * What a status answer does to the screen: a payment confirms it, an ended code closes it.
   * False while the code still waits for the bank.
   */
  const settleStatus = useCallback((result: Extract<WooviStatusResult, { ok: true }>): boolean => {
    if (result.status === 'paid') {
      // The offer of the paid screen reads the clock this payment left: the member's, or Patrono's.
      setAutoTerms(pixAutoTerms(pixAutoClockEnd(tier, result), Date.now()))
      showView('paid')
      if (!paidNotified.current) {
        paidNotified.current = true
        void Promise.resolve(onPaid()).catch(() => {})
      }
      return true
    }
    // The bank approved a mandate that starts later. No payment exists: the wait ends here, and the
    // host reads the account again without counting a purchase.
    if (result.status === 'authorized') {
      setAuthorizedCharge(result.firstChargeAt ?? null)
      showView('authorized')
      if (!authorizedNotified.current) {
        authorizedNotified.current = true
        trackPosthogEvent('pix_auto_authorized', { plan, offer_variant: PIX_AUTO_OFFER_VARIANT })
        void Promise.resolve(onAuthorized?.()).catch(() => {})
      }
      return true
    }
    if (result.status !== 'expired' && result.status !== 'canceled' && result.status !== 'failed') return false
    // The player chose the card for the same offer, which deleted this QR: say so, not "not completed".
    const superseded = result.status === 'canceled' && result.reason === 'superseded'
    setError(result.status === 'expired'
      ? L('Este código expirou sem confirmação.', 'This code expired without confirmation.', 'Este código venció sin confirmación.')
      : superseded
        ? L('Este PIX foi cancelado porque você escolheu outro pagamento.', 'This PIX was canceled because you chose another payment method.', 'Este PIX se canceló porque elegiste otra forma de pago.')
        : L('Este PIX não foi concluído.', 'This PIX payment was not completed.', 'Este pago PIX no se completó.'))
    setErrorKind(superseded ? 'superseded' : 'terminal')
    showView('error')
    return true
  }, [onPaid, onAuthorized, plan, tier, showView])

  useEffect(() => {
    if (view !== 'waiting' || !checkout) return
    const generation = requestGeneration.current
    const statusAttemptId = checkout.attemptId
    let active = true
    let checking = false

    const check = async () => {
      if (!active || checking) return
      checking = true
      try {
        const result = await getWooviCheckoutStatus(statusAttemptId, ownerRef.current)
        if (!active || generation !== requestGeneration.current) return
        if (!result.ok) {
          setStatusError(true)
          return
        }
        setStatusError(false)
        settleStatus(result)
      } catch {
        if (active && generation === requestGeneration.current) setStatusError(true)
      } finally {
        checking = false
      }
    }

    void check()
    const timer = window.setInterval(() => { void check() }, STATUS_POLL_MS)
    return () => {
      active = false
      window.clearInterval(timer)
    }
  }, [attemptId, checkout, settleStatus, view])

  useEffect(() => {
    if (view !== 'waiting' || !checkout?.expiresAt) return
    const timer = window.setInterval(() => setNow(Date.now()), 1_000)
    return () => window.clearInterval(timer)
  }, [checkout?.expiresAt, view])

  const expiry = useMemo(() => remainingLabel(checkout?.expiresAt, now), [checkout?.expiresAt, now])

  // A field shows its problem once the player left it, or tried to send the form.
  const formFields = addressAsked ? [...PAYER_FIELDS, ...ADDRESS_FIELDS] : PAYER_FIELDS
  const shownProblem = (field: FieldKey): FieldReason | null =>
    touched[field] || submitted ? fieldProblem(field, fields) : null
  const fieldError = (field: FieldKey): string | undefined => {
    const reason = shownProblem(field)
    if (reason) return fieldProblemText(field, reason, payerIsCompany(fields.taxId))
    return refusedField === field ? L('Confira este campo.', 'Check this field.', 'Revisa este campo.') : undefined
  }
  const shownProblems = view === 'customer'
    ? formFields.flatMap((field) => {
        const reason = shownProblem(field)
        return reason ? [`${field}:${reason}`] : []
      }).join('|')
    : ''

  // One event each time a field starts showing a problem. Only the field and the reason are sent.
  useEffect(() => {
    const current = new Set(shownProblems ? shownProblems.split('|') : [])
    for (const entry of current) {
      if (reportedFieldErrors.current.has(entry)) continue
      const [field, reason] = entry.split(':') as [FieldKey, FieldReason]
      trackPosthogEvent('pix_form_field_error', { plan, field: FIELD_EVENT_NAME[field], reason })
    }
    reportedFieldErrors.current = current
  }, [plan, shownProblems])

  const submitCustomer = (event: FormEvent) => {
    event.preventDefault()
    setSubmitted(true)
    const firstInvalid = formFields.find((field) => fieldProblem(field, fields))
    if (firstInvalid) {
      formRef.current?.querySelector<HTMLInputElement>(`input[name="${firstInvalid}"]`)?.focus()
      return
    }

    void startCheckout({
      name: fields.name.trim(),
      taxId: taxIdDigits(fields.taxId),
      ...(addressAsked ? {
        address: {
          zipcode: taxIdDigits(fields.zipcode),
          street: fields.street.trim(),
          number: fields.number.trim(),
          neighborhood: fields.neighborhood.trim(),
          city: fields.city.trim(),
          state: fields.state.trim().toUpperCase(),
          country: 'BR' as const,
        },
      } : {}),
    })
  }

  const copyCode = async () => {
    if (!checkout) return
    setCopyState('idle')
    try {
      if (!navigator.clipboard?.writeText) throw new Error('clipboard-unavailable')
      await navigator.clipboard.writeText(checkout.brCode)
      setCopyState('copied')
      trackPosthogEvent('pix_code_copied', { plan, layout, method: 'clipboard' })
    } catch {
      const field = brCodeRef.current
      if (field) {
        field.focus()
        field.select()
        field.setSelectionRange(0, field.value.length)
      }
      setCopyState('manual')
      trackPosthogEvent('pix_code_copied', { plan, layout, method: 'manual' })
    }
  }

  /**
   * "Gerar outro código" on a code that is still on screen. It never opens a second charge beside one
   * that can be paid: the first would stay payable for its 24 hours with nobody watching it, and a
   * payment made with it would never be confirmed here. So the tap asks the server about the code on
   * screen. Paid (the webhook may be late): the screen confirms it. Ended: the screen says so and
   * offers the new code there (`replaceEndedCode`). Still open: the code stays and the screen says so.
   */
  const regenerate = async () => {
    if (!checkout || regenerating) return
    const generation = requestGeneration.current
    const current = checkout
    setRegenerating(true)
    setRegenerateNote(null)
    let note: RegenerateNote = 'failed'
    try {
      const result = await getWooviCheckoutStatus(current.attemptId, ownerRef.current)
      if (generation !== requestGeneration.current) return
      if (result.ok) {
        setStatusError(false)
        if (settleStatus(result)) {
          setRegenerating(false)
          return
        }
        // The device's clock may run out before the server ends the charge: until then it is the open one.
        const overdue = current.expiresAt !== undefined && Date.parse(current.expiresAt) <= Date.now()
        note = overdue ? 'checking' : 'same'
      }
    } catch {
      // The note below says the code on screen is still valid.
    }
    if (generation !== requestGeneration.current) return
    setRegenerating(false)
    setRegenerateNote(note)
  }

  /**
   * A code the server ended (expired, canceled, failed) is replaced here, under a new attempt. This
   * is the only way to a second charge: the first can no longer be paid.
   */
  const replaceEndedCode = () => {
    if (recurring && !lastCustomer.current) {
      setError('')
      showView('customer')
      return
    }
    replacedAttempt.current = checkout?.attemptId ?? null
    void startCheckout(lastCustomer.current, crypto.randomUUID())
  }

  // The PIX Automático offer of the paid screen: a plain one-off PIX, on the website, where PIX
  // Automático is sold, and only when the host can open that checkout.
  const autoOfferOn = view === 'paid' && !!onAutoRenew && autoPlan !== null && autoTerms !== null
    && !isNativeExperience() && !nativeStoreProvider() && pixRecurringAvailable()
  const autoOfferCopy = autoOfferOn && autoPlan && autoTerms
    ? pixAutoOfferCopy({ plan: autoPlan, terms: autoTerms, period: 'thirty-days', now: openedAt })
    : null
  const autoOfferDeferrable = autoTerms?.kind === 'deferred'

  // One view of the offer per paid screen.
  useEffect(() => {
    if (!autoOfferOn || !autoPlan || autoOfferViewed.current) return
    autoOfferViewed.current = true
    trackPosthogEvent('pix_auto_offer_viewed', {
      plan: autoPlan,
      from_plan: plan,
      surface: 'pix_paid',
      offer_variant: PIX_AUTO_OFFER_VARIANT,
      deferrable: autoOfferDeferrable,
    })
  }, [autoOfferOn, autoPlan, plan, autoOfferDeferrable])

  const acceptAutoRenewal = () => {
    if (!autoPlan || !autoTerms) return
    trackPosthogEvent('pix_auto_offer_clicked', {
      plan: autoPlan,
      from_plan: plan,
      surface: 'pix_paid',
      offer_variant: PIX_AUTO_OFFER_VARIANT,
      deferrable: autoOfferDeferrable,
    })
    onAutoRenew?.({
      plan: autoPlan,
      start: PIX_AUTO_START,
      firstChargeAt: autoTerms.kind === 'deferred' ? autoTerms.firstChargeAt : null,
    })
  }

  // When the first charge happens. Before the request the screen has only what the host's mirror of
  // the rule found (`firstChargeAt`); once a code is on screen, every term is the server's answer.
  const answered = view === 'waiting' || view === 'authorized' || view === 'paid' ? startTerms : null
  const deferred = answered?.mode === 'deferred'
  const chargeDate = pixAutoDateLabel(
    answered?.mode === 'deferred' ? authorizedCharge ?? answered.firstChargeAt : authorizedCharge,
    openedAt,
  )
  const promisedDate = deferredStart && !answered ? pixAutoDateLabel(firstChargeAt, openedAt) : null
  // The screen asked for a later start and this code charges on approval: said above the code.
  const startFellBack = !!deferredStart && view === 'waiting' && startTerms.mode === 'now'
  const firstChargeOn = (date: string) => L(`1ª cobrança em ${date}`, `First charge on ${date}`, `Primer cobro el ${date}`)

  const authorizedCopy = pixAutoAuthorizedCopy(price, chargeDate)

  const tierWord = catalogPlan?.tier === 'patron'
    ? L('Patrono', 'Patron', 'Patrono')
    : L('membro', 'membership', 'membresía')
  const planSummary = recurring
    ? {
        eyebrow: L('PIX Automático', 'Automatic PIX', 'PIX Automático'),
        price: `${price} / ${L('mês', 'month', 'mes')}`,
        period: deferred
          ? chargeDate ? firstChargeOn(chargeDate) : L('Nada é cobrado hoje', 'Nothing is charged today', 'Hoy no se cobra nada')
          : promisedDate
            ? firstChargeOn(promisedDate)
            : L('Renovação mensal', 'Monthly renewal', 'Renovación mensual'),
        disclosure: deferred
          ? pixAutoDeferredTerms(price, chargeDate)
          : answered?.mode === 'now' && answered.append
            ? pixAutoAppendTerms(price)
            : deferredStart && !answered
              ? promisedDate ? pixAutoPromisedTerms(price, promisedDate) : pixAutoPendingTerms(price)
              : L(
                  'Autorize uma vez no app do seu banco. A primeira cobrança e a autorização das próximas acontecem na mesma jornada do QR Code.',
                  'Authorize once in your bank app. The first charge and authorization for future monthly charges happen in the same QR journey.',
                  'Autoriza una vez en la app de tu banco. El primer cobro y la autorización de los próximos ocurren en el mismo recorrido del QR.',
                ),
      }
    : {
        eyebrow: gift
          ? L('Presente PIX', 'PIX gift', 'Regalo PIX')
          : L('PIX avulso', 'One-time PIX', 'PIX único'),
        price,
        period: lifetime
          ? L('Acesso para sempre', 'Access forever', 'Acceso para siempre')
          : catalogPlan?.key === 'patron-pix-annual' || catalogPlan?.key === 'black-2026-member-annual-pix' || catalogPlan?.key === 'black-2026-patron-annual-pix'
            ? L(`1 ano de ${tierWord}`, `1 year of ${tierWord}`, `1 año de ${tierWord}`)
            : gift
            ? L(`30 dias de ${tierWord} para ${recipientLabel}`, `30 days of ${tierWord} for ${recipientLabel}`, `30 días de ${tierWord} para ${recipientLabel}`)
            : L(`30 dias de ${tierWord}`, `30 days of ${tierWord}`, `30 días de ${tierWord}`),
        disclosure: creditBrl > 0
          ? L(
              `Abatemos R$ ${creditBrl} dos dias de membro que você já pagou.`,
              `We credited R$ ${creditBrl} for the member days you already paid.`,
              `Descontamos R$ ${creditBrl} de los días de miembro que ya pagaste.`,
            )
          : L(
              'Pagamento único. Não renova automaticamente.',
              'One-time payment. It does not renew automatically.',
              'Pago único. No se renueva automáticamente.',
            ),
      }

  const instructions = (
    <div className="woovi-pix-instructions">
      <strong>{phone
        ? recurring
          ? L('Copie e autorize no app do banco', 'Copy and authorize in your bank app', 'Copia y autoriza en la app de tu banco')
          : L('Copie e pague no app do banco', 'Copy and pay in your bank app', 'Copia y paga en la app de tu banco')
        : recurring
          ? L('Escaneie e autorize no banco', 'Scan and authorize in your bank', 'Escanea y autoriza en tu banco')
          : L('Escaneie e pague no banco', 'Scan and pay in your bank', 'Escanea y paga en tu banco')}</strong>
      <ol>
        <li>{phone
          ? L('Abra o app do seu banco e escolha Pix Copia e Cola.', 'Open your bank app and choose "Pix Copia e Cola" (copy and paste).', 'Abre la app de tu banco y elige "Pix Copia e Cola" (copiar y pegar).')
          : L('Abra o app do seu banco.', 'Open your bank app.', 'Abre la app de tu banco.')}</li>
        <li>{phone
          ? deferred
            ? L('Cole o código e autorize o PIX Automático. Nada é cobrado agora.', 'Paste the code and authorize Automatic PIX. Nothing is charged now.', 'Pega el código y autoriza PIX Automático. No se cobra nada ahora.')
            : recurring
            ? L('Cole o código e confirme a primeira cobrança e o PIX Automático.', 'Paste the code and confirm the first charge and Automatic PIX.', 'Pega el código y confirma el primer cobro y PIX Automático.')
            : L(`Cole o código e confirme o pagamento de ${price}.`, `Paste the code and confirm the ${price} payment.`, `Pega el código y confirma el pago de ${price}.`)
          : deferred
            ? L('Autorize o PIX Automático. Nada é cobrado agora.', 'Authorize Automatic PIX. Nothing is charged now.', 'Autoriza PIX Automático. No se cobra nada ahora.')
            : recurring
            ? L('Confirme a primeira cobrança e o PIX Automático.', 'Confirm the first charge and Automatic PIX.', 'Confirma el primer cobro y PIX Automático.')
            : L(`Confirme o pagamento de ${price}.`, `Confirm the ${price} payment.`, `Confirma el pago de ${price}.`)}</li>
        <li>{phone
          ? L('Volte para cá: a confirmação aparece sozinha.', 'Come back here: the confirmation shows up by itself.', 'Vuelve aquí: la confirmación aparece sola.')
          : L('Aguarde a confirmação aqui.', 'Wait for confirmation here.', 'Espera la confirmación aquí.')}</li>
      </ol>
    </div>
  )

  // How long the code lasts and the way to another one, always in sight: under the copy button on a
  // phone, under the QR on a wide screen. A PIX Automático authorization comes with no deadline.
  const validity = (
    <div className="woovi-pix-validity">
      {expiry && <span className="woovi-pix-expiry">{expiry}</span>}
      {/* Busy, not disabled: a disabled button loses the keyboard focus. `regenerate` ignores a tap meanwhile. */}
      <button
        type="button"
        className="link-btn woovi-pix-regenerate"
        onClick={() => { void regenerate() }}
        aria-disabled={regenerating || undefined}
      >
        {regenerating
          ? L('Conferindo…', 'Checking…', 'Comprobando…')
          : L('Gerar outro código', 'Create another code', 'Generar otro código')}
      </button>
      {/* A live region is read when its text changes, so it is on the page, empty, before the answer. */}
      <p className="woovi-pix-validity-note" role="status" aria-live="polite">
        {regenerateNote === 'same'
          ? L('Este código ainda vale. Continue com ele.', 'This code is still valid. Keep using it.', 'Este código sigue siendo válido. Continúa con él.')
          : regenerateNote === 'checking'
            ? L('Ainda estamos conferindo este código. Quando ele for encerrado, dá para gerar outro aqui.', 'We are still checking this code. Once it is closed, you can create another one here.', 'Aún estamos comprobando este código. Cuando se cierre, podrás generar otro aquí.')
            : regenerateNote === 'failed'
              ? L('Não deu para gerar outro agora. O código atual continua valendo.', 'Could not create another one right now. The current code is still valid.', 'No se pudo generar otro ahora. El código actual sigue siendo válido.')
              : null}
      </p>
    </div>
  )

  return (
    <section ref={rootRef} className="woovi-pix" aria-labelledby="woovi-pix-title">
      <header className="woovi-pix-plan">
        <div>
          <p className="woovi-pix-kicker">38-0 · {planSummary.eyebrow}</p>
          <h3 id="woovi-pix-title">{planSummary.price}</h3>
          <strong>{planSummary.period}</strong>
        </div>
        <span className="woovi-pix-stamp">PIX</span>
      </header>
      <p className="woovi-pix-disclosure">{planSummary.disclosure}</p>
      {startFellBack && (
        <p className="woovi-pix-start-note" role="status">
          {pixAutoFallbackNote(price, startTerms.mode === 'now' && startTerms.append)}
        </p>
      )}

      {view === 'customer' && (
        <form ref={formRef} className="woovi-pix-form" onSubmit={submitCustomer} noValidate>
          <div className="woovi-pix-form-intro">
            <strong>{L('Dados para o PIX Automático', 'Details for Automatic PIX', 'Datos para PIX Automático')}</strong>
            <p>{L(
              'A Woovi registra a autorização com seu nome e seu CPF ou CNPJ. Seu e-mail vem da sua conta 38-0.',
              'Woovi registers the authorization with your name and your CPF or CNPJ. Your email comes from your 38-0 account.',
              'Woovi registra la autorización con tu nombre y tu CPF o CNPJ. Tu correo viene de tu cuenta 38-0.',
            )}</p>
          </div>

          <CheckoutField
            name="name"
            label={payerNameLabel(payerIsCompany(fields.taxId))}
            value={fields.name}
            onChange={(value) => setField('name', value)}
            onBlur={() => touch('name')}
            autoComplete="name"
            error={fieldError('name')}
          />
          <CheckoutField
            name="taxId"
            label={L('CPF ou CNPJ', 'CPF or CNPJ', 'CPF o CNPJ')}
            value={fields.taxId}
            onChange={(value) => setField('taxId', value)}
            onBlur={() => touch('taxId')}
            inputMode="numeric"
            autoComplete="off"
            error={fieldError('taxId')}
          />

          {addressAsked && (
            <fieldset className="woovi-pix-address">
              <legend>{L('Endereço', 'Address', 'Dirección')}</legend>
              <div className="woovi-pix-address-grid">
                <CheckoutField
                  name="zipcode"
                  label={L('CEP', 'Postal code', 'Código postal')}
                  value={fields.zipcode}
                  onChange={(value) => setField('zipcode', value)}
                  onBlur={() => touch('zipcode')}
                  inputMode="numeric"
                  autoComplete="postal-code"
                  error={fieldError('zipcode')}
                  compact
                />
                <CheckoutField
                  name="state"
                  label={L('Estado', 'State', 'Estado')}
                  value={fields.state}
                  onChange={(value) => setField('state', value.slice(0, 2))}
                  onBlur={() => touch('state')}
                  autoComplete="address-level1"
                  error={fieldError('state')}
                  compact
                />
              </div>
              <CheckoutField
                name="street"
                label={L('Rua', 'Street', 'Calle')}
                value={fields.street}
                onChange={(value) => setField('street', value)}
                onBlur={() => touch('street')}
                autoComplete="address-line1"
                error={fieldError('street')}
              />
              <CheckoutField
                name="number"
                label={L('Número', 'Number', 'Número')}
                value={fields.number}
                onChange={(value) => setField('number', value)}
                onBlur={() => touch('number')}
                autoComplete="address-line2"
                error={fieldError('number')}
              />
              <CheckoutField
                name="neighborhood"
                label={L('Bairro', 'Neighborhood', 'Barrio')}
                value={fields.neighborhood}
                onChange={(value) => setField('neighborhood', value)}
                onBlur={() => touch('neighborhood')}
                autoComplete="address-level3"
                error={fieldError('neighborhood')}
              />
              <CheckoutField
                name="city"
                label={L('Cidade', 'City', 'Ciudad')}
                value={fields.city}
                onChange={(value) => setField('city', value)}
                onBlur={() => touch('city')}
                autoComplete="address-level2"
                error={fieldError('city')}
              />
            </fieldset>
          )}

          {formError && <p className="woovi-pix-alert" role="alert" tabIndex={-1} data-pix-focus>{formError}</p>}

          <button type="submit" className="btn green woovi-pix-primary">
            {promisedDate
              ? L(`Autorizar · 1ª cobrança em ${promisedDate}`, `Authorize · first charge on ${promisedDate}`, `Autorizar · primer cobro el ${promisedDate}`)
              : L(`Gerar PIX Automático · ${price}/mês`, `Create Automatic PIX · ${price}/month`, `Generar PIX Automático · ${price}/mes`)}
          </button>
          <button type="button" className="link-btn woovi-pix-back" onClick={onBack}>
            {leaveLabel}
          </button>
        </form>
      )}

      {view === 'creating' && (
        <div className="woovi-pix-state" role="status" aria-live="polite" tabIndex={-1} data-pix-focus>
          <span className="woovi-pix-ball" aria-hidden="true">●</span>
          <strong>{L('Preparando seu PIX…', 'Preparing your PIX…', 'Preparando tu PIX…')}</strong>
          <p>{deferredStart
            ? L('Você vai autorizar direto no app do seu banco.', 'You will authorize directly in your bank app.', 'Autorizarás directamente en la app de tu banco.')
            : L('Você vai pagar direto no app do seu banco.', 'You will pay directly in your bank app.', 'Pagarás directamente en la app de tu banco.')}</p>
          <button type="button" className="link-btn woovi-pix-back" onClick={onBack}>
            {leaveLabel}
          </button>
        </div>
      )}

      {view === 'waiting' && checkout && (
        <div className={`woovi-pix-payment${phone ? ' woovi-pix-payment-phone' : ''}`}>
          {giftNoteKept && (
            <p className="woovi-pix-gift-note" role="status">
              {L(
                'Já existe um PIX aberto para esse presente, com o recado anterior.',
                'There is already an open PIX for this gift, with the earlier note.',
                'Ya hay un PIX abierto para este regalo, con la nota anterior.',
              )}
            </p>
          )}
          <button
            type="button"
            className={`btn${phone ? ' green' : ''} woovi-pix-copy`}
            onClick={() => { void copyCode() }}
            data-pix-focus
          >
            {copyState === 'copied'
              ? L('✓ Código copiado', '✓ Code copied', '✓ Código copiado')
              : L('Copiar código PIX', 'Copy PIX code', 'Copiar código PIX')}
          </button>
          {copyState === 'manual' && (
            <p className="woovi-pix-copy-note" role="status">
              {L('Cópia bloqueada pelo navegador. O código ficou selecionado: copie manualmente.', 'Your browser blocked copying. The code is selected so you can copy it manually.', 'El navegador bloqueó la copia. El código quedó seleccionado para copiarlo manualmente.')}
            </p>
          )}
          {phone && validity}
          {phone && instructions}
          {phone && checkout.qrCodeImage && (
            <button
              type="button"
              className="link-btn woovi-pix-qr-toggle"
              aria-expanded={qrOpen}
              onClick={() => setQrOpen((open) => !open)}
            >
              {qrOpen
                ? L('Esconder o QR Code', 'Hide the QR code', 'Ocultar el código QR')
                : L('Mostrar o QR Code', 'Show the QR code', 'Mostrar el código QR')}
            </button>
          )}
          {(!phone || (qrOpen && checkout.qrCodeImage)) && (
            <div className="woovi-pix-qr-wrap">
              {checkout.qrCodeImage ? (
                <img
                  className="woovi-pix-qr"
                  src={checkout.qrCodeImage}
                  alt={deferred
                    ? L('QR Code da autorização do PIX Automático', 'Automatic PIX authorization QR code', 'Código QR de la autorización de PIX Automático')
                    : L('QR Code do pagamento PIX', 'PIX payment QR code', 'Código QR del pago PIX')}
                />
              ) : (
                <p className="woovi-pix-qr-missing" role="status">
                  {L(
                    'Não foi possível mostrar o QR. Use o PIX Copia e Cola abaixo.',
                    'Could not display the QR. Use the PIX copy-and-paste code below.',
                    'No se pudo mostrar el QR. Usa el código PIX de copiar y pegar abajo.',
                  )}
                </p>
              )}
              {!phone && validity}
            </div>
          )}
          {!phone && instructions}

          <label className="woovi-pix-code">
            <span>{L('PIX Copia e Cola', 'PIX copy and paste', 'PIX copiar y pegar')}</span>
            <textarea ref={brCodeRef} readOnly value={checkout.brCode} rows={3} />
          </label>

          <div className="woovi-pix-awaiting" role="status" aria-live="polite">
            <span aria-hidden="true" />
            <div>
              <strong>{L('Aguardando o banco', 'Waiting for the bank', 'Esperando al banco')}</strong>
              <p>{statusError
                ? L('A confirmação está demorando. Continuaremos tentando.', 'Confirmation is taking longer. We will keep checking.', 'La confirmación está tardando. Seguiremos comprobando.')
                : deferred
                  ? L('Esta tela atualiza sozinha após a autorização.', 'This screen updates automatically after the authorization.', 'Esta pantalla se actualiza sola después de la autorización.')
                  : L('Esta tela atualiza sozinha após o pagamento.', 'This screen updates automatically after payment.', 'Esta pantalla se actualiza sola después del pago.')}</p>
            </div>
          </div>
          <button type="button" className="link-btn woovi-pix-back" onClick={onBack}>
            {leaveLabel}
          </button>
          <p className="woovi-pix-leave-note">
            {deferred
              ? L(
                  'Voltar não cancela esta autorização. Ela continua pendente até ser aprovada ou expirar.',
                  'Going back does not cancel this authorization. It remains pending until it is approved or expires.',
                  'Volver no cancela esta autorización. Seguirá pendiente hasta que se apruebe o venza.',
                )
              : L(
                  'Voltar não cancela este PIX. Ele continua pendente até ser pago ou expirar.',
                  'Going back does not cancel this PIX. It remains pending until it is paid or expires.',
                  'Volver no cancela este PIX. Seguirá pendiente hasta que se pague o venza.',
                )}
          </p>
        </div>
      )}

      {view === 'error' && (
        <div className="woovi-pix-state woovi-pix-state-error" role="alert" tabIndex={-1} data-pix-focus>
          <strong>{errorKind === 'superseded'
            ? L('PIX cancelado', 'PIX canceled', 'PIX cancelado')
            : errorKind === 'terminal'
            ? L('PIX encerrado', 'PIX ended', 'PIX finalizado')
            : L('O PIX não abriu', 'PIX did not open', 'PIX no se abrió')}</strong>
          <p>{error || L('Tente novamente.', 'Try again.', 'Inténtalo de nuevo.')}</p>
          {errorKind === 'creation' ? (
            <>
              <button type="button" className="btn woovi-pix-primary" onClick={() => { void startCheckout(lastCustomer.current, lastAttempt.current) }}>
                {L('Tentar novamente', 'Try again', 'Intentar de nuevo')}
              </button>
              <button type="button" className="link-btn woovi-pix-back" onClick={onBack}>
                {leaveLabel}
              </button>
            </>
          ) : errorKind === 'terminal' ? (
            <>
              <button type="button" className="btn green woovi-pix-primary" onClick={replaceEndedCode}>
                {L('Gerar outro código', 'Create another code', 'Generar otro código')}
              </button>
              <button type="button" className="link-btn woovi-pix-back" onClick={onBack}>
                {leaveLabel}
              </button>
            </>
          ) : (
            <button type="button" className="btn woovi-pix-primary" onClick={errorKind === 'superseded' ? (onPlans ?? onBack) : onBack}>
              {errorKind === 'superseded'
                ? L('Voltar aos planos', 'Back to plans', 'Volver a los planes')
                : leaveLabel}
            </button>
          )}
        </div>
      )}

      {view === 'paid' && (
        <>
          <div className="woovi-pix-state woovi-pix-state-paid" role="status" aria-live="polite" tabIndex={-1} data-pix-focus>
            <span className="woovi-pix-paid-mark" aria-hidden="true">✓</span>
            <strong>{gift
              ? L(`Presente enviado para ${recipientLabel}`, `Gift sent to ${recipientLabel}`, `Regalo enviado a ${recipientLabel}`)
              : L('Pagamento confirmado', 'Payment confirmed', 'Pago confirmado')}</strong>
            <p>{gift
              ? L(`${recipientLabel} recebe os benefícios agora.`, `${recipientLabel} gets the benefits now.`, `${recipientLabel} recibe los beneficios ahora.`)
              : L('Sua conta está sendo atualizada com os benefícios de membro.', 'Your account is being updated with member benefits.', 'Tu cuenta se está actualizando con los beneficios de miembro.')}</p>
            {!autoOfferCopy && (
              <button type="button" className="btn green woovi-pix-primary" onClick={onBack}>
                {doneLabel ?? L('Voltar para minha conta', 'Back to my account', 'Volver a mi cuenta')}
              </button>
            )}
          </div>
          {/* The confirmation stays first. The offer comes under it, outside the live region, and is
              the main action: the only stamp button of the screen. The way back to the account
              becomes a text link under it. */}
          {autoOfferCopy && (
            <>
              <PixAutoRenewalOffer copy={autoOfferCopy} mainAction onAccept={acceptAutoRenewal} />
              <button type="button" className="link-btn woovi-pix-back woovi-pix-paid-back" onClick={onBack}>
                {doneLabel ?? L('Voltar para minha conta', 'Back to my account', 'Volver a mi cuenta')}
              </button>
            </>
          )}
        </>
      )}

      {view === 'authorized' && (
        <div className="woovi-pix-state woovi-pix-state-paid" role="status" aria-live="polite" tabIndex={-1} data-pix-focus>
          <span className="woovi-pix-paid-mark" aria-hidden="true">✓</span>
          <strong>{authorizedCopy.title}</strong>
          <p>{authorizedCopy.body}</p>
          <button type="button" className="btn green woovi-pix-primary" onClick={onBack}>
            {doneLabel ?? L('Voltar para minha conta', 'Back to my account', 'Volver a mi cuenta')}
          </button>
        </div>
      )}

      <footer className="woovi-pix-provider">
        <span aria-hidden="true">◆</span>
        {L('Pagamento PIX processado pela Woovi', 'PIX payment processed by Woovi', 'Pago PIX procesado por Woovi')}
      </footer>
    </section>
  )
}
