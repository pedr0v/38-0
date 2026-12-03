import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  MP_SCORING_FORMULA_VERSION,
  PASSPORT_BONUS_EXCLUDED_FAMILIES,
  PASSPORT_FAMILIES,
  PgNumeric,
  arenaAttemptsUsed,
  arenaRankedResults,
  arenaResultScore,
  arenaResultStars,
  arenaSeasonStanding,
  canonicalTimestamp,
  compareArenaRows,
  compareCompetitionRows,
  compareSeasonRows,
  compareStatRows,
  compareWeekendRows,
  competitionRankedResults,
  competitionStanding,
  dailyStats,
  decayPortfolio,
  familyPortfolio,
  inWindow,
  isArenaEligible,
  isSeasonEligible,
  latestRow,
  passActive,
  passStanding,
  passStartsAt,
  rankRooms,
  rankRows,
  rankingPeriod,
  requiredPassportFamilies,
  resultPoints,
  seasonRankedResults,
  seasonRawPoints,
  seasonStanding,
  seasonWindowAt,
  statStanding,
  toMicros,
  v4ResultScore,
  weekendRankedResults,
  weekendStanding,
  type CompetitionResult,
  type RankedResult,
  type RankingPeriod,
  type RankingPeriodName,
  type ScoringResult,
  type SeasonWindow,
} from '../supabase/functions/_shared/mpScoring/index.ts'
import {
  PASS_MARKS,
  PASS_MAX_LEVEL,
  PASS_PROGRESS_LEGS,
  PASS_REQUIRED_FAMILIES,
  PASS_RULES,
  PASS_TOP_LEVEL,
  passBonus,
  passLevel,
  passLevelMiles,
  passPageStamps,
  passProgressLevel,
  passProgressLevelMiles,
} from '../supabase/functions/_shared/multiplayerPassMiles.ts'

// Golden fixtures come from the production SQL functions on PostgreSQL 17:
// scripts/mp-refactor/generate-scoring-fixtures.mjs. Regenerate them after a scoring migration.
// db:verify points MP_SCORING_GOLDEN at a copy generated from the migrations under test.
const goldenPath = process.env.MP_SCORING_GOLDEN ?? resolve(import.meta.dirname, 'fixtures/mp-scoring/golden.json')
const golden = JSON.parse(readFileSync(goldenPath, 'utf8'))

// A scoring SQL change must come with a formula version bump (and the rescore that it implies):
// update both values together. The hash is md5 over md5(prosrc) of the ported SQL functions.
// 0203 (Copa Sudamericana) changed the SQL text of passport status, season portfolio and
// competition ranking but no score of a result that exists, so the version stays at 1.
// 0204 (Bundesliga, Serie A and Ligue 1 rooms) changed the SQL text of passport status, season
// portfolio and competition ranking and added multiplayer_passport_family, but no score of a result
// that exists, so the version stays at 1.
// 0208 (Liga MX, Argentina and MLS rooms) changed the SQL text of multiplayer_passport_family and
// multiplayer_competition_ranking, again with no score of an existing result moving.
// With 0204 and 0208 rewritten on the body of 0203, the last definitions hold the Copa Sudamericana
// and the six leagues together: the text changes, no score of an existing result does.
// 0210 (a Passport page for each of the six league rooms, outside the bonus) changed the SQL text of
// multiplayer_passport_family, passport status and season portfolio. A league result now scores on
// its own page, and no league room was played before it (they open with season 7), so no score of
// an existing result moves and the version stays at 1. Its passport status also lists the seven
// pages of season 7 only from the start of season 7: a rule about which pages are listed, not a score.
// 0212 (passport status reads only the rooms of the caller) changed how passport status finds its
// rows, not the rows: supabase/tests/passport-own-rooms.sql compares it with the body of 0210 player
// by player, so the version stays at 1.
// 0225 (the Passport miles) changed the season portfolio and the season ranking order and added the
// seven multiplayer_pass_* functions the port mirrors. The new rule starts with season 7
// (multiplayer_pass_starts_at): a season that started before it keeps the 0210 body result for
// result (the golden compares every earlier window), and season 7 has no closed total to rescore,
// so the version stays at 1.
const PINNED_SCORING_SQL = { version: 1, hash: '464916c127ac130d17a39e4664a8264d' }

const results: ScoringResult[] = golden.results.rows.map((values: unknown[]) => {
  const row = Object.fromEntries(golden.results.columns.map((column: string, index: number) => [column, values[index]]))
  return row as unknown as ScoringResult
})
const users = [...new Set(results.map((result) => result.user_id))].sort()

function groupByUser<T extends { user_id: string }>(rows: T[]): Map<string, T[]> {
  const map = new Map<string, T[]>()
  for (const row of rows) {
    const list = map.get(row.user_id) ?? []
    list.push(row)
    map.set(row.user_id, list)
  }
  return map
}

interface GoldenSeason {
  season_key: string
  start: string
  end: string
  rows: Array<Record<string, unknown> & { user_id: string }>
  ranked: Array<{ rank: number; user_id: string }>
  arena: Array<Record<string, unknown> & { user_id: string; rank: number }>
}
interface GoldenRankingRow { rank: number; user_id: string; display_name: string; total: number; rooms_played: number }

const seasonWindow = (season: GoldenSeason) => ({ seasonStart: season.start, seasonEnd: season.end, seasonKey: season.season_key })
const attemptsByUser = groupByUser((golden.attempts as Array<[string, string]>).map(([userId, consumedAt]) => ({ user_id: userId, consumed_at: consumedAt })))
const clock = golden.clock as { now: string; today_sp: string; week_start_sp: string; month_start_sp: string }
const period = (name: RankingPeriodName): RankingPeriod => ({ name, todaySp: clock.today_sp, weekStartSp: clock.week_start_sp, monthStartSp: clock.month_start_sp })

