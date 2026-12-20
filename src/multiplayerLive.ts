import { FORMATIONS } from './engine/formations'
import { mulberry32, shuffle } from './engine/rng'
import { doubleRoundRobin, libertadoresGroupFixtures, singleRoundRobin, type Fixture } from './engine/schedule'
import {
  FIFA_2026_KNOCKOUT_WINNER_ORDER,
  FIFA_2026_ROUND_OF_32_SLOTS,
  FIFA_2026_THIRD_TARGETS,
  FIFA_2026_THIRD_PLACE_ASSIGNMENTS,
  type Fifa2026ThirdTarget,
} from './fifa2026'
import {
  EURO_GROUP_IDS,
  compareEuroThirdPlaceRows,
  euroRoundOf16Pairings,
  type EuroGroupId,
  type EuroRankedGroup,
} from './euro'
import {
  applyResult,
  combineMods,
  formationMods,
  pickAssist,
  pickScorers,
  simExtraTime,
  simMatch,
  sortTable,
  STYLE_MODS,
  type TableRow,
  type XIEntry,
} from './engine/sim'
import { bracketSlots, CUP_ELITE, CUP_MID, CUP_PHASE1, decideTwoLegScores, regularPhaseSchedule, regularPhaseSeedOrder, runShootoutWithXI } from './engine/season'
import { leagueProfile, regularPhaseShape, type RegularPhaseFormat } from './engine/leagues'
import { simulatePenaltyIncidents } from './engine/penalties'
import { simulateOwnGoalEvents } from './engine/ownGoals'
import { ratingsFromXI, type TeamInfo } from './engine/team'
import {
  MULTIPLAYER_ASSIST_ROWS_MAX,
  MULTIPLAYER_SCORER_ROWS_MAX,
  isLeagueKnockoutMultiplayerCompetition,
  isRoundRobinMultiplayerCompetition,
  isWorldCupMultiplayerCompetition,
  multiplayerCompetitionConfig,
  multiplayerPlayerFormationId,
  sortMultiplayerAssistRows,
  sortMultiplayerScorerRows,
} from './multiplayer'
import { WEEKEND_FORMAT_ROUNDS, weekendRoomFormat, type WeekendFormat } from './weekendRotation'
import type {
  MultiplayerAssistRow,
  MultiplayerBracketFixture,
  MultiplayerBracketRound,
  MultiplayerGroupState,
  MultiplayerGoalEvent,
  MultiplayerLiveFixture,
  MultiplayerPenaltyKick,
  MultiplayerLiveSpeed,
  MultiplayerLiveState,
  MultiplayerPlayer,
  MultiplayerRoom,
  MultiplayerScorerRow,
  MultiplayerTableRow,
} from './multiplayer'

const WORLD_CUP_GROUP_COUNT = 12
const WORLD_CUP_GROUP_SIZE = 4
const WORLD_CUP_GROUP_ROUNDS = 3
const EURO_FIELD_SIZE = 24
const EURO_GROUP_COUNT = 6
const EURO_GROUP_SIZE = 4
const EURO_GROUP_ROUNDS = 3
const COPA_AMERICA_FIELD_SIZE = 16
const COPA_AMERICA_GROUP_COUNT = 4
const COPA_AMERICA_GROUP_SIZE = 4
const COPA_AMERICA_GROUP_ROUNDS = 3
const CLUB_WORLD_CUP_FIELD_SIZE = 32
const CLUB_WORLD_CUP_GROUP_COUNT = 8
const CLUB_WORLD_CUP_GROUP_SIZE = 4
const CLUB_WORLD_CUP_GROUP_ROUNDS = 3
const LIBERTADORES_FIELD_SIZE = 32
const LIBERTADORES_GROUP_COUNT = 8
const LIBERTADORES_GROUP_SIZE = 4
const LIBERTADORES_GROUP_ROUNDS = 6
// A 16-seat Weekend League room plays the Libertadores group stage with 4 groups of 4. The top 2
// of each group play two-legged quarterfinals, semifinals and final. A 32-seat room is a knockout.
const WEEKEND_GROUPS_FIELD_SIZE = 16
const CHAMPIONS_FIELD_SIZE = 36
const CHAMPIONS_LEAGUE_PHASE_ROUNDS = 8
const COPA_DO_BRASIL_FIELD_SIZE = CUP_PHASE1 + CUP_MID * 3 + CUP_ELITE
const PENALTY_KICK_BROADCAST_MINUTES = 4
const GOAL_HOLD_MS = 1300
const PENALTY_INCIDENT_HOLD_MS = 1100
const EXTRA_TIME_HOLD_MS = 1200
const SHOOTOUT_KICK_HOLD_MS = 900

function isXI(v: unknown): v is XIEntry[] {
  return Array.isArray(v) && v.length >= 11 && v.every((p) =>
    p && typeof p === 'object' &&
    typeof (p as XIEntry).name === 'string' &&
    typeof (p as XIEntry).overall === 'number' &&
    typeof (p as XIEntry).pos === 'string')
}

function confirmedPlayers(players: MultiplayerPlayer[]): MultiplayerPlayer[] {
  return players
    .filter((p) => p.draft_status === 'confirmed' && isXI(p.xi))
    .sort((a, b) => a.slot_number - b.slot_number)
}

function teamFromPlayer(player: MultiplayerPlayer, formationId: string): TeamInfo {
  const formation = FORMATIONS.find((f) => f.id === formationId) ?? FORMATIONS[0]
  return {
    id: player.id,
    name: player.display_name,
    shortName: `#${player.slot_number}`,
    colors: { primary: '#19713a', secondary: '#f0b313' },
    ratings: ratingsFromXI(player.xi ?? []),
    mods: combineMods(STYLE_MODS.balanced, formationMods(formation)),
    form: 0,
    isUser: false,
  }
}

function byPlayerId(players: MultiplayerPlayer[]): Map<string, MultiplayerPlayer> {
  return new Map(players.map((player) => [player.id, player]))
}

function pairAdjacent(players: MultiplayerPlayer[]): [MultiplayerPlayer, MultiplayerPlayer][] {
  const pairs: [MultiplayerPlayer, MultiplayerPlayer][] = []
  for (let i = 0; i + 1 < players.length; i += 2) pairs.push([players[i], players[i + 1]])
  return pairs
}

function pairBestAgainstWorst(players: MultiplayerPlayer[]): [MultiplayerPlayer, MultiplayerPlayer][] {
  const pairs: [MultiplayerPlayer, MultiplayerPlayer][] = []
  for (let i = 0; i < players.length / 2; i++) pairs.push([players[i], players[players.length - 1 - i]])
  return pairs
}

function singleRoundRobinPairings(room: MultiplayerRoom, players: MultiplayerPlayer[]): [MultiplayerPlayer, MultiplayerPlayer][] {
  const schedule = singleRoundRobin(players.length)
  const roundIndex = Math.min(schedule.length - 1, Math.max(0, room.current_round))
  return schedule[roundIndex].map((f) => [players[f.home], players[f.away]])
}

function roundRobinPairings(room: MultiplayerRoom, players: MultiplayerPlayer[]): [MultiplayerPlayer, MultiplayerPlayer][] {
  const schedule = doubleRoundRobin(players.length)
  const roundIndex = Math.min(schedule.length - 1, Math.max(0, room.current_round))
  return schedule[roundIndex].map((f) => [players[f.home], players[f.away]])
}

function emptyMultiplayerRows(playerIds: string[]): MultiplayerTableRow[] {
  return playerIds.map((playerId) => ({ playerId, played: 0, w: 0, d: 0, l: 0, gf: 0, ga: 0, pts: 0 }))
}

function rowsToTable(playerIds: string[], rows?: MultiplayerTableRow[]): TableRow[] {
  const byId = new Map((rows ?? []).map((row) => [row.playerId, row]))
  return playerIds.map((playerId, team) => {
    const row = byId.get(playerId)
    return {
      team,
      pts: Math.max(0, row?.pts ?? 0),
      w: Math.max(0, row?.w ?? 0),
      d: Math.max(0, row?.d ?? 0),
      l: Math.max(0, row?.l ?? 0),
      gf: Math.max(0, row?.gf ?? 0),
      ga: Math.max(0, row?.ga ?? 0),
    }
  })
}

function tableToRows(
  playerIds: string[],
  table: TableRow[],
  league?: MultiplayerRoom['league'],
  engineVersion?: number,
): MultiplayerTableRow[] {
  return sortTable(table, league, engineVersion).map((row) => ({
    playerId: playerIds[row.team],
    played: row.w + row.d + row.l,
    w: row.w,
    d: row.d,
    l: row.l,
    gf: row.gf,
    ga: row.ga,
    pts: row.pts,
  }))
}

export function sortMultiplayerTableRows(
  rows: MultiplayerTableRow[],
  playerIds: string[],
  league?: MultiplayerRoom['league'],
  engineVersion?: number,
): MultiplayerTableRow[] {
  return tableToRows(playerIds, rowsToTable(playerIds, rows), league, engineVersion)
}

function applyFixtureRows(
  playerIds: string[],
  rows: MultiplayerTableRow[] | undefined,
  fixture: MultiplayerLiveFixture,
  league?: MultiplayerRoom['league'],
  engineVersion?: number,
): MultiplayerTableRow[] {
  const home = playerIds.indexOf(fixture.homePlayerId)
  const away = playerIds.indexOf(fixture.awayPlayerId)
  if (home < 0 || away < 0) return rows ?? emptyMultiplayerRows(playerIds)
  const table = rowsToTable(playerIds, rows)
  applyResult(table, home, away, { homeGoals: fixture.homeGoals, awayGoals: fixture.awayGoals })
  return tableToRows(playerIds, table, league, engineVersion)
}

function buildCompetitionGroups(
  room: MultiplayerRoom,
  participants: MultiplayerPlayer[],
  groupCount: number,
  groupSize: number,
): MultiplayerGroupState[] {
  const participantIds = new Set(participants.map((player) => player.id))
  const previous = room.live_state?.groups
  if (
    previous?.length === groupCount &&
    previous.every((group) =>
      group.playerIds.length === groupSize &&
      group.playerIds.every((id) => participantIds.has(id)),
    )
  ) {
    return previous.map((group, index) => ({
      id: group.id || String.fromCharCode(65 + index),
      playerIds: [...group.playerIds],
      table: group.table?.length ? [...group.table] : emptyMultiplayerRows(group.playerIds),
    }))
  }

  const buckets: string[][] = Array.from({ length: groupCount }, () => [])
  const humans = participants
    .filter((player) => !player.is_cpu)
    .sort((a, b) => a.slot_number - b.slot_number || a.id.localeCompare(b.id))
  const cpus = participants
    .filter((player) => player.is_cpu)
    .sort((a, b) => a.slot_number - b.slot_number || a.id.localeCompare(b.id))
  humans.forEach((player, index) => {
    buckets[index % groupCount].push(player.id)
  })
  let cpuIndex = 0
  for (let row = 0; row < groupSize; row++) {
    for (const bucket of buckets) {
      if (bucket.length > row || cpuIndex >= cpus.length) continue
      bucket.push(cpus[cpuIndex].id)
      cpuIndex++
    }
  }
  for (const bucket of buckets) {
    while (bucket.length < groupSize) {
      const fallback = participants.find((player) => !bucket.includes(player.id))
      if (!fallback) break
      bucket.push(fallback.id)
    }
  }
  return buckets.map((playerIds, index) => ({
    id: String.fromCharCode(65 + index),
    playerIds: playerIds.slice(0, groupSize),
    table: emptyMultiplayerRows(playerIds.slice(0, groupSize)),
  }))
}

function buildWorldCupGroups(room: MultiplayerRoom, participants: MultiplayerPlayer[]): MultiplayerGroupState[] {
  return buildCompetitionGroups(room, participants, WORLD_CUP_GROUP_COUNT, WORLD_CUP_GROUP_SIZE)
}

function buildEuroGroups(room: MultiplayerRoom, participants: MultiplayerPlayer[]): MultiplayerGroupState[] {
  return buildCompetitionGroups(room, participants, EURO_GROUP_COUNT, EURO_GROUP_SIZE)
}

function buildCopaAmericaGroups(room: MultiplayerRoom, participants: MultiplayerPlayer[]): MultiplayerGroupState[] {
  return buildCompetitionGroups(room, participants, COPA_AMERICA_GROUP_COUNT, COPA_AMERICA_GROUP_SIZE)
}

function buildClubWorldCupGroups(room: MultiplayerRoom, participants: MultiplayerPlayer[]): MultiplayerGroupState[] {
  return buildCompetitionGroups(room, participants, CLUB_WORLD_CUP_GROUP_COUNT, CLUB_WORLD_CUP_GROUP_SIZE)
}

// The 16-seat Weekend room of 0162: two-legged groups and knockouts. A rotation room (it stores a
// drawn format in settings) plays that format instead, so it is not a group room here.
export function isWeekendGroupsRoom(room: Pick<MultiplayerRoom, 'competition' | 'capacity' | 'settings'>): boolean {
  return room.competition === 'weekend' && Number(room.capacity) === WEEKEND_GROUPS_FIELD_SIZE && !weekendRoomFormat(room)
}

function isWeekendKnockoutRoom(room: Pick<MultiplayerRoom, 'competition' | 'capacity' | 'settings'>): boolean {
  return room.competition === 'weekend' && !isWeekendGroupsRoom(room) && !weekendRoomFormat(room)
}

// The Copa Sudamericana plays the Libertadores group stage (8 groups of 4, home and away).
function playsLibertadoresFormat(room: Pick<MultiplayerRoom, 'competition' | 'capacity' | 'settings'>): boolean {
  return room.competition === 'libertadores' || room.competition === 'sudamericana' || isWeekendGroupsRoom(room)
}

function libertadoresFieldSize(room: Pick<MultiplayerRoom, 'competition' | 'capacity' | 'settings'>): number {
  return isWeekendGroupsRoom(room) ? WEEKEND_GROUPS_FIELD_SIZE : LIBERTADORES_FIELD_SIZE
}

function buildLibertadoresGroups(room: MultiplayerRoom, participants: MultiplayerPlayer[]): MultiplayerGroupState[] {
  const groupCount = isWeekendGroupsRoom(room) ? WEEKEND_GROUPS_FIELD_SIZE / LIBERTADORES_GROUP_SIZE : LIBERTADORES_GROUP_COUNT
  return buildCompetitionGroups(room, participants, groupCount, LIBERTADORES_GROUP_SIZE)
}

function groupStageFixtures(
  room: MultiplayerRoom,
  groups: MultiplayerGroupState[],
  playersById: Map<string, MultiplayerPlayer>,
  roundNumber: number,
  schedule: Fixture[][],
): MultiplayerLiveFixture[] {
  const roundIndex = Math.min(schedule.length - 1, Math.max(0, room.current_round))
  const localRound = schedule[roundIndex]
  const fixtures: MultiplayerLiveFixture[] = []
  for (const group of groups) {
    for (const local of localRound) {
      const home = playersById.get(group.playerIds[local.home])
      const away = playersById.get(group.playerIds[local.away])
      if (!home || !away) continue
      fixtures.push(fixtureFor(room, roundNumber, [home, away], fixtures.length, { groupId: group.id }))
    }
  }
  return fixtures
}

function applyGroupStageFixtures(groups: MultiplayerGroupState[], fixtures: MultiplayerLiveFixture[]): MultiplayerGroupState[] {
  return groups.map((group) => {
    let table = group.table?.length ? group.table : emptyMultiplayerRows(group.playerIds)
    for (const fixture of fixtures.filter((f) => f.groupId === group.id)) {
      table = applyFixtureRows(group.playerIds, table, fixture)
    }
    return { ...group, table }
  })
}

function sortedGroupRows(group: MultiplayerGroupState): MultiplayerTableRow[] {
  return sortMultiplayerTableRows(group.table, group.playerIds)
}

function fallbackWorldCupQualifiers(groups: MultiplayerGroupState[], thirds: { groupId: string; player: MultiplayerPlayer; row: MultiplayerTableRow }[]): string[] {
  const qualifiers: string[] = []
  for (const group of groups) {
    for (const row of sortedGroupRows(group).slice(0, 2)) qualifiers.push(row.playerId)
  }
  qualifiers.push(...thirds.slice(0, 8).map(({ player }) => player.id))
  return qualifiers
}

