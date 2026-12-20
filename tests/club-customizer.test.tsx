// @vitest-environment jsdom
import './dom-setup'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { AuthCtx, type AuthValue } from '../src/authContext'
import { ClubCustomizer } from '../src/components/ClubCustomizer'
import { newClubEntrances } from '../src/components/newClubEntrances'
import { DEFAULT_CLUB_IDENTITY, effectiveClubIdentity, normalizeClubIdentity } from '../src/clubIdentity'
import type { ClubProfile } from '../src/clubProfile'
import type { MultiplayerPlayer } from '../src/multiplayer'
import { setLang } from '../src/i18n'
import { isNameNotAllowedError, nameNotAllowedMessage } from '../src/nameNotAllowed'
import { createCssResolver } from './css-computed'
import { SECTION_SPY_SETTLE_MS } from '../src/useSectionSpy'
const save = vi.hoisted(() => vi.fn())
vi.mock('../src/clubProfile', () => ({saveClubProfile: save}))
// Where the Patrono tier sells (src/patronOffer.ts reads these): the website with PIX by default,
// `store` for the iOS or the Android app. The real web rails answer false inside a store build.
const platform = vi.hoisted(() => ({ store: null as 'apple' | 'google' | null, configured: true, wooviPix: true }))
vi.mock('../src/billing', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/billing')>()),
  billingConfigured: () => platform.configured,
  wooviPixAvailable: () => !platform.store && platform.wooviPix,
  patronCardAvailable: () => false,
}))
vi.mock('../src/nativeBilling', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/nativeBilling')>()),
  nativeBillingConfigured: () => platform.store !== null,
  nativePatronBillingConfigured: () => platform.store === 'apple',
}))
const profile = {displayName:'Craque',slug:'craque',bio:'',theme:'classic',isOwner:true,isMember:false,isPatron:false,identity:DEFAULT_CLUB_IDENTITY,earnedTitles:[] as string[],equippedFrameKey:null,currentSeason:null} as ClubProfile
afterEach(() => {cleanup();vi.clearAllMocks()})
describe('club cosmetics', () => {
 it('rejects unsafe colors and bounds unknown input', () => {
  expect(normalizeClubIdentity({primary:'url(https://bad)',shape:'injected',clubName:'x'.repeat(80),entrance:'bad'})).toMatchObject({primary:'#245b3d',shape:'shield',clubName:'x'.repeat(32),entrance:'none'})
 })
 it('hides expired benefits without removing earned rewards', () => {
  const stored={...DEFAULT_CLUB_IDENTITY,primary:'#ff0000',entrance:'fireworks',stadium:'Arena',pitch:'circles',title:'passport_master',featuredMedalKey:'season_champion'}
  expect(effectiveClubIdentity(stored,false,false)).toMatchObject({primary:'#245b3d',entrance:'none',title:'passport_master',featuredMedalKey:'season_champion'})
  expect(effectiveClubIdentity({...stored,title:'legend'},true,false)).toMatchObject({primary:'#245b3d',stadium:'',pitch:'plain',entrance:'none',title:'coach'})
 })
 it('uses plain turf by default and hides saved patterns from non-Patrons', () => {
  expect(DEFAULT_CLUB_IDENTITY.pitch).toBe('plain')
  expect(normalizeClubIdentity({}).pitch).toBe('plain')
  for (const pitch of ['striped','checkered','circles'] as const) {
   const stored = {...DEFAULT_CLUB_IDENTITY,pitch}
   expect(effectiveClubIdentity(stored,false,false).pitch).toBe('plain')
   expect(effectiveClubIdentity(stored,true,false).pitch).toBe('plain')
   expect(effectiveClubIdentity(stored,true,true).pitch).toBe(pitch)
  }
 })
 it('shows plain in the member editor even if a formerly saved pitch was striped', () => {
  setLang('pt')
  render(<ClubCustomizer profile={{...profile,isMember:true,identity:{...DEFAULT_CLUB_IDENTITY,pitch:'striped'}}} medals={[]} onBack={()=>{}} onSaved={()=>{}}/>)
  expect(screen.getByRole('button',{name:'● Liso'}).getAttribute('aria-pressed')).toBe('true')
  fireEvent.click(screen.getByRole('button',{name:'● Listrado'}))
  expect(screen.getByRole('button',{name:'● Listrado'}).getAttribute('aria-pressed')).toBe('false')
  expect((document.querySelector('.club-broadcast-preview') as HTMLElement).style.backgroundImage).toBe('none')
 })
 it('plays a fresh Patron entrance once and ignores old arrivals', () => {
  const now=Date.now(),seen=new Set<string>()
  const p={id:'one',joined_at:new Date(now-1000).toISOString(),is_patron:true,club_identity:{...DEFAULT_CLUB_IDENTITY,entrance:'fireworks'}} as MultiplayerPlayer
  expect(newClubEntrances([p],seen,now)).toEqual([p])
  expect(newClubEntrances([p],seen,now+1000)).toEqual([])
  expect(newClubEntrances([{...p,id:'old',joined_at:new Date(now-20000).toISOString()},{...p,id:'free',is_patron:false}],seen,now)).toEqual([])
 })
 it('previews edits, undoes them, and retains drafts after save failure', async () => {
  setLang('pt'); save.mockResolvedValue({ok:false,error:'network'})
  render(<ClubCustomizer profile={profile} medals={[]} onBack={()=>{}} onSaved={()=>{}}/>)
  const input=screen.getByLabelText('Nome do clube')
  fireEvent.change(input,{target:{value:'Meu Clube'}})
  expect(screen.getAllByText('Meu Clube').length).toBeGreaterThan(1)
  fireEvent.click(screen.getByRole('button',{name:'Desfazer'}))
  expect((input as HTMLInputElement).value).toBe('')
  fireEvent.change(input,{target:{value:'Novo Clube'}})
  fireEvent.click(screen.getByRole('button',{name:'Salvar'}))
  await waitFor(()=>expect(save).toHaveBeenCalledOnce())
  await screen.findByText('Não foi possível salvar. Suas alterações continuam na prévia.')
  expect((input as HTMLInputElement).value).toBe('Novo Clube')
 })
 it('tells the player to choose another name when the server refuses a club text, and keeps the draft', async () => {
  setLang('pt')
  render(<ClubCustomizer profile={profile} medals={[]} onBack={()=>{}} onSaved={()=>{}}/>)
  const input=screen.getByLabelText('Nome do clube')
  fireEvent.change(input,{target:{value:'Nome Recusado'}})
  // The trigger on profiles (migration of the name filter) names the field after the code.
  for (const [error,text] of [
   ['name-not-allowed:clubName','Escolha outro nome para o clube.'],
   ['name-not-allowed:stadium','Escolha outro nome para o estádio.'],
   ['name-not-allowed:initials','Escolha outras iniciais.'],
   ['name-not-allowed','Escolha outro nome.'],
  ]) {
   save.mockResolvedValueOnce({ok:false,error})
   fireEvent.click(screen.getByRole('button',{name:'Salvar'}))
   await screen.findByText(text)
  }
  expect((input as HTMLInputElement).value).toBe('Nome Recusado')
 })
 it('says "choose another name" in the three languages, for the nickname and for each club text', () => {
  const texts=(error?:string)=>(['pt','en','es'] as const).map(lang=>{setLang(lang);return nameNotAllowedMessage(error)})
  expect(texts()).toEqual(['Escolha outro nome.','Choose another name.','Elige otro nombre.'])
  expect(texts('name-not-allowed')).toEqual(['Escolha outro nome.','Choose another name.','Elige otro nombre.'])
  expect(texts('name-not-allowed:clubName')).toEqual(['Escolha outro nome para o clube.','Choose another name for the club.','Elige otro nombre para el club.'])
  expect(texts('name-not-allowed:stadium')).toEqual(['Escolha outro nome para o estádio.','Choose another name for the stadium.','Elige otro nombre para el estadio.'])
  expect(texts('name-not-allowed:initials')).toEqual(['Escolha outras iniciais.','Choose other initials.','Elige otras iniciales.'])
  setLang('pt')
  expect(isNameNotAllowedError('name-not-allowed:clubName')).toBe(true)
  expect(isNameNotAllowedError('name-not-allowed')).toBe(true)
  for (const other of ['network','display-name-taken','club-invalid-identity','',null,undefined]) expect(isNameNotAllowedError(other)).toBe(false)
 })
 it('tells the player to choose another name when the server refuses the nickname of the customizer', async () => {
  setLang('pt')
  const updateDisplayName=vi.fn(async()=>({ok:false,error:'name-not-allowed'}))
  render(<AuthCtx.Provider value={{ready:true,paidResolved:true,isRegistered:true,userId:'user-1',paid:false,patron:false,favoriteClub:null,updateDisplayName} as unknown as AuthValue}><ClubCustomizer profile={profile} medals={[]} onBack={()=>{}} onSaved={()=>{}}/></AuthCtx.Provider>)
  fireEvent.change(screen.getByLabelText('Nick'),{target:{value:'Outro Nick'}})
  fireEvent.click(screen.getByRole('button',{name:'Salvar'}))
  await screen.findByText('Escolha outro nome.')
  expect(updateDisplayName).toHaveBeenCalledWith('Outro Nick')
  expect(save).not.toHaveBeenCalled()
 })
 it('answers "Escolha outro nome." for a nick with a swear before any request, as it was typed', async () => {
  setLang('pt')
  const updateDisplayName=vi.fn(async()=>({ok:true}))
  render(<AuthCtx.Provider value={{ready:true,paidResolved:true,isRegistered:true,userId:'user-1',paid:false,patron:false,favoriteClub:null,updateDisplayName} as unknown as AuthValue}><ClubCustomizer profile={profile} medals={[]} onBack={()=>{}} onSaved={()=>{}}/></AuthCtx.Provider>)
  const nick=screen.getByLabelText('Nick') as HTMLInputElement
  // The four spellings of the review: "p0rr" is what a form that cleans the nick makes of "p0rr@".
  for (const typed of ['p0rr@','p0rr','p.0.r.r.a','porr4']) {
   fireEvent.change(nick,{target:{value:typed}})
   fireEvent.click(screen.getByRole('button',{name:'Salvar'}))
   expect(screen.getByText('Escolha outro nome.'),typed).toBeTruthy()
   expect(nick.value,typed).toBe(typed)
  }
  await act(async()=>{await Promise.resolve()})
  expect(updateDisplayName).not.toHaveBeenCalled()
  expect(save).not.toHaveBeenCalled()
  // A clean nick with the same symbols goes to the server as it was typed.
  save.mockResolvedValueOnce({ok:false,error:'network'})
  fireEvent.change(nick,{target:{value:'Cr@que 10'}})
  fireEvent.click(screen.getByRole('button',{name:'Salvar'}))
  await waitFor(()=>expect(updateDisplayName).toHaveBeenCalledWith('Cr@que 10'))
 })
 it('answers for each club text before any request, and lets the city of Maricá pass without its accent', async () => {
  setLang('pt')
  render(<ClubCustomizer profile={{...profile,isMember:true,isPatron:true}} medals={[]} onBack={()=>{}} onSaved={()=>{}}/>)
  const fields:[string,string][]=[['Nome do clube','Escolha outro nome para o clube.'],['Nome do estádio','Escolha outro nome para o estádio.']]
  for (const [label,text] of fields) {
   const input=screen.getByLabelText(label) as HTMLInputElement
   for (const typed of ['p0rr@','p0rr','p.0.r.r.a','porr4']) {
    fireEvent.change(input,{target:{value:typed}})
    fireEvent.click(screen.getByRole('button',{name:'Salvar'}))
    expect(screen.getByText(text),`${label}: ${typed}`).toBeTruthy()
    expect(input.value).toBe(typed)
   }
   fireEvent.change(input,{target:{value:''}})
  }
  const initials=screen.getByLabelText('Sigla') as HTMLInputElement
  fireEvent.change(initials,{target:{value:'fdp'}})
  fireEvent.click(screen.getByRole('button',{name:'Salvar'}))
  expect(screen.getByText('Escolha outras iniciais.')).toBeTruthy()
  fireEvent.change(initials,{target:{value:''}})
  await act(async()=>{await Promise.resolve()})
  expect(save).not.toHaveBeenCalled()
  // Maricá FC, as a player without the accent on the keyboard writes it, reaches the server.
  save.mockResolvedValueOnce({ok:false,error:'network'})
  fireEvent.change(screen.getByLabelText('Nome do clube'),{target:{value:'Marica FC'}})
  fireEvent.click(screen.getByRole('button',{name:'Salvar'}))
  await waitFor(()=>expect(save).toHaveBeenCalledOnce())
  expect(save.mock.calls[0][0].identity.clubName).toBe('Marica FC')
 })
 it('does not judge a club text the profile already has', async () => {
  setLang('pt')
  const stored={...profile,identity:{...DEFAULT_CLUB_IDENTITY,clubName:'Porra FC'}}
  render(<ClubCustomizer profile={stored} medals={[]} onBack={()=>{}} onSaved={()=>{}}/>)
  save.mockResolvedValueOnce({ok:false,error:'network'})
  fireEvent.change(screen.getByLabelText(/^Bio/),{target:{value:'Nova bio'}})
  fireEvent.click(screen.getByRole('button',{name:'Salvar'}))
  await waitFor(()=>expect(save).toHaveBeenCalledOnce())
  expect(screen.queryByText('Escolha outro nome para o clube.')).toBeNull()
 })
 it('saves the selected identity and clears the draft after success', async () => {
  setLang('pt')
  const updated={...profile,identity:{...DEFAULT_CLUB_IDENTITY,clubName:'Clube Salvo'}}
  save.mockResolvedValue({ok:true,profile:updated})
  const onSaved=vi.fn()
  render(<ClubCustomizer profile={profile} medals={[]} onBack={()=>{}} onSaved={onSaved}/>)
  fireEvent.change(screen.getByLabelText('Nome do clube'),{target:{value:'Clube Salvo'}})
  fireEvent.click(screen.getByRole('button',{name:'Salvar'}))
  await waitFor(()=>expect(onSaved).toHaveBeenCalledWith(updated))
  expect(save.mock.calls[0][0].identity.clubName).toBe('Clube Salvo')
  expect((screen.getByRole('button',{name:'Salvar'}) as HTMLButtonElement).disabled).toBe(true)
 })
 it('locks crests, colors and stadium for members and unlocks them for Patrons', () => {
  setLang('pt')
  const view=render(<ClubCustomizer profile={{...profile,isMember:true}} medals={[]} onBack={()=>{}} onSaved={()=>{}}/>)
  expect((screen.getByLabelText('Nome do estádio') as HTMLInputElement).disabled).toBe(true)
  expect((screen.getByLabelText('Sigla') as HTMLInputElement).disabled).toBe(true)
  expect((screen.getByLabelText('Cor principal',{exact:true}) as HTMLInputElement).disabled).toBe(true)
  fireEvent.click(screen.getByRole('button',{name:'● Círculos'}))
  expect(screen.getByRole('button',{name:'● Círculos'}).getAttribute('aria-pressed')).toBe('false')
  view.unmount()
  render(<ClubCustomizer profile={{...profile,isMember:true,isPatron:true}} medals={[]} onBack={()=>{}} onSaved={()=>{}}/>)
  expect((screen.getByLabelText('Nome do estádio') as HTMLInputElement).disabled).toBe(false)
  expect((screen.getByLabelText('Sigla') as HTMLInputElement).disabled).toBe(false)
  expect((screen.getByLabelText('Cor principal',{exact:true}) as HTMLInputElement).disabled).toBe(false)
  fireEvent.click(screen.getByRole('button',{name:'● Círculos'}))
  expect(screen.getByRole('button',{name:'● Círculos'}).getAttribute('aria-pressed')).toBe('true')
  expect((document.querySelector('.club-broadcast-preview') as HTMLElement).style.backgroundImage).toContain('radial-gradient')
  expect((document.querySelector('.club-broadcast-preview > .club-stadium') as HTMLElement).style.backgroundImage).toBe('none')
 })
 it('does not select Patron entrances for free accounts', () => {
  setLang('pt')
  render(<ClubCustomizer profile={profile} medals={[]} onBack={()=>{}} onSaved={()=>{}}/>)
  fireEvent.click(screen.getByRole('button',{name:'Fogos'}))
  expect(screen.getByRole('button',{name:'Fogos'}).getAttribute('aria-pressed')).toBe('false')
  expect(screen.getByText('Esta opção é exclusiva para Patronos.')).toBeTruthy()
  expect(document.querySelector('.club-entry')).toBeNull()
 })
 it('plays the entrance a Patrono picks, since phones hide the test button', async () => {
  setLang('pt')
  render(<ClubCustomizer profile={{...profile,isMember:true,isPatron:true}} medals={[]} onBack={()=>{}} onSaved={()=>{}}/>)
  fireEvent.click(screen.getByRole('button',{name:'Mosaico'}))
  expect(screen.getByRole('button',{name:'Mosaico'}).getAttribute('aria-pressed')).toBe('true')
  await waitFor(() => expect(document.querySelector('.club-entry.is-tifo')).toBeTruthy())
  fireEvent.click(screen.getByRole('button',{name:'Refletores'}))
  await waitFor(() => expect(document.querySelector('.club-entry.is-floodlights')).toBeTruthy())
  expect(document.querySelectorAll('.club-entry')).toHaveLength(1)
 })
})

