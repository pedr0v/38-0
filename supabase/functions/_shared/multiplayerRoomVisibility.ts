/** Only this account may discover private rooms in the lobby browser.
 * Call with the email returned by auth.getUser(), never request body metadata.
 */
export function canListPrivateMultiplayerRooms(email: string | null | undefined): boolean {
  return email?.trim().toLowerCase() === 'admin@example.invalid'
}
