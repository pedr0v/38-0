import { beforeEach, describe, expect, it, vi } from 'vitest'
import { CAREER_DRAFT_TARGET, isCareerDraftDone, pickCareerDraftPlayer, rerollCareerDraftOptions, startCareerPlayerDraft } from '../src/career/careerDraft'
import { beginCareerSeasonDraft, beginCareerSeasonFromSquad, completeCareerSeason, createCareer, startCareerSeason } from '../src/career/create'
import { initialBoardState, openScoutedNegotiation, runCareerScoutMission, SCOUT_MISSION_COST } from '../src/career/clubLife'
import { careerPlayersFromRoster, initialCareerFinances, monthlyWageBill, renewCareerPlayer } from '../src/career/economy'
import { describePressEvent, resolveCareerPressChoice } from '../src/career/interviews'
import { canSellCareerPlayer, canSignMarketOffer, generateCareerMarketOffers, sellCareerPlayer, signCareerMarketOffer, submitCareerOfferBid } from '../src/career/market'
import { advanceCareerMatchday, isCareerTransferWindowOpen, isEmergencyFreeAgentAllowed, startDelayedScoutMission } from '../src/career/matchday'
import { applyCareerMatchPrep, initialCareerTactics, tacticalCohesionDelta, updateCareerTactics } from '../src/career/tactics'
import { applyCareerTraining, MAX_TRAINING_WEEKS_PER_SEASON, runCareerTrainingWeek } from '../src/career/training'
import { clearCareerDraft, deleteCareer, isCareerState, loadCareer, loadCareerDraft, saveCareer, saveCareerDraft } from '../src/career/persistence'
import { saveGame } from '../src/persistence'
import { loadCareerSeason } from '../src/career/persistence'
import {
  CAREER_REGIONS,
  careerCalendar,
  careerCompetitionName,
  careerCompetitionResult,
  careerDivisionName,
  careerGameConfig,
  careerLeaguePoolFor,
  isCareerCompetitionResults,
} from '../src/career/calendar'
import { FORMATIONS } from '../src/engine/formations'
import { mulberry32 } from '../src/engine/rng'
import { autoPickLineup, applyFatigue, lineupToXI, ratingInSlot, type RosterPlayer } from '../src/engine/roster'
import { playGroupRound, playLeagueRound, playPlayoffLeg, playSeasonRound, userMatchOutcome, type SeasonState } from '../src/engine/season'
import { ratingsFromXI, xiEntries } from '../src/engine/team'
import { usesGroupStage } from '../src/gameModes'
import { buildSeasonFromConfig, buildUserTeam, drawRngForConfig } from '../src/engine/dailyReplay'
import { teamsFor } from '../src/engine/sim'
import { POOLS } from './harness'
import type { CareerCompetition, CareerCompetitionResult, CareerState } from '../src/career/types'
import { promoteYouthProspect, youthIntakeFor } from '../src/career/youth'
import type { Squad } from '../src/data/types'

const roster: RosterPlayer[] = [{
  name: 'Test Keeper',
  pos: ['GOL'],
  overall: 75,
  club: 'Test FC',
  year: 2000,
  squadId: '2000-test-fc',
  yellowCards: 0,
  suspendedGames: 0,
  injuredGames: 0,
  fatigue: 0,
}]

const initial = () => createCareer({
  id: 'test-career',
  managerName: '  Ana  ',
  clubId: 'flamengo',
  clubName: 'Flamengo',
  seed: 123,
  createdAt: '2026-12-03T00:00:00.000Z',
})

// A catalog squad of these tests: the career never reads the fields the helper fills in.
function catalogSquad(squad: Pick<Squad, 'id' | 'club' | 'year' | 'players'>): Squad {
  return { shortName: squad.club, title: 'Teste', titleType: 'guest', colors: { primary: '#000000', secondary: '#ffffff' }, curiosity: 'Teste', ...squad }
}

