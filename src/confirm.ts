// A yes/no question before an action that drops something: a campaign, a friendship, the unsaved
// changes of an editor. On the site it is the browser's own confirm(). In the app shell it is a
// confirmation sheet (src/components/ConfirmSheet.tsx), which registers itself here as the host
// while the shell is on.

export interface ConfirmRequest {
  /** The question. It is also the text of the browser's confirm(), followed by `text` when there is one. */
  title: string
  /** What the answer does, under the question. */
  text?: string
  confirmLabel?: string
  cancelLabel?: string
  /** A yes that drops something: the sheet shows its confirm button in red. */
  danger?: boolean
  /** The screen that asks, for the `sheet_open` event (a slug). */
  surface?: string
}

export type ConfirmHost = (request: ConfirmRequest) => Promise<boolean>

let host: ConfirmHost | null = null

/** The sheet that answers from now on. The return value gives the questions back to the browser. */
export function setConfirmHost(next: ConfirmHost): () => void {
  host = next
  return () => {
    if (host === next) host = null
  }
}

/**
 * Asks the player. With the shell off the browser's confirm() answers before this returns: `true`
 * or `false`. In the app shell the question is a sheet: the promise of its answer, and closing the
 * sheet answers no.
 */
export function askConfirm(request: ConfirmRequest): boolean | Promise<boolean> {
  if (host) return host(request)
  return window.confirm(request.text ? `${request.title} ${request.text}` : request.title)
}

/**
 * Runs `action` when the player says yes: before this returns with the browser's confirm(), and
 * when the sheet is answered in the app shell.
 */
export function confirmThen(request: ConfirmRequest, action: () => void): void {
  const answer = askConfirm(request)
  if (answer === true) action()
  else if (answer !== false) void answer.then((yes) => { if (yes) action() })
}
