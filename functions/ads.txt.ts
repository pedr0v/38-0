interface Env {
  ASSETS: {
    fetch(request: Request): Promise<Response>
  }
}

export const onRequest: PagesFunction<Env> = async ({ request, env }) => {
  const res = await env.ASSETS.fetch(request)
  const type = res.headers.get('content-type') || ''

  // A missing static file can become the SPA shell with status 200. Treat that the same as an
  // explicit asset-layer miss so /ads.txt never serves index.html and is never cached as such.
  if (res.status === 404 || /text\/html/i.test(type)) {
    return new Response('ads.txt not found', {
      status: 404,
      headers: {
        'content-type': 'text/plain; charset=utf-8',
        'cache-control': 'no-store, max-age=0',
        'x-content-type-options': 'nosniff',
      },
    })
  }

  return res
}
