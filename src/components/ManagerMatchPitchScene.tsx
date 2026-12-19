import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  BoxGeometry, CapsuleGeometry, CircleGeometry, Mesh, MeshBasicMaterial, PerspectiveCamera,
  PlaneGeometry, RingGeometry, Scene, SphereGeometry, WebGLRenderer,
} from 'three'
import type { Formation } from '../engine/formations'
import type { MatchIncident } from '../engine/roster'
import type { GoalEvent } from '../engine/season'
import type { PlayStyle } from '../engine/sim'
import { L } from '../i18n'
import { cappedPixelRatio } from '../match3d/pixelRatio'
import { pitchLines } from '../pitchLayout'
import './ManagerMatchPitchScene.css'

export interface ManagerMatchPitchProps {
  clock: number
  paused: boolean
  home: boolean
  formation: Formation
  style: PlayStyle
  lineup: readonly (number | null)[]
  events: readonly GoalEvent[]
  incidents: readonly MatchIncident[] | undefined
  userName: string
  opponentName: string
}

const HALF_LENGTH = 52.5
const HALF_WIDTH = 34
const SHOT_MS = 1050
const REPLAY_MS = 2600
const OPPOSITION = [[0, 1, 2], [3, 4, 5], [6, 7, 8, 9], [10]]

function positionsFrom(formation: Formation) {
  return pitchLines(formation).map((line) => line.map(({ slot, back }) => ({ slot, back })))
}

function presentScene(canvas: HTMLCanvasElement, read: () => ManagerMatchPitchProps & { replay: GoalEvent | null }, finishReplay: () => void, fail: (error: Error) => void) {
  const renderer = new WebGLRenderer({ canvas, antialias: true })
  const scene = new Scene()
  const camera = new PerspectiveCamera(47, 1, 1, 300)
  camera.position.set(5, 86, 84)
  camera.lookAt(0, 0, 0)
  const geometries = new Set<PlaneGeometry | BoxGeometry | CapsuleGeometry | RingGeometry | CircleGeometry | SphereGeometry>()
  const materials = new Map<number, MeshBasicMaterial>()
  const mesh = (geometry: Parameters<typeof geometries.add>[0], color: number, x: number, y: number, z: number) => {
    geometries.add(geometry)
    let material = materials.get(color)
    if (!material) {
      material = new MeshBasicMaterial({ color })
      materials.set(color, material)
    }
    const object = new Mesh(geometry, material)
    object.position.set(x, y, z)
    scene.add(object)
    return object
  }
  const field = (w: number, h: number, x: number, z: number, color: number, y = 0.02) => {
    mesh(new PlaneGeometry(w, h), color, x, y, z).rotation.x = -Math.PI / 2
  }
  const white = 0xf3f5f0
  const line = (w: number, h: number, x: number, z: number) => field(w, h, x, z, white)
  const loss = () => fail(new Error('The 3D pitch lost its WebGL context'))
  let frame = 0
  const dispose = ({ abandon = false } = {}) => {
    cancelAnimationFrame(frame)
    canvas.removeEventListener('webglcontextlost', loss)
    for (const geometry of geometries) geometry.dispose()
    for (const material of materials.values()) material.dispose()
    renderer.dispose()
    // Strict Mode restarts the effect on the same canvas, still in the page: its context must
    // survive that. A canvas that left the page would hold its context until garbage collection,
    // and so would one whose setup failed: the error drops it with no cleanup left to run.
    if (abandon || !canvas.isConnected) renderer.forceContextLoss()
  }

  try {
    renderer.setClearColor(0x101a17)
    renderer.setPixelRatio(cappedPixelRatio())
    canvas.addEventListener('webglcontextlost', loss)
    const stripe = 2 * HALF_LENGTH / 10
    for (let i = 0; i < 10; i += 1) {
      field(stripe, 2 * HALF_WIDTH, -HALF_LENGTH + (i + 0.5) * stripe, 0, i % 2 ? 0x237541 : 0x2b8549, 0)
    }
    line(0.32, 2 * HALF_WIDTH, 0, 0)
    mesh(new RingGeometry(8.9, 9.2, 48), white, 0, 0.04, 0).rotation.x = -Math.PI / 2
    mesh(new CircleGeometry(0.35), white, 0, 0.04, 0).rotation.x = -Math.PI / 2
    for (const side of [-1, 1]) {
      line(2 * HALF_LENGTH, 0.32, 0, side * HALF_WIDTH)
      line(0.32, 2 * HALF_WIDTH, side * HALF_LENGTH, 0)
      line(0.28, 40.3, side * (HALF_LENGTH - 16.5), 0)
      for (const corner of [-1, 1]) {
        line(16.5, 0.28, side * (HALF_LENGTH - 8.25), corner * 20.15)
        mesh(new BoxGeometry(0.24, 2.44, 0.24), white, side * HALF_LENGTH, 1.22, corner * 3.66)
      }
      mesh(new BoxGeometry(0.24, 0.24, 7.56), white, side * HALF_LENGTH, 2.44, 0)
    }
    const body = new CapsuleGeometry(0.62, 1.1, 3, 8)
    const user = Array.from({ length: 11 }, () => mesh(body, 0xffd34e, 0, 1.2, 0))
    const opponent = Array.from({ length: 11 }, () => mesh(body, 0x55a9ff, 0, 1.2, 0))
    const ball = mesh(new SphereGeometry(0.45, 10, 8), white, 0, 0.45, 0)
    let previousClock = -1
    let previousReplay: GoalEvent | null = null
    let shot: GoalEvent | undefined
    let shotStart = 0
    let replayStart = 0
    let lastTime = 0
    let motion = 0
    let width = 0
    let height = 0
    let formation: Formation | undefined
    let lines: ReturnType<typeof positionsFrom> = []

    function animate(now: number) {
      try {
        const state = read()
        const delta = lastTime ? Math.min(now - lastTime, 40) : 0
        lastTime = now
        if (!state.paused) motion += delta
        if (state.clock !== previousClock) {
          shot = previousClock < 0 ? undefined : state.events.find((event) => event.minute === state.clock)
          shotStart = motion
          previousClock = state.clock
        }
        if (state.replay !== previousReplay) {
          replayStart = now
          previousReplay = state.replay
        }
        if (state.replay && now - replayStart >= REPLAY_MS) finishReplay()
        if (state.formation !== formation) {
          formation = state.formation
          lines = positionsFrom(formation)
        }
        const nextWidth = canvas.clientWidth
        const nextHeight = canvas.clientHeight
        if (nextWidth && nextHeight && (nextWidth !== width || nextHeight !== height)) {
          width = nextWidth
          height = nextHeight
          camera.aspect = width / height
          camera.updateProjectionMatrix()
          renderer.setSize(width, height, false)
        }
        const userSide = (state.home ? -1 : 1) * (state.clock > 45 ? -1 : 1)
        const press = state.style === 'offensive' ? 5 : state.style === 'defensive' ? -5 : 0
        const liveGoal = state.replay ?? (motion - shotStart < SHOT_MS ? shot : undefined)
        const incident = state.incidents?.find((entry) => entry.minute === state.clock)
        const ballProgress = state.replay ? (now - replayStart) / REPLAY_MS : (motion - shotStart) / SHOT_MS
        const t = Math.min(1, ballProgress)
        if (liveGoal) {
          const defendingSide = liveGoal.team === 'user' ? -userSide : userSide
          const start = liveGoal.penalty ? 41.5 : 21
          ball.position.set(defendingSide * (start + (HALF_LENGTH + 0.4 - start) * t), 0.45 + Math.sin(t * Math.PI) * 2.4, 2.8 * (1 - t))
        } else if (incident?.penalty) {
          ball.position.set((incident.team === 'opp' ? userSide : -userSide) * 41.5, 0.45, 0)
        } else if (state.clock === 0 || state.clock === 45 || state.clock === 90) {
          ball.position.set(0, 0.45, 0)
        } else {
          ball.position.set(Math.sin(motion / 1500 + state.clock / 5) * 37, 0.45, Math.sin(motion / 900) * 19)
        }

        const move = (player: Mesh, side: number, row: number, rows: number, column: number, columns: number, advance: number, back = false) => {
          const keeper = row === rows - 1
          const depth = keeper ? 47 : 9 + row * 33 / (rows - 1) - advance + (back ? 3 : 0)
          const chase = keeper ? 0 : ball.position.x * 0.17
          player.position.x = side * depth + chase
          player.position.z = side * ((column - (columns - 1) / 2) * Math.min(12, 56 / columns)) + (keeper ? 0 : ball.position.z * 0.15)
        }
        lines.forEach((line, row) => line.forEach(({ slot, back }, column) => {
          const player = user[slot]
          player.visible = state.lineup[slot] != null
          move(player, userSide, row, lines.length, column, line.length, press, back)
        }))
        OPPOSITION.forEach((line, row) => line.forEach((slot, column) => {
          move(opponent[slot], -userSide, row, OPPOSITION.length, column, line.length, 0)
        }))
        if (width && height) renderer.render(scene, camera)
        frame = requestAnimationFrame(animate)
      } catch (error) {
        fail(error instanceof Error ? error : new Error('Could not draw the 3D pitch'))
      }
    }

    frame = requestAnimationFrame(animate)
    return dispose
  } catch (error) {
    dispose({ abandon: true })
    throw error
  }
}

