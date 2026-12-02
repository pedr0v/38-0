// @vitest-environment jsdom
//
// The member calls in the three runtimes (lead's decision on PR #372). The website and a store app
// (App Store, Google Play) invite to the membership as before. A native bundle without a recognized
// store sells nothing: no call, no price, no payment method and no trial, on any surface. One rule
// answers for that bundle, `nativeBillingUnavailable` (src/nativeBillingUnavailable.ts).
//
// The modules here are the real ones (billing, native billing, the plans). Only the runtime changes,
// set whole by tests/native-runtime.ts: a fixture that turns on `isNativeExperience` alone is not a
// store app. The screens have their cases in tests/screens.test.tsx (the Home line, the second
// attempt and the unlock button of the Daily, the final paper of the Season) and the profile of the
// app shell in tests/app-shell-perfil.test.tsx.
import './dom-setup'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'

import { AuthCtx, type AuthValue } from '../src/authContext'
import { DraftMemberPerk } from '../src/components/DraftAlbum'
import { MemberBand } from '../src/components/home/MemberBand'
import { MemberOffer } from '../src/components/MemberOffer'
import { SiteHeader, type SiteHeaderProps } from '../src/components/SiteHeader'
import { setLang } from '../src/i18n'
import { memberCallClaims } from '../src/memberCallSlot'
import { nativeBillingUnavailable } from '../src/nativeBillingUnavailable'
import { SquadBank } from '../src/screens/SquadBank'
import { nativeRuntimeOf, nativeStoreName, STORE_APPS, STORELESS_NATIVE, type NativeStore } from './native-runtime'

vi.mock('../src/lib/supabase', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/lib/supabase')>()),
  getSupabase: async () => null,
}))

function freePlayer(overrides: Partial<AuthValue> = {}): AuthValue {
  return {
    ready: true,
    paidResolved: true,
    session: null,
    userId: 'free-player',
    email: 'craque@example.com',
    isRegistered: true,
    paid: false,
    renewsAt: null,
    paidUntil: null,
    patron: false,
    patronUntil: null,
    lifetimeMember: false,
    lifetimePatron: false,
    provider: null,
    subscriptionActive: false,
    subscriptionCanceled: false,
    discordId: null,
    displayName: 'Craque',
    displayNameChangedAt: null,
    favoriteClub: null,
    favoriteClubPrompted: true,
    cloudEnabled: true,
    wakeAuth: () => {},
    signInWithEmail: async () => ({ ok: false }),
    verifyEmailCode: async () => ({ ok: false }),
    signInWithGoogle: async () => ({ ok: false }),
    signInWithApple: async () => ({ ok: false }),
    signOut: async () => {},
    deleteAccount: async () => ({ ok: false }),
    refreshProfile: async () => false,
    updateDisplayName: async () => ({ ok: false }),
    setFavoriteClub: async () => ({ ok: false }),
    ...overrides,
  }
}

const visitor = () => freePlayer({ userId: null, email: null, isRegistered: false, displayName: null })

function headerProps(overrides: Partial<SiteHeaderProps> = {}): SiteHeaderProps {
  return {
    crumb: 'Ranking',
    current: 'ranking',
    onHome: vi.fn(),
    onUpsell: vi.fn(),
    onAccount: vi.fn(),
    actions: {
      home: vi.fn(), daily: vi.fn(), multiplayer: vi.fn(), solo: vi.fn(), ranking: vi.fn(), trophies: vi.fn(), friends: vi.fn(),
    },
    lang: 'pt',
    onLang: vi.fn(),
    theme: 'light',
    onToggleTheme: vi.fn(),
    friendsUnread: 0,
    ...overrides,
  }
}

const renderAs = (auth: AuthValue, children: ReactNode) => render(<AuthCtx.Provider value={auth}>{children}</AuthCtx.Provider>)

// What a call for the membership prints, in the three languages of this file's text (pt): a price in
// either currency or the store wording, a payment method, the trial, and the verbs of the purchase.
const SELLING_COPY = /R\$|US\$|preço da loja|PIX|cartão|grátis|Assinar|Seja membro|Vire membro|Virar membro|benefícios/i

type Runtime = { name: string; native: NativeStore | null }
const WEBSITE: Runtime = { name: 'website', native: null }
const STORES: Runtime[] = STORE_APPS.map((native) => ({ name: `store app (${nativeStoreName(native)})`, native }))
const STORELESS: Runtime[] = STORELESS_NATIVE.map((native) => ({ name: `native bundle, ${nativeStoreName(native)}`, native }))

let restoreRuntime: (() => void) | null = null
function enter(runtime: Runtime) {
  restoreRuntime = runtime.native ? nativeRuntimeOf(runtime.native) : null
}

