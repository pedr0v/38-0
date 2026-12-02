import { describe, expect, it } from 'vitest'
import {
  buildClubWorldCupPool,
  CLUB_WORLD_CUP_CAMPAIGNS,
  CLUB_WORLD_CUP_MISSING_FINALISTS,
  CLUB_WORLD_CUP_PLAYER_COUNT,
  CLUB_WORLD_CUP_SQUAD_COUNT,
} from '../src/data/clubWorldCupPool'
import { buildChampionsPool } from '../src/data/championsPool'
import { SQUADS as BRASILEIRAO } from '../src/data/squadsData.brasileirao'
import { SQUADS as CHAMPIONS_EXPANSION } from '../src/data/squadsData.champions'
import { SQUADS as ENGLISH } from '../src/data/squadsData.english'
import { SQUADS as LIBERTADORES } from '../src/data/squadsData.libertadores'
import { SQUADS as WORLD_CLUBS } from '../src/data/squadsData.clubworldcup'

function pool() {
  return buildClubWorldCupPool(
    buildChampionsPool(CHAMPIONS_EXPANSION, ENGLISH),
    LIBERTADORES,
    BRASILEIRAO,
    WORLD_CLUBS,
  )
}

describe('Club World Cup pool eligibility', () => {
  it('covers every played Intercontinental Cup final with the clubs that actually took part', () => {
    const campaigns = CLUB_WORLD_CUP_CAMPAIGNS.filter(({ tournament }) => tournament === 'intercontinental-cup')
    const editions = new Map<number, typeof campaigns>()
    for (const campaign of campaigns) {
      editions.set(campaign.edition, [...(editions.get(campaign.edition) ?? []), campaign])
    }

    expect([...editions.keys()]).toEqual([
      1960, 1961, 1962, 1963, 1964, 1965, 1966, 1967, 1968, 1969,
      1970, 1971, 1972, 1973, 1974, 1976, 1977, 1979, 1980, 1981,
      1982, 1983, 1984, 1985, 1986, 1987, 1988, 1989, 1990, 1991,
      1992, 1993, 1994, 1995, 1996, 1997, 1998, 1999, 2000, 2001,
      2002, 2003, 2004,
    ])
    for (const finalists of editions.values()) {
      expect(finalists.map(({ result }) => result).sort()).toEqual(['champion', 'runner-up'])
    }
    expect(campaigns).toContainEqual({
      tournament: 'intercontinental-cup', edition: 1971, result: 'runner-up', squadId: '1971-panathinaikos',
    })
    expect(campaigns).toContainEqual({
      tournament: 'intercontinental-cup', edition: 1974, result: 'champion', squadId: '1974-atletico-madrid',
    })
    expect(campaigns).toContainEqual({
      tournament: 'intercontinental-cup', edition: 1979, result: 'runner-up', squadId: '1979-malmo-ff',
    })
  })

  it('covers every FIFA Club World Cup champion and runner-up with an edition-specific squad', () => {
    const finalists = CLUB_WORLD_CUP_CAMPAIGNS.filter(
      ({ tournament, result }) => tournament === 'fifa-club-world-cup' && (result === 'champion' || result === 'runner-up'),
    )
    const editions = new Map<number, typeof finalists>()
    for (const finalist of finalists) {
      editions.set(finalist.edition, [...(editions.get(finalist.edition) ?? []), finalist])
    }

    expect([...editions.keys()]).toEqual([
      2000, 2005, 2006, 2007, 2008, 2009, 2010, 2011, 2012, 2013, 2014,
      2015, 2016, 2017, 2018, 2019, 2020, 2021, 2022, 2023, 2025,
    ])
    for (const editionFinalists of editions.values()) {
      expect(editionFinalists.map(({ result }) => result).sort()).toEqual(['champion', 'runner-up'])
    }
    expect(CLUB_WORLD_CUP_MISSING_FINALISTS).toEqual([])
  })

  it('covers every final of the annual FIFA Intercontinental Cup', () => {
    const finalists = CLUB_WORLD_CUP_CAMPAIGNS.filter(
      ({ tournament }) => tournament === 'fifa-intercontinental-cup',
    )
    expect(finalists).toEqual([
      { tournament: 'fifa-intercontinental-cup', edition: 2024, result: 'champion', squadId: '2024-real-madrid' },
      { tournament: 'fifa-intercontinental-cup', edition: 2024, result: 'runner-up', squadId: 'clubworldcup-2024-pachuca' },
      { tournament: 'fifa-intercontinental-cup', edition: 2025, result: 'champion', squadId: '2025-paris-saint-germain' },
      { tournament: 'fifa-intercontinental-cup', edition: 2025, result: 'runner-up', squadId: '2025-flamengo' },
    ])
  })

  it('returns only explicitly eligible campaign squads and rejects silent source drift', () => {
    const actual = pool()
    const eligibleIds = new Set(CLUB_WORLD_CUP_CAMPAIGNS.map(({ squadId }) => squadId))

    expect(actual).toHaveLength(CLUB_WORLD_CUP_SQUAD_COUNT)
    expect(actual.reduce((total, squad) => total + squad.players.length, 0)).toBe(CLUB_WORLD_CUP_PLAYER_COUNT)
    expect(new Set(actual.map(({ id }) => id))).toEqual(eligibleIds)
    expect(actual.map(({ id }) => id)).not.toContain('1956-reims')
    expect(actual.map(({ id }) => id)).not.toContain('2009-avai-guest')
    const sourceIds = new Set(buildChampionsPool(CHAMPIONS_EXPANSION, ENGLISH).map(({ id }) => id))
    for (const declinedChampion of ['1971-ajax', '1973-ajax', '1974-bayern-munich', '1977-liverpool', '1979-nottm-forest']) {
      expect(sourceIds.has(declinedChampion), declinedChampion).toBe(true)
      expect(actual.map(({ id }) => id)).not.toContain(declinedChampion)
    }
    const byId = new Map(actual.map((squad) => [squad.id, squad]))
    for (const campaign of CLUB_WORLD_CUP_CAMPAIGNS) {
      expect(byId.get(campaign.squadId)?.year, campaign.squadId).toBe(campaign.edition)
    }

    const withoutChelsea = WORLD_CLUBS.filter(({ id }) => id !== 'clubworldcup-2025-chelsea')
    expect(() => buildClubWorldCupPool(
      buildChampionsPool(CHAMPIONS_EXPANSION, ENGLISH), LIBERTADORES, BRASILEIRAO, withoutChelsea,
    )).toThrow('Club World Cup campaign squads missing from source data: clubworldcup-2025-chelsea')
  })

  it('uses official tournament squads for finalists missing from the existing historical pools', () => {
    const byId = new Map(WORLD_CLUBS.map((squad) => [squad.id, squad]))
    const corinthians = byId.get('clubworldcup-2000-corinthians')
    const chelsea = byId.get('clubworldcup-2025-chelsea')
    const pachuca = byId.get('clubworldcup-2024-pachuca')

    expect(corinthians?.players).toHaveLength(23)
    expect(corinthians?.players.map(({ name }) => name)).toEqual(expect.arrayContaining([
      'Dida', 'Vampeta', 'Marcelinho Carioca', 'Freddy Rincón', 'Luizão', 'Edílson', 'Marcos Senna',
    ]))
    expect(chelsea?.players).toHaveLength(29)
    expect(chelsea?.players.map(({ name }) => name)).toEqual(expect.arrayContaining([
      'Robert Sánchez', 'Cole Palmer', 'Moisés Caicedo', 'João Pedro', 'Roméo Lavia',
    ]))
    expect(pachuca?.players).toHaveLength(26)
    expect(pachuca?.players.map(({ name }) => name)).toEqual(expect.arrayContaining([
      'Carlos Moreno', 'Nelson Deossa', 'Oussama Idrissi', 'Salomón Rondón', 'Elías Montiel',
    ]))
  })
})
