import { readdirSync, readFileSync } from 'node:fs'
import { relative, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  STATIC_POSTHOG_SCRIPT_PATH,
  STATIC_POSTHOG_SNIPPET,
  staticPages,
  staticPagesWithPosthog,
  syncStaticPages,
} from '../scripts/static-posthog.mjs'

const root = resolve(__dirname, '..')

const LANDINGS: Record<string, string> = {
  'public/brasileirao-draft.html': 'brasileirao-draft',
  'public/champions-league-draft.html': 'champions-league-draft',
  'public/copa-do-brasil-draft.html': 'copa-do-brasil-draft',
  'public/draft-brasileirao.html': 'draft-brasileirao',
  'public/draft-champions-league.html': 'draft-champions-league',
  'public/draft-copa-do-brasil.html': 'draft-copa-do-brasil',
  'public/draft-copa-do-mundo.html': 'draft-copa-do-mundo',
  'public/draft-da-copa.html': 'draft-da-copa',
  'public/draft-fa-cup.html': 'draft-fa-cup',
  'public/draft-historico-do-brasileirao.html': 'draft-historico-do-brasileirao',
  'public/draft-libertadores.html': 'draft-libertadores',
  'public/draft-premier-league.html': 'draft-premier-league',
  'public/fa-cup-draft.html': 'fa-cup-draft',
  'public/football-draft-game.html': 'football-draft-game',
  'public/jogo-de-draft-de-futebol.html': 'jogo-de-draft-de-futebol',
  'public/jogo-de-futebol-online.html': 'jogo-de-futebol-online',
  'public/libertadores-draft.html': 'libertadores-draft',
  'public/multiplayer-draft-game.html': 'multiplayer-draft-game',
  'public/multiplayer.html': 'multiplayer',
  'public/premier-league-draft.html': 'premier-league-draft',
  'public/simulador-do-brasileirao.html': 'simulador-do-brasileirao',
  'public/world-cup-draft.html': 'world-cup-draft',
  'public/es/draft-brasileirao.html': 'es-draft-brasileirao',
  'public/es/draft-copa-de-brasil.html': 'es-draft-copa-de-brasil',
  'public/es/draft-fa-cup.html': 'es-draft-fa-cup',
  'public/es/draft-libertadores.html': 'es-draft-libertadores',
  'public/es/draft-mundial.html': 'es-draft-mundial',
  'public/es/draft-premier-league.html': 'es-draft-premier-league',
  'public/es/juego-de-draft.html': 'es-juego-de-draft',
  'public/es/multijugador.html': 'es-multijugador',
}

function ctaUrls(path: string): URL[] {
  const html = readFileSync(resolve(root, path), 'utf8')
  return Array.from(html.matchAll(/<a class="cta" href="([^"]+)"/g), (match) =>
    new URL(match[1].replaceAll('&amp;', '&'), 'https://38zero.com.br'),
  )
}

