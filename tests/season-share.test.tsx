// @vitest-environment jsdom
//
// The primary share button of the final paper. It reads "Desafiar um amigo" after a title or a
// perfect run and "Manda pra quem acha que faz melhor" after a loss. A touch device opens the share
// sheet, a computer copies the text and shows "Copiado" for two seconds. Both paths send the one
// share text, so the challenge link (short when it exists) is the same everywhere.
import './dom-setup'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, waitFor, within } from '@testing-library/react'
import { createElement } from 'react'

const shareHarness = vi.hoisted(() => ({
  createShortLink: vi.fn(),
  buildHeadlineCard: vi.fn(),
  patronCallAvailable: vi.fn(() => false),
}))

// No backend in tests: the short link comes from this double. The card double skips the canvas,
// which jsdom does not have.
vi.mock('../src/share', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/share')>()),
  createShortLink: shareHarness.createShortLink,
  buildHeadlineCard: shareHarness.buildHeadlineCard,
}))

// jsdom has no billing rail, so the Patrono tier sells to nobody here. The tests of the Patrono
// print turn the sale on to see the call beside the lock.
vi.mock('../src/patronOffer', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/patronOffer')>()),
  patronCallAvailable: shareHarness.patronCallAvailable,
}))

import { Season } from '../src/screens/Season'
import { AuthCtx, type AuthValue } from '../src/authContext'
import { splitPots, type PickedPlayer } from '../src/engine/draft'
import { createSeason, seasonTrophyCount, userRecord, type SeasonState, type UserMatch } from '../src/engine/season'
import { squadToTeam, xiEntries } from '../src/engine/team'
import { mulberry32, shuffle, type Rng } from '../src/engine/rng'
import { MODE_CONFIG, sortTable, type League, type Mode } from '../src/engine/sim'
import { setLang, type Lang } from '../src/i18n'
import { countShortLinkRequest } from '../src/shortLinkBudget'
import { loadDailyPlayed, loadDailyStreak } from '../src/persistence'
import { loadCareer, loadRecords, RECORDS_CHANGED, saveRecord, withoutRecount } from '../src/records'
import type { Squad } from '../src/data/types'
import type { HeadlineCard } from '../src/share'
import type { GameConfig } from '../src/screens/Home'
import { HEADLINE_CARD_PROFILE_WAIT_MS } from '../src/useHeadlineCardOnDemand'
import { buildUser, draftXI, fieldFor, playLeaguePhaseRound, POOLS, runSeason, startSeason } from './harness'
import { recordHeadlineCardCanvas } from './headline-card-canvas'

const SEED = 731
// The short links this device asked for (src/shortLinkBudget.ts).
const REQUESTS_KEY = '38-0:short-link-requests:v1'
const SHORT_LINK = { id: 'x7k2m9p', url: 'https://38zero.com.br/d/x7k2m9p' }
// The two prints of the headline card (HeadlineCardPrint in src/share.ts).
const STANDARD_PRINT = { patron: false }
const PATRON_PRINT = { patron: true }
const noop = () => {}

type Result = 'perfect' | 'title' | 'out'

// A finished Premier League run. A win alone is the perfect run; a win and a loss is a plain title;
// a lost final is the elimination.
function finishedSeason(result: Result) {
  const pool = POOLS.english()
  const rng = mulberry32(SEED)
  const xi = draftXI(pool, rng).map((entry) => ({ ...entry, overall: 99 }))
  const need = MODE_CONFIG.roundRobin.teams - 1
  const opponents = fieldFor('roundRobin', splitPots(pool).map((pot) => shuffle(pot, rng)), need)
    .slice(0, need)
    .map((squad) => ({ team: squadToTeam(squad), xi: xiEntries(squad) }))
  const season = createSeason('roundRobin', 'english', buildUser(xi), xi, opponents, rng)
  const scorer = xi[0].name
  const win: UserMatch = {
    opponent: 1,
    home: true,
    score: { homeGoals: 3, awayGoals: 0 },
    scorers: [scorer],
    oppScorers: [],
    events: [{ minute: 12, team: 'user', scorer }],
    label: 'Rodada 1',
  }
  const loss: UserMatch = {
    opponent: 2,
    home: true,
    score: { homeGoals: 0, awayGoals: 2 },
    scorers: [],
    oppScorers: ['Rival', 'Rival'],
    events: [{ minute: 30, team: 'opp', scorer: 'Rival' }, { minute: 70, team: 'opp', scorer: 'Rival' }],
    label: result === 'out' ? 'Final' : 'Rodada 2',
  }
  season.phase = result === 'out' ? 'eliminated' : 'champion'
  season.history = result === 'perfect' ? [win] : [win, loss]
  season.goals = { [`${season.userIndex}|${scorer}`]: 1 }
  return { season, rng }
}

// The account of the player and the way to the plans page: a visitor with no way there by default.
interface Viewer {
  auth?: AuthValue
  onUpsell?: (surface: string) => void
}

function renderSeason(result: Result, over: Partial<GameConfig> = {}, viewer: Viewer = {}) {
  const { season, rng } = finishedSeason(result)
  return renderFinished(season, rng, over, viewer)
}

function paperConfig(season: SeasonState, over: Partial<GameConfig>): GameConfig {
  return {
    league: season.league,
    mode: season.mode,
    formationId: '4-3-3',
    style: 'balanced',
    teamName: 'TEST XI',
    encyclopedia: false,
    manager: false,
    stars: false,
    seed: SEED,
    ...over,
  }
}

// The final paper, with or without a share button.
function renderPaper(season: SeasonState, rng: Rng, over: Partial<GameConfig> = {}, props: { onUpsell?: (surface?: string) => void } = {}) {
  const config = paperConfig(season, over)
  return render(createElement(Season, {
    season,
    config,
    picks: [] as PickedPlayer[],
    teamName: config.teamName,
    encyclopedia: false,
    rng,
    onChange: noop,
    onHome: noop,
    onRematch: noop,
    ...props,
  }))
}

function renderFinished(season: SeasonState, rng: Rng, over: Partial<GameConfig> = {}, viewer: Viewer = {}) {
  const config = paperConfig(season, over)
  const tree = (account: AuthValue | undefined) => {
    const paper = createElement(Season, {
      season,
      config,
      picks: [] as PickedPlayer[],
      teamName: config.teamName,
      encyclopedia: false,
      rng,
      onChange: noop,
      onHome: noop,
      onRematch: noop,
      onUpsell: viewer.onUpsell,
    })
    return account ? createElement(AuthCtx.Provider, { value: account }, paper) : paper
  }
  const view = render(tree(viewer.auth))
  const button = view.container.querySelector<HTMLButtonElement>('.final-actions .share-primary')
  if (!button) throw new Error('the final paper has no primary share button')
  // The same screen for another state of the account: the profile lands, or the tier changes.
  const signIn = (account: AuthValue) => view.rerender(tree(account))
  return { view, button, signIn }
}

// The visible label: the span that aria-hidden does not hide.
const visibleLabel = (button: HTMLElement) =>
  button.querySelector('span:not([aria-hidden="true"])')?.textContent

function eventParams(gtag: ReturnType<typeof vi.fn>, name: string) {
  return gtag.mock.calls.filter((call) => call[1] === name).map((call) => call[2] as Record<string, unknown>)
}

function pointer(coarse: boolean) {
  return vi.spyOn(window, 'matchMedia').mockImplementation((query: string) => ({
    matches: coarse && query === '(pointer: coarse)',
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  }))
}

let gtag: ReturnType<typeof vi.fn>
let writeText: ReturnType<typeof vi.fn>

beforeEach(() => {
  setLang('pt')
  history.replaceState(null, '', '/')
  countShortLinkRequest('a write that works ends the list kept in memory')
  localStorage.removeItem(REQUESTS_KEY)
  shareHarness.createShortLink.mockReset().mockResolvedValue(SHORT_LINK)
  shareHarness.buildHeadlineCard.mockReset().mockImplementation(async () => new Blob(['card'], { type: 'image/png' }))
  shareHarness.patronCallAvailable.mockReset().mockReturnValue(false)
  gtag = vi.fn()
  ;(window as unknown as { gtag?: unknown }).gtag = gtag
  writeText = vi.fn(async () => {})
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  delete (window as unknown as { gtag?: unknown }).gtag
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined })
  Object.defineProperty(navigator, 'share', { configurable: true, value: undefined })
  Object.defineProperty(navigator, 'canShare', { configurable: true, value: undefined })
  setLang('pt')
})

