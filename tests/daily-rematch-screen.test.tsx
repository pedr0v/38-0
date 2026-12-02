// @vitest-environment jsdom
//
// The "Revanches" screen (src/screens/DailyRematch.tsx): a Patrono challenges a friend on the Daily
// of today, or on yesterday's while the server takes it; anyone else sees that section locked, with
// the PATRONO badge and the call for the tier.
// The lists of received and sent rematches belong to every signed-in account: a free friend plays
// the rematch received, as a replay that counts for nothing.
import './dom-setup'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { AuthCtx, type AuthValue } from '../src/authContext'
import type { DailyChallenge } from '../src/engine/daily'
import { contrastRatio, createCssResolver, over } from './css-computed'

const mocks = vi.hoisted(() => ({
  trackEvent: vi.fn(),
  confirmDailyArchiveDay: vi.fn(),
  createDailyRematch: vi.fn(),
  declineDailyRematch: vi.fn(),
  fetchDailyRematches: vi.fn(),
  fetchFriendsOverview: vi.fn(),
}))

vi.mock('../src/analytics', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/analytics')>(),
  trackEvent: mocks.trackEvent,
}))

// The tier sells here (a Brazilian website), so the shared call shows.
vi.mock('../src/patronOffer', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/patronOffer')>(),
  patronCallAvailable: (auth: { ready: boolean; patron: boolean }) => auth.ready && !auth.patron,
}))

vi.mock('../src/dailyArchive', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/dailyArchive')>(),
  confirmDailyArchiveDay: mocks.confirmDailyArchiveDay,
}))

// The four RPCs. Everything else of the module (texts, outcome, config, the today gate) is real.
vi.mock('../src/dailyRematch', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/dailyRematch')>(),
  createDailyRematch: mocks.createDailyRematch,
  declineDailyRematch: mocks.declineDailyRematch,
  fetchDailyRematches: mocks.fetchDailyRematches,
}))

vi.mock('../src/friends', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/friends')>(),
  fetchFriendsOverview: mocks.fetchFriendsOverview,
}))

import { dailyReplayChallenge } from '../src/dailyArchive'
import { dailyRematchConfig, type DailyRematch as Rematch, type DailyRematchResult } from '../src/dailyRematch'
import { DAILY_REPLAY_ATTEMPT } from '../src/dailyReplayRun'
import { challengeDayFromNumber, challengeDayIndex, dailyChallengeFor } from '../src/engine/daily'
import { competitionName } from '../src/engine/sim'
import { setLang } from '../src/i18n'
import { PATRON_DAILY_REMATCH_SURFACE } from '../src/patronOffer'
import { recordDailyPlay } from '../src/persistence'
import { DailyRematch } from '../src/screens/DailyRematch'
import { Friends } from '../src/screens/Friends'
import type { GameConfig } from '../src/screens/Home'

// Friday 20 November 2026: the Daily of the day is #158, yesterday's is #157 (Eurocopa).
const NOW = Date.UTC(2026, 10, 20, 12)
const TODAY = 158
const key = (letter: string) => letter.repeat(64)
const FULANO = key('a')
const BIA = key('b')

function auth(overrides: Partial<AuthValue> = {}): AuthValue {
  return {
    ready: true, paidResolved: true, session: null, userId: null, email: null, isRegistered: false, paid: false,
    patron: false, displayName: null, cloudEnabled: true, wakeAuth: () => {},
    ...overrides,
  } as AuthValue
}
const visitor = () => auth()
const freeAccount = () => auth({ userId: 'free-1', email: 'free@test.local', isRegistered: true, displayName: 'Livre' })
const member = () => auth({ userId: 'member-1', email: 'member@test.local', isRegistered: true, paid: true, displayName: 'Membro' })
const patron = () => auth({ userId: 'patron-1', email: 'patron@test.local', isRegistered: true, paid: true, patron: true, displayName: 'Patrono FC' })

const result = (over: Partial<DailyRematchResult> = {}): DailyRematchResult => ({
  points: 72, wins: 23, draws: 3, losses: 12, goalDifference: 31, finalPosition: 2, wonTitle: false, ...over,
})
const lower = () => result({ points: 68, wins: 21, draws: 5, goalDifference: 20 })
const friend = (userKey: string, displayName: string | null) => ({
  userKey, displayName, isMember: false, unread: 0, lastMessageId: null, lastMessageAt: null, presence: 'offline' as const, lastSeenAt: null,
})
function rematch(over: Partial<Rematch> = {}): Rematch {
  return {
    id: 'received-1', role: 'opponent', rival: { userKey: FULANO, displayName: 'Fulano' }, dailyNumber: 157,
    challengeDate: '2026-11-19', status: 'pending', mine: null, theirs: result(), createdAt: '2026-11-20T11:00:00Z', finishedAt: null,
    ...over,
  }
}
const sentRematch = (over: Partial<Rematch> = {}) => rematch({
  id: 'sent-1', role: 'challenger', rival: { userKey: BIA, displayName: 'Bia' }, mine: result(), theirs: null, ...over,
})

type Handlers = {
  onStart?: (config: GameConfig) => void | Promise<void>
  onUpsell?: (surface: string) => void
  onSignIn?: () => void
  onFriends?: () => void
  onHome?: () => void
}

function mount(value: AuthValue, handlers: Handlers = {}) {
  const tree = (authValue: AuthValue) => (
    <AuthCtx.Provider value={authValue}>
      <DailyRematch
        onBack={() => {}}
        onStart={handlers.onStart ?? (() => {})}
        onUpsell={handlers.onUpsell}
        onSignIn={handlers.onSignIn}
        onFriends={handlers.onFriends}
        onHome={handlers.onHome}
      />
    </AuthCtx.Provider>
  )
  const view = render(tree(value))
  return { ...view, setAuth: (next: AuthValue) => view.rerender(tree(next)) }
}

const section = (name: string) => screen.getByRole('region', { name })
const rowOf = (region: HTMLElement, text: string) =>
  within(region).getAllByRole('listitem').find((item) => item.textContent?.includes(text))!
const challengeButtons = () => screen.queryAllByRole('button', { name: /^(Desafiar|Challenge|Retar)/ })
const playButtons = () => screen.queryAllByRole('button', { name: /^(Jogar a revanche|Play the rematch|Jugar la revancha)/ })

let writeText: ReturnType<typeof vi.fn>

beforeEach(() => {
  setLang('pt')
  localStorage.clear()
  vi.spyOn(Date, 'now').mockReturnValue(NOW)
  for (const mock of Object.values(mocks)) mock.mockReset()
  mocks.confirmDailyArchiveDay.mockResolvedValue('same')
  mocks.fetchDailyRematches.mockResolvedValue({ ok: true, rematches: [] })
  mocks.fetchFriendsOverview.mockResolvedValue({
    ok: true, me: { userKey: key('f') }, friends: [friend(FULANO, 'Fulano'), friend(BIA, null)], incoming: [], outgoing: [], blocked: [],
  })
  writeText = vi.fn(async () => {})
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined })
  localStorage.clear()
  setLang('pt')
})

