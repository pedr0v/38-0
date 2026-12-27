// @vitest-environment jsdom
//
// The three account questions that used to be a bare confirm() of the browser: cancel the
// membership and delete the account (the account drawer), and go back to Member (Minha assinatura).
// In the app shell each one is the confirmation sheet; with the shell off it is still the browser's
// confirm(). Every way out but the confirm button calls no server and leaves the drawer open.
import './dom-setup'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const harness = vi.hoisted(() => ({
  nativeBilling: false,
  offline: false,
  sheets: [] as [string, string | undefined][],
  manageSubscription: vi.fn(),
  scheduleDowngrade: vi.fn(),
  fetchSubscriptionStatus: vi.fn(),
}))
vi.mock('../src/lib/supabase', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/lib/supabase')>(),
  cloudEnabled: false,
  getSupabase: () => null,
}))
vi.mock('../src/shellEvents', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/shellEvents')>(),
  trackSheetOpen: (sheet: string, surface?: string) => { harness.sheets.push([sheet, surface]) },
}))
vi.mock('../src/analytics', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/analytics')>(),
  trackEvent: vi.fn(),
  trackPosthogEvent: vi.fn(),
}))
vi.mock('../src/billing', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/billing')>(),
  manageSubscription: harness.manageSubscription,
}))
vi.mock('../src/nativeBilling', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/nativeBilling')>(),
  nativeBillingConfigured: () => harness.nativeBilling,
}))
vi.mock('../src/network', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/network')>(),
  nativeOffline: () => harness.offline,
}))
vi.mock('../src/membershipManage', () => ({
  fetchSubscriptionStatus: harness.fetchSubscriptionStatus,
  scheduleDowngrade: harness.scheduleDowngrade,
  cancelDowngrade: vi.fn(),
}))
// No rail of the website offers the move back to Membro today. Its question and its request stay tested here.
vi.mock('../src/membershipTiers', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/membershipTiers')>(),
  planSwitchOffered: () => true,
}))
vi.mock('../src/accountPlayerSnapshot', () => ({
  loadAccountPlayerSnapshot: vi.fn(async () => ({ profile: null, series: null, titles: null, passport: null, passLevel: null })),
  forgetAccountPlayerSnapshots: vi.fn(),
}))

import { accountDeletionFailure, accountDeletionQuestion } from '../src/accountDeletion'
import { AppShellProvider } from '../src/appShell'
import { AuthCtx, type AuthValue } from '../src/authContext'
import { AccountModal } from '../src/components/AccountModal'
import { ConfirmSheetHost } from '../src/components/ConfirmSheet'
import { OverlaySheet } from '../src/components/OverlaySheet'
import { setLang, type Lang } from '../src/i18n'
import type { SubscriptionStatus } from '../src/membershipTiers'
import { NATIVE_BACK_REQUEST } from '../src/native'
import { Subscription } from '../src/screens/Subscription'
import { showNotice } from '../src/confirm'
import { useConfirmedAction } from '../src/useConfirmedAction'
import { loseFocus } from './lostFocus'
import { StrictMode, type ReactNode } from 'react'

const deleteAccount = vi.fn()
const onClose = vi.fn()

function account(over: Partial<AuthValue> = {}): AuthValue {
  return {
    ready: true,
    paidResolved: true,
    session: null,
    userId: 'user-1',
    email: 'player@test.local',
    isRegistered: true,
    paid: true,
    renewsAt: '2031-10-27T12:00:00Z',
    paidUntil: '2031-10-27T12:00:00Z',
    patron: false,
    patronUntil: null,
    lifetimeMember: false,
    lifetimePatron: false,
    provider: 'asaas',
    subscriptionActive: true,
    subscriptionCanceled: false,
    discordId: null,
    displayName: 'Jogador',
    displayNameChangedAt: null,
    favoriteClub: 'flamengo',
    favoriteClubPrompted: true,
    cloudEnabled: true,
    wakeAuth: () => {},
    signInWithEmail: async () => ({ ok: true }),
    verifyEmailCode: async () => ({ ok: true }),
    signInWithGoogle: async () => ({ ok: false }),
    signInWithApple: async () => ({ ok: false }),
    signOut: async () => {},
    deleteAccount,
    refreshProfile: async () => false,
    updateDisplayName: async () => ({ ok: true, nextDisplayNameChangeAt: null }),
    setFavoriteClub: async () => ({ ok: true }),
    ...over,
  } as AuthValue
}

