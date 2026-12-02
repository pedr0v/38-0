// @vitest-environment jsdom
import { StrictMode } from 'react'
import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { setLang } from '../src/i18n'
import { AppLaunchNotice } from '../src/components/AppLaunchNotice'
import { APP_LAUNCH_CAMPAIGN, APP_STORE_URL, APP_STORE_REVIEW_URL } from '../src/appLaunch'
const state = vi.hoisted(() => ({ auth: { userId: 'first' as string | null, ready: true, paidResolved: true, lifetimeMember: false, lifetimePatron: false }, native: false, promoAvailable: true, rpc: vi.fn() }))
vi.mock('../src/authContext', () => ({ useAuth: () => state.auth }))
vi.mock('../src/lifetimeCampaign', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/lifetimeCampaign')>()
  return { ...actual, useLifetimePromos: () => actual.currentLifetimePromos(state.promoAvailable ? [{ key: 'lifetime-member', tier: 'member', amountBrl: 90, remaining: 23, startsAt: null, endsAt: '2099-01-01T00:00:00Z', active: true }] : [], Date.now()) }
})
vi.mock('../src/native', () => ({ isNativeExperience: () => state.native }))
vi.mock('../src/lib/supabase', () => ({ getSupabase: async () => ({ rpc: state.rpc }) }))
vi.mock('../src/components/LifetimePromoModal', () => ({ LifetimePromoModal: ({ eligible }: { eligible: boolean }) => eligible ? <div>Lifetime offer slot</div> : null }))
beforeEach(() => {
  setLang('pt')
  state.auth = { userId: crypto.randomUUID(), ready: true, paidResolved: true, lifetimeMember: false, lifetimePatron: false }
  state.promoAvailable = true
  state.native = false
  state.rpc.mockReset().mockResolvedValue({ data: true, error: null })
  const storage = new Map<string, string>()
  vi.stubGlobal('localStorage', { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value) })
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', '') }
  HTMLDialogElement.prototype.close = function () { this.removeAttribute('open') }
})
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals() })
it('claims once in StrictMode, closes and stays seen on remount without stacking offers', async () => {
  const view = render(<StrictMode><AppLaunchNotice eligible onBuy={vi.fn()} /></StrictMode>)
  await screen.findByRole('dialog')
  expect(state.rpc).toHaveBeenCalledTimes(1)
  expect(state.rpc).toHaveBeenCalledWith('claim_app_launch_notice', { p_campaign: APP_LAUNCH_CAMPAIGN })
  expect(screen.queryByText('Lifetime offer slot')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Fechar aviso do app' }))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(screen.queryByText('Lifetime offer slot')).toBeNull()
  view.unmount()
  render(<AppLaunchNotice eligible onBuy={vi.fn()} />)
  await screen.findByText('Lifetime offer slot')
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(state.rpc).toHaveBeenCalledTimes(1)
})
it('respects the server receipt from another device', async () => {
  state.rpc.mockResolvedValue({ data: false, error: null })
  render(<AppLaunchNotice eligible onBuy={vi.fn()} />)
  await screen.findByText('Lifetime offer slot')
  expect(screen.queryByRole('dialog')).toBeNull()
})
it('waits for auth and other overlays and never advertises installation inside the native app', () => {
  state.auth.ready = false
  const view = render(<AppLaunchNotice eligible onBuy={vi.fn()} />)
  expect(state.rpc).not.toHaveBeenCalled()
  state.auth.ready = true
  view.rerender(<AppLaunchNotice eligible={false} onBuy={vi.fn()} />)
  expect(state.rpc).not.toHaveBeenCalled()
  state.native = true
  view.rerender(<AppLaunchNotice eligible onBuy={vi.fn()} />)
  expect(state.rpc).not.toHaveBeenCalled()
  expect(screen.queryByRole('dialog')).toBeNull()
})
it('uses official download/review URLs and keeps the surprise independent of reviews', async () => {
  render(<AppLaunchNotice eligible onBuy={vi.fn()} />)
  await screen.findByRole('dialog')
  expect(screen.getByRole('link', { name: /Baixar para iPhone/ }).getAttribute('href')).toBe(APP_STORE_URL)
  expect(screen.getByRole('link', { name: /Já joguei/ }).getAttribute('href')).toBe(APP_STORE_REVIEW_URL)
  expect(screen.getByText('A surpresa é para quem usar o app. Avaliar é opcional.')).toBeTruthy()
  fireEvent.click(screen.getByRole('link', { name: /Baixar para iPhone/ }))
  expect(screen.queryByRole('dialog')).toBeNull()
})
it('allows Escape and restores scroll', async () => {
  document.body.style.overflow = 'auto'
  render(<AppLaunchNotice eligible onBuy={vi.fn()} />)
  const dialog = await screen.findByRole('dialog')
  expect(document.body.style.overflow).toBe('hidden')
  fireEvent(dialog, new Event('cancel', { bubbles: true }))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(document.body.style.overflow).toBe('auto')
})
it('deduplicates guests locally without requiring a server call', async () => {
  state.auth.userId = null
  const view = render(<AppLaunchNotice eligible onBuy={vi.fn()} />)
  await screen.findByRole('dialog')
  expect(state.rpc).not.toHaveBeenCalled()
  view.unmount()
  render(<AppLaunchNotice eligible onBuy={vi.fn()} />)
  await screen.findByText('Lifetime offer slot')
})
it('logs RPC failures and lets the existing promotion continue', async () => {
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
  state.rpc.mockResolvedValue({ data: null, error: { message: 'temporary outage' } })
  render(<AppLaunchNotice eligible onBuy={vi.fn()} />)
  await screen.findByText('Lifetime offer slot')
  await waitFor(() => expect(warning).toHaveBeenCalled())
  expect(screen.queryByRole('dialog')).toBeNull()
  warning.mockRestore()
})

it('shows the current lifetime price and opens the existing checkout after closing the notice', async () => {
  const buy = vi.fn()
  render(<AppLaunchNotice eligible onBuy={buy} />)
  const cta = await screen.findByRole('button', { name: 'Membro vitalício · R$ 90 →' })
  fireEvent.click(cta)
  expect(buy).toHaveBeenCalledWith('lifetime-member')
  expect(screen.queryByRole('dialog')).toBeNull()
})
it('hides the reminder from lifetime owners and when the offer is unavailable', async () => {
  state.auth.lifetimeMember = true
  const view = render(<AppLaunchNotice eligible onBuy={vi.fn()} />)
  await screen.findByRole('dialog')
  expect(screen.queryByRole('complementary')).toBeNull()
  state.auth.lifetimeMember = false
  state.auth.lifetimePatron = true
  view.rerender(<AppLaunchNotice eligible onBuy={vi.fn()} />)
  expect(screen.queryByRole('complementary')).toBeNull()
  state.auth.lifetimePatron = false
  state.promoAvailable = false
  view.rerender(<AppLaunchNotice eligible onBuy={vi.fn()} />)
  expect(screen.queryByRole('complementary')).toBeNull()
})

it('shows a live countdown, remaining places and the limited-offer terms, then hides an expired offer', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
  vi.setSystemTime(new Date('2098-12-31T23:58:59Z'))
  render(<AppLaunchNotice eligible onBuy={vi.fn()} />)
  await screen.findByRole('dialog')
  expect(screen.getByTestId('app-launch-countdown').textContent).toBe('00:01:01')
  expect(screen.getByText('23')).toBeTruthy()
  expect(screen.getByText('MEMBRO VITALÍCIO · OFERTA LIMITADA', { exact: false })).toBeTruthy()
  await act(async () => { vi.advanceTimersByTime(60_000) })
  expect(screen.getByTestId('app-launch-countdown').textContent).toBe('00:00:01')
  await act(async () => { vi.advanceTimersByTime(1000) })
  expect(screen.queryByRole('complementary')).toBeNull()
})
it('asks clearly for a review and directs Android testers to the contact email', async () => {
  render(<AppLaunchNotice eligible onBuy={vi.fn()} />)
  await screen.findByRole('dialog')
  expect(screen.getByRole('heading', { name: 'Sua avaliação faz MUITA diferença.' })).toBeTruthy()
  expect(screen.getByRole('link', { name: /Manda um email/ }).getAttribute('href')).toBe('mailto:pedro@38zero.com.br?subject=Quero%20testar%20o%2038-0%20no%20Android')
})

it('reopens manually without reading or changing the automatic receipt', async () => {
  const close = vi.fn()
  localStorage.setItem(`${APP_LAUNCH_CAMPAIGN}:${state.auth.userId}`, 'seen')
  render(<AppLaunchNotice eligible manual onClose={close} onBuy={vi.fn()} />)
  expect(screen.getByRole('dialog')).toBeTruthy()
  expect(state.rpc).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Fechar aviso do app' }))
  expect(close).toHaveBeenCalledTimes(1)
  expect(screen.queryByRole('dialog')).toBeNull()
})
