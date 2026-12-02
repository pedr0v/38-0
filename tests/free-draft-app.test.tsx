// @vitest-environment jsdom
//
// Where a game starts (App's handleStart), a practice config is asked about again: only a Patrono
// starts one, whatever the menu showed. Anybody else lands on the plans page, on the surface of the
// free draft lock, and no draft exists. The Home here is a stand-in with two buttons that hand App
// a practice config directly, as a tampered menu would.
import './dom-setup'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { createElement } from 'react'
import type { AuthValue } from '../src/authContext'
import { setLang } from '../src/i18n'
import type { GameConfig } from '../src/screens/Home'

let gtag: ReturnType<typeof vi.fn>

const PRACTICE: GameConfig = {
  league: 'english', mode: 'roundRobin', formationId: '4-4-2', style: 'balanced', teamName: 'Treino FC',
  encyclopedia: false, manager: false, stars: false, practice: true,
}
// A practice config that also claims to be a Daily, a friend challenge and a manager game.
const DIRTY = { ...PRACTICE, manager: true, stars: true, encyclopedia: true, daily: 321, dailyAttempt: 1, challenge: true, seed: 99 } as GameConfig

vi.mock('@capacitor/app', () => ({
  App: { addListener: vi.fn(async () => ({ remove: async () => {} })), getLaunchUrl: vi.fn(async () => null), exitApp: vi.fn(async () => {}) },
}))
vi.mock('../src/screens/Home', () => ({
  Home: ({ onStart }: { onStart: (config: GameConfig) => void }) => createElement('div', { 'data-testid': 'home' },
    createElement('button', { type: 'button', onClick: () => onStart(PRACTICE) }, 'start practice'),
    createElement('button', { type: 'button', onClick: () => onStart(DIRTY) }, 'start dirty practice'),
    createElement('button', { type: 'button', onClick: () => onStart({ ...PRACTICE, practice: undefined }) }, 'start normal'),
  ),
}))
// The plans page stands in too: what matters here is the surface it was opened with.
vi.mock('../src/screens/Benefits', () => ({
  Benefits: ({ surface }: { surface?: string | null }) => createElement('div', { 'data-testid': 'benefits', 'data-surface': surface ?? '' }),
}))

function authValue(overrides: Partial<AuthValue> = {}): AuthValue {
  return {
    ready: true, paidResolved: true, session: null, userId: null, email: null, isRegistered: false, paid: false, patron: false,
    lifetimeMember: false, lifetimePatron: false, renewsAt: null, provider: null, subscriptionActive: false, discordId: null,
    displayName: null, displayNameChangedAt: null, favoriteClub: null, favoriteClubPrompted: true, cloudEnabled: false,
    wakeAuth: () => {},
    signInWithEmail: async () => ({ ok: true }),
    verifyEmailCode: async () => ({ ok: true }),
    signInWithGoogle: async () => ({ ok: false }),
    signInWithApple: async () => ({ ok: false }),
    signOut: async () => {},
    deleteAccount: async () => ({ ok: false }),
    refreshProfile: async () => false,
    updateDisplayName: async () => ({ ok: false }),
    setFavoriteClub: async () => ({ ok: false }),
    ...overrides,
  } as AuthValue
}

async function openApp(value: AuthValue) {
  const [{ default: App }, { AuthCtx }, { setActiveStorageUser }] = await Promise.all([
    import('../src/App'),
    import('../src/authContext'),
    import('../src/storageScope'),
  ])
  setActiveStorageUser(value.userId)
  render(createElement(AuthCtx.Provider, { value }, createElement(App)))
  await screen.findByTestId('home')
}

const draftKey = (userId: string | null) => (userId ? `38-0:draft-progress:user:${userId}` : '38-0:draft-progress')
// The keys in the storage. `Object.keys(localStorage)` lists none of them on the Map-backed store of dom-setup.
const storedKeys = () => Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index)!)
const sent = (name: string) => gtag.mock.calls.filter((call) => call[1] === name).map((call) => call[2] as Record<string, unknown>)

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  localStorage.setItem('38-0:lang', 'pt')
  setLang('pt')
  window.history.replaceState(null, '', '/')
  gtag = vi.fn()
  ;(window as unknown as { gtag?: unknown }).gtag = gtag
})

afterEach(() => {
  cleanup()
  delete (window as unknown as { gtag?: unknown }).gtag
  window.history.replaceState(null, '', '/')
  vi.resetModules()
})

