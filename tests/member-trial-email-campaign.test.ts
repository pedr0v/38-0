// The email that announces the 7-day free trial (docs/member-trial.md): three payloads in
// campaigns/membro-7-dias-gratis, Portuguese, English and Spanish. The lead sends them after a dry
// run; these tests keep what they say equal to what the server sells and the site offers.
import { readFileSync } from 'fs'
import { resolve } from 'path'
import { afterEach, describe, expect, it } from 'vitest'

import {
  MEMBER_TRIAL_EMAIL_FACTS,
  MEMBER_TRIAL_EMAIL_LANGUAGES,
  MEMBER_TRIAL_EMAIL_PERK_IDS,
  memberTrialCampaignId,
  memberTrialPayloadFile,
  memberTrialPayloadJson,
} from '../campaigns/membro-7-dias-gratis/build.mjs'
import { getLang, setLang } from '../src/i18n'
import { memberPerks } from '../src/membershipPerks'
import { BR_CHECKOUT_PLANS } from '../supabase/functions/_shared/brPlans'
import {
  emailBroadcastSender,
  parseEmailBroadcastPayload,
  renderEmailBroadcast,
  type EmailBroadcastPayload,
} from '../supabase/functions/_shared/emailBroadcast'
import { addEmailRefToBroadcastPayload, addUtmToBroadcastPayload } from '../supabase/functions/_shared/emailLinks'
import { EMAIL_REPLY_TO } from '../supabase/functions/_shared/emailSender'
import { TRIAL_DAYS, TRIAL_PLAN_KEYS, TRIAL_PROMO_KEY } from '../supabase/functions/_shared/memberTrial'

const rootDir = resolve(__dirname, '..')
const read = (path: string) => readFileSync(resolve(rootDir, path), 'utf8')

type Language = 'pt' | 'en' | 'es'
const LANGUAGES = MEMBER_TRIAL_EMAIL_LANGUAGES as Language[]
const FACTS = MEMBER_TRIAL_EMAIL_FACTS

const originalLang = getLang()
afterEach(() => setLang(originalLang))

const fileOf = (language: Language) => `campaigns/membro-7-dias-gratis/${memberTrialPayloadFile(language)}`
const rawPayload = (language: Language) => JSON.parse(read(fileOf(language))) as Record<string, unknown>
/** The payload as the function hashes it: parsed, then tagged with UTM. */
const payloadOf = (language: Language): EmailBroadcastPayload =>
  addUtmToBroadcastPayload(parseEmailBroadcastPayload(rawPayload(language))).payload

const TOKEN = '11111111-2222-4333-8444-555555555555'
const UNSUBSCRIBE = 'https://38zero.com.br/descadastro?token=t.s&lang=pt'
/** One recipient's email: token on the links, unsubscribe link in place. */
function emailOf(language: Language) {
  const tracked = addEmailRefToBroadcastPayload(payloadOf(language), TOKEN)
  return { ...renderEmailBroadcast(tracked.payload, UNSUBSCRIBE), emailRefLinks: tracked.rewrittenLinks }
}

const decode = (value: string) => value
  .replaceAll('&nbsp;', ' ').replaceAll('&amp;', '&').replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&quot;', '"')

