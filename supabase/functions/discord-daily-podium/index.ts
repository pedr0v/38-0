// Scheduled Discord podium post for the just-finished Daily Challenge.
// Invoke with a valid Supabase gateway JWT plus x-cron-secret.
//
// Deploy: `supabase functions deploy discord-daily-podium`.
// Secrets needed: DISCORD_BOT_TOKEN, DISCORD_PODIUM_CHANNEL_ID, DISCORD_CRON_SECRET.
import { createClient, type SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.108.2'
import {
  cors,
  discordBot,
  hasPostedMarker,
  isCronAuthorizedRequest,
  json,
  record,
  requiredEnv,
  text,
} from '../_shared/discord.ts'
import { withSentry } from '../_shared/sentry.ts'

const TABLE = 'daily_challenge_scores'
const SITE_URL = 'https://38zero.com.br'
const SP_TIME_ZONE = 'America/Sao_Paulo'
const DAY_MS = 24 * 3_600_000
const MARKER_PREFIX = 'podio-desafio-do-dia'

const POOL_ORDER = ['br', 'en', 'wc', 'lib', 'ch', 'euro', 'season', 'sbr', 'sen'] as const
const POOL_LABELS: Record<string, string> = {
  br: 'Brasil',
  en: 'Inglaterra',
  wc: 'Copa do Mundo',
  lib: 'Libertadores',
  ch: 'Champions',
  euro: 'Eurocopa',
  season: 'Temporadas',
  sbr: 'Temporada Brasileira',
  sen: 'Temporada Inglesa',
}

const MEDALS = ['🥇', '🥈', '🥉'] as const
const spDateFormat = new Intl.DateTimeFormat('en-US', {
  timeZone: SP_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

interface DailyScoreRow {
  challenge_date: string
  challenge_key: string
  pool: string
  daily_number: number
  display_name: string
  points: number
  goal_difference: number
  wins: number
  draws: number
  losses: number
  won_title: boolean
  is_perfect: boolean
  final_position: number | null
  is_member: boolean
  created_at: string
}

interface PoolPodium {
  pool: string
  rows: DailyScoreRow[]
}

interface SupabaseReader {
  from: SupabaseClient['from']
}

function numberValue(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function nullableNumberValue(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function rowFromUnknown(value: unknown): DailyScoreRow {
  const row = record(value)
  return {
    challenge_date: text(row.challenge_date) ?? '',
    challenge_key: text(row.challenge_key) ?? '',
    pool: text(row.pool) ?? '',
    daily_number: numberValue(row.daily_number),
    display_name: text(row.display_name) ?? 'Jogador',
    points: numberValue(row.points),
    goal_difference: numberValue(row.goal_difference),
    wins: numberValue(row.wins),
    draws: numberValue(row.draws),
    losses: numberValue(row.losses),
    won_title: row.won_title === true,
    is_perfect: row.is_perfect === true,
    final_position: nullableNumberValue(row.final_position),
    is_member: row.is_member === true,
    created_at: text(row.created_at) ?? '',
  }
}

function compareRows(a: DailyScoreRow, b: DailyScoreRow): number {
  const positionA = a.final_position ?? Number.POSITIVE_INFINITY
  const positionB = b.final_position ?? Number.POSITIVE_INFINITY
  return (
    b.points - a.points ||
    b.goal_difference - a.goal_difference ||
    b.wins - a.wins ||
    Number(b.won_title) - Number(a.won_title) ||
    Number(b.is_perfect) - Number(a.is_perfect) ||
    positionA - positionB ||
    a.losses - b.losses ||
    a.draws - b.draws ||
    a.created_at.localeCompare(b.created_at) ||
    a.display_name.localeCompare(b.display_name)
  )
}

function currentSpDateParts(now: Date): { year: number; month: number; day: number } {
  const parts = spDateFormat.formatToParts(now)
  const value = (type: string) => {
    const part = parts.find((entry) => entry.type === type)
    if (!part) throw new Error(`missing-${type}-date-part`)
    return Number(part.value)
  }
  return { year: value('year'), month: value('month'), day: value('day') }
}

function yesterdayChallengeDate(now = new Date()): string {
  const current = currentSpDateParts(now)
  const yesterdayUtc = Date.UTC(current.year, current.month - 1, current.day) - DAY_MS
  return new Date(yesterdayUtc).toISOString().slice(0, 10)
}

function formatDatePtBr(isoDate: string): string {
  const [year, month, day] = isoDate.split('-').map(Number)
  return new Intl.DateTimeFormat('pt-BR', { timeZone: 'UTC' }).format(new Date(Date.UTC(year, month - 1, day)))
}

function markerForDate(challengeDate: string): string {
  return `${MARKER_PREFIX}:${challengeDate}`
}

function signed(value: number): string {
  return value > 0 ? `+${value}` : String(value)
}

function pointsLabel(points: number): string {
  return points === 1 ? '1 pt' : `${points} pts`
}

function safeDiscordText(value: string): string {
  const zeroWidthSpace = String.fromCharCode(8203)
  return value
    .normalize('NFC')
    .replace(/([\\*_`~|>])/g, '\\$1')
    .replaceAll('@', `@${zeroWidthSpace}`)
}

function podiumLine(row: DailyScoreRow, index: number): string {
  const crown = row.is_member ? ' 👑' : ''
  const recordLabel = `${row.wins}V/${row.draws}E/${row.losses}D`
  return `${MEDALS[index]} **${safeDiscordText(row.display_name)}${crown}** - ${pointsLabel(row.points)} · saldo ${signed(row.goal_difference)} · ${recordLabel}`
}

function challengeNumberLabel(rows: DailyScoreRow[]): string {
  const numbers = new Set(rows.map((row) => row.daily_number).filter((n) => Number.isInteger(n) && n > 0))
  return numbers.size === 1 ? ` #${[...numbers][0]}` : ''
}

function buildMessage(challengeDate: string, podiums: PoolPodium[]) {
  const rows = podiums.flatMap((podium) => podium.rows)
  const dateLabel = formatDatePtBr(challengeDate)
  const numberLabel = challengeNumberLabel(rows)
  const marker = markerForDate(challengeDate)
  const title = `Pódio final do Desafio do Dia${numberLabel} - ${dateLabel}`
  return {
    content: `🏆 **${title}**`,
    embeds: [{
      title,
      description: [
        `Fechou o desafio de ${dateLabel}.`,
        `Ranking completo: ${SITE_URL}`,
      ].join('\n'),
      color: 0xf1c40f,
      fields: podiums.map((podium) => ({
        name: POOL_LABELS[podium.pool] ?? podium.pool,
        value: podium.rows.map(podiumLine).join('\n'),
      })),
      footer: { text: marker },
      timestamp: new Date().toISOString(),
    }],
    allowed_mentions: { parse: [] },
  }
}

async function topRowsForPool(admin: SupabaseReader, challengeDate: string, pool: string): Promise<DailyScoreRow[]> {
  const { data, error } = await admin
    .from(TABLE)
    .select([
      'challenge_date',
      'challenge_key',
      'pool',
      'daily_number',
      'display_name',
      'points',
      'goal_difference',
      'wins',
      'draws',
      'losses',
      'won_title',
      'is_perfect',
      'final_position',
      'is_member',
      'created_at',
    ].join(','))
    .eq('challenge_date', challengeDate)
    .eq('pool', pool)
    .order('points', { ascending: false })
    .order('goal_difference', { ascending: false })
    .order('wins', { ascending: false })
    .order('won_title', { ascending: false })
    .order('is_perfect', { ascending: false })
    .order('final_position', { ascending: true, nullsFirst: false })
    .order('losses', { ascending: true })
    .order('draws', { ascending: true })
    .order('created_at', { ascending: true })
    .range(0, 2)

  if (error) throw new Error(error.message)
  const rows = Array.isArray(data) ? data.map(rowFromUnknown) : []
  return rows.sort(compareRows).slice(0, 3)
}

Deno.serve(withSentry('discord-daily-podium', async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  try {
    if (!isCronAuthorizedRequest(req)) return json({ ok: false, error: 'unauthorized' }, 401)
    const serviceRole = requiredEnv('SUPABASE_SERVICE_ROLE_KEY')

    const channelId = requiredEnv('DISCORD_PODIUM_CHANNEL_ID')
    const challengeDate = yesterdayChallengeDate()
    const marker = markerForDate(challengeDate)
    const admin = createClient(
      requiredEnv('SUPABASE_URL'),
      serviceRole,
      { auth: { persistSession: false } },
    )

    const podiums: PoolPodium[] = []
    for (const pool of POOL_ORDER) {
      const rows = await topRowsForPool(admin, challengeDate, pool)
      if (rows.length) podiums.push({ pool, rows })
    }

    if (!podiums.length) {
      return json({ ok: true, skipped: true, reason: 'no-scores', challengeDate })
    }

    if (await hasPostedMarker(channelId, marker)) {
      return json({ ok: true, skipped: true, reason: 'already-posted', challengeDate })
    }

    const posted = await discordBot('POST', `/channels/${channelId}/messages`, buildMessage(challengeDate, podiums))
    if (!posted.ok) throw new Error(`discord-post-failed: ${posted.status} ${posted.error}`)
    const messageId = text(record(posted.data).id)

    return json({
      ok: true,
      posted: true,
      challengeDate,
      pools: podiums.map((podium) => podium.pool),
      messageId,
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    console.error('[discord-daily-podium]', message)
    return json({ ok: false, error: message }, 500)
  }
}))
