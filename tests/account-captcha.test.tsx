// @vitest-environment jsdom
//
// Supabase Auth rejects every email-code request without a Cloudflare Turnstile token. The website
// renders the widget. The native app frames the bridge page (public/captcha-bridge.html) and reads
// its postMessage events. These tests pin the send guard on both paths: no request leaves without a
// token, and one token goes out once.
import './dom-setup'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AuthCtx, type AuthValue } from '../src/authContext'
import { CAPTCHA_BRIDGE_SOURCE, captchaBridgeUrl } from '../src/turnstile'

const mocks = vi.hoisted(() => ({
  native: false,
  siteKey: '1x00000000000000000000AA',
  loadTurnstile: vi.fn(async () => true),
  trackEvent: vi.fn(),
  trackPosthogEvent: vi.fn(),
}))

vi.mock('../src/native', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/native')>(),
  isNativeExperience: () => mocks.native,
}))
vi.mock('../src/turnstile', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/turnstile')>(),
  turnstileSiteKey: mocks.siteKey,
  loadTurnstile: mocks.loadTurnstile,
}))
vi.mock('../src/analytics', () => ({
  trackEvent: mocks.trackEvent,
  trackPosthogEvent: mocks.trackPosthogEvent,
  trackMembershipPurchasedOnce: vi.fn(),
}))
vi.mock('../src/billing', () => ({
  PIX_INSTABILITY_NOTICE: false,
  startCheckout: vi.fn(async () => ({ ok: true })),
  manageSubscription: vi.fn(async () => ({ ok: true })),
  reactivateSubscription: vi.fn(async () => ({ ok: true })),
  billingConfigured: () => true,
  // Brazilian card billing with no campaign open: the member calls print the plan price.
  isBrazilBillingHost: () => true,
  asaasCardOffersAvailable: () => true,
  stripeCardOffersAvailable: () => false,
  fetchMembershipPromoStatus: vi.fn(async () => []),
  priceLabel: (cycle: string) => cycle === 'annual' ? 'R$90/ano' : 'R$10/mês',
  pixAvailable: () => false,
  pixPriceLabel: () => 'R$12',
  wooviPixAvailable: () => false,
  pixRecurringAvailable: () => false,
  pixRecurringPriceLabel: () => 'R$10/mês',
  checkoutIntentLabel: (intent: { method: string; cycle: string }) => `${intent.method}:${intent.cycle}`,
  annualBillingAvailable: () => true,
  checkoutPlanFor: (_cycle: string, method: string) => method,
  syncPendingAsaasCheckout: vi.fn(async () => ({ ok: true, paid: false })),
  hasPendingAsaasCheckoutRecovery: () => false,
  clearPendingAsaasCheckoutRecovery: vi.fn(),
}))
vi.mock('../src/nativeBilling', () => ({
  nativeBillingConfigured: () => false,
  nativePatronBillingConfigured: () => false,
  nativePriceLabel: vi.fn(async () => null),
  restoreNativePurchases: vi.fn(async () => ({ ok: true })),
  startNativeCheckout: vi.fn(async () => ({ ok: true })),
  syncNativePurchases: vi.fn(async () => ({ ok: true })),
}))
vi.mock('../src/nativeFeedback', () => ({
  ImpactStyle: { Light: 'Light', Medium: 'Medium' },
  NotificationType: { Success: 'Success', Warning: 'Warning', Error: 'Error' },
  nativeImpact: vi.fn(),
  nativeNotify: vi.fn(),
}))
vi.mock('../src/discord', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/discord')>(),
  startDiscordLink: vi.fn(async () => ({ ok: true })),
}))

import { AccountModal } from '../src/components/AccountModal'
import { setLang } from '../src/i18n'

type SignInResult = Awaited<ReturnType<AuthValue['signInWithEmail']>>
type WidgetOptions = { callback: (token: string) => void; 'expired-callback'?: () => void }

const FRIENDLY_CAPTCHA_ERROR = 'A verificação anti-robô expirou. Confirme de novo e toque em Enviar código.'
const TIMEOUT_NOTICE = /A verificação anti-robô não carregou/

