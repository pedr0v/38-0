// @vitest-environment jsdom
//
// The /multi lobby (Salas tab) under the native competition names of NATIVE_COMPETITION_NAMES.md.
// The competition picker (div.mpl-comps > button.mpl-comp) once returned plain literals for five
// cards, so the app showed Brasileirão, Premier League, Champions, Libertadores and Copa América.
// Each mode boots its own module graph the way main.tsx does: the build flag, then
// src/nativeCompetitionBranding, then the screen.
import './dom-setup'
import { cleanup, fireEvent, render, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SEASON_7_EVE, openSeason7, setCreateLockClock } from './season7'
import type { AuthValue } from '../src/authContext'
import type { MultiplayerCompetition, MultiplayerRoomSummary } from '../src/multiplayer'
import type { MultiplayerOwnRoom } from '../src/multiplayerClient'
import { officialNames } from './native-competition-oracle'

type Lang = 'pt' | 'en' | 'es'
const LANGS: Lang[] = ['pt', 'en', 'es']

const lobby = vi.hoisted(() => ({
  request: vi.fn(),
  ownRooms: [] as MultiplayerOwnRoom[],
}))

vi.mock('../src/lib/supabase', () => ({ getSupabase: vi.fn(async () => null) }))
vi.mock('../src/multiplayerClient', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/multiplayerClient')>()),
  multiplayerRequest: lobby.request,
  fetchMyMultiplayerRooms: vi.fn(async () => ({ ok: true, rooms: lobby.ownRooms })),
}))

// Card text and accessible name of each card, in the order of the picker.
const NATIVE_PICKER: Record<Lang, [string, string][]> = {
  pt: [
    ['Copa das Seleções', 'Copa das Seleções'],
    ['Liga Brasileira', 'Liga Brasileira'],
    ['Liga Inglesa', 'Liga Inglesa'],
    ['Liga Alemã', 'Liga Alemã'],
    ['Liga Italiana', 'Liga Italiana'],
    ['Liga Francesa', 'Liga Francesa'],
    ['Liga Mexicana', 'Liga Mexicana'],
    ['Campeonato Argentino', 'Campeonato Argentino'],
    ['Liga Norte-Americana', 'Liga Norte-Americana'],
    ['Liga Continental', 'Liga Continental'],
    ['Copa Continental', 'Copa Continental'],
    ['Taça Continental', 'Taça Continental'],
    ['Copa Europeia', 'Copa Europeia'],
    ['Copa Global de Clubes', 'Copa Global de Clubes'],
    ['Copa das Américas', 'Copa das Américas'],
  ],
  en: [
    ['Nations Cup', 'Nations Cup'],
    ['Brazilian League', 'Brazilian League'],
    ['English League', 'English League'],
    ['German League', 'German League'],
    ['Italian League', 'Italian League'],
    ['French League', 'French League'],
    ['Mexican League', 'Mexican League'],
    ['Argentine League', 'Argentine League'],
    ['North American League', 'North American League'],
    ['Continental League', 'Continental League'],
    ['Continental Cup', 'Continental Cup'],
    ['Continental Trophy', 'Continental Trophy'],
    ['European Nations Cup', 'European Nations Cup'],
    ['Global Club Cup', 'Global Club Cup'],
    ['Americas Nations Cup', 'Americas Nations Cup'],
  ],
  es: [
    ['Copa de Selecciones', 'Copa de Selecciones'],
    ['Liga Brasileña', 'Liga Brasileña'],
    ['Liga Inglesa', 'Liga Inglesa'],
    ['Liga Alemana', 'Liga Alemana'],
    ['Liga Italiana', 'Liga Italiana'],
    ['Liga Francesa', 'Liga Francesa'],
    ['Liga Mexicana', 'Liga Mexicana'],
    ['Campeonato Argentino', 'Campeonato Argentino'],
    ['Liga Norteamericana', 'Liga Norteamericana'],
    ['Liga Continental', 'Liga Continental'],
    ['Copa Continental', 'Copa Continental'],
    ['Trofeo Continental', 'Trofeo Continental'],
    ['Copa Europea', 'Copa Europea'],
    ['Copa Global de Clubes', 'Copa Global de Clubes'],
    ['Copa de las Américas', 'Copa de las Américas'],
  ],
}

