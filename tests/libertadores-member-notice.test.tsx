// @vitest-environment jsdom
//
// The notice of the Libertadores becoming a member cup in solo play (src/libertadoresMemberNotice.ts).
// Before the rule starts (2026-11-30 03:00 UTC), a free player who played the Libertadores lately
// reads it once on the Home. The server keeps no record of a solo game, so the device answers: a
// campaign or a draft of the Libertadores in progress, the Libertadores as the competition the Home
// opens on, or a Libertadores campaign of the last 30 days on the trophy wall.
import './dom-setup'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AuthValue } from '../src/authContext'

const harness = vi.hoisted(() => ({ claim: vi.fn() }))

// The account notice and the sales notices claim through here; this notice asks no server.
vi.mock('../src/campaignNotice', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/campaignNotice')>(),
  claimCampaignNotice: harness.claim,
}))
vi.mock('../src/accountPlayerSnapshot', () => ({
  loadAccountPlayerSnapshot: vi.fn(async () => ({ profile: null, division: null, titles: null, passport: null })),
  forgetAccountPlayerSnapshots: vi.fn(),
}))
vi.mock('../src/components/PaperInsert', () => ({ PaperInsert: () => null }))
vi.mock('../src/screens/Season', () => ({ Season: () => null }))
vi.mock('../src/screens/Multiplayer', () => ({ Multiplayer: () => null }))

// The Home's Daily card reads the names of an unscheduled duel, today's and yesterday's, from the
// squad pools: lazy chunks that are hundreds of squad files to the test runner, asked for again by
// every mount and awaited by no test. No test here reads those names, so a duel has the names of its
// plan or none (the card then shows the competition in their place), and no pool is loaded for the
// Home.
vi.mock('../src/dailyDuelNames', async (importOriginal) => {
  const original = await importOriginal<typeof import('../src/dailyDuelNames')>()
  return {
    ...original,
    loadDailyDuelNames: async (...args: Parameters<typeof original.loadDailyDuelNames>) => original.scheduledDailyDuelNames(...args),
  }
})

import { PIX_RENEWAL_NOTICE } from '../src/accountNotices'
import { AuthCtx } from '../src/authContext'
import { ENGINE_VERSION, ENGINE_VERSION_STARTS_AT_MS } from '../src/engine/engineVersion'
import { noteServerEngineSchedule, resetEngineScheduleForTests } from '../src/engineSchedule'
import { setLang } from '../src/i18n'
import {
  LIBERTADORES_MEMBER_NOTICE,
  LIBERTADORES_NOTICE_LOOKBACK_DAYS,
  libertadoresMemberNotice,
  libertadoresMemberNoticeReceipt,
  playedLibertadoresLately,
  useLibertadoresMemberNotice,
  type LibertadoresMemberNoticeState,
} from '../src/libertadoresMemberNotice'
import { campaignsInProgress, saveMenuPrefs } from '../src/persistence'
import { saveRecord } from '../src/records'
import { weekendLeagueName } from '../src/weekendLeagueName'

const USER = 'free-player'
// A day of season 6, ten days before the rule starts.
const TODAY = Date.parse('2026-11-20T10:00:00-03:00')
const DAY = 86_400_000
const day = (ms: number) => new Date(ms).toISOString().slice(0, 10)

function account(overrides: Partial<AuthValue> = {}): AuthValue {
  return {
    ready: true, paidResolved: true, membershipReady: true, session: null,
    userId: USER, email: 'gratis@test.local', isRegistered: true,
    paid: false, renewsAt: null, paidUntil: null, patron: false, patronUntil: null,
    lifetimeMember: false, lifetimePatron: false, provider: null,
    subscriptionActive: false, subscriptionCanceled: false, discordId: null,
    displayName: 'Grátis', displayNameChangedAt: null, favoriteClub: null, favoriteClubPrompted: true,
    cloudEnabled: true,
    wakeAuth: () => {},
    signInWithEmail: async () => ({ ok: false }),
    verifyEmailCode: async () => ({ ok: false }),
    signInWithGoogle: async () => ({ ok: false }),
    signInWithApple: async () => ({ ok: false }),
    signOut: async () => {},
    deleteAccount: async () => ({ ok: false }),
    refreshProfile: async () => true,
    updateDisplayName: async () => ({ ok: false }),
    setFavoriteClub: async () => ({ ok: true }),
    ...overrides,
  } as AuthValue
}

