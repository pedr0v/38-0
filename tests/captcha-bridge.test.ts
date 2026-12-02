// The native app cannot render Cloudflare Turnstile itself: the site key accepts only the
// production domains. The app frames public/captcha-bridge.html from 38zero.com.br instead.
// These tests pin both sides of the postMessage protocol. A token must never reach a page outside
// the app allowlist, and the app must accept tokens only from the bridge iframe.
import { readFileSync } from 'fs'
import { resolve } from 'path'
import { JSDOM } from 'jsdom'
import { describe, expect, it, vi } from 'vitest'
import {
  CAPTCHA_BRIDGE_ORIGIN,
  CAPTCHA_BRIDGE_SOURCE,
  captchaBridgeUrl,
  readCaptchaBridgeMessage,
  resetCaptchaBridge,
} from '../src/turnstile'

const rootDir = resolve(__dirname, '..')
const bridgeHtml = readFileSync(resolve(rootDir, 'public/captcha-bridge.html'), 'utf8')
const TURNSTILE_SCRIPT = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'
const TEST_SITE_KEY = '1x00000000000000000000AA'

describe('captcha bridge helpers (app side)', () => {
  const bridgeWindow = { postMessage: vi.fn() } as unknown as Window
  const otherWindow = { postMessage: vi.fn() } as unknown as Window
  const event = (data: unknown, overrides: { origin?: string; source?: unknown } = {}) => ({
    origin: overrides.origin ?? CAPTCHA_BRIDGE_ORIGIN,
    source: ('source' in overrides ? overrides.source : bridgeWindow) as MessageEventSource,
    data,
  })

  it('builds the production bridge URL with the site key, theme and app origin', () => {
    const url = new URL(captchaBridgeUrl({ sitekey: TEST_SITE_KEY, theme: 'dark', parent: 'capacitor://localhost' }))

    expect(CAPTCHA_BRIDGE_ORIGIN).toBe('https://38zero.com.br')
    expect(url.origin).toBe('https://38zero.com.br')
    expect(url.pathname).toBe('/captcha-bridge')
    expect(url.searchParams.get('sitekey')).toBe(TEST_SITE_KEY)
    expect(url.searchParams.get('theme')).toBe('dark')
    expect(url.searchParams.get('parent')).toBe('capacitor://localhost')
  })

  it('accepts bridge messages only from the bridge origin and the bridge window', () => {
    expect(readCaptchaBridgeMessage(event({ source: CAPTCHA_BRIDGE_SOURCE, type: 'ready' }), bridgeWindow)).toEqual({ type: 'ready' })
    expect(readCaptchaBridgeMessage(event({ source: CAPTCHA_BRIDGE_SOURCE, type: 'token', token: 'tok-1' }), bridgeWindow))
      .toEqual({ type: 'token', token: 'tok-1' })
    expect(readCaptchaBridgeMessage(event({ source: CAPTCHA_BRIDGE_SOURCE, type: 'expired' }), bridgeWindow)).toEqual({ type: 'expired' })
    expect(readCaptchaBridgeMessage(event({ source: CAPTCHA_BRIDGE_SOURCE, type: 'error', code: '110200' }), bridgeWindow))
      .toEqual({ type: 'error', code: '110200' })

    const token = { source: CAPTCHA_BRIDGE_SOURCE, type: 'token', token: 'tok-1' }
    expect(readCaptchaBridgeMessage(event(token, { origin: 'https://evil.example' }), bridgeWindow)).toBeNull()
    expect(readCaptchaBridgeMessage(event(token, { origin: 'https://38nil.fun' }), bridgeWindow)).toBeNull()
    expect(readCaptchaBridgeMessage(event(token, { origin: 'http://38zero.com.br' }), bridgeWindow)).toBeNull()
    expect(readCaptchaBridgeMessage(event(token, { source: otherWindow }), bridgeWindow)).toBeNull()
    expect(readCaptchaBridgeMessage(event(token, { source: null }), bridgeWindow)).toBeNull()
    expect(readCaptchaBridgeMessage(event(token), null)).toBeNull()
  })

  it('rejects messages with the wrong shape', () => {
    for (const data of [
      null,
      'token',
      { type: 'token', token: 'tok-1' },
      { source: 'other-app', type: 'token', token: 'tok-1' },
      { source: CAPTCHA_BRIDGE_SOURCE, type: 'token' },
      { source: CAPTCHA_BRIDGE_SOURCE, type: 'token', token: '' },
      { source: CAPTCHA_BRIDGE_SOURCE, type: 'token', token: 42 },
      { source: CAPTCHA_BRIDGE_SOURCE, type: 'token', token: 'x'.repeat(2049) },
      { source: CAPTCHA_BRIDGE_SOURCE, type: 'reset' },
      { source: CAPTCHA_BRIDGE_SOURCE, type: 'unknown' },
    ]) {
      expect(readCaptchaBridgeMessage(event(data), bridgeWindow), JSON.stringify(data)).toBeNull()
    }
  })

  it('asks the bridge for a new token with the exact bridge origin as target', () => {
    const target = { postMessage: vi.fn() } as unknown as Window
    resetCaptchaBridge(target)
    expect(target.postMessage).toHaveBeenCalledWith({ source: CAPTCHA_BRIDGE_SOURCE, type: 'reset' }, 'https://38zero.com.br')
    expect(() => resetCaptchaBridge(null)).not.toThrow()
  })
})