const patronStatus = {
  tier: 'patron',
  rail: 'asaas-card',
  lifetimeMember: false,
  lifetimePatron: false,
  renewsAt: '2031-11-04T00:00:00.000Z',
  paidUntil: '2031-11-04T00:00:00.000Z',
  patronUntil: '2031-11-04T00:00:00.000Z',
  memberSince: null,
  subscriptionActive: true,
  subscriptionCanceled: false,
  currentPlanKey: 'patron-monthly',
  savedMemberDays: 0,
  pendingChange: null,
  payments: [],
  gifts: [],
} as SubscriptionStatus

type Copy = { opener: string; title: string; text: string; yes: string; no: string }
interface Question {
  name: string
  screen: 'drawer' | 'subscription'
  danger: boolean
  surface: string
  server: ReturnType<typeof vi.fn>
  copy: Record<Lang, Copy>
}

const QUESTIONS: Question[] = [
  {
    name: 'cancel the membership',
    screen: 'drawer',
    danger: true,
    surface: 'account_cancel',
    server: harness.manageSubscription,
    copy: {
      pt: { opener: 'Cancelar assinatura', title: 'Cancelar sua assinatura de membro?', text: 'Você segue membro até o fim do período pago.', yes: 'Cancelar assinatura', no: 'Manter assinatura' },
      en: { opener: 'Cancel subscription', title: 'Cancel your membership?', text: 'You stay a member until the end of the paid period.', yes: 'Cancel subscription', no: 'Keep subscription' },
      es: { opener: 'Cancelar suscripción', title: '¿Cancelar tu membresía?', text: 'Sigues siendo miembro hasta el fin del período pagado.', yes: 'Cancelar suscripción', no: 'Mantener suscripción' },
    },
  },
  {
    name: 'delete the account',
    screen: 'drawer',
    danger: true,
    surface: 'account_delete',
    server: deleteAccount,
    copy: {
      pt: { opener: 'Apagar conta', title: 'Apagar sua conta e sala de troféus do 38-0?', text: 'Essa ação não cancela assinaturas ativas nos provedores de pagamento.', yes: 'Apagar conta', no: 'Cancelar' },
      en: { opener: 'Delete account', title: 'Delete your 38-0 account and trophy room?', text: 'This does not cancel active subscriptions with payment providers.', yes: 'Delete account', no: 'Cancel' },
      es: { opener: 'Borrar cuenta', title: '¿Borrar tu cuenta y sala de trofeos de 38-0?', text: 'Esto no cancela suscripciones activas con proveedores de pago.', yes: 'Borrar cuenta', no: 'Cancelar' },
    },
  },
  {
    name: 'go back to Member',
    screen: 'subscription',
    danger: false,
    surface: 'subscription_downgrade',
    server: harness.scheduleDowngrade,
    copy: {
      pt: { opener: 'Voltar para Membro no fim do ciclo', title: 'Voltar para Membro quando o Patrono atual acabar?', text: 'Você segue Patrono até lá.', yes: 'Voltar para Membro', no: 'Continuar Patrono' },
      en: { opener: 'Go back to Member at the end of the cycle', title: 'Go back to Member when the current Patron period ends?', text: 'You stay a Patron until then.', yes: 'Go back to Member', no: 'Stay a Patron' },
      es: { opener: 'Volver a Miembro al final del ciclo', title: '¿Volver a Miembro cuando termine el Patrono actual?', text: 'Sigues siendo Patrono hasta entonces.', yes: 'Volver a Miembro', no: 'Seguir como Patrono' },
    },
  },
]

