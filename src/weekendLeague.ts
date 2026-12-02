import { useEffect, useState } from 'react'
import { getLang } from './i18n'
import { multiplayerRequest, type WeekendEvent, type WeekendRankingRow } from './multiplayerClient'
import { isNativeExperience } from './native'
import { serverNow } from './serverClock'

export function isWeekendOpen(event: WeekendEvent | null) {
  return !!event && serverNow() >= Date.parse(event.starts_at) && serverNow() < Date.parse(event.ends_at)
}

// The multiplier of the edition, as the server configures it in weekend_league_events (0143, 0180):
// the rooms that start from multiplier_starts_at on count points_multiplier times. 1 without one.
export function weekendEditionMultiplier(event: WeekendEvent | null) {
  if (!event?.multiplier_starts_at) return 1
  return Number.isFinite(event.points_multiplier) && event.points_multiplier > 1 ? event.points_multiplier : 1
}

// The multiplier of a room that starts now.
export function weekendPointsMultiplier(event: WeekendEvent | null, now = serverNow()) {
  if (!event?.multiplier_starts_at || now < Date.parse(event.multiplier_starts_at) || now >= Date.parse(event.ends_at)) return 1
  return weekendEditionMultiplier(event)
}

// A multiplier that counts from the opening covers the whole edition (the FdS edição Black). A
// regular edition starts it on Saturday 00:00.
export function weekendMultiplierWholeEdition(event: WeekendEvent | null) {
  return !!event?.multiplier_starts_at && Date.parse(event.multiplier_starts_at) <= Date.parse(event.starts_at)
}

// "1,5×" in Portuguese and Spanish, "1.5×" in English, "2×".
export function formatWeekendMultiplier(multiplier: number) {
  return `${multiplier.toLocaleString(getLang() === 'pt' ? 'pt-BR' : getLang())}×`
}

// The Pix, in reais, of the overall champion who pays Patrono when the edition opens (0180, 0193). A
// server from before 0180 does not send it: the R$50 of every regular edition.
// Inside the store apps there is no Pix to show: null. The apps sell Patrono through in-app purchase,
// and a cash prize that only a Patron can win reads as paying to compete (App Store guideline 5.3),
// so there the League shows only the membership and frame prizes: no Pix, no R$ and no prize tag.
export function weekendChampionPix(event: WeekendEvent | null): number | null {
  if (isNativeExperience()) return null
  const amount = event?.champion_pix_brl
  return typeof amount === 'number' && Number.isInteger(amount) && amount > 0 ? amount : 50
}

// The Pix, in reais, of the overall champion who pays the membership when the edition opens (0193).
// Null in an edition that opened before 0193 and with a server from before it: only the Patron
// champion gets a Pix there, and the texts of that rule stay. Null inside the store apps, like
// weekendChampionPix.
export function weekendMemberChampionPix(event: WeekendEvent | null): number | null {
  if (isNativeExperience()) return null
  const amount = event?.champion_member_pix_brl
  return typeof amount === 'number' && Number.isInteger(amount) && amount > 0 ? amount : null
}

// The theme of a special edition (0180), or null for a regular one. Only the server sets it.
export function weekendEditionTheme(event: WeekendEvent | null): string | null {
  const theme = event?.edition_theme
  return typeof theme === 'string' && /^[a-z0-9_-]{1,20}$/.test(theme) ? theme : null
}

export function isWeekendBlackEdition(event: WeekendEvent | null) {
  return weekendEditionTheme(event) === 'black'
}

// The player finished 1st to 3rd in an edition that is already settled (the final result). The
// store review request (src/reviewPrompt.ts) asks at that moment.
export function onWeekendPodium(event: WeekendEvent | null, rows: readonly WeekendRankingRow[], userId: string | null | undefined) {
  if (!event?.settled_at || !userId) return false
  const row = rows.find(entry => entry.user_id === userId)
  return !!row && Number.isInteger(row.rank) && row.rank >= 1 && row.rank <= 3
}

const WEEKEND_REFRESH_MS = 60_000
let consumers = 0
let generation = 0
let cachedStatus: Awaited<ReturnType<typeof multiplayerRequest>> | null = null
let cacheUntil = 0
let pendingStatus: Promise<Awaited<ReturnType<typeof multiplayerRequest>>> | null = null

