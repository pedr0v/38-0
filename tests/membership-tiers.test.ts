import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

import {
  BR_CHECKOUT_PLANS,
  BR_UPGRADE_PLAN_KEYS,
  brPlanFromAmount,
  brPlanFromRequest,
  brPlanList,
  LIFETIME_UNTIL as SERVER_LIFETIME_UNTIL,
} from '../supabase/functions/_shared/brPlans'
import { wooviPlan, wooviPlanFromAmount, WOOVI_PLAN_KEYS } from '../supabase/functions/_shared/woovi'
import {
  expectedStripePatronPrice,
  STRIPE_PATRON_UNIT_AMOUNTS,
} from '../supabase/functions/_shared/billing'
import { processWooviPayment } from '../supabase/functions/_shared/wooviBilling'
import { membershipAt, membershipOf, patronAt } from '../supabase/functions/_shared/membership'
import {
  checkoutPlanTier,
  giftPlanFor,
  INTERNATIONAL_PRICES,
  dollarPricePeriodLabel,
  internationalPriceLabel,
  pricePeriodLabel,
  isLifetimeUntil,
  LIFETIME_UNTIL,
  lifetimePlanFor,
  memberRailAfterPatron,
  MEMBERSHIP_PLAN_CATALOG,
  membershipPlan,
  membershipPlanShortLabel,
  membershipTierOf,
  patronPlanFor,
} from '../src/membershipTiers'
import { parseGiftRecipient } from '../src/membershipGifts'
import { getLang, LANGS, setLang } from '../src/i18n'
import nativeStoreProducts from '../src/nativeStoreProducts.json'

// The shared GA4 helper reads Deno secrets. Without them it returns before any network call.
;(globalThis as typeof globalThis & { Deno?: unknown }).Deno ??= { env: { get: () => undefined } }

const rootDir = resolve(__dirname, '..')
const read = (path: string) => readFileSync(resolve(rootDir, path), 'utf8')
const migration = () => read('supabase/migrations/0115_patron_tier_gifts_lifetime.sql')
/** The newest migration that defines a SQL function, and the function's text in it: the live one. */
const latestDefinition = (signature: string) => {
  const marker = `create or replace function public.${signature}`
  const dir = resolve(rootDir, 'supabase/migrations')
  const file = readdirSync(dir).filter((name) => name.endsWith('.sql')).sort()
    .filter((name) => readFileSync(resolve(dir, name), 'utf8').includes(marker))
    .at(-1)
  if (!file) throw new Error(`no migration defines ${signature}`)
  const sql = readFileSync(resolve(dir, file), 'utf8')
  const start = sql.indexOf(marker)
  return { file, sql, body: sql.slice(start, sql.indexOf('$$;', sql.indexOf('as $$', start))) }
}
// The catalog is re-created whenever a plan is added; the newest definition is the live one.
const latestCatalogMigration = () => latestDefinition('membership_plan_catalog()').sql

const userId = '00000000-0000-4000-8000-000000000001'
const friendId = '00000000-0000-4000-8000-000000000009'
const correlationID = `${userId}:00000000-0000-4000-8000-000000000002`

