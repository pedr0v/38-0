import { startDraftFlow, xiFromDraft } from '../src/gameFlow'
import { deriveMultiplayerDraftSeed, defaultMultiplayerGameConfig, type MultiplayerPlayer } from '../src/multiplayer'
import { eligibleSlotsFor, isDraftDone, pickPlayer } from '../src/engine/draft'
import type { MultiplayerDraftTraceOp } from '../src/multiplayerDraft'
import { describe, expect, it } from 'vitest'
import { loadPool } from '../src/data/squads'
import { WEEKEND_POOL_REQUIREMENTS, combineWeekendPools } from '../src/engine/weekendPool'
import { draftPoolForConfig, requiredPoolsFor, replayPoolKey } from '../src/engine/dailyReplay'
import { buildCpuAutoDraftsFromPool } from '../src/multiplayerDraft'
import { buildAuthoritativeMultiplayerAutoDrafts, verifyMultiplayerDraftTrace } from '../supabase/functions/_shared/engineBundle.mjs'
import type { MultiplayerRoom } from '../src/multiplayer'
import { ENGINE_VERSION } from '../src/engine/engineVersion'

describe('Weekend League mixed draft pool', () => {
  it('includes every competition, deduplicates overlaps and preserves server draft order', async () => {
    const parts = await Promise.all(WEEKEND_POOL_REQUIREMENTS.map(({ league, isCup }) => loadPool(league, isCup, ENGINE_VERSION)))
    const pool = combineWeekendPools(parts)
    expect(new Set(pool.map((s) => s.id)).size).toBe(pool.length)
    for (const part of parts) for (const squad of part) expect(pool.some((s) => s.id === squad.id)).toBe(true)
    const pools = Object.fromEntries(WEEKEND_POOL_REQUIREMENTS.map((req, i) => [replayPoolKey(req.league, req.isCup), parts[i]]))
    const config = { league: 'brasileirao', mode: 'copadobrasil', weekendPool: true } as const
    expect(requiredPoolsFor(config)).toEqual(WEEKEND_POOL_REQUIREMENTS)
    expect(draftPoolForConfig(config, { pool: (league, cup) => pools[replayPoolKey(league, cup)] }).map((s) => s.id)).toEqual(pool.map((s) => s.id))
    for (const stars of [false, true]) for (const encyclopedia of [false, true]) {
      const room = { id: 'weekend-pool', competition: 'weekend', league: 'brasileirao', mode: 'copadobrasil', capacity: 32, seed: 987, settings: { stars, encyclopedia } } as MultiplayerRoom
      const client = buildCpuAutoDraftsFromPool(room, [], pool)
      const server = buildAuthoritativeMultiplayerAutoDrafts(room, [], { pool: 'multi-weekend', pools })
      expect(server).toEqual(client)
      expect(client).toHaveLength(32)
      const player = { id: 'human', slot_number: 1, formation_id: '4-3-3', display_name: 'Human' } as MultiplayerPlayer
      const cfg = defaultMultiplayerGameConfig(room, player, deriveMultiplayerDraftSeed(room.seed, player.slot_number))
      let draft = (await startDraftFlow(cfg, false)).draft!
      const ops: MultiplayerDraftTraceOp[] = []
      while (!isDraftDone(draft)) {
        const pick = draft.current.players.map((candidate, index) => ({ candidate, index, slots: eligibleSlotsFor(candidate, draft) })).find((p) => p.slots.length)!
        ops.push(['p', pick.index, pick.slots[0]])
        draft = pickPlayer(draft, pick.candidate, pick.slots[0])
      }
      const xi = xiFromDraft(draft)
      expect(verifyMultiplayerDraftTrace(room, player, ops, xi, false, { pool: 'multi-weekend', pools })).toEqual({ status: 'match', xi })

    }
  }, 30000)
})
