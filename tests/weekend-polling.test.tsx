// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useWeekendLeague } from '../src/weekendLeague'
const mocks = vi.hoisted(() => ({ request: vi.fn() }))
vi.mock('../src/multiplayerClient', () => ({ multiplayerRequest: mocks.request }))
vi.mock('../src/serverClock', () => ({ serverNow: () => Date.now() }))
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks() })
it('shares one request between the App and lobby and pauses polling while hidden', async () => {
  vi.useFakeTimers()
  mocks.request.mockResolvedValue({ ok: true, event: { id: 'weekend-001', starts_at: new Date(Date.now()-1000).toISOString(), ends_at: new Date(Date.now()+3600000).toISOString() }, ranking: [] })
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  renderHook(() => useWeekendLeague())
  renderHook(() => useWeekendLeague())
  await act(async () => { await vi.advanceTimersByTimeAsync(0) })
  expect(mocks.request).toHaveBeenCalledTimes(1)
  await act(async () => { await vi.advanceTimersByTimeAsync(59_999) })
  expect(mocks.request).toHaveBeenCalledTimes(1)
  await act(async () => { await vi.advanceTimersByTimeAsync(1) })
  expect(mocks.request).toHaveBeenCalledTimes(2)
  hidden.mockReturnValue(true)
  await act(async () => { await vi.advanceTimersByTimeAsync(180_000) })
  expect(mocks.request).toHaveBeenCalledTimes(2)
  hidden.mockReturnValue(false)
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
  expect(mocks.request).toHaveBeenCalledTimes(3)
})
