// When "Jogar agora" opens, on the server (./multiplayerQuickPlay.ts).
//
// The queue ships ahead of its day and opens with engine v8, at the start of season 7: the moment is
// the one of the engine (./engineSchedule.ts, read from public.engine_version_starts_at), so it
// lights up by itself with the season, and it moves if the season calendar moves. Until then
// multiplayer-room refuses enter_quick ('quick-play-not-live') and its listing carries no queue.
//
// Every answer of multiplayer-room carries `quickPlayStartsAt`. That field is how a client knows the
// server has the queue at all: the build before it sends nothing, and the client shows nothing.
import { ENGINE_VERSION } from '../../../src/engine/engineVersion.ts'
import { engineVersionStartsAtMs } from './engineSchedule.ts'
import { quickPlayOpensAtMs } from './multiplayerQuickPlay.ts'

export function quickPlayStartsAtMs(): number {
  return quickPlayOpensAtMs(ENGINE_VERSION, engineVersionStartsAtMs())
}

/** The queue takes entrants now. Refresh the engine schedule first where the answer decides a write. */
export function quickPlayIsLive(now: number = Date.now()): boolean {
  return now >= quickPlayStartsAtMs()
}

/** The `quickPlayStartsAt` field of every multiplayer-room response. */
export function quickPlayStartsAtStamp(): string {
  return new Date(quickPlayStartsAtMs()).toISOString()
}
