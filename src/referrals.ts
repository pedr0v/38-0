import { getSupabase, type RpcAnswer } from './lib/supabase'

const PENDING_KEY = '38-0:pending-influencer-code:v1'
const SOURCE_KEY = '38-0:pending-influencer-source:v1'
const PENDING_AT_KEY = '38-0:pending-influencer-at:v1'
const INTENT_KEY = '38-0:referral-signup-intent:v1'
const CODE_PATTERN = /^[A-Z0-9][A-Z0-9-]{3,23}$/
const PENDING_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000
// The sign-in waits for the intent, with its buttons off: past this it goes on without one.
const BEGIN_SIGNUP_TIMEOUT_MS = 8_000

type ReferralSource = 'link' | 'manual'
type SignupFlow = 'email' | 'apple' | 'google'
export type ReferralClaimStatus = 'applied' | 'already' | 'invalid' | 'previous-buyer' |
  'self-referral' | 'expired' | 'used' | 'not-new-account' | 'not-bound'
export type ReferralClaimResult = { ok: true; status: ReferralClaimStatus; code?: string } | { ok: false; error: string }
interface StoredIntent { token: string; code: string; source: ReferralSource; flow: SignupFlow; email: string | null; expiresAt: string }

export function normalizeReferralCode(raw: string): string | null {
  const code = raw.trim().toUpperCase()
  return CODE_PATTERN.test(code) ? code : null
}

function clearIntent(storage: Storage) { storage.removeItem(INTENT_KEY) }
export function clearPendingReferral(storage?: Storage) {
  try {
    const target = storage ?? localStorage
    target.removeItem(PENDING_KEY)
    target.removeItem(SOURCE_KEY)
    target.removeItem(PENDING_AT_KEY)
    clearIntent(target)
  } catch { /* storage is optional */ }
}

/** First valid link is displayed at signup; a deliberate edit can replace it. */
export function captureReferralLink(search = location.search, storage?: Storage): string | null {
  const code = normalizeReferralCode(new URLSearchParams(search).get('ref') ?? '')
  if (!code) return null
  try {
    storage ??= localStorage
    if (!pendingReferralCode(storage)) {
      storage.setItem(PENDING_KEY, code)
      storage.setItem(SOURCE_KEY, 'link')
      storage.setItem(PENDING_AT_KEY, String(Date.now()))
    }
    return storage.getItem(PENDING_KEY)
  } catch { return null }
}

export function rememberManualReferral(raw: string, storage?: Storage): string | null {
  const code = normalizeReferralCode(raw)
  if (!code) return null
  try {
    storage ??= localStorage
    if (pendingReferralCode(storage) !== code || storage.getItem(SOURCE_KEY) !== 'manual') clearIntent(storage)
    storage.setItem(PENDING_KEY, code)
    storage.setItem(SOURCE_KEY, 'manual')
    storage.setItem(PENDING_AT_KEY, String(Date.now()))
    return code
  } catch { return null }
}

/** The input saves as the user types; clearing or editing it drops any old token. */
export function saveReferralDraft(raw: string, storage?: Storage): string | null {
  const code = normalizeReferralCode(raw)
  if (!code) { clearPendingReferral(storage); return null }
  return rememberManualReferral(code, storage)
}

export function pendingReferralCode(storage?: Storage): string | null {
  try {
    const target = storage ?? localStorage
    const code = target.getItem(PENDING_KEY)
    if (!code) return null
    const savedAt = Number(target.getItem(PENDING_AT_KEY))
    if (!normalizeReferralCode(code) || !savedAt || savedAt > Date.now() || Date.now() - savedAt > PENDING_MAX_AGE_MS) {
      clearPendingReferral(target)
      return null
    }
    return code
  } catch { return null }
}

