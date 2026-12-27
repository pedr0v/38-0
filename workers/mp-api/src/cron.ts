// The cron of mp-api (wrangler.jsonc `triggers`, every minute; index.ts, `scheduled`). Two jobs:
//   1. it delivers the deletion queue of the rooms (roomDeletions.ts, migration 0255): each deleted
//      account to every room that must forget it, through the ROOMS binding (RoomDO.accountDeleted);
//   2. it compares what mp_api_writer added and changed in the last hour with what MP_ROOM_RUNTIME
//      should produce, and tells Sentry when it is more (roomWriterVolume.ts, migrations 0281 and 0282).
// The deletions go first and alone: the volume check starts once they are done, with a client of its
// own, so nothing it does can delay or stop them. A failure of the first does not skip the second.
import { openReadDb, openWriteDb } from './db.ts'
import type { Env } from './env.ts'
import { readFlags } from './flags.ts'
import { deliverAccountDeletions, type RoomDeletionStub } from './roomDeletions.ts'
import { VOLUME_STATE_KEY, checkRoomWriterVolume, type VolumeDeps, type VolumeState } from './roomWriterVolume.ts'

export interface CronDeps {
  waitUntil: (promise: Promise<unknown>) => void
  /** Sends a Sentry event of a fixed name. */
  report: VolumeDeps['report']
}

// One JSON line per run of a job: counts and error classes only.
function cronLog(line: Record<string, unknown>): void {
  const text = JSON.stringify(line)
  if (line.level === 'error') console.error(text)
  else if (line.level === 'warn') console.warn(text)
  else console.log(text)
}

// What the volume check of this isolate remembers, next to its copy in KV.
const volumeLocal: { state: VolumeState | null } = { state: null }

export async function runCron(env: Env, { waitUntil, report }: CronDeps): Promise<void> {
  const rooms = env.ROOMS
  try {
    await deliverAccountDeletions({
      openDb: () => openWriteDb(env),
      room: rooms ? (code) => rooms.getByName(code) as unknown as RoomDeletionStub : null,
      waitUntil,
      log: cronLog,
    })
  } finally {
    const store = env.FLAGS
    await checkRoomWriterVolume({
      openDb: () => openReadDb(env),
      runtime: async () => (await readFlags(env)).roomRuntime,
      runtimeFixed: env.MP_FORCE_LEGACY === '1' || !store,
      memory: store ? { read: () => store.get(VOLUME_STATE_KEY), write: (text) => store.put(VOLUME_STATE_KEY, text) } : null,
      local: volumeLocal,
      report,
      log: cronLog,
      waitUntil,
    })
  }
}
