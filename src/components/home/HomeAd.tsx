import { AD_SIZES, AD_SLOTS, type AdSlotKey, type AdUnitSize } from '../../ads'
import { PaperInsert } from '../PaperInsert'
import { type HomeAdPlacement } from './homeAdLayout'

interface HomeAdSpec {
  slotKey: AdSlotKey
  format: string
  className: string
  size?: AdUnitSize
  tall?: boolean
}

// Only the band and the rail had Home units before the redesign. The other placements reuse the
// closest existing unit until the owner creates a dedicated one: the billboard reuses homeBand,
// the leaderboard and the lower phone rectangle reuse the site footer unit.
const PLACEMENTS: Record<HomeAdPlacement, HomeAdSpec> = {
  band: { slotKey: 'homeBand', format: 'horizontal', className: 'insert-home-band' },
  billboard: { slotKey: 'homeBand', format: 'horizontal', className: 'insert-home-billboard', tall: true },
  rail: { slotKey: 'homeSide', format: 'vertical', className: 'insert-home-rail', size: AD_SIZES.homeHalfPage },
  leaderboard: { slotKey: 'footer', format: 'horizontal', className: 'insert-home-leaderboard', size: AD_SIZES.homeLeaderboard },
  rectangle: { slotKey: 'homeSide', format: 'rectangle', className: 'insert-home-side', size: AD_SIZES.homeSide },
  rectangleLower: { slotKey: 'footer', format: 'rectangle', className: 'insert-home-rectangle', size: AD_SIZES.homeSide },
  railBand: { slotKey: 'homeBand', format: 'horizontal', className: 'insert-home-band', size: AD_SIZES.homeBandNarrow },
  railBandWide: { slotKey: 'homeBand', format: 'horizontal', className: 'insert-home-band', size: AD_SIZES.homeBandWide },
}

/** One Home ad slot: the "PUBLICIDADE" label and the "Remover anúncios →" link above the unit. */
export function HomeAd({ placement, onRemoveAds, className }: { placement: HomeAdPlacement; onRemoveAds: () => void; className?: string }) {
  const spec = PLACEMENTS[placement]
  return (
    <div className={`h1a-insert is-${placement}${className ? ` ${className}` : ''}`}>
      <PaperInsert
        slot={AD_SLOTS[spec.slotKey]}
        slotKey={spec.slotKey}
        format={spec.format}
        className={spec.className}
        size={spec.size}
        tall={spec.tall}
        onRemoveAds={onRemoveAds}
      />
    </div>
  )
}
