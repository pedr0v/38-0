// The upload half of `npm run replay-pools:upload` (scripts/build-engine-bundle.mjs).
//
// `v8/<group>.json` is the alias the v8 rooms of catalog revision A (`v8-legacy`) still read while
// the immutable `v8/revisions/...` objects are not in Storage: multiplayer-room accepts it only when
// the sha256 of its `pools` is A's digest (supabase/functions/_shared/legacyCatalogV8.generated.ts).
// An alias with other squads would make every v8 room of that group fail at start_draft and at the
// draft timeout (`draft-verifier-unavailable`). So the v8 alias is frozen: the upload checks every
// v8 object against A before it touches Storage, and refuses the whole upload on any difference.
// New squads for v8 are a new catalog revision, with its own immutable keys, never this alias.
// An alias that already is A in Storage is left as it is: writing it again would only change its
// `generatedAt`, on an object the rooms in production are reading.
import { createHash } from 'node:crypto'

// The engine generation whose alias is pinned by catalog revision A.
export const PINNED_ALIAS_ENGINE_VERSION = 8

const PINNED_ALIAS_PREFIX = `v${PINNED_ALIAS_ENGINE_VERSION}/`

// The group of a `v8/<group>.json` path, null for a path of another version.
function pinnedAliasGroup(objectPath) {
  return objectPath.startsWith(PINNED_ALIAS_PREFIX) ? objectPath.slice(PINNED_ALIAS_PREFIX.length).replace(/\.json$/, '') : null
}

/** sha256 (hex) of the `pools` of an exported file: replayPoolContentHash in _shared/replayPoolHash.ts. */
export function replayPoolBodyDigest(body) {
  const payload = JSON.parse(body)
  return poolsDigest(payload.pools)
}

function poolsDigest(pools) {
  return createHash('sha256').update(JSON.stringify(pools)).digest('hex')
}

/**
 * The v8 objects of an upload that are not A, one line each, and A's groups the upload lacks.
 * `exports` are the items of exportReplayPools(); `digests` is LEGACY_V8_DIGESTS.
 */
export function pinnedAliasDrift(exports, digests) {
  const prefix = PINNED_ALIAS_PREFIX
  const pinned = exports.filter((item) => pinnedAliasGroup(item.objectPath) !== null)
  if (pinned.length === 0) return []
  const problems = []
  const seen = new Set()
  for (const item of pinned) {
    const group = pinnedAliasGroup(item.objectPath)
    seen.add(group)
    if (item.objectPath !== `${prefix}${group}.json` || group.includes('/')) {
      problems.push(`${item.objectPath}: not an alias path of v${PINNED_ALIAS_ENGINE_VERSION}`)
      continue
    }
    if (!Object.hasOwn(digests, group)) {
      problems.push(`${item.objectPath}: group not in catalog revision A`)
      continue
    }
    let payload
    try {
      payload = JSON.parse(item.body)
    } catch {
      problems.push(`${item.objectPath}: not JSON`)
      continue
    }
    if (payload?.engineVersion !== PINNED_ALIAS_ENGINE_VERSION || payload?.pool !== group) {
      problems.push(`${item.objectPath}: header is not engineVersion ${PINNED_ALIAS_ENGINE_VERSION}, pool ${group}`)
      continue
    }
    const actual = poolsDigest(payload.pools)
    if (actual !== digests[group]) problems.push(`${item.objectPath}: pools digest ${actual}, A has ${digests[group]}`)
  }
  for (const group of Object.keys(digests)) {
    if (!seen.has(group)) problems.push(`${prefix}${group}.json: missing from the upload`)
  }
  return problems
}

/** Throws before any write when a v8 object of the upload is not A. */
export function assertPinnedAliasUnchanged(exports, digests) {
  const problems = pinnedAliasDrift(exports, digests)
  if (problems.length === 0) return
  throw new Error([
    `Refusing to upload: the v${PINNED_ALIAS_ENGINE_VERSION} alias is pinned to catalog revision A (v8-legacy) and this export differs.`,
    ...problems.map((line) => `  ${line}`),
    'Nothing was written. A v8 squad change is a new catalog revision with immutable keys; do not',
    'edit LEGACY_V8_DIGESTS and do not overwrite the alias (docs/immutable-pool-compat.md).',
  ].join('\n'))
}

// Catalog revision B (`v8-league-positions`) has no alias: each of its registered groups is one
// immutable object, `v8/revisions/<revision>/<group>-<digest>.json`, whose digest is frozen in
// POSITION_V8_DIGESTS (supabase/functions/_shared/positionCatalogV8.generated.ts). The rooms pinned
// to B read exactly that key and check that digest, so the export of B must produce those objects
// and nothing else. Other squads or another rule for a registered group are a new revision, with
// its own id and manifest: the export refuses them and no script writes the manifest.

