// Activation of a staged squad pool: moves data-staging/<chunk>/<id>.json into
// src/data/squads/<chunk>/ and prints what the activation PR still has to do by hand.
//
//   node scripts/activate-staged-squads.mjs <chunk> [--dry-run]
//
// It moves files and nothing else: no git command, no network, no build. From the moment the files
// are under src/data/squads/ they are inputs of ENGINE_FINGERPRINT, so the PR that runs this is a
// coordinated rollout: followUpSteps() below prints what it has to carry and what ships together
// (see also data-staging/README.md).
//
// It refuses to move anything while scripts/stagedSquads.mjs reports a problem for the chunk.

import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  ACTIVE_SQUADS_DIR,
  checkStagedSquads,
  formatIdentityRefs,
  formatProblems,
  IGNORED_FILES,
  POOL_MANIFEST,
  STAGING_DIR,
} from './stagedSquads.mjs'

const CHUNK_NAME = /^[a-z0-9]+$/

function activeFilesById(dir) {
  const byId = new Map()
  const byName = new Map()
  if (!existsSync(dir)) return { byId, byName }
  for (const name of readdirSync(dir).filter((file) => file.endsWith('.json')).sort()) {
    const id = JSON.parse(readFileSync(join(dir, name), 'utf8'))?.id
    byName.set(name, id)
    if (typeof id === 'string') byId.set(id, name)
  }
  return { byId, byName }
}

/**
 * What an activation of `chunk` would do, without doing it.
 *
 * Returns `{ chunk, problems, identityRefs, moves, newChunk, stagedDir, targetDir }`. `moves` is
 * `[{ id, from, to, replaces }]` with paths relative to the root. A squad that replaces a live one
 * is written over the file that holds that id today, whatever its name, so the id never ends up
 * in two files. `identityRefs` are the references of the draft identity maps that the replacements
 * of this chunk leave behind (`checkStagedSquads`): they do not stop the move, `followUpSteps`
 * hands them to the activation PR.
 */
export function planActivation({ root, chunk, typesPath = undefined }) {
  const stagedDir = `${STAGING_DIR}/${chunk}`
  const targetDir = `${ACTIVE_SQUADS_DIR}/${chunk}`
  const plan = { chunk, problems: [], identityRefs: [], moves: [], newChunk: !existsSync(join(root, targetDir)), stagedDir, targetDir }
  const refuse = (message) => plan.problems.push({ chunk, id: null, rule: 'activation', message })

  if (typeof chunk !== 'string' || !CHUNK_NAME.test(chunk)) {
    refuse(`${JSON.stringify(chunk ?? null)} is not a chunk name (lowercase letters and digits)`)
    return plan
  }
  if (!existsSync(join(root, stagedDir))) {
    refuse(`${stagedDir}/ does not exist: nothing is staged for this chunk`)
    return plan
  }

  // A problem of the whole staging directory (chunk null) blocks every chunk.
  const report = checkStagedSquads(typesPath ? { root, typesPath } : { root })
  plan.problems.push(...report.problems.filter((problem) => problem.chunk === chunk || problem.chunk === null))
  if (plan.problems.length) return plan
  plan.identityRefs = report.identityRefs.filter((reference) => reference.chunk === chunk)

  const active = activeFilesById(join(root, targetDir))
  const staged = readdirSync(join(root, stagedDir)).filter((file) => file.endsWith('.json') && file !== POOL_MANIFEST).sort()
  for (const file of staged) {
    const { id } = JSON.parse(readFileSync(join(root, stagedDir, file), 'utf8'))
    const liveName = active.byId.get(id)
    const name = liveName ?? file
    if (liveName === undefined && active.byName.has(name)) {
      plan.problems.push({
        chunk,
        id,
        rule: 'activation',
        message: `${targetDir}/${name} already exists and holds the squad ${JSON.stringify(active.byName.get(name) ?? null)}; it would be overwritten`,
      })
      continue
    }
    plan.moves.push({ id, from: `${stagedDir}/${file}`, to: `${targetDir}/${name}`, replaces: liveName !== undefined })
  }
  if (plan.problems.length) plan.moves = []
  return plan
}

function moveFile(from, to) {
  try {
    renameSync(from, to)
  } catch (error) {
    // Another volume: copy the bytes as they are, then drop the staged file.
    if (error?.code !== 'EXDEV') throw error
    writeFileSync(to, readFileSync(from))
    rmSync(from)
  }
}

/**
 * The steps of the activation PR that this script does not take. `identityRefs` (of the plan) adds
 * the references of the draft identity maps to fix, before the step that builds the engine bundle.
 * @param {{ chunk: string, newChunk: boolean, identityRefs?: *[] }} plan
 */
