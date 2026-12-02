import { nativeStoreProvider } from './native'

let country: string | null | undefined
let pending: Promise<void> | null = null

export function billingCountry(): string | null | undefined {
  return country
}

/** Resolve once per page load. Native stores choose their own currency. */
export async function initializeBillingRegion(): Promise<void> {
  if (nativeStoreProvider() || country) return
  if (pending) return pending
  pending = (async () => {
    country = null
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 2500)
    try {
      const response = await fetch('/api/billing-region', {
        cache: 'no-store', signal: controller.signal,
      })
      if (!response.ok) return
      const data = await response.json() as { country?: unknown }
      if (typeof data.country === 'string' && /^[A-Z]{2}$/.test(data.country)
        && !['XX', 'T1'].includes(data.country)) country = data.country
    } catch {
      // Keep the game available. Checkout can retry the country lookup.
    } finally {
      clearTimeout(timeout)
    }
  })().finally(() => { pending = null })
  return pending
}

/** An omitted value keeps old clients compatible during the staged rollout. */
export function billingRegionPayload(): { billingCountry?: string } {
  return country ? { billingCountry: country } : {}
}
