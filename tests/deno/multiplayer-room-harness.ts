// Runs the real multiplayer-room Edge Function in-process against a fake Supabase API.
//
// tests/multiplayer-room-behavior.test.ts spawns it with `deno run` (the router imports Deno-only
// modules, so vitest cannot import it). It replaces Deno.serve to capture the handler and
// globalThis.fetch to answer PostgREST, RPC and GoTrue calls from a scenario, then prints one JSON
// line with every response, every `mp-request` log line, every console.warn line, the API calls of
// each request, the columns each table read selects, the arguments of each RPC call and the body of
// each table write.
//
// Scenario (JSON on stdin; a first argument still works for a run by hand, up to the size the
// system allows one argument: 128 KB on Linux):
//   env       extra environment for the function (SUPABASE_URL and keys are set here)
//   now       ISO moment Date.now() answers for the whole run (default: the real clock). A request
//             can carry its own `now`: Date.now() answers it from that request on.
//   user      the GoTrue user for requests with `auth: true`
//   tables    rows returned by GET /rest/v1/<table>
//   rpc       { <name>: { status?, body } } for POST /rest/v1/rpc/<name> (default 200, null)
//   inserts   { <table>: row } returned by POST /rest/v1/<table> (default: no row comes back)
//   updates   { <table>: row } returned by PATCH /rest/v1/<table> (default: no row comes back)
//   failReads tables whose GET answers 500 (the database failed that read)
//   requests  [{ body, auth? }] sent in order
//   filterTables  apply the simple PostgREST filters of a GET (`col=eq.x`, `neq.`, `in.(...)`, `gte.`,
//                 `is.null`, `json->key=not.is.null`), its `order` and its `limit` to the rows; other
//                 filters keep the row. Off by default: the older scenarios rely on every GET
//                 returning the whole table.
//   projectTables  apply SELECT column and embedding projections to reads of these tables.
//   storage   { <bucket>/<object path>: <file on disk> } served by GET /storage/v1/object/...
//   afterRpc  { <rpc name>: { <table>: rows } }: once the RPC is called, later reads of those
//             tables return these rows (the write the RPC made)
//             (a replay pool is too large for the command line, so the test writes it to a file)
//   rpcQueue  { <name>: [answers] }: the first calls of an RPC take these answers in order, the
//             calls after them the one of `rpc`. An answer can carry `tables`: the rows later
//             reads return once that call is made (as afterRpc, for that call alone)
//   unique    { <table>: [[column, ...], ...] }: the unique indexes of a table. A POST whose row has
//             the values of every column of one of them (none null) that a row of the table (or of
//             `racing`) has answers 409 with code 23505, as the database does
//   racing    { <table>: rows }: rows another request committed while this one ran. No read sees
//             them until a POST of the run collides with one of them on a `unique` index; from then
//             on every read does (the rows join `tables`). Two requests at the same moment, in order
//   postQueue { <table>: [answers] }: the first POSTs to a table take these answers in order
//             ({ status, body }, as a trigger of the table refuses an insert), the POSTs after
//             them the usual one. An answer can carry `tables`: the rows later reads return once
//             that POST is made (what another transaction committed in between)
// Each step also returns `writes`: the table and body of every POST/PATCH to /rest/v1/<table>.
// `warns` and `errors` are the lines the function wrote with console.warn and console.error.
import { multiplayerRoomTokenHash } from '../../supabase/functions/_shared/multiplayerRoomSession.ts'

type Row = Record<string, unknown>
type Scenario = {
  env?: Record<string, string>
  now?: string
  user?: Row | null
  tables?: Record<string, Row[]>
  rpc?: Record<string, { status?: number; body: unknown }>
  inserts?: Record<string, Row>
  updates?: Record<string, Row>
  failReads?: string[]
  requests: { body: Row; auth?: boolean; now?: string }[]
  filterTables?: boolean
  projectTables?: string[]
  storage?: Record<string, string>
  afterRpc?: Record<string, Record<string, Row[]>>
  unique?: Record<string, string[][]>
  racing?: Record<string, Row[]>
  rpcQueue?: Record<string, { status?: number; body: unknown; tables?: Record<string, Row[]> }[]>
  postQueue?: Record<string, { status?: number; body: unknown; tables?: Record<string, Row[]> }[]>
}

export const HARNESS_RESULT_MARKER = '@@multiplayer-room-harness@@'
const SUPABASE_URL = 'http://supabase.test'
const TEST_JWT = 'test-jwt'

