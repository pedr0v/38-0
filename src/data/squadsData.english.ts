// Lazy chunk: the English pool (top-flight champions/runners-up, FA Cup winners, European
// finalists). Loaded only when the player picks an English competition.
import type { Squad } from './types'

const modules = import.meta.glob('./squads/english/*.json', { eager: true }) as Record<
  string,
  { default: Squad }
>

export const SQUADS: Squad[] = Object.values(modules)
  .map((m) => m.default)
  .sort((a, b) => a.year - b.year || a.id.localeCompare(b.id))
