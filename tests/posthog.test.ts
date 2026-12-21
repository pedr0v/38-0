// @vitest-environment jsdom
import './dom-setup'
import { TextEncoder } from 'node:util'
import { gunzipSync, gzipSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  MAX_BODY_BYTES,
  MAX_DECODED_BYTES,
  MAX_FLAGS_BODY_BYTES,
  MAX_FLAGS_ID_LENGTH,
  MAX_FLAGS_PROPERTIES,
  MAX_FLAGS_PROPERTY_LENGTH,
  MAX_SNAPSHOT_BODY_BYTES,
  MAX_SNAPSHOT_DECODED_BYTES,
  proxyPosthog,
  posthogUpstreamUrl,
} from '../functions/ingest/[[path]]'
import { DEFAULT_EVENT_SAMPLING, eventRate, resetSamplingCacheForTests, samplePayload, sampleBucket, samplingTable } from '../functions/_ingest-sampling'
import { sanitizeCapture, sanitizeElementsChain, sanitizeUrl, scrubText, toPosthogEvent } from '../src/posthogEvents'

const KEY = 'phc_testKey1234567890'
const EMAIL = /[^\s@"]+@[^\s@"]+\.[a-z]{2,}/i
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

type FakePosthog = {
  init: ReturnType<typeof vi.fn>
  capture: ReturnType<typeof vi.fn>
  identify: ReturnType<typeof vi.fn>
  reset: ReturnType<typeof vi.fn>
  get_distinct_id: ReturnType<typeof vi.fn>
  get_property: ReturnType<typeof vi.fn>
  opt_out_capturing: ReturnType<typeof vi.fn>
  opt_in_capturing: ReturnType<typeof vi.fn>
  has_opted_out_capturing: ReturnType<typeof vi.fn>
}

function fakePosthog(initial: { distinctId?: string; userState?: string } = {}): FakePosthog {
  let distinctId = initial.distinctId ?? '0190b7a2-aaaa-7bbb-8ccc-0123456789ab'
  let userState: string | undefined = initial.userState
  return {
    init: vi.fn(),
    capture: vi.fn(),
    identify: vi.fn((id: string) => { distinctId = id; userState = 'identified' }),
    reset: vi.fn(() => { distinctId = 'new-anonymous-id'; userState = 'anonymous' }),
    get_distinct_id: vi.fn(() => distinctId),
    get_property: vi.fn((key: string) => (key === '$user_state' ? userState : undefined)),
    opt_out_capturing: vi.fn(),
    opt_in_capturing: vi.fn(),
    has_opted_out_capturing: vi.fn(() => false),
  }
}

async function loadModules(ph = fakePosthog()) {
  const posthog = await import('../src/posthog')
  const analytics = await import('../src/analytics')
  posthog.resetPosthogForTests()
  const load = () => posthog.loadPosthog(async () => ({ default: ph as never }))
  return { posthog, analytics, ph, load }
}

function captured(ph: FakePosthog, event: string): Record<string, unknown>[] {
  return ph.capture.mock.calls.filter((call) => call[0] === event).map((call) => call[1] as Record<string, unknown>)
}

