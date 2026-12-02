// @vitest-environment jsdom
//
// Mobile rework, phase 2: in the app shell the club notices stop opening by themselves and live in
// Notificações (src/clubNoticeInbox.ts). Each one that would have opened is an unread item that
// counts in the bell; opening it there is its one showing, with the receipt and the claim the
// notice itself uses, so it does not open by itself afterwards. With the shell off the center is
// what it was: a place to open a closed notice again. The real App is in
// tests/app-shell-sheets-app.test.tsx; the notices themselves in their own files.
import './dom-setup'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RecordEntry } from '../src/records'
import { createCssResolver } from './css-computed'
import { SEASON_7_DAY } from './season7'

const HOUR = 3_600_000

const state = vi.hoisted(() => ({
  promos: [] as unknown[],
  promoReads: 0,
  rpc: vi.fn(),
  auth: {} as Record<string, unknown>,
  now: vi.fn(),
  invites: vi.fn(),
  refreshFriends: vi.fn(),
}))

// The Brazilian website with its rails on: the Black Friday sells there.
vi.mock('../src/billing', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/billing')>(),
  isBrazilBillingHost: () => true,
  asaasCardOffersAvailable: () => true,
  stripeCardOffersAvailable: () => false,
  wooviPixAvailable: () => true,
  fetchMembershipPromoStatus: async () => { state.promoReads += 1; return state.promos },
}))
vi.mock('../src/authContext', () => ({ useAuth: () => state.auth }))
vi.mock('../src/lib/supabase', () => ({ getSupabase: async () => ({ rpc: state.rpc }) }))
vi.mock('../src/serverClock', () => ({ serverNow: state.now }))
vi.mock('../src/leagueInvites', () => ({ listLeagueInvites: state.invites, dismissLeagueInvite: vi.fn() }))
vi.mock('../src/friendsStore', () => ({ refreshFriends: state.refreshFriends }))

const GUEST = {
  ready: true, paidResolved: true, userId: null, isRegistered: false, paid: false, paidUntil: null,
  patron: false, lifetimeMember: false, lifetimePatron: false, provider: null, subscriptionActive: false,
}
const ACCOUNT = { ...GUEST, userId: 'u-1', isRegistered: true }

// An edition as maintain_weekend_league creates it, read on its Saturday.
const weekend = { id: 'weekend-20261120', starts_at: '2026-11-20T11:00:00Z', ends_at: '2026-11-23T00:00:00Z', patron_cutoff_at: '2026-11-20T11:00:00Z', points_multiplier: 1.5, multiplier_starts_at: '2026-11-21T03:00:00Z', settled_at: null, champion_pix_brl: 50, edition_theme: null }
const SATURDAY = Date.parse('2026-11-21T15:00:00Z')

const window48h = () => ({
  startsAt: new Date(Date.now() - HOUR).toISOString(),
  endsAt: new Date(Date.now() + 48 * HOUR).toISOString(),
})
const blackFridayRows = () => [
  { key: 'black-2026-member-annual', tier: 'member', amountBrl: 59, remaining: 999_000, active: true, ...window48h() },
  { key: 'black-2026-patron-annual', tier: 'patron', amountBrl: 179, remaining: 999_000, active: true, ...window48h() },
]
const campaign: RecordEntry = {
  teamName: 'Meu Esquadrão', mode: 'worldcup', league: 'worldcup', w: 5, d: 1, l: 1, outcome: 'ELIMINADO',
  date: '2026-11-17', streak: 3, games: 7,
}

type Center = typeof import('../src/components/NotificationCenter').NotificationCenter
type CenterProps = ComponentProps<Center>

/**
 * A fresh page load: the receipts of a notice also live in module state (src/campaignNotice.ts),
 * and so does the Black Friday status. The center is mounted as the App mounts it.
 */
async function load() {
  vi.resetModules()
  const [{ NotificationCenter }, { AppShellProvider }, { setLang }, records] = await Promise.all([
    import('../src/components/NotificationCenter'),
    import('../src/appShell'),
    import('../src/i18n'),
    import('../src/records'),
  ])
  setLang('pt')
  const handlers = {
    onClose: vi.fn(), onFriends: vi.fn(), onLeague: vi.fn(), onSignIn: vi.fn(), onBuy: vi.fn(), onCount: vi.fn(),
    onWeekend: vi.fn(), onProfile: vi.fn(), onBlackFriday: vi.fn(),
  }
  const center = (shell: boolean, props: Partial<CenterProps> = {}) => (
    <AppShellProvider value={shell}>
      <NotificationCenter open friends={null} {...handlers} {...props} />
    </AppShellProvider>
  )
  return {
    ...handlers,
    finishCampaign: (userId: string | null) => { records.saveRecord(campaign, userId) },
    mount: (shell: boolean, props: Partial<CenterProps> = {}) => {
      const view = render(center(shell, props))
      return { rerender: (next: Partial<CenterProps>) => view.rerender(center(shell, { ...props, ...next })) }
    },
  }
}

