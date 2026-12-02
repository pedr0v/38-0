import { useEffect } from 'react'
import { L } from '../../i18n'
import { trackOnboardingStep } from '../../shellEvents'
import './Onboarding.css'

interface Props {
  signedIn: boolean
  // "Salvar e entrar no ranking": the account sheet.
  onSave: () => void
  // "Agora não": the flow goes on without an account.
  onLater: () => void
  // Signed in (before the run, or on this card): the next step.
  onContinue: () => void
}

/**
 * The account, asked for on the result of the first Daily (onboarding_v1), as what it gives:
 * the run saved and in today's ranking. "Agora não" goes on without one. No member offer here.
 */
export function OnboardingResultCard({ signedIn, onSave, onLater, onContinue }: Props) {
  useEffect(() => {
    if (!signedIn) trackOnboardingStep('account', 'viewed')
  }, [signedIn])

  if (signedIn) {
    return (
      <div className="onb-result" role="group" aria-label={L('Próximo passo', 'Next step', 'Próximo paso')}>
        <p className="onb-result-title">{L('Campanha salva no seu perfil.', 'Run saved to your profile.', 'Campaña guardada en tu perfil.')}</p>
        <p className="onb-result-text">
          {L(
            'Seu resultado entra no ranking de hoje. Amanhã tem Desafio novo.',
            "Your result goes into today's ranking. There is a new Challenge tomorrow.",
            'Tu resultado entra en el ranking de hoy. Mañana hay Desafío nuevo.',
          )}
        </p>
        <div className="onb-result-actions">
          <button type="button" className="btn green" onClick={onContinue}>
            {L('Continuar', 'Continue', 'Continuar')}<span aria-hidden="true"> →</span>
          </button>
        </div>
      </div>
    )
  }
  return (
    <div className="onb-result" role="group" aria-label={L('Salvar o resultado', 'Save the result', 'Guardar el resultado')}>
      <p className="onb-result-title">
        {L('Seu resultado ainda não está no ranking', 'Your result is not in the ranking yet', 'Tu resultado aún no está en el ranking')}
      </p>
      <p className="onb-result-text">
        {L(
          'Entre para salvar a campanha, aparecer no ranking do dia e começar a sua sequência.',
          "Sign in to save the run, show up in today's ranking and start your streak.",
          'Entra para guardar la campaña, aparecer en el ranking del día y empezar tu racha.',
        )}
      </p>
      <div className="onb-result-actions">
        <button type="button" className="btn green" onClick={onSave}>
          {L('Salvar e entrar no ranking', 'Save and join the ranking', 'Guardar y entrar al ranking')}
        </button>
        <button type="button" className="onb-link" onClick={() => { trackOnboardingStep('account', 'skipped'); onLater() }}>
          {L('Agora não', 'Not now', 'Ahora no')}
        </button>
      </div>
    </div>
  )
}
