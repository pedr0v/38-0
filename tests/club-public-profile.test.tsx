// @vitest-environment jsdom
import './dom-setup'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_CLUB_IDENTITY } from '../src/clubIdentity'
import type { ClubProfile } from '../src/clubProfile'
import { setLang } from '../src/i18n'

const mocks = vi.hoisted(() => ({ profile: vi.fn(), club: vi.fn() }))
vi.mock('../src/multiplayerProfile', async (original) => ({
  ...await original<typeof import('../src/multiplayerProfile')>(),
  fetchMultiplayerPublicProfile: mocks.profile,
}))
vi.mock('../src/clubProfile', () => ({ fetchClubProfile: mocks.club }))
import { multiplayerPublicProfileFromRow } from '../src/multiplayerProfile'
import { MultiplayerProfile } from '../src/screens/MultiplayerProfile'

afterEach(cleanup)

function showProfile(tier: 'free' | 'member' | 'patron', hideFrame = false) {
  setLang('pt')
  const profile: ClubProfile = {
    slug: 'vila', userKey: 'a'.repeat(64), displayName: 'Jogador da Vila',
    bio: 'Futebol em todas as eras.', theme: 'stadium', isOwner: false,
    isMember: tier !== 'free', isPatron: tier === 'patron', memberSince: null,
    equippedFrameKey: 'weekend_001_participant', equippedMedalKey: null,
    medals: [], currentSeason: null, earnedTitles: [],
    identity: { ...DEFAULT_CLUB_IDENTITY, clubName: 'Vila FC', hideFrame },
  }
  mocks.profile.mockResolvedValue({ ok: true, profile })
  mocks.club.mockResolvedValue(profile)
  return render(<MultiplayerProfile slug="vila" onBack={() => {}} onSignIn={() => {}} onSlugChange={() => {}} />)
}

// The row multiplayer_public_profile answers for an account that chose "No frame" and then equipped
// a medal through an installed client (multiplayer_equip_medal leaves the choice set): the frame key
// is the medal's, never 'none' (supabase/tests/seasonal-milestone-upgrades.sql). The club profile is
// the read that answers the choice, and it loads after this one.
const hiddenFrameRow = {
  slug: 'vila', user_key: 'a'.repeat(64), display_name: 'Jogador da Vila', bio: null, theme: 'stadium',
  is_owner: false, is_member: false, is_patron: false, member_since: null,
  equipped_frame_key: 'milestone_goals_gold', equipped_medal_key: 'milestone_goals_gold',
  medals: [{ medal_key: 'milestone_goals_gold', season_key: 'season-milestones', source_season_number: 8,
    final_rank: null, awarded_at: '2026-12-21T03:40:00Z', equipped: true }],
  current_season: null,
}

function showHiddenFrameProfile(lang: 'pt' | 'en' | 'es', club: ClubProfile | null) {
  setLang(lang)
  mocks.profile.mockResolvedValue({ ok: true, profile: multiplayerPublicProfileFromRow(hiddenFrameRow) })
  mocks.club.mockReset().mockResolvedValue(club)
  return render(<MultiplayerProfile slug="vila" onBack={() => {}} onSignIn={() => {}} onSlugChange={() => {}} />)
}

