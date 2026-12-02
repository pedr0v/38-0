import { BR_CHECKOUT_PLANS } from './brPlans.ts'
import {
  MULTIPLAYER_DAILY_ATTEMPT_LIMIT,
  MULTIPLAYER_DAILY_MEMBER_ATTEMPT_LIMIT,
} from './multiplayerDaily.ts'

/**
 * The automations that send. welcome-d2, welcome-d5 and active-nonmember were turned off on 18/11/2026.
 * annual-switch-v1 (0216) offers the annual card plan to a member who pays every month.
 */
export const EMAIL_CAMPAIGN_IDS = [
  'checkout-abandoned-v1',
  'pix-renewal-v1',
  'trial-ending-v1',
  'daily-lost-v1',
  'welcome-d0-v1',
  'member-expired-v1',
  'cta-winback-v1',
  'annual-switch-v1',
] as const
export type EmailCampaignId = typeof EMAIL_CAMPAIGN_IDS[number]
export type EmailLanguage = 'pt' | 'en'
export type EmailVariant = 'a' | 'b'

/** The trial a `trial-ending-v1` email is about (membership_trial_reminders_due). */
export interface TrialEndingFacts {
  /** The first charge, ISO. The email prints its day in Brasília. */
  firstChargeAt: string
  /** The monthly amount of the plan, from the plan catalog. */
  amountBrl: number
  method: 'card' | 'pix'
}

export interface EmailTemplateInput {
  ctaUrl: string
  unsubscribeUrl: string
  variant?: EmailVariant
  /** Required by `trial-ending-v1`, ignored by the others. */
  trial?: TrialEndingFacts
}

export interface RenderedEmailTemplate {
  subject: string
  html: string
  text: string
}

type TemplateRenderer = (input: EmailTemplateInput) => RenderedEmailTemplate
export function escapeEmailHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}

function layout(opts: {
  preview: string
  greeting: string
  /** The paragraphs between the greeting and the button, already escaped. */
  bodyHtml: string
  ctaLabel: string
  ctaUrl: string
  outro?: string
  signoff: string
  contactLine: string
  unsubscribeUrl: string
  unsubscribeLabel: string
  unsubscribeLinkLabel?: string
}): string {
  const ctaUrl = escapeEmailHtml(opts.ctaUrl)
  const unsubscribeUrl = escapeEmailHtml(opts.unsubscribeUrl)
  // Matches the voice/structure of the emails the owner already sends by hand (casual, personal).
  return `<!doctype html>
<html>
  <body style="margin:0;padding:16px;background:#ffffff;color:#222222;font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.6;">
    <div style="display:none;max-height:0;overflow:hidden;opacity:0;">${escapeEmailHtml(opts.preview)}</div>
    <p>${escapeEmailHtml(opts.greeting)}</p>
    ${opts.bodyHtml}
    <p style="margin:24px 0;font-size:18px;font-weight:bold;"><a href="${ctaUrl}" style="display:inline-block;padding:14px 22px;background:#173f30;color:#ffffff;text-decoration:none;border-radius:6px;">${escapeEmailHtml(opts.ctaLabel)}</a></p>
${opts.outro === undefined ? '' : `    <p>${escapeEmailHtml(opts.outro)}</p>\n`}    <p>${escapeEmailHtml(opts.signoff)}</p>
    <p style="font-style:italic;font-size:13px;">${opts.contactLine}</p>
    <p style="text-align:center;color:#888888;font-size:12px;margin-top:28px;">${
    escapeEmailHtml(opts.unsubscribeLabel)
  } <a href="${unsubscribeUrl}" style="color:#888888;">${escapeEmailHtml(opts.unsubscribeLinkLabel ?? 'aqui')}</a>.</p>
  </body>
</html>`
}

interface CampaignCopy {
  subject: string
  preview: string
  greeting: string
  intro: string
  perks: string
  price: string
  secondary: string
  ctaLabel: string
  outro: string
}

