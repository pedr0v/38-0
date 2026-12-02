// A chat line belongs to the account that wrote it. The seat row of the lobby goes to the next
// player once its owner leaves, so the message carries its author and the chat finds the author's
// seat through it.
import { describe, expect, it } from 'vitest'
import type { MultiplayerPlayer } from '../src/multiplayer'
import { chatAuthorWithoutSeat, chatLineAuthor, chatNoticeEvent, chatNoticeName } from '../src/multiplayerChatEvents'

const KEY_A = 'a'.repeat(64)
const KEY_B = 'b'.repeat(64)
const KEY_C = 'c'.repeat(64)

function seat(id: string, userKey: string | null, overrides: Partial<MultiplayerPlayer> = {}): MultiplayerPlayer {
  return {
    id,
    room_id: 'room-1',
    user_key: userKey,
    slot_number: 1,
    display_name: id,
    draft_status: 'drafting',
    picks_count: 0,
    average: null,
    xi: null,
    confirmed_at: null,
    joined_at: '2026-07-02T09:50:00.000Z',
    last_seen_at: '2026-07-02T10:00:00.000Z',
    ...overrides,
  }
}

describe('chatLineAuthor', () => {
  it('reads the author from the seat of the line when the answer names no author', () => {
    const players = [seat('p1', KEY_A), seat('p2', KEY_B)]
    expect(chatLineAuthor(players, { player_id: 'p2' })).toEqual({ seat: players[1], userKey: KEY_B, known: false })
    expect(chatLineAuthor(players, { player_id: 'gone' })).toEqual({ seat: null, userKey: null, known: false })
  })

  it('gives no account for a seat without a valid key or a CPU seat, when the answer names no author', () => {
    const players = [seat('p1', null), seat('p2', 'not-a-key'), seat('cpu', KEY_C, { is_cpu: true })]
    expect(chatLineAuthor(players, { player_id: 'p1' })).toEqual({ seat: players[0], userKey: null, known: false })
    expect(chatLineAuthor(players, { player_id: 'p2' })).toEqual({ seat: players[1], userKey: null, known: false })
    expect(chatLineAuthor(players, { player_id: 'cpu' })).toEqual({ seat: players[2], userKey: null, known: false })
  })

  it('finds the seat of the author when the account still holds the seat of the line', () => {
    const players = [seat('p1', KEY_A), seat('p2', KEY_B)]
    expect(chatLineAuthor(players, { player_id: 'p2', author_user_key: KEY_B }))
      .toEqual({ seat: players[1], userKey: KEY_B, known: true })
  })

  it('follows the author to another seat, and never takes whoever holds the seat of the line now', () => {
    // A wrote on the row p2, left, and came back on the row p3. B holds p2 now.
    const players = [seat('p1', KEY_C), seat('p2', KEY_B), seat('p3', KEY_A)]
    expect(chatLineAuthor(players, { player_id: 'p2', author_user_key: KEY_A }))
      .toEqual({ seat: players[2], userKey: KEY_A, known: true })
  })

  it('gives the account and no seat when the author holds no seat in the room', () => {
    const players = [seat('p1', KEY_C), seat('p2', KEY_B)]
    expect(chatLineAuthor(players, { player_id: 'p2', author_user_key: KEY_A }))
      .toEqual({ seat: null, userKey: KEY_A, known: true })
  })

  it('knows nobody for a message the server stored without an author, or with a key that is not one', () => {
    const players = [seat('p1', KEY_C), seat('p2', KEY_B), seat('p3', 'not-a-key')]
    expect(chatLineAuthor(players, { player_id: 'p2', author_user_key: null }))
      .toEqual({ seat: null, userKey: null, known: true })
    expect(chatLineAuthor(players, { player_id: 'p3', author_user_key: 'not-a-key' }))
      .toEqual({ seat: null, userKey: null, known: true })
    expect(chatLineAuthor(players, { player_id: 'p2', author_user_key: '' }))
      .toEqual({ seat: null, userKey: null, known: true })
  })

  it('never matches a CPU seat to an author', () => {
    const players = [seat('p2', KEY_A, { is_cpu: true })]
    expect(chatLineAuthor(players, { player_id: 'p2', author_user_key: KEY_A }))
      .toEqual({ seat: null, userKey: KEY_A, known: true })
  })

  it('picks among the seats of one account: the seat of the line, then one still in the room, then any', () => {
    const left = seat('p2', KEY_A, { draft_status: 'left' })
    const joined = seat('p3', KEY_A)
    const other = seat('p4', KEY_A)
    // The seat of the line wins, even when the account left it.
    expect(chatLineAuthor([joined, left], { player_id: 'p2', author_user_key: KEY_A }).seat).toBe(left)
    expect(chatLineAuthor([joined, other], { player_id: 'p4', author_user_key: KEY_A }).seat).toBe(other)
    // Another row holds the line now: the seat the account is in.
    expect(chatLineAuthor([left, joined], { player_id: 'p9', author_user_key: KEY_A }).seat).toBe(joined)
    // Only a seat the account left remains.
    expect(chatLineAuthor([left], { player_id: 'p9', author_user_key: KEY_A }).seat).toBe(left)
  })
})

