// @vitest-environment jsdom
import './dom-setup'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AuthCtx, type AuthValue } from '../src/authContext'
import { grantChatConsent } from '../src/chatModeration'
import { PlayerActionsSheet } from '../src/components/PlayerActionsSheet'
import { setLang } from '../src/i18n'
import { multiplayerGiftTiers } from '../src/membershipGifts'
import type { MultiplayerPlayer, MultiplayerRoomSettings, MultiplayerSnapshot } from '../src/multiplayer'
import {
  multiplayerGiftTransitionEvents,
  withCurrentMultiplayerGiftNames,
  type MultiplayerGiftEvent,
  type MultiplayerGiftRoomEvent,
  type MultiplayerTimelineEvent,
} from '../src/multiplayerGifts'
import type { RoomConnectionHandlers, RoomConnectionOptions } from '../src/multiplayerClient'
import { roomEventChatMessage } from '../src/multiplayerChatEvents'
import { Multiplayer } from '../src/screens/Multiplayer'
import { resetEngineSkew } from '../src/engineSkew'
import { resetServerClock } from '../src/serverClock'

// `billing`: whether the build sells plans at all (the Patrono call asks). null keeps the real answer.
const runtime = vi.hoisted(() => ({ native: false, woovi: true, billing: null as boolean | null }))
const multiplayerMocks = vi.hoisted(() => ({ connect: vi.fn(), request: vi.fn(), watch: vi.fn() }))
const billingMocks = vi.hoisted(() => ({ startCheckout: vi.fn() }))
const wooviMocks = vi.hoisted(() => ({ create: vi.fn(), status: vi.fn() }))
const friendsMocks = vi.hoisted(() => ({ fetchPublicProfile: vi.fn() }))
const roomDo = vi.hoisted(() => ({ on: false, giftSync: vi.fn(async () => {}) }))

// The switch of the Durable Object rooms, and the one call this file expects of their client.
vi.mock('../src/remoteFlags', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/remoteFlags')>()
  return { ...real, remoteFlagUnexposed: (key: string) => (key === 'mp_room_do' ? roomDo.on : real.remoteFlagUnexposed(key as never)) }
})
vi.mock('../src/mpRoomTransport', () => ({ mpRoomGiftSync: roomDo.giftSync }))

vi.mock('../src/native', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/native')>()),
  isNativeApp: () => runtime.native,
}))

vi.mock('../src/billing', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/billing')>()
  return {
    ...actual,
    billingConfigured: () => runtime.billing ?? actual.billingConfigured(),
    wooviPixAvailable: () => runtime.woovi,
    startCheckout: billingMocks.startCheckout,
  }
})

vi.mock('../src/wooviBilling', () => ({
  createWooviCheckout: wooviMocks.create,
  getWooviCheckoutStatus: wooviMocks.status,
}))

vi.mock('qrcode', () => ({ toDataURL: vi.fn(async () => 'data:image/png;base64,cXI=') }))

vi.mock('../src/clientBuildReload', () => ({ reloadForCurrentClientBuild: vi.fn() }))

vi.mock('../src/multiplayerClient', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/multiplayerClient')>()),
  clearMultiplayerSessions: vi.fn(),
  fetchMyMultiplayerRooms: vi.fn(async () => ({ ok: false, rooms: [] })),
  loadMultiplayerSessions: vi.fn(() => []),
  loadMultiplayerSession: vi.fn(() => null),
  multiplayerRequest: multiplayerMocks.request,
  removeMultiplayerSession: vi.fn(),
  saveMultiplayerSession: vi.fn(),
  connectMultiplayerRoom: multiplayerMocks.connect,
  watchMultiplayerRoom: multiplayerMocks.watch,
}))

vi.mock('../src/friends', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/friends')>()),
  fetchFriendsOverview: vi.fn(async () => ({
    ok: true, me: { userKey: 'a'.repeat(64) }, friends: [], incoming: [], outgoing: [], blocked: [],
  })),
  fetchPublicProfile: friendsMocks.fetchPublicProfile,
  watchDmInvalidations: vi.fn(() => () => {}),
}))

vi.mock('../src/lib/supabase', () => ({
  getSupabase: vi.fn(async () => null),
}))

vi.mock('../src/engine/sound', () => ({
  isSoundOn: () => false,
  playConcededGroan: vi.fn(),
  playFullTimeWhistle: vi.fn(),
  playGoalRoar: vi.fn(),
  playKickoffWhistle: vi.fn(),
  playPenaltyWhistle: vi.fn(),
  toggleSound: () => false,
}))

const RIVAL_KEY = 'b'.repeat(64)
const LIA_KEY = 'c'.repeat(64)
const session = { roomCode: 'ABC123', playerId: 'p1', playerToken: 'token-1' }

function authValue(overrides: Partial<AuthValue> = {}): AuthValue {
  return {
    ready: true,
    paidResolved: true,
    session: null,
    userId: 'user-1',
    email: 'player@test.local',
    isRegistered: true,
    paid: false,
    renewsAt: null,
    paidUntil: null,
    patron: false,
    patronUntil: null,
    lifetimeMember: false,
    lifetimePatron: false,
    provider: null,
    subscriptionActive: false,
    discordId: null,
    displayName: 'Host',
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
    ...overrides,
  }
}

