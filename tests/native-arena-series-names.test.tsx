// @vitest-environment jsdom
//
// The Arena ladder under the native competition names of NATIVE_COMPETITION_NAMES.md.
// The ladder is the game's own: Portuguese says "Série A" to "Série D" on the website and in the
// store apps, English says "Division 1" to "Division 4" and Spanish "División 1" to "División 4".
// "Série A" to "Série D" are also the Brazilian divisions, which the apps rename ("1ª Divisão"), so
// an Arena sentence that sent its label through L() once read "G6: sobe pra 2ª Divisão" under the
// "Série C" tab. Each mode boots its own module graph the way main.tsx does: the build flag, then
// src/nativeCompetitionBranding, then the modules and the screens.
import './dom-setup'
import { cleanup, render, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AuthValue } from '../src/authContext'
import type { MultiplayerMedalAward } from '../src/multiplayerMedals'
import type { MultiplayerSeries, MultiplayerSeriesStanding } from '../src/multiplayerSeries'
import { closeSeason7, openSeason7, SEASON_7_DAY, SEASON_7_EVE, setCreateLockClock } from './season7'

type Lang = 'pt' | 'en' | 'es'
const LANGS: Lang[] = ['pt', 'en', 'es']
const SERIES: MultiplayerSeries[] = ['A', 'B', 'C', 'D']

const cloud = vi.hoisted(() => ({ rpc: vi.fn() }))

vi.mock('../src/lib/supabase', () => ({ getSupabase: vi.fn(async () => ({ rpc: cloud.rpc })) }))
vi.mock('../src/multiplayerClient', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/multiplayerClient')>()),
  multiplayerRequest: vi.fn(async () => ({ ok: false, error: 'test-stop' })),
  fetchMyMultiplayerRooms: vi.fn(async () => ({ ok: true, rooms: [] })),
}))

// A real division of Brazil inside a text: the transform renames it. An Arena label never gets there.
const BRAZILIAN_DIVISION = /S[ée]rie\s+[A-D](?![\p{L}\p{N}_])/iu
// What the transform writes in the place of a Brazilian division, in Portuguese and Spanish.
const RENAMED_DIVISION = /\dª\s+Divis/i

type Arena = Awaited<ReturnType<typeof bootArena>>

// The lobby lists the competitions open at the moment, and the competitions of season 7 bring the
// Italian "Serie A" (src/competitionLaunch.ts), so each graph fixes the moment: the eve of season 7
// unless the test opens it, and then a day of season 7. The season changes three things the lobby
// reads, each with a clock of its own, and all three are module state, set again after the reset:
// the engine schedule (which competitions are open), the lock on the creation of a room, and the
// Passport miles, which replace the stamps in the season help of the Arena tab.
async function bootArena(native: boolean, season7: 'closed' | 'open' = 'closed') {
  vi.resetModules()
  vi.stubEnv('VITE_NATIVE_APP', native ? '1' : '')
  const moment = season7 === 'open' ? SEASON_7_DAY : SEASON_7_EVE
  await (season7 === 'open' ? openSeason7() : closeSeason7())
  await setCreateLockClock(moment)
  ;(await import('../src/multiplayerPassLive')).setPassNowForTests(Date.parse(moment))
  await import('../src/nativeCompetitionBranding')
  const [i18n, series, medals, branding, sim, board, gallery, screen, auth, { isNativeExperience }] = await Promise.all([
    import('../src/i18n'),
    import('../src/multiplayerSeries'),
    import('../src/multiplayerMedals'),
    import('../src/competitionBranding'),
    import('../src/engine/sim'),
    import('../src/components/MultiplayerSeriesBoard'),
    import('../src/components/MultiplayerMedalGallery'),
    import('../src/screens/Multiplayer'),
    import('../src/authContext'),
    import('../src/native'),
  ])
  expect(isNativeExperience()).toBe(native)
  // Every text the app hands to the native transform, in the order of the calls.
  const transformed: string[] = []
  if (native) {
    i18n.registerDisplayTextTransform((text, lang) => {
      transformed.push(text)
      return branding.genericCompetitionText(text, lang)
    })
  }
  return { native, i18n, series, medals, sim, board, gallery, screen, auth, transformed }
}

