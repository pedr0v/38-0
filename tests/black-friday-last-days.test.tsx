// @vitest-environment jsdom
//
// "Últimos dias da Black Friday" (Pedro, 26/11): one reminder on the website on 26/11 and 27/11
// (Brasília), also to a player who already saw the one-time BLACK FRIDAY 38-0 notice. Only while the
// server reports an offer open, never in the store apps, once per browser and account, and never a
// second dialog on the visit the one-time notice opens. The receipts of that notice are only read.
import './dom-setup'
import { createElement, Fragment } from 'react'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setLang } from '../src/i18n'
import type { RecordEntry } from '../src/records'

const state = vi.hoisted(() => ({
  promos: [] as unknown[],
  rpc: vi.fn(),
  auth: {} as Record<string, unknown>,
  native: false,
  brazil: true,
  rails: true,
}))

vi.mock('../src/billing', () => ({
  PIX_INSTABILITY_NOTICE: false,
  isBrazilBillingHost: () => state.brazil,
  asaasCardOffersAvailable: () => state.rails,
  stripeCardOffersAvailable: () => state.rails,
  wooviPixAvailable: () => state.rails,
  fetchMembershipPromoStatus: async () => state.promos,
}))
vi.mock('../src/native', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/native')>(),
  isNativeExperience: () => state.native,
  nativeStoreProvider: () => (state.native ? 'apple' : null),
}))
vi.mock('../src/authContext', () => ({ useAuth: () => state.auth }))
vi.mock('../src/lib/supabase', () => ({ getSupabase: async () => ({ rpc: state.rpc }) }))

const { BlackFridayNotice } = await import('../src/components/BlackFridayNotice')
const { BlackFridayLastDaysNotice } = await import('../src/components/BlackFridayLastDaysNotice')
const { blackFridayLastDaysOn } = await import('../src/blackFridayLastDays')
const { claimCampaignNotice } = await import('../src/campaignNotice')
const { saveRecord } = await import('../src/records')

// Thursday 26/11/2026, 13:13 in Brasília: the moment of the card.
const THURSDAY = '2026-11-26T16:13:00Z'
const ENDS_AT = '2026-11-28T02:59:59Z'

const account = (userId: string | null, extra: Record<string, unknown> = {}) => ({
  ready: true, paidResolved: true, userId, isRegistered: !!userId, paid: false, paidUntil: null,
  patron: false, lifetimeMember: false, lifetimePatron: false, provider: null, subscriptionActive: false, ...extra,
})

const row = (key: string, tier: string, amountBrl: number, amountUsd: number, renewalUsd: number, extra: Record<string, unknown> = {}) => ({
  key, tier, amountBrl, amountUsd, renewalUsd, remaining: 999_000, active: true,
  startsAt: '2026-11-13T15:00:00Z', endsAt: ENDS_AT, ...extra,
})
const openRows = (extra: Record<string, unknown> = {}) => [
  row('black-2026-member-annual', 'member', 59, 29, 45, extra),
  row('black-2026-patron-annual', 'patron', 179, 89, 120, extra),
]

const campaign: RecordEntry = {
  teamName: 'Meu Esquadrão', mode: 'worldcup', league: 'worldcup', w: 5, d: 1, l: 1, outcome: 'ELIMINADO',
  date: '2026-11-20', streak: 3, games: 7,
}

const reminder = (props: { eligible?: boolean; original?: boolean; onBuy?: () => void; onOffers?: () => void } = {}) =>
  createElement(BlackFridayLastDaysNotice, {
    eligible: props.eligible ?? true,
    original: props.original ?? false,
    onBuy: props.onBuy ?? vi.fn(),
    onOffers: props.onOffers ?? vi.fn(),
  })

/** The website without the shell: the one-time notice, then the reminder, as App renders them. */
const siteNotices = () => createElement(Fragment, null,
  createElement(BlackFridayNotice, { eligible: true, onBuy: vi.fn(), onOffers: vi.fn() }),
  reminder({ original: true }))

const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 30)) })
const lastDaysDialog = () => screen.queryByRole('dialog', { name: 'Últimos dias da Black Friday' })

