// @vitest-environment jsdom
import './dom-setup'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getSupabase } from '../src/lib/supabase'
import { setLang } from '../src/i18n'
import { RoomAchievementNotice } from '../src/components/RoomAchievementNotice'

vi.mock('../src/lib/supabase', () => ({ getSupabase: vi.fn() }))

const roomId = 'b8a2fc8f-1da5-46b3-9084-373b09ce23ae'
const userId = 'player-a'
const roomAward = { id: 'room-award', medal_key: 'milestone_rooms_gold', season_key: 'career-milestones', equipped: false }
const rpc = vi.fn()

beforeEach(() => {
  window.localStorage.clear()
  rpc.mockReset().mockResolvedValue({ data: { awards: [roomAward] } })
  vi.mocked(getSupabase).mockResolvedValue({ rpc } as never)
  setLang('pt')
})
afterEach(() => { cleanup(); vi.useRealTimers(); setLang('pt') })

it.each([
  ['pt', 'Moldura desbloqueada', 'Salas · Ouro · Histórica', 'O progresso das conquistas zera a cada temporada. A melhor moldura de cada categoria fica na sua coleção.'],
  ['en', 'Frame unlocked', 'Rooms · Gold · Historical', 'Achievement progress resets each season. The best frame in each category stays in your collection.'],
  ['es', 'Marco desbloqueado', 'Salas · Oro · Histórica', 'El progreso de los logros se reinicia cada temporada. El mejor marco de cada categoría se queda en tu colección.'],
] as const)('explains in %s that the milestone frame stays owned after reset', async (lang, heading, label, copy) => {
  setLang(lang)
  render(<RoomAchievementNotice {...{ roomId, userId }} finished revealed seated visible />)
  expect(await screen.findByText(heading)).toBeTruthy()
  expect(screen.getByText(label)).toBeTruthy()
  expect(screen.getByText(copy)).toBeTruthy()
})

it('leaves the Passport miles-only unlock notice unchanged', async () => {
  rpc.mockResolvedValue({ data: { season_number: 8, awards: [{ ...roomAward, medal_key: 'pass_s7_bronze' }] } })
  render(<RoomAchievementNotice {...{ roomId, userId }} finished revealed seated visible />)
  expect(await screen.findByText('Passaporte 7 · Viajante')).toBeTruthy()
  expect(screen.getByText('Moldura desbloqueada')).toBeTruthy()
  expect(screen.queryByText(/progresso das conquistas/)).toBeNull()
})

it('reads notices only for the finished room after the viewer’s final reveal, and never for spectators', async () => {
  const onPassport = vi.fn()
  const notice = (finished: boolean, revealed: boolean, seated: boolean) => <RoomAchievementNotice {...{ roomId, userId, finished, revealed, seated, onPassport }} visible />
  const view = render(notice(false, true, false))
  expect(rpc).not.toHaveBeenCalled()
  view.rerender(notice(true, false, false))
  expect(rpc).not.toHaveBeenCalled()
  view.rerender(notice(true, true, false))
  expect(rpc).not.toHaveBeenCalled()
  view.rerender(notice(true, true, true))
  expect(await screen.findByText('Moldura desbloqueada')).toBeTruthy()
  expect(screen.getByText('Salas · Ouro · Histórica')).toBeTruthy()
  expect(rpc).toHaveBeenCalledExactlyOnceWith('multiplayer_achievements', { p_room_id: roomId })
  fireEvent.click(screen.getByRole('button', { name: 'Ver no Passaporte' }))
  expect(onPassport).toHaveBeenCalledOnce()
  view.unmount()
  render(notice(true, true, true))
  await waitFor(() => expect(rpc).toHaveBeenCalledTimes(2))
  expect(screen.queryByText('Moldura desbloqueada')).toBeNull()
})

it('remembers the human seat but waits for both the finish and reveal', async () => {
  const notice = (finished: boolean, revealed: boolean, seated: boolean) => <RoomAchievementNotice {...{ roomId, userId, finished, revealed, seated }} visible />
  const view = render(notice(false, true, true))
  await act(async () => {})
  expect(rpc).not.toHaveBeenCalled()
  view.rerender(notice(true, false, false))
  await act(async () => {})
  expect(rpc).not.toHaveBeenCalled()
  view.rerender(notice(true, true, false))
  expect(await screen.findByText('Moldura desbloqueada')).toBeTruthy()
  expect(rpc).toHaveBeenCalledOnce()
})

it.each([
  ['another account', 'player-b', roomId],
  ['another room', userId, 'other-room'],
] as const)('forgets the seat on a visit to %s and does not restore it on return', async (_label, otherUser, otherRoom) => {
  const view = render(<RoomAchievementNotice {...{ roomId, userId }} finished revealed seated visible={false} />)
  await waitFor(() => expect(rpc).toHaveBeenCalledOnce())
  view.rerender(<RoomAchievementNotice roomId={otherRoom} userId={otherUser} finished revealed seated={false} visible />)
  await act(async () => {})
  expect(screen.queryByText('Moldura desbloqueada')).toBeNull()
  view.rerender(<RoomAchievementNotice {...{ roomId, userId }} finished revealed seated={false} visible />)
  await act(async () => {})
  expect(screen.queryByText('Moldura desbloqueada')).toBeNull()
  expect(rpc).toHaveBeenCalledOnce()
})

