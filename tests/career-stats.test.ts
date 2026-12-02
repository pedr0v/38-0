// The aggregation behind the career statistics screen of a Patrono (src/careerStats.ts). Pure
// functions over the trophy room, the medals and the head-to-head rows: no request, no storage.
import { afterEach, describe, expect, it } from 'vitest'
import {
  bestDrafts,
  careerCompetition,
  careerDateLabel,
  careerTitles,
  competitionPerformance,
  headToHeadPointsShare,
  outcomeStampClass,
  pointsShare,
  titleShare,
  topOpponents,
} from '../src/careerStats'
import { setLang } from '../src/i18n'
import type { MultiplayerMedalAward } from '../src/multiplayerMedals'
import type { MultiplayerHeadToHeadRow } from '../src/overallRanking'
import { campaignScore, emptyCareer, type CareerStats, type RecordEntry } from '../src/records'

afterEach(() => setLang('pt'))

function card(over: Partial<RecordEntry> = {}): RecordEntry {
  return { teamName: 'Time', mode: 'season', league: 'brasileirao', w: 0, d: 0, l: 0, outcome: 'ELIMINADO', date: '2026-11-01', ...over }
}

function career(byComp: CareerStats['byComp'], over: Partial<CareerStats> = {}): CareerStats {
  return { ...emptyCareer(), byComp, ...over }
}

function medal(over: Partial<MultiplayerMedalAward> = {}): MultiplayerMedalAward {
  return { id: 'm1', medalKey: 'arena_s5_champion', seasonKey: 's5', finalRank: 1, awardedAt: '2026-10-10T15:00:00Z', equipped: false, ...over }
}

function opponent(over: Partial<MultiplayerHeadToHeadRow> = {}): MultiplayerHeadToHeadRow {
  return {
    opponent_key: 'a'.repeat(64), userKey: null, display_name: 'Rival', is_member: false,
    encounters: 1, wins: 0, draws: 0, losses: 1, goals_for: 0, goals_against: 1, last_played_at: '2026-11-01T12:00:00Z', ...over,
  }
}

describe('pointsShare and titleShare', () => {
  it('counts 3 points a win and 1 a draw out of 3 a game, in whole percent', () => {
    expect(pointsShare(3, 1, 4)).toBe(83) // 10 of 12
    expect(pointsShare(38, 0, 38)).toBe(100)
    expect(pointsShare(0, 0, 5)).toBe(0)
    expect(pointsShare(1, 1, 3)).toBe(44) // 4 of 9 = 44.4
    expect(pointsShare(2, 1, 3)).toBe(78) // 7 of 9 = 77.8
  })

  it('has no share without a game or a campaign', () => {
    expect(pointsShare(0, 0, 0)).toBeNull()
    expect(titleShare(0, 0)).toBeNull()
  })

  it('caps the title share at every campaign', () => {
    expect(titleShare(1, 3)).toBe(33)
    expect(titleShare(2, 3)).toBe(67)
    expect(titleShare(5, 3)).toBe(100)
  })

  it('reads the head-to-head share from the matches', () => {
    expect(headToHeadPointsShare(opponent({ encounters: 4, wins: 2, draws: 1, losses: 1 }))).toBe(58) // 7 of 12
    expect(headToHeadPointsShare(opponent({ encounters: 0, wins: 0, draws: 0, losses: 0 }))).toBeNull()
  })
})

