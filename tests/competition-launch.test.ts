// The competitions of season 7 open by themselves, twice gated (supabase/functions/_shared/competitionLaunch.ts):
// by the date of engine v8, and in a store app by the binary that declares them. The server side of
// the two rules runs in tests/multiplayer-room-behavior.test.ts.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const native = vi.hoisted(() => ({ platform: 'web' }))
vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => native.platform !== 'web', getPlatform: () => native.platform },
  registerPlugin: () => ({}),
}))

import {
  STORE_VERSION_OF_ENGINE_V8_LEAGUES,
  leagueEngineVersionAtStart,
  leagueFirstEngineVersion,
  leagueFirstStoreVersion,
  leaguePlaysOnEngineVersion,
  leaguesNewInEngineVersion,
  storeAppShowsLeague,
  storeBinaryDeclaresLeague,
  storeVersionAtLeast,
} from '../supabase/functions/_shared/competitionLaunch'
import { leagueClosedNotice, leagueIsLive, leagueNeedsAppUpdate } from '../src/competitionLaunch'
import { ENGINE_VERSION, ENGINE_VERSION_STARTS_AT_MS, PREVIOUS_ENGINE_VERSION } from '../src/engine/engineVersion'
import { LEAGUES } from '../src/engine/leagues'
import type { League } from '../src/engine/sim'
import { resetEngineScheduleForTests } from '../src/engineSchedule'
import { competitionAccess, dailyChallengeAccess } from '../src/entitlements'
import { MULTIPLAYER_ROOM_SIZES, multiplayerCompetitionConfig, type MultiplayerCompetition } from '../src/multiplayer'
import { setLang } from '../src/i18n'
import {
  emptyPassportRows,
  livePassportCompetitions,
  MULTIPLAYER_PASSPORT_COMPETITIONS,
  passportBonusCompetitionCount,
  passportBonusExcludedNote,
  passportSeasonCompetitionCount,
  passportTotals,
} from '../src/multiplayerPassport'
import { loadNativeBinaryVersion, nativeBinaryVersion, resetNativeBinaryVersionForTests } from '../src/nativeBinary'
import { everySoloCompetition, soloCompetitions } from '../src/soloCompetitions'
import { V7_EDITION_CHUNKS } from '../src/data/squadEditions'
import { closeSeason7, openSeason7 } from './season7'

const ROOT = process.cwd()

// The leagues the v7 build plays (main at engine v7, ef5e093f). Every other league of the build is new.
const V7_LEAGUES: readonly League[] = ['brasileirao', 'brasileirao2026', 'english', 'selecoes', 'wc2026', 'euro', 'libertadores', 'champions', 'copaamerica', 'clubworldcup']
const SEASON_7_LEAGUES: readonly League[] = ['sudamericana', 'bundesliga', 'seriea', 'ligue1', 'mls', 'ligamx', 'argentina']
const SEASON_7_CARDS = ['sul-americana', 'bundesliga', 'serie-a', 'ligue-1', 'mls', 'liga-mx', 'argentina']

const binary = (version: string | undefined) => loadNativeBinaryVersion({ getInfo: async () => ({ version }) })

beforeEach(() => {
  native.platform = 'web'
  resetNativeBinaryVersionForTests()
  resetEngineScheduleForTests()
})
afterEach(() => {
  resetNativeBinaryVersionForTests()
  resetEngineScheduleForTests()
})

