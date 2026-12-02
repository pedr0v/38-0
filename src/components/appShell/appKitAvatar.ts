// The initials and the colour of a person in <AppAvatars>: both come from the name alone, so the
// same person looks the same in every list.

export const APP_AVATAR_TONES = ['green', 'blue', 'red', 'brown', 'navy', 'purple'] as const
export type AppAvatarTone = (typeof APP_AVATAR_TONES)[number]

/** Up to two letters: the first of the first two words, or the first two of a single word. */
export function appAvatarInitials(name: string): string {
  const words = name.trim().split(/[\s_.-]+/u).filter(Boolean)
  if (words.length === 0) return '?'
  const letters = words.length === 1
    ? Array.from(words[0]).slice(0, 2)
    : [Array.from(words[0])[0], Array.from(words[1])[0]]
  return letters.join('').toLocaleUpperCase()
}

/** One of six colours, fixed by the name. */
export function appAvatarTone(name: string): AppAvatarTone {
  let hash = 0
  for (const char of name.trim().toLocaleLowerCase()) hash = (hash * 31 + (char.codePointAt(0) ?? 0)) >>> 0
  return APP_AVATAR_TONES[hash % APP_AVATAR_TONES.length]
}
