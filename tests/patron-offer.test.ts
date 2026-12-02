// The Patrono offer outside the plans page: which surfaces are a call for the tier, and where the
// tier sells. The plans page and the "Ver como ter" buttons read the same gate, so a button never
// leads to a page without a Patrono section.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const platform = vi.hoisted(() => ({
  // The store build that runs: null on the website.
  store: null as 'apple' | 'google' | null,
  native: false,
  configured: true,
  wooviPix: true,
  patronCard: false,
}))

vi.mock('../src/native', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/native')>(),
  isNativeExperience: () => platform.native,
}))

const webRails = vi.hoisted(() => ({ pix: vi.fn(), card: vi.fn() }))

// Leave web rails callable in the unrecognized runtime to catch accidental web fallthrough.
vi.mock('../src/billing', () => ({
  billingConfigured: () => platform.configured,
  wooviPixAvailable: () => webRails.pix(!platform.store && platform.wooviPix),
  patronCardAvailable: () => webRails.card(!platform.store && platform.patronCard),
}))

vi.mock('../src/nativeBilling', () => ({
  nativeBillingConfigured: () => platform.store !== null,
  nativePatronBillingConfigured: () => platform.store === 'apple',
}))

import {
  PATRON_CUSTOMIZER_LOCK_SURFACE,
  PATRON_ROOM_CARD_SURFACE,
  isPatronCallSurface,
  patronCallAvailable,
  patronCallLabel,
  patronOfferAvailable,
  patronOfferGate,
  patronRoomCallHeld,
} from '../src/patronOffer'
import type { MultiplayerRoomStatus } from '../src/multiplayer'
import { memberOfferOpens, offerVariantFor } from '../src/membershipCopy'
import { setLang } from '../src/i18n'

type Account = Parameters<typeof patronOfferGate>[0]

function account(overrides: Partial<Account> = {}): Account {
  return {
    paid: false,
    patron: false,
    lifetimeMember: false,
    lifetimePatron: false,
    provider: null,
    subscriptionActive: false,
    subscriptionCanceled: false,
    storeSubscriptionRenews: false,
    ...overrides,
  }
}

/** The account a call is decided for: the plans-page account plus whether its session and its profile are resolved. */
function viewer(overrides: Partial<Parameters<typeof patronCallAvailable>[0]> = {}): Parameters<typeof patronCallAvailable>[0] {
  return { ...account(), ready: true, paidResolved: true, ...overrides }
}

beforeEach(() => {
  platform.store = null
  platform.native = false
  webRails.pix.mockReset().mockImplementation((available: boolean) => available)
  webRails.card.mockReset().mockImplementation((available: boolean) => available)
  platform.configured = true
  platform.wooviPix = true
  platform.patronCard = false
})

describe('isPatronCallSurface', () => {
  it('reads every surface that starts with patron_ as a call for the Patrono tier', () => {
    expect(isPatronCallSurface(PATRON_CUSTOMIZER_LOCK_SURFACE)).toBe(true)
    expect(isPatronCallSurface(PATRON_ROOM_CARD_SURFACE)).toBe(true)
    // A surface another screen adds later follows the same rule.
    expect(isPatronCallSurface('patron_account_drawer')).toBe(true)
  })

  it('leaves every other call alone', () => {
    for (const surface of [null, undefined, '', 'benefits', 'multiplayer_gift', 'black-friday', 'title_win', 'patron', 'my_patron_call', 'Patron_room_card']) {
      expect(isPatronCallSurface(surface), String(surface)).toBe(false)
    }
  })

  it('keeps the default headline of the plans page for a Patrono call', () => {
    expect(offerVariantFor(PATRON_CUSTOMIZER_LOCK_SURFACE).key).toBe('default')
    expect(offerVariantFor(PATRON_ROOM_CARD_SURFACE).key).toBe('default')
  })

  it('opens the plans page for a free player too, never the in-place member offer', () => {
    const free = { paid: false, onMembershipPage: false }
    for (const surface of [PATRON_CUSTOMIZER_LOCK_SURFACE, PATRON_ROOM_CARD_SURFACE, 'patron_account_drawer']) {
      expect(memberOfferOpens(surface, free), surface).toBe(false)
    }
  })
})

describe('patronCallLabel', () => {
  it('names no price, no payment and no plan change in the three languages', () => {
    setLang('pt')
    expect(patronCallLabel()).toBe('Ver como ter')
    setLang('en')
    expect(patronCallLabel()).toBe('See how to get it')
    setLang('es')
    expect(patronCallLabel()).toBe('Ver cómo tenerlo')
    setLang('pt')
  })
})

