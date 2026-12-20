import type { MultiplayerPlayer } from '../multiplayer'

export function newClubEntrances(players: MultiplayerPlayer[], seen: Set<string>, now: number): MultiplayerPlayer[] {
  return players.filter(p => {
    const key = `${p.id}:${p.joined_at}`
    if (seen.has(key)) return false
    const age = now - Date.parse(p.joined_at)
    // Do not replay entrances when opening an old room or after resuming the app.
    if (!Number.isFinite(age) || age >= 15000 || p.draft_status === 'left') {
      seen.add(key)
      return false
    }
    // A partial snapshot can arrive before the Patron loadout. Do not consume it yet.
    if (age < 0 || p.is_patron !== true || !p.club_identity?.entrance) return false
    seen.add(key)
    return p.club_identity.entrance !== 'none'
  })
}