function seat(id: string, slot: number, name: string, extra: Partial<MultiplayerPlayer> = {}): MultiplayerPlayer {
  return {
    id,
    room_id: 'room-1',
    user_key: null,
    slot_number: slot,
    display_name: name,
    draft_status: 'joined',
    picks_count: 0,
    average: null,
    xi: null,
    confirmed_at: null,
    joined_at: '2026-09-23T11:50:00.000Z',
    last_seen_at: new Date().toISOString(),
    ...extra,
  }
}

function gift(id: string, at: string, extra: Partial<MultiplayerGiftEvent> = {}): MultiplayerGiftEvent {
  return { id, at, payerName: 'Host', recipientName: 'Lia', tier: 'patron', ...extra }
}

function lobbySnapshot(giftEvents?: MultiplayerGiftEvent[], players?: MultiplayerPlayer[]): MultiplayerSnapshot {
  return {
    room: {
      id: 'room-1',
      code: 'ABC123',
      visibility: 'private',
      competition: 'worldcup',
      league: 'selecoes',
      mode: 'worldcup',
      capacity: 4,
      status: 'lobby',
      seed: 123,
      host_player_id: 'p1',
      current_round: 0,
      live_state: null,
      // The snapshot type does not name the list: the gift module reads it (engine fingerprint rule).
      settings: giftEvents ? { giftEvents } as unknown as MultiplayerRoomSettings : null,
      created_at: '2026-09-23T11:50:00.000Z',
      updated_at: '2026-09-23T11:55:00.000Z',
      started_at: null,
    },
    players: players ?? [
      seat('p1', 1, 'Host', { user_key: 'a'.repeat(64) }),
      seat('p2', 2, 'Rival', { user_key: RIVAL_KEY }),
      seat('p3', 3, 'Lia', { user_key: LIA_KEY, is_member: true }),
      seat('p4', 4, 'CPU 04', { is_cpu: true }),
    ],
  }
}

function installGtag() {
  const gtag = vi.fn()
  ;(window as unknown as { gtag?: typeof gtag }).gtag = gtag
  return gtag
}

function renderSheet(target: MultiplayerPlayer, onGift?: (tier: 'member' | 'patron') => void, viewerPlayerId = 'p1') {
  const auth = authValue()
  return render(
    <AuthCtx.Provider value={auth}>
      <PlayerActionsSheet
        userId={auth.userId}
        session={null}
        roomCode="ABC123"
        target={target}
        header={<strong>{target.display_name}</strong>}
        canAdmin={false}
        viewerPlayerId={viewerPlayerId}
        onGift={onGift}
        onClose={() => {}}
        onSnapshot={() => {}}
        onMuteChange={() => {}}
      />
    </AuthCtx.Provider>,
  )
}

async function joinRoom(snapshot: MultiplayerSnapshot, auth = authValue(), onUpsell?: (surface?: string) => void) {
  let pushSnapshot: ((next: MultiplayerSnapshot) => void) | null = null
  const code = snapshot.room.code
  multiplayerMocks.request.mockImplementation(async (action: string) => {
    if (action === 'join_room') return { ok: true, snapshot, session: { ...session, roomCode: code } }
    if (action === 'list_chat') return { ok: true, messages: [] }
    if (action === 'heartbeat') return { ok: true }
    if (action === 'player_profile') return { ok: false, error: 'test-stop' }
    return { ok: true, rooms: [], activeRooms: [] }
  })
  multiplayerMocks.watch.mockImplementation(async (_roomId: string, _code: string, onChange: (next: MultiplayerSnapshot) => void) => {
    pushSnapshot = onChange
    return () => {}
  })
  const view = render(
    <AuthCtx.Provider value={auth}>
      <Multiplayer initialCode={null} onBack={() => {}} onSignIn={() => {}} onUpsell={onUpsell} />
    </AuthCtx.Provider>,
  )
  fireEvent.change(screen.getByLabelText(/Room code/i), { target: { value: code } })
  fireEvent.click(screen.getByRole('button', { name: /Join room/i }))
  expect(await screen.findByText(/World Cup · Classic/)).toBeTruthy()
  await waitFor(() => expect(pushSnapshot).toBeTruthy())
  return { view, push: (next: MultiplayerSnapshot) => act(() => pushSnapshot?.(next)) }
}

