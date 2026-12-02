import { useId, type CSSProperties } from 'react'
import { clubKitShirtLabel, type ClubKitPattern } from '../clubKit'
import './ClubKit.css'

// One shirt drawn in SVG: the body in the primary color and the pattern in the secondary one,
// clipped to the shirt, with a 1px ink outline so it reads on light and dark paper.
const SHIRT = 'M22 5 L12 8 L2 20 L10 29 L15 25 L15 59 L49 59 L49 25 L54 29 L62 20 L52 8 L42 5 C39 10 36 12 32 12 C28 12 25 10 22 5 Z'
const SLEEVES = 'M12 8 L2 20 L10 29 L15 25 L16 12 Z M52 8 L62 20 L54 29 L49 25 L48 12 Z'
const PATTERNS: Record<ClubKitPattern, string> = {
  plain: '',
  stripes: 'M5 0 H11 V64 H5 Z M17 0 H23 V64 H17 Z M29 0 H35 V64 H29 Z M41 0 H47 V64 H41 Z M53 0 H59 V64 H53 Z',
  hoops: 'M0 16 H64 V22 H0 Z M0 28 H64 V34 H0 Z M0 40 H64 V46 H0 Z M0 52 H64 V58 H0 Z',
  sash: 'M44 4 L56 4 L18 64 L6 64 Z',
  halves: 'M32 0 H64 V64 H32 Z',
  sleeves: SLEEVES,
}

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
      {PATTERNS[kit] && <path className="club-kit-pattern" d={PATTERNS[kit]} fill={secondary} clipPath={`url(#${id}-shirt)`}/>}
      <path d="M22 5 C25 10 28 12 32 12 C36 12 39 10 42 5" fill="none" stroke={kit === 'halves' ? primary : secondary} strokeWidth="2.5"/>
      <path className="club-kit-outline" d={SHIRT} fill="none" vectorEffect="non-scaling-stroke"/>
    </svg>
  </span>
}
