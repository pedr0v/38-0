// Lazy chunk: the MLS Cup finalists (the MLS pool, src/engine/leagues.ts).
import type { Squad } from './types'

const modules = import.meta.glob('./squads/mls/*.json', { eager: true }) as Record<
  string,
  { default: Squad }
>

export const SQUADS: Squad[] = Object.values(modules)
  .map((m) => m.default)
  .sort((a, b) => a.year - b.year || a.id.localeCompare(b.id))
