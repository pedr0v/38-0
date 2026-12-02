import { L } from '../../i18n'

export interface CampaignChip {
  id: 'format' | 'formation' | 'role' | 'edition'
  label: string
  onClick: () => void
}

interface CampaignCardProps {
  teamName: string
  competitionFamily: string
  chips: CampaignChip[]
  bestRecord: { w: number; d: number; l: number } | null
  onPreload: () => void
  onStart: () => void
  onTrophies: () => void
}

/**
 * The solo row of the Home "Jogar" block: the last setup (competition and chips), the draft button
 * and the best run. The saved-game resume sits in the head of the block.
 */
export function CampaignCard({
  teamName,
  competitionFamily,
  chips,
  bestRecord,
  onPreload,
  onStart,
  onTrophies,
}: CampaignCardProps) {
  return (
    <section className="h1a-ficha" aria-labelledby="home-campaign-title">
      <div className="h1a-ficha-head">
        <h3 id="home-campaign-title">{L('SUA CAMPANHA', 'YOUR CAMPAIGN', 'TU CAMPAÑA')}</h3>
        <p className="h1a-ficha-team">{teamName} <span>· {competitionFamily}</span></p>
      </div>

      <div className="home-campaign-chips h1a-ficha-chips" aria-label={L('Ficha da campanha', 'Campaign ticket', 'Ficha de campaña')}>
        {chips.map((chip) => (
          <button key={chip.id} type="button" onClick={chip.onClick}>
            {chip.label} <span aria-hidden="true">✎</span>
          </button>
        ))}
      </div>

      <div className="h1a-ficha-actions">
        <button
          type="button"
          className="home-campaign-start h1a-ficha-start"
          onPointerEnter={onPreload}
          onFocus={onPreload}
          onClick={onStart}
        >
          {L('ROLAR O SORTEIO →', 'ROLL THE DRAFT →', 'TIRAR EL SORTEO →')}
        </button>
        <button type="button" className={`home-campaign-best h1a-ficha-best${bestRecord ? '' : ' is-empty'}`} onClick={onTrophies}>
          {bestRecord
            ? L(
                `melhor: ${bestRecord.w}-${bestRecord.d}-${bestRecord.l} ✓`,
                `best: ${bestRecord.w}-${bestRecord.d}-${bestRecord.l} ✓`,
                `mejor: ${bestRecord.w}-${bestRecord.d}-${bestRecord.l} ✓`,
              )
            : L('melhor: ainda sem campanha', 'best: no campaign yet', 'mejor: todavía sin campaña')}
        </button>
      </div>
    </section>
  )
}
