// @vitest-environment jsdom
import './dom-setup'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { WeekendLeagueNotice } from '../src/components/WeekendLeagueNotice'
import { setLang } from '../src/i18n'
import { weekendChampionPix, weekendEditionTheme, weekendMultiplierWholeEdition, weekendNoticeCampaign, weekendPointsMultiplier, weekendRotationStatus } from '../src/weekendLeague'
const mocks = vi.hoisted(() => ({ claim: vi.fn(), mark: vi.fn(), now: vi.fn(), rpc: vi.fn() }))
vi.mock('../src/authContext', () => ({ useAuth: () => ({ ready: true, userId: 'patron', lifetimePatron: true }) }))
vi.mock('../src/campaignNotice', () => ({ claimCampaignNotice: mocks.claim, markCampaignNoticeShown: mocks.mark }))
vi.mock('../src/serverClock', () => ({ serverNow: mocks.now }))
// Only the Friday-to-Saturday tests reach it, through the real src/campaignNotice.ts.
vi.mock('../src/lib/supabase', async original => ({ ...await original<typeof import('../src/lib/supabase')>(), getSupabase: async () => ({ rpc: mocks.rpc }) }))
const event = { id: 'weekend-001', starts_at: '2026-10-02T12:00:00Z', ends_at: '2026-10-05T00:00:00Z', patron_cutoff_at: '2026-10-03T18:00:00Z', points_multiplier: 1.5, multiplier_starts_at: '2026-10-03T15:00:00Z', settled_at: null }
beforeEach(() => {
  setLang('pt')
  mocks.now.mockReturnValue(Date.parse('2026-10-04T12:00:00Z'))
  mocks.claim.mockReturnValue({ key: 'weekend-001:patron', result: Promise.resolve(true) })
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', '') }
  HTMLDialogElement.prototype.close = function () { this.removeAttribute('open') }
})
afterEach(() => { cleanup(); vi.clearAllMocks() })
describe('Weekend announcement', () => {
  it('includes lifetime Patrons after the snapshot and takes the CTA to the League', async () => {
    const onJoin = vi.fn()
    render(<WeekendLeagueNotice eligible event={event} onJoin={onJoin} />)
    // The claim resolves → render; showModal runs in a passive effect that React may flush later
    // under load. Wait for the dialog to be open (accessible) before querying by role.
    await screen.findByRole('dialog')
    expect(screen.getByText('1,5× PONTOS')).toBeTruthy()
    expect(screen.getByText(/ranking da Liga e no Passaporte/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Bora disputar a Liga' }))
    expect(onJoin).toHaveBeenCalledOnce()
    // Sunday, multiplier on: still the key of the edition.
    expect(mocks.claim).toHaveBeenCalledWith(event.id, 'patron', 'claim_weekend_league_notice')
    expect(mocks.mark).toHaveBeenCalledWith('weekend-001:patron')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.body.style.overflow).toBe('')
  })
  it('does not claim before activation, when blocked by another overlay, or after closing', () => {
    const { rerender } = render(<WeekendLeagueNotice eligible event={null} onJoin={vi.fn()} />)
    rerender(<WeekendLeagueNotice eligible={false} event={event} onJoin={vi.fn()} />)
    mocks.now.mockReturnValue(Date.parse(event.ends_at))
    rerender(<WeekendLeagueNotice eligible event={event} onJoin={vi.fn()} />)
    expect(mocks.claim).not.toHaveBeenCalled()
    expect(screen.queryByRole('dialog')).toBeNull()
  })
  it('announces the rotation under its own key while WEEKEND_ROTATION is on', async () => {
    // Friday, before the multiplier.
    mocks.now.mockReturnValue(Date.parse('2026-10-02T13:00:00Z'))
    render(<WeekendLeagueNotice eligible event={event} rotation={{ liveDraft: true }} onJoin={vi.fn()} />)
    await screen.findByRole('dialog')
    // A new key: the notice opens again for players who saw the edition notice.
    expect(mocks.claim).toHaveBeenCalledWith('weekend-001:rotation', 'patron', 'claim_weekend_league_notice')
    expect(screen.getByText(/^NOVIDADE: cada sala sorteia o modo\. Draft clássico \(pool inteira, só clubes ou só seleções\) ou draft ao vivo, e o formato: mata-mata de 16, pontos corridos, 4 grupos de 4 ou Champions de 16\. Jogo único em tudo\./)).toBeTruthy()
    expect(screen.getByText('16 técnicos. 4 formatos. Jogo único.')).toBeTruthy()
    expect(screen.getByText('EXTRA! EXTRA! · NOVIDADE NA LIGA')).toBeTruthy()
    expect(screen.queryByText(/ida e volta/i)).toBeNull()
    expect(screen.queryByText(/Draft ao vivo: até 16 técnicos/)).toBeNull()
    // The stamp and the prizes stay; no multiplier before Saturday.
    expect(screen.getByText(/Carimbo especial no Passaporte/)).toBeTruthy()
    expect(screen.getByText('R$50 no Pix')).toBeTruthy()
    expect(screen.queryByText('1,5× PONTOS')).toBeNull()
  })
  it('keeps the multiplier section under the same key once the multiplier starts', async () => {
    render(<WeekendLeagueNotice eligible event={event} rotation={{ liveDraft: true }} onJoin={vi.fn()} />)
    await screen.findByRole('dialog')
    expect(mocks.claim.mock.calls).toEqual([['weekend-001:rotation', 'patron', 'claim_weekend_league_notice']])
    expect(screen.getByText('1,5× PONTOS')).toBeTruthy()
    expect(screen.getByText(/^NOVIDADE: cada sala sorteia o modo/)).toBeTruthy()
  })
  it('announces only the classic drafts when the draw has no live draft', async () => {
    render(<WeekendLeagueNotice eligible event={event} rotation={{ liveDraft: false }} onJoin={vi.fn()} />)
    await screen.findByRole('dialog')
    expect(screen.getByText(/^NOVIDADE: cada sala sorteia o modo\. Draft clássico com a pool inteira, só clubes ou só seleções, e o formato/)).toBeTruthy()
    expect(screen.queryByText(/draft ao vivo/i)).toBeNull()
  })
  it('keeps the fixed-format text and keys with WEEKEND_ROTATION=0', async () => {
    mocks.now.mockReturnValue(Date.parse('2026-10-02T13:00:00Z'))
    render(<WeekendLeagueNotice eligible event={event} rotation={null} onJoin={vi.fn()} />)
    await screen.findByRole('dialog')
    expect(mocks.claim).toHaveBeenCalledWith('weekend-001', 'patron', 'claim_weekend_league_notice')
    expect(screen.getByText(/^Draft ao vivo: até 16 técnicos/)).toBeTruthy()
    expect(screen.getByText('16 técnicos. 4 grupos. Mata-mata ida e volta.')).toBeTruthy()
    expect(screen.queryByText(/NOVIDADE/)).toBeNull()
    expect(screen.queryByText(/sorteia/)).toBeNull()
  })
  it('writes the rotation news in English and Spanish', async () => {
    for (const [lang, news, title] of [
      ['en', /^NEW: every room draws its mode\. Classic draft \(full pool, clubs only or national teams only\) or live draft, and the format: 16-team knockout, league, 4 groups of 4 or Champions 16\. Single matches all the way\./, '16 managers. 4 formats. Single matches.'],
      ['es', /^NOVEDAD: cada sala sortea el modo\. Draft clásico \(pool completo, solo clubes o solo selecciones\) o draft en vivo, y el formato: eliminatoria de 16, liga todos contra todos, 4 grupos de 4 o Champions de 16\. Partido único en todo\./, '16 técnicos. 4 formatos. Partido único.'],
    ] as const) {
      setLang(lang)
      render(<WeekendLeagueNotice eligible manual event={event} rotation={{ liveDraft: true }} onJoin={vi.fn()} />)
      expect(screen.getByText(news)).toBeTruthy()
      expect(screen.getByText(title)).toBeTruthy()
      cleanup()
    }
  })
  it('keeps seen notices hidden and allows manual replay after closing', async () => {
    mocks.claim.mockReturnValue({ key: 'seen', result: Promise.resolve(false) })
    const { rerender } = render(<WeekendLeagueNotice eligible event={event} onJoin={vi.fn()} />)
    await waitFor(() => expect(mocks.claim).toHaveBeenCalledOnce())
    expect(screen.queryByRole('dialog')).toBeNull()
    mocks.now.mockReturnValue(Date.parse(event.ends_at))
    const onClose = vi.fn()
    rerender(<WeekendLeagueNotice eligible manual event={event} onJoin={vi.fn()} onClose={onClose} />)
    expect(screen.getByRole('button', { name: 'Ver a Liga' })).toBeTruthy()
    fireEvent(screen.getByRole('dialog'), new Event('cancel', { bubbles: false, cancelable: true }))
    expect(onClose).toHaveBeenCalledOnce()
  })
})
describe('Weekend notice from Friday to Saturday', () => {
  // The edition as maintain_weekend_league creates it (0143): Friday 08:00 to Sunday 21:00, and the
  // 1.5× multiplier from Saturday 00:00 (Brasília).
  const edition = { id: 'weekend-20261106', starts_at: '2026-11-06T11:00:00Z', ends_at: '2026-11-09T00:00:00Z', patron_cutoff_at: '2026-11-06T11:00:00Z', points_multiplier: 1.5, multiplier_starts_at: '2026-11-07T03:00:00Z', settled_at: null }
  const fridayNight = Date.parse('2026-11-07T02:59:00Z') // Friday, 23:59 in Brasília
  const saturday = Date.parse('2026-11-07T03:01:00Z') // Saturday, 00:01 in Brasília
  // claim_weekend_league_notice as 0173 has it (production before 0177): the edition keys open during
  // the whole edition, the ':multiplier' keys only once the multiplier starts, one row per account and
  // key. The new client must stop the Saturday reopening against it, with or without 0177.
  const rows = new Set<string>()
  function claimOnServer(campaign: string) {
    const editionKeys = [edition.id, `${edition.id}:rotation`]
    const opens = editionKeys.includes(campaign)
      || (editionKeys.some(key => campaign === `${key}:multiplier`) && mocks.now() >= Date.parse(edition.multiplier_starts_at))
    if (!opens || rows.has(campaign)) return false
    rows.add(campaign)
    return true
  }
  // A new tab or app start on the same device: a fresh src/campaignNotice.ts (its session cache),
  // the same localStorage. Another device also starts with an empty localStorage.
  async function newSession({ otherDevice = false } = {}) {
    if (otherDevice) localStorage.clear()
    vi.resetModules()
    const real = await vi.importActual<typeof import('../src/campaignNotice')>('../src/campaignNotice')
    mocks.claim.mockReset().mockImplementation(real.claimCampaignNotice)
    mocks.mark.mockReset().mockImplementation(real.markCampaignNoticeShown)
  }
  async function claimsSettled() {
    await waitFor(() => expect(mocks.claim).toHaveBeenCalled())
    await act(async () => { await Promise.all(mocks.claim.mock.results.map(result => result.value.result)) })
  }
  beforeEach(() => {
    rows.clear()
    localStorage.clear()
    mocks.rpc.mockImplementation(async (rpc: string, { p_campaign }: { p_campaign: string }) => (
      rpc === 'claim_weekend_league_notice' ? { data: claimOnServer(p_campaign), error: null } : { data: null, error: { message: rpc } }
    ))
  })
  afterEach(() => { mocks.claim.mockReset(); mocks.mark.mockReset(); mocks.rpc.mockReset(); localStorage.clear() })

  it.each([
    ['rotation on', { liveDraft: true }, 'weekend-20261106:rotation'],
    ['WEEKEND_ROTATION=0', null, 'weekend-20261106'],
  ] as const)('opens once per edition (%s): who saw it on Friday does not see it again on Saturday', async (_label, rotation, key) => {
    // Friday night: the notice opens, without the multiplier yet. The player closes it and the app.
    mocks.now.mockReturnValue(fridayNight)
    await newSession()
    const friday = render(<WeekendLeagueNotice eligible event={edition} rotation={rotation} onJoin={vi.fn()} />)
    await screen.findByRole('dialog')
    expect(screen.queryByText('1,5× PONTOS')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Agora não, vou jogar' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    friday.unmount()
    // Saturday, the multiplier is on and the app opens again on the same device: still closed.
    mocks.now.mockReturnValue(saturday)
    await newSession()
    const sameDevice = render(<WeekendLeagueNotice eligible event={edition} rotation={rotation} onJoin={vi.fn()} />)
    await claimsSettled()
    expect(screen.queryByRole('dialog')).toBeNull()
    sameDevice.unmount()
    // Saturday on another device: the server already has the claim of Friday.
    await newSession({ otherDevice: true })
    render(<WeekendLeagueNotice eligible event={edition} rotation={rotation} onJoin={vi.fn()} />)
    await claimsSettled()
    expect(screen.queryByRole('dialog')).toBeNull()
    // Every claim of the weekend used the one key of the edition.
    expect(mocks.rpc.mock.calls.map(([, args]) => args.p_campaign)).toEqual([key, key])
    expect([...rows]).toEqual([key])
  })

  it('keeps the key when the multiplier starts with the notice open, and shows the multiplier in it', async () => {
    mocks.now.mockReturnValue(fridayNight)
    await newSession()
    const view = render(<WeekendLeagueNotice eligible event={edition} rotation={{ liveDraft: true }} onJoin={vi.fn()} />)
    await screen.findByRole('dialog')
    expect(screen.queryByText('1,5× PONTOS')).toBeNull()
    // Past midnight, weekend_status refreshes the event and the notice renders again.
    mocks.now.mockReturnValue(saturday)
    view.rerender(<WeekendLeagueNotice eligible event={{ ...edition }} rotation={{ liveDraft: true }} onJoin={vi.fn()} />)
    expect(screen.getByText('1,5× PONTOS')).toBeTruthy()
    await claimsSettled()
    expect(mocks.claim.mock.calls.map(([campaign]) => campaign)).toEqual(['weekend-20261106:rotation'])
    expect(mocks.rpc).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole('button', { name: 'Agora não, vou jogar' }))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('opens on Saturday, with the multiplier, for who had not seen it yet, and only once', async () => {
    mocks.now.mockReturnValue(saturday)
    await newSession()
    const first = render(<WeekendLeagueNotice eligible event={edition} rotation={{ liveDraft: true }} onJoin={vi.fn()} />)
    await screen.findByRole('dialog')
    expect(screen.getByText('1,5× PONTOS')).toBeTruthy()
    expect(screen.getByText(/^NOVIDADE: cada sala sorteia o modo/)).toBeTruthy()
    first.unmount()
    await newSession({ otherDevice: true })
    render(<WeekendLeagueNotice eligible event={edition} rotation={{ liveDraft: true }} onJoin={vi.fn()} />)
    await claimsSettled()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect([...rows]).toEqual(['weekend-20261106:rotation'])
  })
})
describe('FdS edição Black notice', () => {
  // weekend-20261127 as 0180 configures it: Friday 08:00 to Sunday 21:00 (Brasília), 2× from the
  // opening, R$100 by Pix and the black theme.
  const black = { id: 'weekend-20261127', starts_at: '2026-11-27T11:00:00Z', ends_at: '2026-11-30T00:00:00Z', patron_cutoff_at: '2026-11-27T11:00:00Z', points_multiplier: 2, multiplier_starts_at: '2026-11-27T11:00:00Z', settled_at: null, champion_pix_brl: 100, edition_theme: 'black' }
  const friday = Date.parse('2026-11-27T11:01:00Z') // Friday, 08:01 in Brasília
  it.each([
    ['rotation on', { liveDraft: true }],
    ['WEEKEND_ROTATION=0', null],
  ] as const)('opens once under the key of the theme (%s), with the 2× from Friday and the Pix of 100 reais', async (_label, rotation) => {
    mocks.now.mockReturnValue(friday)
    render(<WeekendLeagueNotice eligible event={black} rotation={rotation} onJoin={vi.fn()} />)
    const dialog = await screen.findByRole('dialog')
    expect(mocks.claim.mock.calls).toEqual([['weekend-20261127:black', 'patron', 'claim_weekend_league_notice']])
    expect(dialog.className).toContain('is-black')
    expect(screen.getByText('EXTRA! EXTRA! · FDS EDIÇÃO BLACK')).toBeTruthy()
    expect(screen.getByText('FdS edição BLACK: pontos em dobro e R$100 pro campeão')).toBeTruthy()
    // Friday morning already counts double, for the whole edition.
    expect(screen.getByText('2× PONTOS')).toBeTruthy()
    expect(screen.getByText(/^Na edição inteira, até domingo, 21h \(Brasília\), cada sala da Liga vale 2×/)).toBeTruthy()
    expect(screen.queryByText(/sábado, 00h/)).toBeNull()
    expect(screen.getByText('R$100 no Pix')).toBeTruthy()
    expect(screen.queryByText(/R\$50/)).toBeNull()
    expect(screen.getByText('Para o campeão geral que já for Patrono na abertura da edição.')).toBeTruthy()
    expect(screen.getByText('+ moldura exclusiva FDS BLACK de campeão')).toBeTruthy()
    expect(screen.getByText(/moldura FDS BLACK de participante/)).toBeTruthy()
    // The mode draw stays in the notice of the rotation.
    if (rotation) expect(screen.getByText(/^NOVIDADE: cada sala sorteia o modo/)).toBeTruthy()
    else expect(screen.getByText(/^Draft ao vivo: até 16 técnicos/)).toBeTruthy()
  })
  it('writes the Black headline in English and Spanish', () => {
    mocks.now.mockReturnValue(friday)
    for (const [lang, headline, points, prize] of [
      ['en', 'Weekend League BLACK edition: double points and R$100 for the champion', '2× POINTS', 'R$100 via Pix'],
      ['es', 'FdS edición BLACK: puntos dobles y R$100 para el campeón', '2× PUNTOS', 'R$100 por Pix'],
    ] as const) {
      setLang(lang)
      render(<WeekendLeagueNotice eligible manual event={black} rotation={{ liveDraft: true }} onJoin={vi.fn()} />)
      expect(screen.getByText(headline)).toBeTruthy()
      expect(screen.getByText(points)).toBeTruthy()
      expect(screen.getByText(prize)).toBeTruthy()
      cleanup()
    }
  })
  it('keeps R$50, the Saturday 1,5× and the edition keys in a regular edition', async () => {
    mocks.now.mockReturnValue(Date.parse('2026-11-14T12:00:00Z'))
    const regular = { id: 'weekend-20261113', starts_at: '2026-11-13T11:00:00Z', ends_at: '2026-11-16T00:00:00Z', patron_cutoff_at: '2026-11-13T11:00:00Z', points_multiplier: 1.5, multiplier_starts_at: '2026-11-14T03:00:00Z', settled_at: null, champion_pix_brl: 50, edition_theme: null }
    render(<WeekendLeagueNotice eligible event={regular} rotation={{ liveDraft: true }} onJoin={vi.fn()} />)
    const dialog = await screen.findByRole('dialog')
    expect(mocks.claim).toHaveBeenCalledWith('weekend-20261113:rotation', 'patron', 'claim_weekend_league_notice')
    expect(dialog.className).not.toContain('is-black')
    expect(screen.queryByText(/BLACK/)).toBeNull()
    expect(screen.getByText('1,5× PONTOS')).toBeTruthy()
    expect(screen.getByText(/^De sábado, 00h, até domingo, 21h/)).toBeTruthy()
    expect(screen.getByText('R$50 no Pix')).toBeTruthy()
  })
})
describe('Weekend notice key and rotation flag', () => {
  it('derives a separate one-time key for the rotation, never one for the multiplier', () => {
    expect(weekendNoticeCampaign(undefined, true)).toBeUndefined()
    expect(weekendNoticeCampaign('weekend-006', false)).toBe('weekend-006')
    expect(weekendNoticeCampaign('weekend-006', true)).toBe('weekend-006:rotation')
  })
  it('gives a themed edition one key, whatever the rotation', () => {
    expect(weekendNoticeCampaign('weekend-20261127', true, 'black')).toBe('weekend-20261127:black')
    expect(weekendNoticeCampaign('weekend-20261127', false, 'black')).toBe('weekend-20261127:black')
    expect(weekendNoticeCampaign(undefined, true, 'black')).toBeUndefined()
  })
  it('reads the edition configuration from the server, with the regular values for a server before 0180', () => {
    const regular = { id: 'weekend-006', starts_at: '2026-11-06T11:00:00Z', ends_at: '2026-11-09T00:00:00Z', patron_cutoff_at: '2026-11-06T11:00:00Z', points_multiplier: 1.5, multiplier_starts_at: '2026-11-07T03:00:00Z', settled_at: null }
    expect(weekendChampionPix(null)).toBe(50)
    expect(weekendChampionPix(regular)).toBe(50)
    expect(weekendChampionPix({ ...regular, champion_pix_brl: 100 })).toBe(100)
    expect(weekendChampionPix({ ...regular, champion_pix_brl: 0 })).toBe(50)
    expect(weekendEditionTheme(regular)).toBeNull()
    expect(weekendEditionTheme({ ...regular, edition_theme: null })).toBeNull()
    expect(weekendEditionTheme({ ...regular, edition_theme: 'black' })).toBe('black')
    expect(weekendEditionTheme({ ...regular, edition_theme: '<b>' })).toBeNull()
    expect(weekendMultiplierWholeEdition(regular)).toBe(false)
    const black = { ...regular, points_multiplier: 2, multiplier_starts_at: regular.starts_at }
    expect(weekendMultiplierWholeEdition(black)).toBe(true)
    expect(weekendPointsMultiplier(black, Date.parse(regular.starts_at))).toBe(2)
    expect(weekendPointsMultiplier(black, Date.parse(regular.ends_at))).toBe(1)
  })
  it('reads the rotation only from a server that reports it on', () => {
    expect(weekendRotationStatus({})).toBeNull()
    expect(weekendRotationStatus({ weekendRotation: false, weekendLiveDraft: true })).toBeNull()
    expect(weekendRotationStatus({ weekendRotation: true })).toEqual({ liveDraft: true })
    expect(weekendRotationStatus({ weekendRotation: true, weekendLiveDraft: false })).toEqual({ liveDraft: false })
  })
})
