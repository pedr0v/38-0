// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AuthCtx, type AuthValue } from '../src/authContext'
import { PatronPerkCall } from '../src/components/PatronPerkCall'
import { setLang } from '../src/i18n'

const mocks = vi.hoisted(() => ({
  trackEvent: vi.fn(),
  patronCallAvailable: vi.fn(() => true),
}))

vi.mock('../src/analytics', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/analytics')>(),
  trackEvent: mocks.trackEvent,
}))

vi.mock('../src/patronOffer', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/patronOffer')>(),
  patronCallAvailable: mocks.patronCallAvailable,
}))

const SURFACE = 'patron_some_perk_lock'

function auth(overrides: Partial<AuthValue> = {}): AuthValue {
  return { ready: true, paidResolved: true, patron: false, paid: false, ...overrides } as AuthValue
}

function mount(props: { surface?: string; onUpsell?: (surface: string) => void }, value: AuthValue = auth()) {
  return render(
    <AuthCtx.Provider value={value}>
      <PatronPerkCall surface={props.surface ?? SURFACE} onUpsell={props.onUpsell} />
    </AuthCtx.Provider>,
  )
}

describe('PatronPerkCall', () => {
  beforeEach(() => {
    setLang('pt')
    mocks.trackEvent.mockClear()
    mocks.patronCallAvailable.mockReset()
    mocks.patronCallAvailable.mockReturnValue(true)
  })
  afterEach(() => cleanup())

  it('opens the plans page on the surface of the lock and counts the click', () => {
    const onUpsell = vi.fn()
    mount({ onUpsell })
    fireEvent.click(screen.getByRole('button', { name: 'Ver como ter' }))
    expect(onUpsell).toHaveBeenCalledTimes(1)
    expect(onUpsell).toHaveBeenCalledWith(SURFACE)
    expect(mocks.trackEvent).toHaveBeenCalledWith('membership_cta_clicked', { surface: SURFACE, action: 'see_patron' })
  })

  it('stays out where the tier does not sell to the account', () => {
    mocks.patronCallAvailable.mockReturnValue(false)
    mount({ onUpsell: vi.fn() })
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('waits for the profile of a signed-in account', () => {
    mount({ onUpsell: vi.fn() }, auth({ paidResolved: false }))
    expect(screen.queryByRole('button')).toBeNull()
    expect(mocks.patronCallAvailable).not.toHaveBeenCalled()
  })

  it('stays out without a way to the plans page', () => {
    mount({})
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('speaks the language of the app', () => {
    setLang('en')
    mount({ onUpsell: vi.fn() })
    expect(screen.getByRole('button', { name: 'See how to get it' })).toBeTruthy()
    cleanup()
    setLang('es')
    mount({ onUpsell: vi.fn() })
    expect(screen.getByRole('button', { name: 'Ver cómo tenerlo' })).toBeTruthy()
  })

  it('refuses a surface that would not open the Patrono section', () => {
    mount({ surface: 'daily_archive', onUpsell: vi.fn() })
    expect(screen.queryByRole('button')).toBeNull()
  })
})
