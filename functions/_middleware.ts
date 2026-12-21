// Cloudflare Pages middleware. One bundle is deployed to three hosts (38zero.com.br, 38nil.fun,
// 8nil.fun), so a single hardcoded canonical in index.html would be wrong for two of them. This runs
// at the EDGE (server-side, before the browser), rewriting the static <head> per Host so that JS-less
// crawlers — social unfurlers (WhatsApp/Discord/X), Bing — get correct per-domain HTML. The runtime
// script in index.html only fixes Google's rendered DOM and the browser tab; this is what fixes the
// crawlers. Lives outside src/ so it isn't part of `tsc -b`/vitest; Cloudflare bundles functions/ itself.
// The host profiles and the <head> rewrite live in functions/_document-head.ts, shared with the
// short-link documents (functions/d/[id].ts, functions/s/[code].ts).
import { genericDocumentMeta, profileFor, rewriteDocumentHead } from './_document-head'
import { reportPagesRequest, type PagesSentryEnv } from './_sentry'

export const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "frame-ancestors 'self'",
  "form-action 'self'",
  // AdSense hosts are ENFORCED (owner decision, 04/08). ep1/ep2.adtrafficquality.google are Google's
  // own invalid-traffic beacons — never remove them, blocking IVT signalling is what gets a young
  // account killed. Google publishes no supported CSP allowlist for AdSense, so if a creative fails
  // to render, check the browser console for a violation here before suspecting the ad code.
  // The IVT check (sodar) needs those hosts in three directives: show_ads_impl loads
  // ep2/sodar/sodar2.js (script-src), which frames ep2/sodar/sodar2/<n>/runner.html (frame-src), loads
  // ep1/bg/<hash>.js (script-src) and only then sends the ep1/pagead/sodar beacon (connect-src).
  "script-src 'self' 'unsafe-inline' https://www.googletagmanager.com https://challenges.cloudflare.com https://static.cloudflareinsights.com https://www.googleadservices.com https://googleads.g.doubleclick.net https://pagead2.googlesyndication.com https://fundingchoicesmessages.google.com https://ep1.adtrafficquality.google https://ep2.adtrafficquality.google",
  // fonts.googleapis.com (style-src) and fonts.gstatic.com (font-src) are for what Google draws in the
  // page itself: the consent message of Funding Choices (EEA, UK, Switzerland) puts a stylesheet of
  // fonts.googleapis.com in the document and reads its fonts from fonts.gstatic.com, and show_ads_impl
  // does the same for its chips and its regulatory messages. The site's own fonts stay in /fonts.
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com",
  "img-src 'self' data: blob: https:",
  // mp.38zero.com.br / mp-staging.38zero.com.br are the multiplayer Worker API (HTTPS reads, WebSocket
  // rooms). Exact hosts on purpose, no *.38zero.com.br wildcard. public/_headers repeats this list.
  // fundingchoicesmessages.google.com is here for the event log of the consent message (POST /el/...),
  // which its own script sends; the host was already trusted in script-src and frame-src.
  // Google Ads conversion (gtag AW-18234737128, on every page): ad.doubleclick.net takes the POST
  // /ccm/s/collect, and www.google.com.br is where the conversion ping ends: googleads.g.doubleclick.net
  // /pagead/viewthroughconversion answers 302 to www.google.com/pagead/1p-conversion, which answers 302
  // to the Google domain of the visitor's country. CSP checks every hop and reports the URL the page
  // asked for, not the hop it blocked. Only the Brazilian domain is here, the one seen from Brazil: CSP
  // has no wildcard for the TLD, and Google's CSP guide asks for one www.google.<TLD> per country
  // (https://www.google.com/supported_domains), so that last hop stays blocked for the other countries.
  "connect-src 'self' https://*.supabase.co wss://*.supabase.co https://mp.38zero.com.br wss://mp.38zero.com.br https://mp-staging.38zero.com.br wss://mp-staging.38zero.com.br https://www.google-analytics.com https://region1.google-analytics.com https://www.googletagmanager.com https://stats.g.doubleclick.net https://challenges.cloudflare.com https://cloudflareinsights.com https://googleads.g.doubleclick.net https://ad.doubleclick.net https://www.googleadservices.com https://google.com https://www.google.com https://www.google.com.br https://pagead2.googlesyndication.com https://ep1.adtrafficquality.google https://ep2.adtrafficquality.google https://csi.gstatic.com https://fundingchoicesmessages.google.com",
  "frame-src 'self' https://challenges.cloudflare.com https://td.doubleclick.net https://googleads.g.doubleclick.net https://tpc.googlesyndication.com https://www.google.com https://fundingchoicesmessages.google.com https://ep2.adtrafficquality.google",
  "worker-src 'self' blob:",
  "media-src 'self' blob:",
  "manifest-src 'self'",
].join('; ')

