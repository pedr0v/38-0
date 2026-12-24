import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import * as THREE from 'three'
import { afterBroadcastFrame } from './afterBroadcastFrame'
import { CLUB_KIT_PATTERNS } from '../clubKit'
import { goalkeeperMatchKits, type MatchKit } from '../match3d/kits'
import type { MatchIncident } from '../engine/roster'
import type { GoalEvent } from '../engine/season'
import type { PlayStyle } from '../engine/sim'
import { L } from '../i18n'
import { BALL_RADIUS, FIXED_DT } from '../match3d/physics'
import {
  cancelPenalty,
  PENALTY_SAVE_HOLD_S,
  createSim3DState,
  stepSim3D,
  updateSim3DTactics,
  type ActiveSim3DFoul,
  type ActiveSim3DOffside,
  type Sim3DAction,
  type Sim3DFoul,
  type Sim3DGoal,
  type Sim3DPenalty,
  type Sim3DPlayer,
  type Sim3DState,
} from '../match3d/sim3d'
import { cappedPixelRatio } from '../match3d/pixelRatio'
import { createPeriodEnding, periodClock, stepPeriodEnding, type PeriodEnding, type PeriodEndRequest } from '../match3d/period'
import { broadcastCameraTarget, PENALTY_ARC_ANGLE, PITCH_LENGTH_M, PITCH_WIDTH_M, type WorldPoint } from '../match3d/support'
import './MatchPitch3D.css'

type CameraMode = 'tv' | 'tactical' | 'goal'

type PlayerNames = readonly (string | undefined)[]

interface Props {
  nextGoal: Sim3DGoal | null
  nextFoul?: Sim3DFoul | null
  nextPenalty?: Sim3DPenalty | null
  periodEnd?: PeriodEndRequest | null
  // The goals and incidents of the match. A new list of goals means the rest of the match was drawn
  // again after a line-up or formation change. A penalty on the pitch goes on only when it is still
  // in one of the two lists.
  events?: readonly GoalEvent[]
  incidents?: readonly MatchIncident[]
  clock: number
  clockLabel?: string
  onAddedTimeChange?: (minute: number, label: string) => void
  matchEnd: number
  halftime?: boolean
  secondHalf?: boolean
  home: boolean
  kits?: readonly [MatchKit, MatchKit]
  leftName: string
  rightName: string
  leftGoals: number
  rightGoals: number
  onScreen?: boolean
  paused?: boolean
  speed?: 'normal' | 'fast'
  seed?: number
  formationId?: string
  style?: PlayStyle
  // By slot of the formation; an empty slot (a man down after a red card, an injury or an arrest) has no name.
  userPlayerNames?: PlayerNames
  isReplay?: boolean
  syncLiveMoments?: boolean
  isBroadcastOverlayPending?: () => boolean
  onReady: () => void
  onUnavailable: (reason: 'renderer' | 'context-lost' | 'scene-load') => void
  onSecondHalfKickoff?: () => void
  onPeriodEnd?: (request: PeriodEndRequest) => void
  onGoal?: (goal: Sim3DGoal, presented?: Promise<boolean | void>) => void
  onFoul?: (foul: Sim3DFoul) => void
  onPenalty?: (penalty: Sim3DPenalty, presented?: Promise<boolean | void>) => void
  // The penalty banner appeared: from here on the player knows about the kick.
  onPenaltyCalled?: (call: MatchIncident) => void
  onReplayAvailable: (minute: number | null) => void
  onReplayEnd: () => void
}

const actionLabel = (action: Sim3DAction): string => {
  switch (action) {
    case 'short-pass': return L('Passe curto', 'Short pass', 'Pase corto')
    case 'through-ball': return L('Enfiada', 'Through ball', 'Pase filtrado')
    case 'switch': return L('Inversão', 'Switch of play', 'Cambio de frente')
    case 'cross': return L('Cruzamento', 'Cross', 'Centro')
    case 'header': return L('Cabeçada', 'Header', 'Cabezazo')
    case 'shot': return L('Finalização', 'Shot on goal', 'Remate')
    case 'save': return L('Defesa do goleiro', 'Keeper save', 'Atajada')
    case 'interception': return L('Interceptação', 'Interception', 'Intercepción')
    case 'offside': return L('Impedimento!', 'Offside!', '¡Fuera de juego!')
    case 'foul': return L('Falta cometida!', 'Foul committed!', '¡Falta cometida!')
    case 'free-kick': return L('Cobrança de falta', 'Free kick', 'Tiro libre')
    case 'penalty': return L('Pênalti!', 'Penalty!', '¡Penal!')
    case 'goal': return L('GOL!', 'GOAL!', '¡GOL!')
    case 'dribble': return L('Condução', 'Dribble', 'Conducción')
    case 'kickoff': return L('Saída de bola', 'Kick-off', 'Saque inicial')
    case 'halftime': return L('Apito de intervalo', 'Half-time whistle', 'Silbato de descanso')
    case 'fulltime': return L('Fim de jogo', 'Full-time', 'Final')
  }
}

interface PlayerRig {
  root: THREE.Group
  leftLeg: THREE.Group
  leftKnee: THREE.Group
  rightLeg: THREE.Group
  rightKnee: THREE.Group
  leftArm: THREE.Group
  leftElbow: THREE.Group
  rightArm: THREE.Group
  rightElbow: THREE.Group
  torso: THREE.Group
  stridePhase: number
  facing: number
  prevX: number
  prevZ: number
}

interface KitColors {
  shirt: number
  shorts: number
  socks: number
  skin: number
  hair: number
}

const SKIN_TONES = [0xf1c27d, 0xe0ac69, 0xc68642, 0x8d5524, 0xffdbac]
const HAIR_COLORS = [0x1c1917, 0x3b2f2f, 0x4a3728, 0x0f0f0f, 0x713f12]

// `instanceof THREE.Mesh` narrows to Mesh<any, any>; this keeps the default geometry and material types.
function isMesh(obj: THREE.Object3D): obj is THREE.Mesh {
  return obj instanceof THREE.Mesh
}

function createPitchTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas')
  canvas.width = 1024
  canvas.height = 664
  const ctx = canvas.getContext('2d')!

  // Mowed grass stripes
  const stripes = 14
  const stripeW = canvas.width / stripes
  for (let i = 0; i < stripes; i++) {
    ctx.fillStyle = i % 2 === 0 ? '#2b7a3d' : '#318944'
    ctx.fillRect(i * stripeW, 0, stripeW + 1, canvas.height)
  }

  // Subtle turf grain
  ctx.fillStyle = 'rgba(255,255,255,0.03)'
  for (let y = 0; y < canvas.height; y += 6) {
    ctx.fillRect(0, y, canvas.width, 2)
  }

  // Crisp white pitch lines
  const pad = 28
  const w = canvas.width - pad * 2
  const h = canvas.height - pad * 2
  const cx = canvas.width / 2
  const cy = canvas.height / 2
  const sx = w / PITCH_LENGTH_M
  const sy = h / PITCH_WIDTH_M

  ctx.strokeStyle = 'rgba(255,255,255,0.92)'
  ctx.fillStyle = 'rgba(255,255,255,0.92)'
  ctx.lineWidth = 3.2

  // Outer boundary & halfway line
  ctx.strokeRect(pad, pad, w, h)
  ctx.beginPath()
  ctx.moveTo(cx, pad)
  ctx.lineTo(cx, pad + h)
  ctx.stroke()

  // Center circle & spot
  ctx.beginPath()
  ctx.arc(cx, cy, 9.15 * sx, 0, Math.PI * 2)
  ctx.stroke()
  ctx.beginPath()
  ctx.arc(cx, cy, 4, 0, Math.PI * 2)
  ctx.fill()

  // Penalty boxes, 6-yard boxes, penalty spots & arcs
  const penW = 16.5 * sx
  const penH = 40.32 * sy
  const sixW = 5.5 * sx
  const sixH = 18.32 * sy
  const spotDist = 11 * sx
  const arcX = 9.15 * sx
  const arcY = 9.15 * sy

  // Left side
  ctx.strokeRect(pad, cy - penH / 2, penW, penH)
  ctx.strokeRect(pad, cy - sixH / 2, sixW, sixH)
  ctx.beginPath()
  ctx.arc(pad + spotDist, cy, 3.5, 0, Math.PI * 2)
  ctx.fill()
  ctx.beginPath()
  ctx.ellipse(pad + spotDist, cy, arcX, arcY, 0, -PENALTY_ARC_ANGLE, PENALTY_ARC_ANGLE)
  ctx.stroke()

  // Right side
  ctx.strokeRect(pad + w - penW, cy - penH / 2, penW, penH)
  ctx.strokeRect(pad + w - sixW, cy - sixH / 2, sixW, sixH)
  ctx.beginPath()
  ctx.arc(pad + w - spotDist, cy, 3.5, 0, Math.PI * 2)
  ctx.fill()
  ctx.beginPath()
  ctx.ellipse(pad + w - spotDist, cy, arcX, arcY, 0, Math.PI - PENALTY_ARC_ANGLE, Math.PI + PENALTY_ARC_ANGLE)
  ctx.stroke()

  // Corner arcs
  const cornerR = 1.6 * sx
  const corners: [number, number, number, number][] = [
    [pad, pad, 0, Math.PI / 2],
    [pad + w, pad, Math.PI / 2, Math.PI],
    [pad + w, pad + h, Math.PI, Math.PI * 1.5],
    [pad, pad + h, Math.PI * 1.5, Math.PI * 2],
  ]
  for (const [x, y, a0, a1] of corners) {
    ctx.beginPath()
    ctx.arc(x, y, cornerR, a0, a1)
    ctx.stroke()
  }

  const texture = new THREE.CanvasTexture(canvas)
  texture.anisotropy = 4
  return texture
}

function createBallTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas')
  canvas.width = 128
  canvas.height = 64
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = '#f8fafc'
  ctx.fillRect(0, 0, 128, 64)
  ctx.fillStyle = '#111827'
  const spots: [number, number][] = [
    [16, 16], [48, 16], [80, 16], [112, 16],
    [32, 44], [64, 44], [96, 44],
  ]
  for (const [x, y] of spots) {
    ctx.beginPath()
    ctx.arc(x, y, 7.5, 0, Math.PI * 2)
    ctx.fill()
  }
  return new THREE.CanvasTexture(canvas)
}

function createCrowdTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas')
  canvas.width = 256
  canvas.height = 64
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = '#1e293b'
  ctx.fillRect(0, 0, 256, 64)
  const palette = ['#f6c945', '#3b82f6', '#ef4444', '#f8fafc', '#22c55e', '#94a3b8']
  for (let row = 0; row < 8; row++) {
    ctx.fillStyle = row % 2 === 0 ? 'rgba(15,23,42,0.45)' : 'rgba(30,41,59,0.25)'
    ctx.fillRect(0, row * 8, 256, 8)
    for (let col = 0; col < 64; col++) {
      const idx = (row * 17 + col * 31) % palette.length
      ctx.fillStyle = palette[idx]
      ctx.fillRect(col * 4 + 1, row * 8 + 2, 2.5, 4)
    }
  }
  const tex = new THREE.CanvasTexture(canvas)
  tex.wrapS = THREE.RepeatWrapping
  tex.wrapT = THREE.RepeatWrapping
  tex.repeat.set(6, 1)
  return tex
}

function createUniform() {
  const canvas = document.createElement('canvas')
  canvas.width = 128
  canvas.height = 64
  const ctx = canvas.getContext('2d')
  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  // Keep the joins between the front and back panels at the sides.
  texture.wrapS = THREE.RepeatWrapping
  texture.offset.x = 0.25
  const shirt = new THREE.MeshStandardMaterial({ roughness: 0.68 })
  const sleeves = new THREE.MeshStandardMaterial({ roughness: 0.68 })
  const shorts = new THREE.MeshStandardMaterial({ roughness: 0.75 })
  const socks = new THREE.MeshStandardMaterial({ roughness: 0.78 })
  return {
    shirt, sleeves, shorts, socks, texture,
    update(kit: MatchKit) {
      const pattern = kit.kit !== 'sleeves' && CLUB_KIT_PATTERNS[kit.kit]
      const map = pattern && ctx ? texture : null
      if (map && ctx && pattern) {
        ctx.fillStyle = kit.kitPrimary
        ctx.fillRect(0, 0, canvas.width, canvas.height)
        ctx.fillStyle = kit.kitSecondary
        const panel = new Path2D(pattern)
        ctx.fill(panel)
        ctx.save()
        ctx.translate(64, 0)
        ctx.fill(panel)
        ctx.restore()
        texture.needsUpdate = true
      }
      if (shirt.map !== map) {
        shirt.map = map
        shirt.needsUpdate = true
      }
      shirt.color.set(map ? '#ffffff' : kit.kitPrimary)
      sleeves.color.set(kit.kit === 'sleeves' ? kit.kitSecondary : kit.kitPrimary)
      shorts.color.set(kit.shorts)
      socks.color.set(kit.socks)
    },
  }
}

function buildPlayerRig(kit: KitColors, index: number, uniform?: ReturnType<typeof createUniform>): PlayerRig {
  const root = new THREE.Group()

  const shirtMat = uniform?.shirt ?? new THREE.MeshStandardMaterial({ color: kit.shirt, roughness: 0.68 })
  const sleeveMat = uniform?.sleeves ?? shirtMat
  const shortsMat = uniform?.shorts ?? new THREE.MeshStandardMaterial({ color: kit.shorts, roughness: 0.75 })
  const socksMat = uniform?.socks ?? new THREE.MeshStandardMaterial({ color: kit.socks, roughness: 0.78 })
  const skinMat = new THREE.MeshStandardMaterial({ color: kit.skin, roughness: 0.62 })
  const hairMat = new THREE.MeshStandardMaterial({ color: kit.hair, roughness: 0.85 })
  const bootMat = new THREE.MeshStandardMaterial({ color: 0x111827, roughness: 0.45 })

  // Ground contact shadow
  const shadow = new THREE.Mesh(
    new THREE.CircleGeometry(0.46, 14),
    new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.3 }),
  )
  shadow.rotation.x = -Math.PI / 2
  shadow.position.y = 0.03
  root.add(shadow)

  // Two-joint articulated legs: Hip (y = 0.90) -> Thigh -> Knee (y = -0.42) -> Calf/Sock -> Boot
  const makeLeg = (offsetX: number): { hip: THREE.Group; knee: THREE.Group } => {
    const hip = new THREE.Group()
    hip.position.set(offsetX, 0.9, 0)

    const thighShort = new THREE.Mesh(new THREE.CylinderGeometry(0.105, 0.092, 0.24, 10), shortsMat)
    thighShort.position.y = -0.12
    thighShort.castShadow = true
    hip.add(thighShort)

    const thighSkin = new THREE.Mesh(new THREE.CylinderGeometry(0.088, 0.075, 0.2, 10), skinMat)
    thighSkin.position.y = -0.32
    hip.add(thighSkin)

    const knee = new THREE.Group()
    knee.position.y = -0.42
    hip.add(knee)

    const calfSock = new THREE.Mesh(new THREE.CylinderGeometry(0.074, 0.058, 0.38, 10), socksMat)
    calfSock.position.y = -0.2
    calfSock.castShadow = true
    knee.add(calfSock)

    const boot = new THREE.Mesh(new THREE.CapsuleGeometry(0.058, 0.12, 4, 8), bootMat)
    boot.rotation.x = Math.PI / 2
    boot.position.set(0, -0.43, 0.05)
    knee.add(boot)

    return { hip, knee }
  }

  const leftL = makeLeg(-0.115)
  const rightL = makeLeg(0.115)
  root.add(leftL.hip, rightL.hip)

  // Upper body group (pelvis + sculpted torso + collar + head + 2-joint arms)
  const torso = new THREE.Group()
  torso.position.y = 0.9
  root.add(torso)

  const pelvis = new THREE.Mesh(new THREE.CylinderGeometry(0.19, 0.18, 0.16, 12), shortsMat)
  pelvis.scale.set(1, 1, 0.72)
  pelvis.position.y = 0.04
  torso.add(pelvis)

  const chest = new THREE.Mesh(new THREE.CapsuleGeometry(0.19, 0.32, 6, 12), shirtMat)
  chest.scale.set(1.12, 1, 0.68)
  chest.position.y = 0.36
  chest.castShadow = true
  torso.add(chest)

  const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.062, 0.072, 0.1, 8), skinMat)
  neck.position.y = 0.66
  torso.add(neck)

  const head = new THREE.Mesh(new THREE.SphereGeometry(0.135, 12, 12), skinMat)
  head.scale.set(0.95, 1.06, 1.0)
  head.position.y = 0.81
  head.castShadow = true
  torso.add(head)

  const hair = new THREE.Mesh(
    new THREE.SphereGeometry(0.141, 12, 10, 0, Math.PI * 2, 0, Math.PI * 0.58),
    hairMat,
  )
  hair.position.set(0, 0.83, -0.015)
  torso.add(hair)

  // Two-joint articulated arms: Shoulder (y = 0.58) -> Sleeve -> Elbow (y = -0.24) -> Forearm
  const makeArm = (offsetX: number): { shoulder: THREE.Group; elbow: THREE.Group } => {
    const shoulder = new THREE.Group()
    shoulder.position.set(offsetX, 0.58, 0)

    const sleeve = new THREE.Mesh(new THREE.CapsuleGeometry(0.062, 0.14, 4, 8), sleeveMat)
    sleeve.position.y = -0.1
    sleeve.castShadow = true
    shoulder.add(sleeve)

    const elbow = new THREE.Group()
    elbow.position.y = -0.22
    shoulder.add(elbow)

    const forearm = new THREE.Mesh(new THREE.CapsuleGeometry(0.048, 0.2, 4, 8), skinMat)
    forearm.position.y = -0.13
    elbow.add(forearm)

    return { shoulder, elbow }
  }

  const leftA = makeArm(-0.255)
  const rightA = makeArm(0.255)
  torso.add(leftA.shoulder, rightA.shoulder)

  root.scale.setScalar(1.06)

  return {
    root,
    leftLeg: leftL.hip,
    leftKnee: leftL.knee,
    rightLeg: rightL.hip,
    rightKnee: rightL.knee,
    leftArm: leftA.shoulder,
    leftElbow: leftA.elbow,
    rightArm: rightA.shoulder,
    rightElbow: rightA.elbow,
    torso,
    stridePhase: index * 0.9,
    facing: 0,
    prevX: 0,
    prevZ: 0,
  }
}

