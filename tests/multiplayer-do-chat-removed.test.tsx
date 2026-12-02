// @vitest-environment jsdom
// The chat of a Durable Object room on a screen that is already open, when the room forgets a
// deleted account (mpCore/room.ts, deleteAccount): it takes the account's lines back and renames
// its seat. The real screen (src/screens/Multiplayer.tsx) over the real client (multiplayerClient,
// mpRoomTransport, mpRoomSocket, mpRoomView) and the room's own hub, runtime and reducer through
// the wire of tests/mpRoomWire.ts: nothing between the reducer and the page is a double. The lines
// of the account leave the page with the event, with a resync and with the welcome of a reconnect;
// the lines of the others stay, and nothing of it counts as a new message. The room notices the
// page already shows for the seat ("... disconnected from the match") take the seat's new name.
import './dom-setup'
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AuthCtx, type AuthValue } from '../src/authContext'
import { grantChatConsent } from '../src/chatModeration'
import { setLang } from '../src/i18n'
import { openMpRoomSocket, type MpRoomSocket } from '../src/mpRoomSocket'
import { setMpRoomTransportDepsForTests } from '../src/mpRoomTransport'
import { Multiplayer } from '../src/screens/Multiplayer'
import { ROOM_CHAT_BUFFER_MAX, ROOM_CHAT_RATE_WINDOW_MS, ROOM_DELETED_ACCOUNT_NAME, ROOM_LIVE_HOLD_MAX_MS, ROOM_ROUND_START_TIMEOUT_MS, roomChatHistory } from '../supabase/functions/_shared/mpCore/room.ts'
import { MP_ROOM_RECONNECT_DELAYS_MS } from '../src/mpRoomSocket'
import { MULTIPLAYER_PRESENCE_ABSENCE_DEBOUNCE_MS, MULTIPLAYER_PRESENCE_OFFLINE_AFTER_MS } from '../src/multiplayer'
import { CONFIRM, T0, U, fakeRound, type Who } from './mpRoomHarness'
import { Link, TestRoom, advance } from './mpRoomWire'

vi.mock('@capacitor/app', () => ({ App: { addListener: vi.fn(async () => ({ remove: async () => {} })) } }))
vi.mock('../src/remoteFlags', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/remoteFlags')>()
  return { ...real, remoteFlagUnexposed: (key: string) => (key === 'mp_room_do' ? true : real.remoteFlagUnexposed(key as never)) }
})
// The lobby lists of mp-api (no room of the test is read from them).
vi.mock('../src/mpRoomLists', () => ({ mpRoomListRequest: async () => ({ ok: true, rooms: [], activeRooms: [] }) }))
vi.mock('../src/lib/supabase', () => ({ getSupabase: vi.fn(async () => null) }))
vi.mock('../src/engine/sound', () => ({
  isSoundOn: () => false,
  playConcededGroan: vi.fn(),
  playFullTimeWhistle: vi.fn(),
  playGoalRoar: vi.fn(),
  playKickoffWhistle: vi.fn(),
  playPenaltyWhistle: vi.fn(),
  toggleSound: () => false,
}))

const CODE = 'ABC2345'
const ROOM_URL = `wss://mp.test/v1/rooms/${CODE}/ws`
// The sockets of the other accounts, closed after each test.
const opened: MpRoomSocket[] = []

// The viewer: Ana, signed in, with the page open on the room.
function authValue(): AuthValue {
  return {
    ready: true,
    paidResolved: true,
    session: null,
    userId: U.ana,
    email: 'ana@test.local',
    isRegistered: true,
    paid: true,
    renewsAt: null,
    patron: false,
    lifetimeMember: false,
    lifetimePatron: false,
    provider: null,
    subscriptionActive: true,
    discordId: null,
    displayName: 'Ana',
    displayNameChangedAt: null,
    favoriteClub: null,
    favoriteClubPrompted: true,
    cloudEnabled: true,
    wakeAuth: () => {},
    signInWithEmail: async () => ({ ok: false }),
    verifyEmailCode: async () => ({ ok: false }),
    signInWithGoogle: async () => ({ ok: false }),
    signInWithApple: async () => ({ ok: false }),
    signOut: async () => {},
    deleteAccount: async () => ({ ok: false }),
    refreshProfile: async () => false,
    updateDisplayName: async () => ({ ok: false }),
    setFavoriteClub: async () => ({ ok: false }),
  }
}

