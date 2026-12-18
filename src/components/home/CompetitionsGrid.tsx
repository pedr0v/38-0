import { focusClickedControl } from '../../focusReturn'
import { L } from '../../i18n'

export type CompetitionBadge = {
  label: string
  tone: 'member' | 'new'
}

export interface HomeCompetitionCard {
  id: string
  name: string
  description: string
  badges?: CompetitionBadge[]
  selected?: boolean
  disabled?: boolean
  onSelect?: () => void
}

/**
 * The "Jogar sozinho" grid: one card per solo competition. A member-only card stays clickable for
 * a free player; the click opens the member offer (the Home decides that in onSelect).
 */
export function CompetitionsGrid({ cards }: { cards: HomeCompetitionCard[] }) {
  return (
    <ul className="h1a-solo-grid" aria-label={L('Campeonatos', 'Competitions', 'Campeonatos')}>
      {cards.map((card) => {
        const disabled = !!card.disabled
        const member = (card.badges ?? []).some((badge) => badge.tone === 'member')
        return (
          <li key={card.id}>
            <button
              type="button"
              className={`h1a-solo-card${card.selected ? ' is-selected' : ''}${disabled ? ' is-disabled' : ''}${member ? ' is-member-competition' : ''}`}
              data-competition={card.id}
              disabled={disabled}
              aria-disabled={disabled}
              aria-pressed={disabled ? undefined : !!card.selected}
              onClick={(event) => {
                focusClickedControl(event)
                card.onSelect?.()
              }}
            >
              <span className="h1a-solo-card-head">
                <strong>{card.name}</strong>
                {(card.badges ?? []).map((badge) => (
                  <span key={`${badge.tone}:${badge.label}`} className={`h1a-solo-badge is-${badge.tone}`}>
                    {badge.tone === 'member' && <span aria-hidden="true">★ </span>}
                    <span>{badge.label}</span>
                  </span>
                ))}
              </span>
              <span className="h1a-solo-card-desc">{card.description}</span>
            </button>
          </li>
        )
      })}
    </ul>
  )
}