describe('where the Patrono tier sells', () => {
  it('sells on the website by PIX or by card, to a visitor, a free account and a member', () => {
    expect(patronOfferAvailable(account())).toBe(true)
    expect(patronOfferAvailable(account({ paid: true, provider: 'asaas', subscriptionActive: true }))).toBe(true)

    // Outside Brazil: no PIX, the card sells it.
    platform.wooviPix = false
    platform.patronCard = true
    expect(patronOfferAvailable(account())).toBe(true)
  })

  it('sells nothing where the build has no rail for it', () => {
    platform.wooviPix = false
    expect(patronOfferAvailable(account())).toBe(false)

    platform.wooviPix = true
    platform.configured = false
    expect(patronOfferAvailable(account())).toBe(false)
  })

  it.each(['woovi', 'stripe'] as const)('keeps %s renewal neutral without invoking web rails in a native experience without a store', (provider) => {
    platform.native = true
    platform.patronCard = true
    platform.wooviPix = provider === 'woovi'
    expect(patronOfferGate(account({ paid: true, provider, subscriptionActive: true })))
      .toEqual({ webRenewalInApp: true, storeRenewalOnWeb: false, sold: false })
    expect(patronCallAvailable(viewer())).toBe(false)
    expect(webRails.pix).not.toHaveBeenCalled()
    expect(webRails.card).not.toHaveBeenCalled()
  })

  it('sells in the iOS app and never in the Android app', () => {
    platform.store = 'apple'
    expect(patronOfferAvailable(account())).toBe(true)
    expect(patronOfferAvailable(account({ paid: true, provider: 'apple' }))).toBe(true)

    platform.store = 'google'
    expect(patronOfferAvailable(account())).toBe(false)
    expect(patronOfferAvailable(account({ paid: true, provider: 'google' }))).toBe(false)
  })

  it('holds the store Patrono back from a member who renews on the website', () => {
    platform.store = 'apple'
    const renewing = account({ paid: true, provider: 'asaas', subscriptionActive: true })
    expect(patronOfferGate(renewing)).toEqual({ webRenewalInApp: true, storeRenewalOnWeb: false, sold: false })
    // Stripe sends no renewal flag: a paying Stripe account renews until it cancels.
    expect(patronOfferGate(account({ paid: true, provider: 'stripe' })).webRenewalInApp).toBe(true)
    expect(patronOfferGate(account({ paid: true, provider: 'stripe', subscriptionCanceled: true })).sold).toBe(true)
    // A one-off PIX renews nothing, a lifetime member has nothing to renew.
    expect(patronOfferGate(account({ paid: true, provider: 'woovi' })).sold).toBe(true)
    expect(patronOfferGate({ ...renewing, lifetimeMember: true }).sold).toBe(true)
    // On the website the same account buys Patrono.
    platform.store = null
    expect(patronOfferGate(renewing)).toEqual({ webRenewalInApp: false, storeRenewalOnWeb: false, sold: true })
  })

  it('holds the website Patrono back from an account whose store subscription still renews', () => {
    const store = account({ paid: true, provider: 'apple', storeSubscriptionRenews: true })
    expect(patronOfferGate(store)).toEqual({ webRenewalInApp: false, storeRenewalOnWeb: true, sold: false })
    // Inside the app the store sells it its own Patrono.
    platform.store = 'apple'
    expect(patronOfferGate(store)).toEqual({ webRenewalInApp: false, storeRenewalOnWeb: false, sold: true })
  })
})

describe('patronCallAvailable', () => {
  it('shows the call to everyone but a Patrono, where the tier sells', () => {
    expect(patronCallAvailable(viewer())).toBe(true)
    expect(patronCallAvailable(viewer({ paid: true }))).toBe(true)
    expect(patronCallAvailable(viewer({ paid: true, patron: true }))).toBe(false)
    // The tier still sells to a Patrono (a renewal): only the call is not for them.
    expect(patronOfferAvailable(account({ paid: true, patron: true }))).toBe(true)
  })

  it('shows no call where the plans page has no Patrono section', () => {
    platform.store = 'google'
    expect(patronCallAvailable(viewer())).toBe(false)
    platform.store = null
    expect(patronCallAvailable(viewer({ paid: true, provider: 'google', storeSubscriptionRenews: true }))).toBe(false)
  })

  it('waits for the session: no call while the account is still loading', () => {
    // Until the session resolves the account reads as "not a Patrono", whoever it is.
    expect(patronCallAvailable(viewer({ ready: false }))).toBe(false)
    expect(patronCallAvailable(viewer({ ready: false, paid: true }))).toBe(false)
    expect(patronCallAvailable(viewer({ ready: true }))).toBe(true)
    // The plans page does not wait: its Patrono section follows the gate alone.
    expect(patronOfferAvailable(account())).toBe(true)
    expect(patronOfferGate(account()).sold).toBe(true)
  })

  it('waits for the profile: no call between the session and the first profile answer', () => {
    // The tier comes with the profile, which answers after the session. In between a Patrono reads
    // exactly like a free account (`paid` and `patron` false), so the call waits for everyone.
    expect(patronCallAvailable(viewer({ paidResolved: false }))).toBe(false)
    // Each flag alone is not enough.
    expect(patronCallAvailable(viewer({ ready: false, paidResolved: true }))).toBe(false)
    expect(patronCallAvailable(viewer({ ready: false, paidResolved: false }))).toBe(false)
    // The profile answered: a free account and a member get the call, a Patrono never does.
    expect(patronCallAvailable(viewer({ paidResolved: true }))).toBe(true)
    expect(patronCallAvailable(viewer({ paidResolved: true, paid: true }))).toBe(true)
    expect(patronCallAvailable(viewer({ paidResolved: true, paid: true, patron: true }))).toBe(false)
  })
})

// The call on a room card leaves the room for the plans page. Leaving in the middle of a draft can
// cost the seat, so the card keeps the button for the lobby and for the results.
describe('patronRoomCallHeld', () => {
  const held: Record<MultiplayerRoomStatus, { playing: boolean; idle: boolean }> = {
    lobby: { playing: false, idle: false },
    drafting: { playing: true, idle: true },
    ready: { playing: true, idle: true },
    live: { playing: true, idle: true },
    // A finished room still plays the broadcast of its last round on this screen for a while.
    finished: { playing: true, idle: false },
  }

  it.each(Object.keys(held) as MultiplayerRoomStatus[])('decides the button of a %s room', (status) => {
    expect(patronRoomCallHeld(status, true), 'broadcast on screen').toBe(held[status].playing)
    expect(patronRoomCallHeld(status, false), 'no broadcast on screen').toBe(held[status].idle)
  })
})
