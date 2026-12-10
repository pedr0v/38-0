const ELEMENT_TIMING_TIMEOUT_MS = 2000
const COMPOSITION_GRACE_MS = 55
const FENCE_POLL_MS = 16

export type BroadcastDraw = (gl: WebGLRenderingContext | WebGL2RenderingContext) => void
type WaitForDraw = (onDraw: BroadcastDraw) => () => void

function afterFence(gl: Parameters<BroadcastDraw>[0], schedule: (callback: () => void) => void,
  finish: () => void) {
  const webgl2 = 'fenceSync' in gl ? gl : undefined
  const fence = webgl2?.fenceSync(webgl2.SYNC_GPU_COMMANDS_COMPLETE, 0)
  if (webgl2 && fence) {
    webgl2.flush()
    const poll = () => {
      if (webgl2.getSyncParameter(fence, webgl2.SYNC_STATUS) === webgl2.SIGNALED) finish()
      else schedule(poll)
    }
    schedule(poll)
    return () => webgl2.deleteSync(fence)
  }
}

// Element Timing can acknowledge the actual reveal. A late notification must not stall
// audio when the renderer has confirmed the pitch and the browser has had time to
// compose the HUD or shootout overlay. DOM-only reveals wait for their paint.
export function afterBroadcastFrame(
  element: HTMLElement | null,
  identifier: string,
  onSettled: (presented: boolean) => void,
  waitForDraw?: WaitForDraw,
  drawn?: Parameters<BroadcastDraw>[0],
): () => void {
  let observer: PerformanceObserver | undefined
  let frame: number | undefined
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

  const waitForComposition: BroadcastDraw = gl => {
    // The draw is already submitted. Give the browser time to compose the associated DOM
    // commit without waiting for another pitch draw or a chain of animation callbacks.
    let delay = COMPOSITION_GRACE_MS
    releaseFence = afterFence(gl, callback => {
      compositionGrace = window.setTimeout(callback, delay)
      delay = FENCE_POLL_MS
    }, () => finish(!document.hidden))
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
  if (drawn) waitForComposition(drawn)
  else if (waitForDraw) stopWaitingForDraw = waitForDraw(waitForComposition)
  else frame = window.requestAnimationFrame(() => {
    frame = window.requestAnimationFrame(() => {
      drawComposited = true
      if (!observer) finish(!document.hidden)
    })
  })
  const frameDeadline = window.setTimeout(() => finish(drawComposited && !document.hidden), ELEMENT_TIMING_TIMEOUT_MS)
  return cancel
}