describe('public club profile', () => {
  it('keeps a profile that answers after the address turned invalid off the screen', async () => {
    setLang('pt')
    let answer: (result: { ok: true, profile: ClubProfile }) => void = () => {}
    mocks.profile.mockReset().mockReturnValue(new Promise((resolve) => { answer = resolve }))
    mocks.club.mockReset().mockResolvedValue(null)
    const props = { onBack: () => {}, onSignIn: () => {}, onSlugChange: () => {} }
    const { rerender } = render(<MultiplayerProfile slug="vila" {...props} />)
    await waitFor(() => expect(mocks.profile).toHaveBeenCalledWith('vila'))

    rerender(<MultiplayerProfile slug={null} userKey="not-a-key" {...props} />)
    expect(screen.getByText('Esta chave de jogador é inválida.')).toBeTruthy()

    await act(async () => {
      answer({ ok: true, profile: {
        slug: 'vila', userKey: 'a'.repeat(64), displayName: 'Jogador da Vila', bio: null, theme: 'stadium',
        isOwner: false, isMember: false, isPatron: false, memberSince: null, equippedFrameKey: null,
        equippedMedalKey: null, medals: [], currentSeason: null, earnedTitles: [],
        identity: { ...DEFAULT_CLUB_IDENTITY, clubName: 'Vila FC' },
      } })
      await Promise.resolve()
    })
    expect(screen.getByText('Esta chave de jogador é inválida.')).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'Vila FC' })).toBeNull()
    expect(mocks.club).not.toHaveBeenCalled()
  })

  it.each(['free', 'member', 'patron'] as const)('preserves earned frame tuning for %s visitors', async (tier) => {
    const { container } = showProfile(tier)
    expect(await screen.findByRole('heading', { name: 'Vila FC', level: 1 })).toBeTruthy()
    const frame = container.querySelector('.club-public-identity .player-actions-profile-frame')!
    expect(frame.classList.contains('has-equipped-frame')).toBe(true)
    expect(frame.classList.contains('is-member-tuned')).toBe(tier !== 'free')
    expect(screen.getByText('@vila')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'ENTRAR OU CRIAR CONTA →' })).toBeTruthy()
    if (tier === 'patron') expect(container.querySelector('.club-profile-membership .patron-badge')).toBeTruthy()
  })

  it('respects a hidden frame without hiding the club identity', async () => {
    const { container } = showProfile('patron', true)
    await screen.findByRole('heading', { name: 'Vila FC', level: 1 })
    expect(container.querySelector('.club-public-identity .has-equipped-frame')).toBeNull()
    expect(container.querySelector('.club-public-identity .club-crest')).toBeTruthy()
  })

  it.each([
    ['pt', 'Gols · Ouro'],
    ['en', 'Goals · Gold'],
    ['es', 'Goles · Oro'],
  ] as const)('draws the medal frame and its label in %s when the club profile does not load', async (lang, label) => {
    const { container } = showHiddenFrameProfile(lang, null)
    await screen.findByRole('heading', { name: 'Jogador da Vila', level: 1 })
    await waitFor(() => expect(mocks.club).toHaveBeenCalled())
    const frame = container.querySelector('.club-public-identity .player-actions-profile-frame')!
    expect(frame.classList.contains('has-equipped-frame')).toBe(true)
    expect([...frame.classList]).toEqual(expect.arrayContaining(['is-milestone-frame', 'is-milestone-goals-frame', 'is-milestone-gold-frame']))
    // The plain frame and the generic label are what an unknown key such as 'none' would draw.
    expect(frame.classList.contains('is-participant-frame')).toBe(false)
    expect(container.querySelector('.club-profile-membership small')?.textContent).toBe(label)
    expect(screen.queryByText(/^(Medalha multiplayer|Multiplayer medal|Medalla multijugador)$/)).toBeNull()
  })

  it('hides that frame and its label once the club profile answers the No frame choice', async () => {
    const profile = multiplayerPublicProfileFromRow(hiddenFrameRow)!
    const { container } = showHiddenFrameProfile('pt', {
      ...profile, equippedFrameKey: 'none', earnedTitles: [],
      identity: { ...DEFAULT_CLUB_IDENTITY, clubName: 'Vila FC', hideFrame: true },
    })
    await screen.findByRole('heading', { name: 'Vila FC', level: 1 })
    expect(container.querySelector('.club-public-identity .has-equipped-frame')).toBeNull()
    expect(container.querySelector('.club-profile-membership small')).toBeNull()
    expect(screen.queryByText('Medalha multiplayer')).toBeNull()
  })
})
