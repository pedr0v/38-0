const ELEMENT_TIMING_TIMEOUT_MS = 2000
const OVERLAY_RENDER_GRACE_MS = 80
// How long an overlay may stay out of view before a wait that releases it gives up: room for
// an overlay the player is scrolling into view to get its confirmed frame.
const OUT_OF_VIEW_GRACE_MS = 100

type BroadcastFrameMode = 'radio' | 'overlay' | WebGLRenderingContext | WebGL2RenderingContext

// Whether the element can be painted where the player sees it now: a visible page, with the
// element inside the visual viewport.
export function broadcastElementInView(element: HTMLElement | null): boolean {
  if (document.hidden || !element) return false
  const bounds = element.getBoundingClientRect()
  const viewport = window.visualViewport
  const left = viewport?.offsetLeft ?? 0
  const top = viewport?.offsetTop ?? 0
  const right = left + (viewport?.width ?? window.innerWidth)
  const bottom = top + (viewport?.height ?? window.innerHeight)
  return bounds.width > 0 && bounds.height > 0 && bounds.bottom > top &&
    bounds.top < bottom && bounds.right > left && bounds.left < right
}

// A pitch fence covers the WebGL draw. A shootout overlay instead prefers its
// own paint entry, or a visible rendering opportunity without Element Timing.
// With `releaseOutOfView`, an overlay that stays out of view on a visible page for a short grace
// settles unconfirmed instead of holding the moment for the whole timeout.
export function afterBroadcastFrame(
  element: HTMLElement | null,
  identifier: string,
  onSettled: (presented: boolean) => void,
  mode: BroadcastFrameMode = 'radio',
  { releaseOutOfView = false }: { releaseOutOfView?: boolean } = {},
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

  const overlay = mode === 'overlay'
  const canPresent = () => broadcastElementInView(element)
  let overlayVisibleSince = overlay && canPresent() ? performance.now() : undefined
  let overlayFrameSeen = false
  let outOfViewSince: number | undefined
  const beforeOverlayPaint = (timestamp: number) => {
    if (canPresent()) {
      outOfViewSince = undefined
      overlayVisibleSince ??= timestamp
      if (overlayFrameSeen && timestamp - overlayVisibleSince >= OVERLAY_RENDER_GRACE_MS) {
        finish(true)
        return
      }
      overlayFrameSeen = true
    } else {
      overlayFrameSeen = false
      overlayVisibleSince = undefined
      if (releaseOutOfView && !document.hidden) {
        // Nobody can see this frame: past the grace, waiting only slows the moment down.
        outOfViewSince ??= timestamp
        if (timestamp - outOfViewSince >= OUT_OF_VIEW_GRACE_MS) {
          finish(false)
          return
        }
      } else {
        outOfViewSince = undefined
      }
    }
    frame = window.requestAnimationFrame(beforeOverlayPaint)
  }
  if ((overlay ? element : canPresent()) && typeof PerformanceObserver !== 'undefined' && PerformanceObserver.supportedEntryTypes?.includes('element')) {
    observer = new PerformanceObserver(list => {
      if (!active) return
      const entry = list.getEntries().find(candidate => 'identifier' in candidate && candidate.identifier === identifier)
      if (!entry) return
      const intersection = (entry as PerformanceEntry & { intersectionRect?: DOMRectReadOnly }).intersectionRect
      if (overlay && intersection && (intersection.width === 0 || intersection.height === 0)) {
        // An offscreen text paint can consume the browser's only timing entry.
        // Wait for a new rendering opportunity after that text enters view.
        overlayFrameSeen = false
        overlayVisibleSince = undefined
      } else if (!overlay || canPresent()) {
        finish(true)
      }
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
  if (overlay) {
    // A matching entry can settle early. Bound delayed delivery with multiple
    // visible frame opportunities, since callback count alone depends on refresh rate.
    if (element) frame = window.requestAnimationFrame(beforeOverlayPaint)
  } else if (typeof mode === 'string' || fence) {
    frame = window.requestAnimationFrame(beforePaint)
  }
  // Still unconfirmed: the caller decides whether that moment alone is lost.
  const deadline = window.setTimeout(() => finish(paintOpportunity), ELEMENT_TIMING_TIMEOUT_MS)
  return cancel
}