function authValue(): AuthValue {
  return {
    ready: true,
    paidResolved: true,
    session: null,
    userId: 'me',
    email: 'player@test.local',
    isRegistered: true,
    paid: true,
    renewsAt: null,
    patron: false,
    lifetimeMember: false,
    lifetimePatron: false,
    provider: null,
    subscriptionActive: true,
    discordId: null,
    displayName: 'Meu Nick',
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
    refreshProfile: async () => true,
    updateDisplayName: async () => ({ ok: false }),
    setFavoriteClub: async () => ({ ok: false }),
  }
}

function standing(over: Partial<MultiplayerSeriesStanding> = {}): MultiplayerSeriesStanding {
  return {
    series: 'C',
    position: 12,
    size: 40,
    zone: null,
    movement: null,
    previousSeries: null,
    seasonNumber: 5,
    totalPoints: 480,
    pointsToPromotion: null,
    ...over,
  }
}

const ZONE_MEDAL: Record<MultiplayerSeries, string> = { A: 'g4', B: 'g4', C: 'g6', D: 'g8' }

// Every Arena text that names a divisão: the label, the legend rules, the status card and the medals.
function arenaTexts({ series: s, medals: m }: Arena): Record<string, string | null> {
  const texts: Record<string, string | null> = {}
  for (const series of SERIES) {
    texts[`label ${series}`] = s.multiplayerSeriesLabel(series)
    for (const zone of ['promotion', 'relegation'] as const) {
      for (const extra of [0, 1, 3]) texts[`zone rule ${series} ${zone} +${extra}`] = s.multiplayerSeriesZoneRule(zone, series, extra)
      texts[`zone line ${series} ${zone}`] = s.multiplayerSeriesZoneLine(standing({ series, zone }))
    }
    texts[`zero points rule ${series}`] = s.multiplayerSeriesZeroPointsRule(series)
    texts[`zone line ${series} without points`] = s.multiplayerSeriesZoneLine(standing({ series, zone: 'relegation', totalPoints: 0 }))
    texts[`zone line ${series} mid-table`] = s.multiplayerSeriesZoneLine(standing({ series }))
    texts[`place ${series}`] = s.multiplayerSeriesPlaceLabel(standing({ series }))
    texts[`place ${series} without a size`] = s.multiplayerSeriesPlaceLabel(standing({ series, size: null }))
    texts[`place ${series} without a position`] = s.multiplayerSeriesPlaceLabel(standing({ series, position: null, size: null }))
    for (const movement of ['promoted', 'relegated', 'stayed', 'seeded'] as const) {
      texts[`movement ${series} ${movement}`] = s.multiplayerSeriesMovementLabel(standing({ series, movement }))
      for (const previousSeries of SERIES) {
        texts[`movement ${series} ${movement} from ${previousSeries}`] = s.multiplayerSeriesMovementLabel(standing({ series, movement, previousSeries }))
      }
    }
    texts[`status line ${series} leader`] = s.multiplayerSeriesStatusLine(standing({ series, position: 1 }))
    texts[`status line ${series} leader in the promotion zone`] = s.multiplayerSeriesStatusLine(standing({ series, position: 1, zone: 'promotion' }))
    for (const tier of ['champion', 'runner_up', ZONE_MEDAL[series], 'participant', 'relegated']) {
      const key = `series_s5_${series.toLowerCase()}_${tier}`
      texts[`medal label ${key}`] = m.multiplayerMedalLabel(key)
      texts[`medal description ${key}`] = m.multiplayerMedalDescription(key)
      texts[`frame label ${key}`] = m.multiplayerFrameLabel(key)
    }
  }
  return texts
}

