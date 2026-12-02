import { createHmac } from 'crypto'
import { readFileSync } from 'fs'
import { resolve } from 'path'
import { describe, expect, it, vi } from 'vitest'

import {
  emailProviderEventResult,
  emailProviderEventRpcArgs,
  handleResendWebhook,
  parseResendWebhookEvent,
  RESEND_WEBHOOK_EVENTS,
  RESEND_WEBHOOK_MAX_BODY_BYTES,
  RESEND_WEBHOOK_TOLERANCE_SECONDS,
  verifyResendWebhookSignature,
  type EmailProviderEvent,
  type EmailProviderEventResult,
  type ResendWebhookDeps,
} from '../supabase/functions/_shared/resendWebhook'

const read = (path: string) => readFileSync(resolve(__dirname, '..', path), 'utf8')

// Not a real secret: 24 random-looking bytes, in the format the provider gives (`whsec_` + base64).
const SECRET = `whsec_${Buffer.from('test-resend-webhook-key!').toString('base64')}`
const NOW_MS = 1_795_000_000_000
const NOW_S = Math.floor(NOW_MS / 1000)
const SEND_ID = '11111111-1111-4111-8111-111111111111'
const EMAIL_ID = '56761188-7520-42d8-8898-ff6fc54ce618'
const URL = 'https://project.supabase.co/functions/v1/resend-webhook'

function sign(body: string, options: { secret?: string; id?: string; timestamp?: number } = {}): Record<string, string> {
  const id = options.id ?? 'msg_test_1'
  const timestamp = String(options.timestamp ?? NOW_S)
  const key = Buffer.from((options.secret ?? SECRET).replace(/^whsec_/, ''), 'base64')
  const signature = createHmac('sha256', key).update(`${id}.${timestamp}.${body}`).digest('base64')
  return { 'svix-id': id, 'svix-timestamp': timestamp, 'svix-signature': `v1,${signature}` }
}

/** The payloads of the provider documentation (resend.com/docs/webhooks/emails/*), 18/11/2026. */
function providerPayload(type: string, extra: Record<string, unknown> = {}, tags: unknown = { send_id: SEND_ID }) {
  return {
    type,
    created_at: '2026-11-18T23:41:12.126Z',
    data: {
      created_at: '2026-11-18T23:41:11.894Z',
      email_id: EMAIL_ID,
      message_id: '<111-222-333@email.example.com>',
      from: '38-0 <naoresponda@38zero.com.br>',
      to: ['Reader@Example.com'],
      subject: 'Sending this example',
      tags,
      ...extra,
    },
  }
}

function harness(overrides: Partial<ResendWebhookDeps> = {}) {
  const record = vi.fn<(event: EmailProviderEvent) => Promise<EmailProviderEventResult>>(
    async () => ({ matched: true, matchedBy: 'send-id', definitive: false, suppressed: false }),
  )
  const log = vi.fn<NonNullable<ResendWebhookDeps['log']>>()
  const deps: ResendWebhookDeps = { secret: () => SECRET, record, now: () => NOW_MS, log, ...overrides }
  const post = (body: string, headers: Record<string, string> = sign(body)) =>
    handleResendWebhook(new Request(URL, { method: 'POST', headers, body }), deps)
  return { record, log, deps, post }
}