describe('career foundation', () => {
  const storage = new Map<string, string>()

  beforeEach(() => {
    storage.clear()
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => { storage.set(key, String(value)) },
      removeItem: (key: string) => { storage.delete(key) },
      clear: () => storage.clear(),
    })
  })

  it('creates a normalized, ready-to-play career', () => {
    expect(initial()).toEqual({
      schema: 1,
      id: 'test-career',
      seed: 123,
      createdAt: '2026-12-03T00:00:00.000Z',
      managerName: 'Ana',
      clubId: 'flamengo',
      clubName: 'Flamengo',
      division: 'A',
      seasonNumber: 1,
      status: 'ready',
      matchesPlayedInSeason: 0,
      lastMatchRevenue: null,
      seasons: [],
      squad: [],
      finances: initialCareerFinances('flamengo'),
      training: { focus: 'balanced', intensity: 'normal' },
      trainingWeeksUsed: 0,
      lastTrainingReport: [],
      academy: [],
      marketOffers: [],
      board: initialBoardState('A'),
      morale: 65,
      news: [],
      scouts: [],
      activeScoutMissions: [],
      pendingPress: null,
      tactics: initialCareerTactics(),
    })
  })

  it('requires a manager and a club', () => {
    expect(() => createCareer({
      managerName: ' ',
      clubId: 'flamengo',
      clubName: 'Flamengo',
      seed: 1,
    })).toThrow('career-details-required')
  })

  it('saves and restores a career, and rejects corrupt data', () => {
    const career = initial()
    expect(saveCareer(career, null)).toBe(true)
    expect(loadCareer(null)).toEqual(career)
    localStorage.setItem('38-0:career', '{"schema":99}')
    expect(loadCareer(null)).toBeNull()
  })

  it('earns domestic and international places from completed seasons', () => {
    const finish = (career: CareerState, position: number, trophy?: CareerCompetition) => {
      const leagueResult: CareerCompetitionResult = { competition: 'league', outcome: 'failed', matches: 38, position }
      const competitions: CareerCompetitionResult[] = [
        leagueResult,
        { competition: 'domesticCup', outcome: trophy === 'domesticCup' ? 'champion' : 'eliminated', matches: 3 },
      ]
      if (trophy && trophy !== 'domesticCup') competitions.push({ competition: trophy, outcome: 'champion', matches: 12 })
      return completeCareerSeason(startCareerSeason(beginCareerSeasonDraft(career, 1), 1), {
        seed: 1, outcome: leagueResult.outcome, matches: 41, position, competitions,
      })!
    }
    const domestic = ['league', 'domesticCup']
    expect(careerCalendar(initial())).toEqual(domestic)
    const promoted = finish({ ...initial(), division: 'B' }, 3)
    expect(promoted.division).toBe('A')
    expect(careerCalendar(promoted)).toEqual(domestic)
    expect(careerCalendar(finish(promoted, 6))).toEqual([...domestic, 'libertadores'])
    const sudamericana = finish(promoted, 7)
    expect(careerCalendar(sudamericana)).toEqual([...domestic, 'sudamericana'])
    expect(careerCalendar(finish(promoted, 13))).toEqual(domestic)
    expect(careerCalendar(finish({ ...initial(), division: 'B' }, 10, 'domesticCup')))
      .toEqual([...domestic, 'libertadores'])
    const qualified = finish(sudamericana, 10, 'sudamericana')
    expect(careerCalendar(qualified)).toEqual([...domestic, 'libertadores'])
    expect(careerCalendar(finish(qualified, 14, 'libertadores'))).toEqual([...domestic, 'libertadores', 'clubworldcup'])
    const england = { ...initial(), region: 'england' as const }
    expect(careerCalendar(finish(england, 4))).toEqual([...domestic, 'champions'])
    expect(careerCalendar(finish(england, 5, 'domesticCup'))).toEqual(domestic)
    const worldCup = finish(england, 8, 'champions')
    expect(careerCalendar(worldCup)).toEqual([...domestic, 'champions', 'clubworldcup'])
    expect(saveCareer(worldCup, null)).toBe(true)
    expect(careerCalendar(loadCareer(null)!)).toEqual([...domestic, 'champions', 'clubworldcup'])

    for (const region of ['spain', 'italy', 'germany', 'france'] as const) {
      const euroCareer = createCareer({
        id: `career-${region}`,
        managerName: 'Coach',
        clubId: 'custom',
        clubName: `Club ${region}`,
        region,
        division: 'A',
        seed: 7,
      })
      expect(careerCalendar(finish(euroCareer, 4))).toEqual([...domestic, 'champions'])
      expect(careerCalendar(finish(euroCareer, 6, 'domesticCup'))).toEqual(domestic)
      expect(careerCalendar(finish(euroCareer, 8, 'champions'))).toEqual([...domestic, 'champions', 'clubworldcup'])
      expect(saveCareer(euroCareer, null)).toBe(true)
      expect(loadCareer(null)?.region).toBe(region)
    }

    for (const region of ['argentina', 'mexico', 'usa'] as const) {
      const americasCareer = createCareer({
        id: `career-${region}`,
        managerName: 'Coach',
        clubId: 'custom',
        clubName: `Club ${region}`,
        region,
        division: 'A',
        seed: 9,
      })
      expect(careerCalendar(finish(americasCareer, 6))).toEqual([...domestic, 'libertadores'])
      expect(careerCalendar(finish(americasCareer, 9))).toEqual([...domestic, 'sudamericana'])
      expect(careerCalendar(finish(americasCareer, 5, 'domesticCup'))).toEqual([...domestic, 'libertadores'])
      expect(saveCareer(americasCareer, null)).toBe(true)
      expect(loadCareer(null)?.region).toBe(region)
    }
  })

  it('builds and reloads each playable career competition across all career countries using the same XI', () => {
    const xi = xiEntries(POOLS.brasileirao()[0])
    const leagueResult: CareerCompetitionResult = { competition: 'league', outcome: 'failed', matches: 38, position: 4 }
    const cupResult: CareerCompetitionResult = { competition: 'domesticCup', outcome: 'eliminated', matches: 2 }
    const competitions: [typeof CAREER_REGIONS[number], CareerCompetition][] = [
      ...CAREER_REGIONS.flatMap((region): [typeof CAREER_REGIONS[number], CareerCompetition][] => [
        [region, 'league'],
        [region, 'domesticCup'],
      ]),
      ['brazil', 'sudamericana'], ['brazil', 'libertadores'],
      ['spain', 'champions'], ['england', 'champions'], ['italy', 'champions'], ['england', 'clubworldcup'],
      ['argentina', 'libertadores'], ['mexico', 'sudamericana'],
    ]
    for (const [region, competition] of competitions) {
      const results = competition === 'league' ? [] : competition === 'domesticCup' ? [leagueResult] : [leagueResult, cupResult]
      const career = { ...initial(), region }
      const config = careerGameConfig(career, 123, competition, results)
      const userTeam = buildUserTeam(config, xi)
      const { season } = buildSeasonFromConfig(config, userTeam, xi, drawRngForConfig(config), null, {
        pool: (league, cup) => (POOLS[cup ? `${league}Cup` : league] ?? POOLS[league])(),
      })
      expect(season.teams).toHaveLength(teamsFor(config.league, config.mode))
      expect(season.xiByTeam[season.userIndex]).toEqual(xi)
      expect(careerCompetitionResult(competition, season)).toBeNull()
      expect(careerCompetitionName(competition, career).length).toBeGreaterThan(0)
      expect(careerDivisionName('A', region).length).toBeGreaterThan(0)
      expect(POOLS[careerLeaguePoolFor(region)]().length).toBeGreaterThan(20)
      expect(saveGame({ config, season, userXI: xi, userTeam, picks: [], savedAt: 'today' }, null)).toBe(true)
      expect(loadCareerSeason(null)?.config).toMatchObject({ careerCompetition: competition, careerResults: results })
    }
  })

  it('rejects invalid career regions while persisting 30-team league standings', () => {
    expect(isCareerState({ ...initial(), region: 'invalid-country' })).toBe(false)
    const usa = createCareer({
      id: 'career-usa',
      managerName: 'Coach',
      clubId: 'custom',
      clubName: 'Austin FC',
      region: 'usa',
      division: 'A',
      seed: 12,
    })
    const ended = completeCareerSeason(startCareerSeason(beginCareerSeasonDraft(usa, 5), 5), {
      seed: 5,
      outcome: 'failed',
      matches: 34,
      position: 28,
      competitions: [
        { competition: 'league', outcome: 'failed', matches: 34, position: 28 },
        { competition: 'domesticCup', outcome: 'eliminated', matches: 3 },
      ],
    })!
    expect(ended.division).toBe('B')
    expect(ended.seasons[0].position).toBe(28)
    expect(saveCareer(ended, null)).toBe(true)
    expect(loadCareer(null)?.seasons[0].position).toBe(28)
  })

  it('rejects unrecognized Career schemas without rewriting their data', () => {
    for (const schema of [0, 2, 5, 6]) {
      const raw = JSON.stringify({ ...initial(), schema })
      localStorage.setItem('38-0:career', raw)
      expect(loadCareer(null)).toBeNull()
      expect(localStorage.getItem('38-0:career')).toBe(raw)
    }
  })

  it('isolates saves by account and can delete one career', () => {
    const career = initial()
    saveCareer(career, 'user-a')
    expect(loadCareer('user-a')).toEqual(career)
    expect(loadCareer('user-b')).toBeNull()
    deleteCareer('user-a')
    expect(loadCareer('user-a')).toBeNull()
  })

  it('starts and completes a season exactly once', () => {
    const active = startCareerSeason(beginCareerSeasonDraft(initial(), 456), 456)
    expect(active.status).toBe('in-season')
    expect(active.activeSeed).toBe(456)

    const completed = completeCareerSeason(active, {
      seed: 456,
      outcome: 'champion',
      matches: 38,
      position: 1,
      roster: careerPlayersFromRoster(123, roster),
      finishedAt: '2026-12-04T00:00:00.000Z',
    })!
    expect(completed.seasonNumber).toBe(2)
    expect(completed.status).toBe('ready')
    expect(completed.seasons).toHaveLength(1)
    expect(completed.squad[0].age).toBeGreaterThanOrEqual(19)
    expect(completed.finances.ledger).toHaveLength(1)
    expect(completed.academy).toHaveLength(2)
    expect(completeCareerSeason(completed, {
      seed: 456,
      outcome: 'champion',
      matches: 38,
      position: 1,
    })).toBeNull()
  })

  it('starts the next season with a saved squad without drafting again', () => {
    const career = {
      ...initial(),
      squad: careerPlayersFromRoster(123, roster).concat(
        careerPlayersFromRoster(123, Array.from({ length: 21 }, (_, i) => ({
          ...roster[0],
          id: undefined,
          name: `Test Player ${i}`,
          pos: [i === 0 ? 'GOL' : 'ZAG'] as RosterPlayer['pos'],
          squadId: `squad-${i}`,
        }))),
      ),
    }
    const expanded = { ...career, squad: [...career.squad, { ...career.squad[0], id: 'youth:promoted' }] }
    expect(beginCareerSeasonFromSquad(expanded, 789)).toMatchObject({
      status: 'in-season',
      activeSeed: 789,
      squad: expanded.squad,
    })
  })

  it('derives deterministic player profiles and enforces the wage budget on renewal', () => {
    const first = careerPlayersFromRoster(123, roster)
    expect(careerPlayersFromRoster(123, roster)).toEqual(first)
    expect(first[0].potential).toBeGreaterThanOrEqual(first[0].overall)
    expect(first[0].contractYears).toBeGreaterThanOrEqual(2)

    const finances = { ...initialCareerFinances('flamengo'), wageBudget: 1_000_000 }
    const renewed = renewCareerPlayer(first, finances, first[0].id)
    expect(renewed?.squad[0].contractYears).toBe(first[0].contractYears + 2)
    expect(monthlyWageBill(renewed!.squad)).toBeGreaterThan(monthlyWageBill(first))
    expect(renewCareerPlayer(first, { ...finances, wageBudget: 1 }, first[0].id)).toBeNull()
  })

  it('applies deterministic training without exceeding potential', () => {
    const youngSquad = careerPlayersFromRoster(123, Array.from({ length: 10 }, (_, i) => ({
      ...roster[0],
      name: `Young Player ${i}`,
      squadId: `young-${i}`,
    }))).map((player) => ({ ...player, age: 20, overall: 70, potential: 72 }))
    const plan = { focus: 'balanced' as const, intensity: 'intense' as const }
    const trained = applyCareerTraining(youngSquad, plan, 123, 2)
    expect(applyCareerTraining(youngSquad, plan, 123, 2)).toEqual(trained)
    expect(trained.every((player) => player.overall <= player.potential)).toBe(true)
    expect(trained.some((player) => player.overall > 70)).toBe(true)
  })

  it('generates a deterministic youth intake and promotes within the wage budget', () => {
    const career = { ...initial(), academy: [] }
    const prospects = youthIntakeFor(career)
    expect(prospects).toHaveLength(2)
    expect(youthIntakeFor(career)).toEqual(prospects)
    const withIntake = { ...career, academy: prospects }
    const promoted = promoteYouthProspect(withIntake, prospects[0].id)
    expect(promoted?.squad).toHaveLength(1)
    expect(promoted?.academy).toHaveLength(1)
    expect(saveCareer(promoted!, null)).toBe(true)
    expect(loadCareer(null)).toEqual(promoted)
    expect(promoteYouthProspect({
      ...withIntake,
      finances: { ...career.finances, wageBudget: 1 },
    }, prospects[0].id)).toBeNull()
  })

  it('generates deterministic market offers, signs within budgets, and enforces sell invariants', () => {
    const squad11 = careerPlayersFromRoster(123, Array.from({ length: 11 }, (_, i) => ({
      ...roster[0],
      name: `Squad Player ${i}`,
      pos: [i === 0 ? 'GOL' : 'ZAG'] as RosterPlayer['pos'],
      overall: 68,
      squadId: `owned-${i}`,
    })))
    const catalogSquads: Squad[] = [catalogSquad({
      id: '2001-market-fc',
      club: 'Market FC',
      year: 2001,
      players: [
        { name: 'Squad Player 0', pos: ['GOL'], overall: 75, facts: { role: 'reserva' } },
        { name: 'Market Star', pos: ['CA'], overall: 74, facts: { role: 'reserva' } },
        { name: 'Market Mid', pos: ['MEI'], overall: 70, facts: { role: 'reserva' } },
      ],
    })]
    const base = { ...initial(), squad: squad11 }
    const offers = generateCareerMarketOffers(base, catalogSquads, 4)
    expect(offers).toHaveLength(2)
    expect(generateCareerMarketOffers(base, catalogSquads, 4)).toEqual(offers)
    expect(offers.some((entry) => entry.player.name === 'Squad Player 0')).toBe(false)

    // Cannot sell at 11 players
    expect(canSellCareerPlayer(base, squad11[1].id)).toBe(false)
    expect(sellCareerPlayer(base, squad11[1].id)).toBeNull()

    // Sign a player: cash and transferBudget drop by exact fee, squad grows to 12
    const withOffers = { ...base, marketOffers: offers }
    const target = offers[0]
    expect(canSignMarketOffer(withOffers, target)).toBe(true)
    const signed = signCareerMarketOffer(withOffers, target.id)!
    expect(signed.squad).toHaveLength(12)
    expect(signed.finances.cash).toBe(withOffers.finances.cash - target.fee)
    expect(signed.finances.transferBudget).toBe(withOffers.finances.transferBudget - target.fee)
    expect(signed.marketOffers).toHaveLength(1)

    // Cannot sell the only goalkeeper even with 12 players
    expect(canSellCareerPlayer(signed, squad11[0].id)).toBe(false)
    expect(sellCareerPlayer(signed, squad11[0].id)).toBeNull()

    // Can sell an outfield player when squad has 12 players
    const outfield = squad11[1]
    expect(canSellCareerPlayer(signed, outfield.id)).toBe(true)
    const sold = sellCareerPlayer(signed, outfield.id)!
    const expectedFee = Math.round((outfield.marketValue * 0.65) / 10_000) * 10_000
    expect(sold.squad).toHaveLength(11)
    expect(sold.finances.cash).toBe(signed.finances.cash + expectedFee)
    expect(saveCareer(sold, null)).toBe(true)
    expect(loadCareer(null)).toEqual(sold)
  })

  it('negotiates proposals, counter-offers, rejections, and signing + selling across windows', () => {
    const squad22 = careerPlayersFromRoster(123, Array.from({ length: 22 }, (_, i) => ({
      ...roster[0],
      name: `Squad Player ${i}`,
      pos: [i === 0 ? 'GOL' : 'ZAG'] as RosterPlayer['pos'],
      overall: 68,
      squadId: `owned-${i}`,
    })))
    const catalogSquads: Squad[] = [catalogSquad({
      id: '2001-market-fc',
      club: 'Market FC',
      year: 2001,
      players: [
        { name: 'Market Star', pos: ['CA'], overall: 74, facts: { role: 'reserva' } },
        { name: 'Market Mid', pos: ['MEI'], overall: 70, facts: { role: 'reserva' } },
        { name: 'Market Wing', pos: ['PD'], overall: 72, facts: { role: 'reserva' } },
      ],
    })]
    const base = { ...initial(), squad: squad22 }
    const offers = generateCareerMarketOffers(base, catalogSquads, 4)
    expect(offers).toHaveLength(3)
    const withOffers = { ...base, marketOffers: offers }

    // 1. Lowball bid (< 70%) is rejected and can no longer be signed
    const offer0 = withOffers.marketOffers[0]
    const afterReject = submitCareerOfferBid(withOffers, offer0.id, {
      fee: Math.round(offer0.fee * 0.5),
      monthlyWage: offer0.monthlyWage,
    })!
    expect(afterReject.marketOffers[0].negotiation?.status).toBe('rejected')
    expect(canSignMarketOffer(afterReject, afterReject.marketOffers[0])).toBe(false)
    expect(signCareerMarketOffer(afterReject, offer0.id)).toBeNull()

    // 2. Reasonable bid (~80% fee, ~85% wage) triggers a counter-offer lower than asking
    const offer1 = afterReject.marketOffers[1]
    const afterCounter = submitCareerOfferBid(afterReject, offer1.id, {
      fee: Math.round((offer1.fee * 0.8) / 10_000) * 10_000,
      monthlyWage: Math.round((offer1.monthlyWage * 0.85) / 1_000) * 1_000,
    })!
    const countered = afterCounter.marketOffers[1]
    expect(countered.negotiation?.status).toBe('countered')
    expect(countered.fee).toBeLessThanOrEqual(offer1.fee)
    expect(countered.monthlyWage).toBeLessThanOrEqual(offer1.monthlyWage)

    // Accept the counter-offer and verify cash, transferBudget and wage bill
    const signed = signCareerMarketOffer(afterCounter, countered.id)!
    expect(signed.squad).toHaveLength(23)
    expect(signed.finances.cash).toBe(afterCounter.finances.cash - countered.fee)
    expect(signed.finances.transferBudget).toBe(afterCounter.finances.transferBudget - countered.fee)
    const signedPlayer = signed.squad.at(-1)!
    expect(signedPlayer.monthlyWage).toBe(countered.monthlyWage)

    // 3. Fair bid (>= 96%) is accepted immediately
    const offer2 = signed.marketOffers.find((entry) => entry.id === offers[2].id)!
    const afterAccept = submitCareerOfferBid(signed, offer2.id, {
      fee: offer2.fee,
      monthlyWage: offer2.monthlyWage,
    })!
    expect(afterAccept.marketOffers.find((entry) => entry.id === offer2.id)?.negotiation?.status).toBe('accepted')

    // 4. Sell the newly signed player and verify cash increases by 65% of market value (75% of fee goes to transfer budget)
    const sold = sellCareerPlayer(afterAccept, signedPlayer.id)!
    const expectedSale = Math.round((signedPlayer.marketValue * 0.65) / 10_000) * 10_000
    expect(sold.squad).toHaveLength(22)
    expect(sold.finances.cash).toBe(afterAccept.finances.cash + expectedSale)
    expect(sold.finances.transferBudget).toBe(afterAccept.finances.transferBudget + Math.round((expectedSale * 0.75) / 10_000) * 10_000)
  })

  it('retires veterans, releases expired contracts, and provides free agents if squad drops below 11', () => {
    const squad11 = careerPlayersFromRoster(555, Array.from({ length: 11 }, (_, i) => ({
      ...roster[0],
      name: `Club Player ${i}`,
      pos: [i === 0 ? 'GOL' : 'MEI'] as RosterPlayer['pos'],
      overall: 70,
      squadId: `club-${i}`,
    }))).map((player, i) => ({
      ...player,
      age: i === 1 ? 37 : 24, // player 1 hits 38 and retires
      contractYears: i === 2 ? 1 : 3, // player 2 hits 0 and leaves on contract expiry
    }))
    const start = beginCareerSeasonFromSquad({ ...initial(), squad: squad11 }, 901)
    const finished = completeCareerSeason(start, {
      seed: 901,
      outcome: 'eliminated',
      matches: 38,
      position: 8,
    })!

    expect(finished.squad).toHaveLength(9)
    expect(finished.seasons[0].departures).toEqual([
      { playerName: 'Club Player 1', reason: 'retired' },
      { playerName: 'Club Player 2', reason: 'contract-expired' },
    ])

    // Market guarantees free-agent options when squad is below 11
    const catalogSquads: Squad[] = [catalogSquad({
      id: '2002-free-fc',
      club: 'Free FC',
      year: 2002,
      players: [
        { name: 'Free Keeper', pos: ['GOL'], overall: 68, facts: { role: 'reserva' } },
        { name: 'Free Striker', pos: ['CA'], overall: 69, facts: { role: 'reserva' } },
        { name: 'Paid Mid', pos: ['MEI'], overall: 75, facts: { role: 'reserva' } },
      ],
    })]
    const offers = generateCareerMarketOffers(finished, catalogSquads, 3)
    expect(offers.filter((entry) => entry.fee === 0).length).toBeGreaterThanOrEqual(2)
    expect(saveCareer(finished, null)).toBe(true)
    expect(loadCareer(null)).toEqual(finished)
  })

  it('handles promotion, relegation, and 5 consecutive seasons coherently', () => {
    const squad22 = careerPlayersFromRoster(777, Array.from({ length: 22 }, (_, i) => ({
      ...roster[0],
      name: `Core Player ${i}`,
      pos: [i < 2 ? 'GOL' : 'MEI'] as RosterPlayer['pos'],
      overall: 70,
      squadId: `core-${i}`,
    }))).map((player) => ({ ...player, age: 22, contractYears: 5 }))
    const initialAges = squad22.map((player) => player.age)

    // Start in Serie B (e.g. Coritiba or any tier B club, or explicit division B)
    let state: CareerState = { ...initial(), division: 'B' as const, finances: initialCareerFinances('flamengo', 'B'), squad: squad22 }
    const plan = [
      { position: 2, outcome: 'eliminated' as const, expectedDiv: 'A' as const, expectedMove: 'promoted' as const },
      { position: 10, outcome: 'eliminated' as const, expectedDiv: 'A' as const, expectedMove: undefined },
      { position: 18, outcome: 'failed' as const, expectedDiv: 'B' as const, expectedMove: 'relegated' as const },
      { position: 1, outcome: 'champion' as const, expectedDiv: 'A' as const, expectedMove: 'promoted' as const },
      { position: 5, outcome: 'eliminated' as const, expectedDiv: 'A' as const, expectedMove: undefined },
    ]

    for (let i = 0; i < plan.length; i++) {
      // Renew anyone on their final contract year before starting the next season
      for (const player of state.squad) {
        if (player.contractYears <= 1) {
          const renewed = renewCareerPlayer(state.squad, state.finances, player.id)
          if (renewed) state = { ...state, ...renewed }
        }
      }
      const step = plan[i]
      const prevCash = state.finances.cash
      const seed = 1000 + i
      const active = beginCareerSeasonFromSquad(state, seed)
      const finished = completeCareerSeason(active, {
        seed,
        outcome: step.outcome,
        matches: 38,
        position: step.position,
        finishedAt: `2026-12-0${i + 1}T00:00:00.000Z`,
      })!
      const lastSummary = finished.seasons.at(-1)!
      const lastLedger = finished.finances.ledger.at(-1)!
      expect(finished.division).toBe(step.expectedDiv)
      expect(lastSummary.movement).toBe(step.expectedMove)
      expect(lastLedger.cashAfter).toBe(prevCash + lastLedger.revenue - lastLedger.wages)
      expect(finished.finances.cash).toBe(lastLedger.cashAfter)
      expect(finished.finances.wageBudget).toBe(step.expectedDiv === 'A' ? 950_000 : 400_000)
      state = finished
    }

    expect(state.seasonNumber).toBe(6)
    expect(state.seasons).toHaveLength(5)
    expect(state.finances.ledger).toHaveLength(5)
    expect(state.academy.length).toBeLessThanOrEqual(8)
    expect(state.squad.map((player) => player.age)).toEqual(initialAges.map((age) => age + 5))
    expect(saveCareer(state, null)).toBe(true)
    expect(loadCareer(null)).toEqual(state)
  })

  it('runs weekly training blocks with growth reports, familiarity gains, and morale tradeoffs', () => {
    const youngSquad = careerPlayersFromRoster(321, Array.from({ length: 12 }, (_, i) => ({
      ...roster[0],
      name: `Academy Kid ${i}`,
      pos: [i === 0 ? 'GOL' : 'CA'] as RosterPlayer['pos'],
      overall: 64,
      squadId: `kid-${i}`,
    }))).map((player) => ({ ...player, age: 19, overall: 64, potential: 78 }))

    let state: CareerState = {
      ...initial(),
      squad: youngSquad,
      training: { focus: 'attack' as const, intensity: 'intense' as const },
    }
    const startMorale = state.morale
    const startFamiliarity = state.tactics.familiarity
    let grewAny = false

    for (let w = 0; w < MAX_TRAINING_WEEKS_PER_SEASON; w++) {
      const next = runCareerTrainingWeek(state)!
      expect(next.trainingWeeksUsed).toBe(w + 1)
      if (next.lastTrainingReport.length > 0) grewAny = true
      state = next
    }
    expect(grewAny).toBe(true)
    expect(state.tactics.familiarity).toBeGreaterThan(startFamiliarity)
    expect(state.morale).toBeLessThan(startMorale)
    expect(runCareerTrainingWeek(state)).toBeNull()
  })

  it('evaluates board objectives, logs club news, and runs scout missions into negotiations', () => {
    const squad22 = careerPlayersFromRoster(888, Array.from({ length: 22 }, (_, i) => ({
      ...roster[0],
      name: `Board Player ${i}`,
      pos: [i === 0 ? 'GOL' : 'MEI'] as RosterPlayer['pos'],
      overall: 70,
      squadId: `board-${i}`,
    }))).map((player) => ({ ...player, age: 23, contractYears: 4 }))

    const catalogSquads: Squad[] = [catalogSquad({
      id: '2005-scout-fc',
      club: 'Scout FC',
      year: 2005,
      players: [
        { name: 'Scout Striker', pos: ['CA'], overall: 78, facts: { role: 'reserva' } },
        { name: 'Scout Winger', pos: ['PD'], overall: 75, facts: { role: 'reserva' } },
        { name: 'Scout Keeper', pos: ['GOL'], overall: 74, facts: { role: 'reserva' } },
      ],
    })]

    const base = { ...initial(), squad: squad22 }
    const scouted = runCareerScoutMission(base, catalogSquads, 'ATT')!
    expect(scouted.finances.cash).toBe(base.finances.cash - SCOUT_MISSION_COST)
    expect(scouted.scouts.length).toBeGreaterThan(0)
    expect(scouted.scouts.every((report) => report.player.pos.some((pos) => ['CA', 'PD', 'PE'].includes(pos)))).toBe(true)
    expect(scouted.news[0].kind).toBe('scout')

    const reportId = scouted.scouts[0].id
    const opened = openScoutedNegotiation(scouted, reportId)!
    expect(opened.marketOffers.some((offer) => offer.player.id === scouted.scouts[0].player.id)).toBe(true)
    expect(opened.scouts.some((report) => report.id === reportId)).toBe(false)

    // Board reacts to missing objective vs winning title
    const missed = completeCareerSeason(beginCareerSeasonFromSquad(opened, 2001), {
      seed: 2001,
      outcome: 'failed',
      matches: 38,
      position: 16,
    })!
    expect(missed.board.confidence).toBeLessThan(opened.board.confidence)
    expect(missed.morale).toBeLessThan(opened.morale)
    expect(missed.news.some((item) => item.kind === 'board')).toBe(true)
  })

  it('updates tactics, tracks familiarity, and applies bounded match preparation without mutating base OVR', () => {
    const baseTactics = initialCareerTactics()
    const changed = updateCareerTactics(baseTactics, {
      formationId: '4-2-3-1',
      style: 'offensive',
      pressing: 'high',
      roles: { attack: 'poacher', midfield: 'playmaker' },
    })
    expect(changed.formationId).toBe('4-2-3-1')
    expect(changed.style).toBe('offensive')
    expect(changed.familiarity).toBeLessThan(baseTactics.familiarity)

    const highCohesionTactics = { ...changed, familiarity: 90 }
    expect(tacticalCohesionDelta(highCohesionTactics, 85)).toBe(1)
    expect(tacticalCohesionDelta({ ...changed, familiarity: 40 }, 70)).toBe(-1)

    const striker = { ...careerPlayersFromRoster(123, roster)[0], pos: ['CA'] as RosterPlayer['pos'], overall: 75 }
    const prepared = applyCareerMatchPrep([striker], highCohesionTactics, 85)
    expect(prepared[0].overall).toBe(77) // +1 cohesion +1 poacher role
    expect(prepared[0].fatigue).toBeGreaterThan(0) // high pressing adds fatigue
    expect(striker.overall).toBe(75) // original player untouched
  })

  it('persists and restores an in-progress career season save with player-by-player draft (manager: false)', () => {
    const team = {
      id: 'user',
      name: 'Flamengo',
      shortName: 'FLA',
      isUser: true,
      colors: { primary: '#c8102e', secondary: '#111111' },
      ratings: { def: 80, mid: 80, atk: 80, overall: 80 },
      mods: { own: 1, opp: 1 },
      form: 0,
    }
    const xi = [{ pos: 'GOL' as const, name: 'Test Keeper', overall: 75 }]
    const saved = saveGame({
      config: {
        league: 'brasileirao',
        mode: 'season',
        formationId: '4-3-3',
        style: 'balanced',
        teamName: 'Flamengo',
        encyclopedia: false,
        manager: false,
        stars: false,
        seed: 123,
        careerId: 'test-career',
      },
      season: {
        id: 1,
        league: 'brasileirao',
        mode: 'season',
        phase: 'champion',
        round: 0,
        userIndex: 0,
        teams: [team],
        xiByTeam: [xi],
        table: [{ team: 0, pts: 0, w: 0, d: 0, l: 0, gf: 0, ga: 0 }],
        fixtures: [],
        history: [],
        goals: {},
        assists: {},
      } as never,
      picks: [],
      userXI: xi,
      userTeam: team as never,
      roster: careerPlayersFromRoster(123, roster),
      savedAt: '2026-12-03',
    }, null)
    expect(saved).toBe(true)
    const restored = loadCareerSeason(null)
    expect(restored?.config.careerId).toBe('test-career')
    expect(restored?.config.manager).toBe(false)
  })

  it('persists a custom team name without a base club', () => {
    const career = createCareer({
      managerName: 'Telê',
      clubName: '  Estrela Solitária FC  ',
      division: 'B',
      seed: 99,
      id: 'career-custom-name',
      createdAt: '2026-12-03T16:00:00.000Z',
    })
    expect(career.clubId).toBe('custom')
    expect(career.clubName).toBe('Estrela Solitária FC')
    expect(career.division).toBe('B')
    expect(saveCareer(career, null)).toBe(true)
    const restored = loadCareer(null)
    expect(restored?.clubId).toBe('custom')
    expect(restored?.clubName).toBe('Estrela Solitária FC')
    expect(restored?.division).toBe('B')
  })

  it('runs a 22-player free-choice draft without positional locks and penalizes improvised lineups', () => {
    const pool: Squad[] = Array.from({ length: 8 }, (_, sIdx) => catalogSquad({
      id: `200${sIdx}-draft-fc`,
      club: `Draft FC ${sIdx}`,
      year: 2000 + sIdx,
      players: Array.from({ length: 12 }, (__, pIdx) => ({
        name: `Candidate ${sIdx}-${pIdx}`,
        pos: [pIdx === 0 ? 'GOL' : pIdx < 4 ? 'ZAG' : pIdx < 8 ? 'MEI' : 'CA'],
        overall: 66 + ((sIdx + pIdx) % 16),
        facts: { role: 'reserva' },
      })),
    }))

    let draft = startCareerPlayerDraft(pool, 777, 3)
    expect(draft.options).toHaveLength(4)
    expect(saveCareerDraft(draft, null)).toBe(true)
    expect(loadCareerDraft(null)).toEqual(draft)

    // Reroll replaces options and decrements reroll count
    const beforeIds = draft.options.map((o) => o.id)
    draft = rerollCareerDraftOptions(draft, pool)
    expect(draft.rerolls).toBe(2)
    expect(draft.options.map((o) => o.id)).not.toEqual(beforeIds)

    // Manager is 100% free to draft non-goalkeepers on every single round if they choose!
    for (let i = 0; i < CAREER_DRAFT_TARGET; i++) {
      const nonKeeper = draft.options.find((o) => !o.pos.includes('GOL')) ?? draft.options[0]
      draft = pickCareerDraftPlayer(draft, pool, nonKeeper.id)
    }
    expect(isCareerDraftDone(draft)).toBe(true)
    expect(draft.picked).toHaveLength(22)
    expect(new Set(draft.picked.map((p) => p.id)).size).toBe(22)

    // Verify out-of-position improvisation penalty in engine/roster.ts: striker in goal drops to <= 30 OVR!
    const outfieldPlayer = draft.picked.find((p) => !p.pos.includes('GOL'))!
    expect(ratingInSlot(outfieldPlayer, 'GOL')).toBeLessThanOrEqual(30)

    clearCareerDraft(null)
    expect(loadCareerDraft(null)).toBeNull()
  })

  it('runs the continuous in-season FM loop: gate receipts, 4-match wages, live +1 OVR XP level-ups, 2-round scouts, windows, and press', () => {
    const squad22 = careerPlayersFromRoster(42, Array.from({ length: 22 }, (_, i) => ({
      ...roster[0],
      name: `Live Player ${i}`,
      pos: [i === 0 ? 'GOL' : i < 8 ? 'ZAG' : i < 15 ? 'MEI' : 'CA'] as RosterPlayer['pos'],
      overall: 70,
      squadId: `live-${i}`,
    }))).map((p, i) => ({
      ...p,
      age: i === 21 ? 19 : 24,
      overall: 70,
      potential: i === 21 ? 85 : 74,
      xp: i === 21 ? 82 : 10,
      contractYears: i === 15 ? 1 : 3,
    }))

    const catalogSquads: Squad[] = [catalogSquad({
      id: '2010-target-fc',
      club: 'Target FC',
      year: 2010,
      players: [
        { name: 'Window Target 1', pos: ['CA'], overall: 78, facts: { role: 'reserva' } },
        { name: 'Window Target 2', pos: ['PD'], overall: 75, facts: { role: 'reserva' } },
        { name: 'Window Target 3', pos: ['PE'], overall: 73, facts: { role: 'reserva' } },
        { name: 'Hidden Gem 4', pos: ['CA'], overall: 79, facts: { role: 'reserva' } },
        { name: 'Hidden Gem 5', pos: ['PD'], overall: 76, facts: { role: 'reserva' } },
      ],
    })]

    let state = beginCareerSeasonFromSquad({
      ...initial(),
      squad: squad22,
      training: { focus: 'attack', intensity: 'intense' },
      marketOffers: generateCareerMarketOffers({ ...initial(), squad: squad22 }, catalogSquads, 2),
    }, 5001)

    // Transfer window is open in round 0, closed in round 10, and open again in round 18
    expect(isCareerTransferWindowOpen(0)).toBe(true)
    expect(isCareerTransferWindowOpen(10)).toBe(false)
    expect(isCareerTransferWindowOpen(18)).toBe(true)

    // Can sign during open window while in-season
    expect(canSignMarketOffer(state, state.marketOffers[0])).toBe(true)
    state = signCareerMarketOffer(state, state.marketOffers[0].id)!
    expect(state.squad).toHaveLength(23)

    // Dispatch a 2-round delayed scout mission mid-season
    const cashBeforeScout = state.finances.cash
    state = startDelayedScoutMission(state, 'ATT')!
    expect(state.finances.cash).toBe(cashBeforeScout - SCOUT_MISSION_COST)
    expect(state.activeScoutMissions).toHaveLength(1)
    expect(state.activeScoutMissions[0].roundsLeft).toBe(2)

    // Match 1 (Home win 3x0): gate receipt credited, debut press conference triggered, young striker levels up +1 OVR!
    const cashBeforeM1 = state.finances.cash
    state = advanceCareerMatchday(state, {
      home: true,
      goalsFor: 3,
      goalsAgainst: 0,
      isKnockout: false,
      recentResults: ['win'],
      playedIndices: new Set([0, 1, 2, 21]),
      seasonRoster: state.squad,
      catalogPool: catalogSquads,
    })
    expect(state.matchesPlayedInSeason).toBe(1)
    expect(state.lastMatchRevenue).toBeGreaterThan(0)
    expect(state.finances.cash).toBe(cashBeforeM1 + state.lastMatchRevenue!)
    expect(state.squad[21].overall).toBe(71) // leveled up mid-season from 70 -> 71!
    expect(state.activeScoutMissions[0].roundsLeft).toBe(1)
    expect(state.pendingPress?.trigger).toBe('debut')

    // Resolve debut press conference
    const pres = describePressEvent(state, state.pendingPress!)
    expect(pres.choices).toHaveLength(3)
    const resolved = resolveCareerPressChoice(state, 'praise')
    expect(resolved.career.pendingPress).toBeNull()
    expect(resolved.career.morale).toBeGreaterThan(state.morale)
    expect(resolved.formDelta).toBe(1)
    state = resolved.career

    // Match 2 (Away): 2-round scout mission completes and delivers graded reports!
    state = advanceCareerMatchday(state, {
      home: false,
      goalsFor: 1,
      goalsAgainst: 1,
      isKnockout: false,
      recentResults: ['win', 'draw'],
      playedIndices: new Set([0, 1, 2]),
      seasonRoster: state.squad,
      catalogPool: catalogSquads,
    })
    expect(state.activeScoutMissions).toHaveLength(0)
    expect(state.scouts.length).toBeGreaterThan(0)
    expect(state.lastMatchRevenue).toBeNull()

    // Open negotiation from scout report while in-season
    const opened = openScoutedNegotiation(state, state.scouts[0].id)!
    expect(opened.marketOffers.length).toBeGreaterThan(state.marketOffers.length)
    state = opened

    // Match 3 & Match 4: monthly wage/TV settlement runs on Match 4 and logs a 'finance' news item
    state = advanceCareerMatchday(state, {
      home: false,
      goalsFor: 0,
      goalsAgainst: 1,
      isKnockout: false,
      recentResults: ['win', 'draw', 'loss'],
      playedIndices: new Set([0, 1]),
      seasonRoster: state.squad,
    })
    state = advanceCareerMatchday(state, {
      home: false,
      goalsFor: 1,
      goalsAgainst: 0,
      isKnockout: false,
      recentResults: ['draw', 'loss', 'win'],
      playedIndices: new Set([0, 1]),
      seasonRoster: state.squad,
    })
    expect(state.matchesPlayedInSeason).toBe(4)
    expect(state.news.some((n) => n.kind === 'finance')).toBe(true)
    expect(state.pendingPress).not.toBeNull()

    // Verify all 7 press triggers provide rich quotes, outlet tags, tactical stances, and distinct variants
    for (const trigger of ['debut', 'big-win', 'slump', 'knockout', 'star-contract', 'title-race', 'tactical-check'] as const) {
      const sample = { ...state, pendingPress: { id: `p:${trigger}`, round: 4, trigger, subjectPlayer: state.squad[0].name } }
      expect(isCareerState(sample)).toBe(true)
      const presentation = describePressEvent(sample, sample.pendingPress!)
      expect(presentation.outlet.length).toBeGreaterThan(3)
      expect(presentation.question.length).toBeGreaterThan(20)
      expect(presentation.choices).toHaveLength(3)
      for (const c of presentation.choices) {
        expect(c.stance.length).toBeGreaterThan(3)
        expect(c.label.length).toBeGreaterThan(15)
        expect(c.hint.length).toBeGreaterThan(5)
      }
      const variants = new Set(
        [1, 2, 3, 4].map((round) => describePressEvent(sample, { ...sample.pendingPress!, round }).question),
      )
      expect(variants.size).toBe(4)
    }

    const tiredSquad = state.squad.map((p, idx) => (idx < 3 ? { ...p, fatigue: 20 } : p))
    const tacticalPress = resolveCareerPressChoice(
      { ...state, squad: tiredSquad, pendingPress: { id: 'p:tac', round: 4, trigger: 'tactical-check', subjectPlayer: state.squad[0].name } },
      'protect',
    )
    expect(tacticalPress.career.squad[0].fatigue).toBe(14)

    // Closed window (round 10) blocks paid transfers, but emergency free agent opens if fit < 14
    const closedWindowState = {
      ...state,
      matchesPlayedInSeason: 10,
      marketOffers: [{
        ...state.marketOffers[0],
        id: 'free-agent-offer',
        fee: 0,
        monthlyWage: 5_000,
      }],
    }
    expect(canSellCareerPlayer(closedWindowState, closedWindowState.squad[2].id)).toBe(false)
    expect(canSignMarketOffer(closedWindowState, closedWindowState.marketOffers[0])).toBe(false)

    const injuryCrisisSquad = closedWindowState.squad.map((p, idx) => (idx >= 12 ? { ...p, injuredGames: 3 } : p))
    expect(isEmergencyFreeAgentAllowed(injuryCrisisSquad)).toBe(true)
    expect(canSignMarketOffer({ ...closedWindowState, squad: injuryCrisisSquad }, closedWindowState.marketOffers[0])).toBe(true)
  })

  it('prevents bench fatigue compounding, avoids double-billed wages, and sustains depth across seasons', () => {
    const baseSquad = careerPlayersFromRoster(77, Array.from({ length: 15 }, (_, i) => ({
      ...roster[0],
      name: `Core ${i}`,
      pos: [i < 2 ? 'GOL' : 'MEI'] as RosterPlayer['pos'],
      overall: 80,
      squadId: `core-${i}`,
    }))).map((p) => ({ ...p, fatigue: 10, contractYears: 3 }))

    const withHighPress = {
      ...initial(),
      status: 'in-season' as const,
      activeSeed: 99,
      division: 'B' as const,
      squad: baseSquad,
      tactics: { ...initialCareerTactics(), pressing: 'high' as const },
    }
    const preparedRoster = applyCareerMatchPrep(withHighPress.squad, withHighPress.tactics, withHighPress.morale)
    expect(preparedRoster[14].fatigue).toBe(15) // +5 pre-match high-press prep

    const afterMatch = advanceCareerMatchday(withHighPress, {
      home: false,
      goalsFor: 1,
      goalsAgainst: 0,
      isKnockout: false,
      recentResults: ['win'],
      playedIndices: new Set([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]),
      seasonRoster: preparedRoster,
    })
    // Bench players (indices 11..14) must NOT keep pre-match pressing fatigue
    expect(afterMatch.squad[14].fatigue).toBe(10)
    expect(afterMatch.squad[0].fatigue).toBe(15)

    // Completing a 36-match season (9 monthly payrolls already settled) settles only the remaining 3 months
    const completed = completeCareerSeason({
      ...afterMatch,
      matchesPlayedInSeason: 36,
    }, {
      seed: 99,
      outcome: 'champion',
      matches: 36,
      position: 1,
    })!
    const lastLedger = completed.finances.ledger.at(-1)!
    expect(lastLedger.wages).toBe(monthlyWageBill(withHighPress.squad) * 3)
    expect(completed.finances.wageBudget).toBeGreaterThanOrEqual(monthlyWageBill(completed.squad))

    // Squad < 16 with closed cap still generates $0 emergency free-agent offers and accepts them when fit < 14
    const thinSquad = completed.squad.slice(0, 13)
    const thinCareer = { ...completed, squad: thinSquad, matchesPlayedInSeason: 10 }
    const pool = POOLS.brasileirao().slice(0, 3)
    const offers = generateCareerMarketOffers(thinCareer, pool, 4)
    const freeOffer = offers.find((o) => o.fee === 0)
    expect(freeOffer).toBeDefined()
    expect(canSignMarketOffer({ ...thinCareer, finances: { ...thinCareer.finances, wageBudget: 1 } }, freeOffer!)).toBe(true)
  })

  it('plays an end-to-end Manager Mode career through draft, tactics, scouts, market, press, continental title, and Club World Cup', () => {
    const formation = FORMATIONS.find((f) => f.id === '4-3-3')!
    const draftPool = POOLS[careerLeaguePoolFor('spain')]()
    let career = createCareer({
      id: 'career-mundial-e2e',
      managerName: 'Treinador Teste',
      clubId: 'custom',
      clubName: 'Real Atlântico',
      region: 'spain',
      division: 'A',
      seed: 2026,
    })

    const playMatchStep = (s: SeasonState, seed: number, roundIdx: number) => {
      const rng = mulberry32((seed ^ (roundIdx * 0x9e3779b1)) >>> 0)
      if (s.phase === 'league') {
        if (s.mode === 'season' || s.mode === 'champions') return playSeasonRound(s, rng)
        return usesGroupStage(s.mode) ? playGroupRound(s, rng) : playLeagueRound(s, rng)
      }
      return playPlayoffLeg(s, rng)
    }

    const runCareerCompetition = (c: CareerState, comp: CareerCompetition, seed: number, prevResults: CareerCompetitionResult[]) => {
      let cur = c
      const cfg = careerGameConfig(cur, seed, comp, prevResults)
      const baseRoster = applyCareerMatchPrep(cur.squad, cur.tactics, cur.morale)
      const initialLineup = autoPickLineup(baseRoster, formation)
      const initialXI = lineupToXI(baseRoster, initialLineup, formation)
      const userTeam = buildUserTeam(cfg, initialXI)
      const { season } = buildSeasonFromConfig(cfg, userTeam, initialXI, drawRngForConfig(cfg), null, {
        pool: (league, cup) => (POOLS[cup ? `${league}Cup` : league] ?? POOLS[league])(),
      })

      let guard = 0
      while (season.phase !== 'champion' && season.phase !== 'eliminated' && season.phase !== 'failed' && guard++ < 80) {
        if (cur.pendingPress) {
          cur = resolveCareerPressChoice(cur, 'praise').career
        }
        const avgFatigue = cur.squad.reduce((sum, p) => sum + p.fatigue, 0) / Math.max(1, cur.squad.length)
        const targetIntensity = avgFatigue > 18 ? 'light' : 'normal'
        if (cur.training.intensity !== targetIntensity) {
          cur = { ...cur, training: { ...cur.training, intensity: targetIntensity } }
        }
        const matchRoster = applyCareerMatchPrep(cur.squad, cur.tactics, cur.morale)
        const rotationRoster = matchRoster.map((p) => (!p.pos.includes('GOL') && p.fatigue > 35 ? { ...p, overall: Math.max(20, p.overall - 6) } : p))
        const lineup = autoPickLineup(rotationRoster, formation)
        const xi = lineupToXI(matchRoster, lineup, formation)
        season.xiByTeam[season.userIndex] = xi
        season.teams[season.userIndex].ratings = ratingsFromXI(xi)
        const m = playMatchStep(season, seed + guard * 17, guard)!
        applyFatigue(matchRoster, lineup, {}, {}, mulberry32((seed + guard) >>> 0))
        const [gf, ga] = m.home ? [m.score.homeGoals, m.score.awayGoals] : [m.score.awayGoals, m.score.homeGoals]
        const playedIndices = new Set(lineup.filter((idx): idx is number => idx !== null))
        cur = advanceCareerMatchday(cur, {
          home: m.home,
          goalsFor: gf,
          goalsAgainst: ga,
          isKnockout: season.phase === 'playoffs' || m.pens !== undefined || m.aggregate !== undefined,
          recentResults: season.history.slice(-3).map((hm) => userMatchOutcome(hm)),
          playedIndices,
          seasonRoster: matchRoster,
          catalogPool: draftPool,
        })
      }
      const res = careerCompetitionResult(comp, season)
      expect(res).not.toBeNull()
      expect(season.history.length).toBeGreaterThan(0)
      return { career: cur, result: res!, season }
    }

    // Season 1: Full 22-player draft + training + tactics + scouting + market + league + domestic cup
    const s1Seed = 5050
    let draft = startCareerPlayerDraft(draftPool, s1Seed, 4)
    career = beginCareerSeasonDraft(career, s1Seed)
    while (!isCareerDraftDone(draft)) {
      const counts = new Map<string, number>()
      for (const p of draft.picked) for (const pos of p.pos) counts.set(pos, (counts.get(pos) ?? 0) + 1)
      const pick = [...draft.options].sort((a, b) => {
        const aGol = a.pos.includes('GOL') && (counts.get('GOL') ?? 0) < 2 ? 20 : 0
        const bGol = b.pos.includes('GOL') && (counts.get('GOL') ?? 0) < 2 ? 20 : 0
        return (b.overall + bGol) - (a.overall + aGol)
      })[0]!
      draft = pickCareerDraftPlayer(draft, draftPool, pick.id)
    }
    expect(draft.picked).toHaveLength(CAREER_DRAFT_TARGET)

    career = startCareerSeason(career, s1Seed)
    const draftCap = Math.max(career.finances.wageBudget, Math.round((monthlyWageBill(draft.picked) * 1.15) / 10_000) * 10_000)
    career = {
      ...career,
      squad: draft.picked,
      finances: { ...career.finances, wageBudget: draftCap },
      academy: youthIntakeFor(career),
      marketOffers: generateCareerMarketOffers(career, draftPool),
      tactics: updateCareerTactics(career.tactics, { style: 'offensive', pressing: 'normal' }),
    }
    // Exercise youth promotion, delayed scout mission, contract renewal, and market signing inside season 1
    if (career.academy[0]) career = promoteYouthProspect(career, career.academy[0].id) ?? career
    const expiring = career.squad.find((p) => p.contractYears <= 1)
    if (expiring) {
      const renewed = renewCareerPlayer(career.squad, career.finances, expiring.id)
      if (renewed) career = { ...career, ...renewed }
    }
    career = startDelayedScoutMission(career, 'ATT') ?? career
    const cheapOffer = career.marketOffers.find((o) => canSignMarketOffer(career, o))
    if (cheapOffer) career = signCareerMarketOffer(career, cheapOffer.id) ?? career

    const cal1 = careerCalendar(career)
    expect(cal1).toEqual(['league', 'domesticCup'])
    const res1: CareerCompetitionResult[] = []
    for (const comp of cal1) {
      const step = runCareerCompetition(career, comp, s1Seed + res1.length * 101, res1)
      career = step.career
      res1.push(step.result)
    }
    expect(isCareerCompetitionResults(res1)).toBe(true)

    // Complete Season 1 ensuring top-4 league qualification so Season 2 enters Champions League
    const s1End = completeCareerSeason(career, {
      seed: s1Seed,
      outcome: res1[0]!.outcome,
      matches: career.matchesPlayedInSeason,
      position: Math.min(res1[0]!.position ?? 1, 2),
      competitions: res1,
      roster: career.squad,
    })!
    expect(s1End.status).toBe('ready')
    expect(careerCalendar(s1End)).toContain('champions')
    career = s1End

    // Season 2: Training weeks + high-OVR elite squad wins Champions League to unlock Club World Cup
    const s2Seed = 6060
    const trained = runCareerTrainingWeek(career)
    expect(trained).not.toBeNull()
    career = trained!
    const boostedSquad = career.squad.map((p) => ({ ...p, overall: 96, potential: 98, fatigue: 0, yellowCards: 0, suspendedGames: 0, injuredGames: 0 }))
    career = beginCareerSeasonFromSquad({ ...career, squad: boostedSquad }, s2Seed)

    const cal2 = careerCalendar(career)
    expect(cal2).toEqual(['league', 'domesticCup', 'champions'])
    const res2: CareerCompetitionResult[] = []
    for (const comp of cal2) {
      const step = runCareerCompetition(career, comp, s2Seed + res2.length * 211, res2)
      career = step.career
      res2.push(step.result)
    }
    expect(res2.find((r) => r.competition === 'champions')?.outcome).toBe('champion')

    const s2End = completeCareerSeason(career, {
      seed: s2Seed,
      outcome: res2[0]!.outcome,
      matches: career.matchesPlayedInSeason,
      position: res2[0]!.position ?? 1,
      competitions: res2,
      roster: career.squad,
    })!
    career = s2End

    // Season 3: Calendar now includes Mundial de Clubes (clubworldcup)! Play all 4 competitions end-to-end.
    const cal3 = careerCalendar(career)
    expect(cal3).toEqual(['league', 'domesticCup', 'champions', 'clubworldcup'])
    const s3Seed = 7070
    career = beginCareerSeasonFromSquad(career, s3Seed)
    const res3: CareerCompetitionResult[] = []
    let mundialMatches = 0
    let mundialOutcome: CareerCompetitionResult['outcome'] | undefined
    for (const comp of cal3) {
      const step = runCareerCompetition(career, comp, s3Seed + res3.length * 307, res3)
      career = step.career
      res3.push(step.result)
      if (comp === 'clubworldcup') {
        mundialMatches = step.result.matches
        mundialOutcome = step.result.outcome
      }
    }
    expect(res3).toHaveLength(4)
    expect(isCareerCompetitionResults(res3)).toBe(true)
    expect(mundialMatches).toBeGreaterThanOrEqual(3)
    expect(mundialOutcome).toBe('champion')

    const s3End = completeCareerSeason(career, {
      seed: s3Seed,
      outcome: res3[0]!.outcome,
      matches: career.matchesPlayedInSeason,
      position: res3[0]!.position ?? 1,
      competitions: res3,
      roster: career.squad,
    })!
    expect(s3End.seasons).toHaveLength(3)
    expect(s3End.seasons[2]!.competitions?.some((r) => r.competition === 'clubworldcup' && r.outcome === 'champion')).toBe(true)
    expect(saveCareer(s3End, null)).toBe(true)
    const reloaded = loadCareer(null)!
    expect(reloaded.seasons[2]!.competitions).toEqual(res3)
    expect(reloaded.finances.cash).toBeGreaterThan(0)
    expect(reloaded.finances.wageBudget).toBeGreaterThanOrEqual(monthlyWageBill(reloaded.squad))
    expect(reloaded.board.status).not.toBe('sacked')
  })
})

