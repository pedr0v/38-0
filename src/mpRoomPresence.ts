import type { MultiplayerPlayer, MultiplayerSnapshot } from './multiplayer'

// The RoomDO client view keeps the actual timestamp from the last snapshot or event. A
// connected socket can stay open for much longer without emitting any presence event.
export interface MpRoomPlayer extends MultiplayerPlayer {
  presence_connected?: boolean
}

export function mpRoomPlayerConnected(player: MpRoomPlayer): boolean {
  return player.presence_connected === true
}

// Only for the shared disconnect/return notice machine. Do not put the synthetic timestamp
// in the room view: all other consumers should keep seeing the last timestamp from the server.
export function mpRoomPresenceSnapshot(snapshot: MultiplayerSnapshot, nowMs: number): MultiplayerSnapshot {
  const lastSeenAt = new Date(nowMs).toISOString()
  return {
    ...snapshot,
    players: snapshot.players.map((player) => mpRoomPlayerConnected(player)
      ? { ...player, last_seen_at: lastSeenAt }
      : player),
  }
}
