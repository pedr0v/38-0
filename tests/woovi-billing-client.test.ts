// @vitest-environment jsdom
import './dom-setup'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { MEMBERSHIP_PLAN_CATALOG } from '../src/membershipTiers'
import type { CheckoutPlan } from '../src/billing'
import type { WooviPlan } from '../src/wooviBilling'

const mocks = vi.hoisted(() => ({ getSession: vi.fn(), invoke: vi.fn(), native: vi.fn(), nativeCheckout: vi.fn(), record: vi.fn() }))
vi.mock('../src/lib/supabase', () => ({ cloudEnabled: true, getSupabase: async () => ({ auth: { getSession: mocks.getSession }, functions: { invoke: mocks.invoke } }) }))
// A store build runs inside the app shell, so isNativeApp() follows the store the platform names.
vi.mock('../src/native', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/native')>(),
  nativeStoreProvider: mocks.native,
  isNativeApp: () => mocks.native() !== null,
}))
vi.mock('../src/nativeBilling', () => ({ manageNativeSubscription: vi.fn(), nativeBillingConfigured: () => true, startNativeCheckout: mocks.nativeCheckout }))
vi.mock('../src/emailAttribution', () => ({ recordEmailFunnelEvent: mocks.record }))

beforeEach(() => {
  vi.resetModules()
  vi.clearAllMocks()
  localStorage.clear()
  vi.stubEnv('VITE_ASAAS_ENABLED', '1')
  vi.stubEnv('VITE_ABACATEPAY_ENABLED', '')
  vi.stubEnv('VITE_WOOVI_ENABLED', '1')
  vi.stubEnv('VITE_WOOVI_RECURRING_ENABLED', '1')
  mocks.native.mockReturnValue(null)
  mocks.getSession.mockResolvedValue({ data: { session: { user: { id: 'member-1' } } } })
  mocks.record.mockResolvedValue(undefined)
  mocks.nativeCheckout.mockResolvedValue({ ok: true })
})

