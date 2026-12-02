// The Patrono period that a store sold (src/storeSubscription.ts, `storePatronPeriodEnd`), read from
// the store columns of the profile. Only the App Store sells Patrono; the store functions grant the
// Patrono clock by the same rule (`ios_patron_` products of the Apple platform). The account drawer
// uses the date to say "manage the renewal in the App Store" only for that period
// (tests/account-drawer.test.tsx).
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { setLang } from '../src/i18n'
import storeProducts from '../src/nativeStoreProducts.json'
import { storePatronPeriodEnd, storeRenewalCopy } from '../src/storeSubscription'

const ENDS = '2031-10-23T15:00:00+00:00'
const store = (overrides: Record<string, unknown> = {}) => ({
  native_store_platform: 'apple', native_subscription_product_id: 'ios_patron_monthly',
  native_subscription_status: 'active', native_subscription_expires_at: ENDS, ...overrides,
})

describe('storePatronPeriodEnd', () => {
  it.each([
    ['the monthly App Store Patrono', store()],
    ['the yearly App Store Patrono', store({ native_subscription_product_id: 'ios_patron_annual' })],
    ['an App Store Patrono that the app validated before any webhook (no status yet)', store({ native_subscription_status: null })],
    ['an App Store Patrono whose period ended', store({ native_subscription_status: 'expired' })],
  ])('is the end of the store period for %s', (_case, profile) => {
    expect(storePatronPeriodEnd(profile)).toBe(ENDS)
  })

  it.each([
    ['an App Store member, monthly', store({ native_subscription_product_id: 'ios_member_monthly' })],
    ['an App Store member, yearly', store({ native_subscription_product_id: 'ios_member_annual' })],
    ['a Google Play member', store({ native_store_platform: 'google', native_subscription_product_id: 'play_member_monthly' })],
    // Google Play sells no Patrono: no product id of that platform counts.
    ['a Google Play row with a Patrono product id', store({ native_store_platform: 'google' })],
    ['an App Store Patrono that was refunded', store({ native_subscription_status: 'revoked' })],
    ['an account with no store', {}],
    ['a store row without a product', store({ native_subscription_product_id: null })],
    ['a store row without an end', store({ native_subscription_expires_at: null })],
    ['a store row with an unreadable end', store({ native_subscription_expires_at: 'soon' })],
  ])('is null for %s', (_case, profile) => {
    expect(storePatronPeriodEnd(profile)).toBeNull()
  })

  it('knows every Patrono product of the apps, and no Member product', () => {
    const { apple, google } = storeProducts
    expect([apple.patronMonthly, apple.patronAnnual].map((id) => storePatronPeriodEnd(store({ native_subscription_product_id: id })))).toEqual([ENDS, ENDS])
    expect([apple.monthly, apple.annual].map((id) => storePatronPeriodEnd(store({ native_subscription_product_id: id })))).toEqual([null, null])
    // Google Play sells Member only.
    expect(Object.keys(google).sort()).toEqual(['annual', 'monthly'])
  })

  it('reads the tier of a store product as the store functions do', () => {
    const rule = "entitlement.platform === 'apple' && entitlement.productId.startsWith('ios_patron_') ? 'patron' : 'member'"
    for (const fn of ['native-store-validate', 'native-store-webhook']) {
      expect(readFileSync(resolve(__dirname, `../supabase/functions/${fn}/index.ts`), 'utf8')).toContain(rule)
    }
  })
})

describe('storeRenewalCopy', () => {
  afterEach(() => setLang('pt'))

  it.each([
    ['pt', 'Gerencie a renovação na App Store.'],
    ['en', 'Manage the renewal in the App Store.'],
    ['es', 'Gestiona la renovación en App Store.'],
  ] as const)('names the App Store, the one store that sells Patrono (%s)', (lang, text) => {
    setLang(lang)
    expect(storeRenewalCopy()).toBe(text)
    expect(storeRenewalCopy()).not.toMatch(/Google/)
  })
})
