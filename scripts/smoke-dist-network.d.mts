// Types of scripts/smoke-dist-network.mjs for tests/smoke-dist-network.test.ts.
export type RequestClass = 'critical' | 'first-party' | 'backend' | 'optional' | 'unknown'
export type RequestState = 'ok' | 'failed' | 'aborted' | 'pending'

export interface ReleaseAsset {
  path: string
  role: string
  as?: string
}

export interface ReleaseGraph {
  entry: string | null
  entries: string[]
  assets: ReleaseAsset[]
  fingerprint: string
  canonical: string | null
}

export interface CacheSignals {
  disk: boolean
  memory: boolean
  serviceWorker: boolean
  prefetch: boolean
  headers: Record<string, string>
}

export interface LoadFailure {
  errorText: string
  canceled: boolean
  blockedReason?: string
  corsError?: string
}

export interface Redirect {
  url: string | null
  status: number | null
  location: string | null
  cache: Record<string, string>
}

export interface Initiator {
  type: string
  url: string | null
  /** Origins of the scripts on the call stack when the request was made, innermost first. */
  stack?: string[]
}

export interface NetworkRecord {
  requestId: string
  seq: number
  loaderId: string | null
  url: string | null
  requestedUrl: string | null
  method: string | null
  type: string | null
  mainDocument: boolean
  initiator: Initiator | null
  redirects: Redirect[]
  status: number | null
  mime: string | null
  cache: CacheSignals
  finished: boolean
  failed: LoadFailure | null
  logs: string[]
  via?: string
}

export interface RequestDescription {
  class: RequestClass
  role?: string
  /** The optional host whose script asked for a request of another third-party host. */
  optionalInitiator?: string
  /** The flags epoch (GET /v1/client-flags) blocked by CORS on a loopback release origin: a warning, since the flags fail open. */
  localCorsEpoch?: boolean
  /** The collector of the CSP report a Google frame had the browser send (csp.withgoogle.com). */
  browserReport?: string
  state: RequestState
  url: string | null
  requestedUrl?: string
  method: string | null
  type: string | null
  status: number | null
  mime: string | null
  initiator: Initiator | null
  redirects?: Redirect[]
  failed?: LoadFailure
  cache: CacheSignals
  logs?: string[]
  via?: string
  requestId: string
}

export interface Finding {
  class: RequestClass
  kind: string
  message: string
  request: RequestDescription
  source?: string | null
  subject?: string | null
  count?: number
}

export interface ClassCounts {
  total: number
  ok: number
  failed: number
  aborted: number
  pending: number
}

export interface Verdict {
  ok: boolean
  failures: Finding[]
  warnings: Finding[]
  counts: Partial<Record<RequestClass, ClassCounts>>
  origin: string | null
  documentLoads: number
  release: { entry: string | null; fingerprint: string; declared: number; canonical: string | null } | null
  expected: { entry: string | null; fingerprint: string; declared: number } | null
  identity: { same: boolean; missing: string[]; unexpected: string[] } | null
  /** The backend origins of the release, as read from its scripts (the origin of the release left out). */
  backend: string[]
  requests: RequestDescription[]
}

export interface LogEntry {
  text: string
  url?: string | null
  source?: string | null
  networkRequestId?: string | null
}

export interface JudgeInput {
  targetUrl: string
  records: NetworkRecord[]
  logs?: LogEntry[]
  exceptions?: { text: string; url?: string | null }[]
  served?: ReleaseGraph | null
  expected?: ReleaseGraph | null
  mounted?: { ok: boolean; reason?: string; text?: string }
  directChecks?: NetworkRecord[]
  optionalHosts?: Set<string>
  /** Origins read by backendOriginsFromScripts. Absent or null is a failure: the backend is never assumed. */
  backendOrigins?: string[] | null
  /** The VITE_SUPABASE_URL the release was built with, when the caller knows it: its origin must be among backendOrigins. */
  expectedBackend?: string | null
  /** Paths of the scripts of the release whose text could not be read. */
  unreadScripts?: string[]
}

export interface NetworkLedger {
  handle(method: string | undefined, params: Record<string, unknown> | undefined): void
  records(): NetworkRecord[]
  get(requestId: string): NetworkRecord | null
  lastActivity(): number
}

export const OPTIONAL_THIRD_PARTY_HOSTS: Set<string>
export function sanitizeUrl(value: unknown): string | null
export function sanitizeText(value: unknown): string
export function backendOriginsFromScripts(sources: Iterable<string | null | undefined> | null | undefined): string[]
export function releaseScriptsToRead(input: { records: NetworkRecord[]; targetUrl: string }): { requestId: string; path: string; url: string }[]
export function releaseGraphFromHtml(html: string, documentUrl?: string): ReleaseGraph
export function compareReleaseGraphs(served: ReleaseGraph, expected: ReleaseGraph): { same: boolean; missing: string[]; unexpected: string[] }
export function createNetworkLedger(options?: { mainFrameId?: string | null }): NetworkLedger
export function classifyUrl(
  sanitizedUrl: string | null,
  context: { origin: string | null; graph?: ReleaseGraph | null; optionalHosts?: Set<string>; backendOrigins?: Set<string> | null; type?: string | null; mainDocument?: boolean },
): { class: RequestClass; role: string | null }
export function releaseOrigin(records: NetworkRecord[], targetUrl: string): string | null
export function criticalAssetsToVerify(input: { records: NetworkRecord[]; graph: ReleaseGraph | null; targetUrl: string; optionalHosts?: Set<string> }): { path: string; url: string }[]
export function directCheckRecord(input: { url: string; status?: number | null; contentType?: string | null; headers?: Record<string, string>; error?: string | null }): NetworkRecord
export function judgeSmoke(input: JudgeInput): Verdict
export function formatFinding(finding: Finding): string
export function formatCounts(counts: Partial<Record<RequestClass, ClassCounts>>): string
