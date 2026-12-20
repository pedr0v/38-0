// @vitest-environment jsdom
import './dom-setup'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// The Patrono loadout on the player's own page (the `medals` route mounts MultiplayerProfile): a
// patron frame and a displayed medal are two choices, and changing one keeps the other.
// One fake Supabase client answers the four loadout RPCs. It stores the loadout the way the
// SQL does: an active patron keeps the patron frame when the displayed medal changes.
// It answers no `club_profile`, so the page shows its own frame editor ("EDITAR PÁGINA"), the one
// that calls the equip RPCs, and not the club customizer.
const rpcMock = vi.hoisted(() => vi.fn())
vi.mock('../src/lib/supabase', () => ({ getSupabase: vi.fn(async () => ({ rpc: rpcMock })) }))

import { AuthCtx, type AuthValue } from '../src/authContext'
import { setLang } from '../src/i18n'
import { MultiplayerProfile } from '../src/screens/MultiplayerProfile'

const noop = () => {}

function auth(overrides: Partial<AuthValue> = {}): AuthValue {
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
    patronUntil: null,
    provider: null,
    subscriptionActive: true,
    discordId: null,
    displayName: 'Craque 10',
    displayNameChangedAt: null,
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
    ...overrides,
  } as AuthValue
}

const awards = [
  { id: 'award-champion', medal_key: 'v3_champion', season_key: 's1', final_rank: 1, awarded_at: '2026-08-06T03:00:00Z' },
  { id: 'award-top-10', medal_key: 'v3_top_10', season_key: 's2', final_rank: 7, awarded_at: '2026-09-01T03:00:00Z' },
]

/** `medalsBody` replaces the medal list the server answers with. */
function installLoadout(medalsBody?: unknown) {
  const loadout = { awardId: 'award-champion' as string | null, patronFrameKey: 'patron_aurora' as string | null }
  rpcMock.mockImplementation(async (name: string, args: Record<string, unknown> = {}) => {
    if (name === 'multiplayer_my_medals') {
      if (medalsBody !== undefined) return { data: medalsBody, error: null }
      return { data: awards.map((award) => ({ ...award, equipped: award.id === loadout.awardId })), error: null }
    }
    if (name === 'multiplayer_my_public_profile') {
      const medal = awards.find((award) => award.id === loadout.awardId)
      return {
        data: [{
          display_name: 'Craque 10',
          is_owner: true,
          is_member: true,
          is_patron: true,
          equipped_frame_key: loadout.patronFrameKey ?? medal?.medal_key ?? 'member',
          equipped_medal_key: medal?.medal_key ?? null,
          medals: [],
        }],
        error: null,
      }
    }
    if (name === 'multiplayer_equip_medal') {
      loadout.awardId = String(args.p_award_id)
      return { data: true, error: null }
    }
    if (name === 'multiplayer_equip_patron_frame') {
      loadout.patronFrameKey = String(args.p_frame_key)
      loadout.awardId = (args.p_award_id as string | null) ?? null
      return { data: true, error: null }
    }
    return { data: null, error: { message: `unexpected ${name}` } }
  })
  return loadout
}

beforeEach(() => {
  setLang('pt')
  rpcMock.mockReset()
})

describe('own page: patron frame plus displayed medal', () => {
  it('keeps both choices when the patron swaps the medal and then the frame', async () => {
    const loadout = installLoadout()
    const view = render(
      <AuthCtx.Provider value={auth({ paid: true, patron: true })}>
        <MultiplayerProfile onBack={noop} onSignIn={noop} onSlugChange={noop} />
      </AuthCtx.Provider>,
    )
    // The frame the page header wears: the patron frame with the displayed medal as its seal.
    const worn = () => view.container.querySelector('.club-profile-header .player-actions-profile-frame')
    await waitFor(() => expect(worn()?.classList.contains('is-patron-frame-aurora')).toBe(true))
    expect(worn()?.classList.contains('is-patron-tuned')).toBe(true)
    expect(worn()?.querySelector('.player-frame-medal-seal')?.textContent).toBe('🏆')

    fireEvent.click(screen.getByRole('button', { name: 'EDITAR PÁGINA' }))
    const editor = view.container.querySelector('.multiplayer-profile-frame-editor') as HTMLElement
    await waitFor(() => expect(within(editor).getByText('medalha em exibição')).toBeTruthy())

    // Equip another medal: the patron frame stays, the seal follows the medal.
    fireEvent.click(within(editor).getByRole('button', { name: 'Exibir medalha' }))
    await waitFor(() => expect(worn()?.querySelector('.player-frame-medal-seal')?.textContent).toBe('★'))
    expect(worn()?.classList.contains('is-patron-frame-aurora')).toBe(true)
    expect(rpcMock).toHaveBeenCalledWith('multiplayer_equip_medal', { p_award_id: 'award-top-10' })
    expect(loadout).toEqual({ awardId: 'award-top-10', patronFrameKey: 'patron_aurora' })

    // Equip another patron frame: the displayed medal travels with it.
    const prisma = editor.querySelector('.multiplayer-medal.is-patron-frame-prisma') as HTMLElement
    fireEvent.click(within(prisma).getByRole('button', { name: 'Usar moldura' }))
    await waitFor(() => expect(worn()?.classList.contains('is-patron-frame-prisma')).toBe(true))
    expect(worn()?.querySelector('.player-frame-medal-seal')?.textContent).toBe('★')
    expect(rpcMock).toHaveBeenCalledWith('multiplayer_equip_patron_frame', {
      p_frame_key: 'patron_prisma',
      p_award_id: 'award-top-10',
    })
    expect(loadout).toEqual({ awardId: 'award-top-10', patronFrameKey: 'patron_prisma' })
  })

  // On main a body like these made the medal list throw and the page said it could not load. The
  // editor must not open over medals that never loaded: saving there could overwrite the loadout.
  it.each([
    ['an object', { medal_key: 'v3_champion' }],
    ['a string', 'oops'],
    ['a list without a single medal', [null, 'junk', 7, { rank: 1, user_id: null }]],
  ])('says the page could not load, without the editor, when the medal answer is %s', async (_case, body) => {
    installLoadout(body)
    render(
      <AuthCtx.Provider value={auth({ paid: true, patron: true })}>
        <MultiplayerProfile onBack={noop} onSignIn={noop} onSlugChange={noop} />
      </AuthCtx.Provider>,
    )
    expect(await screen.findByRole('heading', { name: 'Não foi possível carregar o perfil' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'EDITAR PÁGINA' })).toBeNull()
    expect(rpcMock).not.toHaveBeenCalledWith('multiplayer_equip_medal', expect.anything())
  })

  it('keeps the valid medals of a list with bad entries', async () => {
    installLoadout([null, { rank: 1, user_id: null }, { ...awards[0], equipped: true }])
    const view = render(
      <AuthCtx.Provider value={auth({ paid: true, patron: true })}>
        <MultiplayerProfile onBack={noop} onSignIn={noop} onSlugChange={noop} />
      </AuthCtx.Provider>,
    )
    fireEvent.click(await screen.findByRole('button', { name: 'EDITAR PÁGINA' }))
    const editor = view.container.querySelector('.multiplayer-profile-frame-editor') as HTMLElement
    await waitFor(() => expect(within(editor).getByText('medalha em exibição')).toBeTruthy())
    expect(within(editor).queryByRole('button', { name: 'Exibir medalha' })).toBeNull()
  })
})
