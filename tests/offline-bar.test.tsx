// @vitest-environment jsdom
//
// Mobile rework, phase 5: the "sem conexão" bar of the app shell (AppOfflineBar). While the device
// is offline in the shell of a phone it sits under the header, in place of the error states of the
// screens (the error card of the kit goes quiet), and "Tentar" reads the connection again. With the
// shell off the store app keeps NativeOfflineBanner, as it was.
import './dom-setup'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AuthValue } from '../src/authContext'
import { setLang } from '../src/i18n'
import { SEASON_7_EVE } from './season7'

const harness = vi.hoisted(() => ({
  native: false,
  notify: vi.fn(async (...args: unknown[]) => { void args }),
}))

vi.mock('../src/native', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/native')>()),
  isNativeApp: () => harness.native,
  isNativeExperience: () => harness.native,
}))

vi.mock('../src/nativeFeedback', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/nativeFeedback')>()),
  nativeNotify: harness.notify,
}))

const update = vi.hoisted(() => ({ pending: null as string | null, listeners: new Set<() => void>(), apply: vi.fn(async () => true) }))
vi.mock('../src/ota', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/ota')>()),
  subscribeOtaUpdate: (listener: () => void) => { update.listeners.add(listener); return () => update.listeners.delete(listener) },
  getPendingOtaUpdate: () => update.pending,
  applyLatestOtaUpdateNow: update.apply,
}))

vi.mock('@capacitor/app', () => ({
  App: { addListener: vi.fn(async () => ({ remove: async () => {} })), getLaunchUrl: vi.fn(async () => null), exitApp: vi.fn(async () => {}) },
}))

vi.mock('../src/components/PaperInsert', async () => {
  const React = await import('react')
  return {
    PaperInsert: ({ className }: { className?: string }) => React.createElement('div', { className: `ad-slot ${className ?? ''}` }),
  }
})

// The Home's Daily card reads the names of an unscheduled duel, today's and yesterday's, from the
// squad pools: lazy chunks that are hundreds of squad files to the test runner, asked for again by
// every mount and awaited by no test. No test here reads those names, so a duel has the names of its
// plan or none (the card then shows the competition in their place), and no pool is loaded for the
// Home.
vi.mock('../src/dailyDuelNames', async (importOriginal) => {
  const original = await importOriginal<typeof import('../src/dailyDuelNames')>()
  return {
    ...original,
    loadDailyDuelNames: async (...args: Parameters<typeof original.loadDailyDuelNames>) => original.scheduledDailyDuelNames(...args),
  }
})

// The connection of the device, as `navigator.onLine` says it.
let online = true
let phone = false

function goOffline() {
  online = false
  window.dispatchEvent(new Event('offline'))
}

function goOnline() {
  online = true
  window.dispatchEvent(new Event('online'))
}

beforeEach(() => {
  localStorage.clear()
  localStorage.setItem('38-0:lang', 'pt')
  setLang('pt')
  online = true
  phone = false
  harness.native = false
  harness.notify.mockClear()
  update.pending = null
  update.apply.mockClear()
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => online })
  Object.defineProperty(window, 'scrollTo', { configurable: true, writable: true, value: vi.fn() })
  vi.spyOn(window, 'matchMedia').mockImplementation((query) => ({
    matches: phone && query === '(max-width: 640px)',
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  }))
})

afterEach(async () => {
  // The real App asks for lazy chunks as it renders (the screens, the squad pools). One still in flight
  // when the file ends makes vitest exit 1 with every test green (EnvironmentTeardownError). So:
  // unmount, when nothing can ask for another chunk; wait for the imports in flight; and only then the
  // reset, which would hide them from the wait.
  cleanup()
  await vi.dynamicImportSettled()
  delete (navigator as { onLine?: unknown }).onLine
  history.replaceState(null, '', '/')
  document.documentElement.className = ''
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.resetModules()
})

const BAR_TEXT = 'Sem conexão. Mostrando o que já estava salvo.'
const bar = () => document.querySelector('.app-offline-bar')

// ───────────── the bar ─────────────

