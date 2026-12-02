// @vitest-environment jsdom
// The streak shield line of the Daily streak card in the trophy room: its state for a Patrono, the
// locked perk (PATRONO badge + "Ver como ter") for everybody else, in the three languages.
import './dom-setup'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AuthCtx, type AuthValue } from '../src/authContext'
import { challengeDayIndex, challengeNumber } from '../src/engine/daily'
import { setLang, type Lang } from '../src/i18n'
import { recordDailyPlay, writeDailyStreak, type DailyStreak } from '../src/persistence'
import { Trophies } from '../src/screens/Trophies'
import { setActiveStorageUser } from '../src/storageScope'
import { applyStreakShieldBeforeDaily, dailyWeekIndex, resetStreakShieldForTests } from '../src/streakShield'

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  patronCallAvailable: vi.fn(() => true),
}))

vi.mock('../src/lib/supabase', () => ({
  cloudEnabled: true,
  getSupabase: async () => ({
    auth: { getSession: async () => ({ data: { session: { user: { id: 'patron-1' } } } }) },
    rpc: mocks.rpc,
  }),
}))

// The sign-in merge of the trophy room has landed (src/streakShield.ts waits for it).
vi.mock('../src/cloud', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/cloud')>(),
  trophyRoomSynced: () => true,
}))

vi.mock('../src/patronOffer', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/patronOffer')>(),
  patronCallAvailable: mocks.patronCallAvailable,
}))

// Wednesday 2026-11-18, 15:00 in São Paulo: yesterday is 17/11.
const NOW = Date.UTC(2026, 10, 18, 18, 0, 0)
const TODAY = challengeDayIndex(NOW)

const TEXT = {
  used: { pt: 'Proteção usada em 17/11', en: 'Shield used on 17/11', es: 'Protección usada el 17/11' },
  weekUsed: { pt: 'Proteção da semana: usada', en: "This week's shield: used", es: 'Protección de la semana: usada' },
  weekFree: { pt: 'Proteção da semana: disponível', en: "This week's shield: available", es: 'Protección de la semana: disponible' },
  locked: { pt: '1 dia por semana sem perder a sequência.', en: 'Miss 1 day a week and keep your streak.', es: '1 día por semana sin perder tu racha.' },
  badge: { pt: 'PATRONO', en: 'PATRON', es: 'PATRONO' },
  call: { pt: 'Ver como ter', en: 'See how to get it', es: 'Ver cómo tenerlo' },
} satisfies Record<string, Record<Lang, string>>
const LANGS: Lang[] = ['pt', 'en', 'es']

function auth(overrides: Partial<AuthValue> = {}): AuthValue {
  return { ready: true, paidResolved: true, userId: null, patron: false, paid: false, ...overrides } as AuthValue
}

const patron = auth({ userId: 'patron-1', paid: true, patron: true })

function mount(value: AuthValue, onUpsell = vi.fn()) {
  const view = render(
    <AuthCtx.Provider value={value}>
      <Trophies onBack={() => {}} onUpsell={onUpsell} />
    </AuthCtx.Provider>,
  )
  return { view, card: () => view.container.querySelector('.daily-streak-card') as HTMLElement, onUpsell }
}

function seed(streak: DailyStreak) {
  writeDailyStreak(streak, null)
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  localStorage.clear()
  mocks.rpc.mockReset()
  mocks.patronCallAvailable.mockReset()
  mocks.patronCallAvailable.mockReturnValue(true)
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  setLang('pt')
  setActiveStorageUser(null)
  resetStreakShieldForTests()
})

