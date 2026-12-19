// Catalog revision A (`v8-legacy`) is the v8 replay projection this build exports, frozen in
// LEGACY_V8_DIGESTS. multiplayer-room reads the `v8/<group>.json` alias for A only when its pools
// hash to that digest, so two things must hold on every commit:
// - the v8 export of the tree is still A, group by group (a v8 squad change lands as a new catalog
//   revision, never as a quiet edit of A or of its manifest);
// - `npm run replay-pools:upload` cannot write a v8 alias that is not A, checks that before it
//   writes anything, and does not write again an alias that already is A in Storage.
import { execFileSync, spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  PINNED_ALIAS_ENGINE_VERSION,
  assertPositionCatalogUnchanged,
  pinnedAliasDrift,
  positionCatalogDrift,
  replayPoolBodyDigest,
  uploadReplayPoolExports,
} from '../scripts/build-engine-bundle-upload.mjs'
import { LEGACY_V8_DIGESTS } from '../supabase/functions/_shared/legacyCatalogV8.generated'
import { BUNDESLIGA_HISTORY_CATALOG_REVISION, POSITION_CATALOG_LEAGUES, POSITION_CATALOG_REVISION, SUDAMERICANA_EXPANSION_CATALOG_REVISION } from '../supabase/functions/_shared/catalogRevision'
import { POSITION_V8_DIGESTS } from '../supabase/functions/_shared/positionCatalogV8.generated'
import { BUNDESLIGA_HISTORY_V8_DIGESTS } from '../supabase/functions/_shared/bundesligaHistoryCatalogV8.generated'
import { SUDAMERICANA_EXPANSION_V8_DIGESTS } from '../supabase/functions/_shared/sudamericanaExpansionCatalogV8.generated'
import { catalogPoolRef, roomCatalogPoolRef } from '../supabase/functions/_shared/catalogReplayPool'
import { replayPoolContentHash } from '../supabase/functions/_shared/replayPoolHash'
import { SLOW_CHILD_TIMEOUT_MS, spawnTimeoutMs } from './spawn-timeout'

type ExportItem = { group: string, body: string, objectPath: string }

// What the export script reads, copied aside into the test directory (node_modules linked).
function copyCheckout(name: string): string {
  const copy = join(dir, name)
  mkdirSync(join(copy, 'supabase/functions'), { recursive: true })
  for (const path of ['package.json', 'scripts', 'src', 'supabase/functions/_shared']) cpSync(join(process.cwd(), path), join(copy, path), { recursive: true })
  symlinkSync(join(process.cwd(), 'node_modules'), join(copy, 'node_modules'), 'dir')
  return copy
}

// Every exported file under `<root>/<versionPath>`, as export items, sorted by file name.
function readExportDir(root: string, versionPath: string): ExportItem[] {
  const versionDir = join(root, versionPath)
  return readdirSync(versionDir).filter((name) => name.endsWith('.json')).sort().map((name) => {
    const body = readFileSync(join(versionDir, name), 'utf8')
    return { group: JSON.parse(body).pool, body, objectPath: `${versionPath}/${name}` }
  })
}

let dir = ''
let v8: ExportItem[] = []
let v7: ExportItem[] = []

function readExport(engineVersion: number): ExportItem[] {
  const versionDir = join(dir, `v${engineVersion}`)
  return readdirSync(versionDir).filter((name) => name.endsWith('.json')).sort().map((name) => ({
    group: name.replace(/\.json$/, ''),
    body: readFileSync(join(versionDir, name), 'utf8'),
    objectPath: `v${engineVersion}/${name}`,
  }))
}

// A Storage stand-in that records every call: the refusals below must leave it untouched. `remote`
// is what the bucket holds by object path (a body, or an Error for a read that fails); a path it
// lacks is an object that is not there.
function recordingStorage(remote: Record<string, string | Error> = {}) {
  const calls: string[] = []
  const log: string[] = []
  return {
    calls,
    log,
    writes: () => calls.filter((call) => /^(upsert|insert) /.test(call)),
    reads: () => calls.filter((call) => call.startsWith('read ')),
    storage: {
      async ensureBucket() { calls.push('ensureBucket') },
      async read(objectPath: string) {
        calls.push(`read ${objectPath}`)
        const stored = remote[objectPath]
        if (stored instanceof Error) throw stored
        return stored ?? null
      },
      async upload(objectPath: string, _body: string, upsert: boolean) { calls.push(`${upsert ? 'upsert' : 'insert'} ${objectPath}`) },
    },
  }
}