function animateStridePose(
  rig: PlayerRig,
  stepDist: number,
  speed: number,
  advanceStride: boolean,
  idleCrouch = false,
): void {
  const teleported = stepDist > 0.85
  const moving = advanceStride && !teleported && (stepDist > 0.0025 || speed > 0.25)
  if (moving) {
    const gait = Math.min(1, Math.max(0.18, (speed - 0.14) / 6.8))
    const hipAmp = 0.32 + 0.46 * gait
    // Lock phase advance to true ground distance covered per step (prevents skating at 1x/2x/replay)
    const stepChord = 2 * 0.9 * Math.sin(hipAmp)
    rig.stridePhase += (stepDist * Math.PI) / Math.max(0.28, stepChord)
    const phase = rig.stridePhase
    const lSin = Math.sin(phase)
    const rSin = Math.sin(phase + Math.PI)

    // Negative rotation.x swings thigh FORWARD (+Z facing) in Three.js
    rig.leftLeg.rotation.x = -lSin * hipAmp
    rig.rightLeg.rotation.x = -rSin * hipAmp
    // Knee bends during aerial forward swing (cos > 0) and extends into heel strike & stance
    rig.leftKnee.rotation.x = Math.max(0.08, Math.cos(phase + 0.35) * 1.02 * gait + 0.14)
    rig.rightKnee.rotation.x = Math.max(0.08, Math.cos(phase + Math.PI + 0.35) * 1.02 * gait + 0.14)

    rig.leftArm.rotation.x = rSin * (0.28 + 0.38 * gait)
    rig.rightArm.rotation.x = lSin * (0.28 + 0.38 * gait)
    rig.leftArm.rotation.z = -0.1
    rig.rightArm.rotation.z = 0.1
    rig.leftElbow.rotation.x = -(0.45 + 0.75 * gait)
    rig.rightElbow.rotation.x = -(0.45 + 0.75 * gait)

    rig.torso.rotation.x = Math.min(0.18, speed * 0.021)
    rig.torso.position.y = 0.9
    rig.root.position.y = Math.max(0, -Math.cos(phase * 2) * 0.03 * gait)
    return
  }

  rig.root.position.y = 0
  if (!advanceStride && (stepDist <= 0.0025 || teleported)) return

  if (idleCrouch) {
    rig.leftLeg.rotation.x = -0.18
    rig.rightLeg.rotation.x = -0.18
    rig.leftKnee.rotation.x = 0.36
    rig.rightKnee.rotation.x = 0.36
    rig.leftArm.rotation.x = -0.35
    rig.rightArm.rotation.x = -0.35
    rig.leftArm.rotation.z = -0.32
    rig.rightArm.rotation.z = 0.32
    rig.leftElbow.rotation.x = -0.75
    rig.rightElbow.rotation.x = -0.75
    rig.torso.rotation.x = 0.14
    rig.torso.position.y = 0.86
    return
  }

  rig.leftLeg.rotation.x *= 0.8
  rig.rightLeg.rotation.x *= 0.8
  rig.leftKnee.rotation.x += (0.08 - rig.leftKnee.rotation.x) * 0.22
  rig.rightKnee.rotation.x += (0.08 - rig.rightKnee.rotation.x) * 0.22
  rig.leftArm.rotation.x *= 0.8
  rig.rightArm.rotation.x *= 0.8
  rig.leftArm.rotation.z = -0.08
  rig.rightArm.rotation.z = 0.08
  rig.leftElbow.rotation.x += (-0.35 - rig.leftElbow.rotation.x) * 0.22
  rig.rightElbow.rotation.x += (-0.35 - rig.rightElbow.rotation.x) * 0.22
  rig.torso.rotation.x *= 0.82
  rig.torso.position.y = 0.9
}

function addGoalsAndFlags(scene: THREE.Scene): void {
  const halfL = PITCH_LENGTH_M / 2
  const halfW = PITCH_WIDTH_M / 2
  const postMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.3, metalness: 0.2 })
  const netMat = new THREE.MeshBasicMaterial({
    color: 0xe2e8f0,
    transparent: true,
    opacity: 0.34,
    wireframe: true,
    side: THREE.DoubleSide,
  })

  for (const sign of [-1, 1]) {
    const x = sign * halfL
    const depth = sign * 2.4
    const goalHeight = 2.6
    const goalHalfW = 3.7

    const postGeo = new THREE.CylinderGeometry(0.1, 0.1, goalHeight, 8)
    const p1 = new THREE.Mesh(postGeo, postMat)
    p1.position.set(x, goalHeight / 2, -goalHalfW)
    const p2 = new THREE.Mesh(postGeo, postMat)
    p2.position.set(x, goalHeight / 2, goalHalfW)

    const bar = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.1, goalHalfW * 2 + 0.2, 8), postMat)
    bar.rotation.x = Math.PI / 2
    bar.position.set(x, goalHeight, 0)

    // Net (back + top + sides)
    const backNet = new THREE.Mesh(new THREE.PlaneGeometry(goalHalfW * 2, goalHeight, 8, 4), netMat)
    backNet.rotation.y = Math.PI / 2
    backNet.position.set(x + depth, goalHeight / 2, 0)

    const topNet = new THREE.Mesh(new THREE.PlaneGeometry(Math.abs(depth), goalHalfW * 2, 3, 8), netMat)
    topNet.rotation.x = -Math.PI / 2
    topNet.position.set(x + depth / 2, goalHeight, 0)

    const sideNetGeo = new THREE.PlaneGeometry(Math.abs(depth), goalHeight, 3, 4)
    const sideNetL = new THREE.Mesh(sideNetGeo, netMat)
    sideNetL.position.set(x + depth / 2, goalHeight / 2, -goalHalfW)
    const sideNetR = new THREE.Mesh(sideNetGeo, netMat)
    sideNetR.position.set(x + depth / 2, goalHeight / 2, goalHalfW)

    scene.add(p1, p2, bar, backNet, topNet, sideNetL, sideNetR)
  }

  // Corner flags
  const poleMat = new THREE.MeshBasicMaterial({ color: 0xffffff })
  const flagMat = new THREE.MeshBasicMaterial({ color: 0xfacc15, side: THREE.DoubleSide })
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 1.5, 6), poleMat)
      pole.position.set(sx * halfL, 0.75, sz * halfW)
      const flag = new THREE.Mesh(new THREE.PlaneGeometry(0.55, 0.35), flagMat)
      flag.position.set(sx * halfL + 0.28, 1.32, sz * halfW)
      scene.add(pole, flag)
    }
  }
}

function addStadiumEnvironment(scene: THREE.Scene, crowdTex: THREE.CanvasTexture): void {
  const halfL = PITCH_LENGTH_M / 2
  const halfW = PITCH_WIDTH_M / 2

  // Perimeter ad boards
  const boardMat = new THREE.MeshLambertMaterial({ color: 0x0f172a })
  const boardAccent = new THREE.MeshBasicMaterial({ color: 0x22c55e })
  const northBoard = new THREE.Mesh(new THREE.BoxGeometry(PITCH_LENGTH_M + 4, 1.1, 0.4), boardMat)
  northBoard.position.set(0, 0.55, -(halfW + 3.2))
  const northStrip = new THREE.Mesh(new THREE.PlaneGeometry(PITCH_LENGTH_M + 2, 0.45), boardAccent)
  northStrip.position.set(0, 0.6, -(halfW + 2.98))
  scene.add(northBoard, northStrip)

  // Tiered stands with crowd texture
  const standBaseMat = new THREE.MeshLambertMaterial({ color: 0x1e293b })
  const crowdMat = new THREE.MeshLambertMaterial({ map: crowdTex })

  const northTier = new THREE.Mesh(new THREE.BoxGeometry(PITCH_LENGTH_M + 18, 9, 12), standBaseMat)
  northTier.position.set(0, 4.5, -(halfW + 11.5))
  const northCrowd = new THREE.Mesh(new THREE.PlaneGeometry(PITCH_LENGTH_M + 16, 8.5), crowdMat)
  northCrowd.rotation.x = -0.35
  northCrowd.position.set(0, 5.1, -(halfW + 5.8))

  const westTier = new THREE.Mesh(new THREE.BoxGeometry(10, 7.5, PITCH_WIDTH_M + 12), standBaseMat)
  westTier.position.set(-(halfL + 10.5), 3.75, 0)
  const westCrowd = new THREE.Mesh(new THREE.PlaneGeometry(PITCH_WIDTH_M + 10, 7), crowdMat)
  westCrowd.rotation.y = Math.PI / 2
  westCrowd.position.set(-(halfL + 5.4), 4.2, 0)

  const eastTier = new THREE.Mesh(new THREE.BoxGeometry(10, 7.5, PITCH_WIDTH_M + 12), standBaseMat)
  eastTier.position.set(halfL + 10.5, 3.75, 0)
  const eastCrowd = new THREE.Mesh(new THREE.PlaneGeometry(PITCH_WIDTH_M + 10, 7), crowdMat)
  eastCrowd.rotation.y = -Math.PI / 2
  eastCrowd.position.set(halfL + 5.4, 4.2, 0)

  scene.add(northTier, northCrowd, westTier, westCrowd, eastTier, eastCrowd)

  // 4 Floodlight towers
  const towerMat = new THREE.MeshLambertMaterial({ color: 0x475569 })
  const lampMat = new THREE.MeshBasicMaterial({ color: 0xfef9c3 })
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.7, 28, 6), towerMat)
      pole.position.set(sx * (halfL + 14), 14, sz * (halfW + 13))
      const lamp = new THREE.Mesh(new THREE.BoxGeometry(4.5, 2.2, 0.8), lampMat)
      lamp.position.set(sx * (halfL + 14), 28, sz * (halfW + 13))
      lamp.lookAt(0, 0, 0)
      scene.add(pole, lamp)
    }
  }
}

