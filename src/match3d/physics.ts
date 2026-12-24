import { PITCH_LENGTH_M, PITCH_WIDTH_M } from './support'

export const FIXED_DT = 1 / 60
export const BALL_RADIUS = 0.25 // proportional football radius (~50cm visual diameter for TV clarity)
const GRAVITY = 9.81
const BOUNCE_RESTITUTION = 0.56
const GRASS_DECEL = 6.2 // m/s^2 rolling deceleration on mowed wet turf
const AIR_DRAG = 0.12 // 1/s aerodynamic drag
const MAGNUS_FACTOR = 0.26
const GOAL_HALF_WIDTH = 3.66
const GOAL_HEIGHT = 2.62

export interface BallPhysicsState {
  x: number
  y: number
  z: number
  vx: number
  vy: number
  vz: number
  /** Lateral curve spin applied to crosses, switches, and curling shots. */
  spin: number
}

export function createBallPhysics(x = 0, z = 0): BallPhysicsState {
  return { x, y: BALL_RADIUS, z, vx: 0, vy: 0, vz: 0, spin: 0 }
}

/**
 * Launches a crisp, flat ground pass that rolls along the grass (y = BALL_RADIUS, vy = 0)
 * and decelerates naturally under grass friction so it arrives at (targetX, targetZ)
 * with controllable pace (~arrivalSpeed m/s).
 */
export function launchGroundPass(
  ball: BallPhysicsState,
  targetX: number,
  targetZ: number,
  arrivalSpeed = 13.5,
): number {
  const dx = targetX - ball.x
  const dz = targetZ - ball.z
  const dist = Math.hypot(dx, dz)
  if (dist < 0.2) {
    ball.vx = 0
    ball.vy = 0
    ball.vz = 0
    ball.spin = 0
    return 0.15
  }
  // Kinematics under constant turf deceleration a = -GRASS_DECEL:
  // v0^2 = v_end^2 + 2 * a * dist
  const vEnd = Math.max(4.5, Math.min(19, arrivalSpeed))
  const v0 = Math.min(36, Math.sqrt(vEnd * vEnd + 2 * GRASS_DECEL * dist))
  const avgSpeed = 0.5 * (v0 + vEnd)
  const duration = Math.max(0.2, dist / avgSpeed)

  ball.y = BALL_RADIUS
  ball.vy = 0
  ball.vx = (dx / dist) * v0
  ball.vz = (dz / dist) * v0
  ball.spin = 0
  return duration
}

/**
 * Computes exact ballistic initial velocity so an aerial ball (cross, long switch,
 * chip, driven/curling shot, or header) arrives at (targetX, targetY, targetZ)
 * in `flightTime` seconds without artificial vertical snapping.
 */
export function launchBallToTarget(
  ball: BallPhysicsState,
  targetX: number,
  targetY: number,
  targetZ: number,
  flightTime: number,
  loftHeight = 0,
  spin = 0,
): void {
  const t = Math.max(0.2, flightTime)
  const dx = targetX - ball.x
  const dz = targetZ - ball.z
  const clampedTargetY = Math.max(BALL_RADIUS, targetY)
  const dy = clampedTargetY - ball.y

  // If loftHeight is tiny and target is on the ground, use a crisp driven ground/low pass
  if (loftHeight <= 0.12 && clampedTargetY <= BALL_RADIUS + 0.08) {
    launchGroundPass(ball, targetX, targetZ, Math.max(5, Math.hypot(dx, dz) / t * 0.65))
    return
  }

  // Compensate horizontal velocity slightly for air drag over flightTime
  const dragComp = 1 + 0.5 * AIR_DRAG * t
  // Compensate initial heading slightly opposite to Magnus spin so the ball curves INTO the target!
  const rawVx = (dx / t) * dragComp
  const rawVz = (dz / t) * dragComp
  const curveAngle = -spin * MAGNUS_FACTOR * t * 0.48
  const cosA = Math.cos(curveAngle)
  const sinA = Math.sin(curveAngle)

  ball.vx = rawVx * cosA - rawVz * sinA
  ball.vz = rawVx * sinA + rawVz * cosA
  // Exact vertical velocity so y(t) == clampedTargetY under constant gravity
  ball.vy = (dy + 0.5 * GRAVITY * t * t) / t
  ball.spin = spin
}

/**
 * Brings a dead ball to (x, z) in `timeLeft` seconds, starting from the pace it has and arriving
 * at rest, while it falls to the grass.
 */
export function returnDeadBall(ball: BallPhysicsState, x: number, z: number, timeLeft: number, dt = FIXED_DT): void {
  const s = timeLeft > dt ? dt / timeLeft : 1
  const pull = s * s * (3 - 2 * s)
  const carry = Math.max(timeLeft, 0) * s * (1 - s) * (1 - s)
  const pullSpeed = timeLeft > dt ? (6 * s * (1 - s)) / timeLeft : 0
  const carrySpeed = (1 - s) * (1 - 3 * s)
  const dx = x - ball.x
  const dz = z - ball.z
  const fromX = ball.x
  const fromZ = ball.z
  ball.x += dx * pull + ball.vx * carry
  ball.z += dz * pull + ball.vz * carry
  ball.vx = dx * pullSpeed + ball.vx * carrySpeed
  ball.vz = dz * pullSpeed + ball.vz * carrySpeed
  ball.vy -= GRAVITY * dt
  ball.y += ball.vy * dt
  if (ball.y <= BALL_RADIUS) {
    ball.y = BALL_RADIUS
    ball.vy = 0
  }
  stopAtSideNet(ball, fromX, fromZ)
  containBall(ball, true)
}

