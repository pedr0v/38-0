// @vitest-environment jsdom
import './dom-setup'
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { NotificationCenter } from '../src/components/NotificationCenter'
import { setLang } from '../src/i18n'
import { setPassNowForTests } from '../src/multiplayerPassLive'
import { PASS_MILES_NOTICE, passMilesNoticeListed, passMilesNoticeReceipt, passMilesNoticeText, passMilesNoticeUnread } from '../src/passMilesNotice'
import { SEASON_7_DAY, SEASON_7_EVE, SEASON_8_DAY } from './season7'
const state = vi.hoisted(() => ({ list: vi.fn(), dismiss: vi.fn(), accept: vi.fn(), decline: vi.fn(), refresh: vi.fn(), native: false, registered: true }))
vi.mock('../src/authContext', () => ({ useAuth: () => ({ isRegistered: state.registered, userId: 'user' }) }))
vi.mock('../src/leagueInvites', () => ({ listLeagueInvites: state.list, dismissLeagueInvite: state.dismiss }))
// The reload of the friends on every opening runs against the real store in push-friend-request-tap.test.tsx.
vi.mock('../src/friendsStore', () => ({ refreshFriends: state.refresh }))
vi.mock('../src/friends', () => ({ acceptFriendRequest: state.accept, declineFriendRequest: state.decline, friendDisplayName: (f: { displayName: string }) => f.displayName }))
vi.mock('../src/native', () => ({ isNativeExperience: () => state.native, NATIVE_BACK_REQUEST: 'native-back-request' }))
vi.mock('../src/components/AppLaunchNotice', () => ({ AppLaunchNotice: ({ onClose, manual }: { onClose: () => void; manual: boolean }) => <button onClick={onClose}>Replay app {String(manual)}</button> }))
vi.mock('../src/components/LifetimePromoModal', () => ({ LifetimePromoModal: ({ onClose }: { onClose: () => void }) => <button onClick={onClose}>Replay lifetime</button> }))
const props = () => ({ open: true, onClose: vi.fn(), friends: { me: { userKey: 'me' }, friends: [], incoming: [{ userKey: 'friend', displayName: 'Amigo', isMember: false }], outgoing: [], blocked: [] }, onFriends: vi.fn(), onLeague: vi.fn(), onSignIn: vi.fn(), onBuy: vi.fn(), onCount: vi.fn() })
beforeEach(() => { setLang('pt'); state.native = false; state.registered = true; state.list.mockReset().mockResolvedValue([{ id: 'invite', leagueKey: 'ABCDEFGH', leagueName: 'Liga do bairro', createdAt: '2026-09-28' }]); state.dismiss.mockReset().mockResolvedValue(undefined); state.accept.mockReset().mockResolvedValue({ ok: true }); state.decline.mockReset().mockResolvedValue({ ok: true }); state.refresh.mockReset().mockResolvedValue({ ok: true }) })
afterEach(cleanup)
// The notice of the Passport miles joins the center when season 7 starts. These tests run on the eve;
// the describe of the notice says its own moments.
beforeEach(() => { localStorage.clear(); setPassNowForTests(Date.parse(SEASON_7_EVE)) })
afterEach(() => setPassNowForTests(null))
it('combines requests and league invitations, and opens the league without silently joining', async () => {
  const p = props(); render(<NotificationCenter {...p} />)
  await screen.findByText('Liga do bairro')
  // onCount is reported from a passive effect, which React may flush after findByText already
  // matched the committed invitation under load. Wait for the count instead of reading it once.
  await waitFor(() => expect(p.onCount).toHaveBeenLastCalledWith(2))
  fireEvent.click(screen.getByText('Aceitar'))
  await waitFor(() => expect(state.accept).toHaveBeenCalledWith('friend', 'notifications'))
  fireEvent.click(screen.getByText('Ver liga →'))
  expect(p.onLeague).toHaveBeenCalledWith('ABCDEFGH')
  expect(p.onClose).toHaveBeenCalled()
})
it('reopens archived popups and returns to the center', async () => {
  render(<NotificationCenter {...props()} />)
  fireEvent.click(screen.getByText('Reabrir aviso do app →'))
  fireEvent.click(screen.getByText('Replay app true'))
  fireEvent.click(screen.getByText('Reabrir aviso do vitalício →'))
  fireEvent.click(screen.getByText('Replay lifetime'))
  expect(screen.getByText('Notificações')).toBeTruthy()
  await screen.findByText('Liga do bairro')
})
it('keeps failed declines visible and reports errors', async () => {
  state.dismiss.mockRejectedValue(new Error('offline'))
  render(<NotificationCenter {...props()} />)
  await screen.findByText('Liga do bairro')
  expect(state.refresh.mock.calls).toEqual([[{ force: true }]])
  expect(screen.queryByRole('alert')).toBeNull()
  fireEvent.click(screen.getAllByText('Recusar')[1])
  await screen.findByRole('alert')
  expect(screen.getByText('Liga do bairro')).toBeTruthy()
})
it('logs why the invitations failed to reload on focus, warns, and stops loading', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  try {
    const reason = new Error('offline')
    state.list.mockRejectedValue(reason)
    render(<NotificationCenter {...props()} />)
    expect(screen.getByText('Buscando convites…')).toBeTruthy()
    await screen.findByRole('alert')
    expect(warn).toHaveBeenCalledWith('[notifications] league invitations failed:', reason)
    expect(screen.queryByText('Buscando convites…')).toBeNull()
    state.list.mockResolvedValue([{ id: 'invite', leagueKey: 'ABCDEFGH', leagueName: 'Liga do bairro', createdAt: '2026-09-28' }])
    fireEvent.focus(window)
    await screen.findByText('Liga do bairro')
    expect(screen.queryByRole('alert')).toBeNull()
    const again = new Error('timeout')
    state.list.mockRejectedValue(again)
    fireEvent.focus(window)
    await screen.findByRole('alert')
    expect(state.list).toHaveBeenCalledTimes(3)
    expect(warn).toHaveBeenLastCalledWith('[notifications] league invitations failed:', again)
    expect(screen.getByText('Liga do bairro')).toBeTruthy()
  } finally {
    warn.mockRestore()
  }
})
it('does not show web billing and installation announcements inside native apps', async () => {
  state.native = true
  render(<NotificationCenter {...props()} />)
  expect(screen.queryByText('Reabrir aviso do app →')).toBeNull()
  expect(screen.queryByText('Reabrir aviso do vitalício →')).toBeNull()
  await screen.findByText('Liga do bairro')
})
it('lets guests revisit announcements without querying private invitations', () => {
  state.registered = false
  render(<NotificationCenter {...props()} friends={null} />)
  expect(screen.getByText('Reabrir aviso do app →')).toBeTruthy()
  expect(state.list).not.toHaveBeenCalled()
  expect(state.refresh).not.toHaveBeenCalled()
})

