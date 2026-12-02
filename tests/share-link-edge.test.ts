import { readFileSync, existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { encodeChallenge, makeChallenge } from '../src/engine/challenge'
import { getLang, setLang } from '../src/i18n'
import { onRequest as onChallengeLink } from '../functions/d/[id]'
import { onRequest as onRoomLink } from '../functions/s/[code]'
import { onRequest as onMiddleware, isDocumentPath } from '../functions/_middleware'
import { SHARE_HIT_CACHE_CONTROL, SHARE_MISS_CACHE_CONTROL } from '../functions/_share-document'

const rootDir = resolve(__dirname, '..')
const SHELL = '<!doctype html><html lang="pt-BR"><head><title>38-0</title></head><body><div id="root"></div></body></html>'

type Recorded = Record<string, Record<string, string | boolean>>

// HTMLRewriter exists only in the Workers runtime. This double records what each selector writes,
// so a test can check the exact head values without an HTML parser.
class RecordingRewriter {
  static last: Recorded | null = null
  private readonly handlers: [string, { element?: (element: unknown) => void }][] = []

  on(selector: string, handlers: { element?: (element: unknown) => void }) {
    this.handlers.push([selector, handlers])
    return this
  }

  transform(res: Response): Response {
    const record: Recorded = {}
    for (const [selector, handlers] of this.handlers) {
      const entry = (record[selector] ??= {})
      handlers.element?.({
        setAttribute: (name: string, value: string) => { entry[name] = value },
        setInnerContent: (value: string) => { entry.content = value },
        remove: () => { entry.removed = true },
        append: (value: string) => { entry.appended = value },
      })
    }
    RecordingRewriter.last = record
    return res
  }
}

function challengeRow(outcome: string, extra: Record<string, unknown> = {}, team = 'Brazil 1970') {
  const token = encodeChallenge(makeChallenge({
    league: 'selecoes', mode: 'worldcup', seed: 4242, team,
    pts: 16, w: 5, d: 1, l: 1, gd: 9, pos: 0, star: 'Pelé',
  }))
  return { kind: 'challenge', payload: { token, outcome, ...extra }, author_key: '0123456789abcdef' }
}

function shellAssets() {
  return vi.fn<(request: Request) => Promise<Response>>(async () => new Response(SHELL, {
    headers: {
      'content-type': 'text/html; charset=utf-8',
      etag: '"shell"',
      'cache-control': 'public, max-age=0, must-revalidate',
    },
  }))
}

function context(url: string, env: Record<string, unknown> = {}) {
  const assets = shellAssets()
  return {
    assets,
    ctx: {
      request: new Request(url),
      env: { ASSETS: { fetch: assets }, SUPABASE_URL: 'https://proj.supabase.co/', SUPABASE_ANON_KEY: 'eyJhbGciOi.eyJyb2xlIjoiYW5vbiJ9.sig', ...env },
      params: {},
      data: {},
      next: vi.fn(),
      waitUntil: vi.fn(),
    },
  }
}

function rpcReturns(body: unknown, status = 200) {
  const fetchMock = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>(async () =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }))
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

const meta = (selector: string, attribute = 'content') => RecordingRewriter.last?.[selector]?.[attribute]

