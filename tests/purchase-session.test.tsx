// @vitest-environment jsdom
//
// Website purchases through the screen and the real billing code: the checkout belongs to the session
// on screen, and so do its answer and the way back from it. Another tab can replace the stored session
// before this tab hears about it. Only the network (Supabase) is fake.
import './dom-setup'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'

import { AuthCtx, type AuthValue } from '../src/authContext'
import { AccountModal } from '../src/components/AccountModal'
import { MultiplayerGiftDialog } from '../src/components/MultiplayerGiftDialog'
import { setLang } from '../src/i18n'

const server = vi.hoisted(() => ({ stored: { id: 'buyer-a', token: 'token-a' }, invoke: vi.fn(), reply: vi.fn(), rpc: vi.fn() }))

vi.mock('../src/lib/supabase', () => ({
  cloudEnabled: true,
  getSupabase: async () => ({
    auth: { getSession: async () => ({ data: { session: { user: { id: server.stored.id }, access_token: server.stored.token } } }) },
    functions: { invoke: server.invoke },
    rpc: server.rpc,
  }),
}))
vi.mock('../src/accountPlayerSnapshot', () => ({
  loadAccountPlayerSnapshot: vi.fn(async () => ({ profile: null, series: null, titles: null, passport: null })),
  forgetAccountPlayerSnapshots: vi.fn(),
}))
vi.mock('qrcode', () => ({ toDataURL: vi.fn(async () => 'data:image/png;base64,cXI=') }))

const CHANGED = 'Sua conta mudou em outra aba. Confira a conta na tela e tente de novo.'
const checkoutUrl = `${location.href.split('#')[0]}#hosted-checkout`
const PENDING_PURCHASE = '38-0:membership-purchase-pending'
const PENDING_PROVIDER = '38-0:pending-checkout-provider'
const A = { id: 'buyer-a', token: 'token-a' }
const B = { id: 'player-b', token: 'token-b' }

const calls = (name: string) => server.invoke.mock.calls.filter(([called]) => called === name)
// The token each request carried. supabase-js sends the stored session's when the call names none.
const sent: [name: string, token: string][] = []
const tokens = (name: string) => sent.filter(([called]) => called === name).map(([, token]) => token)

function account(overrides: Partial<AuthValue> = {}): AuthValue {
  return {
    ready: true, paidResolved: true, membershipReady: true, session: null, userId: A.id, email: 'buyer@test.local',
    isRegistered: true, paid: false, renewsAt: null, paidUntil: null, patron: false, patronUntil: null,
    lifetimeMember: false, lifetimePatron: false, provider: null, subscriptionActive: false, subscriptionCanceled: false,
    discordId: null, displayName: 'Jogador', displayNameChangedAt: null, favoriteClub: 'flamengo', favoriteClubPrompted: true,
    cloudEnabled: true, wakeAuth: () => {}, refreshProfile: async () => false, isSessionCurrent: () => true, ...overrides,
  } as AuthValue
}
type DrawerProps = Partial<Parameters<typeof AccountModal>[0]>
const drawer = (auth: AuthValue, props: DrawerProps = {}) => (
  <AuthCtx.Provider value={auth}><AccountModal open onClose={() => {}} {...props} /></AuthCtx.Provider>
)
const pixAnswer = (body: { plan: string; attemptId: string }) => ({
  data: { ok: true, provider: 'woovi', plan: body.plan, attemptId: body.attemptId, status: 'pending', brCode: 'synthetic-br-code' },
  error: null,
})
const answers: Record<string, (body: never) => unknown> = {
  'asaas-checkout': () => ({ data: { url: checkoutUrl }, error: null }),
  'asaas-reconcile': () => ({ data: { ok: true, paid: true }, error: null }),
  'woovi-checkout': pixAnswer as (body: never) => unknown,
  'woovi-status': () => ({ data: { ok: true, status: 'pending' }, error: null }),
}
const drained = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })

beforeEach(() => {
  setLang('pt')
  localStorage.clear()
  sessionStorage.clear()
  vi.stubEnv('VITE_ASAAS_ENABLED', '1')
  vi.stubEnv('VITE_WOOVI_ENABLED', '1')
  vi.stubEnv('VITE_ABACATEPAY_ENABLED', '')
  server.stored = A
  server.rpc.mockReset().mockResolvedValue({ data: null, error: { message: 'not in this test' } })
  sent.length = 0
  server.reply.mockReset().mockImplementation(async (name: string, body: never) => answers[name]?.(body) ?? { data: null, error: null })
  server.invoke.mockReset().mockImplementation((name: string, options: { body: never; headers?: { Authorization: string } }) => {
    sent.push([name, options.headers?.Authorization.replace('Bearer ', '') ?? server.stored.token])
    return server.reply(name, options.body)
  })
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  vi.unstubAllEnvs()
  history.replaceState(null, '', location.pathname)
})

const card = { initialCheckoutIntent: { method: 'card', cycle: 'monthly' } } as DrawerProps
const pix = { initialCheckoutIntent: { method: 'pix', cycle: 'monthly' } } as DrawerProps
const plan = { initialCheckoutPlan: { plan: 'patron-card' } } as DrawerProps
const trial = { initialCheckoutIntent: { method: 'card', cycle: 'monthly', trial: true } } as DrawerProps

describe('a checkout the drawer starts', () => {
  it.each([['card', card], ['plan', plan]])('opens with the token of the session on screen (%s)', async (_name, props) => {
    render(drawer(account(), props))
    await waitFor(() => expect(location.href).toBe(checkoutUrl))
    expect(tokens('asaas-checkout')).toEqual(['token-a'])
  })

  it.each([['card', card], ['plan', plan], ['PIX', pix]])('is refused while another account is the stored session (%s)', async (_name, props) => {
    server.stored = B
    render(drawer(account(), props))
    await drained()
    expect(sent).toEqual([])
    expect(await screen.findByText(CHANGED)).toBeTruthy()
    expect(server.rpc).not.toHaveBeenCalledWith('referral_claim_signup', expect.anything())
    expect(location.href).not.toBe(checkoutUrl)
    expect(localStorage.getItem(PENDING_PURCHASE)).toBeNull()
    expect(sessionStorage.getItem(PENDING_PROVIDER)).toBeNull()
  })

  it.each([['card', card], ['plan', plan]])('is refused when the stored session changes after the first check (%s)', async (_name, props) => {
    // The referral claim runs between the check of the session and the request.
    localStorage.setItem('38-0:referral-signup-intent:v1', JSON.stringify({
      token: 'synthetic', code: 'AMIGO-10', source: 'link', flow: 'email', email: null, expiresAt: '2999-01-01T00:00:00.000Z',
    }))
    server.rpc.mockImplementation(async (name: string) => {
      if (name === 'referral_claim_signup') server.stored = B
      return { data: null, error: { message: 'not in this test' } }
    })
    render(drawer(account(), props))
    await waitFor(() => expect(server.rpc).toHaveBeenCalledWith('referral_claim_signup', expect.anything()))
    await drained()
    expect(tokens('asaas-checkout')).toEqual([])
    expect(await screen.findByText(CHANGED)).toBeTruthy()
    expect(location.href).not.toBe(checkoutUrl)
  })

  it.each([
    ['opens with the token of the session on screen', A, ['token-a']],
    ['is refused when another account is stored while its sheet is open', B, []],
  ])('of a free trial %s', async (_name, stored, expected) => {
    localStorage.setItem(`38-0:trial-7d:${A.id}`, JSON.stringify({ variant: 'trial', cohort: 'new', at: '2026-11-18T15:00:00.000Z' }))
    render(drawer(account(), trial))
    const goOn = await screen.findByRole('button', { name: /Asaas/ })
    expect(sent).toEqual([])
    server.stored = stored
    fireEvent.click(goOn)
    await waitFor(() => expect(sent.length > 0 || !!screen.queryByText(CHANGED)).toBe(true))
    expect(tokens('asaas-checkout')).toEqual(expected)
    expect(!!screen.queryByText(CHANGED)).toBe(stored === B)
  })

  it.each([
    ['member card', card, 'answer', { data: { url: checkoutUrl }, error: null }],
    ['member card', card, 'refusal', { data: null, error: { message: 'refused' } }],
    ['plan', plan, 'answer', { data: { url: checkoutUrl }, error: null }],
    ['plan', plan, 'refusal', { data: null, error: { message: 'refused' } }],
  ])('of A keeps a late answer out of the drawer of B (%s, $2)', async (_name, props, _kind, late) => {
    const reply = Promise.withResolvers<unknown>()
    server.reply.mockReturnValueOnce(reply.promise)
    let current = true
    const view = render(drawer(account({ isSessionCurrent: () => current }), props))
    await waitFor(() => expect(calls('asaas-checkout')).toHaveLength(1))
    current = false
    server.stored = B
    view.rerender(drawer(account({ userId: B.id }), props))
    // B's drawer does not wait for A's request.
    expect.soft((await screen.findByRole<HTMLButtonElement>('button', { name: 'Sair' })).disabled).toBe(false)
    await act(async () => { reply.resolve(late) })
    await drained()
    expect(location.href).not.toBe(checkoutUrl)
    expect(document.body.textContent).not.toMatch(/Não consegui abrir|refused|mudou em outra aba/)
    expect(localStorage.getItem(PENDING_PURCHASE)).toBeNull()
    expect(sessionStorage.getItem(PENDING_PROVIDER)).toBeNull()
  })

  it('still leaves for the payment when the drawer closes before the answer', async () => {
    const reply = Promise.withResolvers<unknown>()
    server.reply.mockReturnValueOnce(reply.promise)
    const view = render(drawer(account(), card))
    await waitFor(() => expect(calls('asaas-checkout')).toHaveLength(1))
    view.unmount()
    await act(async () => { reply.resolve({ data: { url: checkoutUrl }, error: null }) })
    await waitFor(() => expect(location.href).toBe(checkoutUrl))
  })
})

