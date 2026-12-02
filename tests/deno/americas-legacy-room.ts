// Offline Deno entrypoint for americas-historical-candidate.test.ts. The legacy handler and
// generated engine bundle are real; this single-room, sequential PostgREST/Auth/Storage double
// is NOT a migration, gateway/JWT, transaction, concurrency or settlement verification.
import { liveBroadcastExpired, multiplayerRoomTokenHash } from '../../supabase/functions/_shared/multiplayerRoomSession.ts'

const input = JSON.parse(await new Response(Deno.stdin.readable).text())
const origin = 'http://supabase.test'
Deno.env.set('SUPABASE_URL', origin)
Deno.env.set('SUPABASE_ANON_KEY', 'fixture-anon')
Deno.env.set('SUPABASE_SERVICE_ROLE_KEY', 'fixture-service')

function check(value: unknown, label: string): asserts value {
  if (!value) throw new Error(label)
}
const Clock = Date
let now = Clock.parse(input.now)
const iso = () => new Clock(now).toISOString()
globalThis.Date = class extends Clock {
  constructor(value: string | number = now) { super(value) }
  static override now() { return now }
} as DateConstructor

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const token = (seat: number) => `fixture-seat-token-${seat}`
const room = {
  id: id(101), code: 'HISTOR', visibility: 'private', competition: input.league, league: input.league,
  mode: input.mode, capacity: input.capacity, status: 'lobby', seed: input.seed,
  host_player_id: id(1), current_round: 0, live_state: null, settings: { stars: input.stars },
  engine_version: input.engineVersion, created_at: iso(), updated_at: iso(), started_at: null, replay_pool_hash: null,
}
// The rows are schemaless at the HTTP boundary, just as in the shared router harness.
type Row = Record<string, unknown>
const players: Row[] = await Promise.all([1, 2].map(async (seat) => ({
  id: id(seat), room_id: room.id, slot_number: seat, auth_user_id: id(200 + seat), display_name: `Acceptance ${seat}`,
  is_cpu: false, is_member: false, is_admin: false, formation_id: '4-3-3', draft_status: 'waiting',
  guest_token_hash: await multiplayerRoomTokenHash(token(seat)), last_seen_at: iso(), joined_at: iso(),
  picks_count: 0, draft_ops: [], xi: null,
})))
const tables: Record<string, Row[]> = { multiplayer_rooms: [room], multiplayer_players: players, multiplayer_results: [] }
let poolReads = 0
let confirmations = 0
let progressWrites = 0
let readyMerges = 0
const warnings: string[] = []
const errors: string[] = []
const seenRpcs = new Set<string>()
const json = (value: unknown, status = 200) => Response.json(value, { status })

function matches(row: Row, params: URLSearchParams) {
  for (const [key, filter] of params) {
    if (['select', 'order', 'limit', 'on_conflict', 'columns'].includes(key)) continue
    if (filter.startsWith('eq.') && String(row[key]) !== filter.slice(3)) return false
    if (filter.startsWith('neq.') && String(row[key]) === filter.slice(4)) return false
    if (filter.startsWith('in.(') && !filter.slice(4, -1).split(',').includes(String(row[key]))) return false
    if (filter === 'is.null' && row[key] != null) return false
    if (filter === 'not.is.null' && row[key] == null) return false
  }
  return true
}