/** Lets the status read, a claim and the effects that follow them settle. */
const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 20)) })
const item = (title: string) => screen.getByRole('heading', { level: 4, name: title }).closest('article') as HTMLElement
const unreadItems = () => [...document.querySelectorAll('.notification-center article.is-unread h4')].map((node) => node.textContent)
const claims = () => state.rpc.mock.calls.map(([name, args]) => [name, (args as { p_campaign: string }).p_campaign])

beforeEach(() => {
  localStorage.clear()
  state.promos = []
  state.promoReads = 0
  state.auth = { ...GUEST }
  state.rpc.mockReset().mockResolvedValue({ data: true, error: null })
  state.now.mockReset().mockReturnValue(SATURDAY)
  state.invites.mockReset().mockResolvedValue([])
  state.refreshFriends.mockReset().mockResolvedValue({ ok: true })
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('with the shell off the center is what it was', () => {
  it('lists no notice as unread, counts none in the bell and shows no Black Friday item', async () => {
    state.promos = blackFridayRows()
    const app = await load()
    app.finishCampaign(null)
    app.mount(false, { weekendEvent: weekend })
    await settle()
    expect(screen.getByText('Fechou um aviso? Você pode abrir de novo aqui.')).toBeTruthy()
    expect(unreadItems()).toEqual([])
    expect(document.querySelector('.club-notice-new')).toBeNull()
    expect(screen.queryByRole('heading', { name: 'Black Friday 38-0' })).toBeNull()
    expect(app.onCount).toHaveBeenLastCalledWith(0)
    expect(within(item('Liga do Fim de Semana')).getByRole('button').textContent).toBe('Reabrir aviso da Liga →')
    expect(item('Liga do Fim de Semana').className).toBe('')
    expect(item('Liga do Fim de Semana').querySelector('small')?.childNodes).toHaveLength(1)
    // The center reads nothing about the Black Friday there.
    expect(state.promoReads).toBe(0)
  })

  it('opens a notice again by hand without a claim and without a receipt', async () => {
    state.auth = { ...ACCOUNT }
    const app = await load()
    app.mount(false, { weekendEvent: weekend })
    fireEvent.click(within(item('Liga do Fim de Semana')).getByRole('button'))
    const dialog = await screen.findByRole('dialog')
    expect(dialog.classList.contains('weekend-notice')).toBe(true)
    await settle()
    expect(claims()).toEqual([])
    expect(localStorage.getItem('weekend-20261120:u-1')).toBeNull()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Agora não, vou jogar' }))
    expect(await screen.findByRole('heading', { name: 'Notificações' })).toBeTruthy()
    expect(app.onCount).toHaveBeenLastCalledWith(0)
  })
})

// Nothing pending: in the app shell the line comes with the way to a request, a friend.
describe('requests and invitations with nothing pending', () => {
  const friends = { me: { userKey: 'me' }, friends: [], incoming: [], outgoing: [], blocked: [] } as unknown as CenterProps['friends']

  it('has "Adicionar amigos" in the app shell, which opens the friends and closes the center', async () => {
    state.auth = { ...ACCOUNT }
    const app = await load()
    app.mount(true, { friends })
    const add = await screen.findByRole('button', { name: 'Adicionar amigos →' })
    expect(screen.getByText('Tudo em dia. Nenhum pedido ou convite pendente.')).toBeTruthy()
    fireEvent.click(add)
    expect(app.onFriends).toHaveBeenCalledOnce()
    expect(app.onClose).toHaveBeenCalledOnce()
  })

  it('keeps the line alone with the shell off', async () => {
    state.auth = { ...ACCOUNT }
    const app = await load()
    app.mount(false, { friends })
    expect(await screen.findByText('Tudo em dia. Nenhum pedido ou convite pendente.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Adicionar amigos →' })).toBeNull()
  })
})

describe('the Weekend League notice in the app shell', () => {
  it('is an unread item that counts in the bell, also while the center is closed', async () => {
    const app = await load()
    const view = app.mount(true, { weekendEvent: weekend, open: false })
    await waitFor(() => expect(app.onCount).toHaveBeenLastCalledWith(1))
    expect(screen.queryByRole('dialog')).toBeNull()

    view.rerender({ open: true })
    expect(screen.getByText('Os avisos do clube chegam aqui. Abra quando quiser.')).toBeTruthy()
    expect(unreadItems()).toEqual(['Liga do Fim de Semana'])
    expect(item('Liga do Fim de Semana').querySelector('small')?.textContent).toBe('38-0 · MULTIPLAYERNOVO')
    expect(within(item('Liga do Fim de Semana')).getByRole('button').textContent).toBe('Abrir aviso da Liga →')
    // Listing it is not showing it: no receipt yet.
    expect(localStorage.getItem('weekend-20261120:guest')).toBeNull()
  })

  it('is read once the player opens it there: the receipt of the notice, and the bell goes down', async () => {
    const app = await load()
    app.mount(true, { weekendEvent: weekend })
    await waitFor(() => expect(app.onCount).toHaveBeenLastCalledWith(1))
    fireEvent.click(within(item('Liga do Fim de Semana')).getByRole('button'))
    const dialog = await screen.findByRole('dialog')
    expect(dialog.classList.contains('weekend-notice')).toBe(true)
    expect(localStorage.getItem('weekend-20261120:guest')).toBe('seen')
    await waitFor(() => expect(app.onCount).toHaveBeenLastCalledWith(0))

    fireEvent.click(within(dialog).getByRole('button', { name: 'Agora não, vou jogar' }))
    expect(await screen.findByRole('heading', { name: 'Notificações' })).toBeTruthy()
    expect(unreadItems()).toEqual([])
    expect(document.querySelector('.club-notice-new')).toBeNull()
    expect(within(item('Liga do Fim de Semana')).getByRole('button').textContent).toBe('Reabrir aviso da Liga →')
    // A visitor has no account to claim for.
    expect(claims()).toEqual([])
  })

  it('claims the notice for the account when it is opened, once, and opens it whatever the server answers', async () => {
    state.auth = { ...ACCOUNT }
    // Another device of the account already showed it.
    state.rpc.mockResolvedValue({ data: false, error: null })
    const app = await load()
    app.mount(true, { weekendEvent: weekend })
    await waitFor(() => expect(app.onCount).toHaveBeenLastCalledWith(1))
    await settle()
    expect(claims()).toEqual([])

    fireEvent.click(within(item('Liga do Fim de Semana')).getByRole('button'))
    const dialog = await screen.findByRole('dialog')
    await settle()
    expect(claims()).toEqual([['claim_weekend_league_notice', 'weekend-20261120']])
    expect(localStorage.getItem('weekend-20261120:u-1')).toBe('seen')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Agora não, vou jogar' }))

    // Opened again: no second claim.
    fireEvent.click(within(item('Liga do Fim de Semana')).getByRole('button', { name: 'Reabrir aviso da Liga →' }))
    await screen.findByRole('dialog')
    await settle()
    expect(claims()).toHaveLength(1)
  })

  it('takes the button of the notice to the League and closes the center', async () => {
    const app = await load()
    app.mount(true, { weekendEvent: weekend })
    fireEvent.click(within(item('Liga do Fim de Semana')).getByRole('button'))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: /Bora disputar a Liga/ }))
    expect(app.onWeekend).toHaveBeenCalledTimes(1)
    expect(app.onClose).toHaveBeenCalledTimes(1)
  })

  it('is not unread with the receipt of this device, nor outside its window', async () => {
    localStorage.setItem('weekend-20261120:guest', 'seen')
    let app = await load()
    app.mount(true, { weekendEvent: weekend })
    await settle()
    expect(unreadItems()).toEqual([])
    expect(app.onCount).toHaveBeenLastCalledWith(0)
    cleanup()

    // The edition is over: the notice would not open by itself. The item stays, to read by hand.
    localStorage.clear()
    state.now.mockReturnValue(Date.parse(weekend.ends_at))
    app = await load()
    app.mount(true, { weekendEvent: weekend })
    await settle()
    expect(unreadItems()).toEqual([])
    expect(app.onCount).toHaveBeenLastCalledWith(0)
    expect(within(item('Liga do Fim de Semana')).getByRole('button').textContent).toBe('Reabrir aviso da Liga →')
  })

  it('reads the key the notice claims: the rotation and a themed edition have their own', async () => {
    // The player saw the edition notice; the rotation news is another notice.
    localStorage.setItem('weekend-20261120:guest', 'seen')
    let app = await load()
    app.mount(true, { weekendEvent: weekend, weekendRotation: { liveDraft: true } })
    await waitFor(() => expect(app.onCount).toHaveBeenLastCalledWith(1))
    fireEvent.click(within(item('Liga do Fim de Semana')).getByRole('button'))
    await screen.findByRole('dialog')
    expect(localStorage.getItem('weekend-20261120:rotation:guest')).toBe('seen')
    cleanup()

    localStorage.clear()
    app = await load()
    app.mount(true, { weekendEvent: { ...weekend, edition_theme: 'black' }, weekendRotation: { liveDraft: true } })
    await waitFor(() => expect(app.onCount).toHaveBeenLastCalledWith(1))
    fireEvent.click(within(item('Liga do Fim de Semana')).getByRole('button'))
    await screen.findByRole('dialog')
    expect(localStorage.getItem('weekend-20261120:black:guest')).toBe('seen')
    expect(localStorage.getItem('weekend-20261120:rotation:guest')).toBeNull()
    expect(localStorage.getItem('weekend-20261120:guest')).toBeNull()
  })

  it('adds the unread notices to the requests and invitations of the bell', async () => {
    state.auth = { ...ACCOUNT }
    state.invites.mockResolvedValue([{ id: 'invite', leagueKey: 'ABCDEFGH', leagueName: 'Liga do bairro', createdAt: '2026-09-28' }])
    const app = await load()
    const friends = { me: { userKey: 'me' }, friends: [], incoming: [{ userKey: 'friend', displayName: 'Amigo', isMember: false }], outgoing: [], blocked: [] }
    app.mount(true, { weekendEvent: weekend, friends: friends as never })
    await screen.findByText('Liga do bairro')
    await waitFor(() => expect(app.onCount).toHaveBeenLastCalledWith(3))
  })
})

