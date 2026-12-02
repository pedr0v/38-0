import { L } from '../i18n'

// One badge for both paid tiers. Patrono wins over Membro, because every Patrono is also a member.
export type MembershipTier = 'none' | 'member' | 'patron'

export function membershipTier(row: {
  is_member?: boolean | null
  is_patron?: boolean | null
}): MembershipTier {
  if (row.is_patron === true) return 'patron'
  return row.is_member === true ? 'member' : 'none'
}

interface Props {
  tier: MembershipTier
  className?: string
  crown?: boolean // Some lists prefix the badge with a crown glyph.
  label?: string // Screens with their own wording (admin tables) pass it here.
}

export function MembershipBadge({ tier, className, crown = false, label }: Props) {
  if (tier === 'none') return null
  const patron = tier === 'patron'
  const text = label ?? (patron
    ? L('PATRONO', 'PATRON', 'PATRONO')
    : L('membro', 'member', 'miembro'))
  const classes = ['member-badge']
  if (patron) classes.push('is-patron', 'patron-badge')
  if (className) classes.push(className)
  return (
    <span className={classes.join(' ')}>
      {crown ? `${patron ? '💠' : '👑'} ` : ''}{text}
    </span>
  )
}
