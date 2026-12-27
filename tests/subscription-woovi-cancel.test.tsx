// @vitest-environment jsdom
//
// "Cancelar mesmo assim" on Minha assinatura for a PIX Automático (Woovi) renewal bought on the
// website, through the real billing code (billing.ts, wooviBilling.ts, membershipManage.ts). Only the
// network (Supabase) and the platform are fake. A store build sells nothing outside the store, but
// stopping a website renewal sells nothing: the app reaches woovi-cancel and says what the website
// says, and the page it shows next offers nothing to buy.
import './dom-setup'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'

import { AuthCtx, type AuthValue } from '../src/authContext'
import { Subscription } from '../src/screens/Subscription'
import { setLang } from '../src/i18n'
import { loseFocus } from './lostFocus'

const server = vi.hoisted(() => ({
  /** profiles.woovi_canceled, which woovi-cancel sets. */
  wooviCanceled: false,
  /** What woovi-cancel answers with when it fails, or null when it cancels. */
  cancelError: null as string | null,
  stored: { id: 'member-1', token: 'first' },
  invoke: vi.fn(),
  rpc: vi.fn(),
}))

// `ios` and `android` are the store builds (VITE_NATIVE_APP=1 on a device): isNativeExperience() is
// true and nativeStoreProvider() names the store.
const platformMocks = vi.hoisted(() => ({ platform: 'web' as 'web' | 'ios' | 'android' }))

vi.mock('../src/native', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/native')>(),
  isNativeExperience: () => platformMocks.platform !== 'web',
  nativeStoreProvider: () => platformMocks.platform === 'ios' ? 'apple' : platformMocks.platform === 'android' ? 'google' : null,
}))

vi.mock('../src/nativeBilling', () => ({
  manageNativeSubscription: vi.fn(async () => ({ ok: true })),
  nativeBillingConfigured: () => platformMocks.platform !== 'web',
  nativePatronBillingConfigured: () => platformMocks.platform === 'ios',
  startNativeCheckout: vi.fn(async () => ({ ok: true })),
}))

// No rail of the website offers the move back to Membro today. The tests of that flow open it here.
const planSwitch = vi.hoisted(() => ({ open: false }))
vi.mock('../src/membershipTiers', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/membershipTiers')>()
  return { ...actual, planSwitchOffered: (rail: Parameters<typeof actual.planSwitchOffered>[0]) => planSwitch.open || actual.planSwitchOffered(rail) }
})

vi.mock('../src/lib/supabase', () => ({
  cloudEnabled: true,
  getSupabase: async () => ({
    auth: { getSession: async () => ({ data: { session: { user: { id: server.stored.id }, access_token: server.stored.token } } }) },
    functions: { invoke: server.invoke },
    rpc: server.rpc,
  }),
}))

const PAID_UNTIL = '2026-12-04T03:00:00.000Z'

/**
 * membership_subscription_status() for this member (migration 0118). Once woovi_canceled is set, the
 * profile has no recurring rail left, so the paid month reads as a one-off that runs out.
 */
function statusRow() {
  return {
    tier: 'member',
    rail: server.wooviCanceled ? 'pix-once' : 'woovi-pix-recurring',
    lifetimeMember: false,
    lifetimePatron: false,
    renewsAt: PAID_UNTIL,
    paidUntil: PAID_UNTIL,
    patronUntil: null,
    memberSince: null,
    subscriptionActive: !server.wooviCanceled,
    subscriptionCanceled: false,
    currentPlanKey: server.wooviCanceled ? null : 'pix-recurring',
    savedMemberDays: 0,
    pendingChange: null,
    payments: [],
    gifts: [],
  }
}

function failure(code: string) {
  return { data: null, error: { context: { json: async () => ({ error: code }) } } }
}

