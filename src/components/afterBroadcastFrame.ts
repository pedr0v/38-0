const ELEMENT_TIMING_TIMEOUT_MS = 2000

type BroadcastFrameMode = 'radio' | 'overlay' | WebGLRenderingContext | WebGL2RenderingContext

// Element Timing can acknowledge the matching reveal directly. When it is late or
// unavailable in 3D, wait for a rendering opportunity after the DOM commit. A
// fence can guard the associated pitch draw, but it cannot acknowledge DOM paint.
export function afterBroadcastFrame(
  element: HTMLElement | null,
  identifier: string,
  onSettled: (presented: boolean) => void,
  mode: BroadcastFrameMode = 'radio',
): () => void {
  let observer: PerformanceObserver | undefined
  let frame: number | undefined
  let active = true
  let paintOpportunity = false
  const webgl2 = typeof mode !== 'string' && 'fenceSync' in mode ? mode : undefined
  let fence = webgl2?.fenceSync(webgl2.SYNC_GPU_COMMANDS_COMPLETE, 0)
  if (fence) webgl2?.flush()

  function cancel() {
    if (!active) return
    active = false
    if (frame !== undefined) window.cancelAnimationFrame(frame)
    window.clearTimeout(deadline)
    observer?.disconnect()
    if (fence) webgl2?.deleteSync(fence)
  }

  function finish(presented: boolean) {
    if (!active) return
    cancel()
    onSettled(presented && !document.hidden)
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

  const beforePaint = () => {
    if (webgl2 && fence) {
      if (webgl2.getSyncParameter(fence, webgl2.SYNC_STATUS) !== webgl2.SIGNALED) {
        frame = window.requestAnimationFrame(beforePaint)
        return
      }
      webgl2.deleteSync(fence)
      fence = undefined
    }
    frame = window.requestAnimationFrame(() => {
      paintOpportunity = true
      if (!observer || mode !== 'radio') finish(true)
    })
  }
  if (typeof mode === 'string' || fence) frame = window.requestAnimationFrame(beforePaint)
  const deadline = window.setTimeout(() => finish(paintOpportunity), ELEMENT_TIMING_TIMEOUT_MS)
  return cancel
}
