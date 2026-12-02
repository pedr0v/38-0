// @vitest-environment jsdom
import './dom-setup'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render } from '@testing-library/react'
import { WeekendLeague } from '../src/components/WeekendLeague'
import { WeekendLeagueNotice } from '../src/components/WeekendLeagueNotice'
import { setLang, type Lang } from '../src/i18n'
import type { WeekendEvent } from '../src/multiplayerClient'
import { weekendBlackHeadline, weekendPixPrizes } from '../src/weekendEditionLabels'
import { weekendChampionPix, weekendMemberChampionPix } from '../src/weekendLeague'

// The Weekend League prizes inside the store apps (isNativeExperience) and on the website. The apps
// sell Patrono through in-app purchase, and the champion's Pix goes only to a Patron, so a cash prize
// there reads as paying to compete (App Store guideline 5.3): the apps show the membership and frame
// prizes without the Pix, the R$ or the "VALE PRÊMIO" tag, and add no text of their own. The website
// keeps every word it had in an edition where only a Patron gets a Pix (the ones that opened before
// 0193, which the server sends without champion_member_pix_brl). In an edition of the Pix by paid tier
// (0193) the website names both amounts, and the apps still show no cash prize at all.
const state = vi.hoisted(() => ({ native: false, now: vi.fn() }))
vi.mock('../src/native', async importOriginal => ({ ...await importOriginal<typeof import('../src/native')>(), isNativeExperience: () => state.native }))
vi.mock('../src/authContext', () => ({ useAuth: () => ({ ready: true, userId: 'patron' }) }))
vi.mock('../src/campaignNotice', () => ({ claimCampaignNotice: vi.fn(), markCampaignNoticeShown: vi.fn() }))
vi.mock('../src/serverClock', () => ({ serverNow: state.now }))

// A regular edition as maintain_weekend_league creates it (R$50, 1,5× from Saturday 00:00), FDS #9 as
// 0180 configures it (the FdS edição Black: R$100, 2× from the Friday opening) and the pilot edition,
// whose notice names its own Patron deadline. Each one at a moment its multiplier counts.
const regular: WeekendEvent = { id: 'weekend-20261113', starts_at: '2026-11-13T11:00:00Z', ends_at: '2026-11-16T00:00:00Z', patron_cutoff_at: '2026-11-13T11:00:00Z', points_multiplier: 1.5, multiplier_starts_at: '2026-11-14T03:00:00Z', settled_at: null, champion_pix_brl: 50, edition_theme: null }
const black: WeekendEvent = { id: 'weekend-20261127', starts_at: '2026-11-27T11:00:00Z', ends_at: '2026-11-30T00:00:00Z', patron_cutoff_at: '2026-11-27T11:00:00Z', points_multiplier: 2, multiplier_starts_at: '2026-11-27T11:00:00Z', settled_at: null, champion_pix_brl: 100, edition_theme: 'black' }
const pilot: WeekendEvent = { id: 'weekend-001', starts_at: '2026-10-02T18:00:00Z', ends_at: '2026-10-05T00:00:00Z', patron_cutoff_at: '2026-10-03T18:00:00Z', points_multiplier: 1.5, multiplier_starts_at: '2026-10-03T15:00:00Z', settled_at: null }
const EDITIONS = [
  { name: 'regular', event: regular, now: '2026-11-14T15:00:00Z', pix: 50 },
  { name: 'Black', event: black, now: '2026-11-27T11:01:00Z', pix: 100 },
  { name: 'pilot', event: pilot, now: '2026-10-04T12:00:00Z', pix: 50 },
] as const
// The same regular and Black editions under 0193: the member champion gets R$25.
const regularTiers: WeekendEvent = { ...regular, id: 'weekend-20261204', champion_member_pix_brl: 25 }
const blackTiers: WeekendEvent = { ...black, champion_member_pix_brl: 25 }
const TIER_EDITIONS = [
  { name: 'regular, Pix by paid tier', event: regularTiers, now: '2026-11-14T15:00:00Z', pix: 50, memberPix: 25 },
  { name: 'Black, Pix by paid tier', event: blackTiers, now: '2026-11-27T11:01:00Z', pix: 100, memberPix: 25 },
] as const
type Edition = typeof EDITIONS[number] | typeof TIER_EDITIONS[number]
const isBlack = (event: WeekendEvent) => event.edition_theme === 'black'

