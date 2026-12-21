import { getSupabase, type RpcAnswer } from './lib/supabase'

const shown = new Set<string>()
const claims = new Map<string, Promise<boolean>>()

/** Where this device keeps the server's "no" to the claim `key` (`campaign:userId`): when it came, in ms. */
const noKey = (key: string) => `${key}:no`

/**
 * True while this device keeps a server "no" for this notice and account that is younger than
 * `forMs` at `now` (the `keepNoFor` option of `claimCampaignNotice`).
 */
export function campaignNoticeSaidNo(campaign: string, userId: string, forMs: number, now: number): boolean {
  try {
    const at = Number(localStorage.getItem(noKey(`${campaign}:${userId}`)))
    return at > 0 && at <= now && now - at < forMs
  } catch {
    return false
  }
}

/**
 * True when this device already showed the notice `campaign` to this account (or to the visitor):
 * the receipt `markCampaignNoticeShown` keeps. Another device of the account may have shown it
 * too; only the claim on the server knows that.
 */
export function campaignNoticeSeen(campaign: string, userId: string | null): boolean {
  const key = `${campaign}:${userId ?? 'guest'}`
  if (shown.has(key)) return true
  try {
    return !!localStorage.getItem(key)
  } catch {
    return false
  }
}

/**
 * Share in-flight claims across StrictMode mounts; the server deduplicates devices. With `keepNoFor`
 * (ms), this device keeps the server's "no" (an account the notice is not for, or a notice another
 * device showed) for that long and does not ask again meanwhile. A failed claim is never kept.
 */
export function claimCampaignNotice(campaign: string, userId: string | null, rpc: string, { keepNoFor = 0 }: { keepNoFor?: number } = {}) {
  const key = `${campaign}:${userId ?? 'guest'}`
  if (shown.has(key)) return { key, result: Promise.resolve(false) }
  if (!claims.has(key)) claims.set(key, (async () => {
    try { if (localStorage.getItem(key)) return false } catch { /* private browsing */ }
    if (userId) {
      if (keepNoFor > 0 && campaignNoticeSaidNo(campaign, userId, keepNoFor, Date.now())) return false
      const client = await getSupabase()
      if (!client) return false
      const reply: RpcAnswer = await client.rpc(rpc, { p_campaign: campaign })
      const { data, error } = reply
      if (error) { console.warn(`[${campaign}] notice claim failed`, error); return false }
      if (data === false && keepNoFor > 0) {
        try { localStorage.setItem(noKey(key), String(Date.now())) } catch { /* the next visit asks again */ }
      }
      if (data !== true) return false
    }
    return true
  })().catch(error => { console.warn(`[${campaign}] notice failed`, error); return false }))
  return { key, result: claims.get(key)! }
}

/**
 * The claim this page already made for the notice `campaign` and this account (or the visitor), or
 * undefined. Reads only: it never makes a claim, so a notice that waits on another one cannot spend
 * that one's showing.
 */
export function campaignNoticeClaimMade(campaign: string, userId: string | null): Promise<boolean> | undefined {
  return claims.get(`${campaign}:${userId ?? 'guest'}`)
}

/** This device keeps a receipt of the notice `key` (markCampaignNoticeShown). */
export function campaignNoticeShownHere(key: string): boolean {
  try {
    return localStorage.getItem(key) !== null
  } catch {
    return false
  }
}

export function markCampaignNoticeShown(key: string) {
  shown.add(key)
  try { localStorage.setItem(key, 'seen') } catch { /* session claim still deduplicates */ }
}
