// The legacy bodies of the ranking reads that the read switch replaces (migration
// 0244_multiplayer_standings_read_switch.sql), kept in supabase/rollback/legacy_ranking_reads.sql.
// legacyReadsSql loads them into a scratch schema, mp_legacy, so tools can still run the
// pre-switch SQL after the migration: the mp-scoring fixture generator (it reads the SQL rankings),
// the standings compare and the read switch equivalence test (tests/deno/readSwitchDb.ts). Every
// other function those bodies call stays in public.

/**
 * The functions that migration 0244 re-creates, in the order of the rollback file: the ranking reads
 * it points at the standings, and settle_weekend_league, which waits there for the standings of
 * every room of the edition. Loaded into mp_legacy, the old settlement is never called: no tool
 * writes through that schema.
 */
export const SHIM_P1_FUNCTIONS = [
  'multiplayer_season_ranking', 'multiplayer_previous_season_ranking', 'multiplayer_daily_ranking',
  'multiplayer_daily_status', 'weekend_league_ranking', 'multiplayer_competition_ranking',
  'multiplayer_goals_ranking', 'multiplayer_assists_ranking', 'multiplayer_passport_status',
  'multiplayer_series_table', '_multiplayer_profile_row', 'club_update', 'settle_weekend_league',
]

export const LEGACY_READS_PATH = new URL('../../supabase/rollback/legacy_ranking_reads.sql', import.meta.url)

/**
 * SQL that (re)creates the schema mp_legacy with the rollback bodies, renamed so that they call
 * each other there. No transaction control: the caller decides. Throws when a body is missing.
 * @param {string} rollbackText the contents of legacy_ranking_reads.sql
 * @returns {string}
 */
export function legacyReadsSql(rollbackText) {
  let text = rollbackText.replace(/^(begin|commit);$/gm, '')
  for (const name of SHIM_P1_FUNCTIONS) text = text.replaceAll(`public.${name}(`, `mp_legacy.${name}(`)
  for (const name of SHIM_P1_FUNCTIONS) {
    if (!text.toLowerCase().includes(`function mp_legacy.${name}(`)) throw new Error(`legacy body missing: ${name}`)
  }
  return `drop schema if exists mp_legacy cascade;
create schema mp_legacy;
revoke all on schema mp_legacy from public;
${text}`
}
