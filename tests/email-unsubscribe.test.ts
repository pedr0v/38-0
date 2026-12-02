import { readFileSync } from 'fs'
import { resolve } from 'path'
import { describe, expect, it, vi } from 'vitest'

import {
  signEmailUnsubscribeToken,
  verifyEmailUnsubscribeToken,
} from '../supabase/functions/_shared/emailTokens'
import {
  EMAIL_UNSUBSCRIBE_PAGE,
  emailUnsubscribeEndpointUrl,
  emailUnsubscribeLinks,
  emailUnsubscribePageUrl,
  handleEmailUnsubscribe,
  listUnsubscribeHeaders,
} from '../supabase/functions/_shared/emailUnsubscribe'

const read = (path: string) => readFileSync(resolve(__dirname, '..', path), 'utf8')

const SECRET = 'test-unsubscribe-secret'
const USER = '00000000-0000-4000-8000-000000000001'
const SEND = '11111111-1111-4111-8111-111111111111'
const FUNCTION_URL = 'https://project.supabase.co/functions/v1/email-unsubscribe'

function base64Url(value: string): string {
  return Buffer.from(value, 'utf8').toString('base64url')
}

/** A token as the emails sent before 18/11/2026 carry it: with the time it was signed. */
async function legacyToken(userId: string, campaign: string | null, issuedAt: number): Promise<string> {
  const payload = base64Url(JSON.stringify({ userId, campaign, iat: issuedAt }))
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const signature = Buffer.from(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payload))).toString('base64url')
  return `${payload}.${signature}`
}

function deps(overrides: Partial<Parameters<typeof handleEmailUnsubscribe>[1]> = {}) {
  const suppress = vi.fn<(userId: string, reason: string) => Promise<void>>(async () => {})
  const warn = vi.fn()
  return { suppress, warn, options: { secret: () => SECRET, suppress, warn, ...overrides } }
}

describe('unsubscribe token', () => {
  it('is the same on every signature of the same send, at any time', async () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date('2026-11-18T12:00:00Z'))
      const first = await signEmailUnsubscribeToken(USER, 'welcome-d0-v1', SECRET, SEND)
      vi.setSystemTime(new Date('2026-11-19T03:30:00Z'))
      const retry = await signEmailUnsubscribeToken(USER, 'welcome-d0-v1', SECRET, SEND)
      expect(retry).toBe(first)
      expect(await signEmailUnsubscribeToken(USER, 'novidades-2026-11', SECRET))
        .toBe(await signEmailUnsubscribeToken(USER, 'novidades-2026-11', SECRET))
    } finally {
      vi.useRealTimers()
    }
  })

  it('differs by account, campaign, send and secret', async () => {
    const token = await signEmailUnsubscribeToken(USER, 'welcome-d0-v1', SECRET, SEND)
    const others = await Promise.all([
      signEmailUnsubscribeToken('00000000-0000-4000-8000-000000000002', 'welcome-d0-v1', SECRET, SEND),
      signEmailUnsubscribeToken(USER, 'daily-lost-v1', SECRET, SEND),
      signEmailUnsubscribeToken(USER, 'welcome-d0-v1', SECRET, '22222222-2222-4222-8222-222222222222'),
      signEmailUnsubscribeToken(USER, 'welcome-d0-v1', SECRET),
      signEmailUnsubscribeToken(USER, 'welcome-d0-v1', 'another-secret', SEND),
    ])
    expect(new Set([token, ...others]).size).toBe(6)
  })

  it('verifies the stable token and the token of an email already in an inbox', async () => {
    expect(await verifyEmailUnsubscribeToken(await signEmailUnsubscribeToken(USER, 'welcome-d0-v1', SECRET, SEND), SECRET))
      .toEqual({ userId: USER, campaign: 'welcome-d0-v1', sendId: SEND, issuedAt: null })
    expect(await verifyEmailUnsubscribeToken(await signEmailUnsubscribeToken(USER, null, SECRET), SECRET))
      .toEqual({ userId: USER, campaign: null, sendId: null, issuedAt: null })
    expect(await verifyEmailUnsubscribeToken(await legacyToken(USER, 'cta-winback-v1', 1_790_000_000_000), SECRET))
      .toEqual({ userId: USER, campaign: 'cta-winback-v1', sendId: null, issuedAt: 1_790_000_000_000 })
  })

  it('refuses a forged, cut or foreign token', async () => {
    const token = await signEmailUnsubscribeToken(USER, 'welcome-d0-v1', SECRET, SEND)
    const [payload, signature] = token.split('.')
    const forged = base64Url(JSON.stringify({ userId: '00000000-0000-4000-8000-000000000009', campaign: 'welcome-d0-v1' }))
    for (const bad of [
      `${forged}.${signature}`,
      `${payload}.${signature.slice(0, -2)}xx`,
      payload,
      `${payload}.${signature}.extra`,
      '',
      await signEmailUnsubscribeToken(USER, 'welcome-d0-v1', 'another-secret', SEND),
      await signEmailUnsubscribeToken('', 'welcome-d0-v1', SECRET, SEND),
    ]) {
      await expect(verifyEmailUnsubscribeToken(bad, SECRET), bad).rejects.toThrow('invalid-token')
    }
  })
})

