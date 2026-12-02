// Docker availability probe of db:verify (scripts/verify-migrations.mjs).
//
// A developer machine gets one short try: a stopped Docker must answer "skipped" at once.
// A CI runner gets several longer tries. Its Docker daemon is always installed, but it can take
// more than 5 s to answer `docker info` right after the job starts, and a single short try
// turned that into a red `db` check that had nothing to do with the diff.

export const LOCAL_DOCKER_CHECK = Object.freeze({
  attempts: 1,
  timeoutMs: 5_000,
  waitMs: 0,
  logAttempts: false,
})

export const CI_DOCKER_CHECK = Object.freeze({
  attempts: 5,
  timeoutMs: 20_000,
  waitMs: 3_000,
  logAttempts: true,
})

export function isCi(env) {
  const value = env.CI
  return typeof value === 'string' && value !== '' && value !== 'false' && value !== '0'
}

export function dockerCheckPlan(env) {
  return isCi(env) ? CI_DOCKER_CHECK : LOCAL_DOCKER_CHECK
}

function seconds(ms) {
  return `${(ms / 1000).toFixed(1)} s`
}

function firstLine(text) {
  return text.split('\n').map((line) => line.trim()).find(Boolean) ?? ''
}

function describeFailure(result, timeoutMs) {
  if (result.error?.code === 'ETIMEDOUT') return `no answer within ${seconds(timeoutMs)}`
  if (result.error) return `could not run docker (${result.error.code ?? result.error.message})`
  const detail = firstLine(`${result.stderr ?? ''}\n${result.stdout ?? ''}`)
  const status = `exit code ${result.status ?? 'unknown'}`
  return detail ? `${status}: ${detail}` : status
}

// A missing binary does not appear by waiting.
function canRetry(result) {
  return result.error?.code !== 'ENOENT'
}

export function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

// `run(timeoutMs)` runs `docker info` once and returns the spawnSync result.
// Returns the last result, so the caller reports the real Docker error when every try fails.
export function checkDocker({
  run,
  plan,
  sleep = sleepSync,
  log = console.log,
  now = Date.now,
}) {
  let result = null
  for (let attempt = 1; attempt <= plan.attempts; attempt += 1) {
    const startedAt = now()
    result = run(plan.timeoutMs)
    const label = `Docker check ${attempt}/${plan.attempts}`
    const took = seconds(now() - startedAt)

    if (result.status === 0) {
      if (plan.logAttempts) {
        const version = firstLine(result.stdout ?? '')
        log(`${label}: Docker ${version || 'daemon'} answered in ${took}.`)
      }
      return { ok: true, attempts: attempt, result }
    }

    const last = attempt === plan.attempts || !canRetry(result)
    if (plan.logAttempts) {
      const next = last ? 'Giving up.' : `Trying again in ${seconds(plan.waitMs)}.`
      log(`${label}: ${describeFailure(result, plan.timeoutMs)} (after ${took}). ${next}`)
    }
    if (last) return { ok: false, attempts: attempt, result }
    sleep(plan.waitMs)
  }
  throw new Error('The Docker check plan needs at least one attempt.')
}
