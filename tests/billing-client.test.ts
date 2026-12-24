// @vitest-environment jsdom
import './dom-setup'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const supabaseMocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  invoke: vi.fn(),
  rpc: vi.fn(),
}))

vi.mock('../src/lib/supabase', () => ({
  cloudEnabled: true,
  getSupabase: vi.fn(async () => ({
    auth: { getSession: supabaseMocks.getSession },
    functions: { invoke: supabaseMocks.invoke },
    rpc: supabaseMocks.rpc,
  })),
}))

vi.mock('../src/native', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/native')>(),
  nativeStoreProvider: () => null,
}))

vi.mock('../src/nativeBilling', () => ({
  manageNativeSubscription: vi.fn(async () => ({ ok: true })),
  nativeBillingConfigured: () => false,
  startNativeCheckout: vi.fn(async () => ({ ok: true })),
}))

beforeEach(() => {
  vi.resetModules()
  vi.stubEnv('VITE_STRIPE_PRICE_USD', 'price_usd')
  vi.stubEnv('VITE_STRIPE_PRICE_BRL', 'price_brl')
  vi.stubEnv('VITE_ASAAS_ENABLED', '')
  vi.stubEnv('VITE_ABACATEPAY_ENABLED', '')
  localStorage.clear()
  supabaseMocks.getSession.mockReset()
  supabaseMocks.invoke.mockReset()
  supabaseMocks.rpc.mockReset()
  delete (window as unknown as { gtag?: unknown }).gtag
})