const guest = () => account({ userId: null, email: null, isRegistered: false, displayName: null, cloudEnabled: false })
const member = () => account({ paid: true, subscriptionActive: true, provider: 'woovi' })

/** A campaign that ended on `date` goes to the trophy wall of `scope`. */
function playedOn(date: string, scope: string | null, entry: { league?: string; mode?: string; kind?: 'single' | 'multiplayer' } = {}) {
  saveRecord({
    teamName: 'Meu Esquadrão', mode: entry.mode ?? 'libertadores', league: entry.league ?? 'libertadores',
    w: 4, d: 1, l: 2, outcome: 'eliminated', date,
    ...(entry.kind === 'multiplayer' ? { kind: 'multiplayer' as const, roomCode: 'QAROOM', roomPlayerId: 'seat-1' } : {}),
  }, scope)
}

/** The Home of `scope` opens on this league. */
function homeOpensOn(league: 'libertadores' | 'brasileirao', scope: string | null) {
  saveMenuPrefs({
    league, modeByLeague: { [league]: league === 'libertadores' ? 'libertadores' : 'roundRobin' }, formationId: '4-3-3', style: 'balanced',
    teamName: '', encyclopedia: false, manager: false, stars: false,
  }, scope)
}

const storageKey = (base: string, scope: string | null) => (scope ? `${base}:user:${scope}` : base)

/** A campaign (`save`) or a draft (`draft-progress`) left in progress, as the game stores it. */
function inProgress(slot: 'save' | 'draft-progress', scope: string | null, config: { league: string; mode: string; daily?: number }) {
  localStorage.setItem(storageKey(`38-0:${slot}`, scope), JSON.stringify({ config: { formationId: '4-3-3', ...config } }))
}

beforeEach(() => {
  setLang('pt')
  localStorage.clear()
  resetEngineScheduleForTests()
  vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true })
  vi.setSystemTime(TODAY)
  // No account notice and no sales notice for anybody.
  harness.claim.mockReset().mockImplementation((campaign: string, userId: string | null) => ({
    key: `${campaign}:${userId ?? 'guest'}`,
    result: Promise.resolve(false),
  }))
})

afterEach(async () => {
  // The real App asks for lazy chunks as it renders (the screens, the squad pools). One still in flight
  // when the file ends makes vitest exit 1 with every test green (EnvironmentTeardownError). So:
  // unmount, when nothing can ask for another chunk, and wait for the imports in flight.
  cleanup()
  await vi.dynamicImportSettled()
  vi.useRealTimers()
  history.replaceState(null, '', '/')
})

