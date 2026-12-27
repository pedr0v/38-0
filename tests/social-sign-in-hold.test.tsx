// @vitest-environment jsdom
//
// On the website Google and Apple take the page, but the browser shows it for a while after the
// sign-in starts. A second start in that time stores another code verifier, and the answer to the
// first one is refused (`bad_code_verifier`).
import './dom-setup'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AuthCtx, type AuthValue } from '../src/authContext'
import { AccountModal } from '../src/components/AccountModal'
import { setLang } from '../src/i18n'

const mocks = vi.hoisted(() => ({ native: false, trackPosthogEvent: vi.fn() }))

vi.mock('../src/native', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/native')>(),
  isNativeExperience: () => mocks.native,
}))
vi.mock('../src/turnstile', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/turnstile')>(),
  turnstileSiteKey: undefined,
}))
vi.mock('../src/analytics', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/analytics')>(),
  trackEvent: vi.fn(),
  trackPosthogEvent: mocks.trackPosthogEvent,
}))

type SignIn = AuthValue['signInWithGoogle']

const started = () => vi.fn<SignIn>(async () => ({ ok: true }))

function visitor(google: SignIn, apple: SignIn): AuthValue {
  return {
    ready: true, paidResolved: true, membershipReady: true, session: null, userId: null, email: null,
    isRegistered: false, paid: false, renewsAt: null, paidUntil: null, patron: false, patronUntil: null,
    lifetimeMember: false, lifetimePatron: false, provider: null, subscriptionActive: false,
    subscriptionCanceled: false, discordId: null, displayName: null, displayNameChangedAt: null,
    favoriteClub: null, favoriteClubPrompted: true, cloudEnabled: true,
    wakeAuth: () => {},
    signInWithEmail: async () => ({ ok: true }),
    verifyEmailCode: async () => ({ ok: true }),
    signInWithGoogle: google,
    signInWithApple: apple,
    signOut: async () => {},
    deleteAccount: async () => ({ ok: false }),
    refreshProfile: async () => false,
    updateDisplayName: async () => ({ ok: false }),
    setFavoriteClub: async () => ({ ok: false }),
  }
}

const openDrawer = (google: SignIn, apple: SignIn = started()) => render(
  <AuthCtx.Provider value={visitor(google, apple)}>
    <AccountModal open onClose={() => {}} />
  </AuthCtx.Provider>,
)
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name })
const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(0) })
const tap = async (name: string) => {
  fireEvent.click(button(name))
  await settle()
}
const showPage = (persisted: boolean) => act(() => {
  window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted }))
})
const setVisibility = (state: DocumentVisibilityState) => act(() => {
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(state)
  document.dispatchEvent(new Event('visibilitychange'))
})

beforeEach(() => {
  vi.useFakeTimers()
  setLang('pt')
  mocks.native = false
  mocks.trackPosthogEvent.mockClear()
})

