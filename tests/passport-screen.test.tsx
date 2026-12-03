// @vitest-environment jsdom
import './dom-setup'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { closeSeason7, openSeason7, SEASON_7_DAY, SEASON_7_EVE, SEASON_8_DAY, setCreateLockClock } from './season7'

vi.mock('../src/lib/supabase', () => ({ getSupabase: vi.fn() }))

// The member price of the calls. `campaign` makes them print the Black Friday year, as while the
// campaign sells it to the account; otherwise the real hook answers.
const callPriceMocks = vi.hoisted(() => ({ campaign: false, trial: false }))
vi.mock('../src/memberCallPrice', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/memberCallPrice')>()
  return {
    ...real,
    useMemberCallPrice: () => (callPriceMocks.campaign
      ? { source: 'black-friday', amount: 'R$59', period: ' no 1º ano', label: 'R$59 no 1º ano', was: 'R$90' }
      : callPriceMocks.trial
        ? { source: 'trial', amount: '7 dias grátis', period: '', label: '7 dias grátis', was: null }
        : real.useMemberCallPrice()),
  }
})
vi.mock('../src/analytics', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/analytics')>()),
  trackEvent: vi.fn(),
}))

import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { createElement } from 'react'
import { trackEvent } from '../src/analytics'
import { AuthCtx, type AuthValue } from '../src/authContext'
import { priceLabel } from '../src/billing'
import { setLang } from '../src/i18n'
import { memberOfferOpens } from '../src/membershipCopy'
import { getSupabase } from '../src/lib/supabase'
import { multiplayerCompetitionLabel } from '../src/multiplayer'
import { multiplayerCreateMissingTier, setMultiplayerCreateLockNowForTests } from '../src/multiplayerCreateLock'
import { multiplayerSeriesRewardMedalKey, multiplayerSeriesSeasonMedal } from '../src/multiplayerMedals'
import { setPassNowForTests } from '../src/multiplayerPassLive'
import {
  isPassportBonusCompetition,
  MULTIPLAYER_PASSPORT_COMPETITIONS,
  PASSPORT_BONUS_EXCLUDED_COMPETITIONS,
  PASSPORT_STYLES,
  passportBonusRows,
  passportComplete,
  passportCompetitionLabel,
  passportFallbackLabel,
  passportMilesMissingPages,
  passportMilesNextPage,
  passportMissingStamps,
  passportNextPage,
  passportPagePerk,
  passportStampLit,
  passportTotals,
} from '../src/multiplayerPassport'
import {
  MULTIPLAYER_SERIES,
  MULTIPLAYER_SERIES_SPOTS,
  type MultiplayerSeries,
  type MultiplayerSeriesStanding,
  type MultiplayerSeriesZone,
} from '../src/multiplayerSeries'
import type { MultiplayerPassportRow } from '../src/overallRanking'
import { Passport, PASSPORT_UPSELL_SURFACE } from '../src/screens/Passport'
import { PASS_REQUIRED_FAMILIES, PASS_RULES } from '../supabase/functions/_shared/multiplayerPassMiles'
import { createCssResolver } from './css-computed'
import { ACTIVE_PASS_ANSWER, INACTIVE_PASS_ANSWER, levelsPassAnswer } from './pass-fixtures'

const mockedGetSupabase = vi.mocked(getSupabase)
// Who would create the room (src/multiplayerCreateLock.ts): a Patrono is always a member too.
const FREE_VIEWER = { paid: false, patron: false }
const MEMBER_VIEWER = { paid: true, patron: false }
const PATRON_VIEWER = { paid: true, patron: true }
const mockedTrackEvent = vi.mocked(trackEvent)
const noop = () => {}

function authValue(over: Partial<AuthValue> = {}): AuthValue {
  return {
    ready: true,
    paidResolved: true,
    session: null,
    userId: 'me',
    email: 'me@test.local',
    isRegistered: true,
    paid: false,
    renewsAt: null,
    provider: null,
    subscriptionActive: false,
    discordId: null,
    displayName: 'Pedro',
    displayNameChangedAt: null,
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
    ...over,
  } as AuthValue
}

/** [normal, encyclopedia, stars] per competition. Champions has two stamps, Libertadores none. */
const STAMPS: Record<string, [boolean, boolean, boolean]> = {
  worldcup: [true, true, true],
  worldcup2026: [true, false, false],
  brasileirao: [true, true, true],
  champions: [true, true, false],
}

function passportRows(): MultiplayerPassportRow[] {
  return MULTIPLAYER_PASSPORT_COMPETITIONS.map((family) => {
    const [normal, encyclopedia, stars] = STAMPS[family] ?? [false, false, false]
    const mastered = normal && encyclopedia && stars
    return {
      family,
      best_points: 0,
      second_points: 0,
      third_points: 0,
      contribution_points: mastered ? 410 : 0,
      rooms_played: 0,
      titles: 0,
      normal_completed: normal,
      encyclopedia_completed: encyclopedia,
      stars_completed: stars,
      completed: normal || encyclopedia || stars,
      mastered,
      season_key: '2026-09-27',
      season_ends_at: '2026-10-18T03:00:00Z',
    }
  })
}

function seriesPayload() {
  return {
    ready: true,
    season_key: '2026-09-27',
    season_number: 4,
    season_ends_at: '2026-10-18T03:00:00+00:00',
    series: 'B',
    size: 30,
    promotion_spots: 4,
    relegation_spots: 4,
    caller: { series: 'B', position: 3, total_points: 1612, zone: 'promotion', movement: 'seeded', previous_series: null },
    rows: [{
      position: 3, user_id: 'me', user_key: null, display_name: 'Pedro', is_member: false,
      total_points: 1612, rooms_played: 12, titles: 1, zone: 'promotion', movement: 'seeded', is_caller: true,
    }],
  }
}

/** The weekend page with the given stamps. The live draft gives Estrelas rooms only. */
function withWeekend(stamps: [boolean, boolean, boolean], rooms: number): MultiplayerPassportRow[] {
  const [normal, encyclopedia, stars] = stamps
  const mastered = normal && encyclopedia && stars
  return passportRows().map((row) => (row.family === 'weekend'
    ? {
      ...row,
      rooms_played: rooms,
      contribution_points: mastered ? 455 : 120,
      normal_completed: normal,
      encyclopedia_completed: encyclopedia,
      stars_completed: stars,
      completed: rooms > 0,
      mastered,
    }
    : row))
}

/** `pass`: the answer of multiplayer_pass_status; 'missing' is a server without the function. */
function mockRpc(rows: MultiplayerPassportRow[] = passportRows(), series: unknown = seriesPayload(), pass: unknown = 'missing') {
  const rpc = vi.fn(async (name: string) => {
    if (name === 'multiplayer_passport_status') return { data: rows, error: null }
    if (name === 'multiplayer_series_table') return { data: series, error: null }
    if (name === 'multiplayer_pass_status') {
      return pass === 'missing'
        ? { data: null, error: { message: 'Could not find the function public.multiplayer_pass_status' } }
        : { data: pass, error: null }
    }
    return { data: [], error: null }
  })
  mockedGetSupabase.mockResolvedValue({ rpc } as never)
  return rpc
}

function renderPassport(auth: AuthValue, props: Record<string, unknown> = {}) {
  return render(createElement(AuthCtx.Provider, { value: auth }, createElement(Passport, {
    onBack: noop,
    ...props,
  })))
}

function page(container: HTMLElement, family: string): HTMLElement {
  const index = MULTIPLAYER_PASSPORT_COMPETITIONS.indexOf(family as never)
  return container.querySelectorAll('.passport-page')[index] as HTMLElement
}

beforeEach(() => {
  setLang('pt')
  vi.clearAllMocks()
  callPriceMocks.campaign = false
})

afterEach(() => {
  cleanup()
})

// The season 7 competitions are open in this file (tests/season7.ts).
beforeEach(openSeason7)
// The lock on the creation of a room is read on a day of season 8, when every creation follows the
// normal rule again: the member list. The describe of the launch locks says its own moments.
beforeEach(() => setCreateLockClock(SEASON_8_DAY))
afterEach(() => setCreateLockClock(null))
// A test of this file resets the module graph (vi.resetModules). From then on the helper above,
// which imports the lock when it runs, sets another copy of it than the one the screen imported at
// the top holds. The static import sets the copy of the screen, in every test.
beforeEach(() => setMultiplayerCreateLockNowForTests(Date.parse(SEASON_8_DAY)))
afterEach(() => setMultiplayerCreateLockNowForTests(null))
// The Passport of the stamps, as until season 6: the miles have not started, and the server of
// these tests has no multiplayer_pass_status. The describe of the miles says its own moments.
beforeEach(() => setPassNowForTests(Date.parse(SEASON_7_EVE)))
afterEach(() => setPassNowForTests(null))

describe('Passport helpers', () => {
  it('counts the stamps of every page and the open stamps of member competitions', () => {
    const rows = passportRows()
    expect(passportTotals(rows)).toEqual({ stamps: 9, total: 60, mastered: 2, competitions: 20 })
    expect(passportTotals([])).toEqual({ stamps: 0, total: 60, mastered: 0, competitions: 20 })
    // Member-only: brasileirao2026, champions (1 open), libertadores, euro, copaamerica, clubworldcup, sudamericana.
    // The six league pages are open to everyone: 18 more open stamps, none of them member-only.
    expect(passportMissingStamps(rows)).toEqual({ missing: 51, memberOnly: 19 })
  })

  it('gives a free player the next open page outside the member competitions', () => {
    const rows = passportRows()
    expect(passportNextPage(rows, FREE_VIEWER)?.family).toBe('worldcup2026')
    const onlyMemberOpen = rows.map((row) => (row.family === 'worldcup2026' || row.family === 'brasileirao_knockout'
      || row.family === 'copadobrasil' || row.family === 'english'
      ? { ...row, mastered: true }
      : row))
    expect(passportNextPage(onlyMemberOpen, FREE_VIEWER)?.family).toBe('brasileirao2026')
    expect(passportNextPage(rows.map((row) => ({ ...row, mastered: true })), MEMBER_VIEWER)).toBeNull()
    // The pages outside the bonus (the Weekend League, the Copa Sudamericana and the six league
    // rooms) are never the next page: with the Premier League mastered, the open league pages after
    // it are skipped (brasileirao2026 above), and with only them open there is no next page.
    expect(PASSPORT_BONUS_EXCLUDED_COMPETITIONS).toEqual(['weekend', 'sudamericana', 'bundesliga', 'seriea', 'ligue1', 'ligamx', 'argentina', 'mls'])
    const onlyNoBonusOpen = rows.map((row) => ({ ...row, mastered: isPassportBonusCompetition(row.family) }))
    expect(onlyNoBonusOpen.filter((row) => !row.mastered).map((row) => row.family))
      .toEqual(['bundesliga', 'seriea', 'ligue1', 'ligamx', 'argentina', 'mls', 'sudamericana', 'weekend'])
    expect(passportNextPage(onlyNoBonusOpen, MEMBER_VIEWER)).toBeNull()
    expect(passportNextPage(onlyNoBonusOpen, FREE_VIEWER)).toBeNull()
    // One bonus page open among them is the next page, for a member and for a free player.
    const oneBonusOpen = onlyNoBonusOpen.map((row) => (row.family === 'english' ? { ...row, mastered: false } : row))
    expect(passportNextPage(oneBonusOpen, MEMBER_VIEWER)?.family).toBe('english')
    expect(passportNextPage(oneBonusOpen, FREE_VIEWER)?.family).toBe('english')
  })

  it('lights the weekend stamps by count and the other stamps by style', () => {
    const lit = (row: MultiplayerPassportRow) => PASSPORT_STYLES.map((style) => passportStampLit(row, style))
    const weekend = (rows: MultiplayerPassportRow[]) => rows.find((row) => row.family === 'weekend') as MultiplayerPassportRow
    expect(lit(weekend(withWeekend([false, false, true], 1)))).toEqual([true, false, false])
    expect(lit(weekend(withWeekend([true, false, true], 2)))).toEqual([true, true, false])
    expect(lit(weekend(withWeekend([true, true, true], 5)))).toEqual([true, true, true])
    const champions = passportRows().find((row) => row.family === 'champions') as MultiplayerPassportRow
    expect(lit({ ...champions, normal_completed: false })).toEqual([false, true, false])
  })
})