function tree(question: Question, auth: AuthValue, shell: boolean) {
  return (
    <AuthCtx.Provider value={auth}>
      <AppShellProvider value={shell}>
        {question.screen === 'drawer'
          ? <AccountModal open onClose={onClose} />
          : <Subscription onBack={() => {}} onSignIn={() => {}} onBenefits={() => {}} onCheckoutPlan={() => {}} />}
        <ConfirmSheetHost />
      </AppShellProvider>
    </AuthCtx.Provider>
  )
}

const authOf = (question: Question, over: Partial<AuthValue> = {}) =>
  account(question.screen === 'subscription' ? { patron: true, patronUntil: '2031-11-04T00:00:00.000Z', ...over } : over)

async function mount(question: Question, { shell = true, lang = 'pt' as Lang, auth = {} as Partial<AuthValue> } = {}) {
  setLang(lang)
  const view = render(tree(question, authOf(question, auth), shell))
  const opener = await screen.findByRole('button', { name: question.copy[lang].opener }) as HTMLButtonElement
  return { ...view, opener }
}

const sheet = () => document.querySelector<HTMLElement>('.confirm-sheet')
const openSheet = async (name: string) => await screen.findByRole('dialog', { name }) as HTMLElement
/** Lets an answered question and what follows it run. */
const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 0)) })

beforeEach(() => {
  vi.clearAllMocks()
  harness.nativeBilling = false
  harness.offline = false
  harness.sheets = []
  harness.manageSubscription.mockResolvedValue({ ok: true, canceled: true })
  harness.scheduleDowngrade.mockResolvedValue({ ok: true, action: 'scheduled', effectiveAt: null, status: null })
  harness.fetchSubscriptionStatus.mockResolvedValue(patronStatus)
  deleteAccount.mockResolvedValue({ ok: true })
})

afterEach(() => {
  vi.restoreAllMocks()
  setLang('pt')
})

