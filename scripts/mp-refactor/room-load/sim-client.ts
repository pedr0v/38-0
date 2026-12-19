// One simulated human seat for the multiplayer room load test (scripts/mp-refactor/room-load.mjs).
// Not part of the app or of the test suite. `tsc -b` typechecks it through tsconfig.scripts.json;
// room-load.mjs bundles it with esbuild and loads the bundle once per player, so every player has
// its own copy of the client modules (Supabase client, room connection, server clock).
//
// What is real and what is simulated:
// - Real: the room connection of the app (src/multiplayerClient.ts: get_room polling, the Realtime
//   channel, chat reads, heartbeat, retries and timeouts), the draft progress sync
//   (src/multiplayerDraftSync.ts), the draft engine and every helper imported below.
// - Simulated: the person. Think time per pick, the "ready" click, chat messages. The decisions
//   that src/screens/Multiplayer.tsx takes in React effects (start the draft when the lobby fills,
//   kick the round off, ready up after the broadcast) are repeated here by hand; each block names
//   the effect it follows. When that screen changes, this file has to follow it.
import { createClient, type SupabaseClient, type SupabaseClientOptions } from '@supabase/supabase-js'
import { setLoadTestSupabase } from './supabase-shim'
import { connectMultiplayerRoom, multiplayerRequest, type RoomConnection } from '../../../src/multiplayerClient'
import { createMultiplayerDraftSync, type MultiplayerDraftSync } from '../../../src/multiplayerDraftSync'
import {
  MULTIPLAYER_TIMING,
  deriveMultiplayerDraftSeed,
  isExpiredMultiplayerSessionError,
  multiplayerDraftTimeoutMs,
  multiplayerFixtureBroadcastDuration,
  multiplayerLiveDurationMs,
  multiplayerLiveStateBroadcastComplete,
  multiplayerLiveStateBroadcastDuration,
  multiplayerLiveTickMs,
  multiplayerPlayerFormationId,
  multiplayerPlayerOnline,
  multiplayerRoomMinimumHumans,
  revealedMultiplayerLiveState,
  type MultiplayerLiveFixture,
  type MultiplayerLiveSpeed,
  type MultiplayerLiveState,
  type MultiplayerPlayer,
  type MultiplayerRoom,
  type MultiplayerSession,
  type MultiplayerSnapshot,
} from '../../../src/multiplayer'
import { multiplayerFixtureHoldEvents, nextMultiplayerRoundAvailable } from '../../../src/multiplayerLive'
import { multiplayerLobbyAutoStartKey } from '../../../src/multiplayerPolling'
import { loadOwnMultiplayerSeriesTable } from '../../../src/multiplayerSeries'
import {
  eligibleSlotsFor,
  isDraftDone,
  pickPlayer,
  potPicksFor,
  reroll,
  rerollBudget,
  startDraft,
  type DraftState,
} from '../../../src/engine/draft'
import { xiFromDraft } from '../../../src/engine/dailyReplay'
import { FORMATIONS } from '../../../src/engine/formations'
import { mulberry32 } from '../../../src/engine/rng'
import { serverNow } from '../../../src/serverClock'
import type { Squad } from '../../../src/data/types'

// What room-load.mjs needs to seed the room, read from the same sources as the app and the server.
export { ENGINE_VERSION } from '../../../src/engine/engineVersion'
export { MULTIPLAYER_TIMING, multiplayerCompetitionConfig } from '../../../src/multiplayer'
export { multiplayerDailyChallengeForDate } from '../../../supabase/functions/_shared/multiplayerDaily'
export { mulberry32 } from '../../../src/engine/rng'

export type SimEvent =
  | { type: 'request'; at: number; client: number; action: string; ms: number; status: number; bytes: number; ok: boolean; error: string | null }
  // What the screen would have shown or silently handled: a failed action as the player's code sees it.
  | { type: 'screen-error'; at: number; client: number; action: string; error: string }
  | { type: 'broadcast'; at: number; client: number; event: string }
  | { type: 'realtime'; at: number; client: number; connected: boolean }
  | { type: 'seen'; at: number; client: number; key: string }
  | { type: 'joined'; at: number; client: number; playerId: string }

export interface SimBehaviour {
  /** The player's "auto ready" toggle. The app keeps it off until the player turns it on. */
  autoReady: boolean
  /** Never picks. The draft timer completes the XI, as for a player who left the tab open. */
  afkInDraft: boolean
  pickDelayMs: readonly [number, number]
  rerollChance: number
  readyClickDelayMs: readonly [number, number]
  /** Mean time between two chat messages of this player. 0 = never writes. */
  chatMeanMs: number
  /** The app reads weekend_status on every page, about once every 2 minutes. 0 = off. */
  weekendStatusEveryMs: number
}

