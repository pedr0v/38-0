type FlagDefinition = {
  defaultOn: boolean
  surface: 'app' | 'web' | 'any'
  // When a flag that turned off mid-session (the epoch's kill list, or a new answer) leaves its pin:
  // at the next safe point of navigation, or only at the next page load (it chose the graph or the
  // layout of the whole page).
  release: 'navigation' | 'boot'
}

// Only what the client needs at runtime ships here. Description, owner and removal date live in
// ./metadata.ts, which src may not import, so they stay out of the bundle.
// index.html mirrors the web shell defaults before the bundle loads.
export const flagRegistry = {
  app_shell: { defaultOn: true, surface: 'app', release: 'boot' },
  onboarding_v1: { defaultOn: false, surface: 'any', release: 'navigation' },
  mobile_web_shell: { defaultOn: true, surface: 'web', release: 'boot' },
  desktop_shell: { defaultOn: true, surface: 'web', release: 'boot' },
  daily_retry_offer_v2: { defaultOn: false, surface: 'any', release: 'navigation' },
  mp_room_do: { defaultOn: false, surface: 'any', release: 'navigation' },
  career_mode: { defaultOn: false, surface: 'any', release: 'boot' },
  admin_checkout_health: { defaultOn: false, surface: 'web', release: 'navigation' },
  match_3d: { defaultOn: false, surface: 'web', release: 'navigation' },
  functions_near_database: { defaultOn: false, surface: 'any', release: 'navigation' },
} as const satisfies Record<string, FlagDefinition>

export type RemoteFlagKey = keyof typeof flagRegistry
export const REMOTE_FLAG_KEYS = Object.keys(flagRegistry) as readonly RemoteFlagKey[]
