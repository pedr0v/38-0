// @vitest-environment jsdom
//
// The ad unit of a room, and of the XI draft, when the window crosses 1024px. Beside the side rail
// the room is laid out in columns (another tree than the room of the site) and the draft has its
// unit in the side column, so the crossing mounts the unit again: on the site every mount is a new
// request to AdSense. A unit is of the page that mounted it, by the rule of the Home and of the
// lobby (`useShellPageUnits`): none on the other side of 1024px, and none for good once the window
// stayed there. Each stage of a room (the waiting room, the XI draft, the room from its first
// round on) is a page of its own. The phone shell (up to 640px) makes the waiting room and the XI
// draft a segment of the room, so 640px mounts them again too, and takes the unit at once. The
// count of requests in a browser is in the PR.
import './dom-setup'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AppShellProvider, RAIL_SWAP_SETTLE_MS } from '../src/appShell'
import { AuthCtx, type AuthValue } from '../src/authContext'
import { grantChatConsent } from '../src/chatModeration'
import { eligibleSlotsFor, pickPlayer, potPicksFor, startDraft, type DraftState } from '../src/engine/draft'
import { mulberry32 } from '../src/engine/rng'
import type { XIEntry } from '../src/engine/sim'
import { setLang } from '../src/i18n'
import type { MultiplayerSession, MultiplayerSnapshot } from '../src/multiplayer'
import type { RoomConnectionHandlers } from '../src/multiplayerClient'
import { Draft } from '../src/screens/Draft'
import { Multiplayer } from '../src/screens/Multiplayer'
import { resetServerClock } from '../src/serverClock'
import { F433, POOLS } from './harness'
import { SEASON_7_EVE, openSeason7, setCreateLockClock } from './season7'

const room = vi.hoisted(() => ({
  request: vi.fn(),
  handlers: null as RoomConnectionHandlers | null,
  sessions: new Map<string, { roomCode: string; playerId: string; playerToken: string }>(),
}))
// Every ad unit that mounts: on the site each one is a request.
const units = vi.hoisted(() => ({ mounted: [] as string[] }))

