// The focused control of a modal dialog stays clear of the dialog's fixed parts.
//
// A sheet keeps its head or its action bar on screen with `position: sticky` (the head of the
// account sheet, the CTA of CRIAR SALA, the actions of the campaign ticket). When Tab moves the
// focus, the browser scrolls the scroll area only as far as the control needs to enter it, and a
// sticky part covers that edge of the area: the control and its focus ring stayed behind the head
// or the foot (WCAG 2.4.11). A `scroll-padding` would fix one sheet at a time with a height kept by
// hand, and the heads change height with the language and the text size.
//
// After a keyboard focus inside a modal dialog this looks at what is drawn over the control. When a
// sticky or fixed box that does not hold the control covers its top or its bottom, or the control
// or its focus ring runs past an edge of its scroll area, the nearest scroll area of the control
// scrolls by the overlap and a small gap. Firefox scrolls nothing for a control that is partly in
// view, and no browser scrolls for a ring that is cut while its control is not, so this does it
// for them.
//
// A part of a page can ask for the same (`data-focus-clearance`): the club editor's section tabs stick
// to the top of the screen on a phone, and Shift+Tab left a crest or a theme under them. There the
// window is the scroll area when no closer one holds the control, and only a sticky or fixed box of
// that part counts as a cover, or a fixed bar of the page that stays put for as long as the part is
// open and says so (`data-focus-cover`): the editor's save bar, outside its controls, left a field
// a few pixels under it in WebKit, and the app shell's header, over the page once the tabs stop
// sticking above 760px wide, kept a ring under it after Shift+Tab, as did the "sem conexão" or
// "servidor indisponível" bar that sticks under the header. The editor's own header asks too: its
// "VER COMO VISITANTE" button came to rest flush with those bars, its ring under them.
//
// The page of the app shell on a phone asks too, as a whole: Shift+Tab onto a control whose top was
// under the header (or the "sem conexão" bar) left its ring there in Firefox, which scrolls nothing
// for a control partly in view, so the page's `scroll-padding-top` never came into play. A sticky
// strip of the page counts as well: the Passaporte segments stick under the header, below the band
// `scroll-padding-top` keeps free, and covered the ring of a stamp card in every browser. A focus by
// touch or by mouse, and the focus a sheet gives itself when it opens, do not scroll anything. A
// text field matches `:focus-visible` whatever focused it, so the last input counts too: a focus
// after a pointer press is never a keyboard focus.
//
// Anywhere else (the classic page, the desktop rail) only the bottom of the window counts, and a
// fixed bar of the page over it: Chromium and WebKit bring a control up to the page's
// `scroll-padding-bottom` (src/index.css), and Firefox scrolls nothing for a control partly in view,
// so its ring stayed cut by the edge, up to 11px. The Ranking's phone bar raises that padding above
// itself, and Firefox left a control that peeked above the bar, or sat wholly under it, up to 55px
// under it. The top of the window counts the same way for Shift+Tab: Chromium and WebKit stop a
// control flush with it, its ring cut, and Firefox left a "Jogar" button of the Passaporte 15.6px over it.

import { matchesFocusVisible } from './focusVisible'

/** Space kept between the control and the fixed part that covered it, in px. */
export const FOCUS_CLEARANCE_GAP = 8

const SCROLLING = new Set(['auto', 'scroll', 'overlay'])
const PINNED = new Set(['sticky', 'fixed'])

/** The page of the app shell on a phone, under its header and above its tab bar. Not the desktop rail. */
const SHELL_PAGE = 'html.app-shell:not(.app-shell-rail) .app.app-shell-on'

/** What keeps its focused control clear: a modal dialog, a part of a page that asks for it, or the shell's page. */
const SCOPE = `[aria-modal="true"],[data-focus-clearance],${SHELL_PAGE}`

/** The scroll area of a page: the window. */
function pageArea(): HTMLElement | null {
  const page = document.scrollingElement ?? document.documentElement
  return page instanceof HTMLElement ? page : null
}

