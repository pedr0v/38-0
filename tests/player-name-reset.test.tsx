// @vitest-environment jsdom
import './dom-setup'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { forgetChatModerationAccess } from '../src/chatModerationAccess'
import { PlayerActionsSheet } from '../src/components/PlayerActionsSheet'
import { setLang } from '../src/i18n'
import type { MultiplayerPlayer, MultiplayerSession } from '../src/multiplayer'

const request = vi.hoisted(() => vi.fn())
const auth = vi.hoisted(() => ({ isRegistered: false }))
vi.mock('../src/multiplayerClient', () => ({ multiplayerRequest: request }))
vi.mock('../src/authContext', () => ({ useAuth: () => auth }))
const TARGET_KEY = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
const target = { id: 'target', display_name: 'Rival', is_cpu: false, user_key: TARGET_KEY } as MultiplayerPlayer
const seat: MultiplayerSession = { roomCode: 'ABC123', playerId: 'admin-seat', playerToken: 'token' } as MultiplayerSession
const snapshot = { players: [] }
let confirmSpy: ReturnType<typeof vi.spyOn>

function mount(options: { canAdmin?: boolean; session?: MultiplayerSession | null; target?: MultiplayerPlayer } = {}) {
  const onSnapshot = vi.fn()
  const session = options.session === undefined ? seat : options.session
  render(<PlayerActionsSheet userId="viewer" session={session}
    roomCode="ABC123" target={options.target ?? target} header="Rival" canAdmin={options.canAdmin ?? true}
    viewerPlayerId={session?.playerId ?? null}
    onClose={() => {}} onSnapshot={onSnapshot} onMuteChange={() => {}} />)
  return onSnapshot
}

function mockServer(role: 'admin' | 'moderator' | null = null, reset: Record<string, unknown> = { ok: true, snapshot }) {
  request.mockImplementation(async (action: string) => {
    if (action === 'player_profile') return { ok: true, profile: { medals: [] } }
    if (action === 'chat_moderation_role') return { ok: true, chatModerationRole: role, protectedUserKeys: [] }
    return reset
  })
}

const resetRequests = () => request.mock.calls.filter(([action]) => action === 'admin_reset_name')

beforeEach(() => {
  setLang('pt')
  auth.isRegistered = false
  forgetChatModerationAccess()
  request.mockReset()
  mockServer()
  confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true)
})
afterEach(() => { confirmSpy.mockRestore() })

it('resets the name of the selected player after one confirmation and refreshes the room', async () => {
  const onSnapshot = mount()
  fireEvent.click(screen.getByRole('button', { name: 'Resetar nome' }))
  await screen.findByText('Nome resetado.')
  expect(confirmSpy).toHaveBeenCalledTimes(1)
  expect(String(confirmSpy.mock.calls[0][0])).toContain('Resetar o nome de Rival?')
  expect(resetRequests()).toEqual([['admin_reset_name', {
    code: 'ABC123', playerId: 'admin-seat', playerToken: 'token', target_player_id: 'target', target_user_key: TARGET_KEY, name_kind: 'display_name',
  }]])
  expect(onSnapshot).toHaveBeenCalledWith(snapshot)
})

it('resets the club name of the selected player', async () => {
  const onSnapshot = mount()
  fireEvent.click(screen.getByRole('button', { name: 'Resetar nome do clube' }))
  await screen.findByText('Nome do clube resetado.')
  expect(String(confirmSpy.mock.calls[0][0])).toContain('Resetar o nome do clube de Rival?')
  expect(resetRequests()).toEqual([['admin_reset_name', {
    code: 'ABC123', playerId: 'admin-seat', playerToken: 'token', target_player_id: 'target', target_user_key: TARGET_KEY, name_kind: 'club_name',
  }]])
  expect(onSnapshot).toHaveBeenCalledWith(snapshot)
})

// A seat with no account key (an older snapshot): the request names the seat alone.
it('names only the seat of a target without an account key', async () => {
  mount({ target: { ...target, user_key: null } })
  fireEvent.click(screen.getByRole('button', { name: 'Resetar nome' }))
  await screen.findByText('Nome resetado.')
  expect(resetRequests()).toEqual([['admin_reset_name', {
    code: 'ABC123', playerId: 'admin-seat', playerToken: 'token', target_player_id: 'target', name_kind: 'display_name',
  }]])
})

it('sends nothing when the confirmation is refused', async () => {
  confirmSpy.mockReturnValue(false)
  mount()
  fireEvent.click(screen.getByRole('button', { name: 'Resetar nome' }))
  fireEvent.click(screen.getByRole('button', { name: 'Resetar nome do clube' }))
  await waitFor(() => expect(request).toHaveBeenCalledWith('player_profile', expect.anything()))
  expect(confirmSpy).toHaveBeenCalledTimes(2)
  expect(resetRequests()).toEqual([])
  expect(screen.queryByText('Nome resetado.')).toBeNull()
})