// Every sentence the prizes use, word for word as the website shows them.
const COPY = {
  pt: {
    tag: '🏆 VALE PRÊMIO',
    membership: 'Um campeão geral: 1 mês de membro.',
    patronPix: (pix: number) => `Patrono dentro do prazo? R$${pix} no Pix.`,
    frame: '+ moldura exclusiva.',
    blackFrame: '+ moldura exclusiva FDS BLACK. Quem jogar ao menos uma sala ganha a moldura FDS BLACK de participante.',
    dates: ['Abertura', 'Fim', 'Prazo para ser Patrono e concorrer ao Pix'],
    headline: 'FdS edição BLACK: pontos em dobro',
    headlinePix: (pix: number) => ` e R$${pix} pro campeão`,
    tierHeadlinePix: (pix: number) => ` e R$${pix} pro campeão Patrono`,
    kicker: 'PARA O CAMPEÃO DO RANKING GERAL',
    pix: (pix: number) => `R$${pix} no Pix`,
    patron: 'Para o campeão geral que já for Patrono na abertura da edição.',
    pilotPatron: 'Para o campeão geral que já for Patrono até sábado, 03/10, às 15h (Brasília).',
    members: 'Ainda não é membro? O prêmio é 1 mês de membro.',
    championFrame: '+ moldura exclusiva de campeão',
    blackChampionFrame: '+ moldura exclusiva FDS BLACK de campeão',
    participantFrame: 'Jogou ao menos uma sala da edição? Ganha a moldura FDS BLACK de participante.',
    finePix: 'Para concorrer ao Pix, é preciso ser Patrono na abertura da edição.',
    fine: 'Horários de Brasília.',
    pilotFinePix: 'Nesta edição, o prazo para ser Patrono e concorrer ao Pix é sábado, 03/10, às 15h (Brasília).',
    pilotFine: 'A fila continua aberta até domingo, 21h.',
    tiers: (pix: number, memberPix: number) => `Campeão Patrono: R$${pix} no Pix · campeão Membro: R$${memberPix}`,
    tierCard: (pix: number, memberPix: number) => `Um campeão geral. Campeão Patrono: R$${pix} no Pix · campeão Membro: R$${memberPix}. Sem Pix? 1 mês de membro. Para o Pix vale o plano que você paga até o prazo. Mês ganho como prêmio da Liga não conta.`,
    tierDeadline: 'Prazo para ser Membro ou Patrono e concorrer ao Pix',
    tierPaid: 'Vale o plano que você paga na abertura da edição. Mês ganho como prêmio da Liga não conta.',
    noPixMembers: 'Sem Pix? O prêmio é 1 mês de membro.',
    tierFinePix: 'Para concorrer ao Pix, é preciso ser Membro ou Patrono na abertura da edição.',
  },
  en: {
    tag: '🏆 WIN PRIZES',
    membership: 'One overall champion: 1 month of membership.',
    patronPix: (pix: number) => `Patron by the deadline? R$${pix} via Pix.`,
    frame: '+ exclusive frame.',
    blackFrame: '+ exclusive FDS BLACK frame. Play at least one room to get the FDS BLACK participant frame.',
    dates: ['Opens', 'Ends', 'Deadline to be a Patron and qualify for Pix'],
    headline: 'Weekend League BLACK edition: double points',
    headlinePix: (pix: number) => ` and R$${pix} for the champion`,
    tierHeadlinePix: (pix: number) => ` and R$${pix} for the Patron champion`,
    kicker: 'FOR THE OVERALL RANKING CHAMPION',
    pix: (pix: number) => `R$${pix} via Pix`,
    patron: 'For the overall champion who is already a Patron when the edition opens.',
    pilotPatron: 'For the overall champion who is already a Patron by Saturday, Oct 3, 3pm Brasília.',
    members: 'Not a member yet? Win 1 month of membership.',
    championFrame: '+ exclusive champion frame',
    blackChampionFrame: '+ exclusive FDS BLACK champion frame',
    participantFrame: 'Played at least one room of the edition? Get the FDS BLACK participant frame.',
    finePix: 'To qualify for Pix, be a Patron when the edition opens.',
    fine: 'Brasília time.',
    pilotFinePix: 'This edition: be a Patron by Saturday, Oct 3, 3pm Brasília to qualify for Pix.',
    pilotFine: 'The queue stays open until Sunday, 9pm Brasília.',
    tiers: (pix: number, memberPix: number) => `Patron champion: R$${pix} via Pix · Member champion: R$${memberPix}`,
    tierCard: (pix: number, memberPix: number) => `One overall champion. Patron champion: R$${pix} via Pix · Member champion: R$${memberPix}. No Pix? 1 month of membership. The Pix goes by the plan you pay for by the deadline. A month won as a League prize does not count.`,
    tierDeadline: 'Deadline to be a Member or Patron and qualify for Pix',
    tierPaid: 'It goes by the plan you pay for when the edition opens. A month won as a League prize does not count.',
    noPixMembers: 'No Pix? Win 1 month of membership.',
    tierFinePix: 'To qualify for Pix, be a Member or Patron when the edition opens.',
  },
  es: {
    tag: '🏆 HAY PREMIO',
    membership: 'Un campeón general: 1 mes de miembro.',
    patronPix: (pix: number) => `¿Patrono dentro del plazo? R$${pix} por Pix.`,
    frame: '+ marco exclusivo.',
    blackFrame: '+ marco exclusivo FDS BLACK. Quien juegue al menos una sala gana el marco FDS BLACK de participante.',
    dates: ['Apertura', 'Fin', 'Plazo para ser Patrono y optar al Pix'],
    headline: 'FdS edición BLACK: puntos dobles',
    headlinePix: (pix: number) => ` y R$${pix} para el campeón`,
    tierHeadlinePix: (pix: number) => ` y R$${pix} para el campeón Patrono`,
    kicker: 'PARA EL CAMPEÓN DEL RANKING GENERAL',
    pix: (pix: number) => `R$${pix} por Pix`,
    patron: 'Para el campeón general que ya sea Patrono al abrir la edición.',
    pilotPatron: 'Para el campeón general que ya sea Patrono hasta el sábado 03/10, 15h de Brasilia.',
    members: '¿Aún no eres miembro? Gana 1 mes de miembro.',
    championFrame: '+ marco exclusivo de campeón',
    blackChampionFrame: '+ marco exclusivo FDS BLACK de campeón',
    participantFrame: '¿Jugaste al menos una sala de la edición? Gana el marco FDS BLACK de participante.',
    finePix: 'Para optar al Pix, debes ser Patrono al abrir la edición.',
    fine: 'Horarios de Brasilia.',
    pilotFinePix: 'En esta edición, debes ser Patrono hasta el sábado 03/10, 15h de Brasilia para optar al Pix.',
    pilotFine: 'La cola sigue abierta hasta el domingo, 21h.',
    tiers: (pix: number, memberPix: number) => `Campeón Patrono: R$${pix} por Pix · campeón Miembro: R$${memberPix}`,
    tierCard: (pix: number, memberPix: number) => `Un campeón general. Campeón Patrono: R$${pix} por Pix · campeón Miembro: R$${memberPix}. ¿Sin Pix? 1 mes de miembro. Para el Pix cuenta el plan que pagas hasta el plazo. Un mes ganado como premio de la Liga no cuenta.`,
    tierDeadline: 'Plazo para ser Miembro o Patrono y optar al Pix',
    tierPaid: 'Cuenta el plan que pagas al abrir la edición. Un mes ganado como premio de la Liga no cuenta.',
    noPixMembers: '¿Sin Pix? Gana 1 mes de miembro.',
    tierFinePix: 'Para optar al Pix, debes ser Miembro o Patrono al abrir la edición.',
  },
} as const
const LANGS = ['pt', 'en', 'es'] as const satisfies readonly Lang[]

