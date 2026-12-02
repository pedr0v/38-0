// Per-host document head, shared by functions/_middleware.ts (the app shell) and
// functions/_share-document.ts (the /d/<id> and /s/<code> short links). One bundle serves three
// hosts, so the edge rewrites the static <head> of index.html per Host. JS-less crawlers (social
// unfurlers, Bing) read this HTML. The underscore prefix keeps this file out of Pages routing.
import type { Lang } from '../src/i18n'
import { EN_NOSCRIPT_HTML, EN_SHELL_COPY, EN_STRUCTURED_DATA } from './_home-static.generated'

export interface HostProfile {
  origin: string
  lang: string // <html lang>
  uiLang: Lang // language of the edge-rendered preview text
  ogLocale: string
  title: string
  desc: string
  siteName: string
  ogImage: string // per-domain social card under public/ (og-pt / og-en / og-wc)
  hreflang: { hreflang: string; href: string }[]
}

// The values the head rewrite writes. genericDocumentMeta() gives the plain app shell; a share
// link overrides title, description, url, canonical, image and robots.
export interface DocumentMeta {
  title: string
  description: string
  url: string // og:url
  canonical: string
  image: string // absolute og:image / twitter:image URL
  robots?: string // omitted = keep the static index.html value
}

export function profileFor(host: string): HostProfile {
  // Standalone World Cup property — its own cluster, no hreflang link to the 38 domains.
  if (/(^|\.)8nil\.fun$/i.test(host)) {
    return {
      origin: 'https://8nil.fun', lang: 'en', uiLang: 'en', ogLocale: 'en', siteName: '38-0', ogImage: 'og-wc.png',
      title: '38-0 — World Cup Simulator | Draft a Legends XI',
      desc: 'Draft football legends from classic national teams plus a 2026 edition, then simulate the tournament to the final. Free World Cup simulator in your browser, no install.',
      hreflang: [
        { hreflang: 'en', href: 'https://8nil.fun/' },
        { hreflang: 'x-default', href: 'https://8nil.fun/' },
      ],
    }
  }
  // Brazilian site — Portuguese.
  if (/(^|\.)38zero\.com\.br$/i.test(host)) {
    return {
      origin: 'https://38zero.com.br', lang: 'pt-BR', uiLang: 'pt', ogLocale: 'pt_BR', siteName: '38-0', ogImage: 'og-pt.png',
      title: '38-0 — Jogo de Draft e Simulação de Futebol | A Campanha Perfeita',
      desc: '38-0, o jogo do 38 a 0: faça o draft de elencos históricos e simule uma temporada ou copa inteira — Brasileirão, Premier League, Copa do Brasil, FA Cup e simulador da Copa do Mundo. Grátis, no navegador.',
      hreflang: [
        { hreflang: 'pt-br', href: 'https://38zero.com.br/' },
        { hreflang: 'en', href: 'https://38nil.fun/' },
        { hreflang: 'x-default', href: 'https://38nil.fun/' },
      ],
    }
  }
  // Default = 38nil.fun (English league game).
  return {
    origin: 'https://38nil.fun', lang: 'en', uiLang: 'en', ogLocale: 'en', siteName: '38-0', ogImage: 'og-en.png',
    title: '38-0 — Football Draft Game | The Perfect Unbeaten Season',
    desc: 'Draft a legends XI and try to go the whole season unbeaten — an Invincibles-style challenge across the Premier League, Brasileirão, World Cup and cups. Free football draft game, in your browser.',
    hreflang: [
      { hreflang: 'pt-br', href: 'https://38zero.com.br/' },
      { hreflang: 'en', href: 'https://38nil.fun/' },
      { hreflang: 'x-default', href: 'https://38nil.fun/' },
    ],
  }
}

export function genericDocumentMeta(p: HostProfile): DocumentMeta {
  return {
    title: p.title,
    description: p.desc,
    url: `${p.origin}/`,
    canonical: `${p.origin}/`,
    image: `${p.origin}/${p.ogImage}`,
  }
}

// Rewrites the static <head> for one host. HTMLRewriter escapes every attribute and text value.
export function rewriteDocumentHead(res: Response, p: HostProfile, meta: DocumentMeta): Response {
  const hreflangTags = p.hreflang
    .map((h) => `<link rel="alternate" hreflang="${h.hreflang}" href="${h.href}" />`)
    .join('')

  let rewriter = new HTMLRewriter()
    .on('html', { element(e) { e.setAttribute('lang', p.lang) } })
    .on('title', { element(e) { e.setInnerContent(meta.title) } })
    .on('link[rel="canonical"]', { element(e) { e.setAttribute('href', meta.canonical) } })
    .on('meta[name="description"]', { element(e) { e.setAttribute('content', meta.description) } })
    .on('meta[property="og:url"]', { element(e) { e.setAttribute('content', meta.url) } })
    .on('meta[property="og:image"]', { element(e) { e.setAttribute('content', meta.image) } })
    .on('meta[property="og:site_name"]', { element(e) { e.setAttribute('content', p.siteName) } })
    .on('meta[property="og:title"]', { element(e) { e.setAttribute('content', meta.title) } })
    .on('meta[property="og:description"]', { element(e) { e.setAttribute('content', meta.description) } })
    .on('meta[property="og:locale"]', { element(e) { e.setAttribute('content', p.ogLocale) } })
    .on('meta[name="twitter:image"]', { element(e) { e.setAttribute('content', meta.image) } })
    .on('meta[name="twitter:title"]', { element(e) { e.setAttribute('content', meta.title) } })
    .on('meta[name="twitter:description"]', { element(e) { e.setAttribute('content', meta.description) } })
    // Drop the static hreflang set, then inject the per-Host one into <head>.
    .on('link[rel="alternate"]', { element(e) { e.remove() } })
    .on('head', { element(e) { e.append(hreflangTags, { html: true }) } })
  const robots = meta.robots
  if (robots) rewriter = rewriter.on('meta[name="robots"]', { element(e) { e.setAttribute('content', robots) } })
  if (p.uiLang === 'en') rewriter = withEnglishBody(rewriter, p)
  return rewriter.transform(res)
}

// index.html is written in Portuguese: the first-paint shell, the <noscript> introduction and the
// structured data. The inline script translates the shell in the browser, but a reader without
// JavaScript (a crawler, a link preview) would get Portuguese text on the English hosts. The
// English copy comes from scripts/site-content.mjs (functions/_home-static.generated.ts).
function withEnglishBody(rewriter: HTMLRewriter, p: HostProfile): HTMLRewriter {
  let next = rewriter
    .on('noscript[data-home-intro]', { element(e) { e.setInnerContent(EN_NOSCRIPT_HTML, { html: true }) } })
    .on('script[type="application/ld+json"]', {
      element(e) { e.setInnerContent(EN_STRUCTURED_DATA.replaceAll('https://38nil.fun', p.origin), { html: true }) },
    })
  for (const [key, text] of Object.entries(EN_SHELL_COPY)) {
    next = next
      .on(`[data-shell-text="${key}"]`, { element(e) { e.setInnerContent(text) } })
      .on(`[data-shell-aria-label="${key}"]`, { element(e) { e.setAttribute('aria-label', text) } })
  }
  return next
}
