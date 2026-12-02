// @vitest-environment jsdom
//
// The Libertadores under the new rule of the cups (owner's decision, 19/11/2026):
// - solo play: a member cup from the start of season 7 (engine v8, 2026-11-30 03:00 UTC), for good.
//   The rule is libertadoresIsMemberCup (tests/entitlements.test.ts covers its dates);
// - rooms: a member creates one in every season, season 7 included (owner's decision, 30/11/2026;
//   the launch lock of season 7 asked for a Patrono until then). tests/multiplayer-create-lock.test.ts
//   and tests/multiplayer-room-behavior.test.ts cover the table and the server.
//
// Here: what the Home shows and does on each side of the start, the surface every lock sends
// (`solo_libertadores`, the `source` of the click in membership_cta_events), and the texts that
// sell the two tiers, which follow the dates in pt, en and es.
import './dom-setup'
import { fireEvent, render, within } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { closeSeason7, openSeason7, SEASON_7_DAY, SEASON_7_EVE, SEASON_8_DAY, setCreateLockClock } from './season7'

const native = vi.hoisted(() => ({ app: false, version: null as string | null }))
vi.mock('../src/native', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/native')>(),
  isNativeApp: () => native.app,
  nativePlatform: () => (native.app ? 'ios' : 'web'),
}))
vi.mock('../src/nativeBinary', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/nativeBinary')>(),
  nativeBinaryVersion: () => native.version,
}))
vi.mock('../src/components/PaperInsert', () => ({ PaperInsert: () => null }))

import { AuthCtx, type AuthValue } from '../src/authContext'
import { MultiplayerCard } from '../src/components/home/MultiplayerCard'
import { competitionAccess } from '../src/entitlements'
import { LANGS, setLang, type Lang } from '../src/i18n'
import {
  memberCupsRuleIsOn,
  memberRoomCompetitionsShortText,
  memberRoomCompetitionsText,
  patronLaunchRoomsText,
  SOLO_LIBERTADORES_UPSELL_SURFACE,
  soloMemberCupNames,
} from '../src/membershipCompetitions'
import {
  memberOfferOpens,
  multiplayerCompetitionUpsellSurface,
  OFFER_GAINS,
  offerHeadlineSize,
  offerVariantFor,
  soloCompetitionUpsellSurface,
} from '../src/membershipCopy'
import { memberComparison, memberHighlights, memberPerks, patronPerks } from '../src/membershipPerks'
import { saveMenuPrefs } from '../src/persistence'
import { Home } from '../src/screens/Home'
import { everySoloCompetition } from '../src/soloCompetitions'
import { STORE_VERSION_OF_ENGINE_V8_LEAGUES } from '../supabase/functions/_shared/competitionLaunch'

// The three moments of the rule. The solo rule follows the start of engine v8, which the tests move
// with openSeason7 / closeSeason7; the rooms follow the season calendar, read at the lock clock.
const MOMENTS = {
  /** Season 6: the Libertadores is free in solo play and a member creates its rooms. */
  eve: async () => { await closeSeason7(); await setCreateLockClock(SEASON_7_EVE) },
  /** Season 7: a member cup in solo play, and a member creates its rooms, as before. */
  season7: async () => { await openSeason7(); await setCreateLockClock(SEASON_7_DAY) },
  /** Season 8 on: the same for the Libertadores; the launch locks of season 7 have ended. */
  season8: async () => { await openSeason7(); await setCreateLockClock(SEASON_8_DAY) },
}

const FREE_SURFACE = { paid: false, onMembershipPage: false }

function auth(overrides: Partial<AuthValue> = {}): AuthValue {
  return {
    ready: true, paidResolved: true, session: null, userId: null, email: null, isRegistered: false, paid: false,
    renewsAt: null, provider: null, subscriptionActive: false, displayName: null, displayNameChangedAt: null,
    cloudEnabled: false,
    wakeAuth: () => {},
    signInWithEmail: async () => ({ ok: false }),
    verifyEmailCode: async () => ({ ok: false }),
    signInWithGoogle: async () => ({ ok: false }),
    signInWithApple: async () => ({ ok: false }),
    signOut: async () => {},
    deleteAccount: async () => ({ ok: false }),
    refreshProfile: async () => false,
    updateDisplayName: async () => ({ ok: false }),
    ...overrides,
  } as AuthValue
}

