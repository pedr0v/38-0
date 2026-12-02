// Synthetic database of the standings compare (scripts/mp-refactor/standings-compare.ts): a fake
// `sql.unsafe` that answers the compare's queries from a list of rules, and one scenario shaped
// like the nightly mismatch whose evidence was lost (many windows, a window with more than 20
// differing users). Every id and name here is made up; nothing comes from a real database.
//
// Used by tests/mp-standings-compare-diagnostic.test.ts in Node, and under Deno by
// tests/deno/standingsCompareFakePostgres.ts, which stands in for postgres.js so the real entry
// point runs. Keep it free of Node and Deno APIs.

export interface FakeRule {
  /** The rule answers a query that contains this text. The first rule that matches wins. */
  includes: string
  /** ...and whose parameter at this index is this value. */
  param?: [number, string]
  rows: Array<Record<string, unknown>>
  /** The last parameter is an offset: answer rows[offset, offset + 100). */
  paged?: boolean
  /** A statement that writes: recorded in the writes list. */
  write?: true
}

export interface FakeScenario {
  rules: FakeRule[]
}

export interface FakeWrite {
  query: string
  params: unknown[]
}

/** `sql.unsafe` over a scenario. A query no rule answers throws: the compare must not run it. */
export function fakeSql(scenario: FakeScenario, writes: FakeWrite[], onWrite?: (write: FakeWrite) => void) {
  const unsafe = (query: string, params: unknown[] = []): Promise<Array<Record<string, unknown>>> => {
    const rule = scenario.rules.find((candidate) => query.includes(candidate.includes)
      && (!candidate.param || String(params[candidate.param[0]]) === candidate.param[1]))
    if (!rule) return Promise.reject(new Error(`fake-postgres: no rule for the query ${query.replace(/\s+/g, ' ').trim().slice(0, 80)}`))
    if (rule.write) {
      const write = { query: query.replace(/\s+/g, ' ').trim(), params: [...params] }
      writes.push(write)
      onWrite?.(write)
    }
    const offset = rule.paged ? Number(params[params.length - 1]) : 0
    return Promise.resolve((rule.paged ? rule.rows.slice(offset, offset + 100) : rule.rows).map((row) => ({ ...row })))
  }
  return {
    unsafe,
    begin: <T>(fn: (tx: { unsafe: typeof unsafe }) => Promise<T>) => fn({ unsafe }),
    end: () => Promise.resolve(),
  }
}

/** A difference the scenario holds, as the compare must report it. */
export interface ExpectedDelta {
  /** 'season' (each of the two season windows), 'weekend', or the full window name. */
  window: string
  userId: string
  field: string
  /** null for a name: the two names must not appear anywhere. */
  sql: string | null
  standings: string | null
}

export const FIXTURE_EVENT_ID = '99999999-9999-4999-8999-000000000001'
export const FIXTURE_MISMATCH_ID = '10'
export const FIXTURE_RELEASE_ID = '77'
/** Names that must never leave the database: the test looks for these markers in every output. */
export const FIXTURE_NAME_MARKERS = ['Nome Sintetico', 'Apelido Antigo']
/** Differences per competition window, as many as the nine windows of the real mismatch had. */
export const FIXTURE_COMPETITIONS: Array<[string, number]> = [
  ['brasileirao', 3], ['brasileirao_knockout', 2], ['champions', 2], ['clubworldcup', 3],
  ['copadobrasil', 8], ['english', 3], ['libertadores', 2], ['worldcup', 7],
]

export function fixtureUserId(index: number): string {
  return `11111111-1111-4111-8111-${String(index).padStart(12, '0')}`
}

function seasonRow(index: number, changes: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    user_id: fixtureUserId(index),
    display_name: `${FIXTURE_NAME_MARKERS[0]} ${String(index).padStart(2, '0')}`,
    is_member: index % 2 === 0,
    total_points: String(1000 + index * 7),
    titles: String(index % 3),
    rooms_played: String(10 + index),
    families_played: '4',
    passport_complete: false,
    passport_miles: String(200 + index),
    passport_level: '3',
    passport_all_competitions: false,
    ...changes,
  }
}

function rankingRow(index: number, total: number): Record<string, unknown> {
  return {
    user_id: fixtureUserId(index),
    display_name: `${FIXTURE_NAME_MARKERS[0]} ${String(index).padStart(2, '0')}`,
    is_member: index % 2 === 0,
    total: String(total),
    rooms_played: '5',
  }
}

const WRITE_RULES: FakeRule[] = [
  { includes: 'insert into public.multiplayer_standings_compare_mismatches', rows: [{ id: FIXTURE_MISMATCH_ID }], write: true },
  { includes: 'insert into public.multiplayer_standings_read_gate', rows: [{ id: FIXTURE_RELEASE_ID }], write: true },
  // openMismatchUserIds: no mismatch of the last 24 hours.
  { includes: 'from public.multiplayer_standings_compare_mismatches mismatch', rows: [] },
  // readSwitchApplied: a database before the read switch (0244), where the public RPCs are the
  // legacy reads.
  { includes: "to_regprocedure('public.multiplayer_season_standings_rows(", rows: [{ applied: false }] },
]