function worldCupQualifiers(_room: MultiplayerRoom, groups: MultiplayerGroupState[], playersById: Map<string, MultiplayerPlayer>): string[] {
  const rankedByGroup = new Map<string, MultiplayerTableRow[]>()
  const thirds: { groupId: string; player: MultiplayerPlayer; row: MultiplayerTableRow }[] = []
  for (const group of groups) {
    const sorted = sortedGroupRows(group)
    rankedByGroup.set(group.id, sorted)
    const third = sorted[2]
    const player = third ? playersById.get(third.playerId) : null
    if (third && player) thirds.push({ groupId: group.id, player, row: third })
  }
  thirds.sort((a, b) =>
    b.row.pts - a.row.pts ||
    (b.row.gf - b.row.ga) - (a.row.gf - a.row.ga) ||
    b.row.gf - a.row.gf ||
    a.player.slot_number - b.player.slot_number,
  )
  const thirdByGroup = new Map(thirds.slice(0, 8).map(({ groupId, player }) => [groupId, player.id]))
  const thirdGroupsKey = Array.from(thirdByGroup.keys()).sort().join('')
  const assignment = FIFA_2026_THIRD_PLACE_ASSIGNMENTS.get(thirdGroupsKey)
  if (!assignment) return fallbackWorldCupQualifiers(groups, thirds)
  const thirdTargetToGroup = new Map<Fifa2026ThirdTarget, string>()
  for (let i = 0; i < assignment.length; i++) {
    thirdTargetToGroup.set(FIFA_2026_THIRD_TARGETS[i], assignment[i])
  }

  const ids: string[] = []
  for (const slot of FIFA_2026_ROUND_OF_32_SLOTS) {
    const home = rankedByGroup.get(slot.homeGroup)?.[slot.homeRank - 1]?.playerId
    const away = 'awayThirdTarget' in slot
      ? thirdByGroup.get(thirdTargetToGroup.get(slot.awayThirdTarget) ?? '')
      : rankedByGroup.get(slot.awayGroup)?.[slot.awayRank - 1]?.playerId
    if (!home || !away) return fallbackWorldCupQualifiers(groups, thirds)
    ids.push(home, away)
  }
  return ids
}

function libertadoresQualifiers(groups: MultiplayerGroupState[]): string[] {
  const ranked = groups.map(sortedGroupRows)
  const winners = ranked.map((rows) => rows[0]?.playerId).filter((id): id is string => !!id)
  const runnersUp = ranked.map((rows) => rows[1]?.playerId).filter((id): id is string => !!id)
  if (winners.length !== groups.length || runnersUp.length !== groups.length) return []
  const ids: string[] = []
  for (let i = 0; i < winners.length; i++) ids.push(winners[i], runnersUp[runnersUp.length - 1 - i])
  return ids
}

// Copa Sudamericana (same draw as the solo engine, src/engine/season.ts): the 24 clubs that go on,
// as [8 group winners, 8 runners-up, 8 thirds], each block in group order. The group winners wait in
// the round of 16; the runner-up of group k meets the third of group k+1 in the play-off (the
// runner-up hosts the second leg); the winner of group k meets the winner of play-off k+4.
function sudamericanaQualifiers(groups: MultiplayerGroupState[]): string[] {
  if (groups.length !== LIBERTADORES_GROUP_COUNT) return []
  const ranked = groups.map(sortedGroupRows)
  const ids = [0, 1, 2].flatMap((place) => ranked.map((rows) => rows[place]?.playerId))
  return ids.every((id): id is string => !!id) ? ids : []
}

function sudamericanaPlayoffFieldIds(qualifiers: string[]): string[] {
  const n = LIBERTADORES_GROUP_COUNT
  return Array.from({ length: n }, (_, k) => [qualifiers[n + k], qualifiers[2 * n + ((k + 1) % n)]]).flat()
}

function sudamericanaRoundOf16Ids(qualifiers: string[], playoffWinners: string[]): string[] {
  const n = LIBERTADORES_GROUP_COUNT
  if (playoffWinners.length !== n) return []
  return Array.from({ length: n }, (_, k) => [qualifiers[k], playoffWinners[(k + n / 2) % n]]).flat()
}

// The Champions and the Sudamericana open the knockout with a play-off: 24 clubs go on, 8 wait.
function playoffKnockoutField(room: Pick<MultiplayerRoom, 'competition'>, advancingCount: number): boolean {
  return (room.competition === 'champions' || room.competition === 'sudamericana') && advancingCount === 24
}

function knockoutPlayoffFieldIds(room: Pick<MultiplayerRoom, 'competition'>, qualifiers: string[]): string[] {
  return room.competition === 'sudamericana' ? sudamericanaPlayoffFieldIds(qualifiers) : championsPlayoffFieldIds(qualifiers)
}

function knockoutRoundOf16Ids(room: Pick<MultiplayerRoom, 'competition'>, qualifiers: string[], playoffWinners: string[]): string[] {
  return room.competition === 'sudamericana'
    ? sudamericanaRoundOf16Ids(qualifiers, playoffWinners)
    : championsRoundOf16Ids(qualifiers, playoffWinners)
}

function euroQualifiers(groups: MultiplayerGroupState[]): string[] {
  if (groups.length !== EURO_GROUP_COUNT) return []
  const rankedGroups = {} as Record<EuroGroupId, EuroRankedGroup<string>>
  const thirds: { groupId: EuroGroupId; row: MultiplayerTableRow; stableOrder: number }[] = []
  for (const [groupIndex, group] of groups.entries()) {
    const groupId = EURO_GROUP_IDS[groupIndex]
    if (!groupId) return []
    const sorted = sortedGroupRows(group)
    const winner = sorted[0]?.playerId
    const runnerUp = sorted[1]?.playerId
    const third = sorted[2]
    if (!winner || !runnerUp || !third) return []
    rankedGroups[groupId] = { winner, runnerUp, third: third.playerId }
    thirds.push({ groupId, row: third, stableOrder: groupIndex })
  }
  thirds.sort((a, b) => compareEuroThirdPlaceRows(
    { ...a.row, stableOrder: a.stableOrder },
    { ...b.row, stableOrder: b.stableOrder },
  ))
  const pairings = euroRoundOf16Pairings(rankedGroups, thirds.slice(0, 4).map(({ groupId }) => groupId))
  return pairings.flatMap(([home, away]) => [home, away])
}

function pairedGroupQualifiers(groups: MultiplayerGroupState[], groupCount: number): string[] {
  if (groups.length !== groupCount || groupCount % 2 !== 0) return []
  const ranked = groups.map(sortedGroupRows)
  const qualifiers: string[] = []
  for (let index = 0; index < groupCount; index += 2) {
    const firstGroup = ranked[index]
    const secondGroup = ranked[index + 1]
    const firstWinner = firstGroup?.[0]?.playerId
    const firstRunnerUp = firstGroup?.[1]?.playerId
    const secondWinner = secondGroup?.[0]?.playerId
    const secondRunnerUp = secondGroup?.[1]?.playerId
    if (!firstWinner || !firstRunnerUp || !secondWinner || !secondRunnerUp) return []
    qualifiers.push(firstWinner, secondRunnerUp, secondWinner, firstRunnerUp)
  }
  return new Set(qualifiers).size === groupCount * 2 ? qualifiers : []
}

function singleLegKnockoutPlayers(room: MultiplayerRoom, playersById: Map<string, MultiplayerPlayer>): MultiplayerPlayer[] {
  const ids = room.live_state?.advancingPlayerIds ?? []
  return ids.map((id) => playersById.get(id)).filter((player): player is MultiplayerPlayer => !!player)
}

export function worldCupKnockoutLabel(fieldSize: number): string {
  if (fieldSize >= 32) return '16 avos'
  if (fieldSize === 16) return 'Oitavas'
  if (fieldSize === 8) return 'Quartas'
  if (fieldSize === 4) return 'Semifinal'
  return 'Final'
}

function continentalKnockoutLabel(fieldSize: number): string {
  if (fieldSize === 32) return '16 avos'
  if (fieldSize === 24) return 'play-off'
  if (fieldSize === 16) return 'Oitavas'
  if (fieldSize === 8) return 'Quartas'
  if (fieldSize === 4) return 'Semifinal'
  return 'Final'
}

function continentalTwoLeggedFieldSize(fieldSize: number): boolean {
  return fieldSize === 24 || fieldSize === 16 || fieldSize === 8 || fieldSize === 4
}

function continentalLegLabel(label: string, leg: 1 | 2): string {
  return `${label} — ${leg === 1 ? 'ida' : 'volta'}`
}

function continentalTieId(room: MultiplayerRoom, label: string, index: number): string {
  return `${room.competition}-${label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${index + 1}`
}

function continentalKnockoutLeg(room: MultiplayerRoom, fieldSize: number, label: string): 1 | 2 | null {
  if (room.competition !== 'weekend' && !continentalTwoLeggedFieldSize(fieldSize)) return null
  const previous = room.live_state
  return previous?.knockoutLeg === 1 && previous.knockoutStageLabel === label ? 2 : 1
}

function sortedRowsForPlayerIds(rows: MultiplayerTableRow[] | undefined, ids: string[]): MultiplayerTableRow[] {
  return sortMultiplayerTableRows(rows ?? [], ids)
}

function championsLeaguePairings(room: MultiplayerRoom, players: MultiplayerPlayer[]): [MultiplayerPlayer, MultiplayerPlayer][] {
  const schedule = singleRoundRobin(players.length)
  const roundIndex = Math.min(CHAMPIONS_LEAGUE_PHASE_ROUNDS - 1, Math.max(0, room.current_round))
  return (schedule[roundIndex] ?? []).map((fixture) => [players[fixture.home], players[fixture.away]])
}

function championsQualifiers(rows: MultiplayerTableRow[] | undefined, participants: MultiplayerPlayer[]): string[] {
  return sortedRowsForPlayerIds(rows, playerIds(participants)).slice(0, 24).map((row) => row.playerId)
}

function championsPlayoffFieldIds(qualifiers: string[]): string[] {
  const seeded = qualifiers.slice(8, 16)
  const unseeded = qualifiers.slice(16, 24).reverse()
  const ids: string[] = []
  for (let i = 0; i < Math.min(seeded.length, unseeded.length); i++) ids.push(seeded[i], unseeded[i])
  return ids
}

function championsRoundOf16Ids(qualifiers: string[], playoffWinners: string[]): string[] {
  const direct = qualifiers.slice(0, 8)
  const ids: string[] = []
  for (let i = 0; i < direct.length; i++) {
    const winner = playoffWinners[playoffWinners.length - 1 - i] ?? playoffWinners[i]
    if (winner) ids.push(direct[i], winner)
  }
  return ids
}

function championsKnockoutFieldIds(room: MultiplayerRoom): string[] {
  const advancing = room.live_state?.advancingPlayerIds ?? []
  return playoffKnockoutField(room, advancing.length) ? knockoutPlayoffFieldIds(room, advancing) : advancing
}

function continentalKnockoutPlayers(room: MultiplayerRoom, playersById: Map<string, MultiplayerPlayer>): MultiplayerPlayer[] {
  const ids = room.competition === 'champions' || room.competition === 'sudamericana'
    ? championsKnockoutFieldIds(room)
    : room.live_state?.advancingPlayerIds ?? []
  return ids
    .map((id) => playersById.get(id))
    .filter((player): player is MultiplayerPlayer => !!player)
}

function freeGoalMinute(candidate: number, from: number, to: number, blocked?: Set<number>): number {
  if (!blocked?.has(candidate)) return candidate
  for (let offset = 1; offset <= to - from; offset++) {
    const later = candidate + offset
    if (later <= to && !blocked.has(later)) return later
    const earlier = candidate - offset
    if (earlier >= from && !blocked.has(earlier)) return earlier
  }
  return candidate
}

function goalMinutes(goals: number, rng: () => number, from = 6, to = 88, blocked?: Set<number>): number[] {
  const span = Math.max(1, to - from + 1)
  return Array.from({ length: goals }, () => freeGoalMinute(from + Math.floor(rng() * span), from, to, blocked)).sort((a, b) => a - b)
}

function goalEvents(
  player: MultiplayerPlayer,
  goals: number,
  team: 'home' | 'away',
  rng: () => number,
  from = 6,
  to = 88,
  blocked?: Set<number>,
): MultiplayerGoalEvent[] {
  const xi = player.xi ?? []
  const scorers = pickScorers(xi, goals, rng)
  const minutes = goalMinutes(scorers.length, rng, from, to, blocked)
  return scorers.map((scorer, index) => ({
    minute: minutes[index],
    team,
    scorer,
    assist: pickAssist(xi, scorer, rng),
  }))
}

function penaltySide(team: 'user' | 'opp'): 'home' | 'away' {
  return team === 'user' ? 'home' : 'away'
}

type AggregateFirstLeg = Pick<MultiplayerBracketFixture, 'homeGoals' | 'awayGoals'>

function fixtureFor(
  room: MultiplayerRoom,
  roundNumber: number,
  pair: [MultiplayerPlayer, MultiplayerPlayer],
  index: number,
  options: {
    groupId?: string | null
    knockout?: boolean
    neutral?: boolean
    tieId?: string | null
    tieLeg?: 1 | 2 | null
    aggregateFirstLeg?: AggregateFirstLeg | null
  } = {},
): MultiplayerLiveFixture {
  const [home, away] = pair
  const rng = mulberry32(((room.seed >>> 0) ^ Math.imul(roundNumber, 0x85ebca6b) ^ Math.imul(index + 1, 0xc2b2ae35)) >>> 0)
  const homeTeam = teamFromPlayer(home, multiplayerPlayerFormationId(home, room))
  const awayTeam = teamFromPlayer(away, multiplayerPlayerFormationId(away, room))
  // Weekend rotation rooms play every match at a neutral venue: a 4-team single round robin or a
  // 6-match league phase cannot share home games evenly.
  const neutral = options.neutral ?? (
    isWorldCupMultiplayerCompetition(room.competition) ||
    room.competition === 'euro' ||
    room.competition === 'copaamerica' ||
    room.competition === 'clubworldcup' ||
    weekendRoomFormat(room) !== null
  )
  const score = simMatch(homeTeam, awayTeam, rng, true, neutral)
  const penalties = simulatePenaltyIncidents([
    { team: 'user', xi: home.xi ?? [], opponentXI: away.xi ?? [] },
    { team: 'opp', xi: away.xi ?? [], opponentXI: home.xi ?? [] },
  ], 0, 90, rng)
  const penaltyBlockedMinutes = new Set(penalties.incidents.map((incident) => incident.minute))
  const penaltyEvents: MultiplayerGoalEvent[] = penalties.goals.map((goal) => ({
    minute: goal.minute,
    team: penaltySide(goal.team),
    scorer: goal.scorer,
    penalty: true,
  }))
  const ownGoalEvents: MultiplayerGoalEvent[] = simulateOwnGoalEvents([
    { team: 'user', xi: home.xi ?? [] },
    { team: 'opp', xi: away.xi ?? [] },
  ], 1, 90, rng, penaltyBlockedMinutes).map((goal) => ({
    minute: goal.minute,
    team: penaltySide(goal.team),
    scorer: goal.scorer,
    ownGoal: true,
  }))
  const penaltyHomeGoals = penaltyEvents.filter((event) => event.team === 'home').length
  const penaltyAwayGoals = penaltyEvents.filter((event) => event.team === 'away').length
  const ownGoalHomeGoals = ownGoalEvents.filter((event) => event.team === 'home').length
  const ownGoalAwayGoals = ownGoalEvents.filter((event) => event.team === 'away').length
  let homeGoals = score.homeGoals + penaltyHomeGoals + ownGoalHomeGoals
  let awayGoals = score.awayGoals + penaltyAwayGoals + ownGoalAwayGoals
  let duration = 90
  let extraHomeGoals = 0
  let extraAwayGoals = 0
  let shootoutHomeGoals: number | null = null
  let shootoutAwayGoals: number | null = null
  let shootout: MultiplayerPenaltyKick[] | undefined
  const events = [
    ...goalEvents(home, score.homeGoals, 'home', rng, 6, 88, penaltyBlockedMinutes),
    ...goalEvents(away, score.awayGoals, 'away', rng, 6, 88, penaltyBlockedMinutes),
    ...penaltyEvents,
    ...ownGoalEvents,
  ]
  const incidents = penalties.incidents.map((incident) => ({
    minute: incident.minute,
    icon: incident.icon,
    text: incident.text,
    team: incident.team ? penaltySide(incident.team) : undefined,
    penalty: incident.penalty,
    taker: incident.taker,
  }))
  let winnerPlayerId: string | null = null
  let note: string | null = null
  let aggregateHomeGoals: number | null = null
  let aggregateAwayGoals: number | null = null
  if (options.aggregateFirstLeg && options.aggregateFirstLeg.homeGoals != null && options.aggregateFirstLeg.awayGoals != null) {
    const decision = decideTwoLegScores(
      { homeGoals: options.aggregateFirstLeg.homeGoals, awayGoals: options.aggregateFirstLeg.awayGoals },
      { homeGoals, awayGoals },
      homeTeam,
      awayTeam,
      home.xi ?? [],
      away.xi ?? [],
      rng,
      room.mode,
      neutral,
    )
    aggregateHomeGoals = decision.aggregate.a
    aggregateAwayGoals = decision.aggregate.b
    if (decision.et) {
      duration = 120
      extraHomeGoals = decision.et.a
      extraAwayGoals = decision.et.b
      homeGoals += extraHomeGoals
      awayGoals += extraAwayGoals
      events.push(
        ...goalEvents(home, extraHomeGoals, 'home', rng, 91, 120),
        ...goalEvents(away, extraAwayGoals, 'away', rng, 91, 120),
      )
      note = decision.decidedByPens ? 'penaltis' : 'prorrogacao'
    }
    if (decision.pens) {
      shootoutHomeGoals = decision.pens.a
      shootoutAwayGoals = decision.pens.b
      shootout = decision.shootout?.map((kick) => ({
        team: kick.side === 'a' ? 'home' : 'away',
        taker: kick.taker,
        scored: kick.scored,
      }))
      note = 'penaltis'
    }
    winnerPlayerId = decision.winner === 'a' ? home.id : away.id
  } else if (options.knockout) {
    if (homeGoals > awayGoals) winnerPlayerId = home.id
    else if (awayGoals > homeGoals) winnerPlayerId = away.id
    else {
      // Copa do Brasil phases 1-4 and the final go straight from a 90' draw to penalties, and so do
      // the single games of a league phase + knockout format (knockout2002, as decideSingle in the
      // engine). Other single-match multiplayer knockouts keep the shared extra-time-first contract.
      if (room.mode !== 'copadobrasil' && room.mode !== 'knockout2002') {
        duration = 120
        const extra = simExtraTime(homeTeam, awayTeam, rng, neutral)
        extraHomeGoals = extra.homeGoals
        extraAwayGoals = extra.awayGoals
        homeGoals += extraHomeGoals
        awayGoals += extraAwayGoals
        events.push(
          ...goalEvents(home, extraHomeGoals, 'home', rng, 91, 120),
          ...goalEvents(away, extraAwayGoals, 'away', rng, 91, 120),
        )
      }
      if (homeGoals > awayGoals) {
        winnerPlayerId = home.id
        note = 'prorrogacao'
      } else if (awayGoals > homeGoals) {
        winnerPlayerId = away.id
        note = 'prorrogacao'
      } else {
        const pens = runShootoutWithXI(0, 1, home.xi ?? [], away.xi ?? [], rng)
        shootoutHomeGoals = pens.a
        shootoutAwayGoals = pens.b
        shootout = pens.kicks.map((kick) => ({
          team: kick.side === 'a' ? 'home' : 'away',
          taker: kick.taker,
          scored: kick.scored,
        }))
        winnerPlayerId = pens.winner === 0 ? home.id : away.id
        note = 'penaltis'
      }
    }
  }
  events.sort((a, b) => a.minute - b.minute || (a.team === 'home' ? -1 : 1))
  incidents.sort((a, b) => a.minute - b.minute || a.icon.localeCompare(b.icon))
  const broadcastDuration = duration + (shootout?.length ?? 0) * PENALTY_KICK_BROADCAST_MINUTES
  return {
    id: `r${roundNumber}-m${index + 1}`,
    groupId: options.groupId ?? null,
    tieId: options.tieId ?? null,
    tieLeg: options.tieLeg ?? null,
    homePlayerId: home.id,
    awayPlayerId: away.id,
    homeName: home.display_name,
    awayName: away.display_name,
    regularHomeGoals: score.homeGoals + penaltyHomeGoals + ownGoalHomeGoals,
    regularAwayGoals: score.awayGoals + penaltyAwayGoals + ownGoalAwayGoals,
    extraHomeGoals,
    extraAwayGoals,
    penaltyHomeGoals: shootoutHomeGoals,
    penaltyAwayGoals: shootoutAwayGoals,
    aggregateHomeGoals,
    aggregateAwayGoals,
    duration,
    broadcastDuration,
    homeGoals,
    awayGoals,
    events,
    incidents,
    shootout,
    winnerPlayerId,
    note,
  }
}

