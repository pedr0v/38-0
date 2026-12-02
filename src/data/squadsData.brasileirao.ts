// Lazy chunk: the regular Brazilian pool (champions, runners-up, Libertadores, Copa do
// Brasil champions, guests). Loaded for every Brasileirão mode.
import type { Squad } from './types'

const modules = import.meta.glob('./squads/brasileirao/*.json', { eager: true }) as Record<
  string,
  { default: Squad }
>

export const SQUADS: Squad[] = Object.values(modules)
  .map((m) => m.default)
  .sort((a, b) => a.year - b.year || a.id.localeCompare(b.id))
