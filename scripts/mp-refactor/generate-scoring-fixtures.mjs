// Generate the mp-scoring golden fixtures from the SQL functions themselves.
//
// Usage:
//   node scripts/verify-migrations.mjs --keep        # applies every migration to a local PG 17
//   node scripts/mp-refactor/generate-scoring-fixtures.mjs [--out <path>] [--container <name>]
//
// `npm run db:verify` also runs it on the fresh database and checks the TypeScript port against
// that output, so a scoring migration without the matching mp-scoring change fails db:verify.
//
// The script inserts a deterministic synthetic history (users, rooms, results, Arena attempts,
// Weekend events and season moves) inside one transaction, asks the production SQL functions for
// scores, portfolios and rankings, writes tests/fixtures/mp-scoring/golden.json and rolls back.
// tests/mp-scoring.test.ts recomputes everything with the TypeScript port and compares.
//
// Coverage: rank ties, human counts 3-64, null and edge campaign stats, every family, Stars and
// Encyclopedia combinations, Weekend multipliers 1.00-3.00, the Passport wildcard boundary
// (2026-10-19 03:00 UTC), the 10/12 required-families boundary (2026-09-06 03:00 UTC), the v3
// competition cutoff (2026-07-31 23:00 UTC), Weekend season moves, Arena daily bests and attempts,
// legacy human_count null rows, and random plus hand-built decay arrays that land on floor()
// boundaries. Hand-built tie cases on dedicated users cover every tie-break: Arena daily bests
// with equal raw points (0 and not 0) and different stars, equal raw and stars with different
// created_at, equal created_at with different ids; equal raw points inside one family with
// different flags; and equal competition raw points across two days of one week, read with the
// 'day' period. The primitives section pins PgNumeric division, product and power() to Postgres.
// Season 7 (the Passport miles, 0225) is hand-built too: a player with the 36 stamps (level 30), one
// with the twelve required competitions once each, one who stays in a single competition, rooms
// with 2 or 3 humans up to the cap and past it, a week that reaches its goal with the last room,
// and two players with equal points whom only the level tells apart. 'passRows' holds
// multiplayer_pass_rows_for_users for every window of the history, the earlier seasons included.
//
// Determinism: everything comes from the seeded PRNG except the competition rows of the 'day'
// period, which sit on the generation day (Sao Paulo) because the competition, goals and assists
// reads filter by now(). The golden records that clock; the test reads it from there.

import { spawnSync } from 'node:child_process'
import { LEGACY_READS_PATH, SHIM_P1_FUNCTIONS, legacyReadsSql } from './legacy-reads.mjs'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

const root = resolve(import.meta.dirname, '../..')
const cli = process.argv.slice(2)
function option(name, fallback) {
  const index = cli.indexOf(name)
  return index >= 0 && cli[index + 1] ? cli[index + 1] : fallback
}
const container = option('--container', 'supabase_db_38-0-db-verify')
// db:verify writes a fresh copy to a temporary path and runs tests/mp-scoring.test.ts on it.
const outPath = resolve(root, option('--out', 'tests/fixtures/mp-scoring/golden.json'))

let seed = 0x38_0_2026
function random() {
  seed = (seed + 0x6d2b79f5) | 0
  let t = seed
  t = Math.imul(t ^ (t >>> 15), t | 1)
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}
const between = (low, high) => low + Math.floor(random() * (high - low + 1))
const pick = (items) => items[Math.floor(random() * items.length)]
const chance = (p) => random() < p
let uuidCounter = 0
function uuid(prefix) {
  uuidCounter += 1
  return `${prefix}-0000-4000-8000-${uuidCounter.toString(16).padStart(12, '0')}`
}
const q = (value) => (value == null ? 'null' : typeof value === 'number' || typeof value === 'boolean' ? String(value) : `'${String(value).replaceAll("'", "''")}'`)

const FAMILIES = ['worldcup', 'worldcup2026', 'brasileirao', 'brasileirao2026', 'brasileirao_knockout', 'copadobrasil',
  'english', 'champions', 'libertadores', 'euro', 'copaamerica', 'clubworldcup', 'weekend']
const HUMAN_COUNTS = [3, 4, 4, 5, 6, 7, 8, 10, 12, 16, 19, 20, 21, 24, 32, 47, 48, 64]
const MULTIPLIERS = ['1.00', '1.00', '1.50', '2.00', '2.25', '3.00']

// Instants around every boundary the scoring reads, plus a spread of ordinary days.
const BOUNDARIES = [
  '2026-07-31T22:59:59.999999Z', '2026-07-31T23:00:00Z',
  '2026-08-06T18:29:38Z', '2026-08-22T02:59:59.999999Z', '2026-08-22T03:00:00Z',
  '2026-09-06T02:59:59.999999Z', '2026-09-06T03:00:00Z', '2026-09-27T03:00:00Z',
  '2026-10-19T02:59:59.999999Z', '2026-10-19T03:00:00Z', '2026-11-09T03:00:00Z',
]
function randomInstant() {
  if (chance(0.15)) return pick(BOUNDARIES)
  const start = Date.parse('2026-07-25T00:00:00Z')
  const end = Date.parse('2026-11-25T00:00:00Z')
  const ms = start + Math.floor(random() * (end - start))
  const micros = between(0, 999).toString().padStart(3, '0')
  return `${new Date(ms).toISOString().slice(0, 23)}${micros}Z`
}
function shift(instant, ms) {
  const base = Date.parse(instant)
  const micros = instant.match(/\.\d{3}(\d{3})Z$/)?.[1] ?? '000'
  return `${new Date(base + ms).toISOString().slice(0, 23)}${micros}Z`
}
function saoPauloDay(instant) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' })
    .format(new Date(Date.parse(instant)))
}

const users = Array.from({ length: 36 }, () => uuid('a0000000'))
const events = [
  { id: 'fixture-w1', starts_at: '2026-10-10T15:00:00Z', ends_at: '2026-10-13T03:00:00Z', multiplier: '1.50' },
  { id: 'fixture-w2', starts_at: '2026-10-17T15:00:00Z', ends_at: '2026-10-20T03:00:00Z', multiplier: '2.00' },
  { id: 'fixture-w3', starts_at: '2026-10-24T15:00:00Z', ends_at: '2026-10-27T03:00:00Z', multiplier: '1.50' },
]

