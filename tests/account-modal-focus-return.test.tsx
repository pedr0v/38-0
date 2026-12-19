// @vitest-environment jsdom
//
// The drawer disables "Send code" and "Confirm" while their request runs, and a browser drops the focus of a
// disabled button to the page. A request that leaves the player on the same step (an error, the deadline, a
// refused code) gives the focus to the field to correct, without scrolling. The real Supabase client runs on
// a fake fetch whose requests are held until a test answers them.
import './dom-setup'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { createClient } from '@supabase/supabase-js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { loseFocus } from './lostFocus'

const mocks = vi.hoisted(() => ({ getSupabase: vi.fn() }))

vi.mock('../src/lib/supabase', () => ({ cloudEnabled: true, getSupabase: mocks.getSupabase }))
vi.mock('../src/cloud', () => ({ syncTrophyRoom: vi.fn(async () => ({ ok: true })), pushTrophyRoom: vi.fn(async () => {}) }))
vi.mock('../src/turnstile', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/turnstile')>(),
  turnstileSiteKey: '',
}))
vi.mock('../src/analytics', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/analytics')>(),
  trackEvent: vi.fn(),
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
const rateLimited = () => json(429, { code: 'over_email_send_rate_limit', message: 'email rate limit exceeded' })
const serverError = () => json(500, { code: 'unexpected_failure', message: 'Database error' })

/** The drawer with every code request and confirmation held until it is answered. */
async function openDrawer() {
  const held = { otp: [] as ((response: Response) => void)[], verify: [] as ((response: Response) => void)[] }
  const fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input instanceof Request ? input.url : input)
    if (url.includes('/auth/v1/otp')) return new Promise<Response>((resolve) => { held.otp.push(resolve) })
    if (url.includes('/auth/v1/verify')) return new Promise<Response>((resolve) => { held.verify.push(resolve) })
    return json(200, {})
  })
  mocks.getSupabase.mockResolvedValue(createClient('https://project.test', 'anon', {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch },
  }))
  setLang('en')
  render(<AuthProvider><AccountModal open onClose={() => {}} /></AuthProvider>)
  const emailField = await screen.findByPlaceholderText('you@email.com')
  fireEvent.change(emailField, { target: { value: EMAIL } })
  const answer = (queue: ((response: Response) => void)[]) => async (response: () => Response) => {
    await waitFor(() => expect(queue.length).toBeGreaterThan(0))
    await act(async () => { for (const resolve of queue.splice(0)) resolve(response()) })
  }
  /** Answers confirmations by their order (1 is the first) in one go, leaving the others held. */
  const answerConfirmations = async (answers: [attempt: number, response: () => Response][]) => {
    await waitFor(() => expect(held.verify.length).toBeGreaterThanOrEqual(Math.max(...answers.map(([n]) => n))))
    await act(async () => { for (const [n, response] of answers) held.verify[n - 1](response()) })
  }
  return { emailField, answerSend: answer(held.otp), answerConfirm: answer(held.verify), answerConfirmations }
}

/** Presses a button the way a keyboard does: it has the focus first. */
function press(name: string) {
  const button = screen.getByRole('button', { name }) as HTMLButtonElement
  button.focus()
  fireEvent.click(button)
  return button
}

/** The code step, filled in. */
async function codeStep() {
  const drawer = await openDrawer()
  press('Send code')
  await drawer.answerSend(() => json(200, {}))
  const codeField = await screen.findByPlaceholderText('code')
  fireEvent.change(codeField, { target: { value: CODE } })
  return { ...drawer, codeField }
}

let focusCalls: (FocusOptions | undefined)[] = []