function rpc(name: string, args: Row) {
  seenRpcs.add(name)
  const state = room as Row
  switch (name) {
    case 'engine_version_starts_at': return null // use the real schedule's bundled fallback
    case 'reconcile_multiplayer_room_presence': return room // no cleanup writes in this sequential fixture
    case 'complete_multiplayer_draft_initialization': {
      const settings = state.settings as Row
      check(state.status === 'drafting' && args.p_room_id === room.id && args.p_claim_token === (settings.draftInitialization as Row)?.token, 'bad draft initialization claim')
      check(players.length === room.capacity && players.every((p) => (p.xi as unknown[])?.length === 11), 'draft initialization without all XIs')
      delete settings.draftInitialization
      state.updated_at = args.p_now
      for (const p of players.filter((p) => !p.is_cpu)) p.draft_status = 'drafting'
      return room
    }
    case 'record_multiplayer_draft_progress': {
      const p = players.find((player) => player.id === args.p_player_id)
      check(p && p.auth_user_id === args.p_user_id && p.guest_token_hash === args.p_token_hash && p.draft_status === 'drafting', 'bad draft progress seat')
      check(args.p_room_id === room.id && args.p_expected_engine_version === room.engine_version && args.p_picks_count === 1, 'bad draft progress arguments')
      check(JSON.stringify(args.p_draft_ops) === JSON.stringify(input.drafts[Number(p.slot_number) - 1].ops.slice(0, 2)), 'wrong persisted prefix')
      Object.assign(p, { draft_ops: args.p_draft_ops, picks_count: args.p_picks_count, last_seen_at: args.p_now })
      progressWrites++
      return {}
    }
    case 'commit_multiplayer_draft_confirmation': {
      const p = players.find((player) => player.id === args.p_player_id)
      check(p && p.auth_user_id === args.p_user_id && p.draft_status === 'drafting' && !p.is_cpu, 'bad confirmation seat')
      check(args.p_room_id === room.id && state.status === 'drafting' && args.p_started_at === room.started_at, 'bad confirmation window')
      check(JSON.stringify(args.p_xi) === JSON.stringify(input.drafts[Number(p.slot_number) - 1].xi), 'server did not commit the client XI')
      Object.assign(p, { xi: args.p_xi, average: args.p_average, draft_status: 'confirmed', confirmed_at: args.p_now, picks_count: 11, last_seen_at: args.p_now })
      confirmations++
      if (players.every((p) => p.draft_status === 'confirmed')) Object.assign(state, { status: 'ready', updated_at: args.p_now })
      return room
    }
    case 'merge_multiplayer_live_ready': {
      check(args.p_room_id === room.id && state.status === 'live' && args.p_expected_round === state.current_round, 'wrong live ready round')
      const live = state.live_state as Row
      live.readyPlayerIds = [...new Set([...(live.readyPlayerIds as string[] ?? []), ...(args.p_ready_player_ids as string[])])]
      readyMerges++
      return room
    }
    default: return null // unrelated read-side, telemetry or settlement RPC; logged in report
  }
}

globalThis.fetch = (async (inputRequest: RequestInfo | URL, init?: RequestInit) => {
  const req = inputRequest instanceof Request ? inputRequest : new Request(inputRequest, init)
  const url = new URL(req.url)
  check(url.origin === origin, `unexpected origin ${url.origin}`)
  if (url.pathname === '/auth/v1/user') {
    const seat = Number(req.headers.get('Authorization')?.match(/^Bearer fixture-seat-([12])$/)?.[1])
    return seat ? json({ id: id(200 + seat), email: `seat${seat}@example.test`, is_anonymous: false }) : json({}, 401)
  }
  if (url.pathname.startsWith('/storage/v1/object/')) {
    check(url.pathname.endsWith(`/replay-pools/v${room.engine_version}/multi-${room.league}.json`), `unexpected Storage key ${url.pathname}`)
    poolReads++
    return new Response(await Deno.readFile(input.path), { headers: { 'Content-Type': 'application/json' } })
  }
  const call = url.pathname.match(/^\/rest\/v1\/rpc\/(\w+)$/)
  if (call) return json(rpc(call[1], await req.json()))
  const table = url.pathname.match(/^\/rest\/v1\/(\w+)$/)?.[1]
  check(table, `unexpected Supabase request ${req.method} ${url.pathname}`)
  const rows = tables[table] ?? (tables[table] = [])
  let result = rows.filter((row) => matches(row, url.searchParams))
  if (req.method === 'PATCH') {
    const patch = await req.json()
    result.forEach((row) => Object.assign(row, patch))
  } else if (req.method === 'POST') {
    const body = await req.json()
    result = (Array.isArray(body) ? body : [body]).map((row) => {
      if (table === 'multiplayer_players') {
        check(row.is_cpu && row.room_id === room.id && !players.some((p) => p.slot_number === row.slot_number), 'unexpected CPU insert')
        row = { ...row, id: id(row.slot_number), joined_at: iso() }
      }
      rows.push(row)
      return row
    })
  } else {
    check(['GET', 'HEAD'].includes(req.method), `unhandled table method ${req.method}`)
  }
  // The router uses sorted seats and object-returning writes. All other selects get whole rows.
  if (url.searchParams.get('order')?.startsWith('slot_number.')) result.sort((a, b) => Number(a.slot_number) - Number(b.slot_number))
  if (table === 'multiplayer_rooms' && url.searchParams.get('select')?.includes('players:multiplayer_players')) {
    result = result.map((row) => ({ ...row, players: players.filter((p) => p.room_id === row.id) }))
  }
  const limit = url.searchParams.get('limit')
  if (limit) result = result.slice(0, Number(limit))
  return json(req.headers.get('Accept')?.includes('vnd.pgrst.object') ? result[0] ?? null : result)
}) as typeof fetch

