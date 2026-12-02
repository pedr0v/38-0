// Lazy chunk: the champions and runners-up of the Argentine league (the squads of its own that the
// Argentine pool plays, src/data/americasLeagues.ts).
import type { Squad } from './types'

const modules = import.meta.glob('./squads/argentina/*.json', { eager: true }) as Record<
  string,
  { default: Squad }
>

export const SQUADS: Squad[] = Object.values(modules)
  .map((m) => m.default)
  .sort((a, b) => a.year - b.year || a.id.localeCompare(b.id))