describe('primary share button label', () => {
  it.each([
    ['perfect', 'Desafiar um amigo'],
    ['title', 'Desafiar um amigo'],
    ['out', 'Manda pra quem acha que faz melhor'],
  ] as const)('reads the %s label', (result, label) => {
    const { button } = renderSeason(result)
    expect(visibleLabel(button)).toBe(`⚔️ ${label}`)
    // It leads the actions: the first button of the action bar.
    expect(button.parentElement?.firstElementChild).toBe(button)
  })

  it('follows the language', () => {
    setLang('en')
    expect(visibleLabel(renderSeason('title').button)).toBe('⚔️ Challenge a friend')
    setLang('es')
    expect(visibleLabel(renderSeason('out').button)).toBe('⚔️ Mándalo a quien crea que lo hace mejor')
  })

  it('keeps the social share buttons below it', () => {
    const { button, view } = renderSeason('title')
    const socials = view.container.querySelector('.final-actions .share-socials')
    expect(socials?.querySelector('.social-wa')).toBeTruthy()
    expect(button.compareDocumentPosition(socials!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })
})

describe('primary share button on a computer', () => {
  it('copies the text with the short link and shows "Copiado" for two seconds', async () => {
    const { button } = renderSeason('title')
    await waitFor(() => expect(shareHarness.createShortLink).toHaveBeenCalledTimes(1))
    // The card is built again once the short link exists: its footer bar prints the link.
    await waitFor(() => expect(shareHarness.buildHeadlineCard).toHaveBeenLastCalledWith(expect.objectContaining({ linkId: 'x7k2m9p' }), STANDARD_PRINT))
    expect(shareHarness.buildHeadlineCard.mock.calls[0][0].linkId).toBeUndefined()

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    fireEvent.click(button)
    // The write runs inside the click: nothing awaits before it.
    expect(writeText).toHaveBeenCalledTimes(1)
    await act(async () => {})

    const text = writeText.mock.calls[0][0] as string
    expect(text).toBe([
      '38-0 — PREMIER LEAGUE',
      'TEST XI: É CAMPEÃO! · 1V 0E 1D',
      'Bate essa? https://38zero.com.br/d/x7k2m9p',
    ].join('\n'))
    expect(visibleLabel(button)).toBe('✔ Copiado')

    act(() => { vi.advanceTimersByTime(1_999) })
    expect(visibleLabel(button)).toBe('✔ Copiado')
    act(() => { vi.advanceTimersByTime(1) })
    expect(visibleLabel(button)).toBe('⚔️ Desafiar um amigo')

    expect(eventParams(gtag, 'share_primary_clicked')).toEqual([
      expect.objectContaining({ mode: 'premier-league', outcome: 'title', share_method: 'copy', link_id: 'x7k2m9p' }),
    ])
    expect(eventParams(gtag, 'share_copy_clicked')).toEqual([
      expect.objectContaining({ share_method: 'copy', surface: 'primary', link_id: 'x7k2m9p' }),
    ])
    expect(eventParams(gtag, 'share_native_clicked')).toEqual([])
  })

  it('copies the long challenge link when the short link fails', async () => {
    shareHarness.createShortLink.mockResolvedValue(null)
    const { button } = renderSeason('out')
    await waitFor(() => expect(shareHarness.createShortLink).toHaveBeenCalledTimes(1))

    await act(async () => { fireEvent.click(button) })

    const lines = (writeText.mock.calls[0][0] as string).split('\n')
    expect(lines[2]).toMatch(/^Bate essa\? http:\/\/localhost(:\d+)?\/\?desafio=[\w-]+$/)
    expect(visibleLabel(button)).toBe('✔ Copiado')
    const [primary] = eventParams(gtag, 'share_primary_clicked')
    expect(primary).toMatchObject({ outcome: 'out', share_method: 'copy' })
    expect(primary).not.toHaveProperty('link_id')
  })

  it('keeps the Daily text: no challenge link, the day number and the site', async () => {
    const { button } = renderSeason('perfect', { daily: 25 })
    await act(async () => { fireEvent.click(button) })

    expect(shareHarness.createShortLink).not.toHaveBeenCalled()
    expect(writeText.mock.calls[0][0]).toBe([
      '38-0 — DESAFIO DO DIA #25 · PREMIER LEAGUE',
      'TEST XI: PERFEITO! 38-0 · 1V 0E 0D',
      'Joga o Desafio do Dia #25 e tenta me bater: 38zero.com.br',
    ].join('\n'))
    expect(eventParams(gtag, 'share_primary_clicked')).toEqual([
      expect.objectContaining({ outcome: 'perfect', share_method: 'copy', daily_id: 25 }),
    ])
  })
})

describe('primary share button on a touch device', () => {
  it('opens the share sheet with the card and the text with the short link', async () => {
    pointer(true)
    const share = vi.fn(async () => {})
    Object.defineProperty(navigator, 'share', { configurable: true, value: share })
    Object.defineProperty(navigator, 'canShare', { configurable: true, value: vi.fn(() => true) })
    const { button } = renderSeason('perfect')
    await waitFor(() => expect(shareHarness.buildHeadlineCard).toHaveBeenLastCalledWith(expect.objectContaining({ linkId: 'x7k2m9p' }), STANDARD_PRINT))
    await act(async () => {}) // the rebuilt card reaches the state

    await act(async () => { fireEvent.click(button) })

    expect(share).toHaveBeenCalledTimes(1)
    const payload = (share.mock.calls[0] as unknown[])[0] as ShareData
    expect(payload.text?.split('\n')[2]).toBe('Bate essa? https://38zero.com.br/d/x7k2m9p')
    expect(payload.files?.[0].name).toBe('38-0-manchete.png')
    expect(writeText).not.toHaveBeenCalled()
    expect(eventParams(gtag, 'share_primary_clicked')).toEqual([
      expect.objectContaining({ outcome: 'perfect', share_method: 'native', link_id: 'x7k2m9p' }),
    ])
    expect(eventParams(gtag, 'share_native_clicked')).toEqual([
      expect.objectContaining({ share_method: 'native', surface: 'primary', link_id: 'x7k2m9p' }),
    ])
  })

  it('shares the text alone when the browser cannot share the card file', async () => {
    pointer(true)
    const share = vi.fn(async () => {})
    Object.defineProperty(navigator, 'share', { configurable: true, value: share })
    Object.defineProperty(navigator, 'canShare', { configurable: true, value: vi.fn((data: ShareData) => !data.files) })
    const { button } = renderSeason('out')
    await waitFor(() => expect(shareHarness.createShortLink).toHaveBeenCalledTimes(1))
    await act(async () => {})

    fireEvent.click(button)
    // iOS Safari opens the share sheet only inside the tap.
    expect(share).toHaveBeenCalledTimes(1)
    await act(async () => {})

    const payload = (share.mock.calls[0] as unknown[])[0] as ShareData
    expect(payload.files).toBeUndefined()
    expect(payload.text?.split('\n')[2]).toBe('Bate essa? https://38zero.com.br/d/x7k2m9p')
    expect(eventParams(gtag, 'share_primary_clicked')).toEqual([
      expect.objectContaining({ outcome: 'out', share_method: 'native' }),
    ])
  })

  it('copies the text inside the tap when the device has no share sheet', async () => {
    pointer(true)
    const { button } = renderSeason('title')
    await waitFor(() => expect(shareHarness.createShortLink).toHaveBeenCalledTimes(1))
    await act(async () => {})

    fireEvent.click(button)
    // WebKit refuses a clipboard write after an await, so the write must run inside the tap.
    expect(writeText).toHaveBeenCalledTimes(1)
    await act(async () => {})

    expect(writeText.mock.calls[0][0]).toMatch(/\nBate essa\? https:\/\/38zero\.com\.br\/d\/x7k2m9p$/)
    expect(visibleLabel(button)).toBe('✔ Copiado')
    expect(eventParams(gtag, 'share_primary_clicked')).toEqual([
      expect.objectContaining({ outcome: 'title', share_method: 'copy' }),
    ])
  })
})

// The server limits the short links of a device in 24 hours. While the device asked for few, the final
// paper asks when the campaign ends; past that, when the player goes for a share button. No share
// waits for the link.
describe('when the short link is asked for', () => {
  const LINK_LINE = /\nBate essa\? https:\/\/38zero\.com\.br\/d\/x7k2m9p$/
  const LONG_LINK_LINE = /\nBate essa\? http:\/\/localhost(:\d+)?\/\?desafio=[\w-]+$/
  const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 30)) })
  const asked = () => shareHarness.createShortLink.mock.calls.length
  const action = (container: HTMLElement, name: string) =>
    within(container.querySelector<HTMLElement>('.final-actions')!).getByRole('button', { name })

  function phone() {
    const share = vi.fn<(data: ShareData) => Promise<void>>(async () => {})
    pointer(true)
    Object.defineProperty(navigator, 'share', { configurable: true, value: share })
    Object.defineProperty(navigator, 'canShare', { configurable: true, value: vi.fn(() => true) })
    return share
  }

  // An answer of the server the test releases.
  function heldLink() {
    let release!: (link: typeof SHORT_LINK | null) => void
    shareHarness.createShortLink.mockReturnValue(new Promise((done) => { release = done }))
    return (link: typeof SHORT_LINK | null = SHORT_LINK) => act(async () => { release(link) })
  }

  // The mouse of the player moves onto a button.
  const moveMouseTo = (button: HTMLElement) => {
    fireEvent.pointerEnter(button, { pointerType: 'mouse' })
    fireEvent.pointerMove(button, { pointerType: 'mouse', movementX: 0, movementY: -2 })
  }
  const aimAtShare = () => moveMouseTo(document.querySelector<HTMLElement>('.final-actions .share-primary')!)

  // One mounted screen that goes from one state, campaign or account to the next.
  function screen(first: SeasonState, rng: Rng, over: Partial<GameConfig> = {}, account?: AuthValue) {
    const tree = (season: SeasonState, config: GameConfig, auth?: AuthValue) => {
      const paper = createElement(Season, {
        season, config, picks: [] as PickedPlayer[], teamName: config.teamName, encyclopedia: false, rng,
        onChange: noop, onHome: noop, onRematch: noop,
      })
      return auth ? createElement(AuthCtx.Provider, { value: auth }, paper) : paper
    }
    const view = render(tree(first, paperConfig(first, over), account))
    return {
      view,
      show: (season: SeasonState, next: Partial<GameConfig> = {}, auth?: AuthValue) =>
        view.rerender(tree(season, paperConfig(season, next), auth)),
    }
  }

  // Campaigns of this device that asked for their link `ago` milliseconds back.
  function askedBefore(count: number, ago = 60_000) {
    localStorage.setItem(REQUESTS_KEY, JSON.stringify(
      Array.from({ length: count }, (_, n) => ({ token: `campaign-${n}`, at: Date.now() - ago }))))
  }

  it.each(['league', 'playoffs'] as const)('asks for none before the campaign ends (%s), and for one when it does', async (phase) => {
    const { s: season, rng } = startSeason('champions', 'champions', POOLS.champions(), SEED, 0)!
    for (let round = 0; season.phase === 'league' && (phase === 'playoffs' || round < 3); round++) playLeaguePhaseRound(season, rng)
    expect(season.phase).toBe(phase)
    const { view, show } = screen(season, rng)
    await settle()
    expect(view.container.querySelector('.final-actions')).toBeNull()
    expect(asked()).toBe(0)
    expect(localStorage.getItem(REQUESTS_KEY)).toBeNull()

    show({ ...season, phase: 'eliminated' })
    await settle()
    expect(asked()).toBe(1)
  })

  it('never shares the link of one campaign from another shown on the same screen', async () => {
    const { season, rng } = finishedSeason('title')
    const { view, show } = screen(season, rng)
    const share = () => act(async () => { fireEvent.click(view.container.querySelector('.final-actions .share-primary')!) })
    await settle()
    await share()
    expect(writeText.mock.lastCall![0]).toMatch(LINK_LINE)

    // The next campaign has no link yet: the long one goes out, and the card prints none.
    const answer = heldLink()
    show(finishedSeason('out').season, { seed: SEED + 1 })
    await settle()
    expect(asked()).toBe(2)
    await share()
    expect(writeText.mock.lastCall![0]).toMatch(LONG_LINK_LINE)
    expect(shareHarness.buildHeadlineCard.mock.lastCall![0].linkId).toBeUndefined()

    await answer({ id: 'n3xt0ne', url: 'https://38zero.com.br/d/n3xt0ne' })
    await share()
    expect(writeText.mock.lastCall![0]).toMatch(/\/d\/n3xt0ne$/)
    await settle()
  })

  describe('while the device asked for few links', () => {
    it.each(['perfect', 'title', 'out'] as const)('asks when the campaign ends, and the first tap shares the short link in the text and the image (%s)', async (result) => {
      askedBefore(5)
      const share = phone()
      shareHarness.buildHeadlineCard.mockImplementation(async (card: HeadlineCard) => new Blob([card.linkId ?? 'no link'], { type: 'image/png' }))
      const { button } = renderSeason(result)
      await settle()
      expect(asked()).toBe(1)

      fireEvent.click(button)
      expect(share).toHaveBeenCalledTimes(1)
      const [data] = share.mock.calls[0]
      expect(data.text).toMatch(LINK_LINE)
      expect(await data.files?.[0].text()).toBe('x7k2m9p')
      expect(asked()).toBe(1)
      await settle()
    })

    it('opens the share sheet inside the tap with the long link when the early one has not arrived', async () => {
      const share = phone()
      const answer = heldLink()
      const { button } = renderSeason('title')
      await settle()
      expect(asked()).toBe(1)
      fireEvent.click(button)
      expect(share).toHaveBeenCalledTimes(1)
      expect(share.mock.calls[0][0].text).toMatch(LONG_LINK_LINE)
      await answer()
      fireEvent.click(button)
      expect(share.mock.calls[1][0].text).toMatch(LINK_LINE)
      expect(asked()).toBe(1)
      await settle()
    })

    it('asks early for six campaigns, then waits for the player', async () => {
      for (let n = 1; n <= 8; n++) {
        renderSeason('title', { seed: SEED + n }).view.unmount()
        expect(asked()).toBe(Math.min(n, 6))
      }
      renderSeason('title', { seed: SEED + 9 })
      aimAtShare()
      expect(asked()).toBe(7)
      await settle()
    })

    it('counts a campaign once when the page is loaded again, and gives it its link again', async () => {
      askedBefore(5)
      for (let load = 1; load <= 3; load++) {
        const { view } = renderSeason('title')
        await settle()
        expect(asked()).toBe(load)
        view.unmount()
      }
      const tokens = shareHarness.createShortLink.mock.calls.map((call) => (call[1] as { token: string }).token)
      expect(new Set(tokens).size).toBe(1)
      expect(JSON.parse(localStorage.getItem(REQUESTS_KEY)!)).toHaveLength(6)
    })

    it('asks when the campaign ends again once the requests are 24 hours old', async () => {
      askedBefore(6, 24 * 60 * 60 * 1000 - 60_000)
      const first = renderSeason('title')
      expect(asked()).toBe(0)
      first.view.unmount()
      askedBefore(6, 24 * 60 * 60 * 1000)
      renderSeason('title')
      expect(asked()).toBe(1)
      await settle()
    })

    it('shows the paper and shares the short link when the stored count is broken', async () => {
      localStorage.setItem(REQUESTS_KEY, '{oops')
      const { button } = renderSeason('title')
      await settle()
      await act(async () => { fireEvent.click(button) })
      expect(writeText.mock.calls[0][0]).toMatch(LINK_LINE)
    })

    it('shows the paper and shares the short link when the browser refuses to store the count', async () => {
      const refuse = () => { throw new DOMException('denied', 'SecurityError') }
      const store = Object.hasOwn(localStorage, 'setItem') ? localStorage : Storage.prototype
      const read = store.getItem
      vi.spyOn(store, 'getItem').mockImplementation(function (this: Storage, key: string) {
        return key === REQUESTS_KEY ? refuse() : read.call(this, key)
      })
      vi.spyOn(store, 'setItem').mockImplementation(refuse)
      const { button } = renderSeason('title')
      await settle()
      expect(asked()).toBe(1)
      await act(async () => { fireEvent.click(button) })
      expect(writeText.mock.calls[0][0]).toMatch(LINK_LINE)
    })
  })

  describe('past that', () => {
    beforeEach(() => askedBefore(6))

    it.each(['perfect', 'title', 'out'] as const)('asks for none when the campaign ends and the player does not go for a share button (%s)', async (result) => {
      const { view } = renderSeason(result)
      await settle()
      // The card is ready for a share all the same.
      expect(shareHarness.buildHeadlineCard).toHaveBeenCalledTimes(1)

      // What is around the share buttons is not a share: the replay buttons, a swipe over a button.
      const rematch = action(view.container, 'Revanche (mesmo time)')
      moveMouseTo(rematch)
      fireEvent.focus(rematch)
      fireEvent.click(rematch)
      for (const name of ['💾 Salvar manchete', 'WhatsApp', 'Instagram']) {
        fireEvent.pointerEnter(action(view.container, name), { pointerType: 'touch' })
        fireEvent.pointerDown(action(view.container, name), { pointerType: 'touch' })
        fireEvent.pointerMove(action(view.container, name), { pointerType: 'touch', movementX: 0, movementY: -9 })
        fireEvent.pointerCancel(action(view.container, name), { pointerType: 'touch' })
      }
      await settle()
      expect(asked()).toBe(0)
    })

    // "Pular mesmo assim" ends the campaign and the paper opens under the cursor. The browser sends
    // pointerenter for a mouse that did not move, and Safari a pointermove of 0 by 0.
    it.each(['⚔️ Desafiar um amigo', '💾 Salvar manchete', 'WhatsApp'])('asks for none while the cursor rests on %s, and for one when the mouse moves', async (name) => {
      const { view } = renderSeason('title')
      const button = action(view.container, name)
      fireEvent.pointerOver(button, { pointerType: 'mouse' })
      fireEvent.pointerEnter(button, { pointerType: 'mouse' })
      fireEvent.pointerMove(button, { pointerType: 'mouse', movementX: 0, movementY: 0 })
      await settle()
      expect(asked()).toBe(0)

      for (const movementX of [1, 4, -2]) fireEvent.pointerMove(button, { pointerType: 'mouse', movementX, movementY: 0 })
      await settle()
      moveMouseTo(button)
      expect(asked()).toBe(1)
      await settle()
    })

    it.each([
      ['the primary button', '⚔️ Desafiar um amigo'],
      ['the save button', '💾 Salvar manchete'],
      ['WhatsApp', 'WhatsApp'],
      ['X', 'X'],
      ['Instagram', 'Instagram'],
      ['Facebook', 'Facebook'],
    ])('asks for it when the mouse, the focus or a tap reaches %s', async (_what, name) => {
      vi.spyOn(window, 'open').mockReturnValue(null)
      Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: () => 'blob:card' })
      Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: () => {} })
      vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
      for (const reach of [
        moveMouseTo,
        (button: HTMLElement) => fireEvent.focus(button),
        (button: HTMLElement) => fireEvent.click(button),
      ]) {
        shareHarness.createShortLink.mockClear()
        askedBefore(6)
        const { view } = renderSeason('title')
        await settle()
        expect(asked()).toBe(0)
        reach(action(view.container, name))
        expect(asked()).toBe(1)
        await settle()
        view.unmount()
      }
    })

    // "Salvar manchete" is off while a tap waits for the profile of the account. That tap asked for the
    // link of its challenge; another team name makes another challenge, which nobody went to share yet.
    it.each([
      ['the mouse', moveMouseTo],
      ['the focus', (button: HTMLElement) => { fireEvent.focus(button) }],
      ['a touch', (button: HTMLElement) => {
        fireEvent.pointerEnter(button, { pointerType: 'touch' })
        fireEvent.pointerDown(button, { pointerType: 'touch' })
        fireEvent.pointerUp(button, { pointerType: 'touch' })
        fireEvent.click(button)
      }],
    ])('asks for none when %s reaches the save button while it is off, and asks once it is on again', async (_what, reach) => {
      Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: () => 'blob:card' })
      Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: () => {} })
      vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
      const account = (paidResolved: boolean) => ({
        ready: true, paidResolved, userId: 'user-1', email: 'player@test.local', isRegistered: true, displayName: 'Player',
        paid: false, patron: false, cloudEnabled: false,
      } as AuthValue)
      const { season, rng } = finishedSeason('title')
      const { view, show } = screen(season, rng, {}, account(false))
      const save = action(view.container, '💾 Salvar manchete') as HTMLButtonElement
      await act(async () => { fireEvent.click(save) })
      expect(save.disabled).toBe(true)
      show(season, { teamName: 'OTHER XI' }, account(false))
      expect(save.disabled).toBe(true)
      shareHarness.createShortLink.mockClear()

      reach(save)
      await settle()
      expect(asked()).toBe(0)

      show(season, { teamName: 'OTHER XI' }, account(true))
      await settle()
      expect(save.disabled).toBe(false)
      expect(asked()).toBe(0)
      reach(save)
      expect(asked()).toBe(1)
      await settle()
    })

    it('opens the share sheet inside the tap with the long link while the short one is on its way, then with the short one', async () => {
      const share = phone()
      const answer = heldLink()
      const { button } = renderSeason('title')
      await settle()

      fireEvent.click(button)
      // Nothing awaited: the sheet is open before the click returns, and the link is still pending.
      expect(share).toHaveBeenCalledTimes(1)
      expect(asked()).toBe(1)
      const first = share.mock.calls[0][0]
      expect(first.text).toMatch(LONG_LINK_LINE)
      expect(first.files).toHaveLength(1)
      expect(shareHarness.buildHeadlineCard.mock.lastCall![0].linkId).toBeUndefined()

      // The link arrives: the card is drawn again with it, and the next share carries both.
      shareHarness.buildHeadlineCard.mockResolvedValue(new Blob(['card with the link'], { type: 'image/png' }))
      await answer()
      expect(shareHarness.buildHeadlineCard).toHaveBeenLastCalledWith(expect.objectContaining({ linkId: 'x7k2m9p' }), STANDARD_PRINT)
      fireEvent.click(button)
      expect(share).toHaveBeenCalledTimes(2)
      const second = share.mock.calls[1][0]
      expect(second.text).toMatch(LINK_LINE)
      expect(await second.files?.[0].text()).toBe('card with the link')
      // One campaign, one link.
      expect(asked()).toBe(1)
      await settle()
    })

    it('keeps sharing the long link when the request fails', async () => {
      const share = phone()
      const answer = heldLink()
      const { button } = renderSeason('out')
      await settle()
      fireEvent.click(button)
      await answer(null)
      fireEvent.click(button)
      expect(share.mock.calls.map(([data]) => data.text)).toEqual([expect.stringMatching(LONG_LINK_LINE), expect.stringMatching(LONG_LINK_LINE)])
      await settle()
    })

    it('keeps the link of the campaign when the paper is closed and opened again', async () => {
      const { view, button } = renderSeason('title')
      moveMouseTo(button)
      await settle()
      fireEvent.click(view.container.querySelector('.close-paper')!)
      expect(view.container.querySelector('.final-actions')).toBeNull()
      fireEvent.click(view.container.querySelector('.season-actions .btn')!)
      aimAtShare()
      await settle()
      expect(asked()).toBe(1)
      fireEvent.click(view.container.querySelector('.final-actions .share-primary')!)
      expect(writeText.mock.calls[0][0]).toMatch(LINK_LINE)
      await settle()
    })
  })
})

