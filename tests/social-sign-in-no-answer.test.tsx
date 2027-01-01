// @vitest-environment jsdom
//
// A player who came with an influencer code waits for `referral_begin_signup` before the provider
// opens. When that call never answers, the sign-in goes on without the code: the start holds the
// sign-in buttons of the page, so closing and opening the drawer would not give them back.
import './dom-setup'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { createClient } from '@supabase/supabase-js'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ getSupabase: vi.fn() }))

vi.mock('../src/lib/supabase', () => ({ cloudEnabled: true, getSupabase: mocks.getSupabase }))
vi.mock('../src/cloud', () => ({ syncTrophyRoom: vi.fn(async () => ({ ok: true })), pushTrophyRoom: vi.fn(async () => {}) }))
vi.mock('../src/turnstile', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/turnstile')>(),
  turnstileSiteKey: '',
}))

import { AuthProvider } from '../src/auth'
import { AccountModal } from '../src/components/AccountModal'
import { setLang } from '../src/i18n'
import { rememberManualReferral } from '../src/referrals'

const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name })
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
const openDrawer = () => render(<AuthProvider><AccountModal open onClose={() => {}} /></AuthProvider>)

beforeEach(() => {
  vi.useFakeTimers()
  localStorage.clear()
  setLang('pt')
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  vi.runOnlyPendingTimers()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it.each(['Google', 'Apple'])('goes on to %s once, without the code, and gives the buttons back', async (label) => {
  const asked: string[] = []
  const client = createClient('https://project.test', 'anon', {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: {
      fetch: async (input) => {
        const url = String(input instanceof Request ? input.url : input)
        if (!url.includes('/rpc/referral_begin_signup')) return new Response('{}', { status: 200 })
        asked.push(url)
        return new Promise<Response>(() => {})
      },
    },
  })
  const provider = label === 'Google' ? 'google' as const : 'apple' as const
  const authorize = vi.spyOn(client.auth, 'signInWithOAuth')
    .mockResolvedValue({ data: { provider, url: 'https://provider.test' }, error: null })
  mocks.getSupabase.mockResolvedValue(client)
  rememberManualReferral('CREATOR-7')

  const first = openDrawer()
  await wait(0)
  fireEvent.click(button(`Entrar com ${label}`))
  await wait(1_000)
  expect(asked).toHaveLength(1)
  expect(authorize).not.toHaveBeenCalled()
  first.unmount()
  openDrawer()
  await wait(0)
  expect(button('Entrando…').disabled).toBe(true)

  await wait(7_000)
  expect(authorize).toHaveBeenCalledExactlyOnceWith({ provider, options: { redirectTo: window.location.origin } })
  // The browser never left for the provider.
  await wait(15_000)
  expect(button('Entrar com Google').disabled).toBe(false)
  expect(button('Entrar com Apple').disabled).toBe(false)
  expect(asked).toHaveLength(1)
})