describe('a Patrono', () => {
  it('sees today\'s Daily and the friends list, with no lock, and challenges a friend on it', async () => {
    const created = sentRematch({ id: 'new-1', rival: { userKey: FULANO, displayName: 'Fulano' }, dailyNumber: TODAY, challengeDate: '2026-11-20' })
    mocks.createDailyRematch.mockResolvedValue({ ok: true, created: true, rematch: created })
    mount(patron())

    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Revanches')
    const today = dailyChallengeFor('br', challengeDayIndex(NOW))
    expect(today.number).toBe(TODAY)
    const send = section('Desafiar um amigo')
    // The Daily is named once the list answered: the Dailies open to a rematch come with it.
    expect((await within(send).findByText(`#${TODAY} · ${competitionName(today.league, today.mode)}`)).parentElement?.textContent)
      .toBe(`Desafio de hoje: #${TODAY} · ${competitionName(today.league, today.mode)}`)
    expect(within(send).queryByRole('group')).toBeNull()
    expect(document.querySelector('.patron-badge')).toBeNull()
    expect(screen.queryByText(/Só o Patrono/)).toBeNull()

    // A friend without a nick is named by the start of the public key.
    await waitFor(() => expect(within(send).getAllByRole('listitem')).toHaveLength(2))
    expect(within(send).getAllByRole('listitem').map((item) => item.querySelector('.daily-rematch-rival')?.textContent))
      .toEqual(['Fulano', 'bbbbbbbb'])
    expect(challengeButtons()).toHaveLength(2)

    fireEvent.click(screen.getByRole('button', { name: 'Desafiar Fulano' }))
    await waitFor(() => expect(within(rowOf(send, 'Fulano')).getByRole('status').textContent).toBe('✓ Revanche enviada'))
    expect(mocks.createDailyRematch).toHaveBeenCalledTimes(1)
    expect(mocks.createDailyRematch).toHaveBeenCalledWith(FULANO, TODAY)
    // The row now tells the friend instead of challenging again, and the rematch is in "Enviadas".
    expect(within(rowOf(send, 'Fulano')).queryByRole('button', { name: /Desafiar/ })).toBeNull()
    expect(rowOf(section('Enviadas'), 'Fulano').textContent).toContain('Aguardando Fulano')
    expect(challengeButtons()).toHaveLength(1)

    fireEvent.click(within(rowOf(send, 'Fulano')).getByRole('button', { name: 'Avisar o amigo' }))
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1))
    const text = writeText.mock.calls[0][0] as string
    expect(text).toContain(`Desafio do Dia #${TODAY}`)
    expect(text.endsWith(`${location.origin}/revanches`)).toBe(true)
    await waitFor(() => expect(within(rowOf(send, 'Fulano')).getByRole('button').textContent).toBe('✔ Copiado'))
  })

  it('shows a rematch of today already sent, without asking the server again', async () => {
    mocks.fetchDailyRematches.mockResolvedValue({
      ok: true,
      rematches: [
        sentRematch({ dailyNumber: TODAY, challengeDate: '2026-11-20', status: 'declined' }),
        // Yesterday's rematch with Fulano does not take today's button away.
        sentRematch({ id: 'sent-2', rival: { userKey: FULANO, displayName: 'Fulano' } }),
      ],
    })
    mount(patron())
    const send = section('Desafiar um amigo')
    await waitFor(() => expect(within(rowOf(send, 'bbbbbbbb')).getByRole('status').textContent).toBe('Revanche recusada'))
    expect(within(rowOf(send, 'bbbbbbbb')).queryByRole('button')).toBeNull()
    expect(within(rowOf(send, 'Fulano')).getByRole('button', { name: 'Desafiar Fulano' })).toBeTruthy()
    expect(mocks.createDailyRematch).not.toHaveBeenCalled()
  })

  it.each([
    ['no-score', 'Jogue o Desafio de hoje para desafiar um amigo.'],
    ['not-friends', 'Não dá para desafiar este amigo agora.'],
    ['invalid-opponent', 'Não dá para desafiar este amigo agora.'],
    ['network', 'Sem conexão. Tente novamente.'],
  ] as const)('says in plain words why the server refused (%s), and sends nothing', async (error, text) => {
    mocks.createDailyRematch.mockResolvedValue({ ok: false, error })
    const onHome = vi.fn()
    mount(patron(), { onHome })
    fireEvent.click(await screen.findByRole('button', { name: 'Desafiar Fulano' }))
    const alert = await within(section('Desafiar um amigo')).findByRole('alert')
    expect(alert.textContent).toContain(text)
    // A friend who blocked this account is still on its list: the words never say why.
    expect(alert.textContent).not.toMatch(/lista|bloque/i)
    expect(screen.queryByText(/Revanche enviada/)).toBeNull()
    expect(challengeButtons()).toHaveLength(2)
    // Without a ranked result of today the way out is the Daily itself.
    const toDaily = within(alert).queryByRole('button', { name: 'Ir para o Desafio' })
    expect(!!toDaily).toBe(error === 'no-score')
    if (toDaily) {
      fireEvent.click(toDaily)
      expect(onHome).toHaveBeenCalledTimes(1)
    }
  })

  it('sends one rematch at a time', async () => {
    let release: (value: unknown) => void = () => {}
    mocks.createDailyRematch.mockReturnValue(new Promise((resolve) => { release = resolve }))
    mount(patron())
    fireEvent.click(await screen.findByRole('button', { name: 'Desafiar Fulano' }))
    for (const button of challengeButtons()) expect((button as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Desafiar bbbbbbbb' }))
    expect(mocks.createDailyRematch).toHaveBeenCalledTimes(1)
    await act(async () => { release({ ok: false, error: 'network' }) })
    await waitFor(() => expect((challengeButtons()[0] as HTMLButtonElement).disabled).toBe(false))
  })

  it('reads the tier again at the click: a Patrono whose tier ended gets the plans page, not a rematch', async () => {
    const onUpsell = vi.fn()
    // The session object is the one the screen holds: the tier ends between the render and the tap.
    const value = patron()
    mount(value, { onUpsell })
    const button = await screen.findByRole('button', { name: 'Desafiar Fulano' })
    value.patron = false
    fireEvent.click(button)
    await waitFor(() => expect(onUpsell).toHaveBeenCalledWith(PATRON_DAILY_REMATCH_SURFACE))
    expect(mocks.createDailyRematch).not.toHaveBeenCalled()
  })

  it('leads to the Friends screen when the list is empty, and offers a retry when it did not load', async () => {
    mocks.fetchFriendsOverview.mockResolvedValue({ ok: true, me: { userKey: key('f') }, friends: [], incoming: [], outgoing: [], blocked: [] })
    const onFriends = vi.fn()
    mount(patron(), { onFriends })
    expect(await screen.findByText('Sua lista de amigos ainda está vazia.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Adicionar amigos' }))
    expect(onFriends).toHaveBeenCalledTimes(1)

    cleanup()
    mocks.fetchFriendsOverview.mockReset().mockResolvedValueOnce({ ok: false, error: 'network' })
      .mockResolvedValue({ ok: true, me: { userKey: key('f') }, friends: [friend(FULANO, 'Fulano')], incoming: [], outgoing: [], blocked: [] })
    mount(patron())
    const send = section('Desafiar um amigo')
    fireEvent.click(within(await within(send).findByRole('alert')).getByRole('button', { name: 'tentar de novo' }))
    expect(await screen.findByRole('button', { name: 'Desafiar Fulano' })).toBeTruthy()
  })
})

