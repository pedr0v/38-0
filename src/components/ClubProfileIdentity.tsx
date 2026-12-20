import type { ClubIdentity } from '../clubIdentity'
import { visibleClubKit } from '../clubKit'
import { ClubCrest } from './ClubIdentity'
import { clubTitle } from '../clubTitle'
import { ClubKit } from './ClubKit'
import { PlayerFrame } from './PlayerFrame'
import './ClubProfileIdentity.css'

interface Props {
  identity: ClubIdentity
  displayName: string
  slug: string | null
  frameKey: string | null
  medalKey?: string | null
  isMember: boolean
  isPatron: boolean
  heading?: 'h1' | 'h2'
}

export function ClubProfileIdentity({ identity, displayName, slug, frameKey, medalKey, isMember, isPatron, heading: Heading = 'h2' }: Props) {
  const kit = visibleClubKit(identity, isPatron)
  return <div className="club-public-identity">
    <PlayerFrame frameKey={frameKey} medalKey={medalKey} isMember={isMember} isPatron={isPatron}>
      <ClubCrest identity={identity} name={displayName} />
    </PlayerFrame>
    {kit && <ClubKit kit={kit.kit} primary={kit.kitPrimary} secondary={kit.kitSecondary} size={56} className="club-public-kit" />}
    <div>
      <span className="club-player-title">{clubTitle(identity.title)}</span>
      <Heading>{identity.clubName || displayName}</Heading>
      <p>@{slug || displayName}</p>
    </div>
  </div>
}
