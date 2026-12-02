import { useState, type FormEvent } from 'react'

import type { Player } from '../data/types'
import { L } from '../i18n'
import { submitRatingSuggestion } from '../ratingSuggestions'
import { DialogOverlay } from './DialogOverlay'

interface Props {
  userId: string
  pool: string
  team: string
  player: Player
  onClose: () => void
}

export function RatingSuggestionDialog({ userId, pool, team, player, onClose }: Props) {
  const [suggestedOverall, setSuggestedOverall] = useState(String(player.overall))
  const [reason, setReason] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState(false)
  const parsedOverall = Number.parseInt(suggestedOverall, 10)
  const canSubmit = Number.isInteger(parsedOverall)
    && parsedOverall >= 1
    && parsedOverall <= 99
    && reason.trim().length >= 3
    && !submitting

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!canSubmit) return
    setSubmitting(true)
    setError(false)
    try {
      const result = await submitRatingSuggestion({
        userId,
        pool,
        team,
        player: player.name,
        suggestedOverall: parsedOverall,
        reason: reason.trim(),
      })
      if (!result.ok) {
        setError(true)
        return
      }
      onClose()
    } catch {
      setError(true)
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <DialogOverlay
      overlayClassName="choice-overlay"
      panelClassName="rating-suggestion-dialog"
      ariaLabel={L(`Sugerir novo OVR para ${player.name}`, `Suggest a new OVR for ${player.name}`, `Sugerir un nuevo OVR para ${player.name}`)}
      onClose={onClose}
    >
      <div className="rating-suggestion-head">
        <div>
          <p className="kicker">{L('sugestão de OVR', 'OVR suggestion', 'sugerencia de OVR')}</p>
          <h2>{player.name}</h2>
          <p>{team} · {L('OVR atual', 'current OVR', 'OVR actual')} {player.overall}</p>
        </div>
        <button type="button" className="btn mini ghost" onClick={onClose} aria-label={L('Fechar', 'Close', 'Cerrar')}>✕</button>
      </div>
      <form className="rating-suggestion-form" onSubmit={(event) => void submit(event)}>
        <label>
          <span>{L('Novo OVR sugerido', 'Suggested new OVR', 'Nuevo OVR sugerido')}</span>
          <input
            type="number"
            min={1}
            max={99}
            value={suggestedOverall}
            disabled={submitting}
            onChange={(event) => setSuggestedOverall(event.target.value)}
          />
        </label>
        <label>
          <span>{L('Justificativa curta', 'Short reason', 'Justificación corta')}</span>
          <textarea
            value={reason}
            maxLength={320}
            disabled={submitting}
            placeholder={L('O que mudou ou parece fora da curva?', 'What changed, or what feels off?', '¿Qué cambió o qué parece fuera de curva?')}
            onChange={(event) => setReason(event.target.value)}
          />
        </label>
        <button type="submit" className="btn green" disabled={!canSubmit}>
          {submitting ? L('Enviando...', 'Sending...', 'Enviando...') : L('Enviar sugestão', 'Send suggestion', 'Enviar sugerencia')}
        </button>
        {error && <p className="rating-suggestion-error" role="alert">{L('Não foi possível enviar agora.', 'Could not send it right now.', 'No fue posible enviar ahora.')}</p>}
      </form>
    </DialogOverlay>
  )
}
