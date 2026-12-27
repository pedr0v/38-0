// @vitest-environment jsdom
import './dom-setup'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Session } from '@supabase/supabase-js'

const mocks = vi.hoisted(() => ({
  getSupabase: vi.fn(),
  syncTrophyRoom: vi.fn(async () => ({ ok: true })),
  pushTrophyRoom: vi.fn(async () => {}),
  nativeAppBuild: false,
  loadAdSense: vi.fn(async () => 'loaded'),
}))

vi.mock('../src/ads', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/ads')>(),
  loadAdSense: mocks.loadAdSense,
}))

vi.mock('../src/lib/supabase', () => ({ cloudEnabled: true, getSupabase: mocks.getSupabase }))
vi.mock('../src/cloud', () => ({ syncTrophyRoom: mocks.syncTrophyRoom, pushTrophyRoom: mocks.pushTrophyRoom }))
vi.mock('../src/native', () => ({
  isNativeApp: () => false,
  isNativeExperience: () => false,
  nativeStoreProvider: () => null,
  get NATIVE_APP_BUILD() { return mocks.nativeAppBuild },
  NATIVE_AUTH_REDIRECT: 'zero38://auth/callback',
}))
vi.mock('../src/nativeBilling', () => ({
  NATIVE_PURCHASE_SYNCED: 'native-purchase-synced',
  nativeBillingConfigured: () => false,
  setNativeStoreUserId: vi.fn(),
  syncNativePurchases: vi.fn(async () => {}),
}))

import { AuthProvider } from '../src/auth'
import { useAuth } from '../src/authContext'
import { PaperInsert } from '../src/components/PaperInsert'
import { AD_SLOTS } from '../src/ads'
import { rememberManualReferral } from '../src/referrals'

function session(userId: string): Session {
  return { user: { id: userId, email: `${userId}@test.local` } } as Session
}