vi.mock('@capacitor/app', () => ({ App: { addListener: vi.fn(async () => ({ remove: async () => {} })) } }))
vi.mock('../src/lib/supabase', () => ({ getSupabase: vi.fn(async () => null) }))
vi.mock('../src/components/PaperInsert', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/components/PaperInsert')>()
  const React = await import('react')
  type Props = Parameters<typeof actual.PaperInsert>[0]
  return {
    ...actual,
    PaperInsert: (props: Props) => {
      React.useEffect(() => { units.mounted.push(props.className ?? '') }, [props.className])
      return React.createElement('div', { className: `ad-slot ${props.className ?? ''}` })
    },
  }
})
vi.mock('../src/multiplayerClient', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/multiplayerClient')>()),
  multiplayerRequest: room.request,
  fetchMyMultiplayerRooms: vi.fn(async () => ({ ok: true, rooms: [] })),
  clearMultiplayerSessions: vi.fn(() => room.sessions.clear()),
  loadMultiplayerSessions: vi.fn(() => Array.from(room.sessions.values())),
  loadMultiplayerSession: vi.fn((code: string) => room.sessions.get(code.toUpperCase()) ?? null),
  removeMultiplayerSession: vi.fn((code: string) => room.sessions.delete(code.toUpperCase())),
  saveMultiplayerSession: vi.fn((session: MultiplayerSession) => room.sessions.set(session.roomCode.toUpperCase(), session)),
  connectMultiplayerRoom: vi.fn(async (_options: unknown, handlers: RoomConnectionHandlers) => {
    room.handlers = handlers
    return { refresh: () => {}, flushChat: () => {}, recover: () => {}, dispose: () => {} }
  }),
}))
vi.mock('../src/friends', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/friends')>()),
  fetchFriendsOverview: vi.fn(async () => ({ ok: true, me: { userKey: 'a'.repeat(64) }, friends: [], incoming: [], outgoing: [], blocked: [] })),
  watchDmInvalidations: vi.fn(() => () => {}),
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

const SESSION = { roomCode: 'ABC123', playerId: 'p1', playerToken: 'token-1' }

const xi = (): XIEntry[] => ['GOL', 'LD', 'ZAG', 'ZAG', 'LE', 'VOL', 'MEI', 'MEI', 'PD', 'CA', 'PE']
  .map((pos, index) => ({ pos, name: `Player ${index + 1}`, overall: 82 })) as XIEntry[]

function authValue(): AuthValue {
  return {
    ready: true, paidResolved: true, membershipReady: true, session: null, userId: 'user-1', email: 'player@test.local',
    isRegistered: true, paid: false, renewsAt: null, patron: false, lifetimeMember: false, lifetimePatron: false,
    provider: null, subscriptionActive: false, discordId: null, displayName: 'Host', displayNameChangedAt: null,
    favoriteClub: null, favoriteClubPrompted: true, cloudEnabled: true,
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
  } as AuthValue
}

// The private World Cup room of tests/desktop-shell-room.test.tsx: Host (the viewer, p1) hosts it.
// `hostDrafting` keeps the viewer in the middle of the XI draft.
function roomSnapshot(status: 'lobby' | 'drafting' | 'live', { hostDrafting = false } = {}): MultiplayerSnapshot {
  const now = new Date().toISOString()
  const player = (id: string, slot: number, name: string) => {
    const drafted = status !== 'lobby' && !(hostDrafting && id === 'p1')
    return {
      id, room_id: 'room-1', user_key: null, slot_number: slot, display_name: name,
      draft_status: drafted ? 'confirmed' as const : 'drafting' as const,
      picks_count: drafted ? 11 : 0, average: drafted ? 82 : null, xi: drafted ? xi() : null,
      confirmed_at: drafted ? now : null, joined_at: now, last_seen_at: now,
    }
  }
  return {
    room: {
      id: 'room-1', code: 'ABC123', visibility: 'private', competition: 'worldcup', league: 'selecoes', mode: 'worldcup',
      capacity: 4, status, seed: 123, host_player_id: 'p1',
      current_round: status === 'live' ? 4 : 0,
      live_state: status === 'live' ? {
        roundNumber: 5, label: 'Oitavas', createdAt: '2026-07-02T10:00:00.000Z', status: 'complete', phase: 'knockout', speed: 'normal',
        fixtures: [{ id: 'r5-m1', homePlayerId: 'p1', awayPlayerId: 'p2', homeName: 'Host', awayName: 'Rival', homeGoals: 1, awayGoals: 0, events: [], winnerPlayerId: 'p1', note: null }],
        readyPlayerIds: [], eliminatedPlayerIds: [],
      } : null,
      settings: status === 'lobby' ? { lobbyReadyAt: now } : null,
      created_at: now, updated_at: now, started_at: status !== 'lobby' ? now : null,
    },
    players: [player('p1', 1, 'Host'), player('p2', 2, 'Rival'), player('p3', 3, 'Lia')],
  } as MultiplayerSnapshot
}

// The two sides of 1024px with `desktop_shell` on: the shell with its rail, and the site. Under
// 640px with `mobile_web_shell` on: the shell of a phone.
type Side = 'rail' | 'site' | 'phone'

const roomTree = (side: Side) => (
  <AppShellProvider value={side !== 'site'} rail={side === 'rail'}>
    <div className={side === 'rail' ? 'app app-shell-on app-shell-rail' : side === 'phone' ? 'app app-shell-on' : 'app'}>
      <AuthCtx.Provider value={authValue()}>
        <Multiplayer initialCode={null} onBack={() => {}} onSignIn={() => {}} />
      </AuthCtx.Provider>
    </div>
  </AppShellProvider>
)

/** Joins the room by its code: through the code sheet in the shell, the code box on the site. */
async function enterRoom(snapshot: MultiplayerSnapshot, side: Side = 'rail') {
  room.request.mockImplementation(async (action: string) => {
    if (action === 'join_room') return { ok: true, snapshot, session: SESSION }
    if (action === 'list_public') return { ok: true, rooms: [], activeRooms: [] }
    return { ok: true }
  })
  const view = render(roomTree(side))
  if (side !== 'site') fireEvent.click(await screen.findByRole('button', { name: 'I have a code' }))
  fireEvent.change(await screen.findByLabelText('Room code'), { target: { value: 'ABC123' } })
  fireEvent.click(screen.getByRole('button', { name: 'Join room' }))
  await waitFor(() => expect(document.querySelector('.multiplayer-screen.room-edition')).not.toBeNull())
  await waitFor(() => expect(room.handlers).not.toBeNull())
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
  // The window crosses a cut: App gives the screen the other shell, and the screen stays mounted.
  const cross = (next: Side) => view.rerender(roomTree(next))
  return { ...view, cross }
}

// The units the room asked for. Those of the lobby the player came through (`mpl-insert`) are not its own.
// A unit is counted in a passive effect, as the real one asks AdSense in one. The draft of a room
// mounts when its squads load, in a commit outside `act`, and React runs the effects of that commit
// in a later task: the count is waited for there, never read right after the unit shows in the DOM.
const asked = () => units.mounted.filter((name) => !name.startsWith('mpl-insert'))
const onView = () => [...document.querySelectorAll('.ad-slot')].map((node) => node.className.replace('ad-slot ', ''))
const inColumns = () => document.querySelector('.room-cols') !== null
// A room loads on real timers; only the wait of the rule runs on the fake clock.
const clock = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
const stay = (ms: number) => act(() => { vi.advanceTimersByTime(ms) })
// The run of the QA card: there and back with a stay on each side, then a round trip of 150 ms.
function qaRun(cross: (side: Side) => void, from: Side = 'rail', other: Side = from === 'rail' ? 'site' : 'rail') {
  cross(other)
  stay(1500)
  cross(from)
  stay(1500)
  cross(other)
  stay(150)
  cross(from)
  stay(1500)
}

beforeEach(() => {
  setLang('en')
  localStorage.clear()
  sessionStorage.clear()
  grantChatConsent('user-1')
  resetServerClock()
  history.replaceState(null, '', '/multi')
  room.request.mockReset()
  room.handlers = null
  room.sessions.clear()
  units.mounted = []
  Object.defineProperty(window.HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() })
})
beforeEach(openSeason7)
beforeEach(() => setCreateLockClock(SEASON_7_EVE))
afterEach(() => {
  vi.useRealTimers()
  cleanup()
  setCreateLockClock(null)
})

