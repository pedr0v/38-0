// Same-origin proxy for PostHog (issue #2). The SPA sends events to /ingest/* and this function
// forwards them to PostHog Cloud, so ad blockers that block *.posthog.com do not drop events and
// the CSP needs no third-party host. Requires "/ingest/*" in public/_routes.json `include`.
//
// Environment (Cloudflare Pages → Settings → Variables):
// - POSTHOG_PROJECT_KEY: the same public phc_ key as VITE_POSTHOG_KEY. Required: without it nothing
//   is forwarded (503), so the proxy never relays events for another PostHog project.
// - POSTHOG_REGION=eu for an EU project; anything else is US.
// - POSTHOG_EVENT_SAMPLING (optional): JSON `{"event": rate}`, rate in [0, 1], merged over the
//   default sampling table in functions/_ingest-sampling.ts. Invalid → the default table, logged.
//
// This is not an open relay: the upstream host is fixed, only the paths the slim SDK uses are
// forwarded, bodies are size-capped, and every event (and the remote config path) must carry our
// project key.
//
// Validated value == forwarded value. The proxy never relays the client's bytes: it decodes the body
// (JSON, gzip or the base64 form), rejects anything ambiguous with 400 (a repeated form field, a
// duplicate key in any JSON object, an event whose token/$token/api_key values disagree), checks the key,
// and forwards the canonical JSON of the payload it checked with Content-Type application/json and
// no compression. Only the SDK's harmless query params (ip, _, ver) go along, so neither a second
// `data=`, a duplicate `"token"`, nor a `?token=`/`?compression=` hint can make PostHog read a
// different token than the one validated here.
//
// Sampling: on the event capture paths (/e/, /i/v0/e/, /batch/), after the key check, high-volume
// events are sampled per device (functions/_ingest-sampling.ts). Snapshots (/s/), the remote config
// and flags are never sampled. A batch left empty is answered 200 without calling PostHog.
//
// CORS: the web is same-origin and gets no CORS headers. The iOS app's WebView
// (capacitor://localhost) and the Android one (https://localhost) post from another origin, so
// those two exact origins, and only they, get Access-Control-Allow-Origin (no credentials).

import { samplePayload, samplingTable } from '../_ingest-sampling'

type Env = { POSTHOG_REGION?: string; POSTHOG_PROJECT_KEY?: string; POSTHOG_EVENT_SAMPLING?: string }

// What posthog-js (module.slim.no-external + the replay/error extensions, src/posthog.ts) calls:
// - POST /e/ for events. /i/v0/e/ and /batch/ are the other capture endpoints of the same API.
// - POST /s/ for session replay snapshots ($snapshot batches), only when replay is on.
// - GET /array/<key>/config, the project's remote config (replay switch, sampling, triggers), only
//   when replay is on. Served by the assets host and only for our key.
// And what src/remoteFlags.ts calls (the SDK has no feature flags extension):
// - POST /flags/ for the flags of one device. Only the three fields of FLAGS_FIELDS go upstream,
//   and the client address never does (see flagsRequestBody).
// Nothing else: external scripts are disabled, so /static/ and /array/<key>/config.js are never
// called. Any other path would turn /ingest into a same-origin gadget for PostHog content.
const CAPTURE_PATHS = new Set(['/e', '/e/', '/i/v0/e', '/i/v0/e/', '/batch', '/batch/'])
const SNAPSHOT_PATHS = new Set(['/s', '/s/'])
const FLAGS_PATHS = new Set(['/flags', '/flags/'])
const REMOTE_CONFIG_PATH = /^\/array\/([^/]+)\/config$/
export const MAX_BODY_BYTES = 512 * 1024
export const MAX_DECODED_BYTES = 2 * 1024 * 1024
// A replay request holds up to ~0.9 MB of snapshot JSON per event (RECORDING_MAX_EVENT_SIZE in
// posthog-js), the request queue can batch more than one, and the rrweb payload inside is already
// compressed, so the outer gzip saves little. A snapshot over these limits is dropped (413, logged);
// the player only loses that part of the recording.
export const MAX_SNAPSHOT_BODY_BYTES = 2 * 1024 * 1024
export const MAX_SNAPSHOT_DECODED_BYTES = 8 * 1024 * 1024
// A flags request is a token, an id and a few short properties.
export const MAX_FLAGS_BODY_BYTES = 4 * 1024
export const MAX_FLAGS_ID_LENGTH = 200
export const MAX_FLAGS_PROPERTIES = 16
export const MAX_FLAGS_PROPERTY_LENGTH = 100
// Only what PostHog needs to decode the batch. Everything else stays behind, notably Cookie and
// Referer (the full page URL, which before_send never sees) and Cloudflare's location headers.
// Content-Type and Content-Encoding are set by the proxy, because the body is re-serialized.
const FORWARDED_REQUEST_HEADERS = ['user-agent', 'accept', 'accept-encoding']
// Query params of the capture endpoints that cannot carry a token or change how the body is read.
const FORWARDED_QUERY_PARAMS = ['ip', '_', 'ver']