describe('the bar', () => {
  /** The bar and a screen that registered its loader, as a screen of a tab does. */
  async function mountBar() {
    const [{ AppOfflineBar }, { useAppRefresh, resetAppRefreshForTests }] = await Promise.all([
      import('../src/components/appShell/AppOfflineBar'),
      import('../src/appRefresh'),
    ])
    resetAppRefreshForTests()
    const loader = vi.fn(async () => {})
    function Screen() {
      useAppRefresh(loader)
      return <main>tela</main>
    }
    render(<><AppOfflineBar /><Screen /></>)
    return loader
  }

  it('is not there while the device is online, and comes with the offline event', async () => {
    const loader = await mountBar()
    expect(bar()).toBeNull()
    act(() => goOffline())
    const status = screen.getByRole('status')
    expect(status.textContent).toBe(BAR_TEXT)
    expect(status.getAttribute('aria-live')).toBe('polite')
    expect(within(bar() as HTMLElement).getByRole('button', { name: 'Tentar' })).toBeTruthy()
    expect(loader).not.toHaveBeenCalled()
  })

  it('speaks the three languages', async () => {
    online = false
    // The i18n of the graph the bar comes from (the modules are reset between tests).
    const [{ AppOfflineBar }, i18n] = await Promise.all([import('../src/components/appShell/AppOfflineBar'), import('../src/i18n')])
    for (const [lang, text, retry] of [
      ['en', 'No connection. Showing what was already saved.', 'Retry'],
      ['es', 'Sin conexión. Mostrando lo que ya estaba guardado.', 'Reintentar'],
    ] as const) {
      i18n.setLang(lang)
      render(<AppOfflineBar />)
      expect(screen.getByRole('status').textContent).toBe(text)
      expect(screen.getByRole('button', { name: retry })).toBeTruthy()
      cleanup()
    }
  })

  it('"Tentar" with the connection back: the screens load again once, and the bar leaves', async () => {
    online = false
    const loader = await mountBar()
    expect(bar()).not.toBeNull()
    // The WebView sent no event: the connection is back, and only "Tentar" reads it.
    online = true
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Tentar' })) })
    expect(bar()).toBeNull()
    expect(loader).toHaveBeenCalledTimes(1)
    // The event that arrives late refreshes nothing more.
    await act(async () => { goOnline() })
    expect(loader).toHaveBeenCalledTimes(1)
    expect(harness.notify).not.toHaveBeenCalled()
  })

  it('"Tentar" still offline: "Ainda sem conexão" for a moment, with the haptic of an error', async () => {
    online = false
    const loader = await mountBar()
    vi.useFakeTimers()
    act(() => { fireEvent.click(screen.getByRole('button', { name: 'Tentar' })) })
    expect(screen.getByRole('button', { name: 'Ainda sem conexão' })).toBeTruthy()
    expect(harness.notify).toHaveBeenCalledTimes(1)
    expect(harness.notify).toHaveBeenCalledWith('ERROR')
    expect(bar()).not.toBeNull()
    expect(loader).not.toHaveBeenCalled()
    act(() => { vi.advanceTimersByTime(1900) })
    expect(screen.getByRole('button', { name: 'Ainda sem conexão' })).toBeTruthy()
    act(() => { vi.advanceTimersByTime(200) })
    expect(screen.getByRole('button', { name: 'Tentar' })).toBeTruthy()
  })

  it('the online event alone: the bar leaves and the screens load again once', async () => {
    online = false
    const loader = await mountBar()
    await act(async () => { goOnline() })
    expect(bar()).toBeNull()
    expect(loader).toHaveBeenCalledTimes(1)
    // A second online event without an offline between them is no new connection.
    await act(async () => { window.dispatchEvent(new Event('online')) })
    expect(loader).toHaveBeenCalledTimes(1)
    // Offline and back again: one more load.
    act(() => goOffline())
    expect(bar()).not.toBeNull()
    await act(async () => { goOnline() })
    expect(loader).toHaveBeenCalledTimes(2)
  })
})

// ───────────── the error card of the kit ─────────────

describe('the error card of the kit while offline', () => {
  async function card(shell: { value: boolean; rail?: boolean }) {
    const [{ AppErrorCard }, { AppShellProvider }] = await Promise.all([
      import('../src/components/appShell/AppKit'),
      import('../src/appShell'),
    ])
    const onRetry = vi.fn()
    render(
      <AppShellProvider value={shell.value} rail={shell.rail}>
        <AppErrorCard title="Não deu para carregar as salas" onRetry={onRetry}>Sem conexão com o servidor.</AppErrorCard>
      </AppShellProvider>,
    )
    return onRetry
  }

  it('offline in the shell of a phone: no red card and no retry, a muted line with its title', async () => {
    online = false
    await card({ value: true })
    expect(screen.queryByRole('alert')).toBeNull()
    expect(document.querySelector('.app-error-card')).toBeNull()
    expect(screen.queryByRole('button')).toBeNull()
    const note = document.querySelector('.app-error.is-offline')
    expect(note?.tagName).toBe('P')
    expect(note?.textContent).toBe('Não deu para carregar as salas')
  })

  it('online: the card with "Tentar de novo", as before', async () => {
    const onRetry = await card({ value: true })
    const alert = screen.getByRole('alert')
    expect(alert.querySelector('.app-error-card')).not.toBeNull()
    fireEvent.click(within(alert).getByRole('button', { name: 'Tentar de novo' }))
    expect(onRetry).toHaveBeenCalledTimes(1)
    expect(document.querySelector('.app-error.is-offline')).toBeNull()
  })

  it('follows the connection: the card comes back with the online event', async () => {
    online = false
    await card({ value: true })
    expect(screen.queryByRole('alert')).toBeNull()
    act(() => goOnline())
    expect(screen.getByRole('alert')).toBeTruthy()
  })

  it('outside the shell of a phone (no shell, the rail of a desktop) the card stays, offline too: no bar speaks there', async () => {
    online = false
    await card({ value: false })
    expect(screen.getByRole('alert')).toBeTruthy()
    cleanup()
    await card({ value: true, rail: true })
    expect(screen.getByRole('alert')).toBeTruthy()
  })
})

