import type { ReactNode } from 'react'
import { L } from '../i18n'
import {
  MULTIPLAYER_MEMBER_FRAME_KEY,
  isMultiplayerPatronFrameKey,
  multiplayerFrameClass,
  multiplayerFrameIcon,
  multiplayerFrameLabel,
  multiplayerMedalIcon,
  multiplayerMedalLabel,
  type MultiplayerFrameKey,
  type MultiplayerMedalKey,
} from '../multiplayerMedals'

// One place builds the equipped-frame class string. Seats, sheets and profile avatars share it.
export interface PlayerFrameTuning {
  isMember?: boolean | null
  isPatron?: boolean | null
}

// A patron frame key reaches the client only after the server resolved the account as a patron.
// So the key alone turns the patron motion on. Many rows (old snapshots) omit is_patron.
// A patron who wears a medal or the member frame gets the member motion, because every
// patron is also a member and the medal CSS animates only under is-member-tuned.
export function playerFrameTuneClass(
  frameKey: MultiplayerFrameKey | null,
  tuning: PlayerFrameTuning,
): string {
  if (!frameKey) return ''
  if (isMultiplayerPatronFrameKey(frameKey)) return 'is-patron-tuned'
  return tuning.isMember === true || tuning.isPatron === true ? 'is-member-tuned' : ''
}

export function playerFrameClasses(
  frameKey: MultiplayerFrameKey | null,
  tuning: PlayerFrameTuning = {},
): string {
  if (!frameKey) return ''
  return `has-equipped-frame ${multiplayerFrameClass(frameKey)} ${playerFrameTuneClass(frameKey, tuning)}`
}

// A patron combines any frame with any displayed medal. A medal frame already is its medal,
// so the extra seal appears only beside a patron frame.
export function playerFrameMedalKey(
  frameKey: MultiplayerFrameKey | null | undefined,
  medalKey: string | null | undefined,
): MultiplayerMedalKey | null {
  if (!frameKey || !isMultiplayerPatronFrameKey(frameKey)) return null
  const key = medalKey?.trim()
  if (!key || key === frameKey || key === MULTIPLAYER_MEMBER_FRAME_KEY || isMultiplayerPatronFrameKey(key)) return null
  return key
}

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
