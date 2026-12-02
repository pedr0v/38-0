// Lazy chunk: Copa Sudamericana finalists written for this cup (the other finalists live in libertadores).
import type { Squad } from './types'

const modules = import.meta.glob('./squads/sudamericana/*.json', { eager: true }) as Record<
  string,
  { default: Squad }
>

export const SQUADS: Squad[] = Object.values(modules)
  .map((module) => module.default)
  .sort((a, b) => a.year - b.year || a.id.localeCompare(b.id))
