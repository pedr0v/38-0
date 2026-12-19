// @vitest-environment jsdom
import './dom-setup'
import { createElement, Fragment } from 'react'
import { render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AD_CLIENT, AD_SLOTS, loadAdSense } from '../src/ads'
import { AuthCtx, type AuthValue } from '../src/authContext'
import { PaperInsert } from '../src/components/PaperInsert'
import { setLang } from '../src/i18n'

const freeAuth = {
  ready: true,
  paidResolved: true,
  session: null,
  userId: null,
  email: null,
  isRegistered: false,
  paid: false,
  renewsAt: null,
  paidUntil: null,
  provider: null,
  subscriptionActive: false,
  discordId: null,
  displayName: null,
  displayNameChangedAt: null,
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
} as unknown as AuthValue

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

describe('blocked PaperInsert loader', () => {
  it('shares one script across concurrent slots and falls both back when it fails', async () => {
    setLang('en')
    const gtag = vi.fn()
    ;(window as unknown as { gtag: typeof gtag }).gtag = gtag
    const first = loadAdSense()
    const second = loadAdSense()
    expect(second).toBe(first)

    render(createElement(
      AuthCtx.Provider,
      { value: freeAuth },
      createElement(Fragment, null,
        createElement(PaperInsert, { slot: AD_SLOTS.footer, className: 'first-slot' }),
        createElement(PaperInsert, { slot: AD_SLOTS.seasonRoundPause, className: 'second-slot' }),
      ),
    ))

    const scripts = Array.from(document.scripts)
      .filter((script) => script.src.includes('pagead2.googlesyndication.com/pagead/js/adsbygoogle.js'))
    expect(scripts).toHaveLength(1)
    expect(scripts[0].src).toBe(`https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=${AD_CLIENT}`)
    expect(scripts[0].async).toBe(true)
    expect(scripts[0].crossOrigin).toBe('anonymous')

    scripts[0].dispatchEvent(new Event('error'))
    await expect(first).resolves.toBe('blocked')

    // Both slots settle as blocked and drop their ad unit. A screen shows one member call, so the
    // website gives the house card to the first slot and the second slot renders nothing.
    const ctas = await waitFor(() => {
      expect(gtag).toHaveBeenCalledWith('event', 'ad_slot_outcome', expect.objectContaining({
        slot_key: 'footer',
        outcome: 'blocked',
      }))
      expect(gtag).toHaveBeenCalledWith('event', 'ad_slot_outcome', expect.objectContaining({
        slot_key: 'seasonRoundPause',
        outcome: 'blocked',
      }))
      expect(document.querySelectorAll('ins.adsbygoogle')).toHaveLength(0)
      const nodes = screen.getAllByRole('button', { name: /Become a 38-0 member/i })
      expect(nodes).toHaveLength(1)
      return nodes
    })
    const [cta] = ctas
    expect(cta.classList.contains('ad-support')).toBe(true)
    expect(cta.classList.contains('first-slot')).toBe(true)
    // One price: the plan the picker opens on in this market, and no Patrono price next to it.
    expect(cta.textContent).toContain('Member US$5/mo · zero ads, +1 re-roll and free nickname changes in Multiplayer.')
    expect(cta.textContent).not.toMatch(/Patron/)
    expect(document.querySelectorAll('.ad-slot')).toHaveLength(1)
    expect(document.querySelector('.second-slot')).toBeNull()
    expect(document.querySelectorAll('.ad-membership-line')).toHaveLength(0)
    expect(document.querySelectorAll('.ad-tag')).toHaveLength(1)
    expect(gtag.mock.calls.filter(([, name]) => name === 'ad_slot_outcome')).toHaveLength(2)
  })
})
