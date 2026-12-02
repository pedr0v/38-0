import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { SHIM_P1_FUNCTIONS } from '../scripts/mp-refactor/legacy-reads.mjs'

// The read switch of Multiplayer Phase 1 (supabase/migrations/0244_multiplayer_standings_read_switch.sql)
// and its rollback (supabase/rollback/legacy_ranking_reads.sql). The rollback holds the bodies of
// main that the switch replaced. db:verify proves on a database that it gives them back
// (supabase/tests/read-switch-rollback.sql); this test keeps it from going stale in git: a
// migration that re-creates one of these functions after the switch must also bring the same change
// to its old body in the rollback file, or supply a separate rollback that is applied first.
// What it does not see: a later `alter function` on one of these functions. Only `create` is
// matched here. Applying the rollback then undoes the settings and the security that such an
// `alter` set (every body of the rollback file prints its own SET and SECURITY clauses), and
// nothing fails:
// db:verify compares with the state before 0244, which did not have them. An `alter` of the owner
// survives the rollback and fails supabase/tests/read-switch-rollback.sql. A migration that alters
// one of these functions after the switch must bring the same change to its body in the rollback.
const ROOT = process.cwd()
const MIGRATIONS = join(ROOT, 'supabase/migrations')
const READ_SWITCH = '0244_multiplayer_standings_read_switch.sql'
const ROLLBACK = join(ROOT, 'supabase/rollback/legacy_ranking_reads.sql')

// The latest definition on main of each read, before the switch (the table of the pull request).
const LATEST_BEFORE_SWITCH: Record<string, string> = {
  multiplayer_season_ranking: '0225_passport_miles.sql',
  multiplayer_previous_season_ranking: '0225_passport_miles.sql',
  multiplayer_daily_ranking: '0130_ranking_frames.sql',
  multiplayer_daily_status: '0151_multiplayer_incident.sql',
  weekend_league_ranking: '0158_move_sunday_weekend_rooms_to_season_5.sql',
  multiplayer_competition_ranking: '0208_americas_league_rooms.sql',
  multiplayer_goals_ranking: '0130_ranking_frames.sql',
  multiplayer_assists_ranking: '0130_ranking_frames.sql',
  multiplayer_passport_status: '0212_passport_status_own_rooms.sql',
  multiplayer_series_table: '0207_series_table_from_season_cache.sql',
  _multiplayer_profile_row: '0148_profile_season_cache.sql',
  club_update: '0233_club_kits.sql',
  settle_weekend_league: '0215_weekend_member_champion_no_patron_month.sql',
}

// 0262 has its own rollback: it restores the exact post-0244 bodies before the
// legacy rollback runs. db:verify checks both stages against separate snapshots.
const MILESTONE_UPGRADE = '0262_seasonal_milestone_upgrades.sql'
const MILESTONE_ROLLBACK = 'supabase/rollback/seasonal_milestone_upgrades.sql'
const LATER: Record<string, string[]> = {
  _multiplayer_profile_row: [MILESTONE_UPGRADE],
  club_update: [MILESTONE_UPGRADE],
}

const migrations = readdirSync(MIGRATIONS).filter((name) => name.endsWith('.sql')).sort()
const creates = (sql: string, name: string) =>
  new RegExp(`create\\s+(or\\s+replace\\s+)?function\\s+public\\.${name}\\s*\\(`, 'i').test(sql)
const definers = (name: string) => migrations.filter((file) => creates(readFileSync(join(MIGRATIONS, file), 'utf8'), name))

