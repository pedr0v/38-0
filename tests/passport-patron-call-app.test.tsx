// @vitest-environment jsdom
//
// The way from a Passport page only a Patrono creates a room of to the Patrono section of the plans
// page, on the real App: the tap of a member who is not a Patrono, on each of the eight pages of
// season 7, opens the plans page with its Patrono section open and brought into view. The surface of
// the lock is a call for the Patrono tier (`patron_multiplayer_<competition>`), the same for every
// competition, so no page lands on the top of the plans page, over the "you are a member" card.
import './dom-setup'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AuthValue } from '../src/authContext'
import { isPatronCallSurface } from '../src/patronOffer'
import { MULTIPLAYER_CREATE_LOCKS } from '../supabase/functions/_shared/multiplayerCreateLock'
import { openSeason7, SEASON_7_DAY, setCreateLockClock } from './season7'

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
vi.mock('../src/accountPlayerSnapshot', () => ({
  loadAccountPlayerSnapshot: vi.fn(async () => ({ profile: null, division: null, titles: null, passport: null })),
  forgetAccountPlayerSnapshots: vi.fn(),
}))
// Same stubs as tests/patron-call-app.test.tsx: no ads, squads, Season or room here.
vi.mock('../src/components/PaperInsert', () => ({ PaperInsert: () => null }))
vi.mock('../src/data/squads', () => ({
  loadPool: async () => [],
  loadChampionsPool: async () => [],
  getPool: () => [],
  getChampionsPool: () => [],
}))
vi.mock('../src/screens/Season', () => ({ Season: () => null }))
vi.mock('../src/screens/Multiplayer', () => ({ Multiplayer: () => <div data-testid="lobby" /> }))

const PATRON_FOLD = /^Patrono: banca o jogo/
const PATRON_PAGE = /^Jogar .+: competição de Patrono$/
const MEMBER_PAGE = /^Jogar .+: competição de membro$/

// The seven competitions whose rooms only a Patrono creates during season 7, from the table of the lock.
const PATRON_LOCKED = MULTIPLAYER_CREATE_LOCKS.map((lock) => lock.competition)

function account(overrides: Partial<AuthValue> = {}): AuthValue {
  return {
    ready: true,
    paidResolved: true,
    session: null,
    userId: 'user-passport',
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

const MEMBER = { paid: true, patron: false }
const FREE = { paid: false, patron: false }

/** The Passport of the real App on a day of season 7, with the pages of the season. */
async function renderPassport(auth: AuthValue) {
  history.replaceState(null, '', '/passaporte')
  // The App reads its first route when its module loads: each test gets a fresh one, and the clock
  // of the lock and the schedule of the season are set on that module graph.
  vi.resetModules()
  const [{ default: App }, { AuthCtx }, { setLang }, { multiplayerCompetitionLabel }] = await Promise.all([
    import('../src/App'),
    import('../src/authContext'),
    import('../src/i18n'),
    import('../src/multiplayer'),
    // The lazy screens the App opens here, loaded on the same module graph before the render: the
    // first load of a chunk is transformed by the shared Vite server, which a busy suite can hold
    // past the waits below, so they time the screen and not the transform.
    import('../src/screens/Passport'),
    import('../src/screens/Benefits'),
    import('../src/components/MemberOffer'),
  ])
  setLang('pt')
  await openSeason7()
  await setCreateLockClock(SEASON_7_DAY)
  render(
    <AuthCtx.Provider value={auth}>
      <App />
    </AuthCtx.Provider>,
  )
  await waitFor(() => expect(document.querySelectorAll('.passport-page').length).toBeGreaterThan(0), { timeout: 4000 })
  /** The play button of the page of a competition. */
  return (competition: string, label: RegExp): HTMLElement => {
    const name = multiplayerCompetitionLabel(competition as never)
    const page = [...document.querySelectorAll<HTMLElement>('.passport-page')]
      .find((article) => article.querySelector('.passport-page-name')?.textContent === name)
    expect(page, competition).toBeTruthy()
    const button = page!.querySelector<HTMLElement>('.passport-page-play')
    expect(button?.getAttribute('aria-label'), competition).toMatch(label)
    return button!
  }
}

let gtag: ReturnType<typeof vi.fn>
let scrolled: Element[]

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  gtag = vi.fn()
  ;(window as unknown as { gtag?: typeof gtag }).gtag = gtag
  // The plans page scrolls to its Patrono section inside requestAnimationFrame; jsdom has no scrollIntoView.
  scrolled = []
  Object.defineProperty(window.HTMLElement.prototype, 'scrollIntoView', {
    configurable: true,
    value: function (this: Element) { scrolled.push(this) },
  })
})