export default function ManagerMatchPitchScene(props: ManagerMatchPitchProps) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const [visible, setVisible] = useState(true)
  const [replay, setReplay] = useState<GoalEvent | null>(null)
  const [error, setError] = useState<Error | null>(null)
  const latest = useRef({ ...props, replay })
  useLayoutEffect(() => { latest.current = { ...props, replay } }, [props, replay])
  useEffect(() => {
    if (!visible || !canvas.current) return
    return presentScene(canvas.current, () => latest.current, () => setReplay(null), setError)
  }, [visible])
  if (error) throw error

  const lastGoal = props.events.findLast((event) => event.minute <= props.clock)
  return (
    <section className="manager-match-pitch" aria-label={L('Transmissão 3D', '3D broadcast', 'Transmisión 3D')}>
      {visible && <canvas ref={canvas} aria-hidden="true" />}
      <div className="manager-match-pitch-controls">
        <button type="button" className="btn mini ghost" onClick={() => { setVisible(!visible); setReplay(null) }}>
          {visible ? L('Ocultar 3D', 'Hide 3D', 'Ocultar 3D') : L('Mostrar 3D', 'Show 3D', 'Mostrar 3D')}
        </button>
        {visible && lastGoal && (
          <button type="button" className="btn mini ghost" onClick={() => setReplay(lastGoal)} disabled={replay !== null}>
            {L('Replay do gol', 'Goal replay', 'Repetir gol')} {lastGoal.minute}′
          </button>
        )}
        {visible && <div className="manager-match-pitch-teams"><span>{props.userName}</span><span>{props.opponentName}</span></div>}
      </div>
    </section>
  )
}
