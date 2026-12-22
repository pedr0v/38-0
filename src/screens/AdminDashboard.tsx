import { Children, isValidElement, useEffect, useEffectEvent, useMemo, useRef, useState, type CSSProperties, type FocusEvent, type ReactNode } from 'react'
import {
  adminProviderPaymentMethod,
  compareMemberTableRows,
  deletedAccountText,
  fetchAdminDashboard,
  fetchMembershipPromos,
  listChatModerationLog,
  listChatReports,
  isDeletedAccountError,
  nameResetErrorText,
  resetAdminDisplayName,
  resolveChatReport,
  setMembershipPromo,
  type AdminChatContextMessage,
  type AdminChatModerationLogEntry,
  type AdminChatReport,
  type AdminMembershipPromo,
  type AdminDailyPayment,
  type AdminDashboardData,
  type AdminPayment,
  type AdminPaymentMethod,
  type AdminRenewalProjectionDay,
  type MemberTableRow,
  type MemberTableSortDirection,
  type MemberTableSortKey,
} from '../admin'
import { remoteFlag } from '../remoteFlags'
import { useAuth } from '../authContext'
import { L } from '../i18n'
import { MembershipBadge } from '../components/MembershipBadge'
import { BackButton } from '../components/BackButton'
import { getSupabase, type InvokeAnswer } from '../lib/supabase'
import { matchesFocusVisible } from '../focusVisible'
// Before the sections' own sheets, as when these rules lived in src/index.css.
import './AdminDashboard.css'
import { AdminReferrals } from '../components/AdminReferrals'
import { AdminNameResets } from '../components/AdminNameResets'
import { AdminNameResetLog } from '../components/AdminNameResetLog'

interface Props {
  onHome: () => void
  onSignIn: () => void
}

const dateFmt = new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: 'short', year: '2-digit', hour: '2-digit', minute: '2-digit' })

function fmtDate(iso: string | null): string {
  if (!iso) return '—'
  return dateFmt.format(new Date(iso))
}

function statusLabel(status: string): string {
  if (status === 'active') return 'membro'
  if (status === 'expired') return 'expirado'
  if (status === 'unpaid') return 'sem acesso'
  if (status === 'approved') return 'aprovado'
  if (status === 'rejected') return 'rejeitado'
  if (status === 'canceled') return 'cancelado'
  if (status === 'error') return 'erro'
  if (status === 'started') return 'pendente'
  if (status === 'open') return 'aberta'
  if (status === 'resolved') return 'resolvida'
  return status
}

function StatusPill({ status }: { status: string }) {
  return <span className={`admin-pill is-${status}`}>{statusLabel(status)}</span>
}

function AdminAccessTier({ tier }: { tier: AdminChatReport['membership_tier'] }) {
  if (tier === 'free') return <span className="admin-access-tier is-free">GRÁTIS</span>
  return <MembershipBadge tier={tier} label={tier === 'patron' ? 'PATRONO' : 'MEMBRO'} />
}

function fmtBrl(value: number): string {
  return value.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL', minimumFractionDigits: 0, maximumFractionDigits: 2 })
}

function fmtPaymentMoney(payment: AdminPayment | null): string {
  if (!payment || typeof payment.amount !== 'number') return '—'
  if (payment.currency === 'BRL') return fmtBrl(payment.amount)
  if (payment.currency === 'USD') return payment.amount.toLocaleString('en-US', { style: 'currency', currency: 'USD' })
  return `${payment.amount} ${payment.currency ?? ''}`.trim()
}

const methodLabels: Record<AdminPaymentMethod, string> = {
  card: 'Cartão',
  pix: 'PIX',
  store: 'Loja',
  unknown: 'Não identificado',
}

const methodOrder: readonly AdminPaymentMethod[] = ['card', 'pix', 'store', 'unknown']

type BusinessMetrics = {
  monthlyRevenue: Array<{
    month: string
    totalBrl: number
    byMethod: Record<AdminPaymentMethod, number>
  }>
  churn30d: {
    status?: 'unavailable'
    windowStart: string
    windowEnd: string
    count: number
    activeAtWindowStart: number
    rate: number | null
  }
  renewalByMethod: {
    eligibilityDays: 35
    byMethod: Record<'card' | 'pix' | 'store', {
      eligibleMembers: number
      renewedMembers: number
      rate: number | null
    }>
  }
  arpu30d: {
    windowStart: string
    windowEnd: string
    revenueBrl: number
    activeMembers: number
    valueBrl: number
  }
  cycleDistribution: {
    first: number
    second: number
    third: number
    fourPlus: number
    totalMembers: number
    unsequenced: number
  }
  memberFunnel: {
    windowStart: string
    windowEnd: string
    ctaClicks: number
    billingStarted: number
    approved: number
    ctaToStartedRate: number | null
    startedToApprovedRate: number | null
  }
}

type Ga4Panel = {
  status: 'not_configured'
  measurementId: 'G-8T30V27K6X'
} | {
  status: 'error'
  warning: string
} | {
  status: 'ok'
  fetchedAt: string
  cacheExpiresAt: string
  activeUsers: { oneDay: number; sevenDays: number; twentyEightDays: number }
  timeline30d: Array<{ date: string; sessions: number; newUsers: number }>
  events30d: {
    membership_cta_clicked: number
    checkout_started: number
    membership_purchased: number
  }
}

type ExtendedAnalytics = NonNullable<AdminDashboardData['analytics']> & {
  business?: BusinessMetrics
  ga4?: Ga4Panel
}

function SortableHeader({
  label,
  sortKey,
  activeKey,
  direction,
  onSort,
}: {
  label: string
  sortKey: MemberTableSortKey
  activeKey: MemberTableSortKey
  direction: MemberTableSortDirection
  onSort: (key: MemberTableSortKey) => void
}) {
  const active = sortKey === activeKey
  return (
    <th aria-sort={active ? (direction === 'asc' ? 'ascending' : 'descending') : 'none'}>
      <button type="button" className="admin-view-toggle" onClick={() => onSort(sortKey)} aria-label={`Ordenar por ${label}${active ? `, ordem ${direction === 'asc' ? 'crescente' : 'decrescente'}` : ''}`}>
        {label} <span aria-hidden="true">{active ? (direction === 'asc' ? '▲' : '▼') : '↕'}</span>
      </button>
    </th>
  )
}

function AnalyticsStat({ label, value, detail, help }: { label: string; value: ReactNode; detail?: ReactNode; help?: string }) {
  return (
    <div className="admin-analytics-stat">
      <span className="admin-analytics-stat-label">
        {label}{help && <span role="img" aria-label={help} title={help}> ⓘ</span>}
      </span>
      <strong className="admin-analytics-stat-value">{value}</strong>
      {detail && <small>{detail}</small>}
    </div>
  )
}

type AnalyticsStatProps = Parameters<typeof AnalyticsStat>[0]

/** A value's width in em, taken from the widest common sans (DejaVu): digits and most letters
 *  0.64 em, "." "," and spaces 0.34, narrow letters 0.42, "%", "—", "m" and "w" 0.9. */
function valueEms(value: string): number {
  let ems = 0
  for (const char of value) {
    if (/[.,:;\s]/.test(char)) ems += 0.34
    else if (/[iíïIlj!|frt]/.test(char)) ems += 0.42
    else if (/[%—mwMW]/.test(char)) ems += 0.9
    else ems += 0.64
  }
  return ems
}

/** The em width of the longest stat value of a grid. The CSS sizes the cards and the values from
 *  it, so "R$ 1.234.567,89" gets fewer, wider cards and a short count keeps six across. */
function longestStatValue(children: ReactNode): number {
  let longest = 0
  Children.forEach(children, (child) => {
    if (!isValidElement<AnalyticsStatProps>(child)) return
    const { value } = child.props
    if (typeof value === 'string' || typeof value === 'number') longest = Math.max(longest, valueEms(String(value)))
  })
  return longest
}

function AnalyticsStats({ children }: { children: ReactNode }) {
  const ems = longestStatValue(children)
  return (
    <div className="admin-analytics-stats" style={ems ? { '--admin-stat-ems': ems.toFixed(2) } as CSSProperties : undefined}>
      {children}
    </div>
  )
}

/**
 * Tab between the first column ("Histórico") and the sort buttons on the right of a scrolled table
 * left the focused control cut off at the wrap's edge whenever part of it was still in view, since
 * a browser only scrolls what is fully hidden. Bring the whole focused cell into view, its start
 * first when it is wider than the wrap. Only for keyboard focus: a mouse click or a tap focuses a
 * button on mousedown, and scrolling then would slide a half-hidden sort button away from the
 * pointer before mouseup, losing the click.
 */
function revealFocusedCell(event: FocusEvent<HTMLElement>) {
  const wrap = event.currentTarget
  if (!(event.target instanceof Element) || !matchesFocusVisible(event.target, false)) return
  const target = event.target.closest('td, th') ?? event.target
  if (!target || target === wrap) return
  const view = wrap.getBoundingClientRect()
  const cell = target.getBoundingClientRect()
  if (cell.left < view.left) wrap.scrollLeft -= view.left - cell.left
  else if (cell.right > view.right) wrap.scrollLeft += Math.min(cell.right - view.right, cell.left - view.left)
}

function shortDay(day: string): string {
  const [, month, date] = day.split('-')
  return `${date}/${month}`
}

function dayKeyForIso(value: string): string | null {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return null
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date)
  const year = parts.find((part) => part.type === 'year')?.value
  const month = parts.find((part) => part.type === 'month')?.value
  const day = parts.find((part) => part.type === 'day')?.value
  return year && month && day ? `${year}-${month}-${day}` : null
}

function todayInSaoPaulo(): string {
  return dayKeyForIso(new Date().toISOString()) ?? new Date().toISOString().slice(0, 10)
}

function addDays(day: string, amount: number): string {
  const date = new Date(`${day}T12:00:00.000Z`)
  date.setUTCDate(date.getUTCDate() + amount)
  return date.toISOString().slice(0, 10)
}

type ChartTooltipData = { left: number; top: number; title: string; detail: string }

function ChartTooltip({ tooltip }: { tooltip: ChartTooltipData | null }) {
  if (!tooltip) return null
  return (
    <div
      className="admin-chart-tooltip"
      role="status"
      style={{ left: `${tooltip.left}%`, top: `${tooltip.top}%` }}
    >
      <strong>{tooltip.title}</strong>
      <span>{tooltip.detail}</span>
    </div>
  )
}

function chartTickIndexes(length: number): Set<number> {
  if (length <= 7) return new Set(Array.from({ length }, (_, index) => index))
  const ticks = new Set<number>([0, length - 1])
  for (let index = 1; index < 6; index++) ticks.add(Math.round(index * (length - 1) / 6))
  return ticks
}

