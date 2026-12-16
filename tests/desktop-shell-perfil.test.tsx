// @vitest-environment jsdom
//
// The Perfil tab beside the side rail of a desktop (desktop rework, D3): the tab of the phone
// (ProfileHubPhone) in two columns under the head of the page, as the desktop prototype draws it.
// The club, its numbers, its rows and Membro at the left; the settings of the site, the help and the
// way out in the column at the right; the fan game note is the footer's. jsdom has no layout: the
// grid and the boxes are measured in a browser in the PR; here the tests read the markup, the
// actions and the declared values.
import './dom-setup'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const harness = vi.hoisted(() => ({
  profile: null as Record<string, unknown> | null,
  series: null as Record<string, unknown> | null,
}))

vi.mock('../src/lib/supabase', () => ({ getSupabase: vi.fn(async () => null) }))
vi.mock('../src/native', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/native')>()),
  isNativeApp: () => false,
  isNativeExperience: () => false,
}))
vi.mock('../src/multiplayerProfile', async (importOriginal) => {
  const original = await importOriginal<typeof import('../src/multiplayerProfile')>()
  return {
    ...original,
    fetchMyMultiplayerPublicProfile: async () => ({ ok: true, profile: harness.profile ? original.multiplayerPublicProfileFromRow(harness.profile) : null }),
  }
})
vi.mock('../src/clubProfile', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/clubProfile')>()),
  fetchClubProfile: async () => null,
}))
vi.mock('../src/multiplayerSeries', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/multiplayerSeries')>()),
  loadOwnMultiplayerSeriesTable: async () => (harness.series ? { ok: true, table: harness.series } : { ok: false, error: 'none' }),
}))

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { AppShellProvider } from '../src/appShell'
import { AuthCtx, type AuthValue } from '../src/authContext'
import { ConfirmSheetHost } from '../src/components/ConfirmSheet'
import { ProfileHub, type ProfileHubProps } from '../src/components/appShell/ProfileHub'
import { forgetProfileHubData } from '../src/components/appShell/profileHubData'
import { setLang } from '../src/i18n'
import { REPLAY_KEPT_ATTRIBUTES } from '../src/posthog'
import { createCssResolver } from './css-computed'
import { parseRules, selectorsOf, unwrapSupports } from './css-rules'

const USER = '38000000-0000-4000-8000-000000000016'

function account(over: Partial<AuthValue> = {}): AuthValue {
  return {
    ready: true, paidResolved: true, session: null, userId: USER, email: 'craque@38zero.local', isRegistered: true,
    paid: false, patron: false, renewsAt: null, provider: null, subscriptionActive: false, discordId: null,
    displayName: 'Craque 10', displayNameChangedAt: null, cloudEnabled: true, wakeAuth: () => {},
    signInWithEmail: async () => ({ ok: true }), verifyEmailCode: async () => ({ ok: true }),
    signInWithGoogle: async () => ({ ok: false }), signInWithApple: async () => ({ ok: false }),
    signOut: vi.fn(async () => {}), deleteAccount: vi.fn(async () => ({ ok: true })),
    refreshProfile: async () => false, updateDisplayName: async () => ({ ok: false }),
    ...over,
  } as AuthValue
}

const visitor = () => account({ userId: null, email: null, isRegistered: false, displayName: null })

function handlers() {
  return {
    onLang: vi.fn<ProfileHubProps['onLang']>(), onToggleTheme: vi.fn<ProfileHubProps['onToggleTheme']>(),
    onAccount: vi.fn<ProfileHubProps['onAccount']>(), onUpsell: vi.fn<ProfileHubProps['onUpsell']>(),
    onSubscription: vi.fn<ProfileHubProps['onSubscription']>(), onPlayer: vi.fn<ProfileHubProps['onPlayer']>(),
    onFriends: vi.fn<ProfileHubProps['onFriends']>(), onTrophies: vi.fn<ProfileHubProps['onTrophies']>(),
    onSquadBank: vi.fn<NonNullable<ProfileHubProps['onSquadBank']>>(), onNotifications: vi.fn<ProfileHubProps['onNotifications']>(),
  }
}

type Shell = 'rail' | 'phone'

function mount({ auth = account(), shell = 'rail' as Shell, theme = 'light' as 'light' | 'dark', props = {} as Partial<ProfileHubProps> } = {}) {
  const on = handlers()
  const view = render(
    <AuthCtx.Provider value={auth}>
      <AppShellProvider value rail={shell === 'rail'}>
        {/* The class App gives the page: the stylesheets hang on it. */}
        <div className={shell === 'rail' ? 'app app-shell-on app-shell-rail' : 'app app-shell-on'}>
          <ProfileHub lang="pt" theme={theme} {...on} {...props} />
        </div>
        <ConfirmSheetHost />
      </AppShellProvider>
    </AuthCtx.Provider>,
  )
  return { ...view, on, auth }
}

