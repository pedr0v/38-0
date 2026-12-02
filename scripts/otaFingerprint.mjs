// Read ENGINE_FINGERPRINT out of the generated module without spinning up a bundler.
//
// scripts/ota.mjs needs the value the SHIPPING bundle carries, which is the committed generated
// file — not a freshly recomputed hash. Recomputing would happily paper over the exact failure this
// is meant to catch: a dist built before someone changed the engine and forgot to rebuild.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const GENERATED = 'src/engine/engineFingerprint.generated.ts'

export function ENGINE_FINGERPRINT_FROM_SOURCE(root) {
  const source = readFileSync(join(root, GENERATED), 'utf8')
  const match = source.match(/ENGINE_FINGERPRINT\s*:\s*string\s*=\s*'([0-9a-f]{64})'/)
  if (!match) {
    throw new Error(`could not read ENGINE_FINGERPRINT from ${GENERATED} — run: npm run build:engine-bundle`)
  }
  return match[1]
}