describe('isCareerCompetitionResults', () => {
  const league = { competition: 'league', outcome: 'champion', matches: 38, position: 1 }
  const cup = { competition: 'domesticCup', outcome: 'eliminated', matches: 4 }
  const continental = { competition: 'champions', outcome: 'failed', matches: 6 }
  const world = { competition: 'clubworldcup', outcome: 'champion', matches: 1 }

  it('accepts a full season, each prefix of it and an empty list', () => {
    const season = [league, cup, continental, world]
    for (let length = 0; length <= season.length; length += 1) {
      expect(isCareerCompetitionResults(season.slice(0, length))).toBe(true)
    }
    expect(isCareerCompetitionResults([{ ...league, matches: 1, position: 30 }, { ...cup, matches: 38 }])).toBe(true)
  })

  it('refuses a value that is not a list, or a list longer than four', () => {
    for (const value of [undefined, null, 'league', 7, { 0: league }]) {
      expect(isCareerCompetitionResults(value)).toBe(false)
    }
    expect(isCareerCompetitionResults([league, cup, continental, world, { ...world, competition: 'sudamericana' }])).toBe(false)
  })

  it('refuses an entry that is not an object', () => {
    for (const entry of [null, undefined, 0, 'league', true]) {
      expect(isCareerCompetitionResults([entry])).toBe(false)
      expect(isCareerCompetitionResults([league, entry])).toBe(false)
    }
  })

  it('still reads an array entry that carries the fields, as before', () => {
    expect(isCareerCompetitionResults([Object.assign([], league)])).toBe(true)
    expect(isCareerCompetitionResults([[]])).toBe(false)
  })

  it('refuses an entry with a field missing', () => {
    const without = (entry: object, field: string) => Object.fromEntries(Object.entries(entry).filter(([key]) => key !== field))
    for (const field of ['competition', 'outcome', 'matches']) {
      expect(isCareerCompetitionResults([league, without(cup, field)])).toBe(false)
    }
    expect(isCareerCompetitionResults([without(league, 'position')])).toBe(false)
  })

  it('refuses a field of the wrong type or value', () => {
    for (const entry of [
      { ...league, competition: 'premier' },
      { ...league, competition: 1 },
      { ...league, outcome: 'won' },
      { ...league, outcome: 1 },
      { ...league, matches: '38' },
      { ...league, matches: 12.5 },
      { ...league, matches: Number.NaN },
      { ...league, position: '1' },
      { ...league, position: 1.5 },
    ]) {
      expect(isCareerCompetitionResults([entry])).toBe(false)
    }
  })

  it('refuses the league anywhere but first and the domestic cup anywhere but second', () => {
    expect(isCareerCompetitionResults([cup])).toBe(false)
    expect(isCareerCompetitionResults([continental])).toBe(false)
    expect(isCareerCompetitionResults([league, continental])).toBe(false)
    expect(isCareerCompetitionResults([league, league])).toBe(false)
    expect(isCareerCompetitionResults([league, cup, { ...league, position: undefined }])).toBe(false)
  })

  it('refuses a competition played twice', () => {
    expect(isCareerCompetitionResults([league, cup, continental, continental])).toBe(false)
    expect(isCareerCompetitionResults([league, cup, cup])).toBe(false)
  })

  it('takes matches only from 1 to 38', () => {
    for (const matches of [0, -1, 39]) {
      expect(isCareerCompetitionResults([league, { ...cup, matches }])).toBe(false)
    }
  })

  it('takes a league position only from 1 to 30', () => {
    for (const position of [0, -1, 31]) {
      expect(isCareerCompetitionResults([{ ...league, position }])).toBe(false)
    }
  })

  it('refuses a position on any competition but the league', () => {
    expect(isCareerCompetitionResults([league, { ...cup, position: 1 }])).toBe(false)
    expect(isCareerCompetitionResults([league, cup, { ...continental, position: 3 }])).toBe(false)
    expect(isCareerCompetitionResults([league, { ...cup, position: undefined }])).toBe(true)
  })
})
