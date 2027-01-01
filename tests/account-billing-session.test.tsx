// @vitest-environment jsdom
//
// "Reativar assinatura" and "Gerenciar / cancelar assinatura" (the Stripe portal) in the account
// drawer, through the real billing code: the request belongs to the session on screen, and so does
// its answer. Only the network (Supabase) is fake.
import './dom-setup'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useState } from 'react'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'

import { AuthCtx, type AuthValue } from '../src/authContext'
import { AccountModal } from '../src/components/AccountModal'
import { setLang } from '../src/i18n'
import { loseFocus } from './lostFocus'

const server = vi.hoisted(() => ({ stored: { id: 'member-1', token: 'first' }, invoke: vi.fn() }))

vi.mock('../src/lib/supabase', () => ({
  cloudEnabled: true,
  getSupabase: async () => ({
    auth: { getSession: async () => ({ data: { session: { user: { id: server.stored.id }, access_token: server.stored.token } } }) },
    functions: { invoke: server.invoke },
    rpc: async () => ({ data: null, error: { message: 'not in this test' } }),
  }),
}))
vi.mock('../src/accountPlayerSnapshot', () => ({
  loadAccountPlayerSnapshot: vi.fn(async () => ({ profile: null, series: null, titles: null, passport: null })),
  forgetAccountPlayerSnapshots: vi.fn(),
}))

const PAID_UNTIL = '2031-10-27T12:00:00.000Z'
const DONE = /^Assinatura reativada!/

function drawer(overrides: Partial<AuthValue> = {}, open = true, page: { onManageSubscription?: () => void } = { onManageSubscription: () => {} }) {
  const auth = {
    ready: true, paidResolved: true, membershipReady: true, session: null, userId: 'member-1', email: 'member@test.local',
    isRegistered: true, paid: true, renewsAt: PAID_UNTIL, paidUntil: PAID_UNTIL, patron: false, patronUntil: null,
    lifetimeMember: false, lifetimePatron: false, provider: 'asaas', subscriptionActive: false, subscriptionCanceled: true,
    subscriptionReactivatable: true, discordId: null, displayName: 'Jogador', displayNameChangedAt: null,
    favoriteClub: 'flamengo', favoriteClubPrompted: true, cloudEnabled: true, wakeAuth: () => {},
    refreshProfile: async () => true, ...overrides,
  } as AuthValue
  return <AuthCtx.Provider value={auth}><AccountModal open={open} onClose={() => {}} {...page} /></AuthCtx.Provider>
}
const reactivate = () => screen.findByRole<HTMLButtonElement>('button', { name: 'Reativar assinatura' })

beforeEach(() => {
  setLang('pt')
  server.stored = { id: 'member-1', token: 'first' }
  server.invoke.mockReset().mockResolvedValue({ data: { ok: true }, error: null })
})

it('sends the token of the session on screen, then reads the profile again', async () => {
  const refreshProfile = vi.fn(async () => true)
  render(drawer({ refreshProfile }))
  fireEvent.click(await reactivate())
  expect(await screen.findByText(DONE)).toBeTruthy()
  expect(server.invoke).toHaveBeenCalledExactlyOnceWith('asaas-reactivate', { body: {}, headers: { Authorization: 'Bearer first' } })
  expect(refreshProfile).toHaveBeenCalledOnce()
  expect((await reactivate()).disabled).toBe(false)
})

it('refuses a different stored account before the auth event arrives', async () => {
  const refreshProfile = vi.fn(async () => true)
  render(drawer({ refreshProfile }))
  const button = await reactivate()
  server.stored = { id: 'member-2', token: 'second' }
  fireEvent.click(button)
  expect(await screen.findByText(/^Não consegui reativar agora\./)).toBeTruthy()
  expect(server.invoke).not.toHaveBeenCalled()
  expect(refreshProfile).not.toHaveBeenCalled()
})

it.each([
  ['member-2', 'answer', { data: { ok: true }, error: null }],
  ['member-1', 'answer', { data: { ok: true }, error: null }],
  ['member-2', 'refusal', { data: null, error: { message: 'refused' } }],
])('keeps out of the new session for %s a late %s', async (userId, _kind, late) => {
  const reply = Promise.withResolvers<unknown>()
  server.invoke.mockReturnValueOnce(reply.promise)
  const refreshProfile = vi.fn(async () => true)
  let current = true
  const view = render(drawer({ refreshProfile, isSessionCurrent: () => current }))
  fireEvent.click(await reactivate())
  await waitFor(() => expect(server.invoke).toHaveBeenCalledOnce())
  current = false
  server.stored = { id: userId, token: 'second' }
  view.rerender(drawer({ userId, refreshProfile, isSessionCurrent: () => true }))
  expect((await reactivate()).disabled).toBe(false)
  await act(async () => { reply.resolve(late) })
  expect(refreshProfile).not.toHaveBeenCalled()
  expect(document.body.textContent).not.toMatch(/Assinatura reativada|Não consegui reativar/)
  expect((await reactivate()).disabled).toBe(false)
})