beforeEach(() => {
  RecordingRewriter.last = null
  vi.stubGlobal('HTMLRewriter', RecordingRewriter)
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('short challenge link document (/d/<id>)', () => {
  it('previews the result in Portuguese on 38zero.com.br and caches the hit briefly', async () => {
    const fetchMock = rpcReturns(challengeRow('out', { stage: 'round16' }))
    const { ctx, assets } = context('https://38zero.com.br/d/BCD1234')
    const res = await onChallengeLink(ctx as never)

    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe(SHARE_HIT_CACHE_CONTROL)
    expect(res.headers.get('cache-control')).not.toContain('immutable')
    expect(res.headers.has('etag')).toBe(false)
    expect(await res.text()).toBe(SHELL)
    expect(new URL(assets.mock.calls[0][0].url).pathname).toBe('/')

    const [rpcUrl, init] = fetchMock.mock.calls[0]
    expect(String(rpcUrl)).toBe('https://proj.supabase.co/rest/v1/rpc/share_link')
    expect(init?.method).toBe('POST')
    expect(JSON.parse(String(init?.body))).toEqual({ p_id: 'bcd1234', p_count_open: false })
    const headers = init?.headers as Record<string, string>
    expect(headers.apikey).toBe('eyJhbGciOi.eyJyb2xlIjoiYW5vbiJ9.sig')
    expect(headers.authorization).toBe('Bearer eyJhbGciOi.eyJyb2xlIjoiYW5vbiJ9.sig')

    const title = 'Brazil 1970 fez 5-1-1 e caiu nas oitavas. Bate essa?'
    expect(meta('title', 'content')).toBe(title)
    expect(meta('meta[property="og:title"]')).toBe(title)
    expect(meta('meta[name="twitter:title"]')).toBe(title)
    expect(meta('meta[property="og:description"]')).toContain('Copa do Mundo Clássica · 16 pontos · saldo +9')
    expect(meta('meta[name="twitter:description"]')).toBe(meta('meta[property="og:description"]'))
    expect(meta('meta[property="og:url"]')).toBe('https://38zero.com.br/d/bcd1234')
    expect(meta('link[rel="canonical"]', 'href')).toBe('https://38zero.com.br/d/bcd1234')
    expect(meta('meta[property="og:image"]')).toBe('https://38zero.com.br/og-share-out.png')
    expect(meta('meta[name="twitter:image"]')).toBe('https://38zero.com.br/og-share-out.png')
    expect(meta('meta[name="robots"]')).toBe('noindex, follow')
    expect(meta('html', 'lang')).toBe('pt-BR')
    expect(meta('meta[property="og:locale"]')).toBe('pt_BR')
    expect(getLang()).toBe('en') // withLang restored the app language
  })

  it('previews in English on 38nil.fun and picks the champion and perfect images', async () => {
    rpcReturns(challengeRow('champion'))
    await onChallengeLink(context('https://38nil.fun/d/bcd1234').ctx as never)
    expect(meta('meta[property="og:title"]')).toBe('Brazil 1970 went 5-1-1 and won the title. Beat that?')
    expect(meta('meta[property="og:image"]')).toBe('https://38nil.fun/og-share-champion.png')
    expect(meta('html', 'lang')).toBe('en')

    rpcReturns(challengeRow('perfect'))
    await onChallengeLink(context('https://8nil.fun/d/bcd1234').ctx as never)
    expect(meta('meta[property="og:image"]')).toBe('https://8nil.fun/og-share-perfect.png')
  })

  it('masks profanity in the free-text team name of the preview', async () => {
    rpcReturns(challengeRow('champion', {}, 'Porra FC'))
    await onChallengeLink(context('https://38zero.com.br/d/bcd1234').ctx as never)
    expect(meta('meta[property="og:title"]')).toBe('***** FC fez 5-1-1 e foi campeão. Bate essa?')
  })

  it('serves the generic shell with no-store for an unknown id', async () => {
    rpcReturns(null)
    const res = await onChallengeLink(context('https://38zero.com.br/d/zzzzzzz').ctx as never)

    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe(SHARE_MISS_CACHE_CONTROL)
    expect(await res.text()).toContain('<div id="root">')
    expect(meta('meta[property="og:url"]')).toBe('https://38zero.com.br/')
    expect(meta('meta[property="og:image"]')).toBe('https://38zero.com.br/og-pt.png')
    expect(meta('meta[property="og:title"]')).toContain('38-0 — Jogo de Draft')
    expect(RecordingRewriter.last).not.toHaveProperty(['meta[name="robots"]'])
  })

  it('fails open when the bindings are missing, the RPC fails, or the payload is invalid', async () => {
    const noFetch = rpcReturns(challengeRow('out'))
    const missing = await onChallengeLink(context('https://38zero.com.br/d/bcd1234', { SUPABASE_URL: undefined }).ctx as never)
    expect(noFetch).not.toHaveBeenCalled()
    expect(missing.headers.get('cache-control')).toBe(SHARE_MISS_CACHE_CONTROL)

    rpcReturns({ message: 'boom' }, 500)
    const failed = await onChallengeLink(context('https://38zero.com.br/d/bcd1234').ctx as never)
    expect(failed.status).toBe(200)
    expect(failed.headers.get('cache-control')).toBe(SHARE_MISS_CACHE_CONTROL)
    expect(console.warn).toHaveBeenCalledWith('[share-link] preview lookup failed', expect.objectContaining({ path: '/d/bcd1234' }))

    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('timeout') }))
    const thrown = await onChallengeLink(context('https://38zero.com.br/d/bcd1234').ctx as never)
    expect(thrown.headers.get('cache-control')).toBe(SHARE_MISS_CACHE_CONTROL)

    rpcReturns({ ...challengeRow('out'), payload: { token: 'broken', outcome: 'out' } })
    const invalid = await onChallengeLink(context('https://38zero.com.br/d/bcd1234').ctx as never)
    expect(invalid.headers.get('cache-control')).toBe(SHARE_MISS_CACHE_CONTROL)
    expect(meta('meta[property="og:url"]')).toBe('https://38zero.com.br/')
  })

  it('never calls the RPC for a malformed id', async () => {
    const fetchMock = rpcReturns(challengeRow('out'))
    const res = await onChallengeLink(context('https://38zero.com.br/d/aeiouae').ctx as never)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(res.headers.get('cache-control')).toBe(SHARE_MISS_CACHE_CONTROL)
  })

  it('keeps a publishable (non-JWT) key out of the Authorization header', async () => {
    const fetchMock = rpcReturns(challengeRow('out'))
    await onChallengeLink(context('https://38zero.com.br/d/bcd1234', { SUPABASE_ANON_KEY: 'sb_publishable_abc' }).ctx as never)
    const headers = fetchMock.mock.calls[0][1]?.headers as Record<string, string>
    expect(headers.apikey).toBe('sb_publishable_abc')
    expect(headers).not.toHaveProperty('authorization')
  })

  it('passes a non-HTML asset answer through with no-store', async () => {
    rpcReturns(challengeRow('out'))
    const { ctx } = context('https://38zero.com.br/d/bcd1234')
    ctx.env.ASSETS.fetch = vi.fn(async () => new Response('nope', { status: 404, headers: { 'content-type': 'text/plain' } }))
    const res = await onChallengeLink(ctx as never)
    expect(res.status).toBe(404)
    expect(res.headers.get('cache-control')).toBe(SHARE_MISS_CACHE_CONTROL)
    expect(RecordingRewriter.last).toBeNull()
  })
})

