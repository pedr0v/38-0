// @vitest-environment jsdom
//
// The practice run of the Patrono, "Draft livre (treino)": the row of the Home, the sheet it opens
// (the lock for everybody else, two choices for a Patrono), the picker of the XI, and the flag that
// keeps the run out of every record (src/practiceRun.ts). The engine rules are in
// tests/engine.test.ts; the final paper is in tests/season-share.test.tsx; the start-time check of
// App is in tests/free-draft-app.test.tsx.
import './dom-setup'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { createElement, useEffect, useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  trackEvent: vi.fn(),
  patronCallAvailable: vi.fn(() => true),
}))

vi.mock('../src/analytics', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/analytics')>(),
  trackEvent: mocks.trackEvent,
}))
// The tier sells here (the Brazilian website): the lock shows its call.
vi.mock('../src/patronOffer', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/patronOffer')>(),
  patronCallAvailable: mocks.patronCallAvailable,
}))

import { AuthCtx, type AuthValue } from '../src/authContext'
import { setConfirmHost, type ConfirmRequest } from '../src/confirm'
import { FreeDraftEntry } from '../src/components/FreeDraftEntry'
import { createDailyChallengeTrace } from '../src/dailyLeaderboard'
import { getPool, loadPool } from '../src/data/squads'
import type { Squad } from '../src/data/types'
import { draftFromLabel } from '../src/draftUi'
import { challengeDayIndex, challengeNumber, dailyChallengeFor } from '../src/engine/daily'
import { isDraftDone, type DraftState } from '../src/engine/draft'
import { ENGINE_VERSION } from '../src/engine/engineVersion'
import { FORMATIONS } from '../src/engine/formations'
import { freeDraftCandidates, placeFreeDraftPlayer, startFreeDraft } from '../src/engine/freeDraft'
import type { SeasonState } from '../src/engine/season'
import { competitionName } from '../src/engine/sim'
import { startDraftFlow } from '../src/gameFlow'
import { setLang } from '../src/i18n'
import { PATRON_FREE_DRAFT_SURFACE, isPatronCallSurface } from '../src/patronOffer'
import { clearDraftSnapshot, clearSave, loadDraftSnapshot, loadGame, saveDraftSnapshot, saveGame, saveSummary, type SaveData } from '../src/persistence'
import { practiceCompetitions } from '../src/practiceCompetitions'
import {
  countsForRecords, freeDraftName, freeDraftPitch, practiceConfig, practiceEventFlag, practiceRunNotice, practiceStartAllowed,
} from '../src/practiceRun'
import { confirmGameStart, progressReplacedByPractice } from '../src/startConfirm'
import { FREE_DRAFT_PAGE, FreeDraft } from '../src/screens/FreeDraft'
import { Home, type GameConfig } from '../src/screens/Home'
import { runSeason, startSeason, POOLS } from './harness'

const noop = () => {}

function auth(overrides: Partial<AuthValue> = {}): AuthValue {
  return {
    ready: true, paidResolved: true, session: null, userId: null, email: null, isRegistered: false, paid: false, patron: false,
    lifetimeMember: false, lifetimePatron: false, renewsAt: null, provider: null, subscriptionActive: false, discordId: null,
    displayName: null, displayNameChangedAt: null, favoriteClub: null, favoriteClubPrompted: true, cloudEnabled: false,
    wakeAuth: noop,
    ...overrides,
  } as AuthValue
}
const GUEST = () => auth()
const FREE = () => auth({ userId: 'u-free', isRegistered: true })
const MEMBER = () => auth({ userId: 'u-member', isRegistered: true, paid: true })
const PATRON = () => auth({ userId: 'u-patron', isRegistered: true, paid: true, patron: true })

const TICKET = { league: 'english', mode: 'roundRobin', formationId: '4-4-2', style: 'offensive', teamName: 'Galáticos' } as const
const FORMATION_OPTIONS = FORMATIONS.map((formation) => ({ id: formation.id, label: formation.name }))

beforeEach(() => {
  localStorage.clear()
  setLang('pt')
  mocks.trackEvent.mockClear()
  mocks.patronCallAvailable.mockReset().mockReturnValue(true)
})
afterEach(() => cleanup())

describe('the flag of a practice run', () => {
  const normal = { practice: undefined }
  const practice = { practice: true as const }

  it('answers "does it count" for every write, and marks the events', () => {
    expect(countsForRecords(normal)).toBe(true)
    expect(countsForRecords({})).toBe(true)
    expect(countsForRecords(practice)).toBe(false)
    expect(practiceEventFlag(normal)).toEqual({})
    expect(practiceEventFlag(practice)).toEqual({ practice: true })
  })

  it('lets only a Patrono start one, and never stands in the way of a normal game', () => {
    expect(practiceStartAllowed(practice, { patron: true })).toBe(true)
    expect(practiceStartAllowed(practice, { patron: false })).toBe(false)
    expect(practiceStartAllowed(normal, { patron: false })).toBe(true)
  })

  it('builds the config from the five choices alone', () => {
    const dirty = {
      ...TICKET, encyclopedia: true, manager: true, stars: true, seed: 5, daily: 321, dailySlot: 'x', challenge: true, weekendPool: true,
    } as unknown as GameConfig
    expect(practiceConfig(dirty)).toEqual({
      league: 'english', mode: 'roundRobin', formationId: '4-4-2', style: 'offensive', teamName: 'Galáticos',
      encyclopedia: false, manager: false, stars: false, practice: true,
    })
  })

  it('uses a patron_ surface, so the plans page opens on the Patrono section', () => {
    expect(PATRON_FREE_DRAFT_SURFACE).toBe('patron_free_draft_lock')
    expect(isPatronCallSurface(PATRON_FREE_DRAFT_SURFACE)).toBe(true)
  })

  it.each([
    ['pt', 'Draft livre (treino)', 'Monte qualquer time, sem sorteio, e simule. Não conta para troféus nem ranking.', 'Treino: não conta para troféus nem ranking'],
    ['en', 'Free draft (practice)', 'Build any team, no draw, and simulate. It does not count for trophies or rankings.', 'Practice: it does not count for trophies or rankings'],
    ['es', 'Draft libre (práctica)', 'Arma cualquier equipo, sin sorteo, y simula. No cuenta para trofeos ni ranking.', 'Práctica: no cuenta para trofeos ni ranking'],
  ] as const)('prints its texts in %s', (lang, name, pitch, notice) => {
    setLang(lang)
    expect(freeDraftName()).toBe(name)
    expect(freeDraftPitch()).toBe(pitch)
    expect(practiceRunNotice()).toBe(notice)
  })
})

