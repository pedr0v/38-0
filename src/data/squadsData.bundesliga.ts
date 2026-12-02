// Lazy chunk: champions and runners-up of the Bundesliga (src/data/europeanLeagues.ts).
import type { Squad } from './types'

const modules = import.meta.glob('./squads/bundesliga/*.json', { eager: true }) as Record<
  string,
  { default: Squad }
>

export const SQUADS: Squad[] = Object.values(modules)
  .map((m) => m.default)
  .sort((a, b) => a.year - b.year || a.id.localeCompare(b.id))
