let offsetMs = 0
let bestRttMs = Number.POSITIVE_INFINITY
let sampledAt = 0

const SAMPLE_TTL_MS = 5 * 60_000
const MAX_USABLE_RTT_MS = 10_000
const MIN_MEANINGFUL_OFFSET_MS = 1500
// A coarse time knows the second and not much more: it only corrects a clock that is really wrong.
const COARSE_TOLERANCE_MS = 5000

const listeners = new Set<() => void>()
let announcedOffsetMs = 0

function setOffset(next: number): void {
  offsetMs = next
  // The multiplayer samples move the offset by a few milliseconds at a time: not worth a render.
  if (Math.abs(offsetMs - announcedOffsetMs) < MIN_MEANINGFUL_OFFSET_MS) return
  announcedOffsetMs = offsetMs
  for (const listener of [...listeners]) listener()
}

export function noteServerTime(serverTimeIso: string, requestStartedAt: number, receivedAt: number, samplePoint: 'midpoint' | 'response' = 'midpoint'): void {
  const serverMs = Date.parse(serverTimeIso)
  if (!Number.isFinite(serverMs) || !Number.isFinite(requestStartedAt) || !Number.isFinite(receivedAt)) return
  const rtt = Math.max(0, receivedAt - requestStartedAt)
  if (rtt > MAX_USABLE_RTT_MS) return
  if (Date.now() - sampledAt < SAMPLE_TTL_MS && rtt > bestRttMs) return
  // Multiplayer stamps serverTime while serializing the response, AFTER processing.
  // Treating it as a midpoint sample adds half the server work to the match clock.
  const localSampleAt = samplePoint === 'response' ? receivedAt : requestStartedAt + rtt / 2
  const next = serverMs - localSampleAt
  setOffset(Math.abs(next) < MIN_MEANINGFUL_OFFSET_MS ? 0 : next)
  bestRttMs = rtt
  sampledAt = Date.now()
}

/**
 * The time of the server read from any of its answers (src/responseClock.ts), good to about a second.
 * It leaves the offset alone while the two agree, so it never blurs a sample of the multiplayer, and
 * it gives way to the next one of those.
 */
export function noteCoarseServerTime(serverMs: number, requestStartedAt: number, receivedAt: number): void {
  const rtt = receivedAt - requestStartedAt
  if (!Number.isFinite(serverMs) || !(rtt >= 0 && rtt <= MAX_USABLE_RTT_MS)) return
  const next = serverMs - (requestStartedAt + rtt / 2)
  const tolerance = COARSE_TOLERANCE_MS + rtt
  if (Math.abs(next - offsetMs) <= tolerance) return
  bestRttMs = Number.POSITIVE_INFINITY
  sampledAt = 0
  setOffset(Math.abs(next) <= tolerance ? 0 : next)
}

/** Calls `listener` when what the app knows of the server clock changes. */
export function subscribeServerClock(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/** The time of the server at a moment read from the clock of the device. */
export function serverMoment(deviceMs: number): number {
  return deviceMs + offsetMs
}

export function serverNow(): number {
  return Date.now() + offsetMs
}

export function serverClockOffsetMs(): number {
  return offsetMs
}

export function resetServerClock(): void {
  offsetMs = 0
  announcedOffsetMs = 0
  bestRttMs = Number.POSITIVE_INFINITY
  sampledAt = 0
}
