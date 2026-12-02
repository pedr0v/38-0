// Lazy chunk: the wc2026 pool as engine v7 played it (PREVIOUS_ENGINE_VERSION, until the start of
// season 7). Loaded only by a v7 room, Daily or saved game. See src/data/squadEditions.ts.
import type { Squad } from './types'
import { SQUADS as CURRENT } from './squadsData.wc2026'
import { v7EditionSquads } from './squadEditions'

const frozen = import.meta.glob('./v7/squads/wc2026/*.json', { eager: true }) as Record<string, { default: Squad }>

export const SQUADS: Squad[] = v7EditionSquads('wc2026', CURRENT, Object.values(frozen).map((module) => module.default))
