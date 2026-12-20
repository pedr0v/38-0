/** The error of a result whose RPC answered with a body its parser could not read. */
export const INVALID_RPC_RESPONSE = 'invalid-response'

/** The context of a function's error when it holds a body to read (a FunctionsHttpError's Response). */
export function hasJsonBody(context: unknown): context is { json: () => unknown } {
  return typeof context === 'object' && context !== null && 'json' in context && typeof context.json === 'function'
}