describe.each(QUESTIONS)('$name', (question) => {
  const { server, danger, surface } = question
  const pt = question.copy.pt

  it.each(['pt', 'en', 'es'] as const)('asks in the sheet of the game, in %s, with the action on the button', async (lang) => {
    const browser = vi.spyOn(window, 'confirm')
    const { opener } = await mount(question, { lang })
    const copy = question.copy[lang]
    fireEvent.click(opener)
    const dialog = await openSheet(copy.title)
    expect(dialog.querySelector('.confirm-sheet-body p')?.textContent).toBe(copy.text)
    expect(within(dialog).getAllByRole('button').map((button) => button.textContent)).toEqual([copy.yes, copy.no])
    expect(within(dialog).getByRole('button', { name: copy.yes }).classList.contains('red')).toBe(danger)
    expect(harness.sheets).toEqual([['confirm', surface]])
    expect(browser).not.toHaveBeenCalled()
    expect(server).not.toHaveBeenCalled()
  })

  it(`opens with the focus on ${danger ? 'the cancel button' : 'the action'}, so a held Enter cannot ${danger ? 'drop anything' : 'skip the question'}`, async () => {
    const { opener } = await mount(question)
    opener.focus()
    fireEvent.click(opener)
    const dialog = await openSheet(pt.title)
    const focused = document.activeElement as HTMLElement
    expect(dialog.contains(focused)).toBe(true)
    expect(focused.textContent).toBe(danger ? pt.no : pt.yes)
    // The order on screen stays: the action first, then the cancel button.
    expect(within(dialog).getAllByRole('button').map((button) => button.textContent)).toEqual([pt.yes, pt.no])
    if (!danger) return
    // What a second Enter of a held key does: it clicks the focused button.
    fireEvent.click(focused)
    await settle()
    expect(sheet()).toBeNull()
    expect(server).not.toHaveBeenCalled()
  })

  it('calls the server once after a yes', async () => {
    const { opener } = await mount(question)
    fireEvent.click(opener)
    fireEvent.click(within(await openSheet(pt.title)).getByRole('button', { name: pt.yes }))
    await settle()
    expect(server).toHaveBeenCalledOnce()
    // The drawer deletes the account it asked about, not whatever session is current.
    if (server === deleteAccount) expect(deleteAccount).toHaveBeenCalledWith('user-1', expect.any(Function))
    expect(sheet()).toBeNull()
  })

  it.each<[string, (dialog: HTMLElement) => void]>([
    ['the cancel button', (dialog) => fireEvent.click(within(dialog).getByRole('button', { name: pt.no }))],
    ['Escape', (dialog) => fireEvent.keyDown(dialog, { key: 'Escape' })],
    ['the backdrop', (dialog) => fireEvent.click(dialog.closest('[data-testid="overlay-sheet-backdrop"]')!)],
    ['Back of the phone', () => { act(() => { window.dispatchEvent(new Event(NATIVE_BACK_REQUEST, { cancelable: true })) }) }],
    ['Back of the browser', () => { act(() => { window.dispatchEvent(new PopStateEvent('popstate')) }) }],
  ])('%s drops nothing, keeps the screen and gives the focus back to the button', async (_, leave) => {
    const { opener } = await mount(question)
    // No focus() first: Safari does not focus a button on a click.
    fireEvent.click(opener)
    const dialog = await openSheet(pt.title)
    expect(document.activeElement).not.toBe(opener)
    leave(dialog)
    await settle()
    expect(sheet()).toBeNull()
    expect(server).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
    expect(opener.isConnected).toBe(true)
    expect(opener.disabled).toBe(false)
    expect(document.activeElement).toBe(opener)

    // The button asks again.
    fireEvent.click(opener)
    expect(await openSheet(pt.title)).toBeTruthy()
  })

  it('a double tap asks once and calls the server once', async () => {
    let finish: (value: unknown) => void = () => {}
    server.mockReturnValue(new Promise((resolve) => { finish = resolve }))
    const { opener } = await mount(question)
    fireEvent.click(opener)
    fireEvent.click(opener)
    const dialog = await openSheet(pt.title)
    expect(harness.sheets).toHaveLength(1)
    const yes = within(dialog).getByRole('button', { name: pt.yes })
    fireEvent.click(yes)
    fireEvent.click(yes)
    fireEvent.click(opener)
    await settle()
    fireEvent.click(opener)
    await settle()
    expect(server).toHaveBeenCalledOnce()
    expect(harness.sheets).toHaveLength(1)
    await act(async () => { finish({ ok: true }) })
  })

  it('closes the question when the account changes, and a yes on it does nothing', async () => {
    const { opener, rerender } = await mount(question)
    fireEvent.click(opener)
    const dialog = await openSheet(pt.title)
    const yes = within(dialog).getByRole('button', { name: pt.yes })
    rerender(tree(question, authOf(question, { userId: 'user-2' }), true))
    await settle()
    expect(sheet()).toBeNull()
    fireEvent.click(yes)
    await settle()
    expect(server).not.toHaveBeenCalled()
  })

  it('ignores a late reply while the new session has a request in flight', async () => {
    let finish: (value: unknown) => void = () => {}
    let finishNext: (value: unknown) => void = () => {}
    server.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
      .mockReturnValueOnce(new Promise(resolve => { finishNext = resolve }))
    const refreshProfile = vi.fn(async () => false)
    const { opener, rerender } = await mount(question, { auth: { refreshProfile } })
    const confirm = async (button: HTMLElement) => {
      fireEvent.click(button)
      fireEvent.click(within(await openSheet(pt.title)).getByRole('button', { name: pt.yes }))
      await settle()
    }
    await confirm(opener)
    expect(opener.disabled).toBe(true)
    rerender(tree(question, authOf(question, { userId: 'user-2' }), true))
    const next = await screen.findByRole('button', { name: pt.opener }) as HTMLButtonElement
    await waitFor(() => expect(next.disabled).toBe(false))
    await confirm(next)
    expect(server).toHaveBeenCalledTimes(2)
    loseFocus()
    const focus = vi.spyOn(next, 'focus')
    await act(async () => { finish({ ok: true, canceled: true, action: 'authorize-mandate', brCode: 'OLD' }) })
    expect(next.disabled).toBe(true)
    expect(focus).not.toHaveBeenCalled()
    expect(refreshProfile).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
    expect(document.querySelector('.subscription-mandate')).toBeNull()
    await act(async () => { finishNext({ ok: false, error: 'unavailable' }) })
    expect(next.disabled).toBe(false)
  })

  it.each([true, false])('with the shell off the browser asks with the whole text (answer: %s)', async (answer) => {
    const browser = vi.spyOn(window, 'confirm').mockReturnValue(answer)
    const { opener } = await mount(question, { shell: false })
    fireEvent.click(opener)
    await settle()
    // A yes of the browser's box is only followed on the next task.
    await settle()
    expect(browser.mock.calls).toEqual([[`${pt.title} ${pt.text}`]])
    expect(sheet()).toBeNull()
    expect(server).toHaveBeenCalledTimes(answer ? 1 : 0)
  })
})

