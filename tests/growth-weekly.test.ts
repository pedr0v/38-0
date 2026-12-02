import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  buildGrowthWeeklyMessage,
  formatBrl,
  formatCount,
  GROWTH_REPORT_WEEKS,
  growthWeeklyMarker,
  growthWeekRows,
  percentChange,
} from '../supabase/functions/_shared/growthWeekly'

const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8')

// One row as PostgREST returns it from public.growth_weekly_report.
function reportRow(weekStart: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    week_start: weekStart,
    new_accounts: 0,
    new_members: 0,
    approved_payments: 0,
    approved_brl: 0,
    approved_by_plan: {},
    cta_users: 0,
    cta_by_source: {},
    multiplayer_humans: 0,
    multiplayer_rooms: 0,
    daily_submitters: 0,
    friendships_accepted: 0,
    gifts: 0,
    emails_sent: 0,
    emails_visited: 0,
    emails_converted: 0,
    pix_expired_no_renewal: 0,
    presence_7d: null,
    share_links_created: 0,
    share_link_opens: 0,
    referral_accounts: 0,
    referral_members: 0,
    ...overrides,
  }
}

function tableLines(content: string): string[] {
  const lines = content.split('\n')
  const open = lines.indexOf('```')
  const close = lines.indexOf('```', open + 1)
  return lines.slice(open + 1, close)
}

function tableLine(content: string, label: string): string {
  const line = tableLines(content).find((candidate) => candidate.startsWith(label))
  if (!line) throw new Error(`missing table line ${label}`)
  return line
}

const currentWeek = reportRow('2026-09-14', {
  new_accounts: 812,
  new_members: 14,
  approved_payments: 61,
  approved_brl: '732.00',
  approved_by_plan: { pix: 40, card: 11, 'pix-recurring': 9 },
  cta_users: 410,
  cta_by_source: { multiplayer_champions: 120, home_locked_mode: 80 },
  multiplayer_humans: 1250,
  multiplayer_rooms: 310,
  daily_submitters: 620,
  friendships_accepted: 40,
  gifts: 1,
  emails_sent: 5400,
  emails_visited: 210,
  emails_converted: 3,
  pix_expired_no_renewal: 20,
  presence_7d: 2100,
})
const previousWeek = reportRow('2026-09-07', {
  new_accounts: 905,
  new_members: 19,
  approved_payments: 74,
  approved_brl: 901.5,
  approved_by_plan: { pix: 35, card: 20, 'patron-card': 2 },
  cta_users: 388,
  cta_by_source: { home_locked_mode: 60 },
  multiplayer_humans: 1180,
  multiplayer_rooms: 290,
  daily_submitters: 700,
  friendships_accepted: 35,
  gifts: 0,
  emails_sent: 3100,
  emails_visited: 150,
  emails_converted: 1,
  pix_expired_no_renewal: 25,
})

describe('growth weekly number formatting', () => {
  it('shows the change from the previous week in whole percent', () => {
    expect(percentChange(15, 10)).toBe('+50%')
    expect(percentChange(5, 10)).toBe('-50%')
    expect(percentChange(1, 3)).toBe('-67%')
    expect(percentChange(10, 10)).toBe('0%')
    expect(percentChange(0, 0)).toBe('0%')
    expect(percentChange(4, 0)).toBe('novo')
    expect(percentChange(0, 4)).toBe('-100%')
    expect(percentChange(5, null)).toBe('—')
    expect(percentChange(null, 5)).toBe('—')
  })

  it('writes pt-BR counts and reais without depending on Intl', () => {
    expect(formatCount(812)).toBe('812')
    expect(formatCount(5400)).toBe('5.400')
    expect(formatCount(1234567)).toBe('1.234.567')
    expect(formatCount(null)).toBe('—')
    expect(formatBrl(0)).toBe('0,00')
    expect(formatBrl(12)).toBe('12,00')
    expect(formatBrl(1234.5)).toBe('1.234,50')
    expect(formatBrl(null)).toBe('—')
  })
})