// Revision C (`v8-bundesliga-history`) follows the same rule with its own manifest,
// BUNDESLIGA_HISTORY_V8_DIGESTS (_shared/bundesligaHistoryCatalogV8.generated.ts): one object, the
// Bundesliga room. Each revision is named in the messages by its letter and its manifest.
const CATALOG_REVISION_LABELS = {
  'v8-league-positions': { letter: 'B', manifest: 'POSITION_V8_DIGESTS', doc: 'docs/league-positions-rollout.md' },
  'v8-bundesliga-history': { letter: 'C', manifest: 'BUNDESLIGA_HISTORY_V8_DIGESTS', doc: 'docs/bundesliga-history-rollout.md' },
  'v8-sudamericana-expansion': { letter: 'D', manifest: 'SUDAMERICANA_EXPANSION_V8_DIGESTS', doc: 'docs/sudamericana-pool-cutover.md' },
  'v8-bundesliga-positions': { letter: 'E', manifest: 'BUNDESLIGA_POSITIONS_V8_DIGESTS', doc: 'docs/bundesliga-effective-positions.md' },
}

function catalogRevisionLabel(revision) {
  if (!Object.hasOwn(CATALOG_REVISION_LABELS, revision)) throw new Error(`Unknown catalog revision ${revision}: no immutable manifest`)
  return CATALOG_REVISION_LABELS[revision]
}

/** The immutable key of one group of a catalog revision: catalogPoolPath in _shared/catalogReplayPool.ts. */
export function catalogRevisionObjectPath(revision, group, digest) {
  return `v${PINNED_ALIAS_ENGINE_VERSION}/revisions/${revision}/${group}-${digest}.json`
}

/**
 * The objects of an export of catalog revision B that are not B, one line each: a registered group
 * that is missing or exported twice, a wrong header, a digest that is not the manifest's, an object
 * off its immutable key, and any object of a group the manifest does not register.
 * `exports` are the items of exportReplayPools(); `digests` is POSITION_V8_DIGESTS.
 */
export function positionCatalogDrift(exports, digests, revision) {
  const { letter } = catalogRevisionLabel(revision)
  const problems = []
  const seen = new Set()
  for (const item of exports) {
    const group = item.group
    if (!Object.hasOwn(digests, group)) {
      problems.push(`${item.objectPath}: group ${group} is not registered in catalog revision ${letter} (${revision})`)
      continue
    }
    if (seen.has(group)) {
      problems.push(`${item.objectPath}: a second object for ${group}`)
      continue
    }
    seen.add(group)
    let payload
    try {
      payload = JSON.parse(item.body)
    } catch {
      problems.push(`${item.objectPath}: not JSON`)
      continue
    }
    if (payload?.engineVersion !== PINNED_ALIAS_ENGINE_VERSION || payload?.pool !== group) {
      problems.push(`${item.objectPath}: header is not engineVersion ${PINNED_ALIAS_ENGINE_VERSION}, pool ${group}`)
      continue
    }
    const actual = poolsDigest(payload.pools)
    if (actual !== digests[group]) {
      problems.push(`${item.objectPath}: pools digest ${actual}, ${letter} has ${digests[group]}`)
      continue
    }
    const expectedPath = catalogRevisionObjectPath(revision, group, digests[group])
    if (item.objectPath !== expectedPath) problems.push(`${item.objectPath}: not the immutable key of ${group}, ${expectedPath}`)
  }
  for (const group of Object.keys(digests)) {
    if (!seen.has(group)) problems.push(`${catalogRevisionObjectPath(revision, group, digests[group])}: missing from the export`)
  }
  return problems
}

/** Throws before any file is written when the export of a catalog revision (B, C, D) is not its manifest. */
export function assertPositionCatalogUnchanged(exports, digests, revision) {
  const { letter, manifest, doc } = catalogRevisionLabel(revision)
  const problems = positionCatalogDrift(exports, digests, revision)
  if (problems.length === 0) return
  throw new Error([
    `Refusing to export catalog revision ${letter} (${revision}): its objects differ from ${manifest}.`,
    ...problems.map((line) => `  ${line}`),
    'Nothing was written. A different object or rule is a new catalog revision with its own id and',
    `manifest; do not edit ${manifest} (${doc}).`,
  ].join('\n'))
}

// Match what multiplayer-room checks: version, group and the digest of pools, not generatedAt.
function isPinnedAliasOfA(body, group, digest) {
  try {
    const payload = JSON.parse(body)
    return payload?.engineVersion === PINNED_ALIAS_ENGINE_VERSION && payload?.pool === group
      && poolsDigest(payload.pools) === digest
  } catch {
    return false
  }
}

/**
 * Checks the local export before Storage access. Reads all v8 aliases before writing any objects;
 * only missing aliases are inserted. The other versions are uploaded as before, without a read.
 * storage.read returns null only if the object is missing. Returns the paths actually written.
 * @param {*} exports
 * @param {{ digests: *, storage: *, log?: (line: string) => void }} options
 */
export async function uploadReplayPoolExports(exports, { digests, storage, log = () => {} }) {
  assertPinnedAliasUnchanged(exports, digests)
  await storage.ensureBucket()
  const pending = []
  for (const item of exports) {
    const group = pinnedAliasGroup(item.objectPath)
    if (group !== null) {
      const stored = await storage.read(item.objectPath)
      if (stored !== null) {
        if (!isPinnedAliasOfA(stored, group, digests[group])) {
          throw new Error(`Refusing to upload: ${item.objectPath} in Storage is not catalog revision A. No objects were written.`)
        }
        log(`unchanged ${item.objectPath}: Storage already has catalog revision A`)
        continue
      }
    }
    pending.push({ ...item, upsert: group === null })
  }
  const written = []
  for (const item of pending) {
    await storage.upload(item.objectPath, item.body, item.upsert)
    written.push(item.objectPath)
  }
  return written
}
