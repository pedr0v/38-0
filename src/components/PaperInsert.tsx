import { LifetimePromoNotice } from './LifetimePromoNotice'
import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { L } from '../i18n'
import { openBenefits, openMembership } from '../adblock'
import { trackEvent } from '../analytics'
import { useAuth } from '../authContext'
import { membershipTiersPriceLine, priceLabel } from '../billing'
import {
  AD_CLIENT,
  AD_SLOTS,
  adSizeAtMount,
  adSlotKey,
  adsAllowedOnHost,
  loadAdSense,
  type AdSlotId,
  type AdSlotKey,
  type AdUnitSize,
  type ResponsiveAdUnitSize,
} from '../ads'
import { isNativeExperience } from '../native'
import { nativeBillingConfigured, nativePatronBillingConfigured } from '../nativeBilling'
import { memberCallPromise, useMemberCallPrice, type MemberCallPromise } from '../memberCallPrice'
import { useMemberCallSlot } from '../memberCallSlot'
import { useInsertSource } from '../paperInsertSource'
import { DrawnInsert } from './DrawnInsert'
import './PaperInsert.css'

// Named "PaperInsert" (a newspaper insert) on purpose: adblock filter lists match asset
// URLs containing "AdSlot"/"ad"/"ads", and this file's name becomes the emitted chunk
// name. Keep the filename free of ad/ads/sponsor/banner/promo.
interface PaperInsertSharedProps {
  label?: string
  format?: string // AdSense shape hint and ad_slot_visible surface.
  className?: string
  size?: AdUnitSize | ResponsiveAdUnitSize
  // A slot without `size` that has room for the 250px format of a wide screen (`DrawnInsert`).
  tall?: boolean
  // A slot with this handler shows its label and a "remove ads" link in one row above the unit.
  // The link replaces the quiet membership line below the unit. The screen routes the click to
  // the member offer, so the membership fallback of an empty unit calls it too, with the price it
  // printed: the offer then opens on the plan of that price.
  onRemoveAds?: (promised?: MemberCallPromise) => void
}

type PaperInsertProps = PaperInsertSharedProps & {
  slot: AdSlotId
  slotKey?: AdSlotKey
}

type InsertOutcome = 'filled' | 'unfilled' | 'blocked'

type AdSenseWindow = Window & {
  adsbygoogle?: { push: (request: Record<string, never>) => unknown }
}

export function PaperInsert(props: PaperInsertProps) {
  const { ready, paid, paidResolved = true, membershipReady, userId } = useAuth()
  // A website domain without AdSense approval (38nil.fun) shows no ad slot at all, not even the
  // house "become a member" fallback.
  // A native shell without store billing must not fall back to the website's house offer.
  if (isNativeExperience() ? !nativeBillingConfigured() : !adsAllowedOnHost()) return null
  if (!ready || membershipReady === false || paid || (userId && !paidResolved)) return null
  return <OpenPaperInsert key={userId ?? 'guest'} {...props} />
}

function OpenPaperInsert(props: PaperInsertProps) {
  const box = useRef<HTMLDivElement | null>(null)
  const { source, reserved } = useInsertSource(box)
  if (source === 'adsense') return <AdSenseInsert {...props} reserved={reserved} />
  return (
    <DrawnInsert
      box={box}
      waiting={source === 'waiting'}
      slotKey={props.slotKey ?? adSlotKey(props.slot)}
      className={props.className}
      size={props.size}
      tall={props.tall}
      onRemoveAds={props.onRemoveAds}
    />
  )
}