// The Patrono print of the headline card: twice the pixels and no site bar (the drawing is in
// tests/headline-card-print.test.ts). The final paper asks for it only for a Patrono and reads the
// tier when the card is drawn. Everybody else keeps the standard print and sees the lock with the
// call to the plans page. The tier changes the print of the image and nothing else.
describe('headline card print by tier', () => {
  const account = (over: Partial<AuthValue> = {}): AuthValue => ({
    ready: true, paidResolved: true, userId: 'user-1', email: 'player@test.local', isRegistered: true, displayName: 'Player',
    paid: false, patron: false, cloudEnabled: false, ...over,
  } as AuthValue)
  const free = account()
  const member = account({ paid: true })
  const patron = account({ paid: true, patron: true })
  const lastPrint = () => shareHarness.buildHeadlineCard.mock.lastCall?.[1]
  const perkLine = (container: HTMLElement) => container.querySelector<HTMLElement>('.final-actions .hd-card-perk')
  // The save button: the action of the bar that is not the primary share button.
  const saveButton = (container: HTMLElement) =>
    [...container.querySelectorAll<HTMLButtonElement>('.final-actions > button')].find((button) => !button.classList.contains('share-primary'))!
  const failedNotice = (container: HTMLElement) => container.querySelector<HTMLElement>('.final-actions .headline-card-failed')

  // The image handed to the browser by "Salvar manchete": the text the card double wrote into it.
  // `blobs` holds the files themselves.
  function watchSavedCards() {
    const saved: Blob[] = []
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: (blob: Blob) => { saved.push(blob); return 'blob:card' } })
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: () => {} })
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    return Object.assign(async () => Promise.all(saved.map((blob) => blob.text())), { blobs: saved })
  }

  // The real card on a canvas that records its size and its text, in place of the card double.
  async function drawRealCards(options: { failing?: boolean } = {}) {
    const canvas = recordHeadlineCardCanvas({ exportAfterMs: 0 })
    canvas.failExports(options.failing === true)
    shareHarness.buildHeadlineCard.mockImplementation((await vi.importActual<typeof import('../src/share')>('../src/share')).buildHeadlineCard)
    return canvas
  }

  beforeEach(() => {
    shareHarness.buildHeadlineCard.mockImplementation(async (_card: HeadlineCard, print: { patron: boolean }) =>
      new Blob([print.patron ? 'patron print' : 'standard print'], { type: 'image/png' }))
  })

  it.each([
    ['a visitor', undefined],
    ['a free account', free],
    ['a member', member],
  ] as const)('draws the standard print for %s and shows the lock beside the save button', async (_who, auth) => {
    shareHarness.patronCallAvailable.mockReturnValue(true)
    const onUpsell = vi.fn()
    const { view } = renderSeason('title', {}, { auth, onUpsell })
    await waitFor(() => expect(shareHarness.buildHeadlineCard).toHaveBeenLastCalledWith(expect.objectContaining({ linkId: 'x7k2m9p' }), STANDARD_PRINT))
    expect(shareHarness.buildHeadlineCard.mock.calls.map((call) => call[1])).not.toContainEqual(PATRON_PRINT)

    const line = perkLine(view.container)!
    expect(line.previousElementSibling).toBe(saveButton(view.container))
    expect(line.querySelector('.member-badge.is-patron')?.textContent).toBe('PATRONO')
    expect(line.querySelector('.hd-card-perk-text')?.textContent).toBe('Card em alta qualidade, sem marca d\'água')
    fireEvent.click(within(line).getByRole('button', { name: 'Ver como ter' }))
    expect(onUpsell).toHaveBeenCalledWith('patron_hd_card_lock')
    expect(eventParams(gtag, 'membership_cta_clicked')).toEqual([expect.objectContaining({ surface: 'patron_hd_card_lock', action: 'see_patron' })])
  })

  it('draws the Patrono print for a Patrono, with no lock and no call', async () => {
    shareHarness.patronCallAvailable.mockReturnValue(true)
    const savedCards = watchSavedCards()
    const { view } = renderSeason('title', {}, { auth: patron, onUpsell: vi.fn() })
    await waitFor(() => expect(shareHarness.buildHeadlineCard).toHaveBeenLastCalledWith(expect.objectContaining({ linkId: 'x7k2m9p' }), PATRON_PRINT))
    expect(shareHarness.buildHeadlineCard.mock.calls.map((call) => call[1])).not.toContainEqual(STANDARD_PRINT)
    await act(async () => {})

    const line = perkLine(view.container)!
    expect(line.querySelector('.hd-card-perk-text')?.textContent).toBe('Card em alta qualidade, sem marca')
    expect(line.querySelector('button')).toBeNull()
    await act(async () => { fireEvent.click(saveButton(view.container)) })
    expect(await savedCards()).toEqual(['patron print'])
  })

  it('reads the tier when the card is drawn: the profile of a Patrono lands after the campaign ended', async () => {
    shareHarness.patronCallAvailable.mockReturnValue(true)
    const savedCards = watchSavedCards()
    // The session is in, the profile is not: the account still reads as "not a Patrono".
    const { view, signIn } = renderSeason('title', {}, { auth: account({ paidResolved: false }), onUpsell: vi.fn() })
    await waitFor(() => expect(shareHarness.buildHeadlineCard).toHaveBeenLastCalledWith(expect.objectContaining({ linkId: 'x7k2m9p' }), STANDARD_PRINT))
    await act(async () => {})
    // No lock flashes at the Patrono meanwhile.
    expect(perkLine(view.container)).toBeNull()

    const drawn = shareHarness.buildHeadlineCard.mock.calls.length
    signIn(patron)
    await waitFor(() => expect(shareHarness.buildHeadlineCard.mock.calls.length).toBeGreaterThan(drawn))
    expect(lastPrint()).toEqual(PATRON_PRINT)
    await act(async () => {})
    expect(perkLine(view.container)?.querySelector('.hd-card-perk-text')?.textContent).toBe('Card em alta qualidade, sem marca')
    await act(async () => { fireEvent.click(saveButton(view.container)) })
    expect(await savedCards()).toEqual(['patron print'])
  })

  // A tap on "Salvar manchete" before the profile of a signed-in account is in. Until then a Patrono
  // reads as "not a Patrono": the save waits for the profile instead of handing over the standard
  // print, which is drawn and ready by then.
  it('holds a save tapped before the profile lands: the Patrono gets the card at 2160×2700, with no site bar', async () => {
    const canvas = await drawRealCards()
    const savedCards = watchSavedCards()
    try {
      const { view, signIn } = renderSeason('title', {}, { auth: account({ paidResolved: false }) })
      // The standard print is drawn meanwhile, once more when the short link arrives.
      await waitFor(() => expect(canvas.blobs.filter(Boolean)).toHaveLength(2))
      await act(async () => {})
      expect(canvas.sizes).toEqual([{ width: 1080, height: 1350 }, { width: 1080, height: 1350 }])
      expect(canvas.cards[1].join('')).toContain('JOGUE EM')

      const save = saveButton(view.container)
      expect(save.textContent).toBe('💾 Salvar manchete')
      await act(async () => { fireEvent.click(save) })
      expect(savedCards.blobs).toEqual([])
      expect(save.disabled).toBe(true)
      expect(save.getAttribute('aria-busy')).toBe('true')
      expect(save.textContent).toBe('Preparando a imagem…')
      expect(eventParams(gtag, 'share_image_saved')).toEqual([])

      signIn(patron)
      await waitFor(() => expect(savedCards.blobs).toHaveLength(1))
      const drawn = canvas.blobs.indexOf(savedCards.blobs[0])
      expect(canvas.sizes[drawn]).toEqual({ width: 2160, height: 2700 })
      expect(canvas.cards[drawn].join('')).not.toContain('JOGUE EM')
      expect(save.disabled).toBe(false)
      expect(save.hasAttribute('aria-busy')).toBe(false)
      expect(save.textContent).toBe('💾 Salvar manchete')
      expect(eventParams(gtag, 'share_image_saved')).toHaveLength(1)
    } finally {
      canvas.restore()
    }
  })

  it('saves the standard print when the profile does not come in time, and waits no more after that', async () => {
    const savedCards = watchSavedCards()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { view, signIn } = renderSeason('title', {}, { auth: account({ paidResolved: false }) })
    await act(async () => {})
    const save = saveButton(view.container)
    await act(async () => { fireEvent.click(save) })
    await act(async () => { vi.advanceTimersByTime(HEADLINE_CARD_PROFILE_WAIT_MS - 1) })
    expect(await savedCards()).toEqual([])
    expect(save.disabled).toBe(true)

    await act(async () => { vi.advanceTimersByTime(1) })
    expect(await savedCards()).toEqual(['standard print'])
    expect(save.disabled).toBe(false)
    // The next tap saves at once: the wait for this account is over.
    await act(async () => { fireEvent.click(save) })
    expect(await savedCards()).toEqual(['standard print', 'standard print'])

    // The profile lands after all: from then on the card is the Patrono print.
    signIn(patron)
    await act(async () => {})
    await act(async () => { fireEvent.click(save) })
    expect(await savedCards()).toEqual(['standard print', 'standard print', 'patron print'])
  })

  it.each([
    ['en', '💾 Save the headline', 'Preparing the image…'],
    ['es', '💾 Guardar el titular', 'Preparando la imagen…'],
  ] as const)('says in %s that the save waits for the profile', async (lang, label, waiting) => {
    setLang(lang)
    const { view } = renderSeason('title', {}, { auth: account({ paidResolved: false }) })
    const save = saveButton(view.container)
    expect(save.textContent).toBe(label)
    await act(async () => { fireEvent.click(save) })
    expect(save.textContent).toBe(waiting)
    expect(save.disabled).toBe(true)
  })

  it('counts the wait once: a session that lands on the way does not start it again', async () => {
    const savedCards = watchSavedCards()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    // Not even the session is in yet.
    const { view, signIn } = renderSeason('title', {}, { auth: account({ ready: false, userId: null, isRegistered: false, paidResolved: false }) })
    await act(async () => {})
    await act(async () => { fireEvent.click(saveButton(view.container)) })
    await act(async () => { vi.advanceTimersByTime(HEADLINE_CARD_PROFILE_WAIT_MS - 1000) })
    // The session lands; the profile is still on its way.
    signIn(account({ paidResolved: false }))
    await act(async () => { vi.advanceTimersByTime(999) })
    expect(await savedCards()).toEqual([])
    await act(async () => { vi.advanceTimersByTime(1) })
    expect(await savedCards()).toEqual(['standard print'])
  })

  it('keeps the standard print out of the share sheet until the account is known', async () => {
    pointer(true)
    const share = vi.fn(async () => {})
    Object.defineProperty(navigator, 'share', { configurable: true, value: share })
    Object.defineProperty(navigator, 'canShare', { configurable: true, value: vi.fn(() => true) })
    const { button, signIn } = renderSeason('title', {}, { auth: account({ paidResolved: false }) })
    await waitFor(() => expect(shareHarness.buildHeadlineCard).toHaveBeenLastCalledWith(expect.objectContaining({ linkId: 'x7k2m9p' }), STANDARD_PRINT))
    await act(async () => {})

    // The sheet still opens inside the tap, with the text and its link: as when no image is ready yet.
    fireEvent.click(button)
    expect(share).toHaveBeenCalledTimes(1)
    const early = (share.mock.calls[0] as unknown[])[0] as ShareData
    expect(early.files).toBeUndefined()
    expect(early.text?.split('\n')[2]).toBe('Bate essa? https://38zero.com.br/d/x7k2m9p')
    await act(async () => {})

    signIn(patron)
    await waitFor(() => expect(shareHarness.buildHeadlineCard).toHaveBeenLastCalledWith(expect.objectContaining({ linkId: 'x7k2m9p' }), PATRON_PRINT))
    await act(async () => {})
    await act(async () => { fireEvent.click(button) })
    const late = (share.mock.lastCall as unknown[])[0] as ShareData
    expect(await late.files?.[0].text()).toBe('patron print')
  })

  // A phone short of memory hands no PNG back (toBlob calls back with null) and the card rejects.
  // The save then says so, with "Tentar de novo", instead of doing nothing.
  it.each([
    ['pt', 'Não deu para gerar a imagem.', 'Tentar de novo', '📰 manchete pronta — solta no grupo'],
    ['en', 'Could not generate the image.', 'Try again', '📰 headline ready — drop it in the group'],
    ['es', 'No se pudo generar la imagen.', 'Intentar de nuevo', '📰 titular listo — suéltalo en el grupo'],
  ] as const)('says that the image could not be generated, and "try again" saves it (%s)', async (lang, message, retry, ready) => {
    setLang(lang)
    const canvas = await drawRealCards({ failing: true })
    const savedCards = watchSavedCards()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const { view } = renderSeason('title', {}, { auth: patron })
      // Drawn twice (the short link), and no PNG came of either.
      await waitFor(() => expect(canvas.cards).toHaveLength(2))
      await act(async () => {})
      expect(failedNotice(view.container)).toBeNull()

      const save = saveButton(view.container)
      await act(async () => { fireEvent.click(save) })
      const notice = failedNotice(view.container)!
      expect(notice.getAttribute('role')).toBe('alert')
      expect(notice.querySelector('span')?.textContent).toBe(message)
      expect(notice.previousElementSibling).toBe(perkLine(view.container))
      expect(save.disabled).toBe(false)
      expect(savedCards.blobs).toEqual([])
      expect(eventParams(gtag, 'share_image_saved')).toEqual([])
      // The failure leaves a trace.
      expect(warn).toHaveBeenCalledWith('[share] headline card not generated:', expect.objectContaining({ message: 'canvas export failed' }))

      canvas.failExports(false)
      await act(async () => { fireEvent.click(within(notice).getByRole('button', { name: retry })) })
      await waitFor(() => expect(savedCards.blobs).toHaveLength(1))
      expect(canvas.sizes[canvas.blobs.indexOf(savedCards.blobs[0])]).toEqual({ width: 2160, height: 2700 })
      expect(failedNotice(view.container)).toBeNull()
      expect(view.container.querySelector('.final-actions .copied-note')?.textContent).toBe(ready)
      expect(eventParams(gtag, 'share_image_saved')).toHaveLength(1)
    } finally {
      canvas.restore()
    }
  })

  it('drops the notice when a later tap finds the image drawn beforehand', async () => {
    const savedCards = watchSavedCards()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    shareHarness.buildHeadlineCard.mockRejectedValue(new Error('canvas export failed'))
    const { view, signIn } = renderSeason('title', {}, { auth: member })
    await waitFor(() => expect(shareHarness.buildHeadlineCard).toHaveBeenLastCalledWith(expect.objectContaining({ linkId: 'x7k2m9p' }), STANDARD_PRINT))
    await act(async () => { fireEvent.click(saveButton(view.container)) })
    expect(failedNotice(view.container)).toBeTruthy()

    // The account becomes a Patrono and the card is drawn again, this time with its PNG.
    shareHarness.buildHeadlineCard.mockResolvedValue(new Blob(['patron print'], { type: 'image/png' }))
    signIn(patron)
    await waitFor(() => expect(shareHarness.buildHeadlineCard).toHaveBeenLastCalledWith(expect.anything(), PATRON_PRINT))
    await act(async () => {})
    const drawn = shareHarness.buildHeadlineCard.mock.calls.length
    await act(async () => { fireEvent.click(saveButton(view.container)) })
    expect(await savedCards()).toEqual(['patron print'])
    expect(shareHarness.buildHeadlineCard.mock.calls.length).toBe(drawn)
    expect(failedNotice(view.container)).toBeNull()
  })

  it('never hands the Patrono print drawn earlier to an account that is no longer a Patrono', async () => {
    const savedCards = watchSavedCards()
    // The card double never finishes the redraw for the new tier: the screen holds only the Patrono
    // print drawn while the account was a Patrono.
    shareHarness.buildHeadlineCard.mockImplementation((_card: HeadlineCard, print: { patron: boolean }) => print.patron
      ? Promise.resolve(new Blob(['patron print'], { type: 'image/png' }))
      : new Promise<Blob>((resolve) => setTimeout(() => resolve(new Blob(['standard print'], { type: 'image/png' })), 50)))
    const { view, signIn } = renderSeason('title', {}, { auth: patron })
    await waitFor(() => expect(shareHarness.buildHeadlineCard).toHaveBeenLastCalledWith(expect.objectContaining({ linkId: 'x7k2m9p' }), PATRON_PRINT))
    await act(async () => {})

    signIn(member)
    // Saved at once, before the redraw lands: the save draws the card for the tier of this moment.
    fireEvent.click(saveButton(view.container))
    expect(lastPrint()).toEqual(STANDARD_PRINT)
    await waitFor(async () => expect(await savedCards()).toEqual(['standard print']))
    expect(perkLine(view.container)?.querySelector('.hd-card-perk-text')?.textContent).toBe('Card em alta qualidade, sem marca d\'água')
  })

  it('sends the same share sheet image as the save button: the print of the tier', async () => {
    pointer(true)
    const share = vi.fn(async () => {})
    Object.defineProperty(navigator, 'share', { configurable: true, value: share })
    Object.defineProperty(navigator, 'canShare', { configurable: true, value: vi.fn(() => true) })
    for (const [auth, print] of [[free, 'standard print'], [patron, 'patron print']] as const) {
      const { view, button } = renderSeason('title', {}, { auth })
      await waitFor(() => expect(shareHarness.buildHeadlineCard).toHaveBeenLastCalledWith(expect.objectContaining({ linkId: 'x7k2m9p' }), expect.anything()))
      await act(async () => {})
      await act(async () => { fireEvent.click(button) })
      const payload = (share.mock.lastCall as unknown[])[0] as ShareData
      expect(await payload.files?.[0].text()).toBe(print)
      // The text beside the image keeps its challenge link on both prints.
      expect(payload.text?.split('\n')[2]).toBe('Bate essa? https://38zero.com.br/d/x7k2m9p')
      view.unmount()
      shareHarness.buildHeadlineCard.mockClear()
    }
  })

  it('changes the print and nothing else: the same card, the same text, the same events', async () => {
    const drawnFor = async (auth: AuthValue) => {
      shareHarness.buildHeadlineCard.mockClear()
      writeText.mockClear()
      gtag.mockClear()
      const { view, button } = renderSeason('title', {}, { auth })
      await waitFor(() => expect(shareHarness.buildHeadlineCard).toHaveBeenLastCalledWith(expect.objectContaining({ linkId: 'x7k2m9p' }), expect.anything()))
      await act(async () => { fireEvent.click(button) })
      const result = {
        card: shareHarness.buildHeadlineCard.mock.lastCall![0] as HeadlineCard,
        text: writeText.mock.calls[0][0] as string,
        share: eventParams(gtag, 'share_primary_clicked'),
        paper: view.container.querySelector('.final-paper .final-headline')?.textContent,
      }
      view.unmount()
      return result
    }
    const standard = await drawnFor(free)
    const patronPrint = await drawnFor(patron)
    // Record, points, goal difference, result, lineup and link: what the card says is the same.
    expect(patronPrint.card).toEqual(standard.card)
    expect(patronPrint.card).toMatchObject({ rec: '1-0-1', pts: '3', linkId: 'x7k2m9p' })
    expect(patronPrint.text).toBe(standard.text)
    expect(patronPrint.share).toEqual(standard.share)
    expect(patronPrint.paper).toBe(standard.paper)
  })

  it.each([
    ['en', 'High-quality card with no watermark', 'See how to get it', 'High-quality card, no watermark'],
    ['es', 'Tarjeta en alta calidad, sin marca de agua', 'Ver cómo tenerlo', 'Tarjeta en alta calidad, sin marca'],
  ] as const)('follows the language (%s)', async (lang, locked, call, unlocked) => {
    setLang(lang)
    shareHarness.patronCallAvailable.mockReturnValue(true)
    const lockedView = renderSeason('title', {}, { auth: free, onUpsell: vi.fn() }).view
    expect(perkLine(lockedView.container)?.querySelector('.hd-card-perk-text')?.textContent).toBe(locked)
    expect(within(perkLine(lockedView.container)!).getByRole('button', { name: call })).toBeTruthy()
    lockedView.unmount()
    const unlockedView = renderSeason('title', {}, { auth: patron, onUpsell: vi.fn() }).view
    expect(perkLine(unlockedView.container)?.querySelector('.hd-card-perk-text')?.textContent).toBe(unlocked)
  })
})

