import { L } from '../i18n'
import { parseMilestoneFrame } from '../milestoneFrames'
import { multiplayerMedalAwardLabel, type MultiplayerMedalAward } from '../multiplayerMedals'
import { PlayerFrame } from './PlayerFrame'
import './PassportAchievements.css'

interface Props {
  awards: MultiplayerMedalAward[]
  onDismiss?: () => void
  onPassport?: () => void
}

export function AchievementNotice({ awards, onDismiss, onPassport }: Props) {
  const first = awards[0]
  return (
    <div aria-live="polite" className="achievement-announcer">
      {first && (
        <aside className="achievement-notice">
          <div aria-hidden="true"><PlayerFrame className="achievement-frame" frameKey={first.medalKey} iconVariant="seat" /></div>
          <div role="status" className="achievement-notice-copy">
            <strong>{L('Moldura desbloqueada', 'Frame unlocked', 'Marco desbloqueado')}</strong>
            <span>{awards.map(multiplayerMedalAwardLabel).join(' / ')}</span>
            {awards.some((award) => parseMilestoneFrame(award.medalKey)) && <span>{L(
              'O progresso das conquistas zera a cada temporada. A melhor moldura de cada categoria fica na sua coleção.',
              'Achievement progress resets each season. The best frame in each category stays in your collection.',
              'El progreso de los logros se reinicia cada temporada. El mejor marco de cada categoría se queda en tu colección.',
            )}</span>}
          </div>
          {onPassport && <button type="button" className="achievement-action" onClick={onPassport}>{L('Ver no Passaporte', 'View in Passport', 'Ver en el Pasaporte')}</button>}
          {onDismiss && <button type="button" className="achievement-action" onClick={onDismiss}>{L('Dispensar aviso', 'Dismiss notice', 'Descartar aviso')}</button>}
        </aside>
      )}
    </div>
  )
}
