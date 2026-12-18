// Per-event sampling for the /ingest proxy (functions/ingest/[[path]].ts). Underscore prefix keeps
// this file out of Pages Functions routing (same convention as _middleware.ts).
//
// WHY: high-volume product events dominate the PostHog bill, and the iOS app's WebView posts to
// /ingest from binaries that are already in the store. Sampling here is the one switch that reaches
// the web SPA, the static pages (dist/ph.js) and every shipped app at once, and it changes or goes
// back without a store build.
//
// HOW:
// - Each event name has a keep rate in [0, 1] (DEFAULT_EVENT_SAMPLING). Anything not listed is kept
//   at 1: funnel, account, billing, identity and multiplayer events, and unknown events (fail open).
// - The env var POSTHOG_EVENT_SAMPLING (JSON `{"event": rate}`) is merged over the table. Invalid
//   JSON or a rate outside [0, 1] keeps the default table and logs why.
// - The decision is per device: a stable hash of properties.$device_id (falling back to the
//   distinct_id) gives a bucket in [0, 1), and the event is kept when bucket < rate. A device is in
//   or out for every event that shares a rate, so its funnel stays coherent, and identify does not
//   move it ($device_id survives identify). An event with no id at all is kept, unless its rate
//   is 0 (switched off).
// - A kept event whose rate is below 1 carries properties.sample_rate (the client's own
//   sample_rate, default 1, times the proxy rate) and properties.proxy_sample_rate, so counts can be
//   reweighted in PostHog (count / sample_rate).

export const DEFAULT_EVENT_SAMPLING: Readonly<Record<string, number>> = Object.freeze({
  // UI telemetry nobody reads: dropped.
  sheet_open: 0,
  tab_switch: 0,
  // High-volume gameplay events share one rate, so a sampled device keeps its whole game funnel.
  draft_started: 0.25,
  draft_completed: 0.25,
  match_played: 0.25,
  season_completed: 0.25,
  share_link_created: 0.25,
  signing_window_completed: 0.25,
  // $pageleave shares the $pageview rate (and so the device's bucket): at 1 it would skew bounce
  // rate and time on page, since the static pages capture pageviews and so send $pageleave too.
  $pageview: 0.25,
  $pageleave: 0.25,
  $screen: 0.25,
})

export type SamplingTable = Readonly<Record<string, number>>

const validRate = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

// The override is parsed once per value: an invalid one is logged once per isolate, not per request.
let cachedRaw: string | undefined
let cachedTable: SamplingTable = DEFAULT_EVENT_SAMPLING

export function samplingTable(raw: string | undefined): SamplingTable {
  const text = raw?.trim() || undefined
  if (text === cachedRaw) return cachedTable
  cachedRaw = text
  cachedTable = parseSamplingOverride(text)
  return cachedTable
}

function parseSamplingOverride(text: string | undefined): SamplingTable {
  if (!text) return DEFAULT_EVENT_SAMPLING
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    console.warn('[ingest] POSTHOG_EVENT_SAMPLING is not valid JSON; using the default sampling table')
    return DEFAULT_EVENT_SAMPLING
  }
  if (!isRecord(parsed)) {
    console.warn('[ingest] POSTHOG_EVENT_SAMPLING is not a JSON object; using the default sampling table')
    return DEFAULT_EVENT_SAMPLING
  }
  for (const [name, rate] of Object.entries(parsed)) {
    if (!validRate(rate)) {
      console.warn(`[ingest] POSTHOG_EVENT_SAMPLING rate for ${JSON.stringify(name.slice(0, 64))} is not a number in [0, 1]; using the default sampling table`)
      return DEFAULT_EVENT_SAMPLING
    }
  }
  return Object.freeze({ ...DEFAULT_EVENT_SAMPLING, ...(parsed as Record<string, number>) })
}

export function resetSamplingCacheForTests(): void {
  cachedRaw = undefined
  cachedTable = DEFAULT_EVENT_SAMPLING
}

export function eventRate(table: SamplingTable, event: unknown): number {
  if (typeof event !== 'string' || !Object.hasOwn(table, event)) return 1
  return table[event]
}

// FNV-1a (32 bit) over the UTF-16 code units: stable, synchronous and the same on every isolate.
// Not a security boundary: a client that wants to be sampled out can simply not send.
export function sampleBucket(id: string): number {
  let hash = 0x811c9dc5
  for (let i = 0; i < id.length; i++) {
    hash ^= id.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0) / 0x1_0000_0000
}

function deviceKey(event: Record<string, unknown>, properties: Record<string, unknown>): string | null {
  for (const candidate of [properties.$device_id, properties.distinct_id, event.distinct_id]) {
    if (typeof candidate === 'string' && candidate.length > 0) return candidate
    if (typeof candidate === 'number' && Number.isFinite(candidate)) return String(candidate)
  }
  return null
}

// Returns the event to forward (with the sampling properties when its rate is below 1) or null to
// drop it. Anything unexpected is kept as it came.
export function sampleEvent(event: unknown, table: SamplingTable): unknown {
  if (!isRecord(event)) return event
  const rate = eventRate(table, event.event)
  if (rate >= 1) return event
  // Rate 0 is a switch-off: no device keeps the event, with or without an id.
  if (rate <= 0) return null
  const properties = isRecord(event.properties) ? event.properties : {}
  const key = deviceKey(event, properties)
  if (key === null) return event
  if (sampleBucket(key) >= rate) return null
  const clientRate = validRate(properties.sample_rate) && properties.sample_rate > 0 ? properties.sample_rate : 1
  return { ...event, properties: { ...properties, sample_rate: clientRate * rate, proxy_sample_rate: rate } }
}

// Applies sampleEvent to every shape tokenProblem accepts: an array of events, a `{ batch }` body
// or a single event. Returns the payload to forward, or null when no event is left. Inside an
// array or a batch, a null element is filtered out with the dropped events and any other
// non-object element is forwarded unchanged; tokenProblem rejects such a batch before sampling.
export function samplePayload(payload: unknown, table: SamplingTable): unknown {
  const keep = (events: unknown[]) => events.map((event) => sampleEvent(event, table)).filter((event) => event !== null)
  if (Array.isArray(payload)) {
    const kept = keep(payload)
    return kept.length ? kept : null
  }
  if (isRecord(payload) && Array.isArray(payload.batch)) {
    const kept = keep(payload.batch)
    return kept.length ? { ...payload, batch: kept } : null
  }
  return sampleEvent(payload, table)
}
