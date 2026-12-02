// @vitest-environment jsdom
import { readFileSync } from 'fs'
import { resolve } from 'path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { unsubscribeEndpoint, unsubscribePage, unsubscribePageHtml } from '../vite.unsubscribe-page'

const root = resolve(__dirname, '..')
const template = readFileSync(resolve(root, 'scripts/unsubscribe-page/descadastro.html'), 'utf8')
const SUPABASE_URL = 'https://project.supabase.co'
const ENDPOINT = `${SUPABASE_URL}/functions/v1/email-unsubscribe`
const TOKEN = 'eyJ1c2VySWQiOiJ1In0.c2lnbmF0dXJl'

/** Loads the built page at an address and runs its script, as a browser would. */
function open(search: string, options: { language?: string; supabaseUrl?: string } = {}) {
  const html = unsubscribePageHtml(template, options.supabaseUrl ?? SUPABASE_URL)
  const parsed = new DOMParser().parseFromString(html, 'text/html')
  history.replaceState(null, '', `/descadastro${search}`)
  Object.defineProperty(navigator, 'language', { value: options.language ?? 'pt-BR', configurable: true })
  document.documentElement.lang = parsed.documentElement.lang
  document.title = parsed.title
  document.body.innerHTML = parsed.body.innerHTML
  for (const attribute of [...parsed.body.attributes]) document.body.setAttribute(attribute.name, attribute.value)
  const script = [...parsed.querySelectorAll('script')].map((node) => node.textContent ?? '').join('\n')
  new Function(script)()
  const text = (id: string) => document.getElementById(id)?.textContent ?? ''
  return {
    title: () => text('title'),
    body: () => text('body'),
    note: () => document.getElementById('note') as HTMLElement,
    error: () => document.getElementById('error') as HTMLElement,
    button: () => document.getElementById('confirm') as HTMLButtonElement,
  }
}