describe('the start of a practice run', () => {
  it.each([
    ['a visitor', {}],
    ['a free account', { userId: 'u-free', isRegistered: true }],
    ['a member', { userId: 'u-member', isRegistered: true, paid: true }],
  ] as const)('sends %s to the plans page on the lock surface, and starts nothing', async (_who, account) => {
    const value = authValue(account)
    await openApp(value)
    fireEvent.click(screen.getByRole('button', { name: 'start practice' }))
    const benefits = await screen.findByTestId('benefits')
    expect(benefits.getAttribute('data-surface')).toBe('patron_free_draft_lock')
    expect(window.location.pathname).toBe('/benefits')
    // No draft, no save, no pick screen, and no event of a started game.
    expect(document.querySelector('.free-draft')).toBeNull()
    expect(document.querySelector('.draft-screen')).toBeNull()
    expect(localStorage.getItem(draftKey(value.userId))).toBeNull()
    expect(storedKeys().filter((key) => key.startsWith('38-0:save') || key.startsWith('38-0:draft-progress'))).toEqual([])
    for (const name of ['practice_started', 'draft_started', 'game_start_clicked']) expect(sent(name), name).toEqual([])
  })

  it('opens the picker for a Patrono, saves the draft as a practice run and stays out of the campaign funnel', async () => {
    const value = authValue({ userId: 'u-patron', isRegistered: true, paid: true, patron: true })
    await openApp(value)
    fireEvent.click(screen.getByRole('button', { name: 'start practice' }))
    await waitFor(() => expect(document.querySelector('.free-draft')).toBeTruthy(), { timeout: 8_000 })
    expect(window.location.pathname).toBe('/play')
    expect(screen.queryByTestId('benefits')).toBeNull()
    expect(document.querySelector('.edition-strip')?.textContent).toMatch(/Treino FC · Premier League · 4-4-2 · treino$/)
    await waitFor(() => expect(localStorage.getItem(draftKey('u-patron'))).not.toBeNull())
    const snapshot = JSON.parse(localStorage.getItem(draftKey('u-patron'))!) as { config: GameConfig; draft: { picks: unknown[]; rerollsTotal: number } }
    expect(snapshot.config.practice).toBe(true)
    expect(snapshot.config.paid).toBe(true)
    expect(Number.isInteger(snapshot.config.seed)).toBe(true)
    expect(snapshot.draft.picks).toEqual(new Array(11).fill(null))
    expect(snapshot.draft.rerollsTotal).toBe(0)
    expect(sent('practice_started')).toEqual([expect.objectContaining({ mode: 'premier-league', formation: '4-4-2' })])
    for (const name of ['draft_started', 'game_start_clicked', 'daily_started', 'challenge_started']) expect(sent(name), name).toEqual([])

    // The eleven picked by hand, then "Simular": the campaign opens on the normal Season screen,
    // and its save is still a practice run.
    await waitFor(() => expect(document.querySelector('.fd-player')).toBeTruthy(), { timeout: 8_000 })
    for (let pick = 0; pick < 11; pick++) fireEvent.click(document.querySelector<HTMLButtonElement>('.fd-player')!)
    fireEvent.click(screen.getByRole('button', { name: 'Simular →' }))
    await waitFor(() => expect(localStorage.getItem('38-0:save:user:u-patron')).not.toBeNull(), { timeout: 8_000 })
    await waitFor(() => expect(document.querySelector('.free-draft')).toBeNull())
    const save = JSON.parse(localStorage.getItem('38-0:save:user:u-patron')!) as { config: GameConfig; picks: unknown[]; season: { phase: string } }
    expect(save.config.practice).toBe(true)
    expect(save.picks).toHaveLength(11)
    expect(save.season.phase).toBe('league')
    expect(localStorage.getItem(draftKey('u-patron'))).toBeNull()
    expect(document.querySelector('.edition-strip')?.textContent).toMatch(/ · treino$/)
    // A hand-picked XI is no completed draft of the funnel, and no step toward the store review.
    for (const name of ['draft_completed', 'season_started', 'draft_pick']) expect(sent(name), name).toEqual([])
    expect(localStorage.getItem('38-0:review-prompt:v1')).toBeNull()
    expect(storedKeys().filter((key) => key.startsWith('38-0:campanhas') || key.startsWith('38-0:carreira'))).toEqual([])
  }, 30_000)

  it('strips a practice config of everything but its five choices', async () => {
    await openApp(authValue({ userId: 'u-patron', isRegistered: true, paid: true, patron: true }))
    fireEvent.click(screen.getByRole('button', { name: 'start dirty practice' }))
    await waitFor(() => expect(document.querySelector('.free-draft')).toBeTruthy(), { timeout: 8_000 })
    await waitFor(() => expect(localStorage.getItem(draftKey('u-patron'))).not.toBeNull())
    const { config } = JSON.parse(localStorage.getItem(draftKey('u-patron'))!) as { config: GameConfig }
    expect(config).toMatchObject({ practice: true, manager: false, stars: false, encyclopedia: false, league: 'english', mode: 'roundRobin' })
    expect(config.daily).toBeUndefined()
    expect(config.dailyAttempt).toBeUndefined()
    expect(config.challenge).toBeUndefined()
    // The seed is the game's own, not the one the config brought.
    expect(config.seed).not.toBe(99)
    // No Daily attempt was charged and no Daily event went out.
    expect(storedKeys().filter((key) => key.startsWith('38-0:daily-played'))).toEqual([])
    expect(sent('daily_started')).toEqual([])
  }, 20_000)

  it('still starts a normal game for a visitor, on the drawn draft', async () => {
    await openApp(authValue())
    fireEvent.click(screen.getByRole('button', { name: 'start normal' }))
    await waitFor(() => expect(document.querySelector('.draft-screen')).toBeTruthy(), { timeout: 8_000 })
    expect(document.querySelector('.free-draft')).toBeNull()
    expect(document.querySelector('.album-page')).toBeTruthy()
    expect(sent('draft_started')).toHaveLength(1)
    expect(sent('practice_started')).toEqual([])
  }, 20_000)
})