// On a phone the section tabs are a strip that scrolls sideways. Chromium at 390 px left the last tab
// ("Medalha") 65 px past the right edge after Tab focused it (scrollLeft 241 of 306), and "Estádio"
// 40 px past it: the strip brings a tab focused by the keyboard wholly inside, with room for its focus
// outline, and leaves the page where it is.
describe('section tabs of the profile customizer on a phone', () => {
  afterEach(() => vi.restoreAllMocks())
  function strip(scrollWidth = 668) {
    setLang('pt')
    render(<ClubCustomizer profile={profile} medals={[]} onBack={() => {}} onSaved={() => {}} />)
    const nav = screen.getByRole('navigation', { name: 'Seções do perfil' })
    // 390 px wide with the editor's 14 px padding: 362 px of strip and 306 px to scroll.
    Object.defineProperties(nav, { clientLeft: { value: 0 }, clientWidth: { value: 362 }, scrollWidth: { value: scrollWidth } })
    vi.spyOn(nav, 'getBoundingClientRect').mockReturnValue(new DOMRect(14, 56, 362, 60))
    return nav
  }
  const tab = (name: string, left: number, width: number) => {
    const button = within(screen.getByRole('navigation', { name: 'Seções do perfil' })).getByRole('button', { name })
    vi.spyOn(button, 'getBoundingClientRect').mockReturnValue(new DOMRect(left, 66, width, 40))
    return button
  }

  // Focus the way Tab does, so the tab matches :focus-visible whatever earlier tests clicked.
  const press = (button: HTMLElement) => {
    fireEvent.keyDown(document.body, { key: 'Tab' })
    button.focus()
  }

  it.each([
    { name: 'Medalha', scrolled: 200, left: 336, width: 70, expected: 200 + 30 + 4 },
    { name: 'Estádio', scrolled: 0, left: 344, width: 72, expected: 40 + 4 },
    { name: 'Identidade', scrolled: 120, left: -46, width: 92, expected: 120 - 60 - 4 },
    { name: 'Escudo', scrolled: 60, left: 120, width: 62, expected: 60 },
  ])('scrolls only the strip to bring $name inside it (scroll $scrolled → $expected)', ({ name, scrolled, left, width, expected }) => {
    const nav = strip()
    const button = tab(name, left, width)
    const scrollIntoView = vi.fn()
    Object.defineProperty(Element.prototype, 'scrollIntoView', { configurable: true, writable: true, value: scrollIntoView })
    try {
      const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
      nav.scrollLeft = scrolled
      press(button)
      expect(document.activeElement).toBe(button)
      expect(nav.scrollLeft).toBe(expected)
      expect(nav.scrollTop).toBe(0)
      expect(scrollIntoView).not.toHaveBeenCalled()
      expect(scrollTo).not.toHaveBeenCalled()
      expect(within(nav).getByRole('button', { name: 'Identidade' }).getAttribute('aria-pressed')).toBe('true')
    } finally {
      // A failed expectation must not leave the stub to the tests after it.
      delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView
    }
  })

  it('leaves a tab focused by a pointer where it is', () => {
    const nav = strip()
    const button = tab('Medalha', 336, 70)
    nav.scrollLeft = 200
    vi.spyOn(button, 'matches').withImplementation(() => false, () => button.focus())
    expect(nav.scrollLeft).toBe(200)
  })

  it('does nothing when every tab fits', () => {
    const nav = strip(362)
    press(tab('Medalha', 336, 70))
    expect(nav.scrollLeft).toBe(0)
  })

  // On a phone `.app` clips its sides with `overflow-x: hidden`, which makes it a scroll container,
  // and a sticky element sticks to its nearest one: the strip scrolled away with the page and a
  // Shift+Tab from the first field scrolled the page back up to it. Under the editor `.app` clips
  // without scrolling, so the strip sticks to the screen. Another screen keeps `hidden`.
  it.each([320, 360, 390, 640, 641, 760])('lets the strip stick to the screen at %d px', (width) => {
    const css = ['../src/index.css', '../src/components/ClubCustomizer.css'].map((file) => readFileSync(resolve(__dirname, file), 'utf8'))
    setLang('pt')
    const view = render(<div className="app"><ClubCustomizer profile={profile} medals={[]} onBack={() => {}} onSaved={() => {}} /></div>)
    const other = document.createElement('div')
    other.className = 'app'
    document.body.append(other)
    try {
      const resolver = createCssResolver(css, { width, hover: false })
      const declared = (element: Element, property: string) => resolver.winners(element).get(property)?.value
      const app = view.container.querySelector('.app') as HTMLElement
      const nav = screen.getByRole('navigation', { name: 'Seções do perfil' })
      expect(declared(nav, 'position')).toBe('sticky')
      expect(declared(nav, 'top')).toBe('0')
      expect(declared(app, 'overflow-x')).toBe(width <= 640 ? 'clip' : undefined)
      expect(declared(other, 'overflow-x')).toBe(width <= 640 ? 'hidden' : undefined)
    } finally {
      // A failed expectation must not leave the extra `.app` to the tests after it.
      other.remove()
    }
  })

  // The strip clips what passes its sides, and with no padding the ring of the first tab at the start
  // of the scroll (Firefox) and of the last tab at its end (every engine) lost 3.6 to 4.4 px of the
  // 4 px room the strip keeps for it. Nothing scrolls further there, so the strip pads its sides by
  // the 6 px gap between its tabs and pulls them out by as much, which keeps the first tab in line
  // with the fields below.
  it.each([320, 360, 390, 700, 760])('pads the ends of the strip for the ring of the first and last tab at %d px', (width) => {
    const css = ['../src/index.css', '../src/components/ClubCustomizer.css'].map((file) => readFileSync(resolve(__dirname, file), 'utf8'))
    setLang('pt')
    render(<ClubCustomizer profile={profile} medals={[]} onBack={() => {}} onSaved={() => {}} />)
    const nav = screen.getByRole('navigation', { name: 'Seções do perfil' })
    const declared = (property: string) => createCssResolver(css, { width, hover: false }).winners(nav).get(property)?.value
    expect(declared('display')).toBe('flex')
    const [block, inline] = (declared('padding') ?? '').split(/\s+/)
    expect(block).toBe('10px')
    // The ring's 4 px room plus the 0.4 px Firefox's ring reaches past it.
    expect(Number.parseFloat(inline)).toBeGreaterThanOrEqual(4.4)
    expect(declared('margin-inline')).toBe(`-${inline}`)
    expect(declared('scroll-padding-inline')).toBe(inline)
  })

  it.each([761, 1024, 1440])('leaves the strip hidden above 760 px (%d px)', (width) => {
    const css = ['../src/index.css', '../src/components/ClubCustomizer.css'].map((file) => readFileSync(resolve(__dirname, file), 'utf8'))
    setLang('pt')
    render(<ClubCustomizer profile={profile} medals={[]} onBack={() => {}} onSaved={() => {}} />)
    const nav = screen.getByRole('navigation', { name: 'Seções do perfil' })
    const declared = (property: string) => createCssResolver(css, { width, hover: false }).winners(nav).get(property)?.value
    expect(declared('display')).toBe('none')
  })

  // With the strip stuck to the top of the screen, Shift+Tab left 9 of 46 controls under it at 390 px
  // (a crest or a theme tile at y 0–99 under a strip ending at y 59) and 13 at 700. The page keeps
  // 70 px free at its top (under the shell's header and its offline bar when they show), a strip tab
  // lands its section on that line without the section's own 65 px on top, and the controls ask
  // focusClearance to scroll on where Firefox leaves a control partly under the strip.
  it.each([320, 360, 390, 640, 641, 700, 760, 761, 1440])('keeps a focused control clear of the stuck strip at %d px', (width) => {
    const css = ['../src/index.css', '../src/components/appShell/AppShell.css', '../src/components/appShell/AppOfflineBar.css', '../src/components/ClubCustomizer.css'].map((file) => readFileSync(resolve(__dirname, file), 'utf8'))
    setLang('pt')
    const view = render(<div className="app"><ClubCustomizer profile={profile} medals={[]} onBack={() => {}} onSaved={() => {}} /></div>)
    const root = document.documentElement
    // A fresh resolver for each state of the page: it keeps what it matched.
    const declared = (element: Element, property: string) => createCssResolver(css, { width, hover: false }).winners(element).get(property)?.value
    const phone = width <= 760
    const offline = document.createElement('div')
    offline.className = 'app-offline-bar'
    try {
      expect(view.container.querySelector('.club-controls')?.hasAttribute('data-focus-clearance')).toBe(true)
      // The editor's header too: Tab left "VER COMO VISITANTE" flush with the app header or the
      // "sem conexão" bar, its ring under them (Chromium at 1440, WebKit at 1024-1440 offline).
      const visitor = screen.getByRole('button', { name: 'Ver como visitante' })
      expect(visitor.closest('[data-focus-clearance]')).toBe(view.container.querySelector('.club-customizer-header'))
      expect(declared(root, 'scroll-padding-top')).toBe(phone ? '70px' : undefined)
      expect(declared(view.container.querySelector('#club-crest') as HTMLElement, 'scroll-margin-top')).toBe(phone ? '0' : '24px')
      root.classList.add('app-shell')
      expect(declared(root, 'scroll-padding-top')).toBe(phone
        ? 'calc(env(safe-area-inset-top,0px) + var(--shell-header-h) + 70px)'
        : 'calc(env(safe-area-inset-top, 0px) + var(--shell-header-h) + 10px)')
      document.body.prepend(offline)
      expect(declared(root, 'scroll-padding-top')).toBe(phone
        ? 'calc(env(safe-area-inset-top,0px) + var(--shell-header-h) + var(--shell-offline-h) + 70px)'
        : 'calc(env(safe-area-inset-top, 0px) + var(--shell-header-h) + var(--shell-offline-h) + 10px)')
    } finally {
      offline.remove()
      root.classList.remove('app-shell')
    }
  })

  // The save bar stays fixed over the bottom of the screen (66-78px on a phone). With 70px kept at
  // the top, Tab brought a control in from below flush with the bottom of the window, under the bar:
  // up to 42 controls wholly hidden in WebKit at 700 px with the shell. The page keeps the bar's
  // height and 12px more free at its bottom, and the bar is a cover for focusClearance, which brings
  // up a control that a taller bar (a larger text, the Patrono offer) still covers.
  it.each([320, 360, 390, 640, 700, 760, 761, 1440])('keeps a focused control clear of the save bar at %d px', (width) => {
    const css = ['../src/index.css', '../src/components/appShell/AppShell.css', '../src/components/ClubCustomizer.css'].map((file) => readFileSync(resolve(__dirname, file), 'utf8'))
    setLang('pt')
    const view = render(<div className="app"><ClubCustomizer profile={profile} medals={[]} onBack={() => {}} onSaved={() => {}} /></div>)
    const root = document.documentElement
    const declared = (element: Element, property: string) => createCssResolver(css, { width, hover: false }).winners(element).get(property)?.value
    const bar = view.container.querySelector('.club-savebar') as HTMLElement
    expect(declared(bar, 'position')).toBe('fixed')
    expect(bar.hasAttribute('data-focus-cover')).toBe(true)
    expect(bar.closest('[data-focus-clearance]')).toBeNull()
    expect(declared(root, 'scroll-padding-bottom')).toBe(width <= 760
      ? 'calc(90px + env(safe-area-inset-bottom,0px))'
      : 'calc(96px + env(safe-area-inset-bottom,0px))')
    root.classList.add('app-shell')
    try {
      expect(declared(root, 'scroll-padding-bottom')).toBe(width <= 760
        ? 'calc(90px + env(safe-area-inset-bottom,0px))'
        : 'calc(96px + env(safe-area-inset-bottom,0px))')
    } finally {
      root.classList.remove('app-shell')
    }
    // Without the editor, the page keeps only the room of a focus ring at its bottom.
    view.unmount()
    expect(declared(root, 'scroll-padding-bottom')).toBe('10px')
  })

  // Under the phone shell the profile screen shows the tab bar, and the save bar sits on top of it
  // (56px of tab bar + 78px of bar at 390). With 90px kept at the bottom, Tab still left up to 6
  // controls wholly under the bar in WebKit: the page keeps the tab bar free too.
  it.each([360, 390, 700, 760, 761])('keeps a focused control clear of the save bar on the shell tab bar at %d px', (width) => {
    const css = ['../src/index.css', '../src/components/appShell/AppShell.css', '../src/components/ClubCustomizer.css'].map((file) => readFileSync(resolve(__dirname, file), 'utf8'))
    setLang('pt')
    const view = render(<div className="app app-shell-on has-app-tabbar"><ClubCustomizer profile={profile} medals={[]} onBack={() => {}} onSaved={() => {}} /></div>)
    const root = document.documentElement
    const declared = (element: Element, property: string) => createCssResolver(css, { width, hover: false }).winners(element).get(property)?.value
    root.classList.add('app-shell')
    try {
      expect(declared(view.container.querySelector('.club-savebar') as HTMLElement, 'bottom')).toBe('var(--shell-bottom)')
      expect(declared(root, 'scroll-padding-bottom')).toBe(width <= 760
        ? 'calc(90px + var(--shell-tabbar-h) + env(safe-area-inset-bottom,0px))'
        : 'calc(96px + var(--shell-tabbar-h) + env(safe-area-inset-bottom,0px))')
    } finally {
      root.classList.remove('app-shell')
    }
  })
})

