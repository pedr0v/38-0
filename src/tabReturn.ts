// A tab that comes back to the foreground reads again what another tab or device may have changed,
// for example a card paid in another tab while this one still shows the account as free.
//
// One call per return, after a short debounce: the `visibilitychange` and the window `focus` of the
// same return, and quick switches back and forth, make one read. Leaving the tab again before the
// debounce ends cancels it. Nothing runs on a timer while the tab stays put: this is not polling.

export const TAB_RETURN_DEBOUNCE_MS = 1_000

/** Calls `onReturn` once each time the tab comes back to the foreground. Returns the unsubscribe. */
export function onTabReturn(onReturn: () => void, debounceMs = TAB_RETURN_DEBOUNCE_MS): () => void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return () => {}
  let timer: ReturnType<typeof setTimeout> | null = null
  const cancel = () => {
    if (timer !== null) clearTimeout(timer)
    timer = null
  }
  const schedule = () => {
    cancel()
    if (document.visibilityState === 'hidden') return
    timer = setTimeout(() => {
      timer = null
      if (document.visibilityState !== 'hidden') onReturn()
    }, debounceMs)
  }
  document.addEventListener('visibilitychange', schedule)
  window.addEventListener('focus', schedule)
  return () => {
    cancel()
    document.removeEventListener('visibilitychange', schedule)
    window.removeEventListener('focus', schedule)
  }
}