function CheckoutHealth({ rows }: { rows: NonNullable<ExtendedAnalytics['checkoutHealth']> }) {
  const stalled = methodOrder.filter((method) => rows[method].alert)
  return (
    <section className="admin-checkout-health" aria-labelledby="admin-checkout-title">
      <h3 id="admin-checkout-title">Checkouts nas últimas 48 h</h3>
      <p className="admin-estimate-footnote">Cada checkout aberto nesse período conta como concluído quando o pagamento é aprovado ou o teste grátis começa.</p>
      {stalled.length > 0 && (
        <p className="admin-alert" role="alert">Nenhum checkout concluído em {stalled.map((method) => methodLabels[method]).join(', ')}.</p>
      )}
      <AnalyticsStats>
        {methodOrder.map((method) => (
          <AnalyticsStat key={method} label={methodLabels[method]} value={`${rows[method].completed} de ${rows[method].opened}`}
            detail="concluídos / abertos" />
        ))}
      </AnalyticsStats>
    </section>
  )
}

function PaymentsChart({ rows }: { rows: AdminDailyPayment[] }) {
  const [tableView, setTableView] = useState(false)
  const [tooltip, setTooltip] = useState<ChartTooltipData | null>(null)
  const width = 720
  const height = 248
  const left = 42
  const right = 10
  const top = 12
  const bottom = 34
  const plotWidth = width - left - right
  const plotHeight = height - top - bottom
  const maxValue = Math.max(1, ...rows.map((row) => row.payments))
  const slot = rows.length ? plotWidth / rows.length : plotWidth
  const barWidth = Math.max(2, Math.min(14, slot - 2))
  const tickIndexes = chartTickIndexes(rows.length)

  return (
    <figure className="admin-chart" aria-labelledby="admin-payments-title">
      <div className="admin-chart-head">
        <div>
          <h3 id="admin-payments-title">Pagamentos por dia</h3>
          <p>Pagamentos aprovados sem estorno. Inclui renovações e contas excluídas. Horário de São Paulo.</p>
        </div>
        <button type="button" className="admin-view-toggle" onClick={() => setTableView((value) => !value)}>
          {tableView ? 'Ver gráfico' : 'Ver tabela'}
        </button>
      </div>
      {tableView ? (
        <div className="admin-analytics-table-wrap">
          <table className="admin-analytics-table admin-chart-table">
            <thead><tr><th>Dia</th><th className="is-number">Pagamentos</th><th className="is-number">Novos membros</th><th className="is-number">Renovações / recompras</th><th className="is-number">Contas excluídas</th><th className="is-number">Receita BRL</th></tr></thead>
            <tbody>{rows.map((row) => <tr key={row.date}><td>{row.date}</td><td className="is-number">{row.payments}</td><td className="is-number">{row.newMembers}</td><td className="is-number">{row.repeatPayments}</td><td className="is-number">{row.deletedAccounts}</td><td className="is-number">{fmtBrl(row.revenueBrl)}</td></tr>)}</tbody>
          </table>
        </div>
      ) : rows.length ? (
        <div className="admin-chart-plot">
          <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-labelledby="admin-payments-svg-title admin-payments-svg-desc">
            <title id="admin-payments-svg-title">Pagamentos aprovados por dia</title>
            <desc id="admin-payments-svg-desc">Barras diárias de todos os pagamentos aprovados, em dias de São Paulo. Inclui pagamentos de contas excluídas.</desc>
            {[0, 0.5, 1].map((ratio) => {
              const y = top + plotHeight * (1 - ratio)
              const value = Math.round(maxValue * ratio)
              return <g key={ratio}><line className="admin-chart-grid" x1={left} x2={width - right} y1={y} y2={y} /><text className="admin-chart-axis-label" x={left - 7} y={y + 4} textAnchor="end">{value}</text></g>
            })}
            {rows.map((row, index) => {
              const x = left + index * slot + (slot - barWidth) / 2
              const visibleHeight = row.payments ? Math.max(2, row.payments / maxValue * plotHeight) : 0
              const y = top + plotHeight - visibleHeight
              const tooltipData = {
                left: Math.max(9, Math.min(91, (x + barWidth / 2) / width * 100)),
                top: Math.max(18, y / height * 100),
                title: row.date,
                detail: `${row.payments} ${row.payments === 1 ? 'pagamento' : 'pagamentos'} · ${fmtBrl(row.revenueBrl)} BRL · ${row.newMembers} novos membros · ${row.repeatPayments} renovações / recompras · ${row.deletedAccounts} de contas excluídas`,
              }
              return (
                <g key={row.date}>
                  <rect className="admin-chart-bar is-entries" x={x} y={y} width={barWidth} height={visibleHeight} />
                  <rect
                    className="admin-chart-hit"
                    x={left + index * slot}
                    y={top}
                    width={slot}
                    height={plotHeight}
                    tabIndex={0}
                    role="img"
                    aria-label={`${row.date}: ${tooltipData.detail}`}
                    onMouseEnter={() => setTooltip(tooltipData)}
                    onMouseLeave={() => setTooltip(null)}
                    onFocus={() => setTooltip(tooltipData)}
                    onBlur={() => setTooltip(null)}
                  />
                  {tickIndexes.has(index) && <text className="admin-chart-axis-label" x={x + barWidth / 2} y={height - 10} textAnchor="middle">{shortDay(row.date)}</text>}
                </g>
              )
            })}
          </svg>
          <ChartTooltip tooltip={tooltip} />
        </div>
      ) : <p className="admin-chart-empty">Sem dias no período selecionado.</p>}
    </figure>
  )
}

type ProjectionMetric = 'count' | 'estimatedBrl'

type MethodStackedChartRow = {
  key: string
  label: string
  total: number
  byMethod: Record<AdminPaymentMethod, number>
}

function MethodStackedBarChart({
  id,
  title,
  subtitle,
  description,
  rows,
  formatValue,
  emptyText,
}: {
  id: string
  title: string
  subtitle: string
  description: string
  rows: MethodStackedChartRow[]
  formatValue: (value: number) => string
  emptyText: string
}) {
  const [tableView, setTableView] = useState(false)
  const [tooltip, setTooltip] = useState<ChartTooltipData | null>(null)
  const width = 720
  const height = 248
  const left = 48
  const right = 10
  const top = 12
  const bottom = 34
  const plotWidth = width - left - right
  const plotHeight = height - top - bottom
  const maxValue = Math.max(1, ...rows.map((row) => row.total))
  const slot = rows.length ? plotWidth / rows.length : plotWidth
  const barWidth = Math.max(3, Math.min(32, slot - 4))
  const tickIndexes = chartTickIndexes(rows.length)

  return (
    <figure className="admin-chart" aria-labelledby={`${id}-title`}>
      <div className="admin-chart-head">
        <div>
          <h3 id={`${id}-title`}>{title}</h3>
          <p>{subtitle}</p>
        </div>
        <button type="button" className="admin-view-toggle" onClick={() => setTableView((value) => !value)}>
          {tableView ? 'Ver gráfico' : 'Ver tabela'}
        </button>
      </div>
      <div className="admin-chart-legend" aria-label="Métodos de pagamento">
        {methodOrder.map((method) => <span key={method}><i className={`is-${method}`} aria-hidden="true" />{methodLabels[method]}</span>)}
      </div>
      {tableView ? (
        <div className="admin-analytics-table-wrap">
          <table className="admin-analytics-table admin-chart-table">
            <thead><tr><th>Período</th>{methodOrder.map((method) => <th className="is-number" key={method}>{methodLabels[method]}</th>)}<th className="is-number">Total</th></tr></thead>
            <tbody>{rows.map((row) => <tr key={row.key}><td>{row.key}</td>{methodOrder.map((method) => <td className="is-number" key={method}>{formatValue(row.byMethod[method])}</td>)}<td className="is-number">{formatValue(row.total)}</td></tr>)}</tbody>
          </table>
        </div>
      ) : rows.length ? (
        <div className="admin-chart-plot">
          <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-labelledby={`${id}-svg-title ${id}-svg-desc`}>
            <title id={`${id}-svg-title`}>{title}</title>
            <desc id={`${id}-svg-desc`}>{description}</desc>
            {[0, 0.5, 1].map((ratio) => {
              const y = top + plotHeight * (1 - ratio)
              const tickValue = maxValue * ratio
              return <g key={ratio}><line className="admin-chart-grid" x1={left} x2={width - right} y1={y} y2={y} /><text className="admin-chart-axis-label" x={left - 7} y={y + 4} textAnchor="end">{formatValue(tickValue)}</text></g>
            })}
            {rows.map((row, index) => {
              const x = left + index * slot + (slot - barWidth) / 2
              let accumulated = 0
              return (
                <g key={row.key}>
                  {methodOrder.map((method) => {
                    const value = row.byMethod[method]
                    if (!value) return null
                    const segmentHeight = value / maxValue * plotHeight
                    const y = top + plotHeight - (accumulated + value) / maxValue * plotHeight
                    accumulated += value
                    const renderedHeight = Math.max(1, segmentHeight - 2)
                    const tooltipData = {
                      left: Math.max(9, Math.min(91, (x + barWidth / 2) / width * 100)),
                      top: Math.max(18, y / height * 100),
                      title: `${row.key} · ${methodLabels[method]}`,
                      detail: formatValue(value),
                    }
                    return <rect key={method} className={`admin-chart-bar is-${method}`} x={x} y={y + 1} width={barWidth} height={renderedHeight} tabIndex={0} role="img" aria-label={`${tooltipData.title}: ${tooltipData.detail}`} onMouseEnter={() => setTooltip(tooltipData)} onMouseLeave={() => setTooltip(null)} onFocus={() => setTooltip(tooltipData)} onBlur={() => setTooltip(null)} />
                  })}
                  {tickIndexes.has(index) && <text className="admin-chart-axis-label" x={x + barWidth / 2} y={height - 10} textAnchor="middle">{row.label}</text>}
                </g>
              )
            })}
          </svg>
          <ChartTooltip tooltip={tooltip} />
        </div>
      ) : <p className="admin-chart-empty">{emptyText}</p>}
    </figure>
  )
}

function ProjectionChart({ rows, metric }: { rows: AdminRenewalProjectionDay[]; metric: ProjectionMetric }) {
  const isCount = metric === 'count'
  return (
    <MethodStackedBarChart
      id={`admin-projection-${metric}`}
      title={isCount ? 'Vencimentos previstos' : 'Valor estimado se houver renovação'}
      subtitle={isCount ? 'Assinaturas que chegam ao paid_until, por método.' : 'Estimativa em BRL, sem misturar escala com a contagem.'}
      description="Barras empilhadas por dia e método de pagamento para os próximos trinta dias."
      rows={rows.map((row) => ({
        key: row.date,
        label: shortDay(row.date),
        total: isCount ? row.totalCount : row.totalEstimatedBrl,
        byMethod: Object.fromEntries(methodOrder.map((method) => [method, row.byMethod[method][metric]])) as Record<AdminPaymentMethod, number>,
      }))}
      formatValue={(value) => isCount ? Math.round(value).toLocaleString('pt-BR') : fmtBrl(value)}
      emptyText="Sem vencimentos nos próximos 30 dias."
    />
  )
}