export function multiplayerFixtureHoldEvents(fixture: MultiplayerLiveFixture): { minute: number; holdMs: number }[] {
  const byMinute = new Map<number, number>()
  const add = (minute: number, holdMs: number) => {
    if (!Number.isFinite(minute) || minute < 0) return
    byMinute.set(minute, Math.max(byMinute.get(minute) ?? 0, holdMs))
  }
  for (const event of fixture.events ?? []) add(event.minute, GOAL_HOLD_MS)
  for (const incident of fixture.incidents ?? []) add(incident.minute, PENALTY_INCIDENT_HOLD_MS)
  if ((fixture.duration ?? 90) > 90) {
    add(90, EXTRA_TIME_HOLD_MS)
    add(120, EXTRA_TIME_HOLD_MS)
  }
  const duration = fixture.duration ?? 90
  ;(fixture.shootout ?? []).forEach((_, index) => {
    add(duration + (index + 1) * PENALTY_KICK_BROADCAST_MINUTES, SHOOTOUT_KICK_HOLD_MS)
  })
  return Array.from(byMinute, ([minute, holdMs]) => ({ minute, holdMs })).sort((a, b) => a.minute - b.minute)
}

export function multiplayerFixtureHoldMs(fixture: MultiplayerLiveFixture): number {
  return multiplayerFixtureHoldEvents(fixture).reduce((sum, event) => sum + event.holdMs, 0)
}

export function multiplayerLiveHoldMs(fixtures: MultiplayerLiveFixture[]): number {
  return fixtures.reduce((max, fixture) => Math.max(max, multiplayerFixtureHoldMs(fixture)), 0)
}

function maxFixtureDuration(fixtures: MultiplayerLiveFixture[]): number {
  return fixtures.reduce((max, fixture) => Math.max(max, fixture.broadcastDuration ?? fixture.duration ?? 90), 90)
}

function bracketFixtureFromLive(fixture: MultiplayerLiveFixture): MultiplayerBracketFixture {
  return {
    id: fixture.id,
    tieId: fixture.tieId ?? null,
    tieLeg: fixture.tieLeg ?? null,
    homePlayerId: fixture.homePlayerId,
    awayPlayerId: fixture.awayPlayerId,
    homeName: fixture.homeName,
    awayName: fixture.awayName,
    homeGoals: fixture.homeGoals,
    awayGoals: fixture.awayGoals,
    regularHomeGoals: fixture.regularHomeGoals ?? null,
    regularAwayGoals: fixture.regularAwayGoals ?? null,
    extraHomeGoals: fixture.extraHomeGoals ?? null,
    extraAwayGoals: fixture.extraAwayGoals ?? null,
    penaltyHomeGoals: fixture.penaltyHomeGoals ?? null,
    penaltyAwayGoals: fixture.penaltyAwayGoals ?? null,
    aggregateHomeGoals: fixture.aggregateHomeGoals ?? null,
    aggregateAwayGoals: fixture.aggregateAwayGoals ?? null,
    duration: fixture.duration ?? 90,
    winnerPlayerId: fixture.winnerPlayerId ?? null,
    note: fixture.note ?? null,
  }
}

function resolvedBracketRound(label: string, fixtures: MultiplayerLiveFixture[], simulated = false): MultiplayerBracketRound {
  return {
    label,
    fixtures: fixtures.map(bracketFixtureFromLive),
    simulated,
  }
}

function previewBracketRound(label: string, ids: string[], playersById: Map<string, MultiplayerPlayer>): MultiplayerBracketRound | null {
  const fixtures: MultiplayerBracketFixture[] = []
  for (let i = 0; i + 1 < ids.length; i += 2) {
    const home = playersById.get(ids[i])
    const away = playersById.get(ids[i + 1])
    if (!home || !away) continue
    fixtures.push({
      id: `preview-${label}-${i / 2 + 1}`,
      homePlayerId: home.id,
      awayPlayerId: away.id,
      homeName: home.display_name,
      awayName: away.display_name,
      homeGoals: null,
      awayGoals: null,
      winnerPlayerId: null,
      note: null,
    })
  }
  return fixtures.length ? { label, fixtures } : null
}

function upsertBracketRound(existing: MultiplayerBracketRound[] | undefined, round: MultiplayerBracketRound | null): MultiplayerBracketRound[] {
  if (!round) return existing ? [...existing] : []
  return [...(existing ?? []).filter((r) => r.label !== round.label), round]
}

function bracketRound(existing: MultiplayerBracketRound[] | undefined, label: string): MultiplayerBracketRound | null {
  return existing?.find((round) => round.label === label) ?? null
}

function continentalFirstLegFixture(room: MultiplayerRoom, label: string, tieId: string, index: number): MultiplayerBracketFixture | null {
  const round = bracketRound(room.live_state?.bracket, label)
  return round?.fixtures.find((fixture) =>
    (fixture.tieId ? fixture.tieId === tieId : fixture.id.endsWith(`m${index + 1}`)) &&
    (fixture.tieLeg == null || fixture.tieLeg === 1) &&
    fixture.homeGoals != null &&
    fixture.awayGoals != null,
  ) ?? null
}

function appendPreviewBracket(
  bracket: MultiplayerBracketRound[],
  ids: string[],
  playersById: Map<string, MultiplayerPlayer>,
): MultiplayerBracketRound[] {
  if (ids.length < 2) return bracket
  return upsertBracketRound(bracket, previewBracketRound(worldCupKnockoutLabel(ids.length), ids, playersById))
}

function humanIds(players: MultiplayerPlayer[]): Set<string> {
  return new Set(players.filter((player) => !player.is_cpu).map((player) => player.id))
}

function allHumansEliminated(advancingPlayerIds: string[], humans: Set<string>): boolean {
  return humans.size > 0 && !advancingPlayerIds.some((id) => humans.has(id))
}

function championFor(ids: string[], playersById: Map<string, MultiplayerPlayer>): { championPlayerId: string | null; championName: string | null } {
  const championPlayerId = ids[0] ?? null
  const champion = championPlayerId ? playersById.get(championPlayerId) : null
  return {
    championPlayerId,
    championName: champion?.display_name ?? null,
  }
}

function eliminationLabelsFor(existing: Record<string, string> | undefined, playerIds: string[] | undefined, label: string): Record<string, string> | undefined {
  const next = { ...(existing ?? {}) }
  for (const id of playerIds ?? []) {
    if (!next[id]) next[id] = label
  }
  return Object.keys(next).length ? next : undefined
}

function playerOverall(player: MultiplayerPlayer): number {
  return typeof player.average === 'number' ? player.average : ratingsFromXI(player.xi ?? []).overall
}

function playersStrongFirst(players: MultiplayerPlayer[]): MultiplayerPlayer[] {
  return [...players].sort((a, b) =>
    playerOverall(b) - playerOverall(a) || a.slot_number - b.slot_number || a.id.localeCompare(b.id),
  )
}

function idsStrongFirst(ids: string[], playersById: Map<string, MultiplayerPlayer>): string[] {
  return playersStrongFirst(ids.map((id) => playersById.get(id)).filter((player): player is MultiplayerPlayer => !!player))
    .map((player) => player.id)
}

function seededPairingIds(ids: string[], playersById: Map<string, MultiplayerPlayer>): string[] {
  return pairBestAgainstWorst(idsStrongFirst(ids, playersById).map((id) => playersById.get(id)!))
    .flatMap(([a, b]) => [a.id, b.id])
}

function adjacentPairingIds(ids: string[], playersById: Map<string, MultiplayerPlayer>): string[] {
  const ordered: string[] = []
  for (let i = 0; i + 1 < ids.length; i += 2) {
    ordered.push(...idsStrongFirst([ids[i], ids[i + 1]], playersById))
  }
  return ordered
}

function fixedCopaBracketIds(room: MultiplayerRoom, ids: string[], playersById: Map<string, MultiplayerPlayer>): string[] {
  const ordered = idsStrongFirst(ids, playersById)
  const bandSize = Math.max(1, Math.ceil(ordered.length / 4))
  const rng = mulberry32(((room.seed >>> 0) ^ 0x43444235) >>> 0)
  const banded: string[] = []
  for (let start = 0; start < ordered.length; start += bandSize) {
    banded.push(...shuffle(ordered.slice(start, start + bandSize), rng))
  }
  const slotted = bracketSlots(ordered.length).map((seed) => banded[seed])
  return adjacentPairingIds(slotted, playersById)
}

function playersForIds(ids: string[], playersById: Map<string, MultiplayerPlayer>): MultiplayerPlayer[] {
  return ids.map((id) => playersById.get(id)).filter((player): player is MultiplayerPlayer => !!player)
}

type CopaDoBrasilStage = {
  label: string
  leg: 1 | 2 | null
  twoLegged: boolean
  freshStart?: number
  freshCount?: number
}

function copaDoBrasilStage(currentRound: number): CopaDoBrasilStage | null {
  if (currentRound === 0) return { label: '1ª fase', leg: null, twoLegged: false, freshStart: 0, freshCount: CUP_PHASE1 }
  if (currentRound === 1) return { label: '2ª fase', leg: null, twoLegged: false, freshStart: CUP_PHASE1, freshCount: CUP_MID }
  if (currentRound === 2) return { label: '3ª fase', leg: null, twoLegged: false, freshStart: CUP_PHASE1 + CUP_MID, freshCount: CUP_MID }
  if (currentRound === 3) return { label: '4ª fase', leg: null, twoLegged: false, freshStart: CUP_PHASE1 + CUP_MID * 2, freshCount: CUP_MID }
  if (currentRound === 4) return { label: '5ª fase', leg: 1, twoLegged: true, freshStart: CUP_PHASE1 + CUP_MID * 3, freshCount: CUP_ELITE }
  if (currentRound === 5) return { label: '5ª fase', leg: 2, twoLegged: true }
  if (currentRound === 6) return { label: 'Oitavas', leg: 1, twoLegged: true }
  if (currentRound === 7) return { label: 'Oitavas', leg: 2, twoLegged: true }
  if (currentRound === 8) return { label: 'Quartas', leg: 1, twoLegged: true }
  if (currentRound === 9) return { label: 'Quartas', leg: 2, twoLegged: true }
  if (currentRound === 10) return { label: 'Semifinal', leg: 1, twoLegged: true }
  if (currentRound === 11) return { label: 'Semifinal', leg: 2, twoLegged: true }
  if (currentRound === 12) return { label: 'Final', leg: null, twoLegged: false }
  return null
}

function copaDoBrasilEntrantsWeakFirst(participants: MultiplayerPlayer[]): MultiplayerPlayer[] {
  return [...participants].sort((a, b) =>
    playerOverall(a) - playerOverall(b) || a.slot_number - b.slot_number || a.id.localeCompare(b.id),
  )
}

function copaDoBrasilFieldIds(
  room: MultiplayerRoom,
  participants: MultiplayerPlayer[],
  playersById: Map<string, MultiplayerPlayer>,
  stage: CopaDoBrasilStage,
): string[] {
  let ids = [...(room.live_state?.advancingPlayerIds ?? [])]
  if (stage.freshStart !== undefined && stage.freshCount !== undefined && stage.leg !== 2) {
    const fresh = copaDoBrasilEntrantsWeakFirst(participants)
      .slice(stage.freshStart, stage.freshStart + stage.freshCount)
      .map((player) => player.id)
    ids = [...ids, ...fresh]
  }
  if (room.current_round === 0) return seededPairingIds(ids, playersById)
  if (room.current_round > 0 && room.current_round < 4) return seededPairingIds(ids, playersById)
  if (room.current_round === 4) return fixedCopaBracketIds(room, ids, playersById)
  if (stage.leg === 2) return ids
  return adjacentPairingIds(ids, playersById)
}

function copaDoBrasilRemainingIds(
  participants: MultiplayerPlayer[],
  currentRound: number,
  advancingPlayerIds: string[],
): string[] {
  const futureStart = currentRound === 0 ? CUP_PHASE1
    : currentRound === 1 ? CUP_PHASE1 + CUP_MID
      : currentRound === 2 ? CUP_PHASE1 + CUP_MID * 2
        : currentRound === 3 ? CUP_PHASE1 + CUP_MID * 3
          : COPA_DO_BRASIL_FIELD_SIZE
  return [
    ...advancingPlayerIds,
    ...copaDoBrasilEntrantsWeakFirst(participants).slice(futureStart).map((player) => player.id),
  ]
}

// ───────── League phase + knockout rooms (the 'knockout2002' mode) ─────────
// brasileirao_knockout plays the 2002 Brasileirão: 26 seats, one round robin of 25 rounds, the top 8
// of the table in two-legged quarter-finals, semi-finals and final. Liga MX, Argentina and MLS play
// the format of their league row (src/engine/leagues.ts `regularPhase`): the engine draws the zones
// and the rounds (regularPhaseSchedule) and seeds the knockout (regularPhaseSeedOrder) as in a solo
// season, and a single-game tie is hosted by the better seed and goes from a draw straight to
// penalties (seedHostsSingleLeg; no extra time in this mode).
interface LeagueKnockoutRoomShape {
  format?: RegularPhaseFormat
  fieldSize: number
  leagueRounds: number
  qualifiers: number
  knockoutLegs: 1 | 2
  knockoutRounds: number
}

