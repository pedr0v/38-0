// @vitest-environment jsdom
import './dom-setup'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { createElement } from 'react'
import { AuthCtx, type AuthValue } from '../src/authContext'
import { priceLabel } from '../src/billing'
import { SiteHeader, type SiteHeaderProps } from '../src/components/SiteHeader'
import { todaysChallenge } from '../src/engine/daily'
import { setLang } from '../src/i18n'
import { recordDailyPlay } from '../src/persistence'
import { soloCompetitions } from '../src/soloCompetitions'

function authValue(overrides: Partial<AuthValue> = {}): AuthValue {
  return {
    ready: true,
    paidResolved: true,
    session: null,
    userId: null,
    email: null,
    isRegistered: false,
    paid: false,
    renewsAt: null,
    patron: false,
    lifetimeMember: false,
    lifetimePatron: false,
    provider: null,
    subscriptionActive: false,
    discordId: null,
    displayName: null,
    displayNameChangedAt: null,
    favoriteClub: null,
    favoriteClubPrompted: true,
    cloudEnabled: true,
    wakeAuth: () => {},
    signInWithEmail: async () => ({ ok: false }),
    verifyEmailCode: async () => ({ ok: false }),
    signInWithGoogle: async () => ({ ok: false }),
    signInWithApple: async () => ({ ok: false }),
    signOut: async () => {},
    deleteAccount: async () => ({ ok: false }),
    refreshProfile: async () => false,
    updateDisplayName: async () => ({ ok: false }),
    setFavoriteClub: async () => ({ ok: false }),
    ...overrides,
  }
}

function headerProps(overrides: Partial<SiteHeaderProps> = {}) {
  const actions = {
    home: vi.fn(),
    daily: vi.fn(),
    multiplayer: vi.fn(),
    solo: vi.fn(),
    ranking: vi.fn(),
    trophies: vi.fn(),
    friends: vi.fn(),
    squadBank: vi.fn(),
  }
  const props: SiteHeaderProps = {
    crumb: null,
    current: 'home',
    onHome: vi.fn(),
    onUpsell: vi.fn(),
    onAccount: vi.fn(),
    actions,
    lang: 'pt',
    onLang: vi.fn(),
    theme: 'light',
    onToggleTheme: vi.fn(),
    friendsUnread: 0,
    ...overrides,
  }
  return { props, actions }
}

function renderHeader(auth: AuthValue, overrides: Partial<SiteHeaderProps> = {}) {
  const { props, actions } = headerProps(overrides)
  const view = render(createElement(AuthCtx.Provider, { value: auth }, createElement(SiteHeader, props)))
  return { view, props, actions }
}

function openMenu() {
  fireEvent.click(screen.getByRole('button', { name: 'Abrir menu' }))
  return within(screen.getByRole('dialog', { name: 'Menu' }))
}

beforeEach(() => {
  setLang('pt')
  localStorage.clear()
  delete (window as unknown as { gtag?: unknown }).gtag
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('SiteHeader', () => {
  it('offers the membership and the sign-in to a signed-out free player', () => {
    const gtag = vi.fn()
    ;(window as unknown as { gtag?: typeof gtag }).gtag = gtag
    const { props } = renderHeader(authValue())

    const member = screen.getByRole('button', { name: /Seja membro/ })
    // The price comes from the billing catalog of this domain, never from the design.
    expect(member.textContent).toContain(priceLabel('monthly'))
    fireEvent.click(member)
    expect(props.onUpsell).toHaveBeenCalledWith('header', undefined)
    expect(gtag).toHaveBeenCalledWith('event', 'membership_cta_clicked', expect.objectContaining({ surface: 'header' }))

    fireEvent.click(screen.getByRole('button', { name: 'Entrar ou criar conta' }))
    expect(props.onAccount).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole('button', { name: 'Voltar ao inicio' }))
    expect(props.onHome).toHaveBeenCalledOnce()
    expect(screen.getByText('o jornal da campanha perfeita')).toBeTruthy()
  })

  it('shows a member the avatar with the member mark and no offer', () => {
    const { view, props } = renderHeader(authValue({
      userId: 'member', email: 'pedro@test.local', isRegistered: true, paid: true, displayName: 'Pedro',
    }))
    expect(view.container.querySelector('.member-chip')).toBeNull()
    expect(screen.queryByRole('button', { name: /Seja membro/ })).toBeNull()
    const account = screen.getByRole('button', { name: 'Abrir conta' })
    expect(account.classList.contains('is-member')).toBe(true)
    expect(account.textContent).toContain('Pedro')
    expect(account.textContent).toContain('★ MEMBRO')
    expect(account.querySelector('.site-header-avatar')?.textContent).toBe('P')
    fireEvent.click(account)
    expect(props.onAccount).toHaveBeenCalledOnce()

    const menu = openMenu()
    expect(menu.queryByText(/Seja membro/)).toBeNull()
    expect(menu.getByRole('button', { name: 'Abrir conta' }).textContent).toBe('Minha conta')
  })

  it('gives a Patrono the patron ring and the existing PATRONO badge', () => {
    renderHeader(authValue({
      userId: 'patron', email: 'bia@test.local', isRegistered: true, paid: true, patron: true, displayName: 'Bia 38',
    }))
    const account = screen.getByRole('button', { name: 'Abrir conta' })
    expect(account.classList.contains('is-patron')).toBe(true)
    const badge = account.querySelector('.member-badge.is-patron')
    expect(badge?.textContent).toBe('PATRONO')
    expect(account.textContent).not.toContain('★ MEMBRO')
    expect(screen.queryByRole('button', { name: /Seja membro/ })).toBeNull()
  })

  it('hides every account control when the build has no cloud accounts', () => {
    renderHeader(authValue({ cloudEnabled: false }))
    expect(screen.queryByRole('button', { name: /Seja membro/ })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Entrar ou criar conta' })).toBeNull()
    const menu = openMenu()
    expect(menu.queryByRole('button', { name: 'Entrar ou criar conta' })).toBeNull()
    expect(menu.queryByText(/Seja membro/)).toBeNull()
  })

  it('shows the breadcrumb on an inner screen and hides the offer on the membership page', () => {
    const { props } = renderHeader(authValue(), { crumb: 'Ranking', current: 'ranking', hideMemberOffer: true })
    expect(screen.queryByText('o jornal da campanha perfeita')).toBeNull()
    expect(screen.getByText('Ranking')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /Início/ }))
    expect(props.onHome).toHaveBeenCalledOnce()
    expect(screen.queryByRole('button', { name: /Seja membro/ })).toBeNull()
  })
})

