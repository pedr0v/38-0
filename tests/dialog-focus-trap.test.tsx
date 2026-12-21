// @vitest-environment jsdom
import './dom-setup'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { StrictMode, useRef, useState, type ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ auth: {} as Record<string, unknown> }))
vi.mock('../src/authContext', async (importOriginal) => ({ ...(await importOriginal<typeof import('../src/authContext')>()), useAuth: () => mocks.auth }))
vi.mock('../src/lib/supabase', () => ({ cloudEnabled: true, getSupabase: async () => ({ rpc: async () => ({ data: true, error: null }) }) }))

import { AccountLegalPanel } from '../src/components/AccountLegalPanel'
import { ClubPicker } from '../src/components/ClubPicker'
import { DialogOverlay } from '../src/components/DialogOverlay'
import { FavoriteClubModal } from '../src/components/FavoriteClubModal'
import { OnboardingIntro } from '../src/components/onboarding/OnboardingIntro'
import { OnboardingInvite } from '../src/components/onboarding/OnboardingInvite'
import { OverlaySheet } from '../src/components/OverlaySheet'
import { PitchMap } from '../src/components/PitchMap'
import { StickerCard } from '../src/components/StickerCard'
import { useDialogFocusTrap } from '../src/components/useDialogFocusTrap'
import type { Player } from '../src/data/types'
import { FORMATIONS } from '../src/engine/formations'
import { useSlotSwap } from '../src/slotSwap'
import { Home } from '../src/screens/Home'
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

// jsdom moves no focus on a press. A browser moves it to what was pressed, which is the body for a
// node that takes no focus or that left the page, unless the mousedown was cancelled.
function pressLikeABrowser(node: HTMLElement) {
  if (fireEvent.mouseDown(node) && document.activeElement instanceof HTMLElement) document.activeElement.blur()
}

describe('a press on the backdrop of a dialog', () => {
  it.each([
    ['plain', false],
    ['StrictMode', true],
  ])('gives the focus back to the opener when the press closes the dialog (%s)', (_name, strict) => {
    function Opener() {
      const [open, setOpen] = useState(false)
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>Abrir</button>
          {open && (
            <DialogOverlay ariaLabel="Painel" onClose={() => setOpen(false)}>
              <p>Texto</p>
              <button type="button">Primeiro</button>
            </DialogOverlay>
          )}
        </>
      )
    }
    render(strict ? <StrictMode><Opener /></StrictMode> : <Opener />)
    const opener = screen.getByRole('button', { name: 'Abrir' })
    opener.focus()
    fireEvent.click(opener)

    // A press inside the panel neither closes the dialog nor is cancelled.
    expect(fireEvent.mouseDown(screen.getByText('Texto'))).toBe(true)
    expect(screen.getByRole('dialog')).toBeTruthy()

    pressLikeABrowser(screen.getByRole('dialog'))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(opener)
  })

  it('keeps the focus inside a dialog whose backdrop does not close it', () => {
    const close = vi.fn()
    render(
      <>
        <button type="button">Fora</button>
        <DialogOverlay ariaLabel="Painel" onClose={close} closeOnBackdrop={false}>
          <button type="button">Dentro</button>
        </DialogOverlay>
      </>,
    )
    const inside = screen.getByRole('button', { name: 'Dentro' })
    expect(document.activeElement).toBe(inside)
    pressLikeABrowser(screen.getByRole('dialog'))
    expect(close).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(inside)
  })

  it('keeps the focus in the club field of the favorite club prompt', () => {
    render(<><button type="button">Fora</button><FavoriteClubModal /></>)
    const field = screen.getByRole('combobox')
    expect(document.activeElement).toBe(field)
    pressLikeABrowser(screen.getByTestId('favorite-club-overlay'))
    expect(screen.getByRole('dialog', { name: 'Qual é o seu time do coração?' })).toBeTruthy()
    expect(document.activeElement).toBe(field)
  })
})