describe('unsubscribe links of an email', () => {
  it('puts the site page in the body and the one-click headers on the function', () => {
    const links = emailUnsubscribeLinks('https://project.supabase.co/', 'abc.def', 'pt')
    expect(links.pageUrl).toBe('https://38zero.com.br/descadastro?token=abc.def&lang=pt')
    expect(links.headers).toEqual({
      'List-Unsubscribe': `<${FUNCTION_URL}?token=abc.def&lang=pt>`,
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    })
    expect(emailUnsubscribeEndpointUrl('https://project.supabase.co', 'abc.def', 'en')).toBe(`${FUNCTION_URL}?token=abc.def&lang=en`)
    expect(listUnsubscribeHeaders('https://example.com/u')['List-Unsubscribe']).toBe('<https://example.com/u>')
  })

  it('keeps only a known language in the link', () => {
    expect(emailUnsubscribePageUrl('abc.def', 'es')).toBe(`${EMAIL_UNSUBSCRIBE_PAGE}?token=abc.def&lang=es`)
    expect(emailUnsubscribePageUrl('abc.def', 'fr')).toBe(`${EMAIL_UNSUBSCRIBE_PAGE}?token=abc.def`)
    expect(emailUnsubscribePageUrl(null, null)).toBe(EMAIL_UNSUBSCRIBE_PAGE)
  })
})

