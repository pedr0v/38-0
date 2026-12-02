/**
 * Addresses no campaign email can go to: a domain reserved for documentation and tests, and the
 * test addresses of the provider.
 *
 * The provider validates a batch as a whole: one address it refuses (HTTP 422, invalid `to`) fails
 * every email of the batch, and the engine marks all of them `failed` (Black Friday PT, 26/11/2026:
 * one reserved domain took 99 real recipients down with it). The engine leaves these addresses out of
 * the plan, dry run and send alike, so they are never claimed and never reach the provider.
 *
 * The list is narrow on purpose: only names that can never be a player's mailbox. A typo of a real
 * domain stays in the audience; a definitive bounce reaches `email_suppressions` through the webhook.
 */

/** Special-use top-level names (RFC 2606, RFC 6761, RFC 6762, RFC 7686, RFC 9476). */
const RESERVED_TOP_LEVEL_NAMES: readonly string[] = ['test', 'example', 'invalid', 'localhost', 'local', 'onion', 'alt']

/** Reserved second-level names: the documentation domains (RFC 2606) and home.arpa (RFC 8375). */
const RESERVED_DOMAINS: readonly string[] = ['example.com', 'example.net', 'example.org', 'home.arpa']

/** The provider's test addresses (`delivered@`, `bounced@`, `complained@`, `suppressed@`...). */
const PROVIDER_TEST_DOMAINS: readonly string[] = ['resend.dev']

export type ReservedEmailAddressReason = 'reserved-domain' | 'provider-test-address'

function emailDomain(email: string): string {
  const at = email.lastIndexOf('@')
  if (at < 0) return ''
  return email.slice(at + 1).trim().toLowerCase().replace(/\.+$/, '')
}

function isWithin(domain: string, names: readonly string[]): boolean {
  return names.some((name) => domain === name || domain.endsWith(`.${name}`))
}

/** Why the address can never receive a campaign email, or null when it can. */
export function reservedEmailAddressReason(email: string): ReservedEmailAddressReason | null {
  const domain = emailDomain(email)
  if (!domain) return null
  if (isWithin(domain, PROVIDER_TEST_DOMAINS)) return 'provider-test-address'
  if (isWithin(domain, RESERVED_DOMAINS)) return 'reserved-domain'
  if (RESERVED_TOP_LEVEL_NAMES.includes(domain.slice(domain.lastIndexOf('.') + 1))) return 'reserved-domain'
  return null
}

export function isReservedEmailAddress(email: string): boolean {
  return reservedEmailAddressReason(email) !== null
}