describe('layers of the shared dialog stack', () => {
  it('gives the focus back to what had it before the opening screens, after the account sheet came over them and left', () => {
    function Page({ flow }: { flow: boolean }) {
      const [account, setAccount] = useState(false)
      return (
        <>
          <button type="button">Fora</button>
          {flow && <OnboardingIntro onPlay={() => {}} onSignIn={() => setAccount(true)} behind={account} />}
          {account && (
            <DialogOverlay ariaLabel="Conta" onClose={() => setAccount(false)}>
              <button type="button">Entrar</button>
            </DialogOverlay>
          )}
        </>
      )
    }
    const view = render(<Page flow={false} />)
    outside().focus()
    view.rerender(<Page flow />)
    const signIn = screen.getByRole('button', { name: 'Já tenho conta' })
    signIn.focus()
    fireEvent.click(signIn)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(document.activeElement).toBe(signIn)

    // The flow kept its opener while the sheet covered it, instead of taking its own button as one.
    view.rerender(<Page flow={false} />)
    expect(document.activeElement).toBe(outside())
  })

  it('leaves the focus in the top dialog when the dialog under it unmounts first', () => {
    function Page({ lower, upper }: { lower: boolean; upper: boolean }) {
      return (
        <>
          <button type="button">Fora</button>
          {lower && <DialogOverlay ariaLabel="Embaixo"><button type="button">Embaixo</button></DialogOverlay>}
          {upper && (
            <DialogOverlay ariaLabel="Em cima">
              <button type="button">Primeiro</button>
              <button type="button">Último</button>
            </DialogOverlay>
          )}
        </>
      )
    }
    const view = render(<Page lower={false} upper={false} />)
    outside().focus()
    view.rerender(<Page lower upper />)
    const first = screen.getByRole('button', { name: 'Primeiro' })
    expect(document.activeElement).toBe(first)

    // The lower dialog does not send the focus back to the page from under the top one.
    view.rerender(<Page lower={false} upper />)
    expect(document.activeElement).toBe(first)
    expectTabCycle(first, screen.getByRole('button', { name: 'Último' }))
    // The top dialog came from a control of the lower one, gone now: it gives the focus to the page.
    view.rerender(<Page lower={false} upper={false} />)
    expect(document.activeElement).toBe(outside())
  })

  it('keeps the opener of a layer that came from a dialog sent behind it later', () => {
    function Page({ behind, help }: { behind: boolean; help: boolean }) {
      return (
        <>
          <button type="button">Fora</button>
          <OnboardingIntro onPlay={() => {}} onSignIn={() => {}} behind={behind} />
          {help && <DialogOverlay ariaLabel="Ajuda"><button type="button">Entendi</button></DialogOverlay>}
        </>
      )
    }
    const view = render(<Page behind={false} help={false} />)
    const signIn = screen.getByRole('button', { name: 'Já tenho conta' })
    signIn.focus()
    view.rerender(<Page behind={false} help />)
    view.rerender(<Page behind help />)
    // The opening screens stay on the page, behind: the help gives the focus back to their button.
    view.rerender(<Page behind help={false} />)
    expect(document.activeElement).toBe(signIn)
  })

  it('gives the focus back to the page when a dialog and the one it opened close together', () => {
    function Page({ open }: { open: boolean }) {
      const [offer, setOffer] = useState(false)
      return (
        <>
          <button type="button">Fora</button>
          {open && (
            <DialogOverlay ariaLabel="Conta">
              <button type="button" onClick={() => setOffer(true)}>Ver oferta</button>
              {offer && <DialogOverlay ariaLabel="Oferta"><button type="button">Assinar</button></DialogOverlay>}
            </DialogOverlay>
          )}
        </>
      )
    }
    const view = render(<Page open={false} />)
    outside().focus()
    view.rerender(<Page open />)
    fireEvent.click(screen.getByRole('button', { name: 'Ver oferta' }))
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Assinar' }))
    view.rerender(<Page open={false} />)
    expect(document.activeElement).toBe(outside())
  })

  it('lets a dialog over a sheet own Tab and Escape, then gives the focus back inside the sheet', () => {
    const closeSheet = vi.fn()
    function Page() {
      const [offer, setOffer] = useState(false)
      return (
        <>
          <button type="button">Fora</button>
          <OverlaySheet open onClose={closeSheet} desktop="modal" labelledBy="conta-title">
            <h2 id="conta-title">Conta</h2>
            <button type="button" onClick={() => setOffer(true)}>Ver oferta</button>
          </OverlaySheet>
          {offer && (
            <DialogOverlay ariaLabel="Oferta" onClose={() => setOffer(false)}>
              <button type="button">Assinar</button>
              <button type="button">Agora não</button>
            </DialogOverlay>
          )}
        </>
      )
    }
    render(<Page />)
    const opener = screen.getByRole('button', { name: 'Ver oferta' })
    opener.focus()
    fireEvent.click(opener)
    const join = screen.getByRole('button', { name: 'Assinar' })
    expect(document.activeElement).toBe(join)
    expectTabCycle(join, screen.getByRole('button', { name: 'Agora não' }))

    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: 'Oferta' })).toBeNull()
    expect(closeSheet).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(opener)
    fireEvent.keyDown(opener, { key: 'Escape' })
    expect(closeSheet).toHaveBeenCalledTimes(1)
  })

  it('leaves Escape to a control in the dialog that already handled it', () => {
    const close = vi.fn()
    render(
      <>
        <button type="button">Fora</button>
        <DialogOverlay ariaLabel="Painel" onClose={close}>
          <button type="button" onKeyDown={(event) => { if (event.key === 'Escape') event.preventDefault() }}>Lista</button>
        </DialogOverlay>
      </>,
    )
    const list = screen.getByRole('button', { name: 'Lista' })
    fireEvent.keyDown(list, { key: 'Escape' })
    expect(close).not.toHaveBeenCalled()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('leaves the keys of a modal outside the stack to that modal', () => {
    const close = vi.fn()
    render(
      <>
        <DialogOverlay ariaLabel="Painel" onClose={close}><button type="button">Dentro</button></DialogOverlay>
        <div role="dialog" aria-modal="true" aria-label="Aviso"><button type="button">Ok</button></div>
      </>,
    )
    const ok = screen.getByRole('button', { name: 'Ok' })
    ok.focus()
    expect(fireEvent.keyDown(ok, { key: 'Tab' })).toBe(true)
    fireEvent.keyDown(ok, { key: 'Escape' })
    expect(close).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(ok)
  })

  it('leaves the keys of a modal inside a sheet, and outside the stack, to that modal', () => {
    const close = vi.fn()
    render(
      <OverlaySheet open onClose={close} desktop="modal" labelledBy="conta-title">
        <h2 id="conta-title">Conta</h2>
        <button type="button">Sair</button>
        <div role="dialog" aria-modal="true" aria-label="Aviso"><button type="button">Ok</button></div>
      </OverlaySheet>,
    )
    const ok = screen.getByRole('button', { name: 'Ok' })
    ok.focus()
    expect(fireEvent.keyDown(ok, { key: 'Tab' })).toBe(true)
    fireEvent.keyDown(ok, { key: 'Escape' })
    expect(close).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(ok)
  })
})

