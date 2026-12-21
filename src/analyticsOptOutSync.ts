import { getSupabase, type RpcAnswer } from './lib/supabase'
import { analyticsOptedOut } from './posthog'
import { scopedStorageKey } from './storageScope'

// The "do not send usage statistics" choice of the privacy pages lives in this browser
// (ANALYTICS_OPT_OUT_KEY in posthog.ts), so the server never sees it. The PostHog events the server
// sends about an account (memberships, divisions) read the account copy instead:
// profiles.analytics_opt_out (migration 0172), written only through set_analytics_opt_out.
//
// - Opting out always reaches the account: at sign-in, on every page load with a session, and when
//   the privacy page changes the flag in another tab.
// - Opting back in only travels from a browser that opted this same account out (the per-account
//   marker below). A browser that simply never opted out never undoes another device's choice.

const SYNCED_KEY = '38-0:analytics:opt-out-synced:v1'

function syncedKey(userId: string): string {
  return scopedStorageKey(SYNCED_KEY, userId)
}

function readMarker(userId: string): boolean {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(syncedKey(userId)) === '1'
  } catch {
    return false
  }
}

function writeMarker(userId: string, synced: boolean): void {
  try {
    if (typeof localStorage === 'undefined') return
    if (synced) localStorage.setItem(syncedKey(userId), '1')
    else localStorage.removeItem(syncedKey(userId))
  } catch {
    // Without storage the next page load compares again.
  }
}

// The caller-scoped RPC writes the row of whoever the client is signed in as, so the session is
// checked first: a write meant for one account never lands on another that signed in meanwhile.
// False when the write did not land.
async function writeAccountOptOut(userId: string, optOut: boolean): Promise<boolean> {
  try {
    const supabase = await getSupabase()
    if (!supabase) return false
    const { data: auth } = await supabase.auth.getSession()
    if (auth.session?.user?.id !== userId) return false
    const reply: RpcAnswer = await supabase.rpc('set_analytics_opt_out', { p_opt_out: optOut })
    const { data, error } = reply
    if (error) {
      console.warn('[analytics] opt-out sync failed:', error.code ?? 'unknown')
      return false
    }
    return data === true
  } catch {
    return false
  }
}

/**
 * Brings the signed-in account's analytics_opt_out in line with this browser's choice.
 * `accountOptOut` is the value from the loaded profile (undefined when unknown). Returns the
 * account value after the call; on a failed write it returns `accountOptOut` and the next call
 * tries again. Never throws.
 */
export async function syncAnalyticsOptOut(userId: string, accountOptOut: boolean | undefined): Promise<boolean | undefined> {
  if (!userId) return accountOptOut
  if (analyticsOptedOut()) {
    if (accountOptOut !== true && !(await writeAccountOptOut(userId, true))) return accountOptOut
    // Remember that this browser holds the opt-out of this account, so turning it off here later
    // can turn it off on the account too.
    writeMarker(userId, true)
    return true
  }
  // This browser sends statistics. Only an opt-out it set itself for this account is undone.
  if (!readMarker(userId)) return accountOptOut
  if (accountOptOut === false) {
    writeMarker(userId, false)
    return false
  }
  if (!(await writeAccountOptOut(userId, false))) return accountOptOut
  writeMarker(userId, false)
  return false
}