// Wait with the real clock for ticket verification. Flush React between turns: a DOM condition
// cannot be polled inside a single act, which can defer the render until its callback returns.
async function settle(condition: () => boolean, what: string, stepMs = 10): Promise<void> {
  const deadline = performance.now() + 5_000
  while (!condition()) {
    if (performance.now() > deadline) throw new Error(`timed out: ${what}`)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(stepMs)
      await new Promise((resolve) => setImmediate(resolve))
    })
  }
}

// A socket of another account, as its own browser would hold it.
function socketOf(room: TestRoom, who: Who): MpRoomSocket {
  const socket = openMpRoomSocket({
    url: ROOM_URL,
    hello: { clientBuildId: 'build-test', engineVersion: room.state().engineVersion, engineFingerprint: '0'.repeat(64) },
    ticket: () => room.ticketOf(who),
    WebSocket: class extends Link {
      constructor() {
        super(room)
      }
    },
    random: () => 0.5,
  }, {})
  opened.push(socket)
  return socket
}

interface Scene {
  room: TestRoom
  others: Partial<Record<Who, MpRoomSocket>>
  // The connection of the page (Ana's), the first of the room.
  link: () => Link
  join: (who: Who) => Promise<void>
  say: (who: Who, body: string) => Promise<void>
  openChat: () => HTMLElement
  collapseChat: () => void
  // Ana writes in the chat of the page (open).
  write: (body: string) => Promise<void>
  lines: () => (string | null)[]
  notices: () => (string | null)[]
  unread: () => string | null
  seats: () => (string | null)[]
  // The room forgets the account, and the page shows the room after it (the seat goes after the lines).
  forget: (who: Who) => Promise<void>
  // What the room itself answers as its chat now.
  history: () => unknown[]
}

// Ana's page in the room (a lobby the creator opened), with its chat closed.
async function openRoom({ strict = false } = {}): Promise<Scene> {
  const room = new TestRoom()
  setMpRoomTransportDepsForTests({
    session: async () => ({ userId: U.ana, accessToken: 'token-of-ana' }),
    ticket: (_code, _account, formationId) => room.ticketOf('ana', formationId ? { formationId } : {}),
    open: (_code, options, handlers) => openMpRoomSocket({
      url: ROOM_URL,
      hello: { clientBuildId: 'build-test', engineVersion: room.state().engineVersion, engineFingerprint: '0'.repeat(64) },
      WebSocket: class extends Link {
        constructor() {
          super(room)
        }
      },
      random: () => 0.5,
      ...options,
    }, handlers),
  })
  render(
    <AuthCtx.Provider value={authValue()}>
      <Multiplayer initialCode={null} onBack={() => {}} onSignIn={() => {}} />
    </AuthCtx.Provider>,
    { reactStrictMode: strict },
  )
  fireEvent.change(screen.getByLabelText(/Room code/i), { target: { value: CODE } })
  fireEvent.click(screen.getByRole('button', { name: /Join room/i }))
  await settle(() => screen.queryByRole('button', { name: /^Chat/ }) != null && room.state().seats.some((seat) => seat.userId === U.ana), 'Ana in the room')

  const others: Scene['others'] = {}
  let sent = 0
  const done = async <T,>(promise: Promise<T>, what: string): Promise<T> => {
    let value: { result: T } | null = null
    void promise.then((result) => { value = { result } })
    await settle(() => value != null, what, 0)
    return value!.result
  }
  const chat = () => screen.getByRole('region', { name: /Room chat/i })
  const lines = () => Array.from(chat().querySelectorAll('.chat-line:not(.is-system) > span'), (line) => line.textContent)
  const seats = () => Array.from(document.querySelectorAll('.player-seat .team-name-copy'), (seat) => seat.textContent)
  return {
    room,
    others,
    link: () => room.links[0],
    join: async (who) => {
      const socket = socketOf(room, who)
      others[who] = socket
      await settle(() => socket.view() != null, `welcome of ${who}`, 0)
      expect(await done(socket.command('join_seat', {}), `seat of ${who}`)).toMatchObject({ ok: true })
    },
    say: async (who, body) => {
      sent += 1
      const ack = await done(others[who]!.command('chat_send', { clientMessageId: `msg-${who}-${String(sent).padStart(4, '0')}`, body }), `line of ${who}`)
      expect(ack).toMatchObject({ ok: true })
    },
    write: async (body) => {
      fireEvent.change(within(chat()).getByRole('textbox'), { target: { value: body } })
      fireEvent.submit(chat().querySelector('.chat-form')!)
      await settle(() => roomChatHistory(room.state()).some((line) => line.body === body) && lines().includes(body), 'the line of Ana')
    },
    openChat: () => {
      fireEvent.click(screen.getByRole('button', { name: /^Chat/ }))
      return chat()
    },
    collapseChat: () => fireEvent.click(within(chat()).getByRole('button', { name: 'collapse chat' })),
    lines,
    notices: () => Array.from(chat().querySelectorAll('.chat-line.is-system > span'), (line) => line.textContent),
    unread: () => document.querySelector('.chat-fab .chat-unread-dot')?.textContent ?? null,
    seats,
    forget: async (who) => {
      const name = who[0].toUpperCase() + who.slice(1)
      expect(seats()).toContain(name)
      expect(room.hub.accountDeleted(U[who])).toBe(true)
      await settle(() => !seats().includes(name), `the page without the seat of ${who}`)
    },
    history: () => roomChatHistory(room.state()).map((line) => line.body),
  }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
  vi.setSystemTime(T0 + 1000)
  setLang('en')
  localStorage.clear()
  sessionStorage.clear()
  grantChatConsent(U.ana)
  history.replaceState(null, '', '/multi')
  Object.defineProperty(window.HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() })
})

