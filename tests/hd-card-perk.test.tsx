// @vitest-environment jsdom
//
// The line under the "save the headline" button of a final paper (src/components/HdCardPerk.tsx).
// A Patrono reads that the card is the Patrono print. Everybody else reads what the Patrono gets,
// with the PATRONO badge and the "Ver como ter" call that opens the plans page on its surface.
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AuthCtx, type AuthValue } from '../src/authContext'
import { HdCardPerk } from '../src/components/HdCardPerk'
import { LANGS, setLang, type Lang } from '../src/i18n'
import { isPatronCallSurface, PATRON_HD_CARD_SURFACE } from '../src/patronOffer'

const mocks = vi.hoisted(() => ({
  trackEvent: vi.fn(),
  patronCallAvailable: vi.fn(() => true),
}))

vi.mock('../src/analytics', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/analytics')>(),
  trackEvent: mocks.trackEvent,
}))

// The tier sells to the account unless a test says otherwise: jsdom has no billing rail.
vi.mock('../src/patronOffer', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/patronOffer')>(),
  patronCallAvailable: mocks.patronCallAvailable,
}))

function auth(overrides: Partial<AuthValue> = {}): AuthValue {
  return { ready: true, paidResolved: true, patron: false, paid: false, ...overrides } as AuthValue
}

function mount(value: AuthValue, onUpsell: ((surface: string) => void) | undefined = vi.fn()) {
  const view = render(
    <AuthCtx.Provider value={value}>
      <HdCardPerk onUpsell={onUpsell} />
    </AuthCtx.Provider>,
  )
  return { view, onUpsell, line: view.container.querySelector<HTMLElement>('.hd-card-perk') }
}

const LOCKED: Record<Lang, { text: string; badge: string; call: string }> = {
  pt: { text: 'Card em alta qualidade, sem marca d\'água', badge: 'PATRONO', call: 'Ver como ter' },
  en: { text: 'High-quality card with no watermark', badge: 'PATRON', call: 'See how to get it' },
  es: { text: 'Tarjeta en alta calidad, sin marca de agua', badge: 'PATRONO', call: 'Ver cómo tenerlo' },
}
const UNLOCKED: Record<Lang, string> = {
  pt: 'Card em alta qualidade, sem marca',
  en: 'High-quality card, no watermark',
  es: 'Tarjeta en alta calidad, sin marca',
}

describe('HdCardPerk', () => {
  beforeEach(() => {
    setLang('pt')
    mocks.trackEvent.mockClear()
    mocks.patronCallAvailable.mockReset()
    mocks.patronCallAvailable.mockReturnValue(true)
  })
  afterEach(() => {
    cleanup()
    setLang('pt')
  })

  it('names a surface that opens the Patrono section of the plans page', () => {
    expect(PATRON_HD_CARD_SURFACE).toBe('patron_hd_card_lock')
    expect(isPatronCallSurface(PATRON_HD_CARD_SURFACE)).toBe(true)
  })

  it.each(LANGS)('shows the lock to an account that is not a Patrono: badge, what the Patrono gets, the call (%s)', (lang) => {
    setLang(lang)
    for (const account of [auth(), auth({ paid: true })]) {
      const { line } = mount(account)
      expect(line?.classList.contains('is-locked')).toBe(true)
      expect(line?.querySelector('.member-badge.is-patron')?.textContent).toBe(LOCKED[lang].badge)
      expect(line?.querySelector('.hd-card-perk-text')?.textContent).toBe(LOCKED[lang].text)
      expect(screen.getByRole('button', { name: LOCKED[lang].call })).toBeTruthy()
      cleanup()
    }
  })

  it('opens the plans page on its surface and counts the click', () => {
    const { onUpsell } = mount(auth())
    fireEvent.click(screen.getByRole('button', { name: 'Ver como ter' }))
    expect(onUpsell).toHaveBeenCalledTimes(1)
    expect(onUpsell).toHaveBeenCalledWith('patron_hd_card_lock')
    expect(mocks.trackEvent).toHaveBeenCalledWith('membership_cta_clicked', { surface: 'patron_hd_card_lock', action: 'see_patron' })
  })

  it.each(LANGS)('tells a Patrono the card is the Patrono print, with no lock and no call (%s)', (lang) => {
    setLang(lang)
    const { line } = mount(auth({ paid: true, patron: true }))
    expect(line?.classList.contains('is-unlocked')).toBe(true)
    expect(line?.querySelector('.member-badge.is-patron')?.textContent).toBe(LOCKED[lang].badge)
    expect(line?.querySelector('.hd-card-perk-text')?.textContent).toBe(UNLOCKED[lang])
    expect(screen.queryByRole('button')).toBeNull()
    expect(mocks.patronCallAvailable).not.toHaveBeenCalled()
  })

  it('waits for the account: no lock flashes at a Patrono whose profile is still loading', () => {
    expect(mount(auth({ paidResolved: false })).line).toBeNull()
    cleanup()
    expect(mount(auth({ ready: false })).line).toBeNull()
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('keeps the lock line and drops the call where the tier does not sell to the account', () => {
    mocks.patronCallAvailable.mockReturnValue(false)
    const { line } = mount(auth())
    expect(line?.querySelector('.hd-card-perk-text')?.textContent).toBe(LOCKED.pt.text)
    expect(line?.querySelector('.member-badge.is-patron')).toBeTruthy()
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('keeps the lock line and drops the call on a screen with no way to the plans page', () => {
    const view = render(<AuthCtx.Provider value={auth()}><HdCardPerk /></AuthCtx.Provider>)
    expect(view.container.querySelector('.hd-card-perk-text')?.textContent).toBe(LOCKED.pt.text)
    expect(screen.queryByRole('button')).toBeNull()
  })
})