describe('Woovi web routing', () => {
  it('opens transparent Pix with a stable attempt descriptor and never redirects to a hosted checkout', async () => {
    const billing = await import('../src/billing')
    const result = await billing.startCheckout('pix')
    expect(result).toEqual({ ok: true, inline: { provider: 'woovi', plan: 'pix', attemptId: expect.any(String) } })
    expect(result.inline?.attemptId).toMatch(/^[0-9a-f-]{36}$/)
    expect(mocks.invoke).not.toHaveBeenCalled()
    const reopened = await billing.startCheckout('pix')
    expect(reopened.inline?.attemptId).toBe(result.inline?.attemptId)
    expect(billing.checkoutProvider('card')).toBe('asaas')
    expect(billing.checkoutProvider('card-annual')).toBe('asaas')
    expect(billing.checkoutPlanFor('annual', 'pix')).toBe('pix')
    expect(billing.checkoutPlanFor('annual', 'pix-recurring')).toBe('pix-recurring')
  })

  it('attributes automatic Pix to the Pix rail without losing the recurring plan', async () => {
    const { startCheckout } = await import('../src/billing')
    const result = await startCheckout('pix-recurring')
    expect(result.inline?.plan).toBe('pix-recurring')
    expect(mocks.record).toHaveBeenCalledWith('checkout_started', 'pix', 'monthly')
  })

  it('hides recurring independently and rejects a stale recurring intent', async () => {
    vi.stubEnv('VITE_WOOVI_RECURRING_ENABLED', '0')
    const billing = await import('../src/billing')
    expect(billing.wooviPixAvailable()).toBe(true)
    expect(billing.pixRecurringAvailable()).toBe(false)
    expect((await billing.startCheckout('pix-recurring')).ok).toBe(false)
    expect(mocks.invoke).not.toHaveBeenCalled()
  })

  it('keeps native purchases in the stores even when the web flags are enabled', async () => {
    mocks.native.mockReturnValue('apple')
    const billing = await import('../src/billing')
    expect(billing.wooviPixAvailable()).toBe(false)
    expect(billing.pixAvailable()).toBe(false)
    expect(billing.pixRecurringAvailable()).toBe(false)
    await billing.startCheckout('card')
    expect(mocks.nativeCheckout).toHaveBeenCalled()
    expect(mocks.invoke).not.toHaveBeenCalled()
    const { createWooviCheckout } = await import('../src/wooviBilling')
    expect((await createWooviCheckout({ plan: 'pix', attemptId: 'attempt-1' })).ok).toBe(false)
    expect(mocks.invoke).not.toHaveBeenCalled()
  })

  // QA t_e30b4011: "Minha assinatura" in the iOS app sent `patron-pix`, and the store build opened the
  // Membro monthly product for it. A store sells the Membro plans and the App Store Patrono only.
  it.each(['apple', 'google'] as const)('never sells a web plan as the %s Membro product', async (store) => {
    mocks.native.mockReturnValue(store)
    const billing = await import('../src/billing')
    const storePlans = ['card', 'pix', 'card-annual', 'pix-annual']
    const webPlans = MEMBERSHIP_PLAN_CATALOG.map((plan) => plan.key).filter((key) => !storePlans.includes(key))
    expect(webPlans).toEqual(expect.arrayContaining(['patron-pix', 'patron-card', 'patron-pix-recurring', 'gift-pix', 'lifetime-member']))
    for (const plan of webPlans) {
      expect(await billing.startCheckout(plan as CheckoutPlan), plan).toMatchObject({ ok: false })
    }
    expect(mocks.nativeCheckout).not.toHaveBeenCalled()
    expect(mocks.invoke).not.toHaveBeenCalled()

    expect(await billing.startCheckout('card-annual')).toEqual({ ok: true })
    expect(mocks.nativeCheckout).toHaveBeenLastCalledWith('annual', 'member-1', 'member', 'membership')
    expect(await billing.startCheckout('card')).toEqual({ ok: true })
    expect(mocks.nativeCheckout).toHaveBeenLastCalledWith('monthly', 'member-1', 'member', 'membership')
    const patron = await billing.startCheckout('native-patron-monthly')
    if (store === 'apple') {
      expect(patron).toEqual({ ok: true })
      expect(mocks.nativeCheckout).toHaveBeenLastCalledWith('monthly', 'member-1', 'patron', 'membership')
    } else {
      expect(patron).toEqual({ ok: false, error: 'native-patron-unavailable' })
    }
    expect(mocks.nativeCheckout).toHaveBeenCalledTimes(store === 'apple' ? 3 : 2)
  })

  it('requires an authenticated account before creating a payment', async () => {
    mocks.getSession.mockResolvedValue({ data: { session: null } })
    const { startCheckout } = await import('../src/billing')
    expect((await startCheckout('pix')).ok).toBe(false)
    const { createWooviCheckout } = await import('../src/wooviBilling')
    expect((await createWooviCheckout({ plan: 'pix', attemptId: 'attempt-1' })).ok).toBe(false)
    expect(mocks.invoke).not.toHaveBeenCalled()
  })
})