// The Passport miles (owner's decision, 22/11/2026): the novelty is a line of the center that counts
// as one unread notification, never a dialog.
describe('the notice of the Passport miles', () => {
  const TITLE = 'O Passaporte agora tem milhas'
  const at = (moment: string) => setPassNowForTests(Date.parse(moment))

  it('is not listed before season 7 and is listed from its first instant on', () => {
    const start = Date.parse('2026-11-30T03:00:00.000Z')
    expect([passMilesNoticeListed(start - 1), passMilesNoticeListed(start), passMilesNoticeListed(Date.parse(SEASON_8_DAY))]).toEqual([false, true, true])
    // Unread during season 7 only, and until this device shows it to the account.
    expect([passMilesNoticeUnread('user', start - 1), passMilesNoticeUnread('user', start), passMilesNoticeUnread('user', Date.parse(SEASON_8_DAY))]).toEqual([false, true, false])
    localStorage.setItem(passMilesNoticeReceipt('user'), 'seen')
    expect([passMilesNoticeUnread('user', start), passMilesNoticeUnread('other', start), passMilesNoticeUnread(null, start)]).toEqual([false, true, true])
    expect([passMilesNoticeReceipt('user'), passMilesNoticeReceipt(null)]).toEqual([`${PASS_MILES_NOTICE}:user`, `${PASS_MILES_NOTICE}:guest`])

    render(<NotificationCenter {...props()} onPassport={vi.fn()} />)
    expect(screen.queryByText(TITLE)).toBeNull()
  })

  it('counts as one unread notification until the center opens, and opens the Passport', async () => {
    at(SEASON_7_DAY)
    const p = { ...props(), onPassport: vi.fn() }
    // Closed: the count already has it (1 request + 1 invitation + the notice).
    const view = render(<NotificationCenter {...p} open={false} />)
    await waitFor(() => expect(p.onCount).toHaveBeenLastCalledWith(3))
    expect(screen.queryByText(TITLE)).toBeNull()
    expect(localStorage.getItem(passMilesNoticeReceipt('user'))).toBeNull()

    // Open: the line is marked as new and the device keeps the receipt.
    view.rerender(<NotificationCenter {...p} open />)
    const article = (await screen.findByText(TITLE)).closest('article') as HTMLElement
    expect(article.classList.contains('is-unread')).toBe(true)
    expect(article.querySelector('small')?.textContent).toBe('30.11.2026 · MULTIPLAYER · NOVO')
    expect(article.querySelector('p')?.textContent).toBe(
      'Toda sala rende milhas, que sobem seu Passaporte por 30 níveis. Jogar campeonatos diferentes sobe mais rápido, e o bônus dos pontos da temporada vem em degraus: nível 10 ×1,02, nível 20 ×1,05 e nível 30 ×1,10.',
    )
    expect(localStorage.getItem(passMilesNoticeReceipt('user'))).toBe('seen')
    // It is the first line of the announcements.
    expect(article.parentElement?.querySelector('article')).toBe(article)
    // No dialog: the notice is a line of the center.
    expect(document.querySelector('dialog')).toBeNull()

    // Closed again: the count drops, and the next opening shows it as read.
    view.rerender(<NotificationCenter {...p} open={false} />)
    await waitFor(() => expect(p.onCount).toHaveBeenLastCalledWith(2))
    view.rerender(<NotificationCenter {...p} open />)
    const read = (await screen.findByText(TITLE)).closest('article') as HTMLElement
    expect(read.classList.contains('is-unread')).toBe(false)
    expect(read.querySelector('small')?.textContent).toBe('30.11.2026 · MULTIPLAYER')

    fireEvent.click(screen.getByText('Ver meu Passaporte →'))
    expect(p.onPassport).toHaveBeenCalledTimes(1)
    expect(p.onClose).toHaveBeenCalled()
  })

  it('stays read for the account on this device, and is no longer news in season 8', async () => {
    at(SEASON_7_DAY)
    localStorage.setItem(passMilesNoticeReceipt('user'), 'seen')
    const p = { ...props(), onPassport: vi.fn() }
    render(<NotificationCenter {...p} />)
    expect((await screen.findByText(TITLE)).closest('article')?.classList.contains('is-unread')).toBe(false)
    await waitFor(() => expect(p.onCount).toHaveBeenLastCalledWith(2))
    cleanup()

    localStorage.clear()
    at(SEASON_8_DAY)
    const later = { ...props(), onPassport: vi.fn() }
    render(<NotificationCenter {...later} />)
    expect((await screen.findByText(TITLE)).closest('article')?.classList.contains('is-unread')).toBe(false)
    await waitFor(() => expect(later.onCount).toHaveBeenLastCalledWith(2))
    expect(later.onCount).not.toHaveBeenCalledWith(3)
    expect(localStorage.getItem(passMilesNoticeReceipt('user'))).toBeNull()
  })

  it('reaches a visitor and the store apps, and reads in English and Spanish', async () => {
    at(SEASON_7_DAY)
    state.registered = false
    state.native = true
    const p = { ...props(), onPassport: vi.fn() }
    render(<NotificationCenter {...p} friends={null} />)
    expect(screen.getByText(TITLE)).toBeTruthy()
    await waitFor(() => expect(p.onCount).toHaveBeenLastCalledWith(1))
    expect(screen.getByText('Ver meu Passaporte →')).toBeTruthy()

    setLang('en')
    expect(passMilesNoticeText()).toEqual({
      kicker: '30.11.2026 · MULTIPLAYER',
      title: 'The Passport now has miles',
      body: 'Every room earns miles, which take your Passport through 30 levels. Playing different competitions levels you up faster, and the bonus on your season points comes in steps: level 10 ×1.02, level 20 ×1.05 and level 30 ×1.10.',
      action: 'See my Passport →',
    })
    setLang('es')
    expect(passMilesNoticeText()).toEqual({
      kicker: '30.11.2026 · MULTIPLAYER',
      title: 'El Pasaporte ahora tiene millas',
      body: 'Cada sala da millas, que suben tu Pasaporte por 30 niveles. Jugar campeonatos distintos sube más rápido, y el bono de los puntos de la temporada llega por escalones: nivel 10 ×1,02, nivel 20 ×1,05 y nivel 30 ×1,10.',
      action: 'Ver mi Pasaporte →',
    })
  })

  it('lists the notice without a button when the screen gives no way to the Passport', () => {
    at(SEASON_7_DAY)
    render(<NotificationCenter {...props()} />)
    expect(screen.getByText(TITLE)).toBeTruthy()
    expect(screen.queryByText('Ver meu Passaporte →')).toBeNull()
  })
})
