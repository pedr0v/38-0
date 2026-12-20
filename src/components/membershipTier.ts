// One badge for both paid tiers. Patrono wins over Membro, because every Patrono is also a member.
export type MembershipTier = 'none' | 'member' | 'patron'

export function membershipTier(row: {
  is_member?: boolean | null
  is_patron?: boolean | null
}): MembershipTier {
  if (row.is_patron === true) return 'patron'
  return row.is_member === true ? 'member' : 'none'
}