describe('membership plan catalog parity', () => {
  it('mirrors every server plan in the client catalog', () => {
    const expected = brPlanList().map((plan) => ({
      key: plan.key,
      tier: plan.tier,
      amountBrl: plan.amount,
      cycle: plan.lifetime ? 'lifetime' : !plan.recurring ? 'once' : plan.cycle,
      gift: plan.gift,
      lifetime: plan.lifetime,
      eligibility: plan.eligibility,
    }))
    expect(MEMBERSHIP_PLAN_CATALOG).toEqual(expected)
  })

  it('mirrors the server catalog in SQL so no price literal drifts', () => {
    const rows = [...latestCatalogMigration().matchAll(
      /\('([a-z0-9-]+)',\s*'(card|pix)',\s*'(member|patron)',\s*(\d+)::numeric,\s*(\d+),\s*(true|false),\s*(true|false),\s*(true|false),\s*'([a-z-]+)'\)/g,
    )].map((match) => ({
      key: match[1],
      method: match[2],
      tier: match[3],
      amount: Number(match[4]),
      accessDays: Number(match[5]),
      gift: match[6] === 'true',
      lifetime: match[7] === 'true',
      recurring: match[8] === 'true',
      eligibility: match[9],
    }))
    expect(rows).toEqual(brPlanList().map((plan) => ({
      key: plan.key,
      method: plan.method,
      tier: plan.tier,
      amount: plan.amount,
      accessDays: plan.accessDays,
      gift: plan.gift,
      lifetime: plan.lifetime,
      recurring: plan.recurring,
      eligibility: plan.eligibility,
    })))
  })

  it('keeps one lifetime timestamp across TypeScript and SQL', () => {
    expect(LIFETIME_UNTIL).toBe(SERVER_LIFETIME_UNTIL)
    expect(migration()).toContain("select timestamptz '2999-12-31T00:00:00Z'")
    expect(isLifetimeUntil(LIFETIME_UNTIL)).toBe(true)
    expect(isLifetimeUntil('2026-12-31T00:00:00Z')).toBe(false)
    expect(isLifetimeUntil(null)).toBe(false)
  })

  it('prices each patron and gift plan the way the owner fixed them', () => {
    expect(BR_CHECKOUT_PLANS['patron-pix']).toMatchObject({ amount: 36, accessDays: 33, tier: 'patron' })
    expect(BR_CHECKOUT_PLANS['patron-pix-recurring']).toMatchObject({ amount: 30, recurring: true })
    expect(BR_CHECKOUT_PLANS['patron-pix-lifetime-member']).toMatchObject({ amount: 24, eligibility: 'lifetime-member' })
    expect(BR_CHECKOUT_PLANS['patron-pix-recurring-lifetime-member']).toMatchObject({ amount: 20, eligibility: 'lifetime-member' })
    expect(BR_CHECKOUT_PLANS['gift-pix']).toMatchObject({ amount: 12, tier: 'member', gift: true })
    expect(BR_CHECKOUT_PLANS['gift-patron-pix']).toMatchObject({ amount: 36, tier: 'patron', gift: true })
    expect(BR_CHECKOUT_PLANS['lifetime-member']).toMatchObject({ amount: 90, lifetime: true, eligibility: 'promo' })
    expect(BR_CHECKOUT_PLANS['lifetime-patron']).toMatchObject({ amount: 270, lifetime: true, eligibility: 'promo' })
    expect(BR_CHECKOUT_PLANS['patron-card']).toMatchObject({ amount: 30, method: 'card', tier: 'patron' })
  })

  it('keeps the PIX-only plans out of the hosted card providers', () => {
    for (const key of ['patron-pix', 'gift-pix', 'lifetime-member', 'pix-recurring']) {
      expect(brPlanFromRequest(key)).toBeNull()
    }
    expect(brPlanFromRequest('card')?.key).toBe('card')
  })

  it('picks the plan for each tier, method and gift', () => {
    expect(patronPlanFor({ method: 'pix', lifetimeMember: false })?.key).toBe('patron-pix')
    expect(patronPlanFor({ method: 'pix', lifetimeMember: true })?.key).toBe('patron-pix-lifetime-member')
    expect(patronPlanFor({ method: 'pix-recurring', lifetimeMember: false })?.key).toBe('patron-pix-recurring')
    expect(patronPlanFor({ method: 'pix-recurring', lifetimeMember: true })?.key)
      .toBe('patron-pix-recurring-lifetime-member')
    expect(patronPlanFor({ method: 'card', lifetimeMember: true })?.key).toBe('patron-card-lifetime-member')
    expect(giftPlanFor('member')?.key).toBe('gift-pix')
    expect(giftPlanFor('patron')?.key).toBe('gift-patron-pix')
    expect(lifetimePlanFor('member')?.key).toBe('lifetime-member')
    expect(lifetimePlanFor('patron')?.key).toBe('lifetime-patron')
    expect(membershipPlan('nope')).toBeNull()
    expect(membershipTierOf({ paid: true, patron: true })).toBe('patron')
    expect(membershipTierOf({ paid: true, patron: false })).toBe('member')
    expect(membershipTierOf({ paid: false, patron: false })).toBe('free')
  })

  // The `tier` of `checkout_started`: a funnel must tell a Patrono checkout from a Membro one.
  it('names the tier a checkout sells: the catalog for its plans, an explicit table for the others', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      for (const plan of MEMBERSHIP_PLAN_CATALOG) expect(checkoutPlanTier(plan.key), plan.key).toBe(plan.tier)
      expect(checkoutPlanTier('gift-patron-pix')).toBe('patron')
      expect(checkoutPlanTier('black-2026-member-annual-pix')).toBe('member')
      // Outside the catalog: the store checkouts and the Stripe offers in US dollars.
      expect(['native-patron-monthly', 'native-patron-annual', 'black-2026-patron-annual-usd', 'black-2026-patron-upgrade-usd'].map(checkoutPlanTier))
        .toEqual(['patron', 'patron', 'patron', 'patron'])
      expect(['native-member-monthly', 'native-member-annual', 'black-2026-member-annual-usd'].map(checkoutPlanTier))
        .toEqual(['member', 'member', 'member'])
      expect(warn).not.toHaveBeenCalled()
    } finally {
      warn.mockRestore()
    }
  })

  it('reads no tier from the name of a key it does not know, and says so in a dev build', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      // "patron" in the name proves nothing: only the catalog and the table name a tier.
      expect(checkoutPlanTier('patron-plan-of-next-year')).toBe('member')
      expect(checkoutPlanTier('a-key-nobody-knows')).toBe('member')
      // A property of every object is not a plan key.
      expect(checkoutPlanTier('constructor')).toBe('member')
      expect(warn.mock.calls.map((call) => call[1])).toEqual(['patron-plan-of-next-year', 'a-key-nobody-knows', 'constructor'])
    } finally {
      warn.mockRestore()
    }
  })

  // The keys the checkouts can open with are a union type, so this list is kept by hand next to it:
  // a key added to `CheckoutPlan` (src/billing.ts) or to the store checkout must get a tier.
  it('knows the tier of every key a checkout opens with, without a warning', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const billing = read('src/billing.ts')
      const union = billing.slice(billing.indexOf('export type MemberCheckoutPlan'), billing.indexOf('/** Plans Woovi charges over PIX.'))
      const keys = [...union.matchAll(/'([a-z0-9-]+)'/g)].map((match) => match[1])
      // The store checkout builds its key from the tier and the cycle (nativeBilling.ts).
      for (const tier of ['member', 'patron']) for (const cycle of ['monthly', 'annual']) keys.push(`native-${tier}-${cycle}`)
      expect(keys.length).toBeGreaterThan(30)
      expect(keys).toContain('black-2026-patron-upgrade-usd')
      for (const key of keys) checkoutPlanTier(key)
      expect(warn.mock.calls.map((call) => call[1])).toEqual([])
    } finally {
      warn.mockRestore()
    }
  })

  it('splits the patron card price by currency like the member price', () => {
    expect(INTERNATIONAL_PRICES).toEqual({ member: 5, patron: 15 })
    // The amount is the catalog's; the period is said in the language of the player.
    const lang = getLang()
    try {
      const inLang = (each: typeof lang, label: () => string) => { setLang(each); return label() }
      expect(LANGS.map((each) => inLang(each, () => internationalPriceLabel('patron')))).toEqual(['US$15/mês', 'US$15/mo', 'US$15/mes'])
      expect(LANGS.map((each) => inLang(each, () => internationalPriceLabel('member')))).toEqual(['US$5/mês', 'US$5/mo', 'US$5/mes'])
      expect(LANGS.map((each) => inLang(each, () => pricePeriodLabel('monthly')))).toEqual(['/mês', '/month', '/mes'])
      expect(LANGS.map((each) => inLang(each, () => pricePeriodLabel('annual')))).toEqual(['/ano', '/year', '/año'])
      // After a dollar price English keeps the short "/mo": the long word wraps five tight places.
      expect(LANGS.map((each) => inLang(each, () => dollarPricePeriodLabel('monthly')))).toEqual(['/mês', '/mo', '/mes'])
      expect(LANGS.map((each) => inLang(each, () => dollarPricePeriodLabel('annual')))).toEqual(['/ano', '/year', '/año'])
    } finally {
      setLang(lang)
    }
    expect(membershipPlan('patron-card')?.amountBrl).toBe(30)
    expect(STRIPE_PATRON_UNIT_AMOUNTS).toEqual({ brl: 3000, usd: 1500 })

    const brazil = 'https://38zero.com.br'
    const world = 'https://38nil.fun'
    const ids = { brl: 'price_patron_brl', usd: 'price_patron_usd' }
    expect(expectedStripePatronPrice(brazil, ids))
      .toEqual({ id: 'price_patron_brl', currency: 'brl', unitAmount: 3000 })
    expect(expectedStripePatronPrice(world, ids))
      .toEqual({ id: 'price_patron_usd', currency: 'usd', unitAmount: 1500 })
    // A missing price for this domain hides the card option instead of charging the wrong currency.
    expect(expectedStripePatronPrice(world, { brl: 'price_patron_brl' })).toBeNull()
    expect(expectedStripePatronPrice(brazil, {})).toBeNull()
  })

  it('offers both patron card plans through the hosted Brazilian providers', () => {
    expect(brPlanFromRequest('patron-card')).toMatchObject({
      amount: 30, asaasCycle: 'MONTHLY', tier: 'patron', itemDescription: 'Patrono 38-0 · mensal (cartão)',
    })
    expect(brPlanFromRequest('patron-card-lifetime-member')).toMatchObject({
      amount: 20, asaasCycle: 'MONTHLY', tier: 'patron', eligibility: 'lifetime-member',
    })
    // The amount fallback must not confuse the card and PIX prices that share a number.
    expect(brPlanFromAmount(30, 'card')?.key).toBe('patron-card')
    expect(brPlanFromAmount(30, 'pix')?.key).toBe('patron-pix-recurring')
    expect(brPlanFromAmount(20, 'card')?.key).toBe('patron-card-lifetime-member')
    expect(brPlanFromAmount(20, 'pix')?.key).toBe('patron-pix-recurring-lifetime-member')
    expect(brPlanFromAmount(10, 'card')?.key).toBe('card')
    expect(brPlanFromAmount(90, 'card')?.key).toBe('card-annual')
    expect(patronPlanFor({ method: 'card', lifetimeMember: true })?.key).toBe('patron-card-lifetime-member')
    expect(patronPlanFor({ method: 'card', lifetimeMember: false })?.key).toBe('patron-card')
  })

  it('carries the tier through the Asaas rail and checks the discount server-side', () => {
    const shared = read('supabase/functions/_shared/asaasPayments.ts')
    expect(shared).toContain('p_tier: plan.tier')
    expect(shared).toContain('p_lifetime: plan.lifetime')
    const checkout = read('supabase/functions/asaas-checkout/index.ts')
    expect(checkout).toContain("plan.eligibility === 'lifetime-member' && !isLifetimeUntil(memberUntil)")
    expect(checkout).toContain("json({ error: 'billing-plan-not-eligible' }, 409)")
    // Patrono defers against its own clock, or a lifetime member would be billed in the year 2999.
    expect(checkout).toContain("plan.tier === 'patron' ? asaasText(prof?.patron_until) : memberUntil")
    const sql = migration()
    expect(sql).toContain('drop function if exists public.grant_asaas_payment(')
    expect(sql).toContain("coalesce(p_tier, 'member'),")
    expect(sql).toContain("if coalesce(p_tier, 'member') <> 'patron' then")
    expect(sql).toContain('patron_until = v_patron_until,')
    // The ownership guards from 0113 must survive the rewrite untouched.
    expect(sql).toContain("raise exception 'Asaas payment belongs to another user'")
    expect(sql).toContain("raise exception 'Asaas checkout belongs to another user'")
  })

  it('routes the patron card plan to Asaas in Brazil and to Stripe elsewhere', () => {
    const client = read('src/billing.ts')
    expect(client).toContain("if (provider === 'asaas' || provider === 'abacatepay') return true")
    // The reduced price is an Asaas-only discount; Stripe must refuse it rather than mischarge.
    expect(client).toContain("if (plan === 'patron-card-lifetime-member') return { ok: false, error: 'billing-plan-not-eligible' }")
  })

  it('reads both patron price ids from the environment on each side', () => {
    const fn = read('supabase/functions/create-checkout/index.ts')
    expect(fn).toContain("brl: Deno.env.get('STRIPE_PATRON_PRICE_BRL')")
    expect(fn).toContain("usd: Deno.env.get('STRIPE_PATRON_PRICE_USD')")
    expect(fn).not.toContain('STRIPE_PATRON_PRICE_ID')
    const client = read('src/billing.ts')
    expect(client).toContain('import.meta.env.VITE_STRIPE_PATRON_PRICE_BRL')
    expect(client).toContain('import.meta.env.VITE_STRIPE_PATRON_PRICE_USD')
    expect(client).not.toContain('VITE_STRIPE_PATRON_PRICE_ID')
    // One definition only: agent D's callers and this catalog must not drift apart.
    expect([...client.matchAll(/export function patronPriceLabel\(/g)]).toHaveLength(1)
    expect(read('src/vite-env.d.ts')).toContain('VITE_STRIPE_PATRON_PRICE_USD?: string')
  })

  it('keeps gifts and the lifetime promo on Brazilian PIX only', () => {
    for (const key of ['gift-pix', 'gift-patron-pix', 'lifetime-member', 'lifetime-patron']) {
      expect(membershipPlan(key)?.key).toBe(key)
      expect(BR_CHECKOUT_PLANS[key as 'gift-pix'].method).toBe('pix')
    }
  })

  it('routes every PIX plan through Woovi and none of the card plans', () => {
    // The annual PIX plan stays on the hosted card providers, so Woovi never charges it.
    expect([...WOOVI_PLAN_KEYS].sort()).toEqual(brPlanList()
      .filter((plan) => plan.method === 'pix' && plan.key !== 'pix-annual')
      .map((plan) => plan.key).sort())
    expect(wooviPlan('patron-card')).toBeNull()
    expect(wooviPlanFromAmount(36, false)?.key).toBe('patron-pix')
    expect(wooviPlanFromAmount(30, true)?.key).toBe('patron-pix-recurring')
    expect(wooviPlanFromAmount(36, true)).toBeNull()
  })
})

