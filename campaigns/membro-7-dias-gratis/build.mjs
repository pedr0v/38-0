// Builds the three payloads of the email that announces the 7-day free trial of the membership
// (docs/member-trial.md), in Portuguese, English and Spanish. `node campaigns/membro-7-dias-gratis/build.mjs`
// rewrites the JSON files of this folder; tests/member-trial-email-campaign.test.ts fails when a file
// differs from what this module builds, or when a fact differs from what the server sells.
//
// A payload is bound to its campaign id by a hash on the first send: after that, changed copy
// needs a new campaign id (supabase/functions/email-broadcast/AGENT_RUNBOOK.md).
import { writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

/** What the server sells (0259, `_shared/memberTrial.ts`, brPlans.ts). The test compares them. */
export const MEMBER_TRIAL_EMAIL_FACTS = {
  /** The `membership_promos` row whose window opens and closes the trial. */
  promoKey: 'trial-7d',
  /** Days of free membership before the first charge. */
  trialDays: 7,
  /** The first charge: the monthly card plan (`card`). */
  monthlyCardBrl: 10,
  /** The warning before the first charge (email, push and in game). */
  reminderDaysBefore: 2,
}

export const MEMBER_TRIAL_EMAIL_LANGUAGES = ['pt', 'en', 'es']

/** The perks of the email, by their id in `memberPerks()` (src/membershipPerks.ts), in this order. */
export const MEMBER_TRIAL_EMAIL_PERK_IDS = ['ads', 'daily', 'rooms', 'reroll']

export function memberTrialCampaignId(language) {
  return `membro-7-dias-gratis-${language}`
}

export function memberTrialPayloadFile(language) {
  return `oferta-${language}.json`
}

const f = MEMBER_TRIAL_EMAIL_FACTS
const brl = (amount) => `R$${amount}`

const COPY = {
  pt: {
    htmlLang: 'pt-BR',
    masthead: 'TESTE GRÁTIS',
    subject: `${f.trialDays} dias de Membro grátis no 38-0`,
    preview: `Experimente tudo do Membro por ${f.trialDays} dias. Hoje você não paga nada.`,
    headline: `${f.trialDays} DIAS DE MEMBRO GRÁTIS`,
    intro: 'Pra quem ainda não foi membro: ative o teste e seja Membro na hora, sem pagar nada hoje.',
    perksTitle: 'O QUE O MEMBRO LEVA',
    // memberPerks() of src/membershipPerks.ts, word for word (the test reads them).
    perks: {
      ads: 'Zero anúncios, do sorteio ao apito final',
      daily: '2 chances no Desafio do Dia',
      rooms: 'Salas privadas; os amigos entram grátis',
      reroll: '+1 sorteio em todo draft',
    },
    how: `Como funciona: você cadastra o cartão e não paga nada hoje. No ${f.trialDays}º dia cobramos ${brl(f.monthlyCardBrl)} e a assinatura segue todo mês. Avisamos ${f.reminderDaysBefore} dias antes, por e-mail e no jogo.`,
    cancel: `Cancelar é um toque em Minha assinatura, a qualquer momento dos ${f.trialDays} dias, e nada é cobrado.`,
    fine: null,
    cta: `Começar ${f.trialDays} dias grátis`,
    signoff: 'Time 38-0',
    contactLead: 'Dúvidas? É só responder este e-mail ou escrever para',
    unsubscribe: 'Não quero mais receber estes e-mails',
    unsubscribeText: 'Cancelar e-mails',
  },
  en: {
    htmlLang: 'en',
    masthead: 'FREE TRIAL',
    subject: `${f.trialDays} days of 38-0 Membership, free`,
    preview: `Try everything a Member gets for ${f.trialDays} days. You pay nothing today.`,
    headline: `${f.trialDays} DAYS AS A MEMBER, FREE`,
    intro: 'For players who were never members: start the trial and you are a Member at once, paying nothing today.',
    perksTitle: 'WHAT A MEMBER GETS',
    perks: {
      ads: 'Zero ads, from the draft to the final whistle',
      daily: '2 Daily Challenge attempts',
      rooms: 'Private rooms; friends join free',
      reroll: '+1 re-roll in every draft',
    },
    how: `How it works: you add your card and pay nothing today. On day ${f.trialDays} we charge ${brl(f.monthlyCardBrl)} and the subscription renews every month. We remind you ${f.reminderDaysBefore} days before, by email and in the game.`,
    cancel: `Cancelling is one tap in My subscription, at any time during the ${f.trialDays} days, and nothing is charged.`,
    // The site offers the trial only with Brazilian billing (src/memberTrial.ts): say so to readers abroad.
    fine: 'The trial is on the website only, for payments in Brazil, by card in reais (BRL).',
    cta: `Start ${f.trialDays} days free`,
    signoff: 'Team 38-0',
    contactLead: 'Questions? Just reply to this email or write to',
    unsubscribe: 'I no longer want these emails',
    unsubscribeText: 'Unsubscribe',
  },
  es: {
    htmlLang: 'es',
    masthead: 'PRUEBA GRATIS',
    subject: `${f.trialDays} días de Miembro gratis en 38-0`,
    preview: `Prueba todo lo del Miembro durante ${f.trialDays} días. Hoy no pagas nada.`,
    headline: `${f.trialDays} DÍAS DE MIEMBRO GRATIS`,
    intro: 'Para quien nunca fue miembro: activa la prueba y sé Miembro al instante, sin pagar nada hoy.',
    perksTitle: 'LO QUE RECIBE EL MIEMBRO',
    perks: {
      ads: 'Cero anuncios, del sorteo al pitazo final',
      daily: '2 intentos en el Desafío del Día',
      rooms: 'Salas privadas; los amigos entran gratis',
      reroll: '+1 sorteo en cada draft',
    },
    how: `Cómo funciona: registras tu tarjeta y hoy no pagas nada. El ${f.trialDays}.º día cobramos ${brl(f.monthlyCardBrl)} y la suscripción sigue cada mes. Te avisamos ${f.reminderDaysBefore} días antes, por correo y en el juego.`,
    cancel: `Cancelar es un toque en Mi suscripción, en cualquier momento de los ${f.trialDays} días, y no se cobra nada.`,
    fine: 'La prueba es solo en el sitio, para pagos en Brasil, con tarjeta en reales (BRL).',
    cta: `Empezar ${f.trialDays} días gratis`,
    signoff: 'Equipo 38-0',
    contactLead: '¿Dudas? Responde a este correo o escribe a',
    unsubscribe: 'No quiero recibir más estos correos',
    unsubscribeText: 'Cancelar correos',
  },
}

const CONTACT = 'pedro@38zero.com.br'

function esc(value) {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
}

/** The membership page, in the language of the email. The engine adds the UTM and the token. */
function offerUrl(language) {
  return `https://38zero.com.br/benefits?lang=${language}`
}

/**
 * The link of the plain-text part. The engine adds no UTM there, so it is written here; it adds
 * the token of the recipient, and with the token the app opens in the `lang` of the link.
 */
function textOfferUrl(language, campaign) {
  return `${offerUrl(language)}&utm_source=email&utm_medium=broadcast&utm_campaign=${campaign}&utm_content=text`
}

const FONT = {
  display: "'Anton','Arial Narrow',Impact,sans-serif",
  body: "'Archivo Narrow','Arial Narrow',Arial,sans-serif",
  mono: "'Courier Prime',monospace",
}

/**
 * A button. The arrow is tied to the last word by no-break spaces: on a narrow phone the label
 * breaks between words and never leaves the arrow alone on a second line. The line height leaves
 * room for the cedilla and the accents when the label takes two lines (`COMEÇAR` over `GRÁTIS` at 320 px).
 */
function button(label, url, colors) {
  return `<table role="presentation" cellspacing="0" cellpadding="0" border="0"><tr><td bgcolor="${colors.background}" style="border-radius:0;text-align:center"><a href="${esc(url)}" style="display:inline-block;padding:15px 22px;border:3px solid ${colors.border};border-radius:0;font:400 21px/1.3 ${FONT.display};text-transform:uppercase;color:${colors.text};text-decoration:none">${esc(label)}&nbsp;&nbsp;↗</a></td></tr></table>`
}

function perkLines(copy) {
  return MEMBER_TRIAL_EMAIL_PERK_IDS.map((id) => copy.perks[id])
}

function html(language) {
  const copy = COPY[language]
  const url = offerUrl(language)
  const perks = perkLines(copy)
    .map((line) => `<tr><td valign="top" style="padding:0 10px 8px 0;color:#0e4f27;font:700 17px/1.45 ${FONT.body}">•</td><td style="padding:0 0 8px;font-size:17px;line-height:1.45;color:#221c13">${esc(line)}</td></tr>`)
    .join('\n')
  return `<!doctype html>
<html lang="${copy.htmlLang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><title>38-0 · ${esc(copy.subject)}</title>
<style>
@font-face{font-family:'Anton';font-style:normal;font-weight:400;src:url('https://38zero.com.br/fonts/anton-latin.woff2') format('woff2')}
@font-face{font-family:'Archivo Narrow';font-style:normal;font-weight:100 900;src:url('https://38zero.com.br/fonts/archivo-narrow-normal-latin.woff2') format('woff2')}
@font-face{font-family:'Courier Prime';font-style:normal;font-weight:700;src:url('https://38zero.com.br/fonts/courier-prime-700-latin.woff2') format('woff2')}
@media only screen and (max-width:620px){.outer{padding:12px 8px!important}.pad{padding-left:22px!important;padding-right:22px!important}.headline{font-size:36px!important}.brand{font-size:42px!important}}</style></head>
<body style="margin:0;padding:0;background:#e6d9bf;background-image:radial-gradient(#221c1312 1px,transparent 1px);background-size:7px 7px;color:#221c13;-webkit-text-size-adjust:100%;font-family:${FONT.body}">
<div style="display:none;font-size:1px;line-height:1px;max-height:0;max-width:0;opacity:0;overflow:hidden;mso-hide:all">${esc(copy.preview)}</div>
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" bgcolor="#e6d9bf"><tr><td class="outer" align="center" style="padding:28px 12px">
<!--[if mso]><table role="presentation" width="600" align="center"><tr><td><![endif]-->
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:600px;border:1px solid #221c13;background:#f1e7d3" bgcolor="#f1e7d3">
<tr><td class="pad" style="padding:16px 34px;border-bottom:2px solid #221c13"><table role="presentation" width="100%"><tr><td class="brand" style="font:400 52px/1 ${FONT.display};letter-spacing:0"><span style="color:#0e4f27">38</span><span style="color:#221c13">-</span><span style="color:#bd3327">0</span></td><td align="right" style="font:700 11px/1.7 ${FONT.mono};letter-spacing:1.4px">${esc(copy.masthead)}</td></tr></table></td></tr>
<tr><td class="pad" style="padding:30px 34px;background:#17140f;color:#f1e7d3" bgcolor="#17140f">
<h1 class="headline" style="margin:0 0 18px;font:400 46px/1.02 ${FONT.display};letter-spacing:0;text-transform:uppercase;color:#f1e7d3">${esc(copy.headline)}</h1>
<p style="margin:0 0 24px;font-size:18px;line-height:1.5;color:#f1e7d3">${esc(copy.intro)}</p>
${button(copy.cta, url, { background: '#f0b313', border: '#f0b313', text: '#17140f' })}
</td></tr>
<tr><td class="pad" style="padding:28px 34px 6px">
<p style="margin:0 0 12px;color:#bd3327;font:700 11px/1.5 ${FONT.mono};letter-spacing:1.8px">${esc(copy.perksTitle)}</p>
<table role="presentation" cellspacing="0" cellpadding="0" border="0" style="margin:0 0 14px">
${perks}
</table>
</td></tr>
<tr><td class="pad" style="padding:6px 34px 28px">
<p style="margin:0 0 14px;font-size:17px;line-height:1.5">${esc(copy.how)}</p>
<p style="margin:0 0 22px;font-size:17px;line-height:1.5">${esc(copy.cancel)}</p>
${button(copy.cta, url, { background: '#0e4f27', border: '#221c13', text: '#ffffff' })}
${copy.fine ? `<p style="margin:22px 0 0;font-size:14px;line-height:1.5;color:#4d4435">${esc(copy.fine)}</p>\n` : ''}<p style="margin:14px 0 0;font-size:17px;line-height:1.5"><strong>${esc(copy.signoff)}</strong></p>
</td></tr>
<tr><td class="pad" style="padding:20px 34px;background:#e6d9bf;border-top:1px solid #221c13;color:#4d4435;font-size:12px;line-height:1.7">
${esc(copy.contactLead)} <a href="mailto:${CONTACT}" style="color:#0e4f27">${CONTACT}</a>.<br>
<a href="{{unsubscribe_url}}" style="color:#0e4f27">${esc(copy.unsubscribe)}</a>
</td></tr></table>
<!--[if mso]></td></tr></table><![endif]-->
</td></tr></table></body></html>
`
}

function text(language, campaign) {
  const copy = COPY[language]
  return [
    `38-0 · ${copy.masthead}`,
    '',
    copy.headline,
    '',
    copy.intro,
    '',
    `${copy.cta}: ${textOfferUrl(language, campaign)}`,
    '',
    copy.perksTitle,
    ...perkLines(copy).map((line) => `- ${line}`),
    '',
    copy.how,
    '',
    copy.cancel,
    '',
    ...(copy.fine ? [copy.fine, ''] : []),
    copy.signoff,
    `${copy.contactLead} ${CONTACT}.`,
    `${copy.unsubscribeText}: {{unsubscribe_url}}`,
    '',
  ].join('\n')
}

/** One payload, as the email-broadcast function takes it. No `from`: the engine names the sender. */
export function memberTrialPayload(language) {
  const campaign = memberTrialCampaignId(language)
  const copy = COPY[language]
  return {
    campaign,
    language,
    subject: copy.subject,
    previewText: copy.preview,
    blocks: [{ type: 'cta' }],
    cta: { label: copy.cta, url: offerUrl(language) },
    audience: 'active-30d-non-members',
    dryRun: true,
    page: 1,
    template: { html: html(language), text: text(language, campaign) },
  }
}

export function memberTrialPayloadJson(language) {
  return `${JSON.stringify(memberTrialPayload(language), null, 2)}\n`
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const folder = dirname(fileURLToPath(import.meta.url))
  for (const language of MEMBER_TRIAL_EMAIL_LANGUAGES) {
    writeFileSync(join(folder, memberTrialPayloadFile(language)), memberTrialPayloadJson(language))
  }
}
