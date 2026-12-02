// What RoomDO gives the pure reducer (RoomDeps, mpCore/room.ts). Its own module, so the fixture of
// tests/fixtures/mp-room-workerd and the Node tests run the same deps without `cloudflare:workers`.
//
// The round builder, the auto drafts and the draft verifier are the engine bundle's, each through
// the shell the legacy Edge Function runs too (_shared/multiplayerLiveRound.ts,
// _shared/multiplayerAutoDrafts.ts, _shared/multiplayerConfirmDraft.ts). The auto drafts and the
// replay of a confirm use the room's replay pool, which the shell reads from R2 before the input
// (roomPools.ts) and hands in here. Without one the auto drafts answer
// `draft-verifier-unavailable`, and the reducer keeps the room where it is and tries again; a
// confirm is indeterminate and keeps the XI it carries (fail-open, as the legacy runtime).
import type { RoomDeps, RoomLog } from '../../../supabase/functions/_shared/mpCore/room.ts'
import { buildRoomAutoDrafts, type AutoDraftEngine, type RoomReplayPool } from '../../../supabase/functions/_shared/multiplayerAutoDrafts.ts'
import { buildRoomDraftVerdict, type ConfirmDraftEngine } from '../../../supabase/functions/_shared/multiplayerConfirmDraft.ts'
import { buildRoomLiveRound, type LiveRoundEngine } from '../../../supabase/functions/_shared/multiplayerLiveRound.ts'
import { isProfaneDisplayName } from '../../../supabase/functions/_shared/profanity.ts'
import type * as EngineBundleTypes from '../../../supabase/functions/_shared/engineBundle.d.ts'
// @ts-expect-error TS7016: the bundle's types are engineBundle.d.ts (the Edge Functions name it
// with @deno-types), which TypeScript does not look up for a `.mjs`; the cast below applies them.
import * as engineBundleModule from '../../../supabase/functions/_shared/engineBundle.mjs'

const engineBundle = engineBundleModule as typeof EngineBundleTypes

export const roomEngine: LiveRoundEngine & AutoDraftEngine & ConfirmDraftEngine = engineBundle

// The pool the room draws from at this input, or null (RoomPoolHolder.pool, roomPools.ts).
export type RoomPoolOf = (competition: string, engineVersion: number) => RoomReplayPool | null

// The engine's error of a stars room whose pool ran out of top-half squads.
const STARS_FALLBACK_ERROR = /^cpu-draft-failed:\d{1,3}$/

export function roomDepsWith(poolOf: RoomPoolOf, log: (entry: RoomLog) => void = () => {}): RoomDeps {
  return {
    newId: () => crypto.randomUUID(),
    chatTextAllowed: (body) => !isProfaneDisplayName(body),
    buildAutoDrafts: (input) => buildRoomAutoDrafts(input, roomEngine, poolOf(input.room.competition, input.room.engineVersion), (error) => {
      log({ level: 'error', message: 'auto-draft-stars-fallback', data: { competition: input.room.competition, error: STARS_FALLBACK_ERROR.test(error) ? error : 'cpu-draft-failed' } })
    }),
    verifyDraft: (input) => buildRoomDraftVerdict(input, roomEngine, poolOf(input.room.competition, input.room.engineVersion)),
    buildLiveRound: (input) => buildRoomLiveRound(input, roomEngine),
  }
}

// The deps of a room with no pool at hand: rounds play, a draft does not start, a confirm keeps
// the XI it carries.
export const roomDeps: RoomDeps = roomDepsWith(() => null)
