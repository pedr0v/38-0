import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { closeSeason7, openSeason7 } from './season7'

const launchFlags = vi.hoisted(() => ({ br2026Ready: true, libertadoresReady: true }))

vi.mock('../src/libertadores', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/libertadores')>()),
  get BR2026_READY() {
    return launchFlags.br2026Ready
  },
  get LIB_READY() {
    return launchFlags.libertadoresReady
  },
}))

import { CHAMPIONS_PUBLIC_AT, LIB_PUBLIC_AT } from '../src/libertadores'
import { ENGINE_VERSION, ENGINE_VERSION_STARTS_AT_MS } from '../src/engine/engineVersion'
import { noteServerEngineSchedule, resetEngineScheduleForTests } from '../src/engineSchedule'
import { canEnterCompetition, competitionAccess, dailyChallengeAccess, libertadoresIsMemberCup, LIBERTADORES_MEMBER_CUP_ENGINE_VERSION } from '../src/entitlements'
import { noteServerTime, resetServerClock } from '../src/serverClock'

const DAY = 24 * 60 * 60 * 1000

function launchDate(value: number | null, name: string): number {
  if (value === null) throw new Error(`${name} must have a launch date for this test`)
  return value
}

beforeEach(() => {
  launchFlags.br2026Ready = true
  launchFlags.libertadoresReady = true
})

// The season 7 competitions are open in this file (tests/season7.ts): their start is 2026-01-01.
beforeEach(openSeason7)
// An instant after that start, for the cases that ask about one of them.
const SEASON_7_OPEN = Date.UTC(2027, 0, 1)

describe('competitionAccess', () => {
  it('keeps standalone competitions public for free players', () => {
    for (const [league, mode] of [
      ['brasileirao', 'roundRobin'],
      ['brasileirao', 'copadobrasil'],
      ['english', 'roundRobin'],
      ['english', 'facup'],
      ['selecoes', 'worldcup'],
      // The leagues of the club-season pools are free in solo.
      ['bundesliga', 'roundRobin'],
      ['seriea', 'roundRobin'],
      ['ligue1', 'roundRobin'],
      ['mls', 'knockout2002'],
      ['ligamx', 'knockout2002'],
      ['argentina', 'knockout2002'],
    ] as const) {
      expect(competitionAccess(league, mode, false, SEASON_7_OPEN)).toEqual({
        phase: 'public',
        canEnter: true,
        requiresMembership: false,
        shouldUpsell: false,
        disabled: false,
        publicAt: null,
      })
      expect(canEnterCompetition(league, mode, false, SEASON_7_OPEN)).toBe(true)
    }
  })

  it.each([
    ['brasileirao', 'Temporada Brasileira'],
    ['english', 'Temporada Inglesa'],
  ] as const)('gates %s complete-season saves for members', (league) => {
    expect(competitionAccess(league, 'season', false, 0)).toEqual({
      phase: 'members',
      canEnter: false,
      requiresMembership: true,
      shouldUpsell: true,
      disabled: false,
      publicAt: null,
    })
    expect(competitionAccess(league, 'season', true, 0)).toEqual({
      phase: 'members',
      canEnter: true,
      requiresMembership: true,
      shouldUpsell: false,
      disabled: false,
      publicAt: null,
    })
  })

  it('uses the Libertadores ready flag and seven-day launch phases', () => {
    // The 2026 launch of the Libertadores came before engine v8, on the start the build carries.
    resetEngineScheduleForTests()
    const publicAt = launchDate(LIB_PUBLIC_AT, 'LIB_PUBLIC_AT')
    const beforeEarlyAccess = publicAt - 7 * DAY - 1
    const earlyAccess = publicAt - 7 * DAY

    expect(competitionAccess('libertadores', 'libertadores', true, beforeEarlyAccess)).toMatchObject({
      phase: 'soon', canEnter: false, shouldUpsell: false, disabled: true,
    })
    expect(competitionAccess('libertadores', 'libertadores', false, earlyAccess)).toMatchObject({
      phase: 'members', canEnter: false, requiresMembership: true, shouldUpsell: true, disabled: false,
    })
    expect(competitionAccess('libertadores', 'libertadores', true, earlyAccess)).toMatchObject({
      phase: 'members', canEnter: true, shouldUpsell: false, disabled: false,
    })
    expect(canEnterCompetition('libertadores', 'libertadores', false, publicAt)).toBe(true)

    launchFlags.libertadoresReady = false
    expect(competitionAccess('libertadores', 'libertadores', true, publicAt)).toMatchObject({
      phase: 'soon', canEnter: false, shouldUpsell: false, disabled: true,
    })
  })

  it('uses the shared Champions seven-day early-access window', () => {
    const publicAt = launchDate(CHAMPIONS_PUBLIC_AT, 'CHAMPIONS_PUBLIC_AT')
    const beforeEarlyAccess = publicAt - 7 * DAY - 1
    const earlyAccess = publicAt - 7 * DAY

    expect(competitionAccess('champions', 'champions', true, beforeEarlyAccess)).toMatchObject({
      phase: 'soon', canEnter: false, shouldUpsell: false, disabled: true, publicAt,
    })
    expect(competitionAccess('champions', 'champions', false, earlyAccess)).toMatchObject({
      phase: 'members', canEnter: false, shouldUpsell: true, disabled: false, publicAt,
    })
    expect(competitionAccess('champions', 'champions', true, earlyAccess)).toMatchObject({
      phase: 'members', canEnter: true, shouldUpsell: false, disabled: false, publicAt,
    })
    expect(canEnterCompetition('champions', 'champions', false, publicAt)).toBe(true)
  })

  it('marks the 2026 Brazil and World Cup pools as unavailable until their data flag is ready', () => {
    launchFlags.br2026Ready = false

    for (const [league, mode] of [
      ['brasileirao2026', 'roundRobin'],
      ['wc2026', 'worldcup'],
    ] as const) {
      expect(competitionAccess(league, mode, true, 0)).toEqual({
        phase: 'soon',
        canEnter: false,
        requiresMembership: false,
        shouldUpsell: false,
        disabled: true,
        publicAt: null,
      })
      expect(canEnterCompetition(league, mode, true, 0)).toBe(false)
    }

    launchFlags.br2026Ready = true
    expect(canEnterCompetition('brasileirao2026', 'roundRobin', false, 0)).toBe(true)
    expect(canEnterCompetition('wc2026', 'worldcup', false, 0)).toBe(true)
  })
})