export function followUpSteps({ chunk, newChunk, identityRefs = [] }) {
  const wiring = newChunk
    ? [
        `Wire the new chunk "${chunk}": add src/data/squadsData.${chunk}.ts (copy src/data/squadsData.english.ts), then`,
        '  add it to CHUNKS, loadSourceChunk() and chunksFor() in src/data/squads.ts, to the `League` union (and any new',
        '  `TitleType`) in src/data/types.ts, and to JSON_BACKED_POOLS in vite.squad-language-pools.ts.',
        'Add the competition itself (modes, src/data/poolStats.ts, tests/harness.ts POOLS) with its invariant in',
        '  tests/engine.test.ts (AGENTS.md, "Rules of the code", rule 1).',
      ]
    : [`"${chunk}" is already wired. Update the counts that name it (src/data/poolStats.ts and the tests that pin pool sizes).`]
  return [
    ...wiring,
    ...formatIdentityRefs(identityRefs),
    'Run `npm run build:engine-bundle` and commit src/engine/engineFingerprint.generated.ts together with',
    '  supabase/functions/_shared/engineBundle.mjs: ENGINE_FINGERPRINT moved, tests/engineBundleDrift.test.ts fails until then.',
    'Replay pools: if the pool manifest (replayPoolGroups in scripts/build-engine-bundle.mjs, REPLAY_POOL_CONFIGS in',
    '  src/engine/dailyReplay.ts) or any exported pool changes, say in the PR that `npm run replay-pools:upload` is part of',
    '  the rollout (the upload is a release step, never made from the PR). A change to a v8 pool fails',
    '  tests/legacy-catalog-v8-alias.test.ts and the upload refuses it: the v8 alias is pinned to catalog revision A',
    '  (docs/immutable-pool-compat.md), so new v8 squads need a new catalog revision, not a new alias.',
    'Public site: the squad pages of 38nil.fun are built from src/data/squads/** (scripts/site-content/squads.mjs); run',
    '  `npm run site-content:sync` if the page list changes.',
    'Run `npm run check`, `npm run lint` and `npm run functions:check`.',
    'Rollout, a release step after the merge and never part of the PR (AGENTS.md, "No credentials, no deploys"), in this',
    '  order: migrations -> edge functions -> front end. A fingerprint change ships the functions, the site and the OTA',
    '  (`--rollout=100`) together, and never while a store binary is in review.',
  ]
}

/**
 * Validates the pool, then moves it. `dryRun` stops after the plan.
 * Returns the plan plus `{ ok, dryRun, moved, removed }`; nothing is moved unless `ok`.
 */
export function activateStagedSquads({ root, chunk, dryRun = false, typesPath = undefined }) {
  const plan = planActivation({ root, chunk, typesPath })
  const result = { ...plan, ok: plan.problems.length === 0, dryRun, moved: [], removed: [] }
  if (!result.ok || dryRun) return result

  mkdirSync(join(root, plan.targetDir), { recursive: true })
  for (const move of plan.moves) {
    moveFile(join(root, move.from), join(root, move.to))
    result.moved.push(move)
  }

  // The manifest has done its job; what is left has to be nothing, or the directory stays.
  const stagedPath = join(root, plan.stagedDir)
  for (const name of readdirSync(stagedPath)) {
    if (name === POOL_MANIFEST || IGNORED_FILES.has(name)) rmSync(join(stagedPath, name))
  }
  rmdirSync(stagedPath)
  result.removed.push(plan.stagedDir)
  return result
}

function main(argv) {
  const flags = argv.filter((arg) => arg.startsWith('--'))
  const names = argv.filter((arg) => !arg.startsWith('--'))
  const rootFlag = flags.find((flag) => flag.startsWith('--root='))
  const unknown = flags.filter((flag) => flag !== '--dry-run' && flag !== rootFlag)
  if (names.length !== 1 || unknown.length) {
    console.error([
      'Usage: node scripts/activate-staged-squads.mjs <chunk> [--dry-run]',
      '',
      `Moves ${STAGING_DIR}/<chunk>/<id>.json into ${ACTIVE_SQUADS_DIR}/<chunk>/ after the staged pool passes`,
      'scripts/stagedSquads.mjs. --dry-run prints the plan and moves nothing.',
      '--root=<dir> runs against another repository root (the tests use it).',
    ].join('\n'))
    return 2
  }

  const root = rootFlag ? resolve(rootFlag.slice('--root='.length)) : resolve(import.meta.dirname, '..')
  const dryRun = flags.includes('--dry-run')
  const [chunk] = names
  const result = activateStagedSquads({ root, chunk, dryRun })

  if (!result.ok) {
    console.error(`Not activating "${chunk}": ${result.problems.length} problem(s). Nothing was moved.`)
    console.error(formatProblems(result.problems))
    return 1
  }

  const replaced = result.moves.filter((move) => move.replaces).length
  console.log(`${dryRun ? 'Dry run: would move' : 'Moved'} ${result.moves.length} squad(s) of "${chunk}" into ${result.targetDir}/ `
    + `(${result.moves.length - replaced} new, ${replaced} replacing a live squad${result.newChunk ? '; new chunk' : ''}).`)
  for (const move of result.moves) console.log(`  ${move.from} -> ${move.to}${move.replaces ? '  (replaces)' : ''}`)
  console.log(dryRun ? `Would remove ${result.stagedDir}/.` : `Removed ${result.stagedDir}/.`)
  console.log('')
  console.log(dryRun ? 'After the real run, the activation PR still needs:' : 'The activation PR still needs:')
  followUpSteps(result).forEach((line) => console.log(line.startsWith('  ') ? `  ${line}` : `- ${line}`))
  return 0
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exit(main(process.argv.slice(2)))
}