interface LiveHudState {
  presentationFrame?: string
  action: Sim3DAction
  possession: 'left' | 'right'
  carrierSlotIndex: number
  replayPlayerNames?: PlayerNames
  activeGoal: { side: 'left' | 'right'; scorer: string; minute: number; isFreeKick?: boolean } | null
  activeFoul: { side: 'left' | 'right'; playerName: string; card: 'yellow' | 'red' | 'none'; minute: number; cardShown: boolean; isPenalty?: boolean } | null
  activeOffside: { side: 'left' | 'right'; slotIndex: number } | null
  penaltyTakerName: string
  addedTime: string | null
}

function recordReplayFrame(sim: Sim3DState, time: number, userPlayerNames?: PlayerNames) {
  return {
    time,
    userPlayerNames,
    ball: { ...sim.ball },
    players: sim.players.map((player) => ({ ...player })),
    action: sim.action,
    ballState: sim.ballState,
    possession: sim.possession,
    carrierIndex: sim.carrierIndex,
    activeGoal: sim.activeGoal,
    activeFoul: sim.activeFoul as ActiveSim3DFoul | null,
    activeOffside: sim.activeOffside as ActiveSim3DOffside | null,
    isFreeKickGoal: sim.isFreeKickGoal,
    shotWillScore: sim.shotWillScore,
    offsideLineX: sim.offsideLineX,
    penaltyTakerName: sim.penaltyTakerName,
  }
}

