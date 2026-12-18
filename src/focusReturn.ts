// Where the focus goes back to once the in-place offer, and the purchase it started, are gone.
//
// The sheets give the focus back to what had it when they opened. Safari does not focus a button on
// a click, so an offer opened with the mouse had nothing to give it back to: after Back on the trial
// sheet the focus was on the page. A visitor who signs in on the way redraws the screen under the
// drawer (its screens are keyed by account), so the button that opened the offer is a new node by
// then. So the control of the click is remembered, and found again by its name and its place.

let clicked: HTMLElement | null = null
let listening = false

/** From now on `rememberFocusReturn` knows the control of the click being handled. */
export function trackClickedControls(): void {
  if (listening || typeof window === 'undefined') return
  listening = true
  window.addEventListener('click', (event) => {
    clicked = event.target instanceof Element
      ? event.target.closest<HTMLElement>('button, a[href], [role="button"]')
      : null
    // Only for the handlers of this click.
    setTimeout(() => { clicked = null }, 0)
  }, true)
}

/**
 * For the click handler of a control that opens a sheet: Safari does not focus a button on a click,
 * so the focus stayed on a focusable ancestor (a section) and the sheet gave it back there.
 */
export function focusClickedControl(event: { currentTarget: HTMLElement }): void {
  event.currentTarget.focus({ preventScroll: true })
}

export interface FocusReturn {
  node: HTMLElement
  tag: string
  name: string
  x: number
  y: number
}

const nameOf = (node: HTMLElement) => (node.getAttribute('aria-label') ?? node.textContent ?? '').replace(/\s+/g, ' ').trim()

function placeOf(node: HTMLElement) {
  const box = node.getBoundingClientRect()
  return { x: box.left + window.scrollX, y: box.top + window.scrollY }
}

/** What has the focus, or the control just clicked when the click gave the focus to nothing. */
export function rememberFocusReturn(): FocusReturn | null {
  if (typeof document === 'undefined') return null
  const active = document.activeElement
  const node = active instanceof HTMLElement && active !== document.body ? active : clicked
  if (!node) return null
  return { node, tag: node.tagName, name: nameOf(node), ...placeOf(node) }
}

/** Gives the focus back to `target`, or to its new node, unless something already holds it. */
export function restoreFocusReturn(target: FocusReturn): void {
  const active = document.activeElement
  if (active instanceof HTMLElement && active !== document.body) return
  let node: HTMLElement | null = target.node.isConnected ? target.node : null
  if (!node && target.name) {
    let nearest = Infinity
    for (const candidate of document.querySelectorAll<HTMLElement>(target.tag)) {
      if (nameOf(candidate) !== target.name || candidate.closest('[hidden], [inert], [aria-hidden="true"]')) continue
      const { x, y } = placeOf(candidate)
      const distance = Math.hypot(x - target.x, y - target.y)
      if (distance < nearest) {
        nearest = distance
        node = candidate
      }
    }
  }
  node?.focus()
}
