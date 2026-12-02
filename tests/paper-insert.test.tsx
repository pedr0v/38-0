// @vitest-environment jsdom
import './dom-setup'
import { StrictMode, createElement } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  AD_CLIENT,
  AD_SIZES,
  AD_SLOTS,
  adsAllowedOnHost,
} from '../src/ads'
import { OPEN_BENEFITS_EVENT, OPEN_MEMBERSHIP_EVENT, openBenefitsSurface } from '../src/adblock'
import { AuthCtx, type AuthValue } from '../src/authContext'
import { PaperInsert } from '../src/components/PaperInsert'
import { setLang } from '../src/i18n'
import * as adsRuntime from '../src/ads'
import * as nativeRuntime from '../src/native'
import type { Lang } from '../src/i18n'

function authValue(paid = false): AuthValue {
  return {
    ready: true,
    paidResolved: true,
    session: null,
    userId: paid ? 'member' : null,
    email: paid ? 'member@test.local' : null,
    isRegistered: paid,
    paid,
    renewsAt: null,
    paidUntil: null,
    provider: null,
    subscriptionActive: false,
    discordId: null,
    displayName: paid ? 'Member' : null,
    displayNameChangedAt: null,
    cloudEnabled: true,
    wakeAuth: () => {},
    signInWithEmail: async () => ({ ok: false }),
    verifyEmailCode: async () => ({ ok: false }),
    signInWithGoogle: async () => ({ ok: false }),
    signInWithApple: async () => ({ ok: false }),
    signOut: async () => {},
    deleteAccount: async () => ({ ok: false }),
    refreshProfile: async () => paid,
    updateDisplayName: async () => ({ ok: false }),
  }
}

function renderInsert(slot: (typeof AD_SLOTS)[keyof typeof AD_SLOTS], paid = false) {
  return render(createElement(
    AuthCtx.Provider,
    { value: authValue(paid) },
    createElement(PaperInsert, { slot, className: 'ad-footer', format: 'horizontal' }),
  ))
}

function googleScript(): HTMLScriptElement | undefined {
  return Array.from(document.scripts)
    .find((script) => script.src.includes('pagead2.googlesyndication.com/pagead/js/adsbygoogle.js'))
}

beforeEach(() => {
  // WHY: a local .env with VITE_ASAAS_ENABLED=1 flips the CTA to BRL copy. Pin the USD path.
  vi.stubEnv('VITE_ASAAS_ENABLED', '')
  vi.stubEnv('VITE_ABACATEPAY_ENABLED', '')
  // The house card prints the price of the plan the picker opens on, which is a PIX plan with Woovi on.
  vi.stubEnv('VITE_WOOVI_ENABLED', '')
  vi.stubEnv('VITE_WOOVI_RECURRING_ENABLED', '')
  vi.stubGlobal('IntersectionObserver', undefined)
})

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs() })

describe('ad slot configuration', () => {
  it('keeps every configured unit id unique', () => {
    const values = Object.values(AD_SLOTS)
    expect(values).toHaveLength(9)
    // Sharing an id silently corrupts adSlotKey() reverse lookups and per-position analytics.
    expect(new Set(values).size).toBe(values.length)
  })

  it('blocks only the rejected AdSense host', () => {
    expect(adsAllowedOnHost('38nil.fun')).toBe(false)
    expect(adsAllowedOnHost('www.38nil.fun')).toBe(false)
    expect(adsAllowedOnHost('38zero.com.br')).toBe(true)
    expect(adsAllowedOnHost('8nil.fun')).toBe(true)
    expect(adsAllowedOnHost('')).toBe(true)
  })
})

