const PREFIX = '38-0:woovi-attempt:'
const memory = new Map<string, string>()
/** Where an attempt that ended was kept, for the attempt that replaces it on the same screen. */
const vacated = new Map<string, Set<string>>()

/** Persist only the opaque attempt reference, never customer or bank details. */
export function getOrCreateWooviAttempt(userId: string, plan: string, recipient?: string): string {
  // A gift for another player is another charge. Never resume the old plan-only gift key.
  const gift = plan === 'gift-pix' || plan === 'gift-patron-pix'
  const recipientScope = gift ? `:recipient:${recipient?.trim().toLowerCase() ?? 'missing'}` : ''
  const key = `${PREFIX}${userId}:${plan}${recipientScope}`
  let attemptId = memory.get(key)
  try { attemptId = localStorage.getItem(key) || attemptId } catch { /* Private browsing can disable storage. */ }
  if (!attemptId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(attemptId)) {
    attemptId = crypto.randomUUID()
  }
  memory.set(key, attemptId)
  try { localStorage.setItem(key, attemptId) } catch { /* Keep the in-memory reference. */ }
  return attemptId
}

function storedAttemptKeys(): string[] {
  return Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index))
    .filter((key): key is string => key !== null && key.startsWith(PREFIX))
}

export function clearWooviAttempt(attemptId: string): void {
  const places = vacated.get(attemptId) ?? new Set<string>()
  for (const [key, value] of memory) {
    if (value !== attemptId) continue
    memory.delete(key)
    places.add(key)
  }
  try {
    const keys = storedAttemptKeys().filter((key) => localStorage.getItem(key) === attemptId)
    for (const key of keys) {
      localStorage.removeItem(key)
      places.add(key)
    }
  } catch { /* The server remains the source of truth. */ }
  if (places.size) vacated.set(attemptId, places)
}

/**
 * The browser resumes `resumedAttemptId` where it resumed `attemptId`. That holds for an attempt
 * that already ended and was cleared: the code that replaces it takes the place it left, unless
 * another attempt took that place meanwhile.
 */
export function replaceWooviAttempt(attemptId: string, resumedAttemptId: string): void {
  for (const [key, value] of memory) if (value === attemptId) memory.set(key, resumedAttemptId)
  try {
    for (const key of storedAttemptKeys()) {
      if (key.startsWith(PREFIX) && localStorage.getItem(key) === attemptId) localStorage.setItem(key, resumedAttemptId)
    }
  } catch { /* The server can recover the same reference again on the next visit. */ }
  const places = vacated.get(attemptId)
  if (!places) return
  vacated.delete(attemptId)
  for (const key of places) {
    try {
      if (localStorage.getItem(key) !== null) continue
      localStorage.setItem(key, resumedAttemptId)
    } catch { /* Keep the in-memory reference. */ }
    if (!memory.has(key)) memory.set(key, resumedAttemptId)
  }
}