describe('keys after the trap', () => {
  it('lets Tab and Escape go on to the listeners of the window and the document, the Escape marked handled', () => {
    const heard: string[] = []
    const onWindow = (event: KeyboardEvent) => heard.push(`window ${event.key} ${event.defaultPrevented}`)
    const onDocument = (event: KeyboardEvent) => heard.push(`document ${event.key} ${event.defaultPrevented}`)
    window.addEventListener('keydown', onWindow)
    document.addEventListener('keydown', onDocument)
    try {
      const close = vi.fn()
      render(
        <>
          <button type="button">Fora</button>
          <DialogOverlay ariaLabel="Painel" onClose={close}>
            <button type="button">Assinar</button>
            <button type="button">Agora não</button>
          </DialogOverlay>
        </>,
      )
      const last = screen.getByRole('button', { name: 'Agora não' })
      last.focus()
      fireEvent.keyDown(last, { key: 'Tab' })
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Assinar' }))
      // Taken in the capture phase, from a node behind the dialog.
      outside().focus()
      fireEvent.keyDown(outside(), { key: 'Tab' })
      fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
      expect(close).toHaveBeenCalledTimes(1)
      expect(heard).toEqual([
        'document Tab true', 'window Tab true',
        'document Tab true', 'window Tab true',
        'document Escape true', 'window Escape true',
      ])
    } finally {
      window.removeEventListener('keydown', onWindow)
      document.removeEventListener('keydown', onDocument)
    }
  })

  it('closes only the top layer for an Escape from an open club list behind it', () => {
    const close = vi.fn()
    render(
      <>
        <ClubPicker value={null} onChange={() => {}} label="Time" />
        <DialogOverlay ariaLabel="Painel" onClose={close}>
          <button type="button">Dentro</button>
        </DialogOverlay>
      </>,
    )
    const field = screen.getByRole('combobox')
    field.focus()
    fireEvent.change(field, { target: { value: 'Fla' } })
    expect(screen.getByRole('listbox')).toBeTruthy()
    fireEvent.keyDown(field, { key: 'Escape' })
    expect(close).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('listbox')).toBeTruthy()
  })

  it('closes only the dialog over a tap selection on the pitch, and the next Escape lets go of the player', () => {
    const F433 = FORMATIONS.find((formation) => formation.id === '4-3-3')!
    const close = vi.fn()
    function Page({ dialog }: { dialog: boolean }) {
      const swap = useSlotSwap({ targetsFor: (from) => (from === 1 ? [4] : from === 4 ? [1] : []), onSwap: () => {} })
      return (
        <>
          <PitchMap
            formation={F433}
            slots={F433.slots.map((slot, index) => ({ label: slot.label, name: index === 1 ? 'Leandro' : index === 4 ? 'Júnior' : null }))}
            ariaLabel="XI"
            swap={swap}
          />
          {dialog && <DialogOverlay ariaLabel="Detalhes" onClose={close}><button type="button">Ok</button></DialogOverlay>}
        </>
      )
    }
    const view = render(<Page dialog={false} />)
    const leandro = () => screen.getByRole('button', { name: /Leandro/ })
    fireEvent.click(leandro())
    expect(leandro().getAttribute('aria-pressed')).toBe('true')
    view.rerender(<Page dialog />)
    fireEvent.keyDown(screen.getByRole('button', { name: 'Ok' }), { key: 'Escape' })
    expect(close).toHaveBeenCalledTimes(1)
    expect(leandro().getAttribute('aria-pressed')).toBe('true')
    view.rerender(<Page dialog={false} />)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(leandro().getAttribute('aria-pressed')).toBe('false')
  })

  it('keeps the menu of a sticker open behind a dialog that Escape closes, and the next Escape closes it', () => {
    const player: Player = { name: 'Zico', pos: ['MEI'], overall: 95, facts: { role: 'titular' } }
    const close = vi.fn()
    function Page({ dialog }: { dialog: boolean }) {
      return (
        <>
          <StickerCard player={player} hidden={false} disabled={false} onClick={() => {}} onSuggestOverall={() => {}} />
          {dialog && <DialogOverlay ariaLabel="Detalhes" onClose={close}><button type="button">Ok</button></DialogOverlay>}
        </>
      )
    }
    const view = render(<Page dialog={false} />)
    fireEvent.click(screen.getByRole('button', { name: 'Opções para Zico' }))
    expect(screen.getByRole('menu')).toBeTruthy()
    view.rerender(<Page dialog />)
    fireEvent.keyDown(screen.getByRole('button', { name: 'Ok' }), { key: 'Escape' })
    expect(close).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('menu')).toBeTruthy()
    view.rerender(<Page dialog={false} />)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
  })
})