export const NATIVE_APP_ORIGINS: ReadonlySet<string> = new Set(['capacitor://localhost', 'https://localhost'])

class TooLarge extends Error {}
class Unreadable extends Error {}
class Ambiguous extends Error {}

function plain(status: number, extra: Record<string, string> = {}): Response {
  return new Response(null, { status, headers: { 'Cache-Control': 'no-store', ...extra } })
}

function ingestPath(requestUrl: string): string {
  return new URL(requestUrl).pathname.replace(/^\/ingest/, '') || '/'
}

export type IngestRoute =
  | { kind: 'capture'; maxBody: number; maxDecoded: number; sampled: boolean }
  | { kind: 'config'; key: string }
  | { kind: 'flags' }

export function ingestRoute(requestUrl: string): IngestRoute | null {
  const path = ingestPath(requestUrl)
  if (FLAGS_PATHS.has(path)) return { kind: 'flags' }
  if (CAPTURE_PATHS.has(path)) return { kind: 'capture', maxBody: MAX_BODY_BYTES, maxDecoded: MAX_DECODED_BYTES, sampled: true }
  if (SNAPSHOT_PATHS.has(path)) return { kind: 'capture', maxBody: MAX_SNAPSHOT_BODY_BYTES, maxDecoded: MAX_SNAPSHOT_DECODED_BYTES, sampled: false }
  const config = REMOTE_CONFIG_PATH.exec(path)
  if (config) return { kind: 'config', key: config[1] }
  return null
}

export function ingestPathAllowed(requestUrl: string): boolean {
  return ingestRoute(requestUrl) !== null
}

export function posthogUpstreamUrl(requestUrl: string, region?: string): URL {
  const { searchParams } = new URL(requestUrl)
  const path = ingestPath(requestUrl)
  const eu = region?.trim().toLowerCase() === 'eu'
  // The remote config lives on the assets host; everything else is capture.
  const host = REMOTE_CONFIG_PATH.test(path)
    ? (eu ? 'eu-assets.i.posthog.com' : 'us-assets.i.posthog.com')
    : (eu ? 'eu.i.posthog.com' : 'us.i.posthog.com')
  const upstream = new URL(`https://${host}${path}`)
  // The flags endpoint has one shape here: v=2, whatever the client asked for.
  if (FLAGS_PATHS.has(path)) {
    upstream.searchParams.set('v', '2')
    return upstream
  }
  for (const name of FORWARDED_QUERY_PARAMS) {
    const value = searchParams.get(name)
    if (value !== null) upstream.searchParams.set(name, value)
  }
  return upstream
}

async function readLimited(stream: ReadableStream<Uint8Array> | null, limit: number): Promise<Uint8Array> {
  if (!stream) return new Uint8Array()
  const reader = stream.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > limit) {
      await reader.cancel().catch(() => console.warn('[ingest] body over the size limit: reader not cancelled'))
      throw new TooLarge()
    }
    chunks.push(value)
  }
  const out = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.byteLength
  }
  return out
}

async function gunzip(bytes: Uint8Array, limit: number): Promise<Uint8Array> {
  const stream = new Response(bytes.slice().buffer).body!.pipeThrough(new DecompressionStream('gzip'))
  try {
    return await readLimited(stream, limit)
  } catch (error) {
    if (error instanceof TooLarge) throw error
    throw new Unreadable('invalid gzip body')
  }
}

