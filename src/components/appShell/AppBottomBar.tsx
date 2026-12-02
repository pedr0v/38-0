import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { useAppShellRail } from '../../appShell'
import './AppShell.css'

interface Props {
  children: ReactNode
  className?: string
  ariaLabel?: string
}

/**
 * The bar an immersive screen fixes to the bottom edge, where the tab bar is on the other screens:
 * the one action of a room, the controls of a match. It tells the page its height
 * (`--shell-bottombar-h` on the root), so the page ends above it. Render it only in the app shell.
 *
 * Under the side rail of a desktop nothing of a screen is fixed to the bottom of the window: that
 * strip is the anchor ad's. There the bar is a card in the flow of the page (`is-docked`), which the
 * screen places in its side column or under its scoreboard, and the page keeps no room for it.
 */
export function AppBottomBar({ children, className, ariaLabel }: Props) {
  const docked = useAppShellRail()
  const bar = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const node = bar.current
    if (!node || docked) return
    const root = document.documentElement
    const publish = () => root.style.setProperty('--shell-bottombar-h', `${Math.ceil(node.getBoundingClientRect().height)}px`)
    publish()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(publish)
    observer?.observe(node)
    return () => {
      observer?.disconnect()
      root.style.removeProperty('--shell-bottombar-h')
    }
  }, [docked])
  return (
    <div ref={bar} className={`app-bottombar${docked ? ' is-docked' : ''}${className ? ` ${className}` : ''}`} role="group" aria-label={ariaLabel}>
      <div className="app-bottombar-inner">{children}</div>
    </div>
  )
}
