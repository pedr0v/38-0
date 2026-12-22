// @vitest-environment jsdom
//
// Mobile rework, phase 4: the Perfil tab in the app shell of a phone (ProfileHubPhone). The club of
// the player and its numbers, the membership, the settings of the app, the help pages opened inside
// the app, signing out and deleting the account. Beside the rail of a desktop the same tab stands
// in two columns (tests/desktop-shell-perfil.test.tsx).
import './dom-setup'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const harness = vi.hoisted(() => ({
  native: false,
  // The store of the native bundle. `null`: no recognized store, a bundle that sells nothing.
  store: 'apple' as 'apple' | 'google' | null,
  online: true,
  events: [] as [string, Record<string, unknown> | undefined][],
  sheets: [] as [string, string | undefined][],
  impacts: [] as string[],
  notifications: [] as string[],
  browserOpened: [] as string[],
  profile: null as Record<string, unknown> | null,
  profileFails: false,
  profileCalls: 0,
  club: null as Record<string, unknown> | null,
  series: null as Record<string, unknown> | null,
}))

vi.mock('../src/lib/supabase', () => ({ getSupabase: vi.fn(async () => null) }))
vi.mock('../src/native', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/native')>()),
  isNativeApp: () => harness.native,
  isNativeExperience: () => harness.native,
  // The native runtime whole: a store app names its store (tests/native-runtime.ts says why).
  nativeStoreProvider: () => (harness.native ? harness.store : null),
}))
vi.mock('../src/network', () => ({
  onlineNow: () => harness.online,
  nativeOffline: () => harness.native && !harness.online,
}))
vi.mock('@capacitor/haptics', () => ({
  ImpactStyle: { Light: 'LIGHT', Medium: 'MEDIUM', Heavy: 'HEAVY' },
  NotificationType: { Success: 'SUCCESS', Warning: 'WARNING', Error: 'ERROR' },
  Haptics: {
    impact: async ({ style }: { style: string }) => { harness.impacts.push(style) },
    notification: async ({ type }: { type: string }) => { harness.notifications.push(type) },
  },
}))
vi.mock('@capacitor/browser', () => ({
  Browser: { open: async ({ url }: { url: string }) => { harness.browserOpened.push(url) } },
}))
vi.mock('../src/analytics', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/analytics')>()),
  trackEvent: (name: string, props?: Record<string, unknown>) => { harness.events.push([name, props]) },
}))
vi.mock('../src/shellEvents', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/shellEvents')>()),
  trackSheetOpen: (sheet: string, surface?: string) => { harness.sheets.push([sheet, surface]) },
}))
vi.mock('../src/multiplayerProfile', async (importOriginal) => {
  const original = await importOriginal<typeof import('../src/multiplayerProfile')>()
  return {
    ...original,
    fetchMyMultiplayerPublicProfile: async () => {
      harness.profileCalls += 1
      if (harness.profileFails) return { ok: false, profile: null, error: 'offline' }
      return { ok: true, profile: harness.profile ? original.multiplayerPublicProfileFromRow(harness.profile) : null }
    },
  }
})
vi.mock('../src/clubProfile', async (importOriginal) => {
  const original = await importOriginal<typeof import('../src/clubProfile')>()
  return { ...original, fetchClubProfile: async () => (harness.club ? original.clubProfileFromRow(harness.club) : null) }
})
vi.mock('../src/multiplayerSeries', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/multiplayerSeries')>()),
  loadOwnMultiplayerSeriesTable: async () => (harness.series ? { ok: true, table: harness.series } : { ok: false, error: 'none' }),
}))

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { withoutSiteNav } from '../scripts/site-content.mjs'
import { AppShellProvider } from '../src/appShell'
import { AuthCtx, type AuthValue } from '../src/authContext'
import { ConfirmSheetHost } from '../src/components/ConfirmSheet'
import { OverlaySheet } from '../src/components/OverlaySheet'
import { ProfileHub, type ProfileHubProps } from '../src/components/appShell/ProfileHub'
import { forgetProfileHubData } from '../src/components/appShell/profileHubData'
import { challengeDayIndex } from '../src/engine/daily'
import { hapticsEnabled, setHapticsEnabled } from '../src/hapticsPreference'
import { HELP_PAGES, helpFrameLink, helpFramePageUrl } from '../src/helpFrameLinks'
import { setLang } from '../src/i18n'
import { ImpactStyle, nativeImpact, nativeNotify } from '../src/nativeFeedback'
import { writeDailyStreak } from '../src/persistence'
import { effectiveCareer, loadCareer, loadRecords, type CareerStats, type RecordEntry } from '../src/records'
import { Trophies } from '../src/screens/Trophies'
import { trophyTotals } from '../src/trophyTotals'
import { loseFocus } from './lostFocus'

const USER = '38000000-0000-4000-8000-000000000016'

