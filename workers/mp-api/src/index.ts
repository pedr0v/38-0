// mp-api: the Worker's entry (issue #1). The HTTPS routes live in handler.ts; this module adds
// what only the Workers runtime can load: the RPC entrypoints the rooms call. mp-rooms reaches
// them through service bindings (workers/mp-rooms/wrangler.jsonc, `entrypoint`), never through a
// route: neither has a `fetch`, so nothing outside a Worker that binds them can call them.
//
//   - RoomAuth (MP_AUTH): the authorization version, the roles and the chat ban of the accounts a
//     room asks about (roomAuth.ts).
//   - RoomEffects (EFFECTS): the effect sink of the rooms (roomEffects.ts). The alarm of a room
//     sends each row of its outbox to `apply`, which never throws: what it cannot apply it answers
//     `retry`, and a throw on the way is a retry in the room too (roomRuntime.ts, deliver).
//
// The cron (wrangler.jsonc `triggers`, every minute) delivers the deletion queue of the rooms
// (roomDeletions.ts, migration 0255): each deleted account to every room that must forget it,
// through the ROOMS binding (RoomDO.accountDeleted).
import { withSentry } from '@sentry/cloudflare'
import { WorkerEntrypoint } from 'cloudflare:workers'
import type { RoomAccountAuth } from '../../../supabase/functions/_shared/mpCore/roomTicket.ts'
import { openWriteDb } from './db.ts'
import type { Env } from './env.ts'
import { handleRequest } from './handler.ts'
import { roomAccountAuth } from './roomAuth.ts'
import { deliverAccountDeletions, subscribeRoomAccount, type RoomDeletionStub, type RoomSubscription } from './roomDeletions.ts'
import { applyRoomEffect, type RoomEffectAnswer } from './roomEffects.ts'
import { errorName } from '../../../supabase/functions/_shared/errorLabel.ts'
import { localTraceRequest, sentryEnabled, workerSentryOptions } from '../../shared/src/sentry.ts'

export class RoomAuth extends WorkerEntrypoint<Env> {
  async subscribeReport(roomId: string, userId: string): Promise<RoomSubscription | null> {
    try {
      const db = openWriteDb(this.env)
      if (!db) throw new Error('writer unavailable')
      try {
        return await subscribeRoomAccount(db.sql, roomId, userId)
      } finally {
        this.ctx.waitUntil(db.close())
      }
    } catch (error) {
      // Do not forward a database message through the binding: it can quote account ids.
      console.error(JSON.stringify({ evt: 'mp-api-report-subscribe-error', error: errorName(error) }))
      return null
    }
  }

  roomAccountAuth(userIds: string[]): Promise<RoomAccountAuth[]> {
    return roomAccountAuth(this.env, userIds, { waitUntil: (promise) => this.ctx.waitUntil(promise) })
  }
}

// One JSON line per effect: ids, kind, sequence, outcome and error codes only (roomEffects.ts).
function effectLog(line: Record<string, unknown>): void {
  const text = JSON.stringify(line)
  if (line.outcome === 'retry') console.warn(text)
  else console.log(text)
}

export class RoomEffects extends WorkerEntrypoint<Env> {
  apply(envelope: unknown): Promise<RoomEffectAnswer> {
    return applyRoomEffect(envelope, {
      openDb: () => openWriteDb(this.env),
      waitUntil: (promise) => this.ctx.waitUntil(promise),
      log: effectLog,
    })
  }
}

// One JSON line per run of the deletion queue: counts and error classes only (roomDeletions.ts).
function deletionLog(line: Record<string, unknown>): void {
  const text = JSON.stringify(line)
  if (line.level === 'error') console.error(text)
  else if (line.level === 'warn') console.warn(text)
  else console.log(text)
}

const handler = {
  fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    return handleRequest(request, env, { waitUntil: (promise) => ctx.waitUntil(promise) })
  },
  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    const rooms = env.ROOMS
    await deliverAccountDeletions({
      openDb: () => openWriteDb(env),
      room: rooms ? (code) => rooms.getByName(code) as unknown as RoomDeletionStub : null,
      waitUntil: (promise) => ctx.waitUntil(promise),
      log: deletionLog,
    })
  },
} satisfies ExportedHandler<Env>

// withSentry patches the object it gets, so it wraps a copy. Without SENTRY_DSN a request runs the
// plain handler: no SDK on the path at all.
const reported = withSentry<Env, unknown, unknown, typeof handler>((env) => workerSentryOptions(env, 'mp-api'), { ...handler })

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    return sentryEnabled(env) ? reported.fetch(localTraceRequest(request), env, ctx) : handler.fetch(request, env, ctx)
  },
  scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    return (sentryEnabled(env) ? reported : handler).scheduled(controller, env, ctx)
  },
} satisfies ExportedHandler<Env>
