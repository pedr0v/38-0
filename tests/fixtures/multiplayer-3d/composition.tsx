import { createRoot } from 'react-dom/client'
import '../../../src/index.css'
import { MultiplayerBroadcast } from '../../../src/components/MultiplayerBroadcast'
import { setLang } from '../../../src/i18n'
import { broadcastProps, fixture } from './fixture'

const match = {
  ...fixture, id: 'audio-composition', duration: 90, homeGoals: 3, winnerPlayerId: 'home',
  penaltyHomeGoals: null, penaltyAwayGoals: null, shootout: [],
  events: [
    { minute: 24, team: 'home' as const, scorer: 'Alex' },
    { minute: 25, team: 'away' as const, scorer: 'Sam' },
    { minute: 35, team: 'home' as const, scorer: 'Rui', penalty: true },
    { minute: 90, team: 'home' as const, scorer: 'Ivo' },
  ],
  incidents: [
    { minute: 34, icon: '⚪', text: 'Penalty to Rui', team: 'home' as const, penalty: 'call' as const, taker: 'Rui' },
    { minute: 35, icon: '⚽', text: 'Rui scores', team: 'home' as const, penalty: 'scored' as const, taker: 'Rui' },
  ],
}

setLang('en')
const root = createRoot(document.querySelector('#app')!)
const marker = document.querySelector<HTMLElement>('#frame-marker')!
const radioMatch = {
  ...match, id: 'audio-radio-timeout', homeGoals: 1, events: match.events.slice(0, 2), incidents: [],
}

const { slow, shootout, fallback, radio } = JSON.parse(document.querySelector('#probe-options')!.textContent!) as {
  slow: boolean; shootout: boolean; fallback: boolean; radio: boolean
}
let clock = radio ? 20 : shootout ? 120 : 33
if (radio) {
  // Stall the real renderer after the room advances. Leave the DOM and its timers
  // running so the production timeout can switch the broadcast to radio.
  const requestFrame = window.requestAnimationFrame.bind(window)
  window.requestAnimationFrame = callback => requestFrame(now => {
    if (clock < 90 || callback.name !== 'animate') callback(now)
  })
}
const rendered: Record<string, number> = {}
const paints: Record<string, { render: number; presented?: number; observed: number }> = {}
const radioProbes = new Map<string, string>()
Object.assign(window, { compositionRenderTimes: rendered, compositionPaints: paints })
new PerformanceObserver(list => {
  type ElementEntry = PerformanceEntry & { identifier: string; renderTime: number; presentationTime?: number }
  for (const entry of list.getEntries() as ElementEntry[]) {
    paints[entry.identifier] = { render: entry.renderTime, presented: entry.presentationTime, observed: performance.now() }
    const radioProbe = radioProbes.get(entry.identifier)
    if (radioProbe) {
      rendered[radioProbe] ??= entry.presentationTime || entry.renderTime
    } else if (entry.identifier.startsWith('probe-')) {
      rendered[entry.identifier.slice(6)] = entry.presentationTime || entry.renderTime
    }
  }
}).observe({ type: 'element' })
if (fallback) {
  // Keep the independent measurement observer running while exercising the application's
  // alternate path on a browser that does not advertise Element Timing support.
  const entries = PerformanceObserver.supportedEntryTypes.filter(type => type !== 'element')
  Object.defineProperty(PerformanceObserver, 'supportedEntryTypes', { value: entries })
}

function flagFrame(color: string) {
  if (marker.firstElementChild?.textContent === String(clock)) return
  marker.style.background = color
  const tag = document.createElement('span')
  tag.style.cssText = 'position:absolute;bottom:0;right:0;color:white'
  tag.setAttribute('elementtiming', `probe-${clock}`)
  tag.textContent = String(clock)
  marker.replaceChildren(tag)
}

