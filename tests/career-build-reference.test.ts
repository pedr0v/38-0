import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, it } from 'vitest'
import { verifyCareerDist } from '../scripts/career-dist.mjs'

it('rebuilds Play from updated main after the split build lands', () => {
  const root = mkdtempSync(join(tmpdir(), 'career-build-reference-'))
  try {
    const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
    const write = (file: string, contents: string) => writeFileSync(join(root, file), contents)
    const packageJson = {
      name: 'career-build-fixture',
      version: '1.0.0',
      scripts: { build: 'node graph.mjs legacy', 'build:graph': 'node graph.mjs' },
    }
    write('package-lock.json', JSON.stringify({ lockfileVersion: 3, packages: { '': { name: packageJson.name, version: packageJson.version } } }))
    write('package.json', JSON.stringify(packageJson))
    write('play.txt', 'original Play')
    write('graph.mjs', `
      import { readFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
      const reference = process.env.CAREER_PLAY_REFERENCE === '1' || process.argv[2] === 'legacy'
      const entry = reference ? 'play.js' : 'career.js'
      rmSync('dist', { recursive: true, force: true })
      mkdirSync('dist/assets', { recursive: true })
      writeFileSync('dist/index.html', '<body><script type="module" src="/assets/' + entry + '"></script></body>')
      writeFileSync('dist/assets/' + entry, reference ? readFileSync('play.txt') : 'Career')
      if (!reference) {
        mkdirSync('dist/.vite')
        writeFileSync('dist/assets/bootstrap.js', 'export {}')
        writeFileSync('dist/.vite/manifest.json', JSON.stringify({ 'src/careerBootstrap.ts': { file: 'assets/bootstrap.js' } }))
      }
    `)
    git('init', '--quiet')
    const commitMain = (...files: string[]) => {
      git('add', '--', ...files)
      git('-c', 'core.hooksPath=/dev/null', '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--quiet', '-m', 'Build fixture')
      const sha = git('rev-parse', 'HEAD')
      git('update-ref', 'refs/remotes/origin/main', sha)
      return sha
    }
    const legacyMain = commitMain('package.json', 'package-lock.json', 'play.txt', 'graph.mjs')

    mkdirSync(join(root, 'scripts'))
    for (const script of ['build-career-dist.mjs', 'career-dist.mjs']) {
      write(`scripts/${script}`, readFileSync(resolve(import.meta.dirname, '../scripts', script), 'utf8'))
    }
    symlinkSync(resolve(import.meta.dirname, '../node_modules'), join(root, 'node_modules'), 'dir')
    packageJson.scripts.build = 'node scripts/build-career-dist.mjs'
    write('package.json', JSON.stringify(packageJson))
    const build = (sha: string) => {
      execFileSync(process.execPath, ['scripts/build-career-dist.mjs'], {
        cwd: root,
        env: { ...process.env, CAREER_BASELINE_SHA: sha, npm_config_offline: 'true' },
      })
      const dist = join(root, 'dist')
      const manifest = verifyCareerDist(dist)
      expect(manifest.baselineSha).toBe(sha)
      return readFileSync(join(dist, manifest.baseline.entry), 'utf8')
    }
    expect(build(legacyMain)).toBe('original Play')

    write('play.txt', 'Play fix after integration')
    const splitMain = commitMain('play.txt', 'package.json', 'scripts')
    expect(build(splitMain)).toBe('Play fix after integration')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}, 30_000)