/** A scroll area in window coordinates: its box, and the band it shows inside its borders. */
interface AreaView {
  /** The box whose upper and lower halves tell a head from a foot when nothing else does. */
  frame: { top: number; bottom: number }
  /** The left edge of the band, inside the border. */
  left: number
  top: number
  bottom: number
  /**
   * How much of the top of the band a page keeps for its fixed head, as its `scroll-padding-top`
   * says: the app's header, over which the club editor's tabs stick. 0 in a scroll area of a dialog.
   */
  held: number
  /**
   * The same at the bottom, as `scroll-padding-bottom` says, on any root scroll area that sets it
   * (the club editor keeps its save bar and the shell's tab bar under it there). A pinned box that
   * reaches into it is a foot.
   */
  heldBottom: number
}

/** Where a scroll area sits in the window. */
function viewOf(area: HTMLElement): AreaView {
  // The root's box is the whole document, not the window it shows.
  if (area === document.scrollingElement || area === document.documentElement) {
    const style = getComputedStyle(area)
    const held = parseFloat(style.scrollPaddingTop) || 0
    const heldBottom = parseFloat(style.scrollPaddingBottom) || 0
    return { frame: { top: 0, bottom: area.clientHeight }, left: 0, top: 0, bottom: area.clientHeight, held, heldBottom }
  }
  const box = area.getBoundingClientRect()
  const top = box.top + area.clientTop
  return { frame: box, left: box.left + area.clientLeft, top, bottom: top + area.clientHeight, held: 0, heldBottom: 0 }
}

function isScrollArea(node: HTMLElement): boolean {
  return SCROLLING.has(getComputedStyle(node).overflowY) && node.scrollHeight > node.clientHeight
}

function scrollAreaOf(target: HTMLElement, dialog: Element): HTMLElement | null {
  for (let node = target.parentElement; node; node = node.parentElement) {
    if (isScrollArea(node)) return node
    if (node === dialog) break
  }
  return null
}

/** A fixed bar of a page that stays put while a part of the page is open: it covers that part too. */
const PAGE_COVER = '[data-focus-cover]'

/**
 * A live region: a toast or a status line that comes and goes, announced as it changes. `aria-live`
 * counts only as `polite` or `assertive`: an empty or unknown value is `off` for the browser.
 */
const LIVE_REGION = '[role="status"],[role="alert"],[aria-live="polite" i],[aria-live="assertive" i]'

/**
 * Whether a pinned box in a live region is a notice that goes away: only a fixed one is, the pinned
 * box itself or a fixed box between it and its live region (a toast). A sticky part stays in its
 * scroll area, so it is a head or a foot even with `role="status"` on its root, and so is a bar of
 * the page marked `data-focus-cover`, which says it stays put.
 */
function isPassingNotice(node: HTMLElement, live: Element): boolean {
  if (node.matches(PAGE_COVER)) return false
  for (let box: HTMLElement | null = node; box; box = box.parentElement) {
    if (getComputedStyle(box).position === 'fixed') return true
    if (box === live) break
  }
  return false
}

/**
 * The sticky or fixed box drawn at a point over the target, when it does not hold the target. Only a
 * part of the dialog itself counts, the head or the foot that stays where it is: a fixed box outside
 * the dialog, or a fixed one in a live region (a toast passing over the sheet), is a notice that goes away,
 * and the sheet does not move for it (WCAG 2.4.11 is about the author's content that stays put).
 * A part of a page (not a dialog) also counts a pinned bar of the page marked `data-focus-cover`.
 */
function pinnedCoverAt(target: HTMLElement, dialog: Element, x: number, y: number): HTMLElement | null {
  const hit = document.elementFromPoint(x, y)
  if (!(hit instanceof HTMLElement) || target.contains(hit) || hit.contains(target)) return null
  for (let node: HTMLElement | null = hit; node; node = node.parentElement) {
    if (node.contains(target)) return null
    if (!PINNED.has(getComputedStyle(node).position)) continue
    if (!dialog.contains(node) && !(node.matches(PAGE_COVER) && !dialog.matches('[aria-modal="true"]'))) return null
    // The pinned box itself is the notice (or sits in one). A live counter inside a sticky foot is
    // still part of the foot, which stays put, and so is a sticky foot whose root is the live region.
    const live = node.closest(LIVE_REGION)
    if (live && !live.contains(target) && isPassingNotice(node, live)) return null
    return node
  }
  return null
}

