// @vitest-environment jsdom
import './dom-setup'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createElement } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../src/lib/supabase', () => ({ getSupabase: vi.fn() }))

import { getSupabase } from '../src/lib/supabase'
import {
  MULTIPLAYER_PROFILE_THEME_META,
  fetchMultiplayerPublicProfile,
  fetchMultiplayerPublicProfileByUserKey,
  fetchMyMultiplayerPublicProfile,
  multiplayerThemeMeta,
  multiplayerPublicProfileFromRow,
  updateMyMultiplayerPublicProfile,
} from '../src/multiplayerProfile'
import { setLang } from '../src/i18n'
import { AuthCtx, type AuthValue } from '../src/authContext'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { MultiplayerProfile } from '../src/screens/MultiplayerProfile'
import { multiplayerMemberDuration } from '../src/screens/multiplayerMemberDuration'

const mockedGetSupabase = vi.mocked(getSupabase)
const migrationPath = join(process.cwd(), 'supabase/migrations/0087_multiplayer_public_profiles.sql')
const readMigration = () => readFileSync(migrationPath, 'utf8')
const bridgeMigrationPath = join(process.cwd(), 'supabase/migrations/0089_profile_user_key_bridge.sql')
const readBridgeMigration = () => readFileSync(bridgeMigrationPath, 'utf8')
const profileFixMigrationPath = join(process.cwd(), 'supabase/migrations/0092_profile_update_fix_and_member_themes.sql')
const readProfileFixMigration = () => readFileSync(profileFixMigrationPath, 'utf8')
const profileCssPath = join(process.cwd(), 'src/index.css')
const readProfileCss = () => readFileSync(profileCssPath, 'utf8')
const userKey = 'a'.repeat(64)

const profileRow = {
  slug: 'craque-10',
  user_key: userKey,
  display_name: 'Craque 10',
  bio: 'Campeão de domingo.',
  theme: 'midnight',
  is_owner: true,
  is_member: true,
  member_since: '2026-07-01T12:00:00Z',
  equipped_frame_key: 'v3_champion',
  medals: [{
    medal_key: 'v3_champion',
    season_key: 'pre-passport-v3',
    final_rank: 1,
    awarded_at: '2026-08-06T03:00:00Z',
    equipped: true,
  }],
  current_season: {
    rank: 4,
    display_name: 'Craque 10',
    is_member: true,
    total_points: 321,
    titles: 2,
    rooms_played: 8,
    families_played: 5,
    passport_complete: false,
    season_key: '2026-08-06',
    season_ends_at: '2026-08-21T03:00:00Z',
  },
}

const noop = () => {}

function registeredAuth(): AuthValue {
  return {
    ready: true,
    paidResolved: true,
    session: null,
    userId: 'account-1',
    email: 'craque@test.local',
    isRegistered: true,
    paid: true,
    renewsAt: null,
    paidUntil: null,
    patron: false,
    lifetimeMember: false,
    lifetimePatron: false,
    provider: null,
    subscriptionActive: true,
    discordId: null,
    displayName: 'Craque 10',
    displayNameChangedAt: null,
    favoriteClub: null,
    favoriteClubPrompted: true,
    cloudEnabled: true,
    wakeAuth: noop,
    signInWithEmail: async () => ({ ok: false }),
    verifyEmailCode: async () => ({ ok: false }),
    signInWithGoogle: async () => ({ ok: false }),
    signInWithApple: async () => ({ ok: false }),
    signOut: async () => {},
    deleteAccount: async () => ({ ok: false }),
    refreshProfile: async () => false,
    updateDisplayName: async () => ({ ok: false }),
    setFavoriteClub: async () => ({ ok: false }),
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  setLang('pt')
})