type TurnstileOptions = Record<string, (value?: string) => void> & { sitekey?: unknown; theme?: unknown }

// Loads the real bridge page in jsdom. `parent` stands in for the app window that frames the page.
function loadBridge(query: Record<string, string>, { framed = true } = {}) {
  const parent = { postMessage: vi.fn() }
  const url = new URL('https://38zero.com.br/captcha-bridge')
  for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value)
  const dom = new JSDOM(bridgeHtml, {
    url: url.href,
    runScripts: 'dangerously',
    beforeParse(window) {
      if (framed) Object.defineProperty(window, 'parent', { configurable: true, get: () => parent })
    },
  })
  const window = dom.window
  const script = Array.from(window.document.querySelectorAll('script')).find((node) => node.src === TURNSTILE_SCRIPT)
  let options: TurnstileOptions | null = null
  const turnstile = {
    render: vi.fn((_element: unknown, renderOptions: TurnstileOptions) => {
      options = renderOptions
      return 'widget-1'
    }),
    reset: vi.fn(),
  }
  const loadTurnstile = () => {
    ;(window as unknown as { turnstile: typeof turnstile }).turnstile = turnstile
    script?.dispatchEvent(new window.Event('load'))
  }
  const sendMessage = (data: unknown, origin: string, source: unknown = parent) => {
    const message = new window.Event('message')
    Object.defineProperties(message, { data: { value: data }, origin: { value: origin }, source: { value: source } })
    window.dispatchEvent(message)
  }
  return { window, parent, script, turnstile, loadTurnstile, sendMessage, options: () => options }
}