describe('the streak card of a Patrono', () => {
  it.each(LANGS)('shows when the shield was used and that this week is spent (%s)', async (lang) => {
    setLang(lang)
    seed({ current: 4, best: 6, last: TODAY - 1, shields: [TODAY - 1] })
    mocks.rpc.mockResolvedValue({ data: { ok: true, week_index: 0, week_free: false, uses: [{ missed_day: TODAY - 1, used_at: '2026-11-18T12:00:00Z' }] }, error: null })
    const { card } = mount(patron)
    await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith('daily_streak_shields_mine'))
    expect(card().textContent).toContain(`🛡${TEXT.used[lang]}`)
    expect(card().textContent).toContain(TEXT.weekUsed[lang])
    // No lock and no call for the Patrono.
    expect(card().querySelector('.patron-badge')).toBeNull()
    expect(card().textContent).not.toContain(TEXT.locked[lang])
    expect(screen.queryByRole('button', { name: TEXT.call[lang] })).toBeNull()
  })

  it.each(LANGS)('says the shield of the week is free (%s)', async (lang) => {
    setLang(lang)
    seed({ current: 4, best: 6, last: TODAY - 1 })
    mocks.rpc.mockResolvedValue({ data: { ok: true, week_index: 0, week_free: true, uses: [] }, error: null })
    const { card } = mount(patron)
    await waitFor(() => expect(mocks.rpc).toHaveBeenCalled())
    expect(card().textContent).toContain(TEXT.weekFree[lang])
    expect(card().textContent).not.toContain(TEXT.used[lang])
  })

  it('shows a use made on another device once the server answers', async () => {
    seed({ current: 4, best: 6, last: TODAY - 1 })
    mocks.rpc.mockResolvedValue({ data: { ok: true, week_index: 0, week_free: false, uses: [{ missed_day: TODAY - 1, used_at: null }] }, error: null })
    const { card } = mount(patron)
    expect(card().textContent).toContain(TEXT.weekFree.pt) // the save alone, before the answer
    await waitFor(() => expect(card().textContent).toContain(TEXT.used.pt))
    expect(card().textContent).toContain(TEXT.weekUsed.pt)
  })

  it('reads the covered days of the save while the server cannot answer', async () => {
    seed({ current: 4, best: 6, last: TODAY - 1, shields: [TODAY - 1] })
    mocks.rpc.mockResolvedValue({ data: null, error: { code: 'PGRST', message: 'offline' } })
    const { card } = mount(patron)
    await waitFor(() => expect(mocks.rpc).toHaveBeenCalled())
    expect(card().textContent).toContain(TEXT.used.pt)
    expect(card().textContent).toContain(TEXT.weekUsed.pt)
  })

  it.each(LANGS)('marks the week used without leaving the room when a late shield restores the streak (%s)', async (lang) => {
    setLang(lang)
    setActiveStorageUser('patron-1')
    writeDailyStreak({ current: 5, best: 5, last: TODAY - 2 }, 'patron-1')
    let grant: () => void = () => {}
    mocks.rpc.mockImplementation((name: string) => name === 'daily_streak_shield_use'
      ? new Promise((resolve) => {
          grant = () => resolve({ data: { ok: true, missed_day: TODAY - 1, week_index: dailyWeekIndex(TODAY - 1), used_at: null, repeated: false }, error: null })
        })
      : Promise.resolve({ data: { ok: true, week_index: dailyWeekIndex(TODAY), week_free: true, uses: [] }, error: null }))
    // The start of the Daily stops waiting and the play restarts the streak at 1.
    await expect(applyStreakShieldBeforeDaily(patron, challengeNumber(TODAY), 5, NOW)).resolves.toBe('timeout')
    recordDailyPlay('br', TODAY, 'patron-1')
    const { card } = mount(patron)
    // Let the room read the server's still-free snapshot before releasing the pending grant.
    await act(async () => {})
    expect(mocks.rpc).toHaveBeenCalledWith('daily_streak_shields_mine')
    expect(card().querySelector('.ds-n')?.textContent).toBe('1')
    expect(card().querySelector('.ds-shield-week')?.textContent).toBe(TEXT.weekFree[lang])
    expect(card().querySelector('.ds-shield-used')).toBeNull()

    await act(async () => { grant() })
    expect(card().querySelector('.ds-n')?.textContent).toBe('6')
    expect(card().querySelector('.ds-shield-used')?.textContent).toBe(TEXT.used[lang])
    expect(card().querySelector('.ds-shield-week')?.textContent).toBe(TEXT.weekUsed[lang])
  })

  it('never flashes the lock while the profile of the account loads', () => {
    seed({ current: 4, best: 6, last: TODAY - 1 })
    const { card } = mount(auth({ userId: 'patron-1', paidResolved: false }))
    expect(card().querySelector('.ds-shield')).toBeNull()
    expect(card().querySelector('.patron-badge')).toBeNull()
    expect(screen.queryByRole('button', { name: TEXT.call.pt })).toBeNull()
  })
})

describe('the streak card of everybody else', () => {
  it.each(LANGS.flatMap((lang) => [
    [lang, 'a free account', auth({ userId: 'free-1' })],
    [lang, 'a member', auth({ userId: 'member-1', paid: true })],
    [lang, 'a visitor', auth()],
  ] as const))('%s: %s sees the perk locked, with the badge and the call', (lang, _who, value) => {
    setLang(lang)
    seed({ current: 4, best: 6, last: TODAY - 1, shields: [TODAY - 8] })
    const { card, onUpsell } = mount(value)
    const lock = card().querySelector('.ds-shield.is-locked') as HTMLElement
    expect(lock).not.toBeNull()
    expect(lock.querySelector('.patron-badge')?.textContent).toBe(TEXT.badge[lang])
    expect(lock.textContent).toContain(TEXT.locked[lang])
    fireEvent.click(screen.getByRole('button', { name: TEXT.call[lang] }))
    expect(onUpsell).toHaveBeenCalledWith('patron_streak_shield_lock')
    // Nothing of the Patrono state leaks, and the server is never asked.
    expect(card().textContent).not.toContain(TEXT.weekFree[lang])
    expect(card().textContent).not.toContain(TEXT.weekUsed[lang])
    expect(card().textContent).not.toMatch(/\d\d\/\d\d/)
    expect(mocks.rpc).not.toHaveBeenCalled()
  })

  it('keeps the lock without the call where the tier does not sell', () => {
    mocks.patronCallAvailable.mockReturnValue(false)
    seed({ current: 4, best: 6, last: TODAY - 1 })
    const { card } = mount(auth({ userId: 'free-1' }))
    expect(card().querySelector('.ds-shield.is-locked .patron-badge')).not.toBeNull()
    expect(screen.queryByRole('button', { name: TEXT.call.pt })).toBeNull()
  })
})
