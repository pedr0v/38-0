// The network side of the Pages smoke (scripts/smoke-dist.mjs): one record per request of the
// browser, the release graph the HTML declares, and the verdict.
//
// WHY THIS EXISTS (rollout of #333, 30/11/2026): the smoke after a deploy failed with "HTTP 404 of a
// script" and "net::ERR_ABORTED" and could not say which URL, whether both lines were one request,
// or whether the request was ours. `Network.loadingFailed` carries no URL, so the old third-party
// filter read an empty string, and the release was rolled back on a failure nobody could name.
//
// Every request is one of five classes, and the class decides what its failure does:
//   critical     the document and the assets of the release on its origin: the entry, the
//                modulepreloads, the stylesheets and the preloads the HTML declares, and every
//                script, stylesheet or font the page loads from the origin. Any failure fails.
//   first-party  anything else on the origin of the release. A failure fails.
//   backend      an origin the scripts of the release hold as a base URL, by exact origin: the
//                Supabase project the build was given (VITE_SUPABASE_URL). A failure fails.
//   optional     a host of OPTIONAL_THIRD_PARTY_HOSTS, by exact hostname, and a request to another
//                third-party host that a script of one of those hosts made (the ad code pulls
//                fonts and beacons from hosts nobody can list). A failure is a warning, and only
//                when the Home mounted and the whole critical graph is intact.
//   unknown      every other origin. A failure fails: a failure nobody classified is never green.
//
// Who asked for a request can turn `unknown` into `optional` and nothing else: a request to the
// origin of the release or to its backend is never excused by its initiator. The call stack Chrome
// reports is the synchronous one, so a script that wraps fetch and makes the real call later is
// alone on the stack of a call the release made; the backend is told by its origin for that reason.
//
// No DOM and no file system here, so tests/smoke-dist-network.test.ts runs it on plain events.
import { createHash } from 'node:crypto'

/**
 * Ad and measurement hosts whose failure does not take the game down. Exact hostnames, never a
 * suffix or a substring ("google" also matched every lookalike host). Each one is in the CSP of
 * functions/_middleware.ts; a host outside this list that fails is reported with its name, and
 * adding it here is a reviewed one-line change. The CSP report Google's frames send to
 * csp.withgoogle.com is the one exception, by request and not by host (GOOGLE_CSP_REPORT_HOST).
 */
export const OPTIONAL_THIRD_PARTY_HOSTS = new Set([
  // Cloudflare Web Analytics: the beacon the edge injects into the HTML and its RUM endpoint.
  'static.cloudflareinsights.com',
  'cloudflareinsights.com',
  // AdSense, its consent messages and Google's invalid-traffic beacons.
  'pagead2.googlesyndication.com',
  'tpc.googlesyndication.com',
  'googleads.g.doubleclick.net',
  'td.doubleclick.net',
  'stats.g.doubleclick.net',
  'fundingchoicesmessages.google.com',
  'ep1.adtrafficquality.google',
  'ep2.adtrafficquality.google',
  'www.googleadservices.com',
  'csi.gstatic.com',
  'www.google.com',
  'google.com',
  // Google Ads conversion transport (including the observed regional redirect).
  'ad.doubleclick.net',
  'www.google.com.br',
  // Funding Choices styles and their CSS-initiated font downloads.
  'fonts.googleapis.com',
  'fonts.gstatic.com',
  // GA4.
  'www.googletagmanager.com',
  'www.google-analytics.com',
  'region1.google-analytics.com',
])

/**
 * One request to a host outside the list is optional by itself: the report of a CSP violation that
 * the browser sends for a frame of Google's (an ad or the consent message) to Google's collector,
 * POST https://csp.withgoogle.com/csp/<policy>/<id>. The policy is Google's own, carried by the
 * frame's response with its report-uri; the game sends no CSP report, and the browser posts it
 * whatever our CSP says, so the host is not in functions/_middleware.ts and must not be added there.
 * The collector answers without a MIME type and Chrome drops the answer (net::ERR_BLOCKED_BY_ORB),
 * which stopped two healthy rollouts (December 2026). Only that report is excused: the exact
 * hostname, POST, a path under /csp/, a request the browser made itself (type Other or
 * CSPViolationReport, no script initiator). A script, a stylesheet, a GET or a fetch to the host, and
 * any lookalike of it, stay unknown.
 */
const GOOGLE_CSP_REPORT_HOST = 'csp.withgoogle.com'
const GOOGLE_CSP_REPORT_PATH = '/csp/'
const BROWSER_REPORT_TYPES = new Set(['Other', 'CSPViolationReport'])

