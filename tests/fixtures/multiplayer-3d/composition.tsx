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
const { slow } = JSON.parse(document.querySelector('#probe-options')!.textContent!) as { slow: boolean }
let clock = 33
const rendered: Record<string, number> = {}
Object.assign(window, { compositionRenderTimes: rendered })
new PerformanceObserver(list => {
  type ElementEntry = PerformanceEntry & { identifier: string; renderTime: number; presentationTime?: number }
  for (const entry of list.getEntries() as ElementEntry[]) {
    if (entry.identifier.startsWith('probe-')) {
      rendered[entry.identifier.slice(6)] = entry.presentationTime || entry.renderTime
    }
  }
}).observe({ type: 'element' })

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
  if (clock === 90 && score === '3 × 1' && goal?.includes('Ivo') && commentary?.includes('Ivo')) {
    flagFrame('#00f')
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

function update(next: number) {
  clock = next
  root.render(<MultiplayerBroadcast {...broadcastProps} fixture={match} duration={90} clock={clock} clockLabel={`${clock}′`}
    score={{ home: clock >= 90 ? 3 : clock >= 35 ? 2 : 1, away: 1 }} final={clock === 90}
    localizedRoundLabel="Round of 16" incidentText={incident => incident.text}
    speed="fast" seed={21} mySide="home" playSounds />)
}

Object.assign(window, { advanceCompositionFixture: update })
update(clock)