describe('the read switch rollback (supabase/rollback/legacy_ranking_reads.sql)', () => {
  it('covers exactly the reads that the switch replaces', () => {
    expect(Object.keys(LATEST_BEFORE_SWITCH).sort()).toEqual([...SHIM_P1_FUNCTIONS].sort())
    const rollback = readFileSync(ROLLBACK, 'utf8')
    const bodies = [...rollback.matchAll(/^CREATE OR REPLACE FUNCTION public\.(\w+)\(/gm)].map((match) => match[1])
    expect(bodies).toEqual(SHIM_P1_FUNCTIONS)
    // One transaction, and nothing but the bodies: no drop, no grant.
    expect(rollback.match(/^begin;$/gm)).toHaveLength(1)
    expect(rollback.match(/^commit;$/gm)).toHaveLength(1)
    expect(rollback).not.toMatch(/^\s*(drop|grant|revoke|alter)\s/im)
    const switchSql = readFileSync(join(MIGRATIONS, READ_SWITCH), 'utf8')
    for (const name of SHIM_P1_FUNCTIONS) expect(creates(switchSql, name), name).toBe(true)
  })

  it('holds the latest bodies of main: no migration re-creates these reads around the switch', () => {
    expect(migrations).toContain(READ_SWITCH)
    for (const name of SHIM_P1_FUNCTIONS) {
      const files = definers(name)
      const before = files.filter((file) => file < READ_SWITCH)
      const after = files.filter((file) => file > READ_SWITCH)
      // A migration numbered below the switch that re-creates a read would run before it on a
      // fresh database and after the rollback was written: the rollback would lose its change.
      expect(before.at(-1), `${name}: the latest definition before the read switch moved; regenerate the rollback`).toBe(LATEST_BEFORE_SWITCH[name])
      expect(after, `${name} is re-created after the read switch: supply a tested rollback for the later change`
        + ' and list the migration in LATER').toEqual(LATER[name] ?? [])
    }
  })

  it('rolls back 0262 before rolling back the read switch', () => {
    const restore = readFileSync(join(ROOT, MILESTONE_ROLLBACK), 'utf8')
    for (const name of Object.keys(LATER)) expect(creates(restore, name), name).toBe(true)
    const verifier = readFileSync(join(ROOT, 'scripts/verify-migrations.mjs'), 'utf8')
    const milestoneRollback = verifier.indexOf(`'${MILESTONE_ROLLBACK}'`)
    const readSwitchRollback = verifier.indexOf("'supabase/rollback/legacy_ranking_reads.sql'")
    expect(milestoneRollback).toBeGreaterThan(-1)
    expect(readSwitchRollback).toBeGreaterThan(milestoneRollback)
    expect(verifier.slice(milestoneRollback, readSwitchRollback)).toContain('db_verify.assert_milestone_upgrade_functions(true)')
  })

  it('0262 changes only the medal list of the public profile row, never its frame key', () => {
    const body = (file: string) => {
      const sql = readFileSync(join(MIGRATIONS, file), 'utf8')
      const start = sql.indexOf('create or replace function public._multiplayer_profile_row(profile_user_id uuid)')
      expect(start, file).toBeGreaterThan(-1)
      return sql.slice(start, sql.indexOf('\n$$;', start)).split('\n')
    }
    const readSwitch = body(READ_SWITCH)
    const upgrade = body(MILESTONE_UPGRADE)
    // The list comes from the winners of each family and names the season of each award.
    expect(readSwitch.filter((line) => !upgrade.includes(line))).toEqual([
      '    from public.multiplayer_medal_awards awards',
      '    where awards.user_id = profiles.id',
    ])
    expect(upgrade.filter((line) => !readSwitch.includes(line))).toEqual([
      "        'source_season_number', awards.source_season_number,",
      '    from public._multiplayer_visible_medal_awards(profiles.id) awards',
    ])
    // "No frame" is answered by club_profile and by the loadout reads. This row never named it
    // (0087 to 0244), and the public profile draws any key it gets here as a frame: 'none' would
    // show the plain medal frame and the label "Multiplayer medal" in place of the player's own.
    const frameKey = upgrade.slice(upgrade.indexOf('    case'), upgrade.indexOf('    end as equipped_frame_key,'))
    expect(frameKey.length).toBeGreaterThan(1)
    expect(frameKey.join('\n')).not.toMatch(/hideFrame|'none'/)
  })
})