describe('SiteMenu (≡)', () => {
  it('holds every action the old header offered, and each one closes the menu', () => {
    const gtag = vi.fn()
    ;(window as unknown as { gtag?: typeof gtag }).gtag = gtag
    const { props, actions } = renderHeader(authValue())

    // Home, Daily, Multiplayer, solo, ranking, trophies, friends and the Squad Bank.
    const destinations: [string | RegExp, keyof typeof actions][] = [
      ['Início', 'home'],
      [/^Desafio do Dia/, 'daily'],
      ['Multiplayer', 'multiplayer'],
      [/^Jogar sozinho/, 'solo'],
      ['Ranking', 'ranking'],
      ['Troféus', 'trophies'],
      ['Amigos', 'friends'],
      ['Elencos', 'squadBank'],
    ]
    for (const [name, action] of destinations) {
      const menu = openMenu()
      fireEvent.click(menu.getByRole('button', { name }))
      expect(actions[action]).toHaveBeenCalledOnce()
      expect(screen.queryByRole('dialog', { name: 'Menu' })).toBeNull()
    }

    // The member offer (free player) on top of the menu.
    fireEvent.click(openMenu().getByRole('button', { name: /Seja membro/ }))
    expect(props.onUpsell).toHaveBeenCalledWith('menu', undefined)
    expect(gtag).toHaveBeenCalledWith('event', 'membership_cta_clicked', expect.objectContaining({ surface: 'menu' }))

    // The account entry.
    fireEvent.click(openMenu().getByRole('button', { name: 'Entrar ou criar conta' }))
    expect(props.onAccount).toHaveBeenCalledOnce()

    // The language switch and the night edition stay in the open menu.
    const menu = openMenu()
    const langs = within(menu.getByRole('group', { name: 'Idioma' }))
    expect(langs.getByRole('button', { name: 'PT' }).getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(langs.getByRole('button', { name: 'ES' }))
    expect(props.onLang).toHaveBeenCalledWith('es')
    const night = menu.getByRole('switch', { name: 'Modo noturno' })
    expect(night.getAttribute('aria-checked')).toBe('false')
    fireEvent.click(night)
    expect(props.onToggleTheme).toHaveBeenCalledOnce()
    expect(screen.getByRole('dialog', { name: 'Menu' })).toBeTruthy()

    // The legal links sit in the menu footer.
    expect(menu.getByRole('link', { name: 'Sobre' }).getAttribute('href')).toBe('/sobre')
    expect(menu.getByRole('link', { name: 'Privacidade' }).getAttribute('href')).toBe('/privacidade')
  })

  it('leaves the Squad Bank out while it is not launched', () => {
    const { actions } = headerProps()
    renderHeader(authValue(), { actions: { ...actions, squadBank: undefined } })
    expect(openMenu().queryByRole('button', { name: 'Elencos' })).toBeNull()
  })

  it('names the Daily number, the attempts left, the solo count and the unread messages', () => {
    vi.useFakeTimers()
    vi.setSystemTime(Date.UTC(2026, 8, 27, 12, 0, 0))
    const challenge = todaysChallenge('wc', Date.now())
    renderHeader(authValue(), { friendsUnread: 3 })
    let menu = openMenu()
    expect(menu.getByRole('button', { name: /^Desafio do Dia/ }).textContent).toContain(`#${challenge.number} · 1 hoje`)
    expect(menu.getByRole('button', { name: /^Jogar sozinho/ }).textContent).toContain(`${soloCompetitions().length} campeonatos`)
    expect(menu.getByLabelText('3 não lidas').textContent).toBe('3')
    fireEvent.click(menu.getByRole('button', { name: 'Fechar menu' }))

    recordDailyPlay(challenge.group, challenge.dayIndex)
    menu = openMenu()
    expect(menu.getByRole('button', { name: /^Desafio do Dia/ }).textContent).toContain(`#${challenge.number} · feito`)
  })

  it('marks the screen on view and closes on Escape with focus back on ≡', () => {
    renderHeader(authValue(), { current: 'ranking' })
    const trigger = screen.getByRole('button', { name: 'Abrir menu' })
    const menu = openMenu()
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    expect(menu.getByRole('button', { name: 'Ranking' }).getAttribute('aria-current')).toBe('page')
    expect(document.activeElement).toBe(menu.getByRole('button', { name: 'Fechar menu' }))
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: 'Menu' })).toBeNull()
    expect(document.activeElement).toBe(trigger)
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
  })
})
