// The slot on the right side of the app header: the header sets it (AppHeader), and the screen on
// view fills it through <AppHeaderActions>.

let slot: HTMLElement | null = null
const listeners = new Set<() => void>()

/** The ref of the slot, set by the header. */
export function setAppHeaderSlot(node: HTMLElement | null): void {
  if (slot === node) return
  slot = node
  for (const listener of listeners) listener()
}

export function subscribeAppHeaderSlot(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/** The slot on the page now. */
export function appHeaderSlot(): HTMLElement | null {
  return slot
}
