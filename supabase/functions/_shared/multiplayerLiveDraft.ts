// Storage and request flow of the Weekend League live draft. The rules live in
// src/multiplayerLiveDraft.ts. This module only reads, advances, writes and commits.
//
// One row of multiplayer_live_drafts keeps one room draft:
//   core  - start time, humans and seed (the draw seed of a legacy draft, a rollback guard in a
//           new one; see LiveDraftCore.seed). Every request reads it.
//   heavy - deck, fillers and stream seeds. A request reads it only when liveDraftNeedsHeavy is true.
//   state - rounds, choices and picks. Writes use an optimistic version check.
import {
  LIVE_DRAFT_RULES,
  LIVE_DRAFT_VERSION,
  advanceLiveDraft,
  applyLiveDraftAct,
  buildLiveDraftStatics,
  combineLiveDraftPool,
  initialLiveDraftState,
  liveDraftCurrentRound,
  liveDraftNeedsHeavy,
  liveDraftView,
  liveDraftXI,
  type LiveDraftActResult,
  type LiveDraftCore,
  type LiveDraftHeavy,
  type LiveDraftRandom,
  type LiveDraftState,
  type LiveDraftView,
} from '../../../src/multiplayerLiveDraft.ts'
import { liveDraftStarSquadIds } from '../../../src/multiplayerLiveDraftStars.ts'

type Row = Record<string, unknown>

export type LiveDraftRow = {
  roomId: string
  version: number
  core: LiveDraftCore
  state: LiveDraftState
  heavy: LiveDraftHeavy | null
}

export type LiveDraftCommitInput = {
  roomId: string
  startedAt: string
  entries: { playerId: string; xi: Row[] }[]
  now: string
}

export type LiveDraftDb = {
  read: (roomId: string, options: { heavy: boolean }) => Promise<Row | null>
  // Insert or replace the row of a room. A retried start after a rollback replaces the old row.
  upsert: (row: { room_id: string; version: number; core: LiveDraftCore; heavy: LiveDraftHeavy; state: LiveDraftState }) => Promise<void>
  // Writes the state only when the stored version is expectedVersion. False means a conflict.
  updateState: (roomId: string, expectedVersion: number, state: LiveDraftState) => Promise<boolean>
  // Calls commit_multiplayer_live_draft_xis. It returns the committed count and the room status,
  // or the error message. A closed window or a confirmed seat is not an error.
  commitXIs: (input: LiveDraftCommitInput) => Promise<{ committed: number; status: string | null; error: string | null }>
}

export type LiveDraftResponse = {
  liveDraft: LiveDraftView & { version: number }
  roomStatus: string
  result?: LiveDraftActResult
}

// roomChanged is true when a commit changed player rows, so the caller must drop its snapshot caches.
export type LiveDraftOutcome = { body: LiveDraftResponse; roomChanged: boolean }

type LiveDraftMutation = (
  core: LiveDraftCore,
  state: LiveDraftState,
  nowMs: number,
) => { state: LiveDraftState; changed: boolean; result?: LiveDraftActResult }

type LiveDraftUpdate = {
  core: LiveDraftCore
  state: LiveDraftState
  version: number
  nowMs: number
  wrote: boolean
  result?: LiveDraftActResult
}

export const LIVE_DRAFT_CAS_ATTEMPTS = 25
// The forced finish advances one day past the start. Every round is settled by then.
const FORCE_FINISH_AFTER_MS = 24 * 60 * 60 * 1000
// A finished draft with uncommitted humans after this delay gets a second commit pass.
const COMMIT_RETRY_AFTER_MS = 10_000
const HEAVY_CACHE_LIMIT = 8

// heavy does not change after the start, so each isolate can keep it. A retried start replaces the
// row with a new heavy, so the key includes core.id, the random id of the init (a legacy core has
// no id; its heavy was a function of the room, and core.startsAt told a retried start apart).
const heavyCache = new Map<string, LiveDraftHeavy>()

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function heavyKey(roomId: string, core: LiveDraftCore): string {
  return `${roomId}:${core.startsAt}:${core.id ?? ''}`
}

