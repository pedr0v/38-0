// mp-rooms: the Worker that holds the Durable Object classes (issue #1, "Components").
//
// It deploys rarely, because a deploy restarts every room. It has no public route: mp-api reaches
// a room through its Durable Object binding (ROOMS, `script_name` mp-rooms): the WebSocket
// upgrade of `GET /v1/rooms/<code>/ws` goes to RoomDO's fetch, the room's creation to the
// `create` RPC, the seat check of a ticket at the join limit to the `seatHeld` RPC and the deletion
// of an account to the `accountDeleted` RPC. This Worker's own fetch answers 404. The rooms reach
// mp-api through two service bindings to named entrypoints, neither of them a route: MP_AUTH
// (RoomAuth) and EFFECTS (RoomEffects).
//
// RoomDO is the shell around the pure reducer (roomRuntime.ts) and the socket hub (roomSockets.ts):
// hibernatable WebSockets, the alarm and the outbox. A command reaches the reducer only from a
// socket whose ticket the room verified (MAC with MP_TICKET_SECRET, nonce, lifetime): no RPC takes
// an actor, ticket claims or a reducer input, and the hub builds every input itself, so a caller
// never chooses the type of an input, which is what decides how much it may add to the room
// (roomInputBudget). The outbox drains to mp-api's `RoomEffects` entrypoint through the service
// binding EFFECTS (workers/mp-api/src/roomEffects.ts applies the directory effects; every other
// kind is answered `retry` and waits). The engine's round builder, auto drafts and draft verifier
// are connected (roomDeps.ts: the bundle's, through the shells the Edge Function runs too,
// _shared/multiplayerLiveRound.ts, _shared/multiplayerAutoDrafts.ts and
// _shared/multiplayerConfirmDraft.ts). The auto drafts and the replay of a confirm use the room's
// replay pool, a file of the R2 bucket REPLAY_POOLS that the room reads before every input of its
// lobby and its draft (roomPools.ts); without the file the draft does not start and is tried again,
// and a confirm keeps the XI it carries (fail-open).
import { instrumentDurableObjectWithSentry, withSentry } from '@sentry/cloudflare'
import { DurableObject } from 'cloudflare:workers'
import { isRoomAccountId, type RoomInit, type RoomLog } from '../../../supabase/functions/_shared/mpCore/room.ts'
import type { RoomAccountAuth } from '../../../supabase/functions/_shared/mpCore/roomTicket.ts'
import { roomDepsWith } from './roomDeps.ts'
import { RoomPoolHolder, roomPools, type ReplayPoolBucket } from './roomPools.ts'
import { RoomRuntime, roomSendTo, type RoomApplied, type RoomEffectsBinding } from './roomRuntime.ts'
import { RoomSocketHub, roomClientKey, type RoomSocket, type RoomSocketAttachment } from './roomSockets.ts'
import { errorName } from '../../../supabase/functions/_shared/errorLabel.ts'
import { localTraceRequest, sentryEnabled, workerSentryOptions, type SentryEnv } from '../../shared/src/sentry.ts'

// What the room asks mp-api about the accounts of its ticket sockets: their authorization
// versions, roles and bans (roomTicket.ts, revocation). The RoomAuth entrypoint of mp-api
// (workers/mp-api/src/index.ts), reached through a service binding, never a public route.
export interface RoomAuthService {
  subscribeReport(roomId: string, userId: string): Promise<unknown>
  roomAccountAuth(userIds: string[]): Promise<RoomAccountAuth[]>
}

export interface RoomEnv extends SentryEnv {
  // Secrets shared with mp-api (`wrangler secret put`, never in git). Unset: every ticket fails
  // and only spectators get in.
  MP_TICKET_SECRET?: string
  MP_TICKET_SECRET_PREVIOUS?: string
  // Service binding to mp-api's RoomAuth entrypoint (wrangler.jsonc). Unset: the room asks
  // nothing; a ticket's admin and moderator roles count ROOM_AUTH_VALID_MS after its issue.
  MP_AUTH?: RoomAuthService
  // Service binding to mp-api's RoomEffects entrypoint (wrangler.jsonc): where the alarm sends the
  // outbox. Unset: every outbox row waits (`sink-unavailable`).
  EFFECTS?: RoomEffectsBinding
  // The R2 bucket of the replay pools (wrangler.jsonc), `v<engine>/<group>.json`. Unset, or without
  // the file of a room's competition and engine version: that room's draft does not start
  // (`draft-verifier-unavailable`, tried again), and its log says which file is missing.
  REPLAY_POOLS?: R2Bucket
}

