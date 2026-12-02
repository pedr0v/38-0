// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render } from '@testing-library/react'
import { currentLifetimePromos, promoCountdownLabel } from '../src/lifetimeCampaign'
import { LifetimePromoBand } from '../src/components/LifetimePromoBand'
import type { MembershipPromoStatus } from '../src/membershipTiers'

const LIFETIME_CAMPAIGN_END = '2026-10-06T02:59:00Z'
const promo: MembershipPromoStatus = { key: 'lifetime-member', tier: 'member', amountBrl: 90, remaining: 7, startsAt: '2026-09-27T03:00:00Z', endsAt: LIFETIME_CAMPAIGN_END, active: true }
afterEach(() => { cleanup(); vi.useRealTimers() })
describe('lifetime campaign', () => {
  it('uses Monday 23:59 Brasília, independent of device timezone', () => {
    expect(new Date(LIFETIME_CAMPAIGN_END).toLocaleString('en-GB', { timeZone: 'America/Sao_Paulo', weekday: 'long', hour: '2-digit', minute: '2-digit' })).toBe('Monday 23:59')
  })
  it('rejects stale active responses after expiry, future starts and sold out plans', () => {
    expect(currentLifetimePromos([promo], Date.parse(LIFETIME_CAMPAIGN_END))).toEqual([])
    expect(currentLifetimePromos([promo], Date.parse('2026-09-26T00:00:00Z'))).toEqual([])
    expect(currentLifetimePromos([{ ...promo, remaining: 0 }], Date.parse('2026-09-28T00:00:00Z'))).toEqual([])
  })
  it('counts down in seconds and removes the buying controls at expiry', () => {
    vi.useFakeTimers()
    vi.setSystemTime(Date.parse(LIFETIME_CAMPAIGN_END) - 2000)
    const { container } = render(<LifetimePromoBand promos={[promo]} onBuy={vi.fn()} />)
    expect(container.textContent).toContain('00:00:02')
    act(() => vi.advanceTimersByTime(1000))
    expect(container.textContent).toContain('00:00:01')
    act(() => vi.advanceTimersByTime(1000))
    expect(container.querySelector('button')).toBeNull()
    expect(promoCountdownLabel(LIFETIME_CAMPAIGN_END, Date.now())).toBeNull()
  })
})
