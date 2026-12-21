import { useId, useRef } from 'react'
import { L } from '../../i18n'
import { useNativeBackHandler } from '../../nativeBack'
import { ImpactStyle, nativeImpact } from '../../nativeFeedback'
import { usePageScrollLock } from '../../pageScrollLock'
import { useDialogFocusTrap } from '../useDialogFocusTrap'
import './Onboarding.css'

interface Props {
  // Creates the room (after the account sheet for a visitor) and opens its link for the group.
  onInvite: () => void
  // "Depois" / "Ir para o início": the Jogar tab.
  onLater: () => void
  // The room is being created: the button waits.
  busy?: boolean
  // The account sheet is open over the flow.
  behind?: boolean
}

/**
 * The "aha" of the first open: the end of the flow is a room with friends, not an offer. A tap
 * creates a public room and opens the share of its link; "Depois" goes to the Jogar tab.
 */
export function OnboardingInvite({ onInvite, onLater, busy = false, behind = false }: Props) {
  const titleId = useId()
  // The dialog takes the focus (not its button: no focus ring on a touch screen).
  const dialogRef = useRef<HTMLElement>(null)
  // Tab stays in the flow. Behind the account sheet, the sheet owns Tab and Escape.
  useDialogFocusTrap(dialogRef, { enabled: !behind, initialFocus: 'panel' })
  useNativeBackHandler(true, onLater)
  usePageScrollLock()

  return (
    <section className={`onb onb-invite${behind ? ' is-behind' : ''}`} ref={dialogRef} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby={titleId}>
      <div className="onb-top">
        <span />
        <button type="button" className="onb-link" onClick={onLater}>
          {L('Depois', 'Later', 'Después')}
        </button>
      </div>
      <div className="onb-body">
        <p className="onb-kicker">{L('O melhor do 38-0', 'The best of 38-0', 'Lo mejor de 38-0')}</p>
        <h2 id={titleId} className="onb-title onb-title-big">
          {L('Agora jogue contra os ', 'Now play against your ', 'Ahora juega contra los ')}<em>{L('amigos', 'friends', 'amigos')}</em>.
        </h2>
        <p className="onb-text">
          {L(
            'Sua sala fica pronta num toque. Mande o link no grupo: cada um faz o draft ao vivo e a temporada decide quem leva.',
            'Your room is ready in one tap. Send the link to the group: everyone drafts live and the season decides who wins.',
            'Tu sala queda lista con un toque. Manda el enlace al grupo: cada uno hace el draft en vivo y la temporada decide quién gana.',
          )}
        </p>
        <div className="onb-room" aria-hidden="true">
          <div className="onb-room-head">
            <span className="onb-kicker">{L('Sua sala', 'Your room', 'Tu sala')}</span>
            <span className="onb-pill is-wait">1/8</span>
          </div>
          <div className="onb-seats">
            <div className="onb-seat is-me"><span className="onb-seat-name">{L('Você', 'You', 'Tú')}</span><span className="onb-seat-club">{L('anfitrião', 'host', 'anfitrión')}</span></div>
            <div className="onb-seat is-empty">{L('vaga', 'seat', 'cupo')}</div>
            <div className="onb-seat is-empty">{L('vaga', 'seat', 'cupo')}</div>
            <div className="onb-seat is-empty">{L('vaga', 'seat', 'cupo')}</div>
          </div>
        </div>
      </div>
      <div className="onb-actions">
        <button
          type="button"
          className="btn green onb-primary"
          disabled={busy}
          onClick={() => { void nativeImpact(ImpactStyle.Light); onInvite() }}
        >
          {busy ? L('Criando a sala…', 'Creating the room…', 'Creando la sala…') : L('Criar a sala e chamar os amigos', 'Create the room and call friends', 'Crear la sala y llamar a los amigos')}
        </button>
        <button type="button" className="onb-link onb-secondary" onClick={onLater}>
          {L('Ir para o início', 'Go to the start', 'Ir al inicio')}
        </button>
      </div>
    </section>
  )
}