describe('short room link document (/s/<code>)', () => {
  it('previews the room with host, competition, seats and status', async () => {
    const fetchMock = rpcReturns({ competition: 'brasileirao', capacity: 20, status: 'lobby', online_humans: 3, host_name: 'Pedro' })
    const res = await onRoomLink(context('https://38zero.com.br/s/abc123').ctx as never)

    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({ p_code: 'ABC123' })
    expect(String(fetchMock.mock.calls[0][0])).toBe('https://proj.supabase.co/rest/v1/rpc/room_share_summary')
    expect(res.headers.get('cache-control')).toBe(SHARE_HIT_CACHE_CONTROL)
    expect(meta('meta[property="og:title"]')).toBe('Sala de Pedro · Brasileirão · Clássico · 3/20 vagas · aguardando jogadores')
    expect(meta('meta[property="og:url"]')).toBe('https://38zero.com.br/s/ABC123')
    expect(meta('meta[property="og:image"]')).toBe('https://38zero.com.br/og-pt.png')
    expect(meta('meta[name="robots"]')).toBe('noindex, follow')
  })

  it('serves the generic shell with no-store for an unknown room', async () => {
    rpcReturns(null)
    const res = await onRoomLink(context('https://38nil.fun/s/ZZZZZZ').ctx as never)
    expect(res.headers.get('cache-control')).toBe(SHARE_MISS_CACHE_CONTROL)
    expect(meta('meta[property="og:url"]')).toBe('https://38nil.fun/')
  })
})