const ownProfile = (over: Record<string, unknown> = {}) => ({
  slug: 'craque-10', user_key: 'f'.repeat(64), display_name: 'Craque 10', bio: null, theme: 'classic', is_owner: true,
  is_member: false, is_patron: false, member_since: null, equipped_frame_key: null, equipped_medal_key: null, medals: [],
  current_season: null, ...over,
})
const seriesTable = (series: string) => ({
  ready: true, series, size: 30, seasonNumber: 7, rows: [],
  caller: { series, position: 3, zone: 'promotion', movement: null, previousSeries: null, totalPoints: 1367 },
})

const page = () => document.querySelector('main.perfil-desk') as HTMLElement
const left = () => document.querySelector('.perfil-desk-cols > .perfil-desk-main') as HTMLElement
const right = () => document.querySelector('.perfil-desk-cols > aside.app-desk-aside') as HTMLElement
const titles = (root: HTMLElement) => [...root.querySelectorAll('.app-row-title')].map((el) => el.textContent)
const row = (name: RegExp | string) => screen.getByRole('button', { name })

beforeEach(() => {
  localStorage.clear()
  setLang('pt')
  forgetProfileHubData()
  harness.profile = ownProfile()
  harness.series = null
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('the Perfil tab beside the side rail', () => {
  it('draws the head of the page and two columns: the club at the left, settings and help at the right', async () => {
    harness.series = seriesTable('B')
    mount()
    expect(page().matches('.app-hub.app-page.perfil-page')).toBe(true)
    // One h1, in the head of the page; nothing of the phone title nor of the hub of phase 1.
    expect(screen.getAllByRole('heading', { level: 1 }).map((h) => h.textContent)).toEqual(['Perfil'])
    expect(page().querySelector(':scope > .app-desk-head h1')?.textContent).toBe('Perfil')
    expect(document.querySelector('.app-large-title, .app-hub-account, .app-hub-row, .site-menu-langs')).toBeNull()

    const cols = page().querySelector(':scope > .app-desk-cols') as HTMLElement
    expect(cols.classList.contains('is-wide')).toBe(true)
    expect([...cols.children].map((child) => child.className)).toEqual(['perfil-desk-main', 'app-desk-aside perfil-desk-aside'])

    // Left: the club with its frame wrapper, the three numbers, the club rows, Membro.
    expect([...left().children].map((child) => child.className)).toEqual(['perfil-head', 'perfil-stats', 'app-section', 'app-section'])
    expect(left().querySelector('.perfil-head > .club-public-identity.perfil-crest')).not.toBeNull()
    expect(titles(left())).toEqual(['Minha conta', 'Molduras e medalhas', 'Troféus', 'Amigos', 'Elencos', 'Seja membro 38-0'])

    // Right: the settings of the site, the help, the way out.
    expect(right().getAttribute('aria-label')).toBe('Ajustes e ajuda')
    expect([...right().querySelectorAll('.app-section-head h2')].map((h) => h.textContent)).toEqual(['Site', 'Ajuda'])
    expect(titles(right())).toEqual(['Tema', 'Idioma', 'Sobre', 'Privacidade', 'Termos', 'Contato', '@jogue38zero', 'Discord'])
    expect(right().lastElementChild?.matches('.perfil-leave')).toBe(true)
    expect(within(right()).getByRole('button', { name: 'Sair da conta' })).toBeTruthy()
    expect(within(right()).getByRole('button', { name: 'Excluir conta' })).toBeTruthy()

    // The footer of the page ends with the fan game note: the tab does not say it twice.
    expect(document.querySelector('.app-hub-note')).toBeNull()

    // The edition line: the handle and the série land in it, as in the head of the club.
    const edition = page().querySelector('.app-desk-edition') as HTMLElement
    await waitFor(() => expect(edition.firstElementChild?.textContent).toBe('@craque-10 · Série B'))
    expect(left().querySelector('.perfil-handle')?.textContent).toBe('@craque-10 · Série B')
  })

  it('keeps the edition line one text line tall before the handle lands, so the columns do not move', () => {
    harness.profile = null
    mount()
    const spans = [...page().querySelectorAll('.app-desk-edition > span')].map((span) => span.textContent)
    expect(spans).toEqual(['\u00a0', ''])
  })

  it('says since when a member is one, and wears the frame and the medal of a Patrono in the frame wrapper', async () => {
    harness.profile = ownProfile({ is_member: true, is_patron: true, member_since: '2025-08-12T12:00:00Z', equipped_frame_key: 'patron_aurora', equipped_medal_key: 'v3_champion' })
    mount({ auth: account({ paid: true, patron: true }) })
    await waitFor(() => expect(left().querySelector('.perfil-head .club-public-identity > .player-actions-profile-frame.has-equipped-frame')).not.toBeNull())
    expect(left().querySelector('.perfil-head .player-actions-frame-medal')).not.toBeNull()
    expect(left().querySelector('.perfil-head .member-badge.is-patron')).not.toBeNull()
    expect(page().querySelector('.app-desk-edition')?.lastElementChild?.textContent).toBe('membro desde 2025')
    expect(titles(left()).at(-1)).toBe('Patrono 38-0')
  })

  it('every action of the two columns still goes where it went', async () => {
    const { on, auth } = mount({ props: { friendsWaiting: 2 } })
    fireEvent.click(within(left()).getByRole('button', { name: 'Abrir conta' }))
    expect(on.onAccount).toHaveBeenCalledTimes(1)
    fireEvent.click(within(left()).getByRole('button', { name: /Molduras e medalhas/ }))
    fireEvent.click(within(page()).getByRole('button', { name: 'Personalizar clube' }))
    expect(on.onPlayer).toHaveBeenCalledTimes(2)
    fireEvent.click(row(/Troféus/))
    expect(on.onTrophies).toHaveBeenCalledTimes(1)
    expect(within(row(/Amigos/)).getByLabelText('2 novidades').textContent).toBe('2')
    fireEvent.click(row(/Amigos/))
    expect(on.onFriends).toHaveBeenCalledTimes(1)
    fireEvent.click(row(/Elencos/))
    expect(on.onSquadBank).toHaveBeenCalledTimes(1)
    fireEvent.click(await screen.findByRole('button', { name: /Seja membro 38-0/ }))
    expect(on.onUpsell).toHaveBeenCalledTimes(1)

    // Tema and Idioma, in the column at the right.
    fireEvent.click(within(right()).getByRole('button', { name: 'Dia' }))
    expect(on.onToggleTheme).not.toHaveBeenCalled()
    fireEvent.click(within(right()).getByRole('button', { name: 'Noite' }))
    expect(on.onToggleTheme).toHaveBeenCalledTimes(1)
    fireEvent.click(within(right()).getByRole('button', { name: 'EN' }))
    expect(on.onLang).toHaveBeenCalledWith('en')
    // The help pages are links of the site.
    expect(within(right()).getByRole('link', { name: /Privacidade/ }).getAttribute('href')).toBe('/privacidade')

    // The way out asks first, in the confirmation sheet.
    fireEvent.click(within(right()).getByRole('button', { name: 'Sair da conta' }))
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Sair da conta?' })).getByRole('button', { name: 'Sair' }))
    await waitFor(() => expect(auth.signOut).toHaveBeenCalledTimes(1))
    fireEvent.click(within(right()).getByRole('button', { name: 'Excluir conta' }))
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Apagar sua conta e sala de troféus do 38-0?' })).getByRole('button', { name: 'Excluir conta' }))
    await waitFor(() => expect(auth.deleteAccount).toHaveBeenCalledTimes(1))
  })

  it('a member goes to the subscription from the left column', () => {
    const { on } = mount({ auth: account({ paid: true }) })
    fireEvent.click(within(left()).getByRole('button', { name: /Membro 38-0/ }))
    expect(on.onSubscription).toHaveBeenCalledTimes(1)
  })

  it('a visitor gets the sign-in card at the left, no way to customize a club and no way out of an account', () => {
    const { on } = mount({ auth: visitor() })
    expect(left().firstElementChild?.matches('.app-card.perfil-signin')).toBe(true)
    fireEvent.click(within(left()).getByRole('button', { name: 'Entrar ou criar conta' }))
    expect(on.onAccount).toHaveBeenCalledTimes(1)
    expect(document.querySelector('.app-desk-head-side, .perfil-leave')).toBeNull()
    expect(titles(right())).toContain('Tema')
  })

  it('names the settings of the site in the language of the player, and the phone keeps App', () => {
    const settingsTitle = () => document.getElementById('perfil-app-title')?.textContent
    for (const [lang, name] of [['pt', 'Site'], ['en', 'Website'], ['es', 'Sitio web']] as const) {
      setLang(lang)
      mount()
      expect(settingsTitle()).toBe(name)
      cleanup()
      mount({ shell: 'phone' })
      expect(settingsTitle()).toBe('App')
      cleanup()
    }
  })

  it('in the phone shell the tab keeps its one column, its title and the note', () => {
    mount({ shell: 'phone' })
    expect(document.querySelector('.perfil-desk, .app-desk-head, .app-desk-cols, .perfil-desk-customize')).toBeNull()
    expect(document.querySelector('.perfil-page > .app-large-title h1')?.textContent).toBe('Perfil')
    expect(document.querySelector('.perfil-page > .app-hub-note')).not.toBeNull()
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual(['Craque 10', 'App', 'Ajuda'])
  })
})

describe('the stylesheet of the Perfil tab beside the rail', () => {
  const read = (path: string) => readFileSync(resolve(__dirname, '..', path), 'utf8')
  const file = 'src/components/appShell/ProfileHubDesk.css'

  it('styles only the page beside the rail, and only classes of this tab', () => {
    const rules = parseRules(read(file))
    expect(rules.length).toBeGreaterThan(10)
    for (const rule of rules) {
      for (const selector of selectorsOf(rule.selector)) {
        const scoped = selector.startsWith('.app.app-shell-rail ') || selector.startsWith(":root[data-theme='dark'] .app.app-shell-rail ")
        expect(scoped, selector).toBe(true)
        expect(selector.includes('.perfil-'), selector).toBe(true)
      }
    }
  })

  it('uses no blur, no fixed box, no media query and only attribute selectors the session replay keeps', () => {
    const css = read(file)
    expect(css).not.toMatch(/backdrop-filter|filter:\s*blur|position:\s*(fixed|sticky)|@media|@supports/)
    for (const [, attribute] of css.matchAll(/\[([a-z-]+)[~|^$*]?=/g)) expect(REPLAY_KEPT_ATTRIBUTES.has(attribute), attribute).toBe(true)
  })

  const sheets = () => [
    'src/index.css', 'src/components/ClubProfileIdentity.css', 'src/components/appShell/AppKit.css',
    'src/components/appShell/ProfileHubPhone.css', 'src/components/appShell/AppDesk.css', file,
  ].map(read).map(unwrapSupports)

  it('lays the tab out in two columns at 1024, 1280 and 1440px, with nothing that follows the scroll', () => {
    mount()
    const cols = document.querySelector('.perfil-desk-cols') as HTMLElement
    const crest = document.querySelector('.perfil-head .club-crest') as HTMLElement
    const help = right().querySelector('[aria-labelledby="perfil-help-title"] .app-row.is-link') as HTMLElement
    for (const px of [1024, 1280, 1440]) {
      const css = createCssResolver(sheets(), { width: px })
      expect(css.winners(cols).get('display')?.value, `grid at ${px}`).toBe('grid')
      expect(css.winners(cols).get('grid-template-columns')?.value, `columns at ${px}`).toBe('minmax(0, 1fr) var(--shell-aside-w, 340px)')
      expect(css.winners(right()).get('position')?.value ?? 'static', `aside at ${px}`).toBe('static')
      // The crest of the "Meu jogador" page, in the head as tall as its frame.
      expect(css.winners(crest).get('width')?.value, `crest at ${px}`).toBe('60px')
      expect(css.winners(document.querySelector('.perfil-head') as HTMLElement).get('min-height')?.value).toBe('108px')
      // The help links are mouse rows; the way out starts at the start of the column.
      expect(css.winners(help).get('min-height')?.value, `help row at ${px}`).toBe('46px')
      expect(css.winners(right().querySelector('.perfil-leave') as HTMLElement).get('justify-items')?.value).toBe('start')
    }
  })

  it('leaves the phone tab as it was', () => {
    mount({ shell: 'phone' })
    const css = createCssResolver(sheets(), { width: 390 })
    expect(css.winners(document.querySelector('.perfil-head .club-crest') as HTMLElement).get('width')?.value).toBe('52px')
    expect(css.winners(document.querySelector('.perfil-head') as HTMLElement).get('min-height')?.value).toBe('102px')
    expect(css.winners(document.querySelector('.perfil-leave') as HTMLElement).get('justify-items')?.value).toBe('center')
    const help = document.querySelector('[aria-labelledby="perfil-help-title"] .app-row.is-link') as HTMLElement
    expect(css.winners(help).get('min-height')?.value).toBe('56px')
  })
})