const BRASILEIRAO_KNOCKOUT_SHAPE: LeagueKnockoutRoomShape = { fieldSize: 26, leagueRounds: 25, qualifiers: 8, knockoutLegs: 2, knockoutRounds: 3 }
// Salt of the zone and round draw of a format room: the room seed alone feeds the match rngs.
const LEAGUE_KNOCKOUT_DRAW_SALT = 0x4b4f3032

function leagueKnockoutRoomShape(room: Pick<MultiplayerRoom, 'competition'>): LeagueKnockoutRoomShape | null {
  if (!isLeagueKnockoutMultiplayerCompetition(room.competition)) return null
  const format = leagueProfile(multiplayerCompetitionConfig(room.competition).league).regularPhase
  if (!format) return BRASILEIRAO_KNOCKOUT_SHAPE
  const shape = regularPhaseShape(format)
  return { format, fieldSize: format.teams, leagueRounds: shape.rounds, qualifiers: shape.qualifiers, knockoutLegs: format.knockoutLegs, knockoutRounds: shape.knockoutRounds }
}

function leagueKnockoutTotalRounds(shape: LeagueKnockoutRoomShape): number {
  return shape.leagueRounds + shape.knockoutRounds * shape.knockoutLegs
}

type LeagueKnockoutSchedule = { zones?: string[][]; rounds: [MultiplayerPlayer, MultiplayerPlayer][][] }

// The zones (player ids) and the rounds of a format room, drawn again from the room seed on every call.
// Seat 1 takes the place of the user of a solo season: zone A.
function leagueKnockoutSchedule(room: MultiplayerRoom, participants: MultiplayerPlayer[], shape: LeagueKnockoutRoomShape): LeagueKnockoutSchedule | null {
  if (!shape.format) return null
  const teams = participants.map((player) => teamFromPlayer(player, multiplayerPlayerFormationId(player, room)))
  const { zones, fixtures } = regularPhaseSchedule(shape.format, teams, mulberry32(((room.seed >>> 0) ^ LEAGUE_KNOCKOUT_DRAW_SALT) >>> 0))
  return {
    ...(zones ? { zones: zones.map((zone) => zone.map((team) => participants[team].id)) } : {}),
    rounds: fixtures.map((round) => round.map((fixture): [MultiplayerPlayer, MultiplayerPlayer] => [participants[fixture.home], participants[fixture.away]])),
  }
}

function leagueKnockoutPairings(room: MultiplayerRoom, participants: MultiplayerPlayer[], schedule: LeagueKnockoutSchedule | null): [MultiplayerPlayer, MultiplayerPlayer][] {
  if (!schedule) return singleRoundRobinPairings(room, participants)
  return schedule.rounds[Math.min(schedule.rounds.length - 1, Math.max(0, room.current_round))]
}

function leagueKnockoutStage(shape: LeagueKnockoutRoomShape, currentRound: number): { label: string; leg: 1 | 2 | null } | null {
  const offset = currentRound - shape.leagueRounds
  if (offset < 0) return null
  const stageIndex = Math.floor(offset / shape.knockoutLegs)
  if (stageIndex >= shape.knockoutRounds) return null
  return {
    label: continentalKnockoutLabel(shape.qualifiers >> stageIndex),
    leg: shape.knockoutLegs === 2 ? (offset % 2 === 0 ? 1 : 2) : null,
  }
}

// The seeds of the knockout: the sorted table (2002 format), or the places of each zone taken in turn
// by the engine's rule (a format). `table` is the league table, sorted.
function leagueKnockoutSeedOrder(
  room: MultiplayerRoom,
  participants: MultiplayerPlayer[],
  shape: LeagueKnockoutRoomShape,
  schedule: LeagueKnockoutSchedule | null,
  table: MultiplayerTableRow[] | undefined,
): string[] {
  if (!shape.format) return table?.map((row) => row.playerId) ?? []
  const ids = playerIds(participants)
  const rows = rowsToTable(ids, table)
  const sort = (zoneRows: TableRow[]) => sortTable(zoneRows, room.league, room.engine_version)
  const tables = schedule?.zones
    ? schedule.zones.map((zone) => sort(zone.map((id) => rows[ids.indexOf(id)])))
    : [sort(rows)]
  return regularPhaseSeedOrder(tables, shape.format.qualifiersPerZone, sort).map((team) => ids[team])
}

// Best remaining seed against the worst, every stage (the engine re-seeds the survivors).
function seedOrderPairingIds(ids: string[], seedOrder: string[]): string[] {
  const ordered = [...ids].sort((a, b) => seedOrder.indexOf(a) - seedOrder.indexOf(b))
  const paired: string[] = []
  for (let i = 0; i < ordered.length / 2; i++) paired.push(ordered[i], ordered[ordered.length - 1 - i])
  return paired
}

function leagueKnockoutFieldIds(room: MultiplayerRoom, participants: MultiplayerPlayer[], shape: LeagueKnockoutRoomShape, schedule: LeagueKnockoutSchedule | null): string[] {
  return seedOrderPairingIds(room.live_state?.advancingPlayerIds ?? [], leagueKnockoutSeedOrder(room, participants, shape, schedule, room.live_state?.table))
}

// The zone tables of a two-zone format, in the order of the league table.
function leagueKnockoutZoneGroups(zones: string[][], table: MultiplayerTableRow[]): MultiplayerGroupState[] {
  return zones.map((zone, index) => ({
    id: String.fromCharCode(65 + index),
    playerIds: [...zone],
    table: table.filter((row) => zone.includes(row.playerId)),
  }))
}

function simulateRemainingSingleLegKnockout(
  room: MultiplayerRoom,
  startingIds: string[],
  playersById: Map<string, MultiplayerPlayer>,
  startRoundNumber: number,
  bracket: MultiplayerBracketRound[],
  scorers: MultiplayerScorerRow[] | undefined,
  assists: MultiplayerAssistRow[] | undefined,
): {
  bracket: MultiplayerBracketRound[]
  scorers: MultiplayerScorerRow[]
  assists: MultiplayerAssistRow[]
  championPlayerId: string | null
  championName: string | null
} {
  let ids = [...startingIds]
  let nextBracket = [...bracket]
  let nextScorers = scorers ?? []
  let nextAssists = assists ?? []
  let roundNumber = startRoundNumber
  let guard = 0
  while (ids.length > 1 && guard++ < 8) {
    const players = ids.map((id) => playersById.get(id)).filter((player): player is MultiplayerPlayer => !!player)
    if (players.length < 2 || players.length % 2 !== 0) break
    const fixtures = pairAdjacent(players).map((pair, index) => fixtureFor(room, roundNumber, pair, index, { knockout: true }))
    nextBracket = upsertBracketRound(nextBracket, resolvedBracketRound(worldCupKnockoutLabel(players.length), fixtures, true))
    nextScorers = updateScorers(nextScorers, fixtures)
    nextAssists = updateAssists(nextAssists, fixtures)
    ids = fixtures.map((fixture) => fixture.winnerPlayerId).filter((id): id is string => !!id)
    roundNumber += 1
  }
  return {
    bracket: nextBracket,
    scorers: nextScorers,
    assists: nextAssists,
    ...championFor(ids, playersById),
  }
}

function simulateRemainingContinental(
  room: MultiplayerRoom,
  startingIds: string[],
  playersById: Map<string, MultiplayerPlayer>,
  startRoundNumber: number,
  bracket: MultiplayerBracketRound[],
  scorers: MultiplayerScorerRow[] | undefined,
  assists: MultiplayerAssistRow[] | undefined,
): {
  bracket: MultiplayerBracketRound[]
  scorers: MultiplayerScorerRow[]
  assists: MultiplayerAssistRow[]
  championPlayerId: string | null
  championName: string | null
} {
  let ids = [...startingIds]
  let nextBracket = [...bracket]
  let nextScorers = scorers ?? []
  let nextAssists = assists ?? []
  let roundNumber = startRoundNumber
  let guard = 0
  while (ids.length > 1 && guard++ < 8) {
    const championsPlayoff = playoffKnockoutField(room, ids.length)
    const fieldIds = championsPlayoff ? knockoutPlayoffFieldIds(room, ids) : ids
    const players = fieldIds.map((id) => playersById.get(id)).filter((player): player is MultiplayerPlayer => !!player)
    if (players.length < 2 || players.length % 2 !== 0) break
    const label = continentalKnockoutLabel(ids.length)
    const twoLegged = room.competition === 'weekend' || continentalTwoLeggedFieldSize(ids.length)
    const fixtures = twoLegged
      ? pairAdjacent(players).flatMap((pair, index) => {
        const tieId = continentalTieId(room, label, index)
        const firstLeg = fixtureFor(room, roundNumber, [pair[1], pair[0]], index, { tieId, tieLeg: 1 })
        const secondLeg = fixtureFor(room, roundNumber + 1, pair, index, {
          tieId,
          tieLeg: 2,
          aggregateFirstLeg: firstLeg,
        })
        return [firstLeg, secondLeg]
      })
      : pairAdjacent(players).map((pair, index) => fixtureFor(room, roundNumber, pair, index, { knockout: true, neutral: true }))
    nextBracket = upsertBracketRound(nextBracket, resolvedBracketRound(continentalKnockoutLabel(ids.length), fixtures, true))
    nextScorers = updateScorers(nextScorers, fixtures)
    nextAssists = updateAssists(nextAssists, fixtures)
    const winners = fixtures.filter((fixture) => fixture.winnerPlayerId).map((fixture) => fixture.winnerPlayerId).filter((id): id is string => !!id)
    ids = championsPlayoff ? knockoutRoundOf16Ids(room, ids, winners) : winners
    roundNumber += twoLegged ? 2 : 1
  }
  return {
    bracket: nextBracket,
    scorers: nextScorers,
    assists: nextAssists,
    ...championFor(ids, playersById),
  }
}

function simulateRemainingCopaDoBrasil(
  room: MultiplayerRoom,
  startingIds: string[],
  participants: MultiplayerPlayer[],
  playersById: Map<string, MultiplayerPlayer>,
  startCurrentRound: number,
  bracket: MultiplayerBracketRound[],
  scorers: MultiplayerScorerRow[] | undefined,
  assists: MultiplayerAssistRow[] | undefined,
): {
  bracket: MultiplayerBracketRound[]
  scorers: MultiplayerScorerRow[]
  assists: MultiplayerAssistRow[]
  championPlayerId: string | null
  championName: string | null
} {
  let ids = [...startingIds]
  let currentRound = startCurrentRound
  let nextBracket = [...bracket]
  let nextScorers = scorers ?? []
  let nextAssists = assists ?? []
  const entrants = copaDoBrasilEntrantsWeakFirst(participants)
  while (currentRound <= 12) {
    const stage = copaDoBrasilStage(currentRound)
    if (!stage || stage.leg === 2) break
    if (stage.freshStart !== undefined && stage.freshCount !== undefined) {
      ids.push(...entrants.slice(stage.freshStart, stage.freshStart + stage.freshCount).map((player) => player.id))
    }
    const fieldIds = currentRound < 4
      ? seededPairingIds(ids, playersById)
      : currentRound === 4
        ? fixedCopaBracketIds(room, ids, playersById)
        : adjacentPairingIds(ids, playersById)
    const players = playersForIds(fieldIds, playersById)
    if (players.length !== fieldIds.length || players.length % 2 !== 0) break
    const pairs = pairAdjacent(players)
    const fixtures = stage.twoLegged
      ? pairs.flatMap((pair, index) => {
        const tieId = continentalTieId(room, stage.label, index)
        const firstLeg = fixtureFor(room, currentRound + 1, [pair[1], pair[0]], index, { tieId, tieLeg: 1 })
        const secondLeg = fixtureFor(room, currentRound + 2, pair, index, {
          tieId,
          tieLeg: 2,
          aggregateFirstLeg: firstLeg,
        })
        return [firstLeg, secondLeg]
      })
      : pairs.map((pair, index) => fixtureFor(room, currentRound + 1, [pair[1], pair[0]], index, {
        knockout: true,
        neutral: currentRound === 12,
      }))
    nextBracket = upsertBracketRound(nextBracket, resolvedBracketRound(stage.label, fixtures, true))
    nextScorers = updateScorers(nextScorers, fixtures)
    nextAssists = updateAssists(nextAssists, fixtures)
    ids = (stage.twoLegged ? fixtures.filter((fixture) => fixture.tieLeg === 2) : fixtures)
      .map((fixture) => fixture.winnerPlayerId)
      .filter((id): id is string => !!id)
    currentRound += stage.twoLegged ? 2 : 1
  }
  return {
    bracket: nextBracket,
    scorers: nextScorers,
    assists: nextAssists,
    ...championFor(ids, playersById),
  }
}

// Competition-wide top scorers accumulation: each round extends the previous round's list. The cap
// stays above every possible (seat, scorer) pair so accumulating never drops a real scorer's tally.
function updateScorers(existing: MultiplayerScorerRow[] | undefined, fixtures: MultiplayerLiveFixture[]): MultiplayerScorerRow[] {
  const rows = new Map<string, MultiplayerScorerRow>()
  for (const row of existing ?? []) {
    rows.set(`${row.playerId}|${row.scorer}`, { ...row })
  }
  for (const fixture of fixtures) {
    for (const event of fixture.events ?? []) {
      if (event.ownGoal) continue
      const playerId = event.team === 'home' ? fixture.homePlayerId : fixture.awayPlayerId
      const playerName = event.team === 'home' ? fixture.homeName : fixture.awayName
      const key = `${playerId}|${event.scorer}`
      const current = rows.get(key) ?? { playerId, playerName, scorer: event.scorer, goals: 0 }
      current.goals += 1
      rows.set(key, current)
    }
  }
  return sortMultiplayerScorerRows(Array.from(rows.values())).slice(0, MULTIPLAYER_SCORER_ROWS_MAX)
}

// Competition-wide top assists accumulation mirrors scorers while ignoring unassisted and special
// goals. The fixture names are retained so eliminated or departed participants remain attributable.
function updateAssists(existing: MultiplayerAssistRow[] | undefined, fixtures: MultiplayerLiveFixture[]): MultiplayerAssistRow[] {
  const rows = new Map<string, MultiplayerAssistRow>()
  for (const row of existing ?? []) {
    rows.set(`${row.playerId}|${row.scorer}`, { ...row })
  }
  for (const fixture of fixtures) {
    for (const event of fixture.events ?? []) {
      if (!event.assist || event.penalty || event.ownGoal) continue
      const playerId = event.team === 'home' ? fixture.homePlayerId : fixture.awayPlayerId
      const playerName = event.team === 'home' ? fixture.homeName : fixture.awayName
      const key = `${playerId}|${event.assist}`
      const current = rows.get(key) ?? { playerId, playerName, scorer: event.assist, assists: 0 }
      current.assists += 1
      rows.set(key, current)
    }
  }
  return sortMultiplayerAssistRows(Array.from(rows.values())).slice(0, MULTIPLAYER_ASSIST_ROWS_MAX)
}

function playerIds(players: MultiplayerPlayer[]): string[] {
  return players.map((player) => player.id)
}

