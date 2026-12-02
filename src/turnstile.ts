// Cloudflare Turnstile (CAPTCHA) helpers. The account modal uses them to get a token for the Supabase
// OTP-send call (signInWithOtp). Supabase Auth rejects that call without a token, so bots cannot spam
// the "send code" endpoint.
// When the site key is absent (local dev without CAPTCHA), the modal renders no check and requires no
// token. The flow then degrades to no-captcha.
//
// The website renders the widget in its own page. The native app cannot do that: the site key accepts
// only the production domains, and the app runs on capacitor://localhost (iOS) or https://localhost
// (Android). So the native app frames the static bridge page public/captcha-bridge.html from
// CAPTCHA_BRIDGE_ORIGIN. The bridge renders the widget and sends the token back with postMessage.

export const turnstileSiteKey = import.meta.env.VITE_TURNSTILE_SITE_KEY

/** The production host that serves public/captcha-bridge.html. The site key accepts this host. */
export const CAPTCHA_BRIDGE_ORIGIN = 'https://38zero.com.br'
/** Every message between the app and the bridge page carries this `source` value. */
export const CAPTCHA_BRIDGE_SOURCE = '38-0-captcha'
/** The modal shows a retry notice when the bridge sends no `ready` message in this time. */
export const CAPTCHA_BRIDGE_READY_TIMEOUT_MS = 12_000
// Cloudflare documents a maximum token length of 2048 characters.
const MAX_TOKEN_LENGTH = 2048
const MAX_ERROR_CODE_LENGTH = 64

export type CaptchaBridgeTheme = 'light' | 'dark'

export type CaptchaBridgeMessage =
  | { type: 'ready' }
  | { type: 'token'; token: string }
  | { type: 'expired' }
  | { type: 'error'; code?: string }

/** Builds the bridge page URL. `parent` is the origin of the app page that frames the bridge. */
export function captchaBridgeUrl(options: { sitekey: string; theme: CaptchaBridgeTheme; parent: string }): string {
  const url = new URL('/captcha-bridge', CAPTCHA_BRIDGE_ORIGIN)
  url.searchParams.set('sitekey', options.sitekey)
  url.searchParams.set('theme', options.theme)
  url.searchParams.set('parent', options.parent)
  return url.href
}

/**
 * Reads a bridge message from a `message` event. Returns null for all other events.
 * The event must come from CAPTCHA_BRIDGE_ORIGIN and from the window of the bridge iframe.
 */
export function readCaptchaBridgeMessage(
  event: Pick<MessageEvent, 'origin' | 'source' | 'data'>,
  bridgeWindow: Window | null | undefined,
): CaptchaBridgeMessage | null {
  if (event.origin !== CAPTCHA_BRIDGE_ORIGIN) return null
  if (!bridgeWindow || event.source !== bridgeWindow) return null
  const data: unknown = event.data
  if (!data || typeof data !== 'object') return null
  const message = data as Record<string, unknown>
  if (message.source !== CAPTCHA_BRIDGE_SOURCE) return null
  switch (message.type) {
    case 'ready':
      return { type: 'ready' }
    case 'expired':
      return { type: 'expired' }
    case 'token':
      return typeof message.token === 'string' && message.token.length > 0 && message.token.length <= MAX_TOKEN_LENGTH
        ? { type: 'token', token: message.token }
        : null
    case 'error':
      return typeof message.code === 'string'
        ? { type: 'error', code: message.code.slice(0, MAX_ERROR_CODE_LENGTH) }
        : { type: 'error' }
    default:
      return null
  }
}

/** Tells the bridge to reset its widget. A Turnstile token is valid for one request only. */
export function resetCaptchaBridge(bridgeWindow: Window | null | undefined): void {
  bridgeWindow?.postMessage({ source: CAPTCHA_BRIDGE_SOURCE, type: 'reset' }, CAPTCHA_BRIDGE_ORIGIN)
}

interface TurnstileRenderOptions {
  sitekey: string
  callback: (token: string) => void
  'error-callback'?: () => void
  'expired-callback'?: () => void
  theme?: 'auto' | 'light' | 'dark'
  size?: 'normal' | 'flexible' | 'compact'
}

declare global {
  interface Window {
    turnstile?: {
      render: (el: HTMLElement, opts: TurnstileRenderOptions) => string
      reset: (id?: string) => void
      remove: (id?: string) => void
    }
  }
}

const SRC = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'
let scriptPromise: Promise<boolean> | null = null

// Lazily load the Turnstile script once; resolves true when window.turnstile is ready.
export function loadTurnstile(): Promise<boolean> {
  if (typeof document === 'undefined') return Promise.resolve(false)
  if (window.turnstile) return Promise.resolve(true)
  if (scriptPromise) return scriptPromise
  scriptPromise = new Promise<boolean>((resolve) => {
    const s = document.createElement('script')
    s.src = SRC
    s.async = true
    s.defer = true
    s.onload = () => resolve(!!window.turnstile)
    s.onerror = () => resolve(false)
    document.head.appendChild(s)
  })
  return scriptPromise
}
