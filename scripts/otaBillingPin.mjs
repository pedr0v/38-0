// The billing/paywall SHA pin that `ota:verify` enforces, kept apart from the CLI so a test can run
// the real check against a fixture tree.
//
// `billingFiles` in release/last-reviewed.json maps each source file that decides what the apps show
// or sell for money to a SHA-256. Those files travel as plain JS inside the OTA zip, so without the
// pin a bundle could put a PIX or web-checkout CTA back into the iOS app after store review.
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

export const BILLING_PIN_FILE = 'release/last-reviewed.json'
export const ALLOW_BILLING_CHANGE = '--allow-billing-change'

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')

function readPinnedFiles(root, pinFile) {
  return JSON.parse(readFileSync(join(root, pinFile), 'utf8')).billingFiles
}

// Every pinned file whose bytes no longer match its SHA, in pin order. A pinned file that is gone
// (renamed or split) is drift too, with `actual: null`: whatever replaced it was never pinned.
// `expected: null` pins a file the approved binary does not have (it came later): it matches only
// while the file is absent, so any copy of it in a bundle is drift until the next store pin.
export function findBillingPinDrift({ root, pinFile = BILLING_PIN_FILE }) {
  return pinDrift(readPinnedFiles(root, pinFile), (file) => {
    const path = join(root, file)
    return existsSync(path) ? sha256(readFileSync(path)) : null
  })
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

// The pinned files a release lets through: `--allow-billing-change=<file>[,<file>...]`, repeatable.
// The bare flag used to switch the whole pin off, so one reviewed edit carried every other drifted
// file into the bundle with it. It is refused now, and so is a flag that names no file.
export function parseBillingAllowance(args) {
  /** @type {string[]} */
  const files = []
  for (const arg of args) {
    if (arg === ALLOW_BILLING_CHANGE) {
      throw new Error([
        `${ALLOW_BILLING_CHANGE} needs the pinned files it lets through. The bare flag used to switch the`,
        'whole billing pin off, so one reviewed edit carried every other drifted file with it.',
        'Name each file whose change was reviewed for the apps:',
        `  ${ALLOW_BILLING_CHANGE}=src/screens/Benefits.tsx[,<file>...]   (repeatable)`,
        'The pin stays on for every file not named.',
      ].join('\n'))
    }
    if (!arg.startsWith(`${ALLOW_BILLING_CHANGE}=`)) continue
    const named = arg.slice(ALLOW_BILLING_CHANGE.length + 1).split(',').map((file) => file.trim()).filter(Boolean)
    if (!named.length) {
      throw new Error(`${arg} names no file. Name each pinned file whose change was reviewed: ${ALLOW_BILLING_CHANGE}=<file>[,<file>...]`)
    }
    for (const file of named) if (!files.includes(file)) files.push(file)
  }
  return files
}

// What `ota:verify` decides for the files an allowance names: drift in a named file is let through,
// drift in any other pinned file still blocks the bundle. A name that is not pinned and a pinned file
// that did not change come back too, for the caller to refuse: the allowance must say exactly which
// reviewed edits the bundle carries, so a typo, or a name left over from an older release, never
// lets a later edit of that file through unread.
/** @param {{ root: string, allowed?: string[], pinFile?: string, baselineSha?: string }} options */
export function checkBillingPin({ root, allowed = [], pinFile = BILLING_PIN_FILE, baselineSha }) {
  const pin = readPinnedFiles(root, pinFile)
  const pinned = Object.keys(pin)
  const drift = findBillingPinDrift({ root, pinFile })
  if (baselineSha) drift.push(...referencePinDrift(root, pin, baselineSha))
  const named = new Set(allowed)
  const drifted = new Set(drift.map(({ file }) => file))
  return {
    pinned,
    allowedDrift: drift.filter(({ file }) => named.has(file)),
    blocking: drift.filter(({ file }) => !named.has(file)),
    notPinned: allowed.filter((file) => !pinned.includes(file)),
    unchanged: allowed.filter((file) => pinned.includes(file) && !drifted.has(file)),
  }
}
