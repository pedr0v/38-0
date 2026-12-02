// Supabase FunctionsHttpError keeps the useful JSON body on `context`, while `error.message` is
// usually only "Edge Function returned a non-2xx status code". Read the body without consuming the
// original Response so callers can distinguish retryable outages from explicit quota/auth errors.
export async function functionErrorMessage(error: unknown, defaultMessage = 'function-failed'): Promise<string> {
  const fallback = error instanceof Error && error.message ? error.message : defaultMessage
  const context = (error as { context?: unknown })?.context
  if (!context || typeof context !== 'object') return fallback
  const response = context as Response
  if (typeof response.clone !== 'function') return fallback
  try {
    const body = await response.clone().json() as { error?: unknown; message?: unknown }
    if (typeof body.error === 'string' && body.error) return body.error
    if (typeof body.message === 'string' && body.message) return body.message
  } catch {
    try {
      const text = await response.clone().text()
      if (text) return text.slice(0, 240)
    } catch {
      /* keep fallback */
    }
  }
  return fallback
}
