/** Only the host needs membership; invitations remain free to accept. */
export function canHostMultiplayerVisibility(visibility: 'public' | 'private', isMember: boolean): boolean {
  return visibility === 'public' || isMember
}
