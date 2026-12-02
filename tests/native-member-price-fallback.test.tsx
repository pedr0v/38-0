// @vitest-environment jsdom
import './dom-setup'
import { Capacitor } from '@capacitor/core'
import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AuthCtx, type AuthValue } from '../src/authContext'
import * as billing from '../src/billing'
import { setLang } from '../src/i18n'
import * as native from '../src/native'
import { Multiplayer } from '../src/screens/Multiplayer'
import { Passport } from '../src/screens/Passport'

vi.mock('../src/lib/supabase', () => ({ getSupabase: async () => null }))

const auth: AuthValue = {
  ready: true,
  paidResolved: true,
  session: null,
  userId: 'free-player',
  email: 'player@test.local',
  isRegistered: true,
  paid: false,
  patron: false,
  lifetimeMember: false,
  lifetimePatron: false,
  renewsAt: null,
  provider: null,
  subscriptionActive: false,
  discordId: null,
  displayName: 'Host',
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
}

beforeEach(() => {
  setLang('pt')
  vi.spyOn(native, 'isNativeExperience').mockReturnValue(true)
  vi.spyOn(Capacitor, 'getPlatform').mockReturnValue('web')
})
afterEach(() => vi.restoreAllMocks())

it('does not advertise a web price or Pix gift in the Multiplayer lobby of a native build without a store', () => {
  const price = vi.spyOn(billing, 'priceLabel').mockReturnValue('WEB PRICE')
  const pix = vi.spyOn(billing, 'wooviPixAvailable').mockReturnValue(true)
  const { container } = render(<AuthCtx.Provider value={auth}><Multiplayer onBack={() => {}} onSignIn={() => {}} onUpsell={vi.fn()} /></AuthCtx.Provider>)
  fireEvent.click(screen.getByRole('button', { name: /Sala privada/ }))
  expect(container.querySelector('.mpl-cta-reason')?.textContent?.trim()).toBe('Sala privada é vantagem de membro.')
  expect(price).not.toHaveBeenCalled()
  expect(pix).not.toHaveBeenCalled()
})

it('does not offer a purchase for a private room when the native store is unknown', () => {
  render(<AuthCtx.Provider value={auth}><Multiplayer onBack={() => {}} onSignIn={() => {}} onUpsell={vi.fn()} /></AuthCtx.Provider>)
  fireEvent.click(screen.getByRole('button', { name: /Sala privada/ }))
  expect(screen.queryByRole('button', { name: /Vire membro e crie sua sala/ })).toBeNull()
})

it('does not advertise a web price on the Passport in a native build without a store', () => {
  const price = vi.spyOn(billing, 'priceLabel').mockReturnValue('WEB PRICE')
  const { container } = render(<AuthCtx.Provider value={auth}><Passport onBack={() => {}} onSignIn={() => {}} onUpsell={vi.fn()} onMultiplayer={() => {}} /></AuthCtx.Provider>)
  expect(container.querySelector('.passport-unlock')).toBeNull()
  expect(price).not.toHaveBeenCalled()
})