// Every standing the golden checks, computed from a result list. The timestamp tests run it on
// the same rows written the way Postgres and PostgREST return them and expect the same output.
function computeAll(rows: ScoringResult[]) {
  const allByUser = groupByUser(rows)
  const pass = (golden.passRows as GoldenSeason[]).map((season) => ({
    season,
    standings: users.map((userId) => ({ userId, standing: passStanding(allByUser.get(userId) ?? [], seasonWindow(season)) })),
  }))
  const seasons = (golden.seasonRows as GoldenSeason[]).map((season) => {
    const window = seasonWindow(season)
    const seasonByUser = groupByUser(seasonRankedResults(rows, window))
    const arenaByUser = groupByUser(arenaRankedResults(rows, window))
    // The miles also read the rooms with 2 or 3 humans, which seasonRankedResults leaves out.
    const standings = users.map((userId) => ({ userId, standing: seasonStanding(seasonByUser.get(userId) ?? [], window, allByUser.get(userId) ?? []) }))
    const arena = users.map((userId) => ({
      userId,
      standing: arenaSeasonStanding(arenaByUser.get(userId) ?? [], window),
      attemptsUsed: arenaAttemptsUsed(attemptsByUser.get(userId) ?? [], window),
    }))
    return { season, standings, arena }
  })
  const weekend = (golden.weekend as Array<{ event_id: string; starts_at: string; ends_at: string; rows: Array<Record<string, unknown> & { user_id: string }> }>).map((event) => {
    const window = { id: event.event_id, startsAt: event.starts_at, endsAt: event.ends_at }
    const byUser = groupByUser(weekendRankedResults(rows, window))
    return { event, standings: users.map((userId) => ({ userId, standing: weekendStanding(byUser.get(userId) ?? [], window) })) }
  })
  const competitionInputs = new Map<string, Map<string, CompetitionResult[]>>()
  const competition = (family: string, periodName: RankingPeriodName) => {
    let byUser = competitionInputs.get(family)
    if (!byUser) {
      byUser = groupByUser(competitionRankedResults(rows, family))
      competitionInputs.set(family, byUser)
    }
    const scoped = periodName === 'all' ? null : period(periodName)
    return users.map((userId) => ({ userId, standing: competitionStanding(byUser!.get(userId) ?? [], family, scoped) }))
  }
  const rowsByUser = groupByUser(rows)
  const stats = new Map(users.map((userId) => [userId, dailyStats(rowsByUser.get(userId) ?? [])]))
  const stat = (kind: 'goals' | 'assists', periodName: RankingPeriodName) => users.map((userId) => ({
    userId,
    standing: statStanding(stats.get(userId)!, kind, periodName === 'all' ? null : period(periodName)),
  }))
  const passport = (golden.passport as Array<{ user_id: string; rows: { season_key: string; season_start: string; season_end: string } }>).map((entry) => {
    const window = { seasonStart: entry.rows.season_start, seasonEnd: entry.rows.season_end, seasonKey: entry.rows.season_key }
    const own = seasonRankedResults(rows, window).filter((row) => row.user_id === entry.user_id)
    return seasonStanding(own, window, allByUser.get(entry.user_id) ?? [])
  })
  return { seasons, weekend, competition, stat, passport, pass }
}

// rank 1..n under the read's order, as [user_id] in rank order.
function rankedUserIds<T>(rows: Array<{ userId: string; standing: T | null; attemptsUsed?: number }>, compare: (left: T & { userId: string; attemptsUsed: number }, right: T & { userId: string; attemptsUsed: number }) => number): string[] {
  const present = rows.filter((row) => row.standing != null).map((row) => ({ ...row.standing!, userId: row.userId, attemptsUsed: row.attemptsUsed ?? 0 }))
  return rankRows(present, compare).map((row) => row.userId)
}

function expectRankingRows(actual: Array<{ userId: string; standing: { total: number; roomsPlayed: number; displayName: string } | null }>, expected: GoldenRankingRow[], label: string) {
  const byUser = new Map(expected.map((row) => [row.user_id, row]))
  for (const { userId, standing } of actual) {
    const row = byUser.get(userId)
    if (!row) {
      expect(standing, `${label} ${userId}`).toBeNull()
      continue
    }
    expect({ total: standing?.total, rooms_played: standing?.roomsPlayed, display_name: standing?.displayName }, `${label} ${userId}`)
      .toEqual({ total: row.total, rooms_played: row.rooms_played, display_name: row.display_name })
  }
  expect(expected.length, label).toBeLessThan(100) // the reads were called with limit 100
}

const canonical = computeAll(results)