it('keeps the running button busy when the drawer hides and shows again', async () => {
  const reply = Promise.withResolvers<unknown>()
  server.invoke.mockReturnValueOnce(reply.promise)
  const refreshProfile = vi.fn(async () => true)
  const isSessionCurrent = () => true
  const view = render(drawer({ refreshProfile, isSessionCurrent }))
  fireEvent.click(await reactivate())
  await waitFor(() => expect(server.invoke).toHaveBeenCalledOnce())
  view.rerender(drawer({ refreshProfile, isSessionCurrent }, false))
  view.rerender(drawer({ refreshProfile, isSessionCurrent }))
  expect((await screen.findByRole<HTMLButtonElement>('button', { name: 'Reativando…' })).disabled).toBe(true)
  await act(async () => { reply.resolve({ data: { ok: true }, error: null }) })
  expect(refreshProfile).toHaveBeenCalledOnce()
})

// A page open since before the access ended still shows the button; asaas-reactivate answers 409.
describe('a refusal that no other try can change', () => {
  const refusal = (error: string) => ({ data: null, error: { message: 'Edge Function returned a non-2xx status code', context: { json: async () => ({ error }) } } })

  it.each([
    ['access-lapsed', 'pt', 'Reativar assinatura', /já acabou ou acaba hoje.*assine de novo\.$/],
    ['access-lapsed', 'en', 'Reactivate subscription', /is over or ends today.*subscribe again\.$/],
    ['access-lapsed', 'es', 'Reactivar suscripción', /ya terminó o termina hoy.*suscríbete de nuevo\.$/],
    ['access-lifetime', 'pt', 'Reativar assinatura', /^Seu acesso é vitalício/],
    ['access-lifetime', 'en', 'Reactivate subscription', /^Your access is for life/],
    ['access-lifetime', 'es', 'Reactivar suscripción', /^Tu acceso es vitalicio/],
  ] as const)('explains %s in %s without its code, and drops the button', async (code, lang, name, text) => {
    setLang(lang)
    server.invoke.mockResolvedValueOnce(refusal(code))
    const read = vi.fn()
    function Page() {
      const [stale, setStale] = useState(true)
      return drawer({
        paid: stale, subscriptionReactivatable: stale,
        refreshProfile: async () => { read(); setStale(false); return false },
      })
    }
    render(<Page />)
    fireEvent.click(await screen.findByRole('button', { name }))
    expect(await screen.findByText(text)).toBeTruthy()
    expect(document.body.textContent).not.toContain(code)
    expect(read).toHaveBeenCalledOnce()
    expect(screen.queryByRole('button', { name })).toBeNull()
  })

  const DAY = 86_400_000
  const inDays = (days: number) => new Date(Date.now() + days * DAY).toISOString()
  const askAndReadAgain = async (reread: Partial<AuthValue>, name: string) => {
    server.invoke.mockResolvedValueOnce(refusal('access-lapsed'))
    function Page() {
      const [profile, setProfile] = useState<Partial<AuthValue>>({ patron: true, patronUntil: inDays(5), paidUntil: inDays(20) })
      return drawer({ ...profile, refreshProfile: async () => { setProfile(reread); return reread.paid ?? true } })
    }
    render(<Page />)
    fireEvent.click(await screen.findByRole('button', { name }))
    return (await screen.findByText(/reativar essa assinatura|dá para reativar|be reactivated|se puede reactivar/)).textContent
  }

  it.each([
    ['pt', 'Reativar assinatura', 'Seu período de Patrono já acabou ou acaba hoje, então não dá para reativar essa assinatura. Seus dias de Membro continuam valendo.'],
    ['en', 'Reactivate subscription', 'Your Patron period is over or ends today, so this subscription can\'t be reactivated. Your Member days continue.'],
    ['es', 'Reactivar suscripción', 'Tu período de Patrono ya terminó o termina hoy, así que no se puede reactivar esta suscripción. Tus días de Miembro continúan.'],
  ] as const)('says in %s that only the Patrono is over while Membro days are left', async (lang, name, text) => {
    setLang(lang)
    expect(await askAndReadAgain({ paid: true, patron: false, patronUntil: inDays(-3), paidUntil: inDays(20) }, name)).toBe(text)
  })

  it.each([
    ['has no end', null],
    ['is for life', '2999-12-31T00:00:00Z'],
  ])('says the same when the Membro access %s', async (_case, paidUntil) => {
    expect(await askAndReadAgain({ paid: true, patron: false, patronUntil: inDays(-3), paidUntil }, 'Reativar assinatura')).toMatch(/Seus dias de Membro continuam valendo\.$/)
  })

  it.each([
    ['no access is left', { paid: false, patron: false, patronUntil: inDays(-3), paidUntil: inDays(-3) }],
    ['the account is not paid, whatever its dates', { paid: false, patron: false, patronUntil: inDays(-3), paidUntil: inDays(20) }],
    ['the Membro access ends today too', { paid: true, patron: false, patronUntil: inDays(-3), paidUntil: new Date().toISOString() }],
    ['the Patrono is for life', { paid: true, patron: true, patronUntil: '2999-12-31T00:00:00Z', paidUntil: inDays(20) }],
    ['there was no Patrono', { paid: true, patron: false, patronUntil: null, paidUntil: inDays(20) }],
    ['the profile could not be read again', { paid: true, patron: true, patronUntil: inDays(5), paidUntil: inDays(20) }],
  ] as [string, Partial<AuthValue>][])('keeps the general sentence when %s', async (_case, reread) => {
    expect(await askAndReadAgain(reread, 'Reativar assinatura')).toMatch(/^O período pago dessa assinatura já acabou ou acaba hoje.*assine de novo\.$/)
  })
})