function rememberHeavy(key: string, heavy: LiveDraftHeavy): void {
  heavyCache.delete(key)
  heavyCache.set(key, heavy)
  while (heavyCache.size > HEAVY_CACHE_LIMIT) {
    const oldest = heavyCache.keys().next().value
    if (oldest === undefined) break
    heavyCache.delete(oldest)
  }
}

// The random source of a new draft: uniform uint32 values from the CSPRNG (crypto.getRandomValues),
// fetched in blocks. It throws when the CSPRNG is not available, so the draft does not start.
export function liveDraftCsprng(): LiveDraftRandom {
  const block = new Uint32Array(1024)
  let next = block.length
  return () => {
    if (next >= block.length) {
      crypto.getRandomValues(block)
      next = 0
    }
    return block[next++]
  }
}

export async function loadLiveDraft(
  db: LiveDraftDb,
  roomId: string,
  options: { heavy: boolean },
): Promise<LiveDraftRow | null> {
  const raw = await db.read(roomId, options)
  if (!raw || !raw.core || !raw.state) return null
  const heavy = options.heavy && raw.heavy && typeof raw.heavy === 'object' ? raw.heavy as LiveDraftHeavy : null
  return {
    roomId,
    version: Number(raw.version ?? 0),
    core: raw.core as LiveDraftCore,
    state: raw.state as LiveDraftState,
    heavy,
  }
}

async function loadForAdvance(
  db: LiveDraftDb,
  roomId: string,
  nowFor: (core: LiveDraftCore) => number,
): Promise<{ row: LiveDraftRow; heavy: LiveDraftHeavy | null; nowMs: number }> {
  const row = await loadLiveDraft(db, roomId, { heavy: false })
  if (!row) throw new Error('live-draft-missing')
  const nowMs = nowFor(row.core)
  if (!liveDraftNeedsHeavy(row.core, row.state, nowMs)) return { row, heavy: null, nowMs }
  const cached = heavyCache.get(heavyKey(roomId, row.core))
  if (cached) return { row, heavy: cached, nowMs }
  const heavyRow = await loadLiveDraft(db, roomId, { heavy: true })
  if (!heavyRow?.heavy) throw new Error('live-draft-missing')
  rememberHeavy(heavyKey(roomId, heavyRow.core), heavyRow.heavy)
  return { row: heavyRow, heavy: heavyRow.heavy, nowMs: nowFor(heavyRow.core) }
}

// Heavy for a row that the caller already read. It uses the isolate cache before the database.
async function heavyForCore(db: LiveDraftDb, roomId: string, core: LiveDraftCore): Promise<LiveDraftHeavy> {
  const cached = heavyCache.get(heavyKey(roomId, core))
  if (cached) return cached
  const heavyRow = await loadLiveDraft(db, roomId, { heavy: true })
  if (!heavyRow?.heavy) throw new Error('live-draft-missing')
  rememberHeavy(heavyKey(roomId, heavyRow.core), heavyRow.heavy)
  return heavyRow.heavy
}

// The CAS loop: read, advance, apply the optional mutation, then write with a version check.
// A conflict reads the row again and repeats every step.
export async function updateLiveDraft(
  db: LiveDraftDb,
  roomId: string,
  nowFor: (core: LiveDraftCore) => number,
  mutate?: LiveDraftMutation,
): Promise<LiveDraftUpdate> {
  for (let attempt = 0; attempt < LIVE_DRAFT_CAS_ATTEMPTS; attempt++) {
    if (attempt > 0) await sleep(15 + Math.floor(Math.random() * 26))
    const { row, heavy, nowMs } = await loadForAdvance(db, roomId, nowFor)
    const advanced = advanceLiveDraft(row.core, row.state, heavy, nowMs)
    let state = advanced.state
    let changed = advanced.changed
    let result: LiveDraftActResult | undefined
    if (mutate) {
      const applied = mutate(row.core, state, nowMs)
      state = applied.state
      changed = changed || applied.changed
      result = applied.result
      // An act can end a phase early (the last claim ends the race). The rules module cannot read
      // heavy inside the act, so a settlement that needs a filler waits. Settle it here, so the
      // answer never shows a phase that is already over.
      if (applied.changed && liveDraftNeedsHeavy(row.core, state, nowMs)) {
        state = advanceLiveDraft(row.core, state, heavy ?? await heavyForCore(db, roomId, row.core), nowMs).state
      }
    }
    if (!changed) return { core: row.core, state, version: row.version, nowMs, wrote: false, result }
    if (await db.updateState(roomId, row.version, state)) {
      return { core: row.core, state, version: row.version + 1, nowMs, wrote: true, result }
    }
  }
  throw new Error('live-draft-busy')
}

