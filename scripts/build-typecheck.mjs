// build:graph type-checks before bundling, since vite build only strips types. CI checks the tree
// once in its own types job and sets CI_TYPES_CHECKED=1 on the build, so the build does not run
// the same tsc -b again (twice, with the main reference the build composes).
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'

if (process.env.CI_TYPES_CHECKED === '1') {
  console.log('[build] CI_TYPES_CHECKED=1: the CI types job checks this tree, skipping tsc -b')
} else {
  const tsc = createRequire(import.meta.url).resolve('typescript/bin/tsc')
  const { status, error } = spawnSync(process.execPath, [tsc, '-b'], { stdio: 'inherit' })
  if (error) throw error
  process.exitCode = status ?? 1
}
