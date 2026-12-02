// @vitest-environment jsdom
//
// The "Arquivo de Desafios" screen (src/screens/DailyArchive.tsx): everybody sees the list of past
// Daily Challenges; a Patrono starts a day, as a replay; anyone else gets the PATRONO lock and the
// call for the tier, and no way to start a day.
import './dom-setup'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { StrictMode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { AuthCtx, type AuthValue } from '../src/authContext'
import type { DailyChallenge } from '../src/engine/daily'
import { createCssResolver } from './css-computed'

const mocks = vi.hoisted(() => ({
  trackEvent: vi.fn(),
  confirmDailyArchiveDay: vi.fn(),
  loadDailyDuelNames: vi.fn(),
}))

vi.mock('../src/analytics', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/analytics')>(),
  trackEvent: mocks.trackEvent,
}))

// The tier sells here (a Brazilian website), so the shared call shows.
vi.mock('../src/patronOffer', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/patronOffer')>(),
  patronCallAvailable: (auth: { ready: boolean; patron: boolean }) => auth.ready && !auth.patron,
}))

vi.mock('../src/dailyArchive', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/dailyArchive')>(),
  confirmDailyArchiveDay: mocks.confirmDailyArchiveDay,
}))

// The names of an unscheduled duel come from the squad pools: a double keeps the pools out of here.
vi.mock('../src/dailyDuelNames', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/dailyDuelNames')>(),
  loadDailyDuelNames: mocks.loadDailyDuelNames,
}))

import { DAILY_ARCHIVE_PAGE_SIZE, dailyArchiveConfig, recordDailyArchiveResult } from '../src/dailyArchive'
import { DAILY_REPLAY_ATTEMPT } from '../src/dailyReplayRun'
import { setLang } from '../src/i18n'
import { PATRON_DAILY_ARCHIVE_SURFACE } from '../src/patronOffer'
import { DailyArchive } from '../src/screens/DailyArchive'
import type { GameConfig } from '../src/screens/Home'

// Sunday 22 November 2026: the Daily of the day is #160 and the ranking still takes #159 and #158,
// so the archive holds #157 down to #110.
const NOW = Date.UTC(2026, 10, 22, 12)

function auth(overrides: Partial<AuthValue> = {}): AuthValue {
  return {
    ready: true, paidResolved: true, session: null, userId: null, email: null, isRegistered: false, paid: false,
    patron: false, displayName: null, cloudEnabled: true, wakeAuth: () => {},
    ...overrides,
  } as AuthValue
}
const visitor = () => auth()
const freeAccount = () => auth({ userId: 'free-1', email: 'free@test.local', isRegistered: true, displayName: 'Livre' })
const member = () => auth({ userId: 'member-1', email: 'member@test.local', isRegistered: true, paid: true, displayName: 'Membro' })
const patron = () => auth({ userId: 'patron-1', email: 'patron@test.local', isRegistered: true, paid: true, patron: true, displayName: 'Patrono FC' })

type Handlers = {
  onStart?: (config: GameConfig) => void | Promise<void>
  onUpsell?: (surface: string) => void
  onSignIn?: () => void
}

function mount(value: AuthValue, handlers: Handlers = {}, { strict = false } = {}) {
  const tree = (authValue: AuthValue) => {
    const page = (
      <AuthCtx.Provider value={authValue}>
        <DailyArchive onBack={() => {}} onStart={handlers.onStart ?? (() => {})} onUpsell={handlers.onUpsell} onSignIn={handlers.onSignIn} />
      </AuthCtx.Provider>
    )
    return strict ? <StrictMode>{page}</StrictMode> : page
  }
  const view = render(tree(value))
  return { ...view, setAuth: (next: AuthValue) => view.rerender(tree(next)) }
}

const rows = () => screen.getAllByRole('listitem')
const row = (number: number) => rows().find((item) => within(item).queryByText(`#${number}`))!
const playButtons = () => screen.queryAllByRole('button', { name: /^(Jogar|Play|Jugar) / })
// The duel lines on the page; one that waits for its names holds a no-break space.
const duelLines = () => rows().flatMap((item) => Array.from(item.querySelectorAll('.daily-archive-duel')))
const NAMELESS = '\u00a0'

