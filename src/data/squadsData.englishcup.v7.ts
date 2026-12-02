// Lazy chunk: the lower-division English sides of the FA Cup as engine v7 played them
// (PREVIOUS_ENGINE_VERSION, until the start of season 7). Loaded only by a v7 room, Daily or saved
// game. See src/data/squadEditions.ts.
import type { Squad } from './types'
import { SQUADS as CURRENT } from './squadsData.englishcup'
import { v7EditionSquads } from './squadEditions'

const frozen = import.meta.glob('./v7/squads/englishcup/*.json', { eager: true }) as Record<string, { default: Squad }>

export const SQUADS: Squad[] = v7EditionSquads('englishcup', CURRENT, Object.values(frozen).map((module) => module.default))
