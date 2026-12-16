// A yes/no question before an action that drops something: a campaign, a friendship, the unsaved
// changes of an editor. On the site it is the browser's own confirm(). In the app shell it is a
// confirmation sheet (src/components/ConfirmSheet.tsx), which registers itself here as the host
// while the shell is on. A notice with one button (why a game did not start) goes the same way:
// the browser's alert() on the site, the same sheet with one button in the app shell.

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

/**
 * `signal`, when given, withdraws the question: the sheet closes, the answer is no, and the other
 * questions and notices in the queue keep their place.
 */
export type ConfirmHost = (request: ConfirmRequest, signal?: AbortSignal) => Promise<boolean>

export interface NoticeRequest {
  /** What happened and what to do. It is also the whole text of the browser's alert(). */
  text: string
  /** The one button. "Got it" when there is none. */
  okLabel?: string
  /** The screen that tells, for the `sheet_open` event (a slug). */
  surface?: string
}

export type NoticeHost = (request: NoticeRequest) => Promise<void>

let host: ConfirmHost | null = null
let noticeHost: NoticeHost | null = null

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
 * sheet answers no. An aborted `signal` withdraws the question: no, and the sheet closes.
 */
export function askConfirm(request: ConfirmRequest, signal?: AbortSignal): boolean | Promise<boolean> {
  if (signal?.aborted) return false
  if (host) return host(request, signal)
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

/** The sheet that shows the notices from now on. The return value gives them back to the browser. */
export function setNoticeHost(next: NoticeHost): () => void {
  noticeHost = next
  return () => {
    if (noticeHost === next) noticeHost = null
  }
}

/**
 * Tells the player something, with one button. With the shell off it is the browser's alert(),
 * closed before this returns. In the app shell it is a sheet, and the promise settles when it is
 * closed, by its button, the backdrop, Escape or Back alike. Await it before anything that must
 * come after the player read it, like a reload.
 */
export function showNotice(request: NoticeRequest): Promise<void> {
  if (noticeHost) return noticeHost(request)
  window.alert(request.text)
  return Promise.resolve()
}