// The image is drawn when the last match starts, and its texts are part of it. The language can change
// after that, from the menu: the image follows it, and the one of the old language never leaves.
describe('headline image after a language change', () => {
  const STAMP = { pt: '★ CAMPEÃO ★', en: '★ CHAMPION ★', es: '★ CAMPEÓN ★' } as const
  const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 30)) })
  const saveButton = (container: HTMLElement) => container.querySelector<HTMLButtonElement>('.final-actions > button:not(.share-primary)')!
  const realCard = async () => (await vi.importActual<typeof import('../src/share')>('../src/share')).buildHeadlineCard

  function watchSaved() {
    const saved: Blob[] = []
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: (blob: Blob) => { saved.push(blob); return 'blob:card' } })
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: () => {} })
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    return saved
  }

  function phone() {
    const share = vi.fn<(data: ShareData) => Promise<void>>(async () => {})
    pointer(true)
    Object.defineProperty(navigator, 'share', { configurable: true, value: share })
    Object.defineProperty(navigator, 'canShare', { configurable: true, value: vi.fn(() => true) })
    return share
  }

  // What the menu does (pickLang in src/App.tsx): the module language, then a render of the tree.
  function shown(account?: AuthValue, season = finishedSeason('title').season) {
    const { view, button, signIn } = renderFinished(season, mulberry32(SEED), {}, { auth: account })
    const pick = (lang: Lang, auth = account) => act(() => {
      setLang(lang)
      signIn(auth as AuthValue)
    })
    return { view, button, pick, signIn }
  }

  it.each([['pt', 'en'], ['en', 'es'], ['es', 'pt']] as const)('is the image of a campaign played in the new language, with the same short link (%s to %s)', async (from, to) => {
    const canvas = recordHeadlineCardCanvas({ exportAfterMs: 0 })
    shareHarness.buildHeadlineCard.mockImplementation(await realCard())
    const saved = watchSaved()
    const savedTexts = async (container: HTMLElement) => {
      await act(async () => { fireEvent.click(saveButton(container)) })
      return canvas.cards[canvas.blobs.indexOf(saved.at(-1)!)]
    }
    try {
      setLang(to)
      const played = shown()
      await settle()
      const expected = await savedTexts(played.view.container)
      expect(expected).toContain(STAMP[to])
      played.view.unmount()

      setLang(from)
      shareHarness.createShortLink.mockClear()
      const switched = shown()
      await settle()
      expect(await savedTexts(switched.view.container)).toContain(STAMP[from])
      switched.pick(to)
      await settle()
      const drawn = canvas.cards.length
      expect(await savedTexts(switched.view.container)).toEqual(expected)
      // The image was ready for the tap, and the link is the one of before.
      expect(canvas.cards).toHaveLength(drawn)
      expect(shareHarness.createShortLink).toHaveBeenCalledTimes(1)
    } finally {
      canvas.restore()
    }
  })

  // Season mode prints the name and the result of each competition, on the paper and on the image.
  it.each([['pt', 'en'], ['en', 'es'], ['es', 'pt']] as const)('has the whole season retrospective in the new language, like the paper (%s to %s)', async (from, to) => {
    const TITLE = { pt: 'Campeão', en: 'Champion', es: 'Campeón' } as const
    const KNOCKOUT = { pt: 'Eliminado · ', en: 'Eliminated · ', es: 'Eliminado · ' } as const
    const WORLD_CUP = { pt: 'Copa do Mundo', en: 'World Cup', es: 'Copa del Mundo' } as const
    const canvas = recordHeadlineCardCanvas({ exportAfterMs: 0 })
    shareHarness.buildHeadlineCard.mockImplementation(await realCard())
    const saved = watchSaved()
    const texts = async (container: HTMLElement) => {
      await act(async () => { fireEvent.click(saveButton(container)) })
      return {
        paper: [...container.querySelectorAll('.season-retro-card')].map((card) => [...card.children].map((line) => line.textContent)),
        image: canvas.cards[canvas.blobs.indexOf(saved.at(-1)!)],
      }
    }
    // A title and a knockout in the same season: both results are translated.
    const season = playedRun('season', 'brasileirao', POOLS.brasileirao(), (run) =>
      seasonTrophyCount(run) > 0 && Object.values(run.seasonEliminated ?? {}).some(Boolean), { cupEdge: 6 })
    try {
      setLang(to)
      const played = shown(undefined, season)
      await settle()
      const expected = await texts(played.view.container)
      const paperTexts = expected.paper.flat()
      expect(paperTexts).toContain(TITLE[to])
      expect(paperTexts).toContain(WORLD_CUP[to])
      expect(paperTexts).toContainEqual(expect.stringContaining(KNOCKOUT[to]))
      expect(expected.image).toContain(TITLE[to])
      played.view.unmount()

      setLang(from)
      const switched = shown(undefined, season)
      await settle()
      expect((await texts(switched.view.container)).paper).not.toEqual(expected.paper)
      switched.pick(to)
      await settle()
      expect(await texts(switched.view.container)).toEqual(expected)
    } finally {
      canvas.restore()
    }
  })

  it('shares the text alone, and saves the new image, while the new image is on its way', async () => {
    const share = phone()
    const saved = watchSaved()
    const held: (() => void)[] = []
    let hold = false
    shareHarness.buildHeadlineCard.mockImplementation((card: HeadlineCard) => new Promise<Blob>((done) => {
      const finish = () => done(new Blob([card.stamp], { type: 'image/png' }))
      if (hold) held.push(finish)
      else finish()
    }))
    const { view, button, pick } = shown()
    await settle()
    hold = true
    pick('en')

    fireEvent.click(button)
    expect(share).toHaveBeenCalledTimes(1)
    expect(share.mock.calls[0][0].files).toBeUndefined()
    expect(share.mock.calls[0][0].text).toMatch(/\nBeat this\? https:\/\/38zero\.com\.br\/d\/x7k2m9p$/)
    fireEvent.click(saveButton(view.container))
    await settle()
    expect(saved).toEqual([])

    await act(async () => { for (const finish of held) finish() })
    await settle()
    expect(await Promise.all(saved.map((blob) => blob.text()))).toEqual([STAMP.en])
    await act(async () => { fireEvent.click(button) })
    expect(await share.mock.lastCall![0].files?.[0].text()).toBe(STAMP.en)
  })

  it('drops an image of the old language that lands after the change', async () => {
    const share = phone()
    const old: (() => void)[] = []
    shareHarness.buildHeadlineCard.mockImplementation((card: HeadlineCard) => new Promise<Blob>((done) => {
      const finish = () => done(new Blob([card.stamp], { type: 'image/png' }))
      if (card.stamp === STAMP.pt) old.push(finish)
      else finish()
    }))
    const { button, pick } = shown()
    await settle()
    pick('en')
    await settle()
    await act(async () => { for (const finish of old) finish() })
    await act(async () => { fireEvent.click(button) })
    expect(await share.mock.lastCall![0].files?.[0].text()).toBe(STAMP.en)
  })

  it('saves one language when it changes while the tap waits for the profile or for the image', async () => {
    const account = (paidResolved: boolean) => ({
      ready: true, paidResolved, userId: 'user-1', email: 'player@test.local', isRegistered: true, displayName: 'Player',
      paid: false, patron: false, cloudEnabled: false,
    } as AuthValue)
    const saved = watchSaved()
    shareHarness.buildHeadlineCard.mockImplementation(async (card: HeadlineCard) => {
      await new Promise((done) => setTimeout(done, 10))
      return new Blob([[card.stamp, card.headline].join('|')], { type: 'image/png' })
    })
    const { view, pick, signIn } = shown(account(false))
    await settle()
    fireEvent.click(saveButton(view.container)) // waits for the profile
    pick('en')
    signIn(account(true)) // the draw of the tap starts now
    pick('es', account(true))
    await waitFor(() => expect(saved).toHaveLength(1))
    expect(await saved[0].text()).toBe(`${STAMP.es}|¡CAMPEÓN!`)
  })
})

