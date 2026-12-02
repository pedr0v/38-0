import { afterEach, describe, expect, it } from 'vitest'

import { BR_CHECKOUT_PLANS } from '../supabase/functions/_shared/brPlans'
import { emailCampaignUrl } from '../supabase/functions/_shared/emailFunnel'
import {
  EMAIL_CAMPAIGN_IDS,
  EMAIL_MEMBER_FACTS,
  renderEmailTemplate,
  trialChargeDay,
  type EmailCampaignId,
  type EmailLanguage,
} from '../supabase/functions/_shared/emailTemplates'
import { MULTIPLAYER_CREATE_LOCKS, multiplayerCreateLockAt, multiplayerSeasonStartMs } from '../supabase/functions/_shared/multiplayerCreateLock'
import {
  EMAIL_DEFAULT_SENDER_DOMAIN,
  EMAIL_MARKETING_DOMAIN_ENV,
  EMAIL_REPLY_TO,
  EMAIL_SENDER_NAME,
  emailMarketingDomain,
  emailMarketingSender,
  emailSenderDomain,
} from '../supabase/functions/_shared/emailSender'
import { dailyChallengeAttemptLimit } from '../src/entitlements'
import { getLang, setLang } from '../src/i18n'
import { memberComparison } from '../src/membershipPerks'
import { membershipPlanShortLabel } from '../src/membershipTiers'

const original = getLang()
afterEach(() => setLang(original))

const LANGUAGES: EmailLanguage[] = ['pt', 'en']
// The emails that talk about the membership. The free trial warning is a billing notice: the day and
// the amount of one charge, no perks (tested on its own below).
const MEMBERSHIP_EMAILS = EMAIL_CAMPAIGN_IDS.filter((campaign) => campaign !== 'trial-ending-v1')
const cases = MEMBERSHIP_EMAILS.flatMap((campaign) => LANGUAGES.map((language) => [campaign, language] as const))

/** Everything a reader sees: the subject, the preview line and the body. */
function emailText(campaign: EmailCampaignId, language: EmailLanguage, variant?: 'a' | 'b'): string {
  const rendered = renderEmailTemplate(campaign, language, {
    ctaUrl: 'https://38zero.com.br/benefits',
    unsubscribeUrl: 'https://38zero.com.br/descadastro?token=t.s',
    variant,
  })
  const body = rendered.html
    .replace(/<[^>]+>/g, ' ')
    .replaceAll('&amp;', '&').replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&quot;', '"')
    .replace(/\s+/g, ' ')
  return [rendered.subject, body, rendered.text].join('\n')
}

/** The limits the membership page prints, read from the page itself in that language. */
function pageLimits(language: EmailLanguage) {
  setLang(language)
  const row = (id: string) => {
    const found = memberComparison().find((candidate) => candidate.id === id)
    if (!found) throw new Error(`the membership page has no "${id}" row`)
    return found
  }
  const number = (cell: string) => {
    const digits = cell.match(/\d+/)?.[0]
    if (!digits) throw new Error(`no number in the membership page cell "${cell}"`)
    return Number(digits)
  }
  return {
    arenaFree: number(row('arena').free),
    arenaMember: number(row('arena').member),
    dailyFree: number(row('daily').free),
    dailyMember: number(row('daily').member),
  }
}

type Limits = ReturnType<typeof pageLimits>

/**
 * Reads every sentence of an email that states an Arena or Daily Challenge limit and compares it
 * with the limits of the page. `divergences` has one line per statement that disagrees, and one
 * per limit written as a word ("a terceira tentativa"), which no check can compare.
 */