describe('the card payer form', () => {
  const askPayer = () => server.reply.mockImplementation(async (_name: string, body: { payer?: unknown }) => body.payer
    ? { data: { url: checkoutUrl }, error: null }
    : { data: null, error: { message: 'refused', context: new Response(JSON.stringify({ error: 'billing-payer-required' }), { status: 409 }) } })
  const fill = async () => {
    fireEvent.change(await screen.findByLabelText('Nome completo'), { target: { value: 'Pessoa Teste' } })
    fireEvent.change(screen.getByLabelText('CPF ou CNPJ'), { target: { value: '11111111111' } })
    fireEvent.submit(document.querySelector('form.woovi-pix-form')!)
  }

  it('sends the payer with the token of the session on screen', async () => {
    askPayer()
    render(drawer(account(), plan))
    await fill()
    await waitFor(() => expect(location.href).toBe(checkoutUrl))
    expect(calls('asaas-checkout').at(-1)?.[1]).toMatchObject({ body: { payer: { name: 'Pessoa Teste' } } })
    expect(tokens('asaas-checkout')).toEqual(['token-a', 'token-a'])
  })

  it('sends no payer to another stored account', async () => {
    askPayer()
    render(drawer(account(), plan))
    await screen.findByLabelText('Nome completo')
    server.stored = B
    await fill()
    await drained()
    expect(tokens('asaas-checkout')).toEqual(['token-a'])
    expect(await screen.findByText(CHANGED)).toBeTruthy()
    expect(location.href).not.toBe(checkoutUrl)
  })
})

describe('the PIX on screen', () => {
  it('opens and is checked with the token of the session on screen', async () => {
    render(drawer(account(), pix))
    await waitFor(() => expect(calls('woovi-status').length).toBeGreaterThan(0))
    expect(tokens('woovi-checkout')).toEqual(['token-a'])
    expect(tokens('woovi-status')[0]).toBe('token-a')
  })

  it('creates no charge for another stored account', async () => {
    vi.stubEnv('VITE_WOOVI_RECURRING_ENABLED', '1')
    render(drawer(account(), { initialCheckoutPlan: { plan: 'pix-recurring' } }))
    fireEvent.change(await screen.findByLabelText('Nome completo'), { target: { value: 'Pessoa Teste' } })
    fireEvent.change(screen.getByLabelText('CPF ou CNPJ'), { target: { value: '52998224725' } })
    server.stored = B
    fireEvent.submit(document.querySelector('form.woovi-pix-form')!)
    await drained()
    expect(tokens('woovi-checkout')).toEqual([])
    expect(await screen.findByText(CHANGED)).toBeTruthy()
  })

  it('is not checked with another stored account, and goes on once the session on screen is back', async () => {
    render(drawer(account(), pix))
    await waitFor(() => expect(tokens('woovi-status')).toHaveLength(1))
    server.stored = B
    await new Promise((resolve) => setTimeout(resolve, 3_200))
    expect(tokens('woovi-status')).toEqual(['token-a'])
    server.stored = A
    await waitFor(() => expect(tokens('woovi-status')).toEqual(['token-a', 'token-a']), { timeout: 4_000 })
  }, 12_000)
})