// The label and the rules of Série C / Division 3, the medal of its champion, and the lobby rule.
const EXPECTED: Record<Lang, Record<string, string>> = {
  pt: {
    'label A': 'Série A',
    'label B': 'Série B',
    'label C': 'Série C',
    'label D': 'Série D',
    'zone rule C promotion +0': 'G6: sobe pra Série B',
    'zone rule C relegation +0': 'Z8: cai pra Série D',
    'zone rule C promotion +1': 'G6: sobe pra Série B (+1 vaga de quem zerou na Série B)',
    'zone rule D promotion +3': 'G8: sobe pra Série C (+3 vagas de quem zerou na Série C)',
    'zero points rule C': 'Sem pontos no fim: cai pra Série D',
    'zero points rule A': 'Sem pontos no fim: cai pra Série B',
    'place C': 'Você está na Série C · 12º de 40',
    'movement C promoted': 'subiu da Série D',
    'movement C relegated from B': 'caiu da Série B',
    'movement C stayed': 'se manteve na Série C',
    'zone line C promotion': 'G6: hoje você sobe pra Série B',
    'zone line C without points': 'Sem pontos: hoje você cai pra Série D',
    'zone line A mid-table': 'Hoje você fica na Série A',
    'status line A leader': 'Hoje o título da Série A é seu',
    'medal label series_s5_c_champion': 'Campeão · Série C · Temporada 5',
    'medal description series_s5_c_champion': 'Campeão da Série C na Temporada 5. Moldura Prata para sempre.',
    'medal description series_s5_c_g6': 'Subiu da Série C pelo G6 na Temporada 5.',
  },
  en: {
    'label A': 'Division 1',
    'label B': 'Division 2',
    'label C': 'Division 3',
    'label D': 'Division 4',
    'zone rule C promotion +0': 'Promotion zone: up to Division 2',
    'zone rule C relegation +0': 'Relegation zone: down to Division 4',
    'zone rule C promotion +1': 'Promotion zone: up to Division 2 (+1 spot from a player without points in Division 2)',
    'zone rule D promotion +3': 'Promotion zone: up to Division 3 (+3 spots from players without points in Division 3)',
    'zero points rule C': 'No points at the end: down to Division 4',
    'zero points rule A': 'No points at the end: down to Division 2',
    'place C': 'You are in Division 3 · 12th of 40',
    'movement C promoted': 'up from Division 4',
    'movement C relegated from B': 'down from Division 2',
    'movement C stayed': 'stayed in Division 3',
    'zone line C promotion': 'Promotion zone: today you go up to Division 2',
    'zone line C without points': 'No points: today you go down to Division 4',
    'zone line A mid-table': 'Today you stay in Division 1',
    'status line A leader': 'Today the Division 1 title is yours',
    'medal label series_s5_c_champion': 'Champion · Division 3 · Season 5',
    'medal description series_s5_c_champion': 'Division 3 champion in Season 5. A Silver frame, forever.',
    'medal description series_s5_c_g6': 'Promoted from Division 3 in Season 5.',
  },
  es: {
    'label A': 'División 1',
    'label B': 'División 2',
    'label C': 'División 3',
    'label D': 'División 4',
    'zone rule C promotion +0': 'Zona de ascenso: sube a la División 2',
    'zone rule C relegation +0': 'Zona de descenso: baja a la División 4',
    'zone rule C promotion +1': 'Zona de ascenso: sube a la División 2 (+1 cupo de quien no sumó en la División 2)',
    'zone rule D promotion +3': 'Zona de ascenso: sube a la División 3 (+3 cupos de quienes no sumaron en la División 3)',
    'zero points rule C': 'Sin puntos al final: baja a la División 4',
    'zero points rule A': 'Sin puntos al final: baja a la División 2',
    'place C': 'Estás en la División 3 · 12º de 40',
    'movement C promoted': 'subió de la División 4',
    'movement C relegated from B': 'bajó de la División 2',
    'movement C stayed': 'se mantuvo en la División 3',
    'zone line C promotion': 'Zona de ascenso: hoy subes a la División 2',
    'zone line C without points': 'Sin puntos: hoy bajas a la División 4',
    'zone line A mid-table': 'Hoy te quedas en la División 1',
    'status line A leader': 'Hoy el título de la División 1 es tuyo',
    'medal label series_s5_c_champion': 'Campeón · División 3 · Temporada 5',
    'medal description series_s5_c_champion': 'Campeón de la División 3 en la Temporada 5. Marco Plata para siempre.',
    'medal description series_s5_c_g6': 'Ascendió de la División 3 en la Temporada 5.',
  },
}

const LOBBY_RULE: Record<Lang, string> = {
  pt: 'No fim da temporada, sobem 8 da Série D, 6 da C e 4 da B, e o mesmo número cai da série de cima. Quem termina sem pontos na A, B ou C cai direto. O líder da Série A leva o título.',
  en: 'At the season end, 8 go up from Division 4, 6 from Division 3 and 4 from Division 2, and the same number goes down from the division above. A player in Divisions 1 to 3 who ends without points goes down. The Division 1 leader takes the title.',
  es: 'Al final de la temporada, suben 8 de la División 4, 6 de la 3 y 4 de la 2, y el mismo número baja de la división de arriba. Quien termina sin puntos en las Divisiones 1 a 3 baja directo. El líder de la División 1 se lleva el título.',
}