// A real run played to its end: the first seed that ends the way the test asks. The test stays
// deterministic without tying a seed to the engine. `cupEdge` is the edge the game gives the mode
// (buildUserTeam in src/engine/dailyReplay.ts); a rare ending searches more seeds.
function playedRun(
  mode: Mode,
  league: League,
  pool: Squad[],
  ends: (season: SeasonState) => boolean,
  { cupEdge = 0, seeds = 400 }: { cupEdge?: number; seeds?: number } = {},
): SeasonState {
  for (let seed = 1; seed <= seeds; seed++) {
    const run = runSeason(mode, league, pool, seed, cupEdge)
    if (run && ends(run.season)) return run.season
  }
  throw new Error(`no ${league}/${mode} run in ${seeds} seeds ends that way`)
}

const tablePlace = (season: SeasonState) => sortTable(season.table).findIndex((row) => row.team === season.userIndex) + 1
const lastOpponent = (season: SeasonState) => season.teams[season.history[season.history.length - 1].opponent].name
const knockedOut = (season: SeasonState) => season.phase === 'eliminated' && season.playoffs?.stage !== 'final'
const lostFinal = (season: SeasonState) => season.phase === 'eliminated' && season.playoffs?.stage === 'final'
// The record counts a lost shootout as a defeat (userMatchOutcome). Here it is the run's only one.
const onlyDefeatIsTheShootout = (season: SeasonState) =>
  season.history[season.history.length - 1].pens?.won === false && userRecord(season).l === 1

