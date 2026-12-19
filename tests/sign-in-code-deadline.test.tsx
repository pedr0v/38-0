// @vitest-environment jsdom
//
// A confirmation of the e-mail code that gets no answer: the drawer stops waiting after a deadline and lets
// the player try again, without blaming the code. The request goes on, and a success that comes after the
// deadline still signs the player in. The real Supabase client runs on a fake fetch whose confirmations are
// held, so the deadline (shortened here) always comes first.
import './dom-setup'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { createClient } from '@supabase/supabase-js'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  getSupabase: vi.fn(),
  trackEvent: vi.fn(),
}))

vi.mock('../src/lib/supabase', () => ({ cloudEnabled: true, getSupabase: mocks.getSupabase }))
vi.mock('../src/cloud', () => ({ syncTrophyRoom: vi.fn(async () => ({ ok: true })), pushTrophyRoom: vi.fn(async () => {}) }))
vi.mock('../src/turnstile', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/turnstile')>(),
  turnstileSiteKey: '',
}))
vi.mock('../src/analytics', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/analytics')>(),
  trackEvent: mocks.trackEvent,
  trackPosthogEvent: vi.fn(),
}))
vi.mock('../src/signInFailure', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/signInFailure')>(),
  VERIFY_CODE_DEADLINE_MS: 300,
}))

import { AuthProvider } from '../src/auth'
import { AccountModal } from '../src/components/AccountModal'
import { setLang } from '../src/i18n'

const EMAIL = 'player@test.local'
const CODE = '123456'

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), {
  status, headers: { 'Content-Type': 'application/json', 'X-Supabase-Api-Version': '2024-01-01' },
})
const wrongCode = () => json(403, { code: 'otp_expired', message: 'Token has expired or is invalid' })
const signedIn = () => json(200, {
  access_token: 'access', refresh_token: 'refresh', token_type: 'bearer', expires_in: 3600,
  expires_at: Math.floor(Date.now() / 1000) + 3600,
  user: { id: '38000000-0000-4000-8000-0000000000aa', aud: 'authenticated', email: EMAIL, app_metadata: { provider: 'email' }, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' },
})

const LANGS = {
  pt: { email: 'seu@email.com', send: 'Enviar código', code: 'código', confirm: 'Confirmar', checking: 'Conferindo…' },
  en: { email: 'you@email.com', send: 'Send code', code: 'code', confirm: 'Confirm', checking: 'Checking…' },
  es: { email: 'tu@email.com', send: 'Enviar código', code: 'código', confirm: 'Confirmar', checking: 'Verificando…' },
} as const
type Lang = keyof typeof LANGS

const TIMED_OUT: Record<Lang, string> = {
  pt: 'Não deu para confirmar agora. Seu código pode estar certo. A conexão está demorando para responder. Tente de novo daqui a pouco.',
  en: 'Couldn\'t confirm it right now. Your code may be right. The connection is taking too long to answer. Try again in a moment.',
  es: 'No se pudo confirmar ahora. Tu código puede estar bien. La conexión está tardando en responder. Inténtalo de nuevo en un rato.',
}
const WRONG = /Invalid or expired code|Código inválido/

const events = (name: string) => mocks.trackEvent.mock.calls.filter(([event]) => event === name)

/** The code step, filled, with every confirmation held until it is answered. */
async function holdConfirmation(lang: Lang) {
  const held: ((response: Response) => void)[] = []
  const fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input instanceof Request ? input.url : input)
    if (url.includes('/auth/v1/verify')) return new Promise<Response>((resolve) => { held.push(resolve) })
    return json(200, {})
  })
  mocks.getSupabase.mockResolvedValue(createClient('https://project.test', 'anon', {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch },
  }))
  setLang(lang)
  const view = render(<AuthProvider><AccountModal open onClose={() => {}} /></AuthProvider>)
  fireEvent.change(await screen.findByPlaceholderText(LANGS[lang].email), { target: { value: EMAIL } })
  fireEvent.click(screen.getByRole('button', { name: LANGS[lang].send }))
  fireEvent.change(await screen.findByPlaceholderText(LANGS[lang].code), { target: { value: CODE } })
  return {
    view,
    confirm: () => fireEvent.click(screen.getByRole('button', { name: LANGS[lang].confirm })),
    confirmations: () => fetch.mock.calls.filter(([url]) => String(url).includes('/auth/v1/verify')).length,
    answer: async (response: () => Response) => {
      await act(async () => { for (const resolve of held.splice(0)) resolve(response()) })
    },
    /** Answers the n-th confirmation only (1 is the first), leaving the others held. */
    answerAttempt: async (n: number, response: () => Response) => {
      await act(async () => { held[n - 1](response()) })
    },
  }
}