describe('the legal document over the account drawer', () => {
  const page = { href: 'about:blank', title: 'Termos de uso', opener: null }

  it('wraps a Tab that leaves the frame, and steps Shift+Tab back into it through the catch', () => {
    render(<><button type="button">Fora</button><AccountLegalPanel page={page} onClose={() => {}} /></>)
    const close = screen.getByRole('button', { name: 'fechar documento' })
    const frame = screen.getByTitle('Termos de uso')
    expect(document.activeElement).toBe(close)
    // From the close button, the browser moves the focus on into the frame.
    expect(fireEvent.keyDown(close, { key: 'Tab' })).toBe(true)
    frame.focus()
    expect(fireEvent.keyDown(frame, { key: 'Tab' })).toBe(false)
    expect(document.activeElement).toBe(close)
    // The catch after the frame takes the focus, and the default action of the key goes on from it.
    expect(fireEvent.keyDown(close, { key: 'Tab', shiftKey: true })).toBe(true)
    expect(document.activeElement).toBe(frame.nextElementSibling)
    // A Tab from outside lands on the close button.
    outside().focus()
    expect(fireEvent.keyDown(outside(), { key: 'Tab' })).toBe(false)
    expect(document.activeElement).toBe(close)
  })

  it('closes on Escape before the drawer under it, and the next Escape closes the drawer', () => {
    const closeDrawer = vi.fn()
    function Drawer() {
      const [legal, setLegal] = useState(true)
      return (
        <OverlaySheet
          open
          onClose={closeDrawer}
          desktop="modal"
          labelledBy="conta-title"
          cover={legal && <AccountLegalPanel page={page} onClose={() => setLegal(false)} />}
        >
          <h2 id="conta-title">Conta</h2>
          <div inert={legal}><button type="button">Termos</button></div>
        </OverlaySheet>
      )
    }
    render(<Drawer />)
    const close = screen.getByRole('button', { name: 'fechar documento' })
    expect(document.activeElement).toBe(close)
    fireEvent.keyDown(close, { key: 'Escape' })
    expect(screen.queryByTitle('Termos de uso')).toBeNull()
    expect(closeDrawer).not.toHaveBeenCalled()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(closeDrawer).toHaveBeenCalledTimes(1)
  })
})

// A press moves the focus to the nearest focusable node around what it lands on, or to the body.
function pressTextLikeABrowser(node: HTMLElement) {
  if (!fireEvent.mouseDown(node)) return
  const target = node.closest<HTMLElement>('a[href], button, input, select, textarea, iframe, [tabindex]')
  if (target) target.focus()
  else if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
}

const nextTick = () => new Promise((resolve) => window.setTimeout(resolve))

describe('a Tab the browser moves out of the top dialog', () => {
  // Safari's Tab skips buttons: from a field before the last control, its next stop can be a field
  // behind the dialog, or its own toolbar.
  function Form() {
    return (
      <>
        <button type="button">Fora</button>
        <DialogOverlay ariaLabel="Ficha" onClose={() => {}}>
          <button type="button">Fechar</button>
          <input aria-label="Nome" />
          <button type="button">Começar</button>
        </DialogOverlay>
        <input aria-label="Atrás" />
      </>
    )
  }

  it.each([
    ['Tab', false, 'Fechar'],
    ['Shift+Tab', true, 'Começar'],
  ])('brings a %s that lands on a field behind the dialog back to the other end', (_key, shiftKey, end) => {
    render(<Form />)
    const name = screen.getByRole('textbox', { name: 'Nome' })
    name.focus()
    // Not an end of the panel: the browser moves this one.
    expect(fireEvent.keyDown(name, { key: 'Tab', shiftKey })).toBe(true)
    screen.getByRole('textbox', { name: 'Atrás' }).focus()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: end }))
  })

  it('brings a Tab that leaves the page back to the first control', async () => {
    render(<Form />)
    const name = screen.getByRole('textbox', { name: 'Nome' })
    name.focus()
    fireEvent.keyDown(name, { key: 'Tab' })
    name.blur()
    expect(document.activeElement).toBe(document.body)
    await nextTick()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Fechar' }))
  })

  it('leaves alone a focus moved outside without a Tab, and once the Tab has landed', async () => {
    render(<Form />)
    const name = screen.getByRole('textbox', { name: 'Nome' })
    const behind = screen.getByRole('textbox', { name: 'Atrás' })
    name.focus()
    behind.focus()
    expect(document.activeElement).toBe(behind)

    name.focus()
    fireEvent.keyDown(name, { key: 'Tab' })
    screen.getByRole('button', { name: 'Começar' }).focus()
    await nextTick()
    behind.focus()
    expect(document.activeElement).toBe(behind)
  })

  it('does not wait for a move after a Tab that a control inside handled', () => {
    render(<Form />)
    const name = screen.getByRole('textbox', { name: 'Nome' })
    const behind = screen.getByRole('textbox', { name: 'Atrás' })
    // A field that takes Tab for itself (a suggestion accepted): the browser moves nothing.
    name.addEventListener('keydown', (event) => event.preventDefault())
    name.focus()
    fireEvent.keyDown(name, { key: 'Tab' })
    expect(document.activeElement).toBe(name)
    behind.focus()
    expect(document.activeElement).toBe(behind)
  })

  it('leaves the focus to a layer that opens over the dialog before the Tab lands', () => {
    function Layers({ over }: { over: boolean }) {
      return (
        <>
          <Form />
          {over && <DialogOverlay ariaLabel="Por cima" onClose={() => {}}><button type="button">Ok</button></DialogOverlay>}
        </>
      )
    }
    const view = render(<Layers over={false} />)
    const name = screen.getByRole('textbox', { name: 'Nome' })
    name.focus()
    fireEvent.keyDown(name, { key: 'Tab' })
    view.rerender(<Layers over />)
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Ok' }))
  })

  it('leaves a Tab into a modal outside the stack to that modal', () => {
    render(
      <>
        <DialogOverlay ariaLabel="Ficha" onClose={() => {}}>
          <input aria-label="Nome" />
          <button type="button">Começar</button>
        </DialogOverlay>
        <div role="dialog" aria-modal="true"><input aria-label="Outro" /></div>
      </>,
    )
    const name = screen.getByRole('textbox', { name: 'Nome' })
    name.focus()
    fireEvent.keyDown(name, { key: 'Tab' })
    const other = screen.getByRole('textbox', { name: 'Outro' })
    other.focus()
    expect(document.activeElement).toBe(other)
  })
})