// R2Bucket as the pool cache reads it (roomPools.ts): a plain read, or a read that sends the body
// only when the etag is another.
function poolBucketOf(bucket: R2Bucket | undefined): ReplayPoolBucket | null {
  if (!bucket) return null
  return { get: (key, options) => (options ? bucket.get(key, { onlyIf: options.onlyIf }) : bucket.get(key)) }
}

// One JSON line per entry: ids, kinds, sizes and error codes (RoomLog carries seat and socket ids,
// never an account id, a name, chat text or a ticket).
function logLine(entry: RoomLog): void {
  const line = JSON.stringify({ source: 'mp-rooms', level: entry.level, message: entry.message, ...entry.data })
  if (entry.level === 'error') console.error(line)
  else if (entry.level === 'warn') console.warn(line)
  else console.log(line)
}

function socketOf(ws: WebSocket): RoomSocket {
  return {
    send: (text) => ws.send(text),
    close: (code, reason) => ws.close(code, reason),
    attachment: () => (ws.deserializeAttachment() as RoomSocketAttachment | null) ?? null,
    attach: (value) => ws.serializeAttachment(value),
  }
}

class RoomDOBase extends DurableObject<RoomEnv> {
  #runtime?: RoomRuntime
  #sockets?: RoomSocketHub
  // The salt of this incarnation's client keys (roomClientKey): an address is never kept as such.
  readonly #clientSalt = crypto.randomUUID()
  #addressMissingLogged = false
  // The replay pool this room draws its draft from (roomPools.ts), read before its inputs.
  readonly #pool = new RoomPoolHolder(roomPools, () => poolBucketOf(this.env.REPLAY_POOLS), logLine)

  constructor(ctx: DurableObjectState, env: RoomEnv) {
    super(ctx, env)
    // Answered by the runtime without waking the object (issue #1, "Presence").
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'))
    // After a restart the state still lists the connections of sockets that are gone.
    void ctx.blockConcurrencyWhile(async () => {
      if (!this.#holdsRoom()) return
      await this.#readPool()
      this.#hub().reconcile()
      await this.#schedule()
    })
  }

  // Whether this object was ever made a room (`create` wrote its tables). mp-api forwards the
  // WebSocket of any 7-character code: an object nobody created answers without writing anything,
  // so a code that does not exist costs a request and never storage.
  #holdsRoom(): boolean {
    if (this.#runtime) return true
    for (const row of this.ctx.storage.sql.exec("select 1 as found from sqlite_master where type = 'table' and name = 'room_rows'")) return row.found === 1
    return false
  }

  #room(): RoomRuntime {
    if (!this.#runtime) {
      const deps = roomDepsWith((competition, engineVersion) => this.#pool.pool(competition, engineVersion), logLine)
      this.#runtime = new RoomRuntime(this.ctx.storage, deps, logLine)
    }
    return this.#runtime
  }

  // Before anything that hands the room an input (a frame, a closed socket, the alarm, the sockets
  // lost in a restart): any input runs the room's own time step, which may start the draft or
  // sweep an expired one, and both draw from the pool. A room past its draft reads nothing. It
  // never throws, and waits for R2 for ROOM_POOL_READ_TIMEOUT_MS at most.
  async #readPool(): Promise<void> {
    await this.#pool.prepare(this.#room().state())
  }

