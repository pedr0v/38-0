// Push notifications: the pure part of push-send (supabase/functions/push-send), shared with the
// tests. No Deno global here: the entry point reads the secrets and hands them in.
//
// iOS goes straight to APNs (HTTP/2, token-based auth with the .p8 key) and Android to FCM HTTP v1
// (OAuth with the Firebase service account). The claim (push_claim_batch, migrations 0187 and 0223)
// already applied the rules (preferences, quiet hours, 2 per day, 1 friend request push per day); this
// module builds the localized text, talks to the providers and reports, per outbox row, what
// push_finish needs: devices reached, devices failed, whether to retry, and which tokens the
// provider rejected as invalid.

export type PushKind = 'friend_request' | 'league_invite' | 'league_season_end' | 'weekend_start' | 'weekend_last_call' | 'daily_ready' | 'membership_expiring' | 'trial_ending'
export type PushLocale = 'pt' | 'en' | 'es'
export type PushPlatform = 'ios' | 'android'

export interface ClaimedDevice {
  id: string
  platform: PushPlatform
  token: string
  locale: PushLocale
}

export interface ClaimedPush {
  outboxId: number
  kind: PushKind
  payload: Record<string, unknown>
  devices: ClaimedDevice[]
}

export interface PushResult {
  id: number
  sent: number
  failed: number
  retry: boolean
  reason: string | null
  invalid: { device: string; reason: string }[]
}

export interface PushText {
  title: string
  body: string
}

export interface ApnsConfig {
  keyId: string
  teamId: string
  privateKeyPem: string
  bundleId: string
}

export interface FcmConfig {
  projectId: string
  clientEmail: string
  privateKeyPem: string
  tokenUri: string
}

export interface PushConfig {
  apns: ApnsConfig | null
  fcm: FcmConfig | null
  /** Names of the secrets that are set but unusable (never their values). */
  problems: string[]
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>

export const PUSH_KINDS: readonly PushKind[] = ['friend_request', 'league_invite', 'league_season_end', 'weekend_start', 'weekend_last_call', 'daily_ready', 'membership_expiring', 'trial_ending']
export const DEFAULT_APNS_BUNDLE_ID = 'br.com.zero38'
export const ANDROID_CHANNEL_ID = 'avisos'
const APNS_PRODUCTION = 'https://api.push.apple.com'
const APNS_SANDBOX = 'https://api.sandbox.push.apple.com'
const FCM_SCOPE = 'https://www.googleapis.com/auth/firebase.messaging'
const GOOGLE_TOKEN_URI = 'https://oauth2.googleapis.com/token'
const PROVIDER_TIMEOUT_MS = 8_000
const APNS_TOKEN_WINDOW_SECONDS = 40 * 60
// A push that waits on the provider (phone off) is dropped at 23:00 in Brasília, or 4 hours later,
// whichever comes first: the quiet hours hold for late deliveries too.
const MAX_STORE_SECONDS = 4 * 60 * 60
const QUIET_START_HOUR = 23
const QUIET_END_HOUR = 8
const BRASILIA_OFFSET_MS = -3 * 60 * 60 * 1000
const NAME_MAX = 24
const LEAGUE_MAX = 40

const encoder = new TextEncoder()

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

function isControl(char: string): boolean {
  const code = char.codePointAt(0) ?? 0
  return code < 0x20 || (code >= 0x7f && code <= 0x9f) || code === 0x2028 || code === 0x2029
}

// A display name or league name inside a push: one line, no control characters, short.
function clean(value: unknown, max: number): string | null {
  const raw = text(value)
  if (!raw) return null
  const single = [...raw].map((char) => (isControl(char) ? ' ' : char)).join('').replace(/\s+/g, ' ').trim()
  if (!single) return null
  const chars = [...single]
  return chars.length > max ? `${chars.slice(0, max - 1).join('').trimEnd()}…` : single
}

export function isPushKind(value: unknown): value is PushKind {
  return typeof value === 'string' && (PUSH_KINDS as readonly string[]).includes(value)
}

function isLocale(value: unknown): value is PushLocale {
  return value === 'pt' || value === 'en' || value === 'es'
}

/** The hour (0-23) in Brasília of an instant. Brasília has no daylight saving time since 2019. */
export function brasiliaHour(nowMs: number): number {
  return new Date(nowMs + BRASILIA_OFFSET_MS).getUTCHours()
}

/**
 * Seconds the provider may keep a push for an offline phone: until 23:00 in Brasília, at most 4 h,
 * and none inside the quiet hours (the claim never runs then; this is the second lock).
 */
export function storeSeconds(nowMs: number): number {
  const local = new Date(nowMs + BRASILIA_OFFSET_MS)
  const hour = local.getUTCHours()
  if (hour >= QUIET_START_HOUR || hour < QUIET_END_HOUR) return 0
  const quietStart = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate(), QUIET_START_HOUR) - BRASILIA_OFFSET_MS
  const untilQuiet = Math.floor((quietStart - nowMs) / 1000)
  return Math.max(0, Math.min(MAX_STORE_SECONDS, untilQuiet))
}