it.each([
  ['reads the profile once', true, { ok: true, canceled: true }, 1],
  ['does not read the profile after a refusal', true, { ok: false, error: 'refused' }, 0],
  ['does not read the profile once the session changed', false, { ok: true, canceled: true }, 0],
])('a drawer closed while the membership is canceled %s', async (_what, sameSession, answer, reads) => {
  const [question] = QUESTIONS
  const reply = Promise.withResolvers<unknown>()
  question.server.mockReturnValueOnce(reply.promise)
  const refreshProfile = vi.fn(async () => true)
  let current = true
  const { opener, unmount } = await mount(question, { auth: { refreshProfile, isSessionCurrent: () => current } })
  fireEvent.click(opener)
  fireEvent.click(within(await openSheet(question.copy.pt.title)).getByRole('button', { name: question.copy.pt.yes }))
  await settle()
  expect(question.server).toHaveBeenCalledOnce()
  unmount()
  current = sameSession
  await act(async () => { reply.resolve(answer) })
  expect(refreshProfile).toHaveBeenCalledTimes(reads)
})

describe('what deleting the account says about the subscription', () => {
  it.each([
    ['pt', 'Apagar sua conta e sala de troféus do 38-0?', [
      'Sua assinatura Apple/Google ainda está ativa.', 'Use "Gerenciar / cancelar assinatura" para parar futuras cobranças na loja.', 'Apagar a conta agora remove só os dados do 38-0.',
    ], 'Essa ação não cancela assinaturas ativas na Apple/Google.'],
    ['en', 'Delete your 38-0 account and trophy room?', [
      'Your Apple/Google subscription is still active.', 'Use "Manage / cancel subscription" to stop future store billing.', 'Deleting now only removes 38-0 app data.',
    ], 'This does not cancel active Apple/Google subscriptions.'],
    ['es', '¿Borrar tu cuenta y sala de trofeos de 38-0?', [
      'Tu suscripción Apple/Google sigue activa.', 'Usa "Gestionar / cancelar suscripción" para parar futuros cobros de la tienda.', 'Borrar ahora solo elimina los datos de 38-0.',
    ], 'Esto no cancela suscripciones activas de Apple/Google.'],
  ] as const)('keeps every Apple and Google warning, in %s', (lang, title, active, native) => {
    setLang(lang)
    for (const provider of ['apple', 'google']) {
      expect(accountDeletionQuestion({ provider, subscriptionActive: true })).toEqual({ title, text: active.join(' ') })
      expect(accountDeletionQuestion({ provider, subscriptionActive: false }).text).not.toContain(active[0])
    }
    harness.nativeBilling = true
    expect(accountDeletionQuestion({ provider: null, subscriptionActive: false })).toEqual({ title, text: native })
  })

  it('shows the warning of an active store subscription in the drawer', async () => {
    const { opener } = await mount(QUESTIONS[1], { auth: { provider: 'apple' } })
    fireEvent.click(opener)
    const dialog = await openSheet('Apagar sua conta e sala de troféus do 38-0?')
    expect(dialog.textContent).toContain('Sua assinatura Apple/Google ainda está ativa. Use "Gerenciar / cancelar assinatura" para parar futuras cobranças na loja.')
    expect(deleteAccount).not.toHaveBeenCalled()
  })
})