describe('the unit of a room when the window crosses 1024px', () => {
  it('requests the unit of the waiting room once in the run of the QA card', async () => {
    const view = await enterRoom(roomSnapshot('lobby'))
    await waitFor(() => expect(asked()).toEqual(['insert-multiplayer-lobby']))
    expect(document.querySelector('.room-cols > .room-cols-insert > .insert-multiplayer-lobby')).not.toBeNull()
    clock()
    view.cross('site')
    // The room of the site, mounted again, and no unit in it.
    expect(inColumns()).toBe(false)
    expect(document.querySelector('.multiplayer-screen.room-edition.is-waiting .player-grid')).not.toBeNull()
    expect(onView()).toEqual([])
    stay(1500)
    view.cross('rail')
    // Back beside the rail the window had stayed away: no unit, and no empty block for it in the columns.
    expect(inColumns()).toBe(true)
    expect(document.querySelector('.room-cols-insert')).toBeNull()
    expect(onView()).toEqual([])
    stay(1500)
    view.cross('site')
    stay(150)
    view.cross('rail')
    stay(1500)
    expect(onView()).toEqual([])
    expect(asked()).toEqual(['insert-multiplayer-lobby'])
  })

  it('gives the unit back after a window that crossed for a moment, and counts no stay from it', async () => {
    const view = await enterRoom(roomSnapshot('lobby'))
    await waitFor(() => expect(asked()).toHaveLength(1))
    clock()
    view.cross('site')
    expect(onView()).toEqual([])
    stay(RAIL_SWAP_SETTLE_MS - 1)
    view.cross('rail')
    // The room beside the rail is mounted again: its unit is a second request, the one this rule allows.
    expect(onView()).toEqual(['insert-multiplayer-lobby'])
    stay(5000)
    expect(onView()).toEqual(['insert-multiplayer-lobby'])
    expect(asked()).toEqual(['insert-multiplayer-lobby', 'insert-multiplayer-lobby'])
  })

  it('keeps the unit to the room of the site when that is the one that mounted it', async () => {
    const view = await enterRoom(roomSnapshot('lobby'), 'site')
    await waitFor(() => expect(asked()).toEqual(['insert-multiplayer-lobby']))
    expect(inColumns()).toBe(false)
    clock()
    qaRun(view.cross, 'site')
    expect(inColumns()).toBe(false)
    expect(onView()).toEqual([])
    expect(asked()).toHaveLength(1)
  })

  it('requests the unit of the room draft once, in the side column the draft fills', async () => {
    const view = await enterRoom(roomSnapshot('drafting', { hostDrafting: true }))
    await waitFor(() => expect(document.querySelector('.room-draft-side .draft-side > .insert-draft')).not.toBeNull(), { timeout: 10_000 })
    await waitFor(() => expect(asked()).toEqual(['insert-draft']))
    clock()
    view.cross('site')
    // The draft of the site, mounted again with the room: the album and the line-up, and no unit.
    expect(document.querySelector('.multiplayer-draft .draft-screen .album-page')).not.toBeNull()
    expect(document.querySelector('.multiplayer-draft .draft-screen .lineup-panel')).not.toBeNull()
    expect(onView()).toEqual([])
    stay(1500)
    view.cross('rail')
    // The side column keeps the pitch card, without the unit under it.
    expect([...document.querySelector('.room-draft-side .draft-side')!.children].map((node) => node.classList[0])).toEqual(['draft-side-track'])
    expect(document.querySelectorAll('.room-draft-side .pitch-slot')).toHaveLength(11)
    stay(1500)
    view.cross('site')
    stay(150)
    view.cross('rail')
    stay(1500)
    expect(onView()).toEqual([])
    expect(asked()).toEqual(['insert-draft'])
  }, 20_000)

  it('requests the unit of a running room once', async () => {
    const view = await enterRoom(roomSnapshot('live'))
    await waitFor(() => expect(asked()).toEqual(['insert-multiplayer-rail']))
    expect(document.querySelector('.room-cols-main .multiplayer-room-grid > .insert-multiplayer-rail')).not.toBeNull()
    // The table under the matches comes before the unit, and mounts no unit of its own.
    expect(document.querySelector('.room-cols-main .multiplayer-room-grid > .room-championship > .room-table-section')).not.toBeNull()
    clock()
    qaRun(view.cross)
    expect(document.querySelector('.room-cols-main .multiplayer-room-grid')).not.toBeNull()
    expect(onView()).toEqual([])
    expect(asked()).toEqual(['insert-multiplayer-rail'])
  })

  it('starts over at the next stage of the room, at the side the window is on then', async () => {
    const view = await enterRoom(roomSnapshot('lobby'))
    await waitFor(() => expect(asked()).toEqual(['insert-multiplayer-lobby']))
    clock()
    view.cross('site')
    stay(RAIL_SWAP_SETTLE_MS)
    expect(onView()).toEqual([])
    // The tournament starts under 1024px: the room of the rounds is a new page, with its own unit.
    act(() => { room.handlers!.onSnapshot(roomSnapshot('live')) })
    expect(document.querySelector('.multiplayer-screen.room-edition.is-playing')).not.toBeNull()
    expect(onView()).toEqual(['insert-multiplayer-rail'])
    stay(5000)
    expect(onView()).toEqual(['insert-multiplayer-rail'])
    expect(asked()).toEqual(['insert-multiplayer-lobby', 'insert-multiplayer-rail'])
  })

  it('leaves the room of the site alone while the window never has the rail', async () => {
    const view = await enterRoom(roomSnapshot('lobby'), 'site')
    await waitFor(() => expect(asked()).toHaveLength(1))
    const unit = document.querySelector('.insert-multiplayer-lobby')
    clock()
    // `desktop_shell` off: every width is the site.
    view.cross('site')
    stay(5000)
    view.cross('site')
    expect(document.querySelector('.insert-multiplayer-lobby')).toBe(unit)
    expect(asked()).toHaveLength(1)
  })
})