describe('growth weekly report rows', () => {
  it('reads PostgREST numbers and numeric strings, most recent week first', () => {
    const rows = growthWeekRows([previousWeek, currentWeek])

    expect(rows.map((row) => row.week_start)).toEqual(['2026-09-14', '2026-09-07'])
    expect(rows[0].approved_brl).toBe(732)
    expect(rows[1].approved_brl).toBe(901.5)
    expect(rows[0].presence_7d).toBe(2100)
    expect(rows[1].presence_7d).toBeNull()
    expect(rows[0].approved_by_plan).toEqual({ pix: 40, card: 11, 'pix-recurring': 9 })
  })

  it('drops breakdown values that are not numbers and uses 0 for a missing count', () => {
    const [row] = growthWeekRows([{
      week_start: '2026-09-14',
      cta_by_source: { home_locked_mode: '7', broken: 'x', nested: { a: 1 } },
    }])

    expect(row.cta_by_source).toEqual({ home_locked_mode: 7 })
    expect(row.new_accounts).toBe(0)
    expect(row.approved_by_plan).toEqual({})
  })

  it('rejects a response that is not a list of weeks', () => {
    expect(() => growthWeekRows(null)).toThrow('invalid-growth-report')
    expect(() => growthWeekRows([{ week_start: '14/09/2026' }])).toThrow('invalid-growth-report-week')
  })
})

