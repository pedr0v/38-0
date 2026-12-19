// @vitest-environment jsdom
import './dom-setup'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ auth: {} as Record<string, unknown> }))
vi.mock('../src/authContext', async (importOriginal) => ({ ...(await importOriginal<typeof import('../src/authContext')>()), useAuth: () => mocks.auth }))
vi.mock('../src/lib/supabase', () => ({ cloudEnabled: true, getSupabase: async () => ({ rpc: async () => ({ data: true, error: null }) }) }))

import { DialogOverlay } from '../src/components/DialogOverlay'
import { FavoriteClubModal } from '../src/components/FavoriteClubModal'
import { OverlaySheet } from '../src/components/OverlaySheet'
import { OnboardingIntro } from '../src/components/onboarding/OnboardingIntro'
import { OnboardingInvite } from '../src/components/onboarding/OnboardingInvite'
import { useNoticeDialog } from '../src/components/useNoticeDialog'
import { Home } from '../src/screens/Home'
import { setLang } from '../src/i18n'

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
  vi.restoreAllMocks()
  localStorage.clear()
  setLang('pt')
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

  it('holds the page still while the Home setup sheet is open and gives it back on close', () => {
    mocks.auth = {
      ready: true, session: null, userId: null, email: null, isRegistered: false, paid: false, renewsAt: null,
      provider: null, subscriptionActive: false, displayName: null, displayNameChangedAt: null, cloudEnabled: false,
    }
    setLang('pt')
    vi.spyOn(window, 'matchMedia').mockImplementation((query) => ({
      matches: /max-width:\s*(\d+)px/.test(query) ? 740 <= Number(/max-width:\s*(\d+)px/.exec(query)![1]) : false,
      media: query, onchange: null, addListener: () => {}, removeListener: () => {},
      addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
    }))
    const noop = () => {}
    const view = render(<Home onStart={noop} onContinue={noop} onTrophies={noop} onMultiplayer={noop} />)
    expect(document.body.style.overflow).toBe('auto')
    fireEvent.click(view.container.querySelector<HTMLButtonElement>('[data-competition="copa-do-mundo"]')!)
    const sheet = screen.getByRole('dialog', { name: 'Ficha da campanha' })
    expect(document.body.style.overflow).toBe('hidden')
    fireEvent.click(within(sheet).getByRole('button', { name: 'Fechar' }))
    expect(screen.queryByRole('dialog', { name: 'Ficha da campanha' })).toBeNull()
    expect(document.body.style.overflow).toBe('auto')
  })

  it('a club notice holds the page still while open and gives it back when it closes', () => {
    function Notice() {
      const [open, setOpen] = useState(true)
      const dialog = useNoticeDialog(open)
      return open
        ? <dialog ref={dialog}><button type="button" onClick={() => setOpen(false)}>Fechar</button></dialog>
        : null
    }
    render(<Notice />)
    expect(document.body.style.overflow).toBe('hidden')
    fireEvent.click(screen.getByText('Fechar', { selector: 'button' }))
    expect(document.body.style.overflow).toBe('auto')
  })
})