const PRODUCTION_HOSTS = new Set(['38zero.com.br', '38nil.fun', '8nil.fun'])

export function withSecurityHeaders(res: Response, hostname: string): Response {
  const headers = new Headers(res.headers)
  headers.set('x-frame-options', 'SAMEORIGIN')
  headers.set('x-content-type-options', 'nosniff')
  headers.set('referrer-policy', 'strict-origin-when-cross-origin')
  headers.set('permissions-policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), browsing-topics=()')
  headers.set('content-security-policy', CONTENT_SECURITY_POLICY)
  if (PRODUCTION_HOSTS.has(hostname.toLowerCase())) {
    headers.set('strict-transport-security', 'max-age=31536000; includeSubDomains')
  }
  return new Response(res.body, {
    status: res.status,
    statusText: res.statusText,
    headers,
  })
}

export function withDocumentNoStore(res: Response): Response {
  const headers = new Headers(res.headers)
  headers.set('cache-control', 'no-store, max-age=0')
  return new Response(res.body, {
    status: res.status,
    statusText: res.statusText,
    headers,
  })
}

export function isDocumentPath(pathname: string): boolean {
  return pathname === '/'
    || pathname === ''
    || pathname.endsWith('/index.html')
    || pathname === '/multi'
    || pathname.startsWith('/multi/')
}

export function wwwRedirectTarget(url: URL): URL | null {
  if (!url.hostname.startsWith('www.')) return null
  const target = new URL(url)
  target.hostname = url.hostname.slice(4)
  return target
}

export const onRequest: PagesFunction<PagesSentryEnv> = async (ctx) => {
  const start = Date.now()
  try {
    const response = await handle(ctx)
    reportPagesRequest(ctx, start, { status: response.status })
    return response
  } catch (error) {
    reportPagesRequest(ctx, start, { status: 500, error })
    throw error
  }
}

async function handle(ctx: EventContext<PagesSentryEnv, string, Record<string, unknown>>): Promise<Response> {
  const url = new URL(ctx.request.url)

  // Canonicalize at the edge before the static shell is fetched, so crawlers never receive
  // duplicate HTML for www and apex URLs.
  const redirectTarget = wwwRedirectTarget(url)
  if (redirectTarget) {
    return withSecurityHeaders(Response.redirect(redirectTarget.toString(), 301), redirectTarget.hostname)
  }

  const res = withSecurityHeaders(await ctx.next(), url.hostname)

  // The app shell and multiplayer invite documents get the per-Host HTMLRewriter pass below.
  // Everything else routed through Functions — notably /assets/* and /fonts/*, which exist in
  // _routes.json only for the anti-cache-poisoning guard (functions/_asset-guard.ts) — passes
  // through untouched here. The short links /d/* and /s/* also pass through: their own functions
  // write the per-link head and cache policy (functions/_share-document.ts).
  const isDoc = isDocumentPath(url.pathname)
  if (!isDoc) return res
  const documentRes = withDocumentNoStore(res)
  const type = res.headers.get('content-type') || ''
  if (type && !/text\/html/i.test(type)) return documentRes

  const p = profileFor(url.hostname)
  return rewriteDocumentHead(documentRes, p, genericDocumentMeta(p))
}
