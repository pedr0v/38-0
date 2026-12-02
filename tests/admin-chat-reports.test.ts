import { describe, expect, it } from 'vitest'
import { resolveOpenChatReports } from '../supabase/functions/_shared/adminChatReports'

type ReportRow = {
  id: string
  author_auth_user_id: string | null
  status: 'open' | 'resolved'
  resolved_at: string | null
}

type UpdateMode = 'normal' | 'stale-status' | 'empty-open' | 'concurrent-resolved'

class ReportsClient {
  constructor(public rows: ReportRow[], private readonly mode: UpdateMode = 'normal') {}

  from(table: string) {
    expect(table).toBe('multiplayer_chat_reports')
    return {
      update: (values: Record<string, unknown>) => {
        const filters: Array<[string, string]> = []
        const builder = {
          eq: (column: string, value: string) => {
            filters.push([column, value])
            return builder
          },
          select: async () => {
            const matching = this.rows.filter((report) => filters.every(([column, value]) => (
              String(report[column as keyof ReportRow]) === value
            )))
            if (this.mode === 'stale-status') return { data: matching.map((report) => ({ ...report })), error: null }
            if (this.mode === 'empty-open') return { data: [], error: null }
            if (this.mode === 'concurrent-resolved') {
              for (const report of matching) Object.assign(report, values)
              return { data: [], error: null }
            }
            for (const report of matching) Object.assign(report, values)
            return { data: matching.map((report) => ({ ...report })), error: null }
          },
        }
        return builder
      },
      select: () => ({
        eq: (_column: string, id: string) => ({
          maybeSingle: async () => ({ data: this.rows.find((report) => report.id === id) ?? null, error: null }),
        }),
      }),
    }
  }
}

function report(id: string, author = 'author-a'): ReportRow {
  return { id, author_auth_user_id: author, status: 'open', resolved_at: null }
}

describe('admin chat report resolution persistence', () => {
  it('persists every open report for the author and returns the resolved row ids', async () => {
    const client = new ReportsClient([report('report-1'), report('report-2'), report('report-3', 'author-b')])

    const result = await resolveOpenChatReports(client, { authorAuthUserId: 'author-a' }, 'report-1')

    expect(result.resolved_report_count).toBe(2)
    expect(result.resolved_report_ids).toEqual(['report-1', 'report-2'])
    expect(client.rows.map(({ id, status }) => ({ id, status }))).toEqual([
      { id: 'report-1', status: 'resolved' },
      { id: 'report-2', status: 'resolved' },
      { id: 'report-3', status: 'open' },
    ])
  })

  it('rejects a successful-looking mutation response that still says open', async () => {
    const client = new ReportsClient([report('report-1')], 'stale-status')

    await expect(resolveOpenChatReports(client, { reportId: 'report-1' }, 'report-1'))
      .rejects.toThrow('chat-report-resolution-not-persisted')
    expect(client.rows[0].status).toBe('open')
  })

  it('rejects an empty mutation response while the selected report remains open', async () => {
    const client = new ReportsClient([report('report-1')], 'empty-open')

    await expect(resolveOpenChatReports(client, { reportId: 'report-1' }, 'report-1'))
      .rejects.toThrow('chat-report-resolution-not-persisted')
  })

  it('accepts an empty mutation response only when a follow-up read sees a concurrent resolution', async () => {
    const client = new ReportsClient([report('report-1')], 'concurrent-resolved')

    const result = await resolveOpenChatReports(client, { reportId: 'report-1' }, 'report-1')

    expect(result).toMatchObject({ resolved_report_count: 0, resolved_report_ids: [] })
    expect(client.rows[0].status).toBe('resolved')
  })
})