export interface SimClientOptions {
  index: number
  supabaseUrl: string
  anonKey: string
  email: string
  password: string
  roomCode: string
  /** The seat this account already holds in the room (the creator's). Sent as a returning player does. */
  savedSeat: { playerId: string; playerToken: string } | null
  /** `enter_daily` is what the Arena button sends; it only works inside an Arena window. */
  entry: 'join_room' | 'enter_daily'
  /** The replay pool part the room drafts from (`<league>:base`), shared by every player. */
  pool: Squad[]
  behaviour: SimBehaviour
  seed: number
  record: (event: SimEvent) => void
  realtimeTransport?: NonNullable<SupabaseClientOptions<'public'>['realtime']>['transport']
  onRealtimeStatus?: (connected: boolean) => void
}

export interface SimClient {
  start(): Promise<void>
  stop(options?: { leave?: boolean }): Promise<void>
  state(): { status: string | null; round: number | null; playerId: string | null; realtime: boolean }
}

const FUNCTION_PATH = '/functions/v1/multiplayer-room'
const AUTO_ROUND_READY_MAX_ATTEMPTS = 3 // src/screens/Multiplayer.tsx
const SCREEN_TICK_MS = 500
const CONFIRM_RETRY_LIMIT = 3

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function clientRequestId(prefix: string): string {
  return `${prefix}-${crypto.randomUUID()}`
}

// src/screens/Multiplayer.tsx `multiplayerQueueRoom`.
export function queueRoom(room: MultiplayerRoom): boolean {
  return room.competition === 'weekend' || !!room.settings?.dailyChallenge?.key
}

// src/screens/Multiplayer.tsx `liveClockFrom`.
export function liveClockFrom(createdAt: string, speed: MultiplayerLiveSpeed, duration: number, now: number, fixture: MultiplayerLiveFixture): number {
  const created = Date.parse(createdAt)
  if (!Number.isFinite(created)) return 0
  let elapsed = Math.max(0, now - created)
  const tickMs = multiplayerLiveTickMs(speed)
  const maxClock = Math.max(90, duration)
  const holds = new Map(multiplayerFixtureHoldEvents(fixture).map((event) => [event.minute, event.holdMs]))
  let clock = 0
  while (clock < maxClock) {
    if (elapsed < tickMs) break
    elapsed -= tickMs
    clock += 1
    const holdMs = holds.get(clock) ?? 0
    if (elapsed < holdMs) break
    elapsed -= holdMs
  }
  return clock
}

export function broadcastComplete(liveState: MultiplayerLiveState, now: number): boolean {
  return multiplayerLiveStateBroadcastComplete(liveState, (fixture) => liveClockFrom(
    liveState.createdAt,
    liveState.speed ?? 'normal',
    multiplayerFixtureBroadcastDuration(fixture),
    now,
    fixture,
  ))
}

// src/screens/Multiplayer.tsx `isPlayerCampaignOver`.
export function campaignOver(liveState: MultiplayerLiveState | null, playerId: string): boolean {
  if (!liveState || liveState.phase === 'league') return false
  if (liveState.championPlayerId === playerId) return false
  if (liveState.eliminatedPlayerIds?.includes(playerId)) return true
  if (liveState.advancingPlayerIds?.length) return !liveState.advancingPlayerIds.includes(playerId)
  if (liveState.tournamentComplete) return liveState.championPlayerId !== playerId
  return false
}

// The simulated player takes the best player of the current squad that still fits the XI.
export function bestPick(draft: DraftState): { playerIndex: number; slotIndex: number } | null {
  let best: { playerIndex: number; slotIndex: number; overall: number } | null = null
  draft.current.players.forEach((player, playerIndex) => {
    const slots = eligibleSlotsFor(player, draft)
    if (slots.length === 0) return
    if (!best || player.overall > best.overall) best = { playerIndex, slotIndex: slots[0], overall: player.overall }
  })
  return best
}

