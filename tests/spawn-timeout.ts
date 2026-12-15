import { getCurrentTest } from 'vitest/suite'

/** The `testTimeout` of vitest.config.ts, for a call made outside a test. */
const CONFIG_TEST_TIMEOUT_MS = 60_000
/** Kept between the kill of a stuck child and the end of the test, so the test fails with the child's output. */
const MARGIN_MS = 5_000

/**
 * The `--testTimeout` and `--hookTimeout` of the private-suite gate. A test or hook that sets its own
 * timeout overrides those flags, so one that waits on a slow child process sets this instead of a
 * smaller number, and the gate's 10 minutes reach the child.
 */
export const SLOW_CHILD_TIMEOUT_MS = 600_000

/**
 * The `timeout` of a child process a test starts with spawnSync: the timeout of the test that runs it,
 * less a margin. That is 55 s under vitest.config.ts and 595 s in the private-suite gate, which runs
 * vitest with --testTimeout=600000. A fixed 50 s killed a slow but healthy script on a loaded machine
 * long before the gate's 10 minutes, and spawnSync blocks the worker, so the test's own timeout cannot
 * stop the child sooner. `undefined` (no limit) for a test that has none.
 *
 * A hook has no current test: pass its timeout as `hookTimeout`, or the child gets the config's 55 s.
 */
export function spawnTimeoutMs(hookTimeout?: number): number | undefined {
  const testTimeout = getCurrentTest()?.timeout ?? hookTimeout ?? CONFIG_TEST_TIMEOUT_MS
  if (!Number.isFinite(testTimeout) || testTimeout <= 0) return undefined
  return Math.max(testTimeout - MARGIN_MS, Math.ceil(testTimeout / 2))
}
