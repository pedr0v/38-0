// @vitest-environment jsdom
import './dom-setup'
import { TextEncoder } from 'node:util'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Gtag = ReturnType<typeof vi.fn>

function setGtag(gtag: Gtag) {
  ;(window as typeof window & { gtag?: Gtag }).gtag = gtag
}

function eventCalls(gtag: Gtag, name: string): unknown[][] {
  return gtag.mock.calls.filter((call) => call[0] === 'event' && call[1] === name)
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

describe('analytics attribution', () => {
  it('captures sanitized first-touch context and keeps it after URL cleanup', async () => {
    history.replaceState(null, '', '/?source_page=Draft-Copa&content_id=Hero_CTA&utm_source=Newsletter&utm_medium=Email&utm_campaign=Launch-1&play=world-cup&unknown=secret&referral_id=%3Cscript%3E')
    const { captureAcquisitionContext } = await import('../src/analytics')

    expect(captureAcquisitionContext()).toEqual({
      source_page: 'draft-copa',
      campaign_id: 'launch-1',
      content_id: 'hero_cta',
      entry_type: 'play_link',
      traffic_source: 'newsletter',
      traffic_medium: 'email',
      challenge_id: 'world-cup',
    })

    history.replaceState(null, '', '/?source_page=wrong-second-touch')
    expect(captureAcquisitionContext()).toMatchObject({ source_page: 'draft-copa' })
    expect(JSON.parse(sessionStorage.getItem('38-0:analytics:session-context:v1')!)).not.toHaveProperty('unknown')
  })

  it('marks a direct session so a later internal URL cannot steal first touch', async () => {
    const { captureAcquisitionContext } = await import('../src/analytics')

    expect(captureAcquisitionContext('', '/')).toEqual({})
    expect(captureAcquisitionContext('?source_page=late-touch', '/')).toEqual({})
  })

  it('recognizes privacy-safe multiplayer invitation links without retaining the room code', async () => {
    history.replaceState(null, '', '/multi/ABC123?via=invite')
    const { captureAcquisitionContext } = await import('../src/analytics')
    const { publicRoomLink } = await import('../src/multiplayer')

    expect(captureAcquisitionContext()).toEqual({ entry_type: 'multiplayer_invite' })
    expect(publicRoomLink('ABC123')).toBe(`${location.origin}/multi/ABC123?via=invite`)
    expect(JSON.stringify(captureAcquisitionContext())).not.toContain('ABC123')
  })

  it('recognizes short room and challenge links without retaining the code or the link id', async () => {
    const { captureAcquisitionContext } = await import('../src/analytics')
    expect(captureAcquisitionContext('', '/s/abc123')).toEqual({ entry_type: 'multiplayer_invite' })
    expect(JSON.stringify(captureAcquisitionContext())).not.toMatch(/abc123/i)

    vi.resetModules()
    sessionStorage.clear()
    const fresh = await import('../src/analytics')
    expect(fresh.captureAcquisitionContext('', '/d/bcd1234')).toEqual({ entry_type: 'friend_challenge' })
    expect(JSON.stringify(fresh.captureAcquisitionContext())).not.toContain('bcd1234')
  })

  it('attaches a short-link author key as referral_id once, without overriding a campaign value', async () => {
    history.replaceState(null, '', '/d/bcd1234')
    const gtag = vi.fn()
    setGtag(gtag)
    const { attachReferralId, captureAcquisitionContext, trackEvent } = await import('../src/analytics')

    attachReferralId('<script>')
    expect(captureAcquisitionContext()).toEqual({ entry_type: 'friend_challenge' })
    attachReferralId('0123456789abcdef')
    attachReferralId('fedcba9876543210')
    trackEvent('share_link_opened', { kind: 'challenge', link_id: 'bcd1234', valid: true })
    expect(eventCalls(gtag, 'share_link_opened')[0][2]).toMatchObject({
      entry_type: 'friend_challenge',
      referral_id: '0123456789abcdef',
      kind: 'challenge',
      link_id: 'bcd1234',
    })
    expect(JSON.parse(sessionStorage.getItem('38-0:analytics:session-context:v1')!).context.referral_id).toBe('0123456789abcdef')

    vi.resetModules()
    sessionStorage.clear()
    history.replaceState(null, '', '/?referral_id=creator-7')
    const campaign = await import('../src/analytics')
    campaign.attachReferralId('0123456789abcdef')
    expect(campaign.captureAcquisitionContext().referral_id).toBe('creator-7')
  })

  it('auto-attaches attribution, locale, and new/returning lifecycle to product events', async () => {
    history.replaceState(null, '', '/?source_page=world-cup-draft&content_id=hero&entry_type=seo_landing')
    const gtag = vi.fn()
    setGtag(gtag)
    const { trackEvent } = await import('../src/analytics')

    trackEvent('draft_completed', { mode: 'classic-world-cup' })

    expect(eventCalls(gtag, 'draft_completed')).toHaveLength(1)
    expect(eventCalls(gtag, 'draft_completed')[0][2]).toMatchObject({
      source_page: 'world-cup-draft',
      content_id: 'hero',
      entry_type: 'seo_landing',
      player_type: 'new',
      locale: expect.any(String),
      mode: 'classic-world-cup',
    })
  })

  it('emits a tagged landing arrival exactly once', async () => {
    history.replaceState(null, '', '/?source_page=multiplayer&content_id=create_room&entry_type=seo_landing')
    const gtag = vi.fn()
    setGtag(gtag)
    const { initializeAnalytics } = await import('../src/analytics')

    initializeAnalytics()
    initializeAnalytics()

    expect(eventCalls(gtag, 'landing_arrived')).toHaveLength(1)
    expect(eventCalls(gtag, 'landing_arrived')[0][2]).toMatchObject({
      source_page: 'multiplayer',
      content_id: 'create_room',
    })
  })

  it('forwards global errors and rejections to the runtime recovery handler', async () => {
    const recoverRuntimeError = vi.fn()
    const { initializeAnalytics } = await import('../src/analytics')
    const windowError = new SyntaxError("Importing binding name 't' is not found.")
    const rejectionError = new SyntaxError('import not found: y')

    initializeAnalytics(recoverRuntimeError)
    window.dispatchEvent(new ErrorEvent('error', {
      error: windowError,
      message: windowError.message,
    }))
    const rejection = new Event('unhandledrejection')
    Object.defineProperty(rejection, 'reason', { value: rejectionError })
    window.dispatchEvent(rejection)

    expect(recoverRuntimeError).toHaveBeenNthCalledWith(1, windowError)
    expect(recoverRuntimeError).toHaveBeenNthCalledWith(2, rejectionError)
  })

  it('retains safe checkout attribution through a return that lost session context', async () => {
    history.replaceState(null, '', '/?source_page=draft-copa-do-mundo&content_id=member_cta&entry_type=seo_landing')
    const gtag = vi.fn()
    setGtag(gtag)
    const first = await import('../src/analytics')
    first.rememberPendingMembershipPurchase({ provider: 'asaas', cycle: 'monthly', method: 'pix' })

    sessionStorage.clear()
    history.replaceState(null, '', '/?paid=1')
    vi.resetModules()
    const returned = await import('../src/analytics')
    returned.trackMembershipPurchasedOnce()

    expect(eventCalls(gtag, 'membership_purchased')).toHaveLength(1)
    expect(eventCalls(gtag, 'membership_purchased')[0][2]).toMatchObject({
      source_page: 'draft-copa-do-mundo',
      content_id: 'member_cta',
      entry_type: 'seo_landing',
      provider: 'asaas',
      cycle: 'monthly',
      method: 'pix',
    })
  })
})

describe('analytics journeys and identity', () => {
  it('logs signed-in non-member CTA interest once per surface and device day', async () => {
    const insert = vi.fn().mockResolvedValue({ error: null })
    const maybeSingle = vi.fn().mockResolvedValue({
      data: { paid: false, paid_until: null },
      error: null,
    })
    const supabase = {
      auth: {
        getSession: vi.fn().mockResolvedValue({
          data: { session: { user: { id: 'user-1' } } },
        }),
      },
      from: vi.fn((table: string) => {
        if (table === 'profiles') {
          return {
            select: vi.fn(() => ({
              eq: vi.fn(() => ({ maybeSingle })),
            })),
          }
        }
        if (table === 'membership_cta_events') return { insert }
        throw new Error(`unexpected table: ${table}`)
      }),
    }
    vi.doMock('../src/lib/supabase', () => ({
      getSupabase: vi.fn().mockResolvedValue(supabase),
    }))
    const { trackEvent } = await import('../src/analytics')

    trackEvent('membership_cta_clicked', { surface: 'daily' })
    trackEvent('membership_cta_clicked', { surface: 'daily' })
    await vi.waitFor(() => expect(insert).toHaveBeenCalledTimes(1))

    trackEvent('membership_cta_clicked', { surface: 'benefits' })
    await vi.waitFor(() => expect(insert).toHaveBeenCalledTimes(2))
    // The Supabase column stays "source": only the outgoing GA4 event parameter is renamed.
    expect(insert).toHaveBeenNthCalledWith(1, { user_id: 'user-1', source: 'daily' })
    expect(insert).toHaveBeenNthCalledWith(2, { user_id: 'user-1', source: 'benefits' })
    expect([...Array(localStorage.length)].map((_, index) => localStorage.key(index)))
      .toEqual(expect.arrayContaining([
        expect.stringContaining(':daily'),
        expect.stringContaining(':benefits'),
      ]))
  })

  it('deduplicates virtual paths and records active time when navigating', async () => {
    const gtag = vi.fn()
    setGtag(gtag)
    const now = vi.spyOn(performance, 'now')
    now.mockReturnValueOnce(100).mockReturnValueOnce(450).mockReturnValueOnce(450)
    const { trackScreen } = await import('../src/analytics')

    trackScreen('home', 'pt')
    trackScreen('home', 'pt')
    trackScreen('benefits', 'pt')

    expect(eventCalls(gtag, 'page_view')).toHaveLength(2)
    expect(eventCalls(gtag, 'page_view')[1][2]).toMatchObject({
      page_path: '/pt/membro',
      screen_name: 'benefits',
      previous_screen: 'home',
    })
    expect(eventCalls(gtag, 'screen_engagement')).toHaveLength(1)
    expect(eventCalls(gtag, 'screen_engagement')[0][2]).toMatchObject({
      screen_name: 'home',
      next_screen: 'benefits',
      engagement_time_msec: 350,
      elapsed_time_msec: 350,
    })
  })

  it('tracks challenge, Squad Bank and public player profiles as real paths instead of Home', async () => {
    const gtag = vi.fn()
    setGtag(gtag)
    const { trackScreen } = await import('../src/analytics')

    trackScreen('challenge', 'en')
    trackScreen('squad_bank', 'en')
    trackScreen('player_profile', 'en')

    const views = eventCalls(gtag, 'page_view')
    expect(views[0][2]).toMatchObject({ page_path: '/en/challenge', screen_name: 'challenge' })
    expect(views[1][2]).toMatchObject({ page_path: '/en/squads', screen_name: 'squad_bank' })
    expect(views[2][2]).toMatchObject({ page_path: '/en/multi/user', screen_name: 'player_profile' })
  })

  it('hashes authenticated identity and never sends the raw account UUID', async () => {
    const gtag = vi.fn()
    setGtag(gtag)
    const originalTextEncoder = globalThis.TextEncoder
    const originalCrypto = globalThis.crypto
    Object.defineProperty(globalThis, 'TextEncoder', { configurable: true, value: TextEncoder })
    const digest = new Uint8Array([1, 2, 10, 255]).buffer
    Object.defineProperty(globalThis, 'crypto', {
      configurable: true,
      value: { subtle: { digest: vi.fn().mockResolvedValue(digest) } },
    })
    const { setAnalyticsIdentity } = await import('../src/analytics')

    try {
      await setAnalyticsIdentity('raw-supabase-user-id', {
        account_type: 'registered',
        membership_status: 'member',
        app_surface: 'web',
        preferred_locale: 'en',
      })
    } finally {
      Object.defineProperty(globalThis, 'TextEncoder', { configurable: true, value: originalTextEncoder })
      Object.defineProperty(globalThis, 'crypto', { configurable: true, value: originalCrypto })
    }

    expect(gtag).toHaveBeenNthCalledWith(1, 'set', { user_id: '01020aff' })
    expect(JSON.stringify(gtag.mock.calls)).not.toContain('raw-supabase-user-id')
    expect(gtag).toHaveBeenNthCalledWith(2, 'set', 'user_properties', {
      account_type: 'registered',
      membership_status: 'member',
      app_surface: 'web',
      preferred_locale: 'en',
    })
  })

  it('records one valid experiment exposure per session', async () => {
    const gtag = vi.fn()
    setGtag(gtag)
    const { trackExperimentExposure } = await import('../src/analytics')

    trackExperimentExposure({ experimentId: 'daily-first-v1', variant: 'treatment', eligibility: true })
    trackExperimentExposure({ experimentId: 'daily-first-v1', variant: 'treatment', eligibility: true })
    trackExperimentExposure({ experimentId: '<unsafe>', variant: 'control', eligibility: true })

    expect(eventCalls(gtag, 'experiment_exposed')).toHaveLength(1)
    expect(eventCalls(gtag, 'experiment_exposed')[0][2]).toMatchObject({
      experiment_id: 'daily-first-v1',
      variant: 'treatment',
      eligibility: true,
    })
  })
})