describe('who played the Libertadores lately', () => {
  it('counts a Libertadores campaign on the trophy wall for 30 days', () => {
    expect(LIBERTADORES_NOTICE_LOOKBACK_DAYS).toBe(30)
    expect(playedLibertadoresLately(USER, TODAY)).toBe(false)
    playedOn(day(TODAY - 31 * DAY), USER)
    expect(playedLibertadoresLately(USER, TODAY)).toBe(false)
    playedOn(day(TODAY - 30 * DAY), USER)
    expect(playedLibertadoresLately(USER, TODAY)).toBe(true)
    // The wall of another account, or of the visitor, is not this player's.
    expect(playedLibertadoresLately('someone-else', TODAY)).toBe(false)
    expect(playedLibertadoresLately(null, TODAY)).toBe(false)
  })

  it('does not count another competition, nor a Libertadores room', () => {
    playedOn(day(TODAY - DAY), USER, { league: 'brasileirao', mode: 'roundRobin' })
    playedOn(day(TODAY - DAY), USER, { league: 'champions', mode: 'champions' })
    // A full Season plays the Libertadores inside it, and is a member mode already.
    playedOn(day(TODAY - DAY), USER, { league: 'brasileirao', mode: 'season' })
    playedOn(day(TODAY - DAY), USER, { kind: 'multiplayer' })
    expect(playedLibertadoresLately(USER, TODAY)).toBe(false)
  })

  it('counts a campaign or a draft of the Libertadores in progress, but not a Daily Challenge run', () => {
    inProgress('save', USER, { league: 'libertadores', mode: 'libertadores', daily: 512 })
    expect(campaignsInProgress(USER)).toEqual([])
    expect(playedLibertadoresLately(USER, TODAY)).toBe(false)

    inProgress('save', USER, { league: 'libertadores', mode: 'libertadores' })
    expect(campaignsInProgress(USER)).toEqual([{ league: 'libertadores', mode: 'libertadores' }])
    expect(playedLibertadoresLately(USER, TODAY)).toBe(true)

    localStorage.clear()
    inProgress('draft-progress', null, { league: 'libertadores', mode: 'libertadores' })
    expect(playedLibertadoresLately(null, TODAY)).toBe(true)
    expect(playedLibertadoresLately(USER, TODAY)).toBe(false)

    localStorage.clear()
    inProgress('save', USER, { league: 'english', mode: 'facup' })
    localStorage.setItem(storageKey('38-0:draft-progress', USER), 'not json')
    expect(campaignsInProgress(USER)).toEqual([{ league: 'english', mode: 'facup' }])
    expect(playedLibertadoresLately(USER, TODAY)).toBe(false)
  })

  it('counts the Libertadores as the competition the Home opens on', () => {
    homeOpensOn('brasileirao', USER)
    expect(playedLibertadoresLately(USER, TODAY)).toBe(false)
    homeOpensOn('libertadores', USER)
    expect(playedLibertadoresLately(USER, TODAY)).toBe(true)
  })
})

describe('the text of the notice', () => {
  it('names the day the rule starts, as a reader in Brazil dates it, in pt, en and es', () => {
    const notice = libertadoresMemberNotice(ENGINE_VERSION_STARTS_AT_MS)
    expect(notice.key).toBe(LIBERTADORES_MEMBER_NOTICE)
    expect(notice.until).toBe(Date.parse('2026-11-30T03:00:00Z'))
    expect(notice.text.pt).toEqual({
      title: 'A Libertadores muda em 30/11',
      body: 'A partir de 30/11, a Libertadores passa a ser uma copa de Membro para jogar sozinho. A campanha que você já começou vai até o fim normalmente. E a Libertadores continua aberta a todos no Desafio do Dia, na Arena e na Liga do Fim de Semana.',
      signature: '— Equipe 38-0',
    })
    expect(notice.text.en).toEqual({
      title: 'The Libertadores changes on November 30',
      body: 'From November 30, the Libertadores becomes a member cup in solo play. A campaign you have already started goes on to its end as usual. And the Libertadores stays open to everyone in the Daily Challenge, the Arena and the Weekend League.',
      signature: '— The 38-0 team',
    })
    expect(notice.text.es).toEqual({
      title: 'La Libertadores cambia el 30/11',
      body: 'Desde el 30/11, la Libertadores pasa a ser una copa de Miembro para jugar solo. La campaña que ya empezaste sigue hasta el final con normalidad. Y la Libertadores sigue abierta a todos en el Desafío del Día, la Arena y la Liga del Fin de Semana.',
      signature: '— Equipo 38-0',
    })
    // The Weekend League by the name the game gives it in each language.
    for (const lang of ['pt', 'en', 'es'] as const) {
      setLang(lang)
      expect(notice.text[lang].body).toContain(weekendLeagueName())
    }
    // It sells nothing: no price and no payment method, so the store apps show it too.
    expect(JSON.stringify(notice.text)).not.toMatch(/PIX|R\$|US\$|\$|€|cart[aã]o|card|tarjeta/i)
  })

  it('follows a start the server moves', () => {
    const moved = libertadoresMemberNotice(Date.parse('2026-12-07T03:00:00Z'))
    expect(moved.text.pt.title).toBe('A Libertadores muda em 07/12')
    expect(moved.text.en.title).toBe('The Libertadores changes on December 7')
    // 0h of Brasília is the day before in UTC-5 and the same day in UTC: the day is Brazil's.
    expect(libertadoresMemberNotice(Date.parse('2026-11-30T02:59:59Z')).text.pt.title).toBe('A Libertadores muda em 29/11')
  })
})

