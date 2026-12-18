type FlagDefinition = {
  defaultOn: boolean
  surface: 'app' | 'web' | 'any'
}

// Only what the client needs at runtime ships here. Description, owner and removal date live in
// ./metadata.ts, which src may not import, so they stay out of the bundle.
// index.html mirrors the web shell defaults before the bundle loads.
export const flagRegistry = {
  app_shell: { defaultOn: true, surface: 'app' },
  onboarding_v1: { defaultOn: false, surface: 'any' },
  mobile_web_shell: { defaultOn: true, surface: 'web' },
  desktop_shell: { defaultOn: true, surface: 'web' },
  daily_retry_offer_v2: { defaultOn: false, surface: 'any' },
  mp_room_do: { defaultOn: false, surface: 'any' },
  career_mode: { defaultOn: false, surface: 'any' },
  match_3d: { defaultOn: false, surface: 'web' },
} as const satisfies Record<string, FlagDefinition>

export type RemoteFlagKey = keyof typeof flagRegistry
export const REMOTE_FLAG_KEYS = Object.keys(flagRegistry) as readonly RemoteFlagKey[]