afterEach(async () => {
  delete (window.HTMLElement.prototype as { scrollIntoView?: unknown }).scrollIntoView
  delete (window as unknown as { gtag?: unknown }).gtag
  history.replaceState(null, '', '/')
  await setCreateLockClock(null)
})

const sent = (name: string): Record<string, unknown>[] =>
  gtag.mock.calls.filter(([, event]) => event === name).map(([, , payload]) => payload)

it('reads the seven competitions of season 7 from the table of the lock, without the Libertadores', () => {
  expect([...PATRON_LOCKED].sort()).toEqual(['argentina', 'bundesliga', 'ligamx', 'ligue1', 'mls', 'seriea', 'sudamericana'])
})

it.each(PATRON_LOCKED)('leads a member who is not a Patrono from the %s page to the Patrono section of the plans page', async (competition) => {
  const play = await renderPassport(account(MEMBER))
  const button = play(competition, PATRON_PAGE)
  expect(button.textContent).toBe('PATRONO jogar')
  fireEvent.click(button)

  // The plans page, with its Patrono section open and brought into view once.
  const fold = await screen.findByRole('button', { name: PATRON_FOLD }, { timeout: 4000 })
  expect(location.pathname).toBe('/benefits')
  expect(fold.getAttribute('aria-expanded')).toBe('true')
  expect(document.querySelector('.passport-page')).toBeNull()
  const section = document.getElementById('patrono') as HTMLElement
  expect(section.contains(fold)).toBe(true)
  await waitFor(() => expect(scrolled).toEqual([section]))
  expect(document.activeElement).toBe(fold)

  // One click, by the surface of the Patrono lock of that competition.
  const surface = `patron_multiplayer_${competition}`
  expect(isPatronCallSurface(surface)).toBe(true)
  expect(sent('membership_cta_clicked')).toEqual([expect.objectContaining({ surface })])
  expect(sent('membership_offer_viewed').at(-1)).toMatchObject({ surface, member: true, patron: false })
  // The page, never the in-place member offer or the lobby.
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
  expect(document.querySelector('.member-offer')).toBeNull()
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(screen.queryByTestId('lobby')).toBeNull()
})

it.each(PATRON_LOCKED)('leads a free player from the %s page to the same section, not to the in-place member offer', async (competition) => {
  const play = await renderPassport(account(FREE))
  fireEvent.click(play(competition, PATRON_PAGE))

  const fold = await screen.findByRole('button', { name: PATRON_FOLD }, { timeout: 4000 })
  expect(fold.getAttribute('aria-expanded')).toBe('true')
  await waitFor(() => expect(scrolled).toEqual([document.getElementById('patrono')]))
  expect(sent('membership_cta_clicked')).toEqual([expect.objectContaining({ surface: `patron_multiplayer_${competition}` })])
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
  expect(document.querySelector('.member-offer')).toBeNull()
  expect(screen.queryByRole('dialog')).toBeNull()
})

// The Libertadores is one of the member pages in season 7: its room has no launch lock.
it.each(['brasileirao2026', 'champions', 'libertadores', 'euro', 'copaamerica', 'clubworldcup'])('keeps the in-place member offer on the %s page of a free player', async (competition) => {
  const play = await renderPassport(account(FREE))
  const button = play(competition, MEMBER_PAGE)
  expect(button.textContent).toBe('★ jogar')
  fireEvent.click(button)

  // The member offer opens over the Passport: no plans page, no scroll to the Patrono section.
  await screen.findByRole('dialog', {}, { timeout: 4000 })
  expect(document.querySelector('.member-offer')).toBeTruthy()
  expect(location.pathname).toBe('/passaporte')
  expect(document.querySelectorAll('.passport-page').length).toBeGreaterThan(0)
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
  expect(scrolled).toEqual([])
  const clicks = sent('membership_cta_clicked')
  expect(clicks).toHaveLength(1)
  expect(isPatronCallSurface(clicks[0].surface as string)).toBe(false)
})

it.each(['champions', 'libertadores'])('sends a member to the lobby from the %s page, whose room the membership creates', async (competition) => {
  const play = await renderPassport(account(MEMBER))
  const champions = play(competition, /^Jogar /)
  expect(champions.querySelector('.member-badge')).toBeNull()
  expect(champions.getAttribute('aria-label') ?? champions.textContent).not.toMatch(/Patrono/)
  fireEvent.click(champions)
  await screen.findByTestId('lobby', {}, { timeout: 4000 })
  expect(sent('membership_cta_clicked')).toEqual([])
  expect(scrolled).toEqual([])
})
