// Lazy chunk: the 48 national teams of the 2026 World Cup (USA/Mexico/Canada). The pool for the
// WC 2026 mode — draft a fantasy XI from the real squads and chase a perfect run to the title.
import type { Squad } from './types'

const modules = import.meta.glob('./squads/wc2026/*.json', { eager: true }) as Record<
  string,
  { default: Squad }
>

export const SQUADS: Squad[] = Object.values(modules)
  .map((m) => m.default)
  .sort((a, b) => a.club.localeCompare(b.club))
