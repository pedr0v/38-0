import { L } from '../i18n'

interface Props {
  /** Runs the save or the share that found no image again. */
  onRetry: () => void
}

/**
 * The notice of a final paper whose headline image could not be generated (a phone short of
 * memory hands no PNG back): what happened, and "Tentar de novo". It takes the row of the
 * "headline ready" note under the save button (`useHeadlineCardOnDemand`).
 */
export function HeadlineCardFailed({ onRetry }: Props) {
  return (
    <div className="copied-note headline-card-failed" role="alert">
      <span>{L('Não deu para gerar a imagem.', 'Could not generate the image.', 'No se pudo generar la imagen.')}</span>
      <button type="button" className="btn mini headline-card-retry" onClick={onRetry}>
        {L('Tentar de novo', 'Try again', 'Intentar de nuevo')}
      </button>
    </div>
  )
}
