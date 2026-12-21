import { execFileSync, spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const checkout = 'tests/member-trial-card.test.ts'
const mutants = [
  {
    suite: checkout,
    test: 'selects the latest checkout',
    file: 'supabase/functions/asaas-reconcile/index.ts',
    guard: 'if (checkoutSession !== checkoutSessions[0]) continue\n      const refused = await refusedTrialOfCheckout(db, checkoutSession)',
    replacement: 'const refused = await refusedTrialOfCheckout(db, checkoutSession)',
  },
  {
    suite: checkout,
    test: 'keeps the approved payment',
    file: 'supabase/functions/_shared/membership.ts',
    guard: ".in('status', ['started', 'error', 'ignored'])",
    replacement: ".in('status', ['started', 'error', 'ignored', 'approved'])",
  },
  {
    suite: 'tests/match-invariants.test.ts',
    test: 'keeps an aggregate winner',
    file: 'supabase/functions/_shared/multiplayerHeadToHead.ts',
    guard: 'if ((!fixture.tieLeg || settledByShootout) && explicitWinner) return explicitWinner',
    replacement: 'if (explicitWinner) return explicitWinner',
  },
  {
    suite: 'tests/match-invariants.test.ts',
    test: 'matches an independent participant model',
    file: 'supabase/functions/_shared/mpCore/room.ts',
    guard: 'function finishComplete(work: Work): void {',
    replacement: `function finishComplete(work: Work): void {
      const live = work.state.live.state
      live.fixtures = live.fixtures.map(row => ({ ...row, homeGoals: 6, awayGoals: 0 }))`,
  },
  {
    suite: 'tests/match-invariants.test.ts',
    test: 'matches an independent participant model',
    file: 'supabase/functions/_shared/mpCore/room.ts',
    guard: 'round: live.round,\n    players,',
    replacement: 'round: live.round,\n    players: players.map((p, i) => ({ ...p, seatId: players[players.length - 1 - i].seatId })),',
  },
]

const root = mkdtempSync(join(tmpdir(), 'invariant-mutants-'))
function run({ suite, test }, mutated) {
  const result = spawnSync(process.execPath, [
    'node_modules/vitest/vitest.mjs', 'run', suite, '-t', test, '--maxWorkers=1', '--reporter=json',
  ], { cwd: root, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 })
  if (result.error) throw result.error
  if (result.status !== Number(mutated)) throw new Error(`${test} unexpected exit ${result.status}\n${result.stderr}`)
  const report = JSON.parse(result.stdout)
  const cases = report.testResults.flatMap(file => file.assertionResults).filter(item => item.fullName.includes(test))
  if (!cases.length) throw new Error(`Missing tests for ${test}`)
  if (!mutated) {
    if (!cases.every(item => item.status === 'passed')) throw new Error(`Invalid baseline for ${test}`)
    return
  }
  const failure = cases.find(item => item.status === 'failed' && item.failureMessages.some(msg => msg.includes('AssertionError')))
  if (!failure) throw new Error(`No assertion caught the mutant for ${test}`)
  console.log('Detected', failure.fullName, failure.failureMessages[0].split('\n')[0])
}

try {
  // Copy only tracked inputs. Never change the working tree or load local environment files.
  const files = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
  for (const file of files.split('\0')) {
    if (!file || /(^|\/)\.env(\.|$)/.test(file)) continue
    const target = join(root, file)
    mkdirSync(dirname(target), { recursive: true })
    copyFileSync(file, target)
  }
  symlinkSync(realpathSync('node_modules'), join(root, 'node_modules'), 'dir')
  for (const mutant of mutants) {
    const target = join(root, mutant.file)
    const source = readFileSync(target, 'utf8')
    if (source.split(mutant.guard).length !== 2) throw new Error(`Expected one guard in ${mutant.file}`)
    run(mutant, false)
    writeFileSync(target, source.replace(mutant.guard, mutant.replacement))
    run(mutant, true)
    writeFileSync(target, source)
  }
} finally {
  rmSync(root, { recursive: true, force: true })
}
