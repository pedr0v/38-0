import { CLIENT_BUILD_STALE_ERROR } from './clientBuild'
import type { MultiplayerDraftTraceOp } from './multiplayerDraft'
import { multiplayerRequest } from './multiplayerClient'
import { isExpiredMultiplayerSessionError, type MultiplayerSnapshot } from './multiplayer'

const DRAFT_PROGRESS_DEBOUNCE_MS = 1_500
const DRAFT_PROGRESS_RETRY_DELAYS_MS = [700, 1_400] as const

interface DraftSyncOptions {
  code: string
  playerId: string
  playerToken: string
  onSnapshot?: (snapshot: MultiplayerSnapshot) => void
  onError?: (error: Error) => void
}

export interface MultiplayerDraftSync {
  record(operation: MultiplayerDraftTraceOp): void
  flush(): Promise<boolean>
  reset(operations?: readonly MultiplayerDraftTraceOp[]): void
  operations(): MultiplayerDraftTraceOp[]
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export function createMultiplayerDraftSync(options: DraftSyncOptions): MultiplayerDraftSync {
  let operations: MultiplayerDraftTraceOp[] = []
  let acknowledgedCount = 0
  let generation = 0
  let timer: ReturnType<typeof setTimeout> | null = null
  let inFlight: Promise<boolean> | null = null
  let stopped = false

  const clearTimer = () => {
    if (!timer) return
    clearTimeout(timer)
    timer = null
  }

  const send = async (batch: MultiplayerDraftTraceOp[], activeGeneration: number): Promise<boolean> => {
    const picksCount = batch.reduce((count, operation) => count + (operation[0] === 'p' ? 1 : 0), 0)
    for (let attempt = 0; attempt <= DRAFT_PROGRESS_RETRY_DELAYS_MS.length; attempt++) {
      if (activeGeneration !== generation) return false
      let response
      try {
        response = await multiplayerRequest('draft_progress', {
          code: options.code,
          playerId: options.playerId,
          playerToken: options.playerToken,
          picksCount,
          draftOps: batch,
        })
      } catch (value) {
        response = { ok: false, error: value instanceof Error ? value.message : String(value) }
      }
      if (activeGeneration !== generation) return false
      if (response.ok) {
        acknowledgedCount = Math.max(acknowledgedCount, batch.length)
        if (response.snapshot) options.onSnapshot?.(response.snapshot)
        return true
      }
      const terminal = response.error === CLIENT_BUILD_STALE_ERROR || isExpiredMultiplayerSessionError(response.error)
      if (terminal || response.error === 'rate-limit' || attempt >= DRAFT_PROGRESS_RETRY_DELAYS_MS.length) {
        if (terminal) {
          stopped = true
          clearTimer()
        }
        options.onError?.(new Error(response.error ?? 'draft-progress-failed'))
        return false
      }
      await wait(DRAFT_PROGRESS_RETRY_DELAYS_MS[attempt])
    }
    return false
  }

  const flush = async (): Promise<boolean> => {
    clearTimer()
    if (stopped) return false
    while (acknowledgedCount < operations.length) {
      if (inFlight) {
        if (!(await inFlight)) return false
        continue
      }
      const activeGeneration = generation
      const batch = operations.map((operation) => [...operation] as MultiplayerDraftTraceOp)
      const request = send(batch, activeGeneration).finally(() => {
        if (inFlight === request) inFlight = null
      })
      inFlight = request
      const sent = await request
      if (!sent || activeGeneration !== generation) return false
    }
    return true
  }

  const schedule = () => {
    clearTimer()
    timer = setTimeout(() => {
      timer = null
      void flush()
    }, DRAFT_PROGRESS_DEBOUNCE_MS)
  }

  return {
    record(operation) {
      if (stopped) return
      operations.push([...operation] as MultiplayerDraftTraceOp)
      schedule()
    },
    flush,
    reset(nextOperations = []) {
      clearTimer()
      generation += 1
      stopped = false
      operations = nextOperations.map((operation) => [...operation] as MultiplayerDraftTraceOp)
      acknowledgedCount = operations.length
      inFlight = null
    },
    operations() {
      return operations.map((operation) => [...operation] as MultiplayerDraftTraceOp)
    },
  }
}