// The marker is inserted before paint only once the real HUD, score and commentary agree.
// Chrome reports its first presentation and the test checks the corresponding pixels.
new MutationObserver(() => {
  const score = document.querySelector('.scoreline .score')?.textContent
  const commentary = document.querySelector('.broadcast-edition .commentary')?.textContent
  const penalty = document.querySelector('.match-pitch-3d-card.is-penalty')?.textContent
  const goal = document.querySelector('.match-pitch-3d-goal')?.textContent
  if (clock === 34 && score === '1 × 1' && penalty?.includes('PENALTY!') && commentary?.includes('Penalty to Rui')) {
    flagFrame('#f00')
  }
  if (clock === 35 && score === '2 × 1' && goal?.includes('Rui') && commentary?.includes('Rui scores')) {
    flagFrame('#0f0')
  }
  if (radio && clock === 90) {
    const names = ['Alex', 'Sam', 'Final whistle']
    for (const line of document.querySelectorAll('.commentary .event-copy')) {
      const index = names.findIndex(name => line.textContent?.includes(name))
      if (index >= 0) {
        const existingMarker = line.getAttribute('elementtiming')
        const identifier = existingMarker ?? `probe-radio-${index}`
        radioProbes.set(identifier, `radio-${index}`)
        if (!existingMarker) line.setAttribute('elementtiming', identifier)
      }
    }
  }
  if (clock === 90 && score === '3 × 1' && goal?.includes('Ivo') && commentary?.includes('Ivo')) {
    flagFrame('#00f')
  }
  const marks = document.querySelectorAll('.so-mark')
  const call = document.querySelector('.so-call')?.textContent
  const result = document.querySelector('.pens-banner')?.textContent
  if (clock === 124 && marks.length === 1 && marks[0].classList.contains('go') && call?.includes('Alex — SCORES!')) {
    flagFrame('#f00')
  }
  if (clock === 128 && marks.length === 2 && [...marks].some(mark => mark.classList.contains('miss')) && result?.includes('OUT ON PENALTIES')) {
    flagFrame('#0f0')
  }
}).observe(document.querySelector('#app')!, { subtree: true, childList: true, characterData: true })

if (slow) {
  // Run a slow render task before the first actual WebGL draw of every frame. Chrome still
  // renders the complete pitch; only its frame budget changes.
  const draw = WebGL2RenderingContext.prototype.drawElements
  let previousFrame = -1
  const stats = { slowDraws: 0 }
  Object.assign(window, { compositionRendererStats: stats })
  let frame = 0
  function countFrame() {
    frame++
    requestAnimationFrame(countFrame)
  }
  requestAnimationFrame(countFrame)
  WebGL2RenderingContext.prototype.drawElements = function (...args: Parameters<typeof draw>) {
    if (clock > 33 && previousFrame !== frame) {
      previousFrame = frame
      stats.slowDraws++
      const until = performance.now() + 40
      while (performance.now() < until) { /* simulate a long render */ }
    }
    draw.apply(this, args)
  }
}

function onRadioPresentation(_fixture: string, state: string | null) {
  Object.assign(window, { compositionRadioPresentation: state })
}

function update(next: number) {
  clock = next
  if (radio) {
    const final = clock === 90
    root.render(<MultiplayerBroadcast {...broadcastProps} fixture={radioMatch} duration={90} clock={clock}
      clockLabel={`${clock}′`} score={{ home: final ? 1 : 0, away: final ? 1 : 0 }} final={final}
      localizedRoundLabel="Round of 16" speed="fast" seed={21} mySide="home" playSounds
      onPresentation={onRadioPresentation} />)
    return
  }
  if (shootout) {
    root.render(<MultiplayerBroadcast {...broadcastProps} clock={clock} clockLabel="PENALTIES"
      shownKicks={clock === 128 ? 2 : clock === 124 ? 1 : 0} penaltyScore={{ home: clock >= 124 ? 1 : 0, away: 0 }}
      final={clock === 128} speed="fast" seed={21} playSounds />)
    return
  }
  root.render(<MultiplayerBroadcast {...broadcastProps} fixture={match} duration={90} clock={clock} clockLabel={`${clock}′`}
    score={{ home: clock >= 90 ? 3 : clock >= 35 ? 2 : 1, away: 1 }} final={clock === 90}
    localizedRoundLabel="Round of 16" incidentText={incident => incident.text}
    speed="fast" seed={21} mySide="home" playSounds />)
}

Object.assign(window, { advanceCompositionFixture: update })
update(clock)
