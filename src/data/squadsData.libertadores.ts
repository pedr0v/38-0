// Lazy chunk: the great South American champion clubs — the Copa Libertadores pool.
import type { Squad } from './types'

const modules = import.meta.glob('./squads/libertadores/*.json', { eager: true }) as Record<
  string,
  { default: Squad }
>

export const SQUADS: Squad[] = Object.values(modules)
  .map((m) => m.default)
  .sort((a, b) => a.year - b.year || a.id.localeCompare(b.id))
