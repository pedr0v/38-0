import { describe, expect, it } from 'vitest'
import { existsSync, readdirSync, readFileSync } from 'fs'
import { resolve } from 'path'
import {
  addEmailRefToBroadcastPayload,
  addUtmToBroadcastPayload,
  addUtmToHtml,
  EMAIL_REF_PATHS,
} from '../supabase/functions/_shared/emailLinks'
import type {
  EmailBroadcastBlock,
  EmailBroadcastPayload,
} from '../supabase/functions/_shared/emailBroadcast'

function hrefsOf(html: string): string[] {
  return [...html.matchAll(/href="([^"]*)"/g)].map((match) => match[1].replaceAll('&amp;', '&'))
}

function paragraphParts(block: EmailBroadcastBlock) {
  if (block.type !== 'paragraph') throw new Error('expected a paragraph block')
  return block.parts
}

const payload = (overrides: Partial<EmailBroadcastPayload> = {}): EmailBroadcastPayload => ({
  campaign: 'test-campaign-v1',
  from: '38-0 <naoresponda@38zero.com.br>',
  subject: 'Test campaign',
  blocks: [{ type: 'paragraph', parts: [{ text: 'Hello.' }] }, { type: 'cta' }],
  cta: { label: 'Jogar', url: 'https://38zero.com.br/' },
  audience: 'all',
  dryRun: true,
  page: 1,
  ...overrides,
})

describe('addUtmToHtml', () => {
  it('tags a link to an owned domain with UTM params and its position', () => {
    const html = '<p>Texto <a href="https://38zero.com.br/temporada">joga aqui</a></p>'
    const [href] = hrefsOf(addUtmToHtml(html, { campaign: 'launch-v1' }))
    const url = new URL(href)
    expect(url.origin + url.pathname).toBe('https://38zero.com.br/temporada')
    expect(Object.fromEntries(url.searchParams)).toEqual({
      utm_source: 'email',
      utm_medium: 'broadcast',
      utm_campaign: 'launch-v1',
      utm_content: 'link-1',
    })
  })

  it('leaves a link to an external host untouched', () => {
    const html = '<a href="https://apps.apple.com/br/app/id6797054356">App Store</a>'
    expect(addUtmToHtml(html, { campaign: 'launch-v1' })).toBe(html)
  })

  it('does not duplicate UTM params on a link that already has them', () => {
    const html =
      '<a href="https://38zero.com.br/benefits?lang=pt&amp;utm_source=email&amp;utm_medium=broadcast&amp;utm_campaign=2026-09-10-pix-membros-v1">Ver benefícios</a>'
    expect(addUtmToHtml(html, { campaign: 'launch-v1' })).toBe(html)
  })

  it('leaves a mailto link untouched', () => {
    const html = '<a href="mailto:pedro@38zero.com.br?subject=Ola">Fala comigo</a>'
    expect(addUtmToHtml(html, { campaign: 'launch-v1' })).toBe(html)
  })

  it('leaves the unsubscribe link untouched even on an owned domain', () => {
    const html = '<a href="https://38zero.com.br/functions/v1/email-unsubscribe?token=abc">cancelar</a>'
    expect(addUtmToHtml(html, { campaign: 'launch-v1' })).toBe(html)
  })

  it('matches a www-prefixed owned host the same as the bare domain', () => {
    const html = '<a href="https://www.38nil.fun/desafio">Jogar</a>'
    const [href] = hrefsOf(addUtmToHtml(html, { campaign: 'launch-v1' }))
    expect(new URL(href).searchParams.get('utm_campaign')).toBe('launch-v1')
  })

  it('numbers links by their order in the HTML, counting ineligible links too', () => {
    const html = [
      '<a href="https://apps.apple.com/app/id1">App Store</a>',
      '<a href="https://38zero.com.br/a">A</a>',
      '<a href="mailto:pedro@38zero.com.br">Email</a>',
      '<a href="https://8nil.fun/b">B</a>',
    ].join(' ')
    const hrefs = hrefsOf(addUtmToHtml(html, { campaign: 'launch-v1' }))
    expect(new URL(hrefs[1]).searchParams.get('utm_content')).toBe('link-2')
    expect(new URL(hrefs[3]).searchParams.get('utm_content')).toBe('link-4')
  })

  it('keeps an unchanged link byte-identical, including its original entity encoding', () => {
    const html = '<a href="https://apps.apple.com/app?ref=email&amp;lang=pt">App Store</a>'
    expect(addUtmToHtml(html, { campaign: 'launch-v1' })).toBe(html)
  })

  it('produces the same output for the same input', () => {
    const html = '<a href="https://38zero.com.br/temporada">joga aqui</a>'
    expect(addUtmToHtml(html, { campaign: 'launch-v1' }))
      .toBe(addUtmToHtml(html, { campaign: 'launch-v1' }))
  })

  it('does not add UTM params again when applied a second time', () => {
    const html = '<a href="https://38zero.com.br/temporada">joga aqui</a>'
    const once = addUtmToHtml(html, { campaign: 'launch-v1' })
    expect(addUtmToHtml(once, { campaign: 'launch-v1' })).toBe(once)
  })
})