describe('client billing analytics', () => {
  it('starts independent gift checkouts when the payer changes recipient', async () => {
    vi.stubEnv('VITE_WOOVI_ENABLED', '1')
    supabaseMocks.getSession.mockResolvedValue({ data: { session: { user: { id: 'gift-payer' } } } })
    const { startCheckout } = await import('../src/billing')
    const original = await startCheckout('gift-pix', { recipient: 'app-review' })
    const next = await startCheckout('gift-pix', { recipient: 'sh3ik' })
    const resumed = await startCheckout('gift-pix', { recipient: 'sh3ik' })
    expect(original.ok && next.ok && resumed.ok).toBe(true)
    expect(original.inline?.recipient).toBe('app-review')
    expect(next.inline?.recipient).toBe('sh3ik')
    expect(next.inline?.attemptId).toBeTruthy()
    expect(next.inline?.attemptId).not.toBe(original.inline?.attemptId)
    expect(resumed.inline?.attemptId).toBe(next.inline?.attemptId)
  })

  it('keeps monthly card at R$10 and prices the one-off monthly PIX option at R$12', async () => {
    vi.stubEnv('VITE_ASAAS_ENABLED', '1')

    const { pixPriceLabel, priceLabel } = await import('../src/billing')
    const { setLang } = await import('../src/i18n')
    setLang('pt')

    expect(priceLabel('monthly')).toBe('R$10/mês')
    expect(pixPriceLabel('monthly')).toBe('R$12')
    expect(priceLabel('annual')).toBe('R$90/ano')
    expect(pixPriceLabel('annual')).toBe('R$90')
  })

  it('tracks checkout_started with provider, cycle, method, plan and tier after checkout creation', async () => {
    const gtag = vi.fn()
    ;(window as unknown as { gtag?: typeof gtag }).gtag = gtag
    supabaseMocks.getSession.mockResolvedValue({ data: { session: { user: { id: 'user-1' } } } })
    supabaseMocks.invoke.mockResolvedValue({ data: { url: location.href }, error: null })

    const { startCheckout } = await import('../src/billing')
    await expect(startCheckout('card-annual')).resolves.toEqual({ ok: true })

    expect(supabaseMocks.invoke).toHaveBeenCalledWith('create-checkout', {
      body: { price: 'price_usd', origin: location.origin, plan: 'card-annual' },
    })
    expect(gtag).toHaveBeenCalledWith('event', 'checkout_started', expect.objectContaining({
      provider: 'stripe',
      cycle: 'annual',
      method: 'card',
      plan: 'card-annual',
      tier: 'member',
    }))
  })

  // Without the plan and the tier a funnel cannot tell a Patrono checkout from a Membro one.
  it('says which plan and which tier each checkout opened with, on the PIX screen too', async () => {
    vi.stubEnv('VITE_WOOVI_ENABLED', '1')
    vi.stubEnv('VITE_WOOVI_RECURRING_ENABLED', '1')
    const gtag = vi.fn()
    ;(window as unknown as { gtag?: typeof gtag }).gtag = gtag
    supabaseMocks.getSession.mockResolvedValue({ data: { session: { user: { id: 'user-1' } } } })
    const { startCheckout } = await import('../src/billing')
    const started = () => gtag.mock.calls.filter(([, name]) => name === 'checkout_started')
      .map(([, , payload]) => ({ plan: payload.plan, tier: payload.tier, method: payload.method }))

    expect((await startCheckout('patron-pix')).inline?.plan).toBe('patron-pix')
    expect((await startCheckout('patron-pix-recurring')).inline?.plan).toBe('patron-pix-recurring')
    expect((await startCheckout('pix-recurring')).inline?.plan).toBe('pix-recurring')
    // The yearly PIX key opens the 30-day PIX on this rail: the event names the plan that opened.
    expect((await startCheckout('pix-annual')).inline?.plan).toBe('pix')
    // A gift of Patrono is a Patrono sale (`product` tells the gift apart in PostHog).
    expect((await startCheckout('gift-patron-pix', { recipient: 'sh3ik' })).inline?.plan).toBe('gift-patron-pix')

    expect(started()).toEqual([
      { plan: 'patron-pix', tier: 'patron', method: 'pix' },
      { plan: 'patron-pix-recurring', tier: 'patron', method: 'pix-recurring' },
      { plan: 'pix-recurring', tier: 'member', method: 'pix-recurring' },
      { plan: 'pix', tier: 'member', method: 'pix' },
      { plan: 'gift-patron-pix', tier: 'patron', method: 'pix' },
    ])
    expect(supabaseMocks.invoke).not.toHaveBeenCalled()
  })

  it('coalesces simultaneous pending-checkout reconciliation calls', async () => {
    supabaseMocks.getSession.mockResolvedValue({ data: { session: { user: { id: 'user-1' } } } })
    let finishReconcile: ((value: { data: { paid: boolean }; error: null }) => void) | undefined
    supabaseMocks.invoke.mockImplementation(() => new Promise((resolve) => {
      finishReconcile = resolve
    }))

    const { syncPendingAsaasCheckout } = await import('../src/billing')
    const first = syncPendingAsaasCheckout()
    const second = syncPendingAsaasCheckout()
    await vi.waitFor(() => expect(supabaseMocks.invoke).toHaveBeenCalledTimes(1))
    finishReconcile?.({ data: { paid: false }, error: null })

    await expect(Promise.all([first, second])).resolves.toEqual([
      { ok: true, paid: false },
      { ok: true, paid: false },
    ])
    expect(supabaseMocks.invoke).toHaveBeenCalledWith('asaas-reconcile', { body: {} })
  })

  it('backs pending-checkout recovery off across the existing one-minute window', async () => {
    const { pendingCheckoutRecoveryDelayMs } = await import('../src/billingRecovery')
    expect([1, 2, 3, 4, 5].map(pendingCheckoutRecoveryDelayMs)).toEqual([
      2_000, 4_000, 8_000, 16_000, 30_000,
    ])
  })
})

