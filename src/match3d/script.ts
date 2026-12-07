import type { GoalEvent } from '../engine/season'
import type { PlayStyle } from '../engine/sim'

export interface PitchPoint {
  x: number // 0..100 (left goal at 2, right goal at 98)
  y: number // 0..64 (top touchline at 2, bottom at 62)
  /** Height above ground in meters (0 = rolling on grass, >0 = lofted pass / shot arc). */
  zHeight?: number
}

export interface PitchDot extends PitchPoint {
  id: string
  role: 'gk' | 'def' | 'mid' | 'att'
}

export interface MatchPitchScore {
  left: number
  right: number
  user: number
  opp: number
}

export interface MatchVisualTactics {
  formationId?: string
  style?: PlayStyle
}

export type MatchActionType =
  | 'kickoff'
  | 'dribble'
  | 'short-pass'
  | 'through-ball'
  | 'switch'
  | 'shot'
  | 'goal'
  | 'fulltime'

export interface MatchPitchFrame {
  minute: number
  ball: PitchPoint
  leftPlayers: PitchDot[]
  rightPlayers: PitchDot[]
  score: MatchPitchScore
  possession: 'left' | 'right'
  carrierId: string | null
  carrierSlotIndex: number | null
  presserId: string | null
  actionType: MatchActionType
  /** X coordinate (0..100) of the deepest outfield defender of the defending side (offside line). */
  offsideLineX: number
  phase: 'kickoff' | 'play' | 'attack-left' | 'attack-right' | 'goal-left' | 'goal-right' | 'fulltime'
  activeGoal?: {
    side: 'left' | 'right'
    scorer: string
    minute: number
  }
}

export interface MatchVisualScript {
  matchEnd: number
  home: boolean
  finalScore: MatchPitchScore
  scoreAt: (minute: number) => MatchPitchScore
  sampleFrame: (minute: number) => MatchPitchFrame
}

interface AnchorSlot {
  x: number
  y: number
  role: PitchDot['role']
}

/**
 * Tactical anchor shapes for the left-attacking team (normalized 0..100 x 0..64).
 * Right team mirrors these across (100 - x, 64 - y).
 */
const FORMATION_ANCHORS: Record<string, readonly AnchorSlot[]> = {
  '4-3-3': [
    { x: 6, y: 32, role: 'gk' },
    { x: 22, y: 11, role: 'def' },
    { x: 19, y: 24, role: 'def' },
    { x: 19, y: 40, role: 'def' },
    { x: 22, y: 53, role: 'def' },
    { x: 34, y: 32, role: 'mid' },
    { x: 42, y: 19, role: 'mid' },
    { x: 42, y: 45, role: 'mid' },
    { x: 58, y: 12, role: 'att' },
    { x: 62, y: 32, role: 'att' },
    { x: 58, y: 52, role: 'att' },
  ],
  '4-4-2': [
    { x: 6, y: 32, role: 'gk' },
    { x: 21, y: 11, role: 'def' },
    { x: 19, y: 24, role: 'def' },
    { x: 19, y: 40, role: 'def' },
    { x: 21, y: 53, role: 'def' },
    { x: 37, y: 12, role: 'mid' },
    { x: 36, y: 26, role: 'mid' },
    { x: 36, y: 38, role: 'mid' },
    { x: 37, y: 52, role: 'mid' },
    { x: 60, y: 23, role: 'att' },
    { x: 60, y: 41, role: 'att' },
  ],
  '4-2-3-1': [
    { x: 6, y: 32, role: 'gk' },
    { x: 21, y: 11, role: 'def' },
    { x: 19, y: 24, role: 'def' },
    { x: 19, y: 40, role: 'def' },
    { x: 21, y: 53, role: 'def' },
    { x: 33, y: 24, role: 'mid' },
    { x: 33, y: 40, role: 'mid' },
    { x: 49, y: 13, role: 'mid' },
    { x: 50, y: 32, role: 'mid' },
    { x: 49, y: 51, role: 'mid' },
    { x: 63, y: 32, role: 'att' },
  ],
  '3-5-2': [
    { x: 6, y: 32, role: 'gk' },
    { x: 19, y: 17, role: 'def' },
    { x: 18, y: 32, role: 'def' },
    { x: 19, y: 47, role: 'def' },
    { x: 38, y: 9, role: 'mid' },
    { x: 34, y: 24, role: 'mid' },
    { x: 34, y: 40, role: 'mid' },
    { x: 46, y: 32, role: 'mid' },
    { x: 38, y: 55, role: 'mid' },
    { x: 61, y: 23, role: 'att' },
    { x: 61, y: 41, role: 'att' },
  ],
  '4-2-4': [
    { x: 6, y: 32, role: 'gk' },
    { x: 21, y: 11, role: 'def' },
    { x: 19, y: 24, role: 'def' },
    { x: 19, y: 40, role: 'def' },
    { x: 21, y: 53, role: 'def' },
    { x: 36, y: 25, role: 'mid' },
    { x: 36, y: 39, role: 'mid' },
    { x: 58, y: 10, role: 'att' },
    { x: 62, y: 25, role: 'att' },
    { x: 62, y: 39, role: 'att' },
    { x: 58, y: 54, role: 'att' },
  ],
}

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value))

