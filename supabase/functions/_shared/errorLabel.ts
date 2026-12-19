// What a log line says of a thrown value. A thrown value that is not an Error has no name or
// message to show, so every runtime (Edge Functions, Workers, the app) logs the same label for it.

export const NOT_AN_ERROR = 'unknown-error'

/** The error's name, or NOT_AN_ERROR. Prefer it to the message: a message can carry database text or ids. */
export function errorName(error: unknown): string {
  return error instanceof Error ? error.name : NOT_AN_ERROR
}

/** The error's message, or NOT_AN_ERROR. */
export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : NOT_AN_ERROR
}
