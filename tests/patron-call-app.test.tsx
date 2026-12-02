// @vitest-environment jsdom
//
// The way from a Patrono lock of the profile customizer to the Patrono section of the plans page,
// on the real App: the three routes that render the profile editor pass the call through, and the
// page opens by the `patron_customizer_lock` surface with its Patrono section open. The call under
// the locked frames of the season goes the same way, by the `patron_season_frames` surface, and so
// does the call of the locked kit section, by `patron_club_kits_lock`.
import './dom-setup'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AuthValue } from '../src/authContext'
import { DEFAULT_CLUB_IDENTITY } from '../src/clubIdentity'
import type { ClubProfile } from '../src/clubProfile'

const harness = vi.hoisted(() => ({ profile: null as unknown, loads: [] as (string | null)[] }))

// The Brazilian website with the PIX rails on: the plans page has a Patrono section.
vi.mock('../src/billing', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/billing')>(),
  isBrazilBillingHost: () => true,
  billingConfigured: () => true,
  pixAvailable: () => true,
  wooviPixAvailable: () => true,
  pixRecurringAvailable: () => true,
  fetchMembershipPromoStatus: async () => [],
}))
vi.mock('../src/multiplayerProfile', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/multiplayerProfile')>(),
  fetchMultiplayerPublicProfile: async (slug: string) => {
    harness.loads.push(slug)
    return { ok: true, profile: harness.profile }
  },
  fetchMyMultiplayerPublicProfile: async () => {
    harness.loads.push(null)
    return { ok: true, profile: harness.profile }
  },
}))
vi.mock('../src/multiplayerMedals', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/multiplayerMedals')>(),
  fetchMyMultiplayerMedals: async () => ({ ok: true, medals: [] }),
}))
vi.mock('../src/clubProfile', () => ({
  fetchClubProfile: async () => harness.profile,
  saveClubProfile: vi.fn(),
}))
// The season in progress and its Patrono frames, as the server answers: none unless a test sets it.
const season = vi.hoisted(() => ({ window: null as { seasonNumber: number; medalKeys: string[] } | null }))
vi.mock('../src/patronSeasonFrames', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/patronSeasonFrames')>(),
  fetchPatronSeasonFrameWindow: async () => season.window,
}))
vi.mock('../src/accountPlayerSnapshot', () => ({
  loadAccountPlayerSnapshot: vi.fn(async () => ({ profile: null, division: null, titles: null, passport: null })),
  forgetAccountPlayerSnapshots: vi.fn(),
}))
// Same stubs as tests/member-call-picker.test.tsx: no ads, squads, Season or room here.
vi.mock('../src/components/PaperInsert', () => ({ PaperInsert: () => null }))
vi.mock('../src/data/squads', () => ({
  loadPool: async () => [],
  loadChampionsPool: async () => [],
  getPool: () => [],
  getChampionsPool: () => [],
}))
vi.mock('../src/screens/Season', () => ({ Season: () => null }))
vi.mock('../src/screens/Multiplayer', () => ({ Multiplayer: () => null }))

const PATRON_FOLD = /^Patrono: banca o jogo/

function ownerProfile(overrides: Partial<ClubProfile> = {}): ClubProfile {
  return {
    slug: 'craque', userKey: 'a'.repeat(64), displayName: 'Craque', bio: '', theme: 'classic', isOwner: true,
    isMember: false, isPatron: false, memberSince: null, equippedFrameKey: null, equippedMedalKey: null,
    medals: [], currentSeason: null, earnedTitles: [], identity: DEFAULT_CLUB_IDENTITY,
    ...overrides,
  } as ClubProfile
}

function account(overrides: Partial<AuthValue> = {}): AuthValue {
  return {
    ready: true,
    paidResolved: true,
    session: null,
    userId: 'user-owner',
    email: 'craque@test.local',
    isRegistered: true,
    paid: false,
    renewsAt: null,
    paidUntil: null,
    patron: false,
    patronUntil: null,
    lifetimeMember: false,
    lifetimePatron: false,
    provider: null,
    subscriptionActive: false,
    subscriptionCanceled: false,
    discordId: null,
    displayName: 'Craque',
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
  } as AuthValue
}

async function renderApp(path: string, auth: AuthValue = account()) {
  history.replaceState(null, '', path)
  // The App reads its first route when its module loads: each test gets a fresh one. A fresh i18n
  // module reads the language from the host again, so the test sets it on that instance.
  vi.resetModules()
  const [{ default: App }, { AuthCtx }, { setLang }] = await Promise.all([
    import('../src/App'),
    import('../src/authContext'),
    import('../src/i18n'),
  ])
  setLang('pt')
  return render(
    <AuthCtx.Provider value={auth}>
      <App />
    </AuthCtx.Provider>,
  )
}

/** A locked Patrono entrance of the editor, once the editor is on screen. */
async function lockedEntrance(): Promise<HTMLElement> {
  return waitFor(() => {
    const button = [...document.querySelectorAll<HTMLElement>('#club-entrance .club-options > button')]
      .find((option) => option.textContent === 'Fogos')
    expect(button?.getAttribute('aria-disabled')).toBe('true')
    return button!
  }, { timeout: 4000 })
}