describe('growth landing attribution', () => {
  it('keeps every playable CTA attributed with stable, low-cardinality fields', () => {
    expect(Object.keys(LANDINGS)).toHaveLength(30)

    for (const [path, sourcePage] of Object.entries(LANDINGS)) {
      const urls = ctaUrls(path)
      expect(urls, path).toHaveLength(2)
      for (const url of urls) {
        expect(url.searchParams.get('source_page'), path).toBe(sourcePage)
        expect(url.searchParams.get('entry_type'), path).toBe('seo_landing')
        expect(url.searchParams.get('content_id'), path).toMatch(/^(hero|body_end|hero_create|hero_try)$/)
        expect(url.pathname === '/multi' || url.searchParams.has('play'), path).toBe(true)
      }
    }
  })

  it('routes the three generic draft pages into the flagship World Cup game', () => {
    for (const path of [
      'public/football-draft-game.html',
      'public/jogo-de-draft-de-futebol.html',
      'public/es/juego-de-draft.html',
    ]) {
      expect(ctaUrls(path).map((url) => url.searchParams.get('play'))).toEqual(['world-cup', 'world-cup'])
    }
  })

  it('routes every Libertadores landing into the public Libertadores mode', () => {
    for (const path of [
      'public/draft-libertadores.html',
      'public/libertadores-draft.html',
      'public/es/draft-libertadores.html',
    ]) {
      expect(ctaUrls(path).map((url) => url.searchParams.get('play'))).toEqual(['libertadores', 'libertadores'])
    }
  })

  it('keeps public privacy disclosures aligned with the shipped Google tags', () => {
    const english = readFileSync(resolve(root, 'public/privacy-policy.html'), 'utf8').replace(/\s+/g, ' ')
    const portuguese = readFileSync(resolve(root, 'public/privacidade.html'), 'utf8').replace(/\s+/g, ' ')

    expect(english).toContain('Google Analytics 4 and the Google tag')
    expect(english).toContain('irreversible hash of the internal identifier')
    expect(english).toContain('native iOS/Android app does not load Google Analytics')
    expect(english).not.toContain('we do not load Google Analytics')
    expect(portuguese).toContain('Google Analytics 4 e a tag do Google')
    expect(portuguese).toContain('hash irreversível do identificador interno')
    expect(portuguese).not.toContain('não carregamos Google Analytics')
  })

  it('discloses the server PostHog events and that the opt-out covers them', () => {
    const english = readFileSync(resolve(root, 'public/privacy-policy.html'), 'utf8').replace(/\s+/g, ' ')
    const portuguese = readFileSync(resolve(root, 'public/privacidade.html'), 'utf8').replace(/\s+/g, ' ')

    // What supabase/functions/_shared/posthog.ts sends, and the profiles.analytics_opt_out gate.
    expect(english).toContain('the server itself sends PostHog the start, renewal and end of a membership')
    expect(english).toContain('division changes in the multiplayer series')
    expect(english).toContain('the game also saves the choice to the account')
    expect(english).toContain('the server stops sending PostHog the account events described above')
    expect(portuguese).toContain('o próprio servidor envia ao PostHog o início, a renovação e o fim da membresia')
    expect(portuguese).toContain('mudança de divisão nas séries do multiplayer')
    expect(portuguese).toContain('o jogo também grava a escolha na conta')
    expect(portuguese).toContain('o servidor deixa de enviar ao PostHog os eventos da conta descritos acima')
  })

  it('discloses the flags request: what it carries, that Android sends no identifier and an opt-out no request', () => {
    const english = readFileSync(resolve(root, 'public/privacy-policy.html'), 'utf8').replace(/\s+/g, ' ')
    const portuguese = readFileSync(resolve(root, 'public/privacidade.html'), 'utf8').replace(/\s+/g, ' ')

    // What src/remoteFlags.ts sends through /ingest/flags/ (functions/ingest).
    expect(english).toContain('the website and the app ask PostHog which version to show on your device')
    expect(english).toContain('the platform, the language, the kind of screen (phone or computer) and the same identifier as the events')
    expect(english).toContain('Your IP address is not passed on to PostHog in this request.')
    expect(english).toContain('In the Android app, the request carries no identifier.')
    expect(english).toContain('Anyone who turned usage statistics off does not make this request and sees the default screens.')
    expect(portuguese).toContain('o site e o app perguntam ao PostHog qual versão mostrar no seu aparelho')
    expect(portuguese).toContain('a plataforma, o idioma, o tipo de tela (celular ou computador) e o mesmo identificador dos eventos')
    expect(portuguese).toContain('O seu endereço IP não é repassado ao PostHog nesse pedido.')
    expect(portuguese).toContain('No app de Android, o pedido vai sem identificador.')
    expect(portuguese).toContain('Quem desligou as estatísticas de uso não faz esse pedido e vê as telas padrão.')
    // The Android sentence it qualifies is still there.
    expect(english).toContain('The Android app does not send events to PostHog.')
    expect(portuguese).toContain('O app de Android não envia eventos ao PostHog.')
  })

  it('discloses the server GA4 purchase, its hashed ids, and that the opt-out covers it', () => {
    const english = readFileSync(resolve(root, 'public/privacy-policy.html'), 'utf8').replace(/\s+/g, ' ')
    const portuguese = readFileSync(resolve(root, 'public/privacidade.html'), 'utf8').replace(/\s+/g, ' ')

    // What supabase/functions/_shared/ga4.ts sends, behind the same profiles.analytics_opt_out gate.
    expect(english).toContain('the 38-0 server also sends Google Analytics a purchase event (<code>purchase</code>)')
    expect(english).toContain('with the amount, currency, provider, payment method and plan cycle')
    expect(english).toContain('an account hash and a hash of the payment identifier')
    expect(english).toContain('The payment identifier itself is never sent to Google.')
    expect(english).toContain('and also stops sending Google the account\'s purchase event')
    expect(portuguese).toContain('o servidor do 38-0 também envia ao Google Analytics um evento de compra (<code>purchase</code>)')
    expect(portuguese).toContain('com o valor, a moeda, o provedor, a forma de pagamento e o ciclo do plano')
    expect(portuguese).toContain('um hash da conta e um hash do identificador do pagamento')
    expect(portuguese).toContain('O identificador do pagamento em si nunca é enviado ao Google.')
    expect(portuguese).toContain('e também deixa de enviar ao Google o evento de compra da conta')
    // The opt-out paragraph comes after the purchase it covers.
    expect(english.indexOf('also stops sending Google')).toBeGreaterThan(english.indexOf('a hash of the payment identifier'))
    expect(portuguese.indexOf('deixa de enviar ao Google')).toBeGreaterThan(portuguese.indexOf('hash do identificador do pagamento'))
  })
})

