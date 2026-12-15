import { describe, expect, it } from 'vitest'
import { spawnTimeoutMs } from './spawn-timeout'

describe('spawnTimeoutMs', () => {
  it('leaves a child 5 s less than a test of 60 s, the timeout of vitest.config.ts', () => {
    expect(spawnTimeoutMs()).toBe(55_000)
  }, 60_000)

  it('follows the timeout of the test, as the private-suite gate raises it to 10 minutes', () => {
    expect(spawnTimeoutMs()).toBe(595_000)
  }, 600_000)

  it('keeps half of a short timeout', () => {
    expect(spawnTimeoutMs()).toBe(4_000)
  }, 8_000)

  it('sets no limit for a test without one', () => {
    expect(spawnTimeoutMs()).toBeUndefined()
  }, 0)
})
