// Lazy chunk: the brasileirao pool as engine v7 played it (PREVIOUS_ENGINE_VERSION, until the start of
// season 7). Loaded only by a v7 room, Daily or saved game. See src/data/squadEditions.ts.
import type { Squad } from './types'
import { SQUADS as CURRENT } from './squadsData.brasileirao'
import { v7EditionSquads } from './squadEditions'

const frozen = import.meta.glob('./v7/squads/brasileirao/*.json', { eager: true }) as Record<string, { default: Squad }>

export const SQUADS: Squad[] = v7EditionSquads('brasileirao', CURRENT, Object.values(frozen).map((module) => module.default))
