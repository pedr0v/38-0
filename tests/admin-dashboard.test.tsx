// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { AdminDashboard } from '../src/screens/AdminDashboard'
import { setLang } from '../src/i18n'
import {
  fetchAdminDashboard,
  listChatReports,
  resetAdminDisplayName,
  resolveChatReport,
  type AdminChatReport,
  type AdminDashboardData,
  type AdminMember,
} from '../src/admin'

vi.mock('../src/authContext', () => ({
  useAuth: () => ({ cloudEnabled: true, ready: true, isRegistered: true, email: 'admin@example.com' }),
}))
vi.mock('../src/admin', async (original) => ({
  ...await original<typeof import('../src/admin')>(),
  fetchAdminDashboard: vi.fn(),
  listChatReports: vi.fn(),
  resolveChatReport: vi.fn(),
  resetAdminDisplayName: vi.fn(),
}))

afterEach(() => { cleanup(); vi.clearAllMocks() })

function member(id: string, paidUntil: string | null, active = true): AdminMember {
  return {
    id, email: `${id}@example.com`, createdAt: '2026-01-01T12:00:00.000Z', lastSignInAt: null,
    memberStatus: active ? 'active' : 'expired', paid: active, billingPaid: true, provider: null,
    renewsAt: paidUntil, paidUntil, asaasCanceled: false,
    stripeCustomerId: null, asaasCustomerId: null, asaasSubscriptionId: null, asaasCheckoutId: null,
    nativeStorePlatform: null, nativeProductId: null, appleOriginalTransactionId: null, googleOrderId: null,
    attempts: 0, approvedPayments: 0, pendingAttempts: 0, failedAttempts: 0,
    latestAttemptAt: null, latestAttemptStatus: null, paymentHistory: [],
  }
}

function dashboardData(): AdminDashboardData {
  const lifetime = member('lifetime', null)
  const current = member('current', '2026-10-01T12:00:00.000Z')
  const expired = member('expired', '2026-09-10T12:00:00.000Z', false)
  expired.paymentHistory = [{
    userId: expired.id, provider: 'asaas', attemptKey: 'payment:one', paymentId: 'one', status: 'approved',
    amount: 12, currency: 'BRL', plan: 'pix', paymentAt: '2026-09-01T12:00:00.000Z', paymentSequence: 1, method: 'pix',
  }]
  return {
    responseVersion: 2, generatedAt: '2026-09-15T12:00:00.000Z',
    summary: { users: 3, profiles: 3, activeMembers: 2, expiredMembers: 1, attemptedNotPaid: 0,
      newMembersPerDay: 0, currentRevenueBrl: 0, projectedRevenueBrl: 0, newMembersWindowDays: 30,
      approvedPayments: 1, rejectedPayments: 0, pendingAttempts: 0 },
    activeMembers: [lifetime, current], members: [lifetime, current, expired], attemptedNotPaid: [],
    attempts: [], ratingSuggestions: [], webhookEvents: [],
    analytics: {
      version: 2, timeZone: 'America/Sao_Paulo', successStatuses: ['approved'],
      filters: { filterBy: 'payment', dateFrom: '2026-09-01', dateTo: '2026-09-15' },
      headline: { activeMembers: 2, newThisWeek: 0, expiringIn7Days: 0, activeByMethod: { card: 0, pix: 0, store: 0, unknown: 2 } },
      entriesPerDay: [], renewalProjection: [], filteredMembers: [expired],
    },
  }
}

function chatReport(id: string, overrides: Partial<AdminChatReport> = {}): AdminChatReport {
  return {
    id,
    created_at: '2026-08-18T16:09:30.274Z',
    reporter_auth_user_id: 'reporter-id',
    reporter_name: 'Denunciante',
    room_id: 'room-id',
    room_code: 'SALA',
    message_id: `message-${id}`,
    author_auth_user_id: 'author-id',
    author_player_id: 'player-id',
    author_name: 'Nome na mensagem',
    author_display_name: 'Nome atual',
    membership_tier: 'member',
    body: 'mensagem denunciada',
    message_created_at: '2026-08-18T16:08:41.479Z',
    context: [],
    status: 'open',
    resolved_at: null,
    ...overrides,
  }
}