const member = () => auth({ userId: 'member', email: 'member@test.local', isRegistered: true, paid: true, displayName: 'Member' })

function renderHome(value: AuthValue) {
  const handlers = { onStart: vi.fn(), onUpsell: vi.fn(), onMultiplayer: vi.fn() }
  const view = render(createElement(AuthCtx.Provider, { value }, createElement(Home, {
    onStart: handlers.onStart,
    onContinue: () => {},
    onTrophies: () => {},
    onMultiplayer: handlers.onMultiplayer,
    onUpsell: handlers.onUpsell,
  })))
  const card = (id: string) => {
    const button = view.container.querySelector<HTMLButtonElement>(`[data-competition="${id}"]`)
    if (!button) throw new Error(`competition card ${id} not rendered`)
    return button
  }
  const sheet = () => view.queryByRole('dialog', { name: /Ficha da campanha/i })
  return { view, card, sheet, ...handlers }
}

/** The Home of a device whose last choice was the Libertadores. */
function rememberLibertadores(userId: string | null = null) {
  saveMenuPrefs({
    league: 'libertadores', modeByLeague: { libertadores: 'libertadores' }, formationId: '4-3-3', style: 'balanced',
    teamName: '', encyclopedia: false, manager: false, stars: false,
  }, userId)
}

let gtag: ReturnType<typeof vi.fn>
const ctaSurfaces = () => gtag.mock.calls.filter(([, name]) => name === 'membership_cta_clicked').map(([, , payload]) => payload.surface)

beforeEach(async () => {
  localStorage.clear()
  history.replaceState(null, '', '/')
  setLang('pt')
  native.app = false
  native.version = null
  gtag = vi.fn()
  ;(window as unknown as { gtag: unknown }).gtag = gtag
  await MOMENTS.season7()
})

afterEach(async () => {
  delete (window as unknown as { gtag?: unknown }).gtag
  await setCreateLockClock(null)
})

describe('the Libertadores card of the Home', () => {
  it('is a member card for a free player from the start of season 7: the click opens the offer under its own surface', () => {
    const home = renderHome(auth())
    const card = home.card('libertadores')
    expect(within(card).getByText('MEMBRO')).toBeTruthy()
    expect(card.className).toContain('is-member-competition')
    // The lock is a call, not a dead card.
    expect(card.disabled).toBe(false)

    fireEvent.click(card)
    expect(home.onUpsell.mock.calls).toEqual([[SOLO_LIBERTADORES_UPSELL_SURFACE]])
    // The click is logged with the surface: analytics writes it as `source` in membership_cta_events.
    expect(ctaSurfaces()).toEqual(['solo_libertadores'])
    // Nothing was selected: no campaign sheet, no start.
    expect(home.sheet()).toBeNull()
    expect(home.onStart).not.toHaveBeenCalled()
  })

  it('keeps the other member cards on the surface they had, and the free cards free', () => {
    const home = renderHome(auth())
    for (const id of ['eurocopa', 'sul-americana', 'temporada-brasileira', 'temporada-inglesa']) fireEvent.click(home.card(id))
    expect(home.onUpsell.mock.calls.map(([surface]) => surface)).toEqual(Array(4).fill('home_locked_mode'))
    for (const id of ['brasileirao', 'champions-league', 'copa-do-mundo', 'copa-do-brasil', 'bundesliga', 'mls']) {
      expect(within(home.card(id)).queryByText('MEMBRO'), id).toBeNull()
    }
  })

  it('shows no lock to a member, who picks the Libertadores as before', () => {
    const home = renderHome(member())
    const card = home.card('libertadores')
    expect(within(card).queryByText('MEMBRO')).toBeNull()
    fireEvent.click(card)
    expect(home.onUpsell).not.toHaveBeenCalled()
    expect(home.sheet()).toBeTruthy()
  })

  it('is a free card until the start of season 7: a free player picks it and starts the campaign', async () => {
    await MOMENTS.eve()
    const home = renderHome(auth())
    const card = home.card('libertadores')
    expect(within(card).queryByText('MEMBRO')).toBeNull()
    fireEvent.click(card)
    expect(home.onUpsell).not.toHaveBeenCalled()
    const sheet = home.sheet()
    expect(sheet).toBeTruthy()
    fireEvent.click(within(sheet!).getByRole('button', { name: /ROLAR O SORTEIO/ }))
    expect(home.onStart).toHaveBeenCalledTimes(1)
    expect(home.onStart.mock.calls[0][0]).toMatchObject({ league: 'libertadores', mode: 'libertadores' })
    expect(ctaSurfaces()).toEqual([])
  })

  it('keeps a remembered Libertadores selected with its lock: the start button opens the offer, never a campaign', () => {
    rememberLibertadores()
    const home = renderHome(auth())
    expect(home.card('libertadores').className).toContain('is-selected')
    fireEvent.click(home.view.container.querySelector<HTMLButtonElement>('.home-campaign-start')!)
    expect(home.onStart).not.toHaveBeenCalled()
    expect(home.onUpsell.mock.calls).toEqual([[SOLO_LIBERTADORES_UPSELL_SURFACE]])
    expect(ctaSurfaces()).toEqual(['solo_libertadores'])
  })

  it('keeps the link of the landing pages on the locked card, so the offer is one click away', () => {
    history.replaceState(null, '', '/?play=libertadores')
    const home = renderHome(auth())
    expect(home.card('libertadores').className).toContain('is-selected')
    expect(within(home.card('libertadores')).getByText('MEMBRO')).toBeTruthy()
  })
})

