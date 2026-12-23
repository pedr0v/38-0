// The Auth client refreshes a session when the device clock says it is about to expire. With the
// clock behind, a token the server already refuses still looks valid here, and every call of the
// account gets a 401 until the clock catches up. This wraps the fetch of the Supabase client: a call
// refused because its token expired refreshes the session once and is sent once more.
//
// Only a refusal decided before anything ran counts: PostgREST checks the token before it opens the
// transaction, and the gateway of the Edge Functions before it starts the function. A 401 a function
// answers itself ({ error: 'unauthorized' }) may come after it did something, so it is never repeated.
import type { AuthResponse, Session } from '@supabase/supabase-js'

type Fetch = typeof fetch

export interface SessionSource {
  getSession: () => Promise<{ data: { session: Session | null } }>
  refreshSession: () => Promise<AuthResponse>
}

/** A refused call waits this long for the refresh; after that it gets the refusal back. */
export const REFUSED_SESSION_WAIT_MS = 8_000
/** A token this young that is refused does not need a refresh: another one would be refused too. */
export const FRESH_TOKEN_MS = 60_000

const EXPIRED_CODES: readonly { path: string; codes: readonly string[] }[] = [
  { path: '/rest/v1/', codes: ['PGRST303'] },
  { path: '/functions/v1/', codes: ['UNAUTHORIZED_ASYMMETRIC_JWT', 'UNAUTHORIZED_LEGACY_JWT'] },
]

/** The account of a user token; null for the public key, which is not of any account. */
function accountOf(token: string): string | null {
  try {
    const claims: unknown = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')))
    const sub = (claims as { sub?: unknown } | null)?.sub
    return typeof sub === 'string' && sub ? sub : null
  } catch {
    return null
  }
}

async function refusedAsExpired(response: Response, codes: readonly string[]): Promise<boolean> {
  try {
    const body: unknown = await response.clone().json()
    const code = (body as { code?: unknown } | null)?.code
    return typeof code === 'string' && codes.includes(code)
  } catch {
    return false
  }
}

/** The answer, or null when it takes too long. A caller that gives up gets its own abort, as in fetch. */
function waitFor<T>(answer: Promise<T>, signal: AbortSignal | null | undefined): Promise<T | null> {
  return new Promise((resolve, reject) => {
    const finish = (settle: () => void) => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      settle()
    }
    const onAbort = () => finish(() => reject(signal?.reason as Error))
    const timer = setTimeout(() => finish(() => resolve(null)), REFUSED_SESSION_WAIT_MS)
    answer.then((value) => finish(() => resolve(value)), () => finish(() => resolve(null)))
    if (signal?.aborted) onAbort()
    else signal?.addEventListener('abort', onAbort, { once: true })
  })
}

export function retryRefusedSession(send: Fetch, url: string, source: () => SessionSource | null): Fetch {
  const base = url.replace(/\/+$/, '')
  const recoveries = new Map<string, Promise<Session | null>>()
  let minted: { token: string; at: number } | null = null

  async function recover(refused: string): Promise<Session | null> {
    const auth = source()
    if (!auth) return null
    const { data: { session: stored } } = await auth.getSession()
    if (!stored) return null
    // Another tab, or a call refused a moment earlier, already refreshed it (or another account signed
    // in: the caller compares).
    if (stored.access_token !== refused) return stored
    // Without an argument: the client refreshes what is stored now, so an account that signed in
    // meanwhile is never overwritten by the one of this call.
    const { data: { session } } = await auth.refreshSession()
    if (session) minted = { token: session.access_token, at: performance.now() }
    return session
  }

  function recoverOnce(refused: string): Promise<Session | null> {
    const running = recoveries.get(refused)
    if (running) return running
    const started = recover(refused).finally(() => recoveries.delete(refused))
    recoveries.set(refused, started)
    return started
  }

  return async (input, init) => {
    const response = await send(input, init)
    // The body of a Request or of a stream is gone after the first try.
    if (response.status !== 401 || input instanceof Request || init?.body instanceof ReadableStream) return response
    const target = String(input)
    const codes = EXPIRED_CODES.find(({ path }) => target.startsWith(base + path))?.codes
    const token = new Headers(init?.headers).get('Authorization')?.replace(/^Bearer /i, '')
    const account = token ? accountOf(token) : null
    if (!codes || !token || !account || !await refusedAsExpired(response, codes)) return response
    if (minted?.token === token && performance.now() - minted.at < FRESH_TOKEN_MS) {
      console.warn('[auth] a token just refreshed was refused as expired')
      return response
    }

    const session = await waitFor(recoverOnce(token), init?.signal)
    if (!session || session.user.id !== account || session.access_token === token) {
      console.warn('[auth] call refused as expired, not repeated: session not refreshed, gone or of another account')
      return response
    }
    const headers = new Headers(init?.headers)
    headers.set('Authorization', `Bearer ${session.access_token}`)
    const repeated = await send(input, { ...init, headers })
    return repeated.status === 401 && await refusedAsExpired(repeated, codes) ? response : repeated
  }
}
