// @vitest-environment jsdom
//
// The one-time BLACK FRIDAY 38-0 notice no longer opens on a first visit (Pedro, 17/11). It waits
// until the player has finished a first campaign (a season, a Daily Challenge or a room), opens
// once, and only where App says the Home is clear: never over a match or a result. The top bar does
// not wait. The trophy room here is the real one (src/records.ts on localStorage).
import './dom-setup'
import { createElement } from 'react'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setLang } from '../src/i18n'
import type { RecordEntry } from '../src/records'

const HOUR = 3_600_000

const state = vi.hoisted(() => ({
  promos: [] as unknown[],
  rpc: vi.fn(),
  auth: {} as Record<string, unknown>,
}))

vi.mock('../src/billing', () => ({
  PIX_INSTABILITY_NOTICE: false,
  isBrazilBillingHost: () => true,
  asaasCardOffersAvailable: () => true,
  stripeCardOffersAvailable: () => false,
  wooviPixAvailable: () => true,
  fetchMembershipPromoStatus: async () => state.promos,
}))
vi.mock('../src/authContext', () => ({ useAuth: () => state.auth }))
vi.mock('../src/lib/supabase', () => ({ getSupabase: async () => ({ rpc: state.rpc }) }))
vi.mock('../src/components/announceLogic', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/components/announceLogic')>(),
  showAnnouncementForHost: () => true,
}))

const { hasFinishedCampaign } = await import('../src/blackFriday')
const { BlackFridayNotice } = await import('../src/components/BlackFridayNotice')
const { AnnounceBar } = await import('../src/components/AnnounceBar')
const { saveRecord, writeTrophyRoom, emptyCareer } = await import('../src/records')

const GUEST = {
  ready: true, paidResolved: true, userId: null, isRegistered: false, paid: false, paidUntil: null,
  patron: false, lifetimeMember: false, lifetimePatron: false, provider: null, subscriptionActive: false,
}

const window48h = () => ({
  startsAt: new Date(Date.now() - HOUR).toISOString(),
  endsAt: new Date(Date.now() + 48 * HOUR).toISOString(),
})
const openRows = () => [
  { key: 'black-2026-member-annual', tier: 'member', amountBrl: 59, remaining: 999_000, active: true, ...window48h() },
  { key: 'black-2026-patron-annual', tier: 'patron', amountBrl: 179, remaining: 999_000, active: true, ...window48h() },
]

const campaign = (overrides: Partial<RecordEntry> = {}): RecordEntry => ({
  teamName: 'Meu Esquadrão', mode: 'worldcup', league: 'worldcup', w: 5, d: 1, l: 1, outcome: 'ELIMINADO',
  date: '2026-11-17', streak: 3, games: 7, ...overrides,
})

const notice = (eligible: boolean, handlers: { onBuy?: () => void; onOffers?: () => void } = {}) =>
  createElement(BlackFridayNotice, { eligible, onBuy: handlers.onBuy ?? vi.fn(), onOffers: handlers.onOffers ?? vi.fn() })

/** Lets the status read, the claim and the effects that follow them settle. */
const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 20)) })

beforeEach(() => {
  setLang('pt')
  localStorage.clear()
  state.promos = openRows()
  state.auth = { ...GUEST }
  state.rpc.mockReset().mockResolvedValue({ data: true, error: null })
})
afterEach(() => cleanup())

describe('a first visit', () => {
  it('opens no notice and spends no claim, while the top bar still announces the Black Friday', async () => {
    render(createElement('div', null, notice(true), createElement(AnnounceBar, { onBlackFriday: vi.fn() })))
    expect(await screen.findByRole('button', { name: /BLACK FRIDAY 38-0 · Membro anual R\$59/ })).toBeTruthy()
    await settle()
    expect(screen.queryByRole('dialog')).toBeNull()
    // The one showing of this device is still unspent, and reading the wall wrote nothing.
    expect(localStorage.getItem('black-friday-2026:guest')).toBeNull()
    expect(Object.keys(localStorage).filter((key) => key.startsWith('38-0:c'))).toEqual([])
  })

  it('asks the server nothing for an account that has not finished a campaign', async () => {
    state.auth = { ...GUEST, userId: 'u-new', isRegistered: true }
    render(notice(true))
    await settle()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(state.rpc).not.toHaveBeenCalled()
  })
})

