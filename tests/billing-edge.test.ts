import { readFileSync } from 'fs'
import { resolve } from 'path'
import { describe, expect, it, vi } from 'vitest'

import {
  applyBillingEvent,
  membershipAt,
  membershipOf,
  type BillingEvent,
} from '../supabase/functions/_shared/membership'
import {
  abacatepayGrantKey,
  expectedStripePriceForOrigin,
  isExpectedStripePrice,
  safeCheckoutOrigin,
} from '../supabase/functions/_shared/billing'
import { grantBillingEntitlement } from '../supabase/functions/_shared/billingGrant'

const rootDir = resolve(__dirname, '..')
const read = (path: string) => readFileSync(resolve(rootDir, path), 'utf8')

describe('checkout origin allowlist', () => {
  it('accepts production, preview, test and local origins', () => {
    expect(safeCheckoutOrigin('https://38zero.com.br/anything?x=1')).toBe('https://38zero.com.br')
    expect(safeCheckoutOrigin('https://38nil.fun')).toBe('https://38nil.fun')
    expect(safeCheckoutOrigin('https://8nil.fun')).toBe('https://8nil.fun')
    expect(safeCheckoutOrigin('https://003dbb04.38nil.pages.dev')).toBe('https://003dbb04.38nil.pages.dev')
    expect(safeCheckoutOrigin('https://38nil-test.pages.dev')).toBe('https://38nil-test.pages.dev')
    expect(safeCheckoutOrigin('http://localhost:5173')).toBe('http://localhost:5173')
  })

  it('rejects unowned or unsafe origins', () => {
    expect(safeCheckoutOrigin('https://evil.example')).toBeNull()
    expect(safeCheckoutOrigin('http://38zero.com.br')).toBeNull()
    expect(safeCheckoutOrigin('javascript:alert(1)')).toBeNull()
    expect(safeCheckoutOrigin('not a url')).toBeNull()
  })
})

describe('Stripe price validation', () => {
  it('expects the BRL price on the Brazilian domain', () => {
    const expected = expectedStripePriceForOrigin('https://38zero.com.br')
    expect(expected).toEqual({ id: 'price_1TkqYi7fuZAQBdw82HyBU9KU', currency: 'brl', unitAmount: 1000 })
    expect(isExpectedStripePrice({ id: expected.id, active: true, currency: 'BRL', unit_amount: 1000, recurring: { interval: 'month' } }, expected)).toBe(true)
  })

  it('expects the USD price outside the Brazilian domain', () => {
    const expected = expectedStripePriceForOrigin('https://38nil.fun')
    expect(expected).toEqual({ id: 'price_1TmjB87fuZAQBdw8BtAbiRTJ', currency: 'usd', unitAmount: 500 })
    expect(isExpectedStripePrice({ id: expected.id, active: true, currency: 'usd', unit_amount: 500, recurring: { interval: 'month' } }, expected)).toBe(true)
    expect(expectedStripePriceForOrigin('https://8nil.fun')).toEqual(expected)
  })

  it('rejects inactive, one-off, wrong-currency or wrong-amount prices', () => {
    const expected = expectedStripePriceForOrigin('https://38nil.fun')
    expect(isExpectedStripePrice({ id: expected.id, active: false, currency: 'usd', unit_amount: 500, recurring: { interval: 'month' } }, expected)).toBe(false)
    expect(isExpectedStripePrice({ id: expected.id, active: true, currency: 'usd', unit_amount: 500, recurring: null }, expected)).toBe(false)
    expect(isExpectedStripePrice({ id: expected.id, active: true, currency: 'brl', unit_amount: 500, recurring: { interval: 'month' } }, expected)).toBe(false)
    expect(isExpectedStripePrice({ id: expected.id, active: true, currency: 'usd', unit_amount: 200, recurring: { interval: 'month' } }, expected)).toBe(false)
    expect(isExpectedStripePrice({ id: 'price_unrelated', active: true, currency: 'usd', unit_amount: 500, recurring: { interval: 'month' } }, expected)).toBe(false)
    expect(isExpectedStripePrice({ id: expected.id, active: true, currency: 'usd', unit_amount: 500, recurring: { interval: 'year' } }, expected)).toBe(false)
  })
})

