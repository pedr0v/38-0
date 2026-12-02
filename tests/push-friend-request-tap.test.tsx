// @vitest-environment jsdom
// A tapped friend request push opens the notification center, and the center must list the request
// the push announced. The friends overview is cached (the store reloads it only on a few screens,
// and only after 30 s), so the tap and the opening of the center reload it. The real friends store,
// the real center and the real tap listener run here; only the phone and the server are fakes.
import './dom-setup'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { createElement, useEffect, useState } from 'react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  type Listener = (value: unknown) => void
  const listeners = new Map<string, Listener[]>()
  const plugin = {
    addListener: vi.fn(async (event: string, listener: Listener) => {
      listeners.set(event, [...(listeners.get(event) ?? []), listener])
      return {
        remove: vi.fn(async () => {
          listeners.set(event, (listeners.get(event) ?? []).filter((item) => item !== listener))
        }),
      }
    }),
  }
  const server = {
    // The pending requests on the server, by display name.
    incoming: [] as string[],
    friendsDown: false,
    // The friends function answers only after this settles.
    gate: null as Promise<void> | null,
  }
  const invoke = vi.fn(async (_name: string, options: { body: { action: string } }) => {
    await server.gate
    if (server.friendsDown) throw new Error('offline')
    if (options.body.action !== 'overview') return { data: { ok: true }, error: null }
    return {
      data: {
        ok: true,
        me: { userKey: 'a'.repeat(64) },
        friends: [],
        incoming: server.incoming.map((displayName, index) => ({ userKey: String(index + 1).repeat(64), displayName, isMember: false })),
        outgoing: [],
        blocked: [],
      },
      error: null,
    }
  })
  const channel: { on: () => unknown; subscribe: (callback: (status: string) => void) => unknown } = {
    on: () => channel,
    subscribe: (callback) => {
      callback('SUBSCRIBED')
      return channel
    },
  }
  const supabase = {
    functions: { invoke },
    rpc: vi.fn(async () => ({ data: [], error: null })),
    realtime: { setAuth: vi.fn(async () => undefined) },
    channel: () => channel,
    removeChannel: vi.fn(async () => undefined),
  }
  return { listeners, plugin, server, invoke, supabase }
})

vi.mock('@capacitor/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@capacitor/core')>()
  return {
    ...actual,
    Capacitor: {
      ...actual.Capacitor,
      getPlatform: () => 'android',
      isNativePlatform: () => true,
      isPluginAvailable: (name: string) => name === 'PushNotifications',
    },
  }
})
vi.mock('@capacitor/push-notifications', async () => {
  const { registerPlugin } = await vi.importActual<typeof import('@capacitor/core')>('@capacitor/core')
  return { PushNotifications: registerPlugin('PushNotifications', { web: mocks.plugin }) }
})
vi.mock('../src/lib/supabase', () => ({ cloudEnabled: true, getSupabase: async () => mocks.supabase }))

import { AuthCtx, type AuthValue } from '../src/authContext'
import { NotificationCenter } from '../src/components/NotificationCenter'
import type { FriendsOverview } from '../src/friends'
import { resetFriendsStore, setFriendsStoreSession, subscribeFriends } from '../src/friendsStore'
import { setLang } from '../src/i18n'
import { listenForPushTaps } from '../src/pushNotifications'
import { followPushRoute } from '../src/pushTapRoute'

const USER = 'user-a'
const ALL_CAUGHT_UP = 'Tudo em dia. Nenhum pedido ou convite pendente.'
const targets = { league: vi.fn(), leagues: vi.fn(), multiplayer: vi.fn(), daily: vi.fn(), subscription: vi.fn() }

// What App.tsx wires around the center: one friends subscription for the session, the bell, and
// the tapped push.
function Shell() {
  const [open, setOpen] = useState(false)
  const [friends, setFriends] = useState<FriendsOverview | null>(null)
  useEffect(() => {
    setFriendsStoreSession(USER)
    return subscribeFriends(setFriends)
  }, [])
  useEffect(() => listenForPushTaps((route) => followPushRoute(route, { notifications: () => setOpen(true), ...targets })), [])
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>bell</button>
      <NotificationCenter open={open} onClose={() => setOpen(false)} friends={friends} onFriends={vi.fn()} onLeague={vi.fn()} onSignIn={vi.fn()} onBuy={vi.fn()} onCount={vi.fn()} />
    </>
  )
}

