// @vitest-environment jsdom
import './dom-setup'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ native: vi.fn(), nativeExperience: vi.fn(() => false), invoke: vi.fn(), nativeCheckout: vi.fn() }))
vi.mock('../src/native', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/native')>(),
  nativeStoreProvider: mocks.native,
  isNativeExperience: mocks.nativeExperience,
}))
vi.mock('../src/nativeBilling', () => ({ nativeBillingConfigured: () => true, startNativeCheckout: mocks.nativeCheckout, manageNativeSubscription: vi.fn() }))
vi.mock('../src/referrals', () => ({ claimPendingReferral: vi.fn(async () => undefined) }))
vi.mock('../src/emailAttribution', () => ({ recordEmailFunnelEvent: vi.fn(async () => undefined) }))
vi.mock('../src/lib/supabase', () => ({ cloudEnabled: true, getSupabase: vi.fn(async () => ({
  auth: { getSession: async () => ({ data: { session: { user: { id: 'payer' } } } }) },
  functions: { invoke: mocks.invoke },
})) }))

beforeEach(() => {
  vi.resetModules()
  mocks.native.mockReturnValue(null)
  mocks.nativeExperience.mockReturnValue(false)
  mocks.invoke.mockReset().mockResolvedValue({ data: { url: 'https://38zero.com.br/' }, error: null })
  mocks.nativeCheckout.mockReset()
  vi.stubEnv('VITE_ASAAS_ENABLED', '1')
  vi.stubEnv('VITE_ABACATEPAY_ENABLED', '')
  vi.stubEnv('VITE_WOOVI_ENABLED', '1')
  vi.stubEnv('VITE_STRIPE_PRICE_USD', 'price_usd')
  vi.stubEnv('VITE_STRIPE_PRICE_BRL', 'price_brl')
  vi.stubEnv('VITE_STRIPE_PATRON_PRICE_USD', 'patron_usd')
  vi.stubGlobal('location', { hostname: '38zero.com.br', origin: 'https://38zero.com.br', href: 'https://38zero.com.br/' })
})
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.useRealTimers() })

async function resolveCountry(country: string | null) {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ country }))))
  const region = await import('../src/billingRegion')
  await region.initializeBillingRegion()
  return region
}