describe('addUtmToBroadcastPayload', () => {
  it('tags eligible links in document order and skips the rest', () => {
    const source = payload({
      campaign: 'app-ios-v1',
      blocks: [
        { type: 'paragraph', parts: [{ text: 'Fala, craque!' }] },
        { type: 'cta' },
        {
          type: 'paragraph',
          parts: [
            { text: 'Manda um email pra ' },
            { text: 'pedro@38zero.com.br', href: 'mailto:pedro@38zero.com.br?subject=Ola' },
            { text: ' ou joga ' },
            { text: 'aqui', href: 'https://38zero.com.br/draft' },
          ],
        },
      ],
      cta: { label: 'Baixar', url: 'https://apps.apple.com/br/app/id6797054356' },
    })

    const { payload: tagged, rewrittenLinks } = addUtmToBroadcastPayload(source)

    // The CTA is first in document order but points at an external host, so it
    // stays untouched.
    expect(tagged.cta.url).toBe('https://apps.apple.com/br/app/id6797054356')

    const parts = paragraphParts(tagged.blocks[2])
    expect(parts[1].href).toBe('mailto:pedro@38zero.com.br?subject=Ola')

    const rewrittenUrl = new URL(parts[3].href as string)
    expect(rewrittenUrl.origin + rewrittenUrl.pathname).toBe('https://38zero.com.br/draft')
    expect(Object.fromEntries(rewrittenUrl.searchParams)).toEqual({
      utm_source: 'email',
      utm_medium: 'broadcast',
      utm_campaign: 'app-ios-v1',
      utm_content: 'link-3',
    })
    expect(rewrittenLinks).toEqual([rewrittenUrl.toString()])
  })

  it('does not count a paragraph part without a href toward the position', () => {
    const source = payload({
      campaign: 'no-op-v1',
      blocks: [
        { type: 'paragraph', parts: [{ text: 'Sem link aqui.' }, { text: 'Nem aqui.' }] },
        { type: 'cta' },
      ],
      cta: { url: 'https://38zero.com.br/', label: 'Jogar' },
    })
    const { payload: tagged } = addUtmToBroadcastPayload(source)
    expect(new URL(tagged.cta.url).searchParams.get('utm_content')).toBe('link-1')
  })

  it('does not duplicate UTM params already present on a payload link', () => {
    const existingUrl =
      'https://38zero.com.br/benefits?lang=pt&utm_source=email&utm_medium=broadcast&utm_campaign=2026-09-10-pix-membros-v1'
    const source = payload({
      campaign: '2026-09-10-pix-membros-v1',
      blocks: [{ type: 'cta' }],
      cta: { url: existingUrl, label: 'Ver benefícios' },
    })
    const { payload: tagged, rewrittenLinks } = addUtmToBroadcastPayload(source)
    expect(tagged.cta.url).toBe(existingUrl)
    expect(rewrittenLinks).toEqual([])
  })

  it('does not modify the input payload', () => {
    const source = payload({
      campaign: 'immutable-v1',
      blocks: [{ type: 'cta' }],
      cta: { url: 'https://38zero.com.br/', label: 'Jogar' },
    })
    const snapshot = JSON.parse(JSON.stringify(source))
    addUtmToBroadcastPayload(source)
    expect(source).toEqual(snapshot)
  })

  it.each([
    'https://38zero.com.br/',
    'https://www.38zero.com.br/',
    'https://38nil.fun/',
    'https://www.38nil.fun/',
    'https://8nil.fun/',
    'https://www.8nil.fun/',
  ])('tags a link on the owned domain %s', (url) => {
    const source = payload({
      campaign: 'multi-domain-v1',
      blocks: [{ type: 'cta' }],
      cta: { url, label: 'Jogar' },
    })
    const { payload: tagged } = addUtmToBroadcastPayload(source)
    expect(tagged.cta.url).not.toBe(url)
    expect(new URL(tagged.cta.url).searchParams.get('utm_source')).toBe('email')
  })
})