function MonthlyRevenueChart({ rows }: { rows: BusinessMetrics['monthlyRevenue'] }) {
  return (
    <MethodStackedBarChart
      id="admin-monthly-revenue"
      title="Receita registrada por mês"
      subtitle="Últimos 12 meses; valores conhecidos em BRL, pela data da confirmação registrada."
      description="Barras mensais de receita registrada, empilhadas por método de pagamento."
      rows={rows.map((row) => ({
        key: row.month,
        label: `${row.month.slice(5)}/${row.month.slice(2, 4)}`,
        total: row.totalBrl,
        byMethod: row.byMethod,
      }))}
      formatValue={fmtBrl}
      emptyText="Sem receita aprovada em BRL nos últimos 12 meses."
    />
  )
}

function fmtRate(value: number | null): string {
  return value == null ? '—' : value.toLocaleString('pt-BR', { style: 'percent', minimumFractionDigits: 1, maximumFractionDigits: 1 })
}

function SmallMetricBars({
  title,
  subtitle,
  rows,
  metric,
}: {
  title: string
  subtitle: string
  rows: Array<{ key: string; label: string; value: number; denominator: number; detail: string; method?: AdminPaymentMethod }>
  metric: 'share' | 'count'
}) {
  const [tableView, setTableView] = useState(false)
  const [tooltip, setTooltip] = useState<ChartTooltipData | null>(null)
  const width = 720
  const height = 220
  const left = 44
  const right = 10
  const top = 12
  const bottom = 42
  const plotWidth = width - left - right
  const plotHeight = height - top - bottom
  const maxCount = Math.max(1, ...rows.map((row) => row.value))
  const slot = rows.length ? plotWidth / rows.length : plotWidth
  const barWidth = Math.min(64, slot * 0.55)
  const axisValue = (ratio: number) => metric === 'share' ? `${Math.round(ratio * 100)}%` : Math.round(maxCount * ratio).toLocaleString('pt-BR')
  return (
    <figure className="admin-chart">
      <div className="admin-chart-head">
        <div><h3>{title}</h3><p>{subtitle}</p></div>
        <button type="button" className="admin-view-toggle" onClick={() => setTableView((value) => !value)}>{tableView ? 'Ver gráfico' : 'Ver tabela'}</button>
      </div>
      {tableView ? (
        <div className="admin-analytics-table-wrap">
          <table className="admin-analytics-table admin-chart-table">
            <thead><tr><th>Faixa</th><th>Resultado</th></tr></thead>
            <tbody>{rows.map((row) => <tr key={row.key}><td>{row.label}</td><td>{row.detail}</td></tr>)}</tbody>
          </table>
        </div>
      ) : (
        <div className="admin-chart-plot">
          <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`${title}. ${subtitle}`}>
            {[0, 0.5, 1].map((ratio) => {
              const y = top + plotHeight * (1 - ratio)
              return <g key={ratio}><line className="admin-chart-grid" x1={left} x2={width - right} y1={y} y2={y} /><text className="admin-chart-axis-label" x={left - 7} y={y + 4} textAnchor="end">{axisValue(ratio)}</text></g>
            })}
            {rows.map((row, index) => {
              const ratio = metric === 'share' ? (row.denominator ? row.value / row.denominator : 0) : row.value / maxCount
              const visibleHeight = ratio ? Math.max(2, ratio * plotHeight) : 0
              const x = left + index * slot + (slot - barWidth) / 2
              const y = top + plotHeight - visibleHeight
              const tooltipData = {
                left: Math.max(9, Math.min(91, (x + barWidth / 2) / width * 100)),
                top: Math.max(18, y / height * 100),
                title: row.label,
                detail: row.detail,
              }
              return (
                <g key={row.key}>
                  <rect className={`admin-chart-bar is-${row.method ?? 'entries'}`} x={x} y={y} width={barWidth} height={visibleHeight} />
                  <rect className="admin-chart-hit" x={left + index * slot} y={top} width={slot} height={plotHeight} tabIndex={0} role="img" aria-label={`${row.label}: ${row.detail}`} onMouseEnter={() => setTooltip(tooltipData)} onMouseLeave={() => setTooltip(null)} onFocus={() => setTooltip(tooltipData)} onBlur={() => setTooltip(null)} />
                  <text className="admin-chart-axis-label" x={x + barWidth / 2} y={height - 14} textAnchor="middle">{row.label}</text>
                </g>
              )
            })}
          </svg>
          <ChartTooltip tooltip={tooltip} />
        </div>
      )}
    </figure>
  )
}

function Ga4TimelineChart({ rows }: { rows: Extract<Ga4Panel, { status: 'ok' }>['timeline30d'] }) {
  const [tableView, setTableView] = useState(false)
  const [tooltip, setTooltip] = useState<ChartTooltipData | null>(null)
  const width = 720
  const height = 248
  const left = 42
  const right = 10
  const top = 12
  const bottom = 34
  const plotWidth = width - left - right
  const plotHeight = height - top - bottom
  const maxValue = Math.max(1, ...rows.flatMap((row) => [row.sessions, row.newUsers]))
  const xFor = (index: number) => left + (rows.length <= 1 ? plotWidth / 2 : index / (rows.length - 1) * plotWidth)
  const yFor = (value: number) => top + plotHeight - value / maxValue * plotHeight
  const points = (metric: 'sessions' | 'newUsers') => rows.map((row, index) => `${xFor(index)},${yFor(row[metric])}`).join(' ')
  const slot = rows.length ? plotWidth / rows.length : plotWidth
  const tickIndexes = chartTickIndexes(rows.length)

  return (
    <figure className="admin-chart" aria-labelledby="admin-ga4-timeline-title">
      <div className="admin-chart-head">
        <div><h3 id="admin-ga4-timeline-title">Sessões e novos usuários</h3><p>Últimos 30 dias no GA4.</p></div>
        <button type="button" className="admin-view-toggle" onClick={() => setTableView((value) => !value)}>{tableView ? 'Ver gráfico' : 'Ver tabela'}</button>
      </div>
      <div className="admin-chart-legend" aria-label="Séries do GA4">
        <span><i className="is-card" aria-hidden="true" />Sessões</span>
        <span><i className="is-pix" aria-hidden="true" />Novos usuários</span>
      </div>
      {tableView ? (
        <div className="admin-analytics-table-wrap">
          <table className="admin-analytics-table admin-chart-table">
            <thead><tr><th>Dia</th><th className="is-number">Sessões</th><th className="is-number">Novos usuários</th></tr></thead>
            <tbody>{rows.map((row) => <tr key={row.date}><td>{row.date}</td><td className="is-number">{row.sessions}</td><td className="is-number">{row.newUsers}</td></tr>)}</tbody>
          </table>
        </div>
      ) : (
        <div className="admin-chart-plot">
          <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-labelledby="admin-ga4-timeline-svg-title admin-ga4-timeline-svg-desc">
            <title id="admin-ga4-timeline-svg-title">Sessões e novos usuários por dia</title>
            <desc id="admin-ga4-timeline-svg-desc">Duas linhas no mesmo eixo para os últimos trinta dias.</desc>
            {[0, 0.5, 1].map((ratio) => {
              const y = top + plotHeight * (1 - ratio)
              return <g key={ratio}><line className="admin-chart-grid" x1={left} x2={width - right} y1={y} y2={y} /><text className="admin-chart-axis-label" x={left - 7} y={y + 4} textAnchor="end">{Math.round(maxValue * ratio)}</text></g>
            })}
            <polyline points={points('sessions')} fill="none" stroke="#2563eb" strokeWidth="3" vectorEffect="non-scaling-stroke" />
            <polyline points={points('newUsers')} fill="none" stroke="#16a34a" strokeWidth="3" vectorEffect="non-scaling-stroke" />
            {rows.map((row, index) => {
              const x = xFor(index)
              const tooltipData = {
                left: Math.max(9, Math.min(91, x / width * 100)),
                top: Math.max(18, Math.min(yFor(row.sessions), yFor(row.newUsers)) / height * 100),
                title: row.date,
                detail: `${row.sessions} sessões · ${row.newUsers} novos usuários`,
              }
              return (
                <g key={row.date}>
                  <rect className="admin-chart-hit" x={x - slot / 2} y={top} width={slot} height={plotHeight} tabIndex={0} role="img" aria-label={`${row.date}: ${tooltipData.detail}`} onMouseEnter={() => setTooltip(tooltipData)} onMouseLeave={() => setTooltip(null)} onFocus={() => setTooltip(tooltipData)} onBlur={() => setTooltip(null)} />
                  {tickIndexes.has(index) && <text className="admin-chart-axis-label" x={x} y={height - 10} textAnchor="middle">{shortDay(row.date)}</text>}
                </g>
              )
            })}
          </svg>
          <ChartTooltip tooltip={tooltip} />
        </div>
      )}
    </figure>
  )
}

function Ga4Section({ ga4, funnel }: { ga4: Ga4Panel | undefined; funnel: BusinessMetrics['memberFunnel'] }) {
  if (!ga4 || ga4.status === 'not_configured') {
    return (
      <section className="admin-chart" aria-labelledby="admin-ga4-connect-title">
        <div className="admin-chart-head"><div><h3 id="admin-ga4-connect-title">Conectar GA4</h3><p>O painel está pronto e permanece inativo até os dois segredos existirem.</p></div></div>
        <ol>
          <li>Crie uma conta de serviço no Google Cloud.</li>
          <li>Ative a Analytics Data API.</li>
          <li>Conceda à conta de serviço o papel de Leitor na propriedade GA4 de G-8T30V27K6X.</li>
          <li>No GA4 Admin, encontre o ID numérico da propriedade.</li>
          <li>Execute <code>supabase secrets set GA4_PROPERTY_ID=... GA4_SERVICE_ACCOUNT_JSON='...'</code>.</li>
          <li>Reimplante a função <code>admin-members</code>.</li>
        </ol>
      </section>
    )
  }
  if (ga4.status === 'error') {
    return (
      <section className="admin-chart" aria-labelledby="admin-ga4-warning-title">
        <div className="admin-chart-head"><div><h3 id="admin-ga4-warning-title">GA4 temporariamente indisponível</h3><p>Os dados próprios acima continuam completos.</p></div></div>
        <div className="admin-analytics-warning" role="status">{ga4.warning}</div>
      </section>
    )
  }
  const comparisons = [
    { label: 'Clique na chamada', ga4: ga4.events30d.membership_cta_clicked, own: funnel.ctaClicks },
    { label: 'Checkout iniciado', ga4: ga4.events30d.checkout_started, own: funnel.billingStarted },
    { label: 'Compra aprovada', ga4: ga4.events30d.membership_purchased, own: funnel.approved },
  ]
  return (
    <section aria-labelledby="admin-ga4-title">
      <div className="admin-analytics-title">
        <div><span className="admin-analytics-eyebrow">Aquisição</span><h2 id="admin-ga4-title">Google Analytics 4</h2><p>Cache de uma hora; atualizado em {fmtDate(ga4.fetchedAt)}.</p></div>
        <span className="admin-analytics-version">GA4 ao vivo</span>
      </div>
      <AnalyticsStats>
        <AnalyticsStat label="Usuários ativos · 1d" value={ga4.activeUsers.oneDay} />
        <AnalyticsStat label="Usuários ativos · 7d" value={ga4.activeUsers.sevenDays} />
        <AnalyticsStat label="Usuários ativos · 28d" value={ga4.activeUsers.twentyEightDays} />
      </AnalyticsStats>
      <div className="admin-analytics-charts"><Ga4TimelineChart rows={ga4.timeline30d} /></div>
      <figure className="admin-chart">
        <div className="admin-chart-head"><div><h3>Eventos GA4 × dados próprios</h3><p>Contagens dos últimos 30 dias; diferenças ajudam a detectar perda de instrumentação.</p></div></div>
        <div className="admin-analytics-table-wrap">
          <table className="admin-analytics-table admin-chart-table">
            <thead><tr><th>Etapa</th><th className="is-number">GA4</th><th className="is-number">Dados próprios</th></tr></thead>
            <tbody>{comparisons.map((row) => <tr key={row.label}><td>{row.label}</td><td className="is-number">{row.ga4}</td><td className="is-number">{row.own}</td></tr>)}</tbody>
          </table>
        </div>
      </figure>
    </section>
  )
}

