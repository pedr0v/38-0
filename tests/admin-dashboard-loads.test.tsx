// @vitest-environment jsdom
//
// How often the dashboard asks the server for each list. Every render defines its loaders again, so
// an effect that followed them would ask on every render; each list asks only when its own inputs
// change: the account, the open tab and the filter of the reports.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { AdminDashboard } from '../src/screens/AdminDashboard'
import { fetchAdminDashboard, listChatModerationLog, listChatReports, type AdminDashboardData } from '../src/admin'

vi.mock('../src/authContext', () => ({
  useAuth: () => ({ cloudEnabled: true, ready: true, isRegistered: true, email: 'admin@example.com' }),
}))
vi.mock('../src/admin', async (original) => ({
  ...await original<typeof import('../src/admin')>(),
  fetchAdminDashboard: vi.fn(),
  listChatReports: vi.fn(),
  listChatModerationLog: vi.fn(),
}))

afterEach(() => { cleanup(); vi.clearAllMocks() })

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
