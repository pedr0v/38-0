// @vitest-environment jsdom
import './dom-setup'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const KEY = '38-0:short-link-requests:v1'
const HOUR = 60 * 60 * 1000
const NOW = Date.UTC(2026, 11, 22, 12)

// A page load: the list kept in memory starts empty.
async function load() {
  vi.resetModules()
  return import('../src/shortLinkBudget')
}

function refuseStorage(...methods: ('getItem' | 'setItem')[]) {
  const store = Object.hasOwn(localStorage, 'setItem') ? localStorage : Storage.prototype
  for (const method of methods) {
    vi.spyOn(store, method).mockImplementation(() => { throw new DOMException('denied', 'SecurityError') })
  }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
  localStorage.clear()
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('short links asked for before the player shares', () => {
  it('allows six campaigns in a moving window of 24 hours, across page loads', async () => {
    for (let n = 0; n < 6; n++) {
      const budget = await load()
      expect(budget.mayAskShortLinkEarly(`c${n}`)).toBe(true)
      budget.countShortLinkRequest(`c${n}`)
      vi.setSystemTime(Date.now() + HOUR)
    }
    const budget = await load()
    expect(budget.mayAskShortLinkEarly('new')).toBe(false)
    vi.setSystemTime(NOW + 24 * HOUR - 1)
    expect(budget.mayAskShortLinkEarly('new')).toBe(false)
    // The first request leaves the window, and gives back one place, not six.
    vi.setSystemTime(NOW + 24 * HOUR)
    expect(budget.mayAskShortLinkEarly('new')).toBe(true)
    budget.countShortLinkRequest('new')
    expect(budget.mayAskShortLinkEarly('another')).toBe(false)
  })

  it('counts a campaign once and lets it ask again', async () => {
    const budget = await load()
    for (let n = 0; n < 6; n++) budget.countShortLinkRequest('same')
    expect(budget.mayAskShortLinkEarly('new')).toBe(true)
    for (let n = 0; n < 5; n++) budget.countShortLinkRequest(`c${n}`)
    expect(budget.mayAskShortLinkEarly('new')).toBe(false)
    expect(budget.mayAskShortLinkEarly('same')).toBe(true)
  })

  it.each([
    ['text that is not JSON', '{oops'],
    ['another type', '{"at":1}'],
    ['null', 'null'],
    ['a list of other things', JSON.stringify([null, 7, 'x', { token: 'a' }, { token: 3, at: NOW }, { token: 'b', at: 'today' }, [], {}])],
  ])('starts over from a stored value that is %s', async (_what, stored) => {
    localStorage.setItem(KEY, stored)
    const budget = await load()
    expect(budget.mayAskShortLinkEarly('new')).toBe(true)
    budget.countShortLinkRequest('new')
    expect(JSON.parse(localStorage.getItem(KEY)!)).toEqual([{ token: 'new', at: NOW }])
  })

  it.each([
    ['reads and writes', ['getItem', 'setItem']],
    ['writes only', ['setItem']],
  ] as const)('counts in memory when the browser refuses storage: %s', async (_what, methods) => {
    localStorage.setItem(KEY, JSON.stringify([{ token: 'stored', at: NOW }]))
    refuseStorage(...methods)
    const budget = await load()
    for (let n = 0; n < 6; n++) budget.countShortLinkRequest(`c${n}`)
    expect(budget.mayAskShortLinkEarly('new')).toBe(false)
    expect(budget.mayAskShortLinkEarly('c5')).toBe(true)
  })

  it('still counts the requests made before the clock went back', async () => {
    const budget = await load()
    for (let n = 0; n < 6; n++) budget.countShortLinkRequest(`c${n}`)
    vi.setSystemTime(NOW - HOUR)
    expect(budget.mayAskShortLinkEarly('new')).toBe(false)
  })

  it('does not wait for the day of a clock that was far ahead', async () => {
    const budget = await load()
    vi.setSystemTime(NOW + 400 * 24 * HOUR)
    for (let n = 0; n < 6; n++) budget.countShortLinkRequest(`c${n}`)
    vi.setSystemTime(NOW)
    expect(budget.mayAskShortLinkEarly('new')).toBe(true)
  })

  it('keeps a short list on the device', async () => {
    const budget = await load()
    for (let n = 0; n < 50; n++) budget.countShortLinkRequest(`c${n}`)
    expect(JSON.parse(localStorage.getItem(KEY)!)).toHaveLength(30)
    expect(budget.mayAskShortLinkEarly('new')).toBe(false)
  })
})
