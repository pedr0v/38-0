import { useSyncExternalStore, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useAppShell } from '../../appShell'
import { appHeaderSlot, subscribeAppHeaderSlot } from './appHeaderSlot'

// The right side of the app header belongs to the screen on view: the room shows its code and the
// share button there, the Daily its closing time. The header renders one slot, and a screen fills
// it from its own tree with <AppHeaderActions>, so App.tsx needs to know nothing about them.

/**
 * Renders its children in the right side of the app header. Outside the app shell there is no
 * header to fill, and it renders nothing: the screen keeps the same controls in its own page.
 */
export function AppHeaderActions({ children }: { children: ReactNode }) {
  const shell = useAppShell()
  const node = useSyncExternalStore(subscribeAppHeaderSlot, appHeaderSlot, () => null)
  if (!shell || !node) return null
  return createPortal(children, node)
}
