import { join } from 'node:path'
import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import { championsPoolAsJson } from './vitest.champions-json'
import { DurationShardSequencer } from './vitest.shard-sequencer'

// CI also wants a JSON report, for scripts/ci-metrics.mjs. Naming a reporter drops the two that Vitest
// picks by itself on Actions, so they are named too.
const metricsDir = process.env.CI_METRICS_DIR
const reporters = metricsDir
  ? { reporters: ['default', 'github-actions', ['json', { outputFile: join(metricsDir, `vitest-${process.env.CI_METRICS_ATTEMPT ?? 1}.json`) }]] }
  : {}

// The engine tests run hundreds of full simulated seasons, so each test needs room to breathe.
// Screen tests (*.test.tsx) opt into jsdom via a per-file `@vitest-environment jsdom` docblock;
// the engine tests stay in the fast default node environment.
export default defineConfig({
  plugins: [react(), championsPoolAsJson()],
  // Edge Functions load the Sentry SDK by its Deno npm: specifier; the jsdom transform must still resolve it.
  resolve: { alias: [{ find: /^npm:@sentry\/deno@10\.78\.2$/, replacement: '@sentry/deno' }] },
  test: {
    include: ['tests/**/*.test.{ts,tsx}'],
    setupFiles: ['./vitest.setup.ts'],
    testTimeout: 60_000,
    hookTimeout: 60_000,
    sequence: { sequencer: DurationShardSequencer },
    ...reporters,
  },
})
