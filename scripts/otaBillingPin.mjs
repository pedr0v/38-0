// The billing/paywall SHA pin used by `ota:verify` for release diagnostics.
//
// `billingFiles` in release/last-reviewed.json maps each source file that decides what the apps show
// or sell for money to a SHA-256 from the reviewed native release.
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

export const BILLING_PIN_FILE = 'release/last-reviewed.json'

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')

function readPinnedFiles(root, pinFile) {
  return JSON.parse(readFileSync(join(root, pinFile), 'utf8')).billingFiles
}

// Every pinned file whose bytes no longer match its SHA, in pin order. A pinned file that is gone
// (renamed or split) is drift too, with `actual: null`: whatever replaced it was never pinned.
// `expected: null` pins a file the approved binary does not have (it came later): it matches only
// while the file is absent, so any copy of it in a bundle is drift until the next store pin.
/** @param {{ root: string, pinFile?: string, baselineSha?: string }} options */
export function findBillingPinDrift({ root, pinFile = BILLING_PIN_FILE, baselineSha }) {
  const pin = readPinnedFiles(root, pinFile)
  const drift = pinDrift(pin, (file) => {
    const path = join(root, file)
    return existsSync(path) ? sha256(readFileSync(path)) : null
  })
  return baselineSha === undefined ? drift : [...drift, ...referencePinDrift(root, pin, baselineSha)]
}

function pinDrift(pin, actualDigest) {
  return Object.entries(pin)
    .map(([file, expected]) => ({ file, expected, actual: actualDigest(file) }))
    .filter(({ expected, actual }) => actual !== expected)
}

function referencePinDrift(root, pin, baselineSha) {
  if (!/^[a-f0-9]{40}$/.test(baselineSha)) throw new Error('Invalid Play reference SHA')
  const git = (...args) => execFileSync('git', args, { cwd: root })
  git('merge-base', '--is-ancestor', baselineSha, 'refs/remotes/origin/main')
  const entries = git('ls-tree', '-rz', baselineSha, '--', ...Object.keys(pin)).toString().split('\0').filter(Boolean)
  const blobs = new Map(entries.map((entry) => {
    const [header, file] = entry.split('\t')
    const [mode, type, oid] = header.split(' ')
    if (type !== 'blob' || !['100644', '100755'].includes(mode)) throw new Error(`Invalid Play reference billing source: ${file}`)
    return [file, oid]
  }))
  return pinDrift(pin, (file) => blobs.has(file) ? sha256(git('cat-file', 'blob', blobs.get(file))) : null)
    .map((entry) => ({ ...entry, graph: 'Play reference' }))
}

// How `ota:verify` names a drifted file: a pinned file that is gone, and one the approved binary does
// not have, read differently from an edit of a reviewed file.
/** @param {{ file: string, expected: string | null, actual: string | null, graph?: string }} drift */
export function pinDriftLabel({ file, expected, actual, graph }) {
  const status = !actual ? ' (missing)' : !expected ? ' (not in the reviewed release)' : ''
  return file + status + (graph ? ` [${graph}]` : '')
}