describe('multiplayer public profile migration', () => {
  it('bridges sanitized profile rows through a guarded public user-key lookup', () => {
    const sql = readBridgeMigration()
    const byKeyRpc = sql.slice(
      sql.indexOf('create or replace function public.multiplayer_public_profile_by_user_key(profile_user_key text)'),
      sql.indexOf('create or replace function public.multiplayer_my_public_profile()'),
    )

    expect(byKeyRpc).toContain('returns table (')
    expect(byKeyRpc).toContain('user_key text')
    expect(byKeyRpc).toContain('security definer')
    expect(byKeyRpc).toContain('set search_path = public')
    expect(byKeyRpc).toContain("lower(btrim(coalesce(profile_user_key, ''))) ~ '^[0-9a-f]{64}$'")
    expect(byKeyRpc).toContain('profiles.user_key = lower(btrim(profile_user_key))')
    expect(byKeyRpc).toContain('cross join lateral public._multiplayer_profile_row(profiles.id) profile_row')
    expect(byKeyRpc).toContain('limit 1')
    expect(byKeyRpc).toContain('revoke all on function public.multiplayer_public_profile_by_user_key(text) from public, anon, authenticated')
    expect(byKeyRpc).toContain('grant execute on function public.multiplayer_public_profile_by_user_key(text) to anon, authenticated')
  })

  it('creates normalized unique slugs with deterministic display-name backfill', () => {
    const sql = readMigration()

    expect(migrationPath).toContain('0087_multiplayer_public_profiles.sql')
    expect(sql).toContain('create or replace function public.normalize_multiplayer_slug(raw_slug text)')
    expect(sql).toContain("'[^a-z0-9]+'")
    expect(sql).toContain('row_number() over (')
    expect(sql).toContain('partition by normalized.base_slug')
    expect(sql).toContain('order by normalized.created_at, normalized.id')
    expect(sql).toContain("then 'player'")
    expect(sql).toContain('set multiplayer_slug = candidates.candidate_slug')
    expect(sql).toContain('create index if not exists profiles_multiplayer_slug_backfill_idx')
    expect(sql).toContain('having count(*) > 1')
    expect(sql).toContain("|| '-p' || suffix_number::text")
    expect(sql).toContain('drop index if exists public.profiles_multiplayer_slug_backfill_idx')
    expect(sql).toContain('create unique index if not exists profiles_multiplayer_slug_unique_idx')
    expect(sql).toContain('where multiplayer_slug is not null')
    expect(sql).toContain('char_length(multiplayer_slug) between 3 and 48')
    expect(sql).toContain("multiplayer_slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'")
  })

  it('bounds biography and theme values identically to the client contract', () => {
    const sql = readMigration()

    expect(sql).toContain('char_length(multiplayer_bio) <= 160')
    expect(sql).toContain("multiplayer_theme in ('classic', 'stadium', 'midnight')")
    expect(sql).toContain("normalized_theme not in ('classic', 'stadium', 'midnight')")
    expect(sql).toContain("raise exception 'multiplayer-profile-invalid-bio'")
    expect(sql).toContain("raise exception 'multiplayer-profile-invalid-theme'")
  })

  it('repairs the update return contract and enforces member-only theme changes', () => {
    const sql = readProfileFixMigration()
    const allowlist = "('classic', 'stadium', 'midnight', 'gold', 'neon', 'aurora')"
    const dropFunction = 'drop function if exists public.multiplayer_update_public_profile(text, text, text);'
    const createFunction = 'create or replace function public.multiplayer_update_public_profile('
    const dropIndex = sql.indexOf(dropFunction)
    const createIndex = sql.indexOf(createFunction)
    const updateRpc = sql.slice(createIndex)

    expect(sql).toContain(`multiplayer_theme in ${allowlist}`)
    expect(sql).toContain(`normalized_theme not in ${allowlist}`)
    expect(sql).toContain("raise exception 'multiplayer-profile-theme-members-only' using errcode = '42501'")
    expect(sql).toContain('profiles.paid is true')
    expect(sql).toContain('(profiles.paid_until is null or profiles.paid_until > now())')
    expect(dropIndex).toBeGreaterThan(-1)
    expect(createIndex).toBeGreaterThan(dropIndex)
    expect(updateRpc).toContain('returns table (\n  slug text,\n  user_key text,')
    expect(updateRpc).toContain('select profile_row.*\n  from public._multiplayer_profile_row(profile_user_id) profile_row')
    expect(updateRpc).toContain('revoke all on function public.multiplayer_update_public_profile(text, text, text)')
    expect(updateRpc).toContain('grant execute on function public.multiplayer_update_public_profile(text, text, text)')
  })

  it('keeps every registered profile theme paired with its screen and picker CSS', () => {
    const css = readProfileCss()

    for (const theme of MULTIPLAYER_PROFILE_THEME_META) {
      expect(multiplayerThemeMeta(theme.key)).toEqual(theme)
      if (theme.key !== 'classic') {
        expect(css).toContain(`.multiplayer-profile-screen.is-theme-${theme.key}`)
      }
      expect(css).toContain(`.multiplayer-profile-theme.is-${theme.key} > span`)
    }
  })

  it('backfills the earliest approval evidence and makes member_since write-once', () => {
    const sql = readMigration()

    expect(sql).toContain('from public.billing_webhook_events events')
    expect(sql).toContain("lower(attempts.status) = 'approved'")
    expect(sql).toContain('attempts.updated_at as evidence_at')
    expect(sql).toContain('min(evidence.evidence_at)')
    expect(sql).toContain('set member_since = profiles.created_at')
    expect(sql).toContain('before insert or update of paid, member_since on public.profiles')
    expect(sql).toContain("if tg_op = 'UPDATE' and old.member_since is not null then")
    expect(sql).toContain('new.member_since := old.member_since')
    expect(sql).toContain('new.member_since := coalesce(first_approved_at, now())')
    expect(sql).toContain('revoke update (multiplayer_slug, multiplayer_bio, multiplayer_theme, member_since)')
  })

  it('keeps UUID lookup private and exposes only a slug-addressed sanitized public row', () => {
    const sql = readMigration()
    const publicRpc = sql.slice(
      sql.indexOf('create or replace function public.multiplayer_public_profile(profile_slug text)'),
      sql.indexOf('create or replace function public.multiplayer_my_public_profile()'),
    )
    const privateRpc = sql.slice(
      sql.indexOf('create or replace function public._multiplayer_profile_row(profile_user_id uuid)'),
      sql.indexOf('create or replace function public.multiplayer_public_profile(profile_slug text)'),
    )

    expect(publicRpc).not.toContain('uuid')
    expect(publicRpc).not.toContain('paid_until')
    expect(publicRpc).not.toContain('stripe')
    expect(publicRpc).not.toContain('customer')
    expect(publicRpc).toContain('security definer')
    expect(publicRpc).toContain('set search_path = public')
    expect(publicRpc).toContain('grant execute on function public.multiplayer_public_profile(text) to anon, authenticated')
    expect(privateRpc).toContain("to_jsonb(season_row) - 'user_id'")
    expect(privateRpc).toContain("when loadouts.frame_key = 'member' then 'member'")
    expect(privateRpc).toContain("when loadouts.frame_key = 'medal' then equipped_award.medal_key")
    expect(privateRpc).toContain("'medal_key', awards.medal_key")
    expect(privateRpc).not.toContain("'id', awards.id")
    expect(privateRpc).toContain('revoke all on function public._multiplayer_profile_row(uuid) from public, anon, authenticated')
  })

  it('provides an owner-only update and an own lookup that work without accepting target UUIDs', () => {
    const sql = readMigration()
    const updateRpc = sql.slice(sql.indexOf('create or replace function public.multiplayer_update_public_profile('))

    expect(sql).toContain('create or replace function public.multiplayer_my_public_profile()')
    expect(sql).toContain('from public._multiplayer_profile_row(auth.uid()) profile_row')
    expect(sql).toContain('grant execute on function public.multiplayer_my_public_profile() to authenticated')
    expect(updateRpc).not.toContain('p_user_id')
    expect(updateRpc).not.toContain('target_user')
    expect(updateRpc).toContain('profile_user_id uuid := auth.uid()')
    expect(updateRpc).toContain('where profiles.id = profile_user_id')
    expect(updateRpc).toContain("raise exception 'multiplayer-profile-slug-taken'")
    expect(updateRpc).toContain('grant execute on function public.multiplayer_update_public_profile(text, text, text)')
    expect(updateRpc).toContain('to authenticated')
  })
})

