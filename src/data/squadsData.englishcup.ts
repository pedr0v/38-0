// Lazy chunk: lower-division English sides (Championship / League One / League Two / non-league
// champions and runners-up) — FA Cup fodder only. Loaded ON TOP of the english chunk, and only
// when the player picks the FA Cup.
import type { Squad } from './types'

const modules = import.meta.glob('./squads/englishcup/*.json', { eager: true }) as Record<
  string,
  { default: Squad }
>

export const SQUADS: Squad[] = Object.values(modules)
  .map((m) => m.default)
  .sort((a, b) => a.year - b.year || a.id.localeCompare(b.id))