/** The sign-off, contact line and unsubscribe line every automation ends with. */
function emailFooter(language: EmailLanguage) {
  const portuguese = language === 'pt'
  return {
    signoff: portuguese ? 'Time 38zero' : 'Team 38zero',
    contactHtml: portuguese
      ? 'Dúvidas? Sugestões? Manda um e-mail pra <a href="mailto:pedro@38zero.com.br">pedro@38zero.com.br</a>'
      : 'Questions? Suggestions? Email <a href="mailto:pedro@38zero.com.br">pedro@38zero.com.br</a>',
    contactText: portuguese
      ? 'Dúvidas? Sugestões? Manda um e-mail pra pedro@38zero.com.br'
      : 'Questions? Suggestions? Email pedro@38zero.com.br',
    unsubscribeLabel: portuguese
      ? 'Se você desejar cancelar nossa newsletter, clique'
      : 'To unsubscribe from our newsletter, click',
    unsubscribeLinkLabel: portuguese ? undefined : 'here',
    unsubscribeTextLabel: portuguese ? 'Cancelar a newsletter' : 'Unsubscribe',
  }
}

function campaignTemplate(
  copy: CampaignCopy,
  language: EmailLanguage,
): TemplateRenderer {
  const footer = emailFooter(language)
  return ({ ctaUrl, unsubscribeUrl }) => ({
    subject: copy.subject,
    html: layout({
      preview: copy.preview,
      greeting: copy.greeting,
      bodyHtml: `<p>${escapeEmailHtml(copy.intro)}</p>
    <p><strong>${escapeEmailHtml(copy.perks)}</strong></p>
    <p>${escapeEmailHtml(copy.price)}<br>${escapeEmailHtml(copy.secondary)}</p>`,
      ctaLabel: copy.ctaLabel,
      ctaUrl,
      outro: copy.outro,
      signoff: footer.signoff,
      contactLine: footer.contactHtml,
      unsubscribeUrl,
      unsubscribeLabel: footer.unsubscribeLabel,
      unsubscribeLinkLabel: footer.unsubscribeLinkLabel,
    }),
    text: [
      copy.greeting,
      '',
      copy.intro,
      '',
      copy.perks,
      '',
      `${copy.price} ${copy.secondary}`,
      '',
      `${copy.ctaLabel}: ${ctaUrl}`,
      '',
      copy.outro,
      '',
      footer.signoff,
      footer.contactText,
      '',
      `${footer.unsubscribeTextLabel}: ${unsubscribeUrl}`,
    ].join('\n'),
  })
}

const BRASILIA_OFFSET_MS = -3 * 60 * 60 * 1_000
const MONTHS_EN = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']

/** The day of an instant in Brasília (no daylight saving time since 2019): `dd/mm` in pt, `November 27` in en. */
export function trialChargeDay(iso: string, language: EmailLanguage): string {
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) throw new Error('trial-ending-invalid-date')
  const local = new Date(ms + BRASILIA_OFFSET_MS)
  const day = local.getUTCDate()
  const month = local.getUTCMonth()
  return language === 'pt'
    ? `${String(day).padStart(2, '0')}/${String(month + 1).padStart(2, '0')}`
    : `${MONTHS_EN[month]} ${day}`
}

/**
 * The warning two days before the first charge of the free trial (docs/member-trial.md). A billing
 * notice: the day and the amount of the charge, how to keep going and how to cancel. No perks.
 */