function playerWithCampaign(userId: string | null, extra: Record<string, unknown> = {}) {
  state.auth = account(userId, extra)
  saveRecord(campaign, userId)
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(THURSDAY))
  setLang('pt')
  localStorage.clear()
  state.promos = openRows()
  state.native = false
  state.brazil = true
  state.rails = true
  state.rpc.mockReset().mockResolvedValue({ data: true, error: null })
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('the window', () => {
  it('is Thursday 26/11 and Friday 27/11 in Brasília', () => {
    expect(blackFridayLastDaysOn(Date.parse('2026-11-26T02:59:59Z'))).toBe(false) // Wed 25/11 23:59:59
    expect(blackFridayLastDaysOn(Date.parse('2026-11-26T03:00:00Z'))).toBe(true) // Thu 26/11 00:00
    expect(blackFridayLastDaysOn(Date.parse(ENDS_AT))).toBe(true) // Fri 27/11 23:59:59
    expect(blackFridayLastDaysOn(Date.parse('2026-11-28T03:00:00Z'))).toBe(false) // Sat 28/11 00:00
  })
})

describe('in the last days', () => {
  it('closes on "Agora não" and on the ×, and stays closed', async () => {
    playerWithCampaign('u-close', { isRegistered: true })
    const view = render(reminder())
    let dialog = await screen.findByRole('dialog', { name: 'Últimos dias da Black Friday' })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Agora não, vou jogar' }))
    expect(lastDaysDialog()).toBeNull()
    view.rerender(reminder({ eligible: false }))
    view.rerender(reminder())
    await settle()
    expect(lastDaysDialog()).toBeNull()

    cleanup()
    playerWithCampaign('u-x', { isRegistered: true })
    render(reminder())
    dialog = await screen.findByRole('dialog', { name: 'Últimos dias da Black Friday' })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Fechar aviso' }))
    expect(lastDaysDialog()).toBeNull()
    expect(localStorage.getItem('black-friday-2026-last-days:u-x')).toBe('seen')
  })

  it('informs an account with nothing left to buy, with no buy button, and links to the plans', async () => {
    playerWithCampaign('u-lifetime', { isRegistered: true, paid: true, patron: true, lifetimePatron: true, provider: 'asaas' })
    state.promos = openRows({ eligible: false })
    const onOffers = vi.fn()
    render(reminder({ onOffers }))
    const dialog = await screen.findByRole('dialog', { name: 'Últimos dias da Black Friday' })
    expect(within(dialog).queryByRole('button', { name: 'Pix' })).toBeNull()
    expect(within(dialog).queryByRole('button', { name: 'Cartão' })).toBeNull()
    expect(dialog.textContent).toContain('Membro anual por R$59 e Patrono anual por R$179 no 1º ano, só no site.')
    expect(dialog.textContent).toContain('Sua conta já tem o melhor que dá para levar')
    expect(dialog.textContent).toContain('Até sexta-feira, 27/11, 23:59 (Brasília).')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Ver todos os planos' }))
    expect(onOffers).toHaveBeenCalled()
    expect(lastDaysDialog()).toBeNull()
  })

  it('says the purchase is unavailable when the account has an offer but no rail sells it', async () => {
    state.rails = false
    playerWithCampaign('u-no-rails', { isRegistered: true })
    const onOffers = vi.fn()
    render(reminder({ onOffers }))
    const dialog = await screen.findByRole('dialog', { name: 'Últimos dias da Black Friday' })
    expect(within(dialog).queryByRole('button', { name: 'Pix' })).toBeNull()
    expect(within(dialog).queryByRole('button', { name: 'Cartão' })).toBeNull()
    const text = dialog.querySelector('.black-friday-info > p:not(.black-friday-kicker)')
    expect(text?.textContent).toBe('A compra da Black Friday está indisponível agora. Tente de novo mais tarde.')
    expect(dialog.textContent).not.toContain('R$59')
    expect(dialog.textContent).not.toContain('Sua conta já tem o melhor')
    expect(dialog.textContent).toContain('Até sexta-feira, 27/11, 23:59 (Brasília).')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Agora não, vou jogar' }))
    expect(lastDaysDialog()).toBeNull()
    expect(onOffers).not.toHaveBeenCalled()
  })

  it('without a rail prints no price line and no empty paragraph, in each language', async () => {
    state.rails = false
    // The account has both yearly offers: the text is the unavailability alone, with no price line
    // that reads as a purchase open.
    const cases = [
      ['pt', 'Últimos dias da Black Friday', 'A compra da Black Friday está indisponível agora. Tente de novo mais tarde.'],
      ['en', 'Last days of Black Friday', 'Black Friday checkout is unavailable right now. Please try again later.'],
      ['es', 'Últimos días del Black Friday', 'La compra del Black Friday no está disponible ahora. Inténtalo de nuevo más tarde.'],
    ] as const
    for (const [lang, title, unavailable] of cases) {
      cleanup()
      setLang(lang)
      playerWithCampaign(`u-no-rails-${lang}`, { isRegistered: true })
      render(reminder())
      const dialog = await screen.findByRole('dialog', { name: title })
      expect(within(dialog).queryAllByRole('button', { name: /^(Pix|Cartão|Card|Tarjeta)$/ })).toHaveLength(0)
      const paragraphs = [...dialog.querySelectorAll('.black-friday-info p')].map((p) => p.textContent?.trim() ?? '')
      expect(paragraphs.every((p) => p.length > 0), lang).toBe(true)
      expect(paragraphs, lang).toContain(unavailable)
      expect(dialog.textContent).not.toMatch(/R\$|US\$/)
      expect(within(dialog).getAllByRole('button').length).toBe(3) // ×, the plans and "not now"
    }
  })

  it('outside Brazil, with Stripe off, does not open at all (no surface sells there) and spends nothing', async () => {
    setLang('en')
    state.brazil = false
    state.rails = false
    playerWithCampaign('u-no-stripe', { isRegistered: true })
    render(reminder())
    await settle()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(localStorage.getItem('black-friday-2026-last-days:u-no-stripe')).toBeNull()
  })

  it('prints dollars and sells by card only outside Brazil, in English', async () => {
    setLang('en')
    state.brazil = false
    playerWithCampaign('u-usd', { isRegistered: true })
    render(reminder())
    const dialog = await screen.findByRole('dialog', { name: 'Last days of Black Friday' })
    expect(dialog.textContent).toContain('US$29')
    expect(dialog.textContent).not.toContain('R$')
    expect(within(dialog).queryByRole('button', { name: 'Pix' })).toBeNull()
    expect(within(dialog).getAllByRole('button', { name: 'Card' })).toHaveLength(2)
    expect(dialog.textContent).toContain('(Brasília time). Prices in US dollars, website only.')
  })

  it('has the Spanish title', async () => {
    setLang('es')
    playerWithCampaign('u-es', { isRegistered: true })
    render(reminder())
    expect(await screen.findByRole('dialog', { name: 'Últimos días del Black Friday' })).toBeTruthy()
  })
})