/** Everything a reader sees: the subject, the preview line, the HTML body and the text part. */
function readerText(language: Language): string {
  const payload = payloadOf(language)
  const rendered = emailOf(language)
  const body = decode(rendered.html.replace(/<style[\s\S]*?<\/style>/g, ' ').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ')
  // The links of the text part are not prose: a utm value is not a price.
  const text = rendered.text.replace(/https?:\/\/\S+/g, ' ')
  return [payload.subject, payload.previewText ?? '', body, text].join('\n')
}

const hrefs = (html: string) => [...html.matchAll(/href="([^"]*)"/g)].map((match) => match[1].replaceAll('&amp;', '&'))

describe('7-day trial email: the three payloads', () => {
  it('commits what the builder builds, one file per language', () => {
    expect(LANGUAGES).toEqual(['pt', 'en', 'es'])
    for (const language of LANGUAGES) {
      // A difference means the copy was edited by hand or the builder was not run:
      // `node campaigns/membro-7-dias-gratis/build.mjs`.
      expect(read(fileOf(language)), fileOf(language)).toBe(memberTrialPayloadJson(language))
    }
  })

  it('is accepted by the engine as a dry run to the active non-members, with no sender of its own', () => {
    const ids = new Set<string>()
    for (const language of LANGUAGES) {
      const raw = rawPayload(language)
      const payload = parseEmailBroadcastPayload(raw)
      expect(payload.dryRun, fileOf(language)).toBe(true)
      expect(raw.dryRun).toBe(true)
      expect(payload.page).toBe(1)
      expect(payload.language).toBe(language)
      expect(payload.audience).toBe('active-30d-non-members')
      expect(payload.campaign).toBe(memberTrialCampaignId(language))
      expect(raw).not.toHaveProperty('from')
      expect(emailBroadcastSender(payload)).toBe(language === 'pt' ? '38-0 <naoresponda@38zero.com.br>' : '38-0 <noreply@38zero.com.br>')
      ids.add(payload.campaign)
    }
    expect([...ids].sort()).toEqual(['membro-7-dias-gratis-en', 'membro-7-dias-gratis-es', 'membro-7-dias-gratis-pt'])
  })

  it('carries no placeholder but the unsubscribe link, before and after the engine renders it', () => {
    for (const language of LANGUAGES) {
      const { template } = parseEmailBroadcastPayload(rawPayload(language))
      // Look for `{{`, not `}}`: the CSS of the template ends its media query in `}}`.
      for (const part of [template!.html, template!.text]) {
        expect([...part.matchAll(/\{\{[^}]*\}\}/g)].map((match) => match[0]), language).toEqual(['{{unsubscribe_url}}'])
        expect(part.split('{{').length, language).toBe(2)
      }
      const { html, text } = emailOf(language)
      expect(html + text, language).not.toContain('{{')
    }
  })
})

