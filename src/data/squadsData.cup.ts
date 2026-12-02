// Lazy chunk: Série B/C/D sides — Copa do Brasil fodder only. Loaded ON TOP of the
// brasileirao chunk, and only when the player picks the Copa do Brasil mode.
import type { Squad } from './types'

const modules = import.meta.glob('./squads/cup/*.json', { eager: true }) as Record<
  string,
  { default: Squad }
>

export const SQUADS: Squad[] = Object.values(modules)
  .map((m) => m.default)
  .sort((a, b) => a.year - b.year || a.id.localeCompare(b.id))