function BusinessSection({ business, ga4 }: { business: BusinessMetrics; ga4: Ga4Panel | undefined }) {
  const renewalRows = (['card', 'pix', 'store'] as const).map((method) => {
    const metric = business.renewalByMethod.byMethod[method]
    return {
      key: method,
      label: methodLabels[method],
      value: metric.renewedMembers,
      denominator: metric.eligibleMembers,
      detail: `${fmtRate(metric.rate)} · ${metric.renewedMembers}/${metric.eligibleMembers}`,
      method,
    }
  })
  const cycle = business.cycleDistribution
  const cycleRows = [
    { key: 'first', label: '1 pagamento', value: cycle.first },
    { key: 'second', label: '2 pagamentos', value: cycle.second },
    { key: 'third', label: '3 pagamentos', value: cycle.third },
    { key: 'fourPlus', label: '4 ou mais', value: cycle.fourPlus },
    { key: 'unsequenced', label: 'Sem histórico', value: cycle.unsequenced },
  ].map((row) => ({ ...row, denominator: cycle.totalMembers, detail: `${row.value} membros` }))
  const funnel = business.memberFunnel
  return (
    <section aria-labelledby="admin-business-title">
      <div className="admin-analytics-title">
        <div><span className="admin-analytics-eyebrow">Negócio</span><h2 id="admin-business-title">Receita, retenção e conversão</h2><p>Métricas calculadas no servidor com dados próprios e calendário de São Paulo.</p></div>
      </div>
      <AnalyticsStats>
        <AnalyticsStat
          label="Churn 30d"
          value={business.churn30d.status === 'unavailable' ? 'Indisponível' : fmtRate(business.churn30d.rate)}
          detail={business.churn30d.status === 'unavailable' ? 'falta histórico de vigência' : `${business.churn30d.count} de ${business.churn30d.activeAtWindowStart} ativos no início`}
          help="O vencimento atual não permite reconstruir a base ativa de 30 dias atrás. Essa taxa exige histórico de vigência."
        />
        <AnalyticsStat label="ARPU 30d" value={fmtBrl(business.arpu30d.valueBrl)} detail={`${fmtBrl(business.arpu30d.revenueBrl)} / ${business.arpu30d.activeMembers} ativos`} />
        <AnalyticsStat label="Receita registrada · 30d" value={fmtBrl(business.arpu30d.revenueBrl)} detail="valores conhecidos em BRL, antes de taxas" />
        <AnalyticsStat label="Base atual" value={cycle.totalMembers} detail={cycle.unsequenced ? `${cycle.unsequenced} sem histórico sequenciado` : 'todos com ciclo identificado'} />
      </AnalyticsStats>
      <div className="admin-analytics-charts">
        <MonthlyRevenueChart rows={business.monthlyRevenue} />
        <SmallMetricBars title="Recompra por método" subtitle={`Primeira compra há ${business.renewalByMethod.eligibilityDays} dias no mensal ou 370 dias no anual; mostra quem pagou novamente.`} rows={renewalRows} metric="share" />
        <SmallMetricBars title="Pagamentos por membro ativo" subtitle="Cobranças distintas no histórico disponível; inclui acessos sem pagamento registrado." rows={cycleRows} metric="count" />
      </div>
      <figure className="admin-chart" aria-labelledby="admin-member-funnel-title">
        <div className="admin-chart-head"><div><h3 id="admin-member-funnel-title">Funil de membro · dados próprios</h3><p>Checkouts distintos iniciados entre {funnel.windowStart} e {funnel.windowEnd}.</p></div></div>
        <AnalyticsStats>
          <AnalyticsStat label="1 · Cliques na chamada" value={funnel.ctaClicks} detail="eventos, não pessoas únicas" />
          <AnalyticsStat label="2 · Checkout iniciado" value={funnel.billingStarted} detail={`${fmtRate(funnel.ctaToStartedRate)} dos cliques`} />
          <AnalyticsStat label="3 · Aprovado" value={funnel.approved} detail={`${fmtRate(funnel.startedToApprovedRate)} dos iniciados`} />
        </AnalyticsStats>
      </figure>
      <p className="admin-estimate-footnote">
        <strong>Definições.</strong> A base atual segue o acesso do app, incluindo acessos sem vencimento. Receita soma cobranças distintas com valor conhecido em BRL. Recompra usa o método da primeira compra registrada e não mede renovação automática. O funil conta checkouts distintos e exclui eventos de webhook e cobranças de renovação. Os indicadores de 30 dias não mudam com o filtro da tabela.
      </p>
      <Ga4Section ga4={ga4} funnel={funnel} />
    </section>
  )
}

function PaymentHistory({ payments }: { payments: readonly AdminPayment[] }) {
  if (!payments.length) return <small>Sem pagamento aprovado vinculado.</small>
  return (
    <details className="admin-payment-history">
      <summary>Histórico ({payments.length})</summary>
      <ul>
        {payments.map((payment) => (
          <li key={`${payment.provider}:${payment.attemptKey}`}>
            <strong>{payment.paymentSequence}º pagamento · {methodLabels[payment.method]}</strong>
            <span>{fmtDate(payment.paymentAt)} · {fmtPaymentMoney(payment)}</span>
          </li>
        ))}
      </ul>
    </details>
  )
}

function shortId(id: string | null): string {
  return id ? id.slice(0, 8) : '—'
}

type ChatReportReason = 'hate' | 'harassment' | 'spam' | 'impersonation' | 'other'
type ReportWithReason = AdminChatReport & {
  reason?: ChatReportReason | null
  reason_detail?: string | null
}

const chatReportReasonLabels: Record<ChatReportReason, string> = {
  hate: 'racismo/ódio',
  harassment: 'ofensas',
  spam: 'spam',
  impersonation: 'impersonação',
  other: 'outro',
}

function ReportReason({ report }: { report: AdminChatReport }) {
  const { reason, reason_detail: reasonDetail } = report as ReportWithReason
  const label = reason ? chatReportReasonLabels[reason] : null
  if (!label && !reasonDetail) return null
  return (
    <>
      {label && <span className="admin-report-reason-badge">{label}</span>}
      {reasonDetail && <small>{reasonDetail}</small>}
    </>
  )
}

function ChatContext({ context: value }: { context: AdminChatContextMessage[] | null }) {
  const context = Array.isArray(value) ? value : []
  return (
    <details className="admin-report-context">
      <summary>Contexto ({context.length})</summary>
      <div>
        {context.map((message, index) => (
          <p key={`${message.created_at ?? 'sem-data'}:${index}`} className={message.is_target ? 'is-target' : undefined}>
            <strong>{message.display_name}</strong>
            <span>{message.body}</span>
            <small>{fmtDate(message.created_at)}</small>
          </p>
        ))}
        {!context.length && <p>Contexto indisponível.</p>}
      </div>
    </details>
  )
}

function ReportContext({ report }: { report: AdminChatReport }) {
  return <ChatContext context={report.context} />
}

function moderationActionLabel(entry: AdminChatModerationLogEntry): string {
  if (entry.action === 'unban') return L('Desbaniu', 'Unbanned', 'Desbaneó')
  if (entry.ban_permanent || entry.banned_until === null) return L('Ban permanente', 'Permanent ban', 'Baneo permanente')
  const until = fmtDate(entry.banned_until)
  return L(`Ban até ${until}`, `Ban until ${until}`, `Baneo hasta ${until}`)
}

function previousBanLabel(previous: AdminChatModerationLogEntry['previous_ban']): string {
  if (!previous) return '—'
  const length = previous.banned_until === null
    ? L('permanente', 'permanent', 'permanente')
    : L(`até ${fmtDate(previous.banned_until)}`, `until ${fmtDate(previous.banned_until)}`, `hasta ${fmtDate(previous.banned_until)}`)
  const author = previous.created_by ?? '—'
  return L(`${length} · por ${author}`, `${length} · by ${author}`, `${length} · por ${author}`)
}

type ReportAction = 'resolve' | 'ban-7d' | 'ban-permanent' | 'unban'
type ReportFeedback = { kind: 'success' | 'error'; text: string }
type ReportWithBan = AdminChatReport
type DashboardBanChange = { banHours: number; label: string } | { banPermanent: true; label: string } | { unban: true; label: string }
const dashboardBanDurations = [
  { hours: 24, label: 'Ban 24h' },
  { hours: 168, label: 'Ban 7d' },
  { hours: 720, label: 'Ban 30d' },
] as const
type AdminChatBan = {
  auth_user_id: string
  display_name: string | null
  /** The account was deleted: its name cannot be reset any more. */
  account_deleted?: boolean
  email: string | null
  is_member: boolean
  is_patron: boolean
  membership_tier: 'free' | 'member' | 'patron'
  banned_until: string | null
  reason: string | null
  created_at: string | null
  created_by: string | null
}
type AdminChatBansData = { bans: AdminChatBan[] }
type ReportMutationData = {
  banned_until?: string | null
  resolved_report_count?: number
  resolved_report_ids?: string[]
  resolved_at?: string | null
}
type AdminActionResult<T> = { ok: true; data: T } | { ok: false; error: string }
type ReportMutationResult = AdminActionResult<ReportMutationData>

async function reportFunctionError(error: unknown): Promise<string> {
  const value = error as {
    message?: unknown
    context?: { status?: unknown; json?: () => Promise<unknown> }
  }
  if (value.context?.status === 403) return 'forbidden'
  try {
    const body = await value.context?.json?.()
    if (body && typeof body === 'object' && typeof (body as { error?: unknown }).error === 'string') {
      return (body as { error: string }).error
    }
  } catch { /* keep the function error message */ }
  return typeof value.message === 'string' ? value.message : 'erro-desconhecido'
}