afterEach(() => {
  for (const socket of opened.splice(0)) socket.close()
  setMpRoomTransportDepsForTests(null)
  vi.useRealTimers()
})

describe('the chat of a Durable Object room on an open screen, when the room forgets an account', () => {
  it('takes the lines of the account off the open chat with the event, keeps the others, and counts nothing as new', async () => {
    const scene = await openRoom()
    await scene.join('bia')
    await scene.join('carla')
    await scene.say('bia', 'oi da bia')
    await scene.say('carla', 'oi da carla')
    scene.openChat()
    await settle(() => scene.lines().length === 2, 'the lines on the page')
    await scene.write('oi da ana')
    await scene.say('bia', 'bia de novo')
    await settle(() => scene.lines().length === 4, 'the second line of Bia')
    expect(scene.lines()).toEqual(['oi da bia', 'oi da carla', 'oi da ana', 'bia de novo'])
    const notices = scene.notices()

    await scene.forget('bia')
    expect(scene.history()).toEqual(['oi da carla', 'oi da ana'])
    expect(scene.lines()).toEqual(['oi da carla', 'oi da ana'])
    // No notice in the chat for it, and the page never asked the room again: the event did it.
    expect(scene.notices()).toEqual(notices)
    expect(scene.room.cmds(scene.link()).map((cmd) => cmd.op)).not.toContain('resync')
    scene.collapseChat()
    expect(scene.unread()).toBeNull()

    // The chat goes on: a line that comes now is a new message, and the only one.
    await scene.say('carla', 'seguimos')
    await settle(() => scene.unread() != null, 'the new line of Carla')
    expect(scene.unread()).toBe('1')
    scene.openChat()
    expect(scene.lines()).toEqual(['oi da carla', 'oi da ana', 'seguimos'])
  })

  it.each([false, true])('removes only unread lines from the count (StrictMode: %s)', async (strict) => {
    const scene = await openRoom({ strict })
    await scene.join('bia')
    await scene.join('carla')
    // Read by Ana: it is not in the count when it leaves.
    await scene.say('bia', 'lida')
    await settle(() => scene.unread() != null, 'the first line')
    expect(scene.unread()).toBe('1')
    scene.openChat()
    expect(scene.lines()).toEqual(['lida'])
    scene.collapseChat()
    expect(scene.unread()).toBeNull()

    await scene.say('carla', 'oi da carla')
    await scene.say('bia', 'nova da bia')
    await settle(() => scene.unread() === '2', 'two unread lines')

    await scene.forget('bia')
    expect(scene.unread()).toBe('1')
    await scene.say('carla', 'nova da carla')
    await settle(() => scene.unread() !== '1', 'the next line of Carla')
    expect(scene.unread()).toBe('2')
    scene.openChat()
    expect(scene.lines()).toEqual(['oi da carla', 'nova da carla'])
    expect(scene.notices()).toEqual([])
    scene.collapseChat()
    expect(scene.unread()).toBeNull()
  })

  it('empties the open chat when the event was missed and the resync answers a room without lines', async () => {
    const scene = await openRoom()
    await scene.join('bia')
    await scene.say('bia', 'oi da bia')
    await scene.say('bia', 'bia de novo')
    const chat = scene.openChat()
    await settle(() => scene.lines().length === 2, 'the lines on the page')

    // The page never gets the event that names the lines; the seat's event after it shows the gap.
    scene.room.dropNext = (text, link) => link === scene.link() && text.includes('"removed"')
    await scene.forget('bia')
    expect(scene.room.dropNext).toBeNull()
    expect(scene.room.cmds(scene.link()).map((cmd) => cmd.op)).toContain('resync')
    expect(scene.history()).toEqual([])
    expect(scene.lines()).toEqual([])
    expect(within(chat).getByText('No messages yet.')).toBeTruthy()
    scene.collapseChat()
    expect(scene.unread()).toBeNull()
  })

  it('keeps the lines of the others when a resync brings the chat without the lines of the account', async () => {
    const scene = await openRoom()
    await scene.join('bia')
    await scene.join('carla')
    await scene.say('carla', 'oi da carla')
    await scene.say('bia', 'oi da bia')
    scene.openChat()
    await settle(() => scene.lines().length === 2, 'the lines on the page')
    await scene.write('oi da ana')
    scene.collapseChat()

    scene.room.dropNext = (text, link) => link === scene.link() && text.includes('"removed"')
    await scene.forget('bia')
    expect(scene.room.cmds(scene.link()).map((cmd) => cmd.op)).toContain('resync')
    expect(scene.history()).toEqual(['oi da carla', 'oi da ana'])
    // Closed all along: the lines Ana had read are not new again, and nothing left is.
    expect(scene.unread()).toBeNull()
    scene.openChat()
    expect(scene.lines()).toEqual(['oi da carla', 'oi da ana'])
  })

  it('takes the lines off a page that was away when the room forgot the account, with the welcome of its reconnect', async () => {
    const scene = await openRoom()
    await scene.join('bia')
    await scene.join('carla')
    await scene.say('bia', 'oi da bia')
    await scene.say('carla', 'oi da carla')
    scene.openChat()
    await settle(() => scene.lines().length === 2, 'the lines on the page')

    // The network of the page goes, and stays away while the room forgets Bia.
    const first = scene.link()
    scene.room.refuseOpen = true
    act(() => first.cut())
    await settle(() => first.clientClosed && !scene.room.state().connections.some((entry) => entry.userId === U.ana), 'the page away')
    expect(scene.room.hub.accountDeleted(U.bia)).toBe(true)
    await scene.say('carla', 'ela saiu')
    // The page still shows what it had: nothing told it.
    expect(scene.lines()).toEqual(['oi da bia', 'oi da carla'])

    scene.room.refuseOpen = false
    await act(async () => { await advance(MP_ROOM_RECONNECT_DELAYS_MS.at(-1)!) })
    await settle(() => !scene.seats().includes('Bia') && scene.lines().includes('ela saiu'), 'the page back in the room')
    expect(scene.room.links.filter((link) => link !== first && !link.clientClosed)).toHaveLength(2)
    expect(scene.lines()).toEqual(['oi da carla', 'ela saiu'])
    // The reconnect asked nothing more: the welcome carries the chat.
    expect(scene.room.links.flatMap((link) => scene.room.cmds(link)).map((cmd) => cmd.op)).not.toContain('resync')
  })

  it.each(['visible', 'off-screen', 'evicted'] as const)('closes the actions of a line (%s at account deletion)', async (where) => {
    const scene = await openRoom()
    // Keep this lobby from auto-starting while the sends cross multiple rate windows.
    scene.room.room.h.draftResult = () => ({ ok: false, error: 'draft-verifier-unavailable' })
    await scene.join('bia')
    await scene.say('bia', 'texto da bia')
    // Bia gives her seat up and others take the places: her line stays, with no seat row of hers
    // for the actions to follow.
    let left = false
    void scene.others.bia!.command('leave', {}).then(() => { left = true })
    await settle(() => left && !scene.seats().includes('Bia'), 'Bia out of her seat')
    await scene.join('carla')
    await scene.join('mod')
    await settle(() => scene.seats().includes('Mod'), 'the room full again')
    expect(scene.room.state().seats.some((seat) => seat.userId === U.bia || seat.formerUserId === U.bia)).toBe(false)
    await scene.say('carla', 'oi da carla')
    const chat = scene.openChat()
    await settle(() => scene.lines().length === 2, 'the lines on the page')
    const line = Array.from(chat.querySelectorAll<HTMLElement>('.chat-line:not(.is-system)')).find((item) => item.textContent?.includes('texto da bia'))!
    fireEvent.click(line.querySelector<HTMLElement>('.chat-player-actions')!)
    const quote = () => within(screen.getByRole('dialog', { name: /Bia/ })).getByText('“texto da bia”')
    expect(quote()).toBeTruthy()

    // The buffer already contains Bia's quote and Carla's first line.
    const fill = where === 'evicted' ? ROOM_CHAT_BUFFER_MAX - 2 : where === 'off-screen' ? 40 : 0
    for (let i = 0; i < fill; i++) {
      // Ana is still reading the chat while Carla fills it.
      fireEvent.pointerMove(window)
      await act(async () => { await advance(ROOM_CHAT_RATE_WINDOW_MS) })
      await scene.say('carla', `linha ${i}`)
    }
    if (fill > 0) {
      // The screen's 40-row window forgot the message, but the room still has it.
      await settle(() => scene.lines().includes(`linha ${fill - 1}`), 'the last line before eviction')
      expect(scene.lines()).not.toContain('texto da bia')
      expect(scene.room.state().chat[0]?.body).toBe('texto da bia')
      expect(quote()).toBeTruthy()
    }
    if (where === 'evicted') {
      expect(scene.room.state().chat).toHaveLength(ROOM_CHAT_BUFFER_MAX)
      await act(async () => { await advance(ROOM_CHAT_RATE_WINDOW_MS) })
      await scene.say('carla', `linha ${fill}`)
      await settle(() => scene.lines().includes(`linha ${fill}`), 'the line that evicts the quote')
      expect(scene.room.state().chat).toHaveLength(ROOM_CHAT_BUFFER_MAX)
      expect(scene.room.state().chat.some((message) => message.body === 'texto da bia')).toBe(false)
      // No deletion event can close the sheet now: Bia has neither a seat nor a line.
      expect(screen.queryByRole('dialog', { name: /Bia/ })).toBeNull()
      expect(document.body.textContent).not.toContain('texto da bia')
    }

    const beforeDelete = scene.room.state().seq
    await act(async () => {
      expect(scene.room.hub.accountDeleted(U.bia)).toBe(true)
    })
    if (where === 'evicted') expect(scene.room.state().seq).toBe(beforeDelete)
    const total = fill + (where === 'evicted' ? 1 : 0)
    expect(scene.lines()).toEqual(total ? Array.from({ length: total }, (_, i) => `linha ${i}`).slice(-40) : ['oi da carla'])
    expect(document.body.textContent).not.toContain('texto da bia')
    expect(document.body.textContent).not.toContain('Bia')
    expect(screen.queryByRole('dialog', { name: /Bia/ })).toBeNull()
    expect(scene.room.cmds(scene.link()).map((cmd) => cmd.op)).not.toContain('resync')
    if (where === 'evicted') {
      scene.collapseChat()
      expect(scene.unread()).toBeNull()
      // History is reconciled again at capacity, but only this real message counts as new.
      await act(async () => { await advance(ROOM_CHAT_RATE_WINDOW_MS) })
      await scene.say('carla', 'seguimos')
      await settle(() => scene.unread() != null, 'the new line at capacity')
      expect(scene.unread()).toBe('1')
    }
  })
})

