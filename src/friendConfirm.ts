// The questions before a friendship is dropped, asked on the player's page and on the player sheet
// of a room (src/confirm.ts shows them: the browser's confirm() on the site, a sheet in the app shell).

import type { ConfirmRequest } from './confirm'
import { L } from './i18n'

/** Before a friendship and its conversation are removed. `surface` is the screen that asks. */
export function removeFriendQuestion(surface: string): ConfirmRequest {
  return {
    title: L('Remover esta amizade e a conversa?', 'Remove this friendship and conversation?', '¿Eliminar esta amistad y la conversación?'),
    confirmLabel: L('Remover amizade', 'Remove friend', 'Eliminar amistad'),
    danger: true,
    surface,
  }
}

/** Before a player is blocked, which also removes the friendship and the conversation. */
export function blockPlayerQuestion(surface: string): ConfirmRequest {
  return {
    title: L('Bloquear este jogador?', 'Block this player?', '¿Bloquear a este jugador?'),
    text: L('A amizade e a conversa serão removidas.', 'The friendship and conversation will be removed.', 'La amistad y la conversación serán eliminadas.'),
    confirmLabel: L('Bloquear', 'Block', 'Bloquear'),
    danger: true,
    surface,
  }
}
