// The JSON report of Vitest, for scripts/ci-metrics.mjs. Vitest fails a green run when its own JSON
// reporter cannot write the file; this one only warns.
import { JsonReporter } from 'vitest/node'
import { writeRaw } from './ci-metrics-raw.mjs'

export default class CiReporter extends JsonReporter {
  async writeReport(report) {
    writeRaw(`vitest-${process.env.CI_METRICS_ATTEMPT ?? 1}`, JSON.parse(report))
  }
}