describe('Pages routing for short links', () => {
  it('routes /d/* and /s/* through Functions, and the middleware leaves their head alone', async () => {
    const routes = JSON.parse(readFileSync(resolve(rootDir, 'public/_routes.json'), 'utf8')) as { include: string[] }
    expect(routes.include).toEqual(expect.arrayContaining(['/d/*', '/s/*']))
    expect(existsSync(resolve(rootDir, 'functions/d/[id].ts'))).toBe(true)
    expect(existsSync(resolve(rootDir, 'functions/s/[code].ts'))).toBe(true)
    expect(isDocumentPath('/d/bcd1234')).toBe(false)
    expect(isDocumentPath('/s/ABC123')).toBe(false)

    const handlerResponse = new Response(SHELL, {
      headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': SHARE_HIT_CACHE_CONTROL },
    })
    const res = await onMiddleware({
      request: new Request('https://38zero.com.br/d/bcd1234'),
      next: async () => handlerResponse,
    } as never)
    expect(RecordingRewriter.last).toBeNull()
    expect(res.headers.get('cache-control')).toBe(SHARE_HIT_CACHE_CONTROL)
    expect(res.headers.get('content-security-policy')).toBeTruthy()
  })

  it('keeps the per-host rewrite of the app shell after the helper extraction', async () => {
    const res = await onMiddleware({
      request: new Request('https://38nil.fun/'),
      next: async () => new Response(SHELL, { headers: { 'content-type': 'text/html; charset=utf-8' } }),
    } as never)
    expect(res.headers.get('cache-control')).toBe('no-store, max-age=0')
    expect(meta('html', 'lang')).toBe('en')
    expect(meta('link[rel="canonical"]', 'href')).toBe('https://38nil.fun/')
    expect(meta('meta[property="og:url"]')).toBe('https://38nil.fun/')
    expect(meta('meta[property="og:image"]')).toBe('https://38nil.fun/og-en.png')
    expect(meta('meta[property="og:title"]')).toBe('38-0 — Football Draft Game | The Perfect Unbeaten Season')
    expect(meta('link[rel="alternate"]', 'removed')).toBe(true)
    expect(String(meta('head', 'appended'))).toContain('hreflang="pt-br" href="https://38zero.com.br/"')
    expect(RecordingRewriter.last).not.toHaveProperty(['meta[name="robots"]'])
  })

  // index.html is Portuguese. A reader without JavaScript (a crawler) must get English text on the
  // English hosts: the shell copy, the <noscript> introduction and the structured data.
  it('writes the English body of the Home on 38nil.fun', async () => {
    await onMiddleware({
      request: new Request('https://38nil.fun/'),
      next: async () => new Response(SHELL, { headers: { 'content-type': 'text/html; charset=utf-8' } }),
    } as never)
    expect(meta('[data-shell-text="soloTitle"]')).toBe('Play solo')
    expect(meta('[data-shell-text="memberLong"]')).toBe('Become a member')
    expect(meta('[data-shell-aria-label="menuLabel"]', 'aria-label')).toBe('Open menu')
    const intro = String(meta('noscript[data-home-intro]'))
    expect(intro).toContain('<h1>38-0 — Football Draft and Simulation Game</h1>')
    expect(intro).toContain('<a href="/how-to-play">How to play</a>')
    expect(intro).not.toMatch(/Jogo|grátis|draft-brasileirao/)
    const structured = JSON.parse(String(meta('script[type="application/ld+json"]')))
    expect(structured.url).toBe('https://38nil.fun/')
    expect(structured.inLanguage[0]).toBe('en')
  })

  it('keeps the Portuguese body of the Home on 38zero.com.br', async () => {
    await onMiddleware({
      request: new Request('https://38zero.com.br/'),
      next: async () => new Response(SHELL, { headers: { 'content-type': 'text/html; charset=utf-8' } }),
    } as never)
    expect(meta('html', 'lang')).toBe('pt-BR')
    expect(RecordingRewriter.last).not.toHaveProperty(['noscript[data-home-intro]'])
    expect(RecordingRewriter.last).not.toHaveProperty(['script[type="application/ld+json"]'])
    expect(RecordingRewriter.last).not.toHaveProperty(['[data-shell-text="soloTitle"]'])
  })
})

// Keep the default app language stable for the assertions above.
setLang('en')
