// @vitest-environment jsdom
//
// The sign-in by e-mail code, from the HTTP answer to the text in the drawer: the real Supabase client
// runs on a fake fetch, so the codes and the error names are the ones auth-js builds. Each cause has
// its own text in the three languages and its own `reason` in the event, and nothing else leaves.
// Also the start with Google or Apple when the file of the client never loads.
import './dom-setup'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { createClient } from '@supabase/supabase-js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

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

import { AuthProvider } from '../src/auth'
import { AccountModal } from '../src/components/AccountModal'
import { setLang } from '../src/i18n'
import { reviewSignInFailure, signInFailure, thrownSignInFailure } from '../src/signInFailure'
import { releaseSocialSignIn } from '../src/socialSignInHold'

type Answer = () => Response | Promise<Response>

const EMAIL = 'player@test.local'
const CODE = '123456'
const RAW = 'raw text of the server'

const json = (status: number, body: unknown): Answer => () => new Response(JSON.stringify(body), {
  status, headers: { 'Content-Type': 'application/json', 'X-Supabase-Api-Version': '2024-01-01' },
})
const refused = (status: number, code: string) => json(status, { code, message: RAW })
const offline: Answer = () => { throw new TypeError('Failed to fetch') }
const backendDown: Answer = () => { throw new TypeError('Failed to fetch: backend unavailable') }
const gatewayPage = (status: number): Answer => () => new Response('<html>bad gateway</html>', { status })

/** The app's client on a fetch that gives `answers` by path; any other call succeeds with an empty body. */
function serve(answers: Record<string, Answer>) {
  const fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input instanceof Request ? input.url : input)
    const path = Object.keys(answers).find((key) => url.includes(key))
    return path ? answers[path]() : json(200, {})()
  })
  const client = createClient('https://project.test', 'anon', {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch },
  })
  mocks.getSupabase.mockResolvedValue(client)
  return fetch
}

const LANGS = {
  pt: { email: 'seu@email.com', send: 'Enviar código', code: 'código', confirm: 'Confirmar' },
  en: { email: 'you@email.com', send: 'Send code', code: 'code', confirm: 'Confirm' },
  es: { email: 'tu@email.com', send: 'Enviar código', code: 'código', confirm: 'Confirmar' },
} as const
type Lang = keyof typeof LANGS

async function askForCode(lang: Lang, email = EMAIL) {
  setLang(lang)
  const view = render(<AuthProvider><AccountModal open onClose={() => {}} /></AuthProvider>)
  fireEvent.change(await screen.findByPlaceholderText(LANGS[lang].email), { target: { value: email } })
  fireEvent.click(screen.getByRole('button', { name: LANGS[lang].send }))
  return view
}

async function confirmCode(lang: Lang, email = EMAIL, code = CODE) {
  const view = await askForCode(lang, email)
  fireEvent.change(await screen.findByPlaceholderText(LANGS[lang].code), { target: { value: code } })
  fireEvent.click(screen.getByRole('button', { name: LANGS[lang].confirm }))
  return view
}

const CLIENT_NEVER_LOADS = [
  ['Chrome', 'Failed to fetch dynamically imported module: https://38zero.test/assets/supabase-js.js'],
  ['Firefox', 'error loading dynamically imported module: https://38zero.test/assets/supabase-js.js'],
  ['Safari', 'Importing a module script failed.'],
  ['Firefox, from another release', "The requested module 'https://38zero.test/assets/supabase-js.js' doesn't provide an export named: 'createClient'"],
]

const events = (name: string) => mocks.trackEvent.mock.calls.filter(([event]) => event === name)