describe('a press on text inside the top dialog', () => {
  it('keeps the focus in a panel that has no tab stop of its own, and gives the panel back as it was', () => {
    function Panel({ open }: { open: boolean }) {
      const ref = useRef<HTMLDivElement>(null)
      useDialogFocusTrap(ref, { open })
      return <div ref={ref} role="dialog" aria-modal="true" aria-label="Painel"><h2>Título</h2><button type="button">Ok</button></div>
    }
    const view = render(<><button type="button">Fora</button><Panel open /></>)
    const panel = screen.getByRole('dialog', { name: 'Painel' })
    pressTextLikeABrowser(screen.getByRole('heading', { name: 'Título' }))
    expect(document.activeElement).toBe(panel)
    // Tab from the panel goes on to its first control.
    expect(fireEvent.keyDown(panel, { key: 'Tab' })).toBe(true)

    view.rerender(<><button type="button">Fora</button><Panel open={false} /></>)
    expect(panel.hasAttribute('tabindex')).toBe(false)
  })

  it('leaves the typing in the club field of the favorite club prompt', () => {
    render(<><button type="button">Fora</button><FavoriteClubModal /></>)
    const dialog = screen.getByRole('dialog', { name: 'Qual é o seu time do coração?' })
    const field = within(dialog).getByRole('combobox')
    expect(document.activeElement).toBe(field)
    const blur = vi.fn()
    field.addEventListener('blur', blur)
    // The press is held before the browser moves the focus: the field never loses it.
    expect(fireEvent.mouseDown(screen.getByText('Seus pontos no Desafio do Dia vão somar no ranking de torcidas.'))).toBe(false)
    expect(document.activeElement).toBe(field)
    expect(blur).not.toHaveBeenCalled()
    fireEvent.change(field, { target: { value: 'Flam' } })
    expect(within(dialog).getByRole('option', { name: /Flamengo/ })).toBeTruthy()

    // From another control of the prompt, a press on the title goes back to the field too.
    within(dialog).getByRole('button', { name: 'Passar' }).focus()
    pressTextLikeABrowser(screen.getByRole('heading', { name: 'Qual é o seu time do coração?' }))
    expect(document.activeElement).toBe(field)
    expect(within(dialog).queryByRole('listbox')).toBeNull()
    // A tap WebKit sends to the panel without a mouse event.
    fireEvent.change(field, { target: { value: 'Flame' } })
    act(() => dialog.focus())
    expect(document.activeElement).toBe(field)
    expect(within(dialog).queryByRole('listbox')).toBeNull()
  })

  it('closes the club list on a press on the text, so "Passar" under it takes the next press', () => {
    render(<FavoriteClubModal />)
    const dialog = screen.getByRole('dialog')
    const field = within(dialog).getByRole('combobox')
    fireEvent.change(field, { target: { value: 'Fla' } })
    expect(within(dialog).getByRole('listbox')).toBeTruthy()
    pressTextLikeABrowser(screen.getByText('Seus pontos no Desafio do Dia vão somar no ranking de torcidas.'))
    expect(document.activeElement).toBe(field)
    expect(within(dialog).queryByRole('listbox')).toBeNull()
    // Typing goes on in the field and brings the list back.
    fireEvent.change(field, { target: { value: 'Flam' } })
    expect(within(dialog).getByRole('option', { name: /Flamengo/ })).toBeTruthy()
    pressTextLikeABrowser(screen.getByRole('heading', { name: 'Qual é o seu time do coração?' }))
    expect(within(dialog).queryByRole('listbox')).toBeNull()

    const skip = within(dialog).getByRole('button', { name: 'Passar' })
    pressTextLikeABrowser(skip)
    fireEvent.click(skip)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(mocks.auth.setFavoriteClub).toHaveBeenCalledWith(null)
  })

  it('leaves the focus WebKit puts on the panel for a pressed "Passar" there', async () => {
    render(<FavoriteClubModal />)
    const dialog = screen.getByRole('dialog')
    const field = within(dialog).getByRole('combobox')
    const skip = within(dialog).getByRole('button', { name: 'Passar' })
    fireEvent.change(field, { target: { value: 'Fla' } })
    fireEvent.keyDown(field, { key: 'Escape' })
    expect(within(dialog).queryByRole('listbox')).toBeNull()

    // WebKit focuses no button: the press moves the focus to the panel, and the field would reopen
    // its list under the pointer.
    expect(fireEvent.mouseDown(skip)).toBe(true)
    act(() => dialog.focus())
    expect(document.activeElement).toBe(dialog)
    expect(within(dialog).queryByRole('listbox')).toBeNull()

    // Once that press is over, a focus on the panel goes back to the field, still without the list.
    await nextTick()
    act(() => dialog.blur())
    act(() => dialog.focus())
    expect(document.activeElement).toBe(field)
    expect(within(dialog).queryByRole('listbox')).toBeNull()

    expect(fireEvent.mouseDown(skip)).toBe(true)
    act(() => dialog.focus())
    fireEvent.click(skip)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(mocks.auth.setFavoriteClub).toHaveBeenCalledWith(null)
  })

  it('leaves a press on a panel under the top layer alone', () => {
    function Lower() {
      const ref = useRef<HTMLDivElement>(null)
      const field = useRef<HTMLInputElement>(null)
      useDialogFocusTrap(ref, { initialFocus: 'none', textPressFocus: field })
      return <div ref={ref} role="dialog" aria-modal="true" aria-label="Embaixo"><p>Texto de baixo</p><input ref={field} aria-label="Campo" /></div>
    }
    render(<><Lower /><DialogOverlay ariaLabel="Por cima" onClose={() => {}}><button type="button">Ok</button></DialogOverlay></>)
    const ok = screen.getByRole('button', { name: 'Ok' })
    expect(document.activeElement).toBe(ok)
    expect(fireEvent.mouseDown(screen.getByText('Texto de baixo'))).toBe(true)
    screen.getByRole('dialog', { name: 'Embaixo' }).focus()
    expect(document.activeElement).not.toBe(screen.getByRole('textbox', { name: 'Campo' }))
  })

  it('leaves a press on a control or on the label of the field to the browser', () => {
    render(<FavoriteClubModal />)
    const dialog = screen.getByRole('dialog')
    expect(fireEvent.mouseDown(within(dialog).getByRole('button', { name: 'Passar' }))).toBe(true)
    expect(fireEvent.mouseDown(within(dialog).getByText('Time do coração'))).toBe(true)
  })

  it('leaves a press on an editable area to the browser, and still holds a press on the text beside it', () => {
    function Panel() {
      const ref = useRef<HTMLDivElement>(null)
      const field = useRef<HTMLInputElement>(null)
      useDialogFocusTrap(ref, { initialFocus: 'none', textPressFocus: field })
      return (
        <div ref={ref} role="dialog" aria-modal="true" aria-label="Painel">
          <p>Texto</p>
          <div contentEditable suppressContentEditableWarning>Nota</div>
          <input ref={field} aria-label="Campo" />
        </div>
      )
    }
    render(<><button type="button">Fora</button><Panel /></>)
    const field = screen.getByRole('textbox', { name: 'Campo' })
    outside().focus()
    expect(fireEvent.mouseDown(screen.getByText('Nota'))).toBe(true)
    expect(document.activeElement).toBe(outside())
    expect(fireEvent.mouseDown(screen.getByText('Texto'))).toBe(false)
    expect(document.activeElement).toBe(field)
  })

  it('gives a press on the text to the field the dialog names now, after a render changed it', () => {
    function Panel({ target }: { target: 'none' | 'first' | 'second' }) {
      const ref = useRef<HTMLDivElement>(null)
      const first = useRef<HTMLInputElement>(null)
      const second = useRef<HTMLInputElement>(null)
      const textPressFocus = target === 'first' ? first : target === 'second' ? second : undefined
      useDialogFocusTrap(ref, { initialFocus: 'none', textPressFocus })
      return (
        <div ref={ref} role="dialog" aria-modal="true" aria-label="Painel">
          <p>Texto</p>
          <input ref={first} aria-label="Primeiro" />
          <input ref={second} aria-label="Segundo" />
        </div>
      )
    }
    const view = render(<><button type="button">Fora</button><Panel target="none" /></>)
    const text = screen.getByText('Texto')
    outside().focus()
    expect(fireEvent.mouseDown(text)).toBe(true)
    expect(document.activeElement).toBe(outside())

    view.rerender(<><button type="button">Fora</button><Panel target="first" /></>)
    expect(fireEvent.mouseDown(text)).toBe(false)
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Primeiro' }))

    view.rerender(<><button type="button">Fora</button><Panel target="second" /></>)
    expect(fireEvent.mouseDown(text)).toBe(false)
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Segundo' }))

    view.rerender(<><button type="button">Fora</button><Panel target="none" /></>)
    outside().focus()
    expect(fireEvent.mouseDown(text)).toBe(true)
    expect(document.activeElement).toBe(outside())
  })

  it('opens the club list again on a press on the label of the field, as before the prompt held text presses', async () => {
    render(<FavoriteClubModal />)
    const dialog = screen.getByRole('dialog')
    const field = within(dialog).getByRole('combobox')
    const label = within(dialog).getByText('Time do coração')
    fireEvent.change(field, { target: { value: 'Fla' } })
    fireEvent.keyDown(field, { key: 'Escape' })
    expect(within(dialog).queryByRole('listbox')).toBeNull()

    // The label is no control: the press puts the focus on the panel, and its click hands it back
    // to the field.
    pressTextLikeABrowser(label)
    expect(document.activeElement).toBe(dialog)
    fireEvent.mouseUp(label)
    fireEvent.click(label)
    act(() => field.focus())
    expect(document.activeElement).toBe(field)
    expect(within(dialog).getByRole('option', { name: /Flamengo/ })).toBeTruthy()

    // Once that press is over, the panel handing the focus back still leaves the list closed.
    fireEvent.keyDown(field, { key: 'Escape' })
    await nextTick()
    act(() => dialog.focus())
    expect(document.activeElement).toBe(field)
    expect(within(dialog).queryByRole('listbox')).toBeNull()

    // A press on the text still closes the list and keeps it closed.
    pressTextLikeABrowser(label)
    fireEvent.mouseUp(label)
    fireEvent.click(label)
    act(() => field.focus())
    expect(within(dialog).getByRole('listbox')).toBeTruthy()
    await nextTick()
    pressTextLikeABrowser(screen.getByText('Seus pontos no Desafio do Dia vão somar no ranking de torcidas.'))
    expect(document.activeElement).toBe(field)
    expect(within(dialog).queryByRole('listbox')).toBeNull()
  })

  it.each([
    ['a drag', (node: HTMLElement) => fireEvent.dragEnd(node)],
    ['a context menu', (node: HTMLElement) => fireEvent.contextMenu(node)],
  ])('ends a press on the label that turns into %s, so the panel handing the focus back leaves the list closed', async (_kind, drop) => {
    render(<FavoriteClubModal />)
    const dialog = screen.getByRole('dialog')
    const field = within(dialog).getByRole('combobox')
    const label = within(dialog).getByText('Time do coração')
    fireEvent.change(field, { target: { value: 'Fla' } })
    fireEvent.keyDown(field, { key: 'Escape' })

    // No mouseup follows this press. Later the panel takes the focus without one, as WebKit does on
    // a tap on its text, and hands it to the field.
    pressTextLikeABrowser(label)
    expect(document.activeElement).toBe(dialog)
    drop(label)
    await nextTick()
    act(() => dialog.blur())
    act(() => dialog.focus())
    expect(document.activeElement).toBe(field)
    expect(within(dialog).queryByRole('listbox')).toBeNull()
  })

  it('keeps the club list closed on a press on the text while a press on the label is unfinished', () => {
    render(<FavoriteClubModal />)
    const dialog = screen.getByRole('dialog')
    const field = within(dialog).getByRole('combobox')
    fireEvent.change(field, { target: { value: 'Fla' } })
    fireEvent.keyDown(field, { key: 'Escape' })

    pressTextLikeABrowser(within(dialog).getByText('Time do coração'))
    pressTextLikeABrowser(screen.getByText('Seus pontos no Desafio do Dia vão somar no ranking de torcidas.'))
    expect(document.activeElement).toBe(field)
    expect(within(dialog).queryByRole('listbox')).toBeNull()
  })
})