function seriesRows(series: MultiplayerSeries, size: number, callerPosition: number | null) {
  return Array.from({ length: size }, (_, index) => {
    const position = index + 1
    const isCaller = position === callerPosition
    return {
      position,
      user_id: isCaller ? 'me' : `${series}-${position}`,
      user_key: null,
      display_name: isCaller ? 'Meu Nick' : `Jogador ${position}`,
      is_member: position === 1,
      total_points: 1_000 - position * 10,
      rooms_played: 12,
      titles: 0,
      zone: position <= 6 ? 'promotion' : position > size - 8 ? 'relegation' : null,
      movement: 'promoted',
      is_caller: isCaller,
    }
  })
}

// Série C of Season 5: the caller is third, inside the G6, after going up from Série D. Two players
// of Série B have no points, so the promotion rule adds two spots.
function serveSeriesC() {
  cloud.rpc.mockReset().mockImplementation(async () => ({
    data: {
      ready: true,
      season_key: '2026-10-19',
      season_number: 5,
      season_ends_at: '2026-11-09T03:00:00+00:00',
      series: 'C',
      size: 40,
      promotion_spots: 6,
      relegation_spots: 8,
      extra_promotion_spots: 2,
      caller: { series: 'C', position: 3, total_points: 970, zone: 'promotion', movement: 'promoted', previous_series: 'D' },
      rows: seriesRows('C', 30, 3),
    },
    error: null,
  }))
}

// Série A before anyone has played: the board shows the empty note.
function serveEmptySeriesA() {
  cloud.rpc.mockReset().mockImplementation(async () => ({
    data: {
      ready: true,
      season_key: '2026-10-19',
      season_number: 5,
      season_ends_at: '2026-11-09T03:00:00+00:00',
      series: 'A',
      size: 0,
      promotion_spots: 0,
      relegation_spots: 4,
      caller: null,
      rows: [],
    },
    error: null,
  }))
}

const BOARD: Record<Lang, { legend: string[]; place: string; line: string; movement: string; empty: string }> = {
  pt: {
    legend: ['▲ G6: sobe pra Série B (+2 vagas de quem zerou na Série B)', '▼ Z8: cai pra Série D', '▼ Sem pontos no fim: cai pra Série D'],
    place: 'Você está na Série C · 3º de 40',
    line: 'G6: hoje você sobe pra Série B',
    movement: 'subiu da Série D',
    empty: 'Ninguém na Série A ainda.',
  },
  en: {
    legend: ['▲ Promotion zone: up to Division 2 (+2 spots from players without points in Division 2)', '▼ Relegation zone: down to Division 4', '▼ No points at the end: down to Division 4'],
    place: 'You are in Division 3 · 3rd of 40',
    line: 'Promotion zone: today you go up to Division 2',
    movement: 'up from Division 4',
    empty: 'No one in Division 1 yet.',
  },
  es: {
    legend: ['▲ Zona de ascenso: sube a la División 2 (+2 cupos de quienes no sumaron en la División 2)', '▼ Zona de descenso: baja a la División 4', '▼ Sin puntos al final: baja a la División 4'],
    place: 'Estás en la División 3 · 3º de 40',
    line: 'Zona de ascenso: hoy subes a la División 2',
    movement: 'subió de la División 4',
    empty: 'Nadie en la División 1 todavía.',
  },
}

// The Italian league of season 7 (src/competitionBranding.ts): the website writes its official name,
// the app the generic one. Once season 7 is open the Salas tab of the lobby lists it among the
// competitions of a new room, under the strip with the caller's division. The Arena tab names no
// league of season 7: its season help named the pages outside the bonus of the stamps, and from
// the first day of season 7 that help is the one of the miles, which names no competition.
const ITALIAN_LEAGUE: Record<'web' | 'app', Record<Lang, string>> = {
  web: { pt: 'Serie A', en: 'Serie A', es: 'Serie A' },
  app: { pt: 'Liga Italiana', en: 'Italian League', es: 'Liga Italiana' },
}

