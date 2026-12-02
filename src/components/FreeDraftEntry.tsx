import { useMemo, useState } from 'react'
import { useAuth } from '../authContext'
import { L } from '../i18n'
import { PATRON_FREE_DRAFT_SURFACE } from '../patronOffer'
import { practiceCompetitions } from '../practiceCompetitions'
import { freeDraftName, freeDraftPitch, practiceConfig, practiceRunNotice } from '../practiceRun'
import type { GameConfig } from '../screens/Home'
import { DialogOverlay } from './DialogOverlay'
import { MembershipBadge } from './MembershipBadge'
import { PatronPerkCall } from './PatronPerkCall'
import './FreeDraftEntry.css'

interface Props {
  /** The campaign ticket of the Home: the practice run opens on its competition and formation. */
  ticket: Pick<GameConfig, 'league' | 'mode' | 'formationId' | 'style' | 'teamName'>
  /** The formations of the game, labelled by the Home. */
  formations: { id: string; label: string }[]
  onStart: (config: GameConfig) => void
  /** Opens the plans page for a CTA surface (App's openBenefitsScreen). */
  onUpsell?: (surface: string) => void
  onClose: () => void
}

/**
 * What the "Draft livre (treino)" row of the Home opens. A Patrono chooses the competition and the
 * formation and goes on to pick the XI. Everybody else meets the lock: the PATRONO badge, the line
 * that says what the mode is and the call to the plans page. An account whose profile is still
 * loading sees neither: a Patrono must never see the lock for an instant.
 */
export function FreeDraftEntry({ ticket, formations, onStart, onUpsell, onClose }: Props) {
  const auth = useAuth()
  const resolved = auth.ready && auth.paidResolved
  // The list as it stood when the sheet opened: it moves only when a competition opens or the plan changes.
  const [openedAt] = useState(() => Date.now())
  const competitions = useMemo(() => practiceCompetitions(auth.paid, openedAt), [auth.paid, openedAt])
  const [competitionKey, setCompetitionKey] = useState(() =>
    (competitions.find((entry) => entry.league === ticket.league && entry.mode === ticket.mode) ?? competitions[0])?.key ?? '')
  const [formationId, setFormationId] = useState(ticket.formationId)
  const competition = competitions.find((entry) => entry.key === competitionKey) ?? competitions[0]

  const start = () => {
    if (!competition) return
    onStart(practiceConfig({
      league: competition.league,
      mode: competition.mode,
      formationId,
      style: ticket.style,
      teamName: ticket.teamName,
    }))
    onClose()
  }

  return (
    <DialogOverlay
      overlayClassName="choice-overlay"
      panelClassName="choice-box free-draft-entry"
      ariaLabelledBy="free-draft-entry-title"
      onClose={onClose}
    >
      <div className="fde-head">
        <h4 id="free-draft-entry-title">{freeDraftName()}</h4>
        <MembershipBadge tier="patron" />
        <button type="button" className="close-paper fde-close" onClick={onClose}>
          {L('Fechar', 'Close', 'Cerrar')}
        </button>
      </div>
      {!resolved ? (
        <p className="fde-text" role="status">{L('Carregando…', 'Loading…', 'Cargando…')}</p>
      ) : auth.patron ? (
        <>
          <label className="fde-field">
            <span>{L('Campeonato', 'Competition', 'Campeonato')}</span>
            <select value={competition?.key ?? ''} onChange={(event) => setCompetitionKey(event.target.value)}>
              {competitions.map((entry) => <option key={entry.key} value={entry.key}>{entry.name}</option>)}
            </select>
          </label>
          <label className="fde-field">
            <span>{L('Formação', 'Formation', 'Formación')}</span>
            <select value={formationId} onChange={(event) => setFormationId(event.target.value)}>
              {formations.map((formation) => <option key={formation.id} value={formation.id}>{formation.label}</option>)}
            </select>
          </label>
          <p className="fde-note" role="note">{practiceRunNotice()}</p>
          <button type="button" className="btn green fde-start" disabled={!competition} onClick={start}>
            {L('Montar o time →', 'Build the team →', 'Armar el equipo →')}
          </button>
        </>
      ) : (
        <>
          <p className="fde-text">{freeDraftPitch()}</p>
          <PatronPerkCall surface={PATRON_FREE_DRAFT_SURFACE} className="btn green fde-start" onUpsell={onUpsell} />
        </>
      )}
    </DialogOverlay>
  )
}