describe('the list of the competitions that start with engine v8', () => {
  it('holds every league of the build that the v7 build does not play, and no other', () => {
    expect(ENGINE_VERSION).toBe(8)
    expect(Object.keys(LEAGUES).sort()).toEqual([...V7_LEAGUES, ...SEASON_7_LEAGUES].sort())
    for (const league of Object.keys(LEAGUES) as League[]) {
      expect(leagueFirstEngineVersion(league), league).toBe(V7_LEAGUES.includes(league) ? 0 : ENGINE_VERSION)
      expect(leaguePlaysOnEngineVersion(league, PREVIOUS_ENGINE_VERSION), league).toBe(V7_LEAGUES.includes(league))
      expect(leaguePlaysOnEngineVersion(league, ENGINE_VERSION), league).toBe(true)
    }
    expect(leaguesNewInEngineVersion(ENGINE_VERSION).sort()).toEqual([...SEASON_7_LEAGUES].sort())
    // A value that is no league (an old save, a hand-edited request) is not held back.
    for (const value of ['', 'laliga', 'weekend', 'toString', 'constructor', null, undefined, 8]) {
      expect(leagueFirstEngineVersion(value), String(value)).toBe(0)
      expect(leagueFirstStoreVersion(value), String(value)).toBeNull()
    }
  })

  it('names leagues whose squads have no v7 edition: nothing of them is frozen in src/data/v7', () => {
    for (const league of SEASON_7_LEAGUES) expect(V7_EDITION_CHUNKS as readonly string[], league).not.toContain(league)
  })

  it('covers the rooms: a room competition of a new league has the id of the league', () => {
    const newRooms = (Object.keys(MULTIPLAYER_ROOM_SIZES) as MultiplayerCompetition[])
      .filter((competition) => leagueFirstEngineVersion(multiplayerCompetitionConfig(competition).league) > 0)
    expect(newRooms.sort()).toEqual([...SEASON_7_LEAGUES].sort())
    // The lobby and the Passport ask with the competition id, the server with the league of the room.
    for (const competition of newRooms) expect(multiplayerCompetitionConfig(competition).league).toBe(competition)
  })
})

