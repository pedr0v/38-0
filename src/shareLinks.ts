// Short share links: /d/<id> opens a friend challenge and /s/<code> opens a multiplayer room invite.
// This module has no browser, app or network dependency. The app and the Pages Functions under
// functions/ both import it, so the two sides always read a link the same way.
// Keep it free of imports: src/analytics.ts loads it in the entry chunk.

// The id alphabet is Crockford base32 without the vowels "a" and "e". Crockford base32 already
// drops i, l, o and u, so an id can never spell a word. supabase/migrations/0125_share_links.sql
// uses the same alphabet; tests/share-links.test.ts keeps the two in sync.
export const SHARE_LINK_ID_ALPHABET = '0123456789bcdfghjkmnpqrstvwxyz'
export const SHARE_LINK_ID_LENGTH = 7
// A client request id is "<device key>-<request key>". Each part has this length and uses the id
// alphabet. The server limits anonymous links per device key.
export const SHARE_REQUEST_PART_LENGTH = 12

const ALPHABET_CLASS = `[${SHARE_LINK_ID_ALPHABET}]`
const SHARE_LINK_ID_PATTERN = new RegExp(`^${ALPHABET_CLASS}{${SHARE_LINK_ID_LENGTH}}$`)
const SHARE_REQUEST_PART_PATTERN = new RegExp(`^${ALPHABET_CLASS}{${SHARE_REQUEST_PART_LENGTH}}$`)
const SHARE_REQUEST_ID_PATTERN = new RegExp(
  `^${ALPHABET_CLASS}{${SHARE_REQUEST_PART_LENGTH}}-${ALPHABET_CLASS}{${SHARE_REQUEST_PART_LENGTH}}$`,
)
const SHARE_ROUTE_PATTERN = /^\/([ds])\/([^/]+)\/?$/i
const MIN_ROOM_CODE_LENGTH = 4

export type ShareRoute =
  | { kind: 'challenge'; id: string }
  | { kind: 'room'; code: string }

// Reads an id that a person typed or copied. The card prints ids in capitals, so the id is
// case-insensitive. Crockford rules also read "o" as 0 and "i" or "l" as 1.
export function normalizeShareLinkId(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null
  const id = raw.trim().toLowerCase().replace(/o/g, '0').replace(/[il]/g, '1')
  return SHARE_LINK_ID_PATTERN.test(id) ? id : null
}

// The same rule as normalizeRoomCode() in src/multiplayer.ts: letters and digits, upper case, at
// most 8 characters. It is repeated here because multiplayer.ts is large and belongs to the engine
// bundle fingerprint. tests/share-links.test.ts checks that both functions agree.
export function normalizeRoomCode(code: string): string {
  return code.replace(/[^a-z0-9]/gi, '').slice(0, 8).toUpperCase()
}

export function isShareRequestPart(value: string): boolean {
  return SHARE_REQUEST_PART_PATTERN.test(value)
}

export function isShareRequestId(value: string): boolean {
  return SHARE_REQUEST_ID_PATTERN.test(value)
}

export function challengeLinkPath(id: string): string {
  return `/d/${id}`
}

export function roomLinkPath(code: string): string {
  return `/s/${encodeURIComponent(code)}`
}

// Parses /d/<id> and /s/<code>. The prefix is case-insensitive for the same reason as the id.
// Anything else (a longer path, an invalid id, an empty code) is not a share route.
export function parseShareRoute(pathname: string): ShareRoute | null {
  const match = SHARE_ROUTE_PATTERN.exec(pathname)
  if (!match) return null
  let segment: string
  try {
    segment = decodeURIComponent(match[2])
  } catch {
    return null
  }
  if (match[1].toLowerCase() === 'd') {
    const id = normalizeShareLinkId(segment)
    return id ? { kind: 'challenge', id } : null
  }
  const code = normalizeRoomCode(segment)
  return code.length >= MIN_ROOM_CODE_LENGTH ? { kind: 'room', code } : null
}

function fillWithCryptoRandom(bytes: Uint8Array<ArrayBuffer>): void {
  crypto.getRandomValues(bytes)
}

// Draws a random token from the id alphabet. Rejection sampling keeps every symbol equally likely:
// a byte at or above the largest multiple of the alphabet size is discarded.
export function randomShareToken(
  length: number,
  fillRandom: (bytes: Uint8Array<ArrayBuffer>) => void = fillWithCryptoRandom,
): string {
  const size = SHARE_LINK_ID_ALPHABET.length
  const limit = 256 - (256 % size)
  const bytes = new Uint8Array(Math.max(16, length * 2))
  let token = ''
  while (token.length < length) {
    fillRandom(bytes)
    for (const byte of bytes) {
      if (byte >= limit) continue
      token += SHARE_LINK_ID_ALPHABET[byte % size]
      if (token.length === length) break
    }
  }
  return token
}

// Maps digest bytes to alphabet symbols. The result is a stable key, not a secret, so the small
// modulo bias does not matter here.
export function tokenFromBytes(bytes: Uint8Array, length: number): string {
  const size = SHARE_LINK_ID_ALPHABET.length
  if (bytes.length === 0) return ''
  let token = ''
  for (let i = 0; i < length; i++) token += SHARE_LINK_ID_ALPHABET[bytes[i % bytes.length] % size]
  return token
}