function account(over: Partial<AuthValue> = {}): AuthValue {
  const value: Partial<AuthValue> = {
    ready: true,
    paidResolved: true,
    session: null,
    userId: USER,
    email: 'craque@38zero.local',
    isRegistered: true,
    paid: false,
    patron: false,
    renewsAt: null,
    provider: null,
    subscriptionActive: false,
    discordId: null,
    displayName: 'Craque 10',
    displayNameChangedAt: null,
    favoriteClub: null,
    favoriteClubPrompted: true,
    cloudEnabled: true,
    wakeAuth: () => {},
    signInWithEmail: async () => ({ ok: true }),
    verifyEmailCode: async () => ({ ok: true }),
    signInWithGoogle: async () => ({ ok: false }),
    signInWithApple: async () => ({ ok: false }),
    signOut: vi.fn(async () => {}),
    deleteAccount: vi.fn(async () => ({ ok: true })),
    refreshProfile: async () => false,
    updateDisplayName: async () => ({ ok: false }),
    ...over,
  }
  return value as AuthValue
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

interface MountOptions {
  auth?: AuthValue
  shell?: boolean
  rail?: boolean
  theme?: 'light' | 'dark'
  lang?: 'pt' | 'en' | 'es'
  props?: Partial<ProfileHubProps>
}

function mount({ auth = account(), shell = true, rail = false, theme = 'light', lang = 'pt', props = {} }: MountOptions = {}) {
  const on = handlers()
  const view = render(
    <AuthCtx.Provider value={auth}>
      <AppShellProvider value={shell} rail={rail}>
        <ProfileHub lang={lang} theme={theme} {...on} {...props} />
        <ConfirmSheetHost />
      </AppShellProvider>
    </AuthCtx.Provider>,
  )
  return { ...view, on, auth }
}

const row = (name: RegExp | string) => screen.getByRole('button', { name })
const ownProfile = (over: Record<string, unknown> = {}) => ({
  slug: 'craque-10', user_key: 'f'.repeat(64), display_name: 'Craque 10', bio: null, theme: 'classic', is_owner: true,
  is_member: false, is_patron: false, member_since: null, equipped_frame_key: null, equipped_medal_key: null, medals: [],
  current_season: null, ...over,
})
const seriesTable = (series: string) => ({
  ready: true, series, size: 30, seasonNumber: 7, rows: [],
  caller: { series, position: 3, zone: 'promotion', movement: null, previousSeries: null, totalPoints: 1367 },
})

function career(over: Partial<CareerStats> = {}): CareerStats {
  return { campaigns: 0, games: 0, wins: 0, draws: 0, losses: 0, titles: 0, unbeaten: 0, perfects: 0, bestStreak: 0, byComp: {}, ...over } as CareerStats
}

beforeEach(() => {
  localStorage.clear()
  setLang('pt')
  forgetProfileHubData()
  Object.assign(harness, {
    native: false, store: 'apple', online: true, events: [], sheets: [], impacts: [], notifications: [], browserOpened: [],
    profile: ownProfile(), profileFails: false, profileCalls: 0, club: null, series: null,
  })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('the Perfil tab in the phone shell', () => {
  it('is the new page: one h1, the club, the three numbers, then the club rows, Membro, App and Ajuda', async () => {
    harness.series = seriesTable('B')
    const { container } = mount()
    expect(container.querySelector('main.app-hub.app-page.perfil-page')).toBeTruthy()
    expect(screen.getAllByRole('heading', { level: 1 }).map((h) => h.textContent)).toEqual(['Perfil'])
    // Nothing of the hub of phase 1.
    expect(container.querySelector('.app-hub-account, .app-hub-row, .app-hub-group, .site-menu-langs')).toBeNull()

    const head = screen.getByRole('region', { name: 'Seu clube' })
    expect(within(head).getByRole('heading', { level: 2 }).textContent).toBe('Craque 10')
    // The handle and the série land in the line that is there from the first render.
    expect(head.querySelector('.perfil-handle')?.textContent).toBe('\u00a0')
    await waitFor(() => expect(head.querySelector('.perfil-handle')?.textContent).toBe('@craque-10 · Série B'))
    expect(within(head).getByText('Conta grátis')).toBeTruthy()

    expect([...container.querySelectorAll('.perfil-stats dt')].map((el) => el.textContent)).toEqual(['títulos', 'salas', 'dias seguidos'])
    expect([...container.querySelectorAll('.perfil-page .app-row-title')].map((el) => el.textContent)).toEqual([
      'Minha conta', 'Molduras e medalhas', 'Troféus', 'Amigos', 'Elencos', 'Seja membro 38-0', 'Tema', 'Idioma',
      'Sobre', 'Privacidade', 'Termos', 'Contato', '@jogue38zero', 'Discord',
    ])
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual(['Craque 10', 'App', 'Ajuda'])
  })

  it('every club row goes where the hub sent it', () => {
    const { on } = mount({ props: { friendsWaiting: 3 } })
    fireEvent.click(row('Abrir conta'))
    expect(on.onAccount).toHaveBeenCalledTimes(1)
    // The account modal gives the focus back to this row.
    expect(row('Abrir conta').hasAttribute('data-account-entry')).toBe(true)
    fireEvent.click(row(/Molduras e medalhas/))
    expect(on.onPlayer).toHaveBeenCalledTimes(1)
    fireEvent.click(row(/Troféus/))
    expect(on.onTrophies).toHaveBeenCalledTimes(1)
    const friends = row(/Amigos/)
    expect(within(friends).getByLabelText('3 novidades').textContent).toBe('3')
    fireEvent.click(friends)
    expect(on.onFriends).toHaveBeenCalledTimes(1)
    fireEvent.click(row(/Elencos/))
    expect(on.onSquadBank).toHaveBeenCalledTimes(1)
  })

  it('Elencos is a row only while the Squad Bank is launched, and Amigos has no badge with nobody waiting', () => {
    mount({ props: { onSquadBank: undefined } })
    expect(screen.queryByRole('button', { name: /Elencos/ })).toBeNull()
    expect(row(/Amigos/).querySelector('.app-shell-badge')).toBeNull()
  })

  it('the crest wears the frame and the medal of the player, inside the wrapper every frame is drawn for', async () => {
    harness.profile = ownProfile({ is_member: true, is_patron: true, equipped_frame_key: 'patron_aurora', equipped_medal_key: 'v3_champion' })
    harness.club = { ...harness.profile, club_identity: { clubName: 'Craque Futebol Clube', initials: 'CFC' }, earned_titles: [] }
    const { container } = mount({ auth: account({ paid: true, patron: true }) })
    const frame = () => container.querySelector('.perfil-head .club-public-identity > .player-actions-profile-frame')
    expect(frame()).toBeTruthy()
    expect(frame()?.classList.contains('has-equipped-frame')).toBe(false)
    await waitFor(() => expect(frame()?.classList.contains('has-equipped-frame')).toBe(true))
    expect(frame()?.className).toContain('is-patron-frame-aurora')
    expect(frame()?.classList.contains('has-displayed-medal')).toBe(true)
    expect(frame()?.querySelector('.club-crest')).toBeTruthy()
    // The club has a name of its own: it is the heading, and the frame names the row of the frames.
    await waitFor(() => expect(screen.getByRole('region', { name: 'Seu clube' }).querySelector('h2')?.textContent).toBe('Craque Futebol Clube'))
    expect(container.querySelector('.perfil-head .member-badge.is-patron')).toBeTruthy()
    expect(container.querySelector('.perfil-head .app-pill')).toBeNull()
    expect(within(row(/Molduras e medalhas/)).queryByText('Meu jogador e página pública')).toBeNull()
  })

  it('a club that hides its frame shows the crest alone', async () => {
    harness.profile = ownProfile({ equipped_frame_key: 'member', is_member: true })
    harness.club = { ...harness.profile, club_identity: { hideFrame: true }, earned_titles: [] }
    const { container } = mount({ auth: account({ paid: true }) })
    await waitFor(() => expect(harness.profileCalls).toBe(1))
    await act(async () => {})
    expect(container.querySelector('.perfil-head .has-equipped-frame')).toBeNull()
    expect(container.querySelector('.perfil-head .club-crest')).toBeTruthy()
  })

  it('a member reads "★ membro", and the série never goes through the renaming of the store apps', async () => {
    harness.native = true
    harness.series = seriesTable('B')
    const { container } = mount({ auth: account({ paid: true }) })
    expect(within(screen.getByRole('region', { name: 'Seu clube' })).getByText('★ membro')).toBeTruthy()
    await waitFor(() => expect(container.querySelector('.perfil-handle')?.textContent).toBe('@craque-10 · Série B'))
  })

  it('an account without a profile keeps the name of the account and no handle', async () => {
    harness.profile = null
    const { container } = mount()
    await waitFor(() => expect(harness.profileCalls).toBe(1))
    await act(async () => {})
    expect(container.querySelector('.perfil-name')?.textContent).toBe('Craque 10')
    expect(container.querySelector('.perfil-handle')?.textContent).toBe('\u00a0')
  })

  it('coming back to the tab shows the last answer at once, and a failed read keeps it', async () => {
    harness.series = seriesTable('C')
    const first = mount()
    await waitFor(() => expect(first.container.querySelector('.perfil-handle')?.textContent).toBe('@craque-10 · Série C'))
    first.unmount()
    harness.profileFails = true
    const second = mount()
    expect(second.container.querySelector('.perfil-handle')?.textContent).toBe('@craque-10 · Série C')
    await waitFor(() => expect(harness.profileCalls).toBe(2))
    await act(async () => {})
    expect(second.container.querySelector('.perfil-handle')?.textContent).toBe('@craque-10 · Série C')
  })

  it('a série that fails to load keeps the one the tab shows, and a série that is gone leaves', async () => {
    harness.series = seriesTable('C')
    const first = mount()
    await waitFor(() => expect(first.container.querySelector('.perfil-handle')?.textContent).toBe('@craque-10 · Série C'))
    first.unmount()
    // The read of the série fails (the mock answers `ok: false` without a table).
    harness.series = null
    const second = mount()
    await waitFor(() => expect(harness.profileCalls).toBe(2))
    await act(async () => {})
    expect(second.container.querySelector('.perfil-handle')?.textContent).toBe('@craque-10 · Série C')
    second.unmount()
    // The read answers, and the account is in no série.
    harness.series = { ...seriesTable('C'), caller: null }
    const third = mount()
    await waitFor(() => expect(third.container.querySelector('.perfil-handle')?.textContent).toBe('@craque-10'))
  })

  it('an account whose profile is gone loses the kept one, with the club read from it', async () => {
    harness.club = { ...ownProfile(), club_identity: { clubName: 'Craque Futebol Clube', initials: 'CFC' }, earned_titles: [] }
    const first = mount()
    await waitFor(() => expect(first.container.querySelector('.perfil-name')?.textContent).toBe('Craque Futebol Clube'))
    expect(first.container.querySelector('.perfil-handle')?.textContent).toBe('@craque-10')
    first.unmount()
    // The read answers, with no profile.
    harness.profile = null
    const second = mount()
    expect(second.container.querySelector('.perfil-handle')?.textContent).toBe('@craque-10')
    await waitFor(() => expect(second.container.querySelector('.perfil-handle')?.textContent).toBe('\u00a0'))
    expect(second.container.querySelector('.perfil-name')?.textContent).toBe('Craque 10')
  })

  it('another account never sees the answer kept for the one before', async () => {
    const first = mount()
    await waitFor(() => expect(first.container.querySelector('.perfil-handle')?.textContent).toBe('@craque-10'))
    first.unmount()
    harness.profile = ownProfile({ slug: 'rival-9', display_name: 'Rival 9' })
    const second = mount({ auth: account({ userId: 'another-account', displayName: 'Rival 9' }) })
    expect(second.container.querySelector('.perfil-handle')?.textContent).toBe('\u00a0')
    await waitFor(() => expect(second.container.querySelector('.perfil-handle')?.textContent).toBe('@rival-9'))
  })
})

describe('the three numbers', () => {
  const record = (over: Partial<RecordEntry>): RecordEntry => ({ teamName: 'X', league: 'brasileirao', mode: 'roundRobin', outcome: 'CAMPEÃO', w: 30, d: 5, l: 3, ...over } as RecordEntry)

  it('count titles and rooms as the trophy room does, and the Daily streak that is still alive', () => {
    localStorage.setItem('38-0:carreira', JSON.stringify(career({
      campaigns: 9, titles: 4,
      byComp: { 'single|brasileirao|roundRobin': { played: 5, titles: 3 }, 'multiplayer|selecoes|worldcup': { played: 4, titles: 1 } },
    })))
    const today = challengeDayIndex(Date.now())
    writeDailyStreak({ current: 6, best: 9, last: today - 1 })
    const totals = trophyTotals(effectiveCareer(loadCareer()), loadRecords())
    expect(totals).toMatchObject({ titles: 4, campaigns: 9 })
    expect(totals.kindTotals.multiplayer.campaigns).toBe(4)

    const { container } = mount()
    expect([...container.querySelectorAll('.perfil-stats dd')].map((el) => el.textContent)).toEqual(['4', '4', '6'])
    expect(within(row(/Troféus/)).getByText('4 títulos · 9 campanhas')).toBeTruthy()
    cleanup()

    // The header of Troféus prints the same two totals.
    render(<Trophies onBack={() => {}} />)
    expect(document.body.textContent).toContain('4 títulos')
  })

  it('a streak that lapsed reads 0, and one title and one campaign are singular', () => {
    localStorage.setItem('38-0:carreira', JSON.stringify(career({ campaigns: 1, titles: 1, byComp: { 'single|brasileirao|roundRobin': { played: 1, titles: 1 } } })))
    writeDailyStreak({ current: 6, best: 9, last: challengeDayIndex(Date.now()) - 2 })
    const { container } = mount()
    expect([...container.querySelectorAll('.perfil-stats dd')].map((el) => el.textContent)).toEqual(['1', '0', '0'])
    expect(within(row(/Troféus/)).getByText('1 título · 1 campanha')).toBeTruthy()
  })

  it('a kind the career has no row for is counted from the record cards, and a key without a mode is skipped', () => {
    const totals = trophyTotals(
      career({ campaigns: 2, titles: 1, byComp: { 'single|brasileirao|roundRobin': { played: 2, titles: 1 }, broken: { played: 7, titles: 7 } } }),
      [record({ kind: 'multiplayer' } as Partial<RecordEntry>), record({ kind: 'multiplayer', outcome: 'ELIMINADO' } as Partial<RecordEntry>)],
    )
    expect(totals.kindTotals).toEqual({ single: { campaigns: 2, titles: 1 }, multiplayer: { campaigns: 2, titles: 1 } })
    expect(totals).toMatchObject({ campaigns: 4, titles: 2 })
    // The keys are read by the reader of the trophy room (`careerCompetition`, careerStats.ts).
    expect(trophyTotals(career({ byComp: { 'brasileirao|season': { played: 3, titles: 1 } } }), []).kindTotals.single).toEqual({ campaigns: 3, titles: 1 })
    expect(trophyTotals(career({ byComp: { 'multiplayer|english|facup': { played: 2, titles: 2 } } }), []).kindTotals.multiplayer).toEqual({ campaigns: 2, titles: 2 })
  })
})

describe('Membro', () => {
  it('a free account gets the one member call of the screen, with the perks and the upsell of the menu', async () => {
    const { on } = mount()
    const offer = await screen.findByRole('button', { name: /Seja membro 38-0/ })
    expect(within(offer).getByText('2 desafios/dia · sala privada · zero anúncios')).toBeTruthy()
    fireEvent.click(offer)
    expect(on.onUpsell).toHaveBeenCalledTimes(1)
    expect(on.onUpsell.mock.calls[0][0]).toBe('menu')
    expect(harness.events).toContainEqual(['membership_cta_clicked', { surface: 'menu' }])
    expect(on.onSubscription).not.toHaveBeenCalled()
  })

  it.each(['apple', 'google'] as const)('a store app (%s) keeps the member call, with no website price on it', async (store) => {
    harness.native = true
    harness.store = store
    const { on } = mount()
    const offer = await screen.findByRole('button', { name: /Seja membro 38-0/ })
    expect(offer.querySelector('.perfil-price')).toBeNull()
    expect(offer.textContent).not.toMatch(/R\$|US\$/)
    fireEvent.click(offer)
    expect(on.onUpsell.mock.calls).toEqual([['menu', undefined]])
  })

  it('a native bundle without a recognized store makes no member call: no row, no price, no group left empty', async () => {
    harness.native = true
    harness.store = null
    const { on, container } = mount()
    await waitFor(() => expect(harness.profileCalls).toBe(1))
    await act(async () => {})
    expect(screen.queryByRole('button', { name: /Seja membro|Membro 38-0|Assinar/ })).toBeNull()
    expect(container.querySelector('.perfil-offer, .perfil-price')).toBeNull()
    expect(screen.queryByRole('group', { name: 'Membro' })).toBeNull()
    expect(container.textContent).not.toMatch(/R\$|US\$|preço da loja|Seja membro|zero anúncios|dias grátis|PIX|cartão/)
    // "Conta grátis" is the tier of the account, not an offer.
    expect(screen.getByText('Conta grátis')).toBeTruthy()
    // The rest of the profile is there: the account and the pages of the player.
    expect(row('Abrir conta')).toBeTruthy()
    expect(row(/Troféus/)).toBeTruthy()
    expect(on.onUpsell).not.toHaveBeenCalled()
    expect(harness.events.filter(([name]) => name === 'membership_cta_clicked')).toEqual([])
  })

  it('a member goes to the subscription, a Patrono is named, and neither is offered a plan', () => {
    const member = mount({ auth: account({ paid: true }) })
    fireEvent.click(row(/Membro 38-0/))
    expect(member.on.onSubscription).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('button', { name: /Seja membro/ })).toBeNull()
    cleanup()
    mount({ auth: account({ paid: true, patron: true }) })
    expect(row(/Patrono 38-0/)).toBeTruthy()
  })

  it('no member row before the tier of the account is known', () => {
    mount({ auth: account({ paidResolved: false }) })
    expect(screen.queryByRole('group', { name: 'Membro' })).toBeNull()
    expect(document.querySelector('.perfil-head .app-pill')).toBeNull()
  })
})

describe('App', () => {
  it('Tema is Dia or Noite: a tap on the other one switches, a tap on the one in use does nothing', () => {
    const { on } = mount({ theme: 'light' })
    const theme = screen.getByRole('group', { name: 'Tema' })
    expect(within(theme).getAllByRole('button').map((b) => [b.textContent, b.getAttribute('aria-pressed')])).toEqual([['Dia', 'true'], ['Noite', 'false']])
    fireEvent.click(within(theme).getByRole('button', { name: 'Dia' }))
    expect(on.onToggleTheme).not.toHaveBeenCalled()
    fireEvent.click(within(theme).getByRole('button', { name: 'Noite' }))
    expect(on.onToggleTheme).toHaveBeenCalledTimes(1)
    cleanup()
    const night = mount({ theme: 'dark' })
    fireEvent.click(within(screen.getByRole('group', { name: 'Tema' })).getByRole('button', { name: 'Dia' }))
    expect(night.on.onToggleTheme).toHaveBeenCalledTimes(1)
  })

  it('Idioma picks one of the three languages', () => {
    const { on } = mount({ lang: 'pt' })
    const langs = screen.getByRole('group', { name: 'Idioma' })
    expect(within(langs).getAllByRole('button').map((b) => [b.textContent, b.getAttribute('aria-pressed'), b.getAttribute('lang')]))
      .toEqual([['PT', 'true', 'pt-BR'], ['EN', 'false', 'en'], ['ES', 'false', 'es']])
    fireEvent.click(within(langs).getByRole('button', { name: 'ES' }))
    expect(on.onLang).toHaveBeenCalledWith('es')
  })

  it('Vibração is a switch of the store app only: off stops every haptic, on gives one back at once', async () => {
    mount()
    expect(screen.queryByRole('switch', { name: 'Vibração' })).toBeNull()
    cleanup()

    harness.native = true
    mount()
    const vibration = screen.getByRole('switch', { name: 'Vibração' })
    expect(vibration.getAttribute('aria-checked')).toBe('true')
    await nativeImpact(ImpactStyle.Medium)
    expect(harness.impacts).toEqual(['MEDIUM'])

    fireEvent.click(vibration)
    expect(vibration.getAttribute('aria-checked')).toBe('false')
    expect(hapticsEnabled()).toBe(false)
    await nativeImpact(ImpactStyle.Heavy)
    await nativeNotify()
    expect(harness.impacts).toEqual(['MEDIUM'])
    expect(harness.notifications).toEqual([])

    fireEvent.click(vibration)
    expect(vibration.getAttribute('aria-checked')).toBe('true')
    expect(hapticsEnabled()).toBe(true)
    await waitFor(() => expect(harness.impacts).toEqual(['MEDIUM', 'LIGHT']))
    // The choice outlives the tab.
    setHapticsEnabled(false)
    cleanup()
    mount()
    expect(screen.getByRole('switch', { name: 'Vibração' }).getAttribute('aria-checked')).toBe('false')
  })
})

describe('Ajuda', () => {
  it('in the store app a page opens in a sheet over the tab, and the e-mail stays a link', async () => {
    harness.native = true
    mount()
    expect(screen.queryByRole('link', { name: 'Termos' })).toBeNull()
    fireEvent.click(row('Termos'))
    const sheet = await screen.findByRole('dialog', { name: 'Termos' })
    const frame = sheet.querySelector('iframe')
    expect(frame?.getAttribute('src')).toBe('/termos.html')
    expect(frame?.getAttribute('title')).toBe('Termos')
    expect(harness.sheets).toEqual([['help_page', 'profile_hub']])
    fireEvent.click(within(sheet).getByRole('button', { name: 'Fechar' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Termos' })).toBeNull())

    expect(screen.getByRole('link', { name: 'Contato' }).getAttribute('href')).toBe('mailto:pedro@38zero.com.br')
    // No social link in the store apps.
    expect(screen.queryByRole('link', { name: 'Discord' })).toBeNull()
  })

  it('a link of the page in the sheet never loads the app or another site inside the frame', async () => {
    harness.native = true
    const opened = vi.spyOn(window, 'open').mockImplementation(() => null)
    mount()
    fireEvent.click(row('Termos'))
    const sheet = await screen.findByRole('dialog', { name: 'Termos' })
    const frame = sheet.querySelector('iframe') as HTMLIFrameElement
    const doc = frame.contentDocument as Document
    // jsdom does not load the page: the frame has an empty document, and the links are put in it.
    const holder = doc.body ?? doc.documentElement ?? doc.appendChild(doc.createElement('html'))
    holder.innerHTML = '<a id="other" href="/privacidade.html">Privacidade</a><a id="site" href="https://policies.google.com/privacy">Google</a><a id="home" href="/"><span>← Voltar ao jogo</span></a>'
    fireEvent.load(frame)
    const tap = (id: string) => {
      const click = new MouseEvent('click', { bubbles: true, cancelable: true })
      doc.querySelector(`#${id}${id === 'home' ? ' span' : ''}`)?.dispatchEvent(click)
      return click.defaultPrevented
    }
    // Another static page is read in the frame.
    expect(tap('other')).toBe(false)
    expect(screen.queryByRole('dialog', { name: 'Termos' })).toBeTruthy()
    // Another site opens outside the app, in the system browser.
    expect(tap('site')).toBe(true)
    await waitFor(() => expect(harness.browserOpened).toEqual(['https://policies.google.com/privacy']))
    expect(screen.queryByRole('dialog', { name: 'Termos' })).toBeTruthy()
    // "Voltar ao jogo" is the app itself: the sheet closes.
    expect(tap('home')).toBe(true)
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Termos' })).toBeNull())
    expect(opened).not.toHaveBeenCalled()
  })

  it('says what each link of a help page does', () => {
    const page = 'https://localhost/termos.html'
    expect(helpFrameLink('#contato', page)).toBe('stay')
    expect(helpFrameLink('/termos.html#contato', page)).toBe('stay')
    expect(helpFrameLink('/privacidade.html', page)).toBe('stay')
    expect(helpFrameLink('/apagar-conta.html', page)).toBe('stay')
    expect(helpFrameLink('/', page)).toBe('app')
    expect(helpFrameLink('/faq', page)).toBe('app')
    expect(helpFrameLink('/how-to-play', page)).toBe('app')
    expect(helpFrameLink('https://38zero.com.br/termos', page)).toBe('outside')
    expect(helpFrameLink('https://policies.google.com/privacy', page)).toBe('outside')
    expect(helpFrameLink('mailto:pedro@38zero.com.br', page)).toBe('contact')
    expect(helpFrameLink('tel:+5511999999999', page)).toBe('contact')
    expect(helpFrameLink('http://[', page)).toBe('blocked')
    expect(helpFrameLink('/', 'about:blank')).toBe('blocked')
  })

  // The iOS app is served from capacitor://localhost, whose `origin` is "null".
  it('says the same in the iOS app, where the page is at capacitor://localhost', () => {
    const page = 'capacitor://localhost/termos.html'
    expect(new URL(page).origin).toBe('null')
    expect(helpFrameLink('#contato', page)).toBe('stay')
    expect(helpFrameLink('/termos.html#contato', page)).toBe('stay')
    expect(helpFrameLink('/privacidade.html', page)).toBe('stay')
    expect(helpFrameLink('capacitor://localhost/apagar-conta.html', page)).toBe('stay')
    expect(helpFrameLink('/', page)).toBe('app')
    expect(helpFrameLink('/faq', page)).toBe('app')
    expect(helpFrameLink('https://38zero.com.br/termos', page)).toBe('outside')
    expect(helpFrameLink('https://policies.google.com/privacy', page)).toBe('outside')
    // The same host under another scheme is not the app.
    expect(helpFrameLink('https://localhost/termos.html', page)).toBe('outside')
    expect(helpFrameLink('mailto:pedro@38zero.com.br', page)).toBe('contact')
    expect(helpFrameLink('tel:+5511999999999', page)).toBe('contact')
  })

  it('an address that is not a page, a site, an e-mail or a phone does nothing', () => {
    for (const page of ['https://localhost/termos.html', 'capacitor://localhost/termos.html', 'http://localhost:5173/termos.html']) {
      expect(helpFrameLink('javascript:alert(1)', page)).toBe('blocked')
      expect(helpFrameLink('JavaScript:alert(1)', page)).toBe('blocked')
      expect(helpFrameLink('data:text/html,<p>x</p>', page)).toBe('blocked')
      expect(helpFrameLink('blob:https://localhost/1', page)).toBe('blocked')
      expect(helpFrameLink('file:///etc/hosts', page)).toBe('blocked')
      expect(helpFrameLink('capacitor://other/termos.html', page)).toBe('blocked')
      expect(helpFrameLink('itms-apps://apps.apple.com/app/id1', page)).toBe('blocked')
    }
    // A page that is not one of the app has no page of its own to stay in.
    expect(helpFrameLink('/privacidade.html', 'file:///termos.html')).toBe('blocked')
    expect(helpFrameLink('https://38zero.com.br/', 'file:///termos.html')).toBe('outside')
  })

  it('reads the address of the page from the frame, and from its src while the frame is empty', () => {
    expect(helpFramePageUrl('capacitor://localhost/privacidade.html', '/termos.html', 'capacitor://localhost/multi/profile'))
      .toBe('capacitor://localhost/privacidade.html')
    expect(helpFramePageUrl('https://localhost/privacidade.html', '/termos.html', 'https://localhost/multi/profile'))
      .toBe('https://localhost/privacidade.html')
    expect(helpFramePageUrl('about:blank', '/termos.html', 'capacitor://localhost/multi/profile')).toBe('capacitor://localhost/termos.html')
    expect(helpFramePageUrl(undefined, '/termos.html', 'https://localhost/multi/profile')).toBe('https://localhost/termos.html')
    expect(helpFramePageUrl('', '/terms.html', 'http://localhost:5173/')).toBe('http://localhost:5173/terms.html')
  })

  it('in the iOS app no link of the page takes the window of the app, but an e-mail', async () => {
    harness.native = true
    const opened = vi.spyOn(window, 'open').mockImplementation(() => null)
    mount()
    fireEvent.click(row('Termos'))
    const sheet = await screen.findByRole('dialog', { name: 'Termos' })
    const frame = sheet.querySelector('iframe') as HTMLIFrameElement
    const doc = frame.contentDocument as Document
    const holder = doc.body ?? doc.documentElement ?? doc.appendChild(doc.createElement('html'))
    holder.innerHTML = [
      '<a id="other" href="/privacidade.html">Privacidade</a>',
      '<a id="place" href="#contato">Contato</a>',
      '<a id="site" href="https://policies.google.com/privacy">Google</a>',
      '<a id="mail" href="mailto:pedro@38zero.com.br">pedro@38zero.com.br</a>',
      '<a id="script" href="javascript:void 0">x</a>',
      '<a id="home" href="/"><span>← Voltar ao jogo</span></a>',
    ].join('')
    // The window of the app: what is written to its address is where the whole app would go.
    const appHref = 'capacitor://localhost/multi/profile'
    const taken: string[] = []
    vi.stubGlobal('location', {
      protocol: 'capacitor:', host: 'localhost', hostname: 'localhost', origin: 'null', pathname: '/multi/profile', search: '', hash: '',
      get href() { return appHref },
      set href(url: string) { taken.push(url) },
    })
    // jsdom puts the frame at http://localhost:3000: the page says the address it has on iOS.
    Object.defineProperty(frame, 'contentDocument', {
      configurable: true,
      get: () => ({ location: { href: 'capacitor://localhost/termos.html' }, addEventListener: doc.addEventListener.bind(doc) }),
    })
    try {
      fireEvent.load(frame)
      const tap = (id: string) => {
        const click = new MouseEvent('click', { bubbles: true, cancelable: true })
        doc.querySelector(`#${id}${id === 'home' ? ' span' : ''}`)?.dispatchEvent(click)
        return click.defaultPrevented
      }
      // Every link is tapped, "Voltar ao jogo" last (it closes the sheet).
      const prevented = Object.fromEntries(['other', 'place', 'site', 'script', 'mail', 'home'].map((id) => [id, tap(id)]))
      expect({ prevented, taken }).toEqual({
        prevented: {
          // Another page and a place of this one are read in the frame.
          other: false,
          place: false,
          // Another site goes to the browser of the system.
          site: true,
          // A script address runs nowhere: not in the frame, not in the app.
          script: true,
          mail: true,
          home: true,
        },
        // The e-mail is the one thing handed to the window of the app, for the system to open. The
        // app is never loaded again, and never replaced by a page.
        taken: ['mailto:pedro@38zero.com.br'],
      })
      await waitFor(() => expect(harness.browserOpened).toEqual(['https://policies.google.com/privacy']))
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Termos' })).toBeNull())
      expect(taken).toEqual(['mailto:pedro@38zero.com.br'])
      expect(opened).not.toHaveBeenCalled()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('a script of the page that stops a tap on its way up does not keep it from the sheet', async () => {
    harness.native = true
    mount()
    fireEvent.click(row('Termos'))
    const sheet = await screen.findByRole('dialog', { name: 'Termos' })
    const frame = sheet.querySelector('iframe') as HTMLIFrameElement
    const doc = frame.contentDocument as Document
    const holder = doc.body ?? doc.documentElement ?? doc.appendChild(doc.createElement('html'))
    holder.innerHTML = '<a id="home" href="/">← Voltar ao jogo</a>'
    const home = doc.querySelector('#home') as HTMLAnchorElement
    home.addEventListener('click', (click) => click.stopPropagation())
    fireEvent.load(frame)
    const click = new MouseEvent('click', { bubbles: true, cancelable: true })
    home.dispatchEvent(click)
    // Left alone, the frame would load the whole app inside the sheet.
    expect(click.defaultPrevented).toBe(true)
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Termos' })).toBeNull())
  })

  it('only a help page is read in the frame: any other address of the app closes the sheet', () => {
    for (const page of ['https://localhost/termos.html', 'capacitor://localhost/termos.html']) {
      for (const path of HELP_PAGES) expect(helpFrameLink(path, page), `${page} -> ${path}`).toBe('stay')
      // The app itself, by its file name, would load whole inside the frame.
      expect(helpFrameLink('/index.html', page)).toBe('app')
      expect(helpFrameLink('/index.html?play=1', page)).toBe('app')
      expect(helpFrameLink('/multiplayer.html', page)).toBe('app')
      expect(helpFrameLink('/assets/termos.html', page)).toBe('app')
    }
    // The list is what the store apps pack beside the app (scripts/native-prune.mjs).
    const prune = readFileSync(resolve(__dirname, '../scripts/native-prune.mjs'), 'utf8')
    const packed = /const nativeLegalHtmlFiles = \[([^\]]*)\]/.exec(prune)?.[1].match(/'[^']+'/g)?.map((name) => `/${name.slice(1, -1)}`)
    expect([...HELP_PAGES].sort()).toEqual([...(packed ?? [])].sort())
  })

  it('in a packed help page, "Voltar ao jogo" and the logo are the only links that close the sheet', () => {
    for (const path of HELP_PAGES) {
      // What the store apps pack of the page: without the block of links to the guides of the site.
      const html = withoutSiteNav(readFileSync(resolve(__dirname, `../public${path}`), 'utf8'))
      const hrefs = [...html.matchAll(/<a\b[^>]*\bhref="([^"]*)"/g)].map((match) => match[1])
      expect(hrefs.length, path).toBeGreaterThan(0)
      for (const href of hrefs) {
        const action = helpFrameLink(href, `capacitor://localhost${path}`)
        expect(action, `${path} -> ${href}`).not.toBe('blocked')
        if (action === 'app') expect(href, path).toBe('/')
        if (action === 'stay' && !href.startsWith('#')) expect(HELP_PAGES, `${path} -> ${href}`).toContain(href)
      }
    }
  })

  it('the pages of the store app follow the language', () => {
    harness.native = true
    setLang('en')
    mount({ lang: 'en' })
    fireEvent.click(row('Privacy'))
    expect(document.querySelector('.perfil-help-frame')?.getAttribute('src')).toBe('/privacy-policy.html')
  })

  it('on the site the pages are links, with the guides and the social links', () => {
    setLang('en')
    mount({ lang: 'en' })
    expect(screen.getByRole('link', { name: 'Terms' }).getAttribute('href')).toBe('/terms')
    expect(screen.getByRole('link', { name: 'How to play' }).getAttribute('href')).toBe('/how-to-play')
    const discord = screen.getByRole('link', { name: 'Discord' })
    expect(discord.getAttribute('target')).toBe('_blank')
    expect(document.querySelector('.perfil-help-frame')).toBeNull()
  })
})

describe('signing out and deleting the account', () => {
  // The question of src/accountDeletion.ts, the same one the account drawer asks: its three texts
  // are pinned in tests/account-confirm-sheet.test.tsx.
  const DELETE_QUESTION = 'Apagar sua conta e sala de troféus do 38-0?'

  it('Sair da conta asks first: no leaves the account alone, yes signs out', async () => {
    const { auth } = mount()
    fireEvent.click(row('Sair da conta'))
    const question = await screen.findByRole('dialog', { name: 'Sair da conta?' })
    fireEvent.click(within(question).getByRole('button', { name: 'Cancelar' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(auth.signOut).not.toHaveBeenCalled()

    fireEvent.click(row('Sair da conta'))
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Sair da conta?' })).getByRole('button', { name: 'Sair' }))
    await waitFor(() => expect(auth.signOut).toHaveBeenCalledTimes(1))
    expect(harness.events).toContainEqual(['account_signed_out', { surface: 'profile_hub' }])
    expect(auth.deleteAccount).not.toHaveBeenCalled()
  })

  it('Apagar conta says what it does not cancel, in red, and deletes only after a yes', async () => {
    const { auth } = mount()
    fireEvent.click(row('Apagar conta'))
    const question = await screen.findByRole('dialog', { name: DELETE_QUESTION })
    expect(question.textContent).toContain('Essa ação não cancela assinaturas ativas nos provedores de pagamento.')
    expect(within(question).getByRole('button', { name: 'Apagar conta' }).className).toContain('red')
    fireEvent.click(within(question).getByRole('button', { name: 'Cancelar' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(auth.deleteAccount).not.toHaveBeenCalled()

    fireEvent.click(row('Apagar conta'))
    fireEvent.click(within(await screen.findByRole('dialog', { name: DELETE_QUESTION })).getByRole('button', { name: 'Apagar conta' }))
    await waitFor(() => expect(auth.deleteAccount).toHaveBeenCalledExactlyOnceWith(USER, expect.any(Function)))
    await waitFor(() => expect(harness.events).toContainEqual(['account_deleted', { surface: 'profile_hub' }]))
    expect(auth.signOut).not.toHaveBeenCalled()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('a deletion refused while the server is down says so in a sentence, without the fetch text (#842)', async () => {
    const auth = account({ deleteAccount: vi.fn(async () => ({ ok: false, error: 'Failed to fetch: backend unavailable' })) })
    mount({ auth })
    fireEvent.click(row('Apagar conta'))
    fireEvent.click(within(await screen.findByRole('dialog', { name: DELETE_QUESTION })).getByRole('button', { name: 'Apagar conta' }))
    expect((await screen.findByRole('alert')).textContent)
      .toBe('Não consegui apagar a conta agora. O servidor está indisponível no momento. Tente de novo daqui a pouco.')
  })

  // Every language of these sentences is pinned in tests/account-confirm-sheet.test.tsx.
  it('a deletion refused as session-unavailable is told in a line, without the code', async () => {
    mount({ auth: account({ deleteAccount: vi.fn(async () => ({ ok: false, error: 'session-unavailable' })) }) })
    fireEvent.click(row('Apagar conta'))
    fireEvent.click(within(await screen.findByRole('dialog', { name: DELETE_QUESTION })).getByRole('button', { name: 'Apagar conta' }))
    expect((await screen.findByRole('alert')).textContent)
      .toBe('Não consegui apagar a conta agora. O servidor está indisponível no momento. Tente de novo daqui a pouco.')
    expect(document.body.textContent).not.toContain('session-unavailable')
  })

  // The account left this device: the notice of the App outlives this tab, which the App mounts
  // again for the next owner of the storage (tests/account-delete-app.test.tsx).
  it.each([
    ['account-changed', 'Você entrou em outra conta. Nada foi apagado.'],
    ['session-ended', 'Sua sessão terminou. Nada foi apagado. Entre de novo para apagar a conta.'],
  ])('a deletion refused as %s is told in a notice, without the code', async (code, text) => {
    mount({ auth: account({ deleteAccount: vi.fn(async () => ({ ok: false, error: code })) }) })
    fireEvent.click(row('Apagar conta'))
    fireEvent.click(within(await screen.findByRole('dialog', { name: DELETE_QUESTION })).getByRole('button', { name: 'Apagar conta' }))
    expect(await screen.findByRole('dialog', { name: text })).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(document.body.textContent).not.toContain(code)
  })

  // The buttons are disabled while the call runs, and a browser drops the focus of a disabled button
  // to the top of the page (QA of #90). The drawer is in tests/account-confirm-sheet.test.tsx.
  async function failedDeletion(error: string, whileRunning: () => void = () => {}, options: MountOptions = {}) {
    let finish: (value: { ok: boolean; error?: string }) => void = () => {}
    const answer = new Promise<{ ok: boolean; error?: string }>((resolve) => { finish = resolve })
    mount({ ...options, auth: account({ deleteAccount: vi.fn(() => answer) }) })
    const button = row('Apagar conta') as HTMLButtonElement
    fireEvent.click(button)
    fireEvent.click(within(await screen.findByRole('dialog', { name: DELETE_QUESTION })).getByRole('button', { name: 'Apagar conta' }))
    await waitFor(() => expect(button.disabled).toBe(true))
    loseFocus()
    whileRunning()
    await act(async () => { finish({ ok: false, error }) })
    expect(button.disabled).toBe(false)
    return button
  }

  it('a deletion that failed gives the lost focus back to the button', async () => {
    const button = await failedDeletion('rate-limited')
    expect(screen.getByRole('alert')).toBeTruthy()
    expect(document.activeElement).toBe(button)
  })

  // The line opens under the last button of the page: at 1366x860 in English, or over the tab bar of
  // a phone, it was drawn out of view. jsdom has no layout, so these pin the call; the place was
  // measured in a browser.
  describe('the line of a deletion that failed is brought into view', () => {
    const shown = vi.fn<(this: Element, options?: ScrollIntoViewOptions | boolean) => void>()
    beforeEach(() => {
      shown.mockClear()
      Object.defineProperty(window.HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: shown })
    })
    afterEach(() => { Reflect.deleteProperty(window.HTMLElement.prototype, 'scrollIntoView') })

    it.each([['phone', false], ['desktop', true]])('%s: once, by the least scroll, with the focus on the button', async (_, rail) => {
      const button = await failedDeletion('session-unavailable', () => expect(shown).not.toHaveBeenCalled(), { rail })
      expect(shown.mock.contexts).toEqual([screen.getByRole('alert')])
      expect(shown).toHaveBeenCalledWith({ block: 'nearest' })
      expect(document.activeElement).toBe(button)
    })

    it('a second tap that ends in the same line shows it again', async () => {
      harness.native = true
      harness.online = false
      mount()
      fireEvent.click(row('Apagar conta'))
      expect(shown).toHaveBeenCalledTimes(1)
      fireEvent.click(row('Apagar conta'))
      expect(shown).toHaveBeenCalledTimes(2)
      expect(shown.mock.contexts.at(-1)).toBe(screen.getByRole('alert'))
    })

    it('a later render of the page with the line still there moves nothing', () => {
      harness.native = true
      harness.online = false
      const { rerender, on, auth } = mount()
      fireEvent.click(row('Apagar conta'))
      expect(shown).toHaveBeenCalledTimes(1)
      const line = screen.getByRole('alert')
      rerender(
        <AuthCtx.Provider value={auth}>
          <AppShellProvider value rail={false}>
            <ProfileHub lang="pt" theme="dark" {...on} />
            <ConfirmSheetHost />
          </AppShellProvider>
        </AuthCtx.Provider>,
      )
      expect(screen.getByRole('alert')).toBe(line)
      expect(shown).toHaveBeenCalledTimes(1)
    })

    it('a refusal told in a notice moves nothing', async () => {
      await failedDeletion('session-ended')
      await screen.findByRole('dialog', { name: 'Sua sessão terminou. Nada foi apagado. Entre de novo para apagar a conta.' })
      expect(shown).not.toHaveBeenCalled()
    })

    it('it stops above the tab bar of the phone and above the anchor ad of the desktop', () => {
      const css = (file: string) => readFileSync(resolve(__dirname, `../src/components/appShell/${file}`), 'utf8')
      expect(css('ProfileHubPhone.css')).toContain('.app.has-app-tabbar .perfil-leave-error { scroll-margin-bottom: calc(var(--shell-bottom) + 8px); }')
      expect(css('ProfileHubDesk.css')).toMatch(/\.app\.app-shell-rail \.perfil-desk \.perfil-leave-error \{\s*scroll-margin-bottom: calc\(var\(--shell-anchor-clear, 0px\) \+ 8px\);/)
      expect(css('AppShell.css')).toMatch(/\.app-rail\.has-anchor-zone ~ \.app \{[^}]*--shell-anchor-clear: var\(--shell-anchor-zone\);/)
    })
  })

  it('a deletion that failed leaves the focus on the control the player moved to', async () => {
    await failedDeletion('rate-limited', () => row('Abrir conta').focus())
    expect(document.activeElement).toBe(row('Abrir conta'))
  })

  // The account drawer opened over the hub meanwhile loses its own focus while it saves the profile.
  it('a deletion that failed does not focus the button behind an open sheet', async () => {
    await failedDeletion('rate-limited', () => {
      render(<OverlaySheet open onClose={() => {}} desktop="drawer" labelledBy="top-title"><h2 id="top-title">Minha conta aberta</h2></OverlaySheet>)
      expect(screen.getByRole('dialog', { name: 'Minha conta aberta' })).toBeTruthy()
      loseFocus()
    })
    expect(document.activeElement).toBe(document.body)
  })

  it('a refusal told in a notice leaves the focus on the notice', async () => {
    await failedDeletion('session-ended')
    const notice = await screen.findByRole('dialog', { name: 'Sua sessão terminou. Nada foi apagado. Entre de novo para apagar a conta.' })
    expect(notice.contains(document.activeElement)).toBe(true)
  })

  it('a deletion the server refuses says so and leaves the buttons ready again', async () => {
    const auth = account({ deleteAccount: vi.fn(async () => ({ ok: false, error: 'rate-limited' })) })
    mount({ auth })
    fireEvent.click(row('Apagar conta'))
    fireEvent.click(within(await screen.findByRole('dialog', { name: DELETE_QUESTION })).getByRole('button', { name: 'Apagar conta' }))
    expect((await screen.findByRole('alert')).textContent).toBe('Não consegui apagar a conta agora. (rate-limited)')
    expect(harness.events.some(([name]) => name === 'account_deleted')).toBe(false)
    expect((row('Apagar conta') as HTMLButtonElement).disabled).toBe(false)
    expect((row('Sair da conta') as HTMLButtonElement).disabled).toBe(false)
  })

  it('the store app without a connection does not ask: it asks for one first', async () => {
    harness.native = true
    harness.online = false
    const { auth } = mount()
    fireEvent.click(row('Apagar conta'))
    expect((await screen.findByRole('alert')).textContent).toBe('Sem internet. Conecte-se para apagar a conta pelo app.')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(harness.sheets).toEqual([])
    expect(auth.deleteAccount).not.toHaveBeenCalled()
  })

  it('a connection lost while the question is open is checked again after the yes', async () => {
    harness.native = true
    const { auth } = mount()
    fireEvent.click(row('Apagar conta'))
    const question = await screen.findByRole('dialog', { name: DELETE_QUESTION })
    harness.online = false
    fireEvent.click(within(question).getByRole('button', { name: 'Apagar conta' }))
    expect((await screen.findByRole('alert')).textContent).toBe('Sem internet. Conecte-se para apagar a conta pelo app.')
    expect(auth.deleteAccount).not.toHaveBeenCalled()
  })

  it('a yes given after the account changed deletes nothing', async () => {
    const first = account()
    const view = mount({ auth: first })
    fireEvent.click(row('Apagar conta'))
    const question = await screen.findByRole('dialog', { name: DELETE_QUESTION })
    const second = account({ userId: 'other-user', email: 'other@example.test' })
    view.rerender(
      <AuthCtx.Provider value={second}>
        <AppShellProvider value>
          <ProfileHub lang="pt" theme="light" {...view.on} />
          <ConfirmSheetHost />
        </AppShellProvider>
      </AuthCtx.Provider>,
    )
    fireEvent.click(within(question).getByRole('button', { name: 'Apagar conta' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await Promise.resolve()
    expect(first.deleteAccount).not.toHaveBeenCalled()
    expect(second.deleteAccount).not.toHaveBeenCalled()
    expect((row('Apagar conta') as HTMLButtonElement).disabled).toBe(false)
  })

  // What the App does on a sign-in or sign-out in another tab: the storage owner settles again
  // and the whole tab unmounts and mounts anew (QA of #90 on 900740d).
  const remount = (view: ReturnType<typeof mount>, next: AuthValue, hub = true) => view.rerender(
    <AuthCtx.Provider value={next}>
      <AppShellProvider value>
        {hub && <ProfileHub key={next.userId ?? 'visitor'} lang="pt" theme="light" {...view.on} />}
        <ConfirmSheetHost />
      </AppShellProvider>
    </AuthCtx.Provider>,
  )

  it.each<[string, () => AuthValue, boolean]>([
    ['the tab is remounted for another account', () => account({ userId: 'other-user', email: 'other@example.test' }), true],
    ['the account signs out and the tab is remounted', visitor, true],
    ['the tab leaves the screen', () => account(), false],
  ])('the question closes when %s, and its yes deletes nothing', async (_, next, hub) => {
    const first = account()
    const view = mount({ auth: first })
    fireEvent.click(row('Apagar conta'))
    const yes = within(await screen.findByRole('dialog', { name: DELETE_QUESTION })).getByRole('button', { name: 'Apagar conta' })
    const second = next()
    remount(view, second, hub)
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    fireEvent.click(yes)
    await act(async () => { await new Promise((done) => setTimeout(done, 0)) })
    expect(first.deleteAccount).not.toHaveBeenCalled()
    expect(second.deleteAccount).not.toHaveBeenCalled()
  })

  it('the remounted tab asks again for its own account', async () => {
    const view = mount()
    fireEvent.click(row('Apagar conta'))
    await screen.findByRole('dialog', { name: DELETE_QUESTION })
    const second = account({ userId: 'other-user', email: 'other@example.test' })
    remount(view, second)
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    fireEvent.click(row('Apagar conta'))
    fireEvent.click(within(await screen.findByRole('dialog', { name: DELETE_QUESTION })).getByRole('button', { name: 'Apagar conta' }))
    await waitFor(() => expect(second.deleteAccount).toHaveBeenCalledExactlyOnceWith('other-user', expect.any(Function)))
  })

  it('a second tap while the question is open asks nothing more', async () => {
    const { auth } = mount()
    const hubButton = row('Apagar conta')
    fireEvent.click(hubButton)
    await screen.findByRole('dialog', { name: DELETE_QUESTION })
    fireEvent.click(hubButton)
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    fireEvent.click(within(screen.getByRole('dialog', { name: DELETE_QUESTION })).getByRole('button', { name: 'Apagar conta' }))
    await waitFor(() => expect(auth.deleteAccount).toHaveBeenCalledTimes(1))
  })

  it('the question names an Apple or Google subscription that is still active', async () => {
    mount({ auth: account({ provider: 'apple', subscriptionActive: true }) })
    fireEvent.click(row('Apagar conta'))
    const question = await screen.findByRole('dialog', { name: DELETE_QUESTION })
    expect(question.textContent).toContain('Sua assinatura Apple/Google ainda está ativa. Use "Gerenciar / cancelar assinatura" para parar futuras cobranças na loja.')
  })
})

describe('a visitor', () => {
  it('gets one sign-in card, the rows that need no account, and no way out of an account', () => {
    const { on, container } = mount({ auth: visitor() })
    expect(screen.queryByRole('region', { name: 'Seu clube' })).toBeNull()
    expect(screen.getByRole('heading', { level: 2, name: 'Entre para salvar seus troféus' })).toBeTruthy()
    const signIn = screen.getByRole('button', { name: 'Entrar ou criar conta' })
    expect(signIn.hasAttribute('data-account-entry')).toBe(true)
    fireEvent.click(signIn)
    expect(on.onAccount).toHaveBeenCalledTimes(1)
    expect(container.querySelectorAll('[data-account-entry]')).toHaveLength(1)
    expect(screen.queryByRole('button', { name: 'Abrir conta' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Sair da conta' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Apagar conta' })).toBeNull()
    expect(row(/Troféus/)).toBeTruthy()
    // No profile is read for a visitor.
    expect(harness.profileCalls).toBe(0)
  })

  it('an account still loading shows neither the club nor the sign-in card', () => {
    const { container } = mount({ auth: account({ ready: false }) })
    expect(container.querySelector('.perfil-head, .perfil-signin')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Sair da conta' })).toBeNull()
    expect(harness.profileCalls).toBe(0)
  })
})

describe('outside the phone shell', () => {
  // App renders the hub in the app shell only; the hub of phase 1 is gone. Beside the rail of a
  // desktop the same tab stands in two columns (tests/desktop-shell-perfil.test.tsx).
  it.each([
    ['with the shell off', { shell: false, rail: false }],
    ['beside the rail of a desktop', { shell: true, rail: true }],
  ])('%s it is the same tab, and nothing of the hub of phase 1', async (_name, where) => {
    const { container } = mount(where)
    expect(container.querySelector('main.app-hub.app-page.perfil-page')).toBeTruthy()
    expect(container.querySelector('.app-hub-account, .app-hub-row, .app-hub-group, .site-menu-langs, .site-menu-theme')).toBeNull()
    expect(screen.queryByRole('button', { name: /Notificações/ })).toBeNull()
    expect(screen.getByRole('button', { name: 'Sair da conta' })).toBeTruthy()
    await waitFor(() => expect(harness.profileCalls).toBe(1))
  })
})

describe('the stylesheet of the tab', () => {
  const css = readFileSync(resolve(__dirname, '../src/components/appShell/ProfileHubPhone.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  const selectors = [...css.matchAll(/(^|[{}])\s*([^{}@]+?)\s*\{/g)].flatMap((match) => match[2].split(',').map((selector: string) => selector.trim())).filter(Boolean)

  it('styles only what the new tab renders', () => {
    expect(selectors.length).toBeGreaterThan(30)
    for (const selector of selectors) expect(selector.includes('.perfil-'), selector).toBe(true)
  })

  it('draws the switch and the two small segments under 44px, and gives each the touch of its row', () => {
    expect(/\.perfil-switch::before\s*\{[^}]*inset: -7px -4px/.test(css)).toBe(true)
    expect(/\.perfil-miniseg button::before\s*\{[^}]*inset: -6px 0/.test(css)).toBe(true)
    expect(/\.perfil-miniseg\s*\{[^}]*grid-auto-columns: minmax\(44px, auto\)/.test(css)).toBe(true)
  })

  it('keeps the head as tall as the tallest frame, so the numbers do not move when the frame lands', () => {
    expect(/\.perfil-head\s*\{[^}]*min-height: 102px/.test(css)).toBe(true)
  })
})