beforeEach(() => {
  setLang('pt')
  localStorage.clear()
  vi.stubGlobal('IntersectionObserver', undefined)
})

afterEach(() => {
  cleanup()
  restoreRuntime?.()
  restoreRuntime = null
  vi.unstubAllGlobals()
})

describe('the rule', () => {
  it.each([WEBSITE, ...STORES])('answers false on the $name', (runtime) => {
    enter(runtime)
    expect(nativeBillingUnavailable()).toBe(false)
  })

  it.each(STORELESS)('answers true in a $name', (runtime) => {
    enter(runtime)
    expect(nativeBillingUnavailable()).toBe(true)
  })
})

describe('the member line of the Home (MemberBand)', () => {
  it('sells with its price on the website', () => {
    enter(WEBSITE)
    const onSubscribe = vi.fn()
    const { container } = renderAs(freePlayer(), <MemberBand onSubscribe={onSubscribe} />)
    expect(container.querySelector('.h1a-member h2')?.textContent).toContain('Membro 38-0')
    expect(container.querySelector('.h1a-member-price')?.textContent).toMatch(/\d/)
    fireEvent.click(screen.getByRole('button', { name: 'Assinar →' }))
    expect(onSubscribe).toHaveBeenCalledOnce()
    expect(memberCallClaims()).toEqual(['page'])
  })

  it.each(STORES)('keeps its button in a $name, with no website price', (runtime) => {
    enter(runtime)
    const onSubscribe = vi.fn()
    const { container } = renderAs(freePlayer(), <MemberBand onSubscribe={onSubscribe} />)
    expect(container.querySelector('.h1a-member h2')?.textContent).toContain('mais jogo, zero anúncios')
    expect(container.querySelector('.h1a-member-price')).toBeNull()
    expect(container.textContent).not.toMatch(/R\$|US\$|grátis/)
    fireEvent.click(screen.getByRole('button', { name: 'Assinar →' }))
    expect(onSubscribe).toHaveBeenCalledOnce()
  })

  it.each(STORELESS)('renders nothing at all in a $name', (runtime) => {
    enter(runtime)
    const gtag = vi.fn()
    vi.stubGlobal('gtag', gtag)
    const { container } = renderAs(freePlayer(), <MemberBand onSubscribe={vi.fn()} />)
    // No box left behind: the line is not in the page, so there is no gap for its column to keep.
    expect(container.childElementCount).toBe(0)
    expect(container.textContent).toBe('')
    // And it asks for no member call slot and counts no impression of a house ad.
    expect(memberCallClaims()).toEqual([])
    expect(gtag.mock.calls.filter(([, name]) => name === 'ad_slot_visible')).toEqual([])
  })
})

describe('the header button and the menu offer (SiteHeader)', () => {
  const memberButton = () => document.querySelector<HTMLElement>('.site-header-member')
  const menuOffer = () => {
    fireEvent.click(screen.getByRole('button', { name: 'Abrir menu' }))
    return document.querySelector<HTMLElement>('.site-menu-offer')
  }

  it('shows both on the website, with the price', () => {
    enter(WEBSITE)
    const props = headerProps()
    renderAs(freePlayer(), <SiteHeader {...props} />)
    expect(memberButton()?.textContent).toMatch(/Seja membro.*\d/)
    fireEvent.click(memberButton()!)
    expect(props.onUpsell).toHaveBeenLastCalledWith('header', undefined)
    const offer = menuOffer()
    expect(offer?.textContent).toMatch(/Seja membro/)
    expect(offer?.querySelector('.site-menu-offer-price')?.textContent).toMatch(/\d/)
  })

  it.each(STORES)('shows both in a $name, with no website price', (runtime) => {
    enter(runtime)
    const props = headerProps()
    renderAs(freePlayer(), <SiteHeader {...props} />)
    expect(memberButton()?.textContent).toContain('Seja membro')
    expect(memberButton()?.textContent).not.toMatch(/R\$|US\$|\d/)
    fireEvent.click(memberButton()!)
    expect(props.onUpsell).toHaveBeenLastCalledWith('header', undefined)
    const offer = menuOffer()
    expect(offer?.textContent).toContain('Seja membro')
    expect(offer?.querySelector('.site-menu-offer-price')?.textContent).toBe('→')
    fireEvent.click(offer!)
    expect(props.onUpsell).toHaveBeenLastCalledWith('menu', undefined)
  })

  it.each(STORELESS.flatMap((runtime) => [
    { ...runtime, who: 'a free account', auth: freePlayer },
    { ...runtime, who: 'a visitor', auth: visitor },
  ]))('shows neither in a $name to $who, and the rest of the header stays', ({ native, auth }) => {
    enter({ name: '', native })
    const props = headerProps()
    renderAs(auth(), <SiteHeader {...props} />)
    expect(memberButton()).toBeNull()
    expect(document.querySelector('.site-header')?.textContent).not.toMatch(SELLING_COPY)
    expect(memberCallClaims()).toEqual([])
    expect(menuOffer()).toBeNull()
    // The menu keeps its pages and the way to the account.
    const menu = document.querySelector<HTMLElement>('.site-menu')
    expect(menu?.textContent).not.toMatch(SELLING_COPY)
    expect(menu?.querySelector('[data-account-entry]')).not.toBeNull()
    expect(document.querySelector('.site-header [data-account-entry]')).not.toBeNull()
    expect(props.onUpsell).not.toHaveBeenCalled()
  })
})