function humansToCommit(core: LiveDraftCore, players: Row[]): { playerId: string; player: Row }[] {
  const byId = new Map(players.map((player) => [String(player.id ?? ''), player]))
  return core.humans.flatMap((human) => {
    const player = byId.get(human.playerId)
    if (!player || player.is_cpu === true) return []
    if (player.draft_status === 'left' || player.draft_status === 'confirmed') return []
    return [{ playerId: human.playerId, player }]
  })
}

// Stores the XI of every human that is not confirmed, in one call. The database skips a seat that
// left or confirmed and a closed window. A call error is logged, and every entry is returned in failed.
async function commitXIs(
  db: LiveDraftDb,
  room: Row,
  entries: { playerId: string; player: Row; xi: Row[] | null }[],
): Promise<{ committed: number; failed: string[]; roomStatus: string | null }> {
  const startedAt = text(room.started_at)
  const outcome = { committed: 0, failed: [] as string[], roomStatus: null as string | null }
  if (!startedAt) return outcome
  const valid = entries.filter((entry): entry is { playerId: string; player: Row; xi: Row[] } => !!entry.xi)
  outcome.failed.push(...entries.filter((entry) => !entry.xi).map((entry) => entry.playerId))
  if (valid.length === 0) return outcome
  let result: { committed: number; status: string | null; error: string | null }
  try {
    result = await db.commitXIs({
      roomId: String(room.id),
      startedAt,
      entries: valid.map((entry) => ({ playerId: entry.playerId, xi: entry.xi })),
      now: new Date().toISOString(),
    })
  } catch (error) {
    result = { committed: 0, status: null, error: errorMessage(error) }
  }
  if (result.error) {
    console.error('[multiplayer-room] live draft commit failed', String(room.id), result.error)
    outcome.failed.push(...valid.map((entry) => entry.playerId))
    return outcome
  }
  outcome.committed = result.committed
  outcome.roomStatus = result.status
  return outcome
}

// Stores the live XI of every human that is not confirmed yet.
export function commitLiveDraftXIs(
  db: LiveDraftDb,
  input: { room: Row; players: Row[]; core: LiveDraftCore; state: LiveDraftState },
): Promise<{ committed: number; failed: string[]; roomStatus: string | null }> {
  const entries = humansToCommit(input.core, input.players).map(({ playerId, player }) => ({
    playerId,
    player,
    xi: liveDraftXI(input.core, input.state, playerId) as Row[] | null,
  }))
  return commitXIs(db, input.room, entries)
}

const markCommitted: LiveDraftMutation = (_core, state) => (
  state.done && !state.committed
    ? { state: { ...state, committed: true }, changed: true }
    : { state, changed: false }
)

// The first request that sees a finished draft claims the commit with the version check, so
// pollers do not repeat the same RPCs. A claim that did not finish (an error, a killed isolate) is
// repeated by any request after COMMIT_RETRY_AFTER_MS while the room is still drafting.
async function finishIfDone(
  db: LiveDraftDb,
  input: { room: Row; players: Row[] },
  update: LiveDraftUpdate,
  nowFor: (core: LiveDraftCore) => number,
): Promise<{ update: LiveDraftUpdate; roomStatus: string | null; roomChanged: boolean }> {
  const idle = { update, roomStatus: null, roomChanged: false }
  if (!update.state.done) return idle
  let current = update
  let ownsCommit = false
  if (!current.state.committed) {
    const claimed = await updateLiveDraft(db, String(input.room.id), nowFor, markCommitted)
    ownsCommit = claimed.wrote
    current = { ...claimed, result: update.result }
  }
  const doneAt = current.state.doneAt ?? current.nowMs
  const retry = !ownsCommit
    && text(input.room.status) === 'drafting'
    && current.nowMs - doneAt >= COMMIT_RETRY_AFTER_MS
    && humansToCommit(current.core, input.players).length > 0
  if (!ownsCommit && !retry) return { ...idle, update: current }
  const commit = await commitLiveDraftXIs(db, { ...input, core: current.core, state: current.state })
  return {
    update: current,
    roomStatus: commit.roomStatus,
    roomChanged: commit.committed > 0,
  }
}

