import { describe, expect, it } from 'vitest'
import type { GoalEvent } from '../src/engine/season'
import { BALL_RADIUS, createBallPhysics, FIXED_DT, launchBallToTarget, launchGroundPass, returnDeadBall, stepBallPhysics } from '../src/match3d/physics'
import { buildMatchVisualScript, scoreFromGoalEvents } from '../src/match3d/script'
import { cancelPenalty, createSim3DState, stepSim3D, updateSim3DTactics, type Sim3DAction, type Sim3DFoul, type Sim3DGoal, type Sim3DPenalty, type Sim3DState } from '../src/match3d/sim3d'
import { createPeriodEnding, periodClock, stepPeriodEnding } from '../src/match3d/period'
import { broadcastCameraTarget, isWebGLAvailable, PENALTY_ARC_ANGLE, PITCH_LENGTH_M, PITCH_WIDTH_M, pitchToWorld } from '../src/match3d/support'

// Set through a call, so TypeScript does not narrow `sim.action` to this value while stepSim3D changes it.
function setAction(sim: Sim3DState, action: Sim3DAction): void {
  sim.action = action
}

describe('3D match simulation and viewer', () => {
  const sampleEvents: GoalEvent[] = [
    { minute: 12, team: 'user', scorer: 'Zico' },
    { minute: 34, team: 'opp', scorer: 'Careca' },
    { minute: 67, team: 'user', scorer: 'Bebeto', assist: 'Zico' },
    { minute: 88, team: 'opp', scorer: 'Müller', penalty: true },
    { minute: 109, team: 'user', scorer: 'Romário' },
  ]

  it('maintains 100% score parity with the match engine at every minute (home and away)', () => {
    for (const home of [true, false]) {
      const script = buildMatchVisualScript(sampleEvents, 120, home, 42)
      expect(script.finalScore.user).toBe(3)
      expect(script.finalScore.opp).toBe(2)
      expect(script.finalScore.left).toBe(home ? 3 : 2)
      expect(script.finalScore.right).toBe(home ? 2 : 3)

      for (let m = 0; m <= 120; m++) {
        const expected = scoreFromGoalEvents(sampleEvents, m, home)
        const frame = script.sampleFrame(m)
        expect(frame.score).toEqual(expected)
        expect(script.scoreAt(m)).toEqual(expected)
      }
    }
  })

  it('is deterministic and keeps ball and all 22 players within pitch bounds', () => {
    const a = buildMatchVisualScript(sampleEvents, 90, true, 999)
    const b = buildMatchVisualScript(sampleEvents, 90, true, 999)

    for (const minute of [0, 11, 12, 34, 45, 66, 67, 90]) {
      const frameA = a.sampleFrame(minute)
      const frameB = b.sampleFrame(minute)
      expect(frameA).toEqual(frameB)
      expect(frameA.leftPlayers).toHaveLength(11)
      expect(frameA.rightPlayers).toHaveLength(11)
      expect(frameA.ball.x).toBeGreaterThanOrEqual(0)
      expect(frameA.ball.x).toBeLessThanOrEqual(100)
      expect(frameA.ball.y).toBeGreaterThanOrEqual(0)
      expect(frameA.ball.y).toBeLessThanOrEqual(64)
      for (const dot of [...frameA.leftPlayers, ...frameA.rightPlayers]) {
        expect(dot.x).toBeGreaterThanOrEqual(0)
        expect(dot.x).toBeLessThanOrEqual(100)
        expect(dot.y).toBeGreaterThanOrEqual(0)
        expect(dot.y).toBeLessThanOrEqual(64)
      }
    }

    expect(a.sampleFrame(12).activeGoal?.scorer).toBe('Zico')
    expect(a.sampleFrame(12).phase).toBe('goal-left')
    expect(a.sampleFrame(34).activeGoal?.scorer).toBe('Careca')
    expect(a.sampleFrame(34).phase).toBe('goal-right')
  })

  it('reflects manager tactics (offensive vs defensive block) and avoids ball swarming', () => {
    const offensive = buildMatchVisualScript([], 90, true, 17, { formationId: '4-2-4', style: 'offensive' })
    const defensive = buildMatchVisualScript([], 90, true, 17, { formationId: '4-4-2', style: 'defensive' })

    const avgOutfieldX = (players: { x: number; role: string }[]) => {
      const outfield = players.filter((p) => p.role !== 'gk')
      return outfield.reduce((sum, p) => sum + p.x, 0) / outfield.length
    }

    const offFrame = offensive.sampleFrame(25)
    const defFrame = defensive.sampleFrame(25)

    expect(avgOutfieldX(offFrame.leftPlayers)).toBeGreaterThan(avgOutfieldX(defFrame.leftPlayers) + 5)
    expect(offFrame.carrierId).toBeTruthy()
    expect(offFrame.presserId).toBeTruthy()
    expect(offFrame.carrierId?.[0]).not.toBe(offFrame.presserId?.[0])
    expect(offFrame.leftPlayers[0].y).toBeGreaterThanOrEqual(24)
    expect(offFrame.leftPlayers[0].y).toBeLessThanOrEqual(40)
  })

  it('maps normalized pitch coordinates symmetrically into world meters and puts goals inside the net', () => {
    expect(pitchToWorld(50, 32)).toEqual({ x: 0, y: 0, z: 0 })
    expect(pitchToWorld(2, 32)).toEqual({ x: -PITCH_LENGTH_M / 2, y: 0, z: 0 })
    expect(pitchToWorld(98, 32)).toEqual({ x: PITCH_LENGTH_M / 2, y: 0, z: 0 })
    expect(pitchToWorld(50, 2)).toEqual({ x: 0, y: 0, z: -PITCH_WIDTH_M / 2 })
    expect(pitchToWorld(50, 62, 1.5)).toEqual({ x: 0, y: 1.5, z: PITCH_WIDTH_M / 2 })
    expect(pitchToWorld(99.2, 32).x).toBeGreaterThan(PITCH_LENGTH_M / 2)
    expect(pitchToWorld(0.8, 32).x).toBeLessThan(-PITCH_LENGTH_M / 2)
  })

  it('keeps the broadcast camera on the sideline and zooms in on goals', () => {
    const openPlay = broadcastCameraTarget({ x: 20, y: 0, z: 10 }, false)
    const goalZoom = broadcastCameraTarget({ x: 48, y: 0, z: 2 }, true)

    expect(openPlay.position.y).toBeGreaterThan(25)
    expect(openPlay.position.z).toBeGreaterThan(35)
    expect(goalZoom.position.y).toBeLessThan(openPlay.position.y)
    expect(goalZoom.position.z).toBeLessThan(openPlay.position.z)
    expect(goalZoom.lookAt.x).toBeGreaterThan(openPlay.lookAt.x)
  })

  it('safely detects missing WebGL in Node environments', () => {
    expect(isWebGLAvailable()).toBe(false)
  })

  it('starts the second half from the center spot with the other team taking kickoff', () => {
    const firstHalf = createSim3DState(true, 17)
    const secondHalf = createSim3DState(true, 17, '4-3-3', 'balanced', 'right')
    const upcomingGoal: Sim3DGoal = {
      event: { minute: 46, team: 'user', scorer: 'QA scorer', penalty: true },
      index: 0,
      ready: true,
    }

    expect(firstHalf.possession).toBe('left')
    const taker = secondHalf.players[secondHalf.carrierIndex]
    for (let frame = 0; frame < 15; frame += 1) {
      stepSim3D(secondHalf, 45, 90, upcomingGoal)
      expect(secondHalf.action).toBe('kickoff')
      expect(secondHalf.ball).toEqual(createBallPhysics())
      expect(Math.hypot(taker.x, taker.z)).toBeLessThan(0.9)
    }
    for (let frame = 0; frame < 60 && secondHalf.action === 'kickoff'; frame += 1) {
      expect(secondHalf.ball).toEqual(createBallPhysics())
      expect(secondHalf.possession).toBe('right')
      expect(stepSim3D(secondHalf, 45, 90, upcomingGoal)).toBeUndefined()
    }
    expect(secondHalf.action).toBe('short-pass')
    expect(secondHalf.players[secondHalf.passerIndex]).toBe(taker)
    expect(taker.side).toBe('right')
    expect(taker.kickTimer).toBeGreaterThan(0)
    expect(secondHalf.ball.x).toBe(0)
    expect(secondHalf.ball.z).toBe(0)
    stepSim3D(secondHalf, 46, 90, upcomingGoal)
    expect(secondHalf.queuedGoal?.event).toBe(upcomingGoal.event)
  })

  it('keeps the ball on the spot after a goal until the kickoff taker can reach it', () => {
    const sim = createSim3DState(true, 17)
    const goal: Sim3DGoal = { event: { minute: 44, team: 'user', scorer: 'Scorer' }, index: 0, ready: true }
    setAction(sim, 'dribble')
    sim.ballState = 'carried'
    sim.carrierIndex = 9
    sim.players[9].x = 35
    sim.players[9].z = 2
    sim.ball = createBallPhysics(35, 2)
    for (let frame = 0; frame < 180 && !sim.activeGoal; frame += 1) stepSim3D(sim, 43, 90, goal)
    for (let frame = 0; frame < 180 && sim.action !== 'goal'; frame += 1) stepSim3D(sim, 43, 90, goal)
    expect(sim.action).toBe('goal')

    const taker = sim.players[20]
    for (let frame = 0; frame < 120 && sim.action === 'goal'; frame += 1) stepSim3D(sim, 44, 90, null)
    expect(sim.action).toBe('kickoff')
    expect(sim.ball).toEqual(createBallPhysics())
    // Goal reset puts all 22 players cleanly back in their own kickoff halves
    for (const player of sim.players) {
      if (player.side === 'left') expect(player.x).toBeLessThanOrEqual(0)
      else expect(player.x).toBeGreaterThanOrEqual(0)
    }

    // If a kickoff taker is not yet on the spot, the ball still waits on center
    taker.x = 42
    taker.z = 12
    let waitedForTaker = false
    for (let frame = 0; frame < 600 && sim.action === 'kickoff'; frame += 1) {
      const distance = Math.hypot(taker.x, taker.z)
      expect(sim.ball).toEqual(createBallPhysics())
      stepSim3D(sim, 44, 90, null)
      if (sim.kickoffTimer <= 0 && distance > 0.9) {
        expect(sim.ballState).toBe('kickoff-setup')
        waitedForTaker = true
      }
    }
    expect(waitedForTaker).toBe(true)
    expect(sim.action).toBe('short-pass')
    expect(sim.players[sim.passerIndex]).toBe(taker)
    expect(Math.hypot(taker.x, taker.z)).toBeLessThan(1)
    expect(taker.kickTimer).toBeGreaterThan(0)
  })

  it('keeps ground passes flat on the grass while lofted passes curve in the air and goals settle in the net', () => {
    // 1. Driven ground pass NEVER leaves the grass (no balloon passes)
    const ground = createBallPhysics(0, 0)
    const duration = launchGroundPass(ground, 16, 4, 5.5)
    expect(duration).toBeGreaterThan(0.5)
    let maxGroundY = 0
    for (let i = 0; i < Math.ceil(duration / FIXED_DT); i++) {
      stepBallPhysics(ground, FIXED_DT)
      if (ground.y > maxGroundY) maxGroundY = ground.y
    }
    expect(maxGroundY).toBe(BALL_RADIUS)
    expect(Math.hypot(ground.x - 16, ground.z - 4)).toBeLessThan(1.5)

    // 2. Lofted curling switch rises cleanly in the air and curves via Magnus spin
    const pass = createBallPhysics(0, 0)
    launchBallToTarget(pass, 24, BALL_RADIUS, 0, 1.0, 2.5, 0.9)
    let peakY = 0
    for (let i = 0; i < 60; i++) {
      stepBallPhysics(pass, FIXED_DT)
      if (pass.y > peakY) peakY = pass.y
    }
    expect(peakY).toBeGreaterThan(1.0)
    expect(pass.y).toBeGreaterThanOrEqual(BALL_RADIUS)

    // 3. Shot into goal crosses goal line (+52.5m) and settles inside the net (<= 54.7m)
    const shot = createBallPhysics(40, 1)
    launchBallToTarget(shot, 54.2, 1.2, 1.5, 0.45, 1.1, 0)
    for (let i = 0; i < 60; i++) stepBallPhysics(shot, FIXED_DT)
    expect(shot.x).toBeGreaterThan(PITCH_LENGTH_M / 2)
    expect(shot.x).toBeLessThanOrEqual(PITCH_LENGTH_M / 2 + 2.2)
  })

  it('builds up goals inside the penalty box instead of shooting from midfield', () => {
    const script = buildMatchVisualScript(sampleEvents, 120, true, 42)
    const preShot = script.sampleFrame(11)
    expect(preShot.ball.x).toBeGreaterThan(75)
    expect(preShot.leftPlayers[9].x).toBeGreaterThan(75)

    const prePen = script.sampleFrame(87)
    expect(prePen.ball.x).toBeLessThan(20)
  })

  it('runs a continuous 60Hz 3D match with zero player teleportation, active dribbling velocity, and goals entering the net', () => {
    const sim = createSim3DState(true, 101, '4-3-3', 'offensive')
    const seenActions = new Set<string>()
    let goalEnteredNet = false
    let carrierMovedWithVelocity = false
    let maxPlayerStep = 0

    let sawGoalKickoffReset = false
    for (let step = 0; step < 60 * 24; step++) {
      const prevPositions = sim.players.map((p) => ({ x: p.x, z: p.z }))
      const prevAction = sim.action
      const clock = 10 + (step / (60 * 6)) // smoothly spans 10.0 -> 14.0 across Zico's 12' goal
      const goal = { event: sampleEvents[0], index: 0, ready: clock >= 12 }
      const scored = stepSim3D(sim, clock, 90, goal)
      if (scored) expect(clock).toBeGreaterThanOrEqual(12)
      seenActions.add(sim.action)

      if (prevAction === 'goal' && sim.action === 'kickoff') {
        sawGoalKickoffReset = true
        for (const p of sim.players) {
          if (p.side === 'left') expect(p.x).toBeLessThanOrEqual(0)
          else expect(p.x).toBeGreaterThanOrEqual(0)
        }
      } else {
        for (let i = 0; i < 22; i++) {
          const d = Math.hypot(sim.players[i].x - prevPositions[i].x, sim.players[i].z - prevPositions[i].z)
          if (d > maxPlayerStep) maxPlayerStep = d
        }
      }
      if (sim.ballState === 'carried' && sim.action === 'dribble') {
        const c = sim.players[sim.carrierIndex]
        if (Math.hypot(c.vx, c.vz) > 1.5) carrierMovedWithVelocity = true
      }
      if (sim.action === 'goal' && sim.ball.x > PITCH_LENGTH_M / 2) {
        goalEnteredNet = true
      }
    }

    // Never teleports any player across the field in play (< 0.45m per 1/60s frame), while resetting cleanly after goals
    expect(sawGoalKickoffReset).toBe(true)
    expect(maxPlayerStep).toBeLessThan(0.45)
    expect(carrierMovedWithVelocity).toBe(true)
    expect(seenActions.has('short-pass') || seenActions.has('through-ball') || seenActions.has('switch')).toBe(true)
    expect(goalEnteredNet).toBe(true)
  })

  it('reports each requested goal only when the entire ball crosses the line', () => {
    const events: GoalEvent[] = [
      { minute: 1, team: 'opp', scorer: 'First scorer' },
      { minute: 8, team: 'user', scorer: 'Second scorer' },
      { minute: 8, team: 'opp', scorer: 'Third scorer' },
      { minute: 45, team: 'user', scorer: 'Penalty taker', penalty: true },
      { minute: 90, team: 'opp', scorer: 'Final scorer' },
    ]
    for (const home of [true, false]) {
      const sim = createSim3DState(home, 777, '4-3-3', 'balanced')
      let clock = 0
      for (const [index, event] of events.entries()) {
        const request: Sim3DGoal = { event, index: index === 2 ? 1 : 0, ready: false }
        // The fast ticker advances once per 60ms, while the scene steps at 2.2x speed.
        while (clock < event.minute - 1) {
          for (let frame = 0; frame < 8; frame += 1) {
            expect(stepSim3D(sim, clock, 90, event.minute <= clock + 4 ? request : null)).toBeUndefined()
          }
          clock += 1
        }
        const scoringLeft = home === (event.team === 'user')
        const direction = scoringLeft ? 1 : -1
        let scored: Sim3DGoal | undefined
        for (let frame = 0; frame < 60 * 12 && !scored; frame += 1) {
          const previousX = sim.ball.x
          scored = stepSim3D(sim, clock, 90, { ...request, ready: true })
          if (!scored) continue
          const line = PITCH_LENGTH_M / 2 + BALL_RADIUS
          expect(scored.event).toBe(event)
          expect(scored.index).toBe(request.index)
          expect(previousX * direction).toBeLessThan(line)
          expect(sim.ball.x * direction).toBeGreaterThanOrEqual(line)
          expect(Math.abs(sim.ball.z) + BALL_RADIUS).toBeLessThanOrEqual(3.66)
          expect(sim.ball.y + BALL_RADIUS).toBeLessThanOrEqual(2.62)
        }
        expect(scored?.event).toBe(event)
        for (let frame = 0; frame < 60; frame += 1) {
          expect(stepSim3D(sim, clock, 90, { ...request, ready: true })).toBeUndefined()
        }
      }
    }
  })

  it('drops a provisional goal after a tactical change replaces future events', () => {
    const sim = createSim3DState(true, 42)
    const request = { event: sampleEvents[0], index: 0, ready: false }
    for (let frame = 0; frame < 480; frame += 1) {
      expect(stepSim3D(sim, 11, 90, request)).toBeUndefined()
      expect(sim.shotWillScore).toBe(false)
    }
    for (let frame = 0; frame < 480; frame += 1) {
      expect(stepSim3D(sim, 12, 90, null)).toBeUndefined()
      expect(sim.activeGoal).toBeNull()
    }
  })

  it('never scores phantom goals in a 0-0 match and never aims passes at an opponent', () => {
    const sim = createSim3DState(true, 2026, '4-3-3', 'balanced')
    for (let step = 0; step < 60 * 40; step++) {
      const clock = 1 + Math.floor(step / 30)
      expect(stepSim3D(sim, clock, 90, null)).toBeUndefined()
      if (Math.abs(sim.ball.z) <= 3.66 && sim.ball.y <= 2.6) {
        expect(Math.abs(sim.ball.x)).toBeLessThanOrEqual(PITCH_LENGTH_M / 2)
      }

      // Every non-shot pass in flight is strictly aimed at a teammate on the passer's own side
      if (sim.ballState === 'in-flight' && sim.action !== 'shot' && sim.action !== 'header' && sim.targetPlayerIndex !== null) {
        const passer = sim.players[sim.passerIndex]
        const receiver = sim.players[sim.targetPlayerIndex]
        expect(receiver.side).toBe(passer.side)
      }
    }
  })

  it('simulates a visible foul, yellow card stoppage, and free-kick restart when a booking occurs', () => {
    for (const home of [true, false]) {
      const sim = createSim3DState(home, 91, '4-3-3', 'balanced')
      const foul: Sim3DFoul = {
        incident: { minute: 18, icon: '🟨', text: 'Zagueiro amarelado (1/3)' },
        index: 0,
        team: 'user',
        playerName: 'Zagueiro',
        slotIndex: 3,
        card: 'yellow',
        ready: false,
      }
      const triggered: Sim3DFoul[] = []

      // Before the booking minute arrives, no foul triggers prematurely.
      for (let frame = 0; frame < 180; frame += 1) {
        stepSim3D(sim, 16, 90, null, FIXED_DT, foul, (hit) => triggered.push(hit))
        expect(triggered).toHaveLength(0)
        expect(sim.action).not.toBe('foul')
      }

      // At the booking minute, the fouler challenges the opponent, draws the card, and play restarts with a free kick without teleporting anyone.
      let sawFoul = false
      let sawTackleAndFall = false
      let sawFreeKick = false
      let maxBookingStep = 0
      let prevPlayers = sim.players.map((p) => ({ x: p.x, z: p.z }))
      let prevBall = { x: sim.ball.x, z: sim.ball.z }
      for (let frame = 0; frame < 60 * 6; frame += 1) {
        stepSim3D(sim, 18, 90, null, FIXED_DT, { ...foul, ready: true }, (hit) => triggered.push(hit))
        for (let i = 0; i < 22; i++) {
          const stepDist = Math.hypot(sim.players[i].x - prevPlayers[i].x, sim.players[i].z - prevPlayers[i].z)
          if (stepDist > maxBookingStep) maxBookingStep = stepDist
        }
        if (sim.action === 'foul' && sim.activeFoul) {
          if (!sawFoul) {
            expect(Math.hypot(sim.ball.x - prevBall.x, sim.ball.z - prevBall.z)).toBeLessThan(0.5)
          }
          sawFoul = true
          expect(sim.ballState).toBe('dead-ball')
          expect(sim.activeFoul.playerName).toBe('Zagueiro')
          expect(sim.activeFoul.card).toBe('yellow')
          const fouler = sim.players[sim.activeFoul.foulerIndex]
          const victim = sim.players[sim.activeFoul.victimIndex]
          expect(fouler.side).toBe(home ? 'left' : 'right')
          expect(fouler.slotIndex).toBe(3)
          expect(victim.side).toBe(home ? 'right' : 'left')
          if (fouler.tackleTimer > 0 && victim.fallenTimer > 0) sawTackleAndFall = true
        } else if (sawFoul && sim.action === 'free-kick') {
          sawFreeKick = true
          expect(sim.possession).toBe(home ? 'right' : 'left')
          expect(sim.activeFoul).toBeNull()
        }
        prevPlayers = sim.players.map((p) => ({ x: p.x, z: p.z }))
        prevBall = { x: sim.ball.x, z: sim.ball.z }
      }

      expect(maxBookingStep).toBeLessThan(0.45)
      expect(triggered).toHaveLength(1)
      expect(triggered[0].playerName).toBe('Zagueiro')
      expect(sawFoul).toBe(true)
      expect(sawTackleAndFall).toBe(true)
      expect(sawFreeKick).toBe(true)
    }
  })

  it('stops a pass at the foul whistle and takes the free kick before the next event', () => {
    const sim = createSim3DState(true, 91)
    const foul: Sim3DFoul = {
      incident: { minute: 18, icon: '🟨', text: 'Defender booked (1/3)' },
      index: 0,
      team: 'user',
      playerName: 'Defender',
      slotIndex: 3,
      card: 'yellow',
      ready: true,
    }
    setAction(sim, 'short-pass')
    sim.ballState = 'in-flight'
    sim.flightTimer = 2
    stepSim3D(sim, 17, 90, null, FIXED_DT, foul)
    sim.foulWaitTimer = 1.25 - FIXED_DT / 2
    sim.flightTimer = FIXED_DT / 2

    const bookings: Sim3DFoul[] = []
    stepSim3D(sim, 17, 90, null, FIXED_DT, foul, (booking) => bookings.push(booking))
    expect(bookings).toEqual([])
    expect(sim.action).toBe('foul')
    expect(sim.ballState).toBe('dead-ball')
    expect(sim.activeFoul?.cardShown).toBe(false)
    const spot = { x: sim.ball.x, y: sim.ball.y, z: sim.ball.z }
    const penalty: Sim3DGoal = { event: { minute: 19, team: 'user', scorer: 'Forward', penalty: true }, index: 0, ready: true }

    for (let frame = 0; frame < 45; frame += 1) {
      stepSim3D(sim, 18, 90, null, FIXED_DT, foul, (booking) => bookings.push(booking))
    }
    expect(bookings).toEqual([])
    expect(sim.players[sim.activeFoul!.victimIndex].fallenTimer).toBeGreaterThan(0)
    while (sim.foulTimer > 0) stepSim3D(sim, 18, 90, penalty, FIXED_DT, foul, (booking) => bookings.push(booking))
    expect(bookings).toEqual([foul])
    expect(sim.action).toBe('free-kick')
    expect(sim.possession).toBe('right')
    expect(sim.ball).toMatchObject(spot)
    for (let frame = 0; frame < 60 && sim.action === 'free-kick'; frame += 1) {
      expect(stepSim3D(sim, 18, 90, penalty)).toBeUndefined()
    }
    expect(['short-pass', 'through-ball', 'switch', 'cross']).toContain(sim.action)
    expect(sim.ballState).toBe('in-flight')
    expect(sim.ball).toMatchObject(spot)
    expect(sim.passDestX).toBeLessThan(spot.x)
  })

  it('plays free kicks forward into attack and whips crosses from advanced wide spots', () => {
    for (const home of [true, false]) {
      const sim = createSim3DState(home, 77)
      const attackingSide: 'left' | 'right' = home ? 'left' : 'right'
      const dir = attackingSide === 'left' ? 1 : -1

      // 1. Midfield / defensive-half free kick goes forward toward attacking teammates (never back to defense)
      setAction(sim, 'free-kick')
      sim.ballState = 'carried'
      sim.possession = attackingSide
      sim.carrierIndex = (attackingSide === 'left' ? 0 : 11) + 5
      sim.holdTimer = 0
      sim.ball = createBallPhysics(-8 * dir, 4)
      sim.players[sim.carrierIndex].x = -8.7 * dir
      sim.players[sim.carrierIndex].z = 4
      stepSim3D(sim, 22, 90, null)
      expect(['short-pass', 'through-ball', 'switch']).toContain(sim.action)
      expect(sim.ballState).toBe('in-flight')
      expect((sim.passDestX - (-8 * dir)) * dir).toBeGreaterThan(2)
      expect(sim.players[sim.targetPlayerIndex!].role).not.toBe('gk')

      // 2. Wide attacking-third free kick whips a cross into the box for a header
      const crossSim = createSim3DState(home, 77)
      crossSim.action = 'free-kick'
      crossSim.ballState = 'carried'
      crossSim.possession = attackingSide
      crossSim.carrierIndex = (attackingSide === 'left' ? 0 : 11) + 8
      crossSim.holdTimer = 0
      crossSim.ball = createBallPhysics(28 * dir, 20)
      crossSim.players[crossSim.carrierIndex].x = 27.3 * dir
      crossSim.players[crossSim.carrierIndex].z = 20
      const strikerIdx = (attackingSide === 'left' ? 0 : 11) + 9
      crossSim.players[strikerIdx].x = 34 * dir
      crossSim.players[strikerIdx].z = 1
      stepSim3D(crossSim, 35, 90, null)
      expect(crossSim.action).toBe('cross')
      expect(crossSim.pendingHeader).toBe(true)
      expect(crossSim.passDestX * dir).toBeGreaterThan(32)
    }
  })

  it('delivers a driven 20m pass in about a second while keeping it flat', () => {
    const ball = createBallPhysics()
    const flight = launchGroundPass(ball, 20, 0)
    expect(flight).toBeLessThan(1.25)
    expect(ball.vx).toBeGreaterThan(20)
    for (let frame = 0; frame < Math.round(flight / FIXED_DT); frame += 1) stepBallPhysics(ball)
    expect(ball.x).toBeCloseTo(20, 0)
    expect(ball.y).toBe(BALL_RADIUS)
    expect(ball.vx).toBeGreaterThan(11)
  })

  it('connects crosses to a jumping teammate before launching the header', () => {
    for (const home of [true, false]) {
      const sim = createSim3DState(home, 101)
      setAction(sim, 'dribble')
      sim.carrierIndex = 8
      sim.holdTimer = 0
      sim.players[8].x = 33
      sim.players[8].z = 24
      sim.players[9].x = 37
      sim.players[9].z = 1
      sim.players[12].x = 40
      sim.ball = createBallPhysics(33, 24)
      stepSim3D(sim, 30, 90, null)
      expect(sim.action).toBe('cross')
      const receiver = sim.players[sim.targetPlayerIndex!]
      expect(receiver.side).toBe(sim.possession)
      let headed = false
      for (let frame = 0; frame < 180; frame += 1) {
        const previousAction = sim.action
        stepSim3D(sim, 30, 90, null)
        if (previousAction === 'cross' && sim.action === 'header') {
          expect(receiver.jumpTimer).toBeGreaterThan(0)
          expect(Math.hypot(sim.ball.x - receiver.x, sim.ball.z - receiver.z)).toBeLessThan(1.5)
          expect(sim.ball.y).toBeGreaterThan(1.4)
          headed = true
          break
        }
      }
      expect(headed).toBe(true)
    }
  })

  it('keeps the defending back line compact while the attacking team uses both wings', () => {
    const sim = createSim3DState(true, 12)
    setAction(sim, 'dribble')
    sim.carrierIndex = 5
    sim.holdTimer = 100
    sim.players[5].x = 10
    sim.players[5].z = 0
    sim.ball = createBallPhysics(10, 0)
    for (let frame = 0; frame < 180; frame += 1) {
      sim.holdTimer = 100
      stepSim3D(sim, 25, 90, null)
    }
    const defenders = sim.players.slice(12, 16).filter((_, index) => index + 12 !== sim.presserIndex)
    expect(Math.max(...defenders.map((player) => player.x)) - Math.min(...defenders.map((player) => player.x))).toBeLessThan(6)
    expect(sim.players[8].z).toBeLessThan(-18)
    expect(sim.players[10].z).toBeGreaterThan(18)
  })

  it('joins both ends of the penalty arc to the penalty-area line', () => {
    for (const sign of [-1, 1]) {
      const endX = 11 + 9.15 * Math.cos(sign * PENALTY_ARC_ANGLE)
      expect(endX).toBeCloseTo(16.5, 8)
      expect(Math.abs(9.15 * Math.sin(sign * PENALTY_ARC_ANGLE))).toBeLessThan(40.32 / 2)
    }
  })

  it('plays added time and finishes the last delivery before either period whistle', () => {
    for (const minute of [45, 90] as const) {
      const sim = createSim3DState(true, 18)
      setAction(sim, 'cross')
      sim.ballState = 'in-flight'
      const request = { minute, index: 2, addedMinutes: 3 }
      const period = createPeriodEnding(request, sim)
      expect(periodClock(period, 0)).toBe(`${minute}+1′`)
      for (let frame = 0; frame < 600; frame += 1) {
        expect(stepPeriodEnding(period, sim, FIXED_DT)).toBe(false)
      }
      expect(periodClock(period, period.elapsed)).toBe(`${minute}+3′`)
      setAction(sim, 'save')
      sim.ballState = 'carried'
      expect(stepPeriodEnding(period, sim, FIXED_DT)).toBe(true)
      expect(sim.action).toBe(minute === 45 ? 'halftime' : 'fulltime')
      expect(stepPeriodEnding(period, sim, FIXED_DT)).toBe(false)
    }

    // Holds whistle during an attacking dribble near the box, then blows once play returns to midfield
    const liveSim = createSim3DState(true, 18)
    liveSim.action = 'dribble'
    liveSim.ballState = 'carried'
    liveSim.ball.x = 28
    const latePeriod = createPeriodEnding({ minute: 90, index: 1, addedMinutes: 2 }, liveSim)
    for (let frame = 0; frame < 60 * 6; frame += 1) {
      expect(stepPeriodEnding(latePeriod, liveSim, FIXED_DT)).toBe(false)
    }
    liveSim.ball.x = 6
    expect(stepPeriodEnding(latePeriod, liveSim, FIXED_DT)).toBe(true)
    expect(liveSim.action).toBe('fulltime')

    // Also blows cleanly right after a goal celebration resets to center kickoff
    const goalResetSim = createSim3DState(true, 18)
    goalResetSim.action = 'kickoff'
    goalResetSim.ballState = 'kickoff-setup'
    const goalPeriod = createPeriodEnding({ minute: 90, index: 2, addedMinutes: 1 }, goalResetSim)
    for (let frame = 0; frame < 60 * 5; frame += 1) {
      if (stepPeriodEnding(goalPeriod, goalResetSim, FIXED_DT)) break
    }
    expect(goalPeriod.completed).toBe(true)
    expect(goalResetSim.action).toBe('fulltime')
  })

  it('whistles offside when an attacker receives a forward pass beyond the second-last opponent and restarts forward', () => {
    const sim = createSim3DState(true, 15)
    setAction(sim, 'dribble')
    sim.possession = 'left'
    sim.carrierIndex = 6
    sim.holdTimer = 0
    sim.offsideCooldown = 0
    sim.players[6].x = 10
    sim.players[6].z = 2
    sim.ball = createBallPhysics(10, 2)
    // Put all opposing outfield defenders behind x=22 on the opposite side so the lane to striker #9 is clean
    for (let i = 12; i < 22; i++) {
      sim.players[i].x = 20
      sim.players[i].z = -15
    }
    for (let i = 1; i < 11; i++) {
      if (i !== 6 && i !== 9) {
        sim.players[i].x = -42
        sim.players[i].z = -25
      }
    }
    sim.players[9].x = 30
    sim.players[9].z = 14

    let sawOffside = false
    let sawRestart = false
    let restartLineX = 0
    for (let frame = 0; frame < 60 * 5; frame += 1) {
      stepSim3D(sim, 25, 90, null)
      if (sim.action === 'offside' && sim.activeOffside) {
        sawOffside = true
        restartLineX = sim.offsideLineX
        expect(sim.ballState).toBe('dead-ball')
        expect(sim.activeOffside.playerIndex).toBe(9)
        expect(sim.offsideLineX).toBeLessThan(23)
        expect(sim.activeOffside.x).toBeCloseTo(restartLineX, 4)
      } else if (sawOffside && sim.action === 'free-kick') {
        sawRestart = true
        expect(sim.possession).toBe('right')
        expect(sim.ball.x).toBeCloseTo(restartLineX, 4)
        break
      }
    }
    expect(sawOffside).toBe(true)
    expect(sawRestart).toBe(true)
  })

  it('disallows offside goals even when a goal is ready and restarts on the offside line', () => {
    const sim = createSim3DState(true, 15)
    setAction(sim, 'dribble')
    sim.possession = 'left'
    sim.carrierIndex = 6
    sim.holdTimer = 0.05
    sim.offsideCooldown = 0
    sim.players[6].x = 18
    sim.players[6].z = 1
    sim.ball = createBallPhysics(18, 1)
    for (let i = 12; i < 22; i++) {
      sim.players[i].x = 24
      sim.players[i].z = -18
    }
    for (let i = 1; i < 11; i++) {
      if (i !== 6 && i !== 9) {
        sim.players[i].x = -42
        sim.players[i].z = -25
      }
    }
    sim.players[9].x = 40
    sim.players[9].z = 1
    const pendingGoal: Sim3DGoal = { event: { minute: 26, team: 'user', scorer: 'Striker', assist: 'Mid' }, index: 0, ready: true }

    // Even with a ready goal event, passing into an offside position must not stand as a goal.
    sim.targetPlayerIndex = 9
    sim.passerIndex = 6
    sim.ballState = 'in-flight'
    setAction(sim, 'through-ball')
    sim.queuedGoal = { ...pendingGoal, key: '26:0', side: 'left' }
    // Simulate a pass launched directly while #9 is offside past the 2nd-last defender (x=24)
    sim.offsideLineX = 24
    sim.pendingOffside = { side: 'left', playerIndex: 9, x: 24, z: 1, lineX: 24, triggerIn: 0.12 }
    sim.passDestX = 42
    sim.passDestZ = 1
    sim.flightTimer = 0.35

    let sawDisallowedOffside = false
    let sawLineRestart = false
    for (let frame = 0; frame < 60 * 5; frame += 1) {
      const scored = stepSim3D(sim, 26, 90, pendingGoal)
      if (!sawDisallowedOffside) expect(scored).toBeUndefined()
      if (sim.action === 'offside' && sim.activeOffside) {
        sawDisallowedOffside = true
        expect(sim.activeGoal).toBeNull()
      } else if (sawDisallowedOffside && sim.action === 'free-kick') {
        sawLineRestart = true
        expect(sim.possession).toBe('right')
        expect(sim.ball.x).toBeCloseTo(24, 4)
        break
      }
    }
    expect(sawDisallowedOffside).toBe(true)
    expect(sawLineRestart).toBe(true)
  })

  it('brings the ball to the offside spot without a jump and restarts on time', () => {
    let airborne = 0
    // These seeds call an offside with the ball more than 30 m from the spot.
    for (const [seed, home, style] of [[15, false, 'balanced'], [55, false, 'offensive'], [130, true, 'offensive'], [465, false, 'balanced']] as const) {
      const sim = createSim3DState(home, seed, '4-3-3', style)
      let calls = 0
      let stoppedFor = 0
      for (let frame = 0; frame < 60 * 80; frame += 1) {
        const before = { ...sim.ball }
        const wasOffside = sim.action === 'offside'
        const spot = sim.activeOffside
        stepSim3D(sim, 20, 90, null)
        if (sim.action !== 'offside' && !wasOffside) continue
        expect(Math.hypot(sim.ball.x - before.x, sim.ball.y - before.y, sim.ball.z - before.z), `seed ${seed}, frame ${frame}`).toBeLessThan(1)
        if (!wasOffside) {
          calls += 1
          stoppedFor = 0
          if (before.y > 1) airborne += 1
        } else if (sim.action === 'offside') {
          stoppedFor += FIXED_DT
        } else {
          expect(sim.action).toBe('free-kick')
          expect(stoppedFor).toBeLessThan(1.8)
          expect(before.x).toBeCloseTo(spot!.x, 4)
          expect(before.z).toBeCloseTo(spot!.z, 4)
          expect(before.y).toBe(BALL_RADIUS)
        }
      }
      expect(calls).toBeGreaterThan(0)
      expect(sim.action).not.toBe('offside')
    }
    expect(airborne).toBeGreaterThan(0)
  })

  it.each([
    { spot: { x: 30, z: 24 }, ball: { x: 52, y: 1, z: 3, vx: 30, vy: 0, vz: 2, spin: 0 } },
    // The pull to these spots is fast enough to pass the side net in a single step.
    { spot: { x: 49, z: 26 }, ball: { x: 52, y: 0.5, z: -1.5, vx: 32, vy: -3, vz: 9, spin: 0 } },
    { spot: { x: 49, z: -26 }, ball: { x: 52, y: 0.5, z: 1.5, vx: 32, vy: -3, vz: -9, spin: 0 } },
  ])('brings a ball out of the net through the goal mouth when an offside goal is disallowed (spot $spot.x, $spot.z)', ({ spot, ball }) => {
    const sim = createSim3DState(true, 15)
    const goal: Sim3DGoal = { event: { minute: 26, team: 'user', scorer: 'Striker' }, index: 0, ready: true }
    sim.ballState = 'in-flight'
    setAction(sim, 'shot')
    sim.shotWillScore = true
    sim.flightTimer = 0.5
    sim.activeGoal = { ...goal, key: '26:0', side: 'left' }
    sim.pendingOffside = { side: 'left', playerIndex: 9, ...spot, lineX: spot.x, triggerIn: 9 }
    Object.assign(sim.ball, ball)
    let behindLine = 0
    for (let frame = 0; frame < 60 * 3 && sim.action !== 'free-kick'; frame += 1) {
      expect(stepSim3D(sim, 26, 90, goal)).toBeUndefined()
      if (sim.ball.x <= 52.5) continue
      behindLine += 1
      expect(sim.ball.x).toBeLessThanOrEqual(52.5 + 2.15)
      expect(Math.abs(sim.ball.z)).toBeLessThanOrEqual(3.66)
    }
    expect(behindLine).toBeGreaterThan(10)
    expect(sim.action).toBe('free-kick')
    expect(sim.ball.x).toBeCloseTo(spot.x, 4)
    expect(sim.ball.z).toBeCloseTo(spot.z, 4)
  })

  it('keeps a ball beside the goal out of the net on its way to the offside spot', () => {
    const ball = { ...createBallPhysics(54.4, -4.4), y: 0.75, vx: 9, vz: -10 }
    let besideNet = 0
    let towardSpot = false
    for (let timeLeft = 1.65; timeLeft > 0; timeLeft -= FIXED_DT) {
      const beforeZ = ball.z
      returnDeadBall(ball, 45, 18.5, timeLeft)
      if (ball.x <= 52.5) continue
      besideNet += 1
      expect(ball.z).toBeLessThan(-3.66)
      towardSpot ||= ball.z > beforeZ
      if (towardSpot) expect(ball.z).toBeGreaterThanOrEqual(beforeZ)
    }
    expect(towardSpot).toBe(true)
    expect(besideNet).toBeGreaterThan(10)
    expect(ball.x).toBeCloseTo(45, 4)
    expect(ball.z).toBeCloseTo(18.5, 4)
  })

  it('waits for the ball to reach the grass before the offside free kick', () => {
    const sim = createSim3DState(true, 15)
    sim.ballState = 'in-flight'
    setAction(sim, 'through-ball')
    sim.flightTimer = 2
    sim.pendingOffside = { side: 'left', playerIndex: 9, x: 24, z: 1, lineX: 24, triggerIn: 0 }
    Object.assign(sim.ball, { x: 10, y: 1, z: 1, vx: 8, vy: 12, vz: 0, spin: 0 })
    stepSim3D(sim, 20, 90, null)
    expect(sim.action).toBe('offside')
    let stoppedFor = 0
    let height = sim.ball.y
    while (sim.action === 'offside' && stoppedFor < 5) {
      height = sim.ball.y
      stepSim3D(sim, 20, 90, null)
      stoppedFor += FIXED_DT
    }
    expect(sim.action).toBe('free-kick')
    expect(stoppedFor).toBeGreaterThan(2)
    expect(height).toBeLessThan(BALL_RADIUS + 0.3)
  })

  it('scores a direct curling free-kick goal over the wall when a goal is ready in shooting range', () => {
    for (const home of [true, false]) {
      const sim = createSim3DState(home, 88)
      const side: 'left' | 'right' = home ? 'left' : 'right'
      const dir = side === 'left' ? 1 : -1
      const goal: Sim3DGoal = { event: { minute: 55, team: 'user', scorer: 'Zico' }, index: 0, ready: true }

      setAction(sim, 'free-kick')
      sim.ballState = 'carried'
      sim.possession = side
      sim.carrierIndex = (side === 'left' ? 0 : 11) + 9
      sim.holdTimer = 0
      sim.ball = createBallPhysics(26 * dir, 4)
      sim.players[sim.carrierIndex].x = 25.3 * dir
      sim.players[sim.carrierIndex].z = 4

      let scored: Sim3DGoal | undefined
      let sawGoal = false
      for (let frame = 0; frame < 120 && !scored; frame += 1) {
        scored = stepSim3D(sim, 55, 90, goal)
        if (scored) sawGoal = true
      }
      expect(sawGoal).toBe(true)
      expect(sim.isFreeKickGoal).toBe(true)
      expect(sim.action).toBe('goal')
    }
  })

  it('never awards penalties spontaneously outside the box and triggers a foul inside the penalty box before scored and saved penalties', () => {
    // 1. Midfield / outside-the-box tackle challenge must NEVER award a spontaneous penalty
    const midfieldSim = createSim3DState(true, 44)
    const earlyCall: Sim3DPenalty = {
      incident: { minute: 15, icon: '⚪', text: 'PÊNALTI! Striker ajeita a bola...', team: 'user', penalty: 'call', taker: 'Striker' },
      index: 0,
      kind: 'call',
      team: 'user',
      takerName: 'Striker',
      ready: true,
    }
    for (let frame = 0; frame < 150; frame += 1) {
      if (Math.abs(midfieldSim.ball.x) > PITCH_LENGTH_M / 2 - 18) break
      stepSim3D(midfieldSim, 15, 90, null, FIXED_DT, null, undefined, earlyCall)
      if (Math.abs(midfieldSim.ball.x) <= PITCH_LENGTH_M / 2 - 16.5) {
        expect(midfieldSim.activeFoul?.isPenalty).not.toBe(true)
        expect(midfieldSim.action).not.toBe('penalty')
      }
    }

    // 2. Real build-up into the box -> defender foul inside the box -> penalty kick -> goal / save
    for (const kind of ['scored', 'missed'] as const) {
      const sim = createSim3DState(true, 44)
      const callPenalty: Sim3DPenalty = {
        incident: { minute: 32, icon: '⚪', text: 'PÊNALTI! Striker ajeita a bola...', team: 'user', penalty: 'call', taker: 'Striker' },
        index: 0,
        kind: 'call',
        team: 'user',
        takerName: 'Striker',
        ready: true,
      }
      const fired: Sim3DPenalty[] = []
      let sawBoxFoul = false

      let prevPlayers = sim.players.map((p) => ({ x: p.x, z: p.z }))
      let maxStep = 0
      for (let frame = 0; frame < 60 * 10 && fired.length === 0; frame += 1) {
        const prevBallInBox = sim.ball.x > PITCH_LENGTH_M / 2 - 16.5 && Math.abs(sim.ball.z) < 20.16
        stepSim3D(sim, 32, 90, null, FIXED_DT, null, undefined, callPenalty, (p) => fired.push(p))
        for (let i = 0; i < 22; i++) {
          const d = Math.hypot(sim.players[i].x - prevPlayers[i].x, sim.players[i].z - prevPlayers[i].z)
          if (d > maxStep) maxStep = d
        }
        prevPlayers = sim.players.map((p) => ({ x: p.x, z: p.z }))
        if (sim.action === 'foul' && sim.activeFoul?.isPenalty) {
          if (!sawBoxFoul) expect(prevBallInBox).toBe(true)
          sawBoxFoul = true
          expect(Math.abs(sim.activeFoul.x)).toBeGreaterThan(PITCH_LENGTH_M / 2 - 16.5)
          expect(Math.abs(sim.activeFoul.z)).toBeLessThan(20.16)
          expect(sim.players[sim.activeFoul.victimIndex].fallenTimer).toBeGreaterThan(0)
        }
      }
      expect(maxStep).toBeLessThan(0.45)
      expect(sawBoxFoul).toBe(true)
      expect(fired).toEqual([callPenalty])
      expect(sim.action).toBe('penalty')
      expect(sim.ball.x).toBeCloseTo(PITCH_LENGTH_M / 2 - 11, 5)

      if (kind === 'scored') {
        const penGoal: Sim3DGoal = { event: { minute: 33, team: 'user', scorer: 'Striker', penalty: true }, index: 0, ready: true }
        let scored: Sim3DGoal | undefined
        for (let frame = 0; frame < 180 && !scored; frame += 1) {
          scored = stepSim3D(sim, 33, 90, penGoal)
        }
        expect(scored?.event).toBe(penGoal.event)
        expect(sim.action).toBe('goal')
      } else {
        const missPenalty: Sim3DPenalty = {
          incident: { minute: 33, icon: '🧤', text: 'Striker bate... DEFENDE!', team: 'user', penalty: 'missed', taker: 'Striker' },
          index: 0,
          kind: 'missed',
          team: 'user',
          takerName: 'Striker',
          ready: true,
        }
        const missFired: Sim3DPenalty[] = []
        for (let frame = 0; frame < 180 && missFired.length === 0; frame += 1) {
          expect(stepSim3D(sim, 33, 90, null, FIXED_DT, null, undefined, missPenalty, (p) => missFired.push(p))).toBeUndefined()
        }
        expect(missFired).toEqual([missPenalty])
        expect(sim.action).toBe('save')
      }
    }
  })

  it.each([
    { team: 'user', end: 90 }, { team: 'opp', end: 90 }, { team: 'user', end: 120 }, { team: 'opp', end: 120 },
  ] as const)('shows the save of a penalty missed in the last minute before full time ($team, $end)', ({ team, end }) => {
    for (let seed = 40; seed < 50; seed += 1) {
      const sim = createSim3DState(true, seed)
      const penalty = (minute: number, kind: 'call' | 'missed'): Sim3DPenalty => ({
        incident: { minute, icon: '⚪', text: '', team, penalty: kind, taker: 'Striker' }, index: 0, kind, team, takerName: 'Striker', ready: true,
      })
      const call = penalty(end - 1, 'call')
      const missed = penalty(end, 'missed')
      const reported: Sim3DPenalty[] = []
      const report = (done: Sim3DPenalty) => reported.push(done)
      for (let frame = 0; frame < 60 * 20 && reported.length === 0; frame += 1) {
        stepSim3D(sim, end - 1, end, null, FIXED_DT, null, undefined, call, report)
      }
      expect(reported).toEqual([call])

      const actions: string[] = [sim.action]
      let saveShown = 0
      for (let frame = 0; frame < 60 * 5 && sim.action !== 'fulltime'; frame += 1) {
        // The room drops the penalty as soon as the scene reports it.
        const next = reported.includes(missed) ? null : missed
        expect(stepSim3D(sim, end, end, null, FIXED_DT, null, undefined, next, report)).toBeUndefined()
        if (actions.at(-1) !== sim.action) actions.push(sim.action)
        if (sim.action === 'save') {
          saveShown += FIXED_DT
          expect(reported).toEqual([call, missed])
        }
      }
      expect(actions).toEqual(['penalty', 'shot', 'save', 'fulltime'])
      expect(saveShown).toBeGreaterThan(0.8)
      const keeper = team === 'user' ? 11 : 0
      expect(sim.carrierIndex).toBe(keeper)
      expect(sim.ballState).toBe('carried')
      expect(sim.players[keeper].diveTimer).toBe(0)
      expect(reported).toEqual([call, missed])
    }
  })

  // Plays a penalty from the call to the end of the kick and returns who was fouled and who took it.
  function playPenalty(options: { home?: boolean; team?: 'user' | 'opp'; kind?: 'scored' | 'missed'; taker: string; names?: (string | undefined)[]; called?: boolean }) {
    const { home = true, team = 'user', kind = 'scored', taker, names, called = true } = options
    const sim = createSim3DState(home, 44)
    updateSim3DTactics(sim, '4-3-3', 'balanced', names)
    const penalty = (minute: number, step: 'call' | 'missed'): Sim3DPenalty => ({
      incident: { minute, icon: '⚪', text: '', team, penalty: step, taker }, index: 0, kind: step, team, takerName: taker, ready: true,
    })
    const goal: Sim3DGoal = { event: { minute: 33, team, scorer: taker, penalty: true }, index: 0, ready: true }
    let victim = -1
    let taken = -1
    let kicker = -1
    let shotTakerName = ''
    let largestStep = 0
    let waited = 0
    let calls = 0
    let ended = 0
    for (let frame = 0; frame < 60 * 20 && !ended; frame += 1) {
      const before = sim.players.map(({ x, z }) => ({ x, z }))
      const pending = called && !calls ? penalty(32, 'call') : kind === 'missed' ? penalty(33, 'missed') : null
      const scored = stepSim3D(sim, 32, 90, pending ? null : goal, FIXED_DT, null, undefined, pending, (done) => {
        if (done.kind === 'call') calls += 1
        else ended += 1
      })
      if (scored) ended += 1
      sim.players.forEach(({ x, z }, i) => { largestStep = Math.max(largestStep, Math.hypot(x - before[i].x, z - before[i].z)) })
      if (sim.activeFoul?.isPenalty) {
        victim = sim.activeFoul.victimIndex
        taken = sim.activeFoul.penaltyTakerIndex!
        expect(sim.activeFoul.playerName).toBe(taker)
        waited += 1
      } else if (victim >= 0 && sim.action === 'shot') {
        kicker = sim.passerIndex
        shotTakerName = sim.penaltyTakerName
      }
    }
    expect({ ended, calls }).toEqual({ ended: 1, calls: called ? 1 : 0 })
    expect(kicker).toBe(taken)
    expect(shotTakerName).toBe(taker)
    expect(largestStep).toBeLessThan(0.45)
    expect(waited).toBeLessThan(60 * 8)
    stepSim3D(sim, 33, 90, null)
    expect(sim.penaltyTakerName).toBe('')
    return { victim, taken }
  }
  const lineup = Array.from({ length: 11 }, (_, slot) => `Player ${slot}`)

  it.each([true, false])('has the named player of the line-up take the penalty from any outfield slot (home: %s)', (home) => {
    const start = home ? 0 : 11
    for (let slot = 1; slot < 11; slot += 1) {
      for (const kind of ['scored', 'missed'] as const) {
        expect(playPenalty({ home, kind, taker: lineup[slot], names: lineup }).taken).toBe(start + slot)
      }
    }
  })

  it('has the named player take a penalty goal that had no earlier call', () => {
    expect(playPenalty({ taker: lineup[3], names: lineup, called: false }).taken).toBe(3)
  })

  it('has the fouled player get up and take the penalty when he is the taker', () => {
    for (const called of [true, false]) {
      const { victim } = playPenalty({ taker: 'Nobody', names: lineup, called })
      expect(playPenalty({ taker: lineup[victim], names: lineup, called })).toEqual({ victim, taken: victim })
    }
  })

  it('has the fouled taker up at 60% of the stoppage, and another fouled player down until its end', () => {
    for (const called of [true, false]) {
      const { victim } = playPenalty({ taker: 'Nobody', names: lineup, called })
      for (const taker of [lineup[victim], lineup[victim === 3 ? 4 : 3]]) {
        const sim = createSim3DState(true, 44)
        updateSim3DTactics(sim, '4-3-3', 'balanced', lineup)
        const call: Sim3DPenalty = {
          incident: { minute: 32, icon: '⚪', text: '', team: 'user', penalty: 'call', taker }, index: 0, kind: 'call', team: 'user', takerName: taker, ready: true,
        }
        const goal: Sim3DGoal = { event: { minute: 33, team: 'user', scorer: taker, penalty: true }, index: 0, ready: true }
        const step = () => { stepSim3D(sim, 32, 90, called ? null : goal, FIXED_DT, null, undefined, called ? call : null) }
        for (let frame = 0; frame < 60 * 10 && !sim.activeFoul?.isPenalty; frame += 1) step()
        expect(sim.activeFoul?.victimIndex).toBe(victim)
        const duration = sim.foulTimer
        let down = 0
        while (sim.activeFoul && sim.players[victim].fallenTimer > 0) {
          step()
          down += FIXED_DT
        }
        if (taker === lineup[victim]) {
          expect(Math.abs(down / duration - 0.6)).toBeLessThan(0.05)
          expect(sim.activeFoul).not.toBeNull()
        } else {
          expect(down).toBeGreaterThanOrEqual(duration - FIXED_DT)
          expect(sim.activeFoul).toBeNull()
        }
      }
    }
  })

  // The two moments a line-up change can reach a penalty: the stoppage after the foul, and the ball on the spot.
  const penaltyMoments = ['stoppage', 'spot'] as const
  function cancelledPenalty(moment: typeof penaltyMoments[number], team: 'user' | 'opp', seed = 44) {
    const sim = createSim3DState(true, seed)
    const call: Sim3DPenalty = {
      incident: { minute: 32, icon: '⚪', text: '', team, penalty: 'call', taker: 'Striker' }, index: 0, kind: 'call', team, takerName: 'Striker', ready: true,
    }
    const reached = () => moment === 'spot' ? sim.action === 'penalty' : Boolean(sim.activeFoul?.isPenalty && sim.foulTimer < 1)
    for (let frame = 0; frame < 60 * 20 && !reached(); frame += 1) stepSim3D(sim, 31, 90, null, FIXED_DT, null, undefined, call)
    expect(reached()).toBe(true)
    const spot = { x: sim.ball.x, z: sim.ball.z }
    cancelPenalty(sim)
    expect({ x: sim.ball.x, z: sim.ball.z }).toEqual(spot)
    let largestStep = 0
    const step = (...[clock, goal = null, penalty = null, onPenalty]: [clock: number, goal?: Sim3DGoal | null, penalty?: Sim3DPenalty | null, onPenalty?: (penalty: Sim3DPenalty) => void]) => {
      const before = sim.players.map(({ x, z }) => ({ x, z }))
      const scored = stepSim3D(sim, clock, 90, goal, FIXED_DT, null, undefined, penalty, onPenalty)
      if (sim.action !== 'kickoff') {
        sim.players.forEach(({ x, z }, i) => { largestStep = Math.max(largestStep, Math.hypot(x - before[i].x, z - before[i].z)) })
      }
      return scored
    }
    return { sim, call, step, largestStep: () => largestStep }
  }

  it.each(penaltyMoments)('plays the next goal after a penalty is cancelled at the %s', (moment) => {
    for (const team of ['user', 'opp'] as const) {
      for (const scorer of ['user', 'opp'] as const) {
        for (const penalty of [false, true]) {
          const { sim, step, largestStep } = cancelledPenalty(moment, team)
          const goal: Sim3DGoal = { event: { minute: 33, team: scorer, scorer: 'Next', ...(penalty && { penalty }) }, index: 0, ready: true }
          let scored: Sim3DGoal | undefined
          let frames = 0
          let announced = false
          for (; frames < 60 * 20 && !scored; frames += 1) {
            scored = step(32, goal)
            if (sim.activeFoul?.isPenalty && sim.activeFoul.cardShown) announced = true
          }
          expect(scored?.event).toBe(goal.event)
          expect(announced).toBe(penalty)
          expect(sim.action).toBe('goal')
          expect(largestStep()).toBeLessThan(0.45)
        }
      }
    }
  })

  it.each(penaltyMoments)('restarts open play when nothing follows a penalty cancelled at the %s', (moment) => {
    for (const team of ['user', 'opp'] as const) {
      const { sim, step, largestStep } = cancelledPenalty(moment, team)
      const passers = new Set<number>()
      for (let frame = 0; frame < 60 * 10; frame += 1) {
        expect(step(32)).toBeUndefined()
        expect(sim.action).not.toBe('penalty')
        expect(sim.activeFoul?.isPenalty).not.toBe(true)
        if (sim.ballState === 'in-flight') passers.add(sim.passerIndex)
      }
      expect(passers.size).toBeGreaterThan(1)
      expect(largestStep()).toBeLessThan(0.45)
      const period = createPeriodEnding({ minute: 45, index: 0, addedMinutes: 1 }, sim)
      for (let frame = 0; frame < 60 * 25 && !period.completed; frame += 1) {
        step(44)
        stepPeriodEnding(period, sim, FIXED_DT)
      }
      expect(period.completed).toBe(true)
    }
  })

  it.each(penaltyMoments)('stages a new penalty drawn at the same minute as the one cancelled at the %s', (moment) => {
    const { sim, call, step } = cancelledPenalty(moment, 'user')
    const again: Sim3DPenalty = { ...call, incident: { ...call.incident } }
    const fired: Sim3DPenalty[] = []
    for (let frame = 0; frame < 60 * 30 && !fired.length; frame += 1) step(31, null, again, (penalty) => fired.push(penalty))
    expect(fired).toEqual([again])
    expect(sim.action).toBe('penalty')
  })

  it('does not act a call again after play left its penalty for a goal of the other side', () => {
    for (const team of ['user', 'opp'] as const) {
      for (const seed of [1, 2, 3, 4]) {
        const sim = createSim3DState(true, seed)
        const call: Sim3DPenalty = {
          incident: { minute: 30, icon: '⚪', text: '', team, penalty: 'call', taker: 'Striker' }, index: 0, kind: 'call', team, takerName: 'Striker', ready: true,
        }
        const goal: Sim3DGoal = { event: { minute: 31, team: team === 'user' ? 'opp' : 'user', scorer: 'Rival' }, index: 0, ready: true }
        const fired: Sim3DPenalty[] = []
        // The call stays on offer the whole time: only the scene knows that it was already acted.
        const step = (next: Sim3DGoal | null) => stepSim3D(sim, 30, 90, next, FIXED_DT, null, undefined, call, (penalty) => fired.push(penalty))
        for (let frame = 0; frame < 60 * 30 && !fired.length; frame += 1) step(null)
        expect(sim.action).toBe('penalty')
        let scored: Sim3DGoal | undefined
        for (let frame = 0; frame < 60 * 30 && !scored; frame += 1) scored = step(goal)
        expect(scored?.event).toBe(goal.event)
        for (let frame = 0; frame < 60 * 30; frame += 1) {
          step(null)
          expect(sim.activeFoul?.isPenalty).not.toBe(true)
        }
        expect(fired).toEqual([call])
      }
    }
  })

  it('leaves play alone when there is no penalty to cancel', () => {
    const sim = createSim3DState(true, 44)
    const untouched = createSim3DState(true, 44)
    for (let frame = 0; frame < 60 * 20; frame += 1) {
      if (frame % 90 === 0) cancelPenalty(sim)
      stepSim3D(sim, 20, 90, null)
      stepSim3D(untouched, 20, 90, null)
    }
    expect(sim).toEqual(untouched)
  })

  it('keeps the usual taker when the line-up does not name one', () => {
    const usual = playPenalty({ taker: 'Striker' })
    const vacant = lineup.map((name, slot) => slot === 5 ? undefined : name)
    for (const [taker, names] of [['Player 5', vacant], ['Player 0', lineup], ['Player 5', undefined], ['', vacant]] as const) {
      expect(playPenalty({ taker, names: names && [...names] })).toEqual(usual)
    }
    const against = playPenalty({ team: 'opp', taker: 'Rival' })
    expect(playPenalty({ team: 'opp', taker: 'Player 5', names: lineup })).toEqual(against)
  })

  it('never teleports players across the pitch on yellow/red bookings even across different slots', () => {
    for (const [card, team, slotIndex] of [
      ['yellow', 'user', 1] as const,
      ['yellow', 'opp', 8] as const,
      ['red', 'user', 4] as const,
    ]) {
      const sim = createSim3DState(true, 137 + slotIndex, '4-3-3', 'balanced')
      const foul: Sim3DFoul = {
        incident: { minute: 24, icon: card === 'red' ? '🟥' : '🟨', text: 'Falta tática' },
        index: 0,
        team,
        playerName: 'Volante',
        slotIndex,
        card,
        ready: true,
      }
      const triggered: Sim3DFoul[] = []
      let maxPlayerStep = 0
      let prevPlayers = sim.players.map((p) => ({ x: p.x, z: p.z }))
      for (let frame = 0; frame < 60 * 10; frame += 1) {
        stepSim3D(sim, 24, 90, null, FIXED_DT, foul, (hit) => triggered.push(hit))
        for (let i = 0; i < 22; i++) {
          const stepDist = Math.hypot(sim.players[i].x - prevPlayers[i].x, sim.players[i].z - prevPlayers[i].z)
          if (stepDist > maxPlayerStep) maxPlayerStep = stepDist
        }
        prevPlayers = sim.players.map((p) => ({ x: p.x, z: p.z }))
      }
      expect(triggered).toHaveLength(1)
      expect(maxPlayerStep).toBeLessThan(0.45)
    }
  })
})


