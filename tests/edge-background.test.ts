import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { keepAlive } from '../supabase/functions/_shared/background'
import { captureForUsers, runInBackground } from '../supabase/functions/_shared/posthog'
import { retryRailReplacementsInBackground } from '../supabase/functions/_shared/railReplacementRetry'

type DenoShim = { env: { get: (name: string) => string | undefined } }

/** An edge runtime that records what it was asked to keep the worker alive for. */
function edgeRuntime() {
  const kept: Promise<unknown>[] = []
  vi.stubGlobal('EdgeRuntime', { waitUntil: (task: Promise<unknown>) => { kept.push(task) } })
  return kept
}

/** The three shapes of a runtime that cannot take the task. */
const NO_RUNTIME: Array<[string, () => void]> = [
  ['there is no EdgeRuntime', () => vi.stubGlobal('EdgeRuntime', undefined)],
  ['EdgeRuntime has no waitUntil', () => vi.stubGlobal('EdgeRuntime', {})],
  ['waitUntil throws', () => vi.stubGlobal('EdgeRuntime', { waitUntil: () => { throw new Error('worker is shutting down') } })],
]

beforeEach(() => {
  ;(globalThis as typeof globalThis & { Deno?: DenoShim }).Deno = { env: { get: () => undefined } }
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('keepAlive', () => {
  it('hands the runtime the task itself, and does not wait for it', () => {
    const kept = edgeRuntime()
    const task = new Promise<void>(() => {})
    expect(keepAlive(task)).toBeUndefined()
    expect(kept).toHaveLength(1)
    expect(kept[0]).toBe(task)
  })

  it.each(NO_RUNTIME)('does not throw when %s', (_name, install) => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    install()
    expect(() => keepAlive(Promise.resolve())).not.toThrow()
  })

  it('logs a fixed reason when the runtime refuses the task', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    NO_RUNTIME[2][1]()
    keepAlive(Promise.resolve())
    // The name of the error only: its message is the runtime's, not ours.
    expect(warn.mock.calls).toEqual([['[background] waitUntil refused the task', 'Error']])
  })
})

describe('the Edge Functions share one waitUntil', () => {
  const functionsDir = resolve(import.meta.dirname, '../supabase/functions')
  const shared = join(functionsDir, '_shared')
  const read = (name: string) => readFileSync(join(shared, name), 'utf8')
  /** The source without comments: several headers describe EdgeRuntime.waitUntil in prose. */
  const code = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')

  function sources(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) return sources(path)
      return /\.ts$/.test(entry.name) && !entry.name.endsWith('.d.ts') ? [path] : []
    })
  }

  it('only background.ts talks to EdgeRuntime', () => {
    const files = sources(functionsDir)
    expect(files.length).toBeGreaterThan(100)
    const talking = files
      .filter((path) => /\bEdgeRuntime\b|\bwaitUntil\b/.test(code(readFileSync(path, 'utf8'))))
      .map((path) => relative(functionsDir, path))
    expect(talking).toEqual(['_shared/background.ts'])
  })

  it('background.ts imports only the error label, and the rail retry does not import analytics', () => {
    const own = code(read('background.ts'))
    expect([...own.matchAll(/\bimport\b[^\n]*/g)].map((match) => match[0])).toEqual(["import { errorName } from './errorLabel.ts'"])
    expect(code(read('errorLabel.ts'))).not.toMatch(/\bimport\b/)
    const imports = [...code(read('railReplacementRetry.ts')).matchAll(/from '([^']+)'/g)].map((match) => match[1])
    expect(imports).toContain('./background.ts')
    expect(imports.filter((path) => /posthog|ga4|analytics/i.test(path))).toEqual([])
  })
})

describe('runInBackground (analytics tasks)', () => {
  it('hands the runtime a promise that settles with the task and never rejects', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const kept = edgeRuntime()
    let finish!: () => void
    const task = new Promise<void>((resolve) => { finish = resolve })
    expect(runInBackground(task)).toBeUndefined()
    expect(kept).toHaveLength(1)
    let settled = false
    void kept[0].then(() => { settled = true })
    await Promise.resolve()
    expect(settled).toBe(false)
    finish()
    await kept[0]
    expect(warn).not.toHaveBeenCalled()

    runInBackground(Promise.reject(new TypeError('https://example.invalid/?api_secret=leak')))
    expect(kept).toHaveLength(2)
    await expect(kept[1]).resolves.toBeUndefined()
    // The name of the error only: a fetch error message can carry the request URL.
    expect(warn.mock.calls).toEqual([['[posthog] background task failed', 'TypeError']])
  })

  it.each(NO_RUNTIME)('still swallows a failed task when %s', async (name, install) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    install()
    expect(() => runInBackground(Promise.reject('not an error'))).not.toThrow()
    const refused = name === 'waitUntil throws' ? [['[background] waitUntil refused the task', 'Error']] : []
    await vi.waitFor(() =>
      expect(warn.mock.calls).toEqual([...refused, ['[posthog] background task failed', 'unknown-error']]),
    )
  })
})

describe('captureForUsers', () => {
  const db = { from: () => { throw new Error('no read without POSTHOG_KEY') } }

  it('hands the runtime the same promise it returns', async () => {
    const kept = edgeRuntime()
    const task = captureForUsers(db, [])
    expect(kept).toEqual([task])
    expect(kept[0]).toBe(task)
    expect(await task).toEqual({ allowed: 0, skipped: 0, consentReadFailed: false })
  })

  it.each(NO_RUNTIME)('still returns the summary when %s', async (_name, install) => {
    install()
    expect(await captureForUsers(db, [])).toEqual({ allowed: 0, skipped: 0, consentReadFailed: false })
  })
})

describe('retryRailReplacementsInBackground', () => {
  // A database that cannot be read: the round logs it and ends with nothing run.
  const db = {} as never
  const deps = {} as never

  it('hands the runtime the same round it returns', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const kept = edgeRuntime()
    const round = retryRailReplacementsInBackground(db, deps, { userId: 'account-a', budgetMs: 1000 })
    expect(kept).toHaveLength(1)
    expect(kept[0]).toBe(round)
    expect(await round).toEqual({ outcomes: [], left: 0 })
  })

  it.each(NO_RUNTIME)('still runs the round when %s', async (_name, install) => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    install()
    expect(await retryRailReplacementsInBackground(db, deps, { userId: 'account-b', budgetMs: 1000 })).toEqual({ outcomes: [], left: 0 })
    expect(error).toHaveBeenCalledTimes(1)
  })
})
