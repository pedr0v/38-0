import { L } from '../i18n'
import {
  MULTIPLAYER_MEMBER_FRAME_KEY,
  MULTIPLAYER_PATRON_FRAMES,
  multiplayerArenaPlacementMedal,
  multiplayerArenaSeasonMedal,
  multiplayerMedalDescription,
  multiplayerMedalFrameClass,
  multiplayerMedalIcon,
  multiplayerMedalLabel,
  multiplayerMilestoneAwardLabels,
  multiplayerPassLevelMedal,
  multiplayerPassportSeasonMedal,
  multiplayerPatronFrameClass,
  multiplayerPatronFrameDescription,
  multiplayerPatronFrameLabel,
  multiplayerSeriesSeasonMedal,
  type MultiplayerMedalAward,
} from '../multiplayerMedals'
import { highestMilestoneAwards } from '../milestoneFrames'
import { multiplayerSeriesLabel, multiplayerSeriesText } from '../multiplayerSeries'
import { PlayerFrame } from './PlayerFrame'

interface PatronProps {
  isPatron: boolean
  displayName?: string | null
  equippedFrameKey?: string | null
  compact?: boolean
  busyId?: string | null
  onEquip?: (frameKey: string) => void
  onUpsell?: () => void
}

// The Patrono section stays visible for everyone. Non-patrons see it locked with one upsell call.
export function MultiplayerPatronFrameGallery({
  isPatron,
  displayName,
  equippedFrameKey,
  compact = false,
  busyId,
  onEquip,
  onUpsell,
}: PatronProps) {
  const previewName = displayName?.trim() || L('Seu jogador', 'Your player', 'Tu jugador')
  return (
    <div className={`multiplayer-medal-grid ${compact ? 'is-compact' : ''}`}>
      {MULTIPLAYER_PATRON_FRAMES.map((frame) => {
        const equipped = isPatron && equippedFrameKey === frame.key
        const classes = [
          'multiplayer-medal',
          multiplayerPatronFrameClass(frame.key),
          isPatron ? 'is-patron-tuned' : 'is-patron-locked',
          equipped ? 'is-equipped' : '',
        ].filter(Boolean).join(' ')
        return (
          <article key={frame.key} className={classes}>
            {/* Live preview: the same frame on the player's own name plate. */}
            <PlayerFrame
              className="patron-frame-preview"
              frameKey={frame.key}
              isPatron={isPatron}
            >
              <strong>{previewName}</strong>
            </PlayerFrame>
            <div className="multiplayer-medal-copy">
              <strong>{multiplayerPatronFrameLabel(frame.key)}</strong>
              {!compact && <p>{multiplayerPatronFrameDescription(frame.key)}</p>}
            </div>
            {equipped ? (
              <span className="multiplayer-medal-equipped">{L('moldura em uso', 'frame equipped', 'marco equipado')}</span>
            ) : isPatron && onEquip ? (
              <button
                type="button"
                className="btn mini ghost multiplayer-medal-equip"
                disabled={busyId !== null && busyId !== undefined}
                onClick={() => onEquip(frame.key)}
              >
                {busyId === frame.key
                  ? L('Equipando...', 'Equipping...', 'Equipando...')
                  : L('Usar moldura', 'Use frame', 'Usar marco')}
              </button>
            ) : !isPatron && onUpsell ? (
              <button type="button" className="btn mini ghost multiplayer-medal-equip" onClick={onUpsell}>
                {L('Virar Patrono', 'Become a Patron', 'Hacerse Patrono')}
              </button>
            ) : null}
          </article>
        )
      })}
    </div>
  )
}

interface Props {
  medals: MultiplayerMedalAward[]
  isMember: boolean
  compact?: boolean
  busyId?: string | null
  equippedPatronFrameKey?: string | null
  onEquip?: (medal: MultiplayerMedalAward) => void
  onEquipMember?: () => void
}