function closingHour(endsAt: unknown): number | null {
  const ms = typeof endsAt === 'string' ? Date.parse(endsAt) : NaN
  return Number.isFinite(ms) ? brasiliaHour(ms) : null
}

// How many pending requests a friend request push speaks for: the whole number the claim counted
// (a number or its digits), 1 for anything else.
function requestCount(value: unknown): number {
  const count = typeof value === 'number' ? value : typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : NaN
  return Number.isInteger(count) && count >= 1 ? count : 1
}

/** The localized title and body of a push. */
export function pushText(kind: PushKind, payload: Record<string, unknown>, locale: PushLocale): PushText {
  const lang = isLocale(locale) ? locale : 'pt'
  const pick = (pt: string, en: string, es: string) => (lang === 'en' ? en : lang === 'es' ? es : pt)
  const name = clean(payload.name, NAME_MAX)
  if (kind === 'friend_request') {
    // One push a day speaks for every pending request (push_claim_batch): with several, no name.
    const count = Math.min(requestCount(payload.count), 99)
    if (count >= 2) {
      return {
        title: pick('Pedidos de amizade', 'Friend requests', 'Solicitudes de amistad'),
        body: pick(
          `${count} pessoas querem ser suas amigas no 38-0.`,
          `${count} people want to be your friends on 38-0.`,
          `${count} personas quieren ser tus amigas en 38-0.`,
        ),
      }
    }
    return {
      title: pick('Pedido de amizade', 'Friend request', 'Solicitud de amistad'),
      body: name
        ? pick(`${name} quer ser seu amigo no 38-0.`, `${name} wants to be your friend on 38-0.`, `${name} quiere ser tu amigo en 38-0.`)
        : pick('Você recebeu um pedido de amizade no 38-0.', 'You have a new friend request on 38-0.', 'Tienes una nueva solicitud de amistad en 38-0.'),
    }
  }
  if (kind === 'league_invite') {
    const league = clean(payload.league, LEAGUE_MAX)
    const title = pick('Convite para liga', 'League invitation', 'Invitación a liga')
    if (!league) {
      return {
        title,
        body: name
          ? pick(`${name} te convidou para uma liga no 38-0.`, `${name} invited you to a league on 38-0.`, `${name} te invitó a una liga en 38-0.`)
          : pick('Você foi convidado para uma liga no 38-0.', 'You were invited to a league on 38-0.', 'Te invitaron a una liga en 38-0.'),
      }
    }
    return {
      title,
      body: name
        ? pick(`${name} te convidou para a liga ${league}.`, `${name} invited you to the league ${league}.`, `${name} te invitó a la liga ${league}.`)
        : pick(`Você foi convidado para a liga ${league}.`, `You were invited to the league ${league}.`, `Te invitaron a la liga ${league}.`),
    }
  }
  if (kind === 'league_season_end') {
    // One-off (November 2026): the season of every private league ends on 29/11, and from the next
    // one a league scores while its owner is a Patrono. The owner reads it about their league, every
    // other member about the owner. It names no price, payment or website (store rule).
    return {
      title: pick('Sua liga encerra em 29/11', 'Your league season ends on Nov 29', 'Tu liga cierra la temporada el 29/11'),
      body: payload.role === 'owner'
        ? pick(
          'Tabela final e campeão ficam gravados. Na próxima temporada, a liga pontua se o dono for Patrono.',
          'The final table and the champion are saved. Next season, the league scores if its owner is a Patron.',
          'La tabla final y el campeón quedan guardados. La próxima temporada, la liga puntúa si su dueño es Patrono.',
        )
        : pick(
          'Tabela final e campeão ficam gravados. A liga continua na próxima temporada se o dono for Patrono.',
          'The final table and the champion are saved. The league carries on next season if its owner is a Patron.',
          'La tabla final y el campeón quedan guardados. La liga sigue la próxima temporada si su dueño es Patrono.',
        ),
    }
  }
  if (kind === 'trial_ending') {
    // Two days before the first charge of the free trial (migration 0260). It names no price,
    // payment method or website (store rule): the store apps show it too.
    return {
      title: pick('Seu teste grátis termina em 2 dias', 'Your free trial ends in 2 days', 'Tu prueba gratis termina en 2 días'),
      body: pick(
        'Se não quiser continuar, cancele em Minha assinatura antes da cobrança.',
        'If you do not want to continue, cancel in My subscription before the charge.',
        'Si no quieres continuar, cancela en Mi suscripción antes del cobro.',
      ),
    }
  }
  if (kind === 'weekend_start') {
    return {
      title: pick('A Liga do Fim de Semana começou', 'The Weekend League is on', 'Empezó la Liga del Fin de Semana'),
      body: pick(
        'Todos os craques no draft e ranking próprio. Entre e dispute até domingo.',
        'Every legend in the draft and a ranking of its own. Join and compete until Sunday.',
        'Todas las estrellas en el draft y ranking propio. Entra y compite hasta el domingo.',
      ),
    }
  }
  if (kind === 'weekend_last_call') {
    const hour = closingHour(payload.endsAt)
    return {
      title: pick('Última chamada da Liga', 'Weekend League last call', 'Última llamada de la Liga'),
      body: hour === null
        ? pick(
          'A Liga do Fim de Semana fecha hoje. Ainda dá tempo de subir no ranking.',
          'The Weekend League closes today. There is still time to climb the ranking.',
          'La Liga del Fin de Semana cierra hoy. Todavía hay tiempo para subir en el ranking.',
        )
        : pick(
          `A Liga do Fim de Semana fecha hoje às ${hour}h. Ainda dá tempo de subir no ranking.`,
          `The Weekend League closes today at ${hour}:00 (Brasília). There is still time to climb the ranking.`,
          `La Liga del Fin de Semana cierra hoy a las ${hour} h (Brasilia). Todavía hay tiempo para subir en el ranking.`,
        ),
    }
  }
  if (kind === 'membership_expiring') {
    // The store apps sell the membership through the store only (App Store 3.1.1, Google Play
    // payments): no PIX, no price, no website and no other way to pay in this text. It asks for no
    // renewal either: the app has none to offer for a payment made outside it (the store sells a
    // subscription once the access ended), so the text says what ends and the tap opens Minha
    // assinatura, which shows the date.
    return {
      title: pick('Seu acesso de membro vence em 3 dias', 'Your membership ends in 3 days', 'Tu acceso de miembro vence en 3 días'),
      body: pick(
        'Depois disso, os anúncios voltam e a sua moldura sai do multiplayer.',
        'After that, ads come back and your frame leaves multiplayer.',
        'Después, vuelven los anuncios y tu marco sale del multijugador.',
      ),
    }
  }
  return {
    title: pick('Seu duelo diário está pronto', 'Your Daily Duel is ready', 'Tu duelo diario está listo'),
    body: pick('Escolha um lado e monte o time do dia.', 'Pick a side and build today’s team.', 'Elige un lado y arma el equipo del día.'),
  }
}

