// Builds the six payloads of the Black Friday 2026 email: the offer and the last-call reminder, in
// Portuguese, English and Spanish. `node campaigns/black-friday-2026/build.mjs` rewrites the JSON
// files of this folder; tests/black-friday-email.test.ts fails when a file differs from what this
// module builds, or when a price or the end of the offer differs from what the server sells.
//
// A payload is bound to its campaign id by a hash on the first send: after that, changed copy
// needs a new campaign id (supabase/functions/email-broadcast/AGENT_RUNBOOK.md).
import { writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

/** What the server sells (membership_promos `black-2026-*`, brPlans.ts). The test compares them. */
export const BLACK_FRIDAY_EMAIL_FACTS = {
  /** The last second of the offer: Friday 27/11/2026, 23:59:59 in Brasília. */
  endsAt: '2026-11-28T02:59:59Z',
  memberYear: 59,
  memberYearRegular: 90,
  patronYear: 179,
  patronYearRegular: 360,
  pixAutomaticMonth: 10,
  memberYearUsd: 29,
  memberYearRegularUsd: 45,
  patronYearUsd: 89,
  patronYearRegularUsd: 180,
  arenaFree: 3,
  arenaMember: 5,
  dailyMember: 2,
}

export const BLACK_FRIDAY_EMAIL_LANGUAGES = ['pt', 'en', 'es']
export const BLACK_FRIDAY_EMAIL_KINDS = ['oferta', 'lembrete']

/** The campaign id of each payload. The reminder audience names the id of the offer it follows. */
export function blackFridayCampaignId(kind, language) {
  return kind === 'oferta' ? `black-friday-2026-${language}` : `black-friday-2026-reminder-${language}`
}

export function blackFridayPayloadFile(kind, language) {
  return `${kind}-${language}.json`
}

const f = BLACK_FRIDAY_EMAIL_FACTS
const brl = (amount) => `R$${amount}`
const usd = (amount) => `US$${amount}`

const COPY = {
  pt: {
    htmlLang: 'pt-BR',
    masthead: 'BLACK FRIDAY',
    greeting: 'Fala, craque!',
    memberTitle: 'MEMBRO · 1 ANO',
    memberLines: [
      'No PIX: um pagamento só, não renova sozinho.',
      `No cartão: ${brl(f.memberYear)} no 1º ano, depois ${brl(f.memberYearRegular)}/ano. Cancela quando quiser.`,
    ],
    was: (price) => `de ${price}`,
    pixTitle: 'PIX AUTOMÁTICO',
    pixTag: 'SEM CARTÃO',
    pixPrice: `${brl(f.pixAutomaticMonth)}/mês`,
    pixLines: ['Prefere pagar por mês? Você autoriza uma vez no app do banco e ele renova todo mês, sem cartão. Cancela quando quiser.'],
    patronTitle: 'PATRONO · 1 ANO',
    patronLines: [
      'Tudo do membro, mais escudo e estádio do seu clube, entrada na sala e molduras animadas.',
      `No PIX ou no cartão. No cartão, depois ${brl(f.patronYearRegular)}/ano.`,
    ],
    perksTitle: 'O QUE O MEMBRO LEVA',
    perks: `Zero anúncios. ${f.arenaMember} tentativas por dia na Arena (grátis são ${f.arenaFree}) e ${f.dailyMember} no Desafio do Dia. Salas privadas e moldura de membro no multiplayer. +1 sorteio em todo draft, ligas privadas e as Temporadas Brasileira e Inglesa completas.`,
    fine: 'Preços em reais, só no site. A Black Friday termina na sexta, 27/11, às 23h59 (Brasília).',
    signoff: 'Time 38-0',
    contactLead: 'Dúvidas? É só responder este e-mail ou escrever para',
    unsubscribe: 'Não quero mais receber estes e-mails',
    unsubscribeText: 'Cancelar e-mails',
    oferta: {
      subject: `Black Friday 38-0: um ano de membro por ${brl(f.memberYear)}`,
      preview: `Até sexta, 27/11, às 23h59. Ou ${brl(f.pixAutomaticMonth)} por mês no PIX Automático, sem cartão.`,
      kicker: 'O MELHOR PREÇO DO ANO · ATÉ SEXTA, 27/11',
      headline: `Um ano de membro por ${brl(f.memberYear)}`,
      intro: `A Black Friday do 38-0 está no ar: até sexta, 27/11, às 23h59 (Brasília), um ano inteiro de membro sai por ${brl(f.memberYear)}. O preço normal é ${brl(f.memberYearRegular)}.`,
      cta: 'Ver a oferta',
    },
    lembrete: {
      subject: `Acaba sexta: um ano de membro do 38-0 por ${brl(f.memberYear)}`,
      preview: `A Black Friday do 38-0 termina em 27/11, às 23h59. Depois, o ano volta para ${brl(f.memberYearRegular)}.`,
      kicker: 'ÚLTIMA CHAMADA · ATÉ SEXTA, 27/11',
      headline: 'A Black Friday acaba sexta',
      intro: `Você abriu as vantagens de membro, então vale o aviso: a Black Friday do 38-0 termina na sexta, 27/11, às 23h59 (Brasília). Até lá, um ano inteiro de membro sai por ${brl(f.memberYear)}. Depois, volta para ${brl(f.memberYearRegular)}.`,
      cta: `Garantir meu ano por ${brl(f.memberYear)}`,
    },
  },
  en: {
    htmlLang: 'en',
    masthead: 'BLACK FRIDAY',
    greeting: 'Hey, coach!',
    memberTitle: 'MEMBER · 1 YEAR',
    memberLines: [
      'By PIX: one payment, it does not renew on its own.',
      `By card: ${brl(f.memberYear)} for the first year, then ${brl(f.memberYearRegular)}/year. Cancel anytime.`,
      `Outside Brazil: ${usd(f.memberYearUsd)} for the first year by card, then ${usd(f.memberYearRegularUsd)}/year.`,
    ],
    was: (price) => `was ${price}`,
    pixTitle: 'AUTOMATIC PIX',
    pixTag: 'NO CARD',
    pixPrice: `${brl(f.pixAutomaticMonth)}/month`,
    pixLines: ['Prefer to pay monthly? In Brazil you authorize it once in your bank app and it renews every month, with no card. Cancel anytime.'],
    patronTitle: 'PATRON · 1 YEAR',
    patronLines: [
      'Everything the Member gets, plus your club crest and stadium, a room entrance and animated frames.',
      `By PIX or card. By card, then ${brl(f.patronYearRegular)}/year.`,
      `Outside Brazil: ${usd(f.patronYearUsd)} for the first year by card, then ${usd(f.patronYearRegularUsd)}/year.`,
    ],
    perksTitle: 'WHAT A MEMBER GETS',
    perks: `No ads. ${f.arenaMember} Arena attempts a day (free players get ${f.arenaFree}) and ${f.dailyMember} in the Daily Challenge. Private rooms and a member frame in multiplayer. +1 re-roll in every draft, private leagues and the full Brazilian and English Seasons.`,
    fine: 'Website only. Prices in BRL in Brazil and in US dollars everywhere else. The Black Friday ends on Friday, Nov 27, at 23:59 (Brasília time).',
    signoff: 'Team 38-0',
    contactLead: 'Questions? Just reply to this email or write to',
    unsubscribe: 'I no longer want these emails',
    unsubscribeText: 'Unsubscribe',
    oferta: {
      subject: `38-0 Black Friday: a full year of membership for ${brl(f.memberYear)} or ${usd(f.memberYearUsd)}`,
      preview: `Until Friday, Nov 27, 23:59 (Brasília time). In Brazil you can also pay ${brl(f.pixAutomaticMonth)} a month with Automatic PIX.`,
      kicker: 'THE BEST PRICE OF THE YEAR · UNTIL FRIDAY, NOV 27',
      headline: `A full year of membership for ${brl(f.memberYear)}`,
      intro: `The 38-0 Black Friday is on: until Friday, Nov 27, at 23:59 (Brasília time), a full year of membership costs ${brl(f.memberYear)} in Brazil (regular price ${brl(f.memberYearRegular)}) or ${usd(f.memberYearUsd)} by card everywhere else (regular price ${usd(f.memberYearRegularUsd)}).`,
      cta: 'See the offer',
    },
    lembrete: {
      subject: `Ends Friday: a year of 38-0 membership for ${brl(f.memberYear)} or ${usd(f.memberYearUsd)}`,
      preview: `The 38-0 Black Friday ends on Nov 27, at 23:59 (Brasília time). After that the year is back to ${brl(f.memberYearRegular)} (${usd(f.memberYearRegularUsd)}).`,
      kicker: 'LAST CALL · UNTIL FRIDAY, NOV 27',
      headline: 'The Black Friday ends on Friday',
      intro: `You looked at the member benefits, so here is a heads-up: the 38-0 Black Friday ends on Friday, Nov 27, at 23:59 (Brasília time). Until then a full year of membership costs ${brl(f.memberYear)} in Brazil or ${usd(f.memberYearUsd)} by card everywhere else. After that it is back to ${brl(f.memberYearRegular)} (${usd(f.memberYearRegularUsd)}).`,
      cta: 'Get my year',
    },
  },
  es: {
    htmlLang: 'es',
    masthead: 'BLACK FRIDAY',
    greeting: '¡Hola, crack!',
    memberTitle: 'MIEMBRO · 1 AÑO',
    memberLines: [
      'Con PIX: un pago único, no se renueva solo.',
      `Con tarjeta: ${brl(f.memberYear)} el 1.er año, después ${brl(f.memberYearRegular)}/año. Cancela cuando quieras.`,
      `Fuera de Brasil: ${usd(f.memberYearUsd)} el 1.er año con tarjeta, después ${usd(f.memberYearRegularUsd)}/año.`,
    ],
    was: (price) => `antes ${price}`,
    pixTitle: 'PIX AUTOMÁTICO',
    pixTag: 'SIN TARJETA',
    pixPrice: `${brl(f.pixAutomaticMonth)}/mes`,
    pixLines: ['¿Prefieres pagar por mes? En Brasil lo autorizas una vez en la app del banco y se renueva cada mes, sin tarjeta. Cancela cuando quieras.'],
    patronTitle: 'PATRONO · 1 AÑO',
    patronLines: [
      'Todo lo que tiene el Miembro, más el escudo y el estadio de tu club, entrada a la sala y marcos animados.',
      `Con PIX o tarjeta. Con tarjeta, después ${brl(f.patronYearRegular)}/año.`,
      `Fuera de Brasil: ${usd(f.patronYearUsd)} el 1.er año con tarjeta, después ${usd(f.patronYearRegularUsd)}/año.`,
    ],
    perksTitle: 'LO QUE RECIBE EL MIEMBRO',
    perks: `Cero anuncios. ${f.arenaMember} intentos al día en la Arena (gratis son ${f.arenaFree}) y ${f.dailyMember} en el Desafío del Día. Salas privadas y marco de miembro en el multijugador. +1 sorteo en cada draft, ligas privadas y las Temporadas Brasileña e Inglesa completas.`,
    fine: 'Solo en el sitio. Precios en reales en Brasil y en dólares en el resto del mundo. La Black Friday termina el viernes 27/11, a las 23:59 (hora de Brasilia).',
    signoff: 'Equipo 38-0',
    contactLead: '¿Dudas? Responde a este correo o escribe a',
    unsubscribe: 'No quiero recibir más estos correos',
    unsubscribeText: 'Cancelar correos',
    oferta: {
      subject: `Black Friday 38-0: un año de miembro por ${brl(f.memberYear)} o ${usd(f.memberYearUsd)}`,
      preview: `Hasta el viernes 27/11, a las 23:59 (hora de Brasilia). En Brasil también puedes pagar ${brl(f.pixAutomaticMonth)} al mes con PIX Automático.`,
      kicker: 'EL MEJOR PRECIO DEL AÑO · HASTA EL VIERNES 27/11',
      headline: `Un año de miembro por ${brl(f.memberYear)}`,
      intro: `La Black Friday de 38-0 está activa: hasta el viernes 27/11, a las 23:59 (hora de Brasilia), un año entero de miembro cuesta ${brl(f.memberYear)} en Brasil (precio normal ${brl(f.memberYearRegular)}) o ${usd(f.memberYearUsd)} con tarjeta en el resto del mundo (precio normal ${usd(f.memberYearRegularUsd)}).`,
      cta: 'Ver la oferta',
    },
    lembrete: {
      subject: `Termina el viernes: un año de miembro de 38-0 por ${brl(f.memberYear)} o ${usd(f.memberYearUsd)}`,
      preview: `La Black Friday de 38-0 termina el 27/11, a las 23:59 (hora de Brasilia). Después, el año vuelve a ${brl(f.memberYearRegular)} (${usd(f.memberYearRegularUsd)}).`,
      kicker: 'ÚLTIMA LLAMADA · HASTA EL VIERNES 27/11',
      headline: 'La Black Friday termina el viernes',
      intro: `Viste las ventajas de miembro, así que va el aviso: la Black Friday de 38-0 termina el viernes 27/11, a las 23:59 (hora de Brasilia). Hasta entonces, un año entero de miembro cuesta ${brl(f.memberYear)} en Brasil o ${usd(f.memberYearUsd)} con tarjeta en el resto del mundo. Después vuelve a ${brl(f.memberYearRegular)} (${usd(f.memberYearRegularUsd)}).`,
      cta: 'Quiero mi año',
    },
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
 * breaks between words and never leaves the arrow alone on a second line.
 */
function button(label, url, colors) {
  return `<table role="presentation" cellspacing="0" cellpadding="0" border="0"><tr><td bgcolor="${colors.background}" style="border-radius:0;text-align:center"><a href="${esc(url)}" style="display:inline-block;padding:15px 22px;border:3px solid ${colors.border};border-radius:0;font:400 21px/1.1 ${FONT.display};text-transform:uppercase;color:${colors.text};text-decoration:none">${esc(label)}&nbsp;&nbsp;↗</a></td></tr></table>`
}

function offerBox({ title, tag, price, was, lines, highlight }) {
  const background = highlight ? '#0e4f27' : '#f1e7d3'
  const text = highlight ? '#f1e7d3' : '#221c13'
  const accent = highlight ? '#f0b313' : '#bd3327'
  const tagHtml = tag
    ? ` <span style="display:inline-block;margin-left:8px;padding:2px 7px;background:#f0b313;color:#221c13;font:700 10px/1.5 ${FONT.mono};letter-spacing:1.2px">${esc(tag)}</span>`
    : ''
  const wasHtml = was
    ? ` <span style="font:400 17px/1 ${FONT.body};color:${highlight ? '#d8cdb6' : '#6b6152'};text-decoration:line-through">${esc(was)}</span>`
    : ''
  return `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin:0 0 14px;border:2px solid #221c13;background:${background}" bgcolor="${background}"><tr><td style="padding:16px 18px;color:${text}">
<p style="margin:0 0 6px;color:${accent};font:700 11px/1.5 ${FONT.mono};letter-spacing:1.8px">${esc(title)}${tagHtml}</p>
<p class="price" style="margin:0 0 8px;font:400 40px/1 ${FONT.display};color:${text}">${esc(price)}${wasHtml}</p>
${lines.map((line) => `<p style="margin:0 0 4px;font-size:16px;line-height:1.45;color:${text}">${esc(line)}</p>`).join('\n')}
</td></tr></table>`
}

function html(language, kind) {
  const copy = COPY[language]
  const email = copy[kind]
  const url = offerUrl(language)
  return `<!doctype html>
<html lang="${copy.htmlLang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><title>38-0 · ${esc(email.subject)}</title>
<style>
@font-face{font-family:'Anton';font-style:normal;font-weight:400;src:url('https://38zero.com.br/fonts/anton-latin.woff2') format('woff2')}
@font-face{font-family:'Archivo Narrow';font-style:normal;font-weight:100 900;src:url('https://38zero.com.br/fonts/archivo-narrow-normal-latin.woff2') format('woff2')}
@font-face{font-family:'Courier Prime';font-style:normal;font-weight:700;src:url('https://38zero.com.br/fonts/courier-prime-700-latin.woff2') format('woff2')}
@media only screen and (max-width:620px){.outer{padding:12px 8px!important}.pad{padding-left:22px!important;padding-right:22px!important}.headline{font-size:36px!important}.brand{font-size:42px!important}.price{font-size:34px!important}}</style></head>
<body style="margin:0;padding:0;background:#e6d9bf;background-image:radial-gradient(#221c1312 1px,transparent 1px);background-size:7px 7px;color:#221c13;-webkit-text-size-adjust:100%;font-family:${FONT.body}">
<div style="display:none;font-size:1px;line-height:1px;max-height:0;max-width:0;opacity:0;overflow:hidden;mso-hide:all">${esc(email.preview)}</div>
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" bgcolor="#e6d9bf"><tr><td class="outer" align="center" style="padding:28px 12px">
<!--[if mso]><table role="presentation" width="600" align="center"><tr><td><![endif]-->
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:600px;border:1px solid #221c13;background:#f1e7d3" bgcolor="#f1e7d3">
<tr><td class="pad" style="padding:16px 34px;border-bottom:2px solid #221c13"><table role="presentation" width="100%"><tr><td class="brand" style="font:400 52px/1 ${FONT.display};letter-spacing:0"><span style="color:#0e4f27">38</span><span style="color:#221c13">-</span><span style="color:#bd3327">0</span></td><td align="right" style="font:700 11px/1.7 ${FONT.mono};letter-spacing:1.4px">${esc(copy.masthead)}</td></tr></table></td></tr>
<tr><td class="pad" style="padding:30px 34px;background:#17140f;color:#f1e7d3" bgcolor="#17140f">
<p style="margin:0 0 16px;font:700 11px/1.5 ${FONT.mono};letter-spacing:2px;color:#f0b313">${esc(email.kicker)}</p>
<h1 class="headline" style="margin:0 0 18px;font:400 46px/1.02 ${FONT.display};letter-spacing:0;text-transform:uppercase;color:#f1e7d3">${esc(email.headline)}</h1>
<p style="margin:0 0 24px;font-size:18px;line-height:1.5;color:#f1e7d3">${esc(copy.greeting)} ${esc(email.intro)}</p>
${button(email.cta, url, { background: '#f0b313', border: '#f0b313', text: '#17140f' })}
</td></tr>
<tr><td class="pad" style="padding:28px 34px 14px">
${offerBox({ title: copy.memberTitle, price: brl(f.memberYear), was: copy.was(brl(f.memberYearRegular)), lines: copy.memberLines })}
${offerBox({ title: copy.pixTitle, tag: copy.pixTag, price: copy.pixPrice, lines: copy.pixLines, highlight: true })}
${offerBox({ title: copy.patronTitle, price: brl(f.patronYear), was: copy.was(brl(f.patronYearRegular)), lines: copy.patronLines })}
</td></tr>
<tr><td class="pad" style="padding:6px 34px 28px">
<p style="margin:0 0 8px;color:#bd3327;font:700 11px/1.5 ${FONT.mono};letter-spacing:1.8px">${esc(copy.perksTitle)}</p>
<p style="margin:0 0 22px;font-size:17px;line-height:1.5">${esc(copy.perks)}</p>
${button(email.cta, url, { background: '#0e4f27', border: '#221c13', text: '#ffffff' })}
<p style="margin:22px 0 0;font-size:14px;line-height:1.5;color:#4d4435">${esc(copy.fine)}</p>
<p style="margin:14px 0 0;font-size:17px;line-height:1.5"><strong>${esc(copy.signoff)}</strong></p>
</td></tr>
<tr><td class="pad" style="padding:20px 34px;background:#e6d9bf;border-top:1px solid #221c13;color:#4d4435;font-size:12px;line-height:1.7">
${esc(copy.contactLead)} <a href="mailto:${CONTACT}" style="color:#0e4f27">${CONTACT}</a>.<br>
<a href="{{unsubscribe_url}}" style="color:#0e4f27">${esc(copy.unsubscribe)}</a>
</td></tr></table>
<!--[if mso]></td></tr></table><![endif]-->
</td></tr></table></body></html>
`
}

function text(language, kind, campaign) {
  const copy = COPY[language]
  const email = copy[kind]
  return [
    `38-0 · ${copy.masthead}`,
    '',
    email.headline,
    '',
    `${copy.greeting} ${email.intro}`,
    '',
    `${email.cta}: ${textOfferUrl(language, campaign)}`,
    '',
    `${copy.memberTitle}: ${brl(f.memberYear)} (${copy.was(brl(f.memberYearRegular))})`,
    ...copy.memberLines,
    '',
    `${copy.pixTitle}: ${copy.pixPrice}`,
    ...copy.pixLines,
    '',
    `${copy.patronTitle}: ${brl(f.patronYear)} (${copy.was(brl(f.patronYearRegular))})`,
    ...copy.patronLines,
    '',
    copy.perksTitle,
    copy.perks,
    '',
    copy.fine,
    '',
    copy.signoff,
    `${copy.contactLead} ${CONTACT}.`,
    `${copy.unsubscribeText}: {{unsubscribe_url}}`,
    '',
  ].join('\n')
}

/** One payload, as the email-broadcast function takes it. No `from`: the engine names the sender. */
export function blackFridayPayload(kind, language) {
  const campaign = blackFridayCampaignId(kind, language)
  const email = COPY[language][kind]
  return {
    campaign,
    language,
    subject: email.subject,
    previewText: email.preview,
    blocks: [{ type: 'cta' }],
    cta: { label: email.cta, url: offerUrl(language) },
    audience: kind === 'oferta'
      ? 'active-30d-non-members'
      : `benefits-viewers:${blackFridayCampaignId('oferta', language)}`,
    dryRun: true,
    page: 1,
    template: { html: html(language, kind), text: text(language, kind, campaign) },
  }
}

export function blackFridayPayloadJson(kind, language) {
  return `${JSON.stringify(blackFridayPayload(kind, language), null, 2)}\n`
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const folder = dirname(fileURLToPath(import.meta.url))
  for (const kind of BLACK_FRIDAY_EMAIL_KINDS) {
    for (const language of BLACK_FRIDAY_EMAIL_LANGUAGES) {
      writeFileSync(join(folder, blackFridayPayloadFile(kind, language)), blackFridayPayloadJson(kind, language))
    }
  }
}