// App announcements, the lobby and the ranking share one public response per tab.
// This cache also coalesces simultaneous mounts; countdown ticks never call the API.
async function fetchWeekendStatus() {
  if (cachedStatus && Date.now() < cacheUntil) return cachedStatus
  if (pendingStatus) return pendingStatus
  const currentGeneration = generation
  const request = multiplayerRequest('weekend_status').then(result => {
    if (currentGeneration === generation) {
      cachedStatus = result
      const active = result.weekendWatchCode || isWeekendOpen(result.event ?? null)
      cacheUntil = Date.now() + (result.ok && !active ? 5 * WEEKEND_REFRESH_MS : WEEKEND_REFRESH_MS)
    }
    return result
  }).finally(() => {
    if (currentGeneration === generation) pendingStatus = null
  })
  pendingStatus = request
  return request
}

export function useWeekendLeague() {
  const [watchCode, setWatchCode] = useState<string | null>(null)
  const [event, setEvent] = useState<WeekendEvent | null>(null)
  const [rows, setRows] = useState<WeekendRankingRow[]>([])
  const [error, setError] = useState(false)
  const [loaded, setLoaded] = useState(false)
  // WEEKEND_ROTATION on the server. Off, the card and the notice keep the text of the fixed format.
  const [rotation, setRotation] = useState<WeekendRotationStatus | null>(null)
  useEffect(() => {
    consumers += 1
    let active = true
    let pending = false
    const refresh = async () => {
      if (pending || document.hidden) return
      pending = true
      try {
        const result = await fetchWeekendStatus()
        if (!result.ok) throw new Error(result.error)
        if (active) { setEvent(result.event ?? null); setWatchCode(result.weekendWatchCode ?? null); setRows(result.ranking ?? []); setRotation(previous => sameWeekendRotationStatus(previous, weekendRotationStatus(result))); setError(false) }
      } catch { if (active) setError(true) }
      finally { pending = false; if (active) setLoaded(true) }
    }
    void refresh()
    const timer = window.setInterval(() => { if (!document.hidden) void refresh() }, WEEKEND_REFRESH_MS)
    const onVisible = () => { if (!document.hidden) void refresh() }
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('online', onVisible)
    return () => {
      active = false
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('online', onVisible)
      consumers -= 1
      if (consumers === 0) { generation += 1; cachedStatus = null; cacheUntil = 0; pendingStatus = null }
    }
  }, [])
  return { event, rows, error, loaded, watchCode, rotation, open: !error && isWeekendOpen(event) }
}

// The one-time key of the edition notice (claim_weekend_league_notice). The rotation has its own
// key (0173), so the notice opens again with the news for players who saw the edition notice.
// The key never changes with the Saturday multiplier: the notice opens once per edition, and its
// ⚡ section shows the multiplier to whoever opens it from Saturday on, or replays it by hand.
// A themed edition (0180) has one key of its own, <event>:<theme>, whatever the rotation: the
// server accepts only that key in that edition, so the notice opens once for everyone.
export function weekendNoticeCampaign(eventId: string | undefined, rotation: boolean, theme: string | null = null): string | undefined {
  if (!eventId) return undefined
  if (theme) return `${eventId}:${theme}`
  return rotation ? `${eventId}:rotation` : eventId
}

export interface WeekendRotationStatus {
  // The draw has the live draft (WEEKEND_LIVE_DRAFT on).
  liveDraft: boolean
}

// The rotation as weekend_status reports it. A server without the field (before the rotation) or
// with WEEKEND_ROTATION=0 gives null: nothing announces the rotation.
export function weekendRotationStatus(result: { weekendRotation?: boolean; weekendLiveDraft?: boolean }): WeekendRotationStatus | null {
  return result.weekendRotation === true ? { liveDraft: result.weekendLiveDraft !== false } : null
}

// Keeps the previous object while nothing changed, so a refresh does not re-render the consumers.
function sameWeekendRotationStatus(previous: WeekendRotationStatus | null, next: WeekendRotationStatus | null) {
  return previous && next && previous.liveDraft === next.liveDraft ? previous : next
}

export function weekendEditionNumber(startsAt: string): number {
  const firstFriday = Date.parse('2026-10-02T03:00:00Z')
  return Math.max(1, Math.floor((Date.parse(startsAt) - firstFriday) / (7 * 24 * 60 * 60 * 1000)) + 1)
}