describe('rule 1: the date of engine v8', () => {
  it('opens the seven leagues at the start of season 7 on the server clock, and never closes an older one', () => {
    for (const league of SEASON_7_LEAGUES) {
      expect(leagueIsLive(league, ENGINE_VERSION_STARTS_AT_MS - 1), league).toBe(false)
      expect(leagueIsLive(league, ENGINE_VERSION_STARTS_AT_MS), league).toBe(true)
      expect(leagueNeedsAppUpdate(league, ENGINE_VERSION_STARTS_AT_MS - 1), league).toBe(false)
    }
    for (const league of V7_LEAGUES) {
      expect(leagueIsLive(league, 0), league).toBe(true)
      expect(leagueIsLive(league, ENGINE_VERSION_STARTS_AT_MS), league).toBe(true)
    }
    expect(new Date(ENGINE_VERSION_STARTS_AT_MS).toISOString()).toBe('2026-11-30T03:00:00.000Z')
  })

  it('follows the start the server reports, not the constant of the build', async () => {
    await closeSeason7()
    expect(SEASON_7_LEAGUES.map((league) => leagueIsLive(league))).toEqual(SEASON_7_LEAGUES.map(() => false))
    await openSeason7()
    expect(SEASON_7_LEAGUES.map((league) => leagueIsLive(league))).toEqual(SEASON_7_LEAGUES.map(() => true))
  })

  it('lists no solo card of them before the date, and every card after it', async () => {
    await closeSeason7()
    expect(everySoloCompetition()).toHaveLength(19)
    expect(soloCompetitions().map((card) => card.id)).toEqual(everySoloCompetition().map((card) => card.id).filter((id) => !SEASON_7_CARDS.includes(id)))
    expect(soloCompetitions()).toHaveLength(12)
    await openSeason7()
    expect(soloCompetitions().map((card) => card.id)).toEqual(everySoloCompetition().map((card) => card.id))
  })

  // The store screenshot of the Home says "seven new competitions": the badges of the list count seven.
  it('gives the NOVO badge to the newest competitions on offer: the cards that carried it hand it over to the seven', async () => {
    const newCards = () => soloCompetitions().filter((card) => card.isNew).map((card) => card.id)
    await closeSeason7()
    // Until the seven open, the three of the earlier seasons keep the badge they have today.
    expect(newCards()).toEqual(['copa-america', 'mundial-de-clubes', 'eurocopa'])
    await openSeason7()
    expect(newCards()).toEqual(SEASON_7_CARDS)
    // An older binary after the date has none of the seven: its three keep the badge.
    native.platform = 'ios'
    await binary('1.0.2')
    expect(newCards()).toEqual(['copa-america', 'mundial-de-clubes', 'eurocopa'])
    // The binary that declares the seven has exactly seven badges, on any date.
    for (const open of [false, true]) {
      await (open ? openSeason7() : closeSeason7())
      for (const platform of ['ios', 'android']) {
        resetNativeBinaryVersionForTests()
        native.platform = platform
        await binary('1.0.3')
        expect(newCards(), `${platform}/${open}`).toEqual(SEASON_7_CARDS)
        expect(soloCompetitions(), `${platform}/${open}`).toHaveLength(19)
      }
    }
    // The table itself is not rewritten: the badge is decided per list.
    expect(everySoloCompetition().filter((card) => card.isNew)).toHaveLength(10)
  })

  it('lets nobody start one before the date, member or not, and shows no member offer for it', async () => {
    await closeSeason7()
    for (const card of everySoloCompetition().filter((entry) => SEASON_7_CARDS.includes(entry.id))) {
      for (const paid of [false, true]) {
        const access = competitionAccess(card.league, card.mode, paid, Date.now())
        expect(access, `${card.id}/${paid}`).toMatchObject({ phase: 'soon', canEnter: false, shouldUpsell: false, disabled: true })
        expect(dailyChallengeAccess(card.league, card.mode, paid, Date.now()).canEnter, card.id).toBe(false)
      }
    }
    // The other competitions keep their rule.
    expect(competitionAccess('english', 'roundRobin', false, Date.now()).canEnter).toBe(true)
    expect(competitionAccess('euro', 'euro', false, Date.now())).toMatchObject({ phase: 'members', canEnter: false, shouldUpsell: true })

    await openSeason7()
    // Leagues are free in solo; the Copa Sudamericana is a member cup.
    expect(competitionAccess('bundesliga', 'roundRobin', false, Date.now())).toMatchObject({ phase: 'public', canEnter: true })
    expect(competitionAccess('ligamx', 'knockout2002', false, Date.now())).toMatchObject({ phase: 'public', canEnter: true })
    expect(competitionAccess('sudamericana', 'sudamericana', false, Date.now())).toMatchObject({ phase: 'members', canEnter: false, shouldUpsell: true })
    expect(competitionAccess('sudamericana', 'sudamericana', true, Date.now())).toMatchObject({ phase: 'members', canEnter: true })
  })

  it('counts the Passport pages the client shows: 13 until the competitions of season 7 open, then 20', async () => {
    // The Copa Sudamericana and the six league rooms each have a page of their own.
    expect(MULTIPLAYER_PASSPORT_COMPETITIONS).toHaveLength(20)
    for (const league of SEASON_7_LEAGUES) expect(MULTIPLAYER_PASSPORT_COMPETITIONS as string[], league).toContain(league)
    await closeSeason7()
    expect(passportSeasonCompetitionCount()).toBe(13)
    expect(passportSeasonCompetitionCount('2026-11-09')).toBe(13)
    await openSeason7()
    expect(passportSeasonCompetitionCount()).toBe(20)
    expect(passportSeasonCompetitionCount('2026-11-30')).toBe(20)
    // A closed season keeps the count it had.
    expect(passportSeasonCompetitionCount('2026-11-09')).toBe(13)
    // The ×1.10 bonus asks for the same twelve pages before and after.
    expect(passportBonusCompetitionCount()).toBe(12)
    await closeSeason7()
    expect(passportBonusCompetitionCount()).toBe(12)
  })

  it('shows no page of them before the date: the empty Passport of a visitor, its totals and the bonus note', async () => {
    setLang('pt')
    await closeSeason7()
    expect(livePassportCompetitions()).toEqual(MULTIPLAYER_PASSPORT_COMPETITIONS.filter((competition) => !(SEASON_7_LEAGUES as readonly string[]).includes(competition)))
    expect(emptyPassportRows().map((row) => row.family)).toEqual(livePassportCompetitions())
    expect(emptyPassportRows()).toHaveLength(13)
    expect(passportTotals([])).toMatchObject({ competitions: 13, total: 39 })
    expect(passportBonusExcludedNote()).toBe('Esta página rende carimbos e pontos, mas fica fora do bônus: Liga do Fim de Semana.')

    await openSeason7()
    expect(emptyPassportRows().map((row) => row.family)).toEqual(MULTIPLAYER_PASSPORT_COMPETITIONS)
    expect(passportTotals([])).toMatchObject({ competitions: 20, total: 60 })
    expect(passportBonusExcludedNote()).toBe('Estas páginas rendem carimbos e pontos, mas ficam fora do bônus: Bundesliga, Serie A, Ligue 1, Liga MX, Campeonato Argentino, MLS, Copa Sul-Americana e Liga do Fim de Semana.')
  })
})

