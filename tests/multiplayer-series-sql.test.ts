import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8')
const migration = read('supabase/migrations/0129_multiplayer_season_series.sql')
const smoke = read('supabase/tests/smoke.sql')

// The draw itself runs in db:verify (supabase/tests/smoke.sql). These tests lock the contract
// that the client and the cron job depend on.
describe('season séries SQL contract', () => {
  it('keeps the série sizes and the moving spots in one rule set', () => {
    expect(migration).toContain("('A'::text, 1, 20, 0, 4)")
    expect(migration).toContain("('B'::text, 2, 30, 4, 4)")
    expect(migration).toContain("('C'::text, 3, 40, 4, 4)")
    expect(migration).toContain("('D'::text, 4, null::integer, 4, 0)")
    // The draw reads the sizes and the spots from the rules. Only tests replace them.
    expect(migration).toContain('p_sizes integer[] default null')
    expect(migration).toContain('p_moves integer default null')
    expect(migration).not.toMatch(/array\[20,\s*30,\s*40\]/)
  })

  it('draws a season only after the previous season closes, and only once', () => {
    const cron = migration.slice(migration.indexOf('create or replace function public.roll_multiplayer_season_series()'))
    expect(cron).toContain('from public.multiplayer_season_closures closures')
    expect(migration).toContain("perform pg_advisory_xact_lock(hashtextextended('multiplayer_series_roll', 0))")
    expect(migration).toContain('on conflict (season_key, user_id) do nothing')
    expect(migration).toContain("'roll-multiplayer-season-series',")
    expect(migration).toContain("'7,37 * * * *',")
    // Applying the migration draws the current season when the previous one is closed.
    expect(migration).toContain('select public.roll_multiplayer_season_series();\n\ncommit;')
  })

  it('ranks the séries with the existing season points and adds no scoring', () => {
    expect(migration).toContain('public.multiplayer_season_ranking_snapshots snapshots')
    expect(migration).toContain('public.multiplayer_season_ranking_rows_for_window(v_start, v_end, v_key)')
    expect(migration).not.toContain('multiplayer_results')
  })

  it('exposes only the table RPC to clients', () => {
    expect(migration).toContain('alter table public.multiplayer_series_assignments enable row level security;')
    expect(migration).toContain('revoke all on table public.multiplayer_series_assignments from public, anon, authenticated;')
    expect(migration).toContain('grant execute on function public.multiplayer_series_table(text, integer, uuid) to anon, authenticated;')
    expect(migration).toContain('revoke all on function public.multiplayer_series_roll(text, text, integer[], integer) from public, anon, authenticated;')
    expect(migration).toContain('revoke all on function public.roll_multiplayer_season_series() from public, anon, authenticated;')
  })

  it('checks the draw and the table in db:verify', () => {
    expect(smoke).toContain("'the first série draw slices the final ranking by size'")
    expect(smoke).toContain("'the second série draw moves the top and the bottom of each série'")
    expect(smoke).toContain("'the second série draw keeps every série size'")
    expect(smoke).toContain("'the série table lists every member of the caller série, with or without points'")
  })
})