function overviewRequests() {
  return mocks.invoke.mock.calls.filter(([, options]) => options.body.action === 'overview').length
}

// The app is open and its friends overview was loaded before the requests were made.
async function openApp() {
  const value = { isRegistered: true, userId: USER } as AuthValue
  render(createElement(AuthCtx.Provider, { value }, createElement(Shell)))
  await waitFor(() => expect(overviewRequests()).toBe(1))
  await waitFor(() => expect(mocks.listeners.get('pushNotificationActionPerformed')).toHaveLength(1))
}

function tapPush(data: Record<string, unknown>) {
  act(() => {
    for (const listener of mocks.listeners.get('pushNotificationActionPerformed') ?? []) listener({ actionId: 'tap', notification: { data } })
  })
}

// Holds the answers of the friends function until the test opens the gate.
function holdFriends(): () => void {
  let open = () => {}
  mocks.server.gate = new Promise<void>((resolve) => { open = resolve })
  return () => open()
}

beforeEach(() => {
  localStorage.clear()
  setLang('pt')
  resetFriendsStore()
  Object.assign(mocks.server, { incoming: [], friendsDown: false, gate: null })
  mocks.listeners.clear()
  vi.clearAllMocks()
})

afterEach(() => {
  cleanup()
  resetFriendsStore()
})

