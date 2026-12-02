export function showAnnouncementForHost(hostname: string): boolean {
  return /(^|\.)38zero\.com\.br$/i.test(hostname)
}