function authValue(overrides: Partial<AuthValue> = {}): AuthValue {
  return {
    ready: true,
    paidResolved: true,
    session: null,
    userId: 'member-1',
    email: 'member@test.local',
    isRegistered: true,
    paid: true,
    renewsAt: PAID_UNTIL,
    paidUntil: PAID_UNTIL,
    patron: false,
    patronUntil: null,
    lifetimeMember: false,
    lifetimePatron: false,
    provider: 'woovi',
    subscriptionActive: true,
    subscriptionCanceled: false,
    discordId: null,
    displayName: 'Jogador',
    displayNameChangedAt: null,
    cloudEnabled: true,
    wakeAuth: () => {},
    signInWithEmail: async () => ({ ok: true }),
    verifyEmailCode: async () => ({ ok: true }),
    signInWithGoogle: async () => ({ ok: false }),
    signInWithApple: async () => ({ ok: false }),
    signOut: async () => {},
    deleteAccount: async () => ({ ok: false }),
    refreshProfile: async () => true,
    updateDisplayName: async () => ({ ok: false }),
    ...overrides,
  } as AuthValue
}

function page(auth: Partial<AuthValue>) {
  return (
    <AuthCtx.Provider value={authValue(auth)}>
      <Subscription onBack={() => {}} onSignIn={() => {}} onBenefits={() => {}} onCheckoutPlan={() => {}} />
    </AuthCtx.Provider>
  )
}

function renderPage(auth: Partial<AuthValue> = {}) {
  return render(page(auth))
}

async function cancelAnyway() {
  fireEvent.click(await screen.findByRole('button', { name: 'Cancelar assinatura' }))
  fireEvent.click(screen.getByRole('button', { name: 'Cancelar mesmo assim' }))
}

const statusReads = () => server.rpc.mock.calls.filter(([name]) => name === 'membership_subscription_status').length

const PLATFORMS = [['the website', 'web'], ['the iOS app', 'ios'], ['the Android app', 'android']] as const
const APPS = PLATFORMS.filter(([, platform]) => platform !== 'web')

beforeEach(() => {
  setLang('pt')
  vi.clearAllMocks()
  platformMocks.platform = 'web'
  planSwitch.open = false
  server.stored = { id: 'member-1', token: 'first' }
  server.wooviCanceled = false
  server.cancelError = null
  server.rpc.mockImplementation(async (name: string) => name === 'membership_subscription_status'
    ? { data: statusRow(), error: null }
    : { data: null, error: { message: `${name} is not part of this test` } })
  server.invoke.mockImplementation(async (name: string) => {
    if (name !== 'woovi-cancel') return failure(`${name}-is-not-part-of-this-test`)
    if (server.cancelError) return failure(server.cancelError)
    server.wooviCanceled = true
    return { data: { ok: true, canceled: true }, error: null }
  })
})

