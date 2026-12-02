// Lazy chunk: historical national teams — World Cup winners, runners-up, icons and great-campaign
// dark horses (Uruguay 2010, Ghana 2010, Costa Rica 2014…). The pool for the Classic World Cup.
import type { Squad } from './types'

const modules = import.meta.glob('./squads/selecoes/*.json', { eager: true }) as Record<
  string,
  { default: Squad }
>

export const SQUADS: Squad[] = Object.values(modules)
  .map((m) => m.default)
  .sort((a, b) => a.year - b.year || a.id.localeCompare(b.id))
