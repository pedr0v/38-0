// The findings of Knip, for scripts/ci-metrics.mjs. Knip exits 2 when it cannot write the file of its
// own JSON reporter; this one only warns.
import { writeRaw } from './ci-metrics-raw.mjs'

export default ({ report, issues }) => writeRaw('knip', { report, issues })
