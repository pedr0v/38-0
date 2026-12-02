// The Black Friday 2026 email (card t_1887f984): six payloads in campaigns/black-friday-2026, the
// offer and the last-call reminder in Portuguese, English and Spanish. They are sent by the lead
// after a dry run; these tests keep what they say equal to what the server sells.
import { readFileSync } from 'fs'
import { resolve } from 'path'
import { describe, expect, it } from 'vitest'

import {
  BLACK_FRIDAY_EMAIL_FACTS,
  BLACK_FRIDAY_EMAIL_KINDS,
  BLACK_FRIDAY_EMAIL_LANGUAGES,
  blackFridayCampaignId,
  blackFridayPayloadFile,
  blackFridayPayloadJson,
} from '../campaigns/black-friday-2026/build.mjs'
import { BR_CHECKOUT_PLANS } from '../supabase/functions/_shared/brPlans'
import {
  emailBroadcastSender,
  parseEmailBroadcastPayload,
  renderEmailBroadcast,
  type EmailBroadcastPayload,
} from '../supabase/functions/_shared/emailBroadcast'
import { addEmailRefToBroadcastPayload, addUtmToBroadcastPayload } from '../supabase/functions/_shared/emailLinks'
import { EMAIL_REPLY_TO } from '../supabase/functions/_shared/emailSender'
import { EMAIL_MEMBER_FACTS } from '../supabase/functions/_shared/emailTemplates'

const rootDir = resolve(__dirname, '..')
const read = (path: string) => readFileSync(resolve(rootDir, path), 'utf8')

type Kind = 'oferta' | 'lembrete'
type Language = 'pt' | 'en' | 'es'
const KINDS = BLACK_FRIDAY_EMAIL_KINDS as Kind[]
const LANGUAGES = BLACK_FRIDAY_EMAIL_LANGUAGES as Language[]
const FACTS = BLACK_FRIDAY_EMAIL_FACTS
const cases = KINDS.flatMap((kind) => LANGUAGES.map((language) => [kind, language] as const))

const fileOf = (kind: Kind, language: Language) => `campaigns/black-friday-2026/${blackFridayPayloadFile(kind, language)}`
const rawPayload = (kind: Kind, language: Language) => JSON.parse(read(fileOf(kind, language))) as Record<string, unknown>
/** The payload as the function hashes it: parsed, then tagged with UTM. */
const payloadOf = (kind: Kind, language: Language): EmailBroadcastPayload =>
  addUtmToBroadcastPayload(parseEmailBroadcastPayload(rawPayload(kind, language))).payload

const TOKEN = '11111111-2222-4333-8444-555555555555'
const UNSUBSCRIBE = 'https://38zero.com.br/descadastro?token=t.s&lang=pt'
/** One recipient's email: token on the links, unsubscribe link in place. */
function emailOf(kind: Kind, language: Language) {
  const tracked = addEmailRefToBroadcastPayload(payloadOf(kind, language), TOKEN)
  return { ...renderEmailBroadcast(tracked.payload, UNSUBSCRIBE), emailRefLinks: tracked.rewrittenLinks }
}

