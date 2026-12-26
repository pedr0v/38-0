// How many challenge short links this device asked for in the last 24 hours. The server refuses a
// device or an account past its limit in a moving window of 24 hours (create_share_link: 10 links
// for a device with no account, 30 for an account). Below EARLY_SHORT_LINKS the final paper asks for
// the link when the campaign ends, so the first share already carries it. Past that it asks only when
// the player goes for a share button, and what is left of the limit goes to campaigns being shared.

// Leaves 4 of the 10 links of a device with no account. The same number for everyone.
const EARLY_SHORT_LINKS = 6
const WINDOW_MS = 24 * 60 * 60 * 1000
// The most links the server gives an account in the window: a longer list changes no answer.
const KEPT_REQUESTS = 30
const STORAGE_KEY = '38-0:short-link-requests:v1'

interface ShortLinkRequest {
  token: string // the challenge token: the same campaign has the same one after a reload
  at: number
}

// Holds the list once the browser refuses to store it, for the rest of the page load.
let memoryRequests: ShortLinkRequest[] | null = null

function storedRequests(): unknown {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]')
  } catch {
    return []
  }
}

// A request counts for 24 hours on both sides of now: one made just before the clock went back still
// counts, and one from a clock that was days ahead does not hold the budget until that day comes.
function recentRequests(now: number): ShortLinkRequest[] {
  const requests = memoryRequests ?? storedRequests()
  if (!Array.isArray(requests)) return []
  return requests.filter((request: Partial<ShortLinkRequest> | null): request is ShortLinkRequest =>
    typeof request?.token === 'string' && typeof request.at === 'number' && Math.abs(now - request.at) < WINDOW_MS)
}

// A campaign that already asked may ask again: the server answers with the link it has.
export function mayAskShortLinkEarly(token: string): boolean {
  const requests = recentRequests(Date.now())
  return requests.length < EARLY_SHORT_LINKS || requests.some((request) => request.token === token)
}

export function countShortLinkRequest(token: string): void {
  const now = Date.now()
  const requests = recentRequests(now)
  if (requests.some((request) => request.token === token)) return
  const next = [...requests, { token, at: now }].slice(-KEPT_REQUESTS)
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
    memoryRequests = null
  } catch {
    memoryRequests = next
  }
}
