// The provider webhook (Resend, delivered through Svix): what happened to an email after the
// provider accepted it. Shared by the resend-webhook function and its tests.
//
// - The request is authenticated by the Svix signature alone: HMAC-SHA256 over
//   `<svix-id>.<svix-timestamp>.<raw body>` with the signing secret of the webhook.
// - A definitive bounce, a spam complaint and a send the provider refused because the address is on
//   its suppression list put the account in email_suppressions (public.record_email_provider_event).
// - Every other event type is answered 200 and ignored, so the provider does not retry it.

const encoder = new TextEncoder()

/** The provider retries a message for days; a signature is good for five minutes either way. */
export const RESEND_WEBHOOK_TOLERANCE_SECONDS = 5 * 60
/** A real event is about 1 KB. */
export const RESEND_WEBHOOK_MAX_BODY_BYTES = 256 * 1024

const SECRET_PREFIX = 'whsec_'
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** The provider event types this function acts on, and the name the database knows each by. */
export const RESEND_WEBHOOK_EVENTS = {
  'email.delivered': 'delivered',
  'email.bounced': 'bounced',
  'email.complained': 'complained',
  'email.suppressed': 'suppressed',
} as const
export type EmailProviderEventName = typeof RESEND_WEBHOOK_EVENTS[keyof typeof RESEND_WEBHOOK_EVENTS]

export interface EmailProviderEvent {
  event: EmailProviderEventName
  /** The provider id of the email (`data.email_id`). */
  messageId: string
  /** The email_sends row, from the `send_id` tag both engines put on each email. */
  sendId: string | null
  /** The address, only when the email had exactly one. */
  recipient: string | null
  occurredAt: string | null
  bounceType: string | null
  bounceSubtype: string | null
}

export interface EmailProviderEventResult {
  matched: boolean
  matchedBy: string | null
  definitive: boolean
  suppressed: boolean
}

export type ResendSignatureFailure =
  | 'missing-signature-headers'
  | 'invalid-timestamp'
  | 'timestamp-out-of-tolerance'
  | 'invalid-secret'
  | 'signature-mismatch'

type Row = Record<string, unknown>

function record(value: unknown): Row {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Row : {}
}

function text(value: unknown, maxLength: number): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed && trimmed.length <= maxLength ? trimmed : null
}

function base64ToBytes(value: string) {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return null
  try {
    const binary = atob(value)
    const bytes = new Uint8Array(new ArrayBuffer(binary.length))
    for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index)
    return bytes
  } catch {
    return null
  }
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}

function timingSafeEqual(left: string, right: string): boolean {
  const leftBytes = encoder.encode(left)
  const rightBytes = encoder.encode(right)
  let diff = leftBytes.length ^ rightBytes.length
  const length = Math.max(leftBytes.length, rightBytes.length)
  for (let index = 0; index < length; index++) diff |= (leftBytes[index] ?? 0) ^ (rightBytes[index] ?? 0)
  return diff === 0
}

/**
 * Checks the Svix signature of a webhook over the exact bytes received. Returns null when the
 * request is authentic, or why it is not.
 *
 * The header may carry several signatures (the provider signs with the old and the new secret
 * while one rotates); one match is enough. Only the `v1` scheme (HMAC-SHA256) counts.
 */