/** Keeps a ball that would cross a side net in this step on the side it came from. */
function stopAtSideNet(ball: BallPhysicsState, fromX: number, fromZ: number): void {
  const wasInside = Math.abs(fromZ) <= GOAL_HALF_WIDTH
  if (wasInside === Math.abs(ball.z) <= GOAL_HALF_WIDTH || ball.y > GOAL_HEIGHT) return
  const netZ = Math.sign(wasInside ? ball.z : fromZ) * GOAL_HALF_WIDTH
  const crossingX = fromX + ((ball.x - fromX) * (netZ - fromZ)) / (ball.z - fromZ)
  if (Math.abs(crossingX) <= PITCH_LENGTH_M / 2) return
  ball.z = wasInside ? netZ : netZ + Math.sign(netZ) * BALL_RADIUS
  ball.vz = 0
}

/**
 * Advances 3D ball physics by one fixed timestep `dt` (1/60s).
 * When `allowGoal` is false (any non-goal play), the ball is physically prevented
 * from entering the goal mouth so the 3D view never shows a phantom goal.
 */
export function stepBallPhysics(ball: BallPhysicsState, dt = FIXED_DT, allowGoal = true): void {
  const airborne = ball.y > BALL_RADIUS + 0.015 || ball.vy > 0.05

  if (airborne) {
    // Magnus lateral curve perpendicular to horizontal velocity
    if (Math.abs(ball.spin) > 0.01) {
      const ax = -ball.vz * ball.spin * MAGNUS_FACTOR
      const az = ball.vx * ball.spin * MAGNUS_FACTOR
      ball.vx += ax * dt
      ball.vz += az * dt
    }
    // Gravity & aerodynamic drag
    ball.vy -= GRAVITY * dt
    const airKeep = Math.max(0, 1 - AIR_DRAG * dt)
    ball.vx *= airKeep
    ball.vz *= airKeep

    ball.x += ball.vx * dt
    ball.y += ball.vy * dt
    ball.z += ball.vz * dt

    if (ball.y <= BALL_RADIUS) {
      ball.y = BALL_RADIUS
      if (ball.vy < -1.35) {
        ball.vy = -ball.vy * BOUNCE_RESTITUTION
        ball.vx *= 0.88
        ball.vz *= 0.88
      } else {
        ball.vy = 0
      }
      ball.spin *= 0.7
    }
  } else {
    // Crisp rolling on grass with realistic constant deceleration
    ball.y = BALL_RADIUS
    ball.vy = 0
    const speed = Math.hypot(ball.vx, ball.vz)
    if (speed > 0.001) {
      const nextSpeed = Math.max(0, speed - GRASS_DECEL * dt)
      const ratio = nextSpeed / speed
      ball.vx *= ratio
      ball.vz *= ratio
      ball.x += ball.vx * dt
      ball.z += ball.vz * dt
    } else {
      ball.vx = 0
      ball.vz = 0
    }
  }

  containBall(ball, allowGoal)
}

/** Goal net, crossbar and post containment, and the perimeter of the pitch. */
function containBall(ball: BallPhysicsState, allowGoal: boolean): void {
  const halfL = PITCH_LENGTH_M / 2
  const halfW = PITCH_WIDTH_M / 2
  const inGoalMouth = Math.abs(ball.z) <= GOAL_HALF_WIDTH && ball.y <= GOAL_HEIGHT
  const netBackX = halfL + 2.15

  if (allowGoal && inGoalMouth && Math.abs(ball.x) > halfL) {
    // Inside the goal net: absorb energy rapidly like nylon netting and drop to the turf
    ball.vx *= 0.82
    ball.vz *= 0.82
    if (Math.abs(ball.x) > netBackX) {
      ball.x = Math.sign(ball.x) * netBackX
      ball.vx = -ball.vx * 0.12
    }
    if (Math.abs(ball.z) > 3.55) {
      ball.z = Math.sign(ball.z) * 3.55
      ball.vz = -ball.vz * 0.15
    }
  } else if (!allowGoal && inGoalMouth && Math.abs(ball.x) > halfL - 0.55) {
    // Non-goal shot/pass near the goal mouth: parried back out by keeper / off the post
    ball.x = Math.sign(ball.x) * (halfL - 0.55)
    ball.vx = -ball.vx * 0.45
    ball.vz += (ball.z >= 0 ? 1 : -1) * 3.2
  } else {
    if (Math.abs(ball.x) > halfL + 2.5) {
      ball.x = Math.sign(ball.x) * (halfL + 2.5)
      ball.vx *= -0.25
    }
    if (Math.abs(ball.z) > halfW + 1.8) {
      ball.z = Math.sign(ball.z) * (halfW + 1.8)
      ball.vz *= -0.25
    }
  }
}
