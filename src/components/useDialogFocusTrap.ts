import { useCallback, useEffect, useLayoutEffect, useRef, type RefObject } from 'react'

const FOCUSABLE = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  'iframe',
  '[tabindex]:not([tabindex="-1"])',
].join(',')

// Dialogs can legitimately nest (for example, the World Cup call-up draft opens the normal
// position chooser, or an offer sheet opens over the account drawer). Only the most recently mounted
// dialog owns document-level keyboard handling; otherwise one Escape closes both layers and two
// focus traps fight over Tab.
const dialogStack: { id: symbol; panel: HTMLElement; previous: { current: HTMLElement | null } }[] = []

const topDialogId = () => dialogStack[dialogStack.length - 1]?.id

// The trap moves the focus for a key, so the control shows its ring. WebKit goes by what had the
// focus before: after a click on the text of a dialog, it drew no ring on the control.
const BY_KEY: FocusOptions = { focusVisible: true }

export interface DialogFocusTrapOptions {
  // False while the dialog is closed, for a hook that stays mounted with it: closing gives the
  // focus back as an unmount does.
  open?: boolean
  // False leaves the stack while the dialog stays open, so a layer drawn over it owns Tab and Escape.
  // The focus stays where that layer put it, and the dialog keeps its opener for later.
  enabled?: boolean
  // Called for Escape on the top layer, unless a control inside already handled the key
  // (preventDefault). Without it, Escape is left alone.
  onEscape?: () => void
  // 'first': the control marked data-dialog-initial-focus, else the first control, else the panel.
  // 'panel': the panel, unless the focus is already inside it. 'none': the content places the focus
  // itself (autoFocus).
  initialFocus?: 'first' | 'panel' | 'none'
  // Asked when the dialog closes. False leaves the focus where it is: a click beside a popover put it
  // on what was clicked.
  returnFocus?: () => boolean
  // Shift+Tab on the first control calls this instead of a script focusing the last control, and the
  // browser finishes the key from where it put the focus. For a panel whose last stop is a frame:
  // when a script puts the focus on a frame, Firefox keeps every later Shift+Tab inside its document.
  stepBack?: () => void
  // Runs once the browser has moved the focus for a Tab or Shift+Tab this layer heard.
  afterTab?: () => void
  // The field a press on the text of the panel gives the focus to, so typing goes on there. Without
  // it, the press leaves the focus on the panel.
  textPressFocus?: RefObject<HTMLElement | null>
}

// A press moves the focus to what it lands on, and a backdrop is no control: the browser sends the
// focus to the body, after the trap has given it back to the opener on a close, or out of the panel
// when the backdrop does not close. Returns whether the press landed on the backdrop itself.
export function holdFocusOnBackdropPress(event: { target: EventTarget; currentTarget: EventTarget; preventDefault: () => void }): boolean {
  if (event.target !== event.currentTarget) return false
  event.preventDefault()
  return true
}

// What a press inside the panel gives the focus to, or leaves to its own handler.
const PRESS_TARGET = 'a[href], button, input, select, textarea, iframe, label, [tabindex], [contenteditable]'

// A browser gives every rendered node a client rect. jsdom has no layout and gives none, so the
// rect filter applies only when some node has a rect.
function focusableIn(panel: HTMLElement): HTMLElement[] {
  const nodes = [...panel.querySelectorAll<HTMLElement>(FOCUSABLE)]
    .filter((node) => !node.closest('[hidden], [inert], [aria-hidden="true"]'))
  const rendered = nodes.filter((node) => node.getClientRects().length > 0)
  return rendered.length > 0 ? rendered : nodes
}

// A Tab that ends outside the panel comes back in at the end it wrapped past.
function wrapInto(panel: HTMLElement, backwards: boolean) {
  const nodes = focusableIn(panel)
  ;(nodes.length === 0 ? panel : backwards ? nodes[nodes.length - 1] : nodes[0]).focus(BY_KEY)
}

// Tab and Shift+Tab stay in the panel. The return value tells if the trap moved the focus.
function trapTab(panel: HTMLElement, backwards: boolean, stepBack: (() => void) | undefined): boolean {
  const nodes = focusableIn(panel)
  const active = document.activeElement
  if (nodes.length === 0 || !active || !panel.contains(active)) {
    wrapInto(panel, backwards)
    return true
  }
  const first = nodes[0]
  const last = nodes[nodes.length - 1]
  // The panel and a scroll area can hold the focus themselves (a click on their text), before the
  // first control: Shift+Tab from there would leave the panel too.
  const beforeFirst = !!(active.compareDocumentPosition(first) & Node.DOCUMENT_POSITION_FOLLOWING)
  if (backwards && (active === first || beforeFirst)) {
    if (stepBack) {
      stepBack()
      return false
    }
    last.focus(BY_KEY)
    return true
  }
  if (!backwards && active === last) {
    first.focus(BY_KEY)
    return true
  }
  return false
}