const scenario = JSON.parse(Deno.args[0] ?? (await new Response(Deno.stdin.readable).text() || '{}')) as Scenario

Deno.env.set('SUPABASE_URL', SUPABASE_URL)
Deno.env.set('SUPABASE_ANON_KEY', 'anon-key')
Deno.env.set('SUPABASE_SERVICE_ROLE_KEY', 'service-role-key')
for (const [name, value] of Object.entries(scenario.env ?? {})) Deno.env.set(name, value)

// Players carry `guest_token` in the scenario (embedded in a room or in the players table, also in
// the rows an `afterRpc` writes); the router compares its hash.
const scenarioPlayers = [
  ...(scenario.tables?.multiplayer_rooms ?? []).flatMap((room) => Array.isArray(room.players) ? room.players as Row[] : []),
  ...(scenario.tables?.multiplayer_players ?? []),
  ...Object.values(scenario.afterRpc ?? {}).flatMap((tables) => tables.multiplayer_players ?? []),
  ...Object.values(scenario.afterRpc ?? {}).flatMap((tables) => (tables.multiplayer_rooms ?? []).flatMap((room) => Array.isArray(room.players) ? room.players as Row[] : [])),
]
for (const player of scenarioPlayers) {
  if (typeof player.guest_token === 'string') {
    player.guest_token_hash = await multiplayerRoomTokenHash(player.guest_token)
    delete player.guest_token
  }
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

let calls: string[] = []
let selects: string[] = []
let rpcCalls: { name: string; args: unknown }[] = []
let writes: { method: string; table: string; body: unknown }[] = []

const FILTER_PARAMS = new Set(['select', 'order', 'limit', 'offset', 'on_conflict', 'columns'])
// `settings->quickPlay` reads the key of a JSON column, as PostgREST does.
function columnValue(row: Row, column: string): { known: boolean; value: unknown } {
  if (!column.includes('->')) return { known: column in row, value: row[column] }
  const [head, ...path] = column.split(/->>?/)
  if (!(head in row)) return { known: false, value: undefined }
  let value: unknown = row[head]
  for (const key of path) value = value && typeof value === 'object' ? (value as Row)[key] : undefined
  return { known: true, value }
}
function matchesFilter(row: Row, column: string, filter: string): boolean {
  const { known, value } = columnValue(row, column)
  if (filter === 'is.null') return value == null
  if (!known) return true
  if (filter === 'not.is.null') return value != null
  if (column.includes('->')) return true
  if (filter.startsWith('eq.')) return String(value) === filter.slice(3)
  if (filter.startsWith('neq.')) return String(value) !== filter.slice(4)
  if (filter.startsWith('in.(') && filter.endsWith(')')) return filter.slice(4, -1).split(',').map((v) => v.replace(/^"|"$/g, '')).includes(String(value))
  // Timestamps of the scenarios are ISO strings, which compare as text.
  if (filter.startsWith('gte.')) return String(value) >= filter.slice(4)
  if (filter.startsWith('gt.')) return String(value) > filter.slice(3)
  if (filter.startsWith('lte.')) return String(value) <= filter.slice(4)
  if (filter.startsWith('lt.')) return String(value) < filter.slice(3)
  return true
}
// With `filterTables`, a read is also sorted (`order=column.asc|desc`, top-level columns) and cut
// (`limit`), like the database: a query that reads the first rows of a long table gets only those.
function filteredRows(rows: Row[], params: URLSearchParams): Row[] {
  if (!scenario.filterTables) return rows
  let result = rows.filter((row) => [...params.entries()].every(([column, filter]) => FILTER_PARAMS.has(column) || matchesFilter(row, column, filter)))
  const order = params.get('order')
  if (order && !order.includes('(')) {
    const keys = order.split(',').map((item) => item.split('.')).reverse()
    for (const [column, direction] of keys) {
      const sign = direction === 'desc' ? -1 : 1
      result = result
        .map((row, index) => ({ row, index }))
        .sort((left, right) => sign * String(left.row[column] ?? '').localeCompare(String(right.row[column] ?? '')) || left.index - right.index)
        .map(({ row }) => row)
    }
  }
  const limit = Number(params.get('limit'))
  return Number.isInteger(limit) && limit > 0 ? result.slice(0, limit) : result
}
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const request = input instanceof Request ? input : new Request(input, init)
  const url = new URL(request.url)
  calls.push(`${request.method} ${url.pathname}`)
  if (url.origin !== SUPABASE_URL) return json({ message: 'unexpected host' }, 599)
  if (url.pathname === '/auth/v1/user') {
    const authorized = request.headers.get('Authorization') === `Bearer ${TEST_JWT}`
    return authorized && scenario.user ? json(scenario.user) : json({ msg: 'invalid JWT' }, 401)
  }
  if (url.pathname.startsWith('/storage/v1/object/')) {
    const key = Object.keys(scenario.storage ?? {}).find((name) => url.pathname.endsWith(`/${name}`))
    if (!key) return json({ statusCode: '404', error: 'not_found', message: 'Object not found' }, 400)
    return new Response(await Deno.readFile(scenario.storage![key]), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }
  const rpc = url.pathname.match(/^\/rest\/v1\/rpc\/([a-z0-9_]+)$/)
  if (rpc) {
    rpcCalls.push({ name: rpc[1], args: await request.clone().json().catch(() => null) })
    const written = scenario.afterRpc?.[rpc[1]]
    if (written) scenario.tables = { ...scenario.tables, ...written }
    const queued = scenario.rpcQueue?.[rpc[1]]?.shift()
    if (queued?.tables) scenario.tables = { ...scenario.tables, ...queued.tables }
    const answer = queued ?? scenario.rpc?.[rpc[1]]
    return json(answer?.body ?? null, answer?.status ?? 200)
  }
  const table = url.pathname.match(/^\/rest\/v1\/([a-z0-9_]+)$/)
  if (table) {
    if (request.method === 'GET') selects.push(`${table[1]}:${url.searchParams.get('select') ?? '*'}`)
    const reads = request.method === 'GET' || request.method === 'HEAD'
    if (reads && scenario.failReads?.includes(table[1])) return json({ message: 'read failed' }, 500)
    if (!reads) writes.push({ method: request.method, table: table[1], body: await request.clone().json().catch(() => null) })
    const queuedPost = request.method === 'POST' ? scenario.postQueue?.[table[1]]?.shift() : undefined
    if (queuedPost) {
      if (queuedPost.tables) scenario.tables = { ...scenario.tables, ...queuedPost.tables }
      return json(queuedPost.body ?? null, queuedPost.status ?? 400)
    }
    if (request.method === 'POST' && scenario.unique?.[table[1]]) {
      const body = await request.clone().json().catch(() => null) as Row | Row[] | null
      const candidates = (Array.isArray(body) ? body : [body]).filter((row): row is Row => !!row && typeof row === 'object')
      const indexes = scenario.unique[table[1]]
      const collides = (stored: Row[]) => stored.some((row) => candidates.some((candidate) =>
        indexes.some((columns) => columns.every((column) => candidate[column] != null && row[column] === candidate[column]))))
      const racing = collides(scenario.racing?.[table[1]] ?? [])
      if (racing) {
        // The other request's rows are committed: every read sees them from now on.
        const committed: Record<string, Row[]> = {}
        for (const [name, rows] of Object.entries(scenario.racing ?? {})) committed[name] = [...(scenario.tables?.[name] ?? []), ...rows]
        scenario.tables = { ...scenario.tables, ...committed }
        scenario.racing = undefined
      }
      if (racing || collides(scenario.tables?.[table[1]] ?? [])) {
        return json({ code: '23505', message: `duplicate key value violates unique constraint on ${table[1]}`, details: null, hint: null }, 409)
      }
    }
    const inserted = request.method === 'POST' ? scenario.inserts?.[table[1]] : request.method === 'PATCH' ? scenario.updates?.[table[1]] : undefined
    const stored = reads ? filteredRows(scenario.tables?.[table[1]] ?? [], url.searchParams) : inserted ? [inserted] : []
    const select = url.searchParams.get('select')
    const rows = stored.map((row) => reads && select && scenario.projectTables?.includes(table[1])
      ? projectSelect(row, select)
      : withJsonProjections(row, select))
    const wantsObject = (request.headers.get('Accept') ?? '').includes('vnd.pgrst.object')
    return json(wantsObject ? rows[0] ?? null : rows)
  }
  return json([])
}) as typeof fetch