describe('the club list of the club picker', () => {
  it('picks the club a press and a click land on', () => {
    const onChange = vi.fn()
    render(<><button type="button">Fora</button><ClubPicker value={null} onChange={onChange} label="Time" /></>)
    const field = screen.getByRole('combobox')
    act(() => field.focus())
    fireEvent.change(field, { target: { value: 'Flam' } })
    const option = screen.getByRole('option', { name: /Flamengo/ })
    // The press keeps the focus in the field and the list open until the click.
    expect(fireEvent.mouseDown(option)).toBe(false)
    expect(document.activeElement).toBe(field)
    expect(screen.getByRole('listbox')).toBeTruthy()
    fireEvent.click(option)
    expect(onChange).toHaveBeenCalledWith('flamengo')
    expect((field as HTMLInputElement).value).toBe('Flamengo')
    expect(screen.queryByRole('listbox')).toBeNull()
  })

  it('picks the club a press and a click land on in the favorite club prompt', () => {
    render(<FavoriteClubModal />)
    const dialog = screen.getByRole('dialog')
    const field = within(dialog).getByRole('combobox')
    fireEvent.change(field, { target: { value: 'Flam' } })
    const option = within(dialog).getByRole('option', { name: /Flamengo/ })
    expect(fireEvent.mouseDown(option)).toBe(false)
    fireEvent.click(option)
    expect((field as HTMLInputElement).value).toBe('Flamengo')
    expect((within(dialog).getByRole('button', { name: 'Escolher' }) as HTMLButtonElement).disabled).toBe(false)
  })

  it('opens the list again when the field takes the focus after a press outside it', async () => {
    render(<><button type="button">Fora</button><ClubPicker value={null} onChange={() => {}} label="Time" /></>)
    const field = screen.getByRole('combobox')
    act(() => field.focus())
    fireEvent.change(field, { target: { value: 'Fla' } })
    expect(screen.getByRole('listbox')).toBeTruthy()

    pressTextLikeABrowser(outside())
    expect(document.activeElement).toBe(outside())
    expect(screen.queryByRole('listbox')).toBeNull()

    // Once that press is over, a focus on the field (a Tab, a tap on it) brings the list back.
    await nextTick()
    act(() => field.focus())
    expect(document.activeElement).toBe(field)
    expect(screen.getByRole('listbox')).toBeTruthy()
  })

  it.each([
    ['', (node: ReactNode) => node],
    [' under StrictMode', (node: ReactNode) => <StrictMode>{node}</StrictMode>],
  ])('removes every press listener it adds to the document once it unmounts%s', (_mode, wrap) => {
    const add = vi.spyOn(document, 'addEventListener')
    const remove = vi.spyOn(document, 'removeEventListener')
    const types = ['mousedown', 'mouseup', 'dragend', 'contextmenu']
    const pressListeners = (spy: typeof add, type: string) =>
      spy.mock.calls.filter(([kind, , capture]) => kind === type && capture === true).map(([, listener]) => listener)
    const view = render(wrap(<ClubPicker value={null} onChange={() => {}} label="Time" />))
    for (const type of types) expect(pressListeners(add, type).length).toBeGreaterThan(0)
    view.unmount()
    for (const type of types) expect(pressListeners(remove, type)).toEqual(pressListeners(add, type))
  })
})

