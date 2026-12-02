// Runs the real email-automation Edge Function in-process against a fake Supabase API and a fake
// Resend.
//
// tests/email-automation-behavior.test.ts spawns it with `deno run` (the runner imports Deno-only
// modules, so vitest cannot import it). It replaces Deno.serve to capture the handler,
// globalThis.fetch to answer PostgREST and Resend from a scenario, and Date.now to fix the clock of
// each request. It prints one JSON line with every response, every API call and every email the
// runner handed to Resend. No email can leave: any other host answers 599.
//
// Scenario (first argument, JSON):
//   env       extra environment for the function
//   tables    rows returned by GET /rest/v1/<table>; `user_id=in.(...)` and `id=in.(...)` filter them
//   rpc       { <name>: answer } for POST /rest/v1/rpc/<name>. An answer is one of:
//               { body }                           the same body on every call
//               { byArg, bodies }                  the body picked by the value of one argument
//               { rowsFor, key, rows }             the rows whose `key` is in the array argument
//   resend    one { status, body? } per call to Resend, in order (default: 200 with an id)
//   requests  [{ now, body }] sent in order; `now` is the clock of that request in ISO form
type Row = Record<string, unknown>
type RpcAnswer =
  | { body: unknown }
  | { byArg: string; bodies: Record<string, unknown> }
  | { rowsFor: string; key: string; rows: Row[] }
type Scenario = {
  env?: Record<string, string>
  tables?: Record<string, Row[]>
  rpc?: Record<string, RpcAnswer>
  resend?: { status: number; body?: unknown }[]
  requests: { now: string; body?: Row }[]
}

export const HARNESS_RESULT_MARKER = '@@email-automation-harness@@'
const SUPABASE_URL = 'http://supabase.test'
const CRON_SECRET = 'test-cron-secret'

const scenario = JSON.parse(Deno.args[0] ?? '{}') as Scenario

Deno.env.set('SUPABASE_URL', SUPABASE_URL)
Deno.env.set('SUPABASE_SERVICE_ROLE_KEY', 'service-role-key')
Deno.env.set('DISCORD_CRON_SECRET', CRON_SECRET)
Deno.env.set('RESEND_API_KEY', 'test-resend-key')
Deno.env.set('EMAIL_UNSUB_SECRET', 'test-unsubscribe-secret')
// The shortest pause the runner accepts between two sends.
Deno.env.set('EMAIL_AUTOMATION_SEND_DELAY_MS', '100')
for (const [name, value] of Object.entries(scenario.env ?? {})) Deno.env.set(name, value)

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

function inFilter(url: URL, column: string): Set<string> | null {
  const raw = url.searchParams.get(column)
  const list = raw?.match(/^in\.\((.*)\)$/)?.[1]
  return list === undefined ? null : new Set(list.split(',').map((value) => value.replace(/^"|"$/g, '')))
}

let calls: string[] = []
let rpcCalls: { name: string; args: Row | null }[] = []
let emails: { idempotencyKey: string | null; body: Row; raw: string }[] = []
let resendCalls = 0
const realFetch = globalThis.fetch
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const request = input instanceof Request ? input : new Request(input, init)
  const url = new URL(request.url)
  calls.push(`${request.method} ${url.origin === SUPABASE_URL ? '' : url.origin}${url.pathname}`)
  if (url.href === 'https://api.resend.com/emails' && request.method === 'POST') {
    const raw = await request.text()
    emails.push({ idempotencyKey: request.headers.get('Idempotency-Key'), body: JSON.parse(raw), raw })
    const answer = scenario.resend?.[resendCalls]
    resendCalls += 1
    return json(answer?.body ?? { id: `resend-${resendCalls}` }, answer?.status ?? 200)
  }
  if (url.origin !== SUPABASE_URL) return json({ message: 'unexpected host' }, 599)
  const rpc = url.pathname.match(/^\/rest\/v1\/rpc\/([a-z0-9_]+)$/)
  if (rpc) {
    const args = await request.clone().json().catch(() => null) as Row | null
    rpcCalls.push({ name: rpc[1], args })
    const answer = scenario.rpc?.[rpc[1]]
    let body: unknown = null
    if (answer && 'body' in answer) body = answer.body
    else if (answer && 'byArg' in answer) body = answer.bodies[String(args?.[answer.byArg])] ?? null
    else if (answer && 'rowsFor' in answer) {
      const wanted = new Set((args?.[answer.rowsFor] as string[] | undefined) ?? [])
      body = answer.rows.filter((row) => wanted.has(String(row[answer.key])))
    }
    // `.maybeSingle()` on an RPC asks for one object; PostgREST answers 406 when there is no row.
    if ((request.headers.get('Accept') ?? '').includes('vnd.pgrst.object')) {
      const row = Array.isArray(body) ? body[0] : body
      return row
        ? json(row)
        : json({ code: 'PGRST116', details: 'The result contains 0 rows', hint: null, message: 'JSON object requested, multiple (or no) rows returned' }, 406)
    }
    return json(body)
  }
  const table = url.pathname.match(/^\/rest\/v1\/([a-z0-9_]+)$/)
  if (table) {
    if (request.method !== 'GET' && request.method !== 'HEAD') return json([])
    let rows = scenario.tables?.[table[1]] ?? []
    for (const column of ['user_id', 'id']) {
      const wanted = inFilter(url, column)
      if (wanted) rows = rows.filter((row) => wanted.has(String(row[column])))
    }
    return json(rows)
  }
  return json({ message: 'unexpected path' }, 599)
}) as typeof fetch
void realFetch

const quiet = () => {}
console.log = quiet
console.info = quiet
console.warn = quiet
console.error = quiet

let handler: ((request: Request) => Promise<Response>) | null = null
;(Deno as unknown as { serve: unknown }).serve = (fn: (request: Request) => Promise<Response>) => {
  handler = fn
  return { finished: Promise.resolve(), shutdown: async () => {}, ref() {}, unref() {}, addr: null }
}

await import('../../supabase/functions/email-automation/index.ts')
if (!handler) throw new Error('email-automation did not call Deno.serve')
const serve: (request: Request) => Promise<Response> = handler

const realNow = Date.now
const results = []
for (const step of scenario.requests) {
  calls = []
  rpcCalls = []
  emails = []
  // The clock of the request moves as real time passes, so runtime budgets keep working.
  const offset = Date.parse(step.now) - realNow()
  Date.now = () => realNow() + offset
  const response = await serve(new Request('http://edge.test/email-automation', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-cron-secret': CRON_SECRET },
    body: JSON.stringify(step.body ?? {}),
  }))
  results.push({ status: response.status, body: await response.json(), calls, rpcCalls, emails })
}
Date.now = realNow

Deno.stdout.writeSync(new TextEncoder().encode(`${HARNESS_RESULT_MARKER}${JSON.stringify(results)}\n`))
Deno.exit(0)