// The card's dates, as WeekendLeague.tsx formats them.
function date(lang: Lang, value: string) {
  return new Intl.DateTimeFormat(lang === 'pt' ? 'pt-BR' : lang, { timeZone: 'America/Sao_Paulo', weekday: 'short', hour12: false, hour: '2-digit', minute: '2-digit' }).format(new Date(value))
}

function noPatronMonth(text: string) {
  expect(text).not.toMatch(PATRON_MONTH)
  return text
}

// The card with "Como funciona?" open.
function card(event: WeekendEvent) {
  const { container } = render(<WeekendLeague busy={false} onJoin={vi.fn()} league={{ event, rows: [], error: false, loaded: true, open: true, watchCode: null, rotation: null }} queue={{ loaded: true, error: false, humans: null, capacity: 16, timer: '' }} />)
  fireEvent.click(container.querySelector('button[aria-controls="weekend-rules"]')!)
  const rules = container.querySelector('#weekend-rules')!
  return {
    text: noPatronMonth(container.querySelector('section.weekend-league')!.textContent ?? ''),
    tags: [...container.querySelectorAll('.weekend-league-tags > span')].map(tag => tag.className),
    prizeTag: container.querySelector('.weekend-league-prize-tag')?.textContent ?? null,
    prize: rules.querySelector('.weekend-league-prize')!.textContent,
    dates: rules.querySelector('p:last-of-type')!.textContent,
  }
}

