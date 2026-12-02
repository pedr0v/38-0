// Labels of the Weekend League rotation draw (src/weekendRotation.ts), in pt/en/es. The lobby, the
// Weekend card and the room show them before the room starts, e.g. "Draft clássico · Só seleções ·
// Mata-mata 16". The draw itself lives in the import-free src/weekendRotation.ts, which the edge
// function shares.
import { L } from './i18n'
import type { WeekendDraftKind, WeekendFormat, WeekendPoolKind, WeekendRotation } from './weekendRotation'

export function weekendDraftKindLabel(kind: WeekendDraftKind): string {
  return kind === 'live'
    ? L('Draft ao vivo', 'Live draft', 'Draft en vivo')
    : L('Draft clássico', 'Classic draft', 'Draft clásico')
}

export function weekendPoolLabel(pool: WeekendPoolKind): string {
  if (pool === 'clubs') return L('Só clubes', 'Clubs only', 'Solo clubes')
  if (pool === 'nations') return L('Só seleções', 'National teams only', 'Solo selecciones')
  return L('Pool inteira', 'Full pool', 'Pool completo')
}

export function weekendFormatLabel(format: WeekendFormat): string {
  switch (format) {
    case 'knockout16': return L('Mata-mata 16', 'Knockout 16', 'Eliminatoria 16')
    case 'league16': return L('Pontos corridos', 'League', 'Liga todos contra todos')
    case 'groups16': return L('4 grupos de 4', '4 groups of 4', '4 grupos de 4')
    case 'champions16': return L('Champions 16', 'Champions 16', 'Champions 16')
  }
}

export function weekendRotationLabel(rotation: WeekendRotation | null | undefined): string | null {
  if (!rotation) return null
  return [weekendDraftKindLabel(rotation.draftKind), weekendPoolLabel(rotation.pool), weekendFormatLabel(rotation.format)].join(' · ')
}

// How the format plays, for the room screen and the Weekend card.
export function weekendFormatRules(format: WeekendFormat): string {
  switch (format) {
    case 'knockout16':
      return L('Oitavas, quartas, semi e final em jogo único. Empate vai direto aos pênaltis.', 'Round of 16, quarter-finals, semi-finals and final, one match each. A draw goes straight to penalties.', 'Octavos, cuartos, semifinal y final a partido único. El empate va directo a penales.')
    case 'league16':
      return L('Turno único: 15 rodadas, todos contra todos. Campeão por pontos; desempate por saldo de gols e gols marcados.', 'One round robin: 15 rounds, everyone plays everyone once. Champion on points; tiebreakers are goal difference and goals scored.', 'Una vuelta: 15 jornadas, todos contra todos. Campeón por puntos; desempate por diferencia de goles y goles a favor.')
    case 'groups16':
      return L('4 grupos de 4 em turno único. Os 2 primeiros vão às quartas; depois semi e final, tudo em jogo único. Empate no mata-mata vai direto aos pênaltis.', '4 groups of 4, one round robin. The top 2 reach the quarter-finals; then semi-finals and final, one match each. A knockout draw goes straight to penalties.', '4 grupos de 4 a una vuelta. Los 2 primeros van a cuartos; luego semifinal y final, todo a partido único. El empate en la eliminatoria va directo a penales.')
    case 'champions16':
      return L('Fase de liga: 6 jogos contra adversários sorteados, tabela única. 1º ao 4º vão às quartas; 5º ao 12º jogam o play-off (5×12, 6×11, 7×10, 8×9); 13º ao 16º saem. Tudo em jogo único; empate no mata-mata vai direto aos pênaltis.', 'League phase: 6 matches against drawn opponents, one table. 1st to 4th reach the quarter-finals; 5th to 12th play the play-off (5v12, 6v11, 7v10, 8v9); 13th to 16th are out. One match each; a knockout draw goes straight to penalties.', 'Fase de liga: 6 partidos contra rivales sorteados, tabla única. Del 1º al 4º van a cuartos; del 5º al 12º juegan el play-off (5×12, 6×11, 7×10, 8×9); del 13º al 16º quedan fuera. Todo a partido único; el empate en la eliminatoria va directo a penales.')
  }
}

// The announcement of the rotation: the Weekend card, its rules and the edition notice. Without the
// live draft (WEEKEND_LIVE_DRAFT=0) the draw has only the classic drafts, so the text drops it.
export function weekendRotationNews(liveDraft: boolean): string {
  return liveDraft
    ? L('NOVIDADE: cada sala sorteia o modo. Draft clássico (pool inteira, só clubes ou só seleções) ou draft ao vivo, e o formato: mata-mata de 16, pontos corridos, 4 grupos de 4 ou Champions de 16. Jogo único em tudo.', 'NEW: every room draws its mode. Classic draft (full pool, clubs only or national teams only) or live draft, and the format: 16-team knockout, league, 4 groups of 4 or Champions 16. Single matches all the way.', 'NOVEDAD: cada sala sortea el modo. Draft clásico (pool completo, solo clubes o solo selecciones) o draft en vivo, y el formato: eliminatoria de 16, liga todos contra todos, 4 grupos de 4 o Champions de 16. Partido único en todo.')
    : L('NOVIDADE: cada sala sorteia o modo. Draft clássico com a pool inteira, só clubes ou só seleções, e o formato: mata-mata de 16, pontos corridos, 4 grupos de 4 ou Champions de 16. Jogo único em tudo.', 'NEW: every room draws its mode. Classic draft with the full pool, clubs only or national teams only, and the format: 16-team knockout, league, 4 groups of 4 or Champions 16. Single matches all the way.', 'NOVEDAD: cada sala sortea el modo. Draft clásico con el pool completo, solo clubes o solo selecciones, y el formato: eliminatoria de 16, liga todos contra todos, 4 grupos de 4 o Champions de 16. Partido único en todo.')
}