it('changes tactics without resetting player positions or the current ball action', async () => {
  const sim = createSim3DState(true, 77)
  sim.ball.x = 17
  sim.action = 'dribble'
  const players = sim.players.map(({ x, z, vx, vz }) => ({ x, z, vx, vz }))
  const rng = sim.rngState
  updateSim3DTactics(sim, '4-4-2', 'offensive')
  expect(sim.leftFormation).toBe('4-4-2')
  expect(sim.leftStyleBias).toBe(7)
  expect(sim.players.map(({ x, z, vx, vz }) => ({ x, z, vx, vz }))).toEqual(players)
  expect(sim.ball.x).toBe(17)
  expect(sim.action).toBe('dribble')
  expect(sim.rngState).toBe(rng)
})

// The broadcast gives a moment 30 s before it leaves 3D, and a slow phone runs the scene behind the clock.
describe.each(['user', 'opp'] as const)('a penalty called for the %s side while the other one may have the ball', (team) => {
  it('is on the spot well before the broadcast gives up on the scene, and is taken once', () => {
    const incident = (kind: 'call' | 'missed'): Sim3DPenalty => ({
      incident: { minute: 30, icon: '', text: '', team, penalty: kind, taker: 'Striker' },
      index: 0, kind, team, takerName: 'Striker', ready: true,
    })
    const call = incident('call')
    const missed = incident('missed')
    for (let seed = 2; seed <= 180; seed += 2) {
      const sim = createSim3DState(true, seed, '3-5-2', 'balanced')
      for (let t = 0; t < 2 + (seed * 1.37) % 25; t += FIXED_DT) stepSim3D(sim, 20, 90, null)
      const fired: Sim3DPenalty[] = []
      let waited = 0
      let kicks = 0
      let largestStep = 0
      let largestRoll = 0
      for (let t = 0; t < 45 && fired.length < 2; t += FIXED_DT) {
        const before = sim.players.map(({ x, z }) => ({ x, z }))
        const { ball: { x: ballX, z: ballZ }, action } = sim
        stepSim3D(sim, 29, 90, null, FIXED_DT, null, undefined, fired.length ? missed : call, (done) => fired.push(done))
        if (!fired.length) waited += FIXED_DT
        if (action === 'penalty' && sim.action === 'shot') kicks += 1
        sim.players.forEach(({ x, z }, i) => { largestStep = Math.max(largestStep, Math.hypot(x - before[i].x, z - before[i].z)) })
        largestRoll = Math.max(largestRoll, Math.hypot(sim.ball.x - ballX, sim.ball.z - ballZ))
      }
      expect({ seed, fired, kicks }).toEqual({ seed, fired: [call, missed], kicks: 1 })
      expect({ seed, inTime: waited < 24 }).toEqual({ seed, inTime: true })
      expect(largestStep).toBeLessThan(0.45)
      expect(largestRoll).toBeLessThan(1.5)
    }
  }, 30_000)
})

