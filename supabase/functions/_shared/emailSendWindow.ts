// Automation emails leave only during the day in Brazil. The cron still runs every hour; a run
// outside the window sends nothing and the candidates wait for the next morning.
import { brasiliaHour } from './push.ts'

/** First hour that sends (09:00 in Brasília). */
export const EMAIL_SEND_WINDOW_START_HOUR = 9
/** First hour that no longer sends (21:00 in Brasília). */
export const EMAIL_SEND_WINDOW_END_HOUR = 21

export function isWithinEmailSendWindow(nowMs: number): boolean {
  const hour = brasiliaHour(nowMs)
  return hour >= EMAIL_SEND_WINDOW_START_HOUR && hour < EMAIL_SEND_WINDOW_END_HOUR
}