// The codes of auth.deleteAccount used to reach the screen: "… agora. (account-changed)" (review of #90).
// The profile hub shows the same sentences (tests/app-shell-perfil.test.tsx).
describe('what the player reads when the account was not deleted', () => {
  const question = QUESTIONS[1]
  const REFUSALS = {
    'account-changed': {
      pt: 'Você entrou em outra conta. Nada foi apagado.',
      en: 'You are signed in to another account now. Nothing was deleted.',
      es: 'Ahora estás en otra cuenta. No se borró nada.',
    },
    'session-ended': {
      pt: 'Sua sessão terminou. Nada foi apagado. Entre de novo para apagar a conta.',
      en: 'Your session ended. Nothing was deleted. Sign in again to delete the account.',
      es: 'Tu sesión terminó. No se borró nada. Entra de nuevo para borrar la cuenta.',
    },
    'session-unavailable': {
      pt: 'Não consegui apagar a conta agora. O servidor está indisponível no momento. Tente de novo daqui a pouco.',
      en: 'Couldn\'t delete the account right now. The server is unavailable right now. Try again in a moment.',
      es: 'No pude borrar la cuenta ahora. El servidor no está disponible en este momento. Inténtalo de nuevo en un rato.',
    },
  } as const
  const cases = Object.entries(REFUSALS).flatMap(([code, texts]) =>
    (['pt', 'en', 'es'] as const).map((lang) => [code, lang, texts[lang]] as const))

  it.each(cases)('%s is a sentence in the drawer, in %s, without the code', async (code, lang, text) => {
    deleteAccount.mockResolvedValue({ ok: false, error: code })
    const { opener } = await mount(question, { lang })
    const copy = question.copy[lang]
    fireEvent.click(opener)
    fireEvent.click(within(await openSheet(copy.title)).getByRole('button', { name: copy.yes }))
    await settle()
    expect(screen.getByRole('status').textContent).toBe(text)
    expect(document.body.textContent).not.toContain(code)
    expect(onClose).not.toHaveBeenCalled()
  })

  it('any other cause reads as before', () => {
    setLang('pt')
    expect(accountDeletionFailure('rate-limited')).toBe('Não consegui apagar a conta agora. (rate-limited)')
    expect(accountDeletionFailure()).toBe('Não consegui apagar a conta agora.')
    expect(accountDeletionFailure('Failed to fetch: backend unavailable')).toBe(REFUSALS['session-unavailable'].pt)
  })
})