// The room on the air with its four humans: the creator starts the draft, everyone confirms (Ana
// from another tab: her page shows the draft), and the room's alarm starts the first round. The
// round holds its last frame as long as a round may, so the room stays `live` for the time the
// page takes to say that a player is away.
async function kickOff(scene: Scene): Promise<void> {
  const h = scene.room.room.h
  h.rounds = 30
  h.liveResult = (input) => {
    const result = fakeRound(h, input)
    if (!result.ok) return result
    // Fixtures that name their seats, as the real builder's do.
    const names = new Map<string, string>(input.players.map((player) => [player.id, player.displayName]))
    const fixtures = (result.liveState.fixtures as Record<string, unknown>[]).map((fixture) => ({
      ...fixture,
      // A long broadcast lets us cross the absence threshold before the ready window.
      broadcastDuration: 240,
      homeName: names.get(fixture.homePlayerId as string),
      awayName: names.get(fixture.awayPlayerId as string),
      winnerPlayerId: null,
      note: null,
    }))
    return { ok: true, liveState: { ...result.liveState, fixtures, readyPlayerIds: [], eliminatedPlayerIds: [], holdMs: ROOM_LIVE_HOLD_MAX_MS } }
  }
  await scene.join('bia')
  await scene.join('carla')
  const creator = socketOf(scene.room, 'creator')
  const tab = socketOf(scene.room, 'ana')
  await settle(() => creator.view() != null && tab.view() != null, 'the creator and the other tab of Ana', 0)
  const acks: { ok: boolean }[] = []
  void creator.command('start_draft', {}).then((ack) => { acks.push(ack) })
  await settle(() => acks.length === 1, 'the draft started', 0)
  for (const socket of [creator, tab, scene.others.bia!, scene.others.carla!]) void socket.command('confirm_draft', CONFIRM).then((ack) => { acks.push(ack) })
  await settle(() => acks.length === 5, 'every draft confirmed', 0)
  expect(acks.every((ack) => ack.ok)).toBe(true)
  await act(async () => { await advance(ROOM_ROUND_START_TIMEOUT_MS + 100) })
  act(() => { scene.room.hub.publish(scene.room.runtime.input({ type: 'alarm' }, Date.now())) })
  await settle(() => scene.room.state().status === 'live' && (document.body.textContent ?? '').includes('Round 1'), 'the round on the page')
}

