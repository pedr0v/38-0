// @vitest-environment jsdom
//
// How often the dashboard asks the server for each list. Every render defines its loaders again, so
// an effect that followed them would ask on every render; each list asks only when its own inputs
// change: the account, the open tab and the filter of the reports.
import { readFileSync } from 'node:fs'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { getSupabase } from '../src/lib/supabase'
import { remoteFlag } from '../src/remoteFlags'
import { AdminDashboard } from '../src/screens/AdminDashboard'
import { fetchAdminDashboard, fetchAdminReferrals, listChatModerationLog, listChatReports, type AdminChatReport, type AdminDashboardData, type AdminMember, type AdminPayment } from '../src/admin'
import { contrastRatio, createCssResolver, over } from './css-computed'

vi.mock('../src/lib/supabase', { spy: true })
vi.mock('../src/remoteFlags', { spy: true })
vi.mock('../src/authContext', () => ({
  useAuth: () => ({ cloudEnabled: true, ready: true, isRegistered: true, email: 'admin@example.com' }),
}))
vi.mock('../src/admin', async (original) => ({
  ...await original<typeof import('../src/admin')>(),
  fetchAdminDashboard: vi.fn(),
  fetchAdminReferrals: vi.fn(),
  listChatReports: vi.fn(),
  listChatModerationLog: vi.fn(),
}))

const styles = ['../src/index.css', '../src/screens/AdminDashboard.css']
  .map((path) => readFileSync(new URL(path, import.meta.url), 'utf8'))

afterEach(() => { cleanup(); vi.clearAllMocks(); delete document.documentElement.dataset.theme })

function dashboardData(): AdminDashboardData {
  return {
    responseVersion: 2, generatedAt: '2026-09-15T12:00:00.000Z',
    summary: { users: 0, profiles: 0, activeMembers: 0, expiredMembers: 0, attemptedNotPaid: 0,
      newMembersPerDay: 0, currentRevenueBrl: 0, projectedRevenueBrl: 0, newMembersWindowDays: 30,
      approvedPayments: 0, rejectedPayments: 0, pendingAttempts: 0 },
    activeMembers: [], members: [], attemptedNotPaid: [], attempts: [], ratingSuggestions: [], webhookEvents: [],
  }
}

