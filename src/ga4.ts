import { isNativeExperience } from './native.ts'
import { storedAnalyticsOptOut } from './posthogCommon'
import { ga4CampaignQuery } from './ga4Campaign'
import { observeGoogleTagConsent } from './googleTagConsent'

type Gtag = (...args: unknown[]) => void
const GOOGLE_ADS_ID = 'AW-18234737128'
const GTAG_BASE_URL = 'https://www.googletagmanager.com/gtag/js'
const GTAG_FALLBACK_DELAY_MS = 10000

export function resolveGa4MeasurementId(hostname: string, allowFallback = true): string | undefined {
  const host = hostname.toLowerCase()
  if (/(^|\.)38zero\.com\.br$/.test(host)) return 'G-8T30V27K6X'
  if (/(^|\.)38nil\.fun$/.test(host)) return 'G-56VLMD3P14'
  return allowFallback ? import.meta.env.VITE_GA4_ID || undefined : undefined
}

function gtagScriptSrc(id: string): string {
  return `${GTAG_BASE_URL}?id=${encodeURIComponent(id)}`
}

function hasGtagScript(): boolean {
  return document.head.querySelector(`script[src^="${GTAG_BASE_URL}"]`) !== null
}

function appendGtagScript(id: string): void {
  if (hasGtagScript()) return
  const script = document.createElement('script')
  script.async = true
  script.src = gtagScriptSrc(id)
  document.head.appendChild(script)
}

function deferGoogleTag(ready: () => void): void {
  let done = false
  let fallbackTimer: number | undefined
  const interactionEvents = ['pointerdown', 'keydown', 'touchstart', 'scroll'] as const

  const cleanup = () => {
    window.removeEventListener('load', onLoad)
    for (const event of interactionEvents) {
      window.removeEventListener(event, trigger)
    }
    if (fallbackTimer !== undefined) window.clearTimeout(fallbackTimer)
  }

  const load = () => {
    if (done) return
    done = true
    cleanup()
    ready()
  }

  function trigger() {
    load()
  }

  function onLoad() {
    fallbackTimer = window.setTimeout(load, GTAG_FALLBACK_DELAY_MS)
  }

  if (document.readyState === 'complete') {
    onLoad()
  } else {
    window.addEventListener('load', onLoad, { once: true })
  }
  for (const event of interactionEvents) {
    window.addEventListener(event, trigger, { once: true, passive: event !== 'keydown' })
  }
}

function startGoogleTag(id: string | undefined, staticPage: boolean): void {
  const w = window as typeof window & { dataLayer?: unknown[]; gtag?: Gtag }
  const campaign = ga4CampaignQuery(location.search)
  const landing = campaign ? `${location.origin}${location.pathname}?${campaign}` : undefined
  let ready = false
  let allowed = false
  let started = false
  const start = () => {
    // G- and AW- destinations can be linked in Google, so gating only the AW config
    // does not guarantee zero Ads traffic. Do not load either destination before the CMP.
    if (!ready || !allowed || started || storedAnalyticsOptOut() || hasGtagScript()) return
    started = true
    const layer = w.dataLayer ??= []
    // gtag expects the Arguments object. No app events are queued before permission.
    // eslint-disable-next-line prefer-rest-params
    w.gtag ??= function gtag() { layer.push(arguments) } as Gtag
    w.gtag('js', new Date())
    // The SPA sends page_view from trackScreen, not from config.
    if (id) w.gtag('config', id, staticPage ? {} : { send_page_view: false })
    w.gtag('config', GOOGLE_ADS_ID, landing ? { page_location: landing } : {})
    appendGtagScript(id ?? GOOGLE_ADS_ID)
  }
  deferGoogleTag(() => { ready = true; start() })
  observeGoogleTagConsent(next => {
    allowed = next
    if (!allowed && started) {
      // Removing a <script> cannot stop already executing vendor code. Retire this
      // document rather than sending a denied consent update from a live tag.
      started = false
      ready = false
      delete w.gtag
      location.reload()
      return
    }
    start()
  })
}

export function installGa4(): void {
  if (isNativeExperience() || storedAnalyticsOptOut()) return
  const id = resolveGa4MeasurementId(location.hostname)
  if (id) startGoogleTag(id, false)
}

export function installStaticGoogleTag(): void {
  if (isNativeExperience() || storedAnalyticsOptOut()) return
  startGoogleTag(resolveGa4MeasurementId(location.hostname, false), true)
}