describe('the Patrono news in the app shell', () => {
  it('is unread while it is news, and is claimed when opened', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-10-06T12:00:00-03:00'))
    state.auth = { ...ACCOUNT }
    const app = await load()
    app.mount(true)
    await waitFor(() => expect(app.onCount).toHaveBeenLastCalledWith(1))
    expect(unreadItems()).toEqual(['Seu clube. A sua cara.'])
    fireEvent.click(within(item('Seu clube. A sua cara.')).getByRole('button', { name: 'Ver novidades →' }))
    const dialog = await screen.findByRole('dialog')
    expect(dialog.classList.contains('patron-news-dialog')).toBe(true)
    await settle()
    expect(claims()).toEqual([['claim_patron_news_notice', 'patron-club-2026-10-05']])
    expect(localStorage.getItem('patron-club-2026-10-05:u-1')).toBe('seen')
    await waitFor(() => expect(app.onCount).toHaveBeenLastCalledWith(0))
  })

  it('is an old notice after its week: listed, not unread', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-10-12T00:00:00-03:00'))
    const app = await load()
    app.mount(true)
    await settle()
    expect(screen.getByRole('heading', { level: 4, name: 'Seu clube. A sua cara.' })).toBeTruthy()
    expect(unreadItems()).toEqual([])
    expect(app.onCount).toHaveBeenLastCalledWith(0)
  })
})