describe('web billing by visitor country', () => {
  for (const hostname of ['38zero.com.br', '38nil.fun', '8nil.fun']) {
    it.each(['BR', 'US', 'PT'])(`${hostname} prices and checks out for %s`, async (country) => {
      vi.stubGlobal('location', { hostname, origin: `https://${hostname}`, href: `https://${hostname}/` })
      await resolveCountry(country)
      const billing = await import('../src/billing')
      // The country picks the currency on every hostname; the period is said in the language.
      const { setLang } = await import('../src/i18n')
      setLang('pt')
      expect(billing.priceLabel()).toBe(country === 'BR' ? 'R$10/mês' : 'US$5/mês')
      expect(billing.patronPriceLabel()).toBe(country === 'BR' ? 'R$30/mês' : 'US$15/mês')
      expect(billing.pixAvailable()).toBe(country === 'BR')
      expect(billing.annualBillingAvailable()).toBe(country === 'BR')
      expect(billing.checkoutProvider('card')).toBe(country === 'BR' ? 'asaas' : 'stripe')
      expect(await billing.startCheckout('card')).toEqual({ ok: true })
      expect(mocks.invoke).toHaveBeenCalledWith(country === 'BR' ? 'asaas-checkout' : 'create-checkout', {
        body: { plan: 'card', origin: `https://${hostname}`, billingCountry: country, ...(country === 'BR' ? {} : { price: 'price_usd' }) },
      })
    })
  }

  // The currency follows the country that pays and the period follows the language: "US$5/mo" on a
  // Portuguese screen and "R$10/mês" on an English one were one price said in two languages.
  describe('the period of a price follows the language, the currency follows the country', () => {
    // [monthly, yearly, Patrono]. English keeps the short "/mo" after a dollar price
    // (`dollarPricePeriodLabel`): "US$5/month" wraps five tight places of the site.
    const LABELS = {
      BR: {
        pt: ['R$10/mês', 'R$90/ano', 'R$30/mês'],
        en: ['R$10/month', 'R$90/year', 'R$30/month'],
        es: ['R$10/mes', 'R$90/año', 'R$30/mes'],
      },
      US: {
        pt: ['US$5/mês', 'US$45/ano', 'US$15/mês'],
        en: ['US$5/mo', 'US$45/year', 'US$15/mo'],
        es: ['US$5/mes', 'US$45/año', 'US$15/mes'],
      },
    } as const
    const WORDS = {
      pt: { month: 'mês', year: 'ano', member: 'Membro', patron: 'Patrono', card: 'Cartão', monthly: 'Mensal', yearly: 'Anual', pix: 'PIX Automático', store: 'preço da loja' },
      en: { month: 'month', year: 'year', member: 'Member', patron: 'Patron', card: 'Card', monthly: 'Monthly', yearly: 'Yearly', pix: 'Automatic PIX', store: 'store price' },
      es: { month: 'mes', year: 'año', member: 'Miembro', patron: 'Patrono', card: 'Tarjeta', monthly: 'Mensual', yearly: 'Anual', pix: 'PIX Automático', store: 'precio de tienda' },
    } as const
    const cases = (['BR', 'US'] as const).flatMap((country) => (['pt', 'en', 'es'] as const).map((lang) => ({ country, lang })))

    it.each(cases)('$country billing read in $lang', async ({ country, lang }) => {
      await resolveCountry(country)
      const { setLang } = await import('../src/i18n')
      setLang(lang)
      const billing = await import('../src/billing')
      const words = WORDS[lang]
      const [monthly, yearly, patron] = LABELS[country][lang]
      const parts = (label: string) => ({ amount: label.split('/')[0], period: label.split('/')[1] })

      expect(billing.priceLabel()).toBe(monthly)
      expect(billing.priceLabel('monthly')).toBe(monthly)
      expect(billing.priceLabel('annual')).toBe(yearly)
      expect(billing.patronPriceLabel()).toBe(patron)
      // The two parts a large amount and a small period are printed from.
      expect(billing.priceLabelParts()).toEqual(parts(monthly))
      expect(billing.priceLabelParts('monthly')).toEqual(parts(monthly))
      expect(billing.priceLabelParts('annual')).toEqual(parts(yearly))
      expect(parts(monthly).amount).toBe(country === 'BR' ? 'R$10' : 'US$5')
      expect(parts(yearly).amount).toBe(country === 'BR' ? 'R$90' : 'US$45')
      // The lines built on those labels.
      expect(billing.membershipTiersPriceLine()).toBe(`${words.member} ${monthly} · ${words.patron} ${patron}`)
      expect(billing.checkoutIntentLabel({ method: 'card', cycle: 'monthly' })).toBe(`${words.card} · ${words.monthly} · ${monthly}`)
      expect(billing.checkoutIntentLabel({ method: 'card', cycle: 'annual' })).toBe(`${words.card} · ${words.yearly} · ${yearly}`)
      // PIX Automático is charged in reais wherever it is named.
      expect(billing.pixRecurringPriceLabel()).toBe(`R$10/${words.month}`)
      expect(billing.checkoutIntentLabel({ method: 'pix-recurring', cycle: 'monthly' })).toBe(`${words.pix} · R$10/${words.month}`)
    })

    // The store sets the price per account: until it answers there is no price, and a "store price"
    // placeholder read as one (#336 QA: "Yearly · store price/year" on the sign-in sheet).
    it.each(['pt', 'en', 'es'] as const)('prints no placeholder price in the apps in %s', async (lang) => {
      mocks.native.mockReturnValue('apple')
      const { initializeBillingRegion } = await import('../src/billingRegion')
      await initializeBillingRegion()
      const { setLang } = await import('../src/i18n')
      setLang(lang)
      const billing = await import('../src/billing')
      const words = WORDS[lang]
      expect(billing.priceLabel()).toBe('')
      expect(billing.priceLabel('annual')).toBe('')
      expect(billing.patronPriceLabel()).toBe('')
      expect(billing.priceLabelParts('annual')).toEqual({ amount: '', period: '' })
      expect(billing.membershipTiersPriceLine()).toBe(`${words.member} · ${words.patron}`)
    })

    // The sign-in sheet of a purchase picked signed out prints this line. In the apps the store
    // charges, so the line names no way to pay: it read "Cartão · Anual · preço da loja/ano".
    const APP_CASES = (['apple', 'google'] as const).flatMap((store) => (['pt', 'en', 'es'] as const).map((lang) => ({ store, lang })))
    const PAYMENT_WORDS = /cart[ãa]o|\bcard\b|tarjeta|pix|R\$|US\$/i

    it.each(APP_CASES)('names no way to pay on the purchase line of the $store app in $lang', async ({ store, lang }) => {
      mocks.native.mockReturnValue(store)
      const { initializeBillingRegion } = await import('../src/billingRegion')
      await initializeBillingRegion()
      const { setLang } = await import('../src/i18n')
      setLang(lang)
      const billing = await import('../src/billing')
      const words = WORDS[lang]
      const monthly = words.monthly
      const yearly = words.yearly

      expect(billing.checkoutIntentLabel({ method: 'card', cycle: 'monthly' })).toBe(monthly)
      expect(billing.checkoutIntentLabel({ method: 'card', cycle: 'annual' })).toBe(yearly)
      // The store plans carry `card` today. Any other method reads the same in the apps: no PIX
      // word and no website price may come from the method of an intent.
      for (const method of ['card', 'pix', 'pix-recurring'] as const) {
        for (const cycle of ['monthly', 'annual'] as const) {
          const label = billing.checkoutIntentLabel({ method, cycle })
          expect(label).toBe(cycle === 'annual' ? yearly : monthly)
          expect(label).not.toMatch(PAYMENT_WORDS)
          expect(label).not.toContain(words.store)
        }
      }
      // With the price the store returned, the line names it after the period, as the store wrote it.
      expect(billing.checkoutIntentLabel({ method: 'card', cycle: 'annual' }, `R$119,90/${words.year}`))
        .toBe(`${words.yearly} · R$119,90/${words.year}`)
      expect(billing.checkoutIntentLabel({ method: 'pix', cycle: 'monthly' }, `R$14,90/${words.month}`))
        .toBe(`${words.monthly} · R$14,90/${words.month}`)
    })

    it.each(['pt', 'en', 'es'] as const)('keeps the way to pay on the purchase line of the website in %s', async (lang) => {
      await resolveCountry('BR')
      const { setLang } = await import('../src/i18n')
      setLang(lang)
      const billing = await import('../src/billing')
      const words = WORDS[lang]
      const once = { pt: 'PIX avulso · R$12 · 30 dias · sem renovação', en: 'One-time PIX · R$12 · 30 days · no renewal', es: 'PIX único · R$12 · 30 días · sin renovación' }[lang]

      expect(billing.checkoutIntentLabel({ method: 'card', cycle: 'monthly' })).toBe(`${words.card} · ${words.monthly} · R$10/${words.month}`)
      expect(billing.checkoutIntentLabel({ method: 'card', cycle: 'annual' })).toBe(`${words.card} · ${words.yearly} · R$90/${words.year}`)
      expect(billing.checkoutIntentLabel({ method: 'pix', cycle: 'monthly' })).toBe(once)
      expect(billing.checkoutIntentLabel({ method: 'pix-recurring', cycle: 'monthly' })).toBe(`${words.pix} · R$10/${words.month}`)
    })

    it('changes no amount and no currency: the checkout sends what it sent', async () => {
      for (const lang of ['pt', 'en', 'es'] as const) {
        for (const country of ['BR', 'US'] as const) {
          vi.resetModules()
          mocks.invoke.mockClear()
          await resolveCountry(country)
          const { setLang } = await import('../src/i18n')
          setLang(lang)
          const billing = await import('../src/billing')
          expect(await billing.startCheckout('card')).toEqual({ ok: true })
          expect(mocks.invoke).toHaveBeenCalledWith(country === 'BR' ? 'asaas-checkout' : 'create-checkout', {
            body: { plan: 'card', origin: 'https://38zero.com.br', billingCountry: country, ...(country === 'BR' ? {} : { price: 'price_usd' }) },
          })
        }
      }
    })
  })

  it('sends the USD patron price on the Brazilian hostname', async () => {
    await resolveCountry('US')
    const { startCheckout } = await import('../src/billing')
    await startCheckout('patron-card')
    expect(mocks.invoke).toHaveBeenCalledWith('create-checkout', { body: { plan: 'patron-card', origin: location.origin, billingCountry: 'US', price: 'patron_usd' } })
  })
  it.each(['pix', 'gift-pix', 'card-annual', 'lifetime-patron'] as const)('does not convert a stale %s selection into a monthly subscription', async (plan) => {
    await resolveCountry('US')
    const { startCheckout } = await import('../src/billing')
    expect((await startCheckout(plan)).ok).toBe(false)
    expect(mocks.invoke).not.toHaveBeenCalled()
  })
  it.each([
    'black-2026-member-annual-card',
    'black-2026-patron-annual-card',
    'black-2026-patron-upgrade-card',
    'patron-card-annual',
  ] as const)('sends the Brazilian web plan %s to Asaas, which prices it on the server', async (plan) => {
    await resolveCountry('BR')
    const { startCheckout } = await import('../src/billing')
    expect(await startCheckout(plan)).toEqual({ ok: true })
    expect(mocks.invoke).toHaveBeenCalledWith('asaas-checkout', { body: { plan, origin: location.origin, billingCountry: 'BR' } })
  })
  it.each(['black-2026-member-annual-card', 'black-2026-patron-annual-pix', 'patron-card-annual', 'patron-pix-annual'] as const)(
    'never sells the Brazilian web plan %s outside Brazil or on a store build',
    async (plan) => {
      await resolveCountry('US')
      const outside = await import('../src/billing')
      expect(await outside.startCheckout(plan)).toMatchObject({ ok: false })
      vi.resetModules()
      mocks.native.mockReturnValue('apple')
      await resolveCountry('BR')
      const store = await import('../src/billing')
      expect(await store.startCheckout(plan)).toMatchObject({ ok: false })
      expect(mocks.invoke).not.toHaveBeenCalled()
    },
  )
  it('never sends a Black Friday card plan to Stripe when the Asaas rail is off', async () => {
    vi.stubEnv('VITE_ASAAS_ENABLED', '')
    await resolveCountry('BR')
    const { startCheckout } = await import('../src/billing')
    expect(await startCheckout('black-2026-member-annual-card')).toMatchObject({ ok: false })
    expect(mocks.invoke).not.toHaveBeenCalled()
  })
  it('explains a closed Black Friday window in the player language', async () => {
    await resolveCountry('BR')
    mocks.invoke.mockResolvedValue({ data: null, error: { context: new Response(JSON.stringify({ error: 'billing-promo-closed' }), { status: 409 }) } })
    const { startCheckout } = await import('../src/billing')
    const result = await startCheckout('black-2026-patron-annual-card')
    expect(result.ok).toBe(false)
    expect(result.error).not.toBe('billing-promo-closed')
    expect(result.error).toMatch(/Black Friday|encerr|esgot/i)
  })
  it.each([
    ['pt', /^Você já aproveitou essa oferta da Black Friday nesta conta\./],
    ['en', /^You already took this Black Friday offer on this account\./],
    ['es', /^Ya aprovechaste esta oferta de Black Friday en esta cuenta\./],
  ] as const)('tells an account that already used an offer the same thing on the card and on the Pix (%s, QA 11/11)', async (lang, expected) => {
    await resolveCountry('BR')
    const { setLang } = await import('../src/i18n')
    setLang(lang)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      // asaas-checkout and woovi-checkout both answer 409 with the same code (0178 checks the purchase first).
      mocks.invoke.mockImplementation(async () => ({
        data: null, error: { context: new Response(JSON.stringify({ error: 'billing-promo-already-used' }), { status: 409 }) },
      }))
      const { startCheckout } = await import('../src/billing')
      const { createWooviCheckout } = await import('../src/wooviBilling')
      const card = await startCheckout('black-2026-member-annual-card')
      const pix = await createWooviCheckout({ plan: 'black-2026-member-annual-pix', attemptId: '00000000-0000-4000-8000-0000000000aa' })
      expect(mocks.invoke.mock.calls.map(([name]) => name)).toEqual(['asaas-checkout', 'woovi-checkout'])
      expect(card.ok).toBe(false)
      expect(card.error).toMatch(expected)
      // The same words. The Pix failure also carries the server's code, for the checkout screen.
      expect(pix).toEqual({ ok: false, code: 'billing-promo-already-used', error: card.error })
    } finally {
      localStorage.removeItem('38-0:lang')
      vi.mocked(console.error).mockRestore()
    }
  })
  it('blocks new PIX but preserves status recovery outside Brazil', async () => {
    await resolveCountry('US')
    const { createWooviCheckout, getWooviCheckoutStatus } = await import('../src/wooviBilling')
    expect((await createWooviCheckout({ plan: 'pix', attemptId: 'pending' })).ok).toBe(false)
    expect(mocks.invoke).not.toHaveBeenCalled()
    mocks.invoke.mockResolvedValue({ data: { ok: true, status: 'paid' }, error: null })
    const status = await getWooviCheckoutStatus('pending')
    expect(status.ok && status.paid).toBe(true)
    expect(mocks.invoke).toHaveBeenCalledWith('woovi-status', { body: { attemptId: 'pending' } })
  })
  it('retries an unknown country and requires review before creating checkout', async () => {
    const region = await resolveCountry(null)
    const { startCheckout, priceLabel } = await import('../src/billing')
    expect((await startCheckout()).ok).toBe(false)
    expect(mocks.invoke).not.toHaveBeenCalled()
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"country":"BR"}')))
    const result = await startCheckout()
    expect(result.ok).toBe(false)
    expect(region.billingCountry()).toBe('BR')
    expect(priceLabel()).toBe('R$10/mês')
    expect(mocks.invoke).not.toHaveBeenCalled()
    expect((await startCheckout()).ok).toBe(true)
  })
  it('shares one lookup and does not poll Supabase for geography', async () => {
    const fetchMock = vi.fn(async () => new Response('{"country":"US"}'))
    vi.stubGlobal('fetch', fetchMock)
    const { initializeBillingRegion } = await import('../src/billingRegion')
    await Promise.all([initializeBillingRegion(), initializeBillingRegion()])
    await initializeBillingRegion()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock).toHaveBeenCalledWith('/api/billing-region', expect.objectContaining({ cache: 'no-store' }))
    expect(mocks.invoke).not.toHaveBeenCalled()
  })
  it.each(['BR', 'US'])('never starts web checkout in a native build without a store (%s)', async (country) => {
    mocks.nativeExperience.mockReturnValue(true)
    await resolveCountry(country)
    const billing = await import('../src/billing')
    const result = await billing.startCheckout('card')
    expect(mocks.invoke).not.toHaveBeenCalled()
    expect(result.ok).toBe(false)
    expect(billing.billingConfigured()).toBe(false)
    expect(billing.wooviPixAvailable()).toBe(false)
    expect(billing.patronCardAvailable()).toBe(false)
    expect(billing.priceLabel()).toBe('')
    expect(billing.checkoutProvider('pix')).toBe('unavailable')
  })
  it.each(['apple', 'google'])('leaves %s currency under store control', async (store) => {
    mocks.native.mockReturnValue(store)
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const { initializeBillingRegion } = await import('../src/billingRegion')
    await initializeBillingRegion()
    const billing = await import('../src/billing')
    expect(fetchMock).not.toHaveBeenCalled()
    expect(billing.checkoutProvider('card')).toBe(store)
    expect(billing.priceLabel()).toBe('')
    expect(billing.pixAvailable()).toBe(false)
  })
  it('ends a failed lookup after the timeout without blocking the game', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('fetch', vi.fn((_url, init: RequestInit) => new Promise((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => reject(new Error('aborted')))
    })))
    const region = await import('../src/billingRegion')
    const pending = region.initializeBillingRegion()
    await vi.advanceTimersByTimeAsync(2500)
    await pending
    expect(region.billingCountry()).toBeNull()
  })
})