// The notice as the notification center replays it.
function notice(event: WeekendEvent) {
  render(<WeekendLeagueNotice eligible manual event={event} rotation={{ liveDraft: true }} onJoin={vi.fn()} />)
  const dialog = document.querySelector('dialog.weekend-notice')!
  return {
    text: noPatronMonth(dialog.textContent ?? ''),
    headline: dialog.querySelector('.weekend-notice-black-headline')?.textContent ?? null,
    prizes: [...dialog.querySelector('.weekend-notice-prizes')!.children].map(child => [child.tagName, child.textContent]),
    // The headline of the Pix by paid tier: [text, class] of each part.
    tiers: [...dialog.querySelectorAll('.weekend-notice-prizes > strong.weekend-notice-tiers > *')].map(part => [part.textContent, part.className]),
    fine: dialog.querySelector('.weekend-notice-fine')!.textContent,
  }
}

// No champion wins a month of Patrono (0215), in any language, edition or build.
const PATRON_MONTH = /m[eê]s de Patrono|month of Patron/i

function expectNoCashPrize(text: string) {
  expect(text).not.toMatch(/pix/i)
  expect(text).not.toContain('R$')
  for (const tag of ['VALE PRÊMIO', 'WIN PRIZES', 'HAY PREMIO', '🏆']) expect(text).not.toContain(tag)
}

// The prizes block of the notice: the Pix and its condition only on the website. In an edition of the
// Pix by paid tier the website names both amounts and says what counts.
function expectedPrizes(lang: Lang, edition: Edition, native: boolean) {
  const copy = COPY[lang]
  const { event, pix } = edition
  const tiers = !native && 'memberPix' in edition
  return [
    ['P', copy.kicker],
    ...native ? [] : tiers
      ? [['STRONG', copy.tiers(pix, edition.memberPix)], ['P', copy.tierPaid]]
      : [['STRONG', copy.pix(pix)], ['P', event === pilot ? copy.pilotPatron : copy.patron]],
    // No champion wins a month of Patrono (0215): without the Pix, a month of membership.
    ['P', native ? copy.members : copy.noPixMembers],
    ['B', isBlack(event) ? copy.blackChampionFrame : copy.championFrame],
    ...isBlack(event) ? [['P', copy.participantFrame]] : [],
  ]
}

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', '') }
  HTMLDialogElement.prototype.close = function () { this.removeAttribute('open') }
})
afterEach(() => { cleanup(); state.native = false; setLang('pt') })