describe('Woovi authenticated adapter', () => {
  it('reuses the caller attempt on retry and sends neither price nor a claimed user identity', async () => {
    const response = { ok: true, provider: 'woovi', plan: 'pix', attemptId: 'attempt-1', status: 'pending', brCode: 'pix-emv' }
    mocks.invoke.mockResolvedValue({ data: response, error: null })
    const { createWooviCheckout } = await import('../src/wooviBilling')
    expect(await createWooviCheckout({ plan: 'pix', attemptId: 'attempt-1' })).toEqual(response)
    await createWooviCheckout({ plan: 'pix', attemptId: 'attempt-1' })
    expect(mocks.invoke).toHaveBeenNthCalledWith(2, 'woovi-checkout', { body: { plan: 'pix', attemptId: 'attempt-1' } })
  })

  it('rejects a response belonging to another attempt or an unknown status', async () => {
    mocks.invoke.mockResolvedValue({ data: { ok: true, provider: 'woovi', plan: 'pix', attemptId: 'other', status: 'pending', brCode: 'code' }, error: null })
    const adapter = await import('../src/wooviBilling')
    expect((await adapter.createWooviCheckout({ plan: 'pix', attemptId: 'attempt-1' })).ok).toBe(false)
    mocks.invoke.mockResolvedValue({ data: { ok: true, status: 'approved', paid: true }, error: null })
    expect((await adapter.getWooviCheckoutStatus('attempt-1')).ok).toBe(false)
  })

  it('resumes the code that replaced an expired one, not a third charge', async () => {
    const billing = await import('../src/billing')
    const { getWooviCheckoutStatus } = await import('../src/wooviBilling')
    const { replaceWooviAttempt } = await import('../src/wooviAttempt')
    const ended = (await billing.startCheckout('pix')).inline!.attemptId
    mocks.invoke.mockResolvedValueOnce({ data: { ok: true, status: 'expired' }, error: null })
    expect(await getWooviCheckoutStatus(ended)).toMatchObject({ ok: true, status: 'expired' })

    // What the PIX screen does when "Gerar outro código" gets the new code of an ended one.
    const next = '00000000-0000-4000-8000-000000000002'
    replaceWooviAttempt(ended, next)
    expect((await billing.startCheckout('pix')).inline?.attemptId).toBe(next)
  })

  it('never treats authorization or an unrelated paid flag as settled payment', async () => {
    mocks.invoke.mockResolvedValue({ data: { ok: true, status: 'pending', paid: true }, error: null })
    const { getWooviCheckoutStatus } = await import('../src/wooviBilling')
    expect(await getWooviCheckoutStatus('attempt-1')).toEqual({ ok: true, status: 'pending', paid: false })
    mocks.invoke.mockResolvedValue({ data: { ok: true, status: 'paid', paidUntil: '2026-10-10T00:00:00Z' }, error: null })
    expect(await getWooviCheckoutStatus('attempt-1')).toEqual({ ok: true, status: 'paid', paid: true, paidUntil: '2026-10-10T00:00:00Z' })
  })

  // One-off PIX -> PIX Automático: the checkout asks for a mandate that starts when the paid period
  // ends, and the server says what it did. The screen prints its terms from that answer.
  describe('a PIX Automático that starts after the paid period', () => {
    const pending = { ok: true, provider: 'woovi', plan: 'pix-recurring', attemptId: 'attempt-1', status: 'pending', brCode: 'pix-emv' }
    const customer = { name: 'Ana Lima', taxId: '12345678909' }

    it('sends `start` only when the screen asks for it', async () => {
      mocks.invoke.mockResolvedValue({ data: pending, error: null })
      const { createWooviCheckout } = await import('../src/wooviBilling')
      await createWooviCheckout({ plan: 'pix-recurring', attemptId: 'attempt-1', customer, start: 'after-paid-period' })
      expect(mocks.invoke).toHaveBeenLastCalledWith('woovi-checkout', {
        body: { plan: 'pix-recurring', attemptId: 'attempt-1', customer, start: 'after-paid-period' },
      })
      await createWooviCheckout({ plan: 'pix-recurring', attemptId: 'attempt-1', customer })
      expect('start' in mocks.invoke.mock.calls[1][1].body).toBe(false)
    })

    it.each([
      ['a later start', { mode: 'deferred', firstChargeAt: '2026-12-18T15:00:00.000Z' }, { mode: 'deferred', firstChargeAt: '2026-12-18T15:00:00.000Z' }],
      ['a charge on approval that adds a month', { mode: 'now', append: true }, { mode: 'now', append: true }],
      ['a charge on approval', { mode: 'now', append: false }, { mode: 'now', append: false }],
      // Anything but `true` is not a promise of an added month.
      ['a loose append', { mode: 'now', append: 'yes' }, { mode: 'now', append: false }],
      // Still deferred without a readable date: the screen then names no day, and charges nothing today.
      ['a later start without its date', { mode: 'deferred' }, { mode: 'deferred', firstChargeAt: '' }],
    ])('hands the screen %s as the server answered it', async (_case, answered, start) => {
      mocks.invoke.mockResolvedValue({ data: { ...pending, start: answered }, error: null })
      const { createWooviCheckout } = await import('../src/wooviBilling')
      expect(await createWooviCheckout({ plan: 'pix-recurring', attemptId: 'attempt-1', customer, start: 'after-paid-period' }))
        .toEqual({ ...pending, start })
    })

    it.each([
      ['an older server', undefined],
      ['an unknown mode', { mode: 'later', firstChargeAt: '2026-12-18T15:00:00.000Z' }],
      ['a value that is not an object', 'deferred'],
    ])('reads %s as no `start` at all', async (_case, answered) => {
      mocks.invoke.mockResolvedValue({ data: { ...pending, ...(answered === undefined ? {} : { start: answered }) }, error: null })
      const { createWooviCheckout } = await import('../src/wooviBilling')
      const result = await createWooviCheckout({ plan: 'pix-recurring', attemptId: 'attempt-1', customer, start: 'after-paid-period' })
      expect(result).toEqual(pending)
      expect('start' in result).toBe(false)
    })

    it('ends the wait on `authorized` without calling it a payment, and forgets the attempt', async () => {
      const billing = await import('../src/billing')
      const { getWooviCheckoutStatus } = await import('../src/wooviBilling')
      const attempt = (await billing.startCheckout('pix-recurring')).inline!.attemptId
      // The profile of an approved mandate may carry truthy fields: only `status: 'paid'` is a payment.
      mocks.invoke.mockResolvedValueOnce({ data: { ok: true, status: 'authorized', paid: true, firstChargeAt: '2026-12-18T15:00:00.000Z' }, error: null })
      expect(await getWooviCheckoutStatus(attempt)).toEqual({ ok: true, status: 'authorized', paid: false, firstChargeAt: '2026-12-18T15:00:00.000Z' })
      // The mandate is settled: the next PIX Automático checkout of this browser is another attempt.
      expect((await billing.startCheckout('pix-recurring')).inline?.attemptId).not.toBe(attempt)

      mocks.invoke.mockResolvedValueOnce({ data: { ok: true, status: 'authorized', firstChargeAt: 1766070000 }, error: null })
      const loose = await getWooviCheckoutStatus('attempt-2')
      expect(loose).toEqual({ ok: true, status: 'authorized', paid: false })
      expect('firstChargeAt' in loose).toBe(false)
    })
  })

  it('keeps why a Black Friday PIX was canceled, so its tab can say the card replaced it', async () => {
    mocks.invoke.mockResolvedValue({ data: { ok: true, status: 'canceled', paid: false, reason: 'superseded' }, error: null })
    const { getWooviCheckoutStatus } = await import('../src/wooviBilling')
    expect(await getWooviCheckoutStatus('attempt-1')).toEqual({ ok: true, status: 'canceled', paid: false, reason: 'superseded' })
  })

  // 0184: the PIX claim refuses every plan for the account itself while its App Store or Google Play
  // subscription renews, the Black Friday and annual Patrono offers included (their offer rules no
  // longer answer first). The player reads where the plan changes, on any plan, offer or not.
  it.each([
    'patron-pix', 'patron-pix-recurring', 'lifetime-member', 'patron-pix-annual',
    'black-2026-member-annual-pix', 'black-2026-patron-annual-pix', 'black-2026-patron-upgrade-pix',
  ] as const)(
    'says where the plan changes when the server refuses %s next to a store subscription',
    async (plan) => {
      const refused = { error: 'billing-store-subscription-active' }
      mocks.invoke.mockResolvedValue({ data: null, error: { message: 'Edge Function returned a non-2xx status code', context: new Response(JSON.stringify(refused), { status: 409 }) } })
      const { setLang } = await import('../src/i18n')
      setLang('pt')
      const { createWooviCheckout } = await import('../src/wooviBilling')
      expect(await createWooviCheckout({ plan, attemptId: 'attempt-1' })).toEqual({
        ok: false,
        error: 'Sua assinatura é gerenciada pela App Store / Google Play. Para mudar de plano, use o app.',
        // The checkout screen offers no retry for it: another try gets the same answer.
        code: 'billing-store-subscription-active',
      })
    },
  )

  // The PIX Automático form: the server names the field it could not use, and says when Woovi refused
  // a request that had no address. Besides them only the error code of the answer reaches the screen.
  it.each([
    [{ error: 'invalid-recurring-customer', field: 'taxId' }, { code: 'invalid-recurring-customer', error: 'Confira os dados informados e tente novamente.', field: 'taxId' }],
    [{ error: 'invalid-recurring-customer', field: 'name' }, { code: 'invalid-recurring-customer', error: 'Confira os dados informados e tente novamente.', field: 'name' }],
    // A field the short form does not have marks nothing.
    [{ error: 'invalid-recurring-customer', field: 'phone' }, { code: 'invalid-recurring-customer', error: 'Confira os dados informados e tente novamente.' }],
    [{ error: 'woovi-recurring-refused', askAddress: true }, { code: 'woovi-recurring-refused', error: 'A Woovi não aceitou esses dados. Confira o nome e o CPF ou CNPJ e tente de novo.', askAddress: true }],
    [{ error: 'woovi-recurring-refused' }, { code: 'woovi-recurring-refused', error: 'A Woovi não aceitou esses dados. Confira o nome e o CPF ou CNPJ e tente de novo.' }],
    // Only the refusal of a request without address asks for one.
    [{ error: 'woovi-api-error', askAddress: true, field: 'taxId' }, { code: 'woovi-api-error', error: 'Não foi possível consultar a Woovi. Tente novamente.' }],
  ])('tells the PIX Automático form what the server refused (%j)', async (refused, failure) => {
    mocks.invoke.mockResolvedValue({ data: null, error: { message: 'Edge Function returned a non-2xx status code', context: new Response(JSON.stringify(refused), { status: 400 }) } })
    const { setLang } = await import('../src/i18n')
    setLang('pt')
    const { createWooviCheckout } = await import('../src/wooviBilling')
    const customer = { name: 'Ana Lima', taxId: '12345678909' }
    expect(await createWooviCheckout({ plan: 'pix-recurring', attemptId: 'attempt-1', customer })).toEqual({ ok: false, ...failure })
    expect(mocks.invoke).toHaveBeenCalledWith('woovi-checkout', { body: { plan: 'pix-recurring', attemptId: 'attempt-1', customer } })
  })

  // The checkout screen tells an answer that only asks to wait from a refusal by the code, never by
  // the text: `woovi-checkout-in-progress` makes it ask again by itself (tests/woovi-pix-checkout.test.tsx).
  it.each([
    ['pt', 'Seu PIX está sendo preparado. Aguarde alguns segundos e tente novamente.'],
    ['en', 'Your PIX is being prepared. Wait a few seconds and try again.'],
    ['es', 'Tu PIX se está preparando. Espera unos segundos e inténtalo de nuevo.'],
  ] as const)('hands the screen the error code of the server answer next to its text (%s)', async (lang, text) => {
    const refused = (body: unknown, status: number) => ({ data: null, error: { message: 'Edge Function returned a non-2xx status code', context: new Response(JSON.stringify(body), { status }) } })
    const { setLang } = await import('../src/i18n')
    setLang(lang)
    const { createWooviCheckout, getWooviCheckoutStatus } = await import('../src/wooviBilling')

    mocks.invoke.mockResolvedValueOnce(refused({ error: 'woovi-checkout-in-progress' }, 409))
    expect(await createWooviCheckout({ plan: 'pix', attemptId: 'attempt-1' })).toEqual({ ok: false, code: 'woovi-checkout-in-progress', error: text })
    // The code is the server's, as sent, on either endpoint and next to the attempt it resumes.
    const resumeAttemptId = '00000000-0000-4000-8000-0000000000aa'
    mocks.invoke.mockResolvedValueOnce(refused({ ok: false, error: 'woovi-active-checkout', resumeAttemptId }, 409))
    expect(await createWooviCheckout({ plan: 'pix', attemptId: 'attempt-1' })).toMatchObject({ ok: false, code: 'woovi-active-checkout', resumeAttemptId })
    mocks.invoke.mockResolvedValueOnce(refused({ error: 'woovi-attempt-not-found' }, 404))
    expect(await getWooviCheckoutStatus('attempt-1')).toMatchObject({ ok: false, code: 'woovi-attempt-not-found' })
    mocks.invoke.mockResolvedValueOnce({ data: { ok: false, error: 'woovi-unavailable' }, error: null })
    expect(await createWooviCheckout({ plan: 'pix', attemptId: 'attempt-1' })).toMatchObject({ ok: false, code: 'woovi-unavailable' })
  })

  it('gives no code when the function never answered: no network, an answer that is no JSON, no session', async () => {
    const { setLang } = await import('../src/i18n')
    setLang('pt')
    const { createWooviCheckout } = await import('../src/wooviBilling')
    const NO_ANSWER = { ok: false, error: 'Não foi possível consultar a Woovi. Tente novamente.' }

    mocks.invoke.mockResolvedValueOnce({ data: null, error: { message: 'Failed to send a request to the Edge Function' } })
    expect(await createWooviCheckout({ plan: 'pix', attemptId: 'attempt-1' })).toEqual(NO_ANSWER)
    mocks.invoke.mockResolvedValueOnce({ data: null, error: { message: 'non-2xx', context: new Response('<html>502</html>', { status: 502 }) } })
    expect(await createWooviCheckout({ plan: 'pix', attemptId: 'attempt-1' })).toEqual(NO_ANSWER)
    mocks.invoke.mockRejectedValueOnce(new Error('offline'))
    expect(await createWooviCheckout({ plan: 'pix', attemptId: 'attempt-1' })).toEqual(NO_ANSWER)
    // An answer whose `error` is no text carries no code either.
    mocks.invoke.mockResolvedValueOnce({ data: { ok: false, error: { message: 'boom' } }, error: null })
    expect(await createWooviCheckout({ plan: 'pix', attemptId: 'attempt-1' })).toEqual(NO_ANSWER)
    // An error whose context holds no body to read, or a body that is no object, carries no code.
    for (const context of [{ status: 500 }, { json: 'not-a-function' }, { json: async () => 'woovi-unavailable' }, { json: async () => null }]) {
      mocks.invoke.mockResolvedValueOnce({ data: null, error: { message: 'non-2xx', context } })
      expect(await createWooviCheckout({ plan: 'pix', attemptId: 'attempt-1' })).toEqual(NO_ANSWER)
    }
    // A success body is only one whose `ok` is true itself: any other shape is the same failure.
    for (const data of ['ok', 1, [], {}, { ok: 'true' }, { ok: 1 }]) {
      mocks.invoke.mockResolvedValueOnce({ data, error: null })
      expect(await createWooviCheckout({ plan: 'pix', attemptId: 'attempt-1' })).toEqual(NO_ANSWER)
    }
    mocks.getSession.mockResolvedValue({ data: { session: null } })
    expect(await createWooviCheckout({ plan: 'pix', attemptId: 'attempt-1' })).toEqual({ ok: false, error: 'Entre na sua conta para continuar.' })
  })

  // The checks after `invoke` would accept these bodies, so only `ok === true` itself refuses them.
  it.each(['true', 1])('refuses a well-formed answer whose ok is %j instead of true', async (ok) => {
    const { setLang } = await import('../src/i18n')
    setLang('pt')
    const adapter = await import('../src/wooviBilling')
    const NO_ANSWER = { ok: false, error: 'Não foi possível consultar a Woovi. Tente novamente.' }

    mocks.invoke.mockResolvedValueOnce({ data: { ok, provider: 'woovi', plan: 'pix', attemptId: 'attempt-1', status: 'pending', brCode: 'pix-emv' }, error: null })
    expect(await adapter.createWooviCheckout({ plan: 'pix', attemptId: 'attempt-1' })).toEqual(NO_ANSWER)
    mocks.invoke.mockResolvedValueOnce({ data: { ok, status: 'paid', paidUntil: '2026-10-10T00:00:00Z' }, error: null })
    expect(await adapter.getWooviCheckoutStatus('attempt-1')).toEqual(NO_ANSWER)
    mocks.invoke.mockResolvedValueOnce({ data: { ok, canceled: true }, error: null })
    expect(await adapter.cancelWooviSubscription()).toEqual(NO_ANSWER)
  })

  it('cancels only the signed-in subscription and requires a confirmed cancellation response', async () => {
    mocks.invoke.mockResolvedValue({ data: { ok: true }, error: null })
    const { cancelWooviSubscription } = await import('../src/wooviBilling')
    expect((await cancelWooviSubscription()).ok).toBe(false)
    mocks.invoke.mockResolvedValue({ data: { ok: true, canceled: true }, error: null })
    expect(await cancelWooviSubscription()).toEqual({ ok: true })
    expect(mocks.invoke).toHaveBeenLastCalledWith('woovi-cancel', { body: {} })
  })
})