// What an earlier upload of the same squads left in the bucket: same pools, another `generatedAt`.
function uploadedEarlier(items: ExportItem[]): Record<string, string> {
  return Object.fromEntries(items.map((item) => [
    item.objectPath,
    JSON.stringify({ ...JSON.parse(item.body), generatedAt: '2026-07-01T00:00:00.000Z' }),
  ]))
}

// The same export with other squads in one group: a v8 squad fixed on main, or the pools of a new
// catalog revision written to the alias path.
function withOtherSquads(items: ExportItem[], group: string): ExportItem[] {
  return items.map((item) => {
    if (item.group !== group) return item
    const payload = JSON.parse(item.body)
    const [key] = Object.keys(payload.pools)
    const [squad, ...rest] = payload.pools[key]
    const players = squad.players.map((player: { overall: number }, index: number) => index === 0 ? { ...player, overall: player.overall + 1 } : player)
    payload.pools[key] = [{ ...squad, players }, ...rest]
    return { ...item, body: JSON.stringify(payload) }
  })
}

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'legacy-catalog-v8-alias-'))
  // The real export, as `npm run replay-pools:upload` builds it (minus the upload).
  execFileSync(process.execPath, ['scripts/build-engine-bundle.mjs', '--skip-engine', '--export-replay-pools',
    '--engine-version=7,8', `--out-dir=${dir}`], { stdio: 'pipe' })
  v8 = readExport(8)
  v7 = readExport(7)
}, SLOW_CHILD_TIMEOUT_MS)

afterAll(() => {
  if (dir) rmSync(dir, { recursive: true, force: true })
})

describe('catalog revision A (v8-legacy)', () => {
  it('is the v8 export of this tree, digest by digest, in all 27 groups', async () => {
    expect(PINNED_ALIAS_ENGINE_VERSION).toBe(8)
    const groups = Object.keys(LEGACY_V8_DIGESTS).sort()
    expect(groups).toHaveLength(27)
    expect(v8.map((item) => item.group)).toEqual(groups)
    const exported: Record<string, string> = {}
    for (const item of v8) {
      const payload = JSON.parse(item.body)
      expect([payload.engineVersion, payload.pool], item.objectPath).toEqual([8, item.group])
      // The digest of the server (Web Crypto) and of the upload guard (node:crypto) agree.
      const digest = await replayPoolContentHash(payload.pools)
      expect(replayPoolBodyDigest(item.body), item.objectPath).toBe(digest)
      exported[item.group] = digest
    }
    // On a difference: do not edit LEGACY_V8_DIGESTS. A is what the v8 rooms in production were
    // started on; a change to v8 squads is a new catalog revision (docs/immutable-pool-compat.md).
    expect(exported).toEqual({ ...LEGACY_V8_DIGESTS })
    expect(pinnedAliasDrift(v8, LEGACY_V8_DIGESTS)).toEqual([])
  })
})