describe.each(LANGS)('Weekend League prizes inside the store apps (%s)', lang => {
  const copy = COPY[lang]
  beforeEach(() => { state.native = true; setLang(lang) })

  it.each([...EDITIONS, ...TIER_EDITIONS])('the card and its "Como funciona?" keep the membership and frame prizes, without Pix, R$ or the prize tag ($name edition)', edition => {
    const { event } = edition
    state.now.mockReturnValue(Date.parse(edition.now))
    const view = card(event)
    expectNoCashPrize(view.text)
    expect(view.text).not.toMatch(/Apple|Google/)
    expect(view.prizeTag).toBeNull()
    // The edition and multiplier tags stay.
    expect(view.tags).toEqual([...isBlack(event) ? ['weekend-league-black-tag'] : [], 'weekend-league-multiplier-tag'])
    expect(view.prize).toBe(`${copy.membership} ${isBlack(event) ? copy.blackFrame : copy.frame}`)
    expect(view.dates).toBe(`${copy.dates[0]}: ${date(lang, event.starts_at)} · ${copy.dates[1]}: ${date(lang, event.ends_at)} (Brasília)`)
  })

  it('leaves no empty tag row when the edition has no tag left (Friday, before the multiplier)', () => {
    state.now.mockReturnValue(Date.parse('2026-11-13T12:00:00Z'))
    const { container } = render(<WeekendLeague busy={false} onJoin={vi.fn()} league={{ event: regular, rows: [], error: false, loaded: true, open: true, watchCode: null, rotation: null }} queue={{ loaded: true, error: false, humans: null, capacity: 16, timer: '' }} />)
    expect(container.querySelector('.weekend-league-tags')).toBeNull()
    expectNoCashPrize(container.textContent ?? '')
  })

  it.each([...EDITIONS, ...TIER_EDITIONS])('the notice keeps the membership and frame prizes, without Pix, R$ or the Patron deadline ($name edition)', edition => {
    const { event } = edition
    state.now.mockReturnValue(Date.parse(edition.now))
    const view = notice(event)
    expectNoCashPrize(view.text)
    expect(view.text).not.toMatch(/Apple|Google/)
    expect(view.headline).toBe(isBlack(event) ? copy.headline : null)
    expect(view.prizes).toEqual(expectedPrizes(lang, edition, true))
    expect(view.fine).toBe(event === pilot ? copy.pilotFine : copy.fine)
  })
})