function trialEndingTemplate(language: EmailLanguage, trial: TrialEndingFacts | undefined): TemplateRenderer {
  if (!trial || !Number.isFinite(trial.amountBrl) || trial.amountBrl <= 0) throw new Error('trial-ending-missing-trial')
  const day = trialChargeDay(trial.firstChargeAt, language)
  const amount = `R$${trial.amountBrl}`
  const portuguese = language === 'pt'
  const way = trial.method === 'pix'
    ? (portuguese ? 'no PIX Automático' : 'with Automatic PIX')
    : (portuguese ? 'no cartão' : 'to your card')
  const copy = portuguese
    ? {
      subject: `Seu teste grátis do Membro termina em ${day}`,
      preview: `Se não quiser pagar, cancele até ${day} em Minha assinatura.`,
      greeting: 'Fala, craque!',
      body: `Em ${day} cobramos ${amount} ${way} e a assinatura de Membro segue todo mês. Se quiser continuar, não precisa fazer nada. Se não quiser pagar, cancele até lá em Minha assinatura: é um toque e nada é cobrado.`,
      ctaLabel: 'Ver minha assinatura',
    }
    : {
      subject: `Your free Member trial ends on ${day}`,
      preview: `If you do not want to pay, cancel in My subscription by ${day}.`,
      greeting: 'Hey, coach!',
      body: `On ${day} we charge ${amount} ${way} and your Member subscription renews every month. To keep it, you do not need to do anything. If you do not want to pay, cancel before then in My subscription: it takes one tap and nothing is charged.`,
      ctaLabel: 'See my subscription',
    }
  const footer = emailFooter(language)
  return ({ ctaUrl, unsubscribeUrl }) => ({
    subject: copy.subject,
    html: layout({
      preview: copy.preview,
      greeting: copy.greeting,
      bodyHtml: `<p>${escapeEmailHtml(copy.body)}</p>`,
      ctaLabel: copy.ctaLabel,
      ctaUrl,
      signoff: footer.signoff,
      contactLine: footer.contactHtml,
      unsubscribeUrl,
      unsubscribeLabel: footer.unsubscribeLabel,
      unsubscribeLinkLabel: footer.unsubscribeLinkLabel,
    }),
    text: [
      copy.greeting,
      '',
      copy.body,
      '',
      `${copy.ctaLabel}: ${ctaUrl}`,
      '',
      footer.signoff,
      footer.contactText,
      '',
      `${footer.unsubscribeTextLabel}: ${unsubscribeUrl}`,
    ].join('\n'),
  })
}


// Every number in the copy comes from the constant the game and the membership page read, so an
// email cannot keep an old limit or an old price. tests/email-templates.test.ts compares each
// email with the membership page (src/membershipPerks.ts) and fails when they diverge.
const card = BR_CHECKOUT_PLANS.card.amount
const pixAutomatic = BR_CHECKOUT_PLANS['pix-recurring'].amount
const pix = BR_CHECKOUT_PLANS.pix.amount
const days = BR_CHECKOUT_PLANS.pix.visibleDays
const annual = BR_CHECKOUT_PLANS['card-annual'].amount
// "12 meses pelo preço de 9": how many monthly payments the annual card plan costs.
const annualInMonths = Math.round(annual / card)

/** What a free player and a member get. The Arena limits are the ones the server enforces. */
export const EMAIL_MEMBER_FACTS = {
  arenaFree: MULTIPLAYER_DAILY_ATTEMPT_LIMIT,
  arenaMember: MULTIPLAYER_DAILY_MEMBER_ATTEMPT_LIMIT,
  // Mirror of dailyChallengeAttemptLimit() in src/entitlements.ts.
  dailyFree: 1,
  dailyMember: 2,
} as const