describe('what the trap leaves on the panel and the page', () => {
  function Panel({ open = true, enabled = true, tabIndex, afterTab }: { open?: boolean; enabled?: boolean; tabIndex?: number; afterTab?: () => void }) {
    const ref = useRef<HTMLDivElement>(null)
    useDialogFocusTrap(ref, { open, enabled, afterTab })
    return (
      <div ref={ref} role="dialog" aria-modal="true" aria-label="Painel" tabIndex={tabIndex}>
        <button type="button">Fechar</button>
        <input aria-label="Nome" />
        <button type="button">Começar</button>
      </div>
    )
  }
  const tabindex = () => screen.getByRole('dialog', { name: 'Painel' }).getAttribute('tabindex')

  it('takes back the tabindex it gave a panel while a layer holds the panel behind it', () => {
    const view = render(<Panel />)
    expect(tabindex()).toBe('-1')
    view.rerender(<Panel enabled={false} />)
    expect(tabindex()).toBeNull()
    view.rerender(<Panel />)
    expect(tabindex()).toBe('-1')
    view.rerender(<Panel open={false} />)
    expect(tabindex()).toBeNull()
  })

  it.each([0, -1])('keeps a tabindex of %i the panel has of its own, held behind and closed', (own) => {
    const view = render(<Panel tabIndex={own} />)
    expect(tabindex()).toBe(String(own))
    view.rerender(<Panel tabIndex={own} enabled={false} />)
    expect(tabindex()).toBe(String(own))
    view.rerender(<Panel tabIndex={own} />)
    expect(tabindex()).toBe(String(own))
    view.rerender(<Panel tabIndex={own} open={false} />)
    expect(tabindex()).toBe(String(own))
  })

  it.each([
    ['', (node: ReactNode) => node],
    [' under StrictMode', (node: ReactNode) => <StrictMode>{node}</StrictMode>],
  ])('removes every focusin listener it adds once the dialog closes%s', (_mode, wrap) => {
    const add = vi.spyOn(document, 'addEventListener')
    const remove = vi.spyOn(document, 'removeEventListener')
    const focusIn = (spy: typeof add) =>
      spy.mock.calls.filter(([type, , capture]) => type === 'focusin' && capture === true).map(([, listener]) => listener)
    const view = render(wrap(<Panel />))
    expect(focusIn(add).length).toBeGreaterThan(0)
    view.rerender(wrap(<Panel open={false} />))
    expect(focusIn(remove)).toEqual(focusIn(add))
    view.rerender(wrap(<Panel />))
    view.unmount()
    expect(focusIn(remove)).toEqual(focusIn(add))
  })

  it('drops the check of a Tab still in flight when the dialog unmounts', async () => {
    const afterTab = vi.fn()
    const view = render(<Panel afterTab={afterTab} />)
    const name = screen.getByRole('textbox', { name: 'Nome' })
    name.focus()
    // Not an end of the panel: the browser moves this one, and the trap checks where it landed.
    expect(fireEvent.keyDown(name, { key: 'Tab' })).toBe(true)
    view.unmount()
    await nextTick()
    expect(afterTab).not.toHaveBeenCalled()
  })
})

