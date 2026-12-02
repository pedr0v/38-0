import { L } from './i18n'

/** "A", "A e B", "A, B e C": a list of names in a sentence of the current language. */
export function listText(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? ''
  return `${names.slice(0, -1).join(', ')}${L(' e ', ' and ', ' y ')}${names[names.length - 1]}`
}
