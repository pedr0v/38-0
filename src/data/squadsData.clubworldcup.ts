// Lazy chunk: sourced FIFA Club World Cup champions and runners-up.
import type { Squad } from './types'

const modules = import.meta.glob('./squads/clubworldcup/*.json', { eager: true }) as Record<
  string,
  { default: Squad }
>

export const SQUADS: Squad[] = Object.values(modules)
  .map((module) => module.default)
  .sort((a, b) => a.year - b.year || a.id.localeCompare(b.id))