// The calls of the editor, the one of the locked kit section aside: that one is on screen from the
// start for an account that is not a Patrono and goes by its own surface (last test of this file).
function editorCalls(): HTMLElement[] {
  return screen.queryAllByRole('button', { name: 'Ver como ter' }).filter((call) => !call.closest('#club-kit'))
}
function editorCall(): HTMLElement {
  const calls = editorCalls()
  expect(calls).toHaveLength(1)
  return calls[0]
}

let gtag: ReturnType<typeof vi.fn>
let scrolled: Element[]

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  harness.profile = ownerProfile()
  harness.loads = []
  gtag = vi.fn()
  ;(window as unknown as { gtag?: typeof gtag }).gtag = gtag
  // The plans page scrolls to its Patrono section inside requestAnimationFrame; jsdom has no scrollIntoView.
  scrolled = []
  Object.defineProperty(window.HTMLElement.prototype, 'scrollIntoView', {
    configurable: true,
    value: function (this: Element) { scrolled.push(this) },
  })
})

afterEach(() => {
  delete (window.HTMLElement.prototype as { scrollIntoView?: unknown }).scrollIntoView
  delete (window as unknown as { gtag?: unknown }).gtag
  history.replaceState(null, '', '/')
  season.window = null
})

const sent = (name: string): Record<string, unknown>[] =>
  gtag.mock.calls.filter(([, event]) => event === name).map(([, , payload]) => payload)

it.each([
  ['the profile editor of the menu', '/multi/profile', 'craque'],
  ['the owner opening the own public link', '/multi/user/craque', 'craque'],
  // An owner with a link is sent on to /multi/user/<link>; without one the editor stays on /medals.
  ['the medals page of an owner without a link yet', '/medals', null],
  ['the owner opening the own short link', '/u/craque', 'craque'],
])('leads from a Patrono lock to the Patrono section of the plans page: %s', async (_route, path, slug) => {
  harness.profile = ownerProfile({ slug })
  await renderApp(path)
  if (!slug) expect(location.pathname).toBe('/medals')

  fireEvent.click(await lockedEntrance())
  expect(sent('profile_lock_tapped').at(-1)).toMatchObject({ tier: 'patron', lock_section: 'entrance' })
  fireEvent.click(editorCall())

  // The plans page, on its Patrono section: open for an account that is not a member.
  const fold = await screen.findByRole('button', { name: PATRON_FOLD }, { timeout: 4000 })
  expect(fold.getAttribute('aria-expanded')).toBe('true')
  expect(document.querySelector('.club-customizer')).toBeNull()
  expect(screen.getByRole('button', { name: /^Virar Patrono · R\$30/ })).toBeTruthy()
  await waitFor(() => expect(scrolled).toContain(document.getElementById('patrono')))

  expect(sent('membership_cta_clicked').filter((click) => click.surface === 'patron_customizer_lock')).toEqual([
    expect.objectContaining({ action: 'see_patron', lock_section: 'entrance' }),
  ])
  expect(sent('membership_offer_viewed').at(-1)).toMatchObject({ surface: 'patron_customizer_lock', member: false, patron: false })
})

// The editor of /multi/profile moves the address to /multi/user/<link> once the own profile is in.
// That move is the same profile: it must not load it again, which put the page back on "Carregando
// perfil..." and dropped a lock tapped before the second load came back. The lock is tapped at the
// first commit that shows the editor (inside the MutationObserver callback of waitFor), before React
// runs the effects of that commit.
it('keeps the editor of /multi/profile through the move to the own link: one load, and a lock tapped at once shows its call', async () => {
  await renderApp('/multi/profile')
  let tapped = false
  await waitFor(() => {
    const button = [...document.querySelectorAll<HTMLElement>('#club-entrance .club-options > button')]
      .find((option) => option.textContent === 'Fogos')
    expect(button?.getAttribute('aria-disabled')).toBe('true')
    if (!tapped) {
      tapped = true
      fireEvent.click(button!)
    }
  }, { timeout: 4000 })
  expect(location.pathname).toBe('/multi/user/craque')
  expect(document.querySelector('.multiplayer-profile-loading')).toBeNull()
  expect(editorCall()).toBeTruthy()
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
  expect(harness.loads).toEqual([null])
  expect(editorCall()).toBeTruthy()
})