describe('the saved practice run', () => {
  const cfg = (): GameConfig => ({ ...practiceConfig(TICKET), seed: 42, engineVersion: ENGINE_VERSION })

  it('resumes a half-built XI as a practice draft', () => {
    const pool = POOLS.english()
    const formation = FORMATIONS.find((item) => item.id === '4-4-2')!
    let draft = startFreeDraft(pool, formation)
    for (const slotIndex of [0, 3, 9]) {
      const [candidate] = freeDraftCandidates(draft, pool, slotIndex)
      draft = placeFreeDraftPlayer(draft, candidate.squad, candidate.player, slotIndex)
    }
    expect(saveDraftSnapshot({ config: cfg(), draft, rosterDraft: null }, 'u-patron')).toBe(true)
    const restored = loadDraftSnapshot('u-patron')
    expect(restored?.config.practice).toBe(true)
    expect(restored?.draft?.picks.map((pick) => pick?.name ?? null)).toEqual(draft.picks.map((pick) => pick?.name ?? null))
    // The snapshot holds the XI and one squad, not the pool: a pool has hundreds of squads.
    const stored = localStorage.getItem('38-0:draft-progress:user:u-patron') ?? ''
    expect(stored.length).toBeGreaterThan(0)
    expect(stored.length).toBeLessThan(JSON.stringify(pool).length / 20)
    clearDraftSnapshot('u-patron')
  })

  it('keeps the flag in the campaign save, and the Home says it is a practice run', () => {
    const run = runSeason('roundRobin', 'english', POOLS.english(), 5, 0)!
    const season = { ...run.season, phase: 'league' as const, round: 0, history: [] }
    const save = (config: GameConfig): SaveData => ({
      config, season, picks: [], userXI: season.xiByTeam[season.userIndex], userTeam: season.teams[season.userIndex], savedAt: '20/11 10:00',
    })
    expect(saveGame(save(cfg()), 'u-patron')).toBe(true)
    expect(loadGame('u-patron')?.config.practice).toBe(true)
    for (const [lang, word] of [['pt', 'Treino'], ['en', 'Practice'], ['es', 'Práctica']] as const) {
      setLang(lang)
      expect(saveSummary('u-patron')?.detail.startsWith(`${word} · `), lang).toBe(true)
    }
    setLang('pt')
    // A normal save keeps its own word.
    const normal: GameConfig = { ...cfg() }
    delete normal.practice
    expect(saveGame(save(normal), 'u-patron')).toBe(true)
    expect(loadGame('u-patron')?.config.practice).toBeUndefined()
    expect(saveSummary('u-patron')?.detail.startsWith('Cartola · ')).toBe(true)
  })

  it('refuses a config whose flag is anything but true', () => {
    const pool = POOLS.english()
    const draft = startFreeDraft(pool, FORMATIONS.find((item) => item.id === '4-4-2')!)
    saveDraftSnapshot({ config: { ...cfg(), practice: 'yes' as unknown as true }, draft, rosterDraft: null }, 'u-patron')
    expect(loadDraftSnapshot('u-patron')).toBeNull()
  })

  it('refuses a practice config that is also a Daily, in the draft and in the save', () => {
    const pool = POOLS.english()
    const draft = startFreeDraft(pool, FORMATIONS.find((item) => item.id === '4-4-2')!)
    const daily: GameConfig = { ...cfg(), daily: 321, dailyAttempt: 1 }
    // The same draft is kept without the Daily mark, and with it on a config that is no practice run.
    expect(saveDraftSnapshot({ config: cfg(), draft, rosterDraft: null }, 'u-patron')).toBe(true)
    expect(loadDraftSnapshot('u-patron')?.config.practice).toBe(true)
    // With both marks and a trace, nothing resumes: a tampered run never reaches the ranking.
    const trace = createDailyChallengeTrace({ formationId: '4-4-2', style: 'offensive', attempt: 1, encyclopedia: false })
    expect(saveDraftSnapshot({ config: daily, draft, rosterDraft: null, dailyTrace: trace }, 'u-patron')).toBe(true)
    expect(loadDraftSnapshot('u-patron')).toBeNull()
    // Without a trace it is the shape of an old Daily save: it resumes with no Daily mark at all.
    expect(saveDraftSnapshot({ config: daily, draft, rosterDraft: null }, 'u-patron')).toBe(true)
    const demoted = loadDraftSnapshot('u-patron')
    expect(demoted?.config.practice).toBe(true)
    expect(demoted?.config.daily).toBeUndefined()

    const run = runSeason('roundRobin', 'english', POOLS.english(), 5, 0)!
    const season = { ...run.season, phase: 'league' as const, round: 0, history: [] }
    expect(saveGame({
      config: daily, season, picks: [], userXI: season.xiByTeam[season.userIndex], userTeam: season.teams[season.userIndex], savedAt: '20/11 10:00',
    }, 'u-patron')).toBe(true)
    const loaded = loadGame('u-patron')
    expect(loaded?.config.practice).toBe(true)
    expect(loaded?.config.daily).toBeUndefined()
    expect(loaded?.dailyTrace).toBeUndefined()
    clearDraftSnapshot('u-patron')
  })
})