beforeEach(() => {
  roomDo.on = false
  roomDo.giftSync.mockReset().mockResolvedValue(undefined)
  runtime.native = false
  runtime.woovi = true
  runtime.billing = null
  resetServerClock()
  resetEngineSkew()
  setLang('en')
  localStorage.clear()
  sessionStorage.clear()
  grantChatConsent('user-1')
  history.replaceState(null, '', '/')
  Object.defineProperty(window.HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() })
  delete (window as unknown as { gtag?: unknown }).gtag
  multiplayerMocks.request.mockReset().mockImplementation(async (action: string) => (
    action === 'list_public' ? { ok: true, rooms: [], activeRooms: [] } : { ok: false, error: 'test-stop' }
  ))
  multiplayerMocks.watch.mockReset().mockResolvedValue(() => {})
  multiplayerMocks.connect.mockReset().mockImplementation(async (
    options: RoomConnectionOptions,
    handlers: RoomConnectionHandlers,
  ) => {
    const chat = await multiplayerMocks.request('list_chat', { code: options.code })
    if (chat?.ok) handlers.onChat?.(chat.messages ?? [], false)
    const stop = await multiplayerMocks.watch(options.roomId, options.code, handlers.onSnapshot)
    return { refresh: () => {}, flushChat: () => {}, recover: () => {}, dispose: () => stop?.() }
  })
  friendsMocks.fetchPublicProfile.mockReset().mockImplementation(async (userKey: string) => ({
    ok: true,
    profile: { userKey, slug: 'rival', displayName: 'Rival', isMember: false, createdAt: '2026-08-10T12:00:00.000Z', relation: 'none' },
  }))
  billingMocks.startCheckout.mockReset().mockImplementation(async (plan: string, options: Record<string, unknown>) => ({
    ok: true,
    inline: { provider: 'woovi', plan, attemptId: '00000000-0000-4000-8000-00000000b001', ...options },
  }))
  wooviMocks.create.mockReset().mockImplementation(async (input: { plan: string; attemptId: string }) => ({
    ok: true,
    provider: 'woovi',
    plan: input.plan,
    attemptId: input.attemptId,
    status: 'pending',
    brCode: '00020101021226850014br.gov.bcb.pix',
    qrCodeImage: 'data:image/png;base64,cXI=',
    recipientName: 'Rival',
    amountBrl: 12,
  }))
  wooviMocks.status.mockReset().mockResolvedValue({ ok: true, status: 'paid', paid: true, gift: true })
})

describe('gift actions in the player sheet', () => {
  const base = { id: 'p2', is_cpu: false, user_key: RIVAL_KEY }

  it('offers both tiers to a non-member, only Patrono to a member, and none to a Patrono', () => {
    expect(multiplayerGiftTiers(base, 'p1', false)).toEqual(['member', 'patron'])
    expect(multiplayerGiftTiers({ ...base, is_member: true }, 'p1', false)).toEqual(['patron'])
    expect(multiplayerGiftTiers({ ...base, is_member: true, is_patron: true }, 'p1', false)).toEqual([])
  })

  it('never offers a gift to a CPU seat, to the viewer, to a seat without a key or in the native app', () => {
    expect(multiplayerGiftTiers({ ...base, is_cpu: true }, 'p1', false)).toEqual([])
    expect(multiplayerGiftTiers(base, 'p2', false)).toEqual([])
    expect(multiplayerGiftTiers({ ...base, user_key: null }, 'p1', false)).toEqual([])
    expect(multiplayerGiftTiers({ ...base, user_key: 'not-a-key' }, 'p1', false)).toEqual([])
    expect(multiplayerGiftTiers(base, 'p1', true)).toEqual([])
  })

  it('shows both gift buttons with catalog prices for a non-member and reports the CTA surface', () => {
    const gtag = installGtag()
    const onGift = vi.fn()
    renderSheet(seat('p2', 2, 'Rival', { user_key: RIVAL_KEY }), onGift)

    const member = screen.getByRole('button', { name: '🎁 Gift Member · R$12' })
    expect(screen.getByRole('button', { name: '🎁 Gift Patron · R$36' })).toBeTruthy()
    fireEvent.click(member)
    expect(onGift).toHaveBeenCalledWith('member')
    expect(gtag).toHaveBeenCalledWith('event', 'membership_cta_clicked', expect.objectContaining({
      surface: 'multiplayer_gift', action: 'gift', tier: 'member',
    }))
  })

  it('shows only the Patrono gift for a member seat', () => {
    renderSheet(seat('p3', 3, 'Lia', { user_key: LIA_KEY, is_member: true }), vi.fn())
    expect(screen.queryByRole('button', { name: /Gift Member/ })).toBeNull()
    expect(screen.getByRole('button', { name: '🎁 Gift Patron · R$36' })).toBeTruthy()
  })

  it('hides the gift section for a CPU, for the viewer, in the native app and without a checkout', () => {
    const cpu = renderSheet(seat('p4', 4, 'CPU 04', { is_cpu: true, user_key: RIVAL_KEY }), vi.fn())
    expect(screen.queryByRole('heading', { name: 'Gift' })).toBeNull()
    cpu.unmount()

    const own = renderSheet(seat('p1', 1, 'Host', { user_key: RIVAL_KEY }), vi.fn(), 'p1')
    expect(screen.queryByRole('heading', { name: 'Gift' })).toBeNull()
    own.unmount()

    runtime.native = true
    const native = renderSheet(seat('p2', 2, 'Rival', { user_key: RIVAL_KEY }), vi.fn())
    expect(screen.queryByRole('heading', { name: 'Gift' })).toBeNull()
    native.unmount()
    runtime.native = false

    renderSheet(seat('p2', 2, 'Rival', { user_key: RIVAL_KEY }))
    expect(screen.queryByRole('heading', { name: 'Gift' })).toBeNull()
  })
})

