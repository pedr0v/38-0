// @vitest-environment jsdom
import './dom-setup'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PlayerActionsSheet } from '../src/components/PlayerActionsSheet'
import { MultiplayerMedalGallery } from '../src/components/MultiplayerMedalGallery'
import { setLang } from '../src/i18n'
import type { MultiplayerPlayer } from '../src/multiplayer'
import {
  multiplayerArenaChampionMedal,
  multiplayerArenaPlacementMedal,
  multiplayerArenaSeasonMedal,
  multiplayerMedalDescription,
  multiplayerMedalFrameClass,
  multiplayerMedalIcon,
  multiplayerMedalLabel,
  multiplayerPassportPaletteName,
  multiplayerPassportSeasonMedal,
  type MultiplayerMedalAward,
} from '../src/multiplayerMedals'

const multiplayerRequestMock = vi.hoisted(() => vi.fn())

vi.mock('../src/multiplayerClient', () => ({ multiplayerRequest: multiplayerRequestMock }))

const medals: MultiplayerMedalAward[] = [
  {
    id: 'award-champion',
    medalKey: 'v3_champion',
    seasonKey: 'pre-passport-v3',
    finalRank: 1,
    awardedAt: '2026-08-06T03:00:00Z',
    equipped: true,
  },
  {
    id: 'award-top-10',
    medalKey: 'v3_top_10',
    seasonKey: 'future-season',
    finalRank: 7,
    awardedAt: '2026-09-01T03:00:00Z',
    equipped: false,
  },
]

const rival = {
  id: 'rival-player',
  room_id: 'room-1',
  user_key: 'rival-key',
  slot_number: 2,
  display_name: 'Rival',
  is_member: true,
  draft_status: 'confirmed',
  picks_count: 11,
  average: 90,
  xi: null,
  confirmed_at: null,
  joined_at: '2026-08-06T03:00:00Z',
  last_seen_at: '2026-08-06T03:00:00Z',
} satisfies MultiplayerPlayer

beforeEach(() => {
  setLang('pt')
  multiplayerRequestMock.mockReset()
})
afterEach(() => cleanup())