describe('the upload of the v8 alias', () => {
  it('uploads an export of A to a bucket without the aliases: every v8 alias, after one bucket check', async () => {
    const { calls, log, storage } = recordingStorage()
    const written = await uploadReplayPoolExports(v8, { digests: LEGACY_V8_DIGESTS, storage, log: (line: string) => log.push(line) })
    expect(written).toEqual(v8.map((item) => item.objectPath))
    expect(calls).toEqual(['ensureBucket', ...v8.map((item) => `read ${item.objectPath}`), ...v8.map((item) => `insert ${item.objectPath}`)])
    expect(log).toEqual([])
  })

  it('writes no alias that already is A in Storage: 27 reads, zero writes', async () => {
    const remote = uploadedEarlier(v8)
    // Not the same bytes as the export: only `generatedAt` differs, which the digest does not cover.
    expect(remote['v8/br.json']).not.toBe(v8.find((item) => item.group === 'br')!.body)
    const { calls, log, reads, writes, storage } = recordingStorage(remote)
    const written = await uploadReplayPoolExports(v8, { digests: LEGACY_V8_DIGESTS, storage, log: (line: string) => log.push(line) })
    expect(written).toEqual([])
    expect(writes()).toEqual([])
    expect(reads()).toHaveLength(27)
    expect(calls).toEqual(['ensureBucket', ...v8.map((item) => `read ${item.objectPath}`)])
    expect(log).toEqual(v8.map((item) => `unchanged ${item.objectPath}: Storage already has catalog revision A`))
  })

  it('inserts only the missing alias when the others already are A', async () => {
    const remote = uploadedEarlier(v8)
    delete remote['v8/multi-mls.json']
    const { reads, writes, storage } = recordingStorage(remote)
    const written = await uploadReplayPoolExports(v8, { digests: LEGACY_V8_DIGESTS, storage })
    expect(written).toEqual(['v8/multi-mls.json'])
    expect(writes()).toEqual(['insert v8/multi-mls.json'])
    expect(reads()).toHaveLength(27)
  })

  it('refuses a divergent or unreadable remote alias before any object write, even with a missing alias and v7 first', async () => {
    const path = 'v8/multi-ligue1.json'
    const drifted = withOtherSquads(v8, 'multi-ligue1').find((item) => item.objectPath === path)!.body
    const samePools = JSON.parse(v8.find((item) => item.objectPath === path)!.body)
    for (const body of [drifted, JSON.stringify({ ...samePools, pool: 'multi-english' }), '{', new Error('storage timeout')]) {
      const remote: Record<string, string | Error> = { ...uploadedEarlier(v8), [path]: body }
      delete remote['v8/br.json']
      const { reads, writes, storage } = recordingStorage(remote)
      await expect(uploadReplayPoolExports([...v7, ...v8], { digests: LEGACY_V8_DIGESTS, storage }))
        .rejects.toThrow(body instanceof Error ? 'storage timeout' : `Refusing to upload: ${path} in Storage is not catalog revision A`)
      expect(reads()).toContain('read v8/br.json')
      expect(writes()).toEqual([])
    }
  })

  it('refuses other v8 squads in one group before any write, naming the group', async () => {
    const drifted = withOtherSquads(v8, 'multi-ligue1')
    expect(pinnedAliasDrift(drifted, LEGACY_V8_DIGESTS)).toEqual([
      expect.stringMatching(/^v8\/multi-ligue1\.json: pools digest [0-9a-f]{64}, A has /),
    ])
    // Whatever the bucket holds (nothing, or A already): no bucket check, no read, no write.
    for (const remote of [{}, uploadedEarlier(v8)]) {
      const { calls, storage } = recordingStorage(remote)
      await expect(uploadReplayPoolExports(drifted, { digests: LEGACY_V8_DIGESTS, storage }))
        .rejects.toThrow(/Refusing to upload: the v8 alias is pinned to catalog revision A[\s\S]*Nothing was written/)
      expect(calls).toEqual([])
    }
  })

  it('never lets a new revision take the alias: other squads in every group, a wrong header, a lost or unknown group', async () => {
    const attempts: [string, ExportItem[]][] = [
      ['revision B in every group', v8.reduce((items, item) => withOtherSquads(items, item.group), v8)],
      ['A under another group header', v8.map((item) => item.group === 'multi-english'
        ? { ...item, body: JSON.stringify({ ...JSON.parse(item.body), pool: 'multi-ligue1' }) } : item)],
      ['a group of A left out', v8.filter((item) => item.group !== 'multi-brasileirao')],
      ['a group A does not have', [...v8, { ...v8[0], group: 'multi-new', objectPath: 'v8/multi-new.json' }]],
      ['an immutable-looking key', [...v8, { ...v8[0], objectPath: 'v8/revisions/v8-b/multi-english-x.json' }]],
    ]
    for (const [name, items] of attempts) {
      expect(pinnedAliasDrift(items, LEGACY_V8_DIGESTS).length, name).toBeGreaterThan(0)
      const { calls, storage } = recordingStorage()
      await expect(uploadReplayPoolExports(items, { digests: LEGACY_V8_DIGESTS, storage }), name).rejects.toThrow(/Refusing to upload/)
      expect(calls, name).toEqual([])
    }
    // Mixed with v7 objects that are fine, a v8 drift still blocks the v7 ones too: all or nothing.
    const { calls, storage } = recordingStorage()
    await expect(uploadReplayPoolExports([...v7, ...withOtherSquads(v8, 'br')], { digests: LEGACY_V8_DIGESTS, storage })).rejects.toThrow(/v8\/br\.json/)
    expect(calls).toEqual([])
  })

  it('leaves the v7 objects, which no catalog pins, as they were: always written, never read', async () => {
    expect(v7).toHaveLength(27)
    const { calls, storage } = recordingStorage()
    await expect(uploadReplayPoolExports(withOtherSquads(v7, 'br'), { digests: LEGACY_V8_DIGESTS, storage })).resolves.toHaveLength(27)
    expect(calls[0]).toBe('ensureBucket')
    // The same v7 bytes already in the bucket are written again, as before.
    const same = recordingStorage(Object.fromEntries(v7.map((item) => [item.objectPath, item.body])))
    await expect(uploadReplayPoolExports(v7, { digests: LEGACY_V8_DIGESTS, storage: same.storage })).resolves.toEqual(v7.map((item) => item.objectPath))
    expect(same.calls).toEqual(['ensureBucket', ...v7.map((item) => `upsert ${item.objectPath}`)])
  })

})

