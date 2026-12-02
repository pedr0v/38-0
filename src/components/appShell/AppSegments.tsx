import type { KeyboardEvent, ReactNode } from 'react'
import { useAppShell } from '../../appShell'
import { haptic } from '../../haptics'
import './AppShell.css'

export interface AppSegment<K extends string> {
  key: K
  label: ReactNode
  /** What waits in the segment (unread messages): a dot count next to the label. */
  badge?: number
}

interface Props<K extends string> {
  segments: readonly AppSegment<K>[]
  value: K
  onChange: (key: K) => void
  ariaLabel: string
  /** The id prefix of the tabs: `${idPrefix}-tab-${key}` names the panel `${idPrefix}-panel-${key}`. */
  idPrefix: string
  className?: string
}

/**
 * The segmented control of an immersive screen (Lances · Tabela · Escalação, Sala · Elenco). A
 * tablist: the arrows move between the segments, and each one names its panel.
 */
export function AppSegments<K extends string>({ segments, value, onChange, ariaLabel, idPrefix, className }: Props<K>) {
  const shell = useAppShell()
  // A tap that changes the segment is a selection: a light tap of the phone (the haptic map).
  const pick = (key: K) => {
    if (shell && key !== value) haptic('select')
    onChange(key)
  }
  const move = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0
    if (step === 0) return
    event.preventDefault()
    const index = segments.findIndex((segment) => segment.key === value)
    const next = segments[(index + step + segments.length) % segments.length]
    onChange(next.key)
    event.currentTarget.querySelector<HTMLElement>(`#${idPrefix}-tab-${next.key}`)?.focus()
  }
  return (
    <div className={`app-seg${className ? ` ${className}` : ''}`} role="tablist" aria-label={ariaLabel} onKeyDown={move}>
      {segments.map((segment) => (
        <button
          key={segment.key}
          type="button"
          role="tab"
          id={`${idPrefix}-tab-${segment.key}`}
          aria-selected={segment.key === value}
          aria-controls={`${idPrefix}-panel-${segment.key}`}
          tabIndex={segment.key === value ? 0 : -1}
          onClick={() => pick(segment.key)}
        >
          {segment.label}
          {!!segment.badge && <span className="app-shell-badge is-inline" aria-hidden="true">{Math.min(segment.badge, 99)}</span>}
        </button>
      ))}
    </div>
  )
}
