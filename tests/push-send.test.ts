// push-send (supabase/functions/push-send, _shared/push.ts): the localized texts, the provider
// requests (APNs token auth, FCM HTTP v1), how each provider answer is classified (an invalid
// token is disabled, a passing failure retries, nothing else), the secrets read without leaking
// their values, and the report push_finish receives.
import { generateKeyPairSync, createVerify, verify as verifySignature } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  apnsBody,
  apnsProviderToken,
  brasiliaHour,
  claimedPushFromRow,
  classifyApns,
  classifyFcm,
  deliverClaimed,
  fcmAccessToken,
  fcmBody,
  isPushKind,
  pemFromSecret,
  PUSH_KINDS,
  pushConfigFromEnv,
  pushData,
  pushText,
  reachablePlatforms,
  storeSeconds,
  type ClaimedPush,
  type PushConfig,
  type TokenCache,
} from '../supabase/functions/_shared/push'

const ec = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 })
const EC_PEM = ec.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
const RSA_PEM = rsa.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
const IOS_TOKEN = 'A1'.repeat(32)
const ANDROID_TOKEN = 'fcm-token:' + 'x'.repeat(140)
// 2026-11-13 15:00 in Brasília (UTC-3).
const AFTERNOON = Date.UTC(2026, 10, 13, 18, 0, 0)

const serviceAccount = {
  type: 'service_account',
  project_id: 'zero38-test',
  client_email: 'push@zero38-test.iam.gserviceaccount.com',
  private_key: RSA_PEM,
  token_uri: 'https://oauth2.googleapis.com/token',
}

function config(): PushConfig {
  return pushConfigFromEnv((name) => ({
    APNS_KEY_ID: 'ABC123DEFG',
    APNS_TEAM_ID: 'TEAM123456',
    APNS_PRIVATE_KEY: EC_PEM,
    FCM_SERVICE_ACCOUNT: JSON.stringify(serviceAccount),
  } as Record<string, string>)[name])
}

function jwtParts(jwt: string) {
  const [header, claims, signature] = jwt.split('.')
  const decode = (part: string) => JSON.parse(Buffer.from(part, 'base64url').toString('utf8'))
  return { header: decode(header), claims: decode(claims), signed: `${header}.${claims}`, signature: Buffer.from(signature, 'base64url') }
}

