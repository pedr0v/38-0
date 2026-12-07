import { useId, type CSSProperties } from 'react'
import { CLUB_KIT_PATTERNS, clubKitShirtLabel, type ClubKitPattern } from '../clubKit'
import './ClubKit.css'

// One shirt drawn in SVG: the body in the primary color and the pattern in the secondary one,
// clipped to the shirt, with a 1px ink outline so it reads on light and dark paper.
const SHIRT = 'M22 5 L12 8 L2 20 L10 29 L15 25 L15 59 L49 59 L49 25 L54 29 L62 20 L52 8 L42 5 C39 10 36 12 32 12 C28 12 25 10 22 5 Z'

interface Props {
  kit: ClubKitPattern
  primary: string
  secondary: string
  /** Width and height in px (the --club-kit-size of a screen's stylesheet can change it). */
  size?: number
  /** Inside a button that already names the pattern: hide the drawing from screen readers. */
  decorative?: boolean
  className?: string
}

export function ClubKit({ kit, primary, secondary, size = 48, decorative = false, className = '' }: Props) {
  const id = useId().replace(/:/g, '')
  const label = decorative ? {} : { role: 'img', 'aria-label': clubKitShirtLabel(kit) }
  return <span className={`club-kit is-${kit} ${className}`.trim()} style={{ '--club-kit-size': `${size}px` } as CSSProperties} {...label} aria-hidden={decorative || undefined}>
    <svg viewBox="0 0 64 64" aria-hidden="true" focusable="false">
      <defs><clipPath id={`${id}-shirt`}><path d={SHIRT}/></clipPath></defs>
      <path d={SHIRT} fill={primary}/>
      {CLUB_KIT_PATTERNS[kit] && <path className="club-kit-pattern" d={CLUB_KIT_PATTERNS[kit]} fill={secondary} clipPath={`url(#${id}-shirt)`}/>}
      <path d="M22 5 C25 10 28 12 32 12 C36 12 39 10 42 5" fill="none" stroke={kit === 'halves' ? primary : secondary} strokeWidth="2.5"/>
      <path className="club-kit-outline" d={SHIRT} fill="none" vectorEffect="non-scaling-stroke"/>
    </svg>
  </span>
}
