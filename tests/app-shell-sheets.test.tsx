// @vitest-environment jsdom
//
// Mobile rework, phase 2: what was a browser confirm() or had no detail view becomes a sheet in the
// app shell. Component level: the confirmation sheet and its callers, and the stamp detail of the
// Passport. With the shell off every caller still asks the browser, with the same text. The leave
// campaign question of the real App is in tests/app-shell-sheets-app.test.tsx.
import './dom-setup'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../src/lib/supabase', () => ({ getSupabase: vi.fn() }))

const harness = vi.hoisted(() => ({ sheets: [] as [string, string | undefined][] }))
vi.mock('../src/shellEvents', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/shellEvents')>()),
  trackSheetOpen: (sheet: string, surface?: string) => { harness.sheets.push([sheet, surface]) },
}))
vi.mock('../src/analytics', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/analytics')>()),
  trackEvent: vi.fn(),
}))

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { AppShellProvider } from '../src/appShell'
import { AuthCtx, type AuthValue } from '../src/authContext'
import { DEFAULT_CLUB_IDENTITY } from '../src/clubIdentity'
import type { ClubProfile } from '../src/clubProfile'
import { ClubCustomizer } from '../src/components/ClubCustomizer'
import { ConfirmSheetHost } from '../src/components/ConfirmSheet'
import { PlayerActionsSheet } from '../src/components/PlayerActionsSheet'
import { askConfirm, confirmThen, showNotice } from '../src/confirm'
import { resetFriendsStore } from '../src/friendsStore'
import { setLang } from '../src/i18n'
import { getSupabase } from '../src/lib/supabase'
import type { MultiplayerPlayer } from '../src/multiplayer'
import { MULTIPLAYER_PASSPORT_COMPETITIONS, passportCompetitionLabel, passportPagePerk } from '../src/multiplayerPassport'
import { NATIVE_BACK_REQUEST } from '../src/native'
import type { MultiplayerPassportRow } from '../src/overallRanking'
import { MultiplayerProfile } from '../src/screens/MultiplayerProfile'
import { Passport } from '../src/screens/Passport'
import { setPassNowForTests } from '../src/multiplayerPassLive'
import { openSeason7, SEASON_7_DAY, SEASON_7_EVE, SEASON_8_DAY, setCreateLockClock } from './season7'

const mockedGetSupabase = vi.mocked(getSupabase)
const noop = () => {}
const myUserKey = 'a'.repeat(64)
const rivalUserKey = 'b'.repeat(64)

function account(over: Partial<AuthValue> = {}): AuthValue {
  return {
    ready: true,
    paidResolved: true,
    session: null,
    userId: 'account-1',
    email: 'player@test.local',
    isRegistered: true,
    paid: false,
    renewsAt: null,
    paidUntil: null,
    provider: null,
    subscriptionActive: false,
    discordId: null,
    displayName: 'Pedro',
    displayNameChangedAt: null,
    cloudEnabled: true,
    wakeAuth: noop,
    signInWithEmail: async () => ({ ok: false }),
    verifyEmailCode: async () => ({ ok: false }),
    signInWithGoogle: async () => ({ ok: false }),
    signInWithApple: async () => ({ ok: false }),
    signOut: async () => {},
    deleteAccount: async () => ({ ok: false }),
    refreshProfile: async () => false,
    updateDisplayName: async () => ({ ok: false }),
    ...over,
  } as AuthValue
}

/** The tree as the App has it: the shell context, the one confirmation host, the screen. */
function mount(ui: ReactNode, { shell, rail = false, auth = account() }: { shell: boolean; rail?: boolean; auth?: AuthValue }) {
  return render(
    <AuthCtx.Provider value={auth}>
      <AppShellProvider value={shell} rail={rail}>
        {ui}
        <ConfirmSheetHost />
      </AppShellProvider>
    </AuthCtx.Provider>,
  )
}

const sheet = (name: string) => screen.findByRole('dialog', { name })
const noSheet = () => expect(document.querySelector('.confirm-sheet')).toBeNull()

beforeEach(() => {
  setLang('pt')
  localStorage.clear()
  resetFriendsStore()
  harness.sheets = []
  vi.clearAllMocks()
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('the question with the shell off', () => {
  it('is the browser confirm, answered before askConfirm returns, with the title and the text as one message', () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
    mount(null, { shell: false })
    expect(askConfirm({ title: 'Sair?', confirmLabel: 'Sair', cancelLabel: 'Ficar', danger: true, surface: 'draft' })).toBe(true)
    expect(confirm.mock.calls).toEqual([['Sair?']])
    confirm.mockReturnValue(false)
    expect(askConfirm({ title: 'Bloquear?', text: 'A conversa será removida.' })).toBe(false)
    expect(confirm.mock.calls[1]).toEqual(['Bloquear? A conversa será removida.'])
    // No sheet, no event of one.
    noSheet()
    expect(harness.sheets).toEqual([])
  })

  it('runs the action of confirmThen in the same call, and not at all on a no', () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
    mount(null, { shell: false })
    const action = vi.fn()
    confirmThen({ title: 'Descartar?' }, action)
    expect(action).toHaveBeenCalledTimes(1)
    confirm.mockReturnValue(false)
    confirmThen({ title: 'Descartar?' }, action)
    expect(action).toHaveBeenCalledTimes(1)
  })
})