describe('gift notices in the room chat', () => {
  const memberGift: MultiplayerGiftRoomEvent = {
    id: 'gift:g1',
    kind: 'gift',
    playerId: 'g1',
    playerName: 'Ana',
    recipientName: 'Bia',
    giftTier: 'member',
    createdAt: '2026-09-23T12:00:00.000Z',
  }

  it('renders the gift line in Portuguese, English and Spanish', () => {
    const cases = [
      ['pt', 'Ana presenteou Bia com Membro', 'Ana presenteou Bia com Patrono', '🎁 Presente'],
      ['en', 'Ana gifted Member to Bia', 'Ana gifted Patron to Bia', '🎁 Gift'],
      ['es', 'Ana regaló Miembro a Bia', 'Ana regaló Patrono a Bia', '🎁 Regalo'],
    ] as const
    for (const [lang, member, patron, sender] of cases) {
      setLang(lang)
      const line = roomEventChatMessage('room-1', memberGift)
      expect(line).toMatchObject({
        id: 'system-gift:g1',
        room_id: 'room-1',
        body: member,
        display_name: sender,
        system: true,
        systemKind: 'gift',
        created_at: '2026-09-23T12:00:00.000Z',
      })
      expect(roomEventChatMessage('room-1', { ...memberGift, giftTier: 'patron' }).body).toBe(patron)
    }
  })

  it('turns each new gift id of a snapshot into one room event', () => {
    const first = lobbySnapshot([gift('g1', '2026-09-23T12:00:00.000Z')])
    const second = lobbySnapshot([
      gift('g1', '2026-09-23T12:00:00.000Z'),
      gift('g2', '2026-09-23T12:01:00.000Z', { recipientName: 'Rival', tier: 'member' }),
      { id: '', at: 'bad', payerName: '', recipientName: '', tier: 'member' },
    ])
    expect(multiplayerGiftTransitionEvents(first, first)).toEqual([])
    expect(multiplayerGiftTransitionEvents(first, second)).toEqual([{
      id: 'gift:g2',
      kind: 'gift',
      playerId: 'g2',
      playerName: 'Host',
      recipientName: 'Rival',
      giftTier: 'member',
      createdAt: '2026-09-23T12:01:00.000Z',
    }])
    // An older function sends no list: nothing happens.
    expect(multiplayerGiftTransitionEvents(lobbySnapshot(), lobbySnapshot())).toEqual([])
    expect(multiplayerGiftTransitionEvents(null, second)).toEqual([])
  })

  it('shows earlier gifts as history, announces a new gift in gold and marks the member seat', async () => {
    const earlier = gift('g1', '2026-09-23T11:56:00.000Z')
    const { push } = await joinRoom(lobbySnapshot([earlier]))
    expect(screen.queryByLabelText(/new messages/)).toBeNull()

    const players = lobbySnapshot().players.map((player) => player.id === 'p2' ? { ...player, is_member: true } : player)
    push(lobbySnapshot([earlier, gift('g2', new Date().toISOString(), { recipientName: 'Rival', tier: 'member' })], players))

    expect(await screen.findByLabelText('1 new messages')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /^Chat/i }))
    const chat = screen.getByRole('region', { name: /Room chat/i })
    const history = within(chat).getByText('Host gifted Patron to Lia').closest('.chat-line')
    const live = within(chat).getByText('Host gifted Member to Rival').closest('.chat-line')
    expect(history?.classList.contains('is-gift')).toBe(true)
    expect(live?.classList.contains('is-gift')).toBe(true)
    expect(within(chat).getAllByText('🎁 Gift')).toHaveLength(2)
    expect(history!.compareDocumentPosition(live!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

    const rivalSeat = screen.getByRole('button', { name: 'Actions for Rival' })
    expect(rivalSeat.classList.contains('is-member')).toBe(true)
  })

  // The server names the accounts of a gift (migration 0238): after a name reset the same gift id
  // comes with other names, and the notice already in the chat takes them.
  it('renames the gift events of a list to the names of the snapshot, and nothing else', () => {
    const left: MultiplayerTimelineEvent = { id: 'left:p2', kind: 'left', playerId: 'p2', playerName: 'Host', createdAt: '2026-09-23T12:02:00.000Z' }
    const other: MultiplayerGiftRoomEvent = { ...memberGift, id: 'gift:g9', playerId: 'g9' }
    const events: MultiplayerTimelineEvent[] = [memberGift, left, other]
    const renamed = withCurrentMultiplayerGiftNames(events, lobbySnapshot([
      gift('g1', '2026-09-23T12:30:00.000Z', { payerName: 'Jogador0A1B2C3D4E5F6A7B', recipientName: 'Bia', tier: 'patron' }),
    ]))
    expect(renamed).toEqual([
      // Only the two names follow the snapshot: the time, the tier and the place in the list stay.
      { ...memberGift, playerName: 'Jogador0A1B2C3D4E5F6A7B' },
      left,
      other,
    ])
    expect(renamed[1]).toBe(left)
    expect(renamed[2]).toBe(other)
    // Nothing to rename: the same array, so the screen does not render again.
    expect(withCurrentMultiplayerGiftNames(events, lobbySnapshot([gift('g1', memberGift.createdAt, { payerName: 'Ana', recipientName: 'Bia' })]))).toBe(events)
    expect(withCurrentMultiplayerGiftNames(events, lobbySnapshot())).toBe(events)
    expect(withCurrentMultiplayerGiftNames(events, null)).toBe(events)
  })

  it('renames a gift notice already in the chat when the payer or the recipient gets a name reset', async () => {
    const earlier = gift('g1', '2026-09-23T11:56:00.000Z')
    const { push } = await joinRoom(lobbySnapshot([earlier]))
    fireEvent.click(screen.getByRole('button', { name: /^Chat/i }))
    const chat = screen.getByRole('region', { name: /Room chat/i })
    expect(within(chat).getByText('Host gifted Patron to Lia')).toBeTruthy()

    // The payer was reset: the seat and the notice of the next snapshot carry the new name.
    const afterPayer = lobbySnapshot().players.map((player) => player.id === 'p1' ? { ...player, display_name: 'Jogador0A1B2C3D4E5F6A7B' } : player)
    push(lobbySnapshot([gift('g1', earlier.at, { payerName: 'Jogador0A1B2C3D4E5F6A7B' })], afterPayer))
    expect(await within(chat).findByText('Jogador0A1B2C3D4E5F6A7B gifted Patron to Lia')).toBeTruthy()
    expect(within(chat).queryByText('Host gifted Patron to Lia')).toBeNull()

    // Then the recipient.
    const afterBoth = afterPayer.map((player) => player.id === 'p3' ? { ...player, display_name: 'Jogador9F8E7D6C5B4A3F2E' } : player)
    push(lobbySnapshot([gift('g1', earlier.at, { payerName: 'Jogador0A1B2C3D4E5F6A7B', recipientName: 'Jogador9F8E7D6C5B4A3F2E' })], afterBoth))
    expect(await within(chat).findByText('Jogador0A1B2C3D4E5F6A7B gifted Patron to Jogador9F8E7D6C5B4A3F2E')).toBeTruthy()
    // One notice, renamed in place: no second line and nothing counted as a new message.
    expect(within(chat).getAllByText('🎁 Gift')).toHaveLength(1)
    expect(within(chat).queryByText(/Host gifted|to Lia$/)).toBeNull()
    expect(screen.queryByLabelText(/new messages/)).toBeNull()
  })
})

