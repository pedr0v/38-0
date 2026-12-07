export interface WorldPoint {
  x: number // -52.5 .. +52.5 (pitch length 105m)
  y: number // height above pitch
  z: number // -34 .. +34 (pitch width 68m)
}

export interface BroadcastCameraPose {
  position: WorldPoint
  lookAt: WorldPoint
}

export const PITCH_LENGTH_M = 105
export const PITCH_WIDTH_M = 68
export const PENALTY_ARC_ANGLE = Math.acos((16.5 - 11) / 9.15)

/**
 * Maps normalized 2D pitch coordinates (x: 0..100, y: 0..64) into Three.js world meters.
 */
export function pitchToWorld(x: number, y: number, height = 0): WorldPoint {
  return pitchToWorldInto(x, y, height, { x: 0, y: 0, z: 0 })
}

/**
 * Maps normalized 2D pitch coordinates into Three.js world meters.
 * In the 2D pitch, goal lines sit at x=2 and x=98 (span 96) and touchlines at y=2 and y=62 (span 60),
 * so values outside [2, 98] (e.g. x=0.8 or x=99.2) land cleanly inside the 3D goal nets.
 */
export function pitchToWorldInto(x: number, y: number, height: number, out: WorldPoint): WorldPoint {
  const nx = (x - 50) / 48
  const nz = (y - 32) / 30
  out.x = nx * (PITCH_LENGTH_M / 2)
  out.y = height
  out.z = nz * (PITCH_WIDTH_M / 2)
  return out
}

/**
 * Computes a TV broadcast sideline camera pose with a central dead-zone so minor
 * lateral passes do not cause camera jitter, zooming in gently on goals.
 */
export function broadcastCameraTarget(ball: WorldPoint, isGoal: boolean): BroadcastCameraPose {
  const deadZoneX = Math.abs(ball.x) < 4 ? 0 : ball.x - Math.sign(ball.x) * 4
  const clampedX = Math.max(-34, Math.min(34, deadZoneX * 0.64))
  const clampedZ = Math.max(-14, Math.min(14, ball.z * 0.32))
  const zoom = isGoal ? 0.78 : 1
  return {
    position: {
      x: clampedX,
      y: 34 * zoom,
      z: (48 + clampedZ * 0.32) * zoom,
    },
    lookAt: {
      x: ball.x * 0.78,
      y: 0.8,
      z: ball.z * 0.52,
    },
  }
}

/**
 * Safely detects WebGL support so low-end or headless devices fall back cleanly to 2D.
 */
export function isWebGLAvailable(): boolean {
  if (typeof window === 'undefined' || typeof document === 'undefined') return false
  try {
    const canvas = document.createElement('canvas')
    const gl = canvas.getContext('webgl2') || canvas.getContext('webgl')
    if (!gl) return false
    const ext = gl.getExtension('WEBGL_lose_context')
    ext?.loseContext()
    return true
  } catch {
    return false
  }
}
