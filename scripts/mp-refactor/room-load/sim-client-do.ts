// One simulated human seat of a Durable Object room, for the load driver of the new runtime
// (scripts/mp-refactor/room-load-do.mjs). Not part of the app. `tsc -b`
// typechecks it through tsconfig.scripts.json; the driver bundles it with esbuild and loads the
// bundle once per player, so every player has its own copy of the client modules (the socket
// table of src/mpRoomTransport.ts, the create memory of src/mpRoomApi.ts, the server clock).
//
// What is real and what is simulated:
// - Real: the way of the screens into a Durable Object room. Requests go through
//   src/multiplayerClient.ts (`multiplayerRequest`, `connectMultiplayerRoom`) with the client flag
//   `mp_room_do` on, so src/mpRoomRoute.ts sends them to src/mpRoomTransport.ts, which answers
//   them on the room's socket (src/mpRoomSocket.ts: hello, tickets, acks, ping, resync, reconnect)
//   and keeps the room from the welcome and the events (src/mpRoomView.ts). The draft progress
//   sync (src/multiplayerDraftSync.ts), the draft engine and every helper imported below are the
//   app's. With a real mp-api the ticket and the create are src/mpRoomApi.ts
//   (`requestMpRoomTicket`, `createMpRoom`).
// - Injected, through the transport's own seam (`setMpRoomTransportDepsForTests`): the account
//   (no Supabase client here: the driver hands the account id and its access token), the
//   WebSocket class (the driver's measured one, see `measuredSocketCtor` in room-load-do.mjs),
//   `fetch` (timed by the driver) and, in the fixture target only, the ticket (signed by the
//   driver with the fixture's fake secret, because mp-api's ticket route needs Postgres).
// - Not used: src/mpRoomCreateRequest.ts, the record of a create in IndexedDB under a Web Lock.
//   Node has neither, so a host calls `createMpRoom` directly, with one request id per room.
// - Simulated: the person. Think time per pick, the host's "start" click, the "ready" click,
//   chat messages, going idle. The decisions src/screens/Multiplayer.tsx takes in React effects
//   are repeated here by hand; each block names the effect it follows. When that screen changes,
//   this file has to follow it, as scripts/mp-refactor/room-load/sim-client.ts does for the
//   legacy runtime (the helpers both players share are imported from there).
import { setTimeout as delay } from 'node:timers/promises'
import { CLIENT_BUILD_ID } from '../../../src/clientBuild'
import { ENGINE_FINGERPRINT } from '../../../src/engine/engineFingerprint.generated'
import { activeEngineVersion } from '../../../src/engineSchedule'
import { connectMultiplayerRoom, multiplayerRequest, transientFunctionError, type RoomConnection } from '../../../src/multiplayerClient'
import { createMultiplayerDraftSync, type MultiplayerDraftSync } from '../../../src/multiplayerDraftSync'
import {
  MULTIPLAYER_TIMING,
  deriveMultiplayerDraftSeed,
  isDraftAbandonmentError,
  isExpiredMultiplayerSessionError,
  multiplayerDraftTimeoutMs,
  multiplayerLiveDurationMs,
  multiplayerLiveStateBroadcastDuration,
  multiplayerPlayerFormationId,
  multiplayerPlayerIdleForMs,
  multiplayerPlayerOnline,
  multiplayerRoomMinimumHumans,
  revealedMultiplayerLiveState,
  type MultiplayerLiveState,
  type MultiplayerPlayer,
  type MultiplayerRoom,
  type MultiplayerSession,
  type MultiplayerSnapshot,
} from '../../../src/multiplayer'
import { nextMultiplayerRoundAvailable } from '../../../src/multiplayerLive'
import { multiplayerLobbyAutoStartKey } from '../../../src/multiplayerPolling'
import { createMpRoom, mpRoomSocketUrl, mpRoomTicketSource, type MpRoomCreateInput, type MpRoomCreateResult } from '../../../src/mpRoomApi'
import { mpRoomPlayerConnected } from '../../../src/mpRoomPresence'
import { openMpRoomSocket, type MpRoomTicket, type MpWebSocketCtor } from '../../../src/mpRoomSocket'
import { primeMpRoomSocket, setMpRoomTransportDepsForTests, type MpRoomAccount, type MpRoomTransportDeps } from '../../../src/mpRoomTransport'
import { isDraftDone, pickPlayer, potPicksFor, reroll, rerollBudget, startDraft, type DraftState } from '../../../src/engine/draft'
import { xiFromDraft } from '../../../src/engine/dailyReplay'
import { FORMATIONS } from '../../../src/engine/formations'
import { mulberry32 } from '../../../src/engine/rng'
import { serverNow } from '../../../src/serverClock'
import type { Squad } from '../../../src/data/types'
import { bestPick, broadcastComplete, campaignOver, queueRoom } from './sim-client'