describe('the Libertadores chip of the Multiplayer card of the Home', () => {
  function renderCard(paid: boolean) {
    const onMultiplayer = vi.fn()
    const onUpsell = vi.fn()
    const view = render(createElement(MultiplayerCard, { paid, onMultiplayer, onUpsell }))
    const chip = view.container.querySelector<HTMLButtonElement>('[data-multiplayer-chip="libertadores"]')!
    return { chip, onMultiplayer, onUpsell, view }
  }

  it('sends a free player to the member offer at every moment, season 7 included', async () => {
    for (const moment of Object.values(MOMENTS)) {
      await moment()
      const card = renderCard(false)
      expect(card.chip.textContent).toContain('vantagem de membro')
      // The ★ of a member perk, as the Champions beside it; no PATRONO badge.
      expect(card.chip.querySelector('[aria-hidden="true"]')?.textContent).toBe('★ ')
      expect(card.chip.querySelector('.member-badge')).toBeNull()
      fireEvent.click(card.chip)
      expect(card.onUpsell.mock.calls).toEqual([['multiplayer_libertadores']])
      expect(memberOfferOpens('multiplayer_libertadores', FREE_SURFACE)).toBe(true)
      card.view.unmount()
    }
  })

  it('marks it as a member perk in season 7 in the three languages, as the Champions beside it: no PATRONO badge', () => {
    for (const lang of LANGS) {
      setLang(lang)
      const card = renderCard(false)
      const perk = { pt: 'vantagem de membro', en: 'member perk', es: 'ventaja de miembro' }[lang]
      expect(card.chip.textContent).toContain(perk)
      expect(card.chip.textContent).not.toMatch(/Patrono|Patron/)
      expect(card.chip.querySelector('.member-badge')).toBeNull()
      expect(card.chip.querySelector('[aria-hidden="true"]')?.textContent).toBe('★ ')
      expect(within(card.view.container).getByRole('button', { name: new RegExp(`^Libertadores\\s*· ${perk}$`) })).toBe(card.chip)
      fireEvent.click(card.chip)
      // The in-place member offer, which sells what creates the room.
      expect(card.onUpsell.mock.calls).toEqual([['multiplayer_libertadores']])
      expect(memberOfferOpens('multiplayer_libertadores', FREE_SURFACE)).toBe(true)
      // No chip of the card is a Patrono room.
      expect(card.view.container.querySelector('.h1a-multi-patron-mark')).toBeNull()
      card.view.unmount()
    }
  })

  it('takes a member to the lobby at every moment, to create the room', async () => {
    for (const moment of Object.values(MOMENTS)) {
      await moment()
      const card = renderCard(true)
      // No mark at all: neither the ★ nor the PATRONO badge.
      expect(card.chip.textContent).toBe('Libertadores')
      expect(card.chip.querySelector('.member-badge')).toBeNull()
      fireEvent.click(card.chip)
      expect(card.onMultiplayer).toHaveBeenCalledTimes(1)
      expect(card.onUpsell).not.toHaveBeenCalled()
      card.view.unmount()
    }
  })
})

