// @vitest-environment jsdom
import './dom-setup'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Gtag = ReturnType<typeof vi.fn>

function setGtag(gtag: Gtag) {
  ;(window as typeof window & { gtag?: Gtag }).gtag = gtag
}

function events(gtag: Gtag): { name: string; payload: Record<string, unknown> }[] {
  return gtag.mock.calls
    .filter((call) => call[0] === 'event')
    .map((call) => ({ name: call[1] as string, payload: call[2] as Record<string, unknown> }))
}

const EMAIL_REF = '3f2b8c1e-5a47-4d09-9e1b-7c6d5e4f3a2b'
const EMAIL_LANDING = `/?utm_source=email&utm_medium=email&utm_campaign=welcome-d0&utm_content=main&lang=pt&email_ref=${EMAIL_REF}`
const EMAIL_CAMPAIGN = 'utm_source=email&utm_medium=email&utm_campaign=welcome-d0&utm_content=main'

/** What the Home does on its first render: the address becomes the chosen competition only. */
function homeCleansTheAddress() {
  history.replaceState(null, '', '/?play=br-liga')
}

beforeEach(() => {
  vi.resetModules()
  sessionStorage.clear()
  localStorage.clear()
  history.replaceState(null, '', '/')
  delete (window as typeof window & { gtag?: Gtag }).gtag
})

afterEach(() => {
  vi.restoreAllMocks()
  delete (window as typeof window & { gtag?: Gtag }).gtag
})

describe('the campaign parameters GA4 reads', () => {
  it('keeps the UTM set and the Google Ads click ids, in a fixed order, and nothing else', async () => {
    const { ga4CampaignQuery, GA4_CAMPAIGN_PARAMS } = await import('../src/ga4Campaign')
    expect(GA4_CAMPAIGN_PARAMS).toEqual([
      'utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'utm_id',
      'utm_source_platform', 'utm_creative_format', 'utm_marketing_tactic',
      'gclid', 'gbraid', 'wbraid', 'dclid', 'gad_source', 'gad_campaignid',
    ])
    expect(ga4CampaignQuery(
      `?gclid=Cj0KCQ_x-1&play=world-cup&utm_campaign=Black%20Friday&email_ref=${EMAIL_REF}&utm_source=instagram`
        + '&lang=pt&desafio=abc&paid=1&referral_id=someone&utm_medium=social&gad_source=1&token=secret',
    )).toBe('utm_source=instagram&utm_medium=social&utm_campaign=Black+Friday&gclid=Cj0KCQ_x-1&gad_source=1')
    expect(ga4CampaignQuery('?gbraid=a&wbraid=b&dclid=c&utm_id=d&utm_term=e&gad_campaignid=9'))
      .toBe('utm_term=e&utm_id=d&gbraid=a&wbraid=b&dclid=c&gad_campaignid=9')
    for (const none of ['', '?', '?play=br-liga', '?utm_sourcex=a&xutm_source=b&UTM_SOURCE=c', `?email_ref=${EMAIL_REF}`]) {
      expect(ga4CampaignQuery(none), none).toBe('')
    }
  })

  it('drops a value that could be an email address, is empty, too long or not plain text', async () => {
    const { ga4CampaignQuery } = await import('../src/ga4Campaign')
    expect(ga4CampaignQuery('?utm_source=email&utm_content=reader%40example.com')).toBe('utm_source=email')
    expect(ga4CampaignQuery('?utm_source=&utm_medium=%20%20&utm_campaign=ok')).toBe('utm_campaign=ok')
    expect(ga4CampaignQuery(`?utm_source=ok&utm_campaign=${'a'.repeat(257)}`)).toBe('utm_source=ok')
    expect(ga4CampaignQuery(`?utm_campaign=${'a'.repeat(256)}`)).toBe(`utm_campaign=${'a'.repeat(256)}`)
    expect(ga4CampaignQuery('?utm_source=ok&utm_campaign=a%0Ab&utm_medium=x%00y')).toBe('utm_source=ok')
    // The first value of a repeated parameter counts, and the value is encoded again on the way out.
    expect(ga4CampaignQuery('?utm_source=a%26utm_medium%3Dforged&utm_source=second'))
      .toBe('utm_source=a%26utm_medium%3Dforged')
  })
})

