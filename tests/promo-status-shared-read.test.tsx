// @vitest-environment jsdom
//
// The promo status is one read for the whole page (src/promoStatus.ts): the top bar, the lifetime
// notice and the plans page each used to poll it on their own, also with the tab hidden. Real
// readers and real client parsing; only the session, the rails and Supabase are in memory.
import './dom-setup'
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setLang } from '../src/i18n'

const DAY = 86_400_000
const MINUTE = 60_000
const READ_LIMIT = 20_000

const state = vi.hoisted(() => ({
  native: false,
  brazil: true,
  card: true,
  woovi: true,
  // The website outside Brazil: the offers sell in US dollars, by card on Stripe.
  usd: false,
  auth: {} as Record<string, unknown>,
  reads: 0,
  open: 0,
  mostOpen: 0,
  // What the server answers to the session of each read.
  answer: (() => []) as () => unknown[] | Promise<unknown[]>,
  // The whole answer of the call instead, for a read the server fails or answers out of shape.
  failure: null as { data: unknown; error: { message: string } | null } | null,
  // What loading the client waits for.
  client: null as Promise<never> | null,
}))

// supabase-js answers a call with a builder: awaited as it is, or after abortSignal(). A cancelled
// call does not reject, it answers with an error.
function rpc(name: string) {
  const read = async (signal?: AbortSignal) => {
    if (name !== 'membership_promo_status') return { data: null, error: null }
    state.reads += 1
    state.open += 1
    state.mostOpen = Math.max(state.mostOpen, state.open)
    const cancelled = new Promise<null>((resolve) => { signal?.addEventListener('abort', () => resolve(null)) })
    const data = await Promise.race([state.answer(), cancelled])
    state.open -= 1
    if (state.failure) return state.failure
    return data ? { data, error: null } : { data: null, error: { message: 'AbortError: signal is aborted without reason' } }
  }
  return {
    then: (...handlers: Parameters<ReturnType<typeof read>['then']>) => read().then(...handlers),
    abortSignal: (signal: AbortSignal) => read(signal),
  }
}

vi.mock('../src/authContext', () => ({ useAuth: () => state.auth }))
vi.mock('../src/lib/supabase', () => ({
  cloudEnabled: true,
  getSupabase: async () => {
    await state.client
    return { rpc }
  },
}))
vi.mock('../src/native', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/native')>(),
  isNativeApp: () => state.native,
  isNativeExperience: () => state.native,
  nativeStoreProvider: () => null,
}))
vi.mock('../src/billing', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/billing')>(),
  isBrazilBillingHost: () => state.brazil,
  wooviPixAvailable: () => state.woovi,
  asaasCardOffersAvailable: () => state.card,
  stripeCardOffersAvailable: () => state.usd,
  billingConfigured: () => true,
}))
vi.mock('../src/components/announceLogic', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/components/announceLogic')>(),
  showAnnouncementForHost: () => true,
}))
vi.mock('../src/publicMemberCount', () => ({ cachedPublicMemberCount: () => null, loadPublicMemberCount: async () => null }))

const { AnnounceBar } = await import('../src/components/AnnounceBar')
const { LifetimePromoNotice } = await import('../src/components/LifetimePromoNotice')
const { Benefits } = await import('../src/screens/Benefits')
const { usePromoStatus } = await import('../src/promoStatus')

function rows(memberYear: boolean | null) {
  const window = { remaining: 7, starts_at: new Date(Date.now() - DAY).toISOString(), ends_at: new Date(Date.now() + 2 * DAY).toISOString(), active: true }
  return [
    { key: 'lifetime-member', tier: 'member', amount_brl: 90, ...window },
    { key: 'black-2026-member-annual', tier: 'member', amount_brl: 59, eligible: memberYear, ...window },
    { key: 'black-2026-patron-annual', tier: 'patron', amount_brl: 179, eligible: true, ...window },
  ]
}

const account = (userId: string | null, facts: Record<string, unknown> = {}) => ({
  ready: true, paidResolved: true, userId, isRegistered: !!userId, paid: false, paidUntil: null,
  patron: false, lifetimeMember: false, lifetimePatron: false, provider: null, subscriptionActive: false, ...facts,
})

const page = () => (
  <>
    <AnnounceBar onBlackFriday={() => {}} />
    <LifetimePromoNotice />
    <Benefits onBack={() => {}} onSubscribe={() => {}} onCheckoutPlan={() => {}} />
  </>
)
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
const bar = () => screen.getByRole('button', { name: /BLACK FRIDAY 38-0/ }).textContent

function setVisibility(value: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => value })
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => value === 'hidden' })
  document.dispatchEvent(new Event('visibilitychange'))
}