const rooms = []
const results = []
const attempts = []
const moves = []

function stats() {
  if (chance(0.08)) return { wins: null, draws: null, losses: null, gf: null, ga: null, camp_pts: null, camp_max_pts: null, camp_assists: null }
  const played = between(0, 9)
  const wins = between(0, played)
  const draws = between(0, played - wins)
  const losses = played - wins - draws
  const maxPts = chance(0.05) ? 0 : played * 3
  return {
    wins,
    draws,
    losses: chance(0.04) ? null : losses,
    gf: between(0, 25),
    ga: between(0, 25),
    camp_pts: chance(0.03) ? null : Math.min(maxPts, wins * 3 + draws),
    camp_max_pts: chance(0.03) ? null : maxPts,
    camp_assists: chance(0.1) ? null : between(0, 15),
  }
}

for (let index = 0; index < 120; index++) {
  const kind = index < 30 ? 'arena' : index < 55 ? 'weekend' : index < 65 ? 'legacy' : 'season'
  const competition = kind === 'weekend' ? 'weekend' : pick(FAMILIES.filter((family) => family !== 'weekend'))
  let createdAt = randomInstant()
  let seasonStartedAt = chance(0.1) ? null : shift(createdAt, -between(0, 3) * 3600_000)
  let event = null
  if (kind === 'weekend') {
    event = pick(events)
    const span = Date.parse(event.ends_at) - Date.parse(event.starts_at)
    seasonStartedAt = shift(event.starts_at, Math.floor(random() * span))
    if (chance(0.15)) seasonStartedAt = chance(0.5) ? event.ends_at : shift(event.starts_at, -1)
    createdAt = shift(seasonStartedAt, between(5, 90) * 60_000)
  }
  if (kind === 'legacy') {
    createdAt = shift('2026-07-20T12:00:00Z', between(0, 10) * 86_400_000)
    seasonStartedAt = null
  }
  const humanCount = kind === 'legacy' ? null : pick(HUMAN_COUNTS)
  const room = {
    id: uuid('b0000000'),
    code: `FX${index.toString(36).toUpperCase().padStart(4, '0')}`,
    competition,
    created_at: createdAt,
    season_started_at: seasonStartedAt,
    human_count: humanCount,
    engine_version: chance(0.05) ? 1 : 7,
    server_verified: !chance(0.05),
    stars: kind === 'weekend' ? chance(0.7) : chance(0.4),
    encyclopedia: chance(0.35),
    multiplier: kind === 'weekend' ? pick(MULTIPLIERS) : chance(0.05) ? '1.50' : '1.00',
    daily_challenge_key: kind === 'arena' ? `multi-daily:${saoPauloDay(createdAt)}` : null,
    weekend_event_id: event?.id ?? null,
  }
  rooms.push(room)
  const seats = Math.min(users.length, between(3, Math.min(14, (humanCount ?? 8) + 2)))
  const seated = [...users].sort(() => random() - 0.5).slice(0, seats)
  let rank = 1
  seated.forEach((userId, seat) => {
    if (seat > 0 && !chance(0.12)) rank += between(1, 3)
    const s = stats()
    const resultId = uuid('c0000000')
    results.push({
      id: resultId,
      room_id: room.id,
      room_code: room.code,
      competition,
      user_id: userId,
      display_name: `Player ${users.indexOf(userId)}${chance(0.1) ? ' alt' : ''}`,
      is_member: chance(0.4),
      final_rank: rank,
      created_at: room.created_at,
      engine_version: room.engine_version,
      server_verified: room.server_verified,
      human_count: room.human_count,
      ...s,
      top_scorer: chance(0.1) ? null : chance(0.15),
      top_assister: chance(0.1) ? null : chance(0.15),
      best_squad: chance(0.1) ? null : chance(0.15),
      stars: room.stars,
      encyclopedia: room.encyclopedia,
      daily_challenge_key: room.daily_challenge_key,
      daily_attempt: room.daily_challenge_key ? between(1, 5) : null,
      season_started_at: room.season_started_at,
      weekend_event_id: room.weekend_event_id,
      weekend_points_multiplier: room.multiplier,
    })
    if (room.daily_challenge_key) {
      attempts.push({ user_id: userId, room_id: room.id, challenge_key: room.daily_challenge_key, consumed_at: shift(room.season_started_at ?? room.created_at, -60_000) })
    }
  })
  // Weekend rooms that 0155/0158 moved to Season 5 keep their original start in the moves table.
  if (kind === 'weekend' && chance(0.35)) {
    for (const result of results.filter((row) => row.room_id === room.id)) {
      moves.push({ result_id: result.id, original: result.season_started_at, moved: '2026-10-19T03:00:00Z' })
      result.season_started_at = '2026-10-19T03:00:00Z'
    }
  }
}

// Passport completionists. The SQL compares mastered families with `=`, not `>=`: in Season 2
// (10 required) user 2 masters exactly 10 families and user 0 masters all 13 (no bonus); in
// Season 4 (12 required) users 0 and 1 master all 13 (Weekend does not count).
for (const [userIndex, seasonStart, familyCount] of [[0, '2026-08-23T12:00:00.000000Z', 13], [2, '2026-08-24T12:00:00.000000Z', 10],
  [1, '2026-09-28T12:00:00.000000Z', 13], [0, '2026-09-28T18:00:00.000000Z', 13]]) {
  FAMILIES.slice(0, familyCount).forEach((competition, familyIndex) => {
    for (const lane of ['normal', 'encyclopedia', 'stars']) {
      const startedAt = shift(seasonStart, (familyIndex * 3 + ['normal', 'encyclopedia', 'stars'].indexOf(lane)) * 3_600_000)
      const room = { id: uuid('b0000000'), code: `FXP${rooms.length.toString(36).toUpperCase().padStart(3, '0')}` }
      rooms.push(room)
      const others = users.filter((_, i) => i !== userIndex).sort(() => random() - 0.5).slice(0, 4)
      ;[users[userIndex], ...others].forEach((userId, seat) => {
        results.push({
          id: uuid('c0000000'), room_id: room.id, room_code: room.code, competition, user_id: userId,
          display_name: `Player ${users.indexOf(userId)}`, is_member: seat % 2 === 0, final_rank: seat + 1,
          created_at: shift(startedAt, 40 * 60_000), engine_version: 7, server_verified: true, human_count: 5,
          ...stats(), top_scorer: seat === 0, top_assister: false, best_squad: null,
          stars: lane === 'stars', encyclopedia: lane === 'encyclopedia', daily_challenge_key: null, daily_attempt: null,
          season_started_at: startedAt, weekend_event_id: null, weekend_points_multiplier: '1.00',
        })
      })
    }
  })
}

