// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AdminReferrals } from '../src/components/AdminReferrals'

const fetchAdminReferrals = vi.fn()
const createAdminReferralCode = vi.fn()
const recordAdminReferralPayout = vi.fn()
const setAdminReferralCodeActive = vi.fn()
vi.mock('../src/admin', () => ({
  fetchAdminReferrals: (...args: unknown[]) => fetchAdminReferrals(...args),
  createAdminReferralCode: (...args: unknown[]) => createAdminReferralCode(...args),
  recordAdminReferralPayout: (...args: unknown[]) => recordAdminReferralPayout(...args),
  setAdminReferralCodeActive: (...args: unknown[]) => setAdminReferralCodeActive(...args),
}))

const fixture = {
  codes: [{ id: 'code-id', code: 'GOAL-20', influencer_name: 'Creator', influencer_email: 'creator@example.com', active: true, commission_bps: 2000, created_at: '2026-09-01T00:00:00Z' }],
  attributions: [{ user_id: 'buyer', code_id: 'code-id', source: 'link', attributed_at: '2026-09-01T00:00:00Z' }],
  purchases: [{ user_id: 'buyer', code_id: 'code-id', provider: 'asaas', payment_key: 'pay-1', amount: 10, currency: 'BRL', commission: 2, refunded_amount: 0, purchased_at: '2026-09-01T01:00:00Z', reversed_at: null, reversal_reason: null }],
  payouts: [{ id: 'payout-1', code_id: 'code-id', currency: 'BRL', amount: 1, external_reference: 'bank-1', note: null, paid_at: '2026-09-02T01:00:00Z', recorded_by: 'admin@example.com' }],
}

describe('admin referral dashboard', () => {
  afterEach(cleanup)
  beforeEach(() => {
    vi.clearAllMocks()
    fetchAdminReferrals.mockResolvedValue({ ok: true, data: fixture })
  })

  it('shows share link, attributed buyers, first sale, and the unpaid balance', async () => {
    render(<AdminReferrals />)
    expect((await screen.findByRole('link', { name: /ref=GOAL-20/i })).getAttribute('href')).toBe(`${location.origin}/?ref=GOAL-20`)
    expect(screen.getByText('Creator')).toBeTruthy()
    expect(screen.getByText('pay-1')).toBeTruthy()
    expect(screen.getByText('Creator').closest('tr')?.textContent).toContain('R$\u00a01,00')
  })

  it('requires influencer email and records an external payout reference', async () => {
    render(<AdminReferrals />)
    await screen.findByText('Creator')
    const create = screen.getByRole('button', { name: /create code/i }) as HTMLButtonElement
    expect(create.disabled).toBe(true)
    fireEvent.change(screen.getByLabelText('Influencer'), { target: { value: 'Another Creator' } })
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'another@example.com' } })
    expect(create.disabled).toBe(false)
    recordAdminReferralPayout.mockResolvedValue({ ok: true, data: { payout_id: 'next' } })
    fireEvent.change(screen.getByLabelText('Code'), { target: { value: 'code-id' } })
    fireEvent.change(screen.getByLabelText('Amount'), { target: { value: '1' } })
    fireEvent.change(screen.getByLabelText('Receipt / reference'), { target: { value: 'transfer-2' } })
    fireEvent.click(screen.getByRole('button', { name: 'Record payout' }))
    await waitFor(() => expect(recordAdminReferralPayout).toHaveBeenCalledWith(expect.objectContaining({ codeId: 'code-id', currency: 'BRL', amount: 1, reference: 'transfer-2' })))
  })
})