beforeEach(() => {
  vi.useFakeTimers()
  setLang('pt')
  localStorage.clear()
  Object.assign(state, { native: false, brazil: true, card: true, woovi: true, usd: false, reads: 0, open: 0, mostOpen: 0, client: null, failure: null, auth: account('user-a'), answer: () => rows(true) })
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  delete (document as { visibilityState?: unknown }).visibilityState
  delete (document as { hidden?: unknown }).hidden
})

it('reads once a minute for the top bar, the lifetime notice and the plans page together', async () => {
  render(page())
  await advance(0)
  expect(state.reads).toBe(1)
  expect(bar()).toContain('Membro anual R$59')
  expect(document.querySelector('.lifetime-notice')?.textContent).toContain('Membro R$ 90')
  expect(document.querySelector('.benefits-page .lifetime-band')).toBeTruthy()
  await advance(MINUTE - 1)
  expect(state.reads).toBe(1)
  await advance(1)
  expect(state.reads).toBe(2)
  await advance(3 * MINUTE)
  expect(state.reads).toBe(5)
})

it('reads nothing while the tab is hidden, and once when it comes back', async () => {
  render(page())
  await advance(50_000)
  expect(state.reads).toBe(1)
  setVisibility('hidden')
  await advance(30 * MINUTE + 9_500)
  expect(state.reads).toBe(1)

  setVisibility('visible')
  window.dispatchEvent(new Event('focus'))
  // The minute starts over at that read: the old one, due half a second after the return, adds none.
  await advance(1_000 + MINUTE - 1)
  expect(state.reads).toBe(2)
  await advance(1)
  expect(state.reads).toBe(3)
})

it('waits for the tab to show when the page opens, or the account changes, in the background', async () => {
  setVisibility('hidden')
  const view = render(page())
  await advance(5 * MINUTE)
  expect(state.reads).toBe(0)
  state.auth = account('user-b')
  view.rerender(page())
  await advance(5 * MINUTE)
  expect(state.reads).toBe(0)

  setVisibility('visible')
  await advance(1_000)
  expect(state.reads).toBe(1)
  expect(bar()).toContain('Membro anual R$59')
})

it.each([
  ['sign-in', account(null), account('user-a')],
  ['sign-out', account('user-a'), account(null)],
  ['a purchase', account('user-a'), account('user-a', { paid: true, paidUntil: new Date(Date.now() + 370 * DAY).toISOString(), provider: 'woovi' })],
])('reads again at once on %s, one read for the three readers', async (_change, before, after) => {
  state.auth = before
  const view = render(page())
  await advance(5_000)
  expect(state.reads).toBe(1)
  state.auth = after
  view.rerender(page())
  await advance(0)
  expect(state.reads).toBe(2)
})

it('reads again at once for the lifetime notice alone', async () => {
  const view = render(<LifetimePromoNotice />)
  await advance(5_000)
  expect(state.reads).toBe(1)
  state.auth = account('user-b')
  view.rerender(<LifetimePromoNotice />)
  await advance(0)
  expect(state.reads).toBe(2)
})

it('never shows one account the answer of another, not even from a read in flight', async () => {
  // The server refuses the member year to A. Until it answers for B, B's own account decides.
  state.answer = () => rows(false)
  const view = render(page())
  await advance(0)
  expect(bar()).not.toContain('Membro anual')
  expect(bar()).toContain('Patrono anual R$179')

  const pending: ((data: unknown[]) => void)[] = []
  state.answer = () => new Promise((resolve) => { pending.push(resolve) })
  await advance(MINUTE)
  expect(pending).toHaveLength(1)
  state.auth = account('user-b')
  view.rerender(page())
  await advance(0)
  expect(bar()).toContain('Membro anual R$59')

  // The read sent for A answers after B signed in: B reads again and never sees A's refusal.
  await act(async () => { pending[0](rows(false)) })
  await advance(0)
  expect(bar()).toContain('Membro anual R$59')
  expect(pending).toHaveLength(2)

  // The answer for B itself counts.
  await act(async () => { pending[1](rows(false)) })
  await advance(0)
  expect(bar()).not.toContain('Membro anual')
})

const never = () => new Promise<unknown[]>(() => {})

it('cuts a read that never answers, and the next one updates the three readers', async () => {
  state.answer = never
  render(page())
  await advance(MINUTE - 1)
  expect(state.reads).toBe(1)
  expect(screen.queryByRole('button', { name: /BLACK FRIDAY 38-0/ })).toBeNull()

  state.answer = () => rows(true)
  await advance(1)
  expect(state.reads).toBe(2)
  expect(state.mostOpen).toBe(1)
  expect(bar()).toContain('Membro anual R$59')
  expect(document.querySelector('.lifetime-notice')?.textContent).toContain('Membro R$ 90')
  expect(document.querySelector('.benefits-page .lifetime-band')).toBeTruthy()
})

