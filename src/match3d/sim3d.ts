import type { MatchIncident } from '../engine/roster'
import type { GoalEvent } from '../engine/season'
import type { PlayStyle } from '../engine/sim'
import {
  BALL_RADIUS,
  createBallPhysics,
  FIXED_DT,
  launchBallToTarget,
  launchGroundPass,
  returnDeadBall,
  stepBallPhysics,
  type BallPhysicsState,
} from './physics'
import { PITCH_LENGTH_M, PITCH_WIDTH_M } from './support'

export type Sim3DAction =
  | 'kickoff'
  | 'dribble'
  | 'short-pass'
  | 'through-ball'
  | 'switch'
  | 'cross'
  | 'header'
  | 'shot'
  | 'save'
  | 'interception'
  | 'offside'
  | 'foul'
  | 'free-kick'
  | 'penalty'
  | 'goal'
  | 'halftime'
  | 'fulltime'

export type BallStateKind = 'carried' | 'in-flight' | 'in-net' | 'kickoff-setup' | 'dead-ball'

export interface Sim3DPlayer {
  id: string
  side: 'left' | 'right'
  slotIndex: number
  role: 'gk' | 'def' | 'mid' | 'att'
  x: number
  z: number
  vx: number
  vz: number
  facing: number
  kickTimer: number
  jumpTimer: number
  diveDir: number
  diveTimer: number
  tackleTimer: number
  fallenTimer: number
  tackleCooldown: number // >0 prevents instant re-tackling ping-pong after losing the ball
  celebrating: boolean
}

export interface Sim3DGoal {
  event: GoalEvent
  index: number
  ready: boolean
}

export interface Sim3DFoul {
  incident: MatchIncident
  index: number
  team: 'user' | 'opp'
  playerName: string
  slotIndex: number | null
  card: 'yellow' | 'red'
  ready: boolean
}

export interface Sim3DPenalty {
  incident: MatchIncident
  index: number
  kind: 'call' | 'missed'
  team: 'user' | 'opp'
  takerName: string
  ready: boolean
}

interface QueuedGoal {
  key: string
  side: 'left' | 'right'
  event: GoalEvent
  index: number
  ready: boolean
}

export interface QueuedFoul {
  key: string
  side: 'left' | 'right'
  foulerIndex: number
  foul: Sim3DFoul
}

export interface QueuedPenalty {
  key: string
  side: 'left' | 'right'
  penalty: Sim3DPenalty
}

export interface ActiveSim3DFoul {
  key: string
  side: 'left' | 'right'
  foulerIndex: number
  victimIndex: number
  incident?: MatchIncident
  index: number
  playerName: string
  card: 'yellow' | 'red' | 'none'
  alreadyCalled?: boolean
  booking?: Sim3DFoul
  penaltyCall?: Sim3DPenalty
  penaltyGoalSide?: 'left' | 'right'
  penaltyTakerIndex?: number
  isPenalty?: boolean
  cardShown: boolean
  x: number
  z: number
}

export interface ActiveSim3DOffside {
  side: 'left' | 'right'
  playerIndex: number
  slotIndex: number
  x: number
  z: number
  lineX: number
}

interface PendingOffside {
  side: 'left' | 'right'
  playerIndex: number
  x: number
  z: number
  lineX: number
  triggerIn: number
}

export interface Sim3DState {
  ball: BallPhysicsState
  ballState: BallStateKind
  players: Sim3DPlayer[] // 0..10 = left, 11..21 = right
  possession: 'left' | 'right'
  passerIndex: number
  carrierIndex: number
  targetPlayerIndex: number | null
  interceptorIndex: number | null // 1 defender reading & cutting toward an in-flight pass lane
  interceptPointX: number
  interceptPointZ: number
  passDestX: number
  passDestZ: number
  presserIndex: number | null
  action: Sim3DAction
  holdTimer: number
  flightTimer: number
  celebrationTimer: number
  kickoffTimer: number
  foulTimer: number
  foulWaitTimer: number
  offsideTimer: number
  offsideCooldown: number
  openFoulCooldown: number
  penaltyWaitTimer: number
  simTime: number
  dribblePhase: number
  shotWillScore: boolean
  isFreeKickGoal: boolean
  pendingHeader: boolean
  pendingOffside: PendingOffside | null
  activeOffside: ActiveSim3DOffside | null
  queuedGoal: QueuedGoal | null
  completedGoalKey: string | null
  activeGoal: QueuedGoal | null
  freeKickGoalSeedKey: string | null
  penaltyFoulTriggeredForKey: string | null
  penaltyStagedSide: 'left' | 'right' | null
  owedPenaltyMinute: Record<'left' | 'right', number | null> // when the kick still to be taken was called
  penaltyTakerName: string // the taker of the event, from the staged kick until the shot ends
  queuedFoul: QueuedFoul | null
  completedFoulKey: string | null
  activeFoul: ActiveSim3DFoul | null
  queuedPenalty: QueuedPenalty | null
  completedPenaltyKey: string | null
  pendingPenaltyMiss: Sim3DPenalty | null
  lastSaveTimer: number // how long the whistle still waits on the save of a penalty
  offsideLineX: number
  rngState: number
  home: boolean
  userPlayerNames?: readonly (string | undefined)[] // by formation slot
  leftFormation: string
  rightFormation: string
  leftStyleBias: number
  rightStyleBias: number
}

interface AnchorSlot {
  x: number
  z: number
  role: 'gk' | 'def' | 'mid' | 'att'
}

const toWorldAnchor = (nx: number, ny: number, role: AnchorSlot['role']): AnchorSlot => ({
  x: ((nx - 50) / 48) * (PITCH_LENGTH_M / 2),
  z: ((ny - 32) / 30) * (PITCH_WIDTH_M / 2),
  role,
})

const FORMATIONS_WORLD: Record<string, readonly AnchorSlot[]> = {
  '4-3-3': [
    toWorldAnchor(6, 32, 'gk'),
    toWorldAnchor(22, 9, 'def'), toWorldAnchor(19, 24, 'def'), toWorldAnchor(19, 40, 'def'), toWorldAnchor(22, 55, 'def'),
    toWorldAnchor(34, 32, 'mid'), toWorldAnchor(42, 18, 'mid'), toWorldAnchor(42, 46, 'mid'),
    toWorldAnchor(58, 9, 'att'), toWorldAnchor(62, 32, 'att'), toWorldAnchor(58, 55, 'att'),
  ],
  '4-4-2': [
    toWorldAnchor(6, 32, 'gk'),
    toWorldAnchor(21, 9, 'def'), toWorldAnchor(19, 24, 'def'), toWorldAnchor(19, 40, 'def'), toWorldAnchor(21, 55, 'def'),
    toWorldAnchor(37, 10, 'mid'), toWorldAnchor(36, 26, 'mid'), toWorldAnchor(36, 38, 'mid'), toWorldAnchor(37, 54, 'mid'),
    toWorldAnchor(60, 22, 'att'), toWorldAnchor(60, 42, 'att'),
  ],
  '4-2-3-1': [
    toWorldAnchor(6, 32, 'gk'),
    toWorldAnchor(21, 9, 'def'), toWorldAnchor(19, 24, 'def'), toWorldAnchor(19, 40, 'def'), toWorldAnchor(21, 55, 'def'),
    toWorldAnchor(33, 24, 'mid'), toWorldAnchor(33, 40, 'mid'),
    toWorldAnchor(49, 11, 'mid'), toWorldAnchor(50, 32, 'mid'), toWorldAnchor(49, 53, 'mid'),
    toWorldAnchor(63, 32, 'att'),
  ],
  '3-5-2': [
    toWorldAnchor(6, 32, 'gk'),
    toWorldAnchor(19, 17, 'def'), toWorldAnchor(18, 32, 'def'), toWorldAnchor(19, 47, 'def'),
    toWorldAnchor(38, 8, 'mid'), toWorldAnchor(34, 24, 'mid'), toWorldAnchor(34, 40, 'mid'), toWorldAnchor(46, 32, 'mid'), toWorldAnchor(38, 56, 'mid'),
    toWorldAnchor(61, 22, 'att'), toWorldAnchor(61, 42, 'att'),
  ],
  '4-2-4': [
    toWorldAnchor(6, 32, 'gk'),
    toWorldAnchor(21, 9, 'def'), toWorldAnchor(19, 24, 'def'), toWorldAnchor(19, 40, 'def'), toWorldAnchor(21, 55, 'def'),
    toWorldAnchor(36, 25, 'mid'), toWorldAnchor(36, 39, 'mid'),
    toWorldAnchor(58, 9, 'att'), toWorldAnchor(62, 24, 'att'), toWorldAnchor(62, 40, 'att'), toWorldAnchor(58, 55, 'att'),
  ],
}

const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v))

function nextRand(state: Sim3DState): number {
  let x = (state.rngState + 0x6d2b79f5) | 0
  state.rngState = x
  x = Math.imul(x ^ (x >>> 15), 1 | x)
  x ^= x + Math.imul(x ^ (x >>> 7), 61 | x)
  return ((x ^ (x >>> 14)) >>> 0) / 4294967296
}

function teamAnchors(formationId: string): readonly AnchorSlot[] {
  return FORMATIONS_WORLD[formationId] ?? FORMATIONS_WORLD['4-3-3']
}

function eventSide(event: GoalEvent, home: boolean): 'left' | 'right' {
  if (event.team === 'user') return home ? 'left' : 'right'
  return home ? 'right' : 'left'
}

function foulTeamSide(team: 'user' | 'opp', home: boolean): 'left' | 'right' {
  if (team === 'user') return home ? 'left' : 'right'
  return home ? 'right' : 'left'
}

function teamRange(side: 'left' | 'right'): [number, number] {
  return side === 'left' ? [0, 11] : [11, 22]
}

function kickoffTargetPos(slot: AnchorSlot, side: 'left' | 'right', slotIndex: number, kickOffSide: 'left' | 'right'): { x: number; z: number } {
  const isLeft = side === 'left'
  if (slot.role === 'gk') {
    return { x: isLeft ? -PITCH_LENGTH_M / 2 + 2.5 : PITCH_LENGTH_M / 2 - 2.5, z: 0 }
  }
  if (side === kickOffSide && slotIndex === 9) {
    return { x: isLeft ? -0.6 : 0.6, z: -0.4 }
  }
  if (side === kickOffSide && slotIndex === 7) {
    return { x: isLeft ? -1.8 : 1.8, z: 2.2 }
  }
  let ownHalfX = isLeft
    ? clamp(slot.x * 0.52 - 8, -42, -3.5)
    : clamp(-slot.x * 0.52 + 8, 3.5, 42)
  const z = isLeft ? slot.z * 0.88 : -slot.z * 0.88
  // Keep defending team strictly outside the 9.15m center circle on kickoff.
  if (side !== kickOffSide && Math.hypot(ownHalfX, z) < 9.6) {
    const circleEdge = Math.sqrt(Math.max(16, 9.6 * 9.6 - z * z))
    ownHalfX = isLeft ? -Math.max(Math.abs(ownHalfX), circleEdge) : Math.max(Math.abs(ownHalfX), circleEdge)
  }
  return { x: ownHalfX, z }
}

function resetPlayersToKickoff(state: Sim3DState, kickOffSide: 'left' | 'right'): void {
  const leftAnchors = teamAnchors(state.leftFormation)
  const rightAnchors = teamAnchors(state.rightFormation)
  for (let i = 0; i < state.players.length; i += 1) {
    const p = state.players[i]
    const anchor = p.side === 'left' ? leftAnchors[p.slotIndex] : rightAnchors[p.slotIndex]
    const kp = kickoffTargetPos(anchor, p.side, p.slotIndex, kickOffSide)
    p.x = kp.x
    p.z = kp.z
    p.vx = 0
    p.vz = 0
    p.facing = p.side === 'left' ? Math.PI / 2 : -Math.PI / 2
    p.kickTimer = 0
    p.jumpTimer = 0
    p.diveDir = 0
    p.diveTimer = 0
    p.tackleTimer = 0
    p.fallenTimer = 0
    p.tackleCooldown = 0
    p.celebrating = false
  }
}

