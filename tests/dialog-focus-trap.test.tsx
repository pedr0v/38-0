// @vitest-environment jsdom
import './dom-setup'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { StrictMode, useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ auth: {} as Record<string, unknown> }))
vi.mock('../src/authContext', async (importOriginal) => ({ ...(await importOriginal<typeof import('../src/authContext')>()), useAuth: () => mocks.auth }))
vi.mock('../src/lib/supabase', () => ({ cloudEnabled: true, getSupabase: async () => ({ rpc: async () => ({ data: true, error: null }) }) }))

import { DialogOverlay } from '../src/components/DialogOverlay'
import { FavoriteClubModal } from '../src/components/FavoriteClubModal'
import { OnboardingIntro } from '../src/components/onboarding/OnboardingIntro'
import { OnboardingInvite } from '../src/components/onboarding/OnboardingInvite'
import { setLang } from '../src/i18n'

// jsdom has no layout: give every node the rect a browser gives a rendered one.
const rect = new DOMRect(0, 0, 10, 10)
const oneRect: DOMRectList = Object.assign([rect], { item: (index: number) => (index === 0 ? rect : null) })

beforeEach(() => {
  setLang('pt')
  vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue(oneRect)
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
})

const outside = () => screen.getByRole('button', { name: 'Fora' })

// Tab from the last control wraps to the first, Shift+Tab from the first wraps to the last, and a
// Tab that starts outside the dialog lands inside it.
function expectTabCycle(first: HTMLElement, last: HTMLElement) {
  last.focus()
  expect(fireEvent.keyDown(last, { key: 'Tab' })).toBe(false)
  expect(document.activeElement).toBe(first)
  expect(fireEvent.keyDown(first, { key: 'Tab', shiftKey: true })).toBe(false)
  expect(document.activeElement).toBe(last)
  outside().focus()
  expect(fireEvent.keyDown(outside(), { key: 'Tab' })).toBe(false)
  expect(document.activeElement).toBe(first)
  outside().focus()
  expect(fireEvent.keyDown(outside(), { key: 'Tab', shiftKey: true })).toBe(false)
  expect(document.activeElement).toBe(last)
}