// The card the final paper hands to the PNG as soon as the run is over.
async function headlineCardOf(season: SeasonState): Promise<HeadlineCard> {
  renderFinished(season, mulberry32(SEED))
  await waitFor(() => expect(shareHarness.buildHeadlineCard).toHaveBeenCalled())
  return shareHarness.buildHeadlineCard.mock.calls[0][0] as HeadlineCard
}

describe('headline image verdict line', () => {
  // The 2002 Mata-Mata plays a single round-robin league, then its top 8 play the knockout. A run
  // knocked out there has a place in the table and a verdict. The result cell keeps the place, and
  // the verdict line takes the verdict's own icon, like the final paper.
  it('puts the cross before the verdict of a 2002 Mata-Mata run knocked out in the knockout', async () => {
    const season = playedRun('knockout2002', 'brasileirao', POOLS.brasileirao(), knockedOut)
    const card = await headlineCardOf(season)
    expect(card).toMatchObject({ resultIcon: `${tablePlace(season)}º`, resultLabel: 'Posição', noteIcon: '❌' })
    expect(card.note).toMatch(/^Eliminado por /)
    expect(card.note).toContain(lastOpponent(season))
  })

  it('puts the runner-up medal before the verdict of a 2002 Mata-Mata run that loses the final', async () => {
    const season = playedRun('knockout2002', 'brasileirao', POOLS.brasileirao(), lostFinal)
    const card = await headlineCardOf(season)
    expect(card).toMatchObject({
      resultIcon: `${tablePlace(season)}º`,
      resultLabel: 'Posição',
      noteIcon: '🥈',
      note: `Ficou com o vice contra ${lastOpponent(season)}`,
    })
  })

  it('keeps the cross in the result cell and before the verdict of a Champions run knocked out', async () => {
    // The Champions league phase has its own table, so the result cell has no place to show.
    const season = playedRun('champions', 'champions', POOLS.champions(), knockedOut)
    const card = await headlineCardOf(season)
    expect(card).toMatchObject({ resultIcon: '❌', resultLabel: 'Eliminado', noteIcon: '❌' })
    expect(card.note).toMatch(/^Eliminado por /)
  })

  it('draws no verdict line for a round-robin league', async () => {
    const season = playedRun('roundRobin', 'english', POOLS.english(), (s) => s.phase === 'failed')
    const card = await headlineCardOf(season)
    expect(card).toMatchObject({ resultIcon: `${tablePlace(season)}º`, resultLabel: 'Posição' })
    expect(card.note).toBeUndefined()
    expect(card.noteIcon).toBeUndefined()
  })
})

