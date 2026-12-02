import { AD_SIZES, AD_SLOTS, type AdSlotKey, type AdUnitSize } from '../../ads'
import { PaperInsert } from '../PaperInsert'

export type HomeAdPlacement =
  | 'band' | 'billboard' | 'rail' | 'leaderboard' | 'rectangle' | 'rectangleLower' | 'railBand' | 'railBandWide'

/** `rail`, `rail-wide`: beside the side rail of the desktop shell, below and from a 1240px window. */
export type HomeAdLayout = 'mobile' | 'tablet' | 'desktop' | 'rail' | 'rail-wide'

interface HomeAdSpec {
  slotKey: AdSlotKey
  format: string
  className: string
  size?: AdUnitSize
}

// Only the band and the rail had Home units before the redesign. The other placements reuse the
// closest existing unit until the owner creates a dedicated one: the billboard reuses homeBand,
// the leaderboard and the lower phone rectangle reuse the site footer unit.
const PLACEMENTS: Record<HomeAdPlacement, HomeAdSpec> = {
  band: { slotKey: 'homeBand', format: 'horizontal', className: 'ad-home-band' },
  billboard: { slotKey: 'homeBand', format: 'horizontal', className: 'ad-home-billboard' },
  rail: { slotKey: 'homeSide', format: 'vertical', className: 'ad-home-rail', size: AD_SIZES.homeHalfPage },
  leaderboard: { slotKey: 'footer', format: 'horizontal', className: 'ad-home-leaderboard', size: AD_SIZES.homeLeaderboard },
  rectangle: { slotKey: 'homeSide', format: 'rectangle', className: 'ad-home-side', size: AD_SIZES.homeSide },
  rectangleLower: { slotKey: 'footer', format: 'rectangle', className: 'ad-home-rectangle', size: AD_SIZES.homeSide },
  railBand: { slotKey: 'homeBand', format: 'horizontal', className: 'ad-home-band', size: AD_SIZES.homeBandNarrow },
  railBandWide: { slotKey: 'homeBand', format: 'horizontal', className: 'ad-home-band', size: AD_SIZES.homeBandWide },
}

/**
 * Which Home placements the page shows for the screen size it had when it mounted.
 * - `band`: the band under the first block; `lead`: the unit under the solo grid of the site page;
 *   `rail`: the half page at its right; `lower`: the unit at the end of the page.
 * - Beside the side rail of the desktop shell (desktop rework, D3) the page has three units: the
 *   band in the first screen, the half page beside "Nova campanha" and the same band at the end.
 *   The band is 970 x 90 where the column holds it, 728 x 90 below. The leaderboard leaves.
 */
export function homeAdPlacements(layout: HomeAdLayout): {
  band: HomeAdPlacement
  lead: HomeAdPlacement | null
  rail: boolean
  lower: HomeAdPlacement | null
} {
  if (layout === 'mobile') return { band: 'band', lead: 'rectangle', rail: false, lower: 'rectangleLower' }
  if (layout === 'rail') return { band: 'railBand', lead: null, rail: true, lower: 'railBand' }
  if (layout === 'rail-wide') return { band: 'railBandWide', lead: null, rail: true, lower: 'railBandWide' }
  return { band: 'band', lead: 'billboard', rail: layout === 'desktop', lower: 'leaderboard' }
}

/**
 * The screen size decides the placements once, at mount. A unit must keep the size it requested,
 * and a hidden unit must never be requested, so a resize does not add or move units.
 * `shellRail`: the page mounts beside the side rail of the desktop shell (useAppShellRail).
 */
export function homeAdLayoutAtMount(shellRail = false): HomeAdLayout {
  try {
    if (shellRail) return typeof window !== 'undefined' && window.matchMedia('(min-width: 1240px)').matches ? 'rail-wide' : 'rail'
    if (typeof window === 'undefined') return 'desktop'
    if (window.matchMedia('(max-width: 640px)').matches) return 'mobile'
    if (window.matchMedia('(max-width: 1099px)').matches) return 'tablet'
  } catch {
    // An old browser without matchMedia gets the desktop layout (the narrow band beside the rail).
    if (shellRail) return 'rail'
  }
  return 'desktop'
}

/** One Home ad slot: the "PUBLICIDADE" label and the "Remover anúncios →" link above the unit. */
export function HomeAd({ placement, onRemoveAds, className }: { placement: HomeAdPlacement; onRemoveAds: () => void; className?: string }) {
  const spec = PLACEMENTS[placement]
  return (
    <div className={`h1a-ad is-${placement}${placement === 'band' ? ' home-ad-band' : ''}${className ? ` ${className}` : ''}`}>
      <PaperInsert
        slot={AD_SLOTS[spec.slotKey]}
        slotKey={spec.slotKey}
        format={spec.format}
        className={spec.className}
        size={spec.size}
        onRemoveAds={onRemoveAds}
      />
    </div>
  )
}
