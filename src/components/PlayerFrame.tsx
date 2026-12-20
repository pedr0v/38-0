import type { ReactNode } from 'react'
import { L } from '../i18n'
import {
  multiplayerFrameIcon,
  multiplayerFrameLabel,
  multiplayerMedalIcon,
  multiplayerMedalLabel,
  type MultiplayerFrameKey,
  type MultiplayerMedalKey,
} from '../multiplayerMedals'
import { type PlayerFrameTuning, playerFrameClasses, playerFrameMedalKey } from './playerFrameClasses'

function medalSealLabel(medalKey: MultiplayerMedalKey): string {
  return `${L('Medalha em exibição', 'Medal on display', 'Medalla en exhibición')}: ${multiplayerMedalLabel(medalKey)}`
}

interface IconProps {
  frameKey: MultiplayerFrameKey
  variant?: 'profile' | 'seat'
  medalKey?: string | null
}

export function PlayerFrameIcon({ frameKey, variant = 'profile', medalKey }: IconProps) {
  const sealKey = playerFrameMedalKey(frameKey, medalKey)
  const seal = sealKey && (
    <span
      className={`player-frame-medal-seal is-${variant}`}
      role="img"
      aria-label={medalSealLabel(sealKey)}
      title={medalSealLabel(sealKey)}
    >
      {multiplayerMedalIcon(sealKey)}
    </span>
  )
  if (variant === 'seat') {
    return (
      <>
        <span
          className="player-seat-frame-icon"
          role="img"
          aria-label={multiplayerFrameLabel(frameKey)}
          title={multiplayerFrameLabel(frameKey)}
        >
          {multiplayerFrameIcon(frameKey)}
        </span>
        {seal}
      </>
    )
  }
  return (
    <>
      <span className="player-actions-frame-medal" aria-hidden="true">
        {multiplayerFrameIcon(frameKey)}
      </span>
      {seal}
    </>
  )
}

interface Props extends PlayerFrameTuning {
  frameKey: MultiplayerFrameKey | null
  medalKey?: string | null // The displayed medal. It shows only beside a patron frame.
  className?: string
  children?: ReactNode // Initials, avatar or name copy.
  // The seat icon is a labelled seal. The Ranking avatars and podium cards use it.
  iconVariant?: IconProps['variant']
}

export function PlayerFrame({ frameKey, medalKey, className, isMember, isPatron, children, iconVariant }: Props) {
  const hasSeal = playerFrameMedalKey(frameKey, medalKey) !== null
  const classes = `${className ?? ''} player-actions-profile-frame ${playerFrameClasses(frameKey, { isMember, isPatron })} ${hasSeal ? 'has-displayed-medal' : ''}`
  return (
    <div className={classes.replace(/\s+/g, ' ').trim()}>
      {frameKey && <PlayerFrameIcon frameKey={frameKey} medalKey={medalKey} variant={iconVariant} />}
      {children}
    </div>
  )
}