describe('dailyChallengeAccess', () => {
  it('keeps released Eurocopa, Champions and Libertadores Dailies as free previews', () => {
    const scenarios = [
      ['euro', 'euro', 0, null],
      ['champions', 'champions', launchDate(CHAMPIONS_PUBLIC_AT, 'CHAMPIONS_PUBLIC_AT') - DAY, CHAMPIONS_PUBLIC_AT],
      // The member cup the Libertadores is from engine v8 on: its Daily stays a free preview.
      ['libertadores', 'libertadores', SEASON_7_OPEN, null],
    ] as const

    for (const [league, mode, now, publicAt] of scenarios) {
      expect(dailyChallengeAccess(league, mode, false, now)).toEqual({
        phase: 'public',
        canEnter: true,
        requiresMembership: false,
        shouldUpsell: false,
        disabled: false,
        publicAt,
      })
    }
  })

  it('keeps a full Season Daily gated for non-members and enterable for members', () => {
    expect(dailyChallengeAccess('brasileirao', 'season', false, 0)).toEqual({
      phase: 'members',
      canEnter: false,
      requiresMembership: true,
      shouldUpsell: true,
      disabled: false,
      publicAt: null,
    })
    expect(dailyChallengeAccess('english', 'season', true, 0)).toEqual({
      phase: 'members',
      canEnter: true,
      requiresMembership: true,
      shouldUpsell: false,
      disabled: false,
      publicAt: null,
    })
  })

  it('keeps Eurocopa competition-list entry members-only for non-members', () => {
    expect(competitionAccess('euro', 'euro', false, 0)).toEqual({
      phase: 'members',
      canEnter: false,
      requiresMembership: true,
      shouldUpsell: true,
      disabled: false,
      publicAt: null,
    })
  })

  it('keeps the Copa Sudamericana a member cup in solo play', () => {
    expect(competitionAccess('sudamericana', 'sudamericana', false, SEASON_7_OPEN)).toEqual({
      phase: 'members',
      canEnter: false,
      requiresMembership: true,
      shouldUpsell: true,
      disabled: false,
      publicAt: null,
    })
    expect(competitionAccess('sudamericana', 'sudamericana', true, SEASON_7_OPEN).canEnter).toBe(true)
    expect(canEnterCompetition('sudamericana', 'sudamericana', false, SEASON_7_OPEN)).toBe(false)
  })

  it('keeps unreleased competitions unavailable as a Daily', () => {
    launchFlags.br2026Ready = false

    expect(dailyChallengeAccess('brasileirao2026', 'roundRobin', false, 0)).toEqual({
      phase: 'soon',
      canEnter: false,
      requiresMembership: false,
      shouldUpsell: false,
      disabled: true,
      publicAt: null,
    })
  })
})

