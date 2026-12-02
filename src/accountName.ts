/** The name a signed-in player gets in the site header and in the profile hub: the nickname, else the e-mail user. */
export function accountName(displayName: string | null, email: string | null): string {
  const nick = displayName?.trim()
  if (nick) return nick.slice(0, 24)
  return (email?.split('@')[0] ?? '').slice(0, 24)
}