// A practice run is kept in the two slots of any campaign (the save and the draft in progress). So
// its start asks before it takes the place of something that counts, and "no" changes nothing.
describe('a practice run and the campaign in progress', () => {
  const PATRON = { userId: 'u-patron', isRegistered: true, paid: true, patron: true } as const
  const SAVE_KEY = '38-0:save:user:u-patron'
  const QUESTION = 'Começar o treino e apagar a campanha em andamento? Real FC · Premier League está salva no mesmo lugar que o treino usa. Com o treino ela é apagada e não dá para retomar.'
  const progressKeys = () => storedKeys().filter((key) => key.startsWith('38-0:save') || key.startsWith('38-0:draft-progress')).sort()
  // A start that goes ahead shows the picker after the 1.25 s of the draw screen.
  const afterAStartWouldShow = () => new Promise((done) => setTimeout(done, 1_700))

  /** A campaign in progress in the account's save, as the season autosave writes it. */
  async function keepCampaign(config: Partial<GameConfig> = {}): Promise<string> {
    const [{ saveGame }, { POOLS, startSeason }] = await Promise.all([import('../src/persistence'), import('./harness')])
    const started = startSeason('roundRobin', 'english', POOLS.english(), 7, 0)
    if (!started) throw new Error('could not draft an XI')
    const season = started.s
    expect(saveGame({
      config: { ...PRACTICE, practice: undefined, teamName: 'Real FC', seed: 20261124, ...config },
      season, picks: [], userXI: season.xiByTeam[season.userIndex], userTeam: season.teams[season.userIndex], savedAt: 'now',
    }, PATRON.userId)).toBe(true)
    return localStorage.getItem(SAVE_KEY)!
  }

  it('asks before the practice run takes the place of a saved campaign, and "cancel" keeps the save as it was', async () => {
    const saved = await keepCampaign()
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    try {
      await openApp(authValue(PATRON))
      fireEvent.click(screen.getByRole('button', { name: 'start practice' }))
      await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1), { timeout: 8_000 })
      // The question names the campaign and says that it is erased.
      expect(confirm).toHaveBeenCalledWith(QUESTION)
      await afterAStartWouldShow()
      // Nothing started: the Home is still on screen, and the save is the same bytes.
      expect(screen.getByTestId('home')).toBeTruthy()
      expect(document.querySelector('.free-draft')).toBeNull()
      expect(window.location.pathname).toBe('/')
      expect(localStorage.getItem(SAVE_KEY)).toBe(saved)
      expect(progressKeys()).toEqual([SAVE_KEY])
      expect(sent('practice_started')).toEqual([])
      expect(confirm).toHaveBeenCalledTimes(1)
      // A second try asks again, and still starts nothing.
      fireEvent.click(screen.getByRole('button', { name: 'start practice' }))
      await waitFor(() => expect(confirm).toHaveBeenCalledTimes(2), { timeout: 8_000 })
      await afterAStartWouldShow()
      expect(document.querySelector('.free-draft')).toBeNull()
      expect(localStorage.getItem(SAVE_KEY)).toBe(saved)
    } finally {
      confirm.mockRestore()
    }
  }, 30_000)

  it('starts the practice run when the Patrono says yes, in each language of the question', async () => {
    const questions = {
      pt: QUESTION,
      en: 'Start the practice run and erase the campaign in progress? Real FC · Premier League is saved in the slot the practice run uses. The practice run erases it, and it cannot be resumed.',
      es: '¿Empezar la práctica y borrar la campaña en curso? Real FC · Premier League está guardada en el mismo lugar que usa la práctica. Con la práctica se borra y no se puede retomar.',
    } as const
    for (const lang of ['pt', 'en', 'es'] as const) {
      localStorage.clear()
      localStorage.setItem('38-0:lang', lang)
      setLang(lang)
      await keepCampaign()
      const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
      try {
        await openApp(authValue(PATRON))
        fireEvent.click(screen.getByRole('button', { name: 'start practice' }))
        await waitFor(() => expect(document.querySelector('.free-draft'), lang).toBeTruthy(), { timeout: 8_000 })
        expect(confirm.mock.calls, lang).toEqual([[questions[lang]]])
        expect(sent('practice_started'), lang).toHaveLength(1)
      } finally {
        confirm.mockRestore()
        cleanup()
        gtag.mockClear()
        window.history.replaceState(null, '', '/')
        vi.resetModules()
      }
    }
  }, 60_000)

  it('asks before the practice run takes the place of a draft in progress, and "cancel" keeps the draft as it was', async () => {
    // The draft another tab of this account left in progress: this tab is on the Home.
    const [{ saveDraftSnapshot }, { startDraftFlow }] = await Promise.all([import('../src/persistence'), import('../src/gameFlow')])
    const config: GameConfig = { ...PRACTICE, practice: undefined, teamName: 'Sorteio FC', seed: 20261124 }
    const started = await startDraftFlow(config, true)
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    try {
      await openApp(authValue(PATRON))
      expect(saveDraftSnapshot({ config, draft: started.draft, rosterDraft: started.rosterDraft }, PATRON.userId)).toBe(true)
      const kept = localStorage.getItem(draftKey(PATRON.userId))!
      fireEvent.click(screen.getByRole('button', { name: 'start practice' }))
      await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1), { timeout: 8_000 })
      expect(confirm.mock.calls[0][0]).toContain('Sorteio FC · Premier League')
      await afterAStartWouldShow()
      expect(document.querySelector('.free-draft')).toBeNull()
      expect(localStorage.getItem(draftKey(PATRON.userId))).toBe(kept)
      expect(progressKeys()).toEqual([draftKey(PATRON.userId)])
    } finally {
      confirm.mockRestore()
    }
  }, 30_000)

  it('asks nothing when the save is a practice run already, or when nothing is saved', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    try {
      for (const kept of [true, false]) {
        localStorage.clear()
        localStorage.setItem('38-0:lang', 'pt')
        if (kept) await keepCampaign({ practice: true })
        await openApp(authValue(PATRON))
        fireEvent.click(screen.getByRole('button', { name: 'start practice' }))
        await waitFor(() => expect(document.querySelector('.free-draft'), String(kept)).toBeTruthy(), { timeout: 8_000 })
        expect(confirm, String(kept)).not.toHaveBeenCalled()
        cleanup()
        window.history.replaceState(null, '', '/')
        vi.resetModules()
      }
    } finally {
      confirm.mockRestore()
    }
  }, 40_000)

  it('asks nobody who cannot start a practice run: the lock comes first', async () => {
    const saved = await keepCampaign()
    localStorage.setItem('38-0:save:user:u-member', saved)
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
    try {
      await openApp(authValue({ userId: 'u-member', isRegistered: true, paid: true }))
      fireEvent.click(screen.getByRole('button', { name: 'start practice' }))
      expect((await screen.findByTestId('benefits')).getAttribute('data-surface')).toBe('patron_free_draft_lock')
      expect(confirm).not.toHaveBeenCalled()
      expect(localStorage.getItem('38-0:save:user:u-member')).toBe(saved)
    } finally {
      confirm.mockRestore()
    }
  }, 30_000)
})
