// Lazy chunk: the Brasileirão 2026 pool as engine v7 played it (PREVIOUS_ENGINE_VERSION, until the
// start of season 7). Loaded only by a v7 room, Daily or saved game. See src/data/squadEditions.ts.
import type { Squad } from './types'
import { SQUADS as CURRENT } from './squadsData.brasileirao2026'
import { v7EditionSquads } from './squadEditions'

const frozen = import.meta.glob('./v7/squads/brasileirao2026/*.json', { eager: true }) as Record<string, { default: Squad }>

// This chunk is ordered by club, not by year and id as the edition is (v7EditionSquads). v8 added no
// squad to it and renamed no club, so the v7 pool keeps the place each squad has in the current one.
const place = new Map(CURRENT.map((squad, index) => [squad.id, index]))

export const SQUADS: Squad[] = v7EditionSquads('brasileirao2026', CURRENT, Object.values(frozen).map((module) => module.default))
  .sort((a, b) => place.get(a.id)! - place.get(b.id)!)