describe('the surface and the offer of the solo lock', () => {
  it('gives the Libertadores its own surface and leaves every other solo competition on the shared one', () => {
    expect(SOLO_LIBERTADORES_UPSELL_SURFACE).toBe('solo_libertadores')
    for (const entry of everySoloCompetition()) {
      expect(soloCompetitionUpsellSurface(entry.league, entry.mode), entry.id)
        .toBe(entry.id === 'libertadores' ? 'solo_libertadores' : 'home_locked_mode')
    }
    // The room surface of the Libertadores is another one, as before.
    expect(multiplayerCompetitionUpsellSurface('libertadores')).toBe('multiplayer_libertadores')
  })

  it('opens the in-place member offer for a free player, and the page for a member', () => {
    expect(memberOfferOpens('solo_libertadores', FREE_SURFACE)).toBe(true)
    expect(memberOfferOpens('solo_libertadores', { paid: true, onMembershipPage: false })).toBe(false)
    expect(memberOfferOpens('solo_libertadores', { paid: false, onMembershipPage: true })).toBe(false)
  })

  it.each([
    ['pt', 'Libertadores, Copa Sul-Americana e Eurocopa', 'liberadas pra jogar sozinho.', 'As copas de Membro, do sorteio à final.'],
    ['en', 'Libertadores, Copa Sudamericana and UEFA Euro', 'unlocked for solo play.', 'The member cups, from the draft to the final.'],
    ['es', 'Libertadores, Copa Sudamericana y Eurocopa', 'liberadas para jugar solo.', 'Las copas de Miembro, del sorteo a la final.'],
  ] as const)('names the member cups in the offer in %s', (lang, headline, accent, sub) => {
    setLang(lang)
    const offer = offerVariantFor('solo_libertadores')
    expect(offer.key).toBe('member_cups')
    expect(offer.headline).toBe(headline)
    expect(offer.accent).toBe(accent)
    expect(offer.sub.startsWith(sub)).toBe(true)
    // Shown in the store apps too: no price and no payment method.
    expect(`${offer.headline} ${offer.accent} ${offer.sub}`).not.toMatch(/PIX|R\$|US\$|\$|€|cart[aã]o|card|tarjeta/i)
    expect(offerHeadlineSize(offer)).toBe('m')
  })

  it('lists three rows of the comparison table under the offer, the row of the solo cups first', () => {
    const rows = memberComparison()
    const gains = OFFER_GAINS.member_cups.map((id) => rows.find((row) => row.id === id))
    expect(gains.map((row) => row?.id)).toEqual(['cups', 'seasons', 'ads'])
  })
})