function readLimits(text: string, language: EmailLanguage, limits: Limits): { statements: number; divergences: string[] } {
  const arenaExtra = limits.arenaMember - limits.arenaFree
  const dailyExtra = limits.dailyMember - limits.dailyFree
  const numbered: [RegExp, number[]][] = language === 'pt'
    ? [
      [/(\d+) tentativas? a mais por dia na Arena e (\d+) no Desafio do Dia/g, [arenaExtra, dailyExtra]],
      [/(\d+) tentativas? (?:por dia |diárias? )?na Arena/g, [limits.arenaMember]],
      [/grátis são (\d+)/g, [limits.arenaFree]],
      [/(\d+) tentativas? no Desafio do Dia/g, [limits.dailyMember]],
      [/grátis tem (\d+) tentativas? por dia no Desafio do Dia; membro tem (\d+)/g, [limits.dailyFree, limits.dailyMember]],
    ]
    : [
      [/(\d+) extra Arena attempts? a day and (\d+) in the Daily Challenge/g, [arenaExtra, dailyExtra]],
      [/(\d+) (?:daily )?Arena attempts?/g, [limits.arenaMember]],
      [/free players get (\d+)\)/g, [limits.arenaFree]],
      [/(?<!get )(\d+) Daily Challenge attempts(?! a day)/g, [limits.dailyMember]],
      [/Free players get (\d+) Daily Challenge attempts? a day; members get (\d+)/g, [limits.dailyFree, limits.dailyMember]],
    ]
  const inWords = language === 'pt'
    ? [/\b(?:uma|duas|três|quatro|cinco|primeira|segunda|terceira|quarta|quinta) tentativas?\b/gi, /\btentativas? extras?\b/gi, /\bmais uma (?:tentativa|chance)\b/gi]
    : [/\b(?:an|another|one|two|three|four|five|first|second|third|fourth|fifth) (?:(?:extra|more|daily) )*(?:Arena |Daily Challenge |Daily )?attempts?\b/gi, /\ban extra\b[^.]*\battempts?\b/gi]
  const divergences: string[] = []
  let statements = 0
  for (const [pattern, expected] of numbered) {
    for (const match of text.matchAll(pattern)) {
      statements += 1
      const stated = match.slice(1).map(Number)
      if (stated.join() !== expected.join()) divergences.push(`"${match[0]}" should state ${expected.join(' and ')}`)
    }
  }
  for (const pattern of inWords) {
    for (const match of text.matchAll(pattern)) divergences.push(`"${match[0]}" states a limit in words`)
  }
  return { statements, divergences }
}