describe('mp-scoring golden fixtures (SQL on PostgreSQL 17)', () => {
  it('has a meaningful fixture', () => {
    expect(results.length).toBeGreaterThan(1000)
    expect(golden.seasonRows.some((season: GoldenSeason) => season.rows.some((row) => row.passport_complete))).toBe(true)
    // Season 7, the miles: each step of the bonus, the seal without level 30, and miles with no season row.
    const season7 = (golden.seasonRows as GoldenSeason[]).find((season) => season.start === passStartsAt())!
    const levels = season7.rows.map((row) => row.passport_level as number)
    expect(levels.some((level) => level >= 30)).toBe(true)
    expect(levels.some((level) => level >= 20 && level < 30)).toBe(true)
    expect(levels.some((level) => level >= 10 && level < 20)).toBe(true)
    expect(levels.some((level) => level > 0 && level < 10)).toBe(true)
    expect(season7.rows.some((row) => row.passport_all_competitions && !row.passport_complete)).toBe(true)
    expect(season7.rows.every((row) => row.passport_complete === ((row.passport_level as number) >= 30))).toBe(true)
    const pass7 = (golden.passRows as GoldenSeason[]).find((season) => season.start === passStartsAt())!
    const ranked7 = new Set(season7.rows.map((row) => row.user_id))
    expect(pass7.rows.some((row) => !ranked7.has(row.user_id) && (row.miles as number) === PASS_RULES.smallRoomMiles * PASS_RULES.smallRoomCap)).toBe(true)
    expect(pass7.rows.some((row) => (row.small_rooms as number) === PASS_RULES.smallRoomCap && (row.rooms as number) > 0)).toBe(true)
    // An earlier season has no miles in its ranking, and the miles function still answers its window.
    for (const season of golden.seasonRows as GoldenSeason[]) {
      if (passActive(season.start)) continue
      expect(season.rows.every((row) => row.passport_miles === 0 && row.passport_level === 0 && row.passport_all_competitions === false), season.season_key).toBe(true)
    }
    expect((golden.passRows as GoldenSeason[]).filter((season) => !passActive(season.start) && season.rows.length > 0).length).toBeGreaterThan(3)
  })

  it('pins the formula version to the scoring SQL', () => {
    // The 16 ported functions, multiplayer_passport_family (0204, 0210), the family map two of them
    // read, and the seven functions of the Passport miles (0225).
    expect(Object.keys(golden.formula.functions)).toHaveLength(24)
    expect({ version: MP_SCORING_FORMULA_VERSION, hash: golden.formula.hash }).toEqual(PINNED_SCORING_SQL)
  })

  it('matches Postgres numeric division, product and power() digit for digit', () => {
    for (const [left, right, quotient] of golden.primitives.divisions) {
      expect(PgNumeric.of(left).div(PgNumeric.of(right)).toString(), `${left} / ${right}`).toBe(quotient)
    }
    for (const [left, right, product] of golden.primitives.products) {
      expect(PgNumeric.of(left).mul(PgNumeric.of(right)).toString(), `${left} * ${right}`).toBe(product)
    }
    expect(golden.primitives.power075).toHaveLength(3001)
    golden.primitives.power075.forEach((value: string, n: number) => {
      expect(PgNumeric.of('0.75').powInt(PgNumeric.of(n)).toString(), `0.75^${n}`).toBe(value)
    })
    golden.primitives.power05.forEach((value: string, n: number) => {
      expect(PgNumeric.of('0.5').powInt(PgNumeric.of(n)).toString(), `0.5^${n}`).toBe(value)
    })
  })

  it('matches multiplayer_season_window_at at every boundary', () => {
    for (const probe of golden.windows) {
      const window = seasonWindowAt(probe.probe)
      expect({ start: window.seasonStart, end: window.seasonEnd, key: window.seasonKey, number: window.seasonNumber }, probe.probe)
        .toEqual({ start: probe.start, end: probe.end, key: probe.key, number: probe.number })
    }
  })

  it('matches the generated points column (multiplayer_result_points)', () => {
    for (const result of results) expect(result.points, result.id).toBe(resultPoints(result.final_rank))
  })

  it('matches the per-result v4, Arena and Weekend-multiplied scores digit for digit', () => {
    const byId = new Map(rankRooms(results, isSeasonEligible).map((result) => [result.id, result]))
    expect(golden.resultScores.length).toBeGreaterThan(800)
    for (const [id, humanRank, v4, arena, raw] of golden.resultScores) {
      const result = byId.get(id)!
      expect(result.human_rank, id).toBe(humanRank)
      expect(v4ResultScore(humanRank, result.human_count, result).toString(), id).toBe(v4)
      expect(arenaResultScore(humanRank, result.human_count, result).toString(), id).toBe(arena)
      expect(seasonRawPoints(result).toString(), id).toBe(raw)
    }
  })

  it('matches multiplayer_decay_portfolio and multiplayer_family_portfolio, floor boundaries included', () => {
    for (const portfolio of golden.portfolios) {
      const { input } = portfolio
      const scores = input.scores.map((score: string | null) => (score == null ? null : PgNumeric.of(score)))
      const decay = decayPortfolio(scores, input.stars, input.encyclopedia)
      expect({
        contribution_points: decay.contributionPoints.toString(),
        normal_completed: decay.normalCompleted,
        encyclopedia_completed: decay.encyclopediaCompleted,
        stars_completed: decay.starsCompleted,
      }).toEqual(portfolio.decay)
      // The inputs keep the generator's text (`...T03:00:00Z`); the module normalizes it.
      const family = familyPortfolio(input.family, scores, input.stars, input.encyclopedia, input.seasonStart)
      expect({
        contribution_points: family.contributionPoints.toString(),
        normal_completed: family.normalCompleted,
        encyclopedia_completed: family.encyclopediaCompleted,
        stars_completed: family.starsCompleted,
      }).toEqual(portfolio.family)
    }
  })

  it('matches multiplayer_season_portfolio_rows_for_users and the season ranking order for every window', () => {
    for (const { season, standings } of canonical.seasons) {
      const expected = new Map(season.rows.map((row) => [row.user_id, row]))
      for (const { userId, standing } of standings) {
        const row = expected.get(userId)
        if (!row) {
          expect(standing, `${season.season_key} ${userId}`).toBeNull()
          continue
        }
        expect({
          display_name: standing?.displayName,
          is_member: standing?.isMember,
          total_points: standing?.totalPoints,
          titles: standing?.titles,
          rooms_played: standing?.roomsPlayed,
          families_played: standing?.familiesPlayed,
          passport_complete: standing?.passportComplete,
          passport_miles: standing?.passportMiles,
          passport_level: standing?.passportLevel,
          passport_all_competitions: standing?.passportAllCompetitions,
        }, `${season.season_key} ${userId}`).toEqual({
          display_name: row.display_name,
          is_member: row.is_member,
          total_points: row.total_points,
          titles: row.titles,
          rooms_played: row.rooms_played,
          families_played: row.families_played,
          passport_complete: row.passport_complete,
          passport_miles: row.passport_miles,
          passport_level: row.passport_level,
          passport_all_competitions: row.passport_all_competitions,
        })
      }
      expect(rankedUserIds(standings, compareSeasonRows), season.season_key).toEqual(season.ranked.map((row) => row.user_id))
    }
  })

  it('matches multiplayer_pass_rows_for_users for every window (the miles, their sources and the weeks)', () => {
    for (const { season, standings } of canonical.pass) {
      const expected = new Map(season.rows.map((row) => [row.user_id, row]))
      for (const { userId, standing } of standings) {
        const row = expected.get(userId)
        if (!row) {
          expect(standing, `${season.season_key} ${userId}`).toBeNull()
          continue
        }
        expect(standing && {
          user_id: userId,
          miles: standing.miles,
          level: standing.level,
          rooms: standing.rooms,
          small_rooms: standing.smallRooms,
          days: standing.days,
          competitions: standing.competitions,
          styles: standing.styles,
          required_competitions: standing.requiredCompetitions,
          all_competitions: standing.allCompetitions,
          room_miles: standing.roomMiles,
          day_miles: standing.dayMiles,
          competition_miles: standing.competitionMiles,
          style_miles: standing.styleMiles,
          complete_miles: standing.completeMiles,
          small_miles: standing.smallMiles,
          week_bonus_miles: standing.weekBonusMiles,
          weeks: standing.weeks,
        }, `${season.season_key} ${userId}`).toEqual(row)
      }
    }
  })

  it('matches the numbers of the miles: the rule, the levels, the bonus, the required competitions and the start', () => {
    expect(passStartsAt()).toBe(golden.pass.starts_at)
    expect(passStartsAt()).toBe('2026-11-30T03:00:00.000000Z')
    expect({
      room_miles: PASS_RULES.roomMiles,
      day_miles: PASS_RULES.dayMiles,
      competition_miles: PASS_RULES.competitionMiles,
      style_miles: PASS_RULES.styleMiles,
      complete_miles: PASS_RULES.completeMiles,
      week_goal: PASS_RULES.weekGoal,
      week_bonus: PASS_RULES.weekBonus,
      small_room_miles: PASS_RULES.smallRoomMiles,
      small_room_cap: PASS_RULES.smallRoomCap,
    }).toEqual(golden.pass.rules)
    expect([...PASS_REQUIRED_FAMILIES]).toEqual(golden.pass.required)
    expect(golden.pass.levels).toHaveLength(1401)
    for (const [miles, level, bonus] of golden.pass.levels as Array<[number, number, string]>) {
      expect([passLevel(miles), passBonus(passLevel(miles))], String(miles)).toEqual([level, bonus])
    }
    expect(Array.from({ length: 33 }, (_, index) => passLevelMiles(index - 1))).toEqual(golden.pass.levelMiles)
    expect(PASS_MARKS.map((mark) => [mark.level, passLevelMiles(mark.level), mark.bonus])).toEqual([[10, 200, '1.02'], [20, 600, '1.05'], [30, 1200, '1.10']])
  })

  it('matches the levels of the Passport above 30 (0265) and keeps the level of the season at 30', () => {
    const levels = golden.pass.progressLevels as Array<[number, number]>
    expect(levels).toHaveLength(901)
    for (const [miles, level] of levels) {
      expect(passProgressLevel(miles), String(miles)).toBe(level)
      // The level the season reads (bonus, tie-break, frames) stops at 30 whatever the miles.
      expect(passLevel(miles), String(miles)).toBe(Math.min(level, PASS_MAX_LEVEL))
    }
    expect(Array.from({ length: 63 }, (_, index) => passProgressLevelMiles(index - 1))).toEqual(golden.pass.progressLevelMiles)
    expect([PASS_MAX_LEVEL, PASS_TOP_LEVEL]).toEqual([30, 60])
    expect(PASS_PROGRESS_LEGS.map((leg) => [leg.level, leg.cost, passProgressLevelMiles(leg.level)])).toEqual([[40, 120, 2400], [50, 200, 4400], [60, 300, 7400]])
  })

  it('counts the stamps of a page like multiplayer_family_portfolio, without the scores', () => {
    // The miles count stamps by rule (passPageStamps); the pages show the ones of the portfolio.
    let compared = 0
    for (const portfolio of golden.portfolios) {
      const input = portfolio.input as { family: string; scores: Array<string | null>; stars: Array<boolean | null>; encyclopedia: Array<boolean | null>; seasonStart: string | null }
      // The Weekend wildcard is the rule from season 5 on, the only seasons the miles read.
      if (input.family === 'weekend' && (input.seasonStart == null || canonicalTimestamp(input.seasonStart) < '2026-10-19T03:00:00.000000Z')) continue
      const rooms = input.scores.map((_, index) => ({ stars: input.stars[index] === true, encyclopedia: input.encyclopedia[index] === true }))
      const stamps = Number(portfolio.family.normal_completed) + Number(portfolio.family.encyclopedia_completed) + Number(portfolio.family.stars_completed)
      expect(passPageStamps(input.family, rooms), JSON.stringify(input)).toBe(stamps)
      compared++
    }
    expect(compared).toBeGreaterThan(100)
  })

  it('matches multiplayer_ranking_totals_for_users_at', () => {
    for (const probe of golden.totalsAt) {
      const window = seasonWindowAt(probe.at)
      const byUser = groupByUser(seasonRankedResults(results, window))
      for (const row of probe.rows) {
        const standing = seasonStanding(byUser.get(row.user_id) ?? [], window, results.filter((result) => result.user_id === row.user_id))
        expect(standing?.totalPoints ?? 0, `${probe.at} ${row.user_id}`).toBe(row.total_points)
      }
    }
  })

  it('matches the Arena season rows (daily best per challenge, floor of the sum, stars, attempts, rank order)', () => {
    for (const { season, arena } of canonical.seasons) {
      const expected = new Map(season.arena.map((row) => [row.user_id, row]))
      for (const { userId, standing, attemptsUsed } of arena) {
        const row = expected.get(userId)
        if (!row) {
          expect(standing, `${season.season_key} ${userId}`).toBeNull()
          continue
        }
        expect({
          total_points: standing?.totalPoints,
          stars: standing?.stars,
          display_name: standing?.displayName,
          is_member: standing?.isMember,
          attempts_used: attemptsUsed,
        }, `${season.season_key} ${userId}`).toEqual({
          total_points: row.total_points,
          stars: row.stars,
          display_name: row.display_name,
          is_member: row.is_member,
          attempts_used: row.attempts_used,
        })
      }
      expect(rankedUserIds(arena, compareArenaRows), season.season_key).toEqual(season.arena.map((row) => row.user_id))
    }
  })

  it('covers every Arena daily-best tie-break', () => {
    // Pairs of eligible results of one user and one challenge with equal raw points.
    const kinds = new Set<string>()
    for (const season of golden.seasonRows as GoldenSeason[]) {
      const window = seasonWindow(season)
      const byDay = new Map<string, RankedResult[]>()
      for (const row of arenaRankedResults(results, window)) {
        if (!isArenaEligible(row)) continue
        const key = `${row.user_id}|${row.daily_challenge_key}`
        byDay.set(key, [...(byDay.get(key) ?? []), row])
      }
      for (const rows of byDay.values()) {
        for (const left of rows) {
          for (const right of rows) {
            if (left.id >= right.id) continue
            const leftRaw = arenaResultScore(left.human_rank, left.human_count, left)
            if (!leftRaw.eq(arenaResultScore(right.human_rank, right.human_count, right))) continue
            const zero = leftRaw.isZero() ? 'zero' : 'nonzero'
            if (arenaResultStars(left.human_rank, left.human_count!) !== arenaResultStars(right.human_rank, right.human_count!)) kinds.add(`stars-${zero}`)
            else if (left.created_at !== right.created_at) kinds.add('created_at')
            else kinds.add('id')
          }
        }
      }
    }
    expect([...kinds].sort()).toEqual(['created_at', 'id', 'stars-nonzero', 'stars-zero'])
  })

  it('matches weekend_league_ranking, including results moved to Season 5, and its rank order', () => {
    for (const { event, standings } of canonical.weekend) {
      const expected = new Map(event.rows.map((row) => [row.user_id, row]))
      for (const { userId, standing } of standings) {
        const row = expected.get(userId)
        if (!row) {
          expect(standing, `${event.event_id} ${userId}`).toBeNull()
          continue
        }
        expect({
          total_points: standing?.totalPoints,
          titles: standing?.titles,
          rooms_played: standing?.roomsPlayed,
          display_name: standing?.displayName,
        }).toEqual({ total_points: row.total_points, titles: row.titles, rooms_played: row.rooms_played, display_name: row.display_name })
      }
      expect(rankedUserIds(standings, compareWeekendRows), event.event_id).toEqual(event.rows.map((row) => row.user_id))
    }
  })

  it('matches multiplayer_competition_ranking (all time): weekly tiers, v3 cutoff, legacy rows, rank order', () => {
    for (const expected of golden.competition as Array<{ competition: string; rows: GoldenRankingRow[] }>) {
      const actual = canonical.competition(expected.competition, 'all')
      expectRankingRows(actual, expected.rows, expected.competition)
      expect(rankedUserIds(actual, compareCompetitionRows), expected.competition).toEqual(expected.rows.map((row) => row.user_id))
    }
  })

  it('matches multiplayer_competition_ranking for the day, week and month periods', () => {
    for (const name of ['day', 'week', 'month'] as const) {
      expect(rankingPeriod(name, clock.now)).toEqual(period(name))
    }
    let dayRowsWithTiers = 0
    for (const expected of golden.competitionPeriods as Array<{ competition: string; period: RankingPeriodName; rows: GoldenRankingRow[] }>) {
      const label = `${expected.competition} ${expected.period}`
      const actual = canonical.competition(expected.competition, expected.period)
      expectRankingRows(actual, expected.rows, label)
      expect(rankedUserIds(actual, compareCompetitionRows), label).toEqual(expected.rows.map((row) => row.user_id))
      if (expected.period === 'day') {
        // The hand-built week: the weekly tier halves part of today's rooms.
        dayRowsWithTiers += actual.filter(({ standing }) => standing?.days.some((day) => day.roomsPlayed === 6)).length
      }
    }
    expect(dayRowsWithTiers).toBeGreaterThan(0)
  })

  it('matches multiplayer_goals_ranking and multiplayer_assists_ranking for every period, rank order included', () => {
    const checks: Array<[string, 'goals' | 'assists', RankingPeriodName, GoldenRankingRow[]]> = [
      ['goals all', 'goals', 'all', golden.goals], ['assists all', 'assists', 'all', golden.assists],
      ...(golden.statPeriods as Array<{ period: RankingPeriodName; goals: GoldenRankingRow[]; assists: GoldenRankingRow[] }>).flatMap((entry) => [
        [`goals ${entry.period}`, 'goals', entry.period, entry.goals] as [string, 'goals', RankingPeriodName, GoldenRankingRow[]],
        [`assists ${entry.period}`, 'assists', entry.period, entry.assists] as [string, 'assists', RankingPeriodName, GoldenRankingRow[]],
      ]),
    ]
    for (const [label, kind, periodName, expected] of checks) {
      const actual = canonical.stat(kind, periodName)
      expectRankingRows(actual, expected, label)
      expect(rankedUserIds(actual, compareStatRows), label).toEqual(expected.map((row) => row.user_id))
    }
  })

  it('matches multiplayer_passport_status per family', () => {
    golden.passport.forEach((entry: { user_id: string; rows: { rows: Array<Record<string, unknown> & { family: string }> } }, index: number) => {
      const standing = canonical.passport[index]
      for (const row of entry.rows.rows) {
        const family = standing?.families.find((item) => item.family === row.family)
        expect({
          best_points: family?.bestPoints ?? 0,
          second_points: family?.secondPoints ?? 0,
          third_points: family?.thirdPoints ?? 0,
          contribution_points: family?.familyPoints ?? 0,
          rooms_played: family?.roomsPlayed ?? 0,
          titles: family?.titles ?? 0,
          normal_completed: family?.normalCompleted ?? false,
          encyclopedia_completed: family?.encyclopediaCompleted ?? false,
          stars_completed: family?.starsCompleted ?? false,
          mastered: family?.mastered ?? false,
        }, `${entry.user_id} ${row.family}`).toEqual({
          best_points: row.best_points,
          second_points: row.second_points,
          third_points: row.third_points,
          contribution_points: row.contribution_points,
          rooms_played: row.rooms_played,
          titles: row.titles,
          normal_completed: row.normal_completed,
          encyclopedia_completed: row.encyclopedia_completed,
          stars_completed: row.stars_completed,
          mastered: row.mastered,
        })
      }
    })
  })
})