// The command itself, as a child process with no credentials and a `fetch` that reports any call.
// It never gets to a Storage client: the two runs differ only in where they stop.
describe('`npm run replay-pools:upload` without credentials', () => {
  const NETWORK_MARK = 'replay-pools-test: network call'
  const fetchReporter = `data:text/javascript,${encodeURIComponent(
    `globalThis.fetch = () => { process.stderr.write(${JSON.stringify(`${NETWORK_MARK}\n`)}); throw new Error('no network in this test') }`)}`

  function runUpload(root: string, outDir: string) {
    const env: NodeJS.ProcessEnv = { ...process.env, NODE_OPTIONS: `--import=${fetchReporter}`, npm_config_offline: 'true' }
    delete env.SUPABASE_URL
    delete env.SUPABASE_SERVICE_ROLE_KEY
    return spawnSync('npm', ['run', 'replay-pools:upload', '--', `--out-dir=${outDir}`],
      { cwd: root, env, encoding: 'utf8', timeout: spawnTimeoutMs() })
  }

  // What the script reads, copied aside, with one player of one v8 squad changed.
  function checkoutWithOtherSquads(): string {
    const copy = copyCheckout('checkout')
    const squadPath = join(copy, 'src/data/v8-legacy/ligue1.json')
    const squads = JSON.parse(readFileSync(squadPath, 'utf8'))
    squads[0].players[0].overall += 1
    writeFileSync(squadPath, `${JSON.stringify(squads)}\n`)
    return copy
  }

  it('stops at the credentials on an export of A: the alias check passed, nothing was sent', () => {
    const run = runUpload(process.cwd(), join(dir, 'upload-a'))
    expect(run.status, run.stderr).toBe(1)
    expect(run.stdout.match(/^exported v8\//gm)).toHaveLength(27)
    expect(run.stderr).toContain('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required for --upload-replay-pools.')
    expect(run.stderr).not.toContain('Refusing to upload')
    expect(run.stderr).not.toContain(NETWORK_MARK)
    expect(run.stdout).not.toMatch(/^(uploaded|unchanged) /m)
  }, SLOW_CHILD_TIMEOUT_MS)

  it('refuses other v8 squads before it asks for credentials, and exits non-zero', () => {
    const run = runUpload(checkoutWithOtherSquads(), join(dir, 'upload-b'))
    expect(run.status, run.stderr).toBe(1)
    expect(run.stdout.match(/^exported v8\//gm)).toHaveLength(27)
    expect(run.stderr).toContain('Refusing to upload: the v8 alias is pinned to catalog revision A (v8-legacy) and this export differs.')
    expect(run.stderr).toMatch(/^ {2}v8\/multi-ligue1\.json: pools digest [0-9a-f]{64}, A has /m)
    expect(run.stderr).toContain('Nothing was written.')
    // The refusal came first: the run never reached the line that asks for the credentials.
    expect(run.stderr).not.toContain('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required')
    expect(run.stderr).not.toContain(NETWORK_MARK)
    expect(run.stdout).not.toMatch(/^(uploaded|unchanged) /m)
  }, SLOW_CHILD_TIMEOUT_MS)
})

// Catalog revision B (`v8-league-positions`): six immutable room objects whose digests are frozen in
// POSITION_V8_DIGESTS. The export writes exactly those objects, and refuses, before any write, an
// export whose objects are not the manifest's: no script rewrites the manifest to match.
describe('the export of catalog revision B (v8-league-positions)', () => {
  const B_PATH = `v8/revisions/${POSITION_CATALOG_REVISION}`
  let b: ExportItem[] = []

  function exportB(root: string, outDir: string) {
    return spawnSync(process.execPath, ['scripts/build-engine-bundle.mjs', '--skip-engine', '--export-replay-pools', '--positions-catalog',
      `--out-dir=${outDir}`], { cwd: root, encoding: 'utf8', timeout: spawnTimeoutMs(SLOW_CHILD_TIMEOUT_MS) })
  }

  beforeAll(() => {
    const out = join(dir, 'positions')
    const run = exportB(process.cwd(), out)
    expect(run.status, run.stderr).toBe(0)
    expect(readdirSync(out)).toEqual(['v8'])
    expect(readdirSync(join(out, 'v8'))).toEqual(['revisions'])
    expect(readdirSync(join(out, 'v8/revisions'))).toEqual([POSITION_CATALOG_REVISION])
    b = readExportDir(out, B_PATH)
  }, SLOW_CHILD_TIMEOUT_MS)

  it('writes exactly the six registered room objects, each at its immutable key, with the manifest digest', () => {
    expect(Object.keys(POSITION_V8_DIGESTS).sort()).toEqual(POSITION_CATALOG_LEAGUES.map((league) => `multi-${league}`).sort())
    expect(b.map((item) => item.objectPath)).toEqual(Object.keys(POSITION_V8_DIGESTS).sort()
      .map((group) => catalogPoolRef(group, POSITION_CATALOG_REVISION)!.path))
    for (const [group, digest] of Object.entries(POSITION_V8_DIGESTS)) {
      const ref = catalogPoolRef(group, POSITION_CATALOG_REVISION)!
      expect(ref.contentHash).toBe(digest)
      expect(ref.contentHash).not.toBe(LEGACY_V8_DIGESTS[group])
      const item = b.find((entry) => entry.group === group)!
      expect(item.objectPath).toBe(ref.path)
      const payload = JSON.parse(item.body)
      expect([payload.engineVersion, payload.pool], item.objectPath).toEqual([8, group])
      expect(replayPoolBodyDigest(item.body), item.objectPath).toBe(digest)
      expect(roomCatalogPoolRef(group, undefined, digest)).toBeNull()
      expect(roomCatalogPoolRef(group, POSITION_CATALOG_REVISION, LEGACY_V8_DIGESTS[group])).toBeNull()
    }
    expect(catalogPoolRef('multi-weekend', POSITION_CATALOG_REVISION)).toBeNull()
    expect(positionCatalogDrift(b, POSITION_V8_DIGESTS, POSITION_CATALOG_REVISION)).toEqual([])
    expect(() => assertPositionCatalogUnchanged(b, POSITION_V8_DIGESTS, POSITION_CATALOG_REVISION)).not.toThrow()
  })

  it('reports every object that is not B: other squads, a lost group, a wrong header, an unregistered group', () => {
    const drift = (items: ExportItem[]) => positionCatalogDrift(items, POSITION_V8_DIGESTS, POSITION_CATALOG_REVISION)
    const ligue1 = catalogPoolRef('multi-ligue1', POSITION_CATALOG_REVISION)!
    // Other squads under the key the export would name by their own digest.
    const otherSquads = withOtherSquads(b, 'multi-ligue1').map((item) => item.group === 'multi-ligue1'
      ? { ...item, objectPath: `${B_PATH}/multi-ligue1-${replayPoolBodyDigest(item.body)}.json` } : item)
    expect(drift(otherSquads)).toEqual([
      expect.stringMatching(new RegExp(`^${B_PATH}/multi-ligue1-[0-9a-f]{64}\\.json: pools digest [0-9a-f]{64}, B has ${ligue1.contentHash}$`)),
    ])
    expect(drift(b.filter((item) => item.group !== 'multi-mls'))).toEqual([
      `${catalogPoolRef('multi-mls', POSITION_CATALOG_REVISION)!.path}: missing from the export`,
    ])
    expect(drift([])).toHaveLength(6)
    const relabelled = b.map((item) => item.group === 'multi-ligue1'
      ? { ...item, body: JSON.stringify({ ...JSON.parse(item.body), pool: 'multi-mls' }) } : item)
    expect(drift(relabelled)).toEqual([`${ligue1.path}: header is not engineVersion 8, pool multi-ligue1`])
    const v7Header = b.map((item) => item.group === 'multi-ligue1'
      ? { ...item, body: JSON.stringify({ ...JSON.parse(item.body), engineVersion: 7 }) } : item)
    expect(drift(v7Header)).toEqual([`${ligue1.path}: header is not engineVersion 8, pool multi-ligue1`])
    // A group of the B projection that the manifest does not register (the indirect effects).
    const weekend = v8.find((item) => item.group === 'multi-weekend')!
    const extra = { ...weekend, objectPath: `${B_PATH}/multi-weekend-${replayPoolBodyDigest(weekend.body)}.json` }
    expect(drift([...b, extra])).toEqual([
      `${extra.objectPath}: group multi-weekend is not registered in catalog revision B (${POSITION_CATALOG_REVISION})`,
    ])
    // B's bytes off their immutable key, and the same group twice.
    expect(drift(b.map((item) => item.group === 'multi-ligue1' ? { ...item, objectPath: 'v8/multi-ligue1.json' } : item)))
      .toEqual([`v8/multi-ligue1.json: not the immutable key of multi-ligue1, ${ligue1.path}`])
    expect(drift([...b, b[0]])).toEqual([`${b[0].objectPath}: a second object for ${b[0].group}`])
    for (const items of [otherSquads, relabelled, [...b, extra]]) {
      expect(() => assertPositionCatalogUnchanged(items, POSITION_V8_DIGESTS, POSITION_CATALOG_REVISION)).toThrow(new RegExp(
        `^Refusing to export catalog revision B \\(${POSITION_CATALOG_REVISION}\\): its objects differ from POSITION_V8_DIGESTS\\.\\n {2}[\\s\\S]*`
        + 'Nothing was written\\. A different object or rule is a new catalog revision[\\s\\S]*do not edit POSITION_V8_DIGESTS'))
    }
  })

  // The command itself, in a copy of the tree with one player of one B squad changed: the B source
  // of Ligue 1 is src/data/squads/ligue1/ (A reads src/data/v8-legacy/ligue1.json).
  it('refuses other B squads before writing anything, never rewrites the manifest, and leaves the 27 objects of A intact', () => {
    const copy = copyCheckout('checkout-b')
    const manifestPath = join(copy, 'supabase/functions/_shared/positionCatalogV8.generated.ts')
    const manifestBefore = readFileSync(manifestPath)
    const squadDir = join(copy, 'src/data/squads/ligue1')
    const squadPath = join(squadDir, readdirSync(squadDir).filter((name) => name.endsWith('.json')).sort()[0])
    const squad = JSON.parse(readFileSync(squadPath, 'utf8'))
    squad.players[0].overall += 1
    writeFileSync(squadPath, `${JSON.stringify(squad, null, 2)}\n`)

    const out = join(dir, 'positions-drift')
    const run = exportB(copy, out)
    expect(run.status, run.stderr).not.toBe(0)
    expect(run.stderr).toContain(`Refusing to export catalog revision B (${POSITION_CATALOG_REVISION}): its objects differ from POSITION_V8_DIGESTS.`)
    expect(run.stderr).toMatch(new RegExp(`^ {2}${B_PATH}/multi-ligue1-[0-9a-f]{64}\\.json: pools digest [0-9a-f]{64}, B has ${POSITION_V8_DIGESTS['multi-ligue1']}$`, 'm'))
    // Only the changed group drifts.
    expect(run.stderr.match(/: pools digest /g)).toHaveLength(1)
    expect(run.stderr).toContain('Nothing was written.')
    expect(run.stdout).not.toMatch(/^exported /m)
    expect(existsSync(join(out, 'v8'))).toBe(false)
    expect(readFileSync(manifestPath).equals(manifestBefore)).toBe(true)

    // The same copy still exports A, group by group, as LEGACY_V8_DIGESTS.
    const aOut = join(dir, 'positions-drift-a')
    const a = spawnSync(process.execPath, ['scripts/build-engine-bundle.mjs', '--skip-engine', '--export-replay-pools', '--engine-version=8',
      `--out-dir=${aOut}`], { cwd: copy, encoding: 'utf8', timeout: spawnTimeoutMs() })
    expect(a.status, a.stderr).toBe(0)
    const legacy = readExportDir(aOut, 'v8')
    expect(legacy).toHaveLength(27)
    expect(Object.fromEntries(legacy.map((item) => [item.group, replayPoolBodyDigest(item.body)]))).toEqual({ ...LEGACY_V8_DIGESTS })
    expect(pinnedAliasDrift(legacy, LEGACY_V8_DIGESTS)).toEqual([])
    expect(readFileSync(manifestPath).equals(manifestBefore)).toBe(true)
  }, SLOW_CHILD_TIMEOUT_MS)
})

// Catalog revision C (`v8-bundesliga-history`): one immutable room object, multi-bundesliga, whose
// digest is frozen in BUNDESLIGA_HISTORY_V8_DIGESTS. Same guard as B (docs/bundesliga-history-rollout.md).
describe('the export of catalog revision C (v8-bundesliga-history)', () => {
  const C = BUNDESLIGA_HISTORY_CATALOG_REVISION
  const C_PATH = `v8/revisions/${C}`

  function exportC(root: string, outDir: string) {
    return spawnSync(process.execPath, ['scripts/build-engine-bundle.mjs', '--skip-engine', '--export-replay-pools', `--catalog-revision=${C}`,
      `--out-dir=${outDir}`], { cwd: root, encoding: 'utf8', timeout: spawnTimeoutMs() })
  }

  it('writes only the Bundesliga room object, with the manifest digest, and B\'s Bundesliga inside it', () => {
    const out = join(dir, 'history')
    const run = exportC(process.cwd(), out)
    expect(run.status, run.stderr).toBe(0)
    expect(readdirSync(join(out, 'v8/revisions'))).toEqual([C])
    const items = readExportDir(out, C_PATH)
    const ref = catalogPoolRef('multi-bundesliga', C)!
    expect(items.map((item) => item.objectPath)).toEqual([ref.path])
    expect(ref.contentHash).toBe(BUNDESLIGA_HISTORY_V8_DIGESTS['multi-bundesliga'])
    expect(replayPoolBodyDigest(items[0].body)).toBe(ref.contentHash)
    expect(ref.contentHash).not.toBe(POSITION_V8_DIGESTS['multi-bundesliga'])
    expect(positionCatalogDrift(items, BUNDESLIGA_HISTORY_V8_DIGESTS, C)).toEqual([])
    const squads = JSON.parse(items[0].body).pools['bundesliga:base'] as { id: string }[]
    expect(squads).toHaveLength(41 + 89)
  }, SLOW_CHILD_TIMEOUT_MS)

  // The command itself, in a copy where one frozen C squad changed: it refuses before writing.
  it('refuses another C squad before writing anything and never rewrites the manifest', () => {
    const copy = copyCheckout('checkout-c')
    const manifestPath = join(copy, 'supabase/functions/_shared/bundesligaHistoryCatalogV8.generated.ts')
    const manifestBefore = readFileSync(manifestPath)
    const squadPath = join(copy, 'src/data/v8-bundesliga-history/bundesliga.json')
    const squads = JSON.parse(readFileSync(squadPath, 'utf8'))
    squads[0].players[0].overall += 1
    writeFileSync(squadPath, `${JSON.stringify(squads)}\n`)
    const out = join(dir, 'history-drift')
    const run = exportC(copy, out)
    expect(run.status, run.stderr).not.toBe(0)
    expect(run.stderr).toContain(`Refusing to export catalog revision C (${C}): its objects differ from BUNDESLIGA_HISTORY_V8_DIGESTS.`)
    expect(run.stderr).toContain('Nothing was written.')
    expect(run.stdout).not.toMatch(/^exported /m)
    expect(existsSync(join(out, 'v8'))).toBe(false)
    expect(readFileSync(manifestPath).equals(manifestBefore)).toBe(true)
  }, SLOW_CHILD_TIMEOUT_MS)
})

// Catalog revision D (`v8-sudamericana-expansion`): one immutable room object, multi-sudamericana,
// whose digest is frozen in SUDAMERICANA_EXPANSION_V8_DIGESTS. Same guard as B and C
// (docs/sudamericana-pool-cutover.md).
describe('the export of catalog revision D (v8-sudamericana-expansion)', () => {
  const D = SUDAMERICANA_EXPANSION_CATALOG_REVISION
  const D_PATH = `v8/revisions/${D}`

  function exportD(root: string, outDir: string) {
    return spawnSync(process.execPath, ['scripts/build-engine-bundle.mjs', '--skip-engine', '--export-replay-pools', `--catalog-revision=${D}`,
      `--out-dir=${outDir}`], { cwd: root, encoding: 'utf8', timeout: spawnTimeoutMs() })
  }

  it('writes only the Sudamericana room object, with the manifest digest, and A\'s 48 finalists first inside it', () => {
    const out = join(dir, 'sudamericana')
    const run = exportD(process.cwd(), out)
    expect(run.status, run.stderr).toBe(0)
    expect(readdirSync(join(out, 'v8/revisions'))).toEqual([D])
    const items = readExportDir(out, D_PATH)
    const ref = catalogPoolRef('multi-sudamericana', D)!
    expect(items.map((item) => item.objectPath)).toEqual([ref.path])
    expect(ref.contentHash).toBe(SUDAMERICANA_EXPANSION_V8_DIGESTS['multi-sudamericana'])
    expect(replayPoolBodyDigest(items[0].body)).toBe(ref.contentHash)
    expect(ref.contentHash).not.toBe(LEGACY_V8_DIGESTS['multi-sudamericana'])
    expect(positionCatalogDrift(items, SUDAMERICANA_EXPANSION_V8_DIGESTS, D)).toEqual([])
    const squads = JSON.parse(items[0].body).pools['sudamericana:base'] as { id: string }[]
    expect(squads).toHaveLength(48 + 69)
  }, SLOW_CHILD_TIMEOUT_MS)

  // The command itself, in a copy where one frozen D squad changed: it refuses before writing.
  it('refuses another D squad before writing anything and never rewrites the manifest', () => {
    const copy = copyCheckout('checkout-d')
    const manifestPath = join(copy, 'supabase/functions/_shared/sudamericanaExpansionCatalogV8.generated.ts')
    const manifestBefore = readFileSync(manifestPath)
    const squadPath = join(copy, 'src/data/v8-sudamericana-expansion/sudamericana.json')
    const squads = JSON.parse(readFileSync(squadPath, 'utf8'))
    squads[0].players[0].overall += 1
    writeFileSync(squadPath, `${JSON.stringify(squads)}\n`)
    const out = join(dir, 'sudamericana-drift')
    const run = exportD(copy, out)
    expect(run.status, run.stderr).not.toBe(0)
    expect(run.stderr).toContain(`Refusing to export catalog revision D (${D}): its objects differ from SUDAMERICANA_EXPANSION_V8_DIGESTS.`)
    expect(run.stderr).toContain('Nothing was written.')
    expect(run.stdout).not.toMatch(/^exported /m)
    expect(existsSync(join(out, 'v8'))).toBe(false)
    expect(readFileSync(manifestPath).equals(manifestBefore)).toBe(true)
  }, SLOW_CHILD_TIMEOUT_MS)
})