async function invokeAdminAction<T>(body: Record<string, unknown>): Promise<AdminActionResult<T>> {
  try {
    const supabase = await getSupabase()
    if (!supabase) return { ok: false, error: 'cloud-disabled' }
    const { data: { session } } = await supabase.auth.getSession()
    if (!session) return { ok: false, error: 'not-signed-in' }
    const reply: InvokeAnswer = await supabase.functions.invoke('admin-members', { body })
    const { data, error } = reply
    if (error) return { ok: false, error: await reportFunctionError(error) }
    return { ok: true, data: data as T }
  } catch (error) {
    return { ok: false, error: await reportFunctionError(error) }
  }
}

async function chatBanUserFromReport(
  authUserId: string,
  reportId: string,
  change: { banHours?: number; banPermanent?: boolean; unban?: boolean; reason?: string },
): Promise<ReportMutationResult> {
  return invokeAdminAction<ReportMutationData>({
    action: 'chat_ban_user',
    auth_user_id: authUserId,
    report_id: reportId,
    ...(change.banHours !== undefined ? { ban_hours: change.banHours } : {}),
    ...(change.banPermanent ? { ban_permanent: true } : {}),
    ...(change.unban ? { unban: true } : {}),
    ...(change.reason ? { reason: change.reason } : {}),
  })
}

function reportBanLabel(report: AdminChatReport): string | null {
  if (!Object.prototype.hasOwnProperty.call(report, 'author_banned_until')) return null
  const bannedUntil = (report as ReportWithBan).author_banned_until
  return bannedUntil === null ? 'ban permanente' : `chat banido até ${fmtDate(bannedUntil ?? null)}`
}