it('cuts a read whose client never loads', async () => {
  state.client = never() as Promise<never>
  render(page())
  await advance(READ_LIMIT)
  expect(state.reads).toBe(0)
  state.client = null
  await advance(MINUTE - READ_LIMIT)
  expect(state.reads).toBe(1)
  expect(bar()).toContain('Membro anual R$59')
})

it('keeps the offers of the same account when a read is cut, one read a minute all along', async () => {
  // The server refuses the member year to this account: the answer a cut read must not lose.
  state.answer = () => rows(false)
  render(page())
  await advance(0)
  state.answer = never
  await advance(MINUTE - 1)
  for (let sent = 2; sent <= 4; sent += 1) {
    expect(state.reads).toBe(sent - 1)
    await advance(1)
    expect(state.reads).toBe(sent)
    await advance(READ_LIMIT)
    expect(state.open).toBe(0)
    expect(bar()).toContain('Patrono anual R$179')
    expect(bar()).not.toContain('Membro anual')
    expect(document.querySelector('.lifetime-notice')?.textContent).toContain('Membro R$ 90')
    expect(document.querySelector('.benefits-page .lifetime-band')).toBeTruthy()
    await advance(MINUTE - READ_LIMIT - 1)
  }
  expect(state.mostOpen).toBe(1)
})

const serverError = { data: null, error: { message: 'canceling statement due to statement timeout' } }

it.each([
  ['the server fails', serverError],
  ['the answer is not a list', { data: { message: 'bad gateway' }, error: null }],
  ['the answer has no row it can read', { data: [null, { tier: 'member' }], error: null }],
])('keeps the offers when %s, and drops them when the server lists none', async (_case, failure) => {
  // The server refuses the member year to this account: the answer a failed read must not lose.
  state.answer = () => rows(false)
  render(page())
  await advance(0)
  state.failure = failure
  await advance(2 * MINUTE)
  expect(state.reads).toBe(3)
  expect(bar()).toContain('Patrono anual R$179')
  expect(bar()).not.toContain('Membro anual')
  expect(document.querySelector('.lifetime-notice')?.textContent).toContain('Membro R$ 90')
  expect(document.querySelector('.benefits-page .lifetime-band')).toBeTruthy()

  state.failure = null
  state.answer = () => []
  await advance(MINUTE)
  expect(state.reads).toBe(4)
  expect(screen.queryByRole('button', { name: /BLACK FRIDAY 38-0/ })).toBeNull()
  expect(document.querySelector('.lifetime-notice')).toBeNull()
  expect(document.querySelector('.benefits-page .lifetime-band')).toBeNull()
})

const inDays = (days: number) => new Date(Date.now() + days * DAY).toISOString()
const plans = () => document.querySelector('.benefits-page')?.textContent

/** The rows as the website outside Brazil gets them, with the USD answer for the account. */
const usdRows = (memberYear: boolean) => rows(null).map((row) => row.tier === 'member'
  ? { ...row, amount_usd: 29, renewal_usd: 45, eligible_usd: memberYear }
  : { ...row, amount_usd: 89, renewal_usd: 180, eligible_usd: true })

const pixMonth = () => account('user-a', { paid: true, paidUntil: inDays(20), renewsAt: inDays(20), provider: 'woovi', subscriptionActive: true })
const stripeMonth = () => account('user-a', { paid: true, renewsAt: inDays(20), provider: 'stripe' })
const pixYear = () => account('user-a', { paid: true, paidUntil: inDays(365), renewsAt: inDays(365), provider: 'woovi' })
// Stripe leaves the member clock open: only the next charge tells the year from the month.
const stripeYear = () => account('user-a', { paid: true, renewsAt: inDays(365), provider: 'stripe' })

it.each([
  ['a free account, in reais', false, () => account('user-a'), pixYear],
  ['a monthly member, in reais', false, pixMonth, pixYear],
  ['a free account, in dollars', true, () => account('user-a'), stripeYear],
  ['a monthly member, in dollars', true, stripeMonth, stripeYear],
])('drops the member year just bought while the reads after the purchase fail: %s', async (_case, usd, before, after) => {
  Object.assign(state, { usd, brazil: !usd, card: !usd, woovi: !usd, auth: before(), answer: () => usd ? usdRows(true) : rows(true) })
  const price = usd ? 'US$29' : 'R$59'
  // A Stripe year leaves nothing to buy, and then the bar announces the campaign as it does to everyone.
  const dropped = () => {
    expect(plans()).not.toContain(price)
    if (!usd) expect(bar()).not.toContain(price)
  }
  const view = render(page())
  await advance(0)
  expect(plans()).toContain(price)
  expect(bar()).toContain(price)

  state.failure = serverError
  state.auth = after()
  view.rerender(page())
  dropped()
  await advance(0)
  expect(state.reads).toBe(2)
  await advance(3 * MINUTE)
  expect(state.reads).toBe(5)
  dropped()
})