describe.each(LANGS)('Weekend League prizes on the website, as before (%s)', lang => {
  const copy = COPY[lang]
  beforeEach(() => { state.native = false; setLang(lang) })

  it.each(EDITIONS)('the card and its "Como funciona?" keep the Pix, its deadline and the prize tag ($name edition)', edition => {
    const { event, pix } = edition
    state.now.mockReturnValue(Date.parse(edition.now))
    const view = card(event)
    expect(view.text).not.toMatch(/Apple|Google/)
    expect(view.prizeTag).toBe(copy.tag)
    expect(view.tags).toEqual([...event === black ? ['weekend-league-black-tag'] : [], 'weekend-league-prize-tag', 'weekend-league-multiplier-tag'])
    expect(view.prize).toBe(`${copy.membership} ${copy.patronPix(pix)} ${event === black ? copy.blackFrame : copy.frame}`)
    expect(view.dates).toBe(`${copy.dates[0]}: ${date(lang, event.starts_at)} · ${copy.dates[1]}: ${date(lang, event.ends_at)} · ${copy.dates[2]}: ${date(lang, event.patron_cutoff_at)} (Brasília)`)
  })

  it('keeps the prize tag alone on Friday, before the multiplier', () => {
    state.now.mockReturnValue(Date.parse('2026-11-13T12:00:00Z'))
    const { container } = render(<WeekendLeague busy={false} onJoin={vi.fn()} league={{ event: regular, rows: [], error: false, loaded: true, open: true, watchCode: null, rotation: null }} queue={{ loaded: true, error: false, humans: null, capacity: 16, timer: '' }} />)
    expect(container.querySelector('.weekend-league-tags')?.textContent).toBe(copy.tag)
  })

  it.each(EDITIONS)('the notice keeps the Pix, its Patron condition and the deadline ($name edition)', edition => {
    const { event, pix } = edition
    state.now.mockReturnValue(Date.parse(edition.now))
    const view = notice(event)
    expect(view.tiers).toEqual([])
    expect(view.text).not.toMatch(/Apple|Google/)
    expect(view.headline).toBe(event === black ? `${copy.headline}${copy.headlinePix(pix)}` : null)
    expect(view.prizes).toEqual(expectedPrizes(lang, edition, false))
    expect(view.fine).toBe(event === pilot ? `${copy.pilotFinePix} ${copy.pilotFine}` : `${copy.finePix} ${copy.fine}`)
  })
})

describe.each(LANGS)('Weekend League Pix by paid tier on the website (%s)', lang => {
  const copy = COPY[lang]
  beforeEach(() => { state.native = false; setLang(lang) })

  it.each(TIER_EDITIONS)('the card and its "Como funciona?" name both Pix, the month of membership without the Pix, what counts and the deadline ($name edition)', edition => {
    const { event, pix, memberPix } = edition
    state.now.mockReturnValue(Date.parse(edition.now))
    const view = card(event)
    expect(view.text).not.toMatch(/Apple|Google/)
    expect(view.prizeTag).toBe(copy.tag)
    expect(view.tags).toEqual([...isBlack(event) ? ['weekend-league-black-tag'] : [], 'weekend-league-prize-tag', 'weekend-league-multiplier-tag'])
    expect(view.prize).toBe(`${copy.tierCard(pix, memberPix)} ${isBlack(event) ? copy.blackFrame : copy.frame}`)
    expect(view.prize).toContain(copy.tiers(pix, memberPix))
    expect(view.prize).not.toContain(copy.patronPix(pix))
    expect(view.dates).toBe(`${copy.dates[0]}: ${date(lang, event.starts_at)} · ${copy.dates[1]}: ${date(lang, event.ends_at)} · ${copy.tierDeadline}: ${date(lang, event.patron_cutoff_at)} (Brasília)`)
  })

  it.each(TIER_EDITIONS)('the notice names both Pix, what counts and the deadline ($name edition)', edition => {
    const { event, pix } = edition
    state.now.mockReturnValue(Date.parse(edition.now))
    const view = notice(event)
    expect(view.text).not.toMatch(/Apple|Google/)
    // The Black headline names the tier its amount goes to: the member champion gets another one.
    expect(view.headline).toBe(isBlack(event) ? `${copy.headline}${copy.tierHeadlinePix(pix)}` : null)
    expect(view.prizes).toEqual(expectedPrizes(lang, edition, false))
    // One tier per line: the separator stays in the text, in a part of its own that the stylesheet hides.
    const [patronTier, memberTier] = copy.tiers(pix, edition.memberPix).split(' · ')
    expect(view.tiers).toEqual([[patronTier, ''], [' · ', 'weekend-notice-tiers-dot'], [memberTier, '']])
    expect(readFileSync(resolve(__dirname, '../src/components/WeekendLeagueNotice.css'), 'utf8')).toMatch(/\.weekend-notice-tiers > span \{ display: block; \}\n\.weekend-notice-tiers > \.weekend-notice-tiers-dot \{ display: none; \}/)
    expect(view.text).not.toContain(copy.patron)
    expect(view.fine).toBe(`${copy.tierFinePix} ${copy.fine}`)
  })

  it('writes the two amounts the server sends, never its own', () => {
    expect(weekendPixPrizes(50, 25)).toBe(copy.tiers(50, 25))
    expect(weekendPixPrizes(100, 50)).toBe(copy.tiers(100, 50))
  })
})

