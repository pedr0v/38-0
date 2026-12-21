import { globSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { ESLint, Linter, RuleTester, type Rule } from 'eslint'
import tseslint from 'typescript-eslint'
import { describe, expect, it } from 'vitest'
import local from '../eslint-rules/local-plugin.mjs'
import { createConfig, FOCUS_TRAP_FILE, RUNTIME_BRIDGES, RUNTIME_ZONES } from '../eslint.config.js'

// A busy machine can take seconds to load the parser, so each case gets 30 s.
const CASE_TIMEOUT_MS = 30_000
RuleTester.describe = (name: string, run: () => void) => describe(name, { timeout: CASE_TIMEOUT_MS }, run)
RuleTester.it = it
RuleTester.itOnly = it.only

// The rules read paths relative to the lint root, which is the working directory of Vitest.
const root = process.cwd()
const file = (relative: string) => path.join(root, relative)
const rules = local.rules as Record<string, Rule.RuleModule>
const tester = new RuleTester({ languageOptions: { parser: tseslint.parser } })

const zones = {
  src: 'the browser app (Vite)',
  'supabase/functions': 'Deno (Supabase Edge Functions)',
  functions: 'Cloudflare Pages Functions',
  workers: 'Cloudflare Workers',
}
const options = [{
  zones,
  allow: [
    { from: ['workers/**'], to: ['supabase/functions/_shared/mpCore/**'], because: 'The room reducer runs in every runtime.' },
    { from: ['functions/**'], to: ['src/shareLinks.ts'], because: 'The Pages Functions read a share link as the app does.' },
  ],
}]

tester.run('local/import-boundary', rules['import-boundary'], {
  valid: [
    { filename: file('src/a.ts'), code: "import { b } from './b'", options },
    { filename: file('src/a.ts'), code: "import { useState } from 'react'", options },
    { filename: file('src/a.ts'), code: 'const messages = await import(`./i18n/${lang}.json`)', options },
    { filename: file('supabase/functions/room/index.ts'), code: "import { c } from '../_shared/c.ts'", options },
    { filename: file('supabase/functions/room/index.ts'), code: "import { z } from 'npm:zod'", options },
    { filename: file('workers/mp-rooms/src/a.ts'), code: "import { room } from '../../../supabase/functions/_shared/mpCore/room.ts'", options },
    // An import without an extension matches the allow entry of its file.
    { filename: file('functions/s/[code].ts'), code: "import { parse } from '../../src/shareLinks'", options },
    // Tests and scripts sit outside every runtime folder.
    { filename: file('tests/a.test.ts'), code: "import { a } from '../src/a'\nimport { w } from '../workers/w/src/w'", options },
    { filename: file('scripts/build.mjs'), code: "import { e } from '../supabase/functions/_shared/e.ts'", options },
    // A type import inside its own folder, of a package or through an allow entry.
    { filename: file('src/App.tsx'), code: "let load: Promise<typeof import('./career/runtime')> | undefined", options },
    { filename: file('src/nativeBilling.ts'), code: "type P = typeof import('capacitor-plugin-cdv-purchase')", options },
    { filename: file('workers/mp-rooms/src/a.ts'), code: "type R = import('../../../supabase/functions/_shared/mpCore/room.ts').Room", options },
  ],
  invalid: [
    {
      filename: file('functions/_document-head.ts'),
      code: "import { L } from '../src/i18n'",
      options,
      errors: [{
        messageId: 'crossing',
        data: { from: 'functions', to: 'src', fromRuntime: zones.functions, toRuntime: zones.src, target: 'src/i18n' },
      }],
    },
    {
      // supabase/functions is its own folder, not a part of functions.
      filename: file('supabase/functions/_shared/a.ts'),
      code: "import { b } from '../../../src/b.ts'",
      options,
      errors: [{ messageId: 'crossing', data: { from: 'supabase/functions', to: 'src', fromRuntime: zones['supabase/functions'], toRuntime: zones.src, target: 'src/b.ts' } }],
    },
    {
      // An allow entry holds only for the folders it names in from.
      filename: file('src/mpRoomSocket.ts'),
      code: "import { decode } from '../supabase/functions/_shared/mpCore/protocol.ts'",
      options,
      errors: [{ messageId: 'crossing' }],
    },
    {
      filename: file('src/a.ts'),
      code: [
        "export * from '../workers/w/src/a'",
        "export { b } from '../workers/w/src/b'",
        "const c = await import('../workers/w/src/c')",
        "const d = require('../workers/w/src/d')",
        "const e = new URL('../workers/w/src/e.ts', import.meta.url)",
        "import f = require('../workers/w/src/f')",
      ].join('\n'),
      options,
      errors: Array.from({ length: 6 }, () => ({ messageId: 'crossing' })),
    },
    {
      // A type import loads no code, but the folders still ship apart.
      filename: file('src/a.ts'),
      code: "type W = typeof import('../workers/w/src/w')\ntype E = import('../workers/w/src/env').Env",
      options,
      errors: [
        { messageId: 'crossing', data: { from: 'src', to: 'workers', fromRuntime: zones.src, toRuntime: zones.workers, target: 'workers/w/src/w' } },
        { messageId: 'crossing', data: { from: 'src', to: 'workers', fromRuntime: zones.src, toRuntime: zones.workers, target: 'workers/w/src/env' } },
      ],
    },
    {
      // Vite resolves /path from the root and loads a file behind a query.
      filename: file('src/a.ts'),
      code: "import w from '/workers/w/src/w.ts?raw'",
      options,
      errors: [{ messageId: 'crossing', data: { from: 'src', to: 'workers', fromRuntime: zones.src, toRuntime: zones.workers, target: 'workers/w/src/w.ts' } }],
    },
    {
      filename: file('src/a.ts'),
      code: 'const mod = await import(name)',
      options,
      errors: [{ messageId: 'unknown' }],
    },
    {
      // A template loads from the folder before its first value.
      filename: file('src/a.ts'),
      code: 'const a = await import(`../workers/w/src/${name}.ts`)\nconst b = await import(`../${name}`)\nconst c = await import(`${name}.ts`)',
      options,
      errors: [{ messageId: 'crossing', data: { from: 'src', to: 'workers', fromRuntime: zones.src, toRuntime: zones.workers, target: 'workers/w/src' } }, { messageId: 'unknown' }, { messageId: 'unknown' }],
    },
  ],
})

describe('local/import-boundary options', () => {
  const lint = (allow: unknown[]) => new Linter().verify('export {}', {
    files: ['**/*.ts'],
    plugins: { local: { ...local, rules } },
    rules: { 'local/import-boundary': ['error', { zones, allow }] },
  }, 'src/a.ts')

  it('refuses an allow entry without its reason', () => {
    expect(() => lint([{ from: ['src/**'], to: ['workers/**'] }])).toThrow(/because/)
    expect(() => lint([{ from: ['src/**'], to: ['workers/**'], because: 'shared' }])).toThrow(/shorter than 20/)
  })
})

tester.run('local/no-silent-catch', rules['no-silent-catch'], {
  valid: [
    "try { a() } catch (error) { console.warn('a failed', error) }",
    "try { a() } catch { console.error('a failed') }",
    "try { a() } catch { throw new Error('a failed') }",
    'try { a() } catch { return null }',
    "try { a() } catch { failed = true }",
    'try { a() } catch (error) { return { ok: false, error } }',
    'p.catch(error => reject(error))',
    'p.catch(() => null)',
    "p.catch(() => ({ ok: false, reason: 'read-failed' }))",
    'p.catch(console.error)',
    "p.catch(() => { logWarning('p failed') })",
    "try { a() } catch (error) { console.warn('a failed', error); return undefined }",
    "p.then(onOk, error => console.warn('p failed', error))",
    // The first argument of .then handles success, so it may yield nothing.
    'p.then(() => undefined)',
    "p.then(() => {}, () => ({ ok: false }))",
    'p.then(onOk)',
    // A sequence that yields a value, or calls something first, decides what the failure means.
    'p.catch(error => (error, null))',
    "p.catch(error => (console.warn('p failed', error), undefined))",
    "for (const a of as) { try { a() } catch (error) { console.warn('a failed', error); continue } }",
    "for (const a of as) { try { a() } catch (error) { console.warn('a failed', error); break } }",
    // Type syntax around a value that is not inert keeps it a value.
    'p.catch(error => (error, null as unknown))',
    'p.catch(error => fallback(error) as unknown)',
    'try { a() } catch (error) { if (error) { report(error) } }',
    'try { a() } catch (error) { if (retry(error)) {} }',
    'try { a() } catch (error) { if (error) {} else { report(error) } }',
    'try { a() } catch (error) { l: { report(error); break l } }',
  ].map(code => ({ code: `function f() { ${code} }` })),
  invalid: [
    'try { a() } catch {}',
    'try { a() } catch { /* the task still runs */ }',
    'try { a() } catch (error) { return }',
    // An explicit undefined is the value of a call that found nothing, so it hides the failure on both sides.
    'try { a() } catch { return undefined }',
    'try { a() } catch { return void 0 }',
    // Naming the error only quiets the unused variable.
    'try { a() } catch (e) { void e }',
    'try { a() } catch (error) { error }',
    'try { a() } catch (error) { void error; return }',
    'try { a() } catch (error) { return void error }',
    'try { a() } catch { 0 }',
    "try { a() } catch { 'ignored' }",
    'try { a() } catch (error) { error, error }',
    'try { a() } catch (error) { return (error, undefined) }',
    // Skipping the failed item drops the failure as quietly as an empty catch.
    'for (const a of as) { try { a() } catch { continue } }',
    'while (next()) { try { a() } catch (error) { void error; continue } }',
    // Ending the loop drops the failure as quietly as a return without a value.
    'for (const a of as) { try { a() } catch { break } }',
    'outer: for (const a of as) { for (const b of a) { try { b() } catch { break outer } } }',
    'for (const a of as) { try { a() } catch { { continue } } }',
    'try { a() } catch { l: { break l } }',
    'try { a() } catch (error) { if (error) {} }',
    'try { a() } catch (error) { if (error) { void error } else return }',
    // Type syntax changes nothing at run time.
    'try { a() } catch (error) { error as unknown }',
    'try { a() } catch (error) { return (error!, undefined) }',
    'try { a() } catch (error) { void (error, 0) }',
    'p.catch(() => {})',
    'p.catch(function () {})',
    'p.catch(() => undefined)',
    'p.catch(() => void 0)',
    'p.catch(error => void error)',
    'p.catch(error => (error, undefined))',
    'p.catch(error => (error, void 0))',
    'p.then(onOk, error => (error, 0, undefined))',
    'p.catch(error => (error as unknown, undefined))',
    'p.catch(error => (error!, undefined))',
    'p.catch(error => (error satisfies unknown, undefined))',
    'p.catch(error => (<unknown>error, undefined))',
    'p.catch(error => undefined as unknown)',
    'p.catch(error => ((error as unknown)!, undefined))',
    'p.catch(error => (error, undefined) as unknown)',
    'p.catch(error => void (error, 0))',
    'p.catch(noop)',
    'p.then(onOk, () => {})',
    'p.then(onOk, () => undefined)',
    'p.then(undefined, function (error) { void error })',
    'p.then(onOk, ignore)',
    'p?.then(onOk, () => {})',
  ].map(code => ({ code: `function f() { ${code} }`, errors: [{ messageId: 'silent' as const }] })),
})

describe('eslint.config.js', () => {
  // The sources below are not files on disk, so no tsconfig project can give them types.
  const eslint = new ESLint({ overrideConfig: tseslint.configs.disableTypeChecked })
  const ruleIds = async (source: string, filePath: string) => {
    const [result] = await eslint.lintText(source, { filePath })
    return result.messages.map(({ ruleId }) => ruleId)
  }

  it('checks every runtime folder for imports of another', async () => {
    expect(await ruleIds("export { L } from '../src/i18n'\n", 'functions/_probe.ts')).toContain('local/import-boundary')
    expect(await ruleIds("export { x } from '../../../src/i18n'\n", 'workers/mp-api/src/probe2.ts')).toContain('local/import-boundary')
    expect(await ruleIds("export { x } from '../workers/mp-api/src/env.ts'\n", 'src/probe.ts')).toContain('local/import-boundary')
    expect(await ruleIds("export type X = typeof import('../workers/mp-api/src/env.ts')\n", 'src/probe.ts')).toContain('local/import-boundary')
    expect(await ruleIds("export { x } from '../../../supabase/functions/_shared/mpCore/room.ts'\n", 'workers/mp-api/src/probe2.ts'))
      .not.toContain('local/import-boundary')
  })

  it('checks catches in server code only', async () => {
    const source = 'export const f = (p: Promise<void>) => p.catch(() => {})\n'
    expect(await ruleIds(source, 'supabase/functions/_shared/probe.ts')).toContain('local/no-silent-catch')
    expect(await ruleIds(source, 'workers/mp-api/src/probe2.ts')).toContain('local/no-silent-catch')
    expect(await ruleIds(source, 'functions/_probe.ts')).toContain('local/no-silent-catch')
    expect(await ruleIds(source, 'src/probe.ts')).not.toContain('local/no-silent-catch')
  })

  it('keeps the Tab key in the shared focus trap', async () => {
    const trapHits = async (source: string, filePath: string) => {
      const [result] = await eslint.lintText(source, { filePath })
      return result.messages.filter(({ ruleId, message }) => ruleId === 'no-restricted-syntax' && message.includes(FOCUS_TRAP_FILE))
    }
    // One shape per source, each side of a comparison on its own, so no selector hides behind another.
    const handlers = [
      "export const f = (e: KeyboardEvent) => e.key === 'Tab'\n",
      "export const f = (event: KeyboardEvent) => { if (event.key !== 'Tab') return }\n",
      "export const f = (key: string) => 'Tab' == key\n",
      "export const f = (e: KeyboardEvent) => e['key'] === 'Tab'\n",
      'export const f = (e: KeyboardEvent) => e.code === `Tab`\n',
      'export const f = (e: KeyboardEvent) => `Tab` === e.key\n',
      "export const f = (e: KeyboardEvent) => { switch (e.key) { case 'Tab': return 1 } }\n",
      'export const f = (e: KeyboardEvent) => e.keyCode === 9\n',
      'export const f = (e: KeyboardEvent) => 9 === e.keyCode\n',
      'export const f = (e: KeyboardEvent) => e.which == 9\n',
      'export const f = (e: KeyboardEvent) => 9 !== e.which\n',
      "export const f = (e: KeyboardEvent) => e['keyCode'] === 9\n",
      "export const f = (e: KeyboardEvent) => 9 === e['which']\n",
      "export const f = (e: KeyboardEvent) => ['Escape', 'Tab'].includes(e.key)\n",
      "export const f = (e: KeyboardEvent) => ['Tab'].includes(e['code'])\n",
      "export const f = (key: string) => ['Tab'].includes(key)\n",
      "const keys = new Set(['Escape', 'Tab'])\nexport const f = (e: KeyboardEvent) => keys.has(e.key)\n",
      "const onKey = { Tab: () => 1 }\nexport const f = (e: KeyboardEvent) => onKey[e.key as 'Tab']?.()\n",
      "const onKey: Record<string, () => number> = { 'Tab': () => 1 }\nexport const f = (e: KeyboardEvent) => onKey[e.key]?.()\n",
    ]
    for (const source of handlers) {
      expect(await trapHits(source, 'src/components/probe.tsx'), source).not.toHaveLength(0)
    }
    const others = [
      "export const f = (e: KeyboardEvent) => e.key === 'Escape'\n",
      "export const label = 'Tab'\n",
      'export const f = (e: KeyboardEvent) => e.keyCode === 13\n',
      "export const f = (e: KeyboardEvent) => e['keyCode'] === 13\n",
      'export const f = (e: { size: number }) => e.size === 9\n',
      'export const f = (k: string, n: number) => `Tab${n}` === k\n',
      'export const f = (k: string, n: number) => k === `Tab${n}`\n',
      "export const f = (kind: string) => ['Tab', 'Panel'].includes(kind)\n",
      "export const f = (e: KeyboardEvent) => ['Escape'].includes(e.key)\n",
      "export const kinds = new Set(['Panel'])\n",
      'export const f = ({ Tab }: { Tab: number }) => Tab\n',
    ]
    for (const source of others) {
      expect(await trapHits(source, 'src/components/probe.tsx'), source).toHaveLength(0)
    }
    // The hook reads the key itself: the same source fails anywhere else in src/.
    const hook = readFileSync(path.join(root, FOCUS_TRAP_FILE), 'utf8')
    expect(await trapHits(hook, FOCUS_TRAP_FILE)).toHaveLength(0)
    expect(await trapHits(hook, 'src/components/probeTrap.ts')).not.toHaveLength(0)
    // The hook keeps the flag rules of src/, and tests fire Tab as they need.
    expect(await ruleIds("export const f = (x: string) => remoteFlag(x)\n", FOCUS_TRAP_FILE)).toContain('no-restricted-syntax')
    expect(await trapHits(handlers[0], 'tests/probe.test.ts')).toHaveLength(0)
  })

  it('keeps the flag metadata out of every client file', async () => {
    const source = "export { flagMetadata } from '../flags/metadata'\n"
    expect(await ruleIds(source, 'src/components/probe.tsx')).toContain('flags/no-metadata-import')
    expect(await ruleIds(source, FOCUS_TRAP_FILE)).toContain('flags/no-metadata-import')
  })

  it('keeps the Tab rule on the flag metadata file while it reports an expired flag', async () => {
    // A date past every removal date turns on the block that reports expired flags in metadata.ts.
    const expired = new ESLint({
      overrideConfigFile: true,
      overrideConfig: [...createConfig('2099-12-31'), tseslint.configs.disableTypeChecked],
    })
    const [result] = await expired.lintText("export const f = (e: KeyboardEvent) => e.key === 'Tab'\n", { filePath: 'src/flags/metadata.ts' })
    const messages = result.messages.filter(({ ruleId }) => ruleId === 'no-restricted-syntax').map(({ message }) => message)
    expect(messages.some(message => message.includes('expired on'))).toBe(true)
    expect(messages.some(message => message.includes(FOCUS_TRAP_FILE))).toBe(true)
  })

  it('names files that exist in every allow entry, each with its reason', () => {
    const folders = Object.keys(RUNTIME_ZONES)
    for (const entry of RUNTIME_BRIDGES) {
      expect(entry.because.length).toBeGreaterThanOrEqual(20)
      for (const pattern of [...entry.from, ...entry.to]) {
        expect(globSync(pattern, { cwd: root }), pattern).not.toHaveLength(0)
        expect(folders.some(folder => pattern.startsWith(`${folder}/`)), pattern).toBe(true)
      }
    }
  })
})