function base64Utf8(value: string): string {
  const binary = atob(value)
  const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0))
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
}

// Throws Ambiguous when any object of a (valid) JSON text repeats a key. Parsers disagree on which
// copy wins (JSON.parse keeps the last, others keep the first or fail), so a body with
// `"token":"ours","token":"theirs"` could pass here and be read upstream with the other value.
// Keys are compared after unescaping, so "\u0074oken" and "token" collide.
export function assertNoDuplicateKeys(text: string): void {
  const stack: (Set<string> | null)[] = []
  let expectKey = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (c === '"') {
      let j = i + 1
      while (text[j] !== '"') j += text[j] === '\\' ? 2 : 1
      const keys = stack[stack.length - 1]
      if (expectKey && keys) {
        const key = JSON.parse(text.slice(i, j + 1)) as string
        if (keys.has(key)) throw new Ambiguous('duplicate JSON key')
        keys.add(key)
        expectKey = false
      }
      i = j
    } else if (c === '{') {
      stack.push(new Set())
      expectKey = true
    } else if (c === '[') {
      stack.push(null)
    } else if (c === '}' || c === ']') {
      stack.pop()
    } else if (c === ',') {
      expectKey = stack[stack.length - 1] != null
    }
  }
}

// Body formats the SDK sends: JSON, gzip (compression=gzip-js, also detected by its magic bytes)
// and the sendBeacon form `data=<base64 JSON>` (compression=base64). The form must hold exactly one
// field, `data`: a repeated `data=` (URLSearchParams keeps the first, other parsers the last) or any
// extra field such as `api_key=` is ambiguous.
export async function decodeIngestBody(bytes: Uint8Array, maxDecoded = MAX_DECODED_BYTES): Promise<unknown> {
  const raw = bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b ? await gunzip(bytes, maxDecoded) : bytes
  if (raw.byteLength > maxDecoded) throw new TooLarge()
  let text: string
  let payload: unknown
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(raw).trim()
    if (text.startsWith('data=')) {
      const fields = [...new URLSearchParams(text)]
      if (fields.length !== 1 || fields[0][0] !== 'data') throw new Ambiguous('ambiguous form body')
      if (!fields[0][1]) throw new Unreadable('empty form body')
      text = base64Utf8(fields[0][1])
    }
    payload = JSON.parse(text)
  } catch (error) {
    if (error instanceof Ambiguous) throw error
    throw new Unreadable('body is not JSON, gzip or base64 form')
  }
  assertNoDuplicateKeys(text)
  return payload
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export type TokenProblem = { status: 400 | 403; reason: string }

// Field names PostHog capture reads as the project token. From PostHog's Rust capture
// (github.com/PostHog/posthog): `RawEvent.token` in rust/common/types/src/event.rs is
// `#[serde(alias = "$token", alias = "api_key")]`, and `RawEvent::extract_token()` prefers it over
// `properties.token`; `BatchedRequest.token` in rust/capture/src/v0_request.rs is
// `#[serde(alias = "api_key")]`. `$token` is also checked at batch level, in case that ever changes.
// A new alias upstream must be added here, otherwise it would bypass the key check.
export const TOKEN_FIELDS = ['token', '$token', 'api_key'] as const

const tokensOf = (record: Record<string, unknown>) => TOKEN_FIELDS.map((field) => record[field])