// The pressed tab follows the scroll (up to 760 px the strip sticks to the top of the screen, and a
// tab changed only on a tap: "Identidade" stayed pressed over the kit). A 390x664 phone scrolled by
// the window: the strip sticks at y 0–59, and the nine sections are 380 px tall every 400 px from
// y 200 of the page, with 160 px of page under the last one.
describe('pressed section tab of the profile customizer following the scroll', () => {
  const VIEW = 664
  const IDS = ['identity', 'frame', 'crest', 'kit', 'stadium', 'theme', 'title', 'entrance', 'medal']
  const sectionTop = (index: number) => 200 + index * 400
  const PAGE = sectionTop(IDS.length - 1) + 380 + 160
  let scrollTop = 0
  let frames: FrameRequestCallback[] = []

  beforeEach(() => {
    scrollTop = 0
    const root = document.documentElement
    Object.defineProperty(document, 'scrollingElement', { configurable: true, get: () => root })
    Object.defineProperty(root, 'scrollTop', { configurable: true, get: () => scrollTop, set: (value: number) => { scrollTop = value } })
    Object.defineProperty(root, 'clientHeight', { configurable: true, get: () => VIEW })
    Object.defineProperty(root, 'scrollHeight', { configurable: true, get: () => PAGE })
    frames = []
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => frames.push(callback))
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    delete (document as { scrollingElement?: unknown }).scrollingElement
    for (const key of ['scrollTop', 'clientHeight', 'scrollHeight']) delete (document.documentElement as unknown as Record<string, unknown>)[key]
    delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView
    delete (window as { onscrollend?: unknown }).onscrollend
  })

  function editor({ overflowing = false } = {}) {
    setLang('pt')
    render(<ClubCustomizer profile={profile} medals={[]} onBack={() => {}} onSaved={() => {}} />)
    const nav = screen.getByRole('navigation', { name: 'Seções do perfil' })
    vi.spyOn(nav, 'getBoundingClientRect').mockReturnValue(new DOMRect(14, 0, 362, 59))
    // 362 px of strip from x 14; with `overflowing` the tabs, 74 px apart, run on past its right edge.
    Object.defineProperties(nav, { clientLeft: { value: 0 }, clientWidth: { value: 362 }, scrollWidth: { value: overflowing ? 682 : 362 } })
    // The strip's buttons, in the order of the sections.
    const tabs = Array.from(nav.querySelectorAll('button'))
    expect(tabs).toHaveLength(IDS.length)
    IDS.forEach((id, index) => {
      const section = document.getElementById(`club-${id}`) as HTMLElement
      vi.spyOn(section, 'getBoundingClientRect').mockImplementation(() => new DOMRect(14, sectionTop(index) - scrollTop, 362, 380))
      vi.spyOn(tabs[index], 'getBoundingClientRect').mockImplementation(() => new DOMRect(20 + index * 74 - nav.scrollLeft, 10, 68, 39))
    })
    const scrollIntoView = vi.fn()
    Object.defineProperty(Element.prototype, 'scrollIntoView', { configurable: true, writable: true, value: scrollIntoView })
    const windowScrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
    const pressed = () => IDS[tabs.findIndex((button) => button.getAttribute('aria-pressed') === 'true')]
    const tab = (id: string) => tabs[IDS.indexOf(id)]
    return { nav, pressed, tab, scrollIntoView, windowScrollTo }
  }
  /** Scrolls the window to a given scrollTop, tells the page and draws the next frame. */
  const scrollPage = (top: number) => act(() => {
    scrollTop = top
    window.dispatchEvent(new Event('scroll'))
    const due = frames
    frames = []
    for (const callback of due) callback(0)
  })
  /** The scrollTop that puts the section's top at a given y of the screen. */
  const sectionAt = (id: string, y: number) => sectionTop(IDS.indexOf(id)) - y

  it('presses the tab of the section right under the strip as the page scrolls', () => {
    const { pressed } = editor()
    expect(pressed()).toBe('identity')
    // Where a tab brings its section: the page's scroll-padding line, 11 px under the strip.
    scrollPage(sectionAt('kit', 70))
    expect(pressed()).toBe('kit')
    // The next section 30 px under the strip is not under it yet; at 20 px it is.
    scrollPage(sectionAt('theme', 59 + 30))
    expect(pressed()).toBe('stadium')
    scrollPage(sectionAt('theme', 59 + 20))
    expect(pressed()).toBe('theme')
    // Back up: an earlier section again.
    scrollPage(sectionAt('crest', -100))
    expect(pressed()).toBe('crest')
    scrollPage(0)
    expect(pressed()).toBe('identity')
  })

  it('presses the last tab at the bottom of the page, where the last section cannot reach the strip', () => {
    const { pressed } = editor()
    scrollPage(PAGE - VIEW)
    expect(sectionTop(IDS.length - 1) - scrollTop).toBeGreaterThan(59 + 24)
    expect(pressed()).toBe('medal')
  })

  it('keeps the tapped tab pressed through the scroll to its section and after it, until the reader scrolls', () => {
    const { pressed, tab, scrollIntoView } = editor()
    fireEvent.click(tab('theme'))
    expect(pressed()).toBe('theme')
    expect(scrollIntoView).toHaveBeenCalledOnce()
    expect(scrollIntoView.mock.contexts[0]).toBe(document.getElementById('club-theme'))
    // The smooth scroll passes the sections on the way: no flicker.
    for (const id of ['frame', 'crest', 'kit', 'stadium']) {
      scrollPage(sectionAt(id, 70))
      expect(pressed()).toBe('theme')
      act(() => { vi.advanceTimersByTime(50) })
    }
    scrollPage(sectionAt('theme', 70))
    act(() => { vi.advanceTimersByTime(SECTION_SPY_SETTLE_MS + 40) })
    expect(pressed()).toBe('theme')
    // A tab whose section stops short of the strip at the bottom of the page keeps its press.
    fireEvent.click(tab('entrance'))
    scrollPage(PAGE - VIEW)
    act(() => { vi.advanceTimersByTime(SECTION_SPY_SETTLE_MS + 40) })
    expect(pressed()).toBe('entrance')
    // The reader scrolls on their own: the tab follows again.
    scrollPage(sectionAt('crest', 70))
    expect(pressed()).toBe('crest')
  })

  it('waits for the end of the scroll where the browser tells it, through a stall of the smooth scroll', () => {
    Object.defineProperty(window, 'onscrollend', { configurable: true, writable: true, value: null })
    const { pressed, tab } = editor()
    fireEvent.click(tab('theme'))
    scrollPage(sectionAt('frame', 70))
    // A busy phone draws no frame of the smooth scroll for longer than the settle time.
    act(() => { vi.advanceTimersByTime(SECTION_SPY_SETTLE_MS * 3) })
    scrollPage(sectionAt('crest', 70))
    expect(pressed()).toBe('theme')
    scrollPage(sectionAt('theme', 70))
    act(() => { window.dispatchEvent(new Event('scrollend')) })
    expect(pressed()).toBe('theme')
    // The page came to rest: the next scroll is the reader's.
    scrollPage(sectionAt('kit', 70))
    expect(pressed()).toBe('kit')
  })

  // The QA of #70 saw the strip run over the sections on the way in Chromium at 390 px on a loaded
  // machine: the smooth scroll started some 356 ms after the tap, the settle time had let the tab go,
  // and the first frame of the scroll pressed the next section's tab.
  it('holds the tab where the browser tells the end of a scroll, when the smooth scroll starts after the settle time', () => {
    Object.defineProperty(window, 'onscrollend', { configurable: true, writable: true, value: null })
    const { pressed, tab } = editor()
    fireEvent.click(tab('theme'))
    act(() => { vi.advanceTimersByTime(SECTION_SPY_SETTLE_MS + 60) })
    for (const id of ['identity', 'frame', 'crest', 'kit', 'stadium']) {
      scrollPage(sectionAt(id, 70))
      expect(pressed()).toBe('theme')
      act(() => { vi.advanceTimersByTime(SECTION_SPY_SETTLE_MS * 2) })
    }
    scrollPage(sectionAt('theme', 70))
    act(() => { window.dispatchEvent(new Event('scrollend')) })
    expect(pressed()).toBe('theme')
    // At rest: the next scroll is the reader's.
    scrollPage(sectionAt('kit', 70))
    expect(pressed()).toBe('kit')
  })

  it.each([
    { browser: 'that tells the end of a scroll', scrollEnd: true },
    { browser: 'without scrollend', scrollEnd: false },
  ])('lets the reader take over a tap at once with a key, in a browser $browser', ({ scrollEnd }) => {
    if (scrollEnd) Object.defineProperty(window, 'onscrollend', { configurable: true, writable: true, value: null })
    const { pressed, tab } = editor()
    fireEvent.click(tab('medal'))
    scrollPage(sectionAt('frame', 70))
    expect(pressed()).toBe('medal')
    // A key on the page (an arrow, Page Down, Space) scrolls it: the tab follows from there.
    act(() => { fireEvent.keyDown(window, { key: 'ArrowDown' }) })
    scrollPage(sectionAt('kit', 70))
    expect(pressed()).toBe('kit')
  })

  // At the bottom of the page a tap on a section that cannot scroll any further scrolls nothing: no scroll
  // and no scrollend come. The tab stays the tapped one, and the reader's next gesture lets it go.
  it.each([
    { browser: 'that tells the end of a scroll', scrollEnd: true },
    { browser: 'without scrollend', scrollEnd: false },
  ])('keeps a tap that scrolls nothing on its tab until the next gesture, in a browser $browser', ({ scrollEnd }) => {
    if (scrollEnd) Object.defineProperty(window, 'onscrollend', { configurable: true, writable: true, value: null })
    const { pressed, tab } = editor()
    scrollPage(PAGE - VIEW)
    expect(pressed()).toBe('medal')
    fireEvent.click(tab('theme'))
    act(() => { vi.advanceTimersByTime(SECTION_SPY_SETTLE_MS * 10) })
    expect(pressed()).toBe('theme')
    act(() => { window.dispatchEvent(new Event('touchstart')) })
    scrollPage(sectionAt('kit', 70))
    expect(pressed()).toBe('kit')
  })

  it('lets the reader take over a tap at once with a touch or the wheel', () => {
    const { pressed, tab } = editor()
    fireEvent.click(tab('medal'))
    act(() => { window.dispatchEvent(new Event('touchstart')) })
    scrollPage(sectionAt('frame', 70))
    expect(pressed()).toBe('frame')
    fireEvent.click(tab('medal'))
    act(() => { window.dispatchEvent(new Event('wheel')) })
    scrollPage(sectionAt('kit', 70))
    expect(pressed()).toBe('kit')
  })

  it('brings the pressed tab inside the strip by scrolling the strip alone, with the focus where it was', () => {
    const { nav, pressed, windowScrollTo, scrollIntoView } = editor({ overflowing: true })
    const field = screen.getByLabelText('Nome do clube')
    field.focus()
    scrollPage(sectionAt('entrance', 70))
    expect(pressed()).toBe('entrance')
    // Entrada at x 538–606 in a strip that ends at x 376: 230 px, plus the 4 px room for its ring.
    expect(nav.scrollLeft).toBe(606 + 4 - 376)
    expect(document.activeElement).toBe(field)
    expect(windowScrollTo).not.toHaveBeenCalled()
    expect(scrollIntoView).not.toHaveBeenCalled()
    scrollPage(sectionAt('identity', 70))
    expect(pressed()).toBe('identity')
    // Identidade back inside, at x 18–86 with its 4 px of room from the strip's left edge.
    expect(nav.scrollLeft).toBe(2)
  })

  it('leaves the strip where it is while the keyboard focus is on another of its tabs', () => {
    const { nav, pressed, tab } = editor({ overflowing: true })
    tab('identity').focus()
    scrollPage(sectionAt('medal', 70))
    expect(pressed()).toBe('medal')
    expect(nav.scrollLeft).toBe(0)
    expect(document.activeElement).toBe(tab('identity'))
  })
})