const { arenaFree, arenaMember, dailyFree, dailyMember } = EMAIL_MEMBER_FACTS
const arenaExtra = arenaMember - arenaFree
const dailyExtra = dailyMember - dailyFree

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`
}

const monthlyPt = pixAutomatic === card
  ? `R$${pixAutomatic}/mês no PIX Automático ou no cartão.`
  : `R$${pixAutomatic}/mês no PIX Automático, R$${card}/mês no cartão.`
const monthlyEn = pixAutomatic === card
  ? `R$${pixAutomatic}/month with Automatic PIX or by card.`
  : `R$${pixAutomatic}/month with Automatic PIX, R$${card}/month by card.`
const pricePt = `${monthlyPt} Anual por R$${annual}/ano.`
const priceEn = `${monthlyEn} Annual membership: R$${annual}/year.`
const pixPt = `Prefere pagar uma vez? PIX avulso: R$${pix}, ${days} dias, sem assinatura.`
const pixEn = `Prefer to pay once? One-time PIX: R$${pix} for ${days} days, with no subscription.`
const annualSwitchPt = `12 meses pelo preço de ${annualInMonths}: R$${annual}/ano no cartão, em vez de R$${pixAutomatic}/mês no PIX Automático ou no cartão.`
const annualSwitchEn = `12 months for the price of ${annualInMonths}: R$${annual}/year by card, instead of R$${pixAutomatic}/month with Automatic PIX or by card.`
// The renewal reminder leads with PIX Automático: the one-off PIX does not renew, and the member
// pays less per month there. The month it charges goes after the days the member still has.
const pixRenewalPt = `No PIX Automático são R$${pixAutomatic}/mês e a renovação é automática. O mês novo começa quando o seu período atual termina: os dias que você já pagou continuam valendo.`
const pixRenewalEn = `Automatic PIX is R$${pixAutomatic}/month and renews for you. The new month starts when your current period ends: the days you already paid for still count.`
const pixRenewalOncePt = `Prefere pagar uma vez? O PIX avulso custa R$${pix} por ${days} dias e não renova sozinho.`
const pixRenewalOnceEn = `Prefer to pay once? One-time PIX is R$${pix} for ${days} days and does not renew by itself.`
const perksPt = `Zero anúncios. ${arenaMember} tentativas por dia na Arena (grátis são ${arenaFree}), ${dailyMember} tentativas no Desafio do Dia, salas privadas e moldura de membro no multiplayer. E ainda: +1 sorteio em todo draft e Temporadas Brasileira e Inglesa completas.`
const perksEn = `No ads. ${arenaMember} Arena attempts a day (free players get ${arenaFree}), ${dailyMember} Daily Challenge attempts, private rooms and a member frame in multiplayer. Plus: +1 re-roll in every draft and full Brazilian and English Seasons.`
// "2 tentativas a mais na Arena e 1 no Desafio do Dia": what a member gets on top of the free limits.
const extraPt = `${plural(arenaExtra, 'tentativa', 'tentativas')} a mais por dia na Arena e ${dailyExtra} no Desafio do Dia`
const extraEn = `${plural(arenaExtra, 'extra Arena attempt', 'extra Arena attempts')} a day and ${dailyExtra} in the Daily Challenge`
const dailyFactPt = `Quem joga grátis tem ${plural(dailyFree, 'tentativa', 'tentativas')} por dia no Desafio do Dia; membro tem ${dailyMember}.`
const dailyFactEn = `Free players get ${plural(dailyFree, 'Daily Challenge attempt', 'Daily Challenge attempts')} a day; members get ${dailyMember}.`

/** The sales automations and the Pix renewal reminder: one fixed copy each. */
type FixedCopyCampaign = Exclude<EmailCampaignId, 'trial-ending-v1'>

const copy: Record<FixedCopyCampaign, Record<EmailLanguage, CampaignCopy>> = {
  'checkout-abandoned-v1': {
    pt: { subject: 'Falta concluir tua assinatura no 38-0', preview: 'Zero anúncios, mais tentativas na Arena e salas com os amigos.', greeting: 'Fala, craque!',
      intro: 'Você começou a assinatura, mas o pagamento ainda não foi confirmado. Se quiser continuar, o botão abaixo te leva aos planos para tentar de novo.',
      perks: perksPt, price: pricePt, secondary: pixPt, ctaLabel: 'Retomar minha assinatura',
      outro: 'Se o pagamento falhou, você pode escolher outra forma de pagar. Já pagou? Confira sua conta antes de tentar novamente.' },
    en: { subject: 'Finish your 38-0 membership', preview: 'No ads, more Arena attempts and rooms with friends.', greeting: 'Hey, coach!',
      intro: 'You started a membership, but payment has not been confirmed. Return to the plans to continue when you are ready.',
      perks: perksEn, price: priceEn, secondary: pixEn, ctaLabel: 'Continue my membership',
      outro: 'If payment failed, you can choose another method. Already paid? Check your account before paying again.' },
  },
  'welcome-d0-v1': {
    pt: { subject: 'Teu primeiro time no 38-0 começa aqui', preview: 'Escolhe os jogadores, monta o elenco e vê até onde ele chega.', greeting: 'Fala, craque!',
      intro: 'Bem-vindo ao 38-0. Começa pelo Desafio do Dia: monta teu time com os jogadores do draft e tenta chegar ao título.',
      perks: 'Você já pode jogar de graça. Não precisa assinar para fazer a primeira campanha.',
      price: `Se curtir, membro joga sem anúncios, ganha ${extraPt} e pode criar salas privadas com os amigos.`,
      secondary: 'Por enquanto, a missão é simples: entrar em campo.', ctaLabel: 'Jogar meu primeiro draft', outro: 'O time é teu. Bora ver o que ele consegue fazer?' },
    en: { subject: 'Your first 38-0 squad starts here', preview: 'Pick your players, build your squad and see how far it goes.', greeting: 'Hey, coach!',
      intro: 'Welcome to 38-0. Start with the Daily Challenge: build your team from the draft and try to win the title.',
      perks: 'You can already play for free. No membership needed for your first run.',
      price: `If you enjoy it, members play without ads, get ${extraEn} and can host private rooms with friends.`,
      secondary: 'For now, just get your team onto the pitch.', ctaLabel: 'Play my first draft', outro: 'Your team. Your decisions. See how far you can go.' },
  },
  'daily-lost-v1': {
    pt: { subject: 'Hoje tem outro Desafio do Dia pra buscar o título', preview: 'Volta à prancheta. A próxima escalação pode ser a tua melhor.', greeting: 'Fala, craque!',
      intro: 'O último desafio ficou pelo caminho. Hoje tem uma nova chance de montar teu time e disputar o ranking.',
      perks: dailyFactPt, price: `Membro também joga sem anúncios, tem ${arenaMember} tentativas por dia na Arena e cria salas privadas no multiplayer.`,
      secondary: pricePt, ctaLabel: 'Voltar ao jogo', outro: 'Primeiro, monta teu time. Os planos de membro ficam disponíveis no jogo quando quiser conhecer.' },
    en: { subject: 'A new Daily Challenge. Another shot at the title.', preview: 'Back to the tactics board. Your next squad could be your best.', greeting: 'Hey, coach!',
      intro: 'The last challenge got away. Today brings a new chance to draft your team and compete in the ranking.',
      perks: dailyFactEn, price: `Members also play without ads, get ${arenaMember} Arena attempts a day and host private multiplayer rooms.`,
      secondary: priceEn, ctaLabel: 'Back to the game', outro: 'Build your squad first. You can find the membership plans in the game whenever you want.' },
  },
  'pix-renewal-v1': {
    pt: { subject: 'Teu acesso está perto de vencer. Ativa a renovação automática?', preview: 'PIX Automático: renova sozinho e você não perde a moldura de membro.', greeting: 'Fala, craque!',
      intro: `Teu período de membro termina nos próximos dias. Ativa a renovação automática pra continuar sem anúncios, com ${extraPt} e a moldura de membro no multiplayer.`,
      perks: perksPt, price: pixRenewalPt, secondary: pixRenewalOncePt, ctaLabel: 'Ativar renovação automática',
      outro: 'Você cancela quando quiser em Minha assinatura. Se preferir parar por aqui, continua podendo jogar os modos gratuitos.' },
    en: { subject: 'Your membership is ending soon. Turn on automatic renewal?', preview: 'Automatic PIX renews for you, so you keep your member frame.', greeting: 'Hey, coach!',
      intro: `Your member access expires in the next few days. Turn on automatic renewal to keep playing without ads, with ${extraEn} and your member frame in multiplayer.`,
      perks: perksEn, price: pixRenewalEn, secondary: pixRenewalOnceEn, ctaLabel: 'Turn on automatic renewal',
      outro: 'You can cancel any time in My subscription. If you choose not to renew, you can still play the free modes.' },
  },
  'member-expired-v1': {
    pt: { subject: 'Bora voltar a jogar sem anúncios?', preview: 'Teu acesso venceu. Os planos para voltar estão aqui.', greeting: 'Fala, craque!',
      intro: `Teu período de membro terminou. Reativa pra jogar sem anúncios de novo, recuperar ${extraPt} e voltar a criar salas privadas com os amigos.`,
      perks: perksPt, price: pricePt, secondary: pixPt, ctaLabel: 'Reativar meu acesso', outro: 'Sem pressa: os modos gratuitos continuam disponíveis enquanto você decide.' },
    en: { subject: 'Ready to play without ads again?', preview: 'Your access expired. Here are the plans to get back in.', greeting: 'Hey, coach!',
      intro: `Your membership has ended. Reactivate to remove ads, get back ${extraEn} and host private rooms with friends again.`,
      perks: perksEn, price: priceEn, secondary: pixEn, ctaLabel: 'Reactivate my access', outro: 'The free modes remain available while you decide.' },
  },
  // A member who pays every month, from the 3rd day after the second payment (0216). The annual card
  // plan of the catalog: its year starts where the paid period ends, and its first payment ends the
  // monthly card subscription or the PIX Automático mandate.
  'annual-switch-v1': {
    pt: { subject: `12 meses pelo preço de ${annualInMonths}: troca pro anual?`, preview: `R$${annual}/ano no cartão em vez de R$${pixAutomatic}/mês. Os dias já pagos continuam teus.`, greeting: 'Fala, craque!',
      intro: 'Valeu por seguir com a gente como membro do 38-0. Tua assinatura já passou do segundo mês, então aqui vai uma troca que sai mais em conta: o plano anual.',
      perks: annualSwitchPt, price: 'O anual começa quando terminar o período que você já pagou, e a cobrança mensal para assim que o anual for pago. Nenhum dia pago se perde.',
      secondary: `Os benefícios continuam os mesmos: ${perksPt}`, ctaLabel: 'Trocar para o anual',
      outro: 'Prefere seguir no mensal? Não precisa fazer nada: tua assinatura continua como está.' },
    en: { subject: `12 months for the price of ${annualInMonths}: switch to yearly?`, preview: `R$${annual}/year by card instead of R$${pixAutomatic}/month. The days you already paid for stay yours.`, greeting: 'Hey, coach!',
      intro: 'Thanks for staying with 38-0 as a member. Your membership is past its second month, so here is a switch that costs less: the yearly plan.',
      perks: annualSwitchEn, price: 'The year starts when the period you already paid for ends, and the monthly charge stops once the year is paid. No paid day is lost.',
      secondary: `The benefits stay the same: ${perksEn}`, ctaLabel: 'Switch to yearly',
      outro: 'Prefer to stay monthly? You do not need to do anything: your membership stays as it is.' },
  },
  'cta-winback-v1': {
    pt: { subject: 'Ainda pensando em ser membro do 38-0?', preview: `Sem anúncios, ${arenaMember} tentativas por dia na Arena e ${dailyMember} tentativas no Desafio do Dia.`, greeting: 'Fala, craque!',
      intro: `Você abriu as vantagens de membro. Aqui vai o principal: joga sem anúncios, ganha ${extraPt}, cria salas privadas com os amigos e leva a moldura de membro pro multiplayer.`,
      perks: perksPt, price: pricePt, secondary: pixPt, ctaLabel: 'Rever os planos e benefícios', outro: 'PIX Automático, cartão ou PIX avulso: os benefícios são os mesmos. Escolhe o que fizer sentido pra você.' },
    en: { subject: 'Still thinking about 38-0 membership?', preview: `No ads, ${arenaMember} Arena attempts a day and ${dailyMember} Daily Challenge attempts.`, greeting: 'Hey, coach!',
      intro: `You checked out member benefits. Here is what matters: no ads, ${extraEn}, private rooms with friends and a member frame in multiplayer.`,
      perks: perksEn, price: priceEn, secondary: pixEn, ctaLabel: 'See plans and benefits again', outro: 'Automatic PIX, card or one-time PIX: the benefits are the same. Pick what works for you.' },
  },
}

export function renderEmailTemplate(campaign: EmailCampaignId, language: EmailLanguage, input: EmailTemplateInput): RenderedEmailTemplate {
  if (campaign === 'trial-ending-v1' && (language === 'pt' || language === 'en')) {
    return trialEndingTemplate(language, input.trial)(input)
  }
  let selected = copy[campaign as FixedCopyCampaign]?.[language]
  if (!selected) throw new Error(`unsupported-email-template:${campaign}:${language}`)
  if (input.variant === 'b' && campaign === 'cta-winback-v1') {
    // Two rooms a member creates in every season: no launch lock holds the Champions or the
    // Libertadores (./multiplayerCreateLock.ts; tests/email-templates.test.ts asks the table).
    selected = { ...selected,
      subject: language === 'pt' ? 'Tua sala. Teus amigos. A próxima taça.' : 'Your room. Your friends. The next trophy.',
      intro: language === 'pt' ? 'Como membro, você cria salas de Champions e Libertadores no multiplayer. Teus amigos entram pelo convite sem precisar assinar. A disputa pela glória eterna fica por conta de vocês.' : 'Members can host Champions and Libertadores multiplayer rooms. Your friends can join through an invitation without subscribing. You bring the rivalry.',
      ctaLabel: language === 'pt' ? 'Ver planos para criar minha sala' : 'See plans to host my room',
    }
  }
  return campaignTemplate(selected, language)(input)
}