export function AdminDashboard({ onHome, onSignIn }: Props) {
  const auth = useAuth()
  const initialToday = todayInSaoPaulo()
  const [data, setData] = useState<AdminDashboardData | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [filterBy, setFilterBy] = useState<'payment' | 'paid_until'>('payment')
  const [memberListView, setMemberListView] = useState<'active' | 'period'>('active')
  const dashboardRequest = useRef(0)
  const reportsRequest = useRef(0)
  const [dateFrom, setDateFrom] = useState(() => addDays(initialToday, -29))
  const [dateTo, setDateTo] = useState(initialToday)
  const [activeTab, setActiveTab] = useState<'members' | 'referrals' | 'reports' | 'bans'>('members')
  const [referralRefresh, setReferralRefresh] = useState(0)
  const [reports, setReports] = useState<AdminChatReport[]>([])
  const [reportsTotal, setReportsTotal] = useState(0)
  const [reportFilter, setReportFilter] = useState<'open' | 'all'>('open')
  const [reportsLoading, setReportsLoading] = useState(false)
  const [reportError, setReportError] = useState<string | null>(null)
  const [pendingReportAction, setPendingReportAction] = useState<string | null>(null)
  const [reportFeedback, setReportFeedback] = useState<Record<string, ReportFeedback | undefined>>({})
  const [bans, setBans] = useState<AdminChatBan[]>([])
  const [bansLoading, setBansLoading] = useState(false)
  const [bansError, setBansError] = useState<string | null>(null)
  const [pendingBanAction, setPendingBanAction] = useState<string | null>(null)
  const [banFeedback, setBanFeedback] = useState<Record<string, ReportFeedback | undefined>>({})
  const [banReasons, setBanReasons] = useState<Record<string, string>>({})
  const [moderationLog, setModerationLog] = useState<AdminChatModerationLogEntry[]>([])
  const [moderationLogError, setModerationLogError] = useState<string | null>(null)
  // Bumped after a name reset made here, so the reset log below loads again.
  const [nameResetLogVersion, setNameResetLogVersion] = useState(0)
  const [memberSort, setMemberSort] = useState<{ key: MemberTableSortKey; direction: MemberTableSortDirection }>({
    key: 'paymentAt',
    direction: 'desc',
  })

  const [promos, setPromos] = useState<AdminMembershipPromo[]>([])
  const [promoWindows, setPromoWindows] = useState<Record<string, { startsAt: string; endsAt: string }>>({})
  const [promoError, setPromoError] = useState<string | null>(null)
  const [pendingPromo, setPendingPromo] = useState<string | null>(null)

  // `datetime-local` speaks local wall time. Convert both ways so the stored instant stays exact.
  const toLocalInput = (iso: string | null): string => {
    if (!iso) return ''
    const at = new Date(iso)
    if (!Number.isFinite(at.getTime())) return ''
    const pad = (value: number) => String(value).padStart(2, '0')
    return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}T${pad(at.getHours())}:${pad(at.getMinutes())}`
  }

  const applyPromos = (next: AdminMembershipPromo[]) => {
    setPromos(next)
    setPromoWindows(Object.fromEntries(next.map((promo) => [promo.key, {
      startsAt: toLocalInput(promo.starts_at),
      endsAt: toLocalInput(promo.ends_at),
    }])))
  }

  const setPromoWindow = (key: string, field: 'startsAt' | 'endsAt', value: string) => {
    setPromoWindows((current) => ({
      ...current,
      [key]: { ...(current[key] ?? { startsAt: '', endsAt: '' }), [field]: value },
    }))
  }

  const loadPromos = async () => {
    if (!auth.isRegistered) return
    const res = await fetchMembershipPromos()
    if (res.ok) applyPromos(res.data.promos)
    else setPromoError(res.error)
  }

  const savePromo = async (key: string, open: boolean) => {
    setPendingPromo(key)
    setPromoError(null)
    const window = promoWindows[key]
    const res = await setMembershipPromo(key, open
      ? {
          startsAt: window?.startsAt ? new Date(window.startsAt).toISOString() : null,
          endsAt: window?.endsAt ? new Date(window.endsAt).toISOString() : null,
        }
      : { startsAt: null, endsAt: null })
    setPendingPromo(null)
    if (res.ok) applyPromos(res.data.promos)
    else setPromoError(res.error)
  }

  const load = async (filters = { filterBy, dateFrom, dateTo }) => {
    if (!auth.isRegistered) return
    void loadPromos()
    const request = ++dashboardRequest.current
    setLoading(true)
    setError(null)
    const res = await fetchAdminDashboard(filters)
    if (request !== dashboardRequest.current) return
    setLoading(false)
    if (res.ok) setData(res.data)
    else setError(res.error)
  }

  const applyQuickRange = (days: number) => {
    setMemberListView('period')
    const to = todayInSaoPaulo()
    const from = addDays(to, -(days - 1))
    setDateFrom(from)
    setDateTo(to)
    void load({ filterBy, dateFrom: from, dateTo: to })
  }

  const applyFilterBy = (nextFilter: 'payment' | 'paid_until') => {
    setMemberListView('period')
    setFilterBy(nextFilter)
    void load({ filterBy: nextFilter, dateFrom, dateTo })
  }

  const loadReports = async (append = false) => {
    if (!auth.isRegistered) return
    const request = ++reportsRequest.current
    setReportsLoading(true)
    setReportError(null)
    const offset = append ? reports.length : 0
    const res = await listChatReports(reportFilter === 'open' ? 'open' : undefined, 50, offset)
    if (request !== reportsRequest.current) return
    setReportsLoading(false)
    if (res.ok) {
      setReports((current) => append ? [...current, ...res.data.reports] : res.data.reports)
      setReportsTotal(res.data.total)
    } else if (res.error === 'forbidden') {
      setError('forbidden')
    } else {
      setReportError(res.error)
    }
  }

  const loadBans = async () => {
    if (!auth.isRegistered) return
    setBansLoading(true)
    setBansError(null)
    const [res, logRes] = await Promise.all([
      invokeAdminAction<AdminChatBansData>({ action: 'list_chat_bans' }),
      listChatModerationLog(),
    ])
    setBansLoading(false)
    if (logRes.ok) {
      setModerationLog(Array.isArray(logRes.data.entries) ? logRes.data.entries : [])
      setModerationLogError(null)
    } else if (logRes.error !== 'forbidden') {
      setModerationLogError(logRes.error)
    }
    if (res.ok) {
      setBans(res.data.bans)
      setBanReasons(Object.fromEntries(res.data.bans.map((ban) => [ban.auth_user_id, ban.reason ?? ''])))
    } else if (res.error === 'forbidden') {
      setError('forbidden')
    } else {
      setBansError(res.error)
    }
  }

  const runReportAction = async (
    report: AdminChatReport,
    action: ReportAction,
  ) => {
    if (action !== 'resolve' && !report.author_auth_user_id) return
    const actionKey = `${report.id}:${action}`
    // A list request that started before this mutation carries an obsolete status snapshot.
    reportsRequest.current += 1
    setPendingReportAction(actionKey)
    setReportError(null)
    setReportFeedback((current) => ({ ...current, [report.id]: undefined }))
    let result: ReportMutationResult
    try {
      result = action === 'resolve'
        ? await resolveChatReport(report.id)
        : await chatBanUserFromReport(report.author_auth_user_id!, report.id, action === 'ban-7d'
          ? { banHours: 168, reason: `Denúncia ${report.id}` }
          : action === 'ban-permanent'
            ? { banPermanent: true, reason: `Denúncia ${report.id}` }
            : { unban: true })
    } catch (error) {
      result = { ok: false, error: await reportFunctionError(error) }
    }
    if (!result.ok) {
      if (result.error === 'forbidden') setError('forbidden')
      setReportFeedback((current) => ({ ...current, [report.id]: { kind: 'error', text: result.error } }))
      setPendingReportAction(null)
      return
    }
    const resolvedReportCount = result.data.resolved_report_count ?? 0
    const resolutionConfirmation = resolvedReportCount === 1
      ? '✓ 1 denúncia resolvida'
      : `✓ ${resolvedReportCount} denúncias resolvidas`
    const banConfirmation = action === 'ban-7d'
      ? 'Banido por 7 dias ✓'
      : action === 'ban-permanent'
        ? 'Ban permanente ✓'
        : action === 'unban'
          ? 'Desbanido ✓'
          : null
    const confirmation = banConfirmation
      ? `${banConfirmation} · ${resolutionConfirmation}`
      : resolutionConfirmation
    setReportFeedback((current) => ({ ...current, [report.id]: { kind: 'success', text: confirmation } }))
    const resolvedReportIds = new Set(result.data.resolved_report_ids ?? [])
    setReports((current) => current.map((row) => {
      const matchesResolvedScope = row.status === 'open' && resolvedReportIds.has(row.id)
      if (!matchesResolvedScope) return row
      const updated: ReportWithBan = {
        ...row,
        status: 'resolved',
        resolved_at: new Date().toISOString(),
      }
      if (action === 'ban-7d' || action === 'ban-permanent') {
        updated.author_banned_until = result.data.banned_until ?? null
      } else if (action === 'unban') {
        delete updated.author_banned_until
      }
      return updated
    }))
    // Re-read the authoritative status; the server only succeeds after seeing a persisted row.
    await loadReports(false)
    setPendingReportAction(null)
  }

  const runReportNameReset = async (report: AdminChatReport) => {
    if (!report.author_auth_user_id) return
    const actionKey = `${report.id}:reset-name`
    setPendingReportAction(actionKey)
    setReportError(null)
    setReportFeedback((current) => ({ ...current, [report.id]: undefined }))
    const result = await resetAdminDisplayName(report.author_auth_user_id)
    if (!result.ok) {
      if (result.error === 'forbidden') setError('forbidden')
      // The account went after the list was read: every report of it loses the button.
      if (isDeletedAccountError(result.error)) {
        setReports((current) => current.map((row) => row.author_auth_user_id === report.author_auth_user_id
          ? { ...row, author_account_deleted: true }
          : row))
      }
      setReportFeedback((current) => ({ ...current, [report.id]: { kind: 'error', text: nameResetErrorText(result.error) } }))
      setPendingReportAction(null)
      return
    }
    setReports((current) => current.map((row) => row.author_auth_user_id === report.author_auth_user_id
      ? { ...row, author_display_name: result.data.display_name }
      : row))
    setReportFeedback((current) => ({ ...current, [report.id]: { kind: 'success', text: `Nome redefinido: ${result.data.display_name}` } }))
    setPendingReportAction(null)
  }

  const runBanAction = async (ban: AdminChatBan, change: DashboardBanChange) => {
    const action = 'unban' in change
      ? 'unban'
      : 'banPermanent' in change
        ? 'ban-permanent'
        : `ban-${change.banHours}`
    const actionKey = `${ban.auth_user_id}:${action}`
    setPendingBanAction(actionKey)
    setBansError(null)
    setBanFeedback((current) => ({ ...current, [ban.auth_user_id]: undefined }))
    const result = await invokeAdminAction<ReportMutationData>({
      action: 'chat_ban_user',
      auth_user_id: ban.auth_user_id,
      ...('unban' in change ? { unban: true } : {}),
      ...('banPermanent' in change ? { ban_permanent: true } : {}),
      ...('banHours' in change ? { ban_hours: change.banHours } : {}),
      ...(!('unban' in change) ? { reason: banReasons[ban.auth_user_id] ?? '' } : {}),
    })
    if (!result.ok) {
      if (result.error === 'forbidden') setError('forbidden')
      setBanFeedback((current) => ({ ...current, [ban.auth_user_id]: { kind: 'error', text: result.error } }))
      setPendingBanAction(null)
      return
    }
    setBanFeedback((current) => ({ ...current, [ban.auth_user_id]: { kind: 'success', text: `${change.label} ✓` } }))
    if ('unban' in change) {
      await new Promise((resolve) => window.setTimeout(resolve, 900))
      setBans((current) => current.filter((row) => row.auth_user_id !== ban.auth_user_id))
      setBanFeedback((current) => ({ ...current, [ban.auth_user_id]: undefined }))
    } else {
      const reason = banReasons[ban.auth_user_id]?.trim() || null
      setBans((current) => current.map((row) => row.auth_user_id === ban.auth_user_id
        ? { ...row, banned_until: result.data.banned_until ?? null, reason, created_at: new Date().toISOString(), created_by: auth.email }
        : row))
    }
    setPendingBanAction(null)
  }

  const runBanNameReset = async (ban: AdminChatBan) => {
    const actionKey = `${ban.auth_user_id}:reset-name`
    setPendingBanAction(actionKey)
    setBansError(null)
    setBanFeedback((current) => ({ ...current, [ban.auth_user_id]: undefined }))
    const result = await resetAdminDisplayName(ban.auth_user_id)
    if (!result.ok) {
      if (result.error === 'forbidden') setError('forbidden')
      if (isDeletedAccountError(result.error)) {
        setBans((current) => current.map((row) => row.auth_user_id === ban.auth_user_id
          ? { ...row, account_deleted: true }
          : row))
      }
      setBanFeedback((current) => ({ ...current, [ban.auth_user_id]: { kind: 'error', text: nameResetErrorText(result.error) } }))
      setPendingBanAction(null)
      return
    }
    setBans((current) => current.map((row) => row.auth_user_id === ban.auth_user_id
      ? { ...row, display_name: result.data.display_name }
      : row))
    setBanFeedback((current) => ({ ...current, [ban.auth_user_id]: { kind: 'success', text: `Nome redefinido: ${result.data.display_name}` } }))
    setPendingBanAction(null)
    setNameResetLogVersion((version) => version + 1)
  }

  // Each load runs when its own inputs change, never because a loader was redefined by a render.
  const queueLoad = useEffectEvent(() => { queueMicrotask(() => { void load() }) })
  const queueReports = useEffectEvent(() => { queueMicrotask(() => { void loadReports(false) }) })
  const queueBans = useEffectEvent(() => { queueMicrotask(() => { void loadBans() }) })

  useEffect(() => {
    queueLoad()
  }, [auth.isRegistered, auth.email])

  useEffect(() => {
    if (activeTab !== 'reports') return
    queueReports()
  }, [activeTab, reportFilter])

  useEffect(() => {
    if (activeTab !== 'bans') return
    queueBans()
  }, [activeTab])

  const analytics = data?.analytics as ExtendedAnalytics | undefined
  const memberRows = useMemo(() => {
    if (!analytics) return []
    if (memberListView === 'active') {
      return (data?.activeMembers ?? []).map((member) => ({ member, payment: member.paymentHistory?.[0] ?? null }))
        .sort((a, b) => compareMemberTableRows(a, b, memberSort.key, memberSort.direction))
    }
    const rows: MemberTableRow[] = analytics.filteredMembers.flatMap((member) => {
      const history = member.paymentHistory ?? []
      if (analytics.filters.filterBy === 'paid_until') return [{ member, payment: history[0] ?? null }]
      return history
        .filter((payment) => {
          const day = dayKeyForIso(payment.paymentAt)
          return !!day && day >= analytics.filters.dateFrom && day <= analytics.filters.dateTo
        })
        .map((payment) => ({ member, payment }))
    })
    return rows.sort((a, b) => compareMemberTableRows(a, b, memberSort.key, memberSort.direction))
  }, [analytics, data, memberListView, memberSort])
  const visibleMemberCount = new Set(memberRows.map((row) => row.member.id)).size
  const sortMemberRows = (key: MemberTableSortKey) => {
    setMemberSort((current) => current.key === key
      ? { key, direction: current.direction === 'asc' ? 'desc' : 'asc' }
      : { key, direction: key === 'method' ? 'asc' : 'desc' })
  }
  const ratingSuggestions = data?.ratingSuggestions ?? []
  const sectionLoading = activeTab === 'members' ? loading : activeTab === 'reports' ? reportsLoading : activeTab === 'bans' ? bansLoading : false
  const sectionBusy = activeTab === 'reports' ? !!pendingReportAction : activeTab === 'bans' ? !!pendingBanAction : false
  const sectionSummary = activeTab === 'members'
    ? (data ? `Atualizado em ${fmtDate(data.generatedAt)}` : 'Painel privado de pagamentos e tentativas de assinatura.')
    : activeTab === 'referrals' ? L('Códigos, primeiras compras, comissões e repasses.', 'Codes, first purchases, commissions and payouts.', 'Códigos, primeras compras, comisiones y pagos.')
    : activeTab === 'reports'
      ? `${reportsTotal} ${reportsTotal === 1 ? 'denúncia' : 'denúncias'} neste filtro.`
      : `${bans.length} ${bans.length === 1 ? 'ban ativo' : 'bans ativos'}.`

  const refreshActiveTab = () => {
    if (activeTab === 'members') return load()
    if (activeTab === 'referrals') { setReferralRefresh(value => value + 1); return }
    if (activeTab === 'reports') return loadReports(false)
    return loadBans()
  }

  if (!auth.cloudEnabled) {
    return (
      <main className="admin-page">
        <BackButton variant="ghost" onClick={onHome} />
        <h1 className="display">Admin</h1>
        <p>Supabase não está configurado neste ambiente.</p>
      </main>
    )
  }

  if (!auth.ready) {
    return <main className="admin-page"><h1 className="display">Admin</h1><p>Carregando sessão…</p></main>
  }

  if (!auth.isRegistered) {
    return (
      <main className="admin-page">
        <BackButton variant="ghost" onClick={onHome} />
        <h1 className="display">Admin</h1>
        <p>Entre para acessar este painel.</p>
        <button className="btn green" onClick={onSignIn}>Entrar</button>
      </main>
    )
  }

  if (error === 'forbidden') {
    return (
      <main className="admin-page">
        <BackButton variant="ghost" onClick={onHome} />
        <h1 className="display">Acesso negado</h1>
        <p>Este painel é restrito ao administrador.</p>
      </main>
    )
  }

  return (
    <main className="admin-page">
      <div className="admin-head">
        <div>
          <BackButton variant="ghost" onClick={onHome} />
          <h1 className="display">Admin</h1>
          <p>{sectionSummary}</p>
        </div>
        <button
          className="btn mini"
          disabled={sectionLoading || sectionBusy}
          onClick={() => void refreshActiveTab()}
        >
          {sectionLoading ? 'Atualizando…' : 'Atualizar'}
        </button>
      </div>

      <div className="admin-tabs admin-main-tabs" role="tablist" aria-label="Seções do painel">
        <button className={activeTab === 'members' ? 'active' : ''} onClick={() => setActiveTab('members')}>Membros</button>
        <button className={activeTab === 'referrals' ? 'active' : ''} onClick={() => setActiveTab('referrals')}>{L('Indicações', 'Referrals', 'Referidos')}</button>
        <button className={activeTab === 'reports' ? 'active' : ''} onClick={() => setActiveTab('reports')}>Denúncias</button>
        <button className={activeTab === 'bans' ? 'active' : ''} onClick={() => setActiveTab('bans')}>Banidos</button>
      </div>

      {error && error !== 'forbidden' && <div className="admin-alert">Erro: {error}</div>}
      {activeTab === 'members' && !data && !error && <p>Carregando dados…</p>}
      {activeTab === 'referrals' && <AdminReferrals key={referralRefresh} />}

      {activeTab === 'members' && data && (
        <>
          {analytics ? (
            <section className="admin-members-analytics" aria-label="Analytics de membros">
              <div className="admin-analytics-title">
                <div>
                  <span className="admin-analytics-eyebrow">Membros</span>
                  <h2>Visão geral de receita e renovação</h2>
                  <p>Pagamentos aprovados e vigência efetiva, em dias de America/Sao_Paulo.</p>
                </div>
                <span className="admin-analytics-version">dados v{analytics.version}</span>
              </div>

              <AnalyticsStats>
                <AnalyticsStat label="Membros ativos" value={analytics.headline.activeMembers} detail="acesso válido, inclusive sem vencimento" />
                <AnalyticsStat label="Novos em 7 dias" value={analytics.headline.newThisWeek} detail="primeiro pagamento registrado" />
                <AnalyticsStat label="Vencem em 7 dias" value={analytics.headline.expiringIn7Days} detail="inclui hoje" />
                <AnalyticsStat label="Cartão" value={analytics.headline.activeByMethod.card} detail="ativos" />
                <AnalyticsStat label="PIX" value={analytics.headline.activeByMethod.pix} detail="ativos" />
                <AnalyticsStat label="Loja" value={analytics.headline.activeByMethod.store} detail="ativos" />
                <AnalyticsStat label="Método não identificado" value={analytics.headline.activeByMethod.unknown} detail="incluídos no total de ativos" />
              </AnalyticsStats>

              {analytics.checkoutHealth && remoteFlag('admin_checkout_health') && <CheckoutHealth rows={analytics.checkoutHealth} />}

              <div className="admin-analytics-filters" aria-label="Filtros da seção de membros">
                <fieldset>
                  <legend>Período de pagamentos e vencimentos</legend>
                  <div className="admin-segmented-control">
                    <button type="button" aria-pressed={filterBy === 'payment'} onClick={() => applyFilterBy('payment')}>Pagamento</button>
                    <button type="button" aria-pressed={filterBy === 'paid_until'} onClick={() => applyFilterBy('paid_until')}>Vencimento</button>
                  </div>
                </fieldset>
                <label>De<input type="date" value={dateFrom} max={dateTo} onChange={(event) => setDateFrom(event.target.value)} /></label>
                <label>Até<input type="date" value={dateTo} min={dateFrom} onChange={(event) => setDateTo(event.target.value)} /></label>
                <div className="admin-quick-ranges" aria-label="Atalhos de período">
                  {[7, 30, 90].map((days) => <button type="button" key={days} onClick={() => applyQuickRange(days)}>{days}d</button>)}
                </div>
                <button type="button" className="admin-apply-filter" disabled={loading || !dateFrom || !dateTo || dateFrom > dateTo} onClick={() => { setMemberListView('period'); void load() }}>
                  {loading ? 'Atualizando…' : 'Aplicar'}
                </button>
              </div>

              {data.warnings?.length ? <div className="admin-analytics-warning">Avisos: {data.warnings.join(' · ')}</div> : null}

              <div className="admin-analytics-charts">
                {analytics.paymentsPerDay ? <PaymentsChart rows={analytics.paymentsPerDay} /> : <p>Dados de pagamentos indisponíveis. Atualize o painel.</p>}
                <ProjectionChart rows={analytics.renewalProjection} metric="count" />
                <ProjectionChart rows={analytics.renewalProjection} metric="estimatedBrl" />
              </div>
              <p className="admin-estimate-footnote">
                <strong>Estimativa, não receita garantida.</strong> Cada acesso com vencimento nos próximos 30 dias conta uma vez, mesmo se a renovação automática estiver cancelada. PIX pode ser avulso ou recorrente. O valor usa a última cobrança registrada em BRL; sem ela, estima R$ 10 para mensal recorrente, R$ 12 para PIX avulso e R$ 90 para anual. Acessos sem vencimento não entram na projeção. Preços de loja podem variar.
              </p>

              {analytics.business
                ? <BusinessSection business={analytics.business} ga4={analytics.ga4} />
                : <div className="admin-alert">A função admin-members ainda não retornou o bloco de negócio.</div>}

              <section className="admin-member-list" aria-labelledby="admin-member-list-title">
                <div className="admin-member-list-head">
                  <div>
                    <h3 id="admin-member-list-title">{memberListView === 'active' ? 'Todos os membros ativos' : 'Registros no período'}</h3>
                    <p>{memberListView === 'active' ? 'Uma linha por conta com acesso válido, sem filtro de datas.' : analytics.filters.filterBy === 'payment' ? 'Uma linha por cobrança distinta no intervalo.' : 'Uma linha por conta com vencimento no intervalo.'}</p>
                  </div>
                  <div className="admin-segmented-control">
                    <button type="button" aria-pressed={memberListView === 'active'} onClick={() => setMemberListView('active')}>Ativos agora</button>
                    <button type="button" aria-pressed={memberListView === 'period'} onClick={() => setMemberListView('period')}>No período</button>
                  </div>
                  <strong>{visibleMemberCount} {visibleMemberCount === 1 ? 'membro' : 'membros'} · {memberRows.length} {memberRows.length === 1 ? 'registro' : 'registros'}</strong>
                </div>
                <div className="admin-analytics-table-wrap" onFocus={revealFocusedCell}>
                  <table className="admin-analytics-table admin-members-table">
                    <thead>
                      <tr>
                        <th>Membro</th>
                        <th>Status</th>
                        <SortableHeader label="Método" sortKey="method" activeKey={memberSort.key} direction={memberSort.direction} onSort={sortMemberRows} />
                        <SortableHeader label="Nº do pagamento" sortKey="paymentSequence" activeKey={memberSort.key} direction={memberSort.direction} onSort={sortMemberRows} />
                        <SortableHeader label="Pagamento" sortKey="paymentAt" activeKey={memberSort.key} direction={memberSort.direction} onSort={sortMemberRows} />
                        <SortableHeader label="Vencimento" sortKey="paidUntil" activeKey={memberSort.key} direction={memberSort.direction} onSort={sortMemberRows} />
                        <SortableHeader label="Valor" sortKey="amount" activeKey={memberSort.key} direction={memberSort.direction} onSort={sortMemberRows} />
                        <th>Plano</th>
                      </tr>
                    </thead>
                    <tbody>
                      {memberRows.length ? memberRows.map(({ member, payment }) => {
                        const method = payment?.method ?? adminProviderPaymentMethod(member.provider)
                        return (
                          <tr key={`${member.id}:${payment?.provider ?? 'member'}:${payment?.attemptKey ?? member.paidUntil ?? 'sem-data'}`}>
                            <td><strong>{member.email ?? 'sem email'}</strong><small>{member.id}</small><PaymentHistory payments={member.paymentHistory ?? []} /></td>
                            <td><StatusPill status={member.memberStatus} /></td>
                            <td><span className={`admin-method-label is-${method}`}><i aria-hidden="true" />{methodLabels[method]}</span></td>
                            <td>{payment ? <strong>{payment.paymentSequence}º pagamento</strong> : 'Sem histórico'}</td>
                            <td>{fmtDate(payment?.paymentAt ?? null)}</td>
                            <td>{member.memberStatus === 'active' && !member.paidUntil ? 'Sem vencimento' : fmtDate(member.paidUntil)}</td>
                            <td>{fmtPaymentMoney(payment)}</td>
                            <td>{payment?.plan ?? '—'}</td>
                          </tr>
                        )
                      }) : <tr><td colSpan={8}>Nenhum membro encontrado neste período.</td></tr>}
                    </tbody>
                  </table>
                </div>
              </section>
            </section>
          ) : (
            <div className="admin-alert">A função admin-members ainda não retornou o bloco analytics v1.</div>
          )}

          <section className="admin-section admin-membership-promos">
            <div className="admin-section-head">
              <h2>{L('Promoções vitalícias', 'Lifetime promos', 'Promociones vitalicias')}</h2>
              <span className="admin-collapse-meta">
                {promos.filter((promo) => promo.active).length} {L('aberta(s)', 'open', 'abierta(s)')}
              </span>
            </div>
            {promoError && <p className="admin-error">{promoError}</p>}
            <div className="admin-table-wrap">
              <table className="admin-table">
                <thead>
                  <tr>
                    <th>{L('Promo', 'Promo', 'Promo')}</th>
                    <th>{L('Preço', 'Price', 'Precio')}</th>
                    <th>{L('Restam', 'Remaining', 'Quedan')}</th>
                    <th>{L('Abre', 'Opens', 'Abre')}</th>
                    <th>{L('Fecha', 'Closes', 'Cierra')}</th>
                    <th>{L('Ação', 'Action', 'Acción')}</th>
                  </tr>
                </thead>
                <tbody>
                  {promos.length ? promos.map((promo) => (
                    <tr key={promo.key}>
                      <td><strong>{promo.key}</strong><small>{promo.active ? L('aberta', 'open', 'abierta') : L('fechada', 'closed', 'cerrada')}</small></td>
                      <td>R${promo.amount_brl}</td>
                      <td>{promo.remaining}</td>
                      <td>
                        <input
                          type="datetime-local"
                          aria-label={`${promo.key} ${L('abre', 'opens', 'abre')}`}
                          value={promoWindows[promo.key]?.startsAt ?? ''}
                          onChange={(e) => setPromoWindow(promo.key, 'startsAt', e.target.value)}
                        />
                      </td>
                      <td>
                        <input
                          type="datetime-local"
                          aria-label={`${promo.key} ${L('fecha', 'closes', 'cierra')}`}
                          value={promoWindows[promo.key]?.endsAt ?? ''}
                          onChange={(e) => setPromoWindow(promo.key, 'endsAt', e.target.value)}
                        />
                      </td>
                      <td>
                        <button type="button" disabled={pendingPromo === promo.key} onClick={() => { void savePromo(promo.key, true) }}>
                          {L('salvar', 'save', 'guardar')}
                        </button>
                        <button type="button" disabled={pendingPromo === promo.key} onClick={() => { void savePromo(promo.key, false) }}>
                          {L('fechar', 'close', 'cerrar')}
                        </button>
                      </td>
                    </tr>
                  )) : (
                    <tr><td colSpan={6}>{L('Nenhuma promoção configurada.', 'No promo configured.', 'Ninguna promoción configurada.')}</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </section>

          <section className="admin-section admin-rating-suggestions">
            <div className="admin-section-head">
              <h2>{L('Sugestões pendentes', 'Pending suggestions', 'Sugerencias pendientes')}</h2>
              <span className="admin-collapse-meta">
                {ratingSuggestions.length} {ratingSuggestions.length === 1 ? L('registro', 'record', 'registro') : L('registros', 'records', 'registros')}
              </span>
            </div>
            <div className="admin-table-wrap">
              <table className="admin-table admin-suggestions-table">
                <thead>
                  <tr>
                    <th>{L('Pool', 'Pool', 'Pool')}</th>
                    <th>{L('Time', 'Team', 'Equipo')}</th>
                    <th>{L('Jogador', 'Player', 'Jugador')}</th>
                    <th>OVR</th>
                    <th>{L('Motivo', 'Reason', 'Motivo')}</th>
                    <th>{L('Usuário', 'User', 'Usuario')}</th>
                    <th>{L('Quando', 'When', 'Cuando')}</th>
                  </tr>
                </thead>
                <tbody>
                  {ratingSuggestions.length ? ratingSuggestions.map((suggestion) => (
                    <tr key={suggestion.id}>
                      <td><strong>{suggestion.pool}</strong><small>{suggestion.status}</small></td>
                      <td>{suggestion.team}</td>
                      <td>{suggestion.player}</td>
                      <td>{suggestion.suggested_overall}</td>
                      <td>{suggestion.reason}</td>
                      <td><span className="admin-code">{suggestion.user_id}</span></td>
                      <td>{fmtDate(suggestion.created_at)}</td>
                    </tr>
                  )) : (
                    <tr><td colSpan={7}>{L('Nenhuma sugestão pendente.', 'No pending suggestions.', 'No hay sugerencias pendientes.')}</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </section>

        </>
      )}

      {(activeTab === 'reports' || activeTab === 'bans') && (
        <AdminNameResets onReset={() => setNameResetLogVersion((version) => version + 1)} />
      )}

      {activeTab === 'reports' && (
        <section className="admin-section admin-reports">
          <div className="admin-section-head">
            <h2>Denúncias de chat</h2>
            <div className="admin-tabs" aria-label="Filtro de denúncias">
              <button disabled={!!pendingReportAction} className={reportFilter === 'open' ? 'active' : ''} onClick={() => setReportFilter('open')}>abertas</button>
              <button disabled={!!pendingReportAction} className={reportFilter === 'all' ? 'active' : ''} onClick={() => setReportFilter('all')}>todas</button>
            </div>
          </div>
          {reportError && <div className="admin-alert">Erro: {reportError}</div>}
          {reportsLoading && !reports.length && <p>Carregando denúncias…</p>}
          <div className="admin-table-wrap">
            <table className="admin-table admin-reports-table">
              <thead>
                <tr><th>Autor</th><th>Mensagem</th><th>Sala / quando</th><th>Denunciante</th><th>Contexto</th><th>Ações</th></tr>
              </thead>
              <tbody>
                {reports.length ? reports.map((report) => {
                  const busy = pendingReportAction?.startsWith(`${report.id}:`) === true
                  const hasAuthor = !!report.author_auth_user_id
                  const authorDeleted = report.author_account_deleted === true
                  const banLabel = reportBanLabel(report)
                  const feedback = reportFeedback[report.id]
                  return (
                    <tr key={report.id} aria-busy={busy}>
                      <td>
                        <strong>{report.author_display_name ?? report.author_name}</strong>
                        {report.author_display_name && report.author_display_name !== report.author_name && (
                          <small>na denúncia: {report.author_name}</small>
                        )}
                        <AdminAccessTier tier={report.membership_tier} />
                        <small>{shortId(report.author_auth_user_id)}</small>
                        {authorDeleted && <small className="admin-account-deleted">{deletedAccountText()}</small>}
                        {banLabel && <span className="admin-chat-ban-badge">{banLabel}</span>}
                      </td>
                      <td>
                        <ReportReason report={report} />
                        <span className="admin-report-body">{report.body}</span>
                        <small>mensagem em {fmtDate(report.message_created_at)}</small>
                      </td>
                      <td>
                        <strong>{report.room_code ?? '—'}</strong>
                        <small>denunciada em {fmtDate(report.created_at)}</small>
                        <StatusPill status={report.status} />
                      </td>
                      <td>
                        <strong>{report.reporter_name ?? 'sem nome'}</strong>
                        <small>{shortId(report.reporter_auth_user_id)}</small>
                      </td>
                      <td><ReportContext report={report} /></td>
                      <td>
                        <div className="admin-report-actions">
                          <button className="btn mini" disabled={busy || report.status === 'resolved'} onClick={() => void runReportAction(report, 'resolve')}>
                            {pendingReportAction === `${report.id}:resolve` ? '…' : 'Resolver'}
                          </button>
                          <button className="btn mini" disabled={busy || !hasAuthor} onClick={() => void runReportAction(report, 'ban-7d')}>
                            {pendingReportAction === `${report.id}:ban-7d` ? '…' : 'Ban chat 7d'}
                          </button>
                          <button className="btn mini" disabled={busy || !hasAuthor} onClick={() => void runReportAction(report, 'ban-permanent')}>
                            {pendingReportAction === `${report.id}:ban-permanent` ? '…' : 'Ban permanente'}
                          </button>
                          <button className="btn mini" disabled={busy || !hasAuthor} onClick={() => void runReportAction(report, 'unban')}>
                            {pendingReportAction === `${report.id}:unban` ? '…' : 'Desbanir'}
                          </button>
                          <button
                            className="btn mini"
                            disabled={busy || !hasAuthor || authorDeleted}
                            title={authorDeleted ? deletedAccountText() : undefined}
                            onClick={() => void runReportNameReset(report)}
                          >
                            {pendingReportAction === `${report.id}:reset-name` ? '…' : 'Resetar nome'}
                          </button>
                          {feedback && (
                            <span
                              className={`admin-report-feedback is-${feedback.kind}`}
                              role={feedback.kind === 'error' ? 'alert' : 'status'}
                            >
                              {feedback.text}
                            </span>
                          )}
                        </div>
                      </td>
                    </tr>
                  )
                }) : (
                  <tr><td colSpan={6}>{reportsLoading ? 'Carregando denúncias…' : 'Nenhuma denúncia neste filtro.'}</td></tr>
                )}
              </tbody>
            </table>
          </div>
          {reports.length < reportsTotal && (
            <button className="btn mini admin-load-more" disabled={reportsLoading || !!pendingReportAction} onClick={() => void loadReports(true)}>
              {reportsLoading ? 'Carregando…' : 'Carregar mais'}
            </button>
          )}
        </section>
      )}

      {activeTab === 'bans' && (
        <section className="admin-section admin-bans">
          <div className="admin-section-head">
            <h2>Banidos do chat</h2>
          </div>
          {bansError && <div className="admin-alert">Erro: {bansError}</div>}
          {bansLoading && !bans.length && <p>Carregando bans…</p>}
          <div className="admin-table-wrap">
            <table className="admin-table">
              <thead>
                <tr><th>Nick atual</th><th>Email</th><th>Ban</th><th>Motivo</th><th>Quando / por quem</th><th>Ações</th></tr>
              </thead>
              <tbody>
                {bans.length ? bans.map((ban) => {
                  const busy = pendingBanAction?.startsWith(`${ban.auth_user_id}:`) === true
                  const feedback = banFeedback[ban.auth_user_id]
                  const accountDeleted = ban.account_deleted === true
                  return (
                    <tr key={ban.auth_user_id} aria-busy={busy}>
                      <td>
                        <strong>
                          {ban.display_name ?? 'sem nome'}
                        </strong>
                        <AdminAccessTier tier={ban.membership_tier} />
                        <small>{shortId(ban.auth_user_id)}</small>
                        {accountDeleted && <small className="admin-account-deleted">{deletedAccountText()}</small>}
                      </td>
                      <td><strong>{ban.email ?? 'sem email'}</strong></td>
                      <td>{ban.banned_until === null ? 'Permanente' : `até ${fmtDate(ban.banned_until)}`}</td>
                      <td>{ban.reason ?? '—'}</td>
                      <td>
                        <strong>{fmtDate(ban.created_at)}</strong>
                        <small>{ban.created_by ?? '—'}</small>
                      </td>
                      <td>
                        <div className="admin-report-actions">
                          <input
                            type="text"
                            value={banReasons[ban.auth_user_id] ?? ''}
                            maxLength={200}
                            disabled={busy}
                            aria-label={`Motivo do ban de ${ban.display_name ?? ban.email ?? ban.auth_user_id}`}
                            placeholder="Motivo do ban (opcional)"
                            onChange={(event) => setBanReasons((current) => ({ ...current, [ban.auth_user_id]: event.target.value }))}
                          />
                          {dashboardBanDurations.map((duration) => (
                            <button
                              key={duration.hours}
                              className="btn mini"
                              disabled={busy}
                              onClick={() => void runBanAction(ban, { banHours: duration.hours, label: duration.label })}
                            >
                              {pendingBanAction === `${ban.auth_user_id}:ban-${duration.hours}` ? '…' : duration.label}
                            </button>
                          ))}
                          <button className="btn mini" disabled={busy} onClick={() => void runBanAction(ban, { banPermanent: true, label: 'Ban permanente' })}>
                            {pendingBanAction === `${ban.auth_user_id}:ban-permanent` ? '…' : 'Ban permanente'}
                          </button>
                          <button className="btn mini" disabled={busy} onClick={() => void runBanAction(ban, { unban: true, label: 'Desbanido' })}>
                            {pendingBanAction === `${ban.auth_user_id}:unban` ? '…' : 'Desbanir'}
                          </button>
                          <button
                            className="btn mini"
                            disabled={busy || accountDeleted}
                            title={accountDeleted ? deletedAccountText() : undefined}
                            onClick={() => void runBanNameReset(ban)}
                          >
                            {pendingBanAction === `${ban.auth_user_id}:reset-name` ? '…' : 'Resetar nome'}
                          </button>
                          {feedback && (
                            <span
                              className={`admin-report-feedback is-${feedback.kind}`}
                              role={feedback.kind === 'error' ? 'alert' : 'status'}
                            >
                              {feedback.text}
                            </span>
                          )}
                        </div>
                      </td>
                    </tr>
                  )
                }) : (
                  <tr><td colSpan={6}>{bansLoading ? 'Carregando bans…' : 'Nenhum ban ativo.'}</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {activeTab === 'bans' && (
        <section className="admin-section admin-bans admin-moderation-log">
          <div className="admin-section-head">
            <h2>{L('Ações de moderadores', 'Moderator actions', 'Acciones de moderadores')}</h2>
          </div>
          {moderationLogError && <div className="admin-alert">{L('Erro', 'Error', 'Error')}: {moderationLogError}</div>}
          <div className="admin-table-wrap">
            <table className="admin-table">
              <thead>
                <tr>
                  <th>{L('Quando', 'When', 'Cuándo')}</th>
                  <th>{L('Moderador', 'Moderator', 'Moderador')}</th>
                  <th>{L('Ação', 'Action', 'Acción')}</th>
                  <th>{L('Alvo', 'Target', 'Objetivo')}</th>
                  <th>{L('Sala', 'Room', 'Sala')}</th>
                  <th>{L('Motivo', 'Reason', 'Motivo')}</th>
                  <th>{L('Ban anterior', 'Previous ban', 'Baneo anterior')}</th>
                  <th>{L('Chat', 'Chat', 'Chat')}</th>
                </tr>
              </thead>
              <tbody>
                {moderationLog.length ? moderationLog.map((entry) => (
                  <tr key={entry.id}>
                    <td>{fmtDate(entry.created_at)}</td>
                    <td>
                      <strong>{entry.actor_name ?? entry.actor_email ?? shortId(entry.actor_auth_user_id)}</strong>
                      <small>{entry.actor_email ?? shortId(entry.actor_auth_user_id)}</small>
                    </td>
                    <td>{moderationActionLabel(entry)}</td>
                    <td>
                      <strong>{entry.target_name ?? L('sem nome', 'no name', 'sin nombre')}</strong>
                      <small>{shortId(entry.target_auth_user_id)}</small>
                    </td>
                    <td>{entry.room_code ?? '—'}</td>
                    <td>{entry.reason ?? '—'}</td>
                    <td>{previousBanLabel(entry.previous_ban)}</td>
                    <td><ChatContext context={entry.context} /></td>
                  </tr>
                )) : (
                  <tr>
                    <td colSpan={8}>
                      {bansLoading
                        ? L('Carregando ações…', 'Loading actions…', 'Cargando acciones…')
                        : L('Nenhuma ação de moderador.', 'No moderator actions.', 'Ninguna acción de moderador.')}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {activeTab === 'bans' && <AdminNameResetLog version={nameResetLogVersion} />}
    </main>
  )
}