describe('patron, gift and lifetime SQL contracts', () => {
  it('adds the second clock and derives the tier from it', () => {
    const sql = migration()
    expect(sql).toContain('add column if not exists patron_until timestamptz')
    expect(sql).toContain('revoke update (patron_until, asaas_plan, pending_upgrade_subscription_id)')
    expect(sql).toContain('create or replace function public.is_patron(p profiles)')
    expect(sql).toContain('select public.is_member(p) and p.patron_until is not null and p.patron_until > now()')
    expect(sql).toContain('create or replace function public.membership_tier(p profiles)')
    expect(sql).toContain("when public.is_patron(p) then 'patron'")
  })

  it('validates price, eligibility and the gift recipient inside the claim transaction', () => {
    const sql = migration()
    expect(sql).toContain('from public.membership_plan_catalog() where plan = p_plan')
    expect(sql).toContain("raise exception 'billing-plan-amount-mismatch'")
    expect(sql).toContain("raise exception 'billing-plan-not-eligible'")
    expect(sql).toContain('<> public.membership_lifetime_until()')
    expect(sql).toContain("raise exception 'billing-promo-closed'")
    expect(sql).toContain("raise exception 'billing-promo-sold-out'")
    expect(sql).toContain('if v_promo.sold >= v_promo.quota then')
    expect(sql).toContain("raise exception 'billing-gift-self'")
    expect(sql).toContain('if v_beneficiary = p_user_id then')
    expect(sql).toContain("raise exception 'billing-gift-recipient-not-found'")
    expect(sql).toContain("v_reference ~ '^[0-9a-f]{64}$'")
    expect(sql).toContain('from public.profiles where multiplayer_slug = v_reference')
  })

  it('stores the tier, the lifetime flag and the gift fields on the attempt', () => {
    const sql = migration()
    expect(sql).toContain('add column if not exists beneficiary_user_id uuid references auth.users(id) on delete set null')
    expect(sql).toContain('add column if not exists gift_message text')
    expect(sql).toContain("add column if not exists tier text not null default 'member'")
    expect(sql).toContain('add column if not exists lifetime boolean not null default false')
    expect(sql).toContain('check (char_length(gift_message) <= 140)')
  })

  it('extends both clocks in one grant and counts a promo sale in the same transaction', () => {
    const sql = migration()
    expect(sql).toContain("p_tier text default 'member'")
    expect(sql).toContain('p_lifetime boolean default false')
    expect(sql).toContain('v_lifetime_until timestamptz := public.membership_lifetime_until()')
    expect(sql).toContain('update public.membership_promos set sold = sold + 1')
    expect(sql).toContain('if found and v_promo.sold > v_promo.quota then')
    expect(sql).toContain('raise notice')
    // A lifetime clock must never be pushed past the lifetime timestamp.
    expect(sql).toContain('elsif v_profile.paid_until = v_lifetime_until then')
    expect(sql).toContain('patron_until = v_patron_until')
  })

  it('never closes the open clock of a never-expiring member', () => {
    const sql = migration()
    expect(sql).toContain('elsif v_profile.paid is true and v_profile.paid_until is null then')
    // The guard must run before both timed branches, or a gift would expire a Stripe member.
    const guard = sql.indexOf('elsif v_profile.paid is true and v_profile.paid_until is null then')
    const requested = sql.indexOf('elsif v_requested_paid_until is not null and v_requested_paid_until > now() then')
    expect(guard).toBeGreaterThan(-1)
    expect(guard).toBeLessThan(requested)
  })

  it('reads a never-expiring member with a patron clock as a patron', () => {
    const openClock = { paid: true, paid_until: null, patron_until: '2999-01-01T00:00:00Z', stripe_customer_id: 'cus_1' }
    expect(membershipOf(openClock)).toMatchObject({
      active: true, until: null, patron: true, tier: 'patron', lifetimeMember: false,
    })
    expect(membershipAt(openClock, '2030-01-01T00:00:00Z')).toBe(true)
    expect(patronAt(openClock, '2030-01-01T00:00:00Z')).toBe(true)
  })

  it('prices every pro-rata upgrade in one SQL function', () => {
    const sql = migration()
    expect(sql).toContain('create or replace function public.membership_upgrade_credit(p profiles, p_plan text)')
    expect(sql).toContain('create or replace function public.membership_upgrade_from(p profiles)')
    expect(sql).toContain('create or replace function public.membership_upgrade_quote()')
    // Divide by 30 last: a pre-divided daily rate truncates in numeric and under-credits by a cent.
    expect(sql).toContain('floor(v_days * v_basis * 100 / 30) / 100')
    expect(sql).toContain('least(ceil(extract(epoch from (p.paid_until - now())) / 86400)::integer, 33)')
    expect(sql).toContain('greatest(v_amount - v_credit, v_floor)')
    // A lifetime clock never earns a credit.
    expect(sql).toContain('or p.paid_until = public.membership_lifetime_until()')
    expect(sql).toContain('grant execute on function public.membership_upgrade_quote() to authenticated, service_role')
  })

  it('credits only the upgrade charge of a recurring member since 0199', () => {
    const credit = latestDefinition('membership_upgrade_credit(p profiles, p_plan text)')
    expect(credit.file > '0115_patron_tier_gifts_lifetime.sql').toBe(true)
    expect(credit.body).toContain("if p_plan is distinct from 'patron-upgrade-pix' then")
    expect(credit.body).toContain('return query select 0, 0::numeric, v_amount;')
    // The one-off basis (12/30 a day, floor R$12) went with the credit of the one-off Patrono PIX.
    expect(credit.body).not.toContain('v_basis := 12;')
    expect(credit.body).not.toContain('v_floor := 12;')
    // The upgrade charge keeps the 0115 arithmetic.
    expect(credit.body).toContain('v_basis := 10;')
    expect(credit.body).toContain('v_floor := 5;')
    expect(credit.body).toContain('floor(v_days * v_basis * 100 / 30) / 100')
    // Since 0261 the days count from the end of a free trial stretch (membership_trial_free_until),
    // or from now without one: free trial days are not paid days.
    expect(credit.body).toContain('v_from := greatest(now(), coalesce(public.membership_trial_free_until(p.id), now()));')
    expect(credit.body).toContain('least(ceil(extract(epoch from (p.paid_until - v_from)) / 86400)::integer, 33)')
    expect(credit.body).toContain('greatest(v_amount - v_credit, v_floor)')
    expect(credit.body).toContain('or p.paid_until = public.membership_lifetime_until()')
  })

  it('keeps the price on the attempt authoritative for every plan the claim prices itself', () => {
    // 0199 ended a credit, not this list: a charge claimed pro rata before it settles at the amount on
    // its attempt (woovi-status, woovi-reconcile and processWooviPayment ask isUpgradePlanKey).
    const plans = latestDefinition('membership_upgrade_plans()')
    const keys = [...plans.body.slice(plans.body.indexOf('as $$')).matchAll(/'([a-z0-9-]+)'/g)].map((match) => match[1])
    expect(keys).toEqual([...BR_UPGRADE_PLAN_KEYS])
    expect(keys).toEqual(['patron-pix', 'patron-pix-lifetime-member', 'patron-upgrade-pix'])
    // The claim and the quote still read the credit from the one function 0199 redefined.
    expect(latestDefinition('claim_woovi_checkout_attempt(').body)
      .toContain('select * into v_credit from public.membership_upgrade_credit(v_profile, v_plan.plan);')
    expect(latestDefinition('membership_upgrade_quote()').body)
      .toContain('select * into v_credit from public.membership_upgrade_credit(v_profile, v_plan);')
  })

  it('lets the claim price an upgrade and never trusts the client amount', () => {
    const sql = migration()
    expect(sql).toContain('if not (v_plan.plan = any (public.membership_upgrade_plans())) then')
    expect(sql).toContain("raise exception 'billing-plan-amount-mismatch'")
    expect(sql).toContain('v_charged := v_credit.charged_brl;')
    expect(sql).toContain('credit_brl, credit_days, upgrade_from, updated_at')
    expect(sql).toContain("v_plan.eligibility = 'recurring-member'")
    // The pro-rata grant must not hand out another free month on either clock.
    expect(sql).toContain("coalesce(p_profile_patch->>'_membership_patron_until_sync', '') = 'true'")
  })

  it('seeds both promos closed with their fixed quotas', () => {
    const sql = migration()
    expect(sql).toContain('create table if not exists public.membership_promos')
    expect(sql).toContain("case when catalog.tier = 'patron' then 50 else 200 end, null, null")
    expect(sql).toContain('create or replace function public.open_membership_promo')
    expect(sql).toContain('create or replace function public.membership_promo_status()')
    expect(sql).toContain('grant execute on function public.membership_promo_status() to anon, authenticated, service_role')
  })

  it('lets only the recipient read a gift and keeps the payer name display-only', () => {
    const sql = migration()
    expect(sql).toContain('create table if not exists public.membership_gifts')
    expect(sql).toContain('recipient_user_id uuid not null references auth.users(id) on delete cascade')
    expect(sql).toContain('payer_user_id uuid references auth.users(id) on delete set null')
    expect(sql).toContain('create unique index if not exists membership_gifts_grant_key_idx')
    expect(sql).toContain('using (recipient_user_id = auth.uid())')
    expect(sql).toContain("coalesce(nullif(btrim(payer.display_name), ''), 'alguém') as payer_name")
    expect(sql).toContain('create or replace function public.membership_gift_mark_seen(p_id uuid)')
    expect(sql).toContain('on conflict (grant_key) do nothing')
  })

  it('keeps the deleted-account archive aware of the tier and the gift flag', () => {
    const sql = migration()
    expect(sql).toContain("'tier', tier, 'lifetime', lifetime")
    expect(sql).toContain("'gift', beneficiary_user_id is not null")
  })
})

