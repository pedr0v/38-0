import type { UserMatch } from '../engine/season'
import { userMatchOutcome } from '../engine/season'
import { L } from '../i18n'

export function MatchResultMark({ match }: { match: UserMatch }) {
  const outcome = userMatchOutcome(match)
  const className = outcome === 'win' ? 'res-win' : outcome === 'draw' ? 'res-draw' : 'res-loss'
  const label = outcome === 'win' ? L('V', 'W', 'G') : outcome === 'draw' ? L('E', 'D', 'E') : L('D', 'L', 'P')
  return <span className={className}>{label}</span>
}
