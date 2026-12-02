// The question before a moderation name reset (migration 0234), shared by the player sheet of a
// room and the admin dashboard. A reset cannot be undone by the one who did it.
import type { ConfirmRequest } from './confirm'
import { L } from './i18n'

export type NameResetKind = 'display_name' | 'club_name'

export function resetNameQuestion(kind: NameResetKind, displayName: string): ConfirmRequest {
  if (kind === 'club_name') {
    return {
      title: L(
        `Resetar o nome do clube de ${displayName}?`,
        `Reset the club name of ${displayName}?`,
        `¿Restablecer el nombre del club de ${displayName}?`,
      ),
      text: L(
        'O nome do clube, a sigla e o nome do estádio ficam vazios.',
        'The club name, the initials and the stadium name become empty.',
        'El nombre del club, la sigla y el nombre del estadio quedan vacíos.',
      ),
      confirmLabel: L('Resetar', 'Reset', 'Restablecer'),
      danger: true,
      surface: 'moderation_reset_club_name',
    }
  }
  return {
    title: L(
      `Resetar o nome de ${displayName}?`,
      `Reset the name of ${displayName}?`,
      `¿Restablecer el nombre de ${displayName}?`,
    ),
    text: L(
      'O nome volta para um padrão neutro (Jogador…).',
      'The name goes back to a neutral default (Jogador…).',
      'El nombre vuelve a uno neutro (Jogador…).',
    ),
    confirmLabel: L('Resetar', 'Reset', 'Restablecer'),
    danger: true,
    surface: 'moderation_reset_name',
  }
}