// Arena attempts without a finished room still count for the tie-break.
for (let index = 0; index < 25; index++) {
  const consumedAt = randomInstant()
  attempts.push({ user_id: pick(users), room_id: uuid('d0000000'), challenge_key: `multi-daily:${saoPauloDay(consumedAt)}`, consumed_at: consumedAt })
}

// Hand-built tie cases. They draw no random numbers, so the random history above is unchanged,
// and they use dedicated users so each tie-break shows up in that user's own rows.
const tieUsers = Array.from({ length: 12 }, () => uuid('a0000000'))
const [arenaStarsUser, arenaAgeUser, arenaSameInstantUser, familyTiesUser, competitionClockUser] = tieUsers
const fillers = tieUsers.slice(5)
// Same stats in every hand-built row: equal rank and human_count give equal raw points.
const handStats = { wins: 3, draws: 1, losses: 1, gf: 9, ga: 5, camp_pts: 10, camp_max_pts: 15, camp_assists: 4 }
// The room created first holds the lower result ids (uuid() counts up).
function handRoom({ competition, createdAt, humanCount, seats, target, rank, name, key = null, stars = false, encyclopedia = false, startedAt = createdAt }) {
  const room = { id: uuid('b0000000'), code: `FXH${rooms.length.toString(36).toUpperCase().padStart(3, '0')}` }
  rooms.push(room)
  const others = fillers.slice(0, seats - 1)
  for (let finalRank = 1; finalRank <= seats; finalRank++) {
    const userId = finalRank === rank ? target : others[finalRank < rank ? finalRank - 1 : finalRank - 2]
    results.push({
      id: uuid('c0000000'), room_id: room.id, room_code: room.code, competition, user_id: userId,
      display_name: userId === target ? name : `Tie filler ${fillers.indexOf(userId)}`, is_member: false, final_rank: finalRank,
      created_at: createdAt, engine_version: 7, server_verified: true, human_count: humanCount, ...handStats,
      top_scorer: false, top_assister: false, best_squad: false, stars, encyclopedia,
      daily_challenge_key: key, daily_attempt: key ? 1 : null,
      season_started_at: startedAt, weekend_event_id: null, weekend_points_multiplier: '1.00',
    })
    if (key) attempts.push({ user_id: userId, room_id: room.id, challenge_key: key, consumed_at: shift(createdAt, -60_000) })
  }
  return room
}
const arenaKey = (day) => `multi-daily:${day}`
// Raw 0 (human_rank 5, no bonus) in both rooms; the first room (lower id, earlier created_at)
// has 1 star (5 > ceil(6/2)), the second 2 stars (5 <= ceil(10/2)): stars decide.
handRoom({ competition: 'euro', createdAt: '2026-11-02T15:00:00.000000Z', humanCount: 6, seats: 5, target: arenaStarsUser, rank: 5, name: 'Tie stars', key: arenaKey('2026-11-02') })
handRoom({ competition: 'euro', createdAt: '2026-11-02T15:10:00.000000Z', humanCount: 10, seats: 5, target: arenaStarsUser, rank: 5, name: 'Tie stars', key: arenaKey('2026-11-02') })
// Equal non-zero raw (1 point, same human_count and stats). Rank 4 of 6 has 1 star, rank 3 has 2.
// The lowest id is a 2-star room created last, so created_at decides between the 2-star rooms.
handRoom({ competition: 'euro', createdAt: '2026-11-03T15:20:00.000000Z', humanCount: 6, seats: 4, target: arenaStarsUser, rank: 3, name: 'Tie stars late', key: arenaKey('2026-11-03') })
handRoom({ competition: 'euro', createdAt: '2026-11-03T15:00:00.000000Z', humanCount: 6, seats: 4, target: arenaStarsUser, rank: 4, name: 'Tie stars one', key: arenaKey('2026-11-03') })
handRoom({ competition: 'euro', createdAt: '2026-11-03T15:10:00.000000Z', humanCount: 6, seats: 4, target: arenaStarsUser, rank: 3, name: 'Tie stars', key: arenaKey('2026-11-03') })
// Equal raw and stars: created_at asc wins over the lower id (the later room is created first).
handRoom({ competition: 'english', createdAt: '2026-11-04T15:30:00.000000Z', humanCount: 6, seats: 4, target: arenaAgeUser, rank: 3, name: 'Tie age late', key: arenaKey('2026-11-04') })
handRoom({ competition: 'english', createdAt: '2026-11-04T15:00:00.000000Z', humanCount: 6, seats: 4, target: arenaAgeUser, rank: 3, name: 'Tie age early', key: arenaKey('2026-11-04') })
// Equal raw, stars and created_at: the lower id wins the day; the latest profile takes the higher id.
handRoom({ competition: 'english', createdAt: '2026-11-05T15:00:00.000000Z', humanCount: 6, seats: 4, target: arenaSameInstantUser, rank: 3, name: 'Tie same first', key: arenaKey('2026-11-05') })
handRoom({ competition: 'english', createdAt: '2026-11-05T15:00:00.000000Z', humanCount: 6, seats: 4, target: arenaSameInstantUser, rank: 3, name: 'Tie same second', key: arenaKey('2026-11-05') })
// Equal raw inside one family with different flags, created_at against id order, two rows at the
// same instant; the Weekend family again with the Season 5 wildcard.
for (const [family, createdAt, stars, encyclopedia] of [
  ['libertadores', '2026-11-06T15:40:00.000000Z', true, false], ['libertadores', '2026-11-06T15:30:00.000000Z', false, true],
  ['libertadores', '2026-11-06T15:20:00.000000Z', true, true], ['libertadores', '2026-11-06T15:20:00.000000Z', false, false],
  ['libertadores', '2026-11-06T15:10:00.000000Z', true, false],
  ['weekend', '2026-11-07T15:30:00.000000Z', true, false], ['weekend', '2026-11-07T15:20:00.000000Z', false, true],
  ['weekend', '2026-11-07T15:10:00.000000Z', false, false], ['weekend', '2026-11-07T15:10:00.000000Z', true, true],
]) {
  handRoom({ competition: family, createdAt, humanCount: 6, seats: 4, target: familyTiesUser, rank: 3, name: 'Tie family', stars, encyclopedia })
}
// Competition weekly tier: 12 rooms with equal raw in one Sao Paulo week, 6 on the generation day
// and 6 on a sibling day of the same week. rn > 10 halves the weight, so the 'day' total depends
// on the created_at order. The SQL below moves these rows onto the generation clock.
const clockRooms = []
for (let index = 0; index < 12; index++) {
  const room = handRoom({ competition: 'copaamerica', createdAt: '2026-11-08T15:00:00.000000Z', humanCount: 4, seats: 4, target: competitionClockUser, rank: 2, name: 'Tie clock' })
  clockRooms.push({ room_id: room.id, day: index < 6 ? 'sibling' : 'today', at: `${String(10 + (index % 6)).padStart(2, '0')}:00:00` })
}
// Season 7, the Passport miles (0225). Hand-built, with dedicated users and no random number, after
// every other room: the ids and the random history above do not move. The season starts on
// 2026-11-30 03:00 UTC, a Monday 0h in Brasilia; its weeks start on 11-30, 12-07 and 12-14.
const passUsers = Array.from({ length: 8 }, () => uuid('a0000000'))
const [passAllUser, passWideUser, passOneUser, passFewUser, passSmallUser, passGoalUser, passTieLowUser, passTieHighUser] = passUsers
const PASS_REQUIRED = FAMILIES.filter((family) => family !== 'weekend')
const PASS_STYLES = [[false, false], [true, false], [false, true]]
const passAt = (day, time) => `2026-${day}T${time}.000000Z`
// The 36 stamps over the three weeks, four rooms a day: level 30, the old "complete" and the new one.
PASS_REQUIRED.forEach((competition, index) => {
  const day = ['12-01', '12-02', '12-03', '12-08', '12-09', '12-10', '12-15', '12-16', '12-17'][Math.floor(index * 3 / 4)]
  PASS_STYLES.forEach(([stars, encyclopedia], style) => {
    handRoom({ competition, createdAt: passAt(day, `1${index % 4}:${style}0:00`), humanCount: 5, seats: 4, target: passAllUser, rank: 1, name: 'Pass all', stars, encyclopedia })
  })
})
// The twelve required competitions once each in the first week, then a league room and a Weekend
// League room, which are not required: "Passaporte completo" without level 30.
PASS_REQUIRED.forEach((competition, index) => {
  handRoom({ competition, createdAt: passAt(`12-0${1 + Math.floor(index / 3)}`, `2${index % 3}:00:00`), humanCount: 4, seats: 4, target: passWideUser, rank: 2, name: 'Pass wide' })
})
handRoom({ competition: 'bundesliga', createdAt: passAt('12-08', '15:00:00'), humanCount: 4, seats: 4, target: passWideUser, rank: 2, name: 'Pass wide' })
handRoom({ competition: 'weekend', createdAt: passAt('12-12', '18:00:00'), humanCount: 6, seats: 4, target: passWideUser, rank: 2, name: 'Pass wide', stars: true })
// One competition only, twelve rooms on four days: both styles in one room, then the Normal stamp,
// then rooms that bring nothing new. The first room starts at the first instant of the season, and
// two rooms sit on each side of midnight in Brasilia (03:00 UTC).
;[['11-30', '03:00:00', true, true], ['11-30', '14:00:00', true, true], ['11-30', '15:00:00', false, false],
  ['12-01', '02:59:59', true, false], ['12-01', '03:00:00', false, true], ['12-01', '16:00:00', false, false],
  ['12-02', '16:00:00', true, false], ['12-02', '17:00:00', false, false], ['12-02', '18:00:00', false, false],
  ['12-03', '16:00:00', false, true], ['12-03', '17:00:00', false, false], ['12-03', '18:00:00', false, false],
].forEach(([day, time, stars, encyclopedia]) => {
  handRoom({ competition: 'brasileirao', createdAt: passAt(day, time), humanCount: 8, seats: 4, target: passOneUser, rank: 3, name: 'Pass one', stars, encyclopedia })
})
// Two rooms in two weeks, the second started in the last second of the season and finished after it.
handRoom({ competition: 'euro', createdAt: passAt('12-05', '12:00:00'), humanCount: 4, seats: 4, target: passFewUser, rank: 2, name: 'Pass few' })
handRoom({ competition: 'euro', createdAt: passAt('12-21', '03:40:00'), startedAt: passAt('12-21', '02:59:59'), humanCount: 4, seats: 4, target: passFewUser, rank: 2, name: 'Pass few', stars: true })
// Only rooms with 2 or 3 humans, twelve of them: ten give miles, no season row.
for (let index = 0; index < 12; index++) {
  handRoom({ competition: 'english', createdAt: passAt('12-02', `1${Math.floor(index / 6)}:${index % 6}0:00`), humanCount: 2 + (index % 2), seats: 2, target: passSmallUser, rank: 1, name: 'Pass small' })
}
// A week that reaches the goal with its last room: 60 of the first valid room, 30 of the ten small
// rooms that count (four more give nothing), 10 of a repeated room. 100 exactly, so the 50 come.
handRoom({ competition: 'champions', createdAt: passAt('12-07', '12:00:00'), humanCount: 4, seats: 4, target: passGoalUser, rank: 2, name: 'Pass goal' })
for (let index = 0; index < 14; index++) {
  handRoom({ competition: 'champions', createdAt: passAt('12-07', `13:${String(index).padStart(2, '0')}:00`), humanCount: 3, seats: 3, target: passGoalUser, rank: 1, name: 'Pass goal' })
}
handRoom({ competition: 'champions', createdAt: passAt('12-07', '14:00:00'), humanCount: 4, seats: 4, target: passGoalUser, rank: 2, name: 'Pass goal' })
// Equal points, different levels: the same room result each, and ten small rooms for the second.
// Without the level, the name would put "Pass tie a" first.
handRoom({ competition: 'copaamerica', createdAt: passAt('12-09', '12:00:00'), humanCount: 4, seats: 4, target: passTieLowUser, rank: 2, name: 'Pass tie a' })
handRoom({ competition: 'copaamerica', createdAt: passAt('12-09', '12:30:00'), humanCount: 4, seats: 4, target: passTieHighUser, rank: 2, name: 'Pass tie b' })
for (let index = 0; index < 10; index++) {
  handRoom({ competition: 'copaamerica', createdAt: passAt('12-10', `13:${String(index).padStart(2, '0')}:00`), humanCount: 2, seats: 2, target: passTieHighUser, rank: 1, name: 'Pass tie b' })
}

