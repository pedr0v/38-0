// Same-origin tunnel for Sentry (src/sentry.ts sets it as the SDK's `tunnel`). The SPA posts envelopes
// to /api/sentry-tunnel and this function forwards them to the ingest host of SENTRY_DSN, so the CSP
// needs no third-party host and ad blockers that block the Sentry host do not drop errors. Requires
// "/api/sentry-tunnel" in public/_routes.json `include`.
//
// Environment (Cloudflare Pages → Settings → Variables): SENTRY_DSN, the same DSN as VITE_SENTRY_DSN.
// Without it the tunnel does not exist (404).
//
// Not an open relay: the upstream URL comes from SENTRY_DSN alone, never from the envelope; an envelope
// whose header names another DSN is refused (403); bodies are size-capped. The header line that goes
// upstream is the one checked here, re-serialized, so a duplicate "dsn" key cannot make Sentry read a
// different DSN than the one validated.
//
// CORS: as in functions/ingest, only the app WebViews' two exact origins get Access-Control-Allow-Origin.

type Env = { SENTRY_DSN?: string }

export const MAX_ENVELOPE_BYTES = 200 * 1024
export const NATIVE_APP_ORIGINS: ReadonlySet<string> = new Set(['capacitor://localhost', 'https://localhost'])
const ALLOWED_METHODS = 'POST, OPTIONS'

type Dsn = { protocol: string; host: string; publicKey: string; pathPrefix: string; projectId: string }

export function parseDsn(raw: unknown): Dsn | null {
  if (typeof raw !== 'string') return null
  let url: URL
  try {
    url = new URL(raw.trim())
  } catch {
    return null
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
  const parts = url.pathname.split('/').filter(Boolean)
  const projectId = parts.pop()
  if (!url.username || !projectId || !/^\d+$/.test(projectId) || url.search || url.hash) return null
  return {
    protocol: url.protocol,
    host: url.host,
    publicKey: decodeURIComponent(url.username),
    pathPrefix: parts.length ? `/${parts.join('/')}` : '',
    projectId,
  }
}

export function sameDsn(a: Dsn, b: Dsn): boolean {
  return a.protocol === b.protocol && a.host === b.host && a.publicKey === b.publicKey
    && a.pathPrefix === b.pathPrefix && a.projectId === b.projectId
}

export function envelopeUrl(dsn: Dsn): string {
  return `${dsn.protocol}//${dsn.host}${dsn.pathPrefix}/api/${dsn.projectId}/envelope/`
}

class TooLarge extends Error {}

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
      await reader.cancel().catch(() => console.warn('[sentry-tunnel] body over the size limit: reader not cancelled'))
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

// The envelope with its header line rebuilt from the parsed header, or null when the header is not a
// JSON object naming the configured DSN.
export function checkedEnvelope(bytes: Uint8Array, configured: Dsn): Uint8Array | null {
  let end = bytes.indexOf(0x0a)
  if (end < 0) end = bytes.length
  let header: unknown
  try {
    header = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, end)))
  } catch {
    return null
  }
  if (!isRecord(header)) return null
  const dsn = parseDsn(header.dsn)
  if (!dsn || !sameDsn(dsn, configured)) return null
  const line = new TextEncoder().encode(JSON.stringify(header))
  const rest = bytes.subarray(end)
  const out = new Uint8Array(line.byteLength + rest.byteLength)
  out.set(line, 0)
  out.set(rest, line.byteLength)
  return out
}

function plain(status: number, extra: Record<string, string> = {}): Response {
  return new Response(null, { status, headers: { 'Cache-Control': 'no-store', ...extra } })
}

function withCors(request: Request, out: Response): Response {
  out.headers.append('Vary', 'Origin')
  const origin = request.headers.get('origin')
  if (!origin || !NATIVE_APP_ORIGINS.has(origin)) return out
  out.headers.set('Access-Control-Allow-Origin', origin)
  if (request.method === 'OPTIONS') {
    out.headers.set('Access-Control-Allow-Methods', ALLOWED_METHODS)
    out.headers.set('Access-Control-Allow-Headers', 'Content-Type')
    out.headers.set('Access-Control-Max-Age', '86400')
  }
  return out
}

export type TunnelContext = { waitUntil: (promise: Promise<unknown>) => void }

export async function sentryTunnel(
  request: Request,
  env: Env,
  ctx: TunnelContext,
  fetcher: typeof fetch = fetch,
): Promise<Response> {
  return withCors(request, await tunnel(request, env, ctx, fetcher))
}

async function tunnel(request: Request, env: Env, ctx: TunnelContext, fetcher: typeof fetch): Promise<Response> {
  const configured = parseDsn(env.SENTRY_DSN)
  if (!configured) return plain(404)
  if (request.method === 'OPTIONS') return plain(204, { Allow: ALLOWED_METHODS })
  if (request.method !== 'POST') return plain(405, { Allow: ALLOWED_METHODS })

  const declared = Number(request.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > MAX_ENVELOPE_BYTES) return plain(413)
  // The browser SDK sends plain envelopes; a compressed body could not be checked.
  const encoding = request.headers.get('content-encoding')?.trim().toLowerCase()
  if (encoding && encoding !== 'identity') return plain(415)

  let bytes: Uint8Array
  try {
    bytes = await readLimited(request.body, MAX_ENVELOPE_BYTES)
  } catch (error) {
    return plain(error instanceof TooLarge ? 413 : 400)
  }
  const envelope = checkedEnvelope(bytes, configured)
  if (!envelope) {
    console.warn('[sentry-tunnel] rejected: envelope without the configured DSN')
    return plain(403)
  }

  // No client address, cookie or browser header goes along: Sentry gets only the envelope.
  ctx.waitUntil(
    fetcher(envelopeUrl(configured), {
      method: 'POST',
      headers: { 'content-type': 'application/x-sentry-envelope' },
      body: envelope.slice().buffer,
      redirect: 'manual',
    }).then(
      (response) => {
        if (!response.ok) console.warn(`[sentry-tunnel] upstream answered ${response.status}`)
      },
      () => console.warn('[sentry-tunnel] upstream unreachable'),
    ),
  )
  return plain(204)
}

export const onRequest: PagesFunction<Env> = (context) =>
  sentryTunnel(context.request, context.env, { waitUntil: (promise) => context.waitUntil(promise) })