// ---------------------------------------------------------------------------------------------
// Timestamp contract: Postgres and PostgREST text must score like the canonical form.
// ---------------------------------------------------------------------------------------------

const trimFraction = (text: string) => {
  const fraction = text.slice(20, 26).replace(/0+$/, '')
  return fraction ? `${text.slice(0, 19)}.${fraction}` : text.slice(0, 19)
}
const asPostgrest = (text: string) => `${trimFraction(text)}+00:00` // 2026-10-19T03:00:00+00:00
const asPostgresText = (text: string) => `${trimFraction(text).replace('T', ' ')}+00` // 2026-10-19 03:00:00+00
// Sao Paulo wall clock with an explicit -03:00 offset (no DST in 2026).
const asSaoPauloOffset = (text: string) => {
  const local = new Date(Number(toMicros(text) / 1000n) - 3 * 3_600_000).toISOString().slice(0, 19)
  return `${local}.${text.slice(20, 26)}-03:00`
}

function reformat(rows: ScoringResult[], format: (text: string) => string): ScoringResult[] {
  return rows.map((row) => ({
    ...row,
    created_at: format(row.created_at),
    season_started_at: row.season_started_at == null ? null : format(row.season_started_at),
    original_season_started_at: row.original_season_started_at == null ? row.original_season_started_at : format(row.original_season_started_at),
  }))
}