// What room-load-do.mjs needs to make a room and its tickets the way mp-api does, read from the
// same modules as the Workers.
export { activeEngineVersion } from '../../../src/engineSchedule'
export { mulberry32 } from '../../../src/engine/rng'
export { leagueEngineVersionAtStart } from '../../../supabase/functions/_shared/competitionLaunch.ts'
export { MP_ROOM_RECONNECT_DELAYS_MS, MP_ROOM_RATE_LIMITED_DELAY_MS } from '../../../src/mpRoomSocket'
export { MULTIPLAYER_ROOM_SIZES, multiplayerCompetitionConfig } from '../../../supabase/functions/_shared/multiplayerRoomCreate.ts'
export { multiplayerReplayPoolGroup, multiplayerReplayPoolPath } from '../../../supabase/functions/_shared/multiplayerAutoDrafts.ts'
export { newRoomTicketNonce, roomActorFromClaims, roomUserKey, signRoomTicket } from '../../../supabase/functions/_shared/mpCore/roomTicket.ts'

export type DoSimEvent =
  // One request as the screen awaits it (the legacy action names, so a legacy run and this one
  // compare row by row), a ticket or a create.
  | { type: 'request'; at: number; client: number; room: number; action: string; ms: number; status: number; bytes: number; ok: boolean; error: string | null }
  // What the screen would have shown or silently handled: a failed action as the player's code sees it.
  | { type: 'screen-error'; at: number; client: number; room: number; action: string; error: string }
  | { type: 'seen'; at: number; client: number; room: number; key: string }
  | { type: 'joined'; at: number; client: number; room: number; playerId: string }
  // The connection of the screen: open (a welcome came) or not.
  | { type: 'link'; at: number; client: number; room: number; connected: boolean }
  // The screen left the room: the seat went with the draft time (`draft-abandoned`) or for good.
  | { type: 'left'; at: number; client: number; room: number; reason: string }

export interface DoSimBehaviour {
  /** The player's "auto ready" toggle. The app keeps it off until the player turns it on. */
  autoReady: boolean
  /** Never picks. The draft timer ends the draft of this seat, as for a player who left the tab open. */
  afkInDraft: boolean
  /** The host's "auto start" toggle: the next round starts as soon as the room is ready for it. */
  hostAutoStart: boolean
  /** The host presses "start" this long after every expected player is seated. */
  hostStartDelayMs: number
  /** ...and no later than this after it joined, with whoever is there (then the lobby timer decides). */
  hostStartMaxWaitMs: number
  pickDelayMs: readonly [number, number]
  rerollChance: number
  readyClickDelayMs: readonly [number, number]
  /** Mean time between two chat messages of this player. 0 = never writes. */
  chatMeanMs: number
}

export interface DoSimClientOptions {
  index: number
  /** Which room of the run (0-based): every event carries it. */
  room: number
  code: string
  account: MpRoomAccount
  /** `https://<mp-api>`: the origin of the tickets and of the socket. */
  origin: string
  /** The driver's measured WebSocket class of this player. */
  WebSocket: MpWebSocketCtor
  admission: { signal: AbortSignal; isOpen: () => boolean }
  /** Fixture target: the ticket of a connect, signed by the driver. Absent: mp-api's ticket route. */
  ticket?: (code: string, account: MpRoomAccount, formationId: string | undefined) => Promise<MpRoomTicket | null>
  /** The driver's timed fetch (tickets). */
  fetch?: typeof fetch
  /** Bytes this player's sockets received so far: a request reports what came while it waited. */
  bytesIn?: () => number
  /** The creator's ticket of a room this account just created (the create route answered it). */
  firstTicket?: MpRoomTicket | null
  formationId?: string
  /** Humans the room waits for before its host presses "start". */
  expectedHumans: number
  /** The replay pool part the room drafts from (`<league>:base` or `:cup`), shared by every player. */
  pool: Squad[]
  behaviour: DoSimBehaviour
  seed: number
  record: (event: DoSimEvent) => void
}

