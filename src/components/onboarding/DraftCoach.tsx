import { useEffect } from 'react'
import { L } from '../../i18n'
import { trackOnboardingStep } from '../../shellEvents'
import type { DraftCoachTip } from './draftCoachTip'
import './Onboarding.css'

interface Props {
  tip: DraftCoachTip
  // The tip of the tray sits over the tray fixed to the bottom of the app shell.
  shell: boolean
  onDismiss: () => void
}

function copy(tip: DraftCoachTip, shell: boolean): { title: string; text: string } {
  if (tip === 'duel') {
    return {
      title: L('Todo dia, um duelo', 'Every day, a duel', 'Cada día, un duelo'),
      text: L(
        'Dois craques se enfrentam. Escolha o seu lado: ele é a sua 1ª contratação, e todo mundo joga o mesmo duelo hoje.',
        'Two stars face off. Pick your side: he is your 1st signing, and everyone plays the same duel today.',
        'Dos cracks se enfrentan. Elige tu lado: es tu 1er fichaje, y hoy todos juegan el mismo duelo.',
      ),
    }
  }
  if (tip === 'sign') {
    return {
      title: L('Toque para contratar', 'Tap to sign', 'Toca para fichar'),
      text: L(
        'Cada sorteio traz um elenco. Escolha 1 jogador; o resto fica para os próximos sorteios.',
        'Each draw brings a squad. Pick 1 player; the rest stay for the next draws.',
        'Cada sorteo trae un plantel. Elige 1 jugador; el resto queda para los próximos sorteos.',
      ),
    }
  }
  return shell
    ? {
        title: L('Seu time aparece aqui', 'Your team shows here', 'Tu equipo aparece aquí'),
        text: L(
          'O campinho mostra quem já está escalado e as vagas abertas.',
          'The pitch shows who is in and which places are still open.',
          'La cancha muestra quién ya está alineado y los puestos libres.',
        ),
      }
    : {
        title: L('Seu time vai se formando', 'Your team takes shape', 'Tu equipo va tomando forma'),
        text: L(
          'A escalação, com as vagas abertas, fica logo depois dos jogadores do sorteio.',
          'The line-up, with its open places, is right after the players of the draw.',
          'La alineación, con los puestos libres, está justo después de los jugadores del sorteo.',
        ),
      }
}

/**
 * A tip of the guided Daily of the first open (onboarding_v1): the duel, the first signing, then
 * the team being built. A tap hides it; it never stands in the way of a pick.
 */
export function DraftCoach({ tip, shell, onDismiss }: Props) {
  useEffect(() => {
    if (tip === 'duel') trackOnboardingStep('duel', 'viewed')
    else if (tip === 'sign') trackOnboardingStep('first_signing', 'viewed')
  }, [tip])
  const { title, text } = copy(tip, shell)
  return (
    <button
      type="button"
      className={`onb-coach${tip === 'tray' && shell ? ' is-tray' : ''}`}
      onClick={onDismiss}
      aria-live="polite"
    >
      <span className="onb-coach-title">{title}</span>
      {text}
      <span className="onb-coach-ok">{L('toque para seguir', 'tap to continue', 'toca para seguir')}</span>
    </button>
  )
}
