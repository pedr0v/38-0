type Row = Record<string, unknown>

type QueryResult = {
  data: unknown
  error: { message?: string } | null
}

type ReportUpdateQuery = {
  eq: (column: string, value: string) => ReportUpdateQuery
  select: (columns: string) => PromiseLike<QueryResult>
}

type ReportLookupQuery = {
  eq: (column: string, value: string) => {
    maybeSingle: () => PromiseLike<QueryResult>
  }
}

type ReportResolutionClient = {
  from: (table: 'multiplayer_chat_reports') => {
    update: (values: Row) => ReportUpdateQuery
    select: (columns: string) => ReportLookupQuery
  }
}

export type ChatReportResolutionScope =
  | { authorAuthUserId: string }
  | { reportId: string }

export interface ChatReportResolutionResult {
  resolved_report_count: number
  resolved_report_ids: string[]
  resolved_at: string | null
}

/**
 * Whether the account of a report author or ban target was deleted. profiles is 1:1 with
 * auth.users and goes with the account (on delete cascade), so an account id without a profile is a
 * deleted account. `profiles` null means they could not be read: nothing is claimed then.
 */
export function accountDeleted(authUserId: string | null, profiles: ReadonlyMap<string, unknown> | null): boolean {
  return !!authUserId && profiles !== null && !profiles.has(authUserId)
}

function row(value: unknown): Row {
  return value && typeof value === 'object' ? value as Row : {}
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

async function persistedReportStatus(
  admin: ReportResolutionClient,
  reportId: string,
): Promise<string | null> {
  const { data, error } = await admin
    .from('multiplayer_chat_reports')
    .select('status')
    .eq('id', reportId)
    .maybeSingle()
  if (error) throw new Error(error.message ?? 'chat-report-resolution-verify-failed')
  return text(row(data).status)
}

/**
 * Resolve reports and require a persisted resolved representation before returning success.
 * The selected report is re-read when PostgREST returns no mutation representation, which also
 * handles a concurrent admin resolving the same report between the lookup and update.
 */
export async function resolveOpenChatReports(
  adminClient: unknown,
  scope: ChatReportResolutionScope,
  expectedReportId?: string,
): Promise<ChatReportResolutionResult> {
  const admin = adminClient as ReportResolutionClient
  const resolvedAt = new Date().toISOString()
  let query = admin
    .from('multiplayer_chat_reports')
    .update({ status: 'resolved', resolved_at: resolvedAt })
    .eq('status', 'open')
  query = 'authorAuthUserId' in scope
    ? query.eq('author_auth_user_id', scope.authorAuthUserId)
    : query.eq('id', scope.reportId)
  const { data, error } = await query.select('id,status,resolved_at')
  if (error) throw new Error(error.message ?? 'chat-report-resolution-failed')

  const resolvedRows = (Array.isArray(data) ? data : []).map(row)
  if (resolvedRows.some((report) => report.status !== 'resolved' || !text(report.resolved_at))) {
    throw new Error('chat-report-resolution-not-persisted')
  }
  const resolvedReportIds = resolvedRows.map((report) => text(report.id)).filter((id): id is string => !!id)

  if (expectedReportId && !resolvedReportIds.includes(expectedReportId)) {
    const status = await persistedReportStatus(admin, expectedReportId)
    if (status !== 'resolved') throw new Error('chat-report-resolution-not-persisted')
  }

  return {
    resolved_report_count: resolvedReportIds.length,
    resolved_report_ids: resolvedReportIds,
    resolved_at: resolvedRows.length ? resolvedAt : null,
  }
}