describe('the landing campaign on an address', () => {
  it('replaces the query and the fragment of the address, and answers nothing without a campaign', async () => {
    const { captureGa4LandingCampaign, ga4LandingCampaignLocation, settleGa4LandingCampaign } = await import('../src/ga4Campaign')
    expect(ga4LandingCampaignLocation('https://38zero.com.br/pt/')).toBeUndefined()
    captureGa4LandingCampaign('?utm_source=email&play=br-liga')
    expect(ga4LandingCampaignLocation('https://38zero.com.br/pt/')).toBe('https://38zero.com.br/pt/?utm_source=email')
    expect(ga4LandingCampaignLocation('https://38zero.com.br/?play=br-liga#top')).toBe('https://38zero.com.br/?utm_source=email')
    for (const notAbsolute of ['/pt/', '', 'javascript:alert(1)']) {
      expect(ga4LandingCampaignLocation(notAbsolute), notAbsolute).toBeUndefined()
    }
    settleGa4LandingCampaign()
    expect(ga4LandingCampaignLocation('https://38zero.com.br/pt/')).toBeUndefined()
  })
})

describe('GA4 keeps the campaign of a visit that landed on the Home', () => {
  it('puts the UTM back on landing_arrived and on the first page_view, after the Home cleaned the address', async () => {
    history.replaceState(null, '', EMAIL_LANDING)
    const gtag = vi.fn()
    setGtag(gtag)
    // main.tsx: the email token leaves the address first, then analytics starts.
    const { captureEmailAttribution } = await import('../src/emailAttribution')
    captureEmailAttribution()
    const { initializeAnalytics, trackEvent, trackScreen } = await import('../src/analytics')
    initializeAnalytics()
    homeCleansTheAddress()
    trackScreen('home', 'pt')
    trackEvent('draft_completed', { mode: 'brasileirao' })
    trackScreen('benefits', 'pt')

    const sent = events(gtag)
    expect(sent.map((event) => event.name))
      .toEqual(['landing_arrived', 'page_view', 'draft_completed', 'screen_engagement', 'page_view'])
    const [landing, firstView, later, engagement, secondView] = sent
    expect(landing.payload.page_location).toBe(`${location.origin}/?${EMAIL_CAMPAIGN}`)
    expect(firstView.payload.page_path).toBe('/pt/')
    expect(firstView.payload.page_location).toBe(`${location.origin}/pt/?${EMAIL_CAMPAIGN}`)
    // After the first page_view the events keep their own address, as before.
    expect(later.payload).not.toHaveProperty('page_location')
    expect(engagement.payload).not.toHaveProperty('page_location')
    expect(secondView.payload.page_location).toBe(`${location.origin}/pt/membro`)
    // The token of the email, the language and the deep link never reach GA4 through this.
    const all = JSON.stringify(sent)
    expect(all).not.toContain(EMAIL_REF)
    expect(all).not.toContain('email_ref')
    expect(all).not.toContain('lang=')
    expect(all).not.toContain('play=')
    // The event parameters of the campaign are what they were.
    expect(landing.payload).toMatchObject({ campaign_id: 'welcome-d0', traffic_source: 'email', traffic_medium: 'email' })
  })

  it('keeps the click id of a Google ad, which has no UTM and sends no landing_arrived', async () => {
    history.replaceState(null, '', '/?gclid=Cj0KCQiA-test_123&gad_source=1&play=world-cup')
    const gtag = vi.fn()
    setGtag(gtag)
    const { initializeAnalytics, trackEvent, trackScreen } = await import('../src/analytics')
    initializeAnalytics()
    homeCleansTheAddress()
    // An event that happens before the first page_view is the first thing GA4 hears of the session.
    trackEvent('draft_completed', { mode: 'world-cup' })
    trackScreen('home', 'en')
    trackEvent('draft_completed', { mode: 'world-cup' })

    const sent = events(gtag)
    expect(sent.map((event) => event.name)).toEqual(['draft_completed', 'page_view', 'draft_completed'])
    expect(sent[0].payload.page_location).toBe(`${location.origin}/?gclid=Cj0KCQiA-test_123&gad_source=1`)
    expect(sent[1].payload.page_location).toBe(`${location.origin}/en/?gclid=Cj0KCQiA-test_123&gad_source=1`)
    expect(sent[2].payload).not.toHaveProperty('page_location')
  })

  it('changes nothing for a visit without a campaign', async () => {
    history.replaceState(null, '', '/?play=br-liga&source_page=guide&lang=pt')
    const gtag = vi.fn()
    setGtag(gtag)
    const { initializeAnalytics, trackEvent, trackScreen } = await import('../src/analytics')
    initializeAnalytics()
    homeCleansTheAddress()
    trackScreen('home', 'pt')
    trackEvent('draft_completed', { mode: 'brasileirao' })

    const sent = events(gtag)
    expect(sent.map((event) => event.name)).toEqual(['landing_arrived', 'page_view', 'draft_completed'])
    expect(sent[0].payload).not.toHaveProperty('page_location')
    expect(sent[1].payload.page_location).toBe(`${location.origin}/pt/`)
    expect(sent[2].payload).not.toHaveProperty('page_location')
  })

  it('reads the campaign once, from the address the visitor arrived on', async () => {
    history.replaceState(null, '', '/?utm_source=tiktok&utm_medium=social&utm_campaign=clip-1')
    const gtag = vi.fn()
    setGtag(gtag)
    const { initializeAnalytics, trackScreen } = await import('../src/analytics')
    initializeAnalytics()
    homeCleansTheAddress()
    // A second start (the function is safe to call again) must not read the clean address over it.
    initializeAnalytics()
    trackScreen('home', 'pt')
    // A reload of the clean address is a visit without a campaign.
    vi.resetModules()
    const reloaded = await import('../src/analytics')
    reloaded.initializeAnalytics()
    reloaded.trackScreen('home', 'pt')

    const views = events(gtag).filter((event) => event.name === 'page_view')
    expect(views.map((event) => event.payload.page_location)).toEqual([
      `${location.origin}/pt/?utm_source=tiktok&utm_medium=social&utm_campaign=clip-1`,
      `${location.origin}/pt/`,
    ])
  })

  it('holds the campaign for the first page_view that really goes to GA4', async () => {
    history.replaceState(null, '', '/?utm_source=email&utm_medium=broadcast&utm_campaign=news')
    const { initializeAnalytics, trackScreen } = await import('../src/analytics')
    // No gtag yet (native app, opt-out or a blocked tag): nothing is sent and nothing is spent.
    initializeAnalytics()
    homeCleansTheAddress()
    trackScreen('home', 'pt')
    const gtag = vi.fn()
    setGtag(gtag)
    trackScreen('ranking', 'pt')
    trackScreen('home', 'pt')

    const views = events(gtag).filter((event) => event.name === 'page_view')
    expect(views.map((event) => event.payload.page_location)).toEqual([
      `${location.origin}/pt/ranking?utm_source=email&utm_medium=broadcast&utm_campaign=news`,
      `${location.origin}/pt/`,
    ])
  })

  it('does not change what PostHog receives', async () => {
    history.replaceState(null, '', EMAIL_LANDING)
    const capturePosthog = vi.fn()
    vi.doMock('../src/posthog', async (importOriginal) => ({
      ...await importOriginal<typeof import('../src/posthog')>(),
      capturePosthog,
    }))
    try {
      const gtag = vi.fn()
      setGtag(gtag)
      const { initializeAnalytics, trackScreen } = await import('../src/analytics')
      initializeAnalytics()
      homeCleansTheAddress()
      trackScreen('home', 'pt')
      expect(capturePosthog).toHaveBeenCalled()
      for (const [, properties] of capturePosthog.mock.calls) {
        expect(JSON.stringify(properties)).not.toContain('utm_source=')
        expect(properties).not.toHaveProperty('page_location')
      }
      const pageview = capturePosthog.mock.calls.find(([, properties]) => '$current_url' in properties)
      expect(pageview?.[1].$current_url).toBe(`${location.origin}/pt/`)
    } finally {
      vi.doUnmock('../src/posthog')
    }
  })
})