const GALLERY: Record<Lang, [string, string, string]> = {
  pt: ['Vice-campeão · Série B · Temporada 5', 'Vice da Série B na Temporada 5. Moldura Ouro para sempre.', 'Série B · Temporada 5 · 2º'],
  en: ['Runner-up · Division 2 · Season 5', 'Division 2 runner-up in Season 5. A Gold frame, forever.', 'Division 2 · Season 5 · #2'],
  es: ['Subcampeón · División 2 · Temporada 5', 'Subcampeón de la División 2 en la Temporada 5. Marco Oro para siempre.', 'División 2 · Temporada 5 · 2º'],
}

const RUNNER_UP: MultiplayerMedalAward = {
  id: 'medal-1',
  medalKey: 'series_s5_b_runner_up',
  seasonKey: '2026-10-19',
  finalRank: 2,
  awardedAt: '2026-11-09T03:00:00+00:00',
  equipped: false,
}

const texts = (root: ParentNode, selector: string) =>
  Array.from(root.querySelectorAll(selector)).map((node) => node.textContent?.replace(/\s+/g, ' ').trim() ?? '')

// The texts of the page and its accessible names that hold a renamed Brazilian division.
function renamedDivisions(root: HTMLElement): string[] {
  const found: string[] = []
  const check = (text: string | null | undefined) => { if (text && RENAMED_DIVISION.test(text)) found.push(text.trim()) }
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) check(node.textContent)
  for (const element of Array.from(root.querySelectorAll('*'))) {
    for (const attribute of ['aria-label', 'title', 'alt']) check(element.getAttribute(attribute))
  }
  check(root.textContent)
  return found
}

function renderBoard(arena: Arena) {
  return render(
    <arena.auth.AuthCtx.Provider value={authValue()}>
      <arena.board.MultiplayerSeriesBoard />
    </arena.auth.AuthCtx.Provider>,
  )
}

// The Arena surfaces that write a sentence with a divisão: the Divisões board, the medal gallery
// and the /multi lobby, on its Arena tab and on its Salas tab (the strip with the caller's division
// stands over both). Returns what each one shows.
async function renderArena(arena: Arena, lang: Lang) {
  localStorage.clear()
  arena.i18n.setLang(lang)
  const shown: Record<string, unknown> = {}
  const renamed: string[] = []

  serveSeriesC()
  const board = renderBoard(arena)
  await waitFor(() => expect(board.container.querySelector('.multiplayer-series-legend')).toBeTruthy())
  shown.legend = texts(board.container, '.multiplayer-series-legend > span')
  shown.place = texts(board.container, '.multiplayer-series-place')[0]
  shown.boardTabs = texts(board.container, '.multiplayer-series-tab')
  shown.boardText = board.container.textContent
  renamed.push(...renamedDivisions(board.container))
  board.unmount()

  // The lobby strip reads the caller's table through a one-minute cache, so it keeps Série C.
  const lobby = render(
    <arena.auth.AuthCtx.Provider value={authValue()}>
      <arena.screen.Multiplayer initialCode={null} onBack={() => {}} onSignIn={() => {}} lobbyTab="arena" />
    </arena.auth.AuthCtx.Provider>,
  )
  await waitFor(() => {
    expect(lobby.container.querySelector('.mpl-series-rule')).toBeTruthy()
    expect(lobby.container.querySelector('.mpl-series-strip .mp-series-status-line')).toBeTruthy()
  })
  shown.lobbyRule = texts(lobby.container, '.mpl-series-rule')[0]
  shown.ladder = texts(lobby.container, '.mpl-series-ladder-step small')
  shown.ladderNames = Array.from(lobby.container.querySelectorAll('.mpl-series-ladder-step .mp-series-chip')).map((chip) => chip.getAttribute('aria-label'))
  shown.strip = [
    texts(lobby.container, '.mpl-series-strip .mp-series-status-name')[0],
    texts(lobby.container, '.mpl-series-strip .mp-series-status-line')[0],
    texts(lobby.container, '.mpl-series-strip .mp-series-status-movement')[0],
  ]
  shown.lobbyText = lobby.container.textContent
  renamed.push(...renamedDivisions(lobby.container))
  lobby.unmount()

  // The Salas tab: the same strip, over the competitions of a new room.
  const rooms = render(
    <arena.auth.AuthCtx.Provider value={authValue()}>
      <arena.screen.Multiplayer initialCode={null} onBack={() => {}} onSignIn={() => {}} lobbyTab="rooms" />
    </arena.auth.AuthCtx.Provider>,
  )
  await waitFor(() => {
    expect(rooms.container.querySelector('.mpl-comps')).toBeTruthy()
    expect(rooms.container.querySelector('.mpl-series-strip .mp-series-status-line')).toBeTruthy()
  })
  shown.roomsStrip = [
    texts(rooms.container, '.mpl-series-strip .mp-series-status-name')[0],
    texts(rooms.container, '.mpl-series-strip .mp-series-status-line')[0],
    texts(rooms.container, '.mpl-series-strip .mp-series-status-movement')[0],
  ]
  shown.roomCompetitions = texts(rooms.container, '.mpl-comps .mpl-comp-name')
  shown.roomsText = rooms.container.textContent
  renamed.push(...renamedDivisions(rooms.container))
  rooms.unmount()

  serveEmptySeriesA()
  const empty = renderBoard(arena)
  await waitFor(() => expect(empty.container.querySelector('.multiplayer-series-body .daily-ranking-note')).toBeTruthy())
  await waitFor(() => expect(texts(empty.container, '.multiplayer-series-body .daily-ranking-note')[0]).toBe(BOARD[lang].empty))
  shown.empty = texts(empty.container, '.multiplayer-series-body .daily-ranking-note')[0]
  renamed.push(...renamedDivisions(empty.container))
  empty.unmount()

  const gallery = render(<arena.gallery.MultiplayerMedalGallery medals={[RUNNER_UP]} isMember={false} />)
  shown.gallery = [
    texts(gallery.container, '.multiplayer-medal-copy strong')[0],
    texts(gallery.container, '.multiplayer-medal-copy p')[0],
    texts(gallery.container, '.multiplayer-medal-copy small')[0],
  ]
  renamed.push(...renamedDivisions(gallery.container))
  gallery.unmount()

  return { shown, renamed }
}

