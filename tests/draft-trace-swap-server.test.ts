// @vitest-environment jsdom
//
// When a room offers "drag to swap" in its draft (src/draftTraceSwaps.ts): only after a
// multiplayer-room answer that says the server replays the move (`draftTraceSwap`). A server from
// before the op reads a trace with a move as malformed and refuses the whole draft at its
// confirmation, so a client must never send it one, whatever the order the function and the front
// end are deployed in.
import './dom-setup'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const invoke = vi.hoisted(() => vi.fn())
vi.mock('../src/lib/supabase', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/lib/supabase')>()),
  getSupabase: async () => ({ functions: { invoke } }),
}))

import {
  DRAFT_TRACE_SWAPS_MAX,
  noteServerDraftTraceSwap,
  resetServerDraftTraceSwapForTests,
  serverReplaysDraftTraceSwap,
} from '../src/draftTraceSwaps'
import { ENGINE_FINGERPRINT } from '../src/engine/engineFingerprint.generated'
import { MULTIPLAYER_ROLLOUT_ENGINE_FINGERPRINTS, multiplayerRolloutFingerprintCompatible } from '../src/engine/engineCompatibility'
import { engineSkew, resetEngineSkew } from '../src/engineSkew'
import { multiplayerRequest } from '../src/multiplayerClient'
import { DRAFT_TRACE_OPS_MAX, sanitizeDraftTraceOps } from '../src/multiplayerDraft'
import { resetServerClock } from '../src/serverClock'

// The engine fingerprints of the builds before the op that are out there: the build of 20/11 (and
// the store binary 1.0.3, built from it) and the build of 25/11 (website and the OTA of the apps).
const BUILDS_BEFORE_THE_OP = [
  '37559ceaac5d2de813642b071b6f0c3546446bd9a2834946c2c954fce1f1c9c3',
  'ec7bf5dba25d29743472b8ecff2e575e19cd72c4455e04e20f8dce69e2c540cb',
]
const answer = (body: Record<string, unknown>) => ({ data: { serverTime: new Date().toISOString(), ...body }, error: null })

beforeEach(() => {
  resetServerDraftTraceSwapForTests()
  resetEngineSkew()
  resetServerClock()
  invoke.mockReset()
})
afterEach(() => {
  resetServerDraftTraceSwapForTests()
  resetEngineSkew()
  resetServerClock()
})

describe('a room offers the move only when the server says it replays it', () => {
  it('offers nothing until a server answer says so', () => {
    expect(serverReplaysDraftTraceSwap()).toBe(false)
  })

  it('offers it after an answer with draftTraceSwap, error answers included', async () => {
    invoke.mockResolvedValue(answer({ ok: true, rooms: [], draftTraceSwap: 1 }))
    await multiplayerRequest('list_public')
    expect(serverReplaysDraftTraceSwap()).toBe(true)

    resetServerDraftTraceSwapForTests()
    invoke.mockResolvedValue({ data: { ok: false, error: 'room-not-found', serverTime: new Date().toISOString(), draftTraceSwap: 1 }, error: null })
    await multiplayerRequest('get_room', { code: 'ABC123' })
    expect(serverReplaysDraftTraceSwap()).toBe(true)
  })

  it('takes it away after the answer of a server from before the op (an older deploy, a rollback)', async () => {
    noteServerDraftTraceSwap(1)
    // The same stamp, without the field.
    invoke.mockResolvedValue(answer({ ok: true, rooms: [], activeRooms: [] }))
    await multiplayerRequest('list_public')
    expect(serverReplaysDraftTraceSwap()).toBe(false)
  })

  it('changes nothing when no answer of the function came (network failure)', async () => {
    noteServerDraftTraceSwap(1)
    invoke.mockResolvedValue({ data: null, error: new Error('Failed to fetch') })
    const result = await multiplayerRequest('list_public')
    expect(result.ok).toBe(false)
    expect(serverReplaysDraftTraceSwap()).toBe(true)
  })

  it.each([[undefined], [null], [0], [true], ['1'], [2], [{ on: 1 }]])('reads %j as a server that does not know the move', (value) => {
    noteServerDraftTraceSwap(1)
    noteServerDraftTraceSwap(value)
    expect(serverReplaysDraftTraceSwap()).toBe(false)
  })

  it('is said by the function from its own engine bundle, on every answer', () => {
    const server = readFileSync(join(process.cwd(), 'supabase/functions/multiplayer-room/index.ts'), 'utf8')
    expect(server).toContain("const DRAFT_TRACE_SWAP = sanitizeDraftTraceOps([['s', 0, 1]]) !== null")
    // Inside the stamp every route and the top-level catch answer through.
    const stamp = server.slice(server.indexOf('const json = ('), server.indexOf('function engineScheduleDb('))
    expect(stamp).toContain('...(DRAFT_TRACE_SWAP ? { draftTraceSwap: 1 } : {}),')
    // What that line reads on this build's bundle.
    expect(sanitizeDraftTraceOps([['s', 0, 1]])).not.toBeNull()
  })
})

describe('the build before the op keeps playing rooms while the function is out first', () => {
  it.each(BUILDS_BEFORE_THE_OP)('%s is on the rollout list, so the function gives its fingerprint back to it and it sees no drift', async (fingerprint) => {
    expect(fingerprint).not.toBe(ENGINE_FINGERPRINT)
    expect(MULTIPLAYER_ROLLOUT_ENGINE_FINGERPRINTS).toContain(fingerprint)
    expect(multiplayerRolloutFingerprintCompatible(fingerprint)).toBe(true)
    // This build against a function still on that bundle: no drift, and no move offered.
    invoke.mockResolvedValue(answer({ ok: true, rooms: [], engineFingerprint: fingerprint }))
    await multiplayerRequest('list_public')
    expect(engineSkew()).toBeNull()
    expect(serverReplaysDraftTraceSwap()).toBe(false)
  })

  it('writes no move itself, and the cap of the screen leaves every draft inside the cap of a trace', () => {
    // 11 signings and the 4 re-rolls of a member next to every move the screen allows.
    expect(DRAFT_TRACE_SWAPS_MAX + 11 + 4).toBeLessThanOrEqual(DRAFT_TRACE_OPS_MAX)
  })
})