/** The data the app reads when the push is tapped (src/pushNotifications.ts pushRoute). */
export function pushData(kind: PushKind, payload: Record<string, unknown>): Record<string, string> {
  const data: Record<string, string> = { kind }
  const leagueKey = text(payload.leagueKey)
  if (kind === 'league_invite' && leagueKey && /^[A-Za-z0-9_-]{1,64}$/.test(leagueKey)) data.leagueKey = leagueKey
  return data
}

function categoryOf(kind: PushKind): 'invites' | 'weekend' | 'daily' | 'account' {
  if (kind === 'friend_request' || kind === 'league_invite' || kind === 'league_season_end') return 'invites'
  if (kind === 'daily_ready') return 'daily'
  // The account's own membership: the notice of a one-off payer (0223) and the end of the free trial (0260).
  if (kind === 'membership_expiring' || kind === 'trial_ending') return 'account'
  return 'weekend'
}

// ---------------------------------------------------------------------------
// Secrets.

function base64Decode(value: string): string | null {
  try {
    const binary = atob(value.replace(/\s+/g, ''))
    const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0))
    return new TextDecoder().decode(bytes)
  } catch {
    return null
  }
}

/** A PEM private key from a secret: the PEM itself (real or `\n`-escaped newlines) or its base64. */
export function pemFromSecret(value: string | undefined): string | null {
  const raw = value?.trim()
  if (!raw) return null
  const pem = raw.includes('BEGIN') ? raw.replaceAll('\\n', '\n') : base64Decode(raw)
  return pem && /-----BEGIN PRIVATE KEY-----[\s\S]+-----END PRIVATE KEY-----/.test(pem) ? pem : null
}

