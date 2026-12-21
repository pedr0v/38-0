import { getSupabase, type RpcAnswer } from './lib/supabase'

// The membership page shows how many members the club has. The count changes slowly, so each
// browser asks the server at most once per hour. A failure hides the line and never blocks the page.
const CACHE_KEY = '38-0:public-member-count:v1'
export const PUBLIC_MEMBER_COUNT_TTL_MS = 60 * 60 * 1000

interface CachedMemberCount {
  count: number
  fetchedAt: number
}

let pending: Promise<number | null> | null = null

function validCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

/** The cached count while it is younger than one hour. Otherwise null. */
export function cachedPublicMemberCount(now = Date.now()): number | null {
  try {
    const raw = localStorage.getItem(CACHE_KEY)
    if (raw === null) return null
    const entry: unknown = JSON.parse(raw)
    if (typeof entry !== 'object' || entry === null) return null
    const { count, fetchedAt } = entry as Partial<CachedMemberCount>
    if (!validCount(count) || typeof fetchedAt !== 'number' || !Number.isFinite(fetchedAt)) return null
    if (fetchedAt > now || now - fetchedAt >= PUBLIC_MEMBER_COUNT_TTL_MS) return null
    return count
  } catch {
    return null
  }
}

async function fetchPublicMemberCount(now: number): Promise<number | null> {
  try {
    const supabase = await getSupabase()
    if (!supabase) return null
    const reply: RpcAnswer = await supabase.rpc('public_member_count')
    const { data, error } = reply
    if (error || !validCount(data)) return null
    const entry: CachedMemberCount = { count: data, fetchedAt: now }
    try {
      localStorage.setItem(CACHE_KEY, JSON.stringify(entry))
    } catch {
      // Private mode can block storage. The page still shows the count on this visit.
    }
    return data
  } catch {
    return null
  }
}

/** The member count from the cache or from `public_member_count()`. A failure gives null. */
export function loadPublicMemberCount(now = Date.now()): Promise<number | null> {
  const cached = cachedPublicMemberCount(now)
  if (cached !== null) return Promise.resolve(cached)
  // Two mounts of the page in a row share one request.
  pending ??= fetchPublicMemberCount(now).finally(() => { pending = null })
  return pending
}