// Every event must name our project, through properties.token or any token alias (TOKEN_FIELDS)
// of the event or of the batch. Every token that is present must match, so neither an alias nor a
// batch can bring in another project. Tokens that disagree are ambiguous (400); a single foreign
// token is 403.
export function tokenProblem(payload: unknown, key: string): TokenProblem | null {
  const forbidden = (reason: string): TokenProblem => ({ status: 403, reason })
  let events: unknown[]
  const batchTokens: unknown[] = []
  if (Array.isArray(payload)) events = payload
  else if (isRecord(payload) && Array.isArray(payload.batch)) {
    events = payload.batch
    batchTokens.push(...tokensOf(payload))
  } else if (isRecord(payload)) events = [payload]
  else return forbidden('unexpected payload shape')
  if (events.length === 0) return forbidden('empty batch')
  for (const event of events) {
    if (!isRecord(event)) return forbidden('event is not an object')
    const properties = isRecord(event.properties) ? event.properties : {}
    const tokens = [properties.token, ...tokensOf(event), ...batchTokens].filter((t) => t !== undefined && t !== null)
    if (tokens.length === 0) return forbidden('event without project token')
    if (tokens.some((t) => t !== tokens[0])) return { status: 400, reason: 'ambiguous project token' }
    if (tokens[0] !== key) return forbidden('foreign project token')
  }
  return null
}

// The body of a flags request, rebuilt from the three fields src/remoteFlags.ts sends. Anything
// else is refused (400), not dropped: `$anon_distinct_id` makes PostHog write a link between two
// ids, `groups` and `group_properties` reach other entities, and `api_key` or `$token` could name
// another project. The token is read from `token` alone and must be ours. `geoip_disable` goes
// with it: the proxy does not forward the client address on this path, so PostHog would locate the
// device at a Cloudflare data center.
const FLAGS_FIELDS = new Set(['token', 'distinct_id', 'person_properties'])
const FLAGS_PROPERTY_NAME = /^[a-z][a-z0-9_]{0,39}$/

export type FlagsCheck = { body: Record<string, unknown> } | { problem: TokenProblem }

export function flagsRequestBody(payload: unknown, key: string): FlagsCheck {
  const bad = (reason: string): FlagsCheck => ({ problem: { status: 400, reason } })
  if (!isRecord(payload)) return bad('flags body is not an object')
  for (const field of Object.keys(payload)) {
    if (!FLAGS_FIELDS.has(field)) return bad('unexpected field in flags body')
  }
  if (payload.token !== key) return { problem: { status: 403, reason: 'foreign project token' } }
  const id = payload.distinct_id
  if (typeof id !== 'string' || id.length === 0 || id.length > MAX_FLAGS_ID_LENGTH) return bad('invalid distinct_id in flags body')
  const properties = payload.person_properties ?? {}
  if (!isRecord(properties)) return bad('invalid person_properties in flags body')
  const entries = Object.entries(properties)
  if (entries.length > MAX_FLAGS_PROPERTIES) return bad('too many person_properties in flags body')
  for (const [name, value] of entries) {
    const scalar = typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))
      || (typeof value === 'string' && value.length <= MAX_FLAGS_PROPERTY_LENGTH)
    if (!FLAGS_PROPERTY_NAME.test(name) || !scalar) return bad('invalid person property in flags body')
  }
  return { body: { token: key, distinct_id: id, person_properties: properties, geoip_disable: true } }
}

function forwardedHeaders(request: Request): Headers {
  const headers = new Headers()
  for (const name of FORWARDED_REQUEST_HEADERS) {
    const value = request.headers.get(name)
    if (value) headers.set(name, value)
  }
  // PostHog geolocates from the client IP and then discards it ("Discard client IP data" in the
  // project settings). Without this header every visitor would appear to be in a Cloudflare PoP.
  const clientIp = request.headers.get('cf-connecting-ip')
  if (clientIp) headers.set('x-forwarded-for', clientIp)
  return headers
}

async function relay(fetcher: typeof fetch, url: URL, init: RequestInit): Promise<Response> {
  let response: Response
  try {
    response = await fetcher(url.toString(), { ...init, redirect: 'manual' })
  } catch {
    return plain(502)
  }
  const out = new Response(response.body, response)
  out.headers.delete('set-cookie')
  // PostHog's CORS headers would widen who may read the response; withCors() sets ours.
  for (const name of [...out.headers.keys()]) {
    if (name.toLowerCase().startsWith('access-control-')) out.headers.delete(name)
  }
  return out
}