export function createSim3DState(
  home: boolean,
  seed: number,
  formationId = '4-3-3',
  style: PlayStyle = 'balanced',
  kickoffSide: 'left' | 'right' = 'left',
): Sim3DState {
  const leftFormation = home ? formationId : '4-4-2'
  const rightFormation = home ? '4-4-2' : formationId
  const bias = style === 'offensive' ? 7 : style === 'defensive' ? -7 : 0
  const leftAnchors = teamAnchors(leftFormation)
  const rightAnchors = teamAnchors(rightFormation)
  const kickoffPlayer = teamRange(kickoffSide)[0] + 9

  const players: Sim3DPlayer[] = [
    ...leftAnchors.map((slot, i) => {
      const kp = kickoffTargetPos(slot, 'left', i, kickoffSide)
      return {
        id: `L${i}`,
        side: 'left' as const,
        slotIndex: i,
        role: slot.role,
        x: kp.x,
        z: kp.z,
        vx: 0,
        vz: 0,
        facing: Math.PI / 2,
        kickTimer: 0,
        jumpTimer: 0,
        diveDir: 0,
        diveTimer: 0,
        tackleTimer: 0,
        fallenTimer: 0,
        tackleCooldown: 0,
        celebrating: false,
      }
    }),
    ...rightAnchors.map((slot, i) => {
      const kp = kickoffTargetPos(slot, 'right', i, kickoffSide)
      return {
        id: `R${i}`,
        side: 'right' as const,
        slotIndex: i,
        role: slot.role,
        x: kp.x,
        z: kp.z,
        vx: 0,
        vz: 0,
        facing: -Math.PI / 2,
        kickTimer: 0,
        jumpTimer: 0,
        diveDir: 0,
        diveTimer: 0,
        tackleTimer: 0,
        fallenTimer: 0,
        tackleCooldown: 0,
        celebrating: false,
      }
    }),
  ]

  return {
    ball: createBallPhysics(0, 0),
    ballState: 'carried',
    players,
    possession: kickoffSide,
    passerIndex: kickoffPlayer,
    carrierIndex: kickoffPlayer,
    targetPlayerIndex: null,
    interceptorIndex: null,
    interceptPointX: 0,
    interceptPointZ: 0,
    passDestX: 0,
    passDestZ: 0,
    presserIndex: kickoffSide === 'left' ? 20 : 9,
    action: 'kickoff',
    holdTimer: 0.35,
    flightTimer: 0,
    celebrationTimer: 0,
    kickoffTimer: 0,
    foulTimer: 0,
    foulWaitTimer: 0,
    offsideTimer: 0,
    offsideCooldown: 0,
    openFoulCooldown: 4,
    penaltyWaitTimer: 0,
    simTime: 0,
    dribblePhase: 0,
    shotWillScore: false,
    isFreeKickGoal: false,
    pendingHeader: false,
    pendingOffside: null,
    activeOffside: null,
    queuedGoal: null,
    completedGoalKey: null,
    activeGoal: null,
    freeKickGoalSeedKey: null,
    penaltyFoulTriggeredForKey: null,
    penaltyStagedSide: null,
    owedPenaltyMinute: { left: null, right: null },
    penaltyTakerName: '',
    queuedFoul: null,
    completedFoulKey: null,
    activeFoul: null,
    queuedPenalty: null,
    completedPenaltyKey: null,
    pendingPenaltyMiss: null,
    lastSaveTimer: 0,
    offsideLineX: 16,
    rngState: (seed ^ 0x9e3779b9) >>> 0,
    home,
    leftFormation,
    rightFormation,
    leftStyleBias: home ? bias : 0,
    rightStyleBias: home ? 0 : bias,
  }
}

/** Reposition through normal movement; changing tactics must preserve the current play. */
export function updateSim3DTactics(
  state: Sim3DState,
  formationId = '4-3-3',
  style: PlayStyle = 'balanced',
  userPlayerNames?: Sim3DState['userPlayerNames'],
): void {
  state.userPlayerNames = userPlayerNames
  const side = state.home ? 'left' : 'right'
  const bias = style === 'offensive' ? 7 : style === 'defensive' ? -7 : 0
  state.leftFormation = state.home ? formationId : '4-4-2'
  state.rightFormation = state.home ? '4-4-2' : formationId
  state.leftStyleBias = state.home ? bias : 0
  state.rightStyleBias = state.home ? 0 : bias
  const anchors = teamAnchors(formationId)
  for (const player of state.players) {
    if (player.side === side) player.role = anchors[player.slotIndex].role
  }
}

function triggerKick(player: Sim3DPlayer, aimX: number, aimZ: number): void {
  player.kickTimer = 0.32
  player.facing = Math.atan2(aimX - player.x, aimZ - player.z)
}

function triggerKeeperDive(state: Sim3DState, defendingSide: 'left' | 'right', targetZ: number): void {
  const keeperIdx = defendingSide === 'left' ? 0 : 11
  const keeper = state.players[keeperIdx]
  keeper.diveDir = targetZ >= keeper.z ? (defendingSide === 'left' ? 1 : -1) : (defendingSide === 'left' ? -1 : 1)
  keeper.diveTimer = 0.72
}

/**
 * Finds the closest opponent to the pass segment (ax, az) -> (bx, bz)
 * and returns both clearance distance and the exact point on the lane where
 * a reading defender could try to step in and cut out the pass.
 */
function analyzePassLane(
  players: readonly Sim3DPlayer[],
  oppSide: 'left' | 'right',
  ax: number,
  az: number,
  bx: number,
  bz: number,
): { minClear: number; readerIdx: number | null; cutX: number; cutZ: number } {
  const [oppStart, oppEnd] = teamRange(oppSide)
  const abx = bx - ax
  const abz = bz - az
  const lenSq = abx * abx + abz * abz
  if (lenSq < 1) return { minClear: 10, readerIdx: null, cutX: bx, cutZ: bz }

  let minClear = 99
  let readerIdx: number | null = null
  let cutX = bx
  let cutZ = bz

  for (let i = oppStart + 1; i < oppEnd; i++) {
    const opp = players[i]
    if (opp.tackleCooldown > 0) continue
    const t = clamp(((opp.x - ax) * abx + (opp.z - az) * abz) / lenSq, 0.2, 0.88)
    const px = ax + abx * t
    const pz = az + abz * t
    const d = Math.hypot(opp.x - px, opp.z - pz)
    if (d < minClear) {
      minClear = d
      readerIdx = i
      cutX = px
      cutZ = pz
    }
  }
  return { minClear, readerIdx, cutX, cutZ }
}

function assignLaneReader(state: Sim3DState, oppSide: 'left' | 'right', ax: number, az: number, bx: number, bz: number): void {
  // Never allow defenders to cut out a scripted goal-buildup pass right before the finish
  if (state.queuedGoal && state.queuedGoal.side === state.possession) {
    state.interceptorIndex = null
    return
  }
  const lane = analyzePassLane(state.players, oppSide, ax, az, bx, bz)
  // Only assign a lane-reading defender if they are genuinely tight to the passing lane (< 2.6m)
  if (lane.readerIdx !== null && lane.minClear < 2.6) {
    state.interceptorIndex = lane.readerIdx
    state.interceptPointX = lane.cutX
    state.interceptPointZ = lane.cutZ
  } else {
    state.interceptorIndex = null
  }
}

function computeOffsideLineX(players: readonly Sim3DPlayer[], attackingSide: 'left' | 'right'): number {
  const defSide: 'left' | 'right' = attackingSide === 'left' ? 'right' : 'left'
  const [start, end] = teamRange(defSide)
  const xs: number[] = []
  for (let i = start; i < end; i++) xs.push(players[i].x)
  xs.sort((a, b) => (attackingSide === 'left' ? b - a : a - b))
  return xs[1] ?? 0
}

function isReceiverOffside(
  players: readonly Sim3DPlayer[],
  side: 'left' | 'right',
  ballX: number,
  receiverIdx: number,
  lineX: number,
): boolean {
  const dir = side === 'left' ? 1 : -1
  const receiver = players[receiverIdx]
  if (receiver.role === 'gk') return false
  return (
    receiver.x * dir > 0.5 &&
    receiver.x * dir > ballX * dir + 0.35 &&
    receiver.x * dir > lineX * dir + 0.25
  )
}

function maybeFlagOffside(
  state: Sim3DState,
  passerIdx: number,
  receiverIdx: number,
  flightDuration: number,
): void {
  if (
    state.action === 'kickoff' ||
    state.queuedFoul ||
    state.queuedPenalty
  ) {
    state.pendingOffside = null
    return
  }
  const passer = state.players[passerIdx]
  const lineX = computeOffsideLineX(state.players, passer.side)
  if (!isReceiverOffside(state.players, passer.side, state.ball.x, receiverIdx, lineX)) {
    state.pendingOffside = null
    return
  }
  const receiver = state.players[receiverIdx]
  state.pendingOffside = {
    side: passer.side,
    playerIndex: receiverIdx,
    // Restart directly on the offside line along the lane of play.
    x: clamp(lineX, -PITCH_LENGTH_M / 2 + 2, PITCH_LENGTH_M / 2 - 2),
    z: clamp(receiver.z, -30, 30),
    lineX,
    triggerIn: clamp(flightDuration * 0.42, 0.08, 0.34),
  }
}

/** The ball lies still on the spot for this long before the restart. */
const OFFSIDE_BALL_REST_S = 0.1

function callOffsideWhistle(state: Sim3DState, po: PendingOffside): void {
  const restartX = clamp(po.lineX, -PITCH_LENGTH_M / 2 + 2, PITCH_LENGTH_M / 2 - 2)
  state.pendingOffside = null
  state.activeGoal = null
  state.shotWillScore = false
  state.isFreeKickGoal = false
  state.action = 'offside'
  state.ballState = 'dead-ball'
  state.ball.spin = 0
  state.offsideLineX = po.lineX
  state.offsideTimer = 1.75
  state.offsideCooldown = 9
  state.targetPlayerIndex = null
  state.interceptorIndex = null
  state.presserIndex = null
  state.pendingHeader = false
  state.activeOffside = {
    side: po.side,
    playerIndex: po.playerIndex,
    slotIndex: state.players[po.playerIndex].slotIndex,
    x: restartX,
    z: po.z,
    lineX: po.lineX,
  }
}

function sendGroundPass(
  state: Sim3DState,
  carrierIdx: number,
  receiverIdx: number,
  destX: number,
  destZ: number,
  action: Sim3DAction,
  arrivalSpeed = 13.5,
  allowOffsideCheck = true,
): void {
  const carrier = state.players[carrierIdx]
  const oppSide: 'left' | 'right' = carrier.side === 'left' ? 'right' : 'left'
  if (allowOffsideCheck) maybeFlagOffside(state, carrierIdx, receiverIdx, Math.hypot(destX - state.ball.x, destZ - state.ball.z) / Math.max(12, arrivalSpeed))
  else state.pendingOffside = null
  triggerKick(carrier, destX, destZ)
  const duration = launchGroundPass(state.ball, destX, destZ, arrivalSpeed)
  state.passerIndex = carrierIdx
  state.ballState = 'in-flight'
  state.targetPlayerIndex = receiverIdx
  state.passDestX = destX
  state.passDestZ = destZ
  state.flightTimer = duration
  state.pendingHeader = false
  state.shotWillScore = false
  state.isFreeKickGoal = false
  state.action = action
  assignLaneReader(state, oppSide, carrier.x, carrier.z, destX, destZ)
}

function executeGoalFinish(state: Sim3DState, shooterIdx: number, goal: QueuedGoal, header = false, freeKick = false): void {
  const shooter = state.players[shooterIdx]
  const side = goal.side
  const dir = side === 'left' ? 1 : -1
  const goalX = dir * (PITCH_LENGTH_M / 2 + 1.55)
  const cornerZ = (nextRand(state) < 0.5 ? -1 : 1) * (freeKick ? 1.5 + nextRand(state) * 1.15 : 0.9 + nextRand(state) * 1.1)
  // Realistic pro shot speed (~25 m/s) instead of a 100 m/s laser beam
  const dist = Math.hypot(goalX - shooter.x, cornerZ - shooter.z)
  const flight = freeKick ? clamp(dist / 26, 0.52, 0.85) : clamp(dist / 25, 0.34, 0.56)
  const shotHeight = freeKick ? 1.55 + nextRand(state) * 0.55 : 0.75 + nextRand(state) * 0.95
  const loft = freeKick ? shotHeight + 0.55 : shotHeight * 0.85
  const curl = freeKick
    ? (cornerZ > state.ball.z ? -1 : 1) * 0.42
    : (cornerZ > shooter.z ? 1 : -1) * 0.13

  if (header) shooter.jumpTimer = 0.4
  else triggerKick(shooter, goalX, cornerZ)
  launchBallToTarget(state.ball, goalX, shotHeight, cornerZ, flight, loft, curl)
  state.passerIndex = shooterIdx
  state.ballState = 'in-flight'
  state.targetPlayerIndex = null
  state.interceptorIndex = null
  state.passDestX = goalX
  state.passDestZ = cornerZ
  state.flightTimer = flight
  state.shotWillScore = true
  state.isFreeKickGoal = freeKick
  state.pendingHeader = false
  state.pendingOffside = null
  state.penaltyStagedSide = null
  if (goal.event.penalty) state.owedPenaltyMinute[side] = null
  state.activeGoal = goal
  state.queuedGoal = null
  state.action = header ? 'header' : 'shot'
  triggerKeeperDive(state, side === 'left' ? 'right' : 'left', cornerZ)
}

function executeFreeKickShotSaved(state: Sim3DState, takerIdx: number): void {
  const taker = state.players[takerIdx]
  const side = taker.side
  const oppSide: 'left' | 'right' = side === 'left' ? 'right' : 'left'
  const oppKeeperIdx = oppSide === 'left' ? 0 : 11
  const dir = side === 'left' ? 1 : -1
  const saveX = dir * (PITCH_LENGTH_M / 2 - 1.9)
  const saveZ = (state.ball.z >= 0 ? -1 : 1) * (1.2 + nextRand(state) * 1.4)
  const dist = Math.hypot(saveX - state.ball.x, saveZ - state.ball.z)
  const flight = clamp(dist / 25, 0.55, 0.85)
  const curl = (saveZ > state.ball.z ? -1 : 1) * 0.4
  triggerKick(taker, saveX, saveZ)
  launchBallToTarget(state.ball, saveX, 1.5, saveZ, flight, 2.0, curl)
  state.passerIndex = takerIdx
  state.ballState = 'in-flight'
  state.targetPlayerIndex = oppKeeperIdx
  state.interceptorIndex = null
  state.passDestX = saveX
  state.passDestZ = saveZ
  state.flightTimer = flight
  state.shotWillScore = false
  state.isFreeKickGoal = false
  state.pendingHeader = false
  state.pendingOffside = null
  state.action = 'shot'
  triggerKeeperDive(state, oppSide, saveZ)
}