function jsonFromSecret(value: string | undefined): Record<string, unknown> | null {
  const raw = value?.trim()
  if (!raw) return null
  for (const candidate of [raw, base64Decode(raw)]) {
    const parsed = candidate ? jsonOrNull(candidate) : null
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>
  }
  return null
}

function jsonOrNull(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

/**
 * Reads the provider credentials. APNS_KEY_ID, APNS_TEAM_ID, APNS_PRIVATE_KEY (the .p8, PEM or
 * base64) and the optional APNS_BUNDLE_ID; FCM_SERVICE_ACCOUNT (the Firebase service account JSON,
 * raw or base64). A provider with a missing secret is off; one with a malformed secret is off and
 * named in `problems` (names only, never values).
 */
export function pushConfigFromEnv(get: (name: string) => string | undefined): PushConfig {
  const problems: string[] = []
  let apns: ApnsConfig | null = null
  const keyId = text(get('APNS_KEY_ID'))
  const teamId = text(get('APNS_TEAM_ID'))
  const apnsKey = get('APNS_PRIVATE_KEY')
  if (keyId || teamId || apnsKey) {
    const privateKeyPem = pemFromSecret(apnsKey)
    if (!keyId || !/^[A-Z0-9]{10}$/.test(keyId)) problems.push('APNS_KEY_ID')
    if (!teamId || !/^[A-Z0-9]{10}$/.test(teamId)) problems.push('APNS_TEAM_ID')
    if (!privateKeyPem) problems.push('APNS_PRIVATE_KEY')
    if (keyId && teamId && privateKeyPem && !problems.length) {
      apns = { keyId, teamId, privateKeyPem, bundleId: text(get('APNS_BUNDLE_ID')) ?? DEFAULT_APNS_BUNDLE_ID }
    }
  }
  let fcm: FcmConfig | null = null
  const serviceAccountRaw = get('FCM_SERVICE_ACCOUNT')
  if (serviceAccountRaw?.trim()) {
    const account = jsonFromSecret(serviceAccountRaw)
    const projectId = text(account?.project_id)
    const clientEmail = text(account?.client_email)
    const privateKeyPem = pemFromSecret(typeof account?.private_key === 'string' ? account.private_key : undefined)
    if (projectId && clientEmail && privateKeyPem) {
      fcm = { projectId, clientEmail, privateKeyPem, tokenUri: text(account?.token_uri) ?? GOOGLE_TOKEN_URI }
    } else {
      problems.push('FCM_SERVICE_ACCOUNT')
    }
  }
  return { apns, fcm, problems }
}

/** The platforms push-send can reach with the credentials it has (push_claim_batch p_platforms). */
export function reachablePlatforms(config: PushConfig): PushPlatform[] {
  return [...(config.apns ? ['ios' as const] : []), ...(config.fcm ? ['android' as const] : [])]
}

// ---------------------------------------------------------------------------
// Signing (WebCrypto: Deno and Node share it).

function base64Url(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}

function base64UrlJson(value: unknown): string {
  return base64Url(encoder.encode(JSON.stringify(value)))
}

function pemBody(pem: string): Uint8Array<ArrayBuffer> {
  const body = pem.replace(/-----(BEGIN|END) PRIVATE KEY-----/g, '').replace(/\s+/g, '')
  const binary = atob(body)
  const bytes = new Uint8Array(new ArrayBuffer(binary.length))
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

async function signJwt(header: Record<string, unknown>, claims: Record<string, unknown>, pem: string, alg: 'ES256' | 'RS256'): Promise<string> {
  const unsigned = `${base64UrlJson(header)}.${base64UrlJson(claims)}`
  const key = alg === 'ES256'
    ? await crypto.subtle.importKey('pkcs8', pemBody(pem), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign'])
    : await crypto.subtle.importKey('pkcs8', pemBody(pem), { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign'])
  const signature = alg === 'ES256'
    ? await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, encoder.encode(unsigned))
    : await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, encoder.encode(unsigned))
  return `${unsigned}.${base64Url(new Uint8Array(signature))}`
}

export interface TokenCache {
  apns?: { token: string; issuedAt: number; keyId: string }
  fcm?: { token: string; expiresAt: number; clientEmail: string }
  /** The OAuth exchange in flight: concurrent sends share it instead of starting their own. */
  fcmPending?: Promise<string>
}

/**
 * The APNs provider token (ES256). APNs refuses a token older than 60 minutes and one renewed more
 * often than every 20 (TooManyProviderTokenUpdates). Every run may start in a new isolate, so the
 * issue time is the start of a fixed 40-minute window: all isolates sign the same iat within a
 * window, a new one appears every 40 minutes, and no token in use is older than that.
 */
export async function apnsProviderToken(config: ApnsConfig, nowSec: number, cache: TokenCache = {}): Promise<string> {
  const issuedAt = Math.floor(nowSec / APNS_TOKEN_WINDOW_SECONDS) * APNS_TOKEN_WINDOW_SECONDS
  const cached = cache.apns
  if (cached && cached.keyId === config.keyId && cached.issuedAt === issuedAt) return cached.token
  const token = await signJwt({ alg: 'ES256', kid: config.keyId }, { iss: config.teamId, iat: issuedAt }, config.privateKeyPem, 'ES256')
  cache.apns = { token, issuedAt, keyId: config.keyId }
  return token
}

/** An OAuth access token for FCM HTTP v1 from the service account (RS256 JWT bearer grant). */
export async function fcmAccessToken(config: FcmConfig, fetchImpl: FetchLike, nowSec: number, cache: TokenCache = {}): Promise<string> {
  const cached = cache.fcm
  if (cached && cached.clientEmail === config.clientEmail && cached.expiresAt - 120 > nowSec) return cached.token
  if (cache.fcmPending) return cache.fcmPending
  const pending = (async () => {
    const assertion = await signJwt(
      { alg: 'RS256', typ: 'JWT' },
      { iss: config.clientEmail, scope: FCM_SCOPE, aud: config.tokenUri, iat: nowSec, exp: nowSec + 3600 },
      config.privateKeyPem,
      'RS256',
    )
    const response = await fetchImpl(config.tokenUri, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }).toString(),
      signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
    })
    const body = record(await response.json().catch(() => null))
    const token = text(body.access_token)
    if (!response.ok || !token) throw new Error(`fcm-oauth-${response.status}`)
    const expiresIn = typeof body.expires_in === 'number' ? body.expires_in : 3600
    cache.fcm = { token, expiresAt: nowSec + expiresIn, clientEmail: config.clientEmail }
    return token
  })()
  cache.fcmPending = pending
  try {
    return await pending
  } finally {
    if (cache.fcmPending === pending) delete cache.fcmPending
  }
}

