const encoder = new TextEncoder()
const decoder = new TextDecoder()

export interface EmailUnsubscribeToken {
  userId: string
  campaign: string | null
  /** The email_sends row of an automation email. Null in a broadcast and in an older email. */
  sendId: string | null
  /** Emails sent before the stable token carry the time they were signed. */
  issuedAt: number | null
}

function base64Url(bytes: Uint8Array): string {
  let binary = ''
  bytes.forEach((b) => { binary += String.fromCharCode(b) })
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}

function base64UrlText(raw: string): string {
  return base64Url(encoder.encode(raw))
}

function fromBase64Url(raw: string): Uint8Array {
  const padded = raw.replaceAll('-', '+').replaceAll('_', '/').padEnd(Math.ceil(raw.length / 4) * 4, '=')
  const binary = atob(padded)
  return Uint8Array.from(binary, (ch) => ch.charCodeAt(0))
}

async function hmac(secret: string, payload: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(payload)))
}

function timingSafeEqual(a: string, b: string): boolean {
  const left = encoder.encode(a)
  const right = encoder.encode(b)
  let diff = left.length ^ right.length
  const length = Math.max(left.length, right.length)
  for (let i = 0; i < length; i++) diff |= (left[i] ?? 0) ^ (right[i] ?? 0)
  return diff === 0
}

function row(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' ? v as Record<string, unknown> : {}
}

function text(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? v.trim() : null
}

/**
 * The same account, campaign and send always sign to the same token. A retry of a failed send
 * then repeats the request body byte for byte, which the provider's idempotency key demands: a
 * token that carried the clock made every retry fail with 409.
 */
export async function signEmailUnsubscribeToken(
  userId: string,
  campaign: string | null,
  secret: string,
  sendId: string | null = null,
): Promise<string> {
  const payload = base64UrlText(JSON.stringify(sendId ? { userId, campaign, sid: sendId } : { userId, campaign }))
  const signature = base64Url(await hmac(secret, payload))
  return `${payload}.${signature}`
}

export async function verifyEmailUnsubscribeToken(token: string, secret: string): Promise<EmailUnsubscribeToken> {
  const [payload, signature, extra] = token.split('.')
  if (!payload || !signature || extra !== undefined) throw new Error('invalid-token')
  const expected = base64Url(await hmac(secret, payload))
  if (!timingSafeEqual(signature, expected)) throw new Error('invalid-token')

  let decoded: Record<string, unknown>
  try {
    decoded = row(JSON.parse(decoder.decode(fromBase64Url(payload))))
  } catch {
    throw new Error('invalid-token')
  }

  const userId = text(decoded.userId)
  const campaign = text(decoded.campaign)
  const issuedAt = typeof decoded.iat === 'number' && Number.isFinite(decoded.iat) && decoded.iat > 0
    ? decoded.iat
    : null
  if (!userId) throw new Error('invalid-token')
  return { userId, campaign, sendId: text(decoded.sid), issuedAt }
}

/**
 * A UUID that only the server can compute for one account and one campaign: the id and the
 * attribution token of a broadcast send. Derived, not random, so building the same batch again
 * gives the same request body (the provider's idempotency key demands it), and keyed, so nobody
 * can guess the token of another account. `purpose` keeps the two values apart.
 */
export async function deriveEmailSendUuid(
  secret: string,
  purpose: 'send-id' | 'attribution-token',
  campaign: string,
  userId: string,
): Promise<string> {
  if (!secret) throw new Error('missing-email-token-secret')
  // The unsubscribe token signs base64url text, which never starts with this label.
  const bytes = (await hmac(secret, `email-broadcast:${purpose}\n${campaign}\n${userId}`)).slice(0, 16)
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}