describe('mp-scoring timestamp contract', () => {
  const s5 = '2026-10-19T03:00:00.000000Z'
  const scores = ['100', '90', '80'].map((value) => PgNumeric.of(value))
  const stars = [true, true, true]
  const encyclopedia = [false, false, false]

  it('normalizes the Postgres, PostgREST, offset and 3-digit forms', () => {
    for (const text of ['2026-10-19T03:00:00+00:00', '2026-10-19 03:00:00+00', '2026-10-19T03:00:00.000Z', '2026-10-19T03:00:00Z',
      '2026-10-19 00:00:00-03', '2026-10-19T00:00:00.000000-03:00', '2026-10-19T03:00:00+0000', '2026-10-19T03:00:00.000000Z']) {
      expect(canonicalTimestamp(text), text).toBe(s5)
    }
    expect(canonicalTimestamp('2026-10-19 03:00:00.5+00')).toBe('2026-10-19T03:00:00.500000Z')
    expect(canonicalTimestamp('2026-10-19T03:00:00.123+00:00')).toBe('2026-10-19T03:00:00.123000Z')
    for (const bad of ['2026-10-19', '2026-10-19T03:00:00', '2026-02-30T03:00:00Z', '2026-10-19T03:00:00.1234567Z', 'now', '']) {
      expect(() => canonicalTimestamp(bad), bad).toThrow('mp-scoring-bad-timestamp')
    }
  })

  it('gives the Season 5 wildcard to every accepted form of the season start', () => {
    const expected = familyPortfolio('weekend', scores, stars, encyclopedia, s5)
    expect(expected.contributionPoints.toString().startsWith('270')).toBe(true)
    expect([expected.normalCompleted, expected.encyclopediaCompleted, expected.starsCompleted]).toEqual([true, true, true])
    for (const text of ['2026-10-19T03:00:00+00:00', '2026-10-19 03:00:00+00', '2026-10-19T03:00:00.000Z', '2026-10-19T00:00:00-03:00']) {
      expect(familyPortfolio('weekend', scores, stars, encyclopedia, text), text).toEqual(expected)
    }
    expect(familyPortfolio('weekend', scores, stars, encyclopedia, '2026-10-19 02:59:59.999999+00')).toEqual(decayPortfolio(scores, stars, encyclopedia))
    expect(requiredPassportFamilies('2026-09-06 03:00:00+00')).toBe(12)
    expect(requiredPassportFamilies('2026-09-06T02:59:59.999+00:00')).toBe(10)
  })

  it('keeps window bounds and latest rows exact in every form', () => {
    const window = seasonWindowAt('2026-10-19 03:00:00+00')
    expect(window.seasonStart).toBe(s5)
    for (const text of ['2026-10-19T03:00:00+00:00', '2026-10-19 03:00:00+00', '2026-10-19T03:00:00.000Z']) {
      expect(inWindow(text, window.seasonStart, window.seasonEnd), text).toBe(true)
      expect(inWindow(text, '2026-10-19 03:00:00.000001+00', window.seasonEnd), text).toBe(false)
      expect(inWindow(window.seasonEnd.replace('Z', '+00:00'), text, window.seasonEnd), text).toBe(false)
    }
    // 03:00:00.5 sorts after 03:00:00.123456 although its text is shorter.
    const latest = latestRow([
      { id: 'b', created_at: '2026-10-19T03:00:00.123456+00:00' },
      { id: 'a', created_at: '2026-10-19 03:00:00.5+00' },
    ])
    expect(latest?.id).toBe('a')
  })

  it.each([
    ['PostgREST (+00:00, trimmed fraction)', asPostgrest],
    ['Postgres text (space, +00)', asPostgresText],
    ['Sao Paulo offset (-03:00)', asSaoPauloOffset],
  ])('scores the golden rows written in %s like the canonical rows', (_label, format) => {
    expect(asPostgrest('2026-10-19T03:00:00.000000Z')).toBe('2026-10-19T03:00:00+00:00')
    expect(asPostgresText('2026-10-19T03:00:00.120000Z')).toBe('2026-10-19 03:00:00.12+00')
    const reformatted = reformat(results, format)
    expect(reformatted.some((row) => row.season_started_at === format(s5))).toBe(true)
    const actual = computeAll(reformatted)
    const summary = (all: ReturnType<typeof computeAll>) => ({
      seasons: all.seasons.map(({ standings, arena }) => [standings, arena]),
      weekend: all.weekend.map(({ standings }) => standings),
      competition: (golden.competition as Array<{ competition: string }>).flatMap(({ competition }) => ['all', 'day', 'week', 'month'].map((name) => all.competition(competition, name as RankingPeriodName))),
      stats: (['goals', 'assists'] as const).flatMap((kind) => ['all', 'day', 'week', 'month'].map((name) => all.stat(kind, name as RankingPeriodName))),
      passport: all.passport,
      pass: all.pass.map(({ standings }) => standings),
    })
    expect(summary(actual)).toEqual(summary(canonical))
  })
})

