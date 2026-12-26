// The raw files that the CI tools leave for scripts/ci-metrics.mjs, in CI_METRICS_DIR. They stay on
// the runner. Without that variable (any run outside CI) nothing is written.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** The path of a raw file, in a folder that exists, or null when no metrics are collected. */
export function rawPath(name) {
  const dir = process.env.CI_METRICS_DIR
  if (!dir) return null
  try {
    mkdirSync(dir, { recursive: true })
    return join(dir, `${name}.json`)
  } catch (error) {
    console.warn(`ci-metrics: ${name} not recorded (${error.code ?? error.name})`)
    return null
  }
}

/**
 * Writes a raw file. A failure here must never change the result of the check that calls it.
 * @param {string} name
 * @param {unknown} data
 */
export function writeRaw(name, data) {
  const path = rawPath(name)
  if (!path) return
  try {
    writeFileSync(path, JSON.stringify(data))
  } catch (error) {
    console.warn(`ci-metrics: ${name} not recorded (${error.code ?? error.name})`)
  }
}
