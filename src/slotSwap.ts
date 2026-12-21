// The gesture of "drag to swap": hold a slot of a line-up and drop it on another one, on the pitch
// map (src/components/PitchMap.tsx) or on a list of slot rows. The rules (which slot takes which
// player) belong to the caller: src/pitchSwap.ts has the ones of the draft and of the manager.
//
// One hook per line-up on screen. The container gets `containerRef`, each slot the props of
// `slotProps(index)`. From there:
//   - mouse: press a slot that can move and drag it;
//   - touch and pen: hold it (HOLD_MS) and drag. A finger that moves before that is scrolling the
//     page, and the gesture lets it;
//   - no drag at all: `tap(index)` from the slot's own click selects the player, and a second tap on
//     one of the highlighted slots moves him. Escape or a tap on the same slot lets go.
// While a player is held or selected, the slots that take him carry `is-swap-target` and the others
// `is-swap-refused`; a refused slot takes no drop.

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { L } from './i18n'
import { ImpactStyle, nativeImpact, nativeNotify, NotificationType } from './nativeFeedback'
import './components/SlotSwap.css'

/** How long a finger rests on a slot before the slot follows it. */
export const SLOT_SWAP_HOLD_MS = 260
// A mouse press becomes a drag after this many px; a finger that travels further than its own
// allowance before the hold ends is a scroll.
const MOUSE_SLOP_PX = 6
const TOUCH_SLOP_PX = 10
// The click a browser sends after the release of a drag is not a tap on the slot.
const CLICK_AFTER_DRAG_MS = 400

export interface SlotSwapOptions {
  /** The slots that take the player of `from`. Empty: that slot does not move. */
  targetsFor: (from: number) => readonly number[]
  /**
   * The drop (or the second tap) on a slot that takes the player. Returning `false` says the caller
   * refused the move after all (a draft whose trace is full): the phone then answers with the error
   * pattern instead of the tap of a move that was made.
   */
  onSwap: (from: number, to: number) => boolean | void
  /** False turns the whole gesture off (a draft the server replays, a match that is running). Default true. */
  enabled?: boolean
}

export interface SlotSwapSlotProps {
  'data-swap-slot': number
  className: string
}

export interface SlotSwap {
  enabled: boolean
  /** The slot held by a drag or selected by a tap. */
  active: number | null
  mode: 'drag' | 'tap' | null
  /** The slots that take the active player. */
  targets: readonly number[]
  containerRef: (node: HTMLElement | null) => void
  slotProps: (slot: number) => SlotSwapSlotProps
  /** True when that slot has somewhere to go. */
  canMove: (slot: number) => boolean
  /** The path without a drag. Returns true when the tap was used (selected, moved or let go). */
  tap: (slot: number) => boolean
  cancel: () => void
}

interface Gesture {
  pointerId: number
  slot: number
  element: HTMLElement
  startX: number
  startY: number
  touch: boolean
  dragging: boolean
  targets: readonly number[]
  over: number | null
  timer: number
}

interface Active {
  slot: number
  mode: 'drag' | 'tap'
}

/**
 * The line under a line-up that takes the gesture: how to move a player, or, while one is selected
 * by a tap, what the next tap does.
 */
export function slotSwapHint(pickedName?: string | null, mouse = false): string {
  // `mouse`: the line-up of a desktop, where a press drags at once and a click selects.
  if (mouse) {
    return pickedName
      ? L(`${pickedName}: clique na posição de destino.`, `${pickedName}: click the position to move to.`, `${pickedName}: haz clic en la posición de destino.`)
      : L('Arraste um jogador para trocar de posição.', 'Drag a player to change his position.', 'Arrastra a un jugador para moverlo.')
  }
  return pickedName
    ? L(`${pickedName}: toque na posição de destino.`, `${pickedName}: tap the position to move to.`, `${pickedName}: toca la posición de destino.`)
    : L('Segure e arraste um jogador para trocar de posição.', 'Hold and drag a player to change his position.', 'Mantén y arrastra a un jugador para moverlo.')
}

