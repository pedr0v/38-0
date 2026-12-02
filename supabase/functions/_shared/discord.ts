import { membershipOf } from './membership.ts'

export const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-cron-secret',
}

export const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })

export type Row = Record<string, unknown>

const DISCORD_API = 'https://discord.com/api/v10'
const encoder = new TextEncoder()
const decoder = new TextDecoder()

export function record(v: unknown): Row {
  return v && typeof v === 'object' ? v as Row : {}
}

export function text(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? v.trim() : null
}

export function requiredEnv(name: string): string {
  const value = Deno.env.get(name)
  if (!value) throw new Error(`missing-${name.toLowerCase().replaceAll('_', '-')}`)
  return value
}

export function edgeFunctionUrl(name: string): string {
  return `${requiredEnv('SUPABASE_URL').replace(/\/+$/, '')}/functions/v1/${name}`
}

export function isMember(profile: Row, now = Date.now()): boolean {
  return membershipOf(profile, now).active
}

export function siteRedirect(discord: 'linked' | 'error', reason?: string): Response {
  const url = new URL(requiredEnv('SITE_URL'))
  url.searchParams.set('discord', discord)
  if (reason) url.searchParams.set('reason', reason)
  return new Response(null, { status: 302, headers: { ...cors, Location: url.toString() } })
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

export function timingSafeEqual(a: string, b: string): boolean {
  const left = encoder.encode(a)
  const right = encoder.encode(b)
  let diff = left.length ^ right.length
  const length = Math.max(left.length, right.length)
  for (let i = 0; i < length; i++) diff |= (left[i] ?? 0) ^ (right[i] ?? 0)
  return diff === 0
}

export async function signDiscordState(userId: string, secret: string, ttlMs = 10 * 60 * 1000): Promise<string> {
  const payload = base64UrlText(JSON.stringify({ userId, exp: Date.now() + ttlMs }))
  const signature = base64Url(await hmac(secret, payload))
  return `${payload}.${signature}`
}

export async function verifyDiscordState(state: string, secret: string, now = Date.now()): Promise<{ userId: string }> {
  const [payload, signature, extra] = state.split('.')
  if (!payload || !signature || extra !== undefined) throw new Error('invalid-state')
  const expected = base64Url(await hmac(secret, payload))
  if (!timingSafeEqual(signature, expected)) throw new Error('invalid-state')
  let decoded: Row
  try {
    decoded = record(JSON.parse(decoder.decode(fromBase64Url(payload))))
  } catch {
    throw new Error('invalid-state')
  }
  const userId = text(decoded.userId)
  const exp = typeof decoded.exp === 'number' ? decoded.exp : 0
  if (!userId || !exp) throw new Error('invalid-state')
  if (exp <= now) throw new Error('expired-state')
  return { userId }
}

export function isServiceRoleRequest(req: Request, serviceRole: string): boolean {
  if (!serviceRole) return false
  const authorization = req.headers.get('Authorization') ?? ''
  const bearer = authorization.match(/^Bearer\s+(.+)$/i)?.[1]
  return (
    (bearer !== undefined && timingSafeEqual(bearer, serviceRole)) ||
    timingSafeEqual(req.headers.get('apikey') ?? '', serviceRole)
  )
}

export function isCronAuthorizedRequest(req: Request): boolean {
  const cronSecret = Deno.env.get('DISCORD_CRON_SECRET') ?? ''
  if (cronSecret && timingSafeEqual(req.headers.get('x-cron-secret') ?? '', cronSecret)) return true

  const serviceRole = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
  return isServiceRoleRequest(req, serviceRole)
}

export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

const DISCORD_FETCH_TIMEOUT_MS = 7_000
const DISCORD_MAX_ATTEMPTS = 3
const DISCORD_MAX_RETRY_AFTER_MS = 4_000

export type DiscordRequestOptions = { deadlineMs?: number }

function deadlineExceeded(deadlineMs: number | undefined): boolean {
  return deadlineMs !== undefined && Date.now() >= deadlineMs
}

async function responsePayload(res: Response): Promise<unknown> {
  const raw = await res.text()
  if (!raw) return null
  try {
    return JSON.parse(raw)
  } catch {
    return raw
  }
}

function providerError(data: unknown): string {
  if (typeof data === 'string' && data.trim()) return data
  const row = record(data)
  return text(row.message) ?? text(row.error) ?? JSON.stringify(data)
}

export async function discordBot(
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
  path: string,
  body?: unknown,
  options: DiscordRequestOptions = {},
): Promise<
  { ok: true; status: number; data: unknown }
  | { ok: false; status: number; data: unknown; error: string; deadlineExceeded?: boolean }
> {
  const token = requiredEnv('DISCORD_BOT_TOKEN')
  for (let attempt = 0; attempt < DISCORD_MAX_ATTEMPTS; attempt++) {
    if (deadlineExceeded(options.deadlineMs)) {
      return { ok: false, status: 0, data: null, error: 'deadline-exceeded', deadlineExceeded: true }
    }
    const remainingMs = options.deadlineMs === undefined
      ? DISCORD_FETCH_TIMEOUT_MS
      : Math.max(1, options.deadlineMs - Date.now())
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), Math.min(DISCORD_FETCH_TIMEOUT_MS, remainingMs))
    let res: Response
    let data: unknown
    try {
      res = await fetch(`${DISCORD_API}${path}`, {
        method,
        headers: {
          Authorization: `Bot ${token}`,
          'Content-Type': 'application/json',
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal,
      })
      data = res.status === 204 ? null : await responsePayload(res)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      const outOfTime = deadlineExceeded(options.deadlineMs)
      return {
        ok: false,
        status: 0,
        data: null,
        error: outOfTime ? 'deadline-exceeded' : controller.signal.aborted ? 'timeout' : message,
        deadlineExceeded: outOfTime || undefined,
      }
    } finally {
      clearTimeout(timeout)
    }
    if (res.status === 429) {
      const retryAfter = typeof record(data).retry_after === 'number' ? Number(record(data).retry_after) : 1
      const desiredSleepMs = Math.min(DISCORD_MAX_RETRY_AFTER_MS, Math.max(250, Math.ceil(retryAfter * 1000))) + 250
      const remainingSleepMs = options.deadlineMs === undefined
        ? desiredSleepMs
        : Math.max(0, options.deadlineMs - Date.now())
      if (remainingSleepMs <= 0) {
        return { ok: false, status: 0, data: null, error: 'deadline-exceeded', deadlineExceeded: true }
      }
      await sleep(Math.min(desiredSleepMs, remainingSleepMs))
      if (deadlineExceeded(options.deadlineMs)) {
        return { ok: false, status: 0, data: null, error: 'deadline-exceeded', deadlineExceeded: true }
      }
      continue
    }
    if (!res.ok) return { ok: false, status: res.status, data, error: providerError(data) }
    return { ok: true, status: res.status, data }
  }
  return { ok: false, status: 429, data: null, error: 'rate-limited' }
}

