// Short-link documents: /d/<id> (a friend challenge) and /s/<code> (a multiplayer room invite).
//
// A link-preview crawler (WhatsApp, Discord, X, Telegram, iMessage) fetches the short link and
// reads the <head>. These functions serve the normal app shell (index.html) and rewrite og:*,
// twitter:*, <title>, the description and the canonical link for that one link, in the language
// of the host. The app then boots on the same URL and resolves the link itself (src/App.tsx).
//
// Bindings (Cloudflare Pages > Settings > Variables and Secrets, Production and Preview):
//   SUPABASE_URL       https://<project>.supabase.co, the same value as VITE_SUPABASE_URL
//   SUPABASE_ANON_KEY  the public anon (or publishable) key, the same value as VITE_SUPABASE_ANON_KEY
// Both values are public. Vite puts them in the bundle at build time, but Pages Functions cannot
// read the build environment, so the Pages project needs its own copy.
//
// Fail-open: a missing binding, a timeout, an RPC error or an unknown id serves the generic shell
// with "Cache-Control: no-store". The app still opens; only the preview is generic.
// Cache: a resolved link sends "public, max-age=300, s-maxage=600". No HTML response ever gets
// "immutable" (incidents 2026-06-29 and 2026-07-09, see functions/_asset-guard.ts).
//
// Preview image: challengeImageUrl() picks one of three static PNGs (public/og-share-*.png, made by
// scripts/og-share-gen.mjs). A per-link PNG route (for example /og/<id>.png) can replace that one
// function later. The handlers stay the same.
//
// The underscore prefix keeps this file out of Pages routing.
import {
  genericDocumentMeta,
  profileFor,
  rewriteDocumentHead,
  type DocumentMeta,
  type HostProfile,
} from './_document-head'
import { maskProfanity } from '../src/profanity'
import { challengeLinkPath, parseShareRoute, roomLinkPath } from '../src/shareLinks'
import { parseRoomShareSummary, roomShareDescription, roomShareTitle } from '../src/roomShareMeta'
import {
  challengeShareDescription,
  challengeShareImageKey,
  challengeShareTitle,
  parseChallengeLinkPayload,
  withLang,
  type ShareImageKey,
} from '../src/shareMeta'

export interface ShareEnv {
  ASSETS: { fetch(request: Request): Promise<Response> }
  SUPABASE_URL?: string
  SUPABASE_ANON_KEY?: string
}

interface ShareContext {
  request: Request
  env: ShareEnv
}

type ResolveMeta = (env: ShareEnv, url: URL, profile: HostProfile) => Promise<DocumentMeta | null>

export const SHARE_HIT_CACHE_CONTROL = 'public, max-age=300, s-maxage=600'
export const SHARE_MISS_CACHE_CONTROL = 'no-store, max-age=0'
// Each link is a thin copy of the app shell. Search engines skip it; link previews ignore robots.
const SHARE_ROBOTS = 'noindex, follow'
const RPC_TIMEOUT_MS = 2_500

let missingBindingsReported = false

// The preview image seam (see the header). Today: one static PNG per outcome.
export function challengeImageUrl(origin: string, imageKey: ShareImageKey): string {
  return `${origin}/og-share-${imageKey}.png`
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

// Calls a public Supabase RPC with the anon key. Returns null when the bindings are missing.
// Throws on an HTTP error or a timeout; the caller logs it and serves the generic shell.
async function callPublicRpc(env: ShareEnv, name: string, body: Record<string, unknown>): Promise<unknown> {
  const base = env.SUPABASE_URL?.trim().replace(/\/+$/, '')
  const key = env.SUPABASE_ANON_KEY?.trim()
  if (!base || !key) {
    if (!missingBindingsReported) {
      missingBindingsReported = true
      console.warn('[share-link] SUPABASE_URL or SUPABASE_ANON_KEY is not bound; serving generic previews')
    }
    return null
  }
  const headers: Record<string, string> = {
    apikey: key,
    accept: 'application/json',
    'content-type': 'application/json',
  }
  // A legacy anon key is a JWT and also goes in Authorization. A publishable key stays in apikey.
  if (key.split('.').length === 3) headers.authorization = `Bearer ${key}`
  const res = await fetch(`${base}/rest/v1/rpc/${name}`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(RPC_TIMEOUT_MS),
  })
  if (!res.ok) throw new Error(`${name} returned HTTP ${res.status}`)
  return await res.json()
}

