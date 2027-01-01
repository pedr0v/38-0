export const AD_CLIENT = 'ca-pub-7014955115458725' as const

// public/ads.txt must stay in sync with AD_CLIENT.
// In-page Auto ads are disabled in AdSense: placements inside gameplay controls are manual.
// Keep the other Auto ad formats (anchor, side rail and vignette) controlled by AdSense.
// Reuse the existing home unit IDs when repositioning them so their revenue remains attributable.
export const AD_SLOTS = {
  footer: '7860086368',
  seasonRoundPause: '8711947697',
  seasonEnd: '3670394064',
  draft: '8891911093',
  multiplayerLobby: '2652971659',
  multiplayerRail: '8224596600',
  trophies: '4097915260',
  homeBand: '6619870899',
  homeSide: '7895954816',
} as const

export type AdSlotKey = keyof typeof AD_SLOTS
export type AdSlotId = (typeof AD_SLOTS)[AdSlotKey]
export type AdSenseLoadState = 'ready' | 'blocked'

export const AD_BLOCKED_HOSTS: ReadonlySet<string> = new Set(['38nil.fun'])

export function adsAllowedOnHost(
  hostname = typeof location === 'undefined' ? '' : location.hostname,
): boolean {
  return !AD_BLOCKED_HOSTS.has(hostname.replace(/^www\./, ''))
}

export type AdUnitSize = Readonly<{ width: number; height: number }>
export type ResponsiveAdUnitSize = Readonly<{
  desktop: AdUnitSize
  mobile: AdUnitSize
}>

export const AD_SIZES = {
  band: {
    desktop: { width: 728, height: 90 },
    mobile: { width: 320, height: 100 },
  },
  seasonPause: { width: 300, height: 250 },
  draft: { width: 300, height: 250 },
  multiplayerRail: { width: 300, height: 250 },
  homeSide: { width: 300, height: 250 },
  // The Home rail beside the solo grid (desktop only). It reuses the homeSide unit.
  homeHalfPage: { width: 300, height: 600 },
  // The Home leaderboard above the footer (desktop only). It reuses the footer unit.
  homeLeaderboard: { width: 728, height: 90 },
  // The two bands of the Home beside the side rail of the desktop shell (homeBand unit): 970px
  // wide where the column holds it (a window of 1240px or more), 728px below.
  homeBandWide: { width: 970, height: 90 },
  homeBandNarrow: { width: 728, height: 90 },
} as const satisfies Record<string, AdUnitSize | ResponsiveAdUnitSize>

/** The size of a slot, chosen once when it mounts: a resize never changes a unit that is on the page. */
export function adSizeAtMount(size: AdUnitSize | ResponsiveAdUnitSize | undefined): AdUnitSize | null {
  if (!size) return null
  if (!('desktop' in size)) return size
  try {
    return typeof window !== 'undefined' && window.matchMedia('(max-width: 640px)').matches
      ? size.mobile
      : size.desktop
  } catch {
    return size.desktop
  }
}

const ADSENSE_SCRIPT_URL = `https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=${AD_CLIENT}`
const SCRIPT_STATE_ATTRIBUTE = 'data-paper-insert-state'

let loadPromise: Promise<AdSenseLoadState> | null = null

function matchingScript(): HTMLScriptElement | undefined {
  return Array.from(document.scripts).find((script) => script.src === ADSENSE_SCRIPT_URL)
}

