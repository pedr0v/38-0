// Local-only fixture: never imported by either Worker entrypoint.
import { DurableObject } from 'cloudflare:workers'
import type { RoomInit, RoomLog, RoomState } from '../../../supabase/functions/_shared/mpCore/room.ts'
import { RoomDO } from '../../../workers/mp-rooms/src/index.ts'
import { roomDeps } from '../../../workers/mp-rooms/src/roomDeps.ts'
import { RoomPersistence } from '../../../workers/mp-rooms/src/roomPersistence.ts'
import { RoomRuntime } from '../../../workers/mp-rooms/src/roomRuntime.ts'

// The real RoomDO, plus one read-only RPC for the tests: what its storage holds.
export class RoomProbe extends RoomDO {
  async stored(): Promise<{ tables: string[]; alarm: number | null }> {
    const tables: string[] = []
    // Not the runtime's own tables (`_cf_...`, and `__miniflare_do_name` in a local run).
    for (const row of this.ctx.storage.sql.exec("select name from sqlite_master where type = 'table' and substr(name, 1, 1) <> '_' order by name")) tables.push(String(row.name))
    return { tables, alarm: await this.ctx.storage.getAlarm() }
  }

  // A room in `ready` stored as given, then the alarm at `now` through the runtime and the deps
  // RoomDO runs (roomDeps.ts): the kickoff builds the round with the engine bundle, here in workerd.
  // `now` is the caller's, so the round matches the same input reduced in Node.
  async kickoff(state: RoomState, now: number): Promise<{ error: string | null; logs: RoomLog[]; state: RoomState | null }> {
    new RoomPersistence(this.ctx.storage).commit(state)
    const logs: RoomLog[] = []
    const runtime = new RoomRuntime(this.ctx.storage, roomDeps, (entry) => logs.push(entry))
    const applied = runtime.input({ type: 'alarm' }, now)
    return { error: applied.error, logs, state: runtime.state() }
  }

  // A room stored as given, then RoomDO's own alarm: the path a hibernated room wakes on, with no
  // pool in memory. Returns what the room stored.
  async alarmOn(state: RoomState): Promise<RoomState | null> {
    new RoomPersistence(this.ctx.storage).commit(state)
    await this.alarm()
    return new RoomPersistence(this.ctx.storage).read()
  }
}

interface Env {
  FIXTURE_ROOMS: DurableObjectNamespace
  REAL_ROOMS: DurableObjectNamespace<RoomProbe>
  // The bucket RoomDO reads its replay pools from (workers/mp-rooms/src/roomPools.ts), local here.
  REPLAY_POOLS: R2Bucket
}

export class PersistenceFixture extends DurableObject {
  readonly #generation = crypto.randomUUID()
  #failLate = false
  readonly #persistence = new RoomPersistence({
    sql: {
      exec: (query, ...bindings) => {
        // cmd comes after core and chat in the actual write batch. Abort the real workerd
        // transaction here, rather than mocking SQLite or transactionSync themselves.
        if (this.#failLate && query.startsWith('insert') && bindings[0] === 'cmd') throw new Error('fixture-write-failed')
        return this.ctx.storage.sql.exec(query, ...bindings)
      },
    },
    transactionSync: (run) => this.ctx.storage.transactionSync(run),
  })

  async fetch(request: Request): Promise<Response> {
    const operation = new URL(request.url).pathname.split('/').at(-1)
    if (operation === 'restart') {
      this.ctx.abort('fixture restart')
      return new Response(null, { status: 500 })
    }
    if (operation === 'write' || operation === 'fail') {
      const next = await request.json<RoomState>()
      this.#failLate = operation === 'fail'
      try {
        this.#persistence.commit(next)
      } catch (error) {
        if (!(error instanceof Error) || error.message !== 'fixture-write-failed') throw error
        return Response.json({ state: this.#persistence.read() }, { status: 409 })
      } finally {
        this.#failLate = false
      }
    }
    return Response.json({ generation: this.#generation, state: this.#persistence.read() })
  }
}

export default {
  async fetch(request, env) {
    const [, room, operation] = new URL(request.url).pathname.split('/')
    if (room === 'pool' && request.method === 'PUT') {
      // A replay pool file put where RoomDO looks for it: /pool/v<engine>/<group>.json.
      const stored = await env.REPLAY_POOLS.put(new URL(request.url).pathname.slice('/pool/'.length), await request.text())
      if (!stored) return new Response('replay pool put refused', { status: 500 })
      return Response.json({ etag: stored.etag, size: stored.size })
    }
    if (room === 'engine-round' && request.method === 'POST') {
      const { state, now } = await request.json<{ state: RoomState; now: number }>()
      return Response.json(await env.REAL_ROOMS.getByName(operation ?? 'engine').kickoff(state, now))
    }
    if (room === 'real-alarm' && request.method === 'POST') {
      return Response.json({ state: await env.REAL_ROOMS.getByName(operation ?? 'alarm').alarmOn(await request.json<RoomState>()) })
    }
    if (room === 'real-ws') {
      // The real RoomDO in workerd: the create RPC, then a WebSocket upgrade forwarded as mp-api
      // will forward it (tests/mp-workers-runtime.test.ts opens the socket from Node).
      const stub = env.REAL_ROOMS.getByName(operation ?? 'ws')
      const params = new URL(request.url).searchParams
      if (params.has('tables')) return Response.json(await stub.stored())
      // The seat check mp-api makes at the join limit (RoomDO.seatHeld), through the binding.
      if (params.has('seat')) return Response.json({ seated: await stub.seatHeld(params.get('seat') ?? '') })
      // The deletion of an account mp-api brings from the deletion queue (RoomDO.accountDeleted).
      if (params.has('deleted')) return Response.json({ taken: await stub.accountDeleted(params.get('deleted') ?? '') })
      if (request.method !== 'POST') return stub.fetch(request)
      const init = await request.json<RoomInit>()
      const created = await stub.create(init)
      const again = await stub.create(init)
      return Response.json({ created, again })
    }
    if (room !== 'one' && room !== 'two') return new Response(null, { status: 404 })
    const stub = env.FIXTURE_ROOMS.getByName(room)
    if (operation === 'restart') {
      try {
        await stub.fetch(request)
      } catch {
        // An aborted object rejects its caller; the next request gets a new incarnation.
      }
      return new Response(null, { status: 204 })
    }
    return stub.fetch(request)
  },
} satisfies ExportedHandler<Env>
