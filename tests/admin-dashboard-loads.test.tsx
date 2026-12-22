// @vitest-environment jsdom
//
// How often the dashboard asks the server for each list. Every render defines its loaders again, so
// an effect that followed them would ask on every render; each list asks only when its own inputs
// change: the account, the open tab and the filter of the reports.
import { readFileSync } from 'node:fs'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { remoteFlag } from '../src/remoteFlags'
import { AdminDashboard } from '../src/screens/AdminDashboard'
import { fetchAdminDashboard, listChatModerationLog, listChatReports, type AdminDashboardData } from '../src/admin'
import { contrastRatio, createCssResolver, over } from './css-computed'

vi.mock('../src/remoteFlags', { spy: true })
vi.mock('../src/authContext', () => ({
  useAuth: () => ({ cloudEnabled: true, ready: true, isRegistered: true, email: 'admin@example.com' }),
}))
vi.mock('../src/admin', async (original) => ({
  ...await original<typeof import('../src/admin')>(),
  fetchAdminDashboard: vi.fn(),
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
