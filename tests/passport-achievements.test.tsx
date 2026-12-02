// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AppShellProvider } from '../src/appShell'
import { AuthCtx, type AuthValue } from '../src/authContext'
import { setLang } from '../src/i18n'
import { getSupabase } from '../src/lib/supabase'
import { Passport } from '../src/screens/Passport'
import { multiplayerFrameLabel, multiplayerPlayerFrameKey } from '../src/multiplayerMedals'
import { setPassNowForTests } from '../src/multiplayerPassLive'
import { SEASON_7_DAY, SEASON_7_EVE } from './season7'
import { ACTIVE_PASS_ANSWER } from './pass-fixtures'
import './dom-setup'

vi.mock('../src/lib/supabase', () => ({ getSupabase: vi.fn(async () => null) }))

const families = ['goals', 'wins', 'titles', 'rooms', 'scorers', 'competitions']
const award = (id: string, medal_key: string, equipped = false) => ({ id, medal_key, season_key: 's7', final_rank: null, awarded_at: '2026-11-30T12:00:00Z', equipped })
const response = {
  season_number: 8,
  counts: Object.fromEntries(families.map((family) => [family, family === 'goals' ? 1234 : 0])),
  targets: Object.fromEntries(families.map((family) => [family, family === 'goals' ? [100, 2000, 9000] : [5, 15, 50]])),
  awards: [award('goal-bronze', 'milestone_goals_bronze'), award('pass-silver', 'pass_s7_silver', true)],
}

// RPC fixtures: Bronze and Gold stay fixed across the Silver recalibration.
const seasonSevenTargets = [
  ['goals', 'Gols', 200, 750, 900, 5276],
  ['wins', 'Vitórias', 50, 150, 240, 1305],
  ['titles', 'Títulos', 1, 3, 5, 19],
  ['rooms', 'Salas', 5, 20, 35, 182],
  ['scorers', 'Artilharias', 1, 3, 5, 24],
  ['competitions', 'Competições', 1, 2, 4, 8],
] as const

function seasonSevenResponse(version: 'previous' | 'recalibrated') {
  return {
    ...response,
    season_number: 7,
    counts: { ...response.counts, goals: 0 },
    targets: Object.fromEntries(seasonSevenTargets.map(([family, , bronze, previous, recalibrated, gold]) => [
      family, [bronze, version === 'previous' ? previous : recalibrated, gold],
    ])),
  }
}

/** The account's loadout on the server: the frame others see and the award behind it. */
interface Loadout { frame?: string | null; awardId?: string | null }

// 'apply' answers like 0257: the chosen award becomes the public frame and later reads show it.
function serve(achievements: unknown = response, equip: unknown = 'apply', pass: unknown = null, loadout: Loadout = {}) {
  const rpc = vi.fn(async (name: string, args?: Record<string, unknown>) => {
    if (name === 'multiplayer_achievements') {
      if (achievements === 'throw') throw new Error('offline')
      if (achievements === 'missing') return { error: { code: 'PGRST202' } }
      if (loadout.frame === undefined || !achievements || typeof achievements !== 'object') return { data: achievements }
      const payload = achievements as typeof response
      return { data: { ...payload, equipped_frame_key: loadout.frame, awards: payload.awards.map((item) => ({
        ...item, equipped: item.id === loadout.awardId && item.medal_key === loadout.frame,
      })) } }
    }
    if (name === 'multiplayer_equip_achievement_frame') {
      if (equip !== 'apply') return equip
      const owned = (achievements as typeof response).awards.find((item) => item.id === args?.p_award_id)
      if (!owned) return { error: { message: 'multiplayer-frame-medal-not-owned' } }
      loadout.frame = owned.medal_key
      loadout.awardId = owned.id
      return { data: { award_id: owned.id, equipped_frame_key: owned.medal_key } }
    }
    if (name === 'multiplayer_pass_status') return { data: pass }
    return { data: [] }
  })
  vi.mocked(getSupabase).mockResolvedValue({ rpc } as never)
  return rpc
}

