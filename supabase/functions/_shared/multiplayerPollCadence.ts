export type MultiplayerPollAudience = 'player' | 'spectator'

const PLAYER_FLOORS_MS = {
  deadline: 1_000,
  critical: 10_000,
  idle: 30_000,
} as const

// The current client uses the same minimum cadence for both audiences.
// Keep separate tables so the response still records the caller type.
const SPECTATOR_FLOORS_MS = { ...PLAYER_FLOORS_MS }

export function multiplayerPollFloorBaseMs(
  roomStatus: unknown,
  participantCount: number,
  audience: MultiplayerPollAudience,
): number {
  const floors = audience === 'player' ? PLAYER_FLOORS_MS : SPECTATOR_FLOORS_MS
  const participants = Math.max(0, Math.trunc(participantCount))
  if (roomStatus === 'drafting' || roomStatus === 'ready') return floors.deadline
  if (roomStatus === 'lobby') return participants >= 2 ? floors.deadline : floors.idle
  if (roomStatus === 'live') return floors.critical
  return floors.idle
}

export function multiplayerMinPollIntervalMs(
  roomStatus: unknown,
  participantCount: number,
  audience: MultiplayerPollAudience,
  multiplier: number,
): number {
  const safeMultiplier = Number.isFinite(multiplier) && multiplier >= 1 ? multiplier : 1
  return Math.ceil(multiplayerPollFloorBaseMs(roomStatus, participantCount, audience) * safeMultiplier)
}