/** Whether the target sits in a sticky or fixed box of its scroll area: scrolling does not move it. */
function pinnedInArea(target: HTMLElement, area: HTMLElement): boolean {
  for (let node: HTMLElement | null = target; node && node !== area; node = node.parentElement) {
    if (PINNED.has(getComputedStyle(node).position)) return true
  }
  return false
}

/**
 * How far a browser's own focus ring (`outline-style: auto`) reaches past the box at least, in px.
 * Its computed width does not say how far it is drawn (Chromium computes 1px for a ring drawn
 * wider): the "VER COMO VISITANTE" button of the club editor, flush with the bottom of the app
 * header or of the "sem conexão" bar, had 1px of its ring under the header in Chromium and 3px
 * under the bar in WebKit.
 */
export const AUTO_RING_REACH = 4

/** How far the target's focus ring reaches past its box, in px: outline width plus offset. */
function ringReach(target: HTMLElement): number {
  const style = getComputedStyle(target)
  if (!style.outlineStyle || style.outlineStyle === 'none') return 0
  const reach = Math.max(0, (parseFloat(style.outlineWidth) || 0) + (parseFloat(style.outlineOffset) || 0))
  return style.outlineStyle === 'auto' ? Math.max(reach, AUTO_RING_REACH) : reach
}

function drawsRing(node: HTMLElement): boolean {
  const style = getComputedStyle(node)
  if (!style.outlineStyle || style.outlineStyle === 'none') return false
  return style.outlineStyle === 'auto' || (parseFloat(style.outlineWidth) || 0) > 0
}

/**
 * The box whose focus ring shows the focus of the target: the target, or, when it draws no ring, the
 * nearest box around it that does (a `:has(input:focus-visible)` or `:focus-within` frame), up to
 * `stop`. The account sheet draws the ring of its e-mail field on the row around it, and that ring
 * stayed 0.2-0.3px under the sheet's head, where the code field, which draws its own, kept 3px.
 */
function ringHostOf(target: HTMLElement, stop: Element): HTMLElement {
  if (drawsRing(target)) return target
  for (let node = target.parentElement; node && node !== stop && !node.contains(stop); node = node.parentElement) {
    if (drawsRing(node)) return node
  }
  return target
}

/**
 * The strip at the right edge of a scroll area where WebKit's overlay scrollbar takes the hits of
 * `elementFromPoint` for a moment after a scroll, in px: 17px at 360 and 390 wide, with room to
 * spare. The bar takes no layout width, so the page can't measure it.
 */
export const OVERLAY_SCROLLBAR_STRIP = 20

/** How far inside the edge of a control or of its ring the cover check looks, in px. */
const PROBE_INSET = 0.1

/** The top and the bottom of the part of a scroll area in view, inside its borders, in px. */
interface AreaEdges {
  top: number
  bottom: number
}

/**
 * Whether a cover over the target is a head (it holds the target down from above) rather than a
 * foot. An edge of the area in view decides first: a cover that reaches the bottom edge and not the
 * top one is a foot, the top and not the bottom a head. That holds where the side of the control
 * can't tell: Tab brings a control in from below only until its bottom meets the bottom edge, which
 * is also the bottom of a sticky `bottom: 0` foot, so the foot reaches past the control's top only.
 * A cover that reaches neither edge (a badge, or the foot of an area that runs on under it, as in
 * CRIAR SALA) goes by the side of the control: past its top and not its bottom is a head, past its
 * bottom and not its top a foot, and a badge shorter than the control is on the side of the
 * control's middle where its own middle is. A cover that spans the whole control, as a foot that
 * holds a control wholly inside it, is a head in the upper half of the scroll area and a foot in the
 * lower half.
 */