it('hides the action from ordinary players, seated or watching', async () => {
  auth.isRegistered = true
  for (const session of [seat, null]) {
    const view = render(<PlayerActionsSheet userId="viewer" session={session} roomCode="ABC123" target={target}
      header="Rival" canAdmin={false} onClose={() => {}} onSnapshot={() => {}} onMuteChange={() => {}} />)
    await waitFor(() => expect(request).toHaveBeenCalledWith('chat_moderation_role'))
    await screen.findByText('Medalhas')
    expect(screen.queryByRole('button', { name: 'Resetar nome' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Resetar nome do clube' })).toBeNull()
    view.unmount()
    forgetChatModerationAccess()
    request.mockClear()
  }
})

it('never asks for a role for a visitor without an account', async () => {
  mount({ canAdmin: false, session: null })
  await screen.findByText('Medalhas')
  expect(request).not.toHaveBeenCalledWith('chat_moderation_role')
  expect(screen.queryByRole('button', { name: 'Resetar nome' })).toBeNull()
})

it('lets the admin who only watches the room reset both names, without the ban controls', async () => {
  auth.isRegistered = true
  mockServer('admin')
  const onSnapshot = mount({ canAdmin: false, session: null })
  expect(await screen.findByRole('heading', { name: 'Moderação (admin)' })).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Banir do chat por 24h' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Desbanir do chat' })).toBeNull()
  expect(screen.queryByPlaceholderText('Motivo do ban...')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Resetar nome do clube' }))
  await screen.findByText('Nome do clube resetado.')
  fireEvent.click(screen.getByRole('button', { name: 'Resetar nome' }))
  await screen.findByText('Nome resetado.')
  // No seat: the request carries the room and the target only (the seat and the account that holds it).
  expect(resetRequests()).toEqual([
    ['admin_reset_name', { code: 'ABC123', target_player_id: 'target', target_user_key: TARGET_KEY, name_kind: 'club_name' }],
    ['admin_reset_name', { code: 'ABC123', target_player_id: 'target', target_user_key: TARGET_KEY, name_kind: 'display_name' }],
  ])
  expect(onSnapshot).toHaveBeenCalledTimes(2)
})

it('lets a moderator who only watches the room reset a name, and never on a CPU or an admin seat', async () => {
  auth.isRegistered = true
  mockServer('moderator')
  mount({ canAdmin: false, session: null })
  expect(await screen.findByRole('heading', { name: 'Moderação' })).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Banir do chat por 24h' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Resetar nome' }))
  await screen.findByText('Nome resetado.')
  expect(resetRequests()).toEqual([
    ['admin_reset_name', { code: 'ABC123', target_player_id: 'target', target_user_key: TARGET_KEY, name_kind: 'display_name' }],
  ])
  for (const protectedTarget of [
    { ...target, id: 'cpu', is_cpu: true, user_key: null },
    { ...target, id: 'pedro', is_admin: true },
  ] as MultiplayerPlayer[]) {
    document.body.innerHTML = ''
    mount({ canAdmin: false, session: null, target: protectedTarget })
    await screen.findByText('Medalhas')
    expect(screen.queryByRole('button', { name: 'Resetar nome' })).toBeNull()
  }
})

it('shows a server rejection without claiming success', async () => {
  mockServer(null, { ok: false, error: 'forbidden' })
  const onSnapshot = mount()
  fireEvent.click(screen.getByRole('button', { name: 'Resetar nome' }))
  await screen.findByText('Sem permissão.')
  expect(onSnapshot).not.toHaveBeenCalled()
  expect(screen.queryByText('Nome resetado.')).toBeNull()
})

it('says that a moderator cannot reset a protected player', async () => {
  auth.isRegistered = true
  mockServer('moderator', { ok: false, error: 'chat-moderation-protected-target' })
  mount({ canAdmin: false })
  fireEvent.click(await screen.findByRole('button', { name: 'Resetar nome do clube' }))
  await screen.findByText('Moderadores não podem resetar o nome deste jogador.')
  expect(screen.queryByText('Nome do clube resetado.')).toBeNull()
})

it('tells a moderator who hit the hourly ceiling to try again later (0236)', async () => {
  auth.isRegistered = true
  mockServer('moderator', { ok: false, error: 'rate-limited' })
  const onSnapshot = mount({ canAdmin: false })
  fireEvent.click(await screen.findByRole('button', { name: 'Resetar nome' }))
  await screen.findByText('Limite de resets de nome por hora atingido. Tente de novo mais tarde.')
  expect(onSnapshot).not.toHaveBeenCalled()
  expect(screen.queryByText('Nome resetado.')).toBeNull()
})