// Another player stands where these takers have to go, and neither gives way.
describe.each([
  { blocker: 'the goalkeeper of the other side', team: 'opp', seed: 394, home: true, formation: '4-2-4', style: 'offensive', slotIndex: 5 },
  { blocker: 'the goalkeeper of the other side', team: 'opp', seed: 1395, home: false, formation: '4-3-3', style: 'balanced', slotIndex: 6 },
  { blocker: 'a forward of the other side', team: 'user', seed: 988, home: true, formation: '3-5-2', style: 'offensive', slotIndex: null },
  { blocker: 'a forward of the other side', team: 'opp', seed: 1227, home: false, formation: '4-2-3-1', style: 'balanced', slotIndex: 8 },
] as const)('a booking whose free kick is blocked by $blocker (seed $seed)', ({ team, seed, home, formation, style, slotIndex }) => {
  it('restarts play from the spot of the foul without a jump, and the penalty that follows is taken', () => {
    const booking: Sim3DFoul = {
      incident: { minute: 30, icon: '🟨', text: '', team },
      index: 0, team, playerName: 'Booked', slotIndex, card: 'yellow', ready: true,
    }
    const penalty = (kind: 'call' | 'missed'): Sim3DPenalty => ({
      incident: { minute: 32, icon: '', text: '', team: 'user', penalty: kind, taker: 'Striker' },
      index: 0, kind, team: 'user', takerName: 'Striker', ready: true,
    })
    const call = penalty('call')
    const missed = penalty('missed')
    const sim = createSim3DState(home, seed, formation, style)
    for (let t = 0; t < 2 + (seed * 1.37) % 25; t += FIXED_DT) stepSim3D(sim, 20, 90, null)

    const spot = { x: NaN, z: NaN }
    let stopped = 0
    let largestStep = 0
    let largestRoll = 0
    for (let t = 0; t < 30 && (sim.activeFoul || !stopped); t += FIXED_DT) {
      const before = sim.players.map(({ x, z }) => ({ x, z }))
      const { x: ballX, z: ballZ } = sim.ball
      stepSim3D(sim, 29, 90, null, FIXED_DT, booking)
      if (sim.activeFoul) {
        Object.assign(spot, { x: sim.activeFoul.x, z: sim.activeFoul.z })
        stopped += FIXED_DT
      }
      sim.players.forEach(({ x, z }, i) => { largestStep = Math.max(largestStep, Math.hypot(x - before[i].x, z - before[i].z)) })
      largestRoll = Math.max(largestRoll, Math.hypot(sim.ball.x - ballX, sim.ball.z - ballZ))
    }
    expect(sim.action).toBe('free-kick')
    expect(stopped).toBeLessThan(8)
    expect(sim.ball).toMatchObject(spot)
    const taker = sim.players[sim.carrierIndex]
    expect(Math.hypot(taker.x - spot.x, taker.z - spot.z)).toBeLessThan(1.5)
    expect(largestStep).toBeLessThan(0.45)
    expect(largestRoll).toBeLessThan(1.5)

    const fired: Sim3DPenalty[] = []
    for (let t = 0; t < 45 && fired.length < 2; t += FIXED_DT) {
      stepSim3D(sim, 31, 90, null, FIXED_DT, null, undefined, fired.length ? missed : call, (done) => fired.push(done))
    }
    expect(fired).toEqual([call, missed])
  })
})