  #hub(): RoomSocketHub {
    if (!this.#sockets) {
      this.#sockets = new RoomSocketHub({
        runtime: () => this.#room(),
        sockets: () => this.ctx.getWebSockets().map(socketOf),
        secrets: () => [this.env.MP_TICKET_SECRET, this.env.MP_TICKET_SECRET_PREVIOUS],
        clock: () => Date.now(),
        log: logLine,
        newSocketId: () => crypto.randomUUID(),
        subscribeReport: (roomId, userId) => this.env.MP_AUTH?.subscribeReport(roomId, userId) ?? Promise.resolve(null),
        accountAuth: this.env.MP_AUTH ? (userIds) => this.env.MP_AUTH!.roomAccountAuth(userIds) : undefined,
      })
    }
    return this.#sockets
  }

  // The WebSocket upgrade mp-api forwards, untouched: CF-Connecting-IP is the address Cloudflare
  // saw (a client cannot set it). Anything else: 426. An address past its upgrade bucket: 429.
  // Without a readable address (never through Cloudflare's edge) the request shares one bucket
  // with every other such request (roomSockets.ts), logged once per incarnation.
  async fetch(request: Request): Promise<Response> {
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
      return Response.json({ ok: false, error: 'upgrade-required' }, { status: 426 })
    }
    if (!this.#holdsRoom() || !this.#room().state()) return Response.json({ ok: false, error: 'room-not-found' }, { status: 404 })
    const clientKey = await roomClientKey(request.headers.get('CF-Connecting-IP'), this.#clientSalt)
    if (clientKey == null && !this.#addressMissingLogged) {
      this.#addressMissingLogged = true
      logLine({ level: 'warn', message: 'client-address-missing', data: {} })
    }
    if (!this.#hub().admit(clientKey)) return Response.json({ ok: false, error: 'rate-limited' }, { status: 429, headers: { 'Retry-After': '1' } })
    const pair = new WebSocketPair()
    const [client, server] = [pair[0], pair[1]]
    this.ctx.acceptWebSocket(server)
    this.#hub().accept(socketOf(server), clientKey)
    await this.#schedule()
    return new Response(null, { status: 101, webSocket: client })
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    await this.#readPool()
    await this.#hub().message(socketOf(ws), message)
    await this.#schedule()
  }

  async webSocketClose(ws: WebSocket): Promise<void> {
    await this.#readPool()
    this.#hub().closed(socketOf(ws))
    await this.#schedule()
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    await this.#readPool()
    this.#hub().closed(socketOf(ws))
    await this.#schedule()
  }

  // mp-api creates the room before its first ticket.
  async create(init: RoomInit): Promise<RoomApplied> {
    const applied = this.#room().create(init, Date.now())
    await this.#schedule()
    return applied
  }

  // mp-api asks, for a ticket of an account at the join limit (workers/mp-api/src/rooms.ts),
  // whether that account holds a seat here: a reconnect. Read only: an object nobody created
  // answers false and writes nothing, as the WebSocket of an unknown code does. Takes an account
  // id and answers a boolean, never an input, an actor or ticket claims.
  async seatHeld(userId: string): Promise<boolean> {
    if (typeof userId !== 'string' || !this.#holdsRoom()) return false
    return this.#room().seatHeld(userId)
  }

  // mp-api tells the room an account was deleted (the deletion queue Postgres fills for every room
  // the account has a member row in, hosts or subscribes to): the room forgets the account and keeps it out
  // (RoomSocketHub.accountDeleted, mpCore/room.ts deleteAccount). Takes an account id and answers
  // whether the room took it, never an input, an actor or ticket claims. An object nobody created
  // answers true and writes nothing (no room holds the account there); a malformed id answers false
  // and writes nothing.
  async accountDeleted(userId: string): Promise<boolean> {
    if (!isRoomAccountId(userId)) {
      logLine({ level: 'warn', message: 'account-deleted-invalid', data: {} })
      return false
    }
    if (!this.#holdsRoom()) return true
    await this.#readPool()
    const taken = this.#hub().accountDeleted(userId)
    await this.#schedule()
    return taken
  }

  // Cloudflare retries a throwing alarm only a few times, so this one never throws: it logs, and
  // always sets the next alarm (issue #1, "Alarm rule"). Every step checks the state first, so an
  // early or repeated alarm does nothing.
  async alarm(): Promise<void> {
    if (!this.#holdsRoom()) return
    try {
      const room = this.#room()
      const hub = this.#hub()
      await this.#readPool()
      if (room.state()) hub.publish(room.input({ type: 'alarm' }, Date.now()))
      hub.sweep()
      await hub.checkAuth()
      await room.deliver(roomSendTo(this.env.EFFECTS), () => Date.now(), (applied) => hub.publish(applied))
    } catch (error) {
      logLine({ level: 'error', message: 'room-alarm-failed', data: { error: errorName(error) } })
    } finally {
      await this.#schedule()
    }
  }

  async #schedule(): Promise<void> {
    const now = Date.now()
    const times = [this.#room().nextAlarm(now), this.#hub().nextDeadline()].filter((time): time is number => time != null)
    if (times.length === 0) await this.ctx.storage.deleteAlarm()
    else await this.ctx.storage.setAlarm(Math.max(now, Math.min(...times)))
  }
}

// Without SENTRY_DSN the SDK is initialized disabled and sends nothing; the room answers the same
// (tests/mp-workers-sentry.test.ts).
export const RoomDO = instrumentDurableObjectWithSentry((env: RoomEnv) => workerSentryOptions(env, 'mp-rooms'), RoomDOBase)

const handler: { fetch(request: Request, env: RoomEnv, ctx: ExecutionContext): Response } = {
  fetch() {
    return Response.json({ ok: false, error: 'not-found' }, { status: 404 })
  },
}

const reported = withSentry<RoomEnv, unknown, unknown, typeof handler>((env) => workerSentryOptions(env, 'mp-rooms'), { ...handler })

export default {
  fetch(request, env, ctx) {
    return sentryEnabled(env) ? reported.fetch(localTraceRequest(request), env, ctx) : handler.fetch(request, env, ctx)
  },
} satisfies ExportedHandler<RoomEnv>