// 0184: asaas-checkout and create-checkout refuse every plan for the account itself while its App
// Store or Google Play subscription renews. Any plan, offer or not, then says where the plan changes.
describe('a card checkout refused next to a store subscription', () => {
  const storeNotes = [
    ['pt', 'Sua assinatura é gerenciada pela App Store / Google Play. Para mudar de plano, use o app.'],
    ['en', 'Your subscription is managed by the App Store / Google Play. To change your plan, use the app.'],
    ['es', 'Tu suscripción la gestiona App Store / Google Play. Para cambiar de plan, usa la app.'],
  ] as const
  const refused = () => ({
    data: null,
    error: {
      message: 'Edge Function returned a non-2xx status code',
      context: new Response(JSON.stringify({ error: 'billing-store-subscription-active' }), { status: 409 }),
    },
  })

  beforeEach(() => {
    supabaseMocks.getSession.mockResolvedValue({ data: { session: { user: { id: 'store-member' } } } })
    supabaseMocks.invoke.mockImplementation(async () => refused())
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  it.each(storeNotes)('says it for the Asaas card upgrade (%s)', async (lang, note) => {
    vi.stubEnv('VITE_ASAAS_ENABLED', '1')
    const { setLang } = await import('../src/i18n')
    setLang(lang)
    const { startCheckout } = await import('../src/billing')
    await expect(startCheckout('patron-card')).resolves.toEqual({ ok: false, error: note, code: 'billing-store-subscription-active' })
    expect(supabaseMocks.invoke).toHaveBeenCalledWith('asaas-checkout', expect.objectContaining({ body: expect.objectContaining({ plan: 'patron-card' }) }))
  })

  it('says it for a Stripe checkout too', async () => {
    const { setLang } = await import('../src/i18n')
    setLang('pt')
    const { startCheckout } = await import('../src/billing')
    await expect(startCheckout('card')).resolves.toEqual({ ok: false, error: storeNotes[0][1], code: 'billing-store-subscription-active' })
    expect(supabaseMocks.invoke).toHaveBeenCalledWith('create-checkout', expect.objectContaining({ body: expect.objectContaining({ plan: 'card' }) }))
  })

  // The card offers (Black Friday, the annual Patrono plan) answer with the store too: membership_card_offer
  // asks it before the offer rules, which would refuse a store account by its rail without saying why.
  it.each(['black-2026-member-annual-card', 'black-2026-patron-annual-card', 'black-2026-patron-upgrade-card', 'patron-card-annual'] as const)(
    'says it for the card offer %s',
    async (plan) => {
      vi.stubEnv('VITE_ASAAS_ENABLED', '1')
      const { setLang } = await import('../src/i18n')
      setLang('pt')
      const { startCheckout } = await import('../src/billing')
      await expect(startCheckout(plan)).resolves.toEqual({ ok: false, error: storeNotes[0][1], code: 'billing-store-subscription-active' })
      expect(supabaseMocks.invoke).toHaveBeenCalledWith('asaas-checkout', expect.objectContaining({ body: expect.objectContaining({ plan }) }))
    },
  )

  it('still passes any other provider message through unchanged', async () => {
    vi.stubEnv('VITE_ASAAS_ENABLED', '1')
    supabaseMocks.invoke.mockResolvedValue({ data: null, error: { message: 'Edge Function returned a non-2xx status code', context: new Response(JSON.stringify({ error: 'asaas-customer-failed' }), { status: 502 }) } })
    const { startCheckout } = await import('../src/billing')
    await expect(startCheckout('patron-card')).resolves.toEqual({ ok: false, error: 'asaas-customer-failed' })
  })
})

// asaas-checkout answers 409 `billing-card-checkout-pending` when the account has an open card checkout
// it could not close (payment on its way, webhook still to come, Asaas not answering the cancel). The
// site says so in the player's language for any plan, offer or not, and never shows the code.
describe('a card checkout refused while another card checkout of the account is open', () => {
  const CODE = 'billing-card-checkout-pending'
  const copy = {
    pt: 'Você já tem um pagamento no cartão em andamento. Aguarde alguns minutos antes de tentar de novo.',
    en: 'You already have a card payment in progress. Please wait a few minutes before trying again.',
    es: 'Ya tienes un pago con tarjeta en curso. Espera unos minutos antes de intentarlo de nuevo.',
  } as const
  const refusedWith = (code: string, status: number) => ({
    data: null,
    error: {
      message: 'Edge Function returned a non-2xx status code',
      context: new Response(JSON.stringify({ error: code }), { status }),
    },
  })

  beforeEach(() => {
    vi.stubEnv('VITE_ASAAS_ENABLED', '1')
    supabaseMocks.getSession.mockResolvedValue({ data: { session: { user: { id: 'card-buyer' } } } })
    supabaseMocks.invoke.mockImplementation(async () => refusedWith(CODE, 409))
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  it.each(['pt', 'en', 'es'] as const)('has its own text (%s)', async (lang) => {
    const { setLang } = await import('../src/i18n')
    setLang(lang)
    const { CARD_CHECKOUT_PENDING, offerErrorMessage } = await import('../src/offerErrors')
    expect(CARD_CHECKOUT_PENDING).toBe(CODE)
    expect(offerErrorMessage(CARD_CHECKOUT_PENDING)).toBe(copy[lang])
  })

  it('names the code asaas-checkout answers with', async () => {
    const server = await import('../supabase/functions/_shared/cardCheckouts')
    const { CARD_CHECKOUT_PENDING } = await import('../src/offerErrors')
    expect(CARD_CHECKOUT_PENDING).toBe(server.CARD_CHECKOUT_PENDING)
  })

  // `card` and `card-annual` are what the drawer's startPayment asks for; `patron-card` and the offers
  // come through buyPlan. None of the first three is an offer plan, which used to return the code as it came.
  const plans = ['card', 'card-annual', 'patron-card', 'patron-card-annual', 'black-2026-member-annual-card'] as const
  for (const plan of plans) {
    it.each(['pt', 'en', 'es'] as const)(`says to wait for ${plan}, with the code beside the text (%s)`, async (lang) => {
      const { setLang } = await import('../src/i18n')
      setLang(lang)
      const { startCheckout } = await import('../src/billing')
      const result = await startCheckout(plan, { payerStep: true })
      expect(result).toEqual({ ok: false, error: copy[lang], code: CODE })
      expect(result.error).not.toContain(CODE)
      expect(supabaseMocks.invoke).toHaveBeenCalledWith('asaas-checkout', expect.objectContaining({ body: expect.objectContaining({ plan }) }))
    })
  }

  it('leaves the other answers of a common plan as they were: the code as it came, no `code` field', async () => {
    const { setLang } = await import('../src/i18n')
    setLang('pt')
    const { startCheckout } = await import('../src/billing')
    for (const other of ['asaas-customer-failed', 'billing-promo-pending', 'billing-plan-not-eligible', 'active-subscription-exists']) {
      supabaseMocks.invoke.mockImplementation(async () => refusedWith(other, 409))
      await expect(startCheckout('card')).resolves.toEqual({ ok: false, error: other })
    }
  })
})

// Black Friday in US dollars (Stripe, outside Brazil): `membership_promo_status()` sends the USD price,
// the price it renews at and the account's USD answer next to the BRL columns of the same row.
describe('the promo status read', () => {
  const row = (extra: Record<string, unknown> = {}) => ({
    key: 'black-2026-member-annual', tier: 'member', amount_brl: 59, remaining: 999_000,
    starts_at: '2026-11-20T03:00:00Z', ends_at: '2026-11-28T02:59:59Z', active: true, eligible: true, ...extra,
  })

  it('maps the USD price, its renewal and the USD answer of each row', async () => {
    supabaseMocks.rpc.mockResolvedValue({
      data: [
        row({ amount_usd: 29, renewal_usd: 45, eligible_usd: false }),
        row({ key: 'black-2026-patron-upgrade', tier: 'patron', amount_brl: 15, eligible: null, amount_usd: 7, renewal_usd: 15, eligible_usd: null }),
      ],
      error: null,
    })
    const { fetchMembershipPromoStatus } = await import('../src/billing')
    expect(await fetchMembershipPromoStatus()).toEqual([
      {
        key: 'black-2026-member-annual', tier: 'member', amountBrl: 59, remaining: 999_000,
        startsAt: '2026-11-20T03:00:00Z', endsAt: '2026-11-28T02:59:59Z', active: true, eligible: true,
        amountUsd: 29, renewalUsd: 45, eligibleUsd: false,
      },
      {
        key: 'black-2026-patron-upgrade', tier: 'patron', amountBrl: 15, remaining: 999_000,
        startsAt: '2026-11-20T03:00:00Z', endsAt: '2026-11-28T02:59:59Z', active: true, eligible: null,
        amountUsd: 7, renewalUsd: 15, eligibleUsd: null,
      },
    ])
    expect(supabaseMocks.rpc).toHaveBeenCalledWith('membership_promo_status')
  })

  it('reads a row without the USD columns (an older server) or with a wrong type as not sold in USD', async () => {
    supabaseMocks.rpc.mockResolvedValue({
      data: [
        row(),
        row({ key: 'lifetime-member', amount_brl: 90, eligible: null, amount_usd: null, renewal_usd: null, eligible_usd: null }),
        row({ key: 'black-2026-patron-annual', tier: 'patron', amount_usd: '89', renewal_usd: '180', eligible_usd: 'true' }),
      ],
      error: null,
    })
    const { fetchMembershipPromoStatus } = await import('../src/billing')
    const rows = await fetchMembershipPromoStatus()
    expect(rows.map((entry) => [entry.key, entry.amountUsd, entry.renewalUsd, entry.eligibleUsd])).toEqual([
      ['black-2026-member-annual', null, null, null],
      ['lifetime-member', null, null, null],
      ['black-2026-patron-annual', null, null, null],
    ])
    // The BRL columns keep their meaning.
    expect(rows.map((entry) => [entry.amountBrl, entry.eligible])).toEqual([[59, true], [90, null], [59, true]])
  })
})

// Black Friday card offers on Asaas: the server creates the Asaas customer, which needs the payer's
// name and CPF/CNPJ. A caller that can show the payer form says so (`payerForm`), and sends the payer
// once the player filled it in. Only the asaas-checkout body carries either field.
describe('the card payer step of asaas-checkout', () => {
  const PLAN = 'black-2026-member-annual-card' as const
  const refusedWith = (code: string, status: number) => ({
    data: null,
    error: {
      message: 'Edge Function returned a non-2xx status code',
      context: new Response(JSON.stringify({ error: code }), { status }),
    },
  })
  const asaasBody = () => supabaseMocks.invoke.mock.calls.find(([name]) => name === 'asaas-checkout')?.[1]?.body

  beforeEach(() => {
    vi.stubEnv('VITE_ASAAS_ENABLED', '1')
    supabaseMocks.getSession.mockResolvedValue({ data: { session: { user: { id: 'payer-1' } } } })
    supabaseMocks.invoke.mockResolvedValue({ data: { url: location.href }, error: null })
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  it('keeps the body of a caller without the payer step as it was', async () => {
    const { startCheckout } = await import('../src/billing')
    await expect(startCheckout(PLAN)).resolves.toEqual({ ok: true })
    expect(asaasBody()).toEqual({ plan: PLAN, origin: location.origin })
  })

  it('adds payerForm only when the caller can show the payer form', async () => {
    const { startCheckout } = await import('../src/billing')
    await startCheckout(PLAN, { payerStep: true })
    expect(asaasBody()).toEqual({ plan: PLAN, origin: location.origin, payerForm: true })
    supabaseMocks.invoke.mockClear()
    await startCheckout(PLAN, { payerStep: false })
    expect(asaasBody()).toEqual({ plan: PLAN, origin: location.origin })
  })

  it('sends the payer with a digits-only CPF/CNPJ and a trimmed name', async () => {
    const { startCheckout } = await import('../src/billing')
    await startCheckout(PLAN, { payerStep: true, payer: { name: '  Maria da Silva ', cpfCnpj: '123.456.789-09' } })
    expect(asaasBody()).toEqual({
      plan: PLAN,
      origin: location.origin,
      payerForm: true,
      payer: { name: 'Maria da Silva', cpfCnpj: '12345678909' },
    })
    supabaseMocks.invoke.mockClear()
    await startCheckout('black-2026-patron-upgrade-card', { payer: { name: 'Clube Ltda', cpfCnpj: '12.345.678/0001-95' } })
    expect(asaasBody()).toEqual({
      plan: 'black-2026-patron-upgrade-card',
      origin: location.origin,
      payer: { name: 'Clube Ltda', cpfCnpj: '12345678000195' },
    })
  })

  it('never sends payerForm or the payer to another provider', async () => {
    vi.stubEnv('VITE_ASAAS_ENABLED', '')
    const { startCheckout } = await import('../src/billing')
    await startCheckout('card', { payerStep: true, payer: { name: 'Maria', cpfCnpj: '12345678909' } })
    expect(supabaseMocks.invoke).toHaveBeenCalledWith('create-checkout', {
      body: { price: 'price_usd', origin: location.origin, plan: 'card' },
    })
    supabaseMocks.invoke.mockClear()
    vi.stubEnv('VITE_ABACATEPAY_ENABLED', '1')
    vi.resetModules()
    const abacate = await import('../src/billing')
    await abacate.startCheckout('card', { payerStep: true, payer: { name: 'Maria', cpfCnpj: '12345678909' } })
    expect(supabaseMocks.invoke).toHaveBeenCalledWith('abacatepay-checkout', {
      body: { plan: 'card', origin: location.origin },
    })
  })

  const payerCodes = [
    ['billing-payer-required', 409, {
      pt: 'Informe nome e CPF ou CNPJ para pagar no cartão.',
      en: 'Enter your name and CPF or CNPJ to pay by card.',
      es: 'Indica tu nombre y CPF o CNPJ para pagar con tarjeta.',
    }],
    ['billing-payer-invalid', 400, {
      pt: 'Confira o nome e o CPF ou CNPJ informados.',
      en: 'Check the name and the CPF or CNPJ you entered.',
      es: 'Revisa el nombre y el CPF o CNPJ que indicaste.',
    }],
  ] as const

  for (const [code, status, copy] of payerCodes) {
    it.each(['pt', 'en', 'es'] as const)(`returns ${code} as the code with its text (%s)`, async (lang) => {
      supabaseMocks.invoke.mockResolvedValue(refusedWith(code, status))
      const { setLang } = await import('../src/i18n')
      setLang(lang)
      const { startCheckout } = await import('../src/billing')
      await expect(startCheckout(PLAN, { payerStep: true })).resolves.toEqual({ ok: false, code, error: copy[lang] })
      const { offerErrorMessage, PAYER_INVALID, PAYER_REQUIRED } = await import('../src/offerErrors')
      expect([PAYER_REQUIRED, PAYER_INVALID]).toContain(code)
      expect(offerErrorMessage(code)).toBe(copy[lang])
    })
  }

  it('keeps today\'s answer for an unrelated refusal of a card offer: offer text, no code', async () => {
    supabaseMocks.invoke.mockResolvedValue(refusedWith('billing-promo-already-used', 409))
    const { setLang } = await import('../src/i18n')
    setLang('pt')
    const { startCheckout } = await import('../src/billing')
    await expect(startCheckout(PLAN, { payerStep: true })).resolves.toEqual({
      ok: false,
      error: 'Você já aproveitou essa oferta da Black Friday nesta conta. Ela vale uma vez por conta.',
    })
  })
})

// The functions' answers are read as `unknown` and narrowed field by field. A body that is missing,
// null or of the wrong type follows the same path a well-formed refusal or an empty answer follows:
// a reconcile never invents a payment, a cancel still says it canceled, and no checkout or portal
// opens without a URL.
describe('a malformed function answer', () => {
  const failed = (context: unknown) => ({ data: null, error: { message: 'Edge Function returned a non-2xx status code', context } })
  const signedIn = () => supabaseMocks.getSession.mockResolvedValue({ data: { session: { user: { id: 'user-1' } } } })

  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {}).mockClear()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })

  it.each([
    ['no body', null, 'missing'],
    ['an empty object', {}, 'missing'],
    ['a body that is not an object', 'https://checkout.example.test', 'missing'],
    ['an empty url', { url: '' }, 'empty'],
    ['a url that is a number', { url: 5 }, 'not-a-string'],
    ['a url that is an object', { url: { href: 'https://checkout.example.test' } }, 'not-a-string'],
  ])('does not open a checkout for %s, and logs why without the answer', async (_case, data, reason) => {
    signedIn()
    supabaseMocks.invoke.mockResolvedValue({ data, error: null })
    const { startCheckout } = await import('../src/billing')
    await expect(startCheckout('card')).resolves.toEqual({ ok: false, error: 'no-checkout-url' })
    expect(console.error).toHaveBeenCalledTimes(1)
    expect(console.error).toHaveBeenCalledWith('[billing] checkout answered without a url:', reason)
  })

  it.each([
    ['no trial', { url: location.href }],
    ['a null trial', { url: location.href, trial: null }],
    ['a trial that is a string', { url: location.href, trial: '2026-12-27' }],
    ['a trial without its first charge', { url: location.href, trial: { days: 7 } }],
    ['a first charge that is a number', { url: location.href, trial: { days: 7, firstChargeAt: 20261227 } }],
  ])('refuses a trial checkout answered with %s', async (_case, data) => {
    vi.stubEnv('VITE_ASAAS_ENABLED', '1')
    signedIn()
    supabaseMocks.invoke.mockResolvedValue({ data, error: null })
    const { startCheckout } = await import('../src/billing')
    await expect(startCheckout('card', { trial: true })).resolves.toMatchObject({ ok: false, code: 'billing-trial-not-offered' })
  })

  it('keeps the seven promised days when the trial answers its days with a wrong type', async () => {
    vi.stubEnv('VITE_ASAAS_ENABLED', '1')
    signedIn()
    supabaseMocks.invoke.mockResolvedValue({ data: { url: location.href, trial: { days: '7', firstChargeAt: '2026-12-27' } }, error: null })
    const { startCheckout } = await import('../src/billing')
    await expect(startCheckout('card', { trial: true })).resolves.toEqual({ ok: true, trial: { days: 7, firstChargeAt: '2026-12-27' } })
  })

  it('ignores a trial field on a checkout that did not ask for one', async () => {
    signedIn()
    supabaseMocks.invoke.mockResolvedValue({ data: { url: location.href, trial: { days: 7, firstChargeAt: '2026-12-27' } }, error: null })
    const { startCheckout } = await import('../src/billing')
    await expect(startCheckout('card')).resolves.toEqual({ ok: true })
  })

  it.each([
    ['no body', null, { ok: true, paid: false }],
    ['an empty object', {}, { ok: true, paid: false }],
    ['a body that is not an object', 'paid', { ok: true, paid: false }],
    ['a null paid', { paid: null }, { ok: true, paid: false }],
    ['a paid that is a string', { paid: 'yes' }, { ok: true, paid: true }],
    ['a null trial', { paid: true, trial: null }, { ok: true, paid: true }],
    ['a trial of another type', { paid: true, trial: 'started' }, { ok: true, paid: true, trial: 'started' }],
  ])('reads a reconcile answered with %s as before', async (_case, data, expected) => {
    signedIn()
    supabaseMocks.invoke.mockResolvedValue({ data, error: null })
    const { syncPendingAsaasCheckout } = await import('../src/billing')
    await expect(syncPendingAsaasCheckout()).resolves.toEqual(expected)
  })

  it.each([
    ['no body', null, { ok: true, canceled: true }],
    ['a body that is not an object', 'canceled', { ok: true, canceled: true }],
    ['a trial that is a string', { trial: 'true', accessUntil: '2026-12-27' }, { ok: true, canceled: true }],
    ['a null trial', { trial: null }, { ok: true, canceled: true }],
    ['a trial without its end', { trial: true }, { ok: true, canceled: true, trial: true, accessUntil: null }],
    ['an end that is a number', { trial: true, accessUntil: 5 }, { ok: true, canceled: true, trial: true, accessUntil: null }],
    ['a null end', { trial: true, accessUntil: null }, { ok: true, canceled: true, trial: true, accessUntil: null }],
  ])('still cancels an Asaas subscription answered with %s', async (_case, data, expected) => {
    supabaseMocks.invoke.mockResolvedValue({ data, error: null })
    const { manageSubscription } = await import('../src/billing')
    await expect(manageSubscription('asaas')).resolves.toEqual(expected)
  })

  it.each([
    ['no body', null, 'missing'],
    ['an empty object', {}, 'missing'],
    ['an empty url', { url: '' }, 'empty'],
    ['a url that is a number', { url: 1 }, 'not-a-string'],
    ['a url that is an object', { url: { href: 'https://portal.example.test' } }, 'not-a-string'],
    ['a null url', { url: null }, 'missing'],
  ])('does not open the portal for %s, and logs why without the answer', async (_case, data, reason) => {
    supabaseMocks.invoke.mockResolvedValue({ data, error: null })
    const { manageSubscription } = await import('../src/billing')
    await expect(manageSubscription('stripe')).resolves.toEqual({ ok: false, error: 'no-portal-url' })
    expect(console.error).toHaveBeenCalledTimes(1)
    expect(console.error).toHaveBeenCalledWith('[billing] portal answered without a url:', reason)
  })

  it.each([
    ['no context', undefined],
    ['a context without a body', {}],
    ['a json that is not a function', { json: 'not-a-function' }],
    ['a body that does not parse', new Response('not json', { status: 500 })],
    ['a json that throws', { json: () => { throw new Error('boom') } }],
    ['a null body', { json: async () => null }],
    ['a body that is not an object', { json: async () => 'refused' }],
    ['a body without its error', { json: async () => ({}) }],
    ['an empty error', { json: async () => ({ error: '' }) }],
    ['a null error', { json: async () => ({ error: null }) }],
    ['an error that is a number', { json: async () => ({ error: 409 }) }],
    ['an error that is an object', { json: async () => ({ error: { code: 'refused' } }) }],
  ])('keeps the generic message of a refusal with %s', async (_case, context) => {
    supabaseMocks.invoke.mockResolvedValue(failed(context))
    const { manageSubscription, reactivateSubscription, syncPendingAsaasCheckout } = await import('../src/billing')
    const generic = 'Edge Function returned a non-2xx status code'
    await expect(manageSubscription('asaas')).resolves.toEqual({ ok: false, error: generic })
    await expect(manageSubscription('abacatepay')).resolves.toEqual({ ok: false, error: generic })
    await expect(manageSubscription('stripe')).resolves.toEqual({ ok: false, error: generic })
    await expect(reactivateSubscription()).resolves.toEqual({ ok: false, error: generic })
    signedIn()
    await expect(syncPendingAsaasCheckout()).resolves.toEqual({ ok: false, error: generic })
    const { startCheckout } = await import('../src/billing')
    await expect(startCheckout('card')).resolves.toEqual({ ok: false, error: generic })
  })

  it('passes the server code of a well-formed refusal through every call', async () => {
    supabaseMocks.invoke.mockResolvedValue(failed({ json: async () => ({ error: 'asaas-subscription-missing' }) }))
    const { manageSubscription, reactivateSubscription } = await import('../src/billing')
    await expect(manageSubscription('asaas')).resolves.toEqual({ ok: false, error: 'asaas-subscription-missing' })
    await expect(manageSubscription('abacatepay')).resolves.toEqual({ ok: false, error: 'asaas-subscription-missing' })
    await expect(manageSubscription('stripe')).resolves.toEqual({ ok: false, error: 'asaas-subscription-missing' })
    await expect(reactivateSubscription()).resolves.toEqual({ ok: false, error: 'asaas-subscription-missing' })
  })

  it.each([
    ['no rows', null],
    ['an object instead of rows', { key: 'black-2026-member-annual' }],
    ['a string instead of rows', 'black-2026-member-annual'],
    ['only rows it cannot read', [null, 7, { key: 5 }]],
  ])('throws on a promo status with %s', async (_case, data) => {
    supabaseMocks.rpc.mockResolvedValue({ data, error: null })
    const { fetchMembershipPromoStatus } = await import('../src/billing')
    await expect(fetchMembershipPromoStatus()).rejects.toThrow('invalid-response')
  })

  it('reads no promo from an empty promo status', async () => {
    supabaseMocks.rpc.mockResolvedValue({ data: [], error: null })
    const { fetchMembershipPromoStatus } = await import('../src/billing')
    await expect(fetchMembershipPromoStatus()).resolves.toEqual([])
  })

  it('skips promo rows that are null, not objects or without a string key', async () => {
    supabaseMocks.rpc.mockResolvedValue({
      data: [null, 'black-2026-member-annual', 7, { key: 5 }, { key: '' }, { tier: 'patron' }, { key: 'lifetime-member', amount_brl: '90', active: 'true' }],
      error: null,
    })
    const { fetchMembershipPromoStatus } = await import('../src/billing')
    await expect(fetchMembershipPromoStatus()).resolves.toEqual([
      expect.objectContaining({ key: 'lifetime-member', tier: 'member', amountBrl: 0, remaining: 0, startsAt: null, endsAt: null, active: false }),
    ])
  })

  it('throws when the promo status read is cancelled, which supabase-js answers as an error', async () => {
    const controller = new AbortController()
    const abortSignal = vi.fn(async (signal: AbortSignal) => {
      controller.abort()
      return { data: null, error: { message: String(signal.reason) } }
    })
    supabaseMocks.rpc.mockReturnValue({ abortSignal })
    const { fetchMembershipPromoStatus } = await import('../src/billing')
    await expect(fetchMembershipPromoStatus(controller.signal)).rejects.toThrow('AbortError')
    expect(abortSignal).toHaveBeenCalledWith(controller.signal)
  })

  it('throws when the promo status fails', async () => {
    supabaseMocks.rpc.mockResolvedValue({ data: [{ key: 'black-2026-member-annual' }], error: { message: 'boom' } })
    const { fetchMembershipPromoStatus } = await import('../src/billing')
    await expect(fetchMembershipPromoStatus()).rejects.toThrow('boom')
  })
})
