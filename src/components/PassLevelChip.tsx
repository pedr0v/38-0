import { passLevelFullLabel, passLevelShortLabel, passSummaryLabel } from '../multiplayerPassLabels'
import './PassLevelChip.css'

/**
 * The Passport level of a player in a season of the miles. A ranking row shows the short form
 * ("Nv 23", with a ★ for the seal "Passaporte completo") and says it in full words to a screen
 * reader; the public profile shows the full line ("Passaporte · Nível 23 · Explorador ×1,05").
 * Level 0 (a season of the stamps, or a server that does not send the level) draws nothing.
 */
export function PassLevelChip({
  level,
  allCompetitions = false,
  full = false,
  className = '',
}: {
  level: number | null | undefined
  /** The seal "Passaporte completo": every required competition played this season. */
  allCompetitions?: boolean
  full?: boolean
  className?: string
}) {
  if (typeof level !== 'number' || !(level > 0)) return null
  const classes = ['pass-level-chip', full ? 'is-full' : '', allCompetitions ? 'has-seal' : '', className]
    .filter(Boolean)
    .join(' ')
  if (full) return <span className={classes}>{passSummaryLabel(level)}</span>
  const label = passLevelFullLabel(level, allCompetitions)
  return (
    <span className={classes} title={label} aria-label={label}>
      {passLevelShortLabel(level, allCompetitions)}
    </span>
  )
}