// attempt_number must be unique per (challenge_key, user_id); renumber.
const attemptNumbers = new Map()
const attemptRooms = new Set()
const uniqueAttempts = attempts.filter((attempt) => {
  const key = `${attempt.challenge_key}|${attempt.user_id}`
  const roomKey = `${key}|${attempt.room_id}`
  if (attemptRooms.has(roomKey)) return false
  const next = (attemptNumbers.get(key) ?? 0) + 1
  if (next > 5) return false
  attemptRooms.add(roomKey)
  attemptNumbers.set(key, next)
  attempt.attempt_number = next
  return true
})
// A result's daily_attempt names its reserved attempt.
for (const result of results) {
  if (!result.daily_challenge_key) continue
  const attempt = uniqueAttempts.find((row) => row.room_id === result.room_id && row.user_id === result.user_id)
  result.daily_attempt = attempt ? attempt.attempt_number : null
  if (!attempt) result.daily_challenge_key = null
}

// Hand-built and random portfolio arrays.
function decimal(scale, max) {
  const value = random() * max
  return value.toFixed(scale)
}
const portfolioCases = []
for (let index = 0; index < 120; index++) {
  const length = between(0, 14)
  const scores = Array.from({ length }, () => (chance(0.05) ? null : chance(0.05) ? `-${decimal(2, 10)}` : decimal(between(0, 18), 400)))
  portfolioCases.push({
    family: pick(['weekend', 'weekend', 'worldcup', 'euro']),
    scores,
    stars: scores.map(() => (chance(0.05) ? null : chance(0.5))),
    encyclopedia: scores.map(() => (chance(0.05) ? null : chance(0.5))),
    seasonStart: pick(['2026-10-19T02:59:59.999999Z', '2026-10-19T03:00:00Z', '2026-09-27T03:00:00Z', '2026-11-09T03:00:00Z', null]),
  })
}
// floor() boundaries: contributions that are exact integers, or one ulp below / above.
for (const scores of [
  ['4', '4'], ['4.00', '4.00', '4.00'], ['16', '12', '9'], ['64', '48'], ['1.3333333333333333', '1'],
  ['100.00000000000000000001'], ['99.99999999999999999999'], ['3', '4', '5', '6', '7', '8', '9'],
  ['12.00', '9.00', '6.75', '5.0625'], ['0.75', '0.5625', '0.421875'],
]) {
  for (const flags of [[false, false], [true, false], [false, true], [true, true]]) {
    portfolioCases.push({
      family: 'weekend',
      scores,
      stars: scores.map((_, i) => (i % 2 === 0 ? flags[0] : !flags[0])),
      encyclopedia: scores.map((_, i) => (i % 3 === 0 ? flags[1] : !flags[1])),
      seasonStart: pick(['2026-10-19T03:00:00Z', '2026-10-01T03:00:00Z']),
    })
  }
}