// Black Friday in US dollars: the same server window, sold outside Brazil by card on Stripe. The
// client names the plan only; create-checkout resolves the Stripe price and the first-period discount.
describe('Black Friday in US dollars on Stripe', () => {
  const USD_PLANS = ['black-2026-member-annual-usd', 'black-2026-patron-annual-usd', 'black-2026-patron-upgrade-usd'] as const
  const BRL_PLANS = [
    'black-2026-member-annual-card', 'black-2026-member-annual-pix',
    'black-2026-patron-annual-card', 'black-2026-patron-annual-pix',
    'black-2026-patron-upgrade-card', 'black-2026-patron-upgrade-pix',
  ] as const
  const notEligible = 'This offer is not available for your account. Check My subscription.'
  const refusal = (code: string, status = 409) => ({
    data: null,
    error: { message: 'Edge Function returned a non-2xx status code', context: new Response(JSON.stringify({ error: code }), { status }) },
  })
  async function english() {
    const { setLang } = await import('../src/i18n')
    setLang('en')
  }
  afterEach(() => localStorage.removeItem('38-0:lang'))

  for (const hostname of ['38nil.fun', '38zero.com.br']) {
    it.each(USD_PLANS)(`opens %s on Stripe for a visitor outside Brazil on ${hostname}, by plan key and with no price id`, async (plan) => {
      vi.stubGlobal('location', { hostname, origin: `https://${hostname}`, href: `https://${hostname}/` })
      // The offers do not depend on the monthly price ids of the bundle.
      vi.stubEnv('VITE_STRIPE_PRICE_USD', '')
      vi.stubEnv('VITE_STRIPE_PATRON_PRICE_USD', '')
      await resolveCountry('US')
      const billing = await import('../src/billing')
      expect(billing.stripeCardOffersAvailable()).toBe(true)
      expect(billing.checkoutProvider(plan)).toBe('stripe')
      expect(await billing.startCheckout(plan)).toEqual({ ok: true })
      expect(mocks.invoke).toHaveBeenCalledTimes(1)
      const [name, options] = mocks.invoke.mock.calls[0] as [string, { body: Record<string, unknown> }]
      expect(name).toBe('create-checkout')
      expect(options.body).toStrictEqual({ plan, origin: `https://${hostname}`, billingCountry: 'US' })
      expect(Object.keys(options.body)).not.toContain('price')
      // Redirected like any other Stripe plan.
      expect(location.href).toBe('https://38zero.com.br/')
    })
  }

  it('reports the two years as yearly card plans and the upgrade as a monthly one', async () => {
    const { checkoutIntentForPlan } = await import('../src/billing')
    expect(USD_PLANS.map(checkoutIntentForPlan)).toEqual([
      { method: 'card', cycle: 'annual' },
      { method: 'card', cycle: 'annual' },
      { method: 'card', cycle: 'monthly' },
    ])
  })

  it('tracks the checkout as a Stripe card checkout of the right cycle', async () => {
    const gtag = vi.fn()
    vi.stubGlobal('gtag', gtag)
    await resolveCountry('PT')
    const { startCheckout } = await import('../src/billing')
    expect(await startCheckout('black-2026-patron-annual-usd')).toEqual({ ok: true })
    expect(gtag).toHaveBeenCalledWith('event', 'checkout_started', expect.objectContaining({ provider: 'stripe', cycle: 'annual', method: 'card' }))
    // A dollar offer is not in the plan catalog: its tier is read from the key.
    expect(gtag).toHaveBeenCalledWith('event', 'checkout_started', expect.objectContaining({ plan: 'black-2026-patron-annual-usd', tier: 'patron' }))
    expect(await startCheckout('black-2026-member-annual-usd')).toEqual({ ok: true })
    expect(gtag).toHaveBeenLastCalledWith('event', 'checkout_started', expect.objectContaining({ plan: 'black-2026-member-annual-usd', tier: 'member' }))
  })

  it.each(USD_PLANS)('never starts %s for a visitor in Brazil, on either card rail', async (plan) => {
    await english()
    await resolveCountry('BR')
    const asaas = await import('../src/billing')
    expect(asaas.stripeCardOffersAvailable()).toBe(false)
    expect(await asaas.startCheckout(plan)).toEqual({ ok: false, error: notEligible })
    // Even when Stripe is the Brazilian card rail (Asaas off), the USD price is not for Brazil.
    vi.resetModules()
    vi.stubEnv('VITE_ASAAS_ENABLED', '')
    await english()
    await resolveCountry('BR')
    const stripe = await import('../src/billing')
    expect(stripe.checkoutProvider('card')).toBe('stripe')
    expect(stripe.stripeCardOffersAvailable()).toBe(false)
    expect(await stripe.startCheckout(plan)).toEqual({ ok: false, error: notEligible })
    expect(mocks.invoke).not.toHaveBeenCalled()
  })

  it.each(BRL_PLANS)('never starts the BRL plan %s outside Brazil while the USD offers sell there', async (plan) => {
    await english()
    await resolveCountry('US')
    const billing = await import('../src/billing')
    expect(billing.stripeCardOffersAvailable()).toBe(true)
    expect(await billing.startCheckout(plan)).toEqual({ ok: false, error: notEligible })
    expect(mocks.invoke).not.toHaveBeenCalled()
  })

  it.each(['apple', 'google'])('refuses every USD plan in a %s build, without opening a store product', async (store) => {
    await english()
    mocks.native.mockReturnValue(store)
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    await resolveCountry('US')
    const billing = await import('../src/billing')
    expect(billing.stripeCardOffersAvailable()).toBe(false)
    for (const plan of USD_PLANS) expect(await billing.startCheckout(plan), plan).toEqual({ ok: false, error: notEligible })
    expect(mocks.invoke).not.toHaveBeenCalled()
    expect(mocks.nativeCheckout).not.toHaveBeenCalled()
    vi.mocked(console.warn).mockRestore()
  })

  it('sells nothing in USD while the country is unknown: a failed lookup, or one that never ran', async () => {
    vi.stubGlobal('location', { hostname: '38nil.fun', origin: 'https://38nil.fun', href: 'https://38nil.fun/' })
    // The region lookup never ran (a legacy client): the host alone does not prove the country.
    const legacy = await import('../src/billing')
    expect(legacy.checkoutProvider('card')).toBe('stripe')
    expect(legacy.stripeCardOffersAvailable()).toBe(false)
    expect(await legacy.startCheckout('black-2026-member-annual-usd')).toMatchObject({ ok: false })
    vi.resetModules()
    await resolveCountry(null)
    const failed = await import('../src/billing')
    expect(failed.stripeCardOffersAvailable()).toBe(false)
    expect(await failed.startCheckout('black-2026-member-annual-usd')).toMatchObject({ ok: false })
    expect(mocks.invoke).not.toHaveBeenCalled()
  })

  it.each([
    'billing-plan-not-eligible', 'billing-promo-closed', 'billing-promo-sold-out', 'billing-promo-already-used',
    'billing-promo-pending', 'billing-promo-misconfigured', 'billing-offer-check-failed',
  ])('explains the server refusal %s like the Brazilian offers do', async (code) => {
    for (const lang of ['pt', 'en', 'es'] as const) {
      vi.resetModules()
      const { setLang } = await import('../src/i18n')
      setLang(lang)
      await resolveCountry('US')
      vi.spyOn(console, 'error').mockImplementation(() => {})
      mocks.invoke.mockResolvedValue(refusal(code))
      const { startCheckout } = await import('../src/billing')
      const { isOfferErrorCode, offerErrorMessage } = await import('../src/offerErrors')
      const result = await startCheckout('black-2026-member-annual-usd')
      expect(isOfferErrorCode(code)).toBe(true)
      expect(result).toEqual({ ok: false, error: offerErrorMessage(code) })
      // A sentence in the player's language, never the code.
      expect(result.error).not.toBe(code)
      expect(result.error).toMatch(/\s/)
      vi.mocked(console.error).mockRestore()
    }
  })

  it('keeps the code of the store subscription refusal, and passes an unknown answer through', async () => {
    await english()
    await resolveCountry('US')
    vi.spyOn(console, 'error').mockImplementation(() => {})
    mocks.invoke.mockResolvedValue(refusal('billing-store-subscription-active'))
    const { startCheckout } = await import('../src/billing')
    expect(await startCheckout('black-2026-patron-upgrade-usd')).toEqual({
      ok: false,
      error: 'Your subscription is managed by the App Store / Google Play. To change your plan, use the app.',
      code: 'billing-store-subscription-active',
    })
    mocks.invoke.mockResolvedValue(refusal('invalid-plan', 400))
    expect(await startCheckout('black-2026-patron-upgrade-usd')).toEqual({ ok: false, error: 'invalid-plan' })
    // A success answer without a URL is not a checkout.
    mocks.invoke.mockResolvedValue({ data: {}, error: null })
    expect(await startCheckout('black-2026-patron-upgrade-usd')).toEqual({ ok: false, error: 'no-checkout-url' })
    vi.mocked(console.error).mockRestore()
  })

  it('leaves the monthly Stripe plans as they were: a price id, and no offer text on their errors', async () => {
    await resolveCountry('US')
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { startCheckout } = await import('../src/billing')
    expect(await startCheckout('patron-card')).toEqual({ ok: true })
    expect(mocks.invoke).toHaveBeenLastCalledWith('create-checkout', { body: { plan: 'patron-card', origin: location.origin, billingCountry: 'US', price: 'patron_usd' } })
    mocks.invoke.mockResolvedValue(refusal('billing-plan-not-eligible'))
    expect(await startCheckout('card')).toEqual({ ok: false, error: 'billing-plan-not-eligible' })
    vi.mocked(console.error).mockRestore()
  })
})