afterEach(() => {
  // A page load starts with no sign-in under way.
  vi.runOnlyPendingTimers()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('two taps on the sign-in buttons of the website', () => {
  it.each(['Google', 'Apple'])('start %s once while the page has not left yet', async (label) => {
    const signIn = started()
    if (label === 'Google') openDrawer(signIn)
    else openDrawer(started(), signIn)

    await tap(`Entrar com ${label}`)
    const held = button('Entrando…')
    expect(held.disabled).toBe(true)
    fireEvent.click(held)
    await settle()
    expect(signIn).toHaveBeenCalledOnce()
  })

  it('start one sign-in when the second tap lands before the next render, on either button', async () => {
    const google = started()
    const apple = started()
    openDrawer(google, apple)
    const [first, second] = [button('Entrar com Google'), button('Entrar com Apple')]
    act(() => {
      first.click()
      first.click()
      second.click()
    })
    await settle()
    expect(google).toHaveBeenCalledOnce()
    expect(apple).not.toHaveBeenCalled()
    expect(mocks.trackPosthogEvent).toHaveBeenCalledOnce()
  })

  it('start one sign-in when the drawer is closed and opened again in between', async () => {
    const google = started()
    const first = openDrawer(google)
    await tap('Entrar com Google')
    first.unmount()

    openDrawer(google)
    expect(button('Entrando…').disabled).toBe(true)
    expect(button('Entrar com Apple').disabled).toBe(true)
  })
})

describe('a sign-in that did not finish gives the buttons back', () => {
  const expectRetry = async (google: ReturnType<typeof started>) => {
    expect(button('Entrar com Google').disabled).toBe(false)
    expect(button('Entrar com Apple').disabled).toBe(false)
    await tap('Entrar com Google')
    expect(google).toHaveBeenCalledTimes(2)
  }

  it('when Back shows the page the browser kept', async () => {
    const google = started()
    openDrawer(google)
    await tap('Entrar com Google')
    // The first `pageshow` of a page that is still loading is not a return.
    showPage(false)
    expect(button('Entrando…').disabled).toBe(true)
    showPage(true)
    await expectRetry(google)
  })

  it('when the provider opened in its own app and the player comes back to the page', async () => {
    const google = started()
    openDrawer(google)
    await tap('Entrar com Google')
    setVisibility('hidden')
    expect(button('Entrando…').disabled).toBe(true)
    setVisibility('visible')
    await expectRetry(google)
  })

  it('when the page never leaves', async () => {
    const google = started()
    openDrawer(google)
    await tap('Entrar com Google')
    await act(async () => { await vi.advanceTimersByTimeAsync(14_000) })
    expect(button('Entrando…').disabled).toBe(true)
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000) })
    await expectRetry(google)
  })

  it('and the deadline of a start that ended does not cut the next one short', async () => {
    const google = started()
    openDrawer(google)
    await tap('Entrar com Google')
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000) })
    showPage(true)
    await tap('Entrar com Google')
    await act(async () => { await vi.advanceTimersByTimeAsync(14_000) })
    expect(button('Entrando…').disabled).toBe(true)
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000) })
    expect(button('Entrar com Google').disabled).toBe(false)
  })

  it('but not while the start itself is still running', async () => {
    let finish: (result: { ok: boolean }) => void = () => {}
    const google = vi.fn<SignIn>(() => new Promise((resolve) => { finish = resolve }))
    openDrawer(google)
    await tap('Entrar com Google')
    setVisibility('hidden')
    setVisibility('visible')
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
    expect(button('Entrando…').disabled).toBe(true)
    finish({ ok: true })
    await settle()
    expect(button('Entrando…').disabled).toBe(true)
  })

  it.each([
    ['is refused', async () => ({ ok: false, error: 'popup-blocked' })],
    ['throws', async () => { throw new Error('popup-blocked') }],
  ] as [string, SignIn][])('and says why when the start %s', async (_, fail) => {
    const google = started().mockImplementationOnce(fail)
    openDrawer(google)
    await tap('Entrar com Google')
    expect(screen.getByRole('status').textContent).toContain('Não consegui entrar com o Google.')
    await expectRetry(google)
  })
})

it('does not hold the account of a player who signed in from another tab meanwhile', async () => {
  const google = started()
  const visiting = visitor(google, started())
  const drawer = (auth: AuthValue) => (
    <AuthCtx.Provider value={auth}><AccountModal open onClose={() => {}} /></AuthCtx.Provider>
  )
  const view = render(drawer(visiting))
  await tap('Entrar com Google')
  expect(button('Entrando…').disabled).toBe(true)
  view.rerender(drawer({
    ...visiting, isRegistered: true, userId: 'player', email: 'player@test.local', provider: 'google',
    session: { user: { id: 'player', email: 'player@test.local' } } as AuthValue['session'],
  }))
  await settle()
  expect(button('Sair').disabled).toBe(false)
})

it('gives the buttons back at once in the app, where the sign-in opens in a browser over it', async () => {
  mocks.native = true
  const google = started()
  openDrawer(google)
  await tap('Entrar com Google')
  expect(button('Entrar com Google').disabled).toBe(false)
  await tap('Entrar com Google')
  expect(google).toHaveBeenCalledTimes(2)
})
