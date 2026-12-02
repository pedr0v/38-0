// Squad data of the engine versions this build plays (src/engine/engineVersion.ts).
//
// src/data/squads holds the squads of ENGINE_VERSION. PREVIOUS_ENGINE_VERSION (v7) is frozen in
// src/data/v7: `squads/<chunk>/<id>.json` keeps the v7 file of every squad that v8 changed, and
// `addedInV8.json` lists, per chunk, the squads that v8 added. The v7 edition of a chunk is the
// current chunk without those squads and with the frozen files in place of the changed ones, in the
// chunk's order (year, then id). That is byte for byte the data v7 shipped with, so a v7 room, Daily
// or saved game replays exactly as on the v7 build (tests/engine-editions.test.ts pins it).
//
// Remove src/data/v7, this edition and PREVIOUS_ENGINE_VERSION's paths once no v7 room, Daily or
// saved game can still be open (a few weeks after the start of v8).
import type { Squad } from './types'
import ADDED_IN_V8 from './v7/addedInV8.json'

/** The chunks whose v7 edition differs from the current one. */
export const V7_EDITION_CHUNKS = ['brasileirao', 'brasileirao2026', 'cup', 'english', 'englishcup', 'libertadores', 'selecoes', 'wc2026'] as const
export type V7EditionChunk = typeof V7_EDITION_CHUNKS[number]

const ADDED = ADDED_IN_V8 as Partial<Record<string, string[]>>

export function hasV7Edition(chunk: string): chunk is V7EditionChunk {
  return (V7_EDITION_CHUNKS as readonly string[]).includes(chunk)
}

/** Ids of the squads that v8 added to a chunk. */
export function squadIdsAddedInV8(chunk: string): readonly string[] {
  return ADDED[chunk] ?? []
}

export function compareSquadOrder(a: Pick<Squad, 'year' | 'id'>, b: Pick<Squad, 'year' | 'id'>): number {
  return a.year - b.year || a.id.localeCompare(b.id)
}

/**
 * The v7 edition of a chunk from its current squads and the frozen v7 files of that chunk. Throws
 * when a frozen file has no current squad (a v8 change that removed a squad is not supported: the
 * trophy room keeps references to every squad id ever played).
 */
export function v7EditionSquads<T extends Pick<Squad, 'id' | 'year'>>(chunk: string, current: readonly T[], frozen: readonly T[]): T[] {
  const added = new Set(squadIdsAddedInV8(chunk))
  const byId = new Map(frozen.map((squad) => [squad.id, squad]))
  const currentIds = new Set(current.map((squad) => squad.id))
  for (const id of byId.keys()) {
    if (!currentIds.has(id)) throw new Error(`v7 squad ${chunk}/${id} has no current squad`)
    if (added.has(id)) throw new Error(`v7 squad ${chunk}/${id} is listed as added in v8`)
  }
  return current
    .filter((squad) => !added.has(squad.id))
    .map((squad) => byId.get(squad.id) ?? squad)
    .sort(compareSquadOrder)
}