/** Paths the Cloudflare edge serves on every zone: on the origin, but not a file of the release. */
const EDGE_INJECTED_PREFIX = '/cdn-cgi/'
const RELEASE_ASSET_PREFIXES = ['/assets/', '/fonts/']
const SCRIPT_MIME = new Set(['application/javascript', 'text/javascript', 'application/x-javascript', 'application/ecmascript', 'text/ecmascript'])
const SCRIPT_ROLES = new Set(['entry', 'modulepreload', 'script'])
const ROLE_RANK = ['entry', 'modulepreload', 'stylesheet', 'preload', 'script']
// What a response says about the cache it came from. Nothing else of the headers is kept.
const CACHE_HEADERS = ['cache-control', 'age', 'cf-cache-status', 'etag', 'cf-ray']
const TEXT_LIMIT = 600
// A string literal that is a URL with a scheme and a host, in any of the three quotes of JS.
const URL_LITERAL = /(["'`])((?:https?|wss?):\/\/[^"'`\s\\$]+)\1/g
// Code-unit order, not localeCompare: what feeds a report or a fingerprint is the same on every machine.
const byCodeUnit = (a, b) => (a < b ? -1 : a > b ? 1 : 0)

function parseUrl(value) {
  try {
    return new URL(value)
  } catch {
    return null
  }
}

/**
 * Origin and path of a URL, and nothing else: the query, the fragment and the credentials are
 * where tokens and personal data travel, and a smoke report is pasted into PRs and cards.
 */
export function sanitizeUrl(value) {
  if (typeof value !== 'string' || !value) return null
  const url = parseUrl(value)
  if (!url) return '<unparseable url>'
  if (url.protocol === 'data:') return `data:${value.slice(5).split(/[;,]/)[0]}`
  if (url.protocol === 'blob:') return `blob:${parseUrl(url.pathname)?.origin ?? ''}`
  if (/^(?:https?|wss?):$/.test(url.protocol)) return `${url.protocol}//${url.host}${url.pathname}`
  return url.protocol
}

/** A browser message with every URL in it cut to origin and path. */
export function sanitizeText(value) {
  if (typeof value !== 'string') return ''
  const text = value.replace(/\b(?:https?|wss?):\/\/[^\s'"<>)]+/g, (match) => sanitizeUrl(match) ?? match)
  return text.length > TEXT_LIMIT ? `${text.slice(0, TEXT_LIMIT)}…` : text
}

/** The origin of a URL with a WebSocket scheme read as its HTTP one: one host, one backend. */
function httpOrigin(url) {
  const protocol = url.protocol === 'wss:' ? 'https:' : url.protocol === 'ws:' ? 'http:' : url.protocol
  return `${protocol}//${url.host}`
}

/**
 * The backend origins of a release, read from the text of its scripts: every string literal that
 * is an origin and nothing else (no path, no query, no credentials). That is how the build writes
 * VITE_SUPABASE_URL into the bundle, so the smoke of a URL knows the backend of the release it was
 * served and needs no environment. A literal with a path (a link, a tag URL) is not a base URL.
 * Reading more than the Supabase project (another base URL the release holds) only adds an origin
 * whose failure is never excused.
 */
export function backendOriginsFromScripts(sources) {
  const origins = new Set()
  for (const source of sources ?? []) {
    for (const match of String(source ?? '').matchAll(URL_LITERAL)) {
      const url = parseUrl(match[2])
      if (!url || url.pathname !== '/' || url.search || url.hash || url.username || url.password) continue
      origins.add(httpOrigin(url))
    }
  }
  return [...origins].sort(byCodeUnit)
}

function mimeOf(value) {
  return typeof value === 'string' ? value.split(';')[0].trim().toLowerCase() : ''
}

function tagAttributes(source) {
  const attributes = {}
  for (const match of source.matchAll(/([^\s=/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) {
    attributes[match[1].toLowerCase()] = match[2] ?? match[3] ?? match[4] ?? ''
  }
  return attributes
}

/**
 * The release graph an HTML document declares: the module entry, the modulepreloads, the
 * stylesheets and the preloads on its own origin. This is the identity of a release. The <head>
 * the edge rewrites per host (canonical, og:url, hreflang, title: functions/_document-head.ts) and
 * what Cloudflare injects (the analytics beacon, /cdn-cgi/) are not part of it, so the same release
 * on two hosts has one fingerprint and two releases on one host have two.
 */
export function releaseGraphFromHtml(html, documentUrl = 'https://release.invalid/') {
  const base = parseUrl(documentUrl) ?? new URL('https://release.invalid/')
  // Comments and inline script bodies can hold markup as text (the boot scripts of index.html do).
  const markup = String(html ?? '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/(<script\b[^>]*>)[\s\S]*?<\/script\s*>/gi, '$1')
  const byPath = new Map()
  const declare = (reference, role, as) => {
    const url = reference ? parseUrl(new URL(reference, base).href) : null
    if (!url || url.origin !== base.origin || url.pathname.startsWith(EDGE_INJECTED_PREFIX)) return
    const known = byPath.get(url.pathname)
    if (known && ROLE_RANK.indexOf(known.role) <= ROLE_RANK.indexOf(role)) return
    byPath.set(url.pathname, { path: url.pathname, role, ...(as ? { as } : {}) })
  }
  let canonical = null
  for (const match of markup.matchAll(/<(script|link)\b([^>]*)>/gi)) {
    const attributes = tagAttributes(match[2])
    if (match[1].toLowerCase() === 'script') {
      if (attributes.src) declare(attributes.src, attributes.type === 'module' ? 'entry' : 'script')
      continue
    }
    const rel = (attributes.rel ?? '').toLowerCase().split(/\s+/)
    if (rel.includes('canonical')) canonical = sanitizeUrl(attributes.href)
    if (rel.includes('modulepreload')) declare(attributes.href, 'modulepreload')
    else if (rel.includes('stylesheet')) declare(attributes.href, 'stylesheet')
    else if (rel.includes('preload')) declare(attributes.href, 'preload', attributes.as)
  }
  const assets = [...byPath.values()].sort((a, b) => byCodeUnit(a.path, b.path))
  const entries = assets.filter((asset) => asset.role === 'entry').map((asset) => asset.path)
  const fingerprint = createHash('sha256').update(assets.map((asset) => `${asset.role} ${asset.path}`).join('\n')).digest('hex').slice(0, 16)
  return { entry: entries[0] ?? null, entries, assets, fingerprint, canonical }
}

/** Declared assets that only one side has. Two graphs are one release when both lists are empty. */
export function compareReleaseGraphs(served, expected) {
  const key = (asset) => `${asset.role} ${asset.path}`
  const servedKeys = new Set(served.assets.map(key))
  const expectedKeys = new Set(expected.assets.map(key))
  const missing = expected.assets.filter((asset) => !servedKeys.has(key(asset))).map(key)
  const unexpected = served.assets.filter((asset) => !expectedKeys.has(key(asset))).map(key)
  return { same: !missing.length && !unexpected.length, missing, unexpected }
}

function initiatorOf(initiator) {
  if (!initiator) return null
  let url = initiator.url
  for (let stack = initiator.stack; !url && stack; stack = stack.parent) {
    url = stack.callFrames?.find((frame) => frame.url)?.url
  }
  // The origin of every script on the call stack when the request was made, innermost first: who
  // asked is all of them, not only the innermost (a wrapper of fetch is on top of its caller).
  const stack = []
  for (const frame of initiator.stack?.callFrames ?? []) {
    if (!frame.url) continue
    const parsed = parseUrl(frame.url)
    const origin = parsed && /^https?:$/.test(parsed.protocol) ? parsed.origin : sanitizeUrl(frame.url)
    if (!stack.includes(origin)) stack.push(origin)
  }
  return { type: initiator.type ?? 'other', url: sanitizeUrl(url), ...(stack.length ? { stack } : {}) }
}

function cacheHeaders(headers) {
  const kept = {}
  for (const [name, value] of Object.entries(headers ?? {})) {
    if (CACHE_HEADERS.includes(name.toLowerCase())) kept[name.toLowerCase()] = String(value)
  }
  return kept
}

/**
 * Correlates the Network events of one page by requestId. A redirect reuses the requestId: each
 * hop is kept in `redirects` and the record follows the request to its last URL. An event for a
 * requestId that was never announced still gets a record, with no URL, so it cannot vanish.
 *
 * `mainFrameId` is the frame the smoke navigates: every document it loads is a main document, and
 * the last one is the page that was judged (the app reloads itself once when a chunk fails to
 * load). Without it the first document is the only main one.
 */
export function createNetworkLedger({ mainFrameId = null } = {}) {
  const records = new Map()
  let sequence = 0
  let lastActivity = 0

  function recordFor(requestId) {
    let record = records.get(requestId)
    if (!record) {
      record = {
        requestId,
        seq: ++sequence,
        loaderId: null,
        url: null,
        requestedUrl: null,
        method: null,
        type: null,
        mainDocument: false,
        initiator: null,
        redirects: [],
        status: null,
        mime: null,
        cache: { disk: false, memory: false, serviceWorker: false, prefetch: false, headers: {} },
        finished: false,
        failed: null,
        logs: [],
      }
      records.set(requestId, record)
    }
    return record
  }

  function readResponse(record, response) {
    record.status = response.status ?? null
    record.mime = mimeOf(response.mimeType) || mimeOf(response.headers?.['content-type'] ?? response.headers?.['Content-Type'])
    record.cache.disk ||= response.fromDiskCache === true
    record.cache.serviceWorker ||= response.fromServiceWorker === true
    record.cache.prefetch ||= response.fromPrefetchCache === true
    record.cache.headers = cacheHeaders(response.headers)
  }

  function handle(method, params) {
    if (!method?.startsWith('Network.') || !params?.requestId) return
    lastActivity = Date.now()
    const known = records.has(params.requestId)
    const record = recordFor(params.requestId)
    if (method === 'Network.requestWillBeSent') {
      if (params.redirectResponse) {
        const location = params.redirectResponse.headers?.location ?? params.redirectResponse.headers?.Location
        record.redirects.push({
          url: record.url ?? sanitizeUrl(params.redirectResponse.url),
          status: params.redirectResponse.status ?? null,
          location: sanitizeUrl(location ? parseUrl(new URL(location, params.redirectResponse.url).href)?.href : params.request?.url),
          cache: cacheHeaders(params.redirectResponse.headers),
        })
      }
      record.url = sanitizeUrl(params.request?.url)
      record.loaderId ??= params.loaderId ?? null
      record.requestedUrl ??= record.url
      record.method = params.request?.method ?? record.method
      record.initiator ??= initiatorOf(params.initiator)
      record.type = params.initiator?.type === 'preflight' ? 'Preflight' : params.type ?? record.type
      if (!known && record.type === 'Document') {
        record.mainDocument = mainFrameId ? params.frameId === mainFrameId : ![...records.values()].some((other) => other.mainDocument)
      }
    } else if (method === 'Network.responseReceived') {
      record.type ??= params.type ?? null
      record.url ??= sanitizeUrl(params.response?.url)
      record.requestedUrl ??= record.url
      readResponse(record, params.response ?? {})
    } else if (method === 'Network.requestServedFromCache') {
      record.cache.memory = true
    } else if (method === 'Network.loadingFinished') {
      record.finished = true
    } else if (method === 'Network.loadingFailed') {
      record.type ??= params.type ?? null
      record.failed = {
        errorText: params.errorText ?? 'failed',
        canceled: params.canceled === true,
        ...(params.blockedReason ? { blockedReason: params.blockedReason } : {}),
        ...(params.corsErrorStatus?.corsError ? { corsError: params.corsErrorStatus.corsError } : {}),
      }
    }
  }

  return {
    handle,
    records: () => [...records.values()].sort((a, b) => a.seq - b.seq),
    get: (requestId) => records.get(requestId) ?? null,
    lastActivity: () => lastActivity,
  }
}

function hasAssetPath(path) {
  return RELEASE_ASSET_PREFIXES.some((prefix) => path.startsWith(prefix))
}

/** The class of a URL and, for a critical one, its role in the release graph. */
export function classifyUrl(sanitizedUrl, { origin, graph, optionalHosts = OPTIONAL_THIRD_PARTY_HOSTS, backendOrigins = null, type = null, mainDocument = false }) {
  const url = sanitizedUrl ? parseUrl(sanitizedUrl) : null
  if (!url || !/^(?:https?|wss?):$/.test(url.protocol)) return { class: 'unknown', role: null }
  if (url.origin === origin) {
    if (mainDocument) return { class: 'critical', role: 'document' }
    if (url.pathname.startsWith(EDGE_INJECTED_PREFIX)) return { class: 'first-party', role: null }
    const declared = graph?.assets.find((asset) => asset.path === url.pathname)
    if (declared) return { class: 'critical', role: declared.role }
    if (type === 'Script') return { class: 'critical', role: 'script' }
    if (type === 'Stylesheet') return { class: 'critical', role: 'stylesheet' }
    if (type === 'Font') return { class: 'critical', role: 'font' }
    if (hasAssetPath(url.pathname)) return { class: 'critical', role: 'asset' }
    return { class: 'first-party', role: null }
  }
  // Before the optional hosts: no list can make the backend of the release optional.
  if (backendOrigins?.has(httpOrigin(url))) return { class: 'backend', role: null }
  if (optionalHosts.has(url.hostname)) return { class: 'optional', role: null }
  return { class: 'unknown', role: null }
}

/**
 * The loads of the documents the page left behind when it reloaded itself. A request of one of them
 * that was canceled with no answer was cut by the navigation, not by a fault of its own.
 */
function supersededLoaders(records) {
  const loaders = records.filter((record) => record.mainDocument).map((record) => record.loaderId ?? record.requestId)
  return new Set(loaders.slice(0, -1))
}

/**
 * The optional host whose script made this request, or null. The initiator must be a script (not a
 * document or a stylesheet) of a host of the list, by exact hostname, and so must every other
 * script on the call stack: with a script of the release, or of any other host, anywhere on it, the
 * request is not the ad code's alone (an optional script that wraps fetch sits on top of every
 * call the release makes to its backend).
 */
function optionalInitiatorHost(record, optionalHosts) {
  const initiator = record.initiator
  if (initiator?.type !== 'script') return null
  const optionalHostOf = (value) => {
    const url = parseUrl(value)
    return url && /^https?:$/.test(url.protocol) && optionalHosts.has(url.hostname) ? url.hostname : null
  }
  const host = optionalHostOf(initiator.url)
  return host && (initiator.stack ?? []).every(optionalHostOf) ? host : null
}

// The epoch of the remote flags (src/remoteFlags.ts REMOTE_FLAGS_EPOCH_PATH). The remote flags fail
// open: with no answer the page stays on its normal refresh.
const FLAGS_EPOCH_PATH = '/v1/client-flags'
const LOCAL_SMOKE_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]'])

/**
 * The one backend request a local smoke may lose: the plain GET of the flags epoch, blocked by CORS
 * (production, 18/12/2026: the mp-api echoes only its site origins, and the smoke serves the dist
 * from http://127.0.0.1). Only on a loopback origin, only that path, only a CORS block: a status
 * Chrome reports on it, or a network error on it, and every other backend request, still fail. On a
 * loopback origin Chrome hides the status of a CORS-blocked answer, so a 5xx there is excused too; the
 * flags fail open and smoke:prod judges the epoch strictly on the real origin.
 */
function isLocalEpochCorsBlock(record, requested, origin) {
  const url = requested ? parseUrl(requested) : null
  const release = origin ? parseUrl(origin) : null
  return Boolean(
    url
    && release
    && LOCAL_SMOKE_HOSTS.has(release.hostname)
    && url.pathname === FLAGS_EPOCH_PATH
    && record.method === 'GET'
    && record.failed?.corsError
    && !httpError(record.status),
  )
}

/** The CSP report a Google frame has the browser send to Google (see GOOGLE_CSP_REPORT_HOST). */
function isGoogleCspReport(record, url) {
  return /^https?:$/.test(url.protocol)
    && url.hostname === GOOGLE_CSP_REPORT_HOST
    && url.pathname.startsWith(GOOGLE_CSP_REPORT_PATH)
    && record.method === 'POST'
    && BROWSER_REPORT_TYPES.has(record.type)
    && (!record.initiator || record.initiator.type === 'other')
}

/**
 * The class of a request. It comes from the URL that was asked for: a redirect cannot move a
 * request out of it. Who asked matters in one case only (production, 30/11/2026: the ad code
 * inserted a font stylesheet of a host the CSP does not allow, and a healthy release failed its
 * smoke): a request to a third-party host outside the list is optional when a script of an optional
 * host made it. A request to the origin of the release or to its backend is never judged by its
 * initiator (their class is already settled by the URL), and a third-party request anything else
 * made stays unknown.
 */
function classifyRecord(record, context) {
  const requested = record.requestedUrl ?? record.url
  const byUrl = classifyUrl(requested, { ...context, type: record.type, mainDocument: record.mainDocument })
  if (byUrl.class === 'backend' && isLocalEpochCorsBlock(record, requested, context.origin)) return { class: 'optional', role: null, localCorsEpoch: true }
  if (byUrl.class !== 'unknown') return byUrl
  // Unknown is also a request with no URL or with one that is not of the network: those have no host.
  const url = requested ? parseUrl(requested) : null
  if (!url || !/^(?:https?|wss?):$/.test(url.protocol)) return byUrl
  if (isGoogleCspReport(record, url)) return { class: 'optional', role: null, browserReport: GOOGLE_CSP_REPORT_HOST }
  const optionalInitiator = optionalInitiatorHost(record, context.optionalHosts ?? OPTIONAL_THIRD_PARTY_HOSTS)
  return optionalInitiator ? { class: 'optional', role: null, optionalInitiator } : byUrl
}

function httpError(status) {
  return typeof status === 'number' && (status >= 400 || status < 200)
}

function mimeProblem(role, mime) {
  if (role === 'document') return mime === 'text/html' ? null : `the document answered ${mime || 'no MIME type'}, not text/html`
  // The signature of the cache poisoning of 29/06 and 09/07: the SPA shell under an asset URL.
  if (mime === 'text/html') return 'HTML under an asset URL (the SPA fallback answered, or a cache kept it)'
  if (SCRIPT_ROLES.has(role) && !SCRIPT_MIME.has(mime)) return `a script answered ${mime || 'no MIME type'}`
  if (role === 'stylesheet' && mime !== 'text/css') return `a stylesheet answered ${mime || 'no MIME type'}`
  return null
}

/**
 * What happened to one request. `aborted` is a request the page itself canceled before any answer
 * (a fetch dropped on unmount): never a failure outside the critical graph, and never accepted for
 * a script or a stylesheet, where Chrome reports a 404 as a canceled load. A request of a document
 * the page navigated away from is the exception: the navigation cancels whatever was still open.
 */
function evaluateRecord(record, classification, superseded = new Set()) {
  const problems = []
  const critical = classification.class === 'critical'
  if (record.failed) {
    const canceledUnanswered = record.failed.canceled && !httpError(record.status)
    if (canceledUnanswered && superseded.has(record.loaderId)) return { state: 'aborted', problems }
    const pageCanceled = canceledUnanswered && !['Script', 'Stylesheet'].includes(record.type)
    if (pageCanceled && !critical) return { state: 'aborted', problems }
    const blocked = [record.failed.blockedReason && `blocked: ${record.failed.blockedReason}`, record.failed.corsError && `CORS: ${record.failed.corsError}`].filter(Boolean)
    // A request the CSP blocks fails with an empty error text.
    problems.push([record.failed.errorText || 'load failed', ...blocked].join(', '))
  }
  if (httpError(record.status)) problems.push(`HTTP ${record.status}`)
  if (critical && record.status !== null && !httpError(record.status)) {
    const wrongMime = mimeProblem(classification.role, record.mime)
    if (wrongMime) problems.push(wrongMime)
    const finalUrl = parseUrl(record.url)
    const requested = parseUrl(record.requestedUrl)
    if (finalUrl && requested && finalUrl.origin !== requested.origin) problems.push(`redirected off the release origin to ${finalUrl.origin}`)
  }
  if (problems.length) return { state: 'failed', problems }
  if (record.status === null || (critical && !record.finished)) return { state: 'pending', problems }
  return { state: 'ok', problems }
}

function describeRecord(record, classification) {
  return {
    class: classification.class,
    ...(classification.role ? { role: classification.role } : {}),
    ...(classification.optionalInitiator ? { optionalInitiator: classification.optionalInitiator } : {}),
    ...(classification.localCorsEpoch ? { localCorsEpoch: true } : {}),
    ...(classification.browserReport ? { browserReport: classification.browserReport } : {}),
    url: record.url,
    ...(record.requestedUrl && record.requestedUrl !== record.url ? { requestedUrl: record.requestedUrl } : {}),
    method: record.method,
    type: record.type,
    status: record.status,
    mime: record.mime,
    initiator: record.initiator,
    ...(record.redirects.length ? { redirects: record.redirects } : {}),
    ...(record.failed ? { failed: record.failed } : {}),
    cache: record.cache,
    ...(record.logs.length ? { logs: record.logs } : {}),
    ...(record.via ? { via: record.via } : {}),
    requestId: record.requestId,
  }
}

function subjectOfLog(entry) {
  const inText = typeof entry.text === 'string' ? entry.text.match(/\b(?:https?|wss?):\/\/[^\s'"<>)]+/)?.[0] : null
  return sanitizeUrl(inText) ?? sanitizeUrl(entry.url)
}

/** The origin every class is measured against: where the navigation ended, redirects included. */
export function releaseOrigin(records, targetUrl) {
  const main = records.findLast((record) => record.mainDocument)
  return (parseUrl(main?.url) ?? parseUrl(targetUrl))?.origin ?? null
}

function pathOnOrigin(record, origin) {
  const url = parseUrl(record.requestedUrl ?? record.url)
  return url?.origin === origin ? url.pathname : null
}

/** Every path of the critical graph: what the HTML declares and what the page loaded on top. */
function criticalPaths(judged, graph, origin) {
  const paths = new Map((graph?.assets ?? []).map((asset) => [asset.path, asset.role]))
  for (const item of judged) {
    const path = pathOnOrigin(item.record, origin)
    if (path && item.classification.class === 'critical' && !item.record.mainDocument && !paths.has(path)) paths.set(path, item.classification.role)
  }
  return paths
}

/**
 * The critical assets the browser did not finish loading by itself (a preload it skipped, a chunk
 * still open). The smoke fetches each one and hands the answers to judgeSmoke, so "the whole
 * critical graph is intact" is proved for every asset and never assumed.
 */
export function criticalAssetsToVerify({ records, graph, targetUrl, optionalHosts }) {
  const origin = releaseOrigin(records, targetUrl)
  if (!origin) return []
  const context = { origin, graph, optionalHosts }
  const superseded = supersededLoaders(records)
  const judged = records.map((record) => {
    const classification = classifyRecord(record, context)
    return { record, classification, evaluation: evaluateRecord(record, classification, superseded) }
  })
  return [...criticalPaths(judged, graph, origin).keys()]
    .filter((path) => !judged.some((item) => pathOnOrigin(item.record, origin) === path && ['ok', 'failed'].includes(item.evaluation.state)))
    .map((path) => ({ path, url: `${origin}${path}` }))
}

/**
 * The scripts of the release the browser loaded to the end: where the backend origin is read from.
 * What the edge serves under /cdn-cgi/ is on the origin and is not code of the release.
 */
export function releaseScriptsToRead({ records, targetUrl }) {
  const origin = releaseOrigin(records, targetUrl)
  // One read per path, of its last load: the browser keeps the bodies of the document it is on.
  const byPath = new Map()
  for (const record of records) {
    const url = parseUrl(record.url)
    if (!url || url.origin !== origin || url.pathname.startsWith(EDGE_INJECTED_PREFIX)) continue
    if (record.status !== 200 || !record.finished || record.failed || !SCRIPT_MIME.has(record.mime)) continue
    byPath.set(url.pathname, { requestId: record.requestId, path: url.pathname, url: record.url })
  }
  return [...byPath.values()]
}

/** A direct fetch of a declared asset, shaped as a record so it is judged by the same rules. */
export function directCheckRecord({ url, status = null, contentType = null, headers = {}, error = null }) {
  return {
    requestId: `direct:${sanitizeUrl(url)}`,
    seq: Number.MAX_SAFE_INTEGER,
    loaderId: null,
    url: sanitizeUrl(url),
    requestedUrl: sanitizeUrl(url),
    method: 'GET',
    type: null,
    mainDocument: false,
    initiator: { type: 'smoke', url: null },
    redirects: [],
    status,
    mime: mimeOf(contentType),
    cache: { disk: false, memory: false, serviceWorker: false, prefetch: false, headers: cacheHeaders(headers) },
    finished: !error,
    failed: error ? { errorText: sanitizeText(error), canceled: false } : null,
    logs: [],
    via: 'direct-fetch',
  }
}

/**
 * The verdict. `mounted` is what the page showed; `served` is the graph of the HTML the browser
 * received and `expected`, when given, the graph of the release that should be there.
 */
export function judgeSmoke({
  targetUrl,
  records,
  logs = [],
  exceptions = [],
  served = null,
  expected = null,
  mounted = { ok: false, reason: 'the mount was not checked' },
  directChecks = [],
  optionalHosts = OPTIONAL_THIRD_PARTY_HOSTS,
  backendOrigins = null,
  expectedBackend = null,
  unreadScripts = [],
}) {
  const origin = releaseOrigin(records, targetUrl)
  // The origin of the release is first-party already; what is left is the backend.
  const backend = backendOrigins && [...new Set(backendOrigins)].filter((value) => value !== origin).sort(byCodeUnit)
  const context = { origin, graph: served, optionalHosts, backendOrigins: new Set(backend ?? []) }
  const failures = []
  const optionalFindings = []
  const counts = {}
  const count = (klass, state) => {
    counts[klass] ??= { total: 0, ok: 0, failed: 0, aborted: 0, pending: 0 }
    counts[klass].total += 1
    counts[klass][state] += 1
  }
  const add = (klass, finding) => (klass === 'optional' ? optionalFindings : failures).push(Object.assign(finding, { class: klass }))

  // 1. Every request, by its class.
  const superseded = supersededLoaders(records)
  const judged = [...records, ...directChecks].map((record) => {
    const classification = classifyRecord(record, context)
    const evaluation = evaluateRecord(record, classification, superseded)
    return { record, classification, evaluation, description: { ...describeRecord(record, classification), state: evaluation.state } }
  })
  const byRequestId = new Map(judged.map((item) => [item.record.requestId, item]))

  // 2. Error logs: one that names its request joins that request, so a 404 and its console line are
  // one finding and not two failures nobody can tell apart.
  const looseLogs = []
  for (const entry of logs) {
    const owner = entry.networkRequestId ? byRequestId.get(entry.networkRequestId) : null
    if (owner) {
      owner.record.logs.push(sanitizeText(entry.text))
      owner.description.logs = owner.record.logs
      if (owner.evaluation.state === 'ok' || owner.evaluation.state === 'pending') {
        owner.evaluation = { state: 'failed', problems: [`error log: ${sanitizeText(entry.text)}`] }
        owner.description.state = 'failed'
      }
    } else {
      looseLogs.push(entry)
    }
  }

  // The same URL failing the same way twice (a preload and its import, a page that reloaded itself)
  // is one finding with a count.
  const requestFindings = new Map()
  for (const item of judged) {
    count(item.classification.class, item.evaluation.state)
    if (item.evaluation.state !== 'failed') continue
    const kind = item.evaluation.problems.some((problem) => problem.startsWith('HTML under an asset URL')) ? 'html-under-asset-url' : 'request'
    const message = item.evaluation.problems.join('; ')
    const key = JSON.stringify([item.classification.class, item.record.url, message])
    const known = item.record.url ? requestFindings.get(key) : null
    if (known) {
      known.count = (known.count ?? 1) + 1
      continue
    }
    const finding = { class: item.classification.class, kind, message, request: item.description }
    requestFindings.set(key, finding)
    add(item.classification.class, finding)
  }

  // 3. The release graph: every asset the HTML declares and every one the page loaded on top,
  // settled by the browser or by a direct fetch. A failed load is already a finding above.
  const graphProblems = []
  if (!served) graphProblems.push('the HTML of the document could not be read')
  else if (!served.entry) graphProblems.push('the HTML declares no module entry')
  for (const [path, role] of criticalPaths(judged, served, origin)) {
    const loads = judged.filter((item) => pathOnOrigin(item.record, origin) === path)
    if (!loads.some((item) => item.evaluation.state === 'ok' || item.evaluation.state === 'failed')) {
      graphProblems.push(`${role} ${path} was never loaded to the end or verified`)
    }
  }
  for (const message of graphProblems) add('critical', { kind: 'release-graph', message })

  // The backend of the release, read from its scripts. Without it a failure of the backend could
  // pass for one of a third party, so not knowing it is a failure and never a rule switched off.
  const backendProblems = []
  if (!backend) backendProblems.push('the backend origin of the release was not read from its scripts')
  else if (!backend.length) backendProblems.push('the scripts of the release hold no backend origin (no base URL such as the VITE_SUPABASE_URL of the build)')
  for (const path of unreadScripts) backendProblems.push(`the text of the script ${path} could not be read, so the backend origin of the release is not proved`)
  if (expectedBackend) {
    const url = parseUrl(expectedBackend)
    const wanted = url && /^https?:$/.test(url.protocol) ? httpOrigin(url) : null
    if (!wanted) backendProblems.push('the backend the release was built for (VITE_SUPABASE_URL) is not an http(s) URL')
    else if (backend && !backend.includes(wanted)) backendProblems.push(`the scripts of the release do not hold the backend it was built for, ${wanted} (found: ${backend.join(', ') || 'none'})`)
  }
  for (const message of backendProblems) add('critical', { kind: 'backend', message })

  // 4. Release identity. Only the declared graph is compared, never the bytes of the HTML: the edge
  // rewrites the <head> per host, and that is not another release.
  let identity = null
  if (served && expected) {
    identity = compareReleaseGraphs(served, expected)
    if (!identity.same) {
      add('critical', {
        kind: 'release-identity',
        message: `the HTML is not the expected release (entry ${served.entry ?? 'none'}, expected ${expected.entry ?? 'none'}; missing: ${identity.missing.join(', ') || 'none'}; not expected: ${identity.unexpected.join(', ') || 'none'})`,
      })
    }
  }

  // 5. Exceptions and the error logs that carry no requestId, by the URL they are about. A log about
  // a request that already failed joins it; the same line twice is one finding.
  const loose = new Map()
  const addLoose = (klass, finding) => {
    const key = JSON.stringify([klass, finding])
    const known = loose.get(key)
    if (known) known.count = (known.count ?? 1) + 1
    else loose.set(key, { class: klass, ...finding })
  }
  for (const exception of exceptions) {
    const source = sanitizeUrl(exception.url)
    const subject = subjectOfLog({ text: exception.text })
    // An exception belongs to the code that threw it; one about a release asset is critical, and
    // one about the backend is the backend's, whoever threw it.
    const sourceClass = source ? classifyUrl(source, context).class : 'unknown'
    const subjectClass = subject ? classifyUrl(subject, context).class : null
    const klass = subjectClass === 'critical' || subjectClass === 'backend' ? subjectClass : sourceClass
    addLoose(klass, { kind: 'exception', message: sanitizeText(exception.text), source, ...(subject ? { subject } : {}) })
  }
  for (const entry of looseLogs) {
    const subject = subjectOfLog(entry)
    const source = sanitizeUrl(entry.url)
    const text = sanitizeText(entry.text)
    const owner = subject ? judged.find((item) => item.evaluation.state === 'failed' && (item.record.url === subject || item.record.requestedUrl === subject)) : null
    if (owner) {
      if (!owner.record.logs.includes(text)) owner.record.logs.push(text)
      owner.description.logs = owner.record.logs
      continue
    }
    const subjectClass = subject ? classifyUrl(subject, context).class : 'unknown'
    const sourceClass = source ? classifyUrl(source, context).class : 'unknown'
    // A line about the backend is never optional, whichever script logged it.
    const klass = subjectClass !== 'backend' && (subjectClass === 'optional' || sourceClass === 'optional') ? 'optional' : subjectClass
    addLoose(klass, { kind: 'log', message: text, source, subject })
  }
  for (const finding of loose.values()) (finding.class === 'optional' ? optionalFindings : failures).push(finding)

  // 6. The mount.
  if (!mounted.ok) failures.unshift({ class: 'critical', kind: 'mount', message: mounted.reason ?? 'the Home did not mount' })

  // 7. An optional failure (of an optional host, or of what its script asked for) is a warning only
  // when everything of ours is proved healthy.
  const criticalIntact = !failures.some((finding) => finding.class === 'critical')
  const warnings = []
  if (mounted.ok && criticalIntact) {
    warnings.push(...optionalFindings)
  } else {
    const why = !mounted.ok ? 'the Home did not mount' : 'the critical graph is not intact'
    failures.push(...optionalFindings.map((finding) => {
      const who = finding.request?.localCorsEpoch ? 'flags epoch on a local origin' : finding.request?.optionalInitiator ? 'asked for by an optional script' : 'optional host'
      return { ...finding, message: `${finding.message} (${who}, not excused: ${why})` }
    }))
  }

  return {
    ok: failures.length === 0,
    failures,
    warnings,
    counts,
    origin,
    documentLoads: records.filter((record) => record.mainDocument).length,
    release: served ? { entry: served.entry, fingerprint: served.fingerprint, declared: served.assets.length, canonical: served.canonical } : null,
    expected: expected ? { entry: expected.entry, fingerprint: expected.fingerprint, declared: expected.assets.length } : null,
    identity,
    backend: backend ?? [],
    requests: judged.map((item) => item.description),
  }
}

/** One finding on one line, with what a person needs to open the right URL first. */
export function formatFinding(finding) {
  const request = finding.request
  if (!request) {
    const where = [finding.subject && `about ${finding.subject}`, finding.source && `from ${finding.source}`].filter(Boolean).join(', ')
    return `[${finding.class}] ${finding.kind}: ${finding.message}${where ? ` (${where})` : ''}${finding.count > 1 ? ` (${finding.count} times)` : ''}`
  }
  const cache = [
    request.cache.disk && 'disk cache',
    request.cache.memory && 'memory cache',
    request.cache.serviceWorker && 'service worker',
    request.cache.prefetch && 'prefetch cache',
    ...Object.entries(request.cache.headers).filter(([name]) => name !== 'etag').map(([name, value]) => `${name}: ${value}`),
  ].filter(Boolean)
  const asked = request.optionalInitiator
    ? `: asked for by a script of ${request.optionalInitiator}`
    : request.localCorsEpoch ? ': the flags epoch, blocked by CORS on a local origin (the flags fail open)'
    : request.browserReport ? `: a CSP report of a Google frame to ${request.browserReport}` : ''
  const parts = [
    `[${request.class}${request.role ? ` ${request.role}` : ''}${asked}] ${finding.message}${finding.count > 1 ? ` (${finding.count} times)` : ''}`,
    `${request.method ?? 'GET'} ${request.url ?? '<no URL: the request was never announced>'}`,
    `${request.type ?? 'unknown type'}, HTTP ${request.status ?? 'none'}, ${request.mime || 'no MIME type'}`,
    request.redirects?.length ? `redirects: ${request.redirects.map((hop) => `${hop.url} ${hop.status} -> ${hop.location}`).join(' | ')}` : null,
    request.initiator ? `initiator: ${request.initiator.type}${request.initiator.url ? ` ${request.initiator.url}` : ''}${request.initiator.stack?.length > 1 ? ` (call stack: ${request.initiator.stack.join(', ')})` : ''}` : null,
    cache.length ? `cache: ${cache.join(', ')}` : null,
    ...(request.logs ?? []).map((line) => `log: ${line}`),
    request.via ? 'checked by a direct fetch of the smoke, not loaded by the browser' : null,
  ]
  return parts.filter(Boolean).join('\n    ')
}

/** The line a green run prints: how much was proved, per class. */
export function formatCounts(counts) {
  return ['critical', 'first-party', 'backend', 'optional', 'unknown']
    .filter((klass) => counts[klass])
    .map((klass) => {
      const c = counts[klass]
      const extra = [c.failed && `${c.failed} failed`, c.aborted && `${c.aborted} canceled by the page`, c.pending && `${c.pending} still open`].filter(Boolean)
      return `${klass} ${c.ok}/${c.total} ok${extra.length ? ` (${extra.join(', ')})` : ''}`
    })
    .join(', ')
}