const ARCHIVE_CSS = readFileSync(resolve(__dirname, '../src/screens/DailyArchive.css'), 'utf8')
/** The value the stylesheet of the screen gives a node at a window width (undefined: no rule sets it). */
const declared = (width: number, node: Element, property: string) =>
  createCssResolver([ARCHIVE_CSS], { width }).winners(node).get(property)?.value

beforeEach(() => {
  setLang('pt')
  vi.spyOn(Date, 'now').mockReturnValue(NOW)
  mocks.trackEvent.mockReset()
  mocks.confirmDailyArchiveDay.mockReset().mockResolvedValue('same')
  mocks.loadDailyDuelNames.mockReset().mockImplementation(async (challenge: DailyChallenge) => ({
    dayIndex: challenge.dayIndex, slot: 'main', A: `Craque ${challenge.number}`, B: 'Rival',
  }))
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  localStorage.clear()
  setLang('pt')
})

describe('the list of past Dailies', () => {
  it('shows a page of days, newest first, with the number, the date and what the day was', async () => {
    mount(patron())
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Arquivo de Desafios')
    // It says how far back it goes: the first day this build replays exactly.
    expect(screen.getByText(/desde o #110/)).toBeTruthy()
    expect(rows()).toHaveLength(DAILY_ARCHIVE_PAGE_SIZE)
    expect(rows().map((item) => item.querySelector('.daily-archive-number')?.textContent).slice(0, 3)).toEqual(['#157', '#156', '#155'])
    // Never the Daily of today, nor the two days before it, which the ranking still takes.
    for (const number of [160, 159, 158]) expect(screen.queryByText(`#${number}`)).toBeNull()
    expect(screen.getByText(/Um Desafio entra aqui 3 dias depois do seu dia\./)).toBeTruthy()

    const first = row(157)
    expect(first.querySelector('.daily-archive-date')?.textContent).toBe('19/11')
    expect(first.querySelector('.daily-archive-comp')?.textContent).toBe('Eurocopa')
    expect(first.querySelector('.daily-archive-meta')?.textContent).toBe('5-4-1 · ⭐ Estrelas · Clássico')
    // The duel of an unscheduled day lands in its own line once the pool has it.
    await waitFor(() => expect(first.querySelector('.daily-archive-duel')?.textContent).toBe('Craque 157 × Rival'))
  })

  it('reads the names of a scheduled duel from the plan, with no pool', () => {
    mount(patron())
    fireEvent.click(screen.getByRole('button', { name: 'Ver mais' }))
    // 48 days in all: the second page ends the list, and the button leaves.
    expect(rows()).toHaveLength(48)
    expect(screen.queryByRole('button', { name: 'Ver mais' })).toBeNull()
    expect(row(117).querySelector('.daily-archive-duel')?.textContent).toBe('Cristiano Ronaldo × Harry Kane')
    expect(rows().at(-1)?.querySelector('.daily-archive-number')?.textContent).toBe('#110')
    expect(mocks.loadDailyDuelNames.mock.calls.some(([challenge]) => (challenge as DailyChallenge).number === 117)).toBe(false)
  })

  it('names every duel when the page mounts twice (StrictMode): the first row is not left without its names', async () => {
    mount(patron(), {}, { strict: true })
    await waitFor(() => expect(row(157).querySelector('.daily-archive-duel')?.textContent).toBe('Craque 157 × Rival'))
    await waitFor(() => expect(duelLines().filter((line) => line.textContent === NAMELESS)).toEqual([]))
    // Each day asked for its names once.
    const asked = mocks.loadDailyDuelNames.mock.calls.map(([challenge]) => (challenge as DailyChallenge).number)
    expect(new Set(asked).size).toBe(asked.length)
  })

  it('names every duel after "Ver mais" pressed while a row still loads its names, one pool at a time', async () => {
    const waiting: Array<() => void> = []
    let loading = 0
    let most = 0
    mocks.loadDailyDuelNames.mockImplementation((challenge: DailyChallenge) => new Promise((resolve) => {
      loading += 1
      most = Math.max(most, loading)
      waiting.push(() => {
        loading -= 1
        resolve({ dayIndex: challenge.dayIndex, slot: 'main', A: `Craque ${challenge.number}`, B: 'Rival' })
      })
    }))
    mount(patron())
    // The names of the first row are on their way when the list grows.
    await waitFor(() => expect(waiting).toHaveLength(1))
    expect(row(157).querySelector('.daily-archive-duel')?.textContent).toBe(NAMELESS)
    fireEvent.click(screen.getByRole('button', { name: 'Ver mais' }))
    expect(rows()).toHaveLength(48)

    // Every load answers, in the order it was asked.
    for (let step = 0; step < 200 && duelLines().some((line) => line.textContent === NAMELESS); step++) {
      if (waiting.length === 0) await waitFor(() => expect(waiting.length).toBeGreaterThan(0), { timeout: 500 }).catch(() => {})
      if (waiting.length === 0) break
      await act(async () => { waiting.shift()!() })
    }
    expect(row(157).querySelector('.daily-archive-duel')?.textContent).toBe('Craque 157 × Rival')
    expect(duelLines().filter((line) => line.textContent === NAMELESS)).toEqual([])
    expect(duelLines().length).toBeGreaterThan(DAILY_ARCHIVE_PAGE_SIZE)
    // The pools load one after the other, never two at once.
    expect(most).toBe(1)
    const asked = mocks.loadDailyDuelNames.mock.calls.map(([challenge]) => (challenge as DailyChallenge).number)
    expect(new Set(asked).size).toBe(asked.length)
  })

  it('marks a day this device finished in the archive with its best result', () => {
    recordDailyArchiveResult(157, {
      points: 21, wins: 7, draws: 0, losses: 0, goalDifference: 15, finalPosition: null, wonTitle: true, isPerfect: true,
    }, 'patron-1')
    mount(patron())
    expect(row(157).classList.contains('is-done')).toBe(true)
    expect(row(157).querySelector('.daily-archive-result')?.textContent).toBe('✓ seu melhor no arquivo: 7V 0E 0D · 21 pts · 🏆')
    expect(within(row(157)).getByRole('button').textContent).toBe('Jogar de novo')
    expect(row(156).querySelector('.daily-archive-result')).toBeNull()
    // The mark belongs to the account that made it.
    cleanup()
    mount(member())
    expect(row(157).querySelector('.daily-archive-result')).toBeNull()
  })
})

describe('a Patrono', () => {
  it('starts the day of a row as a replay, after the day was checked against what was published', async () => {
    const onStart = vi.fn()
    mount(patron(), { onStart })
    expect(screen.queryByText(/Só o Patrono/)).toBeNull()
    expect(document.querySelector('.patron-badge')).toBeNull()
    expect(playButtons()).toHaveLength(DAILY_ARCHIVE_PAGE_SIZE)

    fireEvent.click(screen.getByRole('button', { name: 'Jogar o Desafio #157' }))
    await waitFor(() => expect(onStart).toHaveBeenCalledTimes(1))
    const challenge = mocks.confirmDailyArchiveDay.mock.calls[0][0] as DailyChallenge
    expect(challenge.number).toBe(157)
    // The team name of the account goes with it; the menu's own name would win.
    expect(onStart).toHaveBeenCalledWith(dailyArchiveConfig(challenge, 'Patrono FC'))
    expect(onStart.mock.calls[0][0]).toMatchObject({ daily: 157, dailyReplay: 'archive', dailyAttempt: DAILY_REPLAY_ATTEMPT, seed: challenge.seed })
  })

  it('starts one day at a time', async () => {
    let release = () => {}
    const onStart = vi.fn(() => new Promise<void>((resolve) => { release = resolve }))
    mount(patron(), { onStart })
    fireEvent.click(screen.getByRole('button', { name: 'Jogar o Desafio #157' }))
    await waitFor(() => expect(onStart).toHaveBeenCalledTimes(1))
    for (const button of playButtons()) expect((button as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Jogar o Desafio #156' }))
    expect(onStart).toHaveBeenCalledTimes(1)
    // A start that App refused leaves the list usable again.
    await act(async () => { release() })
    await waitFor(() => expect((playButtons()[0] as HTMLButtonElement).disabled).toBe(false))
  })

  it('does not start a day the server published with another deal, and says why on its row', async () => {
    mocks.confirmDailyArchiveDay.mockResolvedValue('differs')
    const onStart = vi.fn()
    mount(patron(), { onStart })
    fireEvent.click(screen.getByRole('button', { name: 'Jogar o Desafio #157' }))
    await waitFor(() => expect(within(row(157)).getByRole('status').textContent)
      .toBe('Publicado com outro sorteio: esta versão do jogo não repete este dia igual.'))
    expect(onStart).not.toHaveBeenCalled()
    expect(within(row(157)).queryByRole('button')).toBeNull()
    // The other days stay playable.
    expect(playButtons()).toHaveLength(DAILY_ARCHIVE_PAGE_SIZE - 1)
  })

  it('gives the reason a cell of the row: a line of its own under the day on a phone, the last column from 641px', async () => {
    mocks.confirmDailyArchiveDay.mockResolvedValue('differs')
    mount(patron())
    fireEvent.click(screen.getByRole('button', { name: 'Jogar o Desafio #157' }))
    const reason = await within(row(157)).findByRole('status')
    // `grid-column` places a cell of the grid and nothing else: inside the action cell it did
    // nothing, and the reason widened the `auto` column until the names had no room left.
    expect(reason.parentElement).toBe(row(157))
    expect(row(157).querySelector('.daily-archive-action')).toBeNull()
    for (const width of [320, 360, 390, 640]) {
      expect(declared(width, row(157), 'display')).toBe('grid')
      expect(declared(width, row(157), 'grid-template-columns')).toBe('50px minmax(0, 1fr) auto')
      expect(declared(width, reason, 'grid-column')).toBe('1 / -1')
      expect(declared(width, reason, 'max-width')).toBe('none')
    }
    for (const width of [641, 768, 1280]) {
      expect(declared(width, reason, 'grid-column')).toBeUndefined()
      expect(declared(width, reason, 'max-width')).toBe('220px')
    }
    // The other rows keep their action cell, the last one of the grid.
    expect(row(156).querySelector('.daily-archive-action')?.parentElement).toBe(row(156))
    expect(row(156).lastElementChild?.className).toBe('daily-archive-action')
  })

  it('starts a day it could not check: the read is a confirmation, not a gate', async () => {
    mocks.confirmDailyArchiveDay.mockResolvedValue('unknown')
    const onStart = vi.fn()
    mount(patron(), { onStart })
    fireEvent.click(screen.getByRole('button', { name: 'Jogar o Desafio #150' }))
    await waitFor(() => expect(onStart).toHaveBeenCalledTimes(1))
    expect(onStart.mock.calls[0][0]).toMatchObject({ daily: 150, dailyReplay: 'archive' })
  })

  it('reads the tier again at the click: a Patrono whose tier ended gets the plans page, not a draft', async () => {
    const onStart = vi.fn()
    const onUpsell = vi.fn()
    // The session object is the one the screen holds: the tier ends between the render and the tap.
    const value = patron()
    mount(value, { onStart, onUpsell })
    const button = screen.getByRole('button', { name: 'Jogar o Desafio #157' })
    value.patron = false
    fireEvent.click(button)
    await waitFor(() => expect(onUpsell).toHaveBeenCalledWith(PATRON_DAILY_ARCHIVE_SURFACE))
    expect(onStart).not.toHaveBeenCalled()
    expect(mocks.confirmDailyArchiveDay).not.toHaveBeenCalled()
  })
})

describe('everybody else', () => {
  it.each([
    ['a visitor', visitor],
    ['a free account', freeAccount],
    ['a member', member],
  ])('shows %s the same list locked, with the PATRONO badge, the reason and the call', (_who, value) => {
    const onStart = vi.fn()
    const onUpsell = vi.fn()
    mount(value(), { onStart, onUpsell })

    const lock = screen.getByRole('region', { name: 'Benefício do Patrono' })
    expect(lock.querySelector('.patron-badge')?.textContent).toBe('PATRONO')
    expect(within(lock).getByText('Só o Patrono joga os Desafios antigos, sem ranking.')).toBeTruthy()

    // The same days, each one locked. Nothing on the page starts a day.
    expect(rows()).toHaveLength(DAILY_ARCHIVE_PAGE_SIZE)
    expect(playButtons()).toHaveLength(0)
    for (const item of rows()) {
      expect(item.querySelector('.daily-archive-locked .patron-badge')?.textContent).toBe('PATRONO')
      expect(within(item).queryByRole('button')).toBeNull()
    }

    fireEvent.click(within(lock).getByRole('button', { name: 'Ver como ter' }))
    expect(onUpsell).toHaveBeenCalledWith(PATRON_DAILY_ARCHIVE_SURFACE)
    expect(PATRON_DAILY_ARCHIVE_SURFACE).toBe('patron_daily_archive_lock')
    expect(mocks.trackEvent).toHaveBeenCalledWith('membership_cta_clicked', { surface: 'patron_daily_archive_lock', action: 'see_patron' })
    expect(onStart).not.toHaveBeenCalled()
    expect(mocks.confirmDailyArchiveDay).not.toHaveBeenCalled()
  })

  it('offers the sign-in to a visitor only: a Patrono without a session is one tap away', () => {
    const onSignIn = vi.fn()
    mount(visitor(), { onSignIn })
    fireEvent.click(screen.getByRole('button', { name: 'Já é Patrono? Entre na sua conta.' }))
    expect(onSignIn).toHaveBeenCalledTimes(1)
    cleanup()
    mount(member(), { onSignIn })
    expect(screen.queryByRole('button', { name: /Já é Patrono/ })).toBeNull()
  })

  it.each([
    ['pt', 'Arquivo de Desafios', 'Só o Patrono joga os Desafios antigos, sem ranking.', 'Ver como ter', 'PATRONO', 'desde o #110', 'Um Desafio entra aqui 3 dias depois do seu dia.'],
    ['en', 'Challenge archive', 'Only a Patron plays the past Challenges, with no ranking.', 'See how to get it', 'PATRON', 'since #110', 'A Challenge lands here 3 days after its day.'],
    ['es', 'Archivo de Desafíos', 'Solo el Patrono juega los Desafíos anteriores, sin ranking.', 'Ver cómo tenerlo', 'PATRONO', 'desde el #110', 'Un Desafío entra aquí 3 días después de su día.'],
  ] as const)('speaks %s', (lang, title, reason, call, badge, since, delay) => {
    setLang(lang)
    mount(freeAccount(), { onUpsell: vi.fn() })
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(title)
    expect(screen.getByText(reason)).toBeTruthy()
    expect(screen.getByRole('button', { name: call })).toBeTruthy()
    expect(document.querySelector('.daily-archive-lock .patron-badge')?.textContent).toBe(badge)
    expect(screen.getByText(new RegExp(since))).toBeTruthy()
    expect(document.querySelector('.daily-archive-lead')?.textContent?.endsWith(delay)).toBe(true)
  })
})

describe('while the profile of a signed-in account loads', () => {
  it('shows neither the lock nor a play button, so a Patrono never sees the lock', () => {
    const view = mount({ ...patron(), paidResolved: false, patron: false, paid: false }, { onUpsell: vi.fn() })
    expect(rows()).toHaveLength(DAILY_ARCHIVE_PAGE_SIZE)
    expect(screen.queryByRole('region', { name: 'Benefício do Patrono' })).toBeNull()
    expect(document.querySelector('.patron-badge')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Ver como ter' })).toBeNull()
    expect(playButtons()).toHaveLength(0)

    // The profile lands: a Patrono gets the buttons, and the lock was never on screen.
    view.setAuth(patron())
    expect(playButtons()).toHaveLength(DAILY_ARCHIVE_PAGE_SIZE)
    expect(screen.queryByRole('region', { name: 'Benefício do Patrono' })).toBeNull()
  })
})