function outcomeBody(
  update: LiveDraftUpdate,
  room: Row,
  roomStatus: string | null,
  viewerPlayerId: string | null,
): LiveDraftResponse {
  const view = liveDraftView(update.core, update.state, viewerPlayerId, update.nowMs)
  return {
    liveDraft: { ...view, version: update.version },
    roomStatus: roomStatus ?? text(room.status) ?? 'drafting',
    ...(update.result ? { result: update.result } : {}),
  }
}

function asRow(value: unknown): Row {
  return value && typeof value === 'object' ? value as Row : {}
}

const LISTING_KEYS = ['rooms', 'activeRooms'] as const

// Ids of the weekend rooms in a public room listing (lobby and active summaries).
export function weekendSummaryRoomIds(listing: Row): string[] {
  const ids = new Set<string>()
  for (const key of LISTING_KEYS) {
    const list = listing[key]
    if (!Array.isArray(list)) continue
    for (const summary of list) {
      const room = asRow(asRow(summary).room)
      const id = text(room.id)
      if (room.competition === 'weekend' && id) ids.add(id)
    }
  }
  return [...ids]
}

// Returns the listing with settings.liveDraft set on the summaries of the given rooms. The SQL
// listing does not carry this flag. The input listing does not change.
export function flagLiveDraftSummaries(listing: Row, liveRoomIds: ReadonlySet<string>): Row {
  if (liveRoomIds.size === 0) return listing
  const flag = (list: unknown) => Array.isArray(list)
    ? list.map((summary) => {
      const entry = asRow(summary)
      const room = asRow(entry.room)
      if (!liveRoomIds.has(String(room.id))) return summary
      return { ...entry, room: { ...room, settings: { ...asRow(room.settings), liveDraft: LIVE_DRAFT_VERSION } } }
    })
    : list
  return { ...listing, rooms: flag(listing.rooms), activeRooms: flag(listing.activeRooms) }
}

// Returns the listing with the Weekend rotation draw (weekendRotation, draftKind, pool, format) on
// the summaries of the given rooms, so the lobby can show the mode before the room starts. The
// SQL listing does not carry these settings. The input listing does not change.
export function flagWeekendRotationSummaries(listing: Row, rotations: ReadonlyMap<string, Row>): Row {
  if (rotations.size === 0) return listing
  const flag = (list: unknown) => Array.isArray(list)
    ? list.map((summary) => {
      const entry = asRow(summary)
      const room = asRow(entry.room)
      const rotation = rotations.get(String(room.id))
      if (!rotation) return summary
      return { ...entry, room: { ...room, settings: { ...asRow(room.settings), ...rotation } } }
    })
    : list
  return { ...listing, rooms: flag(listing.rooms), activeRooms: flag(listing.activeRooms) }
}

// Builds and stores the draft of a room at draft start. It returns false when the rules cannot
// build the draft (bad pool data). The caller then runs the private draft. Storage errors throw.
export async function initLiveDraft(
  db: LiveDraftDb,
  input: {
    room: Row
    players: Row[]
    pools: Record<string, unknown[] | undefined>
    nowMs: number
  },
): Promise<boolean> {
  const roomId = String(input.room.id)
  const humans = input.players
    .filter((player) => player.is_cpu !== true && player.draft_status !== 'left')
    .sort((left, right) => Number(left.slot_number ?? 0) - Number(right.slot_number ?? 0))
    .map((player) => ({
      playerId: String(player.id),
      displayName: text(player.display_name) ?? 'Jogador',
      formationId: text(player.formation_id),
    }))
  let statics: { core: LiveDraftCore; heavy: LiveDraftHeavy }
  let state: LiveDraftState
  try {
    // The seats, the deck and the stream seeds of the random and filler draws all come from the
    // CSPRNG. Nothing derives from the room seed, which is public and only 32 bits: from the rank
    // order shown at the intro a player could find it and predict the whole draft. The result is
    // stored (core.humans, heavy.deck, heavy.streams); clients never receive heavy.
    statics = buildLiveDraftStatics({
      random: liveDraftCsprng(),
      nowMs: input.nowMs,
      humans,
      pool: combineLiveDraftPool(input.pools),
      // The deck of the version the room plays (its pools are that version's too).
      starIds: liveDraftStarSquadIds(input.room.engine_version),
      // A new draft starts with the current rules. The rules stay in core.rules until the end.
      rules: LIVE_DRAFT_RULES,
    })
    state = initialLiveDraftState(statics.core)
  } catch (error) {
    console.error('[multiplayer-room] live draft build failed', roomId, errorMessage(error))
    return false
  }
  await db.upsert({ room_id: roomId, version: 0, core: statics.core, heavy: statics.heavy, state })
  return true
}