function mount(shell: 'legacy' | 'phone' | 'rail' = 'legacy', userId: string | null = 'player-a', patron = false) {
  const auth = { userId, isRegistered: userId !== null, cloudEnabled: true, paid: patron, patron } as AuthValue
  vi.stubGlobal('matchMedia', vi.fn((query: string) => ({ matches: shell === 'phone' && query.includes('640'), addEventListener() {}, removeEventListener() {} })))
  return render(<AuthCtx.Provider value={auth}><AppShellProvider value={shell !== 'legacy'} rail={shell === 'rail'}><Passport onBack={() => {}} /></AppShellProvider></AuthCtx.Provider>)
}

beforeEach(() => {
  window.localStorage.clear()
  setLang('pt')
  setPassNowForTests(Date.parse(SEASON_7_EVE))
})
afterEach(() => { cleanup(); vi.unstubAllGlobals(); setLang('pt'); setPassNowForTests(null) })

describe('Passport achievements', () => {
  it.each([
    ['legacy', 'pt', 'Conquistas', 'Temporada #8', /meta fixa por temporada.*zera a cada temporada.*salas válidas com pelo menos 4 jogadores humanos.*mantém as medalhas que já conquistou.*só pode equipar a moldura do nível mais alto/i, '1.234 / 2.000', '.passport-screen'],
    ['phone', 'en', 'Achievements', 'Season #8', /fixed target for the season.*resets each season.*eligible rooms with at least 4 human players.*keep the medals you’ve earned.*can only equip the frame for the highest tier/i, '1,234 / 2,000', '.pass-screen:not(.pass-desk)'],
    ['rail', 'es', 'Logros', 'Temporada #8', /meta fija por temporada.*cada temporada.*salas válidas con al menos 4 jugadores humanos.*conservas las medallas que ya ganaste.*solo puedes equipar el marco del nivel más alto/i, '1,234 / 2,000', '.pass-desk'],
  ] as const)('shows the RPC season and six families with 18 formatted tiers in %s', async (mode, lang, title, season, rules, progress, layout) => {
    setLang(lang)
    serve(response, 'apply', ACTIVE_PASS_ANSWER)
    mount(mode)
    const section = await screen.findByRole('region', { name: title })
    expect(section.closest(layout)).not.toBeNull()
    expect(within(section).getByText(new RegExp(` · ${season}$`))).toBeTruthy()
    expect(within(section).getByText(rules)).toBeTruthy()
    expect(section.textContent).not.toMatch(/carreira|career|carrera/i)
    expect(section.querySelectorAll('.achievement-family')).toHaveLength(6)
    expect(section.querySelectorAll('.achievement-tier')).toHaveLength(18)
    expect(section.querySelectorAll('.achievement-tier.is-locked')).toHaveLength(17)
    expect(within(section).getByText(progress)).toBeTruthy()
  })

  it.each(['previous', 'recalibrated'] as const)('shows all six Silver targets from the %s Season 7 RPC response', async (version) => {
    setPassNowForTests(Date.parse(SEASON_7_DAY))
    serve(seasonSevenResponse(version))
    mount()
    const section = await screen.findByRole('region', { name: 'Conquistas' })
    expect(within(section).getByText('Multijogador · Temporada #7')).toBeTruthy()
    for (const [, label, , previous, recalibrated] of seasonSevenTargets) {
      const family = within(section).getByRole('heading', { name: label }).closest('article')!
      const silver = within(family).getByText('Prata').closest('li')!
      expect(within(silver).getByText(`0 / ${version === 'previous' ? previous : recalibrated}`)).toBeTruthy()
      expect(within(silver).getByText('Bloqueada')).toBeTruthy()
    }
  })

  it('keeps an earlier award owned and equipable when the new season starts at zero', async () => {
    const bronze = { ...award('goal-bronze', 'milestone_goals_bronze'), season_key: 'career-milestones' }
    const rpc = serve({ ...response, counts: { ...response.counts, goals: 0 }, awards: [bronze] })
    mount()
    const section = await screen.findByRole('region', { name: 'Conquistas' })
    const equip = within(section).getByRole('button', { name: 'Equipar Gols · Bronze' })
    const tier = equip.closest('li')!
    expect(within(tier).getByText('Já conquistada')).toBeTruthy()
    expect(within(tier).queryByText('0 / 100')).toBeNull()
    expect(within(section).getByText('0 / 2.000')).toBeTruthy()
    fireEvent.click(equip)
    expect(await within(tier).findByText('Em uso')).toBeTruthy()
    expect(rpc).toHaveBeenCalledWith('multiplayer_equip_achievement_frame', { p_award_id: bronze.id })
  })

  it('shows the best owned tier and only higher targets after a seasonal reset', async () => {
    const bronze = { ...award('goal-bronze', 'milestone_goals_bronze'), source_season_number: 8 }
    const silver = { ...award('goal-silver', 'milestone_goals_silver'), source_season_number: 7 }
    const rpc = serve({ ...response, counts: { ...response.counts, goals: 0 }, awards: [bronze, silver] })
    mount('phone')
    const section = await screen.findByRole('region', { name: 'Conquistas' })
    const goals = within(section).getByRole('heading', { name: 'Gols' }).closest('article')!
    expect(within(goals).queryByText('Bronze')).toBeNull()
    expect(within(goals).getByText('Prata · Temporada 7')).toBeTruthy()
    expect(within(goals).getByText('0 / 9.000')).toBeTruthy()
    const equip = within(goals).getAllByRole('button', { name: /^Equipar Gols/ })
    expect(equip).toHaveLength(1)
    fireEvent.click(equip[0])
    expect(await within(goals).findByText('Em uso')).toBeTruthy()
    expect(rpc).toHaveBeenCalledWith('multiplayer_equip_achievement_frame', { p_award_id: silver.id })
  })

  it.each([null, undefined, '8', 0, 7.5])('does not infer a season or show legacy counts when season_number is %s', async (season_number) => {
    serve({ ...response, season_number }, 'apply', ACTIVE_PASS_ANSWER)
    mount()
    const section = await screen.findByRole('region', { name: 'Conquistas' })
    expect(section.textContent).not.toMatch(/Temporada #/)
    expect(within(section).getByText('O progresso por temporada ainda não está disponível.')).toBeTruthy()
    expect(within(section).getAllByRole('listitem')).toHaveLength(1)
    expect(within(section).getByRole('button', { name: 'Equipar Gols · Bronze' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Ver conquistas' })).toBeTruthy()
  })

  it('equips an unlocked bronze immediately and can switch back to the Passport silver', async () => {
    const rpc = serve()
    mount()
    const section = await screen.findByRole('region', { name: 'Conquistas' })
    fireEvent.click(within(section).getByRole('button', { name: /Equipar.*Gols.*Bronze/i }))
    await waitFor(() => expect(section.querySelector('.achievement-tier.is-equipped .is-milestone-goals-frame')).not.toBeNull())
    expect(rpc).toHaveBeenCalledWith('multiplayer_equip_achievement_frame', { p_award_id: 'goal-bronze' })
    const frames = screen.getByRole('region', { name: 'Molduras de milhas' })
    fireEvent.click(within(frames).getByRole('button', { name: /Equipar.*Explorador/i }))
    await waitFor(() => expect(frames.querySelector('.achievement-tier.is-equipped .is-pass-silver-frame')).not.toBeNull())
    expect(rpc).toHaveBeenCalledWith('multiplayer_equip_achievement_frame', { p_award_id: 'pass-silver' })
  })

  it.each(['silver', 'gold'])('can equip a %s milestone regardless of membership', async (metal) => {
    const medal = award(`goal-${metal}`, `milestone_goals_${metal}`)
    const rpc = serve({ ...response, awards: [medal] })
    mount()
    const section = await screen.findByRole('region', { name: 'Conquistas' })
    fireEvent.click(within(section).getByRole('button', { name: /Equipar Gols/ }))
    await waitFor(() => expect(section.querySelector(`.achievement-tier.is-equipped .is-milestone-${metal}-frame`)).not.toBeNull())
    expect(rpc).toHaveBeenCalledWith('multiplayer_equip_achievement_frame', { p_award_id: medal.id })
  })

  it('shows the current season’s three miles frames, including its unearned marks', async () => {
    setPassNowForTests(Date.parse(SEASON_7_DAY))
    serve({ ...response, awards: [award('pass-bronze', 'pass_s7_bronze')] }, 'apply', ACTIVE_PASS_ANSWER)
    mount('phone')
    const frames = await screen.findByRole('region', { name: 'Molduras de milhas' })
    expect(within(frames).getAllByRole('listitem')).toHaveLength(3)
    expect(within(frames).getByRole('button', { name: 'Equipar Passaporte 7 · Viajante' })).toBeTruthy()
    expect(within(frames).getByText('16 / 20')).toBeTruthy()
    expect(within(frames).getAllByText('Bloqueada')).toHaveLength(2)
  })

  it('keeps the old loadout when equipping fails', async () => {
    serve(response, { error: { message: 'canceling statement due to statement timeout' } })
    mount()
    fireEvent.click(await screen.findByRole('button', { name: 'Equipar Gols · Bronze' }))
    expect(await screen.findByText('Não foi possível equipar a moldura. Tente de novo.')).toBeTruthy()
    expect(document.querySelector('.achievement-tier.is-equipped .is-pass-silver-frame')).not.toBeNull()
    expect(document.querySelector('.achievement-tier.is-equipped .is-milestone-goals-frame')).toBeNull()
  })

  it('persists dismissals by account and award instead of dismissing every future unlock', async () => {
    serve()
    const first = mount()
    expect(await screen.findByText('Moldura desbloqueada')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Dispensar aviso' }))
    expect(screen.queryByText('Moldura desbloqueada')).toBeNull()
    first.unmount()
    serve({ ...response, awards: [...response.awards, award('new-award', 'milestone_wins_gold')] })
    const second = mount()
    const notice = await screen.findByText('Moldura desbloqueada')
    expect(notice.closest('.achievement-notice')?.textContent).toContain('Vitórias · Ouro')
    expect(notice.closest('.achievement-notice')?.textContent).not.toContain('Gols · Bronze')
    second.unmount()
    serve()
    mount('legacy', 'player-b')
    expect(await screen.findByText('Moldura desbloqueada')).toBeTruthy()
  })

  it.each(['missing', 'throw', {}, null])('keeps the legacy Passport usable with achievements unavailable (%s)', async (payload) => {
    serve(payload)
    mount()
    expect(await screen.findByRole('heading', { name: 'Seu passaporte' })).toBeTruthy()
    expect(screen.queryByRole('region', { name: 'Conquistas' })).toBeNull()
  })
})

describe('Passport achievements: the frame other players see', () => {
  const current = (label: string) => `Moldura em uso no perfil e nas salas: ${label}.`

  it('replaces an active Patrono frame, never through the legacy equip, and keeps it after a reload', async () => {
    const goal = award('goal-bronze', 'milestone_goals_bronze')
    const achievements = { ...response, awards: [goal, award('pass-silver', 'pass_s7_silver')] }
    // 0116: the reserve award of a Patrono loadout is the goal bronze, but the profile shows the Patrono frame.
    const loadout: Loadout = { frame: 'patron_aurora', awardId: goal.id }
    const rpc = serve(achievements, 'apply', null, loadout)
    const first = mount('legacy', 'player-a', true)
    expect(await screen.findByText(current(multiplayerFrameLabel('patron_aurora')))).toBeTruthy()
    expect(document.querySelector('.achievement-tier.is-equipped')).toBeNull()
    expect(screen.queryByText('Em uso')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Equipar Gols · Bronze' }))
    expect(await screen.findByText('Moldura equipada.')).toBeTruthy()
    expect(screen.getByText(current('Gols · Bronze'))).toBeTruthy()
    expect(document.querySelector('.achievement-tier.is-equipped .is-milestone-goals-frame')).not.toBeNull()
    expect(rpc).toHaveBeenCalledWith('multiplayer_equip_achievement_frame', { p_award_id: goal.id })
    expect(rpc).not.toHaveBeenCalledWith('multiplayer_equip_medal', expect.anything())
    first.unmount()

    mount('legacy', 'player-a', true)
    expect(await screen.findByText(current('Gols · Bronze'))).toBeTruthy()
    const tier = screen.getByText('Em uso').closest('li')!
    expect(tier.querySelector('.is-milestone-goals-frame')).not.toBeNull()
    expect(document.querySelectorAll('.achievement-tier.is-equipped')).toHaveLength(1)
  })

  it('keeps an equipped Silver and its dismissal receipt when the target rises', async () => {
    setPassNowForTests(Date.parse(SEASON_7_DAY))
    const silver = { ...award('goal-silver', 'milestone_goals_silver'), source_season_number: 7, awarded_at: SEASON_7_DAY }
    const loadout: Loadout = { frame: silver.medal_key, awardId: silver.id }
    const account = { counts: { ...response.counts, goals: 800 }, awards: [silver] }
    const receipt = `38-0:achievement-seen:v1:passport:player-a:${silver.id}`
    serve({ ...seasonSevenResponse('previous'), ...account }, 'apply', null, loadout)
    const first = mount()
    expect(await screen.findByText(current('Gols · Prata'))).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Dispensar aviso' }))
    expect(localStorage.getItem(receipt)).toBe('seen')
    first.unmount()

    const rpc = serve({ ...seasonSevenResponse('recalibrated'), ...account }, 'apply', null, loadout)
    mount()
    expect(await screen.findByText(current('Gols · Prata'))).toBeTruthy()
    const tier = screen.getByText('Prata · Temporada 7').closest('li')!
    expect(within(tier).getByText('Já conquistada')).toBeTruthy()
    expect(within(tier).getByText('Em uso')).toBeTruthy()
    expect(within(tier).queryByText('800 / 900')).toBeNull()
    expect(screen.queryByText('Moldura desbloqueada')).toBeNull()
    expect(localStorage.getItem(receipt)).toBe('seen')
    expect(rpc).not.toHaveBeenCalledWith('multiplayer_equip_achievement_frame', expect.anything())
  })

  it('equips on a plain account with no frame and keeps it after a reload', async () => {
    const loadout: Loadout = { frame: null, awardId: null }
    serve(response, 'apply', null, loadout)
    const first = mount()
    expect(await screen.findByText('Nenhuma moldura em uso no perfil e nas salas.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Equipar Gols · Bronze' }))
    expect(await screen.findByText(current('Gols · Bronze'))).toBeTruthy()
    first.unmount()
    mount()
    expect(await screen.findByText(current('Gols · Bronze'))).toBeTruthy()
    expect(document.querySelector('.achievement-tier.is-equipped .is-milestone-goals-frame')).not.toBeNull()
  })

  it.each([
    ['refuses an award the account does not own', { error: { message: 'multiplayer-frame-medal-not-owned' } }],
    ['reads back another frame', { data: { award_id: 'goal-bronze', equipped_frame_key: 'patron_aurora' } }],
    ['answers without a frame', { data: true }],
  ] as const)('reports a failure and keeps the frame in use when the server %s', async (_label, answer) => {
    serve(response, answer, null, { frame: 'patron_aurora', awardId: 'goal-bronze' })
    mount('legacy', 'player-a', true)
    fireEvent.click(await screen.findByRole('button', { name: 'Equipar Gols · Bronze' }))
    expect(await screen.findByText('Não foi possível equipar a moldura. Tente de novo.')).toBeTruthy()
    expect(screen.getByText(current(multiplayerFrameLabel('patron_aurora')))).toBeTruthy()
    expect(document.querySelector('.achievement-tier.is-equipped')).toBeNull()
  })

  it('draws the equipped achievement frame on the profile and the seat of a Patrono', () => {
    expect(multiplayerPlayerFrameKey({ is_patron: true, is_member: true, equipped_frame_key: 'milestone_goals_bronze' })).toBe('milestone_goals_bronze')
    expect(multiplayerPlayerFrameKey({ is_member: false, equipped_frame_key: 'pass_s7_silver' })).toBe('pass_s7_silver')
  })
})
