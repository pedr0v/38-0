// "Últimos dias da Black Friday": a reminder that opens once on the website in the last two days of
// the campaign (Thursday 26/11 and Friday 27/11, Brasília), also to a player who already saw the
// one-time BLACK FRIDAY 38-0 notice (src/components/BlackFridayNotice.tsx). Pedro, 26/11.
//
// The server still owns the window, the prices and who may buy (src/blackFriday.ts): the reminder
// opens only while the server reports an offer open, and never on the native apps (no offers there).
//
// Its receipt is per browser and account, on this device only (localStorage
// `black-friday-2026-last-days:<account or guest>`): no server claim, no migration. Another browser
// or device of the same account may show it once more. The receipts of the one-time notice are
// only read, never written or cleared here.

export const BLACK_FRIDAY_LAST_DAYS_CAMPAIGN = 'black-friday-2026-last-days'

/** Thursday 26/11/2026 00:00 in Brasília (UTC-3, no daylight saving time). */
export const BLACK_FRIDAY_LAST_DAYS_FROM = Date.parse('2026-11-26T03:00:00Z')
/** Saturday 28/11/2026 00:00 in Brasília: right after the campaign's last second (27/11 23:59:59). */
export const BLACK_FRIDAY_LAST_DAYS_UNTIL = Date.parse('2026-11-28T03:00:00Z')

/**
 * True on 26/11 and 27/11 in Brasília. The reminder also needs an offer the server reports open
 * now: a window the server closed earlier (the kill switch of 0178) ends it at once.
 */
export function blackFridayLastDaysOn(now: number): boolean {
  return now >= BLACK_FRIDAY_LAST_DAYS_FROM && now < BLACK_FRIDAY_LAST_DAYS_UNTIL
}