function deliverCross(state: Sim3DState, fromFreeKick = false): boolean {
  const carrier = state.players[state.carrierIndex]
  const dir = carrier.side === 'left' ? 1 : -1
  const [start, end] = teamRange(carrier.side)
  const offsideLine = computeOffsideLineX(state.players, carrier.side)
  let receiverIndex: number | null = null
  let bestDepth = fromFreeKick ? Math.max(16, state.ball.x * dir - 2) : 22
  for (let index = start + 1; index < end; index += 1) {
    const player = state.players[index]
    const maxWidth = fromFreeKick ? 15 : 14
    if ((state.queuedGoal?.side === carrier.side || state.offsideCooldown > 0) &&
        isReceiverOffside(state.players, carrier.side, state.ball.x, index, offsideLine)) {
      continue
    }
    if (index !== state.carrierIndex && player.x * dir > bestDepth && Math.abs(player.z) < maxWidth) {
      receiverIndex = index
      bestDepth = player.x * dir
    }
  }
  if (receiverIndex === null) return false
  const receiver = state.players[receiverIndex]
  const minForwardX = state.ball.x * dir + 5
  const destX = clamp(
    fromFreeKick ? dir * Math.max(receiver.x * dir + 2.5, minForwardX) : receiver.x + dir * 1.8,
    -45,
    45,
  )
  const destZ = receiver.z * 0.8
  const flight = clamp(Math.hypot(destX - state.ball.x, destZ - state.ball.z) / 28, 0.58, 1.2)
  maybeFlagOffside(state, state.carrierIndex, receiverIndex, flight)
  triggerKick(carrier, destX, destZ)
  launchBallToTarget(state.ball, destX, 2.0, destZ, flight, 2.5, -Math.sign(carrier.z || 1) * 0.35)
  state.passerIndex = state.carrierIndex
  state.ballState = 'in-flight'
  state.targetPlayerIndex = receiverIndex
  state.interceptorIndex = null
  state.passDestX = destX
  state.passDestZ = destZ
  state.flightTimer = flight
  state.pendingHeader = true
  state.shotWillScore = false
  state.isFreeKickGoal = false
  state.action = 'cross'
  return true
}

function sendLoftedSwitch(
  state: Sim3DState,
  carrierIdx: number,
  receiverIdx: number,
  destX: number,
  destZ: number,
): void {
  const carrier = state.players[carrierIdx]
  const dist = Math.hypot(destX - state.ball.x, destZ - state.ball.z)
  const flight = clamp(dist / 27, 0.65, 1.2)
  const spin = destZ > carrier.z ? 0.55 : -0.55
  maybeFlagOffside(state, carrierIdx, receiverIdx, flight)
  triggerKick(carrier, destX, destZ)
  launchBallToTarget(state.ball, destX, BALL_RADIUS, destZ, flight, 3.1, spin)
  state.passerIndex = carrierIdx
  state.ballState = 'in-flight'
  state.targetPlayerIndex = receiverIdx
  state.interceptorIndex = null
  state.passDestX = destX
  state.passDestZ = destZ
  state.flightTimer = flight
  state.pendingHeader = false
  state.shotWillScore = false
  state.isFreeKickGoal = false
  state.action = 'switch'
}

// The engine gives a penalty its result in the minute of the call or the next one.
function isPenaltyOwed({ owedPenaltyMinute }: Sim3DState, side: 'left' | 'right', minute: number): boolean {
  const called = owedPenaltyMinute[side]
  return called !== null && minute >= called && minute <= called + 1
}

// After a penalty call, a goal from another free kick would read as the penalty itself.
function canScoreFromFreeKick(state: Sim3DState, { event }: QueuedGoal): boolean {
  return !event.penalty && !isPenaltyOwed(state, 'left', event.minute) && !isPenaltyOwed(state, 'right', event.minute)
}

function takeFreeKick(state: Sim3DState): void {
  const carrierIdx = state.carrierIndex
  const carrier = state.players[carrierIdx]
  const side = carrier.side
  const oppSide: 'left' | 'right' = side === 'left' ? 'right' : 'left'
  const dir = side === 'left' ? 1 : -1
  const [startIdx, endIdx] = teamRange(side)
  const attackDepth = state.ball.x * dir
  const inShootingRange = attackDepth >= 18 && attackDepth <= 36 && Math.abs(state.ball.z) <= 17

  // 1. Direct free-kick goal when a goal is ready in shooting range!
  if (inShootingRange && state.queuedGoal?.side === side && state.queuedGoal.ready && canScoreFromFreeKick(state, state.queuedGoal)) {
    executeGoalFinish(state, carrierIdx, state.queuedGoal, false, true)
    return
  }

  // 2. Direct curling free-kick attempt saved by the keeper in open play.
  if (inShootingRange && !state.queuedGoal && !state.queuedFoul && !state.queuedPenalty && nextRand(state) < 0.48) {
    executeFreeKickShotSaved(state, carrierIdx)
    return
  }

  // 3. In the attacking third or wide channels, look to whip a dangerous cross into the box.
  if (attackDepth > 18 && (Math.abs(state.ball.z) > 10 || nextRand(state) < 0.55) && deliverCross(state, true)) {
    return
  }

  // 4. Otherwise choose an offensive forward pass (through ball, switch, or progressive pass).
  const offsideLine = computeOffsideLineX(state.players, side)
  const options: { idx: number; score: number; destX: number; destZ: number; isSwitch: boolean; isThrough: boolean }[] = []
  for (let i = startIdx + 1; i < endIdx; i++) {
    if (i === carrierIdx) continue
    const mate = state.players[i]
    const dx = (mate.x - state.ball.x) * dir
    if (dx <= 1.5) continue
    const dz = Math.abs(mate.z - state.ball.z)
    const dist = Math.hypot(mate.x - state.ball.x, mate.z - state.ball.z)
    if (dist < 5 || dist > 48) continue

    const isSwitch = dz > 18 && dist > 20
    const isThrough = mate.role !== 'def' && mate.x * dir < 42 && (dx > 7 || attackDepth > 8)
    const destX = clamp(mate.x + dir * (isThrough ? 4.8 : 2.2), -45, 45)
    const destZ = clamp(mate.z, -29, 29)
    const lane = isSwitch
      ? { minClear: 6 }
      : analyzePassLane(state.players, oppSide, state.ball.x, state.ball.z, destX, destZ)
    if (lane.minClear < 1.1) continue

    const onside = !isReceiverOffside(state.players, side, state.ball.x, i, offsideLine)
    const roleBonus = mate.role === 'att' ? 1.85 : mate.role === 'mid' ? 1.4 : 0.85
    const progBonus = dx > 10 ? 2.1 : 1.4
    const laneBonus = lane.minClear >= 2.4 ? 1.9 : Math.max(0.75, lane.minClear / 2.4)
    const wingBonus = Math.abs(mate.z) > 14 ? 1.35 : 1
    options.push({
      idx: i,
      score: roleBonus * progBonus * laneBonus * wingBonus * (onside ? 1.4 : 0.45) * (isSwitch ? 0.9 : 1) * (0.85 + nextRand(state) * 0.3),
      destX,
      destZ,
      isSwitch,
      isThrough,
    })
  }

  if (options.length > 0) {
    options.sort((a, b) => b.score - a.score)
    const best = options[0]
    if (best.isSwitch) {
      sendLoftedSwitch(state, carrierIdx, best.idx, best.destX, best.destZ)
      return
    }
    sendGroundPass(
      state,
      carrierIdx,
      best.idx,
      best.destX,
      best.destZ,
      best.isThrough ? 'through-ball' : 'short-pass',
      best.isThrough ? 16 : 14,
    )
    return
  }

  // Even if attackers are level with a deep attacking foul, play a forward ball into space ahead.
  let targetIdx = startIdx + 9 === carrierIdx ? startIdx + 8 : startIdx + 9
  let bestAttackX = -Infinity
  for (let i = startIdx + 1; i < endIdx; i++) {
    if (i === carrierIdx) continue
    const mate = state.players[i]
    const score = mate.x * dir + (mate.role === 'att' ? 8 : mate.role === 'mid' ? 4 : 0)
    if (score > bestAttackX) {
      bestAttackX = score
      targetIdx = i
    }
  }
  const target = state.players[targetIdx]
  const leadX = clamp(dir * Math.max(target.x * dir + 5, attackDepth + 7), -45, 45)
  const leadZ = clamp(target.z, -28, 28)
  if (Math.abs(leadZ - state.ball.z) > 16) {
    sendLoftedSwitch(state, carrierIdx, targetIdx, leadX, leadZ)
  } else {
    sendGroundPass(state, carrierIdx, targetIdx, leadX, leadZ, 'through-ball', 15.5)
  }
}

function executePenaltyMiss(state: Sim3DState, takerIdx: number, qp: QueuedPenalty): void {
  const taker = state.players[takerIdx]
  const side = taker.side
  const oppSide: 'left' | 'right' = side === 'left' ? 'right' : 'left'
  const oppKeeperIdx = oppSide === 'left' ? 0 : 11
  const dir = side === 'left' ? 1 : -1
  const saveX = dir * (PITCH_LENGTH_M / 2 - 1.45)
  const saveZ = (nextRand(state) < 0.5 ? -1 : 1) * (1.8 + nextRand(state) * 0.9)
  const dist = Math.hypot(saveX - state.ball.x, saveZ - state.ball.z)
  const flight = clamp(dist / 24, 0.36, 0.56)
  triggerKick(taker, saveX, saveZ)
  launchBallToTarget(state.ball, saveX, 1.05, saveZ, flight, 0.85, (saveZ >= 0 ? 1 : -1) * 0.14)
  state.passerIndex = takerIdx
  state.ballState = 'in-flight'
  state.targetPlayerIndex = oppKeeperIdx
  state.interceptorIndex = null
  state.passDestX = saveX
  state.passDestZ = saveZ
  state.flightTimer = flight
  state.shotWillScore = false
  state.isFreeKickGoal = false
  state.pendingHeader = false
  state.pendingOffside = null
  state.penaltyStagedSide = null
  state.owedPenaltyMinute[side] = null
  state.pendingPenaltyMiss = qp.penalty
  state.completedPenaltyKey = qp.key
  state.queuedPenalty = null
  state.action = 'shot'
  triggerKeeperDive(state, oppSide, saveZ)
}

