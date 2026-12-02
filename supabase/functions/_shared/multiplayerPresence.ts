export interface MultiplayerHeartbeatPresenceTiming {
  presenceTimeoutMs: number
  lobbyReadyPresenceMs: number
  idleEvictionMs: number
}

export function multiplayerHeartbeatLastSeenAt(
  nowMs: number,
  idle: boolean,
  idleForMs: number,
  timing: MultiplayerHeartbeatPresenceTiming,
): string {
  const elapsed = !idle
    ? 0
    : idleForMs >= timing.idleEvictionMs
      ? timing.presenceTimeoutMs + 1000
      : timing.lobbyReadyPresenceMs + 1000
  return new Date(nowMs - elapsed).toISOString()
}
