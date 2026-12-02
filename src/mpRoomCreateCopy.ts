// The words of a custom room asked from mp-api that did not end in a room (src/mpRoomCreateFlow.ts):
// what the player sees with `blocked` and with a request on record (`pending`).
import { L } from './i18n'
import { multiplayerErrorMessage } from './multiplayer'
import type { MpRoomCreateBlock } from './mpRoomCreateFlow'

// Nothing was sent: why, in words, and that a new try may pass.
export function mpRoomCreateBlockedMessage(error: MpRoomCreateBlock): string {
  switch (error) {
    case 'storage-failed':
      return L(
        'Não deu para guardar o pedido da sala neste aparelho, então nada foi enviado. Tente de novo.',
        'This device could not save the room request, so nothing was sent. Try again.',
        'Este dispositivo no pudo guardar el pedido de la sala, así que no se envió nada. Inténtalo de nuevo.',
      )
    case 'storage-lock-failed':
      return L(
        'Outra aba do jogo está criando uma sala agora. Espere um pouco e tente de novo.',
        'Another tab of the game is creating a room right now. Wait a moment and try again.',
        'Otra pestaña del juego está creando una sala ahora. Espera un poco e inténtalo de nuevo.',
      )
    case 'session-timeout':
      return L(
        'Sua conta demorou para responder e nada foi enviado. Tente de novo.',
        'Your account took too long to respond and nothing was sent. Try again.',
        'Tu cuenta tardó en responder y no se envió nada. Inténtalo de nuevo.',
      )
    case 'account-changed':
      return L(
        'A conta mudou enquanto a sala era criada. Nada foi enviado por esta conta.',
        'The account changed while the room was being created. Nothing was sent by this account.',
        'La cuenta cambió mientras se creaba la sala. No se envió nada con esta cuenta.',
      )
  }
}

export function mpRoomCreatePendingTitle(): string {
  return L('Sua sala pode já ter sido criada', 'Your room may already exist', 'Tu sala puede que ya exista')
}

// A request on record: the room it asked for may exist. `error`: why the last try did not end it.
export function mpRoomCreatePendingMessage(error: string | null): string {
  const base = L(
    'O servidor não confirmou a criação. Tente de novo para abrir a mesma sala, ou desista dela para criar outra.',
    'The server did not confirm it. Try again to open the same room, or give it up to create another one.',
    'El servidor no confirmó la creación. Inténtalo de nuevo para abrir la misma sala, o desiste de ella para crear otra.',
  )
  if (!error) return base
  // A refusal of the room itself (member-required, create-limit-active...) says what it is.
  const known = ['member-required', 'patron-required', 'create-limit-active', 'competition-not-live', 'room-request-mismatch']
  return known.includes(error) ? `${multiplayerErrorMessage(new Error(error))} ${base}` : base
}

export function mpRoomCreateGiveUpFailedMessage(): string {
  return L(
    'Não deu para desistir do pedido agora. Tente de novo.',
    'Could not give up the request right now. Try again.',
    'No se pudo desistir del pedido ahora. Inténtalo de nuevo.',
  )
}