function selectItems(select: string): string[] {
  const items: string[] = []
  let depth = 0
  let start = 0
  for (let i = 0; i < select.length; i++) {
    if (select[i] === '(') depth++
    if (select[i] === ')') depth--
    if (select[i] === ',' && depth === 0) {
      items.push(select.slice(start, i).trim())
      start = i + 1
    }
  }
  items.push(select.slice(start).trim())
  return items
}

// Opt-in: return only the requested columns, including columns of embedded fixture rows.
function projectSelect(row: Row, select: string): Row {
  const projected: Row = {}
  for (const item of selectItems(select)) {
    if (item === '*') {
      Object.assign(projected, row)
      continue
    }
    const embed = item.match(/^(\w+)(?::\w+(?:!\w+)?)?\((.+)\)$/)
    if (embed) {
      const [, key, childSelect] = embed
      const value = row[key]
      projected[key] = Array.isArray(value)
        ? value.map((child) => projectSelect(child, childSelect))
        : value && typeof value === 'object' ? projectSelect(value as Row, childSelect) : null
      continue
    }
    const column = item.match(/^(\w+)(?::\w+(?:->>?\w+)?)?$/)?.[1]
    if (!column) throw new Error(`harness: unsupported SELECT item ${item}`)
    if (item.includes('->')) projected[column] = withJsonProjections(row, item)[column]
    else projected[column] = row[item.split(':').at(-1)!]
  }
  return projected
}