function entry(value: AuthValue, props: Partial<Parameters<typeof FreeDraftEntry>[0]> = {}) {
  const handlers = { onStart: vi.fn(), onUpsell: vi.fn(), onClose: vi.fn() }
  const view = render(createElement(AuthCtx.Provider, { value }, createElement(FreeDraftEntry, {
    ticket: TICKET, formations: FORMATION_OPTIONS, ...handlers, ...props,
  })))
  return { ...handlers, view, dialog: () => screen.getByRole('dialog') }
}

describe('the sheet of the Home row', () => {
  it.each([
    ['a visitor', GUEST],
    ['a free account', FREE],
    ['a member', MEMBER],
  ])('shows %s the lock: the badge, the one line and the call, and nothing of the mode', (_who, account) => {
    const { dialog, onUpsell, onStart } = entry(account())
    expect(within(dialog()).getByRole('heading', { name: 'Draft livre (treino)' })).toBeTruthy()
    expect(dialog().querySelector('.patron-badge')?.textContent).toBe('PATRONO')
    expect(within(dialog()).getByText('Monte qualquer time, sem sorteio, e simule. Não conta para troféus nem ranking.')).toBeTruthy()
    // Nothing of the Patrono's side leaks: no choice, no start.
    expect(dialog().querySelector('select')).toBeNull()
    expect(within(dialog()).queryByRole('button', { name: /Montar o time/ })).toBeNull()

    fireEvent.click(within(dialog()).getByRole('button', { name: 'Ver como ter' }))
    expect(onUpsell).toHaveBeenCalledTimes(1)
    expect(onUpsell).toHaveBeenCalledWith('patron_free_draft_lock')
    expect(mocks.trackEvent).toHaveBeenCalledWith('membership_cta_clicked', { surface: 'patron_free_draft_lock', action: 'see_patron' })
    expect(onStart).not.toHaveBeenCalled()
  })

  it('keeps the lock without the call where the tier is not sold', () => {
    mocks.patronCallAvailable.mockReturnValue(false)
    const { dialog } = entry(FREE())
    expect(within(dialog()).getByText(/Monte qualquer time, sem sorteio/)).toBeTruthy()
    expect(within(dialog()).queryByRole('button', { name: 'Ver como ter' })).toBeNull()
  })

  it.each([
    ['the session', { ready: false }],
    ['the profile of a signed-in account', { userId: 'u-patron', isRegistered: true, paidResolved: false }],
  ])('shows neither the lock nor the choices while %s loads', (_what, pending) => {
    const { dialog } = entry(auth(pending))
    expect(within(dialog()).getByRole('status').textContent).toBe('Carregando…')
    expect(within(dialog()).queryByText(/Monte qualquer time/)).toBeNull()
    expect(within(dialog()).queryByRole('button', { name: 'Ver como ter' })).toBeNull()
    expect(dialog().querySelector('select')).toBeNull()
  })

  it('lets a Patrono choose the competition and the formation, and starts a practice config', () => {
    const { dialog, onStart, onClose, onUpsell } = entry(PATRON())
    expect(within(dialog()).queryByText(/Monte qualquer time/)).toBeNull()
    expect(within(dialog()).queryByRole('button', { name: 'Ver como ter' })).toBeNull()
    const competition = within(dialog()).getByLabelText('Campeonato') as HTMLSelectElement
    const formation = within(dialog()).getByLabelText('Formação') as HTMLSelectElement
    // It opens on the ticket of the Home.
    expect(competition.selectedOptions[0].textContent).toBe('Premier League')
    expect(formation.value).toBe('4-4-2')
    // Every competition this account can enter, by the names of the Home, plus the two 2026 eras.
    const offered = practiceCompetitions(true, Date.now())
    expect(Array.from(competition.options).map((option) => option.textContent)).toEqual(offered.map((item) => item.name))
    expect(offered.map((item) => item.name)).toEqual(expect.arrayContaining(['Brasileirão', 'Brasileirão 2026', 'Copa do Mundo', 'Copa do Mundo 2026', 'Libertadores']))
    expect(within(dialog()).getByRole('note').textContent).toBe('Treino: não conta para troféus nem ranking')

    fireEvent.change(competition, { target: { value: 'copa-do-mundo-2026' } })
    fireEvent.change(formation, { target: { value: '4-3-3' } })
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Montar o time →' }))
    expect(onStart).toHaveBeenCalledTimes(1)
    expect(onStart).toHaveBeenCalledWith({
      league: 'wc2026', mode: 'worldcup', formationId: '4-3-3', style: 'offensive', teamName: 'Galáticos',
      encyclopedia: false, manager: false, stars: false, practice: true,
    })
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(onUpsell).not.toHaveBeenCalled()
  })

  it('offers a free account only what it can enter, should it ever reach the list', () => {
    const free = practiceCompetitions(false, Date.now())
    const member = practiceCompetitions(true, Date.now())
    expect(free.length).toBeLessThan(member.length)
    expect(free.some((item) => item.mode === 'season')).toBe(false)
    expect(member.some((item) => item.mode === 'season')).toBe(true)
  })

  it.each([
    ['en', 'Free draft (practice)', 'PATRON', 'Build any team, no draw, and simulate. It does not count for trophies or rankings.', 'See how to get it', 'Close'],
    ['es', 'Draft libre (práctica)', 'PATRONO', 'Arma cualquier equipo, sin sorteo, y simula. No cuenta para trofeos ni ranking.', 'Ver cómo tenerlo', 'Cerrar'],
  ] as const)('prints the lock in %s', (lang, title, badge, line, call, close) => {
    setLang(lang)
    const { dialog } = entry(FREE())
    expect(within(dialog()).getByRole('heading', { name: title })).toBeTruthy()
    expect(dialog().querySelector('.patron-badge')?.textContent).toBe(badge)
    expect(within(dialog()).getByText(line)).toBeTruthy()
    expect(within(dialog()).getByRole('button', { name: call })).toBeTruthy()
    expect(within(dialog()).getByRole('button', { name: close })).toBeTruthy()
  })

  it.each([
    ['en', 'Competition', 'Formation', 'Build the team →', 'Practice: it does not count for trophies or rankings'],
    ['es', 'Campeonato', 'Formación', 'Armar el equipo →', 'Práctica: no cuenta para trofeos ni ranking'],
  ] as const)('prints the choices of a Patrono in %s', (lang, competition, formation, start, notice) => {
    setLang(lang)
    const { dialog } = entry(PATRON())
    expect(within(dialog()).getByLabelText(competition)).toBeTruthy()
    expect(within(dialog()).getByLabelText(formation)).toBeTruthy()
    expect(within(dialog()).getByRole('button', { name: start })).toBeTruthy()
    expect(within(dialog()).getByRole('note').textContent).toBe(notice)
  })
})

