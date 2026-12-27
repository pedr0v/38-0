// Why asking for an e-mail code, confirming it, or starting a sign-in with Google or Apple failed. The
// player reads a different text for each cause, and analytics gets the cause alone: never the e-mail,
// the code or the text of the error.

import { failureMessage, isBackendUnavailableError } from './backendStatus'
import { L } from './i18n'
import { isStaleChunkLoadError } from './lazyScreen'

export type SignInFailure = 'wrong_code' | 'rate_limit' | 'unavailable' | 'captcha' | 'timeout' | 'other'

/** How long the drawer waits for the confirmation of a code before it lets the player try again. The request
 *  goes on: a code is good once, so an answer that comes later may still have signed the player in. */
export const VERIFY_CODE_DEADLINE_MS = 20_000

// The codes of Supabase Auth (auth-js, lib/error-codes.ts). Auth answers otp_expired both to a wrong
// code and to an expired one.
const BY_CODE: Record<string, SignInFailure> = {
  otp_expired: 'wrong_code',
  over_request_rate_limit: 'rate_limit',
  over_email_send_rate_limit: 'rate_limit',
  captcha_failed: 'captcha',
  request_timeout: 'unavailable',
}

// Errors that say by their name that no answer of Auth, or of the function, was read. auth-js raises
// AuthUnknownError when the body is not JSON: the page of a gateway, not an answer of Auth.
const UNREACHED = new Set(['AuthRetryableFetchError', 'AuthUnknownError', 'FunctionsFetchError', 'FunctionsRelayError'])

/** The cause of a failed sign-in by code: from the code and the status, and from the text only without a code. */
export function signInFailure(error: unknown): SignInFailure {
  if (typeof error !== 'object' || error === null) return 'other'
  const { code, status, name, message } = error as { code?: unknown; status?: unknown; name?: unknown; message?: unknown }
  if (typeof code === 'string' && Object.hasOwn(BY_CODE, code)) return BY_CODE[code]
  if (status === 429) return 'rate_limit'
  if (typeof status === 'number' && status >= 500) return 'unavailable'
  if (typeof name === 'string' && UNREACHED.has(name)) return 'unavailable'
  // The chunk of the Auth client that never loaded, in the words of each browser (Firefox: "error loading
  // dynamically imported module"): the same test the lazy screens use to tell a missing chunk.
  if (!code && isStaleChunkLoadError(error)) return 'unavailable'
  if (code || typeof message !== 'string') return 'other'
  if (/captcha/i.test(message)) return 'captcha'
  if (/rate limit/i.test(message)) return 'rate_limit'
  if (/expired or is invalid/i.test(message)) return 'wrong_code'
  // A fetch, or the chunk of the Auth client, that never arrived (Chrome, Firefox, Safari).
  if (/failed to fetch|networkerror|load failed|importing a module/i.test(message)) return 'unavailable'
  return 'other'
}

/** The same for the exchange of the store-review credential, whose error keeps the HTTP answer in `context`. */
export function reviewSignInFailure(error: { context?: unknown } | null): SignInFailure {
  if (!error) return 'unavailable' // an answer without the token
  const status = (error.context as { status?: unknown } | null | undefined)?.status
  if (status === 401) return 'wrong_code'
  return signInFailure(typeof status === 'number' ? { status } : error)
}

/** What a call that threw (the Auth client did not load) resolves to, so the drawer is never left busy. */
export function thrownSignInFailure(error: unknown): { ok: false; error?: string; reason: SignInFailure } {
  return { ok: false, error: error instanceof Error ? error.message : undefined, reason: signInFailure(error) }
}

function unreachedMessage(base: string, cause?: string): string {
  if (isBackendUnavailableError(cause)) return failureMessage(base, cause)
  return `${base} ${L(
    'A conexão ou o servidor falhou. Tente de novo daqui a pouco.',
    'The connection or the server failed. Try again in a moment.',
    'Falló la conexión o el servidor. Inténtalo de nuevo en un rato.',
  )}`
}

/** The text when the code could not be sent. */
export function sendCodeFailureMessage(reason: SignInFailure | undefined, cause?: string): string {
  if (reason === 'captcha') {
    return L(
      'A verificação anti-robô expirou. Confirme de novo e toque em Enviar código.',
      'The anti-robot check expired. Confirm it again and tap Send code.',
      'La verificación anti-robot expiró. Confírmala de nuevo y toca Enviar código.',
    )
  }
  if (reason === 'rate_limit') {
    return L(
      'Muitos pedidos de código seguidos. Espere um pouco e peça de novo.',
      'Too many code requests in a row. Wait a bit and ask again.',
      'Demasiados pedidos de código seguidos. Espera un poco y pídelo de nuevo.',
    )
  }
  const base = L('Não consegui enviar o código.', 'Couldn\'t send the code.', 'No pude enviar el código.')
  if (reason === 'unavailable' || isBackendUnavailableError(cause)) return unreachedMessage(base, cause)
  // Any other refusal gets a fixed text: the message of Auth, or of the error, never reaches the screen.
  return `${base} ${L(
    'Confira o e-mail e tente de novo.',
    'Check the e-mail and try again.',
    'Revisa el correo e inténtalo de nuevo.',
  )}`
}

/** The text when the sign-in with Google or Apple did not start: `base` names the provider. */
export function socialSignInFailureMessage(base: string, reason: SignInFailure | undefined, cause?: string): string {
  return reason === 'unavailable' ? unreachedMessage(base, cause) : failureMessage(base, cause)
}

/** The text when the code could not be confirmed. Only `wrong_code` blames the code. */
export function verifyCodeFailureMessage(reason: SignInFailure | undefined, cause?: string): string {
  if (reason === 'wrong_code') {
    return L('Código inválido ou expirado. Tenta de novo.', 'Invalid or expired code. Try again.', 'Código inválido o vencido. Intenta otra vez.')
  }
  if (reason === 'rate_limit') {
    return L(
      'Muitas tentativas seguidas. Espere um pouco antes de tentar de novo.',
      'Too many attempts in a row. Wait a bit before you try again.',
      'Demasiados intentos seguidos. Espera un poco antes de intentar otra vez.',
    )
  }
  if (reason === 'timeout') {
    return L(
      'Não deu para confirmar agora. Seu código pode estar certo. A conexão está demorando para responder. Tente de novo daqui a pouco.',
      'Couldn\'t confirm it right now. Your code may be right. The connection is taking too long to answer. Try again in a moment.',
      'No se pudo confirmar ahora. Tu código puede estar bien. La conexión está tardando en responder. Inténtalo de nuevo en un rato.',
    )
  }
  if (reason === 'unavailable') {
    return unreachedMessage(L(
      'Não deu para confirmar agora. Seu código pode estar certo.',
      'Couldn\'t confirm it right now. Your code may be right.',
      'No se pudo confirmar ahora. Tu código puede estar bien.',
    ), cause)
  }
  return L(
    'Não consegui confirmar o código. Tente de novo ou peça outro.',
    'Couldn\'t confirm the code. Try again or ask for a new one.',
    'No pude confirmar el código. Inténtalo de nuevo o pide otro.',
  )
}
