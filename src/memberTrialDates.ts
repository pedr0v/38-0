// The calendar of the 7-day trial (docs/member-trial.md). The server dates the first charge at noon
// in Brasília, `TRIAL_DAYS` calendar days after the Brasília day the trial starts (SQL
// `membership_trial_first_charge`), and every page prints that day as Brasília sees it, whatever the
// visitor's clock. Imported by src/memberTrial.ts (the offer) and src/memberTrialStatus.ts (the trial
// once started); it imports nothing, so neither pulls the billing module along through it.

const BRASILIA = 'America/Sao_Paulo'
const HOUR_MS = 3_600_000
const DAY_MS = 86_400_000

/** Noon in Brasília is 15:00 UTC: Brazil keeps UTC-3 all year since 2019. */
export const NOON_BRASILIA_UTC_MS = 15 * HOUR_MS

let formatter: Intl.DateTimeFormat | null | undefined

/** The Brasília calendar day of an instant. */
function brasiliaCalendar(ms: number): { year: number; month: number; day: number } {
  if (formatter === undefined) {
    try {
      formatter = new Intl.DateTimeFormat('en-US', { timeZone: BRASILIA, year: 'numeric', month: 'numeric', day: 'numeric' })
    } catch {
      formatter = null
    }
  }
  if (formatter) {
    const parts = formatter.formatToParts(new Date(ms))
    const part = (type: string) => Number(parts.find((entry) => entry.type === type)?.value)
    const year = part('year')
    const month = part('month')
    const day = part('day')
    if (year && month && day) return { year, month, day }
  }
  // A browser without the time zone data: the fixed offset of Brasília.
  const shifted = new Date(ms - 3 * HOUR_MS)
  return { year: shifted.getUTCFullYear(), month: shifted.getUTCMonth() + 1, day: shifted.getUTCDate() }
}

/** `27/11`: the Brasília day of a charge or of the end of a trial, as every surface prints it. */
export function brasiliaDay(when: Date | string | number): string {
  const { month, day } = brasiliaCalendar(new Date(when).getTime())
  return `${String(day).padStart(2, '0')}/${String(month).padStart(2, '0')}`
}

/** The first charge of a trial that starts at `now`: noon in Brasília, `days` Brasília days later. */
export function trialFirstChargeAt(now: number, days: number): Date {
  const { year, month, day } = brasiliaCalendar(now)
  return new Date(Date.UTC(year, month - 1, day + days) + NOON_BRASILIA_UTC_MS)
}

/**
 * Brasília calendar days from the day of `now` to the day of `until`: 7 on the day a 7-day trial
 * starts, at any hour, 1 on the eve of its first charge and 0 on the day of that charge. It is the
 * count of the date every surface prints (`brasiliaDay`), not of the hours left.
 */
export function brasiliaDaysUntil(until: number, now: number): number {
  const to = brasiliaCalendar(until)
  const from = brasiliaCalendar(now)
  return Math.round((Date.UTC(to.year, to.month - 1, to.day) - Date.UTC(from.year, from.month - 1, from.day)) / DAY_MS)
}

/** True for an instant at noon in Brasília to the second, as every date of a trial is. */
export function atNoonBrasilia(ms: number): boolean {
  return Number.isFinite(ms) && ((ms % DAY_MS) + DAY_MS) % DAY_MS === NOON_BRASILIA_UTC_MS
}
