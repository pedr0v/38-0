// Pure parts of the settlement writer (supabase/functions/_shared/mpSettlement). The SQL parts
// run against Postgres in tests/deno/mpSettlementDb.ts, from `npm run db:verify`.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  freezeRoom,
  multiplierText,
  payloadHash,
  seasonStandings,
  settlementPayload,
  standingsKeyId,
  standingsKeysForResults,
  type StoredResult,
} from '../supabase/functions/_shared/mpSettlement/compute'
import { standingsWriteMode } from '../supabase/functions/_shared/mpSettlement/flag'
import { seasonWindowAt, type ScoringResult } from '../supabase/functions/_shared/mpScoring/index'
import {
  COMPARE_DEFAULT_SEASONS,
  COMPARE_SAMPLE_SIZE,
  defaultMismatchIdsFile,
  mismatchReport,
  parseCompareArgs,
  parseUserIds,
  READ_GATE_NOTE_MAX,
  releaseExplainedUsers,
  userIdsFileText,
} from '../scripts/mp-refactor/standings-compare-args'

function row(userId: string, finalRank: number, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    user_id: userId,
    display_name: `Player ${userId}`,
    is_member: false,
    final_rank: finalRank,
    engine_version: 7,
    server_verified: true,
    human_count: 4,
    season_started_at: '2026-10-28T12:00:00Z',
    stars: false,
    encyclopedia: false,
    wins: 3,
    draws: 1,
    losses: 1,
    gf: 7,
    ga: 4,
    camp_pts: 10,
    camp_max_pts: 15,
    camp_assists: 2,
    top_scorer: false,
    top_assister: false,
    best_squad: false,
    ...extra,
  }
}

function payload(rows: Array<Record<string, unknown>>, overrides: Partial<Parameters<typeof settlementPayload>[0]> = {}) {
  return settlementPayload({
    roomId: '00000000-0000-4000-8000-000000000001',
    roomCode: 'ABC123',
    competition: 'worldcup',
    weekendPointsMultiplier: null,
    finishedAt: '2026-10-28T13:00:00.123Z',
    rows,
    ...overrides,
  })
}

function stored(id: string, finalRank: number, extra: Partial<ScoringResult> = {}): ScoringResult {
  return {
    id,
    room_id: 'room',
    user_id: `user-${id}`,
    created_at: '2026-10-28 13:00:00+00',
    season_started_at: '2026-10-28 12:00:00+00',
    competition: 'worldcup',
    display_name: id,
    is_member: false,
    final_rank: finalRank,
    engine_version: 7,
    server_verified: true,
    human_count: 4,
    wins: 3, draws: 1, losses: 1, gf: 7, ga: 4, camp_pts: 10, camp_max_pts: 15, camp_assists: 2,
    top_scorer: false, top_assister: false, best_squad: false,
    stars: false,
    encyclopedia: false,
    daily_challenge_key: null,
    daily_attempt: null,
    weekend_event_id: null,
    weekend_points_multiplier: '1.00',
    ...extra,
  }
}

describe('MP_STANDINGS_WRITE', () => {
  it('defaults to off and accepts only off, shadow and on', () => {
    expect(standingsWriteMode(undefined)).toBe('off')
    expect(standingsWriteMode('')).toBe('off')
    expect(standingsWriteMode(' Shadow ')).toBe('shadow')
    expect(standingsWriteMode('ON')).toBe('on')
    expect(standingsWriteMode('true')).toBe('off')
    expect(standingsWriteMode('1')).toBe('off')
  })
})

