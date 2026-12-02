// @vitest-environment jsdom
import './dom-setup'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// `checkout_returned` (PostHog only): the tab is back on the site after it left for a hosted
// checkout, with the time spent on the provider's page. It tells a buyer who left at the sight of
// the payment page (seconds) from one who tried to pay (t_98c1393c).

const capture = vi.fn()

async function loadAnalytics() {
  vi.doMock('../src/posthog', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../src/posthog')>()),
    capturePosthog: capture,
  }))
  return import('../src/analytics')
}

/** A new load of the site in the same tab: fresh modules, the URL the browser lands on. */
async function reloadAt(url: string) {
  history.replaceState(null, '', url)
  vi.resetModules()
  const analytics = await loadAnalytics()
  analytics.initializeAnalytics()
  return analytics
}

function returns() {
  return capture.mock.calls.filter(([name]) => name === 'checkout_returned').map(([, properties]) => properties)
}

const START = new Date('2026-11-18T19:00:00Z').getTime()

beforeEach(() => {
  vi.resetModules()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(START)
  capture.mockReset()
  sessionStorage.clear()
  localStorage.clear()
  history.replaceState(null, '', '/')
})

afterEach(() => {
  vi.useRealTimers()
  vi.doUnmock('../src/posthog')
})

async function leaveFor(provider: string, cycle = 'annual', method = 'card') {
  const analytics = await loadAnalytics()
  analytics.rememberPendingMembershipPurchase({ provider, cycle, method })
}

describe('checkout_returned', () => {
  it('counts a Back from the Asaas page once, with the seconds spent there', async () => {
    await leaveFor('asaas')
    vi.setSystemTime(START + 6_400)
    await reloadAt('/')

    expect(returns()).toEqual([expect.objectContaining({
      provider: 'asaas', cycle: 'annual', method: 'card', product: 'membership', seconds_away: 6, return_via: 'back',
    })])

    // Another load of the same tab is not another return.
    vi.setSystemTime(START + 60_000)
    await reloadAt('/')
    expect(returns()).toHaveLength(1)
  })

  it.each([
    ['/?paid=1', 'success_url'],
    ['/?paid=0', 'cancel_url'],
  ])('names the provider link the buyer came back through: %s', async (url, via) => {
    await leaveFor('asaas', 'monthly')
    vi.setSystemTime(START + 95_000)
    await reloadAt(url)
    expect(returns()).toEqual([expect.objectContaining({ cycle: 'monthly', seconds_away: 95, return_via: via })])
  })

  it('counts a page the browser restores from its back-forward cache', async () => {
    const analytics = await loadAnalytics()
    analytics.initializeAnalytics()
    analytics.rememberPendingMembershipPurchase({ provider: 'stripe', cycle: 'monthly', method: 'card' })
    vi.setSystemTime(START + 4_000)

    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: false }))
    expect(returns()).toEqual([])
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
    expect(returns()).toEqual([expect.objectContaining({ provider: 'stripe', seconds_away: 4, return_via: 'back' })])
  })

  it('says nothing for a checkout that never left the site, another tab, or a checkout of hours ago', async () => {
    // The Woovi PIX opens on the site: there is no provider page to come back from.
    await leaveFor('woovi', 'monthly', 'pix')
    await reloadAt('/')
    expect(returns()).toEqual([])

    // A tab that did not open the checkout (sessionStorage is per tab).
    await leaveFor('asaas')
    sessionStorage.clear()
    await reloadAt('/')
    expect(returns()).toEqual([])

    // Past two hours the return no longer tells about that payment page.
    await leaveFor('asaas')
    vi.setSystemTime(START + 2 * 60 * 60 * 1000 + 1_000)
    await reloadAt('/')
    expect(returns()).toEqual([])
  })

  it('reads only the checkout this tab left for, after a newer one replaced it elsewhere', async () => {
    await leaveFor('asaas')
    // Another tab opened a newer checkout: the stored purchase is not the one of this tab.
    const away = sessionStorage.getItem('38-0:checkout-away')
    await leaveFor('asaas', 'monthly')
    sessionStorage.setItem('38-0:checkout-away', away!)
    await reloadAt('/')
    expect(returns()).toEqual([])
  })

  it('keeps no tab mark for a visitor who opted out of usage statistics', async () => {
    await leaveFor('asaas')
    expect(sessionStorage.getItem('38-0:checkout-away')).not.toBeNull()
    sessionStorage.clear()
    localStorage.clear()

    localStorage.setItem('38-0:analytics:opt-out:v1', '1')
    await leaveFor('asaas')
    expect(sessionStorage.getItem('38-0:checkout-away')).toBeNull()

    // The choice is undone on the provider's page (another tab): the checkout that left under it
    // still has no mark, so its way back is not counted.
    localStorage.removeItem('38-0:analytics:opt-out:v1')
    vi.setSystemTime(START + 6_000)
    await reloadAt('/?paid=0')
    expect(returns()).toEqual([])
  })

  it('reaches PostHog only, never GA4', async () => {
    const gtag = vi.fn()
    ;(window as typeof window & { gtag?: typeof gtag }).gtag = gtag
    await leaveFor('asaas')
    await reloadAt('/?paid=0')
    expect(returns()).toHaveLength(1)
    expect(gtag.mock.calls.filter(([, name]) => name === 'checkout_returned')).toEqual([])
    delete (window as typeof window & { gtag?: typeof gtag }).gtag
  })
})
