import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  MULTIPLAYER_DAILY_WINDOWS,
  isMultiplayerDailyWindowOpen,
  multiplayerDailyChallenge,
  multiplayerDailyCountdownLabel,
  multiplayerDailyHourLabel,
  multiplayerDailyScheduleLabel,
  multiplayerDailyWindowState,
} from '../supabase/functions/_shared/multiplayerDaily'

// Brasília time is UTC−03:00 all year.
function brt(date: string, time: string): number {
  return Date.parse(`${date}T${time}:00.000-03:00`)
}

const DAY = '2026-09-22'

describe('multiplayer daily arena windows', () => {
  it('defines the four fixed Brasília windows', () => {
    expect(MULTIPLAYER_DAILY_WINDOWS).toEqual([[9, 10], [12, 13], [17, 18], [20, 21]])
    const state = multiplayerDailyWindowState(brt(DAY, '11:00'))
    expect(state.windows.map((slot) => [slot.start, slot.end])).toEqual([
      [brt(DAY, '09:00'), brt(DAY, '10:00')],
      [brt(DAY, '12:00'), brt(DAY, '13:00')],
      [brt(DAY, '17:00'), brt(DAY, '18:00')],
      [brt(DAY, '20:00'), brt(DAY, '21:00')],
    ])
  })

  it.each([
    ['08:59', false],
    ['09:00', true],
    ['09:59', true],
    ['10:00', false],
    ['11:59', false],
    ['12:00', true],
    ['12:59', true],
    ['13:00', false],
    ['17:00', true],
    ['18:00', false],
    ['20:00', true],
    ['20:59', true],
    ['21:00', false],
    ['23:59', false],
    ['00:00', false],
  ] as const)('reports %s BRT as open=%s', (time, open) => {
    expect(multiplayerDailyWindowState(brt(DAY, time)).open).toBe(open)
    expect(isMultiplayerDailyWindowOpen(brt(DAY, time))).toBe(open)
  })

  it('treats the last millisecond before the end as open and the start millisecond as open', () => {
    expect(isMultiplayerDailyWindowOpen(brt(DAY, '10:00') - 1)).toBe(true)
    expect(isMultiplayerDailyWindowOpen(brt(DAY, '09:00') - 1)).toBe(false)
  })

  it('reports the current window end and the following window start while open', () => {
    const state = multiplayerDailyWindowState(brt(DAY, '12:30'))
    expect(state.open).toBe(true)
    expect(state.current?.endHour).toBe(13)
    expect(state.currentEnd).toBe(brt(DAY, '13:00'))
    expect(state.nextStart).toBe(brt(DAY, '17:00'))
    expect(state.next.startHour).toBe(17)
  })

  it('reports the next window of the same day while closed', () => {
    const state = multiplayerDailyWindowState(brt(DAY, '15:37'))
    expect(state.open).toBe(false)
    expect(state.current).toBeUndefined()
    expect(state.currentEnd).toBeUndefined()
    expect(state.nextStart).toBe(brt(DAY, '17:00'))
  })

  it('finds the 09:00 window of the next day after the last window closes', () => {
    for (const time of ['21:00', '22:00', '23:59']) {
      const state = multiplayerDailyWindowState(brt(DAY, time))
      expect(state.open).toBe(false)
      expect(state.nextStart).toBe(brt('2026-09-23', '09:00'))
      expect(state.next.startHour).toBe(9)
    }
  })

  it('keeps the next window on the same Brasília day after the 00:00 BRT (03:00 UTC) rollover', () => {
    const beforeRollover = brt(DAY, '23:30')
    const afterRollover = brt('2026-09-23', '00:30')
    expect(new Date(afterRollover).toISOString()).toBe('2026-09-23T03:30:00.000Z')
    expect(multiplayerDailyWindowState(beforeRollover).nextStart).toBe(brt('2026-09-23', '09:00'))
    expect(multiplayerDailyWindowState(afterRollover).nextStart).toBe(brt('2026-09-23', '09:00'))
    expect(multiplayerDailyWindowState(afterRollover).windows[0].start).toBe(brt('2026-09-23', '09:00'))
    // At 22:00 BRT the next window belongs to the next daily challenge.
    const nextStart = multiplayerDailyWindowState(brt(DAY, '22:00')).nextStart
    expect(multiplayerDailyChallenge(brt(DAY, '22:00')).date).toBe(DAY)
    expect(multiplayerDailyChallenge(nextStart).date).toBe('2026-09-23')
  })

  it('also handles UTC times after midnight UTC but before the Brasília rollover', () => {
    // 01:00 UTC on 23/09 is still 22:00 BRT on 22/09.
    const state = multiplayerDailyWindowState(Date.parse('2026-09-23T01:00:00.000Z'))
    expect(state.open).toBe(false)
    expect(state.windows[3].start).toBe(brt(DAY, '20:00'))
    expect(state.nextStart).toBe(brt('2026-09-23', '09:00'))
  })

  it('builds the schedule and hour labels', () => {
    expect(multiplayerDailyScheduleLabel('pt')).toBe('9h–10h · 12h–13h · 17h–18h · 20h–21h')
    expect(multiplayerDailyScheduleLabel('es')).toBe('9h–10h · 12h–13h · 17h–18h · 20h–21h')
    expect(multiplayerDailyScheduleLabel('en')).toBe('9:00–10:00 · 12:00–13:00 · 17:00–18:00 · 20:00–21:00')
    expect(multiplayerDailyHourLabel(17)).toBe('17h')
    expect(multiplayerDailyHourLabel(17, 'en')).toBe('17:00')
  })

  it('builds the countdown label and rounds up to the next minute', () => {
    expect(multiplayerDailyCountdownLabel(brt(DAY, '17:00') - brt(DAY, '15:37'))).toBe('1h23')
    expect(multiplayerDailyCountdownLabel(60 * 60_000)).toBe('1h00')
    expect(multiplayerDailyCountdownLabel(59 * 60_000 + 1)).toBe('1h00')
    expect(multiplayerDailyCountdownLabel(23 * 60_000)).toBe('23 min')
    expect(multiplayerDailyCountdownLabel(1)).toBe('1 min')
    expect(multiplayerDailyCountdownLabel(0)).toBe('1 min')
    expect(multiplayerDailyCountdownLabel(11 * 60 * 60_000)).toBe('11h00')
  })

  it('closes new Arena entries on the server outside the windows', () => {
    const server = readFileSync(join(process.cwd(), 'supabase/functions/multiplayer-room/index.ts'), 'utf8')
    const enterStart = server.indexOf('async function enterDailyRoom')
    const enterBlock = server.slice(enterStart, server.indexOf('async function fillCpuSeats', enterStart))
    const gate = enterBlock.indexOf("if (!isMultiplayerDailyWindowOpen()) throw new Error('arena-closed')")
    expect(gate).toBeGreaterThan(-1)
    expect(gate).toBeGreaterThan(enterBlock.indexOf('await awardClosedArenaSeasons(admin)'))
    expect(gate).toBeLessThan(enterBlock.indexOf('listPublic(admin)'))
    expect(gate).toBeLessThan(enterBlock.indexOf('joinRoom('))
    const createStart = server.indexOf('async function createRoom')
    const createBlock = server.slice(createStart, server.indexOf('\n}\n', createStart))
    expect(createBlock).toContain("if (dailyChallenge && !isMultiplayerDailyWindowOpen()) throw new Error('arena-closed')")
    // Only the entry paths check the window. Heartbeat, draft and result actions stay open.
    expect(server.split('isMultiplayerDailyWindowOpen()').length - 1).toBe(2)
  })
})