beforeEach(() => {
  localStorage.clear()
  vi.clearAllMocks()
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

const UNREACHED = {
  pt: 'Não deu para confirmar agora. Seu código pode estar certo. A conexão ou o servidor falhou. Tente de novo daqui a pouco.',
  en: 'Couldn\'t confirm it right now. Your code may be right. The connection or the server failed. Try again in a moment.',
  es: 'No se pudo confirmar ahora. Tu código puede estar bien. Falló la conexión o el servidor. Inténtalo de nuevo en un rato.',
}
const LIMITED = {
  pt: 'Muitas tentativas seguidas. Espere um pouco antes de tentar de novo.',
  en: 'Too many attempts in a row. Wait a bit before you try again.',
  es: 'Demasiados intentos seguidos. Espera un poco antes de intentar otra vez.',
}
const OTHER = {
  pt: 'Não consegui confirmar o código. Tente de novo ou peça outro.',
  en: 'Couldn\'t confirm the code. Try again or ask for a new one.',
  es: 'No pude confirmar el código. Inténtalo de nuevo o pide otro.',
}

describe('confirming the code', () => {
  it.each<[string, Answer, string, Record<Lang, string>]>([
    ['a wrong or expired code', refused(403, 'otp_expired'), 'wrong_code', {
      pt: 'Código inválido ou expirado. Tenta de novo.',
      en: 'Invalid or expired code. Try again.',
      es: 'Código inválido o vencido. Intenta otra vez.',
    }],
    ['the attempt limit', refused(429, 'over_request_rate_limit'), 'rate_limit', LIMITED],
    ['no network', offline, 'unavailable', UNREACHED],
    ['a server error', gatewayPage(502), 'unavailable', UNREACHED],
    ['a paused project, whose page is not JSON', gatewayPage(540), 'unavailable', UNREACHED],
    ['a backend known to be down', backendDown, 'unavailable', {
      pt: 'Não deu para confirmar agora. Seu código pode estar certo. O servidor está indisponível no momento. Tente de novo daqui a pouco.',
      en: 'Couldn\'t confirm it right now. Your code may be right. The server is unavailable right now. Try again in a moment.',
      es: 'No se pudo confirmar ahora. Tu código puede estar bien. El servidor no está disponible en este momento. Inténtalo de nuevo en un rato.',
    }],
    ['a refusal of another kind', refused(403, 'user_banned'), 'other', OTHER],
  ])('%s has its own text and reason', async (_name, answer, reason, texts) => {
    for (const lang of Object.keys(LANGS) as Lang[]) {
      mocks.trackEvent.mockClear()
      serve({ '/auth/v1/verify': answer })
      const view = await confirmCode(lang)
      await screen.findByText(texts[lang])
      // The whole payload: no e-mail, no code, no text of the error.
      expect(events('auth_failed')).toEqual([
        ['auth_failed', { surface: 'account_modal', method: 'email_code', stage: 'verify_code', reason }],
      ])
      expect(document.body.textContent).not.toContain(RAW)
      expect(document.body.textContent).not.toContain('Failed to fetch')
      view.unmount()
    }
  })
})

describe('Enter in the code field', () => {
  const WRONG = 'Invalid or expired code. Try again.'

  /** The code step, filled, with every confirmation held until `answer` is called. */
  async function holdConfirmation() {
    const held: ((response: Response) => void)[] = []
    const fetch = serve({ '/auth/v1/verify': () => new Promise<Response>((resolve) => { held.push(resolve) }) })
    await askForCode('en')
    const field = await screen.findByPlaceholderText(LANGS.en.code)
    fireEvent.change(field, { target: { value: CODE } })
    return {
      field,
      confirmations: () => fetch.mock.calls.filter(([url]) => String(url).includes('/auth/v1/verify')).length,
      answer: async () => {
        await act(async () => {
          for (const resolve of held.splice(0)) resolve(await refused(403, 'otp_expired')())
        })
      },
    }
  }

  it.each<[string, (field: HTMLElement) => void]>([
    ['while the first is in flight', (field) => {
      fireEvent.keyDown(field, { key: 'Enter' })
      fireEvent.keyDown(field, { key: 'Enter' })
    }],
    ['before the drawer renders again', (field) => {
      act(() => {
        fireEvent.keyDown(field, { key: 'Enter' })
        fireEvent.keyDown(field, { key: 'Enter' })
      })
    }],
  ])('pressed twice %s confirms once', async (_name, pressTwice) => {
    const { field, confirmations, answer } = await holdConfirmation()
    pressTwice(field)
    await screen.findByRole('button', { name: 'Checking…' })
    await waitFor(() => expect(confirmations()).toBeGreaterThan(0))
    await answer()
    await screen.findByText(WRONG)
    expect(confirmations()).toBe(1)
    expect(events('auth_failed')).toHaveLength(1)
  })

  it('confirms again after a wrong code', async () => {
    const { field, confirmations, answer } = await holdConfirmation()
    for (const attempt of [1, 2]) {
      fireEvent.keyDown(field, { key: 'Enter' })
      await waitFor(() => expect(confirmations()).toBe(attempt))
      await answer()
      await screen.findByText(WRONG)
      expect(events('auth_failed')).toHaveLength(attempt)
    }
  })
})

describe('asking for the code', () => {
  it.each<[string, Answer, string, Record<Lang, string>]>([
    ['the send limit', refused(429, 'over_email_send_rate_limit'), 'rate_limit', {
      pt: 'Muitos pedidos de código seguidos. Espere um pouco e peça de novo.',
      en: 'Too many code requests in a row. Wait a bit and ask again.',
      es: 'Demasiados pedidos de código seguidos. Espera un poco y pídelo de nuevo.',
    }],
    ['no network', offline, 'unavailable', {
      pt: 'Não consegui enviar o código. A conexão ou o servidor falhou. Tente de novo daqui a pouco.',
      en: 'Couldn\'t send the code. The connection or the server failed. Try again in a moment.',
      es: 'No pude enviar el código. Falló la conexión o el servidor. Inténtalo de nuevo en un rato.',
    }],
    ['a refused captcha', refused(400, 'captcha_failed'), 'captcha', {
      pt: 'A verificação anti-robô expirou. Confirme de novo e toque em Enviar código.',
      en: 'The anti-robot check expired. Confirm it again and tap Send code.',
      es: 'La verificación anti-robot expiró. Confírmala de nuevo y toca Enviar código.',
    }],
  ])('%s has its own text and reason', async (_name, answer, reason, texts) => {
    for (const lang of Object.keys(LANGS) as Lang[]) {
      mocks.trackEvent.mockClear()
      serve({ '/auth/v1/otp': answer })
      const view = await askForCode(lang)
      await screen.findByText(texts[lang])
      expect(events('auth_code_failed')).toEqual([
        ['auth_code_failed', { surface: 'account_modal', stage: 'request_code', reason }],
      ])
      expect(document.body.textContent).not.toContain(RAW)
      view.unmount()
    }
  })

  it.each<[string, () => void]>([
    ['a refusal of another kind', () => { serve({ '/auth/v1/otp': refused(400, 'email_address_invalid') }) }],
    ['a refusal without a code', () => { serve({ '/auth/v1/otp': json(400, { msg: RAW }) }) }],
    ['an error the client throws', () => { mocks.getSupabase.mockRejectedValue(new TypeError(RAW)) }],
  ])('%s gets a fixed text, never the text of the server or of the error', async (_name, arrange) => {
    const texts: Record<Lang, string> = {
      pt: 'Não consegui enviar o código. Confira o e-mail e tente de novo.',
      en: 'Couldn\'t send the code. Check the e-mail and try again.',
      es: 'No pude enviar el código. Revisa el correo e inténtalo de nuevo.',
    }
    for (const lang of Object.keys(LANGS) as Lang[]) {
      mocks.trackEvent.mockClear()
      arrange()
      const view = await askForCode(lang)
      await screen.findByText(texts[lang])
      expect(events('auth_code_failed')).toEqual([
        ['auth_code_failed', { surface: 'account_modal', stage: 'request_code', reason: 'other' }],
      ])
      expect(document.body.textContent).not.toContain(RAW)
      expect(document.body.textContent).not.toContain('(')
      view.unmount()
    }
  })

  it.each(CLIENT_NEVER_LOADS)('a client that never loads in %s says the connection failed and leaves the drawer ready', async (_browser, message) => {
    for (const lang of Object.keys(LANGS) as Lang[]) {
      mocks.trackEvent.mockClear()
      mocks.getSupabase.mockRejectedValue(new TypeError(message))
      const view = await askForCode(lang)
      await screen.findByText({
        pt: 'Não consegui enviar o código. A conexão ou o servidor falhou. Tente de novo daqui a pouco.',
        en: 'Couldn\'t send the code. The connection or the server failed. Try again in a moment.',
        es: 'No pude enviar el código. Falló la conexión o el servidor. Inténtalo de nuevo en un rato.',
      }[lang])
      expect(events('auth_code_failed')).toEqual([
        ['auth_code_failed', { surface: 'account_modal', stage: 'request_code', reason: 'unavailable' }],
      ])
      expect(document.body.textContent).not.toContain('38zero.test')
      expect((screen.getByRole('button', { name: LANGS[lang].send }) as HTMLButtonElement).disabled).toBe(false)
      view.unmount()
    }
  })
})

describe('starting with Google or Apple', () => {
  const START = {
    pt: { button: 'Entrar com', Google: 'Não consegui entrar com o Google.', Apple: 'Não consegui entrar com a Apple.' },
    en: { button: 'Sign in with', Google: 'Couldn\'t sign in with Google.', Apple: 'Couldn\'t sign in with Apple.' },
    es: { button: 'Entrar con', Google: 'No pude entrar con Google.', Apple: 'No pude entrar con Apple.' },
  } as const
  const RETRY = {
    pt: 'A conexão ou o servidor falhou. Tente de novo daqui a pouco.',
    en: 'The connection or the server failed. Try again in a moment.',
    es: 'Falló la conexión o el servidor. Inténtalo de nuevo en un rato.',
  }
  const button = (lang: Lang, label: 'Google' | 'Apple') =>
    screen.getByRole<HTMLButtonElement>('button', { name: `${START[lang].button} ${label}` })

  afterEach(releaseSocialSignIn)

  describe.each(['Google', 'Apple'] as const)('%s', (label) => {
    it.each(CLIENT_NEVER_LOADS)('says the connection failed when the client never loads in %s, and starts on the next tap', async (_browser, message) => {
      for (const lang of Object.keys(LANGS) as Lang[]) {
        const thrown = new TypeError(message)
        mocks.getSupabase.mockRejectedValue(thrown)
        setLang(lang)
        const view = render(<AuthProvider><AccountModal open onClose={() => {}} /></AuthProvider>)
        fireEvent.click(button(lang, label))
        await screen.findByText(`${START[lang][label]} ${RETRY[lang]}`)
        expect(document.body.textContent).not.toContain(message)
        expect(document.body.textContent).not.toContain('38zero.test')
        expect(console.error).toHaveBeenCalledWith('[auth] signInWithOAuth failed:', thrown)
        expect(button(lang, 'Google').disabled).toBe(false)
        expect(button(lang, 'Apple').disabled).toBe(false)

        const authorize = vi.fn(async () => ({ data: { url: 'https://provider.test' }, error: null }))
        mocks.getSupabase.mockResolvedValue({ auth: { signInWithOAuth: authorize } })
        fireEvent.click(button(lang, label))
        await waitFor(() => expect(authorize).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({ provider: label.toLowerCase() }),
        ))
        expect(screen.queryByText(`${START[lang][label]} ${RETRY[lang]}`)).toBeNull()
        view.unmount()
        releaseSocialSignIn()
      }
    })
  })
})

describe('the store-review account', () => {
  it.each<[string, Answer, string, string]>([
    ['a wrong credential', json(401, { error: 'invalid-review-credential' }), 'wrong_code', 'Código inválido ou expirado. Tenta de novo.'],
    ['a function without its configuration', json(503, { error: 'review-login-unavailable' }), 'unavailable', UNREACHED.pt],
    ['no network', offline, 'unavailable', UNREACHED.pt],
    ['an answer without the token', json(200, {}), 'unavailable', UNREACHED.pt],
  ])('%s is told apart', async (_name, answer, reason, text) => {
    const fetch = serve({ '/functions/v1/review-login': answer })
    await confirmCode('pt', 'review@38zero.com.br', '12345678')
    await screen.findByText(text)
    expect(events('auth_failed')).toEqual([
      ['auth_failed', { surface: 'account_modal', method: 'email_code', stage: 'verify_code', reason }],
    ])
    expect(fetch.mock.calls.some(([url]) => String(url).includes('/auth/v1/verify'))).toBe(false)
  })

  it('still exchanges the credential for a token and signs in with it', async () => {
    const fetch = serve({
      '/functions/v1/review-login': json(200, { token_hash: 'server-token' }),
      '/auth/v1/verify': refused(403, 'otp_expired'),
    })
    await confirmCode('pt', 'review@38zero.com.br', '12345678')
    await waitFor(() => expect(events('auth_failed')).toHaveLength(1))
    const verify = fetch.mock.calls.find(([url]) => String(url).includes('/auth/v1/verify')) as unknown as [string, RequestInit]
    expect(JSON.parse(String(verify[1].body))).toMatchObject({ token_hash: 'server-token', type: 'email' })
  })
})

describe('signInFailure', () => {
  it('believes the code before the status and the text', () => {
    expect(signInFailure({ code: 'otp_expired', status: 403, message: 'rate limit' })).toBe('wrong_code')
    expect(signInFailure({ code: 'validation_failed', status: 400, message: 'captcha' })).toBe('other')
    expect(signInFailure({ code: 'constructor', status: 400 })).toBe('other')
    expect(signInFailure({ status: 429, message: 'x' })).toBe('rate_limit')
  })

  it('reads the text of an answer without a code', () => {
    expect(signInFailure({ status: 403, message: 'Token has expired or is invalid' })).toBe('wrong_code')
    expect(signInFailure({ status: 400, message: 'captcha protection: request disallowed' })).toBe('captcha')
    expect(signInFailure({ message: 'Email rate limit exceeded' })).toBe('rate_limit')
    // A refused API key is not a wrong code.
    expect(signInFailure({ status: 401, message: 'Invalid API key' })).toBe('other')
  })

  it('has an answer for anything thrown', () => {
    for (const value of [undefined, null, 'text', 42, {}]) expect(signInFailure(value)).toBe('other')
    expect(reviewSignInFailure(null)).toBe('unavailable')
    expect(thrownSignInFailure(new TypeError('Load failed'))).toEqual({ ok: false, error: 'Load failed', reason: 'unavailable' })
    expect(thrownSignInFailure(new TypeError('x is not a function')).reason).toBe('other')
  })

  it('tells the chunk of the Auth client that never loaded in Firefox', () => {
    const firefox = new TypeError('error loading dynamically imported module: https://38zero.test/assets/supabase-js.js')
    expect(signInFailure(firefox)).toBe('unavailable')
    expect(thrownSignInFailure(firefox).reason).toBe('unavailable')
    expect(signInFailure({ name: 'ChunkLoadError', message: 'Loading chunk 7 failed.' })).toBe('unavailable')
    // A client file of another release, in the words of Firefox.
    const missingExport = new SyntaxError("The requested module 'https://38zero.test/assets/supabase-js.js' doesn't provide an export named: 'createClient'")
    expect(signInFailure(missingExport)).toBe('unavailable')
    expect(thrownSignInFailure(missingExport).reason).toBe('unavailable')
    // An answer of Auth keeps its code, whatever its text says.
    expect(signInFailure({ code: 'validation_failed', message: 'error loading dynamically imported module' })).toBe('other')
  })
})