describe('rule 2: the store binary that declares them', () => {
  it('compares store versions as dotted numbers and reads an unknown one as too old', () => {
    expect(STORE_VERSION_OF_ENGINE_V8_LEAGUES).toBe('1.0.3')
    for (const version of ['1.0.3', '1.0.4', '1.0.10', '1.1', '1.1.0', '2', '2.0.0', ' 1.0.3 ']) expect(storeVersionAtLeast(version, '1.0.3'), version).toBe(true)
    for (const version of ['1.0.2', '1.0', '1', '0.9.9', '1.0.2.9']) expect(storeVersionAtLeast(version, '1.0.3'), version).toBe(false)
    for (const version of ['', 'abc', '1.0.3-beta', '1.0.x', null, undefined, 103, {}]) expect(storeVersionAtLeast(version, '1.0.3'), String(version)).toBe(false)
  })

  it('shows them on the website whatever the version, and in an app only from 1.0.3', () => {
    for (const league of SEASON_7_LEAGUES) {
      expect(leagueFirstStoreVersion(league)).toBe('1.0.3')
      for (const platform of ['web', undefined, null, '']) expect(storeAppShowsLeague(league, platform, undefined), league).toBe(true)
      for (const platform of ['ios', 'android']) {
        expect(storeAppShowsLeague(league, platform, '1.0.2'), league).toBe(false)
        expect(storeAppShowsLeague(league, platform, undefined), league).toBe(false)
        expect(storeAppShowsLeague(league, platform, '1.0.3'), league).toBe(true)
        expect(storeAppShowsLeague(league, platform, '1.1.0'), league).toBe(true)
      }
    }
    // A competition every binary has is never held back.
    for (const league of V7_LEAGUES) expect(storeAppShowsLeague(league, 'ios', undefined), league).toBe(true)
  })

  it('keeps them out of an app of an older binary after the date, and asks for the update', async () => {
    await openSeason7()
    native.platform = 'ios'
    // Until the App plugin answers, the app takes the closed side.
    expect(nativeBinaryVersion()).toBeNull()
    expect(leagueIsLive('bundesliga')).toBe(false)

    await binary('1.0.2')
    expect(nativeBinaryVersion()).toBe('1.0.2')
    for (const league of SEASON_7_LEAGUES) {
      expect(leagueIsLive(league), league).toBe(false)
      expect(leagueNeedsAppUpdate(league), league).toBe(true)
    }
    expect(soloCompetitions()).toHaveLength(12)
    expect(passportSeasonCompetitionCount()).toBe(13)
    // No Passport page of them either: the empty Passport and the note that names the pages outside the bonus.
    expect(emptyPassportRows()).toHaveLength(13)
    for (const league of SEASON_7_LEAGUES) expect(emptyPassportRows().map((row) => row.family), league).not.toContain(league)
    setLang('pt')
    expect(passportBonusExcludedNote()).toBe('Esta página rende carimbos e pontos, mas fica fora do bônus: Liga do Fim de Semana.')
    expect(competitionAccess('bundesliga', 'roundRobin', true, Date.now())).toMatchObject({ canEnter: false, shouldUpsell: false })
    // The competitions the binary was reviewed with stay.
    for (const league of V7_LEAGUES) expect(leagueIsLive(league), league).toBe(true)
  })

  it('opens them in the app of the binary that declares them, on iOS and on Android', async () => {
    await openSeason7()
    for (const platform of ['ios', 'android']) {
      resetNativeBinaryVersionForTests()
      native.platform = platform
      await binary('1.0.3')
      for (const league of SEASON_7_LEAGUES) {
        expect(leagueIsLive(league), `${platform}/${league}`).toBe(true)
        expect(leagueNeedsAppUpdate(league), `${platform}/${league}`).toBe(false)
      }
      expect(soloCompetitions()).toHaveLength(19)
    }
  })

  // No binary sent to a store holds a feature behind a future date (OTA_PLAN.md, guideline 2.3.1):
  // the binary that declares the competitions has them switched on, and the date is the website's rule.
  it('has them switched on in the binary that declares them, whatever the date', async () => {
    await closeSeason7()
    for (const platform of ['ios', 'android']) {
      resetNativeBinaryVersionForTests()
      native.platform = platform
      await binary('1.0.3')
      for (const league of SEASON_7_LEAGUES) {
        expect(storeBinaryDeclaresLeague(league, platform, '1.0.3'), `${platform}/${league}`).toBe(true)
        expect(leagueIsLive(league), `${platform}/${league}`).toBe(true)
        expect(leagueNeedsAppUpdate(league), `${platform}/${league}`).toBe(false)
        // The same answer for any instant asked about: no date is read.
        for (const now of [0, Date.parse('2026-11-20T12:00:00Z'), ENGINE_VERSION_STARTS_AT_MS - 1, ENGINE_VERSION_STARTS_AT_MS]) {
          expect(leagueIsLive(league, now), `${platform}/${league}/${now}`).toBe(true)
        }
      }
      expect(soloCompetitions()).toHaveLength(19)
      expect(emptyPassportRows()).toHaveLength(20)
      // competitionAccess ignores the date: the free leagues open for everyone, the cup for members.
      for (const league of SEASON_7_LEAGUES.filter((id) => id !== 'sudamericana')) {
        expect(competitionAccess(league, LEAGUES[league].modes[0], false, Date.now()), `${platform}/${league}`).toMatchObject({ canEnter: true })
      }
      expect(competitionAccess('sudamericana', 'sudamericana', true, Date.now())).toMatchObject({ canEnter: true })
      expect(competitionAccess('sudamericana', 'sudamericana', false, Date.now())).toMatchObject({ canEnter: false, shouldUpsell: true })
    }
  })

  it('keeps the date for the website and never opens them in an older or unknown binary', async () => {
    await closeSeason7()
    // The website, before the date.
    for (const league of SEASON_7_LEAGUES) {
      expect(storeBinaryDeclaresLeague(league, 'web', '1.0.3'), league).toBe(false)
      expect(leagueIsLive(league), league).toBe(false)
      expect(competitionAccess(league, LEAGUES[league].modes[0], true, Date.now()), league).toMatchObject({ canEnter: false, shouldUpsell: false })
    }
    // An older binary and one whose version is unknown, before and after the date: a live update
    // (the same bundle, by OTA) opens nothing in them.
    for (const open of [false, true]) {
      await (open ? openSeason7() : closeSeason7())
      for (const version of ['1.0.2', undefined]) {
        resetNativeBinaryVersionForTests()
        native.platform = 'ios'
        await binary(version)
        for (const league of SEASON_7_LEAGUES) {
          expect(storeBinaryDeclaresLeague(league, 'ios', version), `${open}/${version}/${league}`).toBe(false)
          expect(leagueIsLive(league), `${open}/${version}/${league}`).toBe(false)
          expect(competitionAccess(league, LEAGUES[league].modes[0], true, Date.now()), `${open}/${version}/${league}`).toMatchObject({ canEnter: false })
        }
        expect(soloCompetitions()).toHaveLength(12)
      }
    }
    // A competition every binary has is declared by none: it follows no launch rule at all.
    for (const league of V7_LEAGUES) expect(storeBinaryDeclaresLeague(league, 'ios', '1.0.3'), league).toBe(false)
  })

  it('starts a game of them on engine v8 even while v7 is live, and leaves the other leagues alone', async () => {
    for (const league of SEASON_7_LEAGUES) {
      expect(leagueEngineVersionAtStart(league, PREVIOUS_ENGINE_VERSION), league).toBe(ENGINE_VERSION)
      expect(leagueEngineVersionAtStart(league, ENGINE_VERSION), league).toBe(ENGINE_VERSION)
    }
    for (const league of V7_LEAGUES) {
      expect(leagueEngineVersionAtStart(league, PREVIOUS_ENGINE_VERSION), league).toBe(PREVIOUS_ENGINE_VERSION)
      expect(leagueEngineVersionAtStart(league, ENGINE_VERSION), league).toBe(ENGINE_VERSION)
    }
    await closeSeason7()
    const { engineVersionForNewGame } = await import('../src/gameFlow')
    const config = (league: League) => ({ league, mode: LEAGUES[league].modes[0], formationId: '4-3-3', style: 'balanced', teamName: 'T', encyclopedia: false, manager: false, stars: false }) as Parameters<typeof engineVersionForNewGame>[0]
    expect(engineVersionForNewGame(config('bundesliga'))).toBe(ENGINE_VERSION)
    expect(engineVersionForNewGame(config('english'))).toBe(PREVIOUS_ENGINE_VERSION)
  })

  it('reads the binary once, tells the screens when it answers, and survives a plugin that fails', async () => {
    native.platform = 'android'
    const heard = vi.fn()
    const { subscribeNativeBinaryVersion } = await import('../src/nativeBinary')
    const unsubscribe = subscribeNativeBinaryVersion(heard)
    await loadNativeBinaryVersion({ getInfo: async () => { throw new Error('no plugin') } })
    expect(nativeBinaryVersion()).toBeNull()
    expect(heard).not.toHaveBeenCalled()

    resetNativeBinaryVersionForTests()
    const stop = subscribeNativeBinaryVersion(heard)
    const getInfo = vi.fn(async () => ({ version: ' 1.0.3 ' }))
    await Promise.all([loadNativeBinaryVersion({ getInfo }), loadNativeBinaryVersion({ getInfo })])
    expect(getInfo).toHaveBeenCalledTimes(1)
    expect(nativeBinaryVersion()).toBe('1.0.3')
    expect(heard).toHaveBeenCalledTimes(1)
    stop()
    unsubscribe()

    // The website never asks.
    resetNativeBinaryVersionForTests()
    native.platform = 'web'
    const webInfo = vi.fn(async () => ({ version: '9.9.9' }))
    await loadNativeBinaryVersion({ getInfo: webInfo })
    expect(webInfo).not.toHaveBeenCalled()
    expect(nativeBinaryVersion()).toBeNull()
  })
})