describe('useLibertadoresMemberNotice', () => {
  function open(auth: AuthValue, eligible = true) {
    let state!: LibertadoresMemberNoticeState
    function Probe({ can }: { can: boolean }) {
      state = useLibertadoresMemberNotice(can)
      return null
    }
    const ui = (value: AuthValue, can: boolean) => <AuthCtx.Provider value={value}><Probe can={can} /></AuthCtx.Provider>
    const view = render(ui(auth, eligible))
    return {
      get state() { return state },
      set(next: AuthValue, can = true) { view.rerender(ui(next, can)) },
      unmount: view.unmount,
    }
  }

  it('opens for a free player with a sign of the Libertadores, keeps a receipt and settles when closed', () => {
    playedOn(day(TODAY - 3 * DAY), USER)
    const hook = open(account())
    expect(hook.state.notice?.key).toBe(LIBERTADORES_MEMBER_NOTICE)
    // The sales notices wait while it is open.
    expect(hook.state.settled).toBe(false)
    expect(localStorage.getItem(libertadoresMemberNoticeReceipt(USER))).toBe('seen')

    act(() => hook.state.dismiss())
    expect(hook.state.notice).toBeNull()
    expect(hook.state.settled).toBe(true)
    hook.unmount()

    // The next visit on this device shows nothing and holds nothing back.
    const again = open(account())
    expect(again.state.notice).toBeNull()
    expect(again.state.settled).toBe(true)
  })

  it('reaches a visitor without an account, with a receipt of its own', () => {
    homeOpensOn('libertadores', null)
    const hook = open(guest())
    expect(hook.state.notice?.key).toBe(LIBERTADORES_MEMBER_NOTICE)
    expect(localStorage.getItem(libertadoresMemberNoticeReceipt(null))).toBe('seen')
    expect(libertadoresMemberNoticeReceipt(null)).toBe('libertadores-member-2026-11:guest')
    // The visitor's receipt does not spend the notice of an account on the same device.
    hook.unmount()
    playedOn(day(TODAY - DAY), USER)
    expect(open(account()).state.notice?.key).toBe(LIBERTADORES_MEMBER_NOTICE)
  })

  it('shows nothing to a member, to a player with no sign of the Libertadores, or once the rule is on', () => {
    playedOn(day(TODAY - DAY), USER)
    const paid = open(member())
    expect(paid.state).toMatchObject({ notice: null, settled: true })
    // A member never spends the notice: it is there if the membership ends before the day.
    expect(localStorage.getItem(libertadoresMemberNoticeReceipt(USER))).toBeNull()
    paid.unmount()

    localStorage.clear()
    expect(open(account()).state).toMatchObject({ notice: null, settled: true })

    // From the start of season 7 the lock of the card speaks for itself.
    playedOn(day(TODAY - DAY), USER)
    vi.setSystemTime(ENGINE_VERSION_STARTS_AT_MS)
    expect(open(account()).state).toMatchObject({ notice: null, settled: true })
    vi.setSystemTime(ENGINE_VERSION_STARTS_AT_MS - 1)
    expect(open(account()).state.notice?.key).toBe(LIBERTADORES_MEMBER_NOTICE)
  })

  it('follows the start the server reports', () => {
    playedOn(day(TODAY - DAY), USER)
    // The server moved the start one week on: on 2/12 the Libertadores is still free, and the notice names the new day.
    noteServerEngineSchedule({ version: ENGINE_VERSION, startsAt: '2026-12-07T03:00:00Z' })
    vi.setSystemTime(Date.parse('2026-12-02T15:00:00Z'))
    const hook = open(account())
    expect(hook.state.notice?.text.pt.title).toBe('A Libertadores muda em 07/12')
    expect(hook.state.notice?.until).toBe(Date.parse('2026-12-07T03:00:00Z'))
  })

  it('names the start the server reports after the first render of the visit', () => {
    playedOn(day(TODAY - DAY), USER)
    // The visit starts before the server has answered: the profile is not in, so nothing opens yet.
    const hook = open(account({ paidResolved: false, membershipReady: false }))
    expect(hook.state.notice).toBeNull()
    noteServerEngineSchedule({ version: ENGINE_VERSION, startsAt: '2026-12-07T03:00:00Z' })
    hook.set(account())
    expect(hook.state.notice?.text.pt.title).toBe('A Libertadores muda em 07/12')
    expect(hook.state.notice?.until).toBe(Date.parse('2026-12-07T03:00:00Z'))
  })

  it('waits for the profile of a signed-in account, which tells a member from a free player', () => {
    playedOn(day(TODAY - DAY), USER)
    const hook = open(account({ paidResolved: false, membershipReady: false }))
    // Not known yet: nothing opens, nothing is spent, and the sales notices wait.
    expect(hook.state).toMatchObject({ notice: null, settled: false })
    expect(localStorage.getItem(libertadoresMemberNoticeReceipt(USER))).toBeNull()

    hook.set(member())
    expect(hook.state).toMatchObject({ notice: null, settled: true })
    expect(localStorage.getItem(libertadoresMemberNoticeReceipt(USER))).toBeNull()
  })

  it('opens only when the Home can show it, and holds the sales notices until then', () => {
    playedOn(day(TODAY - DAY), USER)
    const hook = open(account(), false)
    expect(hook.state).toMatchObject({ notice: null, settled: false })
    expect(localStorage.getItem(libertadoresMemberNoticeReceipt(USER))).toBeNull()

    hook.set(account(), true)
    expect(hook.state.notice?.key).toBe(LIBERTADORES_MEMBER_NOTICE)
    expect(localStorage.getItem(libertadoresMemberNoticeReceipt(USER))).toBe('seen')
    // Something covers the Home again (the account drawer): the notice steps back and returns.
    hook.set(account(), false)
    expect(hook.state.notice).toBeNull()
    hook.set(account(), true)
    expect(hook.state.notice?.key).toBe(LIBERTADORES_MEMBER_NOTICE)
  })
})

