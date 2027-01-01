import type { RemoteFlagKey } from './registry'

type FlagMetadata = {
  description: string
  owner: `@${string}`
  removeBy: `${number}-${number}-${number}`
}

export const flagMetadata = {
  app_shell: {
    description: 'Tab navigation in the store apps',
    owner: '@lider-38nil', removeBy: '2027-02-28',
  },
  onboarding_v1: {
    description: 'Guided first open and first Daily Challenge',
    owner: '@lider-38nil', removeBy: '2027-02-28',
  },
  mobile_web_shell: {
    description: 'Tab navigation on the phone website',
    owner: '@lider-38nil', removeBy: '2027-02-28',
  },
  desktop_shell: {
    description: 'Side rail on the desktop website',
    owner: '@lider-38nil', removeBy: '2027-02-28',
  },
  daily_retry_offer_v2: {
    description: 'Member offer experiment after a lost Daily Challenge',
    owner: '@lider-38nil', removeBy: '2027-02-28',
  },
  mp_room_do: {
    description: 'Request custom rooms on Durable Objects, subject to mp-api admission',
    owner: '@lider-38nil', removeBy: '2027-03-31',
  },
  career_mode: {
    description: 'Career mode at boot',
    owner: '@lider-38nil', removeBy: '2027-02-28',
  },
  match_3d: {
    description: '3D match broadcast on the website',
    owner: '@lider-38nil', removeBy: '2027-02-28',
  },
  functions_near_database: {
    description: 'Run friends, multiplayer-room and native-store-sync in the region of the database',
    owner: '@lider-38nil', removeBy: '2027-02-28',
  },
  paper_insert_estalo: {
    description: 'Estalo and the member call in the paper inserts of the website, in place of AdSense',
    owner: '@lider-38nil', removeBy: '2027-03-31',
  },
} as const satisfies Record<RemoteFlagKey, FlagMetadata>