// Lets the queued loads start and the answers land, so a load per render would show up.
async function settle() {
  for (let i = 0; i < 5; i += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
}

function mockLists() {
  vi.mocked(fetchAdminDashboard).mockResolvedValue({ ok: true, data: dashboardData() })
  vi.mocked(listChatReports).mockResolvedValue({ ok: true, data: { reports: [], total: 0, limit: 50, offset: 0 } })
  vi.mocked(listChatModerationLog).mockResolvedValue({ ok: true, data: { entries: [] } })
}

it('loads the dashboard once for the account, however many times the screen renders', async () => {
  mockLists()
  render(<AdminDashboard onHome={() => {}} onSignIn={() => {}} />)
  await screen.findByRole('button', { name: 'Denúncias' })
  await settle()
  fireEvent.click(screen.getByRole('button', { name: 'Denúncias' }))
  await settle()
  fireEvent.click(screen.getByRole('button', { name: 'Banidos' }))
  await settle()
  fireEvent.click(screen.getByRole('button', { name: 'Membros' }))
  await settle()
  expect(fetchAdminDashboard).toHaveBeenCalledTimes(1)
})

it('loads the reports when their tab opens and when their filter changes, and only then', async () => {
  mockLists()
  render(<AdminDashboard onHome={() => {}} onSignIn={() => {}} />)
  await screen.findByRole('button', { name: 'Denúncias' })
  await settle()
  expect(listChatReports).not.toHaveBeenCalled()

  fireEvent.click(screen.getByRole('button', { name: 'Denúncias' }))
  await settle()
  expect(listChatReports).toHaveBeenCalledTimes(1)
  expect(listChatReports).toHaveBeenLastCalledWith('open', 50, 0)

  fireEvent.click(await screen.findByRole('button', { name: 'todas' }))
  await settle()
  expect(listChatReports).toHaveBeenCalledTimes(2)
  expect(listChatReports).toHaveBeenLastCalledWith(undefined, 50, 0)

  fireEvent.click(screen.getByRole('button', { name: 'Banidos' }))
  await settle()
  expect(listChatReports).toHaveBeenCalledTimes(2)
})

it('loads the bans once when their tab opens', async () => {
  mockLists()
  render(<AdminDashboard onHome={() => {}} onSignIn={() => {}} />)
  await screen.findByRole('button', { name: 'Banidos' })
  await settle()
  expect(listChatModerationLog).not.toHaveBeenCalled()

  fireEvent.click(screen.getByRole('button', { name: 'Banidos' }))
  await settle()
  expect(listChatModerationLog).toHaveBeenCalledTimes(1)

  fireEvent.click(screen.getByRole('button', { name: 'Membros' }))
  await settle()
  expect(listChatModerationLog).toHaveBeenCalledTimes(1)
})

function checkoutHealthData(): AdminDashboardData {
  const empty = { opened: 0, completed: 0, alert: false }
  return { ...dashboardData(), analytics: {
    version: 2, timeZone: 'America/Sao_Paulo', successStatuses: ['approved'],
    filters: { filterBy: 'payment', dateFrom: '2026-09-01', dateTo: '2026-09-15' },
    headline: { activeMembers: 0, newThisWeek: 0, expiringIn7Days: 0, activeByMethod: { card: 0, pix: 0, store: 0, unknown: 0 } },
    entriesPerDay: [], renewalProjection: [], filteredMembers: [],
    checkoutHealth: { card: { opened: 5, completed: 0, alert: true }, pix: { opened: 7, completed: 3, alert: false },
      store: empty, unknown: empty },
  } }
}

it('shows 48-hour counts and names the stalled method only with the flag on', async () => {
  const flag = vi.mocked(remoteFlag).mockReturnValue(false)
  try {
    mockLists()
    vi.mocked(fetchAdminDashboard).mockResolvedValue({ ok: true, data: checkoutHealthData() })
    const view = render(<AdminDashboard onHome={() => {}} onSignIn={() => {}} />)
    await screen.findByText('Membros ativos')
    expect(screen.queryByText('Checkouts nas últimas 48 h')).toBeNull()
    flag.mockImplementation((key) => key === 'admin_checkout_health')
    view.rerender(<AdminDashboard onHome={() => {}} onSignIn={() => {}} />)
    expect(screen.getByText('Checkouts nas últimas 48 h')).toBeTruthy()
    expect(screen.getByRole('alert').textContent).toContain('Cartão')
    expect(screen.getByRole('alert').textContent).not.toContain('PIX')
    expect(screen.getByText('0 de 5')).toBeTruthy()
    expect(screen.getByText('3 de 7')).toBeTruthy()
  } finally {
    flag.mockRestore()
  }
})

it('hides the checkout section when the server does not send its counts', async () => {
  const flag = vi.mocked(remoteFlag).mockReturnValue(true)
  const data = checkoutHealthData()
  delete data.analytics!.checkoutHealth
  try {
    mockLists()
    vi.mocked(fetchAdminDashboard).mockResolvedValue({ ok: true, data })
    render(<AdminDashboard onHome={() => {}} onSignIn={() => {}} />)
    await screen.findByText('Membros ativos')
    expect(screen.queryByText('Checkouts nas últimas 48 h')).toBeNull()
  } finally {
    flag.mockRestore()
  }
})

it.each(['light', 'dark'])('keeps the checkout warning and captions at 4.5:1 or more in %s mode', async (theme) => {
  document.documentElement.dataset.theme = theme
  const flag = vi.mocked(remoteFlag).mockImplementation((key) => key === 'admin_checkout_health')
  try {
    mockLists()
    vi.mocked(fetchAdminDashboard).mockResolvedValue({ ok: true, data: checkoutHealthData() })
    render(<AdminDashboard onHome={() => {}} onSignIn={() => {}} />)
    const section = await screen.findByRole('region', { name: 'Checkouts nas últimas 48 h' })
    const plane = section.closest('.admin-members-analytics')!
    const captions = within(section).getAllByText('concluídos / abertos')
    expect(captions).toHaveLength(4)
    for (const width of [390, 1440]) {
      const css = createCssResolver(styles, { width })
      const contrast = (text: Element, box: Element) =>
        contrastRatio(css.textColor(text), over(css.background(box).color, css.background(plane).color))
      const alert = within(section).getByRole('alert')
      expect(contrast(alert, alert)).toBeGreaterThanOrEqual(4.5)
      for (const caption of captions) expect(contrast(caption, caption.closest('.admin-analytics-stat')!)).toBeGreaterThanOrEqual(4.5)
    }
  } finally {
    flag.mockRestore()
  }
})

function memberPanelData(): AdminDashboardData {
  const data = checkoutHealthData()
  const payment: AdminPayment = { provider: 'stripe', attemptKey: 'attempt-1', userId: 'member-1', status: 'approved', amount: 12,
    currency: 'BRL', plan: 'monthly', paymentAt: '2026-09-10T12:00:00.000Z', paymentSequence: 1, method: 'card' }
  const member: AdminMember = { id: 'member-1', email: 'member-1@example.com', createdAt: null, lastSignInAt: null,
    memberStatus: 'active', paid: true, provider: 'stripe', renewsAt: null, paidUntil: '2026-10-10T12:00:00.000Z',
    asaasCanceled: false, stripeCustomerId: null, asaasCustomerId: null, asaasSubscriptionId: null, asaasCheckoutId: null,
    nativeStorePlatform: null, nativeProductId: null, appleOriginalTransactionId: null, googleOrderId: null, attempts: 1,
    approvedPayments: 1, pendingAttempts: 0, failedAttempts: 0, latestAttemptAt: null, latestAttemptStatus: 'approved',
    paymentHistory: [payment] }
  data.activeMembers = [member]
  data.members = [member]
  data.analytics!.filteredMembers = [member]
  data.analytics!.paymentsPerDay = [{ date: '2026-09-10', payments: 1, newMembers: 1, repeatPayments: 0, deletedAccounts: 0, revenueBrl: 12 }]
  return data
}

it.each(['light', 'dark'])('keeps the small texts of the members panel at 4.5:1 or more in %s mode', async (theme) => {
  document.documentElement.dataset.theme = theme
  mockLists()
  vi.mocked(fetchAdminDashboard).mockResolvedValue({ ok: true, data: memberPanelData() })
  render(<AdminDashboard onHome={() => {}} onSignIn={() => {}} />)
  const plane = await screen.findByRole('region', { name: 'Analytics de membros' })
  const probe = plane.appendChild(document.createElement('span'))
  for (const width of [390, 1440]) {
    const css = createCssResolver(styles, { width })
    // SVG text is painted by `fill`, which the resolver does not read: resolve its value as a colour.
    const ink = (text: Element) => {
      const fill = css.winners(text).get('fill')
      if (!fill) return css.textColor(text)
      probe.style.color = fill.value
      return createCssResolver(styles, { width }).textColor(probe)
    }
    for (const selector of ['.admin-analytics-stat small', '.admin-analytics-eyebrow', '.admin-analytics-version',
      '.admin-chart-axis-label', '.admin-chart-empty', '.admin-members-table td > small', '.admin-payment-history li span']) {
      const texts = [...plane.querySelectorAll(selector)]
      expect(texts, selector).not.toHaveLength(0)
      for (const text of texts) {
        const box = text.closest('.admin-analytics-stat') ?? plane
        const behind = over(css.background(box).color, css.background(plane).color)
        expect(contrastRatio(ink(text), behind), `${selector} at ${width} px`).toBeGreaterThanOrEqual(4.5)
      }
    }
  }
})

it.each(['light', 'dark'])('keeps the status pills of the members table at 4.5:1 or more in %s mode', async (theme) => {
  document.documentElement.dataset.theme = theme
  mockLists()
  const data = memberPanelData()
  const [member] = data.members
  data.analytics!.filters.filterBy = 'paid_until'
  data.analytics!.filteredMembers = [member, { ...member, id: 'member-2', memberStatus: 'expired' }, { ...member, id: 'member-3', memberStatus: 'unpaid' }]
  vi.mocked(fetchAdminDashboard).mockResolvedValue({ ok: true, data })
  render(<AdminDashboard onHome={() => {}} onSignIn={() => {}} />)
  fireEvent.click(await screen.findByRole('button', { name: 'No período' }))
  const plane = screen.getByRole('region', { name: 'Analytics de membros' })
  const rendered = ['membro', 'expirado', 'sem acesso'].map((label) => within(plane).getByText(label))
  // The panel's sheet also colours the statuses of a payment, which no row shows today.
  const unused = ['approved', 'started', 'rejected', 'error', 'canceled'].map((status) => {
    const pill = document.createElement('span')
    pill.className = `admin-pill is-${status}`
    return rendered[0].parentElement!.appendChild(pill)
  })
  for (const width of [390, 1440]) {
    const css = createCssResolver(styles, { width })
    for (const pill of [...rendered, ...unused]) {
      const behind = over(css.background(pill).color, css.background(plane).color)
      expect(contrastRatio(css.textColor(pill), behind), `${pill.className} at ${width} px`).toBeGreaterThanOrEqual(4.5)
    }
  }
})

it.each(['light', 'dark'])('keeps the notice of the missing business block at 4.5:1 or more in %s mode', async (theme) => {
  document.documentElement.dataset.theme = theme
  mockLists()
  vi.mocked(fetchAdminDashboard).mockResolvedValue({ ok: true, data: memberPanelData() })
  render(<AdminDashboard onHome={() => {}} onSignIn={() => {}} />)
  const plane = await screen.findByRole('region', { name: 'Analytics de membros' })
  const notice = within(plane).getByText('A função admin-members ainda não retornou o bloco de negócio.')
  for (const width of [390, 1440]) {
    const css = createCssResolver(styles, { width })
    const behind = over(css.background(notice).color, css.background(plane).color)
    expect(contrastRatio(css.textColor(notice), behind), `at ${width} px`).toBeGreaterThanOrEqual(4.5)
  }
})

it.each(['light', 'dark'])('keeps the labels of the reports table at 4.5:1 or more in %s mode', async (theme) => {
  document.documentElement.dataset.theme = theme
  mockLists()
  const report: AdminChatReport & { reason: string } = { id: 'report-1', created_at: '2026-09-10T12:00:00.000Z',
    reporter_auth_user_id: 'member-1', reporter_name: 'Reporter', room_id: 'room-1', room_code: 'ABCD', message_id: 'message-1',
    author_auth_user_id: 'member-2', author_player_id: null, author_name: 'Author', author_display_name: null,
    author_account_deleted: true, membership_tier: 'free', author_banned_until: '2099-01-01T00:00:00.000Z', body: 'message',
    message_created_at: null, context: null, status: 'open', resolved_at: null, reason: 'spam' }
  vi.mocked(listChatReports).mockResolvedValue({ ok: true,
    data: { reports: [report, { ...report, id: 'report-2', status: 'resolved', membership_tier: 'member' }], total: 2, limit: 50, offset: 0 } })
  render(<AdminDashboard onHome={() => {}} onSignIn={() => {}} />)
  fireEvent.click(await screen.findByRole('button', { name: 'Denúncias' }))
  const table = (await screen.findByText('aberta')).closest('table')!
  expect(table.querySelector('.admin-pill.is-open')?.textContent).toBe('aberta')
  expect(table.querySelector('.admin-pill.is-resolved')?.textContent).toBe('resolvida')
  // The answer to an action shows in the same cell as its buttons.
  for (const kind of ['success', 'error']) {
    const feedback = document.createElement('span')
    feedback.className = `admin-report-feedback is-${kind}`
    table.querySelector('.admin-report-actions')!.append(feedback)
  }
  for (const width of [390, 1440]) {
    const css = createCssResolver(styles, { width })
    const card = css.background(table.closest('.admin-table-wrap')!).color
    for (const selector of ['.member-badge', '.admin-pill.is-open', '.admin-pill.is-resolved', '.admin-report-reason-badge', '.admin-chat-ban-badge',
      '.admin-account-deleted', '.admin-report-feedback.is-success', '.admin-report-feedback.is-error']) {
      const label = table.querySelector(selector)
      expect(label, selector).not.toBeNull()
      const behind = over(css.background(label!).color, card)
      expect(contrastRatio(css.textColor(label!), behind), `${selector} at ${width} px`).toBeGreaterThanOrEqual(4.5)
    }
  }
})

it.each(['light', 'dark'])('keeps the alerts outside the members panel at 4.5:1 or more in %s mode', async (theme) => {
  document.documentElement.dataset.theme = theme
  mockLists()
  vi.mocked(listChatReports).mockResolvedValue({ ok: false, error: 'timeout' })
  const view = render(<AdminDashboard onHome={() => {}} onSignIn={() => {}} />)
  fireEvent.click(await screen.findByRole('button', { name: 'Denúncias' }))
  const alert = await screen.findByText('Erro: timeout')
  expect(alert.classList).toContain('admin-alert')
  expect(alert.closest('.admin-members-analytics')).toBeNull()
  for (const width of [390, 1440]) {
    const css = createCssResolver(styles, { width })
    const behind = over(css.background(alert).color, css.background(view.baseElement).color)
    expect(contrastRatio(css.textColor(alert), behind), `at ${width} px`).toBeGreaterThanOrEqual(4.5)
  }
})

it.each(['light', 'dark'])('keeps the labels of the bans table at 4.5:1 or more in %s mode', async (theme) => {
  document.documentElement.dataset.theme = theme
  mockLists()
  const ban = { auth_user_id: 'member-1', display_name: 'Deleted', account_deleted: true, email: null, is_member: true, is_patron: false,
    membership_tier: 'member', banned_until: '2099-01-01T00:00:00.000Z', reason: 'spam', created_at: '2026-09-10T12:00:00.000Z', created_by: null }
  const invoke = async (_name: string, { body }: { body: Record<string, unknown> }) => {
    if (body.action === 'list_chat_bans') return { data: { bans: [ban, { ...ban, auth_user_id: 'member-2', account_deleted: false }] }, error: null }
    if (body.action !== 'chat_ban_user') return { data: { promos: [] }, error: null }
    return body.ban_permanent ? { data: null, error: new Error('timeout') } : { data: { banned_until: ban.banned_until }, error: null }
  }
  const supabase = vi.mocked(getSupabase).mockResolvedValue({
    auth: { getSession: async () => ({ data: { session: {} } }) }, functions: { invoke },
  } as unknown as Awaited<ReturnType<typeof getSupabase>>)
  try {
    render(<AdminDashboard onHome={() => {}} onSignIn={() => {}} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Banidos' }))
    const table = (await screen.findByText('Deleted', { selector: 'tr:first-child strong' })).closest('table')!
    fireEvent.click(within(table).getAllByRole('button', { name: 'Ban 24h' })[0])
    await within(table).findByText('Ban 24h ✓')
    fireEvent.click(within(table).getAllByRole('button', { name: 'Ban permanente' })[1])
    await within(table).findByText('timeout')
    for (const width of [390, 1440]) {
      const css = createCssResolver(styles, { width })
      const card = css.background(table.closest('.admin-table-wrap')!).color
      for (const selector of ['.admin-account-deleted', '.member-badge', '.admin-report-feedback.is-success', '.admin-report-feedback.is-error']) {
        const label = table.querySelector(selector)
        expect(label, selector).not.toBeNull()
        const behind = over(css.background(label!).color, card)
        expect(contrastRatio(css.textColor(label!), behind), `${selector} at ${width} px`).toBeGreaterThanOrEqual(4.5)
      }
    }
  } finally {
    supabase.mockRestore()
  }
})

it.each(['light', 'dark'])('keeps the links of the admin tables at 4.5:1 or more in %s mode', async (theme) => {
  document.documentElement.dataset.theme = theme
  mockLists()
  vi.mocked(fetchAdminReferrals).mockResolvedValue({ ok: true, data: {
    codes: [{ id: 'code-1', code: 'GOAL-20', influencer_name: 'Creator', influencer_email: null, active: true, commission_bps: 2000, created_at: '2026-09-01T00:00:00Z' }],
    attributions: [], purchases: [], payouts: [] } })
  render(<AdminDashboard onHome={() => {}} onSignIn={() => {}} />)
  fireEvent.click(await screen.findByRole('button', { name: 'Referrals' }))
  const link = await screen.findByRole('link', { name: /ref=GOAL-20/ })
  const table = link.closest('.admin-table')!
  for (const width of [390, 1440]) {
    const css = createCssResolver(styles, { width })
    const card = css.background(table.closest('.admin-table-wrap')!).color
    // Without a colour of its own a link takes the browser's blue, not the ink of its cell.
    const ink = css.winners(link).has('color') ? css.textColor(link) : { r: 0, g: 0, b: 238, a: 1 }
    expect(contrastRatio(ink, card), `at ${width} px`).toBeGreaterThanOrEqual(4.5)
  }
})
