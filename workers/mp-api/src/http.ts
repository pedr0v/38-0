import type { Env } from './env.ts'

// Browser origins that may read mp-api answers. The API authenticates with a bearer token, never a
// cookie, so CORS is not what protects an account here; the list only keeps other sites from using
// a visitor's browser as a client. Native apps: iOS serves the bundle from capacitor://localhost and
// Android from https://localhost (capacitor.config.ts, androidScheme).
const SITE_ORIGINS: readonly string[] = [
  'https://38zero.com.br',
  'https://38nil.fun',
  'https://8nil.fun',
  'capacitor://localhost',
  'https://localhost',
]

const ORIGIN_PATTERN = /^[a-z][a-z0-9+.-]*:\/\/[a-z0-9.-]+(:\d{1,5})?$/i

export function allowedOrigins(env: Env): string[] {
  const extra = (env.ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((origin) => origin.trim())
    .filter((origin) => ORIGIN_PATTERN.test(origin))
  return [...SITE_ORIGINS, ...extra]
}

/** CORS headers for this request: the origin is echoed only when it is on the list. */
export function corsHeaders(request: Request, env: Env): Record<string, string> {
  const origin = request.headers.get('origin')
  const headers: Record<string, string> = { Vary: 'Origin' }
  if (origin && allowedOrigins(env).includes(origin)) {
    headers['Access-Control-Allow-Origin'] = origin
  }
  return headers
}

export function preflight(request: Request, env: Env): Response {
  return new Response(null, {
    status: 204,
    headers: {
      ...corsHeaders(request, env),
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'authorization, content-type',
      'Access-Control-Max-Age': '600',
    },
  })
}

/**
 * JSON answer. `no-store` is the default: a route that may be cached at the edge says so itself,
 * and no answer that depends on the caller ever does.
 */
export function json(
  request: Request,
  env: Env,
  body: unknown,
  status = 200,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...corsHeaders(request, env),
      ...headers,
    },
  })
}

export function errorJson(
  request: Request,
  env: Env,
  error: string,
  status: number,
  headers: Record<string, string> = {},
): Response {
  return json(request, env, { ok: false, error }, status, headers)
}