describe('after the first finished campaign', () => {
  it('stays closed over the result, opens once back on the clear Home, and does not return', async () => {
    // The campaign ends on the season screen: App does not make the notice eligible there.
    const view = render(notice(false))
    await settle()
    act(() => saveRecord(campaign(), null))
    expect(hasFinishedCampaign(null)).toBe(true)
    await settle()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(localStorage.getItem('black-friday-2026:guest')).toBeNull()

    // Back on the Home, with nothing else open.
    view.rerender(notice(true))
    const dialog = await screen.findByRole('dialog', { name: 'Black Friday 38-0' })
    expect(dialog.textContent).toContain('R$59')
    expect(localStorage.getItem('black-friday-2026:guest')).toBe('seen')

    fireEvent.click(within(dialog).getByRole('button', { name: 'Agora não, vou jogar' }))
    expect(screen.queryByRole('dialog')).toBeNull()

    // A second campaign and a new visit: the notice was shown once.
    view.unmount()
    act(() => saveRecord(campaign({ date: '2026-11-18', w: 7, d: 0, l: 0, outcome: 'PERFEITO' }), null))
    render(notice(true))
    await settle()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('counts a Daily Challenge and a multiplayer room as a campaign', () => {
    saveRecord(campaign({ mode: 'roundRobin', league: 'brasileirao' }), 'u-daily')
    expect(hasFinishedCampaign('u-daily')).toBe(true)
    saveRecord(campaign({ kind: 'multiplayer', roomCode: 'ABC123', roomPlayerId: 'seat-1' }), 'u-room')
    expect(hasFinishedCampaign('u-room')).toBe(true)
    // Each trophy room is its own: another account on the device is still on its first visit.
    expect(hasFinishedCampaign('u-other')).toBe(false)
    expect(hasFinishedCampaign(null)).toBe(false)
  })

  it('opens for an account whose campaigns arrive from the cloud after the sign-in', async () => {
    state.auth = { ...GUEST, userId: 'u-cloud', isRegistered: true }
    render(notice(true))
    await settle()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(state.rpc).not.toHaveBeenCalled()

    // The cloud merge writes the account's wall on this device (src/cloud.ts).
    act(() => writeTrophyRoom([campaign()], { ...emptyCareer(), campaigns: 1 }, 'u-cloud'))
    expect(await screen.findByRole('dialog', { name: 'Black Friday 38-0' })).toBeTruthy()
    await waitFor(() => expect(state.rpc).toHaveBeenCalledTimes(1))
    expect(state.rpc).toHaveBeenCalledWith('claim_black_friday_notice', { p_campaign: 'black-friday-2026' })
  })
})

describe('the way out of the notice', () => {
  it('keeps both exits in one row at the end of the dialog, after the offers, and a labelled close', async () => {
    // The notice shows once per account in this module's memory too: its own account.
    state.auth = { ...GUEST, userId: 'u-exit', isRegistered: true }
    saveRecord(campaign(), 'u-exit')
    const onOffers = vi.fn()
    render(notice(true, { onOffers }))
    const dialog = await screen.findByRole('dialog', { name: 'Black Friday 38-0' })
    const actions = dialog.querySelector<HTMLElement>('.black-friday-dialog-actions')!
    expect(dialog.lastElementChild).toBe(actions)
    expect([...actions.children].map((node) => node.textContent)).toEqual(['Ver todos os planos', 'Agora não, vou jogar'])
    expect(within(dialog).getByRole('button', { name: 'Fechar aviso' }).closest('.app-launch-masthead')).toBeTruthy()
    // Every plan keeps both rails and its renewal terms in the compact dialog.
    for (const offer of ['member-annual', 'patron-annual']) {
      const card = dialog.querySelector<HTMLElement>(`[data-offer="${offer}"]`)!
      expect([...card.querySelectorAll('.black-friday-actions button')].map((node) => node.textContent)).toEqual(['Cartão', 'Pix'])
      expect(card.querySelectorAll('.black-friday-notes li')).toHaveLength(2)
    }
    fireEvent.click(within(actions).getByRole('button', { name: 'Ver todos os planos' }))
    expect(onOffers).toHaveBeenCalledOnce()
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})

describe('the App wiring', () => {
  it('makes the notice eligible on the Home only, so it never covers a match or a result', () => {
    const app = readFileSync(resolve(process.cwd(), 'src/App.tsx'), 'utf8')
    const clubNoticeEligible = app.split('\n').find((row) => row.trimStart().startsWith('const clubNoticeEligible ='))
    expect(clubNoticeEligible).toContain("screen === 'home'")
    // The notice reads its rule from one constant, which ends in `campaignNoticeEligible`, which
    // starts with `clubNoticeEligible`.
    expect(app).toContain('const campaignNoticeEligible = clubNoticeEligible && ')
    expect(app).toContain('const blackFridayNoticeEligible = weekendLeague.loaded && !weekendLeague.open && campaignNoticeEligible\n')
    const line = app.split('\n').find((row) => row.trimStart().startsWith('<BlackFridayNotice '))
    expect(line).toContain('eligible={blackFridayNoticeEligible}')
  })
})