// ---------------------------------------------------------------------------
// Provider requests and answers.

export type DeliveryOutcome =
  | { kind: 'ok' }
  | { kind: 'invalid'; reason: string }
  | { kind: 'retry'; reason: string; refreshAuth?: boolean }
  | { kind: 'error'; reason: string }

export function apnsBody(kind: PushKind, message: PushText, data: Record<string, string>): Record<string, unknown> {
  return {
    aps: {
      alert: { title: message.title, body: message.body },
      sound: 'default',
      'thread-id': categoryOf(kind),
    },
    ...data,
  }
}

export function classifyApns(status: number, body: unknown): DeliveryOutcome {
  if (status === 200) return { kind: 'ok' }
  const reason = text(record(body).reason) ?? `http-${status}`
  if (status === 410) return { kind: 'invalid', reason }
  if (status === 400 && (reason === 'BadDeviceToken' || reason === 'DeviceTokenNotForTopic')) return { kind: 'invalid', reason }
  if (status === 403 && (reason === 'ExpiredProviderToken' || reason === 'InvalidProviderToken')) return { kind: 'retry', reason, refreshAuth: true }
  if (status === 429 || status >= 500) return { kind: 'retry', reason }
  return { kind: 'error', reason }
}

export function fcmBody(kind: PushKind, token: string, message: PushText, data: Record<string, string>, ttlSeconds: number): Record<string, unknown> {
  return {
    message: {
      token,
      notification: { title: message.title, body: message.body },
      data,
      android: {
        priority: categoryOf(kind) === 'invites' ? 'HIGH' : 'NORMAL',
        ttl: `${ttlSeconds}s`,
        notification: { channel_id: ANDROID_CHANNEL_ID, tag: kind },
      },
    },
  }
}