describe('on the Home', () => {
  async function renderHome(auth: AuthValue) {
    history.replaceState(null, '', '/')
    const { default: App } = await import('../src/App')
    return render(<AuthCtx.Provider value={auth}><App /></AuthCtx.Provider>)
  }
  const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 20)) })

  it.each([
    ['pt', 'A Libertadores muda em 30/11', 'Fechar'],
    ['en', 'The Libertadores changes on November 30', 'Close'],
    ['es', 'La Libertadores cambia el 30/11', 'Cerrar'],
  ] as const)('opens once in %s, in the masthead of the club notices, and closes for good', async (lang, title, close) => {
    setLang(lang)
    playedOn(day(TODAY - 5 * DAY), USER)
    const view = await renderHome(account())
    const dialog = await screen.findByRole('dialog', { name: title })
    expect(dialog.getAttribute('data-notice')).toBe(LIBERTADORES_MEMBER_NOTICE)
    expect(dialog.textContent).toContain(libertadoresMemberNotice(ENGINE_VERSION_STARTS_AT_MS).text[lang].body)
    // No button but the two that close it: it sells nothing and leads nowhere.
    expect(within(dialog).getAllByRole('button')).toHaveLength(2)

    fireEvent.click(within(dialog).getByRole('button', { name: close }))
    expect(screen.queryByRole('dialog', { name: title })).toBeNull()
    expect(localStorage.getItem(libertadoresMemberNoticeReceipt(USER))).toBe('seen')
    view.unmount()

    await renderHome(account())
    await settle()
    expect(screen.queryByRole('dialog', { name: title })).toBeNull()
  })

  it('comes after the account notice and before every sales notice', () => {
    // The order of the Home: the hook's `settled` (above) is what each later notice waits for.
    const app = readFileSync(resolve(__dirname, '../src/App.tsx'), 'utf8')
    // The warning before the first charge of a 7-day trial (an account notice too) settles first.
    expect(app).toContain('const libertadoresNotice = useLibertadoresMemberNotice(clubNoticeEligible && accountNotice.settled && trialReminder.settled)')
    expect(app).toContain('const campaignNoticeEligible = clubNoticeEligible && accountNotice.settled && trialReminder.settled && libertadoresNotice.settled')
    expect(app).toContain('<AccountNoticeDialog notice={libertadoresNotice.notice} onDismiss={libertadoresNotice.dismiss} />')
    for (const notice of ['WeekendLeagueNotice', 'PatronNewsNotice']) {
      const line = app.split('\n').find((row) => row.trimStart().startsWith(`<${notice} `))
      expect(line, notice).toMatch(/eligible=\{[^}]*\bcampaignNoticeEligible\}/)
    }
    // The one-time Black Friday notice reads its rule from one constant, built on
    // `campaignNoticeEligible`. The reminder of the last days also opens in the shell of the website,
    // so it does not take `campaignNoticeEligible`; it still waits for both notices before it, and,
    // off the shell, for the one-time notice (`original`, that same constant).
    expect(app).toContain('const blackFridayNoticeEligible = weekendLeague.loaded && !weekendLeague.open && campaignNoticeEligible\n')
    expect(app.split('\n').find((row) => row.trimStart().startsWith('<BlackFridayNotice '))).toContain('eligible={blackFridayNoticeEligible}')
    expect(app).toContain('const blackFridayLastDaysEligible = clubNoticeEligible && accountNotice.settled && trialReminder.settled && libertadoresNotice.settled')
    const reminder = app.split('\n').find((row) => row.trimStart().startsWith('<BlackFridayLastDaysNotice '))
    expect(reminder).toContain('eligible={blackFridayLastDaysEligible} original={blackFridayNoticeEligible}')
  })

  it('stays behind an account notice, and shows nothing to a member or to a player without the Libertadores', async () => {
    playedOn(day(TODAY - 5 * DAY), USER)
    // The server lists this account for the Pix apology only (and for no league notice).
    harness.claim.mockImplementation((campaign: string, userId: string | null, rpc: string) => ({
      key: `${campaign}:${userId ?? 'guest'}`,
      result: Promise.resolve(rpc === 'claim_account_notice' && campaign === PIX_RENEWAL_NOTICE.key),
    }))
    const first = await renderHome(account())
    const apology = await screen.findByRole('dialog', { name: 'Desculpa pela falha no seu membro' })
    expect(screen.queryByRole('dialog', { name: 'A Libertadores muda em 30/11' })).toBeNull()
    expect(localStorage.getItem(libertadoresMemberNoticeReceipt(USER))).toBeNull()
    fireEvent.click(within(apology).getByRole('button', { name: 'Fechar' }))
    expect(await screen.findByRole('dialog', { name: 'A Libertadores muda em 30/11' })).toBeTruthy()
    first.unmount()

    localStorage.removeItem(libertadoresMemberNoticeReceipt(USER))
    harness.claim.mockImplementation((campaign: string, userId: string | null) => ({ key: `${campaign}:${userId ?? 'guest'}`, result: Promise.resolve(false) }))
    const paid = await renderHome(member())
    await settle()
    expect(screen.queryByRole('dialog', { name: 'A Libertadores muda em 30/11' })).toBeNull()
    paid.unmount()

    localStorage.clear()
    await renderHome(account())
    await settle()
    expect(screen.queryByRole('dialog', { name: 'A Libertadores muda em 30/11' })).toBeNull()
  })
})