describe('everybody else', () => {
  it.each([
    ['a visitor', visitor],
    ['a free account', freeAccount],
    ['a member', member],
  ])('shows %s the challenge locked, with the PATRONO badge, the reason and the call', async (_who, value) => {
    const onUpsell = vi.fn()
    const account = value()
    mount(account, { onUpsell })

    const send = section('Desafiar um amigo')
    expect(send.querySelector('.daily-archive-lock .patron-badge')?.textContent).toBe('PATRONO')
    expect(within(send).getByText('Só o Patrono desafia um amigo para a revanche do Desafio do Dia.')).toBeTruthy()

    // Nothing on the page sends a rematch, and no friends list is read for it.
    expect(challengeButtons()).toHaveLength(0)
    expect(within(send).queryByRole('listitem')).toBeNull()
    expect(within(send).queryByText(/Desafio de hoje/)).toBeNull()
    expect(mocks.fetchFriendsOverview).not.toHaveBeenCalled()

    fireEvent.click(within(send).getByRole('button', { name: 'Ver como ter' }))
    expect(onUpsell).toHaveBeenCalledWith(PATRON_DAILY_REMATCH_SURFACE)
    expect(mocks.trackEvent).toHaveBeenCalledWith('membership_cta_clicked', { surface: 'patron_daily_rematch_lock', action: 'see_patron' })
    expect(mocks.createDailyRematch).not.toHaveBeenCalled()

    // The lists are for an account: a visitor is asked to sign in, and the server is not.
    if (account.isRegistered) {
      await waitFor(() => expect(mocks.fetchDailyRematches).toHaveBeenCalledTimes(1))
      expect(await within(section('Recebidas')).findByText('Nenhum amigo te desafiou nos últimos 30 dias.')).toBeTruthy()
      expect(within(section('Enviadas')).getByText('Nenhuma revanche enviada nos últimos 30 dias.')).toBeTruthy()
    } else {
      expect(screen.queryByRole('region', { name: 'Recebidas' })).toBeNull()
      expect(screen.getByText(/Jogar a revanche é grátis\./)).toBeTruthy()
      expect(mocks.fetchDailyRematches).not.toHaveBeenCalled()
    }
  })

  it('offers the sign-in to a visitor only', () => {
    const onSignIn = vi.fn()
    mount(visitor(), { onSignIn })
    fireEvent.click(screen.getByRole('button', { name: 'Já é Patrono? Entre na sua conta.' }))
    fireEvent.click(screen.getByRole('button', { name: 'Entrar ou criar conta' }))
    expect(onSignIn).toHaveBeenCalledTimes(2)
    cleanup()
    mount(member(), { onSignIn })
    expect(screen.queryByRole('button', { name: /Já é Patrono/ })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Entrar ou criar conta' })).toBeNull()
  })

  it.each([
    ['pt', 'Revanches', 'Desafiar um amigo', 'Só o Patrono desafia um amigo para a revanche do Desafio do Dia.', 'Ver como ter', 'PATRONO', 'Recebidas', 'Enviadas', 'Fulano fez 72 pts · 23V 3E 12D', 'Jogar', 'Recusar'],
    ['en', 'Rematches', 'Challenge a friend', 'Only a Patron challenges a friend to a Daily Challenge rematch.', 'See how to get it', 'PATRON', 'Received', 'Sent', 'Fulano made 72 pts · 23W 3D 12L', 'Play', 'Decline'],
    ['es', 'Revanchas', 'Retar a un amigo', 'Solo el Patrono reta a un amigo a la revancha del Desafío del Día.', 'Ver cómo tenerlo', 'PATRONO', 'Recibidas', 'Enviadas', 'Fulano hizo 72 pts · 23G 3E 12P', 'Jugar', 'Rechazar'],
  ] as const)('speaks %s', async (lang, title, send, reason, call, badge, received, sent, theirs, play, decline) => {
    setLang(lang)
    mocks.fetchDailyRematches.mockResolvedValue({ ok: true, rematches: [rematch()] })
    mount(freeAccount(), { onUpsell: vi.fn() })
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(title)
    expect(within(section(send)).getByText(reason)).toBeTruthy()
    expect(screen.getByRole('button', { name: call })).toBeTruthy()
    expect(document.querySelector('.daily-archive-lock .patron-badge')?.textContent).toBe(badge)
    expect(section(sent)).toBeTruthy()
    const row = await waitFor(() => rowOf(section(received), 'Fulano'))
    expect(row.querySelector('.daily-rematch-result')?.textContent).toBe(theirs)
    expect(within(row).getAllByRole('button').map((button) => button.textContent)).toEqual([play, decline])
  })
})

describe('while the profile of a signed-in account loads', () => {
  it('shows neither the lock nor a challenge button, so a Patrono never sees the lock', async () => {
    const view = mount({ ...patron(), paidResolved: false, patron: false, paid: false }, { onUpsell: vi.fn() })
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Revanches')
    expect(document.querySelector('.daily-archive-lock')).toBeNull()
    expect(document.querySelector('.patron-badge')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Ver como ter' })).toBeNull()
    expect(challengeButtons()).toHaveLength(0)
    expect(mocks.fetchFriendsOverview).not.toHaveBeenCalled()

    // The profile lands: a Patrono gets the friends, and the lock was never on screen.
    view.setAuth(patron())
    expect(await screen.findByRole('button', { name: 'Desafiar Fulano' })).toBeTruthy()
    expect(document.querySelector('.daily-archive-lock')).toBeNull()
  })
})

describe('a rematch received', () => {
  it('is played by a free account as a replay of that Daily, after the day was checked against what was published', async () => {
    mocks.fetchDailyRematches.mockResolvedValue({ ok: true, rematches: [rematch()] })
    const onStart = vi.fn()
    mount(freeAccount(), { onStart })
    const row = await waitFor(() => rowOf(section('Recebidas'), 'Fulano'))
    expect(row.querySelector('.daily-rematch-daily')?.textContent).toBe('#157 (19/11) · Eurocopa')
    expect(row.querySelector('.daily-rematch-result')?.textContent).toBe('Fulano fez 72 pts · 23V 3E 12D')

    fireEvent.click(within(row).getByRole('button', { name: 'Jogar a revanche contra Fulano' }))
    await waitFor(() => expect(onStart).toHaveBeenCalledTimes(1))
    const challenge = mocks.confirmDailyArchiveDay.mock.calls[0][0] as DailyChallenge
    expect(challenge.number).toBe(157)
    // The team name of the account goes with it; the menu's own name would win.
    expect(onStart).toHaveBeenCalledWith(dailyRematchConfig(rematch(), challenge, 'Livre'))
    expect(onStart.mock.calls[0][0]).toMatchObject({
      daily: 157, dailyReplay: 'rematch', dailyAttempt: DAILY_REPLAY_ATTEMPT, seed: challenge.seed,
      dailyRematch: { id: 'received-1', rivalName: 'Fulano' },
    })
  })

  it('does not start a day the server published with another deal, and says why on its row', async () => {
    mocks.fetchDailyRematches.mockResolvedValue({ ok: true, rematches: [rematch()] })
    mocks.confirmDailyArchiveDay.mockResolvedValue('differs')
    const onStart = vi.fn()
    mount(member(), { onStart })
    const row = await waitFor(() => rowOf(section('Recebidas'), 'Fulano'))
    fireEvent.click(within(row).getByRole('button', { name: /Jogar a revanche/ }))
    await waitFor(() => expect(within(row).getByRole('status').textContent)
      .toBe('Esta versão do jogo não repete este Desafio igual ao do dia.'))
    expect(onStart).not.toHaveBeenCalled()
    expect(playButtons()).toHaveLength(0)
    // It can still be turned down.
    expect(within(row).getByRole('button', { name: 'Recusar' })).toBeTruthy()
  })

  it('offers no play on a Daily this build no longer replays', async () => {
    // #100 was played on an engine version this build does not hold.
    mocks.fetchDailyRematches.mockResolvedValue({ ok: true, rematches: [rematch({ dailyNumber: 100, challengeDate: '2026-09-23' })] })
    expect(dailyReplayChallenge(challengeDayIndex(NOW) - (TODAY - 100), NOW)).toBeNull()
    mount(freeAccount())
    const row = await waitFor(() => rowOf(section('Recebidas'), 'Fulano'))
    expect(row.querySelector('.daily-rematch-daily')?.textContent).toBe('#100 (23/09)')
    expect(within(row).getByRole('status').textContent).toBe('Esta versão do jogo não repete este Desafio igual ao do dia.')
    expect(within(row).getAllByRole('button').map((button) => button.textContent)).toEqual(['Recusar'])
  })

  it('is declined by the one who received it, and leaves the list', async () => {
    mocks.fetchDailyRematches.mockResolvedValue({ ok: true, rematches: [rematch(), rematch({ id: 'received-2', rival: { userKey: BIA, displayName: 'Bia' } })] })
    mocks.declineDailyRematch.mockResolvedValue({ ok: true })
    mount(freeAccount())
    const received = section('Recebidas')
    await waitFor(() => expect(within(received).getAllByRole('listitem')).toHaveLength(2))
    fireEvent.click(within(rowOf(received, 'Fulano')).getByRole('button', { name: 'Recusar' }))
    await waitFor(() => expect(within(received).getAllByRole('listitem')).toHaveLength(1))
    expect(mocks.declineDailyRematch).toHaveBeenCalledWith('received-1')
    expect(rowOf(received, 'Bia')).toBeTruthy()

    // A refusal of the server keeps the row and says so.
    mocks.declineDailyRematch.mockResolvedValue({ ok: false, error: 'already-finished' })
    fireEvent.click(within(rowOf(received, 'Bia')).getByRole('button', { name: 'Recusar' }))
    expect((await screen.findByText('Esta revanche não está mais aberta.')).getAttribute('role')).toBe('alert')
    expect(within(received).getAllByRole('listitem')).toHaveLength(1)
  })

  it('shows both results of a finished one and who took it, with nothing left to play', async () => {
    mocks.fetchDailyRematches.mockResolvedValue({
      ok: true,
      rematches: [rematch({ status: 'finished', mine: lower(), finishedAt: '2026-11-20T11:30:00Z' })],
    })
    mount(freeAccount())
    const row = await waitFor(() => rowOf(section('Recebidas'), 'Fulano'))
    expect(row.classList.contains('is-finished')).toBe(true)
    expect(row.querySelector('.daily-rematch-outcome')?.textContent).toBe('Você 68 × 72 Fulano: revanche perdida')
    expect(row.querySelector('.daily-rematch-outcome')?.classList.contains('is-lost')).toBe(true)
    expect([...row.querySelectorAll('.daily-rematch-result')].map((line) => line.textContent))
      .toEqual(['Você: 68 pts · 21V 5E 12D', 'Fulano: 72 pts · 23V 3E 12D'])
    expect(within(row).queryByRole('button')).toBeNull()
  })
})

describe('a rematch of today\'s Daily (no free practice of a Daily still open)', () => {
  const todays = () => rematch({ dailyNumber: TODAY, challengeDate: '2026-11-20' })
  const today = dailyChallengeFor('br', challengeDayIndex(NOW))

  it('waits while this account has a ranked attempt of today left, and leads to the Daily', async () => {
    mocks.fetchDailyRematches.mockResolvedValue({ ok: true, rematches: [todays(), rematch({ id: 'received-2', rival: { userKey: BIA, displayName: 'Bia' } })] })
    const onStart = vi.fn()
    const onHome = vi.fn()
    mount(freeAccount(), { onStart, onHome })
    const received = section('Recebidas')
    const row = await waitFor(() => rowOf(received, 'Fulano'))
    expect(within(row).getByRole('status').textContent).toBe('Jogue o seu Desafio de hoje primeiro')
    expect(within(row).queryByRole('button', { name: /Jogar a revanche/ })).toBeNull()
    fireEvent.click(within(row).getByRole('button', { name: 'Ir para o Desafio' }))
    expect(onHome).toHaveBeenCalledTimes(1)
    expect(onStart).not.toHaveBeenCalled()
    // A rematch of a past day starts at once.
    expect(within(rowOf(received, 'Bia')).getByRole('button', { name: 'Jogar a revanche contra Bia' })).toBeTruthy()
  })

  it('opens once the attempts of today are used: one for a free account, two for a member', async () => {
    mocks.fetchDailyRematches.mockResolvedValue({ ok: true, rematches: [todays()] })
    recordDailyPlay(today.group, today.dayIndex, 'free-1')
    mount(freeAccount())
    expect(await screen.findByRole('button', { name: 'Jogar a revanche contra Fulano' })).toBeTruthy()

    cleanup()
    recordDailyPlay(today.group, today.dayIndex, 'member-1')
    mount(member())
    const row = await waitFor(() => rowOf(section('Recebidas'), 'Fulano'))
    expect(within(row).getByRole('status').textContent).toBe('Jogue o seu Desafio de hoje primeiro')
    cleanup()
    recordDailyPlay(today.group, today.dayIndex, 'member-1')
    mount(member())
    expect(await screen.findByRole('button', { name: 'Jogar a revanche contra Fulano' })).toBeTruthy()
  })

  it('says nothing of a row until the tier is in: the attempts follow it', async () => {
    mocks.fetchDailyRematches.mockResolvedValue({ ok: true, rematches: [todays()] })
    recordDailyPlay(today.group, today.dayIndex, 'member-1')
    const view = mount({ ...member(), paidResolved: false, paid: false })
    const row = await waitFor(() => rowOf(section('Recebidas'), 'Fulano'))
    // A member read as free would get "Jogar" here, with the second ranked attempt still open.
    expect(within(row).queryByRole('button')).toBeNull()
    expect(within(row).queryByRole('status')).toBeNull()
    view.setAuth(member())
    expect(within(rowOf(section('Recebidas'), 'Fulano')).getByRole('status').textContent).toBe('Jogue o seu Desafio de hoje primeiro')
  })
})

describe('the rematches sent', () => {
  it('says who is awaited, who declined and who took a finished one', async () => {
    mocks.fetchDailyRematches.mockResolvedValue({
      ok: true,
      rematches: [
        sentRematch(),
        sentRematch({ id: 'sent-2', rival: { userKey: FULANO, displayName: 'Fulano' }, status: 'declined' }),
        sentRematch({ id: 'sent-3', rival: { userKey: key('c'), displayName: 'Caio' }, status: 'finished', theirs: lower(), finishedAt: '2026-11-20T11:30:00Z' }),
      ],
    })
    mount(member())
    const sent = section('Enviadas')
    await waitFor(() => expect(within(sent).getAllByRole('listitem')).toHaveLength(3))
    expect(rowOf(sent, 'Bia').querySelector('.daily-rematch-state')?.textContent).toBe('Aguardando Bia')
    expect(rowOf(sent, 'Bia').querySelector('.daily-rematch-result')?.textContent).toBe('Você fez 72 pts · 23V 3E 12D')
    expect(rowOf(sent, 'Fulano').querySelector('.daily-rematch-state')?.textContent).toBe('Fulano recusou')
    expect(rowOf(sent, 'Caio').querySelector('.daily-rematch-outcome')?.textContent).toBe('Você 72 × 68 Caio: revanche vencida')
    // Nothing in "Enviadas" is a button: a rematch sent is only watched.
    expect(within(sent).queryByRole('button')).toBeNull()
    // None of them is a rematch received.
    expect(within(section('Recebidas')).queryByRole('listitem')).toBeNull()
  })

  it('offers a retry when the list did not load', async () => {
    mocks.fetchDailyRematches.mockResolvedValueOnce({ ok: false, error: 'network' })
      .mockResolvedValue({ ok: true, rematches: [sentRematch()] })
    mount(freeAccount())
    const alert = await screen.findByText(/Sem conexão/)
    fireEvent.click(within(alert.closest('[role="alert"]') as HTMLElement).getByRole('button', { name: 'tentar de novo' }))
    await waitFor(() => expect(rowOf(section('Enviadas'), 'Bia')).toBeTruthy())
    expect(screen.queryByText(/Sem conexão/)).toBeNull()
  })
})

describe('the way in from the Friends screen', () => {
  it.each([
    ['pt', 'Revanches'],
    ['en', 'Rematches'],
    ['es', 'Revanchas'],
  ] as const)('is a link beside the leagues one, in %s', (lang, label) => {
    setLang(lang)
    const onRematches = vi.fn()
    const onLeagues = vi.fn()
    const friends = (handlers: { onRematches?: () => void }) => render(
      <AuthCtx.Provider value={visitor()}>
        <Friends onBack={() => {}} onOpenProfile={() => {}} onLeagues={onLeagues} {...handlers} />
      </AuthCtx.Provider>,
    )
    friends({ onRematches })
    const link = screen.getByRole('button', { name: new RegExp(`${label}$`) })
    expect(link.classList.contains('friends-rematches-link')).toBe(true)
    expect(link.previousElementSibling?.classList.contains('friends-leagues-link')).toBe(true)
    fireEvent.click(link)
    expect(onRematches).toHaveBeenCalledTimes(1)
    expect(onLeagues).not.toHaveBeenCalled()
    // A host that passes no handler gets no link.
    cleanup()
    friends({})
    expect(document.querySelector('.friends-rematches-link')).toBeNull()
  })
})

describe('a rematch received before the ranked Daily of today', () => {
  const todays = () => rematch({ dailyNumber: TODAY, challengeDate: '2026-11-20' })

  it.each([
    ['pt', 'Jogue o seu Desafio de hoje primeiro', 'Ir para o Desafio', 'Recusar'],
    ['en', "Play today's Challenge of your own first", 'Go to the Challenge', 'Decline'],
    ['es', 'Juega primero tu Desafío de hoy', 'Ir al Desafío', 'Rechazar'],
  ] as const)('can be declined from the start, while it still waits (%s)', async (lang, wait, toDaily, decline) => {
    setLang(lang)
    mocks.fetchDailyRematches.mockResolvedValue({ ok: true, rematches: [todays()] })
    mocks.declineDailyRematch.mockResolvedValue({ ok: true })
    const onStart = vi.fn()
    mount(freeAccount(), { onStart, onHome: vi.fn() })
    const row = await waitFor(() => rowOf(screen.getAllByRole('region')[1], 'Fulano'))
    expect(within(row).getByRole('status').textContent).toBe(wait)
    // The way to the Daily first, the refusal after it; still nothing to play.
    expect(within(row).getAllByRole('button').map((button) => button.textContent)).toEqual([toDaily, decline])
    expect(playButtons()).toHaveLength(0)

    fireEvent.click(within(row).getByRole('button', { name: decline }))
    await waitFor(() => expect(screen.queryByText('Fulano')).toBeNull())
    expect(mocks.declineDailyRematch).toHaveBeenCalledTimes(1)
    expect(mocks.declineDailyRematch).toHaveBeenCalledWith('received-1')
    expect(onStart).not.toHaveBeenCalled()
  })

  it('keeps the row and says so when the server refuses the refusal', async () => {
    mocks.fetchDailyRematches.mockResolvedValue({ ok: true, rematches: [todays()] })
    mocks.declineDailyRematch.mockResolvedValue({ ok: false, error: 'network' })
    mount(freeAccount())
    const row = await waitFor(() => rowOf(section('Recebidas'), 'Fulano'))
    fireEvent.click(within(row).getByRole('button', { name: 'Recusar' }))
    expect((await screen.findByText('Sem conexão. Tente novamente.')).getAttribute('role')).toBe('alert')
    expect(within(rowOf(section('Recebidas'), 'Fulano')).getByRole('status').textContent).toBe('Jogue o seu Desafio de hoje primeiro')
  })
})

describe('the allowance of a Daily (10 rematches)', () => {
  const LIMIT_TEXT = 'Você já enviou 10 revanches deste Desafio. Amanhã tem outro.'
  const openDays = (sentToday: number, sentYesterday = 0, yesterdayScore = false) => [
    { dailyNumber: TODAY, challengeDate: '2026-11-20', hasScore: true, sent: sentToday },
    { dailyNumber: TODAY - 1, challengeDate: '2026-11-19', hasScore: yesterdayScore, sent: sentYesterday },
  ]
  const sentToday = (index: number, over: Partial<Rematch> = {}) => sentRematch({
    id: `sent-${index}`, rival: { userKey: key(String(index % 10)), displayName: `Amigo ${index}` },
    dailyNumber: TODAY, challengeDate: '2026-11-20', ...over,
  })
  /** The sentence of the limit, said as a status and not as an error. */
  const limitNote = (send: HTMLElement) => send.querySelector('.daily-rematch-note')

  it('turns "Desafiar" off and says the limit when the server counts 10 sent, without asking it', async () => {
    // The list shows one rematch only: the others are rows it hides (a friend who blocked this account).
    mocks.fetchDailyRematches.mockResolvedValue({
      ok: true, rematches: [sentToday(1, { rival: { userKey: BIA, displayName: null } })], days: openDays(10), limit: 10,
    })
    mount(patron())
    const send = section('Desafiar um amigo')
    const button = await screen.findByRole('button', { name: 'Desafiar Fulano' }) as HTMLButtonElement
    expect(button.disabled).toBe(true)
    expect(limitNote(send)?.textContent).toBe(LIMIT_TEXT)
    expect(limitNote(send)?.getAttribute('role')).toBe('status')
    expect(within(send).queryByRole('alert')).toBeNull()
    fireEvent.click(button)
    expect(mocks.createDailyRematch).not.toHaveBeenCalled()
    // A rematch already sent keeps its own action.
    expect(within(rowOf(send, 'bbbbbbbb')).getByRole('button', { name: 'Avisar o amigo' })).toBeTruthy()
  })

  it('counts the rematches of the list when the answer names no Daily', async () => {
    mocks.fetchDailyRematches.mockResolvedValue({
      ok: true, rematches: Array.from({ length: 10 }, (_, index) => sentToday(index)),
    })
    mount(patron())
    const send = section('Desafiar um amigo')
    expect((await screen.findByRole('button', { name: 'Desafiar Fulano' }) as HTMLButtonElement).disabled).toBe(true)
    expect(limitNote(send)?.textContent).toBe(LIMIT_TEXT)
    expect(challengeButtons()).toHaveLength(2)
    for (const button of challengeButtons()) expect((button as HTMLButtonElement).disabled).toBe(true)
  })

  it('leaves the buttons on below the limit, and closes at the 10th rematch sent on this screen', async () => {
    mocks.fetchDailyRematches.mockResolvedValue({ ok: true, rematches: [], days: openDays(9), limit: 10 })
    mocks.createDailyRematch.mockResolvedValue({
      ok: true, created: true,
      rematch: sentRematch({ id: 'new-10', rival: { userKey: FULANO, displayName: 'Fulano' }, dailyNumber: TODAY, challengeDate: '2026-11-20' }),
    })
    mount(patron())
    const send = section('Desafiar um amigo')
    const button = await screen.findByRole('button', { name: 'Desafiar Fulano' }) as HTMLButtonElement
    expect(button.disabled).toBe(false)
    expect(limitNote(send)).toBeNull()
    fireEvent.click(button)
    await waitFor(() => expect(within(rowOf(send, 'Fulano')).getByRole('status').textContent).toBe('✓ Revanche enviada'))
    expect(limitNote(send)?.textContent).toBe(LIMIT_TEXT)
    expect((screen.getByRole('button', { name: 'Desafiar bbbbbbbb' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Desafiar bbbbbbbb' }))
    expect(mocks.createDailyRematch).toHaveBeenCalledTimes(1)
  })

  it('does not count a rematch the server already had (the same friend again)', async () => {
    mocks.fetchDailyRematches.mockResolvedValue({ ok: true, rematches: [], days: openDays(9), limit: 10 })
    mocks.createDailyRematch.mockResolvedValue({
      ok: true, created: false,
      rematch: sentRematch({ id: 'old-1', rival: { userKey: FULANO, displayName: 'Fulano' }, dailyNumber: TODAY, challengeDate: '2026-11-20' }),
    })
    mount(patron())
    const send = section('Desafiar um amigo')
    fireEvent.click(await screen.findByRole('button', { name: 'Desafiar Fulano' }))
    await waitFor(() => expect(within(rowOf(send, 'Fulano')).getByRole('status').textContent).toBe('✓ Revanche enviada'))
    expect(limitNote(send)).toBeNull()
    expect((screen.getByRole('button', { name: 'Desafiar bbbbbbbb' }) as HTMLButtonElement).disabled).toBe(false)
  })

  it('closes on the refusal of the server too: the sentence stays as a status and the buttons go off', async () => {
    mocks.createDailyRematch.mockResolvedValue({ ok: false, error: 'limit' })
    mount(patron())
    const send = section('Desafiar um amigo')
    fireEvent.click(await screen.findByRole('button', { name: 'Desafiar Fulano' }))
    await waitFor(() => expect(limitNote(send)?.textContent).toBe(LIMIT_TEXT))
    expect(within(send).queryByRole('alert')).toBeNull()
    expect(challengeButtons()).toHaveLength(2)
    for (const button of challengeButtons()) expect((button as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Desafiar bbbbbbbb' }))
    expect(mocks.createDailyRematch).toHaveBeenCalledTimes(1)
  })

  it('is of one Daily: yesterday\'s, below its limit, still takes a rematch', async () => {
    mocks.fetchDailyRematches.mockResolvedValue({ ok: true, rematches: [], days: openDays(10, 3, true), limit: 10 })
    mount(patron())
    const send = section('Desafiar um amigo')
    expect((await screen.findByRole('button', { name: 'Desafiar Fulano' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(within(send).getByRole('button', { name: `Ontem · #${TODAY - 1}` }))
    expect(limitNote(send)).toBeNull()
    expect((screen.getByRole('button', { name: 'Desafiar Fulano' }) as HTMLButtonElement).disabled).toBe(false)
  })

  it('says the number the server allows', async () => {
    mocks.fetchDailyRematches.mockResolvedValue({ ok: true, rematches: [], days: openDays(3), limit: 3 })
    mount(patron())
    const send = section('Desafiar um amigo')
    expect((await screen.findByRole('button', { name: 'Desafiar Fulano' }) as HTMLButtonElement).disabled).toBe(true)
    expect(limitNote(send)?.textContent).toBe('Você já enviou 3 revanches deste Desafio. Amanhã tem outro.')
  })
})

describe('after midnight: the Daily just played is yesterday\'s', () => {
  const YESTERDAY = TODAY - 1
  const days = (todayScore: boolean, yesterdayScore: boolean) => [
    { dailyNumber: TODAY, challengeDate: '2026-11-20', hasScore: todayScore, sent: 0 },
    { dailyNumber: YESTERDAY, challengeDate: '2026-11-19', hasScore: yesterdayScore, sent: 0 },
  ]
  const nameOf = (dailyNumber: number) => {
    const challenge = dailyChallengeFor('br', challengeDayFromNumber(dailyNumber))
    return competitionName(challenge.league, challenge.mode)
  }
  const dayButtons = (send: HTMLElement) => within(within(send).getByRole('group')).getAllByRole('button')

  it('offers yesterday\'s Daily, where the result is, and sends the rematch on it', async () => {
    mocks.fetchDailyRematches.mockResolvedValue({ ok: true, rematches: [], days: days(false, true), limit: 10 })
    mocks.createDailyRematch.mockResolvedValue({
      ok: true, created: true,
      rematch: sentRematch({ id: 'new-1', rival: { userKey: FULANO, displayName: 'Fulano' }, dailyNumber: YESTERDAY, challengeDate: '2026-11-19' }),
    })
    mount(patron(), { onHome: vi.fn() })
    const send = section('Desafiar um amigo')
    await screen.findByRole('button', { name: 'Desafiar Fulano' })
    expect(within(send).getByRole('group').getAttribute('aria-label')).toBe('Qual Desafio')
    expect(dayButtons(send).map((button) => [button.textContent, button.getAttribute('aria-pressed')])).toEqual([
      [`Hoje · #${TODAY}`, 'false'],
      [`Ontem · #${YESTERDAY}`, 'true'],
    ])
    expect(send.querySelector('.daily-rematch-today')?.textContent).toBe(`Desafio de ontem: #${YESTERDAY} · ${nameOf(YESTERDAY)}`)
    // Nothing tells the player to play today's Daily before any tap.
    expect(within(send).queryByRole('alert')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Desafiar Fulano' }))
    await waitFor(() => expect(within(rowOf(send, 'Fulano')).getByRole('status').textContent).toBe('✓ Revanche enviada'))
    expect(mocks.createDailyRematch).toHaveBeenCalledWith(FULANO, YESTERDAY)
    expect(rowOf(section('Enviadas'), 'Fulano').querySelector('.daily-rematch-daily')?.textContent).toContain(`#${YESTERDAY}`)

    fireEvent.click(within(rowOf(send, 'Fulano')).getByRole('button', { name: 'Avisar o amigo' }))
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1))
    expect(writeText.mock.calls[0][0]).toContain(`Desafio do Dia #${YESTERDAY}`)
  })

  it.each(['light', 'dark'])('keeps the selected day label at 4.5:1 or more in %s theme', async (theme) => {
    mocks.fetchDailyRematches.mockResolvedValue({ ok: true, rematches: [], days: days(false, true), limit: 10 })
    const root = document.documentElement
    const previousTheme = root.getAttribute('data-theme')
    root.dataset.theme = theme
    try {
      mount(patron())
      const group = within(await screen.findByRole('group', { name: 'Qual Desafio' }))
      const stylesheets = ['index.css', 'screens/DailyArchive.css', 'screens/DailyRematch.css'].map(
        (path) => readFileSync(resolve(__dirname, '../src', path), 'utf8'),
      )
      for (const width of [360, 1280]) {
        const css = createCssResolver(stylesheets, { width, hover: width >= 1024 })
        const checkContrast = (button: HTMLElement) => {
          const { color: background } = css.background(button)
          const ratio = contrastRatio(over(css.textColor(button), background), background)
          expect(ratio, `${theme} ${width}px ${button.textContent}: ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5)
        }
        for (const label of [`Ontem · #${YESTERDAY}`, `Hoje · #${TODAY}`]) {
          fireEvent.click(group.getByRole('button', { name: label }))
          checkContrast(group.getByRole('button', { name: label, pressed: true }))
        }
      }
    } finally {
      if (previousTheme === null) root.removeAttribute('data-theme')
      else root.dataset.theme = previousTheme
    }
  })

  it('still offers today\'s Daily: picked, it sends on today and says what is missing there', async () => {
    mocks.fetchDailyRematches.mockResolvedValue({
      ok: true, days: days(false, true), limit: 10,
      // The rematch of yesterday with Bia marks her row on yesterday's Daily only.
      rematches: [sentRematch()],
    })
    mocks.createDailyRematch.mockResolvedValue({ ok: false, error: 'no-score' })
    const onHome = vi.fn()
    mount(patron(), { onHome })
    const send = section('Desafiar um amigo')
    await waitFor(() => expect(within(rowOf(send, 'bbbbbbbb')).getByRole('status').textContent).toBe('✓ Revanche enviada'))

    fireEvent.click(within(send).getByRole('button', { name: `Hoje · #${TODAY}` }))
    expect(dayButtons(send).map((button) => button.getAttribute('aria-pressed'))).toEqual(['true', 'false'])
    expect(send.querySelector('.daily-rematch-today')?.textContent).toBe(`Desafio de hoje: #${TODAY} · ${nameOf(TODAY)}`)
    expect(within(rowOf(send, 'bbbbbbbb')).queryByRole('status')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Desafiar bbbbbbbb' }))
    const alert = await within(send).findByRole('alert')
    expect(mocks.createDailyRematch).toHaveBeenCalledWith(BIA, TODAY)
    expect(alert.textContent).toContain('Jogue o Desafio de hoje para desafiar um amigo.')
    fireEvent.click(within(alert).getByRole('button', { name: 'Ir para o Desafio' }))
    expect(onHome).toHaveBeenCalledTimes(1)
    // Back on yesterday's the message of today's is gone.
    fireEvent.click(within(send).getByRole('button', { name: `Ontem · #${YESTERDAY}` }))
    expect(within(send).queryByRole('alert')).toBeNull()
  })

  it('opens on today\'s Daily when it has a result too, with yesterday\'s one tap away', async () => {
    mocks.fetchDailyRematches.mockResolvedValue({ ok: true, rematches: [], days: days(true, true), limit: 10 })
    mocks.createDailyRematch.mockResolvedValue({ ok: false, error: 'network' })
    mount(patron())
    const send = section('Desafiar um amigo')
    await screen.findByRole('button', { name: 'Desafiar Fulano' })
    expect(dayButtons(send).map((button) => button.getAttribute('aria-pressed'))).toEqual(['true', 'false'])
    fireEvent.click(screen.getByRole('button', { name: 'Desafiar Fulano' }))
    await waitFor(() => expect(mocks.createDailyRematch).toHaveBeenCalledWith(FULANO, TODAY))
  })

  it.each([
    ['no result in either', false, false],
    ['a result of today only', true, false],
  ] as const)('offers today\'s Daily alone with %s: yesterday\'s cannot be played any more', async (_what, todayScore, yesterdayScore) => {
    mocks.fetchDailyRematches.mockResolvedValue({ ok: true, rematches: [], days: days(todayScore, yesterdayScore), limit: 10 })
    mount(patron())
    const send = section('Desafiar um amigo')
    await screen.findByRole('button', { name: 'Desafiar Fulano' })
    expect(within(send).queryByRole('group')).toBeNull()
    expect(send.querySelector('.daily-rematch-today')?.textContent).toBe(`Desafio de hoje: #${TODAY} · ${nameOf(TODAY)}`)
  })

  it('follows the Dailies of the server, not the clock of the device', async () => {
    // The device is still on #158; the server already opened #159, and #158 is its yesterday.
    mocks.fetchDailyRematches.mockResolvedValue({
      ok: true, rematches: [], limit: 10,
      days: [
        { dailyNumber: TODAY + 1, challengeDate: '2026-11-21', hasScore: false, sent: 0 },
        { dailyNumber: TODAY, challengeDate: '2026-11-20', hasScore: true, sent: 0 },
      ],
    })
    mount(patron())
    const send = section('Desafiar um amigo')
    await screen.findByRole('button', { name: 'Desafiar Fulano' })
    expect(dayButtons(send).map((button) => [button.textContent, button.getAttribute('aria-pressed')])).toEqual([
      [`Hoje · #${TODAY + 1}`, 'false'],
      [`Ontem · #${TODAY}`, 'true'],
    ])
  })

  it('asks the server again when the day turned with the screen open', async () => {
    mocks.fetchDailyRematches
      .mockResolvedValueOnce({ ok: true, rematches: [], days: days(false, true), limit: 10 })
      .mockResolvedValue({
        ok: true, rematches: [], limit: 10,
        days: [
          { dailyNumber: TODAY + 1, challengeDate: '2026-11-21', hasScore: false, sent: 0 },
          { dailyNumber: TODAY, challengeDate: '2026-11-20', hasScore: false, sent: 0 },
        ],
      })
    mocks.createDailyRematch.mockResolvedValue({ ok: false, error: 'invalid-day' })
    mount(patron())
    const send = section('Desafiar um amigo')
    fireEvent.click(await screen.findByRole('button', { name: 'Desafiar Fulano' }))
    expect((await within(send).findByRole('alert')).textContent).toContain('Este Desafio já fechou para revanches: vale o de hoje e o de ontem.')
    await waitFor(() => expect(mocks.fetchDailyRematches).toHaveBeenCalledTimes(2))
    // Yesterday's is closed now: the section is back to one Daily, the new one of today.
    await waitFor(() => expect(within(send).queryByRole('group')).toBeNull())
    expect(send.querySelector('.daily-rematch-today')?.textContent).toBe(`Desafio de hoje: #${TODAY + 1} · ${nameOf(TODAY + 1)}`)
  })

  it('does not send the player to today\'s Daily when it is yesterday\'s result that is gone', async () => {
    mocks.fetchDailyRematches
      .mockResolvedValueOnce({ ok: true, rematches: [], days: days(false, true), limit: 10 })
      .mockResolvedValue({ ok: true, rematches: [], days: days(false, false), limit: 10 })
    mocks.createDailyRematch.mockResolvedValue({ ok: false, error: 'no-score' })
    mount(patron(), { onHome: vi.fn() })
    const send = section('Desafiar um amigo')
    fireEvent.click(await screen.findByRole('button', { name: 'Desafiar Fulano' }))
    const alert = await within(send).findByRole('alert')
    expect(mocks.createDailyRematch).toHaveBeenCalledWith(FULANO, YESTERDAY)
    expect(alert.textContent?.trim()).toBe('Não achamos um resultado seu no Desafio de ontem.')
    expect(within(alert).queryByRole('button')).toBeNull()
    await waitFor(() => expect(mocks.fetchDailyRematches).toHaveBeenCalledTimes(2))
  })

  it.each([
    ['pt', 'Qual Desafio', 'Hoje', 'Ontem', 'Desafio de ontem'],
    ['en', 'Which Challenge', 'Today', 'Yesterday', "Yesterday's Challenge"],
    ['es', 'Qué Desafío', 'Hoy', 'Ayer', 'Desafío de ayer'],
  ] as const)('names the two Dailies in %s', async (lang, group, today, yesterday, line) => {
    setLang(lang)
    mocks.fetchDailyRematches.mockResolvedValue({ ok: true, rematches: [], days: days(false, true), limit: 10 })
    mount(patron())
    const send = screen.getAllByRole('region')[0]
    await waitFor(() => expect(within(send).getByRole('group').getAttribute('aria-label')).toBe(group))
    expect(dayButtons(send).map((button) => button.textContent)).toEqual([`${today} · #${TODAY}`, `${yesterday} · #${YESTERDAY}`])
    expect(send.querySelector('.daily-rematch-today')?.textContent).toBe(`${line}: #${YESTERDAY} · ${nameOf(YESTERDAY)}`)
  })

  it('names no Daily until the list answered, and falls back to today\'s by the device when it fails', async () => {
    let release: (value: unknown) => void = () => {}
    mocks.fetchDailyRematches.mockReturnValue(new Promise((resolve) => { release = resolve }))
    mount(patron())
    const send = section('Desafiar um amigo')
    await waitFor(() => expect(mocks.fetchFriendsOverview).toHaveBeenCalled())
    expect(send.querySelector('.daily-rematch-today')).toBeNull()
    expect(challengeButtons()).toHaveLength(0)
    await act(async () => { release({ ok: false, error: 'network' }) })
    expect(send.querySelector('.daily-rematch-today')?.textContent).toBe(`Desafio de hoje: #${TODAY} · ${nameOf(TODAY)}`)
    expect(await screen.findByRole('button', { name: 'Desafiar Fulano' })).toBeTruthy()
  })
})
