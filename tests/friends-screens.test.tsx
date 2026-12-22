// @vitest-environment jsdom
import './dom-setup'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../src/lib/supabase', () => ({ getSupabase: vi.fn() }))

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { AuthCtx, type AuthValue } from '../src/authContext'
import { L, setLang } from '../src/i18n'
import { getSupabase } from '../src/lib/supabase'
import { resetFriendsStore } from '../src/friendsStore'
import { Friends } from '../src/screens/Friends'
import { MultiplayerProfile } from '../src/screens/MultiplayerProfile'
import { contrastRatio, createCssResolver } from './css-computed'

const mockedGetSupabase = vi.mocked(getSupabase)
const myUserKey = 'a'.repeat(64)
const rivalUserKey = 'b'.repeat(64)
const requesterUserKey = 'c'.repeat(64)
const noop = () => {}

function authValue(over: Partial<AuthValue> = {}): AuthValue {
  return {
    ready: true,
    session: null,
    userId: null,
    email: null,
    isRegistered: false,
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

function publicProfile(relation: 'self' | 'none' | 'outgoing' | 'incoming' | 'friends' | 'blocked') {
  return {
    ok: true,
    profile: {
      userKey: rivalUserKey,
      slug: 'rivaldo',
      displayName: 'Rivaldo',
      isMember: true,
      createdAt: '2026-08-01T10:00:00.000Z',
      relation,
    },
  }
}

function passportProfileRow() {
  return {
    slug: 'rivaldo',
    user_key: rivalUserKey,
    display_name: 'Rivaldo',
    bio: 'Camisa 10 e conversa boa.',
    theme: 'classic',
    is_owner: false,
    is_member: true,
    member_since: '2026-08-01T10:00:00.000Z',
    equipped_frame_key: null,
    medals: [],
    current_season: null,
  }
}

function clientWithInvoke(invoke: ReturnType<typeof vi.fn>, rpc = vi.fn(async (name: string) => ({
  data: name === 'multiplayer_public_profile_by_user_key' ? [passportProfileRow()] : [],
  error: null,
}))) {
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
    rpc,
    realtime: { setAuth: vi.fn(async () => undefined) },
    channel: vi.fn(() => channel),
    removeChannel: vi.fn(async () => undefined),
  }
}

function renderFriends(auth = authValue(), props: Partial<React.ComponentProps<typeof Friends>> = {}) {
  return render(
    <AuthCtx.Provider value={auth}>
      <Friends
        onBack={noop}
        onOpenProfile={noop}
        onSignIn={noop}
        myUserKey={myUserKey}
        {...props}
      />
    </AuthCtx.Provider>,
  )
}

function renderProfile(userKey = rivalUserKey, auth = authValue({
  userId: 'account-1',
  email: 'player@test.local',
  isRegistered: true,
})) {
  return render(
    <AuthCtx.Provider value={auth}>
      <MultiplayerProfile
        userKey={userKey}
        myUserKey={myUserKey}
        onBack={noop}
        onSignIn={noop}
        onSlugChange={noop}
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

describe('Friends screen', () => {
  it('shows the sign-in gate without fetching for an unregistered visitor', () => {
    const invoke = vi.fn()
    mockedGetSupabase.mockResolvedValue(clientWithInvoke(invoke) as never)

    renderFriends()

    expect(screen.getByRole('heading', { name: L('Amigos', 'Friends', 'Amigos') })).toBeTruthy()
    expect(screen.getByRole('button', {
      name: L('ENTRAR OU CRIAR CONTA →', 'SIGN IN OR CREATE ACCOUNT →', 'ENTRAR O CREAR CUENTA →'),
    })).toBeTruthy()
    expect(invoke).not.toHaveBeenCalled()
  })

  it('renders friends and their unread badge from the real overview parser', async () => {
    const invoke = vi.fn(async (_name: string, options: { body: { action: string } }) => {
      if (options.body.action === 'overview') {
        return {
          data: overview({
            friends: [{
              userKey: rivalUserKey,
              displayName: 'Rivaldo',
              isMember: true,
              unread: 3,
              lastMessageId: 'message-3',
              lastMessageAt: '2026-08-10T12:00:00.000Z',
            }],
          }),
          error: null,
        }
      }
      return { data: { ok: true }, error: null }
    })
    mockedGetSupabase.mockResolvedValue(clientWithInvoke(invoke) as never)

    renderFriends(authValue({ userId: 'account-1', isRegistered: true }))

    expect(await screen.findByText('Rivaldo')).toBeTruthy()
    expect(screen.getByLabelText(L('3 não lidas', '3 unread', '3 sin leer')).textContent).toBe('3')
    expect(invoke).toHaveBeenCalledWith('friends', { body: { action: 'overview' } })
  })

  it('keeps the friend counter at 4.5:1 or more in both themes', async () => {
    const invoke = vi.fn(async () => ({
      data: overview({ friends: [{ userKey: rivalUserKey, displayName: 'Rivaldo', isMember: false, unread: 0, lastMessageId: null, lastMessageAt: null }] }),
      error: null,
    }))
    mockedGetSupabase.mockResolvedValue(clientWithInvoke(invoke) as never)
    const view = renderFriends(authValue({ userId: 'account-1', isRegistered: true }))
    await screen.findByText('Rivaldo')
    const counter = view.container.querySelector('.friends-section-head > span')!
    expect(counter.textContent).toBe('1')

    const styles = [readFileSync(join(process.cwd(), 'src/index.css'), 'utf8')]
    try {
      for (const theme of ['light', 'dark']) {
        document.documentElement.dataset.theme = theme
        for (const width of [390, 1440]) {
          const css = createCssResolver(styles, { width })
          const behind = css.background(counter).color
          expect(behind.a, 'the counter is opaque').toBe(1)
          expect(contrastRatio(css.textColor(counter), behind), `${theme} at ${width} px`).toBeGreaterThanOrEqual(4.5)
        }
      }
    } finally {
      delete document.documentElement.dataset.theme
    }
  })

  it('accepts an incoming request with the contracted function body and then refetches', async () => {
    let overviewCalls = 0
    const invoke = vi.fn(async (_name: string, options: { body: { action: string; userKey?: string } }) => {
      if (options.body.action === 'overview') {
        overviewCalls += 1
        return {
          data: overview({
            incoming: overviewCalls === 1
              ? [{ userKey: requesterUserKey, displayName: 'Convite', isMember: false }]
              : [],
          }),
          error: null,
        }
      }
      return { data: { ok: true }, error: null }
    })
    mockedGetSupabase.mockResolvedValue(clientWithInvoke(invoke) as never)

    renderFriends(authValue({ userId: 'account-1', isRegistered: true }))
    fireEvent.click(await screen.findByRole('button', { name: L('ACEITAR', 'ACCEPT', 'ACEPTAR') }))

    await waitFor(() => expect(invoke).toHaveBeenCalledWith('friends', {
      body: { action: 'accept', userKey: requesterUserKey },
    }))
    await waitFor(() => expect(overviewCalls).toBe(2))
  })
})

describe('Fused multiplayer profile screen', () => {
  it('waits for authentication and membership resolution before loading', async () => {
    const client = clientWithInvoke(vi.fn())
    mockedGetSupabase.mockResolvedValue(client as never)
    const view = (ready: boolean, paidResolved: boolean) => (
      <AuthCtx.Provider value={authValue({ ready, paidResolved })}>
        <MultiplayerProfile userKey={rivalUserKey} myUserKey={myUserKey}
          onBack={noop} onSignIn={noop} onSlugChange={noop} />
      </AuthCtx.Provider>
    )
    const rendered = render(view(false, false))
    expect(screen.getByText('Carregando perfil...')).toBeTruthy()
    expect(client.rpc).not.toHaveBeenCalled()
    rendered.rerender(view(true, false))
    expect(client.rpc).not.toHaveBeenCalled()
    rendered.rerender(view(true, true))
    expect(await screen.findByRole('heading', { name: 'Rivaldo' })).toBeTruthy()
  })

  it('retries a temporary profile failure without showing a missing player', async () => {
    let attempts = 0
    const rpc = vi.fn(async (name: string) => {
      if (name !== 'multiplayer_public_profile_by_user_key') return { data: [], error: null }
      attempts += 1
      if (attempts === 1) throw new Error('Temporary network failure')
      return { data: [passportProfileRow()], error: null }
    })
    mockedGetSupabase.mockResolvedValue(clientWithInvoke(vi.fn(), rpc) as never)
    renderProfile(rivalUserKey, authValue())
    const retry = await screen.findByRole('button', { name: 'Tentar novamente' })
    expect(screen.queryByText('Jogador não encontrado')).toBeNull()
    fireEvent.click(retry)
    expect(await screen.findByRole('heading', { name: 'Rivaldo' })).toBeTruthy()
    expect(attempts).toBe(2)
  })

  it('sends a friend request from a profile with no relation', async () => {
    const invoke = vi.fn(async (_name: string, options: { body: { action: string } }) => {
      if (options.body.action === 'profile') return { data: publicProfile('none'), error: null }
      return { data: { ok: true }, error: null }
    })
    mockedGetSupabase.mockResolvedValue(clientWithInvoke(invoke) as never)

    renderProfile()
    fireEvent.click(await screen.findByRole('button', {
      name: L('ADICIONAR AMIGO', 'ADD FRIEND', 'AÑADIR AMIGO'),
    }))

    await waitFor(() => expect(invoke).toHaveBeenCalledWith('friends', {
      body: { action: 'request', userKey: rivalUserKey },
    }))
  })

  it('renders a friend DM thread, posts send_dm, and inserts the returned message', async () => {
    const existingMessage = {
      id: 'message-1',
      senderKey: rivalUserKey,
      body: 'Oi do Rivaldo',
      createdAt: '2026-08-10T12:00:00.000Z',
    }
    const sentMessage = {
      id: 'message-2',
      senderKey: myUserKey,
      body: 'Bora jogar?',
      createdAt: '2026-08-10T12:01:00.000Z',
    }
    const invoke = vi.fn(async (_name: string, options: { body: { action: string } }) => {
      if (options.body.action === 'profile') return { data: publicProfile('friends'), error: null }
      if (options.body.action === 'list_dm') {
        return { data: { ok: true, messages: [existingMessage], nextCursor: null }, error: null }
      }
      if (options.body.action === 'send_dm') return { data: { ok: true, message: sentMessage }, error: null }
      return { data: { ok: true }, error: null }
    })
    mockedGetSupabase.mockResolvedValue(clientWithInvoke(invoke) as never)

    renderProfile()
    expect(await screen.findByText('Oi do Rivaldo')).toBeTruthy()

    fireEvent.change(screen.getByLabelText(L('Mensagem', 'Message', 'Mensaje')), {
      target: { value: 'Bora jogar?' },
    })
    fireEvent.click(screen.getByRole('button', { name: L('ENVIAR', 'SEND', 'ENVIAR') }))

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

  it('shows the passport and connection sign-in gate to an unregistered visitor', async () => {
    const invoke = vi.fn()
    mockedGetSupabase.mockResolvedValue(clientWithInvoke(invoke) as never)

    renderProfile(rivalUserKey, authValue())

    expect(await screen.findByRole('heading', { name: 'Rivaldo' })).toBeTruthy()
    expect(screen.getByText('Camisa 10 e conversa boa.')).toBeTruthy()
    expect(screen.getByRole('button', {
      name: L('ENTRAR OU CRIAR CONTA →', 'SIGN IN OR CREATE ACCOUNT →', 'ENTRAR O CREAR CUENTA →'),
    })).toBeTruthy()
    expect(invoke).not.toHaveBeenCalled()
  })

  it('handles an invalid profile key locally without invoking the backend', () => {
    const invoke = vi.fn()
    const rpc = vi.fn()
    mockedGetSupabase.mockResolvedValue(clientWithInvoke(invoke, rpc) as never)

    renderProfile('invalid')

    expect(screen.getByText(L(
      'Esta chave de jogador é inválida.',
      'This player key is invalid.',
      'Esta clave de jugador no es válida.',
    ))).toBeTruthy()
    expect(invoke).not.toHaveBeenCalled()
    expect(rpc).not.toHaveBeenCalled()
  })
})