/** Everything a reader sees: the subject, the preview line, the HTML body and the text part. */
function readerText(kind: Kind, language: Language): string {
  const payload = payloadOf(kind, language)
  const rendered = emailOf(kind, language)
  const body = rendered.html
    .replace(/<style[\s\S]*?<\/style>/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replaceAll('&nbsp;', ' ').replaceAll('&amp;', '&').replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&quot;', '"')
    .replace(/\s+/g, ' ')
  // The links of the text part are not prose: a utm value is not a price.
  const text = rendered.text.replace(/https?:\/\/\S+/g, ' ')
  return [payload.subject, payload.previewText ?? '', body, text].join('\n')
}

const hrefs = (html: string) => [...html.matchAll(/href="([^"]*)"/g)].map((match) => match[1].replaceAll('&amp;', '&'))

describe('Black Friday 2026 email: the six payloads', () => {
  it('commits what the builder builds, one file per kind and language', () => {
    expect(KINDS).toEqual(['oferta', 'lembrete'])
    expect(LANGUAGES).toEqual(['pt', 'en', 'es'])
    for (const [kind, language] of cases) {
      // A difference means the copy was edited by hand or the builder was not run:
      // `node campaigns/black-friday-2026/build.mjs`.
      expect(read(fileOf(kind, language)), fileOf(kind, language)).toBe(blackFridayPayloadJson(kind, language))
    }
  })

  it('is accepted by the engine as a dry run, with no sender of its own', () => {
    const ids = new Set<string>()
    for (const [kind, language] of cases) {
      const raw = rawPayload(kind, language)
      const payload = parseEmailBroadcastPayload(raw)
      expect(payload.dryRun, fileOf(kind, language)).toBe(true)
      expect(raw.dryRun).toBe(true)
      expect(payload.page).toBe(1)
      expect(payload.language).toBe(language)
      expect(payload.campaign).toBe(blackFridayCampaignId(kind, language))
      // The engine names the sender: the address of the language on the sending domain.
      expect(raw).not.toHaveProperty('from')
      expect(emailBroadcastSender(payload)).toBe(language === 'pt' ? '38-0 <naoresponda@38zero.com.br>' : '38-0 <noreply@38zero.com.br>')
      expect(emailBroadcastSender(payload, 'news.38zero.com.br'))
        .toBe(language === 'pt' ? '38-0 <naoresponda@news.38zero.com.br>' : '38-0 <noreply@news.38zero.com.br>')
      ids.add(payload.campaign)
    }
    expect(ids.size).toBe(6)
    expect([...ids].sort()).toEqual([
      'black-friday-2026-en', 'black-friday-2026-es', 'black-friday-2026-pt',
      'black-friday-2026-reminder-en', 'black-friday-2026-reminder-es', 'black-friday-2026-reminder-pt',
    ])
  })

  it('sends the offer to the active non-members and the reminder to who opened the membership page after it', () => {
    for (const language of LANGUAGES) {
      expect(payloadOf('oferta', language).audience).toBe('active-30d-non-members')
      // The reminder follows the offer of the same language, by its exact campaign id.
      expect(payloadOf('lembrete', language).audience).toBe(`benefits-viewers:${payloadOf('oferta', language).campaign}`)
    }
  })
})

describe('Black Friday 2026 email: what it says is what the server sells', () => {
  it('reads every price from the catalog and the promo rows', () => {
    const plans = BR_CHECKOUT_PLANS
    expect(FACTS.memberYear).toBe(plans['black-2026-member-annual-pix'].amount)
    expect(FACTS.memberYear).toBe(plans['black-2026-member-annual-card'].amount)
    expect(FACTS.memberYearRegular).toBe(plans['card-annual'].amount)
    expect(FACTS.patronYear).toBe(plans['black-2026-patron-annual-pix'].amount)
    expect(FACTS.patronYear).toBe(plans['black-2026-patron-annual-card'].amount)
    expect(FACTS.patronYearRegular).toBe(plans['patron-card-annual'].amount)
    expect(FACTS.pixAutomaticMonth).toBe(plans['pix-recurring'].amount)
    // What the copy says about each rail.
    expect(plans['black-2026-member-annual-pix'].recurring).toBe(false)
    expect(plans['black-2026-member-annual-card'].recurring).toBe(true)
    expect(plans['pix-recurring'].recurring).toBe(true)

    // The USD prices live on the promo rows (0188): first period and renewal.
    const usd = read('supabase/migrations/0188_black_friday_usd.sql')
    expect(usd).toContain(`('black-2026-member-annual',  ${FACTS.memberYearUsd},  ${FACTS.memberYearRegularUsd}),`)
    expect(usd).toContain(`('black-2026-patron-annual',  ${FACTS.patronYearUsd}, ${FACTS.patronYearRegularUsd}),`)

    expect(FACTS.arenaFree).toBe(EMAIL_MEMBER_FACTS.arenaFree)
    expect(FACTS.arenaMember).toBe(EMAIL_MEMBER_FACTS.arenaMember)
    expect(FACTS.dailyMember).toBe(EMAIL_MEMBER_FACTS.dailyMember)
  })

  it('names the day and the hour the promo rows end', () => {
    // 0178: ends_at of every black-2026-* row.
    const window = read('supabase/migrations/0178_black_friday_2026.sql')
    expect(window.match(/timestamptz '2026-11-28 02:59:59\+00'/g)).toHaveLength(3)
    const end = new Date(FACTS.endsAt)
    expect(end.toISOString()).toBe('2026-11-28T02:59:59.000Z')
    const part = (options: Intl.DateTimeFormatOptions, locale = 'pt-BR') =>
      new Intl.DateTimeFormat(locale, { timeZone: 'America/Sao_Paulo', ...options }).format(end)
    expect(part({ day: '2-digit', month: '2-digit' })).toBe('27/11')
    expect(part({ weekday: 'long' })).toBe('sexta-feira')
    expect(part({ weekday: 'long' }, 'en-US')).toBe('Friday')
    expect(part({ weekday: 'long' }, 'es-ES')).toBe('viernes')
    expect(part({ hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })).toBe('23:59')

    const when: Record<Language, RegExp[]> = {
      pt: [/sexta, 27\/11, às 23h59 \(Brasília\)/, /27\/11/],
      en: [/Friday, Nov 27, at 23:59 \(Brasília time\)/, /Nov 27/],
      es: [/viernes 27\/11, a las 23:59 \(hora de Brasilia\)/, /27\/11/],
    }
    for (const [kind, language] of cases) {
      const text = readerText(kind, language)
      for (const pattern of when[language]) expect(text, `${kind} ${language}`).toMatch(pattern)
      const payload = payloadOf(kind, language)
      // The subject or the preview line already says when it ends.
      expect(`${payload.subject} ${payload.previewText}`, `${kind} ${language}`).toMatch(when[language][1])
      // No other date in the email.
      const dates = [...text.matchAll(/\b\d{1,2}\/\d{1,2}\b|\bNov \d{1,2}\b/g)].map((match) => match[0])
      expect(new Set(dates), `${kind} ${language}`).toEqual(new Set([language === 'en' ? 'Nov 27' : '27/11']))
    }
  })

  it('prints the Black Friday prices and the PIX Automático price, and no other amount', () => {
    const brl = new Set([FACTS.memberYear, FACTS.memberYearRegular, FACTS.patronYear, FACTS.patronYearRegular, FACTS.pixAutomaticMonth])
    const usd = new Set([FACTS.memberYearUsd, FACTS.memberYearRegularUsd, FACTS.patronYearUsd, FACTS.patronYearRegularUsd])
    expect(brl).toEqual(new Set([59, 90, 179, 360, 10]))
    expect(usd).toEqual(new Set([29, 45, 89, 180]))
    for (const [kind, language] of cases) {
      const text = readerText(kind, language)
      const label = `${kind} ${language}`
      const printedUsd = [...text.matchAll(/US\$\s?(\d+)/g)].map((match) => Number(match[1]))
      const printedBrl = [...text.matchAll(/(?<!US)R\$\s?(\d+)/g)].map((match) => Number(match[1]))
      // Every Black Friday price in reais and the monthly PIX Automático are in every email.
      expect(new Set(printedBrl), label).toEqual(brl)
      // Dollars only for the readers who may be outside Brazil.
      expect(new Set(printedUsd), label).toEqual(language === 'pt' ? new Set() : usd)
      expect(text, label).not.toMatch(/R\$\s?\d+[.,]\d/)
      // The member year is the headline price, in the subject of every email.
      expect(payloadOf(kind, language).subject, label).toContain(`R$${FACTS.memberYear}`)
    }
  })

  it('gives PIX Automático its own highlighted box, with the monthly price and how it works', () => {
    const copy: Record<Language, { title: string; price: string; tag: string; how: RegExp[] }> = {
      pt: { title: 'PIX AUTOMÁTICO', price: 'R$10/mês', tag: 'SEM CARTÃO', how: [/autoriza uma vez no app do banco/, /renova todo mês/, /Cancela quando quiser/] },
      en: { title: 'AUTOMATIC PIX', price: 'R$10/month', tag: 'NO CARD', how: [/authorize it once in your bank app/, /renews every month/, /Cancel anytime/] },
      es: { title: 'PIX AUTOMÁTICO', price: 'R$10/mes', tag: 'SIN TARJETA', how: [/lo autorizas una vez en la app del banco/, /se renueva cada mes/, /Cancela cuando quieras/] },
    }
    for (const [kind, language] of cases) {
      const { html, text } = emailOf(kind, language)
      const label = `${kind} ${language}`
      const expected = copy[language]
      // Three offer boxes; the PIX Automático one is the only one on the green of the club.
      const boxes = html.split('<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin:0 0 14px;').slice(1)
      expect(boxes, label).toHaveLength(3)
      const highlighted = boxes.filter((box) => box.startsWith('border:2px solid #221c13;background:#0e4f27"'))
      expect(highlighted, label).toHaveLength(1)
      expect(boxes.indexOf(highlighted[0]), label).toBe(1)
      const box = highlighted[0].slice(0, highlighted[0].indexOf('</table>'))
      expect(box, label).toContain(`>${expected.title} <span`)
      expect(box, label).toContain(`>${expected.tag}</span>`)
      expect(box, label).toContain(`>${expected.price}</p>`)
      for (const pattern of expected.how) expect(box, label).toMatch(pattern)
      expect(text, label).toContain(`${expected.title}: ${expected.price}`)
      // It is in the preview line of the offer, next to the subject in the inbox.
      if (kind === 'oferta') expect(payloadOf(kind, language).previewText, label).toMatch(/PIX Automático|Automatic PIX/)
    }
  })

  it('says how each rail of the member year renews', () => {
    const rails: Record<Language, RegExp[]> = {
      pt: [/No PIX: um pagamento só, não renova sozinho\./, /No cartão: R\$59 no 1º ano, depois R\$90\/ano\./],
      en: [/By PIX: one payment, it does not renew on its own\./, /By card: R\$59 for the first year, then R\$90\/year\./, /Outside Brazil: US\$29 for the first year by card, then US\$45\/year\./],
      es: [/Con PIX: un pago único, no se renueva solo\./, /Con tarjeta: R\$59 el 1\.er año, después R\$90\/año\./, /Fuera de Brasil: US\$29 el 1\.er año con tarjeta, después US\$45\/año\./],
    }
    for (const [kind, language] of cases) {
      for (const pattern of rails[language]) expect(readerText(kind, language), `${kind} ${language}`).toMatch(pattern)
    }
  })

  it('writes a reminder that is true on any day it is sent, to someone who saw the membership page', () => {
    const saw: Record<Language, RegExp> = {
      pt: /Você abriu as vantagens de membro/,
      en: /You looked at the member benefits/,
      es: /Viste las ventajas de miembro/,
    }
    for (const language of LANGUAGES) {
      const reminder = readerText('lembrete', language)
      expect(reminder, language).toMatch(saw[language])
      expect(readerText('oferta', language), language).not.toMatch(saw[language])
      // The card names 26/11 as the last day and the promo rows end on 27/11: the text names the
      // end, never "today" or "tomorrow".
      expect(reminder, language).not.toMatch(/\b(hoje|amanhã|today|tomorrow|tonight|hoy|mañana)\b/i)
      expect(payloadOf('lembrete', language).subject).not.toBe(payloadOf('oferta', language).subject)
    }
  })
})

describe('Black Friday 2026 email: links, reply and size', () => {
  it('opens the membership page in the language of the email, with the campaign and the token of the recipient', () => {
    for (const [kind, language] of cases) {
      const label = `${kind} ${language}`
      const payload = payloadOf(kind, language)
      const { html, text, emailRefLinks } = emailOf(kind, language)
      const links = hrefs(html)
      const app = links.filter((href) => href.startsWith('https://38zero.com.br/benefits'))
      // Two buttons, both to the membership page. What the dry run reports as `emailRefLinks`.
      expect(app, label).toHaveLength(2)
      expect(emailRefLinks, label).toHaveLength(2)
      for (const [index, href] of app.entries()) {
        const url = new URL(href)
        expect(url.pathname, label).toBe('/benefits')
        expect(Object.fromEntries(url.searchParams), label).toEqual({
          lang: language,
          utm_source: 'email',
          utm_medium: 'broadcast',
          utm_campaign: payload.campaign,
          utm_content: `link-${index + 1}`,
          email_ref: TOKEN,
        })
      }
      // Nothing else to click but the contact and the unsubscribe page.
      expect(links.filter((href) => !app.includes(href)), label).toEqual([`mailto:${EMAIL_REPLY_TO}`, UNSUBSCRIBE])
      // The text part keeps the campaign on its link, written by the builder, and gets the token
      // of the recipient too: the app follows `lang` only on a link that carries it.
      const textLinks = [...text.matchAll(/https?:\/\/\S+/g)].map((match) => match[0])
      expect(textLinks, label).toEqual([
        `https://38zero.com.br/benefits?lang=${language}&utm_source=email&utm_medium=broadcast&utm_campaign=${payload.campaign}&utm_content=text&email_ref=${TOKEN}`,
        UNSUBSCRIBE,
      ])
      // Before the token, the committed text has the link without it: the hash never holds a token.
      expect(payload.template!.text, label).not.toContain('email_ref')
      expect(html + text, label).not.toContain('{{')
      expect(html, label).not.toMatch(/<img\b/)
      expect(html, label).toContain(`<html lang="${language === 'pt' ? 'pt-BR' : language}">`)
    }
  })

  it('keeps the arrow of each button on the line of the last word of its label', () => {
    const labels: Record<Language, Record<Kind, string>> = {
      pt: { oferta: 'Ver a oferta', lembrete: 'Garantir meu ano por R$59' },
      en: { oferta: 'See the offer', lembrete: 'Get my year' },
      es: { oferta: 'Ver la oferta', lembrete: 'Quiero mi año' },
    }
    for (const [kind, language] of cases) {
      const label = `${kind} ${language}`
      const { html } = emailOf(kind, language)
      const buttons = [...html.matchAll(/<a href="https:\/\/38zero\.com\.br\/benefits[^"]*"[^>]*>([^<]*)<\/a>/g)].map((match) => match[1])
      expect(buttons, label).toHaveLength(2)
      for (const button of buttons) {
        // No-break spaces only between the label and the arrow: a narrow screen breaks the label
        // between its words, never before the arrow (360 px with the fonts of the email, 390 px
        // without them, left the arrow alone on a second line).
        expect(button, label).toBe(`${labels[language][kind]}&nbsp;&nbsp;↗`)
        const lastPiece = button.replaceAll('&nbsp;', '\u00a0').split(' ').at(-1)!
        expect(lastPiece, label).toMatch(/^\S+\u00a0\u00a0↗$/u)
      }
      expect(html, label).not.toMatch(/ (&nbsp;)*↗/)
    }
  })

  it('writes "e-mail" with a hyphen everywhere in Portuguese', () => {
    for (const kind of KINDS) {
      const { html, text } = emailOf(kind, 'pt')
      expect(html, kind).toContain('>Não quero mais receber estes e-mails</a>')
      expect(text, kind).toContain(`Cancelar e-mails: ${UNSUBSCRIBE}`)
      expect(readerText(kind, 'pt'), kind).toContain('É só responder este e-mail')
      // English and Spanish keep their own words.
      expect(readerText(kind, 'pt'), kind).not.toMatch(/\bemails?\b/i)
    }
    expect(readerText('oferta', 'en')).toContain('I no longer want these emails')
    expect(readerText('oferta', 'es')).toContain('No quiero recibir más estos correos')
  })

  it('tells the reader a reply reaches a person, at the address the engine replies to', () => {
    const invite: Record<Language, string> = {
      pt: `Dúvidas? É só responder este e-mail ou escrever para ${EMAIL_REPLY_TO}.`,
      en: `Questions? Just reply to this email or write to ${EMAIL_REPLY_TO}.`,
      es: `¿Dudas? Responde a este correo o escribe a ${EMAIL_REPLY_TO}.`,
    }
    for (const [kind, language] of cases) {
      expect(readerText(kind, language).replace(/ \./g, '.'), `${kind} ${language}`).toContain(invite[language])
      expect(emailOf(kind, language).text, `${kind} ${language}`).toContain(invite[language])
    }
  })

  it('stays far below the size at which Gmail clips a message', () => {
    for (const [kind, language] of cases) {
      const { html } = emailOf(kind, language)
      expect(new TextEncoder().encode(html).length, `${kind} ${language}`).toBeLessThan(30_000)
    }
  })
})