describe('multiplayer public profile client', () => {
  it('keeps the owner editor and private medal frame picker on the fused screen', async () => {
    const rpc = vi.fn(async (name: string) => {
      if (name === 'multiplayer_public_profile') return { data: [profileRow], error: null }
      if (name === 'multiplayer_my_medals') {
        return {
          data: [{
            id: 'award-1',
            medal_key: 'v3_champion',
            season_key: 'pre-passport-v3',
            final_rank: 1,
            awarded_at: '2026-08-06T03:00:00Z',
            equipped: true,
          }],
          error: null,
        }
      }
      return { data: [], error: null }
    })
    mockedGetSupabase.mockResolvedValue({ rpc } as never)

    render(createElement(
      AuthCtx.Provider,
      { value: registeredAuth() },
      createElement(MultiplayerProfile, {
        slug: 'craque-10',
        onBack: noop,
        onSignIn: noop,
        onSlugChange: noop,
      }),
    ))

    fireEvent.click(await screen.findByRole('button', { name: 'EDITAR PÁGINA' }))

    const editor = screen.getByLabelText('Editar página')
    expect(within(editor).getByRole('heading', { name: 'Deixe com a sua cara' })).toBeTruthy()
    expect(await within(editor).findByText('Campeão da Era Clássica')).toBeTruthy()
    expect(rpc).toHaveBeenCalledWith('multiplayer_my_medals')
  })

  it('shows premium themes but blocks theme changes for a non-member owner', async () => {
    const nonMemberRow = {
      ...profileRow,
      theme: 'classic',
      is_member: false,
      member_since: null,
      current_season: { ...profileRow.current_season, is_member: false },
    }
    const rpc = vi.fn(async (name: string) => {
      if (name === 'multiplayer_public_profile') return { data: [nonMemberRow], error: null }
      return { data: [], error: null }
    })
    mockedGetSupabase.mockResolvedValue({ rpc } as never)

    render(createElement(
      AuthCtx.Provider,
      { value: registeredAuth() },
      createElement(MultiplayerProfile, {
        slug: 'craque-10',
        onBack: noop,
        onSignIn: noop,
        onSlugChange: noop,
      }),
    ))

    fireEvent.click(await screen.findByRole('button', { name: 'EDITAR PÁGINA' }))
    const editor = screen.getByLabelText('Editar página')
    const currentTheme = within(editor).getByRole('button', { name: 'Clássico' })
    const goldTheme = within(editor).getByRole('button', { name: 'Ouro' })

    expect(currentTheme.getAttribute('aria-disabled')).toBe('false')
    expect(goldTheme.getAttribute('aria-disabled')).toBe('true')
    expect(goldTheme.textContent).toContain('👑')

    fireEvent.click(goldTheme)
    expect((await screen.findByRole('status')).textContent).toBe('Trocar o tema da página é exclusivo para membros.')
    expect(currentTheme.getAttribute('aria-pressed')).toBe('true')
  })

  it('renders stable membership tenure from the server-owned starting date', () => {
    setLang('pt')
    const now = Date.parse('2026-08-08T12:00:00Z')

    expect(multiplayerMemberDuration('2026-08-08T08:00:00Z', now)).toBe('desde hoje')
    expect(multiplayerMemberDuration('2026-07-01T12:00:00Z', now)).toBe('há 1 mês')
    expect(multiplayerMemberDuration(null, now)).toBeNull()
  })

  it('shapes public medals and current season without inventing private identifiers', () => {
    const profile = multiplayerPublicProfileFromRow(profileRow)

    expect(profile).toEqual({
      slug: 'craque-10',
      userKey,
      displayName: 'Craque 10',
      bio: 'Campeão de domingo.',
      theme: 'midnight',
      isOwner: true,
      isMember: true,
      isPatron: false,
      memberSince: '2026-07-01T12:00:00Z',
      equippedFrameKey: 'v3_champion',
      equippedMedalKey: null,
      medals: [{
        medalKey: 'v3_champion',
        seasonKey: 'pre-passport-v3',
        finalRank: 1,
        awardedAt: '2026-08-06T03:00:00Z',
        equipped: true,
      }],
      currentSeason: {
        rank: 4,
        displayName: 'Craque 10',
        isMember: true,
        totalPoints: 321,
        titles: 2,
        roomsPlayed: 8,
        familiesPlayed: 5,
        passportComplete: false,
        // The row has no key of the miles (a season of the stamps, an older server, an old cache row).
        passportMiles: 0,
        passportLevel: 0,
        passportAllCompetitions: false,
        seasonKey: '2026-08-06',
        seasonEndsAt: '2026-08-21T03:00:00Z',
      },
    })
    expect(profile?.medals[0]).not.toHaveProperty('id')
    expect(profile?.currentSeason).not.toHaveProperty('userId')
  })

  it('keeps only the best milestone in the public collection with its own origin', () => {
    const profile = multiplayerPublicProfileFromRow({ ...profileRow, medals: [
      { medal_key: 'milestone_goals_bronze', season_key: 'season-milestones', source_season_number: 8 },
      { medal_key: 'milestone_goals_silver', season_key: 'season-milestones', source_season_number: 7 },
      { medal_key: 'milestone_rooms_gold', season_key: 'career-milestones', source_season_number: null },
      ...profileRow.medals,
    ] })
    expect(profile?.medals.map((medal) => medal.medalKey)).toEqual(['milestone_goals_silver', 'milestone_rooms_gold', 'v3_champion'])
    expect(profile?.medals[0]).toMatchObject({ sourceSeasonNumber: 7 })
    expect(profile?.medals[1]).toMatchObject({ sourceSeasonNumber: null })
  })

  it('reads the Passport miles of the season row, and zero from a row without them', () => {
    // A season of the stamps, a server before the miles and an old cache row send no such key.
    expect(multiplayerPublicProfileFromRow(profileRow)?.currentSeason).toMatchObject({
      passportComplete: false, passportMiles: 0, passportLevel: 0, passportAllCompetitions: false,
    })

    const miles = multiplayerPublicProfileFromRow({
      ...profileRow,
      current_season: { ...profileRow.current_season, passport_complete: false, passport_miles: 760, passport_level: 23, passport_all_competitions: true },
    })
    expect(miles?.currentSeason).toMatchObject({
      passportComplete: false, passportMiles: 760, passportLevel: 23, passportAllCompetitions: true,
    })

    // Numbers that arrive as text count; anything else reads as absent.
    const odd = multiplayerPublicProfileFromRow({
      ...profileRow,
      current_season: { ...profileRow.current_season, passport_miles: '440', passport_level: null, passport_all_competitions: 'true' },
    })
    expect(odd?.currentSeason).toMatchObject({ passportMiles: 440, passportLevel: 0, passportAllCompetitions: false })
  })

  it('reads profile text of the wrong shape as empty instead of "[object Object]"', () => {
    const profile = multiplayerPublicProfileFromRow({
      ...profileRow,
      display_name: { name: 'Craque 10' },
      medals: [{ ...profileRow.medals[0], awarded_at: {} }],
      current_season: { ...profileRow.current_season, display_name: ['Craque 10'], season_key: 20260806, season_ends_at: {} },
    })
    expect(profile?.displayName).toBe('')
    expect(profile?.medals[0]?.awardedAt).toBe('')
    expect(profile?.currentSeason).toMatchObject({ displayName: '', seasonKey: '20260806', seasonEndsAt: '' })
  })

  it('reads a current season key of the wrong shape as empty', () => {
    const objectKey = multiplayerPublicProfileFromRow({
      ...profileRow,
      current_season: { ...profileRow.current_season, season_key: { year: 2026 } },
    })
    const arrayKey = multiplayerPublicProfileFromRow({
      ...profileRow,
      current_season: { ...profileRow.current_season, season_key: ['2026-08'] },
    })
    expect(objectKey?.currentSeason?.seasonKey).toBe('')
    expect(arrayKey?.currentSeason?.seasonKey).toBe('')
    expect(multiplayerPublicProfileFromRow(profileRow)?.currentSeason?.seasonKey).toBe('2026-08-06')
  })

  it('fetches the first public row by slug and preserves a missing profile as null', async () => {
    const rpc = vi.fn()
      .mockResolvedValueOnce({ data: [profileRow], error: null })
      .mockResolvedValueOnce({ data: [], error: null })
    mockedGetSupabase.mockResolvedValue({ rpc } as never)

    await expect(fetchMultiplayerPublicProfile('craque-10')).resolves.toEqual({
      ok: true,
      profile: expect.objectContaining({ slug: 'craque-10' }),
    })
    await expect(fetchMultiplayerPublicProfile('ninguem')).resolves.toEqual({ ok: true, profile: null })
    expect(rpc).toHaveBeenNthCalledWith(1, 'multiplayer_public_profile', { profile_slug: 'craque-10' })
    expect(rpc).toHaveBeenNthCalledWith(2, 'multiplayer_public_profile', { profile_slug: 'ninguem' })
  })

  it('fetches a public passport by user key and rejects malformed keys before the RPC', async () => {
    const rpc = vi.fn(async () => ({ data: [profileRow], error: null }))
    mockedGetSupabase.mockResolvedValue({ rpc } as never)

    await expect(fetchMultiplayerPublicProfileByUserKey(userKey)).resolves.toEqual({
      ok: true,
      profile: expect.objectContaining({ slug: 'craque-10', userKey }),
    })
    await expect(fetchMultiplayerPublicProfileByUserKey('invalid')).resolves.toEqual({
      ok: false,
      error: 'invalid-user-key',
    })
    expect(rpc).toHaveBeenCalledTimes(1)
    expect(rpc).toHaveBeenCalledWith('multiplayer_public_profile_by_user_key', {
      profile_user_key: userKey,
    })
  })

  it('treats a missing or malformed user_key column as null for staggered rollout compatibility', () => {
    expect(multiplayerPublicProfileFromRow({ ...profileRow, user_key: undefined })?.userKey).toBeNull()
    expect(multiplayerPublicProfileFromRow({ ...profileRow, user_key: 'not-a-user-key' })?.userKey).toBeNull()
  })

  it('loads the authenticated profile even when its slug is not configured', async () => {
    const rpc = vi.fn(async () => ({ data: [{ ...profileRow, slug: null }], error: null }))
    mockedGetSupabase.mockResolvedValue({ rpc } as never)

    const result = await fetchMyMultiplayerPublicProfile()

    expect(rpc).toHaveBeenCalledWith('multiplayer_my_public_profile')
    expect(result).toEqual({ ok: true, profile: expect.objectContaining({ slug: null, isOwner: true }) })
  })

  it('updates only the authenticated profile configuration and returns the shaped profile', async () => {
    const rpc = vi.fn(async () => ({ data: [{ ...profileRow, bio: null, theme: 'stadium' }], error: null }))
    mockedGetSupabase.mockResolvedValue({ rpc } as never)

    const result = await updateMyMultiplayerPublicProfile({
      slug: 'craque-10',
      bio: null,
      theme: 'stadium',
    })

    expect(rpc).toHaveBeenCalledWith('multiplayer_update_public_profile', {
      p_slug: 'craque-10',
      p_bio: null,
      p_theme: 'stadium',
    })
    expect(result).toEqual({
      ok: true,
      profile: expect.objectContaining({ slug: 'craque-10', bio: null, theme: 'stadium' }),
    })
  })

  it('fails softly when cloud is disabled or an RPC returns an error', async () => {
    mockedGetSupabase.mockResolvedValueOnce(null)
    await expect(fetchMultiplayerPublicProfile('craque-10')).resolves.toEqual({
      ok: false,
      error: 'cloud-disabled',
    })

    const rpc = vi.fn(async () => ({ data: null, error: { message: 'multiplayer-profile-slug-taken' } }))
    mockedGetSupabase.mockResolvedValue({ rpc } as never)
    await expect(updateMyMultiplayerPublicProfile({
      slug: 'craque-10',
      bio: 'bio',
      theme: 'classic',
    })).resolves.toEqual({ ok: false, error: 'multiplayer-profile-slug-taken' })
  })

  it('treats an empty successful update as a missing profile instead of throwing', async () => {
    const rpc = vi.fn(async () => ({ data: [], error: null }))
    mockedGetSupabase.mockResolvedValue({ rpc } as never)

    await expect(updateMyMultiplayerPublicProfile({
      slug: 'craque-10',
      bio: '',
      theme: 'classic',
    })).resolves.toEqual({ ok: false, error: 'multiplayer-profile-not-found' })
  })
})
