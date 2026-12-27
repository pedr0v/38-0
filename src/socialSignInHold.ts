import { useSyncExternalStore } from 'react'

export type SocialProvider = 'apple' | 'google'

// Long enough for a slow phone to reach the provider: until then the page is about to leave.
const LEAVE_DEADLINE_MS = 15_000

// Kept for the page and not in the drawer, which unmounts when it closes: each start stores its own
// code verifier over the last one, so a second start breaks the first even from a new drawer.
let held: SocialProvider | null = null
let stopWaiting: (() => void) | null = null
const listeners = new Set<() => void>()

function setHeld(next: SocialProvider | null): void {
  stopWaiting?.()
  stopWaiting = null
  held = next
  for (const listener of listeners) listener()
}

/** Takes the page's one sign-in start. False while another one is under way. */
export function holdSocialSignIn(provider: SocialProvider): boolean {
  if (held) return false
  setHeld(provider)
  return true
}

export function releaseSocialSignIn(): void {
  setHeld(null)
}

/**
 * The provider is taking the page. The hold ends with it, or when the player is back on it: from the
 * back-forward cache, from the provider's own app, or because the page never left.
 */
export function releaseSocialSignInOnReturn(): void {
  const onPageShow = (event: PageTransitionEvent) => { if (event.persisted) releaseSocialSignIn() }
  const onVisibility = () => { if (document.visibilityState === 'visible') releaseSocialSignIn() }
  const timer = window.setTimeout(releaseSocialSignIn, LEAVE_DEADLINE_MS)
  window.addEventListener('pageshow', onPageShow)
  document.addEventListener('visibilitychange', onVisibility)
  stopWaiting = () => {
    window.clearTimeout(timer)
    window.removeEventListener('pageshow', onPageShow)
    document.removeEventListener('visibilitychange', onVisibility)
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/** The provider whose sign-in is under way on this page. */
export function useHeldSocialSignIn(): SocialProvider | null {
  return useSyncExternalStore(subscribe, () => held)
}
