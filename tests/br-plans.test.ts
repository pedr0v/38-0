import { describe, expect, it } from 'vitest'

import {
  BR_CHECKOUT_PLANS,
  brAccessPeriodMs,
  brOfferCardPlanFromRequest,
  brPlanFromAmount,
  brPlanFromKey,
  brPlanFromRequest,
  brVisiblePeriodMs,
  DAY_MS,
} from '../supabase/functions/_shared/brPlans'

describe('Brazilian checkout plans', () => {
  it('keeps old checkout calls on the monthly card plan', () => {
    expect(brPlanFromRequest(undefined)?.key).toBe('card')
    expect(brPlanFromKey(undefined)).toBeNull()
  })

  it('reads a plan only from a key of the catalog itself, never from one every object answers to', () => {
    // `BR_CHECKOUT_PLANS.constructor` is `Object`, `.toString` a function, `.__proto__` the prototype.
    const inherited = [...Object.getOwnPropertyNames(Object.prototype), '__proto__', 'prototype']
    expect(inherited).toEqual(expect.arrayContaining(['constructor', 'toString', 'valueOf', 'hasOwnProperty', '__proto__']))
    for (const key of inherited) {
      expect([key, brPlanFromKey(key)]).toEqual([key, null])
      expect([key, brPlanFromRequest(key)]).toEqual([key, null])
      expect([key, brOfferCardPlanFromRequest(key)]).toEqual([key, null])
    }
    // Every key of the catalog still answers its own plan, and nothing near a key does.
    const keys = Object.keys(BR_CHECKOUT_PLANS)
    expect(keys.length).toBeGreaterThan(0)
    for (const key of keys) {
      expect(brPlanFromKey(key)).toBe(BR_CHECKOUT_PLANS[key as keyof typeof BR_CHECKOUT_PLANS])
      expect(brPlanFromKey(key)?.key).toBe(key)
      expect(brPlanFromKey(` ${key}`)).toBeNull()
      expect(brPlanFromKey(key.toUpperCase())).toBeNull()
    }
  })

  it('defines monthly and annual Asaas cycles', () => {
    expect(brPlanFromRequest('card')?.asaasCycle).toBe('MONTHLY')
    expect(brPlanFromRequest('card-annual')?.asaasCycle).toBe('YEARLY')
  })

  it('prices monthly PIX above the monthly card while keeping the same access period', () => {
    const card = brPlanFromRequest('card')!
    const pix = brPlanFromRequest('pix')!
    expect(card.amount).toBe(10)
    expect(pix.amount).toBe(12)
    expect(brVisiblePeriodMs(pix)).toBe(brVisiblePeriodMs(card))
    expect(brAccessPeriodMs(pix)).toBe(brAccessPeriodMs(card))
  })

  it('maps annual prices to a one-year visible period with hidden grace', () => {
    const annual = brPlanFromRequest('pix-annual')!
    expect(annual.amount).toBe(90)
    expect(brVisiblePeriodMs(annual)).toBe(365 * DAY_MS)
    expect(brAccessPeriodMs(annual)).toBe(370 * DAY_MS)
  })

  it('can infer the plan from provider amount when metadata is missing', () => {
    expect(brPlanFromAmount(90, 'pix')?.key).toBe('pix-annual')
    expect(brPlanFromAmount(90, 'card')?.key).toBe('card-annual')
    expect(brPlanFromAmount(12, 'pix')?.key).toBe('pix')
    // Legacy PIX checkouts already in flight must still grant the correct one-off entitlement.
    expect(brPlanFromAmount(10, 'pix')?.key).toBe('pix')
  })
})