function expectedArena(lang: Lang) {
  const labels = SERIES.map((series) => EXPECTED[lang][`label ${series}`])
  return {
    legend: BOARD[lang].legend,
    place: BOARD[lang].place,
    lobbyRule: LOBBY_RULE[lang],
    ladder: labels,
    ladderNames: labels,
    strip: [EXPECTED[lang]['label C'], BOARD[lang].line, BOARD[lang].movement],
    roomsStrip: [EXPECTED[lang]['label C'], BOARD[lang].line, BOARD[lang].movement],
    empty: BOARD[lang].empty,
    gallery: GALLERY[lang],
  }
}

afterEach(() => {
  cleanup()
  vi.unstubAllEnvs()
  vi.resetModules()
})

describe('Arena divisions under the native competition names', () => {
  it('writes the same label, rules, status lines and medals on the website and in the app, in pt, en and es', async () => {
    const web = await bootArena(false)
    const webTexts = {} as Record<Lang, Record<string, string | null>>
    for (const lang of LANGS) {
      web.i18n.setLang(lang)
      webTexts[lang] = arenaTexts(web)
      expect(webTexts[lang]).toMatchObject(EXPECTED[lang])
    }

    const app = await bootArena(true)
    for (const lang of LANGS) {
      app.i18n.setLang(lang)
      const appTexts = arenaTexts(app)
      expect(appTexts).toMatchObject(EXPECTED[lang])
      // The whole catalog, not only the lines above: every divisão, zone, movement and medal.
      expect(appTexts).toEqual(webTexts[lang])
      expect(Object.values(appTexts).filter((text) => text && RENAMED_DIVISION.test(text))).toEqual([])
    }
    expect(Object.keys(webTexts.pt).length).toBeGreaterThan(200)
    // Portuguese names the ladder by letter and never by "divisão"; English and Spanish by number.
    const named = (lang: Lang) => Object.values(webTexts[lang]).filter((text): text is string => !!text)
    expect(named('pt').filter((text) => /divis[ãa]o/i.test(text))).toEqual([])
    expect(named('en').filter((text) => /s[ée]rie/i.test(text))).toEqual([])
    expect(named('es').filter((text) => /s[ée]rie/i.test(text))).toEqual([])
    // No Arena sentence reaches the transform with its label inside.
    expect(app.transformed.length).toBeGreaterThan(500)
    expect(app.transformed.filter((text) => BRAZILIAN_DIVISION.test(text))).toEqual([])
  })

  it('shows the same divisions on the Divisões board, the lobby Arena tab and the medal gallery of the app', async () => {
    const web = await bootArena(false)
    for (const lang of LANGS) {
      const { shown } = await renderArena(web, lang)
      expect(shown).toMatchObject(expectedArena(lang))
    }

    const app = await bootArena(true)
    for (const lang of LANGS) {
      const { shown, renamed } = await renderArena(app, lang)
      expect(shown).toMatchObject(expectedArena(lang))
      expect(renamed).toEqual([])
      // Before season 7 the lobby names no Italian league, in either form, on either tab.
      for (const text of [shown.lobbyText, shown.roomsText]) {
        expect(text).not.toContain(ITALIAN_LEAGUE.web[lang])
        expect(text).not.toContain(ITALIAN_LEAGUE.app[lang])
      }
    }
    expect(app.transformed.filter((text) => BRAZILIAN_DIVISION.test(text))).toEqual([])
  })

  it('keeps the divisions apart from the Italian Serie A once season 7 opens', async () => {
    const web = await bootArena(false, 'open')
    for (const lang of LANGS) {
      const { shown } = await renderArena(web, lang)
      // The strip of the Salas tab is in expectedArena: the caller's division over the league's card.
      expect(shown).toMatchObject(expectedArena(lang))
      expect(shown.roomCompetitions).toContain(ITALIAN_LEAGUE.web[lang])
      expect(shown.roomsText).toContain(ITALIAN_LEAGUE.web[lang])
    }

    const app = await bootArena(true, 'open')
    for (const lang of LANGS) {
      const { shown, renamed } = await renderArena(app, lang)
      // The ladder reads the same as before the season, and as on the website.
      expect(shown).toMatchObject(expectedArena(lang))
      expect(renamed).toEqual([])
      // The league goes by its generic name in the app, on the lobby Salas tab.
      expect(shown.roomCompetitions).toContain(ITALIAN_LEAGUE.app[lang])
      expect(shown.roomCompetitions).not.toContain(ITALIAN_LEAGUE.web[lang])
      expect(shown.roomsText).toContain(ITALIAN_LEAGUE.app[lang])
      expect(shown.roomsText).not.toContain(ITALIAN_LEAGUE.web[lang])
      expect(shown.lobbyText).not.toContain(ITALIAN_LEAGUE.web[lang])
    }
    // The only "Serie" + letter that reaches the transform is the league's own name, never an Arena
    // sentence with a division inside.
    const series = app.transformed.filter((text) => BRAZILIAN_DIVISION.test(text))
    expect(series.length).toBeGreaterThan(0)
    expect(new Set(series)).toEqual(new Set(['Serie A']))
  })

  it('still renames the real Brazilian divisions in the app', async () => {
    const curiosity = {
      pt: 'O acesso à Série A veio depois do título da Série B.',
      en: 'Promotion to Série A came after the Série B title.',
      es: 'El ascenso a la Série A llegó tras el título de la Série B.',
    }
    const app = await bootArena(true)
    app.i18n.setLang('pt')
    expect(app.sim.competitionBlurb('brasileirao', 'copadobrasil')).toContain('os gigantes da 1ª Divisão entram em peso na 5ª fase')
    expect(app.i18n.tr(curiosity)).toBe('O acesso à 1ª Divisão veio depois do título da 2ª Divisão.')
    expect(app.i18n.L('Times da Série C e da Série D', 'Série C and Série D sides', 'Equipos de la Série C y de la Série D')).toBe('Times da 3ª Divisão e da 4ª Divisão')
    app.i18n.setLang('en')
    expect(app.sim.competitionBlurb('brasileirao', 'copadobrasil')).toContain('the Division 1 giants pile in at the 5th phase')
    expect(app.i18n.tr(curiosity)).toBe('Promotion to Division 1 came after the Division 2 title.')
    app.i18n.setLang('es')
    expect(app.sim.competitionBlurb('brasileirao', 'copadobrasil')).toContain('los gigantes de la 1ª División entran en masa en la Fase 5')
    expect(app.i18n.tr(curiosity)).toBe('El ascenso a la 1ª División llegó tras el título de la 2ª División.')

    const web = await bootArena(false)
    web.i18n.setLang('pt')
    expect(web.sim.competitionBlurb('brasileirao', 'copadobrasil')).toContain('os gigantes da Série A entram em peso na 5ª fase')
    expect(web.i18n.tr(curiosity)).toBe(curiosity.pt)
  })
})
