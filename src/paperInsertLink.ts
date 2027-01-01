import type { AdSlotKey } from './ads'

// Where the Estalo insert leads, by device, with the campaign each store and the site can read.

export type PaperInsertDestination = 'app_store' | 'google_play' | 'site'

const CAMPAIGN = 'paper_insert'
// No country in the address: Apple opens the store of the visitor's country.
const APP_STORE_URL = 'https://apps.apple.com/app/id6818821786'
// The provider id of App Store Connect. Apple attributes a campaign (`ct`) only next to it.
const APP_STORE_PROVIDER: string | null = null
const GOOGLE_PLAY_URL = 'https://play.google.com/store/apps/details'
const SITE_URL = 'https://estalo.xyz/'

type Device = Pick<Navigator, 'userAgent' | 'maxTouchPoints'>

export function paperInsertDestination(device: Device = navigator): PaperInsertDestination {
  const { userAgent, maxTouchPoints } = device
  if (/android/i.test(userAgent)) return 'google_play'
  // An iPad says it is a Mac. No Mac has a touch screen.
  if (/iphone|ipad|ipod/i.test(userAgent) || (/macintosh/i.test(userAgent) && maxTouchPoints > 1)) return 'app_store'
  return 'site'
}

export function paperInsertUrl(
  destination: PaperInsertDestination,
  slotKey: AdSlotKey,
  provider = APP_STORE_PROVIDER,
): string {
  const campaign = new URLSearchParams({
    utm_source: '38zero',
    utm_medium: 'referral',
    utm_campaign: CAMPAIGN,
    utm_content: slotKey,
  })
  if (destination === 'app_store') {
    const params = new URLSearchParams({ ...(provider ? { pt: provider } : {}), ct: `38zero-${CAMPAIGN}` })
    return `${APP_STORE_URL}?${params}`
  }
  if (destination === 'google_play') {
    const params = new URLSearchParams({ id: 'com.estalo.estalo', referrer: campaign.toString() })
    return `${GOOGLE_PLAY_URL}?${params}`
  }
  return `${SITE_URL}?${campaign}`
}