function makeCarrierDecision(state: Sim3DState): void {
  const carrierIdx = state.carrierIndex
  const carrier = state.players[carrierIdx]
  const side = carrier.side
  const oppSide: 'left' | 'right' = side === 'left' ? 'right' : 'left'
  const dir = side === 'left' ? 1 : -1
  const [startIdx, endIdx] = teamRange(side)
  const attackDepth = carrier.x * dir

  // Put the ball back in play from kickoff, penalty, or an attacking free kick.
  if (state.action === 'kickoff') {
    const midIdx = carrierIdx === startIdx + 5 ? startIdx + 6 : startIdx + 5
    const mid = state.players[midIdx]
    sendGroundPass(state, carrierIdx, midIdx, mid.x, mid.z, 'short-pass', 13.5, false)
    return
  }
  if (state.action === 'penalty') {
    if (state.queuedGoal?.side === side && state.queuedGoal.ready && state.queuedGoal.event.penalty) {
      executeGoalFinish(state, carrierIdx, state.queuedGoal)
    } else if (state.queuedPenalty?.side === side && state.queuedPenalty.penalty.ready && state.queuedPenalty.penalty.kind === 'missed') {
      executePenaltyMiss(state, carrierIdx, state.queuedPenalty)
    } else {
      state.holdTimer = 0.08
    }
    return
  }
  if (state.action === 'free-kick') {
    takeFreeKick(state)
    return
  }

  const pendingPenSide = pendingPenaltyFoulSide(state)
  const crossingLane = attackDepth > 24 && Math.abs(carrier.z) > 15
  if (crossingLane && !state.queuedFoul && !state.queuedPenalty && !pendingPenSide && (!state.queuedGoal || state.queuedGoal.side === side) && deliverCross(state)) return

  const buildUpLine = computeOffsideLineX(state.players, side)

  if (pendingPenSide) {
    if (carrier.side === pendingPenSide && carrier.role !== 'gk') {
      if (attackDepth < 37 || Math.abs(carrier.z) > 17) {
        let receiverIdx = -1
        let bestDepth = attackDepth + 6
        for (let i = startIdx + 1; i < endIdx; i++) {
          if (i === carrierIdx) continue
          const mate = state.players[i]
          const depth = mate.x * dir
          if (isReceiverOffside(state.players, side, state.ball.x, i, buildUpLine)) continue
          if (depth <= bestDepth || Math.hypot(mate.x - carrier.x, mate.z - carrier.z) > 32) continue
          receiverIdx = i
          bestDepth = depth
        }
        if (receiverIdx >= 0) {
          const receiver = state.players[receiverIdx]
          sendGroundPass(state, carrierIdx, receiverIdx, receiver.x + dir * 2.5, clamp(receiver.z, -14, 14), 'through-ball', 16.5)
          return
        }
      }
      state.action = 'dribble'
      state.holdTimer = 0.14
      return
    }
    if (carrier.role !== 'gk') {
      state.action = 'dribble'
      state.holdTimer = 0.16
      return
    }
  }

  if (state.queuedGoal?.side === side && !state.queuedGoal.event.penalty) {
    const goal = state.queuedGoal
    const ballAtFoot = Math.hypot(state.ball.x - carrier.x, state.ball.z - carrier.z) < 1.35
    if (goal.ready && attackDepth >= 32 && Math.abs(carrier.z) <= 14 && ballAtFoot) {
      executeGoalFinish(state, carrierIdx, goal)
      return
    }

    // Use an available onside forward pass from deep. In the final third, keep the move
    // going with the ball at the player's feet until the broadcast calls for the finish.
    let receiverIdx = -1
    let bestDepth = attackDepth + 12
    if (attackDepth < 20) {
      for (let i = startIdx + 1; i < endIdx; i++) {
        const mate = state.players[i]
        const depth = mate.x * dir
        if (isReceiverOffside(state.players, side, state.ball.x, i, buildUpLine)) continue
        if (depth <= bestDepth || Math.hypot(mate.x - carrier.x, mate.z - carrier.z) > 27) continue
        receiverIdx = i
        bestDepth = depth
      }
    }
    if (receiverIdx >= 0) {
      const receiver = state.players[receiverIdx]
      sendGroundPass(state, carrierIdx, receiverIdx, receiver.x + dir * 2, receiver.z, 'through-ball', 16)
    } else {
      state.action = 'dribble'
      state.holdTimer = 0.12
    }
    return
  }

  if (state.queuedGoal?.ready && carrier.role !== 'gk') {
    // Give the pressing player time to win the ball back on the pitch.
    state.action = 'dribble'
    state.holdTimer = 0.22
    return
  }

  if (state.queuedFoul?.foul.ready && carrier.side !== state.queuedFoul.side && carrier.role !== 'gk') {
    state.action = 'dribble'
    state.holdTimer = 0.2
    return
  }

  // Normal open-play attacking choices (NEVER crosses the goal line!)
  // 1. Inside/near penalty box -> realistic shot saved by the keeper in front of the line
  if (!state.queuedGoal && !state.queuedFoul && !state.queuedPenalty && attackDepth > 34 && Math.abs(carrier.z) < 13 && nextRand(state) < 0.4) {
    const oppKeeperIdx = oppSide === 'left' ? 0 : 11
    const keeper = state.players[oppKeeperIdx]
    const saveZ = clamp(keeper.z + (nextRand(state) - 0.5) * 3.2, -3.0, 3.0)
    const saveX = dir * (PITCH_LENGTH_M / 2 - 2.2)
    const dist = Math.hypot(saveX - carrier.x, saveZ - carrier.z)
    const flight = clamp(dist / 27, 0.32, 0.58)
    triggerKick(carrier, saveX, saveZ)
    launchBallToTarget(state.ball, saveX, 1.1, saveZ, flight, 0.85, (nextRand(state) - 0.5) * 0.45)
    state.passerIndex = carrierIdx
    state.ballState = 'in-flight'
    state.targetPlayerIndex = oppKeeperIdx
    state.interceptorIndex = null
    state.passDestX = saveX
    state.passDestZ = saveZ
    state.flightTimer = flight
    state.shotWillScore = false
    state.isFreeKickGoal = false
    state.pendingHeader = false
    state.pendingOffside = null
    state.action = 'shot'
    triggerKeeperDive(state, oppSide, saveZ)
    return
  }

  // 3. Evaluate teammate passing options — ALWAYS aimed at a teammate, NEVER at an opponent!
  const offsideLine = computeOffsideLineX(state.players, side)
  const options: { idx: number; score: number; dist: number; destX: number; destZ: number; isSwitch: boolean; isThrough: boolean }[] = []
  for (let i = startIdx + 1; i < endIdx; i++) {
    if (i === carrierIdx) continue
    const mate = state.players[i]
    const dx = (mate.x - carrier.x) * dir
    const dz = Math.abs(mate.z - carrier.z)
    const dist = Math.hypot(mate.x - carrier.x, mate.z - carrier.z)
    if (dist < 6.5 || dist > 44) continue

    const isSwitch = dz > 23 && dist > 25
    const isThrough = dx > 9 && dist < 30 && mate.role !== 'def' && mate.x * dir < 42
    const destX = clamp(mate.x + (isThrough ? dir * 4.8 : dx > 0 ? dir * 1.6 : 0), -46, 46)
    const destZ = clamp(mate.z, -30, 30)
    const lane = isSwitch
      ? { minClear: 6 }
      : analyzePassLane(state.players, oppSide, carrier.x, carrier.z, destX, destZ)
    // Strongly prefer clean open lanes (>= 2.4m clearance) while occasionally attempting tighter progressive balls
    if (lane.minClear < 1.25) continue

    const onside = !isReceiverOffside(state.players, side, state.ball.x, i, offsideLine)
    const laneBonus = lane.minClear >= 2.5 ? 2.1 : Math.max(0.65, lane.minClear / 2.5)
    const progBonus = dx > 4 ? 2.1 : dx > -3 ? 1.05 : 0.45
    const distBonus = dist >= 9 && dist <= 26 ? 1.25 : 0.92
    const switchWeight = isSwitch ? 0.72 : 1
    const returnPenalty = i === state.passerIndex ? 0.35 : 1
    const wingAttackBonus = Math.abs(mate.z) > 15 && dx > 3 ? 1.55 : 1
    const offsideWeight = onside ? (state.offsideCooldown > 0 ? 1.8 : 1.35) : (state.offsideCooldown > 0 ? 0.04 : 0.35)
    options.push({
      idx: i,
      score: laneBonus * progBonus * distBonus * switchWeight * returnPenalty * wingAttackBonus * offsideWeight * (0.85 + nextRand(state) * 0.3),
      dist,
      destX,
      destZ,
      isSwitch,
      isThrough,
    })
  }

  if (options.length === 0) {
    const safeIdx = carrier.role === 'def' ? startIdx : startIdx + 2
    const safe = state.players[safeIdx]
    sendGroundPass(state, carrierIdx, safeIdx, safe.x, safe.z, 'short-pass', 12.5)
    return
  }

  options.sort((a, b) => b.score - a.score)
  const best = options[0]

  if (best.isSwitch) {
    sendLoftedSwitch(state, carrierIdx, best.idx, best.destX, best.destZ)
    return
  }

  sendGroundPass(
    state,
    carrierIdx,
    best.idx,
    best.destX,
    best.destZ,
    best.isThrough ? 'through-ball' : 'short-pass',
    best.isThrough ? 16 : 13.5,
  )
}

function applyPlayerSeparation(players: Sim3DPlayer[]): void {
  const minDist = 1.38
  for (let i = 0; i < players.length; i++) {
    for (let j = i + 1; j < players.length; j++) {
      const a = players[i]
      const b = players[j]
      const dx = b.x - a.x
      const dz = b.z - a.z
      const d = Math.hypot(dx, dz)
      if (d > 0.001 && d < minDist) {
        const push = (minDist - d) * 0.5
        const nx = dx / d
        const nz = dz / d
        a.x -= nx * push
        a.z -= nz * push
        b.x += nx * push
        b.z += nz * push
      }
    }
  }
}

function isInsideAnyPenaltyBox(x: number, z: number): boolean {
  return Math.abs(x) > PITCH_LENGTH_M / 2 - 16.5 && Math.abs(z) < 20.16
}

// Undefined when the line-up does not name the taker as an outfield player.
function namedPenaltyTakerIndex(state: Sim3DState, side: 'left' | 'right', takerName: string): number | undefined {
  if (!takerName || side !== (state.home ? 'left' : 'right')) return undefined
  const slot = state.userPlayerNames?.indexOf(takerName, 1) ?? -1
  return slot > 0 && slot < 11 ? teamRange(side)[0] + slot : undefined
}

// A penalty is a dead-ball restart.
function stagePenalty(state: Sim3DState, side: 'left' | 'right', holdTimer: number, takerName: string, takerIdxOverride?: number): void {
  const dir = side === 'left' ? 1 : -1
  const [startIdx] = teamRange(side)
  const carrier = state.players[state.carrierIndex]
  const takerIdx = takerIdxOverride
    ?? namedPenaltyTakerIndex(state, side, takerName)
    ?? (carrier.side === side && carrier.role !== 'gk' && state.penaltyStagedSide === side ? state.carrierIndex : startIdx + 9)
  const taker = state.players[takerIdx]
  const x = dir * (PITCH_LENGTH_M / 2 - 11)
  taker.vx = 0
  taker.vz = 0
  taker.facing = dir * Math.PI / 2
  state.possession = side
  state.carrierIndex = takerIdx
  if (Math.hypot(state.ball.x - x, state.ball.z) <= 0.25) {
    state.ball = createBallPhysics(x, 0)
  } else {
    state.ball.vx = 0
    state.ball.vy = 0
    state.ball.vz = 0
    state.ball.y = BALL_RADIUS
  }
  state.ballState = 'carried'
  state.action = 'penalty'
  state.holdTimer = holdTimer
  state.targetPlayerIndex = null
  state.interceptorIndex = null
  state.presserIndex = null
  state.pendingHeader = false
  state.pendingOffside = null
  state.penaltyStagedSide = side
  state.penaltyTakerName = takerName
}

function closestOutfieldIndex(players: readonly Sim3DPlayer[], side: 'left' | 'right', x: number, z: number): number {
  const [start, end] = teamRange(side)
  let bestIdx = start + 5
  let bestDist = Infinity
  for (let i = start + 1; i < end; i++) {
    const d = Math.hypot(players[i].x - x, players[i].z - z)
    if (d < bestDist) {
      bestDist = d
      bestIdx = i
    }
  }
  return bestIdx
}

function resolveFoulerIndex(state: Sim3DState, side: 'left' | 'right', foul: Sim3DFoul): number {
  const [start] = teamRange(side)
  if (foul.slotIndex !== null && foul.slotIndex >= 0 && foul.slotIndex < 11) {
    return start + foul.slotIndex
  }
  return closestOutfieldIndex(state.players, side, state.ball.x, state.ball.z)
}

function triggerNormalFoul(
  state: Sim3DState,
  foulerSide: 'left' | 'right',
  victimIdx: number,
  duration = 1.35,
  foulerIdx?: number,
): void {
  const victimSide: 'left' | 'right' = foulerSide === 'left' ? 'right' : 'left'
  const victim = state.players[victimIdx]
  const resolverIdx = foulerIdx ?? closestOutfieldIndex(state.players, foulerSide, victim.x, victim.z)
  const fouler = state.players[resolverIdx]
  const foulX = clamp(state.ball.x, -(PITCH_LENGTH_M / 2 - 1.5), PITCH_LENGTH_M / 2 - 1.5)
  const foulZ = clamp(state.ball.z, -(PITCH_WIDTH_M / 2 - 1.5), PITCH_WIDTH_M / 2 - 1.5)

  victim.vx = 0
  victim.vz = 0
  victim.fallenTimer = Math.max(0.85, duration - 0.25)

  fouler.vx = 0
  fouler.vz = 0
  fouler.tackleTimer = 0.5
  fouler.tackleCooldown = 2.0
  fouler.facing = Math.atan2(foulX - fouler.x, foulZ - fouler.z)

  state.ball = createBallPhysics(foulX, foulZ)
  state.ballState = 'dead-ball'
  state.possession = victimSide
  state.carrierIndex = victimIdx
  state.targetPlayerIndex = null
  state.interceptorIndex = null
  state.presserIndex = null
  state.pendingHeader = false
  state.pendingOffside = null
  state.openFoulCooldown = 14
  state.action = 'foul'
  state.foulTimer = duration
  state.foulWaitTimer = 0
  state.activeFoul = {
    key: `open:${Math.round(state.simTime * 60)}`,
    side: foulerSide,
    foulerIndex: resolverIdx,
    victimIndex: victimIdx,
    index: 0,
    playerName: '',
    card: 'none',
    cardShown: false,
    x: foulX,
    z: foulZ,
  }
}

function isBallInOpponentBox(state: Sim3DState, attackSide: 'left' | 'right'): boolean {
  const dir = attackSide === 'left' ? 1 : -1
  return state.ball.x * dir > PITCH_LENGTH_M / 2 - 16.5 && Math.abs(state.ball.z) < 20.16
}

// The broadcast gives a pending moment 30 s before it leaves 3D, so the build-up to a missed penalty
// this scene never saw called ends here and goes straight to the spot.
const UNCALLED_PENALTY_MAX_WAIT_S = 15

// The other side can carry the ball away from the box for longer than those 30 s. From here on it is
// closed down as it is for a goal, which leaves the attack time to win the ball and cross the pitch.
const PENALTY_WIN_BACK_AFTER_S = 8

// Bodies never overlap, so a player holding his own ground can keep the taker of a foul just short of his
// mark for good. An open walk there is over by now: from here on he takes it from where he is held.
const FOUL_TAKER_HELD_AFTER_S = 4

// How long the save of a penalty stays on view when the half ends with it.
export const PENALTY_SAVE_HOLD_S = 0.9

// The side whose penalty still needs its foul: a call, or a result this scene never saw called.
function pendingPenaltyFoulSide({ queuedPenalty, queuedGoal, penaltyStagedSide }: Sim3DState): 'left' | 'right' | null {
  if (queuedPenalty) {
    return queuedPenalty.penalty.kind === 'call' || penaltyStagedSide !== queuedPenalty.side ? queuedPenalty.side : null
  }
  return queuedGoal?.event.penalty && penaltyStagedSide !== queuedGoal.side ? queuedGoal.side : null
}

// The side that has waited too long for the ball it needs to be fouled in the box.
function penaltyWinBackSide({ queuedPenalty, penaltyWaitTimer, possession }: Sim3DState): 'left' | 'right' | null {
  return queuedPenalty && queuedPenalty.side !== possession && penaltyWaitTimer >= PENALTY_WIN_BACK_AFTER_S
    ? queuedPenalty.side
    : null
}

