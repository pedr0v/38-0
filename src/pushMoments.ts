// The moments when the app may offer push notifications: after a completed draft, after accepting
// a friend request, after joining a league, and after the first result of the first open
// (`first_result`, onboarding_v1, with the copy of tomorrow's Daily). The data layer (src/friends.ts,
// src/multiplayerLeagues.ts, App's draft completion) only announces the moment; the prompt
// (src/components/PushOptInPrompt.tsx) decides whether it asks, so the announcement is free on the
// website and in builds without push. Never at app launch: no launch path announces a moment.

export type PushMoment = 'first_draft' | 'friend_accept' | 'league_join' | 'first_result'

/** A moment waits this long for a calm screen (no live match, no account sheet), then is dropped. */
export const PUSH_MOMENT_TTL_MS = 10 * 60 * 1000
/** The screen of the moment renders first; the question comes a beat later. */
export const PUSH_PROMPT_DELAY_MS = 1200

type Listener = (moment: PushMoment) => void

const listeners = new Set<Listener>()

export function offerPushOptIn(moment: PushMoment): void {
  for (const listener of [...listeners]) {
    try {
      listener(moment)
    } catch {
      // A broken prompt never breaks the action that announced the moment.
    }
  }
}

export function subscribePushMoments(listener: Listener): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
