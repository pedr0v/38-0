import type { ClubIdentity } from './clubIdentity'
import { L } from './i18n'

// The names of the room entrances and of their section. A plain module, like clubTitle.ts: the
// profile customizer prints them and the Patrono perk list (src/membershipPerks.ts) names them,
// without loading the club components and their CSS. Only the type comes from clubIdentity.ts, so
// the perk lists, which load with the first screen, pull nothing else in.

function names(): Record<ClubIdentity['entrance'], string> {
  // Written in the order of CLUB_ENTRANCES; tests/club-entrance.test.tsx keeps the two in step.
  return {
    none: L('Nenhuma', 'None', 'Ninguna'),
    whistle: L('Apito', 'Whistle', 'Silbato'),
    flare: L('Sinalizador', 'Flare', 'Bengala'),
    banner: L('Bandeirão', 'Banner', 'Bandera'),
    fireworks: L('Fogos', 'Fireworks', 'Fuegos'),
    confetti: L('Papel picado', 'Confetti', 'Papelitos'),
    tifo: L('Mosaico', 'Tifo', 'Mosaico'),
    drums: L('Bateria', 'Drums', 'Bombos'),
    floodlights: L('Refletores', 'Floodlights', 'Reflectores'),
  }
}

/** The name of one entrance. */
export function entranceLabel(entrance: ClubIdentity['entrance']): string {
  return names()[entrance]
}

/** The name of each entrance, in the order of CLUB_ENTRANCES: "none" comes first. */
export function entranceLabels(): string[] {
  return Object.values(names())
}

/** The name of the entrance section of the customizer, and of the perk in the lists. */
export function entranceSectionLabel(): string {
  return L('Entrada na sala', 'Room entrance', 'Entrada a la sala')
}
