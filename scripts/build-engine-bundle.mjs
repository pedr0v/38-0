import { existsSync, readFileSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { Buffer } from 'node:buffer'
import { pathToFileURL } from 'node:url'
import { build } from 'vite'
import {
  computeEngineFingerprint,
  GENERATED_FINGERPRINT_FILE,
  renderGeneratedFingerprintModule,
} from './engineFingerprint.mjs'
import { assertPositionCatalogUnchanged, uploadReplayPoolExports } from './build-engine-bundle-upload.mjs'

const root = resolve(import.meta.dirname, '..')
const bucketName = 'replay-pools'
const replayPoolGroups = [
  'br', 'en', 'wc', 'lib', 'ch', 'euro', 'season',
  'multi-brasileirao', 'multi-brasileirao_knockout', 'multi-copadobrasil', 'multi-brasileirao2026', 'multi-english', 'multi-selecoes', 'multi-wc2026', 'multi-champions', 'multi-libertadores', 'multi-euro', 'multi-copaamerica', 'multi-clubworldcup', 'multi-bundesliga', 'multi-seriea', 'multi-ligue1', 'multi-ligamx', 'multi-argentina', 'multi-mls', 'multi-sudamericana', 'multi-weekend',
]

const args = process.argv.slice(2)
const flags = new Set(args.filter((arg) => arg.startsWith('--') && !arg.includes('=')))

function valueArg(name, fallback) {
  const prefix = `${name}=`
  const found = args.find((arg) => arg.startsWith(prefix))
  return found ? found.slice(prefix.length) : fallback
}

function usage() {
  console.log([
    'Usage:',
    '  npm run build:engine-bundle',
    '  npm run replay-pools:upload',
    '',
    'Options:',
    `  --skip-engine              Do not rebuild supabase/functions/_shared/engineBundle.mjs`,
    `                             nor regenerate ${GENERATED_FINGERPRINT_FILE}.`,
    '  --export-replay-pools      Export minified replay pool JSON to a local directory.',
    '  --upload-replay-pools      Export and upload replay pool JSON to Supabase Storage.',
    '  --positions-catalog        Export the immutable v8 objects of catalog revision B locally (never',
    '                             uploads): only the groups POSITION_V8_DIGESTS registers, and only',
    '                             when each digest is the manifest\'s. On any difference nothing is',
    '                             written and the command fails: a different object is a new revision.',
    '  --catalog-revision=<id>    The same for any revision with a manifest: v8-league-positions (B) or',
    '                             v8-bundesliga-history (C, BUNDESLIGA_HISTORY_V8_DIGESTS: the Bundesliga room),',
    '                             v8-sudamericana-expansion (D, SUDAMERICANA_EXPANSION_V8_DIGESTS: the Sudamericana room).',
    '                             v8-bundesliga-positions (E, BUNDESLIGA_POSITIONS_V8_DIGESTS: the Bundesliga room).',
    '  --out-dir=<path>           Local export directory. Defaults to the OS temp dir.',
    '  --engine-version=<n,...>   Versions to export or upload. Export defaults to every version this',
    '                             build plays (v7 from src/data/v7, and ENGINE_VERSION); upload defaults',
    '                             to ENGINE_VERSION (the older objects in Storage are the ones that',
    '                             version shipped with).',
    '',
    'Upload requires SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY. The script creates',
    `the private "${bucketName}" bucket when it is missing and uploads v{version}/{pool}.json.`,
    'The v8 objects are the alias of catalog revision A: the upload refuses, before any write, an',
    'export whose v8 pools differ from LEGACY_V8_DIGESTS (scripts/build-engine-bundle-upload.mjs).',
    'The upload inserts only missing v8 aliases and refuses to replace an existing alias.',
    '',
    `Building the engine also regenerates ${GENERATED_FINGERPRINT_FILE}, a content hash over the`,
    'bundle module graph plus src/data/squads/**. The replay verifiers use it to fail open on skew.',
  ].join('\n'))
}

if (flags.has('--help') || flags.has('-h')) {
  usage()
  process.exit(0)
}

function poolKey(league, isCup) {
  return `${league}:${isCup ? 'cup' : 'base'}`
}

function replayPlayer(player) {
  return {
    name: player.name,
    pos: player.pos,
    overall: player.overall,
    facts: player.facts?.legado === undefined ? {} : { legado: player.facts.legado },
  }
}

function replaySquad(squad) {
  return {
    id: squad.id,
    year: squad.year,
    club: squad.club,
    shortName: squad.shortName,
    title: squad.title,
    titleType: squad.titleType,
    ...(squad.league ? { league: squad.league } : {}),
    ...(squad.cupOnly ? { cupOnly: squad.cupOnly } : {}),
    colors: squad.colors,
    players: squad.players.map(replayPlayer),
  }
}

async function buildEngineBundle() {
  // Rebuild this bundle whenever src/engine behavior changes. The verifier also checks
  // ENGINE_VERSION, so stale deployed bundles leave rows unverified instead of rejecting them.
  const result = await build({
    root,
    configFile: false,
    publicDir: false,
    build: {
      ssr: resolve(root, 'supabase/functions/_shared/engineBundle.entry.ts'),
      outDir: resolve(root, 'supabase/functions/_shared'),
      emptyOutDir: false,
      minify: false,
      sourcemap: false,
      target: 'es2022',
      rollupOptions: {
        output: {
          entryFileNames: 'engineBundle.mjs',
          format: 'es',
          codeSplitting: false,
        },
      },
    },
  })

  // The module graph is the fingerprint's input list. Reading it from rollup keeps the list
  // self-maintaining: a new transitive import is fingerprinted the day it lands, with nobody
  // remembering to widen a glob.
  const outputs = Array.isArray(result) ? result[0].output : result.output
  const chunk = outputs.find((entry) => entry.type === 'chunk')
  if (!chunk) throw new Error('engine bundle build produced no chunk')
  return chunk.moduleIds ?? []
}

// Two passes, by construction: the first learns the module graph, the second inlines the
// fingerprint computed from it. It converges because the generated file is excluded from its own
// input set — see scripts/engineFingerprint.mjs.
async function buildEngineBundleWithFingerprint() {
  const generatedPath = join(root, GENERATED_FINGERPRINT_FILE)

  // Bootstrap: the entry imports this module, so it has to resolve before the first build.
  if (!existsSync(generatedPath)) {
    await writeFile(generatedPath, renderGeneratedFingerprintModule(''))
  }

  const moduleIds = await buildEngineBundle()
  const { fingerprint, inputs } = computeEngineFingerprint({ root, moduleIds })

  const nextSource = renderGeneratedFingerprintModule(fingerprint)
  const currentSource = existsSync(generatedPath) ? readFileSync(generatedPath, 'utf8') : null
  if (currentSource !== nextSource) {
    await writeFile(generatedPath, nextSource)
    // Only the changed case needs a second pass; otherwise the bundle already carries this value.
    await buildEngineBundle()
  }

  console.log(`engine fingerprint ${fingerprint} (${inputs.length} input files)`)
}

// The export of an immutable catalog revision: `--positions-catalog` is B (`v8-league-positions`),
// `--catalog-revision=<id>` any revision with a manifest (C is `v8-bundesliga-history`, D
// `v8-sudamericana-expansion`).
const catalogRevisionArg = valueArg('--catalog-revision', null)
if (flags.has('--positions-catalog') && catalogRevisionArg !== null) throw new Error('--positions-catalog is --catalog-revision=v8-league-positions: pass one of them')
const exportRevisionId = flags.has('--positions-catalog') ? 'v8-league-positions' : catalogRevisionArg
const exportPositions = exportRevisionId !== null
if (exportPositions && (!flags.has('--export-replay-pools') || flags.has('--upload-replay-pools') || valueArg('--engine-version', null) !== null)) {
  throw new Error('--positions-catalog / --catalog-revision require local --export-replay-pools and have a fixed engine version (8)')
}

async function loadReplayPoolPayloads() {
  const tempRoot = await mkdtemp(join(tmpdir(), '38-0-replay-pool-loader-'))
  const tempEntry = join(tempRoot, 'entry.mjs')
  const tempOut = join(tempRoot, 'out')
  await writeFile(tempEntry, [
    `export { getChampionsPool, getPool, loadChampionsPool, loadPool } from ${JSON.stringify(resolve(root, 'src/data/squads.ts'))}`,
    `export { REPLAY_POOL_CONFIGS, requiredPoolsFor } from ${JSON.stringify(resolve(root, 'src/engine/dailyReplay.ts'))}`,
    `export { ENGINE_VERSION, SUPPORTED_ENGINE_VERSIONS } from ${JSON.stringify(resolve(root, 'src/engine/engineVersion.ts'))}`,
    `export { LEGACY_V8_DIGESTS } from ${JSON.stringify(resolve(root, 'supabase/functions/_shared/legacyCatalogV8.generated.ts'))}`,
    `export { POSITION_V8_DIGESTS } from ${JSON.stringify(resolve(root, 'supabase/functions/_shared/positionCatalogV8.generated.ts'))}`,
    `export { BUNDESLIGA_HISTORY_V8_DIGESTS } from ${JSON.stringify(resolve(root, 'supabase/functions/_shared/bundesligaHistoryCatalogV8.generated.ts'))}`,
    `export { SUDAMERICANA_EXPANSION_V8_DIGESTS } from ${JSON.stringify(resolve(root, 'supabase/functions/_shared/sudamericanaExpansionCatalogV8.generated.ts'))}`,
    `export { BUNDESLIGA_POSITIONS_V8_DIGESTS } from ${JSON.stringify(resolve(root, 'supabase/functions/_shared/bundesligaPositionsCatalogV8.generated.ts'))}`,
    `export { POSITION_CATALOG_REVISION, BUNDESLIGA_HISTORY_CATALOG_REVISION, SUDAMERICANA_EXPANSION_CATALOG_REVISION, BUNDESLIGA_POSITIONS_CATALOG_REVISION } from ${JSON.stringify(resolve(root, 'supabase/functions/_shared/catalogRevision.ts'))}`,
    '',
  ].join('\n'))

  try {
    await build({
      root,
      configFile: false,
      publicDir: false,
      build: {
        ssr: tempEntry,
        outDir: tempOut,
        emptyOutDir: true,
        minify: false,
        sourcemap: false,
        target: 'node20',
        rollupOptions: {
          output: {
            entryFileNames: 'poolLoader.mjs',
            format: 'es',
            codeSplitting: false,
          },
        },
      },
    })
    const loader = await import(`${pathToFileURL(join(tempOut, 'poolLoader.mjs')).href}?t=${Date.now()}`)
    const {
      getChampionsPool,
      getPool,
      loadChampionsPool,
      loadPool,
    } = loader
    const requiredPoolsFor = loader.requiredPoolsFor
    const sourceGroups = Object.keys(loader.REPLAY_POOL_CONFIGS)
    if (JSON.stringify(sourceGroups) !== JSON.stringify(replayPoolGroups)) {
      throw new Error('Replay pool group names differ from the shared source.')
    }
    const manifests = {
      [loader.POSITION_CATALOG_REVISION]: loader.POSITION_V8_DIGESTS,
      [loader.BUNDESLIGA_HISTORY_CATALOG_REVISION]: loader.BUNDESLIGA_HISTORY_V8_DIGESTS,
      [loader.SUDAMERICANA_EXPANSION_CATALOG_REVISION]: loader.SUDAMERICANA_EXPANSION_V8_DIGESTS,
      [loader.BUNDESLIGA_POSITIONS_CATALOG_REVISION]: loader.BUNDESLIGA_POSITIONS_V8_DIGESTS,
    }
    if (exportPositions && !Object.hasOwn(manifests, exportRevisionId)) {
      throw new Error(`--catalog-revision=${exportRevisionId}: no immutable manifest for this revision`)
    }
    const revision = exportPositions ? exportRevisionId : undefined
    const revisionDigests = exportPositions ? manifests[revision] : null
    // A catalog revision (B, C, D) publishes only the groups its manifest registers; the other groups of
    // its projection are not objects of that revision and are neither built nor written.
    const groups = exportPositions
      ? replayPoolGroups.filter((group) => Object.hasOwn(revisionDigests, group))
      : replayPoolGroups
    const engineVersions = exportPositions ? [8] : requestedEngineVersions(loader.SUPPORTED_ENGINE_VERSIONS, loader.ENGINE_VERSION)
    const generatedAt = new Date().toISOString()
    const byVersion = []
    for (const engineVersion of engineVersions) {
      const loadedPools = new Map()

      async function loadReplayPool(league, isCup) {
        const key = poolKey(league, isCup)
        if (loadedPools.has(key)) return loadedPools.get(key)
        let pool
        if (league === 'champions') {
          await loadChampionsPool(engineVersion, revision)
          pool = getChampionsPool(engineVersion, revision)
        } else {
          await loadPool(league, isCup, engineVersion, revision)
          pool = getPool(league, isCup, engineVersion, revision)
        }
        const replayPool = pool.map(replaySquad)
        loadedPools.set(key, replayPool)
        return replayPool
      }

      const payloads = {}
      for (const group of groups) {
        const pools = {}
        for (const config of loader.REPLAY_POOL_CONFIGS[group]) {
          for (const { league, isCup } of requiredPoolsFor(config)) {
            const key = poolKey(league, isCup)
            if (pools[key]) continue
            pools[key] = await loadReplayPool(league, isCup)
          }
        }
        payloads[group] = { engineVersion, pool: group, generatedAt, pools }
      }
      byVersion.push({ engineVersion, groups, payloads })
    }
    return { byVersion, revision, legacyV8Digests: loader.LEGACY_V8_DIGESTS, revisionDigests }
  } finally {
    await rm(tempRoot, { recursive: true, force: true })
  }
}

// --engine-version=7,8 picks the versions. Without it, export writes every version this build plays
// and upload sends only ENGINE_VERSION.
function requestedEngineVersions(supported, current) {
  const raw = valueArg('--engine-version', null)
  if (raw === null) return flags.has('--upload-replay-pools') ? [current] : [...supported]
  const versions = raw.split(',').map((value) => Number(value.trim()))
  for (const version of versions) {
    if (!supported.includes(version)) throw new Error(`--engine-version=${version}: this build plays ${supported.join(', ')}`)
  }
  return [...new Set(versions)]
}

async function exportReplayPools() {
  const { byVersion, revision, legacyV8Digests, revisionDigests } = await loadReplayPoolPayloads()
  const baseOutDir = resolve(valueArg('--out-dir', join(tmpdir(), '38-0-replay-pools')))

  const exports = []
  const versionDirs = []
  for (const { engineVersion, groups, payloads } of byVersion) {
    const versionPath = revision ? `v${engineVersion}/revisions/${revision}` : `v${engineVersion}`
    const versionDir = join(baseOutDir, versionPath)
    versionDirs.push(versionDir)
    for (const group of groups) {
      const body = JSON.stringify(payloads[group])
      const digest = revision ? createHash('sha256').update(JSON.stringify(payloads[group].pools)).digest('hex') : null
      const filename = digest ? `${group}-${digest}.json` : `${group}.json`
      exports.push({
        group,
        body,
        bytes: Buffer.byteLength(body),
        objectPath: `${versionPath}/${filename}`,
        path: join(versionDir, filename),
      })
    }
  }
  // The objects of B, C or D are named by the digest computed here; they must be the manifest's, checked
  // before the first directory or file is created. The manifest is never rewritten to match.
  if (revision) assertPositionCatalogUnchanged(exports, revisionDigests, revision)
  for (const versionDir of versionDirs) await mkdir(versionDir, { recursive: true })
  for (const item of exports) await writeFile(item.path, item.body)
  return { outDir: baseOutDir, exports, legacyV8Digests }
}

async function createBucketIfMissing(supabase) {
  const { data, error } = await supabase.storage.listBuckets()
  if (error) throw new Error(`list buckets: ${error.message}`)
  if (data.some((bucket) => bucket.name === bucketName)) return
  const created = await supabase.storage.createBucket(bucketName, { public: false })
  if (created.error) throw new Error(`create ${bucketName}: ${created.error.message}`)
}

async function uploadReplayPools(exports, legacyV8Digests) {
  let supabase = null
  // The v8 alias check runs first: before the credentials are checked and before any client exists.
  await uploadReplayPoolExports(exports, {
    digests: legacyV8Digests,
    log: (line) => console.log(line),
    storage: {
      async ensureBucket() {
        const supabaseUrl = process.env.SUPABASE_URL
        const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY
        if (!supabaseUrl || !serviceRoleKey) {
          throw new Error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required for --upload-replay-pools.')
        }
        const { createClient } = await import('@supabase/supabase-js')
        supabase = createClient(supabaseUrl, serviceRoleKey, { auth: { persistSession: false } })
        await createBucketIfMissing(supabase)
      },
      // Distinguish a missing alias from an unreadable one; only the former can be inserted.
      async read(objectPath) {
        const { data, error } = await supabase.storage.from(bucketName).download(objectPath)
        if (error?.status === 404 || error?.statusCode === '404' || error?.statusCode === 'NoSuchKey') return null
        if (error || !data) throw new Error(`Refusing to upload: could not read ${objectPath} from Storage. No objects were written.`)
        return await data.text()
      },
      async upload(objectPath, body, upsert) {
        const { error } = await supabase.storage
          .from(bucketName)
          .upload(objectPath, Buffer.from(body), {
            upsert,
            contentType: 'application/json',
            cacheControl: '3600',
          })
        if (error) throw new Error(`upload ${objectPath}: ${error.message}`)
        console.log(`uploaded ${bucketName}/${objectPath} (${Buffer.byteLength(body)} bytes)`)
      },
    },
  })
}

// --skip-engine skips the fingerprint too. Regenerating it while leaving the committed bundle
// stale would manufacture the exact client/server skew this hash exists to detect.
if (!flags.has('--skip-engine')) {
  await buildEngineBundleWithFingerprint()
}

if (flags.has('--export-replay-pools') || flags.has('--upload-replay-pools')) {
  const result = await exportReplayPools()
  for (const item of result.exports) {
    console.log(`exported ${item.objectPath} -> ${item.path} (${item.bytes} bytes)`)
  }
  if (flags.has('--upload-replay-pools')) {
    await uploadReplayPools(result.exports, result.legacyV8Digests)
  }
}
