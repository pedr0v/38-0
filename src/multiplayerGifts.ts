import type { MultiplayerRoomEvent, MultiplayerSnapshot } from './multiplayer'

// Paid gifts that a multiplayer room announces in its chat (migration 0126).
//
// This module stays outside src/multiplayer.ts on purpose. That file is part of the engine bundle
// graph, so every edit there changes ENGINE_FINGERPRINT and forces a coordinated function deploy.
// A gift notice changes no match result.

export type MultiplayerGiftTier = 'member' | 'patron'

/** One paid gift in `room.settings.giftEvents`. The server keeps the newest 20, oldest first. */
export interface MultiplayerGiftEvent {
  id: string
  at: string
  payerName: string
  recipientName: string
  tier: MultiplayerGiftTier
}

/** The room chat notice for a paid gift. `playerName` is the payer. */
export interface MultiplayerGiftRoomEvent extends Omit<MultiplayerRoomEvent, 'kind'> {
  kind: 'gift'
  recipientName: string
  giftTier: MultiplayerGiftTier
}

/** Every room event that the chat shows as a system line. */
export type MultiplayerTimelineEvent = MultiplayerRoomEvent | MultiplayerGiftRoomEvent

type GiftSettings = { giftEvents?: unknown }

function isGiftEvent(item: unknown): item is MultiplayerGiftEvent {
  if (!item || typeof item !== 'object') return false
  const gift = item as Partial<MultiplayerGiftEvent>
  return typeof gift.id === 'string' && gift.id.length > 0
    && typeof gift.at === 'string' && Number.isFinite(Date.parse(gift.at))
    && typeof gift.payerName === 'string' && gift.payerName.length > 0
    && typeof gift.recipientName === 'string' && gift.recipientName.length > 0
    && (gift.tier === 'member' || gift.tier === 'patron')
}

/** The gift notices of a snapshot. An older function sends no list; a bad item is skipped. */
export function multiplayerGiftEvents(snapshot: Pick<MultiplayerSnapshot, 'room'> | null | undefined): MultiplayerGiftEvent[] {
  const raw = (snapshot?.room.settings as GiftSettings | null | undefined)?.giftEvents
  return Array.isArray(raw) ? raw.filter(isGiftEvent) : []
}

// A gift notice keeps the server time, so the chat sorts it next to the messages of that moment.
function giftRoomEvent(gift: MultiplayerGiftEvent): MultiplayerGiftRoomEvent {
  return {
    id: `gift:${gift.id}`,
    kind: 'gift',
    playerId: gift.id,
    playerName: gift.payerName,
    recipientName: gift.recipientName,
    giftTier: gift.tier,
    createdAt: gift.at,
  }
}

/**
 * The gifts that are new in `next`. This runs next to multiplayerSnapshotTransitionEvents, on the
 * same pair of snapshots, and feeds the same room event list.
 */
export function multiplayerGiftTransitionEvents(
  previous: MultiplayerSnapshot | null,
  next: MultiplayerSnapshot | null,
): MultiplayerGiftRoomEvent[] {
  if (!previous || !next || previous.room.id !== next.room.id) return []
  const seen = new Set(multiplayerGiftEvents(previous).map((gift) => gift.id))
  return multiplayerGiftEvents(next).filter((gift) => !seen.has(gift.id)).map(giftRoomEvent)
}

/**
 * The room events with each gift notice renamed to what `snapshot` says now. The server names the
 * accounts of a gift (migration 0238), so the names of a notice change with a name reset. The
 * time and the position of the notice stay. The same array comes back when nothing changed.
 */
export function withCurrentMultiplayerGiftNames(
  events: MultiplayerTimelineEvent[],
  snapshot: Pick<MultiplayerSnapshot, 'room'> | null | undefined,
): MultiplayerTimelineEvent[] {
  const current = new Map(multiplayerGiftEvents(snapshot).map((gift) => [`gift:${gift.id}`, gift]))
  if (current.size === 0) return events
  let changed = false
  const next = events.map((event) => {
    const gift = event.kind === 'gift' ? current.get(event.id) : undefined
    if (!gift || event.kind !== 'gift') return event
    if (event.playerName === gift.payerName && event.recipientName === gift.recipientName) return event
    changed = true
    return { ...event, playerName: gift.payerName, recipientName: gift.recipientName }
  })
  return changed ? next : events
}

/** A copy of the snapshot without gift notices. The first snapshot of a room uses it as baseline. */
export function withoutMultiplayerGiftEvents(snapshot: MultiplayerSnapshot): MultiplayerSnapshot {
  const settings = snapshot.room.settings
  if (!settings || !('giftEvents' in settings)) return snapshot
  const rest: Record<string, unknown> = { ...settings }
  delete rest.giftEvents
  return { ...snapshot, room: { ...snapshot.room, settings: rest as MultiplayerSnapshot['room']['settings'] } }
}