describe('the texts that sell the tiers follow the dates', () => {
  const ROOMS_WITH = {
    pt: 'Champions, Libertadores, Euro, Mundial de Clubes e Copa América',
    en: 'Champions, Libertadores, Euro, Club World Cup and Copa América',
    es: 'Champions, Libertadores, Euro, Mundial de Clubes y Copa América',
  }
  const EVERY_ROOM = { pt: 'Todas as competições nas salas', en: 'Every competition in your rooms', es: 'Todas las competiciones en las salas' }
  const MORE_ROOMS = { pt: 'Mais competições nas salas', en: 'More competitions in your rooms', es: 'Más competiciones en las salas' }
  const row = (id: string) => memberComparison().find((entry) => entry.id === id)
  const perk = (list: { id: string; text: string }[], id: string) => list.find((entry) => entry.id === id)?.text

  it('season 6: the Libertadores is free in solo play and a member room, as it was', async () => {
    await MOMENTS.eve()
    expect(memberCupsRuleIsOn()).toBe(false)
    for (const lang of LANGS) {
      setLang(lang)
      // The table and the lists are the ones of before this rule.
      expect(memberComparison().map((entry) => entry.id)).toEqual(['daily', 'arena', 'rooms', 'competitions', 'seasons', 'draft', 'profile', 'ads'])
      expect(row('competitions')?.member).toBe('+ Champions, Libertadores…')
      expect(memberPerks().map((entry) => entry.id)).toEqual(['reroll', 'ads', 'daily', 'frames', 'themes', 'competitions', 'rooms'])
      expect(perk(patronPerks(), 'launch-rooms')).toBeUndefined()
      expect(memberHighlights().find((entry) => entry.id === 'competitions')?.detail).toBe(`${ROOMS_WITH[lang]}.`)
      expect(offerVariantFor('multiplayer_libertadores').headline).toBe(ROOMS_WITH[lang])
      expect(memberRoomCompetitionsText()).toBe(ROOMS_WITH[lang])
      expect(memberHighlights().find((entry) => entry.id === 'competitions')?.title).toBe(EVERY_ROOM[lang])
      // Nothing of season 7 is open yet: no room for a Patrono to create.
      expect(patronLaunchRoomsText()).toBe('')
    }
  })

  it.each([
    ['pt', {
      cups: ['Copas pra jogar sozinho', 'Copa do Mundo, Champions League, Copa do Brasil…', '+ Libertadores, Copa Sul-Americana, Eurocopa'],
      memberPerk: 'Libertadores, Copa Sul-Americana e Eurocopa pra jogar sozinho',
      patronPerk: 'Criar salas nesta temporada: Copa Sul-Americana e as 6 ligas novas',
    }],
    ['en', {
      cups: ['Solo cups', 'World Cup, Champions League, Copa do Brasil…', '+ Libertadores, Copa Sudamericana, UEFA Euro'],
      memberPerk: 'Libertadores, Copa Sudamericana and UEFA Euro in solo play',
      patronPerk: "Host this season's rooms: Copa Sudamericana and the 6 new leagues",
    }],
    ['es', {
      cups: ['Copas para jugar solo', 'Copa del Mundo, Champions League, Copa do Brasil…', '+ Libertadores, Copa Sudamericana, Eurocopa'],
      memberPerk: 'Libertadores, Copa Sudamericana y Eurocopa para jugar solo',
      patronPerk: 'Crear salas esta temporada: Copa Sudamericana y las 6 ligas nuevas',
    }],
  ] as const)('season 7 in %s: a member cup in solo play, and a room a member creates', (lang, expected) => {
    setLang(lang)
    expect(memberCupsRuleIsOn()).toBe(true)

    // The comparison table gains the row of the solo cups, after the rooms.
    expect(memberComparison().map((entry) => entry.id)).toEqual(['daily', 'arena', 'rooms', 'competitions', 'cups', 'seasons', 'draft', 'profile', 'ads'])
    const cups = row('cups')!
    expect([cups.feature, cups.free, cups.member]).toEqual(expected.cups)
    // The membership promises the Libertadores room: in the table, the page and the offer.
    expect(row('competitions')?.member).toBe('+ Champions, Libertadores…')
    expect(memberRoomCompetitionsShortText()).toBe('+ Champions, Libertadores…')
    expect(memberRoomCompetitionsText()).toBe(ROOMS_WITH[lang as Lang])
    expect(memberHighlights().find((entry) => entry.id === 'competitions')?.detail).toBe(`${ROOMS_WITH[lang as Lang]}.`)
    // "Every competition" would not be true while some rooms are the Patrono's: the Copa
    // Sudamericana and the six leagues, until season 8.
    expect(memberHighlights().find((entry) => entry.id === 'competitions')?.title).toBe(MORE_ROOMS[lang as Lang])
    for (const surface of ['multiplayer_champions', 'multiplayer_libertadores', 'multiplayer_euro']) {
      expect(offerVariantFor(surface).headline, surface).toBe(ROOMS_WITH[lang as Lang])
    }

    // The Member list gains the solo cups; the Patrono list gains the rooms of the season, last,
    // without the Libertadores: its room is not a Patrono perk.
    expect(perk(memberPerks(), 'cups')).toBe(expected.memberPerk)
    expect(memberPerks().map((entry) => entry.id)).toEqual(['reroll', 'ads', 'daily', 'frames', 'themes', 'competitions', 'cups', 'rooms'])
    expect(perk(patronPerks(), 'launch-rooms')).toBe(expected.patronPerk)
    expect(perk(patronPerks(), 'launch-rooms')).not.toContain('Libertadores')
    expect(patronLaunchRoomsText()).not.toContain('Libertadores')
    expect(patronPerks().at(-1)?.id).toBe('launch-rooms')
  })

  it('season 8 on: still a member cup in solo play and a member room, and no room is left to the Patrono', async () => {
    await MOMENTS.season8()
    expect(memberCupsRuleIsOn()).toBe(true)
    for (const lang of LANGS) {
      setLang(lang)
      expect(row('cups')?.member).toContain('Libertadores')
      expect(perk(memberPerks(), 'cups')).toContain('Libertadores')
      expect(row('competitions')?.member).toBe('+ Champions, Libertadores…')
      expect(memberHighlights().find((entry) => entry.id === 'competitions')?.detail).toBe(`${ROOMS_WITH[lang]}.`)
      expect(memberHighlights().find((entry) => entry.id === 'competitions')?.title).toBe(EVERY_ROOM[lang])
      expect(offerVariantFor('multiplayer_libertadores').headline).toBe(ROOMS_WITH[lang])
      // Every lock of season 7 has ended: the Patrono list has no room line.
      expect(perk(patronPerks(), 'launch-rooms')).toBeUndefined()
      expect(patronLaunchRoomsText()).toBe('')
    }
  })

  it('takes the member cups from the rule and from the cards of the Home, never from a list of its own', () => {
    const cards = everySoloCompetition()
    const now = Date.now()
    const expected = cards
      .filter((entry) => entry.mode !== 'season' && competitionAccess(entry.league, entry.mode, false, now).requiresMembership)
      .map((entry) => entry.name)
    expect(soloMemberCupNames()).toEqual(expected)
    expect(expected).toEqual(['Libertadores', 'Copa Sul-Americana', 'Eurocopa'])
    // The free cell of the row names cups a free player does start.
    for (const [league, mode] of [['selecoes', 'worldcup'], ['champions', 'champions'], ['brasileirao', 'copadobrasil']] as const) {
      expect(competitionAccess(league, mode, false, now).canEnter, league).toBe(true)
    }
  })

  it('names only what this client offers: a store app older than the season 7 binary has no Copa Sudamericana and no new league', () => {
    native.app = true
    native.version = '1.0.2'
    expect(soloMemberCupNames()).toEqual(['Libertadores', 'Eurocopa'])
    expect(offerVariantFor('solo_libertadores').headline).toBe('Libertadores e Eurocopa')
    // None of the rooms only a Patrono creates is open in that app: the Patrono list has no room
    // line, and every room it offers a member is one the member creates.
    expect(patronLaunchRoomsText()).toBe('')
    expect(patronPerks().find((entry) => entry.id === 'launch-rooms')).toBeUndefined()
    expect(memberHighlights().find((entry) => entry.id === 'competitions')?.title).toBe('Todas as competições nas salas')
    // The binary that declares them names them all.
    native.version = STORE_VERSION_OF_ENGINE_V8_LEAGUES
    expect(soloMemberCupNames()).toEqual(['Libertadores', 'Copa Sul-Americana', 'Eurocopa'])
    expect(patronLaunchRoomsText()).toBe('Copa Sul-Americana e as 6 ligas novas')
  })
})