// An unbeaten cup run that goes home without the trophy keeps its shield (🛡 Invicto); the cross and
// the runner-up medal only come with a defeat. A lost shootout is a defeat in the record, so a run
// that never lost in 90 or 120 minutes but goes out on penalties is knocked out: FIM DE LINHA, ❌ or
// 🥈, no shield. An unbeaten run without the trophy only ends in a group stage, where no knockout
// decides it, so its card has no verdict line under the scorecard.
describe('headline image of a cup run that ends without the trophy', () => {
  it('keeps the shield of an unbeaten run that goes out in the group stage', async () => {
    const season = playedRun(
      'copaamerica', 'copaamerica', POOLS.copaamerica(),
      (s) => s.phase === 'failed' && userRecord(s).l === 0,
      { seeds: 1000 },
    )
    const { w, d } = userRecord(season)
    const card = await headlineCardOf(season)
    expect(card).toMatchObject({
      stamp: '★ INVICTO ★',
      tone: 'bittersweet',
      rec: `${w}-${d}-0`,
      resultIcon: '🛡',
      resultLabel: 'Invicto',
    })
    expect(card.note).toBeUndefined()
    expect(card.noteIcon).toBeUndefined()
    expect(JSON.stringify(card)).not.toMatch(/❌|🥈/)
  })

  it('puts the runner-up medal on a run whose only defeat is the final lost on penalties', async () => {
    const season = playedRun(
      'copadobrasil', 'brasileirao', POOLS.brasileiraoCup(),
      (s) => lostFinal(s) && onlyDefeatIsTheShootout(s),
      { cupEdge: 13, seeds: 1000 },
    )
    const { w, d } = userRecord(season)
    const card = await headlineCardOf(season)
    expect(card).toMatchObject({
      stamp: 'FIM DE LINHA',
      rec: `${w}-${d}-1`,
      resultIcon: '🥈',
      resultLabel: 'Vice',
      noteIcon: '🥈',
      note: `Ficou com o vice contra ${lastOpponent(season)}`,
    })
    expect(JSON.stringify(card)).not.toContain('🛡')
  })

  it('puts the cross on a run whose only defeat is a shootout before the final', async () => {
    const season = playedRun(
      'copadobrasil', 'brasileirao', POOLS.brasileiraoCup(),
      (s) => knockedOut(s) && onlyDefeatIsTheShootout(s),
      { cupEdge: 13 },
    )
    const { w, d } = userRecord(season)
    const card = await headlineCardOf(season)
    expect(card).toMatchObject({
      stamp: 'FIM DE LINHA',
      rec: `${w}-${d}-1`,
      resultIcon: '❌',
      resultLabel: 'Eliminado',
      noteIcon: '❌',
    })
    expect(card.note).toMatch(/^Eliminado por /)
    expect(card.note).toContain(lastOpponent(season))
    expect(JSON.stringify(card)).not.toContain('🛡')
  })
})