// A member who subscribed to PIX Automático on the website opens a store build and taps "Cancelar
// mesmo assim" on Minha assinatura. The store builds sell nothing outside the store, but stopping a
// website renewal sells nothing, and Asaas and Stripe members already stop theirs from the app. So
// woovi-cancel is the one Woovi endpoint a store build calls: the Pix sale (woovi-checkout) and its
// status poll (woovi-status) stay closed there, without a request.
describe('Woovi inside the store apps', () => {
  const UNAVAILABLE = 'Pix indisponível no momento. Tente novamente ou escolha outra forma de pagamento.'
  const ANSWERS: Record<string, unknown> = {
    'woovi-checkout': { ok: true, provider: 'woovi', plan: 'pix', attemptId: 'attempt-1', status: 'pending', brCode: 'pix-emv' },
    'woovi-status': { ok: true, status: 'pending' },
    'woovi-cancel': { ok: true, canceled: true },
  }

  beforeEach(() => {
    // No queued answer may leak from one case into the next.
    mocks.invoke.mockReset()
    localStorage.setItem('38-0:lang', 'pt')
  })

  it.each([
    ['the website', null, ['woovi-checkout', 'woovi-status', 'woovi-cancel']],
    ['the App Store app', 'apple', ['woovi-cancel']],
    ['the Google Play app', 'google', ['woovi-cancel']],
  ] as const)('reaches only the allowed Woovi endpoints from %s', async (_where, store, reached) => {
    mocks.native.mockReturnValue(store)
    mocks.invoke.mockImplementation(async (name: string) => ({ data: ANSWERS[name], error: null }))
    const adapter = await import('../src/wooviBilling')
    const checkout = await adapter.createWooviCheckout({ plan: 'pix', attemptId: 'attempt-1' })
    const status = await adapter.getWooviCheckoutStatus('attempt-1')
    expect(await adapter.cancelWooviSubscription()).toEqual({ ok: true })
    expect(mocks.invoke.mock.calls.map(([name]) => name)).toEqual(reached)
    if (store) {
      expect(checkout).toEqual({ ok: false, error: UNAVAILABLE })
      expect(status).toEqual({ ok: false, error: UNAVAILABLE })
    } else {
      expect(checkout).toEqual(ANSWERS['woovi-checkout'])
      expect(status).toEqual({ ok: true, status: 'pending', paid: false })
    }
  })

  it.each(['apple', 'google'] as const)('cancels the website renewal from the %s app', async (store) => {
    mocks.native.mockReturnValue(store)
    mocks.invoke.mockResolvedValue({ data: { ok: true, canceled: true }, error: null })
    const { cancelWooviSubscription } = await import('../src/wooviBilling')
    const { manageSubscription } = await import('../src/billing')
    expect(await cancelWooviSubscription()).toEqual({ ok: true })
    expect(await manageSubscription('woovi')).toEqual({ ok: true, canceled: true })
    expect(mocks.invoke.mock.calls).toEqual([['woovi-cancel', { body: {} }], ['woovi-cancel', { body: {} }]])
  })

  it.each(['apple', 'google'] as const)('fails a cancel in the %s app exactly like the website', async (store) => {
    const failures = [
      // Answered, but not confirmed.
      () => mocks.invoke.mockResolvedValueOnce({ data: { ok: true }, error: null }),
      // Refused by the function, with its JSON body.
      () => mocks.invoke.mockResolvedValueOnce({ data: null, error: { context: { json: async () => ({ error: 'woovi-not-configured' }) } } }),
      () => mocks.invoke.mockResolvedValueOnce({ data: null, error: { context: { json: async () => ({ error: 'no-subscription' }) } } }),
      // No answer at all.
      () => mocks.invoke.mockRejectedValueOnce(new TypeError('Failed to fetch')),
    ]
    const cancelEach = async () => {
      const results = []
      for (const fail of failures) {
        fail()
        const { manageSubscription } = await import('../src/billing')
        results.push(await manageSubscription('woovi'))
      }
      return results
    }
    mocks.native.mockReturnValue(null)
    const website = await cancelEach()
    mocks.native.mockReturnValue(store)
    const app = await cancelEach()
    expect(app).toEqual(website)
    expect(app.map((result) => result.ok)).toEqual([false, false, false, false])
    expect(mocks.invoke.mock.calls.map(([name]) => name)).toEqual(Array(failures.length * 2).fill('woovi-cancel'))
  })

  it.each(['apple', 'google'] as const)('keeps every Woovi sale and status read closed in the %s app', async (store) => {
    mocks.native.mockReturnValue(store)
    mocks.invoke.mockImplementation(async (name: string) => ({ data: ANSWERS[name], error: null }))
    const billing = await import('../src/billing')
    const adapter = await import('../src/wooviBilling')
    const wooviPlans = MEMBERSHIP_PLAN_CATALOG.map((plan) => plan.key as CheckoutPlan).filter(billing.isWooviCheckoutPlan)
    expect(wooviPlans).toEqual(expect.arrayContaining(['pix', 'pix-recurring', 'patron-pix', 'gift-pix', 'lifetime-member', 'black-2026-patron-upgrade-pix']))
    expect(billing.wooviPixAvailable()).toBe(false)
    expect(billing.pixRecurringAvailable()).toBe(false)
    for (const plan of wooviPlans) {
      expect(await adapter.createWooviCheckout({ plan: plan as WooviPlan, attemptId: 'attempt-1' }), plan).toEqual({ ok: false, error: UNAVAILABLE })
      // A store build opens the store product for the Membro plans and refuses the rest: never a Pix.
      expect((await billing.startCheckout(plan)).inline, plan).toBeUndefined()
    }
    expect(await adapter.getWooviCheckoutStatus('attempt-1')).toEqual({ ok: false, error: UNAVAILABLE })
    expect(mocks.invoke).not.toHaveBeenCalled()
  })

  // The apps open no Stripe portal (it can offer a plan change and leads back to the site's checkout):
  // stripe-cancel ends the renewal in place, like the Asaas cancel.
  it.each(['apple', 'google'] as const)('leaves the Asaas cancel of the %s app as it was and ends a Stripe renewal without the portal', async (store) => {
    mocks.native.mockReturnValue(store)
    const page = location.href
    mocks.invoke.mockImplementation(async (name: string) => ({ data: name === 'stripe-cancel' ? { ok: true, canceled: true } : { ok: true }, error: null }))
    const { manageSubscription } = await import('../src/billing')
    expect(await manageSubscription('asaas')).toEqual({ ok: true, canceled: true })
    expect(await manageSubscription('stripe')).toEqual({ ok: true, canceled: true })
    expect(location.href).toBe(page)
    expect(mocks.invoke.mock.calls).toEqual([
      ['asaas-cancel', { body: {} }],
      ['stripe-cancel', { body: {} }],
    ])
  })

  it('keeps the Stripe portal on the website', async () => {
    const portal = `${location.href.split('#')[0]}#stripe-portal`
    mocks.invoke.mockImplementation(async (name: string) => ({ data: name === 'create-portal' ? { url: portal } : null, error: null }))
    const { manageSubscription } = await import('../src/billing')
    try {
      expect(await manageSubscription('stripe')).toEqual({ ok: true })
      expect(location.href).toBe(portal)
      expect(mocks.invoke.mock.calls).toEqual([['create-portal', { body: { origin: location.origin } }]])
    } finally {
      history.replaceState(null, '', location.pathname)
    }
  })
})