beforeEach(() => {
  localStorage.clear()
  vi.clearAllMocks()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  focusCalls = []
  const focus = HTMLElement.prototype.focus
  vi.spyOn(HTMLElement.prototype, 'focus').mockImplementation(function (this: HTMLElement, options?: FocusOptions) {
    if (this.matches('.account-code, input[type="email"]')) focusCalls.push(options)
    focus.call(this, options)
  })
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('the code step', () => {
  it('gives the focus to the code field when the code is refused', async () => {
    const { codeField, answerConfirm } = await codeStep()
    focusCalls = []
    press('Confirm')
    await screen.findByRole('button', { name: 'Checking…' })
    loseFocus()
    await answerConfirm(wrongCode)
    await screen.findByText(/Invalid or expired code/)
    await waitFor(() => expect(document.activeElement).toBe(codeField))
    // Without a scroll: the field is where the player left it.
    expect(focusCalls).toEqual([{ preventScroll: true }])
  })

  it('gives the focus to the code field when the confirmation reaches its deadline', async () => {
    const { codeField } = await codeStep()
    press('Confirm')
    await screen.findByRole('button', { name: 'Checking…' })
    loseFocus()
    await screen.findByText(/Couldn't confirm it right now/, undefined, { timeout: 4000 })
    await waitFor(() => expect(document.activeElement).toBe(codeField))
  })

  it('takes the focus off the Confirm button where the browser keeps it on the disabled button', async () => {
    // Firefox leaves the focus on a button that was disabled while it had it.
    const { codeField, answerConfirm } = await codeStep()
    const confirm = press('Confirm')
    await screen.findByRole('button', { name: 'Checking…' })
    expect(document.activeElement).toBe(confirm)
    await answerConfirm(wrongCode)
    await screen.findByText(/Invalid or expired code/)
    await waitFor(() => expect(document.activeElement).toBe(codeField))
  })

  it('leaves the focus where the player moved it while the confirmation ran', async () => {
    const { answerConfirm } = await codeStep()
    press('Confirm')
    await screen.findByRole('button', { name: 'Checking…' })
    const back = screen.getByRole('button', { name: '← use another email' })
    back.focus()
    await answerConfirm(wrongCode)
    await screen.findByText(/Invalid or expired code/)
    expect(document.activeElement).toBe(back)
  })

  describe('a success of the first attempt that comes while the player retries', () => {
    // The race of #151: the first confirmation reaches its deadline, the player confirms again, and the first
    // one succeeds while the retry runs. The drawer swaps to the signed-in view, and whatever the retry ends
    // with, the focus never goes back to the code field it left.
    const signedIn = () => json(200, {
      access_token: 'access', refresh_token: 'refresh', token_type: 'bearer', expires_in: 3600,
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      user: { id: '38000000-0000-4000-8000-0000000000aa', aud: 'authenticated', email: EMAIL, app_metadata: { provider: 'email' }, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' },
    })

    async function retryAfterTheDeadline() {
      const drawer = await codeStep()
      press('Confirm')
      await screen.findByText(/Couldn't confirm it right now/, undefined, { timeout: 4000 })
      await waitFor(() => expect(document.activeElement).toBe(drawer.codeField))
      focusCalls = []
      press('Confirm')
      await screen.findByRole('button', { name: 'Checking…' })
      loseFocus()
      return drawer
    }

    const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 500)) })

    const signedInWithoutFocus = (codeField: HTMLElement) => {
      expect(screen.queryByPlaceholderText('code')).toBeNull()
      expect(codeField.isConnected).toBe(false)
      expect(focusCalls).toEqual([])
      expect(document.activeElement).not.toBe(codeField)
    }

    it.each([
      ['reaches its own deadline', undefined],
      ['is answered with the spent code', wrongCode],
    ])('swaps to the signed-in view without focusing the code field when the retry %s', async (_, retry) => {
      const { codeField, answerConfirmations } = await retryAfterTheDeadline()
      await answerConfirmations([[1, signedIn]])
      await waitFor(() => expect(screen.queryByPlaceholderText('code')).toBeNull())
      if (retry) await answerConfirmations([[2, retry]])
      await settle()
      signedInWithoutFocus(codeField)
    })

    it('does not focus the code field when the refusal of the retry and the success land in the same render', async () => {
      // The refusal hands the code field to the focus return, and the success unmounts it before the
      // return runs: the field it holds is no longer in the page.
      const { codeField, answerConfirmations } = await retryAfterTheDeadline()
      await answerConfirmations([[2, wrongCode], [1, signedIn]])
      await waitFor(() => expect(screen.queryByPlaceholderText('code')).toBeNull())
      await settle()
      signedInWithoutFocus(codeField)
    })
  })
})

describe('the e-mail step', () => {
  it.each([
    ['a rate limit', rateLimited],
    ['a server error', serverError],
  ])('gives the focus back to the e-mail field after %s', async (_, failure) => {
    const { emailField, answerSend } = await openDrawer()
    focusCalls = []
    press('Send code')
    await screen.findByRole('button', { name: 'Sending…' })
    loseFocus()
    await answerSend(failure)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send code' })).toBeTruthy())
    await waitFor(() => expect(document.activeElement).toBe(emailField))
    expect(focusCalls).toEqual([{ preventScroll: true }])
    expect(screen.queryByPlaceholderText('code')).toBeNull()
  })
})