describe('chatNoticeName', () => {
  const event = { playerId: 'p2', playerName: 'Rival', userKey: KEY_B }

  it('takes the name the seat has now while the same account holds it', () => {
    expect(chatNoticeName([seat('p2', KEY_B, { display_name: 'JogadorAB12' })], event)).toBe('JogadorAB12')
  })

  it('keeps the stored name when the seat went to another account, became a CPU or is gone', () => {
    expect(chatNoticeName([seat('p2', KEY_C, { display_name: 'Novato' })], event)).toBe('Rival')
    expect(chatNoticeName([seat('p2', KEY_B, { display_name: 'Germany 1990', is_cpu: true })], event)).toBe('Rival')
    expect(chatNoticeName([seat('p3', KEY_B, { display_name: 'JogadorAB12' })], event)).toBe('Rival')
    expect(chatNoticeName([], event)).toBe('Rival')
  })

  it('keeps the stored name of an event that names no account', () => {
    const players = [seat('p2', null, { display_name: 'JogadorAB12' })]
    expect(chatNoticeName(players, { playerId: 'p2', playerName: 'Rival', userKey: null })).toBe('Rival')
    // A gift notice carries no key: its names are the ones the server stored.
    expect(chatNoticeName(players, { playerId: 'p2', playerName: 'Rival' })).toBe('Rival')
    expect(chatNoticeName([seat('p2', 'not-a-key')], { playerId: 'p2', playerName: 'Rival', userKey: 'not-a-key' })).toBe('Rival')
  })

  // A Durable Object room: a seat row never goes to another account, so a seat with no account is
  // still the seat of the notice.
  describe('where a seat row keeps its account (a Durable Object room)', () => {
    it('takes the name of a seat that has no account: the one the room gave a deleted account, or the one its player left it with', () => {
      // The account was deleted: the room renamed the seat and a CPU plays it.
      expect(chatNoticeName([seat('p2', null, { display_name: 'Jogador', is_cpu: true })], event, true)).toBe('Jogador')
      // Deleted in the lobby: the row is a seat given up, with no account.
      expect(chatNoticeName([seat('p2', null, { display_name: 'Jogador', draft_status: 'left' })], event, true)).toBe('Jogador')
      // A seat its player gave up keeps the player's name.
      expect(chatNoticeName([seat('p2', null, { display_name: 'Rival', is_cpu: true })], event, true)).toBe('Rival')
      // Also for a notice that named no account.
      expect(chatNoticeName([seat('p2', null, { display_name: 'Jogador' })], { playerId: 'p2', playerName: 'Rival', userKey: null }, true)).toBe('Jogador')
    })

    it('is the same for a seat that holds an account, and for a seat that is gone', () => {
      expect(chatNoticeName([seat('p2', KEY_B, { display_name: 'JogadorAB12' })], event, true)).toBe('JogadorAB12')
      expect(chatNoticeName([seat('p2', KEY_C, { display_name: 'Novato' })], event, true)).toBe('Rival')
      expect(chatNoticeName([seat('p3', null, { display_name: 'Jogador' })], event, true)).toBe('Rival')
      expect(chatNoticeName([], event, true)).toBe('Rival')
    })

    it('is not the rule of a legacy room, where a seat row of the lobby goes to the next player', () => {
      const players = [seat('p2', null, { display_name: 'Jogador', is_cpu: true })]
      expect(chatNoticeName(players, event)).toBe('Rival')
      expect(chatNoticeName(players, event, false)).toBe('Rival')
    })
  })
})

describe('chatNoticeEvent', () => {
  const left = { id: 'left:p2:1', kind: 'left' as const, playerId: 'p2', playerName: 'Rival', createdAt: '2026-07-02T10:00:00.000Z' }

  it('keeps the account of the seat from the snapshot the event was made from, then the one before', () => {
    expect(chatNoticeEvent(left, { players: [seat('p2', KEY_B)] }, { players: [seat('p2', KEY_C)] }).userKey).toBe(KEY_B)
    expect(chatNoticeEvent(left, { players: [] }, { players: [seat('p2', KEY_C)] }).userKey).toBe(KEY_C)
    expect(chatNoticeEvent(left, null, { players: [] })).toEqual({ ...left, userKey: null })
    expect(chatNoticeEvent(left, { players: [seat('p2', null)] }).userKey).toBeNull()
  })

  it('leaves a gift notice as it came', () => {
    const gift = { id: 'gift-1', kind: 'gift' as const, playerId: 'gift-1', playerName: 'Payer', recipientName: 'Rival', giftTier: 'member' as const, createdAt: '2026-07-02T10:00:00.000Z' }
    expect(chatNoticeEvent(gift, { players: [seat('gift-1', KEY_B)] })).toBe(gift)
  })
})

describe('chatAuthorWithoutSeat', () => {
  const message = {
    id: 'msg-1',
    room_id: 'room-1',
    display_name: 'Autora A',
    is_member: true,
    created_at: '2026-07-02T10:00:01.000Z',
  }

  it('shapes the author from what the message stored, as a player who is not in the room', () => {
    expect(chatAuthorWithoutSeat(message, KEY_A)).toEqual({
      id: 'chat-author:msg-1',
      room_id: 'room-1',
      user_key: KEY_A,
      slot_number: 0,
      display_name: 'Autora A',
      is_cpu: false,
      is_member: true,
      draft_status: 'left',
      picks_count: 0,
      average: null,
      xi: null,
      confirmed_at: null,
      joined_at: '2026-07-02T10:00:01.000Z',
      last_seen_at: '2026-07-02T10:00:01.000Z',
    })
  })

  it('keeps an unknown author without an account, and a message without a badge as not a member', () => {
    const author = chatAuthorWithoutSeat({ ...message, is_member: undefined }, null)
    expect(author.user_key).toBeNull()
    expect(author.is_member).toBe(false)
  })
})