console.info = console.log = () => {}
console.warn = (...args) => warnings.push(args.map(String).join(' '))
console.error = (...args) => errors.push(args.map(String).join(' '))
let handler: ((req: Request) => Promise<Response>) | undefined
;(Deno as unknown as { serve: unknown }).serve = (fn: typeof handler) => { handler = fn }
await import('../../supabase/functions/multiplayer-room/index.ts')
check(handler, 'no Deno.serve handler')
let calls = 0
async function step(action: string, seat = 1, body: Row = {}) {
  calls++
  const response = await handler!(new Request('http://edge.test/multiplayer-room', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer fixture-seat-${seat}` },
    body: JSON.stringify({ action, code: room.code, playerId: id(seat), playerToken: token(seat), clientBuildId: input.clientBuildId, ...body }),
  }))
  const result = await response.json()
  check(response.ok && result.ok, `${action} seat ${seat}, round ${room.current_round}: ${response.status} ${result.error}; logs=${JSON.stringify({ warnings, errors })}`)
  return result.snapshot?.room
}

const drafting = await step('start_draft')
check(drafting?.status === 'drafting' && room.replay_pool_hash === input.poolHash && poolReads === 1, 'draft did not pin the exported pool')
for (const [index, draft] of input.drafts.entries()) {
  await step('draft_progress', index + 1, { draftOps: draft.ops.slice(0, 2), picksCount: 1 })
  const confirmed = await step('confirm_draft', index + 1, { draftOps: draft.ops, xi: draft.xi })
  check(confirmed?.status === (index === 0 ? 'drafting' : 'ready'), 'unexpected status after confirm')
}
check(![...warnings, ...errors].some((line) => /confirm-draft indeterminate|pool-unavailable|star auto-draft pool exhausted/.test(line)), 'unexpected draft fallback')
const labels: string[] = []
let champion: string | null = null
for (let round = 1; round <= input.total; round++) {
  const live = await step('start_live_round', 1, { speed: 'fast' })
  check(live?.status === 'live' && live.current_round === round, `kickoff did not play round ${round}`)
  const state = live.live_state
  check(state?.fixtures.length && state.tournamentComplete === (round === input.total), `invalid live state in round ${round}`)
  labels.push(state.label)
  if (state.tournamentComplete) champion = state.championPlayerId
  // Beyond the actual broadcast's hold, but before the ready window times out.
  for (let tick = 0; tick < 140 && !liveBroadcastExpired(room); tick++) now += 1000
  check(liveBroadcastExpired(room), `broadcast never expired at ${round}`)
  const first = await step('mark_live_ready')
  const next = first?.status === 'live' ? await step('mark_live_ready', 2) : first
  check(next?.status === (round === input.total ? 'finished' : 'ready'), `round ${round} did not settle: ${next?.status}`)
}
check(players.some((p) => p.id === champion), 'final has no seated champion')
const report = { status: room.status, rounds: room.current_round, cpus: players.filter((p) => p.is_cpu).length,
  confirmations, progressWrites, poolReads, calls, readyMerges, championSlot: players.find((p) => p.id === champion)?.slot_number,
  finalLabel: labels.at(-1), rpcs: [...seenRpcs].sort(), mockedResultRows: tables.multiplayer_results.length }
Deno.stdout.writeSync(new TextEncoder().encode(JSON.stringify(report) + '\n'))
Deno.exit(0)
