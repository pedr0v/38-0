// @vitest-environment jsdom
import './dom-setup'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DEFAULT_CLUB_IDENTITY } from '../src/clubIdentity'
import { clubProfileFromRow } from '../src/clubProfile'
import { ClubCustomizer } from '../src/components/ClubCustomizer'
import { MultiplayerMedalGallery } from '../src/components/MultiplayerMedalGallery'
import { RoomAchievementNotice } from '../src/components/RoomAchievementNotice'
import { setLang } from '../src/i18n'
import { getSupabase } from '../src/lib/supabase'
import { fetchMyMultiplayerMedals } from '../src/multiplayerMedals'

vi.mock('../src/lib/supabase', () => ({ getSupabase: vi.fn() }))

const row = (id: string, medal_key: string, source_season_number?: unknown) => ({
  id, medal_key, season_key: 'season-milestones', source_season_number, final_rank: null,
  awarded_at: '2026-12-01T12:00:00Z', equipped: false,
})
const bronze = row('goals-bronze', 'milestone_goals_bronze', 8)
const silver = row('goals-silver', 'milestone_goals_silver', 7)
const historic = { ...row('wins-gold', 'milestone_wins_gold', null), season_key: 'career-milestones' }
const miles = { ...row('miles-silver', 'pass_s7_silver'), season_key: 'pass-season-7' }
const rpc = vi.fn()

beforeEach(() => {
  localStorage.clear()
  rpc.mockReset().mockResolvedValue({ data: [] })
  vi.mocked(getSupabase).mockResolvedValue({ rpc } as never)
  setLang('pt')
})
afterEach(() => { cleanup(); setLang('pt') })

it.each([
  ['pt', 'Gols · Prata · Temporada 7', 'Vitórias · Ouro · Histórica', 'Passaporte 7 · Explorador'],
  ['en', 'Goals · Silver · Season 7', 'Wins · Gold · Historical', 'Passport 7 · Explorer'],
  ['es', 'Goles · Plata · Temporada 7', 'Victorias · Oro · Histórica', 'Pasaporte 7 · Explorador'],
] as const)('announces only the winning award per family in %s before marking it seen', async (lang, goalLabel, winLabel, milesLabel) => {
  setLang(lang)
  rpc.mockResolvedValue({ data: { season_number: 8, awards: [bronze, silver, historic, miles], result_recorded: true } })
  const receipt = (id: string) => `38-0:achievement-seen:v1:room:player-a:${id}`
  render(<RoomAchievementNotice roomId="finished-room" userId="player-a" finished revealed seated visible />)
  const notice = await screen.findByRole('status')
  expect(notice.textContent).not.toMatch(/Bronze|Bronce/)
  expect(notice.textContent).toContain(goalLabel)
  expect(notice.textContent).toContain(winLabel)
  expect(notice.textContent).toContain(milesLabel)
  await waitFor(() => expect(localStorage.getItem(receipt(silver.id))).toBe('seen'))
  expect(localStorage.getItem(receipt(bronze.id))).toBeNull()
  expect(rpc).toHaveBeenCalledExactlyOnceWith('multiplayer_achievements', { p_room_id: 'finished-room' })
})

it('does not announce a lower tier when the winning award has already been seen', async () => {
  localStorage.setItem('38-0:achievement-seen:v1:room:player-a:goals-silver', 'seen')
  rpc.mockResolvedValue({ data: { season_number: 8, awards: [bronze, silver], result_recorded: true } })
  await act(async () => { render(<RoomAchievementNotice roomId="finished-room" userId="player-a" finished revealed seated visible />) })
  expect(screen.queryByRole('status')).toBeNull()
  expect(rpc).toHaveBeenCalledTimes(1)
})

it('keeps only the winning milestone for each of the six families in multiplayer_my_medals', async () => {
  const families = ['goals', 'wins', 'titles', 'rooms', 'scorers', 'competitions']
  const rows = families.flatMap((family, index) => [
    ...(index % 2 === 0 ? [row(`${family}-gold`, `milestone_${family}_gold`, null)] : []),
    row(`${family}-bronze`, `milestone_${family}_bronze`, 8),
    row(`${family}-silver`, `milestone_${family}_silver`, 7),
  ])
  rpc.mockResolvedValue({ data: [miles, ...rows, row('pass-gold', 'pass_s7_gold'), row('unknown', 'milestone_extra_gold')] })
  const { ok, medals } = await fetchMyMultiplayerMedals()
  expect(ok).toBe(true)
  expect(medals.map(({ id }) => id)).toEqual([
    miles.id, 'goals-gold', 'wins-silver', 'titles-gold', 'rooms-silver', 'scorers-gold', 'competitions-silver', 'pass-gold', 'unknown',
  ])
  expect(medals.find(({ id }) => id === 'wins-silver')?.sourceSeasonNumber).toBe(7)
  expect(medals.find(({ id }) => id === 'goals-gold')?.sourceSeasonNumber).toBeNull()
  expect(rpc).toHaveBeenCalledExactlyOnceWith('multiplayer_my_medals')
})

it('does not offer obsolete tiers in a gallery backed by a legacy profile list', () => {
  const medals = [bronze, silver, historic, miles].map(({ id, medal_key, season_key, source_season_number, awarded_at }) => ({
    id, medalKey: medal_key, seasonKey: season_key, sourceSeasonNumber: source_season_number as number | null | undefined,
    finalRank: null, awardedAt: awarded_at, equipped: false,
  }))
  const onEquip = vi.fn()
  render(<MultiplayerMedalGallery medals={medals} isMember={false} onEquip={onEquip} />)
  expect(screen.queryByText('Gols · Bronze')).toBeNull()
  const card = screen.getByText('Gols', { selector: 'strong' }).closest('article')!
  expect(within(card).getByText('Prata · Temporada 7')).toBeTruthy()
  fireEvent.click(within(card).getByRole('button', { name: 'Usar moldura' }))
  expect(onEquip).toHaveBeenCalledExactlyOnceWith(medals[1])
  expect(screen.getByText('Passaporte 7 · Explorador')).toBeTruthy()
})

it('offers the winning frame and featured medal with the season from multiplayer_my_medals', async () => {
  rpc.mockImplementation(async (name) => ({ data: name === 'multiplayer_my_medals' ? [bronze, silver] : null }))
  const { medals } = await fetchMyMultiplayerMedals()
  const profile = clubProfileFromRow({
    display_name: 'Craque', slug: 'craque', is_owner: true, equipped_frame_key: silver.medal_key,
    club_identity: { ...DEFAULT_CLUB_IDENTITY, featuredMedalKey: silver.medal_key },
  })!
  render(<ClubCustomizer profile={profile} medals={medals} onBack={() => {}} onSaved={() => {}} />)
  for (const name of ['Moldura', 'Medalha em destaque']) {
    const options = within(screen.getByRole('group', { name }))
    expect(options.queryByRole('button', { name: /Bronze/ })).toBeNull()
    expect(options.getByRole('button', { name: /Gols · Prata · Temporada 7/, pressed: true })).toBeTruthy()
  }
})
