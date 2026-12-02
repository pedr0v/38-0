import { afterEach, describe, expect, it, vi } from 'vitest'
import { noteServerTime, resetServerClock, serverClockOffsetMs, serverNow } from '../src/serverClock'
import { multiplayerLiveTickMs } from '../src/multiplayer'
afterEach(() => { resetServerClock(); vi.restoreAllMocks() })
describe('response-stamped multiplayer clock', () => {
  it('does not turn 3.6 seconds of server processing into a 30 minute fast-mode head start', () => {
    vi.spyOn(Date, 'now').mockReturnValue(13_600)
    noteServerTime(new Date(13_600).toISOString(), 10_000, 13_600, 'response')
    expect(serverClockOffsetMs()).toBe(0)
    expect((serverNow() - 13_600) / multiplayerLiveTickMs('fast')).toBe(0)
  })
  it.each([-60_000, 60_000])('still corrects a device clock offset of %i ms', offset => {
    vi.spyOn(Date, 'now').mockReturnValue(100_000 + offset)
    noteServerTime(new Date(100_000).toISOString(), 96_400 + offset, 100_000 + offset, 'response')
    expect(serverNow()).toBe(100_000)
  })
  it('still rejects responses above the latency budget', () => {
    noteServerTime(new Date(50_000).toISOString(), 10_000, 25_000, 'response')
    expect(serverClockOffsetMs()).toBe(0)
  })
})