describe('the shared focus trap of a dialog', () => {
  it('keeps Tab and Shift+Tab inside the favorite club prompt, and Escape does not close it', () => {
    render(<><button type="button">Fora</button><FavoriteClubModal /></>)
    const dialog = screen.getByRole('dialog', { name: 'Qual é o seu time do coração?' })
    const field = within(dialog).getByRole('combobox')
    // The club field keeps its own autoFocus.
    expect(document.activeElement).toBe(field)
    // "Escolher" waits for a club (disabled), so "Passar" is the last stop.
    expectTabCycle(field, within(dialog).getByRole('button', { name: 'Passar' }))

    expect(fireEvent.keyDown(document, { key: 'Escape' })).toBe(false)
    expect(screen.getByRole('dialog')).toBeTruthy()
    expect(mocks.auth.setFavoriteClub).not.toHaveBeenCalled()
  })

  it('keeps Tab and Shift+Tab inside the opening screens', () => {
    render(<><button type="button">Fora</button><OnboardingIntro onPlay={() => {}} onSignIn={() => {}} /></>)
    const dialog = screen.getByRole('dialog')
    // The dialog takes the focus, not its first button (no ring on a touch screen).
    expect(document.activeElement).toBe(dialog)
    // The two slides off screen are inert, so the trap skips anything in them.
    expect(dialog.querySelectorAll('.onb-slide[inert]')).toHaveLength(2)
    expectTabCycle(
      within(dialog).getByRole('button', { name: 'Pular' }),
      within(dialog).getByRole('button', { name: 'Já tenho conta' }),
    )
  })

  it('keeps Tab and Shift+Tab inside the invite to a room', () => {
    render(<><button type="button">Fora</button><OnboardingInvite onInvite={() => {}} onLater={() => {}} /></>)
    const dialog = screen.getByRole('dialog')
    expect(document.activeElement).toBe(dialog)
    expectTabCycle(
      within(dialog).getByRole('button', { name: 'Depois' }),
      within(dialog).getByRole('button', { name: 'Ir para o início' }),
    )
  })

  it('leaves a control under an inert node out of the cycle, at either end', () => {
    render(
      <>
        <button type="button">Fora</button>
        <DialogOverlay ariaLabel="Slides">
          <div inert><button type="button">Antes</button></div>
          <button type="button">Primeiro</button>
          <button type="button">Último</button>
          <div inert><button type="button">Depois</button></div>
        </DialogOverlay>
      </>,
    )
    expectTabCycle(screen.getByRole('button', { name: 'Primeiro' }), screen.getByRole('button', { name: 'Último' }))
  })

  it.each([
    ['OnboardingIntro', (behind: boolean) => <OnboardingIntro onPlay={() => {}} onSignIn={() => {}} behind={behind} />],
    ['OnboardingInvite', (behind: boolean) => <OnboardingInvite onInvite={() => {}} onLater={() => {}} behind={behind} />],
  ])('%s leaves the focus where it is when the account sheet comes over it', (_name, flow) => {
    const view = render(<button type="button">Fora</button>)
    outside().focus()
    view.rerender(<><button type="button">Fora</button>{flow(false)}</>)
    const dialog = screen.getByRole('dialog')
    expect(document.activeElement).toBe(dialog)
    // The sheet places the focus itself; the flow does not send it back to the page behind.
    view.rerender(<><button type="button">Fora</button>{flow(true)}</>)
    expect(document.activeElement).toBe(dialog)
    expect(fireEvent.keyDown(dialog, { key: 'Tab' })).toBe(true)
  })

  it.each([
    ['OnboardingIntro', () => <OnboardingIntro onPlay={() => {}} onSignIn={() => {}} behind />],
    ['OnboardingInvite', () => <OnboardingInvite onInvite={() => {}} onLater={() => {}} behind />],
  ])('%s behind the account sheet takes neither the focus nor Tab nor Escape', (_name, flow) => {
    render(<><button type="button">Fora</button>{flow()}</>)
    outside().focus()
    expect(fireEvent.keyDown(outside(), { key: 'Tab' })).toBe(true)
    expect(fireEvent.keyDown(outside(), { key: 'Tab', shiftKey: true })).toBe(true)
    expect(fireEvent.keyDown(document, { key: 'Escape' })).toBe(true)
    expect(document.activeElement).toBe(outside())
  })

  it('hands Tab to the account sheet over the flow and takes it back, focus kept, when it closes', () => {
    function Flow() {
      const [account, setAccount] = useState(false)
      return (
        <>
          <button type="button">Fora</button>
          <OnboardingIntro onPlay={() => {}} onSignIn={() => setAccount(true)} behind={account} />
          {account && (
            <DialogOverlay ariaLabel="Conta" onClose={() => setAccount(false)}>
              <button type="button">Entrar</button>
              <button type="button">Criar conta</button>
            </DialogOverlay>
          )}
        </>
      )
    }
    render(<Flow />)
    const signIn = screen.getByRole('button', { name: 'Já tenho conta' })
    signIn.focus()
    fireEvent.click(signIn)

    const sheet = screen.getByRole('dialog', { name: 'Conta' })
    const enter = within(sheet).getByRole('button', { name: 'Entrar' })
    const create = within(sheet).getByRole('button', { name: 'Criar conta' })
    expect(document.activeElement).toBe(enter)
    expectTabCycle(enter, create)

    // Escape belongs to the sheet: it closes and gives the focus back to the button that opened it.
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: 'Conta' })).toBeNull()
    expect(document.activeElement).toBe(signIn)
    // The flow traps Tab again, and did not pull the focus off that button to its panel.
    expectTabCycle(screen.getByRole('button', { name: 'Pular' }), signIn)
  })

  // src/main.tsx renders under StrictMode, which mounts, cleans up and mounts every effect again.
  it.each([
    ['plain', false],
    ['StrictMode', true],
  ])('gives the focus back to the opener when a dialog closes on Escape (%s)', (_name, strict) => {
    function Opener() {
      const [open, setOpen] = useState(false)
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>Abrir</button>
          {open && (
            <DialogOverlay ariaLabel="Painel" onClose={() => setOpen(false)}>
              <button type="button">Primeiro</button>
              <button type="button">Último</button>
            </DialogOverlay>
          )}
        </>
      )
    }
    render(strict ? <StrictMode><Opener /></StrictMode> : <Opener />)
    const opener = screen.getByRole('button', { name: 'Abrir' })
    opener.focus()
    fireEvent.click(opener)
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Primeiro' }))

    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(opener)
  })

  it('gives the focus back to what had it when the opening screens close', () => {
    const view = render(<><button type="button">Fora</button></>)
    outside().focus()
    view.rerender(<><button type="button">Fora</button><OnboardingInvite onInvite={() => {}} onLater={() => {}} /></>)
    expect(document.activeElement).toBe(screen.getByRole('dialog'))
    view.rerender(<><button type="button">Fora</button></>)
    expect(document.activeElement).toBe(outside())
  })
})