const windowProbes = [...BOUNDARIES, '2026-08-21T12:00:00Z', '2026-09-21T03:00:00Z', '2026-12-01T00:00:00Z', '2027-03-15T10:11:12.123456Z',
  ...Array.from({ length: 30 }, randomInstant)]


// Primitive operations for PgNumeric: division and product of varied scales, signs and sizes.
function primitiveDecimal() {
  const integer = Math.floor(random() * 10 ** between(0, 9)).toString()
  const fraction = Array.from({ length: between(0, 20) }, () => between(0, 9)).join('')
  return `${chance(0.3) ? '-' : ''}${integer}${fraction ? `.${fraction}` : ''}`
}
const primitivePairs = (count) => Array.from({ length: count }, () => {
  const right = primitiveDecimal()
  return [primitiveDecimal(), /[1-9]/.test(right) ? right : '1.5']
})
const divisions = primitivePairs(1500)
const products = primitivePairs(1500)

// The SQL functions that the port mirrors; their md5(prosrc) is pinned with the formula version.
const SCORING_FUNCTIONS = ['multiplayer_result_points', 'multiplayer_campaign_result_score', 'multiplayer_v4_result_score',
  'multiplayer_arena_result_score', 'multiplayer_decay_portfolio', 'multiplayer_family_portfolio', 'multiplayer_season_window_at',
  'multiplayer_season_portfolio_rows_for_users', 'multiplayer_season_ranking_rows_for_window', 'multiplayer_arena_ranking_rows_for_window',
  'multiplayer_ranking_totals_for_users_at', 'multiplayer_passport_status', 'weekend_league_ranking', 'multiplayer_competition_ranking',
  'multiplayer_goals_ranking', 'multiplayer_assists_ranking',
  'multiplayer_passport_family',
  'multiplayer_pass_starts_at', 'multiplayer_pass_rules', 'multiplayer_pass_required_families', 'multiplayer_pass_level',
  'multiplayer_pass_level_miles', 'multiplayer_pass_bonus', 'multiplayer_pass_rows_for_users']
