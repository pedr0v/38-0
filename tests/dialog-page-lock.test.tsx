// @vitest-environment jsdom
import './dom-setup'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ auth: {} as Record<string, unknown> }))
vi.mock('../src/authContext', () => ({ useAuth: () => mocks.auth }))
vi.mock('../src/lib/supabase', () => ({ cloudEnabled: true, getSupabase: async () => ({ rpc: async () => ({ data: true, error: null }) }) }))

import { DialogOverlay } from '../src/components/DialogOverlay'
import { FavoriteClubModal } from '../src/components/FavoriteClubModal'
import { OverlaySheet } from '../src/components/OverlaySheet'
import { OnboardingIntro } from '../src/components/onboarding/OnboardingIntro'
import { OnboardingInvite } from '../src/components/onboarding/OnboardingInvite'

// A phone held sideways: no app shell (wider than 640px) and only 360px of height.
function shortViewport(width: number, height: number) {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width })
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: height })
}

beforeEach(() => {
  shortViewport(740, 360)
  document.body.style.overflow = 'auto'
  mocks.auth = {
    cloudEnabled: true,
    isRegistered: true,
    userId: 'user-1',
    favoriteClub: null,
    favoriteClubPrompted: false,
    setFavoriteClub: vi.fn(async () => ({ ok: true })),
  }
})
afterEach(() => {
  cleanup()
  document.body.style.overflow = ''
})

describe('the page behind a dialog on a short viewport', () => {
  it.each([
    ['DialogOverlay', () => <DialogOverlay ariaLabel="Substituição"><button type="button">Sair</button></DialogOverlay>],
    ['FavoriteClubModal', () => <FavoriteClubModal />],
    ['OnboardingIntro', () => <OnboardingIntro onPlay={() => {}} onSignIn={() => {}} />],
    ['OnboardingInvite', () => <OnboardingInvite onInvite={() => {}} onLater={() => {}} />],
    ['OverlaySheet', () => <OverlaySheet open onClose={() => {}} desktop="modal" labelledBy="conta-title"><h2 id="conta-title">Conta</h2><button type="button">Entrar</button></OverlaySheet>],
  ])('%s holds the page still while open and gives it back on close', (_name, dialog) => {
    const view = render(dialog())
    expect(document.body.style.overflow).toBe('hidden')
    view.unmount()
    expect(document.body.style.overflow).toBe('auto')
  })

  it('keeps the page held until the last of stacked dialogs closes', () => {
    const sheet = render(
      <OverlaySheet open onClose={() => {}} desktop="modal" labelledBy="conta-title"><h2 id="conta-title">Conta</h2><button type="button">Entrar</button></OverlaySheet>,
    )
    const overlay = render(<DialogOverlay ariaLabel="Oferta"><button type="button">Ok</button></DialogOverlay>)
    expect(screen.getAllByRole('dialog')).toHaveLength(2)
    sheet.unmount()
    expect(document.body.style.overflow).toBe('hidden')
    overlay.unmount()
    expect(document.body.style.overflow).toBe('auto')
  })

  it('leaves the page alone when the favorite club prompt does not open', () => {
    mocks.auth = { ...mocks.auth, favoriteClubPrompted: true }
    render(<FavoriteClubModal />)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.body.style.overflow).toBe('auto')
  })
})
