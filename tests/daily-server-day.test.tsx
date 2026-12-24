// @vitest-environment jsdom
//
// The day of the Daily on a device with a wrong clock. The server decides which Daily is open, so
// once an answer of the backend told its time (src/responseClock.ts) every place that picks the day
// follows that time, not the clock of the device. Nothing here notes the time by hand: it comes from
// a call of the real Supabase client, over a fetch double that answers as PostgREST and Auth do.
import './dom-setup'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { Profiler, type ReactElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AppShellProvider } from '../src/appShell'
import { AuthCtx, type AuthValue } from '../src/authContext'
import { resetBackendStatusForTests } from '../src/backendStatus'
import { jogarEditionDate } from '../src/components/home/jogarEdition'
import { JogarMasthead } from '../src/components/home/JogarMasthead'
import { SiteMenu, type SiteMenuProps } from '../src/components/SiteMenu'
import { dailyArchiveDays, dailyArchiveHolds } from '../src/dailyArchive'
import { currentDailyHomeDayKey } from '../src/dailyHome'
import { dailyChallengeDateIso } from '../src/dailyLeaderboard'
import { commitDailyDraftStart, recordDailyPerfectForConfig } from '../src/dailyLifecycle'
import { dailyRematchWaitsForRanked } from '../src/dailyRematch'
import {
  challengeDayIndex,
  challengeNumber,
  dailyChallengeFor,
  dailyExtraChallengeFor,
  extraChallengeDayIndex,
  groupForDaily,
} from '../src/engine/daily'
import { setLang } from '../src/i18n'
import { getSupabase } from '../src/lib/supabase'
import { dailyPerfectToday, loadDailyStreak, recordDailyPlay } from '../src/persistence'
import { DailyArchive } from '../src/screens/DailyArchive'
import { Home, type GameConfig } from '../src/screens/Home'
import { Trophies } from '../src/screens/Trophies'
import { resetServerClock } from '../src/serverClock'

vi.hoisted(() => {
  vi.stubEnv('VITE_SUPABASE_URL', 'https://backend.test.invalid')
  vi.stubEnv('VITE_SUPABASE_ANON_KEY', 'public-anon-key')
})

const MINUTE = 60_000
const SLOW = -35 * MINUTE
const FAST = 35 * MINUTE
const noop = () => {}

let clockError = 0
const serverTime = () => Date.now() - clockError
const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')

/** Whether PostgREST lets the page read its Date header. */
let dateExposed = true

