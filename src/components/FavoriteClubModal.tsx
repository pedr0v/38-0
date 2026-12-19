import { useRef, useState, type KeyboardEvent } from 'react'
import { useAuth } from '../authContext'
import { shouldPromptFavoriteClub } from '../favoriteClub'
import { L } from '../i18n'
import { usePageScrollLock } from '../pageScrollLock'
import { ClubPicker } from './ClubPicker'

// The one-time favorite club prompt for a registered player.
// The dialog has no close control: Escape and a backdrop click do nothing.
// The only exits are "Escolher" (save the club) and "Passar" (skip).

const FOCUSABLE = 'button:not(:disabled), input:not(:disabled), [tabindex]:not([tabindex="-1"])'

export function FavoriteClubModal() {
  const auth = useAuth()
  const [clubId, setClubId] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // A skip closes the prompt at once. A failed skip RPC must not trap the player.
  const [skipped, setSkipped] = useState(false)
  const dialogRef = useRef<HTMLDivElement>(null)
  const open = !skipped && shouldPromptFavoriteClub(auth)
  usePageScrollLock(open)

  if (!open) return null

  const choose = async () => {
    if (!clubId || busy) return
    setBusy(true)
    setError(null)
    const result = await auth.setFavoriteClub(clubId)
    setBusy(false)
    if (!result.ok) {
      setError(L(
        'Não deu para salvar agora. Tente de novo.',
        'Could not save right now. Try again.',
        'No se pudo guardar ahora. Inténtalo de nuevo.',
      ))
    }
  }

  const skip = () => {
    setSkipped(true)
    void auth.setFavoriteClub(null).then((result) => {
      if (!result.ok) console.warn('[favorite-club] skip failed:', result.error)
    })
  }

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      return
    }
    if (e.key !== 'Tab' || !dialogRef.current) return
    const focusable = Array.from(dialogRef.current.querySelectorAll<HTMLElement>(FOCUSABLE))
    if (!focusable.length) return
    const first = focusable[0]
    const last = focusable[focusable.length - 1]
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault()
      last.focus()
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault()
      first.focus()
    }
  }

  return (
    <div className="choice-overlay favorite-club-overlay" data-testid="favorite-club-overlay">
      <div
        className="choice-box favorite-club-box"
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="favorite-club-title"
        aria-describedby="favorite-club-lead"
        tabIndex={-1}
        onKeyDown={onKeyDown}
      >
        <p className="favorite-club-kicker">{L('Uma pergunta rápida', 'One quick question', 'Una pregunta rápida')}</p>
        <h4 id="favorite-club-title">{L('Qual é o seu time do coração?', 'Which club do you support?', '¿Cuál es tu equipo del corazón?')}</h4>
        <p id="favorite-club-lead" className="favorite-club-lead">
          {L(
            'Seus pontos no Desafio do Dia vão somar no ranking de torcidas.',
            'Your Daily Challenge points will count in the fan ranking.',
            'Tus puntos en el Desafío del Día sumarán en el ranking de hinchadas.',
          )}
        </p>
        <ClubPicker
          value={clubId}
          onChange={(next) => { setClubId(next); setError(null) }}
          label={L('Time do coração', 'Favorite club', 'Equipo del corazón')}
          autoFocus
          disabled={busy}
          onSubmit={() => { void choose() }}
        />
        {error && <p className="favorite-club-error" role="alert">{error}</p>}
        <div className="favorite-club-actions">
          <button type="button" className="btn green favorite-club-choose" disabled={!clubId || busy} onClick={() => { void choose() }}>
            {busy ? L('Salvando...', 'Saving...', 'Guardando...') : L('Escolher', 'Choose', 'Elegir')}
          </button>
          <button type="button" className="link-btn favorite-club-skip" disabled={busy} onClick={skip}>
            {L('Passar', 'Skip', 'Saltar')}
          </button>
        </div>
        <p className="favorite-club-note">
          {L('Você pode trocar depois em Sua conta.', 'You can change it later in Your account.', 'Puedes cambiarlo después en Tu cuenta.')}
        </p>
      </div>
    </div>
  )
}