describe('transactional billing grants', () => {
  it('keys every Abacate renewal by payment/event rather than the original checkout', () => {
    expect(abacatepayGrantKey({
      event: 'subscription.renewed', checkoutId: 'bill_original', paymentId: 'pay_2',
      subscriptionId: 'sub_1', eventId: 'evt_2',
    })).toBe('payment:pay_2')
    expect(abacatepayGrantKey({
      event: 'subscription.renewed', checkoutId: 'bill_original', subscriptionId: 'sub_1', eventId: 'evt_3',
    })).toBe('event:evt_3')
    expect(abacatepayGrantKey({ event: 'billing.paid', checkoutId: 'bill_original', paymentId: 'pay_1' }))
      .toBe('checkout:bill_original')
    expect(abacatepayGrantKey({ event: 'subscription.renewed', subscriptionId: 'sub_1' })).toBeNull()
  })

  it('delegates the event claim and entitlement extension to one RPC', async () => {
    const rpc = vi.fn(async () => ({ data: true, error: null }))
    await expect(grantBillingEntitlement({ rpc }, {
      provider: 'asaas',
      grantKey: 'payment:pay_1',
      eventId: 'evt_1',
      eventType: 'PAYMENT_CONFIRMED',
      userId: '00000000-0000-4000-8000-000000000001',
      accessMs: 33 * 24 * 60 * 60 * 1000,
      renewsAt: '2026-08-01T00:00:00.000Z',
      profilePatch: { asaas_customer_id: 'cus_1', missing: undefined },
    })).resolves.toBe(true)
    expect(rpc).toHaveBeenCalledOnce()
    expect(rpc).toHaveBeenCalledWith('grant_billing_entitlement', expect.objectContaining({
      p_provider: 'asaas',
      p_grant_key: 'payment:pay_1',
      p_access_seconds: 33 * 24 * 60 * 60,
      p_profile_patch: { asaas_customer_id: 'cus_1' },
    }))
  })

  it('treats a duplicate grant as a successful no-op and propagates retryable failures', async () => {
    const duplicate = { rpc: vi.fn(async () => ({ data: false, error: null })) }
    await expect(grantBillingEntitlement(duplicate, {
      provider: 'abacatepay', grantKey: 'checkout:1', eventType: 'RECONCILE',
      userId: 'u', accessMs: 1000,
    })).resolves.toBe(false)

    const failed = { rpc: vi.fn(async () => ({ data: null, error: { message: 'transient' } })) }
    await expect(grantBillingEntitlement(failed, {
      provider: 'asaas', grantKey: 'payment:1', eventType: 'PAYMENT_RECEIVED',
      userId: 'u', accessMs: 1000,
    })).rejects.toThrow('transient')
  })
})

describe('canonical membership', () => {
  const now = Date.parse('2026-07-09T12:00:00.000Z')

  it.each([
    [{ paid: true, paid_until: null, stripe_customer_id: 'cus_1' }, true, null, 'stripe'],
    [{ paid: true, paid_until: '2026-07-10T12:00:00.000Z', asaas_customer_id: 'cus_2' }, true, '2026-07-10T12:00:00.000Z', 'asaas'],
    [{ paid: true, paid_until: '2026-07-09T12:00:00.000Z', abacatepay_customer_id: 'cus_3' }, false, '2026-07-09T12:00:00.000Z', 'abacatepay'],
    [{ paid: false, paid_until: '2026-07-10T12:00:00.000Z', native_store_platform: 'apple' }, false, '2026-07-10T12:00:00.000Z', 'apple'],
    [{ paid: true, paid_until: 'invalid', native_store_platform: 'google' }, false, null, 'google'],
  ] as const)('resolves %# from one rule', (profile, active, until, provider) => {
    expect(membershipOf(profile, now)).toEqual({
      active,
      until,
      provider,
      patron: false,
      patronUntil: null,
      tier: active ? 'member' : 'free',
      lifetimeMember: false,
      lifetimePatron: false,
    })
  })

  it('reports the patron clock and the lifetime flags', () => {
    const patron = membershipOf({
      paid: true,
      paid_until: '2026-08-09T12:00:00.000Z',
      patron_until: '2026-08-09T12:00:00.000Z',
      woovi_customer_id: 'cus_1',
    }, now)
    expect(patron).toMatchObject({ active: true, patron: true, tier: 'patron', lifetimePatron: false })

    const lifetime = membershipOf({
      paid: true,
      paid_until: '2999-12-31T00:00:00.000Z',
      patron_until: '2999-12-31T00:00:00.000Z',
    }, now)
    expect(lifetime).toMatchObject({ tier: 'patron', lifetimeMember: true, lifetimePatron: true })

    // An expired member clock never leaves an active patron behind.
    const expired = membershipOf({
      paid: true,
      paid_until: '2026-07-01T12:00:00.000Z',
      patron_until: '2999-12-31T00:00:00.000Z',
    }, now)
    expect(expired).toMatchObject({ active: false, patron: false, tier: 'free', lifetimePatron: false })
  })

  it('keeps the historical leaderboard rule in membershipAt', () => {
    expect(membershipAt({ paid: false, renews_at: '2026-07-10T00:00:00.000Z' }, '2026-07-09T00:00:00.000Z')).toBe(true)
    expect(membershipAt({ paid: false, paid_until: '2026-07-08T00:00:00.000Z' }, '2026-07-09T00:00:00.000Z')).toBe(false)
  })
})