describe('membership emails say what the membership page says', () => {
  it('reads the Arena and Daily Challenge limits from the constants the page and the server use', () => {
    for (const language of LANGUAGES) expect(EMAIL_MEMBER_FACTS).toEqual(pageLimits(language))
    expect(EMAIL_MEMBER_FACTS.dailyFree).toBe(dailyChallengeAttemptLimit(false))
    expect(EMAIL_MEMBER_FACTS.dailyMember).toBe(dailyChallengeAttemptLimit(true))
    // The numbers of 18/11/2026. A change here is a change of the game, never of an email.
    expect(EMAIL_MEMBER_FACTS).toEqual({ arenaFree: 3, arenaMember: 5, dailyFree: 1, dailyMember: 2 })
  })

  it.each(cases)('%s (%s) states every limit as the page does', (campaign, language) => {
    const limits = pageLimits(language)
    const variants = campaign === 'cta-winback-v1' ? (['a', 'b'] as const) : ([undefined] as const)
    for (const variant of variants) {
      const text = emailText(campaign, language, variant)
      const read = readLimits(text, language, limits)
      expect(read.divergences, text).toEqual([])
      // Every automation states at least one limit, so none escapes the comparison.
      expect(read.statements, text).toBeGreaterThan(0)
    }
  })

  it.each(cases)('%s (%s) sells no private league: it is a Patrono benefit, not a member one', (campaign, language) => {
    const variants = campaign === 'cta-winback-v1' ? (['a', 'b'] as const) : ([undefined] as const)
    for (const variant of variants) {
      expect(emailText(campaign, language, variant)).not.toMatch(/ligas? privadas?|private leagues?/i)
    }
  })

  it('keeps the perk sentence of the member emails whole without the leagues', () => {
    expect(emailText('checkout-abandoned-v1', 'pt')).toContain('E ainda: +1 sorteio em todo draft e Temporadas Brasileira e Inglesa completas.')
    expect(emailText('checkout-abandoned-v1', 'en')).toContain('Plus: +1 re-roll in every draft and full Brazilian and English Seasons.')
  })

  it('fails when an email keeps a limit the page no longer shows', () => {
    // The copy that went out from 28/09 to 18/11/2026, when a member already had 5 Arena attempts.
    const stale: [EmailLanguage, string][] = [
      ['pt', 'Zero anúncios. 3 tentativas por dia na Arena, 2 tentativas no Desafio do Dia, criação de salas e borda de membro no multiplayer.'],
      ['pt', 'tira os anúncios, libera a terceira tentativa diária na Arena'],
      ['pt', 'membro joga sem anúncios, ganha uma tentativa extra na Arena e no Desafio do Dia'],
      ['pt', 'Renova pra continuar sem anúncios, com a tentativa extra na Arena e no Desafio do Dia'],
      ['pt', 'Sem anúncios. Mais Arena. Mais uma chance no Desafio do Dia.'],
      ['pt', 'Quem joga grátis tem 2 tentativas por dia no Desafio do Dia; membro tem 2.'],
      ['en', 'No ads. 3 daily Arena attempts, 2 Daily Challenge attempts, multiplayer hosting and a member frame.'],
      ['en', 'no ads, a third daily Arena attempt and tournament rooms'],
      ['en', 'members play without ads, get an extra Arena and Daily Challenge attempt'],
      ['en', 'No ads. More Arena. Another Daily Challenge attempt.'],
    ]
    for (const [language, sentence] of stale) {
      expect(readLimits(sentence, language, pageLimits(language)).divergences, sentence).not.toEqual([])
    }
    // And a page that moves makes today's emails fail.
    for (const language of LANGUAGES) {
      const limits = pageLimits(language)
      for (const campaign of MEMBERSHIP_EMAILS) {
        const text = emailText(campaign, language)
        const moved = [
          { ...limits, arenaMember: limits.arenaMember + 1 },
          { ...limits, dailyMember: limits.dailyMember + 1 },
        ].some((changed) => readLimits(text, language, changed).divergences.length > 0)
        expect(moved, `${campaign} (${language})`).toBe(true)
      }
    }
  })

  it.each(cases)('%s (%s) prints only prices of the plan catalog, with the plan names of the page', (campaign, language) => {
    setLang(language)
    const text = emailText(campaign, language)
    const catalog = [
      BR_CHECKOUT_PLANS['pix-recurring'].amount,
      BR_CHECKOUT_PLANS.card.amount,
      BR_CHECKOUT_PLANS.pix.amount,
      BR_CHECKOUT_PLANS['card-annual'].amount,
    ]
    const prices = [...text.matchAll(/R\$(\d+)/g)].map((match) => Number(match[1]))
    expect(prices.filter((price) => !catalog.includes(price)), text).toEqual([])
    if (prices.length === 0) return
    // "PIX avulso" / "One-time PIX" and "PIX Automático" / "Automatic PIX", as the page names them.
    if (prices.includes(BR_CHECKOUT_PLANS.pix.amount)) {
      expect(text.toLowerCase()).toContain(membershipPlanShortLabel('pix').toLowerCase())
    }
    expect(text.toLowerCase()).toContain(membershipPlanShortLabel('pix-recurring').toLowerCase())
    expect(text).toContain(`R$${BR_CHECKOUT_PLANS['pix-recurring'].amount}/${language === 'pt' ? 'mês' : 'month'}`)
  })

  it('names PIX Automático first and keeps the one-time PIX at its own price', () => {
    const text = emailText('cta-winback-v1', 'pt')
    expect(text).toContain('R$10/mês no PIX Automático ou no cartão. Anual por R$90/ano.')
    expect(text).toContain('Prefere pagar uma vez? PIX avulso: R$12, 30 dias, sem assinatura.')
    expect(text).toContain('5 tentativas por dia na Arena (grátis são 3), 2 tentativas no Desafio do Dia')
    expect(emailText('cta-winback-v1', 'en')).toContain('5 Arena attempts a day (free players get 3), 2 Daily Challenge attempts')
    expect(emailText('welcome-d0-v1', 'pt')).toContain('ganha 2 tentativas a mais por dia na Arena e 1 no Desafio do Dia')
  })

  it('the renewal reminder of a one-off PIX leads with PIX Automático and says the paid days still count', () => {
    const pt = emailText('pix-renewal-v1', 'pt')
    expect(pt).toContain(
      'No PIX Automático são R$10/mês e a renovação é automática. O mês novo começa quando o seu período atual termina: os dias que você já pagou continuam valendo. Prefere pagar uma vez? O PIX avulso custa R$12 por 30 dias e não renova sozinho.',
    )
    expect(pt).toContain('Ativar renovação automática: ')
    // PIX Automático comes before the one-off PIX, and nothing promises a charge-free day: the
    // e-mail goes out days before the access ends, when the first charge is made on approval.
    expect(pt.indexOf('PIX Automático')).toBeLessThan(pt.indexOf('PIX avulso'))
    expect(pt).not.toMatch(/nada é cobrado|sem cobrança hoje/i)
    const en = emailText('pix-renewal-v1', 'en')
    expect(en).toContain(
      'Automatic PIX is R$10/month and renews for you. The new month starts when your current period ends: the days you already paid for still count. Prefer to pay once? One-time PIX is R$12 for 30 days and does not renew by itself.',
    )
    expect(en).toContain('Turn on automatic renewal: ')
    expect(en).not.toMatch(/nothing is charged|no charge today/i)
  })

  it('the renewal reminder opens Minha assinatura on PIX Automático; the sales e-mails open the plans', () => {
    const renewal = new URL(emailCampaignUrl('pix-renewal-v1', 'pt', 'token-1'))
    expect(renewal.origin + renewal.pathname).toBe('https://38zero.com.br/assinatura')
    expect(renewal.searchParams.get('renew')).toBe('auto')
    expect(renewal.searchParams.get('utm_campaign')).toBe('pix-renewal')
    expect(renewal.searchParams.get('email_ref')).toBe('token-1')
    for (const campaign of ['checkout-abandoned-v1', 'member-expired-v1', 'cta-winback-v1'] as const) {
      const url = new URL(emailCampaignUrl(campaign, 'pt', 'token-1'))
      expect(url.pathname).toBe('/benefits')
      expect(url.searchParams.has('renew')).toBe(false)
    }
    expect(new URL(emailCampaignUrl('welcome-d0-v1', 'en', 'token-1')).pathname).toBe('/')
  })

  it('offers the annual card plan of the catalog for the price of nine months, and promises what the switch does', () => {
    const annual = BR_CHECKOUT_PLANS['card-annual']
    const monthly = BR_CHECKOUT_PLANS['pix-recurring']
    expect(BR_CHECKOUT_PLANS.card.amount).toBe(monthly.amount)
    const months = annual.amount / monthly.amount
    expect(months).toBe(9)
    const pt = emailText('annual-switch-v1', 'pt')
    expect(pt).toContain(`12 meses pelo preço de ${months}: R$${annual.amount}/ano no cartão, em vez de R$${monthly.amount}/mês no PIX Automático ou no cartão.`)
    expect(pt).toContain('O anual começa quando terminar o período que você já pagou, e a cobrança mensal para assim que o anual for pago.')
    expect(pt).toContain('Trocar para o anual')
    const en = emailText('annual-switch-v1', 'en')
    expect(en).toContain(`12 months for the price of ${months}: R$${annual.amount}/year by card, instead of R$${monthly.amount}/month with Automatic PIX or by card.`)
    expect(en).toContain('The year starts when the period you already paid for ends, and the monthly charge stops once the year is paid.')
    // A plan billed every year by card (the YEARLY Asaas subscription of the catalog).
    expect(annual).toMatchObject({ method: 'card', cycle: 'annual', asaasCycle: 'YEARLY', recurring: true })
  })

  it('renders the CTA winback benefit selected by its variant', () => {
    const generic = emailText('cta-winback-v1', 'pt', 'a')
    const competitive = emailText('cta-winback-v1', 'pt', 'b')

    expect(generic).toContain('Temporadas Brasileira e Inglesa')
    expect(generic).toContain('2 tentativas no Desafio do Dia')
    expect(generic).toContain('Ainda pensando em ser membro do 38-0?')
    expect(competitive).toContain('Tua sala. Teus amigos. A próxima taça.')
    expect(competitive).toContain('Champions e Libertadores')
  })

  it('promises a member the Champions and the Libertadores rooms, which no launch lock holds', () => {
    const season7 = multiplayerSeasonStartMs(7)!
    const season8 = multiplayerSeasonStartMs(8)!
    expect([new Date(season7).toISOString(), new Date(season8).toISOString()]).toEqual(['2026-11-30T03:00:00.000Z', '2026-12-21T03:00:00.000Z'])
    expect(emailText('cta-winback-v1', 'pt', 'b')).toContain('Como membro, você cria salas de Champions e Libertadores no multiplayer.')
    expect(emailText('cta-winback-v1', 'en', 'b')).toContain('Members can host Champions and Libertadores multiplayer rooms.')
    // The email has no date to read: it is true while no lock is on either room, in season 7 (when
    // the Libertadores was a Patrono room for a while) as before and after it.
    for (const now of [season7 - 1, season7, season7 + 5 * 86_400_000, season8 - 1, season8, season8 + 86_400_000]) {
      for (const competition of ['champions', 'libertadores']) {
        expect(multiplayerCreateLockAt(competition, now), `${competition} at ${now}`).toBeNull()
      }
    }
    expect(MULTIPLAYER_CREATE_LOCKS.map((lock) => lock.competition)).not.toContain('champions')
    expect(MULTIPLAYER_CREATE_LOCKS.map((lock) => lock.competition)).not.toContain('libertadores')
  })
})