function triggerPenaltyBoxFoul(
  state: Sim3DState,
  attackSide: 'left' | 'right',
  defendSide: 'left' | 'right',
  penaltyCall?: Sim3DPenalty,
  uncalledResult?: { key: string; takerName: string; minute: number } | null,
  duration = 1.5,
  foulerOverrideIdx?: number,
): void {
  const dir = attackSide === 'left' ? 1 : -1
  const carrier = state.players[state.carrierIndex]
  const [attStart] = teamRange(attackSide)
  const victimIdx = carrier.side === attackSide && carrier.role !== 'gk' ? state.carrierIndex : attStart + 9
  const victim = state.players[victimIdx]
  // Anchor the foul strictly at the real contact spot inside the defending box (no midfield warps).
  const foulX = dir * clamp(Math.abs(state.ball.x), PITCH_LENGTH_M / 2 - 16.45, PITCH_LENGTH_M / 2 - 1.5)
  const foulZ = clamp(state.ball.z, -19.8, 19.8)
  const foulerIdx = foulerOverrideIdx ?? closestOutfieldIndex(state.players, defendSide, foulX, foulZ)
  const fouler = state.players[foulerIdx]
  const takerName = penaltyCall?.takerName ?? uncalledResult?.takerName ?? ''
  const penTakerIdx = namedPenaltyTakerIndex(state, attackSide, takerName)
    ?? (victimIdx === attStart + 9 ? attStart + 10 : attStart + 9)

  victim.vx = 0
  victim.vz = 0
  // A fouled taker gets up during the stoppage to walk to the spot.
  victim.fallenTimer = victimIdx === penTakerIdx ? duration * 0.6 : duration + 0.1

  fouler.vx = 0
  fouler.vz = 0
  fouler.tackleTimer = 0.55
  fouler.tackleCooldown = 2.0
  fouler.facing = Math.atan2(foulX - fouler.x, foulZ - fouler.z)

  state.ball = createBallPhysics(foulX, foulZ)
  state.ballState = 'dead-ball'
  state.possession = attackSide
  state.carrierIndex = victimIdx
  state.targetPlayerIndex = null
  state.interceptorIndex = null
  state.presserIndex = null
  state.pendingHeader = false
  state.pendingOffside = null
  state.action = 'foul'
  state.foulTimer = duration
  state.penaltyWaitTimer = 0
  if (uncalledResult) state.penaltyFoulTriggeredForKey = uncalledResult.key
  if (penaltyCall) {
    state.completedPenaltyKey = `${penaltyCall.incident.minute}:${penaltyCall.index}:${penaltyCall.kind}`
    state.queuedPenalty = null
  }
  state.activeFoul = {
    key: penaltyCall ? `pen:${penaltyCall.incident.minute}:${penaltyCall.index}` : `pen:${uncalledResult?.key ?? Math.round(state.simTime * 60)}`,
    side: defendSide,
    foulerIndex: foulerIdx,
    victimIndex: victimIdx,
    incident: penaltyCall?.incident,
    index: penaltyCall?.index ?? 0,
    playerName: takerName,
    card: 'none',
    alreadyCalled: Boolean(uncalledResult && isPenaltyOwed(state, attackSide, uncalledResult.minute)),
    penaltyCall,
    penaltyGoalSide: attackSide,
    penaltyTakerIndex: penTakerIdx,
    isPenalty: true,
    cardShown: false,
    x: foulX,
    z: foulZ,
  }
}

// Leaves a penalty the match no longer has: the defending side restarts from where the ball is.
export function cancelPenalty(state: Sim3DState): void {
  leavePenalty(state)
  // The events drawn in its place may reuse its minute and position, which make up these keys.
  state.completedPenaltyKey = null
  state.penaltyFoulTriggeredForKey = null
  state.owedPenaltyMinute = { left: null, right: null }
}

function leavePenalty(state: Sim3DState): void {
  const attackSide = state.foulTimer > 0 && state.activeFoul?.isPenalty
    ? state.activeFoul.penaltyGoalSide
    : state.action === 'penalty' ? state.penaltyStagedSide : null
  state.penaltyStagedSide = null
  if (!attackSide) return
  const { x, z } = state.ball
  const defendSide = attackSide === 'left' ? 'right' : 'left'
  const foulerIdx = closestOutfieldIndex(state.players, attackSide, x, z)
  const restartIdx = closestOutfieldIndex(state.players, defendSide, x, z)
  triggerNormalFoul(state, attackSide, restartIdx, 0.6, foulerIdx)
  // Nobody was tackled: both stay on their feet.
  state.players[foulerIdx].tackleTimer = 0
  state.players[restartIdx].fallenTimer = 0
}

function triggerFoulStoppage(state: Sim3DState, qf: QueuedFoul): void {
  const victimSide: 'left' | 'right' = qf.side === 'left' ? 'right' : 'left'
  const fouler = state.players[qf.foulerIndex]
  const carrier = state.players[state.carrierIndex]
  const victimIdx =
    state.ballState === 'carried' && carrier.side === victimSide && carrier.role !== 'gk'
      ? state.carrierIndex
      : closestOutfieldIndex(state.players, victimSide, state.ball.x, state.ball.z)
  const victim = state.players[victimIdx]

  // Anchor the foul at the real ball/contact spot without teleporting victim or fouler.
  const foulX = clamp(state.ball.x, -(PITCH_LENGTH_M / 2 - 1.5), PITCH_LENGTH_M / 2 - 1.5)
  const foulZ = clamp(state.ball.z, -(PITCH_WIDTH_M / 2 - 1.5), PITCH_WIDTH_M / 2 - 1.5)

  victim.vx = 0
  victim.vz = 0
  victim.fallenTimer = 0

  fouler.vx = 0
  fouler.vz = 0
  fouler.tackleTimer = 0.55
  fouler.tackleCooldown = 1.8
  fouler.facing = Math.atan2(foulX - fouler.x, foulZ - fouler.z)

  state.ball = createBallPhysics(foulX, foulZ)
  state.ballState = 'dead-ball'
  state.possession = victimSide
  state.carrierIndex = victimIdx
  state.targetPlayerIndex = null
  state.interceptorIndex = null
  state.presserIndex = null
  state.pendingHeader = false
  state.pendingOffside = null
  state.action = 'foul'
  state.foulTimer = 3
  state.foulWaitTimer = 0
  state.activeFoul = {
    key: qf.key,
    side: qf.side,
    foulerIndex: qf.foulerIndex,
    victimIndex: victimIdx,
    incident: qf.foul.incident,
    index: qf.foul.index,
    playerName: qf.foul.playerName,
    card: qf.foul.card,
    booking: qf.foul,
    cardShown: false,
    x: foulX,
    z: foulZ,
  }
  state.completedFoulKey = qf.key
  state.queuedFoul = null
}

