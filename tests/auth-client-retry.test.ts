// The file of the Auth client, asked for again after it failed to load. It runs the production build of
// src/lib/supabase.ts, because only the build gives the client a file of its own.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { build } from 'vite'

// Loads the built file in a process of its own. While the file is down its code throws, and Node keeps
// that failure for the address, as Safari does with a file that did not load.
const PAGE = `
import { registerHooks } from 'node:module'
const requests = []
let down = true
registerHooks({
  load(url, context, next) {
    const { pathname, search } = new URL(url)
    if (!pathname.endsWith('/client.js')) return next(url, context)
    requests.push(search)
    if (!down) return next(url, context)
    return { format: 'module', shortCircuit: true, source: 'throw new TypeError("Importing a module script failed.")' }
  },
})
globalThis.window = new EventTarget()
globalThis.document = {
  getElementsByTagName: () => [], querySelector: () => null, createElement: () => ({}), head: { appendChild() {} },
  addEventListener() {},
}
// Each query gives a new copy of the page's code, and the failures stay remembered: a page opened in the same tab.
const openPage = async (name) => (await import('./main.js?page=' + name)).getSupabase
const load = (getSupabase) => getSupabase().then((client) => typeof client.auth.signInWithOAuth, (error) => error.message)
const first = await openPage('first')
const answers = [await load(first), await load(first)]
const second = await openPage('second')
answers.push(await load(second))
down = false
const third = await openPage('third')
answers.push(await load(second), await load(third))
const same = await Promise.all([third(), third()]).then(([one, other]) => one === other, () => false)
console.log(JSON.stringify({ answers, requests, same }))
process.exit(0)
`

let root = ''

beforeAll(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'auth-client-retry-')))
  await build({
    configFile: false,
    logLevel: 'silent',
    define: {
      'import.meta.env.VITE_SUPABASE_URL': JSON.stringify('https://project.test'),
      'import.meta.env.VITE_SUPABASE_ANON_KEY': JSON.stringify('anon'),
    },
    build: {
      outDir: root,
      rolldownOptions: {
        input: { main: resolve(import.meta.dirname, '../src/lib/supabase.ts') },
        preserveEntrySignatures: 'strict',
        output: {
          entryFileNames: '[name].js',
          chunkFileNames: ({ moduleIds }) =>
            moduleIds.some((id) => id.includes('/@supabase/supabase-js/')) ? 'client.js' : '[name].js',
        },
      },
    },
  })
  writeFileSync(join(root, 'page.mjs'), PAGE)
}, 60_000)

afterAll(() => rmSync(root, { recursive: true, force: true }))

it('asks for the file under an address the tab never used, so Safari can load it on this page and on the next ones', () => {
  const output = execFileSync(process.execPath, [join(root, 'page.mjs')], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  const { answers, requests, same } = JSON.parse(output) as { answers: string[]; requests: string[]; same: boolean }
  const failed = 'Importing a module script failed.'
  expect(answers).toEqual([failed, failed, failed, 'function', 'function'])
  expect(same).toBe(true)
  // Only the first page asks for the plain address: Node, like Safari, fails it from memory afterwards.
  expect(requests).toEqual(['', ...Array.from({ length: 5 }, () => expect.stringMatching(/^\?retry=/) as string)])
  expect(new Set(requests).size).toBe(requests.length)
})