beforeEach(() => {
  localStorage.clear()
  vi.clearAllMocks()
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('a confirmation without an answer', () => {
  it('stops waiting after the deadline, says the connection is slow and lets the player try again', async () => {
    for (const lang of Object.keys(LANGS) as Lang[]) {
      mocks.trackEvent.mockClear()
      const { view, confirm, confirmations } = await holdConfirmation(lang)
      confirm()
      await screen.findByRole('button', { name: LANGS[lang].checking })
      await screen.findByText(TIMED_OUT[lang], undefined, { timeout: 4000 })
      expect(document.body.textContent).not.toMatch(WRONG)
      expect(events('auth_failed')).toEqual([
        ['auth_failed', { surface: 'account_modal', method: 'email_code', stage: 'verify_code', reason: 'timeout' }],
      ])
      const button = screen.getByRole('button', { name: LANGS[lang].confirm }) as HTMLButtonElement
      expect(button.disabled).toBe(false)
      confirm()
      await waitFor(() => expect(confirmations()).toBe(2))
      // The retry gets a deadline of its own; let it pass before the next language starts.
      await waitFor(() => expect(events('auth_failed')).toHaveLength(2), { timeout: 4000 })
      view.unmount()
    }
  })

  it('still signs in on a success that comes after the deadline, with no error on the screen', async () => {
    const { confirm, answer } = await holdConfirmation('en')
    confirm()
    await screen.findByText(TIMED_OUT.en, undefined, { timeout: 4000 })
    await answer(signedIn)
    await waitFor(() => expect(events('auth_completed')).toHaveLength(1))
    expect(events('auth_completed')[0][1]).toEqual({ surface: 'account_modal', method: 'email_code' })
    await waitFor(() => expect(screen.queryByText(TIMED_OUT.en)).toBeNull())
    expect(document.body.textContent).not.toMatch(WRONG)
    expect(events('auth_failed')).toHaveLength(1)
  })

  it('keeps the note of the deadline when a refusal comes after it', async () => {
    const { confirm, answer } = await holdConfirmation('en')
    confirm()
    await screen.findByText(TIMED_OUT.en, undefined, { timeout: 4000 })
    await answer(wrongCode)
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)) })
    expect(screen.getByText(TIMED_OUT.en)).toBeTruthy()
    expect(document.body.textContent).not.toMatch(WRONG)
    expect(events('auth_failed')).toHaveLength(1)
    expect(events('auth_completed')).toHaveLength(0)
  })

  describe('a success of the first attempt that comes while the player retries', () => {
    /** Times the first confirmation out, confirms again, and lets the first one succeed while the retry waits. */
    async function lateSuccessDuringRetry() {
      const attempt = await holdConfirmation('en')
      attempt.confirm()
      await screen.findByText(TIMED_OUT.en, undefined, { timeout: 4000 })
      attempt.confirm()
      await waitFor(() => expect(attempt.confirmations()).toBe(2))
      await attempt.answerAttempt(1, signedIn)
      await waitFor(() => expect(events('auth_completed')).toHaveLength(1))
      await waitFor(() => expect(screen.queryByPlaceholderText(LANGS.en.code)).toBeNull())
      return attempt
    }

    const signedInWithoutNote = () => {
      expect(screen.queryByPlaceholderText(LANGS.en.code)).toBeNull()
      expect(screen.queryByText(TIMED_OUT.en)).toBeNull()
      expect(document.body.textContent).not.toMatch(WRONG)
      // Only the first deadline, which came before the success.
      expect(events('auth_failed').map(([, props]) => props.reason)).toEqual(['timeout'])
      expect(events('auth_completed')).toHaveLength(1)
    }

    it('drops the retry when it reaches its own deadline', async () => {
      await lateSuccessDuringRetry()
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 500)) })
      signedInWithoutNote()
    })

    it('drops the retry when it is answered with the spent code', async () => {
      const { answerAttempt } = await lateSuccessDuringRetry()
      await answerAttempt(2, wrongCode)
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 500)) })
      signedInWithoutNote()
    })
  })

  it('counts one sign-in when the retry succeeds first and the first attempt succeeds after it', async () => {
    const { confirm, confirmations, answerAttempt } = await holdConfirmation('en')
    confirm()
    await screen.findByText(TIMED_OUT.en, undefined, { timeout: 4000 })
    confirm()
    await waitFor(() => expect(confirmations()).toBe(2))
    await answerAttempt(2, signedIn)
    await waitFor(() => expect(events('auth_completed')).toHaveLength(1))
    await answerAttempt(1, signedIn)
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)) })
    expect(events('auth_completed')).toHaveLength(1)
    expect(events('auth_failed')).toHaveLength(1)
  })
})
