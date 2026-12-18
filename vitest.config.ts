import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import { championsPoolAsJson } from './vitest.champions-json'
import { DurationShardSequencer } from './vitest.shard-sequencer'

// The engine tests run hundreds of full simulated seasons, so each test needs room to breathe.
// Screen tests (*.test.tsx) opt into jsdom via a per-file `@vitest-environment jsdom` docblock;
// the engine tests stay in the fast default node environment.
export default defineConfig({
  plugins: [react(), championsPoolAsJson()],
  test: {
    include: ['tests/**/*.test.{ts,tsx}'],
    setupFiles: ['./vitest.setup.ts'],
    testTimeout: 60_000,
    hookTimeout: 60_000,
    sequence: { sequencer: DurationShardSequencer },
  },
})
