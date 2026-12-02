import { isValidUserKey } from './friends'
import { L } from './i18n'
import { membershipTierLabel } from './membershipTiers'
import type { MultiplayerChatMessage, MultiplayerPlayer, MultiplayerSnapshot } from './multiplayer'
import type { MultiplayerTimelineEvent } from './multiplayerGifts'

// The room chat shows room events as system lines between player messages. This module turns
// one event into one line. The screen owns when an event appears; this module owns the words.

// The account that wrote a message, in the format of MultiplayerPlayer.user_key (list_chat and
// send_chat, migration 0237). The seat row `player_id` goes to the next player once its owner leaves
// the lobby, so it does not say who wrote. Null: the server does not know (a message older than the
// stored author). Absent: the answer of an older function, and the chat reads the author from the
// seat, as before. (Kept out of src/multiplayer.ts, which is an input of the engine fingerprint.)
export type ChatMessageAuthor = { author_user_key?: string | null }

/** A chat line: a player message or a system line made from a room event. */
export type ChatTimelineMessage = MultiplayerChatMessage & ChatMessageAuthor & {
  system?: boolean
  systemKind?: MultiplayerTimelineEvent['kind']
}

function roomEventText(event: MultiplayerTimelineEvent): string {
  if (event.kind === 'gift') {
    const tier = membershipTierLabel(event.giftTier)
    const recipient = event.recipientName
    return L(
      `${event.playerName} presenteou ${recipient} com ${tier}`,
      `${event.playerName} gifted ${tier} to ${recipient}`,
      `${event.playerName} regaló ${tier} a ${recipient}`,
    )
  }
  if (event.kind === 'eliminated') {
    return L(
      `${event.playerName} foi eliminado do torneio`,
      `${event.playerName} was eliminated from the tournament`,
      `${event.playerName} fue eliminado del torneo`,
    )
  }
  if (event.kind === 'returned') {
    return L(
      `${event.playerName} voltou à partida`,
      `${event.playerName} is back in the match`,
      `${event.playerName} volvió a la partida`,
    )
  }
  return L(
    `${event.playerName} desconectou da partida`,
    `${event.playerName} disconnected from the match`,
    `${event.playerName} se desconectó de la partida`,
  )
}

function roomSystemSenderLabel(kind: MultiplayerTimelineEvent['kind']): string {
  if (kind === 'gift') return L('🎁 Presente', '🎁 Gift', '🎁 Regalo')
  return L('Aviso da sala', 'Room notice', 'Aviso de sala')
}

export function roomEventChatMessage(roomId: string, event: MultiplayerTimelineEvent): ChatTimelineMessage {
  return {
    id: `system-${event.id}`,
    room_id: roomId,
    player_id: `system:${event.playerId}`,
    display_name: roomSystemSenderLabel(event.kind),
    body: roomEventText(event),
    created_at: event.createdAt,
    system: true,
    systemKind: event.kind,
  }
}

/** Who wrote a chat line, as the room knows it now. */
export interface ChatLineAuthor {
  /** The seat the author holds in the room now, or null when the author holds none. */
  seat: MultiplayerPlayer | null
  /** The account of the author, for the profile link and the mute. Null when it is not known. */
  userKey: string | null
  /** False for the answer of a function older than the stored author: the seat is then the seat of the line. */
  known: boolean
}

/**
 * The author of a chat line.
 *
 * A seat row of the lobby goes to the next player once its owner leaves
 * (claim_multiplayer_room_seat reuses the row), so `player_id` names whoever holds the row now.
 * The message carries the account that wrote it, and the author's seat is the seat of that
 * account: the name, the badge, the profile and the actions of a line follow its author.
 */
export function chatLineAuthor(
  players: readonly MultiplayerPlayer[],
  message: Pick<MultiplayerChatMessage, 'player_id'> & ChatMessageAuthor,
): ChatLineAuthor {
  const key = message.author_user_key
  if (key === undefined) {
    const seat = players.find((player) => player.id === message.player_id) ?? null
    return { seat, userKey: seat && !seat.is_cpu && isValidUserKey(seat.user_key) ? seat.user_key : null, known: false }
  }
  if (!isValidUserKey(key)) return { seat: null, userKey: null, known: true }
  // A CPU seat writes nothing. An account that left a seat and took another has two rows.
  const seats = players.filter((player) => !player.is_cpu && player.user_key === key)
  const seat = seats.find((player) => player.id === message.player_id)
    ?? seats.find((player) => player.draft_status !== 'left')
    ?? seats[0]
    ?? null
  return { seat, userKey: key, known: true }
}

/** A room event with the account that held its seat when it was made (null: none, or a gift). */
export type ChatNoticeEvent = MultiplayerTimelineEvent & { userKey?: string | null }

/**
 * The event with the account of its seat, read from the first snapshot that has the seat (the
 * snapshot the event was made from, then the one before it). A gift names no seat.
 */
export function chatNoticeEvent<T extends MultiplayerTimelineEvent>(
  event: T,
  ...snapshots: (Pick<MultiplayerSnapshot, 'players'> | null)[]
): T & { userKey?: string | null } {
  if (event.kind === 'gift') return event
  for (const snapshot of snapshots) {
    const seat = snapshot?.players.find((player) => player.id === event.playerId)
    if (seat) return { ...event, userKey: seat.user_key ?? null }
  }
  return { ...event, userKey: null }
}

/**
 * The name a room notice shows. A notice was written with the name its seat had then: it takes
 * the name the seat has now while the same account holds it, so a name reset shows on a notice the
 * chat already has. A gift notice names no seat (its names are the ones the server stored).
 *
 * `seatsKeepAccount`: a Durable Object room, where a seat row never goes to another account
 * (mpCore/room.ts gives a new account a new row). A seat with no account is then still the seat of
 * the notice: one its player gave up, which keeps its name, or the seat of a deleted account,
 * which the room renamed. The notice takes the seat's name, so the name of a deleted account does
 * not stay on a page that already shows the notice. In a legacy room a seat row of the lobby goes
 * to the next player, and the notice keeps the name it was written with.
 */
export function chatNoticeName(
  players: readonly MultiplayerPlayer[],
  event: Pick<ChatNoticeEvent, 'playerId' | 'playerName' | 'userKey'>,
  seatsKeepAccount = false,
): string {
  const seat = players.find((player) => player.id === event.playerId)
  if (!seat) return event.playerName
  if (seatsKeepAccount && seat.user_key == null) return seat.display_name
  if (seat.is_cpu || !isValidUserKey(event.userKey) || seat.user_key !== event.userKey) return event.playerName
  return seat.display_name
}

/**
 * The author of a chat line who holds no seat in the room now, in the shape the player sheet
 * takes: the name and the badge the message stored, and no seat to act on.
 */
export function chatAuthorWithoutSeat(
  message: Pick<MultiplayerChatMessage, 'id' | 'room_id' | 'display_name' | 'is_member' | 'created_at'>,
  userKey: string | null,
): MultiplayerPlayer {
  return {
    id: `chat-author:${message.id}`,
    room_id: message.room_id,
    user_key: userKey,
    slot_number: 0,
    display_name: message.display_name,
    is_cpu: false,
    is_member: message.is_member === true,
    draft_status: 'left',
    picks_count: 0,
    average: null,
    xi: null,
    confirmed_at: null,
    joined_at: message.created_at,
    last_seen_at: message.created_at,
  }
}