export function classifyFcm(status: number, body: unknown): DeliveryOutcome {
  if (status >= 200 && status < 300) return { kind: 'ok' }
  const error = record(record(body).error)
  const details = Array.isArray(error.details) ? error.details.map(record) : []
  const errorCode = details.map((detail) => text(detail.errorCode)).find(Boolean) ?? text(error.status) ?? `http-${status}`
  const message = text(error.message) ?? ''
  if (errorCode === 'UNREGISTERED' || errorCode === 'SENDER_ID_MISMATCH') return { kind: 'invalid', reason: errorCode }
  if (errorCode === 'INVALID_ARGUMENT' && /registration token/i.test(message)) return { kind: 'invalid', reason: 'INVALID_REGISTRATION' }
  if (status === 401) return { kind: 'retry', reason: errorCode, refreshAuth: true }
  if (status === 429 || status >= 500 || errorCode === 'UNAVAILABLE' || errorCode === 'INTERNAL' || errorCode === 'QUOTA_EXCEEDED') {
    return { kind: 'retry', reason: errorCode }
  }
  return { kind: 'error', reason: errorCode }
}

async function responseBody(response: Response): Promise<unknown> {
  const raw = await response.text().catch(() => '')
  if (!raw) return null
  try {
    return JSON.parse(raw)
  } catch {
    return { reason: raw.slice(0, 120) }
  }
}

export interface DeliveryDeps {
  config: PushConfig
  fetch: FetchLike
  nowMs: number
  cache?: TokenCache
}

async function sendApns(device: ClaimedDevice, kind: PushKind, message: PushText, data: Record<string, string>, deps: DeliveryDeps): Promise<DeliveryOutcome> {
  const config = deps.config.apns
  if (!config) return { kind: 'retry', reason: 'apns-not-configured' }
  const cache = deps.cache ?? {}
  const expiration = Math.floor(deps.nowMs / 1000) + storeSeconds(deps.nowMs)
  const post = async (host: string) => {
    const jwt = await apnsProviderToken(config, Math.floor(deps.nowMs / 1000), cache)
    const response = await deps.fetch(`${host}/3/device/${encodeURIComponent(device.token)}`, {
      method: 'POST',
      headers: {
        authorization: `bearer ${jwt}`,
        'apns-topic': config.bundleId,
        'apns-push-type': 'alert',
        'apns-priority': '10',
        'apns-expiration': String(expiration),
        'content-type': 'application/json',
      },
      body: JSON.stringify(apnsBody(kind, message, data)),
      signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
    })
    return classifyApns(response.status, await responseBody(response))
  }
  try {
    const production = await post(APNS_PRODUCTION)
    if (production.kind === 'retry' && production.refreshAuth) delete cache.apns
    // A development build (Xcode) has a sandbox token: production calls it BadDeviceToken.
    if (production.kind === 'invalid' && production.reason === 'BadDeviceToken') {
      const sandbox = await post(APNS_SANDBOX)
      return sandbox.kind === 'ok' ? sandbox : production
    }
    return production
  } catch (error) {
    return { kind: 'retry', reason: error instanceof Error ? `apns-${error.name}` : 'apns-network' }
  }
}