export function stepSim3D(
  state: Sim3DState,
  clock: number,
  matchEnd: number,
  nextGoal: Sim3DGoal | null,
  dt = FIXED_DT,
  nextFoul: Sim3DFoul | null = null,
  onFoul?: (foul: Sim3DFoul) => void,
  nextPenalty: Sim3DPenalty | null = null,
  onPenalty?: (penalty: Sim3DPenalty) => void,
): Sim3DGoal | undefined {
  let scored: Sim3DGoal | undefined
  state.simTime += dt
  if (state.action !== 'penalty' && state.action !== 'shot' && !state.penaltyStagedSide) state.penaltyTakerName = ''
  if (state.offsideCooldown > 0) state.offsideCooldown = Math.max(0, state.offsideCooldown - dt)
  if (state.openFoulCooldown > 0) state.openFoulCooldown = Math.max(0, state.openFoulCooldown - dt)
  if (state.lastSaveTimer > 0) state.lastSaveTimer = Math.max(0, state.lastSaveTimer - dt)

  const goalKey = nextGoal && `${nextGoal.event.minute}:${nextGoal.index}`
  if (state.activeGoal && state.activeGoal.key !== state.completedGoalKey &&
      (state.activeGoal.event !== nextGoal?.event || !nextGoal.ready)) {
    state.activeGoal = null
    state.shotWillScore = false
  }
  const foulRestart = state.foulTimer > 0 || state.offsideTimer > 0 || state.action === 'free-kick'
  state.queuedGoal = nextGoal && goalKey && goalKey !== state.completedGoalKey && !state.shotWillScore
    ? {
        ...nextGoal,
        ready: nextGoal.ready && state.action !== 'kickoff' && state.foulTimer <= 0 && state.offsideTimer <= 0 &&
          (state.action !== 'free-kick' || !nextGoal.event.penalty),
        key: goalKey,
        side: eventSide(nextGoal.event, state.home),
      }
    : null

  const penaltyKey = nextPenalty && `${nextPenalty.incident.minute}:${nextPenalty.index}:${nextPenalty.kind}`
  if (nextPenalty && penaltyKey && penaltyKey !== state.completedPenaltyKey &&
      !state.queuedGoal && !state.shotWillScore && state.celebrationTimer <= 0 && !foulRestart) {
    const side = foulTeamSide(nextPenalty.team, state.home)
    if (state.queuedPenalty?.key !== penaltyKey) state.penaltyWaitTimer = 0
    state.queuedPenalty = {
      key: penaltyKey,
      side,
      penalty: { ...nextPenalty, ready: nextPenalty.ready && state.action !== 'kickoff' },
    }
  } else {
    state.queuedPenalty = null
    if (state.foulTimer <= 0) state.penaltyWaitTimer = 0
  }

  const foulKey = nextFoul && `${nextFoul.incident.minute}:${nextFoul.index}`
  if (nextFoul && foulKey && foulKey !== state.completedFoulKey &&
      !state.queuedGoal && !state.queuedPenalty && !state.shotWillScore && state.celebrationTimer <= 0 && !foulRestart) {
    const side = foulTeamSide(nextFoul.team, state.home)
    const foulerIndex = state.queuedFoul?.key === foulKey
      ? state.queuedFoul.foulerIndex
      : resolveFoulerIndex(state, side, nextFoul)
    if (state.queuedFoul?.key !== foulKey) state.foulWaitTimer = 0
    state.queuedFoul = {
      key: foulKey,
      side,
      foulerIndex,
      foul: { ...nextFoul, ready: nextFoul.ready && state.action !== 'kickoff' },
    }
  } else {
    state.queuedFoul = null
    if (state.foulTimer <= 0) state.foulWaitTimer = 0
  }

  if ((clock <= 0 || clock >= matchEnd) && !state.queuedGoal && !state.queuedFoul && !state.queuedPenalty && !state.pendingPenaltyMiss && state.lastSaveTimer <= 0 &&
      !state.shotWillScore && state.celebrationTimer <= 0 && state.foulTimer <= 0 && state.offsideTimer <= 0) {
    state.action = clock <= 0 ? 'kickoff' : 'fulltime'
    return
  }

  const goal = state.queuedGoal
  if (goal?.ready && goal.event.penalty && state.celebrationTimer <= 0 && state.foulTimer <= 0) {
    if (state.penaltyStagedSide === goal.side && state.action !== 'penalty' && state.ballState === 'kickoff-setup') {
      stagePenalty(state, goal.side, 0.45, goal.event.scorer)
    }
  }

  const leftAnchors = teamAnchors(state.leftFormation)
  const rightAnchors = teamAnchors(state.rightFormation)
  const qf = state.queuedFoul
  const qp = state.queuedPenalty
  if (qf?.foul.ready) state.foulWaitTimer += dt
  if (qp?.penalty.ready) state.penaltyWaitTimer += dt

  // The match has another goal or penalty before the result of the one on the spot. Play goes on
  // with it, and the result is acted later like that of a penalty this scene never saw called.
  const stagedGoalReady = Boolean(goal?.ready && goal.event.penalty && goal.side === state.penaltyStagedSide)
  const stagedMissReady = Boolean(qp?.penalty.ready && qp.penalty.kind === 'missed' && qp.side === state.penaltyStagedSide)
  if (state.action === 'penalty' && (goal?.ready || qp?.penalty.ready) && !stagedGoalReady && !stagedMissReady) {
    leavePenalty(state)
  }

  // 1. Goal celebration -> kickoff setup, Offside -> indirect free kick, or Foul stoppage -> free-kick / penalty restart
  if (state.celebrationTimer > 0) {
    state.celebrationTimer -= dt
    stepBallPhysics(state.ball, dt, true)
    if (state.celebrationTimer <= 0) {
      const kickOffSide: 'left' | 'right' = state.activeGoal?.side === 'left' ? 'right' : 'left'
      const [startIdx] = teamRange(kickOffSide)
      state.possession = kickOffSide
      state.carrierIndex = startIdx + 9
      state.targetPlayerIndex = null
      state.interceptorIndex = null
      state.activeGoal = null
      state.shotWillScore = false
      state.isFreeKickGoal = false
      state.ball = createBallPhysics()
      state.ballState = 'kickoff-setup'
      state.kickoffTimer = state.queuedGoal?.ready || clock >= matchEnd - 2 ? 0.28 : 0.85
      state.action = 'kickoff'
      resetPlayersToKickoff(state, kickOffSide)
    }
  } else if (state.offsideTimer > 0) {
    if (state.activeOffside) {
      returnDeadBall(state.ball, state.activeOffside.x, state.activeOffside.z, state.offsideTimer - OFFSIDE_BALL_REST_S, dt)
    }
    state.offsideTimer -= dt
    state.action = 'offside'
    if (state.activeOffside) {
      const defSide: 'left' | 'right' = state.activeOffside.side === 'left' ? 'right' : 'left'
      const dir = defSide === 'left' ? 1 : -1
      const takerIdx = closestOutfieldIndex(state.players, defSide, state.activeOffside.x, state.activeOffside.z)
      const taker = state.players[takerIdx]
      const closeEnough = Math.hypot(taker.x - state.activeOffside.x, taker.z - state.activeOffside.z) <= 1.25
      if (state.offsideTimer <= 0 && closeEnough && state.ball.y <= BALL_RADIUS) {
        taker.vx = 0
        taker.vz = 0
        taker.facing = dir * (Math.PI / 2)
        state.ball = createBallPhysics(state.activeOffside.x, state.activeOffside.z)
        state.possession = defSide
        state.carrierIndex = takerIdx
        state.targetPlayerIndex = null
        state.interceptorIndex = null
        state.presserIndex = null
        state.ballState = 'carried'
        state.action = 'free-kick'
        state.holdTimer = 0.35
        state.activeOffside = null
      } else if (state.offsideTimer <= 0) {
        // Keep waiting smoothly until the taker reaches the offside spot and the ball is on the grass.
        state.offsideTimer = dt
      }
    }
  } else if (state.foulTimer > 0) {
    state.foulTimer -= dt
    if (state.activeFoul && state.activeFoul.card !== 'none' && state.foulTimer < 2.82 && state.foulTimer > 2.7) {
      state.players[state.activeFoul.victimIndex].fallenTimer = 2.0
    }
    if (state.activeFoul && !state.activeFoul.cardShown &&
        ((state.activeFoul.booking && state.foulTimer <= 2) || (state.activeFoul.isPenalty && !state.activeFoul.alreadyCalled && state.foulTimer <= 0.95))) {
      state.activeFoul.cardShown = true
      const { penaltyCall, penaltyGoalSide } = state.activeFoul
      if (penaltyCall && penaltyGoalSide) state.owedPenaltyMinute[penaltyGoalSide] = penaltyCall.incident.minute
      if (state.activeFoul.booking) onFoul?.(state.activeFoul.booking)
    }
    state.ball.vx = 0
    state.ball.vy = 0
    state.ball.vz = 0
    state.ball.y = BALL_RADIUS
    if (state.activeFoul?.isPenalty && state.activeFoul.penaltyGoalSide) {
      const penDir = state.activeFoul.penaltyGoalSide === 'left' ? 1 : -1
      const spotX = penDir * (PITCH_LENGTH_M / 2 - 11)
      const bdx = spotX - state.ball.x
      const bdz = 0 - state.ball.z
      const bdist = Math.hypot(bdx, bdz)
      if (bdist > 0.001) {
        const roll = Math.min(bdist, 12.5 * dt)
        state.ball.x += (bdx / bdist) * roll
        state.ball.z += (bdz / bdist) * roll
      }
    }
    state.action = 'foul'
    if (state.foulTimer <= 0 && state.activeFoul) {
      if (state.activeFoul.isPenalty && state.activeFoul.penaltyGoalSide) {
        const penaltySide = state.activeFoul.penaltyGoalSide
        const penDir = penaltySide === 'left' ? 1 : -1
        const spotX = penDir * (PITCH_LENGTH_M / 2 - 11)
        const spotTakerX = spotX - penDir * 0.65
        const takerIdx = state.activeFoul.penaltyTakerIndex ?? (teamRange(penaltySide)[0] + 9)
        const taker = state.players[takerIdx]
        const takerReady = Math.hypot(taker.x - spotTakerX, taker.z) <= 0.4
        const ballReady = Math.hypot(state.ball.x - spotX, state.ball.z) <= 0.1
        if (takerReady && ballReady) {
          const { penaltyCall, playerName: takerName } = state.activeFoul
          state.players[state.activeFoul.victimIndex].fallenTimer = 0
          state.activeFoul = null
          stagePenalty(state, penaltySide, penaltyCall ? 0.55 : 0.42, takerName, takerIdx)
          if (penaltyCall) onPenalty?.(penaltyCall)
        } else {
          // Wait smoothly until the taker reaches the spot and the ball settles there.
          state.foulTimer = dt
          const victim = state.players[state.activeFoul.victimIndex]
          if (victim !== taker) victim.fallenTimer = Math.max(victim.fallenTimer, dt * 2)
        }
      } else if (state.penaltyStagedSide) {
        // The card stopped play with a penalty on the spot: play restarts with the kick.
        state.players[state.activeFoul.victimIndex].fallenTimer = 0
        state.activeFoul = null
        stagePenalty(state, state.penaltyStagedSide, 0.45, state.penaltyTakerName)
      } else {
        const victimSide: 'left' | 'right' = state.activeFoul.side === 'left' ? 'right' : 'left'
        const dir = victimSide === 'left' ? 1 : -1
        const victim = state.players[state.activeFoul.victimIndex]
        const takerIdx = victim.role === 'gk' ? teamRange(victimSide)[0] + 5 : state.activeFoul.victimIndex
        const taker = state.players[takerIdx]
        victim.fallenTimer = 0
        const desiredX = clamp(state.activeFoul.x - dir * 0.72, -PITCH_LENGTH_M / 2 + 1, PITCH_LENGTH_M / 2 - 1)
        const desiredZ = state.activeFoul.z
        const heldFor = Math.max(0, state.foulWaitTimer - FOUL_TAKER_HELD_AFTER_S)
        if (Math.hypot(taker.x - desiredX, taker.z - desiredZ) <= 0.45 + heldFor * 0.5) {
          taker.vx = 0
          taker.vz = 0
          taker.facing = dir * (Math.PI / 2)
          state.ball = createBallPhysics(state.activeFoul.x, state.activeFoul.z)
          state.possession = victimSide
          state.carrierIndex = takerIdx
          state.targetPlayerIndex = null
          state.interceptorIndex = null
          state.presserIndex = null
          state.ballState = 'carried'
          state.action = 'free-kick'
          state.holdTimer = 0.42
          state.activeFoul = null
        } else {
          // Walk smoothly behind the ball instead of snapping across the pitch.
          state.foulTimer = dt
          state.foulWaitTimer += dt
        }
      }
    }
  } else if (state.ballState === 'kickoff-setup') {
    state.kickoffTimer -= dt
    const allReadyForKickoff = state.players.every((p, idx) => {
      if (idx === state.carrierIndex) return Math.hypot(p.x, p.z) <= 0.9
      const inOwnHalf = p.side === 'left' ? p.x <= 0.15 : p.x >= -0.15
      const gkReady = p.role !== 'gk' || Math.abs(p.x) > PITCH_LENGTH_M / 2 - 12
      return inOwnHalf && gkReady
    })
    if (state.kickoffTimer <= 0 && allReadyForKickoff) {
      state.ballState = 'carried'
      state.holdTimer = 0.3
    }
  } else if (
    qf?.foul.ready &&
    ((state.ballState === 'in-flight' && state.foulWaitTimer >= 1.25) ||
      (state.ballState === 'carried' && state.foulWaitTimer >= 2.5))
  ) {
    if (!isInsideAnyPenaltyBox(state.ball.x, state.ball.z) || state.foulWaitTimer >= 3.6) {
      // Stop play cleanly at the ball without snapping across the pitch or into a box.
      triggerFoulStoppage(state, qf)
    }
  } else if (goal && stagedGoalReady && state.action !== 'penalty' && state.ballState !== 'in-flight') {
    stagePenalty(state, goal.side, 0.45, goal.event.scorer)
  } else if (qp?.penalty.ready && qp.penalty.kind === 'missed' &&
      (state.penaltyStagedSide === qp.side || state.penaltyWaitTimer >= UNCALLED_PENALTY_MAX_WAIT_S) &&
      state.action !== 'penalty' && state.ballState !== 'in-flight') {
    stagePenalty(state, qp.side, 0.48, qp.penalty.takerName)
  } else if (state.ballState === 'carried') {
    const carrier = state.players[state.carrierIndex]

    if (state.action === 'penalty') {
      const penDir = carrier.side === 'left' ? 1 : -1
      const spotX = penDir * (PITCH_LENGTH_M / 2 - 11)
      const bdx = spotX - state.ball.x
      const bdz = 0 - state.ball.z
      const bdist = Math.hypot(bdx, bdz)
      if (bdist > 0.001) {
        const roll = Math.min(bdist, 12.5 * dt)
        state.ball.x += (bdx / bdist) * roll
        state.ball.z += (bdz / bdist) * roll
      }
    }

    // Leave the ball on the spot until a kickoff, free-kick, or penalty is struck.
    if (state.action !== 'kickoff' && state.action !== 'free-kick' && state.action !== 'penalty') {
      state.dribblePhase += dt * 7.5
      const touchLead = 0.56 + Math.abs(Math.sin(state.dribblePhase)) * 0.3
      const footX = carrier.x + Math.sin(carrier.facing) * touchLead
      const footZ = carrier.z + Math.cos(carrier.facing) * touchLead
      state.ball.x += (footX - state.ball.x) * Math.min(1, dt * 18)
      state.ball.z += (footZ - state.ball.z) * Math.min(1, dt * 18)
      state.ball.y = BALL_RADIUS
      state.ball.vx = carrier.vx
      state.ball.vz = carrier.vz
      state.ball.vy = 0
    }

    if (qf?.foul.ready && !isInsideAnyPenaltyBox(state.ball.x, state.ball.z)) {
      const fouler = state.players[qf.foulerIndex]
      const victimSide: 'left' | 'right' = qf.side === 'left' ? 'right' : 'left'
      const distToCarrier = Math.hypot(fouler.x - carrier.x, fouler.z - carrier.z)
      if (carrier.side === victimSide && carrier.role !== 'gk' && distToCarrier <= 2.35) {
        triggerFoulStoppage(state, qf)
      }
    }

    const penGoalPending = Boolean(
      state.queuedGoal?.ready &&
      state.queuedGoal.event.penalty &&
      state.penaltyStagedSide !== state.queuedGoal.side &&
      state.penaltyFoulTriggeredForKey !== state.queuedGoal.key,
    )
    const boxFoulSide: 'left' | 'right' | null = qp?.penalty.ready
      ? pendingPenaltyFoulSide(state)
      : penGoalPending && state.queuedGoal
        ? state.queuedGoal.side
        : null
    if (state.foulTimer <= 0 && boxFoulSide && carrier.side === boxFoulSide && carrier.role !== 'gk' &&
        isBallInOpponentBox(state, boxFoulSide)) {
      const defendSide: 'left' | 'right' = boxFoulSide === 'left' ? 'right' : 'left'
      const foulDefenderIdx = state.presserIndex !== null && state.players[state.presserIndex].side === defendSide
        ? state.presserIndex
        : closestOutfieldIndex(state.players, defendSide, state.ball.x, state.ball.z)
      const foulDefender = state.players[foulDefenderIdx]
      const distToBall = Math.hypot(foulDefender.x - state.ball.x, foulDefender.z - state.ball.z)
      if (foulDefender.tackleCooldown <= 0 && distToBall <= 2.4) {
        const goal = state.queuedGoal
        const penaltyCall = qp?.penalty.kind === 'call' ? qp.penalty : undefined
        const uncalledResult = qp
          ? { key: qp.key, takerName: qp.penalty.takerName, minute: qp.penalty.incident.minute }
          : goal && { key: goal.key, takerName: goal.event.scorer, minute: goal.event.minute }
        triggerPenaltyBoxFoul(
          state,
          boxFoulSide,
          defendSide,
          penaltyCall,
          penaltyCall ? null : uncalledResult,
          penaltyCall ? 1.5 : 0.85,
          foulDefenderIdx,
        )
      }
    }

    if (state.foulTimer <= 0) {
      // Tactical foul outside the box for unassisted goals when a defender is in challenge range.
      const g = state.queuedGoal
      if (g?.ready && canScoreFromFreeKick(state, g) && !g.event.assist && g.side === carrier.side &&
          state.action !== 'free-kick' && state.freeKickGoalSeedKey !== g.key) {
        const dir = carrier.side === 'left' ? 1 : -1
        const depth = carrier.x * dir
        const presser = state.presserIndex !== null ? state.players[state.presserIndex] : null
        const distToPresser = presser ? Math.hypot(presser.x - carrier.x, presser.z - carrier.z) : 99
        if (depth >= 19 && depth <= 33.5 && Math.abs(carrier.z) <= 15 && distToPresser <= 2.2) {
          state.freeKickGoalSeedKey = g.key
          if (nextRand(state) < 0.45) {
            const defendSide: 'left' | 'right' = carrier.side === 'left' ? 'right' : 'left'
            triggerNormalFoul(state, defendSide, state.carrierIndex, 1.1, state.presserIndex ?? undefined)
          }
        }
      }
    }

    if (state.foulTimer <= 0) {
      // Player separation leaves a gap between bodies. A presser reaching in from behind
      // needs room for a full stride when the planned attack needs a turnover.
      const presserIdx = state.presserIndex
      const presser = presserIdx !== null ? state.players[presserIdx] : null
      const pendingBoxSide = pendingPenaltyFoulSide(state)
      const turnoverForGoal = Boolean(state.queuedGoal && state.queuedGoal.side !== carrier.side)
      const turnoverForFoul = Boolean(qf && qf.side === carrier.side)
      const turnoverForPenalty = Boolean(pendingBoxSide && pendingBoxSide !== carrier.side)
      const suppressTurnover = Boolean(
        (qf && qf.side !== carrier.side) ||
        (qp && qp.side === carrier.side) ||
        (pendingBoxSide && pendingBoxSide === carrier.side),
      )
      const tackleRadius = turnoverForGoal || turnoverForFoul || turnoverForPenalty ? 2.15 : 0.82
      if (
        presser &&
        presserIdx !== null &&
        presser.tackleCooldown <= 0 &&
        state.action !== 'kickoff' &&
        state.action !== 'free-kick' &&
        state.action !== 'penalty' &&
        carrier.role !== 'gk' &&
        !suppressTurnover &&
        !(state.queuedGoal && state.queuedGoal.side === carrier.side)
      ) {
        const distToBall = Math.hypot(presser.x - state.ball.x, presser.z - state.ball.z)
        if (distToBall <= tackleRadius) {
          const oppGoalDir = carrier.side === 'left' ? 1 : -1
          const outsideOwnAndOppBox = Math.abs(carrier.x) < PITCH_LENGTH_M / 2 - 17.5
          if (!state.queuedGoal && !qf && !qp && outsideOwnAndOppBox && state.openFoulCooldown <= 0 &&
              carrier.x * oppGoalDir > -10 && nextRand(state) < 0.16) {
            triggerNormalFoul(state, presser.side, state.carrierIndex, 1.35, presserIdx)
          } else {
            carrier.tackleCooldown = 1.35
            state.carrierIndex = presserIdx
            state.possession = presser.side
            state.action = 'interception'
            state.holdTimer = state.queuedGoal?.side === presser.side ? 0.22 : 0.55
          }
        }
      }

      if (state.foulTimer <= 0) {
        const activePresserDist = presser ? Math.hypot(presser.x - carrier.x, presser.z - carrier.z) : 99
        if (state.action === 'penalty') {
          const penDir = carrier.side === 'left' ? 1 : -1
          const spotX = penDir * (PITCH_LENGTH_M / 2 - 11)
          const spotTakerX = spotX - penDir * 0.65
          const takerReady = Math.hypot(carrier.x - spotTakerX, carrier.z) <= 0.45
          const ballReady = Math.hypot(state.ball.x - spotX, state.ball.z) <= 0.1
          if (takerReady && ballReady) {
            state.holdTimer -= dt
          } else {
            state.holdTimer = Math.max(state.holdTimer, dt)
          }
        } else {
          state.holdTimer -= activePresserDist < 2.6 && state.action !== 'free-kick' ? dt * 2.1 : dt
        }

        if (state.holdTimer <= 0 && state.lastSaveTimer <= 0) {
          if (qf?.foul.ready && carrier.side !== qf.side && carrier.role === 'gk') {
            const [startIdx] = teamRange(carrier.side)
            const mate = state.players[startIdx + 2]
            sendGroundPass(state, state.carrierIndex, startIdx + 2, mate.x, mate.z, 'short-pass', 11.5, false)
          } else {
            makeCarrierDecision(state)
          }
        }
      }
    }
  } else if (state.ballState === 'in-flight') {
    const activeGoal = state.activeGoal
    const goalDir = activeGoal?.side === 'right' ? -1 : 1
    const goalLine = PITCH_LENGTH_M / 2 + BALL_RADIUS
    const beforeLine = state.ball.x * goalDir < goalLine
    stepBallPhysics(state.ball, dt, state.shotWillScore)
    state.flightTimer -= dt
    let offsideWhistled = false
    if (activeGoal && beforeLine && state.ball.x * goalDir >= goalLine &&
        Math.abs(state.ball.z) + BALL_RADIUS <= 3.66 && state.ball.y + BALL_RADIUS <= 2.62) {
      if (state.pendingOffside && state.pendingOffside.side === activeGoal.side) {
        callOffsideWhistle(state, state.pendingOffside)
        offsideWhistled = true
      } else {
        state.ballState = 'in-net'
        state.action = 'goal'
        state.completedGoalKey = activeGoal.key
        state.celebrationTimer = clock >= matchEnd - 1 ? 0.9 : 1.35
        const [startIdx, endIdx] = teamRange(activeGoal.side)
        for (let i = startIdx + 6; i < endIdx; i++) state.players[i].celebrating = true
        scored = activeGoal
      }
    }

    // Offside flag triggers while the pass travels toward the offside attacker.
    if (!scored && !offsideWhistled && state.pendingOffside) {
      state.pendingOffside.triggerIn -= dt
      if (state.pendingOffside.triggerIn <= 0) {
        callOffsideWhistle(state, state.pendingOffside)
        offsideWhistled = true
      }
    }

    // Real physical mid-flight pass interception!
    // Requires: (1) defender is facing/reading the ball (never steals with back turned),
    // (2) ball is at playable height (<= 1.05m) and > 3.2m from passer,
    // (3) defender physically reaches within 0.65m of the ball.
    // Fast passes (> 13 m/s) deflect realistically off the defender's boot instead of gluing to 0 speed!
    let physicallyIntercepted = false
    if (!scored && !offsideWhistled && !state.shotWillScore && state.queuedGoal?.side !== state.possession &&
        !(state.queuedFoul && state.queuedFoul.side !== state.possession) &&
        state.action !== 'shot' && state.ball.y <= 1.05 && state.foulTimer <= 0) {
      const passer = state.players[state.passerIndex]
      const distFromPasser = Math.hypot(state.ball.x - passer.x, state.ball.z - passer.z)
      if (distFromPasser > 3.2) {
        const oppSide: 'left' | 'right' = passer.side === 'left' ? 'right' : 'left'
        const [oppStart, oppEnd] = teamRange(oppSide)
        const ballSpeed = Math.hypot(state.ball.vx, state.ball.vz)
        for (let i = oppStart; i < oppEnd; i++) {
          const opp = state.players[i]
          if (opp.tackleCooldown > 0) continue
          const toBallX = state.ball.x - opp.x
          const toBallZ = state.ball.z - opp.z
          const d = Math.hypot(toBallX, toBallZ)
          if (d >= 0.65 || d < 0.001) continue

          // Facing check: defender must be oriented toward the incoming ball (dot > 0.2)
          const faceX = Math.sin(opp.facing)
          const faceZ = Math.cos(opp.facing)
          const facingDot = (faceX * toBallX + faceZ * toBallZ) / d
          if (facingDot < 0.2) continue

          opp.kickTimer = 0.22 // leg extension to cut/block the pass
          passer.tackleCooldown = 1.1
          state.possession = opp.side
          state.interceptorIndex = null
          state.pendingHeader = false
          state.pendingOffside = null

          if (ballSpeed > 13 && opp.role !== 'gk') {
            // Realistic block/deflection: ball ricochets 2.8m ahead of the defender who steps onto it
            const oppDir = opp.side === 'left' ? 1 : -1
            const deflectX = clamp(opp.x + oppDir * 2.8, -48, 48)
            const deflectZ = clamp(opp.z + (state.ball.vz > 0 ? 1.1 : -1.1), -30, 30)
            const dur = launchGroundPass(state.ball, deflectX, deflectZ, 3.5)
            state.passerIndex = i
            state.targetPlayerIndex = i
            state.passDestX = deflectX
            state.passDestZ = deflectZ
            state.flightTimer = Math.min(0.36, dur)
            state.ballState = 'in-flight'
            state.action = 'interception'
          } else {
            // Clean cushioned control on a slower pass
            state.carrierIndex = i
            state.targetPlayerIndex = null
            state.ballState = 'carried'
            state.action = opp.role === 'gk' ? 'save' : 'interception'
            state.holdTimer = state.queuedGoal?.side === opp.side ? 0.25 : 0.65
          }
          physicallyIntercepted = true
          break
        }
      }
    }

    if (!scored && !offsideWhistled && !physicallyIntercepted) {
      const targetPlayer = state.targetPlayerIndex !== null ? state.players[state.targetPlayerIndex] : null
      if (state.pendingHeader && targetPlayer && state.flightTimer < 0.2 &&
          Math.hypot(targetPlayer.x - state.ball.x, targetPlayer.z - state.ball.z) < 2) {
        targetPlayer.jumpTimer = 0.48
      }
      const headerContact = state.pendingHeader && targetPlayer !== null && state.flightTimer <= 0.06 &&
        Math.hypot(targetPlayer.x - state.ball.x, targetPlayer.z - state.ball.z) < 1.4 &&
        state.ball.y > 1.4 && state.ball.y < 2.9
      const earlyClaim =
        !state.pendingHeader &&
        !state.shotWillScore &&
        targetPlayer !== null &&
        state.ball.y <= BALL_RADIUS + 0.35 &&
        Math.hypot(targetPlayer.x - state.ball.x, targetPlayer.z - state.ball.z) < 0.85

      if (headerContact || state.flightTimer <= 0 || earlyClaim) {
        if (state.pendingOffside && state.targetPlayerIndex === state.pendingOffside.playerIndex) {
          callOffsideWhistle(state, state.pendingOffside)
        } else {
          state.interceptorIndex = null
          if (headerContact && state.targetPlayerIndex !== null) {
            const headerPlayer = state.players[state.targetPlayerIndex]
            const dir = headerPlayer.side === 'left' ? 1 : -1
            headerPlayer.jumpTimer = 0.48
            state.pendingHeader = false
            state.carrierIndex = state.targetPlayerIndex

            if (state.queuedGoal?.ready && !state.queuedGoal.event.penalty && state.queuedGoal.side === headerPlayer.side) {
              executeGoalFinish(state, state.carrierIndex, state.queuedGoal, true)
            } else {
              const oppKeeperIdx = headerPlayer.side === 'left' ? 11 : 0
              const keeper = state.players[oppKeeperIdx]
              const saveX = dir * (PITCH_LENGTH_M / 2 - 2.2)
              launchBallToTarget(state.ball, saveX, 1.15, keeper.z, 0.42, 0.45, 0)
              state.targetPlayerIndex = oppKeeperIdx
              state.passDestX = saveX
              state.passDestZ = keeper.z
              state.flightTimer = 0.42
              state.action = 'header'
              triggerKeeperDive(state, headerPlayer.side === 'left' ? 'right' : 'left', keeper.z)
            }
          } else if (state.pendingHeader) {
            // An overhit cross keeps travelling until somebody can control it on the grass.
            state.pendingHeader = false
            state.flightTimer = 0.35
          } else if (state.shotWillScore) {
            // The ball can still be travelling as the nominal flight elapses.
            // Only an actual crossing starts the celebration.
            state.flightTimer = dt
          } else if (state.targetPlayerIndex !== null) {
            const receiver = state.players[state.targetPlayerIndex]
            state.carrierIndex = state.targetPlayerIndex
            state.possession = receiver.side
            state.targetPlayerIndex = null
            state.ballState = 'carried'
            state.action = receiver.role === 'gk' ? 'save' : 'dribble'
            if (state.pendingPenaltyMiss && receiver.role === 'gk') {
              const missed = state.pendingPenaltyMiss
              state.pendingPenaltyMiss = null
              // A solo broadcast acts the last minute with its clock still on the one before.
              if (Math.max(clock, missed.incident.minute) >= matchEnd) state.lastSaveTimer = PENALTY_SAVE_HOLD_S
              onPenalty?.(missed)
            }
            state.holdTimer = state.queuedGoal?.side === receiver.side
              ? 0.22
              : receiver.role === 'gk'
                ? 0.35
                : 0.14 + nextRand(state) * 0.14
          } else {
            state.ballState = 'carried'
            state.action = 'dribble'
            state.holdTimer = 0.3
          }
        }
      }
    }
  }

  // Pick single active presser on the defending team
  const defendingSide: 'left' | 'right' = state.possession === 'left' ? 'right' : 'left'
  const [defStart, defEnd] = teamRange(defendingSide)
  let presserIdx = defStart + 1
  let bestPresserDist = Infinity
  for (let i = defStart + 1; i < defEnd; i++) {
    if (state.players[i].tackleCooldown > 0) continue
    const d = Math.hypot(state.players[i].x - state.ball.x, state.players[i].z - state.ball.z)
    if (d < bestPresserDist) {
      bestPresserDist = d
      presserIdx = i
    }
  }
  if (state.queuedFoul && state.queuedFoul.side === defendingSide && state.ballState === 'carried') {
    presserIdx = state.queuedFoul.foulerIndex
  }
  state.presserIndex =
    state.celebrationTimer > 0 || state.foulTimer > 0 || state.offsideTimer > 0 ||
    state.action === 'kickoff' || state.action === 'penalty' || state.ballState === 'in-flight'
      ? null
      : presserIdx

  const carrier = state.players[state.carrierIndex]
  const attackDir = state.possession === 'left' ? 1 : -1
  const crossingAttack = Math.abs(carrier.z) > 16 && carrier.x * attackDir > 15 || state.action === 'cross'
  const freeKickDepth = state.ball.x * attackDir
  const directFreeKickWall = (state.action === 'free-kick' || (state.action === 'foul' && !state.activeFoul?.isPenalty)) &&
    freeKickDepth >= 18 && freeKickDepth <= 36 && Math.abs(state.ball.z) <= 17
  const penaltySetup = state.action === 'penalty' || Boolean(state.activeFoul?.isPenalty && state.foulTimer > 0)

  for (let i = 0; i < 22; i++) {
    const p = state.players[i]
    if (p.kickTimer > 0) p.kickTimer = Math.max(0, p.kickTimer - dt)
    if (p.jumpTimer > 0) p.jumpTimer = Math.max(0, p.jumpTimer - dt)
    if (p.tackleTimer > 0) p.tackleTimer = Math.max(0, p.tackleTimer - dt)
    if (p.fallenTimer > 0) p.fallenTimer = Math.max(0, p.fallenTimer - dt)
    if (p.tackleCooldown > 0) p.tackleCooldown = Math.max(0, p.tackleCooldown - dt)
    if (p.diveTimer > 0) {
      p.diveTimer = Math.max(0, p.diveTimer - dt)
      if (p.diveTimer === 0) p.diveDir = 0
    }

    const isLeft = p.side === 'left'
    const dir = isLeft ? 1 : -1
    const hasPoss = state.possession === p.side
    const anchor = isLeft ? leftAnchors[p.slotIndex] : rightAnchors[p.slotIndex]
    const baseX = isLeft ? anchor.x : -anchor.x
    const baseZ = isLeft ? anchor.z : -anchor.z

    let targetX: number
    let targetZ: number
    let speedCap = 6.0

    const foulTakerIdx = state.activeFoul && !state.activeFoul.isPenalty
      ? (state.players[state.activeFoul.victimIndex].role === 'gk'
          ? teamRange(state.activeFoul.side === 'left' ? 'right' : 'left')[0] + 5
          : state.activeFoul.victimIndex)
      : -1
    const penWalkTakerIdx = state.activeFoul?.isPenalty && state.activeFoul.penaltyGoalSide
      ? (state.activeFoul.penaltyTakerIndex ?? (teamRange(state.activeFoul.penaltyGoalSide)[0] + 9))
      : -1
    if (state.foulTimer > 0 && state.activeFoul?.isPenalty && state.activeFoul.penaltyGoalSide &&
        (i === penWalkTakerIdx || i === state.activeFoul.victimIndex || i === state.activeFoul.foulerIndex)) {
      const penDir = state.activeFoul.penaltyGoalSide === 'left' ? 1 : -1
      const spotX = penDir * (PITCH_LENGTH_M / 2 - 11)
      if (i === penWalkTakerIdx && p.fallenTimer <= 0) {
        targetX = spotX - penDir * 0.65
        targetZ = 0
        speedCap = 12.0
      } else {
        targetX = p.x
        targetZ = p.z
        speedCap = 0
      }
    } else if (state.foulTimer > 0 && state.activeFoul && !state.activeFoul.isPenalty &&
        (i === foulTakerIdx || i === state.activeFoul.victimIndex || i === state.activeFoul.foulerIndex)) {
      const victimSide: 'left' | 'right' = state.activeFoul.side === 'left' ? 'right' : 'left'
      const foulDir = victimSide === 'left' ? 1 : -1
      if (i === foulTakerIdx && p.fallenTimer <= 0) {
        targetX = clamp(state.activeFoul.x - foulDir * 0.72, -PITCH_LENGTH_M / 2 + 1, PITCH_LENGTH_M / 2 - 1)
        targetZ = state.activeFoul.z
        speedCap = 7.2
      } else {
        targetX = p.x
        targetZ = p.z
        speedCap = 0
      }
    } else if (state.offsideTimer > 0 && state.activeOffside) {
      const defSide: 'left' | 'right' = state.activeOffside.side === 'left' ? 'right' : 'left'
      const defDir = defSide === 'left' ? 1 : -1
      const takerIdx = closestOutfieldIndex(state.players, defSide, state.activeOffside.x, state.activeOffside.z)
      if (i === takerIdx) {
        targetX = clamp(state.activeOffside.x - defDir * 0.72, -PITCH_LENGTH_M / 2 + 1, PITCH_LENGTH_M / 2 - 1)
        targetZ = state.activeOffside.z
        speedCap = 9.2
      } else {
        targetX = p.x
        targetZ = p.z
        speedCap = 0
      }
    } else if (state.ballState === 'kickoff-setup') {
      const kp = kickoffTargetPos(anchor, p.side, p.slotIndex, state.possession)
      targetX = kp.x
      targetZ = kp.z
      speedCap = 12.5
    } else if (p.celebrating) {
      targetX = dir * 44
      targetZ = p.z >= 0 ? 24 : -24
      speedCap = 6.4
    } else if (p.role === 'gk') {
      const goalX = isLeft ? -PITCH_LENGTH_M / 2 + 1.1 : PITCH_LENGTH_M / 2 - 1.1
      const ballDepth = clamp(((state.ball.x - goalX) * dir) / 48, 0, 1)
      targetX = penaltySetup && !hasPoss ? goalX : goalX + dir * (1.2 + ballDepth * 4.6)
      targetZ = penaltySetup && !hasPoss ? 0 : clamp(state.ball.z * 0.22, -5.0, 5.0)
      speedCap = 5.2
    } else if (i === state.carrierIndex && state.ballState === 'carried') {
      if (state.action === 'penalty') {
        const penDir = p.side === 'left' ? 1 : -1
        targetX = penDir * (PITCH_LENGTH_M / 2 - 11) - penDir * 0.65
        targetZ = 0
        speedCap = 12.0
      } else if (state.action === 'kickoff' || state.action === 'free-kick') {
        targetX = p.x
        targetZ = p.z
      } else {
        const pr = state.presserIndex !== null ? state.players[state.presserIndex] : null
        const suppressEvade = Boolean(qf?.foul.ready && qf.side !== p.side)
        const evadeZ = !suppressEvade && pr && Math.hypot(pr.x - p.x, pr.z - p.z) < 7
          ? (p.z >= pr.z ? 4.5 : -4.5)
          : (Math.abs(p.z) > 18 && p.x * dir > 30 ? -p.z * 0.35 : 0)
        if (state.queuedGoal?.side === p.side || pendingPenaltyFoulSide(state) === p.side) {
          targetX = dir * 42
          targetZ = Math.abs(p.z) > 15 && p.x * dir < 34 ? p.z * 0.65 : clamp(p.z, -10, 10)
          speedCap = 8.4
        } else if (qf?.foul.ready && qf.side !== p.side && isInsideAnyPenaltyBox(p.x, p.z)) {
          // Move play naturally outside the box so non-penalty card fouls never stall inside.
          targetX = clamp(p.x - Math.sign(p.x || 1) * 14, -33, 33)
          targetZ = clamp(p.z, -24, 24)
          speedCap = 7.2
        } else {
          targetX = clamp(p.x + dir * 10, -45, 45)
          targetZ = clamp(p.z + evadeZ, -29, 29)
          speedCap = state.queuedGoal?.ready || state.queuedFoul?.foul.ready || penaltyWinBackSide(state) ? 3 : 6.4
        }
      }
    } else if (i === state.targetPlayerIndex && state.ballState === 'in-flight') {
      // Receiver steps actively toward the incoming ball (doesn't wait flat-footed behind a defender)
      targetX = state.passDestX + (state.pendingHeader ? 0 : (state.ball.x - state.passDestX) * 0.12)
      targetZ = state.passDestZ + (state.pendingHeader ? 0 : (state.ball.z - state.passDestZ) * 0.12)
      speedCap = 7.9
    } else if (i === state.interceptorIndex && state.ballState === 'in-flight') {
      // Single reading defender steps across to try to cut out the pass along its true lane!
      targetX = state.interceptPointX
      targetZ = state.interceptPointZ
      speedCap = 8.0
    } else if (i === state.presserIndex) {
      // Active presser closes right onto the ball to attempt a real physical tackle
      const anticipatingGoal = state.queuedGoal?.side === p.side || penaltyWinBackSide(state) === p.side
      const penCallAttackSide = pendingPenaltyFoulSide(state)
      const ballInPenBox = penCallAttackSide ? isBallInOpponentBox(state, penCallAttackSide) : false
      const closingForPenFoul = Boolean(penCallAttackSide && penCallAttackSide !== p.side && ballInPenBox)
      const holdBackForPenEntry = Boolean(penCallAttackSide && penCallAttackSide !== p.side && !ballInPenBox && state.possession === penCallAttackSide)
      const closingForFoul = Boolean(qf && (qf.side === p.side ? qf.foul.ready : true)) || closingForPenFoul
      targetX = state.ball.x + (anticipatingGoal ? state.ball.vx * 0.18 : 0)
      targetZ = state.ball.z + (anticipatingGoal ? state.ball.vz * 0.18 : 0)
      speedCap = anticipatingGoal ? 9.2 : closingForFoul ? 11.4 : holdBackForPenEntry ? 5.2 : 7.3
    } else if (qf?.foul.ready && i === qf.foulerIndex && state.foulTimer <= 0 && state.offsideTimer <= 0 && state.celebrationTimer <= 0 && qf.side !== state.possession) {
      targetX = state.ball.x
      targetZ = state.ball.z
      speedCap = 11.4
    } else if (penaltySetup) {
      // Clear the penalty box & arc while the penalty kick is lined up.
      const penDir = state.possession === 'left' ? 1 : -1
      const boxEdge = penDir * (PITCH_LENGTH_M / 2 - 18.2)
      targetX = penDir === 1 ? Math.min(boxEdge, clamp(baseX + 12, -10, boxEdge)) : Math.max(boxEdge, clamp(baseX - 12, boxEdge, 10))
      targetZ = clamp(baseZ * 0.75, -18, 18)
      speedCap = 7.5
    } else if (directFreeKickWall && !hasPoss && (p.slotIndex === 2 || p.slotIndex === 3 || p.slotIndex === 6)) {
      // 3-player defensive wall 9.15m between the free kick and the goal mouth.
      const wallSlot = p.slotIndex === 2 ? -1 : p.slotIndex === 3 ? 0 : 1
      const goalX = attackDir * (PITCH_LENGTH_M / 2)
      const dxGoal = goalX - state.ball.x
      const dzGoal = 0 - state.ball.z
      const distGoal = Math.max(1, Math.hypot(dxGoal, dzGoal))
      const ux = dxGoal / distGoal
      const uz = dzGoal / distGoal
      targetX = clamp(state.ball.x + ux * 9.15 - uz * wallSlot * 0.9, -46, 46)
      targetZ = clamp(state.ball.z + uz * 9.15 + ux * wallSlot * 0.9, -20, 20)
      speedCap = 7.8
    } else {
      const styleShift = (isLeft ? state.leftStyleBias : state.rightStyleBias) * dir
      const urgentAttack = state.queuedGoal?.side === p.side ? 11 * dir : 0
      const possShift = (hasPoss ? 6.0 : -6.0) * dir
      const widthScale = hasPoss ? 1.05 : 0.72
      const mobility = p.role === 'def' ? 0.56 : p.role === 'mid' ? 0.84 : 0.98
      const overlapRun = hasPoss && state.ball.x * dir > 6 && (p.role === 'att' || (p.role === 'def' && Math.abs(baseZ) > 18))
        ? 6.5 * dir
        : 0
      targetX = clamp(baseX + (state.ball.x * 0.46 + possShift + styleShift + urgentAttack) * mobility + overlapRun, -47, 47)
      targetZ = clamp(baseZ * widthScale + state.ball.z * 0.22, -30, 30)
      const setPieceSetup = state.action === 'foul' || state.action === 'free-kick'
      if (setPieceSetup && hasPoss && (p.role === 'att' || p.role === 'mid')) {
        const minAhead = p.role === 'att' ? 14 : 6
        targetX = clamp(dir * Math.max(targetX * dir, state.ball.x * dir + minAhead), -45, 45)
        if (state.ball.x * dir > 16 && p.role === 'att') {
          targetX = clamp(dir * Math.max(state.ball.x * dir + 10, 34), -43, 43)
          targetZ = p.slotIndex === 9 ? 0 : Math.sign(baseZ || 1) * 7
        }
      } else if (hasPoss && crossingAttack && p.role === 'att' && Math.sign(baseZ) !== Math.sign(carrier.z)) {
        targetX = dir * (p.slotIndex === 9 ? 39 : 36)
        targetZ = p.slotIndex === 9 ? 0 : Math.sign(baseZ) * 6
      } else if (hasPoss && Math.abs(baseZ) > 16 && p.role !== 'def') {
        targetX = clamp(targetX + dir * 6, -44, 44)
        targetZ = Math.sign(baseZ) * 24
      } else if (!hasPoss && p.role === 'def') {
        // Keep a compact back line between the ball and the goal.
        targetX = dir * clamp(state.ball.x * dir - 12, -43, -12)
        targetZ = clamp(baseZ * 0.65 + state.ball.z * 0.18, -24, 24)
      }
      if (hasPoss && p.role === 'att' && !setPieceSetup && !state.queuedFoul && !qp) {
        // Hold runs near the offside line (and strictly onside during goal build-up).
        const oppLineX = computeOffsideLineX(state.players, p.side)
        const allowBurst = !state.queuedGoal && Math.sin(state.simTime * 0.85 + p.slotIndex * 2.3) > 0.72 && state.ball.x * dir > -8
        const onsideRef = state.queuedGoal ? Math.max(oppLineX * dir, state.ball.x * dir) : oppLineX * dir
        const lineCap = onsideRef + (allowBurst ? 1.5 : -0.6)
        if (targetX * dir > lineCap && lineCap > 0) targetX = dir * clamp(lineCap, -45, 45)
      }
      speedCap = setPieceSetup && hasPoss && (p.role === 'att' || p.role === 'mid')
        ? 7.4
        : hasPoss && p.role === 'att'
          ? 7.2
          : 5.8
    }

    const dx = targetX - p.x
    const dz = targetZ - p.z
    const dist = Math.hypot(dx, dz)
    const desiredSpeed = dist > 0.12 ? Math.min(speedCap, dist * 3.4) : 0
    const desiredVx = dist > 0.12 ? (dx / dist) * desiredSpeed : 0
    const desiredVz = dist > 0.12 ? (dz / dist) * desiredSpeed : 0

    p.vx += (desiredVx - p.vx) * Math.min(1, dt * 8.5)
    p.vz += (desiredVz - p.vz) * Math.min(1, dt * 8.5)
    p.x = clamp(p.x + p.vx * dt, -PITCH_LENGTH_M / 2 + 0.6, PITCH_LENGTH_M / 2 - 0.6)
    p.z = clamp(p.z + p.vz * dt, -PITCH_WIDTH_M / 2 + 0.6, PITCH_WIDTH_M / 2 - 0.6)

    if (p.kickTimer <= 0) {
      const speed = Math.hypot(p.vx, p.vz)
      const keepBallFacing = speed <= 0.22 || (p.role === 'gk' && speed < 2.2)
      const desiredFacing = keepBallFacing
        ? Math.atan2(state.ball.x - p.x, state.ball.z - p.z)
        : Math.atan2(p.vx, p.vz)
      let diff = desiredFacing - p.facing
      while (diff > Math.PI) diff -= Math.PI * 2
      while (diff < -Math.PI) diff += Math.PI * 2
      p.facing += diff * Math.min(1, dt * (speed > 0.35 ? 18 : 11))
    }
  }

  applyPlayerSeparation(state.players)
  if (state.offsideTimer <= 0) {
    state.offsideLineX = computeOffsideLineX(state.players, state.possession)
  }
  return scored
}