const allUsers = [...users, ...tieUsers, ...passUsers]
const utc = (column) => `to_char(${column} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`
const rankingRows = (call) => `(select coalesce(json_agg(json_build_object('rank', x.rank, 'user_id', x.user_id, 'display_name', x.display_name, 'total', x.total, 'rooms_played', x.rooms_played) order by x.rank), '[]'::json) from ${call} x)`
const arr = (values, type) => `array[${values.map(q).join(',')}]::${type}[]`
// Since migration 0244 (the read switch) the ranking RPCs read the standings tables. The fixtures come from their
// legacy SQL bodies (supabase/rollback/legacy_ranking_reads.sql), loaded into mp_legacy inside the
// transaction; before 0244 those are the same bodies as in public.
const legacyReads = legacyReadsSql(readFileSync(LEGACY_READS_PATH, 'utf8'))
const shimmed = new Set(SHIM_P1_FUNCTIONS)
const pinnedShims = SCORING_FUNCTIONS.filter((name) => shimmed.has(name))
const pinnedPublic = SCORING_FUNCTIONS.filter((name) => !shimmed.has(name))
const sql = `
\\set ON_ERROR_STOP 1
begin;
${legacyReads}
insert into auth.users(id) values ${allUsers.map((id) => `(${q(id)})`).join(',')};
insert into public.profiles(id) values ${allUsers.map((id) => `(${q(id)})`).join(',')} on conflict do nothing;
-- The Weekend stamp and e-mail triggers would rewrite the synthetic rows.
set local session_replication_role = replica;
insert into public.weekend_league_events(id, starts_at, ends_at, patron_cutoff_at, points_multiplier) values
${events.map((event) => `(${q(event.id)}, ${q(event.starts_at)}, ${q(event.ends_at)}, ${q(event.ends_at)}, ${q(event.multiplier)})`).join(',\n')};
insert into public.multiplayer_results(id, room_id, room_code, competition, user_id, display_name, is_member, final_rank,
  created_at, engine_version, server_verified, human_count, wins, draws, losses, gf, ga, camp_pts, camp_max_pts,
  camp_assists, top_scorer, top_assister, best_squad, stars, encyclopedia, daily_challenge_key, daily_attempt,
  season_started_at, weekend_event_id, weekend_points_multiplier) values
${results.map((r) => `(${[r.id, r.room_id, r.room_code, r.competition, r.user_id, r.display_name, r.is_member, r.final_rank,
    r.created_at, r.engine_version, r.server_verified, r.human_count, r.wins, r.draws, r.losses, r.gf, r.ga, r.camp_pts,
    r.camp_max_pts, r.camp_assists, r.top_scorer, r.top_assister, r.best_squad, r.stars, r.encyclopedia,
    r.daily_challenge_key, r.daily_attempt, r.season_started_at, r.weekend_event_id, r.weekend_points_multiplier].map(q).join(',')})`).join(',\n')};
insert into public.multiplayer_result_season_moves(result_id, original_season_started_at, moved_season_started_at) values
${moves.map((move) => `(${q(move.result_id)}, ${q(move.original)}, ${q(move.moved)})`).join(',\n')};
insert into public.multiplayer_daily_attempts(challenge_key, challenge_date, user_id, room_id, attempt_number, consumed_at) values
${uniqueAttempts.map((a) => `(${q(a.challenge_key)}, ${q(a.challenge_key.slice(12))}, ${q(a.user_id)}, ${q(a.room_id)}, ${a.attempt_number}, ${q(a.consumed_at)})`).join(',\n')};
-- The generation clock: the 'day' rows go on today (Sao Paulo) and on a sibling day of the same
-- ISO week (yesterday, or tomorrow on a Monday).
create temporary table fixture_clock on commit drop as
select now() as now_at, d.today_sp,
  case when extract(isodow from d.today_sp) = 1 then d.today_sp + 1 else d.today_sp - 1 end as sibling_sp
from (select (now() at time zone 'America/Sao_Paulo')::date as today_sp) d;
update public.multiplayer_results r
set created_at = ((case v.day when 'today' then c.today_sp else c.sibling_sp end) + v.at::time) at time zone 'America/Sao_Paulo',
  season_started_at = ((case v.day when 'today' then c.today_sp else c.sibling_sp end) + v.at::time) at time zone 'America/Sao_Paulo'
from (values ${clockRooms.map((row) => `(${q(row.room_id)}::uuid, ${q(row.day)}, ${q(row.at)})`).join(', ')}) as v(room_id, day, at)
cross join fixture_clock c
where r.room_id = v.room_id;
set local session_replication_role = origin;

create function pg_temp.fixture_passport(p_user uuid) returns json language plpgsql as $fx$
declare v json;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  select json_agg(row_to_json(p)) into v from mp_legacy.multiplayer_passport_status() p;
  return json_build_object('season_key', (select season_key from public.multiplayer_current_season_window()),
    'season_start', (select to_char(season_start at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') from public.multiplayer_current_season_window()),
    'season_end', (select to_char(season_end at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') from public.multiplayer_current_season_window()),
    'rows', v);
end;
$fx$;

create temporary table fixture_windows on commit drop as
select distinct w.season_start, w.season_end, w.season_key, w.season_number
from (select coalesce(season_started_at, created_at) as at from public.multiplayer_results where room_code like 'FX%') s
cross join lateral public.multiplayer_season_window_at(s.at) w;

select 'JSON:' || json_build_object(
  'results', (select json_agg(row_to_json(r) order by r.id) from (
    select id, room_id, user_id, competition, display_name, is_member, final_rank, points, engine_version, server_verified,
      human_count, wins, draws, losses, gf, ga, camp_pts, camp_max_pts, camp_assists, top_scorer, top_assister, best_squad,
      stars, encyclopedia, daily_challenge_key, daily_attempt, weekend_event_id, weekend_points_multiplier::text,
      to_char(created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as created_at,
      to_char(season_started_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as season_started_at,
      (select to_char(m.original_season_started_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
         from public.multiplayer_result_season_moves m where m.result_id = r0.id) as original_season_started_at
    from public.multiplayer_results r0 where room_code like 'FX%') r),
  'resultScores', (select json_agg(json_build_object('id', s.id, 'human_rank', s.human_rank,
      'v4', public.multiplayer_v4_result_score(s.human_rank, s.human_count, s.final_rank, s.wins, s.draws, s.losses, s.gf, s.ga, s.camp_pts, s.camp_max_pts, s.top_scorer, s.top_assister, s.best_squad)::text,
      'arena', public.multiplayer_arena_result_score(s.human_rank, s.human_count, s.final_rank, s.wins, s.draws, s.losses, s.gf, s.ga, s.camp_pts, s.camp_max_pts, s.top_scorer, s.top_assister, s.best_squad)::text,
      'raw', (public.multiplayer_v4_result_score(s.human_rank, s.human_count, s.final_rank, s.wins, s.draws, s.losses, s.gf, s.ga, s.camp_pts, s.camp_max_pts, s.top_scorer, s.top_assister, s.best_squad) * s.weekend_points_multiplier)::text) order by s.id)
    from (select r.*, rank() over (partition by r.room_id order by r.final_rank)::integer as human_rank
      from public.multiplayer_results r where room_code like 'FX%' and r.server_verified and r.engine_version >= 2 and r.human_count >= 4) s),
  'windows', (select json_agg(json_build_object('probe', p.at, 'start', to_char(w.season_start at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
      'end', to_char(w.season_end at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'), 'key', w.season_key, 'number', w.season_number))
    from unnest(${arr(windowProbes, 'text')}) as p(at) cross join lateral public.multiplayer_season_window_at(p.at::timestamptz) w),
  'seasonRows', (select json_agg(json_build_object('season_key', fw.season_key,
      'start', to_char(fw.season_start at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
      'end', to_char(fw.season_end at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
      'rows', (select coalesce(json_agg(row_to_json(x) order by x.user_id), '[]'::json) from public.multiplayer_season_portfolio_rows_for_users(fw.season_start, fw.season_end, fw.season_key, null) x),
      'ranked', (select coalesce(json_agg(json_build_object('rank', x.rank, 'user_id', x.user_id) order by x.rank), '[]'::json) from public.multiplayer_season_ranking_rows_for_window(fw.season_start, fw.season_end, fw.season_key) x),
      'arena', (select coalesce(json_agg(row_to_json(x) order by x.rank), '[]'::json) from public.multiplayer_arena_ranking_rows_for_window(fw.season_start, fw.season_end) x)
    ) order by fw.season_start) from fixture_windows fw),
  'passRows', (select json_agg(json_build_object('season_key', fw.season_key,
      'start', to_char(fw.season_start at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
      'end', to_char(fw.season_end at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
      'rows', (select coalesce(json_agg(row_to_json(x) order by x.user_id), '[]'::json) from public.multiplayer_pass_rows_for_users(fw.season_start, fw.season_end, null) x)
    ) order by fw.season_start) from fixture_windows fw),
  'pass', json_build_object(
    'starts_at', (select to_char(public.multiplayer_pass_starts_at() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')),
    'rules', (select row_to_json(x) from public.multiplayer_pass_rules() x),
    'required', (select to_json(public.multiplayer_pass_required_families(public.multiplayer_pass_starts_at()))),
    'levels', (select json_agg(json_build_array(g.miles, public.multiplayer_pass_level(g.miles::bigint), public.multiplayer_pass_bonus(public.multiplayer_pass_level(g.miles::bigint))::text) order by g.miles)
      from generate_series(0, 1400) as g(miles)),
    'levelMiles', (select json_agg(public.multiplayer_pass_level_miles(g.level) order by g.level) from generate_series(-1, 31) as g(level)),
    -- The levels of the Passport above 30 (0265): every level start and the mile before it.
    'progressLevels', (select json_agg(json_build_array(g.miles, public.multiplayer_pass_progress_level(g.miles::bigint)) order by g.miles)
      from generate_series(0, 9000) as g(miles) where g.miles % 20 in (0, 19)),
    'progressLevelMiles', (select json_agg(public.multiplayer_pass_progress_level_miles(g.level) order by g.level) from generate_series(-1, 61) as g(level))),
  'totalsAt', (select json_agg(json_build_object('at', p.at, 'rows', (select json_agg(row_to_json(t) order by t.user_id)
      from public.multiplayer_ranking_totals_for_users_at(${arr(users.slice(0, 12), 'uuid')}, p.at::timestamptz) t)))
    from unnest(array['2026-10-25T12:00:00Z', '2026-09-10T12:00:00Z', '2026-08-25T12:00:00Z']) as p(at)),
  'weekend', (select json_agg(json_build_object('event_id', e.id, 'starts_at', to_char(e.starts_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
      'ends_at', to_char(e.ends_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
      'rows', (select coalesce(json_agg(row_to_json(x) order by x.rank), '[]'::json) from mp_legacy.weekend_league_ranking(e.id) x)) order by e.id)
    from public.weekend_league_events e where e.id like 'fixture-%'),
  'competition', (select json_agg(json_build_object('competition', c.family,
      'rows', (select coalesce(json_agg(json_build_object('rank', x.rank, 'user_id', x.user_id, 'display_name', x.display_name, 'total', x.total, 'rooms_played', x.rooms_played) order by x.rank), '[]'::json)
        from mp_legacy.multiplayer_competition_ranking(c.family, 'all', 100, null, 0) x)))
    from unnest(${arr(FAMILIES, 'text')}) as c(family)),
  'goals', (select coalesce(json_agg(json_build_object('rank', x.rank, 'user_id', x.user_id, 'display_name', x.display_name, 'total', x.total, 'rooms_played', x.rooms_played) order by x.rank), '[]'::json)
    from mp_legacy.multiplayer_goals_ranking('all', 100, null, 0) x),
  'assists', (select coalesce(json_agg(json_build_object('rank', x.rank, 'user_id', x.user_id, 'display_name', x.display_name, 'total', x.total, 'rooms_played', x.rooms_played) order by x.rank), '[]'::json)
    from mp_legacy.multiplayer_assists_ranking('all', 100, null, 0) x),
  'passport', (select json_agg(json_build_object('user_id', u.id, 'rows', pg_temp.fixture_passport(u.id)) order by u.id)
    from unnest(${arr([...users.slice(0, 16), ...tieUsers.slice(0, 5)], 'uuid')}) as u(id)),
  'clock', (select json_build_object('now', ${utc('c.now_at')}, 'today_sp', c.today_sp::text,
      'week_start_sp', date_trunc('week', c.now_at at time zone 'America/Sao_Paulo')::date::text,
      'month_start_sp', date_trunc('month', c.now_at at time zone 'America/Sao_Paulo')::date::text) from fixture_clock c),
  'competitionPeriods', (select json_agg(json_build_object('competition', c.family, 'period', p.period,
      'rows', ${rankingRows('mp_legacy.multiplayer_competition_ranking(c.family, p.period, 100, null, 0)')}) order by c.family, p.period)
    from unnest(${arr(FAMILIES, 'text')}) as c(family) cross join unnest(array['day', 'week', 'month']) as p(period)),
  'statPeriods', (select json_agg(json_build_object('period', p.period,
      'goals', ${rankingRows('mp_legacy.multiplayer_goals_ranking(p.period, 100, null, 0)')},
      'assists', ${rankingRows('mp_legacy.multiplayer_assists_ranking(p.period, 100, null, 0)')}) order by p.period)
    from unnest(array['day', 'week', 'month']) as p(period)),
  'attempts', (select coalesce(json_agg(json_build_array(a.user_id, ${utc('a.consumed_at')}) order by a.user_id, a.consumed_at, a.attempt_number), '[]'::json)
    from public.multiplayer_daily_attempts a),
  'formula', (select json_build_object('functions', json_object_agg(f.signature, f.hash order by f.signature),
      'hash', md5(string_agg(f.signature || ':' || f.hash, E'\\n' order by f.signature)))
    from (select replace(p.oid::regprocedure::text, 'mp_legacy.', '') as signature, md5(p.prosrc) as hash
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where (n.nspname = 'public' and p.proname = any(${arr(pinnedPublic, 'text')}))
        or (n.nspname = 'mp_legacy' and p.proname = any(${arr(pinnedShims, 'text')}))) f),
  'primitives', json_build_object(
    'divisions', (select json_agg(json_build_array(e->>0, e->>1, ((e->>0)::numeric / (e->>1)::numeric)::text) order by o)
      from json_array_elements(${q(JSON.stringify(divisions))}::json) with ordinality as t(e, o)),
    'products', (select json_agg(json_build_array(e->>0, e->>1, ((e->>0)::numeric * (e->>1)::numeric)::text) order by o)
      from json_array_elements(${q(JSON.stringify(products))}::json) with ordinality as t(e, o)),
    'power075', (select json_agg(power(0.75::numeric, g.n::numeric)::text order by g.n) from generate_series(0, 3000) as g(n)),
    'power05', (select json_agg(power(0.5::numeric, g.n::numeric)::text order by g.n) from generate_series(0, 200) as g(n))),
  'portfolios', (select json_agg(json_build_object('input', c.input,
      'decay', (select json_build_object('contribution_points', d.contribution_points::text, 'normal_completed', d.normal_completed,
          'encyclopedia_completed', d.encyclopedia_completed, 'stars_completed', d.stars_completed) from public.multiplayer_decay_portfolio(
          (select coalesce(array_agg(x::numeric order by o), '{}') from json_array_elements_text(c.input->'scores') with ordinality as t(x, o)),
          (select coalesce(array_agg(x::boolean order by o), '{}') from json_array_elements_text(c.input->'stars') with ordinality as t(x, o)),
          (select coalesce(array_agg(x::boolean order by o), '{}') from json_array_elements_text(c.input->'encyclopedia') with ordinality as t(x, o))) d),
      'family', (select json_build_object('contribution_points', f.contribution_points::text, 'normal_completed', f.normal_completed,
          'encyclopedia_completed', f.encyclopedia_completed, 'stars_completed', f.stars_completed) from public.multiplayer_family_portfolio(c.input->>'family',
          (select coalesce(array_agg(x::numeric order by o), '{}') from json_array_elements_text(c.input->'scores') with ordinality as t(x, o)),
          (select coalesce(array_agg(x::boolean order by o), '{}') from json_array_elements_text(c.input->'stars') with ordinality as t(x, o)),
          (select coalesce(array_agg(x::boolean order by o), '{}') from json_array_elements_text(c.input->'encyclopedia') with ordinality as t(x, o)),
          (c.input->>'seasonStart')::timestamptz) f)) order by c.ordinality)
    from json_array_elements(${q(JSON.stringify(portfolioCases))}::json) with ordinality as c(input, ordinality))
)::text;
rollback;
`