const WEB_PICKER: Record<Lang, [string, string][]> = {
  pt: [
    ['Copa do Mundo', 'Copa do Mundo'],
    ['Brasileirão', 'Brasileirão'],
    ['Premier League', 'Premier League'],
    ['Bundesliga', 'Bundesliga'],
    ['Serie A', 'Serie A'],
    ['Ligue 1', 'Ligue 1'],
    ['Liga MX', 'Liga MX'],
    ['Campeonato Argentino', 'Campeonato Argentino'],
    ['MLS', 'MLS'],
    ['Champions', 'Champions League'],
    ['Libertadores', 'Copa Libertadores'],
    ['Sul-Americana', 'Copa Sul-Americana'],
    ['Eurocopa', 'Eurocopa'],
    ['Mundial de Clubes', 'Mundial de Clubes'],
    ['Copa América', 'Copa América'],
  ],
  en: [
    ['World Cup', 'World Cup'],
    ['Brasileirão', 'Brasileirão'],
    ['Premier League', 'Premier League'],
    ['Bundesliga', 'Bundesliga'],
    ['Serie A', 'Serie A'],
    ['Ligue 1', 'Ligue 1'],
    ['Liga MX', 'Liga MX'],
    ['Argentine League', 'Argentine League'],
    ['MLS', 'MLS'],
    ['Champions', 'Champions League'],
    ['Libertadores', 'Copa Libertadores'],
    ['Sudamericana', 'Copa Sudamericana'],
    ['Euro', 'UEFA Euro'],
    ['Club World Cup', 'Club World Cup'],
    ['Copa América', 'Copa América'],
  ],
  es: [
    ['Copa del Mundo', 'Copa del Mundo'],
    ['Brasileirão', 'Brasileirão'],
    ['Premier League', 'Premier League'],
    ['Bundesliga', 'Bundesliga'],
    ['Serie A', 'Serie A'],
    ['Ligue 1', 'Ligue 1'],
    ['Liga MX', 'Liga MX'],
    ['Campeonato Argentino', 'Campeonato Argentino'],
    ['MLS', 'MLS'],
    ['Champions', 'Champions League'],
    ['Libertadores', 'Copa Libertadores'],
    ['Sudamericana', 'Copa Sudamericana'],
    ['Eurocopa', 'Eurocopa'],
    ['Mundial de Clubes', 'Mundial de Clubes'],
    ['Copa América', 'Copa América'],
  ],
}

// A free account hears the member perk after the name of the cards only members create, and the
// Patrono perk after the six leagues and the Copa Sudamericana, which only a Patrono creates.
const CARD_PERKS: ('member' | 'patron' | null)[] = [null, null, null, 'patron', 'patron', 'patron', 'patron', 'patron', 'patron', 'member', 'member', 'patron', 'member', 'member', 'member']
const PERK: Record<'member' | 'patron', Record<Lang, string>> = {
  member: { pt: 'vantagem de membro', en: 'member perk', es: 'ventaja de miembro' },
  patron: { pt: 'vantagem de Patrono', en: 'Patron perk', es: 'ventaja de Patrono' },
}

// The accessible name of a card for a member who is not a Patrono.
const memberName = (name: string, index: number, lang: Lang) => (CARD_PERKS[index] === 'patron' ? `${name} · ${PERK.patron[lang]}` : name)

type LobbyApp = Awaited<ReturnType<typeof bootApp>>

async function bootApp(native: boolean) {
  vi.resetModules()
  vi.stubEnv('VITE_NATIVE_APP', native ? '1' : '')
  // The season 7 competitions are open in this file (tests/season7.ts); the fresh modules ask again.
  await openSeason7()
  // The lock on the creation of a room is read on the eve of season 7, whatever the day the suite runs.
  await setCreateLockClock(SEASON_7_EVE)
  await import('../src/nativeCompetitionBranding')
  const [{ Multiplayer }, { AuthCtx }, { setLang }, { isNativeExperience }, { MULTIPLAYER_ROOM_SIZES }] = await Promise.all([
    import('../src/screens/Multiplayer'),
    import('../src/authContext'),
    import('../src/i18n'),
    import('../src/native'),
    import('../src/multiplayer'),
  ])
  expect(isNativeExperience()).toBe(native)
  return { Multiplayer, AuthCtx, setLang, roomSizes: MULTIPLAYER_ROOM_SIZES }
}

