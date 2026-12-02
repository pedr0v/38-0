import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8')
const migration = read('supabase/migrations/0164_weekend_passport_wildcard.sql')
const smoke = read('supabase/tests/smoke.sql')

/** The text of one function, from its create statement to the end of its body. */
function functionText(name: string): string {
  const start = migration.indexOf(`create or replace function public.${name}(`)
  expect(start, `${name} is in 0164`).toBeGreaterThanOrEqual(0)
  const bodyStart = migration.indexOf('as $$', start)
  const bodyEnd = migration.indexOf('\n$$;', bodyStart)
  expect(bodyEnd).toBeGreaterThan(bodyStart)
  return migration.slice(start, bodyEnd)
}

// db:verify runs the scoring itself (supabase/tests/smoke.sql). These tests lock the contract:
// the two callers use the family portfolio, and only weekend windows from Season 5 change.
describe('weekend Passport wildcard SQL contract', () => {
  it('gates the weekend lanes on the family and on the Season 5 window start', () => {
    const helper = functionText('multiplayer_family_portfolio')
    expect(helper).toContain('from public.multiplayer_decay_portfolio(p_scores, p_stars, p_encyclopedia) decay')
    expect(helper).toContain("if p_family is distinct from 'weekend'")
    expect(helper).toContain("or p_season_start < '2026-10-19T03:00:00Z'::timestamptz then")
    expect(helper).toContain('power(0.75::numeric, ((ranked.place - 1) / 3)::numeric)')
    expect(helper).toContain('contribution_points := greatest(contribution_points, wildcard_total);')
    expect(helper).toContain('stamp_target := least(score_count, 3);')
    expect(migration).toContain(
      'revoke all on function public.multiplayer_family_portfolio(text, numeric[], boolean[], boolean[], timestamptz)\n  from public, anon, authenticated;',
    )
  })

  it.each([
    'multiplayer_passport_status',
    'multiplayer_season_portfolio_rows_for_users',
  ])('makes %s call the family portfolio and never the decay function', (name) => {
    const body = functionText(name)
    expect(body).not.toContain('multiplayer_decay_portfolio')
    expect(body).toContain([
      '    cross join params',
      '    cross join lateral public.multiplayer_family_portfolio(',
      '      grouped_families.family,',
      '      grouped_families.scores,',
      '      grouped_families.stars_flags,',
      '      grouped_families.encyclopedia_flags,',
      '      params.season_start',
      '    ) decay',
    ].join('\n'))
  })

  it('keeps the grants of both callers', () => {
    expect(migration).toContain('revoke execute on function public.multiplayer_passport_status() from public, anon;')
    expect(migration).toContain('grant execute on function public.multiplayer_passport_status() to authenticated;')
    expect(migration).toContain('grant execute on function public.multiplayer_season_portfolio_rows_for_users(timestamptz,timestamptz,text,uuid[])\n  to service_role;')
    expect(migration.trimEnd().endsWith('commit;')).toBe(true)
  })

  it('checks the scoring, the gate and both callers in db:verify', () => {
    expect(smoke).toContain("'seven mixed weekend scores in Season 5 fill three lanes in score order'")
    expect(smoke).toContain("'a non-weekend family in Season 5 keeps the decay result'")
    expect(smoke).toContain("'a weekend family before Season 5 keeps the decay result'")
    expect(smoke).toContain("'one weekend room gives one stamp and keeps the Stars stamp'")
    expect(smoke).toContain("'two weekend rooms give two stamps at full value'")
    expect(smoke).toContain("'three weekend rooms give three stamps at full value'")
    expect(smoke).toContain("'the Passport gives three weekend stamps and full points for three Stars rooms'")
    expect(smoke).toContain("'the season ranking uses the weekend lanes from Season 5 and the decay before it'")
  })
})