describe('settlement payload', () => {
  it('sorts results by user id and keeps the multiplier at 1.00 outside the Weekend', () => {
    const built = payload([row('c', 1), row('a', 2), row('b', 3)], { weekendPointsMultiplier: '2.00' })
    expect(built.results.map((r) => r.user_id)).toEqual(['a', 'b', 'c'])
    expect(built.weekendPointsMultiplier).toBe('1.00')
    expect(built.results[0].daily_attempt).toBeNull()
    expect(built.results[0].season_started_at).toBe('2026-10-28T12:00:00.000000Z')
  })

  it('stamps the Weekend multiplier as numeric(4,2) inside the column bounds', () => {
    expect(payload([row('a', 1)], { competition: 'weekend', weekendPointsMultiplier: '1.5' }).weekendPointsMultiplier).toBe('1.50')
    expect(payload([row('a', 1)], { competition: 'weekend', weekendPointsMultiplier: null }).weekendPointsMultiplier).toBe('1.00')
    expect(multiplierText(9)).toBe('3.00')
    expect(multiplierText('abc')).toBe('1.00')
    expect(multiplierText(0.5)).toBe('1.00')
  })

  it('hashes the frozen part only: seat order and finishedAt do not move it, a rank does', async () => {
    const base = await payloadHash(payload([row('a', 1), row('b', 2)]))
    expect(base).toMatch(/^[0-9a-f]{64}$/)
    expect(await payloadHash(payload([row('b', 2), row('a', 1)]))).toBe(base)
    expect(await payloadHash(payload([row('a', 1), row('b', 2)], { finishedAt: '2026-10-29T00:00:00Z' }))).toBe(base)
    expect(await payloadHash(payload([row('a', 2), row('b', 1)]))).not.toBe(base)
    expect(await payloadHash(payload([row('a', 1), row('b', 2)], { roomCode: 'ZZZ999' }))).not.toBe(base)
  })
})

describe('freezeRoom', () => {
  it('freezes rank() over the room, sharing tied ranks and skipping the next one', () => {
    const frozen = freezeRoom([stored('w', 1), stored('x', 2), stored('y', 2), stored('z', 4)])
    expect([...frozen.values()].map((f) => f.human_rank)).toEqual([1, 2, 2, 4])
    for (const f of frozen.values()) expect(f.score_points).toMatch(/^\d+(\.\d+)?$/)
    // A ranked result outside the Arena has no Arena rank.
    expect(frozen.get('w')?.arena_human_rank).toBeNull()
  })

  it('ranks the Arena among the Arena-eligible results only', () => {
    const arena = { daily_challenge_key: 'multi-daily:2026-10-28', daily_attempt: 1 }
    const frozen = freezeRoom([
      stored('a', 1),
      stored('b', 2, arena),
      stored('c', 3, { daily_challenge_key: 'multi-daily:2026-10-28', daily_attempt: 6 }),
      stored('d', 4, arena),
    ])
    expect(frozen.get('b')?.arena_human_rank).toBe(1)
    expect(frozen.get('d')?.arena_human_rank).toBe(2)
    expect(frozen.get('c')?.arena_human_rank).toBeNull()
    expect(frozen.get('d')?.human_rank).toBe(4)
  })

  it('leaves legacy rows without a human count unranked and unscored', () => {
    const frozen = freezeRoom([stored('a', 1, { human_count: null }), stored('b', 1, { engine_version: 1 })])
    expect(frozen.get('a')).toEqual({ human_rank: null, arena_human_rank: null, score_points: null })
    expect(frozen.get('b')).toEqual({ human_rank: null, arena_human_rank: null, score_points: null })
  })
})

describe('standings keys', () => {
  it('derives every window a result touches, the season from the room start', () => {
    const events = new Map([['fds-5', { id: 'fds-5', startsAt: '2026-10-24 15:00:00+00', endsAt: '2026-10-26 02:59:59+00' }]])
    const keys = standingsKeysForResults([
      // Started before midnight in Sao Paulo, finished after: day and week follow created_at.
      { created_at: '2026-10-26 03:30:00+00', season_started_at: '2026-10-26 02:30:00+00', competition: 'weekend', weekend_event_id: 'fds-5', daily_challenge_key: null },
      { created_at: '2026-10-26 04:00:00+00', season_started_at: null, competition: 'euro', weekend_event_id: 'unknown', daily_challenge_key: 'multi-daily:2026-10-26' },
    ], (at) => seasonWindowAt(at), events).map(standingsKeyId)
    const season = seasonWindowAt('2026-10-26 02:30:00+00').seasonKey
    expect(keys).toEqual(expect.arrayContaining([
      `season:${season}`,
      `arena:${seasonWindowAt('2026-10-26 04:00:00+00').seasonKey}`,
      'weekend:fds-5',
      'day:2026-10-26',
      'competition:weekend:2026-10-26',
      'competition:euro:2026-10-26',
    ]))
    // An event that is not registered adds no Weekend key.
    expect(keys.filter((key) => key.startsWith('weekend:'))).toEqual(['weekend:fds-5'])
    expect(new Set(keys).size).toBe(keys.length)
  })
})

