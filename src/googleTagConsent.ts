import { AD_CLIENT } from './ads'

type ConsentBits = { consents?: Record<number, boolean> }
type TcData = {
  cmpStatus?: string
  cmpLoaded?: boolean
  gdprApplies?: boolean
  eventStatus?: string
  displayStatus?: string
  purpose?: ConsentBits
  vendor?: ConsentBits
  // 0 = prohibited; 2 = requires legitimate interest (not consent).
  publisher?: { restrictions?: Record<number, Record<number, number>> }
}
type Listener = (data: TcData | null, success?: boolean) => void
const GOOGLE_VENDOR = 755
const CMP_SRC = `https://fundingchoicesmessages.google.com/i/${AD_CLIENT}`

export function observeGoogleTagConsent(update: (allowed: boolean) => void): void {
  const w = window as Window & {
    __tcfapi?: (command: 'addEventListener' | 'ping', version: 2, callback: Listener) => void
    googlefc?: { callbackQueue?: { push: (entry: Record<string, () => void>) => void } }
  }
  const queue = (w.googlefc ??= {}).callbackQueue ??= [] as Record<string, () => void>[]
  // Read at registration: SPA navigation may clean the query while the CMP boots.
  const forced = new URLSearchParams(location.search).get('fc') === 'alwaysshow'
  let outside = false
  let sawApplicable = false
  let subscribed = false
  let revision = 0
  const subscribe = () => {
    if (subscribed || !w.__tcfapi) return
    subscribed = true
    w.__tcfapi('addEventListener', 2, (data, success) => {
      revision++
      if (success !== true || data?.cmpStatus !== 'loaded') return update(false)
      if (data.gdprApplies === false && !data.eventStatus) return update(outside)
      outside = false
      sawApplicable ||= data.gdprApplies === true
      // Opening or reopening the panel is not a choice. Its bits may be empty
      // even with saved consent; keep the last decision (initially blocked).
      if (data.eventStatus === 'cmpuishown') return
      const settled = data.eventStatus === 'tcloaded' || data.eventStatus === 'useractioncomplete'
      update(data.gdprApplies === true && settled && data.vendor?.consents?.[GOOGLE_VENDOR] === true &&
        [1, 3, 4, 7].every(id => {
          const restriction = data.publisher?.restrictions?.[id]?.[GOOGLE_VENDOR]
          return data.purpose?.consents?.[id] === true && (restriction === undefined || restriction === 1)
        }))
    })
  }
  queue.push({ CONSENT_API_READY: subscribe })
  queue.push({ CONSENT_DATA_READY: () => {
    subscribe()
    // A false gdprApplies can arrive transiently even just before the banner appears.
    // Only allow the no-banner path when Funding Choices says data is ready AND its
    // live ping confirms no applicable message. Never infer it from a timeout.
    if (forced || sawApplicable || !w.__tcfapi) return
    const before = revision
    w.__tcfapi('ping', 2, data => {
      if (revision !== before || data?.cmpLoaded !== true || data.cmpStatus !== 'loaded' ||
          data.displayStatus !== 'disabled' || data.gdprApplies !== false) return
      outside = true
      update(true)
    })
  } })
  if (w.__tcfapi) subscribe()
  else if (!Array.from(document.scripts).some(script => script.src === CMP_SRC)) {
    // Static pages and SPA views without ad slots still need the CMP, not an AdSense unit.
    const script = document.createElement('script')
    script.async = true
    script.src = CMP_SRC
    document.head.append(script)
  }
}