describe('where it never opens', () => {
  it('not before Thursday 26/11 in Brasília, and spends nothing', async () => {
    vi.setSystemTime(new Date('2026-11-26T02:30:00Z')) // Wed 25/11 23:30 in Brasília
    playerWithCampaign('u-early', { isRegistered: true })
    render(reminder())
    await settle()
    expect(lastDaysDialog()).toBeNull()
    expect(localStorage.getItem('black-friday-2026-last-days:u-early')).toBeNull()
  })

  it('not after the server closed the window, nor without an offer from the server', async () => {
    playerWithCampaign('u-closed', { isRegistered: true })
    state.promos = openRows({ endsAt: '2026-11-26T16:00:00Z' }) // the kill switch, 13 minutes ago
    const view = render(reminder())
    await settle()
    expect(lastDaysDialog()).toBeNull()
    view.unmount()
    state.promos = []
    render(reminder())
    await settle()
    expect(lastDaysDialog()).toBeNull()
    expect(localStorage.getItem('black-friday-2026-last-days:u-closed')).toBeNull()
  })

  it('not in the store apps', async () => {
    state.native = true
    playerWithCampaign('u-native', { isRegistered: true })
    render(reminder())
    await settle()
    expect(lastDaysDialog()).toBeNull()
    expect(localStorage.getItem('black-friday-2026-last-days:u-native')).toBeNull()
  })

  it('not before the first finished campaign, nor where App says the Home is not clear', async () => {
    state.auth = account('u-first-visit', { isRegistered: true })
    const view = render(reminder())
    await settle()
    expect(lastDaysDialog()).toBeNull()
    view.unmount()
    playerWithCampaign('u-busy', { isRegistered: true })
    render(reminder({ eligible: false }))
    await settle()
    expect(lastDaysDialog()).toBeNull()
    expect(localStorage.getItem('black-friday-2026-last-days:u-busy')).toBeNull()
  })
})

