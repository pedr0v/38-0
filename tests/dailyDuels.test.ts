import { describe, expect, it, vi } from 'vitest'

// These tests cover the historical queue. Calendar replacements have separate replay tests.
vi.mock('../src/data/dailyDuelCalendar', () => ({ DAILY_DUEL_CALENDAR: [] }))
import type { League, Squad } from '../src/data/types'
import {
  DAILY_DUEL_CUTOVER_DAY_INDEX,
  DAILY_DUEL_EXTRA_FIRST_DAY_INDEX,
  DAILY_DUEL_EXTRA_SCHEDULE,
  DAILY_DUEL_POOLS,
  DAILY_DUEL_POOLS_V2,
  DAILY_DUEL_RIVALRIES_V2,
  DAILY_DUEL_SCHEDULE,
  DUEL_QUEUE_DAY_INDEX,
  DUEL_ROTATION_V2_DAY_INDEX,
  dailyDuelDayIndexForDate,
  dailyDuelPlanForDay,
  dailyDuelPlanIsEqualized,
  dailyDuelRivalryForDay,
  dailyDuelPoolForDay,
  dailyDuelExtraDayIndexForDate,
  curatedDuelPositionsForDay,
  dailyDuelFormationForDay,
  dailyDuelFormationPositions,
  DAILY_DUEL_FORMATION_V2_DAY_INDEX,
  duelQueueIndexForDay,
  dailyExtraDuelRivalryForDay,
  dailyExtraDuelPoolForDay,
  fallbackDailyExtraDuelForPool,
  fallbackDailyDuelForPool,
  resolveDailyExtraDuel,
  resolveDailyDuel,
  scheduledDailyDuelForDay,
  scheduledDailyExtraDuelForDay,
  type DailyDuelPlan,
  type DailyDuelSlot,
} from '../src/data/dailyDuels'
import { challengeDayIndex, dailyChallengeFor } from '../src/engine/daily'
import { POOLS } from './harness'

const loadedPools = new Map<League, Squad[]>()

const poolData = (pool: League): Squad[] => {
  const cached = loadedPools.get(pool)
  if (cached) return cached
  const squads = POOLS[pool]()
  loadedPools.set(pool, squads)
  return squads
}

function expectResolvedPlayers(duel: ReturnType<typeof resolveDailyDuel>, squads: Squad[]): void {
  expect(duel.equalized).toBe(duel.A.overall === duel.B.overall)
  for (const side of ['A', 'B'] as const) {
    const ref = duel[side]
    const squad = squads.find((candidate) => candidate.id === ref.squadId)
    expect(squad, `${duel.pool}/${ref.squadId}`).toBeDefined()
    const player = squad!.players.find((candidate) => candidate.name === ref.playerName)
    expect(player, `${duel.pool}/${ref.squadId}/${ref.playerName}`).toBeDefined()
    expect(ref.originalOverall).toBe(player!.overall)
    if (duel.equalized) expect(ref.overall).toBe(duel.equalizedOverall)
  }
}

function fallbackSquad(id: string, overalls: readonly number[]): Squad {
  return {
    id,
    year: 2026,
    club: id,
    shortName: id,
    title: id,
    titleType: 'wcicon',
    league: 'selecoes',
    colors: { primary: '#000000', secondary: '#ffffff' },
    curiosity: id,
    players: overalls.map((overall, index) => ({
      name: `${id}-${index}`,
      pos: ['CA' as const],
      overall,
      facts: { role: 'titular' },
    })),
  }
}

function lexicalCompare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

function rivalryKey(A: string, B: string): string {
  return [A, B].sort(lexicalCompare).join(' / ')
}

function duelKey(duel: ReturnType<typeof resolveDailyDuel>): string {
  const sides = [
    `${duel.A.squadId} / ${duel.A.playerName}`,
    `${duel.B.squadId} / ${duel.B.playerName}`,
  ].sort(lexicalCompare)
  return `${duel.pool} / ${sides.join(' / ')}`
}

function frozenFingerprint(duel: ReturnType<typeof resolveDailyDuel>): string {
  return [duel.pool, duel.A.squadId, duel.B.squadId, duel.A.playerName, duel.B.playerName].join(' / ')
}

function dayIndexForQueueIndex(queueIndex: number, slot: DailyDuelSlot): number {
  let dayIndex = DUEL_ROTATION_V2_DAY_INDEX + queueIndex
  while (
    duelQueueIndexForDay(dayIndex, slot) < queueIndex
    || (slot === 'main' ? scheduledDailyDuelForDay(dayIndex) : scheduledDailyExtraDuelForDay(dayIndex)) !== undefined
  ) {
    dayIndex++
  }
  return dayIndex
}

// The positions the day's shape can field, or undefined before the widened-formation gate (where
// every shape covered every position anyway).
function allowedPositionsFor(dayIndex: number, pool: League, slot: DailyDuelSlot) {
  if (dayIndex < DAILY_DUEL_FORMATION_V2_DAY_INDEX) return undefined
  return dailyDuelFormationPositions(dailyDuelFormationForDay(dayIndex, pool, slot, false))
}

function topFivePlayers(squad: Squad, allowed?: ReadonlySet<string>) {
  return [...squad.players]
    .filter((player) => !allowed || player.pos.some((position) => allowed.has(position)))
    .sort((a, b) => b.overall - a.overall || lexicalCompare(a.name, b.name))
    .slice(0, 5)
}

// `allowed` is the set of positions the day's formation can field. From the widened-formation gate
// the pair is drawn only from players that fit, so fairness must be judged against that same subset —
// the closest pair overall may include a winger the shape has no slot for.
function expectFairFallback(
  duel: ReturnType<typeof resolveDailyDuel>,
  squads: Squad[],
  allowed?: ReadonlySet<string>,
): void {
  expect(duel.source).toBe('fallback')
  expect(duel.A.squadId).not.toBe(duel.B.squadId)
  expectResolvedPlayers(duel, squads)
  expect(duel.A.overall).toBe(duel.B.overall)
  const actualGap = Math.abs(duel.A.originalOverall - duel.B.originalOverall)
  if (actualGap <= 3) return

  const squadA = squads.find((squad) => squad.id === duel.A.squadId)!
  const squadB = squads.find((squad) => squad.id === duel.B.squadId)!
  const minimumStarGap = Math.min(...topFivePlayers(squadA, allowed).flatMap((playerA) => (
    topFivePlayers(squadB, allowed).map((playerB) => Math.abs(playerA.overall - playerB.overall))
  )))
  expect(minimumStarGap).toBeGreaterThan(3)
  expect(actualGap).toBe(minimumStarGap)
}