// Adds CORS for the app's WebView origins. Every response varies on Origin, so a cache never hands
// one origin's answer to another. Every response here is built by plain() or relay(), so its
// headers are mutable.
function withCors(request: Request, out: Response, allowedMethods: string | null): Response {
  out.headers.append('Vary', 'Origin')
  const origin = request.headers.get('origin')
  if (!origin || !NATIVE_APP_ORIGINS.has(origin)) return out
  out.headers.set('Access-Control-Allow-Origin', origin)
  if (request.method === 'OPTIONS' && allowedMethods) {
    out.headers.set('Access-Control-Allow-Methods', allowedMethods)
    out.headers.set('Access-Control-Allow-Headers', 'Content-Type')
    out.headers.set('Access-Control-Max-Age', '86400')
  }
  return out
}

export async function proxyPosthog(
  request: Request,
  env: Env,
  fetcher: typeof fetch = fetch,
): Promise<Response> {
  const route = ingestRoute(request.url)
  const allowedMethods = route ? (route.kind === 'config' ? 'GET, OPTIONS' : 'POST, OPTIONS') : null
  return withCors(request, await proxyRoute(request, env, fetcher, route, allowedMethods), allowedMethods)
}

async function proxyRoute(
  request: Request,
  env: Env,
  fetcher: typeof fetch,
  route: IngestRoute | null,
  allowedMethods: string | null,
): Promise<Response> {
  if (!route || !allowedMethods) return plain(404)
  if (request.method === 'OPTIONS') return plain(204, { Allow: allowedMethods })
  if (request.method !== (route.kind === 'config' ? 'GET' : 'POST')) return plain(405, { Allow: allowedMethods })

  const key = env.POSTHOG_PROJECT_KEY?.trim()
  if (!key) {
    console.error('[ingest] POSTHOG_PROJECT_KEY is not set; not forwarding events')
    return plain(503)
  }
  const upstream = posthogUpstreamUrl(request.url, env.POSTHOG_REGION)

  if (route.kind === 'config') {
    // The key is the path itself: any other project's config is not ours to serve.
    if (route.key !== key) {
      console.warn('[ingest] rejected: foreign project key in remote config path')
      return plain(403)
    }
    return relay(fetcher, upstream, { method: 'GET', headers: forwardedHeaders(request) })
  }

  const flags = route.kind === 'flags'
  const maxBody = flags ? MAX_FLAGS_BODY_BYTES : route.maxBody
  const declared = Number(request.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > maxBody) {
    console.warn('[ingest] rejected: body over the size limit')
    return plain(413)
  }
  let payload: unknown
  try {
    payload = await decodeIngestBody(await readLimited(request.body, maxBody), flags ? MAX_FLAGS_BODY_BYTES : route.maxDecoded)
    const checked = flags ? flagsRequestBody(payload, key) : null
    const problem = checked ? ('problem' in checked ? checked.problem : null) : tokenProblem(payload, key)
    if (problem) {
      console.warn(`[ingest] rejected: ${problem.reason}`)
      return plain(problem.status)
    }
    if (checked && 'body' in checked) payload = checked.body
  } catch (error) {
    if (error instanceof TooLarge) {
      console.warn('[ingest] rejected: body over the size limit')
      return plain(413)
    }
    const known = error instanceof Unreadable || error instanceof Ambiguous
    console.warn(`[ingest] rejected: ${known ? error.message : 'unreadable body'}`)
    return plain(error instanceof Ambiguous ? 400 : 403)
  }
  if (route.kind === 'capture' && route.sampled) {
    payload = samplePayload(payload, samplingTable(env.POSTHOG_EVENT_SAMPLING))
    // Every event was sampled out: nothing to send, and the SDK must not retry.
    if (payload === null) {
      return new Response('{"status":1}', { status: 200, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } })
    }
  }
  // The payload that was just validated (and sampled), not the client's bytes (see the header comment).
  const body = new TextEncoder().encode(JSON.stringify(payload))
  // A flags request carries no client address and no browser header: a device that sends no events
  // (the Android app) asks for its flags too, and must stay unlocated.
  const headers = flags ? new Headers({ accept: 'application/json' }) : forwardedHeaders(request)
  headers.set('content-type', 'application/json')
  return relay(fetcher, upstream, { method: 'POST', headers, body: body.slice().buffer })
}

export const onRequest: PagesFunction<Env> = ({ request, env }) => proxyPosthog(request, env)