describe('email-unsubscribe function', () => {
  it('unsubscribes on the one-click POST of a mailbox provider', async () => {
    const { suppress, options } = deps()
    const token = await signEmailUnsubscribeToken(USER, 'welcome-d0-v1', SECRET, SEND)
    const response = await handleEmailUnsubscribe(
      new Request(`${FUNCTION_URL}?token=${token}&lang=pt`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: 'List-Unsubscribe=One-Click',
      }),
      options,
    )
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ ok: true })
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe('*')
    expect(suppress).toHaveBeenCalledTimes(1)
    expect(suppress).toHaveBeenCalledWith(USER, 'unsubscribe:welcome-d0-v1')
  })

  it('unsubscribes with the token of an older email and with no campaign', async () => {
    const { suppress, options } = deps()
    const legacy = await legacyToken(USER, 'novidades-2026-09', 1_790_000_000_000)
    expect((await handleEmailUnsubscribe(new Request(`${FUNCTION_URL}?token=${legacy}`, { method: 'POST' }), options)).status).toBe(200)
    const bare = await signEmailUnsubscribeToken(USER, null, SECRET)
    expect((await handleEmailUnsubscribe(new Request(`${FUNCTION_URL}?token=${bare}`, { method: 'POST' }), options)).status).toBe(200)
    expect(suppress.mock.calls).toEqual([[USER, 'unsubscribe:novidades-2026-09'], [USER, 'unsubscribe']])
  })

  it('never unsubscribes on GET: it sends the reader to the page of the site', async () => {
    const { suppress, options } = deps()
    const token = await signEmailUnsubscribeToken(USER, 'welcome-d0-v1', SECRET, SEND)
    for (const method of ['GET', 'HEAD']) {
      const response = await handleEmailUnsubscribe(new Request(`${FUNCTION_URL}?token=${token}&lang=en`, { method }), options)
      expect(response.status).toBe(303)
      expect(response.headers.get('Location')).toBe(`https://38zero.com.br/descadastro?token=${token}&lang=en`)
      expect(response.headers.get('Cache-Control')).toBe('no-store')
      expect(await response.text()).toBe('')
    }
    expect(suppress).not.toHaveBeenCalled()
  })

  it('redirects only to the page of the site, whatever the query carries', async () => {
    const { options } = deps()
    for (const query of [
      '?token=%3Cscript%3E&lang=pt',
      '?token=abc&lang=//evil.example',
      '?token=abc.def%0d%0aSet-Cookie:x&lang=pt',
      '?next=https://evil.example&redirect=https://evil.example',
      '',
    ]) {
      const response = await handleEmailUnsubscribe(new Request(`${FUNCTION_URL}${query}`), options)
      const location = new URL(response.headers.get('Location') ?? '')
      expect(response.status).toBe(303)
      expect(`${location.origin}${location.pathname}`, query).toBe('https://38zero.com.br/descadastro')
      expect([...location.searchParams.keys()].filter((key) => key !== 'lang'), query).toEqual([])
    }
    const spanish = await handleEmailUnsubscribe(new Request(`${FUNCTION_URL}?lang=es`), options)
    expect(spanish.headers.get('Location')).toBe('https://38zero.com.br/descadastro?lang=es')
  })

  it('refuses a POST with a forged or missing token and writes nothing', async () => {
    const { suppress, warn, options } = deps()
    const token = await signEmailUnsubscribeToken(USER, 'welcome-d0-v1', 'another-secret', SEND)
    for (const query of [`?token=${token}`, '?token=abc.def', '?token=', '']) {
      const response = await handleEmailUnsubscribe(new Request(`${FUNCTION_URL}${query}`, { method: 'POST' }), options)
      expect(response.status, query).toBe(400)
      expect(await response.json()).toEqual({ ok: false, error: 'invalid-token' })
    }
    expect(suppress).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalledTimes(4)
  })

  it('answers 500 and logs when the write or the secret fails, so the provider tries again', async () => {
    const token = await signEmailUnsubscribeToken(USER, 'welcome-d0-v1', SECRET, SEND)
    const broken = deps({ suppress: vi.fn(async () => { throw new Error('database-down') }) })
    const failed = await handleEmailUnsubscribe(new Request(`${FUNCTION_URL}?token=${token}`, { method: 'POST' }), broken.options)
    expect(failed.status).toBe(500)
    expect(await failed.json()).toEqual({ ok: false, error: 'unavailable' })
    expect(broken.warn).toHaveBeenCalledWith('suppression-write-failed:database-down')

    const noSecret = deps({ secret: () => { throw new Error('missing-email-unsub-secret') } })
    const unavailable = await handleEmailUnsubscribe(new Request(`${FUNCTION_URL}?token=${token}`, { method: 'POST' }), noSecret.options)
    expect(unavailable.status).toBe(500)
    expect(noSecret.suppress).not.toHaveBeenCalled()
    expect(noSecret.warn).toHaveBeenCalledWith('missing-email-unsub-secret')
  })

  it('answers the preflight and refuses other methods', async () => {
    const { suppress, options } = deps()
    const preflight = await handleEmailUnsubscribe(new Request(FUNCTION_URL, { method: 'OPTIONS' }), options)
    expect(preflight.status).toBe(200)
    expect(preflight.headers.get('Access-Control-Allow-Origin')).toBe('*')
    for (const method of ['PUT', 'DELETE', 'PATCH']) {
      expect((await handleEmailUnsubscribe(new Request(FUNCTION_URL, { method }), options)).status).toBe(405)
    }
    expect(suppress).not.toHaveBeenCalled()
  })

  it('is the handler the deployed function serves, writing with the service role', () => {
    const fn = read('supabase/functions/email-unsubscribe/index.ts')
    expect(fn).toContain('handleEmailUnsubscribe(req, {')
    expect(fn).toContain("requiredEnv('EMAIL_UNSUB_SECRET')")
    expect(fn).toContain("admin.from('email_suppressions').upsert(")
    expect(fn).toContain("{ onConflict: 'user_id' }")
    expect(fn).not.toContain('text/html')
  })
})