function fakeBillingDb(attempt: Record<string, unknown>, rpcResults: boolean[] = [true]) {
  const rpc = vi.fn(async (...call: [string, Record<string, unknown>]) => ({
    data: call[0] === 'grant_billing_entitlement' ? (rpcResults.shift() ?? false) : true,
    error: null,
  }))
  const upsert = vi.fn(async () => ({ error: null }))
  const updateQuery = {
    eq: vi.fn(() => updateQuery),
    then: (done: (value: { error: null }) => unknown) => Promise.resolve({ error: null }).then(done),
  }
  const update = vi.fn(() => updateQuery)
  const select = () => {
    const query = {
      eq: vi.fn(() => query),
      order: vi.fn(() => query),
      limit: vi.fn(() => query),
      maybeSingle: vi.fn(async () => ({ data: attempt, error: null })),
      then: undefined,
    }
    return query
  }
  return { db: { from: vi.fn(() => ({ select, upsert, update })), rpc } as never, rpc, upsert }
}

function paidCharge(value: number, globalID = 'charge_gift'): Record<string, unknown> {
  return {
    event: 'OPENPIX:CHARGE_COMPLETED',
    charge: { status: 'COMPLETED', value, correlationID, globalID, paidAt: '2026-09-10T12:00:00Z' },
  }
}