const MARKER_RECENT_MESSAGE_LIMIT = 100
const MARKER_RECHECK_DELAY_MS = 750

async function hasRecentBotMessage(channelId: string, marker: string): Promise<boolean> {
  const result = await discordBot('GET', `/channels/${channelId}/messages?limit=${MARKER_RECENT_MESSAGE_LIMIT}`)
  if (!result.ok) throw new Error(`discord-idempotency-check-failed: ${result.status} ${result.error}`)
  const messages = Array.isArray(result.data) ? result.data : []
  return messages.some((message) => {
    const author = record(record(message).author)
    return author.bot === true && JSON.stringify(message).includes(marker)
  })
}

// Scheduled posts carry a marker. pg_net can deliver the same request more than once, so the caller
// looks for the marker in the recent bot messages before it posts. The second look, after a short
// delay, finds a post from a duplicate request that started a moment earlier.
export async function hasPostedMarker(channelId: string, marker: string): Promise<boolean> {
  if (await hasRecentBotMessage(channelId, marker)) return true
  await sleep(MARKER_RECHECK_DELAY_MS)
  return await hasRecentBotMessage(channelId, marker)
}

const IMMEDIATE_OUTBOX_BUDGET_MS = 8_000
// The DB stamps next_attempt_at with its own now(); a slightly lagging edge clock must not make a
// just-queued row invisible to the immediate attempt. 2s never steals a 5-minute processing lease.
const OUTBOX_CLOCK_SKEW_TOLERANCE_MS = 2_000

interface OutboxResult<T> {
  data: T | null
  error: { code?: string; message?: string } | null
}

interface OutboxFilter extends PromiseLike<OutboxResult<Row[]>> {
  eq: (column: string, value: unknown) => OutboxFilter
  in: (column: string, values: unknown[]) => OutboxFilter
  lte: (column: string, value: unknown) => OutboxFilter
  select: (columns?: string) => OutboxFilter
  maybeSingle: () => PromiseLike<OutboxResult<Row>>
}

export interface DiscordOutboxClient {
  from: (table: string) => {
    select: (columns?: string) => OutboxFilter
    update: (row: Row) => OutboxFilter
  }
}

export function asDiscordOutboxClient(client: unknown): DiscordOutboxClient {
  return client as DiscordOutboxClient
}