// App.tsx renders `{accountOpen && <AccountModal … />}`: closing the drawer unmounts it.
describe('the drawer closed before the answer', () => {
  const ok = { data: { ok: true }, error: null }

  it('reads the profile once, and no longer offers to reactivate when it opens again', async () => {
    const reply = Promise.withResolvers<unknown>()
    server.invoke.mockReturnValueOnce(reply.promise)
    const read = vi.fn()
    const isSessionCurrent = () => true
    function App({ accountOpen }: { accountOpen: boolean }) {
      const [subscriptionActive, setSubscriptionActive] = useState(false)
      const refreshProfile = async () => { read(); setSubscriptionActive(true); return true }
      return accountOpen && drawer({
        isSessionCurrent, refreshProfile, subscriptionActive,
        subscriptionCanceled: !subscriptionActive, subscriptionReactivatable: !subscriptionActive,
      })
    }
    const view = render(<App accountOpen />)
    fireEvent.click(await reactivate())
    await waitFor(() => expect(server.invoke).toHaveBeenCalledOnce())
    view.rerender(<App accountOpen={false} />)
    expect(screen.queryByRole('button')).toBeNull()
    await act(async () => { reply.resolve(ok) })
    expect(read).toHaveBeenCalledOnce()

    view.rerender(<App accountOpen />)
    expect(await screen.findByRole('button', { name: 'Gerenciar assinatura' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Reativar assinatura' })).toBeNull()
    expect(read).toHaveBeenCalledOnce()
  })

  it.each([
    ['another account', 'member-2'],
    ['the same account signed in again', 'member-1'],
  ])('reads and shows nothing for %s', async (_who, userId) => {
    const reply = Promise.withResolvers<unknown>()
    server.invoke.mockReturnValueOnce(reply.promise)
    const before = vi.fn(async () => true)
    const after = vi.fn(async () => true)
    let current = true
    const view = render(drawer({ refreshProfile: before, isSessionCurrent: () => current }))
    fireEvent.click(await reactivate())
    await waitFor(() => expect(server.invoke).toHaveBeenCalledOnce())
    view.unmount()
    current = false
    server.stored = { id: userId, token: 'second' }
    render(drawer({ userId, refreshProfile: after, isSessionCurrent: () => true }))
    await act(async () => { reply.resolve(ok) })
    expect(before).not.toHaveBeenCalled()
    expect(after).not.toHaveBeenCalled()
    expect(document.body.textContent).not.toMatch(/Assinatura reativada|Não consegui reativar/)
    expect((await reactivate()).disabled).toBe(false)
  })

  it('does not read the profile after a refusal', async () => {
    const reply = Promise.withResolvers<unknown>()
    server.invoke.mockReturnValueOnce(reply.promise)
    const refreshProfile = vi.fn(async () => true)
    const view = render(drawer({ refreshProfile, isSessionCurrent: () => true }))
    fireEvent.click(await reactivate())
    await waitFor(() => expect(server.invoke).toHaveBeenCalledOnce())
    view.unmount()
    await act(async () => { reply.resolve({ data: null, error: { message: 'refused' } }) })
    expect(refreshProfile).not.toHaveBeenCalled()
  })
})

describe('the Stripe portal', () => {
  const portal = `${location.href.split('#')[0]}#stripe-portal`
  const MANAGE = 'Gerenciar / cancelar assinatura'
  const manage = () => screen.findByRole<HTMLButtonElement>('button', { name: MANAGE })
  const stripeDrawer = (overrides: Partial<AuthValue> = {}) => drawer({
    provider: 'stripe', subscriptionActive: true, subscriptionCanceled: false, subscriptionReactivatable: false, ...overrides,
  }, true, {})

  beforeEach(() => { server.invoke.mockResolvedValue({ data: { url: portal }, error: null }) })
  afterEach(() => { history.replaceState(null, '', location.pathname) })

  it('opens with the token of the session on screen', async () => {
    const reply = Promise.withResolvers<unknown>()
    server.invoke.mockReturnValueOnce(reply.promise)
    render(stripeDrawer())
    fireEvent.click(await manage())
    expect((await screen.findByRole<HTMLButtonElement>('button', { name: 'Abrindo…' })).disabled).toBe(true)
    await act(async () => { reply.resolve({ data: { url: portal }, error: null }) })
    expect(location.href).toBe(portal)
    expect(server.invoke).toHaveBeenCalledExactlyOnceWith('create-portal', {
      body: { origin: location.origin }, headers: { Authorization: 'Bearer first' },
    })
    expect((await manage()).disabled).toBe(false)
  })

  it('refuses a different stored account before the auth event arrives', async () => {
    render(stripeDrawer())
    const button = await manage()
    server.stored = { id: 'member-2', token: 'second' }
    fireEvent.click(button)
    expect(await screen.findByText(/^Não consegui abrir o gerenciamento agora\./)).toBeTruthy()
    expect(server.invoke).not.toHaveBeenCalled()
    expect(location.href).not.toBe(portal)
    expect((await manage()).disabled).toBe(false)
  })

  it.each([
    ['member-2', 'answer', { data: { url: portal }, error: null }],
    ['member-1', 'answer', { data: { url: portal }, error: null }],
    ['member-2', 'refusal', { data: null, error: { message: 'refused' } }],
  ])('keeps out of the new session for %s a late %s', async (userId, _kind, late) => {
    const reply = Promise.withResolvers<unknown>()
    server.invoke.mockReturnValueOnce(reply.promise)
    let current = true
    const view = render(stripeDrawer({ isSessionCurrent: () => current }))
    fireEvent.click(await manage())
    await waitFor(() => expect(server.invoke).toHaveBeenCalledOnce())
    current = false
    server.stored = { id: userId, token: 'second' }
    view.rerender(stripeDrawer({ userId, isSessionCurrent: () => true }))
    expect((await manage()).disabled).toBe(false)
    await act(async () => { reply.resolve(late) })
    expect(location.href).not.toBe(portal)
    expect(document.body.textContent).not.toMatch(/Não consegui abrir/)
    expect((await manage()).disabled).toBe(false)
  })
})

// A running request disables its button, and the browser drops the focus to the page.
describe('the focus after a request of the drawer', () => {
  async function answerAfterLosingFocus(button: HTMLButtonElement, answer: unknown) {
    const reply = Promise.withResolvers<unknown>()
    server.invoke.mockReturnValueOnce(reply.promise)
    button.focus()
    fireEvent.click(button)
    await waitFor(() => expect(server.invoke).toHaveBeenCalledOnce())
    expect(button.disabled).toBe(true)
    loseFocus()
    await act(async () => { reply.resolve(answer) })
  }
  const refused = { data: null, error: { message: 'refused' } }

  it('returns to "Reativar assinatura" after an error', async () => {
    render(drawer())
    await answerAfterLosingFocus(await reactivate(), refused)
    expect(await screen.findByText(/^Não consegui reativar agora\./)).toBeTruthy()
    expect(document.activeElement).toBe(await reactivate())
  })

  it('goes to the result when reactivating takes the button away', async () => {
    function Page() {
      const [reactivatable, setReactivatable] = useState(true)
      return drawer({
        subscriptionReactivatable: reactivatable, provider: reactivatable ? 'asaas' : null,
        refreshProfile: async () => { setReactivatable(false); return true },
      }, true, {})
    }
    render(<Page />)
    await answerAfterLosingFocus(await reactivate(), { data: { ok: true }, error: null })
    expect(screen.queryByRole('button', { name: 'Reativar assinatura' })).toBeNull()
    expect(document.activeElement?.textContent).toMatch(DONE)
  })

  it('returns to "Gerenciar / cancelar assinatura" when the portal does not open', async () => {
    render(drawer({ provider: 'stripe', subscriptionActive: true, subscriptionReactivatable: false }, true, {}))
    const button = await screen.findByRole<HTMLButtonElement>('button', { name: 'Gerenciar / cancelar assinatura' })
    await answerAfterLosingFocus(button, refused)
    expect(document.activeElement).toBe(button)
  })
})
