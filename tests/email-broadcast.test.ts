import { createHash } from 'crypto'
import { readFileSync } from 'fs'
import { resolve } from 'path'
import { describe, expect, it, vi } from 'vitest'
import {
  chunkEmailBroadcastItems,
  createEmailBroadcastStore,
  EMAIL_BROADCAST_AUDIENCES,
  EMAIL_BROADCAST_LANGUAGES,
  emailBroadcastSender,
  resendBatchMessageIds,
  type EmailBroadcastAdminClient,
  type Recipient,
  renderEmailBroadcast,
  emailBroadcastPayloadHash,
  emailSendDedupePayload,
  executeEmailBroadcast,
  FULL_BASE_BROADCAST_AUDIENCES,
  FULL_BASE_BROADCAST_FLAG,
  isFullBaseBroadcastAllowed,
  MAX_SEND_RUNTIME_MS,
  parseEmailBroadcastPayload,
  planEmailBroadcastRecipients,
  PROVIDER_REFUSED_RECIPIENT_ERROR,
  RECIPIENT_ISOLATION_DEADLINE_MS,
  RECIPIENT_ISOLATION_PROBE_LIMIT,
  RECIPIENT_NOT_ATTEMPTED_ERROR,
  RESEND_REQUEST_TIMEOUT_MS,
  withoutEmailAddresses,
  type EmailBroadcastRuntime,
  type EmailBroadcastStore,
} from '../supabase/functions/_shared/emailBroadcast'
import { deriveEmailSendUuid, signEmailUnsubscribeToken, verifyEmailUnsubscribeToken } from '../supabase/functions/_shared/emailTokens'
import { addUtmToBroadcastPayload } from '../supabase/functions/_shared/emailLinks'
import {
  isReservedEmailAddress,
  reservedEmailAddressReason,
} from '../supabase/functions/_shared/emailReservedAddress'

const rootDir = resolve(__dirname, '..')
const read = (path: string) => readFileSync(resolve(rootDir, path), 'utf8')

const input = (overrides: Record<string, unknown> = {}) => ({
  campaign: 'test-campaign-v1',
  from: '38-0 <naoresponda@38zero.com.br>',
  subject: 'Test campaign',
  blocks: [
    { type: 'paragraph', parts: [{ text: 'Hello.' }] },
    { type: 'cta' },
  ],
  cta: { label: 'Play', url: 'https://38zero.com.br/' },
  audience: 'active-30d',
  ...overrides,
})

describe('email broadcast pure engine', () => {
  it('accepts only named server-side audience selectors', () => {
    expect(parseEmailBroadcastPayload(input({ audience: 'all' })).audience).toBe('all')
    expect(parseEmailBroadcastPayload(input({ audience: 'members' })).audience).toBe('members')
    expect(parseEmailBroadcastPayload(input({ audience: 'non-members' })).audience).toBe('non-members')
    expect(parseEmailBroadcastPayload(input({ audience: 'non-members-30d' })).audience)
      .toBe('non-members-30d')
    expect(parseEmailBroadcastPayload(input({ audience: 'active-30d' })).audience).toBe('active-30d')
    expect(parseEmailBroadcastPayload(input({ audience: 'active-90d' })).audience).toBe('active-90d')
    expect(parseEmailBroadcastPayload(input({ audience: 'active-30d-non-members' })).audience)
      .toBe('active-30d-non-members')
    expect(() => parseEmailBroadcastPayload(input({ audience: 'active-90d-non-members' })))
      .toThrow('invalid-audience')
    expect(() => parseEmailBroadcastPayload(input({ audience: 'active-60d' })))
      .toThrow('invalid-audience')
    expect(() => parseEmailBroadcastPayload(input({ audience: 'non-members-90d' })))
      .toThrow('invalid-audience')
    expect(() => parseEmailBroadcastPayload(input({ audience: 'paid = true' })))
      .toThrow('invalid-audience')
    expect(() => parseEmailBroadcastPayload(input({ audience: { paid: true } })))
      .toThrow('invalid-audience')
  })

  it('accepts the accounts of an account notice by its key, never a list of ids', async () => {
    expect(parseEmailBroadcastPayload(input({ audience: 'account-notice:pix-renewal-2026-11' })).audience)
      .toBe('account-notice:pix-renewal-2026-11')
    expect(parseEmailBroadcastPayload(input({ audience: `account-notice:${'a'.repeat(100)}` })).audience)
      .toHaveLength('account-notice:'.length + 100)
    for (const audience of [
      'account-notice:',
      'account-notice:Pix-Renewal',
      'account-notice:pix renewal',
      "account-notice:x' or true --",
      'account-notice:-pix',
      `account-notice:${'a'.repeat(101)}`,
      'account-notices:pix-renewal-2026-11',
      'pix-renewal-2026-11',
      ['00000000-0000-4000-8000-000000990102'],
      { userIds: ['00000000-0000-4000-8000-000000990102'] },
    ]) {
      expect(() => parseEmailBroadcastPayload(input({ audience })), JSON.stringify(audience))
        .toThrow('invalid-audience')
    }
    // The notice is part of the campaign identity: another list is another campaign.
    const notice = parseEmailBroadcastPayload(input({ audience: 'account-notice:pix-renewal-2026-11' }))
    expect(await emailBroadcastPayloadHash({ ...notice, audience: 'account-notice:pix-renewal-2026-12' }))
      .not.toBe(await emailBroadcastPayloadHash(notice))
  })

  it('excludes suppressed and already-recorded recipients while keeping independent counters', () => {
    const plan = planEmailBroadcastRecipients([
      { id: 'late', email: 'late@fixture.38zero.com.br', createdAt: '2026-01-03' },
      { id: 'no-email', email: null, createdAt: '2026-01-01' },
      { id: 'both', email: 'both@fixture.38zero.com.br', createdAt: '2026-01-04' },
      { id: 'ready', email: 'ready@fixture.38zero.com.br', createdAt: '2026-01-02' },
    ], new Set(['late', 'both']), new Set(['both']))

    expect(plan).toEqual({
      pageUsers: 4,
      emailableUsers: 3,
      suppressed: 2,
      alreadySent: 1,
      reservedAddress: 0,
      recipients: [{ userId: 'ready', email: 'ready@fixture.38zero.com.br' }],
    })
  })

  it('builds the unique campaign claim payload explicitly', () => {
    expect(emailSendDedupePayload(
      [{ userId: 'user-1', email: 'one@fixture.38zero.com.br' }],
      'immutable-v1',
      '2026-07-25T12:00:00.000Z',
    )).toEqual([{
      user_id: 'user-1',
      campaign: 'immutable-v1',
      status: 'pending',
      claimed_at: '2026-07-25T12:00:00.000Z',
      attempts: 1,
      last_error: null,
    }])
    // With the id and the token of the send, the row is born measurable.
    expect(emailSendDedupePayload(
      [{ userId: 'user-1', email: 'one@fixture.38zero.com.br', sendId: 'send-1', attributionToken: 'token-1' }],
      'immutable-v1',
      '2026-07-25T12:00:00.000Z',
    )).toEqual([{
      user_id: 'user-1',
      campaign: 'immutable-v1',
      status: 'pending',
      claimed_at: '2026-07-25T12:00:00.000Z',
      attempts: 1,
      last_error: null,
      id: 'send-1',
      attribution_token: 'token-1',
      funnel_version: 'v2',
    }])
  })

  it('keeps lookup and provider chunk boundaries exact', () => {
    const items = Array.from({ length: 301 }, (_, index) => index)
    expect(chunkEmailBroadcastItems(items.slice(0, 149), 150).map((chunk) => chunk.length))
      .toEqual([149])
    expect(chunkEmailBroadcastItems(items.slice(0, 150), 150).map((chunk) => chunk.length))
      .toEqual([150])
    expect(chunkEmailBroadcastItems(items.slice(0, 151), 150).map((chunk) => chunk.length))
      .toEqual([150, 1])
    expect(chunkEmailBroadcastItems(items.slice(0, 201), 100).map((chunk) => chunk.length))
      .toEqual([100, 100, 1])
  })

  it('defaults to dry run and resolves a plan with zero sends or writes', async () => {
    let writes = 0
    let register: boolean | null = null
    const store: EmailBroadcastStore = {
      campaignState: async (_campaign, _hash, shouldRegister) => {
        register = shouldRegister
        return 'unregistered'
      },
      audiencePage: async () => ({
        users: [
          { id: 'ready', email: 'ready@fixture.38zero.com.br', createdAt: '2026-01-01' },
          { id: 'suppressed', email: 'suppressed@fixture.38zero.com.br', createdAt: '2026-01-02' },
          { id: 'sent', email: 'sent@fixture.38zero.com.br', createdAt: '2026-01-03' },
          { id: 'none', email: null, createdAt: '2026-01-04' },
        ],
        hasMore: true,
      }),
      recipientState: async () => ({
        suppressedUsers: new Set(['suppressed']),
        recordedUsers: new Set(['sent']),
      }),
      claimRecipients: async () => {
        writes += 1
        return []
      },
      markRecipientsSent: async () => {
        writes += 1
      },
      markRecipientsFailed: async () => {
        writes += 1
      },
    }
    const fetch = vi.fn()
    const runtime: EmailBroadcastRuntime = {
      apiKey: 'unused',
      unsubscribeSecret: 'unused',
      supabaseUrl: 'https://example.supabase.co',
      now: () => 0,
      sleep: async () => {},
      fetch,
      signUnsubscribeToken: vi.fn(),
    }

    const payload = parseEmailBroadcastPayload(input())
    const result = await executeEmailBroadcast({ store, payload, runtime })

    expect(payload.dryRun).toBe(true)
    expect(register).toBe(false)
    expect(writes).toBe(0)
    expect(fetch).not.toHaveBeenCalled()
    expect(result).toEqual({
      status: 200,
      body: {
        ok: true,
        mode: 'dry-run',
        dryRun: true,
        from: '38-0 <naoresponda@38zero.com.br>',
        replyTo: 'pedro@38zero.com.br',
        language: null,
        page: 1,
        pageSize: 500,
        hasMore: true,
        pageUsers: 4,
        emailableUsers: 3,
        withoutEmail: 1,
        suppressed: 1,
        alreadySent: 1,
        reservedAddress: 0,
        wouldSend: 1,
        pending: 1,
        sent: 0,
        writes: 0,
        pageDone: false,
        done: false,
        nextPage: 2,
      },
    })
  })

  it('makes a replay with an existing campaign record a provider-free no-op', async () => {
    let writes = 0
    const store: EmailBroadcastStore = {
      campaignState: async (_campaign, _hash, register) => register ? 'matched' : 'unregistered',
      audiencePage: async () => ({
        users: [{ id: 'already-sent', email: 'sent@fixture.38zero.com.br', createdAt: '2026-01-01' }],
        hasMore: false,
      }),
      recipientState: async () => ({
        suppressedUsers: new Set(),
        recordedUsers: new Set(['already-sent']),
      }),
      claimRecipients: async () => {
        writes += 1
        return []
      },
      markRecipientsSent: async () => {
        writes += 1
      },
      markRecipientsFailed: async () => {
        writes += 1
      },
    }
    const fetch = vi.fn()
    const runtime: EmailBroadcastRuntime = {
      apiKey: 'unused',
      unsubscribeSecret: 'unused',
      supabaseUrl: 'https://example.supabase.co',
      now: () => 0,
      sleep: async () => {},
      fetch,
      signUnsubscribeToken: vi.fn(),
    }

    const result = await executeEmailBroadcast({
      store,
      payload: parseEmailBroadcastPayload(input({ dryRun: false })),
      runtime,
    })

    expect(writes).toBe(0)
    expect(fetch).not.toHaveBeenCalled()
    expect(result.body).toMatchObject({
      ok: true,
      mode: 'send',
      sent: 0,
      pending: 0,
      alreadySent: 1,
      pageDone: true,
      done: true,
      nextPage: null,
    })
  })

  it('returns the current page as the resume cursor when the runtime budget is exhausted', async () => {
    let writes = 0
    const store: EmailBroadcastStore = {
      campaignState: async () => 'matched',
      audiencePage: async () => ({
        users: [{ id: 'ready', email: 'ready@fixture.38zero.com.br', createdAt: '2026-01-01' }],
        hasMore: true,
      }),
      recipientState: async () => ({
        suppressedUsers: new Set(),
        recordedUsers: new Set(),
      }),
      claimRecipients: async () => {
        writes += 1
        return []
      },
      markRecipientsSent: async () => {
        writes += 1
      },
      markRecipientsFailed: async () => {
        writes += 1
      },
    }
    const fetch = vi.fn()
    let clockReads = 0
    const runtime: EmailBroadcastRuntime = {
      apiKey: 'unused',
      unsubscribeSecret: 'unused',
      supabaseUrl: 'https://example.supabase.co',
      now: () => clockReads++ === 0 ? 0 : 40_000,
      sleep: async () => {},
      fetch,
      signUnsubscribeToken: vi.fn(),
    }

    const result = await executeEmailBroadcast({
      store,
      payload: parseEmailBroadcastPayload(input({ dryRun: false, page: 4 })),
      runtime,
    })

    expect(writes).toBe(0)
    expect(fetch).not.toHaveBeenCalled()
    expect(result.body).toMatchObject({
      ok: true,
      page: 4,
      sent: 0,
      pending: 1,
      pageDone: false,
      done: false,
      nextPage: 4,
    })
  })
})

