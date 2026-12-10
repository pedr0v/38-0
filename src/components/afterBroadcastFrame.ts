const ELEMENT_TIMING_TIMEOUT_MS = 2000
const PITCH_COMPOSITION_GRACE_MS = 55
const PITCH_FENCE_POLL_MS = 16

export type BroadcastDraw = (gl: WebGLRenderingContext | WebGL2RenderingContext) => void
type WaitForDraw = (onDraw: BroadcastDraw) => () => void

// An overlay can commit before the draw, so leave it a separate rendering opportunity
// once that draw completes.
function afterDrawFrames(gl: Parameters<BroadcastDraw>[0], schedule: (callback: () => void) => void,
  finish: () => void, overlay: boolean) {
  const webgl2 = 'fenceSync' in gl ? gl : undefined
  const fence = webgl2?.fenceSync(webgl2.SYNC_GPU_COMMANDS_COMPLETE, 0)
  if (webgl2 && fence) {
    webgl2.flush()
    const poll = () => {
      if (webgl2.getSyncParameter(fence, webgl2.SYNC_STATUS) !== webgl2.SIGNALED) schedule(poll)
      else if (overlay) schedule(finish)
      else finish()
    }
    schedule(poll)
    return () => webgl2.deleteSync(fence)
  }
}

// Element Timing can acknowledge the actual reveal. A late notification must not stall
// audio when the renderer has already confirmed the pitch and the browser had a chance
// to compose it. Overlay and DOM-only reveals still give the observer time to report.
export function afterBroadcastFrame(
  element: HTMLElement | null,
  identifier: string,
  onSettled: (presented: boolean) => void,
  waitForDraw?: WaitForDraw,
  drawn?: Parameters<BroadcastDraw>[0],
): () => void {
  let observer: PerformanceObserver | undefined
  let frame: number | undefined
  let frameDeadline: number | undefined
  let compositionGrace: number | undefined
  let stopWaitingForDraw: (() => void) | undefined
  let releaseFence: (() => void) | undefined
  let active = true
  let drawComposited = false

  function cancel() {
    if (!active) return
    active = false
    if (frame !== undefined) window.cancelAnimationFrame(frame)
    window.clearTimeout(frameDeadline)
    window.clearTimeout(compositionGrace)
    observer?.disconnect()
    stopWaitingForDraw?.()
    releaseFence?.()
  }

  function finish(presented: boolean) {
    if (!active) return
    cancel()
    onSettled(presented)
  }

  function afterRenderingOpportunity() {
    const requestFrame = (callback: FrameRequestCallback) => { frame = window.requestAnimationFrame(callback) }
    const composited = () => {
      drawComposited = true
      if (!observer || drawn) finish(!document.hidden)
      else if (waitForDraw) requestFrame(() => finish(!document.hidden))
    }
    if (drawn) {
      // The pitch draw and its HUD commit in the same task. Allow time for composition
      // before checking the fence, independently of when the next frame callback runs.
      let delay = PITCH_COMPOSITION_GRACE_MS
      const pollPitch = (callback: () => void) => {
        compositionGrace = window.setTimeout(callback, delay)
        delay = PITCH_FENCE_POLL_MS
      }
      releaseFence = afterDrawFrames(drawn, pollPitch, composited, false)
    } else if (waitForDraw) stopWaitingForDraw = waitForDraw(gl => {
      releaseFence = afterDrawFrames(gl, requestFrame, composited, true)
    })
    else requestFrame(() => requestFrame(composited))
    frameDeadline = window.setTimeout(() => finish(drawComposited && !document.hidden), ELEMENT_TIMING_TIMEOUT_MS)
  }

  const bounds = element?.getBoundingClientRect()
  const visible = !document.hidden && bounds && bounds.width > 0 && bounds.height > 0 &&
    bounds.bottom > 0 && bounds.top < window.innerHeight && bounds.right > 0 && bounds.left < window.innerWidth
  if (visible && typeof PerformanceObserver !== 'undefined' && PerformanceObserver.supportedEntryTypes?.includes('element')) {
    observer = new PerformanceObserver(list => {
      if (list.getEntries().some(entry => 'identifier' in entry && entry.identifier === identifier)) finish(true)
    })
    observer.observe({ type: 'element', buffered: true })
  }
  afterRenderingOpportunity()
  return cancel
}