describe('the unit of a room when the window crosses 640px', () => {
  // In the phone shell the stage of the room is the panel of its first segment.
  const inSegment = () => document.querySelector('.room-seg-panel') !== null

  it('requests the unit of the waiting room once in the run of the QA card, from either side', async () => {
    const view = await enterRoom(roomSnapshot('lobby'), 'site')
    await waitFor(() => expect(asked()).toEqual(['insert-multiplayer-lobby']))
    clock()
    view.cross('phone')
    // The waiting room of a phone, mounted again in its segment, and no unit in it.
    expect(inSegment()).toBe(true)
    expect(document.querySelector('.room-seg-panel .player-grid')).not.toBeNull()
    expect(onView()).toEqual([])
    stay(1500)
    view.cross('site')
    expect(inSegment()).toBe(false)
    expect(onView()).toEqual([])
    stay(1500)
    view.cross('phone')
    stay(150)
    view.cross('site')
    stay(1500)
    expect(onView()).toEqual([])
    expect(asked()).toEqual(['insert-multiplayer-lobby'])
    cleanup()

    units.mounted = []
    room.handlers = null
    vi.useRealTimers()
    const phone = await enterRoom(roomSnapshot('lobby'), 'phone')
    await waitFor(() => expect(asked()).toEqual(['insert-multiplayer-lobby']))
    expect(document.querySelector('.room-seg-panel .insert-multiplayer-lobby')).not.toBeNull()
    clock()
    qaRun(phone.cross, 'phone', 'site')
    expect(inSegment()).toBe(true)
    expect(onView()).toEqual([])
    expect(asked()).toEqual(['insert-multiplayer-lobby'])
  })

  it('gives no unit back after a round trip of a moment: 640px waits for nothing', async () => {
    const view = await enterRoom(roomSnapshot('lobby'), 'site')
    await waitFor(() => expect(asked()).toHaveLength(1))
    clock()
    view.cross('phone')
    view.cross('site')
    stay(5000)
    expect(onView()).toEqual([])
    expect(asked()).toEqual(['insert-multiplayer-lobby'])
  })

  it('requests the unit of the room draft once', async () => {
    const view = await enterRoom(roomSnapshot('drafting', { hostDrafting: true }), 'site')
    await waitFor(() => expect(document.querySelector('.multiplayer-draft .draft-screen > .insert-draft')).not.toBeNull(), { timeout: 10_000 })
    await waitFor(() => expect(asked()).toEqual(['insert-draft']))
    clock()
    view.cross('phone')
    // The draft of the shell, mounted again with its segment: the tray with the pitch, and no unit.
    expect(document.querySelector('.room-seg-panel .draft-screen.has-tray')).not.toBeNull()
    expect(document.querySelectorAll('.draft-tray .pitch-slot')).toHaveLength(11)
    expect(onView()).toEqual([])
    stay(1500)
    view.cross('site')
    expect(document.querySelector('.multiplayer-draft .draft-screen .lineup-panel')).not.toBeNull()
    expect(onView()).toEqual([])
    stay(1500)
    view.cross('phone')
    stay(150)
    view.cross('site')
    stay(1500)
    expect(onView()).toEqual([])
    expect(asked()).toEqual(['insert-draft'])
  }, 20_000)

  it('leaves the unit of a running room where it is: the phone shell keeps the tree of the site there', async () => {
    const view = await enterRoom(roomSnapshot('live'), 'site')
    await waitFor(() => expect(asked()).toEqual(['insert-multiplayer-rail']))
    const unit = document.querySelector('.insert-multiplayer-rail')
    clock()
    qaRun(view.cross, 'site', 'phone')
    view.cross('phone')
    stay(5000)
    expect(document.querySelector('.insert-multiplayer-rail')).toBe(unit)
    expect(asked()).toEqual(['insert-multiplayer-rail'])
  })

  it('keeps that unit where it is with the table under the matches of the phone: the same node, one request', async () => {
    const view = await enterRoom(roomSnapshot('live'), 'phone')
    await waitFor(() => expect(asked()).toEqual(['insert-multiplayer-rail']))
    const unit = document.querySelector('.insert-multiplayer-rail')
    const table = () => document.querySelector('.multiplayer-room-grid > .room-championship > .room-table-section')
    // The table sits under the matches, and the unit after it.
    expect(table()).not.toBeNull()
    expect(table()!.compareDocumentPosition(unit!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    clock()
    view.cross('site')
    // The site keeps the table in the first tab of the tournament.
    expect(table()).toBeNull()
    expect(document.getElementById('room-panel-table')!.hidden).toBe(false)
    expect(document.querySelector('.insert-multiplayer-rail')).toBe(unit)
    qaRun(view.cross, 'site', 'phone')
    expect(document.querySelector('.insert-multiplayer-rail')).toBe(unit)
    view.cross('phone')
    stay(5000)
    expect(table()).not.toBeNull()
    expect(document.querySelector('.insert-multiplayer-rail')).toBe(unit)
    expect(onView()).toEqual(['insert-multiplayer-rail'])
    expect(asked()).toEqual(['insert-multiplayer-rail'])
  })

  it('starts over at the next stage of the room', async () => {
    const view = await enterRoom(roomSnapshot('lobby'), 'site')
    await waitFor(() => expect(asked()).toEqual(['insert-multiplayer-lobby']))
    clock()
    view.cross('phone')
    expect(onView()).toEqual([])
    // The tournament starts in the phone shell: the room of the rounds is a new page, with its own unit.
    act(() => { room.handlers!.onSnapshot(roomSnapshot('live')) })
    expect(document.querySelector('.multiplayer-screen.room-edition.is-playing')).not.toBeNull()
    expect(onView()).toEqual(['insert-multiplayer-rail'])
    stay(5000)
    expect(asked()).toEqual(['insert-multiplayer-lobby', 'insert-multiplayer-rail'])
  })
})

// The draft alone, as a solo campaign draws it: the screen stays mounted at the crossing, and only
// its unit changes place (the side column beside the rail, after the line-up on the site).
describe('the unit of the XI draft when the window crosses 1024px', () => {
  function draftWith(picks: number): DraftState {
    let draft = startDraft(POOLS.english(), F433, mulberry32(42), 3, false, potPicksFor('roundRobin'))
    let guard = 0
    while (draft.picks.filter(Boolean).length < picks && guard++ < 80) {
      const fits = draft.current.players
        .map((player) => ({ player, slots: eligibleSlotsFor(player, draft) }))
        .filter((fit) => fit.slots.length > 0)
        .sort((a, b) => b.player.overall - a.player.overall)
      draft = pickPlayer(draft, fits[0].player, fits[0].slots[0])
    }
    return draft
  }

  function Host({ side, adUnits, inDialog }: { side: Side; adUnits?: boolean; inDialog?: boolean }) {
    const [draft, setDraft] = useState(() => draftWith(3))
    return (
      <AuthCtx.Provider value={authValue()}>
        <AppShellProvider value={side !== 'site'} rail={side === 'rail'}>
          <div className={side === 'rail' ? 'app app-shell-on app-shell-rail' : side === 'phone' ? 'app app-shell-on' : 'app'}>
            <Draft draft={draft} teamName="TEST XI" encyclopedia={false} onChange={setDraft} onDone={() => {}} adUnits={adUnits} inDialog={inDialog} />
          </div>
        </AppShellProvider>
      </AuthCtx.Provider>
    )
  }
  function renderDraft(side: Side, props: { adUnits?: boolean; inDialog?: boolean } = {}) {
    const view = render(<Host side={side} {...props} />)
    const cross = (next: Side, nextProps = props) => view.rerender(<Host side={next} {...nextProps} />)
    return { ...view, cross }
  }

  it('requests its unit once in the run of the QA card, and keeps the pitch card and the picks', () => {
    clock()
    const view = renderDraft('rail')
    expect(document.querySelector('.draft-side > .insert-draft')).not.toBeNull()
    expect(units.mounted).toEqual(['insert-draft'])
    view.cross('site')
    // The page of the site: the line-up with the three signings, the dock, and no unit after them.
    expect(document.querySelector('.draft-side')).toBeNull()
    expect(document.querySelectorAll('.lineup-panel .slot-name:not(.empty)')).toHaveLength(3)
    expect(onView()).toEqual([])
    stay(1500)
    view.cross('rail')
    expect([...document.querySelector('.draft-side')!.children].map((node) => node.classList[0])).toEqual(['draft-side-track'])
    stay(1500)
    view.cross('site')
    stay(150)
    view.cross('rail')
    stay(1500)
    expect(onView()).toEqual([])
    expect(units.mounted).toEqual(['insert-draft'])
  })

  it('gives the unit back after a window that crossed for a moment', () => {
    clock()
    const view = renderDraft('rail')
    view.cross('site')
    stay(RAIL_SWAP_SETTLE_MS - 1)
    view.cross('rail')
    stay(5000)
    expect(document.querySelector('.draft-side > .insert-draft')).not.toBeNull()
    expect(units.mounted).toEqual(['insert-draft', 'insert-draft'])
  })

  it('keeps the unit to the page of the site when the draft mounted there', () => {
    clock()
    const view = renderDraft('site')
    expect(document.querySelector('.draft-screen > .insert-draft')).not.toBeNull()
    qaRun(view.cross, 'site')
    expect(onView()).toEqual([])
    expect(units.mounted).toEqual(['insert-draft'])
  })

  it('takes the answer of a host that keeps the rule itself', () => {
    clock()
    // The host says no: no unit on either side, whatever the draft would answer.
    const view = renderDraft('rail', { adUnits: false })
    expect(onView()).toEqual([])
    view.cross('site', { adUnits: false })
    expect(onView()).toEqual([])
    // The host says yes after the window stayed away: the draft starts no rule of its own.
    stay(RAIL_SWAP_SETTLE_MS)
    view.cross('site', { adUnits: true })
    expect(onView()).toEqual(['insert-draft'])
    view.cross('rail', { adUnits: true })
    expect(document.querySelector('.draft-side > .insert-draft')).not.toBeNull()
  })

  it('leaves its unit where it is across 640px: the phone shell keeps it after the album, as the site does', () => {
    clock()
    const view = renderDraft('site')
    const unit = document.querySelector('.draft-screen > .insert-draft')
    expect(unit).not.toBeNull()
    qaRun(view.cross, 'site', 'phone')
    view.cross('phone')
    stay(5000)
    expect(document.querySelector('.draft-screen.has-tray')).not.toBeNull()
    expect(document.querySelector('.draft-screen > .insert-draft')).toBe(unit)
    expect(units.mounted).toEqual(['insert-draft'])
  })

  it('leaves the draft of a dialog alone: its unit has one place at every width', () => {
    clock()
    const view = renderDraft('rail', { inDialog: true })
    const unit = document.querySelector('.draft-screen > .insert-draft')
    expect(unit).not.toBeNull()
    view.cross('site')
    stay(RAIL_SWAP_SETTLE_MS)
    view.cross('rail')
    expect(document.querySelector('.draft-screen > .insert-draft')).toBe(unit)
    expect(units.mounted).toEqual(['insert-draft'])
  })
})