function fetchAnswering(status: number) {
  const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(
    async () => new Response(status === 200 ? '{"ok":true}' : '{"ok":false}', { status }),
  )
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

afterEach(() => {
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

describe('unsubscribe page', () => {
  it('asks for one confirmation and writes nothing until the reader confirms', () => {
    const fetchMock = fetchAnswering(200)
    const page = open(`?token=${TOKEN}&lang=pt`)

    expect(page.title()).toBe('Sair da lista de e-mails')
    expect(page.body()).toBe('Confirme abaixo e o 38-0 para de enviar e-mails para esta conta: novidades, ofertas e lembretes.')
    expect(page.note().textContent).toBe('O código de acesso para entrar na sua conta continua chegando quando você pedir.')
    expect(page.button().hidden).toBe(false)
    expect(page.button().textContent).toBe('Confirmar descadastro')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('takes the token out of the address before anything else can read it', () => {
    fetchAnswering(200)
    open(`?token=${TOKEN}&lang=pt`)
    expect(location.pathname).toBe('/descadastro')
    expect(location.search).toBe('?lang=pt')
    expect(location.href).not.toContain(TOKEN)
  })

  it('confirms with the same POST a mailbox provider sends and then says it is done', async () => {
    const fetchMock = fetchAnswering(200)
    const page = open(`?token=${TOKEN}&lang=pt`)
    page.button().click()
    expect(page.button().disabled).toBe(true)
    page.button().click()

    await vi.waitFor(() => expect(page.title()).toBe('Pronto, você saiu da lista'))
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe(`${ENDPOINT}?token=${TOKEN}&lang=pt`)
    expect(init).toMatchObject({
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'List-Unsubscribe=One-Click',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
    })
    expect(page.body()).toBe('Não vamos mais enviar e-mails para esta conta. O código de acesso continua chegando quando você pedir.')
    expect(page.button().hidden).toBe(true)
    expect(page.note().hidden).toBe(true)
  })

  it('lets the reader try again when the request fails', async () => {
    const fetchMock = fetchAnswering(500)
    const page = open(`?token=${TOKEN}&lang=pt`)
    page.button().click()

    await vi.waitFor(() => expect(page.error().hidden).toBe(false))
    expect(page.error().textContent).toBe('Não deu para concluir agora. Tente de novo em instantes.')
    expect(page.button().disabled).toBe(false)
    expect(page.button().textContent).toBe('Confirmar descadastro')
    expect(page.title()).toBe('Sair da lista de e-mails')

    fetchMock.mockResolvedValueOnce(new Response('{"ok":true}', { status: 200 }))
    page.button().click()
    await vi.waitFor(() => expect(page.title()).toBe('Pronto, você saiu da lista'))
    expect(page.error().hidden).toBe(true)

    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('offline') }))
    const offline = open(`?token=${TOKEN}&lang=pt`)
    offline.button().click()
    await vi.waitFor(() => expect(offline.error().hidden).toBe(false))
  })

  it('says the link is not valid when the function refuses the token', async () => {
    fetchAnswering(400)
    const page = open(`?token=${TOKEN}&lang=pt`)
    page.button().click()
    await vi.waitFor(() => expect(page.title()).toBe('Este link não é válido'))
    expect(page.body()).toContain('pedro@38zero.com.br')
    expect(page.button().hidden).toBe(true)
  })

  it('shows no button for a missing or malformed token, or without the function URL', () => {
    const fetchMock = fetchAnswering(200)
    for (const search of ['', '?lang=pt', '?token=', '?token=abc', '?token=%3Cscript%3E.x', '?token=a.b.c']) {
      const page = open(search)
      expect(page.title(), search).toBe('Este link não é válido')
      expect(page.button().hidden, search).toBe(true)
    }
    const noEndpoint = open(`?token=${TOKEN}`, { supabaseUrl: '' })
    expect(noEndpoint.title()).toBe('Este link não é válido')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('speaks the three languages with their accents', async () => {
    fetchAnswering(200)
    const english = open(`?token=${TOKEN}&lang=en`)
    expect(document.documentElement.lang).toBe('en')
    expect(document.title).toBe('Unsubscribe — 38-0')
    expect(english.title()).toBe('Unsubscribe from 38-0 emails')
    expect(english.button().textContent).toBe('Confirm unsubscribe')
    english.button().click()
    await vi.waitFor(() => expect(english.title()).toBe('Done, you are unsubscribed'))

    const spanish = open(`?token=${TOKEN}&lang=es`)
    expect(document.documentElement.lang).toBe('es')
    expect(spanish.title()).toBe('Salir de la lista de correos')
    expect(spanish.note().textContent).toBe('El código de acceso para entrar en tu cuenta sigue llegando cuando lo pidas.')
    expect(spanish.button().textContent).toBe('Confirmar la baja')
    expect(open('?lang=es').title()).toBe('Este enlace no es válido')

    // No language in the link: the browser decides, and Portuguese is the fallback.
    expect(open(`?token=${TOKEN}`, { language: 'es-AR' }).title()).toBe('Salir de la lista de correos')
    expect(open(`?token=${TOKEN}`, { language: 'en-US' }).title()).toBe('Unsubscribe from 38-0 emails')
    expect(open(`?token=${TOKEN}`, { language: 'fr-FR' }).title()).toBe('Sair da lista de e-mails')
    expect(open(`?token=${TOKEN}&lang=xx`, { language: 'pt-BR' }).title()).toBe('Sair da lista de e-mails')
    for (const odd of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) {
      expect(open(`?token=${TOKEN}&lang=${odd}`, { language: 'pt-BR' }).title(), odd).toBe('Sair da lista de e-mails')
      expect(location.search).toBe('?lang=pt')
    }
    expect(document.documentElement.lang).toBe('pt-BR')
  })

  it('writes every Portuguese word with its accent', () => {
    const portuguese = template.slice(template.indexOf('pt: {'), template.indexOf('en: {'))
    for (const word of ['você', 'Não', 'código', 'válido', 'possível', 'instantes', 'Descadastro']) expect(portuguese).toContain(word)
    for (const bare of ['Voce', 'Nao ', 'codigo', 'valido', 'possivel', 'recuperacao']) expect(template).not.toContain(bare)
    const spanish = template.slice(template.indexOf('es: {'), template.indexOf('var params'))
    for (const word of ['código', 'válido', 'Inténtalo', 'más']) expect(spanish).toContain(word)
  })

  it('is a page with no analytics, no app shell and no indexing', () => {
    expect(template).toContain('<meta name="robots" content="noindex, nofollow" />')
    expect(template).toContain('<meta name="referrer" content="no-referrer" />')
    for (const tracker of ['gtag', 'googletagmanager', 'posthog', '/ph.js', 'adsbygoogle', 'type="module"']) {
      expect(template, tracker).not.toContain(tracker)
    }
  })
})

describe('unsubscribe page build', () => {
  it('writes the function URL of the configured project into the page', () => {
    expect(unsubscribeEndpoint('https://project.supabase.co/')).toBe(ENDPOINT)
    const html = unsubscribePageHtml(template, SUPABASE_URL)
    expect(html).toContain(`<body data-endpoint="${ENDPOINT}">`)
    expect(html).not.toContain('{{')
    expect(unsubscribePageHtml(template, 'https://x.co/"><script>')).toContain('data-endpoint="https://x.co/&quot;>&lt;script>/functions/v1/email-unsubscribe"')
    expect(() => unsubscribePageHtml('<body></body>', SUPABASE_URL)).toThrow('placeholder')
  })

  it('emits descadastro.html in the web build and nothing in the app build', () => {
    const emitted: { fileName?: string; source?: unknown }[] = []
    const context = { emitFile: (file: { fileName?: string; source?: unknown }) => { emitted.push(file); return '' }, warn: vi.fn() }
    const run = (plugin: ReturnType<typeof unsubscribePage>) => {
      ;(plugin.configResolved as unknown as (config: { root: string }) => void)({ root })
      ;(plugin.generateBundle as unknown as (this: typeof context) => void).call(context)
    }
    run(unsubscribePage(false, SUPABASE_URL))
    expect(emitted).toEqual([])
    run(unsubscribePage(true, undefined))
    expect(emitted).toEqual([])
    expect(context.warn).toHaveBeenCalledTimes(1)
    run(unsubscribePage(true, SUPABASE_URL))
    expect(emitted).toHaveLength(1)
    expect(emitted[0].fileName).toBe('descadastro.html')
    expect(String(emitted[0].source)).toContain(`data-endpoint="${ENDPOINT}"`)
  })

  it('is registered in the Vite config and stays out of the Functions routes and the sitemap', () => {
    const config = readFileSync(resolve(root, 'vite.config.ts'), 'utf8')
    expect(config).toContain('unsubscribePage(!nativeBuild, env.VITE_SUPABASE_URL)')
    expect(readFileSync(resolve(root, 'public/_routes.json'), 'utf8')).not.toContain('descadastro')
    expect(readFileSync(resolve(root, 'public/sitemap.xml'), 'utf8')).not.toContain('descadastro')
    // The site CSP lets the page reach the function and run its inline script.
    const headers = readFileSync(resolve(root, 'public/_headers'), 'utf8')
    expect(headers).toMatch(/connect-src [^;]*https:\/\/\*\.supabase\.co/)
    expect(headers).toMatch(/script-src [^;]*'unsafe-inline'/)
  })
})

describe('unsubscribe page with enlarged text', () => {
  const css = (template.match(/<style>([\s\S]*?)<\/style>/)?.[1] ?? '').replace(/\/\*[\s\S]*?\*\//g, '')
  /** The declarations of the one rule with this selector. */
  function rule(selector: string): Record<string, string> {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const blocks = [...css.matchAll(new RegExp(`(?:^|[}\\s])${escaped}\\s*\\{([^}]*)\\}`, 'g'))]
    if (blocks.length !== 1) throw new Error(`${blocks.length} rules for "${selector}"`)
    return Object.fromEntries(blocks[0][1].split(';').map((line) => line.trim()).filter(Boolean).map((line) => {
      const colon = line.indexOf(':')
      return [line.slice(0, colon).trim(), line.slice(colon + 1).trim()]
    }))
  }
  /** A px length, the fit-to-width calc of the title or a clamp of them, in px. */
  function lengthAt(value: string, viewport: number): number {
    const clamp = value.match(/^clamp\((.+?), (.+), (.+?)\)$/)
    if (clamp) return Math.min(Math.max(lengthAt(clamp[1], viewport), lengthAt(clamp[2], viewport)), lengthAt(clamp[3], viewport))
    const fit = value.match(/^calc\(\(100vw - ([\d.]+)px\) \/ ([\d.]+)\)$/)
    if (fit) return (viewport - Number(fit[1])) / Number(fit[2])
    const px = value.match(/^([\d.]+)px$/)
    if (!px) throw new Error(`Unsupported length: ${value}`)
    return Number(px[1])
  }
  // The advance of the Anton glyphs of the titles, in font units of 2048 per em
  // (public/fonts/anton-latin.woff2). The browser kerns a word up to 0.02em tighter.
  const ANTON_ADVANCE: Record<string, number> = {
    A: 994, B: 980, C: 971, D: 1010, E: 843, F: 817, H: 1022, I: 464, K: 967, L: 814, M: 1528, N: 1020, O: 996,
    P: 967, R: 976, S: 945, T: 810, U: 970, V: 961, Y: 914, Á: 994, Ã: 994, É: 843, Ê: 843,
    0: 1012, 3: 1012, 8: 1012, ',': 484, '-': 637,
  }
  /** The width of an uppercase Anton word in em, with the letter-spacing of the title. */
  function titleWordWidth(word: string, letterSpacing: number): number {
    return [...word.toUpperCase()].reduce((sum, glyph) => {
      if (!(glyph in ANTON_ADVANCE)) throw new Error(`No Anton advance for "${glyph}": read it from the font file and add it.`)
      return sum + ANTON_ADVANCE[glyph] / 2048 + letterSpacing
    }, 0)
  }
  /** Every title the page can show, in the three languages. A hyphen is a place to break. */
  const titles = [...template.matchAll(/\b(?:title|doneTitle|invalidTitle): '([^']+)'/g)].map((match) => match[1])
  const words = [...new Set(titles.flatMap((title) => title.split(/\s+|(?<=-)/)))]

  it('breaks a word wider than the column instead of letting it leave the page', () => {
    // Inherited by the title, the texts, the button and the links; nothing turns it off.
    expect(rule('body')['overflow-wrap']).toBe('anywhere')
    expect(css.match(/overflow-wrap/g)).toHaveLength(1)
    expect(css).not.toMatch(/white-space\s*:|word-break\s*:|overflow(-x)?\s*:\s*hidden/)
  })

  it('keeps every word of every title whole with the text at 200%, from a 320px phone up', () => {
    expect(titles).toHaveLength(9)
    const h1 = rule('h1')
    expect(h1['font-family']).toContain('Anton')
    expect(h1['text-transform']).toBe('uppercase')
    const letterSpacing = Number(h1['letter-spacing'].replace(/em$/, ''))
    expect(letterSpacing).toBe(0.01)
    const side = Number(rule('.wrap').padding.split(' ')[1].replace(/px$/, ''))
    const maxColumn = Number(rule('.wrap')['max-width'].replace(/px$/, ''))
    expect([side, maxColumn]).toEqual([22, 620])

    const longest = Math.max(...words.map((word) => titleWordWidth(word, letterSpacing)))
    expect(titleWordWidth('unsubscribed', letterSpacing)).toBe(longest)
    const broken: string[] = []
    for (let viewport = 320; viewport <= 1440; viewport += 2) {
      const column = Math.min(viewport, maxColumn) - 2 * side
      const fontSize = lengthAt(h1['font-size'], viewport)
      expect(fontSize, `title size at ${viewport}px`).toBeGreaterThanOrEqual(22)
      expect(fontSize, `title size at ${viewport}px`).toBeLessThanOrEqual(32)
      for (const word of words) {
        if (titleWordWidth(word, letterSpacing) * fontSize * 2 > column) broken.push(`${word} at ${viewport}px`)
      }
    }
    expect(broken).toEqual([])
    // The size the page was drawn with is back as soon as the longest word allows it.
    expect(lengthAt(h1['font-size'], 408)).toBe(32)
    expect(lengthAt(h1['font-size'], 1280)).toBe(32)
  })
})