// A practice run of the Patrono (src/practiceRun.ts): the campaign ends on the same final paper, but
// nothing of it leaves the screen: no record, no link, no card, no offer, no campaign funnel event.
describe('the final paper of a practice run', () => {
  const PRACTICE = { practice: true } as const
  // What the cloud copy of the trophy room is made of (pushTrophyRoom in src/cloud.ts).
  const cloudRow = () => JSON.stringify({
    records: loadRecords(null),
    career: withoutRecount(loadCareer(null)),
    daily_streak: loadDailyStreak(null),
    daily_played: loadDailyPlayed(null),
  })
  // Everything the device stores, but the campaign slot itself (the autosave of the run).
  const stored = () => JSON.stringify(Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index)!)
    .filter((key) => key !== '38-0:save').sort().map((key) => [key, localStorage.getItem(key)]))
  const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 30)) })

  beforeEach(() => {
    localStorage.clear()
    // A trophy room with a past: an older title, so "unchanged" is not "still empty".
    saveRecord({ teamName: 'Antigo', mode: 'roundRobin', league: 'english', w: 20, d: 10, l: 8, outcome: 'CAMPEÃO', date: '2026-10-01', streak: 4, games: 38 }, null)
  })

  it('leaves the trophy room, the career and the cloud row byte-identical after a perfect title', async () => {
    const before = { stored: stored(), cloud: cloudRow(), records: localStorage.getItem('38-0:campanhas'), career: localStorage.getItem('38-0:carreira') }
    expect(before.records).not.toBeNull()
    expect(before.career).not.toBeNull()
    const changed = vi.fn()
    window.addEventListener(RECORDS_CHANGED, changed)
    try {
      const { season, rng } = finishedSeason('perfect')
      const view = renderPaper(season, rng, PRACTICE)
      expect(view.container.querySelector('.final-headline')?.textContent).toBe('PERFEITO!')
      await settle()
      expect(localStorage.getItem('38-0:campanhas')).toBe(before.records)
      expect(localStorage.getItem('38-0:carreira')).toBe(before.career)
      expect(cloudRow()).toBe(before.cloud)
      expect(stored()).toBe(before.stored)
      // The cloud push waits for this event: it never fires.
      expect(changed).not.toHaveBeenCalled()
      view.unmount()

      // The same run without the flag is a title like any other.
      renderPaper(finishedSeason('perfect').season, rng)
      await settle()
      expect(changed).toHaveBeenCalledTimes(1)
      expect(localStorage.getItem('38-0:campanhas')).not.toBe(before.records)
      expect(loadRecords(null).some((record) => record.teamName === 'TEST XI' && record.outcome === 'PERFEITO')).toBe(true)
      expect(loadCareer(null).perfects).toBe(1)
    } finally {
      window.removeEventListener(RECORDS_CHANGED, changed)
    }
  })

  it('makes no challenge link and no card, and shows no share action', async () => {
    const { season, rng } = finishedSeason('title')
    const { container } = renderPaper(season, rng, PRACTICE)
    await settle()
    expect(shareHarness.createShortLink).not.toHaveBeenCalled()
    expect(shareHarness.buildHeadlineCard).not.toHaveBeenCalled()
    const actions = container.querySelector('.final-actions')!
    expect(actions.querySelector('.share-primary')).toBeNull()
    expect(actions.querySelector('.share-socials')).toBeNull()
    expect(actions.querySelector('.challenge-hint')).toBeNull()
    expect(actions.textContent).not.toMatch(/Desafiar|Salvar manchete|WhatsApp|Compartilhar/)
    // What is left: play the same team again, or leave.
    expect(Array.from(actions.querySelectorAll('button')).map((button) => button.textContent)).toEqual(['Revanche (mesmo time)', 'Novo draft'])
  })

  it.each([
    ['pt', 'Treino: não conta para troféus nem ranking'],
    ['en', 'Practice: it does not count for trophies or rankings'],
    ['es', 'Práctica: no cuenta para trofeos ni ranking'],
  ] as const)('says it was a practice run, in %s', (lang, notice) => {
    setLang(lang)
    const { season, rng } = finishedSeason('title')
    const { container, unmount } = renderPaper(season, rng, PRACTICE)
    expect(container.querySelector('.final-paper .practice-final-stamp')?.textContent).toBe(notice)
    unmount()
    // A campaign that counts carries no such line.
    expect(renderPaper(finishedSeason('title').season, rng).container.querySelector('.practice-final-stamp')).toBeNull()
  })

  it('sends its own event and none of the campaign funnel', async () => {
    const { season, rng } = finishedSeason('perfect')
    renderPaper(season, rng, PRACTICE)
    await settle()
    expect(eventParams(gtag, 'practice_completed')).toEqual([
      expect.objectContaining({ mode: 'premier-league', outcome: 'champion', wins: 1, draws: 0, losses: 0 }),
    ])
    for (const name of ['season_completed', 'challenge_completed', 'friend_challenge_completed', 'daily_completed', 'share_link_created']) {
      expect(eventParams(gtag, name), name).toEqual([])
    }
    cleanup()
    gtag.mockClear()
    renderPaper(finishedSeason('perfect').season, rng)
    await settle()
    expect(eventParams(gtag, 'season_completed')).toHaveLength(1)
    expect(eventParams(gtag, 'practice_completed')).toEqual([])
  })

  it('shows no member offer for its title', async () => {
    const onUpsell = vi.fn()
    const { season, rng } = finishedSeason('title')
    const practice = renderPaper(season, rng, PRACTICE, { onUpsell })
    expect(practice.container.querySelector('.title-win-upsell')).toBeNull()
    practice.unmount()
    // The title of a campaign that counts does offer the membership to a free player.
    expect(renderPaper(finishedSeason('title').season, rng, {}, { onUpsell }).container.querySelector('.title-win-upsell')).toBeTruthy()
  })
})

// What the end of a campaign starts, against a parent that re-renders the final paper with new
// callbacks, a new config object or a new name: each runs once per campaign.
describe('the work the end of a campaign starts', () => {
  const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 30)) })
  const viewer = (userId: string | null): AuthValue => ({
    ready: true, paidResolved: true, userId, email: 'player@test.local', isRegistered: userId !== null, displayName: 'Player',
    paid: false, patron: false, cloudEnabled: false,
  } as AuthValue)

  function paper(season: SeasonState, rng: Rng, options: { userId?: string | null; teamName?: string; storageScope?: string } = {}) {
    const config = paperConfig(season, { teamName: options.teamName ?? 'TEST XI' })
    return createElement(AuthCtx.Provider, { value: viewer(options.userId ?? null) }, createElement(Season, {
      season,
      config,
      picks: [] as PickedPlayer[],
      teamName: config.teamName,
      encyclopedia: false,
      rng,
      storageScope: options.storageScope,
      onChange: () => {},
      onHome: () => {},
      onRematch: () => {},
    }))
  }

  beforeEach(() => { localStorage.clear() })

  it('draws the card and asks for the short link once, however often the paper re-renders', async () => {
    const { season, rng } = finishedSeason('title')
    const view = render(paper(season, rng))
    await waitFor(() => expect(shareHarness.createShortLink).toHaveBeenCalledTimes(1))
    // Drawn at the end, and again once the short link exists.
    await waitFor(() => expect(shareHarness.buildHeadlineCard).toHaveBeenCalledTimes(2))
    view.rerender(paper(season, rng))
    view.rerender(paper(season, rng))
    await settle()
    expect(shareHarness.createShortLink).toHaveBeenCalledTimes(1)
    expect(shareHarness.buildHeadlineCard).toHaveBeenCalledTimes(2)
  })

  it('asks for a new short link when the challenge it carries changes, and not again for the same one', async () => {
    const { season, rng } = finishedSeason('title')
    const view = render(paper(season, rng, { teamName: 'First XI' }))
    await waitFor(() => expect(shareHarness.createShortLink).toHaveBeenCalledTimes(1))
    const tokenOf = (call: number) => (shareHarness.createShortLink.mock.calls[call][1] as { token: string }).token

    // The same campaign under another team name is another challenge: it needs a link of its own.
    view.rerender(paper(season, rng, { teamName: 'Second XI' }))
    await waitFor(() => expect(shareHarness.createShortLink).toHaveBeenCalledTimes(2))
    expect(tokenOf(1)).not.toBe(tokenOf(0))
    view.rerender(paper(season, rng, { teamName: 'Second XI' }))
    await settle()
    expect(shareHarness.createShortLink).toHaveBeenCalledTimes(2)
  })

  it('saves the record once its account is known, with the name of that moment', async () => {
    const { season, rng } = finishedSeason('title')
    // The campaign belongs to an account the screen does not know yet: nothing is saved.
    const view = render(paper(season, rng, { storageScope: 'user-1' }))
    await settle()
    expect(loadRecords('user-1')).toHaveLength(0)

    view.rerender(paper(season, rng, { storageScope: 'user-1', userId: 'user-1' }))
    await settle()
    expect(loadRecords('user-1').map((record) => record.teamName)).toEqual(['TEST XI'])

    view.rerender(paper(season, rng, { storageScope: 'user-1', userId: 'user-1', teamName: 'Outro nome' }))
    view.rerender(paper(season, rng, { storageScope: 'user-1', userId: 'user-1', teamName: 'Mais um' }))
    await settle()
    expect(loadRecords('user-1').map((record) => record.teamName)).toEqual(['TEST XI'])
  })
})