describe('multiplayer medal frames', () => {
  it('renders distinct permanent badges for the Arena podium', () => {
    const arenaMedal: MultiplayerMedalAward = {
      id: 'arena-1-champion',
      medalKey: 'arena_champion_s1_a1',
      seasonKey: 'arena-season-1',
      finalRank: 1,
      awardedAt: '2026-08-07T03:00:00Z',
      equipped: false,
    }

    expect(multiplayerArenaChampionMedal(arenaMedal.medalKey)).toEqual({ seasonNumber: 1, arenaNumber: 1 })
    expect(multiplayerArenaChampionMedal('arena_champion_s0_a1')).toBeNull()
    expect(multiplayerArenaPlacementMedal('arena_runner_up_s1_a1')).toEqual({
      placement: 'runner_up', seasonNumber: 1, arenaNumber: 1, finalRank: 2,
    })
    expect(multiplayerArenaPlacementMedal('arena_third_place_s2_a17')).toEqual({
      placement: 'third_place', seasonNumber: 2, arenaNumber: 17, finalRank: 3,
    })
    expect(multiplayerMedalIcon(arenaMedal.medalKey)).toBe('#1')
    expect(multiplayerMedalIcon('arena_runner_up_s1_a1')).toBe('2')
    expect(multiplayerMedalIcon('arena_third_place_s1_a1')).toBe('3')
    expect(multiplayerMedalLabel(arenaMedal.medalKey)).toBe('Campeão da Arena #1 — Temporada 1')
    expect(multiplayerMedalLabel('arena_runner_up_s1_a1')).toBe('Vice-campeão da Arena #1 — Temporada 1')
    expect(multiplayerMedalLabel('arena_third_place_s1_a1')).toBe('3º lugar da Arena #1 — Temporada 1')
    expect(multiplayerMedalFrameClass(arenaMedal.medalKey)).toBe('is-arena-placement-frame is-arena-champion-frame is-arena-palette-1-frame')
    expect(multiplayerMedalFrameClass('arena_champion_s5_a61')).toContain('is-arena-palette-1-frame')

    const view = render(<MultiplayerMedalGallery medals={[arenaMedal]} isMember={false} />)
    expect(screen.getByText('Arena #1 · 1º lugar')).toBeTruthy()
    expect(view.container.querySelector('.is-arena-champion-frame')).toBeTruthy()
    expect(view.container.querySelector('.is-member-tuned')).toBeNull()

    view.rerender(<MultiplayerMedalGallery medals={[arenaMedal]} isMember />)
    expect(view.container.querySelector('.is-arena-champion-frame.is-member-tuned')).toBeTruthy()
  })

  it('shows the Arena placement in the gallery copy', () => {
    const runnerUp: MultiplayerMedalAward = {
      id: 'arena-1-runner-up',
      medalKey: 'arena_runner_up_s1_a1',
      seasonKey: 'arena-season-1',
      finalRank: 2,
      awardedAt: '2026-08-07T03:00:00Z',
      equipped: false,
    }
    const view = render(<MultiplayerMedalGallery medals={[runnerUp]} isMember={false} />)

    expect(screen.getByText('Arena #1 · 2º lugar')).toBeTruthy()
    expect(view.container.querySelector('.is-arena-runner-up-frame')).toBeTruthy()
    expect(view.container.querySelector('.is-member-tuned')).toBeNull()
  })

  it('renders cumulative Arena season rewards through the overall Top 10', () => {
    const arenaSeasonMedal: MultiplayerMedalAward = {
      id: 'arena-season-1-fourth',
      medalKey: 'arena_season_s1_fourth_place',
      seasonKey: 'arena-season-1',
      finalRank: 4,
      awardedAt: '2026-08-22T04:00:00Z',
      equipped: false,
    }

    expect(multiplayerArenaSeasonMedal('arena_season_s1_champion')).toEqual({ seasonNumber: 1, tier: 'champion' })
    expect(multiplayerArenaSeasonMedal('arena_season_s1_runner_up')).toEqual({ seasonNumber: 1, tier: 'runner_up' })
    expect(multiplayerArenaSeasonMedal('arena_season_s1_third_place')).toEqual({ seasonNumber: 1, tier: 'third_place' })
    expect(multiplayerArenaSeasonMedal(arenaSeasonMedal.medalKey)).toEqual({ seasonNumber: 1, tier: 'fourth_place' })
    expect(multiplayerArenaSeasonMedal('arena_season_s1_fifth_place')).toEqual({ seasonNumber: 1, tier: 'fifth_place' })
    expect(multiplayerArenaSeasonMedal('arena_season_s1_top_10')).toEqual({ seasonNumber: 1, tier: 'top_10' })
    expect(multiplayerArenaSeasonMedal('arena_season_s0_champion')).toBeNull()
    expect(multiplayerArenaSeasonMedal('arena_champion_s1_a1')).toBeNull()

    expect(multiplayerMedalIcon('arena_season_s1_champion')).toBe('Σ1')
    expect(multiplayerMedalIcon(arenaSeasonMedal.medalKey)).toBe('Σ4')
    expect(multiplayerMedalIcon('arena_season_s1_top_10')).toBe('Σ10')
    expect(multiplayerMedalLabel(arenaSeasonMedal.medalKey)).toBe('4º lugar geral da Arena — Temporada 1')
    expect(multiplayerMedalLabel('arena_season_s1_top_10')).toBe('Top 10 geral da Arena — Temporada 1')
    expect(multiplayerMedalFrameClass(arenaSeasonMedal.medalKey)).toBe(
      'is-arena-season-frame is-arena-season-fourth-place-frame is-arena-season-palette-1-frame',
    )

    setLang('en')
    expect(multiplayerMedalLabel('arena_season_s2_champion')).toBe('Arena overall champion — Season 2')
    setLang('es')
    expect(multiplayerMedalLabel('arena_season_s2_champion')).toBe('Campeón general de la Arena — Temporada 2')
    setLang('pt')

    const view = render(<MultiplayerMedalGallery medals={[arenaSeasonMedal]} isMember={false} />)
    expect(screen.getByText('Somatório da Arena · Temporada 1 · #4')).toBeTruthy()
    expect(screen.getByText('Recompensa permanente do ranking acumulado da Arena na Temporada 1.')).toBeTruthy()
    expect(view.container.querySelector('.is-arena-season-frame.is-arena-season-fourth-place-frame')).toBeTruthy()
    expect(view.container.querySelector('.is-member-tuned')).toBeNull()

    view.rerender(<MultiplayerMedalGallery medals={[arenaSeasonMedal]} isMember />)
    expect(view.container.querySelector('.is-arena-season-frame.is-member-tuned')).toBeTruthy()
  })

  it('renders Passport rewards as distinct Midnight Aurora placement frames', () => {
    const passportMedal: MultiplayerMedalAward = {
      id: 'passport-s1-champion',
      medalKey: 'passport_s1_champion',
      seasonKey: 'passport-season-1',
      finalRank: 1,
      awardedAt: '2026-08-22T04:00:00Z',
      equipped: false,
    }

    expect(multiplayerPassportSeasonMedal(passportMedal.medalKey)).toEqual({ seasonNumber: 1, tier: 'champion' })
    expect(multiplayerPassportSeasonMedal('passport_s0_champion')).toBeNull()
    expect(multiplayerMedalFrameClass(passportMedal.medalKey)).toBe('is-passport-season-frame is-passport-champion-frame is-passport-palette-1-frame')
    expect(multiplayerMedalIcon(passportMedal.medalKey)).toBe('✦')
    expect(multiplayerMedalLabel(passportMedal.medalKey)).toBe('Campeão · Passaporte 1')

    const view = render(<MultiplayerMedalGallery medals={[passportMedal]} isMember={false} />)
    expect(screen.getByText('Temporada 1 · #1')).toBeTruthy()
    expect(screen.getByText('Recompensa permanente da Temporada 1, com moldura Aurora da Meia-Noite.')).toBeTruthy()
    expect(view.container.querySelector('.is-passport-season-frame.is-passport-champion-frame')).toBeTruthy()
  })

  it.each([[1, 1], [2, 2], [3, 3], [4, 4], [5, 1]])('rotates Passport palettes for season %i across every tier', (season, palette) => {
    const tiers = ['champion', 'runner_up', 'third_place', 'fourth_place', 'fifth_place', 'top_10', 'top_25', 'top_50', 'top_100', 'participant'] as const
    for (const tier of tiers) {
      const seasonFrame = season === 3 ? ' is-passport-season-3-frame' : ''
      expect(multiplayerMedalFrameClass(`passport_s${season}_${tier}`)).toBe(
        `is-passport-season-frame is-passport-${tier.replaceAll('_', '-')}-frame is-passport-palette-${palette}-frame${seasonFrame}`,
      )
    }
    expect(multiplayerMedalFrameClass(`arena_champion_s${season}_a1`)).toBe(
      `is-arena-placement-frame is-arena-champion-frame is-arena-palette-${palette}-frame`,
    )
    // Seasons 3 and 5 add their own Arena season art on top of the palette.
    const arenaSeasonArt = season === 3 || season === 5 ? ` is-arena-season-${season}-frame` : ''
    expect(multiplayerMedalFrameClass(`arena_season_s${season}_champion`)).toBe(
      `is-arena-season-frame is-arena-season-champion-frame is-arena-season-palette-${palette}-frame${arenaSeasonArt}`,
    )
  })

  it('marks only Season 3 Passport rewards for their angular striped frame', () => {
    expect(multiplayerMedalFrameClass('passport_s3_top_10')).toContain('is-passport-season-3-frame')
    expect(multiplayerMedalFrameClass('passport_s2_top_10')).not.toContain('is-passport-season-3-frame')
    expect(multiplayerMedalFrameClass('passport_s7_top_10')).not.toContain('is-passport-season-3-frame')
  })

  it('marks only Season 3 cumulative Arena rewards for their angular striped frame', () => {
    expect(multiplayerMedalFrameClass('arena_season_s3_champion')).toContain('is-arena-season-3-frame')
    expect(multiplayerMedalFrameClass('arena_season_s2_champion')).not.toContain('is-arena-season-3-frame')
    expect(multiplayerMedalFrameClass('arena_season_s7_champion')).not.toContain('is-arena-season-3-frame')
  })

  it.each([
    [1, 'Aurora da Meia-Noite', 'Midnight Aurora', 'Aurora de Medianoche'],
    [2, 'Esmeralda Dourada', 'Gilded Emerald', 'Esmeralda Dorada'],
    [3, 'Carmim Rosé', 'Rosé Crimson', 'Carmesí Rosado'],
    [4, 'Âmbar Grafite', 'Graphite Amber', 'Ámbar Grafito'],
    [5, 'Aurora da Meia-Noite', 'Midnight Aurora', 'Aurora de Medianoche'],
  ] as const)('names the Passport palette in each language for season %i', (season, pt, en, es) => {
    for (const tier of ['champion', 'participant']) {
      const key = `passport_s${season}_${tier}`
      setLang('pt')
      expect(multiplayerPassportPaletteName(season)).toBe(pt)
      expect(multiplayerMedalDescription(key)).toBe(
        `Recompensa permanente da Temporada ${season}, com moldura ${pt}.`,
      )
      setLang('en')
      expect(multiplayerPassportPaletteName(season)).toBe(en)
      expect(multiplayerMedalDescription(key)).toBe(
        `Permanent Season ${season} reward with a ${en} frame.`,
      )
      setLang('es')
      expect(multiplayerPassportPaletteName(season)).toBe(es)
      expect(multiplayerMedalDescription(key)).toBe(
        `Recompensa permanente de la Temporada ${season}, con marco ${es}.`,
      )
    }
  })

  it('recognizes the expanded Season placement tiers', () => {
    expect(multiplayerPassportSeasonMedal('passport_s1_fourth_place')).toEqual({ seasonNumber: 1, tier: 'fourth_place' })
    expect(multiplayerPassportSeasonMedal('passport_s1_fifth_place')).toEqual({ seasonNumber: 1, tier: 'fifth_place' })
    expect(multiplayerPassportSeasonMedal('passport_s1_top_25')).toEqual({ seasonNumber: 1, tier: 'top_25' })
    expect(multiplayerPassportSeasonMedal('passport_s1_top_50')).toEqual({ seasonNumber: 1, tier: 'top_50' })
    expect(multiplayerMedalLabel('passport_s1_fourth_place')).toBe('4º lugar · Passaporte 1')
    expect(multiplayerMedalLabel('passport_s1_fifth_place')).toBe('5º lugar · Passaporte 1')
    expect(multiplayerMedalLabel('passport_s1_top_25')).toBe('Top 25 · Passaporte 1')
    expect(multiplayerMedalLabel('passport_s1_top_50')).toBe('Top 50 · Passaporte 1')
    expect(multiplayerMedalFrameClass('passport_s1_top_25')).toContain('is-passport-top-25-frame')
  })

  it('keeps the achievement identical while only members receive the tuned animation class', () => {
    const view = render(<MultiplayerMedalGallery medals={[medals[0]]} isMember={false} />)

    expect(screen.getByText('Campeão da Era Clássica')).toBeTruthy()
    expect(view.container.querySelector('.multiplayer-medal')?.classList.contains('is-champion-frame')).toBe(true)
    expect(view.container.querySelector('.multiplayer-medal')?.classList.contains('is-member-tuned')).toBe(false)

    view.rerender(<MultiplayerMedalGallery medals={[medals[0]]} isMember />)

    expect(screen.getByText('Campeão da Era Clássica')).toBeTruthy()
    expect(view.container.querySelector('.multiplayer-medal')?.classList.contains('is-member-tuned')).toBe(true)
  })

  it('lets the owner choose a public frame among multiple owned medals', () => {
    const onEquip = vi.fn()
    render(<MultiplayerMedalGallery medals={medals} isMember={false} onEquip={onEquip} />)

    expect(screen.getByText('moldura em uso')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Usar moldura' }))

    expect(onEquip).toHaveBeenCalledWith(expect.objectContaining({ id: 'award-top-10', medalKey: 'v3_top_10' }))
  })

  it('offers the classic member frame as an explicit selectable option', () => {
    const onEquipMember = vi.fn()
    const view = render(
      <MultiplayerMedalGallery
        medals={medals}
        isMember
        onEquip={() => {}}
        onEquipMember={onEquipMember}
      />,
    )

    const memberOption = view.container.querySelector<HTMLElement>('.is-member-frame-option')!
    expect(within(memberOption).getByText('Moldura de membro')).toBeTruthy()
    expect(memberOption.classList.contains('is-member-tuned')).toBe(true)
    fireEvent.click(within(memberOption).getByRole('button', { name: 'Usar moldura' }))
    expect(onEquipMember).toHaveBeenCalledOnce()
  })

  it('renders fourth place as a rank seal distinct from the Top 100 ribbon', () => {
    const view = render(<MultiplayerMedalGallery medals={[
      { ...medals[0], id: 'award-fourth', medalKey: 'v3_fourth_place', finalRank: 4, equipped: false },
      { ...medals[0], id: 'award-top-100', medalKey: 'v3_top_100', finalRank: 73, equipped: false },
    ]} isMember={false} />)

    const fourth = view.container.querySelector<HTMLElement>('.is-fourth-place-frame')!
    const top100 = view.container.querySelector<HTMLElement>('.is-top-100-frame')!

    expect(within(fourth).getByText('4º lugar da Era Clássica')).toBeTruthy()
    expect(within(fourth).getByText('4')).toBeTruthy()
    expect(within(top100).getByText('Top 100 da Era Clássica')).toBeTruthy()
    expect(within(top100).getByText('100')).toBeTruthy()
    expect(multiplayerMedalIcon('v3_fourth_place')).not.toBe(multiplayerMedalIcon('v3_top_100'))
  })

  it('shows public medals and the equipped tuned frame when opening a member profile for moderation', async () => {
    multiplayerRequestMock.mockResolvedValue({
      ok: true,
      profile: {
        medals: medals.map((medal) => ({
          id: medal.id,
          medal_key: medal.medalKey,
          season_key: medal.seasonKey,
          final_rank: medal.finalRank,
          awarded_at: medal.awardedAt,
          equipped: medal.equipped,
        })),
      },
    })
    const view = render(
      <PlayerActionsSheet
        userId="me"
        session={{ roomCode: 'ABC123', playerId: 'me-player', playerToken: 'token' }}
        roomCode="ABC123"
        target={rival}
        header={<span>Rival</span>}
        canAdmin={false}
        onClose={() => {}}
        onSnapshot={() => {}}
        onMuteChange={() => {}}
      />,
    )

    expect(await screen.findByText('Campeão da Era Clássica')).toBeTruthy()
    expect(screen.getByText('Top 10 da Era Clássica')).toBeTruthy()
    const frame = view.container.querySelector('.player-actions-profile-frame')
    expect(frame?.classList.contains('is-champion-frame')).toBe(true)
    expect(frame?.classList.contains('is-member-tuned')).toBe(true)
    await waitFor(() => expect(multiplayerRequestMock).toHaveBeenCalledWith('player_profile', {
      code: 'ABC123',
      playerId: 'me-player',
      playerToken: 'token',
      target_player_id: 'rival-player',
    }))
  })

  it('shows public medals when opening a player profile as a spectator without a seat', async () => {
    multiplayerRequestMock.mockResolvedValue({
      ok: true,
      profile: {
        medals: medals.map((medal) => ({
          id: medal.id,
          medal_key: medal.medalKey,
          season_key: medal.seasonKey,
          final_rank: medal.finalRank,
          awarded_at: medal.awardedAt,
          equipped: medal.equipped,
        })),
      },
    })

    render(
      <PlayerActionsSheet
        userId={null}
        session={null}
        roomCode="ABC123"
        target={rival}
        header={<span>Rival</span>}
        canAdmin={false}
        onClose={() => {}}
        onSnapshot={() => {}}
        onMuteChange={() => {}}
      />,
    )

    expect(await screen.findByText('Campeão da Era Clássica')).toBeTruthy()
    expect(screen.getByText('Top 10 da Era Clássica')).toBeTruthy()
    await waitFor(() => expect(multiplayerRequestMock).toHaveBeenCalledWith('player_profile', {
      code: 'ABC123',
      target_player_id: 'rival-player',
    }))
  })

  it('shows the source season of the winning milestone in the room player collection', async () => {
    const award = { final_rank: null, equipped: false }
    multiplayerRequestMock.mockResolvedValue({
      ok: true,
      profile: {
        medals: [
          {
            ...award, id: 'goals-bronze', medal_key: 'milestone_goals_bronze', season_key: 'season-milestones',
            source_season_number: 8, awarded_at: '2026-12-01T03:00:00Z',
          },
          {
            ...award, id: 'goals-silver', medal_key: 'milestone_goals_silver', season_key: 'season-milestones',
            source_season_number: 7, awarded_at: '2026-11-01T03:00:00Z',
          },
          {
            ...award, id: 'wins-gold', medal_key: 'milestone_wins_gold', season_key: 'career-milestones',
            source_season_number: null, awarded_at: '2026-10-01T03:00:00Z',
          },
        ],
      },
    })

    render(
      <PlayerActionsSheet
        userId={null}
        session={null}
        roomCode="ABC123"
        target={rival}
        header={<span>Rival</span>}
        canAdmin={false}
        onClose={() => {}}
        onSnapshot={() => {}}
        onMuteChange={() => {}}
      />,
    )

    const collection = within(screen.getByRole('heading', { name: 'Medalhas' }).closest('section')!)
    const goals = (await collection.findByText('Gols')).closest('article')!
    const wins = collection.getByText('Vitórias').closest('article')!
    expect(within(goals).getByText('Prata · Temporada 7')).toBeTruthy()
    expect(within(wins).getByText('Ouro · Histórica')).toBeTruthy()
    expect(collection.queryByText(/^Bronze/)).toBeNull()
    expect(multiplayerRequestMock).toHaveBeenCalledExactlyOnceWith('player_profile', {
      code: 'ABC123',
      target_player_id: 'rival-player',
    })
  })
})

describe('patron frame with a displayed medal in the player sheet', () => {
  it('keeps the patron frame and shows the equipped award as the displayed medal', async () => {
    multiplayerRequestMock.mockResolvedValue({
      ok: true,
      profile: {
        medals: medals.map((medal) => ({
          id: medal.id,
          medal_key: medal.medalKey,
          season_key: medal.seasonKey,
          final_rank: medal.finalRank,
          awarded_at: medal.awardedAt,
          equipped: medal.equipped,
        })),
      },
    })
    const patronRival = {
      ...rival,
      is_patron: true,
      equipped_frame_key: 'patron_aurora',
      equipped_medal_key: 'v3_champion',
    } satisfies MultiplayerPlayer
    const view = render(
      <PlayerActionsSheet
        userId={null}
        session={null}
        roomCode="ABC123"
        target={patronRival}
        header={<span>Rival</span>}
        canAdmin={false}
        onClose={() => {}}
        onSnapshot={() => {}}
        onMuteChange={() => {}}
      />,
    )

    expect(await screen.findByText('Campeão da Era Clássica')).toBeTruthy()
    const frame = view.container.querySelector('.player-actions-head .player-actions-profile-frame')
    // The equipped award must not replace the patron frame.
    expect(frame?.classList.contains('is-patron-frame-aurora')).toBe(true)
    expect(frame?.classList.contains('is-patron-tuned')).toBe(true)
    expect(frame?.classList.contains('is-champion-frame')).toBe(false)
    expect(frame?.querySelector('.player-frame-medal-seal')?.textContent).toBe('🏆')
    expect(screen.getByText('medalha em exibição')).toBeTruthy()
  })
})