describe('Passport screen', () => {
  it('draws one page per competition from the passport rows', async () => {
    mockRpc()

    const { container } = renderPassport(authValue())

    expect(await screen.findByText('9 de 60 carimbos')).toBeTruthy()
    const pages = container.querySelectorAll('.passport-page')
    expect(pages).toHaveLength(20)
    expect([...pages].map((item) => item.querySelector('.passport-page-name')?.textContent))
      .toEqual(MULTIPLAYER_PASSPORT_COMPETITIONS.map((family) => multiplayerCompetitionLabel(family)))

    const worldCup = page(container, 'worldcup')
    expect(worldCup.classList.contains('is-mastered')).toBe(true)
    expect(worldCup.querySelector('.passport-page-mark')?.textContent).toBe('★')
    expect(within(worldCup).getByText('carimbada · 410 pts')).toBeTruthy()
    expect(within(worldCup).queryByRole('button')).toBeNull()

    const worldCup2026 = page(container, 'worldcup2026')
    expect(worldCup2026.querySelector('.passport-page-mark')?.textContent).toBe('1/3')
    expect(within(worldCup2026).getByText('falta Enciclopédia')).toBeTruthy()
    expect([...worldCup2026.querySelectorAll('.passport-stamp')].map((stamp) => stamp.classList.contains('is-stamped')))
      .toEqual([true, false, false])

    const champions = page(container, 'champions')
    expect(champions.querySelector('.passport-page-mark')?.textContent).toBe('2/3')
    expect(within(champions).getByText('falta Estrelas')).toBeTruthy()

    const euro = page(container, 'euro')
    expect(euro.querySelector('.passport-page-mark')?.textContent).toBe('○')
    expect(within(euro).getByText('ainda não jogada')).toBeTruthy()
  })

  it('names a page this bundle does not know by a readable label, never by the raw id', async () => {
    // The server lists a competition newer than the bundle: an app that has not taken the update, or
    // a tab that was never reloaded. The page is drawn with a name made from the id.
    const unknown = (family: string): MultiplayerPassportRow => ({ ...passportRows()[0], family, contribution_points: 0, rooms_played: 0, mastered: false, completed: false, normal_completed: false, encyclopedia_completed: false, stars_completed: false })
    const ids = ['copa_do_nordeste', 'ligue2', 'eredivisie']
    const labels = ['Copa Do Nordeste', 'Ligue 2', 'Eredivisie']
    for (const lang of ['pt', 'en', 'es'] as const) {
      setLang(lang)
      mockRpc([...passportRows(), ...ids.map(unknown)])
      const { container } = renderPassport(authValue())
      await screen.findByText(/9 (de|of) 69 /)
      const pages = [...container.querySelectorAll('.passport-page')]
      expect(pages, lang).toHaveLength(23)
      expect(pages.slice(20).map((item) => item.querySelector('.passport-page-name')?.textContent), lang).toEqual(labels)
      expect(pages.slice(20).map((item) => item.getAttribute('aria-label')), lang).toEqual(labels)
      // No raw id anywhere on the screen: text, accessible names or tooltips.
      for (const id of ids.slice(0, 2)) expect(container.innerHTML, `${lang}/${id}`).not.toContain(id)
      expect(container.innerHTML, lang).not.toContain('eredivisie')
      cleanup()
    }
  })

  it('makes the readable label from the id alone', () => {
    // What a bundle without the names of season 7 would print for its seven pages.
    expect(['bundesliga', 'seriea', 'ligue1', 'ligamx', 'argentina', 'mls', 'sudamericana'].map(passportFallbackLabel))
      .toEqual(['Bundesliga', 'Seriea', 'Ligue 1', 'Ligamx', 'Argentina', 'Mls', 'Sudamericana'])
    expect(passportFallbackLabel('brasileirao_knockout')).toBe('Brasileirao Knockout')
    expect(passportFallbackLabel('worldcup2026')).toBe('Worldcup 2026')
    expect(passportFallbackLabel('copa-do-nordeste')).toBe('Copa Do Nordeste')
    expect(passportFallbackLabel('série_b')).toBe('Série B')
    setLang('pt')
    expect(passportFallbackLabel('')).toBe('Competição')
    expect(passportFallbackLabel('__')).toBe('Competição')
    // A row without a family does not break the screen that lists it.
    expect(passportFallbackLabel(undefined as never)).toBe('Competição')
    expect(passportCompetitionLabel(undefined as never)).toBe('Competição')
    // A page the bundle knows keeps its own name.
    expect(passportCompetitionLabel('seriea')).toBe('Serie A')
    expect(passportCompetitionLabel('ligue2')).toBe('Ligue 2')
  })

  it('says which pages stay out of the ×1.10 bonus, on the page and in the hero', async () => {
    mockRpc()

    const { container } = renderPassport(authValue())

    expect(await screen.findByText('9 de 60 carimbos')).toBeTruthy()
    const numbers = Object.fromEntries(MULTIPLAYER_PASSPORT_COMPETITIONS
      .map((family) => [family, page(container, family).querySelector('.passport-page-number')?.textContent]))
    expect(numbers.english).toBe('pág. 07')
    expect(numbers.bundesliga).toBe('pág. 08 · fora do bônus')
    expect(numbers.mls).toBe('pág. 13 · fora do bônus')
    expect(numbers.champions).toBe('pág. 14')
    expect(numbers.sudamericana).toBe('pág. 19 · fora do bônus')
    expect(numbers.weekend).toBe('pág. 20 · fora do bônus')
    expect(MULTIPLAYER_PASSPORT_COMPETITIONS.filter((family) => numbers[family]?.includes('fora do bônus')))
      .toEqual(MULTIPLAYER_PASSPORT_COMPETITIONS.filter((family) => !isPassportBonusCompetition(family)))

    const lead = container.querySelector('.passport-lead')?.textContent ?? ''
    expect(lead).toContain('Carimbe as 12 competições')
    expect(lead).toContain('Estas páginas rendem carimbos e pontos, mas ficam fora do bônus: Bundesliga, Serie A, Ligue 1, Liga MX, Campeonato Argentino, MLS, Copa Sul-Americana e Liga do Fim de Semana.')
  })

  it('shows a visitor no page of season 7 before its date, and names only the Weekend League outside the bonus', async () => {
    await closeSeason7()

    const { container } = renderPassport(authValue({ userId: null, isRegistered: false, displayName: null }))

    const names = [...container.querySelectorAll('.passport-page-name')].map((item) => item.textContent)
    expect(names).toHaveLength(13)
    for (const hidden of ['Bundesliga', 'Serie A', 'Ligue 1', 'Liga MX', 'Campeonato Argentino', 'MLS', 'Copa Sul-Americana']) {
      expect(names).not.toContain(hidden)
      expect(container.textContent).not.toContain(hidden)
    }
    const lead = container.querySelector('.passport-lead')?.textContent ?? ''
    expect(lead).toContain('Carimbe as 12 competições')
    expect(lead).toContain('Esta página rende carimbos e pontos, mas fica fora do bônus: Liga do Fim de Semana.')
  })

  it('shows the série card with the position, the zone and the season points', async () => {
    mockRpc()

    const { container } = renderPassport(authValue())

    const status = (await screen.findByText('Série B')).closest('.passport-status-card') as HTMLElement
    expect(status.querySelector('.mp-series-status')?.getAttribute('data-series')).toBe('B')
    expect(within(status).getByText('▲ Acesso')).toBeTruthy()
    expect(within(status).getByText('3º de 30')).toBeTruthy()
    expect(within(status).getByText('G4: hoje você sobe pra Série A')).toBeTruthy()
    expect(status.textContent).toContain('1.612 pts')
    expect(within(status).getByText('9/60 carimbos')).toBeTruthy()
    expect(container.querySelector('.passport-prize-title')?.textContent).toBe('Prêmio: moldura da Série B')
    expect(container.querySelector('.passport-prize-frame')?.classList.contains('is-series-b-frame')).toBe(true)
  })

  it('opens the member offer with the lobby surface of a member competition for a free player', async () => {
    mockRpc()
    const onUpsell = vi.fn()
    const onMultiplayer = vi.fn()

    const { container } = renderPassport(authValue(), { onUpsell, onMultiplayer })
    expect(await screen.findByText('9 de 60 carimbos')).toBeTruthy()

    const cases = [
      ['champions', 'multiplayer_champions'],
      ['libertadores', 'multiplayer_libertadores'],
      ['euro', 'multiplayer_euro'],
      ['copaamerica', 'multiplayer_copaamerica'],
      ['clubworldcup', 'multiplayer_clubworldcup'],
      ['brasileirao2026', 'multiplayer_champions'],
      ['sudamericana', 'multiplayer_sudamericana'],
    ] as const
    for (const [family, surface] of cases) {
      const button = within(page(container, family)).getByRole('button', { name: /competição de membro/ })
      expect(button.textContent).toBe('★ jogar')
      fireEvent.click(button)
      expect(onUpsell).toHaveBeenLastCalledWith(surface)
      expect(mockedTrackEvent).toHaveBeenLastCalledWith('membership_cta_clicked', { surface })
    }
    expect(onMultiplayer).not.toHaveBeenCalled()
    // One line above the pages says that an invite stays free. No page is of the Patrono.
    expect([...container.querySelectorAll('.passport-legend')].map((line) => line.textContent))
      .toEqual(['★ Competição de membro: só membro cria a sala. Pelo convite de um amigo, você entra grátis.'])
    expect(container.querySelector('.passport-page.is-patron-only')).toBeNull()

    fireEvent.click(within(page(container, 'copadobrasil')).getByRole('button', { name: 'Jogar Copa do Brasil' }))
    expect(onMultiplayer).toHaveBeenCalledTimes(1)
    expect(onUpsell).toHaveBeenCalledTimes(cases.length)
  })

  it('lets a member play every competition and hides the unlock band', async () => {
    mockRpc()
    const onUpsell = vi.fn()
    const onMultiplayer = vi.fn()

    const { container } = renderPassport(authValue({ paid: true }), { onUpsell, onMultiplayer })
    expect(await screen.findByText('9 de 60 carimbos')).toBeTruthy()

    const button = within(page(container, 'libertadores')).getByRole('button', { name: 'Jogar Copa Libertadores' })
    expect(button.textContent).toBe('jogar →')
    fireEvent.click(button)
    expect(onMultiplayer).toHaveBeenCalledTimes(1)
    expect(onUpsell).not.toHaveBeenCalled()
    expect(container.querySelector('.passport-unlock')).toBeNull()
    expect(container.querySelector('.passport-legend')).toBeNull()
    expect(container.querySelector('.passport-page.is-member-only')).toBeNull()
    expect(screen.getByRole('button', { name: /Próximo carimbo: Copa do Mundo · 2026/ })).toBeTruthy()
  })

  it('offers a free player the unlock band with the real price and the free next stamp', async () => {
    mockRpc()
    const onUpsell = vi.fn()

    const { container } = renderPassport(authValue(), { onUpsell })
    expect(await screen.findByText('9 de 60 carimbos')).toBeTruthy()

    const unlock = container.querySelector('.passport-unlock') as HTMLButtonElement
    expect(unlock.textContent).toBe(`★ Liberar tudo · ${priceLabel()}`)
    fireEvent.click(unlock)
    expect(onUpsell).toHaveBeenLastCalledWith(PASSPORT_UPSELL_SURFACE, undefined)
    expect(mockedTrackEvent).toHaveBeenLastCalledWith('membership_cta_clicked', { surface: PASSPORT_UPSELL_SURFACE })
    // The title needs the 12 bonus pages (36 stamps); the 24 stamps of the pages outside the bonus do not count.
    expect(screen.getByText(/Faltam 27 carimbos para o título, e 16 deles estão em competições de membro\./)).toBeTruthy()
    expect(screen.getByRole('button', { name: /Próximo carimbo: Copa do Mundo · 2026/ })).toBeTruthy()
  })

  it('hands the Black Friday year to the member offer from the unlock band that prints its price, and nothing from a locked page', async () => {
    callPriceMocks.campaign = true
    mockRpc()
    const onUpsell = vi.fn()

    const { container } = renderPassport(authValue(), { onUpsell })
    expect(await screen.findByText('9 de 60 carimbos')).toBeTruthy()

    const unlock = container.querySelector('.passport-unlock') as HTMLButtonElement
    expect(unlock.textContent).toBe('★ Liberar tudo · R$59 no 1º ano')
    fireEvent.click(unlock)
    expect(onUpsell.mock.calls).toEqual([[PASSPORT_UPSELL_SURFACE, 'black-friday']])

    // A locked page prints no price: its offer keeps opening on PIX Automático.
    fireEvent.click(within(page(container, 'champions')).getByRole('button', { name: /competição de membro/ }))
    expect(onUpsell.mock.calls[1]).toEqual(['multiplayer_champions'])
  })

  // The 7-day trial (src/memberTrial.ts) is the call of the lock while it is offered.
  it('puts the 7-day trial on the unlock button and hands it to the member offer', async () => {
    callPriceMocks.trial = true
    try {
      mockRpc()
      const onUpsell = vi.fn()
      const { container } = renderPassport(authValue(), { onUpsell })
      expect(await screen.findByText('9 de 60 carimbos')).toBeTruthy()
      const unlock = container.querySelector('.passport-unlock') as HTMLButtonElement
      expect(unlock.textContent).toBe('★ Liberar tudo · 7 dias grátis')
      fireEvent.click(unlock)
      expect(onUpsell.mock.calls).toEqual([[PASSPORT_UPSELL_SURFACE, 'trial']])
    } finally {
      callPriceMocks.trial = false
    }
  })

  it('shows empty pages and a sign-in button to a visitor, with no private request', async () => {
    const rpc = mockRpc()
    const wakeAuth = vi.fn()
    const onSignIn = vi.fn()

    const { container } = renderPassport(authValue({ userId: null, isRegistered: false, displayName: null, wakeAuth }), { onSignIn })

    expect(container.querySelectorAll('.passport-page')).toHaveLength(20)
    expect(container.querySelector('.passport-stamp.is-stamped')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Entre para abrir seu passaporte' }))
    expect(wakeAuth).toHaveBeenCalled()
    expect(onSignIn).toHaveBeenCalled()
    expect(rpc).not.toHaveBeenCalled()
  })

  it('fills the weekend page by rooms and says how many rooms are left', async () => {
    mockRpc(withWeekend([false, false, true], 1))

    const { container } = renderPassport(authValue())
    expect(await screen.findByText('10 de 60 carimbos')).toBeTruthy()

    const weekend = page(container, 'weekend')
    expect(weekend.querySelector('.passport-page-mark')?.textContent).toBe('1/3')
    expect(within(weekend).getByText('faltam 2 salas')).toBeTruthy()
    expect([...weekend.querySelectorAll('.passport-stamp')].map((stamp) => stamp.classList.contains('is-stamped')))
      .toEqual([true, false, false])
    expect([...weekend.querySelectorAll('.passport-stamp-seal')].map((seal) => seal.textContent)).toEqual(['1', '2', '3'])
    expect([...weekend.querySelectorAll('.passport-stamp-name')].map((name) => name.textContent))
      .toEqual(['Sala 1', 'Sala 2', 'Sala 3'])
    expect(within(weekend).getByRole('list').getAttribute('aria-label')).toBe('Salas carimbadas')
    // Other pages keep the style stamps.
    expect([...page(container, 'champions').querySelectorAll('.passport-stamp-seal')].map((seal) => seal.textContent))
      .toEqual(['N', 'E', '★'])
  })

  it('shows one room left after two weekend rooms and the points after three', async () => {
    mockRpc(withWeekend([true, false, true], 2))
    const first = renderPassport(authValue())
    expect(await screen.findByText('11 de 60 carimbos')).toBeTruthy()
    const twoRooms = page(first.container, 'weekend')
    expect(twoRooms.querySelector('.passport-page-mark')?.textContent).toBe('2/3')
    expect(within(twoRooms).getByText('falta 1 sala')).toBeTruthy()
    expect([...twoRooms.querySelectorAll('.passport-stamp')].map((stamp) => stamp.classList.contains('is-stamped')))
      .toEqual([true, true, false])
    cleanup()

    mockRpc(withWeekend([true, true, true], 3))
    const second = renderPassport(authValue())
    expect(await screen.findByText('12 de 60 carimbos')).toBeTruthy()
    const threeRooms = page(second.container, 'weekend')
    expect(threeRooms.classList.contains('is-mastered')).toBe(true)
    expect(within(threeRooms).getByText('carimbada · 455 pts')).toBeTruthy()
  })

  it.each([
    ['en', '2 rooms left', 'Room 1'],
    ['es', 'faltan 2 salas', 'Sala 1'],
  ] as const)('writes the weekend rooms in %s', async (lang, status, stamp) => {
    setLang(lang)
    mockRpc(withWeekend([false, false, true], 1))

    const { container } = renderPassport(authValue())

    expect(await screen.findByText(status)).toBeTruthy()
    const weekend = page(container, 'weekend')
    expect(within(weekend).getByText(status)).toBeTruthy()
    expect(weekend.querySelector('.passport-stamp-name')?.textContent).toBe(stamp)
  })

  it.each([
    ['en', '9 of 60 stamps', 'Unlock everything', 'p. 08 · outside the bonus',
      'These pages earn stamps and points but stay out of the bonus: Bundesliga, Serie A, Ligue 1, Liga MX, Argentine League, MLS, Copa Sudamericana and Weekend League.'],
    ['es', '9 de 60 sellos', 'Liberar todo', 'pág. 08 · fuera del bono',
      'Estas páginas dan sellos y puntos, pero quedan fuera del bono: Bundesliga, Serie A, Ligue 1, Liga MX, Campeonato Argentino, MLS, Copa Sudamericana y Liga del Fin de Semana.'],
  ] as const)('renders the screen in %s', async (lang, title, unlock, pageNumber, outsideBonus) => {
    setLang(lang)
    mockRpc()

    const { container } = renderPassport(authValue())

    expect(await screen.findByText(title)).toBeTruthy()
    expect(screen.getByRole('button', { name: new RegExp(unlock) })).toBeTruthy()
    expect(page(container, 'bundesliga').querySelector('.passport-page-number')?.textContent).toBe(pageNumber)
    expect(container.querySelector('.passport-lead')?.textContent).toContain(outsideBonus)
  })
})

// While the launch lock of a competition lasts, only a Patrono creates its rooms
// (supabase/functions/_shared/multiplayerCreateLock.ts): in season 7, the Copa Sudamericana and the
// six league rooms. A membership does not create them, so their pages do not sell it: they carry
// the Patrono badge and open the Patrono plans, as the lock of the lobby does. The Libertadores is
// not one of them (owner's decision of 2026-11-30): its page is a member page in every season.
describe('Passport pages while only a Patrono creates the room', () => {
  const SEASON_7_PATRON_PAGES = ['bundesliga', 'seriea', 'ligue1', 'ligamx', 'argentina', 'mls', 'sudamericana'] as const
  const MEMBER_PAGES = ['brasileirao2026', 'champions', 'libertadores', 'euro', 'copaamerica', 'clubworldcup'] as const
  const FREE = { paid: false, onMembershipPage: false }
  const COPY = {
    pt: {
      title: '9 de 60 carimbos',
      patronPage: /^Jogar .+: competição de Patrono$/,
      memberPage: /^Jogar .+: competição de membro$/,
      patronButton: 'PATRONO jogar',
      memberButton: '★ jogar',
      memberLegend: '★ Competição de membro: só membro cria a sala. Pelo convite de um amigo, você entra grátis.',
      patronLegend: 'PATRONO Competição de Patrono: só Patrono cria a sala. Pelo convite de um amigo, você entra grátis.',
      unlock: '★ Virar membro · ',
      unlockEverything: '★ Liberar tudo · ',
      missing: 'Faltam 27 carimbos para o título, e 16 deles estão em competições de membro.',
    },
    en: {
      title: '9 of 60 stamps',
      patronPage: /^Play .+: Patron competition$/,
      memberPage: /^Play .+: member competition$/,
      patronButton: 'PATRON play',
      memberButton: '★ play',
      memberLegend: '★ Member competition: only a member creates the room. With a friend’s invite, you join free.',
      patronLegend: 'PATRON Patron competition: only a Patron creates the room. With a friend’s invite, you join free.',
      unlock: '★ Become a member · ',
      unlockEverything: '★ Unlock everything · ',
      missing: '27 stamps left for the title, and 16 of them are in member competitions.',
    },
    es: {
      title: '9 de 60 sellos',
      patronPage: /^Jugar .+: competición de Patrono$/,
      memberPage: /^Jugar .+: competición de miembro$/,
      patronButton: 'PATRONO jugar',
      memberButton: '★ jugar',
      memberLegend: '★ Competición de miembro: solo un miembro crea la sala. Con la invitación de un amigo, entras gratis.',
      patronLegend: 'PATRONO Competición de Patrono: solo un Patrono crea la sala. Con la invitación de un amigo, entras gratis.',
      unlock: '★ Hazte miembro · ',
      unlockEverything: '★ Liberar todo · ',
      missing: 'Faltan 27 sellos para el título, y 16 de ellos están en competiciones de miembro.',
    },
  } as const
  const legends = (container: HTMLElement) => [...container.querySelectorAll('.passport-legend')].map((line) => line.textContent)
  const marked = (container: HTMLElement, mark: string) => MULTIPLAYER_PASSPORT_COMPETITIONS
    .filter((family) => page(container, family).classList.contains(mark))

  it.each(['pt', 'en', 'es'] as const)('in season 7, sends a free player from the Libertadores page to the member offer and from the seven pages of the launch to the Patrono plans, in %s', async (lang) => {
    await setCreateLockClock(SEASON_7_DAY)
    setLang(lang)
    const copy = COPY[lang]
    mockRpc()
    const onUpsell = vi.fn()
    const onMultiplayer = vi.fn()

    const { container } = renderPassport(authValue(), { onUpsell, onMultiplayer })
    expect(await screen.findByText(copy.title)).toBeTruthy()

    // The pages of the Patrono and the pages of the member, each with its own mark.
    expect(marked(container, 'is-patron-only')).toEqual(SEASON_7_PATRON_PAGES)
    expect(marked(container, 'is-member-only')).toEqual(MEMBER_PAGES)

    // The Libertadores page sells the membership, which creates its room: the star, the member
    // offer in place, and nothing of the Patrono.
    const libertadores = within(page(container, 'libertadores')).getByRole('button', { name: copy.memberPage })
    expect(libertadores.textContent).toBe(copy.memberButton)
    expect(libertadores.querySelector('.member-badge')).toBeNull()
    fireEvent.click(libertadores)
    expect(onUpsell).toHaveBeenLastCalledWith('multiplayer_libertadores')
    expect(mockedTrackEvent).toHaveBeenLastCalledWith('membership_cta_clicked', { surface: 'multiplayer_libertadores' })
    expect(memberOfferOpens('multiplayer_libertadores', FREE)).toBe(true)
    expect(onUpsell).not.toHaveBeenCalledWith('patron_multiplayer_libertadores')

    for (const family of SEASON_7_PATRON_PAGES) {
      // A call for the Patrono tier on every page: the plans page opens on its Patrono section.
      const surface = `patron_multiplayer_${family}`
      const button = within(page(container, family)).getByRole('button', { name: copy.patronPage })
      expect(button.textContent, family).toBe(copy.patronButton)
      fireEvent.click(button)
      expect(onUpsell, family).toHaveBeenLastCalledWith(surface)
      expect(mockedTrackEvent, family).toHaveBeenLastCalledWith('membership_cta_clicked', { surface })
      // The click opens the plans page, which sells the Patrono: no in-place member offer.
      expect(memberOfferOpens(surface, FREE), family).toBe(false)
    }
    // A member competition beside them still opens the member offer.
    const champions = within(page(container, 'champions')).getByRole('button', { name: copy.memberPage })
    expect(champions.textContent).toBe(copy.memberButton)
    fireEvent.click(champions)
    expect(onUpsell).toHaveBeenLastCalledWith('multiplayer_champions')
    expect(memberOfferOpens('multiplayer_champions', FREE)).toBe(true)
    expect(onMultiplayer).not.toHaveBeenCalled()

    // Each mark has its own line: "only a member creates the room" is the line of the star alone.
    expect(legends(container)).toEqual([copy.memberLegend, copy.patronLegend])
    // The band counts the member pages with the Libertadores and without the Sudamericana, and
    // its button does not promise "everything" for the price of the membership.
    expect(container.querySelector('.passport-prize-copy')?.textContent).toContain(copy.missing)
    const unlock = container.querySelector('.passport-unlock') as HTMLButtonElement
    expect(unlock.textContent).toBe(`${copy.unlock}${priceLabel()}`)
    fireEvent.click(unlock)
    expect(onUpsell).toHaveBeenLastCalledWith(PASSPORT_UPSELL_SURFACE, undefined)
  })

  it.each(['pt', 'en', 'es'] as const)('before season 7 and from season 8 on, no page is of the Patrono and the Libertadores page sells the membership, in %s', async (lang) => {
    setLang(lang)
    const copy = COPY[lang]
    // The day before season 7 its seven competitions have no page yet; from season 8 on they have.
    for (const [moment, season7Open] of [[SEASON_7_EVE, false], [SEASON_8_DAY, true]] as const) {
      if (!season7Open) await closeSeason7()
      else await openSeason7()
      await setCreateLockClock(moment)
      const rows = passportRows().filter((row) => season7Open || !(SEASON_7_PATRON_PAGES as readonly string[]).includes(row.family))
      mockRpc(rows)
      const onUpsell = vi.fn()
      const onMultiplayer = vi.fn()

      const { container } = renderPassport(authValue(), { onUpsell, onMultiplayer })
      await screen.findByText(season7Open ? copy.title : copy.title.replace('60', '39'))
      const pageOf = (family: string) => container.querySelectorAll('.passport-page')[rows.findIndex((row) => row.family === family)] as HTMLElement

      expect(container.querySelector('.passport-page.is-patron-only'), moment).toBeNull()
      expect(container.querySelector('.member-badge'), moment).toBeNull()
      const libertadores = within(pageOf('libertadores')).getByRole('button', { name: copy.memberPage })
      expect(libertadores.textContent, moment).toBe(copy.memberButton)
      fireEvent.click(libertadores)
      expect(onUpsell.mock.calls, moment).toEqual([['multiplayer_libertadores']])
      expect(memberOfferOpens('multiplayer_libertadores', FREE)).toBe(true)
      expect(legends(container), moment).toEqual([copy.memberLegend])
      expect(container.querySelector('.passport-unlock')?.textContent, moment).toBe(`${copy.unlockEverything}${priceLabel()}`)

      if (season7Open) {
        // From season 8 on anyone creates a league room, and the Sudamericana is a member room.
        fireEvent.click(within(pageOf('sudamericana')).getByRole('button', { name: copy.memberPage }))
        expect(onUpsell).toHaveBeenLastCalledWith('multiplayer_sudamericana')
        const bundesliga = within(pageOf('bundesliga')).getByRole('button')
        expect(bundesliga.textContent, moment).toMatch(/ →$/)
        fireEvent.click(bundesliga)
        expect(onMultiplayer).toHaveBeenCalledTimes(1)
      }
      cleanup()
    }
  })

  // The pages a membership does not create a room of: the seven that arrive with season 7 while
  // their lock lasts (on its eve and during it), none from season 8 on. Never the Libertadores.
  const MEMBER_PATRON_PAGES = [
    [SEASON_7_EVE, SEASON_7_PATRON_PAGES],
    [SEASON_7_DAY, SEASON_7_PATRON_PAGES],
    [SEASON_8_DAY, []],
  ] as const

  it.each(['pt', 'en', 'es'] as const)('marks for a member who is not a Patrono the pages only a Patrono creates a room of, in %s', async (lang) => {
    setLang(lang)
    const copy = COPY[lang]
    for (const [moment, patronPages] of MEMBER_PATRON_PAGES) {
      await setCreateLockClock(moment)
      mockRpc()
      const onUpsell = vi.fn()
      const onMultiplayer = vi.fn()

      const { container } = renderPassport(authValue({ paid: true, patron: false }), { onUpsell, onMultiplayer })
      expect(await screen.findByText(copy.title)).toBeTruthy()

      // The mark of the lobby's create button: the Patrono badge, never the star of the member.
      expect(marked(container, 'is-patron-only'), moment).toEqual(patronPages)
      expect(marked(container, 'is-member-only'), moment).toEqual([])
      expect(legends(container), moment).toEqual(patronPages.length > 0 ? [copy.patronLegend] : [])
      for (const family of patronPages) {
        const button = within(page(container, family)).getByRole('button', { name: copy.patronPage })
        expect(button.textContent, `${moment}/${family}`).toBe(copy.patronButton)
        expect(button.querySelector('.member-badge.is-patron'), `${moment}/${family}`).toBeTruthy()
        fireEvent.click(button)
        // The Patrono plans, as the lock of the lobby sends this member: a call for the Patrono
        // tier on every page, so the plans page opens on its Patrono section.
        expect(onUpsell, `${moment}/${family}`).toHaveBeenLastCalledWith(`patron_multiplayer_${family}`)
        expect(mockedTrackEvent, `${moment}/${family}`).toHaveBeenLastCalledWith('membership_cta_clicked', { surface: `patron_multiplayer_${family}` })
      }
      expect(onMultiplayer, moment).not.toHaveBeenCalled()
      // The member creates the room of every other page, the Libertadores included: the lobby,
      // without a mark.
      expect(page(container, 'libertadores').classList.contains('is-patron-only'), moment).toBe(false)
      const open = ['champions', 'libertadores', 'worldcup2026', ...SEASON_7_PATRON_PAGES.filter((family) => !(patronPages as readonly string[]).includes(family))]
      for (const family of open) {
        const button = within(page(container, family)).getByRole('button')
        expect(button.textContent, `${moment}/${family}`).toMatch(/ →$/)
        expect(button.querySelector('.member-badge'), `${moment}/${family}`).toBeNull()
        fireEvent.click(button)
      }
      expect(onMultiplayer, moment).toHaveBeenCalledTimes(open.length)
      expect(onUpsell, moment).toHaveBeenCalledTimes(patronPages.length)
      // A member has no band that sells the membership.
      expect(container.querySelector('.passport-unlock'), moment).toBeNull()
      cleanup()
    }
  })

  it('takes a Patrono to the lobby from every page at every moment', async () => {
    for (const moment of [SEASON_7_EVE, SEASON_7_DAY, SEASON_8_DAY]) {
      await setCreateLockClock(moment)
      mockRpc()
      const onUpsell = vi.fn()
      const onMultiplayer = vi.fn()

      const { container } = renderPassport(authValue({ paid: true, patron: true }), { onUpsell, onMultiplayer })
      expect(await screen.findByText('9 de 60 carimbos')).toBeTruthy()

      expect(container.querySelector('.passport-page.is-patron-only, .passport-page.is-member-only'), moment).toBeNull()
      expect(container.querySelector('.passport-legend'), moment).toBeNull()
      expect(container.querySelector('.member-badge'), moment).toBeNull()
      for (const family of ['libertadores', 'sudamericana', 'bundesliga', 'champions']) {
        const button = within(page(container, family)).getByRole('button')
        expect(button.textContent, `${moment}/${family}`).toBe('jogar →')
        fireEvent.click(button)
      }
      expect(onMultiplayer, moment).toHaveBeenCalledTimes(4)
      expect(onUpsell, moment).not.toHaveBeenCalled()
      cleanup()
    }
  })

  it('counts and orders the pages by their mark of the moment', async () => {
    const rows = passportRows()
    await setCreateLockClock(SEASON_7_DAY)
    expect(MULTIPLAYER_PASSPORT_COMPETITIONS.filter((family) => passportPagePerk(family) === 'patron')).toEqual(SEASON_7_PATRON_PAGES)
    expect(MULTIPLAYER_PASSPORT_COMPETITIONS.filter((family) => passportPagePerk(family) === 'member')).toEqual(MEMBER_PAGES)
    // brasileirao2026, champions (1 open), libertadores, euro, copaamerica, clubworldcup.
    expect(passportMissingStamps(rows)).toEqual({ missing: 51, memberOnly: 16 })
    // A page the bundle does not know has no mark.
    expect(passportPagePerk('eredivisie')).toBeNull()
    // The mark is what the account lacks: a member lacks the Patrono tier alone, a Patrono nothing.
    const marks = (viewer: typeof FREE_VIEWER, mark: string) => MULTIPLAYER_PASSPORT_COMPETITIONS.filter((family) => passportPagePerk(family, viewer) === mark)
    expect(marks(MEMBER_VIEWER, 'patron')).toEqual(SEASON_7_PATRON_PAGES)
    expect(marks(MEMBER_VIEWER, 'member')).toEqual([])
    expect(MULTIPLAYER_PASSPORT_COMPETITIONS.filter((family) => passportPagePerk(family, PATRON_VIEWER) !== null)).toEqual([])
    // One rule with the lock of the lobby, which mirrors the server (multiplayer-room createRoom).
    for (const viewer of [FREE_VIEWER, MEMBER_VIEWER, PATRON_VIEWER]) {
      for (const family of MULTIPLAYER_PASSPORT_COMPETITIONS) {
        expect(passportPagePerk(family, viewer), family).toBe(multiplayerCreateMissingTier(family, viewer))
      }
    }

    // Among the pages of the bonus, a page the account creates a room of comes first. With none, a
    // free player gets a member page. No page of the bonus is a page of the Patrono.
    expect(SEASON_7_PATRON_PAGES.filter((family) => isPassportBonusCompetition(family))).toEqual([])
    const open = (...families: string[]) => rows.map((row) => ({ ...row, mastered: !families.includes(row.family) }))
    const libertadores = MULTIPLAYER_PASSPORT_COMPETITIONS.indexOf('libertadores')
    expect(libertadores).toBeLessThan(MULTIPLAYER_PASSPORT_COMPETITIONS.indexOf('euro'))
    expect(MULTIPLAYER_PASSPORT_COMPETITIONS.indexOf('champions')).toBeLessThan(libertadores)
    expect(passportNextPage(open('libertadores', 'champions', 'english'), FREE_VIEWER)?.family).toBe('english')
    expect(passportNextPage(open('libertadores', 'champions'), FREE_VIEWER)?.family).toBe('champions')
    expect(passportNextPage(open('libertadores'), FREE_VIEWER)?.family).toBe('libertadores')
    // A member creates the Libertadores room, as a Patrono does: the first open page, in page order.
    expect(passportNextPage(open('libertadores', 'champions'), MEMBER_VIEWER)?.family).toBe('champions')
    expect(passportNextPage(open('libertadores', 'euro'), MEMBER_VIEWER)?.family).toBe('libertadores')
    expect(passportNextPage(open('libertadores'), MEMBER_VIEWER)?.family).toBe('libertadores')
    expect(passportNextPage(open('libertadores', 'euro'), PATRON_VIEWER)?.family).toBe('libertadores')

    await setCreateLockClock(SEASON_8_DAY)
    expect(MULTIPLAYER_PASSPORT_COMPETITIONS.filter((family) => passportPagePerk(family) === 'patron')).toEqual([])
    expect(MULTIPLAYER_PASSPORT_COMPETITIONS.filter((family) => passportPagePerk(family, MEMBER_VIEWER) !== null)).toEqual([])
    expect(passportMissingStamps(rows)).toEqual({ missing: 51, memberOnly: 19 })
    // The lock is over, and nothing changed for the Libertadores.
    expect(passportNextPage(open('libertadores', 'euro'), MEMBER_VIEWER)?.family).toBe('libertadores')
  })

  it.each([
    ['pt', 'Copa Libertadores: entre numa sala aberta →'],
    ['en', 'Copa Libertadores: join an open room →'],
    ['es', 'Copa Libertadores: entra en una sala abierta →'],
  ] as const)('says "join an open room" on the next-stamp bar of a free player when the Libertadores is the only page left, in %s', async (lang, label) => {
    setLang(lang)
    await setCreateLockClock(SEASON_7_DAY)
    // A free player does not create the room of a member page.
    for (const auth of [authValue()]) {
      mockRpc(passportRows().map((row) => ({ ...row, mastered: row.family !== 'libertadores' })))
      const onUpsell = vi.fn()
      const onMultiplayer = vi.fn()

      const { container } = renderPassport(auth, { onUpsell, onMultiplayer })
      const next = await screen.findByRole('button', { name: label })
      expect(next).toBe(container.querySelector('.passport-next'))
      // A link to the lobby, which lists the open rooms: no mark of an offer, and no offer.
      expect(next.classList.contains('is-locked')).toBe(false)
      expect(next.querySelector('.member-badge')).toBeNull()
      expect(next.textContent).toBe(label)
      fireEvent.click(next)
      expect(onMultiplayer).toHaveBeenCalledTimes(1)
      expect(onUpsell).not.toHaveBeenCalled()
      cleanup()
    }

    // A member and a Patrono create the room: the usual next stamp.
    for (const auth of [authValue({ paid: true, patron: false }), authValue({ paid: true, patron: true })]) {
      mockRpc(passportRows().map((row) => ({ ...row, mastered: row.family !== 'libertadores' })))
      const { container } = renderPassport(auth)
      await waitFor(() => expect(container.querySelector('.passport-next')?.textContent).toMatch(/^[^:]+: Copa Libertadores →$/))
      expect(container.querySelector('.passport-next')?.textContent).not.toBe(label)
      cleanup()
    }
  })

  it('names a free player a page anyone creates before a member page, which it only joins', async () => {
    await setCreateLockClock(SEASON_7_DAY)
    const open = (...families: string[]) => passportRows().map((row) => ({ ...row, mastered: !families.includes(row.family) }))
    mockRpc(open('champions', 'english'))
    const onUpsell = vi.fn()
    const onMultiplayer = vi.fn()
    renderPassport(authValue(), { onUpsell, onMultiplayer })
    fireEvent.click(await screen.findByRole('button', { name: 'Próximo carimbo: Premier League →' }))
    expect(onMultiplayer).toHaveBeenCalledTimes(1)
    cleanup()

    mockRpc(open('champions', 'libertadores'))
    renderPassport(authValue(), { onUpsell, onMultiplayer })
    fireEvent.click(await screen.findByRole('button', { name: 'Champions League: entre numa sala aberta →' }))
    expect(onMultiplayer).toHaveBeenCalledTimes(2)
    // The page itself still sells the membership; the bar never does.
    expect(onUpsell).not.toHaveBeenCalled()
  })
})

// The band promised the Passport frame of the season ("Prêmio: moldura Passaporte 4"), which the
// server stopped giving in Season 4: from then on the season reward is the frame of the série, in
// the tier of the final place (migration 0157). The band shows what the season really gives.
describe('Passport reward band · the reward the season really gives', () => {
  const visitor = () => authValue({ userId: null, isRegistered: false, displayName: null })

  /** The série table with the caller in the given place. */
  function seriesWith(over: {
    season?: number
    ready?: boolean
    series?: MultiplayerSeries
    position?: number | null
    points?: number
    zone?: MultiplayerSeriesZone | null
  }) {
    const series = over.series ?? 'B'
    const position = over.position === undefined ? 3 : over.position
    const points = over.points ?? (position === null ? 0 : 1612)
    const zone = over.zone === undefined ? null : over.zone
    return {
      ...seriesPayload(),
      ready: over.ready ?? true,
      season_number: over.season ?? 6,
      series,
      caller: { series, position, total_points: points, zone, movement: 'stayed', previous_series: null },
      rows: position === null ? [] : [{
        position, user_id: 'me', user_key: null, display_name: 'Pedro', is_member: false,
        total_points: points, rooms_played: 12, titles: 1, zone, movement: 'stayed', is_caller: true,
      }],
    }
  }

  async function band(series: unknown, auth = authValue(), rows = passportRows()) {
    mockRpc(rows, series)
    const { container } = renderPassport(auth)
    if (auth.isRegistered) expect(await screen.findByText('9 de 60 carimbos')).toBeTruthy()
    const prize = container.querySelector('.passport-prize') as HTMLElement
    const paragraphs = () => [...prize.querySelectorAll('.passport-prize-copy p')].map((item) => item.textContent)
    return {
      prize,
      title: () => prize.querySelector('.passport-prize-title')?.textContent,
      frame: () => prize.querySelector('.passport-prize-frame'),
      /** The name of the frame, read by a screen reader on its seal. */
      seal: () => prize.querySelector('.passport-prize-frame .player-seat-frame-icon')?.getAttribute('aria-label'),
      reward: () => paragraphs()[0],
      master: () => paragraphs()[1],
    }
  }

  const standing = (over: Partial<MultiplayerSeriesStanding>): MultiplayerSeriesStanding => ({
    series: 'B', position: 12, size: 30, zone: null, movement: 'stayed', previousSeries: null,
    seasonNumber: 6, totalPoints: 900, pointsToPromotion: null, ...over,
  })

  it('gives each place the tier that the server grants at the season end', () => {
    const key = (over: Partial<MultiplayerSeriesStanding>) => multiplayerSeriesRewardMedalKey(standing(over))
    // The first two places with points, whatever the série and the zone.
    expect(key({ series: 'A', position: 1 })).toBe('series_s6_a_champion')
    expect(key({ series: 'D', position: 1, zone: 'promotion' })).toBe('series_s6_d_champion')
    expect(key({ series: 'C', position: 2, zone: 'promotion' })).toBe('series_s6_c_runner_up')
    // A first place without points goes down, like every player without points above Série D.
    expect(key({ series: 'B', position: 1, totalPoints: 0, zone: 'relegation' })).toBe('series_s6_b_relegated')
    expect(key({ series: 'A', position: 18, zone: 'relegation' })).toBe('series_s6_a_relegated')
    // The promotion zone carries its size: B G4, C G6, D G8.
    expect(key({ series: 'B', position: 3, zone: 'promotion' })).toBe('series_s6_b_g4')
    expect(key({ series: 'C', position: 6, zone: 'promotion' })).toBe('series_s6_c_g6')
    expect(key({ series: 'D', position: 8, zone: 'promotion' })).toBe('series_s6_d_g8')
    // Série A sends nobody up: its G4 is the third and the fourth place.
    expect(key({ series: 'A', position: 3 })).toBe('series_s6_a_g4')
    expect(key({ series: 'A', position: 4 })).toBe('series_s6_a_g4')
    expect(key({ series: 'A', position: 5 })).toBe('series_s6_a_participant')
    // Everyone else who stays.
    expect(key({ series: 'B', position: 12 })).toBe('series_s6_b_participant')
    expect(key({ series: 'D', position: 40 })).toBe('series_s6_d_participant')
    // No points in Série D: outside the table, no frame.
    expect(key({ series: 'D', position: null, totalPoints: 0 })).toBeNull()
    expect(key({ seasonNumber: null })).toBeNull()

    // Every key is one that the medal catalogue reads, in every série and zone.
    for (const series of MULTIPLAYER_SERIES) {
      for (const zone of [null, 'promotion', 'relegation'] as const) {
        if (zone && MULTIPLAYER_SERIES_SPOTS[series][zone] === 0) continue
        for (const position of [1, 2, 3, 4, 5, 20]) {
          for (const totalPoints of [0, 500]) {
            const reward = key({ series, zone, position, totalPoints })
            expect(multiplayerSeriesSeasonMedal(reward ?? ''), `${series} ${zone} ${position} ${totalPoints}`).toMatchObject({ seasonNumber: 6, series })
          }
        }
      }
    }
  })

  it('follows the tiers of the function that grants the frames', () => {
    const name = 'create or replace function public.grant_multiplayer_series_season_medals('
    const migrations = resolve(__dirname, '../supabase/migrations')
    const defining = readdirSync(migrations).filter((file) => readFileSync(resolve(migrations, file), 'utf8').includes(name))
    // A later definition means new tiers: update multiplayerSeriesRewardMedalKey() and this list.
    expect(defining).toEqual(['0157_series_division_frames.sql'])
    const sql = readFileSync(resolve(migrations, defining[0]), 'utf8')
    const tiers = sql.slice(sql.indexOf('      case\n'), sql.indexOf('      end as tier'))
    expect(tiers.split('\n').map((line) => line.trim()).filter((line) => /^(when|else)\b/.test(line))).toEqual([
      "when moved.total_points > 0 and moved.position = 1 then 'champion'",
      "when moved.total_points > 0 and moved.position = 2 then 'runner_up'",
      "when moved.next_series > moved.series then 'relegated'",
      "when moved.next_series < moved.series then 'g' || rules.promotion_spots::text",
      "when moved.series = 'A' and moved.total_points > 0 and moved.position <= 4 then 'g4'",
      "else 'participant'",
    ])
    expect(sql).toContain("'series_s' || p_season_number::text || '_' || lower(tiered.series) || '_' || tiered.tier,")
    // Seasons without séries (1 to 3) are the only ones that still get the Passport frame.
    expect(sql).toContain('v_season_medals := public.grant_multiplayer_series_season_medals(p_season_number);\n  else\n    v_season_medals := public.grant_multiplayer_passport_season_medals(v_key);')
  })

  it('shows the frame of the série in the tier of today, and no Passport frame', async () => {
    const view = await band(seriesWith({ season: 6, series: 'B', position: 3, zone: 'promotion' }))

    expect(await screen.findByText('Prêmio: moldura da Série B')).toBeTruthy()
    const classes = [...(view.frame()?.classList ?? [])]
    expect(classes).toEqual(expect.arrayContaining(['has-equipped-frame', 'is-series-frame', 'is-series-b-frame', 'is-series-zone-frame']))
    expect(classes.filter((name) => name.includes('passport') && name !== 'passport-prize-frame')).toEqual([])
    expect(view.seal()).toBe('G4 · Série B · Temporada 6')
    expect(view.reward()).toBe(
      'Quem pontua na temporada ganha a moldura da Série em que jogou, conforme o lugar final. '
      + 'Ela aparece no seu card em toda sala e no ranking. '
      + 'Hoje a sua seria: G4 · Série B · Temporada 6.',
    )
    expect(view.prize.textContent).not.toMatch(/moldura Passaporte|na cor do lugar final/)
  })

  it.each([
    ['the leader', { series: 'A', position: 1 }, 'champion', 'Campeão · Série A · Temporada 6'],
    ['the second place', { series: 'C', position: 2, zone: 'promotion' }, 'runner-up', 'Vice-campeão · Série C · Temporada 6'],
    ['the top four of Série A', { series: 'A', position: 4 }, 'zone', 'G4 · Série A · Temporada 6'],
    ['the promotion zone of Série D', { series: 'D', position: 7, zone: 'promotion' }, 'zone', 'G8 · Série D · Temporada 6'],
    ['the middle of the table', { series: 'C', position: 20 }, 'participant', 'Participante · Série C · Temporada 6'],
    ['the relegation zone', { series: 'B', position: 28, zone: 'relegation' }, 'relegated', 'Rebaixado · Série B · Temporada 6'],
  ] as const)('previews the frame of %s', async (_place, place, tier, label) => {
    const view = await band(seriesWith(place))

    await screen.findByText(`Prêmio: moldura da Série ${place.series}`)
    expect(view.frame()?.classList.contains(`is-series-${place.series.toLowerCase()}-frame`)).toBe(true)
    expect(view.frame()?.classList.contains(`is-series-${tier}-frame`)).toBe(true)
    expect(view.seal()).toBe(label)
    expect(view.reward()).toContain(`Hoje a sua seria: ${label}.`)
  })

  it('shows a player without points the frame that the first points give', async () => {
    const view = await band(seriesWith({ season: 5, series: 'D', position: null }))

    expect(await screen.findByText('Prêmio: moldura da Série D')).toBeTruthy()
    expect(view.frame()?.classList.contains('is-series-d-frame')).toBe(true)
    expect(view.frame()?.classList.contains('is-series-participant-frame')).toBe(true)
    // Season 5 has its own frame art.
    expect(view.frame()?.classList.contains('is-series-s5-frame')).toBe(true)
    expect(view.reward()).toContain('Com seus primeiros pontos, a sua seria: Participante · Série D · Temporada 5.')
    expect(view.reward()).not.toContain('Hoje a sua seria')
  })

  it('names the reward without a preview before the draw, without the table and to a visitor', async () => {
    const generic = 'Quem pontua na temporada ganha a moldura da Série em que jogou, conforme o lugar final. '
      + 'Ela aparece no seu card em toda sala e no ranking.'

    const beforeDraw = await band(seriesWith({ season: 7, ready: false }))
    await screen.findByText('Prêmio: moldura da sua Série')
    expect(beforeDraw.frame()).toBeNull()
    expect(beforeDraw.reward()).toBe(generic)
    cleanup()

    const offline = await band(null)
    expect(offline.title()).toBe('Prêmio: moldura da sua Série')
    expect(offline.frame()).toBeNull()
    expect(offline.reward()).toBe(generic)
    cleanup()

    const guest = await band(seriesWith({}), visitor())
    expect(guest.title()).toBe('Prêmio: moldura da sua Série')
    expect(guest.frame()).toBeNull()
    expect(guest.reward()).toBe(generic)
    expect(guest.master()).toBe('Título Mestre do Passaporte: carimbe as 12 competições e ele é seu para sempre.')
  })

  it.each([1, 2, 3])('keeps the Passport frame that Season %i gave', async (season) => {
    const view = await band(seriesWith({ season, series: 'B', position: 3, zone: 'promotion' }))

    expect(await screen.findByText(`Prêmio: moldura Passaporte ${season}`)).toBeTruthy()
    const classes = [...(view.frame()?.classList ?? [])]
    expect(classes).toEqual(expect.arrayContaining(['is-passport-season-frame', 'is-passport-participant-frame']))
    expect(classes.filter((name) => name.includes('series'))).toEqual([])
    expect(view.reward()).toBe('Quem pontua na temporada ganha a moldura, na cor do lugar final. Ela aparece no seu card em toda sala e no ranking.')
  })

  it('tells what the stamps themselves give: the Mestre do Passaporte title', async () => {
    const free = await band(seriesWith({}))
    expect(free.master()).toBe(
      'Título Mestre do Passaporte: carimbe as 12 competições e ele é seu para sempre. '
      + 'Faltam 27 carimbos para o título, e 16 deles estão em competições de membro.',
    )
    cleanup()

    const member = await band(seriesWith({}), authValue({ paid: true }))
    expect(member.master()).toBe(
      'Título Mestre do Passaporte: carimbe as 12 competições e ele é seu para sempre. Faltam 27 carimbos para o título.',
    )
  })

  it('says the title is earned once the twelve competitions are stamped, with or without the Weekend League', async () => {
    const complete = passportRows().map((row) => (isPassportBonusCompetition(row.family)
      ? { ...row, normal_completed: true, encyclopedia_completed: true, stars_completed: true, completed: true, mastered: true }
      : row))
    expect(passportBonusRows(complete)).toHaveLength(12)
    expect(passportComplete(complete)).toBe(true)
    expect(passportComplete(passportRows())).toBe(false)
    expect(passportComplete([])).toBe(false)
    // One open bonus page keeps the title away, even with the weekend page full.
    expect(passportComplete(withWeekend([true, true, true], 3))).toBe(false)

    mockRpc(complete, seriesWith({}))
    const { container } = renderPassport(authValue())
    expect(await screen.findByText('36 de 60 carimbos')).toBeTruthy()
    expect([...container.querySelectorAll('.passport-prize-copy p')].at(-1)?.textContent)
      .toBe('Título Mestre do Passaporte: passaporte completo, ele é seu para sempre.')
  })

  // "Faltam 1 carimbos" was on screen with one stamp left, and "1 deles estão" with one of the open
  // stamps in a member competition.
  it.each([
    ['pt', {
      title: 'Título Mestre do Passaporte: carimbe as 12 competições e ele é seu para sempre.',
      one: 'Falta 1 carimbo para o título.',
      oneMember: 'Falta 1 carimbo para o título, e ele está em uma competição de membro.',
      oneOfThree: 'Faltam 3 carimbos para o título, e 1 deles está em uma competição de membro.',
      two: 'Faltam 2 carimbos para o título, e 2 deles estão em competições de membro.',
    }],
    ['en', {
      title: 'Passport Master title: stamp all 12 competitions and it is yours forever.',
      one: '1 stamp left for the title.',
      oneMember: '1 stamp left for the title, and it is in a member competition.',
      oneOfThree: '3 stamps left for the title, and 1 of them is in a member competition.',
      two: '2 stamps left for the title, and 2 of them are in member competitions.',
    }],
    ['es', {
      title: 'Título Maestro del Pasaporte: sella las 12 competiciones y es tuyo para siempre.',
      one: 'Falta 1 sello para el título.',
      oneMember: 'Falta 1 sello para el título, y está en una competición de miembro.',
      oneOfThree: 'Faltan 3 sellos para el título, y 1 de ellos está en una competición de miembro.',
      two: 'Faltan 2 sellos para el título, y 2 de ellos están en competiciones de miembro.',
    }],
  ] as const)('counts the stamps left for the title in the singular and in the plural (%s)', async (lang, copy) => {
    /** Every bonus page full, except the stamps left open on the given pages. */
    const rowsWithOpen = (open: Record<string, number>) => passportRows().map((row) => {
      if (!isPassportBonusCompetition(row.family)) return row
      const left = open[row.family] ?? 0
      return {
        ...row,
        normal_completed: left < 3,
        encyclopedia_completed: left < 2,
        stars_completed: left < 1,
        completed: left < 3,
        mastered: left === 0,
      }
    })
    const read = async (open: Record<string, number>, auth = authValue()) => {
      cleanup()
      setLang(lang)
      mockRpc(rowsWithOpen(open), seriesWith({}))
      const { container } = renderPassport(auth)
      const master = () => [...container.querySelectorAll('.passport-prize-copy p')].at(-1)?.textContent
      // The sentence about the stamps left comes with the passport answer.
      await vi.waitFor(() => expect(master()).not.toBe(copy.title))
      return master()
    }

    // The Copa do Mundo 2026 page is open to everyone; the Champions League one is member-only.
    expect(await read({ worldcup2026: 1 })).toBe(`${copy.title} ${copy.one}`)
    expect(await read({ champions: 1 })).toBe(`${copy.title} ${copy.oneMember}`)
    // A member reads no member half, with one stamp left or with many.
    expect(await read({ champions: 1 }, authValue({ paid: true }))).toBe(`${copy.title} ${copy.one}`)
    expect(await read({ worldcup2026: 2, champions: 1 })).toBe(`${copy.title} ${copy.oneOfThree}`)
    expect(await read({ champions: 2 })).toBe(`${copy.title} ${copy.two}`)
  })

  it('writes the reward in English and Spanish, with the division by number', async () => {
    setLang('en')
    mockRpc(passportRows(), seriesWith({ series: 'B', position: 3, zone: 'promotion' }))
    const english = renderPassport(authValue())
    expect(await screen.findByText('Reward: Division 2 frame')).toBeTruthy()
    expect([...english.container.querySelectorAll('.passport-prize-copy p')].map((item) => item.textContent)).toEqual([
      'Everyone who scores this season gets the frame of the Division they played in, according to the final place. '
      + 'It shows on your card in every room and on the Ranking. '
      + 'Today yours would be: Promoted · Division 2 · Season 6.',
      'Passport Master title: stamp all 12 competitions and it is yours forever. '
      + '27 stamps left for the title, and 16 of them are in member competitions.',
    ])
    cleanup()

    setLang('es')
    mockRpc(passportRows(), seriesWith({ series: 'D', position: null }))
    const spanish = renderPassport(authValue())
    expect(await screen.findByText('Premio: marco de la División 4')).toBeTruthy()
    expect([...spanish.container.querySelectorAll('.passport-prize-copy p')].map((item) => item.textContent)).toEqual([
      'Quien suma puntos en la temporada gana el marco de la División en la que jugó, según el lugar final. '
      + 'Aparece en tu tarjeta en cada sala y en el ranking. '
      + 'Con tus primeros puntos, el tuyo sería: Participante · División 4 · Temporada 6.',
      'Título Maestro del Pasaporte: sella las 12 competiciones y es tuyo para siempre. '
      + 'Faltan 27 sellos para el título, y 16 de ellos están en competiciones de miembro.',
    ])
    cleanup()

    mockRpc(passportRows(), seriesWith({ ready: false }))
    renderPassport(authValue())
    expect(await screen.findByText('Premio: marco de tu División')).toBeTruthy()
    cleanup()
    setLang('en')
    mockRpc(passportRows(), seriesWith({ ready: false }))
    renderPassport(authValue())
    expect(await screen.findByText('Reward: your Division frame')).toBeTruthy()
  })

  // The store apps rename the official competitions, and "Série B" is also the Brazilian second
  // division. The série of the Arena is the game's own name and has to stay as on the website.
  it('keeps the série of the Arena under the native competition names of the apps', async () => {
    const read = async (native: boolean) => {
      vi.resetModules()
      vi.stubEnv('VITE_NATIVE_APP', native ? '1' : '')
      const rows = passportRows()
      const series = seriesWith({ series: 'B', position: 3, zone: 'promotion' })
      // The hoisted mock belongs to the first module graph: each new graph gets its own.
      vi.doMock('../src/lib/supabase', () => ({
        getSupabase: async () => ({
          rpc: async (name: string) => ({
            data: name === 'multiplayer_passport_status' ? rows : name === 'multiplayer_series_table' ? series : [],
            error: null,
          }),
        }),
      }))
      await import('../src/nativeCompetitionBranding')
      const [i18n, auth, passport, { isNativeExperience }] = await Promise.all([
        import('../src/i18n'),
        import('../src/authContext'),
        import('../src/screens/Passport'),
        import('../src/native'),
      ])
      expect(isNativeExperience()).toBe(native)
      i18n.setLang('pt')
      const { container } = render(createElement(auth.AuthCtx.Provider, { value: authValue() }, createElement(passport.Passport, { onBack: noop })))
      await screen.findByText('Prêmio: moldura da Série B')
      const prize = container.querySelector('.passport-prize') as HTMLElement
      const texts = [
        prize.querySelector('.player-seat-frame-icon')?.getAttribute('aria-label'),
        ...[...prize.querySelectorAll('.passport-prize-title, .passport-prize-copy p')].map((item) => item.textContent),
      ]
      cleanup()
      return texts
    }

    try {
      const web = await read(false)
      const app = await read(true)
      expect(app).toEqual(web)
      expect(app.join(' ')).toContain('G4 · Série B · Temporada 6')
      expect(app.join(' ')).not.toMatch(/\dª Divisão/)
    } finally {
      vi.doUnmock('../src/lib/supabase')
      vi.unstubAllEnvs()
      vi.resetModules()
    }
  })
})

// The reward band is a grid whose children change with the account: a visitor has no frame preview
// (the season number comes with the série table), so the text opens the row and the unlock button
// lands in the middle column. The button is one line that cannot wrap. In a column that may shrink
// to nothing its label left the button, and the page scrolled sideways from 861 px up.
describe('Passport reward band · the one-line button keeps its width', () => {
  const stylesheets = ['../src/index.css', '../src/screens/Passport.css'].map((path) => readFileSync(resolve(__dirname, path), 'utf8'))
  // Both sides of every breakpoint of the screen, and the widths where the page scrolled.
  const widths = [320, 640, 641, 860, 861, 880, 963, 964, 1000, 1100, 1101, 1440]
  const tracksOf = (template: string) => template.match(/minmax\([^)]*\)|\S+/g) ?? []
  /** Whether a column grows to fit what it holds: any minimum that is not a fixed size. */
  const fitsItsContent = (track: string) => {
    const minimum = /^minmax\(\s*([^,]+),/.exec(track)?.[1].trim() ?? track
    return ['auto', 'min-content', 'max-content'].includes(minimum) || /^[\d.]+fr$/.test(minimum)
  }

  async function band(who: 'visitor' | 'free' | 'free before the série table') {
    if (who === 'free before the série table') {
      const rows = passportRows()
      mockedGetSupabase.mockResolvedValue({
        rpc: vi.fn(async (name: string) => (name === 'multiplayer_passport_status'
          ? { data: rows, error: null }
          : { data: null, error: { message: 'offline' } })),
      } as never)
    } else mockRpc()
    const { container } = renderPassport(who === 'visitor' ? authValue({ userId: null, isRegistered: false, displayName: null }) : authValue())
    if (who !== 'visitor') expect(await screen.findByText('9 de 60 carimbos')).toBeTruthy()
    if (who === 'free') await screen.findByText('Prêmio: moldura da Série B')
    return container.querySelector('.passport-prize') as HTMLElement
  }

  it.each([
    ['visitor', ['passport-prize-copy', 'passport-unlock']],
    ['free', ['passport-prize-frame', 'passport-prize-copy', 'passport-unlock']],
    ['free before the série table', ['passport-prize-copy', 'passport-unlock']],
  ] as const)('never puts the button of a %s in a column that can shrink below it', async (who, children) => {
    const prize = await band(who)
    expect([...prize.children].map((child) => children.find((name) => child.classList.contains(name)))).toEqual(children)
    const unlock = prize.querySelector('.passport-unlock') as HTMLElement

    for (const width of widths) {
      const resolver = createCssResolver(stylesheets, { width })
      const declared = (element: Element, property: string) => resolver.winners(element).get(property)?.value
      const tracks = tracksOf(declared(prize, 'grid-template-columns') ?? '')
      expect(tracks.length, `columns at ${width}px`).toBeGreaterThanOrEqual(2)
      const wraps = (declared(unlock, 'white-space') ?? 'normal') === 'normal'
      if (declared(unlock, 'grid-column') === '1 / -1') {
        // A row of its own, as wide as the band: the label has to be able to wrap there.
        expect(wraps, `button on its own row at ${width}px`).toBe(true)
        continue
      }
      // No child is placed by hand, so each one takes the next column of the first row.
      for (const child of prize.children) expect(declared(child, 'grid-column'), `placed by hand at ${width}px`).toBeUndefined()
      expect(prize.children.length, `children in one row at ${width}px`).toBeLessThanOrEqual(tracks.length)
      const column = tracks[[...prize.children].indexOf(unlock)]
      expect(wraps || fitsItsContent(column), `button column "${column}" at ${width}px`).toBe(true)
    }
  })

  it('still lets the text of the band shrink and wrap beside the button', async () => {
    const prize = await band('free')
    const copy = prize.querySelector('.passport-prize-copy') as HTMLElement
    for (const width of widths) {
      const resolver = createCssResolver(stylesheets, { width })
      const tracks = tracksOf(resolver.winners(prize).get('grid-template-columns')?.value ?? '')
      // A flexible column: it takes what the frame and the button leave.
      expect(tracks[[...prize.children].indexOf(copy)], `text column at ${width}px`).toMatch(/^(minmax\([^,]+, )?1fr\)?$/)
      expect(resolver.winners(copy).get('white-space')?.value ?? 'normal').toBe('normal')
    }
  })
})

// On a phone the text of the band ran beside the frame preview, in a column of 212 px at 360, and
// the band grew to 383 px there. Up to 640 px the band is a plain block: the frame floats at the
// left, the title and the text flow around it and take the whole band below it, and the button
// clears the frame.
describe('Passport reward band · on a phone the text flows around the frame', () => {
  const stylesheets = ['../src/index.css', '../src/screens/Passport.css'].map((path) => readFileSync(resolve(__dirname, path), 'utf8'))

  async function band(who: 'visitor' | 'free') {
    mockRpc()
    const { container } = renderPassport(who === 'visitor' ? authValue({ userId: null, isRegistered: false, displayName: null }) : authValue())
    if (who === 'free') await screen.findByText('Prêmio: moldura da Série B')
    const prize = container.querySelector('.passport-prize') as HTMLElement
    return {
      prize,
      frame: prize.querySelector('.passport-prize-frame'),
      copy: prize.querySelector('.passport-prize-copy') as HTMLElement,
      title: prize.querySelector('.passport-prize-title') as HTMLElement,
      unlock: prize.querySelector('.passport-unlock') as HTMLElement,
    }
  }

  it.each(['free', 'visitor'] as const)('lets the text of a %s flow around the frame up to 640 px', async (who) => {
    const view = await band(who)
    expect(view.frame === null).toBe(who === 'visitor')
    expect([...view.prize.children]).toEqual([view.frame, view.copy, view.unlock].filter(Boolean))

    for (const width of [320, 360, 390, 480, 640]) {
      const resolver = createCssResolver(stylesheets, { width })
      const declared = (element: Element, property: string) => resolver.winners(element).get(property)?.value
      expect(declared(view.prize, 'display'), `band at ${width}px`).toBe('block')
      if (view.frame) expect(declared(view.frame, 'float'), `frame at ${width}px`).toBe('left')
      // The copy is a plain block: its lines get shorter beside the float and take the whole band
      // below it. A box that makes its own formatting context would sit beside the frame instead.
      for (const property of ['display', 'float', 'overflow', 'contain']) {
        expect(declared(view.copy, property), `copy ${property} at ${width}px`).toBeUndefined()
      }
      expect(declared(view.unlock, 'display')).toBe('block')
      expect(declared(view.unlock, 'width')).toBe('100%')
      expect(declared(view.unlock, 'clear')).toBe('both')
    }

    // From 641 px the band keeps its grid, with the text in a column of its own.
    for (const width of [641, 860, 861, 1280]) {
      const resolver = createCssResolver(stylesheets, { width })
      const declared = (element: Element, property: string) => resolver.winners(element).get(property)?.value
      expect(declared(view.prize, 'display'), `band at ${width}px`).toBe('grid')
      if (view.frame) expect(declared(view.frame, 'float'), `frame at ${width}px`).toBeUndefined()
      expect(declared(view.unlock, 'clear')).toBeUndefined()
    }
  })

  it('balances a title of two lines, so the letter of the série is never alone on the second', async () => {
    const view = await band('free')
    for (const width of [320, 360, 1280]) {
      expect(createCssResolver(stylesheets, { width }).winners(view.title).get('text-wrap')?.value).toBe('balance')
    }
  })
})

// From season 7 the Passport counts miles (migration 0225, src/multiplayerPass.ts). The screen is in
// that mode when the server says the season counts miles; without that answer it follows the date.
describe('Passport of the miles (season 7 on)', () => {
  const visitor = () => authValue({ userId: null, isRegistered: false, displayName: null })
  const season7Series = () => ({ ...seriesPayload(), season_key: '2026-11-30', season_number: 7, season_ends_at: '2026-12-21T03:00:00+00:00' })
  /** One Normal room in each of these competitions, nothing else. */
  const playedOnce = (families: readonly string[]): MultiplayerPassportRow[] => passportRows().map((row) => {
    const played = families.includes(row.family)
    return {
      ...row,
      rooms_played: played ? 1 : 0,
      contribution_points: played ? 120 : 0,
      normal_completed: played,
      encyclopedia_completed: false,
      stars_completed: false,
      completed: played,
      mastered: false,
      season_key: '2026-11-30',
      season_ends_at: '2026-12-21T03:00:00Z',
    }
  })
  const FIVE = ['worldcup', 'worldcup2026', 'brasileirao', 'brasileirao_knockout', 'english']

  beforeEach(() => setPassNowForTests(Date.parse(SEASON_7_DAY)))

  it('shows the level, the level bar, the trail of 30 levels, the goals and the rule', async () => {
    mockRpc(playedOnce([...FIVE, 'bundesliga']), season7Series(), ACTIVE_PASS_ANSWER)

    const { container } = renderPassport(authValue())

    expect((await screen.findByRole('heading', { level: 1 })).textContent).toBe('Nível 16')
    await screen.findByText('6 de 60 carimbos')
    // The season card: 440 miles, level 16 starts at 440 and level 17 at 480.
    const card = container.querySelector('.passport-status-card') as HTMLElement
    expect(within(card).getByText('440 milhas')).toBeTruthy()
    expect(within(card).getByText('faltam 40 para o nível 17')).toBeTruthy()
    expect(within(card).getByText('Seus pontos da temporada estão valendo ×1,02.')).toBeTruthy()
    const bar = within(card).getByRole('progressbar', { name: 'Progresso para o nível 17' })
    expect(bar.getAttribute('aria-valuenow')).toBe('0')
    // The stamp bar of the old Passport is gone from the card.
    expect(within(card).queryByRole('progressbar', { name: 'Carimbos da temporada' })).toBeNull()

    // The lead explains the steps of the bonus, and no longer the ×1.10 of the 36 stamps.
    const lead = container.querySelector('.passport-lead')?.textContent ?? ''
    expect(lead).toContain('nível 10 ×1,02, nível 20 ×1,05 e nível 30 ×1,10')
    expect(lead).toContain('Competição nova vale mais')
    expect(lead.endsWith('A temporada vai até 20 de dez.')).toBe(true)
    expect(lead).not.toContain('Carimbe as')
    expect(container.textContent).not.toContain('fora do bônus')

    // The trail: three legs of ten levels, the first reached, 30 steps in all.
    const legs = [...container.querySelectorAll('.passport-leg')]
    expect(legs.map((leg) => leg.querySelector('.passport-leg-title')?.textContent)).toEqual([
      'Viajante · Nível 10', 'Explorador · Nível 20', 'Embaixador · Nível 30',
    ])
    expect(legs.map((leg) => leg.classList.contains('is-reached'))).toEqual([true, false, false])
    expect(legs.map((leg) => leg.querySelector('.passport-leg-state')?.textContent)).toEqual([
      '✓ conquistado', 'faltam 160 milhas', 'faltam 760 milhas',
    ])
    expect(legs.map((leg) => leg.querySelector('.passport-leg-prize')?.textContent)).toEqual([
      '×1,02 nos pontos da temporada e moldura Passaporte bronze',
      '×1,05 nos pontos da temporada e moldura Passaporte prata',
      '×1,10 nos pontos da temporada, moldura Passaporte ouro e título Mestre do Passaporte',
    ])
    expect(legs.map((leg) => leg.querySelector('.passport-leg-cost')?.textContent)).toEqual([
      'Níveis 1 a 10: 20 milhas cada · 200 no total',
      'Níveis 11 a 20: 40 milhas cada · 600 no total',
      'Níveis 21 a 30: 60 milhas cada · 1.200 no total',
    ])
    const steps = [...container.querySelectorAll('.passport-step')]
    expect(steps).toHaveLength(30)
    expect(steps.filter((step) => step.classList.contains('is-reached'))).toHaveLength(16)
    expect(steps.filter((step) => step.classList.contains('is-next')).map((step) => step.textContent)).toEqual(['17'])
    expect(steps.filter((step) => step.classList.contains('is-mark')).map((step) => step.textContent)).toEqual(['★', '★', '★'])
    // The frame of each mark is the Passport frame the closure gives for season 7.
    expect(legs.map((leg) => [...(leg.querySelector('.passport-leg-frame')?.classList ?? [])].filter((name) => name.startsWith('is-pass-')).sort())).toEqual([
      ['is-pass-bronze-frame', 'is-pass-level-frame'],
      ['is-pass-level-frame', 'is-pass-silver-frame'],
      ['is-pass-gold-frame', 'is-pass-level-frame'],
    ])

    // The week goal (reached) and the seal (5 of 12, with the names left).
    const [week, complete] = [...container.querySelectorAll('.passport-goal')] as HTMLElement[]
    expect(within(week).getByRole('heading').textContent).toBe('Meta da semana 1 de 3')
    expect(week.classList.contains('is-done')).toBe(true)
    expect(week.querySelector('.passport-goal-line')?.textContent).toBe('100/100 milhas: meta batida, +50 na conta.')
    expect(within(complete).getByRole('heading').textContent).toBe('Passaporte completo')
    expect(complete.classList.contains('is-done')).toBe(false)
    expect(complete.querySelector('.passport-goal-line')?.textContent)
      .toBe('5/12 competições. Jogue uma sala em cada uma e ganhe +150 milhas e o selo no seu perfil e no Ranking.')
    expect(within(complete).getByRole('progressbar', { name: 'Competições jogadas' }).getAttribute('aria-valuenow')).toBe('42')
    // In page order, the order of the pages below.
    const missing = MULTIPLAYER_PASSPORT_COMPETITIONS
      .filter((family) => (PASS_REQUIRED_FAMILIES as readonly string[]).includes(family) && !FIVE.includes(family))
      .map((family) => multiplayerCompetitionLabel(family))
    expect(missing).toHaveLength(7)
    expect(complete.querySelector('.passport-goal-missing')?.textContent)
      .toBe(`Faltam: ${missing.slice(0, -1).join(', ')} e ${missing[missing.length - 1]}.`)

    // The rule, with what the player took from each source.
    const rules = [...container.querySelectorAll('.passport-rule')]
    expect(rules.map((rule) => [rule.querySelector('.passport-rule-miles')?.textContent, rule.querySelector('.passport-rule-earned')?.textContent])).toEqual([
      ['+10', '90'], ['+10', '30'], ['+40', '240'], ['+10', '30'], ['+150', '0'], ['+50', '50'], ['+3', '0'],
    ])
    expect(rules[2].textContent).toContain('competição nova: a primeira sala da temporada em cada competição')
    expect(rules[4].textContent).toContain('Passaporte completo: jogue as 12 competições da lista')

    // The pages stay, under their own heading; a required page says it counts for the seal.
    expect(container.querySelectorAll('.passport-page')).toHaveLength(20)
    expect(page(container, 'euro').querySelector('.passport-page-number')?.textContent).toContain('vale o selo')
    expect(page(container, 'bundesliga').querySelector('.passport-page-number')?.textContent).not.toContain('selo')
    expect(page(container, 'weekend').querySelector('.passport-page-number')?.textContent).not.toContain('selo')

    // The title is the last level now.
    expect(screen.getByText('Título Mestre do Passaporte: chegue ao nível 30 do Passaporte e ele é seu para sempre. Faltam 760 milhas para o título.')).toBeTruthy()
    // The season reward is still the frame of the série.
    expect(screen.getByText('Prêmio: moldura da Série B')).toBeTruthy()
  })

  it('offers a new competition first, a required one that anyone creates, and then a new style', async () => {
    const rows = playedOnce(FIVE)
    // A free player: copadobrasil is the first required page with no room that anyone creates.
    expect(passportMilesNextPage(rows, PASS_REQUIRED_FAMILIES, FREE_VIEWER)).toEqual({ row: rows.find((row) => row.family === 'copadobrasil'), step: 'competition' })
    // A member takes the first required page in page order.
    const firstOpen = rows.find((row) => PASS_REQUIRED_FAMILIES.includes(row.family as never) && row.rooms_played === 0)
    expect(passportMilesNextPage(rows, PASS_REQUIRED_FAMILIES, MEMBER_VIEWER)).toEqual({ row: firstOpen, step: 'competition' })
    // The twelve required played: a competition outside the list still pays as a new one.
    const twelve = playedOnce([...PASS_REQUIRED_FAMILIES])
    expect(passportMilesMissingPages(twelve, PASS_REQUIRED_FAMILIES)).toEqual([])
    const outside = passportMilesNextPage(twelve, PASS_REQUIRED_FAMILIES, MEMBER_VIEWER)
    expect(outside?.step).toBe('competition')
    expect(PASS_REQUIRED_FAMILIES.includes(outside?.row.family as never)).toBe(false)
    // Every page played: a style left.
    const every = playedOnce(MULTIPLAYER_PASSPORT_COMPETITIONS)
    expect(passportMilesNextPage(every, PASS_REQUIRED_FAMILIES, MEMBER_VIEWER)).toEqual({ row: every[0], step: 'style' })
    // Every stamp: nothing to offer.
    const done = every.map((row) => ({ ...row, encyclopedia_completed: true, stars_completed: true, mastered: true }))
    expect(passportMilesNextPage(done, PASS_REQUIRED_FAMILIES, MEMBER_VIEWER)).toBeNull()

    mockRpc(rows, season7Series(), ACTIVE_PASS_ANSWER)
    const onMultiplayer = vi.fn()
    renderPassport(authValue(), { onMultiplayer })
    const next = await screen.findByRole('button', { name: `Competição nova: ${multiplayerCompetitionLabel('copadobrasil')} · +${PASS_RULES.competitionMiles} →` })
    fireEvent.click(next)
    expect(onMultiplayer).toHaveBeenCalledTimes(1)
    cleanup()

    mockRpc(every, season7Series(), { ...ACTIVE_PASS_ANSWER, required_played: 12, all_competitions: true, competitions: 20 })
    renderPassport(authValue({ paid: true }))
    expect(await screen.findByRole('button', { name: `Estilo novo: ${multiplayerCompetitionLabel(every[0].family as never)} · +${PASS_RULES.styleMiles} →` })).toBeTruthy()
  })

  // Season 7 itself: only a Patrono creates the rooms of the Copa Sudamericana and of the six
  // leagues (supabase/functions/_shared/multiplayerCreateLock.ts). The next step is one the account
  // starts alone; a page it does not create a room of comes last, as a seat in an open room.
  describe('the next step while only a Patrono creates some rooms', () => {
    const PATRON_ROOMS = ['bundesliga', 'seriea', 'ligue1', 'ligamx', 'argentina', 'mls', 'sudamericana']
    const families = (rows: readonly MultiplayerPassportRow[]) => rows.map((row) => row.family)
    const without = (...left: string[]) => MULTIPLAYER_PASSPORT_COMPETITIONS.filter((family) => !left.includes(family))
    /** Every stamp of these pages, and one Normal room in the others of `played`. */
    const rowsWith = (played: readonly string[], mastered: readonly string[] = []) => playedOnce(played).map((row) => (mastered.includes(row.family)
      ? { ...row, encyclopedia_completed: true, stars_completed: true, mastered: true }
      : row))
    const next = (rows: readonly MultiplayerPassportRow[], viewer: typeof FREE_VIEWER) => {
      const step = passportMilesNextPage(rows, PASS_REQUIRED_FAMILIES, viewer)
      return step && `${step.step}:${step.row.family}`
    }

    beforeEach(() => setMultiplayerCreateLockNowForTests(Date.parse(SEASON_7_DAY)))

    it('never names a member who is not a Patrono a room only a Patrono creates while another step is left', () => {
      // Every competition of the lock is closed to the member, and to nobody else of the membership.
      expect(MULTIPLAYER_PASSPORT_COMPETITIONS.filter((family) => passportPagePerk(family, MEMBER_VIEWER) !== null)).toEqual(PATRON_ROOMS)

      // No competition the seal asks for is one of them: a member creates the room of each.
      expect(PATRON_ROOMS.filter((family) => (PASS_REQUIRED_FAMILIES as readonly string[]).includes(family))).toEqual([])
      // The Libertadores is the next required competition in page order, for a member as for a
      // Patrono: the member creates its room.
      const five = playedOnce(FIVE)
      expect(families(five).indexOf('libertadores')).toBeLessThan(families(five).indexOf('euro'))
      expect(next(playedOnce([...FIVE, 'brasileirao2026', 'copadobrasil', 'champions']), MEMBER_VIEWER)).toBe('competition:libertadores')
      expect(next(playedOnce([...FIVE, 'brasileirao2026', 'copadobrasil', 'champions']), PATRON_VIEWER)).toBe('competition:libertadores')
      // The new competitions left are of the Patrono: the one outside them that the member starts
      // (the Weekend League has no creator, anyone enters its queue).
      const onlyLocked = playedOnce(without(...PATRON_ROOMS, 'weekend'))
      expect(next(onlyLocked, MEMBER_VIEWER)).toBe('competition:weekend')
      // The case of the QA: every competition played but the Serie A. A style of a page the member
      // creates, never "new competition: Serie A".
      const serieA = playedOnce(without('seriea'))
      expect(next(serieA, MEMBER_VIEWER)).toBe(`style:${MULTIPLAYER_PASSPORT_COMPETITIONS[0]}`)
      expect(next(serieA, PATRON_VIEWER)).toBe('competition:seriea')
      // A style left only on pages of the Patrono, and the Serie A unplayed: now the seat in an open
      // room, the new competition (it gives the most miles) before the style.
      const lockedLeft = rowsWith(without('seriea'), without(...PATRON_ROOMS))
      expect(next(lockedLeft, MEMBER_VIEWER)).toBe('competition:seriea')
      expect(next(rowsWith(MULTIPLAYER_PASSPORT_COMPETITIONS, without(...PATRON_ROOMS)), MEMBER_VIEWER)).toBe('style:bundesliga')
      // Nothing left at all.
      expect(next(rowsWith(MULTIPLAYER_PASSPORT_COMPETITIONS, MULTIPLAYER_PASSPORT_COMPETITIONS), MEMBER_VIEWER)).toBeNull()
    })

    it('names a free player what anyone creates first, then a member room to join, and a room of the Patrono last', () => {
      const free = ['worldcup', 'worldcup2026', 'brasileirao', 'brasileirao_knockout', 'copadobrasil', 'english', 'weekend']
      expect(MULTIPLAYER_PASSPORT_COMPETITIONS.filter((family) => passportPagePerk(family, FREE_VIEWER) === null)).toEqual(free)
      // Every page anyone creates is played: a style of one of them comes before a new competition
      // the free player cannot open.
      expect(next(playedOnce(free), FREE_VIEWER)).toBe('style:worldcup')
      // Those pages are complete: a required member competition, as a seat in an open room.
      expect(next(rowsWith(free, free), FREE_VIEWER)).toBe('competition:brasileirao2026')
      // The Libertadores is a member room like them: the required one comes before a room of the
      // Patrono, which is the step only when no other new competition is left.
      const member = ['brasileirao2026', 'champions', 'euro', 'copaamerica', 'clubworldcup']
      expect(passportPagePerk('libertadores', FREE_VIEWER)).toBe('member')
      expect(next(rowsWith([...free, ...member], free), FREE_VIEWER)).toBe('competition:libertadores')
      expect(next(rowsWith([...free, ...member, 'libertadores'], free), FREE_VIEWER)).toBe('competition:bundesliga')
    })

    it.each([
      ['pt', 'Estilo novo', 'entre numa sala aberta'],
      ['en', 'New style', 'join an open room'],
      ['es', 'Estilo nuevo', 'entra en una sala abierta'],
    ] as const)('shows the member the style it creates, and the open room only when nothing else is left, in %s', async (lang, style, join) => {
      setLang(lang)
      const serieA = multiplayerCompetitionLabel('seriea')
      const top = { ...ACTIVE_PASS_ANSWER, miles: 1290, level: 30, level_miles: 1200, next_level_miles: null, bonus: 1.1, required_played: 12, all_competitions: true, competitions: 19 }
      const member = () => authValue({ paid: true, patron: false })

      // The case of the QA (level 30, every competition played but the Serie A).
      mockRpc(playedOnce(without('seriea')), season7Series(), top)
      const onUpsell = vi.fn()
      const onMultiplayer = vi.fn()
      const first = renderPassport(member(), { onUpsell, onMultiplayer })
      const styleLabel = `${style}: ${multiplayerCompetitionLabel(MULTIPLAYER_PASSPORT_COMPETITIONS[0])} · +${ACTIVE_PASS_ANSWER.rules.style_miles} →`
      await waitFor(() => expect(first.container.querySelector('.passport-next')?.textContent).toBe(styleLabel))
      expect(first.container.querySelector('.passport-next')?.textContent).not.toContain(serieA)
      // The page of the Serie A carries the Patrono badge for this member.
      expect(page(first.container, 'seriea').classList.contains('is-patron-only')).toBe(true)
      expect(within(page(first.container, 'seriea')).getByRole('button').querySelector('.member-badge.is-patron')).toBeTruthy()
      expect(page(first.container, 'euro').classList.contains('is-patron-only')).toBe(false)
      expect(page(first.container, 'libertadores').classList.contains('is-patron-only')).toBe(false)
      cleanup()

      // Nothing the member creates is left: a seat in an open room, with a link to the lobby.
      mockRpc(rowsWith(without('seriea'), without(...PATRON_ROOMS)), season7Series(), top)
      const second = renderPassport(member(), { onUpsell, onMultiplayer })
      const joinLabel = `${serieA}: ${join} · +${ACTIVE_PASS_ANSWER.rules.competition_miles} →`
      const bar = await screen.findByRole('button', { name: joinLabel })
      expect(bar).toBe(second.container.querySelector('.passport-next'))
      expect(bar.classList.contains('is-locked')).toBe(false)
      expect(bar.querySelector('.member-badge')).toBeNull()
      fireEvent.click(bar)
      expect(onMultiplayer).toHaveBeenCalledTimes(1)
      expect(onUpsell).not.toHaveBeenCalled()
      cleanup()

      // A Patrono creates the room: the new competition, as before.
      mockRpc(playedOnce(without('seriea')), season7Series(), top)
      const third = renderPassport(authValue({ paid: true, patron: true }), { onUpsell, onMultiplayer })
      await waitFor(() => expect(third.container.querySelector('.passport-next')?.textContent).toContain(`: ${serieA} · +${ACTIVE_PASS_ANSWER.rules.competition_miles} →`))
      expect(third.container.querySelector('.passport-page.is-patron-only')).toBeNull()
    })
  })

  it('draws the seal and the last level when the player has them', async () => {
    const top = {
      ...ACTIVE_PASS_ANSWER,
      miles: 1500, level: 30, level_miles: 1200, next_level_miles: null, bonus: 1.1,
      week_miles: 60, week_goal_reached: false, week: 3,
      required_played: 12, all_competitions: true, competitions: 14,
      sources: { rooms: 400, days: 150, competitions: 560, styles: 140, complete: 150, weeks: 100, small_rooms: 0 },
    }
    mockRpc(playedOnce([...PASS_REQUIRED_FAMILIES]), season7Series(), top)

    const { container } = renderPassport(authValue())

    expect((await screen.findByRole('heading', { level: 1 })).textContent).toBe('Nível 30')
    const card = container.querySelector('.passport-status-card') as HTMLElement
    expect(within(card).getByText('nível máximo')).toBeTruthy()
    expect(within(card).getByRole('progressbar', { name: 'Último nível do Passaporte' }).getAttribute('aria-valuenow')).toBe('100')
    expect(within(card).getByText('Seus pontos da temporada estão valendo ×1,10.')).toBeTruthy()
    expect([...container.querySelectorAll('.passport-leg')].every((leg) => leg.classList.contains('is-reached'))).toBe(true)
    expect(container.querySelectorAll('.passport-step.is-reached')).toHaveLength(30)
    expect(container.querySelectorAll('.passport-step.is-next')).toHaveLength(0)

    const [week, complete] = [...container.querySelectorAll('.passport-goal')] as HTMLElement[]
    expect(week.querySelector('.passport-goal-line')?.textContent)
      .toBe('60/100 milhas. Faltam 40 para ganhar +50. A semana vai de segunda a domingo.')
    expect(within(week).getByRole('heading').textContent).toBe('Meta da semana 3 de 3')
    expect(within(complete).getByRole('heading').textContent).toBe('★ Passaporte completo')
    expect(complete.classList.contains('is-done')).toBe(true)
    expect(complete.querySelector('.passport-goal-line')?.textContent)
      .toBe('12/12 competições: +150 milhas e o selo no seu perfil e no Ranking.')
    expect(complete.querySelector('.passport-goal-missing')).toBeNull()
    expect(screen.getByText('Título Mestre do Passaporte: nível 30 alcançado, ele é seu para sempre.')).toBeTruthy()
  })

  // Migration 0265: past level 30 the Passport goes on to 60 with the miles the player already has,
  // with no bonus, frame or title of its own. A server before it (the test above) stops at 30.
  it.each([
    ['pt', 'Nível 38', '2.235 milhas', 'faltam 45 para o nível 39', 'Progresso para o nível 39', 'Nível 38 de 60', 'até o nível 60',
      'Só progresso do Passaporte: os pontos seguem ×1,10, sem bônus nem prêmio a mais', 'faltam 165 milhas',
      'Níveis 31 a 40: 120 milhas cada · 2.400 no total', 'nível 30 alcançado, ele é seu para sempre.'],
    ['en', 'Level 38', '2,235 miles', '45 to level 39', 'Progress to level 39', 'Level 38 of 60', 'up to level 60',
      'Passport progress only: your points stay ×1.10, with no extra bonus or prize', '165 miles left',
      'Levels 31 to 40: 120 miles each · 2,400 in total', 'level 30 reached, it is yours forever.'],
    ['es', 'Nivel 38', '2,235 millas', 'faltan 45 para el nivel 39', 'Progreso hacia el nivel 39', 'Nivel 38 de 60', 'hasta el nivel 60',
      'Solo progreso del Pasaporte: los puntos siguen ×1,10, sin bono ni premio extra', 'faltan 165 millas',
      'Niveles 31 a 40: 120 millas cada uno · 2,400 en total', 'nivel 30 alcanzado, es tuyo para siempre.'],
  ] as const)('goes on past level 30 with the miles the player has, in %s', async (lang, heading, miles, left, bar, note, lead, prize, legLeft, cost, title) => {
    setLang(lang)
    mockRpc(playedOnce([...PASS_REQUIRED_FAMILIES]), season7Series(), levelsPassAnswer(2235, { required_played: 12, all_competitions: true }))
    const { container } = renderPassport(authValue())

    expect((await screen.findByRole('heading', { level: 1 })).textContent).toBe(heading)
    const card = container.querySelector('.passport-status-card') as HTMLElement
    expect(within(card).getByText(miles)).toBeTruthy()
    expect(within(card).getByText(left)).toBeTruthy()
    expect(within(card).queryByText(/máximo|top level/)).toBeNull()
    // 2,235 miles: level 38 starts at 2,160 and 39 at 2,280.
    expect(within(card).getByRole('progressbar', { name: bar }).getAttribute('aria-valuenow')).toBe('63')
    // The bonus stays the one of level 30.
    expect(card.querySelector('.passport-miles-bonus')?.textContent).toMatch(/×1[,.]10/)

    const trail = container.querySelector('.passport-trail') as HTMLElement
    expect(trail.querySelector('.passport-section-note')?.textContent).toBe(note)
    const legs = [...trail.querySelectorAll('.passport-leg')]
    expect(legs).toHaveLength(6)
    expect(legs.map((leg) => leg.classList.contains('is-reached'))).toEqual([true, true, true, false, false, false])
    // The legs after 30 have no frame and no prize: progress only.
    const after = legs.slice(3)
    expect(after.every((leg) => leg.classList.contains('is-progress') && !leg.querySelector('.passport-leg-frame'))).toBe(true)
    expect(legs.slice(0, 3).every((leg) => leg.querySelector('.passport-leg-frame'))).toBe(true)
    expect(after.map((leg) => leg.querySelector('.passport-leg-prize')?.textContent)).toEqual([prize, prize, prize])
    expect(after[0].querySelector('.passport-leg-state')?.textContent).toBe(legLeft)
    expect(after[0].querySelector('.passport-leg-cost')?.textContent).toBe(cost)
    expect(container.querySelectorAll('.passport-step')).toHaveLength(60)
    expect(container.querySelectorAll('.passport-step.is-reached')).toHaveLength(38)
    expect([...container.querySelectorAll('.passport-step.is-next')].map((step) => step.textContent)).toEqual(['39'])
    expect(container.querySelector('.passport-lead')?.textContent).toContain(lead)
    // The title is the one of level 30, already reached.
    expect(container.querySelector('.passport-prize')?.textContent).toContain(title)
  })

  it('says top level only at level 60, with the miles above it', async () => {
    mockRpc(playedOnce([...PASS_REQUIRED_FAMILIES]), season7Series(), levelsPassAnswer(9000))
    const { container } = renderPassport(authValue())
    expect((await screen.findByRole('heading', { level: 1 })).textContent).toBe('Nível 60')
    const card = container.querySelector('.passport-status-card') as HTMLElement
    expect(within(card).getByText('9.000 milhas')).toBeTruthy()
    expect(within(card).getByText('nível máximo')).toBeTruthy()
    expect(within(card).getByRole('progressbar', { name: 'Último nível do Passaporte' }).getAttribute('aria-valuenow')).toBe('100')
    expect(container.querySelectorAll('.passport-step.is-reached')).toHaveLength(60)
    expect(container.querySelectorAll('.passport-step.is-next')).toHaveLength(0)
    expect([...container.querySelectorAll('.passport-leg')].every((leg) => leg.classList.contains('is-reached'))).toBe(true)
  })

  // The bar is full only with no mile left: 1 mile short of 50 or 60 it reads 99, on the mark it
  // starts again (50) or is the full bar of the last level (60).
  it.each([
    [4399, 'Nível 49', 'faltam 1 para o nível 50', 'Progresso para o nível 50', '99'],
    [4400, 'Nível 50', 'faltam 300 para o nível 51', 'Progresso para o nível 51', '0'],
    [7399, 'Nível 59', 'faltam 1 para o nível 60', 'Progresso para o nível 60', '99'],
    [7400, 'Nível 60', 'nível máximo', 'Último nível do Passaporte', '100'],
  ] as const)('fills the bar at %i miles only when no mile is left', async (miles, heading, left, bar, share) => {
    mockRpc(playedOnce([...PASS_REQUIRED_FAMILIES]), season7Series(), levelsPassAnswer(miles))
    const { container } = renderPassport(authValue())
    expect((await screen.findByRole('heading', { level: 1 })).textContent).toBe(heading)
    const card = container.querySelector('.passport-status-card') as HTMLElement
    expect(within(card).getByText(left)).toBeTruthy()
    const progress = within(card).getByRole('progressbar', { name: bar })
    expect(progress.getAttribute('aria-valuenow')).toBe(share)
    expect((progress.firstElementChild as HTMLElement).style.width).toBe(`${share}%`)
  })

  it('reads level 30 and its next level the same way at 1,200 miles', async () => {
    // Exactly at 1,200 the season is at its last level and the Passport goes on to 31.
    mockRpc(playedOnce([...PASS_REQUIRED_FAMILIES]), season7Series(), levelsPassAnswer(1200))
    const { container } = renderPassport(authValue())
    expect((await screen.findByRole('heading', { level: 1 })).textContent).toBe('Nível 30')
    const card = container.querySelector('.passport-status-card') as HTMLElement
    expect(within(card).getByText('faltam 120 para o nível 31')).toBeTruthy()
    expect(within(card).getByText('Seus pontos da temporada estão valendo ×1,10.')).toBeTruthy()
    cleanup()
    mockRpc(playedOnce([...PASS_REQUIRED_FAMILIES]), season7Series(), levelsPassAnswer(1199))
    const before = renderPassport(authValue())
    expect((await screen.findByRole('heading', { level: 1 })).textContent).toBe('Nível 29')
    const beforeCard = before.container.querySelector('.passport-status-card') as HTMLElement
    expect(within(beforeCard).getByText('faltam 1 para o nível 30')).toBeTruthy()
    expect(within(beforeCard).getByText('Seus pontos da temporada estão valendo ×1,05.')).toBeTruthy()
  })

  describe('the Libertadores in the seal: a competition a member creates the room of', () => {
    /** The moment the screen reads the lock at (the copy of the lock the screen imported). */
    const lockAt = (moment: string) => setMultiplayerCreateLockNowForTests(Date.parse(moment))
    async function seal(pass: unknown = ACTIVE_PASS_ANSWER, auth = authValue()) {
      mockRpc(playedOnce(FIVE), season7Series(), pass)
      const view = renderPassport(auth)
      await screen.findByRole('heading', { level: 1 })
      await waitFor(() => expect(view.container.querySelector('.passport-goals')).not.toBeNull())
      const complete = [...view.container.querySelectorAll('.passport-goal')][1] as HTMLElement
      return { ...view, complete }
    }

    it('asks for no competition whose room only a Patrono creates, at any moment of the launch', () => {
      expect(PASS_REQUIRED_FAMILIES).toContain('libertadores')
      for (const moment of [SEASON_7_EVE, SEASON_7_DAY, SEASON_8_DAY]) {
        for (const family of PASS_REQUIRED_FAMILIES) {
          expect(multiplayerCreateMissingTier(family, MEMBER_VIEWER, Date.parse(moment)), `${moment}/${family}`).toBeNull()
        }
      }
    })

    it.each(['pt', 'en', 'es'] as const)('says nothing in %s about a room opened by a Patrono: the rule, then the competitions left', async (lang) => {
      setLang(lang)
      for (const moment of [SEASON_7_EVE, SEASON_7_DAY, SEASON_8_DAY]) {
        lockAt(moment)
        for (const auth of [authValue(), authValue({ paid: true }), authValue({ paid: true, patron: true })]) {
          const { complete, unmount } = await seal(ACTIVE_PASS_ANSWER, auth)
          const lines = [...complete.querySelectorAll('p')]
          expect(lines.map((line) => line.className), moment).toEqual(['passport-goal-line', 'passport-goal-missing'])
          expect(complete.textContent, moment).not.toMatch(/Patrono|Patron/)
          // The Libertadores is still one of the competitions left.
          expect(complete.querySelector('.passport-goal-missing')?.textContent, moment).toContain('Libertadores')
          unmount()
        }
      }
    })
  })

  it('reads the numbers of the rule from the server, not from the bundle', async () => {
    const rules = { ...ACTIVE_PASS_ANSWER.rules, competition_miles: 55, complete_miles: 222, week_goal: 120, week_bonus: 70 }
    mockRpc(playedOnce(FIVE), season7Series(), { ...ACTIVE_PASS_ANSWER, rules, week_miles: 90, week_goal_reached: false })

    const { container } = renderPassport(authValue())

    await screen.findByRole('button', { name: `Competição nova: ${multiplayerCompetitionLabel('copadobrasil')} · +55 →` })
    expect([...container.querySelectorAll('.passport-rule-miles')].map((item) => item.textContent)).toEqual(['+10', '+10', '+55', '+10', '+222', '+70', '+3'])
    expect(container.querySelector('.passport-goal-line')?.textContent)
      .toBe('90/120 milhas. Faltam 30 para ganhar +70. A semana vai de segunda a domingo.')
  })

  it('keeps the Passport of the stamps when the server says the season has no miles', async () => {
    // The date is past the start, but the server is the one that knows the season.
    mockRpc(passportRows(), seriesPayload(), INACTIVE_PASS_ANSWER)

    const { container } = renderPassport(authValue())

    expect(await screen.findByText('9 de 60 carimbos')).toBeTruthy()
    await screen.findByText('Prêmio: moldura da Série B')
    await vi.waitFor(() => expect(container.querySelector('.passport-trail')).toBeNull())
    expect(container.querySelector('.passport-rules')).toBeNull()
    expect(container.querySelector('.passport-lead')?.textContent).toContain('recebem ×1,10')
    expect(within(container.querySelector('.passport-status-card') as HTMLElement).getByRole('progressbar', { name: 'Carimbos da temporada' })).toBeTruthy()
    expect(page(container, 'bundesliga').querySelector('.passport-page-number')?.textContent).toContain('fora do bônus')
  })

  it('follows the date without the answer of the server: a visitor and a failed read', async () => {
    // A visitor on a day of season 7: the trail and the rule, no number of a player.
    mockRpc()
    const guest = renderPassport(visitor())
    expect(guest.container.querySelectorAll('.passport-leg')).toHaveLength(3)
    expect([...guest.container.querySelectorAll('.passport-leg-state')].map((item) => item.textContent)).toEqual(['200 milhas', '600 milhas', '1.200 milhas'])
    expect(guest.container.querySelectorAll('.passport-step.is-reached, .passport-step.is-next')).toHaveLength(0)
    expect(guest.container.querySelector('.passport-goals')).toBeNull()
    expect(guest.container.querySelectorAll('.passport-rule')).toHaveLength(7)
    expect(guest.container.querySelector('.passport-rule-earned')).toBeNull()
    expect(guest.container.querySelector('.passport-status-card')).toBeNull()
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Seu passaporte')
    expect(guest.container.querySelector('.passport-lead')?.textContent).toContain('nível 10 ×1,02, nível 20 ×1,05 e nível 30 ×1,10')
    expect(screen.getByRole('button', { name: 'Entre para abrir seu passaporte' })).toBeTruthy()
    // No frame preview on the legs without the season number.
    expect(guest.container.querySelector('.passport-leg-frame')).toBeNull()
    cleanup()

    // A player whose miles read failed: the trail without numbers, the pages with their stamps.
    mockRpc(playedOnce(FIVE), season7Series())
    const failed = renderPassport(authValue())
    await screen.findByText('5 de 60 carimbos')
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Seu passaporte')
    expect(failed.container.querySelectorAll('.passport-leg')).toHaveLength(3)
    expect(failed.container.querySelector('.passport-goals')).toBeNull()
    expect(failed.container.querySelector('.passport-rule-earned')).toBeNull()
    cleanup()

    // The eve of season 7: the Passport of the stamps for both.
    setPassNowForTests(Date.parse(SEASON_7_EVE))
    mockRpc()
    const before = renderPassport(visitor())
    expect(before.container.querySelector('.passport-trail')).toBeNull()
    expect(before.container.querySelector('.passport-lead')?.textContent).toContain('recebem ×1,10')
  })

  it.each([
    ['en', 'Level 16', 'Traveler · Level 10', '160 miles left', 'Week 1 of 3 goal', 'Passport complete', 'How to earn miles', 'New competition: '],
    ['es', 'Nivel 16', 'Viajero · Nivel 10', 'faltan 160 millas', 'Meta de la semana 1 de 3', 'Pasaporte completo', 'Cómo ganar millas', 'Competición nueva: '],
  ] as const)('writes the miles in %s', async (lang, title, leg, left, week, seal, rules, next) => {
    setLang(lang)
    mockRpc(playedOnce(FIVE), season7Series(), ACTIVE_PASS_ANSWER)

    const { container } = renderPassport(authValue())

    expect((await screen.findByRole('heading', { level: 1 })).textContent).toBe(title)
    expect(container.querySelector('.passport-leg-title')?.textContent).toBe(leg)
    expect(container.querySelectorAll('.passport-leg-state')[1]?.textContent).toBe(left)
    const goals = [...container.querySelectorAll('.passport-goal-title')].map((item) => item.textContent)
    expect(goals).toEqual([week, seal])
    expect(screen.getByRole('heading', { name: rules })).toBeTruthy()
    expect((await screen.findByRole('button', { name: new RegExp(`^${next}`) })).textContent).toContain(`+${PASS_RULES.competitionMiles}`)
    expect(container.querySelector('.passport-lead')?.textContent).toContain(lang === 'en' ? 'level 10 ×1.02, level 20 ×1.05 and level 30 ×1.10' : 'nivel 10 ×1,02, nivel 20 ×1,05 y nivel 30 ×1,10')
  })

  it('stacks the trail and the goals on a phone and keeps the ten steps of a leg in one row', async () => {
    const stylesheets = ['../src/index.css', '../src/screens/Passport.css'].map((path) => readFileSync(resolve(__dirname, path), 'utf8'))
    mockRpc(playedOnce(FIVE), season7Series(), ACTIVE_PASS_ANSWER)
    const { container } = renderPassport(authValue())
    await screen.findByText('440 milhas')
    const legs = container.querySelector('.passport-trail-legs') as HTMLElement
    const goals = container.querySelector('.passport-goals') as HTMLElement
    const steps = container.querySelector('.passport-leg-steps') as HTMLElement
    const columns = (element: Element, width: number) => createCssResolver(stylesheets, { width }).winners(element).get('grid-template-columns')?.value
    for (const width of [320, 360, 390, 640, 860]) {
      expect(columns(legs, width), `legs at ${width}px`).toBe('minmax(0, 1fr)')
      expect(columns(steps, width), `steps at ${width}px`).toBe('repeat(10, minmax(0, 1fr))')
    }
    for (const width of [861, 1280]) expect(columns(legs, width), `legs at ${width}px`).toBe('repeat(3, minmax(0, 1fr))')
    for (const width of [320, 640]) expect(columns(goals, width), `goals at ${width}px`).toBe('minmax(0, 1fr)')
    for (const width of [641, 1280]) expect(columns(goals, width), `goals at ${width}px`).toBe('repeat(2, minmax(0, 1fr))')
  })
})