describe('the row of the Home', () => {
  const home = (value: AuthValue, handlers: { onStart?: (config: GameConfig) => void; onUpsell?: (surface: string) => void } = {}) =>
    render(createElement(AuthCtx.Provider, { value }, createElement(Home, {
      onStart: handlers.onStart ?? noop, onContinue: noop, onTrophies: noop, onUpsell: handlers.onUpsell,
    })))
  const row = (container: HTMLElement) => container.querySelector<HTMLButtonElement>('.h1a-solo .h1a-free-draft')

  it('is the same row for every account, in the solo section, with the PATRONO badge', () => {
    const html: string[] = []
    for (const account of [GUEST(), FREE(), MEMBER(), PATRON(), auth({ userId: 'u-x', isRegistered: true, paidResolved: false })]) {
      const { container, unmount } = home(account)
      const button = row(container)
      expect(button).toBeTruthy()
      expect(button!.querySelector('strong')?.textContent).toBe('Draft livre (treino)')
      expect(button!.querySelector('.patron-badge')?.textContent).toBe('PATRONO')
      // After the competition grid: the first fold of the Home does not move.
      expect(button!.previousElementSibling?.classList.contains('h1a-solo-grid')).toBe(true)
      html.push(button!.outerHTML)
      unmount()
    }
    // Nothing in it depends on the account, so it never shifts when the session resolves.
    expect(new Set(html).size).toBe(1)
  })

  it.each([
    ['en', 'Free draft (practice)', 'PATRON', 'build any team, no draw'],
    ['es', 'Draft libre (práctica)', 'PATRONO', 'arma cualquier equipo, sin sorteo'],
  ] as const)('prints the row in %s', (lang, name, badge, hint) => {
    setLang(lang)
    const { container } = home(GUEST())
    expect(row(container)!.querySelector('strong')?.textContent).toBe(name)
    expect(row(container)!.querySelector('.patron-badge')?.textContent).toBe(badge)
    expect(row(container)!.querySelector('.h1a-free-draft-desc')?.textContent).toBe(hint)
  })

  it('opens the lock for a free account, and its call opens the plans page on the surface', async () => {
    const onUpsell = vi.fn()
    const onStart = vi.fn()
    const { container } = home(FREE(), { onUpsell, onStart })
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(row(container)!)
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText(/Monte qualquer time, sem sorteio, e simule/)).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Ver como ter' }))
    expect(onUpsell).toHaveBeenCalledWith('patron_free_draft_lock')
    expect(onStart).not.toHaveBeenCalled()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Fechar' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('starts the practice run of a Patrono through the start handler of the Home', async () => {
    const onStart = vi.fn()
    const { container } = home(PATRON(), { onStart })
    fireEvent.click(row(container)!)
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Montar o time →' }))
    expect(onStart).toHaveBeenCalledTimes(1)
    const config = onStart.mock.calls[0][0] as GameConfig
    expect(config.practice).toBe(true)
    expect(config).toMatchObject({ manager: false, stars: false, encyclopedia: false })
    expect(config.daily).toBeUndefined()
    expect(config.challenge).toBeUndefined()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })
})

// ---------------------------------------------------------------------------------------------
// The picker
// ---------------------------------------------------------------------------------------------

const PICKER_CONFIG: GameConfig = { ...practiceConfig({ ...TICKET, formationId: '4-4-2' }), seed: 7, engineVersion: ENGINE_VERSION }
let pool: Squad[] = []

function Picker({ initial, onDone, onDraft }: { initial: DraftState; onDone: (draft?: DraftState) => void; onDraft: (draft: DraftState) => void }) {
  const [draft, setDraft] = useState(initial)
  // The test reads the draft the picker holds after each change.
  useEffect(() => { onDraft(draft) }, [draft, onDraft])
  return createElement(FreeDraft, { draft, config: PICKER_CONFIG, onChange: setDraft, onDone })
}

async function picker(initial?: DraftState) {
  await loadPool('english', false, ENGINE_VERSION)
  pool = getPool('english', false, ENGINE_VERSION)
  const formation = FORMATIONS.find((item) => item.id === '4-4-2')!
  const seen = { draft: initial ?? startFreeDraft(pool, formation) }
  const onDone = vi.fn()
  const onDraft = (draft: DraftState) => { seen.draft = draft }
  const view = render(createElement(Picker, { initial: seen.draft, onDone, onDraft }))
  await waitFor(() => expect(view.container.querySelector('.fd-list')).toBeTruthy())
  return { view, onDone, seen, formation }
}

const rows = (container: HTMLElement) => Array.from(container.querySelectorAll<HTMLButtonElement>('.fd-player'))
const slotChips = (container: HTMLElement) => Array.from(container.querySelectorAll<HTMLButtonElement>('.fd-slot'))
const simulate = () => screen.getByRole('button', { name: 'Simular →' }) as HTMLButtonElement