// live_draft_state: advance the draft, commit the XIs when it is done, and return the view.
export async function handleLiveDraftState(
  db: LiveDraftDb,
  input: { room: Row; players: Row[]; viewerPlayerId: string | null },
): Promise<LiveDraftOutcome> {
  const nowFor = () => Date.now()
  const update = await updateLiveDraft(db, String(input.room.id), nowFor)
  const finished = await finishIfDone(db, input, update, nowFor)
  return {
    body: outcomeBody(finished.update, input.room, finished.roomStatus, input.viewerPlayerId),
    roomChanged: finished.roomChanged,
  }
}

// The squad players of an act. Rules 2 send the ranked list (squadIndexes). A client of rules 1
// sends one squadIndex, which the rules read as a list of one.
export type LiveDraftActInput =
  | { squadIndexes: readonly number[]; squadIndex?: undefined }
  | { squadIndex: number; squadIndexes?: undefined }

// live_draft_act: a choice, a ranked list or a claim for the current round. An act for another
// round is closed.
export async function handleLiveDraftAct(
  db: LiveDraftDb,
  input: { room: Row; players: Row[]; playerId: string; round: number } & LiveDraftActInput,
): Promise<LiveDraftOutcome> {
  const nowFor = () => Date.now()
  const squadIndex: number | readonly number[] = input.squadIndexes !== undefined ? input.squadIndexes : input.squadIndex
  const act: LiveDraftMutation = (core, state, nowMs) => {
    if (input.round !== liveDraftCurrentRound(state)) return { state, changed: false, result: 'closed' }
    return applyLiveDraftAct(core, state, input.playerId, squadIndex, nowMs)
  }
  const update = await updateLiveDraft(db, String(input.room.id), nowFor, act)
  const finished = await finishIfDone(db, input, update, nowFor)
  return {
    body: outcomeBody(finished.update, input.room, finished.roomStatus, input.playerId),
    roomChanged: finished.roomChanged,
  }
}

// The draft timeout path. Settles every round, then commits every live XI. When the live draft
// fails (a rules error or a missing row), each pending human keeps the fallback XI that the draft
// start stored, so no human loses the seat.
export async function forceFinishLiveDraft(
  db: LiveDraftDb,
  input: { room: Row; players: Row[] },
): Promise<{ committed: number }> {
  const roomId = String(input.room.id)
  let committed = 0
  let pending: { playerId: string; player: Row }[] = []
  try {
    const nowFor = (core: LiveDraftCore) => core.startsAt + FORCE_FINISH_AFTER_MS
    let update = await updateLiveDraft(db, roomId, nowFor)
    if (!update.state.done) throw new Error('live-draft-not-done')
    if (!update.state.committed) update = await updateLiveDraft(db, roomId, nowFor, markCommitted)
    const commit = await commitLiveDraftXIs(db, { ...input, core: update.core, state: update.state })
    committed = commit.committed
    const failed = new Set(commit.failed)
    pending = humansToCommit(update.core, input.players).filter((entry) => failed.has(entry.playerId))
  } catch (error) {
    console.error('[multiplayer-room] live draft force finish failed', roomId, errorMessage(error))
    pending = input.players
      .filter((player) => player.is_cpu !== true && player.draft_status !== 'left' && player.draft_status !== 'confirmed')
      .map((player) => ({ playerId: String(player.id), player }))
  }
  if (pending.length === 0) return { committed }
  const fallback = await commitXIs(db, input.room, pending.map((entry) => ({
    ...entry,
    xi: Array.isArray(entry.player.xi) ? entry.player.xi as Row[] : null,
  })))
  return { committed: committed + fallback.committed }
}
