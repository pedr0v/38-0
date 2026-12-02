// Weekly growth loop report: the row parser and the Discord message.
// public.growth_weekly_report (supabase/migrations/0123_growth_weekly.sql) supplies the rows.
// docs/painel-do-loop.md explains each column.

export const GROWTH_REPORT_WEEKS = 8
export const GROWTH_MARKER_PREFIX = 'growth-weekly'

const DISCORD_CONTENT_LIMIT = 2000
// The message tries the first limit. It uses a smaller limit when Discord would reject the length.
const BREAKDOWN_LIMITS = [8, 5, 0] as const
// The longest plan key today has 36 characters. A longer key loses its middle, not its end.
const KEY_MAX = 30
const DAY_MS = 86_400_000
const EMPTY = '—'

export type CountMap = Record<string, number>

// TODO L1/L5: the report also returns share_links_created, share_link_opens, referral_accounts and
// referral_members. They stay 0 until the share_links and referrals tables exist. Add them here then.
export interface GrowthWeekRow {
  week_start: string
  new_accounts: number
  new_members: number
  approved_payments: number
  approved_brl: number
  approved_by_plan: CountMap
  cta_users: number
  cta_by_source: CountMap
  multiplayer_humans: number
  multiplayer_rooms: number
  daily_submitters: number
  friendships_accepted: number
  gifts: number
  emails_sent: number
  emails_visited: number
  emails_converted: number
  pix_expired_no_renewal: number
  // A snapshot of now. The report fills it on the most recent week only.
  presence_7d: number | null
}

type CountKey = Exclude<keyof GrowthWeekRow, 'week_start' | 'approved_by_plan' | 'cta_by_source'>
type BreakdownKey = 'approved_by_plan' | 'cta_by_source'

interface Metric {
  label: string
  key: CountKey
  money?: true
  breakdown?: BreakdownKey
}

const METRICS: readonly Metric[] = [
  { label: 'Contas novas', key: 'new_accounts' },
  { label: 'Membros novos', key: 'new_members' },
  { label: 'Pagamentos aprovados', key: 'approved_payments', breakdown: 'approved_by_plan' },
  { label: 'Receita aprovada (R$)', key: 'approved_brl', money: true },
  { label: 'CTA de membro (pessoas)', key: 'cta_users', breakdown: 'cta_by_source' },
  { label: 'Multiplayer: jogadores', key: 'multiplayer_humans' },
  { label: 'Multiplayer: salas 2+', key: 'multiplayer_rooms' },
  { label: 'Desafio do Dia', key: 'daily_submitters' },
  { label: 'Amizades aceitas', key: 'friendships_accepted' },
  { label: 'Presentes', key: 'gifts' },
  { label: 'E-mails enviados', key: 'emails_sent' },
  { label: 'E-mails com visita', key: 'emails_visited' },
  { label: 'E-mails convertidos', key: 'emails_converted' },
  { label: 'PIX vencido sem renovar', key: 'pix_expired_no_renewal' },
  { label: 'Presença 7 dias', key: 'presence_7d' },
]

// approved_by_plan lists every plan, so a missing plan means 0. cta_by_source lists only the top
// 8 sources, so a missing source has an unknown count.
const TOP_ONLY_BREAKDOWNS: ReadonlySet<BreakdownKey> = new Set(['cta_by_source'])

const COUNT_KEYS: readonly CountKey[] = [
  'new_accounts',
  'new_members',
  'approved_payments',
  'approved_brl',
  'cta_users',
  'multiplayer_humans',
  'multiplayer_rooms',
  'daily_submitters',
  'friendships_accepted',
  'gifts',
  'emails_sent',
  'emails_visited',
  'emails_converted',
  'pix_expired_no_renewal',
]

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

// PostgREST sends bigint and numeric values as JSON numbers. The parser also accepts a numeric string.
function numberOrNull(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
}

function countMap(value: unknown): CountMap {
  const counts: CountMap = {}
  for (const [key, raw] of Object.entries(asRecord(value))) {
    const count = numberOrNull(raw)
    if (count !== null) counts[key] = count
  }
  return counts
}

export function growthWeekRows(data: unknown): GrowthWeekRow[] {
  if (!Array.isArray(data)) throw new Error('invalid-growth-report')
  return data.map((value) => {
    const raw = asRecord(value)
    const weekStart = typeof raw.week_start === 'string' ? raw.week_start : ''
    if (!/^\d{4}-\d{2}-\d{2}$/.test(weekStart)) throw new Error('invalid-growth-report-week')
    const row = {
      week_start: weekStart,
      approved_by_plan: countMap(raw.approved_by_plan),
      cta_by_source: countMap(raw.cta_by_source),
      presence_7d: numberOrNull(raw.presence_7d),
    } as GrowthWeekRow
    for (const key of COUNT_KEYS) row[key] = numberOrNull(raw[key]) ?? 0
    return row
  }).sort((a, b) => b.week_start.localeCompare(a.week_start))
}

export function growthWeeklyMarker(weekStart: string): string {
  return `${GROWTH_MARKER_PREFIX}:${weekStart}`
}

function groupThousands(digits: string): string {
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, '.')
}

// These formatters write pt-BR digits without Intl, so Deno and Node give the same output.
export function formatCount(value: number | null): string {
  if (value === null) return EMPTY
  const rounded = Math.round(value)
  return `${rounded < 0 ? '-' : ''}${groupThousands(String(Math.abs(rounded)))}`
}