/**
 * A dirty night. Each of the two season windows: 26 users with other points (more than the 20 a
 * line samples), two of them with other titles too, one with another name, one missing from the
 * standings and one only there. One weekend event with 3, and eight competitions with 30.
 */
export function mismatchScenario(): { scenario: FakeScenario; expected: ExpectedDelta[]; userIds: string[] } {
  const expected: ExpectedDelta[] = []
  const seasonSql = Array.from({ length: 30 }, (_, index) => seasonRow(index))
  const seasonTable: Array<Record<string, unknown>> = []
  for (let index = 0; index < 29; index++) {
    const changes: Record<string, unknown> = {}
    if (index < 26) {
      changes.total_points = String(1000 + index * 7 - 30)
      expected.push({ window: 'season', userId: fixtureUserId(index), field: 'total_points', sql: String(1000 + index * 7), standings: String(1000 + index * 7 - 30) })
    }
    if (index < 2) {
      changes.titles = String(index % 3 + 1)
      expected.push({ window: 'season', userId: fixtureUserId(index), field: 'titles', sql: String(index % 3), standings: String(index % 3 + 1) })
    }
    if (index === 2) {
      changes.display_name = `${FIXTURE_NAME_MARKERS[1]} 02`
      expected.push({ window: 'season', userId: fixtureUserId(index), field: 'display_name', sql: null, standings: null })
    }
    seasonTable.push(seasonRow(index, changes))
  }
  expected.push({ window: 'season', userId: fixtureUserId(29), field: '(row)', sql: 'present', standings: 'missing' })
  seasonTable.push(seasonRow(30))
  expected.push({ window: 'season', userId: fixtureUserId(30), field: '(row)', sql: 'missing', standings: 'present' })

  const weekendSql = [5, 6, 7].map((index) => ({ user_id: fixtureUserId(index), display_name: `${FIXTURE_NAME_MARKERS[0]} 0${index}`, points: String(40 + index), titles: '1', rooms: '3' }))
  const weekendTable = weekendSql.map((row) => ({ ...row, points: String(Number(row.points) - 4) }))
  for (const row of weekendSql) expected.push({ window: 'weekend', userId: row.user_id, field: 'points', sql: row.points, standings: String(Number(row.points) - 4) })

  const rules: FakeRule[] = [
    ...WRITE_RULES,
    { includes: 'from public.weekend_league_events', rows: [{ id: FIXTURE_EVENT_ID }] },
    { includes: 'select distinct competition', rows: FIXTURE_COMPETITIONS.map(([competition]) => ({ competition })) },
    { includes: 'multiplayer_season_portfolio_rows_for_users(', rows: seasonSql },
    { includes: 'from public.multiplayer_season_standings', rows: seasonTable },
    { includes: 'multiplayer_arena_ranking_rows_for_window(', rows: [] },
    { includes: 'from public.multiplayer_arena_standings', rows: [] },
    { includes: 'from public.weekend_league_ranking(', rows: weekendSql },
    { includes: 'from public.weekend_league_standings', rows: weekendTable },
    { includes: 'public.multiplayer_goals_ranking(', rows: [], paged: true },
    { includes: 'public.multiplayer_assists_ranking(', rows: [], paged: true },
    { includes: 'from public.multiplayer_user_daily_stats', rows: [] },
  ]
  FIXTURE_COMPETITIONS.forEach(([competition, pairs], at) => {
    // 12 ranked users per competition, the first `pairs` of them with a frozen total below the live one.
    const sqlRows = Array.from({ length: 12 }, (_, index) => rankingRow(at + index * 2, 300 - index * 11))
    const tableRows = sqlRows.map((row, index) => (index < pairs ? { ...row, total: String(Number(row.total) - 6 - index) } : row))
    for (let index = 0; index < pairs; index++) {
      expected.push({ window: `competition:${competition}`, userId: String(sqlRows[index].user_id), field: 'total', sql: String(sqlRows[index].total), standings: String(tableRows[index].total) })
    }
    rules.push({ includes: 'public.multiplayer_competition_ranking(', param: [0, competition], rows: sqlRows, paged: true })
    rules.push({ includes: 'from public.multiplayer_competition_daily_standings', param: [0, competition], rows: tableRows })
  })
  return { scenario: { rules }, expected, userIds: [...new Set(expected.map((delta) => delta.userId))].sort() }
}

/** A night with no difference at all: the same windows, the two sides equal. */
export function cleanScenario(): FakeScenario {
  const { scenario } = mismatchScenario()
  const sqlSide: Record<string, string> = {
    'from public.multiplayer_season_standings': 'multiplayer_season_portfolio_rows_for_users(',
    'from public.weekend_league_standings': 'from public.weekend_league_ranking(',
    'from public.multiplayer_competition_daily_standings': 'public.multiplayer_competition_ranking(',
  }
  return {
    rules: scenario.rules.map((rule) => {
      const source = sqlSide[rule.includes]
      if (!source) return rule
      const twin = scenario.rules.find((other) => other.includes === source && other.param?.[1] === rule.param?.[1])
      return { ...rule, rows: twin ? twin.rows : rule.rows }
    }),
  }
}