describe('the picker of the XI', () => {
  it('opens on the first slot with a capped list, best first, and "Simular" off', async () => {
    const { view, seen } = await picker()
    const { container } = view
    expect(container.querySelector('.fd-notice')?.textContent).toBe('Treino: não conta para troféus nem ranking')
    expect(slotChips(container)).toHaveLength(11)
    expect(slotChips(container)[0].getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByRole('heading', { name: 'Quem joga de GOL?' })).toBeTruthy()

    const candidates = freeDraftCandidates(seen.draft, pool, 0)
    expect(candidates.length).toBeGreaterThan(FREE_DRAFT_PAGE)
    // A page of the list, never the whole pool: a phone draws 40 rows, not hundreds.
    expect(rows(container)).toHaveLength(FREE_DRAFT_PAGE)
    expect(container.querySelector('.fd-count')?.textContent).toBe(`${candidates.length} jogadores`)
    const ratings = rows(container).map((item) => Number(item.querySelector('.fd-rating')?.textContent))
    expect(ratings).toEqual([...ratings].sort((a, b) => b - a))
    // Each row: rating, name, position and the squad.
    for (const item of rows(container)) {
      expect(item.querySelector('.fd-player-name')?.textContent?.length).toBeGreaterThan(0)
      expect(item.querySelector('.fd-player-pos')?.textContent).toContain('GOL')
      expect(item.querySelector('.fd-player-from')?.textContent?.length).toBeGreaterThan(0)
    }
    fireEvent.click(screen.getByRole('button', { name: `Mostrar mais (${candidates.length - FREE_DRAFT_PAGE})` }))
    expect(rows(container)).toHaveLength(Math.min(candidates.length, FREE_DRAFT_PAGE * 2))

    expect(simulate().disabled).toBe(true)
  })

  it('filters by text, without accents or case, and by squad', async () => {
    const { view, seen } = await picker()
    const { container } = view
    const candidates = freeDraftCandidates(seen.draft, pool, 0)
    const search = screen.getByLabelText('Buscar') as HTMLInputElement
    const target = candidates.find(({ player }) => /[áéíóúãõâêôç]/i.test(player.name)) ?? candidates[0]
    const typed = target.player.name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase()
    fireEvent.change(search, { target: { value: typed } })
    expect(rows(container).length).toBeGreaterThan(0)
    expect(rows(container).length).toBeLessThan(FREE_DRAFT_PAGE)
    expect(rows(container).some((item) => item.querySelector('.fd-player-name')?.textContent === target.player.name)).toBe(true)

    fireEvent.change(search, { target: { value: 'zzzz-ninguém' } })
    expect(rows(container)).toHaveLength(0)
    expect(screen.getByText('Nenhum jogador encontrado.')).toBeTruthy()
    fireEvent.change(search, { target: { value: '' } })

    const squad = candidates[0].squad
    const select = screen.getByLabelText('Elenco') as HTMLSelectElement
    expect(select.options[0].textContent).toBe('Todos os elencos')
    fireEvent.change(select, { target: { value: squad.id } })
    const ofSquad = candidates.filter((candidate) => candidate.squad.id === squad.id)
    expect(rows(container)).toHaveLength(ofSquad.length)
    expect(rows(container).map((item) => item.querySelector('.fd-player-name')?.textContent).sort())
      .toEqual(ofSquad.map(({ player }) => player.name).sort())
    // The team name is searchable too.
    fireEvent.change(select, { target: { value: '' } })
    fireEvent.change(search, { target: { value: squad.club.slice(0, 5).toLowerCase() } })
    expect(rows(container).length).toBeGreaterThan(0)
  })

  it('signs the clicked player, moves on to the next open slot with the focus, and says so', async () => {
    const { view, seen } = await picker()
    const { container } = view
    const first = rows(container)[0]
    const name = first.querySelector('.fd-player-name')!.textContent!
    fireEvent.click(first)
    expect(seen.draft.picks[0]?.name).toBe(name)
    expect(slotChips(container)[0].classList.contains('is-filled')).toBe(true)
    expect(slotChips(container)[0].querySelector('.fd-slot-name')?.textContent).toBe(name)
    expect(slotChips(container)[1].getAttribute('aria-pressed')).toBe('true')
    expect(document.activeElement).toBe(slotChips(container)[1])
    expect(container.querySelector('.fd-sr')?.textContent).toBe(`${name} escalado: GOL`)
    // The line-up panel of the drawn draft shows him too.
    expect(container.querySelector('.lineup-panel .slot-row .slot-name')?.textContent).toBe(name)
    expect(container.querySelector('.draft-dock-count')?.textContent).toBe('1/11')
  })

  it('never offers a person already in the XI, and lets a filled slot be changed or emptied', async () => {
    const { view, seen, formation } = await picker()
    const { container } = view
    const [zagA, zagB] = formation.slots.flatMap((slot, index) => (slot.pos === 'ZAG' ? [index] : []))
    fireEvent.click(slotChips(container)[zagA])
    const first = rows(container)[0]
    const signedName = first.querySelector('.fd-player-name')!.textContent!
    fireEvent.click(first)
    const signed = seen.draft.picks[zagA]!
    // The focus went to the next open slot (the keeper); go to the other centre-back slot.
    fireEvent.click(slotChips(container)[zagB])
    fireEvent.change(screen.getByLabelText('Buscar'), { target: { value: signedName } })
    for (const candidate of freeDraftCandidates(seen.draft, pool, zagB)) {
      expect(candidate.player.name === signed.name && candidate.squad.id === signed.squadId).toBe(false)
    }
    const signedFrom = draftFromLabel(signed.club, signed.year)
    expect(rows(container).some((item) =>
      item.querySelector('.fd-player-name')?.textContent === signed.name &&
      item.querySelector('.fd-player-from')?.textContent === signedFrom)).toBe(false)

    // Back on his slot: he can be taken out.
    fireEvent.click(slotChips(container)[zagA])
    fireEvent.click(screen.getByRole('button', { name: `Tirar ${signedName}` }))
    expect(seen.draft.picks[zagA]).toBeNull()
    expect(slotChips(container)[zagA].classList.contains('is-filled')).toBe(false)
    expect(container.querySelector('.fd-sr')?.textContent).toBe(`${signedName} saiu do time`)
  })

  it('turns "Simular" on only with the eleven chosen, and hands the finished draft over', async () => {
    const { view, seen, onDone } = await picker()
    const { container } = view
    for (let pick = 0; pick < 10; pick++) {
      fireEvent.click(rows(container)[0])
      expect(simulate().disabled).toBe(true)
    }
    fireEvent.click(simulate())
    expect(onDone).not.toHaveBeenCalled()
    fireEvent.click(rows(container)[0])
    expect(isDraftDone(seen.draft)).toBe(true)
    expect(screen.getByText('Escalação fechada!')).toBeTruthy()
    expect(simulate().disabled).toBe(false)
    fireEvent.click(simulate())
    expect(onDone).toHaveBeenCalledTimes(1)
    expect(onDone.mock.calls[0][0]).toBe(seen.draft)
    expect(new Set(seen.draft.picks.map((pick) => `${pick!.name}|${pick!.squadId}`)).size).toBe(11)
    // Taking one out turns it off again.
    fireEvent.click(slotChips(container)[4])
    fireEvent.click(screen.getByRole('button', { name: /^Tirar / }))
    expect(simulate().disabled).toBe(true)
  })

  it('is driven by the keyboard: every control is a native button, field or select with a name', async () => {
    const { view } = await picker()
    const { container } = view
    expect(container.querySelector('.fd-slots')?.getAttribute('role')).toBe('group')
    expect(container.querySelector('.fd-slots')?.getAttribute('aria-label')).toBe('Posições do time')
    for (const control of container.querySelectorAll('.fd-slot, .fd-player, .fd-more, .draft-start')) {
      expect(control.tagName).toBe('BUTTON')
      expect((control as HTMLButtonElement).type).toBe('button')
      expect(control.getAttribute('tabindex')).toBeNull()
    }
    expect(screen.getByLabelText('Buscar').tagName).toBe('INPUT')
    expect(screen.getByLabelText('Elenco').tagName).toBe('SELECT')
    expect(container.querySelector('.fd-sr')?.getAttribute('aria-live')).toBe('polite')
  })

  it.each([
    ['en', 'Practice: it does not count for trophies or rankings', 'Who plays at GK?', 'Search', 'Squad', 'Every squad', 'Simulate →', 'Practice 0/11'],
    ['es', 'Práctica: no cuenta para trofeos ni ranking', '¿Quién juega de POR?', 'Buscar', 'Plantel', 'Todos los planteles', 'Simular →', 'Práctica 0/11'],
  ] as const)('prints itself in %s', async (lang, notice, heading, search, squad, every, start, count) => {
    setLang(lang)
    const { view } = await picker()
    const { container } = view
    expect(container.querySelector('.fd-notice')?.textContent).toBe(notice)
    expect(screen.getByRole('heading', { name: heading })).toBeTruthy()
    expect(screen.getByLabelText(search)).toBeTruthy()
    expect((screen.getByLabelText(squad) as HTMLSelectElement).options[0].textContent).toBe(every)
    expect(screen.getByRole('button', { name: start })).toBeTruthy()
    expect(container.querySelector('.draft-count')?.textContent).toBe(count)
    await act(async () => {})
  })
})