describe('addEmailRefToBroadcastPayload', () => {
  const TOKEN = '3f2b8c1e-5a47-4d09-9e1b-7c6d5e4f3a2b'
  const refOf = (href: string) => new URL(href).searchParams.get('email_ref')

  it('gives the token to the links that open the app, next to the UTM params', () => {
    const tagged = addUtmToBroadcastPayload(payload({
      blocks: [
        { type: 'paragraph', parts: [
          { text: 'Planos', href: 'https://38zero.com.br/benefits' },
          { text: ' e ' },
          { text: 'ranking', href: 'https://www.38zero.com.br/ranking/' },
        ] },
        { type: 'cta' },
      ],
      cta: { label: 'Jogar', url: 'https://38zero.com.br/?play=br-liga' },
    })).payload
    const { payload: result, rewrittenLinks } = addEmailRefToBroadcastPayload(tagged, TOKEN)

    const [benefits, , ranking] = paragraphParts(result.blocks[0])
    for (const href of [benefits.href!, ranking.href!, result.cta.url]) {
      expect(refOf(href), href).toBe(TOKEN)
      expect(new URL(href).searchParams.get('utm_source'), href).toBe('email')
      expect(new URL(href).searchParams.get('utm_medium'), href).toBe('broadcast')
    }
    expect(new URL(result.cta.url).searchParams.get('play')).toBe('br-liga')
    expect(rewrittenLinks).toEqual([benefits.href, ranking.href, result.cta.url])
    // The input is not modified: the campaign hash is computed on the payload without the token.
    expect(JSON.stringify(tagged)).not.toContain('email_ref')
  })

  it('never gives the token to a store, another site, a static page, mailto or plain http', () => {
    const hrefs = [
      'https://apps.apple.com/br/app/38-0/id6747000000',
      'https://play.google.com/store/apps/details?id=br.com.trintaeoitoazero',
      'https://discord.gg/38zero',
      'https://38zero.com.br.evil.example/benefits',
      'https://evil.example/?next=https://38zero.com.br/benefits',
      'https://38zero.com.br/sobre',
      'https://38zero.com.br/multiplayer',
      'https://38zero.com.br/jogo-de-draft-de-futebol',
      'https://38zero.com.br/descadastro?token=abc',
      'https://38zero.com.br/benefits/extra',
      'https://38zero.com.br/u/someone',
      'https://38zero.com.br/multi/ABCD',
      'http://38zero.com.br/benefits',
      'mailto:pedro@38zero.com.br',
    ]
    const { payload: result, rewrittenLinks } = addEmailRefToBroadcastPayload(payload({
      blocks: [
        { type: 'paragraph', parts: hrefs.map((href) => ({ text: 'link', href })) },
        { type: 'cta' },
      ],
      cta: { label: 'Baixar', url: 'https://apps.apple.com/br/app/38-0/id6747000000' },
    }), TOKEN)
    expect(paragraphParts(result.blocks[0]).map((part) => part.href)).toEqual(hrefs)
    expect(result.cta.url).toBe('https://apps.apple.com/br/app/38-0/id6747000000')
    expect(rewrittenLinks).toEqual([])
    expect(JSON.stringify(result)).not.toContain(TOKEN)
  })

  it('keeps a token the link already has and refuses a value that is not a token', () => {
    const own = 'https://38zero.com.br/benefits?email_ref=11111111-1111-4111-8111-111111111111'
    const { payload: result, rewrittenLinks } = addEmailRefToBroadcastPayload(payload({ cta: { label: 'x', url: own } }), TOKEN)
    expect(result.cta.url).toBe(own)
    expect(rewrittenLinks).toEqual([])
    for (const bad of ['', 'welcome', `${TOKEN}&next=1`, TOKEN.toUpperCase(), `${TOKEN} `]) {
      expect(() => addEmailRefToBroadcastPayload(payload(), bad), bad).toThrow('invalid-email-ref-token')
    }
  })

  it('rewrites the links of an approved HTML template and leaves its unsubscribe placeholder', () => {
    const html = [
      '<a href="https://38zero.com.br/?utm_source=email&amp;utm_medium=broadcast">Jogar</a>',
      '<a href="https://38zero.com.br/sobre">Sobre</a>',
      '<a href="{{unsubscribe_url}}">sair</a>',
    ].join('\n')
    const text = 'Jogar: https://38zero.com.br/?utm_source=email&utm_content=text\nSair: {{unsubscribe_url}}'
    const source = payload({ template: { html, text } })
    const { payload: result, rewrittenLinks } = addEmailRefToBroadcastPayload(source, TOKEN)
    expect(hrefsOf(result.template!.html)).toEqual([
      `https://38zero.com.br/?utm_source=email&utm_medium=broadcast&email_ref=${TOKEN}`,
      'https://38zero.com.br/sobre',
      '{{unsubscribe_url}}',
    ])
    expect(result.template!.html).toContain(`&amp;email_ref=${TOKEN}"`)
    // The text part carries the same token, written as text (no entities), and nothing else changes.
    expect(result.template!.text)
      .toBe(`Jogar: https://38zero.com.br/?utm_source=email&utm_content=text&email_ref=${TOKEN}\nSair: {{unsubscribe_url}}`)
    // The dry run counts the links of the HTML; the text part repeats them.
    expect(rewrittenLinks).toHaveLength(1)
    // A template email renders from the template alone: its blocks and CTA stay as written.
    expect(result.cta.url).toBe('https://38zero.com.br/')
    // The input is not modified: the campaign hash is computed on the template without the token.
    expect(source.template).toEqual({ html, text })
  })

  it('gives the token to the app links of a template text part, and to nothing else there', () => {
    const html = '<a href="{{unsubscribe_url}}">sair</a>'
    const withToken = (text: string) =>
      addEmailRefToBroadcastPayload(payload({ template: { html, text: `${text}\nSair: {{unsubscribe_url}}` } }), TOKEN)
        .payload.template!.text.split('\nSair: ')[0]

    // The address ends where the sentence punctuation starts, and the punctuation stays.
    expect(withToken('Veja em https://38zero.com.br/benefits?lang=en.'))
      .toBe(`Veja em https://38zero.com.br/benefits?lang=en&email_ref=${TOKEN}.`)
    expect(withToken('Planos (https://38zero.com.br/benefits), ranking: https://www.38zero.com.br/ranking/!'))
      .toBe(`Planos (https://38zero.com.br/benefits?email_ref=${TOKEN}), ranking: https://www.38zero.com.br/ranking/?email_ref=${TOKEN}!`)
    expect(withToken('<https://38zero.com.br/benefits>')).toBe(`<https://38zero.com.br/benefits?email_ref=${TOKEN}>`)
    // Two links on a line, and a link at the very end of the text.
    expect(withToken('https://38zero.com.br/multi https://38zero.com.br/ligas'))
      .toBe(`https://38zero.com.br/multi?email_ref=${TOKEN} https://38zero.com.br/ligas?email_ref=${TOKEN}`)

    // The same rule as an href: only our app, over https, on a page that removes the token.
    const untouched = [
      'Loja: https://apps.apple.com/br/app/38-0/id6747000000',
      'Sobre: https://38zero.com.br/sobre',
      'Sair: https://38zero.com.br/descadastro?token=abc',
      'Outro: https://38zero.com.br.evil.example/benefits',
      'Outro: https://evil.example/?next=https://38zero.com.br/benefits',
      'Sala: https://38zero.com.br/multi/ABCD',
      'Sem TLS: http://38zero.com.br/benefits',
      'Contato: pedro@38zero.com.br',
      'Ja tem: https://38zero.com.br/benefits?email_ref=11111111-1111-4111-8111-111111111111',
      'Sem link nenhum.',
    ]
    for (const text of untouched) {
      expect(withToken(text), text).toBe(text)
      expect(withToken(text), text).not.toContain(TOKEN)
    }
  })

  it('lists only pages the app serves, never a static page', () => {
    const root = resolve(__dirname, '..')
    const app = ['src/App.tsx', 'src/appUrls.ts'].map((file) => readFileSync(resolve(root, file), 'utf8')).join('\n')
    const staticPages = new Set(
      readdirSync(resolve(root, 'public')).filter((name) => name.endsWith('.html')).map((name) => `/${name.slice(0, -5)}`),
    )
    expect(EMAIL_REF_PATHS).toContain('/')
    for (const path of EMAIL_REF_PATHS) {
      if (path === '/') continue
      // The app router (screenFromUrl) names the path, and no static file answers for it before
      // the app shell.
      expect(app, path).toContain(`if (path === '${path}'`)
      expect(staticPages.has(path), path).toBe(false)
      expect(existsSync(resolve(root, 'public', path.slice(1))), path).toBe(false)
    }
    // Nor does a guide page the build writes into dist/ (scripts/site-content*).
    const guideSources = [
      'scripts/site-content.mjs',
      ...readdirSync(resolve(root, 'scripts/site-content')).filter((name) => name.endsWith('.mjs')).map((name) => `scripts/site-content/${name}`),
    ].map((file) => readFileSync(resolve(root, file), 'utf8')).join('\n')
    const guideSlugs = new Set([...guideSources.matchAll(/slug:\s*'([^']+)'/g)].map((match) => `/${match[1]}`))
    expect(guideSlugs.size).toBeGreaterThan(3)
    for (const path of EMAIL_REF_PATHS) expect(guideSlugs.has(path), path).toBe(false)
  })
})
