// @vitest-environment jsdom
//
// When the Home asks the squad pool for the names of the Daily duel. A scheduled duel carries its
// names in the plan of the day, so only an unscheduled duel reads the pool; and the scheduled names
// follow the day when it turns with the Home on screen.
import './dom-setup'
import { act, cleanup, render } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

vi.mock('../src/lib/supabase', () => ({ getSupabase: vi.fn() }))

vi.mock('../src/dailyDuelNames', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/dailyDuelNames')>()
  return { ...actual, loadDailyDuelNames: vi.fn(actual.loadDailyDuelNames) }
})

import { loadDailyDuelNames } from '../src/dailyDuelNames'
import { resetDailyHomeForTests } from '../src/dailyHome'
import { setLang } from '../src/i18n'
import { Home } from '../src/screens/Home'

const noop = () => {}
const loadNames = vi.mocked(loadDailyDuelNames)

// No auth provider: the Home runs on the signed-out fallback, cloud off, so no leaderboard loads.
const renderHome = () => render(createElement(Home, { onStart: noop, onContinue: noop, onTrophies: noop }))
const title = (container: HTMLElement) => container.querySelector<HTMLElement>('#home-daily-title')!

beforeEach(() => {
  localStorage.clear()
  setLang('pt')
  resetDailyHomeForTests()
  loadNames.mockClear()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

it('reads the squad pool for the names of an unscheduled duel only', async () => {
  // 2026-07-18 has a scheduled duel, 2026-07-01 has no duel, 2026-11-05 has an unscheduled one.
  const days: Array<[at: number, loads: number]> = [[Date.UTC(2026, 6, 18, 12), 0], [Date.UTC(2026, 6, 1, 12), 0], [Date.UTC(2026, 10, 5, 12), 1]]
  for (const [day, loads] of days) {
    vi.setSystemTime(day)
    loadNames.mockClear()
    const view = renderHome()
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(loadNames, new Date(day).toISOString()).toHaveBeenCalledTimes(loads)
    view.unmount()
  }
})

it('shows the names of the new scheduled duel when the day turns at 03:00 UTC', () => {
  vi.setSystemTime(Date.UTC(2026, 6, 18, 2, 58))
  const { container } = renderHome()
  expect(title(container).textContent).toBe('🇦🇷 Emiliano Martínez × Unai Simón 🇪🇸')

  act(() => { vi.advanceTimersByTime(3 * 60_000) })
  expect(title(container).textContent).toBe('🇦🇷 Enzo Fernández × Rodri 🇪🇸')
  expect(loadNames).not.toHaveBeenCalled()
})
