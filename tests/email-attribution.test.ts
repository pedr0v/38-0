// @vitest-environment jsdom
import './dom-setup'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { blackFridayPayload } from '../campaigns/black-friday-2026/build.mjs'
import { parseEmailBroadcastPayload, renderEmailBroadcast } from '../supabase/functions/_shared/emailBroadcast'
import { emailCampaignUrl } from '../supabase/functions/_shared/emailFunnel'
import { addEmailRefToBroadcastPayload, addUtmToBroadcastPayload } from '../supabase/functions/_shared/emailLinks'
const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }))
vi.mock('../src/lib/supabase', () => ({ getSupabase: async () => ({ rpc }) }))
const token = 'ba470527-85b9-4e28-a6d7-f56680fa2022'
const key = '38-0:email-attribution:v1'
beforeEach(() => { vi.resetModules(); localStorage.clear(); history.replaceState(null, '', '/'); rpc.mockReset().mockResolvedValue({ data: true, error: null }) })
describe('email attribution', () => {
  it('preserves campaign UTMs but removes the capability before analytics sees the URL', async () => {
    history.replaceState(null, '', `/benefits?email_ref=${token}&utm_source=email&utm_campaign=welcome-d2`)
    const { captureEmailAttribution, recordEmailFunnelEvent } = await import('../src/emailAttribution')
    captureEmailAttribution()
    expect(location.search).not.toContain(token)
    expect(location.search).toContain('utm_campaign=welcome-d2')
    await recordEmailFunnelEvent('visited'); await recordEmailFunnelEvent('visited')
    expect(rpc).toHaveBeenCalledTimes(1)
    expect(rpc.mock.calls[0][1]).toMatchObject({ p_token: token, p_stage: 'visited' })
  })
  it('survives OTP and reload without counting a direct visit as a fresh email visit', async () => {
    localStorage.setItem(key, JSON.stringify({ token, capturedAt: Date.now() }))
    const { recordEmailFunnelEvent } = await import('../src/emailAttribution')
    await recordEmailFunnelEvent('visited')
    expect(rpc).not.toHaveBeenCalled()
    await recordEmailFunnelEvent('checkout_started', 'pix', 'annual')
    expect(rpc.mock.calls[0][1]).toEqual({ p_token: token, p_stage: 'checkout_started', p_method: 'pix', p_cycle: 'annual' })
  })
  it('records the landing before an immediate checkout', async () => {
    history.replaceState(null, '', `/?email_ref=${token}`)
    const { recordEmailFunnelEvent } = await import('../src/emailAttribution')
    await recordEmailFunnelEvent('checkout_started', 'card', 'monthly')
    expect(rpc.mock.calls.map(call => call[1].p_stage)).toEqual(['visited', 'checkout_started'])
  })
  it('expires old attribution and rejects malformed links', async () => {
    localStorage.setItem(key, JSON.stringify({ token, capturedAt: Date.now() - 8 * 86400000 }))
    history.replaceState(null, '', '/?email_ref=invalid')
    const { recordEmailFunnelEvent } = await import('../src/emailAttribution')
    await recordEmailFunnelEvent('checkout_started', 'card', 'monthly')
    expect(rpc).not.toHaveBeenCalled(); expect(location.search).toBe(''); expect(localStorage.getItem(key)).toBeNull()
  })
  it.each([
    ['a token that is no text', { token: [token], capturedAt: Date.now() }],
    ['a token that is text but no UUID', { token: 'not-a-token', capturedAt: Date.now() }],
    ['a token with one character too many', { token: `${token}0`, capturedAt: Date.now() }],
    ['a moment that is no number', { token, capturedAt: String(Date.now()) }],
    ['no moment', { token }],
    ['no token', { capturedAt: Date.now() }],
    ['a value that is no object', token],
    ['an empty value', null],
  ])('ignores a stored attribution with %s', async (_case, stored) => {
    localStorage.setItem(key, JSON.stringify(stored))
    const { recordEmailFunnelEvent } = await import('../src/emailAttribution')
    await expect(recordEmailFunnelEvent('checkout_started', 'card', 'monthly')).resolves.toBeUndefined()
    expect(rpc).not.toHaveBeenCalled()
  })
  it('does not throw or expose tokens when measurement fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    history.replaceState(null, '', `/?email_ref=${token}`)
    rpc.mockRejectedValue(new Error('offline'))
    const { recordEmailFunnelEvent } = await import('../src/emailAttribution')
    await expect(recordEmailFunnelEvent('visited')).resolves.toBeUndefined()
    expect(JSON.stringify(warn.mock.calls)).not.toContain(token); warn.mockRestore()
  })
  it('links sales emails directly to the offer with stable campaign and variant dimensions', () => {
    const url = new URL(emailCampaignUrl('checkout-abandoned-v1', 'pt', token, 'b'))
    expect(url.pathname).toBe('/benefits')
    expect(Object.fromEntries(url.searchParams)).toMatchObject({ utm_source: 'email', utm_medium: 'email', utm_campaign: 'checkout-abandoned', utm_content: 'b', email_ref: token })
    expect(new URL(emailCampaignUrl('welcome-d0-v1', 'pt', token)).pathname).toBe('/')
    // The annual offer to a monthly member opens Minha assinatura, where the member's card is (0216).
    expect(new URL(emailCampaignUrl('annual-switch-v1', 'pt', token)).pathname).toBe('/assinatura')
  })
  it('opens an English email landing in English even on the Brazilian domain', async () => {
    localStorage.setItem('38-0:lang', 'pt'); history.replaceState(null, '', `/benefits?lang=en&email_ref=${token}`)
    const { captureEmailAttribution } = await import('../src/emailAttribution'); captureEmailAttribution()
    const { getLang } = await import('../src/i18n')
    expect(getLang()).toBe('en'); expect(localStorage.getItem('38-0:lang')).toBe('en')
  })
  it('opens the link of the text part of a broadcast in the language of the email, inside the funnel', async () => {
    // What a reader of the plain-text part clicks: the link as the engine sends it, for each
    // language and each of the two Black Friday emails. `.com.br` opens in Portuguese by default.
    for (const kind of ['oferta', 'lembrete']) {
      for (const language of ['en', 'es', 'pt'] as const) {
        vi.resetModules(); localStorage.clear(); rpc.mockClear()
        localStorage.setItem('38-0:lang', language === 'pt' ? 'en' : 'pt')
        const payload = addUtmToBroadcastPayload(parseEmailBroadcastPayload(blackFridayPayload(kind, language))).payload
        const { text } = renderEmailBroadcast(addEmailRefToBroadcastPayload(payload, token).payload, 'https://38zero.com.br/descadastro?token=t.s')
        const link = new URL(text.match(/https:\/\/38zero\.com\.br\/benefits\S*/)![0])
        history.replaceState(null, '', link.pathname + link.search)
        const { captureEmailAttribution, recordEmailFunnelEvent } = await import('../src/emailAttribution')
        captureEmailAttribution()
        const { getLang } = await import('../src/i18n')
        expect(getLang(), `${kind} ${language}`).toBe(language)
        expect(location.search, `${kind} ${language}`).not.toContain('email_ref')
        expect(location.search, `${kind} ${language}`).toContain(`utm_campaign=${payload.campaign}`)
        await recordEmailFunnelEvent('visited')
        expect(rpc.mock.calls.map(call => call[1]), `${kind} ${language}`).toEqual([{ p_token: token, p_stage: 'visited', p_method: null, p_cycle: null }])
      }
    }
  })
})