describe('the draft perk (DraftMemberPerk)', () => {
  it.each([WEBSITE, ...STORES])('invites on the $name', (runtime) => {
    enter(runtime)
    const onUpsell = vi.fn()
    const { container } = renderAs(freePlayer(), <DraftMemberPerk onUpsell={onUpsell} />)
    const perk = container.querySelector<HTMLElement>('.draft-perk')
    expect(perk?.textContent).toContain('+1 sorteio')
    // Only the website prints a price on it.
    expect(/R\$|US\$/.test(perk?.textContent ?? '')).toBe(runtime.native === null)
    fireEvent.click(perk!)
    expect(onUpsell).toHaveBeenCalledOnce()
  })

  it.each(STORELESS)('is not there in a $name', (runtime) => {
    enter(runtime)
    const { container } = renderAs(freePlayer(), <DraftMemberPerk onUpsell={vi.fn()} />)
    expect(container.childElementCount).toBe(0)
  })
})

describe('the gate of the Squad Bank', () => {
  it.each([WEBSITE, ...STORES])('leads to the benefits on the $name', (runtime) => {
    enter(runtime)
    const onUpsell = vi.fn()
    renderAs(freePlayer(), <SquadBank onBack={() => {}} onUpsell={onUpsell} />)
    fireEvent.click(screen.getByRole('button', { name: /Ver benefícios/ }))
    expect(onUpsell).toHaveBeenCalledWith('squad_bank')
  })

  it.each(STORELESS)('says whose area it is, with no button to the membership, in a $name', (runtime) => {
    enter(runtime)
    const onUpsell = vi.fn()
    const { container } = renderAs(freePlayer(), <SquadBank onBack={() => {}} onUpsell={onUpsell} />)
    expect(screen.getByRole('heading', { name: 'Banco de Elencos' })).toBeTruthy()
    expect(container.querySelector('.squad-bank-upsell')?.textContent).toContain('área de membros')
    expect(container.querySelector('.squad-bank-cta')).toBeNull()
    expect(screen.queryByRole('button', { name: /benefícios|membro|Assinar/i })).toBeNull()
    expect(onUpsell).not.toHaveBeenCalled()
  })
})

// A members-only card keeps its ★ in every runtime, and a tap on one opens this offer. In a native
// bundle without a store it is where the tap ends: the offer lists no plan and starts no checkout.
describe('the in-place offer a locked feature opens (MemberOffer)', () => {
  it.each(STORELESS.flatMap((runtime) => ['daily', 'multiplayer_private_room', 'daily_retry_home', 'home_member_band'].map((surface) => ({ ...runtime, surface }))))(
    'lists no plan, prints no price and has no purchase button in a $name ($surface)',
    ({ native, surface }) => {
      enter({ name: '', native })
      const onCheckout = vi.fn()
      const onCheckoutPlan = vi.fn()
      renderAs(freePlayer(), (
        <MemberOffer surface={surface} onClose={() => {}} onCheckout={onCheckout} onCheckoutPlan={onCheckoutPlan} onSeeAllPlans={() => {}} />
      ))
      const offer = document.querySelector<HTMLElement>('.member-offer')!
      expect(offer.querySelector('.member-offer-unavailable')?.textContent).toBe('A assinatura não está disponível neste ambiente.')
      expect(offer.querySelector('.member-offer-cta')).toBeNull()
      expect(offer.querySelector('[role="radio"], [role="radiogroup"], .member-plan, .member-plans')).toBeNull()
      expect(offer.textContent).not.toMatch(/R\$|US\$|preço da loja|PIX|cartão|grátis por|7 dias/i)
      expect(onCheckout).not.toHaveBeenCalled()
      expect(onCheckoutPlan).not.toHaveBeenCalled()
    },
  )
})
