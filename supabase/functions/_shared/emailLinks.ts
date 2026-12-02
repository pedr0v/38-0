import type { EmailBroadcastBlock, EmailBroadcastPayload } from './emailBroadcast.ts'

/** Owned domains eligible for broadcast UTM tagging, without a www prefix. */
const ELIGIBLE_HOSTS = new Set(['38zero.com.br', '38nil.fun', '8nil.fun'])

/** Query keys that mark a link as already tracked. */
const UTM_KEYS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content'] as const

function bareHost(hostname: string): string {
  return hostname.toLowerCase().replace(/^www\./, '')
}

function hasUtmParam(url: URL): boolean {
  return UTM_KEYS.some((key) => url.searchParams.has(key))
}

/**
 * Rewrite one link with broadcast UTM params, or return it unchanged.
 *
 * A link stays unchanged in five cases. It is not a valid URL. It uses
 * the mailto scheme. Its host is not an owned domain. Its path is an
 * unsubscribe link. It already carries a UTM param.
 *
 * `position` is the link's 1-based order among all links in the email.
 * It feeds the utm_content value, as `link-<position>`.
 */
function rewriteHref(href: string, campaign: string, position: number): string {
  let url: URL
  try {
    url = new URL(href)
  } catch {
    return href
  }
  if (url.protocol === 'mailto:') return href
  if (!ELIGIBLE_HOSTS.has(bareHost(url.hostname))) return href
  if (url.pathname.toLowerCase().includes('unsubscribe')) return href
  if (hasUtmParam(url)) return href

  url.searchParams.set('utm_source', 'email')
  url.searchParams.set('utm_medium', 'broadcast')
  url.searchParams.set('utm_campaign', campaign)
  url.searchParams.set('utm_content', `link-${position}`)
  return url.toString()
}

const HREF_ATTRIBUTE = /href\s*=\s*"([^"]*)"/gi

/**
 * Add broadcast UTM params to every eligible link in a rendered email.
 *
 * An eligible link points to an owned domain: 38zero.com.br, 38nil.fun,
 * or 8nil.fun, with or without a www prefix. A mailto link, a link to
 * another host, an unsubscribe link, and a link that already carries a
 * UTM param all stay unchanged.
 *
 * The function scans href attributes in document order. Position n in
 * `utm_content=link-n` is that href's 1-based order among all href
 * attributes in the HTML, matched or not.
 *
 * The rewrite is pure and deterministic. The same HTML and the same
 * campaign name always produce the same output, so hash-based dedupe
 * keeps working.
 */
export function addUtmToHtml(html: string, options: { campaign: string }): string {
  const { campaign } = options
  let position = 0
  return html.replace(HREF_ATTRIBUTE, (match: string, rawHref: string) => {
    position += 1
    const href = rawHref.replaceAll('&amp;', '&')
    const rewritten = rewriteHref(href, campaign, position)
    if (rewritten === href) return match
    return `href="${rewritten.replaceAll('&', '&amp;')}"`
  })
}

/**
 * Add broadcast UTM params to every eligible link in a broadcast payload.
 *
 * This walks `payload.blocks` in the same order `renderEmailBroadcast`
 * uses to build the email, so link position matches the rendered HTML.
 * Call this before the payload hash is computed and before the send.
 * That way, the hash and the sent email both reflect the tagged links.
 *
 * The function does not modify the input payload. It returns a new
 * payload and the ordered list of links it changed.
 */
export function addUtmToBroadcastPayload(
  payload: EmailBroadcastPayload,
): { payload: EmailBroadcastPayload; rewrittenLinks: string[] } {
  const rewrittenLinks: string[] = []
  let position = 0

  function trackedRewrite(href: string): string {
    position += 1
    const rewritten = rewriteHref(href, payload.campaign, position)
    if (rewritten !== href) rewrittenLinks.push(rewritten)
    return rewritten
  }

  let cta = payload.cta
  const blocks: EmailBroadcastBlock[] = payload.blocks.map((block) => {
    if (block.type === 'cta') {
      cta = { ...cta, url: trackedRewrite(cta.url) }
      return block
    }
    return {
      ...block,
      parts: block.parts.map((part) =>
        part.href ? { ...part, href: trackedRewrite(part.href) } : part
      ),
    }
  })

  const template = payload.template
    ? { ...payload.template, html: addUtmToHtml(payload.template.html, { campaign: payload.campaign }) }
    : undefined
  return {
    payload: { ...payload, blocks, cta, ...(template ? { template } : {}) },
    rewrittenLinks,
  }
}