const FROZEN_DUEL_FINGERPRINTS = [
  {
    date: '2026-07-17',
    main: 'wc2026 / 2026-argentina / 2026-spain / Emiliano Martínez / Unai Simón',
    extra: 'selecoes / 1970-brazil / 1986-argentina / Pelé / Diego Maradona',
  },
  {
    date: '2026-07-18',
    main: 'wc2026 / 2026-argentina / 2026-spain / Enzo Fernández / Rodri',
    extra: 'wc2026 / 2026-england / 2026-france / Jude Bellingham / Kylian Mbappé',
  },
  {
    date: '2026-07-19',
    main: 'wc2026 / 2026-argentina / 2026-spain / Lionel Messi / Lamine Yamal',
    extra: 'champions / 2011-barcelona / 2017-real-madrid / Lionel Messi / Cristiano Ronaldo',
  },
  {
    date: '2026-07-20',
    main: 'selecoes / 1966-england / 1990-west-germany / Gordon Banks / Andreas Brehme',
    extra: 'champions / 2005-milan / 2005-liverpool / Andrea Pirlo / Sami Hyypia',
  },
  {
    date: '2026-07-21',
    main: 'selecoes / 1986-argentina / 1970-brazil / Diego Maradona / Pelé',
    extra: 'brasileirao / 2016-santos-vice / 2022-flamengo-lib / Gabigol / Pedro',
  },
  {
    date: '2026-07-22',
    main: 'libertadores / 2005-sao-paulo-lib / 2005-athletico-pr-lib-vice / Amoroso / Aloísio Chulapa',
    extra: 'brasileirao2026 / 2026-corinthians / 2026-sao-paulo / André / Marcos Antônio',
  },
  {
    date: '2026-07-23',
    main: 'champions / 2013-bayern-munich / 2013-borussia-dortmund / Bastian Schweinsteiger / Ilkay Gundogan',
    extra: 'english / 2024-arsenal / 2024-man-city / Bukayo Saka / Kevin De Bruyne',
  },
  {
    date: '2026-07-24',
    main: 'brasileirao / 1993-palmeiras / 1990-corinthians / César Sampaio / Neto',
    extra: 'selecoes / 1974-netherlands / 1974-west-germany / Johan Cruyff / Franz Beckenbauer',
  },
  {
    date: '2026-07-25',
    main: 'brasileirao2026 / 2026-atletico-mg / 2026-cruzeiro / Renan Lodi / Matheus Pereira',
    extra: 'wc2026 / 2026-brazil / 2026-argentina / Vinícius Júnior / Lionel Messi',
  },
  {
    date: '2026-07-26',
    main: 'english / 2024-man-city / 2024-man-united / Ederson / Bruno Fernandes',
    extra: 'libertadores / 1960-penarol-lib / 1988-nacional-lib / Luis Cubilla / Jorge Seré',
  },
  {
    date: '2026-07-27',
    main: 'selecoes / 2010-spain / 2006-france / Andrés Iniesta / Zinedine Zidane',
    extra: 'champions / 2008-man-united / 2008-chelsea / Wayne Rooney / Didier Drogba',
  },
  {
    date: '2026-07-28',
    main: 'wc2026 / 2026-germany / 2026-netherlands / Florian Wirtz / Virgil van Dijk',
    extra: 'brasileirao / 1983-gremio-lib / 1976-internacional / De León / Falcão',
  },
  {
    date: '2026-07-29',
    main: 'libertadores / 1991-colo-colo-lib / 2011-universidad-de-chile-lib / Daniel Morón / Eugenio Mena',
    extra: 'brasileirao2026 / 2026-flamengo / 2026-palmeiras / Pedro / Vitor Roque',
  },
  {
    date: '2026-07-30',
    main: 'euro / 2004-greece / 1992-denmark / Theodoros Zagorakis / Henrik Larsen',
    extra: 'english / 2019-liverpool / 2019-man-city / Mohamed Salah / Kevin De Bruyne',
  },
  {
    date: '2026-07-31',
    main: 'brasileirao / 1992-flamengo / 1997-vasco / Júnior / Edmundo',
    extra: 'euro / 2004-greece / 1992-denmark / Angelos Charisteas / Brian Laudrup',
  },
  {
    date: '2026-08-01',
    main: 'brasileirao2026 / 2026-gremio / 2026-internacional / Carlos Vinícius / Alexandro Bernabei',
    extra: 'euro / 2004-greece / 1992-denmark / Antonios Nikopolidis / Peter Schmeichel',
  },
  {
    date: '2026-08-02',
    main: 'english / 2019-arsenal / 2019-tottenham / Pierre-Emerick Aubameyang / Christian Eriksen',
    extra: 'libertadores / 2007-boca-juniors-lib / 2018-river-plate-lib / Hugo Ibarra / Franco Armani',
  },
  {
    date: '2026-08-03',
    main: 'selecoes / 1970-brazil / 1986-argentina / Pelé / Diego Maradona',
    extra: 'champions / 2013-bayern-munich / 2013-borussia-dortmund / Bastian Schweinsteiger / Ilkay Gundogan',
  },
  {
    date: '2026-08-04',
    main: 'brasileirao / 1999-juventude / 1999-atletico-mg-vice / Capone / Marques',
    extra: 'selecoes / 1938-italy / 1938-hungary / Silvio Piola / György Sárosi',
  },
] as const

const QUEUED_DUEL_FINGERPRINTS = [
  {
    date: '2026-08-05',
    main: 'brasileirao / 1986-sao-paulo / 1986-guarani-vice / Oscar / João Paulo',
    extra: 'wc2026 / 2026-mexico / 2026-canada / Edson Alvarez / Alphonso Davies',
  },
  {
    date: '2026-08-06',
    main: 'brasileirao / 2005-internacional-vice / 2005-corinthians / Tinga / Fábio Costa',
    extra: 'brasileirao / 2005-corinthians / 2005-internacional-vice / Tevez / Fernandão',
  },
  {
    date: '2026-08-07',
    main: 'english / 2023-man-city / 2023-arsenal / Kevin De Bruyne / Martin Odegaard',
    extra: 'brasileirao2026 / 2026-gremio / 2026-internacional / Arthur Melo / Alan Patrick',
  },
  {
    date: '2026-08-08',
    main: 'champions / 1994-milan / 1994-barcelona / Paolo Maldini / Ronald Koeman',
    extra: 'brasileirao / 1995-botafogo / 1984-fluminense / Túlio / Romerito',
  },
  {
    date: '2026-08-09',
    main: 'euro / 1996-germany / 1996-czech-republic / Oliver Bierhoff / Patrik Berger',
    extra: 'wc2026 / 2026-mexico / 2026-canada / Edson Alvarez / Alphonso Davies',
  },
  {
    date: '2026-08-10',
    main: 'english / 2023-man-city / 2023-arsenal / Ruben Dias / Martin Odegaard',
    extra: 'libertadores / 2011-santos-lib / 2011-penarol-lib / Elano / Sebastián Sosa',
  },
  {
    date: '2026-08-11',
    main: 'champions / 1994-milan / 1994-barcelona / Alessandro Costacurta / Ronald Koeman',
    extra: 'brasileirao / 2010-fluminense / 2010-cruzeiro-vice / Deco / Montillo',
  },
  {
    date: '2026-08-12',
    main: 'brasileirao2026 / 2026-cruzeiro / 2026-flamengo / Kaio Jorge / Pedro',
    extra: 'brasileirao / 2014-cruzeiro / 2022-flamengo-lib / Everton Ribeiro / Everton Ribeiro',
  },
] as const