describe('normalized billing events', () => {
  function fakeDb(
    profile: Record<string, unknown> = {},
    rpcData: unknown = true,
    updateError: { code?: string; message?: string } | null = null,
  ) {
    const attemptUpsert = vi.fn(async () => ({ error: null }))
    const profileUpsert = vi.fn<(row: Record<string, unknown>, options?: object) => Promise<{ error: null }>>(async () => ({ error: null }))
    const updateEq = vi.fn(async () => ({ error: updateError }))
    const profileUpdate = vi.fn(() => ({ eq: updateEq }))
    const maybeSingle = vi.fn(async () => ({ data: profile, error: null }))
    const selectEq = vi.fn(() => ({ maybeSingle }))
    const profileSelect = vi.fn(() => ({ eq: selectEq }))
    const rpc = vi.fn(async () => ({ data: rpcData, error: null }))
    const from = vi.fn((table: string) => table === 'billing_attempts'
      ? { upsert: attemptUpsert }
      : { select: profileSelect, upsert: profileUpsert, update: profileUpdate })
    return {
      db: { from, rpc } as never,
      attemptUpsert,
      profileUpsert,
      profileUpdate,
      updateEq,
      rpc,
    }
  }

  function event(overrides: Partial<BillingEvent>): BillingEvent {
    const provider = overrides.provider ?? 'asaas'
    return {
      provider,
      grantKey: 'payment:pay_1',
      eventId: 'evt_1',
      eventType: 'PAID',
      userId: '00000000-0000-4000-8000-000000000001',
      paid: true,
      plan: { accessMs: 33 * 24 * 60 * 60 * 1000, renewsAt: '2026-08-11T00:00:00.000Z' },
      audit: { attempt_key: 'payment:pay_1', status: 'approved' },
      ...overrides,
    }
  }

  it('applies an Asaas grant and records its audit row', async () => {
    const db = fakeDb()
    await expect(applyBillingEvent(db.db, event({ provider: 'asaas' }))).resolves.toBe('applied')
    expect(db.attemptUpsert).toHaveBeenCalledWith(expect.objectContaining({ provider: 'asaas', status: 'approved' }), expect.anything())
    expect(db.rpc).toHaveBeenCalledWith('grant_billing_entitlement', expect.objectContaining({ p_provider: 'asaas' }))
  })

  it('treats an AbacatePay RPC claim collision as a duplicate', async () => {
    const db = fakeDb({}, false)
    await expect(applyBillingEvent(db.db, event({ provider: 'abacatepay' }))).resolves.toBe('duplicate')
  })

  it('routes Stripe revocation through the unified RPC', async () => {
    const db = fakeDb()
    await expect(applyBillingEvent(db.db, event({
      provider: 'stripe',
      paid: false,
      plan: undefined,
      expiresAt: null,
      providerPatch: { stripe_event_created_at: 1_788_000_000, stripe_customer_id: 'cus_1' },
      audit: { attempt_key: 'subscription:sub_1', status: 'canceled' },
    }))).resolves.toBe('applied')
    expect(db.rpc).toHaveBeenCalledWith('grant_billing_entitlement', expect.objectContaining({
      p_provider: 'stripe',
      p_access_seconds: 0,
      p_profile_patch: expect.objectContaining({ _membership_paid: false, _stripe_event_created_at: 1_788_000_000 }),
    }))
  })

  it('preserves active web access from an expired Apple event', async () => {
    const db = fakeDb({
      paid: true,
      paid_until: '2999-01-01T00:00:00.000Z',
      stripe_customer_id: 'cus_1',
    })
    await expect(applyBillingEvent(db.db, event({
      provider: 'apple',
      paid: false,
      plan: undefined,
      expiresAt: '2026-01-01T00:00:00.000Z',
      providerPatch: { native_subscription_status: 'EXPIRED', apple_original_transaction_id: 'tx_1' },
      audit: { attempt_key: 'apple:tx_1', status: 'canceled' },
    }))).resolves.toBe('preserved')
    expect(db.profileUpsert).toHaveBeenCalledWith(expect.not.objectContaining({ paid: expect.anything() }), { onConflict: 'id' })
  })

  it('applies a Google native grant by upsert', async () => {
    const db = fakeDb()
    await expect(applyBillingEvent(db.db, event({
      provider: 'google',
      plan: undefined,
      expiresAt: '2026-08-01T00:00:00.000Z',
      providerPatch: { google_purchase_token: 'token_1' },
      audit: { attempt_key: 'google:order_1', status: 'approved' },
    }))).resolves.toBe('applied')
    expect(db.profileUpsert).toHaveBeenCalledWith(expect.objectContaining({
      paid: true,
      native_store_platform: 'google',
      google_purchase_token: 'token_1',
    }), { onConflict: 'id' })
  })

  it('grants Patrono on a newer Apple upgrade even when its period ends before the old annual plan', async () => {
    const oldMember = {
      paid: true,
      paid_until: '2027-06-01T00:00:00.000Z',
      native_store_platform: 'apple',
      native_store_account_id: 'account_1',
      native_subscription_product_id: 'ios_member_annual',
      native_subscription_expires_at: '2027-06-01T00:00:00.000Z',
      native_subscription_purchased_at: '2026-06-01T00:00:00.000Z',
      apple_original_transaction_id: 'original_1',
    }
    const upgrade = {
      native_store_account_id: 'account_1',
      native_subscription_product_id: 'ios_patron_monthly',
      native_subscription_expires_at: '2026-10-23T00:00:00.000Z',
      native_subscription_purchased_at: '2026-09-23T00:00:00.000Z',
      apple_original_transaction_id: 'original_2',
    }
    const db = fakeDb(oldMember)
    await expect(applyBillingEvent(db.db, event({
      provider: 'apple', tier: 'patron', plan: undefined,
      expiresAt: '2026-10-23T00:00:00.000Z', providerPatch: upgrade,
    }))).resolves.toBe('applied')
    expect(db.profileUpsert).toHaveBeenCalledWith(expect.objectContaining({
      paid: true,
      paid_until: '2026-10-23T00:00:00.000Z',
      patron_until: '2026-10-23T00:00:00.000Z',
      native_subscription_product_id: 'ios_patron_monthly',
    }), { onConflict: 'id' })

    const upgradedProfile = db.profileUpsert.mock.calls[0][0]
    const delayedMember = fakeDb(upgradedProfile)
    await expect(applyBillingEvent(delayedMember.db, event({
      provider: 'apple', tier: 'member', plan: undefined,
      expiresAt: '2027-06-01T00:00:00.000Z', providerPatch: oldMember,
    }))).resolves.toBe('preserved')
    const staleRow = delayedMember.profileUpsert.mock.calls[0][0]
    expect(staleRow).not.toHaveProperty('native_subscription_product_id')
    expect(staleRow).not.toHaveProperty('apple_original_transaction_id')
  })

  it('keeps timed access on an AbacatePay cancellation', async () => {
    const db = fakeDb({}, true, { message: 'transient cancellation patch failure' })
    await expect(applyBillingEvent(db.db, event({
      provider: 'abacatepay',
      paid: false,
      plan: undefined,
      providerPatch: { abacatepay_canceled: true },
      audit: { attempt_key: 'subscription:sub_1', status: 'canceled' },
    }))).resolves.toBe('preserved')
    expect(db.profileUpdate).toHaveBeenCalledWith({ abacatepay_canceled: true })
  })

  it('keeps provider handlers as parsers over the shared event path', () => {
    for (const path of [
      'supabase/functions/stripe-webhook/index.ts',
      'supabase/functions/asaas-webhook/index.ts',
      'supabase/functions/abacatepay-webhook/index.ts',
      'supabase/functions/native-store-webhook/index.ts',
      'supabase/functions/native-store-validate/index.ts',
      'supabase/functions/asaas-reconcile/index.ts',
      'supabase/functions/abacatepay-reconcile/index.ts',
    ]) {
      const source = read(path)
      expect(source).toMatch(/applyBillingEvent|applyAsaasPayment/)
      expect(source).not.toContain('async function recordAttempt')
      expect(source).not.toContain('sendGa4Purchase')
      expect(source).not.toContain('grantBillingEntitlement')
    }
  })

  it('keeps the old Stripe RPC as a thin unified-RPC wrapper', () => {
    const sql = read('supabase/migrations/0102_canonical_membership_and_billing_events.sql')
    expect(sql).toContain('create or replace function public.is_member(p profiles)')
    expect(sql).toContain("p_provider not in ('stripe', 'asaas', 'abacatepay')")
    expect(sql).toContain("select public.grant_billing_entitlement(\n    'stripe'")
    expect(sql).toContain("'legacy:' || p_user_id::text || ':' || p_event_created::text || ':' || p_paid::text")
    expect(sql).not.toContain('drop function')
  })
})