describe('growth weekly Discord message', () => {
  const message = buildGrowthWeeklyMessage(growthWeekRows([currentWeek, previousWeek]))
  const content = message.payload.content

  it('marks the post with the week start for idempotency', () => {
    expect(GROWTH_REPORT_WEEKS).toBe(8)
    expect(message.weekStart).toBe('2026-09-14')
    expect(message.marker).toBe('growth-weekly:2026-09-14')
    expect(growthWeeklyMarker('2026-09-07')).toBe('growth-weekly:2026-09-07')
    expect(content.split('\n').at(-1)).toBe('-# growth-weekly:2026-09-14')
    expect(message.payload.allowed_mentions).toEqual({ parse: [] })
  })

  it('puts the closed week beside the week before it', () => {
    expect(content.split('\n')[0])
      .toBe('📊 **Painel do loop · semana de 14/09 a 20/09/2026** · Δ sobre 07/09 a 13/09')
    expect(tableLines(content)[0].trim().split(/\s+/)).toEqual(['14/09', '07/09', 'Δ'])
    expect(tableLine(content, 'Contas novas').split(/\s{2,}/)).toEqual(['Contas novas', '812', '905', '-10%'])
    expect(tableLine(content, 'Receita aprovada (R$)').split(/\s{2,}/))
      .toEqual(['Receita aprovada (R$)', '732,00', '901,50', '-19%'])
    expect(tableLine(content, 'Multiplayer: jogadores').split(/\s{2,}/))
      .toEqual(['Multiplayer: jogadores', '1.250', '1.180', '+6%'])
    expect(tableLine(content, 'Presentes').split(/\s{2,}/)).toEqual(['Presentes', '1', '0', 'novo'])
  })

  it('shows presence only for the closed week', () => {
    expect(tableLine(content, 'Presença 7 dias').split(/\s{2,}/)).toEqual(['Presença 7 dias', '2.100', '—', '—'])
  })

  it('lists every plan of both weeks, and only the top sources of the closed week', () => {
    const lines = tableLines(content)
    const payments = lines.findIndex((line) => line.startsWith('Pagamentos aprovados'))
    expect(lines.slice(payments + 1, payments + 5).map((line) => line.trim().split(/\s{2,}/))).toEqual([
      ['pix', '40', '35', '+14%'],
      ['card', '11', '20', '-45%'],
      ['pix-recurring', '9', '0', 'novo'],
      ['patron-card', '0', '2', '-100%'],
    ])
    expect(lines[payments + 5].startsWith('Receita aprovada (R$)')).toBe(true)

    const cta = lines.findIndex((line) => line.startsWith('CTA de membro (pessoas)'))
    // A source outside last week's top 8 has an unknown count, so it shows no change.
    expect(lines.slice(cta + 1, cta + 3).map((line) => line.trim().split(/\s{2,}/))).toEqual([
      ['multiplayer_champions', '120', '—', '—'],
      ['home_locked_mode', '80', '60', '+33%'],
    ])
    expect(lines[cta + 3].startsWith('Multiplayer: jogadores')).toBe(true)
  })

  it('cuts a long key in the middle, so plans with the same start stay apart', () => {
    const lines = tableLines(buildGrowthWeeklyMessage(growthWeekRows([reportRow('2026-09-14', {
      approved_by_plan: { 'patron-pix-recurring-lifetime-member': 2, 'patron-pix-lifetime-member': 1 },
    })])).payload.content)

    expect(lines.map((line) => line.trim().split(/\s{2,}/)[0])).toEqual(expect.arrayContaining([
      'patron-pix-recu…ifetime-member',
      'patron-pix-lifetime-member',
    ]))
  })

  it('aligns every table line to the same width', () => {
    const widths = new Set(tableLines(content).map((line) => line.length))
    expect(widths.size).toBe(1)
  })

  it('works without a previous week', () => {
    const single = buildGrowthWeeklyMessage(growthWeekRows([currentWeek])).payload.content
    expect(single.split('\n')[0]).toBe('📊 **Painel do loop · semana de 14/09 a 20/09/2026**')
    expect(tableLine(single, 'Contas novas').split(/\s{2,}/)).toEqual(['Contas novas', '812', '—', '—'])
  })

  it('refuses an empty report', () => {
    expect(() => buildGrowthWeeklyMessage([])).toThrow('growth-report-empty')
  })

  it('keeps client CTA text inside the code block and away from mentions', () => {
    const hostile = buildGrowthWeeklyMessage(growthWeekRows([
      reportRow('2026-09-14', { cta_by_source: { '```@everyone\n**bold**': 5, '': 1 } }),
    ])).payload.content

    expect(hostile.match(/```/g)).toHaveLength(2)
    expect(hostile).not.toContain('@everyone')
    expect(hostile).not.toContain('**bold**')
    expect(tableLines(hostile).some((line) => line.trim().startsWith('____everyone___bold__'))).toBe(true)
    expect(tableLines(hostile).some((line) => line.trim().startsWith('(vazio)'))).toBe(true)
  })

  it('stays inside the Discord content limit with long keys and large numbers', () => {
    const longKeys = (prefix: string) => Object.fromEntries(
      Array.from({ length: 8 }, (_, index) => [`${prefix}_${index}_${'x'.repeat(56)}`, 123456789 + index]),
    )
    const big = {
      new_accounts: 123456789,
      approved_brl: 123456789.99,
      approved_by_plan: longKeys('plan'),
      cta_by_source: longKeys('source'),
    }
    const worst = buildGrowthWeeklyMessage(growthWeekRows([
      reportRow('2026-09-14', big),
      reportRow('2026-09-07', { ...big, approved_by_plan: longKeys('old_plan') }),
    ]))

    expect(worst.payload.content.length).toBeLessThanOrEqual(2000)
    expect(worst.payload.content.endsWith('-# growth-weekly:2026-09-14')).toBe(true)
    expect(tableLines(worst.payload.content).every((line) => !/x{30}/.test(line))).toBe(true)
  })
})

describe('growth weekly wiring', () => {
  const migration = read('supabase/migrations/0123_growth_weekly.sql')
  // 0191 redefines the report on the view of payments, the one definition of a payment.
  const payments = read('supabase/migrations/0191_billing_payments.sql')
  const fn = read('supabase/functions/discord-growth-weekly/index.ts')

  it('keeps the report service-only', () => {
    for (const definition of [migration, payments]) {
      expect(definition).toContain('create or replace function public.growth_weekly_report(p_weeks integer default 8)')
      expect(definition).toContain('security definer\nset search_path = public')
      expect(definition).toContain("if coalesce(auth.role() = 'service_role', false) is not true then")
      expect(definition).toContain(
        'revoke all on function public.growth_weekly_report(integer) from public, anon, authenticated;',
      )
      expect(definition).toContain('grant execute on function public.growth_weekly_report(integer) to service_role;')
      expect(definition).not.toMatch(/grant execute on function public\.growth_weekly_report\(integer\) to (anon|authenticated)/)
      expect(definition).toContain('-- TODO L1/L5')
    }
    // The newest definition is 0191's.
    const definers = readdirSync(join(process.cwd(), 'supabase/migrations'))
      .filter((file) => file.endsWith('.sql'))
      .filter((file) => read(`supabase/migrations/${file}`).includes('function public.growth_weekly_report('))
      .sort()
    expect(definers.at(-1)).toBe('0191_billing_payments.sql')
  })

  it('counts payments from the service-only view, with no rule of its own', () => {
    const report = payments.slice(payments.indexOf('create or replace function public.growth_weekly_report'))
    expect(report).toContain('from public.billing_payments payment')
    expect(report).not.toContain('from public.billing_attempts')
    expect(payments).toContain('create or replace view public.billing_payments\nwith (security_invoker = true)')
    expect(payments).toContain('revoke all on public.billing_payments from public, anon, authenticated;')
    expect(payments).toContain('grant select on public.billing_payments to service_role;')
    expect(payments).not.toMatch(/grant [a-z, ]+ on public\.billing_payments to [a-z, ]*(anon|authenticated)/)
  })

  it('schedules the post on Monday at 12:00 UTC with the stored cron secret', () => {
    expect(migration).toContain("perform cron.schedule('discord-growth-weekly', '0 12 * * 1', v_command);")
    expect(migration).toContain("where job.jobname = 'email-automation-hourly'")
    expect(migration).toContain("replace(p_source_command, '/email-automation''', '/discord-growth-weekly''')")
    expect(migration).toContain("p_source_command ilike '%x-cron-secret%'")
    expect(migration).not.toMatch(/eyJ[A-Za-z0-9_-]{10,}/)
  })

  it('keeps the SQL payment rules in step with the admin dashboard', () => {
    const dashboard = read('supabase/functions/_shared/adminPayments.ts')

    expect(dashboard).toContain('if (/^(subscription|customer|refund|dispute):/.test(id)) return false')
    expect(payments).toContain("attempt.attempt_key !~ '^(subscription|customer|refund|dispute):'")
    expect(dashboard).toContain(
      "if (event.startsWith('customer.subscription.') || event.startsWith('refund.') || event.startsWith('charge.dispute.')) return false",
    )
    expect(payments).toContain(
      "coalesce(attempt.event_type, '') !~ '^(customer\\.subscription\\.|refund\\.|charge\\.dispute\\.)'",
    )
    expect(dashboard).toContain("if (attempt.provider === 'woovi' && /^(attempt|event):/.test(id)) return false")
    expect(payments).toContain("not (attempt.provider = 'woovi' and attempt.attempt_key ~ '^(attempt|event):')")
    expect(dashboard).toContain("attempt.paymentId ? `payment:${attempt.paymentId}` : attempt.attemptKey ?? ''")
    expect(payments).toContain("nullif(btrim(attempt.payment_id), '') as payment_id")
    expect(payments).toContain("coalesce('payment:' || evidence.payment_id, evidence.attempt_key)")
    // Among the rows of one payment, the payment's own row dates it, as the dashboard's 'recorded' date.
    expect(dashboard).toContain("const immutableRecord = /^(payment|charge|installment):/.test(row.attemptKey ?? '')")
    expect(payments).toContain("(evidence.attempt_key ~ '^(payment|charge|installment):') desc,")
  })

  // Skipped in the public repository: it reads the environment template, which stays private.
  it.skip('reads 8 weeks, honors the dry run and checks the marker before it posts', () => {
    expect(fn).toContain("admin.rpc('growth_weekly_report', { p_weeks: GROWTH_REPORT_WEEKS })")
    expect(fn).toContain('if (!isCronAuthorizedRequest(req))')
    expect(fn).toContain("searchParams.get('dry') === '1'")
    expect(fn).toContain("requiredEnv('DISCORD_GROWTH_CHANNEL_ID')")
    expect(fn.indexOf('if (dry)')).toBeLessThan(fn.indexOf("requiredEnv('DISCORD_GROWTH_CHANNEL_ID')"))
    expect(fn.indexOf('hasPostedMarker(channelId, message.marker)')).toBeGreaterThan(-1)
    expect(fn.indexOf('hasPostedMarker(channelId, message.marker)')).toBeLessThan(fn.indexOf("discordBot('POST'"))
    expect(read('.env.example')).toContain('DISCORD_GROWTH_CHANNEL_ID=')
  })

  it('shares one idempotency check with the daily podium', () => {
    const discord = read('supabase/functions/_shared/discord.ts')
    const podium = read('supabase/functions/discord-daily-podium/index.ts')

    expect(discord).toContain('export async function hasPostedMarker(channelId: string, marker: string)')
    expect(podium).toContain('if (await hasPostedMarker(channelId, marker))')
    expect(podium).not.toContain('async function hasPostedPodium')
  })
})