describe('the Black Friday in the app shell', () => {
  beforeEach(() => {
    state.promos = blackFridayRows()
  })

  it('has its item while the campaign is on, unread until the notice is opened from it', async () => {
    const app = await load()
    app.finishCampaign(null)
    app.mount(true)
    await waitFor(() => expect(app.onCount).toHaveBeenLastCalledWith(1))
    expect(unreadItems()).toEqual(['Black Friday 38-0'])
    expect(screen.queryByRole('dialog', { name: 'Black Friday 38-0' })).toBeNull()
    expect(localStorage.getItem('black-friday-2026:guest')).toBeNull()

    fireEvent.click(within(item('Black Friday 38-0')).getByRole('button', { name: 'Abrir aviso →' }))
    const dialog = await screen.findByRole('dialog', { name: 'Black Friday 38-0' })
    expect(dialog.textContent).toContain('R$59')
    expect(localStorage.getItem('black-friday-2026:guest')).toBe('seen')

    // Closed: back in the center, where the item is read and now leads to the offers.
    fireEvent.click(within(dialog).getByRole('button', { name: 'Agora não, vou jogar' }))
    expect(await screen.findByRole('heading', { name: 'Notificações' })).toBeTruthy()
    expect(unreadItems()).toEqual([])
    await waitFor(() => expect(app.onCount).toHaveBeenLastCalledWith(0))
    expect(app.onBlackFriday).not.toHaveBeenCalled()
    fireEvent.click(within(item('Black Friday 38-0')).getByRole('button', { name: 'Ver as ofertas →' }))
    expect(app.onBlackFriday).toHaveBeenCalledTimes(1)
    expect(app.onClose).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('dialog', { name: 'Black Friday 38-0' })).toBeNull()
  })

  it('takes the buttons of the notice out of the center: the plans page and a purchase', async () => {
    let app = await load()
    app.finishCampaign(null)
    app.mount(true)
    fireEvent.click(await screen.findByRole('button', { name: 'Abrir aviso →' }))
    let dialog = await screen.findByRole('dialog', { name: 'Black Friday 38-0' })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Ver todos os planos' }))
    expect(app.onBlackFriday).toHaveBeenCalledTimes(1)
    expect(app.onClose).toHaveBeenCalledTimes(1)
    cleanup()

    localStorage.clear()
    app = await load()
    app.finishCampaign(null)
    app.mount(true)
    fireEvent.click(await screen.findByRole('button', { name: 'Abrir aviso →' }))
    dialog = await screen.findByRole('dialog', { name: 'Black Friday 38-0' })
    fireEvent.click(dialog.querySelector('.black-friday-band button') as HTMLButtonElement)
    expect(app.onBuy).toHaveBeenCalledTimes(1)
    expect(app.onClose).toHaveBeenCalledTimes(1)
  })

  it('goes to the offers when the notice was already shown on another device of the account', async () => {
    state.auth = { ...ACCOUNT }
    state.rpc.mockResolvedValue({ data: false, error: null })
    const app = await load()
    app.finishCampaign('u-1')
    app.mount(true)
    await waitFor(() => expect(app.onCount).toHaveBeenLastCalledWith(1))
    await settle()
    // Nothing is claimed before the player opens the item.
    expect(claims()).toEqual([])
    fireEvent.click(within(item('Black Friday 38-0')).getByRole('button', { name: 'Abrir aviso →' }))
    await waitFor(() => expect(app.onBlackFriday).toHaveBeenCalledTimes(1))
    expect(app.onClose).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('dialog', { name: 'Black Friday 38-0' })).toBeNull()
    expect(claims()).toEqual([['claim_black_friday_notice', 'black-friday-2026']])
    expect(localStorage.getItem('black-friday-2026:u-1')).toBe('seen')
  })

  it('claims once for the account and opens the notice on a yes', async () => {
    state.auth = { ...ACCOUNT }
    const app = await load()
    app.finishCampaign('u-1')
    app.mount(true)
    fireEvent.click(await screen.findByRole('button', { name: 'Abrir aviso →' }))
    expect(await screen.findByRole('dialog', { name: 'Black Friday 38-0' })).toBeTruthy()
    await settle()
    expect(claims()).toEqual([['claim_black_friday_notice', 'black-friday-2026']])
    expect(localStorage.getItem('black-friday-2026:u-1')).toBe('seen')
    expect(app.onBlackFriday).not.toHaveBeenCalled()
  })

  it('has no item before the first finished campaign, nor when the campaign is over', async () => {
    let app = await load()
    app.mount(true)
    await settle()
    expect(screen.queryByRole('heading', { name: 'Black Friday 38-0' })).toBeNull()
    expect(app.onCount).toHaveBeenLastCalledWith(0)
    cleanup()

    state.promos = []
    app = await load()
    app.finishCampaign(null)
    app.mount(true)
    await settle()
    expect(screen.queryByRole('heading', { name: 'Black Friday 38-0' })).toBeNull()
    expect(app.onCount).toHaveBeenLastCalledWith(0)
  })

  it('lists it read on a device that already showed the notice', async () => {
    localStorage.setItem('black-friday-2026:guest', 'seen')
    const app = await load()
    app.finishCampaign(null)
    app.mount(true)
    expect(await screen.findByRole('heading', { name: 'Black Friday 38-0' })).toBeTruthy()
    await settle()
    expect(unreadItems()).toEqual([])
    expect(app.onCount).toHaveBeenLastCalledWith(0)
    expect(within(item('Black Friday 38-0')).getByRole('button').textContent).toBe('Ver as ofertas →')
  })
})