function authValue(paid: boolean): AuthValue {
  return {
    ready: true,
    paidResolved: true,
    session: null,
    userId: 'user-1',
    email: 'player@test.local',
    isRegistered: true,
    paid,
    renewsAt: null,
    patron: false,
    lifetimeMember: false,
    lifetimePatron: false,
    provider: null,
    subscriptionActive: paid,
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
    refreshProfile: async () => paid,
    updateDisplayName: async () => ({ ok: false }),
    setFavoriteClub: async () => ({ ok: false }),
  }
}

// One public room of every competition, open and in progress, and one own room of each.
function serveLobby(app: LobbyApp) {
  const competitions = Object.keys(app.roomSizes) as MultiplayerCompetition[]
  const now = new Date().toISOString()
  const boardRoom = (competition: MultiplayerCompetition, index: number, status: 'lobby' | 'live') => ({
    room: {
      id: `room-${status}-${competition}`,
      code: `${status === 'lobby' ? 'OP' : 'LV'}${String(index).padStart(4, '0')}`,
      visibility: 'public',
      competition,
      capacity: app.roomSizes[competition][0],
      status,
      settings: { lobbyReadyAt: null },
      updated_at: now,
    },
    humanCount: 2,
    onlineHumans: 2,
    confirmedHumans: 0,
    cpuCount: 0,
    hostName: `Host ${index + 1}`,
    hostIsMember: index % 2 === 0,
  }) as MultiplayerRoomSummary
  lobby.ownRooms = competitions.map((competition, index) => ({
    code: `MY${String(index).padStart(4, '0')}`,
    competition,
    capacity: app.roomSizes[competition][0],
    status: index % 2 ? 'drafting' : 'lobby',
    role: index % 2 ? 'guest' : 'host',
    playerId: `seat-${index}`,
    updatedAt: now,
  }))
  lobby.request.mockReset().mockImplementation(async (action: string) => {
    if (action === 'list_public') {
      return {
        ok: true,
        rooms: competitions.map((competition, index) => boardRoom(competition, index, 'lobby')),
        activeRooms: competitions.map((competition, index) => boardRoom(competition, index, 'live')),
      }
    }
    if (action === 'weekend_status') {
      return {
        ok: true,
        event: { id: 'weekend-001', starts_at: '2026-10-02T18:00:00Z', ends_at: '2099-10-05T00:00:00Z', patron_cutoff_at: '2026-10-03T18:00:00Z', points_multiplier: 1.5, multiplier_starts_at: '2026-10-02T18:00:00Z', settled_at: null },
        ranking: [],
      }
    }
    return { ok: false, error: 'test-stop' }
  })
}

async function renderLobby(app: LobbyApp, lang: Lang, paid: boolean) {
  localStorage.clear()
  app.setLang(lang)
  serveLobby(app)
  const view = render(
    <app.AuthCtx.Provider value={authValue(paid)}>
      <app.Multiplayer initialCode={null} onBack={() => {}} onSignIn={() => {}} />
    </app.AuthCtx.Provider>,
  )
  await waitFor(() => {
    expect(view.container.querySelector('div.mpl-comps')).toBeTruthy()
    expect(view.container.querySelector('.mpl-board-list')).toBeTruthy()
    expect(view.container.querySelector('.mpl-saved-list')).toBeTruthy()
  })
  return view
}

function competitionPicker(container: HTMLElement) {
  const group = container.querySelector<HTMLElement>('div.mpl-comps')!
  const cards = Array.from(group.children).filter((card): card is HTMLButtonElement => card.matches('button.mpl-comp'))
  return cards.map((card) => {
    const name = card.getAttribute('aria-label') ?? ''
    // The aria-label is the accessible name: the role query computes it the way screen readers do.
    expect(within(group).getByRole('button', { name })).toBe(card)
    return { text: card.querySelector('span.mpl-comp-name')?.textContent ?? '', name, title: card.getAttribute('title') }
  })
}

