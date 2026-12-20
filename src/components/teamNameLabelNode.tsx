import type { ReactNode } from 'react'
import { MembershipBadge } from './MembershipBadge'
import { membershipBadgeTier } from './membershipBadgeTier'

// Fixture rows that only carry a member id set pass isPatron as undefined: the set has no tier.
export function teamNameLabel(name: ReactNode, isMember?: boolean, isAdmin?: boolean, isPatron?: boolean): ReactNode {
  return (
    <span className={`team-name-label ${isMember ? 'is-member' : ''} ${isPatron ? 'is-patron' : ''} ${isAdmin ? 'is-admin' : ''}`}>
      <span className="team-name-copy">{name}</span>
      {isMember && <span className="member-flourish" aria-hidden="true">✦</span>}
      <MembershipBadge tier={membershipBadgeTier({ is_member: isMember, is_patron: isPatron })} />
      {isAdmin && <span className="admin-badge">ADMIN</span>}
    </span>
  )
}
