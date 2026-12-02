// Who an email of the two engines (automations and broadcasts) comes from, and who gets the reply.
//
// The login code is not sent from here: Supabase Auth sends it through its own SMTP settings, from
// the root domain. EMAIL_MARKETING_DOMAIN moves everything the two engines send to another domain
// (news.38zero.com.br), so that a reputation problem of the marketing email cannot reach the login
// code. Until the variable is set, the engines keep sending from the root domain.

/** The one sender name of every 38-0 email, automation or broadcast. */
export const EMAIL_SENDER_NAME = '38-0'

/** A reply to any email of the two engines goes to a mailbox a person reads. */
export const EMAIL_REPLY_TO = 'pedro@38zero.com.br'

/** The domain the engines send from while EMAIL_MARKETING_DOMAIN is not set: the login domain. */
export const EMAIL_DEFAULT_SENDER_DOMAIN = '38zero.com.br'

/** The secret that names the sending domain of the two engines, `news.38zero.com.br` for one. */
export const EMAIL_MARKETING_DOMAIN_ENV = 'EMAIL_MARKETING_DOMAIN'

export const EMAIL_SENDER_LANGUAGES = ['pt', 'en', 'es'] as const
export type EmailSenderLanguage = typeof EMAIL_SENDER_LANGUAGES[number]

const HOST_LABEL = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?'
// The root domain or a subdomain of it. Any other value is a mistake in the secret.
const MARKETING_DOMAIN = new RegExp(`^(?:${HOST_LABEL}\\.)*${EMAIL_DEFAULT_SENDER_DOMAIN.replaceAll('.', '\\.')}$`)

/**
 * The sending domain the secret names. A missing value is the default. A value that is not
 * 38zero.com.br or a subdomain of it also answers the default, with a warning: a typo in the
 * secret must not stop the Pix renewal reminder, and it must not send from a domain that is not
 * ours either.
 */
export function emailMarketingDomain(
  value: string | null | undefined,
  warn: (message: string) => void = (message) => console.warn(message),
): string {
  const domain = (value ?? '').trim().toLowerCase()
  if (!domain) return EMAIL_DEFAULT_SENDER_DOMAIN
  if (domain.length > 253 || !MARKETING_DOMAIN.test(domain)) {
    warn(`[email-sender] ${EMAIL_MARKETING_DOMAIN_ENV} is not ${EMAIL_DEFAULT_SENDER_DOMAIN} or a subdomain of it; sending from ${EMAIL_DEFAULT_SENDER_DOMAIN}`)
    return EMAIL_DEFAULT_SENDER_DOMAIN
  }
  return domain
}

/** The sender of an email of the two engines. The address is public and follows the language (owner call). */
export function emailMarketingSender(
  language: EmailSenderLanguage,
  domain: string = EMAIL_DEFAULT_SENDER_DOMAIN,
): string {
  return `${EMAIL_SENDER_NAME} <${language === 'pt' ? 'naoresponda' : 'noreply'}@${domain}>`
}

/** The domain of a `38-0 <address>` sender, in lower case. Null when it has no address. */
export function emailSenderDomain(sender: string): string | null {
  const address = sender.match(/<([^<>]+)>$/)?.[1] ?? sender
  const at = address.lastIndexOf('@')
  return at > 0 && at < address.length - 1 ? address.slice(at + 1).toLowerCase() : null
}