// Deterministic PRNG for the property tests.
function prng(seed: number) {
  let state = seed
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

describe('mp-scoring properties', () => {
  const random = prng(0x5c0de)
  const decimal = () => (random() * 500).toFixed(Math.floor(random() * 12))

  it('PgNumeric division equals the exact quotient rounded half away from zero', () => {
    for (let index = 0; index < 500; index++) {
      const left = PgNumeric.of(decimal())
      const right = PgNumeric.of(decimal())
      if (right.isZero()) continue
      const quotient = left.div(right)
      // |quotient * right - left| <= right * 0.5 ulp
      const ulp = PgNumeric.of(`0.${'0'.repeat(quotient.dscale - 1)}5`)
      const error = quotient.mul(right).sub(left)
      const bound = right.mul(quotient.dscale === 0 ? PgNumeric.of('0.5') : ulp)
      expect(error.cmp(bound) <= 0 && error.neg().cmp(bound) <= 0).toBe(true)
    }
  })

  it('floor(x) <= x < floor(x) + 1', () => {
    for (let index = 0; index < 300; index++) {
      const value = PgNumeric.of(`${random() < 0.3 ? '-' : ''}${decimal()}`)
      const floor = value.floor()
      expect(floor.cmp(value) <= 0).toBe(true)
      expect(value.lt(floor.add(PgNumeric.of(1)))).toBe(true)
    }
  })

  it('the Weekend wildcard never pays less than the decay and gives min(n, 3) stamps', () => {
    for (let index = 0; index < 200; index++) {
      const length = Math.floor(random() * 10)
      const scores = Array.from({ length }, () => PgNumeric.of(decimal()))
      const stars = scores.map(() => random() < 0.5)
      const encyclopedia = scores.map(() => random() < 0.5)
      const decay = decayPortfolio(scores, stars, encyclopedia)
      const wildcard = familyPortfolio('weekend', scores, stars, encyclopedia, '2026-10-19T03:00:00.000000Z')
      expect(wildcard.contributionPoints.cmp(decay.contributionPoints) >= 0).toBe(true)
      const stamps = Number(wildcard.normalCompleted) + Number(wildcard.encyclopediaCompleted) + Number(wildcard.starsCompleted)
      expect(stamps).toBeGreaterThanOrEqual(Math.min(length, 3))
      const before = familyPortfolio('weekend', scores, stars, encyclopedia, '2026-10-19T02:59:59.999999Z')
      expect(before).toEqual(decay)
    }
  })

  it('a new result never lowers a season total from Season 3 on (12 families required)', () => {
    const window: SeasonWindow = seasonWindowAt('2026-10-20T00:00:00Z')
    const moved = results.map((row) => ({ ...row, season_started_at: '2026-10-20T00:00:00.000000Z' }))
    const byUser = groupByUser(seasonRankedResults(moved, window))
    for (let trial = 0; trial < 40; trial++) {
      const own = byUser.get(users[Math.floor(random() * users.length)]) ?? []
      let previous = 0
      for (let count = 1; count <= own.length; count++) {
        const total = seasonStanding(own.slice(0, count), window)?.totalPoints ?? 0
        expect(total).toBeGreaterThanOrEqual(previous)
        previous = total
      }
    }
  })

  it('swapping the flags of equal scores does not change the decay or the stamps', () => {
    let swaps = 0
    for (let index = 0; index < 300; index++) {
      const length = 2 + Math.floor(random() * 8)
      // Few distinct values, so equal neighbours are common; mixed scales (4 vs 4.00) included.
      const values = ['4', '4.00', '9.5', '9.50', '12', '0', '7.125']
      const scores = Array.from({ length }, () => PgNumeric.of(values[Math.floor(random() * values.length)])).sort((a, b) => b.cmp(a))
      const stars = scores.map(() => random() < 0.5)
      const encyclopedia = scores.map(() => random() < 0.5)
      const forward = decayPortfolio(scores, stars, encyclopedia)
      const swappedStars = [...stars]
      const swappedEncyclopedia = [...encyclopedia]
      for (let position = 0; position + 1 < length; position++) {
        if (!scores[position].eq(scores[position + 1]) || random() < 0.3) continue
        ;[swappedStars[position], swappedStars[position + 1]] = [swappedStars[position + 1], swappedStars[position]]
        ;[swappedEncyclopedia[position], swappedEncyclopedia[position + 1]] = [swappedEncyclopedia[position + 1], swappedEncyclopedia[position]]
        swaps++
      }
      const swapped = decayPortfolio(scores, swappedStars, swappedEncyclopedia)
      expect(swapped.contributionPoints.eq(forward.contributionPoints)).toBe(true)
      expect([swapped.normalCompleted, swapped.encyclopediaCompleted, swapped.starsCompleted])
        .toEqual([forward.normalCompleted, forward.encyclopediaCompleted, forward.starsCompleted])
    }
    expect(swaps).toBeGreaterThan(100)
  })
})

// 0210: each of the six league rooms has a Passport page of its own, outside the ×1.10 bonus of the
// 36 stamps. 0225: from season 7 the bonus is the one of the level of the Passport miles, so the
// rule of the 36 stamps is read here in the window of season 6, the last one it rules. The SQL side
// runs in supabase/tests/smoke.sql and supabase/tests/passport-miles.sql.
describe('league-room Passport pages', () => {
  const LEAGUE_ROOMS = ['bundesliga', 'seriea', 'ligue1', 'ligamx', 'argentina', 'mls']
  const excluded = PASSPORT_BONUS_EXCLUDED_FAMILIES as readonly string[]
  const BONUS_PAGES = PASSPORT_FAMILIES.filter((family) => !excluded.includes(family))
  const season6 = { seasonStart: '2026-11-09T03:00:00Z', seasonEnd: '2026-11-30T03:00:00Z', seasonKey: '2026-11-09' }
  const season7 = { seasonStart: '2026-11-30T03:00:00Z', seasonEnd: '2026-12-21T03:00:00Z', seasonKey: '2026-11-30' }
  type Style = 'normal' | 'stars' | 'encyclopedia'
  const STYLES: Style[] = ['normal', 'stars', 'encyclopedia']
  type Options = { day?: string; humans?: number }

  let serial = 0
  const room = (competition: string, style: Style, { day = '2026-12-01', humans = 4 }: Options = {}): ScoringResult => {
    serial += 1
    const tail = String(serial).padStart(12, '0')
    return {
      id: `00000000-0000-4000-8000-${tail}`,
      room_id: `10000000-0000-4000-8000-${tail}`,
      user_id: 'a0000000-0000-4000-8000-000000000001',
      created_at: `${day}T12:00:00Z`,
      season_started_at: `${day}T10:00:00Z`,
      competition,
      display_name: 'Player',
      is_member: true,
      final_rank: 1,
      engine_version: 8,
      server_verified: true,
      human_count: humans,
      wins: 20, draws: 8, losses: 6, gf: 60, ga: 30,
      camp_pts: 68, camp_max_pts: 102, camp_assists: 0,
      top_scorer: false, top_assister: false, best_squad: false,
      stars: style === 'stars', encyclopedia: style === 'encyclopedia',
      daily_challenge_key: null, daily_attempt: null, weekend_event_id: null,
      weekend_points_multiplier: '1.00',
    }
  }
  const masteredPage = (competition: string, options?: Options) => STYLES.map((style) => room(competition, style, options))
  const standingIn = (window: typeof season7) => (rows: ScoringResult[]) => seasonStanding(seasonRankedResults(rows, window), window, rows)!
  const standingOf = standingIn(season7)
  const pagePoints = (standing: ReturnType<typeof standingOf>) => standing.families.reduce((total, family) => total + family.familyPoints, 0)

  it('lists the six league pages and leaves them, the Copa Sudamericana and the Weekend League out of the bonus', () => {
    expect(PASSPORT_FAMILIES).toHaveLength(20)
    for (const league of LEAGUE_ROOMS) {
      expect(PASSPORT_FAMILIES as readonly string[], league).toContain(league)
      expect(excluded, league).toContain(league)
    }
    expect([...excluded].sort()).toEqual([...LEAGUE_ROOMS, 'sudamericana', 'weekend'].sort())
    expect(BONUS_PAGES).toHaveLength(12)
    expect(requiredPassportFamilies(season7.seasonStart)).toBe(BONUS_PAGES.length)
    // The competitions "Passaporte completo" asks for are those twelve pages.
    expect([...PASS_REQUIRED_FAMILIES]).toEqual(BONUS_PAGES)
  })

  it.each(LEAGUE_ROOMS)('counts a %s result under its own family', (league) => {
    const alone = standingOf([room(league, 'normal')])
    expect(alone.families.map((family) => [family.family, family.roomsPlayed, family.normalCompleted])).toEqual([[league, 1, true]])
    expect(alone.familiesPlayed).toBe(1)
    expect(alone.totalPoints).toBe(alone.families[0].familyPoints)
    expect(alone.totalPoints).toBeGreaterThan(0)

    // Beside a Champions League and a Copa Libertadores result it adds a family and takes no room of theirs.
    const beside = standingOf([room(league, 'stars'), room('champions', 'normal'), room('libertadores', 'normal')])
    expect(beside.families.map((family) => [family.family, family.roomsPlayed]))
      .toEqual(['champions', 'libertadores', league].sort().map((family) => [family, 1]))
    expect(beside.familiesPlayed).toBe(3)

    // Three styles master the page of the league, and only it.
    const mastered = standingOf(masteredPage(league))
    expect(mastered.families.map((family) => [family.family, family.mastered])).toEqual([[league, true]])
    expect(mastered.passportComplete).toBe(false)
  })

  describe('until season 6: the x1.10 of the 36 stamps', () => {
    const before = { day: '2026-11-10' }
    const standingBefore = standingIn(season6)

    it('keeps the bonus of the twelve bonus pages with league pages started or mastered', () => {
      const twelve = BONUS_PAGES.flatMap((family) => masteredPage(family, before))
      const base = standingBefore(twelve)
      expect(base.passportComplete).toBe(true)
      expect(base.familiesPlayed).toBe(12)
      expect(base.totalPoints).toBe(Math.floor(pagePoints(base) * 11 / 10))
      // No miles before season 7.
      expect([base.passportMiles, base.passportLevel, base.passportAllCompetitions]).toEqual([0, 0, false])

      const started = standingBefore([...twelve, ...LEAGUE_ROOMS.map((league) => room(league, 'normal', before))])
      expect(started.families.filter((family) => family.mastered)).toHaveLength(12)
      expect(started.familiesPlayed).toBe(18)
      expect(started.passportComplete).toBe(true)
      expect(started.totalPoints).toBe(Math.floor(pagePoints(started) * 11 / 10))
      expect(pagePoints(started)).toBeGreaterThan(pagePoints(base))

      const everything = standingBefore([...twelve, ...LEAGUE_ROOMS.flatMap((league) => masteredPage(league, before)), ...masteredPage('sudamericana', before)])
      expect(everything.families.filter((family) => family.mastered)).toHaveLength(19)
      expect(everything.passportComplete).toBe(true)
      expect(everything.totalPoints).toBe(Math.floor(pagePoints(everything) * 11 / 10))
    })

    it.each(LEAGUE_ROOMS)('never counts a mastered %s page toward the bonus', (league) => {
      // Eleven bonus pages and the league page are twelve mastered pages, and no bonus.
      for (const missing of BONUS_PAGES) {
        const standing = standingBefore([...BONUS_PAGES.filter((family) => family !== missing).flatMap((family) => masteredPage(family, before)), ...masteredPage(league, before)])
        expect(standing.families.filter((family) => family.mastered), missing).toHaveLength(12)
        expect(standing.passportComplete, missing).toBe(false)
        expect(standing.totalPoints, missing).toBe(pagePoints(standing))
      }
      // Nor do the six of them together with eleven bonus pages.
      const all = standingBefore([...BONUS_PAGES.slice(1).flatMap((family) => masteredPage(family, before)), ...LEAGUE_ROOMS.flatMap((league) => masteredPage(league, before))])
      expect(all.families.filter((family) => family.mastered)).toHaveLength(17)
      expect(all.passportComplete).toBe(false)
      expect(all.totalPoints).toBe(pagePoints(all))
    })
  })

  // 0225. The room helper plays every room on one day of the first week unless told otherwise.
  describe('from season 7: the Passport miles', () => {
    const miles = (rows: ScoringResult[]) => passStanding(rows, season7)!

    it('gives a first room 60 miles and a repeated room 10', () => {
      const first = miles([room('brasileirao', 'normal')])
      expect([first.miles, first.roomMiles, first.dayMiles, first.competitionMiles, first.level]).toEqual([60, 10, 10, 40, 3])
      const repeated = miles([room('brasileirao', 'normal'), room('brasileirao', 'normal')])
      expect([repeated.miles, repeated.rooms, repeated.days, repeated.competitions, repeated.styles]).toEqual([70, 2, 1, 1, 0])
    })

    it('pays a new competition four times a new style', () => {
      const style = miles([room('brasileirao', 'normal'), room('brasileirao', 'stars')])
      const competition = miles([room('brasileirao', 'normal'), room('english', 'normal')])
      expect(style.miles - 70).toBe(PASS_RULES.styleMiles)
      // 70 of the two rooms on one day, 40 of the first competition, 40 of the second: 150, and the week goal.
      expect([competition.competitionMiles, competition.weekBonusMiles, competition.miles]).toEqual([80, 50, 160])
      expect(PASS_RULES.competitionMiles).toBe(4 * PASS_RULES.styleMiles)
    })

    it('adds the day bonus once per Sao Paulo day and the week bonus once per week of the season', () => {
      const days = ['2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04']
      const week = miles(days.map((day) => room('euro', 'normal', { day })))
      // 5 rooms, 5 days, one competition: 50 + 50 + 40 = 140 in the week, so the 50 of the goal.
      expect([week.dayMiles, week.weeks, week.miles]).toEqual([50, [{ week: 1, miles: 140, bonus: 50 }], 190])
      const twoWeeks = miles([room('euro', 'normal', { day: '2026-12-06' }), room('euro', 'normal', { day: '2026-12-07' })])
      expect(twoWeeks.weeks).toEqual([{ week: 1, miles: 60, bonus: 0 }, { week: 2, miles: 20, bonus: 0 }])
      // A room belongs to the day and the week in which it ended. One that started in the last
      // minutes of the season and ended after it counts in the last week, on the day it ended.
      const late = { ...room('euro', 'stars'), season_started_at: '2026-12-21T02:50:00Z', created_at: '2026-12-21T03:30:00Z' }
      const overtime = miles([room('euro', 'normal', { day: '2026-12-20' }), late])
      expect([overtime.weeks, overtime.days, overtime.styles]).toEqual([[{ week: 3, miles: 90, bonus: 0 }], 2, 1])
    })

    it('gives 3 miles to a room with 2 or 3 humans, ten times a season, and nothing else for it', () => {
      const small = (count: number) => Array.from({ length: count }, (_, index) => room('euro', 'stars', { humans: 2 + (index % 2), day: `2026-12-${String(1 + index).padStart(2, '0')}` }))
      expect([miles(small(1)).miles, miles(small(10)).miles, miles(small(14)).miles]).toEqual([3, 30, 30])
      const mixed = miles([...small(14), room('euro', 'normal')])
      expect([mixed.smallRooms, mixed.rooms, mixed.days, mixed.competitions, mixed.miles]).toEqual([10, 1, 1, 1, 90])
      // No season row, and so no ranking, with small rooms alone.
      expect(seasonStanding(seasonRankedResults(small(14), season7), season7, small(14))).toBeNull()
      expect(miles([room('euro', 'normal', { humans: 1 })] as ScoringResult[]) ?? null).toBeNull()
    })

    it('gives "Passaporte completo" with the twelve required competitions, whatever the styles', () => {
      const eleven = BONUS_PAGES.slice(1).map((family) => room(family, 'normal'))
      const almost = miles([...eleven, ...LEAGUE_ROOMS.map((league) => room(league, 'normal')), room('sudamericana', 'normal'), room('weekend', 'stars', { humans: 6 })])
      expect([almost.requiredCompetitions, almost.competitions, almost.allCompetitions, almost.completeMiles]).toEqual([11, 19, false, 0])
      const all = miles([...eleven, room(BONUS_PAGES[0], 'stars')])
      // 12 rooms on one day: 120 + 10 + 12 x 40 + 150 + 50 of the week.
      expect([all.requiredCompetitions, all.allCompetitions, all.completeMiles, all.miles, all.level]).toEqual([12, true, 150, 810, 23])
      const standing = standingOf([...eleven, room(BONUS_PAGES[0], 'stars')])
      expect([standing.passportAllCompetitions, standing.passportComplete, standing.passportLevel]).toEqual([true, false, 23])
      expect(standing.totalPoints).toBe(Math.floor(pagePoints(standing) * 105 / 100))
    })

    it('multiplies the season total by the bonus of the level, and level 30 is the complete Passport', () => {
      // The 36 stamps on one day: 360 + 10 + 12 x 40 + 24 x 10 + 150 + 50 = 1,290 miles.
      const twelve = BONUS_PAGES.flatMap((family) => masteredPage(family))
      const top = standingOf(twelve)
      expect([top.passportMiles, top.passportLevel, top.passportComplete, top.passportAllCompetitions]).toEqual([1290, 30, true, true])
      expect(top.totalPoints).toBe(Math.floor(pagePoints(top) * 11 / 10))

      // Eleven bonus pages and a league page, mastered: 36 stamps too, 1,140 miles, level 29. The
      // 36 stamps alone are no longer the bonus.
      const eleven = standingOf([...BONUS_PAGES.slice(1).flatMap((family) => masteredPage(family)), ...masteredPage('bundesliga')])
      expect(eleven.families.filter((family) => family.mastered)).toHaveLength(12)
      expect([eleven.passportMiles, eleven.passportLevel, eleven.passportComplete, eleven.passportAllCompetitions]).toEqual([1140, 29, false, false])
      expect(eleven.totalPoints).toBe(Math.floor(pagePoints(eleven) * 105 / 100))

      // Level 10 (four rooms in four competitions: 40 + 10 + 160 = 210) gives x1.02; three rooms give nothing.
      const four = standingOf(BONUS_PAGES.slice(0, 4).map((family) => room(family, 'normal')))
      expect([four.passportMiles, four.passportLevel]).toEqual([260, 11])
      expect(four.totalPoints).toBe(Math.floor(pagePoints(four) * 102 / 100))
      const three = standingOf(BONUS_PAGES.slice(0, 3).map((family) => room(family, 'normal')))
      expect([three.passportMiles, three.passportLevel]).toEqual([210, 10])
      expect(three.totalPoints).toBe(Math.floor(pagePoints(three) * 102 / 100))
      const two = standingOf(BONUS_PAGES.slice(0, 2).map((family) => room(family, 'normal')))
      expect([two.passportMiles, two.passportLevel]).toEqual([160, 8])
      expect(two.totalPoints).toBe(pagePoints(two))
    })

    it('never lowers the miles, the level or the season total with one more room', () => {
      // A result is written when its room ends, so each new room ends after the ones before it,
      // whenever it started: the miles read the rooms in that order.
      const random = prng(0x225)
      const competitions = [...PASSPORT_FAMILIES]
      for (let trial = 0; trial < 60; trial++) {
        const rows: ScoringResult[] = []
        let previous = { miles: 0, level: 0, total: 0 }
        let endedAt = Date.parse('2026-11-30T04:00:00Z')
        for (let count = 0; count < 40; count++) {
          endedAt += Math.floor(random() * 22 * 3_600_000)
          const startedAt = Math.max(Date.parse(season7.seasonStart), endedAt - Math.floor(random() * 30 * 3_600_000))
          rows.push({
            ...room(competitions[Math.floor(random() * (trial % 2 ? 3 : competitions.length))], STYLES[Math.floor(random() * 3)], {
              humans: random() < 0.2 ? 3 : 4 + Math.floor(random() * 5),
            }),
            created_at: new Date(endedAt).toISOString(),
            season_started_at: new Date(startedAt).toISOString(),
          })
          const pass = miles(rows)
          const total = seasonStanding(seasonRankedResults(rows, season7), season7, rows)?.totalPoints ?? 0
          expect(pass.miles).toBeGreaterThanOrEqual(previous.miles)
          expect(pass.level).toBeGreaterThanOrEqual(previous.level)
          expect(total).toBeGreaterThanOrEqual(previous.total)
          previous = { miles: pass.miles, level: pass.level, total }
        }
      }
    })

    it('reaches level 30 far sooner across the competitions than inside one', () => {
      // One room a day, alternating nothing: the same number of rooms, spread or not.
      const day = (index: number) => `2026-12-${String(1 + (index % 20)).padStart(2, '0')}`
      const roomsToLevel30 = (pick: (index: number) => [string, Style]) => {
        const rows: ScoringResult[] = []
        for (let index = 0; index < 200; index++) {
          rows.push(room(...pick(index), { day: day(index) }))
          if (miles(rows).level >= 30) return rows.length
        }
        return Infinity
      }
      const every = [...BONUS_PAGES, ...LEAGUE_ROOMS, 'sudamericana']
      const spread = roomsToLevel30((index) => [every[index % every.length], STYLES[Math.floor(index / every.length) % 3]])
      const single = roomsToLevel30((index) => ['brasileirao', STYLES[index % 3]])
      expect(spread).toBeLessThanOrEqual(20)
      expect(single).toBeGreaterThanOrEqual(60)
      expect(single).toBeGreaterThanOrEqual(3 * spread)
    })
  })
})