function coverIsHead(
  box: DOMRect,
  rect: DOMRect,
  frame: AreaView['frame'],
  edges: AreaEdges,
): boolean {
  const atTop = box.top <= edges.top + 1
  const atBottom = box.bottom >= edges.bottom - 1
  if (atTop !== atBottom) return atTop
  const pastTop = box.top < rect.top
  const pastBottom = box.bottom > rect.bottom
  if (pastTop !== pastBottom) return pastTop
  const own = (box.top + box.bottom) / 2
  const control = (rect.top + rect.bottom) / 2
  if (!pastTop && Math.abs(own - control) >= 1) return own < control
  return own < (frame.top + frame.bottom) / 2
}

/**
 * How far the scroll area must move so no fixed part covers the target or its focus ring and no
 * edge of the area cuts them: negative scrolls up. Whether a cover is a head or a foot is up to
 * `coverIsHead`: a control can sit wholly inside a foot, so the edges of the two boxes alone do not
 * tell, and a scroll area that runs on under a fixed foot has its middle below the part in view.
 */
function overlapOf(control: HTMLElement, area: HTMLElement, dialog: Element): number {
  const target = ringHostOf(control, dialog.contains(area) ? area : dialog)
  const rect = target.getBoundingClientRect()
  if (rect.width <= 0 || rect.height <= 0) return 0
  const view = viewOf(area)
  const inWindow = (x: number) => Math.min(Math.max(x, 0), window.innerWidth - 1)
  // The middle of the control and 1px inside its left and right edges: a box over one corner of
  // the ring (a rounded foot, a badge in the corner of a head) misses the middle column. Right
  // after a scroll, WebKit answers the scroll area itself in the strip of its overlay scrollbar,
  // over whatever is drawn there, so a control 14-16px in from that edge (the campaign ticket, the
  // account sheet) also looks just left of the strip.
  const right = rect.right - 1
  const clearOfBar = view.left + area.clientWidth - OVERLAY_SCROLLBAR_STRIP - 1
  const edges = [rect.left + rect.width / 2, rect.left + 1, right]
  if (right > clearOfBar && clearOfBar > rect.left + 1) edges.push(clearOfBar)
  const columns = [...new Set(edges.map(inWindow))]
  // The ring counts as part of the control here too: a control that ends right above a sticky foot
  // (the second draft card of the campaign ticket in Firefox at 360x640, 0.4px over its foot) has its
  // ring under the foot while none of its own points is, so the points just inside the ring look too.
  // A tenth of a pixel in, not a whole one: Firefox left a ring 0.6px under the shell's header after
  // Shift+Tab, a row whose ring is drawn inside it (outline-offset -3px) 0.6 to 1px under it, and the
  // stamp cards of the Passaporte 0.2 to 0.5px under its sticky segments.
  const reach = ringReach(target)
  const probes = [rect.top + PROBE_INSET, rect.top + rect.height / 2, rect.bottom - PROBE_INSET]
  if (reach >= 1) probes.push(rect.top - reach + PROBE_INSET, rect.bottom + reach - PROBE_INSET)
  const covers = columns
    .flatMap((x) => probes.map((y) => pinnedCoverAt(target, dialog, x, y)))
    .filter((cover): cover is HTMLElement => cover !== null)
  const { top, bottom } = view
  // A page's sticky tabs under its fixed header reach the top of the band the page keeps free
  // (WebKit with the app shell left a name field above the tabs, under the header, where the side of
  // the control alone took the tabs for a foot and scrolled the field further under them).
  // The same at the bottom: the editor's save bar sits on the shell's tab bar, so it reaches neither
  // edge of the window, and a field that ran past the bar into the tab bar took the bar for a head.
  const inView = { top: Math.max(top, 0) + view.held, bottom: Math.min(bottom, window.innerHeight) - view.heldBottom }
  let head = -Infinity
  let foot = Infinity
  for (const cover of covers) {
    const box = cover.getBoundingClientRect()
    if (coverIsHead(box, rect, view.frame, inView)) head = Math.max(head, box.bottom)
    else foot = Math.min(foot, box.top)
  }
  const gap = Math.max(FOCUS_CLEARANCE_GAP, Math.ceil(reach))
  if (head > -Infinity && rect.top - reach < head) return rect.top - head - gap
  if (foot < Infinity && rect.bottom + reach > foot) return rect.bottom - foot + gap
  // The scroll area's own edges. The browser scrolls a focused text field only as far as its
  // caret, so a tall field (the copy-paste code of the Pix gift) kept its first line in view and
  // the rest under the bottom edge of a sheet that has no sticky part. Firefox does not scroll at
  // all for a control partly in view (the actions of the account sheet above its foot), and every
  // browser leaves a control flush with an edge, where the edge cuts its ring (3px + 2px offset in
  // the account sheet). So the ring counts as part of the control, and only a cut of a whole pixel
  // or more scrolls: a ring with room to spare, as `scroll-padding` leaves it, scrolls nothing.
  // A control of a sticky head, like the close button of the account sheet, stays where it is
  // however far the area scrolls, wherever it sits in the head: scrolling would only move the content.
  if (pinnedInArea(target, area)) return 0
  // A ring drawn on a box around the control is past the reach of the browser, which brings only the
  // control in: Chromium left the account sheet's e-mail field 7.7px from the bottom edge, and the
  // row's 3px border and 5px ring then ran 0.2-0.3px past it. There a tenth of a pixel scrolls, as at
  // the top of the window.
  const cut = target === control ? 1 : 0.1
  if (top - (rect.top - reach) >= cut) return rect.top - top - gap
  if (rect.bottom + reach - bottom >= cut) return rect.bottom - bottom + gap
  return 0
}