export function MatchPitch3D({
  nextGoal, nextFoul = null, nextPenalty = null, periodEnd = null, events, incidents, clock, clockLabel, matchEnd, home, kits, leftName, rightName, leftGoals, rightGoals,
  halftime = false, secondHalf = false, onScreen = true, paused = false, speed = 'normal', seed = 1, formationId, style, userPlayerNames, isReplay = false, syncLiveMoments = false,
  onReady, onUnavailable, isBroadcastOverlayPending, onSecondHalfKickoff, onPeriodEnd, onAddedTimeChange, onGoal, onFoul, onPenalty, onPenaltyCalled, onReplayAvailable, onReplayEnd,
}: Props) {
  const timingId = useId()
  const momentSequence = useRef(0)
  const mountRef = useRef<HTMLDivElement | null>(null)
  const scoreRef = useRef<HTMLSpanElement | null>(null)
  const [cameraMode, setCameraMode] = useState<CameraMode>('tv')
  const [hudOpen, setHudOpen] = useState(true)
  const [hud, setHud] = useState<LiveHudState>({
    action: 'kickoff',
    possession: 'left',
    carrierSlotIndex: 9,
    activeGoal: null,
    activeFoul: null,
    activeOffside: null,
    penaltyTakerName: '',
    addedTime: null,
  })

  const cameraModeRef = useRef<CameraMode>(cameraMode)
  const hudOpenRef = useRef<boolean>(hudOpen)
  const liveRef = useRef({ clock, matchEnd, nextGoal, nextFoul, nextPenalty, periodEnd, events, incidents, halftime, secondHalf, onScreen, paused, speed, isReplay, isBroadcastOverlayPending, onSecondHalfKickoff, onPeriodEnd, onAddedTimeChange, onGoal, onFoul, onPenalty, onPenaltyCalled, formationId, style, userPlayerNames })
  useEffect(() => { cameraModeRef.current = cameraMode }, [cameraMode])
  useEffect(() => { hudOpenRef.current = hudOpen }, [hudOpen])
  useLayoutEffect(() => {
    liveRef.current = { clock, matchEnd, nextGoal, nextFoul, nextPenalty, periodEnd, events, incidents, halftime, secondHalf, onScreen, paused, speed, isReplay, isBroadcastOverlayPending, onSecondHalfKickoff, onPeriodEnd, onAddedTimeChange, onGoal, onFoul, onPenalty, onPenaltyCalled, formationId, style, userPlayerNames }
  }, [clock, matchEnd, nextGoal, nextFoul, nextPenalty, periodEnd, events, incidents, halftime, secondHalf, onScreen, paused, speed, isReplay, isBroadcastOverlayPending, onSecondHalfKickoff, onPeriodEnd, onAddedTimeChange, onGoal, onFoul, onPenalty, onPenaltyCalled, formationId, style, userPlayerNames])

  const kitState = JSON.stringify(kits ?? null)
  const kitsRef = useRef({ kits, key: kitState })
  useLayoutEffect(() => { kitsRef.current = { kits, key: kitState } }, [kits, kitState])

  const userSide = home ? 'left' : 'right'
  const teamPlayerLabel = (side: 'left' | 'right', slotIndex: number) =>
    side === userSide
      ? ((hud.replayPlayerNames ?? userPlayerNames)?.[slotIndex] ?? `${home ? leftName : rightName} #${slotIndex + 1}`)
      : `${side === 'left' ? leftName : rightName} #${slotIndex + 1}`
  const hudSide = hud.activeGoal?.side ?? hud.activeOffside?.side ?? (hud.activeFoul?.playerName
    ? (hud.activeFoul.isPenalty ? (hud.activeFoul.side === 'left' ? 'right' : 'left') : hud.activeFoul.side)
    : hud.possession)
  const hudPlayerName = hud.activeGoal?.scorer ?? (hud.activeOffside
    ? teamPlayerLabel(hud.activeOffside.side, hud.activeOffside.slotIndex)
    : hud.activeFoul?.playerName || hud.penaltyTakerName || teamPlayerLabel(hud.possession, hud.carrierSlotIndex))

  useEffect(() => {
    const container = mountRef.current
    if (!container) return

    let renderer: THREE.WebGLRenderer
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'low-power' })
    } catch {
      onUnavailable('renderer')
      return
    }
    renderer.setPixelRatio(cappedPixelRatio())
    renderer.setSize(container.clientWidth || 480, container.clientHeight || 300)
    renderer.setClearColor(0x0b1220)
    renderer.shadowMap.enabled = true
    renderer.shadowMap.type = THREE.PCFShadowMap
    container.innerHTML = ''
    container.appendChild(renderer.domElement)

    const handleContextLost = (event: Event) => {
      event.preventDefault()
      onUnavailable('context-lost')
    }
    renderer.domElement.addEventListener('webglcontextlost', handleContextLost, false)

    const scene = new THREE.Scene()
    scene.fog = new THREE.Fog(0x0b1220, 95, 210)

    const camera = new THREE.PerspectiveCamera(
      40,
      (container.clientWidth || 480) / Math.max(1, container.clientHeight || 300),
      0.5,
      280,
    )
    camera.position.set(0, 32, 46)
    camera.lookAt(0, 0.8, 0)

    const hemi = new THREE.HemisphereLight(0xf8fafc, 0x14532d, 0.9)
    const sun = new THREE.DirectionalLight(0xfffbeb, 1.2)
    sun.position.set(30, 56, 36)
    sun.castShadow = true
    sun.shadow.mapSize.width = 1024
    sun.shadow.mapSize.height = 1024
    sun.shadow.camera.near = 10
    sun.shadow.camera.far = 160
    sun.shadow.camera.left = -65
    sun.shadow.camera.right = 65
    sun.shadow.camera.top = 48
    sun.shadow.camera.bottom = -48
    scene.add(hemi, sun)

    // Stadium turf apron + textured pitch
    const apron = new THREE.Mesh(
      new THREE.PlaneGeometry(PITCH_LENGTH_M + 26, PITCH_WIDTH_M + 24),
      new THREE.MeshLambertMaterial({ color: 0x164228 }),
    )
    apron.rotation.x = -Math.PI / 2
    apron.position.y = -0.03
    apron.receiveShadow = true
    scene.add(apron)

    const pitchTex = createPitchTexture()
    const pitch = new THREE.Mesh(
      new THREE.PlaneGeometry(PITCH_LENGTH_M + 5.6, PITCH_WIDTH_M + 3.6),
      new THREE.MeshStandardMaterial({ map: pitchTex, roughness: 0.92 }),
    )
    pitch.rotation.x = -Math.PI / 2
    pitch.receiveShadow = true
    scene.add(pitch)

    const crowdTex = createCrowdTexture()
    addGoalsAndFlags(scene)
    addStadiumEnvironment(scene, crowdTex)

    // Create continuous 60Hz 3D football simulation state
    const initial = liveRef.current
    let secondHalfPrepared = initial.halftime || initial.secondHalf
    let liveSim = createSim3DState(home, seed, liveRef.current.formationId, liveRef.current.style, secondHalfPrepared ? 'right' : 'left')
    let playedEvents = initial.events
    let penaltyInPlay: GoalEvent | MatchIncident | null = null
    let periodEnding: PeriodEnding | null = null
    let whistleShownFor = 0
    let ready = false
    let recording: ReturnType<typeof recordReplayFrame>[] = []
    let replay: typeof recording = []
    let replayStart: number | null = null
    let replayIndex = 0
    let lastGoalShown: Sim3DState['activeGoal'] = null
    let lastFoulShown: Sim3DState['activeFoul'] = null
    let lastOffsideShown: Sim3DState['activeOffside'] = null
    let lastFoulCardShown = false
    let lastWhistleShown = false
    let lastReplayShown = false
    let lastAddedTime: string | null = null
    onReplayAvailable(null)

    const uniforms = [createUniform(), createUniform()] as const
    const keeperUniforms = [createUniform(), createUniform()] as const
    const defaults: [MatchKit, MatchKit] = [
      { kit: 'plain', kitPrimary: '#facc15', kitSecondary: '#facc15', shorts: '#111827', socks: '#f8fafc' },
      { kit: 'plain', kitPrimary: '#2563eb', kitSecondary: '#2563eb', shorts: '#f8fafc', socks: '#1d4ed8' },
    ]
    let drawnKits: string | null = null
    function updateUniforms() {
      const { kits: selected, key } = kitsRef.current
      if (key === drawnKits) return
      drawnKits = key
      const [user, opponent] = selected ?? (home ? defaults : [defaults[1], defaults[0]])
      const [left, right] = home ? [user, opponent] : [opponent, user]
      uniforms[0].update(left)
      uniforms[1].update(right)
      const [leftKeeper, rightKeeper] = goalkeeperMatchKits(left, right)
      keeperUniforms[0].update(leftKeeper)
      keeperUniforms[1].update(rightKeeper)
    }
    updateUniforms()

    // Build 22 articulated players with proper kits & proportions
    const rigs: PlayerRig[] = liveSim.players.map((p, idx) => {
      const isLeft = p.side === 'left'
      const isGk = p.role === 'gk'
      const rig = buildPlayerRig({
        shirt: isLeft ? (isGk ? 0x10b981 : 0xfacc15) : (isGk ? 0xf97316 : 0x2563eb),
        shorts: isLeft ? (isGk ? 0x064e3b : 0x111827) : (isGk ? 0x1e293b : 0xf8fafc),
        socks: isLeft ? 0xf8fafc : 0x1d4ed8,
        skin: SKIN_TONES[(idx * 3 + (isLeft ? 0 : 1)) % SKIN_TONES.length],
        hair: HAIR_COLORS[(idx * 2 + (isLeft ? 0 : 1)) % HAIR_COLORS.length],
      }, idx, (isGk ? keeperUniforms : uniforms)[isLeft ? 0 : 1])
      rig.root.position.set(p.x, 0, p.z)
      rig.prevX = p.x
      rig.prevZ = p.z
      rig.root.position.set(p.x, 0, p.z)
      scene.add(rig.root)
      return rig
    })
    const referee = buildPlayerRig({ shirt: 0xef4444, shorts: 0x111827, socks: 0x111827, skin: SKIN_TONES[2], hair: HAIR_COLORS[0] }, 22)
    referee.prevX = -9
    referee.prevZ = 8
    referee.root.position.set(-9, 0, 8)
    scene.add(referee.root)

    // Textured proportional soccer ball + contact shadow + subtle flight trail
    const ballTex = createBallTexture()
    const ballMesh = new THREE.Mesh(
      new THREE.SphereGeometry(BALL_RADIUS, 16, 16),
      new THREE.MeshStandardMaterial({ map: ballTex, roughness: 0.38 }),
    )
    ballMesh.castShadow = true
    ballMesh.position.set(0, BALL_RADIUS, 0)
    scene.add(ballMesh)

    const ballShadow = new THREE.Mesh(
      new THREE.CircleGeometry(0.32, 12),
      new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.38 }),
    )
    ballShadow.rotation.x = -Math.PI / 2
    ballShadow.position.y = 0.035
    scene.add(ballShadow)

    // Subtle 8-point ball trail for fast passes, crosses, and shots
    const trailPoints = Array.from({ length: 8 }, () => new THREE.Vector3(0, BALL_RADIUS, 0))
    const trailGeo = new THREE.BufferGeometry().setFromPoints(trailPoints)
    const trailMat = new THREE.LineBasicMaterial({ color: 0xf8fafc, transparent: true, opacity: 0.38 })
    const ballTrail = new THREE.Line(trailGeo, trailMat)
    scene.add(ballTrail)

    // Subtle tactical ring under the active ball carrier for instant readability
    const carrierRing = new THREE.Mesh(
      new THREE.RingGeometry(0.85, 1.15, 24),
      new THREE.MeshBasicMaterial({ color: 0xfef08a, transparent: true, opacity: 0.85, side: THREE.DoubleSide }),
    )
    carrierRing.rotation.x = -Math.PI / 2
    carrierRing.position.y = 0.05
    carrierRing.visible = false
    scene.add(carrierRing)

    // Optional offside tactical line (visible in final third when HUD is enabled, or highlighted on an offside call)
    const offsideLineMat = new THREE.MeshBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.45, side: THREE.DoubleSide })
    const offsideLine = new THREE.Mesh(
      new THREE.PlaneGeometry(0.22, PITCH_WIDTH_M),
      offsideLineMat,
    )
    offsideLine.rotation.x = -Math.PI / 2
    offsideLine.position.y = 0.05
    offsideLine.visible = false
    scene.add(offsideLine)

    // Foul spot highlight & floating referee card above the booked player
    const foulRingMat = new THREE.MeshBasicMaterial({ color: 0xfacc15, transparent: true, opacity: 0.85, side: THREE.DoubleSide })
    const foulRing = new THREE.Mesh(new THREE.RingGeometry(0.9, 1.35, 24), foulRingMat)
    foulRing.rotation.x = -Math.PI / 2
    foulRing.position.y = 0.055
    foulRing.visible = false
    scene.add(foulRing)

    const cardMat = new THREE.MeshBasicMaterial({ color: 0xfacc15 })
    const cardMesh = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.58, 0.06), cardMat)
    cardMesh.visible = false
    scene.add(cardMesh)

    const resize = () => {
      if (!container) return
      const width = container.clientWidth || 480
      const height = Math.max(1, container.clientHeight || 300)
      camera.aspect = width / height
      camera.updateProjectionMatrix()
      renderer.setSize(width, height)
    }
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(resize) : null
    observer?.observe(container)

    const lookAtVec = new THREE.Vector3(0, 0.8, 0)
    const ballPose: WorldPoint = { x: 0, y: 0, z: 0 }
    let lastNow = performance.now()
    let lastHudSync = 0
    let physicsAccum = 0
    let rafId = 0
    let stopWaitingForFrame: (() => void) | undefined

    const syncRigFromSim = (rig: PlayerRig, p: Sim3DPlayer, advanceStride: boolean, timeScale: number, effDt: number) => {
      const stepDist = Math.hypot(p.x - rig.prevX, p.z - rig.prevZ)
      rig.prevX = p.x
      rig.prevZ = p.z
      rig.root.position.x = p.x
      rig.root.position.z = p.z
      rig.root.rotation.y = p.facing

      if (p.fallenTimer > 0) {
        // Knocked to the turf after a foul, rising back up near the end of the stoppage
        const rise = p.fallenTimer < 0.25 ? p.fallenTimer / 0.25 : 1
        rig.root.rotation.x = -1.32 * rise
        rig.root.rotation.z *= 0.8
        rig.root.position.y = 0.14 * rise
        rig.torso.rotation.x = 0.2 * rise
        rig.leftArm.rotation.x = -0.75 * rise
        rig.rightArm.rotation.x = -0.55 * rise
        rig.leftArm.rotation.z = -0.65 * rise
        rig.rightArm.rotation.z = 0.65 * rise
        rig.leftElbow.rotation.x = -0.45
        rig.rightElbow.rotation.x = -0.45
        rig.leftLeg.rotation.x = -0.25 * rise
        rig.rightLeg.rotation.x = 0.2 * rise
        rig.leftKnee.rotation.x = 0.75 * rise
        rig.rightKnee.rotation.x = 0.55 * rise
      } else if (p.tackleTimer > 0) {
        // Lunging / sliding foul challenge
        const lunge = Math.sin(Math.min(1, p.tackleTimer / 0.55) * Math.PI)
        rig.root.rotation.x = 0.48 * lunge
        rig.root.rotation.z *= 0.8
        rig.root.position.y = 0.06
        rig.torso.rotation.x = -0.25 * lunge
        rig.leftArm.rotation.x = -0.85
        rig.rightArm.rotation.x = 0.4
        rig.leftArm.rotation.z = -0.55
        rig.rightArm.rotation.z = 0.55
        rig.leftElbow.rotation.x = -0.4
        rig.rightElbow.rotation.x = -0.4
        rig.rightLeg.rotation.x = -1.1 * lunge
        rig.rightKnee.rotation.x = 0.15
        rig.leftLeg.rotation.x = 0.35 * lunge
        rig.leftKnee.rotation.x = 0.85 * lunge
      } else if (p.diveTimer > 0 && p.diveDir !== 0) {
        rig.root.rotation.x = 0
        // Goalkeeper full airborne lateral dive
        rig.root.rotation.z += (p.diveDir * 1.25 - rig.root.rotation.z) * 0.3
        rig.root.position.y = 0.42
        rig.leftArm.rotation.x = -2.9
        rig.rightArm.rotation.x = -2.9
        rig.leftArm.rotation.z = -0.15
        rig.rightArm.rotation.z = 0.15
        rig.leftElbow.rotation.x = -0.15
        rig.rightElbow.rotation.x = -0.15
        rig.leftLeg.rotation.x = 0.15
        rig.rightLeg.rotation.x = -0.15
        rig.leftKnee.rotation.x = 0.35
        rig.rightKnee.rotation.x = 0.25
        rig.torso.rotation.x = 0
      } else if (p.jumpTimer > 0) {
        rig.root.rotation.x = 0
        // Aerial header jump: knees tucked + arched torso snapping forward at peak
        const t = 1 - p.jumpTimer / 0.48
        const jumpArc = Math.sin(t * Math.PI)
        rig.root.rotation.z *= 0.8
        rig.root.position.y = jumpArc * 0.82
        rig.torso.rotation.x = t < 0.45 ? -0.22 * jumpArc : 0.46 * jumpArc
        rig.leftArm.rotation.x = -0.85
        rig.rightArm.rotation.x = -0.85
        rig.leftArm.rotation.z = -0.35
        rig.rightArm.rotation.z = 0.35
        rig.leftElbow.rotation.x = -0.7
        rig.rightElbow.rotation.x = -0.7
        rig.leftLeg.rotation.x = -0.15
        rig.rightLeg.rotation.x = -0.25
        rig.leftKnee.rotation.x = 0.85 * jumpArc
        rig.rightKnee.rotation.x = 0.95 * jumpArc
      } else if (p.celebrating) {
        rig.root.rotation.x = 0
        rig.root.rotation.z *= 0.8
        rig.torso.rotation.x = -0.08
        rig.stridePhase += 0.22
        rig.leftArm.rotation.x = -2.55
        rig.rightArm.rotation.x = -2.55
        rig.leftArm.rotation.z = -0.35
        rig.rightArm.rotation.z = 0.35
        rig.leftElbow.rotation.x = -0.3
        rig.rightElbow.rotation.x = -0.3
        rig.root.position.y = Math.abs(Math.sin(rig.stridePhase)) * 0.32
        const s = Math.sin(rig.stridePhase) * 0.55
        rig.leftLeg.rotation.x = s
        rig.rightLeg.rotation.x = -s
        rig.leftKnee.rotation.x = Math.max(0.15, s * 1.1)
        rig.rightKnee.rotation.x = Math.max(0.15, -s * 1.1)
      } else {
        rig.root.rotation.x = 0
        rig.root.rotation.z *= 0.82
        const simSpeed = Math.hypot(p.vx, p.vz)
        const visualSpeed = effDt > 0.001 && stepDist < 0.85 ? stepDist / Math.max(0.001, effDt * timeScale) : 0
        const speed = Math.max(simSpeed, Math.min(9.5, visualSpeed))

        if (p.kickTimer > 0) {
          // Two-phase biomechanical kick: wind-up (knee cocked back) -> snap follow-through
          rig.root.position.y = 0
          const kickT = 1 - p.kickTimer / 0.32
          rig.leftLeg.rotation.x = 0.22 // planted support leg
          rig.leftKnee.rotation.x = 0.28
          if (kickT < 0.36) {
            const w = kickT / 0.36
            rig.rightLeg.rotation.x = 0.58 * w
            rig.rightKnee.rotation.x = 1.2 * w
            rig.torso.rotation.x = 0.08
          } else {
            const f = Math.sin(((kickT - 0.36) / 0.64) * Math.PI)
            rig.rightLeg.rotation.x = -1.05 * f
            rig.rightKnee.rotation.x = Math.max(0.06, 0.5 * (1 - f))
            rig.torso.rotation.x = -0.1 * f
          }
          rig.leftArm.rotation.x = -0.65
          rig.leftArm.rotation.z = -0.45
          rig.leftElbow.rotation.x = -0.8
          rig.rightArm.rotation.x = 0.45
          rig.rightArm.rotation.z = 0.2
          rig.rightElbow.rotation.x = -0.6
        } else {
          animateStridePose(rig, stepDist, speed, advanceStride, p.role === 'gk')
        }
      }
    }

    const animate = (now: number) => {
      const rawDt = Math.min(0.1, Math.max(0, (now - lastNow) / 1000))
      lastNow = now
      // Keep the confirmed pitch draw on screen while the shootout overlay is being painted.
      // More WebGL work here can delay delivery of the overlay's paint notification.
      if (liveRef.current.isBroadcastOverlayPending?.()) {
        rafId = window.requestAnimationFrame(animate)
        return
      }
      updateUniforms()

      const live = liveRef.current
      if (!live.onScreen) {
        physicsAccum = 0
        if (live.isReplay) onReplayEnd()
        rafId = window.requestAnimationFrame(animate)
        return
      }
      updateSim3DTactics(liveSim, live.formationId, live.style, live.userPlayerNames)
      const previousAction = liveSim.action
      // A penalty called at 45' is taken, and its save seen, in the first half, even when the clock reads 46'.
      const penaltyUnderWay = !live.halftime && (liveSim.lastSaveTimer > 0 || (live.nextPenalty?.kind === 'missed' &&
        Boolean(liveSim.penaltyStagedSide || liveSim.activeFoul?.isPenalty || liveSim.pendingPenaltyMiss)))
      const halftimeKickoff = (live.halftime || live.secondHalf) && !secondHalfPrepared && !live.isReplay && !penaltyUnderWay
      if (halftimeKickoff) {
        secondHalfPrepared = true
        const kickoff = createSim3DState(home, seed, live.formationId, live.style, 'right')
        kickoff.rngState = liveSim.rngState
        kickoff.completedGoalKey = liveSim.completedGoalKey
        kickoff.completedFoulKey = liveSim.completedFoulKey
        kickoff.owedPenaltyMinute = liveSim.owedPenaltyMinute
        liveSim = kickoff
        periodEnding = null
        physicsAccum = 0
        recording = []
      }
      let sim: Omit<ReturnType<typeof recordReplayFrame>, 'time' | 'userPlayerNames'> = liveSim
      let replayPlayerNames: PlayerNames | undefined
      let scored: Sim3DGoal | undefined
      let foulTriggered: Sim3DFoul | undefined
      let penaltyTriggered: Sim3DPenalty | undefined
      let penaltyCalled: MatchIncident | undefined
      let kickedOff = false
      let periodFinished: PeriodEndRequest | undefined
      if (live.events !== playedEvents) {
        playedEvents = live.events
        const stillComing = [...live.events ?? [], ...live.incidents ?? []].some((item) => item === penaltyInPlay)
        if (!stillComing) cancelPenalty(liveSim)
      }
      if (live.isReplay && replay.length > 0) {
        if (replayStart === null) {
          replayStart = now
          replayIndex = 0
        }
        const playhead = replay[0].time + (now - replayStart) * 0.75
        while (replayIndex + 1 < replay.length && replay[replayIndex + 1].time <= playhead) replayIndex += 1
        sim = replay[replayIndex]
        replayPlayerNames = replay[replayIndex].userPlayerNames
        if (playhead > replay[replay.length - 1].time + 650) onReplayEnd()
      } else {
        replayStart = null
        if (live.isReplay) onReplayEnd()
        if (!live.paused && !live.halftime && !live.isReplay && !halftimeKickoff) {
          const timeScale = live.speed === 'fast' ? 2.2 : 1
          physicsAccum += rawDt * timeScale
          if (live.periodEnd && periodEnding?.minute !== live.periodEnd.minute) {
            periodEnding = createPeriodEnding(live.periodEnd, liveSim)
          }
          while (physicsAccum >= FIXED_DT) {
            if (periodEnding?.completed) {
              whistleShownFor += FIXED_DT
              physicsAccum -= FIXED_DT
              if (whistleShownFor >= 0.65 && live.periodEnd) periodFinished = live.periodEnd
              break
            }
            const actionBeforeStep = liveSim.action
            const penaltyBannerWasShown = liveSim.activeFoul?.cardShown
            scored = stepSim3D(
              liveSim,
              live.periodEnd ? live.periodEnd.minute - 1 : live.clock,
              live.matchEnd,
              live.nextGoal,
              FIXED_DT,
              live.nextFoul ?? null,
              (foul) => { foulTriggered = foul },
              live.nextPenalty ?? null,
              (penalty) => {
                // Solo acknowledges the call when the kick is staged. In a room the call
                // must sound when the penalty banner first appears, below.
                if (!syncLiveMoments || penalty.kind === 'missed') penaltyTriggered = penalty
                if (penalty.kind === 'missed' && penalty.incident.minute >= 45 && !secondHalfPrepared) {
                  liveSim.lastSaveTimer = PENALTY_SAVE_HOLD_S
                }
              },
            )
            const foul = liveSim.activeFoul
            if (foul?.isPenalty) penaltyInPlay = foul.penaltyCall?.incident ?? live.nextGoal?.event ?? live.nextPenalty?.incident ?? null
            if (!penaltyBannerWasShown && foul?.cardShown && foul.penaltyCall) {
              penaltyCalled = foul.penaltyCall.incident
              if (syncLiveMoments) penaltyTriggered = foul.penaltyCall
            }
            if (periodEnding && !periodEnding.completed && stepPeriodEnding(periodEnding, liveSim, FIXED_DT)) {
              whistleShownFor = 0
            }
            physicsAccum -= FIXED_DT
            kickedOff = actionBeforeStep === 'kickoff' && liveSim.action === 'short-pass'
            // Render the kick, goal crossing, foul or penalty before publishing it.
            if (kickedOff || scored || foulTriggered || penaltyTriggered || periodEnding?.completed) break
          }
          if (live.nextGoal?.ready && (scored || liveSim.action !== 'goal')) {
            if (scored || now - (recording.at(-1)?.time ?? -Infinity) >= 30) {
              recording.push(recordReplayFrame(liveSim, now, live.userPlayerNames))
              while (recording.length > 1 && now - recording[0].time > 1600) recording.shift()
            }
          } else {
            recording = []
          }
        }
      }

      const resetToCenter = !live.isReplay && sim.action === 'kickoff' && (halftimeKickoff || previousAction !== 'kickoff')
      // Sync ball mesh + realistic rolling rotation + ground shadow + subtle flight trail
      const prevBx = ballMesh.position.x
      const prevBz = ballMesh.position.z
      ballMesh.position.set(sim.ball.x, sim.ball.y, sim.ball.z)
      if (resetToCenter) {
        ballMesh.rotation.set(0, 0, 0)
        for (const point of trailPoints) point.copy(ballMesh.position)
      } else {
        ballMesh.rotation.z -= (ballMesh.position.x - prevBx) * 2.2
        ballMesh.rotation.x += (ballMesh.position.z - prevBz) * 2.2
      }

      for (let tIdx = trailPoints.length - 1; tIdx > 0; tIdx--) {
        trailPoints[tIdx].copy(trailPoints[tIdx - 1])
      }
      trailPoints[0].set(sim.ball.x, sim.ball.y, sim.ball.z)
      const ballSpeed = Math.hypot(sim.ball.vx, sim.ball.vz)
      ballTrail.visible = sim.ballState === 'in-flight' && ballSpeed > 9.5
      if (ballTrail.visible) trailGeo.setFromPoints(trailPoints)

      const heightAboveGrass = Math.max(0, ballMesh.position.y - BALL_RADIUS)
      ballShadow.position.set(ballMesh.position.x, 0.04, ballMesh.position.z)
      ballShadow.scale.setScalar(Math.max(0.38, 1 - heightAboveGrass * 0.16))

      // Sync all 22 articulated player rigs
      const activeMotion = live.isReplay || (!live.paused && !live.halftime)
      const motionScale = live.isReplay ? 0.75 : live.speed === 'fast' ? 2.2 : 1
      for (let i = 0; i < 22; i++) {
        syncRigFromSim(rigs[i], sim.players[i], activeMotion, motionScale, rawDt)
      }
      const foul = sim.activeFoul
      const offside = sim.action === 'offside' ? sim.activeOffside : null
      const refereeTargetX = foul ? foul.x - 2 : offside ? offside.x - 2 : sim.ball.x - (sim.possession === 'left' ? 9 : -9)
      const refereeTargetZ = foul ? foul.z + 2 : offside ? offside.z + 2 : sim.ball.z * 0.55 + 8
      if (resetToCenter) {
        referee.root.position.set(refereeTargetX, 0, refereeTargetZ)
        referee.prevX = refereeTargetX
        referee.prevZ = refereeTargetZ
      } else if (activeMotion) {
        referee.root.position.x += (refereeTargetX - referee.root.position.x) * Math.min(1, rawDt * 2)
        referee.root.position.z += (refereeTargetZ - referee.root.position.z) * Math.min(1, rawDt * 2)
      }
      const refDx = referee.root.position.x - referee.prevX
      const refDz = referee.root.position.z - referee.prevZ
      const refStepDist = Math.hypot(refDx, refDz)
      const refSpeed = rawDt > 0.001 && refStepDist < 0.85 ? refStepDist / rawDt : 0
      referee.prevX = referee.root.position.x
      referee.prevZ = referee.root.position.z
      animateStridePose(referee, refStepDist, refSpeed, activeMotion)
      referee.root.rotation.y = refSpeed > 0.35
        ? Math.atan2(refDx, refDz)
        : Math.atan2(sim.ball.x - referee.root.position.x, sim.ball.z - referee.root.position.z)
      const whistling = sim.action === 'halftime' || sim.action === 'fulltime'
      if (foul?.cardShown || offside || whistling) {
        referee.rightArm.rotation.x = foul?.cardShown || offside ? -2.8 : -1.2
        referee.rightElbow.rotation.x = whistling ? -1.8 : 0
      }

      const carrier = sim.players[sim.carrierIndex]
      if (hudOpenRef.current && sim.action !== 'kickoff' && sim.action !== 'fulltime') {
        carrierRing.visible = true
        carrierRing.position.set(carrier.x, 0.05, carrier.z)
      } else {
        carrierRing.visible = false
      }

      // Offside line appears subtly in the final third, and highlights clearly on an offside whistle.
      const inFinalThird = Math.abs(sim.ball.x) > 18
      if (offside) {
        offsideLineMat.color.setHex(0xf97316)
        offsideLineMat.opacity = 0.85
        offsideLine.visible = true
        offsideLine.position.x = offside.lineX
      } else if (hudOpenRef.current && inFinalThird && sim.action !== 'kickoff' && sim.action !== 'fulltime') {
        offsideLineMat.color.setHex(0x38bdf8)
        offsideLineMat.opacity = 0.45
        offsideLine.visible = true
        offsideLine.position.x = sim.offsideLineX
      } else {
        offsideLine.visible = false
      }

      if (sim.action === 'foul' && sim.activeFoul) {
        const cardHex = sim.activeFoul.isPenalty
          ? 0xf8fafc
          : sim.activeFoul.card === 'red'
            ? 0xef4444
            : 0xfacc15
        foulRingMat.color.setHex(cardHex)
        foulRing.visible = true
        foulRing.position.set(sim.activeFoul.x, 0.055, sim.activeFoul.z)
        cardMat.color.setHex(cardHex)
        cardMesh.visible = sim.activeFoul.card !== 'none' && sim.activeFoul.cardShown
        cardMesh.position.set(referee.root.position.x, 2.7, referee.root.position.z)
        cardMesh.lookAt(camera.position)
      } else {
        foulRing.visible = false
        cardMesh.visible = false
      }

      // Broadcast / Tactical / Goal camera with smooth damping
      ballPose.x = ballMesh.position.x
      ballPose.z = ballMesh.position.z
      const pose = broadcastCameraTarget(ballPose, Boolean(sim.activeGoal || sim.activeFoul) || live.isReplay)
      const mode = cameraModeRef.current
      let targetCamX = pose.position.x
      let targetCamY = pose.position.y
      let targetCamZ = pose.position.z
      if (mode === 'tactical') {
        targetCamY *= 1.5
        targetCamZ *= 1.15
      } else if (mode === 'goal' && sim.action !== 'kickoff') {
        const attackingRight = sim.possession === 'left'
        targetCamX = attackingRight ? 66 : -66
        targetCamY = 16
        targetCamZ = ballPose.z * 0.45
      }

      // Smooth camera tracking — pans faster on goal shots so the finish & net are always framed!
      const urgentCam = Boolean(sim.activeGoal || sim.shotWillScore || sim.activeFoul || live.isReplay)
      const camLerp = resetToCenter ? 1 : urgentCam ? 0.13 : 0.048
      const lookLerp = resetToCenter ? 1 : urgentCam ? 0.16 : 0.065
      camera.position.x += (targetCamX - camera.position.x) * camLerp
      camera.position.y += (targetCamY - camera.position.y) * camLerp
      camera.position.z += (targetCamZ - camera.position.z) * camLerp
      lookAtVec.x += (pose.lookAt.x - lookAtVec.x) * lookLerp
      lookAtVec.y += (pose.lookAt.y - lookAtVec.y) * lookLerp
      lookAtVec.z += (pose.lookAt.z - lookAtVec.z) * lookLerp
      camera.lookAt(lookAtVec)

      // Sync the banner on the same frame as the crossing, foul whistle, card reveal, offside, or period whistle.
      const shownGoal = sim.action === 'goal' ? sim.activeGoal : null
      const shownFoul = sim.action === 'foul' ? sim.activeFoul : null
      const shownOffside = sim.action === 'offside' ? sim.activeOffside : null
      const shownFoulCard = Boolean(shownFoul?.cardShown)
      const shownWhistle = sim.action === 'halftime' || sim.action === 'fulltime'
      const replaySwitched = live.isReplay !== lastReplayShown
      let frameHud: LiveHudState | undefined
      if ((syncLiveMoments && (scored || penaltyTriggered)) || now - lastHudSync > 180 || shownGoal !== lastGoalShown || shownFoul !== lastFoulShown ||
          shownOffside !== lastOffsideShown || shownFoulCard !== lastFoulCardShown || shownWhistle !== lastWhistleShown ||
          replaySwitched) {
        lastGoalShown = shownGoal
        lastFoulShown = shownFoul
        lastOffsideShown = shownOffside
        lastFoulCardShown = shownFoulCard
        lastWhistleShown = shownWhistle
        lastReplayShown = live.isReplay
        lastHudSync = now
        const addedTime = periodEnding && !live.isReplay ? periodClock(periodEnding, periodEnding.elapsed) : null
        if (addedTime !== lastAddedTime) {
          lastAddedTime = addedTime
          if (periodEnding && addedTime) live.onAddedTimeChange?.(periodEnding.minute, addedTime)
        }
        frameHud = {
          action: sim.action,
          possession: sim.possession,
          carrierSlotIndex: carrier.slotIndex,
          replayPlayerNames,
          activeGoal: shownGoal && {
            side: shownGoal.side,
            scorer: shownGoal.event.scorer,
            minute: shownGoal.event.minute,
            isFreeKick: sim.isFreeKickGoal,
          },
          activeFoul: shownFoul && {
            side: shownFoul.side,
            playerName: shownFoul.playerName,
            card: shownFoul.card,
            minute: shownFoul.incident?.minute ?? live.clock,
            cardShown: shownFoul.cardShown,
            isPenalty: shownFoul.isPenalty,
          },
          activeOffside: shownOffside && {
            side: shownOffside.side,
            slotIndex: shownOffside.slotIndex,
          },
          penaltyTakerName: sim.penaltyTakerName,
          addedTime,
        }
      }

      renderer.render(scene, camera)
      if (!ready) {
        ready = true
        onReady()
      }
      if (kickedOff && live.secondHalf) live.onSecondHalfKickoff?.()
      if (periodFinished) live.onPeriodEnd?.(periodFinished)
      if (foulTriggered) {
        live.onFoul?.(foulTriggered)
      }
      const publishFrame = (presented?: Promise<boolean | void>) => {
        if (frameHud) setHud(frameHud)
        if (penaltyCalled) live.onPenaltyCalled?.(penaltyCalled)
        if (penaltyTriggered) {
          if (presented) live.onPenalty?.(penaltyTriggered, presented)
          else live.onPenalty?.(penaltyTriggered)
        }
        if (scored) {
          replay = recording
          recording = []
          if (presented) live.onGoal?.(scored, presented)
          else live.onGoal?.(scored)
          onReplayAvailable(scored.event.minute)
        }
      }
      if (syncLiveMoments && frameHud && (scored || penaltyTriggered)) {
        // Publish the pitch, HUD and room scoreboard together. Let the composed reveal leave
        // the renderer before drawing the next frame or playing any sound from this moment.
        const gl = renderer.getContext()
        const identifier = `${timingId}-${++momentSequence.current}`
        frameHud.presentationFrame = identifier
        let resolve!: (presented?: boolean) => void
        const promise = new Promise<boolean | undefined>(done => { resolve = done })
        const cancel = afterBroadcastFrame(scoreRef.current, identifier, presented => {
          stopWaitingForFrame = undefined
          resolve(presented)
          lastNow = performance.now()
          rafId = window.requestAnimationFrame(animate)
        }, gl)
        stopWaitingForFrame = () => {
          cancel()
          // The scene went away (radio, a hidden page) before the frame settled. It did not fail
          // to show the moment: leave the verdict to the broadcast that follows.
          resolve(undefined)
        }
        flushSync(() => publishFrame(promise))
        return
      }
      // Ask for the next frame first: a synchronous commit can unmount the scene, which cancels it.
      rafId = window.requestAnimationFrame(animate)
      // The REPLAY badge and the picture switch in this paint; a batched label would miss it.
      if (frameHud && replaySwitched) flushSync(() => setHud(frameHud))
      publishFrame()
    }
    rafId = window.requestAnimationFrame(animate)

    return () => {
      window.cancelAnimationFrame(rafId)
      stopWaitingForFrame?.()
      observer?.disconnect()
      renderer.domElement.removeEventListener('webglcontextlost', handleContextLost)
      pitchTex.dispose()
      ballTex.dispose()
      crowdTex.dispose()
      trailGeo.dispose()
      trailMat.dispose()
      for (const { texture } of [...uniforms, ...keeperUniforms]) texture.dispose()
      const materials = new Set<THREE.Material>()
      scene.traverse((obj) => {
        if (isMesh(obj)) {
          obj.geometry.dispose()
          if (Array.isArray(obj.material)) obj.material.forEach(material => materials.add(material))
          else materials.add(obj.material)
        }
      })
      materials.forEach(material => material.dispose())
      renderer.dispose()
      renderer.forceContextLoss()
      if (renderer.domElement.parentNode === container) container.removeChild(renderer.domElement)
    }
  }, [home, seed, syncLiveMoments, timingId, onReady, onUnavailable, onReplayAvailable, onReplayEnd])

  return (
    <section className="match-pitch-3d" aria-label={L('Transmissão 3D da partida', '3D match broadcast', 'Transmisión 3D del partido')}>
      <div className="match-pitch-3d-bar">
        <span className="match-pitch-3d-badge is-3d">3D</span>
        <span className="match-pitch-3d-score">
          <strong>{leftName}</strong>{' '}
          <span className="match-pitch-3d-score-goals" ref={scoreRef} key={hud.presentationFrame} {...{ elementtiming: hud.presentationFrame }}>{leftGoals} – {rightGoals}</span>
          {' '}<strong>{rightName}</strong>
        </span>
        <div className="match-pitch-3d-bar-right">
          <button
            type="button"
            className="match-pitch-cam-btn"
            onClick={() => setCameraMode((m) => (m === 'tv' ? 'tactical' : m === 'tactical' ? 'goal' : 'tv'))}
          >
            {cameraMode === 'tv'
              ? L('Câm. TV', 'TV Cam', 'Cám. TV')
              : cameraMode === 'tactical'
                ? L('Câm. Tática', 'Tactical', 'Táctica')
                : L('Câm. Gol', 'Goal Cam', 'Cám. Gol')}
          </button>
          <button
            type="button"
            className="match-pitch-cam-btn"
            onClick={() => setHudOpen((v) => !v)}
          >
            {hudOpen ? 'HUD ✓' : 'HUD'}
          </button>
          <span className="match-pitch-3d-clock">{clockLabel ?? hud.addedTime ?? `${Math.min(matchEnd, Math.max(0, clock))}′`}</span>
        </div>
      </div>
      <div className="match-pitch-3d-stage match-pitch-3d-stage">
        <div ref={mountRef} className="match-pitch-3d-canvas" />
        {hudOpen && hud.action !== 'kickoff' && hud.action !== 'fulltime' && (
          <div className="match-pitch-3d-hud" aria-live="off">
            <span className={`match-pitch-hud-dot ${hudSide === 'left' ? 'is-left' : 'is-right'}`} />
            <strong>{hudPlayerName}</strong>
            <span>· {actionLabel(hud.action)}</span>
          </div>
        )}
        {isReplay && (
          <div className="match-pitch-3d-replay-badge">REPLAY</div>
        )}
        {(hud.action === 'halftime' || hud.action === 'fulltime') && (
          <div className="match-pitch-3d-replay-badge" role="status">{actionLabel(hud.action)}</div>
        )}
        {hud.activeGoal && (
          <div className="match-pitch-3d-goal" role="status">
            ⚽ {hud.activeGoal.isFreeKick
              ? L('GOL DE FALTA!', 'FREE-KICK GOAL!', '¡GOL DE TIRO LIBRE!')
              : L('GOL!', 'GOAL!', '¡GOL!')} {hud.activeGoal.scorer} ({hud.activeGoal.minute}′)
          </div>
        )}
        {!hud.activeGoal && hud.activeOffside && (
          <div className="match-pitch-3d-card is-offside" role="status">
            🚩 {L('IMPEDIMENTO', 'OFFSIDE', 'FUERA DE JUEGO')} · {teamPlayerLabel(hud.activeOffside.side, hud.activeOffside.slotIndex)}
          </div>
        )}
        {!hud.activeGoal && !hud.activeOffside && hud.activeFoul?.cardShown && hud.activeFoul.isPenalty && (
          <div className="match-pitch-3d-card is-penalty" role="status">
            ⚪ {L('PÊNALTI! Falta na área', 'PENALTY! Foul in the box', '¡PENAL! Falta en el área')}
            {hud.activeFoul.playerName ? ` · ${hud.activeFoul.playerName}` : ''}
          </div>
        )}
        {!hud.activeGoal && !hud.activeOffside && hud.activeFoul?.cardShown && hud.activeFoul.card !== 'none' && (
          <div className={`match-pitch-3d-card ${hud.activeFoul.card === 'red' ? 'is-red' : 'is-yellow'}`} role="status">
            {hud.activeFoul.card === 'red' ? '🟥' : '🟨'}{' '}
            {L(
              `FALTA · ${hud.activeFoul.card === 'red' ? 'Vermelho' : 'Amarelo'} p/ ${hud.activeFoul.playerName}`,
              `FOUL · ${hud.activeFoul.card === 'red' ? 'Red' : 'Yellow'} for ${hud.activeFoul.playerName}`,
              `FALTA · ${hud.activeFoul.card === 'red' ? 'Roja' : 'Amarilla'} a ${hud.activeFoul.playerName}`,
            )} ({hud.activeFoul.minute}′)
          </div>
        )}
      </div>
    </section>
  )
}
