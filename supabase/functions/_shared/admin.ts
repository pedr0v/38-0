export const DEFAULT_ADMIN_EMAIL = 'admin@example.invalid'

export function normalizeEmail(email: string | null | undefined): string {
  return (email ?? '').trim().toLowerCase()
}

export function isAdminEmail(email: string | null | undefined, allowed = DEFAULT_ADMIN_EMAIL): boolean {
  return normalizeEmail(email) === normalizeEmail(allowed)
}
