// @vitest-environment jsdom
import { StrictMode } from 'react'
import { setLang } from '../src/i18n'
import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { LifetimePromoModal } from '../src/components/LifetimePromoModal'

const state = vi.hoisted(() => ({
  auth: { userId: 'first', ready: true, paidResolved: true, lifetimeMember: false, lifetimePatron: false },
  rpc: vi.fn(),
}))
vi.mock('../src/authContext', () => ({ useAuth: () => state.auth }))
vi.mock('../src/lib/supabase', () => ({ getSupabase: async () => ({ rpc: state.rpc }) }))
vi.mock('../src/lifetimeCampaign', async importOriginal => ({
  ...await importOriginal<typeof import('../src/lifetimeCampaign')>(),
  useLifetimePromos: () => [{ key: 'lifetime-member', tier: 'member', amountBrl: 90, remaining: 7, startsAt: null, endsAt: '2099-01-01T00:00:00Z', active: true }],
}))
beforeEach(() => {
  setLang('pt')
  const storage = new Map<string, string>()
  vi.stubGlobal('localStorage', { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value) })
  state.auth = { userId: crypto.randomUUID(), ready: true, paidResolved: true, lifetimeMember: false, lifetimePatron: false }
  state.rpc.mockReset().mockResolvedValue({ data: true, error: null })
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', '') }
  HTMLDialogElement.prototype.close = function () { this.removeAttribute('open') }
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })
it('claims once under StrictMode, dismisses, and never repeats on remount', async () => {
  const first = render(<StrictMode><LifetimePromoModal eligible onBuy={vi.fn()} /></StrictMode>)
  await screen.findByRole('dialog')
  expect(state.rpc).toHaveBeenCalledTimes(1)
  fireEvent.click(screen.getByRole('button', { name: 'Agora não, vou jogar' }))
  expect(screen.queryByRole('dialog')).toBeNull()
  first.unmount()
  render(<LifetimePromoModal eligible onBuy={vi.fn()} />)
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(state.rpc).toHaveBeenCalledTimes(1)
})
it('does not show when the account already saw it on another device', async () => {
  state.rpc.mockResolvedValue({ data: false, error: null })
  render(<LifetimePromoModal eligible onBuy={vi.fn()} />)
  await waitFor(() => expect(state.rpc).toHaveBeenCalled())
  expect(screen.queryByRole('dialog')).toBeNull()
})
it('excludes lifetime owners and waits for other dialogs', () => {
  state.auth.lifetimeMember = true
  const view = render(<LifetimePromoModal eligible onBuy={vi.fn()} />)
  expect(state.rpc).not.toHaveBeenCalled()
  state.auth.lifetimeMember = false
  view.rerender(<LifetimePromoModal eligible={false} onBuy={vi.fn()} />)
  expect(state.rpc).not.toHaveBeenCalled()
})
it('sends the selected lifetime plan to the existing checkout', async () => {
  const buy = vi.fn()
  render(<LifetimePromoModal eligible onBuy={buy} />)
  await screen.findByRole('dialog')
  fireEvent.click(screen.getByRole('button', { name: /Membro vitalício/ }))
  expect(buy).toHaveBeenCalledWith('lifetime-member')
  expect(screen.queryByRole('dialog')).toBeNull()
})
it('reopens the archive for owners without selling their existing entitlement', () => {
  state.auth.lifetimeMember = true
  const close = vi.fn()
  render(<LifetimePromoModal eligible manual onClose={close} onBuy={vi.fn()} />)
  expect(screen.getByRole('dialog')).toBeTruthy()
  expect(screen.getByText(/Você já tem acesso vitalício/)).toBeTruthy()
  expect(screen.queryByRole('button', { name: /Membro vitalício/ })).toBeNull()
  expect(state.rpc).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Fechar promoção' }))
  expect(close).toHaveBeenCalledTimes(1)
})

it.each(['lifetimeMember', 'lifetimePatron'] as const)('excludes %s from the reminder', flag => {
  state.auth[flag] = true
  render(<LifetimePromoModal eligible onBuy={vi.fn()} />)
  expect(state.rpc).not.toHaveBeenCalled()
  expect(screen.queryByRole('dialog')).toBeNull()
})
it('shows a new reminder after old receipts and replaces pending notices', async () => {
  localStorage.setItem(`lifetime-2026-10-05:${state.auth.userId}`, 'seen')
  render(<LifetimePromoModal eligible onBuy={vi.fn()} />)
  await screen.findByRole('dialog')
  expect(state.rpc).toHaveBeenCalledWith('claim_lifetime_promo_notice', { p_campaign: 'lifetime-reminder-2026-09-30' })
  expect(localStorage.getItem(`iphone-launch-2026-09:${state.auth.userId}`)).toBe('seen')
  expect(screen.getByRole('link', { name: /Baixar para iPhone/ }).getAttribute('href')).toBe('https://apps.apple.com/br/app/id6797054356')
  expect(screen.getByRole('link', { name: /Avaliar o app/ }).getAttribute('href')).toContain('action=write-review')
})
it('waits for membership resolution before claiming', () => {
  state.auth.paidResolved = false
  render(<LifetimePromoModal eligible onBuy={vi.fn()} />)
  expect(state.rpc).not.toHaveBeenCalled()
  expect(screen.queryByRole('dialog')).toBeNull()
})