describe('the room notices of a Durable Object room on an open screen, when the room forgets an account', () => {
  it.each([
    ['with the events of the deletion', false, false],
    ['with a resync, when the first event of the deletion was lost', true, false],
    ['with StrictMode and the chat closed during disconnects', false, true],
  ])('keeps the notices and updates the names on them, %s', async (_how, lost, strict) => {
    const scene = await openRoom({ strict })
    await kickOff(scene)
    scene.openChat()
    if (strict) scene.collapseChat()

    // Let the screen see the offline transition before crossing the notice debounce.
    act(() => {
      scene.others.bia!.close()
      scene.others.carla!.close()
    })
    await act(async () => { await advance(MULTIPLAYER_PRESENCE_OFFLINE_AFTER_MS + 1_000) })
    await act(async () => { await advance(MULTIPLAYER_PRESENCE_ABSENCE_DEBOUNCE_MS + 1_000) })
    if (strict) {
      expect(scene.unread()).toBe('2')
      scene.openChat()
    }
    expect([...scene.notices()].sort()).toEqual(['Bia disconnected from the match', 'Carla disconnected from the match'])
    for (const who of ['bia', 'carla'] as const) {
      const back = socketOf(scene.room, who)
      await settle(() => back.view() != null, `${who} back`, 0)
      scene.others[who] = back
    }
    await settle(() => scene.notices().length === 4, 'the two returns on the page')
    expect([...scene.notices()].sort()).toEqual([
      'Bia disconnected from the match',
      'Bia is back in the match',
      'Carla disconnected from the match',
      'Carla is back in the match',
    ])
    expect(document.body.textContent).toContain('Bia')

    await scene.say('bia', 'Bia escreveu')
    await settle(() => scene.lines().includes('Bia escreveu'), 'the line that will be removed')
    // Drop the chat removal: the seat event exposes the gap and forces a resync.
    if (lost) scene.room.dropNext = (text, link) => link === scene.link() && text.includes('"removed"')
    expect(scene.room.hub.accountDeleted(U.bia)).toBe(true)
    // The page shows the room after the deletion: the seat has the room's name for no name.
    await settle(() => screen.queryAllByText(ROOM_DELETED_ACCOUNT_NAME).length > 0, 'the renamed seat on the page', 100)
    expect(scene.room.cmds(scene.link()).some((cmd) => cmd.op === 'resync')).toBe(lost)
    expect(scene.room.dropNext).toBeNull()
    expect(scene.room.state().status).toBe('live')
    expect(scene.lines()).toEqual([])

    // The same four notices: none added, none taken, the ones of Carla as they were.
    expect([...scene.notices()].sort()).toEqual([
      'Carla disconnected from the match',
      'Carla is back in the match',
      `${ROOM_DELETED_ACCOUNT_NAME} disconnected from the match`,
      `${ROOM_DELETED_ACCOUNT_NAME} is back in the match`,
    ])
    // The old name is nowhere on the page.
    expect(document.body.textContent).not.toContain('Bia')
    scene.collapseChat()
    expect(scene.unread()).toBeNull()
  })
})