export async function verifyResendWebhookSignature(
  rawBody: Uint8Array,
  headers: Headers,
  secret: string,
  nowMs: number,
): Promise<ResendSignatureFailure | null> {
  const id = headers.get('svix-id')?.trim() ?? ''
  const timestamp = headers.get('svix-timestamp')?.trim() ?? ''
  const signatures = headers.get('svix-signature')?.trim() ?? ''
  if (!id || !timestamp || !signatures || id.length > 256 || signatures.length > 2_048) {
    return 'missing-signature-headers'
  }
  if (!/^\d{1,12}$/.test(timestamp)) return 'invalid-timestamp'
  const ageSeconds = Math.abs(Math.floor(nowMs / 1000) - Number(timestamp))
  // A captured request cannot be replayed later, even though every write it causes is idempotent.
  if (ageSeconds > RESEND_WEBHOOK_TOLERANCE_SECONDS) return 'timestamp-out-of-tolerance'

  const trimmedSecret = secret.trim()
  const keyBytes = base64ToBytes(
    trimmedSecret.startsWith(SECRET_PREFIX) ? trimmedSecret.slice(SECRET_PREFIX.length) : trimmedSecret,
  )
  if (!keyBytes || keyBytes.length < 16) return 'invalid-secret'

  const prefix = encoder.encode(`${id}.${timestamp}.`)
  const signed = new Uint8Array(new ArrayBuffer(prefix.length + rawBody.length))
  signed.set(prefix, 0)
  signed.set(rawBody, prefix.length)
  const key = await crypto.subtle.importKey('raw', keyBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const expected = bytesToBase64(new Uint8Array(await crypto.subtle.sign('HMAC', key, signed)))

  let authentic = false
  for (const entry of signatures.split(/\s+/)) {
    const comma = entry.indexOf(',')
    if (comma < 0 || entry.slice(0, comma) !== 'v1') continue
    // No early exit: every candidate is compared in constant time.
    if (timingSafeEqual(entry.slice(comma + 1), expected)) authentic = true
  }
  return authentic ? null : 'signature-mismatch'
}

function tagValue(tags: unknown, name: string): string | null {
  // The webhook sends tags as an object; the send API takes a list of { name, value }.
  if (Array.isArray(tags)) {
    for (const tag of tags) {
      const row = record(tag)
      if (row.name === name) return text(row.value, 256)
    }
    return null
  }
  return text(record(tags)[name], 256)
}

function isoTime(value: unknown): string | null {
  const raw = text(value, 64)
  if (!raw) return null
  const time = Date.parse(raw)
  return Number.isFinite(time) ? new Date(time).toISOString() : null
}

/**
 * Reads one webhook payload. `ignored` names an event type this function does not act on, and
 * `invalid` a supported event without the id of its email.
 */
export function parseResendWebhookEvent(
  payload: unknown,
): { kind: 'event'; event: EmailProviderEvent } | { kind: 'ignored'; type: string } | { kind: 'invalid'; reason: string } {
  const root = record(payload)
  const type = text(root.type, 80)
  if (!type) return { kind: 'invalid', reason: 'missing-type' }
  if (!Object.hasOwn(RESEND_WEBHOOK_EVENTS, type)) return { kind: 'ignored', type }
  const event = RESEND_WEBHOOK_EVENTS[type as keyof typeof RESEND_WEBHOOK_EVENTS]

  const data = record(root.data)
  const messageId = text(data.email_id, 200)
  if (!messageId) return { kind: 'invalid', reason: 'missing-email-id' }

  const sendId = tagValue(data.tags, 'send_id')
  const to = Array.isArray(data.to) ? data.to : typeof data.to === 'string' ? [data.to] : []
  const recipient = to.length === 1 ? text(to[0], 320) : null
  const bounce = record(data.bounce)
  const suppressed = record(data.suppressed)

  return {
    kind: 'event',
    event: {
      event,
      messageId,
      sendId: sendId && UUID.test(sendId) ? sendId.toLowerCase() : null,
      recipient: recipient && recipient.includes('@') ? recipient.toLowerCase() : null,
      // The time the event happened; the time the email was created is data.created_at.
      occurredAt: isoTime(root.created_at),
      bounceType: event === 'bounced' ? text(bounce.type, 40) : null,
      bounceSubtype: event === 'bounced'
        ? text(bounce.subType, 80)
        : event === 'suppressed' ? text(suppressed.type, 80) : null,
    },
  }
}

export interface ResendWebhookDeps {
  /** Reads RESEND_WEBHOOK_SECRET. Null or empty when the secret is not set. */
  secret: () => string | null | undefined
  /** Writes the event (public.record_email_provider_event). Throws when the write fails. */
  record: (event: EmailProviderEvent) => Promise<EmailProviderEventResult>
  now?: () => number
  log?: (level: 'info' | 'warn' | 'error', message: string, details?: Record<string, unknown>) => void
}

function json(body: Record<string, unknown>, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  })
}

function defaultLog(level: 'info' | 'warn' | 'error', message: string, details?: Record<string, unknown>): void {
  console[level]('[resend-webhook]', message, details ? JSON.stringify(details) : '')
}