describe('dashboard membership list', () => {
  it('shows every active member by default, including access without a payment or expiry', async () => {
    vi.mocked(fetchAdminDashboard).mockResolvedValue({ ok: true, data: dashboardData() })
    render(<AdminDashboard onHome={() => {}} onSignIn={() => {}} />)
    const region = await screen.findByRole('region', { name: 'Todos os membros ativos' })
    expect(within(region).getAllByRole('row')).toHaveLength(3)
    expect(within(region).getByText('lifetime@example.com')).toBeTruthy()
    expect(within(region).getByText('Sem vencimento')).toBeTruthy()
    expect(within(region).getByText('2 membros · 2 registros')).toBeTruthy()
    expect(within(region).queryByText('expired@example.com')).toBeNull()

    fireEvent.click(within(region).getByRole('button', { name: 'No período' }))
    const history = screen.getByRole('region', { name: 'Registros no período' })
    expect(within(history).getAllByRole('row')).toHaveLength(2)
    expect(within(history).getByText('expired@example.com')).toBeTruthy()
    expect(within(history).getByText('1 membro · 1 registro')).toBeTruthy()
    expect(within(history).queryByText('lifetime@example.com')).toBeNull()
    expect(within(history).queryByText(/º mês/)).toBeNull()
  })

  it('shows all four payments with their receipt breakdown', async () => {
    const data = dashboardData()
    data.analytics!.paymentsPerDay = [{
      date: '2026-09-15', payments: 4, newMembers: 2, repeatPayments: 1, deletedAccounts: 1, revenueBrl: 46,
    }]
    vi.mocked(fetchAdminDashboard).mockResolvedValue({ ok: true, data })
    render(<AdminDashboard onHome={() => {}} onSignIn={() => {}} />)
    const chart = await screen.findByRole('figure', { name: 'Pagamentos por dia' })
    expect(within(chart).getByRole('img', { name: /2026-09-15: 4 pagamentos.*2 novos membros.*1 renovações.*1 de contas excluídas/ })).toBeTruthy()
    fireEvent.click(within(chart).getByRole('button', { name: 'Ver tabela' }))
    const cells = within(within(chart).getAllByRole('row')[1]).getAllByRole('cell')
    expect(cells.map((cell) => cell.textContent?.replace(/\s/g, ''))).toEqual(['2026-09-15', '4', '2', '1', '1', 'R$46'])
  })

  it('keeps the latest selected period when older requests finish out of order', async () => {
    type Result = Awaited<ReturnType<typeof fetchAdminDashboard>>
    let finishOlder!: (value: Result) => void
    const older = new Promise<Result>((resolve) => { finishOlder = resolve })
    const first = dashboardData()
    const latest = dashboardData()
    latest.analytics!.filters = { filterBy: 'paid_until', dateFrom: '2026-09-01', dateTo: '2026-09-15' }
    vi.mocked(fetchAdminDashboard).mockResolvedValueOnce({ ok: true, data: first })
      .mockReturnValueOnce(older).mockResolvedValueOnce({ ok: true, data: latest })
    render(<AdminDashboard onHome={() => {}} onSignIn={() => {}} />)
    await screen.findByRole('region', { name: 'Todos os membros ativos' })
    fireEvent.click(screen.getByRole('button', { name: '7d', exact: true }))
    fireEvent.click(screen.getByRole('button', { name: 'Vencimento', exact: true }))
    fireEvent.click(screen.getByRole('button', { name: 'No período' }))
    await screen.findByText('Uma linha por conta com vencimento no intervalo.')
    await act(async () => { finishOlder({ ok: true, data: first }); await older })
    expect(screen.queryByText('Uma linha por cobrança distinta no intervalo.')).toBeNull()
    expect(screen.getByText('Uma linha por conta com vencimento no intervalo.')).toBeTruthy()
  })

  it('tells each stat grid how wide its longest value is, so the cards fit it', async () => {
    // The CSS sizes the cards from --admin-stat-ems; "R$ 1.234.567,89" ran out of six-across cards.
    const data = dashboardData()
    Object.assign(data.analytics!, { business: {
      monthlyRevenue: [],
      churn30d: { status: 'unavailable', windowStart: '2026-08-16', windowEnd: '2026-09-15', count: 0, activeAtWindowStart: 0, rate: null },
      renewalByMethod: { eligibilityDays: 35, byMethod: {
        card: { eligibleMembers: 0, renewedMembers: 0, rate: null },
        pix: { eligibleMembers: 0, renewedMembers: 0, rate: null },
        store: { eligibleMembers: 0, renewedMembers: 0, rate: null },
      } },
      arpu30d: { windowStart: '2026-08-16', windowEnd: '2026-09-15', revenueBrl: 1234567.89, activeMembers: 10, valueBrl: 123456.78 },
      cycleDistribution: { first: 2, second: 0, third: 0, fourPlus: 0, totalMembers: 2, unsequenced: 0 },
      memberFunnel: { windowStart: '2026-08-16', windowEnd: '2026-09-15', ctaClicks: 1200, billingStarted: 30, approved: 2, ctaToStartedRate: 0.025, startedToApprovedRate: 0.07 },
    } })
    vi.mocked(fetchAdminDashboard).mockResolvedValue({ ok: true, data })
    render(<AdminDashboard onHome={() => {}} onSignIn={() => {}} />)
    const grid = (text: string) => screen.getByText(text).closest<HTMLElement>('.admin-analytics-stats')!
    const ems = (label: string) => grid(label).style.getPropertyValue('--admin-stat-ems')
    await screen.findByText('Receita registrada · 30d')
    expect(grid('R$ 1.234.567,89')).toBe(grid('Receita registrada · 30d'))
    // R and $ 0.64 em each, the space 0.34, nine digits 0.64 and ". . ," 0.34.
    expect(ems('Receita registrada · 30d')).toBe('8.40')
    expect(ems('Membros ativos')).toBe('0.64')
    expect(ems('1 · Cliques na chamada')).toBe('2.56')
  })

  // A 700 px wrap at x 300 over a 760 px table scrolled 60 px: the first cell spans 0-280 of the
  // table and Valor's 600-720, so the summary is 60 px off the left edge and Valor 20 px off the right.
  async function membersTable() {
    vi.mocked(fetchAdminDashboard).mockResolvedValue({ ok: true, data: dashboardData() })
    render(<AdminDashboard onHome={() => {}} onSignIn={() => {}} />)
    await screen.findByRole('region', { name: 'Todos os membros ativos' })
    fireEvent.click(screen.getByRole('button', { name: 'No período' }))
    const summary = screen.getByText('Histórico (1)')
    const valor = screen.getByRole('button', { name: /^Ordenar por Valor/ })
    const wrap = summary.closest<HTMLElement>('.admin-analytics-table-wrap')!
    const table = { scrollLeft: 60 }
    Object.defineProperty(wrap, 'scrollLeft', { configurable: true, get: () => table.scrollLeft, set: (value: number) => { table.scrollLeft = value } })
    const place = (element: Element, from: number, width: number) => {
      element.getBoundingClientRect = () => DOMRect.fromRect({ x: 300 + from - table.scrollLeft, y: 0, width, height: 40 })
    }
    wrap.getBoundingClientRect = () => DOMRect.fromRect({ x: 300, y: 0, width: 700, height: 400 })
    place(summary.closest('td')!, 0, 280)
    place(valor.closest('th')!, 600, 120)
    return { summary, valor, table }
  }

  // jsdom never matches :focus-visible; a browser does for keyboard focus and not for a click or tap.
  function focusVisible(visible: boolean) {
    const original = Element.prototype.matches
    const spy = vi.spyOn(Element.prototype, 'matches').mockImplementation(function (this: Element, selector: string) {
      return selector === ':focus-visible' ? visible && this === document.activeElement : original.call(this, selector)
    })
    onTestFinished(() => spy.mockRestore())
  }

  it('brings a keyboard-focused member cell fully into the scrolled table', async () => {
    // Tab from "Valor" on the right to "Histórico" in the first column left the label off the wrap's
    // left edge whenever part of the summary was still in view, since the browser then does not scroll;
    // Shift+Tab back left "Valor" cut off on the right the same way.
    const { summary, valor, table } = await membersTable()
    focusVisible(true)
    act(() => summary.focus())
    expect(table.scrollLeft).toBe(0)
    act(() => valor.focus())
    expect(table.scrollLeft).toBe(20)
    // A cell already in view stays where it is.
    act(() => { valor.blur(); valor.focus() })
    expect(table.scrollLeft).toBe(20)
  })

  it('leaves the table where it is when a click or tap focuses a half-hidden cell', async () => {
    // A click focuses the sort button on mousedown; scrolling then slid it from under the pointer
    // before mouseup, so the click was lost and the column did not sort.
    const { summary, valor, table } = await membersTable()
    focusVisible(false)
    act(() => valor.focus())
    expect(table.scrollLeft).toBe(60)
    act(() => summary.focus())
    expect(table.scrollLeft).toBe(60)
  })
})