describe('competitionPerformance', () => {
  it('is empty for a new account', () => {
    expect(competitionPerformance(emptyCareer(), [])).toEqual([])
  })

  it('takes campaigns and titles from the career counters and W-D-L from the saved cards', () => {
    const rows = competitionPerformance(
      career({ 'single|brasileirao|season': { played: 10, titles: 2 } }),
      [
        card({ w: 30, d: 5, l: 3, outcome: 'CAMPEÃO' }),
        card({ w: 20, d: 10, l: 8, outcome: 'SEM TÍTULO' }),
      ],
    )
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      key: 'single|brasileirao|season', kind: 'single', played: 10, titles: 2, titleShare: 20,
      cards: 2, wins: 50, draws: 15, losses: 11,
    })
    // (50 * 3 + 15) / (76 * 3) = 165 / 228 = 72.4%
    expect(rows[0].pointsShare).toBe(72)
  })

  it('counts the cards where the counters are missing or behind', () => {
    const rows = competitionPerformance(career({}), [
      card({ mode: 'copadobrasil', w: 7, outcome: 'PERFEITO' }),
      card({ mode: 'copadobrasil', w: 3, l: 1 }),
    ])
    expect(rows[0]).toMatchObject({ key: 'single|brasileirao|copadobrasil', played: 2, titles: 1, titleShare: 50, pointsShare: 91 }) // 30 of 33
  })

  it('adds an old key without the kind to its solo twin and drops a key it cannot read', () => {
    const rows = competitionPerformance(career({
      'brasileirao|season': { played: 3, titles: 1 },
      'single|brasileirao|season': { played: 2, titles: 0 },
      'broken': { played: 9, titles: 9 },
      'multiplayer|selecoes|worldcup': { played: 0, titles: 0 },
    }), [])
    expect(rows.map((row) => [row.key, row.played, row.titles])).toEqual([['single|brasileirao|season', 5, 1]])
    expect(rows[0].pointsShare).toBeNull()
  })

  it('keeps solo and multiplayer apart and orders by campaigns, titles, then key', () => {
    const rows = competitionPerformance(career({
      'multiplayer|selecoes|worldcup': { played: 4, titles: 1 },
      'single|selecoes|worldcup': { played: 4, titles: 1 },
      'single|english|facup': { played: 4, titles: 2 },
      'single|brasileirao|season': { played: 9, titles: 0 },
    }), [card({ kind: 'multiplayer', league: 'selecoes', mode: 'worldcup', roomCode: 'ABCD', w: 4, d: 1, l: 2 })])
    expect(rows.map((row) => row.key)).toEqual([
      'single|brasileirao|season',
      'single|english|facup',
      'multiplayer|selecoes|worldcup',
      'single|selecoes|worldcup',
    ])
    expect(rows[2]).toMatchObject({ kind: 'multiplayer', cards: 1, pointsShare: 62 }) // 13 of 21
    expect(rows[3]).toMatchObject({ kind: 'single', cards: 0, pointsShare: null })
  })
})

describe('careerCompetition', () => {
  it('reads both key shapes', () => {
    expect(careerCompetition('multiplayer|selecoes|worldcup')).toEqual({ key: 'multiplayer|selecoes|worldcup', kind: 'multiplayer', league: 'selecoes', mode: 'worldcup' })
    expect(careerCompetition('english|season')).toEqual({ key: 'single|english|season', kind: 'single', league: 'english', mode: 'season' })
    expect(careerCompetition('nothing')).toBeNull()
  })
})

describe('bestDrafts', () => {
  it('is empty without cards', () => {
    expect(bestDrafts([])).toEqual([])
  })

  it('follows the order of the trophy wall and keeps five', () => {
    const cards = [
      card({ teamName: 'A', w: 20, d: 10, l: 8 }), // 200
      card({ teamName: 'B', w: 7, d: 0, l: 0, outcome: 'PERFEITO', mode: 'copadobrasil' }), // 6070
      card({ teamName: 'C', w: 25, d: 13, l: 0, outcome: 'CAMPEÃO INVICTO' }), // 1250
      card({ teamName: 'D', w: 2, d: 0, l: 1 }),
      card({ teamName: 'E', w: 5, d: 0, l: 1 }),
      card({ teamName: 'F', w: 1, d: 0, l: 1 }),
    ]
    const best = bestDrafts(cards)
    expect(best.map((draft) => draft.record.teamName)).toEqual(['B', 'C', 'A', 'E', 'D'])
    expect(best.map((draft) => draft.score)).toEqual(best.map((draft) => campaignScore(draft.record)))
    expect(best[0].pointsShare).toBe(100)
  })

  it('breaks a tie by the points share, then the newer date, then the name', () => {
    const best = bestDrafts([
      card({ teamName: 'Old', w: 5, d: 0, l: 2, date: '2026-01-01' }),
      card({ teamName: 'Many draws', w: 5, d: 4, l: 2, date: '2026-01-01' }),
      card({ teamName: 'New', w: 5, d: 0, l: 2, date: '2026-05-01' }),
      card({ teamName: 'Also new', w: 5, d: 0, l: 2, date: '2026-05-01' }),
    ], 10)
    expect(best.map((draft) => draft.record.teamName)).toEqual(['Also new', 'New', 'Old', 'Many draws'])
  })
})