describe('Svix signature of the provider webhook', () => {
  it('accepts the example of the Svix documentation', async () => {
    // docs.svix.com/receiving/verifying-payloads/how-manual, "Example signatures".
    const headers = new Headers({
      'svix-id': 'msg_loFOjxBNrRLzqYUf',
      'svix-timestamp': '1731705121',
      'svix-signature': 'v1,rAvfW3dJ/X/qxhsaXPOyyCGmRKsaKWcsNccKXlIktD0=',
    })
    const body = new TextEncoder().encode('{"event_type":"ping","data":{"success":true}}')
    expect(await verifyResendWebhookSignature(body, headers, 'whsec_plJ3nmyCDGBKInavdOK15jsl', 1_731_705_121_000))
      .toBeNull()
    // The same request with one byte of the body changed.
    const tampered = new TextEncoder().encode('{"event_type":"ping","data":{"success":false}}')
    expect(await verifyResendWebhookSignature(tampered, headers, 'whsec_plJ3nmyCDGBKInavdOK15jsl', 1_731_705_121_000))
      .toBe('signature-mismatch')
  })

  it('signs the id, the timestamp and the exact bytes of the body', async () => {
    const body = JSON.stringify(providerPayload('email.delivered'))
    const bytes = new TextEncoder().encode(body)
    const good = sign(body)
    expect(await verifyResendWebhookSignature(bytes, new Headers(good), SECRET, NOW_MS)).toBeNull()

    // Another id or another timestamp with the same signature is another message.
    expect(await verifyResendWebhookSignature(bytes, new Headers({ ...good, 'svix-id': 'msg_other' }), SECRET, NOW_MS))
      .toBe('signature-mismatch')
    expect(await verifyResendWebhookSignature(bytes, new Headers({ ...good, 'svix-timestamp': String(NOW_S + 1) }), SECRET, NOW_MS))
      .toBe('signature-mismatch')
    // The same JSON written another way is another body.
    const reformatted = new TextEncoder().encode(JSON.stringify(JSON.parse(body), null, 1))
    expect(await verifyResendWebhookSignature(reformatted, new Headers(good), SECRET, NOW_MS)).toBe('signature-mismatch')
    // Signed with another secret.
    const other = `whsec_${Buffer.from('another-webhook-secret!!').toString('base64')}`
    expect(await verifyResendWebhookSignature(bytes, new Headers(sign(body, { secret: other })), SECRET, NOW_MS))
      .toBe('signature-mismatch')
  })

  it('accepts one good signature among several and ignores other schemes', async () => {
    const body = '{"type":"email.delivered"}'
    const bytes = new TextEncoder().encode(body)
    const good = sign(body)
    const v1 = good['svix-signature']
    const rotating = { ...good, 'svix-signature': `v1,bm90LXRoZS1zaWduYXR1cmU= ${v1} v2,${v1.slice(3)}` }
    expect(await verifyResendWebhookSignature(bytes, new Headers(rotating), SECRET, NOW_MS)).toBeNull()
    // The right bytes under a scheme this code does not know prove nothing.
    for (const signature of [`v2,${v1.slice(3)}`, v1.slice(3), `v1${v1.slice(3)}`, `V1,${v1.slice(3)}`, 'v1,']) {
      expect(await verifyResendWebhookSignature(bytes, new Headers({ ...good, 'svix-signature': signature }), SECRET, NOW_MS), signature)
        .toBe('signature-mismatch')
    }
  })

  it('refuses a request outside the five-minute window, late or early', async () => {
    expect(RESEND_WEBHOOK_TOLERANCE_SECONDS).toBe(300)
    const body = '{}'
    const bytes = new TextEncoder().encode(body)
    for (const [offset, expected] of [
      [0, null], [-300, null], [300, null], [-301, 'timestamp-out-of-tolerance'], [301, 'timestamp-out-of-tolerance'],
      [-86_400, 'timestamp-out-of-tolerance'],
    ] as const) {
      const headers = new Headers(sign(body, { timestamp: NOW_S + offset }))
      expect(await verifyResendWebhookSignature(bytes, headers, SECRET, NOW_MS), String(offset)).toBe(expected)
    }
    for (const timestamp of ['', 'now', '1e9', '-1', '17950000000000', '1795000000.5']) {
      const headers = new Headers({ ...sign(body), 'svix-timestamp': timestamp })
      expect(await verifyResendWebhookSignature(bytes, headers, SECRET, NOW_MS), timestamp)
        .toBe(timestamp ? 'invalid-timestamp' : 'missing-signature-headers')
    }
  })

  it('refuses a request without the three headers and a secret that is not a key', async () => {
    const body = '{}'
    const bytes = new TextEncoder().encode(body)
    const good = sign(body)
    for (const missing of ['svix-id', 'svix-timestamp', 'svix-signature']) {
      const headers = new Headers(good)
      headers.delete(missing)
      expect(await verifyResendWebhookSignature(bytes, headers, SECRET, NOW_MS), missing).toBe('missing-signature-headers')
    }
    for (const secret of ['', 'whsec_', 'whsec_***', 'whsec_c2hvcnQ=', 'not base64 at all']) {
      expect(await verifyResendWebhookSignature(bytes, new Headers(good), secret, NOW_MS), secret).toBe('invalid-secret')
    }
    // The prefix is optional and spaces around the secret are not part of it.
    expect(await verifyResendWebhookSignature(bytes, new Headers(good), ` ${SECRET.replace('whsec_', '')}\n`, NOW_MS)).toBeNull()
  })
})

