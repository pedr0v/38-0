// The raw files that the CI tools leave for scripts/ci-metrics.mjs, in CI_METRICS_DIR. They stay on
// the runner. Without that variable (any run outside CI) nothing is written.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * Writes a raw file. A failure here must never change the result of the check that calls it.
 * @param {string} name
 * @param {unknown} data
 */
export function writeRaw(name, data) {
  const dir = process.env.CI_METRICS_DIR
  if (!dir) return
  try {
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, `${name}.json`), JSON.stringify(data))
  } catch (error) {
    console.warn(`ci-metrics: ${name} not recorded (${error.code ?? error.name})`)
  }
}
