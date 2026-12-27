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
const { getSupabase } = await import('./main.js')
const load = () => getSupabase().then((client) => typeof client.auth.signInWithOAuth, (error) => error.message)
const answers = [await load(), await load()]
down = false
answers.push(await load())
const same = await Promise.all([getSupabase(), getSupabase()]).then(([one, other]) => one === other, () => false)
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

it('asks for the file under a new address after each failure, so Safari can load it without a reload', () => {
  const output = execFileSync(process.execPath, [join(root, 'page.mjs')], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  expect(JSON.parse(output)).toEqual({
    answers: ['Importing a module script failed.', 'Importing a module script failed.', 'function'],
    requests: ['', '?retry=1', '?retry=2'],
    same: true,
  })
})