// The Patrono lock is where the wish for the tier is born: every locked tap is measured, and the
// Patrono lock message gets a way to the Patrono section of the plans page.
describe('locked options of the profile customizer', () => {
  const PATRON_LOCK = 'Esta opção é exclusiva para Patronos.'
  const MEMBER_LOCK = 'Esta opção é exclusiva para membros.'
  const EARNED_LOCK = 'Conquiste esta opção jogando.'

  function installGtag() {
    const gtag = vi.fn()
    ;(window as unknown as { gtag?: typeof gtag }).gtag = gtag
    return gtag
  }
  /** The payloads of one event sent to analytics so far. */
  function sent(gtag: ReturnType<typeof vi.fn>, name: string): Record<string, unknown>[] {
    return gtag.mock.calls.filter(([, event]) => event === name).map(([, , payload]) => payload)
  }
  /** An option button of a section of the editor, by its position or by its text. */
  function option(section: string, pick: number | RegExp): HTMLElement {
    const buttons = [...document.querySelectorAll<HTMLElement>(`#club-${section} .club-options > button`)]
    const found = typeof pick === 'number' ? buttons[pick] : buttons.find((button) => pick.test(button.textContent ?? ''))
    if (!found) throw new Error(`No option ${pick} in ${section}`)
    return found
  }
  const status = () => document.querySelector('.club-savebar [role="status"]') as HTMLElement
  // The call beside the Patrono lock message. The locked kit section has a call of its own, on screen
  // from the start for an account that is not a Patrono (tests/club-kit.test.tsx): it is left out here.
  const offer = (name = 'Ver como ter') => {
    const calls = screen.queryAllByRole('button', { name }).filter((call) => !call.closest('#club-kit'))
    expect(calls.length).toBeLessThan(2)
    return calls[0] ?? null
  }
  function editor(props: { profile?: ClubProfile; onPatronOffer?: () => void; auth?: Partial<AuthValue> } = {}) {
    const ui = <ClubCustomizer profile={props.profile ?? profile} medals={[]} onBack={() => {}} onSaved={() => {}} onPatronOffer={props.onPatronOffer} />
    // Without a provider the editor reads the signed-out fallback account; a test names only what differs.
    return render(props.auth ? <AuthCtx.Provider value={{ ready: true, paidResolved: true, isRegistered: true, userId: 'user-1', paid: false, patron: false, favoriteClub: null, ...props.auth } as AuthValue}>{ui}</AuthCtx.Provider> : ui)
  }

  beforeEach(() => {
    setLang('pt')
    platform.store = null
    platform.configured = true
    platform.wooviPix = true
  })
  afterEach(() => {
    delete (window as unknown as { gtag?: unknown }).gtag
    vi.restoreAllMocks()
  })

  it('sends profile_lock_tapped with the tier and the lock_section of every locked tap', () => {
    const gtag = installGtag()
    editor({ profile: { ...profile, earnedTitles: [] } })
    const taps: [HTMLElement, string, string, string][] = [
      [option('frame', 1), 'member', 'frame', MEMBER_LOCK],
      [option('frame', 2), 'patron', 'frame', PATRON_LOCK],
      [option('crest', /Redondo/), 'patron', 'crest', PATRON_LOCK],
      [option('stadium', /Círculos/), 'patron', 'stadium', PATRON_LOCK],
      [option('theme', /Neon/), 'member', 'theme', MEMBER_LOCK],
      [option('title', /Invicto/), 'member', 'title', MEMBER_LOCK],
      [option('title', /Lenda/), 'patron', 'title', PATRON_LOCK],
      [option('title', /Mestre do Passaporte/), 'earned', 'title', EARNED_LOCK],
      [option('entrance', /Fogos/), 'patron', 'entrance', PATRON_LOCK],
    ]
    for (const [button, tier, section, message] of taps) {
      expect(button.getAttribute('aria-disabled'), `${section} ${tier}`).toBe('true')
      fireEvent.click(button)
      expect(status().textContent, `${section} ${tier}`).toBe(message)
      expect(sent(gtag, 'profile_lock_tapped').at(-1), `${section} ${tier}`).toMatchObject({ tier, lock_section: section })
      // `section` is the plans-page section (patron, gift) of membership_cta_clicked: never the fieldset.
      expect(sent(gtag, 'profile_lock_tapped').at(-1), `${section} ${tier}`).not.toHaveProperty('section')
    }
    expect(sent(gtag, 'profile_lock_tapped')).toHaveLength(taps.length)
    // No callback was given: the taps are measured, the call does not exist.
    expect(offer()).toBeNull()
  })

  it('sends nothing for an option the account may use', () => {
    const gtag = installGtag()
    editor()
    fireEvent.click(option('theme', /Estádio/))
    fireEvent.click(option('title', /Técnico/))
    fireEvent.click(option('entrance', /Nenhuma/))
    fireEvent.click(option('frame', 0))
    expect(sent(gtag, 'profile_lock_tapped')).toEqual([])
  })

  it('shows "Ver como ter" beside the Patrono lock message only, outside the status region', () => {
    editor({ onPatronOffer: () => {} })
    // The editor as it opens: no call.
    expect(offer()).toBeNull()
    expect(status().parentElement?.className).toBe('')

    fireEvent.click(option('entrance', /Fogos/))
    expect(status().textContent).toBe(PATRON_LOCK)
    const button = offer()
    expect(button).toBeTruthy()
    expect(button?.closest('[role="status"]')).toBeNull()
    expect(button?.parentElement).toBe(status().parentElement)
    expect(button?.closest('.club-savebar')).toBeTruthy()

    // The member lock and the earned lock have no call, and the Patrono one comes back with its message.
    fireEvent.click(option('theme', /Neon/))
    expect(status().textContent).toBe(MEMBER_LOCK)
    expect(offer()).toBeNull()
    fireEvent.click(option('crest', /Redondo/))
    expect(offer()).toBeTruthy()
    fireEvent.click(option('title', /Mestre do Passaporte/))
    expect(status().textContent).toBe(EARNED_LOCK)
    expect(offer()).toBeNull()
  })

  it('keeps the call in English and Spanish', () => {
    setLang('en')
    const english = editor({ onPatronOffer: () => {} })
    fireEvent.click(option('entrance', /Fireworks/))
    expect(offer('See how to get it')).toBeTruthy()
    english.unmount()
    setLang('es')
    editor({ onPatronOffer: () => {} })
    fireEvent.click(option('entrance', /Fuegos/))
    expect(offer('Ver cómo tenerlo')).toBeTruthy()
  })

  it('sends the CTA with the lock_section of the lock and opens the offer', () => {
    const gtag = installGtag()
    const confirm = vi.spyOn(window, 'confirm')
    const onPatronOffer = vi.fn()
    editor({ onPatronOffer })
    fireEvent.click(option('stadium', /Círculos/))
    fireEvent.click(offer() as HTMLElement)
    expect(sent(gtag, 'membership_cta_clicked')).toHaveLength(1)
    expect(sent(gtag, 'membership_cta_clicked')[0]).toMatchObject({ surface: 'patron_customizer_lock', action: 'see_patron', lock_section: 'stadium' })
    expect(sent(gtag, 'membership_cta_clicked')[0]).not.toHaveProperty('section')
    // The screen opens the plans page by the surface of the call that was tapped.
    expect(onPatronOffer.mock.calls).toEqual([['patron_customizer_lock']])
    // Nothing to lose: no question.
    expect(confirm).not.toHaveBeenCalled()
  })

  it('asks before leaving unsaved changes and stays when the player declines', () => {
    const gtag = installGtag()
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const onPatronOffer = vi.fn()
    editor({ onPatronOffer })
    fireEvent.change(screen.getByLabelText('Nome do clube'), { target: { value: 'Meu Clube' } })
    fireEvent.click(option('entrance', /Fogos/))
    fireEvent.click(offer() as HTMLElement)
    expect(confirm).toHaveBeenCalledWith('Descartar as alterações não salvas?')
    expect(onPatronOffer).not.toHaveBeenCalled()
    // The editor is as it was: the draft, the message and the call.
    expect((screen.getByLabelText('Nome do clube') as HTMLInputElement).value).toBe('Meu Clube')
    expect(status().textContent).toBe(PATRON_LOCK)
    expect(offer()).toBeTruthy()
    // The tap is the wish: it is counted even when the player stays.
    expect(sent(gtag, 'membership_cta_clicked')).toHaveLength(1)

    confirm.mockReturnValue(true)
    fireEvent.click(offer() as HTMLElement)
    expect(onPatronOffer).toHaveBeenCalledOnce()
  })

  it('takes the call away when the message changes: undo, and a save', async () => {
    save.mockResolvedValue({ ok: false, error: 'network' })
    editor({ onPatronOffer: () => {} })
    fireEvent.change(screen.getByLabelText('Nome do clube'), { target: { value: 'Meu Clube' } })
    fireEvent.click(option('entrance', /Fogos/))
    expect(offer()).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Desfazer' }))
    expect(offer()).toBeNull()
    expect(status().textContent).toBe('A prévia mostra como os outros vão te ver.')

    fireEvent.change(screen.getByLabelText('Nome do clube'), { target: { value: 'Outro Clube' } })
    fireEvent.click(option('entrance', /Fogos/))
    expect(offer()).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))
    await screen.findByText('Não foi possível salvar. Suas alterações continuam na prévia.')
    expect(offer()).toBeNull()
  })

  it.each([
    ['pt', /Fogos/, 'Ver como ter', PATRON_LOCK],
    ['en', /Fireworks/, 'See how to get it', 'This option is exclusive to Patrons.'],
    ['es', /Fuegos/, 'Ver cómo tenerlo', 'Esta opción es exclusiva de Patronos.'],
  ] as const)('describes the call by the lock message, which stays a status region of its own (%s)', (lang, entrance, label, message) => {
    setLang(lang)
    editor({ onPatronOffer: () => {} })
    fireEvent.click(option('entrance', entrance))
    const button = offer(label)!
    const describedBy = button.getAttribute('aria-describedby')
    expect(describedBy).toBeTruthy()
    const described = document.getElementById(describedBy as string)
    expect(described).toBe(status())
    expect(described?.textContent).toBe(message)
    expect(button.closest('[role="status"]')).toBeNull()
  })

  it('waits for the session: no call while the account is still loading', () => {
    // Until the session resolves a Patrono reads as "not a Patrono".
    const loading = editor({ onPatronOffer: () => {}, auth: { ready: false } })
    fireEvent.click(option('entrance', /Fogos/))
    expect(status().textContent).toBe(PATRON_LOCK)
    expect(offer()).toBeNull()
    loading.unmount()
    editor({ onPatronOffer: () => {}, auth: { ready: true } })
    fireEvent.click(option('entrance', /Fogos/))
    expect(offer()).toBeTruthy()
  })

  it('waits for the profile: no call between the session and the first profile answer', () => {
    // The session is back and the profile read has not answered: the account reads as a free one
    // (`paid` and `patron` false), whoever it is. The lock message is the editor's own and stays.
    const tree = (auth: Partial<AuthValue>) => (
      <AuthCtx.Provider value={{ ready: true, paidResolved: false, isRegistered: true, userId: 'user-1', paid: false, patron: false, favoriteClub: null, ...auth } as AuthValue}>
        <ClubCustomizer profile={profile} medals={[]} onBack={() => {}} onSaved={() => {}} onPatronOffer={() => {}} />
      </AuthCtx.Provider>
    )
    const patron = render(tree({}))
    fireEvent.click(option('entrance', /Fogos/))
    expect(status().textContent).toBe(PATRON_LOCK)
    expect(offer()).toBeNull()
    // The profile answers: a Patrono. The call never showed and does not show.
    patron.rerender(tree({ paidResolved: true, paid: true, patron: true }))
    expect(status().textContent).toBe(PATRON_LOCK)
    expect(offer()).toBeNull()
    patron.unmount()

    // An account that is not a Patrono gets the call when the profile answers, the lock still on screen.
    const free = render(tree({}))
    fireEvent.click(option('entrance', /Fogos/))
    expect(offer()).toBeNull()
    free.rerender(tree({ paidResolved: true }))
    expect(status().textContent).toBe(PATRON_LOCK)
    expect(offer()).toBeTruthy()
  })

  it('shows no call to a Patrono', () => {
    // The account is a Patrono while the profile row still says it is not.
    editor({ onPatronOffer: () => {}, auth: { paid: true, patron: true } })
    fireEvent.click(option('entrance', /Fogos/))
    expect(status().textContent).toBe(PATRON_LOCK)
    expect(offer()).toBeNull()
  })

  it('shows the call to a member and to a visitor of the website', () => {
    const member = editor({ profile: { ...profile, isMember: true }, onPatronOffer: () => {}, auth: { paid: true } })
    fireEvent.click(option('entrance', /Fogos/))
    expect(offer()).toBeTruthy()
    member.unmount()
    editor({ onPatronOffer: () => {} })
    fireEvent.click(option('entrance', /Fogos/))
    expect(offer()).toBeTruthy()
  })

  it('shows the call in the iOS app and none where the plans page sells no Patrono', () => {
    platform.store = 'apple'
    const ios = editor({ onPatronOffer: () => {} })
    fireEvent.click(option('entrance', /Fogos/))
    expect(offer()).toBeTruthy()
    ios.unmount()

    // The Android app: Google Play has no Patrono product.
    platform.store = 'google'
    const android = editor({ onPatronOffer: () => {} })
    fireEvent.click(option('entrance', /Fogos/))
    expect(status().textContent).toBe(PATRON_LOCK)
    expect(offer()).toBeNull()
    android.unmount()

    // A website without a rail for the tier, and a build without billing.
    platform.store = null
    platform.wooviPix = false
    const noRail = editor({ onPatronOffer: () => {} })
    fireEvent.click(option('entrance', /Fogos/))
    expect(offer()).toBeNull()
    noRail.unmount()

    platform.wooviPix = true
    platform.configured = false
    editor({ onPatronOffer: () => {} })
    fireEvent.click(option('entrance', /Fogos/))
    expect(offer()).toBeNull()
  })

  // The save bar is a fixed footer: on a phone the call is a 44px touch target on the message side,
  // and it never becomes one of the bar's big buttons.
  it.each([320, 360, 390, 760, 761, 1280])('keeps the call a text link with a phone touch target at %d px', (width) => {
    const css = ['../src/index.css', '../src/components/ClubCustomizer.css'].map((file) => readFileSync(resolve(__dirname, file), 'utf8'))
    editor({ onPatronOffer: () => {} })
    fireEvent.click(option('entrance', /Fogos/))
    const resolver = createCssResolver(css, { width, hover: width >= 1024 })
    const button = offer() as HTMLElement
    const declared = (element: Element, property: string) => resolver.winners(element).get(property)?.value
    expect(button.classList.contains('btn')).toBe(false)
    expect(declared(button, 'min-height')).toBe(width <= 760 ? '44px' : '32px')
    expect(declared(button, 'flex')).toBe('none')
    // The message side wraps, so the call drops under a message that fills the row instead of
    // squeezing Desfazer and Salvar.
    const side = button.parentElement as HTMLElement
    expect(declared(side, 'flex-wrap')).toBe('wrap')
    expect(declared(side, 'flex')).toBe('1')
    expect(declared(side, 'min-width')).toBe('0')
  })
})