async function sendFcm(device: ClaimedDevice, kind: PushKind, message: PushText, data: Record<string, string>, deps: DeliveryDeps): Promise<DeliveryOutcome> {
  const config = deps.config.fcm
  if (!config) return { kind: 'retry', reason: 'fcm-not-configured' }
  const cache = deps.cache ?? {}
  try {
    const accessToken = await fcmAccessToken(config, deps.fetch, Math.floor(deps.nowMs / 1000), cache)
    const response = await deps.fetch(`https://fcm.googleapis.com/v1/projects/${encodeURIComponent(config.projectId)}/messages:send`, {
      method: 'POST',
      headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' },
      body: JSON.stringify(fcmBody(kind, device.token, message, data, storeSeconds(deps.nowMs))),
      signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
    })
    const outcome = classifyFcm(response.status, await responseBody(response))
    if (outcome.kind === 'retry' && outcome.refreshAuth) delete cache.fcm
    return outcome
  } catch (error) {
    return { kind: 'retry', reason: error instanceof Error ? `fcm-${error.message.slice(0, 60)}` : 'fcm-network' }
  }
}

/** Reads one row of push_claim_batch. Null for a row the code cannot send (reported as failed). */
export function claimedPushFromRow(value: unknown): ClaimedPush | null {
  const row = record(value)
  const outboxId = typeof row.outbox_id === 'number' ? row.outbox_id : Number(row.outbox_id)
  if (!Number.isSafeInteger(outboxId) || outboxId <= 0 || !isPushKind(row.kind)) return null
  const devices = (Array.isArray(row.devices) ? row.devices : []).flatMap((item) => {
    const device = record(item)
    const id = text(device.id)
    const token = text(device.token)
    const platform: PushPlatform | null = device.platform === 'ios' || device.platform === 'android' ? device.platform : null
    return id && token && platform ? [{ id, token, platform, locale: isLocale(device.locale) ? device.locale : 'pt' as const }] : []
  })
  return { outboxId, kind: row.kind, payload: record(row.payload), devices }
}

async function mapPool<T, R>(items: T[], limit: number, run: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length)
  let next = 0
  const worker = async () => {
    while (next < items.length) {
      const index = next++
      results[index] = await run(items[index])
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  return results
}

/** Sends every claimed push to its devices and returns the push_finish report. Never throws. */
export async function deliverClaimed(pushes: ClaimedPush[], deps: DeliveryDeps, concurrency = 8): Promise<PushResult[]> {
  const cache = deps.cache ?? {}
  const shared: DeliveryDeps = { ...deps, cache }
  const jobs = pushes.flatMap((push) => push.devices.map((device) => ({ push, device })))
  const outcomes = await mapPool(jobs, concurrency, async ({ push, device }) => {
    const message = pushText(push.kind, push.payload, device.locale)
    const data = pushData(push.kind, push.payload)
    const outcome = device.platform === 'ios'
      ? await sendApns(device, push.kind, message, data, shared)
      : await sendFcm(device, push.kind, message, data, shared)
    return { push, device, outcome }
  })
  return pushes.map((push) => {
    const mine = outcomes.filter((entry) => entry.push === push)
    const sent = mine.filter((entry) => entry.outcome.kind === 'ok').length
    const failures = mine.filter((entry) => entry.outcome.kind !== 'ok')
    const invalid = failures.flatMap(({ device, outcome }) => outcome.kind === 'invalid' ? [{ device: device.id, reason: outcome.reason }] : [])
    const retry = sent === 0 && failures.some(({ outcome }) => outcome.kind === 'retry')
    const firstReason = failures.map(({ outcome }) => outcome.kind === 'ok' ? null : outcome.reason).find(Boolean) ?? null
    return {
      id: push.outboxId,
      sent,
      failed: failures.length,
      retry,
      reason: sent > 0 ? null : (mine.length === 0 ? 'no_device' : firstReason),
      invalid,
    }
  })
}