async function resolveChallengeMeta(env: ShareEnv, url: URL, profile: HostProfile): Promise<DocumentMeta | null> {
  const route = parseShareRoute(url.pathname)
  if (route?.kind !== 'challenge') return null
  // p_count_open = false: a preview or a page load is not an open. The app counts the open.
  const row = await callPublicRpc(env, 'share_link', { p_id: route.id, p_count_open: false })
  if (!isRecord(row) || row.kind !== 'challenge') return null
  const parsed = parseChallengeLinkPayload(row.payload)
  if (!parsed) return null
  // A registered player types the team name. The preview shows it on our own domain, so the same
  // mask as the multiplayer chat hides profanity.
  const link = { ...parsed, challenge: { ...parsed.challenge, team: maskProfanity(parsed.challenge.team) } }
  const shareUrl = `${url.origin}${challengeLinkPath(route.id)}`
  return withLang(profile.uiLang, () => ({
    title: challengeShareTitle(link),
    description: challengeShareDescription(link),
    url: shareUrl,
    canonical: shareUrl,
    image: challengeImageUrl(url.origin, challengeShareImageKey(link)),
    robots: SHARE_ROBOTS,
  }))
}

async function resolveRoomMeta(env: ShareEnv, url: URL, profile: HostProfile): Promise<DocumentMeta | null> {
  const route = parseShareRoute(url.pathname)
  if (route?.kind !== 'room') return null
  const summary = parseRoomShareSummary(await callPublicRpc(env, 'room_share_summary', { p_code: route.code }))
  if (!summary) return null
  const shareUrl = `${url.origin}${roomLinkPath(route.code)}`
  return withLang(profile.uiLang, () => ({
    title: roomShareTitle(summary),
    description: roomShareDescription(summary),
    url: shareUrl,
    canonical: shareUrl,
    image: `${url.origin}/${profile.ogImage}`,
    robots: SHARE_ROBOTS,
  }))
}

// The rewritten body differs from the static file, so its validators must go too.
function withCacheControl(res: Response, cacheControl: string): Response {
  const headers = new Headers(res.headers)
  headers.set('cache-control', cacheControl)
  headers.delete('etag')
  headers.delete('last-modified')
  headers.delete('content-length')
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers })
}

export async function serveShareDocument(ctx: ShareContext, resolveMeta: ResolveMeta): Promise<Response> {
  const url = new URL(ctx.request.url)
  const profile = profileFor(url.hostname)
  // Always the plain shell: no conditional headers, so the asset layer never answers 304.
  const shell = await ctx.env.ASSETS.fetch(new Request(new URL('/', url).toString(), {
    method: 'GET',
    headers: { accept: 'text/html' },
  }))
  const type = shell.headers.get('content-type') || ''
  if (!shell.ok || !/text\/html/i.test(type)) return withCacheControl(shell, SHARE_MISS_CACHE_CONTROL)

  let meta: DocumentMeta | null = null
  try {
    meta = await resolveMeta(ctx.env, url, profile)
  } catch (error) {
    console.warn('[share-link] preview lookup failed', {
      path: url.pathname,
      error: error instanceof Error ? error.message : String(error),
    })
  }
  const res = withCacheControl(shell, meta ? SHARE_HIT_CACHE_CONTROL : SHARE_MISS_CACHE_CONTROL)
  return rewriteDocumentHead(res, profile, meta ?? genericDocumentMeta(profile))
}

export const onChallengeLinkRequest: PagesFunction<ShareEnv> = (ctx) =>
  serveShareDocument(ctx, resolveChallengeMeta)

export const onRoomLinkRequest: PagesFunction<ShareEnv> = (ctx) =>
  serveShareDocument(ctx, resolveRoomMeta)