describe('the surfaces that ask the launch rules', () => {
  const read = (path: string) => readFileSync(join(ROOT, path), 'utf8')

  it('reads the binary at boot and sends it with every room request of an app', () => {
    expect(read('src/main.tsx')).toContain('void loadNativeBinaryVersion()')
    expect(read('src/multiplayerClient.ts')).toContain('...(isNativeApp() && nativeBinaryVersion() ? { clientStoreVersion: nativeBinaryVersion() } : {}),')
  })

  it('checks the date when a room is created and the binary when a seat is taken, on the server', () => {
    const fn = read('supabase/functions/multiplayer-room/index.ts')
    const createRoom = fn.slice(fn.indexOf('async function createRoom'), fn.indexOf('async function fillCpuSeats'))
    const joinRoom = fn.slice(fn.indexOf('async function joinRoom'), fn.indexOf('async function startDraft'))
    const dateGate = "if (!leaguePlaysOnEngineVersion(league, liveEngineVersion()) && !storeBinaryDeclaresLeague(league, body.clientPlatform, body.clientStoreVersion)) throw new Error('competition-not-live')"
    const versionChoice = 'const engineVersion = leagueEngineVersionAtStart(league, liveEngineVersion())'
    expect(createRoom).toContain(versionChoice)
    expect(createRoom).toContain('engine_version: engineVersion,')
    expect(createRoom).toContain(dateGate)
    // After the schedule is read, choose the version used by both catalog admission and the insert.
    expect(createRoom.indexOf('await refreshEngineSchedule(engineScheduleDb(admin))')).toBeLessThan(createRoom.indexOf(dateGate))
    expect(createRoom.indexOf(dateGate)).toBeLessThan(createRoom.indexOf(versionChoice))
    expect(createRoom.indexOf(versionChoice)).toBeLessThan(createRoom.indexOf(".from('multiplayer_rooms')"))
    expect(joinRoom).toContain("if (!storeAppShowsLeague(room.league, body.clientPlatform, body.clientStoreVersion)) throw new Error('app-update-required')")
    expect(joinRoom).not.toContain('competition-not-live')
  })

  it('tells the player why a game of a closed league does not start: not open yet, or the app needs an update', async () => {
    type Lang = 'pt' | 'en' | 'es'
    const NOT_OPEN: Record<Lang, string> = { pt: 'Esta competição ainda não abriu.', en: 'This competition has not opened yet.', es: 'Esta competición todavía no abrió.' }
    const UPDATE: Record<Lang, string> = {
      pt: 'Esta competição precisa da versão mais recente do app. Atualize o aplicativo na loja e tente novamente.',
      en: 'This competition requires the latest app version. Update the app in the store and try again.',
      es: 'Esta competición requiere la versión más reciente de la app. Actualiza la aplicación en la tienda e inténtalo de nuevo.',
    }
    for (const lang of Object.keys(NOT_OPEN) as Lang[]) {
      setLang(lang)
      resetNativeBinaryVersionForTests()
      // Before the date, on the website: the challenge link of one of the seven says it has not opened.
      native.platform = 'web'
      await closeSeason7()
      for (const league of SEASON_7_LEAGUES) expect(leagueClosedNotice(league), `${lang}/${league}`).toBe(NOT_OPEN[lang])
      for (const league of V7_LEAGUES) expect(leagueClosedNotice(league), `${lang}/${league}`).toBeNull()
      // Before the date an update would not help, whatever the binary.
      native.platform = 'ios'
      await binary('1.0.2')
      for (const league of SEASON_7_LEAGUES) expect(leagueClosedNotice(league), `${lang}/${league}`).toBe(NOT_OPEN[lang])
      // After the date only an older binary keeps them closed, and it asks for the update.
      await openSeason7()
      for (const league of SEASON_7_LEAGUES) expect(leagueClosedNotice(league), `${lang}/${league}`).toBe(UPDATE[lang])
      for (const league of V7_LEAGUES) expect(leagueClosedNotice(league), `${lang}/${league}`).toBeNull()
      native.platform = 'web'
      for (const league of SEASON_7_LEAGUES) expect(leagueClosedNotice(league), `${lang}/${league}`).toBeNull()
    }
    setLang('pt')
    // The start of a game shows it when the access says no without a member offer (played on the
    // whole app in tests/app-fixes.test.tsx, as an alert on the site and a sheet in the app shell).
    const app = read('src/App.tsx')
    const start = app.slice(app.indexOf('const handleStart = async'), app.indexOf('if (cfg.daily !== undefined) {', app.indexOf('const handleStart = async')))
    expect(start).toContain('if (access.shouldUpsell) openSoloLockOffer(cfg)')
    expect(start).toContain('const notice = leagueClosedNotice(cfg.league)')
  })

  it('lists the Passport pages of season 7 on the server only from the start of engine v8, whatever the client', () => {
    // A bundle from before season 7 draws a page for every row it receives and names an unknown one
    // by its id, and the migrations go out before the bundles: the server keeps the seven rows back
    // until the date (supabase/tests/smoke.sql runs both sides of it on the database).
    const migrations = join(ROOT, 'supabase/migrations')
    const marker = 'create or replace function public.multiplayer_passport_status('
    const latest = readdirSync(migrations).filter((name) => name.endsWith('.sql')).sort()
      .map((name) => readFileSync(join(migrations, name), 'utf8')).filter((sql) => sql.includes(marker)).at(-1)!
    const definition = latest.slice(latest.lastIndexOf(marker))
    const body = definition.slice(definition.indexOf('$$') + 2, definition.indexOf('$$;'))
    // The moment is the one of the engine, on the clock of the database; no start keeps them closed.
    expect(body).toContain(`coalesce(now() >= public.engine_version_starts_at(${ENGINE_VERSION}), false) as season7_open`)
    const gate = body.match(/and \(params\.season7_open or families\.family not in \(([^)]*)\)\)/)
    expect(gate, 'the pages of season 7 wait for params.season7_open').not.toBeNull()
    const held = [...gate![1].matchAll(/'([^']+)'/g)].map((match) => match[1])
    // The same competitions as the launch list, and each of them is a page of the server list.
    expect(held).toEqual(leaguesNewInEngineVersion(ENGINE_VERSION))
    expect(held).toEqual([...SEASON_7_LEAGUES])
    for (const league of held) expect(body, league).toContain(`('${league}')`)
    // The gate is the last condition of the rows the function answers.
    expect(body.indexOf(gate![0])).toBeGreaterThan(body.indexOf('where params.user_id is not null'))
    expect(body.indexOf(gate![0])).toBeLessThan(body.indexOf('order by case families.family'))
  })

  it('filters the lobby cards, the room lists and the Passport pages through leagueIsLive', () => {
    const lobby = read('src/screens/Multiplayer.tsx')
    expect(lobby).toContain('LOBBY_COMPETITION_KEYS.filter(multiplayerCompetitionIsLive).map((key) => {')
    expect(lobby.match(/&& multiplayerCompetitionIsLive\(item\.room\.competition\)\)/g)).toHaveLength(2)
    expect(lobby).toContain("if (!multiplayerCompetitionIsLive(competition)) return 'worldcup'")
    expect(read('src/overallRanking.ts')).toContain("typeof row.family === 'string' && leagueIsLive(row.family)")
    // Array.filter passes the index as the second argument, which leagueIsLive would read as the clock.
    for (const file of ['src/screens/Multiplayer.tsx', 'src/multiplayerPassport.ts', 'src/overallRanking.ts', 'src/soloCompetitions.ts', 'src/entitlements.ts']) {
      expect(read(file), file).not.toMatch(/\.(filter|map|some|every|find)\(leagueIsLive\)/)
    }
  })
})
