import type { ClubIdentity } from './clubIdentity'
import { L } from './i18n'

// The names of the player titles. A plain module, so the perk lists (src/membershipPerks.ts) name a
// title without loading the club components and their CSS.
export function clubTitle(title: ClubIdentity['title']): string {
  const labels = {
    coach: ['Técnico','Coach','Técnico'], unbeaten: ['Invicto','Unbeaten','Invicto'], draft_king: ['Rei do Draft','Draft King','Rey del Draft'],
    professor: ['Professor','Professor','Profesor'], defensive: ['Retranqueiro','Defensive','Defensivo'], attacking: ['Ofensivo','Attacking','Ofensivo'],
    legend: ['Lenda','Legend','Leyenda'], founder: ['Fundador','Founder','Fundador'], passport_master: ['Mestre do Passaporte','Passport Master','Maestro del Pasaporte'],
  } as const
  const label = labels[title]
  return L(label[0], label[1], label[2])
}
