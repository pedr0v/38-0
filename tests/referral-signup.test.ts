// @vitest-environment jsdom
import './dom-setup'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ getSupabase: vi.fn() }))
vi.mock('../src/lib/supabase', () => ({ getSupabase: mocks.getSupabase }))

import {
  captureReferralLink, claimPendingReferral, pendingReferralCode, prepareReferralSignup,
  saveReferralDraft,
} from '../src/referrals'

const TOKEN = '11111111-1111-4111-8111-111111111111'
const LATER = '22222222-2222-4222-8222-222222222222'
// supabase-js answers a call with a builder: awaited as it is, or after abortSignal().
const builder = (rpc: (...args: never[]) => Promise<unknown>) => (...args: unknown[]) => {
  const answer = rpc(...args as never[])
  return Object.assign(answer, { abortSignal: () => answer })
}
const expires = () => new Date(Date.now() + 60_000).toISOString()

beforeEach(() => {
  localStorage.clear()
  vi.clearAllMocks()
})

describe('signup referral intent', () => {
  it('saves the link before email OTP, reuses its immutable intent on retry, and claims after authentication', async () => {
    const rpc = vi.fn(async (name: string) => name === 'referral_begin_signup'
      ? { data: { status: 'issued', token: TOKEN, expires_at: expires() }, error: null }
      : { data: { status: 'applied', code: 'GOAL-20' }, error: null })
    mocks.getSupabase.mockResolvedValue({
      rpc: builder(rpc),
      auth: { getSession: async () => ({ data: { session: { user: { id: 'new-user' } } } }) },
    })
    expect(captureReferralLink('?ref=goal-20')).toBe('GOAL-20')
    expect(await prepareReferralSignup('email', ' New@Example.com ')).toBe(TOKEN)
    expect(rpc).toHaveBeenCalledWith('referral_begin_signup', {
      p_code: 'GOAL-20', p_source: 'link', p_flow: 'email', p_email: 'new@example.com',
    })
    expect(await prepareReferralSignup('email', 'new@example.com')).toBe(TOKEN)
    expect(rpc).toHaveBeenCalledTimes(1)
    expect(await claimPendingReferral()).toEqual({ ok: true, status: 'applied', code: 'GOAL-20' })
    expect(rpc).toHaveBeenLastCalledWith('referral_claim_signup', { p_token: TOKEN })
    expect(pendingReferralCode()).toBeNull()
    expect(await claimPendingReferral()).toBeNull()
  })

  it('automatically saves edits and starts Apple and Google intents before OAuth redirects', async () => {
    let sequence = 0
    const rpc = vi.fn(async (name: string) => name === 'referral_begin_signup'
      ? { data: { status: 'issued', token: ++sequence === 1 ? TOKEN : LATER, expires_at: expires() }, error: null }
      : { data: { status: 'not-new-account' }, error: null })
    mocks.getSupabase.mockResolvedValue({
      rpc: builder(rpc),
      auth: { getSession: async () => ({ data: { session: { user: { id: 'existing-user' } } } }) },
    })
    captureReferralLink('?ref=initial-1')
    expect(saveReferralDraft(' creator-7 ')).toBe('CREATOR-7')
    expect(pendingReferralCode()).toBe('CREATOR-7')
    expect(await prepareReferralSignup('apple')).toBe(TOKEN)
    expect(rpc).toHaveBeenCalledWith('referral_begin_signup', {
      p_code: 'CREATOR-7', p_source: 'manual', p_flow: 'apple', p_email: null,
    })
    expect(await prepareReferralSignup('google')).toBe(LATER)
    expect(rpc).toHaveBeenLastCalledWith('referral_begin_signup', {
      p_code: 'CREATOR-7', p_source: 'manual', p_flow: 'google', p_email: null,
    })
    expect(await claimPendingReferral()).toMatchObject({ status: 'not-new-account' })
    expect(pendingReferralCode()).toBeNull()
  })

  it('drops stale or edited intents and never claims an arbitrary code from storage', async () => {
    const rpc = vi.fn(async () => ({ data: { status: 'issued', token: TOKEN, expires_at: new Date(Date.now() - 1000).toISOString() }, error: null }))
    mocks.getSupabase.mockResolvedValue({
      rpc: builder(rpc),
      auth: { getSession: async () => ({ data: { session: { user: { id: 'user' } } } }) },
    })
    saveReferralDraft('CREATOR-7')
    expect(await prepareReferralSignup('email', 'new@example.com')).toBe(TOKEN)
    expect(await claimPendingReferral()).toBeNull()
    expect(pendingReferralCode()).toBeNull()
    captureReferralLink('?ref=OLD-10')
    localStorage.setItem('38-0:pending-influencer-at:v1', String(Date.now() - 8 * 24 * 60 * 60 * 1000))
    expect(captureReferralLink('?ref=NEW-10')).toBe('NEW-10')
    expect(rpc).toHaveBeenCalledTimes(1)
    saveReferralDraft('CREATOR-7')
    expect(saveReferralDraft('')).toBeNull()
    expect(pendingReferralCode()).toBeNull()
    saveReferralDraft('LEFTOVER-7')
    expect(await claimPendingReferral()).toBeNull()
    expect(pendingReferralCode()).toBeNull()
  })

  it('fails open on intent service errors and retains a claim token for retry', async () => {
    const rpc = vi.fn().mockResolvedValueOnce({ data: null, error: { code: 'NETWORK' } })
      .mockResolvedValueOnce({ data: { status: 'issued', token: TOKEN, expires_at: expires() }, error: null })
      .mockResolvedValueOnce({ data: null, error: { code: 'NETWORK', message: 'temporary' } })
      .mockResolvedValueOnce({ data: { status: 'applied' }, error: null })
    mocks.getSupabase.mockResolvedValue({
      rpc: builder(rpc),
      auth: { getSession: async () => ({ data: { session: { user: { id: 'new-user' } } } }) },
    })
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
    saveReferralDraft('CREATOR-7')
    expect(await prepareReferralSignup('email', 'new@example.com')).toBeNull()
    expect(await prepareReferralSignup('email', 'new@example.com')).toBe(TOKEN)
    expect(await claimPendingReferral()).toEqual({ ok: false, error: 'temporary' })
    expect(pendingReferralCode()).toBe('CREATOR-7')
    expect(await claimPendingReferral()).toMatchObject({ ok: true, status: 'applied' })
    expect(pendingReferralCode()).toBeNull()
    expect(warning).toHaveBeenCalled()
    warning.mockRestore()
  })

  it('goes on without an intent when the service never answers, and asks again on the next try', async () => {
    vi.useFakeTimers()
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      let signal: AbortSignal | undefined
      const never = new Promise<never>(() => {})
      const rpc = () => Object.assign(never, { abortSignal: (given: AbortSignal) => { signal = given; return never } })
      mocks.getSupabase.mockResolvedValue({ rpc })
      saveReferralDraft('CREATOR-7')
      const settled = vi.fn()
      void prepareReferralSignup('google').then(settled)
      await vi.advanceTimersByTimeAsync(7_999)
      expect(settled).not.toHaveBeenCalled()
      expect(signal?.aborted).toBe(false)
      await vi.advanceTimersByTimeAsync(1)
      expect(settled).toHaveBeenCalledExactlyOnceWith(null)
      expect(signal?.aborted).toBe(true)
      expect(pendingReferralCode()).toBe('CREATOR-7')

      mocks.getSupabase.mockResolvedValue({
        rpc: builder(async () => ({ data: { status: 'issued', token: TOKEN, expires_at: expires() }, error: null })),
      })
      expect(await prepareReferralSignup('google')).toBe(TOKEN)
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      warning.mockRestore()
      vi.useRealTimers()
    }
  })
})