function storedIntent(storage: Storage): StoredIntent | null {
  try {
    const raw = storage.getItem(INTENT_KEY)
    if (!raw) return null
    const value = JSON.parse(raw) as Partial<StoredIntent>
    if (typeof value.token !== 'string' || typeof value.expiresAt !== 'string' ||
      typeof value.code !== 'string' || (value.flow !== 'email' && value.flow !== 'apple' && value.flow !== 'google') ||
      (value.source !== 'link' && value.source !== 'manual') || Date.parse(value.expiresAt) <= Date.now()) {
      clearIntent(storage)
      return null
    }
    return value as StoredIntent
  } catch { clearIntent(storage); return null }
}

/** Minted before GoTrue creates auth.users; a failed referral never blocks sign-in. */
export async function prepareReferralSignup(flow: SignupFlow, email?: string): Promise<string | null> {
  const code = pendingReferralCode()
  if (!code) return null
  let storage: Storage
  try { storage = localStorage } catch { return null }
  const source: ReferralSource = storage.getItem(SOURCE_KEY) === 'manual' ? 'manual' : 'link'
  const normalizedEmail = flow === 'email' ? email?.trim().toLowerCase() ?? '' : null
  const prior = storedIntent(storage)
  if (prior?.code === code && prior.source === source && prior.flow === flow && prior.email === normalizedEmail) return prior.token
  clearIntent(storage)
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const supabase = await getSupabase()
    if (!supabase) return null
    // Raced as well as aborted: the client reads its session before the request, and no signal ends that.
    const timedOut = new Promise<null>((resolve) => {
      timer = setTimeout(() => { resolve(null); controller.abort() }, BEGIN_SIGNUP_TIMEOUT_MS)
    })
    const reply: RpcAnswer | null = await Promise.race([
      supabase.rpc('referral_begin_signup', {
        p_code: code, p_source: source, p_flow: flow, p_email: normalizedEmail,
      }).abortSignal(controller.signal),
      timedOut,
    ])
    if (!reply) { console.warn('[referral] signup intent timed out'); return null }
    const { data, error } = reply
    if (error) { console.warn('[referral] signup intent failed', error.code ?? error.message); return null }
    const issued = data as { status?: string; token?: string; expires_at?: string; code?: string } | null
    if (issued?.status !== 'issued' || !issued.token || !issued.expires_at) {
      console.warn('[referral] signup intent rejected', issued?.status ?? 'invalid-response')
      clearPendingReferral(storage)
      return null
    }
    storage.setItem(INTENT_KEY, JSON.stringify({ token: issued.token, code, source, flow, email: normalizedEmail, expiresAt: issued.expires_at } satisfies StoredIntent))
    return issued.token
  } catch (error) {
    console.warn('[referral] signup intent failed', error)
    return null
  } finally {
    clearTimeout(timer)
  }
}

/** Called after OTP verification or OAuth redirect, and retried before checkout if needed. */
export async function claimPendingReferral(): Promise<ReferralClaimResult | null> {
  let storage: Storage
  try { storage = localStorage } catch { return null }
  const hadIntent = !!storage.getItem(INTENT_KEY)
  const intent = storedIntent(storage)
  if (!intent) {
    if (hadIntent || storage.getItem(PENDING_KEY)) clearPendingReferral(storage)
    return null
  }
  try {
    const supabase = await getSupabase()
    if (!supabase) return { ok: false, error: 'cloud-disabled' }
    const { data: { session } } = await supabase.auth.getSession()
    if (!session) return { ok: false, error: 'not-signed-in' }
    const reply: RpcAnswer = await supabase.rpc('referral_claim_signup', { p_token: intent.token })
    const { data, error } = reply
    if (error) {
      console.warn('[referral] signup claim failed', error.code ?? error.message)
      return { ok: false, error: error.message }
    }
    const result = data as { status?: ReferralClaimStatus; code?: string } | null
    if (!result?.status) return { ok: false, error: 'invalid-response' }
    clearPendingReferral(storage)
    return { ok: true, status: result.status, code: result.code }
  } catch (error) {
    console.warn('[referral] signup claim failed', error)
    return { ok: false, error: String(error) }
  }
}