function buildLeagueKnockoutRound(
  room: MultiplayerRoom,
  participants: MultiplayerPlayer[],
  speed: MultiplayerLiveSpeed,
  roundNumber: number,
  shape: LeagueKnockoutRoomShape,
): MultiplayerLiveState | null {
  if (participants.length !== shape.fieldSize) return null
  const ids = playerIds(participants)
  const playersById = byPlayerId(participants)
  const schedule = leagueKnockoutSchedule(room, participants, shape)
  if (room.current_round < shape.leagueRounds) {
    const fixtures = leagueKnockoutPairings(room, participants, schedule).map((pair, index) => fixtureFor(room, roundNumber, pair, index))
    let table = room.live_state?.table?.length ? room.live_state.table : emptyMultiplayerRows(ids)
    for (const fixture of fixtures) table = applyFixtureRows(ids, table, fixture, room.league, room.engine_version)
    const scorers = updateScorers(room.live_state?.scorers, fixtures)
    const assists = updateAssists(room.live_state?.assists, fixtures)
    const leagueComplete = room.current_round === shape.leagueRounds - 1
    const seedOrder = leagueComplete ? leagueKnockoutSeedOrder(room, participants, shape, schedule, table) : undefined
    const advancingPlayerIds = seedOrder?.slice(0, shape.qualifiers)
    const eliminatedPlayerIds = advancingPlayerIds
      ? table.map((row) => row.playerId).filter((id) => !advancingPlayerIds.includes(id))
      : undefined
    const eliminationLabels = eliminationLabelsFor(room.live_state?.eliminationLabels, eliminatedPlayerIds, 'fase classificatória')
    let bracket = room.live_state?.bracket
    const allOut = !!advancingPlayerIds && allHumansEliminated(advancingPlayerIds, humanIds(participants))
    if (advancingPlayerIds && seedOrder) {
      const firstStageIds = seedOrderPairingIds(advancingPlayerIds, seedOrder)
      bracket = upsertBracketRound(bracket, previewBracketRound(continentalKnockoutLabel(shape.qualifiers), firstStageIds, playersById))
    }
    return {
      roundNumber,
      label: `Rodada ${roundNumber}`,
      createdAt: new Date().toISOString(),
      status: 'complete',
      phase: 'league',
      speed,
      fixtures,
      readyPlayerIds: [],
      holdMs: multiplayerLiveHoldMs(fixtures),
      advancingPlayerIds,
      eliminatedPlayerIds,
      eliminationLabels,
      humanEliminationPhase: allOut ? 'league' : room.live_state?.humanEliminationPhase,
      humanEliminationLabel: allOut ? 'fase classificatória' : room.live_state?.humanEliminationLabel,
      allHumansEliminated: allOut || undefined,
      championPlayerId: null,
      championName: null,
      table,
      ...(schedule?.zones ? { groups: leagueKnockoutZoneGroups(schedule.zones, table) } : {}),
      scorers,
      assists,
      bracket,
      duration: maxFixtureDuration(fixtures),
    }
  }

  const stage = leagueKnockoutStage(shape, room.current_round)
  if (!stage) return null
  const fieldIds = leagueKnockoutFieldIds(room, participants, shape, schedule)
  const field = playersForIds(fieldIds, playersById)
  if (field.length !== fieldIds.length || field.length < 2 || field.length % 2 !== 0) return null
  const pairs = pairAdjacent(field)
  const fixtures = pairs.map((pair, index) => {
    // A single game: the better seed (pair[0]) hosts it.
    if (stage.leg === null) return fixtureFor(room, roundNumber, pair, index, { knockout: true, neutral: false })
    const tieId = continentalTieId(room, stage.label, index)
    if (stage.leg === 1) return fixtureFor(room, roundNumber, [pair[1], pair[0]], index, { tieId, tieLeg: 1 })
    const firstLeg = continentalFirstLegFixture(room, stage.label, tieId, index)
    return firstLeg
      ? fixtureFor(room, roundNumber, pair, index, { tieId, tieLeg: 2, aggregateFirstLeg: firstLeg })
      : null
  }).filter((fixture): fixture is MultiplayerLiveFixture => !!fixture)
  if (fixtures.length !== pairs.length) return null
  const scorers = updateScorers(room.live_state?.scorers, fixtures)
  const assists = updateAssists(room.live_state?.assists, fixtures)
  const decidingRound = stage.leg !== 1
  const advancingPlayerIds = decidingRound
    ? fixtures.map((fixture) => fixture.winnerPlayerId).filter((id): id is string => !!id)
    : room.live_state?.advancingPlayerIds ?? []
  const eliminatedPlayerIds = decidingRound
    ? fixtures.flatMap((fixture) => [fixture.homePlayerId, fixture.awayPlayerId]).filter((id) => !advancingPlayerIds.includes(id))
    : undefined
  const eliminationLabels = eliminationLabelsFor(room.live_state?.eliminationLabels, eliminatedPlayerIds, stage.label)
  const roundFixtures = stage.leg === 2
    ? pairs.flatMap((_, index) => {
      const tieId = continentalTieId(room, stage.label, index)
      const firstLeg = continentalFirstLegFixture(room, stage.label, tieId, index)
      return [firstLeg, bracketFixtureFromLive(fixtures[index])].filter((fixture): fixture is MultiplayerBracketFixture => !!fixture)
    })
    : fixtures.map(bracketFixtureFromLive)
  let bracket = upsertBracketRound(room.live_state?.bracket, { label: stage.label, fixtures: roundFixtures })
  const tournamentComplete = decidingRound && advancingPlayerIds.length === 1
  const { championPlayerId, championName } = tournamentComplete
    ? championFor(advancingPlayerIds, playersById)
    : { championPlayerId: null, championName: null }
  const humansEliminatedNow = decidingRound && !tournamentComplete && allHumansEliminated(advancingPlayerIds, humanIds(participants))
  // Keep the CPU-only bracket on the normal live cadence. The server already auto-readies rooms
  // with no active humans, so completion must wait for the real deciding game of the final.
  const allOut = room.live_state?.allHumansEliminated === true || humansEliminatedNow
  if (decidingRound && !tournamentComplete) {
    const nextIds = seedOrderPairingIds(advancingPlayerIds, leagueKnockoutSeedOrder(room, participants, shape, schedule, room.live_state?.table))
    bracket = upsertBracketRound(bracket, previewBracketRound(continentalKnockoutLabel(advancingPlayerIds.length), nextIds, playersById))
  }
  return {
    roundNumber,
    label: stage.leg ? continentalLegLabel(stage.label, stage.leg) : stage.label,
    createdAt: new Date().toISOString(),
    status: 'complete',
    phase: tournamentComplete ? 'finished' : 'knockout',
    knockoutStageLabel: stage.label,
    knockoutLeg: stage.leg ?? undefined,
    speed,
    fixtures,
    readyPlayerIds: [],
    holdMs: multiplayerLiveHoldMs(fixtures),
    advancingPlayerIds,
    eliminatedPlayerIds,
    eliminationLabels,
    humanEliminationPhase: humansEliminatedNow ? 'knockout' : room.live_state?.humanEliminationPhase,
    humanEliminationLabel: humansEliminatedNow ? stage.label : room.live_state?.humanEliminationLabel,
    allHumansEliminated: allOut || undefined,
    tournamentComplete: tournamentComplete || undefined,
    championPlayerId,
    championName,
    table: room.live_state?.table,
    ...(room.live_state?.groups ? { groups: room.live_state.groups } : {}),
    scorers,
    assists,
    bracket,
    duration: maxFixtureDuration(fixtures),
  }
}

function buildCopaDoBrasilRound(
  room: MultiplayerRoom,
  participants: MultiplayerPlayer[],
  speed: MultiplayerLiveSpeed,
  roundNumber: number,
): MultiplayerLiveState | null {
  if (participants.length !== COPA_DO_BRASIL_FIELD_SIZE) return null
  const stage = copaDoBrasilStage(room.current_round)
  if (!stage) return null
  const playersById = byPlayerId(participants)
  const fieldIds = copaDoBrasilFieldIds(room, participants, playersById, stage)
  const field = playersForIds(fieldIds, playersById)
  if (field.length !== fieldIds.length || field.length < 2 || field.length % 2 !== 0) return null
  const pairs = pairAdjacent(field)
  const fixtures = pairs.map((pair, index) => {
    const tieId = continentalTieId(room, stage.label, index)
    if (!stage.twoLegged) return fixtureFor(room, roundNumber, [pair[1], pair[0]], index, {
      knockout: true,
      neutral: room.current_round === 12,
    })
    if (stage.leg === 1) return fixtureFor(room, roundNumber, [pair[1], pair[0]], index, { tieId, tieLeg: 1 })
    const firstLeg = continentalFirstLegFixture(room, stage.label, tieId, index)
    return firstLeg
      ? fixtureFor(room, roundNumber, pair, index, { tieId, tieLeg: 2, aggregateFirstLeg: firstLeg })
      : null
  }).filter((fixture): fixture is MultiplayerLiveFixture => !!fixture)
  if (fixtures.length !== pairs.length) return null
  let scorers = updateScorers(room.live_state?.scorers, fixtures)
  let assists = updateAssists(room.live_state?.assists, fixtures)
  const decidingRound = !stage.twoLegged || stage.leg === 2
  const advancingPlayerIds = decidingRound
    ? fixtures.map((fixture) => fixture.winnerPlayerId).filter((id): id is string => !!id)
    : fieldIds
  const eliminatedPlayerIds = decidingRound
    ? fieldIds.filter((id) => !advancingPlayerIds.includes(id))
    : undefined
  const eliminationLabels = eliminationLabelsFor(room.live_state?.eliminationLabels, eliminatedPlayerIds, stage.label)
  const roundFixtures = stage.leg === 2
    ? pairs.flatMap((_, index) => {
      const tieId = continentalTieId(room, stage.label, index)
      const firstLeg = continentalFirstLegFixture(room, stage.label, tieId, index)
      return [firstLeg, bracketFixtureFromLive(fixtures[index])].filter((fixture): fixture is MultiplayerBracketFixture => !!fixture)
    })
    : fixtures.map(bracketFixtureFromLive)
  let bracket = upsertBracketRound(room.live_state?.bracket, { label: stage.label, fixtures: roundFixtures })
  let tournamentComplete = decidingRound && room.current_round === 12 && advancingPlayerIds.length === 1
  let { championPlayerId, championName } = tournamentComplete
    ? championFor(advancingPlayerIds, playersById)
    : { championPlayerId: null, championName: null }
  const remainingIds = decidingRound
    ? copaDoBrasilRemainingIds(participants, room.current_round, advancingPlayerIds)
    : fieldIds
  const allOut = decidingRound && !tournamentComplete && allHumansEliminated(remainingIds, humanIds(participants))
  let previousScorers: MultiplayerScorerRow[] | undefined
  let previousAssists: MultiplayerAssistRow[] | undefined
  if (allOut) {
    const sim = simulateRemainingCopaDoBrasil(
      room,
      advancingPlayerIds,
      participants,
      playersById,
      room.current_round + 1,
      bracket,
      scorers,
      assists,
    )
    bracket = sim.bracket
    scorers = sim.scorers
    assists = sim.assists
    previousScorers = room.live_state?.scorers ?? []
    previousAssists = room.live_state?.assists ?? []
    championPlayerId = sim.championPlayerId
    championName = sim.championName
    tournamentComplete = true
  }
  return {
    roundNumber,
    label: stage.leg ? continentalLegLabel(stage.label, stage.leg) : stage.label,
    createdAt: new Date().toISOString(),
    status: 'complete',
    phase: tournamentComplete ? 'finished' : 'knockout',
    knockoutStageLabel: stage.label,
    knockoutLeg: stage.leg ?? undefined,
    speed,
    fixtures,
    readyPlayerIds: [],
    holdMs: multiplayerLiveHoldMs(fixtures),
    advancingPlayerIds,
    eliminatedPlayerIds,
    eliminationLabels,
    humanEliminationPhase: allOut ? 'knockout' : room.live_state?.humanEliminationPhase,
    humanEliminationLabel: allOut ? stage.label : room.live_state?.humanEliminationLabel,
    allHumansEliminated: allOut || undefined,
    tournamentComplete: tournamentComplete || undefined,
    championPlayerId,
    championName,
    scorers,
    assists,
    previousScorers,
    previousAssists,
    bracket,
    duration: maxFixtureDuration(fixtures),
  }
}

function buildContinentalKnockoutRound(
  room: MultiplayerRoom,
  participants: MultiplayerPlayer[],
  speed: MultiplayerLiveSpeed,
  roundNumber: number,
): MultiplayerLiveState | null {
  const playersById = byPlayerId(participants)
  const previousAdvancing = room.live_state?.advancingPlayerIds ?? []
  const knockoutPlayers = continentalKnockoutPlayers(room, playersById)
  if (knockoutPlayers.length < 2 || knockoutPlayers.length % 2 !== 0) return null
  const label = continentalKnockoutLabel(previousAdvancing.length)
  const leg = continentalKnockoutLeg(room, previousAdvancing.length, label)
  const pairs = pairAdjacent(knockoutPlayers)
  const fixtures = pairs.map((pair, index) => {
    if (leg === 1) {
      return fixtureFor(room, roundNumber, [pair[1], pair[0]], index, {
        tieId: continentalTieId(room, label, index),
        tieLeg: 1,
      })
    }
    if (leg === 2) {
      const tieId = continentalTieId(room, label, index)
      const firstLeg = continentalFirstLegFixture(room, label, tieId, index)
      return firstLeg
        ? fixtureFor(room, roundNumber, pair, index, {
          tieId,
          tieLeg: 2,
          aggregateFirstLeg: firstLeg,
        })
        : null
    }
    return fixtureFor(room, roundNumber, pair, index, { knockout: true, neutral: true })
  }).filter((fixture): fixture is MultiplayerLiveFixture => !!fixture)
  if (fixtures.length !== pairs.length) return null
  let scorers = updateScorers(room.live_state?.scorers, fixtures)
  let assists = updateAssists(room.live_state?.assists, fixtures)
  const decidingRound = leg !== 1
  const fixtureWinners = decidingRound
    ? fixtures.map((fixture) => fixture.winnerPlayerId).filter((id): id is string => !!id)
    : []
  const championsPlayoff = playoffKnockoutField(room, previousAdvancing.length)
  const advancingPlayerIds = decidingRound
    ? championsPlayoff
      ? knockoutRoundOf16Ids(room, previousAdvancing, fixtureWinners)
      : fixtureWinners
    : previousAdvancing
  const eliminatedPlayerIds = decidingRound
    ? fixtures
      .flatMap((fixture) => [fixture.homePlayerId, fixture.awayPlayerId])
      .filter((id) => !advancingPlayerIds.includes(id))
    : undefined
  const eliminationLabels = eliminationLabelsFor(room.live_state?.eliminationLabels, eliminatedPlayerIds, label)
  const roundFixtures = leg === 2
    ? pairs.flatMap((_, index) => {
      const tieId = continentalTieId(room, label, index)
      const firstLeg = continentalFirstLegFixture(room, label, tieId, index)
      const secondLeg = fixtures[index]
      return [firstLeg, secondLeg ? bracketFixtureFromLive(secondLeg) : null].filter((fixture): fixture is MultiplayerBracketFixture => !!fixture)
    })
    : fixtures.map(bracketFixtureFromLive)
  let bracket = upsertBracketRound(room.live_state?.bracket, { label, fixtures: roundFixtures })
  const humans = humanIds(participants)
  const allOut = decidingRound && allHumansEliminated(advancingPlayerIds, humans)
  let tournamentComplete = decidingRound && advancingPlayerIds.length === 1
  let { championPlayerId, championName } = tournamentComplete
    ? championFor(advancingPlayerIds, playersById)
    : { championPlayerId: null, championName: null }
  let previousScorers: MultiplayerScorerRow[] | undefined
  let previousAssists: MultiplayerAssistRow[] | undefined
  if (!tournamentComplete && allOut) {
    const sim = simulateRemainingContinental(room, advancingPlayerIds, playersById, roundNumber + 1, bracket, scorers, assists)
    bracket = sim.bracket
    scorers = sim.scorers
    assists = sim.assists
    previousScorers = room.live_state?.scorers ?? []
    previousAssists = room.live_state?.assists ?? []
    championPlayerId = sim.championPlayerId
    championName = sim.championName
    tournamentComplete = true
  } else if (decidingRound && !tournamentComplete) {
    bracket = upsertBracketRound(bracket, previewBracketRound(continentalKnockoutLabel(advancingPlayerIds.length), advancingPlayerIds, playersById))
  }
  return {
    roundNumber,
    label: leg ? continentalLegLabel(label, leg) : label,
    createdAt: new Date().toISOString(),
    status: 'complete',
    phase: tournamentComplete ? 'finished' : 'knockout',
    knockoutStageLabel: label,
    knockoutLeg: leg ?? undefined,
    speed,
    fixtures,
    readyPlayerIds: [],
    holdMs: multiplayerLiveHoldMs(fixtures),
    advancingPlayerIds,
    eliminatedPlayerIds,
    eliminationLabels,
    humanEliminationPhase: allOut ? 'knockout' : room.live_state?.humanEliminationPhase,
    humanEliminationLabel: allOut ? label : room.live_state?.humanEliminationLabel,
    allHumansEliminated: allOut || undefined,
    tournamentComplete,
    championPlayerId,
    championName,
    groups: room.live_state?.groups,
    table: room.live_state?.table,
    scorers,
    assists,
    previousScorers,
    previousAssists,
    bracket,
    duration: maxFixtureDuration(fixtures),
  }
}