describe('a gift inside a room', () => {
  const recipient = { userKey: 'c'.repeat(64), displayName: 'Lia' }
  const gift = (auth: AuthValue, onPaid = vi.fn()) => (
    <AuthCtx.Provider value={auth}>
      <MultiplayerGiftDialog tier="member" recipient={recipient} roomCode="ABC123" onClose={() => {}} onSignIn={() => {}} onPaid={onPaid} />
    </AuthCtx.Provider>
  )
  const send = () => screen.findByRole<HTMLButtonElement>('button', { name: /^Gerar PIX/ })

  it('is refused while another account is the stored session', async () => {
    render(gift(account()))
    const button = await send()
    server.stored = B
    fireEvent.click(button)
    await drained()
    expect(sent).toEqual([])
    expect(await screen.findByText(CHANGED)).toBeTruthy()
  })

  it('shows no PIX of A to B', async () => {
    let current = true
    const view = render(gift(account({ isSessionCurrent: () => current })))
    fireEvent.click(await send())
    expect(await screen.findByDisplayValue('synthetic-br-code')).toBeTruthy()
    expect(calls('woovi-checkout')[0]?.[1]).toMatchObject({ body: { recipient: recipient.userKey } })
    current = false
    server.stored = B
    view.rerender(gift(account({ userId: B.id })))
    expect(screen.queryByDisplayValue('synthetic-br-code')).toBeNull()
    expect((await send()).disabled).toBe(false)
  })
})

describe('the way back from a checkout, in the drawer', () => {
  const leaveAsA = async () => {
    const view = render(drawer(account(), card))
    await waitFor(() => expect(location.href).toBe(checkoutUrl))
    view.unmount()
    history.replaceState(null, '', location.pathname)
    sent.length = 0
  }

  it('asks for the account that bought and turns the payment into access', async () => {
    await leaveAsA()
    const refreshProfile = vi.fn(async () => true)
    render(drawer(account({ refreshProfile })))
    await waitFor(() => expect(refreshProfile).toHaveBeenCalledOnce())
    expect(tokens('asaas-reconcile')).toEqual(['token-a'])
    await waitFor(() => expect(sessionStorage.getItem(PENDING_PROVIDER)).toBeNull())
    expect(localStorage.getItem(PENDING_PURCHASE)).toBeNull()
  })

  it('does not ask with another stored account, and keeps the checkout to recover', async () => {
    await leaveAsA()
    server.stored = B
    const refreshProfile = vi.fn(async () => true)
    render(drawer(account({ refreshProfile })))
    await drained()
    expect(sent).toEqual([])
    expect(refreshProfile).not.toHaveBeenCalled()
    expect(sessionStorage.getItem(PENDING_PROVIDER)).toBe('asaas')
    expect(localStorage.getItem(PENDING_PURCHASE)).not.toBeNull()
  })

  it('leaves the checkout of A alone in the drawer of B, for A to recover later', async () => {
    await leaveAsA()
    server.stored = B
    const refreshB = vi.fn(async () => true)
    const other = render(drawer(account({ userId: B.id, refreshProfile: refreshB })))
    await drained()
    expect(sent).toEqual([])
    expect(refreshB).not.toHaveBeenCalled()
    expect(sessionStorage.getItem(PENDING_PROVIDER)).toBe('asaas')
    expect(localStorage.getItem(PENDING_PURCHASE)).not.toBeNull()
    other.unmount()

    server.stored = A
    const refreshA = vi.fn(async () => true)
    render(drawer(account({ refreshProfile: refreshA })))
    await waitFor(() => expect(refreshA).toHaveBeenCalledOnce())
    await waitFor(() => expect(sessionStorage.getItem(PENDING_PROVIDER)).toBeNull())
  })

  it('still recovers a checkout this tab opened before it recorded the account', async () => {
    sessionStorage.setItem(PENDING_PROVIDER, 'asaas')
    const refreshProfile = vi.fn(async () => true)
    render(drawer(account({ refreshProfile })))
    await waitFor(() => expect(refreshProfile).toHaveBeenCalledOnce())
    await waitFor(() => expect(sessionStorage.getItem(PENDING_PROVIDER)).toBeNull())
  })
})