// The buttons are disabled while the call runs, and a browser drops the focus of a disabled button
// to the top of the page (QA of #90). The profile hub is in tests/app-shell-perfil.test.tsx.
describe('the focus after an action that failed', () => {
  const [, deletion, downgrade] = QUESTIONS

  async function failing(
    question: Question,
    whileRunning: (opener: HTMLButtonElement) => void = () => {},
    shell = true,
  ) {
    let finish: (value: { ok: boolean; error?: string }) => void = () => {}
    question.server.mockReturnValue(new Promise((resolve) => { finish = resolve }))
    if (!shell) vi.spyOn(window, 'confirm').mockReturnValue(true)
    const { opener } = await mount(question, { shell })
    fireEvent.click(opener)
    if (shell) fireEvent.click(within(await openSheet(question.copy.pt.title)).getByRole('button', { name: question.copy.pt.yes }))
    await waitFor(() => expect(opener.disabled).toBe(true))
    loseFocus()
    whileRunning(opener)
    const focus = vi.spyOn(opener, 'focus')
    await act(async () => { finish({ ok: false, error: 'rate-limited' }) })
    expect(document.body.textContent).toContain(question === downgrade ? 'Não consegui agendar agora.' : 'Não consegui apagar a conta agora.')
    expect(opener.disabled).toBe(false)
    return { opener, focus }
  }

  it.each([
    ['delete the account, in the app shell', deletion, true],
    ['delete the account, with the shell off', deletion, false],
    ['go back to Member, in the app shell', downgrade, true],
    ['go back to Member, with the shell off', downgrade, false],
  ] as const)('goes back to the button when it was lost, without a scroll: %s', async (_, question, shell) => {
    const { opener, focus } = await failing(question, undefined, shell)
    expect(document.activeElement).toBe(opener)
    expect(focus.mock.calls).toEqual([[{ preventScroll: true }]])
  })

  it('stays on the control the player moved to', async () => {
    let other: HTMLElement | undefined
    await failing(deletion, (opener) => {
      const dialog = opener.closest<HTMLElement>('[role="dialog"]')!
      other = [...dialog.querySelectorAll<HTMLElement>('button, a[href], input')]
        .find((node) => node !== opener && !(node as HTMLButtonElement).disabled)!
      other.focus()
      expect(document.activeElement).toBe(other)
    })
    expect(document.activeElement).toBe(other)
  })

  // The sheet on top can lose its own focus too, when the button tapped in it is disabled.
  it('does not go to the button behind another sheet that lost its own focus', async () => {
    const { focus } = await failing(deletion, () => {
      render(<OverlaySheet open onClose={() => {}} desktop="modal" labelledBy="top-title"><h2 id="top-title">Outra folha</h2></OverlaySheet>)
      expect(screen.getByRole('dialog', { name: 'Outra folha' })).toBeTruthy()
      loseFocus()
    })
    expect(focus).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(document.body)
  })

  it('goes back to the button when the action throws, and the error still reaches the caller', async () => {
    const failed = vi.fn()
    let fail: (error: Error) => void = () => {}
    const action = vi.fn(() => new Promise<void>((_, reject) => { fail = reject }))
    function Owner() {
      const { ask } = useConfirmedAction('user-1')
      return <button type="button" onClick={(event) => void ask(event.currentTarget, { title: 'Apagar?' }, action).catch(failed)}>Ask</button>
    }
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    render(<Owner />)
    const opener = screen.getByRole('button', { name: 'Ask' })
    fireEvent.click(opener)
    // The hook runs the action a task after the browser's yes, and settle() can end before that task.
    await waitFor(() => expect(action).toHaveBeenCalledOnce())
    loseFocus()
    const error = new Error('network')
    await act(async () => { fail(error) })
    expect(failed.mock.calls).toEqual([[error]])
    expect(document.activeElement).toBe(opener)
  })
})

describe('deleting the account in the drawer without a connection', () => {
  const question = QUESTIONS[1]

  it('says so before the question and asks nothing', async () => {
    harness.offline = true
    const { opener } = await mount(question)
    fireEvent.click(opener)
    await settle()
    expect(screen.getByRole('status').textContent).toContain('Sem internet.')
    expect(sheet()).toBeNull()
    expect(harness.sheets).toEqual([])
    expect(deleteAccount).not.toHaveBeenCalled()
  })

  it('checks again after the yes: the connection can drop while the question is open', async () => {
    const { opener } = await mount(question)
    fireEvent.click(opener)
    const dialog = await openSheet(question.copy.pt.title)
    harness.offline = true
    fireEvent.click(within(dialog).getByRole('button', { name: question.copy.pt.yes }))
    await settle()
    expect(screen.getByRole('status').textContent).toContain('Sem internet.')
    expect(deleteAccount).not.toHaveBeenCalled()
  })
})