const run = spawnSync('docker', ['exec', '-i', container, 'psql', '--username=postgres', '--dbname=postgres', '--no-psqlrc', '-At'], {
  input: sql,
  maxBuffer: 256 * 1024 * 1024,
  encoding: 'utf8',
})
if (run.status !== 0) {
  console.error(run.stderr)
  throw new Error('The fixture SQL failed. Is the db:verify container running (verify-migrations --keep)?')
}
const output = run.stdout
const line = output.split('\n').find((row) => row.startsWith('JSON:'))
if (!line) {
  console.error(output.slice(0, 4000))
  throw new Error('The fixture query returned no JSON.')
}
const golden = JSON.parse(line.slice(5))
golden.generatedFrom = 'scripts/mp-refactor/generate-scoring-fixtures.mjs'
// Store the result rows as columns + value arrays; the test rebuilds the objects.
const columns = Object.keys(golden.results[0])
golden.results = { columns, rows: golden.results.map((row) => columns.map((column) => row[column])) }
golden.resultScores = golden.resultScores.map((row) => [row.id, row.human_rank, row.v4, row.arena, row.raw])
mkdirSync(resolve(outPath, '..'), { recursive: true })
writeFileSync(outPath, `${JSON.stringify(golden)}\n`)
console.log(`Wrote ${outPath}: ${golden.results.rows.length} results, ${golden.seasonRows.length} season windows, ${golden.portfolios.length} portfolio cases.`)