describe('season standings', () => {
  // One player: two rooms with 4 humans and, after them, two rooms with 2 or 3 humans.
  function seasonSnapshot(seasonAt: string): { window: ReturnType<typeof seasonWindowAt>; snapshot: StoredResult[] } {
    const window = seasonWindowAt(seasonAt)
    const day = Date.parse(window.seasonStart) + 86_400_000
    const at = (hours: number) => new Date(day + hours * 3_600_000).toISOString()
    const room = (id: string, hours: number, humans: number): StoredResult => ({
      ...stored(id, 1, { user_id: 'player', created_at: at(hours + 1), season_started_at: at(hours), human_count: humans }),
      human_rank: 1, arena_human_rank: null, score_points: null, formula_version: null,
    })
    return { window, snapshot: [room('a', 0, 4), room('b', 2, 4), room('c', 4, 2), room('d', 6, 3)] }
  }

  it('counts only the season-eligible results until season 6: a room with 2 or 3 humans is not read', () => {
    const { window, snapshot } = seasonSnapshot('2026-11-12T12:00:00Z')
    const [whole] = seasonStandings(snapshot, window)
    expect(whole.resultsCounted).toBe(2)
    expect(whole.standing).toMatchObject({ roomsPlayed: 2, passportMiles: 0, passportLevel: 0 })
    // With or without the small rooms the row is the same, and so is its count.
    expect(seasonStandings(snapshot.slice(0, 2), window)).toEqual([whole])
  })

  it('counts every result a season of the miles reads, so that a room with 2 or 3 humans passes the upsert guard', () => {
    const { window, snapshot } = seasonSnapshot('2026-12-02T12:00:00Z')
    const counted = [2, 3, 4].map((size) => seasonStandings(snapshot.slice(0, size), window)[0])
    // 10 + 10 + 40 and 10 of the two valid rooms, then 3 miles for each small room.
    expect(counted.map((row) => row.standing.passportMiles)).toEqual([70, 73, 76])
    // The guard writes a row only when (formula_version, results_counted) grows: each room that
    // moves the miles has to move the count.
    expect(counted.map((row) => row.resultsCounted)).toEqual([2, 3, 4])
    expect(counted.map((row) => row.standing.roomsPlayed)).toEqual([2, 2, 2])
  })
})