describe('a question belongs to the account and the component that asked (QA of #90 on 900740d)', () => {
  // A sign-in in another tab remounts the whole Perfil tab (App.tsx waits for the storage owner),
  // so the component that asked is gone while its sheet is still up.
  const QUESTION = { title: 'Apagar sua conta?', confirmLabel: 'Apagar conta', danger: true }
  const action = vi.fn<(account: string | null) => Promise<void>>(async () => {})

  function Owner({ userId }: { userId: string | null }) {
    const { ask } = useConfirmedAction(userId)
    return <button type="button" onClick={(event) => void ask(event.currentTarget, QUESTION, origin => action(origin.userId))}>Ask</button>
  }

  // The host stays mounted; only the owner comes and goes, as in the App.
  const page = (owner: ReactNode) => (
    <AppShellProvider value>
      {owner}
      <ConfirmSheetHost />
    </AppShellProvider>
  )

  async function ask(view: ReturnType<typeof render>) {
    fireEvent.click(view.getByRole('button', { name: 'Ask' }))
    const dialog = await openSheet(QUESTION.title)
    return within(dialog).getByRole('button', { name: 'Apagar conta' })
  }

  beforeEach(() => {
    setLang('pt')
    action.mockClear()
  })

  it('a yes runs the action once, with the account that was asked about', async () => {
    const view = render(page(<Owner userId="user-a" />))
    fireEvent.click(await ask(view))
    await settle()
    expect(action.mock.calls).toEqual([['user-a']])
    expect(sheet()).toBeNull()
  })

  it('still asks and answers under StrictMode, which mounts the owner twice', async () => {
    const view = render(<StrictMode>{page(<Owner userId="user-a" />)}</StrictMode>)
    fireEvent.click(await ask(view))
    await settle()
    expect(action.mock.calls).toEqual([['user-a']])
  })

  it('closes with a no when the owner leaves the screen, and a yes on it does nothing', async () => {
    const view = render(page(<Owner userId="user-a" />))
    const yes = await ask(view)
    view.rerender(page(null))
    await settle()
    expect(sheet()).toBeNull()
    fireEvent.click(yes)
    await settle()
    expect(action).not.toHaveBeenCalled()
  })

  it('closes when the owner is remounted for another account', async () => {
    const view = render(page(<Owner key="user-a" userId="user-a" />))
    const yes = await ask(view)
    view.rerender(page(<Owner key="user-b" userId="user-b" />))
    await settle()
    expect(sheet()).toBeNull()
    fireEvent.click(yes)
    await settle()
    expect(action).not.toHaveBeenCalled()
    // The new owner asks for its own account.
    fireEvent.click(await ask(view))
    await settle()
    expect(action.mock.calls).toEqual([['user-b']])
  })

  it('closes when the account signs out while the owner stays', async () => {
    const view = render(page(<Owner userId="user-a" />))
    const yes = await ask(view)
    view.rerender(page(<Owner userId={null} />))
    await settle()
    expect(sheet()).toBeNull()
    fireEvent.click(yes)
    await settle()
    expect(action).not.toHaveBeenCalled()
  })

  it('closes when the account changes while the owner stays', async () => {
    const view = render(page(<Owner userId="user-a" />))
    const yes = await ask(view)
    view.rerender(page(<Owner userId="user-b" />))
    await settle()
    expect(sheet()).toBeNull()
    fireEvent.click(yes)
    await settle()
    expect(action).not.toHaveBeenCalled()
  })

  it('withdraws only its own question: a notice in the queue keeps its place', async () => {
    const view = render(page(<Owner userId="user-a" />))
    // A notice up first; the question waits behind it.
    let read = false
    await act(async () => { void showNotice({ text: 'Aviso de outra tela.' }).then(() => { read = true }) })
    await screen.findByRole('dialog', { name: 'Aviso de outra tela.' })
    fireEvent.click(view.getByRole('button', { name: 'Ask' }))
    await settle()
    view.rerender(page(null))
    await settle()
    expect(screen.getByRole('dialog', { name: 'Aviso de outra tela.' })).toBeTruthy()
    expect(read).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Entendi' }))
    await settle()
    expect(read).toBe(true)
    // The withdrawn question does not come up after the notice.
    expect(sheet()).toBeNull()
    expect(action).not.toHaveBeenCalled()
  })

  it('withdraws only its own question: a notice asked after it shows once the question closes', async () => {
    const view = render(page(<Owner userId="user-a" />))
    await ask(view)
    await act(async () => { void showNotice({ text: 'Aviso de outra tela.' }) })
    await settle()
    view.rerender(page(null))
    expect(await screen.findByRole('dialog', { name: 'Aviso de outra tela.' })).toBeTruthy()
    expect(action).not.toHaveBeenCalled()
  })
})

describe('the providers with their own portal', () => {
  it('open it at once, without a question', async () => {
    setLang('pt')
    render(tree(QUESTIONS[0], account({ provider: 'stripe' }), true))
    fireEvent.click(await screen.findByRole('button', { name: 'Gerenciar / cancelar assinatura' }))
    await waitFor(() => expect(harness.manageSubscription).toHaveBeenCalledExactlyOnceWith('stripe', expect.objectContaining({ userId: 'user-1' })))
    expect(harness.sheets).toEqual([])
  })
})