// PostHog on the static pages (issue #3). The snippet comes from scripts/static-posthog.mjs only.
describe('static pages PostHog snippet', () => {
  const read = (path: string) => readFileSync(resolve(root, path), 'utf8')

  it('lets the privacy pages stop a running PostHog on opt-out, without capturing the opt-out click', () => {
    for (const path of ['public/privacidade.html', 'public/privacy-policy.html']) {
      const html = read(path)
      expect(html, path).toMatch(/<button[^>]*class="[^"]*\bph-no-capture\b[^"]*"[^>]*id="analytics-opt-out"/)
      expect(html, path).toContain("window.dispatchEvent(new Event('38-0:analytics:opt-out'))")
    }
  })

  it('is on every public HTML page except the captcha bridge, exactly once, in <head>', () => {
    const pages = staticPagesWithPosthog()
    expect(pages).toHaveLength(38)
    expect(pages).toEqual(expect.arrayContaining(Object.keys(LANDINGS)))
    expect(staticPages()).toContain('public/captcha-bridge.html')
    expect(pages).not.toContain('public/captcha-bridge.html')

    for (const page of pages) {
      const html = read(page)
      expect(html.split(STATIC_POSTHOG_SNIPPET).length - 1, page).toBe(1)
      expect(html.indexOf(STATIC_POSTHOG_SNIPPET), page).toBeLessThan(html.indexOf('</head>'))
      expect(html.split(`src="${STATIC_POSTHOG_SCRIPT_PATH}"`).length - 1, page).toBe(1)
      // Both loaders are deferred; no static page bypasses the shared Google tag gate.
      expect(html.split('<script type="module" src="/google-tag.js"></script>').length - 1, page).toBe(1)
      expect(html, page).not.toContain('googletagmanager.com/gtag/js')
    }
  })

  it('stays out of the captcha bridge', () => {
    const html = read('public/captcha-bridge.html')
    expect(html).not.toContain(STATIC_POSTHOG_SCRIPT_PATH)
    expect(html).not.toMatch(/posthog/i)
  })

  it('matches the generator output (run `npm run static-posthog:sync` after changing it)', () => {
    expect(syncStaticPages()).toEqual([])
  })

  it('is a deferred module script that cannot block rendering or the LCP', () => {
    expect(STATIC_POSTHOG_SNIPPET).toMatch(/<script type="module" src="\/ph\.js"><\/script>/)
    expect(STATIC_POSTHOG_SNIPPET).not.toMatch(/\b(async|preload|modulepreload)\b/)
    for (const page of staticPagesWithPosthog()) {
      expect(read(page), page).not.toMatch(/rel="(?:module)?preload"[^>]*ph\.js/)
    }
    // The loader only waits; the SDK is a separate chunk imported on interaction or after 10 s.
    const loader = read('src/posthogStatic.ts')
    expect(loader).not.toMatch(/^import [^\n]*posthog-js/m)
    expect(loader).toContain("import('./posthogStaticSdk')")
    expect(loader).toContain('STATIC_LOAD_FALLBACK_DELAY_MS = 10_000')
  })

  it('never hardcodes a PostHog project key: the only key is VITE_POSTHOG_KEY at build time', () => {
    const files = [
      ...staticPages(),
      ...sourceFilesIn(resolve(root, 'src')).map((file) => relative(root, file)),
      'scripts/static-posthog.mjs',
      'functions/ingest/[[path]].ts',
    ]
    for (const file of files) {
      expect(read(file), file).not.toMatch(/phc_[A-Za-z0-9_-]{10,}/)
    }
    // dist is checked too: scripts/assert-production-env.mjs --dist rejects any phc_ key in dist
    // other than the configured VITE_POSTHOG_KEY (tests/productionEnvPreflight.test.ts).
    const { scripts } = JSON.parse(read('package.json'))
    expect(scripts.build).toBe('node scripts/build-career-dist.mjs')
    expect(read('scripts/build-career-dist.mjs')).toContain("run('npm', ['run', 'build:graph'], root)")
    expect(scripts['build:graph']).toMatch(/vite build && node scripts\/static-posthog\.mjs build && node scripts\/assert-production-env\.mjs --dist --allow-unconfigured$/)
  })
})

