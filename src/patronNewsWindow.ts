// The days the Patrono news notice (src/components/PatronNewsNotice.tsx) is news.
const NEWS_END = Date.parse('2026-10-12T00:00:00-03:00')

/**
 * True until the news is a week old: the notice opens by itself on the site, and is unread in
 * Notificações in the app shell (src/clubNoticeInbox.ts). After that it only opens by hand.
 */
export function patronNewsOn(now: number): boolean {
  return now < NEWS_END
}