describe('automation campaigns and sender', () => {
  it('keeps seven campaigns and has no template for the three that were turned off', () => {
    expect([...EMAIL_CAMPAIGN_IDS].sort()).toEqual([
      'annual-switch-v1',
      'checkout-abandoned-v1',
      'cta-winback-v1',
      'daily-lost-v1',
      'member-expired-v1',
      'pix-renewal-v1',
      'trial-ending-v1',
      'welcome-d0-v1',
    ])
    for (const off of ['welcome-d2-v1', 'welcome-d5-v1', 'active-nonmember-v1']) {
      expect(() =>
        renderEmailTemplate(off as EmailCampaignId, 'pt', {
          ctaUrl: 'https://38zero.com.br/',
          unsubscribeUrl: 'https://38zero.com.br/descadastro',
        })
      ).toThrow(`unsupported-email-template:${off}:pt`)
    }
  })

  it('sends every automation under the one sender name', () => {
    expect(EMAIL_SENDER_NAME).toBe('38-0')
    expect(emailMarketingSender('pt')).toBe('38-0 <naoresponda@38zero.com.br>')
    expect(emailMarketingSender('en')).toBe('38-0 <noreply@38zero.com.br>')
    expect(emailMarketingSender('es')).toBe('38-0 <noreply@38zero.com.br>')
  })

  it('sends a reply to the mailbox the emails already name as the contact', () => {
    expect(EMAIL_REPLY_TO).toBe('pedro@38zero.com.br')
    for (const language of LANGUAGES) {
      expect(emailText('welcome-d0-v1', language)).toContain(EMAIL_REPLY_TO)
    }
  })

  it('sends from the login domain until the secret names the marketing domain', () => {
    expect(EMAIL_MARKETING_DOMAIN_ENV).toBe('EMAIL_MARKETING_DOMAIN')
    expect(EMAIL_DEFAULT_SENDER_DOMAIN).toBe('38zero.com.br')
    const warnings: string[] = []
    const warn = (message: string) => { warnings.push(message) }
    for (const unset of [undefined, null, '', '   ']) {
      expect(emailMarketingDomain(unset, warn)).toBe('38zero.com.br')
    }
    expect(emailMarketingDomain('news.38zero.com.br', warn)).toBe('news.38zero.com.br')
    expect(emailMarketingDomain('  News.38Zero.com.br ', warn)).toBe('news.38zero.com.br')
    expect(emailMarketingDomain('a.news.38zero.com.br', warn)).toBe('a.news.38zero.com.br')
    expect(emailMarketingDomain('38zero.com.br', warn)).toBe('38zero.com.br')
    expect(warnings).toEqual([])

    expect(emailMarketingSender('pt', 'news.38zero.com.br')).toBe('38-0 <naoresponda@news.38zero.com.br>')
    expect(emailMarketingSender('en', 'news.38zero.com.br')).toBe('38-0 <noreply@news.38zero.com.br>')
    expect(emailSenderDomain('38-0 <naoresponda@news.38zero.com.br>')).toBe('news.38zero.com.br')
    expect(emailSenderDomain('38-0 <NaoResponda@38Zero.com.br>')).toBe('38zero.com.br')
    expect(emailSenderDomain('38-0 <not-an-address>')).toBeNull()
  })

  it('answers the login domain, with a warning, for a secret that is not a domain of ours', () => {
    for (const wrong of [
      'news.38zer0.com.br',
      'news.38zero.com',
      'evil38zero.com.br',
      '38zero.com.br.evil.com',
      'news@38zero.com.br',
      'https://news.38zero.com.br',
      'news.38zero.com.br/',
      '.38zero.com.br',
      'news..38zero.com.br',
      '-news.38zero.com.br',
      'news 38zero.com.br',
      '38-0 <naoresponda@news.38zero.com.br>',
      `${'a'.repeat(64)}.38zero.com.br`,
      `${'a.'.repeat(125)}38zero.com.br`,
    ]) {
      const warnings: string[] = []
      expect(emailMarketingDomain(wrong, (message) => { warnings.push(message) }), wrong).toBe('38zero.com.br')
      expect(warnings, wrong).toHaveLength(1)
      // The warning names the secret, never its value.
      expect(warnings[0]).toContain('EMAIL_MARKETING_DOMAIN')
      expect(warnings[0]).not.toContain(wrong)
    }
  })

  it('puts the unsubscribe link it was given in the HTML and in the text', () => {
    const unsubscribeUrl = 'https://38zero.com.br/descadastro?token=abc.def&lang=pt'
    const rendered = renderEmailTemplate('welcome-d0-v1', 'pt', { ctaUrl: 'https://38zero.com.br/', unsubscribeUrl })
    expect(rendered.html).toContain('href="https://38zero.com.br/descadastro?token=abc.def&amp;lang=pt"')
    expect(rendered.text).toContain(`Cancelar a newsletter: ${unsubscribeUrl}`)
  })
})