it('drops the member year just bought when a read sent before the purchase answers after it', async () => {
  let answerBefore: (data: unknown[]) => void = () => {}
  state.answer = () => new Promise((resolve) => { answerBefore = resolve })
  const view = render(page())
  await advance(0)
  state.auth = pixYear()
  view.rerender(page())
  state.answer = never
  await act(async () => { answerBefore(rows(true)) })
  await advance(0)
  expect(state.reads).toBe(2)
  // The read of the purchase never answers either: it is cut, and still nothing comes back.
  await advance(READ_LIMIT)
  expect(state.open).toBe(0)
  expect(bar()).toContain('Patrono anual R$179')
  expect(bar()).not.toContain('Membro anual')
  expect(plans()).not.toContain('R$59')
})

it('keeps a refused offer off the page when the account changes and the reads fail', async () => {
  // Bought once before: the account's own facts would offer it again to a member with days left.
  state.answer = () => rows(false)
  state.auth = pixMonth()
  const view = render(page())
  await advance(0)
  expect(bar()).not.toContain('Membro anual')

  state.failure = serverError
  state.auth = { ...pixMonth(), subscriptionActive: false, subscriptionCanceled: true }
  view.rerender(page())
  await advance(3 * MINUTE)
  expect(state.reads).toBe(5)
  expect(bar()).toContain('Patrono anual R$179')
  expect(bar()).not.toContain('Membro anual')
  expect(plans()).not.toContain('R$59')

  Object.assign(state, { failure: null, answer: () => rows(true) })
  await advance(MINUTE)
  expect(bar()).toContain('Membro anual R$59')
  expect(plans()).toContain('R$59')
})

it.each([
  ['is cut', () => { state.answer = never }],
  ['fails', () => { state.failure = serverError }],
])('is not loaded while the first read %s, until one answers', async (_case, breakRead) => {
  const Loaded = () => <output>{String(usePromoStatus(true, 'user-a').loaded)}</output>
  const loaded = () => screen.getByRole('status').textContent
  breakRead()
  render(<Loaded />)
  await advance(MINUTE - 1)
  expect(state.reads).toBe(1)
  expect(loaded()).toBe('false')

  Object.assign(state, { failure: null, answer: () => [] })
  await advance(1)
  expect(loaded()).toBe('true')
})

it('reads for the account that signed in as soon as the read of the previous one is cut', async () => {
  state.answer = () => rows(false)
  const view = render(page())
  await advance(0)
  state.answer = never
  await advance(MINUTE)
  expect(state.reads).toBe(2)
  state.auth = account('user-b')
  view.rerender(page())
  await advance(READ_LIMIT - 1)
  // The refusal was for A: B's own account decides until the server answers for B.
  expect(state.reads).toBe(2)
  expect(bar()).toContain('Membro anual R$59')

  let answerB: (data: unknown[]) => void = () => {}
  state.answer = () => new Promise((resolve) => { answerB = resolve })
  await advance(1)
  expect(state.reads).toBe(3)
  expect(state.mostOpen).toBe(1)
  expect(bar()).toContain('Membro anual R$59')
  await act(async () => { answerB(rows(false)) })
  await advance(0)
  expect(bar()).not.toContain('Membro anual')
})

it('sends nothing after a cut while the tab is hidden', async () => {
  state.answer = never
  const view = render(page())
  await advance(0)
  state.auth = account('user-b')
  view.rerender(page())
  setVisibility('hidden')
  await advance(5 * MINUTE)
  expect(state.reads).toBe(1)
  expect(state.open).toBe(0)

  state.answer = () => rows(true)
  setVisibility('visible')
  await advance(1_000)
  expect(state.reads).toBe(2)
  expect(bar()).toContain('Membro anual R$59')
})

it.each([
  ['in the native app', { native: true }, page()],
  ['by the lifetime notice without the Pix rail', { woovi: false }, <LifetimePromoNotice />],
  ['by the plans page without a tier checkout', { brazil: false, card: false }, <Benefits onBack={() => {}} onSubscribe={() => {}} />],
  ['where no rail sells', { brazil: false, woovi: false, card: false }, page()],
])('reads nothing %s', async (_where, rails, screens) => {
  Object.assign(state, rails)
  render(screens)
  await advance(2 * MINUTE)
  setVisibility('hidden')
  setVisibility('visible')
  await advance(2 * MINUTE)
  expect(state.reads).toBe(0)
})
