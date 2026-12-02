import { L } from './i18n'

// The name of the Weekend League for a text outside the multiplayer screens, such as the perk lists
// (src/membershipPerks.ts). A plain module: `multiplayerCompetitionLabel('weekend')` gives the same
// name, but src/multiplayer.ts is part of the engine bundle and far too large to load for one name.
// tests/membership-perks.test.ts keeps the two equal.
export function weekendLeagueName(): string {
  return L('Liga do Fim de Semana', 'Weekend League', 'Liga del Fin de Semana')
}