describe('email broadcast integration contracts', () => {
  it('orders server-only audience paging and documents every selector in SQL', () => {
    const sql = read('supabase/migrations/0062_email_broadcast_engine.sql')

    expect(sql).toContain("p_audience not in ('all', 'members', 'non-members')")
    expect(sql).toContain("p_audience = 'members' and profile.paid is true")
    expect(sql).toContain("p_audience = 'non-members' and coalesce(profile.paid, false) is false")
    expect(sql).toContain('order by auth_user.created_at asc, auth_user.id asc')
    expect(sql).toContain('limit (p_page_size + 1)')
    expect(sql).toContain('service-role-only')
    expect(sql).toContain('revoke execute on function public.email_broadcast_audience_page')
  })

  it('adds the recent non-member selector without changing how membership is decided', () => {
    const sql = read('supabase/migrations/0119_email_broadcast_audience_recent.sql')

    expect(sql).toContain('create or replace function public.email_broadcast_audience_page')
    expect(sql).toContain(
      "p_audience not in ('all', 'members', 'non-members', 'non-members-30d')",
    )
    expect(sql).toContain("p_audience = 'non-members-30d'")
    expect(sql).toContain("and coalesce(profile.paid, false) is false")
    expect(sql).toContain("and auth_user.created_at >= now() - interval '30 days'")
    expect(sql).toContain('order by auth_user.created_at asc, auth_user.id asc')
    expect(sql).toContain('limit (p_page_size + 1)')
    expect(sql).toContain('service-role-only')
    expect(sql).toContain('revoke execute on function public.email_broadcast_audience_page')
    expect(sql).toContain('grant execute on function public.email_broadcast_audience_page')
  })

  it('reads the accounts of an account notice on the server and keeps the named selectors as they were', () => {
    const sql = read('supabase/migrations/0183_account_notices.sql')
    const recent = read('supabase/migrations/0119_email_broadcast_audience_recent.sql')
    const named = (body: string) => {
      const start = body.indexOf('  from auth.users auth_user\n  left join public.profiles')
      return body.slice(start, body.indexOf('limit (p_page_size + 1);', start) + 24)
    }

    expect(sql).toContain('create or replace function public.email_broadcast_audience_page(')
    expect(sql).toContain("if p_audience ~ '^account-notice:[a-z0-9][a-z0-9._-]{0,99}$' then")
    expect(sql).toContain("or p_audience not in ('all', 'members', 'non-members', 'non-members-30d') then")
    expect(sql).toContain('from public.account_notices notice\n    join auth.users auth_user on auth_user.id = notice.user_id\n    where notice.notice_key = v_notice_key\n    order by auth_user.created_at asc, auth_user.id asc')
    expect(named(sql)).toBe(named(recent))
    expect(sql).toContain('service-role-only')
    expect(sql).toContain('revoke execute on function public.email_broadcast_audience_page(text, integer, integer)\n  from public, anon, authenticated;')
    expect(sql).toContain('grant execute on function public.email_broadcast_audience_page(text, integer, integer)\n  to service_role;')
    // The client and the SQL accept the same notice keys as the table.
    expect(sql).toContain("check (notice_key ~ '^[a-z0-9][a-z0-9._-]{0,99}$')")
    expect(read('supabase/functions/_shared/emailBroadcast.ts'))
      .toContain('const ACCOUNT_NOTICE_AUDIENCE = /^account-notice:[a-z0-9][a-z0-9._-]{0,99}$/')
  })

  it('keeps legacy campaign ids and copy while delegating to the shared engine', () => {
    const giveaway = read('supabase/functions/giveaway-broadcast/index.ts')
    const multiplayer = read('supabase/functions/multiplayer-broadcast/index.ts')

    expect(giveaway).toContain("const CAMPAIGN = 'giveaway-extended-v1'")
    expect(giveaway).toContain("const SUBJECT = 'A Seleção caiu. Teu prêmio, não.'")
    expect(giveaway).toContain('1. Foi extendido até 31/07.')
    expect(giveaway).toContain('executeEmailBroadcast({ store, payload })')
    expect(multiplayer).toContain("const CAMPAIGN = 'multiplayer-launch-v1'")
    expect(multiplayer).toContain(
      "const SUBJECT = 'O multiplayer do 38-0 tá on — e tem sala aberta agora'",
    )
    expect(multiplayer).toContain('draft ao vivo')
    expect(multiplayer).toContain('executeEmailBroadcast({ store, payload })')
  })

  it('keeps every broadcast endpoint private', () => {
    const generic = read('supabase/functions/email-broadcast/index.ts')
    const giveaway = read('supabase/functions/giveaway-broadcast/index.ts')
    const multiplayer = read('supabase/functions/multiplayer-broadcast/index.ts')

    expect(generic).toContain("Deno.env.get('EMAIL_BROADCAST_SECRET')")
    expect(generic).toContain("req.headers.get('x-email-broadcast-secret')")
    expect(generic).toContain('isCronAuthorizedRequest(req)')
    expect(giveaway).toContain("Deno.env.get('GIVEAWAY_BROADCAST_SECRET')")
    expect(giveaway).toContain('isCronAuthorizedRequest(req)')
    expect(multiplayer).toContain("Deno.env.get('MULTIPLAYER_BROADCAST_SECRET')")
    expect(multiplayer).toContain('isCronAuthorizedRequest(req)')
  })
})