// Concurrent slots share one script request. An explicit network error stays blocked for this page,
// while a slow request remains pending so the mounted units can recover when it eventually loads.
export function loadAdSense(): Promise<AdSenseLoadState> {
  if (loadPromise) return loadPromise

  loadPromise = new Promise((resolve) => {
    if (typeof document === 'undefined') {
      resolve('blocked')
      return
    }

    let settled = false
    const finish = (state: AdSenseLoadState) => {
      if (settled) return
      settled = true
      resolve(state)
    }

    try {
      const existing = matchingScript()
      if (existing?.getAttribute(SCRIPT_STATE_ATTRIBUTE) === 'ready') {
        finish('ready')
        return
      }
      if (existing?.getAttribute(SCRIPT_STATE_ATTRIBUTE) === 'blocked') {
        finish('blocked')
        return
      }

      const script = existing ?? document.createElement('script')
      script.addEventListener('load', () => {
        script.setAttribute(SCRIPT_STATE_ATTRIBUTE, 'ready')
        loadPromise = Promise.resolve('ready')
        finish('ready')
      }, { once: true })
      script.addEventListener('error', () => {
        script.setAttribute(SCRIPT_STATE_ATTRIBUTE, 'blocked')
        loadPromise = Promise.resolve('blocked')
        finish('blocked')
      }, { once: true })

      if (!existing) {
        script.async = true
        script.crossOrigin = 'anonymous'
        script.src = ADSENSE_SCRIPT_URL
        document.head.appendChild(script)
      }
    } catch {
      finish('blocked')
    }
  })

  return loadPromise
}

export function adSlotKey(slot: AdSlotId): AdSlotKey {
  const entry = (Object.entries(AD_SLOTS) as [AdSlotKey, AdSlotId][])
    .find(([, id]) => id === slot)
  if (!entry) throw new Error(`Unknown configured slot: ${slot}`)
  return entry[0]
}

// Floating formats of Auto ads: the search-intent chip (#google-anno-sa), the anchors, the side
// rails and the vignette. AdSense appends them as direct children of <html> or <body>, above
// every panel of the site (z-index 1000 to 2147483647). The units that this app places itself
// are inside #root and are not floating formats.
function isFloatingAdNode(node: Node): node is HTMLElement {
  if (!(node instanceof HTMLElement)) return false
  if (node.tagName === 'INS') return node.classList.contains('adsbygoogle')
  return /^google[-_]/.test(node.id)
}

function floatingAdParents(): HTMLElement[] {
  return [document.documentElement, document.body].filter((parent): parent is HTMLElement => !!parent)
}

// AdSense sets the properties of these nodes inline with `!important`, `display` and `visibility`
// included, so no stylesheet rule can hide them. A hold writes one inline property instead: a
// clip-path that removes the node from the paint and from hit testing.
// It is not `display: none`, because AdSense writes that same value to close a vignette, and the
// release could not tell that write from the hold.
const HELD_CLIP_PATH = 'inset(50%)'

type ClipPathValue = { value: string; priority: string }

function readClipPath(node: HTMLElement): ClipPathValue {
  const value = node.style.getPropertyValue('clip-path')
  // Chrome reports no priority for the chip's `clip-path: initial !important`. The attribute text
  // has it.
  const important = node.style.getPropertyPriority('clip-path') === 'important'
    || /(?:^|;)\s*clip-path\s*:[^;]*!important/i.test(node.getAttribute('style') ?? '')
  return { value, priority: value && important ? 'important' : '' }
}

function writeClipPath(node: HTMLElement, next: ClipPathValue) {
  if (next.value) node.style.setProperty('clip-path', next.value, next.priority)
  else node.style.removeProperty('clip-path')
}

// `own` is the value AdSense had, to give back. `held` is the hold as the browser serializes it.
const heldAdNodes = new Map<HTMLElement, { own: ClipPathValue; held: string }>()
let floatingAdHolds = 0
let floatingAdObserver: MutationObserver | null = null

function holdFloatingAdNode(node: HTMLElement) {
  const entry = heldAdNodes.get(node)
  if (entry && node.style.getPropertyValue('clip-path') === entry.held) return
  // The first hold of this node, or AdSense rewrote its style: that value is the one to give back.
  const own = readClipPath(node)
  node.style.setProperty('clip-path', HELD_CLIP_PATH, 'important')
  heldAdNodes.set(node, { own, held: node.style.getPropertyValue('clip-path') })
  floatingAdObserver?.observe(node, { attributes: true, attributeFilter: ['style'] })
}

function holdFloatingAdNodes() {
  for (const parent of floatingAdParents()) {
    for (const node of Array.from(parent.children)) {
      if (isFloatingAdNode(node)) holdFloatingAdNode(node)
    }
  }
}

