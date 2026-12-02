// "Jogar agora": the code of the next lobby of the queue, so that entrants who open a lobby at the
// same moment open the same one.
//
// A lobby is opened after a read (no open lobby takes the entrant) and an insert, with no lock in
// between: two entrants that read an empty queue at the same instant used to insert one lobby each,
// and the queue split. Now the next lobby has the code that follows from the newest room of the
// queue (multiplayer-room enterQuickRoom). Entrants that read the same queue insert the same code,
// the unique code of multiplayer_rooms (0014) lets exactly one of them in, and the others take a
// seat in that lobby. The guarantee is the database's own unique index: no migration, no lock
// table, no second queue.
//
// The code is a keyed digest (HMAC-SHA-256) of the code before it. The key is a secret only the
// server holds, so the code of a lobby, which anyone in the lobby list sees, tells nobody the code
// of the next one: a queue code is as unguessable as a random one.
//
// Server only: the router imports this module; the client never needs it.
import { MULTIPLAYER_ROOM_CODE_ALPHABET } from './multiplayerRoomCreate.ts'

// Changing it starts a new chain (codes differ from the old ones): harmless, the chain only
// coordinates the inserts of one moment.
const QUICK_PLAY_LOBBY_CODE_CONTEXT = '38nil:quick-play-lobby:v1'

/**
 * Codes after the newest room of the queue an entrant looks at before it gives up on the chain and
 * opens a lobby with a random code. Each step past the first is a lobby another entrant opened in
 * the same moment that took nobody more (full, started): a handful already means a burst.
 */
export const QUICK_PLAY_LOBBY_CHAIN_STEPS = 6

/**
 * The code of the lobby that follows `previousCode` (the newest room of the queue; null when the
 * queue has no room). Same secret and same code before it, same code: 6 characters of the room code
 * alphabet, like a random code (its 32 letters divide 256, so every letter is as likely).
 */
export async function quickPlayLobbyCode(secret: string, previousCode: string | null): Promise<string> {
  const encoder = new TextEncoder()
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const digest = new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(`${QUICK_PLAY_LOBBY_CODE_CONTEXT}:${previousCode ?? ''}`)))
  let code = ''
  for (const byte of digest.subarray(0, 6)) code += MULTIPLAYER_ROOM_CODE_ALPHABET[byte % MULTIPLAYER_ROOM_CODE_ALPHABET.length]
  return code
}