// Best-effort immediate delivery of ONE queued discord_role_outbox entry, used right after
// relink_discord_account so a member gets the role at link time instead of waiting for the
// discord-revalidate cron. It mirrors the revalidate worker's protocol exactly — same conditional
// claim (status/generation/next_attempt_at lease), same stale-generation compensation, same
// settle predicate — so the cron can always take over or compensate whatever this attempt leaves
// behind. Never throws: any failure simply leaves the row for the cron.
export async function processDiscordRoleOutboxEntryNow(
  client: DiscordOutboxClient,
  discordId: string,
  budgetMs = IMMEDIATE_OUTBOX_BUDGET_MS,
): Promise<boolean> {
  try {
    const deadlineMs = Date.now() + budgetMs
    const cutoff = new Date(Date.now() + OUTBOX_CLOCK_SKEW_TOLERANCE_MS).toISOString()
    const { data: raw, error } = await client.from('discord_role_outbox')
      .select('id,discord_id,action,generation,attempts')
      .eq('discord_id', discordId)
      .in('status', ['pending', 'failed', 'processing'])
      .lte('next_attempt_at', cutoff)
      .maybeSingle()
    if (error || !raw) return false
    const row = record(raw)
    const id = text(row.id)
    const action = row.action === 'add' ? 'add' : row.action === 'remove' ? 'remove' : null
    if (!id || !action) return false
    const generation = typeof row.generation === 'number' ? row.generation : 1
    const priorAttempts = typeof row.attempts === 'number' ? row.attempts : 0
    const attempts = priorAttempts + 1
    const claimedAt = new Date().toISOString()
    const leaseUntil = new Date(Date.now() + 5 * 60_000).toISOString()
    const { data: claimed, error: claimError } = await client.from('discord_role_outbox')
      .update({ status: 'processing', attempts, next_attempt_at: leaseUntil, updated_at: claimedAt })
      .eq('id', id)
      .eq('action', action)
      .eq('generation', generation)
      .in('status', ['pending', 'failed', 'processing'])
      .lte('next_attempt_at', cutoff)
      .select('id')
      .maybeSingle()
    if (claimError || !claimed) return false
    const result = await setDiscordMemberRole(discordId, action === 'add', { deadlineMs })
    const { data: current, error: currentError } = await client.from('discord_role_outbox')
      .select('action,generation,status')
      .eq('id', id)
      .maybeSingle()
    // Can't verify the generation: leave the row leased as 'processing'; the cron reclaims it
    // after the five-minute lease and the role call itself is idempotent.
    if (currentError) return false
    const latest = record(current)
    const latestAction = latest.action === 'add' ? 'add' : latest.action === 'remove' ? 'remove' : null
    const latestGeneration = typeof latest.generation === 'number' ? latest.generation : generation
    if (latestAction && (latestAction !== action || latestGeneration !== generation)) {
      // Same compensation rule as discord-revalidate: this provider call raced a newer desired
      // generation, so requeue a generation newer than both and let the cron settle the newest intent.
      await client.from('discord_role_outbox').update({
        generation: latestGeneration + 1,
        status: 'pending', attempts: 0, next_attempt_at: new Date().toISOString(),
        last_error: null, updated_at: new Date().toISOString(),
      }).eq('id', id).eq('action', latestAction).eq('generation', latestGeneration)
      return false
    }
    if (result.deadlineExceeded) {
      await client.from('discord_role_outbox').update({
        status: 'pending', attempts: priorAttempts, next_attempt_at: new Date().toISOString(),
        last_error: null, updated_at: new Date().toISOString(),
      }).eq('id', id).eq('action', action).eq('generation', generation)
        .eq('status', 'processing').eq('attempts', attempts)
      return false
    }
    const retryMinutes = Math.min(24 * 60, 2 ** Math.min(attempts, 10))
    await client.from('discord_role_outbox').update({
      status: result.ok ? 'sent' : 'failed',
      next_attempt_at: new Date(Date.now() + (result.ok ? 0 : retryMinutes * 60_000)).toISOString(),
      last_error: result.ok ? null : `${result.status ?? 'error'}:${result.error ?? 'discord-error'}`.slice(0, 500),
      updated_at: new Date().toISOString(),
    }).eq('id', id).eq('action', action).eq('generation', generation)
      .eq('status', 'processing').eq('attempts', attempts)
    return result.ok
  } catch (error) {
    console.warn('[discord] immediate role outbox delivery failed; discord-revalidate will retry', String(error))
    return false
  }
}

export async function setDiscordMemberRole(
  discordId: string,
  shouldHaveRole: boolean,
  options: DiscordRequestOptions = {},
): Promise<{
  ok: boolean
  missingMember: boolean
  status?: number
  error?: string
  deadlineExceeded?: boolean
}> {
  const guildId = requiredEnv('DISCORD_GUILD_ID')
  const roleId = requiredEnv('DISCORD_MEMBER_ROLE_ID')
  const method = shouldHaveRole ? 'PUT' : 'DELETE'
  const result = await discordBot(method, `/guilds/${guildId}/members/${discordId}/roles/${roleId}`, undefined, options)
  if (result.ok) return { ok: true, missingMember: false, status: result.status }
  if (result.status === 404) return { ok: true, missingMember: true, status: result.status }
  return {
    ok: false,
    missingMember: false,
    status: result.status,
    error: result.error,
    deadlineExceeded: result.deadlineExceeded,
  }
}