// ───────────── on the real App ─────────────

function guest(): AuthValue {
  return {
    ready: true,
    paidResolved: true,
    session: null,
    userId: null,
    email: null,
    isRegistered: false,
    paid: false,
    renewsAt: null,
    patron: false,
    lifetimeMember: false,
    lifetimePatron: false,
    provider: null,
    subscriptionActive: false,
    discordId: null,
    displayName: null,
    displayNameChangedAt: null,
    favoriteClub: null,
    favoriteClubPrompted: true,
    cloudEnabled: true,
    wakeAuth: () => {},
    signInWithEmail: async () => ({ ok: true }),
    verifyEmailCode: async () => ({ ok: true }),
    signInWithGoogle: async () => ({ ok: false }),
    signInWithApple: async () => ({ ok: false }),
    signOut: async () => {},
    deleteAccount: async () => ({ ok: false }),
    refreshProfile: async () => false,
    updateDisplayName: async () => ({ ok: false }),
    setFavoriteClub: async () => ({ ok: false }),
  }
}

async function renderApp(path: string, flags?: Record<string, boolean>) {
  if (flags) localStorage.setItem('38-0:flags:override:v1', JSON.stringify(flags))
  history.replaceState(null, '', path)
  const [{ default: App }, { AuthCtx }, { refreshRemoteFlags }, { setPassNowForTests }] = await Promise.all([
    import('../src/App'),
    import('../src/authContext'),
    import('../src/remoteFlags'),
    import('../src/multiplayerPassLive'),
  ])
  setPassNowForTests(Date.parse(SEASON_7_EVE))
  await refreshRemoteFlags()
  return render(
    <AuthCtx.Provider value={guest()}>
      <App />
    </AuthCtx.Provider>,
  )
}

const homeIsUp = () => waitFor(() => {
  const daily = document.getElementById('home-daily')
  if (!daily) throw new Error('The Home is not up')
  return daily
})
const banner = () => document.querySelector('.native-offline-banner')

describe('on the real App', () => {
  it('the store app without a flag answer, offline: the bar right after the header, and no old banner', async () => {
    harness.native = true
    online = false
    await renderApp('/')
    await homeIsUp()
    await waitFor(() => expect(bar()).not.toBeNull())
    expect(banner()).toBeNull()
    // Between the header and the page: what sticks to the top of the page sticks under it.
    expect(bar()?.previousElementSibling?.classList.contains('app-header')).toBe(true)
    expect(bar()?.nextElementSibling?.classList.contains('app-shell-on')).toBe(true)
    expect(within(bar() as HTMLElement).getByRole('status').textContent).toBe(BAR_TEXT)
    await act(async () => { goOnline() })
    expect(bar()).toBeNull()
    expect(banner()).toBeNull()
  })

  it('the store app with the shell off, offline: the old banner where it was, and no bar', async () => {
    harness.native = true
    online = false
    await renderApp('/', { app_shell: false })
    await homeIsUp()
    await act(async () => { await new Promise((done) => setTimeout(done, 20)) })
    expect(bar()).toBeNull()
    const old = banner()
    expect(old?.textContent).toContain('Sem internet. O jogo continua')
    expect(old?.getAttribute('role')).toBe('status')
    expect(document.querySelector('.app')?.className).toBe('app')
    // What sticks under the banner reads its height (0 in jsdom, which has no layout).
    const published = () => document.documentElement.style.getPropertyValue('--connection-bar-h')
    expect(published()).toBe('0px')
    await act(async () => { goOnline() })
    expect(banner()).toBeNull()
    expect(published()).toBe('')
  })

  it.each([
    ['on', '.app-header', true],
    ['off', '.site-header', false],
  ])('the store app with the shell %s: a ready update comes right after the header, and its button works', async (_state, header, shell) => {
    harness.native = true
    await renderApp('/', { app_shell: shell })
    await homeIsUp()
    act(() => { update.pending = 'ready'; for (const listener of update.listeners) listener() })
    const button = await screen.findByRole('button', { name: 'Atualizar agora' })
    expect(button.closest('.native-update-notice')?.previousElementSibling?.matches(header)).toBe(true)
    await act(async () => { fireEvent.click(button) })
    expect(update.apply).toHaveBeenCalledTimes(1)
  })

  it('the site on a phone with mobile_web_shell, offline: the bar; the site without the flag: nothing', async () => {
    phone = true
    online = false
    await renderApp('/', { mobile_web_shell: true })
    await homeIsUp()
    await waitFor(() => expect(bar()).not.toBeNull())
    expect(banner()).toBeNull()
    cleanup()
    document.documentElement.className = ''
    vi.resetModules()
    // The flag is on by default (24/11): off is an answer.
    await renderApp('/', { mobile_web_shell: false })
    await homeIsUp()
    expect(bar()).toBeNull()
    expect(banner()).toBeNull()
  })
})