// supabase-js answers a call with a builder: awaited as it is, or after abortSignal().
function builder<Args extends unknown[]>(rpc: (...args: Args) => Promise<unknown>) {
  return (...args: Args) => {
    const answer = rpc(...args)
    return Object.assign(answer, { abortSignal: () => answer })
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

function AuthProbe() {
  const auth = useAuth()
  return <div data-testid="auth-state">{auth.userId ?? 'none'}|{auth.displayName ?? 'none'}|{auth.paid ? 'paid' : 'free'}</div>
}

function MembershipProbe() {
  const auth = useAuth()
  return <>
    <span data-testid="membership-state">{String(auth.membershipReady)}|{String(auth.paid)}</span>
    <button onClick={() => void auth.refreshProfile()}>refresh</button>
    <PaperInsert slot={AD_SLOTS.footer} />
  </>
}

function OAuthProbe() {
  const auth = useAuth()
  const [result, setResult] = useState('idle')
  const signIn = async (provider: 'apple' | 'google') => {
    const next = provider === 'apple' ? await auth.signInWithApple() : await auth.signInWithGoogle()
    setResult(`${provider}:${next.ok ? 'ok' : next.error ?? 'error'}`)
  }
  return (
    <>
      <button onClick={() => void signIn('apple')}>apple</button>
      <button onClick={() => void signIn('google')}>google</button>
      <span data-testid="oauth-result">{result}</span>
    </>
  )
}

function EmailCredentialProbe({ token, email = 'review@38zero.com.br' }: { token: string; email?: string }) {
  const auth = useAuth()
  const [result, setResult] = useState('idle')
  return (
    <>
      <button onClick={() => void auth.verifyEmailCode(email, token).then((next) => {
        setResult(next.ok ? 'ok' : next.error ?? 'error')
      })}>verify</button>
      <span data-testid="email-credential-result">{result}</span>
    </>
  )
}

function SendEmailProbe() {
  const auth = useAuth()
  const [result, setResult] = useState('idle')
  return (
    <>
      <button onClick={() => void auth.signInWithEmail(' REVIEW@38ZERO.COM.BR ').then((next) => {
        setResult(next.ok ? 'ok' : next.error ?? 'error')
      })}>send</button>
      <span data-testid="send-email-result">{result}</span>
    </>
  )
}

function ReferralSignupProbe() {
  const auth = useAuth()
  return <>
    <button onClick={() => void auth.signInWithEmail('new@example.com')}>email signup</button>
    <button onClick={() => void auth.signInWithGoogle()}>google signup</button>
    <button onClick={() => void auth.signInWithApple()}>apple signup</button>
  </>
}

function ProfileProbe() {
  const auth = useAuth()
  const [nameResult, setNameResult] = useState('idle')
  return <>
    <span data-testid="profile-state">{[
      auth.userId ?? 'none', String(auth.membershipReady), String(auth.paid), auth.paidUntil ?? 'none', auth.renewsAt ?? 'none',
      auth.displayName ?? 'none', auth.displayNameChangedAt ?? 'none', auth.favoriteClub ?? 'none', String(auth.favoriteClubPrompted),
    ].join('|')}</span>
    <button onClick={() => void auth.refreshProfile()}>refresh</button>
    <button onClick={() => void auth.updateDisplayName('New Name').then((next) => setNameResult(`${String(next.ok)}:${next.error ?? ''}:${next.nextDisplayNameChangeAt ?? ''}`))}>rename</button>
    <span data-testid="name-result">{nameResult}</span>
  </>
}

function RefreshProbe() {
  const auth = useAuth()
  const [result, setResult] = useState('idle')
  return <>
    <span data-testid="resolved-state">{String(auth.paidResolved)}|{String(auth.membershipReady)}|{String(auth.paid)}</span>
    <button onClick={() => void auth.refreshProfile().then((next) => setResult(String(next)))}>refresh and read</button>
    <span data-testid="refresh-result">{result}</span>
  </>
}

function profileClient(maybeSingle: ReturnType<typeof vi.fn>, signedIn: Session | null = session('player'), invoke = vi.fn()) {
  return {
    auth: {
      getSession: vi.fn(async () => ({ data: { session: signedIn } })),
      onAuthStateChange: vi.fn(() => ({ data: { subscription: { unsubscribe: vi.fn() } } })),
    },
    functions: { invoke },
    from: vi.fn(() => ({ select: () => ({ eq: () => ({ maybeSingle }) }) })),
  }
}

describe('AuthProvider profile and function answers', () => {
  const future = new Date(Date.now() + 30 * 86_400_000).toISOString()

  beforeEach(() => {
    localStorage.clear()
    localStorage.setItem('sb-test-auth-token', '{}')
    vi.clearAllMocks()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    mocks.nativeAppBuild = false
  })

  it('reads every field of a valid profile row of a signed-in account', async () => {
    const maybeSingle = vi.fn().mockResolvedValue({
      data: {
        paid: true, paid_until: future, renews_at: null, display_name: 'Valid Name',
        display_name_changed_at: '2026-11-01T00:00:00.000Z', favorite_club: 'club-x', favorite_club_prompted_at: '2026-11-02T00:00:00.000Z',
      },
      error: null,
    })
    mocks.getSupabase.mockResolvedValue(profileClient(maybeSingle))
    render(<AuthProvider><ProfileProbe /></AuthProvider>)
    await waitFor(() => expect(screen.getByTestId('profile-state').textContent).toBe(
      `player|true|true|${future}|${future}|Valid Name|2026-11-01T00:00:00.000Z|club-x|true`,
    ))
  })

  // The screens call string methods on these fields (AccountModal trims the name): a number or an object
  // in a text column used to crash the whole app right after sign-in.
  it.each([
    ['numbers', 12345],
    ['objects', { name: 'Club' }],
    ['booleans', true],
    ['arrays', ['Club']],
  ])('reads text columns holding %s as absent, and keeps the app up', async (_kind, wrong) => {
    const maybeSingle = vi.fn().mockResolvedValue({
      data: {
        paid: true, paid_until: wrong, renews_at: wrong, patron_until: wrong, discord_id: wrong, display_name: wrong,
        display_name_changed_at: wrong, favorite_club: wrong, favorite_club_prompted_at: '2026-11-02T00:00:00.000Z',
      },
      error: null,
    })
    mocks.getSupabase.mockResolvedValue(profileClient(maybeSingle))
    function TrimProbe() {
      const auth = useAuth()
      return <span data-testid="trimmed">{[auth.displayName?.trim() ?? 'none', auth.favoriteClub?.trim() ?? 'none', auth.discordId?.trim() ?? 'none', String(auth.patron)].join('|')}</span>
    }
    render(<AuthProvider><ProfileProbe /><TrimProbe /></AuthProvider>)
    // A paid flag with an unreadable end keeps the access (fail open): no end reads as no expiry.
    await waitFor(() => expect(screen.getByTestId('profile-state').textContent).toBe('player|true|true|none|none|none|none|none|true'))
    expect(screen.getByTestId('trimmed').textContent).toBe('none|none|none|false')
  })

  // A text that is no date must not cut a member's access (fail open), nor reach a screen as a date.
  it.each(['not-a-date', '', '2026-13-45'])('reads date columns holding the unreadable text %j as absent, and keeps the paid access', async (unreadable) => {
    const maybeSingle = vi.fn().mockResolvedValueOnce({
      data: { paid: true, paid_until: unreadable, renews_at: unreadable, patron_until: unreadable },
      error: null,
    })
    mocks.getSupabase.mockResolvedValue(profileClient(maybeSingle))
    function DateProbe() {
      const auth = useAuth()
      return <span data-testid="dates">{[String(auth.patron), auth.patronUntil ?? 'none', String(auth.lifetimeMember)].join('|')}</span>
    }
    render(<AuthProvider><ProfileProbe /><DateProbe /></AuthProvider>)
    await waitFor(() => expect(screen.getByTestId('profile-state').textContent).toBe('player|true|true|none|none|none|none|none|true'))
    expect(screen.getByTestId('dates').textContent).toBe('false|none|false')
    // One unreadable column does not take the readable ones with it.
    maybeSingle.mockResolvedValueOnce({ data: { paid: true, paid_until: future, renews_at: unreadable, patron_until: future }, error: null })
    fireEvent.click(screen.getByRole('button', { name: 'refresh' }))
    await waitFor(() => expect(screen.getByTestId('profile-state').textContent).toBe(`player|true|true|${future}|${future}|none|none|none|true`))
    expect(screen.getByTestId('dates').textContent).toBe(`true|${future}|false`)
    // A readable end in the past still ends the access.
    maybeSingle.mockResolvedValueOnce({ data: { paid: true, paid_until: '2020-01-01T00:00:00.000Z', patron_until: unreadable }, error: null })
    fireEvent.click(screen.getByRole('button', { name: 'refresh' }))
    await waitFor(() => expect(screen.getByTestId('profile-state').textContent).toBe('player|true|false|2020-01-01T00:00:00.000Z|2020-01-01T00:00:00.000Z|none|none|none|true'))
    expect(screen.getByTestId('dates').textContent).toBe('false|none|false')
  })

  it('keeps the good text columns of a row whose other columns have the wrong type', async () => {
    const maybeSingle = vi.fn().mockResolvedValue({
      data: { paid: false, display_name: 'Valid Name', display_name_changed_at: 5, favorite_club: 'club-x', favorite_club_prompted_at: null },
      error: null,
    })
    mocks.getSupabase.mockResolvedValue(profileClient(maybeSingle))
    render(<AuthProvider><ProfileProbe /></AuthProvider>)
    await waitFor(() => expect(screen.getByTestId('profile-state').textContent).toBe('player|true|false|none|none|Valid Name|none|club-x|false'))
  })

  it('takes renewsAt from renews_at, and falls back to paid_until only without it', async () => {
    const renews = new Date(Date.now() + 10 * 86_400_000).toISOString()
    const maybeSingle = vi.fn().mockResolvedValueOnce({ data: { paid: true, paid_until: future, renews_at: renews }, error: null })
    mocks.getSupabase.mockResolvedValue(profileClient(maybeSingle))
    render(<AuthProvider><ProfileProbe /></AuthProvider>)
    await waitFor(() => expect(screen.getByTestId('profile-state').textContent).toBe(`player|true|true|${future}|${renews}|none|none|none|true`))
    maybeSingle.mockResolvedValueOnce({ data: { paid: true, paid_until: future }, error: null })
    fireEvent.click(screen.getByRole('button', { name: 'refresh' }))
    await waitFor(() => expect(screen.getByTestId('profile-state').textContent).toBe(`player|true|true|${future}|${future}|none|none|none|true`))
  })

  it.each([
    ['missing', { data: null, error: null }, 'missing-profile'],
    ['failed', { data: null, error: { code: 'network-error' } }, 'network-error'],
    ['failed without a code', { data: { paid: true }, error: {} }, 'malformed-profile'],
  ])('resolves the membership request of a %s profile without confirming membership', async (_kind, answer, logged) => {
    const maybeSingle = vi.fn().mockResolvedValue(answer)
    mocks.getSupabase.mockResolvedValue(profileClient(maybeSingle))
    render(<AuthProvider><RefreshProbe /></AuthProvider>)
    // Signed out also reads as resolved: wait for the profile answer before reading the state.
    await waitFor(() => expect(console.warn).toHaveBeenCalledWith('[auth] profile unavailable:', logged))
    expect(screen.getByTestId('resolved-state').textContent).toBe('true|false|false')
  })

  it('returns the confirmed membership from a refresh whose profile is unavailable', async () => {
    const maybeSingle = vi.fn().mockResolvedValueOnce({ data: { paid: true }, error: null })
    mocks.getSupabase.mockResolvedValue(profileClient(maybeSingle))
    render(<AuthProvider><RefreshProbe /></AuthProvider>)
    await waitFor(() => expect(screen.getByTestId('resolved-state').textContent).toBe('true|true|true'))
    maybeSingle.mockResolvedValueOnce({ data: null, error: { code: 'network-error' } })
    fireEvent.click(screen.getByRole('button', { name: 'refresh and read' }))
    await waitFor(() => expect(screen.getByTestId('refresh-result').textContent).toBe('true'))
    maybeSingle.mockResolvedValueOnce({ data: 'not a row', error: null })
    fireEvent.click(screen.getByRole('button', { name: 'refresh and read' }))
    await waitFor(() => expect(maybeSingle).toHaveBeenCalledTimes(3))
    await waitFor(() => expect(screen.getByTestId('refresh-result').textContent).toBe('true'))
    expect(screen.getByTestId('resolved-state').textContent).toBe('true|true|true')
  })

  it('asks for the favorite club only when the row has the column and no answer', async () => {
    const maybeSingle = vi.fn().mockResolvedValue({ data: { paid: false, favorite_club_prompted_at: null }, error: null })
    mocks.getSupabase.mockResolvedValue(profileClient(maybeSingle))
    render(<AuthProvider><ProfileProbe /></AuthProvider>)
    await waitFor(() => expect(screen.getByTestId('profile-state').textContent).toBe('player|true|false|none|none|none|none|none|false'))
  })

  it('reads no profile when there is no session', async () => {
    const maybeSingle = vi.fn()
    mocks.getSupabase.mockResolvedValue(profileClient(maybeSingle, null))
    render(<AuthProvider><ProfileProbe /></AuthProvider>)
    // Signed out is a resolved free state: nothing to read.
    await waitFor(() => expect(screen.getByTestId('profile-state').textContent).toBe('none|true|false|none|none|none|none|none|true'))
    expect(maybeSingle).not.toHaveBeenCalled()
  })

  it('treats a malformed first profile answer like a missing profile: membership stays unknown and ads blocked', async () => {
    const maybeSingle = vi.fn().mockResolvedValue({ data: 'not a row', error: null })
    mocks.getSupabase.mockResolvedValue(profileClient(maybeSingle))
    const view = render(<AuthProvider><ProfileProbe /><MembershipProbe /></AuthProvider>)
    await waitFor(() => expect(maybeSingle).toHaveBeenCalledOnce())
    await act(async () => { await Promise.resolve() })
    expect(screen.getByTestId('membership-state').textContent).toBe('false|false')
    expect(view.container.querySelector('.ad-slot')).toBeNull()
    expect(console.warn).toHaveBeenCalledWith('[auth] profile unavailable:', 'malformed-profile')
  })

  it('keeps a confirmed membership when a later profile answer is malformed (fail open)', async () => {
    const maybeSingle = vi.fn().mockResolvedValueOnce({ data: { paid: true, display_name: 'Member' }, error: null })
    mocks.getSupabase.mockResolvedValue(profileClient(maybeSingle))
    render(<AuthProvider><ProfileProbe /></AuthProvider>)
    await waitFor(() => expect(screen.getByTestId('profile-state').textContent).toBe('player|true|true|none|none|Member|none|none|true'))
    maybeSingle.mockResolvedValueOnce({ data: 42, error: null })
    fireEvent.click(screen.getAllByRole('button', { name: 'refresh' })[0])
    await waitFor(() => expect(maybeSingle).toHaveBeenCalledTimes(2))
    await act(async () => { await Promise.resolve() })
    expect(screen.getByTestId('profile-state').textContent).toBe('player|true|true|none|none|Member|none|none|true')
    expect(console.warn).toHaveBeenCalledWith('[auth] profile unavailable:', 'malformed-profile')
  })

  it('renames through profile-name and reads its answer, its error and a malformed body', async () => {
    const maybeSingle = vi.fn().mockResolvedValue({ data: { paid: false, display_name: 'Old Name' }, error: null })
    const invoke = vi.fn()
      .mockResolvedValueOnce({ data: null, error: { message: 'Edge Function returned a non-2xx status code', context: {} } })
      .mockResolvedValueOnce({ data: 'ok', error: null })
      .mockResolvedValueOnce({ data: { ok: false, error: 'name-cooldown', nextDisplayNameChangeAt: future }, error: null })
      .mockResolvedValueOnce({ data: { ok: true, displayName: 'New Name', displayNameChangedAt: '2026-12-20T00:00:00.000Z' }, error: null })
    mocks.getSupabase.mockResolvedValue(profileClient(maybeSingle, session('player'), invoke))
    render(<AuthProvider><ProfileProbe /></AuthProvider>)
    await waitFor(() => expect(screen.getByTestId('profile-state').textContent).toContain('|Old Name|'))
    const rename = async (expected: string) => {
      fireEvent.click(screen.getByRole('button', { name: 'rename' }))
      await waitFor(() => expect(screen.getByTestId('name-result').textContent).toBe(expected))
    }
    await rename('false:Edge Function returned a non-2xx status code:')
    await rename('false:display-name-failed:')
    await rename(`false:name-cooldown:${future}`)
    expect(screen.getByTestId('profile-state').textContent).toContain('|Old Name|none|')
    await rename('true::')
    expect(screen.getByTestId('profile-state').textContent).toContain('|New Name|2026-12-20T00:00:00.000Z|')
    expect(invoke).toHaveBeenCalledWith('profile-name', { body: { displayName: 'New Name' } })
  })

  it('reports a review-login error by its cause and an answer without a token as unavailable', async () => {
    const verifyOtp = vi.fn()
    const invoke = vi.fn()
      .mockResolvedValueOnce({ data: null, error: { message: 'Failed to send a request to the Edge Function', context: new TypeError('Failed to fetch: backend unavailable') } })
      .mockResolvedValueOnce({ data: {}, error: null })
    mocks.getSupabase.mockResolvedValue({ ...profileClient(vi.fn(), null, invoke), auth: { ...profileClient(vi.fn(), null).auth, verifyOtp } })
    render(<AuthProvider><EmailCredentialProbe token="12345678" /></AuthProvider>)
    const verify = async (expected: string) => {
      fireEvent.click(screen.getByRole('button', { name: 'verify' }))
      await waitFor(() => expect(screen.getByTestId('email-credential-result').textContent).toBe(expected))
    }
    await verify('Failed to fetch: backend unavailable')
    await verify('review-login-unavailable')
    expect(invoke).toHaveBeenCalledTimes(2)
    expect(verifyOtp).not.toHaveBeenCalled()
  })
})

describe('AuthProvider identity isolation', () => {
  beforeEach(() => {
    localStorage.clear()
    localStorage.setItem('sb-test-auth-token', '{}')
    vi.clearAllMocks()
    mocks.nativeAppBuild = false
  })

  it('issues an intent before email OTP and both OAuth starts, binding the email token to signup metadata', async () => {
    rememberManualReferral('CREATOR-7')
    const rpc = vi.fn(async (_name: string, input: { p_flow: string }) => ({
      data: { status: 'issued', token: `${input.p_flow}-intent`, expires_at: new Date(Date.now() + 60_000).toISOString() }, error: null,
    }))
    const signInWithOtp = vi.fn<(input: unknown) => Promise<{ error: null }>>(async () => ({ error: null }))
    const signInWithOAuth = vi.fn<(input: unknown) => Promise<{ data: { url: string }; error: null }>>(async () => ({ data: { url: 'https://auth.example' }, error: null }))
    mocks.getSupabase.mockResolvedValue({
      rpc: builder(rpc),
      auth: {
        getSession: vi.fn(async () => ({ data: { session: null } })),
        onAuthStateChange: vi.fn(() => ({ data: { subscription: { unsubscribe: vi.fn() } } })),
        signInWithOtp, signInWithOAuth,
      },
    })
    render(<AuthProvider><ReferralSignupProbe /></AuthProvider>)
    fireEvent.click(screen.getByRole('button', { name: 'email signup' }))
    await waitFor(() => expect(signInWithOtp).toHaveBeenCalledOnce())
    expect(rpc).toHaveBeenCalledWith('referral_begin_signup', {
      p_code: 'CREATOR-7', p_source: 'manual', p_flow: 'email', p_email: 'new@example.com',
    })
    expect(signInWithOtp.mock.calls[0][0]).toMatchObject({
      email: 'new@example.com', options: { shouldCreateUser: true, data: { referral_signup_intent: 'email-intent' } },
    })
    expect(rpc.mock.invocationCallOrder[0]).toBeLessThan(signInWithOtp.mock.invocationCallOrder[0])
    for (const provider of ['google', 'apple'] as const) {
      fireEvent.click(screen.getByRole('button', { name: `${provider} signup` }))
      await waitFor(() => expect(signInWithOAuth).toHaveBeenCalledTimes(provider === 'google' ? 1 : 2))
      expect(rpc).toHaveBeenCalledWith('referral_begin_signup', {
        p_code: 'CREATOR-7', p_source: 'manual', p_flow: provider, p_email: null,
      })
      expect(signInWithOAuth).toHaveBeenLastCalledWith({
        provider,
        options: { redirectTo: `${window.location.origin}?referral_signup_intent=${provider}-intent` },
      })
    }
  })

  it('claims the stored intent after an OAuth redirect resolves the new session', async () => {
    rememberManualReferral('CREATOR-7')
    let callback: ((event: string, session: Session | null) => void) | null = null
    let currentSession: Session | null = null
    const rpc = vi.fn(async (name: string) => name === 'referral_begin_signup'
      ? { data: { status: 'issued', token: '33333333-3333-4333-8333-333333333333', expires_at: new Date(Date.now() + 60_000).toISOString() }, error: null }
      : { data: { status: 'applied', code: 'CREATOR-7' }, error: null })
    mocks.getSupabase.mockResolvedValue({
      rpc: builder(rpc),
      auth: {
        getSession: vi.fn(async () => ({ data: { session: currentSession } })),
        onAuthStateChange: vi.fn((listener: (event: string, session: Session | null) => void) => {
          callback = listener
          return { data: { subscription: { unsubscribe: vi.fn() } } }
        }),
        signInWithOAuth: vi.fn(async () => ({ data: { url: 'https://auth.example' }, error: null })),
      },
      from: vi.fn(() => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { paid: false }, error: null }) }) }) })),
    })
    render(<AuthProvider><ReferralSignupProbe /></AuthProvider>)
    fireEvent.click(screen.getByRole('button', { name: 'google signup' }))
    await waitFor(() => expect(rpc).toHaveBeenCalledWith('referral_begin_signup', expect.objectContaining({ p_flow: 'google' })))
    await waitFor(() => expect(callback).not.toBeNull())
    currentSession = session('new-google-user')
    act(() => { callback?.('SIGNED_IN', currentSession) })
    await waitFor(() => expect(rpc).toHaveBeenCalledWith('referral_claim_signup', {
      p_token: '33333333-3333-4333-8333-333333333333',
    }))
  })

  it('puts the signup token in the native OAuth callback before Apple starts', async () => {
    mocks.nativeAppBuild = true
    rememberManualReferral('CREATOR-7')
    const rpc = vi.fn(async () => ({
      data: { status: 'issued', token: 'apple-intent', expires_at: new Date(Date.now() + 60_000).toISOString() }, error: null,
    }))
    const signInWithOAuth = vi.fn(async () => ({ data: { url: null }, error: null }))
    mocks.getSupabase.mockResolvedValue({
      rpc: builder(rpc),
      auth: {
        getSession: vi.fn(async () => ({ data: { session: null } })),
        onAuthStateChange: vi.fn(() => ({ data: { subscription: { unsubscribe: vi.fn() } } })),
        signInWithOAuth,
      },
    })
    render(<AuthProvider><ReferralSignupProbe /></AuthProvider>)
    fireEvent.click(screen.getByRole('button', { name: 'apple signup' }))
    await waitFor(() => expect(signInWithOAuth).toHaveBeenCalledOnce())
    expect(signInWithOAuth).toHaveBeenCalledWith({
      provider: 'apple',
      options: { redirectTo: 'zero38://auth/callback?referral_signup_intent=apple-intent', skipBrowserRedirect: true },
    })
  })

  it('blocks ads until membership resolves and preserves membership after a failed refresh', async () => {
    const profile = deferred<{ data: Record<string, unknown> }>()
    const maybeSingle = vi.fn().mockReturnValueOnce(profile.promise)
    mocks.getSupabase.mockResolvedValue({
      auth: {
        getSession: vi.fn(async () => ({ data: { session: session('member') } })),
        onAuthStateChange: vi.fn(() => ({ data: { subscription: { unsubscribe: vi.fn() } } })),
      },
      from: vi.fn(() => ({ select: () => ({ eq: () => ({ maybeSingle }) }) })),
    })
    const view = render(<AuthProvider><MembershipProbe /></AuthProvider>)
    await waitFor(() => expect(maybeSingle).toHaveBeenCalledOnce())
    expect(screen.getByTestId('membership-state').textContent).toBe('false|false')
    expect(view.container.querySelector('.ad-slot')).toBeNull()
    expect(mocks.loadAdSense).not.toHaveBeenCalled()

    await act(async () => { profile.resolve({ data: { paid: true } }) })
    expect(screen.getByTestId('membership-state').textContent).toBe('true|true')
    maybeSingle.mockResolvedValueOnce({ data: null, error: { code: 'network-error' } })
    fireEvent.click(screen.getByRole('button', { name: 'refresh' }))
    await waitFor(() => expect(maybeSingle).toHaveBeenCalledTimes(2))
    expect(screen.getByTestId('membership-state').textContent).toBe('true|true')
    expect(view.container.querySelector('.ad-slot')).toBeNull()
    expect(mocks.loadAdSense).not.toHaveBeenCalled()
  })

  it('keeps ads blocked after a missing profile and releases them after a confirmed free profile', async () => {
    const maybeSingle = vi.fn().mockResolvedValueOnce({ data: null, error: null })
    mocks.getSupabase.mockResolvedValue({
      auth: {
        getSession: vi.fn(async () => ({ data: { session: session('unknown') } })),
        onAuthStateChange: vi.fn(() => ({ data: { subscription: { unsubscribe: vi.fn() } } })),
      },
      from: vi.fn(() => ({ select: () => ({ eq: () => ({ maybeSingle }) }) })),
    })
    const view = render(<AuthProvider><MembershipProbe /></AuthProvider>)
    await waitFor(() => expect(maybeSingle).toHaveBeenCalledOnce())
    expect(view.container.querySelector('.ad-slot')).toBeNull()
    expect(mocks.loadAdSense).not.toHaveBeenCalled()
    maybeSingle.mockResolvedValueOnce({ data: { paid: false }, error: null })
    fireEvent.click(screen.getByRole('button', { name: 'refresh' }))
    await waitFor(() => expect(screen.getByTestId('membership-state').textContent).toBe('true|false'))
    expect(view.container.querySelector('.ad-slot')).not.toBeNull()
    await waitFor(() => expect(mocks.loadAdSense).toHaveBeenCalledOnce())
  })

  it('blocks ads when a stored session cannot be resolved', async () => {
    mocks.getSupabase.mockResolvedValue({
      auth: {
        getSession: vi.fn(async () => { throw new Error('offline') }),
        onAuthStateChange: vi.fn(() => ({ data: { subscription: { unsubscribe: vi.fn() } } })),
      },
    })
    const view = render(<AuthProvider><MembershipProbe /></AuthProvider>)
    await act(async () => { await Promise.resolve() })
    expect(screen.getByTestId('membership-state').textContent).toBe('false|false')
    expect(view.container.querySelector('.ad-slot')).toBeNull()
    expect(mocks.loadAdSense).not.toHaveBeenCalled()
  })

  it('ignores an older free profile response after a purchase refresh confirms membership', async () => {
    const oldProfile = deferred<{ data: Record<string, unknown> }>()
    const maybeSingle = vi.fn().mockReturnValueOnce(oldProfile.promise)
      .mockResolvedValueOnce({ data: { paid: true }, error: null })
    mocks.getSupabase.mockResolvedValue({
      auth: {
        getSession: vi.fn(async () => ({ data: { session: session('member') } })),
        onAuthStateChange: vi.fn(() => ({ data: { subscription: { unsubscribe: vi.fn() } } })),
      },
      from: vi.fn(() => ({ select: () => ({ eq: () => ({ maybeSingle }) }) })),
    })
    const view = render(<AuthProvider><MembershipProbe /></AuthProvider>)
    await waitFor(() => expect(maybeSingle).toHaveBeenCalledOnce())
    fireEvent.click(screen.getByRole('button', { name: 'refresh' }))
    await waitFor(() => expect(screen.getByTestId('membership-state').textContent).toBe('true|true'))
    await act(async () => { oldProfile.resolve({ data: { paid: false } }) })
    expect(screen.getByTestId('membership-state').textContent).toBe('true|true')
    expect(view.container.querySelector('.ad-slot')).toBeNull()
    expect(mocks.loadAdSense).not.toHaveBeenCalled()
  })

  it('accepts a valid pending member response after a newer refresh fails', async () => {
    const pendingProfile = deferred<{ data: Record<string, unknown> }>()
    const maybeSingle = vi.fn().mockReturnValueOnce(pendingProfile.promise)
      .mockResolvedValueOnce({ data: null, error: { code: 'offline' } })
    mocks.getSupabase.mockResolvedValue({
      auth: {
        getSession: vi.fn(async () => ({ data: { session: session('member') } })),
        onAuthStateChange: vi.fn(() => ({ data: { subscription: { unsubscribe: vi.fn() } } })),
      },
      from: vi.fn(() => ({ select: () => ({ eq: () => ({ maybeSingle }) }) })),
    })
    const view = render(<AuthProvider><MembershipProbe /></AuthProvider>)
    await waitFor(() => expect(maybeSingle).toHaveBeenCalledOnce())
    fireEvent.click(screen.getByRole('button', { name: 'refresh' }))
    await waitFor(() => expect(maybeSingle).toHaveBeenCalledTimes(2))
    await act(async () => { pendingProfile.resolve({ data: { paid: true } }) })
    expect(screen.getByTestId('membership-state').textContent).toBe('true|true')
    expect(view.container.querySelector('.ad-slot')).toBeNull()
    expect(mocks.loadAdSense).not.toHaveBeenCalled()
  })

  it('ignores account A profile data when its delayed request finishes after account B', async () => {
    const profiles = new Map<string, ReturnType<typeof deferred<{ data: Record<string, unknown> }>>>()
    let authChanged: ((event: string, next: Session | null) => void) | null = null
    const supabase = {
      auth: {
        getSession: vi.fn(async () => ({ data: { session: session('user-a') } })),
        onAuthStateChange: vi.fn((callback: typeof authChanged) => {
          authChanged = callback
          return { data: { subscription: { unsubscribe: vi.fn() } } }
        }),
      },
      from: vi.fn(() => ({
        select: vi.fn(() => ({
          eq: vi.fn((_field: string, userId: string) => ({
            maybeSingle: vi.fn(() => {
              const pending = deferred<{ data: Record<string, unknown> }>()
              profiles.set(userId, pending)
              return pending.promise
            }),
          })),
        })),
      })),
    }
    mocks.getSupabase.mockResolvedValue(supabase)

    render(<AuthProvider><AuthProbe /></AuthProvider>)
    await waitFor(() => expect(profiles.has('user-a')).toBe(true))

    act(() => authChanged?.('SIGNED_IN', session('user-b')))
    await waitFor(() => expect(profiles.has('user-b')).toBe(true))
    await act(async () => {
      profiles.get('user-b')!.resolve({ data: { display_name: 'Profile B', paid: false } })
      await Promise.resolve()
    })
    expect(screen.getByTestId('auth-state').textContent).toBe('user-b|Profile B|free')

    await act(async () => {
      profiles.get('user-a')!.resolve({ data: { display_name: 'Profile A', paid: true } })
      await Promise.resolve()
    })
    expect(screen.getByTestId('auth-state').textContent).toBe('user-b|Profile B|free')
  })

  it('reads the profile again when the tab comes back, once per return, so a card paid in another tab shows (QA 11/11)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const setVisibility = (state: 'visible' | 'hidden') => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state })
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => state === 'hidden' })
      document.dispatchEvent(new Event('visibilitychange'))
    }
    try {
      const maybeSingle = vi.fn(async (): Promise<{ data: Record<string, unknown>; error: null }> => ({ data: { paid: false }, error: null }))
      mocks.getSupabase.mockResolvedValue({
        auth: {
          getSession: vi.fn(async () => ({ data: { session: session('member') } })),
          onAuthStateChange: vi.fn(() => ({ data: { subscription: { unsubscribe: vi.fn() } } })),
        },
        from: vi.fn(() => ({ select: () => ({ eq: () => ({ maybeSingle }) }) })),
      })
      render(<AuthProvider><MembershipProbe /></AuthProvider>)
      await waitFor(() => expect(screen.getByTestId('membership-state').textContent).toBe('true|false'))
      expect(maybeSingle).toHaveBeenCalledOnce()
      // Nothing reads the profile on a timer while the tab stays put.
      await act(async () => { vi.advanceTimersByTime(10 * 60_000) })
      expect(maybeSingle).toHaveBeenCalledOnce()

      // The card is paid in another tab. This tab comes back: visibilitychange and focus, one read.
      maybeSingle.mockResolvedValue({ data: { paid: true, paid_until: new Date(Date.now() + 370 * 86_400_000).toISOString() }, error: null })
      setVisibility('hidden')
      setVisibility('visible')
      window.dispatchEvent(new Event('focus'))
      await act(async () => { vi.advanceTimersByTime(1_000) })
      await waitFor(() => expect(screen.getByTestId('membership-state').textContent).toBe('true|true'))
      expect(maybeSingle).toHaveBeenCalledTimes(2)

      // A return the player leaves at once reads nothing.
      setVisibility('hidden')
      setVisibility('visible')
      setVisibility('hidden')
      await act(async () => { vi.advanceTimersByTime(5_000) })
      expect(maybeSingle).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
      delete (document as { visibilityState?: unknown }).visibilityState
      delete (document as { hidden?: unknown }).hidden
    }
  })

  it('tells the screens when the account pays a store subscription that may still charge (0184)', async () => {
    const later = new Date(Date.now() + 20 * 86_400_000).toISOString()
    const storeProfile = {
      paid: true, paid_until: later, apple_original_transaction_id: 'tx-1', native_store_platform: 'apple',
      native_subscription_status: 'active', native_subscription_expires_at: later, native_subscription_renews: null,
    }
    const maybeSingle = vi.fn(async (): Promise<{ data: Record<string, unknown>; error: null }> => ({ data: storeProfile, error: null }))
    mocks.getSupabase.mockResolvedValue({
      auth: {
        getSession: vi.fn(async () => ({ data: { session: session('store-member') } })),
        onAuthStateChange: vi.fn(() => ({ data: { subscription: { unsubscribe: vi.fn() } } })),
      },
      from: vi.fn(() => ({ select: () => ({ eq: () => ({ maybeSingle }) }) })),
    })
    function StoreProbe() {
      const auth = useAuth()
      return <>
        <span data-testid="store-state">{String(auth.paid)}|{auth.provider ?? 'none'}|{String(auth.storeSubscriptionRenews)}</span>
        <button onClick={() => void auth.refreshProfile()}>refresh</button>
      </>
    }
    render(<AuthProvider><StoreProbe /></AuthProvider>)
    await waitFor(() => expect(screen.getByTestId('store-state').textContent).toBe('true|apple|true'))

    // Apple refunds the purchase: the webhook writes the revoke (and the player may still pay on the website).
    maybeSingle.mockResolvedValue({ data: { ...storeProfile, native_subscription_status: 'revoked', native_subscription_renews: false }, error: null })
    fireEvent.click(screen.getByRole('button', { name: 'refresh' }))
    await waitFor(() => expect(screen.getByTestId('store-state').textContent).toBe('true|apple|false'))
  })

  it.each([
    ['apple', { apple_original_transaction_id: 'tx-1' }],
    ['google', { google_purchase_token: 'token-1' }],
  ])('counts a paid %s subscription as active unless the store said that it does not renew', async (provider, purchase) => {
    const maybeSingle = vi.fn(async (): Promise<{ data: Record<string, unknown>; error: null }> => ({ data: {}, error: null }))
    mocks.getSupabase.mockResolvedValue({
      auth: {
        getSession: vi.fn(async () => ({ data: { session: session('store-member') } })),
        onAuthStateChange: vi.fn(() => ({ data: { subscription: { unsubscribe: vi.fn() } } })),
      },
      from: vi.fn(() => ({ select: () => ({ eq: () => ({ maybeSingle }) }) })),
    })
    function BillingProbe() {
      const auth = useAuth()
      return <span data-testid="store-billing">{String(auth.paid)}|{auth.provider ?? 'none'}|{String(auth.subscriptionActive)}</span>
    }
    const paid = { paid: true, paid_until: new Date(Date.now() + 20 * 86_400_000).toISOString(), ...purchase }
    // A profile from before the column has no key, and a purchase that the store has not described yet has null.
    const cases: Array<[column: Record<string, unknown>, active: boolean]> = [
      [{}, true],
      [{ native_subscription_renews: null }, true],
      [{ native_subscription_renews: true }, true],
      [{ native_subscription_renews: false }, false],
    ]
    for (const [column, active] of cases) {
      maybeSingle.mockResolvedValue({ data: { ...paid, ...column }, error: null })
      const view = render(<AuthProvider><BillingProbe /></AuthProvider>)
      await waitFor(() => expect(screen.getByTestId('store-billing').textContent).toBe(`true|${provider}|${active}`))
      view.unmount()
    }
  })

  it('tells the screens which Patrono period the App Store sold, and none for a store Member plan', async () => {
    const later = new Date(Date.now() + 20 * 86_400_000).toISOString()
    const storeProfile = {
      paid: true, paid_until: later, patron_until: later, apple_original_transaction_id: 'tx-1', native_store_platform: 'apple',
      native_subscription_product_id: 'ios_patron_monthly', native_subscription_status: 'active',
      native_subscription_expires_at: later, native_subscription_renews: null,
    }
    const maybeSingle = vi.fn(async (): Promise<{ data: Record<string, unknown>; error: null }> => ({ data: storeProfile, error: null }))
    mocks.getSupabase.mockResolvedValue({
      auth: {
        getSession: vi.fn(async () => ({ data: { session: session('store-patron') } })),
        onAuthStateChange: vi.fn(() => ({ data: { subscription: { unsubscribe: vi.fn() } } })),
      },
      from: vi.fn(() => ({ select: () => ({ eq: () => ({ maybeSingle }) }) })),
    })
    function StoreProbe() {
      const auth = useAuth()
      return <>
        <span data-testid="store-patron">{String(auth.patron)}|{String(auth.storePatronUntil)}</span>
        <button onClick={() => void auth.refreshProfile()}>refresh</button>
      </>
    }
    render(<AuthProvider><StoreProbe /></AuthProvider>)
    await waitFor(() => expect(screen.getByTestId('store-patron').textContent).toBe(`true|${later}`))

    // The player moves to the Member plan of the store: the Patrono clock stays, and the store no longer sells it.
    maybeSingle.mockResolvedValue({ data: { ...storeProfile, native_subscription_product_id: 'ios_member_monthly' }, error: null })
    fireEvent.click(screen.getByRole('button', { name: 'refresh' }))
    await waitFor(() => expect(screen.getByTestId('store-patron').textContent).toBe('true|null'))
  })

  it('runs the initial trophy sync again after signing out and back into the same account', async () => {
    let authChanged: ((event: string, next: Session | null) => void) | null = null
    const supabase = {
      auth: {
        getSession: vi.fn(async () => ({ data: { session: session('user-a') } })),
        onAuthStateChange: vi.fn((callback: typeof authChanged) => {
          authChanged = callback
          return { data: { subscription: { unsubscribe: vi.fn() } } }
        }),
      },
      from: vi.fn(() => ({
        select: vi.fn(() => ({
          eq: vi.fn(() => ({
            maybeSingle: vi.fn(async () => ({ data: { display_name: 'Profile A', paid: false } })),
          })),
        })),
      })),
    }
    mocks.getSupabase.mockResolvedValue(supabase)

    render(<AuthProvider><AuthProbe /></AuthProvider>)
    await waitFor(() => expect(mocks.syncTrophyRoom).toHaveBeenCalledTimes(1))

    act(() => authChanged?.('SIGNED_OUT', null))
    await waitFor(() => expect(screen.getByTestId('auth-state').textContent).toBe('none|none|free'))

    act(() => authChanged?.('SIGNED_IN', session('user-a')))
    await waitFor(() => expect(mocks.syncTrophyRoom).toHaveBeenCalledTimes(2))
  })

  it('starts Apple and Google OAuth through the auth context', async () => {
    const signInWithOAuth = vi.fn(async () => ({ data: { url: null }, error: null }))
    const supabase = {
      auth: {
        getSession: vi.fn(async () => ({ data: { session: null } })),
        onAuthStateChange: vi.fn(() => ({ data: { subscription: { unsubscribe: vi.fn() } } })),
        signInWithOAuth,
      },
    }
    mocks.getSupabase.mockResolvedValue(supabase)

    render(<AuthProvider><OAuthProbe /></AuthProvider>)

    fireEvent.click(screen.getByRole('button', { name: 'apple' }))
    await waitFor(() => expect(screen.getByTestId('oauth-result').textContent).toBe('apple:ok'))
    expect(signInWithOAuth).toHaveBeenLastCalledWith({
      provider: 'apple',
      options: { redirectTo: window.location.origin },
    })

    fireEvent.click(screen.getByRole('button', { name: 'google' }))
    await waitFor(() => expect(screen.getByTestId('oauth-result').textContent).toBe('google:ok'))
    expect(signInWithOAuth).toHaveBeenLastCalledWith({
      provider: 'google',
      options: { redirectTo: window.location.origin },
    })
  })

  it.each(['123456', '12345678'])('verifies a regular account email OTP %s without the reviewer endpoint', async (token) => {
    const verifyOtp = vi.fn(async () => ({ data: { session: null }, error: null }))
    const invoke = vi.fn(async () => ({ data: null, error: { message: 'Invalid review credentials' } }))
    mocks.getSupabase.mockResolvedValue({
      auth: {
        getSession: vi.fn(async () => ({ data: { session: null } })),
        onAuthStateChange: vi.fn(() => ({ data: { subscription: { unsubscribe: vi.fn() } } })),
        verifyOtp,
      },
      functions: { invoke },
    })

    render(<AuthProvider><EmailCredentialProbe email="player@example.com" token={token} /></AuthProvider>)
    fireEvent.click(screen.getByRole('button', { name: 'verify' }))

    await waitFor(() => expect(screen.getByTestId('email-credential-result').textContent).toBe('ok'))
    expect(verifyOtp).toHaveBeenCalledWith({ email: 'player@example.com', token, type: 'email' })
    expect(invoke).not.toHaveBeenCalled()
  })

  it('keeps six-digit email OTPs while exchanging a longer reviewer credential server-side', async () => {
    const verifyOtp = vi.fn(async () => ({ data: { session: session('otp-user') }, error: null }))
    const invoke = vi.fn(async () => ({ data: { token_hash: 'server-generated-token' }, error: null }))
    const supabase = {
      auth: {
        getSession: vi.fn(async () => ({ data: { session: null } })),
        onAuthStateChange: vi.fn(() => ({ data: { subscription: { unsubscribe: vi.fn() } } })),
        verifyOtp,
      },
      functions: { invoke },
      from: vi.fn(() => ({
        select: vi.fn(() => ({
          eq: vi.fn(() => ({
            maybeSingle: vi.fn(async () => ({ data: { display_name: 'Reviewer', paid: true } })),
          })),
        })),
      })),
    }
    mocks.getSupabase.mockResolvedValue(supabase)

    const view = render(<AuthProvider><EmailCredentialProbe token="12345678" /></AuthProvider>)
    fireEvent.click(screen.getByRole('button', { name: 'verify' }))
    await waitFor(() => expect(screen.getByTestId('email-credential-result').textContent).toBe('ok'))
    expect(invoke).toHaveBeenCalledWith('review-login', {
      body: { email: 'review@38zero.com.br', code: '12345678' },
    })
    expect(verifyOtp).toHaveBeenCalledWith({
      token_hash: 'server-generated-token',
      type: 'email',
    })

    view.rerender(<AuthProvider><EmailCredentialProbe token="123456" /></AuthProvider>)
    fireEvent.click(screen.getByRole('button', { name: 'verify' }))
    await waitFor(() => expect(verifyOtp).toHaveBeenCalledWith({
      email: 'review@38zero.com.br',
      token: '123456',
      type: 'email',
    }))
    expect(invoke).toHaveBeenCalledTimes(1)
  })

  it('lets the native reviewer account reach the fixed-code step without inbox access', async () => {
    mocks.nativeAppBuild = true
    const signInWithOtp = vi.fn()
    const supabase = {
      auth: {
        getSession: vi.fn(async () => ({ data: { session: null } })),
        onAuthStateChange: vi.fn(() => ({ data: { subscription: { unsubscribe: vi.fn() } } })),
        signInWithOtp,
      },
    }
    mocks.getSupabase.mockResolvedValue(supabase)

    render(<AuthProvider><SendEmailProbe /></AuthProvider>)
    fireEvent.click(screen.getByRole('button', { name: 'send' }))
    await waitFor(() => expect(screen.getByTestId('send-email-result').textContent).toBe('ok'))
    expect(signInWithOtp).not.toHaveBeenCalled()
  })
})
