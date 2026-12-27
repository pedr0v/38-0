import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { build, type Rolldown } from 'vite'
import { lazyFilePreloads } from '../vite.module-preload'

// The two screens that share a stylesheet make Vite emit it as a chunk of its own and remove that chunk later.
const FILES = {
  'index.html': '<script type="module" src="./main.js"></script>',
  'main.js': `
    import { eager } from './eager.js'
    console.log(eager)
    window.open = (name) => ({
      client: () => import('./client.js'),
      screen: () => import('./screen.js'),
      nested: () => import('./nested.js'),
      first: () => import('./first.js'),
      second: () => import('./second.js'),
    })[name]()`,
  'other.html': '<script type="module" src="./other.js"></script>',
  'other.js': `import { eager } from './eager.js'\nconsole.log('other', eager)`,
  'eager.js': `export const eager = Date.now()`,
  'shared.js': `export const shared = Math.random()`,
  'styled.js': `import './styled.css'\nexport const styled = Math.random()`,
  'client.js': `import { shared } from './shared.js'\nexport const client = [shared, 'client']`,
  'screen.js': `import './screen.css'\nimport { shared } from './shared.js'\nexport const screen = [shared, 'screen']`,
  'nested.js': `import { styled } from './styled.js'\nexport const nested = [styled, 'nested']`,
  'first.js': `import './common.css'\nimport { styled } from './styled.js'\nimport { shared } from './shared.js'\nexport const first = [shared, styled, 'first']`,
  'second.js': `import './common.css'\nimport { shared } from './shared.js'\nexport const second = [shared, 'second']`,
  'screen.css': '.screen { color: red }',
  'styled.css': '.styled { color: green }',
  'common.css': '.common { color: blue }',
}

let root = ''
let output: Rolldown.RolldownOutput['output']

beforeAll(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'module-preload-')))
  for (const [name, text] of Object.entries(FILES)) writeFileSync(join(root, name), text)
  const result = await build({
    root,
    configFile: false,
    logLevel: 'silent',
    plugins: [lazyFilePreloads()],
    build: {
      write: false,
      minify: false,
      rolldownOptions: {
        input: { main: join(root, 'index.html'), other: join(root, 'other.html') },
        output: { entryFileNames: '[name].js', chunkFileNames: '[name].js', assetFileNames: '[name][extname]' },
      },
    },
  })
  output = (result as Rolldown.RolldownOutput).output
})

afterAll(() => rmSync(root, { recursive: true, force: true }))

function preloadsOf(file: string): string[] {
  const main = output.find((item) => item.fileName === 'main.js')
  if (main?.type !== 'chunk') throw new Error('main.js was not built')
  const paths = /m\.f\s*=\s*(\[.*?\])/.exec(main.code)
  const call = main.code.split('\n').find((line) => line.includes(`import("./${file}.js")`))
  const indexes = call && /__vite__mapDeps\((\[.*?\])\)/.exec(call)
  if (!paths || !indexes) throw new Error(`no preloads for ${file}.js in:\n${main.code}`)
  const all = JSON.parse(paths[1]) as string[]
  return (JSON.parse(indexes[1]) as number[]).map((index) => all[index]).sort()
}

describe('modulepreload in the built files', () => {
  it('leaves out a lazy file without a stylesheet, so a failed load can be tried again in WebKit', () => {
    expect(preloadsOf('client')).toEqual(['shared.js'])
  })

  it('keeps the lazy file while its import() waits for a stylesheet', () => {
    expect(preloadsOf('screen')).toEqual(['screen.css', 'screen.js', 'shared.js'])
  })

  it('keeps it when the stylesheet comes from a file it imports', () => {
    expect(preloadsOf('nested')).toEqual(['nested.js', 'styled.css', 'styled.js'])
  })

  it('keeps it when the stylesheet is shared with another lazy file', () => {
    expect(preloadsOf('second')).toEqual(['common.css', 'second.js', 'shared.js'])
  })

  it('does not change the preloads in the HTML', () => {
    const html = output.find((item) => item.fileName === 'index.html')
    expect(html?.type === 'asset' && String(html.source)).toMatch(/rel="modulepreload"[^>]*href="\/eager\.js"/)
  })
})
