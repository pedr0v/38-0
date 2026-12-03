// The player card of the account drawer reads four per-user RPCs at most once per account and
// tier in a page session. The server computes every number; the client only counts the flags.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  profile: vi.fn(),
  passport: vi.fn(),
  pass: vi.fn(),
  series: vi.fn(),
}))

vi.mock('../src/multiplayerProfile', () => ({ fetchMyMultiplayerPublicProfile: mocks.profile }))
vi.mock('../src/multiplayerSeries', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/multiplayerSeries')>(),
  fetchMultiplayerSeriesTable: mocks.series,
}))
vi.mock('../src/overallRanking', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/overallRanking')>(),
  fetchMultiplayerPassport: mocks.passport,
}))
vi.mock('../src/multiplayerPass', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/multiplayerPass')>(),
  fetchMultiplayerPass: mocks.pass,
}))

import { forgetAccountPlayerSnapshots, loadAccountPlayerSnapshot } from '../src/accountPlayerSnapshot'
import { passportStampProgress } from '../src/overallRanking'
import { shapeMultiplayerPass } from '../src/multiplayerPass'
import { ACTIVE_PASS_ANSWER, INACTIVE_PASS_ANSWER, LEVELS_RULES, levelsPassAnswer } from './pass-fixtures'

const season = { rank: 9, displayName: 'Craque', isMember: true, totalPoints: 1_240, titles: 3, roomsPlayed: 11, familiesPlayed: 5, passportComplete: false, seasonKey: 's4', seasonEndsAt: '2026-10-10T00:00:00Z' }
const seriesTable = {
  ready: true, seasonKey: 's4', seasonNumber: 4, seasonEndsAt: null, series: 'B' as const, size: 30,
  promotionSpots: 4, relegationSpots: 4,
  caller: { series: 'B' as const, position: 3, totalPoints: 1_240, zone: 'promotion' as const, movement: 'seeded' as const, previousSeries: null },
  rows: [],
}
const stamp = (normal: boolean, encyclopedia: boolean, stars: boolean) => ({ normal_completed: normal, encyclopedia_completed: encyclopedia, stars_completed: stars })

beforeEach(() => {
  forgetAccountPlayerSnapshots()
  mocks.profile.mockReset()
  mocks.passport.mockReset()
  mocks.series.mockReset()
  mocks.pass.mockReset()
  // A season before the miles: the server answers, and the card keeps the stamps.
  mocks.pass.mockResolvedValue({ ok: true, pass: shapeMultiplayerPass(INACTIVE_PASS_ANSWER) })
  mocks.profile.mockResolvedValue({ ok: true, profile: { equippedFrameKey: 'member', currentSeason: season } })
  mocks.passport.mockResolvedValue({ ok: true, rows: [stamp(true, true, false), stamp(false, false, false), stamp(true, true, true)] })
  mocks.series.mockResolvedValue({ ok: true, table: seriesTable })
})