beforeEach(() => {
  vi.resetModules()
  vi.unstubAllEnvs()
  sessionStorage.clear()
  localStorage.clear()
  history.replaceState(null, '', '/')
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

describe('GA → PostHog adapter', () => {
  it('merges the six share events into result_shared and drops the duplicate primary event', () => {
    for (const name of ['share_copy_clicked', 'share_whatsapp_clicked', 'share_x_clicked', 'share_native_clicked', 'share_image_saved'] as const) {
      expect(toPosthogEvent(name, { share_method: 'copy', daily_id: 120 })).toEqual({
        event: 'result_shared',
        properties: { share_method: 'copy', daily_id: 120 },
      })
    }
    expect(toPosthogEvent('share_primary_clicked', { share_method: 'copy' })).toBeNull()
  })

  it('sends match_played only for the first match of a campaign (the aha moment)', () => {
    expect(toPosthogEvent('match_played', { mode: 'libertadores', round: 1 })?.event).toBe('match_played')
    expect(toPosthogEvent('match_played', { mode: 'libertadores', round: 2 })).toBeNull()
  })

  it('cuts high-volume and redundant events', () => {
    for (const name of [
      'draft_pick', 'midseason_draft_pick', 'screen_engagement', 'web_vital', 'navigation_timing', 'ad_slot_visible',
      'ad_slot_outcome', 'landing_arrived', 'challenge_link_opened', 'language_changed', 'theme_changed',
      'game_start_clicked', 'daily_started', 'daily_completed', 'season_started', 'fast_forward_used',
      'friend_challenge_completed', 'challenge_completed', 'share_link_opened', 'auth_code_requested',
    ] as const) {
      expect(toPosthogEvent(name, {}), name).toBeNull()
    }
  })

  it('renames merged events and adds their distinguishing property', () => {
    expect(toPosthogEvent('auth_code_failed', { stage: 'captcha_missing' })).toEqual({
      event: 'auth_failed', properties: { stage: 'captcha_missing', method: 'email_code' },
    })
    expect(toPosthogEvent('checkout_started', { provider: 'asaas' })).toEqual({
      event: 'checkout_started', properties: { product: 'membership', provider: 'asaas' },
    })
    expect(toPosthogEvent('checkout_started', { provider: 'woovi', product: 'gift' })?.properties).toMatchObject({ product: 'gift' })
    // The plan and the tier of a checkout reach PostHog as they were sent.
    expect(toPosthogEvent('checkout_started', { provider: 'woovi', plan: 'patron-pix', tier: 'patron' })).toEqual({
      event: 'checkout_started', properties: { product: 'membership', provider: 'woovi', plan: 'patron-pix', tier: 'patron' },
    })
    expect(toPosthogEvent('membership_purchased', { provider: 'woovi' })?.properties).toMatchObject({ product: 'membership' })
    expect(toPosthogEvent('worldcup_callup_declined', { round: 3 })).toEqual({
      event: 'signing_window_completed', properties: { round: 3, kind: 'worldcup_callup', declined: true, signings: 0 },
    })
    expect(toPosthogEvent('midseason_draft_completed', { signings: 2 })?.properties).toMatchObject({ kind: 'midseason', signings: 2 })
    expect(toPosthogEvent('subscription_downgrade_scheduled', { rail: 'stripe' })).toEqual({
      event: 'subscription_changed', properties: { rail: 'stripe', action: 'downgrade_scheduled' },
    })
    expect(toPosthogEvent('discord_link_completed', { surface: 'discord_oauth' })?.event).toBe('discord_linked')
    expect(toPosthogEvent('spectate_started', { surface: 'lobby', competition: 'x' })).toEqual({
      event: 'multiplayer_join_completed',
      properties: { competition: 'x', join_source: 'lobby', participant_role: 'spectator' },
    })
  })

  it('sends the sight of the Patrono card as it is', () => {
    const seen = { surface: 'benefits', offer_version: 'two-tier-1c', member: true, patron: false }
    expect(toPosthogEvent('patron_card_viewed', seen)).toEqual({ event: 'patron_card_viewed', properties: seen })
  })

  it('does not double count gifts: the generic checkout events carry product=gift', () => {
    expect(toPosthogEvent('gift_started', { tier: 'member' })).toBeNull()
    expect(toPosthogEvent('gift_paid', { tier: 'patron' })).toBeNull()
  })

  it('counts a fast-forward before the first match as the first match', () => {
    expect(toPosthogEvent('fast_forward_used', { mode: 'champions', surface: 'skip_to_end', round: 1 })).toEqual({
      event: 'match_played',
      properties: { mode: 'champions', surface: 'skip_to_end', round: 1, fast_forward: true },
    })
    expect(toPosthogEvent('fast_forward_used', { mode: 'champions', round: 5 })).toBeNull()
  })

  it('turns store links into app_download_clicked and ignores other outbound links', () => {
    expect(toPosthogEvent('outbound_clicked', { link_domain: 'apps.apple.com', link_type: 'external' })).toEqual({
      event: 'app_download_clicked', properties: { surface: 'link', store: 'app_store' },
    })
    expect(toPosthogEvent('outbound_clicked', { link_domain: 'play.google.com' })?.properties).toMatchObject({ store: 'google_play' })
    expect(toPosthogEvent('outbound_clicked', { link_domain: 'discord.gg' })).toBeNull()
  })

  it('never forwards the GA debug flag', () => {
    expect(toPosthogEvent('draft_started', { mode: 'champions', debug_mode: true })?.properties).toEqual({ mode: 'champions' })
  })
})

describe('URL and payload sanitizing (before_send)', () => {
  it('drops the hash, private parameters and unsafe values, and masks codes in the path', () => {
    expect(sanitizeUrl('https://38zero.com.br/?email_ref=abc123&utm_source=x&utm_campaign=libertadores-final#access_token=eyJabc'))
      .toBe('https://38zero.com.br/?utm_source=x&utm_campaign=libertadores-final')
    expect(sanitizeUrl('https://38zero.com.br/?desafio=eyJsZWFndWUiOiJicmFzaWwifQ&paid=1&account=1&discord=ok'))
      .toBe('https://38zero.com.br/')
    expect(sanitizeUrl('https://38zero.com.br/multi/ABC123?via=invite')).toBe('https://38zero.com.br/multi/:code?via=invite')
    // The iOS app's WebView origin is ours too (#4); other custom schemes are dropped.
    expect(sanitizeUrl('capacitor://localhost/multi/ABC123?via=invite&code=x#access_token=eyJabc')).toBe('capacitor://localhost/multi/:code?via=invite')
    expect(sanitizeUrl('capacitor://evil/pt')).toBe('')
    expect(sanitizeUrl('https://localhost/s/QWERTY')).toBe('https://localhost/s/:code')
    expect(sanitizeUrl('https://38nil.fun/multi/user')).toBe('https://38nil.fun/multi/user')
    expect(sanitizeUrl('https://38zero.com.br/s/QWERTY')).toBe('https://38zero.com.br/s/:code')
    expect(sanitizeUrl('https://8nil.fun/d/k3j4h5')).toBe('https://8nil.fun/d/:id')
    expect(sanitizeUrl('https://38zero.com.br/?utm_content=resultado-2026-10-29.&utm_medium=pedro%40mail.com'))
      .toBe('https://38zero.com.br/?utm_content=resultado-2026-10-29.')
    expect(sanitizeUrl('/pt/multi?lang=pt')).toBe('/pt/multi?lang=pt')
  })

  it('masks league invite keys, user keys and profile slugs', () => {
    expect(sanitizeUrl('https://38zero.com.br/liga/ABCD2345')).toBe('https://38zero.com.br/liga/:key')
    expect(sanitizeUrl(`https://38zero.com.br/u/${'ab'.repeat(32)}`)).toBe('https://38zero.com.br/u/:key')
    expect(sanitizeUrl('https://38zero.com.br/multi/user/fixture-player')).toBe('https://38zero.com.br/multi/user/:slug')
    expect(sanitizeUrl(`/somewhere/${'f'.repeat(40)}/x`)).toBe('/somewhere/:id/x')
    expect(sanitizeUrl('/pt/escalacao/brasileirao-2026/desafio')).toBe('/pt/escalacao/brasileirao-2026/desafio')
  })

  it('keeps only the origin of third-party referrers and rejects non-http URLs', () => {
    expect(sanitizeUrl('https://www.google.com/search?q=38+a+0+pedro@mail.com')).toBe('https://www.google.com')
    expect(sanitizeUrl('javascript:alert(1)')).toBe('')
  })

  it('replay mask: sanitizes the page URL, never empty, and drops every network request', async () => {
    const { maskReplayRequest } = await import('../src/posthog')
    // The recorder hands the mask partial entries (a page has only its name), so the fixtures are partial too.
    const mask = (request: Partial<Parameters<typeof maskReplayRequest>[0]>) => maskReplayRequest(request as Parameters<typeof maskReplayRequest>[0])
    expect(mask({ name: 'https://38zero.com.br/multi/ROOM42?invite=x#access_token=y' }))
      .toEqual({ name: 'https://38zero.com.br/multi/:code' })
    // The iOS app page (capacitor://localhost) is our own origin and keeps its masked URL; another
    // capacitor host falls back to the masked path instead of '' (the recorder would drop the meta event).
    expect(mask({ name: 'capacitor://localhost/liga/ABCD2345?invite=x' })).toEqual({ name: 'capacitor://localhost/liga/:key' })
    expect(mask({ name: 'capacitor://evil/liga/ABCD2345?invite=x' })).toEqual({ name: '/liga/:key' })
    expect(mask({ name: 'javascript:alert(1)' })).toEqual({ name: '/' })
    // Network plugin requests always carry more than the name.
    const url = 'https://abc.supabase.co/rest/v1/multiplayer_rooms?code=eq.ROOM42'
    expect(mask({ name: url, method: undefined, initiatorType: 'fetch', entryType: 'resource' })).toBeNull()
    expect(mask({ name: url, method: 'GET' })).toBeNull()
    expect(mask({ name: url, entryType: 'serverTiming' })).toBeNull()
    expect(mask({ name: url, isInitial: true })).toBeNull()
  })

  it('keeps the SDK $direct referrer sentinel instead of turning it into a path', () => {
    expect(sanitizeUrl('$direct')).toBe('$direct')
    const result = sanitizeCapture({
      event: '$pageview',
      properties: {
        $referrer: '$direct',
        $session_entry_referrer: '$direct',
        $referring_domain: '$direct',
      },
      $set_once: { $initial_referrer: '$direct', $initial_referring_domain: '$direct' },
    })
    expect(result.properties).toEqual({
      $referrer: '$direct',
      $session_entry_referrer: '$direct',
      $referring_domain: '$direct',
    })
    expect(result.$set_once).toEqual({ $initial_referrer: '$direct', $initial_referring_domain: '$direct' })

    const external = sanitizeCapture({
      event: '$pageview',
      properties: {
        $referrer: 'https://www.instagram.com/p/abc/?igsh=123',
        $session_entry_referrer: 'https://t.co/xyz?amp=1',
      },
      $set_once: { $initial_referrer: 'https://www.google.com/search?q=pedro@mail.com' },
    })
    expect(external.properties).toEqual({
      $referrer: 'https://www.instagram.com',
      $session_entry_referrer: 'https://t.co',
    })
    expect(external.$set_once).toEqual({ $initial_referrer: 'https://www.google.com' })
  })

  it('scrubs e-mails, raw UUIDs and tokens from event, $set and $set_once properties', () => {
    const rawUuid = '3f2a9c1e-5b7d-4e8f-9a0b-1c2d3e4f5a6b'
    const result = sanitizeCapture({
      uuid: '0190b7a2-aaaa-7bbb-8ccc-0123456789ab',
      event: 'auth_failed',
      properties: {
        distinct_id: '0190b7a2-aaaa-7bbb-8ccc-0123456789ab',
        $device_id: '0190b7a2-aaaa-7bbb-8ccc-0123456789ab',
        $current_url: 'https://38zero.com.br/?email_ref=x#access_token=y',
        $referrer: 'https://www.instagram.com/p/abc/?igsh=123',
        stage: `failed for pedro@example.com ${rawUuid}`,
        detail: 'token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijklmnop',
        email: 'pedro@example.com',
        room_code: 'ABC123',
      },
      $set: { email: 'pedro@example.com', preferred_locale: 'pt', note: rawUuid },
      $set_once: {
        $initial_current_url: 'https://38zero.com.br/multi/ABC123?via=invite&nick=Pedro',
        $initial_utm_content: 'ana@example.com',
      },
    })
    expect(result.properties).toEqual({
      distinct_id: '0190b7a2-aaaa-7bbb-8ccc-0123456789ab',
      $device_id: '0190b7a2-aaaa-7bbb-8ccc-0123456789ab',
      $current_url: 'https://38zero.com.br/',
      $referrer: 'https://www.instagram.com',
      stage: 'failed for [email] [uuid]',
      detail: 'token [token]',
    })
    expect(result.$set).toEqual({ preferred_locale: 'pt', note: '[uuid]' })
    expect(result.$set_once).toEqual({
      $initial_current_url: 'https://38zero.com.br/multi/:code?via=invite',
      $initial_utm_content: '[email]',
    })
  })

  // posthog-js derives these before before_send: ph_keyword is the q= of a search engine referrer
  // and the click ids come from the landing URL (and the li_fat_id cookie).
  it('drops the search term and ad click ids, with and without the $session_entry_ / $initial_ prefix', () => {
    const derived = {
      ph_keyword: 'ana silva cpf 12345678900',
      $session_entry_ph_keyword: 'ana silva cpf 12345678900',
      gclid: 'abc123',
      $session_entry_gclid: 'abc123',
      fbclid: 'fb456',
      $session_entry_fbclid: 'fb456',
      MSCLKID: 'ms789',
      li_fat_id: 'li1',
      ttclid: 'tt1',
      _kx: 'kx1',
    }
    const result = sanitizeCapture({
      event: '$pageview',
      properties: { ...derived, $search_engine: 'bing', utm_source: 'bing', gad_source: '1' },
      $set: { ...derived, plan: 'free' },
      $set_once: {
        $initial_ph_keyword: 'ana silva cpf 12345678900',
        $initial_gclid: 'abc123',
        $initial_msclkid: 'ms789',
        $initial_utm_source: 'bing',
      },
    })
    expect(result.properties).toEqual({ $search_engine: 'bing', utm_source: 'bing', gad_source: '1' })
    expect(result.$set).toEqual({ plan: 'free' })
    expect(result.$set_once).toEqual({ $initial_utm_source: 'bing' })
  })

  it('keeps the quotes of $elements_chain intact around a scrubbed e-mail', () => {
    expect(sanitizeElementsChain('a.cta:attr__title="ana@example.com"href="/?play=x&fbclid=z"text="Jogar"'))
      .toBe('a.cta:attr__title="[email]"href="/?play=x"text="Jogar"')
  })
})

describe('PostHog loader', () => {
  it('stays off and never throws without a key (fail-open)', async () => {
    const { posthog, analytics } = await loadModules()
    expect(posthog.posthogConfigured()).toBe(false)
    posthog.installPosthog()
    analytics.trackEvent('draft_started', { mode: 'champions' })
    analytics.trackScreen('home', 'pt')
    expect(posthog.posthogQueueForTests()).toHaveLength(0)
    const importer = vi.fn()
    await posthog.loadPosthog(importer)
    expect(importer).not.toHaveBeenCalled()
  })

  it('rejects a value that is not a project key', async () => {
    vi.stubEnv('VITE_POSTHOG_KEY', 'phx_personal_key_should_never_be_here')
    const { posthog } = await loadModules()
    expect(posthog.posthogConfigured()).toBe(false)
  })

  it('queues events until the lazy SDK loads, then sends them with the super properties', async () => {
    vi.stubEnv('VITE_POSTHOG_KEY', KEY)
    const { analytics, ph, load } = await loadModules()
    const { setLang } = await import('../src/i18n')
    setLang('pt')
    analytics.trackEvent('draft_started', { mode: 'libertadores', manager: false }, { daily: true, daily_id: 300, surface: 'daily_card' })
    expect(ph.capture).not.toHaveBeenCalled()
    await load()

    expect(ph.init).toHaveBeenCalledTimes(1)
    const [key, config] = ph.init.mock.calls[0]
    expect(key).toBe(KEY)
    expect(config).toMatchObject({
      api_host: '/ingest',
      persistence: 'localStorage',
      person_profiles: 'identified_only',
      autocapture: false,
      capture_pageview: false,
      capture_pageleave: false,
      disable_session_recording: true,
      advanced_disable_flags: true,
      disable_capture_url_hashes: true,
    })
    expect(captured(ph, 'draft_started')[0]).toMatchObject({
      mode: 'libertadores',
      manager: false,
      daily: true,
      daily_id: 300,
      surface: 'daily_card',
      app: '38zero',
      platform: 'web',
      locale: 'pt-BR',
      env: 'dev',
      site_host: 'other',
      player_type: 'new',
    })
    expect(captured(ph, 'draft_started')[0].app_version).toMatch(/^\d{4}-\d{2}-\d{2}\.\d+/)
  })

  it('keeps the GA4 payload unchanged by PostHog-only parameters', async () => {
    vi.stubEnv('VITE_POSTHOG_KEY', KEY)
    const gtag = vi.fn()
    ;(window as typeof window & { gtag?: unknown }).gtag = gtag
    const { analytics } = await loadModules()
    analytics.trackEvent('season_completed', { mode: 'champions', points: 30 }, { daily: true, matches_played: 13 })
    delete (window as typeof window & { gtag?: unknown }).gtag
    const payload = gtag.mock.calls[0][2] as Record<string, unknown>
    expect(payload).toMatchObject({ mode: 'champions', points: 30 })
    expect(payload).not.toHaveProperty('daily')
    expect(payload).not.toHaveProperty('matches_played')
  })

  it('fails open when the SDK chunk is blocked or the SDK throws', async () => {
    vi.stubEnv('VITE_POSTHOG_KEY', KEY)
    const { posthog, analytics } = await loadModules()
    analytics.trackEvent('draft_started', { mode: 'champions' })
    await expect(posthog.loadPosthog(async () => { throw new Error('blocked') })).resolves.toBeUndefined()
    expect(posthog.posthogQueueForTests()).toHaveLength(0)
    expect(() => analytics.trackEvent('draft_completed', { mode: 'champions' })).not.toThrow()

    vi.resetModules()
    const throwing = fakePosthog()
    throwing.capture.mockImplementation(() => { throw new Error('sdk bug') })
    const second = await loadModules(throwing)
    await second.load()
    expect(() => second.analytics.trackEvent('draft_completed', { mode: 'champions' })).not.toThrow()
  })

  it('sends SPA pageviews with the virtual path, except draft and match screens', async () => {
    vi.stubEnv('VITE_POSTHOG_KEY', KEY)
    const { analytics, ph, load } = await loadModules()
    await load()
    analytics.trackScreen('home', 'pt')
    analytics.trackScreen('draft', 'pt', { league: 'brasileirao', mode: 'pontos' } as never)
    analytics.trackScreen('ranking', 'en', { rankingMode: 'multiplayer' })
    const views = captured(ph, '$pageview')
    expect(views).toHaveLength(2)
    expect(views[0]).toMatchObject({ $pathname: '/pt/', screen_name: 'home' })
    expect(views[1]).toMatchObject({ $pathname: '/en/ranking/multiplayer', screen_name: 'ranking', ranking_mode: 'multiplayer' })
    expect(String(views[1].$current_url)).toMatch(/\/en\/ranking\/multiplayer$/)
  })

  it('respects the opt-out stored by the privacy page, for PostHog and before_send', async () => {
    vi.stubEnv('VITE_POSTHOG_KEY', KEY)
    localStorage.setItem('38-0:analytics:opt-out:v1', '1')
    const { posthog, analytics, ph, load } = await loadModules()
    analytics.trackEvent('draft_started', { mode: 'champions' })
    await load()
    expect(ph.init).not.toHaveBeenCalled()
    expect(posthog.beforeSend({ uuid: 'u', event: 'x', properties: {} })).toBeNull()
  })

  it('setAnalyticsOptOut stops a running SDK and is remembered', async () => {
    vi.stubEnv('VITE_POSTHOG_KEY', KEY)
    const { posthog, analytics, ph, load } = await loadModules()
    await load()
    posthog.setAnalyticsOptOut(true)
    analytics.trackEvent('draft_started', { mode: 'champions' })
    expect(ph.opt_out_capturing).toHaveBeenCalled()
    expect(captured(ph, 'draft_started')).toHaveLength(0)
    expect(localStorage.getItem('38-0:analytics:opt-out:v1')).toBe('1')
  })

  it('samples devices deterministically and tags the rate', async () => {
    vi.stubEnv('VITE_POSTHOG_KEY', KEY)
    vi.stubEnv('VITE_POSTHOG_SAMPLE_RATE', '0.5')
    localStorage.setItem('38-0:analytics:sample-bucket:v1', '0.7')
    let modules = await loadModules()
    expect(modules.posthog.deviceInSample()).toBe(false)
    expect(modules.posthog.beforeSend({ uuid: 'u', event: 'x', properties: {} })).toBeNull()

    vi.resetModules()
    localStorage.setItem('38-0:analytics:sample-bucket:v1', '0.2')
    modules = await loadModules()
    expect(modules.posthog.deviceInSample()).toBe(true)
    expect(modules.posthog.posthogSuperProperties()).toMatchObject({ sample_rate: 0.5 })

    vi.resetModules()
    localStorage.removeItem('38-0:analytics:sample-bucket:v1')
    modules = await loadModules()
    const first = modules.posthog.deviceInSample()
    expect(modules.posthog.deviceInSample()).toBe(first)
    expect(Number(localStorage.getItem('38-0:analytics:sample-bucket:v1'))).toBeGreaterThanOrEqual(0)
  })

  it('ignores an invalid sample rate', async () => {
    vi.stubEnv('VITE_POSTHOG_SAMPLE_RATE', '2')
    const { posthog } = await loadModules()
    expect(posthog.posthogSampleRate()).toBe(1)
  })
})

describe('first-touch attribution (first_*)', () => {
  it('keeps the first campaign across sessions, direct visits and later campaigns', async () => {
    vi.stubEnv('VITE_POSTHOG_KEY', KEY)
    history.replaceState(null, '', '/?utm_source=x&utm_medium=social&utm_campaign=qa-test&utm_content=t1')
    let modules = await loadModules()
    await modules.load()
    modules.analytics.trackEvent('draft_started', { mode: 'champions' })
    expect(captured(modules.ph, 'draft_started')[0]).toMatchObject({
      campaign_id: 'qa-test',
      content_id: 't1',
      traffic_source: 'x',
      first_campaign_id: 'qa-test',
      first_content_id: 't1',
      first_traffic_source: 'x',
      first_traffic_medium: 'social',
    })
    expect(captured(modules.ph, 'draft_started')[0].first_touch_date).toMatch(/^\d{4}-\d{2}-\d{2}$/)

    // New session (tab closed), direct visit: only the first_* survive.
    vi.resetModules()
    sessionStorage.clear()
    history.replaceState(null, '', '/')
    modules = await loadModules()
    await modules.load()
    modules.analytics.trackEvent('draft_started', { mode: 'champions' })
    const direct = captured(modules.ph, 'draft_started')[0]
    expect(direct).toMatchObject({ first_campaign_id: 'qa-test', first_content_id: 't1' })
    expect(direct).not.toHaveProperty('campaign_id')

    // A later campaign is a session touch, not a new first touch.
    vi.resetModules()
    sessionStorage.clear()
    history.replaceState(null, '', '/?utm_source=instagram&utm_campaign=other')
    modules = await loadModules()
    await modules.load()
    modules.analytics.trackEvent('draft_started', { mode: 'champions' })
    expect(captured(modules.ph, 'draft_started')[0]).toMatchObject({
      campaign_id: 'other', traffic_source: 'instagram', first_campaign_id: 'qa-test', first_traffic_source: 'x',
    })
  })

  it('does not create a first touch for direct or organic traffic', async () => {
    history.replaceState(null, '', '/?source_page=draft-copa&play=world-cup')
    const { analytics } = await loadModules()
    expect(analytics.getFirstTouchContext()).toEqual({})
    expect(localStorage.getItem('38zero_first_touch_v1')).toBeNull()
  })

  it('ignores a tampered stored first touch', async () => {
    localStorage.setItem('38zero_first_touch_v1', JSON.stringify({ version: 1, first_campaign_id: '<script>', first_content_id: 'ok', first_touch_date: 'yesterday' }))
    const { analytics } = await loadModules()
    expect(analytics.getFirstTouchContext()).toEqual({ first_content_id: 'ok' })
  })

  it('does not record a first touch for a visitor who opted out', async () => {
    localStorage.setItem('38-0:analytics:opt-out:v1', '1')
    history.replaceState(null, '', '/?utm_source=x&utm_campaign=qa-test')
    const { analytics } = await loadModules()
    expect(analytics.getFirstTouchContext()).toEqual({})
    expect(localStorage.getItem('38zero_first_touch_v1')).toBeNull()
  })
})

describe('PostHog identity', () => {
  async function withHash<T>(run: () => Promise<T>): Promise<T> {
    const originalTextEncoder = globalThis.TextEncoder
    const originalCrypto = globalThis.crypto
    Object.defineProperty(globalThis, 'TextEncoder', { configurable: true, value: TextEncoder })
    const digest = new Uint8Array(32).fill(171).buffer
    Object.defineProperty(globalThis, 'crypto', { configurable: true, value: { subtle: { digest: vi.fn().mockResolvedValue(digest) } } })
    try {
      return await run()
    } finally {
      Object.defineProperty(globalThis, 'TextEncoder', { configurable: true, value: originalTextEncoder })
      Object.defineProperty(globalThis, 'crypto', { configurable: true, value: originalCrypto })
    }
  }

  const registered = { account_type: 'registered', membership_status: 'free', app_surface: 'web', preferred_locale: 'pt' } as const

  it('identifies registered accounts with the 64-char hash, once, and resets on sign-out', async () => {
    vi.stubEnv('VITE_POSTHOG_KEY', KEY)
    history.replaceState(null, '', '/?utm_source=x&utm_campaign=qa-test')
    const { analytics, ph, load } = await loadModules()
    await load()
    await withHash(() => analytics.setAnalyticsIdentity('3f2a9c1e-5b7d-4e8f-9a0b-1c2d3e4f5a6b', registered))
    await withHash(() => analytics.setAnalyticsIdentity('3f2a9c1e-5b7d-4e8f-9a0b-1c2d3e4f5a6b', registered))

    expect(ph.identify).toHaveBeenCalledTimes(1)
    const [id, set, setOnce] = ph.identify.mock.calls[0]
    expect(id).toBe('ab'.repeat(32))
    expect(set).toMatchObject({ account_type: 'registered', membership_status: 'free' })
    expect(setOnce).toMatchObject({ first_platform: 'web', first_campaign_id: 'qa-test', first_traffic_source: 'x' })
    expect(JSON.stringify(ph.identify.mock.calls)).not.toMatch(UUID)

    await analytics.setAnalyticsIdentity(null, { ...registered, account_type: 'guest' })
    expect(ph.reset).toHaveBeenCalledTimes(1)
  })

  it('resets before identifying a different account on the same device', async () => {
    vi.stubEnv('VITE_POSTHOG_KEY', KEY)
    const ph = fakePosthog({ distinctId: 'cd'.repeat(32), userState: 'identified' })
    const { analytics, load } = await loadModules(ph)
    await load()
    await withHash(() => analytics.setAnalyticsIdentity('3f2a9c1e-5b7d-4e8f-9a0b-1c2d3e4f5a6b', registered))
    expect(ph.reset).toHaveBeenCalledTimes(1)
    expect(ph.reset.mock.invocationCallOrder[0]).toBeLessThan(ph.identify.mock.invocationCallOrder[0])
  })

  it('resets a device still identified from last time before the queued events of a guest', async () => {
    vi.stubEnv('VITE_POSTHOG_KEY', KEY)
    const ph = fakePosthog({ distinctId: 'cd'.repeat(32), userState: 'identified' })
    const { analytics, load } = await loadModules(ph)
    analytics.trackScreen('home', 'pt')
    await analytics.setAnalyticsIdentity(null, { ...registered, account_type: 'guest' })
    await load()
    expect(ph.reset).toHaveBeenCalledTimes(1)
    expect(ph.reset.mock.invocationCallOrder[0]).toBeLessThan(ph.capture.mock.invocationCallOrder[0])
  })

  it('keeps anonymous Supabase sessions anonymous', async () => {
    vi.stubEnv('VITE_POSTHOG_KEY', KEY)
    const { analytics, ph, load } = await loadModules()
    await load()
    await withHash(() => analytics.setAnalyticsIdentity('3f2a9c1e-5b7d-4e8f-9a0b-1c2d3e4f5a6b', { ...registered, account_type: 'anonymous' }))
    expect(ph.identify).not.toHaveBeenCalled()
    expect(ph.reset).not.toHaveBeenCalled()
  })
})

describe('PII audit of PostHog payloads', () => {
  it('no captured payload carries an e-mail, a raw UUID, a room code or a challenge token', async () => {
    vi.stubEnv('VITE_POSTHOG_KEY', KEY)
    history.replaceState(null, '', '/multi/ROOM42?via=invite&utm_content=ana%40example.com&email_ref=abc&desafio=eyJ0b2tlbiI6MX0#access_token=secret')
    const ph = fakePosthog()
    const { analytics, posthog, load } = await loadModules(ph)
    await load()
    analytics.trackScreen('multiplayer', 'pt')
    analytics.trackEvent('multiplayer_invite_opened', { join_source: 'invite_link' })
    analytics.trackEvent('auth_code_failed', { surface: 'account_modal', stage: 'pedro@example.com' })
    analytics.trackEvent('membership_cta_clicked', { surface: '3f2a9c1e-5b7d-4e8f-9a0b-1c2d3e4f5a6b' })
    analytics.trackEvent('share_link_created', { kind: 'challenge', link_id: 'k3j4h5' })

    const sent = ph.capture.mock.calls.map(([event, properties]) =>
      posthog.beforeSend({
        uuid: 'u',
        event,
        properties: {
          ...properties,
          // What the SDK adds on its own from the real URL.
          $current_url: location.href,
          $pathname: location.pathname,
          $session_entry_url: location.href,
          $session_entry_utm_content: 'ana@example.com',
          $set_once: { $initial_current_url: location.href, $initial_utm_content: 'ana@example.com' },
        },
      }))
    const serialized = JSON.stringify(sent)
    expect(sent.length).toBeGreaterThan(0)
    expect(serialized).not.toMatch(EMAIL)
    expect(serialized).not.toMatch(UUID)
    expect(serialized).not.toContain('ROOM42')
    expect(serialized).not.toContain('email_ref')
    expect(serialized).not.toContain('eyJ0b2tlbiI6MX0')
    expect(serialized).not.toContain('secret')
  })
})

const PROXY_ENV = { POSTHOG_PROJECT_KEY: KEY }

// A funnel event, which the proxy never samples: the proxy tests below compare what goes upstream.
function ourEvent(event = 'auth_completed', token = KEY) {
  return { event, properties: { token, distinct_id: 'anon-1' } }
}

function ingestPost(path: string, body: BodyInit, headers: Record<string, string> = {}) {
  return new Request(`https://38zero.com.br/ingest${path}`, { method: 'POST', body, headers })
}

function okFetcher() {
  return vi.fn(async () => new Response('{"status":1}', { status: 200, headers: { 'content-type': 'application/json' } }))
}

async function gzip(text: string): Promise<Uint8Array<ArrayBuffer>> {
  const stream = new Response(text).body!.pipeThrough(new CompressionStream('gzip'))
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

describe('/ingest proxy', () => {
  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  it('routes capture paths to the right region and never to the assets host', () => {
    expect(posthogUpstreamUrl('https://38zero.com.br/ingest/e/?ip=0&ver=1').toString()).toBe('https://us.i.posthog.com/e/?ip=0&ver=1')
    // Only ip, _ and ver go upstream: no token/api_key hint and no compression flag for a body the
    // proxy re-serializes as plain JSON.
    expect(posthogUpstreamUrl('https://38zero.com.br/ingest/e/?token=phc_x&api_key=phc_y&compression=gzip-js&_=1&ver=1&ver=2').toString())
      .toBe('https://us.i.posthog.com/e/?_=1&ver=1')
    expect(posthogUpstreamUrl('https://38nil.fun/ingest/e/', 'EU').host).toBe('eu.i.posthog.com')
    expect(posthogUpstreamUrl('https://38nil.fun/ingest/static/x.js', 'eu').host).toBe('eu.i.posthog.com')
  })

  it.each([
    '/static/array.js',
    '/api/projects/1/',
    // Only /flags/ itself is open, for src/remoteFlags.ts (see "/ingest proxy: flags" below).
    '/flags/x',
    '/flags/definitions',
    '/api/feature_flag/local_evaluation',
    '/decide/',
    '/array/phc_testKey1234567890/config.js',
    '/array/phc_testKey1234567890/config/x',
    '/array/phc_testKey1234567890/',
    '/s/x',
    '/e%2F..%2Fapi/',
    '/',
  ])('does not forward paths outside the allowlist (%s)', async (path) => {
    const fetcher = okFetcher()
    const response = await proxyPosthog(ingestPost(path, JSON.stringify(ourEvent())), PROXY_ENV, fetcher as unknown as typeof fetch)
    expect(response.status).toBe(404)
    const get = await proxyPosthog(new Request(`https://38zero.com.br/ingest${path}`), PROXY_ENV, fetcher as unknown as typeof fetch)
    expect(get.status).toBe(404)
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('only accepts POST (and answers OPTIONS locally) on capture paths', async () => {
    const fetcher = okFetcher()
    for (const method of ['GET', 'HEAD', 'PUT', 'DELETE']) {
      const response = await proxyPosthog(new Request('https://38zero.com.br/ingest/e/', { method }), PROXY_ENV, fetcher as unknown as typeof fetch)
      expect(response.status).toBe(405)
    }
    const options = await proxyPosthog(new Request('https://38zero.com.br/ingest/e/', { method: 'OPTIONS' }), PROXY_ENV, fetcher as unknown as typeof fetch)
    expect(options.status).toBe(204)
    expect(options.headers.get('access-control-allow-origin')).toBeNull()
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('rejects events for another PostHog project with 403, without logging either key', async () => {
    const fetcher = okFetcher()
    const foreign = 'phc_someoneElsesProject000'
    const bodies = [
      JSON.stringify(ourEvent('x', foreign)),
      JSON.stringify([ourEvent(), ourEvent('x', foreign)]),
      JSON.stringify({ api_key: foreign, batch: [{ event: 'x', properties: {} }] }),
      JSON.stringify({ batch: [ourEvent(), ourEvent('y', foreign)] }),
      JSON.stringify({ event: 'x', properties: {} }),
      JSON.stringify({ batch: [] }),
      'not json',
      '"just a string"',
    ]
    for (const body of bodies) {
      const response = await proxyPosthog(ingestPost('/e/', body), PROXY_ENV, fetcher as unknown as typeof fetch)
      expect(response.status, body).toBe(403)
    }
    const gzipForeign = await proxyPosthog(ingestPost('/e/?compression=gzip-js', await gzip(JSON.stringify([ourEvent('x', foreign)]))), PROXY_ENV, fetcher as unknown as typeof fetch)
    expect(gzipForeign.status).toBe(403)
    const brokenGzip = await proxyPosthog(ingestPost('/e/?compression=gzip-js', new Uint8Array([0x1f, 0x8b, 1, 2, 3])), PROXY_ENV, fetcher as unknown as typeof fetch)
    expect(brokenGzip.status).toBe(403)
    expect(fetcher).not.toHaveBeenCalled()
    const logged = JSON.stringify([vi.mocked(console.warn).mock.calls, vi.mocked(console.error).mock.calls])
    expect(logged).toContain('foreign project token')
    expect(logged).not.toContain(KEY)
    expect(logged).not.toContain(foreign)
  })

  it('rejects bodies over the size limits with 413', async () => {
    const fetcher = okFetcher()
    const padding = 'x'.repeat(MAX_BODY_BYTES)
    const big = JSON.stringify([{ ...ourEvent(), properties: { token: KEY, padding } }])
    const response = await proxyPosthog(ingestPost('/e/', big), PROXY_ENV, fetcher as unknown as typeof fetch)
    expect(response.status).toBe(413)
    // A small gzip that expands past the decoded limit (zip bomb) is cut off while decompressing.
    const bomb = await gzip(JSON.stringify([{ ...ourEvent(), properties: { token: KEY, padding: 'y'.repeat(MAX_DECODED_BYTES) } }]))
    expect(bomb.byteLength).toBeLessThan(MAX_BODY_BYTES)
    const bombResponse = await proxyPosthog(ingestPost('/e/?compression=gzip-js', bomb), PROXY_ENV, fetcher as unknown as typeof fetch)
    expect(bombResponse.status).toBe(413)
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('forwards a gzip batch with our key as the plain JSON it validated', async () => {
    const fetcher = okFetcher()
    const events = [ourEvent(), ourEvent('season_finished')]
    const body = await gzip(JSON.stringify(events))
    const response = await proxyPosthog(
      ingestPost('/e/?compression=gzip-js&ver=1.438.16', body, { 'content-type': 'text/plain', 'content-encoding': 'gzip' }),
      PROXY_ENV,
      fetcher as unknown as typeof fetch,
    )
    expect(response.status).toBe(200)
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://us.i.posthog.com/e/?ver=1.438.16')
    const headers = new Headers(init.headers)
    expect(headers.get('content-type')).toBe('application/json')
    expect(headers.get('content-encoding')).toBeNull()
    expect(JSON.parse(new TextDecoder().decode(init.body as ArrayBuffer))).toEqual(events)
  })

  describe('ambiguous token or data (validated value must be the forwarded value)', () => {
    const foreign = 'phc_someoneElsesProject000'
    const formOf = (json: string) => `data=${encodeURIComponent(btoa(String.fromCharCode(...new TextEncoder().encode(json))))}`
    const ours = JSON.stringify([ourEvent()])
    const theirs = JSON.stringify([ourEvent('x', foreign)])
    const ambiguous: [string, string][] = [
      ['data= repeated (ours first)', `${formOf(ours)}&${formOf(theirs)}`],
      ['data= repeated (theirs first)', `${formOf(theirs)}&${formOf(ours)}`],
      ['data= repeated with the same value', `${formOf(ours)}&${formOf(ours)}`],
      ['form with an extra api_key field', `${formOf(ours)}&api_key=${foreign}`],
      ['form with an extra token field', `${formOf(ours)}&token=${foreign}`],
      ['duplicate properties.token', `[{"event":"x","properties":{"token":"${KEY}","token":"${foreign}","distinct_id":"a"}}]`],
      ['duplicate token, escaped spelling', `[{"event":"x","properties":{"token":"${KEY}","\u0074oken":"${foreign}"}}]`],
      ['duplicate event token', `{"event":"x","token":"${foreign}","token":"${KEY}","properties":{}}`],
      ['duplicate batch api_key', `{"api_key":"${KEY}","api_key":"${foreign}","batch":[{"event":"x","properties":{}}]}`],
      ['duplicate properties object', `[{"event":"x","properties":{"token":"${KEY}"},"properties":{"token":"${foreign}"}}]`],
      ['duplicate batch array', `{"api_key":"${KEY}","batch":[{"event":"x","properties":{}}],"batch":[{"event":"y","properties":{}}]}`],
      ['duplicate key deep in properties', `[{"event":"x","properties":{"token":"${KEY}","nested":[{"a":1,"a":2}]}}]`],
      ['duplicate key inside base64 form', formOf(`[{"event":"x","properties":{"token":"${KEY}","token":"${foreign}"}}]`)],
      ['token and api_key disagree on the event', JSON.stringify([{ event: 'x', token: KEY, api_key: foreign, properties: {} }])],
      ['properties.token and event api_key disagree', JSON.stringify([{ event: 'x', api_key: foreign, properties: { token: KEY } }])],
      ['batch token and api_key disagree', JSON.stringify({ api_key: KEY, token: foreign, batch: [{ event: 'x', properties: {} }] })],
      ['batch api_key and event token disagree', JSON.stringify({ api_key: foreign, batch: [ourEvent()] })],
    ]

    it.each(ambiguous)('rejects %s with 400 (plain and gzip)', async (_name, text) => {
      const fetcher = okFetcher()
      const plainResponse = await proxyPosthog(ingestPost('/e/', text), PROXY_ENV, fetcher as unknown as typeof fetch)
      expect(plainResponse.status).toBe(400)
      const gzipResponse = await proxyPosthog(ingestPost('/e/?compression=gzip-js', await gzip(text)), PROXY_ENV, fetcher as unknown as typeof fetch)
      expect(gzipResponse.status).toBe(400)
      expect(fetcher).not.toHaveBeenCalled()
      const logged = JSON.stringify(vi.mocked(console.warn).mock.calls)
      expect(logged).toMatch(/duplicate JSON key|ambiguous (form body|project token)/)
      expect(logged).not.toContain(KEY)
      expect(logged).not.toContain(foreign)
    })

    it('keeps accepting repeated values that are not keys and agreeing token/api_key', async () => {
      const fetcher = okFetcher()
      const bodies = [
        JSON.stringify([ourEvent(), ourEvent()]),
        JSON.stringify([{ event: 'x', token: KEY, api_key: KEY, properties: { token: KEY, list: [{ a: 1 }, { a: 2 }], text: '"token":"x",{}' } }]),
        JSON.stringify({ api_key: KEY, token: KEY, batch: [ourEvent()] }),
      ]
      for (const body of bodies) {
        expect((await proxyPosthog(ingestPost('/e/', body), PROXY_ENV, fetcher as unknown as typeof fetch)).status, body).toBe(200)
        expect((await proxyPosthog(ingestPost('/e/', await gzip(body)), PROXY_ENV, fetcher as unknown as typeof fetch)).status, body).toBe(200)
        expect((await proxyPosthog(ingestPost('/e/', formOf(body)), PROXY_ENV, fetcher as unknown as typeof fetch)).status, body).toBe(200)
      }
      expect(fetcher).toHaveBeenCalledTimes(bodies.length * 3)
    })

    // PostHog capture reads `$token` (and `api_key`) on the event as the event token and prefers it
    // over properties.token, so every alias must be checked like `token` (TOKEN_FIELDS).
    describe('token aliases ($token, api_key) in every shape and encoding', () => {
      type Shape = 'array' | 'single event' | 'batch'
      const shapes: Shape[] = ['array', 'single event', 'batch']
      const wrap = (shape: Shape, event: Record<string, unknown>, batchExtra: Record<string, unknown> = {}) =>
        shape === 'array' ? JSON.stringify([event]) : shape === 'single event' ? JSON.stringify(event) : JSON.stringify({ ...batchExtra, batch: [event] })
      const encodings: [string, (text: string) => Promise<{ path: string; body: BodyInit }>][] = [
        ['JSON', async (text) => ({ path: '/e/', body: text })],
        ['gzip', async (text) => ({ path: '/e/?compression=gzip-js', body: await gzip(text) })],
        ['data=', async (text) => ({ path: '/e/?compression=base64', body: formOf(text) })],
      ]
      const send = async (encode: (text: string) => Promise<{ path: string; body: BodyInit }>, text: string, fetcher: ReturnType<typeof okFetcher>) => {
        const { path, body } = await encode(text)
        return proxyPosthog(ingestPost(path, body), PROXY_ENV, fetcher as unknown as typeof fetch)
      }
      const cases = shapes.flatMap((shape) => encodings.map(([encoding, encode]) => [shape, encoding, encode] as const))

      it.each(cases)('%s via %s: foreign $token next to our properties.token is 400', async (shape, _encoding, encode) => {
        const fetcher = okFetcher()
        const bodies = [
          wrap(shape, { event: 'x', $token: foreign, properties: { token: KEY, distinct_id: 'a' } }),
          wrap(shape, { event: 'x', $token: foreign, token: KEY, properties: {} }),
          wrap(shape, { event: 'x', $token: KEY, api_key: foreign, properties: {} }),
          wrap(shape, { event: 'x', $token: foreign, properties: { token: KEY } }, { api_key: KEY }),
        ]
        if (shape === 'batch') {
          bodies.push(JSON.stringify({ $token: foreign, batch: [ourEvent()] }))
          bodies.push(JSON.stringify({ $token: foreign, api_key: KEY, batch: [{ event: 'x', properties: {} }] }))
        }
        for (const text of bodies) expect((await send(encode, text, fetcher)).status, text).toBe(400)
        expect(fetcher).not.toHaveBeenCalled()
        const logged = JSON.stringify(vi.mocked(console.warn).mock.calls)
        expect(logged).toContain('ambiguous project token')
        expect(logged).not.toContain(KEY)
        expect(logged).not.toContain(foreign)
      })

      it.each(cases)('%s via %s: a foreign $token alone is 403', async (shape, _encoding, encode) => {
        const fetcher = okFetcher()
        const bodies = [wrap(shape, { event: 'x', $token: foreign, properties: { distinct_id: 'a' } })]
        if (shape === 'batch') bodies.push(JSON.stringify({ $token: foreign, batch: [{ event: 'x', properties: {} }] }))
        for (const text of bodies) expect((await send(encode, text, fetcher)).status, text).toBe(403)
        expect(fetcher).not.toHaveBeenCalled()
        // Rejected because the alias is read as a foreign token, not merely because it was ignored.
        const logged = JSON.stringify(vi.mocked(console.warn).mock.calls)
        expect(logged).toContain('foreign project token')
        expect(logged).not.toContain('event without project token')
        expect(logged).not.toContain(foreign)
      })

      it.each(cases)('%s via %s: our key under $token is forwarded unchanged', async (shape, _encoding, encode) => {
        const fetcher = okFetcher()
        const text = wrap(shape, { event: 'x', $token: KEY, properties: { token: KEY, distinct_id: 'a' } })
        expect((await send(encode, text, fetcher)).status).toBe(200)
        const [, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit]
        expect(JSON.parse(new TextDecoder().decode(init.body as ArrayBuffer))).toEqual(JSON.parse(text))
      })
    })

    it('forwards the base64 form as the JSON it decoded', async () => {
      const fetcher = okFetcher()
      const events = [{ ...ourEvent(), properties: { token: KEY, name: 'São Paulo ⚽' } }]
      const response = await proxyPosthog(
        ingestPost('/e/?compression=base64&ip=0', formOf(JSON.stringify(events)), { 'content-type': 'application/x-www-form-urlencoded' }),
        PROXY_ENV,
        fetcher as unknown as typeof fetch,
      )
      expect(response.status).toBe(200)
      const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit]
      expect(url).toBe('https://us.i.posthog.com/e/?ip=0')
      expect(new Headers(init.headers).get('content-type')).toBe('application/json')
      expect(JSON.parse(new TextDecoder().decode(init.body as ArrayBuffer))).toEqual(events)
    })
  })

  it('accepts the sendBeacon base64 form and the capture-body batch shape', async () => {
    const fetcher = okFetcher()
    const json = JSON.stringify([{ ...ourEvent(), properties: { token: KEY, name: 'São Paulo ⚽' } }])
    const base64 = btoa(String.fromCharCode(...new TextEncoder().encode(json)))
    const form = await proxyPosthog(ingestPost('/e/?compression=base64', `data=${encodeURIComponent(base64)}`), PROXY_ENV, fetcher as unknown as typeof fetch)
    expect(form.status).toBe(200)
    const batch = await proxyPosthog(
      ingestPost('/batch/', JSON.stringify({ api_key: KEY, batch: [{ event: 'x', properties: {} }], sent_at: 'now' })),
      PROXY_ENV,
      fetcher as unknown as typeof fetch,
    )
    expect(batch.status).toBe(200)
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it('does not forward anything when POSTHOG_PROJECT_KEY is not set', async () => {
    const fetcher = okFetcher()
    for (const env of [{}, { POSTHOG_PROJECT_KEY: '  ' }]) {
      const response = await proxyPosthog(ingestPost('/e/', JSON.stringify(ourEvent())), env, fetcher as unknown as typeof fetch)
      expect(response.status).toBe(503)
    }
    expect(fetcher).not.toHaveBeenCalled()
    expect(console.error).toHaveBeenCalled()
  })

  it('forwards the body and the client IP, and strips cookies and CORS headers both ways', async () => {
    const fetcher = vi.fn(async () => new Response('{"status":1}', {
      status: 200,
      headers: {
        'set-cookie': 'ph=1',
        'content-type': 'application/json',
        'access-control-allow-origin': '*',
        'access-control-allow-credentials': 'true',
      },
    }))
    const batchBody = JSON.stringify({ api_key: KEY, batch: [ourEvent()] })
    const request = new Request('https://38zero.com.br/ingest/batch/', {
      method: 'POST',
      body: batchBody,
      headers: {
        cookie: 'sb-access-token=secret',
        'cf-connecting-ip': '200.1.2.3',
        'cf-ipcity': 'Curitiba',
        'content-type': 'application/json',
        referer: 'https://38zero.com.br/?desafio=eyJ0b2tlbiI6MX0',
      },
    })
    const response = await proxyPosthog(request, PROXY_ENV, fetcher as unknown as typeof fetch)
    expect(response.status).toBe(200)
    expect(response.headers.get('set-cookie')).toBeNull()
    expect(response.headers.get('access-control-allow-origin')).toBeNull()
    expect(response.headers.get('access-control-allow-credentials')).toBeNull()
    expect(response.headers.get('content-type')).toBe('application/json')
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://us.i.posthog.com/batch/')
    const headers = new Headers(init.headers)
    expect(headers.get('cookie')).toBeNull()
    expect(headers.get('x-forwarded-for')).toBe('200.1.2.3')
    expect(headers.get('cf-connecting-ip')).toBeNull()
    expect(headers.get('cf-ipcity')).toBeNull()
    expect(headers.get('referer')).toBeNull()
    expect(headers.get('content-type')).toBe('application/json')
    expect(new TextDecoder().decode(init.body as ArrayBuffer)).toBe(batchBody)
    expect(init.redirect).toBe('manual')
  })

  it('fails closed when PostHog is unreachable', async () => {
    const down = await proxyPosthog(ingestPost('/e/', JSON.stringify(ourEvent())), PROXY_ENV, (async () => { throw new Error('down') }) as unknown as typeof fetch)
    expect(down.status).toBe(502)
  })
})

describe('/ingest proxy: session replay paths (/s/ and /array/<key>/config)', () => {
  const foreign = 'phc_someoneElsesProject000'
  // What posthog-recorder sends to /s/: a batch of $snapshot events whose rrweb data is a gzip
  // string (latin-1, one char per byte), compressed again as a whole with compression=gzip-js.
  function snapshotEvent(token = KEY, data = String.fromCharCode(...gzipSync(Buffer.from('{"type":2,"data":{"node":{}}}')))) {
    return {
      event: '$snapshot',
      properties: { token, distinct_id: 'anon-1', $session_id: 's1', $window_id: 'w1', $snapshot_data: [{ type: 2, data, cv: '2024-10', timestamp: 1 }] },
    }
  }

  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  it('forwards our snapshots to /s/ on the capture host, rrweb payload intact', async () => {
    const fetcher = okFetcher()
    const events = [snapshotEvent()]
    const response = await proxyPosthog(ingestPost('/s/?compression=gzip-js&ver=1.438.16', await gzip(JSON.stringify(events))), PROXY_ENV, fetcher as unknown as typeof fetch)
    expect(response.status).toBe(200)
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://us.i.posthog.com/s/?ver=1.438.16')
    const forwarded = JSON.parse(new TextDecoder().decode(init.body as ArrayBuffer))
    expect(forwarded).toEqual(events)
    const data = forwarded[0].properties.$snapshot_data[0].data as string
    expect(gunzipSync(Uint8Array.from(data, (c) => c.charCodeAt(0))).toString()).toBe('{"type":2,"data":{"node":{}}}')
  })

  it('rejects snapshots for another project (403) or with disagreeing tokens (400)', async () => {
    const fetcher = okFetcher()
    const cases: [string, number][] = [
      [JSON.stringify([snapshotEvent(foreign)]), 403],
      [JSON.stringify([snapshotEvent(), snapshotEvent(foreign)]), 403],
      [JSON.stringify({ api_key: foreign, batch: [{ event: '$snapshot', properties: {} }] }), 403],
      [JSON.stringify([{ event: '$snapshot', properties: { $snapshot_data: [] } }]), 403],
      [JSON.stringify([{ ...snapshotEvent(), $token: foreign }]), 400],
    ]
    for (const [body, status] of cases) {
      expect((await proxyPosthog(ingestPost('/s/', body), PROXY_ENV, fetcher as unknown as typeof fetch)).status, body).toBe(status)
      expect((await proxyPosthog(ingestPost('/s/?compression=gzip-js', await gzip(body)), PROXY_ENV, fetcher as unknown as typeof fetch)).status, body).toBe(status)
    }
    expect(fetcher).not.toHaveBeenCalled()
    expect(JSON.stringify(vi.mocked(console.warn).mock.calls)).not.toContain(foreign)
  })

  it('gives /s/ its own size limits, larger than capture but still capped', async () => {
    const fetcher = okFetcher()
    const sized = (bytes: number) => JSON.stringify([snapshotEvent(KEY, 'x'.repeat(bytes))])
    // Over the capture limit, under the snapshot one: /e/ refuses it, /s/ forwards it.
    const medium = sized(MAX_BODY_BYTES + 1024)
    expect((await proxyPosthog(ingestPost('/e/', medium), PROXY_ENV, fetcher as unknown as typeof fetch)).status).toBe(413)
    expect((await proxyPosthog(ingestPost('/s/', medium), PROXY_ENV, fetcher as unknown as typeof fetch)).status).toBe(200)
    expect((await proxyPosthog(ingestPost('/s/', sized(MAX_SNAPSHOT_BODY_BYTES)), PROXY_ENV, fetcher as unknown as typeof fetch)).status).toBe(413)
    const bomb = await gzip(sized(MAX_SNAPSHOT_DECODED_BYTES))
    expect(bomb.byteLength).toBeLessThan(MAX_SNAPSHOT_BODY_BYTES)
    expect((await proxyPosthog(ingestPost('/s/?compression=gzip-js', bomb), PROXY_ENV, fetcher as unknown as typeof fetch)).status).toBe(413)
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(vi.mocked(console.warn).mock.calls)).toContain('size limit')
  })

  it('serves GET /array/<our key>/config from the assets host, without cookies or CORS', async () => {
    const fetcher = vi.fn(async () => new Response('{"sessionRecording":{"endpoint":"/s/"}}', {
      status: 200,
      headers: { 'content-type': 'application/json', 'set-cookie': 'ph=1', 'access-control-allow-origin': '*' },
    }))
    const request = new Request(`https://38zero.com.br/ingest/array/${KEY}/config?ip=0&_=1&token=${foreign}`, {
      headers: { cookie: 'sb-access-token=secret', 'cf-connecting-ip': '200.1.2.3', 'user-agent': 'UA' },
    })
    const response = await proxyPosthog(request, { ...PROXY_ENV, POSTHOG_REGION: 'eu' }, fetcher as unknown as typeof fetch)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ sessionRecording: { endpoint: '/s/' } })
    expect(response.headers.get('set-cookie')).toBeNull()
    expect(response.headers.get('access-control-allow-origin')).toBeNull()
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe(`https://eu-assets.i.posthog.com/array/${KEY}/config?ip=0&_=1`)
    expect(init.method).toBe('GET')
    expect(init.body).toBeUndefined()
    expect(init.redirect).toBe('manual')
    const headers = new Headers(init.headers)
    expect(headers.get('cookie')).toBeNull()
    expect(headers.get('user-agent')).toBe('UA')
  })

  it('refuses the remote config of another project (403), other methods (405) and a missing key (503)', async () => {
    const fetcher = okFetcher()
    const get = (path: string, init: RequestInit = {}, env: Record<string, string> = PROXY_ENV) =>
      proxyPosthog(new Request(`https://38zero.com.br/ingest${path}`, init), env, fetcher as unknown as typeof fetch)
    expect((await get(`/array/${foreign}/config`)).status).toBe(403)
    expect((await get(`/array/${KEY}x/config`)).status).toBe(403)
    expect((await get(`/array/${KEY.toUpperCase()}/config`)).status).toBe(403)
    for (const method of ['POST', 'PUT', 'DELETE', 'HEAD']) {
      expect((await get(`/array/${KEY}/config`, { method })).status, method).toBe(405)
    }
    const options = await get(`/array/${KEY}/config`, { method: 'OPTIONS' })
    expect(options.status).toBe(204)
    expect(options.headers.get('allow')).toBe('GET, OPTIONS')
    // GET is still not a capture method.
    expect((await get('/s/')).status).toBe(405)
    expect((await get(`/array/${KEY}/config`, {}, {})).status).toBe(503)
    expect(fetcher).not.toHaveBeenCalled()
    expect(JSON.stringify(vi.mocked(console.warn).mock.calls)).not.toContain(foreign)
  })
})

describe('/ingest proxy: per-event sampling (functions/_ingest-sampling.ts)', () => {
  const VOLUME = ['draft_started', 'draft_completed', 'match_played', 'season_completed', 'share_link_created', 'signing_window_completed']
  const KEPT_AT_FULL_RATE = [
    'auth_completed', 'account_modal_viewed', 'membership_started', 'checkout_started', 'trial_started', 'pix_copied',
    '$identify', '$set', '$create_alias', 'room_joined', 'some_new_event',
  ]
  // A device that the default 0.25 rate keeps and one it drops (found by the same hash the proxy uses).
  const deviceWith = (inSample: boolean) => {
    for (let i = 0; ; i++) {
      const id = `0190b7a2-0000-7000-8000-${String(i).padStart(12, '0')}`
      if ((sampleBucket(id) < 0.25) === inSample) return id
    }
  }
  const KEPT_DEVICE = deviceWith(true)
  const DROPPED_DEVICE = deviceWith(false)
  const eventOn = (event: string, deviceId: string | null, extra: Record<string, unknown> = {}) => ({
    event,
    properties: { token: KEY, distinct_id: 'anon-1', ...(deviceId === null ? {} : { $device_id: deviceId }), ...extra },
  })
  const forwarded = (fetcher: ReturnType<typeof okFetcher>, call = 0) =>
    JSON.parse(new TextDecoder().decode((fetcher.mock.calls[call] as unknown as [string, RequestInit])[1].body as ArrayBuffer))
  const send = (path: string, body: unknown, fetcher: ReturnType<typeof okFetcher>, env: Record<string, string> = PROXY_ENV, headers: Record<string, string> = {}) =>
    proxyPosthog(ingestPost(path, typeof body === 'string' ? body : JSON.stringify(body), headers), env, fetcher as unknown as typeof fetch)

  beforeEach(() => {
    resetSamplingCacheForTests()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  it('drops sheet_open and tab_switch on every capture path, and answers 200 without calling PostHog', async () => {
    const fetcher = okFetcher()
    for (const path of ['/e/', '/i/v0/e/', '/batch/']) {
      for (const event of ['sheet_open', 'tab_switch']) {
        for (const device of [KEPT_DEVICE, DROPPED_DEVICE, null]) {
          for (const body of [[eventOn(event, device)], eventOn(event, device), { api_key: KEY, batch: [eventOn(event, device)] }]) {
            const response = await send(path, body, fetcher)
            expect(response.status, `${path} ${event}`).toBe(200)
            expect(await response.json()).toEqual({ status: 1 })
            expect(response.headers.get('cache-control')).toBe('no-store')
          }
        }
      }
    }
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('removes the dropped events from a mixed batch and forwards the rest', async () => {
    const fetcher = okFetcher()
    const response = await send('/e/', [eventOn('sheet_open', KEPT_DEVICE), eventOn('auth_completed', KEPT_DEVICE), eventOn('tab_switch', KEPT_DEVICE)], fetcher)
    expect(response.status).toBe(200)
    expect(forwarded(fetcher)).toEqual([eventOn('auth_completed', KEPT_DEVICE)])
  })

  it('always forwards funnel, account, billing, identity, multiplayer and unknown events unchanged', async () => {
    const fetcher = okFetcher()
    const events = KEPT_AT_FULL_RATE.flatMap((event) => [eventOn(event, KEPT_DEVICE), eventOn(event, DROPPED_DEVICE), eventOn(event, null)])
    expect((await send('/e/', events, fetcher)).status).toBe(200)
    expect(forwarded(fetcher)).toEqual(events)
  })

  it('drops a switched-off event even when it carries no id at all', async () => {
    const fetcher = okFetcher()
    for (const event of ['sheet_open', 'tab_switch']) {
      const noIds = { event, properties: { token: KEY } }
      expect(samplePayload([noIds], DEFAULT_EVENT_SAMPLING)).toBeNull()
      const response = await send('/e/', [noIds], fetcher)
      expect(response.status).toBe(200)
      expect(await response.json()).toEqual({ status: 1 })
    }
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('forwards events named after Object.prototype members unchanged, without a sample_rate', async () => {
    const fetcher = okFetcher()
    const events = ['constructor', 'toString', 'hasOwnProperty', '__proto__'].flatMap((event) =>
      [eventOn(event, KEPT_DEVICE), eventOn(event, DROPPED_DEVICE), eventOn(event, null)])
    expect(samplePayload(events, DEFAULT_EVENT_SAMPLING)).toEqual(events)
    expect((await send('/e/', events, fetcher)).status).toBe(200)
    expect(forwarded(fetcher)).toEqual(events)
  })

  it('samples $pageleave in the same per-device bucket as $pageview', () => {
    expect(DEFAULT_EVENT_SAMPLING.$pageleave).toBe(DEFAULT_EVENT_SAMPLING.$pageview)
    for (let i = 0; i < 400; i++) {
      const device = `page-device-${i}`
      const view = samplePayload([eventOn('$pageview', device)], DEFAULT_EVENT_SAMPLING)
      const leave = samplePayload([eventOn('$pageleave', device)], DEFAULT_EVENT_SAMPLING)
      expect(leave === null, device).toBe(view === null)
    }
    expect(samplePayload([eventOn('$pageleave', DROPPED_DEVICE)], DEFAULT_EVENT_SAMPLING)).toBeNull()
    expect(samplePayload([eventOn('$pageleave', KEPT_DEVICE)], DEFAULT_EVENT_SAMPLING))
      .toEqual([eventOn('$pageleave', KEPT_DEVICE, { sample_rate: 0.25, proxy_sample_rate: 0.25 })])
  })

  it('samples the volume events and $pageview/$pageleave/$screen at 0.25 per device, logged in or not', async () => {
    const fetcher = okFetcher()
    const events = [...VOLUME, '$pageview', '$pageleave', '$screen']
    // An identified user (distinct_id is the account id) is sampled like an anonymous device.
    for (const distinct_id of ['anon-1', '0190b7a2-ffff-7fff-8fff-0123456789ab']) {
      expect((await send('/e/', events.map((event) => eventOn(event, KEPT_DEVICE, { distinct_id, $user_state: 'identified' })), fetcher)).status).toBe(200)
      expect(forwarded(fetcher, fetcher.mock.calls.length - 1).map((e: { event: string }) => e.event)).toEqual(events)
      const before = fetcher.mock.calls.length
      const response = await send('/e/', events.map((event) => eventOn(event, DROPPED_DEVICE, { distinct_id, $user_state: 'identified' })), fetcher)
      expect(response.status).toBe(200)
      expect(fetcher.mock.calls.length).toBe(before)
    }
    // Over many devices the kept share is close to the rate.
    let kept = 0
    const devices = 4000
    for (let i = 0; i < devices; i++) if (sampleBucket(`device-${i}-${i * 7919}`) < 0.25) kept++
    expect(kept / devices).toBeGreaterThan(0.22)
    expect(kept / devices).toBeLessThan(0.28)
  })

  it('takes the same decision for a device across the volume group and across identify', () => {
    for (let i = 0; i < 200; i++) {
      const device = `device-${i}`
      const decisions = VOLUME.flatMap((event) => ['anon-1', 'user-account-id'].map((distinct_id) =>
        samplePayload([eventOn(event, device, { distinct_id })], DEFAULT_EVENT_SAMPLING) !== null))
      expect(new Set(decisions).size, device).toBe(1)
    }
  })

  it('falls back to the distinct_id when there is no $device_id, and keeps an event with no id at all', () => {
    const byDistinct = (id: string) => samplePayload([{ event: 'match_played', properties: { token: KEY, distinct_id: id } }], DEFAULT_EVENT_SAMPLING)
    expect(byDistinct(KEPT_DEVICE)).not.toBeNull()
    expect(byDistinct(DROPPED_DEVICE)).toBeNull()
    expect(samplePayload([{ event: 'match_played', distinct_id: DROPPED_DEVICE, properties: { token: KEY } }], DEFAULT_EVENT_SAMPLING)).toBeNull()
    const anonymous = [{ event: 'match_played', properties: { token: KEY } }]
    expect(samplePayload(anonymous, DEFAULT_EVENT_SAMPLING)).toEqual(anonymous)
  })

  it('records the combined sample_rate and the proxy rate on a kept sampled event', async () => {
    const fetcher = okFetcher()
    const events = [
      eventOn('match_played', KEPT_DEVICE),
      eventOn('draft_started', KEPT_DEVICE, { sample_rate: 0.5 }),
      eventOn('$pageview', KEPT_DEVICE, { sample_rate: 'bogus' }),
    ]
    expect((await send('/e/', events, fetcher)).status).toBe(200)
    const out = forwarded(fetcher)
    expect(out[0].properties).toEqual({ ...events[0].properties, sample_rate: 0.25, proxy_sample_rate: 0.25 })
    expect(out[1].properties).toEqual({ ...events[1].properties, sample_rate: 0.125, proxy_sample_rate: 0.25 })
    expect(out[2].properties).toEqual({ ...events[2].properties, sample_rate: 0.25, proxy_sample_rate: 0.25 })
  })

  it('merges a valid POSTHOG_EVENT_SAMPLING over the default table', async () => {
    const fetcher = okFetcher()
    const env = { ...PROXY_ENV, POSTHOG_EVENT_SAMPLING: '{"sheet_open":1,"draft_started":0,"auth_completed":0.5}' }
    expect((await send('/e/', [eventOn('sheet_open', DROPPED_DEVICE)], fetcher, env)).status).toBe(200)
    expect(forwarded(fetcher)).toEqual([eventOn('sheet_open', DROPPED_DEVICE)])
    expect((await send('/e/', [eventOn('draft_started', KEPT_DEVICE)], fetcher, env)).status).toBe(200)
    expect(fetcher).toHaveBeenCalledTimes(1)
    // Untouched entries keep their default rate.
    expect((await send('/e/', [eventOn('tab_switch', KEPT_DEVICE), eventOn('$pageview', KEPT_DEVICE)], fetcher, env)).status).toBe(200)
    expect(forwarded(fetcher, 1)).toEqual([eventOn('$pageview', KEPT_DEVICE, { sample_rate: 0.25, proxy_sample_rate: 0.25 })])
    // Setting the variable back to the defaults (or removing it) restores the table.
    expect(samplingTable(undefined)).toBe(DEFAULT_EVENT_SAMPLING)
    expect(eventRate(samplingTable(env.POSTHOG_EVENT_SAMPLING), 'auth_completed')).toBe(0.5)
    expect(console.warn).not.toHaveBeenCalled()
  })

  it.each([
    ['not JSON', '{sheet_open:1'],
    ['an array', '[["sheet_open",1]]'],
    ['a rate above 1', '{"sheet_open":2}'],
    ['a negative rate', '{"draft_started":-0.1}'],
    ['a rate given as a string', '{"draft_started":"0.5"}'],
    ['a null rate', '{"draft_started":null}'],
  ])('falls back to the default table, and logs why, when POSTHOG_EVENT_SAMPLING is %s', async (_name, raw) => {
    const fetcher = okFetcher()
    const env = { ...PROXY_ENV, POSTHOG_EVENT_SAMPLING: raw }
    expect((await send('/e/', [eventOn('sheet_open', KEPT_DEVICE), eventOn('draft_started', KEPT_DEVICE), eventOn('auth_completed', KEPT_DEVICE)], fetcher, env)).status).toBe(200)
    expect(forwarded(fetcher).map((e: { event: string }) => e.event)).toEqual(['draft_started', 'auth_completed'])
    expect(forwarded(fetcher)[0].properties.proxy_sample_rate).toBe(0.25)
    expect(JSON.stringify(vi.mocked(console.warn).mock.calls)).toContain('POSTHOG_EVENT_SAMPLING')
    // Logged once per value, not on every request.
    await send('/e/', [eventOn('auth_completed', KEPT_DEVICE)], fetcher, env)
    expect(console.warn).toHaveBeenCalledTimes(1)
  })

  it('answers an emptied batch with the CORS header of the app WebView', async () => {
    const fetcher = okFetcher()
    const response = await send('/e/', [eventOn('sheet_open', KEPT_DEVICE)], fetcher, PROXY_ENV, { origin: 'capacitor://localhost' })
    expect(response.status).toBe(200)
    expect(response.headers.get('access-control-allow-origin')).toBe('capacitor://localhost')
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('still rejects a foreign key before sampling, even when every event would be dropped', async () => {
    const fetcher = okFetcher()
    const foreign = [{ event: 'sheet_open', properties: { token: 'phc_someoneElsesProject000', $device_id: KEPT_DEVICE } }]
    expect((await send('/e/', foreign, fetcher)).status).toBe(403)
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('samples gzip and base64 form batches and forwards the result as plain JSON', async () => {
    const formOf = (json: string) => `data=${encodeURIComponent(btoa(String.fromCharCode(...new TextEncoder().encode(json))))}`
    const events = [eventOn('sheet_open', KEPT_DEVICE), eventOn('match_played', KEPT_DEVICE), eventOn('match_played', DROPPED_DEVICE), eventOn('checkout_started', DROPPED_DEVICE)]
    const expected = [eventOn('match_played', KEPT_DEVICE, { sample_rate: 0.25, proxy_sample_rate: 0.25 }), eventOn('checkout_started', DROPPED_DEVICE)]
    const fetcher = okFetcher()
    const gz = await proxyPosthog(ingestPost('/e/?compression=gzip-js', await gzip(JSON.stringify(events)), { 'content-encoding': 'gzip' }), PROXY_ENV, fetcher as unknown as typeof fetch)
    expect(gz.status).toBe(200)
    expect(forwarded(fetcher, 0)).toEqual(expected)
    const form = await proxyPosthog(ingestPost('/e/?compression=base64', formOf(JSON.stringify(events))), PROXY_ENV, fetcher as unknown as typeof fetch)
    expect(form.status).toBe(200)
    expect(forwarded(fetcher, 1)).toEqual(expected)
    const batch = await send('/batch/', { api_key: KEY, sent_at: 'now', batch: events }, fetcher)
    expect(batch.status).toBe(200)
    expect(forwarded(fetcher, 2)).toEqual({ api_key: KEY, sent_at: 'now', batch: expected })
    const [, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit]
    expect(new Headers(init.headers).get('content-type')).toBe('application/json')
    expect(new Headers(init.headers).get('content-encoding')).toBeNull()
  })

  it('never samples snapshots (/s/), the remote config or flags, whatever the table says', async () => {
    const env = { ...PROXY_ENV, POSTHOG_EVENT_SAMPLING: '{"$snapshot":0,"sheet_open":0}' }
    const fetcher = okFetcher()
    const snapshots = [{ event: '$snapshot', properties: { token: KEY, distinct_id: 'anon-1', $device_id: DROPPED_DEVICE, $session_id: 's1', $snapshot_data: [] } }]
    expect((await send('/s/', snapshots, fetcher, env)).status).toBe(200)
    expect(forwarded(fetcher, 0)).toEqual(snapshots)
    // The capture paths do apply the same table.
    expect((await send('/e/', snapshots, fetcher, env)).status).toBe(200)
    expect(fetcher).toHaveBeenCalledTimes(1)
    const flags = { token: KEY, distinct_id: DROPPED_DEVICE, person_properties: { platform: 'ios' } }
    expect((await send('/flags/', flags, fetcher, env)).status).toBe(200)
    expect(forwarded(fetcher, 1)).toEqual({ ...flags, geoip_disable: true })
    const config = await proxyPosthog(new Request(`https://38zero.com.br/ingest/array/${KEY}/config`), env, fetcher as unknown as typeof fetch)
    expect(config.status).toBe(200)
    expect(fetcher).toHaveBeenCalledTimes(3)
  })
})

// ---------------------------------------------------------------------------------------------
// Phase 2 of #2: measurement gaps, error tracking and session replay
// ---------------------------------------------------------------------------------------------

const USER_KEY = 'a'.repeat(64)

function withGtag(): { gtag: ReturnType<typeof vi.fn>; restore: () => void } {
  const gtag = vi.fn()
  ;(window as typeof window & { gtag?: unknown }).gtag = gtag
  return { gtag, restore: () => { delete (window as typeof window & { gtag?: unknown }).gtag } }
}

function gaEvents(gtag: ReturnType<typeof vi.fn>, name: string): Record<string, unknown>[] {
  return gtag.mock.calls.filter((call) => call[0] === 'event' && call[1] === name).map((call) => call[2] as Record<string, unknown>)
}

function mockSupabase(fake: Record<string, unknown>) {
  vi.doMock('../src/lib/supabase', () => ({ getSupabase: async () => fake }))
}

describe('/ingest proxy: CORS for the app WebView (#4)', () => {
  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  it.each(['capacitor://localhost', 'https://localhost'])('answers the preflight of %s and lets it read the response', async (origin) => {
    const fetcher = okFetcher()
    const preflight = await proxyPosthog(
      new Request('https://38zero.com.br/ingest/e/', { method: 'OPTIONS', headers: { origin, 'access-control-request-method': 'POST', 'access-control-request-headers': 'content-type' } }),
      PROXY_ENV,
      fetcher as unknown as typeof fetch,
    )
    expect(preflight.status).toBe(204)
    expect(preflight.headers.get('access-control-allow-origin')).toBe(origin)
    expect(preflight.headers.get('access-control-allow-methods')).toBe('POST, OPTIONS')
    expect(preflight.headers.get('access-control-allow-headers')).toBe('Content-Type')
    expect(preflight.headers.get('access-control-allow-credentials')).toBeNull()
    expect(preflight.headers.get('vary')).toContain('Origin')
    expect(fetcher).not.toHaveBeenCalled()

    const post = await proxyPosthog(ingestPost('/e/', JSON.stringify([ourEvent()]), { origin }), PROXY_ENV, fetcher as unknown as typeof fetch)
    expect(post.status).toBe(200)
    expect(post.headers.get('access-control-allow-origin')).toBe(origin)
    expect(post.headers.get('access-control-allow-methods')).toBeNull()
    expect(fetcher).toHaveBeenCalledTimes(1)

    const config = await proxyPosthog(new Request(`https://38zero.com.br/ingest/array/${KEY}/config`, { headers: { origin } }), PROXY_ENV, fetcher as unknown as typeof fetch)
    expect(config.status).toBe(200)
    expect(config.headers.get('access-control-allow-origin')).toBe(origin)
  })

  it('still checks the project key for the app: a foreign key gets 403, readable by the app', async () => {
    const fetcher = okFetcher()
    const response = await proxyPosthog(
      ingestPost('/e/', JSON.stringify([ourEvent('x', 'phc_someoneElsesProject000')]), { origin: 'capacitor://localhost' }),
      PROXY_ENV,
      fetcher as unknown as typeof fetch,
    )
    expect(response.status).toBe(403)
    expect(response.headers.get('access-control-allow-origin')).toBe('capacitor://localhost')
    expect(fetcher).not.toHaveBeenCalled()
  })

  it.each([
    'https://evil.example',
    'capacitor://evil',
    'http://localhost',
    'https://localhost:8443',
    'null',
    'https://38zero.com.br',
  ])('gives no CORS header to %s, and drops the upstream ones', async (origin) => {
    const fetcher = vi.fn(async () => new Response('{}', { status: 200, headers: { 'access-control-allow-origin': '*', 'access-control-allow-credentials': 'true' } }))
    const response = await proxyPosthog(ingestPost('/e/', JSON.stringify([ourEvent()]), { origin }), PROXY_ENV, fetcher as unknown as typeof fetch)
    expect(response.status).toBe(200)
    expect(response.headers.get('access-control-allow-origin')).toBeNull()
    expect(response.headers.get('access-control-allow-credentials')).toBeNull()
    expect(response.headers.get('vary')).toContain('Origin')
    const preflight = await proxyPosthog(new Request('https://38zero.com.br/ingest/e/', { method: 'OPTIONS', headers: { origin } }), PROXY_ENV, fetcher as unknown as typeof fetch)
    expect(preflight.headers.get('access-control-allow-origin')).toBeNull()
    expect(preflight.headers.get('access-control-allow-methods')).toBeNull()
  })

  it('keeps unknown paths closed for the app too', async () => {
    const fetcher = okFetcher()
    const response = await proxyPosthog(new Request('https://38zero.com.br/ingest/decide/', { method: 'OPTIONS', headers: { origin: 'capacitor://localhost' } }), PROXY_ENV, fetcher as unknown as typeof fetch)
    expect(response.status).toBe(404)
    expect(response.headers.get('access-control-allow-methods')).toBeNull()
  })
})

// The flags of one device, for src/remoteFlags.ts. The proxy rebuilds the body from three fields
// and sends neither the client address nor a browser header upstream.
describe('/ingest proxy: flags (/flags/)', () => {
  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  const flagsBody = (extra: Record<string, unknown> = {}) => ({
    token: KEY,
    distinct_id: '0190b7a2-aaaa-7bbb-8ccc-0123456789ab',
    person_properties: { platform: 'ios', layout: 'phone', locale: 'pt-BR', env: 'prod', site_host: 'app' },
    ...extra,
  })
  const flagsAnswer = () => vi.fn(async () => new Response(
    '{"errorsWhileComputingFlags":false,"flags":{"app_shell":{"key":"app_shell","enabled":true}}}',
    { status: 200, headers: { 'content-type': 'application/json', 'set-cookie': 'x=1', 'access-control-allow-origin': '*' } },
  ))
  const post = (body: unknown, fetcher: ReturnType<typeof flagsAnswer>, path = '/flags/?v=2', headers: Record<string, string> = {}) =>
    proxyPosthog(ingestPost(path, typeof body === 'string' ? body : JSON.stringify(body), { 'content-type': 'text/plain', ...headers }), PROXY_ENV, fetcher as unknown as typeof fetch)

  it('forwards the three fields as canonical JSON to /flags/?v=2, with no client address and no browser header', async () => {
    const fetcher = flagsAnswer()
    const response = await post(flagsBody(), fetcher, '/flags/?v=1&config=true&token=phc_other&ip=1', {
      'cf-connecting-ip': '203.0.113.9',
      'user-agent': 'Mozilla/5.0 (iPhone)',
      cookie: 'session=secret',
      referer: 'https://38zero.com.br/multi/ABCD',
    })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ errorsWhileComputingFlags: false, flags: { app_shell: { key: 'app_shell', enabled: true } } })
    expect(response.headers.get('set-cookie')).toBeNull()
    expect(response.headers.get('access-control-allow-origin')).toBeNull()
    expect(fetcher).toHaveBeenCalledTimes(1)
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://us.i.posthog.com/flags/?v=2')
    expect(init.method).toBe('POST')
    const headers = new Headers(init.headers)
    expect([...headers.keys()].sort()).toEqual(['accept', 'content-type'])
    expect(headers.get('content-type')).toBe('application/json')
    expect(JSON.parse(new TextDecoder().decode(init.body as ArrayBuffer))).toEqual({ ...flagsBody(), geoip_disable: true })
  })

  it('uses the EU host for an EU project and accepts the path without the slash', async () => {
    const fetcher = flagsAnswer()
    const response = await proxyPosthog(ingestPost('/flags', JSON.stringify(flagsBody())), { ...PROXY_ENV, POSTHOG_REGION: 'eu' }, fetcher as unknown as typeof fetch)
    expect(response.status).toBe(200)
    expect((fetcher.mock.calls[0] as unknown as [string])[0]).toBe('https://eu.i.posthog.com/flags?v=2')
  })

  it('accepts a request without properties (an id is enough)', async () => {
    const fetcher = flagsAnswer()
    expect((await post({ token: KEY, distinct_id: 'no-id' }, fetcher)).status).toBe(200)
    const init = (fetcher.mock.calls[0] as unknown as [string, RequestInit])[1]
    expect(JSON.parse(new TextDecoder().decode(init.body as ArrayBuffer))).toEqual({ token: KEY, distinct_id: 'no-id', person_properties: {}, geoip_disable: true })
  })

  it('refuses another project (403) and never forwards it', async () => {
    const fetcher = flagsAnswer()
    expect((await post(flagsBody({ token: 'phc_someoneElsesProject000' }), fetcher)).status).toBe(403)
    expect((await post({ distinct_id: 'x' }, fetcher)).status).toBe(403)
    expect(fetcher).not.toHaveBeenCalled()
  })

  it.each([
    ['a token alias', { api_key: KEY }],
    ['another token alias', { $token: 'phc_someoneElsesProject000' }],
    ['an id link', { $anon_distinct_id: 'other-id' }],
    ['groups', { groups: { company: 'x' } }],
    ['group properties', { group_properties: { company: { plan: 'x' } } }],
    ['a geoip switch of its own', { geoip_disable: false }],
    ['an empty id', { distinct_id: '' }],
    ['an id that is not a string', { distinct_id: 42 }],
    ['an id that is too long', { distinct_id: 'x'.repeat(MAX_FLAGS_ID_LENGTH + 1) }],
    ['properties that are not an object', { person_properties: ['platform'] }],
    ['a nested property', { person_properties: { platform: { $gt: 1 } } }],
    ['a property name outside the slug shape', { person_properties: { '$geoip_country_code': 'BR' } }],
    ['a property value that is too long', { person_properties: { platform: 'x'.repeat(MAX_FLAGS_PROPERTY_LENGTH + 1) } }],
    ['too many properties', { person_properties: Object.fromEntries(Array.from({ length: MAX_FLAGS_PROPERTIES + 1 }, (_, i) => [`p${i}`, 1])) }],
  ])('refuses a body with %s (400)', async (_name, extra) => {
    const fetcher = flagsAnswer()
    expect((await post(flagsBody(extra), fetcher)).status).toBe(400)
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('refuses a body that is not an object, a duplicate key and a body over the limit', async () => {
    const fetcher = flagsAnswer()
    expect((await post([flagsBody()], fetcher)).status).toBe(400)
    expect((await post(`{"token":"${KEY}","token":"phc_someoneElsesProject000","distinct_id":"x"}`, fetcher)).status).toBe(400)
    expect((await post('not json', fetcher)).status).toBe(403)
    expect((await post(flagsBody({ person_properties: { pad: 'x' } }), fetcher)).status).toBe(200)
    const big = JSON.stringify({ token: KEY, distinct_id: 'x', pad: 'y'.repeat(MAX_FLAGS_BODY_BYTES) })
    expect((await post(big, fetcher)).status).toBe(413)
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('only accepts POST, answers the preflight of the app and lets it read the answer', async () => {
    const fetcher = flagsAnswer()
    for (const method of ['GET', 'HEAD', 'PUT', 'DELETE']) {
      const response = await proxyPosthog(new Request('https://38zero.com.br/ingest/flags/', { method }), PROXY_ENV, fetcher as unknown as typeof fetch)
      expect(response.status, method).toBe(405)
    }
    const origin = 'capacitor://localhost'
    const preflight = await proxyPosthog(new Request('https://38zero.com.br/ingest/flags/', { method: 'OPTIONS', headers: { origin } }), PROXY_ENV, fetcher as unknown as typeof fetch)
    expect(preflight.status).toBe(204)
    expect(preflight.headers.get('access-control-allow-origin')).toBe(origin)
    expect(preflight.headers.get('access-control-allow-methods')).toBe('POST, OPTIONS')
    expect(fetcher).not.toHaveBeenCalled()
    const answered = await post(flagsBody(), fetcher, '/flags/?v=2', { origin })
    expect(answered.status).toBe(200)
    expect(answered.headers.get('access-control-allow-origin')).toBe(origin)
    const web = await post(flagsBody(), fetcher, '/flags/?v=2', { origin: 'https://evil.example' })
    expect(web.headers.get('access-control-allow-origin')).toBeNull()
  })

  it('forwards nothing without the project key (503) and answers 502 when PostHog is down', async () => {
    const fetcher = flagsAnswer()
    const unset = await proxyPosthog(ingestPost('/flags/', JSON.stringify(flagsBody())), {}, fetcher as unknown as typeof fetch)
    expect(unset.status).toBe(503)
    expect(fetcher).not.toHaveBeenCalled()
    const down = await proxyPosthog(ingestPost('/flags/', JSON.stringify(flagsBody())), PROXY_ENV, (async () => { throw new Error('down') }) as unknown as typeof fetch)
    expect(down.status).toBe(502)
  })
})

describe('PostHog-only events (phase 2)', () => {
  it('has adapter rules for the PostHog-only events and app_error', () => {
    for (const name of ['league_created', 'league_joined', 'friend_request_sent', 'friendship_accepted'] as const) {
      expect(toPosthogEvent(name, { surface: 'friends' })).toEqual({ event: name, properties: { surface: 'friends' } })
    }
    expect(toPosthogEvent('oauth_completed', { method: 'apple', is_new_account: true })).toEqual({
      event: 'auth_completed',
      properties: { method: 'apple', is_new_account: true },
    })
    // A click on a sign-in button of the account drawer. `method` uses the values of auth_completed.
    expect(toPosthogEvent('auth_method_clicked', { surface: 'account_modal', method: 'google', intent: 'checkout', checkout_intent: 'card_annual' })).toEqual({
      event: 'auth_method_clicked',
      properties: { surface: 'account_modal', method: 'google', intent: 'checkout', checkout_intent: 'card_annual' },
    })
    // The PIX checkout: the three events keep their names and carry the plan.
    expect(toPosthogEvent('pix_qr_generated', { plan: 'pix', layout: 'phone', regenerated: false })).toEqual({
      event: 'pix_qr_generated',
      properties: { plan: 'pix', layout: 'phone', regenerated: false },
    })
    expect(toPosthogEvent('pix_code_copied', { plan: 'pix-recurring', layout: 'desktop', method: 'clipboard' })).toEqual({
      event: 'pix_code_copied',
      properties: { plan: 'pix-recurring', layout: 'desktop', method: 'clipboard' },
    })
    expect(toPosthogEvent('pix_form_field_error', { plan: 'pix-recurring', field: 'tax_id', reason: 'check_digit' })).toEqual({
      event: 'pix_form_field_error',
      properties: { plan: 'pix-recurring', field: 'tax_id', reason: 'check_digit' },
    })
    // PIX Automático offered to a one-off PIX payer: shown, accepted, and the mandate approved.
    const pixAutoOffer = { plan: 'pix-recurring', from_plan: 'pix', surface: 'pix_paid', offer_variant: 'pix_auto_renewal', deferrable: true }
    for (const name of ['pix_auto_offer_viewed', 'pix_auto_offer_clicked'] as const) {
      expect(toPosthogEvent(name, pixAutoOffer)).toEqual({ event: name, properties: pixAutoOffer })
    }
    expect(toPosthogEvent('pix_auto_authorized', { plan: 'pix-recurring', offer_variant: 'pix_auto_renewal' })).toEqual({
      event: 'pix_auto_authorized',
      properties: { plan: 'pix-recurring', offer_variant: 'pix_auto_renewal' },
    })
    expect(toPosthogEvent('app_error', { error_type: 'TypeError', error_source: 'window', fatal: false, extra: 1 })).toEqual({
      event: '$exception',
      properties: { error_type: 'TypeError', error_source: 'window', fatal: false },
    })
  })

  it('sends PostHog-only events to PostHog and never to GA4', async () => {
    vi.stubEnv('VITE_POSTHOG_KEY', KEY)
    const { gtag, restore } = withGtag()
    const { analytics, ph, load } = await loadModules()
    await load()
    analytics.trackPosthogEvent('league_created', { role: 'owner' })
    restore()
    expect(captured(ph, 'league_created')[0]).toMatchObject({ role: 'owner', app: '38zero', platform: 'web' })
    expect(gtag).not.toHaveBeenCalledWith('event', 'league_created', expect.anything())
  })

  it('friend_request_sent / friendship_accepted fire only after the server confirms', async () => {
    vi.stubEnv('VITE_POSTHOG_KEY', KEY)
    let reply: { data: unknown; error: unknown } = { data: { ok: true }, error: null }
    const invoke = vi.fn(async () => reply)
    mockSupabase({ functions: { invoke } })
    const { ph, load } = await loadModules()
    await load()
    const friends = await import('../src/friends')

    expect(await friends.sendFriendRequest(USER_KEY, 'player_sheet')).toEqual({ ok: true })
    expect(await friends.acceptFriendRequest(USER_KEY, 'notifications')).toEqual({ ok: true })
    expect(captured(ph, 'friend_request_sent')).toEqual([expect.objectContaining({ surface: 'player_sheet' })])
    expect(captured(ph, 'friendship_accepted')).toEqual([expect.objectContaining({ surface: 'notifications' })])
    // Payloads never carry the other player's key.
    expect(JSON.stringify(ph.capture.mock.calls)).not.toContain(USER_KEY)

    reply = { data: { ok: false, error: 'already-friends' }, error: null }
    await friends.sendFriendRequest(USER_KEY, 'player_sheet')
    await friends.declineFriendRequest(USER_KEY)
    await friends.sendFriendRequest('not-a-key', 'player_sheet')
    expect(captured(ph, 'friend_request_sent')).toHaveLength(1)
    expect(captured(ph, 'friendship_accepted')).toHaveLength(1)
  })

  it('league_created / league_joined fire only on success, with the join source', async () => {
    vi.stubEnv('VITE_POSTHOG_KEY', KEY)
    let rpcError: unknown = null
    const rpc = vi.fn(async (name: string) => (name === 'multiplayer_league_create'
      ? { data: rpcError ? null : [{ key: 'ABCD2345', name: 'Liga', role: 'owner' }], error: rpcError }
      : { data: null, error: rpcError }))
    mockSupabase({ rpc })
    const { ph, load } = await loadModules()
    await load()
    const leagues = await import('../src/multiplayerLeagues')

    expect((await leagues.createMultiplayerLeague('Liga dos Amigos')).ok).toBe(true)
    expect((await leagues.joinMultiplayerLeague('ABCD2345', 'invite_link')).ok).toBe(true)
    expect(captured(ph, 'league_created')).toEqual([expect.objectContaining({ role: 'owner' })])
    expect(captured(ph, 'league_joined')).toEqual([expect.objectContaining({ join_source: 'invite_link', role: 'member' })])
    // Neither the league name nor the invite key reaches PostHog.
    const serialized = JSON.stringify(ph.capture.mock.calls)
    expect(serialized).not.toContain('Liga dos Amigos')
    expect(serialized).not.toContain('ABCD2345')

    rpcError = { message: 'boom', code: 'P0001' }
    await leagues.createMultiplayerLeague('Outra Liga')
    await leagues.joinMultiplayerLeague('ABCD2345', 'code')
    await leagues.joinMultiplayerLeague('bad key', 'code')
    expect(captured(ph, 'league_created')).toHaveLength(1)
    expect(captured(ph, 'league_joined')).toHaveLength(1)
  })
})

describe('auth_completed for Apple and Google', () => {
  const NOW = Date.parse('2026-10-29T12:00:00Z')
  const appleUser = (createdAt: string) => ({
    is_anonymous: false,
    created_at: createdAt,
    app_metadata: { provider: 'apple', providers: ['apple'] },
    identities: [{ provider: 'apple' }],
  })

  it('sends auth_completed once when the OAuth session comes back, with method and is_new_account', async () => {
    vi.stubEnv('VITE_POSTHOG_KEY', KEY)
    const { gtag, restore } = withGtag()
    const { analytics, ph, load } = await loadModules()
    await load()
    vi.spyOn(Date, 'now').mockReturnValue(NOW - 30_000)
    analytics.rememberPendingOAuth('apple')
    vi.spyOn(Date, 'now').mockReturnValue(NOW)

    // The anonymous session restored on load is not the answer yet.
    analytics.trackOAuthCompletedOnce({ is_anonymous: true, created_at: new Date(NOW).toISOString() }, NOW)
    analytics.trackOAuthCompletedOnce({ ...appleUser(new Date(NOW).toISOString()), app_metadata: { provider: 'email' }, identities: [] }, NOW)
    expect(captured(ph, 'auth_completed')).toHaveLength(0)

    analytics.trackOAuthCompletedOnce(appleUser(new Date(NOW - 10_000).toISOString()), NOW)
    analytics.trackOAuthCompletedOnce(appleUser(new Date(NOW - 10_000).toISOString()), NOW)
    restore()
    expect(captured(ph, 'auth_completed')).toEqual([
      expect.objectContaining({ method: 'apple', is_new_account: true, surface: 'account_modal' }),
    ])
    // PostHog only: GA4 keeps its own auth_completed (e-mail code) untouched.
    expect(gaEvents(gtag, 'auth_completed')).toHaveLength(0)
  })

  it('marks a returning Google account as not new and forgets abandoned attempts', async () => {
    vi.stubEnv('VITE_POSTHOG_KEY', KEY)
    const { analytics, ph, load } = await loadModules()
    await load()
    const google = {
      created_at: '2025-01-01T00:00:00Z',
      app_metadata: { provider: 'google' },
      identities: [{ provider: 'google' }],
    }
    localStorage.setItem('38-0:analytics:oauth-pending:v1', JSON.stringify({ method: 'google', surface: 'account_modal', at: NOW - 60_000 }))
    analytics.trackOAuthCompletedOnce(google, NOW)
    expect(captured(ph, 'auth_completed')).toEqual([expect.objectContaining({ method: 'google', is_new_account: false })])

    localStorage.setItem('38-0:analytics:oauth-pending:v1', JSON.stringify({ method: 'google', at: NOW - 31 * 60_000 }))
    analytics.trackOAuthCompletedOnce(google, NOW)
    expect(localStorage.getItem('38-0:analytics:oauth-pending:v1')).toBeNull()
    localStorage.setItem('38-0:analytics:oauth-pending:v1', '{not json')
    expect(() => analytics.trackOAuthCompletedOnce(google, NOW)).not.toThrow()
    expect(captured(ph, 'auth_completed')).toHaveLength(1)
  })

  it('reads only the text entries of app_metadata.providers and ignores a providers that is not a list', async () => {
    vi.stubEnv('VITE_POSTHOG_KEY', KEY)
    const { analytics, ph, load } = await loadModules()
    await load()
    const PENDING_KEY = '38-0:analytics:oauth-pending:v1'
    const pending = JSON.stringify({ method: 'google', surface: 'account_modal', at: NOW - 60_000 })
    const account = (providers: unknown, provider?: string) => ({
      created_at: '2025-01-01T00:00:00Z',
      app_metadata: { provider, providers },
      identities: [],
    })

    // Junk around the method neither breaks the read nor hides it.
    localStorage.setItem(PENDING_KEY, pending)
    analytics.trackOAuthCompletedOnce(account(['google', 1, null]), NOW)
    expect(captured(ph, 'auth_completed')).toHaveLength(1)
    expect(localStorage.getItem(PENDING_KEY)).toBeNull()

    // Entries that are not text never count as the method.
    localStorage.setItem(PENDING_KEY, pending)
    analytics.trackOAuthCompletedOnce(account([1, null, { provider: 'google' }]), NOW)
    analytics.trackOAuthCompletedOnce(account('google'), NOW)
    expect(captured(ph, 'auth_completed')).toHaveLength(1)
    expect(localStorage.getItem(PENDING_KEY)).toBe(pending)

    // A providers that is not a list is skipped, and the other fields still answer.
    analytics.trackOAuthCompletedOnce(account({ google: true }, 'google'), NOW)
    expect(captured(ph, 'auth_completed')).toEqual([
      expect.objectContaining({ method: 'google', is_new_account: false }),
      expect.objectContaining({ method: 'google', is_new_account: false }),
    ])
    expect(localStorage.getItem(PENDING_KEY)).toBeNull()
  })

  it('isNewAccount reads the e-mail confirmation for codes and the creation date for OAuth', async () => {
    const { analytics } = await loadModules()
    const since = NOW - 5 * 60_000
    expect(analytics.isNewAccount({ created_at: '2025-01-01T00:00:00Z', email_confirmed_at: new Date(NOW).toISOString() }, 'email_code', since)).toBe(true)
    expect(analytics.isNewAccount({ created_at: '2025-01-01T00:00:00Z', email_confirmed_at: '2025-01-01T00:01:00Z' }, 'email_code', since)).toBe(false)
    expect(analytics.isNewAccount({ created_at: new Date(NOW).toISOString() }, 'google', since)).toBe(true)
    expect(analytics.isNewAccount(null, 'apple', since)).toBeUndefined()
  })

  it('e-mail code auth_completed gets is_new_account in PostHog and the same GA4 payload', async () => {
    vi.stubEnv('VITE_POSTHOG_KEY', KEY)
    const { gtag, restore } = withGtag()
    const { analytics, ph, load } = await loadModules()
    await load()
    analytics.trackEvent('auth_completed', { surface: 'account_modal', method: 'email_code' }, { is_new_account: true })
    restore()
    expect(captured(ph, 'auth_completed')[0]).toMatchObject({ method: 'email_code', is_new_account: true })
    const ga = gaEvents(gtag, 'auth_completed')[0]
    expect(ga).toMatchObject({ surface: 'account_modal', method: 'email_code' })
    expect(ga).not.toHaveProperty('is_new_account')
  })
})

describe('draft_completed details', () => {
  it('stores no OAuth or draft timing state for an opted-out visitor', async () => {
    localStorage.setItem('38-0:analytics:opt-out:v1', '1')
    const { analytics } = await loadModules()
    analytics.rememberPendingOAuth('google')
    analytics.markDraftStarted()
    expect(localStorage.getItem('38-0:analytics:oauth-pending:v1')).toBeNull()
    expect(sessionStorage.getItem('38-0:analytics:draft-started-at:v1')).toBeNull()
    expect(analytics.draftCompletionDetails({ rerolls: 1, rerollsTotal: 3 })).toEqual({ rerolls_used: 2 })
  })

  it('adds draft_duration_sec and rerolls_used to PostHog only', async () => {
    vi.stubEnv('VITE_POSTHOG_KEY', KEY)
    const { gtag, restore } = withGtag()
    const { analytics, ph, load } = await loadModules()
    await load()
    analytics.markDraftStarted(1_000_000)
    const details = analytics.draftCompletionDetails({ rerolls: 1, rerollsTotal: 3 }, 1_000_000 + 95_400)
    expect(details).toEqual({ draft_duration_sec: 95, rerolls_used: 2 })
    analytics.trackEvent('draft_completed', { mode: 'champions', manager: false }, { daily: false, ...details })
    restore()
    expect(captured(ph, 'draft_completed')[0]).toMatchObject({ draft_duration_sec: 95, rerolls_used: 2 })
    const ga = gaEvents(gtag, 'draft_completed')[0]
    expect(ga).not.toHaveProperty('draft_duration_sec')
    expect(ga).not.toHaveProperty('rerolls_used')
  })

  it('omits the duration of a resumed draft and of a draft left open for a day', async () => {
    const { analytics } = await loadModules()
    expect(analytics.draftCompletionDetails({ rerolls: 0, rerollsTotal: 0 }, 5_000)).toEqual({ rerolls_used: 0 })
    analytics.markDraftStarted(0 + 1)
    expect(analytics.draftCompletionDetails(null, 1 + 25 * 60 * 60 * 1000)).toEqual({})
    // The start mark is consumed: a second completion has no duration.
    analytics.markDraftStarted(10)
    analytics.draftCompletionDetails(undefined, 20)
    expect(analytics.draftCompletionDetails(undefined, 30)).toEqual({})
  })
})

describe('multiplayer room_kind and final_rank', () => {
  it('classifies the room', async () => {
    const { multiplayerRoomKind } = await import('../src/multiplayerAnalytics')
    expect(multiplayerRoomKind({ competition: 'champions', visibility: 'private', settings: { dailyChallenge: { key: 'd-1' } } } as never)).toBe('daily_arena')
    expect(multiplayerRoomKind({ competition: 'weekend', visibility: 'public' } as never)).toBe('weekend_league')
    expect(multiplayerRoomKind({ competition: 'champions', visibility: 'private' } as never)).toBe('private')
    expect(multiplayerRoomKind({ competition: 'champions', visibility: 'public' } as never)).toBe('public')
    expect(multiplayerRoomKind(null)).toBeUndefined()
  })

  it('ranks a league table by points, goal difference and goals for', async () => {
    const { multiplayerFinalRank } = await import('../src/multiplayerAnalytics')
    const table = [
      { playerId: 'c', pts: 6, gf: 4, ga: 4 },
      { playerId: 'a', pts: 9, gf: 5, ga: 1 },
      { playerId: 'b', pts: 6, gf: 6, ga: 2 },
      { playerId: 'd', pts: 6, gf: 7, ga: 3 },
    ]
    const room = { competition: 'brasileirao', league: 'brasileirao', live_state: { table, tournamentComplete: true } } as never
    expect(['a', 'b', 'c', 'd'].map((id) => multiplayerFinalRank(room, [], id))).toEqual([1, 3, 4, 2])
    expect(multiplayerFinalRank(room, [], 'z')).toBeUndefined()
  })

  it('ranks a cup by champion and then by the round each seat went out', async () => {
    const { multiplayerFinalRank } = await import('../src/multiplayerAnalytics')
    const liveState = {
      tournamentComplete: true,
      championPlayerId: 'a',
      bracket: [
        { fixtures: [
          { homePlayerId: 'a', awayPlayerId: 'd', winnerPlayerId: 'a' },
          { homePlayerId: 'b', awayPlayerId: 'c', winnerPlayerId: 'b' },
        ] },
        { fixtures: [{ homePlayerId: 'a', awayPlayerId: 'b', winnerPlayerId: 'a' }] },
      ],
    }
    const room = { competition: 'champions', live_state: liveState } as never
    expect(['a', 'b', 'd', 'c'].map((id) => multiplayerFinalRank(room, [], id))).toEqual([1, 2, 3, 4])
    expect(multiplayerFinalRank({ competition: 'champions', live_state: null } as never, [], 'a')).toBeUndefined()
  })

  it('names no loser for a cup fixture with a missing seat or winner, like the server', async () => {
    const { multiplayerFinalRank } = await import('../src/multiplayerAnalytics')
    const liveState = {
      tournamentComplete: true,
      bracket: [
        { fixtures: [
          { awayPlayerId: 'c' },
          { homePlayerId: 'a', awayPlayerId: 'b', winnerPlayerId: 'a' },
        ] },
      ],
    }
    const room = { competition: 'champions', live_state: liveState } as never
    expect(multiplayerFinalRank(room, [], 'c')).toBeUndefined()
    expect(multiplayerFinalRank(room, [], 'b')).toBeDefined()
  })

  it('sends room_kind / final_rank to PostHog only', async () => {
    vi.stubEnv('VITE_POSTHOG_KEY', KEY)
    const { gtag, restore } = withGtag()
    const { analytics, ph, load } = await loadModules()
    await load()
    analytics.trackEvent('multiplayer_room_completed', { competition: 'champions', human_count: 4 }, { room_kind: 'private', final_rank: 2 })
    restore()
    const sent = ph.capture.mock.calls.find((call) => (call[1] as Record<string, unknown>)?.final_rank === 2)?.[1]
    expect(sent).toMatchObject({ room_kind: 'private', final_rank: 2 })
    const ga = gaEvents(gtag, 'multiplayer_room_completed')[0]
    expect(ga).not.toHaveProperty('room_kind')
    expect(ga).not.toHaveProperty('final_rank')
  })
})

describe('error tracking and session replay (off by default)', () => {
  function withExtras(ph: FakePosthog) {
    return Object.assign(ph, { captureException: vi.fn() })
  }

  it('keeps both off by default: no $exception, no extensions, recording disabled', async () => {
    vi.stubEnv('VITE_POSTHOG_KEY', KEY)
    const ph = withExtras(fakePosthog())
    const { posthog, analytics } = await loadModules(ph)
    const extensions = vi.fn(async () => undefined)
    await posthog.loadPosthog(async () => ({ default: ph as never }), extensions)
    expect(posthog.posthogFeatures()).toEqual({ errorTracking: false, sessionReplay: false })
    expect(ph.init.mock.calls[0][1]).toMatchObject({ disable_session_recording: true, capture_exceptions: false, advanced_disable_flags: true })
    analytics.reportFatalAnalyticsError(new TypeError('boom'))
    expect(ph.captureException).not.toHaveBeenCalled()
    expect(captured(ph, '$exception')).toHaveLength(0)
    expect(captured(ph, 'app_error')).toHaveLength(0)
  })

  it('sends app_error as $exception with the raw error when error tracking is on, GA4 unchanged', async () => {
    vi.stubEnv('VITE_POSTHOG_KEY', KEY)
    vi.stubEnv('VITE_POSTHOG_ERROR_TRACKING', '1')
    const { gtag, restore } = withGtag()
    const ph = withExtras(fakePosthog())
    const { posthog, analytics } = await loadModules(ph)
    const exceptions = { name: 'exceptions' }
    const importer = vi.fn(async () => ({ exceptions } as never))
    await posthog.loadPosthog(async () => ({ default: ph as never }), importer)
    expect(importer).toHaveBeenCalledWith({ errorTracking: true, sessionReplay: false })
    expect(ph.init.mock.calls[0][1].__extensionClasses).toEqual({ exceptions })
    expect(ph.init.mock.calls[0][1]).toMatchObject({ capture_exceptions: false, disable_session_recording: true })

    const error = new TypeError('boom')
    analytics.reportFatalAnalyticsError(error, 'root_boundary')
    restore()
    expect(ph.captureException).toHaveBeenCalledTimes(1)
    const [sentError, properties] = ph.captureException.mock.calls[0]
    expect(sentError).toBe(error)
    expect(properties).toMatchObject({ error_type: 'typeerror', error_source: 'root_boundary', fatal: true, app: '38zero' })
    expect(gaEvents(gtag, 'app_error')[0]).toEqual(expect.objectContaining({ error_type: 'typeerror', error_source: 'root_boundary', fatal: true }))
    expect(gaEvents(gtag, 'app_error')[0]).not.toHaveProperty('error')
  })

  it('respects the opt-out for $exception and fails open when the SDK or the extension chunk breaks', async () => {
    vi.stubEnv('VITE_POSTHOG_KEY', KEY)
    vi.stubEnv('VITE_POSTHOG_ERROR_TRACKING', '1')
    vi.stubEnv('VITE_POSTHOG_SESSION_REPLAY', '1')
    const ph = withExtras(fakePosthog())
    ph.captureException.mockImplementation(() => { throw new Error('sdk bug') })
    const { posthog, analytics } = await loadModules(ph)
    await posthog.loadPosthog(async () => ({ default: ph as never }), async () => { throw new Error('chunk blocked') })
    // Without the extension chunk the plain SDK still starts, with replay off.
    expect(ph.init).toHaveBeenCalledTimes(1)
    expect(ph.init.mock.calls[0][1]).toMatchObject({ disable_session_recording: true })
    expect(() => analytics.reportFatalAnalyticsError(new Error('x'))).not.toThrow()
    expect(() => posthog.capturePosthogException(undefined, {})).not.toThrow()

    posthog.setAnalyticsOptOut(true)
    ph.captureException.mockReset()
    posthog.capturePosthogException(new Error('after opt-out'), {})
    expect(ph.captureException).not.toHaveBeenCalled()
  })

  it('records replays with everything masked and private areas blocked when replay is on', async () => {
    vi.stubEnv('VITE_POSTHOG_KEY', KEY)
    vi.stubEnv('VITE_POSTHOG_SESSION_REPLAY', 'true')
    const ph = withExtras(fakePosthog())
    const { posthog } = await loadModules(ph)
    const sessionRecording = { name: 'sessionRecording' }
    await posthog.loadPosthog(async () => ({ default: ph as never }), async () => ({ sessionRecording } as never))
    const config = ph.init.mock.calls[0][1]
    expect(config).toMatchObject({
      disable_session_recording: false,
      advanced_disable_flags: false,
      advanced_disable_feature_flags: true,
      autocapture: false,
      __extensionClasses: { sessionRecording },
      before_send: posthog.beforeSend,
    })
    expect(config.session_recording).toMatchObject({
      maskAllInputs: true,
      maskTextSelector: '*',
      maskAllElementAttributes: false,
      maskAttributeFn: posthog.maskReplayAttribute,
      recordHeaders: false,
      recordBody: false,
      sampleRate: 0.02,
      captureCanvas: { recordCanvas: false },
    })
    // Pinned on the client: the PostHog project settings can't turn these on.
    expect(config.enable_recording_console_log).toBe(false)
    // Network capture: the project can still start rrweb/network@1 (it ORs networkPayloadCapture
    // with ours), so every captured request is dropped here, URL included.
    const maskRequest = config.session_recording.maskCapturedNetworkRequestFn as (request: unknown) => unknown
    expect(maskRequest({ name: 'https://38zero.com.br/auth/callback?code=oauth123', entryType: 'navigation' })).toBeNull()
    for (const selector of ['.multiplayer-chat', '.chat-panel', '.profile-dm', '.account-profile', '.woovi-pix', '.multiplayer-gift-checkout']) {
      expect(config.session_recording.blockSelector).toContain(selector)
    }
  })

  it('replay attributes: keeps the layout allowlist (class, style, data-theme) and masks the rest', async () => {
    const { posthog } = await loadModules()
    const mask = posthog.maskReplayAttribute
    // Layout: what the player needs to style the page.
    expect(mask('class', 'match-card live is-theme-dark')).toBe('match-card live is-theme-dark')
    expect(mask('style', 'width: 42%; --club-primary: #123456')).toBe('width: 42%; --club-primary: #123456')
    expect(mask('_cssText', '.match-card{color:red}')).toBe('.match-card{color:red}')
    expect(mask('data-theme', 'dark')).toBe('dark')
    expect(mask('aria-pressed', 'true')).toBe('true')
    expect(mask('viewBox', '0 0 48 36')).toBe('0 0 48 36')
    expect(mask('rr_scrollLeft', '120')).toBe('120')
    expect(mask('id', 'club-crest')).toBe('club-crest')
    expect(mask('rel', 'stylesheet')).toBe('stylesheet')
    expect(mask('rel', 'noopener noreferrer')).toBe('noopener noreferrer')
    expect(mask('colSpan', '8')).toBe('8')
    expect(mask('rowspan', '2')).toBe('2')
    // Sensitive: masked with a '*' run of the same length, like maskAllElementAttributes.
    const sensitive: Array<[string, string]> = [
      ['value', 'Pedro'],
      ['href', 'https://38zero.com.br/multi/ROOM42?code=abc'],
      ['src', 'https://cdn.example.com/avatar/u1.png'],
      ['srcset', '/a.png 1x'],
      ['data-id', '0190b7a2-aaaa-7bbb-8ccc-0123456789ab'],
      ['data-player-id', 'player-7'],
      ['data-room-code', 'ROOM42'],
      ['id', 'mpl-room-0190b7a2-aaaa-7bbb-8ccc-0123456789ab'],
      ['aria-label', 'Escudo de Pedro FC'],
      ['title', 'Pedro'],
      ['alt', 'Pedro'],
      ['placeholder', 'seu nick'],
      ['rr_dataURL', 'data:image/png;base64,AAAA'],
      ['rr_src', 'https://38zero.com.br/x?code=1'],
      ['style', 'background-image: url(https://cdn.example.com/u1.png)'],
    ]
    for (const [name, value] of sensitive) expect(mask(name, value), name).toBe('*'.repeat(value.length))
    expect(mask('class', '')).toBe('')
  })

  it('replay attributes: the real rrweb recorder keeps the styling and masks sensitive attributes', async () => {
    const { posthog } = await loadModules()
    const { record } = await import('posthog-js/dist/rrweb.js')
    // One stylesheet as text, one built through the CSSOM (rrweb inlines that one as _cssText).
    document.head.innerHTML = '<style>.match-card{color:red}</style><style id="cssom"></style>'
    ;(document.getElementById('cssom') as HTMLStyleElement).sheet!.insertRule('.is-ended{opacity:.5}')
    document.body.innerHTML = [
      '<div class="match-card live" style="width: 42%" data-theme="dark" id="mpl-room-r1" data-id="u-123">',
      '<a class="link" href="/multi/ROOM42?code=abc">x</a>',
      '<img class="avatar" src="/avatar/u1.png" alt="Pedro">',
      '<input class="nick" value="Pedro">',
      '<div class="multiplayer-chat"><p>chat line</p></div>',
      '</div>',
    ].join('')
    type Node = { tagName?: string; attributes?: Record<string, unknown>; childNodes?: Node[] }
    const events: Array<{ type: number; data: { node?: Node; attributes?: Array<{ attributes: Record<string, unknown> }> } }> = []
    const stop = record({
      emit: (event: never) => { events.push(event) },
      maskAllInputs: true,
      maskTextSelector: '*',
      maskAllElementAttributes: false,
      maskAttributeFn: posthog.maskReplayAttribute,
      blockSelector: posthog.REPLAY_BLOCK_SELECTOR,
    } as never)
    try {
      const card = document.querySelector('.match-card')!
      card.setAttribute('class', 'match-card live is-ended')
      card.setAttribute('data-player-id', 'player-7')
      await new Promise((resolve) => setTimeout(resolve, 20))
    } finally {
      stop?.()
      document.head.innerHTML = ''
      document.body.innerHTML = ''
    }
    const nodes: Node[] = []
    const walk = (node: Node | undefined) => { if (!node) return; nodes.push(node); node.childNodes?.forEach(walk) }
    walk(events.find((event) => event.type === 2)?.data.node)
    const attrs = (tag: string, cls: string) =>
      nodes.find((node) => node.tagName === tag && String(node.attributes?.class ?? '').startsWith(cls))?.attributes ?? {}
    const card = attrs('div', 'match-card')
    expect(card).toMatchObject({ class: 'match-card live', style: 'width: 42%', 'data-theme': 'dark' })
    expect(card.id).toBe('*'.repeat('mpl-room-r1'.length))
    expect(card['data-id']).toBe('*'.repeat('u-123'.length))
    expect(attrs('a', 'link').href).toMatch(/^\*+$/)
    expect(attrs('img', 'avatar')).toMatchObject({ src: expect.stringMatching(/^\*+$/), alt: '*****' })
    expect(attrs('input', 'nick').value).toMatch(/^\*+$/)
    const styles = nodes.filter((node) => node.tagName === 'style')
    expect(JSON.stringify(styles[0].childNodes)).toContain('.match-card')
    expect(styles[1].attributes?._cssText).toContain('.is-ended')
    // The blocked chat keeps its class and box, never its content.
    const chat = nodes.find((node) => node.attributes?.class === 'multiplayer-chat')
    expect(chat?.attributes).toHaveProperty('rr_width')
    expect(chat?.childNodes ?? []).toHaveLength(0)
    // Attribute mutations go through the same allowlist.
    const changed = events.filter((event) => event.type === 3).flatMap((event) => event.data.attributes ?? []).map((entry) => entry.attributes)
    expect(changed).toContainEqual(expect.objectContaining({ class: 'match-card live is-ended' }))
    expect(changed).toContainEqual(expect.objectContaining({ 'data-player-id': '********' }))
    const serialized = JSON.stringify(events)
    for (const secret of ['ROOM42', 'u-123', 'player-7', 'mpl-room-r1', 'avatar/u1', 'Pedro', 'chat line']) {
      expect(serialized).not.toContain(secret)
    }
  })

  it('replay attributes: a stylesheet link added after the full snapshot (lazy route CSS) is inlined', async () => {
    const { posthog } = await loadModules()
    expect(posthog.maskReplayAttribute('rel', 'stylesheet')).toBe('stylesheet')
    const { record } = await import('posthog-js/dist/rrweb.js')
    // The route's CSS, parsed by jsdom (it lands in the full snapshot, before the link is added).
    const parsed = document.createElement('style')
    parsed.textContent = '.ranking-table{color:red}'
    document.head.appendChild(parsed)
    type Node = { tagName?: string; attributes?: Record<string, unknown> }
    const events: Array<{ type: number; data: { source?: number; adds?: Array<{ node: Node }>; attributes?: Array<{ attributes: Record<string, unknown> }> } }> = []
    const stop = record({
      emit: (event: never) => { events.push(event) },
      maskAllInputs: true,
      maskTextSelector: '*',
      maskAllElementAttributes: false,
      maskAttributeFn: posthog.maskReplayAttribute,
      blockSelector: posthog.REPLAY_BLOCK_SELECTOR,
    } as never)
    try {
      // What Vite does when a lazy route loads: append <link rel=stylesheet> to <head>.
      const link = document.createElement('link')
      link.rel = 'stylesheet'
      link.href = '/assets/Ranking-abc123.css'
      document.head.appendChild(link)
      await new Promise((resolve) => setTimeout(resolve, 20))
      // jsdom doesn't fetch stylesheets: once "loaded", the link's sheet shows up in
      // document.styleSheets (rrweb looks it up there by href), then the load event fires.
      const sheet = { href: link.href, cssRules: parsed.sheet!.cssRules }
      Object.defineProperty(link, 'sheet', { configurable: true, get: () => sheet })
      Object.defineProperty(document, 'styleSheets', { configurable: true, get: () => [sheet] })
      link.dispatchEvent(new Event('load'))
      await new Promise((resolve) => setTimeout(resolve, 20))
    } finally {
      stop?.()
      delete (document as { styleSheets?: unknown }).styleSheets
      document.head.innerHTML = ''
    }
    const mutations = events.filter((event) => event.type === 3)
    const added = mutations.flatMap((event) => event.data.adds ?? []).map((entry) => entry.node).find((node) => node.tagName === 'link')
    expect(added?.attributes).toMatchObject({ rel: 'stylesheet', href: expect.stringMatching(/^\*+$/) })
    const changed = mutations.flatMap((event) => event.data.attributes ?? []).map((entry) => entry.attributes)
    expect(changed).toContainEqual(expect.objectContaining({ _cssText: expect.stringContaining('.ranking-table') }))
  })

  it('replay attributes: every attribute and id selector in our CSS is in the allowlist', async () => {
    const posthog = await import('../src/posthog')
    const { readdirSync, readFileSync } = await import('node:fs')
    const css = readdirSync('src', { recursive: true, encoding: 'utf8' })
      .filter((file) => file.endsWith('.css'))
      .map((file) => readFileSync(`src/${file}`, 'utf8').replace(/\/\*[\s\S]*?\*\//g, ''))
      .join('\n')
    const attributes = new Set([...css.matchAll(/\[\s*([a-zA-Z_:-]+)\s*(?:[~|^$*]?=[^\]]*)?\]/g)].map((match) => match[1].toLowerCase()))
    // #id selectors (skip hex colors inside declarations by only reading selector text).
    const selectors = [...css.matchAll(/(^|})\s*([^{}@]+)\{/g)].map((match) => match[2]).join(',')
    const ids = new Set([...selectors.matchAll(/#([a-zA-Z][\w-]*)/g)].map((match) => match[1]))
    expect(attributes.size).toBeGreaterThan(0)
    for (const name of attributes) expect(posthog.REPLAY_KEPT_ATTRIBUTES.has(name), `[${name}]`).toBe(true)
    for (const id of ids) expect(posthog.REPLAY_KEPT_IDS.has(id), `#${id}`).toBe(true)
  })

  it('reads the replay sample rate and ignores invalid values', async () => {
    vi.stubEnv('VITE_POSTHOG_REPLAY_SAMPLE_RATE', '0.1')
    let { posthog } = await loadModules()
    expect(posthog.posthogReplaySampleRate()).toBe(0.1)
    vi.resetModules()
    vi.stubEnv('VITE_POSTHOG_REPLAY_SAMPLE_RATE', '7')
    ;({ posthog } = await loadModules())
    expect(posthog.posthogReplaySampleRate()).toBe(0.02)
  })

  it('routes the remote config (/array/<key>/config) to the assets host and snapshots to capture', () => {
    expect(posthogUpstreamUrl(`https://38zero.com.br/ingest/array/${KEY}/config`).toString()).toBe(`https://us-assets.i.posthog.com/array/${KEY}/config`)
    expect(posthogUpstreamUrl(`https://38zero.com.br/ingest/array/${KEY}/config`, 'eu').host).toBe('eu-assets.i.posthog.com')
    expect(posthogUpstreamUrl('https://38zero.com.br/ingest/s/?compression=gzip-js&ver=1').toString()).toBe('https://us.i.posthog.com/s/?ver=1')
    expect(posthogUpstreamUrl('https://38zero.com.br/ingest/s/', 'eu').host).toBe('eu.i.posthog.com')
  })
})

describe('before_send on the phase 2 events', () => {
  it('scrubs PII from new events, $exception lists and replay meta', async () => {
    vi.stubEnv('VITE_POSTHOG_KEY', KEY)
    const { posthog } = await loadModules()
    const sent = [
      { uuid: 'u1', event: 'friend_request_sent', properties: { surface: 'ana@example.com', user_key: USER_KEY, nick: 'Ana', display_name: 'Ana' } },
      { uuid: 'u2', event: 'league_joined', properties: { join_source: 'code', name: 'Liga da Ana', $current_url: 'https://38zero.com.br/liga/ABCD2345?x=pedro@example.com' } },
      { uuid: 'u3', event: 'auth_completed', properties: { method: 'google', email: 'pedro@example.com', user_id: '3f2a9c1e-5b7d-4e8f-9a0b-1c2d3e4f5a6b' } },
      { uuid: 'u4', event: '$exception', properties: {
        error_type: 'TypeError',
        message: 'failed for pedro@example.com',
        $exception_list: [{ type: 'TypeError', value: 'user 3f2a9c1e-5b7d-4e8f-9a0b-1c2d3e4f5a6b (pedro@example.com) failed' }],
      } },
      { uuid: 'u5', event: '$snapshot', properties: { $snapshot_data: [{ type: 4, data: { href: 'https://38zero.com.br/multi/ROOM42#access_token=secret' } }] } },
    ].map((capture) => posthog.beforeSend(capture as never))
    const serialized = JSON.stringify(sent)
    expect(sent.every(Boolean)).toBe(true)
    expect(serialized).not.toMatch(EMAIL)
    expect(serialized).not.toMatch(UUID)
    expect(serialized).not.toContain(USER_KEY)
    expect(serialized).not.toContain('Ana')
    expect(serialized).not.toContain('ABCD2345')
    expect(serialized).not.toContain('ROOM42')
    expect(serialized).not.toContain('secret')
  })

  // The SDK gzips full snapshots and mutations into latin1 strings (fflate strFromU8(..., true))
  // before before_send runs. Build the same thing with zlib: rrweb-like DOM trees, deterministic.
  function gzippedSnapshot(seed: number): string {
    let state = seed
    const rand = () => (state = (state * 1103515245 + 12345) % 2147483648) / 2147483648
    const node = (id: number): Record<string, unknown> => ({
      type: 2, id, tagName: 'div', attributes: { class: `c${Math.floor(rand() * 1e6)}` },
      childNodes: [{ type: 3, id: id + 1, textContent: '*'.repeat(1 + Math.floor(rand() * 40)) }],
    })
    const tree = { node: { type: 0, id: 1, childNodes: Array.from({ length: 1500 }, (_, i) => node(10 + i * 2)) }, initialOffset: { top: 0, left: 0 } }
    return gzipSync(Buffer.from(JSON.stringify(tree))).toString('latin1')
  }

  it('passes gzipped replay snapshots through byte for byte and only cleans the meta href', async () => {
    vi.stubEnv('VITE_POSTHOG_KEY', KEY)
    const { posthog } = await loadModules()
    const packed = Array.from({ length: 40 }, (_, i) => gzippedSnapshot(i + 1))
    // The old regex walk would have rewritten at least one of these packets.
    expect(packed.some((data) => scrubText(data) !== data)).toBe(true)
    const snapshotData = [
      { type: 4, data: { href: 'https://38zero.com.br/multi/ROOM42?invite=abc#access_token=secret', width: 390, height: 844 }, timestamp: 1 },
      ...packed.map((data, i) => ({ type: 2, data, cv: '2024-10', timestamp: 2 + i })),
      { type: 3, cv: '2024-10', data: { source: 0, adds: packed[0], texts: packed[1], attributes: packed[2], removes: packed[3] }, timestamp: 99 },
    ]
    const consoleEvent = { type: 6, data: { plugin: 'rrweb/console@1', payload: { level: 'error', payload: ['"[auth] signInWithOtp failed:"', '"Email address \\"ana@example.com\\" is invalid"'], trace: ['https://38zero.com.br/multi/ROOMCODE99'] } }, timestamp: 100 }
    const sent = posthog.beforeSend({
      uuid: 's1',
      event: '$snapshot',
      properties: { $snapshot_data: [...snapshotData, consoleEvent], $session_id: 'sess', $current_url: 'https://38zero.com.br/liga/ABCD2345?code=x#refresh_token=y', $snapshot_bytes: 123 },
    } as never) as { properties: Record<string, unknown> } | null
    expect(sent).not.toBeNull()
    const data = sent!.properties.$snapshot_data as typeof snapshotData
    expect(data).toHaveLength(snapshotData.length)
    for (let i = 1; i < snapshotData.length; i += 1) expect(data[i]).toBe(snapshotData[i])
    for (const [i, packet] of packed.entries()) {
      expect((data[i + 1] as { data: string }).data).toBe(packet)
      expect(() => gunzipSync(Buffer.from((data[i + 1] as { data: string }).data, 'latin1'))).not.toThrow()
    }
    expect(data[0]).toEqual({ type: 4, data: { href: 'https://38zero.com.br/multi/:code', width: 390, height: 844 }, timestamp: 1 })
    expect(sent!.properties.$current_url).toBe('https://38zero.com.br/liga/:key')
    expect(sent!.properties.$session_id).toBe('sess')
    // The console plugin event (raw console arguments, never masked by rrweb) does not leave.
    const serialized = JSON.stringify(sent)
    expect(serialized).not.toContain('rrweb/console')
    expect(serialized).not.toContain('ana@example.com')
    expect(serialized).not.toContain('ROOMCODE99')
  })

  // rrweb/network@1 (started when the project turns on networkPayloadCapture) records the full URL
  // of every navigation and request. The client drops every request; before_send drops the plugin.
  it('drops replay network plugin events and keeps full snapshots and mutations by reference', async () => {
    vi.stubEnv('VITE_POSTHOG_KEY', KEY)
    const { posthog } = await loadModules()
    const packed = gzippedSnapshot(7)
    const fullSnapshot = { type: 2, data: packed, cv: '2024-10', timestamp: 1 }
    const mutation = { type: 3, cv: '2024-10', data: { source: 0, adds: packed, texts: [], attributes: [], removes: [] }, timestamp: 2 }
    const network = {
      type: 6,
      data: {
        plugin: 'rrweb/network@1',
        payload: {
          requests: [
            { name: 'https://38zero.com.br/multi/ROOMNAV88?invite=nav123', entryType: 'navigation', isInitial: true },
            { name: 'https://abc.supabase.co/rest/v1/multiplayer_rooms?code=eq.ROOMNET77&select=*', entryType: 'resource', initiatorType: 'fetch' },
          ],
        },
      },
      timestamp: 3,
    }
    const otherPlugin = { type: 6, data: { plugin: 'rrweb/sequential-id@1', payload: { id: 1 } }, timestamp: 4 }
    const sent = posthog.beforeSend({
      uuid: 's2',
      event: '$snapshot',
      properties: { $snapshot_data: [fullSnapshot, network, mutation, otherPlugin], $session_id: 'sess' },
    } as never) as { properties: Record<string, unknown> } | null
    expect(sent).not.toBeNull()
    const data = sent!.properties.$snapshot_data as unknown[]
    expect(data).toHaveLength(3)
    expect(data[0]).toBe(fullSnapshot)
    expect(data[1]).toBe(mutation)
    expect(data[2]).toBe(otherPlugin)
    const serialized = JSON.stringify(sent)
    expect(serialized).not.toContain('rrweb/network')
    expect(serialized).not.toMatch(/ROOMNAV88|ROOMNET77|nav123|invite/)
  })

  // With capture_pageview off, posthog-recorder logs a custom event (rrweb type 5) on every SPA
  // navigation: { tag: '$url_changed', payload: { href: origin + pathname + search } }.
  it('cleans the href of replay custom events ($url_changed and friends), whatever the tag', async () => {
    vi.stubEnv('VITE_POSTHOG_KEY', KEY)
    const { posthog } = await loadModules()
    const packed = gzippedSnapshot(7)
    const snapshotData = [
      { type: 5, data: { tag: '$url_changed', payload: { href: 'https://38zero.com.br/multi/ROOM42?invite=x' } }, timestamp: 1 },
      { type: 5, data: { tag: '$url_changed', payload: { href: 'https://38zero.com.br/liga/KEY' } }, timestamp: 2 },
      { type: 5, data: { tag: '$pageview', payload: { href: 'https://38zero.com.br/multi/ROOMSPA55?invite=zzz123&k=v' } }, timestamp: 3 },
      { type: 5, data: { tag: 'other', href: 'https://38zero.com.br/liga/LIGAKEY99?code=x#access_token=y', payload: { note: 'kept' } }, timestamp: 4 },
      { type: 5, data: { tag: '$json_ld', payload: null }, timestamp: 5 },
      { type: 2, data: packed, cv: '2024-10', timestamp: 6 },
      { type: 3, cv: '2024-10', data: { source: 0, adds: packed }, timestamp: 7 },
    ]
    const sent = posthog.beforeSend({ uuid: 's2', event: '$snapshot', properties: { $snapshot_data: snapshotData } } as never) as { properties: Record<string, unknown> } | null
    const data = sent!.properties.$snapshot_data as Array<{ data: Record<string, unknown> }>
    expect(data).toHaveLength(snapshotData.length)
    expect(data[0]).toEqual({ type: 5, data: { tag: '$url_changed', payload: { href: 'https://38zero.com.br/multi/:code' } }, timestamp: 1 })
    expect(data[1]).toEqual({ type: 5, data: { tag: '$url_changed', payload: { href: 'https://38zero.com.br/liga/:key' } }, timestamp: 2 })
    expect(data[2].data.payload).toEqual({ href: 'https://38zero.com.br/multi/:code' })
    expect(data[3].data).toEqual({ tag: 'other', href: 'https://38zero.com.br/liga/:key', payload: { note: 'kept' } })
    expect(data[4]).toBe(snapshotData[4])
    expect(data[5]).toBe(snapshotData[5])
    expect(data[6]).toBe(snapshotData[6])
    const serialized = JSON.stringify(data.slice(0, 5))
    for (const secret of ['ROOM42', 'invite', 'ROOMSPA55', 'zzz123', 'LIGAKEY99', '/liga/KEY', 'access_token']) expect(serialized).not.toContain(secret)
  })

  it('cleans $exception frames and URLs inside the message, and caps the frame list', async () => {
    vi.stubEnv('VITE_POSTHOG_KEY', KEY)
    const { posthog } = await loadModules()
    const inline = 'https://38zero.com.br/multi/ROOMCODE99?invite=abc#access_token=zzz'
    const frames = [
      ...Array.from({ length: 60 }, (_, i) => ({ filename: `https://38zero.com.br/assets/index-${i}.js`, function: 'f', lineno: i, colno: 1, in_app: true })),
      { filename: inline, abs_path: inline, function: 'inline', lineno: 3, colno: 7, in_app: true, pre_context: ['send("pedro@example.com")'] },
    ]
    const sent = posthog.beforeSend({
      uuid: 'e1',
      event: '$exception',
      properties: {
        $current_url: inline,
        $exception_list: [{
          type: 'Error',
          value: 'fetch https://38zero.com.br/liga/ABCD1234?code=secret#refresh_token=r3fr3sh failed for ana@example.com',
          mechanism: { handled: false, synthetic: false, type: 'onerror' },
          stacktrace: { type: 'raw', frames },
        }],
      },
    } as never) as { properties: Record<string, unknown> } | null
    expect(sent).not.toBeNull()
    const [entry] = sent!.properties.$exception_list as Array<{ value: string; mechanism: unknown; stacktrace: { type: string; frames: Array<Record<string, unknown>> } }>
    expect(entry.value).toBe('fetch https://38zero.com.br/liga/:key failed for [email]')
    expect(entry.mechanism).toEqual({ handled: false, synthetic: false, type: 'onerror' })
    expect(entry.stacktrace.type).toBe('raw')
    expect(entry.stacktrace.frames).toHaveLength(30)
    const last = entry.stacktrace.frames.at(-1)!
    expect(last).toMatchObject({ filename: 'https://38zero.com.br/multi/:code', abs_path: 'https://38zero.com.br/multi/:code', function: 'inline', lineno: 3, colno: 7, in_app: true })
    expect(entry.stacktrace.frames[0].filename).toBe('https://38zero.com.br/assets/index-31.js')
    const serialized = JSON.stringify(sent)
    for (const leak of ['ROOMCODE99', 'invite', 'zzz', 'ABCD1234', 'secret', 'r3fr3sh']) expect(serialized).not.toContain(leak)
    expect(serialized).not.toMatch(EMAIL)
  })

  it('cleans relative room and league links and loose auth parameters inside $exception text', async () => {
    vi.stubEnv('VITE_POSTHOG_KEY', KEY)
    const { posthog } = await loadModules()
    const sent = posthog.beforeSend({
      uuid: 'e2',
      event: '$exception',
      properties: {
        $exception_list: [{
          type: 'TypeError at /multi/ROOMCODE99?invite=abc#access_token=zzz',
          value: 'GET /liga/ABCD1234?code=secret#refresh_token=xyz failed (refresh_token=xyz&token=t0k3n)',
          stacktrace: { type: 'raw', frames: [{ filename: '/multi/ROOMCODE99?invite=abc#access_token=zzz', function: 'inline', lineno: 1, colno: 1 }] },
        }],
      },
    } as never) as { properties: Record<string, unknown> } | null
    expect(sent).not.toBeNull()
    const [entry] = sent!.properties.$exception_list as Array<{ type: string; value: string; stacktrace: { frames: Array<Record<string, unknown>> } }>
    expect(entry.type).toBe('TypeError at /multi/:code')
    expect(entry.value).toBe('GET /liga/:key failed (refresh_token=[redacted]&token=[redacted])')
    expect(entry.stacktrace.frames[0].filename).toBe('/multi/:code')
    const serialized = JSON.stringify(sent)
    for (const leak of ['ROOMCODE99', 'invite=abc', 'zzz', 'ABCD1234', 'secret', 'xyz', 't0k3n']) expect(serialized).not.toContain(leak)
  })

  it('drops objects nested past the depth limit instead of sending them raw', () => {
    const result = sanitizeCapture({ properties: { a: { b: { c: { d: { e: 'raw' }, s: 'pedro@example.com', list: ['x'] } }, keep: 1 } } })
    expect(result.properties).toEqual({ a: { b: { c: { s: '[email]' } }, keep: 1 } })
  })
})
