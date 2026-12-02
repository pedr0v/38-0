export const PENDING_CHECKOUT_RECOVERY_MAX_ATTEMPTS = 6

const INITIAL_RECOVERY_DELAY_MS = 2_000
const MAX_RECOVERY_DELAY_MS = 30_000

// `completedAttempts` starts at one after the immediate recovery attempt. Five retries then span
// roughly the same minute as the old 30 x 2s loop, without hammering the provider while it settles.
export function pendingCheckoutRecoveryDelayMs(completedAttempts: number): number {
  const exponent = Math.max(0, Math.floor(completedAttempts) - 1)
  return Math.min(MAX_RECOVERY_DELAY_MS, INITIAL_RECOVERY_DELAY_MS * (2 ** exponent))
}
