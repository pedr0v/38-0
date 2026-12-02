export interface MultiplayerHeadToHeadPlayer {
  id: string
  authUserId: string
  userKey: string
  displayName: string
  isMember: boolean
  isCpu?: boolean
}

export interface MultiplayerHeadToHeadFixture {
  id?: string | null
  tieLeg?: 1 | 2 | null
  homePlayerId?: string | null
  awayPlayerId?: string | null
  homeGoals?: number | null
  awayGoals?: number | null
  penaltyHomeGoals?: number | null
  penaltyAwayGoals?: number | null
  winnerPlayerId?: string | null
}

export interface MultiplayerHeadToHeadLiveState {
  roundNumber?: number | null
  createdAt?: string | null
  fixtures?: MultiplayerHeadToHeadFixture[]
}

export interface MultiplayerHeadToHeadInsert {
  room_id: string
  fixture_id: string
  competition: string
  round_number: number
  user_a_id: string
  user_b_id: string
  user_a_key: string
  user_b_key: string
  user_a_display_name: string
  user_b_display_name: string
  user_a_is_member: boolean
  user_b_is_member: boolean
  user_a_goals: number
  user_b_goals: number
  winner_user_id: string | null
  played_at: string
}

function nonNegativeInteger(value: unknown): number | null {
  return Number.isInteger(value) && Number(value) >= 0 ? Number(value) : null
}

function fixtureWinnerPlayerId(fixture: MultiplayerHeadToHeadFixture): string | null {
  const homeId = fixture.homePlayerId
  const awayId = fixture.awayPlayerId
  if (!homeId || !awayId) return null
  const homeGoals = nonNegativeInteger(fixture.homeGoals)
  const awayGoals = nonNegativeInteger(fixture.awayGoals)
  if (homeGoals == null || awayGoals == null) return null

  const penaltyHomeGoals = nonNegativeInteger(fixture.penaltyHomeGoals)
  const penaltyAwayGoals = nonNegativeInteger(fixture.penaltyAwayGoals)
  const settledByShootout = penaltyHomeGoals != null && penaltyAwayGoals != null
  const explicitWinner = fixture.winnerPlayerId === homeId || fixture.winnerPlayerId === awayId
    ? fixture.winnerPlayerId
    : null

  // On the second leg winnerPlayerId identifies the aggregate winner. For the direct record, the
  // leg itself remains a win/draw/loss unless a shootout settled the tied return fixture.
  if ((!fixture.tieLeg || settledByShootout) && explicitWinner) return explicitWinner
  if (homeGoals > awayGoals) return homeId
  if (awayGoals > homeGoals) return awayId
  if (settledByShootout) {
    if (penaltyHomeGoals > penaltyAwayGoals) return homeId
    if (penaltyAwayGoals > penaltyHomeGoals) return awayId
  }
  return null
}

export function multiplayerHeadToHeadRows(
  roomId: string,
  competition: string,
  players: MultiplayerHeadToHeadPlayer[],
  liveState: MultiplayerHeadToHeadLiveState,
): MultiplayerHeadToHeadInsert[] {
  const roundNumber = nonNegativeInteger(liveState.roundNumber)
  const playedAt = typeof liveState.createdAt === 'string' && Number.isFinite(Date.parse(liveState.createdAt))
    ? liveState.createdAt
    : null
  if (!roomId || !competition || roundNumber == null || roundNumber < 1 || !playedAt) return []

  const playersById = new Map(players.map((player) => [player.id, player]))
  const rows: MultiplayerHeadToHeadInsert[] = []
  for (const fixture of liveState.fixtures ?? []) {
    const fixtureId = typeof fixture.id === 'string' && fixture.id.trim() ? fixture.id.trim() : null
    const homeId = typeof fixture.homePlayerId === 'string' ? fixture.homePlayerId : null
    const awayId = typeof fixture.awayPlayerId === 'string' ? fixture.awayPlayerId : null
    const home = homeId ? playersById.get(homeId) : null
    const away = awayId ? playersById.get(awayId) : null
    const homeGoals = nonNegativeInteger(fixture.homeGoals)
    const awayGoals = nonNegativeInteger(fixture.awayGoals)
    if (!fixtureId || !home || !away || homeGoals == null || awayGoals == null) continue
    if (home.isCpu || away.isCpu) continue
    if (!home.authUserId || !away.authUserId || home.authUserId === away.authUserId) continue

    const homeFirst = home.authUserId.localeCompare(away.authUserId) < 0
    const userA = homeFirst ? home : away
    const userB = homeFirst ? away : home
    const winnerPlayerId = fixtureWinnerPlayerId(fixture)
    const winnerUserId = winnerPlayerId === home.id
      ? home.authUserId
      : winnerPlayerId === away.id
        ? away.authUserId
        : null

    rows.push({
      room_id: roomId,
      fixture_id: fixtureId,
      competition,
      round_number: roundNumber,
      user_a_id: userA.authUserId,
      user_b_id: userB.authUserId,
      user_a_key: userA.userKey,
      user_b_key: userB.userKey,
      user_a_display_name: userA.displayName,
      user_b_display_name: userB.displayName,
      user_a_is_member: userA.isMember,
      user_b_is_member: userB.isMember,
      user_a_goals: homeFirst ? homeGoals : awayGoals,
      user_b_goals: homeFirst ? awayGoals : homeGoals,
      winner_user_id: winnerUserId,
      played_at: playedAt,
    })
  }
  return rows
}