/**
 * The pages of the app an email can open with the per-send token. Each one boots the app, which
 * takes `email_ref` out of the address before anything else runs (src/emailAttribution.ts). A
 * static page (/sobre, /multiplayer, the guides) never gets the token: nothing there removes it,
 * and its analytics would record the address with the token in it.
 */
export const EMAIL_REF_PATHS: readonly string[] = [
  '/', '/benefits', '/ranking', '/multi', '/ligas', '/passaporte', '/medals', '/trophies', '/assinatura',
]

const EMAIL_REF_TOKEN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/** Add the per-send token to one link, or return it unchanged. */
function emailRefHref(href: string, token: string): string {
  let url: URL
  try {
    url = new URL(href)
  } catch {
    return href
  }
  // The token is a capability: it goes only to our own app, over https.
  if (url.protocol !== 'https:') return href
  if (!ELIGIBLE_HOSTS.has(bareHost(url.hostname))) return href
  if (!EMAIL_REF_PATHS.includes(url.pathname.replace(/\/+$/, '') || '/')) return href
  if (url.searchParams.has('email_ref')) return href
  url.searchParams.set('email_ref', token)
  return url.toString()
}

/** A link written in plain text runs to the next space, quote or angle bracket. */
const TEXT_LINK = /https:\/\/[^\s<>"']+/g
/** Punctuation that ends a sentence, not the address before it. */
const TEXT_LINK_TAIL = /[.,;:!?)\]]+$/

/** Add the per-send token to the links of a plain-text part that open the app. */
function emailRefText(text: string, token: string): string {
  return text.replace(TEXT_LINK, (match: string) => {
    const tail = match.match(TEXT_LINK_TAIL)?.[0] ?? ''
    const href = tail ? match.slice(0, -tail.length) : match
    return emailRefHref(href, token) + tail
  })
}

/**
 * Give every link of a broadcast that opens the app the token of one recipient's send, so the
 * broadcast has the same funnel as an automation (visit, checkout, conversion in email_sends).
 *
 * Call it per recipient, after `addUtmToBroadcastPayload` and after the payload hash: the token
 * is not part of the campaign identity.
 *
 * The text part of a template gets the token on the same pages. Without it the app ignores the
 * `lang` of the link (src/emailAttribution.ts), so a reader of the text part of an English or
 * Spanish email would land on the Portuguese page, outside the funnel. The UTM pass still leaves
 * the template text as written: its UTM is hand-written.
 *
 * The function does not modify the input payload. It returns a new payload and the ordered list
 * of the links it changed in the HTML (blocks, CTA or template), which is what the dry run counts
 * as `emailRefLinks`. The text part repeats those links and is not counted again.
 */
export function addEmailRefToBroadcastPayload(
  payload: EmailBroadcastPayload,
  token: string,
): { payload: EmailBroadcastPayload; rewrittenLinks: string[] } {
  if (!EMAIL_REF_TOKEN.test(token)) throw new Error('invalid-email-ref-token')
  const rewrittenLinks: string[] = []

  function trackedRewrite(href: string): string {
    const rewritten = emailRefHref(href, token)
    if (rewritten !== href) rewrittenLinks.push(rewritten)
    return rewritten
  }

  // A template email renders from the template alone, so its blocks and CTA stay as they were.
  if (payload.template) {
    const html = payload.template.html.replace(HREF_ATTRIBUTE, (match: string, rawHref: string) => {
      const href = rawHref.replaceAll('&amp;', '&')
      const rewritten = trackedRewrite(href)
      if (rewritten === href) return match
      return `href="${rewritten.replaceAll('&', '&amp;')}"`
    })
    const text = emailRefText(payload.template.text, token)
    return { payload: { ...payload, template: { html, text } }, rewrittenLinks }
  }

  let cta = payload.cta
  const blocks: EmailBroadcastBlock[] = payload.blocks.map((block) => {
    if (block.type === 'cta') {
      cta = { ...cta, url: trackedRewrite(cta.url) }
      return block
    }
    return {
      ...block,
      parts: block.parts.map((part) =>
        part.href ? { ...part, href: trackedRewrite(part.href) } : part
      ),
    }
  })
  return { payload: { ...payload, blocks, cta }, rewrittenLinks }
}
