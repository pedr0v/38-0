// Supabase runs an Edge Function in the region closest to the caller, while the database is in
// São Paulo. A function that asks it several things in a row, called from another continent, crosses
// the ocean once per query. With the flag `functions_near_database` on, the calls below ask for the
// region of the database, so the player crosses it once per call.
//
// The region goes in the URL only. The `region` option of supabase-js also sends the header
// `x-region`, which the functions do not allow (Access-Control-Allow-Headers): the browser would
// refuse the call at the preflight.
//
// A call that names its region is not moved to another one when that region is down: the flag is the
// way back. It is read without an exposure event: it is a switch, not a test.
import { remoteFlagUnexposed } from './remoteFlags'

type Fetch = typeof fetch

const DATABASE_REGION = 'sa-east-1'
const NEAR_DATABASE: readonly string[] = ['friends', 'multiplayer-room', 'native-store-sync']

/** Wraps the fetch of the Supabase client. Any other call goes on exactly as it came. */
export function functionsNearDatabase(send: Fetch, url: string): Fetch {
  const targets = new Set(NEAR_DATABASE.map((name) => `${url.replace(/\/+$/, '')}/functions/v1/${name}`))
  return (input, init) => {
    if (input instanceof Request) return send(input, init)
    const target = String(input)
    if (!targets.has(target.split('?')[0]) || !remoteFlagUnexposed('functions_near_database')) return send(input, init)
    const pinned = new URL(target)
    pinned.searchParams.set('forceFunctionRegion', DATABASE_REGION)
    return send(pinned.href, init)
  }
}