export function useSlotSwap({ targetsFor, onSwap, enabled = true }: SlotSwapOptions): SlotSwap {
  const [node, setNode] = useState<HTMLElement | null>(null)
  const [held, setHeld] = useState<Active | null>(null)
  const [over, setOver] = useState<number | null>(null)
  const latest = useRef({ targetsFor, onSwap })
  useLayoutEffect(() => {
    latest.current = { targetsFor, onSwap }
  })

  useEffect(() => {
    if (!node || !enabled) return
    let gesture: Gesture | null = null
    let swallowClicksUntil = 0

    const slotOf = (target: EventTarget | null): { slot: number; element: HTMLElement } | null => {
      if (!(target instanceof Element)) return null
      const element = target.closest<HTMLElement>('[data-swap-slot]')
      if (!element || !node.contains(element)) return null
      const slot = Number(element.getAttribute('data-swap-slot'))
      return Number.isInteger(slot) ? { slot, element } : null
    }

    const end = () => {
      const current = gesture
      if (!current) return
      gesture = null
      window.clearTimeout(current.timer)
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', end)
      if (current.dragging) {
        current.element.style.transform = ''
        setOver(null)
        setHeld((previous) => (previous?.mode === 'drag' ? null : previous))
      }
    }

    const lift = () => {
      const current = gesture
      if (!current || current.dragging) return
      current.dragging = true
      setHeld({ slot: current.slot, mode: 'drag' })
      if (current.touch) void nativeImpact(ImpactStyle.Light)
    }

    function onMove(event: PointerEvent) {
      const current = gesture
      if (!current || event.pointerId !== current.pointerId) return
      const dx = event.clientX - current.startX
      const dy = event.clientY - current.startY
      if (!current.dragging) {
        const travelled = Math.hypot(dx, dy)
        if (current.touch) {
          if (travelled > TOUCH_SLOP_PX) end()
          return
        }
        if (travelled < MOUSE_SLOP_PX) return
        lift()
      }
      current.element.style.transform = `translate3d(${dx}px, ${dy}px, 0)`
      const under = slotOf(document.elementFromPoint?.(event.clientX, event.clientY) ?? null)
      const next = under && current.targets.includes(under.slot) ? under.slot : null
      if (next !== current.over) {
        current.over = next
        setOver(next)
      }
    }

    function onUp(event: PointerEvent) {
      const current = gesture
      if (!current || event.pointerId !== current.pointerId) return
      const dropped = current.dragging ? current.over : null
      if (current.dragging) swallowClicksUntil = performance.now() + CLICK_AFTER_DRAG_MS
      end()
      if (dropped === null) return
      const refused = latest.current.onSwap(current.slot, dropped) === false
      if (refused) void nativeNotify(NotificationType.Error)
      else if (current.touch) void nativeImpact(ImpactStyle.Medium)
    }

    const onDown = (event: PointerEvent) => {
      if (gesture || !event.isPrimary) return
      const touch = event.pointerType !== 'mouse'
      if (!touch && event.button !== 0) return
      const hit = slotOf(event.target)
      if (!hit) return
      const targets = latest.current.targetsFor(hit.slot)
      if (targets.length === 0) return
      gesture = {
        pointerId: event.pointerId,
        slot: hit.slot,
        element: hit.element,
        startX: event.clientX,
        startY: event.clientY,
        touch,
        dragging: false,
        targets,
        over: null,
        timer: touch ? window.setTimeout(lift, SLOT_SWAP_HOLD_MS) : 0,
      }
      window.addEventListener('pointermove', onMove)
      window.addEventListener('pointerup', onUp)
      window.addEventListener('pointercancel', end)
    }

    // A held slot follows the finger: the page must not scroll under it. The listener is there
    // from the mount (and not passive) because WebKit ignores one added after the touch began.
    const onTouchMove = (event: TouchEvent) => {
      if (gesture?.dragging && event.cancelable) event.preventDefault()
    }
    // A long press is this gesture, not the menu of the browser.
    const onContextMenu = (event: Event) => {
      if (gesture?.touch) event.preventDefault()
    }
    // Nor a text selection. A finger that rests on a held slot is a long press for the browser too,
    // and Android then selects the word under it: with the held slot letting the pointer through,
    // that is a name or an overall of the row beneath. The selection takes the finger from the page
    // (pointercancel) and the drag dies where it was. Listened on the document: the word can be
    // outside the line-up.
    const onSelectStart = (event: Event) => {
      if (gesture?.touch) event.preventDefault()
    }
    const onClick = (event: MouseEvent) => {
      if (performance.now() >= swallowClicksUntil) return
      swallowClicksUntil = 0
      event.preventDefault()
      event.stopPropagation()
    }

    node.addEventListener('pointerdown', onDown)
    node.addEventListener('touchmove', onTouchMove, { passive: false })
    node.addEventListener('contextmenu', onContextMenu)
    node.ownerDocument.addEventListener('selectstart', onSelectStart, true)
    node.addEventListener('click', onClick, true)
    return () => {
      end()
      node.removeEventListener('pointerdown', onDown)
      node.removeEventListener('touchmove', onTouchMove)
      node.removeEventListener('contextmenu', onContextMenu)
      node.ownerDocument.removeEventListener('selectstart', onSelectStart, true)
      node.removeEventListener('click', onClick, true)
      setHeld(null)
      setOver(null)
    }
  }, [node, enabled])

  const heldTargets = enabled && held ? targetsFor(held.slot) : []
  // A selection outlives the line-up it was made on (a new formation, a substitution): once its
  // slot has nowhere to go it is no selection.
  const active = enabled && held && (held.mode === 'drag' || heldTargets.length > 0) ? held : null
  const targets = active ? heldTargets : []

  const cancel = useCallback(() => setHeld((previous) => (previous?.mode === 'tap' ? null : previous)), [])

  const tapSelected = active?.mode === 'tap'
  useEffect(() => {
    if (!tapSelected) return
    const onKey = (event: KeyboardEvent) => {
      // A dialog over the pitch closes on the same Escape and marks it handled.
      if (event.key === 'Escape' && !event.defaultPrevented) cancel()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [tapSelected, cancel])

  const canMove = (slot: number) => enabled && targetsFor(slot).length > 0

  const tap = (slot: number): boolean => {
    if (!enabled) return false
    if (active?.mode === 'tap') {
      if (slot !== active.slot && targets.includes(slot)) {
        setHeld(null)
        if (onSwap(active.slot, slot) === false) void nativeNotify(NotificationType.Error)
        else void nativeImpact(ImpactStyle.Medium)
        return true
      }
      setHeld(slot !== active.slot && canMove(slot) ? { slot, mode: 'tap' } : null)
      return true
    }
    if (!canMove(slot)) return false
    setHeld({ slot, mode: 'tap' })
    void nativeImpact(ImpactStyle.Light)
    return true
  }

  const slotProps = (slot: number): SlotSwapSlotProps => {
    const classes = ['swap-slot']
    if (canMove(slot)) classes.push('is-swap-movable')
    if (active) {
      if (active.slot === slot) classes.push(active.mode === 'drag' ? 'is-swap-dragging' : 'is-swap-picked')
      else if (targets.includes(slot)) classes.push('is-swap-target')
      else classes.push('is-swap-refused')
      if (over === slot) classes.push('is-swap-over')
    }
    return { 'data-swap-slot': slot, className: classes.join(' ') }
  }

  return {
    enabled,
    active: active ? active.slot : null,
    mode: active ? active.mode : null,
    targets,
    containerRef: setNode,
    slotProps,
    canMove,
    tap,
    cancel,
  }
}
