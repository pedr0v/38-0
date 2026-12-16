// The admin panel's styles live in src/screens/AdminDashboard.css, loaded with the panel's lazy
// chunk, not in src/index.css, which every player downloads before the first screen.
import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { parseRules, selectorsOf } from './css-rules'

const root = resolve(__dirname, '..')
const read = (path: string) => readFileSync(join(root, path), 'utf8')
/** The files that render the admin panel: the screen and the sections it alone imports. */
const PANEL = [
  'src/screens/AdminDashboard.tsx',
  'src/components/AdminReferrals.tsx',
  'src/components/AdminNameResets.tsx',
  'src/components/AdminNameResetLog.tsx',
]
/** An admin class other screens show too: the ADMIN tag next to a name in a room or a table. */
const SHARED = ['admin-badge']

function sources(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) sources(path, out)
    else if (/\.(tsx?|jsx?|mjs|html)$/.test(entry.name)) out.push(relative(root, join(root, path)))
  }
  return out
}
const outside = [...sources('src'), ...sources('public'), ...sources('functions'), 'index.html']
  .filter((path) => !PANEL.includes(path))
  .map(read)
  .join('\n')
const panel = PANEL.map(read).join('\n')
const named = (text: string, name: string) => new RegExp(`(?<![\\w-])${name}(?![\\w-])`).test(text)
const classesOf = (selector: string) => [...selector.matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)].map(([, name]) => name)
/** A class the panel renders (or an admin-* name built at run time) and no other screen names. */
const seen = new Map<string, boolean>()
const panelOnly = (name: string) => {
  if (!seen.has(name)) seen.set(name, !named(outside, name) && (named(panel, name) || name.startsWith('admin-')))
  return seen.get(name)!
}

describe('admin stylesheet split', () => {
  const ADMIN = parseRules(read('src/screens/AdminDashboard.css'))
  const INDEX = parseRules(read('src/index.css'))

  it('loads the admin sheet with the panel only', () => {
    expect(read('src/screens/AdminDashboard.tsx')).toMatch(/^import '\.\/AdminDashboard\.css'$/m)
    // App.tsx imports the panel lazily; a static import anywhere else would pull the sheet into the
    // first-paint chunk again.
    for (const path of sources('src').filter((file) => file !== 'src/screens/AdminDashboard.tsx')) {
      expect(read(path), path).not.toMatch(/AdminDashboard\.css|from '(\.\.?\/)+(screens\/)?AdminDashboard'/)
    }
    expect(read('src/App.tsx')).toMatch(/lazyWithChunkRecovery\(\(\) => import\('\.\/screens\/AdminDashboard'\)/)
  })

  it('styles only elements of the panel in the admin sheet', () => {
    expect(ADMIN.length).toBeGreaterThan(100)
    const loose = ADMIN.flatMap((rule) => selectorsOf(rule.selector)).filter((selector) => !classesOf(selector).some(panelOnly))
    expect(loose).toEqual([])
  })

  it('leaves no rule of the panel in the main stylesheet', () => {
    const left = INDEX.flatMap((rule) => selectorsOf(rule.selector))
      .filter((selector) => classesOf(selector).some((name) => panelOnly(name) && !SHARED.includes(name)))
    expect(left).toEqual([])
  })

  it('keeps the shared admin tag in the main stylesheet', () => {
    for (const name of SHARED) {
      expect(named(outside, name), name).toBe(true)
      expect(INDEX.some((rule) => selectorsOf(rule.selector).some((selector) => classesOf(selector).includes(name))), name).toBe(true)
    }
  })
})
