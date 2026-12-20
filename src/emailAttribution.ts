import { setLang } from './i18n'

// First-party measurement works independently of GA/ad blockers. The opaque token contains
// no address or user id. The RPC checks token expiry and ownership for checkout attribution.
const KEY = '38-0:email-attribution:v1'
const TOKEN = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i
const WINDOW_MS = 7 * 24 * 60 * 60 * 1000
let landingPending = false
let current: { token: string; capturedAt: number } | null = null

// What localStorage kept, when it is still a token and the moment it was captured; anything else is none.
function storedAttribution(stored: unknown): { token: string; capturedAt: number } | null {
  if (typeof stored !== 'object' || stored === null || !('token' in stored) || !('capturedAt' in stored)) return null
  const { token, capturedAt } = stored
  return typeof token === 'string' && TOKEN.test(token) && typeof capturedAt === 'number' && Number.isFinite(capturedAt)
    ? { token, capturedAt } : null
}

export function captureEmailAttribution(): void {
  try {
    const url = new URL(location.href)
    const token = url.searchParams.get('email_ref')
    if (token !== null) {
      // Remove the capability before analytics or third-party requests can record the URL.
      url.searchParams.delete('email_ref')
      history.replaceState(history.state, '', url.pathname + url.search + url.hash)
      if (TOKEN.test(token)) {
        const language = url.searchParams.get('lang')
        if (language === 'pt' || language === 'en' || language === 'es') setLang(language)
        current = { token, capturedAt: Date.now() }
        landingPending = true
        try { localStorage.setItem(KEY, JSON.stringify(current)) } catch { /* in-memory fallback */ }
      }
    }
    if (!current) {
      const stored: unknown = JSON.parse(localStorage.getItem(KEY) ?? 'null')
      current = storedAttribution(stored)
    }
    if (current && (Date.now() - current.capturedAt > WINDOW_MS || current.capturedAt > Date.now())) {
      current = null
      localStorage.removeItem(KEY)
    }
  } catch { /* storage and malformed URLs must not affect the game */ }
}

export async function recordEmailFunnelEvent(stage: 'visited' | 'checkout_started', method?: string, cycle?: string): Promise<void> {
  captureEmailAttribution()
  if (!current || (stage === 'visited' && !landingPending)) return
  try {
    const { getSupabase } = await import('./lib/supabase')
    const db = await getSupabase()
    if (!db) return
    if (stage === 'checkout_started' && landingPending) await recordEmailFunnelEvent('visited')
    const { error } = await db.rpc('record_email_funnel_event', {
      p_token: current.token, p_stage: stage, p_method: method ?? null, p_cycle: cycle ?? null,
    })
    if (!error && stage === 'visited') landingPending = false
    if (error) console.warn('[email-funnel] measurement failed', stage, error.code)
  } catch { console.warn('[email-funnel] measurement unavailable', stage) }
}