export function createSimClient(options: SimClientOptions): SimClient {
  const { index, record, behaviour } = options
  const random = mulberry32((options.seed ^ Math.imul(index + 1, 0x9e3779b1)) >>> 0)
  const between = ([low, high]: readonly [number, number]) => low + random() * Math.max(0, high - low)

  let supabase: SupabaseClient | null = null
  let connection: RoomConnection | null = null
  let draftSync: MultiplayerDraftSync | null = null
  let session: MultiplayerSession | null = null
  let snapshot: MultiplayerSnapshot | null = null
  let stopped = false
  let busy = false
  let realtimeConnected = false
  let screenTimer: ReturnType<typeof setInterval> | null = null
  let chatTimer: ReturnType<typeof setTimeout> | null = null
  let weekendTimer: ReturnType<typeof setTimeout> | null = null
  const seen = new Set<string>()

  // Draft state of this seat.
  let draft: DraftState | null = null
  let draftRoomKey: string | null = null
  let draftRun = 0
  let autoConfirmed = false
  let confirmFailures = 0

  // One-shot keys, as the refs of the screen.
  let lobbyStartKey: string | null = null
  let roundStartKey: string | null = null
  let roundReadyRequestKey: string | null = null
  let autoRoundReady: { key: string; attempts: number; settled: boolean } | null = null
  let readyClick: { key: string; at: number } | null = null
  let rejoinAttempted = false

  const origin = new URL(options.supabaseUrl).origin
  const timedFetch: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    if (new URL(url).origin !== origin) throw new Error('refusing a request outside the local endpoint')
    const requestInit: RequestInit = { ...init, redirect: 'error' }
    if (!url.includes(FUNCTION_PATH)) return fetch(input, requestInit)
    const requestBody = typeof init?.body === 'string' ? init.body : ''
    const action = /"action":"([a-z_]+)"/.exec(requestBody)?.[1] ?? 'unknown'
    const startedAt = performance.now()
    try {
      const response = await fetch(input, requestInit)
      const buffer = await response.arrayBuffer()
      const ms = performance.now() - startedAt
      const head = new TextDecoder().decode(buffer.slice(0, 256))
      const failed = !response.ok || head.includes('"ok":false')
      record({
        type: 'request', at: Date.now(), client: index, action, ms, status: response.status, bytes: buffer.byteLength,
        ok: !failed,
        error: failed ? /"error":"([^"]+)"/.exec(head)?.[1] ?? /"code":"([^"]+)"/.exec(head)?.[1] ?? `http-${response.status}` : null,
      })
      return new Response(buffer.byteLength > 0 ? buffer : null, {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      })
    } catch (error) {
      record({
        type: 'request', at: Date.now(), client: index, action, ms: performance.now() - startedAt, status: 0, bytes: 0,
        ok: false, error: `network:${error instanceof Error ? error.name : 'error'}`,
      })
      throw error
    }
  }

  const screenError = (action: string, error: unknown) => {
    record({ type: 'screen-error', at: Date.now(), client: index, action, error: error instanceof Error ? error.message : String(error) })
  }

  const setSnapshot = (next: MultiplayerSnapshot) => {
    snapshot = next
    const room = next.room
    const key = room.status === 'live' && room.live_state
      ? `live:${room.live_state.roundNumber}`
      : `${room.status}:${room.current_round}`
    if (!seen.has(key)) {
      seen.add(key)
      record({ type: 'seen', at: Date.now(), client: index, key })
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

  const seat = () => ({ code: session!.roomCode, playerId: session!.playerId, playerToken: session!.playerToken })

  // --- Draft -------------------------------------------------------------------------------

  const confirmDraft = async (finalDraft: DraftState) => {
    if (!session || !isDraftDone(finalDraft)) return
    const ok = await whileBusy('confirm_draft', async () => {
      if (await draftSync?.flush() === false) throw new Error('draft-progress-not-synced')
      const draftOps = draftSync?.operations() ?? []
      const xi = xiFromDraft(finalDraft)
      const average = Math.round(xi.reduce((sum, entry) => sum + entry.overall, 0) / xi.length)
      const res = await multiplayerRequest('confirm_draft', { ...seat(), average, xi, draftOps })
      if (!res.ok || !res.snapshot) throw new Error(res.error ?? 'confirm-draft-failed')
      setSnapshot(res.snapshot)
      draft = null
      draftSync?.reset()
    })
    if (ok || stopped) return
    // The draft stays on screen with its confirm button. A person presses it again.
    confirmFailures += 1
    if (confirmFailures > CONFIRM_RETRY_LIMIT) return
    const run = draftRun
    await sleep(between([3_000, 8_000]))
    if (!stopped && run === draftRun && draft === finalDraft && snapshot?.room.status === 'drafting') void confirmDraft(finalDraft)
  }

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
      // The same call the server replays in verifyMultiplayerDraftTrace (engineBundle.entry.ts).
      const budget = rerollBudget(false, me.is_member === true)
      draft = startDraft(
        options.pool,
        formation,
        mulberry32(deriveMultiplayerDraftSeed(room.seed, me.slot_number)),
        budget.total,
        room.settings?.stars === true,
        potPicksFor(room.mode),
        budget.adGated,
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

  // Effect "lobby auto start": every seat asks for the draft when the queue room is full or the
  // lobby timer ended.
  const lobbyEffect = (room: MultiplayerRoom, players: MultiplayerPlayer[], nowMs: number) => {
    if (busy) return
    const onlineHumans = players.filter((player) => player.draft_status !== 'left' && !player.is_cpu && multiplayerPlayerOnline(player, nowMs)).length
    if (onlineHumans < multiplayerRoomMinimumHumans(room)) return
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
    void whileBusy('start_draft', async () => {
      const res = await multiplayerRequest('start_draft', seat())
      if (!res.ok || !res.snapshot) throw new Error(res.error ?? 'start-draft-failed')
      setSnapshot(res.snapshot)
    })
  }

  // Effect "auto round start": in a queue room every seat kicks the round off at once.
  const readyEffect = (room: MultiplayerRoom, players: MultiplayerPlayer[], nowMs: number) => {
    if (busy) return
    const liveState = room.live_state ?? null
    if (liveState && !broadcastComplete(liveState, nowMs)) return
    if (!nextMultiplayerRoundAvailable(room, players)) return
    if (!queueRoom(room) && nowMs < Date.parse(room.updated_at) + MULTIPLAYER_TIMING.roundStartTimeoutMs) return
    const key = `${room.id}:${room.current_round}:${room.updated_at}`
    if (roundStartKey === key) return
    roundStartKey = key
    void whileBusy('start_live_round', async () => {
      const res = await multiplayerRequest('start_live_round', { ...seat(), speed: room.settings?.roundSpeed === 'normal' ? 'normal' : 'fast' })
      if (!res.ok || !res.snapshot) throw new Error(res.error ?? 'start-live-round-failed')
      setSnapshot(res.snapshot)
    })
  }

  const markRoundReady = async (liveState: MultiplayerLiveState, roomId: string): Promise<boolean> => {
    const requestKey = `${roomId}:${liveState.roundNumber}:${liveState.createdAt}`
    if (roundReadyRequestKey === requestKey) return false
    roundReadyRequestKey = requestKey
    const ok = await whileBusy('mark_live_ready', async () => {
      const res = await multiplayerRequest('mark_live_ready', seat())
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
    void markRoundReady(liveState, room.id)
  }

  function screenTick(): void {
    if (stopped || !snapshot || !session) return
    const { room, players } = snapshot
    const me = players.find((player) => player.id === session!.playerId)
    if (!me) return
    const nowMs = serverNow()
    if (room.status === 'lobby') lobbyEffect(room, players, nowMs)
    else if (room.status === 'drafting') draftEffect(room, me, nowMs)
    else if (room.status === 'ready') readyEffect(room, players, nowMs)
    else if (room.status === 'live') liveEffect(room, me, nowMs)
  }

  // --- Background traffic of a person in the room ---------------------------------------------

  const scheduleChat = () => {
    if (stopped || behaviour.chatMeanMs <= 0) return
    // Exponential gaps: messages arrive at random, `chatMeanMs` apart on average.
    const delay = Math.max(2_000, -Math.log(1 - random()) * behaviour.chatMeanMs)
    chatTimer = setTimeout(() => {
      if (stopped || !session) return
      void multiplayerRequest('send_chat', {
        ...seat(),
        body: `gol ${Math.floor(random() * 1_000_000)}`,
        clientMessageId: clientRequestId('chat'),
      }).then((res) => {
        if (!res.ok) screenError('send_chat', res.error ?? 'chat-send-failed')
      }).catch((error) => screenError('send_chat', error)).finally(scheduleChat)
    }, delay)
  }

  const scheduleWeekendStatus = (first: boolean) => {
    if (stopped || behaviour.weekendStatusEveryMs <= 0) return
    weekendTimer = setTimeout(() => {
      if (stopped) return
      void multiplayerRequest('weekend_status').catch(() => {}).finally(() => scheduleWeekendStatus(false))
    }, first ? random() * 2_000 : behaviour.weekendStatusEveryMs * (0.9 + random() * 0.2))
  }

  const enterRoom = async (): Promise<void> => {
    const res = options.entry === 'enter_daily'
      ? await multiplayerRequest('enter_daily', {
        playerToken: clientRequestId('daily-player'),
        clientRequestId: clientRequestId('daily-room'),
      })
      : await multiplayerRequest('join_room', { code: options.roomCode, ...(options.savedSeat ?? {}) })
    if (!res.ok || !res.snapshot || !res.session) throw new Error(res.error ?? 'join-room-failed')
    session = res.session
    record({ type: 'joined', at: Date.now(), client: index, playerId: res.session.playerId })
    setSnapshot(res.snapshot)
  }

  const start = async (): Promise<void> => {
    const client = createClient(options.supabaseUrl, options.anonKey, {
      auth: { persistSession: false, autoRefreshToken: true, detectSessionInUrl: false },
      global: { fetch: timedFetch },
      realtime: { transport: options.realtimeTransport },
    })
    supabase = client
    // Count every broadcast this player receives, next to the handlers of the room connection.
    const openChannel = client.channel.bind(client)
    client.channel = ((name: string, channelOptions?: Parameters<typeof openChannel>[1]) => {
      const channel = openChannel(name, channelOptions)
      channel.on('broadcast', { event: '*' }, (message) => {
        record({ type: 'broadcast', at: Date.now(), client: index, event: String(message.event) })
      })
      return channel
    }) as typeof client.channel
    setLoadTestSupabase(client)

    const signedIn = await client.auth.signInWithPassword({ email: options.email, password: options.password })
    if (signedIn.error) throw new Error(`sign-in-failed:${signedIn.error.message}`)

    // What the multiplayer screen reads when it mounts, next to the room: the Weekend card, the
    // chat moderation role and the player's divisão under the title (src/screens/Multiplayer.tsx).
    scheduleWeekendStatus(true)
    void multiplayerRequest('chat_moderation_role').catch(() => {})
    const userId = signedIn.data.user?.id
    if (userId) {
      const seriesStartedAt = performance.now()
      void loadOwnMultiplayerSeriesTable(userId).then((result) => {
        record({
          type: 'request', at: Date.now(), client: index, action: 'rpc:multiplayer_series_table',
          ms: performance.now() - seriesStartedAt, status: result.ok ? 200 : 500, bytes: 0,
          ok: result.ok, error: result.ok ? null : result.error,
        })
      })
    }
    await enterRoom()
    if (stopped || !session || !snapshot) return

    const joined = session
    draftSync = createMultiplayerDraftSync({
      code: joined.roomCode,
      playerId: joined.playerId,
      playerToken: joined.playerToken,
      onSnapshot: setSnapshot,
      onError: (error) => screenError('draft_progress', error),
    })
    connection = await connectMultiplayerRoom({
      roomId: snapshot.room.id,
      code: joined.roomCode,
      session: joined,
      getCachedSnapshot: () => snapshot,
      getIdleState: () => ({ idle: false, idleForMs: 0 }),
    }, {
      onSnapshot: setSnapshot,
      onChat: () => {},
      onRealtimeStatus: (connected) => {
        realtimeConnected = connected
        options.onRealtimeStatus?.(connected)
        record({ type: 'realtime', at: Date.now(), client: index, connected })
      },
      onError: async (error, requestClass) => {
        screenError(requestClass, error)
        // The screen takes the seat back once when the heartbeat says the session is gone.
        if (requestClass !== 'heartbeat' || rejoinAttempted || !isExpiredMultiplayerSessionError(error.message)) return
        if (error.message === 'room-not-found') return
        rejoinAttempted = true
        const res = await multiplayerRequest('join_room', { code: joined.roomCode })
        if (!res.ok) screenError('join_room', res.error ?? 'join-room-failed')
      },
    })
    if (stopped) {
      connection.dispose()
      return
    }
    screenTimer = setInterval(screenTick, SCREEN_TICK_MS)
    scheduleChat()
  }

  const stop = async (stopOptions: { leave?: boolean } = {}): Promise<void> => {
    if (stopped) return
    if (stopOptions.leave && session) {
      // What the screen sends when the player leaves a finished room.
      await multiplayerRequest('leave_room', { ...seat(), abandon: true }).catch(() => {})
    }
    stopped = true
    if (screenTimer) clearInterval(screenTimer)
    if (chatTimer) clearTimeout(chatTimer)
    if (weekendTimer) clearTimeout(weekendTimer)
    draftSync?.reset()
    connection?.dispose()
    if (supabase) {
      await supabase.auth.stopAutoRefresh().catch(() => {})
      await supabase.removeAllChannels().catch(() => {})
      void supabase.realtime.disconnect()
    }
  }

  return {
    start,
    stop,
    state: () => ({
      status: snapshot?.room.status ?? null,
      round: snapshot?.room.current_round ?? null,
      playerId: session?.playerId ?? null,
      realtime: realtimeConnected,
    }),
  }
}