describe('standings-compare command line', () => {
  it('parses the flags, with the note trimmed', () => {
    expect(parseCompareArgs([])).toEqual({ seasons: undefined, explainedUsers: new Set(), note: undefined })
    expect(parseCompareArgs(['--seasons', '3', '--explained-users', 'a, b,', '--note', '  deleted accounts  ']))
      .toEqual({ seasons: 3, explainedUsers: new Set(['a', 'b']), note: 'deleted accounts' })
  })

  it('refuses --explained-users without --note and the reverse', () => {
    const error = { error: '--explained-users (or --explained-users-file) and --note go together.' }
    expect(parseCompareArgs(['--explained-users', 'a'])).toEqual(error)
    expect(parseCompareArgs(['--explained-users', 'a', '--note', '   '])).toEqual(error)
    expect(parseCompareArgs(['--note', 'why'])).toEqual(error)
  })

  it('reads the explained users from a file, the full list a dirty run wrote', () => {
    const ids = Array.from({ length: 25 }, (_, index) => `user-${String(index).padStart(2, '0')}`)
    const files: Record<string, string> = { 'mismatch.txt': userIdsFileText(ids) }
    const readText = (path: string) => {
      if (!(path in files)) throw new Error('No such file')
      return files[path]
    }
    const parsed = parseCompareArgs(['--explained-users-file', 'mismatch.txt', '--note', 'mid-settlement'], readText)
    expect(parsed).toEqual({ seasons: undefined, explainedUsers: new Set(ids), note: 'mid-settlement' })
    // Commas, spaces and blank lines all separate; --explained-users adds to the file.
    expect(parseUserIds(' a,b\n\n c \r\nd,, ')).toEqual(['a', 'b', 'c', 'd'])
    expect(parseCompareArgs(['--explained-users', 'z', '--explained-users-file', 'mismatch.txt', '--note', 'x'], readText))
      .toMatchObject({ explainedUsers: new Set([...ids, 'z']) })
    // The file alone still needs a note, and a refusal never throws.
    expect(parseCompareArgs(['--explained-users-file', 'mismatch.txt'], readText))
      .toEqual({ error: '--explained-users (or --explained-users-file) and --note go together.' })
    expect(parseCompareArgs(['--explained-users-file', 'missing.txt', '--note', 'x'], readText))
      .toEqual({ error: '--explained-users-file missing.txt: No such file' })
    files['empty.txt'] = '\n \n'
    expect(parseCompareArgs(['--explained-users-file', 'empty.txt', '--note', 'x'], readText))
      .toEqual({ error: '--explained-users-file empty.txt lists no user id.' })
    expect(parseCompareArgs(['--explained-users-file'], readText)).toHaveProperty('error')
    expect(parseCompareArgs(['--explained-users-file', 'mismatch.txt', '--note', 'x'])).toHaveProperty('error')
    expect(parseCompareArgs(['--mismatch-ids-file', 'out.txt'])).toMatchObject({ mismatchIdsFile: 'out.txt' })
    expect(parseCompareArgs(['--mismatch-ids-file'])).toEqual({ error: '--mismatch-ids-file needs a path.' })
  })

  it('prints the total of a dirty run and no id, and points to the file with every id', () => {
    const ids = Array.from({ length: 27 }, (_, index) => `user-${String(index).padStart(2, '0')}`)
    expect(COMPARE_SAMPLE_SIZE).toBe(20)
    expect(defaultMismatchIdsFile('42')).toBe('standings-compare-mismatch-42.txt')
    const report = mismatchReport('42', ids, 'standings-compare-mismatch-42.txt')
    expect(report).toEqual({ mismatch: '42', differing_users: 27, differing_user_ids_file: 'standings-compare-mismatch-42.txt' })
    expect(JSON.stringify(report)).not.toContain('user-')
    // The file holds every id, and reads back as the same list.
    expect(parseUserIds(userIdsFileText(ids))).toEqual(ids)
    expect(userIdsFileText([])).toBe('')
  })

  it('refuses a note longer than the read gate keeps, before the compare runs', () => {
    expect(READ_GATE_NOTE_MAX).toBe(500)
    const atLimit = parseCompareArgs(['--explained-users', 'a', '--note', 'x'.repeat(500)])
    expect(atLimit).toMatchObject({ note: 'x'.repeat(500) })
    expect(parseCompareArgs(['--explained-users', 'a', '--note', 'x'.repeat(501)]))
      .toEqual({ error: '--note has 501 characters; the release keeps at most 500.' })
    // Counted like Postgres char_length: code points, so 500 emoji fit and 501 do not.
    expect(parseCompareArgs(['--explained-users', 'a', '--note', '⚽'.repeat(500)])).not.toHaveProperty('error')
    expect(parseCompareArgs(['--explained-users', 'a', '--note', '🏆'.repeat(500)])).not.toHaveProperty('error')
    expect(parseCompareArgs(['--explained-users', 'a', '--note', '🏆'.repeat(501)])).toHaveProperty('error')
  })

  it('refuses --seasons below the default, before the compare runs', () => {
    expect(COMPARE_DEFAULT_SEASONS).toBe(2)
    const error = { error: '--seasons must be a whole number of at least 2 (the default): a release must cover every season the read switch serves.' }
    for (const value of ['0', '1', '1.5', 'x', '']) expect(parseCompareArgs(['--seasons', value])).toEqual(error)
    expect(parseCompareArgs(['--seasons'])).toEqual(error)
    expect(parseCompareArgs(['--seasons', '2'])).toMatchObject({ seasons: 2 })
  })

  it('explains the listed users that differed, or that a mismatch of the last 24 hours lists', () => {
    const args = { explainedUsers: new Set(['a', 'b']) }
    const none = new Set<string>()
    expect(releaseExplainedUsers({ differing: 0, explainedUserIds: [] }, args, none))
      .toEqual({ error: expect.stringMatching(/^None of the --explained-users had a difference, nor is in a mismatch of the last 24 hours/) })
    expect(releaseExplainedUsers({ differing: 0, explainedUserIds: ['a'] }, args, none)).toEqual({ userIds: ['a'] })
    // A room caught mid-settlement: its users no longer differ, but an open mismatch lists them.
    expect(releaseExplainedUsers({ differing: 0, explainedUserIds: [] }, args, new Set(['b', 'c']))).toEqual({ userIds: ['b'] })
    expect(releaseExplainedUsers({ differing: 0, explainedUserIds: ['a'] }, args, new Set(['b']))).toEqual({ userIds: ['a', 'b'] })
    // Nothing listed: nothing explained, and no refusal.
    expect(releaseExplainedUsers({ differing: 0, explainedUserIds: [] }, { explainedUsers: new Set() }, new Set(['b']))).toEqual({ userIds: [] })
    // A compare with differences exits 1 anyway; this is only about the release.
    expect(releaseExplainedUsers({ differing: 2, explainedUserIds: [] }, args, none)).toEqual({ userIds: [] })
  })
})