function scrollAreaBy(area: HTMLElement, delta: number): void {
  const top = area.scrollTop + delta
  if (typeof area.scrollTo === 'function') area.scrollTo({ top, behavior: 'instant' })
  else area.scrollTop = top
}

/** Whether the last input before a focus was a key. Until a first input, a focus counts as before. */
let lastInputWasKey = true

function focusFromKeyboard(target: HTMLElement): boolean {
  if (!lastInputWasKey) return false
  // A browser without :focus-visible: every focus counts.
  return matchesFocusVisible(target, true)
}

/**
 * Whether a sticky or fixed box of the page that does not hold the target (the Ranking's phone bar) is
 * drawn over the lower half of the control, or less than a pixel under its ring: a ring flush with the
 * bar (Firefox, 0.05px over it after Tab) reads as cut, where Chromium and WebKit leave 4.5px. A notice
 * that goes away (a fixed toast in a live region) does not count, as in a dialog.
 */
function underPinnedBox(target: HTMLElement, rect: DOMRect, reach: number): boolean {
  const inWindow = (x: number) => Math.min(Math.max(x, 0), window.innerWidth - 1)
  const columns = [...new Set([rect.left + rect.width / 2, rect.left + 1, rect.right - 1].map(inWindow))]
  const probes = [rect.top + rect.height / 2, rect.bottom - PROBE_INSET, rect.bottom + reach + 1]
  return columns.some((x) => probes.some((y) => pinnedCoverAt(target, document.body, x, y) !== null))
}

/**
 * Brings a control of the page whose ring the bottom of the window cuts, or that a fixed bar of the
 * page covers, up to the room the page keeps there, `scroll-padding-bottom`, as Chromium and WebKit
 * bring it, and one the top of the window cuts down to `scroll-padding-top`. A ring the edge does
 * not cut by a whole pixel stays where it is, so this does nothing after those browsers scrolled. A
 * control taller than the window keeps its top in view.
 */