describe('the campaign sheet on the Home', () => {
  const width = window.innerWidth
  afterEach(async () => {
    // The Home asks for the squad pools as it renders. One still in flight when the file ends makes
    // vitest exit 1 with every test green (EnvironmentTeardownError): unmount, then wait for them.
    cleanup()
    await vi.dynamicImportSettled()
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: width })
  })

  // Opens the sheet from the World Cup chip of a signed-out Home drawn at this width.
  async function openSheet(px: number) {
    mocks.auth = {
      ready: true, session: null, userId: null, email: null, isRegistered: false, paid: false, renewsAt: null,
      provider: null, subscriptionActive: false, displayName: null, displayNameChangedAt: null, cloudEnabled: false,
    }
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: px })
    vi.spyOn(window, 'matchMedia').mockImplementation((query) => ({
      matches: /max-width:\s*(\d+)px/.test(query) ? px <= Number(/max-width:\s*(\d+)px/.exec(query)![1]) : false,
      media: query, onchange: null, addListener: () => {}, removeListener: () => {},
      addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
    }))
    const noop = () => {}
    const view = render(<><button type="button">Fora</button><Home onStart={noop} onContinue={noop} onTrophies={noop} onMultiplayer={noop} /></>)
    const chip = view.container.querySelector<HTMLButtonElement>('[data-competition="copa-do-mundo"]')!
    chip.focus()
    fireEvent.click(chip)
    const sheet = within(screen.getByRole('dialog', { name: 'Ficha da campanha' }))
    const close = sheet.getByRole('button', { name: 'Fechar' })
    await waitFor(() => expect(document.activeElement).toBe(close))
    const page = view.container.querySelector<HTMLElement>('.home-dashboard-screen')!
    return { chip, sheet, close, page }
  }

  it('keeps Tab and Shift+Tab inside the sheet, closes on Escape and gives the focus back to the chip', async () => {
    const { chip, sheet, close } = await openSheet(390)
    // The choices folded under "Mais opções" are hidden, so the start button is the last stop.
    expectTabCycle(close, sheet.getByRole('button', { name: /ROLAR O SORTEIO/ }))

    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: 'Ficha da campanha' })).toBeNull()
    expect(document.activeElement).toBe(chip)
  })

  // The dim behind the sheet is the page's ::before: a press on it lands on the page itself.
  it.each([1366, 390])('keeps the sheet open and the focus inside it on a press beside it (%ipx)', async (px) => {
    const { sheet, close, page } = await openSheet(px)
    // A press inside the sheet is not cancelled.
    expect(fireEvent.mouseDown(sheet.getByRole('heading', { level: 2 }))).toBe(true)

    pressLikeABrowser(page)
    expect(screen.getByRole('dialog', { name: 'Ficha da campanha' })).toBeTruthy()
    expect(document.activeElement).toBe(close)
  })

  it.each([1366, 390])('keeps the focus in the sheet on a press on its title (%ipx)', async (px) => {
    const { sheet } = await openSheet(px)
    const panel = screen.getByRole('dialog', { name: 'Ficha da campanha' })
    pressTextLikeABrowser(sheet.getByText('FICHA DA CAMPANHA'))
    expect(document.activeElement).toBe(panel)
  })

  it('brings a Tab that Safari sends past the buttons, out of the sheet, back to its first control', async () => {
    const { close } = await openSheet(390)
    const more = screen.getByRole('button', { name: /Mais opções/ })
    more.focus()
    expect(fireEvent.keyDown(more, { key: 'Tab' })).toBe(true)
    outside().focus()
    expect(document.activeElement).toBe(close)
  })

  it('leaves a press on the page alone while the sheet is closed', async () => {
    const { page } = await openSheet(1366)
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: 'Ficha da campanha' })).toBeNull()
    expect(fireEvent.mouseDown(page)).toBe(true)
  })
})
