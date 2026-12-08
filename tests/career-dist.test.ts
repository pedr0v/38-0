import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { composeCareerDist, verifyCareerDist } from '../scripts/career-dist.mjs'

const sha = 'a'.repeat(40)
let scratch: string
let baseline: string
let candidate: string

function asset(dir: string, file: string, bytes: string) {
  writeFileSync(join(dir, 'assets', file), bytes)
}

function build(dir: string, entry: string) {
  mkdirSync(join(dir, 'assets'), { recursive: true })
  asset(dir, entry, 'import "./vendor.js"')
  asset(dir, 'vendor.js', 'export {}')
  asset(dir, 'theme.css', 'body {}')
  writeFileSync(join(dir, 'index.html'), `<!doctype html><html><head>
    <link rel="modulepreload" href="/assets/vendor.js">
    <link rel="preload" as="style" href="/assets/theme.css">
    <noscript><link rel="stylesheet" href="/assets/theme.css"></noscript>
    </head><body><div id="root"></div>
    <script type="module" src="/assets/${entry}"></script></body></html>`)
}

describe('composed Career dist', () => {
  beforeEach(() => {
    scratch = mkdtempSync(join(tmpdir(), 'career-dist-test-'))
    baseline = join(scratch, 'baseline')
    candidate = join(scratch, 'candidate')
    build(baseline, 'play.js')
    build(candidate, 'career.js')
    asset(candidate, 'bootstrap.js', 'export {}')
    asset(baseline, 'lazy.js', 'export {}')
    mkdirSync(join(candidate, '.vite'))
    writeFileSync(join(candidate, '.vite', 'manifest.json'), JSON.stringify({
      'src/careerBootstrap.ts': { file: 'assets/bootstrap.js', imports: ['vendor'] },
      vendor: { file: 'assets/vendor.js' },
    }))
  })

  afterEach(() => rmSync(scratch, { recursive: true, force: true }))

  it('keeps both graphs local and declares only the bootstrap as a live asset', () => {
    const result = composeCareerDist(candidate, baseline, sha)
    expect(result.baselineSha).toBe(sha)
    expect(readFileSync(join(candidate, 'assets', 'play.js'))).toEqual(readFileSync(join(baseline, 'assets', 'play.js')))
    const html = readFileSync(join(candidate, 'index.html'), 'utf8')
    expect([...html.matchAll(/<script type="module"[^>]+src="([^"]+)"/g)].map(match => match[1])).toEqual(['/assets/bootstrap.js'])
    expect(html).toMatch(/<html data-career-composed\b/)
    expect(html).not.toMatch(/<link[^>]+\/assets\//)
    expect(verifyCareerDist(candidate)?.baseline.entry).toBe('/assets/play.js')
    rmSync(join(candidate, 'assets', 'lazy.js'))
    expect(() => verifyCareerDist(candidate)).toThrow(/Missing or modified Career asset: \/assets\/lazy\.js/)
  })

  it('rejects the same asset URL when the inputs contain different bytes', () => {
    asset(baseline, 'vendor.js', 'export const different = true')
    expect(() => composeCareerDist(candidate, baseline, sha)).toThrow(/Career graph asset collision: \/assets\/vendor\.js/)
  })
})