// ───────────── the styles ─────────────

describe('the styles of the bar', () => {
  const css = (path: string) => readFileSync(resolve(__dirname, '..', path), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  const selectors = (code: string) => [...code.matchAll(/(^|[{}])\s*([^{}@]+?)\s*\{/g)].flatMap((match) => match[2].split(',').map((selector) => selector.trim())).filter(Boolean)
  const rule = (code: string, selector: string) => {
    const at = code.indexOf(`${selector} {`)
    return at < 0 ? '' : code.slice(at, code.indexOf('}', at))
  }

  it('hangs every rule on the shell: with the flags off it styles nothing', () => {
    const list = selectors(css('src/components/appShell/AppOfflineBar.css'))
    expect(list.length).toBeGreaterThan(4)
    for (const selector of list) expect(selector.startsWith('html.app-shell'), selector).toBe(true)
  })

  it('sticks under the header, below the sheets, in ink and paper, with a yellow button of 44px', () => {
    const code = css('src/components/appShell/AppOfflineBar.css')
    const strip = rule(code, 'html.app-shell .app-offline-bar')
    expect(strip).toContain('position: sticky')
    expect(strip).toContain('top: calc(var(--safe-top) + var(--shell-header-h))')
    expect(strip).toContain('z-index: 59')
    expect(strip).toContain('background: var(--ink)')
    expect(strip).toContain('color: var(--paper)')
    const text = rule(code, 'html.app-shell .app-offline-text')
    expect(text).toContain('font: 700 14px')
    const button = rule(code, 'html.app-shell .app-offline-retry')
    expect(button).toContain('background: var(--yellow)')
    expect(button).toContain('min-height: 44px')
    expect(button).toContain('min-width: 44px')
    // The page under it moves its sticky tops below the bar.
    expect(rule(code, 'html.app-shell .app-offline-bar ~ .app.app-shell-on')).toContain('var(--shell-offline-h)')
    // The sheets stay over it.
    const sheet = Number(/z-index:\s*(\d+)/.exec(css('src/components/OverlaySheet.css'))?.[1])
    expect(sheet).toBeGreaterThan(59)
  })

  it('leaves its place to the notice of the app update, with the shell on and off', () => {
    const code = css('src/components/NativeUpdateNotice.css')
    const off = '.native-update-notice.is-downloading'
    for (const selector of [`html.app-shell ${off}`, off]) {
      expect(rule(code, `\n${selector}`), selector).toMatch(/top: calc\(.*var\(--connection-bar-h, 0px\)\)/)
    }
  })

  it('reads at 4.5:1 or more in both themes: the text on the strip, the button text on yellow', () => {
    const index = css('src/index.css')
    const token = (block: string, name: string) => new RegExp(`--${name}:\\s*(#[0-9a-f]{6})`).exec(block)?.[1] ?? ''
    const light = index.slice(index.indexOf(':root {'), index.indexOf('}', index.indexOf(':root {')))
    const darkAt = index.indexOf(":root[data-theme='dark'] {")
    const dark = index.slice(darkAt, index.indexOf('}', darkAt))
    const lum = (hex: string) => {
      const [r, g, b] = [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255)
        .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
      return 0.2126 * r + 0.7152 * g + 0.0722 * b
    }
    const ratio = (a: string, b: string) => {
      const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x)
      return (hi + 0.05) / (lo + 0.05)
    }
    for (const theme of [light, dark]) {
      expect(ratio(token(theme, 'ink'), token(theme, 'paper'))).toBeGreaterThanOrEqual(4.5)
      expect(ratio('#221c13', token(theme, 'yellow'))).toBeGreaterThanOrEqual(4.5)
    }
  })
})
