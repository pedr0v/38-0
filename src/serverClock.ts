let offsetMs = 0
let bestRttMs = Number.POSITIVE_INFINITY
let sampledAt = 0

const SAMPLE_TTL_MS = 5 * 60_000
const MAX_USABLE_RTT_MS = 10_000
const MIN_MEANINGFUL_OFFSET_MS = 1500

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
  offsetMs = Math.abs(next) < MIN_MEANINGFUL_OFFSET_MS ? 0 : next
  bestRttMs = rtt
  sampledAt = Date.now()
}

export function serverNow(): number {
  return Date.now() + offsetMs
}

export function serverClockOffsetMs(): number {
  return offsetMs
}

export function resetServerClock(): void {
  offsetMs = 0
  bestRttMs = Number.POSITIVE_INFINITY
  sampledAt = 0
}
