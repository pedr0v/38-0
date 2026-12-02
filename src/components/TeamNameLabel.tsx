import type { ReactNode } from 'react'
import { MembershipBadge, membershipTier } from './MembershipBadge'

// Fixture rows that only carry a member id set pass isPatron as undefined: the set has no tier.
export function teamNameLabel(name: ReactNode, isMember?: boolean, isAdmin?: boolean, isPatron?: boolean): ReactNode {
  return (
    <span className={`team-name-label ${isMember ? 'is-member' : ''} ${isPatron ? 'is-patron' : ''} ${isAdmin ? 'is-admin' : ''}`}>
      <span className="team-name-copy">{name}</span>
      {isMember && <span className="member-flourish" aria-hidden="true">✦</span>}
      <MembershipBadge tier={membershipTier({ is_member: isMember, is_patron: isPatron })} />
      {isAdmin && <span className="admin-badge">ADMIN</span>}
    </span>
  )
}


export function ChatAuthorLabel({ message, player, children }: {
  message: { is_member?: boolean; is_admin?: boolean }
  player?: { is_member?: boolean; is_admin?: boolean; is_patron?: boolean }
  children: ReactNode
}) {
  return teamNameLabel(children, player?.is_member ?? message.is_member,
    player?.is_admin ?? message.is_admin, player?.is_patron)
}
