// @vitest-environment jsdom
//
// The measurement events of the mobile rework, phase 0: onboarding_step, tab_switch, sheet_open
// (src/shellEvents.ts) and first_room_created_d0 (src/analytics.ts). PostHog only.
import './dom-setup'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ANALYTICS_OPT_OUT_KEY } from '../src/posthogCommon'
import { posthogRule, toPosthogEvent } from '../src/posthogEvents'

const KEY = 'phc_testKey1234567890'
const FIRST_OPEN_KEY = '38-0:analytics:first-open:v1'
const HOUR = 60 * 60 * 1000

function fakePosthog() {
  return {
    init: vi.fn(),
    capture: vi.fn(),
    identify: vi.fn(),
    reset: vi.fn(),
    get_distinct_id: vi.fn(() => '0190b7a2-aaaa-7bbb-8ccc-0123456789ab'),
    get_property: vi.fn(() => undefined),
    opt_out_capturing: vi.fn(),
    opt_in_capturing: vi.fn(),
    has_opted_out_capturing: vi.fn(() => false),
  }
}

async function modules() {
  const ph = fakePosthog()
  const posthog = await import('../src/posthog')
  const analytics = await import('../src/analytics')
  const shell = await import('../src/shellEvents')
  posthog.resetPosthogForTests()
  await posthog.loadPosthog(async () => ({ default: ph as never }))
  return { analytics, shell, ph }
}

function captured(ph: ReturnType<typeof fakePosthog>, event: string): Record<string, unknown>[] {
  return ph.capture.mock.calls.filter((call) => call[0] === event).map((call) => call[1] as Record<string, unknown>)
}

function withGtag() {
  const gtag = vi.fn()
  ;(window as unknown as { gtag?: unknown }).gtag = gtag
  return { gtag, restore: () => { delete (window as unknown as { gtag?: unknown }).gtag } }
}

const ROOM = { visibility: 'private', competition: 'brasileirao', capacity: 4, human_count: 1, cpu_count: 0, participant_role: 'host' }

