// The campaign a visit arrived with, kept for GA4.
//
// The Home replaces the address with a clean one (`/?play=...`) as soon as it renders, and gtag.js
// only loads after the first interaction. By then the address has no UTM and no click id. GA4 reads
// the campaign from the address of the events it receives (`page_location`), so a campaign that
// landed on the Home never reached its traffic-source reports.
//
// This module reads the campaign parameters of the landing address before anything cleans it, and
// analytics.ts puts them back on `page_location` for the GA4 events up to and including the first
// `page_view` of this page load. Later events are left alone.

/**
 * The parameters GA4 reads a campaign from: the UTM set and the click ids of Google Ads. Nothing
 * else of the address is kept, so a deep link, an invite code or a token never reaches GA4 here.
 */
export const GA4_CAMPAIGN_PARAMS: readonly string[] = [
  'utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'utm_id',
  'utm_source_platform', 'utm_creative_format', 'utm_marketing_tactic',
  'gclid', 'gbraid', 'wbraid', 'dclid', 'gad_source', 'gad_campaignid',
]

const MAX_VALUE_LENGTH = 256

let campaignQuery = ''

function printable(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index)
    if (code < 0x20 || code === 0x7f) return false
  }
  return true
}

/**
 * The campaign parameters of an address as a query string, in the order of GA4_CAMPAIGN_PARAMS, or
 * '' when it has none. A value that could be an email address (GA4 must not receive personal data)
 * or that is not plain text is dropped.
 */
export function ga4CampaignQuery(search: string): string {
  let params: URLSearchParams
  try {
    params = new URLSearchParams(search)
  } catch {
    return ''
  }
  const kept = new URLSearchParams()
  for (const key of GA4_CAMPAIGN_PARAMS) {
    const value = params.get(key)?.trim()
    if (!value || value.length > MAX_VALUE_LENGTH || value.includes('@') || !printable(value)) continue
    kept.set(key, value)
  }
  return kept.toString()
}

/** Reads the campaign of the landing address. Call it before the app or the Home cleans it. */
export function captureGa4LandingCampaign(
  search = typeof location !== 'undefined' ? location.search : '',
): void {
  campaignQuery = ga4CampaignQuery(search)
}

/**
 * `location` with the landing campaign in its query string, or undefined when this page load has
 * no campaign left to report. `location` is an absolute address without a query of its own.
 */
export function ga4LandingCampaignLocation(location: string): string | undefined {
  if (!campaignQuery || !/^https?:\/\//.test(location)) return undefined
  return `${location.split(/[?#]/)[0]}?${campaignQuery}`
}

/** The first `page_view` went out with the campaign: the events after it keep their own address. */
export function settleGa4LandingCampaign(): void {
  campaignQuery = ''
}
