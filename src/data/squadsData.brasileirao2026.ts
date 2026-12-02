// Lazy chunk: the 20 verified current-club squads for Brasileirão 2026.
import type { Squad } from './types'

const modules = import.meta.glob('./squads/brasileirao2026/*.json', { eager: true }) as Record<
  string,
  { default: Squad }
>

export const SQUADS: Squad[] = Object.values(modules)
  .map((m) => m.default)
  .sort((a, b) => a.club.localeCompare(b.club) || a.id.localeCompare(b.id))
