import { useEffect, useState } from 'react'
import { fetchMembershipPromoStatus, wooviPixAvailable } from './billing'
import { isNativeExperience } from './native'
import { openLifetimePromos, type MembershipPromoStatus } from './membershipTiers'

export const LIFETIME_CAMPAIGN = 'lifetime-reminder-2026-09-30'

export function usePromoClock() {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  return now
}

export function currentLifetimePromos(promos: readonly MembershipPromoStatus[], now: number) {
  return openLifetimePromos(promos).filter(promo =>
    (promo.key === 'lifetime-member' || promo.key === 'lifetime-patron') &&
    (!promo.startsAt || Date.parse(promo.startsAt) <= now) &&
    (!promo.endsAt || Date.parse(promo.endsAt) > now))
}

export function useLifetimePromos() {
  const [promos, setPromos] = useState<MembershipPromoStatus[]>([])
  const now = usePromoClock()
  useEffect(() => {
    if (isNativeExperience() || !wooviPixAvailable()) return
    let cancelled = false
    const refresh = () => {
      void fetchMembershipPromoStatus().then(rows => {
        if (!cancelled) setPromos(rows)
      }).catch(error => console.warn('[lifetime-promo] status failed', error))
    }
    refresh()
    const timer = setInterval(refresh, 60_000)
    return () => { cancelled = true; clearInterval(timer) }
  }, [])
  return currentLifetimePromos(promos, now)
}

const MINUTE_MS = 60_000

/** Time left until the promo closes, in the shortest readable unit. */
export function promoCountdownLabel(endsAt: string | null, now: number): string | null {
  if (!endsAt) return null
  const left = Date.parse(endsAt) - now
  if (!Number.isFinite(left) || left <= 0) return null
  const days = Math.floor(left / 86_400_000)
  const hours = Math.floor((left % 86_400_000) / 3_600_000)
  const minutes = Math.floor((left % 3_600_000) / MINUTE_MS)
  const seconds = Math.floor((left % MINUTE_MS) / 1000)
  return `${days > 0 ? `${days}d ` : ''}${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
}

