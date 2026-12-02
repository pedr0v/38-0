/** The dashboard receives either the bare code or the Edge Function's `Error:` form. */
export function isDeletedAccountError(error: string): boolean {
  return error.replace(/^Error:\s*/, '') === 'profile-not-found'
}