// `reserved`: the height the insert held while the flag was on its way, kept until the unit has an
// outcome.
function AdSenseInsert(props: PaperInsertProps & { reserved?: number }) {
  const {
    format = 'auto',
    className = '',
    size,
    onRemoveAds,
  } = props
  // A slot with a "remove ads" link has the Direção 1A label.
  const label = props.label ?? (onRemoveAds
    ? L('publicidade', 'advertisement', 'publicidad')
    : L('anúncio', 'classifieds', 'anuncio'))
  const nativeExperience = isNativeExperience()
  const slot = props.slot
  // AdSense must see stable dimensions for the lifetime of a requested unit. Responsive bands
  // therefore choose their desktop/mobile footprint once, when this component mounts.
  const [unitSize] = useState<AdUnitSize | null>(() => adSizeAtMount(size))
  const [outcome, setOutcome] = useState<InsertOutcome | null>(null)
  const outcomeRef = useRef<InsertOutcome | null>(null)
  const pushedElement = useRef<HTMLElement | null>(null)
  const insertNode = useRef<HTMLElement | null>(null)
  const slotNode = useRef<HTMLElement | null>(null)
  const fallback = nativeExperience
    || outcome === 'unfilled'
    || outcome === 'blocked'
  // The house ad is a member call, and a screen shows one member call: it stays out while the
  // screen has its member line or the header button, and only the first empty slot of a screen
  // shows it (Pedro, 17/11). The store apps keep one card per slot, as before.
  const houseAd = useMemberCallSlot('house', fallback && !nativeExperience)
  const memberPrice = useMemberCallPrice()
  const placementKey = props.slotKey ?? adSlotKey(props.slot)
  if (props.slotKey && AD_SLOTS[props.slotKey] !== props.slot) {
    throw new Error(`Slot ${props.slotKey} is not configured as ${props.slot}`)
  }
  const slotStyle: CSSProperties | undefined = unitSize
    ? { width: `${unitSize.width}px`, maxWidth: '100%' }
    : undefined
  const insertStyle: CSSProperties | undefined = unitSize
    ? { width: '100%', height: `${unitSize.height}px` }
    : undefined

  useEffect(() => {
    if (nativeExperience) return
    const insert = insertNode.current
    if (!insert) return

    let cancelled = false
    const settle = (next: InsertOutcome) => {
      if (cancelled || outcomeRef.current) return
      outcomeRef.current = next
      setOutcome(next)
      trackEvent('ad_slot_outcome', { slot_key: placementKey, outcome: next })
    }
    const readStatus = () => {
      const status = insert.getAttribute('data-ad-status')
      if (status === 'filled' || status === 'unfilled') settle(status)
    }
    const observer = typeof MutationObserver === 'undefined'
      ? null
      : new MutationObserver(readStatus)
    observer?.observe(insert, { attributes: true, attributeFilter: ['data-ad-status'] })
    readStatus()

    void loadAdSense().then((state) => {
      if (cancelled || outcomeRef.current) return
      if (state === 'blocked') {
        settle('blocked')
        return
      }
      if (pushedElement.current !== insert) {
        pushedElement.current = insert
        try {
          const queue = (window as AdSenseWindow).adsbygoogle
          if (!queue || typeof queue.push !== 'function') {
            settle('blocked')
            return
          }
          queue.push({})
        } catch {
          settle('blocked')
          return
        }
      }
      readStatus()
      // Slow auctions and consent resolution can outlive a local timer. Only Google's
      // explicit status decides no-fill; removing the node would discard a later creative.
    })

    return () => {
      cancelled = true
      observer?.disconnect()
    }
  }, [nativeExperience, placementKey, slot])

  // Fire ad_slot_visible ONCE, when the slot actually scrolls into view (not on mount, so off-screen
  // slots that are never seen aren't counted). Falls back to a one-shot fire where IntersectionObserver
  // is unavailable, and never throws.
  const seen = useRef(false)
  useEffect(() => {
    const el = slotNode.current
    if (!el || seen.current) return
    const fire = () => { if (seen.current) return; seen.current = true; trackEvent('ad_slot_visible', { surface: format }) }
    if (typeof IntersectionObserver === 'undefined') { fire(); return }
    const obs = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) { fire(); obs.disconnect() }
    }, { threshold: 0.5 })
    obs.observe(el)
    return () => obs.disconnect()
  }, [fallback, format])

  if (!fallback) {
    return (
      <div ref={(el) => { slotNode.current = el }} className={`ad-slot ${className}`} style={{ ...slotStyle, minHeight: props.reserved }}>
        {onRemoveAds ? (
          // The link stays in its own row, with a gap above the creative, so a tap never lands
          // on the unit by accident.
          <div className="ad-slot-head">
            <span className="ad-tag">{label}</span>
            <button type="button" className="ad-remove-link" onClick={() => onRemoveAds()}>
              {L('Remover anúncios →', 'Remove ads →', 'Quitar anuncios →')}
            </button>
          </div>
        ) : (
          <span className="ad-tag">{label}</span>
        )}
        <ins
          ref={(el) => { insertNode.current = el }}
          className="adsbygoogle"
          data-ad-client={AD_CLIENT}
          data-ad-slot={slot}
          data-ad-format={format}
          data-full-width-responsive={unitSize ? 'false' : 'true'}
          style={insertStyle}
        />
        {/* Keep the site's clickable control clearly below and outside the creative. The gap is
            required to prevent accidental ad clicks in either direction. */}
        {!onRemoveAds && (
          <button type="button" className="ad-membership-line" onClick={() => openBenefits('filled_ad')}>
            {L(
              'Não quer ver anúncios? Vire membro',
              "Don't want to see ads? Become a member",
              '¿No quieres ver anuncios? Hazte miembro',
            )}
          </button>
        )}
      </div>
    )
  }

  if (!nativeExperience && !houseAd) return null

  // The website names the one price of the membership; the store apps print no price (the store
  // sets it per account, and a "store price" placeholder read as a price). The 7-day trial is no
  // price: "Membro: 7 dias grátis".
  // Only the App Store sells Patrono (`nativePatronBillingConfigured`, the same gate the plans page
  // and every Patrono call use inside the apps), so a store app without it names Membro alone.
  const storeWithoutPatron = nativeBillingConfigured() && !nativePatronBillingConfigured()
  const priceLine = memberPrice?.source === 'trial'
    ? L(`Membro: ${memberPrice.label}`, `Member: ${memberPrice.label}`, `Miembro: ${memberPrice.label}`)
    : memberPrice
      ? L(`Membro ${memberPrice.label}`, `Member ${memberPrice.label}`, `Miembro ${memberPrice.label}`)
      : storeWithoutPatron
        ? [L('Membro', 'Member', 'Miembro'), priceLabel()].filter(Boolean).join(' ')
        : membershipTiersPriceLine()

  return (
    <button
      ref={(el) => { slotNode.current = el }}
      className={`ad-slot ad-support ${className}`}
      style={slotStyle}
      onClick={() => (onRemoveAds ? onRemoveAds(memberCallPromise(memberPrice)) : openMembership())}
    >
      <span className="ad-tag">{L('membro', 'member', 'miembro')}</span>
      <span className="support-slot-title">👑 {L('Vire membro do 38-0', 'Become a 38-0 member', 'Hazte miembro de 38-0')}</span>
      <LifetimePromoNotice />
      <span className="support-slot-sub">
        {L(`${priceLine} · zero anúncios, +1 sorteio e nick livre no Multiplayer.`,
           `${priceLine} · zero ads, +1 re-roll and free nickname changes in Multiplayer.`,
           `${priceLine} · cero anuncios, +1 sorteo y nick libre en Multijugador.`)}
      </span>
    </button>
  )
}