describe('provider event payloads', () => {
  it('reads the four events it acts on', () => {
    expect(RESEND_WEBHOOK_EVENTS).toEqual({
      'email.delivered': 'delivered',
      'email.bounced': 'bounced',
      'email.complained': 'complained',
      'email.suppressed': 'suppressed',
    })
    const base = { messageId: EMAIL_ID, sendId: SEND_ID, recipient: 'reader@example.com', occurredAt: '2026-11-18T23:41:12.126Z' }
    expect(parseResendWebhookEvent(providerPayload('email.delivered'))).toEqual({
      kind: 'event',
      event: { ...base, event: 'delivered', bounceType: null, bounceSubtype: null },
    })
    expect(parseResendWebhookEvent(providerPayload('email.complained'))).toEqual({
      kind: 'event',
      event: { ...base, event: 'complained', bounceType: null, bounceSubtype: null },
    })
    expect(parseResendWebhookEvent(providerPayload('email.bounced', {
      bounce: { message: 'The recipient address does not exist.', subType: 'General', type: 'Permanent' },
    }))).toEqual({
      kind: 'event',
      event: { ...base, event: 'bounced', bounceType: 'Permanent', bounceSubtype: 'General' },
    })
    expect(parseResendWebhookEvent(providerPayload('email.suppressed', {
      suppressed: { message: 'On the account-level suppression list.', type: 'OnAccountSuppressionList' },
    }))).toEqual({
      kind: 'event',
      event: { ...base, event: 'suppressed', bounceType: null, bounceSubtype: 'OnAccountSuppressionList' },
    })
  })

  it('reads the send id from either tag shape and only when it is a row id', () => {
    const sendIdOf = (tags: unknown) => {
      const parsed = parseResendWebhookEvent(providerPayload('email.delivered', { tags }))
      return parsed.kind === 'event' ? parsed.event.sendId : 'not-an-event'
    }
    expect(sendIdOf({ send_id: SEND_ID, campaign: 'welcome-d0-v1' })).toBe(SEND_ID)
    expect(sendIdOf([{ name: 'campaign', value: 'welcome-d0-v1' }, { name: 'send_id', value: SEND_ID.toUpperCase() }])).toBe(SEND_ID)
    // The login code and an email from before this change carry no such tag.
    for (const tags of [undefined, null, {}, [], { category: 'confirm_email' }, { send_id: 'welcome-d0-v1' }, { send_id: 7 },
      { send_id: `${SEND_ID}'; drop table email_sends; --` }, [{ name: 'send_id' }], 'send_id']) {
      expect(sendIdOf(tags), JSON.stringify(tags)).toBeNull()
    }
  })

  it('keeps the address only when the email had exactly one', () => {
    const recipientOf = (to: unknown) => {
      const parsed = parseResendWebhookEvent(providerPayload('email.bounced', { to }))
      return parsed.kind === 'event' ? parsed.event.recipient : 'not-an-event'
    }
    expect(recipientOf(['  Reader@Example.COM '])).toBe('reader@example.com')
    expect(recipientOf('reader@example.com')).toBe('reader@example.com')
    for (const to of [[], ['a@example.com', 'b@example.com'], [7], ['not-an-address'], undefined, null, [`${'a'.repeat(320)}@example.com`]]) {
      expect(recipientOf(to), JSON.stringify(to)).toBeNull()
    }
  })

  it('ignores every other event type and names what it cannot read', () => {
    for (const type of ['email.sent', 'email.opened', 'email.clicked', 'email.delivery_delayed', 'email.failed',
      'email.received', 'contact.created', 'domain.updated', 'suppression.added', 'constructor', 'toString', '__proto__']) {
      expect(parseResendWebhookEvent(providerPayload(type)), type).toEqual({ kind: 'ignored', type })
    }
    expect(parseResendWebhookEvent({ data: {} })).toEqual({ kind: 'invalid', reason: 'missing-type' })
    expect(parseResendWebhookEvent(null)).toEqual({ kind: 'invalid', reason: 'missing-type' })
    expect(parseResendWebhookEvent([{ type: 'email.bounced' }])).toEqual({ kind: 'invalid', reason: 'missing-type' })
    expect(parseResendWebhookEvent({ type: 'email.bounced', data: { to: ['a@example.com'] } }))
      .toEqual({ kind: 'invalid', reason: 'missing-email-id' })
    expect(parseResendWebhookEvent({ type: 'email.bounced', data: { email_id: 'x'.repeat(201) } }))
      .toEqual({ kind: 'invalid', reason: 'missing-email-id' })
    // A time the provider did not send, or one that is not a time, becomes "now" in the database.
    const undated = parseResendWebhookEvent({ ...providerPayload('email.delivered'), created_at: 'yesterday' })
    expect(undated.kind === 'event' && undated.event.occurredAt).toBeNull()
  })

  it('reads the answer of the database function', () => {
    expect(emailProviderEventResult({ matched: true, matched_by: 'send-id', definitive: true, suppressed: true }))
      .toEqual({ matched: true, matchedBy: 'send-id', definitive: true, suppressed: true })
    expect(emailProviderEventResult(null)).toEqual({ matched: false, matchedBy: null, definitive: false, suppressed: false })
    expect(emailProviderEventResult({ matched: 'yes', suppressed: 1 }))
      .toEqual({ matched: false, matchedBy: null, definitive: false, suppressed: false })
  })
})