// Keeps Tab and Shift+Tab inside the panel while it is the top dialog, and gives the focus back to
// what had it when the top dialog leaves. Returns whether this dialog is the top one right now.
export function useDialogFocusTrap(
  panelRef: RefObject<HTMLElement | null>,
  {
    open = true,
    enabled = true,
    onEscape,
    initialFocus = 'first',
    returnFocus,
    stepBack,
    afterTab,
    textPressFocus,
  }: DialogFocusTrapOptions = {},
): () => boolean {
  const escapeRef = useRef(onEscape)
  const returnFocusRef = useRef(returnFocus)
  const stepBackRef = useRef(stepBack)
  const afterTabRef = useRef(afterTab)
  const textPressFocusRef = useRef(textPressFocus)
  const dialogId = useRef(Symbol('dialog'))
  const openRef = useRef(open)
  const enabledRef = useRef(enabled)
  // What had the focus before the dialog. Kept while a layer covers the dialog, so the dialog still
  // gives the focus back there when it closes after that layer.
  const previousRef = useRef<HTMLElement | null>(null)
  const heldBehindRef = useRef(false)

  useEffect(() => {
    escapeRef.current = onEscape
    returnFocusRef.current = returnFocus
    stepBackRef.current = stepBack
    afterTabRef.current = afterTab
    textPressFocusRef.current = textPressFocus
  }, [onEscape, returnFocus, stepBack, afterTab, textPressFocus])

  // Layout effects run before the passive cleanup of the same commit, so the cleanup below reads
  // the new values: closed, only disabled, or still open and enabled when it unmounts.
  useLayoutEffect(() => {
    openRef.current = open
    enabledRef.current = enabled
  }, [open, enabled])

  const active = open && enabled

  useEffect(() => {
    if (!active) return
    const id = dialogId.current
    const panel = panelRef.current
    if (!panel) return
    const focused = document.activeElement instanceof HTMLElement ? document.activeElement : null
    if (!heldBehindRef.current || !previousRef.current?.isConnected) previousRef.current = focused
    heldBehindRef.current = false
    // A press on text in the panel sends the focus to the nearest focusable node around it, and to
    // the body when there is none: a panel that can hold the focus keeps it inside.
    const madeFocusable = !panel.hasAttribute('tabindex')
    if (madeFocusable) panel.tabIndex = -1

    dialogStack.push({ id, panel, previous: previousRef })
    // React mounts nested passive effects child-first. Keep DOM ancestors below their descendants
    // regardless of that effect order; unrelated dialogs retain their mount order.
    dialogStack.sort((a, b) => a.panel.contains(b.panel) ? -1 : b.panel.contains(a.panel) ? 1 : 0)
    if (topDialogId() === id) {
      if (initialFocus === 'first') {
        const nodes = focusableIn(panel)
        ;(nodes.find((node) => node.hasAttribute('data-dialog-initial-focus')) ?? nodes[0] ?? panel)
          .focus({ preventScroll: true })
      } else if (initialFocus === 'panel' && !panel.contains(document.activeElement)) {
        panel.focus({ preventScroll: true })
      }
    }

    let tabMoved: number | undefined
    // The direction of a Tab the browser is moving. Only the ends of the panel wrap by script, and
    // Safari's Tab skips buttons, so its next stop after the last field can be outside the panel.
    let browserTab: boolean | null = null
    const tabLeft = (target: EventTarget | null) =>
      browserTab !== null && topDialogId() === id && target instanceof Node && !panel.contains(target) && !inForeignModal(target)
    const holdTab = () => {
      const backwards = browserTab === true
      browserTab = null
      wrapInto(panel, backwards)
    }
    const onFocusIn = (event: FocusEvent) => {
      if (tabLeft(event.target)) holdTab()
    }
    // The browser's Tab can leave the page too (to its own toolbar), and no node takes the focus.
    const afterBrowserTab = () => {
      tabMoved = undefined
      if (tabLeft(document.activeElement)) holdTab()
      browserTab = null
      afterTabRef.current?.()
    }
    // The key goes on to the window and the document after the trap: their listeners count it as
    // activity (the idle seat of a room, the broadcast clock, the section spy). A layer's Escape is
    // marked handled (preventDefault), and no other layer or listener acts on a handled Escape.
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (!escapeRef.current || event.defaultPrevented) return
        event.preventDefault()
        escapeRef.current()
        return
      }
      if (event.key !== 'Tab') return
      const moved = trapTab(panel, event.shiftKey, stepBackRef.current)
      if (moved) event.preventDefault()
      browserTab = moved || event.defaultPrevented ? null : event.shiftKey
      window.clearTimeout(tabMoved)
      tabMoved = window.setTimeout(afterBrowserTab)
    }
    const inside = (event: KeyboardEvent) => event.target instanceof Node && panel.contains(event.target)
    // A modal dialog that is not in the stack owns its own keys and focus, inside the panel or out of it.
    function inForeignModal(target: EventTarget | null) {
      const modal = target instanceof Element ? target.closest('[aria-modal="true"]') : null
      return !!modal && !dialogStack.some((entry) => modal.contains(entry.panel))
    }
    // A key from inside the panel is handled after the content's own handlers (React's sit on the
    // root, or on the body for a portal), so a picker that closes its own list on Escape keeps the
    // dialog open.
    const onPanelKey = (event: KeyboardEvent) => {
      if (topDialogId() === id && inside(event) && !inForeignModal(event.target)) handleKey(event)
    }
    // A key from outside the panel (the focused node left the page, or sits behind the dialog) is
    // taken in the capture phase, before a dialog or a shortcut below hears it.
    const onOutsideKey = (event: KeyboardEvent) => {
      if (topDialogId() === id && !inside(event) && !inForeignModal(event.target)) handleKey(event)
    }
    // A press on text is held before the browser moves the focus, so the field keeps it. A browser
    // that moves the focus without a mouse event (a tap in WebKit) puts it on the panel: it goes on.
    const pressField = () => {
      const field = textPressFocusRef.current?.current
      return field && topDialogId() === id ? field : null
    }
    // WebKit does not focus a pressed button and puts the focus on the panel: it stays there, or the
    // field would take the press away from the button.
    let controlPressed = false
    let pressEnded = 0
    const onPanelPress = (event: MouseEvent) => {
      const field = pressField()
      if (!field || !(event.target instanceof Element)) return
      if (event.target.closest(PRESS_TARGET) !== panel) {
        controlPressed = true
        window.clearTimeout(pressEnded)
        pressEnded = window.setTimeout(() => { controlPressed = false })
        return
      }
      event.preventDefault()
      if (document.activeElement !== field) field.focus({ preventScroll: true })
    }
    const onPanelFocus = () => {
      if (!controlPressed) pressField()?.focus({ preventScroll: true })
    }
    document.body.addEventListener('keydown', onPanelKey)
    document.addEventListener('keydown', onOutsideKey, true)
    document.addEventListener('focusin', onFocusIn, true)
    panel.addEventListener('mousedown', onPanelPress)
    panel.addEventListener('focus', onPanelFocus)
    return () => {
      window.clearTimeout(tabMoved)
      window.clearTimeout(pressEnded)
      panel.removeEventListener('mousedown', onPanelPress)
      panel.removeEventListener('focus', onPanelFocus)
      document.body.removeEventListener('keydown', onPanelKey)
      document.removeEventListener('keydown', onOutsideKey, true)
      document.removeEventListener('focusin', onFocusIn, true)
      const wasTopmost = topDialogId() === id
      const index = dialogStack.findIndex((entry) => entry.id === id)
      const above = index >= 0 ? dialogStack.splice(index).slice(1) : []
      dialogStack.push(...above)
      // A dialog disabled while open stays behind the layer drawn over it, which holds the focus now.
      // Any other cleanup gives the focus back, StrictMode's simulated unmount included, so the
      // re-run effect captures the opener again instead of the panel's own first control.
      if (openRef.current && !enabledRef.current) {
        heldBehindRef.current = true
        if (madeFocusable) panel.removeAttribute('tabindex')
        return
      }
      // A layer above this one that came from a control inside it gets this layer's opener, so it
      // gives the focus back there when it closes. React cleans up the lower of two layers that
      // close together first.
      for (const entry of above) {
        if (entry.previous.current && panel.contains(entry.previous.current)) entry.previous.current = previousRef.current
      }
      const previous = previousRef.current
      previousRef.current = null
      if (wasTopmost && previous?.isConnected && returnFocusRef.current?.() !== false) {
        previous.focus({ preventScroll: true })
      }
      // After the focus left it: a browser blurs a focused node that stops being focusable.
      if (madeFocusable) panel.removeAttribute('tabindex')
    }
  }, [active, initialFocus, panelRef])

  return useCallback(() => active && topDialogId() === dialogId.current, [active])
}
