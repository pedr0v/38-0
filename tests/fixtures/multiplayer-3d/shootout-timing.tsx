// Fixture for scripts/measure-multiplayer-shootout-timing.mjs: a ten-kick shootout on the real
// MultiplayerBroadcast in 3D. An independent Element Timing probe marks the first frame that shows
// each kick, and the app's own Element Timing can be left native, delayed or hidden. The renderer can
// also spend 40 ms before every WebGL frame, as a busy phone does.
import { createRoot } from 'react-dom/client'
import '../../../src/index.css'
import { MultiplayerBroadcast } from '../../../src/components/MultiplayerBroadcast'
import { setLang } from '../../../src/i18n'
import type { MultiplayerLiveFixture } from '../../../src/multiplayer'
import { broadcastProps } from './fixture'

// Home 4 (miss on kick 7), away 3 (misses on kicks 4 and 10): the tenth kick decides it.
const takers = ['Alex', 'Sam', 'Rui', 'Ivo', 'Teo', 'Gil', 'Nuno', 'Davi', 'Caio', 'Luca']
const scored = [true, true, true, false, true, true, false, true, true, false]
const shootout = takers.map((taker, index) => ({ team: index % 2 ? 'away' as const : 'home' as const, taker, scored: scored[index] }))
const KICKS = shootout.length
const fixture: MultiplayerLiveFixture = {
  ...broadcastProps.fixture, id: 'shootout-timing', penaltyHomeGoals: 4, penaltyAwayGoals: 3, winnerPlayerId: 'home', shootout,
}

const options = JSON.parse(document.querySelector('#probe-options')!.textContent!) as {
  elementTiming: 'native' | 'delayed' | 'disabled'; delayMs: number; slow: boolean
}

setLang('en')
const marker = document.querySelector<HTMLElement>('#frame-marker')!
const presented: Record<number, number> = {}
const flagged: Record<number, number> = {}
const NativeObserver = window.PerformanceObserver
type ElementEntry = PerformanceEntry & { identifier: string; renderTime: number; presentationTime?: number }
// Created before any patch below, so it always sees the real entries.
new NativeObserver(list => {
  for (const entry of list.getEntries() as ElementEntry[]) {
    if (entry.identifier.startsWith('probe-kick-')) {
      presented[Number(entry.identifier.slice('probe-kick-'.length))] ??= entry.presentationTime || entry.renderTime
    }
  }
}).observe({ type: 'element' })

if (options.elementTiming === 'disabled') {
  // The app sees a browser without Element Timing (Safari, the iOS home-screen web app).
  const entries = NativeObserver.supportedEntryTypes.filter(type => type !== 'element')
  Object.defineProperty(NativeObserver, 'supportedEntryTypes', { value: entries })
} else if (options.elementTiming === 'delayed') {
  // The app's entries arrive late, as on a busy renderer.
  class DelayedObserver extends NativeObserver {
    constructor(callback: PerformanceObserverCallback) {
      super((list, observer) => {
        const entries = list.getEntries()
        const delayed = { getEntries: () => entries, getEntriesByName: (name: string) => entries.filter(entry => entry.name === name),
          getEntriesByType: (type: string) => entries.filter(entry => entry.entryType === type) } as PerformanceObserverEntryList
        window.setTimeout(() => callback(delayed, observer), options.delayMs)
      })
    }
  }
  window.PerformanceObserver = DelayedObserver
}

if (options.slow) {
  // Run a slow task before the first WebGL draw of every frame. The full pitch still renders.
  const draw = WebGL2RenderingContext.prototype.drawElements
  let frame = 0
  let slowFrame = -1
  const countFrame = () => { frame++; requestAnimationFrame(countFrame) }
  requestAnimationFrame(countFrame)
  WebGL2RenderingContext.prototype.drawElements = function (...args: Parameters<typeof draw>) {
    if (slowFrame !== frame) {
      slowFrame = frame
      const until = performance.now() + 40
      while (performance.now() < until) { /* a long render */ }
    }
    draw.apply(this, args)
  }
}

let shown = 0
function flagFrame(kick: number) {
  if (marker.firstElementChild?.textContent === String(kick)) return
  marker.style.background = kick % 2 ? '#f00' : '#0f0'
  const tag = document.createElement('span')
  tag.style.cssText = 'position:absolute;bottom:0;right:0;color:white'
  tag.setAttribute('elementtiming', `probe-kick-${kick}`)
  tag.textContent = String(kick)
  flagged[kick] = performance.now()
  marker.replaceChildren(tag)
}

// The probe enters the same DOM commit that first shows the kick's mark, so its paint is the reveal.
new MutationObserver(() => {
  const marks = document.querySelectorAll('.so-mark').length
  if (marks > 0 && marks <= shown) flagFrame(marks)
}).observe(document.querySelector('#app')!, { subtree: true, childList: true, characterData: true, attributes: true })

const root = createRoot(document.querySelector('#app')!)
function update(next: number) {
  shown = next
  const home = shootout.slice(0, next).filter(kick => kick.team === 'home' && kick.scored).length
  const away = shootout.slice(0, next).filter(kick => kick.team === 'away' && kick.scored).length
  root.render(<MultiplayerBroadcast {...broadcastProps} fixture={fixture} clock={120} clockLabel="PENALTIES"
    shownKicks={next} penaltyScore={{ home, away }} final={next === KICKS} speed="fast" seed={21} playSounds />)
}

Object.assign(window, { shootoutTiming: { kicks: KICKS, presented, flagged, update } })
update(0)
