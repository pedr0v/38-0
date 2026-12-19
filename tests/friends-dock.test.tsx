// @vitest-environment jsdom
import './dom-setup'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { useState, type ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../src/lib/supabase', () => ({ getSupabase: vi.fn() }))

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { AuthCtx, type AuthValue } from '../src/authContext'
import { FriendsDock } from '../src/components/FriendsDock'
import { L, setLang } from '../src/i18n'
import { getSupabase } from '../src/lib/supabase'
import { resetFriendsStore } from '../src/friendsStore'
import { OverlaySheet } from '../src/components/OverlaySheet'
import { createCssResolver } from './css-computed'

const mockedGetSupabase = vi.mocked(getSupabase)
const myUserKey = 'a'.repeat(64)
const rivalUserKey = 'b'.repeat(64)
const requesterUserKey = 'c'.repeat(64)
const noop = () => {}

function authValue(over: Partial<AuthValue> = {}): AuthValue {
  return {
    ready: true,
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
    displayName: null,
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

function overview(over: Record<string, unknown> = {}) {
  return {
    ok: true,
    me: { userKey: myUserKey },
    friends: [],
    incoming: [],
    outgoing: [],
    blocked: [],
    ...over,
  }
}

function friend(over: Record<string, unknown> = {}) {
  return {
    userKey: rivalUserKey,
    displayName: 'Rivaldo',
    isMember: true,
    unread: 3,
    lastMessageId: 'message-3',
    lastMessageAt: '2026-08-10T12:00:00.000Z',
    presence: 'online',
    lastSeenAt: '2026-08-10T12:01:00.000Z',
    ...over,
  }
}

function clientWithInvoke(invoke: ReturnType<typeof vi.fn>) {
  const channel = {
    on: vi.fn(),
    subscribe: vi.fn(),
  }
  channel.on.mockReturnValue(channel)
  channel.subscribe.mockImplementation((callback: (status: string) => void) => {
    callback('SUBSCRIBED')
    return channel
  })
  return {
    functions: { invoke },
    realtime: { setAuth: vi.fn(async () => undefined) },
    channel: vi.fn(() => channel),
    removeChannel: vi.fn(async () => undefined),
  }
}

function renderDock({
  userKey = myUserKey,
  auth = authValue({ isRegistered: userKey !== null }),
  onOpenProfile = noop,
  onSignIn,
  roomContent,
  roomUnread,
}: {
  userKey?: string | null
  auth?: AuthValue
  onOpenProfile?: (userKey: string) => void
  onSignIn?: () => void
  roomContent?: ReactNode
  roomUnread?: number
} = {}) {
  return render(
    <AuthCtx.Provider value={auth}>
      <FriendsDock
        myUserKey={userKey}
        onOpenProfile={onOpenProfile}
        onSignIn={onSignIn}
        roomContent={roomContent}
        roomUnread={roomUnread}
      />
    </AuthCtx.Provider>,
  )
}

beforeEach(() => {
  resetFriendsStore()
  setLang('pt')
  localStorage.clear()
  vi.clearAllMocks()
})

afterEach(() => {
  cleanup()
})

describe('FriendsDock', () => {
  it('shows the shared sign-in gate when signed out', () => {
    const invoke = vi.fn()
    const wakeAuth = vi.fn()
    const onSignIn = vi.fn()
    mockedGetSupabase.mockResolvedValue(clientWithInvoke(invoke) as never)

    renderDock({
      userKey: null,
      auth: authValue({ isRegistered: false, wakeAuth }),
      onSignIn,
    })

    expect(screen.getByRole('heading', { name: L('Entre no vestiário', 'Enter the locker room', 'Entra al vestuario') })).toBeTruthy()
    expect(screen.getAllByRole('tab')).toHaveLength(1)
    expect(screen.getByRole('tab', { name: L('amigos', 'friends', 'amigos') })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', {
      name: L('ENTRAR OU CRIAR CONTA →', 'SIGN IN OR CREATE ACCOUNT →', 'ENTRAR O CREAR CUENTA →'),
    }))

    expect(wakeAuth).toHaveBeenCalledOnce()
    expect(onSignIn).toHaveBeenCalledOnce()
    expect(invoke).not.toHaveBeenCalled()
  })

  it('renders a controlled roomless dock as a collapsed FAB with DM unread, then opens friends only', async () => {
    const invoke = vi.fn(async (_name: string, options: { body: { action: string } }) => {
      if (options.body.action === 'overview') return { data: overview({ friends: [friend()] }), error: null }
      return { data: { ok: true }, error: null }
    })
    mockedGetSupabase.mockResolvedValue(clientWithInvoke(invoke) as never)

    function LobbyPopup() {
      const [open, setOpen] = useState(false)
      return (
        <FriendsDock
          myUserKey={myUserKey}
          open={open}
          onOpenChange={setOpen}
        />
      )
    }

    const view = render(
      <AuthCtx.Provider value={authValue()}>
        <LobbyPopup />
      </AuthCtx.Provider>,
    )

    const fab = screen.getByRole('button', { name: /^Chat/i })
    expect(view.container.querySelector('.friends-chat-panel')).toBeNull()
    expect(await within(fab).findByLabelText(L('3 mensagens novas', '3 new messages', '3 mensajes nuevos'))).toBeTruthy()

    fireEvent.click(fab)

    const panel = screen.getByRole('region', { name: L('Amigos', 'Friends', 'Amigos') })
    expect(panel.classList.contains('is-inline')).toBe(false)
    expect(within(panel).getAllByRole('tab')).toHaveLength(1)
    expect(within(panel).getByRole('tab', { name: /amigos/i }).getAttribute('aria-selected')).toBe('true')
    expect(within(panel).queryByRole('tab', { name: /sala/i })).toBeNull()

    fireEvent.click(within(panel).getByRole('button', {
      name: L('recolher chat', 'collapse chat', 'colapsar chat'),
    }))
    expect(screen.getByRole('button', { name: /^Chat/i })).toBeTruthy()
  })

  it('defaults to the room tab, switches to friends, and puts unread badges on their tabs', async () => {
    const invoke = vi.fn(async (_name: string, options: { body: { action: string } }) => {
      if (options.body.action === 'overview') return { data: overview({ friends: [friend()] }), error: null }
      return { data: { ok: true }, error: null }
    })
    mockedGetSupabase.mockResolvedValue(clientWithInvoke(invoke) as never)

    renderDock({ roomContent: <p>conteúdo intacto da sala</p>, roomUnread: 2 })

    const roomTab = screen.getByRole('tab', { name: /sala/i })
    const friendsTab = screen.getByRole('tab', { name: /amigos/i })
    expect(roomTab.getAttribute('aria-selected')).toBe('true')
    expect(screen.getByText('conteúdo intacto da sala')).toBeTruthy()
    expect(within(roomTab).getByLabelText(L('2 mensagens novas na sala', '2 new room messages', '2 mensajes nuevos en la sala'))).toBeTruthy()

    await waitFor(() => expect(within(friendsTab).getByLabelText(L(
      '3 mensagens diretas não lidas',
      '3 unread direct messages',
      '3 mensajes directos sin leer',
    ))).toBeTruthy())
    fireEvent.click(friendsTab)

    expect(friendsTab.getAttribute('aria-selected')).toBe('true')
    expect(await screen.findByText('Rivaldo')).toBeTruthy()
  })

  it('sorts conversations by presence and offline last-seen time, with shared dot classes', async () => {
    const friends = [
      friend({ userKey: '1'.repeat(64), displayName: 'Never', presence: 'offline', lastSeenAt: null, unread: 0, lastMessageAt: null }),
      friend({ userKey: '2'.repeat(64), displayName: 'Zulu', presence: 'online', unread: 0 }),
      friend({ userKey: '3'.repeat(64), displayName: 'Older', presence: 'offline', lastSeenAt: '2026-08-01T10:00:00.000Z', unread: 0 }),
      friend({ userKey: '4'.repeat(64), displayName: 'Away', presence: 'afk', unread: 0 }),
      friend({ userKey: '5'.repeat(64), displayName: 'Recent', presence: 'offline', lastSeenAt: '2026-08-09T10:00:00.000Z', unread: 0 }),
      friend({ userKey: '6'.repeat(64), displayName: 'Alpha', presence: 'online', unread: 0 }),
    ]
    const invoke = vi.fn(async (_name: string, options: { body: { action: string } }) => {
      if (options.body.action === 'overview') return { data: overview({ friends }), error: null }
      return { data: { ok: true }, error: null }
    })
    mockedGetSupabase.mockResolvedValue(clientWithInvoke(invoke) as never)

    const view = renderDock()

    await screen.findByText('Alpha')
    const names = Array.from(view.container.querySelectorAll('.friends-dock-friend .friends-dock-person-name strong'))
      .map((node) => node.textContent)
    expect(names).toEqual(['Alpha', 'Zulu', 'Away', 'Recent', 'Older', 'Never'])

    const onlineDot = screen.getAllByLabelText(L('Online', 'Online', 'En línea'))[0]
    const awayDot = screen.getByLabelText(L('Ausente', 'Away', 'Ausente'))
    const offlineDot = screen.getAllByLabelText(L('Offline', 'Offline', 'Desconectado'))[0]
    expect(onlineDot.className).toContain('presence-dot is-online')
    expect(awayDot.className).toContain('presence-dot is-afk')
    expect(offlineDot.className).toContain('presence-dot is-offline')
    expect(view.container.querySelector('time[datetime="2026-08-10T12:00:00.000Z"]')).toBeTruthy()
  })

  it('accepts an incoming request with the contracted body and then refetches', async () => {
    let accepted = false
    let overviewCalls = 0
    const invoke = vi.fn(async (_name: string, options: { body: { action: string; userKey?: string } }) => {
      if (options.body.action === 'overview') {
        overviewCalls += 1
        return {
          data: overview({
            incoming: accepted
              ? []
              : [{ userKey: requesterUserKey, displayName: 'Convite', isMember: false }],
          }),
          error: null,
        }
      }
      if (options.body.action === 'accept') accepted = true
      return { data: { ok: true }, error: null }
    })
    mockedGetSupabase.mockResolvedValue(clientWithInvoke(invoke) as never)

    renderDock()
    const accept = await screen.findByRole('button', { name: L('ACEITAR', 'ACCEPT', 'ACEPTAR') })
    const overviewCallsBeforeAccept = overviewCalls
    fireEvent.click(accept)

    await waitFor(() => expect(invoke).toHaveBeenCalledWith('friends', {
      body: { action: 'accept', userKey: requesterUserKey },
    }))
    await waitFor(() => expect(overviewCalls).toBeGreaterThan(overviewCallsBeforeAccept))
  })

  it('opens a friend DM thread and posts send_dm', async () => {
    const sentMessage = {
      id: 'message-4',
      senderKey: myUserKey,
      body: 'Bora jogar?',
      createdAt: '2026-08-10T12:02:00.000Z',
    }
    const invoke = vi.fn(async (_name: string, options: { body: { action: string } }) => {
      if (options.body.action === 'overview') {
        return { data: overview({ friends: [friend({ unread: 0 })] }), error: null }
      }
      if (options.body.action === 'list_dm') {
        return { data: { ok: true, messages: [], nextCursor: null }, error: null }
      }
      if (options.body.action === 'send_dm') {
        return { data: { ok: true, message: sentMessage }, error: null }
      }
      return { data: { ok: true }, error: null }
    })
    mockedGetSupabase.mockResolvedValue(clientWithInvoke(invoke) as never)

    renderDock()
    fireEvent.click(await screen.findByRole('button', {
      name: L('Abrir conversa com Rivaldo', 'Open chat with Rivaldo', 'Abrir conversación con Rivaldo'),
    }))

    expect(await screen.findByRole('heading', {
      name: L('Conversa com Rivaldo', 'Chat with Rivaldo', 'Conversación con Rivaldo'),
    })).toBeTruthy()
    fireEvent.change(screen.getByLabelText(L('Mensagem', 'Message', 'Mensaje')), {
      target: { value: 'Bora jogar?' },
    })
    const composer = screen.getByRole('textbox', { name: L('Mensagem', 'Message', 'Mensaje') })
    fireEvent.keyDown(composer, { key: 'Enter', shiftKey: true })
    fireEvent.keyDown(composer, { key: 'Enter', isComposing: true })
    expect(invoke.mock.calls.some(([, options]) => options.body.action === 'send_dm')).toBe(false)
    fireEvent.keyDown(composer, { key: 'Enter' })

    expect(await screen.findByText('Bora jogar?')).toBeTruthy()
    expect(invoke).toHaveBeenCalledWith('friends', {
      body: {
        action: 'send_dm',
        userKey: rivalUserKey,
        body: 'Bora jogar?',
        clientMessageId: expect.any(String),
      },
    })
  })
})

// The sheets the friends dock is drawn with, in the Multi lobby of a phone and in the desktop drawer.
const DOCK_STYLESHEETS = [
  'index.css',
  'components/OverlaySheet.css',
  'screens/MultiplayerLobbyPhone.css',
  'screens/MultiplayerShell.css',
].map((path) => readFileSync(resolve(__dirname, '../src', path), 'utf8'))

describe('FriendsDock in the chat sheet of the Multi lobby', () => {
  afterEach(() => {
    document.documentElement.classList.remove('app-shell')
  })

  async function renderLobbySheet() {
    const invoke = vi.fn(async (_name: string, options: { body: { action: string } }) => {
      if (options.body.action === 'overview') {
        return {
          data: overview({
            friends: [friend()],
            incoming: [{ userKey: requesterUserKey, displayName: 'Convite', isMember: false }],
            outgoing: [{ userKey: '9'.repeat(64), displayName: 'Enviado', isMember: false }],
          }),
          error: null,
        }
      }
      return { data: { ok: true }, error: null }
    })
    mockedGetSupabase.mockResolvedValue(clientWithInvoke(invoke) as never)
    document.documentElement.classList.add('app-shell')
    // As Multiplayer.tsx mounts it: the dock, open, in a drawer sheet (a bottom sheet on a phone).
    render(
      <AuthCtx.Provider value={authValue()}>
        <OverlaySheet open onClose={noop} desktop="drawer" labelledBy="multi-chat-title" className="room-chat-sheet multi-chat-sheet">
          <span id="multi-chat-title">Chat com amigos</span>
          <FriendsDock myUserKey={myUserKey} onOpenProfile={noop} open onOpenChange={noop} />
        </OverlaySheet>
      </AuthCtx.Provider>,
    )
    await screen.findByText('Enviado')
    const one = (selector: string) => {
      const node = document.querySelector(selector)
      if (!node) throw new Error(`missing ${selector}`)
      return node
    }
    return {
      panel: one('.multi-chat-sheet .friends-chat-panel'),
      body: one('.multi-chat-sheet .friends-dock-body'),
      collapse: one('.multi-chat-sheet .chat-collapse'),
    }
  }

  it.each([360, 390, 640])('lets the list fill the bottom sheet at %ipx, with a 44px collapse button', async (width) => {
    const { panel, body, collapse } = await renderLobbySheet()
    const resolver = createCssResolver(DOCK_STYLESHEETS, { width })
    // The panel takes the height of the sheet (MultiplayerShell.css); the list takes what its head and
    // the tabs leave, and scrolls there. No cap of the viewport cuts it above the tabs.
    expect(resolver.winners(panel).get('flex')?.value).toBe('1 1 auto')
    expect(resolver.winners(panel).get('min-height')?.value).toBe('0')
    expect(resolver.winners(panel).get('max-height')?.value).toBe('none')
    expect(resolver.winners(body).get('flex')?.value).toBe('1 1 auto')
    expect(resolver.winners(body).get('min-height')?.value).toBe('0')
    expect(resolver.winners(body).get('max-height')?.value).toBe('none')
    expect(resolver.winners(body).get('overflow-y')?.value).toBe('auto')
    expect(resolver.winners(collapse).get('min-width')?.value).toBe('44px')
    expect(resolver.winners(collapse).get('min-height')?.value).toBe('44px')
  })

  it('keeps the drawer of a desktop as it was: the list capped, the collapse button at 34×30', async () => {
    const { body, collapse } = await renderLobbySheet()
    for (const width of [641, 1440]) {
      const resolver = createCssResolver(DOCK_STYLESHEETS, { width })
      expect(resolver.winners(body).get('max-height')?.value).toBe('min(460px, 58vh)')
      expect(resolver.winners(collapse).get('min-width')?.value).toBe('34px')
      expect(resolver.winners(collapse).get('min-height')?.value).toBe('30px')
    }
  })

  it('leaves the dock outside the sheet alone on a phone', () => {
    const invoke = vi.fn(async () => ({ data: overview({ friends: [friend()] }), error: null }))
    mockedGetSupabase.mockResolvedValue(clientWithInvoke(invoke) as never)
    document.documentElement.classList.add('app-shell')
    const view = render(
      <AuthCtx.Provider value={authValue()}>
        <FriendsDock myUserKey={myUserKey} onOpenProfile={noop} open onOpenChange={noop} />
      </AuthCtx.Provider>,
    )
    const resolver = createCssResolver(DOCK_STYLESHEETS, { width: 390 })
    const body = view.container.querySelector('.friends-dock-body')!
    expect(resolver.winners(body).get('max-height')?.value).toBe('min(460px, 58vh)')
    expect(resolver.winners(view.container.querySelector('.chat-collapse')!).get('min-height')?.value).toBe('30px')
  })
})