describe('a tapped friend request push', () => {
  it('reloads the friends, and the center lists the requests the push announced', async () => {
    await openApp()
    mocks.server.incoming = ['Rafa Um', 'Rafa Dois', 'Rafa Três']

    tapPush({ kind: 'friend_request' })

    expect(await screen.findByText('Rafa Um')).toBeTruthy()
    expect(screen.getByText('Rafa Dois')).toBeTruthy()
    expect(screen.getByText('Rafa Três')).toBeTruthy()
    expect(screen.getAllByText('Aceitar')).toHaveLength(3)
    expect(screen.getAllByText('Recusar')).toHaveLength(3)
    expect(screen.queryByText(ALL_CAUGHT_UP)).toBeNull()
    // The tap and the opening of the center share one request.
    expect(overviewRequests()).toBe(2)
  })

  it('never says "Tudo em dia" from the old overview while the new one is on its way', async () => {
    await openApp()
    mocks.server.incoming = ['Rafa Um']
    const answer = holdFriends()

    tapPush({ kind: 'friend_request' })

    expect(await screen.findByText('Notificações')).toBeTruthy()
    await waitFor(() => expect(overviewRequests()).toBe(2))
    expect(screen.queryByText(ALL_CAUGHT_UP)).toBeNull()
    expect(screen.getByRole('status').textContent).toBe('Buscando convites…')

    answer()
    expect(await screen.findByText('Rafa Um')).toBeTruthy()
    expect(screen.queryByText(ALL_CAUGHT_UP)).toBeNull()
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('updates a center that was already open', async () => {
    await openApp()
    fireEvent.click(screen.getByText('bell'))
    expect(await screen.findByText(ALL_CAUGHT_UP)).toBeTruthy()
    const before = overviewRequests()
    mocks.server.incoming = ['Rafa Um']

    tapPush({ kind: 'friend_request' })

    expect(await screen.findByText('Rafa Um')).toBeTruthy()
    expect(screen.queryByText(ALL_CAUGHT_UP)).toBeNull()
    expect(overviewRequests()).toBe(before + 1)
  })

  it('says it could not update, not "Tudo em dia", when the reload fails', async () => {
    await openApp()
    mocks.server.incoming = ['Rafa Um']
    mocks.server.friendsDown = true

    tapPush({ kind: 'friend_request' })

    expect((await screen.findByRole('alert')).textContent).toBe('Não foi possível atualizar. Tente novamente em instantes.')
    expect(screen.queryByText(ALL_CAUGHT_UP)).toBeNull()
    expect(screen.queryByText('Rafa Um')).toBeNull()

    // The next overview that arrives ends the warning.
    mocks.server.friendsDown = false
    tapPush({ kind: 'friend_request' })
    expect(await screen.findByText('Rafa Um')).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('says "Tudo em dia" once the new overview has no request (already answered elsewhere)', async () => {
    await openApp()

    tapPush({ kind: 'friend_request' })

    expect(await screen.findByText(ALL_CAUGHT_UP)).toBeTruthy()
    expect(overviewRequests()).toBe(2)
  })
})

describe('the other ways in', () => {
  it('the bell reloads the friends too', async () => {
    await openApp()
    mocks.server.incoming = ['Rafa Um']

    fireEvent.click(screen.getByText('bell'))

    expect(await screen.findByText('Rafa Um')).toBeTruthy()
    expect(overviewRequests()).toBe(2)
  })

  it('a push about something else opens its screen and asks the friends nothing', async () => {
    await openApp()

    tapPush({ kind: 'league_invite', leagueKey: 'abcdeh23' })
    tapPush({ kind: 'weekend_start' })
    tapPush({ kind: 'weekend_last_call' })
    tapPush({ kind: 'daily_ready' })

    expect(targets.league.mock.calls).toEqual([['ABCDEH23']])
    expect(targets.leagues).not.toHaveBeenCalled()
    expect(targets.multiplayer).toHaveBeenCalledTimes(2)
    expect(targets.daily).toHaveBeenCalledTimes(1)
    expect(targets.subscription).not.toHaveBeenCalled()
    expect(screen.queryByText('Notificações')).toBeNull()
    expect(overviewRequests()).toBe(1)
  })

  it('the end of the free trial opens Minha assinatura, not the daily duel', async () => {
    await openApp()

    tapPush({ kind: 'trial_ending' })

    expect(targets.subscription).toHaveBeenCalledTimes(1)
    expect(targets.daily).not.toHaveBeenCalled()
    expect(targets.leagues).not.toHaveBeenCalled()
    expect(targets.league).not.toHaveBeenCalled()
    expect(targets.multiplayer).not.toHaveBeenCalled()
    expect(screen.queryByText('Notificações')).toBeNull()
    expect(overviewRequests()).toBe(1)
  })

  it('the membership notice opens Minha assinatura and nothing else', async () => {
    await openApp()

    tapPush({ kind: 'membership_expiring' })

    expect(targets.subscription).toHaveBeenCalledTimes(1)
    expect(targets.league).not.toHaveBeenCalled()
    expect(targets.multiplayer).not.toHaveBeenCalled()
    expect(targets.daily).not.toHaveBeenCalled()
    expect(screen.queryByText('Notificações')).toBeNull()
    expect(overviewRequests()).toBe(1)
  })

  it('the end of the league season opens the list of leagues, not the daily duel nor one league', async () => {
    await openApp()

    tapPush({ kind: 'league_season_end' })

    expect(targets.leagues).toHaveBeenCalledTimes(1)
    expect(targets.league).not.toHaveBeenCalled()
    expect(targets.multiplayer).not.toHaveBeenCalled()
    expect(targets.daily).not.toHaveBeenCalled()
    expect(screen.queryByText('Notificações')).toBeNull()
    expect(overviewRequests()).toBe(1)
  })

  it('the app follows every tapped push through followPushRoute', () => {
    const app = readFileSync(join(__dirname, '..', 'src', 'App.tsx'), 'utf8')
    expect(app).toContain('return listenForPushTaps((route) => pushRouteRef.current(route))')
    expect(app).toMatch(/pushRouteRef\.current = \(route\) => followPushRoute\(route, \{\n\s+notifications: \(\) => setNotificationsOpen\(true\),\n/)
    // The list of leagues is the "Minhas ligas" tab (/ligas), the one the lobby and the ranking open.
    expect(app).toMatch(/followPushRoute\(route, \{[^}]*\n\s+leagues: openLeagues,\n/)
    expect(app).toMatch(/const openLeagues = useCallback\(\(\) => \{\n\s+navigateToScreen\('leagues'\)\n/)
    // Minha assinatura (/assinatura), where the free trial is cancelled.
    expect(app).toMatch(/followPushRoute\(route, \{[^}]*\n\s+subscription: openSubscription,\n/)
    expect(app).toMatch(/const openSubscription = useCallback\(\(\) => \{\n\s+navigateToScreen\('subscription'\)\n/)
  })

  it('the app opens Minha assinatura for a tapped membership notice', () => {
    const app = readFileSync(join(__dirname, '..', 'src', 'App.tsx'), 'utf8')
    const wiring = app.slice(app.indexOf('pushRouteRef.current = (route) => followPushRoute(route, {'))
    expect(wiring.slice(0, wiring.indexOf('})'))).toContain('subscription: openSubscription,')
  })
})