function authValue(overrides: Partial<AuthValue> = {}): AuthValue {
  return {
    ready: true,
    paidResolved: true,
    session: null,
    userId: null,
    email: null,
    isRegistered: false,
    paid: false,
    renewsAt: null,
    paidUntil: null,
    patron: false,
    patronUntil: null,
    lifetimeMember: false,
    lifetimePatron: false,
    provider: null,
    subscriptionActive: false,
    subscriptionCanceled: false,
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
    ...overrides,
  }
}

function renderModal(signInWithEmail: AuthValue['signInWithEmail']) {
  return render(
    <AuthCtx.Provider value={authValue({ signInWithEmail })}>
      <AccountModal open onClose={() => {}} />
    </AuthCtx.Provider>,
  )
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

const emailInput = () => screen.getByPlaceholderText('seu@email.com')
const sendButton = () => screen.getByRole('button', { name: /Enviar código|Enviando/ }) as HTMLButtonElement
const bridgeFrame = () => screen.getByTitle('Verificação anti-robô') as HTMLIFrameElement
const pressEnter = () => fireEvent.keyDown(emailInput(), { key: 'Enter' })

function bridgeMessage(data: Record<string, unknown>, { origin = 'https://38zero.com.br', source }: { origin?: string; source?: unknown } = {}) {
  const event = new MessageEvent('message', { data: { source: CAPTCHA_BRIDGE_SOURCE, ...data }, origin })
  Object.defineProperty(event, 'source', { value: source === undefined ? bridgeFrame().contentWindow : source })
  act(() => { window.dispatchEvent(event) })
}

beforeEach(() => {
  setLang('pt')
  mocks.native = false
  mocks.trackEvent.mockClear()
  mocks.loadTurnstile.mockClear()
  document.documentElement.dataset.theme = 'light'
})

afterEach(() => {
  vi.useRealTimers()
  delete window.turnstile
})

describe('account modal captcha bridge (native app)', () => {
  beforeEach(() => { mocks.native = true })

  it('frames the bridge page instead of loading the Turnstile script', () => {
    document.documentElement.dataset.theme = 'dark'
    renderModal(vi.fn(async () => ({ ok: true })))
    const frame = bridgeFrame()

    expect(frame.className).toBe('account-captcha account-captcha-bridge')
    expect(frame.dataset.state).toBe('loading')
    expect(frame.getAttribute('src')).toBe(captchaBridgeUrl({
      sitekey: '1x00000000000000000000AA',
      theme: 'dark',
      parent: window.location.origin,
    }))
    // The drawer renders in a portal on document.body.
    expect(document.querySelector('div.account-captcha')).toBeNull()
    expect(mocks.loadTurnstile).not.toHaveBeenCalled()

    bridgeMessage({ type: 'ready' }, { origin: 'https://evil.example' })
    expect(frame.dataset.state).toBe('loading')
    bridgeMessage({ type: 'ready' })
    expect(frame.dataset.state).toBe('ready')
  })

  it('enables Send code only after a token from the bridge window and origin', async () => {
    const signInWithEmail = vi.fn(async (): Promise<SignInResult> => ({ ok: true }))
    renderModal(signInWithEmail)
    fireEvent.change(emailInput(), { target: { value: 'player@test.local' } })
    bridgeMessage({ type: 'ready' })
    expect(sendButton().disabled).toBe(true)

    bridgeMessage({ type: 'token', token: 'evil-origin' }, { origin: 'https://evil.example' })
    bridgeMessage({ type: 'token', token: 'evil-window' }, { source: window })
    bridgeMessage({ type: 'token', token: 'evil-frame' }, { source: document.createElement('iframe') })
    bridgeMessage({ type: 'token' })
    expect(sendButton().disabled).toBe(true)
    pressEnter()
    expect(signInWithEmail).not.toHaveBeenCalled()
    expect(mocks.trackEvent).toHaveBeenCalledWith('auth_code_failed', { surface: 'account_modal', stage: 'captcha_missing', reason: 'captcha' })

    bridgeMessage({ type: 'token', token: 'tok-1' })
    expect(sendButton().disabled).toBe(false)
    bridgeMessage({ type: 'expired' })
    expect(sendButton().disabled).toBe(true)
    bridgeMessage({ type: 'token', token: 'tok-2' })
    fireEvent.click(sendButton())

    await screen.findByText(/Mandamos um código/)
    expect(signInWithEmail).toHaveBeenCalledTimes(1)
    expect(signInWithEmail).toHaveBeenCalledWith('player@test.local', 'tok-2')
  })

  it('asks the bridge for a new token after each request and clears the used one', async () => {
    const signInWithEmail = vi.fn(async (): Promise<SignInResult> => ({ ok: false, error: 'Email rate limit exceeded', reason: 'rate_limit' }))
    renderModal(signInWithEmail)
    fireEvent.change(emailInput(), { target: { value: 'player@test.local' } })
    bridgeMessage({ type: 'ready' })
    bridgeMessage({ type: 'token', token: 'tok-1' })
    const postMessage = vi.spyOn(bridgeFrame().contentWindow!, 'postMessage')

    fireEvent.click(sendButton())

    await screen.findByText('Muitos pedidos de código seguidos. Espere um pouco e peça de novo.')
    expect(postMessage).toHaveBeenCalledWith({ source: CAPTCHA_BRIDGE_SOURCE, type: 'reset' }, 'https://38zero.com.br')
    expect(sendButton().disabled).toBe(true)
    pressEnter()
    expect(signInWithEmail).toHaveBeenCalledTimes(1)

    bridgeMessage({ type: 'token', token: 'tok-2' })
    expect(sendButton().disabled).toBe(false)
  })

  it('a code request refused while the server is down says so in the language of the player, without the fetch text', async () => {
    const cases = [
      { lang: 'pt', email: 'seu@email.com', send: 'Enviar código', text: 'Não consegui enviar o código. O servidor está indisponível no momento. Tente de novo daqui a pouco.' },
      { lang: 'en', email: 'you@email.com', send: 'Send code', text: 'Couldn\'t send the code. The server is unavailable right now. Try again in a moment.' },
      { lang: 'es', email: 'tu@email.com', send: 'Enviar código', text: 'No pude enviar el código. El servidor no está disponible en este momento. Inténtalo de nuevo en un rato.' },
    ] as const
    for (const { lang, email, send, text } of cases) {
      setLang(lang)
      // The message the Auth client keeps of the error backendFetch throws while the backend is down.
      const view = renderModal(vi.fn(async (): Promise<SignInResult> => ({ ok: false, error: 'Failed to fetch: backend unavailable', reason: 'unavailable' })))
      fireEvent.change(screen.getByPlaceholderText(email), { target: { value: 'player@test.local' } })
      const source = document.querySelector('iframe')!.contentWindow
      bridgeMessage({ type: 'ready' }, { source })
      bridgeMessage({ type: 'token', token: 'tok-1' }, { source })
      fireEvent.click(screen.getByRole('button', { name: send }))
      await screen.findByText(text)
      expect(document.body.textContent).not.toContain('Failed to fetch')
      view.unmount()
    }
  })

  it('shows a retry notice when the bridge sends no ready message in 12 seconds', () => {
    vi.useFakeTimers()
    renderModal(vi.fn(async () => ({ ok: true })))
    const frame = bridgeFrame()

    act(() => { vi.advanceTimersByTime(11_999) })
    expect(screen.queryByText(TIMEOUT_NOTICE)).toBeNull()
    act(() => { vi.advanceTimersByTime(1) })

    expect(screen.getByText(TIMEOUT_NOTICE)).toBeTruthy()
    expect(frame.hidden).toBe(true)
    expect(mocks.trackEvent).toHaveBeenCalledWith('auth_code_failed', { surface: 'account_modal', stage: 'captcha_bridge_timeout', reason: 'captcha' })
    expect((screen.getByRole('button', { name: 'Entrar com Apple' }) as HTMLButtonElement).disabled).toBe(false)
    expect((screen.getByRole('button', { name: 'Entrar com Google' }) as HTMLButtonElement).disabled).toBe(false)

    fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))
    const reloaded = bridgeFrame()
    expect(reloaded).not.toBe(frame)
    expect(reloaded.hidden).toBe(false)
    expect(screen.queryByText(TIMEOUT_NOTICE)).toBeNull()

    bridgeMessage({ type: 'ready' })
    act(() => { vi.advanceTimersByTime(30_000) })
    expect(screen.queryByText(TIMEOUT_NOTICE)).toBeNull()
    expect(mocks.trackEvent.mock.calls.filter(([, params]) => params?.stage === 'captcha_bridge_timeout')).toHaveLength(1)
  })
})

