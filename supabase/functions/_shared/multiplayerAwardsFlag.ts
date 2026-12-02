// MP_AWARDS_ON_REQUEST (issue #1, Phase 0). Default off: player_profile and enter_daily no longer
// run the award_* RPCs, and the hourly pg_cron jobs grant the rewards (0094:661-665,
// 0094:902-906, 0097:338-342). Set it to `on` to bring back the calls on the request path.
export const MP_AWARDS_ON_REQUEST = 'MP_AWARDS_ON_REQUEST'

export function awardsOnRequestEnabled(raw: string | undefined | null): boolean {
  const value = raw?.trim().toLowerCase()
  return value === 'on' || value === '1' || value === 'true'
}