describe('7-day trial email: what it says is what the server sells', () => {
  it('reads the trial, the price, the warning and the window from the server', () => {
    expect(FACTS.trialDays).toBe(TRIAL_DAYS)
    expect(FACTS.promoKey).toBe(TRIAL_PROMO_KEY)
    // The trial is sold on the monthly card plan, whose price is the first charge.
    expect(TRIAL_PLAN_KEYS).toEqual(['card'])
    const card = BR_CHECKOUT_PLANS.card
    expect(FACTS.monthlyCardBrl).toBe(card.amount)
    expect(card).toMatchObject({ method: 'card', cycle: 'monthly', recurring: true, tier: 'member' })

    const migration = read('supabase/migrations/0259_member_trial_7d.sql')
    expect(migration).toContain(`values ('${FACTS.promoKey}', 'member', ${FACTS.monthlyCardBrl}, 1000000, null, null)`)
    expect(migration).toContain(`where promo.key = '${FACTS.promoKey}'`)
    // The warning: membership_trial_reminders_due, the audience of the email and the push of 0260.
    expect(migration).toContain(`and trial.first_charge_at <= p_now + interval '${FACTS.reminderDaysBefore} days'`)
    expect(read('supabase/migrations/0260_member_trial_reminders.sql')).toContain('public.membership_trial_reminders_due(v_now)')
  })

  it('prints the monthly card price and no other amount, and no date', () => {
    for (const language of LANGUAGES) {
      const text = readerText(language)
      const printed = [...text.matchAll(/(?<!US)R\$\s?(\d+)/g)].map((match) => Number(match[1]))
      expect(new Set(printed), language).toEqual(new Set([FACTS.monthlyCardBrl]))
      expect(text, language).not.toMatch(/US\$|R\$\s?\d+[.,]\d/)
      // The day of the first charge depends on the day of each start: the email names none.
      expect(text, language).not.toMatch(/\b\d{1,2}\/\d{1,2}\b|\b(Nov|Dec|Dez|Dic)\b/)
      // The number of days of the trial is in the subject and the headline.
      const payload = payloadOf(language)
      expect(payload.subject, language).toMatch(new RegExp(`^${FACTS.trialDays} `))
      expect(payload.previewText, language).toContain(`${FACTS.trialDays}`)
    }
  })

  it('says the Portuguese copy the owner approved, word for word', () => {
    const payload = payloadOf('pt')
    const text = readerText('pt')
    expect(payload.subject).toBe('7 dias de Membro grátis no 38-0')
    expect(payload.previewText).toBe('Experimente tudo do Membro por 7 dias. Hoje você não paga nada.')
    expect(payload.cta.label).toBe('Começar 7 dias grátis')
    for (const sentence of [
      '7 DIAS DE MEMBRO GRÁTIS',
      'Pra quem ainda não foi membro: ative o teste e seja Membro na hora, sem pagar nada hoje.',
      'Como funciona: você cadastra o cartão e não paga nada hoje. No 7º dia cobramos R$10 e a assinatura segue todo mês. Avisamos 2 dias antes, por e-mail e no jogo.',
      'Cancelar é um toque em Minha assinatura, a qualquer momento dos 7 dias, e nada é cobrado.',
    ]) expect(text).toContain(sentence)
  })

  it('tells who the trial is for in the first paragraph, so a former member is promised nothing', () => {
    const forWhom: Record<Language, string> = {
      pt: 'Pra quem ainda não foi membro:',
      en: 'For players who were never members:',
      es: 'Para quien nunca fue miembro:',
    }
    for (const language of LANGUAGES) {
      const { html, text } = emailOf(language)
      const firstParagraph = html.slice(html.indexOf('</h1>')).match(/<p[^>]*>([^<]*)<\/p>/)![1]
      expect(decode(firstParagraph), language).toMatch(new RegExp(`^${forWhom[language]}`))
      expect(text, language).toContain(forWhom[language])
    }
  })

  it('tells how and when the card is charged and how to cancel, in every language', () => {
    const terms: Record<Language, RegExp[]> = {
      pt: [/não paga nada hoje/, /No 7º dia cobramos R\$10/, /segue todo mês/, /Avisamos 2 dias antes/, /um toque em Minha assinatura/, /nada é cobrado/],
      en: [/pay nothing today/, /On day 7 we charge R\$10/, /renews every month/, /We remind you 2 days before/, /one tap in My subscription/, /nothing is charged/],
      es: [/hoy no pagas nada/, /El 7\.º día cobramos R\$10/, /sigue cada mes/, /Te avisamos 2 días antes/, /un toque en Mi suscripción/, /no se cobra nada/],
    }
    for (const language of LANGUAGES) {
      for (const pattern of terms[language]) expect(readerText(language), language).toMatch(pattern)
    }
  })

  it('lists four perks of the site, in the words of memberPerks()', () => {
    expect(MEMBER_TRIAL_EMAIL_PERK_IDS).toHaveLength(4)
    for (const language of LANGUAGES) {
      setLang(language)
      const perks = memberPerks()
      const lines = MEMBER_TRIAL_EMAIL_PERK_IDS.map((id: string) => perks.find((perk) => perk.id === id)?.text)
      expect(lines.every(Boolean), language).toBe(true)
      const { html, text } = emailOf(language)
      for (const line of lines) {
        expect(decode(html), `${language} ${line}`).toContain(`>${line}</td>`)
        expect(text, `${language} ${line}`).toContain(`\n- ${line}\n`)
      }
    }
  })

  it('tells the readers in English and Spanish that the trial is sold in Brazil only', () => {
    // The site offers it only with Brazilian billing on the Asaas card rail (src/memberTrial.ts).
    const memberTrialSource = read('src/memberTrial.ts')
    expect(memberTrialSource).toContain('isBrazilBillingHost() && asaasCardOffersAvailable()')
    expect(readerText('en')).toContain('The trial is on the website only, for payments in Brazil, by card in reais (BRL).')
    expect(readerText('es')).toContain('La prueba es solo en el sitio, para pagos en Brasil, con tarjeta en reales (BRL).')
  })
})