function response(status: number, body: unknown = null): Response {
  return new Response(body === null ? '' : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

const push = (overrides: Partial<ClaimedPush> = {}): ClaimedPush => ({
  outboxId: 7,
  kind: 'friend_request',
  payload: { name: 'Ana' },
  devices: [{ id: 'dev-ios', platform: 'ios', token: IOS_TOKEN, locale: 'pt' }],
  ...overrides,
})

describe('push texts', () => {
  it('speaks the language of each device and names the friend and the league', () => {
    expect(pushText('friend_request', { name: 'Ana' }, 'pt')).toEqual({ title: 'Pedido de amizade', body: 'Ana quer ser seu amigo no 38-0.' })
    expect(pushText('friend_request', {}, 'en').body).toBe('You have a new friend request on 38-0.')
    expect(pushText('league_invite', { name: 'Rui', league: 'Liga da Firma' }, 'es'))
      .toEqual({ title: 'Invitación a liga', body: 'Rui te invitó a la liga Liga da Firma.' })
    expect(pushText('weekend_start', {}, 'pt').title).toBe('A Liga do Fim de Semana começou')
    expect(pushText('weekend_last_call', { endsAt: '2026-11-15T21:00:00-03:00' }, 'pt').body)
      .toBe('A Liga do Fim de Semana fecha hoje às 21h. Ainda dá tempo de subir no ranking.')
    expect(pushText('weekend_last_call', { endsAt: 'soon' }, 'en').body).toBe('The Weekend League closes today. There is still time to climb the ranking.')
    expect(pushText('daily_ready', {}, 'es').title).toBe('Tu duelo diario está listo')
    // An unknown locale falls back to Portuguese.
    expect(pushText('daily_ready', {}, 'fr' as never).title).toBe('Seu duelo diário está pronto')
  })

  it('keeps names on one short line', () => {
    const body = pushText('friend_request', { name: '  João\nda\u2028Silva Sauro\u0000Pereira Gomes Junior  ' }, 'pt').body
    expect(body).toBe('João da Silva Sauro Per… quer ser seu amigo no 38-0.')
    expect([...body].some((char) => (char.codePointAt(0) ?? 0) < 0x20 || char === '\u2028')).toBe(false)
    expect(pushText('league_invite', { league: 'x'.repeat(80) }, 'pt').body).toBe(`Você foi convidado para a liga ${'x'.repeat(39)}….`)
  })

  it('keeps the singular friend request text for one request or a count it cannot read', () => {
    for (const count of [undefined, 1, '1', 0, -3, 2.5, 'x', '2.5', '', null, Number.NaN, Number.POSITIVE_INFINITY, [3], true]) {
      const payload = count === undefined ? {} : { count }
      expect(pushText('friend_request', { ...payload, name: 'Ana' }, 'pt')).toEqual({ title: 'Pedido de amizade', body: 'Ana quer ser seu amigo no 38-0.' })
      expect(pushText('friend_request', { ...payload, name: 'Ana' }, 'en')).toEqual({ title: 'Friend request', body: 'Ana wants to be your friend on 38-0.' })
      expect(pushText('friend_request', { ...payload, name: 'Ana' }, 'es')).toEqual({ title: 'Solicitud de amistad', body: 'Ana quiere ser tu amigo en 38-0.' })
      expect(pushText('friend_request', payload, 'pt').body).toBe('Você recebeu um pedido de amizade no 38-0.')
      expect(pushText('friend_request', payload, 'en').body).toBe('You have a new friend request on 38-0.')
      expect(pushText('friend_request', payload, 'es').body).toBe('Tienes una nueva solicitud de amistad en 38-0.')
    }
  })

  it('speaks for every pending friend request in one push, without naming one of them', () => {
    for (const count of [3, '3']) {
      expect(pushText('friend_request', { name: 'Ana', count }, 'pt'))
        .toEqual({ title: 'Pedidos de amizade', body: '3 pessoas querem ser suas amigas no 38-0.' })
      expect(pushText('friend_request', { name: 'Ana', count }, 'en'))
        .toEqual({ title: 'Friend requests', body: '3 people want to be your friends on 38-0.' })
      expect(pushText('friend_request', { name: 'Ana', count }, 'es'))
        .toEqual({ title: 'Solicitudes de amistad', body: '3 personas quieren ser tus amigas en 38-0.' })
      expect(pushText('friend_request', { count }, 'pt').body).toBe('3 pessoas querem ser suas amigas no 38-0.')
    }
    expect(pushText('friend_request', { name: 'Ana', count: 2 }, 'pt').body).toBe('2 pessoas querem ser suas amigas no 38-0.')
    for (const locale of ['pt', 'en', 'es'] as const) {
      expect(pushText('friend_request', { name: 'Ana', count: 3 }, locale).body).not.toContain('Ana')
    }
    // The number shown stops at 99.
    expect(pushText('friend_request', { name: 'Ana', count: 250 }, 'pt').body).toBe('99 pessoas querem ser suas amigas no 38-0.')
    expect(pushText('friend_request', { count: '250' }, 'en').body).toBe('99 people want to be your friends on 38-0.')
    expect(pushText('friend_request', { count: '9'.repeat(40) }, 'es').body).toBe('99 personas quieren ser tus amigas en 38-0.')
    // The count belongs to friend requests only.
    expect(pushText('league_invite', { name: 'Rui', league: 'Liga da Firma', count: 3 }, 'pt').body).toBe('Rui te convidou para a liga Liga da Firma.')
  })

  it('tells a one-off payer that the member access ends in 3 days, in the language of the device', () => {
    expect(pushText('membership_expiring', {}, 'pt')).toEqual({
      title: 'Seu acesso de membro vence em 3 dias',
      body: 'Depois disso, os anúncios voltam e a sua moldura sai do multiplayer.',
    })
    expect(pushText('membership_expiring', {}, 'en')).toEqual({
      title: 'Your membership ends in 3 days',
      body: 'After that, ads come back and your frame leaves multiplayer.',
    })
    expect(pushText('membership_expiring', {}, 'es')).toEqual({
      title: 'Tu acceso de miembro vence en 3 días',
      body: 'Después, vuelven los anuncios y tu marco sale del multijugador.',
    })
    // An unknown locale falls back to Portuguese, and nothing of the payload reaches the text.
    expect(pushText('membership_expiring', { name: 'Ana', until: '2026-12-01', count: 3 }, 'fr' as never))
      .toEqual(pushText('membership_expiring', {}, 'pt'))
  })

  it('asks for no renewal: the store apps offer none to an account that paid outside them', () => {
    // A one-off payment made outside the app has nothing to renew in the app, and the store sells a
    // subscription only once the access ended. The notice says what ends, and the tap opens Minha
    // assinatura, which shows the date.
    for (const locale of ['pt', 'en', 'es'] as const) {
      const { title, body } = pushText('membership_expiring', {}, locale)
      expect(`${title} ${body}`).not.toMatch(/renov|renew|renuev|assin|subscri|suscri|compr|buy|pag[aou]|pay|activ|ativ/i)
    }
  })

  it('names no PIX, price, website or payment outside the store in the membership notice', () => {
    // The store apps sell the membership through the store only (App Store 3.1.1, Google Play payments).
    for (const locale of ['pt', 'en', 'es'] as const) {
      const { title, body } = pushText('membership_expiring', {}, locale)
      const words = `${title} ${body}`
      expect(words).not.toMatch(/pix|r\$|us\$|\$|€|\d+[.,]\d{2}|https?:|www\.|38zero|38nil|\.com|\.fun|site|web|navegador|browser|cart[ãa]o|card|tarjeta|boleto|desconto|discount|descuento|%/i)
      expect(title.length).toBeLessThanOrEqual(40)
      expect(body.length).toBeLessThanOrEqual(80)
    }
  })

  it('carries only the kind and a well-formed league key to the app', () => {
    expect(pushData('league_invite', { leagueKey: 'ABCDEH23', name: 'Ana', league: 'L' })).toEqual({ kind: 'league_invite', leagueKey: 'ABCDEH23' })
    expect(pushData('league_invite', { leagueKey: '../../x' })).toEqual({ kind: 'league_invite' })
    expect(pushData('friend_request', { name: 'Ana', from: 'uuid' })).toEqual({ kind: 'friend_request' })
    expect(pushData('friend_request', { name: 'Ana', count: 3 })).toEqual({ kind: 'friend_request' })
    // The end of the league season opens the list of leagues: no league key, and the role stays on the server.
    expect(pushData('league_season_end', { role: 'owner', leagueKey: 'ABCDEH23' })).toEqual({ kind: 'league_season_end' })
    expect(pushData('league_season_end', { role: 'member' })).toEqual({ kind: 'league_season_end' })
    // The membership notice carries its kind and nothing else: no link, no date, no league key.
    expect(pushData('membership_expiring', {})).toEqual({ kind: 'membership_expiring' })
    expect(pushData('membership_expiring', { until: '2026-12-01', leagueKey: 'ABCDEH23', url: 'https://example.invalid' })).toEqual({ kind: 'membership_expiring' })
  })
})

// One-off, November 2026: private leagues become a Patrono benefit from the season that starts on 30/11.
describe('the end of the league season (league_season_end)', () => {
  const TITLE = { pt: 'Sua liga encerra em 29/11', en: 'Your league season ends on Nov 29', es: 'Tu liga cierra la temporada el 29/11' }
  const OWNER = {
    pt: 'Tabela final e campeão ficam gravados. Na próxima temporada, a liga pontua se o dono for Patrono.',
    en: 'The final table and the champion are saved. Next season, the league scores if its owner is a Patron.',
    es: 'La tabla final y el campeón quedan guardados. La próxima temporada, la liga puntúa si su dueño es Patrono.',
  }
  const MEMBER = {
    pt: 'Tabela final e campeão ficam gravados. A liga continua na próxima temporada se o dono for Patrono.',
    en: 'The final table and the champion are saved. The league carries on next season if its owner is a Patron.',
    es: 'La tabla final y el campeón quedan guardados. La liga sigue la próxima temporada si su dueño es Patrono.',
  }
  const LOCALES = ['pt', 'en', 'es'] as const

  it('tells the owner about their league and every other member about the owner, in three languages', () => {
    for (const locale of LOCALES) {
      expect(pushText('league_season_end', { role: 'owner' }, locale)).toEqual({ title: TITLE[locale], body: OWNER[locale] })
      expect(pushText('league_season_end', { role: 'member' }, locale)).toEqual({ title: TITLE[locale], body: MEMBER[locale] })
    }
  })

  it('reads any role it does not know as a member, so nobody is told the league is theirs by mistake', () => {
    for (const role of [undefined, null, '', 'OWNER', 'owner ', 'admin', 1, true, ['owner'], { role: 'owner' }]) {
      const payload = role === undefined ? {} : { role }
      for (const locale of LOCALES) expect(pushText('league_season_end', payload, locale).body).toBe(MEMBER[locale])
    }
    // The other fields of a payload change nothing: no name, no league, no count.
    expect(pushText('league_season_end', { role: 'owner', name: 'Ana', league: 'Liga da Firma', count: 3 }, 'pt')).toEqual({ title: TITLE.pt, body: OWNER.pt })
  })

  it('names no price, payment or website: the store apps show it too', () => {
    const forbidden = /R\$|US\$|\$\s?\d|\bpix\b|\bsite\b|website|sitio|38zero|38nil|https?:|www\.|\.com|pag(ar|ue|amento)|pay(ment)?\b|\bpago\b|pre[çc]o|price|precio|assin|subscri|suscri|compr|\bbuy\b|cart[ãa]o|\bcard\b|tarjeta/i
    for (const locale of LOCALES) {
      for (const role of ['owner', 'member']) {
        const { title, body } = pushText('league_season_end', { role }, locale)
        expect(`${title} ${body}`).not.toMatch(forbidden)
      }
    }
  })

  it('is an invite-category push: the thread of the invites on iOS, high priority on Android', () => {
    const message = pushText('league_season_end', { role: 'owner' }, 'pt')
    const data = pushData('league_season_end', { role: 'owner' })
    expect(apnsBody('league_season_end', message, data)).toEqual({
      aps: { alert: { title: TITLE.pt, body: OWNER.pt }, sound: 'default', 'thread-id': 'invites' },
      kind: 'league_season_end',
    })
    expect(apnsBody('league_season_end', message, data)).toMatchObject({ aps: { 'thread-id': (apnsBody('league_invite', message, {}).aps as { 'thread-id': string })['thread-id'] } })
    expect(fcmBody('league_season_end', ANDROID_TOKEN, message, data, 600)).toEqual({
      message: {
        token: ANDROID_TOKEN,
        notification: message,
        data: { kind: 'league_season_end' },
        android: { priority: 'HIGH', ttl: '600s', notification: { channel_id: 'avisos', tag: 'league_season_end' } },
      },
    })
  })

  it('is a kind push-send reads: the claimed row keeps the role, so the row never ends as unreadable', () => {
    expect(isPushKind('league_season_end')).toBe(true)
    expect(PUSH_KINDS).toContain('league_season_end')
    expect(claimedPushFromRow({ outbox_id: 31, kind: 'league_season_end', payload: { role: 'owner' }, devices: [{ id: 'd1', platform: 'ios', token: IOS_TOKEN, locale: 'en' }] }))
      .toEqual({ outboxId: 31, kind: 'league_season_end', payload: { role: 'owner' }, devices: [{ id: 'd1', platform: 'ios', token: IOS_TOKEN, locale: 'en' }] })
  })
})

// Two days before the first charge of the 7-day free trial (migration 0260, docs/member-trial.md).
describe('the end of the free trial (trial_ending)', () => {
  const TITLE = { pt: 'Seu teste grátis termina em 2 dias', en: 'Your free trial ends in 2 days', es: 'Tu prueba gratis termina en 2 días' }
  const BODY = {
    pt: 'Se não quiser continuar, cancele em Minha assinatura antes da cobrança.',
    en: 'If you do not want to continue, cancel in My subscription before the charge.',
    es: 'Si no quieres continuar, cancela en Mi suscripción antes del cobro.',
  }
  const LOCALES = ['pt', 'en', 'es'] as const

  it('says the trial ends in 2 days and where to cancel, in three languages, whatever the payload', () => {
    for (const locale of LOCALES) {
      expect(pushText('trial_ending', { firstCharge: '2026-11-27' }, locale)).toEqual({ title: TITLE[locale], body: BODY[locale] })
      expect(pushText('trial_ending', { name: 'Ana', league: 'L', count: 3, role: 'owner' }, locale)).toEqual({ title: TITLE[locale], body: BODY[locale] })
    }
  })

  it('names no price, payment method or website: the store apps show it too', () => {
    // The screen it names (Minha assinatura) is the app's own; anything that sells or pays is out.
    const forbidden = /R\$|US\$|\$\s?\d|\d+\s?reais|\bpix\b|\bsite\b|website|sitio|38zero|38nil|https?:|www\.|\.com|pag(ar|ue|amento)|\bpay|\bpago\b|pre[çc]o|price|precio|compr|\bbuy\b|cart[ãa]o|\bcard\b|tarjeta|\b\d{1,2}\/\d{1,2}\b/i
    for (const locale of LOCALES) {
      const { title, body } = pushText('trial_ending', { firstCharge: '2026-11-27' }, locale)
      expect(`${title} ${body}`).not.toMatch(forbidden)
    }
  })

  it('carries only its kind to the app, in the account thread and with normal priority on Android, as the membership notice', () => {
    const message = pushText('trial_ending', { firstCharge: '2026-11-27' }, 'pt')
    const data = pushData('trial_ending', { firstCharge: '2026-11-27', leagueKey: 'ABCDEH23' })
    expect(data).toEqual({ kind: 'trial_ending' })
    expect(apnsBody('trial_ending', message, data)).toEqual({
      aps: { alert: { title: TITLE.pt, body: BODY.pt }, sound: 'default', 'thread-id': 'account' },
      kind: 'trial_ending',
    })
    expect(fcmBody('trial_ending', ANDROID_TOKEN, message, data, 600)).toEqual({
      message: {
        token: ANDROID_TOKEN,
        notification: message,
        data: { kind: 'trial_ending' },
        android: { priority: 'NORMAL', ttl: '600s', notification: { channel_id: 'avisos', tag: 'trial_ending' } },
      },
    })
  })

  it('is a kind push-send reads, so the claimed row never ends as unreadable', () => {
    expect(isPushKind('trial_ending')).toBe(true)
    expect(PUSH_KINDS).toContain('trial_ending')
    expect(claimedPushFromRow({ outbox_id: 41, kind: 'trial_ending', payload: { firstCharge: '2026-11-27' }, devices: [{ id: 'd1', platform: 'android', token: ANDROID_TOKEN, locale: 'es' }] }))
      .toEqual({ outboxId: 41, kind: 'trial_ending', payload: { firstCharge: '2026-11-27' }, devices: [{ id: 'd1', platform: 'android', token: ANDROID_TOKEN, locale: 'es' }] })
  })

  it('is a kind of the SQL check, the category and the claim of migration 0260, next to every kind of before', () => {
    const sql = readFileSync(join(__dirname, '..', 'supabase', 'migrations', '0260_member_trial_reminders.sql'), 'utf8')
    // 0260 rebuilds the kind check, push_category, the enqueue and the claim of 0223: a kind of
    // push-send missing from any of them would be dropped by this file.
    const check = sql.slice(sql.indexOf('add constraint push_outbox_kind_check'), sql.indexOf('create or replace function public.push_category'))
    const category = sql.slice(sql.indexOf('create or replace function public.push_category'), sql.indexOf('create or replace function public.push_enqueue_scheduled'))
    const claim = sql.slice(sql.indexOf('create or replace function public.push_claim_batch'))
    for (const kind of PUSH_KINDS) {
      expect(check, kind).toContain(`'${kind}'`)
      expect(category, kind).toContain(`when '${kind}' then`)
    }
    expect(category).toContain("when 'trial_ending' then 'account'")
    expect(category).toContain("when 'membership_expiring' then 'account'")
    expect(claim).toContain("elsif r.kind = 'trial_ending' then")
    expect(claim).toContain("elsif r.kind = 'membership_expiring' then")
  })
})

describe('quiet hours on the provider side', () => {
  it('lets the provider keep a push until 23:00 in Brasília, at most 4 hours', () => {
    expect(brasiliaHour(AFTERNOON)).toBe(15)
    expect(storeSeconds(AFTERNOON)).toBe(4 * 3600)
    expect(storeSeconds(Date.UTC(2026, 10, 14, 0, 30))).toBe(90 * 60) // 21:30 -> until 23:00
    expect(storeSeconds(Date.UTC(2026, 10, 14, 2, 0))).toBe(0) // 23:00 on the dot
    expect(storeSeconds(Date.UTC(2026, 10, 14, 4, 0))).toBe(0) // 01:00
    expect(storeSeconds(Date.UTC(2026, 10, 14, 10, 59))).toBe(0) // 07:59
    expect(storeSeconds(Date.UTC(2026, 10, 14, 11, 0))).toBe(4 * 3600) // 08:00
  })
})

describe('secrets', () => {
  it('reads the APNs key and the Firebase service account in any common form', () => {
    const plain = config()
    expect(plain.apns).toMatchObject({ keyId: 'ABC123DEFG', teamId: 'TEAM123456', bundleId: 'br.com.zero38' })
    expect(plain.fcm).toMatchObject({ projectId: 'zero38-test', clientEmail: serviceAccount.client_email })
    expect(plain.problems).toEqual([])
    expect(reachablePlatforms(plain)).toEqual(['ios', 'android'])

    expect(pemFromSecret(EC_PEM.replaceAll('\n', '\\n'))).toBe(EC_PEM)
    expect(pemFromSecret(Buffer.from(EC_PEM).toString('base64'))).toBe(EC_PEM)
    expect(pemFromSecret('not a key')).toBeNull()
    const base64Account = pushConfigFromEnv((name) => (name === 'FCM_SERVICE_ACCOUNT' ? Buffer.from(JSON.stringify(serviceAccount)).toString('base64') : undefined))
    expect(base64Account.fcm?.projectId).toBe('zero38-test')
    expect(reachablePlatforms(base64Account)).toEqual(['android'])
  })

  it('turns a provider off when its secret is missing or broken, naming the secret but never its value', () => {
    expect(reachablePlatforms(pushConfigFromEnv(() => undefined))).toEqual([])
    const broken = pushConfigFromEnv((name) => ({
      APNS_KEY_ID: 'short',
      APNS_TEAM_ID: 'TEAM123456',
      APNS_PRIVATE_KEY: 'secret-value-123',
      FCM_SERVICE_ACCOUNT: '{"project_id": "p"}',
    } as Record<string, string>)[name])
    expect(broken.apns).toBeNull()
    expect(broken.fcm).toBeNull()
    expect(broken.problems).toEqual(['APNS_KEY_ID', 'APNS_PRIVATE_KEY', 'FCM_SERVICE_ACCOUNT'])
    expect(JSON.stringify(broken)).not.toContain('secret-value-123')
  })
})

describe('provider authentication', () => {
  it('signs the APNs provider token with the .p8 key (ES256), one issue time per 40-minute window', async () => {
    const apns = config().apns!
    const cache: TokenCache = {}
    const window = 40 * 60
    const start = Math.floor(AFTERNOON / 1000 / window) * window
    const token = await apnsProviderToken(apns, start + 60, cache)
    const { header, claims, signed, signature } = jwtParts(token)
    expect(header).toEqual({ alg: 'ES256', kid: 'ABC123DEFG' })
    expect(claims).toEqual({ iss: 'TEAM123456', iat: start })
    expect(verifySignature('sha256', Buffer.from(signed), { key: ec.publicKey, dsaEncoding: 'ieee-p1363' }, signature)).toBe(true)
    expect(await apnsProviderToken(apns, start + window - 1, cache)).toBe(token)
    // Another isolate in the same window signs the same issue time: APNs sees no renewal.
    expect(jwtParts(await apnsProviderToken(apns, start + 600, {})).claims.iat).toBe(start)
    const next = await apnsProviderToken(apns, start + window, cache)
    expect(next).not.toBe(token)
    expect(jwtParts(next).claims.iat).toBe(start + window)
  })

  it('trades a signed service-account assertion (RS256) for an FCM access token', async () => {
    const fcm = config().fcm!
    const fetch = vi.fn(async () => response(200, { access_token: 'ya29.test', expires_in: 3599 }))
    const cache: TokenCache = {}
    const now = Math.floor(AFTERNOON / 1000)
    await expect(fcmAccessToken(fcm, fetch, now, cache)).resolves.toBe('ya29.test')
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://oauth2.googleapis.com/token')
    const form = new URLSearchParams(String(init.body))
    expect(form.get('grant_type')).toBe('urn:ietf:params:oauth:grant-type:jwt-bearer')
    const { header, claims, signed, signature } = jwtParts(form.get('assertion')!)
    expect(header).toEqual({ alg: 'RS256', typ: 'JWT' })
    expect(claims).toEqual({
      iss: serviceAccount.client_email,
      scope: 'https://www.googleapis.com/auth/firebase.messaging',
      aud: 'https://oauth2.googleapis.com/token',
      iat: now,
      exp: now + 3600,
    })
    expect(createVerify('RSA-SHA256').update(signed).verify(rsa.publicKey, signature)).toBe(true)
    await fcmAccessToken(fcm, fetch, now + 60, cache)
    expect(fetch).toHaveBeenCalledTimes(1)
    await expect(fcmAccessToken(fcm, vi.fn(async () => response(400, { error: 'invalid_grant' })), now, {})).rejects.toThrow('fcm-oauth-400')
  })
})

describe('provider answers', () => {
  it('disables only the tokens the provider calls invalid, retries passing failures', () => {
    expect(classifyApns(200, null)).toEqual({ kind: 'ok' })
    expect(classifyApns(410, { reason: 'Unregistered' })).toEqual({ kind: 'invalid', reason: 'Unregistered' })
    expect(classifyApns(400, { reason: 'BadDeviceToken' })).toEqual({ kind: 'invalid', reason: 'BadDeviceToken' })
    expect(classifyApns(400, { reason: 'DeviceTokenNotForTopic' })).toEqual({ kind: 'invalid', reason: 'DeviceTokenNotForTopic' })
    expect(classifyApns(400, { reason: 'PayloadTooLarge' })).toEqual({ kind: 'error', reason: 'PayloadTooLarge' })
    expect(classifyApns(403, { reason: 'ExpiredProviderToken' })).toEqual({ kind: 'retry', reason: 'ExpiredProviderToken', refreshAuth: true })
    // A key for the other APNs environment is a setup error: no retry and the token stays.
    expect(classifyApns(403, { reason: 'BadEnvironmentKeyInToken' })).toEqual({ kind: 'error', reason: 'BadEnvironmentKeyInToken' })
    expect(classifyApns(429, { reason: 'TooManyRequests' })).toEqual({ kind: 'retry', reason: 'TooManyRequests' })
    expect(classifyApns(503, null)).toEqual({ kind: 'retry', reason: 'http-503' })

    const fcmError = (status: number, code: string, message = '') => classifyFcm(status, {
      error: { status: code, message, details: [{ '@type': 'type.googleapis.com/google.firebase.fcm.v1.FcmError', errorCode: code }] },
    })
    expect(classifyFcm(200, { name: 'projects/p/messages/1' })).toEqual({ kind: 'ok' })
    expect(fcmError(404, 'UNREGISTERED')).toEqual({ kind: 'invalid', reason: 'UNREGISTERED' })
    expect(fcmError(403, 'SENDER_ID_MISMATCH')).toEqual({ kind: 'invalid', reason: 'SENDER_ID_MISMATCH' })
    expect(fcmError(400, 'INVALID_ARGUMENT', 'The registration token is not a valid FCM registration token'))
      .toEqual({ kind: 'invalid', reason: 'INVALID_REGISTRATION' })
    expect(fcmError(400, 'INVALID_ARGUMENT', 'Invalid JSON payload')).toEqual({ kind: 'error', reason: 'INVALID_ARGUMENT' })
    expect(fcmError(503, 'UNAVAILABLE')).toEqual({ kind: 'retry', reason: 'UNAVAILABLE' })
    expect(fcmError(429, 'QUOTA_EXCEEDED')).toEqual({ kind: 'retry', reason: 'QUOTA_EXCEEDED' })
    expect(classifyFcm(401, { error: { status: 'UNAUTHENTICATED' } })).toEqual({ kind: 'retry', reason: 'UNAUTHENTICATED', refreshAuth: true })
  })

  it('builds the APNs and FCM messages: alert, channel, priority, time to live and the data the app routes by', () => {
    const message = pushText('league_invite', { name: 'Rui', league: 'Liga' }, 'pt')
    const data = pushData('league_invite', { leagueKey: 'ABCDEH23' })
    expect(apnsBody('league_invite', message, data)).toEqual({
      aps: { alert: { title: 'Convite para liga', body: 'Rui te convidou para a liga Liga.' }, sound: 'default', 'thread-id': 'invites' },
      kind: 'league_invite',
      leagueKey: 'ABCDEH23',
    })
    expect(fcmBody('weekend_start', ANDROID_TOKEN, message, { kind: 'weekend_start' }, 600)).toEqual({
      message: {
        token: ANDROID_TOKEN,
        notification: message,
        data: { kind: 'weekend_start' },
        android: { priority: 'NORMAL', ttl: '600s', notification: { channel_id: 'avisos', tag: 'weekend_start' } },
      },
    })
    expect((fcmBody('friend_request', ANDROID_TOKEN, message, data, 1).message as { android: { priority: string } }).android.priority).toBe('HIGH')

    // The membership notice: its own thread on iOS, normal priority and its own tag on Android.
    const notice = pushText('membership_expiring', {}, 'pt')
    const noticeData = pushData('membership_expiring', {})
    expect(apnsBody('membership_expiring', notice, noticeData)).toEqual({
      aps: {
        alert: { title: 'Seu acesso de membro vence em 3 dias', body: 'Depois disso, os anúncios voltam e a sua moldura sai do multiplayer.' },
        sound: 'default',
        'thread-id': 'account',
      },
      kind: 'membership_expiring',
    })
    expect(fcmBody('membership_expiring', ANDROID_TOKEN, notice, noticeData, 900)).toEqual({
      message: {
        token: ANDROID_TOKEN,
        notification: notice,
        data: { kind: 'membership_expiring' },
        android: { priority: 'NORMAL', ttl: '900s', notification: { channel_id: 'avisos', tag: 'membership_expiring' } },
      },
    })
  })
})

describe('delivery report', () => {
  it('reads only well-formed claimed rows', () => {
    expect(claimedPushFromRow({
      outbox_id: 12,
      kind: 'daily_ready',
      payload: null,
      devices: [
        { id: 'd1', platform: 'android', token: ANDROID_TOKEN, locale: 'es' },
        { id: 'd2', platform: 'web', token: 'x' },
        { id: 'd3', platform: 'ios', token: IOS_TOKEN, locale: 'xx' },
        'junk',
      ],
    })).toEqual({
      outboxId: 12,
      kind: 'daily_ready',
      payload: {},
      devices: [
        { id: 'd1', platform: 'android', token: ANDROID_TOKEN, locale: 'es' },
        { id: 'd3', platform: 'ios', token: IOS_TOKEN, locale: 'pt' },
      ],
    })
    // The payload of the claim reaches the text as it is: the name and how many requests are pending.
    expect(claimedPushFromRow({ outbox_id: '15', kind: 'friend_request', payload: { name: 'Ana', count: 3 }, devices: [] }))
      .toEqual({ outboxId: 15, kind: 'friend_request', payload: { name: 'Ana', count: 3 }, devices: [] })
    // The row push_claim_batch hands over for the membership notice (migration 0223).
    expect(claimedPushFromRow({ outbox_id: 21, kind: 'membership_expiring', payload: {}, devices: [{ id: 'd1', platform: 'ios', token: IOS_TOKEN, locale: 'en' }] }))
      .toEqual({ outboxId: 21, kind: 'membership_expiring', payload: {}, devices: [{ id: 'd1', platform: 'ios', token: IOS_TOKEN, locale: 'en' }] })
    expect(claimedPushFromRow({ outbox_id: 'abc', kind: 'daily_ready' })).toBeNull()
    expect(claimedPushFromRow({ outbox_id: 3, kind: 'promo' })).toBeNull()
  })

  it('sends through APNs and FCM and reports sent, retry and invalid tokens per push', async () => {
    const calls: { url: string; init: RequestInit }[] = []
    const fetch = vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, init: init ?? {} })
      if (url === 'https://oauth2.googleapis.com/token') return response(200, { access_token: 'ya29.test', expires_in: 3600 })
      if (url.includes('/3/device/' + IOS_TOKEN)) return response(200)
      if (url.includes('/3/device/' + 'B2'.repeat(32))) return response(410, { reason: 'Unregistered' })
      if (url.includes('fcm.googleapis.com')) {
        const body = JSON.parse(String(init?.body))
        return body.message.token === ANDROID_TOKEN ? response(200, { name: 'm/1' }) : response(503, { error: { status: 'UNAVAILABLE' } })
      }
      return response(500)
    })
    const results = await deliverClaimed([
      push({ outboxId: 1 }),
      push({
        outboxId: 2,
        kind: 'weekend_start',
        payload: {},
        devices: [
          { id: 'dev-gone', platform: 'ios', token: 'B2'.repeat(32), locale: 'pt' },
          { id: 'dev-android', platform: 'android', token: ANDROID_TOKEN, locale: 'en' },
        ],
      }),
      push({ outboxId: 3, kind: 'daily_ready', payload: {}, devices: [{ id: 'dev-busy', platform: 'android', token: 'fcm-busy:' + 'z'.repeat(60), locale: 'pt' }] }),
      push({ outboxId: 4, devices: [] }),
    ], { config: config(), fetch, nowMs: AFTERNOON })

    expect(results).toEqual([
      { id: 1, sent: 1, failed: 0, retry: false, reason: null, invalid: [] },
      { id: 2, sent: 1, failed: 1, retry: false, reason: null, invalid: [{ device: 'dev-gone', reason: 'Unregistered' }] },
      { id: 3, sent: 0, failed: 1, retry: true, reason: 'UNAVAILABLE', invalid: [] },
      { id: 4, sent: 0, failed: 0, retry: false, reason: 'no_device', invalid: [] },
    ])

    const apnsCall = calls.find(({ url }) => url === `https://api.push.apple.com/3/device/${IOS_TOKEN}`)!
    const headers = apnsCall.init.headers as Record<string, string>
    expect(headers['apns-topic']).toBe('br.com.zero38')
    expect(headers['apns-push-type']).toBe('alert')
    expect(headers['apns-expiration']).toBe(String(Math.floor(AFTERNOON / 1000) + 4 * 3600))
    expect(headers.authorization).toMatch(/^bearer [\w-]+\.[\w-]+\.[\w-]+$/)
    expect(JSON.parse(String(apnsCall.init.body)).aps.alert.body).toBe('Ana quer ser seu amigo no 38-0.')
    const fcmCall = calls.find(({ url, init }) => url.includes('fcm.googleapis.com') && String(init.body).includes(ANDROID_TOKEN))!
    expect(fcmCall.url).toBe('https://fcm.googleapis.com/v1/projects/zero38-test/messages:send')
    expect((fcmCall.init.headers as Record<string, string>).authorization).toBe('Bearer ya29.test')
    expect(JSON.parse(String(fcmCall.init.body)).message.notification.title).toBe('The Weekend League is on')
    // One OAuth exchange for the whole run.
    expect(calls.filter(({ url }) => url === 'https://oauth2.googleapis.com/token')).toHaveLength(1)
  })

  it('sends the membership notice to each device in its language, with the kind the app routes by', async () => {
    const bodies: { url: string; body: Record<string, unknown> }[] = []
    const fetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === 'https://oauth2.googleapis.com/token') return response(200, { access_token: 'ya29.test', expires_in: 3600 })
      bodies.push({ url, body: JSON.parse(String(init?.body)) })
      return url.includes('fcm.googleapis.com') ? response(200, { name: 'm/1' }) : response(200)
    })
    const results = await deliverClaimed([push({
      outboxId: 31,
      kind: 'membership_expiring',
      payload: {},
      devices: [
        { id: 'dev-ios', platform: 'ios', token: IOS_TOKEN, locale: 'en' },
        { id: 'dev-android', platform: 'android', token: ANDROID_TOKEN, locale: 'es' },
      ],
    })], { config: config(), fetch, nowMs: AFTERNOON })
    expect(results).toEqual([{ id: 31, sent: 2, failed: 0, retry: false, reason: null, invalid: [] }])
    const ios = bodies.find(({ url }) => url.includes('/3/device/'))!.body as { aps: { alert: unknown }; kind: string }
    expect(ios.aps.alert).toEqual({ title: 'Your membership ends in 3 days', body: 'After that, ads come back and your frame leaves multiplayer.' })
    expect(ios.kind).toBe('membership_expiring')
    const android = (bodies.find(({ url }) => url.includes('fcm.googleapis.com'))!.body as { message: { notification: unknown; data: unknown } }).message
    expect(android.notification).toEqual({ title: 'Tu acceso de miembro vence en 3 días', body: 'Después, vuelven los anuncios y tu marco sale del multijugador.' })
    expect(android.data).toEqual({ kind: 'membership_expiring' })
  })

  it('tries the APNs sandbox for a development build token before calling it invalid', async () => {
    const fetch = vi.fn(async (url: string) => (url.startsWith('https://api.sandbox.push.apple.com')
      ? response(200)
      : response(400, { reason: 'BadDeviceToken' })))
    const [result] = await deliverClaimed([push()], { config: config(), fetch, nowMs: AFTERNOON })
    expect(result).toEqual({ id: 7, sent: 1, failed: 0, retry: false, reason: null, invalid: [] })
    expect(fetch.mock.calls.map(([url]) => String(url).split('/3/')[0])).toEqual(['https://api.push.apple.com', 'https://api.sandbox.push.apple.com'])
  })

  it('disables a development build token when the APNs key is production-only', async () => {
    // The key in use is Production and topic-specific: the sandbox refuses it with
    // 403 BadEnvironmentKeyInToken (answer seen from APNs on 2026-11-16, to a token of nobody).
    const cache: TokenCache = {}
    const fetch = vi.fn(async (url: string) => (url.startsWith('https://api.sandbox.push.apple.com')
      ? response(403, { reason: 'BadEnvironmentKeyInToken' })
      : response(400, { reason: 'BadDeviceToken' })))
    const [result] = await deliverClaimed([push()], { config: config(), fetch, nowMs: AFTERNOON, cache })
    expect(result).toEqual({ id: 7, sent: 0, failed: 1, retry: false, reason: 'BadDeviceToken', invalid: [{ device: 'dev-ios', reason: 'BadDeviceToken' }] })
    expect(fetch.mock.calls.map(([url]) => String(url).split('/3/')[0])).toEqual(['https://api.push.apple.com', 'https://api.sandbox.push.apple.com'])
    // The sandbox refusal is not an expired production token: the cached JWT stays.
    expect(cache.apns?.keyId).toBe('ABC123DEFG')
  })

  it('never throws: a network failure is a retry and the report keeps going', async () => {
    const fetch = vi.fn(async () => { throw new TypeError('network down') })
    const results = await deliverClaimed([push(), push({ outboxId: 8, devices: [{ id: 'a', platform: 'android', token: ANDROID_TOKEN, locale: 'pt' }] })],
      { config: config(), fetch, nowMs: AFTERNOON })
    expect(results.map(({ id, sent, retry }) => ({ id, sent, retry }))).toEqual([
      { id: 7, sent: 0, retry: true },
      { id: 8, sent: 0, retry: true },
    ])
    expect(JSON.stringify(results)).not.toContain(IOS_TOKEN)
    expect(JSON.stringify(results)).not.toContain(ANDROID_TOKEN)
  })
})