// By default, return whole rows, with any top-level JSON aliases added as the lean room read needs.
function withJsonProjections(row: Row, select: string | null): Row {
  if (!select || !select.includes('->')) return row
  const projected: Row = { ...row }
  for (const item of selectItems(select)) {
    const match = item.match(/^([a-z_]+):([a-z_]+)(->>?)([A-Za-z]+)$/)
    if (!match) continue
    const [, alias, column, operator, key] = match
    // A scenario row can name the alias itself; then it is the answer.
    if (alias in row) continue
    const source = row[column]
    const value = source && typeof source === 'object' ? (source as Row)[key] ?? null : null
    projected[alias] = operator === '->' || value === null || typeof value === 'string' ? value : JSON.stringify(value)
  }
  return projected
}

const logs: unknown[] = []
const warns: string[] = []
const quiet = () => {}
console.log = (...args: unknown[]) => {
  const line = args.map(String).join(' ')
  if (line.includes('"tag":"mp-request"')) logs.push(JSON.parse(line))
}
console.warn = (...args: unknown[]) => {
  warns.push(args.map(String).join(' '))
}
const errors: string[] = []
console.error = (...args: unknown[]) => {
  errors.push(args.map(String).join(' '))
}
console.info = quiet

// A rule that starts or ends on a date (the lock on the creation of a room) is tested at a fixed
// moment. The router is imported below, so it only ever sees this clock.
function fixClock(moment: string): void {
  const fixedNow = Date.parse(moment)
  if (!Number.isFinite(fixedNow)) throw new Error(`harness: bad now ${moment}`)
  Date.now = () => fixedNow
}
if (scenario.now) fixClock(scenario.now)

let handler: ((request: Request) => Promise<Response>) | null = null
;(Deno as unknown as { serve: unknown }).serve = (fn: (request: Request) => Promise<Response>) => {
  handler = fn
  return { finished: Promise.resolve(), shutdown: async () => {}, ref() {}, unref() {}, addr: null }
}

await import('../../supabase/functions/multiplayer-room/index.ts')
if (!handler) throw new Error('multiplayer-room did not call Deno.serve')
const serve: (request: Request) => Promise<Response> = handler

const results = []
for (const [index, step] of scenario.requests.entries()) {
  // A request can carry `tables`: the rows the fake holds from this request on (what another
  // request wrote in between). Players there carry `guest_token_hash`, not `guest_token`.
  const written = (step as { tables?: Record<string, Row[]> }).tables
  if (written) scenario.tables = { ...scenario.tables, ...written }
  // The moment of this request and of the ones after it (a rule that follows the clock, request by request).
  if (step.now) fixClock(step.now)
  calls = []
  selects = []
  rpcCalls = []
  writes = []
  const logsBefore = logs.length
  const warnsBefore = warns.length
  const errorsBefore = errors.length
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    // Distinct addresses keep the public spectator rate limit out of the way.
    'x-forwarded-for': `203.0.113.${index + 1}`,
  }
  if (step.auth) headers.Authorization = `Bearer ${TEST_JWT}`
  const response = await serve(new Request('http://edge.test/multiplayer-room', {
    method: 'POST',
    headers,
    body: JSON.stringify(step.body),
  }))
  results.push({
    status: response.status,
    body: await response.json(),
    logs: logs.slice(logsBefore),
    warns: warns.slice(warnsBefore),
    errors: errors.slice(errorsBefore),
    calls,
    selects,
    rpcCalls,
    writes,
  })
}

Deno.stdout.writeSync(new TextEncoder().encode(`${HARNESS_RESULT_MARKER}${JSON.stringify(results)}\n`))
// The router schedules background work (timers, pending promises); the result is already out.
Deno.exit(0)