describe('gift checkout inside the room', () => {
  it('opens the room modal, starts the PIX with the room context and reports the paid gift', async () => {
    const gtag = installGtag()
    await joinRoom(lobbySnapshot())

    fireEvent.click(screen.getByRole('button', { name: 'Actions for Rival' }))
    const sheet = await screen.findByRole('dialog', { name: 'Actions for Rival' })
    fireEvent.click(within(sheet).getByRole('button', { name: '🎁 Gift Member · R$12' }))

    const modal = await screen.findByRole('dialog', { name: 'Gift for Rival' })
    expect(screen.queryByRole('dialog', { name: 'Actions for Rival' })).toBeNull()
    expect(within(modal).getByText('When the payment clears, the room chat announces the gift.')).toBeTruthy()
    fireEvent.change(within(modal).getByLabelText(/Note \(optional\)/), { target: { value: '  boa sorte  ' } })
    fireEvent.click(within(modal).getByRole('button', { name: 'Create PIX · R$12' }))

    await waitFor(() => expect(billingMocks.startCheckout).toHaveBeenCalledWith('gift-pix', {
      recipient: RIVAL_KEY,
      message: 'boa sorte',
      context: { roomCode: 'ABC123' },
      owner: expect.objectContaining({ userId: expect.any(String) }),
    }))
    await waitFor(() => expect(wooviMocks.create).toHaveBeenCalledWith({
      plan: 'gift-pix',
      attemptId: '00000000-0000-4000-8000-00000000b001',
      customer: undefined,
      recipient: RIVAL_KEY,
      message: 'boa sorte',
      context: { roomCode: 'ABC123' },
      owner: expect.objectContaining({ userId: expect.any(String) }),
    }))
    // A one-off gift opens the QR code at once, never the PIX Automático form.
    expect(within(modal).queryByText('Details for Automatic PIX')).toBeNull()
    expect(gtag).toHaveBeenCalledWith('event', 'gift_started', expect.objectContaining({
      tier: 'member', surface: 'multiplayer_gift',
    }))

    expect(await within(modal).findByText('Gift sent to Rival')).toBeTruthy()
    expect(gtag).toHaveBeenCalledWith('event', 'gift_paid', expect.objectContaining({
      tier: 'member', surface: 'multiplayer_gift',
    }))
    fireEvent.click(within(modal).getByRole('button', { name: 'Back to the room' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Gift for Rival' })).toBeNull())
    // A legacy room shows the notice from its next snapshot: nothing asks for it.
    expect(roomDo.giftSync).not.toHaveBeenCalled()
  })

  it('in a Durable Object room, the paid gift asks the room for its gifts (gift_sync), once, with the room code', async () => {
    roomDo.on = true
    const base = lobbySnapshot()
    await joinRoom({ ...base, room: { ...base.room, code: 'ABC2345' } })
    fireEvent.click(screen.getByRole('button', { name: 'Actions for Rival' }))
    const sheet = await screen.findByRole('dialog', { name: 'Actions for Rival' })
    fireEvent.click(within(sheet).getByRole('button', { name: '🎁 Gift Member · R$12' }))
    const modal = await screen.findByRole('dialog', { name: 'Gift for Rival' })
    fireEvent.click(within(modal).getByRole('button', { name: 'Create PIX · R$12' }))
    await waitFor(() => expect(billingMocks.startCheckout).toHaveBeenCalledWith('gift-pix', expect.objectContaining({ context: { roomCode: 'ABC2345' } })))
    expect(await within(modal).findByText('Gift sent to Rival')).toBeTruthy()
    await waitFor(() => expect(roomDo.giftSync).toHaveBeenCalledWith('ABC2345'))
    expect(roomDo.giftSync).toHaveBeenCalledTimes(1)
  })

  it('keeps the gift actions away from a host without the PIX gift checkout', async () => {
    runtime.woovi = false
    await joinRoom(lobbySnapshot())
    fireEvent.click(screen.getByRole('button', { name: 'Actions for Rival' }))
    const sheet = await screen.findByRole('dialog', { name: 'Actions for Rival' })
    expect(within(sheet).queryByRole('button', { name: /Gift Member/ })).toBeNull()
  })
})

// The room card of a Patrono is where another player sees what the tier gives. A viewer who is not
// a Patrono gets one line that says so and a way to the Patrono section of the plans page.
describe('the Patrono call on the room card of a Patrono', () => {
  const patronSeat = (extra: Partial<MultiplayerPlayer> = {}) =>
    seat('p3', 3, 'Lia', { user_key: LIA_KEY, is_member: true, is_patron: true, ...extra })
  const line = '💠 Lia is a Patron: crest, stadium, room entrance and animated frames.'

  function renderCard(options: {
    target?: MultiplayerPlayer
    viewer?: Partial<AuthValue>
    viewerPlayerId?: string | null
    onPatronOffer?: (() => void) | null
    held?: boolean
    onClose?: () => void
    onGift?: (tier: 'member' | 'patron') => void
  } = {}) {
    return render(card(options))
  }
  function card(options: Parameters<typeof renderCard>[0] = {}) {
    const auth = authValue(options.viewer)
    return (
      <AuthCtx.Provider value={auth}>
        <PlayerActionsSheet
          userId={auth.userId}
          session={null}
          roomCode="ABC123"
          target={options.target ?? patronSeat()}
          header={<strong>{(options.target ?? patronSeat()).display_name}</strong>}
          canAdmin={false}
          viewerPlayerId={options.viewerPlayerId === undefined ? 'p1' : options.viewerPlayerId}
          onGift={options.onGift}
          onPatronOffer={options.onPatronOffer === null ? undefined : options.onPatronOffer ?? (() => {})}
          patronOfferHeld={options.held}
          onClose={options.onClose ?? (() => {})}
          onSnapshot={() => {}}
          onMuteChange={() => {}}
        />
      </AuthCtx.Provider>
    )
  }
  const call = () => screen.queryByRole('button', { name: 'See how to get it' })
  const section = () => document.querySelector('.player-actions-patron')

  beforeEach(() => {
    // The website with the PIX rails: the plans page has a Patrono section.
    runtime.billing = true
  })

  it('tells a viewer who is not a Patrono what they are looking at, above the medals', () => {
    renderCard()

    expect(screen.getByText(line).closest('.player-actions-section')).toBe(section())
    expect(call()?.closest('.player-actions-section')).toBe(section())
    expect(call()?.className).toBe('btn mini')
    const head = document.querySelector('.player-actions-head') as HTMLElement
    const medals = document.querySelector('.player-actions-medals') as HTMLElement
    expect(head.compareDocumentPosition(section()!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(section()!.compareDocumentPosition(medals) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('says it in Portuguese and Spanish', () => {
    setLang('pt')
    const portuguese = renderCard()
    expect(screen.getByText('💠 Lia é Patrono: escudo, estádio, entrada na sala e molduras animadas.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Ver como ter' })).toBeTruthy()
    portuguese.unmount()
    setLang('es')
    renderCard()
    expect(screen.getByText('💠 Lia es Patrono: escudo, estadio, entrada a la sala y marcos animados.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Ver cómo tenerlo' })).toBeTruthy()
  })

  it.each([
    ['a free account', { paid: false }],
    ['a member', { paid: true }],
    ['a visitor without an account', { userId: null, email: null, isRegistered: false }],
  ] as const)('shows the call to %s', (_who, viewer) => {
    renderCard({ viewer })
    expect(screen.getByText(line)).toBeTruthy()
    expect(call()).toBeTruthy()
  })

  it('shows nothing to a Patrono, on a card that is not of a Patrono, on the own card or without a way to the page', () => {
    const cases: [string, Parameters<typeof renderCard>[0]][] = [
      ['a Patrono viewer', { viewer: { paid: true, patron: true } }],
      ['a member target', { target: seat('p3', 3, 'Lia', { user_key: LIA_KEY, is_member: true }) }],
      ['a free target', { target: seat('p2', 2, 'Rival', { user_key: RIVAL_KEY }) }],
      ['the own card', { target: patronSeat({ id: 'p1' }), viewerPlayerId: 'p1' }],
      ['no callback', { onPatronOffer: null }],
    ]
    for (const [name, options] of cases) {
      const view = renderCard(options)
      expect(section(), name).toBeNull()
      expect(call(), name).toBeNull()
      expect(screen.queryByText(/is a Patron:/), name).toBeNull()
      // The card itself is on screen.
      expect(screen.getByRole('heading', { name: 'Medals' }), name).toBeTruthy()
      view.unmount()
    }
  })

  it('shows nothing where the plans page has no Patrono section', () => {
    runtime.billing = false
    renderCard()
    expect(section()).toBeNull()
    expect(call()).toBeNull()
  })

  it('waits for the session of the viewer: nothing while the account is still loading', () => {
    // Until the session resolves a Patrono reads as "not a Patrono".
    const loading = renderCard({ viewer: { ready: false } })
    expect(section()).toBeNull()
    expect(call()).toBeNull()
    expect(screen.getByRole('heading', { name: 'Medals' })).toBeTruthy()
    loading.unmount()
    renderCard({ viewer: { ready: true } })
    expect(call()).toBeTruthy()
  })

  it('waits for the profile of the viewer: a Patrono who reloads the room never sees the call', () => {
    // A reload: the session is back and the profile read has not answered. Until it does, the
    // account reads as a free one (`paid` and `patron` false), whoever it is.
    const pending = { ready: true, paidResolved: false, paid: false, patron: false }
    const patron = renderCard({ viewer: pending })
    expect(section()).toBeNull()
    expect(call()).toBeNull()
    expect(screen.queryByText(line)).toBeNull()
    // The card itself is on screen.
    expect(screen.getByRole('heading', { name: 'Medals' })).toBeTruthy()
    // The profile answers: the viewer is a Patrono. Nothing showed, and nothing shows.
    patron.rerender(card({ viewer: { paidResolved: true, paid: true, patron: true } }))
    expect(section()).toBeNull()
    expect(call()).toBeNull()
    patron.unmount()

    // The same wait for an account that is not a Patrono: the line and the button come together
    // when the profile answers.
    for (const answer of [{ paid: false }, { paid: true }]) {
      const view = renderCard({ viewer: pending })
      expect(section()).toBeNull()
      expect(call()).toBeNull()
      view.rerender(card({ viewer: { paidResolved: true, ...answer } }))
      expect(screen.getByText(line).closest('.player-actions-section')).toBe(section())
      expect(call()).toBeTruthy()
      view.unmount()
    }
  })

  it('keeps the line and drops the button while the draft or the match is running', () => {
    const running = renderCard({ held: true })
    expect(screen.getByText(line).closest('.player-actions-section')).toBe(section())
    expect(call()).toBeNull()
    expect(section()!.querySelector('button')).toBeNull()
    running.unmount()

    renderCard({ held: false })
    expect(screen.getByText(line)).toBeTruthy()
    expect(call()).toBeTruthy()
  })

  it.each([
    ['en', 'See how to get it', line],
    ['pt', 'Ver como ter', '💠 Lia é Patrono: escudo, estádio, entrada na sala e molduras animadas.'],
    ['es', 'Ver cómo tenerlo', '💠 Lia es Patrono: escudo, estadio, entrada a la sala y marcos animados.'],
  ] as const)('describes the button by the line above it (%s)', (lang, label, hint) => {
    setLang(lang)
    renderCard()
    const button = screen.getByRole('button', { name: label })
    const describedBy = button.getAttribute('aria-describedby')
    expect(describedBy).toBeTruthy()
    const described = document.getElementById(describedBy as string)
    expect(described?.className).toBe('player-actions-hint')
    expect(described?.textContent).toBe(hint)
  })

  it('reports the tap, closes the card and opens the offer', () => {
    const gtag = installGtag()
    const order: string[] = []
    const onClose = vi.fn(() => { order.push('close') })
    const onPatronOffer = vi.fn(() => { order.push('offer') })
    renderCard({ onClose, onPatronOffer })

    fireEvent.click(call() as HTMLElement)
    expect(order).toEqual(['close', 'offer'])
    const clicks = gtag.mock.calls.filter(([, name]) => name === 'membership_cta_clicked').map(([, , payload]) => payload)
    expect(clicks).toHaveLength(1)
    expect(clicks[0]).toMatchObject({ surface: 'patron_room_card', action: 'see_patron' })
  })

  it('shows the call on a card where gifts are sold: a Patrono gets no gift, so the two never meet', () => {
    renderCard({ onGift: vi.fn() })
    expect(screen.queryByRole('heading', { name: 'Gift' })).toBeNull()
    expect(call()).toBeTruthy()
  })

  it('leads from a seat of the room to the plans page by the patron_room_card surface', async () => {
    const onUpsell = vi.fn()
    const players = lobbySnapshot().players.map((player) => player.id === 'p3' ? patronSeat() : player)
    await joinRoom(lobbySnapshot(undefined, players), authValue(), onUpsell)

    fireEvent.click(screen.getByRole('button', { name: 'Actions for Lia' }))
    const sheet = await screen.findByRole('dialog', { name: 'Actions for Lia' })
    expect(within(sheet).getByText(line)).toBeTruthy()
    fireEvent.click(within(sheet).getByRole('button', { name: 'See how to get it' }))

    expect(onUpsell).toHaveBeenCalledTimes(1)
    expect(onUpsell).toHaveBeenCalledWith('patron_room_card')
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Actions for Lia' })).toBeNull())

    // The card of a player who is not a Patrono has no call.
    fireEvent.click(screen.getByRole('button', { name: 'Actions for Rival' }))
    const other = await screen.findByRole('dialog', { name: 'Actions for Rival' })
    expect(within(other).queryByRole('button', { name: 'See how to get it' })).toBeNull()
  })

  it('takes the button off an open card when the draft starts, and gives it back on the results', async () => {
    const onUpsell = vi.fn()
    const players = lobbySnapshot().players.map((player) => player.id === 'p3' ? patronSeat() : player)
    const lobby = lobbySnapshot(undefined, players)
    const room = await joinRoom(lobby, authValue(), onUpsell)

    fireEvent.click(screen.getByRole('button', { name: 'Actions for Lia' }))
    const sheet = () => screen.getByRole('dialog', { name: 'Actions for Lia' })
    await screen.findByRole('dialog', { name: 'Actions for Lia' })
    expect(within(sheet()).getByRole('button', { name: 'See how to get it' })).toBeTruthy()

    // Leaving the room now could cost the seat: the card says what a Patrono has and no more.
    for (const status of ['drafting', 'ready', 'live'] as const) {
      await room.push({ ...lobby, room: { ...lobby.room, status } })
      expect(within(sheet()).getByText(line), status).toBeTruthy()
      expect(within(sheet()).queryByRole('button', { name: 'See how to get it' }), status).toBeNull()
    }

    // The room is over, and this screen still plays the broadcast of its last round.
    const lastRound = (createdAt: string): MultiplayerSnapshot => ({
      ...lobby,
      room: {
        ...lobby.room,
        status: 'finished',
        current_round: 1,
        live_state: {
          roundNumber: 1,
          label: 'Final',
          createdAt,
          status: 'complete',
          phase: 'knockout',
          speed: 'normal',
          tournamentComplete: true,
          fixtures: [{
            id: 'r1-m1', homePlayerId: 'p1', awayPlayerId: 'p3', homeName: 'Host', awayName: 'Lia',
            homeGoals: 0, awayGoals: 1, events: [{ minute: 80, team: 'away', scorer: 'Striker' }],
            winnerPlayerId: 'p3', note: null,
          }],
          readyPlayerIds: [],
          eliminatedPlayerIds: ['p1'],
        },
      },
    })
    await room.push(lastRound(new Date().toISOString()))
    expect(within(sheet()).getByText(line)).toBeTruthy()
    expect(within(sheet()).queryByRole('button', { name: 'See how to get it' })).toBeNull()

    // The results: the round has played to the end.
    await room.push(lastRound(new Date(Date.now() - 60 * 60 * 1000).toISOString()))
    fireEvent.click(within(sheet()).getByRole('button', { name: 'See how to get it' }))
    expect(onUpsell).toHaveBeenCalledTimes(1)
    expect(onUpsell).toHaveBeenCalledWith('patron_room_card')
  })

  it('shows the button in a room that ended without a round on screen', async () => {
    const players = lobbySnapshot().players.map((player) => player.id === 'p3' ? patronSeat() : player)
    const lobby = lobbySnapshot(undefined, players)
    const room = await joinRoom(lobby, authValue(), vi.fn())
    fireEvent.click(screen.getByRole('button', { name: 'Actions for Lia' }))
    await screen.findByRole('dialog', { name: 'Actions for Lia' })

    // A room the server closed before any round: nothing plays here, so nothing is lost by leaving.
    await room.push({ ...lobby, room: { ...lobby.room, status: 'finished', live_state: null } })
    const sheet = screen.getByRole('dialog', { name: 'Actions for Lia' })
    expect(within(sheet).getByRole('button', { name: 'See how to get it' })).toBeTruthy()
  })

  it('has no call in a room whose host screen cannot open the plans page', async () => {
    const players = lobbySnapshot().players.map((player) => player.id === 'p3' ? patronSeat() : player)
    await joinRoom(lobbySnapshot(undefined, players))

    fireEvent.click(screen.getByRole('button', { name: 'Actions for Lia' }))
    const sheet = await screen.findByRole('dialog', { name: 'Actions for Lia' })
    expect(within(sheet).queryByRole('button', { name: 'See how to get it' })).toBeNull()
    expect(within(sheet).queryByText(line)).toBeNull()
  })
})
