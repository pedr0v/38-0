import { execFileSync } from 'node:child_process'
import { closeSync, mkdtempSync, mkdirSync, openSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { loadEnv } from 'vite'
import { composeCareerDist } from './career-dist.mjs'

const root = resolve(import.meta.dirname, '..')
const baseline = process.env.CAREER_BASELINE_SHA
if (!baseline || !/^[0-9a-f]{40}$/.test(baseline)) {
  throw new Error('Set CAREER_BASELINE_SHA to the full reviewed main commit for this candidate')
}
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
git('merge-base', '--is-ancestor', baseline, 'refs/remotes/origin/main')
if (git('ls-tree', baseline, '--', 'scripts/build-career-dist.mjs')) {
  throw new Error('CAREER_BASELINE_SHA must identify a main build with an independent Play entry')
}

const config = loadEnv('production', root, '')
const buildSha = config.CF_PAGES_COMMIT_SHA || config.GITHUB_SHA || git('rev-parse', '--short=7', 'HEAD')
const env = {
  ...process.env,
  ...Object.fromEntries(Object.entries(config).filter(([name]) => name.startsWith('VITE_'))),
  CF_PAGES_COMMIT_SHA: buildSha,
}
const scratch = mkdtempSync(join(tmpdir(), '38zero-career-'))
const checkout = join(scratch, 'main')
const archive = join(scratch, 'main.tar')

function run(command, args, cwd) {
  execFileSync(command, args, { cwd, env, stdio: 'inherit' })
}

try {
  const fd = openSync(archive, 'w')
  try {
    execFileSync('git', ['archive', baseline], { cwd: root, stdio: ['ignore', fd, 'inherit'] })
  } finally {
    closeSync(fd)
  }
  mkdirSync(checkout)
  run('tar', ['-xf', archive, '-C', checkout], scratch)
  run('npm', ['ci', '--include=dev', '--no-audit', '--no-fund'], checkout)
  run('npm', ['run', 'build'], checkout)
  run('npm', ['run', 'build:graph'], root)
  console.log('[career-dist]', composeCareerDist(join(root, 'dist'), join(checkout, 'dist'), baseline))
} finally {
  rmSync(scratch, { recursive: true, force: true })
}
