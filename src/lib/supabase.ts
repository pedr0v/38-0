import type { PostgrestError, SupabaseClient } from '@supabase/supabase-js'
import { backendFetch } from '../backendStatus'
import { CLIENT_LOADED } from '../clientLoaded'
import { functionsNearDatabase } from '../functionRegion'
import { retryRefusedSession, type SessionSource } from '../refusedSession'
import { noteResponseTime } from '../responseClock'

// Both values are public/anon by design — Row Level Security (see supabase/migrations) is what
// actually guards the data. When they're absent (local dev, or before the project is wired) the
// client is null and the whole app runs exactly as before: localStorage-only, no account, no sync.
const url = import.meta.env.VITE_SUPABASE_URL
const anon = import.meta.env.VITE_SUPABASE_ANON_KEY

/**
 * The answer of an untyped `supabase.rpc` call, read as `unknown` so each caller narrows the body
 * with its own row parser instead of trusting the server's shape.
 */
export interface RpcAnswer {
  data: unknown
  error: PostgrestError | null
}

/**
 * The answer of a `supabase.functions.invoke` call, read as `unknown` (or as the `T` the caller
 * asked for) so each caller narrows the body instead of trusting the function's shape.
 */
export interface InvokeAnswer<T = unknown> {
  data: T | null
  error: { message: string; context?: unknown } | null
}

export const cloudEnabled = !!(url && anon)

let clientPromise: Promise<SupabaseClient | null> | null = null
let failedLoads = 0

const importClient = () => import('@supabase/supabase-js').then(({ createClient }) => createClient)

// Safari on the iPhone remembers a failed import() for as long as the tab lives, also on the pages opened
// or reloaded in it: the same address fails again without a request. So a failure is followed at once by a
// second try under an address no page of the tab has used. Only the import() of the build has the name of
// the file, next to this one, so it is read from there; the dev server has no such name.
async function loadCreateClient() {
  if (!failedLoads) {
    try {
      return await importClient()
    } catch (e) {
      failedLoads += 1
      console.warn('[auth] client file failed, asking again:', e)
    }
  }
  const file = /\bimport\(\s*["'`]\.\/([^"'`]+)["'`]\s*\)/.exec(String(importClient))?.[1]
  if (!file) return importClient()
  const client = await import(/* @vite-ignore */ `./${file}?retry=${Date.now()}-${failedLoads}`) as typeof import('@supabase/supabase-js')
  return client.createClient
}

export async function getSupabase(): Promise<SupabaseClient | null> {
  if (!url || !anon) return null
  clientPromise ??= loadCreateClient().then((createClient) => {
    let auth: SessionSource | null = null
    const client = createClient(url, anon, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
        flowType: 'pkce',
      },
      // backendFetch tells "the backend does not answer" apart from "the device is offline"
      // (src/backendStatus.ts); noteResponseTime reads the time of the server from its answers;
      // retryRefusedSession refreshes a session the server refused as expired;
      // functionsNearDatabase, outside it, picks the region once, so the repeated call keeps it.
      global: {
        fetch: functionsNearDatabase(
          retryRefusedSession(noteResponseTime(backendFetch(url, anon), url), url, () => auth), url,
        ),
      },
    })
    auth = client.auth
    if (typeof window !== 'undefined') window.dispatchEvent(new Event(CLIENT_LOADED))
    return client
  }).catch((error) => {
    clientPromise = null
    failedLoads += 1
    throw error
  })
  return clientPromise
}
