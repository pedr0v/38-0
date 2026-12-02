export interface MultiplayerCampaignTableRow {
  playerId: string
  played: number
  w: number
  d: number
  l: number
  gf: number
  ga: number
  pts: number
}

interface MultiplayerCampaignFixture {
  tieLeg?: 1 | 2 | null
  homePlayerId: string
  awayPlayerId: string
  homeGoals?: number | null
  awayGoals?: number | null
  penaltyHomeGoals?: number | null
  penaltyAwayGoals?: number | null
  winnerPlayerId?: string | null
}

interface MultiplayerCampaignLeaderRow {
  playerId: string
  goals?: number
  assists?: number
}

export interface MultiplayerCampaignLiveState {
  table?: MultiplayerCampaignTableRow[]
  groups?: Array<{ table: MultiplayerCampaignTableRow[] }>
  bracket?: Array<{ fixtures: MultiplayerCampaignFixture[] }>
  scorers?: MultiplayerCampaignLeaderRow[]
  assists?: MultiplayerCampaignLeaderRow[]
}

export interface MultiplayerResultStats {
  wins: number | null
  draws: number | null
  losses: number | null
  gf: number | null
  ga: number | null
  camp_pts: number | null
  camp_max_pts: number | null
  camp_assists: number | null
  top_scorer: boolean | null
  top_assister: boolean | null
  best_squad: boolean | null
}

export interface MultiplayerResultStatsPlayer {
  id: string
  average?: number | null
}

function multiplayerBaseRecord(
  liveState: MultiplayerCampaignLiveState,
  playerId: string,
): MultiplayerCampaignTableRow | null {
  if (liveState.table?.length) return liveState.table.find((row) => row.playerId === playerId) ?? null
  for (const group of liveState.groups ?? []) {
    const row = group.table.find((entry) => entry.playerId === playerId)
    if (row) return row
  }
  return null
}

function addResolvedFixtureToRecord(
  record: MultiplayerCampaignTableRow,
  fixture: MultiplayerCampaignFixture,
): void {
  if (fixture.homeGoals == null || fixture.awayGoals == null) return
  const isHome = fixture.homePlayerId === record.playerId
  const isAway = fixture.awayPlayerId === record.playerId
  if (!isHome && !isAway) return
  const gf = isHome ? fixture.homeGoals : fixture.awayGoals
  const ga = isHome ? fixture.awayGoals : fixture.homeGoals
  const settledByShootout = fixture.penaltyHomeGoals != null && fixture.penaltyAwayGoals != null
  const useTieWinnerForRecord = !!fixture.winnerPlayerId && (!fixture.tieLeg || settledByShootout)
  record.played += 1
  record.gf += gf
  record.ga += ga
  if (useTieWinnerForRecord) {
    if (fixture.winnerPlayerId === record.playerId) {
      record.w += 1
      record.pts += 3
    } else {
      record.l += 1
    }
  } else if (gf > ga) {
    record.w += 1
    record.pts += 3
  } else if (gf < ga) {
    record.l += 1
  } else {
    record.d += 1
    record.pts += 1
  }
}

export function multiplayerCampaignRecord(
  liveState: MultiplayerCampaignLiveState,
  playerId: string,
): MultiplayerCampaignTableRow | null {
  const base = multiplayerBaseRecord(liveState, playerId)
  const record: MultiplayerCampaignTableRow = base
    ? { ...base }
    : { playerId, played: 0, w: 0, d: 0, l: 0, gf: 0, ga: 0, pts: 0 }
  let hasRecord = !!base
  for (const round of liveState.bracket ?? []) {
    for (const fixture of round.fixtures) {
      const before = record.played
      addResolvedFixtureToRecord(record, fixture)
      if (record.played !== before) hasRecord = true
    }
  }
  return hasRecord ? record : null
}

function completeCampaignRecord(record: MultiplayerCampaignTableRow | null): record is MultiplayerCampaignTableRow {
  if (!record) return false
  const values = [record.played, record.w, record.d, record.l, record.gf, record.ga, record.pts]
  return values.every((value) => Number.isInteger(value) && value >= 0)
    && record.played === record.w + record.d + record.l
}

function leaderOwners(
  rows: MultiplayerCampaignLeaderRow[] | undefined,
  metric: 'goals' | 'assists',
): Set<string> | null {
  if (!Array.isArray(rows)) return null
  if (rows.length === 0) return new Set()
  if (rows.some((row) => !row || typeof row.playerId !== 'string'
    || !Number.isInteger(row[metric]) || Number(row[metric]) < 0)) return null
  const leaderValue = Math.max(...rows.map((row) => Number(row[metric])))
  return new Set(rows.filter((row) => row[metric] === leaderValue).map((row) => row.playerId))
}

function leaderTotalsByOwner(
  rows: MultiplayerCampaignLeaderRow[] | undefined,
  metric: 'goals' | 'assists',
): Map<string, number> | null {
  if (!Array.isArray(rows)) return null
  if (rows.some((row) => !row || typeof row.playerId !== 'string'
    || !Number.isInteger(row[metric]) || Number(row[metric]) < 0)) return null
  const totals = new Map<string, number>()
  for (const row of rows) {
    totals.set(row.playerId, (totals.get(row.playerId) ?? 0) + Number(row[metric]))
  }
  return totals
}

function bestSquadOwners(players: MultiplayerResultStatsPlayer[]): Set<string> | null {
  if (players.length === 0 || players.some((player) =>
    typeof player.average !== 'number' || !Number.isFinite(player.average)
  )) return null
  const bestAverage = Math.max(...players.map((player) => Number(player.average)))
  return new Set(players.filter((player) => player.average === bestAverage).map((player) => player.id))
}

export function multiplayerResultStatsByPlayer(
  players: MultiplayerResultStatsPlayer[],
  liveState: MultiplayerCampaignLiveState,
  roundRobin: boolean,
): Map<string, MultiplayerResultStats> {
  const scorerOwners = leaderOwners(liveState.scorers, 'goals')
  const assisterOwners = leaderOwners(liveState.assists, 'assists')
  const assistsByOwner = leaderTotalsByOwner(liveState.assists, 'assists')
  const squadOwners = bestSquadOwners(players)
  return new Map(players.map((player) => {
    const record = multiplayerCampaignRecord(liveState, player.id)
    const hasCampaign = completeCampaignRecord(record)
    const games = hasCampaign ? record.w + record.d + record.l : null
    return [player.id, {
      wins: hasCampaign ? record.w : null,
      draws: hasCampaign ? record.d : null,
      losses: hasCampaign ? record.l : null,
      gf: hasCampaign ? record.gf : null,
      ga: hasCampaign ? record.ga : null,
      camp_pts: hasCampaign ? (roundRobin ? record.pts : 3 * record.w + record.d) : null,
      camp_max_pts: games == null ? null : games * 3,
      camp_assists: assistsByOwner == null ? null : assistsByOwner.get(player.id) ?? 0,
      top_scorer: scorerOwners == null ? null : scorerOwners.has(player.id),
      top_assister: assisterOwners == null ? null : assisterOwners.has(player.id),
      best_squad: squadOwners == null ? null : squadOwners.has(player.id),
    }]
  }))
}