// The notice of the Passport miles is a line of the center on the site too, where an unread line was
// already marked (NotificationCenter.css). The shell adds its own mark to every unread item, and
// none of it may reach the site.
describe('the notice of the Passport miles, with the shell off and in the app shell', () => {
  const TITLE = 'O Passaporte agora tem milhas'
  const stylesheets = ['index.css', 'components/OverlaySheet.css', 'components/ClubNoticeInbox.css', 'components/NotificationCenter.css']
    .map((path) => readFileSync(resolve(__dirname, '../src', path), 'utf8'))
  /** What the stylesheets declare for the box of an item, at the width of a phone. */
  const declared = (node: Element, property: string) => createCssResolver(stylesheets, { width: 390 }).winners(node).get(property)?.value

  beforeEach(() => {
    state.now.mockReturnValue(Date.parse(SEASON_7_DAY))
  })
  afterEach(() => {
    document.documentElement.classList.remove('app-shell')
    delete document.documentElement.dataset.theme
  })

  it('is on the site the line it was: the word in the kicker and the frame of an unread line, nothing of the shell', async () => {
    const app = await load()
    app.mount(false, { onPassport: vi.fn() })
    await settle()
    expect(unreadItems()).toEqual([TITLE])
    const kicker = item(TITLE).querySelector('small') as HTMLElement
    expect(kicker.textContent).toBe('30.11.2026 · MULTIPLAYER · NOVO')
    expect(kicker.children).toHaveLength(0)
    expect(document.querySelector('.club-notice-new')).toBeNull()
    expect(app.onCount).toHaveBeenLastCalledWith(1)

    // The frame: 2px on every side, green with its shadow. No side has a rule of its own.
    expect(declared(item(TITLE), 'border')).toBe('2px solid var(--ink)')
    expect(declared(item(TITLE), 'border-color')).toBe('var(--green)')
    expect(declared(item(TITLE), 'box-shadow')).toBe('4px 4px 0 var(--green)')
    for (const side of ['border-left', 'border-left-width', 'border-left-color', 'border-width']) {
      expect(declared(item(TITLE), side), side).toBeUndefined()
    }
  })

  it('is in the shell an unread item like the club notices: the same mark and the same edge', async () => {
    // The edition of that weekend, so that a club notice is unread beside it.
    const edition = { ...weekend, id: 'weekend-20261204', starts_at: '2026-12-04T11:00:00Z', ends_at: '2026-12-07T00:00:00Z', patron_cutoff_at: '2026-12-04T11:00:00Z', multiplier_starts_at: '2026-12-05T03:00:00Z' }
    const LEAGUE = 'Liga do Fim de Semana'
    const app = await load()
    document.documentElement.classList.add('app-shell')
    app.mount(true, { onPassport: vi.fn(), weekendEvent: edition })
    await waitFor(() => expect(unreadItems()).toEqual([TITLE, LEAGUE]))
    const marks = [TITLE, LEAGUE].map((title) => {
      const kicker = item(title).querySelector('small') as HTMLElement
      return [kicker.firstChild?.textContent, kicker.querySelector('.club-notice-new')?.textContent, kicker.children.length]
    })
    expect(marks).toEqual([['30.11.2026 · MULTIPLAYER', 'NOVO', 1], ['38-0 · MULTIPLAYER', 'NOVO', 1]])
    expect(item(TITLE).querySelector('small')?.textContent).not.toContain('· NOVO')
    // The edge of the prototype (#229): the ink frame of a read item with a thick red edge, no green frame and no
    // shadow, in both themes (the tokens have no dark rule of their own for this item).
    for (const theme of ['light', 'dark']) {
      document.documentElement.dataset.theme = theme
      for (const title of [TITLE, LEAGUE]) {
        const label = `${title} (${theme})`
        expect(declared(item(title), 'border-left-width'), label).toBe('7px')
        expect(declared(item(title), 'border-left-color'), label).toBe('var(--red)')
        expect(declared(item(title), 'border-color'), label).toBe('var(--ink)')
        expect(declared(item(title), 'box-shadow'), label).toBe('none')
        expect(declared(item(title), 'border-left'), label).toBeUndefined()
      }
    }
    delete document.documentElement.dataset.theme
    // A read item has the plain frame there too.
    expect(declared(item('Seu clube. A sua cara.'), 'border-left-width')).toBeUndefined()
    expect(declared(item('Seu clube. A sua cara.'), 'border-left-color')).toBeUndefined()
    await waitFor(() => expect(app.onCount).toHaveBeenLastCalledWith(2))
  })
})