describe('Woovi grants follow the plan on the attempt', () => {
  it('grants a gift to the recipient and leaves the payer untouched', async () => {
    const gift = fakeBillingDb({
      user_id: userId,
      checkout_id: correlationID,
      plan: 'gift-patron-pix',
      tier: 'patron',
      lifetime: false,
      beneficiary_user_id: friendId,
      gift_message: 'boa sorte',
      email: 'payer@example.com',
    })
    await expect(processWooviPayment(gift.db, paidCharge(3600))).resolves.toMatchObject({
      state: 'paid', userId, beneficiaryUserId: friendId, tier: 'patron', gift: true,
    })
    const grant = gift.rpc.mock.calls.find((call) => call[0] === 'grant_billing_entitlement')![1]
    expect(grant).toMatchObject({
      p_user_id: friendId,
      p_tier: 'patron',
      p_lifetime: false,
      p_grant_key: 'charge:charge_gift',
      p_access_seconds: 33 * 24 * 3600,
    })
    // The payer's provider identifiers never land on the recipient's profile.
    expect(grant.p_profile_patch).toEqual({})
    expect(gift.rpc.mock.calls.find((call) => call[0] === 'record_membership_gift')![1]).toMatchObject({
      p_recipient_user_id: friendId, p_payer_user_id: userId, p_tier: 'patron', p_message: 'boa sorte',
    })
  })

  it('grants the lifetime promo with its promo key so the sale is counted', async () => {
    const promo = fakeBillingDb({
      user_id: userId,
      checkout_id: correlationID,
      plan: 'lifetime-patron',
      tier: 'patron',
      lifetime: true,
    })
    await expect(processWooviPayment(promo.db, paidCharge(27000, 'charge_promo'))).resolves
      .toMatchObject({ state: 'paid', tier: 'patron', lifetime: true })
    const grant = promo.rpc.mock.calls.find((call) => call[0] === 'grant_billing_entitlement')![1]
    expect(grant).toMatchObject({ p_user_id: userId, p_tier: 'patron', p_lifetime: true })
    expect(grant.p_profile_patch).toMatchObject({ _membership_promo_key: 'lifetime-patron' })
  })

  it('refuses to grant a patron month for a member price', async () => {
    // `patron-pix` is priced per account, so the attempt carries the amount the server charged.
    const mismatch = fakeBillingDb({
      user_id: userId, checkout_id: correlationID, plan: 'patron-pix', tier: 'patron', amount: 30,
    })
    await expect(processWooviPayment(mismatch.db, paidCharge(1200))).rejects
      .toThrow('woovi-payment-amount-mismatch')
    expect(mismatch.rpc.mock.calls.some((call) => call[0] === 'grant_billing_entitlement')).toBe(false)
  })

  it('never grants an upgrade whose attempt lost its server price', async () => {
    const orphan = fakeBillingDb({
      user_id: userId, checkout_id: correlationID, plan: 'patron-pix', tier: 'patron',
    })
    await expect(processWooviPayment(orphan.db, paidCharge(3600))).rejects
      .toThrow('woovi-upgrade-amount-missing')
  })

  it('accepts exactly the pro-rata amount the claim stored, and nothing else', async () => {
    const upgrade = fakeBillingDb({
      user_id: userId,
      checkout_id: correlationID,
      plan: 'patron-upgrade-pix',
      tier: 'patron',
      amount: 25,
      upgrade_from: 'card',
    })
    await expect(processWooviPayment(upgrade.db, paidCharge(2500, 'charge_upgrade'))).resolves
      .toMatchObject({ state: 'paid', tier: 'patron' })
    const grant = upgrade.rpc.mock.calls.find((call) => call[0] === 'grant_billing_entitlement')![1]
    // The upgrade buys the rest of the cycle, so the patron clock matches the member clock.
    expect(grant.p_profile_patch).toMatchObject({ _membership_patron_until_sync: 'true' })
    expect(grant).toMatchObject({ p_tier: 'patron', p_user_id: userId })

    // The catalog price is NOT accepted once the server has priced this account.
    const tampered = fakeBillingDb({
      user_id: userId, checkout_id: correlationID, plan: 'patron-upgrade-pix', tier: 'patron', amount: 25,
    })
    await expect(processWooviPayment(tampered.db, paidCharge(3000, 'charge_tampered'))).rejects
      .toThrow('woovi-payment-amount-mismatch')
  })

  it('moves the recurring rail onto the patron price after the upgrade is granted', async () => {
    const upgrade = fakeBillingDb({
      user_id: userId,
      checkout_id: correlationID,
      plan: 'patron-upgrade-pix',
      tier: 'patron',
      amount: 25,
      upgrade_from: 'card',
    })
    const onPatronUpgrade = vi.fn(async () => {})
    await processWooviPayment(upgrade.db, paidCharge(2500, 'charge_rail'), { onPatronUpgrade })
    expect(onPatronUpgrade).toHaveBeenCalledWith({ userId, upgradeFrom: 'card', plan: 'patron-upgrade-pix' })
  })

  it('keeps the grant and queues a retry when the rail update fails', async () => {
    const upgrade = fakeBillingDb({
      user_id: userId,
      checkout_id: correlationID,
      plan: 'patron-upgrade-pix',
      tier: 'patron',
      amount: 25,
      upgrade_from: 'pix-recurring',
    })
    const onPatronUpgrade = vi.fn(async () => { throw new Error('provider-down') })
    await expect(processWooviPayment(upgrade.db, paidCharge(2500, 'charge_retry'), { onPatronUpgrade }))
      .resolves.toMatchObject({ state: 'paid' })
    const target = upgrade.rpc.mock.calls.find((call) => call[0] === 'upsert_woovi_reconcile_target'
      && (call[1] as Record<string, unknown>).p_error === 'patron-upgrade-rail-pending')
    expect(target).toBeTruthy()
  })

  it('refuses a gift whose recipient never reached the attempt', async () => {
    const orphan = fakeBillingDb({
      user_id: userId, checkout_id: correlationID, plan: 'gift-pix', tier: 'member',
    })
    await expect(processWooviPayment(orphan.db, paidCharge(1200))).rejects
      .toThrow('woovi-gift-recipient-missing')
  })
})

