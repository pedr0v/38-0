const ELEMENT_TIMING_TIMEOUT_MS = 2000

export type BroadcastDraw = (gl: WebGLRenderingContext | WebGL2RenderingContext) => void
type WaitForDraw = (onDraw: BroadcastDraw) => () => void

// A signaled fence confirms that the GPU completed its draw. Use a separate frame after
// observing the fence so the browser has a rendering opportunity with the completed draw.
function afterDrawFrames(gl: Parameters<BroadcastDraw>[0], requestFrame: (callback: FrameRequestCallback) => void, finish: () => void) {
  const webgl2 = 'fenceSync' in gl ? gl : undefined
  const fence = webgl2?.fenceSync(webgl2.SYNC_GPU_COMMANDS_COMPLETE, 0)
  if (webgl2 && fence) {
    webgl2.flush()
    const poll = () => {
      if (webgl2.getSyncParameter(fence, webgl2.SYNC_STATUS) === webgl2.SIGNALED) requestFrame(finish)
      else requestFrame(poll)
    }
    requestFrame(poll)
    return () => webgl2.deleteSync(fence)
  }
}

// Element Timing acknowledges the presentation of the marked element, so when it observes the
// element it decides alone: a GPU fence only acknowledges the WebGL draw, and the DOM around it
// (a newly mounted card, the commentary) can still be rasterizing after the fence has signaled.
// Without Element Timing, the fence and a subsequent rendering opportunity settle it. Without a fence
// (WebGL1 cannot fence; three.js already needs WebGL2), nothing confirms the frame and the
// deadline settles it as not presented. At the deadline, a fenced draw still counts as shown.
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
  let stopWaitingForDraw: (() => void) | undefined
  let releaseFence: (() => void) | undefined
  let active = true
  let drawComposited = false

  function cancel() {
    if (!active) return
    active = false
    if (frame !== undefined) window.cancelAnimationFrame(frame)
    window.clearTimeout(frameDeadline)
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
      if (!observer) finish(!document.hidden)
    }
    const waitForComposition: BroadcastDraw = gl => {
      releaseFence = afterDrawFrames(gl, requestFrame, composited)
    }
    if (drawn) waitForComposition(drawn)
    else if (waitForDraw) stopWaitingForDraw = waitForDraw(waitForComposition)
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
