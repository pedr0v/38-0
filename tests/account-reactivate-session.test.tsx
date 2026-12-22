// @vitest-environment jsdom
//
// "Reativar assinatura" in the account drawer, through the real billing code: the request belongs to
// the session on screen, and so does its answer. Only the network (Supabase) is fake.
import './dom-setup'
import { beforeEach, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'

import { AuthCtx, type AuthValue } from '../src/authContext'
import { AccountModal } from '../src/components/AccountModal'
import { setLang } from '../src/i18n'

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

function drawer(overrides: Partial<AuthValue> = {}, open = true) {
  const auth = {
    ready: true, paidResolved: true, membershipReady: true, session: null, userId: 'member-1', email: 'member@test.local',
    isRegistered: true, paid: true, renewsAt: PAID_UNTIL, paidUntil: PAID_UNTIL, patron: false, patronUntil: null,
    lifetimeMember: false, lifetimePatron: false, provider: 'asaas', subscriptionActive: false, subscriptionCanceled: true,
    subscriptionReactivatable: true, discordId: null, displayName: 'Jogador', displayNameChangedAt: null,
    favoriteClub: 'flamengo', favoriteClubPrompted: true, cloudEnabled: true, wakeAuth: () => {},
    refreshProfile: async () => true, ...overrides,
  } as AuthValue
  return <AuthCtx.Provider value={auth}><AccountModal open={open} onClose={() => {}} onManageSubscription={() => {}} /></AuthCtx.Provider>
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

it('still reads the profile when the drawer closes before the answer', async () => {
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
  view.rerender(drawer({ refreshProfile, isSessionCurrent }, false))
  await act(async () => { reply.resolve({ data: { ok: true }, error: null }) })
  expect(refreshProfile).toHaveBeenCalledOnce()
})