describe('The champion Pix of the edition', () => {
  it('has a member Pix only when the server sends one, and none inside the store apps', () => {
    expect(weekendMemberChampionPix(regularTiers)).toBe(25)
    expect(weekendMemberChampionPix({ ...regularTiers, champion_member_pix_brl: 50 })).toBe(50)
    // An edition that opened before 0193 (null), a server from before it (absent) and a value no
    // edition has: the texts of the Patron-only Pix stay.
    expect(weekendMemberChampionPix({ ...regular, champion_member_pix_brl: null })).toBeNull()
    expect(weekendMemberChampionPix(regular)).toBeNull()
    expect(weekendMemberChampionPix({ ...regular, champion_member_pix_brl: 0 })).toBeNull()
    expect(weekendMemberChampionPix({ ...regular, champion_member_pix_brl: 12.5 })).toBeNull()
    expect(weekendMemberChampionPix(null)).toBeNull()
    state.native = true
    expect(weekendMemberChampionPix(regularTiers)).toBeNull()
    expect(weekendMemberChampionPix(blackTiers)).toBeNull()
  })
  it('is the amount of the edition on the website and none inside the store apps', () => {
    expect(weekendChampionPix(black)).toBe(100)
    expect(weekendChampionPix(regular)).toBe(50)
    state.native = true
    expect(weekendChampionPix(black)).toBeNull()
    expect(weekendChampionPix(regular)).toBeNull()
    expect(weekendChampionPix(null)).toBeNull()
  })
  it('leaves only the points in the Black headline without a Pix, and no headline without a multiplier', () => {
    setLang('pt')
    expect(weekendBlackHeadline(2, 100)).toBe('FdS edição BLACK: pontos em dobro e R$100 pro campeão')
    expect(weekendBlackHeadline(1, 100)).toBe('FdS edição BLACK: R$100 pro campeão')
    expect(weekendBlackHeadline(2, null)).toBe('FdS edição BLACK: pontos em dobro')
    expect(weekendBlackHeadline(1, null)).toBeNull()
    // The store apps of an edition of the Pix by paid tier: no Pix, so no tier either.
    expect(weekendBlackHeadline(2, null, 25)).toBe('FdS edição BLACK: pontos em dobro')
    expect(weekendBlackHeadline(1, null, 25)).toBeNull()
  })
  it.each([
    ['pt', 'FdS edição BLACK: pontos em dobro e R$100 pro campeão Patrono', 'FdS edição BLACK: R$100 pro campeão Patrono', 'FdS edição BLACK: pontos em dobro e R$100 pro campeão'],
    ['en', 'Weekend League BLACK edition: double points and R$100 for the Patron champion', 'Weekend League BLACK edition: R$100 for the Patron champion', 'Weekend League BLACK edition: double points and R$100 for the champion'],
    ['es', 'FdS edición BLACK: puntos dobles y R$100 para el campeón Patrono', 'FdS edición BLACK: R$100 para el campeón Patrono', 'FdS edición BLACK: puntos dobles y R$100 para el campeón'],
  ] as const)('names the Patron champion in the Black headline of an edition of the Pix by paid tier (%s)', (lang, boosted, plain, patronOnly) => {
    setLang(lang)
    expect(weekendBlackHeadline(2, 100, 25)).toBe(boosted)
    expect(weekendBlackHeadline(1, 100, 25)).toBe(plain)
    // An edition of the Patron-only Pix (no member Pix) keeps the headline it had.
    expect(weekendBlackHeadline(2, 100, null)).toBe(patronOnly)
    expect(weekendBlackHeadline(2, 100)).toBe(patronOnly)
  })
})
