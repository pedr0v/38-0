// Replay pools for the tests of the Durable Object room: a bucket that answers as R2 does
// (workers/mp-rooms/src/roomPools.ts reads it), and the pool file of a competition built from the
// squads of this checkout, as `npm run replay-pools:upload` writes it.
import { getPool, loadPool } from '../src/data/squads'
import type { League, Squad } from '../src/data/types'
import { xiFromDraft } from '../src/engine/dailyReplay'
import { potPicksFor, reroll, rerollBudget, startDraft } from '../src/engine/draft'
import { FORMATIONS } from '../src/engine/formations'
import { mulberry32 } from '../src/engine/rng'
import { deriveMultiplayerDraftSeed } from '../src/multiplayer'
import { autoCompleteMultiplayerDraft, type MultiplayerDraftTraceOp } from '../src/multiplayerDraft'
import type { MpConfirmDraftArgs, MpDraftOp } from '../supabase/functions/_shared/mpCore/protocol.ts'
import { multiplayerReplayPoolGroup, multiplayerReplayPoolPath, type ReplayPoolFile } from '../supabase/functions/_shared/multiplayerAutoDrafts.ts'
import type { ReplayPoolBucket, ReplayPoolObject } from '../workers/mp-rooms/src/roomPools.ts'

export interface PoolRoomKind {
  competition: string
  league: string
  mode: string
  capacity: number
}

// The path and the text of the file a room of this kind drafts from. The squads are whole (the
// upload drops display-only fields, scripts/build-engine-bundle.mjs): the draft reads none of them.
export async function roomPoolFile(kind: PoolRoomKind, engineVersion: number): Promise<{ path: string; body: string }> {
  const group = multiplayerReplayPoolGroup(kind.competition)
  if (!group) throw new Error(`no pool group for ${kind.competition}`)
  const isCup = kind.mode === 'copadobrasil' || kind.mode === 'facup'
  const league = kind.league as League
  await loadPool(league, isCup, engineVersion)
  const pools = { [`${kind.league}:${isCup ? 'cup' : 'base'}`]: getPool(league, isCup, engineVersion) }
  return {
    path: multiplayerReplayPoolPath(group, engineVersion),
    body: JSON.stringify({ engineVersion, pool: group, generatedAt: '2026-11-27T12:00:00.000Z', pools }),
  }
}

// An R2 bucket in memory: an etag per upload, a conditional read that sends no body when the etag
// is the same, and switches for the failures the cache has to live with.
export class FakeBucket implements ReplayPoolBucket {
  readonly files = new Map<string, { body: string; etag: string; size?: number }>()
  // Every read asked: the key and the etag it was conditional on.
  readonly gets: { key: string; etag: string | null }[] = []
  // How many reads got a body.
  bodies = 0
  // A read throws this.
  fail: Error | null = null
  // A read waits for this before it answers.
  hold: Promise<void> | null = null
  private uploads = 0

  put(key: string, body: string, size?: number): string {
    this.uploads += 1
    const etag = `etag-${this.uploads}`
    this.files.set(key, { body, etag, size })
    return etag
  }

  async get(key: string, options?: { onlyIf: { etagDoesNotMatch: string } }): Promise<ReplayPoolObject | null> {
    this.gets.push({ key, etag: options?.onlyIf.etagDoesNotMatch ?? null })
    if (this.hold) await this.hold
    if (this.fail) throw this.fail
    const file = this.files.get(key)
    if (!file) return null
    const size = file.size ?? new TextEncoder().encode(file.body).length
    if (options && options.onlyIf.etagDoesNotMatch === file.etag) return { etag: file.etag, size }
    this.bodies += 1
    return { etag: file.etag, size, text: async () => file.body }
  }
}

export interface HonestDraftRoom {
  seed: number
  league: string
  mode: string
  stars: boolean
  engineVersion: number
}

// What an honest client confirms: the draft of its seat dealt as the client deals it (the seed of
// the slot, the formation, the re-roll budget of the seat, the squads of the room's pool), `rerolls`
// re-rolls first, then the client's own auto-complete (autoCompleteMultiplayerDraft, what the app
// runs when its timer hits zero). The trace is every op the client recorded; the XI is the draft's.
export function honestConfirm(
  room: HonestDraftRoom,
  pool: ReplayPoolFile,
  seat: { slot: number; formationId: string; member: boolean },
  rerolls = 0,
): MpConfirmDraftArgs {
  const isCup = room.mode === 'copadobrasil' || room.mode === 'facup'
  const squads = pool.pools[`${room.league}:${isCup ? 'cup' : 'base'}`] as Squad[] | undefined
  if (!squads?.length) throw new Error(`no squads for ${room.league} in the pool`)
  const formation = FORMATIONS.find((item) => item.id === seat.formationId)
  if (!formation) throw new Error(`no formation ${seat.formationId}`)
  const budget = rerollBudget(false, seat.member)
  let draft = startDraft(
    squads,
    formation,
    mulberry32(deriveMultiplayerDraftSeed(room.seed, seat.slot)),
    budget.total,
    room.stars,
    potPicksFor(room.mode),
    budget.adGated,
    room.engineVersion,
  )
  const ops: MultiplayerDraftTraceOp[] = []
  for (let index = 0; index < rerolls; index += 1) {
    ops.push(['r'])
    draft = reroll(draft)
  }
  draft = autoCompleteMultiplayerDraft(draft, (op) => ops.push(op))
  return { ops: ops.map((op) => [...op] as MpDraftOp), xi: xiFromDraft(draft).map((entry) => ({ pos: entry.pos, name: entry.name, overall: entry.overall })) }
}
