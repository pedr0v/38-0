// One badge for both paid tiers. Patrono wins over Membro, because every Patrono is also a member.
// Not the plan tier of src/membershipTiers.ts: a badge also has 'none', for a row without one.
export type MembershipBadgeTier = 'none' | 'member' | 'patron'

export function membershipBadgeTier(row: {
  is_member?: boolean | null
  is_patron?: boolean | null
}): MembershipBadgeTier {
  if (row.is_patron === true) return 'patron'
  return row.is_member === true ? 'member' : 'none'
}