describe('the free trial warning (trial-ending-v1)', () => {
  const card = BR_CHECKOUT_PLANS.card
  const input = (firstChargeAt: string, method: 'card' | 'pix' = card.method as 'card') => ({
    ctaUrl: 'https://38zero.com.br/assinatura?utm_campaign=trial-ending&email_ref=abc',
    unsubscribeUrl: 'https://38zero.com.br/descadastro?token=t.s&lang=pt',
    trial: { firstChargeAt, amountBrl: card.amount, method },
  })
  // 27/11/2026, noon in Brasília: the first charge of a trial started on 20/11.
  const NOON = '2026-11-27T15:00:00.000Z'

  it('says the day and the amount of the first charge, how to keep going and how to cancel', () => {
    const pt = renderEmailTemplate('trial-ending-v1', 'pt', input(NOON))
    expect(card.amount).toBe(10)
    expect(pt.subject).toBe('Seu teste grátis do Membro termina em 27/11')
    const body = 'Em 27/11 cobramos R$10 no cartão e a assinatura de Membro segue todo mês. Se quiser continuar, não precisa fazer nada. Se não quiser pagar, cancele até lá em Minha assinatura: é um toque e nada é cobrado.'
    expect(pt.html).toContain(`<p>${body}</p>`)
    expect(pt.text).toContain(body)
    expect(pt.html).toContain('<a href="https://38zero.com.br/assinatura?utm_campaign=trial-ending&amp;email_ref=abc" style="display:inline-block;padding:14px 22px;background:#173f30;color:#ffffff;text-decoration:none;border-radius:6px;">Ver minha assinatura</a>')
    expect(pt.text).toContain('Ver minha assinatura: https://38zero.com.br/assinatura?utm_campaign=trial-ending&email_ref=abc')
    expect(pt.html).toContain('href="https://38zero.com.br/descadastro?token=t.s&amp;lang=pt"')
    expect(pt.text).toContain('Cancelar a newsletter: https://38zero.com.br/descadastro?token=t.s&lang=pt')
    for (const part of [pt.subject, pt.html, pt.text]) expect(part).not.toContain('{{')

    const en = renderEmailTemplate('trial-ending-v1', 'en', input(NOON))
    expect(en.subject).toBe('Your free Member trial ends on November 27')
    expect(en.text).toContain('On November 27 we charge R$10 to your card and your Member subscription renews every month.')
    expect(en.text).toContain('See my subscription: https://38zero.com.br/assinatura')
  })

  it('prints the day of the charge in Brasília and the amount of the catalog, nothing else', () => {
    // 23:30 in Brasília is already the next day in UTC.
    expect(trialChargeDay('2026-12-01T02:30:00.000Z', 'pt')).toBe('30/11')
    expect(trialChargeDay('2026-12-01T03:00:00.000Z', 'pt')).toBe('01/12')
    expect(trialChargeDay('2027-01-05T15:00:00.000Z', 'en')).toBe('January 5')
    const rendered = renderEmailTemplate('trial-ending-v1', 'pt', input('2026-12-01T02:30:00.000Z'))
    expect(rendered.subject).toBe('Seu teste grátis do Membro termina em 30/11')
    const text = [rendered.subject, rendered.html, rendered.text].join('\n')
    expect([...text.matchAll(/R\$(\d+)/g)].map((match) => Number(match[1]))).toEqual([card.amount, card.amount])
    expect([...new Set([...text.matchAll(/\b\d{2}\/\d{2}\b/g)].map((match) => match[0]))]).toEqual(['30/11'])
    // A billing notice: no perks, no other plan.
    expect(text).not.toMatch(/Arena|Desafio do Dia|anúncios|PIX avulso|Anual/)
  })

  it('names PIX Automático for a PIX Automático trial', () => {
    expect(renderEmailTemplate('trial-ending-v1', 'pt', input(NOON, 'pix')).text).toContain('Em 27/11 cobramos R$10 no PIX Automático e a assinatura')
  })

  it('refuses to render without the trial it is about', () => {
    expect(() => renderEmailTemplate('trial-ending-v1', 'pt', { ctaUrl: 'https://38zero.com.br/assinatura', unsubscribeUrl: 'https://38zero.com.br/descadastro' }))
      .toThrow('trial-ending-missing-trial')
    expect(() => renderEmailTemplate('trial-ending-v1', 'pt', input('not a date'))).toThrow('trial-ending-invalid-date')
  })
})
