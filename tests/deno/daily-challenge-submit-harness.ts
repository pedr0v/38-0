// Runs the real daily-challenge-submit Edge Function in-process against a fake Supabase API.
//
// tests/daily-challenge-submit-behavior.test.ts spawns it with `deno run` (the function imports
// Deno-only modules, so vitest cannot import it). It replaces Deno.serve to capture the handler,
// Date.now to fix the day, and globalThis.fetch to answer GoTrue, RPC and Storage calls from a
// scenario, then prints one JSON line with every response, every console.warn line, the arguments
// of each RPC call and the Storage objects each request downloaded.
//
// Scenario (first argument: the path of a JSON file, pools are too large for an argument):
//   now       the instant every request is made at (ISO)
//   user      the GoTrue user of the requests
//   rpc       { <name>: body } for POST /rest/v1/rpc/<name> (default null)
//   rpcFail   names of the RPCs that answer 500 (the database does not answer)
//   storage   { <object path in the bucket>: <local file> } for the `replay-pools` bucket
//   requests  the bodies sent in order
type Row = Record<string, unknown>
type Scenario = {
  now: string
  user: Row
  rpc?: Record<string, unknown>
  rpcFail?: string[]
  storage?: Record<string, string>
  requests: Row[]
}

export const HARNESS_RESULT_MARKER = '@@daily-challenge-submit-harness@@'
const SUPABASE_URL = 'http://supabase.test'
const TEST_JWT = 'test-jwt'

const scenario = JSON.parse(await Deno.readTextFile(Deno.args[0])) as Scenario

Deno.env.set('SUPABASE_URL', SUPABASE_URL)
Deno.env.set('SUPABASE_ANON_KEY', 'anon-key')
Deno.env.set('SUPABASE_SERVICE_ROLE_KEY', 'service-role-key')

const nowMs = Date.parse(scenario.now)
Date.now = () => nowMs

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

let rpcCalls: { name: string; args: unknown }[] = []
let downloads: string[] = []
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const request = input instanceof Request ? input : new Request(input, init)
  const url = new URL(request.url)
  if (url.origin !== SUPABASE_URL) return json({ message: 'unexpected host' }, 599)
  if (url.pathname === '/auth/v1/user') {
    return request.headers.get('Authorization') === `Bearer ${TEST_JWT}` ? json(scenario.user) : json({ msg: 'invalid JWT' }, 401)
  }
  const rpc = url.pathname.match(/^\/rest\/v1\/rpc\/([a-z0-9_]+)$/)
  if (rpc) {
    const args = await request.clone().json().catch(() => null)
    rpcCalls.push({ name: rpc[1], args })
    if (scenario.rpcFail?.includes(rpc[1])) return json({ message: 'the database does not answer' }, 500)
    return json(scenario.rpc?.[rpc[1]] ?? null)
  }
  const object = url.pathname.match(/^\/storage\/v1\/object\/replay-pools\/(.+)$/)
  if (object) {
    const path = decodeURIComponent(object[1])
    downloads.push(path)
    const file = scenario.storage?.[path]
    if (!file) return json({ statusCode: '404', error: 'not_found', message: 'Object not found' }, 400)
    return new Response(await Deno.readFile(file), { status: 200, headers: { 'Content-Type': 'application/json' } })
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

await import('../../supabase/functions/daily-challenge-submit/index.ts')
if (!handler) throw new Error('daily-challenge-submit did not call Deno.serve')
const serve: (request: Request) => Promise<Response> = handler

const results = []
for (const body of scenario.requests) {
  rpcCalls = []
  downloads = []
  const warnsBefore = warns.length
  const response = await serve(new Request('http://edge.test/daily-challenge-submit', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TEST_JWT}` },
    body: JSON.stringify(body),
  }))
  results.push({
    status: response.status,
    body: await response.json(),
    warns: warns.slice(warnsBefore),
    rpcCalls,
    downloads,
  })
}

Deno.stdout.writeSync(new TextEncoder().encode(`${HARNESS_RESULT_MARKER}${JSON.stringify(results)}\n`))
Deno.exit(0)