describe('the confirmation sheet of the app shell', () => {
  const ask = (request: Parameters<typeof askConfirm>[0]) => {
    let answer!: boolean | Promise<boolean>
    act(() => { answer = askConfirm(request) })
    return answer as Promise<boolean>
  }

  it('asks in a sheet, never in the browser: title, text, a red confirm button and a cancel button', async () => {
    const confirm = vi.spyOn(window, 'confirm')
    mount(null, { shell: true })
    const answer = ask({ title: 'Bloquear este jogador?', text: 'A amizade e a conversa serão removidas.', confirmLabel: 'Bloquear', danger: true, surface: 'player_profile' })
    expect(answer).toBeInstanceOf(Promise)
    const dialog = await sheet('Bloquear este jogador?')
    expect(dialog.getAttribute('aria-modal')).toBe('true')
    expect(dialog.classList.contains('confirm-sheet')).toBe(true)
    expect(within(dialog).getByText('A amizade e a conversa serão removidas.')).toBeTruthy()
    const buttons = within(dialog).getAllByRole('button')
    expect(buttons.map((button) => button.textContent)).toEqual(['Bloquear', 'Cancelar'])
    expect(buttons[0].className).toBe('btn red')
    expect(buttons[1].className).toBe('btn ghost')
    expect(harness.sheets).toEqual([['confirm', 'player_profile']])
    fireEvent.click(buttons[0])
    await expect(answer).resolves.toBe(true)
    noSheet()
    expect(confirm).not.toHaveBeenCalled()
  })

  it('shows a confirm button that drops nothing in green, with the default labels', async () => {
    mount(null, { shell: true })
    const answer = ask({ title: 'Continuar?' })
    const dialog = await sheet('Continuar?')
    const buttons = within(dialog).getAllByRole('button')
    expect(buttons.map((button) => button.textContent)).toEqual(['Confirmar', 'Cancelar'])
    expect(buttons[0].className).toBe('btn green')
    expect(dialog.querySelector('p')).toBeNull()
    fireEvent.click(buttons[1])
    await expect(answer).resolves.toBe(false)
    noSheet()
  })

  it.each([
    ['the backdrop', () => { fireEvent.mouseDown(screen.getByTestId('overlay-sheet-backdrop')); fireEvent.click(screen.getByTestId('overlay-sheet-backdrop')) }],
    ['Escape', () => { fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' }) }],
    ['the Android back button', () => { window.dispatchEvent(new Event(NATIVE_BACK_REQUEST, { cancelable: true })) }],
    ['Back of the browser', () => { window.dispatchEvent(new PopStateEvent('popstate', { state: null })) }],
  ])('answers no when the sheet is closed by %s', async (_name, close) => {
    mount(null, { shell: true })
    const answer = ask({ title: 'Abandonar a campanha?' })
    await sheet('Abandonar a campanha?')
    act(() => { close() })
    await expect(answer).resolves.toBe(false)
    noSheet()
  })

  it('keeps the Android back button for the sheet alone', async () => {
    mount(null, { shell: true })
    ask({ title: 'Abandonar a campanha?' })
    await sheet('Abandonar a campanha?')
    const back = new Event(NATIVE_BACK_REQUEST, { cancelable: true })
    act(() => { window.dispatchEvent(back) })
    // The App reads this: the button was used up, the screen under the sheet does not move.
    expect(back.defaultPrevented).toBe(true)
  })

  it('answers no to the question on screen when another one is asked', async () => {
    mount(null, { shell: true })
    const first = ask({ title: 'Primeira?' })
    await sheet('Primeira?')
    const second = ask({ title: 'Segunda?' })
    await expect(first).resolves.toBe(false)
    const dialog = await sheet('Segunda?')
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirmar' }))
    await expect(second).resolves.toBe(true)
  })

  it('gives the questions back to the browser when the shell goes off', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
    const view = mount(null, { shell: true })
    const pending = ask({ title: 'Sair?' })
    await sheet('Sair?')
    view.rerender(
      <AuthCtx.Provider value={account()}>
        <AppShellProvider value={false}><ConfirmSheetHost /></AppShellProvider>
      </AuthCtx.Provider>,
    )
    await expect(pending).resolves.toBe(false)
    noSheet()
    expect(askConfirm({ title: 'Sair?' })).toBe(true)
    expect(confirm.mock.calls).toEqual([['Sair?']])
  })
})

describe('the notice with one button', () => {
  const tell = (request: Parameters<typeof showNotice>[0]) => {
    let closed!: Promise<void>
    act(() => { closed = showNotice(request) })
    return closed
  }
  const settled = async (promise: Promise<unknown>) => {
    let done = false
    void promise.then(() => { done = true })
    await act(async () => { await Promise.resolve() })
    return done
  }
  const text = 'Você tem um Desafio do Dia em andamento.'

  it('is the browser alert with the shell off, closed before showNotice returns', async () => {
    const alert = vi.spyOn(window, 'alert').mockImplementation(() => {})
    mount(null, { shell: false })
    const closed = showNotice({ text, surface: 'daily_archive' })
    expect(alert.mock.calls).toEqual([[text]])
    await expect(closed).resolves.toBeUndefined()
    noSheet()
    expect(harness.sheets).toEqual([])
  })

  it.each([
    ['pt', 'Entendi'],
    ['en', 'Got it'],
    ['es', 'Entendido'],
  ] as const)('shows the text and one button in a sheet in the app shell (%s)', async (lang, ok) => {
    setLang(lang)
    const alert = vi.spyOn(window, 'alert')
    mount(null, { shell: true })
    const closed = tell({ text, surface: 'daily_archive' })
    const dialog = await sheet(text)
    expect(dialog.getAttribute('aria-modal')).toBe('true')
    expect(within(dialog).getAllByRole('button').map((button) => button.textContent)).toEqual([ok])
    expect(harness.sheets).toEqual([['notice', 'daily_archive']])
    expect(await settled(closed)).toBe(false)
    fireEvent.click(within(dialog).getByRole('button', { name: ok }))
    await expect(closed).resolves.toBeUndefined()
    noSheet()
    expect(alert).not.toHaveBeenCalled()
  })

  it.each([
    ['the backdrop', () => { fireEvent.mouseDown(screen.getByTestId('overlay-sheet-backdrop')); fireEvent.click(screen.getByTestId('overlay-sheet-backdrop')) }],
    ['Escape', () => { fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' }) }],
    ['the Android back button', () => { window.dispatchEvent(new Event(NATIVE_BACK_REQUEST, { cancelable: true })) }],
    ['Back of the browser', () => { window.dispatchEvent(new PopStateEvent('popstate', { state: null })) }],
  ])('is closed as read by %s', async (_name, close) => {
    mount(null, { shell: true })
    const closed = tell({ text })
    await sheet(text)
    act(() => { close() })
    await expect(closed).resolves.toBeUndefined()
    noSheet()
  })

  it('keeps the focus on its button and gives it back to the control that opened it', async () => {
    mount(<button type="button">Jogar</button>, { shell: true })
    const opener = screen.getByRole('button', { name: 'Jogar' })
    opener.focus()
    const closed = tell({ text })
    const dialog = await sheet(text)
    const ok = within(dialog).getByRole('button', { name: 'Entendi' })
    expect(document.activeElement).toBe(ok)
    fireEvent.keyDown(ok, { key: 'Tab' })
    expect(document.activeElement).toBe(ok)
    fireEvent.keyDown(ok, { key: 'Tab', shiftKey: true })
    expect(document.activeElement).toBe(ok)
    fireEvent.keyDown(dialog, { key: 'Escape' })
    await expect(closed).resolves.toBeUndefined()
    expect(document.activeElement).toBe(opener)
  })

  it('waits behind an open question, which keeps its answer', async () => {
    mount(null, { shell: true })
    let answer!: Promise<boolean>
    act(() => { answer = askConfirm({ title: 'Abandonar a campanha?' }) as Promise<boolean> })
    const question = await sheet('Abandonar a campanha?')
    const closed = tell({ text })
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    expect(await settled(answer)).toBe(false)
    fireEvent.click(within(question).getByRole('button', { name: 'Confirmar' }))
    await expect(answer).resolves.toBe(true)
    const notice = await sheet(text)
    expect(await settled(closed)).toBe(false)
    fireEvent.click(within(notice).getByRole('button', { name: 'Entendi' }))
    await expect(closed).resolves.toBeUndefined()
    noSheet()
  })

  it('keeps a question asked while it is open waiting, unanswered, until it is closed', async () => {
    mount(null, { shell: true })
    const closed = tell({ text })
    const notice = await sheet(text)
    let answer!: Promise<boolean>
    act(() => { answer = askConfirm({ title: 'Abandonar a campanha?' }) as Promise<boolean> })
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    expect(screen.getByRole('dialog', { name: text })).toBe(notice)
    expect(await settled(answer)).toBe(false)
    fireEvent.click(within(notice).getByRole('button', { name: 'Entendi' }))
    await expect(closed).resolves.toBeUndefined()
    const question = await sheet('Abandonar a campanha?')
    fireEvent.click(within(question).getByRole('button', { name: 'Confirmar' }))
    await expect(answer).resolves.toBe(true)
    expect(harness.sheets).toEqual([['notice', undefined], ['confirm', undefined]])
  })

  it('closes only itself on one Back, and hands the focus to the question behind it, then back to the opener', async () => {
    mount(<button type="button">Jogar</button>, { shell: true })
    const opener = screen.getByRole('button', { name: 'Jogar' })
    opener.focus()
    const closed = tell({ text })
    await sheet(text)
    let answer!: Promise<boolean>
    act(() => { answer = askConfirm({ title: 'Abandonar a campanha?' }) as Promise<boolean> })
    act(() => { window.dispatchEvent(new PopStateEvent('popstate', { state: null })) })
    await expect(closed).resolves.toBeUndefined()
    // The same Back does not reach the question: it is on screen, unanswered.
    const question = await sheet('Abandonar a campanha?')
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    expect(await settled(answer)).toBe(false)
    // A sheet of its own: it takes the focus, which the notice gave back to the opener on closing.
    await waitFor(() => expect(question.contains(document.activeElement)).toBe(true))
    fireEvent.click(within(question).getByRole('button', { name: 'Cancelar' }))
    await expect(answer).resolves.toBe(false)
    noSheet()
    expect(document.activeElement).toBe(opener)
  })

  it('answers no to a question waiting behind it when a newer one is asked, which never shows the first', async () => {
    mount(null, { shell: true })
    const closed = tell({ text, surface: 'daily_archive' })
    const notice = await sheet(text)
    let first!: Promise<boolean>
    let second!: Promise<boolean>
    act(() => { first = askConfirm({ title: 'Primeira?', surface: 'first' }) as Promise<boolean> })
    act(() => { second = askConfirm({ title: 'Segunda?', surface: 'second' }) as Promise<boolean> })
    // The first question is answered no while the notice is still up, and the notice stays.
    expect(await settled(first)).toBe(true)
    await expect(first).resolves.toBe(false)
    expect(screen.getByRole('dialog', { name: text })).toBe(notice)
    expect(await settled(second)).toBe(false)
    fireEvent.click(within(notice).getByRole('button', { name: 'Entendi' }))
    await expect(closed).resolves.toBeUndefined()
    const question = await sheet('Segunda?')
    expect(screen.queryByRole('dialog', { name: 'Primeira?' })).toBeNull()
    fireEvent.click(within(question).getByRole('button', { name: 'Confirmar' }))
    await expect(second).resolves.toBe(true)
    noSheet()
    expect(harness.sheets).toEqual([['notice', 'daily_archive'], ['confirm', 'second']])
  })

  it('closes when the shell goes off, and the next one is the browser alert', async () => {
    const alert = vi.spyOn(window, 'alert').mockImplementation(() => {})
    const view = mount(null, { shell: true })
    const closed = tell({ text })
    await sheet(text)
    view.rerender(
      <AuthCtx.Provider value={account()}>
        <AppShellProvider value={false}><ConfirmSheetHost /></AppShellProvider>
      </AuthCtx.Provider>,
    )
    await expect(closed).resolves.toBeUndefined()
    noSheet()
    await showNotice({ text })
    expect(alert.mock.calls).toEqual([[text]])
  })
})

// ───────────── the callers ─────────────

const clubProfile = {
  displayName: 'Craque', slug: 'craque', bio: '', theme: 'classic', isOwner: true, isMember: false, isPatron: false,
  identity: DEFAULT_CLUB_IDENTITY, earnedTitles: [] as string[], equippedFrameKey: null, currentSeason: null,
} as ClubProfile

describe('leaving the club editor with unsaved changes', () => {
  beforeEach(() => {
    mockedGetSupabase.mockResolvedValue(null as never)
  })

  const editor = (shell: boolean, onBack: () => void) => {
    mount(<ClubCustomizer profile={clubProfile} medals={[]} onBack={onBack} onSaved={noop} />, { shell })
    fireEvent.change(screen.getByLabelText('Nome do clube'), { target: { value: 'Meu Clube' } })
    return screen.getByRole('button', { name: '← Voltar' })
  }

  it('asks in a sheet in the app shell: staying keeps the draft, discarding leaves', async () => {
    const confirm = vi.spyOn(window, 'confirm')
    const onBack = vi.fn()
    const back = editor(true, onBack)
    fireEvent.click(back)
    let dialog = await sheet('Descartar as alterações não salvas?')
    expect(harness.sheets).toEqual([['confirm', 'club_customizer']])
    expect(within(dialog).getAllByRole('button').map((button) => button.textContent)).toEqual(['Descartar', 'Continuar editando'])
    fireEvent.click(within(dialog).getByRole('button', { name: 'Continuar editando' }))
    await waitFor(noSheet)
    expect(onBack).not.toHaveBeenCalled()
    expect((screen.getByLabelText('Nome do clube') as HTMLInputElement).value).toBe('Meu Clube')

    fireEvent.click(back)
    dialog = await sheet('Descartar as alterações não salvas?')
    expect(within(dialog).getByRole('button', { name: 'Descartar' }).className).toBe('btn red')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Descartar' }))
    await waitFor(() => expect(onBack).toHaveBeenCalledTimes(1))
    expect(confirm).not.toHaveBeenCalled()
  })

  it('asks nothing when there is nothing to lose, in the shell too', () => {
    const onBack = vi.fn()
    mount(<ClubCustomizer profile={clubProfile} medals={[]} onBack={onBack} onSaved={noop} />, { shell: true })
    fireEvent.click(screen.getByRole('button', { name: '← Voltar' }))
    expect(onBack).toHaveBeenCalledTimes(1)
    noSheet()
  })

  it('asks the browser with the shell off, and leaves in the same click', () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const onBack = vi.fn()
    const back = editor(false, onBack)
    fireEvent.click(back)
    expect(confirm.mock.calls).toEqual([['Descartar as alterações não salvas?']])
    expect(onBack).not.toHaveBeenCalled()
    confirm.mockReturnValue(true)
    fireEvent.click(back)
    // No wait: the browser answered inside the click.
    expect(onBack).toHaveBeenCalledTimes(1)
    noSheet()
    expect(harness.sheets).toEqual([])
  })
})

function friendsClient() {
  const invoke = vi.fn(async (_name: string, options: { body: { action: string } }) => {
    if (options.body.action === 'profile') {
      return {
        data: {
          ok: true,
          profile: { userKey: rivalUserKey, slug: 'rivaldo', displayName: 'Rivaldo', isMember: true, createdAt: '2026-08-01T10:00:00.000Z', relation: 'friends' },
        },
        error: null,
      }
    }
    if (options.body.action === 'list_dm') return { data: { ok: true, messages: [], nextCursor: null }, error: null }
    return { data: { ok: true }, error: null }
  })
  const rpc = vi.fn(async (name: string) => ({
    data: name === 'multiplayer_public_profile_by_user_key'
      ? [{ slug: 'rivaldo', user_key: rivalUserKey, display_name: 'Rivaldo', bio: '', theme: 'classic', is_owner: false, is_member: true, member_since: '2026-08-01T10:00:00.000Z', equipped_frame_key: null, medals: [], current_season: null }]
      : [],
    error: null,
  }))
  const channel = { on: vi.fn(), subscribe: vi.fn() }
  channel.on.mockReturnValue(channel)
  channel.subscribe.mockImplementation((callback: (status: string) => void) => { callback('SUBSCRIBED'); return channel })
  mockedGetSupabase.mockResolvedValue({
    functions: { invoke }, rpc, realtime: { setAuth: vi.fn(async () => undefined) }, channel: vi.fn(() => channel), removeChannel: vi.fn(async () => undefined),
  } as never)
  return invoke
}

const mutations = (invoke: ReturnType<typeof friendsClient>) => invoke.mock.calls
  .filter(([name]) => name === 'friends')
  .map(([, options]) => options.body.action)
  .filter((action) => action === 'remove' || action === 'block')

describe('removing a friend and blocking a player on the player page', () => {
  const profile = (shell: boolean) => mount(
    <MultiplayerProfile userKey={rivalUserKey} myUserKey={myUserKey} onBack={noop} onSignIn={noop} onSlugChange={noop} />,
    { shell },
  )

  it('asks the browser with the shell off, with the texts it always had', async () => {
    const invoke = friendsClient()
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    profile(false)
    fireEvent.click(await screen.findByRole('button', { name: 'REMOVER AMIGO' }))
    fireEvent.click(screen.getByRole('button', { name: 'Bloquear' }))
    expect(confirm.mock.calls).toEqual([
      ['Remover esta amizade e a conversa?'],
      ['Bloquear este jogador? A amizade e a conversa serão removidas.'],
    ])
    expect(mutations(invoke)).toEqual([])
    noSheet()

    confirm.mockReturnValue(true)
    fireEvent.click(screen.getByRole('button', { name: 'REMOVER AMIGO' }))
    await waitFor(() => expect(mutations(invoke)).toEqual(['remove']))
  })

  it('keeps the three languages of the browser question', async () => {
    friendsClient()
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    setLang('en')
    profile(false)
    fireEvent.click(await screen.findByRole('button', { name: 'REMOVE FRIEND' }))
    fireEvent.click(screen.getByRole('button', { name: 'Block' }))
    setLang('es')
    fireEvent.click(screen.getByRole('button', { name: 'Block' }))
    expect(confirm.mock.calls).toEqual([
      ['Remove this friendship and conversation?'],
      ['Block this player? The friendship and conversation will be removed.'],
      ['¿Bloquear a este jugador? La amistad y la conversación serán eliminadas.'],
    ])
  })

  it('asks in a sheet in the app shell, and removes only on the red button', async () => {
    const invoke = friendsClient()
    const confirm = vi.spyOn(window, 'confirm')
    profile(true)
    fireEvent.click(await screen.findByRole('button', { name: 'REMOVER AMIGO' }))
    let dialog = await sheet('Remover esta amizade e a conversa?')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancelar' }))
    await waitFor(noSheet)
    expect(mutations(invoke)).toEqual([])

    fireEvent.click(screen.getByRole('button', { name: 'REMOVER AMIGO' }))
    dialog = await sheet('Remover esta amizade e a conversa?')
    const remove = within(dialog).getByRole('button', { name: 'Remover amizade' })
    expect(remove.className).toBe('btn red')
    fireEvent.click(remove)
    await waitFor(() => expect(mutations(invoke)).toEqual(['remove']))
    expect(confirm).not.toHaveBeenCalled()
    expect(harness.sheets).toEqual([['confirm', 'player_profile'], ['confirm', 'player_profile']])
  })

  it('splits the block question into a title and what it does', async () => {
    const invoke = friendsClient()
    profile(true)
    fireEvent.click(await screen.findByRole('button', { name: 'Bloquear' }))
    const dialog = await sheet('Bloquear este jogador?')
    expect(within(dialog).getByText('A amizade e a conversa serão removidas.')).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Bloquear' }))
    await waitFor(() => expect(mutations(invoke)).toEqual(['block']))
  })
})

describe('removing a friend on the player sheet of a room', () => {
  const target = { id: 'target', display_name: 'Rival', is_cpu: false, user_key: rivalUserKey } as MultiplayerPlayer
  const playerSheet = (shell: boolean, onClose = vi.fn()) => {
    mount(
      <PlayerActionsSheet userId="account-1" session={null} roomCode="ABC123" target={target} header="Rival" canAdmin={false}
        onClose={onClose} onSnapshot={noop} onMuteChange={noop} />,
      { shell },
    )
    return onClose
  }

  it('asks the browser with the shell off', async () => {
    const invoke = friendsClient()
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    playerSheet(false)
    fireEvent.click(await screen.findByRole('button', { name: 'REMOVER' }))
    expect(confirm.mock.calls).toEqual([['Remover esta amizade e a conversa?']])
    expect(mutations(invoke)).toEqual([])
    confirm.mockReturnValue(true)
    fireEvent.click(screen.getByRole('button', { name: 'REMOVER' }))
    await waitFor(() => expect(mutations(invoke)).toEqual(['remove']))
    noSheet()
  })

  it('asks in a sheet above the player sheet in the app shell: Escape closes the question only', async () => {
    const invoke = friendsClient()
    const onClose = playerSheet(true)
    fireEvent.click(await screen.findByRole('button', { name: 'REMOVER' }))
    let dialog = await sheet('Remover esta amizade e a conversa?')
    expect(harness.sheets).toEqual([['confirm', 'player_sheet']])
    fireEvent.keyDown(dialog, { key: 'Escape' })
    await waitFor(noSheet)
    expect(onClose).not.toHaveBeenCalled()
    expect(mutations(invoke)).toEqual([])

    fireEvent.click(screen.getByRole('button', { name: 'REMOVER' }))
    dialog = await sheet('Remover esta amizade e a conversa?')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Remover amizade' }))
    await waitFor(() => expect(mutations(invoke)).toEqual(['remove']))
    expect(onClose).not.toHaveBeenCalled()
  })
})

// ───────────── the stamp detail of the Passport ─────────────

/** [normal, encyclopedia, stars] per competition. */
const STAMPS: Record<string, [boolean, boolean, boolean]> = {
  worldcup: [true, true, true],
  worldcup2026: [true, false, false],
  champions: [true, true, false],
}

function passportRows(): MultiplayerPassportRow[] {
  return MULTIPLAYER_PASSPORT_COMPETITIONS.map((family) => {
    const [normal, encyclopedia, stars] = STAMPS[family] ?? [false, false, false]
    const mastered = normal && encyclopedia && stars
    return {
      family,
      best_points: 0,
      second_points: 0,
      third_points: 0,
      contribution_points: mastered ? 410 : 0,
      rooms_played: family === 'worldcup' ? 7 : family === 'weekend' ? 2 : 0,
      titles: family === 'worldcup' ? 2 : 0,
      normal_completed: family === 'weekend' ? true : normal,
      encyclopedia_completed: family === 'weekend' ? true : encyclopedia,
      stars_completed: stars,
      completed: normal || encyclopedia || stars,
      mastered,
      season_key: '2026-09-27',
      season_ends_at: '2026-10-18T03:00:00Z',
    }
  })
}

describe('the stamp detail of the Passport', () => {
  beforeEach(async () => {
    // The season 7 competitions are open and no launch lock is on, as in tests/passport-screen.test.tsx.
    await openSeason7()
    await setCreateLockClock(SEASON_8_DAY)
    // A season of the stamps (the eve of the miles), whatever the date the suite runs on.
    setPassNowForTests(Date.parse(SEASON_7_EVE))
    const rpc = vi.fn(async (name: string) => ({ data: name === 'multiplayer_passport_status' ? passportRows() : name === 'multiplayer_series_table' ? null : [], error: null }))
    mockedGetSupabase.mockResolvedValue({ rpc } as never)
  })
  afterEach(async () => {
    setPassNowForTests(null)
    await setCreateLockClock(null)
  })

  // The cards of the Passaporte tab open the sheet: here beside the side rail of a desktop, where it is
  // a drawer (tests/desktop-shell-passaporte.test.tsx); the phone is in tests/app-shell-passaporte.test.tsx.
  // With the shell off the pages of the site have no detail.
  const passport = async (shell: boolean, props: Record<string, unknown> = {}, auth = account()) => {
    const view = mount(<Passport onBack={noop} {...props} />, { shell, rail: shell, auth })
    if (shell) await waitFor(() => expect(document.querySelector('.pass-stamp-page.is-mastered')).not.toBeNull())
    else await screen.findByText('8 de 60 carimbos')
    return view
  }
  const pageOf = (family: string) => document.querySelectorAll<HTMLElement>('.passport-page, .pass-stamp-page')[MULTIPLAYER_PASSPORT_COMPETITIONS.indexOf(family as never)]
  const open = (family: string) => {
    fireEvent.click(within(pageOf(family)).getByRole('button', { name: `Ver os carimbos de ${passportCompetitionLabel(family)}` }))
    return sheet(passportCompetitionLabel(family))
  }

  it('has no detail with the shell off: the pages are as they were', async () => {
    await passport(false)
    expect(screen.queryByRole('button', { name: /Ver os carimbos de/ })).toBeNull()
    expect(document.querySelectorAll('.passport-page')).toHaveLength(MULTIPLAYER_PASSPORT_COMPETITIONS.length)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(harness.sheets).toEqual([])
  })

  it('opens the detail of a page in a sheet: the three stamps by name, what is left and the way to a room', async () => {
    const onMultiplayer = vi.fn()
    await passport(true, { onMultiplayer })
    expect(document.querySelectorAll('.pass-stamp-open')).toHaveLength(MULTIPLAYER_PASSPORT_COMPETITIONS.length)
    const dialog = await open('worldcup2026')
    expect(dialog.classList.contains('passport-stamp-sheet')).toBe(true)
    expect(dialog.closest('.overlay-sheet')?.classList.contains('overlay-sheet--drawer')).toBe(true)
    expect(dialog.getAttribute('aria-modal')).toBe('true')
    expect(harness.sheets).toEqual([['stamp_detail', 'passport']])
    const stamps = [...dialog.querySelectorAll('.stamp-sheet-stamp')]
    expect(stamps.map((stamp) => stamp.querySelector('.stamp-sheet-name')?.textContent)).toEqual(['Normal', 'Enciclopédia', 'Estrelas'])
    expect(stamps.map((stamp) => stamp.querySelector('.stamp-sheet-state')?.textContent)).toEqual(['carimbado', 'sem carimbo', 'sem carimbo'])
    expect(stamps.map((stamp) => stamp.classList.contains('is-stamped'))).toEqual([true, false, false])
    expect(within(dialog).getByText('Faltam 2 carimbos: Enciclopédia · Estrelas. Jogue uma sala em cada estilo.')).toBeTruthy()
    expect(dialog.querySelector('.stamp-sheet-kicker')?.textContent).toBe(`pág. ${String(MULTIPLAYER_PASSPORT_COMPETITIONS.indexOf('worldcup2026' as never) + 1).padStart(2, '0')} · falta Enciclopédia`)

    // The same way to a room as the page's own button; the sheet closes first.
    fireEvent.click(within(dialog).getByRole('button', { name: 'Jogar esta competição →' }))
    expect(onMultiplayer).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('says a full page is complete, with its rooms and titles, and offers no room', async () => {
    await passport(true)
    const dialog = await open('worldcup')
    expect(dialog.classList.contains('is-mastered')).toBe(true)
    expect(within(dialog).getByText('Página completa. Os três carimbos estão no passaporte.')).toBeTruthy()
    expect(within(dialog).getByText('Salas jogadas: 7 · Títulos: 2')).toBeTruthy()
    expect(dialog.querySelector('.stamp-sheet-kicker')?.textContent).toContain('carimbada · 410 pts')
    expect(within(dialog).queryByRole('button', { name: /Jogar esta competição/ })).toBeNull()
    // The way out: the × of the sheet.
    fireEvent.click(within(dialog).getByRole('button', { name: 'Fechar' }))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('counts rooms on the Weekend League page, which is outside the bonus', async () => {
    await passport(true)
    const dialog = await open('weekend')
    expect([...dialog.querySelectorAll('.stamp-sheet-name')].map((node) => node.textContent)).toEqual(['Sala 1', 'Sala 2', 'Sala 3'])
    expect([...dialog.querySelectorAll('.stamp-sheet-stamp')].map((stamp) => stamp.classList.contains('is-stamped'))).toEqual([true, true, false])
    expect(within(dialog).getByText('Falta 1 carimbo. Cada sala da Liga do Fim de Semana vale um.')).toBeTruthy()
    expect(within(dialog).getByText('Esta página fica fora do bônus ×1,10.')).toBeTruthy()
  })

  it('says nothing of the ×1.10 bonus in a season of the miles, where the page names the seal instead', async () => {
    setPassNowForTests(Date.parse(SEASON_7_DAY))
    await passport(true)
    expect(pageOf('euro').querySelector('.pass-stamp-kicker')?.textContent).toContain('vale o selo')
    for (const family of ['weekend', 'bundesliga', 'euro']) {
      const dialog = await open(family)
      expect(dialog.textContent, family).not.toContain('bônus')
      fireEvent.click(within(dialog).getByRole('button', { name: 'Fechar' }))
      expect(screen.queryByRole('dialog')).toBeNull()
    }
  })

  it('sends a free player from a member page to the member offer, as the page button does', async () => {
    const onUpsell = vi.fn()
    const onMultiplayer = vi.fn()
    const family = MULTIPLAYER_PASSPORT_COMPETITIONS.find((entry) => passportPagePerk(entry) === 'member')
    expect(family).toBeTruthy()
    await passport(true, { onUpsell, onMultiplayer })
    const dialog = await open(family as string)
    expect(within(dialog).getByText('Competição de membro: só membro cria a sala. Pelo convite de um amigo, você entra grátis.')).toBeTruthy()
    const play = within(dialog).getByRole('button', { name: '★ Jogar esta competição' })
    expect(play.classList.contains('is-locked')).toBe(true)
    fireEvent.click(play)
    expect(onUpsell).toHaveBeenCalledTimes(1)
    expect(onMultiplayer).not.toHaveBeenCalled()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('closes by the backdrop and by Escape', async () => {
    await passport(true)
    await open('champions')
    fireEvent.mouseDown(screen.getByTestId('overlay-sheet-backdrop'))
    fireEvent.click(screen.getByTestId('overlay-sheet-backdrop'))
    expect(screen.queryByRole('dialog')).toBeNull()
    const dialog = await open('champions')
    fireEvent.keyDown(dialog, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(harness.sheets).toEqual([['stamp_detail', 'passport'], ['stamp_detail', 'passport']])
  })
})

// ───────────── the styles ─────────────

describe('the styles of the sheets', () => {
  const css = (path: string) => readFileSync(resolve(__dirname, '..', path), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  // Every selector of a rule (the at-rules and the steps of a @keyframes aside).
  const selectors = (code: string) => [...code.matchAll(/(^|[{}])\s*([^{}@]+?)\s*\{/g)].flatMap((match) => match[2].split(',').map((selector) => selector.trim())).filter((selector) => selector && !/^(?:from|to|[\d.]+%)$/.test(selector))

  // On a phone the sheet rises under the finger: the second tap of a double tap on "Apagar conta",
  // at the bottom of the account drawer, landed on the red button of its own question.
  it('the buttons of a confirmation take no tap while the sheet comes in', () => {
    const code = css('src/components/ConfirmSheet.css')
    expect(code).toMatch(/\.confirm-sheet-actions \{[^}]*animation: confirm-sheet-hold 400ms;/)
    expect(code).toMatch(/@keyframes confirm-sheet-hold \{ from, to \{ pointer-events: none; \} \}/)
    // The sheet has arrived before the hold ends.
    const rise = css('src/components/OverlaySheet.css').match(/overlay-sheet-from-bottom (\d+)ms/)
    expect(Number(rise?.[1])).toBeLessThan(400)
  })

  it.each([
    ['src/components/ConfirmSheet.css', ['.confirm-sheet']],
    ['src/screens/PassportStampSheet.css', ['.passport-stamp-sheet', '.stamp-sheet-']],
    // The site marks an unread line of Notificações too (`is-unread`, the Passport miles): what the shell adds
    // to it hangs on `html.app-shell` (the sheet is portaled, outside `.app`).
    ['src/components/ClubNoticeInbox.css', ['.club-notice-new', 'html.app-shell .notification-center ']],
  ])('%s styles only what the shell renders', (path, shellOnly) => {
    const list = selectors(css(path))
    expect(list.length).toBeGreaterThan(0)
    for (const selector of list) {
      expect(shellOnly.some((mark) => selector.includes(mark)), `${path}: ${selector}`).toBe(true)
    }
  })
})
