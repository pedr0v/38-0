// The page behind a sheet while a text field of the sheet has the focus.
//
// iOS Safari scrolls the page to bring a focused text field to the middle of what is left free on
// the screen, even a field of a fixed sheet, which a page scroll cannot move. Each focus of the room
// chat field took the room behind the sheet 280px further down, and the room came back scrolled to
// its end. `overflow: hidden` on the body does not stop it: that scroll is the browser's own.
//
// The scroll cannot be undone while the field has the focus. With the keyboard up the same scroll
// is what brings the foot of the sheet above the keyboard (on iOS the window scroll is the visual
// viewport's), so a page put back leaves the field under the keyboard. The page is given nowhere to
// go instead: while a text field of a sheet has the focus, the document ends at the bottom of the
// window. A focus does not scroll a page that is at its end, and the keyboard lifts the sheet there
// as it does at the end of any page.
//
// The position is also put back when the field loses the focus or its sheet closes: a browser
// without `overflow: clip` gets no end of the document, and the window can be a little taller than
// it was measured (a toolbar that folds).

interface HeldPage {
  x: number
  y: number
  /** Gives the document its length back. */
  undo: () => void
}

let held: HeldPage | null = null
let watchers = 0

const NON_TEXT_INPUTS = new Set(['button', 'checkbox', 'color', 'file', 'image', 'radio', 'range', 'reset', 'submit'])

function isSheetTextField(node: unknown): boolean {
  if (!(node instanceof HTMLElement) || !node.isConnected || !node.closest('.overlay-sheet')) return false
  if (node instanceof HTMLInputElement) return !NON_TEXT_INPUTS.has(node.type)
  return node instanceof HTMLTextAreaElement || node instanceof HTMLSelectElement || node.isContentEditable === true
}

// The body is cut at the bottom of the window. `clip` and not `hidden`: a body that scrolls would
// take the sticky bars of the page with it. The root takes `hidden` so that the body keeps its own
// overflow (the viewport takes the body's only while the root has none); fixed boxes (the sheet,
// the header, the tab bar) are not clipped by either.
function endDocumentAtWindowBottom(): () => void {
  const root = document.documentElement
  const body = document.body
  if (typeof CSS === 'undefined' || typeof CSS.supports !== 'function' || !CSS.supports('overflow', 'clip')) return () => {}
  const saved = { root: root.style.overflow, body: body.style.overflow, height: body.style.height, minHeight: body.style.minHeight }
  // The taller of the two readings: a document that ends above the bottom of the window would
  // pull the page up.
  const windowBottom = window.scrollY + Math.max(window.innerHeight, root.clientHeight)
  const bodyTop = body.getBoundingClientRect().top + window.scrollY
  root.style.overflow = 'hidden'
  body.style.overflow = 'clip'
  body.style.height = `${Math.max(0, Math.ceil(windowBottom - bodyTop))}px`
  // A `min-height` of the body would win over that height. The page has `min-height: 100vh`, and in
  // iOS Safari `100vh` is the window with its toolbars folded, taller than the window while they
  // show: near the top of the page the document ended that much below the window, and each focus
  // took the page that far down (40px in the simulator).
  body.style.minHeight = '0px'
  return () => {
    root.style.overflow = saved.root
    body.style.overflow = saved.body
    body.style.height = saved.height
    body.style.minHeight = saved.minHeight
  }
}

function hold(): void {
  if (held) return
  held = { x: window.scrollX, y: window.scrollY, undo: endDocumentAtWindowBottom() }
}

function release(putBack: boolean): void {
  const was = held
  if (!was) return
  held = null
  was.undo()
  if (!putBack) return
  if (Math.abs(window.scrollX - was.x) < 1 && Math.abs(window.scrollY - was.y) < 1) return
  window.scrollTo(was.x, was.y)
}

function onFocusIn(event: FocusEvent): void {
  if (isSheetTextField(event.target)) hold()
  else release(true)
}

function onFocusOut(event: FocusEvent): void {
  if (!isSheetTextField(event.relatedTarget)) release(true)
}

/** A sheet opened. From the first one on, the text fields of the sheets are watched. */
export function watchSheetFields(): void {
  if (watchers === 0) {
    document.addEventListener('focusin', onFocusIn, true)
    document.addEventListener('focusout', onFocusOut, true)
  }
  watchers += 1
}

/**
 * A sheet closed. A field that leaves the page with its sheet sends no focus event: the page is
 * released here when the focus is no longer on a text field of a sheet.
 */
export function unwatchSheetFields(): void {
  watchers = Math.max(0, watchers - 1)
  if (watchers === 0) {
    document.removeEventListener('focusin', onFocusIn, true)
    document.removeEventListener('focusout', onFocusOut, true)
  }
  if (watchers === 0 || !isSheetTextField(document.activeElement)) release(true)
}

/**
 * The app itself is about to put the page somewhere (a change of screen under a sheet that is
 * still open): the page gets its length back now, and the position it had is not put back.
 */
export function forgetSheetPage(): void {
  release(false)
}