function releaseFloatingAdNodes() {
  floatingAdObserver?.disconnect()
  floatingAdObserver = null
  for (const [node, entry] of heldAdNodes) {
    if (node.style.getPropertyValue('clip-path') === entry.held) writeClipPath(node, entry.own)
  }
  heldAdNodes.clear()
}

/**
 * Keeps the floating AdSense formats off the screen until the returned function runs. A payment
 * screen calls it through `holdPaymentScreen`: no ad may cover a QR code, a bank code or a payment
 * form. Holds nest, and the formats come back as AdSense left them when the last hold ends. The
 * units inside the pages are not affected.
 *
 * Keep this code in this module, which is part of the entry chunk. A chunk of its own would get
 * a name that adblock lists match, and the payment screen that imports it would fail to load.
 */
export function holdFloatingAds(): () => void {
  if (typeof document === 'undefined') return () => {}
  let released = false
  floatingAdHolds += 1
  if (floatingAdHolds === 1) {
    if (typeof MutationObserver !== 'undefined') {
      // A node that AdSense adds, or a style that it rewrites, during the hold.
      floatingAdObserver = new MutationObserver(holdFloatingAdNodes)
      for (const parent of floatingAdParents()) floatingAdObserver.observe(parent, { childList: true })
    }
    holdFloatingAdNodes()
  }
  return () => {
    if (released) return
    released = true
    floatingAdHolds -= 1
    if (floatingAdHolds === 0) releaseFloatingAdNodes()
  }
}

// The payment screens that are open now. `holdFloatingAds` cannot answer that: the site with the tab
// bar holds the floating formats on every page.
let paymentScreens = 0
const paymentScreenListeners = new Set<() => void>()

function countPaymentScreen(change: 1 | -1) {
  paymentScreens += change
  for (const listener of paymentScreenListeners) listener()
}

/**
 * The hold of a payment screen: it keeps the floating formats away (`holdFloatingAds`) and tells
 * the page that a payment is open, until the returned function runs. Holds nest.
 */
export function holdPaymentScreen(): () => void {
  const releaseFloating = holdFloatingAds()
  let released = false
  countPaymentScreen(1)
  return () => {
    if (released) return
    released = true
    releaseFloating()
    countPaymentScreen(-1)
  }
}

export function paymentScreenOpen(): boolean {
  return paymentScreens > 0
}

export function subscribePaymentScreen(listener: () => void): () => void {
  paymentScreenListeners.add(listener)
  return () => { paymentScreenListeners.delete(listener) }
}

// AdSense's own switch for a link: a vignette never opens when a link that carries it is followed.
const NO_VIGNETTE_ATTRIBUTE = 'data-google-vignette'
const VIGNETTE_LINK_EVENTS = ['pointerdown', 'keydown'] as const

/**
 * No vignette opens between two pages of the site until the returned function runs: every link
 * gets AdSense's switch (`data-google-vignette="false"`) when the visitor presses it, which is
 * before the click that AdSense listens to. For the site with the tab bar, next to
 * `holdFloatingAds`: a held vignette is not on the screen, but it would still keep the visitor
 * from the page the link goes to.
 */
export function holdLinkVignettes(): () => void {
  if (typeof window === 'undefined') return () => {}
  const marked = new Set<Element>()
  const mark = (event: Event) => {
    const target = event.target
    const link = target instanceof Element ? target.closest('a[href]') : null
    if (!link || link.hasAttribute(NO_VIGNETTE_ATTRIBUTE)) return
    link.setAttribute(NO_VIGNETTE_ATTRIBUTE, 'false')
    marked.add(link)
  }
  for (const name of VIGNETTE_LINK_EVENTS) window.addEventListener(name, mark, true)
  return () => {
    for (const name of VIGNETTE_LINK_EVENTS) window.removeEventListener(name, mark, true)
    for (const link of marked) link.removeAttribute(NO_VIGNETTE_ATTRIBUTE)
    marked.clear()
  }
}