it('does not spend the receipt while the room notice is behind another panel', async () => {
  const notice = (visible: boolean) => <RoomAchievementNotice {...{ roomId, userId, visible }} finished revealed seated />
  const hidden = render(notice(false))
  await waitFor(() => expect(rpc).toHaveBeenCalled())
  expect(screen.queryByText('Moldura desbloqueada')).toBeNull()
  hidden.unmount()
  render(notice(true))
  expect(await screen.findByText('Moldura desbloqueada')).toBeTruthy()
})

describe('a finished room whose awards are not readable yet', () => {
  const pending = { data: { awards: [], result_recorded: false } }
  const notice = () => <RoomAchievementNotice {...{ roomId, userId }} finished revealed seated visible />

  it('keeps reading while the room finished before its result was stored, without reopening it', async () => {
    vi.useFakeTimers()
    rpc.mockResolvedValueOnce(pending).mockResolvedValueOnce(pending).mockResolvedValueOnce(pending).mockResolvedValueOnce(pending)
    render(notice())
    await act(() => vi.advanceTimersByTimeAsync(1_500 + 3_000 + 5_000))
    expect(screen.queryByText('Moldura desbloqueada')).toBeNull()
    await act(() => vi.advanceTimersByTimeAsync(8_000))
    expect(screen.getByText('Moldura desbloqueada')).toBeTruthy()
    expect(rpc).toHaveBeenCalledTimes(5)
  })

  it.each([
    ['an error answer', { error: { message: 'fetch failed' } }],
    ['a rejected call', 'reject'],
  ] as const)('reads again after %s on the first read', async (_label, failure) => {
    vi.useFakeTimers()
    if (failure === 'reject') rpc.mockRejectedValueOnce(new Error('offline'))
    else rpc.mockResolvedValueOnce(failure)
    render(notice())
    await act(() => vi.advanceTimersByTimeAsync(0))
    expect(screen.queryByText('Moldura desbloqueada')).toBeNull()
    await act(() => vi.advanceTimersByTimeAsync(1_500))
    expect(screen.getByText('Moldura desbloqueada')).toBeTruthy()
    expect(rpc).toHaveBeenCalledTimes(2)
  })

  it('stops as soon as the stored result brought no award', async () => {
    vi.useFakeTimers()
    rpc.mockResolvedValue({ data: { awards: [], result_recorded: true } })
    render(notice())
    await act(() => vi.advanceTimersByTimeAsync(200_000))
    expect(rpc).toHaveBeenCalledOnce()
  })

  it('gives up after about two minutes when the result never shows up', async () => {
    vi.useFakeTimers()
    rpc.mockResolvedValue(pending)
    render(notice())
    await act(() => vi.advanceTimersByTimeAsync(141_000))
    expect(rpc).toHaveBeenCalledTimes(9)
    await act(() => vi.advanceTimersByTimeAsync(600_000))
    expect(rpc).toHaveBeenCalledTimes(9)
    expect(screen.queryByText('Moldura desbloqueada')).toBeNull()
  })
})

describe('who a finished room reads for', () => {
  const pending = { data: { awards: [], result_recorded: false } }
  const notice = (seated: boolean) => <RoomAchievementNotice {...{ roomId, userId, seated }} finished revealed visible />

  it('reads nothing for an account without a seat, however long the room stays open', async () => {
    vi.useFakeTimers()
    // What the server answers somebody who only watches: no award and no stored result.
    rpc.mockResolvedValue(pending)
    render(notice(false))
    await act(() => vi.advanceTimersByTimeAsync(200_000))
    expect(rpc).not.toHaveBeenCalled()
    expect(screen.queryByText('Moldura desbloqueada')).toBeNull()
  })

  it('starts for a seat known only after the finished snapshot, and still waits for its late result', async () => {
    vi.useFakeTimers()
    rpc.mockResolvedValueOnce(pending)
    const view = render(notice(false))
    await act(() => vi.advanceTimersByTimeAsync(60_000))
    expect(rpc).not.toHaveBeenCalled()
    view.rerender(notice(true))
    await act(() => vi.advanceTimersByTimeAsync(0))
    expect(rpc).toHaveBeenCalledTimes(1)
    expect(screen.queryByText('Moldura desbloqueada')).toBeNull()
    await act(() => vi.advanceTimersByTimeAsync(1_500))
    expect(screen.getByText('Moldura desbloqueada')).toBeTruthy()
    expect(rpc).toHaveBeenCalledTimes(2)
  })

  it('drops the pending reread when the player leaves the room', async () => {
    vi.useFakeTimers()
    rpc.mockResolvedValue(pending)
    const view = render(notice(true))
    await act(() => vi.advanceTimersByTimeAsync(1_500 + 3_000))
    expect(rpc).toHaveBeenCalledTimes(3)
    view.unmount()
    await act(() => vi.advanceTimersByTimeAsync(600_000))
    expect(rpc).toHaveBeenCalledTimes(3)
  })

  it('a read still in flight at the leave starts no reread when it answers', async () => {
    vi.useFakeTimers()
    let answer: (value: unknown) => void = () => {}
    rpc.mockReturnValueOnce(new Promise((resolve) => { answer = resolve }))
    const view = render(notice(true))
    await act(() => vi.advanceTimersByTimeAsync(0))
    expect(rpc).toHaveBeenCalledTimes(1)
    view.unmount()
    await act(async () => {
      answer(pending)
      await vi.advanceTimersByTimeAsync(600_000)
    })
    expect(rpc).toHaveBeenCalledTimes(1)
    // Back in the room, the notice is still owed: it reads again and shows the award.
    render(notice(true))
    await act(() => vi.advanceTimersByTimeAsync(0))
    expect(screen.getByText('Moldura desbloqueada')).toBeTruthy()
    expect(rpc).toHaveBeenCalledTimes(2)
  })
})