describe('7-day trial email: links, reply and size', () => {
  it('opens the membership page in the language of the email, with the campaign and the token of the recipient', () => {
    for (const language of LANGUAGES) {
      const payload = payloadOf(language)
      const { html, text, emailRefLinks } = emailOf(language)
      const links = hrefs(html)
      const app = links.filter((href) => href.startsWith('https://38zero.com.br/benefits'))
      expect(app, language).toHaveLength(2)
      expect(emailRefLinks, language).toHaveLength(2)
      for (const [index, href] of app.entries()) {
        const url = new URL(href)
        expect(url.pathname, language).toBe('/benefits')
        expect(Object.fromEntries(url.searchParams), language).toEqual({
          lang: language,
          utm_source: 'email',
          utm_medium: 'broadcast',
          utm_campaign: payload.campaign,
          utm_content: `link-${index + 1}`,
          email_ref: TOKEN,
        })
      }
      expect(links.filter((href) => !app.includes(href)), language).toEqual([`mailto:${EMAIL_REPLY_TO}`, UNSUBSCRIBE])
      const textLinks = [...text.matchAll(/https?:\/\/\S+/g)].map((match) => match[0])
      expect(textLinks, language).toEqual([
        `https://38zero.com.br/benefits?lang=${language}&utm_source=email&utm_medium=broadcast&utm_campaign=${payload.campaign}&utm_content=text&email_ref=${TOKEN}`,
        UNSUBSCRIBE,
      ])
      expect(payload.template!.text, language).not.toContain('email_ref')
      expect(html, language).not.toMatch(/<img\b/)
      expect(html, language).toContain(`<html lang="${language === 'pt' ? 'pt-BR' : language}">`)
    }
  })

  it('keeps the arrow of each button on the line of the last word of its label', () => {
    const labels: Record<Language, string> = { pt: 'Começar 7 dias grátis', en: 'Start 7 days free', es: 'Empezar 7 días gratis' }
    for (const language of LANGUAGES) {
      const { html } = emailOf(language)
      const buttons = [...html.matchAll(/<a href="https:\/\/38zero\.com\.br\/benefits[^"]*"[^>]*>([^<]*)<\/a>/g)].map((match) => match[1])
      expect(buttons, language).toEqual([`${labels[language]}&nbsp;&nbsp;↗`, `${labels[language]}&nbsp;&nbsp;↗`])
      expect(html, language).not.toMatch(/ (&nbsp;)*↗/)
    }
  })

  it('writes "e-mail" with a hyphen in Portuguese and tells the reader a reply reaches a person', () => {
    const { html, text } = emailOf('pt')
    expect(html).toContain('>Não quero mais receber estes e-mails</a>')
    expect(text).toContain(`Cancelar e-mails: ${UNSUBSCRIBE}`)
    expect(readerText('pt')).not.toMatch(/\bemails?\b/i)
    const invite: Record<Language, string> = {
      pt: `Dúvidas? É só responder este e-mail ou escrever para ${EMAIL_REPLY_TO}.`,
      en: `Questions? Just reply to this email or write to ${EMAIL_REPLY_TO}.`,
      es: `¿Dudas? Responde a este correo o escribe a ${EMAIL_REPLY_TO}.`,
    }
    for (const language of LANGUAGES) expect(emailOf(language).text, language).toContain(invite[language])
  })

  it('stays far below the size at which Gmail clips a message', () => {
    for (const language of LANGUAGES) {
      expect(new TextEncoder().encode(emailOf(language).html).length, language).toBeLessThan(30_000)
    }
  })
})