describe.sequential('PaperInsert unit lifecycle', () => {
  it('renders nothing for a member and does not start a script request', () => {
    setLang('en')
    const appendChild = vi.spyOn(document.head, 'appendChild')
    const push = vi.fn()
    vi.stubGlobal('adsbygoogle', { push })
    const { container } = renderInsert(AD_SLOTS.footer, true)

    expect(container.childElementCount).toBe(0)
    expect(container.querySelector('ins.adsbygoogle')).toBeNull()
    expect(push).not.toHaveBeenCalled()
    expect(container.querySelector('.ad-support')).toBeNull()
    expect(container.querySelector('.ad-membership-line')).toBeNull()
    expect(googleScript()).toBeUndefined()
    expect(appendChild).not.toHaveBeenCalled()
    appendChild.mockRestore()
  })

  it('renders nothing while the signed-in profile is unresolved', async () => {
    const push = vi.fn()
    vi.stubGlobal('adsbygoogle', { push })
    const loadAdSense = vi.spyOn(adsRuntime, 'loadAdSense')
    try {
      const tree = (paidResolved: boolean, paid = false) => createElement(
        AuthCtx.Provider,
        { value: { ...authValue(paid), userId: 'member', paidResolved } },
        createElement(PaperInsert, { slot: AD_SLOTS.footer }),
      )
      const view = render(tree(false))
      await act(async () => { await Promise.resolve() })
      expect(view.container.childElementCount).toBe(0)
      expect(loadAdSense).not.toHaveBeenCalled()
      expect(push).not.toHaveBeenCalled()
      view.rerender(tree(true, true))
      expect(view.container.childElementCount).toBe(0)
      expect(loadAdSense).not.toHaveBeenCalled()
      expect(push).not.toHaveBeenCalled()
    } finally {
      loadAdSense.mockRestore()
    }
  })

  it('shows no membership fallback or AdSense in a native experience without a recognized store', () => {
    const nativeExperience = vi.spyOn(nativeRuntime, 'isNativeExperience').mockReturnValue(true)
    const loadAdSense = vi.spyOn(adsRuntime, 'loadAdSense')
    const appendChild = vi.spyOn(document.head, 'appendChild')
    try {
      const { container } = renderInsert(AD_SLOTS.footer)

      expect(container.childElementCount).toBe(0)
      expect(screen.queryByRole('button', { name: /Become a 38-0 member/i })).toBeNull()
      expect(screen.queryByRole('button', { name: /Don't want to see ads/i })).toBeNull()
      expect(container.querySelector('ins.adsbygoogle')).toBeNull()
      expect(loadAdSense).not.toHaveBeenCalled()
      expect(googleScript()).toBeUndefined()
      expect(appendChild).not.toHaveBeenCalled()
    } finally {
      appendChild.mockRestore()
      loadAdSense.mockRestore()
      nativeExperience.mockRestore()
    }
  })

  it('shows no slot at all on the rejected host and never loads AdSense', () => {
    vi.stubGlobal('location', { ...location, hostname: '38nil.fun' })
    const appendChild = vi.spyOn(document.head, 'appendChild')
    let view: ReturnType<typeof renderInsert> | undefined
    try {
      view = renderInsert(AD_SLOTS.footer)

      expect(view.container.querySelector('button.ad-support')).toBeNull()
      expect(screen.queryByRole('button', { name: /Become a 38-0 member/i })).toBeNull()
      expect(view.container.innerHTML).toBe('')
      expect(view.container.querySelector('ins.adsbygoogle')).toBeNull()
      expect(googleScript()).toBeUndefined()
      expect(appendChild).not.toHaveBeenCalled()
    } finally {
      view?.unmount()
      appendChild.mockRestore()
      vi.unstubAllGlobals()
    }
  })

  it('requests the unit immediately without waiting for a viewport intersection', async () => {
    class NeverIntersectingObserver implements IntersectionObserver {
      readonly root: Element | Document | null
      readonly rootMargin: string
      readonly thresholds: ReadonlyArray<number>

      constructor(
        _callback: IntersectionObserverCallback,
        options?: IntersectionObserverInit,
      ) {
        this.root = options?.root ?? null
        this.rootMargin = options?.rootMargin ?? '0px'
        const threshold = options?.threshold ?? 0
        this.thresholds = Array.isArray(threshold) ? threshold : [threshold]
      }

      observe() {}
      unobserve() {}
      disconnect() {}
      takeRecords() { return [] }
    }

    vi.stubGlobal('IntersectionObserver', NeverIntersectingObserver)
    const push = vi.fn()
    ;(window as unknown as { adsbygoogle: { push: typeof push } }).adsbygoogle = { push }
    let view: ReturnType<typeof renderInsert> | undefined
    try {
      view = renderInsert(AD_SLOTS.footer)

      expect(push).not.toHaveBeenCalled()
      await waitFor(() => expect(googleScript()).toBeTruthy())
      act(() => { googleScript()?.dispatchEvent(new Event('load')) })
      await waitFor(() => expect(push).toHaveBeenCalledTimes(1))
    } finally {
      view?.unmount()
      vi.unstubAllGlobals()
    }
  })

  it('renders the configured responsive unit and membership line before a fill status arrives', () => {
    const { container } = renderInsert(AD_SLOTS.footer)
    const insert = container.querySelector('ins.adsbygoogle')
    const line = screen.getByRole('button', { name: "Don't want to see ads? Become a member" })

    expect(insert).toBeTruthy()
    expect(insert?.getAttribute('data-ad-client')).toBe(AD_CLIENT)
    expect(insert?.getAttribute('data-ad-slot')).toBe(AD_SLOTS.footer)
    expect(insert?.getAttribute('data-ad-format')).toBe('horizontal')
    expect(insert?.getAttribute('data-full-width-responsive')).toBe('true')
    expect(container.querySelector('.ad-tag')?.textContent).toBe('classifieds')
    expect(insert?.getAttribute('data-ad-status')).toBeNull()
    expect(line.closest('ins')).toBeNull()
    expect(insert?.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(googleScript()).toBeTruthy()
  })

  it('chooses a responsive band size once at mount', () => {
    let mobile = true
    const matchMedia = vi.spyOn(window, 'matchMedia').mockImplementation((query) => ({
      matches: mobile,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }))
    try {
      const tree = () => createElement(
        AuthCtx.Provider,
        { value: authValue(false) },
        createElement(PaperInsert, {
          slot: AD_SLOTS.homeBand,
          slotKey: 'homeBand',
          size: AD_SIZES.band,
        }),
      )
      const view = render(tree())
      const slot = view.container.querySelector<HTMLElement>('.ad-slot')
      const insert = view.container.querySelector<HTMLElement>('ins.adsbygoogle')
      expect(slot?.style.width).toBe('320px')
      expect(insert?.style.height).toBe('100px')

      mobile = false
      view.rerender(tree())
      expect(slot?.style.width).toBe('320px')
      expect(insert?.style.height).toBe('100px')
    } finally {
      matchMedia.mockRestore()
    }
  })

  it('pushes exactly once for an element under React StrictMode', async () => {
    const push = vi.fn()
    ;(window as unknown as { adsbygoogle: { push: typeof push } }).adsbygoogle = { push }
    const script = googleScript()
    expect(script).toBeTruthy()

    render(createElement(
      StrictMode,
      null,
      createElement(
        AuthCtx.Provider,
        { value: authValue(false) },
        createElement(PaperInsert, { slot: AD_SLOTS.footer }),
      ),
    ))
    script?.dispatchEvent(new Event('load'))

    await waitFor(() => expect(push).toHaveBeenCalledTimes(1))
    await act(async () => { await Promise.resolve() })
    expect(push).toHaveBeenCalledTimes(1)
  })

  it('requests a fresh unit when user navigation remounts a placement', async () => {
    const push = vi.fn()
    ;(window as unknown as { adsbygoogle: { push: typeof push } }).adsbygoogle = { push }

    const first = renderInsert(AD_SLOTS.footer)
    await waitFor(() => expect(push).toHaveBeenCalledTimes(1))
    first.unmount()

    const second = renderInsert(AD_SLOTS.footer)
    await waitFor(() => expect(push).toHaveBeenCalledTimes(2))
    expect(second.container.querySelector('ins.adsbygoogle')).toBeTruthy()
    expect(second.container.querySelector('.ad-support')).toBeNull()
    second.unmount()
  })

  it('swaps an unfilled unit to the membership fallback and records the outcome', async () => {
    const push = vi.fn()
    const gtag = vi.fn()
    ;(window as unknown as { adsbygoogle: { push: typeof push }; gtag: typeof gtag }).adsbygoogle = { push }
    ;(window as unknown as { gtag: typeof gtag }).gtag = gtag
    const { container } = renderInsert(AD_SLOTS.seasonRoundPause)
    const insert = container.querySelector('ins.adsbygoogle')
    expect(insert).toBeTruthy()
    await waitFor(() => expect(push).toHaveBeenCalledTimes(1))

    act(() => { insert?.setAttribute('data-ad-status', 'unfilled') })

    const cta = await screen.findByRole('button', { name: /Become a 38-0 member/i })
    expect(cta.classList.contains('ad-support')).toBe(true)
    // One price: the plan the picker opens on in this market, and no Patrono price next to it.
    expect(cta.textContent).toContain('Member US$5/mo · zero ads, +1 re-roll and free nickname changes in Multiplayer.')
    expect(cta.textContent).not.toMatch(/Patron/)
    expect(container.querySelector('.ad-tag')?.textContent).toBe('member')
    expect(screen.queryByRole('button', { name: /Don't want to see ads/i })).toBeNull()
    expect(container.querySelector('ins.adsbygoogle')).toBeNull()
    const membershipClick = vi.fn()
    window.addEventListener(OPEN_MEMBERSHIP_EVENT, membershipClick)
    fireEvent.click(cta)
    expect(membershipClick).toHaveBeenCalledOnce()
    window.removeEventListener(OPEN_MEMBERSHIP_EVENT, membershipClick)
    expect(gtag).toHaveBeenCalledWith('event', 'ad_slot_outcome', expect.objectContaining({
      slot_key: 'seasonRoundPause',
      outcome: 'unfilled',
    }))
  })

  it('keeps a filled unit mounted and records the filled outcome', async () => {
    const push = vi.fn()
    const gtag = vi.fn()
    ;(window as unknown as { adsbygoogle: { push: typeof push }; gtag: typeof gtag }).adsbygoogle = { push }
    ;(window as unknown as { gtag: typeof gtag }).gtag = gtag
    const { container } = renderInsert(AD_SLOTS.footer)
    const insert = container.querySelector('ins.adsbygoogle')
    expect(screen.getByRole('button', { name: /Don't want to see ads/i })).toBeTruthy()
    await waitFor(() => expect(push).toHaveBeenCalledTimes(1))

    act(() => { insert?.setAttribute('data-ad-status', 'filled') })

    await waitFor(() => expect(gtag).toHaveBeenCalledWith(
      'event',
      'ad_slot_outcome',
      expect.objectContaining({ slot_key: 'footer', outcome: 'filled' }),
    ))
    expect(container.querySelector('ins.adsbygoogle')).toBe(insert)
    expect(container.querySelector('.ad-support')).toBeNull()
    const benefitsClick = vi.fn()
    window.addEventListener(OPEN_BENEFITS_EVENT, benefitsClick)
    try {
      const line = screen.getByRole('button', { name: "Don't want to see ads? Become a member" })
      expect(line.closest('ins')).toBeNull()
      expect(insert?.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
      fireEvent.click(line)
      expect(benefitsClick).toHaveBeenCalledOnce()
      expect(openBenefitsSurface(benefitsClick.mock.calls[0][0])).toBe('filled_ad')
    } finally {
      window.removeEventListener(OPEN_BENEFITS_EVENT, benefitsClick)
    }
  })

  it('requests a fresh unit after membership resolution or an account change', async () => {
    const push = vi.fn()
    ;(window as unknown as { adsbygoogle: { push: typeof push } }).adsbygoogle = { push }
    const tree = (userId: string, membershipReady = true) => createElement(
      AuthCtx.Provider,
      { value: { ...authValue(false), userId, membershipReady } },
      createElement(PaperInsert, { slot: AD_SLOTS.footer }),
    )
    const view = render(tree('free-a'))
    await waitFor(() => expect(push).toHaveBeenCalledTimes(1))
    act(() => view.container.querySelector('ins')?.setAttribute('data-ad-status', 'filled'))
    await waitFor(() => expect(view.container.querySelector('ins')?.getAttribute('data-ad-status')).toBe('filled'))
    view.rerender(tree('free-b', false))
    expect(view.container.querySelector('.ad-slot')).toBeNull()
    view.rerender(tree('free-b'))
    await waitFor(() => expect(push).toHaveBeenCalledTimes(2))
    act(() => view.container.querySelector('ins')?.setAttribute('data-ad-status', 'unfilled'))
    await waitFor(() => expect(view.container.querySelector('.ad-support')).toBeTruthy())
    view.rerender(tree('free-c'))
    await waitFor(() => expect(push).toHaveBeenCalledTimes(3))
    expect(view.container.querySelector('.ad-support')).toBeNull()
  })

  it('keeps the home banner request alive for a delayed fill', async () => {
    vi.useFakeTimers()
    try {
      const push = vi.fn()
      ;(window as unknown as { adsbygoogle: { push: typeof push } }).adsbygoogle = { push }
      const view = renderInsert(AD_SLOTS.homeBand)
      const insert = view.container.querySelector('ins.adsbygoogle')
      await act(async () => { await Promise.resolve() })
      expect(push).toHaveBeenCalledTimes(1)

      await act(async () => { vi.advanceTimersByTime(30_000) })
      expect(view.container.querySelector('ins.adsbygoogle')).toBe(insert)
      expect(view.container.querySelector('.ad-support')).toBeNull()
      await act(async () => { insert?.setAttribute('data-ad-status', 'filled') })
      expect(view.container.querySelector('ins.adsbygoogle')).toBe(insert)
      expect(view.container.querySelector('.ad-support')).toBeNull()
      expect(push).toHaveBeenCalledTimes(1)
    } finally {
      cleanup()
      vi.useRealTimers()
    }
  })
})

// Only the App Store sells Patrono: the house card of the Android app names Membro alone, in every
// language, and the iOS card keeps both tiers word for word.
describe.sequential('PaperInsert house card in the store apps', () => {
  const expected: Record<'ios' | 'android', Record<Lang, string>> = {
    ios: {
      pt: 'Membro preço da loja/mês · Patrono preço da loja/mês · zero anúncios, +1 sorteio e nick livre no Multiplayer.',
      en: 'Member store price/month · Patron store price/month · zero ads, +1 re-roll and free nickname changes in Multiplayer.',
      es: 'Miembro precio de tienda/mes · Patrono precio de tienda/mes · cero anuncios, +1 sorteo y nick libre en Multijugador.',
    },
    android: {
      pt: 'Membro preço da loja/mês · zero anúncios, +1 sorteio e nick livre no Multiplayer.',
      en: 'Member store price/month · zero ads, +1 re-roll and free nickname changes in Multiplayer.',
      es: 'Miembro precio de tienda/mes · cero anuncios, +1 sorteo y nick libre en Multijugador.',
    },
  }

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    setLang('en')
  })

  for (const platform of ['ios', 'android'] as const) {
    for (const lang of ['pt', 'en', 'es'] as const) {
      it(`${platform} (${lang}) ${platform === 'android' ? 'names no Patrono' : 'keeps both tiers'}`, () => {
        vi.spyOn(nativeRuntime, 'isNativeExperience').mockReturnValue(true)
        vi.spyOn(nativeRuntime, 'isNativeApp').mockReturnValue(true)
        vi.spyOn(nativeRuntime, 'nativeStoreProvider').mockReturnValue(platform === 'ios' ? 'apple' : 'google')
        const loadAdSense = vi.spyOn(adsRuntime, 'loadAdSense')
        setLang(lang)

        const { container } = renderInsert(AD_SLOTS.footer)

        const sub = container.querySelector('button.ad-support .support-slot-sub')
        expect(sub?.textContent).toBe(expected[platform][lang])
        const card = container.querySelector('button.ad-support')?.textContent ?? ''
        if (platform === 'android') expect(card).not.toMatch(/patr[oó]n/i)
        else expect(card).toMatch(/Patr[oó]n/)
        expect(loadAdSense).not.toHaveBeenCalled()
      })
    }
  }
})