/** The body, or null as soon as it passes `maxBytes`: a chunked body has no Content-Length. */
async function readBoundedBody(req: Request, maxBytes: number): Promise<Uint8Array | null> {
  if (!req.body) return new Uint8Array(0)
  const reader = req.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.length
    if (total > maxBytes) {
      await reader.cancel().catch(() => console.warn('[resend-webhook] body over the size limit: reader not cancelled'))
      return null
    }
    chunks.push(value)
  }
  const body = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    body.set(chunk, offset)
    offset += chunk.length
  }
  return body
}

/**
 * The whole request. A 2xx tells the provider the event is settled; anything else makes it send
 * the event again later, so only a failure worth a retry (our secret, our database) answers 5xx.
 * No log line carries an address, a subject or the body.
 */
export async function handleResendWebhook(req: Request, deps: ResendWebhookDeps): Promise<Response> {
  const log = deps.log ?? defaultLog
  if (req.method !== 'POST') return json({ ok: false, error: 'method-not-allowed' }, 405)

  const secret = deps.secret()?.trim()
  if (!secret) {
    log('error', 'missing-resend-webhook-secret')
    return json({ ok: false, error: 'unavailable' }, 500)
  }

  const declaredLength = Number(req.headers.get('content-length') ?? '0')
  if (Number.isFinite(declaredLength) && declaredLength > RESEND_WEBHOOK_MAX_BODY_BYTES) {
    log('warn', 'body-too-large')
    return json({ ok: false, error: 'body-too-large' }, 413)
  }
  const rawBody = await readBoundedBody(req, RESEND_WEBHOOK_MAX_BODY_BYTES)
  if (!rawBody) {
    log('warn', 'body-too-large')
    return json({ ok: false, error: 'body-too-large' }, 413)
  }

  const failure = await verifyResendWebhookSignature(rawBody, req.headers, secret, (deps.now ?? Date.now)())
  if (failure === 'invalid-secret') {
    // Ours to fix: answer 5xx so the provider keeps the event and sends it again.
    log('error', 'invalid-resend-webhook-secret')
    return json({ ok: false, error: 'unavailable' }, 500)
  }
  if (failure) {
    log('warn', 'rejected', { reason: failure })
    return json({ ok: false, error: 'invalid-signature' }, 401)
  }

  let payload: unknown
  try {
    payload = JSON.parse(new TextDecoder().decode(rawBody))
  } catch {
    log('warn', 'invalid-json')
    return json({ ok: false, error: 'invalid-json' }, 400)
  }

  const parsed = parseResendWebhookEvent(payload)
  if (parsed.kind === 'ignored') return json({ ok: true, ignored: parsed.type }, 200)
  if (parsed.kind === 'invalid') {
    // A signed event this code cannot read. A retry would bring the same body: settle it and log.
    log('warn', 'unreadable-event', { reason: parsed.reason })
    return json({ ok: true, ignored: parsed.reason }, 200)
  }

  const { event } = parsed
  try {
    const result = await deps.record(event)
    log('info', 'recorded', {
      event: event.event,
      messageId: event.messageId,
      matchedBy: result.matchedBy,
      definitive: result.definitive,
      suppressed: result.suppressed,
      ...(event.bounceType ? { bounceType: event.bounceType } : {}),
      ...(event.bounceSubtype ? { bounceSubtype: event.bounceSubtype } : {}),
    })
    return json({ ok: true, matched: result.matched, suppressed: result.suppressed }, 200)
  } catch (error) {
    log('error', 'record-failed', {
      event: event.event,
      messageId: event.messageId,
      error: error instanceof Error ? error.message : String(error),
    })
    return json({ ok: false, error: 'unavailable' }, 500)
  }
}

/** The arguments of public.record_email_provider_event for one event, by parameter name. */
export function emailProviderEventRpcArgs(event: EmailProviderEvent): Record<string, string | null> {
  return {
    p_event: event.event,
    p_message_id: event.messageId,
    p_send_id: event.sendId,
    p_recipient: event.recipient,
    p_occurred_at: event.occurredAt,
    p_bounce_type: event.bounceType,
    p_bounce_subtype: event.bounceSubtype,
  }
}

/** Reads the answer of public.record_email_provider_event. */
export function emailProviderEventResult(value: unknown): EmailProviderEventResult {
  const row = record(value)
  return {
    matched: row.matched === true,
    matchedBy: text(row.matched_by, 40),
    definitive: row.definitive === true,
    suppressed: row.suppressed === true,
  }
}