// GA4 treats the event parameters `source`, `medium`, `campaign`, `term`, and `content` as a
// traffic-source override. A custom event that sends one of them can silently rewrite the
// acquisition report for the session. Keep app-internal labels under other names (e.g. `surface`).
const RESERVED_TRAFFIC_PARAMS = ['source', 'medium', 'campaign', 'term', 'content']

function sourceFilesIn(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = resolve(dir, entry.name)
    if (entry.isDirectory()) return sourceFilesIn(path)
    return /\.tsx?$/.test(entry.name) ? [path] : []
  })
}

// Extracts the raw argument text of every trackEvent(...) call by tracking paren depth, so a
// call written across several lines is captured as one block instead of one line at a time.
function trackEventCallArgs(fileText: string): string[] {
  const marker = 'trackEvent('
  const calls: string[] = []
  let from = 0
  while (true) {
    const start = fileText.indexOf(marker, from)
    if (start === -1) break
    let depth = 1
    let i = start + marker.length
    while (i < fileText.length && depth > 0) {
      if (fileText[i] === '(') depth++
      else if (fileText[i] === ')') depth--
      i++
    }
    calls.push(fileText.slice(start + marker.length, i - 1))
    from = i
  }
  return calls
}

describe('GA4 reserved traffic-source parameter names', () => {
  it('never sends source, medium, campaign, term, or content as a trackEvent parameter key', () => {
    const colonForm = new RegExp(`\\b(${RESERVED_TRAFFIC_PARAMS.join('|')})\\s*:`, 'g')
    const shorthandForm = new RegExp(`[{,]\\s*(${RESERVED_TRAFFIC_PARAMS.join('|')})\\s*[,}]`, 'g')
    const violations: string[] = []

    for (const file of sourceFilesIn(resolve(root, 'src'))) {
      const relPath = relative(root, file)
      const text = readFileSync(file, 'utf8')
      for (const args of trackEventCallArgs(text)) {
        for (const match of args.matchAll(colonForm)) violations.push(`${relPath}: ${match[0].trim()}`)
        for (const match of args.matchAll(shorthandForm)) violations.push(`${relPath}: ${match[0].trim()}`)
      }
    }

    expect(violations).toEqual([])
  })
})