describe('cancelling a website PIX Automático renewal on Minha assinatura', () => {
  it.each(PLATFORMS)('cancels it from %s through woovi-cancel', async (_where, platform) => {
    platformMocks.platform = platform
    const refreshProfile = vi.fn(async () => true)
    renderPage({ refreshProfile })
    expect(await screen.findByText(/^Renova em /)).toBeTruthy()

    await cancelAnyway()
    expect(await screen.findByText('Renovação cancelada. Seu acesso continua até a data já paga.')).toBeTruthy()
    expect(server.invoke.mock.calls).toEqual([['woovi-cancel', { body: {}, headers: { Authorization: 'Bearer first' } }]])
    expect(server.wooviCanceled).toBe(true)
    expect(refreshProfile).toHaveBeenCalledOnce()

    // The page reads the account again: the paid month runs out, nothing renews, nothing to cancel.
    await waitFor(() => expect(statusReads()).toBe(2))
    expect(await screen.findByText(/^Vence em /)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Cancelar assinatura' })).toBeNull()
  })

  it.each(APPS)('offers nothing to buy after the cancel in %s', async (_where, platform) => {
    platformMocks.platform = platform
    renderPage()
    await cancelAnyway()
    await screen.findByText(/^Vence em /)

    // Only the way back is left: no reactivate, no subscribe again, no Pix, no plans.
    expect(screen.getAllByRole('button').map((button) => button.textContent)).toEqual(['← voltar'])
    expect(screen.getByRole('status').textContent).toBe('Renovação cancelada. Seu acesso continua até a data já paga.')
    // Nor a word about a Pix or a website price anywhere on the page.
    expect(document.body.textContent).not.toMatch(/pix|R\$/i)
    expect(server.invoke.mock.calls).toEqual([['woovi-cancel', { body: {}, headers: { Authorization: 'Bearer first' } }]])
  })

  it.each(PLATFORMS)('keeps the cancel step open with the usual error when woovi-cancel fails, from %s', async (_where, platform) => {
    platformMocks.platform = platform
    server.cancelError = 'woovi-cancel-failed'
    renderPage()
    await cancelAnyway()

    expect(await screen.findByText('Não consegui abrir o cancelamento agora.')).toBeTruthy()
    expect(server.invoke.mock.calls).toEqual([['woovi-cancel', { body: {}, headers: { Authorization: 'Bearer first' } }]])
    expect(screen.getByRole('button', { name: 'Cancelar mesmo assim' })).toBeTruthy()
    expect(statusReads()).toBe(1)
  })
})

describe('the session that opens the cancellation', () => {
  it('refuses a different stored account before the auth event arrives', async () => {
    const refreshProfile = vi.fn(async () => true)
    renderPage({ refreshProfile })
    fireEvent.click(await screen.findByRole('button', { name: 'Cancelar assinatura' }))
    server.stored = { id: 'member-2', token: 'second' }
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar mesmo assim' }))
    await screen.findByRole('status')
    expect(server.invoke).not.toHaveBeenCalled()
    expect(refreshProfile).not.toHaveBeenCalled()
    expect(screen.getByText('Não consegui abrir o cancelamento agora.')).toBeTruthy()
  })

  it('uses the refreshed token once when the member confirms twice', async () => {
    renderPage()
    fireEvent.click(await screen.findByRole('button', { name: 'Cancelar assinatura' }))
    server.stored.token = 'renewed'
    const confirm = screen.getByRole('button', { name: 'Cancelar mesmo assim' })
    act(() => { confirm.click(); confirm.click() })
    await screen.findByText(/^Renovação cancelada/)
    expect(server.invoke).toHaveBeenCalledExactlyOnceWith('woovi-cancel', {
      body: {}, headers: { Authorization: 'Bearer renewed' },
    })
  })
})

it.each(['member-2', 'member-1'])('keeps a late reply out of the new session for %s', async (userId) => {
  const reply = Promise.withResolvers<unknown>()
  const refreshProfile = vi.fn(async () => true)
  server.invoke.mockReturnValueOnce(reply.promise)
  let current = true
  const view = renderPage({ refreshProfile, isSessionCurrent: () => current })
  await cancelAnyway()
  await waitFor(() => expect(server.invoke).toHaveBeenCalledOnce())
  current = false
  server.stored = { id: userId, token: 'second' }
  view.rerender(page({ userId, isSessionCurrent: () => true }))
  fireEvent.click(await screen.findByRole('button', { name: 'Cancelar assinatura' }))
  const confirm = screen.getByRole('button', { name: 'Cancelar mesmo assim' }) as HTMLButtonElement
  expect(confirm.disabled).toBe(false)
  const next = Promise.withResolvers<unknown>()
  server.invoke.mockReturnValueOnce(next.promise)
  fireEvent.click(confirm)
  await waitFor(() => expect(server.invoke).toHaveBeenCalledTimes(2))
  await act(async () => { reply.resolve({ data: { ok: true }, error: null }) })
  expect(screen.queryByRole('status')).toBeNull()
  expect(confirm.disabled).toBe(true)
  expect(refreshProfile).not.toHaveBeenCalled()
  expect(statusReads()).toBe(2)
  await act(async () => { next.resolve(failure('woovi-cancel-failed')) })
  expect(confirm.disabled).toBe(false)
  expect(screen.getByText('Não consegui abrir o cancelamento agora.')).toBeTruthy()
})

// App.tsx renders the page only while its screen is shown: leaving it unmounts it.
describe('the page left before the answer', () => {
  it.each([
    ['reads the profile once', true, true, 1],
    ['does not read the profile after a refusal', true, false, 0],
    ['does not read the profile once the session changed', false, true, 0],
  ])('%s', async (_what, sameSession, success, reads) => {
    const reply = Promise.withResolvers<unknown>()
    server.invoke.mockReturnValueOnce(reply.promise)
    const refreshProfile = vi.fn(async () => true)
    let current = true
    const view = renderPage({ refreshProfile, isSessionCurrent: () => current })
    await cancelAnyway()
    await waitFor(() => expect(server.invoke).toHaveBeenCalledOnce())
    view.unmount()
    current = sameSession
    await act(async () => { reply.resolve(success ? { data: { ok: true, canceled: true }, error: null } : failure('woovi-cancel-failed')) })
    expect(refreshProfile).toHaveBeenCalledTimes(reads)
    expect(statusReads()).toBe(1)
  })

  it('shows nothing of the previous account to the next one', async () => {
    const reply = Promise.withResolvers<unknown>()
    server.invoke.mockReturnValueOnce(reply.promise)
    const before = vi.fn(async () => true)
    const after = vi.fn(async () => true)
    let current = true
    const view = renderPage({ refreshProfile: before, isSessionCurrent: () => current })
    await cancelAnyway()
    await waitFor(() => expect(server.invoke).toHaveBeenCalledOnce())
    view.unmount()
    current = false
    server.stored = { id: 'member-2', token: 'second' }
    renderPage({ userId: 'member-2', refreshProfile: after, isSessionCurrent: () => true })
    expect(await screen.findByText(/^Renova em /)).toBeTruthy()
    await act(async () => { reply.resolve({ data: { ok: true, canceled: true }, error: null }) })
    expect(before).not.toHaveBeenCalled()
    expect(after).not.toHaveBeenCalled()
    expect(screen.queryByRole('status')).toBeNull()
    expect(statusReads()).toBe(2)
  })
})

describe('undoing the move back to Membro', () => {
  const pending = () => ({ ...statusRow(), tier: 'patron', patronUntil: PAID_UNTIL, pendingChange: { kind: 'downgrade-member', effectiveAt: PAID_UNTIL } })
  const undone = () => ({ data: { ok: true, status: { ...pending(), pendingChange: null } }, error: null })
  const patron: Partial<AuthValue> = { patron: true, patronUntil: PAID_UNTIL }
  const undoButton = () => screen.findByRole<HTMLButtonElement>('button', { name: 'desfazer' })
  beforeEach(() => {
    server.rpc.mockImplementation(async () => ({ data: pending(), error: null }))
  })

  it('sends one request with the token of the session on screen', async () => {
    server.invoke.mockImplementation(async () => undone())
    renderPage(patron)
    const undo = await undoButton()
    act(() => { undo.click(); undo.click() })
    expect(await screen.findByText('Desfeito. Você segue Patrono.')).toBeTruthy()
    expect(server.invoke).toHaveBeenCalledExactlyOnceWith('membership-manage', {
      body: { action: 'cancel_downgrade' }, headers: { Authorization: 'Bearer first' },
    })
    expect(screen.queryByRole('button', { name: 'desfazer' })).toBeNull()
  })

  it('refuses a different stored account before the auth event arrives', async () => {
    renderPage(patron)
    const undo = await undoButton()
    server.stored = { id: 'member-2', token: 'second' }
    fireEvent.click(undo)
    expect(await screen.findByText('Não consegui desfazer agora.')).toBeTruthy()
    expect(server.invoke).not.toHaveBeenCalled()
  })

  it.each(['member-2', 'member-1'])('keeps a late reply out of the new session for %s', async (userId) => {
    const reply = Promise.withResolvers<unknown>()
    server.invoke.mockReturnValueOnce(reply.promise)
    let current = true
    const view = renderPage({ ...patron, isSessionCurrent: () => current })
    fireEvent.click(await undoButton())
    await waitFor(() => expect(server.invoke).toHaveBeenCalledOnce())
    current = false
    server.stored = { id: userId, token: 'second' }
    view.rerender(page({ ...patron, userId, isSessionCurrent: () => true }))
    await waitFor(() => expect(statusReads()).toBe(2))
    expect((await undoButton()).disabled).toBe(false)
    await act(async () => { reply.resolve(undone()) })
    expect(screen.queryByText('Desfeito. Você segue Patrono.')).toBeNull()
    expect((await undoButton()).disabled).toBe(false)
    expect(statusReads()).toBe(2)
  })
})

// A running request disables its button, and the browser drops the focus to the page.
describe('the focus after a request on Minha assinatura', () => {
  const patronRow = (pendingChange: unknown) => ({ ...statusRow(), tier: 'patron', patronUntil: PAID_UNTIL, pendingChange })
  const downgrade = { kind: 'downgrade-member', effectiveAt: PAID_UNTIL }
  const patron: Partial<AuthValue> = { patron: true, patronUntil: PAID_UNTIL }
  const focused = () => document.activeElement?.textContent

  /** Clicks `button` and answers its request once the browser dropped the focus. */
  async function answerAfterLosingFocus(button: HTMLElement, answer: unknown) {
    const reply = Promise.withResolvers<unknown>()
    server.invoke.mockReturnValueOnce(reply.promise)
    button.focus()
    fireEvent.click(button)
    await waitFor(() => expect(server.invoke).toHaveBeenCalledOnce())
    expect((button as HTMLButtonElement).disabled).toBe(true)
    loseFocus()
    await act(async () => { reply.resolve(answer) })
  }

  async function openCancelStep() {
    fireEvent.click(await screen.findByRole('button', { name: 'Cancelar assinatura' }))
    return screen.getByRole('button', { name: 'Cancelar mesmo assim' })
  }

  it('returns to the cancel button after an error', async () => {
    renderPage()
    await answerAfterLosingFocus(await openCancelStep(), failure('woovi-cancel-failed'))
    expect(await screen.findByText('Não consegui abrir o cancelamento agora.')).toBeTruthy()
    expect(focused()).toBe('Cancelar mesmo assim')
  })

  it('goes to the result as soon as the plan is cancelled, before the account is read again', async () => {
    const read = Promise.withResolvers<boolean>()
    renderPage({ refreshProfile: () => read.promise })
    await answerAfterLosingFocus(await openCancelStep(), { data: { ok: true, canceled: true }, error: null })
    expect(focused()).toBe('Renovação cancelada. Seu acesso continua até a data já paga.')
    await act(async () => { read.resolve(true) })
    expect(focused()).toBe('Renovação cancelada. Seu acesso continua até a data já paga.')
  })

  it.each([
    ['the button after an error', failure('refused'), 'desfazer'],
    ['the result once it is undone', { data: { ok: true, status: patronRow(null) }, error: null }, 'Desfeito. Você segue Patrono.'],
  ])('goes to %s of the move back to Membro', async (_where, answer, place) => {
    server.rpc.mockImplementation(async () => ({ data: patronRow(downgrade), error: null }))
    renderPage(patron)
    await answerAfterLosingFocus(await screen.findByRole('button', { name: 'desfazer' }), answer)
    expect(focused()).toBe(place)
  })

  it('goes to the result once the move back to Membro is scheduled', async () => {
    planSwitch.open = true
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    server.rpc.mockImplementation(async () => ({ data: patronRow(null), error: null }))
    renderPage(patron)
    await answerAfterLosingFocus(
      await screen.findByRole('button', { name: 'Voltar para Membro no fim do ciclo' }),
      { data: { ok: true, action: 'scheduled', status: patronRow(downgrade) }, error: null },
    )
    expect(focused()).toBe('Combinado. Você volta a Membro no fim do ciclo.')
  })

  it('stays where the player moved it meanwhile', async () => {
    renderPage()
    const button = await openCancelStep()
    const reply = Promise.withResolvers<unknown>()
    server.invoke.mockReturnValueOnce(reply.promise)
    fireEvent.click(button)
    await waitFor(() => expect(server.invoke).toHaveBeenCalledOnce())
    screen.getByRole('button', { name: '← voltar' }).focus()
    await act(async () => { reply.resolve(failure('woovi-cancel-failed')) })
    expect(focused()).toBe('← voltar')
  })
})