beforeEach(() => {
  vi.resetModules()
  vi.unstubAllEnvs()
  sessionStorage.clear()
  localStorage.clear()
  vi.stubEnv('VITE_POSTHOG_KEY', KEY)
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

describe('the four events are registered for PostHog', () => {
  it.each(['onboarding_step', 'tab_switch', 'sheet_open', 'first_room_created_d0'] as const)('%s keeps its name and properties', (name) => {
    expect(posthogRule(name)).toBe('same')
    expect(toPosthogEvent(name, { step: 'duel' })).toEqual({ event: name, properties: { step: 'duel' } })
  })
})

describe('onboarding_step, tab_switch and sheet_open', () => {
  it('onboarding_step carries the step, its place in the flow and what the player did', async () => {
    const { shell, ph } = await modules()
    shell.trackOnboardingStep('slide', 'viewed', 2)
    shell.trackOnboardingStep('duel')
    shell.trackOnboardingStep('account', 'skipped')
    shell.trackOnboardingStep('invite', 'done', 3)
    expect(captured(ph, 'onboarding_step').map((p) => [p.step, p.step_number, p.action, p.slide])).toEqual([
      ['slide', 1, 'viewed', 2],
      ['duel', 2, 'viewed', undefined],
      ['account', 5, 'skipped', undefined],
      // `slide` belongs to the slide step only.
      ['invite', 7, 'done', undefined],
    ])
    expect(shell.ONBOARDING_STEPS).toEqual(['slide', 'duel', 'first_signing', 'result', 'account', 'push', 'invite'])
    expect(captured(ph, 'onboarding_step')[0]).toMatchObject({ app: '38zero', platform: 'web' })
  })

  it('tab_switch carries both tabs and marks a tap on the active tab', async () => {
    const { shell, ph } = await modules()
    shell.trackTabSwitch('play', 'multi')
    shell.trackTabSwitch('multi', 'multi')
    expect(captured(ph, 'tab_switch').map((p) => [p.from_tab, p.to_tab, p.reselect])).toEqual([
      ['play', 'multi', false],
      ['multi', 'multi', true],
    ])
    expect(shell.APP_TABS).toEqual(['play', 'multi', 'passport', 'profile'])
  })

  it('sheet_open carries fixed slugs only: free text is never sent', async () => {
    const { shell, ph } = await modules()
    shell.trackSheetOpen('room_settings', 'multiplayer')
    shell.trackSheetOpen('position')
    shell.trackSheetOpen('Sala do João', 'multiplayer')
    shell.trackSheetOpen('create_room', 'sala ABCD')
    expect(captured(ph, 'sheet_open').map((p) => [p.sheet, p.surface])).toEqual([
      ['room_settings', 'multiplayer'],
      ['position', undefined],
      ['create_room', undefined],
    ])
  })

  it('none of them reaches GA4', async () => {
    const { gtag, restore } = withGtag()
    const { shell, analytics } = await modules()
    shell.trackOnboardingStep('result')
    shell.trackTabSwitch('play', 'profile')
    shell.trackSheetOpen('position')
    analytics.firstOpenAt()
    analytics.trackEvent('multiplayer_room_created', ROOM, { room_kind: 'private' })
    restore()
    const names = gtag.mock.calls.filter((call) => call[0] === 'event').map((call) => call[1])
    expect(names).toEqual(['multiplayer_room_created'])
  })
})

describe('first_room_created_d0', () => {
  it('goes out once, with the first room a new device creates within 24 hours of its first open', async () => {
    const { analytics, ph } = await modules()
    const openedAt = Date.now()
    expect(analytics.firstOpenAt(openedAt)).toBe(openedAt)
    vi.spyOn(Date, 'now').mockReturnValue(openedAt + 5 * HOUR + 1)
    analytics.trackEvent('multiplayer_room_created', ROOM, { room_kind: 'private' })
    analytics.trackEvent('multiplayer_room_created', { ...ROOM, visibility: 'public' }, { room_kind: 'public' })
    expect(captured(ph, 'multiplayer_room_created')).toHaveLength(2)
    expect(captured(ph, 'first_room_created_d0')).toEqual([
      expect.objectContaining({ hours_since_first_open: 5, competition: 'brasileirao', visibility: 'private', room_kind: 'private' }),
    ])
    // Not again after a reload either.
    vi.resetModules()
    const next = await modules()
    next.analytics.trackEvent('multiplayer_room_created', ROOM, { room_kind: 'private' })
    expect(captured(next.ph, 'first_room_created_d0')).toEqual([])
  })

  it('stamps the first open at the first page load of a new device, and keeps it', async () => {
    const { analytics } = await modules()
    const before = Date.now()
    analytics.initializeAnalytics()
    const stamped = Number(localStorage.getItem(FIRST_OPEN_KEY))
    expect(stamped).toBeGreaterThanOrEqual(before)
    expect(analytics.firstOpenAt(stamped + 3 * HOUR)).toBe(stamped)
  })

  it('does not count the last hour of the next day', async () => {
    const { analytics, ph } = await modules()
    const openedAt = Date.now()
    analytics.firstOpenAt(openedAt)
    vi.spyOn(Date, 'now').mockReturnValue(openedAt + 24 * HOUR)
    analytics.trackEvent('multiplayer_room_created', ROOM, { room_kind: 'private' })
    expect(captured(ph, 'first_room_created_d0')).toEqual([])
    // Still inside the window one millisecond earlier.
    vi.mocked(Date.now).mockReturnValue(openedAt + 24 * HOUR - 1)
    analytics.trackEvent('multiplayer_room_created', ROOM, { room_kind: 'private' })
    expect(captured(ph, 'first_room_created_d0')).toEqual([expect.objectContaining({ hours_since_first_open: 23 })])
  })

  it('a device that was already playing before the stamp existed is never a first day', async () => {
    localStorage.setItem('38-0:save:v1', '{}')
    const { analytics, ph } = await modules()
    expect(analytics.firstOpenAt()).toBeNull()
    expect(localStorage.getItem(FIRST_OPEN_KEY)).toBe('0')
    analytics.trackEvent('multiplayer_room_created', ROOM, { room_kind: 'private' })
    expect(captured(ph, 'first_room_created_d0')).toEqual([])
  })

  it('stores and sends nothing for a visitor who opted out of usage statistics', async () => {
    localStorage.setItem(ANALYTICS_OPT_OUT_KEY, '1')
    const { analytics, ph } = await modules()
    analytics.initializeAnalytics()
    analytics.trackEvent('multiplayer_room_created', ROOM, { room_kind: 'private' })
    expect(localStorage.getItem(FIRST_OPEN_KEY)).toBeNull()
    expect(localStorage.getItem('38-0:analytics:first-room-d0:v1')).toBeNull()
    expect(ph.capture).not.toHaveBeenCalled()
  })

  it('joining a room is not creating one', async () => {
    const { analytics, ph } = await modules()
    analytics.firstOpenAt()
    analytics.trackEvent('multiplayer_join_completed', { ...ROOM, participant_role: 'guest' }, { room_kind: 'private' })
    expect(captured(ph, 'first_room_created_d0')).toEqual([])
  })
})