afterEach(() => {
  cleanup()
  vi.unstubAllEnvs()
  vi.resetModules()
})

describe('native competition names in the /multi lobby', () => {
  it('shows the generic names in the picker text and accessible name in pt, en and es', async () => {
    const app = await bootApp(true)
    for (const lang of LANGS) {
      const view = await renderLobby(app, lang, true)
      const picker = competitionPicker(view.container)
      // A member who is not a Patrono still hears the Patrono perk on the leagues and the Copa Sudamericana.
      expect(picker).toEqual(NATIVE_PICKER[lang].map(([text, name], index) => ({ text, name: memberName(name, index, lang), title: null })))
      expect(officialNames(view.container.querySelector<HTMLElement>('div.mpl-comps')!, lang)).toEqual([])
      view.unmount()

      const free = await renderLobby(app, lang, false)
      expect(competitionPicker(free.container).map((card) => card.name)).toEqual(NATIVE_PICKER[lang].map(([, name], index) =>
        CARD_PERKS[index] ? `${name} · ${PERK[CARD_PERKS[index]!][lang]}` : name))
      free.unmount()
    }
  })

  it('keeps every official name out of the Salas tab: picker, editions, notes, room cards and own rooms', async () => {
    const app = await bootApp(true)
    const competitions = Object.keys(app.roomSizes)
    for (const lang of LANGS) {
      const view = await renderLobby(app, lang, false)
      const leaks: string[] = []
      const sweep = (step: string) => {
        for (const text of officialNames(view.container, lang)) leaks.push(`${lang} · ${step} · ${text}`)
      }
      fireEvent.click(view.container.querySelector<HTMLButtonElement>('.mpl-board-more')!)
      fireEvent.click(view.container.querySelector<HTMLButtonElement>('.weekend-league-links button[aria-controls="weekend-rules"]')!)
      // One open and one live public room of every competition, and one own room of each.
      expect(view.container.querySelectorAll('.mpl-board-list .mpl-room')).toHaveLength(2 * competitions.length)
      expect(view.container.querySelectorAll('.mpl-saved-row')).toHaveLength(competitions.length)
      expect(view.container.querySelector('#weekend-rules')).toBeTruthy()
      sweep('lobby')
      const cards = Array.from(view.container.querySelectorAll<HTMLButtonElement>('div.mpl-comps > button.mpl-comp'))
      expect(cards).toHaveLength(15)
      let editions = 0
      for (const [index, card] of cards.entries()) {
        fireEvent.click(card)
        expect(card.getAttribute('aria-pressed')).toBe('true')
        sweep(`card ${index + 1}`)
        for (const [chipIndex, chip] of Array.from(view.container.querySelectorAll<HTMLButtonElement>('.mpl-variant .mpl-chip')).entries()) {
          fireEvent.click(chip)
          editions += 1
          sweep(`card ${index + 1} edition ${chipIndex + 1}`)
        }
      }
      // Copa: classic and 2026. Brasileirão: league, 2002 knockout, Copa do Brasil and 2026.
      expect(editions).toBe(6)
      fireEvent.click(view.container.querySelector<HTMLButtonElement>('.mpl-more-toggle')!)
      fireEvent.click(view.container.querySelectorAll<HTMLButtonElement>('.mpl-vis-option')[1])
      expect(view.container.querySelector('#mpl-more-panel')).toBeTruthy()
      sweep('more options + private room')
      expect(leaks).toEqual([])
      view.unmount()
    }
  })

  it('keeps the official names on the website', async () => {
    const app = await bootApp(false)
    for (const lang of LANGS) {
      const view = await renderLobby(app, lang, true)
      expect(competitionPicker(view.container)).toEqual(WEB_PICKER[lang].map(([text, name], index) => ({ text, name: memberName(name, index, lang), title: null })))
      view.unmount()
    }
  })
})
