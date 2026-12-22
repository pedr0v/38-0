// Runs the real leaderboard-verify Edge Function in-process against a fake Supabase API.
//
// tests/replay-pool-hash.test.ts spawns it with `deno run` (the function imports Deno-only modules,
// so vitest cannot import it). It replaces Deno.serve to capture the handler, Date.now to fix the
// day, and globalThis.fetch to answer RPC, table and Storage calls from a scenario, then prints one
// JSON line with every response, every console.warn line, the arguments of each RPC call, the
// table reads and the Storage objects each run downloaded.
//
// Scenario (first argument: the path of a JSON file, pools are too large for an argument):
//   now       the instant every run is made at (ISO)
//   rpc       { <name>: body } for POST /rest/v1/rpc/<name> (default null); of
//             daily_verify_candidates, only the rows of the days the call asks for are answered
//   tables    { <table>: rows } for GET /rest/v1/<table> (every row, filters are not applied)
//   storage   { <object path in the bucket>: <local file> } for the `replay-pools` bucket
//   runs      how many times the cron is called (default 1)
type Row = Record<string, unknown>
type Scenario = {
  now: string
  rpc?: Record<string, unknown>
  tables?: Record<string, Row[]>
  storage?: Record<string, string>
  runs?: number
}

export const HARNESS_RESULT_MARKER = '@@leaderboard-verify-harness@@'
const SUPABASE_URL = 'http://supabase.test'
const CRON_SECRET = 'cron-secret-for-tests'

const scenario = JSON.parse(await Deno.readTextFile(Deno.args[0])) as Scenario

Deno.env.set('SUPABASE_URL', SUPABASE_URL)
Deno.env.set('SUPABASE_ANON_KEY', 'anon-key')
Deno.env.set('SUPABASE_SERVICE_ROLE_KEY', 'service-role-key')
Deno.env.set('DISCORD_CRON_SECRET', CRON_SECRET)

const nowMs = Date.parse(scenario.now)
Date.now = () => nowMs

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

let rpcCalls: { name: string; args: unknown }[] = []
let reads: string[] = []
let downloads: string[] = []
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const request = input instanceof Request ? input : new Request(input, init)
  const url = new URL(request.url)
  if (url.origin !== SUPABASE_URL) return json({ message: 'unexpected host' }, 599)
  const rpc = url.pathname.match(/^\/rest\/v1\/rpc\/([a-z0-9_]+)$/)
  if (rpc) {
    const args = await request.clone().json().catch(() => null)
    rpcCalls.push({ name: rpc[1], args })
    const answer = scenario.rpc?.[rpc[1]] ?? null
    if (rpc[1] === 'daily_verify_candidates' && Array.isArray(answer)) {
      return json(answer.filter((bundle) => args?.p_dates?.includes(bundle.row.challenge_date)))
    }
    return json(answer)
  }
  const object = url.pathname.match(/^\/storage\/v1\/object\/replay-pools\/(.+)$/)
  if (object) {
    const path = decodeURIComponent(object[1])
    downloads.push(path)
    const file = scenario.storage?.[path]
    if (!file) return json({ statusCode: '404', error: 'not_found', message: 'Object not found' }, 400)
    return new Response(await Deno.readFile(file), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }
  const table = url.pathname.match(/^\/rest\/v1\/([a-z0-9_]+)$/)
  if (table && request.method === 'GET') {
    reads.push(`${table[1]}?${url.searchParams.toString()}`)
    return json(scenario.tables?.[table[1]] ?? [])
  }
  return json({ message: `unexpected call ${request.method} ${url.pathname}` }, 599)
}) as typeof fetch

const warns: string[] = []
const quiet = () => {}
console.warn = (...args: unknown[]) => {
  warns.push(args.map(String).join(' '))
}
console.log = quiet
console.error = quiet
console.info = quiet

let handler: ((request: Request) => Promise<Response>) | null = null
;(Deno as unknown as { serve: unknown }).serve = (fn: (request: Request) => Promise<Response>) => {
  handler = fn
  return { finished: Promise.resolve(), shutdown: async () => {}, ref() {}, unref() {}, addr: null }
}

await import('../../supabase/functions/leaderboard-verify/index.ts')
if (!handler) throw new Error('leaderboard-verify did not call Deno.serve')
const serve: (request: Request) => Promise<Response> = handler

const results = []
for (let run = 0; run < (scenario.runs ?? 1); run++) {
  rpcCalls = []
  reads = []
  downloads = []
  const warnsBefore = warns.length
  const response = await serve(new Request('http://edge.test/leaderboard-verify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-cron-secret': CRON_SECRET },
    body: '{}',
  }))
  results.push({
    status: response.status,
    body: await response.json(),
    warns: warns.slice(warnsBefore),
    rpcCalls,
    reads,
    downloads,
  })
}

Deno.stdout.writeSync(new TextEncoder().encode(`${HARNESS_RESULT_MARKER}${JSON.stringify(results)}\n`))
Deno.exit(0)