describe('client and server surfaces expose the tier', () => {
  it('validates the upgrade amount against the attempt everywhere', () => {
    expect(read('supabase/functions/woovi-status/index.ts'))
      .toContain('isUpgradePlanKey(plan.key) && Number.isFinite(attemptAmount) && attemptAmount > 0')
    expect(read('supabase/functions/woovi-reconcile/index.ts'))
      .toContain("throw new Error('woovi-upgrade-amount-missing')")
    expect(read('supabase/functions/woovi-checkout/index.ts'))
      .toContain('wooviChargeBody(correlationID, plan, amountBrl)')
    // The mandate swap only cancels the old subscription once the new one is active.
    const upgrade = read('supabase/functions/_shared/patronUpgrade.ts')
    // 0118 renamed the column: the pending mandate now serves upgrades and downgrades alike.
    expect(upgrade).toContain('pending_subscription_id')
    expect(upgrade).toContain('upgradeAsaasSubscriptionToPatron')
    const asaas = read('supabase/functions/_shared/asaasPayments.ts')
    expect(asaas).toContain('value: plan.amount,')
    // 0118: the price change applies next cycle, and the write is verified by a read-back.
    expect(asaas).toContain('updatePendingPayments: false,')
    expect(asaas).toContain("throw new Error('asaas-subscription-value-unchanged')")
  })

  // The Member to Patrono upgrade ended (owner's decision of 18/11): no screen prices it, so the
  // client no longer reads the quote. The SQL function and its grant stay for older clients.
  // What the Patrono card tells a member who still pays a subscription. The server decides it after
  // the first payment (membershipRails.ts); the page only repeats it, so the table is pinned here.
  it('says what a Patrono purchase does to the member subscription, by the rail picked', () => {
    const fate = (memberRail: 'asaas' | 'woovi' | 'stripe' | null, method: 'card' | 'pix' | 'pix-recurring', annual = false, asaasCard = true) =>
      memberRailAfterPatron({ method, annual, memberRail, asaasCard })
    // A Patrono that bills again by itself takes the place of the member rail.
    expect(fate('asaas', 'card')).toBe('ends')
    expect(fate('asaas', 'pix-recurring')).toBe('ends')
    expect(fate('woovi', 'card')).toBe('ends')
    // A year replaces the rails, by card or by one PIX.
    expect(fate('asaas', 'card', true)).toBe('ends')
    expect(fate('asaas', 'pix', true)).toBe('ends')
    expect(fate('woovi', 'pix', true)).toBe('ends')
    // 30 days by one PIX change no rail: the member subscription keeps charging.
    expect(fate('asaas', 'pix')).toBe('continues')
    expect(fate('woovi', 'pix')).toBe('continues')
    // One mandate per account: woovi-checkout refuses PIX Automático on top of a member mandate.
    expect(fate('woovi', 'pix-recurring')).toBeNull()
    // A card that Asaas does not charge ends no Brazilian rail.
    expect(fate('asaas', 'card', false, false)).toBeNull()
    expect(fate('woovi', 'card', false, false)).toBeNull()
    // A member who pays on Stripe (outside Brazil): the Patrono plans that end the Brazilian rails
    // end that subscription too (`brPlanEndsStripeRail`), and 30 days by one PIX end none.
    expect(fate('stripe', 'card')).toBe('ends')
    expect(fate('stripe', 'pix-recurring')).toBe('ends')
    expect(fate('stripe', 'card', true)).toBe('ends')
    expect(fate('stripe', 'pix', true)).toBe('ends')
    expect(fate('stripe', 'pix')).toBe('continues')
    // A Patrono by card on Stripe itself ends no earlier Stripe subscription.
    expect(fate('stripe', 'card', false, false)).toBeNull()
    // No member subscription on these rails: nothing to say.
    for (const method of ['card', 'pix', 'pix-recurring'] as const) expect(fate(null, method)).toBeNull()
  })

  it('no longer reads the pro-rata quote from the client', () => {
    const client = readdirSync(resolve(rootDir, 'src'), { recursive: true, encoding: 'utf8' })
      .filter((path) => /\.tsx?$/.test(path))
      .map((path) => read(`src/${path}`))
      .join('\n')
    expect(client).not.toContain('membership_upgrade_quote')
    expect(client).not.toMatch(/fetchUpgradeQuote|usePatronUpgradeOffer|PatronUpgradeOffer/)
    // The plan key stays: the server still accepts it and the payment history names it.
    expect(read('src/membershipTiers.ts')).toContain("key: 'patron-upgrade-pix'")
  })

  it('reports both clocks from the checkout status function', () => {
    const fn = read('supabase/functions/woovi-status/index.ts')
    expect(fn).toContain(".select('paid_until,patron_until')")
    expect(fn).toContain('tier: plan.tier')
    expect(fn).toContain('gift: plan.gift')
    expect(fn).toContain('lifetime: plan.lifetime')
    expect(fn).not.toContain('!== 1200')
    expect(fn).not.toContain('!== 1000')
  })

  it('drops every Woovi amount literal in favour of the catalog', () => {
    for (const path of [
      'supabase/functions/_shared/woovi.ts',
      'supabase/functions/woovi-status/index.ts',
      'supabase/functions/woovi-reconcile/index.ts',
    ]) {
      expect(read(path)).not.toMatch(/\b(1200|2400|3600|9000|27000)\b/)
    }
  })

  it('exposes the lifetime flags on the auth value', () => {
    expect(read('src/authContext.ts')).toContain('lifetimeMember: boolean')
    expect(read('src/authContext.ts')).toContain('lifetimePatron: boolean')
    expect(read('src/auth.tsx')).toContain('lifetimeMember: !!userId && paid && isLifetimeUntil(paidUntil)')
    expect(read('src/auth.tsx')).toContain('lifetimePatron: !!userId && patron && isLifetimeUntil(patronUntil)')
  })

  it('sends the tier and both clocks to the admin dashboard', () => {
    const fn = read('supabase/functions/admin-members/index.ts')
    expect(fn).toContain("'patron_until'")
    expect(fn).toContain('tier: membershipOf(profile).tier')
    expect(fn).toContain('patronUntil: iso(profile?.patron_until)')
    expect(fn).toContain("action === 'set_membership_promo'")
    expect(fn).toContain("rpc('open_membership_promo'")
    expect(membershipOf({ paid: true, patron_until: '2999-12-31T00:00:00Z' }).tier).toBe('patron')
  })
})