describe('dashboard chat report moderation', () => {
  it('does not let a list response started before resolution restore the report', async () => {
    type ListResult = Awaited<ReturnType<typeof listChatReports>>
    let finishStale!: (value: ListResult) => void
    const stale = new Promise<ListResult>((resolve) => { finishStale = resolve })
    const openReport = chatReport('report-1')
    vi.mocked(fetchAdminDashboard).mockResolvedValue({ ok: true, data: dashboardData() })
    vi.mocked(listChatReports)
      .mockResolvedValueOnce({ ok: true, data: { reports: [openReport], total: 1, limit: 50, offset: 0 } })
      .mockReturnValueOnce(stale)
      .mockResolvedValueOnce({ ok: true, data: { reports: [], total: 0, limit: 50, offset: 0 } })
    vi.mocked(resolveChatReport).mockResolvedValue({
      ok: true,
      data: { resolved_report_count: 1, resolved_report_ids: ['report-1'], resolved_at: '2026-10-03T12:00:00.000Z' },
    })

    render(<AdminDashboard onHome={() => {}} onSignIn={() => {}} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Denúncias' }))
    expect(await screen.findByText('mensagem denunciada')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Atualizar' }))
    fireEvent.click(screen.getByRole('button', { name: 'Resolver' }))
    expect(await screen.findByText('Nenhuma denúncia neste filtro.')).toBeTruthy()

    await act(async () => {
      finishStale({ ok: true, data: { reports: [openReport], total: 1, limit: 50, offset: 0 } })
      await stale
    })
    expect(screen.queryByText('mensagem denunciada')).toBeNull()
    expect(screen.getByText('Nenhuma denúncia neste filtro.')).toBeTruthy()
  })

  it('shows current access and resets the current name without resolving the report', async () => {
    const patronReport = chatReport('report-patron', { membership_tier: 'patron' })
    const freeReport = chatReport('report-free', {
      author_auth_user_id: 'free-author-id',
      author_name: 'Nome grátis',
      author_display_name: 'Nome grátis',
      membership_tier: 'free',
      body: 'outra mensagem',
    })
    vi.mocked(fetchAdminDashboard).mockResolvedValue({ ok: true, data: dashboardData() })
    vi.mocked(listChatReports).mockResolvedValue({
      ok: true,
      data: { reports: [patronReport, freeReport], total: 2, limit: 50, offset: 0 },
    })
    vi.mocked(resetAdminDisplayName).mockResolvedValue({
      ok: true,
      data: { auth_user_id: 'author-id', display_name: 'JogadorNOVO' },
    })

    render(<AdminDashboard onHome={() => {}} onSignIn={() => {}} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Denúncias' }))
    const patronRow = (await screen.findByText('mensagem denunciada')).closest('tr')!
    expect(within(patronRow).getByText('PATRONO')).toBeTruthy()
    expect(screen.getByText('GRÁTIS')).toBeTruthy()
    fireEvent.click(within(patronRow).getByRole('button', { name: 'Resetar nome' }))

    expect(await within(patronRow).findByText('JogadorNOVO')).toBeTruthy()
    expect(within(patronRow).getByText('mensagem denunciada')).toBeTruthy()
    expect(resetAdminDisplayName).toHaveBeenCalledWith('author-id')
    expect(resolveChatReport).not.toHaveBeenCalled()
  })
})

describe('dashboard name reset of a deleted account', () => {
  beforeEach(() => { setLang('pt') })

  it('says the account was deleted and keeps the reset off when the list knows it', async () => {
    const deletedReport = chatReport('report-deleted', {
      author_auth_user_id: 'deleted-author-id',
      author_display_name: null,
      author_account_deleted: true,
      membership_tier: 'free',
      body: 'mensagem de conta excluída',
    })
    const liveReport = chatReport('report-live', { body: 'mensagem de conta viva' })
    vi.mocked(fetchAdminDashboard).mockResolvedValue({ ok: true, data: dashboardData() })
    vi.mocked(listChatReports).mockResolvedValue({
      ok: true,
      data: { reports: [deletedReport, liveReport], total: 2, limit: 50, offset: 0 },
    })

    render(<AdminDashboard onHome={() => {}} onSignIn={() => {}} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Denúncias' }))
    const deletedRow = (await screen.findByText('mensagem de conta excluída')).closest('tr')!
    const liveRow = screen.getByText('mensagem de conta viva').closest('tr')!

    expect(within(deletedRow).getByText('A conta foi excluída')).toBeTruthy()
    const reset = within(deletedRow).getByRole('button', { name: 'Resetar nome' }) as HTMLButtonElement
    expect(reset.disabled).toBe(true)
    fireEvent.click(reset)
    expect(resetAdminDisplayName).not.toHaveBeenCalled()
    // Resolving the report stays possible.
    expect((within(deletedRow).getByRole('button', { name: 'Resolver' }) as HTMLButtonElement).disabled).toBe(false)

    expect(within(liveRow).queryByText('A conta foi excluída')).toBeNull()
    expect((within(liveRow).getByRole('button', { name: 'Resetar nome' }) as HTMLButtonElement).disabled).toBe(false)
  })

  it('turns the raw profile-not-found of a reset into words and turns the reset off', async () => {
    // The account went after the list was read: the list still has its id and no flag.
    const first = chatReport('report-a', { author_auth_user_id: 'gone-author-id', body: 'primeira mensagem' })
    const second = chatReport('report-b', { author_auth_user_id: 'gone-author-id', body: 'segunda mensagem' })
    const other = chatReport('report-c', { body: 'mensagem de outra conta' })
    vi.mocked(fetchAdminDashboard).mockResolvedValue({ ok: true, data: dashboardData() })
    vi.mocked(listChatReports).mockResolvedValue({
      ok: true,
      data: { reports: [first, second, other], total: 3, limit: 50, offset: 0 },
    })
    vi.mocked(resetAdminDisplayName).mockResolvedValue({ ok: false, error: 'Error: profile-not-found' })

    render(<AdminDashboard onHome={() => {}} onSignIn={() => {}} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Denúncias' }))
    const firstRow = (await screen.findByText('primeira mensagem')).closest('tr')!
    fireEvent.click(within(firstRow).getByRole('button', { name: 'Resetar nome' }))

    const alert = await within(firstRow).findByRole('alert')
    expect(alert.textContent).toBe('A conta foi excluída')
    expect(screen.queryByText(/profile-not-found/)).toBeNull()
    expect(resetAdminDisplayName).toHaveBeenCalledWith('gone-author-id')

    const secondRow = screen.getByText('segunda mensagem').closest('tr')!
    const otherRow = screen.getByText('mensagem de outra conta').closest('tr')!
    for (const row of [firstRow, secondRow]) {
      expect((within(row).getByRole('button', { name: 'Resetar nome' }) as HTMLButtonElement).disabled).toBe(true)
      expect(within(row).getAllByText('A conta foi excluída').length).toBeGreaterThan(0)
    }
    expect((within(otherRow).getByRole('button', { name: 'Resetar nome' }) as HTMLButtonElement).disabled).toBe(false)
  })

  it('keeps any other reset error as it came', async () => {
    vi.mocked(fetchAdminDashboard).mockResolvedValue({ ok: true, data: dashboardData() })
    vi.mocked(listChatReports).mockResolvedValue({
      ok: true,
      data: { reports: [chatReport('report-x')], total: 1, limit: 50, offset: 0 },
    })
    vi.mocked(resetAdminDisplayName).mockResolvedValue({ ok: false, error: 'Error: invalid-admin-actor' })

    render(<AdminDashboard onHome={() => {}} onSignIn={() => {}} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Denúncias' }))
    const row = (await screen.findByText('mensagem denunciada')).closest('tr')!
    fireEvent.click(within(row).getByRole('button', { name: 'Resetar nome' }))

    expect((await within(row).findByRole('alert')).textContent).toBe('Error: invalid-admin-actor')
    expect((within(row).getByRole('button', { name: 'Resetar nome' }) as HTMLButtonElement).disabled).toBe(false)
  })
})