describe('Daily Duel data', () => {
  it('resolves every hand-authored schedule entry by exact squad id and player name', () => {
    expect(new Set(DAILY_DUEL_SCHEDULE.map((entry) => entry.date)).size).toBe(DAILY_DUEL_SCHEDULE.length)
    for (const entry of DAILY_DUEL_SCHEDULE) {
      const squads = poolData(entry.pool)
      const duel = resolveDailyDuel(dailyDuelDayIndexForDate(entry.date), squads)
      expect(duel).toMatchObject({
        pool: entry.pool,
        source: 'schedule',
        A: entry.A,
        B: entry.B,
      })
      expectResolvedPlayers(duel, squads)
    }
  })

  it('resolves hand-authored per-side overalls without equalizing them', () => {
    const dayIndex = dailyDuelDayIndexForDate('2026-08-04')
    const duel = resolveDailyDuel(dayIndex, poolData('brasileirao'))

    expect(dailyDuelPlanIsEqualized(dailyDuelPlanForDay(dayIndex))).toBe(false)
    expect(duel.equalizedOverall).toBe(81.5)
    expect(duel.equalized).toBe(false)
    expect([duel.A.overall, duel.B.overall]).toEqual([82, 86])
  })

  it('rejects a scheduled plan that sets a per-side overall on only one side', () => {
    const dayIndex = dailyDuelDayIndexForDate('2026-08-04')
    const validPlan = dailyDuelPlanForDay(dayIndex)
    const invalidPlan = {
      ...validPlan,
      scheduled: {
        ...validPlan.scheduled,
        B: {
          squadId: validPlan.scheduled!.B.squadId,
          playerName: validPlan.scheduled!.B.playerName,
        },
      },
    } as unknown as DailyDuelPlan

    expect(() => dailyDuelPlanIsEqualized(invalidPlan)).toThrow(
      'Daily Duel brasileirao: scheduled 2026-08-04 must set per-side overall on both sides or neither',
    )
  })

  it('pins both 2026-08-04 duels and keeps the main seeded challenge config unchanged', () => {
    const dayIndex = dailyDuelDayIndexForDate('2026-08-04')
    const squads = poolData('brasileirao')
    const duel = resolveDailyDuel(dayIndex, squads)
    const entry = DAILY_DUEL_SCHEDULE.find((candidate) => candidate.date === '2026-08-04')

    expect(entry).toMatchObject({
      A: { squadId: '1999-juventude', playerName: 'Capone', overall: 82 },
      B: { squadId: '1999-atletico-mg-vice', playerName: 'Marques', overall: 86 },
    })
    expect('equalizedOverall' in entry!).toBe(false)

    expect(duel).toMatchObject({
      dayIndex,
      pool: 'brasileirao',
      source: 'schedule',
      equalizedOverall: 81.5,
      equalized: false,
      A: {
        squadId: '1999-juventude',
        playerName: 'Capone',
        originalOverall: 76,
        overall: 82,
      },
      B: {
        squadId: '1999-atletico-mg-vice',
        playerName: 'Marques',
        originalOverall: 87,
        overall: 86,
      },
    })
    expectResolvedPlayers(duel, squads)
    expect(dailyChallengeFor('wc', dayIndex)).toMatchObject({
      league: 'brasileirao',
      mode: 'copadobrasil',
      formationId: '4-3-3',
      style: 'defensive',
      stars: false,
      encyclopedia: true,
    })

    const extra = resolveDailyExtraDuel(dayIndex, poolData('selecoes'))
    expect(extra).toEqual({
      dayIndex,
      pool: 'selecoes',
      source: 'fallback',
      equalizedOverall: 90.5,
      equalized: true,
      A: {
        squadId: '1938-italy',
        playerName: 'Silvio Piola',
        originalOverall: 91,
        overall: 90.5,
      },
      B: {
        squadId: '1938-hungary',
        playerName: 'György Sárosi',
        originalOverall: 90,
        overall: 90.5,
      },
    })
  })

  it('keeps an equalizedOverall-only entry identical and marked equalized', () => {
    const entry = DAILY_DUEL_EXTRA_SCHEDULE.find((candidate) => candidate.date === '2026-07-19')
    expect(entry).toMatchObject({ equalizedOverall: 96 })
    expect('overall' in entry!.A).toBe(false)
    expect('overall' in entry!.B).toBe(false)

    const duel = resolveDailyExtraDuel(
      dailyDuelExtraDayIndexForDate('2026-07-19'),
      poolData('champions'),
    )
    expect(duel.equalized).toBe(true)
    expect([duel.A.overall, duel.B.overall]).toEqual([96, 96])
  })

  it('resolves all three scheduled Euro duels with default averaging or a fixed OVR override', () => {
    const squads = poolData('euro')
    const assertEuroDuel = (
      slot: 'main' | 'extra',
      date: string,
      playerA: string,
      playerB: string,
      equalizedOverallOverride?: number,
    ) => {
      const schedule = slot === 'main' ? DAILY_DUEL_SCHEDULE : DAILY_DUEL_EXTRA_SCHEDULE
      const entry = schedule.find((candidate) => candidate.date === date)
      expect(entry).toMatchObject({
        date,
        pool: 'euro',
        A: { squadId: '2004-greece', playerName: playerA },
        B: { squadId: '1992-denmark', playerName: playerB },
      })
      if (equalizedOverallOverride === undefined) {
        expect('equalizedOverall' in entry!).toBe(false)
      } else {
        expect(entry).toMatchObject({ equalizedOverall: equalizedOverallOverride })
      }
      const dayIndex = slot === 'main'
        ? dailyDuelDayIndexForDate(date)
        : dailyDuelExtraDayIndexForDate(date)
      const duel = slot === 'main'
        ? resolveDailyDuel(dayIndex, squads)
        : resolveDailyExtraDuel(dayIndex, squads)
      const equalizedOverall = equalizedOverallOverride
        ?? (duel.A.originalOverall + duel.B.originalOverall) / 2
      expect(duel).toMatchObject({
        pool: 'euro',
        source: 'schedule',
        A: { squadId: '2004-greece', playerName: playerA, overall: equalizedOverall },
        B: { squadId: '1992-denmark', playerName: playerB, overall: equalizedOverall },
        equalizedOverall,
      })
      expectResolvedPlayers(duel, squads)
    }

    assertEuroDuel('main', '2026-07-30', 'Theodoros Zagorakis', 'Henrik Larsen')
    assertEuroDuel('extra', '2026-07-31', 'Angelos Charisteas', 'Brian Laudrup')
    assertEuroDuel('extra', '2026-08-01', 'Antonios Nikopolidis', 'Peter Schmeichel', 85)
  })

  it('resolves the first extra schedule as Bellingham versus Mbappé with equalized OVR', () => {
    expect(new Set(DAILY_DUEL_EXTRA_SCHEDULE.map((entry) => entry.date)).size).toBe(DAILY_DUEL_EXTRA_SCHEDULE.length)
    const entry = DAILY_DUEL_EXTRA_SCHEDULE.find((candidate) => candidate.date === '2026-07-18')
    expect(entry).toBeDefined()
    expect('equalizedOverall' in entry!).toBe(false)
    const squads = poolData('wc2026')
    const duel = resolveDailyExtraDuel(DAILY_DUEL_EXTRA_FIRST_DAY_INDEX, squads)

    expect(duel).toMatchObject({
      pool: 'wc2026',
      source: 'schedule',
      A: { squadId: '2026-england', playerName: 'Jude Bellingham' },
      B: { squadId: '2026-france', playerName: 'Kylian Mbappé' },
    })
    const averagedOverall = (duel.A.originalOverall + duel.B.originalOverall) / 2
    expect(duel.equalizedOverall).toBe(averagedOverall)
    expect([duel.A.overall, duel.B.overall]).toEqual([averagedOverall, averagedOverall])
    expectResolvedPlayers(duel, squads)
  })

  it('resolves the 2026-07-19 extra schedule as Messi versus Cristiano at fixed 96 OVR', () => {
    const squads = poolData('champions')
    const dayIndex = dailyDuelExtraDayIndexForDate('2026-07-19')
    const duel = resolveDailyExtraDuel(dayIndex, squads)

    expect(duel).toMatchObject({
      dayIndex,
      pool: 'champions',
      source: 'schedule',
      equalizedOverall: 96,
      A: {
        squadId: '2011-barcelona',
        playerName: 'Lionel Messi',
        flag: '🇦🇷',
        overall: 96,
      },
      B: {
        squadId: '2017-real-madrid',
        playerName: 'Cristiano Ronaldo',
        flag: '🇵🇹',
        overall: 96,
      },
    })
    expectResolvedPlayers(duel, squads)
  })

  it('resolves both 2026-07-21 schedules from their exact squads at averaged OVR', () => {
    const mainDayIndex = dailyDuelDayIndexForDate('2026-07-21')
    const mainSquads = poolData('selecoes')
    const main = resolveDailyDuel(mainDayIndex, mainSquads)
    expect(main).toMatchObject({
      pool: 'selecoes',
      source: 'schedule',
      equalizedOverall: 98.5,
      A: {
        squadId: '1986-argentina',
        playerName: 'Diego Maradona',
        flag: '🇦🇷',
        originalOverall: 98,
        overall: 98.5,
      },
      B: {
        squadId: '1970-brazil',
        playerName: 'Pelé',
        flag: '🇧🇷',
        originalOverall: 99,
        overall: 98.5,
      },
    })
    expectResolvedPlayers(main, mainSquads)

    const extraDayIndex = dailyDuelExtraDayIndexForDate('2026-07-21')
    const extraSquads = poolData('brasileirao')
    const extra = resolveDailyExtraDuel(extraDayIndex, extraSquads)
    expect(extra).toMatchObject({
      pool: 'brasileirao',
      source: 'schedule',
      equalizedOverall: 87,
      A: {
        squadId: '2016-santos-vice',
        playerName: 'Gabigol',
        originalOverall: 86,
        overall: 87,
      },
      B: {
        squadId: '2022-flamengo-lib',
        playerName: 'Pedro',
        originalOverall: 88,
        overall: 87,
      },
    })
    expectResolvedPlayers(extra, extraSquads)
  })

  it('preserves the exact pre-gate 2026-07-20 fallback resolution for both slots', () => {
    const dayIndex = dailyDuelDayIndexForDate('2026-07-20')
    expect(dayIndex).toBe(20654)
    expect(resolveDailyDuel(dayIndex, poolData('selecoes'))).toEqual({
      dayIndex,
      pool: 'selecoes',
      source: 'fallback',
      equalizedOverall: 90,
      equalized: true,
      A: {
        squadId: '1966-england',
        playerName: 'Gordon Banks',
        originalOverall: 90,
        overall: 90,
      },
      B: {
        squadId: '1990-west-germany',
        playerName: 'Andreas Brehme',
        originalOverall: 90,
        overall: 90,
      },
    })
    expect(resolveDailyExtraDuel(dayIndex, poolData('champions'))).toEqual({
      dayIndex,
      pool: 'champions',
      source: 'fallback',
      equalizedOverall: 82.5,
      equalized: true,
      A: {
        squadId: '2005-milan',
        playerName: 'Andrea Pirlo',
        originalOverall: 82,
        overall: 82.5,
      },
      B: {
        squadId: '2005-liverpool',
        playerName: 'Sami Hyypia',
        originalOverall: 83,
        overall: 82.5,
      },
    })
  })

  it('caps post-gate fallback pairs at three OVR and deterministically uses the minimum gap otherwise', () => {
    const dayIndex = dailyDuelDayIndexForDate('2026-07-21')
    const rivalry = dailyDuelRivalryForDay(dayIndex, 'selecoes')
    const cappedSquads = [
      fallbackSquad(rivalry.A, [99, 92, 91, 90, 89]),
      fallbackSquad(rivalry.B, [95, 92, 91, 90, 89]),
    ]
    const capped = fallbackDailyDuelForPool(dayIndex, 'selecoes', cappedSquads)
    expect(capped).toMatchObject({
      A: { playerName: `${rivalry.A}-1`, originalOverall: 92 },
      B: { playerName: `${rivalry.B}-0`, originalOverall: 95 },
    })
    expect(Math.abs(capped.A.originalOverall - capped.B.originalOverall)).toBe(3)
    expect(fallbackDailyDuelForPool(dayIndex, 'selecoes', cappedSquads)).toEqual(capped)

    const noCappedPairSquads = [
      fallbackSquad(rivalry.A, [99, 98, 97, 96, 95]),
      fallbackSquad(rivalry.B, [90, 89, 88, 87, 86]),
    ]
    const minimumGap = fallbackDailyDuelForPool(dayIndex, 'selecoes', noCappedPairSquads)
    expect(minimumGap).toMatchObject({
      A: { playerName: `${rivalry.A}-4`, originalOverall: 95 },
      B: { playerName: `${rivalry.B}-0`, originalOverall: 90 },
    })
    expect(Math.abs(minimumGap.A.originalOverall - minimumGap.B.originalOverall)).toBe(5)
    expect(fallbackDailyDuelForPool(dayIndex, 'selecoes', noCappedPairSquads)).toEqual(minimumGap)
  })

  it('keeps a real post-gate fallback matchup within the raw three-point cap', () => {
    const dayIndex = dailyDuelDayIndexForDate('2026-07-23')
    const pool = dailyDuelPoolForDay(dayIndex)
    const duel = resolveDailyDuel(dayIndex, poolData(pool))
    expect(duel.source).toBe('fallback')
    expect(Math.abs(duel.A.originalOverall - duel.B.originalOverall)).toBeLessThanOrEqual(3)
  })

  it('gates rotation v2 and the per-slot queues on their exact protected dates', () => {
    expect(DUEL_ROTATION_V2_DAY_INDEX).toBe(dailyDuelDayIndexForDate('2026-08-04'))
    expect(DUEL_QUEUE_DAY_INDEX).toBe(dailyDuelDayIndexForDate('2026-08-05'))
    expect(dailyDuelDayIndexForDate('2026-08-04')).toBe(dailyDuelExtraDayIndexForDate('2026-08-04'))

    const preGate = dailyDuelDayIndexForDate('2026-08-03')
    expect(duelQueueIndexForDay(preGate, 'main')).toBe(-1)
    expect(duelQueueIndexForDay(preGate, 'extra')).toBe(-1)
    expect(duelQueueIndexForDay(DUEL_ROTATION_V2_DAY_INDEX, 'main')).toBe(0)
    expect(duelQueueIndexForDay(DUEL_ROTATION_V2_DAY_INDEX, 'extra')).toBe(0)
    expect(duelQueueIndexForDay(DUEL_QUEUE_DAY_INDEX, 'main')).toBe(0)
    expect(duelQueueIndexForDay(DUEL_QUEUE_DAY_INDEX, 'extra')).toBe(1)
    // Far-future queue index = elapsed calendar days minus every curated insertion before it, since
    // each insertion postpones that slot's queue by exactly one day. Derived from the schedule so
    // the assertion keeps describing the rule rather than a snapshot of today's entry count.
    const mainInsertions = DAILY_DUEL_SCHEDULE
      .filter((entry) => dailyDuelDayIndexForDate(entry.date) >= DUEL_ROTATION_V2_DAY_INDEX).length
    const extraInsertions = DAILY_DUEL_EXTRA_SCHEDULE
      .filter((entry) => dailyDuelExtraDayIndexForDate(entry.date) >= DUEL_ROTATION_V2_DAY_INDEX).length
    // calendarIndex there is 100_000 for both slots (the day is DUEL_ROTATION_V2_DAY_INDEX + 100_000).
    expect(duelQueueIndexForDay(DUEL_QUEUE_DAY_INDEX + 99_999, 'main')).toBe(100_000 - mainInsertions)
    expect(duelQueueIndexForDay(DUEL_QUEUE_DAY_INDEX + 99_999, 'extra')).toBe(100_000 - extraInsertions)
  })

  it('preserves explicit fingerprints for both slots from 2026-07-17 through 2026-08-04', () => {
    for (const expected of FROZEN_DUEL_FINGERPRINTS) {
      const mainDayIndex = dailyDuelDayIndexForDate(expected.date)
      const mainPool = dailyDuelPoolForDay(mainDayIndex)
      expect(frozenFingerprint(resolveDailyDuel(mainDayIndex, poolData(mainPool))), `${expected.date} main`)
        .toBe(expected.main)

      const extraDayIndex = dailyDuelExtraDayIndexForDate(expected.date)
      const extraPool = dailyExtraDuelPoolForDay(extraDayIndex)
      expect(frozenFingerprint(resolveDailyExtraDuel(extraDayIndex, poolData(extraPool))), `${expected.date} extra`)
        .toBe(expected.extra)
    }
  })

  it('pins the exact schedule entries that feed each queue insertion count', () => {
    // A retroactive schedule edit would rewrite already-played duels and fork replay verification.
    // Keep this explicit fingerprint current whenever the owner deliberately adds a new insertion.
    const mainInsertions = DAILY_DUEL_SCHEDULE
      .filter((entry) => dailyDuelDayIndexForDate(entry.date) >= DUEL_ROTATION_V2_DAY_INDEX)
      .map((entry) => entry.date)
    const extraInsertions = DAILY_DUEL_EXTRA_SCHEDULE
      .filter((entry) => dailyDuelExtraDayIndexForDate(entry.date) >= DUEL_ROTATION_V2_DAY_INDEX)
      .map((entry) => entry.date)

    // Every insertion here postpones the rest of that slot's queue by a day, so this list is the
    // audit trail: it must only ever grow, and only with days the owner deliberately curated.
    // Nothing may be inserted inside the CURRENT cycle — v2PoolDeck deranges the extra deck against
    // the main pools of the same 8-day cycle, so a late insertion rewrites the extra duel of days
    // already played in that cycle, forking their stored replays.
    expect(mainInsertions).toEqual([
      '2026-08-04', '2026-08-06', '2026-08-07', '2026-08-08', '2026-08-09',
      '2026-08-12', '2026-08-13', '2026-08-16', '2026-08-20', '2026-08-23',
    ])
    // 2026-08-05 is the history lock, not an editorial pick: it freezes the extra duel that was
    // already live so later insertions in the same cycle cannot rewrite it. Removing it silently
    // re-forks that day's replays.
    expect(extraInsertions).toEqual([
      '2026-08-05', '2026-08-06', '2026-08-07', '2026-08-08', '2026-08-12', '2026-08-15',
      '2026-08-16', '2026-08-19', '2026-08-21', '2026-08-22', '2026-08-23', '2026-08-24',
    ])
  })

  it('postpones only main after its 2026-08-04 insertion and keeps extra advancing', () => {
    for (const expected of QUEUED_DUEL_FINGERPRINTS) {
      const mainDayIndex = dailyDuelDayIndexForDate(expected.date)
      const mainPool = dailyDuelPoolForDay(mainDayIndex)
      const main = resolveDailyDuel(mainDayIndex, poolData(mainPool))
      // Same reasoning as the extra slot below: a curated day is served from the schedule, and the
      // fingerprint assertion is what actually protects the duel from moving.
      expect(main.source, `${expected.date} main source`)
        .toBe(scheduledDailyDuelForDay(mainDayIndex) ? 'schedule' : 'fallback')
      expect(frozenFingerprint(main), `${expected.date} main`).toBe(expected.main)
      expectResolvedPlayers(main, poolData(mainPool))

      const extraDayIndex = dailyDuelExtraDayIndexForDate(expected.date)
      const extraPool = dailyExtraDuelPoolForDay(extraDayIndex)
      const extra = resolveDailyExtraDuel(extraDayIndex, poolData(extraPool))
      // 2026-08-05 is served from the schedule now — it is the history lock that freezes the duel
      // that was already live so later insertions in cycle 0 cannot rewrite it. What must not move
      // is the DUEL, and the fingerprint below still asserts that byte for byte; only the provenance
      // changed from computed to pinned.
      expect(extra.source, `${expected.date} extra source`)
        .toBe(scheduledDailyExtraDuelForDay(extraDayIndex) ? 'schedule' : 'fallback')
      expect(frozenFingerprint(extra), `${expected.date} extra`).toBe(expected.extra)
      expectResolvedPlayers(extra, poolData(extraPool))
    }

    const august4 = dailyDuelExtraDayIndexForDate('2026-08-04')
    const august4Pool = dailyExtraDuelPoolForDay(august4)
    const august5 = dailyDuelExtraDayIndexForDate('2026-08-05')
    const august5Pool = dailyExtraDuelPoolForDay(august5)
    expect(frozenFingerprint(resolveDailyExtraDuel(august5, poolData(august5Pool))))
      .not.toBe(frozenFingerprint(resolveDailyExtraDuel(august4, poolData(august4Pool))))

    const main = resolveDailyDuel(august5, poolData('brasileirao'))
    expect(main).toMatchObject({
      pool: 'brasileirao',
      A: { squadId: '1986-sao-paulo', playerName: 'Oscar' },
      B: { squadId: '1986-guarani-vice', playerName: 'João Paulo' },
    })
  })


  it('keeps every curated pos hint identical to the real squad data', () => {
    // The formation draw trusts these hints to widen a curated day past the four safe shapes, and
    // it runs before any squad JSON loads — so a stale hint would silently field a winger in a
    // formation with no wing. This is the only thing standing between that hint and a lie.
    for (const [label, schedule] of [
      ['main', DAILY_DUEL_SCHEDULE],
      ['extra', DAILY_DUEL_EXTRA_SCHEDULE],
    ] as const) {
      for (const entry of schedule) {
        const squads = poolData(entry.pool)
        for (const side of ['A', 'B'] as const) {
          const ref = entry[side]
          const squad = squads.find((candidate) => candidate.id === ref.squadId)!
          const player = squad.players.find((candidate) => candidate.name === ref.playerName)!
          expect(ref.pos, `${label} ${entry.date} ${ref.playerName}: missing pos hint`).toBeDefined()
          expect([...ref.pos!].sort(), `${label} ${entry.date} ${ref.playerName}`)
            .toEqual([...player.pos].sort())
        }
      }
    }
  })

  it('never lands a curated pair in a formation that cannot field it', () => {
    for (const [slot, schedule] of [
      ['main', DAILY_DUEL_SCHEDULE],
      ['extra', DAILY_DUEL_EXTRA_SCHEDULE],
    ] as const) {
      for (const entry of schedule) {
        const dayIndex = slot === 'extra'
          ? dailyDuelExtraDayIndexForDate(entry.date)
          : dailyDuelDayIndexForDate(entry.date)
        if (dayIndex < DAILY_DUEL_FORMATION_V2_DAY_INDEX) continue
        const formationId = dailyDuelFormationForDay(
          dayIndex, entry.pool, slot, true, curatedDuelPositionsForDay(dayIndex, slot),
        )
        const slots = dailyDuelFormationPositions(formationId)!
        for (const side of ['A', 'B'] as const) {
          expect(
            entry[side].pos!.some((position) => slots.has(position)),
            `${entry.date} ${slot}: ${formationId} has no slot for ${entry[side].playerName}`,
          ).toBe(true)
        }
      }
    }
  })

  it('defines thirty unique, resolvable v2 rivalries for every pool', () => {
    for (const pool of DAILY_DUEL_POOLS_V2) {
      const rivalries = DAILY_DUEL_RIVALRIES_V2[pool]
      expect(rivalries, pool).toHaveLength(30)
      expect(new Set(rivalries.map(({ A, B }) => rivalryKey(A, B))).size, pool).toBe(rivalries.length)

      const squads = poolData(pool)
      for (const expected of rivalries) {
        expect(expected.A, `${pool}: ${expected.A} / ${expected.B}`).not.toBe(expected.B)
        const expectedKey = rivalryKey(expected.A, expected.B)
        let matchingDay: number | undefined
        for (let cycle = 0; cycle < rivalries.length; cycle++) {
          // Walk QUEUE indices, not raw calendar days. Each curated insertion pushes the queue one
          // day later, so a fixed calendar stride drifts out of step and stops visiting one slot
          // per cycle — which showed up as a rivalry that simply never appeared in the scan.
          const dayIndex = dayIndexForQueueIndex(
            (DUEL_QUEUE_DAY_INDEX - DUEL_ROTATION_V2_DAY_INDEX) + cycle * DAILY_DUEL_POOLS_V2.length,
            'main',
          )
          const actual = dailyDuelRivalryForDay(dayIndex, pool)
          if (rivalryKey(actual.A, actual.B) === expectedKey) matchingDay = dayIndex
        }
        expect(matchingDay, `${pool}: ${expectedKey}`).toBeDefined()
        const duel = fallbackDailyDuelForPool(matchingDay!, pool, squads)
        expect(rivalryKey(duel.A.squadId, duel.B.squadId)).toBe(expectedKey)
        expectFairFallback(duel, squads, allowedPositionsFor(matchingDay!, pool, 'main'))
      }
    }
  })

  it('keeps both independent v2 queue decks as boundary-separated permutations over 5000 cycles', () => {
    const expectedPools = [...DAILY_DUEL_POOLS_V2].sort(lexicalCompare)
    let previousMainLast: League | undefined
    let previousExtraLast: League | undefined
    for (let cycle = 0; cycle < 5000; cycle++) {
      const main: League[] = []
      const extra: League[] = []
      for (let offset = 0; offset < DAILY_DUEL_POOLS_V2.length; offset++) {
        const queueIndex = cycle * DAILY_DUEL_POOLS_V2.length + offset
        main.push(dailyDuelPoolForDay(dayIndexForQueueIndex(queueIndex, 'main')))
        extra.push(dailyExtraDuelPoolForDay(dayIndexForQueueIndex(queueIndex, 'extra')))
      }
      expect([...main].sort(lexicalCompare), `main cycle ${cycle}`).toEqual(expectedPools)
      expect([...extra].sort(lexicalCompare), `extra cycle ${cycle}`).toEqual(expectedPools)
      if (previousMainLast !== undefined) expect(main[0], `main boundary ${cycle}`).not.toBe(previousMainLast)
      if (previousExtraLast !== undefined) expect(extra[0], `extra boundary ${cycle}`).not.toBe(previousExtraLast)
      previousMainLast = main[main.length - 1]
      previousExtraLast = extra[extra.length - 1]
    }
  }, 120_000)

  it('resolves fair real-player fallbacks for both slots across 1200 per-slot queue days', () => {
    // Queue space, not calendar space: this is about the FALLBACK generator, and a curated day is
    // not a fallback. dayIndexForQueueIndex already steps over scheduled days.
    const firstQueueIndex = DUEL_QUEUE_DAY_INDEX - DUEL_ROTATION_V2_DAY_INDEX
    for (let offset = 0; offset < 1200; offset++) {
      const mainDay = dayIndexForQueueIndex(firstQueueIndex + offset, 'main')
      const mainPool = dailyDuelPoolForDay(mainDay)
      const mainSquads = poolData(mainPool)
      const main = resolveDailyDuel(mainDay, mainSquads)
      expectFairFallback(main, mainSquads, allowedPositionsFor(mainDay, mainPool, 'main'))
      expect(resolveDailyDuel(mainDay, mainSquads)).toEqual(main)

      const extraDay = dayIndexForQueueIndex(firstQueueIndex + offset, 'extra')
      const extraPool = dailyExtraDuelPoolForDay(extraDay)
      const extraSquads = poolData(extraPool)
      const extra = resolveDailyExtraDuel(extraDay, extraSquads)
      expectFairFallback(extra, extraSquads, allowedPositionsFor(extraDay, extraPool, 'extra'))
      expect(resolveDailyExtraDuel(extraDay, extraSquads)).toEqual(extra)
    }
  })

  it('keeps same-slot pools separated and both slots collision-free across 1200 calendar days', () => {
    const lastMain = new Map<League, number>()
    const lastExtra = new Map<League, number>()
    let collisionCount = 0
    let minimumGap = Number.POSITIVE_INFINITY
    for (let offset = 0; offset < 1200; offset++) {
      const dayIndex = DUEL_QUEUE_DAY_INDEX + offset
      // A curated day is the owner overriding the rotation, so it neither proves nor breaks the
      // rotation's own spacing. Skipping keeps this measuring what it claims to measure — and it
      // does mean two consecutive calendar days CAN share a pool when one of them is curated.
      if (scheduledDailyDuelForDay(dayIndex) || scheduledDailyExtraDuelForDay(dayIndex)) continue
      const mainPool = dailyDuelPoolForDay(dayIndex)
      const extraPool = dailyExtraDuelPoolForDay(dayIndex)
      if (extraPool === mainPool) collisionCount++
      for (const [pool, lastSeen, slot] of [
        [mainPool, lastMain, 'main'],
        [extraPool, lastExtra, 'extra'],
      ] as const) {
        const previous = lastSeen.get(pool)
        if (previous !== undefined) {
          const gap = dayIndex - previous
          expect(gap, `${slot} ${pool} on offset ${offset}`).toBeGreaterThan(1)
          minimumGap = Math.min(minimumGap, gap)
        }
        lastSeen.set(pool, dayIndex)
      }
    }
    expect(collisionCount).toBe(0)
    expect(minimumGap).toBe(3)
  })

  it('keeps every cross-slot rivalry reuse exactly half a fixed deck apart over 1200 queue days', () => {
    const lastSeen = new Map<string, { cycle: number; dayIndex: number }>()
    let minimumCycleGap = Number.POSITIVE_INFINITY
    let minimumDayGap = Number.POSITIVE_INFINITY
    for (let offset = 0; offset < 1200; offset++) {
      const dayIndex = DUEL_QUEUE_DAY_INDEX + offset
      // Same reasoning as the pool-separation walk: rivalry reuse spacing is a property of the
      // fallback deck, and a curated day does not draw from it.
      if (scheduledDailyDuelForDay(dayIndex) || scheduledDailyExtraDuelForDay(dayIndex)) continue
      const mainPool = dailyDuelPoolForDay(dayIndex)
      const extraPool = dailyExtraDuelPoolForDay(dayIndex)
      const main = dailyDuelRivalryForDay(dayIndex, mainPool)
      const extra = dailyExtraDuelRivalryForDay(dayIndex, extraPool)
      for (const [pool, rivalry, slot] of [
        [mainPool, main, 'main'],
        [extraPool, extra, 'extra'],
      ] as const) {
        const cycle = Math.floor(duelQueueIndexForDay(dayIndex, slot) / DAILY_DUEL_POOLS_V2.length)
        const key = `${pool} / ${rivalryKey(rivalry.A, rivalry.B)}`
        const previous = lastSeen.get(key)
        if (previous !== undefined) {
          const cycleGap = cycle - previous.cycle
          const dayGap = dayIndex - previous.dayIndex
          const expectedCycleGap = Math.floor(DAILY_DUEL_RIVALRIES_V2[pool].length / 2)
          expect(cycleGap, `${slot} ${key} on offset ${offset}`).toBe(expectedCycleGap)
          minimumCycleGap = Math.min(minimumCycleGap, cycleGap)
          minimumDayGap = Math.min(minimumDayGap, dayGap)
        }
        lastSeen.set(key, { cycle, dayIndex })
      }
    }
    const expectedMinimumDays = Math.min(...DAILY_DUEL_POOLS_V2.map((pool) => (
      Math.floor(DAILY_DUEL_RIVALRIES_V2[pool].length / 2) * DAILY_DUEL_POOLS_V2.length
    )))
    // The real guarantee is in QUEUE space and stays exact: half a rivalry deck apart, always.
    expect(minimumCycleGap * DAILY_DUEL_POOLS_V2.length).toBe(expectedMinimumDays)
    // The CALENDAR gap is only a projection of that, and every curated insertion pulls it in by up
    // to a day — a scheduled day occupies the calendar without consuming a queue slot. So this is a
    // floor, not a fixed number; pinning the exact value would just re-break on the next insertion.
    const insertions = DAILY_DUEL_SCHEDULE.length + DAILY_DUEL_EXTRA_SCHEDULE.length
    expect(minimumDayGap).toBeGreaterThanOrEqual(
      expectedMinimumDays - DAILY_DUEL_POOLS_V2.length - insertions,
    )
  })

  it('does not repeat an exact cross-slot duel inside 90 days over 1200 queue days', () => {
    const lastSeen = new Map<string, { cycle: number; dayIndex: number }>()
    let minimumCycleGap = Number.POSITIVE_INFINITY
    let minimumDayGap = Number.POSITIVE_INFINITY
    for (let offset = 0; offset < 1200; offset++) {
      const dayIndex = DUEL_QUEUE_DAY_INDEX + offset
      // Curated days are the owner's picks, not the generator's — and 06/08 deliberately runs both
      // halves of the same 2005 tie, one per slot. Judging the fallback's variety by them measures
      // the wrong thing.
      if (scheduledDailyDuelForDay(dayIndex) || scheduledDailyExtraDuelForDay(dayIndex)) continue
      const cycle = Math.floor(offset / DAILY_DUEL_POOLS_V2.length)
      const mainPool = dailyDuelPoolForDay(dayIndex)
      const extraPool = dailyExtraDuelPoolForDay(dayIndex)
      const duels = [
        [resolveDailyDuel(dayIndex, poolData(mainPool)), 'main'],
        [resolveDailyExtraDuel(dayIndex, poolData(extraPool)), 'extra'],
      ] as const
      for (const [duel] of duels) {
        const key = duelKey(duel)
        const previous = lastSeen.get(key)
        if (previous !== undefined) {
          minimumCycleGap = Math.min(minimumCycleGap, cycle - previous.cycle)
          minimumDayGap = Math.min(minimumDayGap, dayIndex - previous.dayIndex)
        }
        lastSeen.set(key, { cycle, dayIndex })
      }
    }
    expect(minimumCycleGap).toBeGreaterThanOrEqual(5)
    // The 90-day promise is the one that matters and it holds exactly. The tighter observed number
    // is calendar alignment, which every curated insertion shifts, so it is asserted as a floor.
    expect(minimumDayGap).toBeGreaterThanOrEqual(90)
    const insertions = DAILY_DUEL_SCHEDULE.length + DAILY_DUEL_EXTRA_SCHEDULE.length
    expect(minimumDayGap).toBeGreaterThanOrEqual(112 - insertions)
  })

  for (const pool of DAILY_DUEL_POOLS) {
    it(`${pool}: fallback yields valid, deterministic, equalized players for the next 60 days`, () => {
      const squads = poolData(pool)
      for (let offset = 0; offset < 60; offset++) {
        const dayIndex = DAILY_DUEL_CUTOVER_DAY_INDEX + offset
        const first = fallbackDailyDuelForPool(dayIndex, pool, squads)
        const second = fallbackDailyDuelForPool(dayIndex, pool, squads)
        expect(first).toEqual(second)
        expect(first.equalized).toBe(true)
        expect(first.A.squadId).not.toBe(first.B.squadId)
        expectResolvedPlayers(first, squads)
      }
    })
  }

  it('resolves the global fallback pool and players for 60 consecutive post-schedule days', () => {
    const firstFallbackDay = dailyDuelDayIndexForDate('2026-08-05')
    for (let offset = 0; offset < 60; offset++) {
      const dayIndex = firstFallbackDay + offset
      // Curated days are not fallbacks; this walk is about the generator that fills everything else.
      if (scheduledDailyDuelForDay(dayIndex)) continue
      const pool = dailyDuelPoolForDay(dayIndex)
      const squads = poolData(pool)
      const duel = resolveDailyDuel(dayIndex, squads)
      expect(duel).toMatchObject({ dayIndex, pool, source: 'fallback' })
      expect(duel.equalized).toBe(true)
      expectResolvedPlayers(duel, squads)
    }
  })

  it('uses a distinct deterministic fallback rotation for the extra slot', () => {
    const firstFallbackDay = dailyDuelExtraDayIndexForDate('2026-08-02')
    for (let offset = 0; offset < 60; offset++) {
      const dayIndex = firstFallbackDay + offset
      // The two slots must never land on the same pool BY ACCIDENT — that is what this guards. A
      // curated day is not an accident: 06/08 deliberately runs both 2005 duels of the same
      // Corinthians x Internacional tie, one per slot, so both sides are brasileirao on purpose.
      if (scheduledDailyDuelForDay(dayIndex) || scheduledDailyExtraDuelForDay(dayIndex)) continue
      const mainPool = dailyDuelPoolForDay(dayIndex)
      const extraPool = dailyExtraDuelPoolForDay(dayIndex)
      expect(extraPool).not.toBe(mainPool)
      const squads = poolData(extraPool)
      const first = fallbackDailyExtraDuelForPool(dayIndex, extraPool, squads)
      const second = fallbackDailyExtraDuelForPool(dayIndex, extraPool, squads)
      expect(first).toEqual(second)
      expect(first.equalized).toBe(true)
      expectResolvedPlayers(first, squads)
    }
  })
})

// The one-off early opening of the first Duel day (owner, 16/07): live from 23:00 UTC on the
// 16th, identical to the normal 17/07 window, and the regular cadence resumes on the 18th.
describe('duel era early opening', () => {
  it('serves the 17/07 challenge from 23:00 UTC on the 16th and resumes the normal cadence', () => {
    const normal17 = challengeDayIndex(Date.UTC(2026, 6, 17, 4, 0, 0))
    expect(challengeDayIndex(Date.UTC(2026, 6, 16, 22, 59, 0))).toBe(normal17 - 1)
    expect(challengeDayIndex(Date.UTC(2026, 6, 16, 23, 0, 0))).toBe(normal17)
    expect(challengeDayIndex(Date.UTC(2026, 6, 17, 2, 59, 0))).toBe(normal17)
    expect(challengeDayIndex(Date.UTC(2026, 6, 17, 3, 0, 0))).toBe(normal17)
    expect(challengeDayIndex(Date.UTC(2026, 6, 18, 3, 0, 0))).toBe(normal17 + 1)
    expect(normal17).toBeGreaterThanOrEqual(DAILY_DUEL_CUTOVER_DAY_INDEX)
  })
})