function hashUint(n: number): number {
  let x = n >>> 0
  x ^= x >>> 16
  x = Math.imul(x, 0x7feb352d) >>> 0
  x ^= x >>> 15
  x = Math.imul(x, 0x846ca68b) >>> 0
  x ^= x >>> 16
  return x >>> 0
}

function easeOutCubic(t: number): number {
  const u = 1 - clamp(t, 0, 1)
  return 1 - u * u * u
}

export function scoreFromGoalEvents(
  events: readonly GoalEvent[],
  minute: number,
  home: boolean,
): MatchPitchScore {
  let user = 0
  let opp = 0
  for (const event of events) {
    if (event.minute <= minute) {
      if (event.team === 'user') user += 1
      else opp += 1
    }
  }
  return home
    ? { left: user, right: opp, user, opp }
    : { left: opp, right: user, user, opp }
}

/**
 * Deterministic tactical match script derived from engine GoalEvents + manager tactics.
 * - Uses formation anchors & mentality block shifts (defensive/balanced/offensive).
 * - Replaces aimless ball chasing with structured passing chains, 1 active presser,
 *   off-ball width/depth runs, and angle-closing goalkeepers.
 * - Guarantees 100% score parity with the match engine at every minute.
 */
export function buildMatchVisualScript(
  events: readonly GoalEvent[],
  matchEnd: number,
  home: boolean,
  seed = 1,
  tactics: MatchVisualTactics = {},
): MatchVisualScript {
  const safeEnd = Math.max(90, Math.trunc(matchEnd))
  const sorted = events.slice().sort((a, b) => a.minute - b.minute)
  const scoreAt = (minute: number) => scoreFromGoalEvents(sorted, minute, home)
  const finalScore = scoreAt(safeEnd)

  const userAnchors = FORMATION_ANCHORS[tactics.formationId ?? '4-3-3'] ?? FORMATION_ANCHORS['4-3-3']
  const oppAnchors = FORMATION_ANCHORS['4-4-2']
  const leftAnchors = home ? userAnchors : oppAnchors
  const rightAnchors = home ? oppAnchors : userAnchors

  // Mentality shifts the tactical block height (+7m offensive, -7m defensive) and width.
  const styleBias = (style?: PlayStyle) =>
    style === 'offensive' ? 7 : style === 'defensive' ? -7 : 0
  const leftStyleBias = home ? styleBias(tactics.style) : 0
  const rightStyleBias = home ? 0 : styleBias(tactics.style)

  const goalSide = (event: GoalEvent): 'left' | 'right' => {
    if (event.team === 'user') return home ? 'left' : 'right'
    return home ? 'right' : 'left'
  }

  /** Computes zone-anchored team shape given ball position, possession, and mentality. */
  const buildTeamShape = (
    anchors: readonly AnchorSlot[],
    side: 'left' | 'right',
    ballX: number,
    ballY: number,
    hasPossession: boolean,
    mentalityBias: number,
    minute: number,
  ): PitchDot[] => {
    const dir = side === 'left' ? 1 : -1
    // Attacking team stretches upfield & wide; defending team compacts vertically & horizontally.
    const possessionShift = hasPossession ? 5 * dir : -5 * dir
    const mentalityShift = mentalityBias * dir
    const horizontalCompactness = hasPossession ? 1.06 : 0.84
    const ballProgress = (ballX - 50) * 0.44

    return anchors.map((slot, index) => {
      const baseX = side === 'left' ? slot.x : 100 - slot.x
      const baseY = side === 'left' ? slot.y : 64 - slot.y

      // Goalkeeper closes the shooting angle on the line between goal center and the ball.
      if (slot.role === 'gk') {
        const goalX = side === 'left' ? 3.5 : 96.5
        const advance = clamp(((ballX - goalX) * dir) / 45, 0, 1) * 5.5
        const gkX = goalX + dir * (2 + advance)
        const gkY = clamp(32 + (ballY - 32) * 0.24, 24, 40)
        return { id: `${side === 'left' ? 'L' : 'R'}${index}`, role: 'gk', x: gkX, y: gkY }
      }

      const mobility = slot.role === 'def' ? 0.58 : slot.role === 'mid' ? 0.85 : 1.0
      // Off-ball attacking runs: attackers push into channels when their side has possession.
      const depthRun = hasPossession && slot.role === 'att'
        ? Math.sin(minute * 1.1 + index * 1.7 + seed) * 4.5 * dir
        : 0
      const microAdjustX = Math.sin(minute * 0.65 + index * 1.3 + seed) * 1.6
      const microAdjustY = Math.cos(minute * 0.58 + index * 1.1 + seed) * 2.0

      const targetX = baseX + (ballProgress + possessionShift + mentalityShift) * mobility + depthRun + microAdjustX
      const compactY = 32 + (baseY - 32) * horizontalCompactness + (ballY - 32) * 0.24 + microAdjustY

      return {
        id: `${side === 'left' ? 'L' : 'R'}${index}`,
        role: slot.role,
        x: clamp(targetX, 6, 94),
        y: clamp(compactY, 5, 59),
      }
    })
  }

  /** Finds the single closest outfield defender to press the ball carrier (prevents swarming). */
  const pickPresserIndex = (defenders: readonly PitchDot[], ballX: number, ballY: number): number => {
    let bestIdx = 1
    let bestDistSq = Infinity
    for (let i = 1; i < defenders.length; i++) {
      const dx = defenders[i].x - ballX
      const dy = defenders[i].y - ballY
      const d2 = dx * dx + dy * dy
      if (d2 < bestDistSq) {
        bestDistSq = d2
        bestIdx = i
      }
    }
    return bestIdx
  }

  const sampleFrame = (rawMinute: number): MatchPitchFrame => {
    const minute = clamp(rawMinute, 0, safeEnd)
    const score = scoreAt(minute)

    const exactGoal = sorted.find((event) => minute >= event.minute && minute < event.minute + 1.5)
    const buildupGoal = !exactGoal
      ? sorted.find((event) => event.minute > minute && event.minute - minute <= 3.5)
      : undefined

    // Determine tactical possession & passing step.
    // A 2.5-minute step lets each pass unfold smoothly across multiple broadcast ticks
    // instead of teleporting every minute; a 7.5-minute block gives realistic 3-pass spells.
    const stepDuration = 2.5
    const stepIndex = Math.floor(minute / stepDuration)
    const stepT = (minute - stepIndex * stepDuration) / stepDuration
    const possessionBlock = Math.floor(minute / 7.5)
    const defaultPossession: 'left' | 'right' =
      (hashUint(seed ^ (possessionBlock * 2654435761)) & 1) === 0 ? 'left' : 'right'

    const possession: 'left' | 'right' = exactGoal
      ? goalSide(exactGoal)
      : buildupGoal
        ? goalSide(buildupGoal)
        : defaultPossession

    // Preliminary ball zone so both teams orient their tactical blocks realistically.
    let approxBallX = 50
    let approxBallY = 32
    if (exactGoal) {
      approxBallX = possession === 'left' ? 97.5 : 2.5
      approxBallY = 32
    } else if (buildupGoal) {
      const p = clamp(1 - (buildupGoal.minute - minute) / 3.5, 0, 1)
      approxBallX = possession === 'left' ? 66 + p * 26 : 34 - p * 26
      approxBallY = 32 + Math.sin(buildupGoal.minute * 1.9 + seed) * (14 * (1 - p * 0.65))
    } else if (minute > 0 && minute < safeEnd) {
      const h = hashUint(seed ^ (stepIndex * 1597334677))
      const progress = ((h % 100) / 100)
      approxBallX = possession === 'left'
        ? clamp(28 + progress * 56 + leftStyleBias * 0.6, 14, 88)
        : clamp(72 - progress * 56 - rightStyleBias * 0.6, 12, 86)
      approxBallY = clamp(10 + (((h >>> 8) % 100) / 100) * 44, 8, 56)
    }

    const leftPlayers = buildTeamShape(
      leftAnchors, 'left', approxBallX, approxBallY, possession === 'left', leftStyleBias, minute,
    )
    const rightPlayers = buildTeamShape(
      rightAnchors, 'right', approxBallX, approxBallY, possession === 'right', rightStyleBias, minute,
    )

    let ballX = 50
    let ballY = 32
    let ballHeight = 0
    let carrierId: string | null = null
    let carrierSlotIndex: number | null = null
    let presserId: string | null = null
    let actionType: MatchActionType = minute <= 0 ? 'kickoff' : minute >= safeEnd ? 'fulltime' : 'dribble'
    let phase: MatchPitchFrame['phase'] = minute <= 0 ? 'kickoff' : minute >= safeEnd ? 'fulltime' : 'play'
    let activeGoal: MatchPitchFrame['activeGoal']

    const attackingTeam = possession === 'left' ? leftPlayers : rightPlayers
    const defendingTeam = possession === 'left' ? rightPlayers : leftPlayers

    if (exactGoal) {
      const side = goalSide(exactGoal)
      const striker = attackingTeam[9]
      // Keep the scorer inside the penalty box celebrating right after finishing
      striker.x = exactGoal.penalty
        ? (side === 'left' ? 87.5 : 12.5)
        : (side === 'left' ? 89 : 11)
      striker.y = exactGoal.penalty ? 32 : 32 + Math.sin(exactGoal.minute * 1.3 + seed) * 4.5
      // Inside the goal net (goal lines are at x=2 and x=98; net extends to 0.5 and 99.5)
      const targetNetX = side === 'left' ? 99.2 : 0.8
      const targetNetY = 32 + Math.sin(exactGoal.minute * 1.7 + seed) * 2.1
      ballX = targetNetX
      ballY = targetNetY
      ballHeight = 0.75
      carrierId = striker.id
      carrierSlotIndex = 9
      actionType = 'goal'
      phase = side === 'left' ? 'goal-left' : 'goal-right'
      activeGoal = { side, scorer: exactGoal.scorer, minute: exactGoal.minute }
    } else if (buildupGoal) {
      // Realistic 3-stage goal buildup so finishes come from inside the box (penalties from the spot,
      // ~3% rare long-range shots from outside the box, never random midfield goals).
      const side = goalSide(buildupGoal)
      const remaining = buildupGoal.minute - minute
      const creator = attackingTeam[7]
      const striker = attackingTeam[9]
      const rareLongShot = !buildupGoal.penalty && (hashUint(seed ^ (buildupGoal.minute * 7919)) % 100) < 3
      const shotX = buildupGoal.penalty
        ? (side === 'left' ? 87.5 : 12.5)
        : rareLongShot
          ? (side === 'left' ? 77 : 23)
          : (side === 'left' ? 88.5 : 11.5)
      const shotY = buildupGoal.penalty ? 32 : 32 + Math.sin(buildupGoal.minute * 1.3 + seed) * 5.2

      creator.x = side === 'left' ? 75 : 25
      creator.y = clamp(shotY + (shotY > 32 ? -10 : 10), 10, 54)
      striker.x = shotX
      striker.y = shotY

      if (buildupGoal.penalty) {
        // Penalty setup on the spot -> strike into the corner
        if (remaining > 0.8) {
          ballX = shotX
          ballY = 32
          ballHeight = 0
          carrierId = striker.id
          carrierSlotIndex = 9
          actionType = 'dribble'
        } else {
          const shotT = easeOutCubic(1 - remaining / 0.8)
          const netX = side === 'left' ? 99.2 : 0.8
          const netY = 32 + Math.sin(buildupGoal.minute * 1.7 + seed) * 2.1
          ballX = shotX + (netX - shotX) * shotT
          ballY = 32 + (netY - 32) * shotT
          ballHeight = Math.sin(shotT * Math.PI) * 0.8 + 0.35 * shotT
          carrierId = striker.id
          carrierSlotIndex = 9
          actionType = 'shot'
        }
      } else if (remaining > 1.8) {
        // Stage 1: creator drives into the final third and slips a pass into the box
        const passT = easeOutCubic(clamp((3.5 - remaining) / 1.7, 0, 1))
        ballX = creator.x + (striker.x - creator.x) * passT
        ballY = creator.y + (striker.y - creator.y) * passT
        ballHeight = Math.sin(passT * Math.PI) * 0.65
        carrierId = passT > 0.72 ? striker.id : creator.id
        carrierSlotIndex = passT > 0.72 ? 9 : 7
        actionType = 'through-ball'
      } else if (remaining > 0.85) {
        // Stage 2: striker controls the ball inside the penalty box before shooting
        const leadDir = side === 'left' ? 1 : -1
        ballX = clamp(striker.x + leadDir * 1.2, 4, 96)
        ballY = striker.y
        ballHeight = 0
        carrierId = striker.id
        carrierSlotIndex = 9
        actionType = 'dribble'
      } else {
        // Stage 3: close-range finish from inside the box into the corner of the net
        const shotT = easeOutCubic(clamp(1 - remaining / 0.85, 0, 1))
        const netX = side === 'left' ? 99.2 : 0.8
        const netY = 32 + Math.sin(buildupGoal.minute * 1.7 + seed) * 2.1
        ballX = striker.x + (netX - striker.x) * shotT
        ballY = striker.y + (netY - striker.y) * shotT
        ballHeight = Math.sin(shotT * Math.PI) * (rareLongShot ? 1.5 : 0.75) + 0.3 * shotT
        carrierId = striker.id
        carrierSlotIndex = 9
        actionType = 'shot'
      }
      phase = side === 'left' ? 'attack-left' : 'attack-right'
    } else if (minute > 0 && minute < safeEnd) {
      // Pass-and-move possession chain favoring nearby teammates for natural football tempo.
      const fromIdx = 1 + (hashUint(seed ^ (stepIndex * 374761393)) % 10)
      const passer = attackingTeam[fromIdx]
      const nearby = attackingTeam
        .map((dot, idx) => ({ idx, dist: Math.hypot(dot.x - passer.x, dot.y - passer.y) }))
        .filter((entry) => entry.idx > 0 && entry.idx !== fromIdx)
        .sort((a, b) => a.dist - b.dist)
        .slice(0, 4)
      const pickSlot = hashUint(seed ^ ((stepIndex + 1) * 374761393)) % nearby.length
      const toIdx = nearby[pickSlot].idx
      const receiver = attackingTeam[toIdx]

      if (stepT < 0.35) {
        // Carrier dribbles slightly with the ball at their feet.
        const dribbleT = stepT / 0.35
        const leadDir = possession === 'left' ? 1 : -1
        ballX = clamp(passer.x + leadDir * (1.0 + dribbleT * 1.3), 4, 96)
        ballY = passer.y
        ballHeight = 0
        carrierId = passer.id
        carrierSlotIndex = fromIdx
        actionType = 'dribble'
      } else {
        // Ball travels smoothly from passer to receiver with parabolic loft on longer passes.
        const passT = easeOutCubic((stepT - 0.35) / 0.65)
        const dist = Math.hypot(receiver.x - passer.x, receiver.y - passer.y)
        const maxArc = dist > 26 ? Math.min(2.6, dist * 0.07) : 0.2
        ballX = passer.x + (receiver.x - passer.x) * passT
        ballY = passer.y + (receiver.y - passer.y) * passT
        ballHeight = Math.sin(passT * Math.PI) * maxArc
        carrierId = passT > 0.78 ? receiver.id : passer.id
        carrierSlotIndex = passT > 0.78 ? toIdx : fromIdx
        actionType = dist > 28 ? 'switch' : Math.abs(receiver.x - passer.x) > 15 ? 'through-ball' : 'short-pass'
      }

      if (ballX > 66) phase = 'attack-left'
      else if (ballX < 34) phase = 'attack-right'
    }

    // Only 1 closest defender steps out to press the ball; teammates hold their zonal shape.
    if (minute > 0 && minute < safeEnd && !exactGoal) {
      const pIdx = pickPresserIndex(defendingTeam, ballX, ballY)
      const presser = defendingTeam[pIdx]
      presser.x = clamp(presser.x + (ballX - presser.x) * 0.55, 6, 94)
      presser.y = clamp(presser.y + (ballY - presser.y) * 0.55, 5, 59)
      presserId = presser.id
    }

    // Deepest outfield defender of the defending side defines the offside line
    const defendingOutfield = defendingTeam.slice(1)
    const offsideLineX = possession === 'left'
      ? Math.max(...defendingOutfield.map((d) => d.x))
      : Math.min(...defendingOutfield.map((d) => d.x))

    return {
      minute,
      ball: { x: clamp(ballX, 0.6, 99.4), y: clamp(ballY, 3, 61), zHeight: ballHeight },
      leftPlayers,
      rightPlayers,
      score,
      possession,
      carrierId,
      carrierSlotIndex,
      presserId,
      actionType,
      offsideLineX,
      phase,
      ...(activeGoal ? { activeGoal } : {}),
    }
  }

  return {
    matchEnd: safeEnd,
    home,
    finalScore,
    scoreAt,
    sampleFrame,
  }
}
