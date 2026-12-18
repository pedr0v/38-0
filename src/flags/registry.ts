type FlagDefinition = {
  description: string
  owner: `@${string}`
  removeBy: `${number}-${number}-${number}`
  defaultOn: boolean
  surface: 'app' | 'web' | 'any'
}

// index.html mirrors the web shell defaults before the bundle loads.
export const flagRegistry = {
  app_shell: {
    description: 'Tab navigation in the store apps',
    owner: '@lider-38nil', removeBy: '2027-01-31', defaultOn: true, surface: 'app',
  },
  onboarding_v1: {
    description: 'Guided first open and first Daily Challenge',
    owner: '@lider-38nil', removeBy: '2027-01-31', defaultOn: false, surface: 'any',
  },
  mobile_web_shell: {
    description: 'Tab navigation on the phone website',
    owner: '@lider-38nil', removeBy: '2027-01-31', defaultOn: true, surface: 'web',
  },
  desktop_shell: {
    description: 'Side rail on the desktop website',
    owner: '@lider-38nil', removeBy: '2027-01-31', defaultOn: true, surface: 'web',
  },
  daily_retry_offer_v2: {
    description: 'Member offer experiment after a lost Daily Challenge',
    owner: '@lider-38nil', removeBy: '2027-01-15', defaultOn: false, surface: 'any',
  },
  mp_room_do: {
    description: 'Request custom rooms on Durable Objects, subject to mp-api admission',
    owner: '@lider-38nil', removeBy: '2027-03-31', defaultOn: false, surface: 'any',
  },
  career_mode: {
    description: 'Career mode at boot',
    owner: '@lider-38nil', removeBy: '2027-02-28', defaultOn: false, surface: 'any',
  },
  match_3d: {
    description: '3D match broadcast on the website',
    owner: '@lider-38nil', removeBy: '2027-02-28', defaultOn: false, surface: 'web',
  },
} as const satisfies Record<string, FlagDefinition>

export type RemoteFlagKey = keyof typeof flagRegistry
export const REMOTE_FLAG_KEYS = Object.keys(flagRegistry) as readonly RemoteFlagKey[]
