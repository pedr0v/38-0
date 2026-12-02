// Lazy chunk: sourced European Championship winners, runners-up and historic campaigns.
import type { Squad } from './types'

const modules = import.meta.glob('./squads/euro/*.json', { eager: true }) as Record<
  string,
  { default: Squad }
>

export const SQUADS: Squad[] = Object.values(modules)
  .map((module) => module.default)
  .sort((a, b) => a.year - b.year || a.id.localeCompare(b.id))