describe('gift recipient parsing', () => {
  it('accepts a profile link, a path, a handle and a bare slug', () => {
    expect(parseGiftRecipient('https://38zero.com.br/u/craque-10')).toBe('craque-10')
    expect(parseGiftRecipient('  https://38nil.fun/u/Craque-10/  ')).toBe('craque-10')
    expect(parseGiftRecipient('/u/craque-10')).toBe('craque-10')
    expect(parseGiftRecipient('@craque-10')).toBe('craque-10')
    expect(parseGiftRecipient('craque-10')).toBe('craque-10')
    expect(parseGiftRecipient('A'.repeat(64))).toBe('a'.repeat(64))
  })

  it('refuses free text, an empty value and a foreign path', () => {
    expect(parseGiftRecipient('')).toBeNull()
    expect(parseGiftRecipient('   ')).toBeNull()
    expect(parseGiftRecipient('meu amigo do trabalho')).toBeNull()
    expect(parseGiftRecipient('https://38zero.com.br/multi/user')).toBeNull()
    expect(parseGiftRecipient('craque_10')).toBeNull()
  })
})

// native-store-webhook writes the store product id (`ios_member_monthly`…) as the plan of an App
// Store or Google Play payment, and "Últimos pagamentos" printed that id as it came. A payment row
// now names the store and the plan, and an id the app does not know shows only its store.
describe('payment rows name the App Store and Google Play products', () => {
  /** The label of one plan key in pt, en and es. */
  function labels(planKey: string | null): string[] {
    const lang = getLang()
    try {
      return LANGS.map((each) => {
        setLang(each)
        return membershipPlanShortLabel(planKey)
      })
    } finally {
      setLang(lang)
    }
  }

  // Every product the apps sell (src/nativeStoreProducts.json), in pt, en and es.
  const storeProducts = [
    ['ios_member_monthly', 'App Store · Membro mensal', 'App Store · Monthly member', 'App Store · Miembro mensual'],
    ['ios_member_annual', 'App Store · Membro anual', 'App Store · Yearly member', 'App Store · Miembro anual'],
    ['ios_patron_monthly', 'App Store · Patrono mensal', 'App Store · Monthly Patron', 'App Store · Patrono mensual'],
    ['ios_patron_annual', 'App Store · Patrono anual', 'App Store · Yearly Patron', 'App Store · Patrono anual'],
    ['play_member_monthly', 'Google Play · Membro mensal', 'Google Play · Monthly member', 'Google Play · Miembro mensual'],
    ['play_member_annual', 'Google Play · Membro anual', 'Google Play · Yearly member', 'Google Play · Miembro anual'],
  ] as const

  it.each(storeProducts)('names %s by its store and its plan', (planKey, pt, en, es) => {
    expect(labels(planKey)).toEqual([pt, en, es])
  })

  // The Black Friday plans read the same on every rail: card, Pix, and the USD card plans on Stripe.
  it.each([
    ['black-2026-member-annual-usd', 'Black Friday · Membro anual', 'Black Friday · Member yearly', 'Black Friday · Miembro anual'],
    ['black-2026-patron-annual-usd', 'Black Friday · Patrono anual', 'Black Friday · Patron yearly', 'Black Friday · Patrono anual'],
    ['black-2026-patron-upgrade-usd', 'Black Friday · Upgrade Patrono', 'Black Friday · Patron upgrade', 'Black Friday · Upgrade Patrono'],
  ] as const)('names the USD Black Friday plan %s like its BRL twins', (planKey, pt, en, es) => {
    expect(labels(planKey)).toEqual([pt, en, es])
    expect(labels(planKey.replace(/-usd$/, '-card'))).toEqual([pt, en, es])
    expect(labels(planKey.replace(/-usd$/, '-pix'))).toEqual([pt, en, es])
  })

  it('covers every product id the apps register', () => {
    const productIds = [...Object.values(nativeStoreProducts.apple), ...Object.values(nativeStoreProducts.google)]
    expect(productIds.sort()).toEqual(storeProducts.map(([planKey]) => planKey).sort())
  })

  it.each([
    ['ios_member_weekly', 'App Store'],
    ['ios_', 'App Store'],
    // Google Play sells no Patrono.
    ['play_patron_monthly', 'Google Play'],
    ['play_member_annual_v2', 'Google Play'],
  ])('names an unknown store product %s only by its store', (planKey, store) => {
    expect(labels(planKey)).toEqual([store, store, store])
  })

  it('keeps the key of any other unknown plan and a dash for a missing one', () => {
    expect(labels('plan-from-the-future')).toEqual(['plan-from-the-future', 'plan-from-the-future', 'plan-from-the-future'])
    expect(labels(null)).toEqual(['—', '—', '—'])
    expect(labels('')).toEqual(['—', '—', '—'])
  })
})