export interface DoSimClient {
  start(): Promise<void>
  stop(options?: { leave?: boolean }): Promise<void>
  state(): { status: string | null; round: number | null; playerId: string | null; connected: boolean; draftStatus: string | null; host: boolean; left: string | null }
}

const AUTO_ROUND_READY_MAX_ATTEMPTS = 3 // src/screens/Multiplayer.tsx
const PLAYER_AFK_AFTER_MS = 2 * 60_000 // src/screens/Multiplayer.tsx
const SCREEN_TICK_MS = 500
const CONFIRM_RETRY_LIMIT = 3

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * A host's create on a real mp-api: `createMpRoom` of the app, with one request id for the room
 * (a retry inside it keeps the id). The answer is the app's own result; the driver times the
 * request through `fetch`.
 */
export function createRoomOnApi(input: MpRoomCreateInput, account: MpRoomAccount, origin: string, timedFetch: typeof fetch): Promise<MpRoomCreateResult> {
  return createMpRoom(input, { accessToken: async () => account.accessToken, allowed: () => true, fetch: timedFetch, origin })
}

export function createDoSimClient(options: DoSimClientOptions): DoSimClient {
  const { index, record, behaviour, code } = options
  const random = mulberry32((options.seed ^ Math.imul(index + 1, 0x9e3779b1)) >>> 0)
  const between = ([low, high]: readonly [number, number]) => low + random() * Math.max(0, high - low)

  let connection: RoomConnection | null = null
  let draftSync: MultiplayerDraftSync | null = null
  let session: MultiplayerSession | null = null
  let snapshot: MultiplayerSnapshot | null = null
  let stopped = false
  let stopping: Promise<void> | undefined
  const tickets = new Set<Promise<MpRoomTicket | null>>()
  const ticketController = new AbortController()
  const ticketSignal = ticketController.signal
  let busy = false
  let linked = false
  let left: string | null = null
  let screenTimer: ReturnType<typeof setInterval> | null = null
  let chatTimer: ReturnType<typeof setTimeout> | null = null
  const seen = new Set<string>()
  // The last time the person touched the screen (src/screens/Multiplayer.tsx `markPlayerActive`).
  let lastActivityAt = Date.now()
  const touch = () => { lastActivityAt = Date.now() }

  // Draft state of this seat.
  let draft: DraftState | null = null
  let draftRoomKey: string | null = null
  let draftRun = 0
  let autoConfirmed = false
  let confirmFailures = 0

  // One-shot keys, as the refs of the screen.
  let lobbyStartKey: string | null = null
  let hostStart: { fullAt: number | null; pressed: boolean; joinedAt: number } = { fullAt: null, pressed: false, joinedAt: 0 }
  let roundStartKey: string | null = null
  let roundReadyRequestKey: string | null = null
  let autoRoundReady: { key: string; attempts: number; settled: boolean } | null = null
  let readyClick: { key: string; at: number } | null = null
  let rejoinAttempted = false

  const event = <T extends DoSimEvent['type']>(type: T, rest: Omit<Extract<DoSimEvent, { type: T }>, 'type' | 'at' | 'client' | 'room'>) => {
    record({ type, at: Date.now(), client: index, room: options.room, ...rest } as unknown as DoSimEvent)
  }

  const screenError = (action: string, error: unknown) => {
    event('screen-error', { action, error: error instanceof Error ? error.message : String(error) })
  }

  // One request of the screen, timed from the call to its answer: what the player waits for (the
  // welcome of a socket that is not open yet included). `bytes` is what the player's sockets
  // received meanwhile: the room's events come before the ack, and the answer is the view after it.
  const request = async (action: Parameters<typeof multiplayerRequest>[0], payload: Record<string, unknown>) => {
    const startedAt = performance.now()
    const bytesBefore = options.bytesIn?.() ?? 0
    const bytes = () => (options.bytesIn?.() ?? 0) - bytesBefore
    let res: Awaited<ReturnType<typeof multiplayerRequest>>
    try {
      res = await multiplayerRequest(action, { code, ...payload })
    } catch (error) {
      event('request', { action, ms: performance.now() - startedAt, status: 0, bytes: bytes(), ok: false, error: `threw:${error instanceof Error ? error.name : 'error'}` })
      throw error
    }
    event('request', { action, ms: performance.now() - startedAt, status: res.ok ? 200 : 400, bytes: bytes(), ok: res.ok, error: res.ok ? null : res.error ?? 'unknown' })
    return res
  }

  // `showDraftAbandonment` of the screen, and the end of its connection handler (the seat is gone
  // for good): the session and the room leave the screen, and with them every timer and the
  // room's connection. The socket closes when nothing holds it any more (src/mpRoomTransport.ts).
  const leaveScreen = (reason: string) => {
    if (left) return
    left = reason
    event('left', { reason })
    if (screenTimer) clearInterval(screenTimer)
    if (chatTimer) clearTimeout(chatTimer)
    screenTimer = null
    chatTimer = null
    session = null
    snapshot = null
    draft = null
    draftRun += 1
    draftSync?.reset()
    connection?.dispose()
    connection = null
  }

  const setSnapshot = (next: MultiplayerSnapshot) => {
    if (stopped || left) return
    snapshot = next
    const room = next.room
    const key = room.status === 'live' && room.live_state
      ? `live:${room.live_state.roundNumber}`
      : `${room.status}:${room.current_round}`
    if (!seen.has(key)) {
      seen.add(key)
      event('seen', { key })
    }
    queueMicrotask(screenTick)
  }

  // Runs one player action the way the screen does: `busy` holds the other automatic actions.
  const whileBusy = async (action: string, run: () => Promise<void>): Promise<boolean> => {
    busy = true
    try {
      await run()
      return true
    } catch (error) {
      screenError(action, error)
      return false
    } finally {
      busy = false
      queueMicrotask(screenTick)
    }
  }

  const seat = () => ({ playerId: session!.playerId, playerToken: session!.playerToken })

  // --- Draft -------------------------------------------------------------------------------

  // `confirmDraft` of the screen.
  const confirmDraft = async (finalDraft: DraftState) => {
    if (!session || !isDraftDone(finalDraft)) return
    const ok = await whileBusy('confirm_draft', async () => {
      if (await draftSync?.flush() === false) throw new Error('draft-progress-not-synced')
      const draftOps = draftSync?.operations() ?? []
      const xi = xiFromDraft(finalDraft)
      const average = Math.round(xi.reduce((sum, entry) => sum + entry.overall, 0) / xi.length)
      const res = await request('confirm_draft', { ...seat(), average, xi, draftOps })
      if (!res.ok && isDraftAbandonmentError(res.error)) leaveScreen('draft-abandoned')
      if (!res.ok || !res.snapshot) throw new Error(res.error ?? 'confirm-draft-failed')
      setSnapshot(res.snapshot)
      draft = null
      draftSync?.reset()
    })
    if (ok || stopped || left) return
    // The draft stays on screen with its confirm button. A person presses it again.
    confirmFailures += 1
    if (confirmFailures > CONFIRM_RETRY_LIMIT) return
    const run = draftRun
    await sleep(between([3_000, 8_000]))
    if (!stopped && run === draftRun && draft === finalDraft && snapshot?.room.status === 'drafting') void confirmDraft(finalDraft)
  }

  // The seat's own auto-complete when its timer hits zero (the screen runs
  // autoCompleteMultiplayerDraft, which this bundle cannot import: it loads the squad pools).
  const completeDraft = (current: DraftState): DraftState => {
    let next = current
    for (let guard = 0; guard < 16 && !isDraftDone(next); guard++) {
      const choice = bestPick(next)
      if (!choice) break
      draftSync?.record(['p', choice.playerIndex, choice.slotIndex])
      next = pickPlayer(next, next.current.players[choice.playerIndex], choice.slotIndex)
    }
    return next
  }

  const humanDraft = async (run: number) => {
    while (!stopped && run === draftRun && draft && !isDraftDone(draft) && !autoConfirmed) {
      await sleep(between(behaviour.pickDelayMs))
      if (stopped || run !== draftRun || !draft || autoConfirmed) return
      touch()
      const choice = bestPick(draft)
      if (draft.rerolls > 0 && (!choice || random() < behaviour.rerollChance)) {
        draftSync?.record(['r'])
        draft = reroll(draft)
        continue
      }
      if (!choice) return
      draftSync?.record(['p', choice.playerIndex, choice.slotIndex])
      draft = pickPlayer(draft, draft.current.players[choice.playerIndex], choice.slotIndex)
    }
    if (!stopped && run === draftRun && draft && isDraftDone(draft) && !autoConfirmed) void confirmDraft(draft)
  }

  // Effects "start or resume the private draft" and "draft timer ended" of the screen.
  const draftEffect = (room: MultiplayerRoom, me: MultiplayerPlayer, nowMs: number) => {
    if (me.draft_status === 'confirmed' || me.draft_status === 'left') return
    const roomKey = `${room.id}:${room.started_at}`
    if (!draft && draftRoomKey !== roomKey) {
      draftRoomKey = roomKey
      draftRun += 1
      autoConfirmed = false
      confirmFailures = 0
      draftSync?.reset()
      const formation = FORMATIONS.find((item) => item.id === multiplayerPlayerFormationId(me, room)) ?? FORMATIONS[0]
      // The same call the room replays when it checks the confirm (_shared/multiplayerConfirmDraft.ts).
      const budget = rerollBudget(false, me.is_member === true)
      draft = startDraft(
        options.pool,
        formation,
        mulberry32(deriveMultiplayerDraftSeed(room.seed, me.slot_number)),
        budget.total,
        room.settings?.stars === true,
        potPicksFor(room.mode),
        budget.adGated,
        room.engine_version,
      )
      if (!behaviour.afkInDraft) void humanDraft(draftRun)
    }
    if (!draft || autoConfirmed) return
    const startedAt = Date.parse(room.started_at ?? '')
    if (!Number.isFinite(startedAt) || nowMs < startedAt + multiplayerDraftTimeoutMs(room)) return
    autoConfirmed = true
    draft = completeDraft(draft)
    void confirmDraft(draft)
  }

  // --- Lobby, kickoff and ready --------------------------------------------------------------

  const isHost = (room: MultiplayerRoom, me: MultiplayerPlayer) => !queueRoom(room) && room.host_player_id === me.id

  // `isPlayerOnline` of the screen for a room of this runtime: the seat's socket, or its last beat.
  const onlineHumansOf = (players: MultiplayerPlayer[], nowMs: number) => players
    .filter((player) => player.draft_status !== 'left' && !player.is_cpu && (mpRoomPlayerConnected(player) || multiplayerPlayerOnline(player, nowMs))).length

  const startRoomDraft = () => whileBusy('start_draft', async () => {
    const res = await request('start_draft', seat())
    if (!res.ok || !res.snapshot) throw new Error(res.error ?? 'start-draft-failed')
    setSnapshot(res.snapshot)
  })

  const lobbyEffect = (room: MultiplayerRoom, players: MultiplayerPlayer[], me: MultiplayerPlayer, nowMs: number) => {
    if (busy) return
    const onlineHumans = onlineHumansOf(players, nowMs)
    if (onlineHumans < multiplayerRoomMinimumHumans(room)) return
    // The person: the host of a custom room presses "start" once its friends are in.
    if (isHost(room, me) && !hostStart.pressed) {
      if (onlineHumans >= options.expectedHumans) hostStart.fullAt ??= nowMs
      const full = hostStart.fullAt != null && nowMs - hostStart.fullAt >= behaviour.hostStartDelayMs
      if (full || nowMs - hostStart.joinedAt >= behaviour.hostStartMaxWaitMs) {
        hostStart.pressed = true
        touch()
        void startRoomDraft()
        return
      }
    }
    // Effect "lobby auto start": every seat asks for the draft when the lobby timer ended (a room
    // of this runtime also starts by itself then; the request is the screen's all the same).
    const lobbyReadyAt = Date.parse(room.settings?.lobbyReadyAt ?? '')
    const key = multiplayerLobbyAutoStartKey({
      roomId: room.id,
      readyKey: room.settings?.lobbyReadyAt ?? room.updated_at,
      queueRoom: queueRoom(room),
      onlineHumans,
      humanCap: room.capacity,
      lobbyMsLeft: Number.isFinite(lobbyReadyAt) ? lobbyReadyAt + MULTIPLAYER_TIMING.lobbyTimeoutMs - nowMs : null,
    })
    if (!key || lobbyStartKey === key) return
    lobbyStartKey = key
    void startRoomDraft()
  }

  // Effect "auto round start": the host with "auto start" on kicks the round off at once, and
  // every seat asks for it when the round start timer ended.
  const readyEffect = (room: MultiplayerRoom, players: MultiplayerPlayer[], me: MultiplayerPlayer, nowMs: number) => {
    if (busy) return
    const liveState = room.live_state ?? null
    if (liveState && !broadcastComplete(liveState, nowMs)) return
    if (!nextMultiplayerRoundAvailable(room, players)) return
    const hostStartsImmediately = queueRoom(room) || (isHost(room, me) && behaviour.hostAutoStart)
    if (!hostStartsImmediately && nowMs < Date.parse(room.updated_at) + MULTIPLAYER_TIMING.roundStartTimeoutMs) return
    const key = `${room.id}:${room.current_round}:${room.updated_at}`
    if (roundStartKey === key) return
    roundStartKey = key
    void whileBusy('start_live_round', async () => {
      const res = await request('start_live_round', { ...seat(), speed: room.settings?.roundSpeed === 'normal' ? 'normal' : 'fast' })
      if (!res.ok || !res.snapshot) throw new Error(res.error ?? 'start-live-round-failed')
      setSnapshot(res.snapshot)
    })
  }

  // `markRoundReady` of the screen.
  const markRoundReady = async (liveState: MultiplayerLiveState, roomId: string): Promise<boolean> => {
    const requestKey = `${roomId}:${liveState.roundNumber}:${liveState.createdAt}`
    if (roundReadyRequestKey === requestKey) return false
    roundReadyRequestKey = requestKey
    const ok = await whileBusy('mark_live_ready', async () => {
      const res = await request('mark_live_ready', seat())
      if (!res.ok || !res.snapshot) throw new Error(res.error ?? 'mark-live-ready-failed')
      setSnapshot(res.snapshot)
    })
    if (roundReadyRequestKey === requestKey) roundReadyRequestKey = null
    return ok
  }

  const fireAutoRoundReady = (liveState: MultiplayerLiveState, roomId: string) => {
    const key = `${roomId}:${liveState.roundNumber}:${liveState.createdAt}`
    const state = autoRoundReady?.key === key ? autoRoundReady : { key, attempts: 0, settled: false }
    if (state.settled || state.attempts >= AUTO_ROUND_READY_MAX_ATTEMPTS) return
    autoRoundReady = { key, attempts: state.attempts + 1, settled: true }
    void markRoundReady(liveState, roomId).then((ok) => {
      if (autoRoundReady?.key === key) autoRoundReady = { ...autoRoundReady, settled: ok }
    })
  }

  // The three "ready" effects of the screen: campaign over, ready timer ended, auto ready. A seat
  // without auto ready clicks the button some seconds after the broadcast.
  const liveEffect = (room: MultiplayerRoom, me: MultiplayerPlayer, nowMs: number) => {
    const liveState = room.live_state ?? null
    if (!liveState || busy) return
    if ((liveState.readyPlayerIds ?? []).includes(me.id)) return
    const complete = broadcastComplete(liveState, nowMs)
    const revealed = revealedMultiplayerLiveState(liveState, 'live', complete)
    // No attempt limit here, as in the screen: a failed request is sent again at once.
    if (complete && campaignOver(revealed, me.id)) {
      void markRoundReady(liveState, room.id)
      return
    }
    const readyDeadline = liveState.tournamentComplete !== true
      ? Date.parse(liveState.createdAt)
        + multiplayerLiveDurationMs(liveState.speed, multiplayerLiveStateBroadcastDuration(liveState))
        + (liveState.holdMs ?? 0)
        + MULTIPLAYER_TIMING.roundReadyTimeoutMs
      : null
    if (readyDeadline != null && nowMs >= readyDeadline) {
      fireAutoRoundReady(liveState, room.id)
      return
    }
    if (!complete) return
    if (behaviour.autoReady) {
      fireAutoRoundReady(liveState, room.id)
      return
    }
    const key = `${room.id}:${liveState.roundNumber}:${liveState.createdAt}`
    if (readyClick?.key !== key) readyClick = { key, at: nowMs + between(behaviour.readyClickDelayMs) }
    if (nowMs < readyClick.at) return
    readyClick = { key, at: nowMs + between(behaviour.readyClickDelayMs) }
    touch()
    void markRoundReady(liveState, room.id)
  }

  function screenTick(): void {
    if (stopped || left || !snapshot || !session) return
    const { room, players } = snapshot
    const me = players.find((player) => player.id === session!.playerId)
    if (!me) return
    const nowMs = serverNow()
    if (room.status === 'lobby') lobbyEffect(room, players, me, nowMs)
    else if (room.status === 'drafting') draftEffect(room, me, nowMs)
    else if (room.status === 'ready') readyEffect(room, players, me, nowMs)
    else if (room.status === 'live') liveEffect(room, me, nowMs)
  }

  // --- Background traffic of a person in the room ---------------------------------------------

  const scheduleChat = () => {
    if (stopped || behaviour.chatMeanMs <= 0) return
    // Exponential gaps: messages arrive at random, `chatMeanMs` apart on average.
    const delay = Math.max(2_000, -Math.log(1 - random()) * behaviour.chatMeanMs)
    chatTimer = setTimeout(() => {
      if (stopped || !session) return
      touch()
      void request('send_chat', {
        ...seat(),
        body: `gol ${Math.floor(random() * 1_000_000)}`,
        clientMessageId: `chat-${crypto.randomUUID()}`,
      }).then((res) => {
        if (!res.ok) screenError('send_chat', res.error ?? 'chat-send-failed')
      }).catch((error) => screenError('send_chat', error)).finally(scheduleChat)
    }, delay)
  }

  // Each bundle owns its transport. Closing it wakes joins still waiting for a welcome or ack.
  const transport: MpRoomTransportDeps = {
    session: async () => ticketSignal.aborted ? null : options.account,
    async ticket(roomCode, account, formationId) {
      ticketSignal.throwIfAborted()
      const pending = options.ticket
        ? options.ticket(roomCode, account, formationId)
        : mpRoomTicketSource(roomCode, {
          accessToken: async () => account.accessToken,
          origin: options.origin,
          sleep: (ms) => delay(ms, undefined, { signal: ticketSignal }),
          fetch: (input, init) => {
            ticketSignal.throwIfAborted()
            const signal = init?.signal ? AbortSignal.any([ticketSignal, init.signal]) : ticketSignal
            return (options.fetch ?? fetch)(input, { ...init, signal })
          },
        }, () => formationId)()
      tickets.add(pending)
      try {
        return await pending
      } finally {
        tickets.delete(pending)
      }
    },
    open(roomCode, socketOptions, handlers) {
      ticketSignal.throwIfAborted()
      return openMpRoomSocket({
        url: mpRoomSocketUrl(roomCode, options.origin),
        hello: { clientBuildId: CLIENT_BUILD_ID, engineVersion: activeEngineVersion(), engineFingerprint: ENGINE_FINGERPRINT },
        ...socketOptions,
        WebSocket: options.WebSocket,
      }, handlers)
    },
  }

  const enter = async (): Promise<void> => {
    setMpRoomTransportDepsForTests(transport)
    // A room this account created: its socket opens with the creator's ticket (src/mpRoomCreateFlow.ts `settle`).
    if (options.firstTicket) await primeMpRoomSocket(code, options.firstTicket, options.formationId)
    if (stopped || !options.admission.isOpen()) return
    touch()
    // `joinRoom` of the screen: the creator of the room joins it as anyone does.
    const res = await request('join_room', { ...(options.formationId ? { formationId: options.formationId } : {}) })
    if (stopped || !options.admission.isOpen()) return
    if (!res.ok || !res.snapshot || !res.session) throw new Error(res.error ?? 'join-room-failed')
    session = res.session
    hostStart = { fullAt: null, pressed: false, joinedAt: serverNow() }
    event('joined', { playerId: res.session.playerId })
    setSnapshot(res.snapshot)

    const joined = res.session
    draftSync = createMultiplayerDraftSync({
      code: joined.roomCode,
      playerId: joined.playerId,
      playerToken: joined.playerToken,
      onSnapshot: setSnapshot,
      onError: (error) => {
        screenError('draft_progress', error)
        if (isDraftAbandonmentError(error.message)) leaveScreen('draft-abandoned')
      },
    })
    // The connection effect of the screen.
    connection = await connectMultiplayerRoom({
      roomId: res.snapshot.room.id,
      code: joined.roomCode,
      session: joined,
      getCachedSnapshot: () => snapshot,
      getIdleState: () => {
        const idleForMs = multiplayerPlayerIdleForMs(lastActivityAt, Date.now(), PLAYER_AFK_AFTER_MS)
        return { idle: idleForMs > 0, idleForMs }
      },
      onResume: touch,
    }, {
      onSnapshot: setSnapshot,
      onChat: () => {},
      onChatHistory: () => {},
      onRealtimeStatus: (connected) => {
        if (connected === linked) return
        linked = connected
        event('link', { connected })
      },
      // The `onError` of the screen's connection: the room says the seat is gone. The screen asks
      // for it once more, and leaves the room when it does not get it.
      onError: async (error, requestClass) => {
        screenError(requestClass, error)
        if (stopped || left || requestClass !== 'heartbeat') return
        if (isDraftAbandonmentError(error.message)) return leaveScreen('draft-abandoned')
        if (!isExpiredMultiplayerSessionError(error.message)) return
        if (error.message !== 'room-not-found' && !rejoinAttempted) {
          rejoinAttempted = true
          const again = await request('join_room', { ...(options.formationId ? { formationId: options.formationId } : {}) }).catch(() => null)
          if (stopped || left) return
          if (!again) {
            rejoinAttempted = false
            return
          }
          if (!again.ok && isDraftAbandonmentError(again.error)) return leaveScreen('draft-abandoned')
          if (again.ok && again.snapshot && again.session) {
            session = again.session
            draft = null
            setSnapshot(again.snapshot)
            return
          }
          if (!again.ok && transientFunctionError(again.error)) {
            rejoinAttempted = false
            return
          }
        }
        leaveScreen(error.message)
      },
    })
    if (stopped || left) {
      connection?.dispose()
      return
    }
    screenTimer = setInterval(screenTick, SCREEN_TICK_MS)
    scheduleChat()
  }

  const stop = (stopOptions: { leave?: boolean } = {}): Promise<void> => stopping ??= (async () => {
    stopped = true
    if (screenTimer) clearInterval(screenTimer)
    if (chatTimer) clearTimeout(chatTimer)
    if (stopOptions.leave && session) {
      // What the screen sends when the player leaves a finished room.
      await request('leave_room', { ...seat(), abandon: true }).catch(() => {})
    }
    draftSync?.reset()
    connection?.dispose()
    ticketController.abort()
    // Keep this client's closed dependencies installed for any async transport continuation.
    setMpRoomTransportDepsForTests(transport)
    await Promise.allSettled(tickets)
  })()

  const start = async (): Promise<void> => {
    if (stopped || !options.admission.isOpen()) return
    const { signal } = options.admission
    const cancelJoin = () => {
      if (!session) void stop()
    }
    signal.addEventListener('abort', cancelJoin, { once: true })
    try {
      await enter()
    } finally {
      signal.removeEventListener('abort', cancelJoin)
      if (!session) await stop()
    }
  }

  return {
    start,
    stop,
    state: () => {
      const me = snapshot && session ? snapshot.players.find((player) => player.id === session!.playerId) : undefined
      return {
        status: snapshot?.room.status ?? null,
        round: snapshot?.room.current_round ?? null,
        playerId: session?.playerId ?? null,
        connected: linked,
        draftStatus: me?.draft_status ?? null,
        host: !!snapshot && !!me && isHost(snapshot.room, me),
        left,
      }
    },
  }
}