beforeEach(() => {
  localStorage.clear()
  setLang('pt')
  resetServerClock()
  resetBackendStatusForTests()
  dateExposed = true
  clockError = 0
  vi.spyOn(console, 'warn').mockImplementation(noop)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
  vi.stubGlobal('fetch', async (input: string | URL) => {
    const { pathname } = new URL(input)
    const headers = new Headers({ 'Content-Type': 'application/json' })
    if (pathname === '/auth/v1/token') {
      const iat = Math.floor(serverTime() / 1000)
      return new Response(JSON.stringify({
        access_token: `${part({ alg: 'ES256', typ: 'JWT' })}.${part({ sub: 'user-a', iat, exp: iat + 3600 })}.c2ln`,
        refresh_token: 'refresh-2', token_type: 'bearer', expires_in: 3600, expires_at: iat + 3600,
        user: { id: 'user-a', aud: 'authenticated', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' },
      }), { headers })
    }
    if (dateExposed && pathname.startsWith('/rest/v1/')) headers.set('Date', new Date(serverTime()).toUTCString())
    return new Response('null', { headers })
  })
})

afterEach(async () => {
  cleanup()
  await (await getSupabase())!.auth.stopAutoRefresh()
  resetServerClock()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

/** The real moment `serverMs`, on a device whose clock is wrong by `error`. */
function deviceAt(serverMs: number, error: number) {
  clockError = error
  vi.setSystemTime(serverMs + error)
}

async function backendAnswers() {
  await act(async () => { await (await getSupabase())!.rpc('daily_agenda_for', { p_challenge_date: '2026-12-23' }) })
}

function visitor(): AuthValue {
  return {
    ready: true, paidResolved: true, session: null, userId: null, email: null, isRegistered: false, paid: false, patron: false,
    displayName: null, favoriteClub: null, favoriteClubPrompted: true, cloudEnabled: false, wakeAuth: noop,
  } as AuthValue
}
const mount = (page: ReactElement) => render(<AuthCtx.Provider value={visitor()}>{page}</AuthCtx.Provider>)
const mountHome = (onStart: (config: GameConfig) => void = noop) =>
  mount(<Home onStart={onStart} onContinue={noop} onTrophies={noop} />).container
const text = (container: HTMLElement, selector: string) => container.querySelector(selector)?.textContent ?? ''
const mainNumber = (serverMs: number) => challengeNumber(challengeDayIndex(serverMs))

const DAY = Date.UTC(2026, 11, 23)
const DAY_MS = 24 * 60 * MINUTE
const at = (hour: number, minute: number) => DAY + (hour * 60 + minute) * MINUTE

// Both answers drop the fraction of the second, so the countdown may read one second less.
// Both sides of each rollover: the device is on the wrong day in the case that names it.
const MAIN_CASES = [
  { name: 'slow, 10 min after the main rollover', serverMs: at(3, 10), error: SLOW, left: /23:(50:00|49:59)/ },
  { name: 'fast, 10 min before the main rollover', serverMs: at(2, 50), error: FAST, left: /00:(10:00|09:59)/ },
]
const EXTRA_CASES = [
  { name: 'slow, 10 min after the extra rollover', serverMs: at(15, 10), error: SLOW, left: /23:(50:00|49:59)/ },
  { name: 'fast, 10 min before the extra rollover', serverMs: at(14, 50), error: FAST, left: /00:(10:00|09:59)/ },
]

describe('the Home, once the backend told its time', () => {
  it.each(MAIN_CASES)('main Daily, clock $name', async ({ serverMs, error, left }) => {
    deviceAt(serverMs, error)
    const onStart = vi.fn()
    const home = mountHome(onStart)
    await backendAnswers()
    expect(text(home, '.h1a-edition')).toContain(`Edição nº ${mainNumber(serverMs)}`)
    expect(text(home, '.daily-timer')).toMatch(left)
    fireEvent.click(screen.getByRole('button', { name: /JOGAR O DESAFIO/ }))
    expect(onStart).toHaveBeenCalledOnce()
    expect(onStart.mock.calls[0][0]).toMatchObject({ daily: mainNumber(serverMs) })
  })

  it.each(EXTRA_CASES)('extra, clock $name', async ({ serverMs, error, left }) => {
    deviceAt(serverMs, error)
    const onStart = vi.fn()
    const home = mountHome(onStart)
    await backendAnswers()
    const extra = dailyExtraChallengeFor(extraChallengeDayIndex(serverMs))!
    fireEvent.click(screen.getByRole('tab', { name: /Extra · 12h/ }))
    expect(text(home, '.daily-timer')).toMatch(left)
    fireEvent.click(screen.getByRole('button', { name: /JOGAR O (DESAFIO|EXTRA)/ }))
    expect(onStart.mock.calls[0][0]).toMatchObject({ daily: extra.number, dailySlot: 'x' })
  })

  it('turns the day when the server does, not when the slow clock gets there', async () => {
    deviceAt(at(2, 59), SLOW)
    const home = mountHome()
    await backendAnswers()
    expect(text(home, '.h1a-edition')).toContain(`Edição nº ${mainNumber(at(2, 59))}`)
    act(() => { vi.advanceTimersByTime(MINUTE + 1000) })
    expect(text(home, '.h1a-edition')).toContain(`Edição nº ${mainNumber(at(3, 1))}`)
    expect(text(home, '.daily-timer')).toMatch(/23:59:\d\d/)
  })

  it('follows a clock the player corrects with the app open', async () => {
    deviceAt(at(3, 10), SLOW)
    const home = mountHome()
    await backendAnswers()
    deviceAt(at(3, 11), 0)
    await backendAnswers()
    act(() => { vi.advanceTimersByTime(MINUTE) })
    expect(text(home, '.h1a-edition')).toContain(`Edição nº ${mainNumber(at(3, 10))}`)
    expect(text(home, '.daily-timer')).toMatch(/23:(48:00|47:59)/)
  })
})

describe('without a time of the server, the device clock decides as before', () => {
  it.each(MAIN_CASES)('main Daily, clock $name', async ({ serverMs, error }) => {
    dateExposed = false
    deviceAt(serverMs, error)
    const home = mountHome()
    await backendAnswers()
    expect(text(home, '.h1a-edition')).toContain(`Edição nº ${mainNumber(serverMs + error)}`)
  })
})

it.each(MAIN_CASES)('a session refreshed now tells the time too, clock $name', async ({ serverMs, error }) => {
  dateExposed = false
  deviceAt(serverMs, error)
  const home = mountHome()
  await act(async () => { await (await getSupabase())!.auth.refreshSession({ refresh_token: 'refresh-1' }) })
  await act(async () => { await Promise.resolve() })
  expect(text(home, '.h1a-edition')).toContain(`Edição nº ${mainNumber(serverMs)}`)
})

describe('every other place that picks the day asks the same time', () => {
  const menu: SiteMenuProps = {
    open: true, onClose: noop, actions: { home: noop, daily: noop } as unknown as SiteMenuProps['actions'],
    lang: 'pt', onLang: noop, theme: 'light', onToggleTheme: noop, memberOffer: null, onMemberOffer: noop, onAccount: null,
  }

  it.each(MAIN_CASES)('clock $name', async ({ serverMs, error }) => {
    deviceAt(serverMs, error)
    const today = challengeDayIndex(serverMs)
    recordDailyPlay('br', today - 1)
    recordDailyPlay('br', today)
    const masthead = mount(<JogarMasthead />).container
    const siteMenu = mount(<SiteMenu {...menu} />).baseElement
    const trophies = mount(<Trophies onBack={noop} />).container
    const archive = mount(<DailyArchive onBack={noop} onStart={noop} />).container
    await backendAnswers()

    expect(text(masthead, '.jogar-edition')).toContain(`edição nº ${challengeNumber(today)}`)
    expect(siteMenu.textContent).toContain(`#${challengeNumber(today)} · `)
    expect(text(trophies, '.daily-streak-card.is-live .ds-n')).toBe('2')
    // The two days before today's are still ranked, so the archive starts at the third.
    expect(archive.textContent).toContain(`#${challengeNumber(today - 3)}`)
    expect(archive.textContent).not.toContain(`#${challengeNumber(today - 2)}`)

    const device = Date.now()
    expect(currentDailyHomeDayKey()).toBe(dailyChallengeDateIso(today))
    expect(dailyArchiveDays(device)[0].dayIndex).toBe(today - 3)
    expect(dailyArchiveHolds(challengeNumber(today - 2), device)).toBe(false)
    expect(dailyRematchWaitsForRanked(dailyChallengeFor('br', today + 1), true, undefined, device)).toBe(false)
  })
})

describe('the edition line of the Jogar tab, with the app open at the rollover', () => {
  const SECOND = 1000
  const ROLLOVER = at(3, 0)
  // 40 s before it: a wait of one minute counted from here ends 20 s late.
  const OPENED = ROLLOVER - 40 * SECOND
  const CLOCKS = [
    { name: 'right', error: 0 },
    { name: '35 min slow', error: SLOW },
    { name: '35 min fast', error: FAST },
  ]
  const DAY_BEFORE = mainNumber(OPENED)
  const line = (page: HTMLElement) => [...page.querySelectorAll('.jogar-edition > span')].map((span) => span.textContent)
  const lineAt = (serverMs: number) => [jogarEditionDate(serverMs), `edição nº ${mainNumber(serverMs)}`]
  const advance = (ms: number) => act(() => { vi.advanceTimersByTime(ms) })
  const mountTab = () => mount(
    <AppShellProvider value rail={false}>
      <JogarMasthead />
      <Home onStart={noop} onContinue={noop} onTrophies={noop} />
    </AppShellProvider>,
  ).container

  // The date is of the time zone of the player: in Brazil it changes at the rollover.
  const machineZone = process.env.TZ
  beforeEach(() => { process.env.TZ = 'America/Sao_Paulo' })
  afterEach(() => {
    if (machineZone === undefined) delete process.env.TZ
    else process.env.TZ = machineZone
  })

  it.each(CLOCKS)('turns with the card of the Challenge, clock $name', async ({ error }) => {
    deviceAt(OPENED, error)
    const tab = mountTab()
    await backendAnswers()
    expect(line(tab)).toEqual(['terça · 22 dez 2026', `edição nº ${DAY_BEFORE}`])
    advance(ROLLOVER - 2 * SECOND - serverTime())
    expect(line(tab)).toEqual(lineAt(OPENED))
    expect(text(tab, '#home-daily')).toContain(`#${DAY_BEFORE}`)
    advance(4 * SECOND)
    expect(text(tab, '#home-daily')).toContain(`#${DAY_BEFORE + 1}`)
    expect(line(tab)).toEqual(['quarta · 23 dez 2026', `edição nº ${DAY_BEFORE + 1}`])
  })

  it('turns again at the next rollover', () => {
    deviceAt(OPENED, 0)
    const { container } = mount(<JogarMasthead />)
    advance(DAY_MS + 41 * SECOND)
    expect(line(container)).toEqual(lineAt(ROLLOVER + DAY_MS))
  })

  it('follows a clock corrected between two readings', async () => {
    // The device is 35 min slow and nobody told the app yet: its rollover is 35 min away.
    deviceAt(OPENED, SLOW)
    const { container } = mount(<JogarMasthead />)
    advance(10 * SECOND)
    await backendAnswers()
    advance(31 * SECOND)
    expect(line(container)).toEqual(lineAt(ROLLOVER))
  })

  it('shows the new edition when the app comes back from the background', () => {
    deviceAt(OPENED, 0)
    const { container } = mount(<JogarMasthead />)
    // The clock moves on and the timers do not: the system froze the page.
    vi.setSystemTime(ROLLOVER + 30 * MINUTE)
    expect(line(container)).toEqual(lineAt(OPENED))
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'))
      vi.advanceTimersByTime(1)
    })
    expect(line(container)).toEqual(lineAt(ROLLOVER))
  })

  it('draws once a minute and leaves no timer behind', () => {
    deviceAt(at(12, 0), 0)
    const drawn = vi.fn()
    const { unmount } = mount(<Profiler id="masthead" onRender={drawn}><JogarMasthead /></Profiler>)
    drawn.mockClear()
    // Second by second: one act() over a whole minute would batch the draws of a faster timer into one.
    for (let second = 0; second < 600; second++) advance(SECOND)
    expect(drawn).toHaveBeenCalledTimes(10)
    document.dispatchEvent(new Event('visibilitychange'))
    unmount()
    expect(vi.getTimerCount()).toBe(0)
  })
})

it('a Daily started before the time was known ends on the day it started', async () => {
  deviceAt(at(2, 50), FAST)
  const onStart = vi.fn()
  mountHome(onStart)
  fireEvent.click(screen.getByRole('button', { name: /JOGAR O DESAFIO/ }))
  const config = onStart.mock.calls[0][0] as GameConfig
  const startedDay = challengeDayIndex(at(2, 50) + FAST)
  expect(config.daily).toBe(challengeNumber(startedDay))
  commitDailyDraftStart(config, null, null, { draft: [] } as never)
  await backendAnswers()
  recordDailyPerfectForConfig(config)
  expect(loadDailyStreak().last).toBe(startedDay)
  expect(dailyPerfectToday(groupForDaily(config.league, config.mode), startedDay)).toBe(true)
})