describe('account player snapshot', () => {
  it('counts the Passport stamps of the server flags', () => {
    expect(passportStampProgress([stamp(true, true, false), stamp(false, false, true)])).toEqual({ stamps: 3, total: 6 })
    expect(passportStampProgress([], 12)).toEqual({ stamps: 0, total: 36 })
  })

  it('shows the equipped frame while the ranking is still loading', async () => {
    let finishSeries!: (value: unknown) => void
    mocks.series.mockReturnValueOnce(new Promise((resolve) => { finishSeries = resolve }))
    const update = vi.fn()
    const pending = loadAccountPlayerSnapshot('slow-ranking:member', 'user-1', update)
    await vi.waitFor(() => expect(update).toHaveBeenCalledWith(expect.objectContaining({ profile: expect.objectContaining({ equippedFrameKey: 'member' }) })))
    expect(update.mock.calls.at(-1)?.[0].series).toBeNull()
    finishSeries({ ok: true, table: seriesTable })
    expect((await pending).series?.series).toBe('B')
  })

  it('reads each account and tier once and keeps the server numbers', async () => {
    const first = await loadAccountPlayerSnapshot('user-1:member', 'user-1')
    const again = await loadAccountPlayerSnapshot('user-1:member', 'user-1')

    expect(again).toBe(first)
    expect(mocks.profile).toHaveBeenCalledOnce()
    expect(mocks.passport).toHaveBeenCalledOnce()
    expect(mocks.pass).toHaveBeenCalledOnce()
    expect(first.passLevel).toBeNull()
    expect(first).toMatchObject({ series: { series: 'B', position: 3, size: 30, zone: 'promotion' }, titles: 3, passport: { stamps: 5, total: 9 } })
    // The card needs the caller only, so it asks for one row of the table.
    expect(mocks.series).toHaveBeenCalledWith(null, 'user-1', 1)

    await loadAccountPlayerSnapshot('user-1:patron', 'user-1')
    expect(mocks.profile).toHaveBeenCalledTimes(2)
  })

  it('reads again after a failed read, and puts no made-up number on the card', async () => {
    mocks.profile.mockResolvedValueOnce({ ok: false, error: 'network' })
    const failed = await loadAccountPlayerSnapshot('user-2:free', 'user-2')
    expect(failed).toMatchObject({ profile: null, titles: null, passport: { stamps: 5, total: 9 } })

    await Promise.resolve()
    const retried = await loadAccountPlayerSnapshot('user-2:free', 'user-2')
    expect(mocks.profile).toHaveBeenCalledTimes(2)
    expect(retried.titles).toBe(3)
  })

  it('shows no série before the draw and reads again after a failed série read', async () => {
    mocks.series.mockResolvedValueOnce({ ok: true, table: { ...seriesTable, ready: false, caller: null, rows: [] } })
    expect(await loadAccountPlayerSnapshot('user-3:free', 'user-3')).toMatchObject({ series: null, titles: 3 })

    mocks.series.mockResolvedValueOnce({ ok: false, error: 'network' })
    expect((await loadAccountPlayerSnapshot('user-4:free', 'user-4')).series).toBeNull()
    await Promise.resolve()
    expect((await loadAccountPlayerSnapshot('user-4:free', 'user-4')).series?.series).toBe('B')
  })
  it('reads the Passport level in a season that counts miles, next to the stamps', async () => {
    mocks.pass.mockResolvedValue({ ok: true, pass: shapeMultiplayerPass(ACTIVE_PASS_ANSWER) })
    const update = vi.fn()
    const snapshot = await loadAccountPlayerSnapshot('user-5:member', 'user-5', update)

    expect(snapshot.passLevel).toBe(16)
    // The stamps still exist as data: the card decides which one it shows.
    expect(snapshot.passport).toEqual({ stamps: 5, total: 9 })
    expect(update).toHaveBeenCalledWith(expect.objectContaining({ passLevel: 16 }))
    await loadAccountPlayerSnapshot('user-5:member', 'user-5')
    expect(mocks.pass).toHaveBeenCalledOnce()
  })

  it('shows the level of the Passport screen, not the season level that stops at 30', async () => {
    // 2,235 miles: the season level (bonus, tie-break, ranking rows) is 30, the Passport shows 38.
    const answer = levelsPassAnswer(2_235)
    expect(answer).toMatchObject({ level: 30, progress_level: 38 })
    mocks.pass.mockResolvedValue({ ok: true, pass: shapeMultiplayerPass(answer) })
    const update = vi.fn()
    const snapshot = await loadAccountPlayerSnapshot('user-7:member', 'user-7', update)

    expect(snapshot.passLevel).toBe(38)
    expect(update).toHaveBeenCalledWith(expect.objectContaining({ passLevel: 38 }))
    expect(update).not.toHaveBeenCalledWith(expect.objectContaining({ passLevel: 30 }))
    expect(mocks.pass).toHaveBeenCalledOnce()
  })

  it('keeps the season level from a server before the levels after 30, and no level when the miles are off', async () => {
    // A server before migration 0265 sends no progress keys: the card shows 30, as before.
    const oldAnswer: Record<string, unknown> = { ...levelsPassAnswer(2_235), rules: ACTIVE_PASS_ANSWER.rules }
    for (const key of ['progress_level', 'progress_level_miles', 'progress_next_level_miles']) delete oldAnswer[key]
    mocks.pass.mockResolvedValueOnce({ ok: true, pass: shapeMultiplayerPass(oldAnswer) })
    expect((await loadAccountPlayerSnapshot('user-8:member', 'user-8')).passLevel).toBe(30)

    // A season before the miles on a server with the levels after 30: no level, the stamps stay.
    mocks.pass.mockResolvedValueOnce({ ok: true, pass: shapeMultiplayerPass({ ...INACTIVE_PASS_ANSWER, rules: LEVELS_RULES }) })
    expect(await loadAccountPlayerSnapshot('user-9:member', 'user-9')).toMatchObject({ passLevel: null, passport: { stamps: 5, total: 9 } })
  })

  it('keeps the stamps when the miles do not answer, and reads again on the next open', async () => {
    // A server without the miles has no such function; a thrown read counts the same.
    mocks.pass.mockResolvedValueOnce({ ok: false, pass: null, error: 'function public.multiplayer_pass_status() does not exist' })
    const failed = await loadAccountPlayerSnapshot('user-6:free', 'user-6')
    expect(failed).toMatchObject({ passLevel: null, passport: { stamps: 5, total: 9 }, titles: 3 })

    await Promise.resolve()
    mocks.pass.mockRejectedValueOnce(new Error('network'))
    expect((await loadAccountPlayerSnapshot('user-6:free', 'user-6')).passLevel).toBeNull()
    expect(mocks.pass).toHaveBeenCalledTimes(2)

    await Promise.resolve()
    mocks.pass.mockResolvedValueOnce({ ok: true, pass: shapeMultiplayerPass(ACTIVE_PASS_ANSWER) })
    expect((await loadAccountPlayerSnapshot('user-6:free', 'user-6')).passLevel).toBe(16)
    expect(mocks.pass).toHaveBeenCalledTimes(3)
  })
})
