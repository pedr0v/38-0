// @vitest-environment jsdom
import { StrictMode } from 'react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { PatronNewsNotice } from '../src/components/PatronNewsNotice'
import { isLastPromoDay } from '../src/components/patronPromoDay'
import { setLang } from '../src/i18n'
import { createCssResolver } from './css-computed'
const state = vi.hoisted(() => ({ native: false, now: Date.parse('2026-10-05T15:00:00Z'),
  auth: { userId: '', ready: true, paidResolved: true, lifetimeMember: false, lifetimePatron: false }, rpc: vi.fn() }))
vi.mock('../src/authContext', () => ({ useAuth: () => state.auth }))
vi.mock('../src/native', () => ({ isNativeExperience: () => state.native }))
vi.mock('../src/lib/supabase', () => ({ getSupabase: async () => ({ rpc: state.rpc }) }))
vi.mock('../src/lifetimeCampaign', async original => ({ ...await original<typeof import('../src/lifetimeCampaign')>(),
  usePromoClock: () => state.now,
  useLifetimePromos: () => ['member','patron'].map(tier => ({ key: `lifetime-${tier}`, tier, amountBrl: tier === 'member' ? 90 : 270, remaining: 7, startsAt: null, endsAt: '2026-10-06T03:00:00Z', active: true })) }))
beforeEach(() => {
  setLang('pt'); state.native = false; state.now = Date.parse('2026-10-05T15:00:00Z')
  state.auth = { userId: crypto.randomUUID(), ready: true, paidResolved: true, lifetimeMember: false, lifetimePatron: false }
  state.rpc.mockReset().mockResolvedValue({ data: true, error: null })
  const storage = new Map<string,string>()
  vi.stubGlobal('localStorage', {getItem:(k:string)=>storage.get(k)??null,setItem:(k:string,v:string)=>storage.set(k,v)})
  HTMLDialogElement.prototype.showModal = function(){this.setAttribute('open','')}
  HTMLDialogElement.prototype.close = function(){this.removeAttribute('open')}
})
afterEach(()=>{cleanup();vi.unstubAllGlobals()})
it('claims the news once, including lifetime Patrons, and opens the profile', async()=>{
  state.auth.lifetimePatron=true
  const profile=vi.fn(),buy=vi.fn()
  const view=render(<StrictMode><PatronNewsNotice eligible onProfile={profile} onBuy={buy}/></StrictMode>)
  await screen.findByRole('dialog')
  expect(state.rpc).toHaveBeenCalledTimes(1)
  expect(screen.queryByRole('complementary',{name:'Promoção vitalícia'})).toBeNull()
  fireEvent.click(screen.getByRole('button',{name:'Explorar meu perfil →'}))
  expect(profile).toHaveBeenCalledOnce();expect(buy).not.toHaveBeenCalled()
  view.unmount();render(<PatronNewsNotice eligible onProfile={profile} onBuy={buy}/>)
  expect(screen.queryByRole('dialog')).toBeNull()
})
it('offers only Patron lifetime to lifetime members and routes checkout',()=>{
  state.auth.lifetimeMember=true;const buy=vi.fn()
  render(<PatronNewsNotice eligible manual onProfile={vi.fn()} onBuy={buy}/>)
  expect(screen.getByText('Último dia do vitalício!')).toBeTruthy()
  expect(screen.queryByRole('button',{name:/^Membro vitalício/})).toBeNull()
  fireEvent.click(screen.getByRole('button',{name:/^Patrono vitalício/}))
  expect(buy).toHaveBeenCalledWith('lifetime-patron');expect(screen.queryByRole('dialog')).toBeNull()
})
it('keeps native announcements free of external purchase CTAs',()=>{
  state.native=true
  render(<PatronNewsNotice eligible manual onProfile={vi.fn()} onBuy={vi.fn()}/>)
  expect(screen.getByText('Escudo e cores')).toBeTruthy()
  expect(screen.queryByText(/PIX/)).toBeNull();expect(screen.queryByText('Último dia do vitalício!')).toBeNull()
})
it('removes an expired offer even in the archive and closes with X',()=>{
  state.now=Date.parse('2026-10-06T03:00:00Z');const close=vi.fn()
  render(<PatronNewsNotice eligible manual onClose={close} onProfile={vi.fn()} onBuy={vi.fn()}/>)
  expect(screen.queryByText('Último dia do vitalício!')).toBeNull()
  fireEvent.click(screen.getByRole('button',{name:'Fechar aviso'}));expect(close).toHaveBeenCalledOnce()
})
it('waits for other dialogs and membership resolution',()=>{
  const view=render(<PatronNewsNotice eligible={false} onProfile={vi.fn()} onBuy={vi.fn()}/>);expect(state.rpc).not.toHaveBeenCalled()
  state.auth.paidResolved=false;view.rerender(<PatronNewsNotice eligible onProfile={vi.fn()} onBuy={vi.fn()}/>);expect(state.rpc).not.toHaveBeenCalled()
})
it('uses the last purchasable calendar day in Brasília, including midnight deadlines',()=>{
  expect(isLastPromoDay('2026-10-06T03:00:00Z',Date.parse('2026-10-05T03:00:00Z'))).toBe(true)
  expect(isLastPromoDay('2026-10-06T03:00:00Z',Date.parse('2026-10-05T02:59:59Z'))).toBe(false)
  expect(isLastPromoDay('2026-10-06T03:00:00Z',Date.parse('2026-10-06T03:00:00Z'))).toBe(false)
})
it('keeps the size of the shared member badge in the preview',()=>{
  render(<PatronNewsNotice eligible manual onProfile={vi.fn()} onBuy={vi.fn()}/>)
  const badge=document.querySelector('.patron-news-preview .member-badge')!
  const css=createCssResolver(['src/index.css','src/components/PatronNewsNotice.css'].map(file=>readFileSync(join(process.cwd(),file),'utf8')),{width:390})
  expect(css.winners(badge).get('font-size')?.value).toBe('10px')
})