describe('resend-webhook request handling', () => {
  it('records a signed event and answers 200', async () => {
    const { post, record, log } = harness()
    record.mockResolvedValueOnce({ matched: true, matchedBy: 'send-id', definitive: true, suppressed: true })
    const body = JSON.stringify(providerPayload('email.bounced', {
      bounce: { message: 'No such mailbox.', subType: 'General', type: 'Permanent' },
    }))
    const response = await post(body)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ ok: true, matched: true, suppressed: true })
    expect(record).toHaveBeenCalledTimes(1)
    expect(record).toHaveBeenCalledWith({
      event: 'bounced',
      messageId: EMAIL_ID,
      sendId: SEND_ID,
      recipient: 'reader@example.com',
      occurredAt: '2026-11-18T23:41:12.126Z',
      bounceType: 'Permanent',
      bounceSubtype: 'General',
    })
    // Evidence without personal data: no address, no subject, no body in any log line.
    const logged = JSON.stringify(log.mock.calls)
    expect(logged).toContain('recorded')
    expect(logged).toContain(EMAIL_ID)
    expect(logged).not.toMatch(/reader@example\.com/i)
    expect(logged).not.toContain('Sending this example')
    expect(logged).not.toContain('No such mailbox')
  })

  it('writes nothing for a request it cannot authenticate', async () => {
    const body = JSON.stringify(providerPayload('email.complained'))
    const cases: [string, Record<string, string>][] = [
      ['no headers', {}],
      ['a signature of another body', sign(`${body} `)],
      ['a signature of another secret', sign(body, { secret: `whsec_${Buffer.from('another-webhook-secret!!').toString('base64')}` })],
      ['an old capture', sign(body, { timestamp: NOW_S - 3_600 })],
      ['a bearer token instead of a signature', { authorization: 'Bearer service-role-looking-token' }],
    ]
    for (const [label, headers] of cases) {
      const { post, record, log } = harness()
      const response = await post(body, headers)
      expect(response.status, label).toBe(401)
      expect(await response.json(), label).toEqual({ ok: false, error: 'invalid-signature' })
      expect(record, label).not.toHaveBeenCalled()
      expect(log, label).toHaveBeenCalledWith('warn', 'rejected', expect.objectContaining({ reason: expect.any(String) }))
    }
  })

  it('verifies the signature before it reads the body as JSON', async () => {
    const { post, record } = harness()
    // Unsigned garbage is refused as unsigned, not as bad JSON.
    expect((await post('not json', {})).status).toBe(401)
    // Signed garbage reached the parser.
    const signed = await post('not json')
    expect(signed.status).toBe(400)
    expect(await signed.json()).toEqual({ ok: false, error: 'invalid-json' })
    expect(record).not.toHaveBeenCalled()
  })

  it('answers 500 without the secret, so the provider keeps the event and tries again', async () => {
    const body = JSON.stringify(providerPayload('email.delivered'))
    for (const secret of [undefined, null, '', '   ']) {
      const { post, record, log } = harness({ secret: () => secret })
      const response = await post(body)
      expect(response.status).toBe(500)
      expect(await response.json()).toEqual({ ok: false, error: 'unavailable' })
      expect(record).not.toHaveBeenCalled()
      expect(log).toHaveBeenCalledWith('error', 'missing-resend-webhook-secret')
    }
    // A secret that is set but is not a key is ours to fix too.
    const broken = harness({ secret: () => 'whsec_***' })
    expect((await broken.post(body)).status).toBe(500)
    expect(broken.record).not.toHaveBeenCalled()
    expect(broken.log).toHaveBeenCalledWith('error', 'invalid-resend-webhook-secret')
  })

  it('answers 500 when the write fails and leaves the reason in the log', async () => {
    const { post, record, log } = harness()
    record.mockRejectedValueOnce(new Error('connection refused'))
    const response = await post(JSON.stringify(providerPayload('email.delivered')))
    expect(response.status).toBe(500)
    expect(await response.json()).toEqual({ ok: false, error: 'unavailable' })
    expect(log).toHaveBeenCalledWith('error', 'record-failed', {
      event: 'delivered',
      messageId: EMAIL_ID,
      error: 'connection refused',
    })
  })

  it('settles an event it does not act on with 200 and no write', async () => {
    const { post, record } = harness()
    for (const type of ['email.sent', 'email.opened', 'email.delivery_delayed', 'contact.created']) {
      const response = await post(JSON.stringify(providerPayload(type)))
      expect(response.status, type).toBe(200)
      expect(await response.json(), type).toEqual({ ok: true, ignored: type })
    }
    const unreadable = await post(JSON.stringify({ type: 'email.bounced', data: {} }))
    expect(unreadable.status).toBe(200)
    expect(await unreadable.json()).toEqual({ ok: true, ignored: 'missing-email-id' })
    expect(record).not.toHaveBeenCalled()
  })

  it('accepts only POST and a body of a sane size', async () => {
    const { deps, record, post } = harness()
    for (const method of ['GET', 'HEAD', 'PUT', 'DELETE', 'OPTIONS']) {
      const response = await handleResendWebhook(new Request(URL, { method }), deps)
      expect(response.status, method).toBe(405)
    }
    expect(RESEND_WEBHOOK_MAX_BODY_BYTES).toBe(256 * 1024)
    const huge = JSON.stringify({ type: 'email.delivered', data: { email_id: EMAIL_ID, padding: 'x'.repeat(RESEND_WEBHOOK_MAX_BODY_BYTES) } })
    expect((await post(huge)).status).toBe(413)
    // A chunked body declares no length: the read stops at the limit.
    let pulled = 0
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1
        controller.enqueue(new Uint8Array(64 * 1024))
      },
    })
    const chunked = new Request(URL, { method: 'POST', headers: sign('{}'), body: endless, duplex: 'half' } as RequestInit)
    expect((await handleResendWebhook(chunked, deps)).status).toBe(413)
    expect(pulled).toBeLessThanOrEqual(6)
    expect(record).not.toHaveBeenCalled()
  })
})

