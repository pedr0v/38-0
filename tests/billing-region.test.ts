import { describe, expect, it } from 'vitest'
import { billingRegionResponse, onRequestGet } from '../functions/api/billing-region'
import { brazilCheckoutMarket, expectedStripePatronPrice, expectedStripePriceForOrigin, isExpectedStripePrice } from '../supabase/functions/_shared/billing'

describe('geographic checkout prices', () => {
  for (const host of ['38zero.com.br', '38nil.fun', '8nil.fun']) {
    it.each(['BR', 'US', 'PT', 'JP'])(`${host} uses %s instead of its hostname`, (country) => {
      const origin = `https://${host}`
      const brazil = country === 'BR'
      expect(brazilCheckoutMarket(origin, country)).toBe(brazil)
      const member = expectedStripePriceForOrigin(origin, country)
      expect(member.currency).toBe(brazil ? 'brl' : 'usd')
      expect(member.unitAmount).toBe(brazil ? 1000 : 500)
      const patron = expectedStripePatronPrice(origin, { brl: 'patron_brl', usd: 'patron_usd' }, country)
      expect(patron).toEqual({ id: brazil ? 'patron_brl' : 'patron_usd', currency: member.currency, unitAmount: brazil ? 3000 : 1500 })
      expect(isExpectedStripePrice({ id: member.id, active: true, currency: member.currency, unit_amount: member.unitAmount, recurring: { interval: 'month' } }, member)).toBe(true)
      expect(isExpectedStripePrice({ id: member.id, active: true, currency: brazil ? 'usd' : 'brl', unit_amount: member.unitAmount, recurring: { interval: 'month' } }, member)).toBe(false)
    })
  }
  it.each([null, '', 'XX', 'T1', 'usa', 123, {}])('rejects an invalid explicit country: %j', (country) => {
    expect(() => brazilCheckoutMarket('https://38zero.com.br', country)).toThrow('invalid-billing-country')
  })
})

describe('Cloudflare country endpoint', () => {
  it.each(['BR', 'US', 'PT'])('returns %s without shared caching', async (country) => {
    const response = billingRegionResponse(country)
    expect(await response.json()).toEqual({ country })
    expect(response.headers.get('cache-control')).toContain('no-store')
    expect(response.headers.get('cache-control')).toContain('private')
  })
  it.each([undefined, null, 'XX', 'T1', 'bogus'])('does not guess an unknown country: %j', async (country) => {
    expect(await billingRegionResponse(country).json()).toEqual({ country: null })
  })
  it('uses Cloudflare metadata instead of a visitor-supplied header', async () => {
    const request = new Request('https://38zero.com.br/api/billing-region', { headers: { 'CF-IPCountry': 'BR' } })
    Object.defineProperty(request, 'cf', { value: { country: 'US' } })
    const response = await onRequestGet({ request } as Parameters<typeof onRequestGet>[0])
    expect(await response.json()).toEqual({ country: 'US' })
  })
})
