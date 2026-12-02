import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { DAILY_DUEL_CALENDAR } from '../src/data/dailyDuelCalendar'
import { dailyDuelDayIndexForDate } from '../src/data/dailyDuels'
import { dailyChallengeFor, dailyExtraChallengeFor } from '../src/engine/daily'

describe('dated challenge calendar', () => {
  it('contains both slots on each approved date, without duplicate identities', () => {
    expect(DAILY_DUEL_CALENDAR).toHaveLength(32)
    const identities = DAILY_DUEL_CALENDAR.map(entry => `${entry.date}:${entry.slot}`)
    expect(new Set(identities).size).toBe(32)
    for (let day = 2; day <= 17; day++) {
      const date = `2026-10-${String(day).padStart(2, '0')}`
      expect(identities).toContain(`${date}:main`)
      expect(identities).toContain(`${date}:extra`)
    }
  })

  it('preserves 850 challenge configurations outside the calendar, including earlier days in the same cycle', () => {
    // Captured from the deployed source before adding the October calendar.
    const configurations = []
    for (let day = dailyDuelDayIndexForDate('2026-07-18'); day <= dailyDuelDayIndexForDate('2027-10-01'); day++) {
      if (day >= dailyDuelDayIndexForDate('2026-10-02') && day <= dailyDuelDayIndexForDate('2026-10-17')) continue
      for (const slot of ['main', 'extra']) {
        configurations.push({ slot, config: slot === 'main' ? dailyChallengeFor('br', day) : dailyExtraChallengeFor(day) })
      }
    }
    expect(configurations).toHaveLength(850)
    expect(createHash('sha256').update(JSON.stringify(configurations)).digest('hex'))
      .toBe('54552fe926516534441ee5a78581ca9b736a3332d3a95a63d6462c7fe985fa71')
  })
})