describe('standings-compare entry point', () => {
  const source = readFileSync('scripts/mp-refactor/standings-compare.ts', 'utf8')
  const main = source.slice(source.indexOf('if (import.meta.main)'))

  it('validates the flags before connecting and refuses a pointless note before writing', () => {
    const order = ['parseCompareArgs(Deno.args, ', 'connectSettlementSql(', 'runCompare(', 'releaseExplainedUsers(summary, args, open)', 'recordRelease(']
    const positions = order.map((call) => main.indexOf(call))
    expect(positions.every((position) => position > -1), JSON.stringify(positions)).toBe(true)
    expect([...positions].sort((a, b) => a - b)).toEqual(positions)
    // Both refusals are usage errors (64), not a stack trace and not the "differences" exit 1.
    expect(main.slice(positions[0], positions[1])).toContain('Deno.exit(64)')
    expect(main.slice(positions[3], positions[4])).toContain('exitCode = 64')
    // The release records the users releaseExplainedUsers settled, open mismatches included.
    expect(main.slice(positions[3])).toContain('recordRelease(sql, withExplainedUsers(summary, explanation.userIds), ')
    expect(main.indexOf('openMismatchUserIds(sql)')).toBeLessThan(positions[3])
  })

  it('records a compare with unexplained differences before exiting 1', () => {
    const dirty = main.slice(main.indexOf('if (summary.differing > 0) {'), main.indexOf('} else {', main.indexOf('if (summary.differing > 0) {')))
    expect(dirty).toContain('recordMismatch(sql, summary, ')
    expect(dirty.indexOf('recordMismatch(')).toBeLessThan(dirty.indexOf('exitCode = 1'))
    expect(dirty).not.toContain('recordRelease(')
    // Every differing id goes to the file; the terminal shows none.
    expect(dirty).toContain('reportMismatch(id, summary.differingUserIds, ')
    expect(dirty).not.toMatch(/differingUserIds\.slice\(/)
    expect(dirty.indexOf('recordMismatch(')).toBeLessThan(dirty.indexOf('reportMismatch('))
  })
})
