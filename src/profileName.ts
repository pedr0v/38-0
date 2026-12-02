export function suggestedAccountName(email: string | null): string {
  return email?.split('@')[0]?.replace(/[^a-z0-9_-]+/gi, '').slice(0, 24) || ''
}

export function cleanDisplayName(value: string): string {
  return value.trim().replace(/\s+/g, ' ')
}

export function displayNameSnapshot(displayName: string | null, email: string | null, fallback: string): string {
  const name = cleanDisplayName(displayName ?? '') || suggestedAccountName(email) || fallback
  return name.slice(0, 32)
}

// A signed-in player who never set a nick used to collapse into a single generic "Player" —
// so a whole leaderboard of them was indistinguishable. Derive a stable, per-account handle
// (e.g. "Jogador-4F2A") deterministically from the user id instead, so the same account always
// shows the same name and different accounts never collide into one label.
export function anonymousPlayerName(userId: string | null | undefined, base: string): string {
  const id = (userId ?? '').trim()
  if (!id) return base
  let hash = 0
  for (let i = 0; i < id.length; i++) hash = (hash * 31 + id.charCodeAt(i)) >>> 0
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789' // no ambiguous 0/O/1/I
  let suffix = ''
  for (let i = 0; i < 4; i++) { suffix += alphabet[hash % alphabet.length]; hash = Math.floor(hash / alphabet.length) }
  return `${base}-${suffix}`
}