function clearWindowEdges(target: HTMLElement): void {
  const page = pageArea()
  if (!page || target === page || target === document.body) return
  // Tab stops only on a control of the tab order. A box with tabIndex -1 gets the focus from a
  // script, which places it: the Home's menu focuses its section with `preventScroll` while a smooth
  // scrollIntoView brings it to the top, and the section can already peek in at the bottom of the
  // window. A scroll here stopped that smooth scroll short. Firefox also stops Tab on a scroll area
  // without a tabindex (tabIndex -1 too), and the page stays where it was for it.
  if (target.tabIndex < 0) return
  if (scrollAreaOf(target, page) || pinnedInArea(target, page)) return
  const ring = ringHostOf(target, document.body)
  const rect = ring.getBoundingClientRect()
  if (rect.width <= 0 || rect.height <= 0) return
  const reach = ringReach(ring)
  const view = viewOf(page)
  // A control wholly below the window is on its way in: a smooth scrollIntoView (the Home's
  // keyboard menu) is still running, and scrolling here would stop it short.
  if (rect.top - reach >= view.bottom) return
  // The same at the top, for Shift+Tab: a control wholly above the window is on its way in, and one the
  // top edge cuts comes down to the room the page keeps there, `scroll-padding-top` (the Passaporte's
  // "Jogar" buttons, up to 20.6px over the edge in Firefox), or to its ring where it keeps none.
  if (rect.bottom + reach <= view.top) return
  // Firefox leaves a control it already shows where it is, and a member's "Jogar" button stayed with
  // 0.6px of its ring over the edge: a cut under a pixel counts too. The offset is floored, as the
  // browser rounds the one it scrolls to and left the Ranking's "Minhas ligas" ring 0.45px short.
  if (view.top - (rect.top - reach) > 0.1) {
    const down = rect.top - view.top - Math.max(view.held, Math.ceil(reach))
    if (down < -0.1) scrollAreaBy(page, Math.min(Math.floor(page.scrollTop + down) - page.scrollTop, -1))
    return
  }
  if (rect.bottom + reach - view.bottom < 1 && !underPinnedBox(ring, rect, reach)) return
  const room = Math.max(view.heldBottom, Math.ceil(reach))
  const delta = Math.min(rect.bottom - (view.bottom - room), rect.top - reach - view.held)
  if (delta >= 1) scrollAreaBy(page, delta)
}

/** Scrolls the target's scroll area until no fixed part of its dialog (or page part) covers it. */
export function clearFocusedControl(target: HTMLElement): void {
  if (!target.isConnected || document.activeElement !== target) return
  const dialog = target.closest(SCOPE)
  // The page box itself (focused by a skip link or a screen change) is not a control to bring into view.
  if (dialog === target) return
  if (!dialog) {
    clearWindowEdges(target)
    return
  }
  const area = scrollAreaOf(target, dialog) ?? (dialog.matches('[aria-modal="true"]') ? null : pageArea())
  if (!area) return
  // Twice at most: a control pushed out from under the foot can land under the head when the
  // free band is shorter than the control. The second pass then shows its top.
  for (let pass = 0; pass < 2; pass += 1) {
    const delta = overlapOf(target, area, dialog)
    if (Math.abs(delta) < 1) return
    const before = area.scrollTop
    scrollAreaBy(area, delta)
    if (Math.abs(area.scrollTop - before) < 1) return
  }
}

let installed = false

/** Installs the document listener once. The check runs a frame after the focus, once the browser has done its own scroll. */
export function installFocusClearance(): void {
  if (installed || typeof document === 'undefined') return
  installed = true
  let frame = 0
  // Capture, so a press a control stops still counts. A tap on the copy-paste code of the Pix gift
  // focuses a text field, which matches `:focus-visible` like a Tab, and must not scroll the sheet.
  const fromKey = () => {
    lastInputWasKey = true
  }
  const fromPointer = () => {
    lastInputWasKey = false
  }
  document.addEventListener('keydown', fromKey, true)
  document.addEventListener('pointerdown', fromPointer, true)
  document.addEventListener('mousedown', fromPointer, true)
  document.addEventListener('touchstart', fromPointer, { capture: true, passive: true })
  document.addEventListener('focusin', (event) => {
    const target = event.target
    if (!(target instanceof HTMLElement)) return
    if (!focusFromKeyboard(target)) return
    if (frame) cancelAnimationFrame(frame)
    frame = requestAnimationFrame(() => {
      frame = 0
      clearFocusedControl(target)
    })
  })
}
