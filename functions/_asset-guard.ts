// Guard for long-cached static assets (/assets/*, /fonts/*). Shared by
// functions/assets/[[path]].ts and functions/fonts/[[path]].ts; underscore prefix keeps this file
// out of Pages Functions routing (same convention as _middleware.ts).
//
// WHY THIS EXISTS (incident 2026-06-29, repeated 2026-07-09): during a deploy window a request for
// a hashed file from the previous build (e.g. /assets/index-<oldhash>.js) misses the static asset
// store. Pages' SPA not-found handling then answers with index.html and HTTP **200** — and because
// public/_headers marks /assets/* as `Cache-Control: public, max-age=31536000, immutable`,
// Cloudflare's edge caches that text/html response UNDER THE .js URL. From then on every browser
// receives HTML instead of the module and the app never mounts. The `_redirects` rule
// `/assets/*  /asset-not-found.txt  404` does NOT prevent this on its own: Pages rewrites only
// honor 200/3xx status codes, so the rule is ignored and the SPA fallback still wins (that is how
// the 2026-07-09 recurrence happened after commit 93b64aa removed this function).
//
// THE GUARD: public/_routes.json routes /assets/* and /fonts/* through Pages Functions so this
// code runs. A real asset passes through `ctx.next()` (the static-asset pipeline) untouched, with
// its normal headers. A miss — an explicit 404 or the SPA HTML fallback (no genuine file under
// /assets or /fonts is ever text/html) — is converted into a **404 with `Cache-Control: no-store`**,
// which no cache may keep, so a deploy-window miss can never poison the edge.
//
// COST: one function invocation per asset/font request. That is the accepted price of making this
// cache poisoning impossible, and it was the design that protected production between the two
// incidents (see `git show 8b3cfef` for the original hotfix version).

/** Must stay in sync with public/_headers; tests/cloudflare-assets.test.ts enforces it. */
export const CACHE_CONTROL_BY_PREFIX: Record<string, string> = {
  '/assets/': 'public, max-age=31536000, immutable',
  '/fonts/': 'public, max-age=86400, stale-while-revalidate=604800',
}

export const guardStaticAsset: PagesFunction = async (ctx) => {
  // ctx.next() falls through to Pages static-asset serving (equivalent to env.ASSETS.fetch here,
  // since this is the last function on the route).
  const res = await ctx.next()
  const type = res.headers.get('content-type') || ''

  // Missing asset: either an explicit 404 from the asset layer, or the SPA fallback shell
  // (index.html served as 200 text/html). Both must become an uncacheable 404, never HTML 200.
  if (res.status === 404 || /text\/html/i.test(type)) {
    return new Response('Asset not found', {
      status: 404,
      headers: {
        'content-type': 'text/plain; charset=utf-8',
        'cache-control': 'no-store, max-age=0',
        'x-content-type-options': 'nosniff',
      },
    })
  }

  // Existing asset: pass through with its normal headers. public/_headers only applies at the
  // static-asset layer, so if the platform ever stops attaching Cache-Control to responses that
  // reach the browser via a Function route, re-assert the expected policy instead of shipping
  // hashed assets with no caching at all.
  if (!res.headers.has('cache-control')) {
    const { pathname } = new URL(ctx.request.url)
    const expected = Object.entries(CACHE_CONTROL_BY_PREFIX).find(([prefix]) =>
      pathname.startsWith(prefix),
    )?.[1]
    if (expected) {
      const withCache = new Response(res.body, res)
      withCache.headers.set('cache-control', expected)
      return withCache
    }
  }

  return res
}
