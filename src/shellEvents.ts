// Events of the app shell and of the first open (mobile rework, phase 0). PostHog only: GA4 never
// had them and is not in the store apps. The names are registered in src/posthogEvents.ts and
// described in ANALYTICS.md ("App shell and first open"). first_room_created_d0, the fourth event
// of the set, is sent by trackEvent itself (src/analytics.ts) next to multiplayer_room_created.

import { trackPosthogEvent } from './analytics'

// The first-open flow, in order. `slide` is one of the short opening screens.
export const ONBOARDING_STEPS = ['slide', 'duel', 'first_signing', 'result', 'account', 'push', 'invite'] as const
export type OnboardingStep = (typeof ONBOARDING_STEPS)[number]
// `viewed` when the step shows, `done` when the player completes it, `skipped` when they pass it
// ("Pular", "Agora não", "Depois").
export type OnboardingAction = 'viewed' | 'done' | 'skipped'

export const APP_TABS = ['play', 'multi', 'passport', 'profile'] as const
const CAREER_TABS = ['play', 'career', 'multi', 'passport', 'profile'] as const
export type AppTab = (typeof CAREER_TABS)[number]

export function appTabs(careerEnabled: boolean): readonly AppTab[] {
  return careerEnabled ? CAREER_TABS : APP_TABS
}

const SLUG = /^[a-z][a-z0-9_]{0,39}$/

/** A step of the first-open flow. `slide` is the number of the opening screen (1 to 3). */
export function trackOnboardingStep(step: OnboardingStep, action: OnboardingAction = 'viewed', slide?: number): void {
  trackPosthogEvent('onboarding_step', {
    step,
    step_number: ONBOARDING_STEPS.indexOf(step) + 1,
    action,
    slide: step === 'slide' && Number.isInteger(slide) ? slide : undefined,
  })
}

/** A tap on the tab bar, or a click on a tab of the desktop rail. The same tab twice is the "back to the top" tap. */
export function trackTabSwitch(fromTab: AppTab, toTab: AppTab): void {
  trackPosthogEvent('tab_switch', { from_tab: fromTab, to_tab: toTab, reselect: fromTab === toTab })
}

/**
 * A sheet opened. `sheet` is its fixed slug (`position`, `room_settings`, `create_room`...) and
 * `surface` the screen it opened on. Anything that is not a slug is not sent.
 */
export function trackSheetOpen(sheet: string, surface?: string): void {
  if (!SLUG.test(sheet)) return
  trackPosthogEvent('sheet_open', { sheet, surface: surface && SLUG.test(surface) ? surface : undefined })
}