describe('resend-webhook wiring', () => {
  const fn = read('supabase/functions/resend-webhook/index.ts')

  it('calls the database function with the service role and nothing else', () => {
    expect(fn).toContain("secret: () => Deno.env.get('RESEND_WEBHOOK_SECRET')")
    expect(fn).toContain("admin.rpc('record_email_provider_event', emailProviderEventRpcArgs(event))")
    // The argument names are the parameter names of the SQL function, in its order.
    const sql = read('supabase/migrations/0195_email_provider_events.sql')
    const start = sql.indexOf('create or replace function public.record_email_provider_event(')
    const signature = sql.slice(start, sql.indexOf(')\nreturns jsonb', start))
    const parameters = [...signature.matchAll(/^\s+(p_[a-z_]+) /gm)].map((match) => match[1])
    expect(parameters).toHaveLength(7)
    expect(Object.keys(emailProviderEventRpcArgs({
      event: 'bounced',
      messageId: EMAIL_ID,
      sendId: SEND_ID,
      recipient: 'reader@example.com',
      occurredAt: '2026-11-18T23:41:12.126Z',
      bounceType: 'Permanent',
      bounceSubtype: 'General',
    }))).toEqual(parameters)
    expect(fn).not.toMatch(/\.from\(/)
    expect(fn).not.toMatch(/console\./)
    expect(fn).toContain('supabase functions deploy resend-webhook --no-verify-jwt')
  })

  // Skipped in the public repository: it reads the agent instruction file, which the owner adds after the bootstrap.
  it.skip('is on the list of externally called functions', () => {
    const agents = read('AGENTS.md')
    const noVerifyList = agents.slice(
      agents.indexOf('**Externally-called functions deploy with `--no-verify-jwt`**'),
      agents.indexOf('Everything else keeps JWT verification.'),
    )
    expect(noVerifyList).toContain('resend-webhook')
    expect(read('SETUP_MONETIZACAO.md')).toContain('supabase functions deploy resend-webhook --no-verify-jwt')
    expect(read('SETUP_MONETIZACAO.md')).toContain('RESEND_WEBHOOK_SECRET')
  })

  it('keeps the database function server-only and idempotent', () => {
    const sql = read('supabase/migrations/0195_email_provider_events.sql')
    const start = sql.indexOf('create or replace function public.record_email_provider_event(')
    const body = sql.slice(start, sql.indexOf('revoke all on function public.record_email_provider_event', start))
    expect(body).toContain("if coalesce(auth.role() = 'service_role', false) is not true then")
    expect(body).toContain("set search_path = ''")
    expect(body).toContain('on conflict (user_id) do nothing')
    expect(body).toContain("coalesce(send.delivered_at, v_at)")
    expect(body).toContain("coalesce(send.bounced_at, v_at)")
    expect(body).toContain("coalesce(send.complained_at, v_at)")
    expect(sql).toContain(
      'revoke all on function public.record_email_provider_event(text, text, uuid, text, timestamptz, text, text)\n  from public, anon, authenticated;',
    )
    expect(sql).toContain(
      'grant execute on function public.record_email_provider_event(text, text, uuid, text, timestamptz, text, text)\n  to service_role;',
    )
  })
})