function buildLibertadoresGroupRound(
  room: MultiplayerRoom,
  participants: MultiplayerPlayer[],
  speed: MultiplayerLiveSpeed,
  roundNumber: number,
): MultiplayerLiveState | null {
  const fieldSize = libertadoresFieldSize(room)
  if (participants.length !== fieldSize || room.current_round >= LIBERTADORES_GROUP_ROUNDS) return null
  const playersById = byPlayerId(participants)
  const groups = buildLibertadoresGroups(room, participants)
  const fixtures = groupStageFixtures(room, groups, playersById, roundNumber, libertadoresGroupFixtures())
  if (fixtures.length !== groups.length * (LIBERTADORES_GROUP_SIZE / 2)) return null
  const updatedGroups = applyGroupStageFixtures(groups, fixtures)
  const sudamericana = room.competition === 'sudamericana'
  const advancingPlayerIds = room.current_round === LIBERTADORES_GROUP_ROUNDS - 1
    ? sudamericana ? sudamericanaQualifiers(updatedGroups) : libertadoresQualifiers(updatedGroups)
    : undefined
  if (advancingPlayerIds && advancingPlayerIds.length !== (sudamericana ? fieldSize * 3 / 4 : fieldSize / 2)) return null
  const eliminatedPlayerIds = advancingPlayerIds
    ? participants.map((player) => player.id).filter((id) => !advancingPlayerIds.includes(id))
    : undefined
  const eliminationLabels = eliminationLabelsFor(room.live_state?.eliminationLabels, eliminatedPlayerIds, 'grupos')
  const scorers = updateScorers(room.live_state?.scorers, fixtures)
  const assists = updateAssists(room.live_state?.assists, fixtures)
  let bracket = room.live_state?.bracket
  let complete = false
  let allOut = false
  let championPlayerId: string | null = null
  let championName: string | null = null
  let nextScorers = scorers
  let nextAssists = assists
  let previousScorers: MultiplayerScorerRow[] | undefined
  let previousAssists: MultiplayerAssistRow[] | undefined
  if (advancingPlayerIds) {
    bracket = upsertBracketRound(bracket, sudamericana
      ? previewBracketRound('play-off', sudamericanaPlayoffFieldIds(advancingPlayerIds), playersById)
      : previewBracketRound(continentalKnockoutLabel(advancingPlayerIds.length), advancingPlayerIds, playersById))
    allOut = allHumansEliminated(advancingPlayerIds, humanIds(participants))
    if (allOut) {
      const sim = simulateRemainingContinental(room, advancingPlayerIds, playersById, roundNumber + 1, bracket, scorers, assists)
      bracket = sim.bracket
      nextScorers = sim.scorers
      nextAssists = sim.assists
      previousScorers = room.live_state?.scorers ?? []
      previousAssists = room.live_state?.assists ?? []
      championPlayerId = sim.championPlayerId
      championName = sim.championName
      complete = true
    }
  }
  return {
    roundNumber,
    label: `Grupos · ${room.current_round + 1}ª rodada`,
    createdAt: new Date().toISOString(),
    status: 'complete',
    phase: complete ? 'finished' : 'groups',
    speed,
    fixtures,
    readyPlayerIds: [],
    holdMs: multiplayerLiveHoldMs(fixtures),
    advancingPlayerIds,
    eliminatedPlayerIds,
    eliminationLabels,
    humanEliminationPhase: allOut ? 'groups' : room.live_state?.humanEliminationPhase,
    humanEliminationLabel: allOut ? 'grupos' : room.live_state?.humanEliminationLabel,
    allHumansEliminated: allOut || undefined,
    tournamentComplete: complete || undefined,
    championPlayerId,
    championName,
    groups: updatedGroups,
    scorers: nextScorers,
    assists: nextAssists,
    previousScorers,
    previousAssists,
    bracket,
    duration: maxFixtureDuration(fixtures),
  }
}

function buildSingleRoundRobinGroupRound(
  room: MultiplayerRoom,
  participants: MultiplayerPlayer[],
  speed: MultiplayerLiveSpeed,
  roundNumber: number,
  config: {
    fieldSize: number
    groupCount: number
    groupSize: number
    groupRounds: number
    qualifierCount: number
    eliminationLabel: string
    buildGroups: (room: MultiplayerRoom, participants: MultiplayerPlayer[]) => MultiplayerGroupState[]
    qualifiers: (
      room: MultiplayerRoom,
      groups: MultiplayerGroupState[],
      playersById: Map<string, MultiplayerPlayer>,
    ) => string[]
  },
): MultiplayerLiveState | null {
  if (participants.length !== config.fieldSize || room.current_round >= config.groupRounds) return null
  const playersById = byPlayerId(participants)
  const groups = config.buildGroups(room, participants)
  const fixtures = groupStageFixtures(room, groups, playersById, roundNumber, singleRoundRobin(config.groupSize))
  if (fixtures.length !== config.groupCount * (config.groupSize / 2)) return null
  const updatedGroups = applyGroupStageFixtures(groups, fixtures)
  const advancingPlayerIds = room.current_round === config.groupRounds - 1
    ? config.qualifiers(room, updatedGroups, playersById)
    : undefined
  if (advancingPlayerIds && advancingPlayerIds.length !== config.qualifierCount) return null
  const eliminatedPlayerIds = advancingPlayerIds
    ? participants.map((player) => player.id).filter((id) => !advancingPlayerIds.includes(id))
    : undefined
  const eliminationLabels = eliminationLabelsFor(room.live_state?.eliminationLabels, eliminatedPlayerIds, config.eliminationLabel)
  const scorers = updateScorers(room.live_state?.scorers, fixtures)
  const assists = updateAssists(room.live_state?.assists, fixtures)
  let bracket = room.live_state?.bracket
  let complete = false
  let allOut = false
  let championPlayerId: string | null = null
  let championName: string | null = null
  let nextScorers = scorers
  let nextAssists = assists
  let previousScorers: MultiplayerScorerRow[] | undefined
  let previousAssists: MultiplayerAssistRow[] | undefined
  if (advancingPlayerIds) {
    bracket = appendPreviewBracket(upsertBracketRound(bracket, null), advancingPlayerIds, playersById)
    allOut = allHumansEliminated(advancingPlayerIds, humanIds(participants))
    if (allOut) {
      const sim = simulateRemainingSingleLegKnockout(room, advancingPlayerIds, playersById, roundNumber + 1, bracket, scorers, assists)
      bracket = sim.bracket
      nextScorers = sim.scorers
      nextAssists = sim.assists
      previousScorers = room.live_state?.scorers ?? []
      previousAssists = room.live_state?.assists ?? []
      championPlayerId = sim.championPlayerId
      championName = sim.championName
      complete = true
    }
  }
  return {
    roundNumber,
    label: `Grupos · ${room.current_round + 1}ª rodada`,
    createdAt: new Date().toISOString(),
    status: 'complete',
    phase: complete ? 'finished' : 'groups',
    speed,
    fixtures,
    readyPlayerIds: [],
    holdMs: multiplayerLiveHoldMs(fixtures),
    advancingPlayerIds,
    eliminatedPlayerIds,
    eliminationLabels,
    humanEliminationPhase: allOut ? 'groups' : room.live_state?.humanEliminationPhase,
    humanEliminationLabel: allOut ? config.eliminationLabel : room.live_state?.humanEliminationLabel,
    allHumansEliminated: allOut || undefined,
    tournamentComplete: complete || undefined,
    championPlayerId,
    championName,
    groups: updatedGroups,
    scorers: nextScorers,
    assists: nextAssists,
    previousScorers,
    previousAssists,
    bracket,
    duration: maxFixtureDuration(fixtures),
  }
}

interface SingleRoundRobinCompetitionConfig {
  fieldSize: number
  groupCount: number
  groupSize: number
  groupRounds: number
  qualifierCount: number
  eliminationLabel: string
  buildGroups: (room: MultiplayerRoom, participants: MultiplayerPlayer[]) => MultiplayerGroupState[]
  qualifiers: (
    room: MultiplayerRoom,
    groups: MultiplayerGroupState[],
    playersById: Map<string, MultiplayerPlayer>,
  ) => string[]
}

function singleRoundRobinCompetitionConfig(room: MultiplayerRoom): SingleRoundRobinCompetitionConfig | null {
  if (room.competition === 'euro') {
    return {
      fieldSize: EURO_FIELD_SIZE,
      groupCount: EURO_GROUP_COUNT,
      groupSize: EURO_GROUP_SIZE,
      groupRounds: EURO_GROUP_ROUNDS,
      qualifierCount: 16,
      eliminationLabel: 'grupos',
      buildGroups: buildEuroGroups,
      qualifiers: (_currentRoom, groups) => euroQualifiers(groups),
    }
  }
  if (room.competition === 'copaamerica') {
    return {
      fieldSize: COPA_AMERICA_FIELD_SIZE,
      groupCount: COPA_AMERICA_GROUP_COUNT,
      groupSize: COPA_AMERICA_GROUP_SIZE,
      groupRounds: COPA_AMERICA_GROUP_ROUNDS,
      qualifierCount: 8,
      eliminationLabel: 'grupos',
      buildGroups: buildCopaAmericaGroups,
      qualifiers: (_currentRoom, groups) => pairedGroupQualifiers(groups, COPA_AMERICA_GROUP_COUNT),
    }
  }
  if (room.competition === 'clubworldcup') {
    return {
      fieldSize: CLUB_WORLD_CUP_FIELD_SIZE,
      groupCount: CLUB_WORLD_CUP_GROUP_COUNT,
      groupSize: CLUB_WORLD_CUP_GROUP_SIZE,
      groupRounds: CLUB_WORLD_CUP_GROUP_ROUNDS,
      qualifierCount: 16,
      eliminationLabel: 'grupos',
      buildGroups: buildClubWorldCupGroups,
      qualifiers: (_currentRoom, groups) => pairedGroupQualifiers(groups, CLUB_WORLD_CUP_GROUP_COUNT),
    }
  }
  if (isWorldCupMultiplayerCompetition(room.competition)) {
    return {
      fieldSize: 48,
      groupCount: WORLD_CUP_GROUP_COUNT,
      groupSize: WORLD_CUP_GROUP_SIZE,
      groupRounds: WORLD_CUP_GROUP_ROUNDS,
      qualifierCount: 32,
      eliminationLabel: 'groups',
      buildGroups: buildWorldCupGroups,
      qualifiers: worldCupQualifiers,
    }
  }
  return null
}

export function nextMultiplayerRoundAvailable(room: MultiplayerRoom, players: MultiplayerPlayer[]): boolean {
  if (room.live_state?.tournamentComplete) return false
  const participants = confirmedPlayers(players)
  const weekendFormat = weekendRoomFormat(room)
  if (weekendFormat) return weekendRotationRoundAvailable(room, participants, weekendFormat)
  if (isWeekendKnockoutRoom(room)) return participants.length === 32 && room.current_round < 10
  const leagueKnockout = leagueKnockoutRoomShape(room)
  if (leagueKnockout) {
    if (participants.length !== leagueKnockout.fieldSize || room.current_round >= leagueKnockoutTotalRounds(leagueKnockout)) return false
    return room.current_round < leagueKnockout.leagueRounds || (room.live_state?.advancingPlayerIds?.length ?? 0) >= 2
  }
  if (room.competition === 'copadobrasil') {
    return participants.length === COPA_DO_BRASIL_FIELD_SIZE && room.current_round < 13 && !!copaDoBrasilStage(room.current_round)
  }
  if (isRoundRobinMultiplayerCompetition(room.competition)) {
    return participants.length >= 2 && participants.length % 2 === 0 && room.current_round < doubleRoundRobin(participants.length).length
  }
  if (room.competition === 'champions') {
    if (participants.length !== CHAMPIONS_FIELD_SIZE) return false
    if (room.current_round < CHAMPIONS_LEAGUE_PHASE_ROUNDS) return true
    const advancing = room.live_state?.advancingPlayerIds ?? []
    return advancing.length >= 2 && advancing.length % 2 === 0
  }
  if (playsLibertadoresFormat(room)) {
    if (participants.length !== libertadoresFieldSize(room)) return false
    if (room.current_round < LIBERTADORES_GROUP_ROUNDS) return true
    const advancing = room.live_state?.advancingPlayerIds ?? []
    return advancing.length >= 2 && advancing.length % 2 === 0
  }
  const groupConfig = singleRoundRobinCompetitionConfig(room)
  if (!groupConfig || participants.length !== groupConfig.fieldSize) return false
  if (room.current_round < groupConfig.groupRounds) return true
  const advancing = room.live_state?.advancingPlayerIds ?? []
  return advancing.length >= 2 && advancing.length % 2 === 0
}

export function nextMultiplayerRoundLabel(room: MultiplayerRoom): string {
  const weekendFormat = weekendRoomFormat(room)
  if (weekendFormat) return weekendRotationRoundLabel(room, weekendFormat)
  if (isWeekendKnockoutRoom(room)) {
    const label = continentalKnockoutLabel(room.live_state?.advancingPlayerIds?.length ?? 32)
    return continentalLegLabel(label, continentalKnockoutLeg(room, 32, label) ?? 1)
  }
  const leagueKnockout = leagueKnockoutRoomShape(room)
  if (leagueKnockout) {
    if (room.current_round < leagueKnockout.leagueRounds) return `Rodada ${room.current_round + 1}`
    const stage = leagueKnockoutStage(leagueKnockout, room.current_round)
    if (!stage) return 'Campeão definido'
    return stage.leg ? continentalLegLabel(stage.label, stage.leg) : stage.label
  }
  if (room.competition === 'copadobrasil') {
    const stage = copaDoBrasilStage(room.current_round)
    if (!stage) return 'Campeão definido'
    return stage.leg ? continentalLegLabel(stage.label, stage.leg) : stage.label
  }
  if (isRoundRobinMultiplayerCompetition(room.competition)) return `Rodada ${room.current_round + 1}`
  if (room.competition === 'champions') {
    if (room.current_round < CHAMPIONS_LEAGUE_PHASE_ROUNDS) return `Fase de liga · ${room.current_round + 1}ª rodada`
    const fieldSize = room.live_state?.advancingPlayerIds?.length ?? 0
    const label = continentalKnockoutLabel(fieldSize)
    const leg = continentalKnockoutLeg(room, fieldSize, label)
    return leg ? continentalLegLabel(label, leg) : label
  }
  if (playsLibertadoresFormat(room)) {
    if (room.current_round < LIBERTADORES_GROUP_ROUNDS) return `Grupos · ${room.current_round + 1}ª rodada`
    const fieldSize = room.live_state?.advancingPlayerIds?.length ?? 0
    const label = continentalKnockoutLabel(fieldSize)
    const leg = continentalKnockoutLeg(room, fieldSize, label)
    return leg ? continentalLegLabel(label, leg) : label
  }
  const groupConfig = singleRoundRobinCompetitionConfig(room)
  if (groupConfig && room.current_round < groupConfig.groupRounds) return `Grupos · ${room.current_round + 1}ª rodada`
  const fieldSize = room.live_state?.advancingPlayerIds?.length ?? 0
  return fieldSize >= 2 ? worldCupKnockoutLabel(fieldSize) : 'Campeão definido'
}