describe('careerTitles', () => {
  it('lists the champion cards and the first-place medals, newest first', () => {
    const titles = careerTitles(
      [
        card({ teamName: 'Old champ', outcome: 'CAMPEÃO', date: '2026-01-05' }),
        card({ teamName: 'Out', outcome: 'ELIMINADO', date: '2026-12-01' }),
        card({ teamName: 'Unbeaten, no cup', outcome: 'INVICTO SEM TAÇA', date: '2026-12-02' }),
        card({ teamName: 'Perfect', outcome: 'PERFEITO', date: '2026-11-01', kind: 'multiplayer', roomCode: 'ROOM' }),
      ],
      [
        medal({ id: 'gold', awardedAt: '2026-11-01T10:00:00Z' }),
        medal({ id: 'second', finalRank: 2, awardedAt: '2026-12-10T10:00:00Z' }),
        medal({ id: 'none', finalRank: null, awardedAt: '2026-12-11T10:00:00Z' }),
      ],
    )
    expect(titles.map((title) => title.source === 'campaign' ? title.record.teamName : title.medal.id)).toEqual(['Perfect', 'gold', 'Old champ'])
    expect(titles.map((title) => title.date)).toEqual(['2026-11-01', '2026-11-01', '2026-01-05'])
  })

  it('puts a title without a readable date last and is empty for a new account', () => {
    const titles = careerTitles([card({ teamName: 'No date', outcome: 'CAMPEÃO', date: 'ontem' }), card({ teamName: 'Dated', outcome: 'CAMPEÃO' })])
    expect(titles.map((title) => title.source === 'campaign' && title.record.teamName)).toEqual(['Dated', 'No date'])
    expect(careerTitles([], [])).toEqual([])
  })
})

describe('topOpponents', () => {
  it('keeps the most met first, then the latest, and drops empty rows', () => {
    const rows = topOpponents([
      opponent({ opponent_key: '1'.repeat(64), display_name: 'Once', encounters: 1 }),
      opponent({ opponent_key: '2'.repeat(64), display_name: 'Often', encounters: 7 }),
      opponent({ opponent_key: '3'.repeat(64), display_name: 'Latest', encounters: 1, last_played_at: '2026-11-10T12:00:00Z' }),
      opponent({ opponent_key: '4'.repeat(64), display_name: 'Never', encounters: 0 }),
    ])
    expect(rows.map((row) => row.display_name)).toEqual(['Often', 'Latest', 'Once'])
    expect(topOpponents(rows, 2)).toHaveLength(2)
    expect(topOpponents([])).toEqual([])
  })
})

describe('labels', () => {
  it('stamps an outcome as the trophy wall does', () => {
    expect(outcomeStampClass('PERFEITO')).toBe('stamp-perfect')
    expect(outcomeStampClass('CAMPEÃO')).toBe('stamp-title')
    expect(outcomeStampClass('CAMPEÃO INVICTO')).toBe('stamp-title')
    expect(outcomeStampClass('INVICTO SEM TAÇA')).toBe('stamp-good')
    expect(outcomeStampClass('ELIMINADO')).toBe('stamp-out')
  })

  it('prints a date in the language of the page', () => {
    setLang('pt')
    expect(careerDateLabel('2026-11-20')).toBe('20/11/2026')
    setLang('en')
    expect(careerDateLabel('2026-11-20T23:00:00Z')).toBe('11/20/2026')
    setLang('es')
    expect(careerDateLabel('2026-11-20')).toBe('20/11/2026')
    expect(careerDateLabel('ontem')).toBe('ontem')
  })
})