describe('approved HTML broadcast templates', () => {
  it('accepts the approved campaign with a public member screenshot', () => {
    const payload = parseEmailBroadcastPayload(JSON.parse(read('campaigns/novidades-2026-09/payload.json')))
    const rendered = renderEmailBroadcast(payload, 'https://example.com/unsubscribe?token=test')
    expect(rendered.html).toContain('/marketing-assets/home-nova-74390755276c9b81.png')
    expect(rendered.html).toContain('action=write-review')
    expect(rendered.html).toContain('Android')
    expect(rendered.html).not.toMatch(/{{|cid:/)
  })

  const template = {
    html: '<h1>Novidades</h1><img src="https://example.com/home.png"><a href="{{unsubscribe_url}}">Sair</a>',
    text: 'Novidades. Sair: {{unsubscribe_url}}',
  }

  it('keeps the approved layout and inserts each recipient unsubscribe link', () => {
    const payload = parseEmailBroadcastPayload(input({ template }))
    const result = renderEmailBroadcast(payload, 'https://example.com/unsubscribe?token=one&lang=pt')
    expect(result.html).toContain('<h1>Novidades</h1>')
    expect(result.html).toContain('token=one&amp;lang=pt')
    expect(result.text).toContain('token=one&lang=pt')
    expect(JSON.stringify(result)).not.toContain('{{unsubscribe_url}}')
    expect(renderEmailBroadcast(payload, 'https://example.com/two').html).not.toContain('token=one')
  })

  it('rejects missing unsubscribe links, unresolved fields and unsupported image sources', () => {
    for (const invalid of [
      { ...template, text: 'No unsubscribe' },
      { ...template, html: '<p>No unsubscribe</p>' },
      { ...template, html: template.html + '{{price}}' },
      ...['cid:home', 'data:image/png;base64,abc', 'home.png'].map((src) => ({
        ...template, html: template.html.replace('https://example.com/home.png', src),
      })),
    ]) {
      expect(() => parseEmailBroadcastPayload(input({ template: invalid }))).toThrow()
    }
  })

  it('includes HTML and text in campaign identity but excludes paging and dry run', async () => {
    const payload = parseEmailBroadcastPayload(input({ template }))
    const hash = await emailBroadcastPayloadHash(payload)
    expect(await emailBroadcastPayloadHash({ ...payload, page: 2, dryRun: false })).toBe(hash)
    expect(await emailBroadcastPayloadHash({ ...payload, template: { ...template, html: template.html + 'changed' } })).not.toBe(hash)
    expect(await emailBroadcastPayloadHash({ ...payload, template: { ...template, text: template.text + 'changed' } })).not.toBe(hash)
  })
})


describe('email broadcast delivery rules (email review of 18/11/2026)', () => {
  /** A store with two recipients that records what the engine did. */
  function recordingStore() {
    const calls: string[] = []
    const store: EmailBroadcastStore = {
      campaignState: async () => { calls.push('campaignState'); return 'registered' },
      audiencePage: async (audience) => {
        calls.push(`audiencePage:${audience}`)
        return {
          users: [
            { id: 'user-a', email: 'a@fixture.38zero.com.br', createdAt: '2026-01-01' },
            { id: 'user-b', email: 'b@fixture.38zero.com.br', createdAt: '2026-01-02' },
          ],
          hasMore: false,
        }
      },
      recipientState: async () => ({ suppressedUsers: new Set(), recordedUsers: new Set() }),
      claimRecipients: async (recipients) => { calls.push('claim'); return recipients },
      markRecipientsSent: async () => { calls.push('sent') },
      markRecipientsFailed: async () => { calls.push('failed') },
    }
    return { store, calls }
  }

  function sendingRuntime() {
    const fetch = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(
      async () => new Response(JSON.stringify({ data: [{ id: 'r1' }, { id: 'r2' }] }), { status: 200 }),
    )
    const runtime: EmailBroadcastRuntime = {
      apiKey: 'test-key',
      unsubscribeSecret: 'broadcast-secret',
      supabaseUrl: 'https://example.supabase.co',
      now: () => 0,
      sleep: async () => {},
      fetch,
      signUnsubscribeToken: signEmailUnsubscribeToken,
    }
    return { runtime, fetch }
  }

  it('refuses the whole-base audiences, dry run included, before any read or write', async () => {
    expect(FULL_BASE_BROADCAST_AUDIENCES).toEqual(['all', 'non-members'])
    for (const audience of FULL_BASE_BROADCAST_AUDIENCES) {
      for (const dryRun of [true, false]) {
        for (const allowFullBase of [undefined, false]) {
          const { store, calls } = recordingStore()
          const { runtime, fetch } = sendingRuntime()
          const result = await executeEmailBroadcast({
            store,
            payload: parseEmailBroadcastPayload(input({ audience, dryRun })),
            runtime,
            ...(allowFullBase === undefined ? {} : { allowFullBase }),
          })
          expect(result.status).toBe(403)
          expect(result.body).toMatchObject({ ok: false, error: 'full-base-broadcast-locked', audience })
          expect(calls).toEqual([])
          expect(fetch).not.toHaveBeenCalled()
        }
      }
    }
  })

  it('leaves every other audience open and unlocks the whole base only with the flag', async () => {
    const locked = new Set(FULL_BASE_BROADCAST_AUDIENCES)
    for (const audience of [...EMAIL_BROADCAST_AUDIENCES.filter((name) => !locked.has(name)), 'account-notice:pix-renewal-2026-11']) {
      const { store, calls } = recordingStore()
      const result = await executeEmailBroadcast({ store, payload: parseEmailBroadcastPayload(input({ audience })), runtime: sendingRuntime().runtime })
      expect(result.status, audience).toBe(200)
      expect(calls).toContain(`audiencePage:${audience}`)
    }
    const { store, calls } = recordingStore()
    const unlocked = await executeEmailBroadcast({
      store,
      payload: parseEmailBroadcastPayload(input({ audience: 'all' })),
      runtime: sendingRuntime().runtime,
      allowFullBase: true,
    })
    expect(unlocked.status).toBe(200)
    expect(calls).toContain('audiencePage:all')
  })

  it('reads the flag as off unless it is exactly true', () => {
    expect(FULL_BASE_BROADCAST_FLAG).toBe('ALLOW_FULL_BASE_BROADCAST')
    for (const off of [undefined, null, '', '0', '1', 'false', 'yes', 'on', 'truthy', 'tru']) {
      expect(isFullBaseBroadcastAllowed(off), String(off)).toBe(false)
    }
    for (const on of ['true', 'TRUE', ' true ']) expect(isFullBaseBroadcastAllowed(on), on).toBe(true)
    const generic = read('supabase/functions/email-broadcast/index.ts')
    expect(generic).toContain('allowFullBase: isFullBaseBroadcastAllowed(Deno.env.get(FULL_BASE_BROADCAST_FLAG))')
    // The legacy one-off functions never pass the flag: their whole-base audience stays locked.
    for (const legacy of ['giveaway-broadcast', 'multiplayer-broadcast']) {
      const fn = read(`supabase/functions/${legacy}/index.ts`)
      expect(fn).toContain("audience: 'all'")
      expect(fn).not.toContain('allowFullBase')
      expect(fn).not.toContain('ALLOW_FULL_BASE_BROADCAST')
    }
  })

  it('sends each email with the one-click unsubscribe headers and a link to the page of the site', async () => {
    const { store, calls } = recordingStore()
    const { runtime, fetch } = sendingRuntime()
    const result = await executeEmailBroadcast({
      store,
      payload: parseEmailBroadcastPayload(input({ dryRun: false })),
      runtime,
    })
    expect(result.body).toMatchObject({ ok: true, sent: 2 })
    expect(calls).toEqual(['campaignState', 'audiencePage:active-30d', 'claim', 'sent'])
    expect(fetch).toHaveBeenCalledTimes(1)
    const [url, init] = fetch.mock.calls[0]
    expect(url).toBe('https://api.resend.com/emails/batch')
    const batch = JSON.parse(String(init.body)) as { to: string[]; from: string; html: string; text: string; headers: Record<string, string> }[]
    expect(batch.map((email) => email.to)).toEqual([['a@fixture.38zero.com.br'], ['b@fixture.38zero.com.br']])
    for (const [index, userId] of ['user-a', 'user-b'].entries()) {
      const email = batch[index]
      expect(Object.keys(email.headers).sort()).toEqual(['List-Unsubscribe', 'List-Unsubscribe-Post'])
      expect(email.headers['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click')
      const target = new URL(email.headers['List-Unsubscribe'].replace(/^<|>$/g, ''))
      expect(email.headers['List-Unsubscribe']).toMatch(/^<https:\/\/[^<>\s]+>$/)
      expect(`${target.origin}${target.pathname}`).toBe('https://example.supabase.co/functions/v1/email-unsubscribe')
      const token = target.searchParams.get('token') ?? ''
      expect(await verifyEmailUnsubscribeToken(token, 'broadcast-secret'))
        .toEqual({ userId, campaign: 'test-campaign-v1', sendId: null, issuedAt: null })
      // The body link opens the page of the site with the same token.
      expect(email.text).toContain(`https://38zero.com.br/descadastro?token=${token}&lang=pt`)
      expect(email.html).toContain(`href="https://38zero.com.br/descadastro?token=${token}&amp;lang=pt"`)
      expect(email.from).toBe('38-0 <naoresponda@38zero.com.br>')
    }
    expect(batch[0].headers['List-Unsubscribe']).not.toBe(batch[1].headers['List-Unsubscribe'])
  })

  it('builds the same request body on a replay, so the provider idempotency key holds', async () => {
    const bodies: string[] = []
    for (const now of [0, 86_400_000]) {
      const { store } = recordingStore()
      const { runtime, fetch } = sendingRuntime()
      await executeEmailBroadcast({ store, payload: parseEmailBroadcastPayload(input({ dryRun: false })), runtime: { ...runtime, now: () => now } })
      bodies.push(String(fetch.mock.calls[0][1].body))
    }
    expect(bodies[1]).toBe(bodies[0])
  })

  it('accepts only the one sender name', () => {
    expect(parseEmailBroadcastPayload(input({ from: '38-0 <noreply@38zero.com.br>' })).from).toBe('38-0 <noreply@38zero.com.br>')
    for (const from of [
      '38 a 0 <naoresponda@38zero.com.br>',
      '38-0 — trinta e oito a zero <naoresponda@38zero.com.br>',
      '38-0: trinta e oito a zero <naoresponda@38zero.com.br>',
      '38-0: thirty-eight nil <noreply@38zero.com.br>',
      '"38-0" <naoresponda@38zero.com.br>',
      '38-0  <naoresponda@38zero.com.br>',
      'naoresponda@38zero.com.br',
    ]) {
      expect(() => parseEmailBroadcastPayload(input({ from })), from).toThrow('invalid-from-name')
    }
    expect(() => parseEmailBroadcastPayload(input({ from: '38-0 <not-an-address>' }))).toThrow('invalid-from')
    for (const campaign of ['desculpas-pix-2026-11', 'novidades-2026-09']) {
      expect(JSON.parse(read(`campaigns/${campaign}/payload.json`)).from).toBe('38-0 <naoresponda@38zero.com.br>')
    }
    for (const legacy of ['giveaway-broadcast', 'multiplayer-broadcast']) {
      expect(read(`supabase/functions/${legacy}/index.ts`)).toContain("const FROM = '38-0 <naoresponda@38zero.com.br>'")
    }
  })

  it('resolves every audience in SQL with confirmed addresses, is_member() and the school rule', () => {
    const sql = read('supabase/migrations/0201_email_broadcast_language_audiences.sql')
    const start = sql.indexOf('create or replace function public.email_broadcast_audience_page(')
    const audience = sql.slice(start, sql.indexOf('revoke execute on function public.email_broadcast_audience_page', start))

    expect(audience).toContain(`p_audience not in (${EMAIL_BROADCAST_AUDIENCES.map((name) => `'${name}'`).join(', ')})`)
    // Four queries (account notice, reminder, active, named): each one keeps only confirmed addresses.
    expect(audience.match(/return query/g)).toHaveLength(4)
    expect(audience.match(/auth_user\.email_confirmed_at is not null/g)).toHaveLength(4)
    expect(audience.match(/order by auth_user\.created_at asc, auth_user\.id asc/g)).toHaveLength(4)
    expect(audience.match(/limit \(p_page_size \+ 1\);/g)).toHaveLength(4)
    // The account notice still reaches a school address; the three other queries drop it.
    expect(audience.match(/not public\.email_is_school_address\(auth_user\.email\)/g)).toHaveLength(3)
    // Every query takes the language of the payload.
    expect(audience.match(/\(p_language is null or public\.email_account_language\(auth_user\.raw_user_meta_data\) = p_language\)/g))
      .toHaveLength(4)
    expect(audience).toContain(`p_language not in (${EMAIL_BROADCAST_LANGUAGES.map((name) => `'${name}'`).join(', ')})`)
    expect(audience).not.toMatch(/profile\.paid/)
    expect(audience).toContain("(p_audience = 'members' and coalesce(public.is_member(profile), false))")
    expect(audience).toContain("(p_audience = 'non-members' and not coalesce(public.is_member(profile), false))")
    expect(audience).toContain("(p_audience <> 'active-30d-non-members' or not coalesce(public.is_member(profile), false))")
    expect(audience).toContain("if coalesce(auth.role() = 'service_role', false) is not true then")
    // One function: the three-argument one goes away before the four-argument one is created.
    expect(sql.indexOf('drop function if exists public.email_broadcast_audience_page(text, integer, integer);'))
      .toBeGreaterThan(0)
    expect(sql.indexOf('drop function if exists public.email_broadcast_audience_page(text, integer, integer);'))
      .toBeLessThan(start)
    expect(sql).toContain('revoke execute on function public.email_broadcast_audience_page(text, integer, integer, text)\n  from public, anon, authenticated;')
    expect(sql).toContain('grant execute on function public.email_broadcast_audience_page(text, integer, integer, text)\n  to service_role;')
  })
})

describe('email broadcast language, sender and reply-to (card t_1887f984)', () => {
  type SentEmail = { to: string[]; from: string; reply_to: string; html: string; text: string; headers: Record<string, string> }

  /** A store with one recipient that records how the audience was asked for. */
  function oneRecipientStore() {
    const audienceCalls: unknown[][] = []
    const calls: string[] = []
    const store: EmailBroadcastStore = {
      campaignState: async () => { calls.push('campaignState'); return 'registered' },
      audiencePage: async (...args) => {
        calls.push('audiencePage')
        audienceCalls.push(args)
        return { users: [{ id: 'user-a', email: 'a@fixture.38zero.com.br', createdAt: '2026-01-01' }], hasMore: false }
      },
      recipientState: async () => ({ suppressedUsers: new Set(), recordedUsers: new Set() }),
      claimRecipients: async (recipients) => { calls.push('claim'); return recipients },
      markRecipientsSent: async () => { calls.push('sent') },
      markRecipientsFailed: async () => { calls.push('failed') },
    }
    return { store, calls, audienceCalls }
  }

  function sendingRuntime() {
    const fetch = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(
      async () => new Response(JSON.stringify({ data: [{ id: 'r1' }] }), { status: 200 }),
    )
    const runtime: EmailBroadcastRuntime = {
      apiKey: 'test-key',
      unsubscribeSecret: 'broadcast-secret',
      supabaseUrl: 'https://example.supabase.co',
      now: () => 0,
      sleep: async () => {},
      fetch,
      signUnsubscribeToken: signEmailUnsubscribeToken,
    }
    return { runtime, fetch }
  }

  async function send(overrides: Record<string, unknown>, senderDomain?: string) {
    const { store, calls, audienceCalls } = oneRecipientStore()
    const { runtime, fetch } = sendingRuntime()
    const result = await executeEmailBroadcast({
      store,
      payload: parseEmailBroadcastPayload(input({ dryRun: false, ...overrides })),
      runtime,
      ...(senderDomain ? { senderDomain } : {}),
    })
    const emails = fetch.mock.calls.flatMap(([, init]) => JSON.parse(String(init.body)) as SentEmail[])
    return { result, calls, audienceCalls, emails }
  }

  it('sends the reply of every email to the mailbox a person reads', async () => {
    for (const overrides of [{}, { from: undefined }, { from: undefined, language: 'en' }, { audience: 'account-notice:pix-renewal-2026-11' }]) {
      const { result, emails } = await send(overrides)
      expect(result.body).toMatchObject({ ok: true, sent: 1, replyTo: 'pedro@38zero.com.br' })
      expect(emails).toHaveLength(1)
      expect(emails[0].reply_to).toBe('pedro@38zero.com.br')
    }
  })

  it('accepts a payload written in pt, en or es and nothing else', () => {
    expect(EMAIL_BROADCAST_LANGUAGES).toEqual(['pt', 'en', 'es'])
    expect(parseEmailBroadcastPayload(input()).language).toBeUndefined()
    for (const language of EMAIL_BROADCAST_LANGUAGES) {
      expect(parseEmailBroadcastPayload(input({ language })).language).toBe(language)
    }
    for (const language of ['fr', 'PT', 'pt-BR', '', null, 1, ['pt']]) {
      expect(() => parseEmailBroadcastPayload(input({ language })), JSON.stringify(language)).toThrow('invalid-language')
    }
  })

  it('asks the audience for the accounts of the language of the payload, and for everyone without one', async () => {
    const english = await send({ language: 'en', audience: 'active-30d-non-members' })
    expect(english.audienceCalls).toEqual([['active-30d-non-members', 1, 500, 'en']])
    expect(english.result.body).toMatchObject({ ok: true, sent: 1, language: 'en' })
    const everyone = await send({ audience: 'active-30d-non-members' })
    expect(everyone.audienceCalls).toEqual([['active-30d-non-members', 1, 500, undefined]])
    expect(everyone.result.body).toMatchObject({ ok: true, sent: 1, language: null })
  })

  it('sends the unsubscribe page, the one-click header and the footer in the language of the payload', async () => {
    const footers = {
      pt: ['Se você desejar cancelar nossa newsletter, clique <a href="', '">aqui</a>.', 'Se você desejar cancelar nossa newsletter, clique aqui: '],
      en: ['To unsubscribe from our newsletter, click <a href="', '">here</a>.', 'To unsubscribe from our newsletter, click here: '],
      es: ['Si deseas cancelar nuestra newsletter, haz clic <a href="', '">aquí</a>.', 'Si deseas cancelar nuestra newsletter, haz clic aquí: '],
    } as const
    for (const language of EMAIL_BROADCAST_LANGUAGES) {
      const { emails } = await send({ language })
      const [email] = emails
      const target = new URL(email.headers['List-Unsubscribe'].replace(/^<|>$/g, ''))
      expect(target.searchParams.get('lang')).toBe(language)
      const token = target.searchParams.get('token') ?? ''
      const [htmlLead, htmlEnd, textLead] = footers[language]
      expect(email.html).toContain(`${htmlLead}https://38zero.com.br/descadastro?token=${token}&amp;lang=${language}" style="color:#888888;${htmlEnd}`)
      expect(email.text).toContain(`${textLead}https://38zero.com.br/descadastro?token=${token}&lang=${language}`)
    }
    // A payload without a language keeps the Portuguese page and footer it always had.
    const { emails } = await send({})
    expect(emails[0].headers['List-Unsubscribe']).toContain('&lang=pt>')
    expect(emails[0].text).toContain(footers.pt[2])
  })

  it('sends a payload without `from` from the sender domain of the function, with the address of its language', async () => {
    expect(parseEmailBroadcastPayload(input({ from: undefined })).from).toBeUndefined()
    const cases: [string | undefined, string | undefined, string][] = [
      [undefined, undefined, '38-0 <naoresponda@38zero.com.br>'],
      ['pt', undefined, '38-0 <naoresponda@38zero.com.br>'],
      ['en', undefined, '38-0 <noreply@38zero.com.br>'],
      [undefined, 'news.38zero.com.br', '38-0 <naoresponda@news.38zero.com.br>'],
      ['pt', 'news.38zero.com.br', '38-0 <naoresponda@news.38zero.com.br>'],
      ['en', 'news.38zero.com.br', '38-0 <noreply@news.38zero.com.br>'],
      ['es', 'news.38zero.com.br', '38-0 <noreply@news.38zero.com.br>'],
    ]
    for (const [language, senderDomain, expected] of cases) {
      const { result, emails } = await send({ from: undefined, ...(language ? { language } : {}) }, senderDomain)
      expect(emails.map((email) => email.from), `${language} ${senderDomain}`).toEqual([expected])
      expect(result.body).toMatchObject({ ok: true, sent: 1, from: expected })
    }
    expect(emailBroadcastSender({})).toBe('38-0 <naoresponda@38zero.com.br>')
    expect(emailBroadcastSender({ from: '38-0 <noreply@38zero.com.br>', language: 'pt' }, 'news.38zero.com.br'))
      .toBe('38-0 <noreply@38zero.com.br>')
  })

  it('refuses a payload whose `from` is outside the sender domain, dry run included, before any read or write', async () => {
    for (const dryRun of [true, false]) {
      const { result, calls, emails } = await send({ dryRun }, 'news.38zero.com.br')
      expect(result).toEqual({
        status: 400,
        body: {
          ok: false,
          error: 'from-outside-sender-domain',
          from: '38-0 <naoresponda@38zero.com.br>',
          senderDomain: 'news.38zero.com.br',
          hint: 'Leave `from` out of the payload: the engine sends from the sender domain.',
        },
      })
      expect(calls).toEqual([])
      expect(emails).toEqual([])
    }
    // The other way round too: once the function sends from the root domain again.
    const back = await send({ from: '38-0 <naoresponda@news.38zero.com.br>' })
    expect(back.result.status).toBe(400)
    expect(back.calls).toEqual([])
    // A `from` on the sender domain is sent as written.
    const kept = await send({ from: '38-0 <noreply@news.38zero.com.br>', language: 'pt' }, 'news.38zero.com.br')
    expect(kept.emails.map((email) => email.from)).toEqual(['38-0 <noreply@news.38zero.com.br>'])
  })

  it('reports the sender, the reply address and the language in the dry run', async () => {
    const { store, calls } = oneRecipientStore()
    const result = await executeEmailBroadcast({
      store,
      payload: parseEmailBroadcastPayload(input({ from: undefined, language: 'es' })),
      senderDomain: 'news.38zero.com.br',
    })
    expect(result.body).toMatchObject({
      ok: true,
      mode: 'dry-run',
      from: '38-0 <noreply@news.38zero.com.br>',
      replyTo: 'pedro@38zero.com.br',
      language: 'es',
      wouldSend: 1,
    })
    expect(calls).toEqual(['campaignState', 'audiencePage'])
  })

  it('reads the sender domain of the function from the secret', () => {
    const fn = read('supabase/functions/email-broadcast/index.ts')
    expect(fn).toContain('senderDomain: emailMarketingDomain(Deno.env.get(EMAIL_MARKETING_DOMAIN_ENV)),')
  })

  it('keeps the language in the campaign identity and the sender of a payload without `from` out of it', async () => {
    const payload = parseEmailBroadcastPayload(input({ from: undefined, language: 'pt' }))
    const hash = await emailBroadcastPayloadHash(payload)
    expect(await emailBroadcastPayloadHash({ ...payload, language: 'en' })).not.toBe(hash)
    expect(await emailBroadcastPayloadHash({ ...payload, language: undefined })).not.toBe(hash)
    expect(await emailBroadcastPayloadHash({ ...payload, from: '38-0 <naoresponda@38zero.com.br>' })).not.toBe(hash)
    // The domain the function sends from is not in the payload: moving it changes no campaign.
    expect(await emailBroadcastPayloadHash(parseEmailBroadcastPayload(input({ from: undefined, language: 'pt' })))).toBe(hash)
  })

  it('leaves the hash of every campaign registered before the two fields as it was', async () => {
    // The identity a campaign was registered with in email_broadcast_campaigns, before `from`
    // became optional and `language` existed. A different hash answers 409 on a replay.
    const legacyHash = (payload: ReturnType<typeof parseEmailBroadcastPayload>) => createHash('sha256').update(JSON.stringify({
      campaign: payload.campaign,
      from: payload.from,
      subject: payload.subject,
      previewText: payload.previewText ?? null,
      blocks: payload.blocks,
      cta: payload.cta,
      audience: payload.audience,
      ...(payload.template ? { template: payload.template } : {}),
    })).digest('hex')
    const payloads = [
      parseEmailBroadcastPayload(input()),
      parseEmailBroadcastPayload(input({ previewText: 'Preview', audience: 'members' })),
      ...['desculpas-pix-2026-11', 'novidades-2026-09'].map((campaign) =>
        addUtmToBroadcastPayload(parseEmailBroadcastPayload(JSON.parse(read(`campaigns/${campaign}/payload.json`)))).payload),
    ]
    for (const payload of payloads) {
      expect(payload.from, payload.campaign).toBe('38-0 <naoresponda@38zero.com.br>')
      expect(await emailBroadcastPayloadHash(payload), payload.campaign).toBe(legacyHash(payload))
    }
  })

  describe('the store', () => {
    function fakeAdmin() {
      const rpcCalls: { name: string; args: Record<string, unknown> }[] = []
      const admin = {
        rpc: (name: string, args: Record<string, unknown>) => {
          rpcCalls.push({ name, args })
          return Promise.resolve({ data: [{ user_id: 'user-a', email: 'a@fixture.38zero.com.br', created_at: '2026-01-01' }], error: null })
        },
        from: () => { throw new Error('no table read expected') },
      } as unknown as EmailBroadcastAdminClient
      return { admin, rpcCalls }
    }

    it('names the language argument only when the payload has a language', async () => {
      const { admin, rpcCalls } = fakeAdmin()
      const store = createEmailBroadcastStore(admin)
      expect(await store.audiencePage('benefits-viewers:black-friday-2026-es', 2, 500, 'es')).toEqual({
        users: [{ id: 'user-a', email: 'a@fixture.38zero.com.br', createdAt: '2026-01-01' }],
        hasMore: false,
      })
      await store.audiencePage('active-30d', 1, 500)
      expect(rpcCalls).toEqual([
        {
          name: 'email_broadcast_audience_page',
          args: { p_audience: 'benefits-viewers:black-friday-2026-es', p_page: 2, p_page_size: 500, p_language: 'es' },
        },
        // The call every campaign made before: it also works on a database without migration 0201.
        { name: 'email_broadcast_audience_page', args: { p_audience: 'active-30d', p_page: 1, p_page_size: 500 } },
      ])
      // The argument names are the parameter names of the SQL function, in its order.
      const sql = read('supabase/migrations/0201_email_broadcast_language_audiences.sql')
      const start = sql.indexOf('create or replace function public.email_broadcast_audience_page(')
      const signature = sql.slice(start, sql.indexOf(')\nreturns table', start))
      expect([...signature.matchAll(/^\s+(p_[a-z_]+) /gm)].map((match) => match[1])).toEqual(Object.keys(rpcCalls[0].args))
    })
  })

  it('accepts the audience of a reminder by the id of the campaign it follows', () => {
    expect(parseEmailBroadcastPayload(input({ audience: 'benefits-viewers:black-friday-2026-pt' })).audience)
      .toBe('benefits-viewers:black-friday-2026-pt')
    expect(parseEmailBroadcastPayload(input({ audience: `benefits-viewers:${'a'.repeat(120)}` })).audience)
      .toHaveLength('benefits-viewers:'.length + 120)
    for (const audience of [
      'benefits-viewers:',
      'benefits-viewers:Black-Friday',
      'benefits-viewers:black friday',
      "benefits-viewers:x' or true --",
      'benefits-viewers:-black',
      `benefits-viewers:${'a'.repeat(121)}`,
      'benefits-viewer:black-friday-2026-pt',
      'benefits-viewers',
    ]) {
      expect(() => parseEmailBroadcastPayload(input({ audience })), audience).toThrow('invalid-audience')
    }
    // Every id the engine accepts as a campaign is an id the audience accepts, and the reverse.
    for (const campaign of ['a', 'black-friday-2026-pt', 'v1.2_x', 'a'.repeat(120)]) {
      expect(parseEmailBroadcastPayload(input({ campaign })).campaign).toBe(campaign)
      expect(parseEmailBroadcastPayload(input({ audience: `benefits-viewers:${campaign}` })).audience)
        .toBe(`benefits-viewers:${campaign}`)
    }
  })
})

describe('email broadcast funnel: token per recipient, send id and provider ids', () => {
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
  const SECRET = 'broadcast-secret'

  function funnelStore(options: { claim?: (recipients: Recipient[]) => Recipient[] } = {}) {
    const claims: Recipient[][] = []
    const sent: { recipients: Recipient[]; campaign: string; sentAt: string; providerMessageIds?: (string | null)[] }[] = []
    const failed: Recipient[][] = []
    const store: EmailBroadcastStore = {
      campaignState: async () => 'registered',
      audiencePage: async () => ({
        users: [
          { id: 'user-a', email: 'a@fixture.38zero.com.br', createdAt: '2026-01-01' },
          { id: 'user-b', email: 'b@fixture.38zero.com.br', createdAt: '2026-01-02' },
        ],
        hasMore: false,
      }),
      recipientState: async () => ({ suppressedUsers: new Set(), recordedUsers: new Set() }),
      claimRecipients: async (recipients) => {
        claims.push(recipients)
        return options.claim ? options.claim(recipients) : recipients
      },
      markRecipientsSent: async (recipients, campaign, sentAt, providerMessageIds) => {
        sent.push({ recipients, campaign, sentAt, providerMessageIds })
      },
      markRecipientsFailed: async (recipients) => { failed.push(recipients) },
    }
    return { store, claims, sent, failed }
  }

  function funnelRuntime(response: unknown = { data: [{ id: 'resend-a' }, { id: 'resend-b' }] }, status = 200) {
    const fetch = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(
      async () => new Response(JSON.stringify(response), { status }),
    )
    const runtime: EmailBroadcastRuntime = {
      apiKey: 'test-key',
      unsubscribeSecret: SECRET,
      supabaseUrl: 'https://example.supabase.co',
      now: () => 0,
      sleep: async () => {},
      fetch,
      signUnsubscribeToken: signEmailUnsubscribeToken,
    }
    return { runtime, fetch }
  }

  type SentEmail = { to: string[]; html: string; text: string; tags: { name: string; value: string }[] }
  const batchOf = (fetch: ReturnType<typeof funnelRuntime>['fetch']) =>
    JSON.parse(String(fetch.mock.calls[0][1].body)) as SentEmail[]
  const hrefsOf = (html: string) => [...html.matchAll(/href="([^"]*)"/g)].map((match) => match[1].replaceAll('&amp;', '&'))

  // What the email-broadcast function runs: parse, then UTM, then the engine.
  const taggedPayload = (overrides: Record<string, unknown> = {}) =>
    addUtmToBroadcastPayload(parseEmailBroadcastPayload(input({ dryRun: false, ...overrides }))).payload

  it('derives the id and the token of a send from the secret, the campaign and the account', async () => {
    const token = await deriveEmailSendUuid(SECRET, 'attribution-token', 'test-campaign-v1', 'user-a')
    expect(token).toMatch(UUID)
    expect(await deriveEmailSendUuid(SECRET, 'attribution-token', 'test-campaign-v1', 'user-a')).toBe(token)
    const others = await Promise.all([
      deriveEmailSendUuid(SECRET, 'send-id', 'test-campaign-v1', 'user-a'),
      deriveEmailSendUuid(SECRET, 'attribution-token', 'test-campaign-v2', 'user-a'),
      deriveEmailSendUuid(SECRET, 'attribution-token', 'test-campaign-v1', 'user-b'),
      deriveEmailSendUuid('another-secret', 'attribution-token', 'test-campaign-v1', 'user-a'),
      // The parts are separated: campaign "…v1u" + user "ser-a" is not campaign "…v1" + user "user-a".
      deriveEmailSendUuid(SECRET, 'attribution-token', 'test-campaign-v1u', 'ser-a'),
    ])
    expect(new Set([token, ...others]).size).toBe(6)
    for (const other of others) expect(other).toMatch(UUID)
    await expect(deriveEmailSendUuid('', 'send-id', 'c', 'u')).rejects.toThrow('missing-email-token-secret')
  })

  it('puts the token of each recipient on the links that open the app', async () => {
    const { store, claims } = funnelStore()
    const { runtime, fetch } = funnelRuntime()
    const payload = taggedPayload({
      blocks: [
        { type: 'paragraph', parts: [
          { text: 'Planos', href: 'https://38zero.com.br/benefits' },
          { text: ' ou ' },
          { text: 'na loja', href: 'https://apps.apple.com/br/app/38-0/id6747000000' },
        ] },
        { type: 'cta' },
      ],
    })
    const hashBefore = await emailBroadcastPayloadHash(payload)
    const result = await executeEmailBroadcast({ store, payload, runtime })
    expect(result.body).toMatchObject({ ok: true, sent: 2 })

    const batch = batchOf(fetch)
    const tokens: string[] = []
    for (const [index, userId] of ['user-a', 'user-b'].entries()) {
      const expected = await deriveEmailSendUuid(SECRET, 'attribution-token', 'test-campaign-v1', userId)
      tokens.push(expected)
      const [benefits, store_, cta, unsubscribe] = hrefsOf(batch[index].html)
      for (const href of [benefits, cta]) {
        const url = new URL(href)
        expect(url.searchParams.get('email_ref'), href).toBe(expected)
        expect(url.searchParams.get('utm_medium'), href).toBe('broadcast')
        expect(url.searchParams.get('utm_campaign'), href).toBe('test-campaign-v1')
      }
      expect(store_).toBe('https://apps.apple.com/br/app/38-0/id6747000000')
      expect(unsubscribe).not.toContain('email_ref')
      // The plain-text part carries the same link.
      expect(batch[index].text).toContain(`email_ref=${expected}`)
      expect(batch[index].html.match(/email_ref=/g)).toHaveLength(2)
      // The token of the links is the token of the row the claim wrote.
      expect(claims[0][index]).toMatchObject({ userId, attributionToken: expected })
    }
    expect(tokens[0]).not.toBe(tokens[1])
    expect(batch[0].html).not.toContain(tokens[1])
    // The token is per recipient: it never enters the identity of the campaign.
    expect(await emailBroadcastPayloadHash(payload)).toBe(hashBefore)
    expect(JSON.stringify(payload)).not.toContain('email_ref')
  })

  it('puts the token of each recipient on the app link of the text part of a template', async () => {
    const { store } = funnelStore()
    const { runtime, fetch } = funnelRuntime()
    const template = {
      html: '<a href="https://38zero.com.br/benefits?lang=en">Plans</a> <a href="{{unsubscribe_url}}">Leave</a>',
      text: 'Plans: https://38zero.com.br/benefits?lang=en&utm_source=email&utm_content=text\nAbout: https://38zero.com.br/sobre\nLeave: {{unsubscribe_url}}',
    }
    const payload = taggedPayload({ language: 'en', template })
    const hashBefore = await emailBroadcastPayloadHash(payload)
    expect((await executeEmailBroadcast({ store, payload, runtime })).body).toMatchObject({ ok: true, sent: 2 })

    const batch = batchOf(fetch)
    const texts: string[] = []
    for (const [index, userId] of ['user-a', 'user-b'].entries()) {
      const expected = await deriveEmailSendUuid(SECRET, 'attribution-token', 'test-campaign-v1', userId)
      const [plans, about, leave] = batch[index].text.split('\n')
      // The reader of the text part lands on the English page, inside the funnel of the campaign.
      expect(plans).toBe(`Plans: https://38zero.com.br/benefits?lang=en&utm_source=email&utm_content=text&email_ref=${expected}`)
      expect(about).toBe('About: https://38zero.com.br/sobre')
      expect(leave).toMatch(/^Leave: https:\/\/38zero\.com\.br\/descadastro\?/)
      expect(leave).not.toContain('email_ref')
      // One token per part: the HTML link and the text link of an email name the same send.
      expect(batch[index].text.match(/email_ref=/g)).toHaveLength(1)
      expect(new URL(hrefsOf(batch[index].html)[0]).searchParams.get('email_ref')).toBe(expected)
      texts.push(batch[index].text)
    }
    expect(texts[0]).not.toBe(texts[1])
    // The token never enters the identity of the campaign, and a second build gives the same body.
    expect(await emailBroadcastPayloadHash(payload)).toBe(hashBefore)
    expect(JSON.stringify(payload)).not.toContain('email_ref')
    const again = funnelRuntime()
    await executeEmailBroadcast({ store: funnelStore().store, payload, runtime: again.runtime })
    expect(batchOf(again.fetch).map((email) => email.text)).toEqual(texts)
  })

  it('tags each email with the id of its row and stores the provider id of each one, in order', async () => {
    const { store, claims, sent } = funnelStore()
    const { runtime, fetch } = funnelRuntime()
    await executeEmailBroadcast({ store, payload: taggedPayload(), runtime: { ...runtime, now: () => 1_795_000_000_000 } })

    const batch = batchOf(fetch)
    expect(claims).toHaveLength(1)
    for (const [index, userId] of ['user-a', 'user-b'].entries()) {
      const sendId = await deriveEmailSendUuid(SECRET, 'send-id', 'test-campaign-v1', userId)
      expect(claims[0][index].sendId).toBe(sendId)
      expect(batch[index].tags).toEqual([{ name: 'send_id', value: sendId }])
      // A provider tag value takes only ASCII letters, digits, underscores and dashes.
      expect(batch[index].tags[0].value).toMatch(/^[A-Za-z0-9_-]+$/)
    }
    expect(claims[0][0].sendId).not.toBe(claims[0][0].attributionToken)
    expect(sent).toEqual([{
      recipients: claims[0],
      campaign: 'test-campaign-v1',
      sentAt: new Date(1_795_000_000_000).toISOString(),
      providerMessageIds: ['resend-a', 'resend-b'],
    }])
  })

  it('keeps the provider ids parallel to the recipients it really claimed', async () => {
    // Another runner already claimed user-a: one email goes out and one id comes back.
    const { store, sent } = funnelStore({ claim: (recipients) => recipients.filter((recipient) => recipient.userId === 'user-b') })
    const { runtime, fetch } = funnelRuntime({ data: [{ id: 'resend-b' }] })
    const result = await executeEmailBroadcast({ store, payload: taggedPayload(), runtime })
    expect(result.body).toMatchObject({ ok: true, sent: 1, claimedElsewhere: 1 })
    expect(batchOf(fetch).map((email) => email.to)).toEqual([['b@fixture.38zero.com.br']])
    expect(sent[0].recipients.map((recipient) => recipient.userId)).toEqual(['user-b'])
    expect(sent[0].providerMessageIds).toEqual(['resend-b'])
  })

  it('completes the sends without provider ids when the answer has another shape', async () => {
    expect(resendBatchMessageIds({ data: [{ id: 'a' }, { id: ' b ' }] }, 2)).toEqual(['a', 'b'])
    for (const data of [null, 'ok', {}, { data: null }, { data: [{ id: 'a' }] }, { data: [{ id: 'a' }, { id: 'b' }, { id: 'c' }] }, [{ id: 'a' }, { id: 'b' }]]) {
      expect(resendBatchMessageIds(data, 2), JSON.stringify(data)).toEqual([null, null])
    }
    expect(resendBatchMessageIds({ data: [{ id: 7 }, {}] }, 2)).toEqual([null, null])
    expect(resendBatchMessageIds({ data: [{ id: 'a' }, { id: '' }] }, 2)).toEqual(['a', null])

    const { store, sent, failed } = funnelStore()
    const { runtime } = funnelRuntime({ data: [{ id: 'only-one' }] })
    const result = await executeEmailBroadcast({ store, payload: taggedPayload(), runtime })
    // The emails are out: the sends complete, they are not marked failed.
    expect(result.body).toMatchObject({ ok: true, sent: 2, failed: 0 })
    expect(sent[0].providerMessageIds).toEqual([null, null])
    expect(failed).toEqual([])
  })

  describe('the store', () => {
    function fakeAdmin(rpcAnswer: { data: unknown; error: { code?: string; message?: string } | null }) {
      const rpcCalls: { name: string; args: Record<string, unknown> }[] = []
      const updates: { table: string; values: Record<string, unknown>; filters: [string, string, unknown][] }[] = []
      const upserts: { table: string; values: Record<string, unknown>[]; options: unknown }[] = []
      const admin: EmailBroadcastAdminClient = {
        rpc: (name, args) => {
          rpcCalls.push({ name, args })
          return Promise.resolve(rpcAnswer)
        },
        from: (table) => {
          const filters: [string, string, unknown][] = []
          const builder = {
            select: () => builder,
            eq: (column: string, value: unknown) => { filters.push(['eq', column, value]); return builder },
            in: (column: string, values: string[]) => { filters.push(['in', column, values]); return builder },
            order: () => builder,
            upsert: (values: Record<string, unknown>[], options: unknown) => {
              upserts.push({ table, values, options })
              return builder
            },
            update: (values: Record<string, unknown>) => { updates.push({ table, values, filters }); return builder },
            then: (resolve: (value: { data: unknown; error: null }) => unknown) =>
              Promise.resolve({ data: upserts.at(-1)?.values.map((row) => ({ user_id: row.user_id })) ?? [], error: null }).then(resolve),
          }
          return builder as unknown as ReturnType<EmailBroadcastAdminClient['from']>
        },
      }
      return { admin, rpcCalls, updates, upserts }
    }
    const recipients: Recipient[] = [
      { userId: 'user-a', email: 'a@fixture.38zero.com.br', sendId: 'send-a', attributionToken: 'token-a' },
      { userId: 'user-b', email: 'b@fixture.38zero.com.br', sendId: 'send-b', attributionToken: 'token-b' },
    ]

    it('claims the rows with their id, token and funnel version in one write', async () => {
      const { admin, upserts } = fakeAdmin({ data: 2, error: null })
      const claimed = await createEmailBroadcastStore(admin).claimRecipients(recipients, 'c-v1', '2026-11-18T12:00:00.000Z')
      expect(claimed).toEqual(recipients)
      expect(upserts).toHaveLength(1)
      expect(upserts[0].options).toEqual({ onConflict: 'user_id,campaign', ignoreDuplicates: true })
      expect(upserts[0].values.map((row) => [row.id, row.attribution_token, row.funnel_version, row.status]))
        .toEqual([['send-a', 'token-a', 'v2', 'pending'], ['send-b', 'token-b', 'v2', 'pending']])
    })

    it('completes a batch with one call that carries the provider id of each recipient', async () => {
      const { admin, rpcCalls, updates } = fakeAdmin({ data: 2, error: null })
      await createEmailBroadcastStore(admin).markRecipientsSent(recipients, 'c-v1', '2026-11-18T12:00:01.000Z', ['resend-a', null])
      expect(rpcCalls).toEqual([{
        name: 'complete_email_broadcast_batch',
        args: {
          p_campaign: 'c-v1',
          p_user_ids: ['user-a', 'user-b'],
          p_provider_message_ids: ['resend-a', null],
          p_sent_at: '2026-11-18T12:00:01.000Z',
        },
      }])
      expect(updates).toEqual([])
      // The argument names are the parameter names of the SQL function, in its order.
      const sql = read('supabase/migrations/0195_email_provider_events.sql')
      const start = sql.indexOf('create or replace function public.complete_email_broadcast_batch(')
      const signature = sql.slice(start, sql.indexOf(')\nreturns integer', start))
      expect([...signature.matchAll(/^\s+(p_[a-z_]+) /gm)].map((match) => match[1])).toEqual(Object.keys(rpcCalls[0].args))
      // Without the ids the arrays stay parallel.
      await createEmailBroadcastStore(admin).markRecipientsSent(recipients, 'c-v1', '2026-11-18T12:00:01.000Z')
      expect(rpcCalls[1].args.p_provider_message_ids).toEqual([null, null])
    })

    it('still completes the sends when the function is not in the database yet', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      try {
        for (const code of ['PGRST202', '42883']) {
          const { admin, updates } = fakeAdmin({ data: null, error: { code, message: 'function not found' } })
          await createEmailBroadcastStore(admin).markRecipientsSent(recipients, 'c-v1', '2026-11-18T12:00:01.000Z', ['resend-a', 'resend-b'])
          expect(updates, code).toEqual([{
            table: 'email_sends',
            values: { status: 'sent', sent_at: '2026-11-18T12:00:01.000Z', claimed_at: null, last_error: null },
            filters: [['eq', 'campaign', 'c-v1'], ['in', 'user_id', ['user-a', 'user-b']], ['eq', 'status', 'pending']],
          }])
        }
        expect(warn).toHaveBeenCalledTimes(2)
        // Any other failure is reported: the rows stay pending and are never mailed twice.
        const { admin, updates } = fakeAdmin({ data: null, error: { code: '57014', message: 'statement timeout' } })
        await expect(createEmailBroadcastStore(admin).markRecipientsSent(recipients, 'c-v1', 'now', ['a', 'b']))
          .rejects.toThrow('email_sends-complete:statement timeout')
        expect(updates).toEqual([])
      } finally {
        warn.mockRestore()
      }
    })
  })

  it('answers the dry run with the number of links that will carry the token', () => {
    const fn = read('supabase/functions/email-broadcast/index.ts')
    expect(fn).toContain('const emailRefLinks = addEmailRefToBroadcastPayload(payload, DRY_RUN_EMAIL_REF).rewrittenLinks.length')
    expect(fn).toContain('return json({ ...result.body, sampleLinks, emailRefLinks }, result.status)')
  })

  // Skipped in the public repository: it reads a private setup or store-review document.
  it.skip('keeps one rule for the click tracking of the provider: off, in the setup and in the runbook', () => {
    // The funnel is measured by the UTM params and the token. The setup holds the rule and the
    // runbook checks it before a send; they once said the opposite of each other.
    const setup = read('SETUP_MONETIZACAO.md')
    const runbook = read('supabase/functions/email-broadcast/AGENT_RUNBOOK.md')
    expect(setup).toContain('- **Click tracking do Resend:** fica **desligado** em todo domínio de envio')
    expect(runbook).toContain('| Click tracking is off for the sender domain |')
    expect(runbook).toContain('(`SETUP_MONETIZACAO.md`, "Regras de entrega")')
    expect(setup).toContain('"Click tracking" e "Open tracking" desligados (regra em "Regras de entrega", acima).')
    // The check the runbook had before asked for the opposite.
    expect(runbook).not.toMatch(/click tracking is on/i)
    expect(runbook.split('\n').filter((line) => /click tracking/i.test(line))).toHaveLength(1)
    expect(read('campaigns/black-friday-2026/README.md')).toContain('"Verified" in Resend with "Click tracking" off')
  })

  it('reports broadcasts in the funnel report with the delivery numbers', () => {
    const sql = read('supabase/migrations/0195_email_provider_events.sql')
    const start = sql.indexOf('create function public.email_funnel_report(')
    const report = sql.slice(start, sql.indexOf('revoke all on function public.email_funnel_report', start))
    expect(report).toContain('returns table(campaign text, variant text, kind text, accepted bigint, failed bigint, pending bigint,')
    expect(report).toContain('delivered bigint, bounced bigint, complained bigint,')
    expect(report).toContain("then 'broadcast' else 'automation' end")
    expect(report).toContain("where s.funnel_version = 'v2'")
    expect(sql.indexOf('drop function if exists public.email_funnel_report(timestamptz, timestamptz);')).toBeLessThan(start)
    expect(sql).toContain('grant execute on function public.email_funnel_report(timestamptz, timestamptz) to service_role;')
  })
})

/**
 * A page of accounts, one per address, in the order given. The store keeps its rows like
 * email_sends: a claim is a row, whatever happens, and only a pending row changes status.
 */
function broadcastPage(options: { emails: string[]; recorded?: string[]; suppressed?: string[] }) {
  const users = options.emails.map((email, index) => ({
    id: `user-${String(index).padStart(3, '0')}`,
    email,
    createdAt: new Date(Date.UTC(2026, 0, 1) + index * 1_000).toISOString(),
  }))
  const rows = new Map<string, { status: string; sendId?: string; providerId?: string | null; lastError?: string }>()
  for (const userId of options.recorded ?? []) rows.set(userId, { status: 'failed' })
  const claims: string[][] = []
  const store: EmailBroadcastStore = {
    campaignState: async () => 'matched',
    audiencePage: async () => ({ users, hasMore: false }),
    recipientState: async () => ({
      suppressedUsers: new Set(options.suppressed ?? []),
      recordedUsers: new Set(rows.keys()),
    }),
    claimRecipients: async (recipients) => {
      const fresh = recipients.filter((recipient) => !rows.has(recipient.userId))
      for (const recipient of fresh) rows.set(recipient.userId, { status: 'pending', sendId: recipient.sendId })
      claims.push(fresh.map((recipient) => recipient.userId))
      return fresh
    },
    markRecipientsSent: async (recipients, _campaign, _sentAt, providerIds) => {
      recipients.forEach((recipient, index) => {
        const row = rows.get(recipient.userId)
        if (row?.status === 'pending') rows.set(recipient.userId, { ...row, status: 'sent', providerId: providerIds?.[index] ?? null })
      })
    },
    markRecipientsFailed: async (recipients, _campaign, error) => {
      for (const recipient of recipients) {
        const row = rows.get(recipient.userId)
        if (row?.status === 'pending') rows.set(recipient.userId, { ...row, status: 'failed', lastError: error })
      }
    },
  }
  return { users, rows, claims, store }
}

interface ProviderRequest {
  status: number
  idempotencyKey: string
  emails: { to: string[]; tag: string; body: string }[]
}

/**
 * The provider: a batch with any address it refuses answers 422 and sends nothing. `respond`
 * answers a request in its place (and then nothing of that request is delivered).
 */
function strictProvider(options: {
  refuses?: (to: string) => boolean
  refusal?: (to: string) => string
  respond?: (request: { index: number; to: string[] }) => Response | undefined
  now?: (requests: number) => number
} = {}) {
  const refuses = options.refuses ?? isReservedEmailAddress
  let nextId = 0
  const requests: ProviderRequest[] = []
  /** The provider id of each address it accepted, once per accepted email. */
  const delivered: { to: string; id: string }[] = []
  const fetch = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async (_url, init) => {
    const batch = JSON.parse(String(init.body)) as { to: string[]; tags: { value: string }[] }[]
    const request: ProviderRequest = {
      status: 200,
      idempotencyKey: new Headers(init.headers).get('Idempotency-Key') ?? '',
      emails: batch.map((email) => ({ to: email.to, tag: email.tags[0]?.value ?? '', body: JSON.stringify(email) })),
    }
    requests.push(request)
    const answer = options.respond?.({ index: requests.length - 1, to: batch.flatMap((email) => email.to) })
    if (answer) {
      request.status = answer.status
      return answer
    }
    const refused = batch.flatMap((email) => email.to).find(refuses)
    if (refused) {
      request.status = 422
      return new Response(JSON.stringify({
        statusCode: 422,
        name: 'validation_error',
        message: options.refusal?.(refused) ?? 'Invalid `to` field.',
      }), { status: 422 })
    }
    const ids = batch.map((email) => {
      const id = `resend-${nextId++}`
      delivered.push({ to: email.to[0], id })
      return { id }
    })
    return new Response(JSON.stringify({ data: ids }), { status: 200 })
  })
  const runtime: EmailBroadcastRuntime = {
    apiKey: 'test-key',
    unsubscribeSecret: 'broadcast-secret',
    supabaseUrl: 'https://example.supabase.co',
    now: () => options.now?.(requests.length) ?? 0,
    sleep: async () => {},
    fetch,
    signUnsubscribeToken: signEmailUnsubscribeToken,
  }
  return { runtime, fetch, requests, delivered }
}

describe('email broadcast: a reserved or provider test address never takes its batch down (Black Friday PT, 26/11/2026)', () => {
  const RESERVED = 'conta-de-teste@example.com'

  it('names the reserved domains and the provider test addresses, and nothing else', () => {
    for (const email of [
      'a@example.com', 'a@EXAMPLE.COM', 'a@example.com.', 'a@mail.example.org', 'a@example.net',
      'a@foo.test', 'a@test', 'a@foo.example', 'a@foo.invalid', 'a@localhost', 'a@host.localhost',
      'a@printer.local', 'a@foo.onion', 'a@foo.alt', 'a@router.home.arpa',
    ]) {
      expect(reservedEmailAddressReason(email), email).toBe('reserved-domain')
    }
    for (const email of ['delivered@resend.dev', 'bounced+x@resend.dev', 'a@sub.resend.dev']) {
      expect(reservedEmailAddressReason(email), email).toBe('provider-test-address')
    }
    // Real mailboxes stay in, typos of real domains included: the webhook suppresses a bounce.
    for (const email of [
      'a@gmail.com', 'a@hotmail.com.br', 'a@examples.com', 'a@example.com.br', 'a@myexample.com',
      'a@testmail.com', 'a@test.com', 'a@latest', 'a@resend.com', 'a@notresend.dev', 'a@local.com',
      'a@gmail.con', 'a@fixture.38zero.com.br', 'example.com@gmail.com',
    ]) {
      expect(isReservedEmailAddress(email), email).toBe(false)
    }
  })

  /** 150 accounts on one page (two provider batches of 100 + 50); the 8th of the first batch has a reserved domain. */
  const pageWithOneReserved = (options: { recorded?: string[]; suppressed?: string[] } = {}) =>
    broadcastPage({
      emails: Array.from({ length: 150 }, (_, index) => index === 7 ? RESERVED : `player-${index}@fixture.38zero.com.br`),
      ...options,
    })

  it('sends to every neighbour of a reserved address and never claims or sends to it', async () => {
    const { rows, claims, store } = pageWithOneReserved()
    const { runtime, fetch, requests } = strictProvider()
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const result = await executeEmailBroadcast({
      store,
      payload: parseEmailBroadcastPayload(input({ dryRun: false })),
      runtime,
    })
    log.mockRestore()

    expect(result.status).toBe(200)
    expect(result.body).toMatchObject({
      ok: true,
      emailableUsers: 150,
      reservedAddress: 1,
      sent: 149,
      failed: 0,
      pending: 0,
      pageDone: true,
      done: true,
      nextPage: null,
    })
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(requests.map((request) => request.emails.length)).toEqual([100, 49])
    expect(requests.flatMap((request) => request.emails).some((email) => email.to.includes(RESERVED))).toBe(false)
    // The reserved account has no row: it is not a failed send, and no claim names it.
    expect(rows.has('user-007')).toBe(false)
    expect(claims.flat()).not.toContain('user-007')
    expect([...rows.values()].every((row) => row.status === 'sent' && row.providerId)).toBe(true)
    expect(rows.size).toBe(149)
    // The answer carries a count, never the address.
    expect(JSON.stringify(result.body)).not.toContain(RESERVED)
    expect(JSON.stringify(result.body)).not.toContain('example.com')
  })

  it('shows the same plan in the dry run, with no write and no provider call', async () => {
    const { rows, claims, store } = pageWithOneReserved()
    const { runtime, fetch } = strictProvider()
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const dry = await executeEmailBroadcast({ store, payload: parseEmailBroadcastPayload(input()), runtime })
    log.mockRestore()
    expect(dry.body).toMatchObject({ ok: true, mode: 'dry-run', emailableUsers: 150, reservedAddress: 1, wouldSend: 149, writes: 0 })
    expect(JSON.stringify(dry.body)).not.toContain(RESERVED)
    expect(fetch).not.toHaveBeenCalled()
    expect(claims).toEqual([])
    expect(rows.size).toBe(0)
  })

  it('leaves a recorded row of a reserved address as it is: no reopening, no new claim', async () => {
    // The incident's 100 rows are `failed`: the reserved account is one of them, its 99 neighbours too.
    const recorded = Array.from({ length: 100 }, (_, index) => `user-${String(index).padStart(3, '0')}`)
    const { rows, claims, store } = pageWithOneReserved({ recorded })
    const { runtime, requests } = strictProvider()
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const result = await executeEmailBroadcast({ store, payload: parseEmailBroadcastPayload(input({ dryRun: false })), runtime })
    log.mockRestore()
    expect(result.body).toMatchObject({ ok: true, alreadySent: 100, reservedAddress: 1, sent: 50, failed: 0, done: true })
    expect(claims.flat()).toHaveLength(50)
    expect(claims.flat().some((userId) => recorded.includes(userId))).toBe(false)
    for (const userId of recorded) expect(rows.get(userId)?.status, userId).toBe('failed')
    expect(requests.flatMap((request) => request.emails).map((email) => email.to[0])).toEqual(
      Array.from({ length: 50 }, (_, index) => `player-${index + 100}@fixture.38zero.com.br`),
    )
  })

  it('keeps suppression, the campaign record and the replay rules around the new rule', async () => {
    const { rows, store } = pageWithOneReserved({ suppressed: ['user-007', 'user-010'] })
    const first = strictProvider()
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const sent = await executeEmailBroadcast({ store, payload: parseEmailBroadcastPayload(input({ dryRun: false })), runtime: first.runtime })
    // A replay of the same page: every claimed account is recorded, so nothing goes out again.
    const replay = strictProvider()
    const again = await executeEmailBroadcast({ store, payload: parseEmailBroadcastPayload(input({ dryRun: false })), runtime: replay.runtime })
    log.mockRestore()

    expect(sent.body).toMatchObject({ suppressed: 2, reservedAddress: 1, sent: 148 })
    expect(rows.has('user-010')).toBe(false)
    expect(again.body).toMatchObject({ ok: true, alreadySent: 148, reservedAddress: 1, sent: 0, done: true })
    expect(replay.fetch).not.toHaveBeenCalled()
    // The id of each send and the idempotency key of each batch come from the accounts it claims.
    const tags = first.requests.flatMap((request) => request.emails).map((email) => email.tag)
    expect(new Set(tags).size).toBe(148)
    expect(new Set(first.requests.map((request) => request.idempotencyKey)).size).toBe(first.requests.length)
  })

  // Skipped in the public repository: it reads a private setup or store-review document.
  it.skip('reports the count to the human in the runbook, the README and the send script', () => {
    const runbook = read('supabase/functions/email-broadcast/AGENT_RUNBOOK.md')
    expect(runbook).toContain('`reservedAddress`')
    expect(read('supabase/functions/email-broadcast/README.md')).toContain('`reservedAddress`')
    expect(read('scripts/send-email-broadcast.mjs')).toContain('result.reservedAddress')
  })
})

describe('email broadcast: an address the provider refuses fails alone, not its batch (card t_5fcd8c47)', () => {
  // Not reserved, so the plan keeps it: only the provider knows it refuses it.
  const INVALID = 'conta..invalida@fixture.38zero.com.br'
  const CAMPAIGN = 'test-campaign-v1'
  const valid = (index: number) => `player-${index}@fixture.38zero.com.br`
  const userId = (index: number) => `user-${String(index).padStart(3, '0')}`
  /** `count` accounts on one page; the ones at `invalidAt` have an address the provider refuses. */
  const pageWithInvalid = (count: number, invalidAt: number[], options: { recorded?: string[] } = {}) =>
    broadcastPage({
      emails: Array.from({ length: count }, (_, index) => invalidAt.includes(index) ? `${index}-${INVALID}` : valid(index)),
      ...options,
    })
  const refusing = (options: Parameters<typeof strictProvider>[0] = {}) =>
    strictProvider({ refuses: (to) => to.endsWith(INVALID), ...options })
  /** The idempotency key of a provider request: the campaign and the accounts in it, as before. */
  const keyOf = (userIds: string[]) =>
    `${CAMPAIGN}/${createHash('sha256').update(userIds.join(',')).digest('hex').slice(0, 32)}`
  const send = async (store: EmailBroadcastStore, runtime: EmailBroadcastRuntime, overrides: Record<string, unknown> = {}) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    try {
      const result = await executeEmailBroadcast({
        store,
        payload: parseEmailBroadcastPayload(input({ dryRun: false, ...overrides })),
        runtime,
      })
      return { result, logged: [...warn.mock.calls, ...log.mock.calls].map((call) => call.join(' ')) }
    } finally {
      warn.mockRestore()
      log.mockRestore()
    }
  }
  const sizes = (requests: { emails: unknown[] }[]) => requests.map((request) => request.emails.length)

  it('keeps the plan of an address only the provider refuses: it is not a reserved one', () => {
    expect(isReservedEmailAddress(`7-${INVALID}`)).toBe(false)
  })

  it('sends to the 149 neighbours of one refused address and fails that row alone', async () => {
    const { users, rows, claims, store } = pageWithInvalid(150, [7])
    // The provider quotes the address it refuses: the engine must not carry it anywhere.
    const { runtime, requests, delivered } = refusing({
      refusal: (to) => `Invalid \`to\` field. The address ${to} is not valid.`,
    })
    const { result, logged } = await send(store, runtime)

    expect(result.status).toBe(200)
    expect(result.body).toMatchObject({
      ok: true,
      emailableUsers: 150,
      reservedAddress: 0,
      sent: 149,
      failed: 1,
      invalidRecipient: 1,
      pending: 0,
      claimedElsewhere: 0,
      pageDone: true,
      done: true,
      nextPage: null,
    })

    // The whole batch first, as always; refused, it goes again in halves, the refused half in
    // halves again, down to the one address. Then the second batch of the page.
    expect(sizes(requests)).toEqual([100, 50, 50, 25, 25, 13, 12, 7, 6, 3, 3, 2, 1, 1, 1, 50])
    const refusedAddress = `7-${INVALID}`
    for (const request of requests) {
      const hasRefused = request.emails.some((email) => email.to.includes(refusedAddress))
      expect(request.status, `request of ${request.emails.length}`).toBe(hasRefused ? 422 : 200)
    }

    // One claim per planned batch, before any request: nobody is claimed twice.
    expect(claims.map((claim) => claim.length)).toEqual([100, 50])
    expect(new Set(claims.flat()).size).toBe(150)

    // The refused account: its own row, failed, with the provider message and no address.
    expect(rows.get(userId(7))).toMatchObject({
      status: 'failed',
      lastError: `${PROVIDER_REFUSED_RECIPIENT_ERROR}:Invalid \`to\` field. The address [address] is not valid.`,
    })
    // Every neighbour got one email, and its row has the provider id of that email.
    expect(delivered).toHaveLength(149)
    expect(new Set(delivered.map((email) => email.to)).size).toBe(149)
    expect(delivered.some((email) => email.to === refusedAddress)).toBe(false)
    const idByAddress = new Map(delivered.map((email) => [email.to, email.id]))
    for (const user of users) {
      if (user.id === userId(7)) continue
      expect(rows.get(user.id), user.id).toMatchObject({ status: 'sent', providerId: idByAddress.get(user.email) })
    }
    expect([...rows.values()].filter((row) => row.status === 'failed')).toHaveLength(1)

    // No address and no account id in the answer or in the log; the log says what happened.
    for (const text of [JSON.stringify(result.body), ...logged]) {
      expect(text).not.toContain(INVALID)
      expect(text).not.toContain(userId(7))
    }
    expect(logged.join('\n')).toContain(`${CAMPAIGN} page 1: the provider refused a batch of 100 (HTTP 422: `)
    expect(logged.join('\n')).toContain('sent again in 14 request(s): 99 sent, 1 refused alone')
  })

  it('keeps the send id of each row and the idempotency key rule, and sends each part byte for byte', async () => {
    const { users, rows, store } = pageWithInvalid(150, [7])
    const { runtime, requests } = refusing()
    await send(store, runtime)

    const idOf = new Map(users.map((user) => [user.email, user.id]))
    // Every request, the first one included, has the key of the accounts in it: a key per request.
    for (const request of requests) {
      expect(request.idempotencyKey).toBe(keyOf(request.emails.map((email) => idOf.get(email.to[0]) as string)))
    }
    expect(requests[0].idempotencyKey).toBe(keyOf(users.slice(0, 100).map((user) => user.id)))
    expect(new Set(requests.map((request) => request.idempotencyKey)).size).toBe(requests.length)

    // An email is the same bytes in every request that carries it, with the tag of its row.
    const bodyOf = new Map<string, string>()
    for (const email of requests.flatMap((request) => request.emails)) {
      const first = bodyOf.get(email.to[0])
      if (first === undefined) bodyOf.set(email.to[0], email.body)
      else expect(email.body).toBe(first)
      const account = idOf.get(email.to[0]) as string
      expect(email.tag).toBe(await deriveEmailSendUuid('broadcast-secret', 'send-id', CAMPAIGN, account))
      expect(rows.get(account)?.sendId).toBe(email.tag)
    }
    expect(bodyOf.size).toBe(150)
  })

  it('shows in the dry run the plan the send claims, and never opens a row again on a replay', async () => {
    const { rows, claims, store } = pageWithInvalid(150, [7])
    const provider = refusing()
    const dry = await executeEmailBroadcast({ store, payload: parseEmailBroadcastPayload(input()), runtime: provider.runtime })
    // The dry run cannot know what the provider will refuse: the account is in the plan.
    expect(dry.body).toMatchObject({ ok: true, mode: 'dry-run', wouldSend: 150, reservedAddress: 0, writes: 0 })
    expect(provider.fetch).not.toHaveBeenCalled()
    expect(claims).toEqual([])

    await send(store, provider.runtime)
    expect(claims.flat()).toHaveLength(150)
    const afterSend = JSON.stringify([...rows])

    const replay = refusing()
    const again = await send(store, replay.runtime)
    expect(again.result.body).toMatchObject({ ok: true, alreadySent: 150, sent: 0, failed: 0, invalidRecipient: 0, done: true })
    expect(replay.fetch).not.toHaveBeenCalled()
    expect(JSON.stringify([...rows])).toBe(afterSend)
    expect(rows.get(userId(7))?.status).toBe('failed')
  })

  it('leaves the rows that were failed before as they are while it isolates a new one', async () => {
    // The 100 `failed` of the incident, and a refused address among the 50 that were never tried.
    const recorded = Array.from({ length: 100 }, (_, index) => userId(index))
    const { users, rows, claims, store } = pageWithInvalid(150, [120], { recorded })
    const { runtime, requests } = refusing()
    const { result } = await send(store, runtime)

    expect(result.body).toMatchObject({ ok: true, alreadySent: 100, sent: 49, failed: 1, invalidRecipient: 1, done: true })
    expect(claims.flat()).toHaveLength(50)
    for (const id of recorded) {
      expect(claims.flat()).not.toContain(id)
      expect(rows.get(id), id).toEqual({ status: 'failed' })
    }
    const neverSentTo = new Set(users.slice(0, 100).map((user) => user.email))
    expect(requests.flatMap((request) => request.emails).some((email) => neverSentTo.has(email.to[0]))).toBe(false)
    expect(rows.get(userId(120))?.lastError).toBe(`${PROVIDER_REFUSED_RECIPIENT_ERROR}:Invalid \`to\` field.`)
  })

  it('isolates several refused addresses, in one batch and in the next', async () => {
    const { rows, store } = pageWithInvalid(150, [3, 60, 149])
    const { runtime, delivered } = refusing()
    const { result } = await send(store, runtime)

    expect(result.status).toBe(200)
    expect(result.body).toMatchObject({ ok: true, sent: 147, failed: 3, invalidRecipient: 3, pending: 0, done: true })
    expect(new Set(delivered.map((email) => email.to)).size).toBe(147)
    expect(delivered).toHaveLength(147)
    const failed = [...rows].filter(([, row]) => row.status === 'failed').map(([id]) => id)
    expect(failed).toEqual([userId(3), userId(60), userId(149)])
    expect([...rows.values()].filter((row) => row.status === 'sent' && row.providerId)).toHaveLength(147)
  })

  it('isolates a refused address in each quarter of a batch: the eighths still have an accepted part', async () => {
    const { rows, store } = pageWithInvalid(100, [5, 30, 60, 90])
    const { runtime, delivered } = refusing()
    const { result } = await send(store, runtime)
    expect(result.status).toBe(200)
    expect(result.body).toMatchObject({ ok: true, sent: 96, failed: 4, invalidRecipient: 4, done: true })
    expect(new Set(delivered.map((email) => email.to)).size).toBe(96)
    expect(delivered).toHaveLength(96)
    expect([...rows].filter(([, row]) => row.status === 'failed').map(([id]) => id)).toEqual([5, 30, 60, 90].map(userId))
  })

  it.each([0, 100])('defers an unclaimed batch with 2 s left after %i sends and resumes it once', async (sent) => {
    const total = sent + 100
    const { users, rows, claims, store } = pageWithInvalid(total, [])
    let now = 0
    const provider = strictProvider({ now: () => now })
    if (sent === 0) {
      // Time ran out during rendering, after the check at the start of the loop.
      provider.runtime.signUnsubscribeToken = (...args) => {
        now = MAX_SEND_RUNTIME_MS - 2_000
        return signEmailUnsubscribeToken(...args)
      }
    } else {
      // The previous batch was delivered but left too little time for another one.
      provider.runtime.sleep = async () => { now = MAX_SEND_RUNTIME_MS - 2_000 }
    }
    const { result } = await send(store, provider.runtime, { page: 4 })

    expect(claims).toHaveLength(sent ? 1 : 0)
    expect(rows.size).toBe(sent)
    expect([...rows.values()].every((row) => row.status === 'sent')).toBe(true)
    expect(sizes(provider.requests)).toEqual(sent ? [sent] : [])
    expect(result.status).toBe(200)
    expect(result.body).toMatchObject({
      ok: true, sent, failed: 0, invalidRecipient: 0, pending: 100, pageDone: false, done: false, nextPage: 4,
    })

    const resume = strictProvider()
    const again = await send(store, resume.runtime, { page: result.body.nextPage })
    expect(again.result.body).toMatchObject({ ok: true, alreadySent: sent, sent: 100, failed: 0, pending: 0, done: true })
    expect(claims.flat()).toEqual(users.map((user) => user.id))
    expect([...provider.delivered, ...resume.delivered].map(({ to }) => to)).toEqual(users.map((user) => user.email))
  })

  it('finishes a claimed batch past the page budget, then hands the page back', async () => {
    // The first answer comes after the 40 s the page has: the batch is claimed, so it is finished.
    const { rows, store } = pageWithInvalid(150, [7])
    const { runtime, requests } = refusing({ now: (count) => count >= 1 ? 45_000 : 0 })
    const { result } = await send(store, runtime)

    expect(result.status).toBe(200)
    expect(result.body).toMatchObject({
      ok: true, sent: 99, failed: 1, invalidRecipient: 1, pending: 50, pageDone: false, done: false, nextPage: 1,
    })
    expect(requests).toHaveLength(15)
    expect(rows.size).toBe(100)
    expect([...rows.values()].filter((row) => row.status === 'pending')).toHaveLength(0)
  })

  it('keeps the full request timeout when the durable claim is slow', async () => {
    const { store } = pageWithInvalid(1, [])
    let now = MAX_SEND_RUNTIME_MS - RESEND_REQUEST_TIMEOUT_MS
    const provider = strictProvider({ now: () => now })
    const timeout = vi.spyOn(globalThis, 'setTimeout')
    try {
      const { result } = await send({
        ...store,
        claimRecipients: (...args) => {
          now += RESEND_REQUEST_TIMEOUT_MS - 2_000
          return store.claimRecipients(...args)
        },
      }, { ...provider.runtime, now: vi.fn(() => now).mockReturnValueOnce(0) })
      expect(result.body).toMatchObject({ ok: true, sent: 1, done: true })
      expect(timeout).toHaveBeenCalledWith(expect.any(Function), RESEND_REQUEST_TIMEOUT_MS)
    } finally {
      timeout.mockRestore()
    }
  })

  it.each([0, 2_000])('does not start another isolation part with %i ms left after the rate-limit wait', async (remaining) => {
    const { rows, store } = pageWithInvalid(150, [7])
    let now = 0
    const { runtime, requests, delivered } = refusing({ now: () => now })
    // The batch, its halves and two quarters go out. The wait for the next part
    // leaves less than a full request window, even though there was time before it.
    runtime.sleep = async () => {
      if (requests.length === 5) now = RECIPIENT_ISOLATION_DEADLINE_MS - remaining
    }
    const { result } = await send(store, runtime)

    expect(result.status).toBe(503)
    expect(result.body).toMatchObject({
      ok: false, error: 'runtime-budget-exhausted-before-send', sent: 75, failed: 25, invalidRecipient: 0, pending: 50, nextPage: 1,
    })
    expect(sizes(requests)).toEqual([100, 50, 50, 25, 25])
    expect(delivered).toHaveLength(75)
    const failed = [...rows.values()].filter((row) => row.status === 'failed')
    expect(failed).toHaveLength(25)
    expect(new Set(failed.map((row) => row.lastError))).toEqual(new Set(['runtime-budget-exhausted-before-send']))
    expect([...rows.values()].filter((row) => row.status === 'pending')).toHaveLength(0)
  })

  it('never sends again a part with an uncertain answer, and fails the rest as not attempted', async () => {
    const { rows, store } = pageWithInvalid(150, [7])
    // Requests: the batch, its halves (0-49 refused, 50-99 sent), the quarter 0-24 (refused),
    // then the quarter 25-49, which the provider answers with a 500.
    const { runtime, requests, delivered } = refusing({
      respond: ({ index }) => index === 4
        ? new Response(JSON.stringify({ statusCode: 500, name: 'internal_server_error', message: 'Internal server error' }), { status: 500 })
        : undefined,
    })
    const { result, logged } = await send(store, runtime)

    expect(result.status).toBe(502)
    expect(result.body).toMatchObject({
      ok: false,
      error: 'resend-batch-failed',
      resendStatus: 500,
      resendError: 'Internal server error',
      sent: 50,
      failed: 50,
      invalidRecipient: 0,
      pending: 50,
      pageDone: false,
      nextPage: 1,
    })
    expect(sizes(requests)).toEqual([100, 50, 50, 25, 25])
    expect(delivered).toHaveLength(50)
    for (let index = 0; index < 100; index++) {
      const row = rows.get(userId(index))
      if (index >= 50) expect(row?.status, userId(index)).toBe('sent')
      else if (index >= 25) expect(row, userId(index)).toMatchObject({ status: 'failed', lastError: 'Internal server error' })
      else expect(row, userId(index)).toMatchObject({ status: 'failed', lastError: `${RECIPIENT_NOT_ATTEMPTED_ERROR}:Internal server error` })
    }
    expect(logged.join('\n')).toContain('stopped with resend-batch-failed')

    // The replay of the page sends the batch that was never claimed, and touches no row above.
    const before = JSON.stringify([...rows].slice(0, 100))
    const replay = refusing()
    const again = await send(store, replay.runtime)
    expect(again.result.body).toMatchObject({ ok: true, alreadySent: 100, sent: 50, failed: 0, done: true })
    expect(sizes(replay.requests)).toEqual([50])
    expect(JSON.stringify([...rows].slice(0, 100))).toBe(before)
  })

  it('keeps the claims when a part goes out and its rows cannot be completed', async () => {
    const { rows, store } = pageWithInvalid(100, [7])
    const { runtime, requests } = refusing()
    const { result } = await send({
      ...store,
      markRecipientsSent: async () => { throw new Error('email_sends-complete:down') },
    }, runtime)

    expect(result.status).toBe(500)
    expect(result.body).toMatchObject({ ok: false, error: 'email_sends-complete:down', sent: 0, nextPage: 1 })
    // The batch, the refused half, the half that went out: nothing after it.
    expect(sizes(requests)).toEqual([100, 50, 50])
    expect([...rows.values()].every((row) => row.status === 'pending')).toBe(true)
  })

  it('fails the whole batch, as before, when the provider accepts no part of it', async () => {
    // A refusal of the email itself (sender, subject, tags): every part is refused too.
    const { rows, claims, store } = pageWithInvalid(150, [])
    const { runtime, requests, delivered } = refusing({ refuses: () => true, refusal: () => 'Invalid `from` field.' })
    const { result } = await send(store, runtime)

    expect(result.status).toBe(502)
    expect(result.body).toMatchObject({
      ok: false,
      error: 'resend-batch-failed',
      resendStatus: 422,
      resendError: 'Invalid `from` field.',
      resendResponse: { statusCode: 422, name: 'validation_error', message: 'Invalid `from` field.' },
      sent: 0,
      failed: 100,
      invalidRecipient: 0,
      pending: 50,
      pageDone: false,
      done: false,
      nextPage: 1,
    })
    // The batch, its halves, quarters and eighths: no single recipient is ever tried.
    expect(sizes(requests)).toEqual([100, 50, 50, 25, 25, 25, 25, 13, 12, 13, 12, 13, 12, 13, 12])
    expect(requests).toHaveLength(1 + RECIPIENT_ISOLATION_PROBE_LIMIT)
    expect(delivered).toEqual([])
    expect(claims.map((claim) => claim.length)).toEqual([100])
    expect(rows.size).toBe(100)
    for (const row of rows.values()) expect(row).toMatchObject({ status: 'failed', lastError: 'Invalid `from` field.' })
  })

  it('fails a multi-recipient batch whole when every recipient is refused', async () => {
    const { rows, store } = pageWithInvalid(3, [0, 1, 2])
    const { runtime, requests } = refusing()
    const { result } = await send(store, runtime)
    expect(result.status).toBe(502)
    expect(result.body).toMatchObject({ error: 'resend-batch-failed', resendStatus: 422, sent: 0, failed: 3, invalidRecipient: 0 })
    expect(sizes(requests)).toEqual([3, 2, 1, 1, 1])
    for (const row of rows.values()) expect(row).toMatchObject({ status: 'failed', lastError: 'Invalid `to` field.' })
  })

  it('counts a refused one-address tail, without stopping the page or exposing the address', async () => {
    const { users, rows, store } = pageWithInvalid(101, [100])
    const { runtime, requests, delivered } = refusing({ refusal: (to) => `Invalid \`to\` field: ${to}` })
    const { result, logged } = await send(store, runtime)
    expect(result.status).toBe(200)
    expect(result.body).toMatchObject({ ok: true, sent: 100, failed: 1, invalidRecipient: 1, pending: 0, done: true })
    expect(sizes(requests)).toEqual([100, 1])
    expect(requests[1].idempotencyKey).toBe(keyOf([userId(100)]))
    expect(delivered.map(({ to }) => to)).toEqual(users.slice(0, 100).map((user) => user.email))
    expect([...rows].filter(([, row]) => row.status === 'failed')).toEqual([[userId(100), expect.objectContaining({
      lastError: `${PROVIDER_REFUSED_RECIPIENT_ERROR}:Invalid \`to\` field: [address]`,
    })]])
    for (const text of [JSON.stringify(result.body), ...logged]) {
      expect(text).not.toContain(INVALID)
      expect(text).not.toContain(userId(100))
    }
  })

  it('counts a refused singleton when the other recipient was claimed elsewhere and advances the page', async () => {
    const { rows, users, store } = pageWithInvalid(2, [1])
    const { runtime, requests } = refusing({ refusal: () => 'Invalid to field.' })
    const elsewhere = { status: 'sent', providerId: 'concurrent-send' }
    const { result } = await send({
      ...store,
      audiencePage: async () => ({ users, hasMore: true }),
      claimRecipients: (...args) => {
        rows.set(userId(0), elsewhere)
        return store.claimRecipients(...args)
      },
    }, runtime)
    expect(result.status).toBe(200)
    expect(result.body).toMatchObject({ ok: true, claimedElsewhere: 1, sent: 0, failed: 1, invalidRecipient: 1, pageDone: true, nextPage: 2 })
    expect(sizes(requests)).toEqual([1])
    expect(requests[0].idempotencyKey).toBe(keyOf([userId(1)]))
    expect(rows.get(userId(0))).toEqual(elsewhere)
    expect(rows.get(userId(1))).toMatchObject({ status: 'failed', lastError: `${PROVIDER_REFUSED_RECIPIENT_ERROR}:Invalid to field.` })
  })

  it('still stops on a singleton 422 that does not name the to field', async () => {
    const { rows, store } = pageWithInvalid(1, [0])
    const message = 'Unable to validate the `subject` field.'
    const { runtime, requests } = refusing({ refusal: () => message })
    const { result } = await send(store, runtime)
    expect(result.status).toBe(502)
    expect(result.body).toMatchObject({ ok: false, error: 'resend-batch-failed', resendStatus: 422, resendError: message, sent: 0, failed: 1, invalidRecipient: 0, pageDone: false, nextPage: 1 })
    expect(sizes(requests)).toEqual([1])
    expect(rows.get(userId(0))).toMatchObject({ status: 'failed', lastError: message })
  })

  it.each([2, 5])('stops on a non-to 422 from a split singleton (batch of %i)', async (count) => {
    const { users, rows, claims, store } = pageWithInvalid(count, count === 2 ? [0] : [0, 2])
    const message = 'Unable to validate the `subject` field.'
    const { runtime, requests, delivered } = refusing({
      respond: ({ to }) => to.length === 1 && to[0] === users[0].email
        ? Response.json({ statusCode: 422, name: 'validation_error', message }, { status: 422 })
        : undefined,
    })
    const { result } = await send(store, runtime)

    // In the larger batch, [3, 4] was accepted and [2] was refused for its `to`
    // before the subject error on [0]. In both cases [1] is still in the queue.
    const sent = count === 2 ? 0 : 2
    expect(result.status).toBe(502)
    expect(result.body).toMatchObject({
      ok: false, error: 'resend-batch-failed', resendStatus: 422, resendError: message,
      sent, failed: count - sent, invalidRecipient: count === 2 ? 0 : 1,
      pending: 0, pageDone: false, done: false, nextPage: 1,
    })
    const attempted = count === 2
      ? [[0, 1], [0]]
      : [[0, 1, 2, 3, 4], [0, 1, 2], [3, 4], [0, 1], [2], [0]]
    expect(requests.map((request) => request.idempotencyKey)).toEqual(attempted.map((part) => keyOf(part.map(userId))))
    expect(requests[0].status).toBe(422)
    expect(claims).toEqual([users.map((user) => user.id)])
    expect(rows.get(userId(0))).toMatchObject({ status: 'failed', lastError: message })
    expect(rows.get(userId(1))).toMatchObject({ status: 'failed', lastError: `${RECIPIENT_NOT_ATTEMPTED_ERROR}:${message}` })
    expect(delivered.map(({ to }) => to)).toEqual(count === 2 ? [] : users.slice(3).map((user) => user.email))
    if (count === 5) {
      expect(rows.get(userId(2))).toMatchObject({ status: 'failed', lastError: `${PROVIDER_REFUSED_RECIPIENT_ERROR}:Invalid \`to\` field.` })
      for (let index = 0; index < delivered.length; index++) {
        expect(rows.get(userId(index + 3))).toMatchObject({ status: 'sent', providerId: delivered[index].id })
      }
    }

    const beforeReplay = new Map(rows)
    const replay = refusing()
    const { result: replayed } = await send(store, replay.runtime)
    expect(replayed.body).toMatchObject({ ok: true, alreadySent: count, sent: 0, failed: 0, done: true })
    expect(replay.requests).toEqual([])
    expect(claims).toEqual([users.map((user) => user.id)])
    expect(rows).toEqual(beforeReplay)
  })

  it('isolates the refused one of a batch of two', async () => {
    const { rows, store } = pageWithInvalid(2, [0])
    const { runtime, requests } = refusing()
    const { result } = await send(store, runtime)
    expect(result.body).toMatchObject({ ok: true, sent: 1, failed: 1, invalidRecipient: 1, done: true })
    expect(sizes(requests)).toEqual([2, 1, 1])
    expect([...rows.values()].map((row) => row.status)).toEqual(['failed', 'sent'])
  })

  it('takes the addresses out of a provider message and leaves the rest', () => {
    expect(withoutEmailAddresses('Invalid `to` field. The email address needs to follow the `email@example.com` format.'))
      .toBe('Invalid `to` field. The email address needs to follow the `[address]` format.')
    expect(withoutEmailAddresses('to: "Fulano <fulano.de+tal@gmail.com>", (a@b.co); c@d.io'))
      .toBe('to: "Fulano <[address]>", ([address]); [address]')
    expect(withoutEmailAddresses('Too many requests. Limit: 10 per second @ team')).toBe('Too many requests. Limit: 10 per second @ team')
  })

  // Skipped in the public repository: it reads a private setup or store-review document.
  it.skip('reports the count to the human in the runbook, the README and the send script', () => {
    const runbook = read('supabase/functions/email-broadcast/AGENT_RUNBOOK.md')
    expect(runbook).toContain('`invalidRecipient`')
    expect(runbook).toContain(PROVIDER_REFUSED_RECIPIENT_ERROR)
    expect(runbook).toContain(RECIPIENT_NOT_ATTEMPTED_ERROR)
    expect(read('supabase/functions/email-broadcast/README.md')).toContain('`invalidRecipient`')
    expect(read('scripts/send-email-broadcast.mjs')).toContain('result.invalidRecipient')
  })
})
