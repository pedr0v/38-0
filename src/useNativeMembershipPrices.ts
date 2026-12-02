import { useCallback, useEffect, useState } from 'react'
import { nativePriceLabel, type NativeBillingCycle, type NativeBillingTier } from './nativeBilling'

// Both native purchase surfaces must show StoreKit/Play's localized price before ordering.
export function useNativeMembershipPrices(enabled: boolean, tier: NativeBillingTier = 'member') {
  const [prices, setPrices] = useState<Partial<Record<NativeBillingCycle, string>>>({})
  const [loading, setLoading] = useState(enabled)
  const [attempt, setAttempt] = useState(0)
  const retry = useCallback(() => setAttempt(value => value + 1), [])
  useEffect(() => {
    if (!enabled) return
    let cancelled = false
    let timer: ReturnType<typeof setTimeout>
    setLoading(true)
    setPrices({})
    const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('store-price-timeout')), 12000) })
    void Promise.race([Promise.allSettled([nativePriceLabel('monthly', tier), nativePriceLabel('annual', tier)]), timeout])
      .then(results => {
        if (cancelled) return
        const [monthly, annual] = results.map(result => result.status === 'fulfilled' ? result.value?.trim() || undefined : undefined)
        setPrices({ monthly, annual })
      })
      .catch(() => { /* Render an actionable unavailable state; never invent a price. */ })
      .finally(() => { clearTimeout(timer); if (!cancelled) setLoading(false) })
    return () => { cancelled = true; clearTimeout(timer) }
  }, [enabled, attempt, tier])
  return { prices, loading, retry }
}