describe('with the one-time notice', () => {
  it('on the visit the one-time notice opens, only that one opens, and the reminder is spent with it', async () => {
    playerWithCampaign('u-new', { isRegistered: true })
    const view = render(siteNotices())
    const dialog = await screen.findByRole('dialog', { name: 'Black Friday 38-0' })
    await settle()
    expect(screen.getAllByRole('dialog')).toEqual([dialog])
    expect(localStorage.getItem('black-friday-2026:u-new')).toBe('seen')
    expect(localStorage.getItem('black-friday-2026-last-days:u-new')).toBe('seen')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Agora não, vou jogar' }))
    await settle()
    expect(screen.queryByRole('dialog')).toBeNull()
    view.unmount()
    render(siteNotices())
    await settle()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('opens for an account that saw the one-time notice on this device before', async () => {
    localStorage.setItem('black-friday-2026:u-saw', 'seen')
    playerWithCampaign('u-saw', { isRegistered: true })
    render(siteNotices())
    await screen.findByRole('dialog', { name: 'Últimos dias da Black Friday' })
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    expect(state.rpc).not.toHaveBeenCalled()
  })

  it('opens when another device already showed the one-time notice, and writes no receipt of that notice', async () => {
    state.rpc.mockResolvedValue({ data: false, error: null })
    playerWithCampaign('u-other-device', { isRegistered: true })
    render(siteNotices())
    await screen.findByRole('dialog', { name: 'Últimos dias da Black Friday' })
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    expect(state.rpc).toHaveBeenCalledTimes(1)
    expect(localStorage.getItem('black-friday-2026:u-other-device')).toBeNull()
  })

  it('waits for the one-time notice to claim where it can open by itself', async () => {
    playerWithCampaign('u-wait', { isRegistered: true })
    render(reminder({ original: true }))
    await settle()
    expect(lastDaysDialog()).toBeNull()
    expect(state.rpc).not.toHaveBeenCalled()
    expect(localStorage.getItem('black-friday-2026-last-days:u-wait')).toBeNull()
  })

  it('in the app shell, does not open after the one-time notice was opened from Notificações', async () => {
    playerWithCampaign('u-inbox', { isRegistered: true })
    await claimCampaignNotice('black-friday-2026', 'u-inbox', 'claim_black_friday_notice').result
    render(reminder())
    await settle()
    expect(lastDaysDialog()).toBeNull()
    expect(localStorage.getItem('black-friday-2026-last-days:u-inbox')).toBe('seen')
  })
})

describe('the App wiring', () => {
  it('opens on the clear Home of the website, with or without the shell, never in the store apps, over the first open or a purchase', () => {
    const app = readFileSync(resolve(process.cwd(), 'src/App.tsx'), 'utf8')
    const at = app.indexOf('const blackFridayLastDaysEligible =')
    const rule = app.slice(at, app.indexOf('\n\n', at))
    for (const part of ['clubNoticeEligible', 'accountNotice.settled', 'libertadoresNotice.settled', '!nativeExperience',
      '!onboarding.active', '!purchaseOnScreen', '!memberOffer', '(shell ? true : blackFridayNoticeEligible)']) {
      expect(rule, part).toContain(part)
    }
    // The clear Home: no screen but the Home, no sheet of Notificações, no account drawer.
    const clear = app.split('\n').find((row) => row.trimStart().startsWith('const clubNoticeEligible ='))
    expect(clear).toContain("screen === 'home'")
    expect(clear).toContain('!notificationsOpen')
    expect(clear).toContain('!accountOpen')
  })
})

// Last: the visitor's receipt of this module counts for every account of this browser after it.
describe('a visitor', () => {
  it('opens once for a visitor who already saw the one-time notice, with the offers and the Brasília deadline', async () => {
    localStorage.setItem('black-friday-2026:guest', 'seen')
    playerWithCampaign(null)
    const onBuy = vi.fn()
    const view = render(reminder({ onBuy }))
    const dialog = await screen.findByRole('dialog', { name: 'Últimos dias da Black Friday' })
    expect(within(dialog).getByRole('heading', { name: 'Últimos dias da Black Friday' })).toBeTruthy()
    expect(dialog.textContent).toContain('R$59')
    expect(dialog.textContent).toContain('R$179')
    expect(dialog.textContent).toContain('Até sexta-feira, 27/11, 23:59 (Brasília). Preços em reais, só no site.')
    expect(within(dialog).getAllByRole('button', { name: 'Pix' })).toHaveLength(2)
    expect(within(dialog).getByRole('button', { name: 'Ver todos os planos' })).toBeTruthy()
    expect(localStorage.getItem('black-friday-2026-last-days:guest')).toBe('seen')
    // The receipt of the one-time notice is untouched, and no claim went to the server.
    expect(localStorage.getItem('black-friday-2026:guest')).toBe('seen')
    expect(state.rpc).not.toHaveBeenCalled()

    fireEvent.click(within(dialog).getAllByRole('button', { name: 'Pix' })[0])
    expect(onBuy).toHaveBeenCalledWith('black-2026-member-annual-pix')
    expect(lastDaysDialog()).toBeNull()

    // A new visit of the same browser: it was shown once.
    view.unmount()
    render(reminder())
    await settle()
    expect(lastDaysDialog()).toBeNull()
  })

  it('is not shown again to the account that signs in on the same browser', async () => {
    playerWithCampaign('u-after-guest', { isRegistered: true })
    render(reminder())
    await settle()
    expect(lastDaysDialog()).toBeNull()
  })
})
