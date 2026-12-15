import { getCurrentTest } from 'vitest/suite'

/** The `testTimeout` of vitest.config.ts, for a call made outside a test. */
const CONFIG_TEST_TIMEOUT_MS = 60_000
/** Kept between the kill of a stuck child and the end of the test, so the test fails with the child's output. */
const MARGIN_MS = 5_000

/**
 * The `timeout` of a child process a test starts with spawnSync: the timeout of the test that runs it,
 * less a margin. That is 55 s under vitest.config.ts and 595 s in the private-suite gate, which runs
 * vitest with --testTimeout=600000. A fixed 50 s killed a slow but healthy script on a loaded machine
 * long before the gate's 10 minutes, and spawnSync blocks the worker, so the test's own timeout cannot
 * stop the child sooner. `undefined` (no limit) for a test that has none.
 */
export function spawnTimeoutMs(): number | undefined {
  const testTimeout = getCurrentTest()?.timeout ?? CONFIG_TEST_TIMEOUT_MS
  if (!Number.isFinite(testTimeout) || testTimeout <= 0) return undefined
  return Math.max(testTimeout - MARGIN_MS, Math.ceil(testTimeout / 2))
}
