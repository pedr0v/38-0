// What the Perfil tab of the app shell (ProfileHubPhone) reads about the player: the public profile
// (name, handle, frame, the season), the club identity (crest) and the série. The same readers as
// the "Meu jogador" page. The last answer of an account is kept, so the tab does not blink back to
// its grey blocks every time the player returns to it.

import { useEffect, useState } from 'react'
import { normalizeClubIdentity, type ClubIdentity } from '../../clubIdentity'
import { fetchClubProfile } from '../../clubProfile'
import { fetchMyMultiplayerPublicProfile, type MultiplayerPublicProfile } from '../../multiplayerProfile'
import { loadOwnMultiplayerSeriesTable, multiplayerSeriesStanding, type MultiplayerSeriesStanding } from '../../multiplayerSeries'

export interface ProfileHubData {
  /** `loading`: no answer yet. `ready`: the profile is there. `none`: the account has no profile, or it did not load. */
  status: 'loading' | 'ready' | 'none'
  profile: MultiplayerPublicProfile | null
  /** The identity of the club. The default one until the club answers, and for a club never edited. */
  identity: ClubIdentity
  series: MultiplayerSeriesStanding | null
}

const EMPTY: ProfileHubData = { status: 'loading', profile: null, identity: normalizeClubIdentity(null), series: null }
const kept = new Map<string, ProfileHubData>()

/** Forgets the kept answers. Tests call it between cases. */
export function forgetProfileHubData(): void {
  kept.clear()
}

/** The profile of the signed-in account. `userId` null (a visitor, or the account still loading): nothing is read. */
export function useProfileHubData(userId: string | null): ProfileHubData {
  const [state, setState] = useState<{ userId: string | null; data: ProfileHubData }>(() => ({
    userId,
    data: (userId && kept.get(userId)) || EMPTY,
  }))

  useEffect(() => {
    if (!userId) return
    let active = true
    const publish = (patch: Partial<ProfileHubData>) => {
      if (!active) return
      const next = { ...(kept.get(userId) ?? EMPTY), ...patch }
      kept.set(userId, next)
      setState({ userId, data: next })
    }
    void fetchMyMultiplayerPublicProfile()
      .then((result) => {
        if (!result.ok) {
          // A failed read keeps the answer the tab already shows.
          if (!kept.get(userId)?.profile) publish({ status: 'none', profile: null })
          return
        }
        if (!result.profile) {
          // The account has no profile (any more): the kept one, and the club read from it, go.
          publish({ status: 'none', profile: null, identity: EMPTY.identity })
          return
        }
        const profile = result.profile
        publish({ status: 'ready', profile })
        void fetchClubProfile(profile.slug, profile.userKey)
          .then((club) => { if (club) publish({ identity: normalizeClubIdentity(club.identity) }) })
          .catch(() => {})
      })
      .catch(() => { if (!kept.get(userId)?.profile) publish({ status: 'none', profile: null }) })
    void loadOwnMultiplayerSeriesTable(userId)
      // A failed read keeps the série the tab already shows.
      .then((result) => { if (result.ok) publish({ series: multiplayerSeriesStanding(result.table) }) })
      .catch(() => {})
    return () => { active = false }
  }, [userId])

  // Another account (or none) since the last answer: its own kept answer, or the grey blocks.
  if (state.userId !== userId) return (userId && kept.get(userId)) || EMPTY
  return state.data
}