describe('the launch of the season 7 competitions follows the instant asked about', () => {
  // src/competitionLaunch.ts: a league of engine v8 opens when engine v8 starts. competitionAccess
  // answers for its `now`, like the timed releases above, whatever the clock of the machine says.
  const SEASON_7 = [
    ['sudamericana', 'sudamericana'],
    ['bundesliga', 'roundRobin'],
    ['seriea', 'roundRobin'],
    ['ligue1', 'roundRobin'],
    ['mls', 'knockout2002'],
    ['ligamx', 'knockout2002'],
    ['argentina', 'knockout2002'],
  ] as const
  const closed = { phase: 'soon', canEnter: false, requiresMembership: false, shouldUpsell: false, disabled: true, publicAt: null }

  // The start is the constant of the build here (2026-11-30T03:00:00Z), not the open season of the file.
  beforeEach(() => {
    resetEngineScheduleForTests()
    resetServerClock()
  })
  afterEach(resetServerClock)

  it('keeps them closed to everybody one millisecond before the start and opens them at the start', () => {
    const startsAt = ENGINE_VERSION_STARTS_AT_MS
    expect(new Date(startsAt).toISOString()).toBe('2026-11-30T03:00:00.000Z')
    for (const [league, mode] of SEASON_7) {
      for (const paid of [false, true]) {
        expect(competitionAccess(league, mode, paid, startsAt - 1), `${league}/${paid}`).toEqual(closed)
        expect(canEnterCompetition(league, mode, paid, startsAt - 1), `${league}/${paid}`).toBe(false)
        expect(dailyChallengeAccess(league, mode, paid, startsAt - 1), `${league}/${paid}`).toEqual(closed)
        expect(competitionAccess(league, mode, paid, 0), `${league}/${paid}`).toEqual(closed)
      }
      // From the start on: the leagues are free in solo, the Copa Sudamericana is a member cup.
      const memberCup = league === 'sudamericana'
      for (const now of [startsAt, startsAt + DAY, Date.UTC(2030, 0, 1)]) {
        expect(competitionAccess(league, mode, false, now), `${league}/${now}`).toMatchObject({ phase: memberCup ? 'members' : 'public', canEnter: !memberCup, shouldUpsell: memberCup, disabled: false })
        expect(competitionAccess(league, mode, true, now).canEnter, `${league}/${now}`).toBe(true)
        expect(dailyChallengeAccess(league, mode, false, now).canEnter, `${league}/${now}`).toBe(true)
      }
    }
  })

  it('makes the Libertadores a member cup in solo play at the same start, and for good', () => {
    const startsAt = ENGINE_VERSION_STARTS_AT_MS
    const open = { phase: 'public', canEnter: true, requiresMembership: false, shouldUpsell: false, disabled: false, publicAt: LIB_PUBLIC_AT }
    const memberCup = { phase: 'members', requiresMembership: true, disabled: false, publicAt: null }
    // Until the last millisecond of season 6 everybody starts a campaign.
    for (const now of [launchDate(LIB_PUBLIC_AT, 'LIB_PUBLIC_AT'), Date.UTC(2026, 10, 20), startsAt - 1]) {
      for (const paid of [false, true]) {
        expect(competitionAccess('libertadores', 'libertadores', paid, now), `${paid}/${now}`).toEqual(open)
      }
    }
    // From the start of season 7 on, with no end: a member starts one, a free player meets the offer.
    for (const now of [startsAt, startsAt + DAY, Date.UTC(2026, 11, 21, 3), Date.UTC(2030, 0, 1)]) {
      expect(competitionAccess('libertadores', 'libertadores', false, now), String(now)).toEqual({ ...memberCup, canEnter: false, shouldUpsell: true })
      expect(competitionAccess('libertadores', 'libertadores', true, now), String(now)).toEqual({ ...memberCup, canEnter: true, shouldUpsell: false })
      expect(canEnterCompetition('libertadores', 'libertadores', false, now), String(now)).toBe(false)
      expect(libertadoresIsMemberCup(now), String(now)).toBe(true)
    }
    expect(libertadoresIsMemberCup(startsAt - 1)).toBe(false)
    expect(LIBERTADORES_MEMBER_CUP_ENGINE_VERSION).toBe(ENGINE_VERSION)
  })

  it('keeps the Libertadores of the Daily Challenge open to everybody on both sides of the start', () => {
    const startsAt = ENGINE_VERSION_STARTS_AT_MS
    for (const now of [startsAt - DAY, startsAt - 1, startsAt, startsAt + DAY, Date.UTC(2030, 0, 1)]) {
      for (const paid of [false, true]) {
        expect(dailyChallengeAccess('libertadores', 'libertadores', paid, now), `${paid}/${now}`).toMatchObject({
          phase: 'public', canEnter: true, requiresMembership: false, shouldUpsell: false, disabled: false,
        })
      }
    }
  })

  it('leaves the other competitions as they were when the Libertadores turns', () => {
    const startsAt = ENGINE_VERSION_STARTS_AT_MS
    for (const [league, mode] of [
      ['brasileirao', 'roundRobin'], ['brasileirao', 'knockout2002'], ['brasileirao', 'copadobrasil'], ['brasileirao2026', 'roundRobin'],
      ['english', 'roundRobin'], ['english', 'facup'], ['selecoes', 'worldcup'], ['wc2026', 'worldcup'],
      ['champions', 'champions'], ['copaamerica', 'copaamerica'], ['clubworldcup', 'clubworldcup'],
      ['euro', 'euro'], ['brasileirao', 'season'], ['english', 'season'],
    ] as const) {
      expect(competitionAccess(league, mode, false, startsAt), `${league}/${mode}`).toEqual(competitionAccess(league, mode, false, startsAt - 1))
      expect(competitionAccess(league, mode, true, startsAt), `${league}/${mode}`).toEqual(competitionAccess(league, mode, true, startsAt - 1))
    }
  })

  it('turns the Libertadores on the server clock, like the launch of the new competitions', () => {
    const startsAt = ENGINE_VERSION_STARTS_AT_MS
    // A device one hour behind: at its 23h00 of the eve the server is already in season 7.
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(startsAt - 3_600_000)
      noteServerTime(new Date(startsAt).toISOString(), Date.now(), Date.now())
      expect(competitionAccess('libertadores', 'libertadores', false, Date.now())).toMatchObject({ phase: 'members', shouldUpsell: true })
      // A device one hour ahead: at its 0h30 the server is still in season 6.
      resetServerClock()
      vi.setSystemTime(startsAt + 1_800_000)
      noteServerTime(new Date(startsAt - 1_800_000).toISOString(), Date.now(), Date.now())
      expect(competitionAccess('libertadores', 'libertadores', false, Date.now())).toMatchObject({ phase: 'public', canEnter: true })
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps the unreleased flag above the member rule', () => {
    launchFlags.libertadoresReady = false
    expect(competitionAccess('libertadores', 'libertadores', true, ENGINE_VERSION_STARTS_AT_MS)).toMatchObject({ phase: 'soon', canEnter: false, disabled: true })
  })

  it('leaves the competitions of the earlier engine versions out of it', () => {
    for (const now of [0, ENGINE_VERSION_STARTS_AT_MS - 1, ENGINE_VERSION_STARTS_AT_MS]) {
      expect(competitionAccess('english', 'roundRobin', false, now).canEnter, String(now)).toBe(true)
      expect(competitionAccess('selecoes', 'worldcup', false, now).canEnter, String(now)).toBe(true)
      expect(competitionAccess('euro', 'euro', false, now), String(now)).toMatchObject({ phase: 'members', shouldUpsell: true })
    }
  })

  it('follows the start the server reports', async () => {
    const moved = ENGINE_VERSION_STARTS_AT_MS + 7 * DAY
    noteServerEngineSchedule({ version: ENGINE_VERSION, startsAt: new Date(moved).toISOString() })
    expect(competitionAccess('bundesliga', 'roundRobin', true, ENGINE_VERSION_STARTS_AT_MS + DAY)).toEqual(closed)
    expect(competitionAccess('bundesliga', 'roundRobin', true, moved - 1)).toEqual(closed)
    expect(competitionAccess('bundesliga', 'roundRobin', true, moved).canEnter).toBe(true)
    // The Libertadores turns with it: free until the moved start.
    expect(competitionAccess('libertadores', 'libertadores', false, moved - 1).canEnter).toBe(true)
    expect(competitionAccess('libertadores', 'libertadores', false, moved)).toMatchObject({ phase: 'members', canEnter: false, shouldUpsell: true })
    // The two helpers of the other files still move it both ways.
    await closeSeason7()
    expect(competitionAccess('bundesliga', 'roundRobin', true, Date.UTC(2030, 0, 1))).toEqual(closed)
    await openSeason7()
    expect(competitionAccess('bundesliga', 'roundRobin', true, Date.UTC(2026, 5, 1)).canEnter).toBe(true)
  })

  it('reads the instant on the server clock: a device one day ahead opens with everybody else', () => {
    // `now` is the clock of the device (Date.now() at every caller). The server is one day behind it.
    const device = Date.now()
    noteServerTime(new Date(device - DAY).toISOString(), device, device)
    const startsAt = ENGINE_VERSION_STARTS_AT_MS
    expect(competitionAccess('bundesliga', 'roundRobin', true, startsAt + 3_600_000)).toEqual(closed)
    expect(competitionAccess('bundesliga', 'roundRobin', true, startsAt + DAY - 1)).toEqual(closed)
    expect(competitionAccess('bundesliga', 'roundRobin', true, startsAt + DAY).canEnter).toBe(true)
  })
})