// A practice run is kept in the save and in the draft slot of any campaign (src/startConfirm.ts).
describe('the question before a practice run takes the place of a campaign', () => {
  const counting = (teamName: string): GameConfig => {
    const config: GameConfig = { ...practiceConfig({ ...TICKET, teamName }), seed: 42, engineVersion: ENGINE_VERSION }
    delete config.practice
    return config
  }
  const practice = (): GameConfig => ({ ...practiceConfig(TICKET), seed: 42, engineVersion: ENGINE_VERSION })
  function keepSave(config: GameConfig) {
    const run = runSeason('roundRobin', 'english', POOLS.english(), 5, 0)!
    const season = { ...run.season, phase: 'league' as const, round: 0, history: [] }
    expect(saveGame({
      config, season, picks: [], userXI: season.xiByTeam[season.userIndex], userTeam: season.teams[season.userIndex], savedAt: '20/11 10:00',
    }, 'u-patron')).toBe(true)
  }
  function keepDraft(config: GameConfig) {
    const draft = startFreeDraft(POOLS.english(), FORMATIONS.find((item) => item.id === '4-4-2')!)
    expect(saveDraftSnapshot({ config, draft, rosterDraft: null }, 'u-patron')).toBe(true)
  }

  it('finds the campaign or the draft that counts, and nothing in free slots or in a practice run', () => {
    expect(progressReplacedByPractice('u-patron')).toBeNull()
    keepSave(practice())
    keepDraft(practice())
    expect(progressReplacedByPractice('u-patron')).toBeNull()
    // A draft that counts beside a practice save, and a save that counts beside a practice draft.
    keepDraft(counting('Sorteio FC'))
    expect(progressReplacedByPractice('u-patron')?.teamName).toBe('Sorteio FC')
    keepDraft(practice())
    keepSave(counting('Real FC'))
    expect(progressReplacedByPractice('u-patron')?.teamName).toBe('Real FC')
    // Another account's slots are its own.
    expect(progressReplacedByPractice('u-other')).toBeNull()
    expect(progressReplacedByPractice(null)).toBeNull()
  })

  it('answers yes with no question when nothing is replaced', () => {
    const asked = vi.fn(async () => false)
    const release = setConfirmHost(asked)
    try {
      expect(confirmGameStart(practice(), 'u-patron')).toBe(true)
      keepSave(practice())
      expect(confirmGameStart(practice(), 'u-patron')).toBe(true)
      expect(asked).not.toHaveBeenCalled()
    } finally {
      release()
    }
  })

  it('asks the confirmation sheet of the app shell as a question that erases, and gives its answer back', async () => {
    keepSave(counting('Real FC'))
    const asked: ConfirmRequest[] = []
    for (const yes of [false, true]) {
      const release = setConfirmHost(async (request) => { asked.push(request); return yes })
      try {
        const answer = confirmGameStart(practice(), 'u-patron')
        expect(answer).toBeInstanceOf(Promise)
        expect(await answer).toBe(yes)
      } finally {
        release()
      }
    }
    expect(asked).toHaveLength(2)
    expect(asked[0]).toEqual({
      title: 'Começar o treino e apagar a campanha em andamento?',
      text: 'Real FC · Premier League está salva no mesmo lugar que o treino usa. Com o treino ela é apagada e não dá para retomar.',
      confirmLabel: 'Apagar e treinar',
      cancelLabel: 'Manter a campanha',
      danger: true,
      surface: 'free_draft',
    })
    // Asking changes nothing in the slots.
    expect(loadGame('u-patron')?.config.teamName).toBe('Real FC')
  })

  /** The season of a Daily in the given phase, saved with what lets it go on as that Daily. */
  function keepDailySave(teamName: string, phase: SeasonState['phase'], changes: Partial<GameConfig> = {}) {
    const mode = phase === 'playoffs' ? 'facup' : 'roundRobin'
    const config: GameConfig = {
      ...counting(teamName), league: 'english', mode, daily: challengeNumber(challengeDayIndex(Date.now())), dailyAttempt: 1, ...changes,
    }
    const { s } = startSeason(mode, 'english', mode === 'facup' ? POOLS.englishCup() : POOLS.english(), 5, 0)!
    if (phase === 'playoffs') expect(s.phase).toBe('playoffs')
    expect(saveGame({
      config, season: { ...s, phase }, picks: [], userXI: s.xiByTeam[s.userIndex], userTeam: s.teams[s.userIndex], savedAt: '20/11 10:00', rngState: 1,
      dailyTrace: createDailyChallengeTrace({ formationId: config.formationId, style: config.style, attempt: 1, encyclopedia: false }),
    }, 'u-patron')).toBe(true)
    expect(loadGame('u-patron')).toMatchObject({ config: { teamName, daily: config.daily }, season: { phase } })
  }

  /** The draft of today's Daily, saved as its start saves it. */
  async function keepDailyDraft(teamName: string, replay: Pick<GameConfig, 'dailyReplay'> = {}): Promise<GameConfig> {
    const today = dailyChallengeFor('br', challengeDayIndex(Date.now()))
    const config: GameConfig = {
      league: today.league, mode: today.mode, formationId: today.formationId, style: today.style, teamName, encyclopedia: false,
      manager: false, stars: today.stars, seed: today.seed, daily: challengeNumber(today.dayIndex), dailyAttempt: 1, ...replay,
    }
    const trace = createDailyChallengeTrace({ formationId: config.formationId, style: config.style, attempt: 1, encyclopedia: false })
    await startDraftFlow(config, true, trace, 'u-patron')
    expect(loadDraftSnapshot('u-patron')?.config).toMatchObject({ teamName, daily: config.daily })
    return config
  }

  it('says in the three languages that the attempt of a ranked Daily is already used', async () => {
    const asked = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const daily = await keepDailyDraft('Desafio FC')
    const said = (next: GameConfig, lang: 'pt' | 'en' | 'es') => {
      setLang(lang)
      expect(confirmGameStart(next, 'u-patron')).toBe(false)
      return asked.mock.lastCall![0]
    }
    try {
      for (const [lang, used] of [['pt', 'já foi usada'], ['en', 'is already used'], ['es', 'ya se usó']] as const) {
        const over = said(counting('Outro FC'), lang)
        expect(over).toContain(`Desafio FC · ${competitionName(daily.league, daily.mode)}`)
        expect(over).toContain(used)
        expect(said(practice(), lang)).toContain(used)
        // A campaign in the save hides nothing of the Daily behind it.
        keepSave(counting('Real FC'))
        expect(said(practice(), lang)).toMatch(new RegExp(`Real FC.*${used}`))
        clearSave('u-patron')
      }
    } finally {
      asked.mockRestore()
      setLang('pt')
    }
  })

  it('says what happens to the season of a ranked Daily, alone or with the draft of another one', async () => {
    const asked = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const said = (next: GameConfig, lang: 'pt' | 'en' | 'es') => {
      setLang(lang)
      expect(confirmGameStart(next, 'u-patron')).toBe(false)
      return asked.mock.lastCall![0]
    }
    const texts = {
      pt: {
        season: 'A temporada de Liga FC · Premier League é apagada quando você terminar o novo draft e não dá para retomar.',
        one: 'A tentativa do Desafio já foi usada e não volta.', both: 'As tentativas dos dois Desafios já foram usadas e não voltam.',
        practice: 'É um Desafio do Dia em andamento, e a tentativa dele já foi usada.', draft: 'O draft de Desafio FC', also: 'O draft do seu Desafio do Dia também se perde',
      },
      en: {
        season: 'The season of Liga FC · Premier League is erased when you finish the new draft and cannot be resumed.',
        one: 'The Challenge attempt is already used and does not come back.', both: 'The attempts of both Challenges are already used and do not come back.',
        practice: 'It is a Daily Challenge in progress, and its attempt is already used.', draft: 'The draft of Desafio FC', also: 'The draft of your Daily Challenge is lost with it',
      },
      es: {
        season: 'La temporada de Liga FC · Premier League se borra cuando termines el nuevo draft y no se puede retomar.',
        one: 'El intento del Desafío ya se usó y no se recupera.', both: 'Los intentos de los dos Desafíos ya se usaron y no se recuperan.',
        practice: 'Es un Desafío del Día en curso, y su intento ya se usó.', draft: 'El draft de Desafio FC', also: 'El draft de tu Desafío del Día también se pierde',
      },
    }
    try {
      keepDailySave('Liga FC', 'league')
      for (const lang of ['pt', 'en', 'es'] as const) {
        const text = said(counting('Outro FC'), lang)
        expect(text).toContain(`${texts[lang].season} ${texts[lang].one}`)
        expect(text).not.toContain(texts[lang].draft)
        const before = said(practice(), lang)
        expect(before).toContain(texts[lang].practice)
        expect(before).not.toContain(texts[lang].also)
      }
      await keepDailyDraft('Desafio FC')
      for (const lang of ['pt', 'en', 'es'] as const) {
        const text = said(counting('Outro FC'), lang)
        expect(text).toContain(texts[lang].draft)
        expect(text).toContain(`${texts[lang].season} ${texts[lang].both}`)
        expect(said(practice(), lang)).toMatch(new RegExp(`${texts[lang].practice}.*${texts[lang].also}`))
      }
    } finally {
      asked.mockRestore()
      setLang('pt')
    }
  })

  it('names both ranked Dailies in the question and in its keep button only when a draft and a season are pending', async () => {
    const asked: ConfirmRequest[] = []
    const release = setConfirmHost(async (request) => { asked.push(request); return false })
    const said = async (next: GameConfig, lang: 'pt' | 'en' | 'es') => {
      setLang(lang)
      expect(await confirmGameStart(next, 'u-patron')).toBe(false)
      const { title, confirmLabel, cancelLabel } = asked.at(-1)!
      return [title, confirmLabel, cancelLabel]
    }
    const texts = {
      pt: {
        one: ['Começar outro jogo e perder o Desafio do Dia em andamento?', 'Apagar e começar', 'Manter o Desafio'],
        both: ['Começar outro jogo e perder os dois Desafios do Dia em andamento?', 'Apagar e começar', 'Manter os dois Desafios'],
        practice: ['Começar o treino e apagar a campanha em andamento?', 'Apagar e treinar', 'Manter a campanha'],
      },
      en: {
        one: ['Start another game and lose the Daily Challenge in progress?', 'Erase and start', 'Keep the Challenge'],
        both: ['Start another game and lose both Daily Challenges in progress?', 'Erase and start', 'Keep both Challenges'],
        practice: ['Start the practice run and erase the campaign in progress?', 'Erase and practice', 'Keep the campaign'],
      },
      es: {
        one: ['¿Empezar otra partida y perder el Desafío del Día en curso?', 'Borrar y empezar', 'Mantener el Desafío'],
        both: ['¿Empezar otra partida y perder los dos Desafíos del Día en curso?', 'Borrar y empezar', 'Mantener los dos Desafíos'],
        practice: ['¿Empezar la práctica y borrar la campaña en curso?', 'Borrar y practicar', 'Mantener la campaña'],
      },
    }
    const expectAll = async (ordinary: 'one' | 'both') => {
      for (const lang of ['pt', 'en', 'es'] as const) {
        expect(await said(counting('Outro FC'), lang)).toEqual(texts[lang][ordinary])
        expect(await said(practice(), lang)).toEqual(texts[lang].practice)
      }
      setLang('pt')
    }
    try {
      await keepDailyDraft('Desafio FC')
      await expectAll('one')
      // An ordinary season beside the draft is not a second Challenge.
      keepSave(counting('Real FC'))
      await expectAll('one')
      keepDailySave('Liga FC', 'league')
      await expectAll('both')
      clearDraftSnapshot('u-patron')
      await expectAll('one')
    } finally {
      release()
      setLang('pt')
    }
  })

  it('asks before an ordinary game for the season of a ranked Daily only while it is played, and never before a Career game', () => {
    const asked = vi.fn(async () => false)
    const release = setConfirmHost(asked)
    const next = counting('Outro FC')
    try {
      for (const phase of ['champion', 'eliminated', 'failed'] as const) {
        keepDailySave('Fim FC', phase)
        expect(confirmGameStart(next, 'u-patron')).toBe(true)
      }
      keepDailySave('Arquivo FC', 'league', { dailyReplay: 'archive' })
      expect(confirmGameStart(next, 'u-patron')).toBe(true)
      for (const phase of ['league', 'playoffs'] as const) {
        keepDailySave('Liga FC', phase)
        expect(confirmGameStart({ ...next, careerId: 'career-1' }, 'u-patron')).toBe(true)
        expect(confirmGameStart(next, 'u-other')).toBe(true)
        expect(asked).not.toHaveBeenCalled()
        expect(confirmGameStart(next, 'u-patron')).toBeInstanceOf(Promise)
        expect(asked).toHaveBeenCalledTimes(1)
        asked.mockClear()
      }
    } finally {
      release()
    }
  })

  it('asks before an ordinary game only for the draft of a ranked Daily, and never before a Career game', async () => {
    const asked = vi.fn(async () => false)
    const release = setConfirmHost(asked)
    const next = counting('Outro FC')
    try {
      keepSave(counting('Real FC'))
      for (const kept of [counting('Sorteio FC'), practice()]) {
        keepDraft(kept)
        expect(confirmGameStart(next, 'u-patron')).toBe(true)
      }
      await keepDailyDraft('Arquivo FC', { dailyReplay: 'archive' })
      expect(confirmGameStart(next, 'u-patron')).toBe(true)
      await keepDailyDraft('Desafio FC')
      expect(confirmGameStart({ ...next, careerId: 'career-1' }, 'u-patron')).toBe(true)
      expect(confirmGameStart(next, 'u-other')).toBe(true)
      expect(asked).not.toHaveBeenCalled()
      expect(confirmGameStart(next, 'u-patron')).toBeInstanceOf(Promise)
      expect(asked).toHaveBeenCalledTimes(1)
    } finally {
      release()
    }
  })
})