export function formatBrl(value: number | null): string {
  if (value === null) return EMPTY
  const [whole, cents] = Math.abs(value).toFixed(2).split('.')
  return `${value < 0 ? '-' : ''}${groupThousands(whole)},${cents}`
}

// The change from the previous week in whole percent. 'novo' means the previous week had 0.
export function percentChange(current: number | null, previous: number | null): string {
  if (current === null || previous === null) return EMPTY
  if (previous === 0) return current === 0 ? '0%' : 'novo'
  const change = Math.round(((current - previous) / previous) * 100)
  return change > 0 ? `+${change}%` : `${change}%`
}

function dayMonth(time: number): string {
  const date = new Date(time)
  const day = String(date.getUTCDate()).padStart(2, '0')
  const month = String(date.getUTCMonth() + 1).padStart(2, '0')
  return `${day}/${month}`
}

function weekStartTime(weekStart: string): number {
  return Date.parse(`${weekStart}T00:00:00Z`)
}

function weekRange(weekStart: string): string {
  const start = weekStartTime(weekStart)
  return `${dayMonth(start)} a ${dayMonth(start + 6 * DAY_MS)}`
}

// Breakdown keys come from the database. A CTA source is client text, so only plain ASCII stays.
// This keeps the key inside the code block and away from Discord mentions.
function tableKey(key: string): string {
  const safe = key.replace(/[^A-Za-z0-9_.:-]/g, '_') || '(vazio)'
  if (safe.length <= KEY_MAX) return `  ${safe}`
  const head = Math.ceil((KEY_MAX - 1) / 2)
  const tail = KEY_MAX - 1 - head
  return `  ${safe.slice(0, head)}…${safe.slice(-tail)}`
}

interface TableRow {
  label: string
  current: string
  previous: string
  change: string
}

function metricRow(metric: Metric, current: GrowthWeekRow, previous: GrowthWeekRow | null): TableRow {
  const now = current[metric.key]
  const before = previous ? previous[metric.key] : null
  const format = metric.money ? formatBrl : formatCount
  return {
    label: metric.label,
    current: format(now),
    previous: format(before),
    change: percentChange(now, before),
  }
}

function breakdownRows(
  key: BreakdownKey,
  current: GrowthWeekRow,
  previous: GrowthWeekRow | null,
  limit: number,
): TableRow[] {
  if (limit <= 0) return []
  const topOnly = TOP_ONLY_BREAKDOWNS.has(key)
  const now = current[key]
  const before = previous ? previous[key] : null
  const names = new Set(Object.keys(now))
  if (before && !topOnly) Object.keys(before).forEach((name) => names.add(name))
  const valueBefore = (name: string): number | null => {
    if (!before) return null
    if (name in before) return before[name]
    return topOnly ? null : 0
  }
  return [...names]
    .map((name) => ({ name, now: now[name] ?? 0, before: valueBefore(name) }))
    .sort((a, b) => b.now - a.now || (b.before ?? -1) - (a.before ?? -1) || a.name.localeCompare(b.name))
    .slice(0, limit)
    .map((entry) => ({
      label: tableKey(entry.name),
      current: formatCount(entry.now),
      previous: formatCount(entry.before),
      change: percentChange(entry.now, entry.before),
    }))
}

function renderTable(rows: TableRow[]): string {
  const width = (pick: (row: TableRow) => string) => Math.max(...rows.map((row) => pick(row).length))
  const labelWidth = width((row) => row.label)
  const currentWidth = width((row) => row.current)
  const previousWidth = width((row) => row.previous)
  const changeWidth = width((row) => row.change)
  return rows.map((row) => [
    row.label.padEnd(labelWidth),
    row.current.padStart(currentWidth),
    row.previous.padStart(previousWidth),
    row.change.padStart(changeWidth),
  ].join('  ')).join('\n')
}

function renderContent(current: GrowthWeekRow, previous: GrowthWeekRow | null, limit: number): string {
  const year = current.week_start.slice(0, 4)
  const header: TableRow = {
    label: '',
    current: dayMonth(weekStartTime(current.week_start)),
    previous: previous ? dayMonth(weekStartTime(previous.week_start)) : EMPTY,
    change: 'Δ',
  }
  const rows = [header]
  for (const metric of METRICS) {
    rows.push(metricRow(metric, current, previous))
    if (metric.breakdown) rows.push(...breakdownRows(metric.breakdown, current, previous, limit))
  }
  const comparison = previous ? ` · Δ sobre ${weekRange(previous.week_start)}` : ''
  return [
    `📊 **Painel do loop · semana de ${weekRange(current.week_start)}/${year}**${comparison}`,
    '```',
    renderTable(rows),
    '```',
    `-# ${growthWeeklyMarker(current.week_start)}`,
  ].join('\n')
}

export interface GrowthWeeklyMessage {
  weekStart: string
  marker: string
  payload: { content: string; allowed_mentions: { parse: string[] } }
}

// rows[0] is the most recent complete week. rows[1], when present, is the week before it.
export function buildGrowthWeeklyMessage(rows: readonly GrowthWeekRow[]): GrowthWeeklyMessage {
  const current = rows[0]
  if (!current) throw new Error('growth-report-empty')
  const previous = rows[1] ?? null
  for (const limit of BREAKDOWN_LIMITS) {
    const content = renderContent(current, previous, limit)
    if (content.length <= DISCORD_CONTENT_LIMIT) {
      return {
        weekStart: current.week_start,
        marker: growthWeeklyMarker(current.week_start),
        payload: { content, allowed_mentions: { parse: [] } },
      }
    }
  }
  throw new Error('growth-message-too-long')
}
