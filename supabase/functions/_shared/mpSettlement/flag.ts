// MP_STANDINGS_WRITE (issue #1, Phase 1): who writes multiplayer results and standings.
//
//   off     legacy path only (PostgREST insert, totals from multiplayer_ranking_totals_for_users_at).
//           The settlement writer does not run. Default, and the value of anything unknown.
//   shadow  legacy path first, then the settlement writer (transactions 1 and 2) on the same
//           room; the writer's season totals are compared with the SQL totals and every mismatch
//           is logged as `mp-standings-shadow-mismatch`. Players see the legacy numbers.
//   on      the settlement writer writes the results and the end-screen points. If transaction 1
//           fails, the legacy insert runs instead (fail-open: a finished room keeps its result).
export const MP_STANDINGS_WRITE = 'MP_STANDINGS_WRITE'

export type StandingsWriteMode = 'off' | 'shadow' | 'on'

export function standingsWriteMode(raw: string | undefined | null): StandingsWriteMode {
  const value = raw?.trim().toLowerCase()
  return value === 'shadow' || value === 'on' ? value : 'off'
}