describe('captcha bridge page', () => {
  const allowed = { sitekey: TEST_SITE_KEY, theme: 'dark', parent: 'capacitor://localhost' }

  it('renders one widget and posts ready, token, expired and error only to the app origin', () => {
    const bridge = loadBridge(allowed)

    expect(bridge.window.document.querySelector('meta[name="color-scheme"]')?.getAttribute('content')).toBe('dark')
    expect(bridge.script).toBeTruthy()
    expect(bridge.parent.postMessage).not.toHaveBeenCalled()

    bridge.loadTurnstile()
    expect(bridge.turnstile.render).toHaveBeenCalledTimes(1)
    expect(bridge.turnstile.render.mock.calls[0][0]).toBe(bridge.window.document.getElementById('captcha'))
    expect(bridge.options()).toMatchObject({ sitekey: TEST_SITE_KEY, theme: 'dark' })
    bridge.options()?.callback('tok-1')
    bridge.options()?.['expired-callback']()
    bridge.options()?.['error-callback']('110200')

    expect(bridge.parent.postMessage.mock.calls).toEqual([
      [{ type: 'ready', source: CAPTCHA_BRIDGE_SOURCE }, 'capacitor://localhost'],
      [{ type: 'token', token: 'tok-1', source: CAPTCHA_BRIDGE_SOURCE }, 'capacitor://localhost'],
      [{ type: 'expired', source: CAPTCHA_BRIDGE_SOURCE }, 'capacitor://localhost'],
      [{ type: 'error', code: '110200', source: CAPTCHA_BRIDGE_SOURCE }, 'capacitor://localhost'],
    ])
  })

  it('accepts the iOS, Android and local development origins', () => {
    for (const parent of ['capacitor://localhost', 'https://localhost', 'http://localhost', 'http://localhost:5173']) {
      const bridge = loadBridge({ ...allowed, parent })
      bridge.loadTurnstile()
      expect(bridge.parent.postMessage, parent).toHaveBeenCalledWith({ type: 'ready', source: CAPTCHA_BRIDGE_SOURCE }, parent)
    }
  })

  it('stays silent for every other parent origin and outside a frame', () => {
    for (const parent of [
      '*',
      '',
      'https://evil.example',
      'https://38zero.com.br',
      'http://localhost.evil.example',
      'capacitor://localhost.evil.example',
      'https://localhost:8443',
      'http://localhost:0',
      'http://localhost:99999',
      'http://127.0.0.1:5173',
      'capacitor://localhost/',
    ]) {
      const bridge = loadBridge({ ...allowed, parent })
      expect(bridge.script, parent).toBeUndefined()
      bridge.loadTurnstile()
      expect(bridge.parent.postMessage, parent).not.toHaveBeenCalled()
    }
    const direct = loadBridge(allowed, { framed: false })
    expect(direct.script).toBeUndefined()
  })

  it('reports a malformed site key and a failed script load to the app', () => {
    const badKey = loadBridge({ ...allowed, sitekey: '<script>' })
    expect(badKey.script).toBeUndefined()
    expect(badKey.parent.postMessage).toHaveBeenCalledWith({ type: 'error', code: 'bad_sitekey', source: CAPTCHA_BRIDGE_SOURCE }, 'capacitor://localhost')

    const offline = loadBridge(allowed)
    offline.script?.dispatchEvent(new offline.window.Event('error'))
    expect(offline.parent.postMessage).toHaveBeenCalledWith({ type: 'error', code: 'script_load_failed', source: CAPTCHA_BRIDGE_SOURCE }, 'capacitor://localhost')
  })

  it('resets the widget only for a reset message from the app window and origin', () => {
    const bridge = loadBridge(allowed)
    bridge.loadTurnstile()
    const reset = { source: CAPTCHA_BRIDGE_SOURCE, type: 'reset' }

    bridge.sendMessage(reset, 'https://evil.example')
    bridge.sendMessage(reset, 'capacitor://localhost', {})
    bridge.sendMessage({ type: 'reset' }, 'capacitor://localhost')
    bridge.sendMessage({ source: CAPTCHA_BRIDGE_SOURCE, type: 'render' }, 'capacitor://localhost')
    expect(bridge.turnstile.reset).not.toHaveBeenCalled()

    bridge.sendMessage(reset, 'capacitor://localhost')
    expect(bridge.turnstile.reset).toHaveBeenCalledWith('widget-1')
  })

  it('keeps the page private, transparent and locked to Turnstile', () => {
    const document = new JSDOM(bridgeHtml).window.document
    const csp = document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute('content') ?? ''

    expect(document.querySelector('meta[name="robots"]')?.getAttribute('content')).toBe('noindex')
    expect(csp).toContain("default-src 'self'")
    expect(csp).toContain("script-src 'self' 'unsafe-inline' https://challenges.cloudflare.com")
    expect(csp).toContain('frame-src https://challenges.cloudflare.com')
    expect(csp).not.toMatch(/\*|https?:(?!\/\/challenges\.cloudflare\.com)/)
    expect(bridgeHtml).toContain('background: transparent')
    expect(bridgeHtml).toContain(`'${TURNSTILE_SCRIPT}'`)
    expect(bridgeHtml).not.toMatch(/postMessage\([^)]*['"]\*['"]/)
  })
})