export function MultiplayerMedalGallery({
  medals: allMedals,
  isMember,
  compact = false,
  busyId,
  equippedPatronFrameKey,
  onEquip,
  onEquipMember,
}: Props) {
  const medals = highestMilestoneAwards(allMedals)
  if (medals.length === 0 && !isMember) {
    return <p className="multiplayer-medals-empty">{L('Nenhuma medalha ainda.', 'No medals yet.', 'Todavía no hay medallas.')}</p>
  }
  const patronFrameOn = !!equippedPatronFrameKey
  const memberFrameEquipped = isMember && !patronFrameOn && !medals.some((medal) => medal.equipped)
  return (
    <div className={`multiplayer-medal-grid ${compact ? 'is-compact' : ''}`}>
      {isMember && (
        <article className={`multiplayer-medal is-member-frame-option ${isMember ? 'is-member-tuned' : ''} ${memberFrameEquipped ? 'is-equipped' : ''}`}>
          <span className="multiplayer-medal-icon" aria-hidden="true">👑</span>
          <div className="multiplayer-medal-copy">
            <strong>{L('Moldura de membro', 'Member frame', 'Marco de miembro')}</strong>
            {!compact && <p>{L(
              'A moldura clássica de membro, com brilho e animação exclusivos.',
              'The classic member frame, with exclusive glow and animation.',
              'El marco clásico de miembro, con brillo y animación exclusivos.',
            )}</p>}
          </div>
          {memberFrameEquipped ? (
            <span className="multiplayer-medal-equipped">{L('moldura em uso', 'frame equipped', 'marco equipado')}</span>
          ) : onEquipMember ? (
            <button
              type="button"
              className="btn mini ghost multiplayer-medal-equip"
              disabled={busyId !== null && busyId !== undefined}
              onClick={onEquipMember}
            >
              {busyId === MULTIPLAYER_MEMBER_FRAME_KEY
                ? L('Equipando...', 'Equipping...', 'Equipando...')
                : L('Usar moldura', 'Use frame', 'Usar marco')}
            </button>
          ) : null}
        </article>
      )}
      {medals.map((medal) => {
        const arenaSeason = multiplayerArenaSeasonMedal(medal.medalKey)
        const arena = multiplayerArenaPlacementMedal(medal.medalKey)
        const passport = multiplayerPassportSeasonMedal(medal.medalKey)
        const passLevel = multiplayerPassLevelMedal(medal.medalKey)
        const division = multiplayerSeriesSeasonMedal(medal.medalKey)
        const milestone = multiplayerMilestoneAwardLabels(medal)
        return (
          <article
            key={medal.id}
            className={`multiplayer-medal ${multiplayerMedalFrameClass(medal.medalKey)} ${medal.equipped ? 'is-equipped' : ''} ${isMember ? 'is-member-tuned' : ''}`}
          >
            <span className="multiplayer-medal-icon" aria-hidden="true">{multiplayerMedalIcon(medal.medalKey)}</span>
            <div className="multiplayer-medal-copy">
              <strong>{milestone?.category ?? multiplayerMedalLabel(medal.medalKey)}</strong>
              {!compact && <p>{multiplayerMedalDescription(medal.medalKey)}</p>}
              {milestone ? <small>{milestone.tier}</small> : division ? (
                <small>{multiplayerSeriesText(
                  `{serie} · Temporada ${division.seasonNumber} · ${medal.finalRank ?? '—'}º`,
                  `{serie} · Season ${division.seasonNumber} · #${medal.finalRank ?? '—'}`,
                  `{serie} · Temporada ${division.seasonNumber} · ${medal.finalRank ?? '—'}º`,
                  { serie: multiplayerSeriesLabel(division.series) },
                )}</small>
              ) : arenaSeason ? (
                <small>{L(
                  `Somatório da Arena · Temporada ${arenaSeason.seasonNumber} · #${medal.finalRank ?? '—'}`,
                  `Arena total · Season ${arenaSeason.seasonNumber} · #${medal.finalRank ?? '—'}`,
                  `Total de la Arena · Temporada ${arenaSeason.seasonNumber} · #${medal.finalRank ?? '—'}`,
                )}</small>
              ) : arena ? (
                <small>{L(
                  `Arena #${arena.arenaNumber} · ${arena.finalRank}º lugar`,
                  `Arena #${arena.arenaNumber} · place #${arena.finalRank}`,
                  `Arena #${arena.arenaNumber} · puesto ${arena.finalRank}`,
                )}</small>
              ) : passport ? (
                <small>{L(
                  `Temporada ${passport.seasonNumber} · #${medal.finalRank ?? '—'}`,
                  `Season ${passport.seasonNumber} · #${medal.finalRank ?? '—'}`,
                  `Temporada ${passport.seasonNumber} · #${medal.finalRank ?? '—'}`,
                )}</small>
              ) : passLevel ? (
                // A Passport miles frame has no rank: the line gives the season and the level of the mark.
                <small>{L(
                  `Temporada ${passLevel.seasonNumber} · nível ${passLevel.level}`,
                  `Season ${passLevel.seasonNumber} · level ${passLevel.level}`,
                  `Temporada ${passLevel.seasonNumber} · nivel ${passLevel.level}`,
                )}</small>
              ) : medal.finalRank != null ? <small>#{medal.finalRank}</small> : null}
            </div>
            {medal.equipped ? (
              <span className="multiplayer-medal-equipped">{patronFrameOn
                ? L('medalha em exibição', 'medal on display', 'medalla en exhibición')
                : L('moldura em uso', 'frame equipped', 'marco equipado')}</span>
            ) : onEquip ? (
              <button
                type="button"
                className="btn mini ghost multiplayer-medal-equip"
                disabled={busyId !== null && busyId !== undefined}
                onClick={() => onEquip(medal)}
              >
                {busyId === medal.id
                  ? L('Equipando...', 'Equipping...', 'Equipando...')
                  : patronFrameOn
                    ? L('Exibir medalha', 'Display medal', 'Exhibir medalla')
                    : L('Usar moldura', 'Use frame', 'Usar marco')}
              </button>
            ) : null}
          </article>
        )
      })}
    </div>
  )
}