export function nextMultiplayerOpponent(
  room: MultiplayerRoom | null,
  players: MultiplayerPlayer[],
  meId: string | undefined,
  options: { revealKnockout?: boolean } = {},
): MultiplayerPlayer | null {
  if (!room || !meId) return null
  const participants = confirmedPlayers(players)
  if (participants.length < 2) return null
  const weekendFormat = weekendRoomFormat(room)
  if (weekendFormat) return weekendRotationOpponent(room, participants, meId, weekendFormat, options)
  if (isWeekendKnockoutRoom(room)) {
    if (room.status === 'live' && !options.revealKnockout) return null
    const ids = room.live_state?.advancingPlayerIds ?? weekendBracketIds(room, participants)
    const index = ids.indexOf(meId)
    return index < 0 ? null : participants.find((player) => player.id === ids[index ^ 1]) ?? null
  }
  const leagueKnockout = leagueKnockoutRoomShape(room)
  if (leagueKnockout) {
    if (participants.length !== leagueKnockout.fieldSize) return null
    const schedule = leagueKnockoutSchedule(room, participants, leagueKnockout)
    if (room.current_round < leagueKnockout.leagueRounds) {
      const fixture = leagueKnockoutPairings(room, participants, schedule)
        .find(([home, away]) => home.id === meId || away.id === meId)
      if (!fixture) return null
      return fixture[0].id === meId ? fixture[1] : fixture[0]
    }
    if (room.status === 'live' && !options.revealKnockout) return null
    const field = playersForIds(leagueKnockoutFieldIds(room, participants, leagueKnockout, schedule), byPlayerId(participants))
    const pair = pairAdjacent(field).find(([home, away]) => home.id === meId || away.id === meId)
    return pair ? (pair[0].id === meId ? pair[1] : pair[0]) : null
  }
  if (room.competition === 'copadobrasil') {
    if (participants.length !== COPA_DO_BRASIL_FIELD_SIZE) return null
    if (room.status === 'live' && !options.revealKnockout) return null
    const playersById = byPlayerId(participants)
    const stage = copaDoBrasilStage(room.current_round)
    if (!stage) return null
    const field = playersForIds(copaDoBrasilFieldIds(room, participants, playersById, stage), playersById)
    const pair = pairAdjacent(field).find(([home, away]) => home.id === meId || away.id === meId)
    return pair ? (pair[0].id === meId ? pair[1] : pair[0]) : null
  }
  if (isRoundRobinMultiplayerCompetition(room.competition)) {
    if (participants.length % 2 !== 0) return null
    const schedule = doubleRoundRobin(participants.length)
    const roundIndex = Math.min(schedule.length - 1, Math.max(0, room.current_round))
    const fixture = schedule[roundIndex]?.find((f) => participants[f.home]?.id === meId || participants[f.away]?.id === meId)
    if (!fixture) return null
    const opponentIndex = participants[fixture.home]?.id === meId ? fixture.away : fixture.home
    return participants[opponentIndex] ?? null
  }

  if (room.competition === 'champions') {
    if (participants.length !== CHAMPIONS_FIELD_SIZE) return null
    const playersById = byPlayerId(participants)
    if (room.current_round < CHAMPIONS_LEAGUE_PHASE_ROUNDS) {
      const fixture = championsLeaguePairings(room, participants).find(([home, away]) => home.id === meId || away.id === meId)
      if (!fixture) return null
      return fixture[0].id === meId ? fixture[1] : fixture[0]
    }
    if (room.status === 'live' && !options.revealKnockout) return null
    const advancingIds = room.live_state?.advancingPlayerIds ?? []
    if (advancingIds.length === 24 && advancingIds.slice(0, 8).includes(meId)) return null
    const fieldIds = championsKnockoutFieldIds(room)
    const index = fieldIds.indexOf(meId)
    if (index < 0) return null
    const opponentId = index % 2 === 0 ? fieldIds[index + 1] : fieldIds[index - 1]
    return opponentId ? playersById.get(opponentId) ?? null : null
  }

  if (playsLibertadoresFormat(room)) {
    if (participants.length !== libertadoresFieldSize(room)) return null
    const playersById = byPlayerId(participants)
    if (room.current_round < LIBERTADORES_GROUP_ROUNDS) {
      const groups = buildLibertadoresGroups(room, participants)
      const group = groups.find((entry) => entry.playerIds.includes(meId))
      if (!group) return null
      const localRound = libertadoresGroupFixtures()[Math.min(LIBERTADORES_GROUP_ROUNDS - 1, Math.max(0, room.current_round))]
      const meIndex = group.playerIds.indexOf(meId)
      const fixture = localRound.find((entry) => entry.home === meIndex || entry.away === meIndex)
      if (!fixture) return null
      const opponentId = group.playerIds[fixture.home === meIndex ? fixture.away : fixture.home]
      return playersById.get(opponentId) ?? null
    }
    if (room.status === 'live' && !options.revealKnockout) return null
    const advancing = room.live_state?.advancingPlayerIds ?? []
    // A Sudamericana group winner waits in the round of 16 while the play-off is played.
    if (playoffKnockoutField(room, advancing.length) && advancing.slice(0, 8).includes(meId)) return null
    const advancingIds = championsKnockoutFieldIds(room)
    const index = advancingIds.indexOf(meId)
    if (index < 0) return null
    const opponentId = index % 2 === 0 ? advancingIds[index + 1] : advancingIds[index - 1]
    return opponentId ? playersById.get(opponentId) ?? null : null
  }

  const groupConfig = singleRoundRobinCompetitionConfig(room)
  if (!groupConfig || participants.length !== groupConfig.fieldSize) return null
  const playersById = byPlayerId(participants)
  if (room.current_round < groupConfig.groupRounds) {
    const groups = groupConfig.buildGroups(room, participants)
    const group = groups.find((entry) => entry.playerIds.includes(meId))
    if (!group) return null
    const localRound = singleRoundRobin(groupConfig.groupSize)[Math.min(groupConfig.groupRounds - 1, Math.max(0, room.current_round))]
    const meIndex = group.playerIds.indexOf(meId)
    const fixture = localRound.find((entry) => entry.home === meIndex || entry.away === meIndex)
    if (!fixture) return null
    const opponentId = group.playerIds[fixture.home === meIndex ? fixture.away : fixture.home]
    return playersById.get(opponentId) ?? null
  }

  if (room.status === 'live' && !options.revealKnockout) return null
  const advancingIds = room.live_state?.advancingPlayerIds ?? []
  const index = advancingIds.indexOf(meId)
  if (index < 0) return null
  const opponentId = index % 2 === 0 ? advancingIds[index + 1] : advancingIds[index - 1]
  return opponentId ? playersById.get(opponentId) ?? null : null
}

// Standard bracket seed positions separate human seeds across halves and quarters.
// The persisted flag keeps already-started rooms on their original draw for replay parity.
function weekendBracketIds(room: MultiplayerRoom, participants: MultiplayerPlayer[], size = 32): string[] {
  const rng = mulberry32(room.seed)
  if (!room.settings?.weekendSeededHumans || participants.length !== size) return shuffle(playerIds(participants), rng)
  const seeds = [
    ...shuffle(participants.filter(player => !player.is_cpu), rng),
    ...shuffle(participants.filter(player => player.is_cpu), rng),
  ]
  let positions = [1, 2]
  while (positions.length < size) {
    const complement = positions.length * 2 + 1
    positions = positions.flatMap(seed => [seed, complement - seed])
  }
  return positions.map(seed => seeds[seed - 1].id)
}

export function buildMultiplayerLiveRound(
  room: MultiplayerRoom,
  players: MultiplayerPlayer[],
  speed: MultiplayerLiveSpeed = 'normal',
): MultiplayerLiveState | null {
  const participants = confirmedPlayers(players)
  if (participants.length < 2) return null
  const roundNumber = room.current_round + 1
  const weekendFormat = weekendRoomFormat(room)
  if (weekendFormat) return buildWeekendRotationRound(room, participants, speed, roundNumber, weekendFormat)
  if (isWeekendKnockoutRoom(room)) {
    if (participants.length !== 32 || room.current_round >= 10 || room.live_state?.tournamentComplete) return null
    const seededRoom = room.current_round === 0
      ? { ...room, live_state: { ...room.live_state, advancingPlayerIds: weekendBracketIds(room, participants) } as MultiplayerLiveState }
      : room
    return buildContinentalKnockoutRound(seededRoom, participants, speed, roundNumber)
  }
  const leagueKnockout = leagueKnockoutRoomShape(room)
  if (leagueKnockout) return buildLeagueKnockoutRound(room, participants, speed, roundNumber, leagueKnockout)
  if (room.competition === 'copadobrasil') {
    return buildCopaDoBrasilRound(room, participants, speed, roundNumber)
  }
  if (isRoundRobinMultiplayerCompetition(room.competition)) {
    if (participants.length % 2 !== 0) return null
    const scheduleLength = doubleRoundRobin(participants.length).length
    if (room.current_round >= scheduleLength) return null
    const fixtures = roundRobinPairings(room, participants).map((pair, index) => fixtureFor(room, roundNumber, pair, index))
    let table = room.live_state?.table?.length ? room.live_state.table : emptyMultiplayerRows(playerIds(participants))
    // room.engine_version is immutable server state. It keeps a room on one standings rule even if
    // the app deploys the gate while that room is between rounds; legacy snapshots omit it and stay off.
    for (const fixture of fixtures) {
      table = applyFixtureRows(playerIds(participants), table, fixture, room.league, room.engine_version)
    }
    return {
      roundNumber,
      label: `Rodada ${roundNumber}`,
      createdAt: new Date().toISOString(),
      status: 'complete',
      phase: 'league',
      speed,
      fixtures,
      readyPlayerIds: [],
      holdMs: multiplayerLiveHoldMs(fixtures),
      table,
      scorers: updateScorers(room.live_state?.scorers, fixtures),
      assists: updateAssists(room.live_state?.assists, fixtures),
      duration: maxFixtureDuration(fixtures),
    }
  }

  if (room.competition === 'champions') {
    if (participants.length !== CHAMPIONS_FIELD_SIZE) return null
    const playersById = byPlayerId(participants)
    const ids = playerIds(participants)
    if (room.current_round < CHAMPIONS_LEAGUE_PHASE_ROUNDS) {
      const fixtures = championsLeaguePairings(room, participants).map((pair, index) => fixtureFor(room, roundNumber, pair, index))
      let table = room.live_state?.table?.length ? room.live_state.table : emptyMultiplayerRows(ids)
      for (const fixture of fixtures) table = applyFixtureRows(ids, table, fixture)
      const scorers = updateScorers(room.live_state?.scorers, fixtures)
      const assists = updateAssists(room.live_state?.assists, fixtures)
      const advancingPlayerIds = room.current_round === CHAMPIONS_LEAGUE_PHASE_ROUNDS - 1
        ? championsQualifiers(table, participants)
        : undefined
      const eliminatedPlayerIds = advancingPlayerIds
        ? participants.map((player) => player.id).filter((id) => !advancingPlayerIds.includes(id))
        : undefined
      const eliminationLabels = eliminationLabelsFor(room.live_state?.eliminationLabels, eliminatedPlayerIds, 'fase de liga')
      let bracket = room.live_state?.bracket
      let complete = false
      let allOut = false
      let championPlayerId: string | null = null
      let championName: string | null = null
      let nextScorers = scorers
      let nextAssists = assists
      let previousScorers: MultiplayerScorerRow[] | undefined
      let previousAssists: MultiplayerAssistRow[] | undefined
      if (advancingPlayerIds) {
        bracket = upsertBracketRound(bracket, previewBracketRound('play-off', championsPlayoffFieldIds(advancingPlayerIds), playersById))
        allOut = allHumansEliminated(advancingPlayerIds, humanIds(participants))
        if (allOut) {
          const sim = simulateRemainingContinental(room, advancingPlayerIds, playersById, roundNumber + 1, bracket, scorers, assists)
          bracket = sim.bracket
          nextScorers = sim.scorers
          nextAssists = sim.assists
          previousScorers = room.live_state?.scorers ?? []
          previousAssists = room.live_state?.assists ?? []
          championPlayerId = sim.championPlayerId
          championName = sim.championName
          complete = true
        }
      }
      return {
        roundNumber,
        label: `Fase de liga · ${room.current_round + 1}ª rodada`,
        createdAt: new Date().toISOString(),
        status: 'complete',
        phase: complete ? 'finished' : 'league',
        speed,
        fixtures,
        readyPlayerIds: [],
        holdMs: multiplayerLiveHoldMs(fixtures),
        advancingPlayerIds,
        eliminatedPlayerIds,
        eliminationLabels,
        humanEliminationPhase: allOut ? 'league' : room.live_state?.humanEliminationPhase,
        humanEliminationLabel: allOut ? 'fase de liga' : room.live_state?.humanEliminationLabel,
        allHumansEliminated: allOut || undefined,
        tournamentComplete: complete || undefined,
        championPlayerId,
        championName,
        table,
        scorers: nextScorers,
        assists: nextAssists,
        previousScorers,
        previousAssists,
        bracket,
        duration: maxFixtureDuration(fixtures),
      }
    }

    return buildContinentalKnockoutRound(room, participants, speed, roundNumber)
  }

  if (playsLibertadoresFormat(room)) {
    return room.current_round < LIBERTADORES_GROUP_ROUNDS
      ? buildLibertadoresGroupRound(room, participants, speed, roundNumber)
      : buildContinentalKnockoutRound(room, participants, speed, roundNumber)
  }

  const groupConfig = singleRoundRobinCompetitionConfig(room)
  if (!groupConfig || participants.length !== groupConfig.fieldSize) return null
  const playersById = byPlayerId(participants)
  if (room.current_round < groupConfig.groupRounds) {
    return buildSingleRoundRobinGroupRound(room, participants, speed, roundNumber, groupConfig)
  }

  const knockoutPlayers = singleLegKnockoutPlayers(room, playersById)
  if (knockoutPlayers.length < 2 || knockoutPlayers.length % 2 !== 0) return null
  const fixtures = pairAdjacent(knockoutPlayers).map((pair, index) => fixtureFor(room, roundNumber, pair, index, { knockout: true }))
  const fixtureWinners = fixtures.map((fixture) => fixture.winnerPlayerId).filter((id): id is string => !!id)
  const winnerOrder = isWorldCupMultiplayerCompetition(room.competition)
    ? FIFA_2026_KNOCKOUT_WINNER_ORDER[knockoutPlayers.length]
    : undefined
  const advancingPlayerIds = winnerOrder?.every((index) => !!fixtureWinners[index])
    ? winnerOrder.map((index) => fixtureWinners[index])
    : fixtureWinners
  const eliminatedPlayerIds = fixtures
    .flatMap((fixture) => [fixture.homePlayerId, fixture.awayPlayerId])
    .filter((id) => !advancingPlayerIds.includes(id))
  const eliminationLabels = eliminationLabelsFor(room.live_state?.eliminationLabels, eliminatedPlayerIds, worldCupKnockoutLabel(knockoutPlayers.length))
  let bracket = upsertBracketRound(room.live_state?.bracket, resolvedBracketRound(worldCupKnockoutLabel(knockoutPlayers.length), fixtures))
  let scorers = updateScorers(room.live_state?.scorers, fixtures)
  let assists = updateAssists(room.live_state?.assists, fixtures)
  const humans = humanIds(participants)
  const allOut = allHumansEliminated(advancingPlayerIds, humans)
  let tournamentComplete = advancingPlayerIds.length === 1
  let { championPlayerId, championName } = tournamentComplete
    ? championFor(advancingPlayerIds, playersById)
    : { championPlayerId: null, championName: null }
  let previousScorers: MultiplayerScorerRow[] | undefined
  let previousAssists: MultiplayerAssistRow[] | undefined
  if (!tournamentComplete && allOut) {
    const sim = simulateRemainingSingleLegKnockout(room, advancingPlayerIds, playersById, roundNumber + 1, bracket, scorers, assists)
    bracket = sim.bracket
    scorers = sim.scorers
    assists = sim.assists
    previousScorers = room.live_state?.scorers ?? []
    previousAssists = room.live_state?.assists ?? []
    championPlayerId = sim.championPlayerId
    championName = sim.championName
    tournamentComplete = true
  } else if (!tournamentComplete) {
    bracket = appendPreviewBracket(bracket, advancingPlayerIds, playersById)
  }
  return {
    roundNumber,
    label: worldCupKnockoutLabel(knockoutPlayers.length),
    createdAt: new Date().toISOString(),
    status: 'complete',
    phase: tournamentComplete ? 'finished' : 'knockout',
    speed,
    fixtures,
    readyPlayerIds: [],
    holdMs: multiplayerLiveHoldMs(fixtures),
    advancingPlayerIds,
    eliminatedPlayerIds,
    eliminationLabels,
    humanEliminationPhase: allOut ? 'knockout' : room.live_state?.humanEliminationPhase,
    humanEliminationLabel: allOut ? worldCupKnockoutLabel(knockoutPlayers.length) : room.live_state?.humanEliminationLabel,
    allHumansEliminated: allOut || undefined,
    tournamentComplete,
    championPlayerId,
    championName,
    groups: room.live_state?.groups,
    scorers,
    assists,
    previousScorers,
    previousAssists,
    bracket,
    duration: maxFixtureDuration(fixtures),
  }
}

// ---------------------------------------------------------------------------------------------
// Weekend rotation rooms (src/weekendRotation.ts). 16 seats, one match per tie, neutral venues.
//
// knockout16   rounds 0-3: round of 16 (humans seeded apart), quarterfinals, semifinals, final.
// league16     rounds 0-14: single round robin; the table leader after round 15 is the champion.
// groups16     rounds 0-2: 4 groups of 4, single round robin. The top 2 of each group play the
//              quarterfinals (group winner against another group's runner-up, as in 0162), then
//              rounds 3-5: quarterfinals, semifinals, final.
// champions16  rounds 0-5: league phase, 6 matches against 6 different drawn opponents, one table.
//              Round 6: play-off 5th-12th, 8th-9th, 7th-10th, 6th-11th; 13th-16th are out.
//              Rounds 7-9: quarterfinals (1st vs winner 8/9, 4th vs 5/12, 2nd vs 7/10, 3rd vs
//              6/11), semifinals, final.
// A level knockout match goes straight to penalties (the room mode is copadobrasil).
// ---------------------------------------------------------------------------------------------

const WEEKEND_ROTATION_FIELD_SIZE = 16
const WEEKEND_ROTATION_GROUP_COUNT = 4
const WEEKEND_ROTATION_GROUP_SIZE = 4
const WEEKEND_ROTATION_GROUP_ROUNDS = 3
const WEEKEND_CHAMPIONS_LEAGUE_ROUNDS = 6
const WEEKEND_CHAMPIONS_QUALIFIERS = 12
// Seeds the league order and the Champions league-phase draw from the room seed, so every client
// and the server derive the same schedule. Slot order is the input, never is_cpu or names: a seat
// that a leaving human hands to a CPU must not move the schedule.
const WEEKEND_SCHEDULE_SALT = 0x57524f54

type WeekendRotationStage =
  | { kind: 'league'; matchday: number }
  | { kind: 'groups'; matchday: number }
  | { kind: 'playoff' }
  | { kind: 'knockout'; label: string; fieldSize: number }

function weekendRotationStage(format: WeekendFormat, currentRound: number): WeekendRotationStage | null {
  const rounds = WEEKEND_FORMAT_ROUNDS[format]
  if (!Number.isInteger(currentRound) || currentRound < 0 || currentRound >= rounds) return null
  if (format === 'league16') return { kind: 'league', matchday: currentRound }
  if (format === 'groups16' && currentRound < WEEKEND_ROTATION_GROUP_ROUNDS) return { kind: 'groups', matchday: currentRound }
  if (format === 'champions16') {
    if (currentRound < WEEKEND_CHAMPIONS_LEAGUE_ROUNDS) return { kind: 'league', matchday: currentRound }
    if (currentRound === WEEKEND_CHAMPIONS_LEAGUE_ROUNDS) return { kind: 'playoff' }
  }
  // The last rounds of every format are the single-leg knockout: final, semifinals, quarterfinals
  // and (knockout16 only) the round of 16.
  const fieldSize = 2 ** (rounds - currentRound)
  return { kind: 'knockout', label: worldCupKnockoutLabel(fieldSize), fieldSize }
}