it('opens the page, not the in-place member offer, for a free account', async () => {
  await renderApp('/multi/profile')
  fireEvent.click(await lockedEntrance())
  fireEvent.click(editorCall())

  await screen.findByRole('button', { name: PATRON_FOLD }, { timeout: 4000 })
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
  expect(document.querySelector('.member-offer')).toBeNull()
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('shows a Patrono the editor as before: nothing locked for the tier, no call', async () => {
  harness.profile = ownerProfile({ isMember: true, isPatron: true })
  await renderApp('/multi/profile', account({ paid: true, patron: true }))

  const fireworks = await waitFor(() => {
    const button = [...document.querySelectorAll<HTMLElement>('#club-entrance .club-options > button')]
      .find((option) => option.textContent === 'Fogos')
    expect(button).toBeTruthy()
    return button!
  }, { timeout: 4000 })
  expect(fireworks.getAttribute('aria-disabled')).toBe('false')
  fireEvent.click(fireworks)
  expect(fireworks.getAttribute('aria-pressed')).toBe('true')
  expect(screen.queryByRole('button', { name: 'Ver como ter' })).toBeNull()
  expect(sent('profile_lock_tapped')).toEqual([])
})

it.each([
  ['the profile editor of the menu', '/multi/profile', 'craque'],
  ['the owner opening the own public link', '/multi/user/craque', 'craque'],
  ['the medals page of an owner without a link yet', '/medals', null],
  ['the owner opening the own short link', '/u/craque', 'craque'],
])('leads a free account from the locked frames of the season to the Patrono section, with the season frames line in view: %s', async (_route, path, slug) => {
  harness.profile = ownerProfile({ slug })
  season.window = { seasonNumber: 7, medalKeys: ['patron_s7_listrada', 'patron_s7_faixa', 'patron_s7_aros'] }
  await renderApp(path)

  // The tap happens the moment the frames are on screen: an owner with a link gets the editor twice
  // (the route moves on to the own link), and a handle taken from the first one may be gone.
  await waitFor(() => {
    const group = screen.getByLabelText('Molduras da Temporada 7')
    expect(group.querySelectorAll(':scope > button[aria-disabled="true"]')).toHaveLength(3)
    // The only call of the editor as it opens, beside the one of the kit section: no lock was tapped.
    const calls = editorCalls()
    expect(calls).toHaveLength(1)
    expect(group.contains(calls[0])).toBe(true)
    fireEvent.click(calls[0])
  }, { timeout: 4000 })

  // The plans page, on its Patrono section: open for an account that is not a member, with the line
  // of the season frames among its perks.
  const fold = await screen.findByRole('button', { name: PATRON_FOLD }, { timeout: 4000 })
  expect(fold.getAttribute('aria-expanded')).toBe('true')
  expect(document.querySelector('.club-customizer')).toBeNull()
  const section = document.getElementById('patrono') as HTMLElement
  const line = [...section.querySelectorAll('li')].find((item) => item.textContent === 'Molduras exclusivas de cada temporada, pra colecionar: 3 novas na temporada 7')
  expect(line).toBeTruthy()
  expect(line?.closest('[hidden]')).toBeNull()
  expect(screen.getByRole('button', { name: /^Virar Patrono · R\$30/ })).toBeTruthy()
  await waitFor(() => expect(scrolled).toContain(section))

  expect(sent('membership_cta_clicked').filter((click) => click.action === 'see_patron')).toEqual([
    expect.objectContaining({ surface: 'patron_season_frames', lock_section: 'season_frame' }),
  ])
  expect(sent('membership_offer_viewed').at(-1)).toMatchObject({ surface: 'patron_season_frames', member: false, patron: false })
  // The page, not the in-place member offer.
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
  expect(document.querySelector('.member-offer')).toBeNull()
  expect(screen.queryByRole('dialog')).toBeNull()
})

// The locked kit section has its own call, on screen with no lock tapped: the same routes pass it
// through, by the `patron_club_kits_lock` surface.
it.each([
  ['the profile editor of the menu', '/multi/profile', 'craque'],
  ['the owner opening the own public link', '/multi/user/craque', 'craque'],
  ['the medals page of an owner without a link yet', '/medals', null],
  ['the owner opening the own short link', '/u/craque', 'craque'],
])('leads from the locked kit section to the Patrono section of the plans page: %s', async (_route, path, slug) => {
  harness.profile = ownerProfile({ slug })
  await renderApp(path)

  await waitFor(() => {
    const call = [...document.querySelectorAll<HTMLElement>('#club-kit button')].find((button) => button.textContent === 'Ver como ter')
    expect(call).toBeTruthy()
    // No other call in the editor as it opens.
    expect(editorCalls()).toEqual([])
    fireEvent.click(call!)
  }, { timeout: 4000 })

  const fold = await screen.findByRole('button', { name: PATRON_FOLD }, { timeout: 4000 })
  expect(fold.getAttribute('aria-expanded')).toBe('true')
  expect(document.querySelector('.club-customizer')).toBeNull()
  await waitFor(() => expect(scrolled).toContain(document.getElementById('patrono')))
  expect(sent('membership_cta_clicked').filter((click) => click.action === 'see_patron')).toEqual([
    expect.objectContaining({ surface: 'patron_club_kits_lock', lock_section: 'kit' }),
  ])
  expect(sent('membership_offer_viewed').at(-1)).toMatchObject({ surface: 'patron_club_kits_lock', member: false, patron: false })
})
