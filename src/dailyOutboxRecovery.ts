import {
  nextPendingDailyRecoveryDelay,
  onDailySubmissionDeferred,
  recoverPendingDailySubmission,
  releaseOfflineDailySubmissions,
} from './dailyLeaderboard'
import { onlineNow } from './network'
import { subscribeConnection } from './useOnline'

const START_DELAY_MS = 750
/** A batch sends at most three results, so this is also the limit of three calls per window. */
const BATCH_WINDOW_MS = 30_000
/**
 * The longest delay a failure sets. A device clock set back can leave a time weeks away, and
 * setTimeout fires at once above 2^31 - 1 ms, which would arm it again without end.
 */
const MAX_DELAY_MS = 60 * 60_000

/**
 * Sends the Daily results left in the outbox of `userId` again, each at its own time, until the
 * returned function is called. There is one timer, set for the next result that is due, and none
 * while the outbox is empty: a send that fails sets it, and so does the connection coming back.
 */
export function startDailyOutboxRecovery(userId: string): () => void {
  let stopped = false
  let sending = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let notBefore = Date.now() + START_DELAY_MS

  const arm = () => {
    if (stopped || sending) return
    clearTimeout(timer)
    const delay = nextPendingDailyRecoveryDelay(userId)
    if (delay === null) return
    // Capped by the window itself, so a device clock set back does not hold the outbox.
    const pause = Math.min(BATCH_WINDOW_MS, notBefore - Date.now())
    timer = setTimeout(() => { void sendBatch() }, Math.max(Math.min(delay, MAX_DELAY_MS), pause))
  }

  const sendBatch = async () => {
    sending = true
    try {
      await recoverPendingDailySubmission(userId)
    } finally {
      sending = false
      notBefore = Date.now() + BATCH_WINDOW_MS
      arm()
    }
  }

  const stopDeferred = onDailySubmissionDeferred((owner) => { if (owner === userId) arm() })
  const stopConnection = subscribeConnection(() => {
    if (!onlineNow()) return
    releaseOfflineDailySubmissions(userId)
    arm()
  })
  arm()

  return () => {
    stopped = true
    clearTimeout(timer)
    stopDeferred()
    stopConnection()
  }
}