describe('account modal captcha widget (website)', () => {
  let widget: WidgetOptions | null = null

  beforeEach(() => {
    widget = null
    window.turnstile = {
      render: vi.fn((_element: HTMLElement, options: WidgetOptions) => {
        widget = options
        return 'widget-1'
      }),
      reset: vi.fn(),
      remove: vi.fn(),
    }
  })

  async function renderWebModal(signInWithEmail: AuthValue['signInWithEmail']) {
    const view = renderModal(signInWithEmail)
    await waitFor(() => expect(widget).not.toBeNull())
    fireEvent.change(emailInput(), { target: { value: 'player@test.local' } })
    return view
  }

  it('does not send a code on Enter without a token', async () => {
    const signInWithEmail = vi.fn(async (): Promise<SignInResult> => ({ ok: true }))
    await renderWebModal(signInWithEmail)
    expect(screen.queryByTitle('Verificação anti-robô')).toBeNull()

    pressEnter()

    expect(signInWithEmail).not.toHaveBeenCalled()
    expect(sendButton().disabled).toBe(true)
    expect(mocks.trackEvent).toHaveBeenCalledWith('auth_code_failed', { surface: 'account_modal', stage: 'captcha_missing', reason: 'captcha' })
    expect(mocks.trackEvent).not.toHaveBeenCalledWith('auth_code_requested', expect.anything())
  })

  it('sends one request when Enter is pressed again while the first one runs', async () => {
    const pending = deferred<SignInResult>()
    const signInWithEmail = vi.fn(() => pending.promise)
    await renderWebModal(signInWithEmail)
    act(() => widget?.callback('tok-1'))

    pressEnter()
    pressEnter()
    fireEvent.click(sendButton())

    expect(signInWithEmail).toHaveBeenCalledTimes(1)
    expect(signInWithEmail).toHaveBeenCalledWith('player@test.local', 'tok-1')
    await act(async () => pending.resolve({ ok: true }))
    await screen.findByText(/Mandamos um código/)
  })

  it('shows a clear message when Supabase rejects the captcha token', async () => {
    const signInWithEmail = vi.fn(async (): Promise<SignInResult> => ({
      ok: false,
      error: 'captcha protection: request disallowed (timeout-or-duplicate)',
      reason: 'captcha',
    }))
    await renderWebModal(signInWithEmail)
    act(() => widget?.callback('tok-1'))

    pressEnter()

    await screen.findByText(FRIENDLY_CAPTCHA_ERROR)
    expect(screen.queryByText(/captcha protection/)).toBeNull()
    expect(window.turnstile?.reset).toHaveBeenCalledWith('widget-1')
    expect(sendButton().disabled).toBe(true)
    expect(mocks.trackEvent).toHaveBeenCalledWith('auth_code_failed', { surface: 'account_modal', stage: 'request_code', reason: 'captcha' })

    act(() => widget?.callback('tok-2'))
    expect(sendButton().disabled).toBe(false)
  })

  it('asks for the check again after a sign-out with the drawer open', async () => {
    const drawer = (auth: Partial<AuthValue>) => (
      <AuthCtx.Provider value={authValue(auth)}>
        <AccountModal open onClose={() => {}} />
      </AuthCtx.Provider>
    )
    const { rerender } = render(drawer({ userId: 'player-1', email: 'player@test.local', isRegistered: true }))
    await act(async () => {})
    expect(window.turnstile?.render).not.toHaveBeenCalled()

    rerender(drawer({}))
    await waitFor(() => expect(widget).not.toBeNull())
    fireEvent.change(emailInput(), { target: { value: 'player@test.local' } })
    act(() => widget?.callback('tok-1'))
    expect(sendButton().disabled).toBe(false)
  })
})
