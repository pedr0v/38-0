// The time of the server, read from the answers the app gets anyway. The Daily opens on the clock of
// the server, and outside the multiplayer nothing else tells a device with a wrong clock that its day
// is not the open one. Wraps the fetch of the Supabase client.
//
// Two answers tell the time, both only as they arrive:
// - the Date header of the database API, the only one that lets the page read it (PostgREST lists it
//   in Access-Control-Expose-Headers). It needs no account.
// - the `iat` of a token the Auth server has just issued. The stored token is never read: it says when
//   the session was refreshed, not what time it is.
import { noteCoarseServerTime } from './serverClock'

type Fetch = typeof fetch

/** Both sources drop the fraction of the second: on average, half of one. */
const DROPPED_FRACTION_MS = 500

async function issuedAt(response: Response): Promise<number> {
  try {
    const body: unknown = await response.json()
    const token = (body as { access_token?: unknown } | null)?.access_token
    if (typeof token !== 'string') return Number.NaN
    const claims: unknown = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')))
    const iat = (claims as { iat?: unknown } | null)?.iat
    return typeof iat === 'number' ? iat * 1000 : Number.NaN
  } catch {
    return Number.NaN
  }
}

export function noteResponseTime(send: Fetch, url: string): Fetch {
  const base = url.replace(/\/+$/, '')
  return async (input, init) => {
    const startedAt = Date.now()
    const response = await send(input, init)
    // A GET may come from the HTTP cache, with the Date of the day it was stored.
    if (input instanceof Request || init?.method?.toUpperCase() !== 'POST') return response
    const receivedAt = Date.now()
    const note = (serverMs: number) => noteCoarseServerTime(serverMs + DROPPED_FRACTION_MS, startedAt, receivedAt)
    const target = String(input)
    if (target.startsWith(`${base}/rest/v1/`)) note(Date.parse(response.headers.get('Date') ?? ''))
    else if (response.ok && target.startsWith(`${base}/auth/v1/token`)) void issuedAt(response.clone()).then(note)
    return response
  }
}