function weekendScheduleDraw(room: MultiplayerRoom, participants: MultiplayerPlayer[]): { order: MultiplayerPlayer[]; championsRounds: number[] } {
  const rng = mulberry32(((room.seed >>> 0) ^ WEEKEND_SCHEDULE_SALT) >>> 0)
  const order = shuffle(participants, rng)
  const championsRounds = shuffle(Array.from({ length: participants.length - 1 }, (_, index) => index), rng)
    .slice(0, WEEKEND_CHAMPIONS_LEAGUE_ROUNDS)
  return { order, championsRounds }
}

// league16 plays the 15 rounds of one round robin. champions16 plays 6 of those rounds, so each
// team meets 6 different opponents once.
function weekendLeaguePairings(
  room: MultiplayerRoom,
  participants: MultiplayerPlayer[],
  format: WeekendFormat,
  matchday: number,
): [MultiplayerPlayer, MultiplayerPlayer][] {
  if (participants.length !== WEEKEND_ROTATION_FIELD_SIZE) return []
  const { order, championsRounds } = weekendScheduleDraw(room, participants)
  const schedule = singleRoundRobin(order.length)
  const roundIndex = format === 'champions16' ? championsRounds[matchday] : matchday
  const round = roundIndex === undefined ? undefined : schedule[roundIndex]
  return (round ?? []).map((fixture) => [order[fixture.home], order[fixture.away]])
}

function buildWeekendRotationGroups(room: MultiplayerRoom, participants: MultiplayerPlayer[]): MultiplayerGroupState[] {
  return buildCompetitionGroups(room, participants, WEEKEND_ROTATION_GROUP_COUNT, WEEKEND_ROTATION_GROUP_SIZE)
}

const WEEKEND_GROUPS_CONFIG: SingleRoundRobinCompetitionConfig = {
  fieldSize: WEEKEND_ROTATION_FIELD_SIZE,
  groupCount: WEEKEND_ROTATION_GROUP_COUNT,
  groupSize: WEEKEND_ROTATION_GROUP_SIZE,
  groupRounds: WEEKEND_ROTATION_GROUP_ROUNDS,
  qualifierCount: WEEKEND_ROTATION_FIELD_SIZE / 2,
  eliminationLabel: 'grupos',
  buildGroups: buildWeekendRotationGroups,
  // Winners and runners-up in bracket order: two teams of one group meet again only in the final.
  qualifiers: (_room, groups) => libertadoresQualifiers(groups),
}

// The 12 qualifiers are stored in table order. The play-off pairs 5th-12th, 6th-11th, 7th-10th, 8th-9th.
function weekendChampionsPlayoffIds(ranked: string[]): string[] {
  if (ranked.length !== WEEKEND_CHAMPIONS_QUALIFIERS) return []
  return [ranked[4], ranked[11], ranked[5], ranked[10], ranked[6], ranked[9], ranked[7], ranked[8]]
}

// Quarterfinals in bracket order: 1st vs winner 8/9, 4th vs 5/12, then 2nd vs 7/10, 3rd vs 6/11.
// 1st and 2nd can only meet in the final. playoffWinners follow the play-off fixture order.
function weekendChampionsQuarterfinalIds(ranked: string[], playoffWinners: (string | null | undefined)[]): string[] {
  const [w512, w611, w710, w89] = playoffWinners
  if (ranked.length !== WEEKEND_CHAMPIONS_QUALIFIERS || !w512 || !w611 || !w710 || !w89) return []
  return [ranked[0], w89, ranked[3], w512, ranked[1], w710, ranked[2], w611]
}

function weekendKnockoutFieldIds(room: MultiplayerRoom, participants: MultiplayerPlayer[], format: WeekendFormat, stage: WeekendRotationStage): string[] {
  const advancing = room.live_state?.advancingPlayerIds ?? []
  if (stage.kind === 'playoff') return weekendChampionsPlayoffIds(advancing)
  if (stage.kind !== 'knockout') return []
  if (format === 'knockout16' && room.current_round === 0) return weekendBracketIds(room, participants, WEEKEND_ROTATION_FIELD_SIZE)
  return advancing.length === stage.fieldSize ? [...advancing] : []
}

function weekendRotationRoundAvailable(room: MultiplayerRoom, participants: MultiplayerPlayer[], format: WeekendFormat): boolean {
  if (participants.length !== WEEKEND_ROTATION_FIELD_SIZE) return false
  const stage = weekendRotationStage(format, room.current_round)
  if (!stage) return false
  if (stage.kind === 'league' || stage.kind === 'groups') return true
  return weekendKnockoutFieldIds(room, participants, format, stage).length >= 2
}

function weekendRotationRoundLabel(room: MultiplayerRoom, format: WeekendFormat): string {
  const stage = weekendRotationStage(format, room.current_round)
  if (!stage || room.live_state?.tournamentComplete) return 'Campeão definido'
  if (stage.kind === 'league') return format === 'league16' ? `Rodada ${stage.matchday + 1}` : `Fase de liga · ${stage.matchday + 1}ª rodada`
  if (stage.kind === 'groups') return `Grupos · ${stage.matchday + 1}ª rodada`
  if (stage.kind === 'playoff') return 'play-off'
  return stage.label
}

function weekendRotationOpponent(
  room: MultiplayerRoom,
  participants: MultiplayerPlayer[],
  meId: string,
  format: WeekendFormat,
  options: { revealKnockout?: boolean },
): MultiplayerPlayer | null {
  if (participants.length !== WEEKEND_ROTATION_FIELD_SIZE) return null
  const stage = weekendRotationStage(format, room.current_round)
  if (!stage || room.live_state?.tournamentComplete) return null
  const playersById = byPlayerId(participants)
  if (stage.kind === 'league') {
    const pair = weekendLeaguePairings(room, participants, format, stage.matchday).find(([home, away]) => home.id === meId || away.id === meId)
    return pair ? (pair[0].id === meId ? pair[1] : pair[0]) : null
  }
  if (stage.kind === 'groups') {
    const group = buildWeekendRotationGroups(room, participants).find((entry) => entry.playerIds.includes(meId))
    if (!group) return null
    const meIndex = group.playerIds.indexOf(meId)
    const fixture = singleRoundRobin(WEEKEND_ROTATION_GROUP_SIZE)[stage.matchday]?.find((entry) => entry.home === meIndex || entry.away === meIndex)
    if (!fixture) return null
    return playersById.get(group.playerIds[fixture.home === meIndex ? fixture.away : fixture.home]) ?? null
  }
  if (room.status === 'live' && !options.revealKnockout) return null
  const fieldIds = weekendKnockoutFieldIds(room, participants, format, stage)
  const index = fieldIds.indexOf(meId)
  if (index < 0) return null
  return playersById.get(fieldIds[index ^ 1]) ?? null
}

function buildWeekendLeagueRound(
  room: MultiplayerRoom,
  participants: MultiplayerPlayer[],
  speed: MultiplayerLiveSpeed,
  roundNumber: number,
  format: WeekendFormat,
  matchday: number,
): MultiplayerLiveState | null {
  const ids = playerIds(participants)
  const playersById = byPlayerId(participants)
  const pairs = weekendLeaguePairings(room, participants, format, matchday)
  if (pairs.length !== WEEKEND_ROTATION_FIELD_SIZE / 2) return null
  const fixtures = pairs.map((pair, index) => fixtureFor(room, roundNumber, pair, index))
  let table = room.live_state?.table?.length ? room.live_state.table : emptyMultiplayerRows(ids)
  // The league tiebreakers of the engine, fixed by the room's stored engine version.
  for (const fixture of fixtures) table = applyFixtureRows(ids, table, fixture, room.league, room.engine_version)
  let scorers = updateScorers(room.live_state?.scorers, fixtures)
  let assists = updateAssists(room.live_state?.assists, fixtures)
  const common = {
    roundNumber,
    label: weekendRotationRoundLabel(room, format),
    createdAt: new Date().toISOString(),
    status: 'complete' as const,
    speed,
    fixtures,
    readyPlayerIds: [],
    holdMs: multiplayerLiveHoldMs(fixtures),
    table,
    duration: maxFixtureDuration(fixtures),
  }
  if (format === 'league16') {
    const complete = matchday === WEEKEND_FORMAT_ROUNDS.league16 - 1
    return {
      ...common,
      phase: complete ? 'finished' : 'league',
      tournamentComplete: complete || undefined,
      ...(complete ? championFor([table[0]?.playerId].filter((id): id is string => !!id), playersById) : { championPlayerId: null, championName: null }),
      scorers,
      assists,
    }
  }

  // champions16 league phase.
  const lastMatchday = matchday === WEEKEND_CHAMPIONS_LEAGUE_ROUNDS - 1
  if (!lastMatchday) {
    return { ...common, phase: 'league', championPlayerId: null, championName: null, scorers, assists, bracket: room.live_state?.bracket }
  }
  const advancingPlayerIds = table.slice(0, WEEKEND_CHAMPIONS_QUALIFIERS).map((row) => row.playerId)
  const eliminatedPlayerIds = table.slice(WEEKEND_CHAMPIONS_QUALIFIERS).map((row) => row.playerId)
  if (advancingPlayerIds.length !== WEEKEND_CHAMPIONS_QUALIFIERS) return null
  const eliminationLabels = eliminationLabelsFor(room.live_state?.eliminationLabels, eliminatedPlayerIds, 'fase de liga')
  let bracket = upsertBracketRound(room.live_state?.bracket, previewBracketRound('play-off', weekendChampionsPlayoffIds(advancingPlayerIds), playersById))
  const allOut = allHumansEliminated(advancingPlayerIds, humanIds(participants))
  let championPlayerId: string | null = null
  let championName: string | null = null
  let previousScorers: MultiplayerScorerRow[] | undefined
  let previousAssists: MultiplayerAssistRow[] | undefined
  if (allOut) {
    const sim = simulateWeekendChampionsFromPlayoff(room, advancingPlayerIds, playersById, roundNumber + 1, bracket, scorers, assists)
    bracket = sim.bracket
    scorers = sim.scorers
    assists = sim.assists
    previousScorers = room.live_state?.scorers ?? []
    previousAssists = room.live_state?.assists ?? []
    championPlayerId = sim.championPlayerId
    championName = sim.championName
  }
  return {
    ...common,
    phase: allOut ? 'finished' : 'league',
    advancingPlayerIds,
    eliminatedPlayerIds,
    eliminationLabels,
    humanEliminationPhase: allOut ? 'league' : room.live_state?.humanEliminationPhase,
    humanEliminationLabel: allOut ? 'fase de liga' : room.live_state?.humanEliminationLabel,
    allHumansEliminated: allOut || undefined,
    tournamentComplete: allOut || undefined,
    championPlayerId,
    championName,
    scorers,
    assists,
    previousScorers,
    previousAssists,
    bracket,
  }
}

function simulateWeekendChampionsFromPlayoff(
  room: MultiplayerRoom,
  ranked: string[],
  playersById: Map<string, MultiplayerPlayer>,
  startRoundNumber: number,
  bracket: MultiplayerBracketRound[],
  scorers: MultiplayerScorerRow[] | undefined,
  assists: MultiplayerAssistRow[] | undefined,
): ReturnType<typeof simulateRemainingSingleLegKnockout> {
  const field = playersForIds(weekendChampionsPlayoffIds(ranked), playersById)
  const fixtures = pairAdjacent(field).map((pair, index) => fixtureFor(room, startRoundNumber, pair, index, { knockout: true }))
  const nextBracket = upsertBracketRound(bracket, resolvedBracketRound('play-off', fixtures, true))
  const quarterfinalIds = weekendChampionsQuarterfinalIds(ranked, fixtures.map((fixture) => fixture.winnerPlayerId))
  return simulateRemainingSingleLegKnockout(
    room,
    quarterfinalIds,
    playersById,
    startRoundNumber + 1,
    nextBracket,
    updateScorers(scorers, fixtures),
    updateAssists(assists, fixtures),
  )
}

function buildWeekendKnockoutRound(
  room: MultiplayerRoom,
  participants: MultiplayerPlayer[],
  speed: MultiplayerLiveSpeed,
  roundNumber: number,
  format: WeekendFormat,
  stage: Extract<WeekendRotationStage, { kind: 'playoff' | 'knockout' }>,
): MultiplayerLiveState | null {
  const playersById = byPlayerId(participants)
  const fieldIds = weekendKnockoutFieldIds(room, participants, format, stage)
  const field = playersForIds(fieldIds, playersById)
  if (field.length < 2 || field.length !== fieldIds.length || field.length % 2 !== 0) return null
  const label = stage.kind === 'playoff' ? 'play-off' : stage.label
  const fixtures = pairAdjacent(field).map((pair, index) => fixtureFor(room, roundNumber, pair, index, { knockout: true }))
  const winners = fixtures.map((fixture) => fixture.winnerPlayerId)
  if (winners.some((id) => !id)) return null
  const advancingPlayerIds = stage.kind === 'playoff'
    ? weekendChampionsQuarterfinalIds(room.live_state?.advancingPlayerIds ?? [], winners)
    : winners.filter((id): id is string => !!id)
  if (stage.kind === 'playoff' && advancingPlayerIds.length !== WEEKEND_ROTATION_FIELD_SIZE / 2) return null
  const eliminatedPlayerIds = fieldIds.filter((id) => !advancingPlayerIds.includes(id))
  const eliminationLabels = eliminationLabelsFor(room.live_state?.eliminationLabels, eliminatedPlayerIds, label)
  let bracket = upsertBracketRound(room.live_state?.bracket, resolvedBracketRound(label, fixtures))
  let scorers = updateScorers(room.live_state?.scorers, fixtures)
  let assists = updateAssists(room.live_state?.assists, fixtures)
  let tournamentComplete = advancingPlayerIds.length === 1
  let { championPlayerId, championName } = tournamentComplete
    ? championFor(advancingPlayerIds, playersById)
    : { championPlayerId: null, championName: null }
  const allOut = !tournamentComplete && allHumansEliminated(advancingPlayerIds, humanIds(participants))
  let previousScorers: MultiplayerScorerRow[] | undefined
  let previousAssists: MultiplayerAssistRow[] | undefined
  if (allOut) {
    const sim = simulateRemainingSingleLegKnockout(room, advancingPlayerIds, playersById, roundNumber + 1, bracket, scorers, assists)
    bracket = sim.bracket
    scorers = sim.scorers
    assists = sim.assists
    previousScorers = room.live_state?.scorers ?? []
    previousAssists = room.live_state?.assists ?? []
    championPlayerId = sim.championPlayerId
    championName = sim.championName
    tournamentComplete = true
  } else if (!tournamentComplete) {
    bracket = appendPreviewBracket(bracket, advancingPlayerIds, playersById)
  }
  return {
    roundNumber,
    label,
    createdAt: new Date().toISOString(),
    status: 'complete',
    phase: tournamentComplete ? 'finished' : 'knockout',
    knockoutStageLabel: label,
    speed,
    fixtures,
    readyPlayerIds: [],
    holdMs: multiplayerLiveHoldMs(fixtures),
    advancingPlayerIds,
    eliminatedPlayerIds,
    eliminationLabels,
    humanEliminationPhase: allOut ? 'knockout' : room.live_state?.humanEliminationPhase,
    humanEliminationLabel: allOut ? label : room.live_state?.humanEliminationLabel,
    allHumansEliminated: allOut || undefined,
    tournamentComplete: tournamentComplete || undefined,
    championPlayerId,
    championName,
    groups: room.live_state?.groups,
    table: room.live_state?.table,
    scorers,
    assists,
    previousScorers,
    previousAssists,
    bracket,
    duration: maxFixtureDuration(fixtures),
  }
}

function buildWeekendRotationRound(
  room: MultiplayerRoom,
  participants: MultiplayerPlayer[],
  speed: MultiplayerLiveSpeed,
  roundNumber: number,
  format: WeekendFormat,
): MultiplayerLiveState | null {
  if (participants.length !== WEEKEND_ROTATION_FIELD_SIZE || room.live_state?.tournamentComplete) return null
  const stage = weekendRotationStage(format, room.current_round)
  if (!stage) return null
  if (stage.kind === 'league') return buildWeekendLeagueRound(room, participants, speed, roundNumber, format, stage.matchday)
  if (stage.kind === 'groups') return buildSingleRoundRobinGroupRound(room, participants, speed, roundNumber, WEEKEND_GROUPS_CONFIG)
  return buildWeekendKnockoutRound(room, participants, speed, roundNumber, format, stage)
}
