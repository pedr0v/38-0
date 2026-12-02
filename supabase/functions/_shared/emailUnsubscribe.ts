// One-click unsubscribe (RFC 8058), shared by the automation runner, the broadcast engine and the
// public email-unsubscribe function.
//
// - The link in the email body opens the page of the site (EMAIL_UNSUBSCRIBE_PAGE), which asks for
//   one confirmation and then POSTs to the function.
// - The List-Unsubscribe header carries the function URL. A mailbox provider POSTs to it and the
//   account is unsubscribed at once. A GET on it writes nothing: link scanners follow links.
import { verifyEmailUnsubscribeToken } from './emailTokens.ts'

export const EMAIL_UNSUBSCRIBE_PAGE = 'https://38zero.com.br/descadastro'
export const EMAIL_UNSUBSCRIBE_LANGUAGES = ['pt', 'en', 'es'] as const
export type EmailUnsubscribeLanguage = typeof EMAIL_UNSUBSCRIBE_LANGUAGES[number]

const TOKEN_SHAPE = /^[A-Za-z0-9_-]{1,600}\.[A-Za-z0-9_-]{1,200}$/

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
}

function unsubscribeLanguage(value: string | null): EmailUnsubscribeLanguage | null {
  return (EMAIL_UNSUBSCRIBE_LANGUAGES as readonly string[]).includes(value ?? '')
    ? value as EmailUnsubscribeLanguage
    : null
}

/** The page of the site that confirms the unsubscribe. This is the link of the email body. */
export function emailUnsubscribePageUrl(token: string | null, language: string | null): string {
  const url = new URL(EMAIL_UNSUBSCRIBE_PAGE)
  if (token) url.searchParams.set('token', token)
  const lang = unsubscribeLanguage(language)
  if (lang) url.searchParams.set('lang', lang)
  return url.toString()
}

/** The function URL: the target of the one-click POST. */
export function emailUnsubscribeEndpointUrl(supabaseUrl: string, token: string, language: string): string {
  const url = new URL(`${supabaseUrl.replace(/\/+$/, '')}/functions/v1/email-unsubscribe`)
  url.searchParams.set('token', token)
  const lang = unsubscribeLanguage(language)
  if (lang) url.searchParams.set('lang', lang)
  return url.toString()
}

/** The headers Gmail and Yahoo require from a bulk sender for a one-click unsubscribe. */
export function listUnsubscribeHeaders(endpointUrl: string): Record<string, string> {
  return {
    'List-Unsubscribe': `<${endpointUrl}>`,
    'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
  }
}

/** Both unsubscribe links of one email: the page for the body and the headers for the provider. */
export function emailUnsubscribeLinks(
  supabaseUrl: string,
  token: string,
  language: string,
): { pageUrl: string; headers: Record<string, string> } {
  return {
    pageUrl: emailUnsubscribePageUrl(token, language),
    headers: listUnsubscribeHeaders(emailUnsubscribeEndpointUrl(supabaseUrl, token, language)),
  }
}

export interface EmailUnsubscribeDeps {
  /** Reads EMAIL_UNSUB_SECRET. Called only when a POST arrives. */
  secret: () => string
  /** Writes the suppression row. Throws when the write fails. */
  suppress: (userId: string, reason: string) => Promise<void>
  warn?: (message: string) => void
}

function jsonResponse(body: Record<string, unknown>, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  })
}

export async function handleEmailUnsubscribe(req: Request, deps: EmailUnsubscribeDeps): Promise<Response> {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  const url = new URL(req.url)
  const rawToken = url.searchParams.get('token')
  const token = rawToken && TOKEN_SHAPE.test(rawToken) ? rawToken : null

  if (req.method === 'GET' || req.method === 'HEAD') {
    // A GET never unsubscribes: mail scanners and link previews open every link of an email.
    return new Response(null, {
      status: 303,
      headers: {
        ...cors,
        Location: emailUnsubscribePageUrl(token, url.searchParams.get('lang')),
        'Cache-Control': 'no-store',
      },
    })
  }
  if (req.method !== 'POST') return jsonResponse({ ok: false, error: 'method-not-allowed' }, 405)

  const warn = deps.warn ?? ((message: string) => console.warn('[email-unsubscribe]', message))
  let userId: string
  let campaign: string | null
  try {
    if (!token) throw new Error('invalid-token')
    const verified = await verifyEmailUnsubscribeToken(token, deps.secret())
    userId = verified.userId
    campaign = verified.campaign
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    warn(message)
    // A missing secret is our fault, not the reader's: answer 500 so the provider tries again.
    return message === 'invalid-token'
      ? jsonResponse({ ok: false, error: 'invalid-token' }, 400)
      : jsonResponse({ ok: false, error: 'unavailable' }, 500)
  }
  try {
    await deps.suppress(userId, campaign ? `unsubscribe:${campaign}` : 'unsubscribe')
  } catch (error) {
    warn(`suppression-write-failed:${error instanceof Error ? error.message : String(error)}`)
    return jsonResponse({ ok: false, error: 'unavailable' }, 500)
  }
  return jsonResponse({ ok: true }, 200)
}
