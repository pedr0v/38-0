// The Members tab's analytics plane bleeds to the viewport's edges by centring a 100vw band on
// the page. Beside the desktop rail the page is the column right of the rail, not the viewport's
// centre, so that band ran under the rail and scrolled the page sideways. Under the rail the plane
// must stay inside the column.
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { declared, parseRules, selectorsOf } from './css-rules'

const root = resolve(__dirname, '..')
const read = (path: string) => readFileSync(join(root, path), 'utf8')
const RULES = parseRules(read('src/screens/AdminDashboard.css'))
const PLANE = '.admin-members-analytics'
const RAIL = `html.app-shell-rail ${PLANE}`

/** The value a property ends with across the top-level rules for a selector, longhands last. */
function inline(selector: string, property: 'margin' | 'padding') {
  let value: string | null = null
  for (const rule of RULES) {
    if (rule.media || !selectorsOf(rule.selector).includes(selector)) continue
    const props = declared(rule)
    if (props[property]) value = props[property]
    if (props[`${property}-inline`]) value = props[`${property}-inline`]
  }
  return value
}

describe('admin members plane beside the desktop rail', () => {
  it('still bleeds to the viewport without the rail', () => {
    // If the bleed goes away, the override below has nothing left to undo.
    expect(inline(PLANE, 'margin')).toMatch(/50vw/)
    expect(inline(PLANE, 'padding')).toMatch(/100vw/)
  })

  it('keeps the plane inside the column under the rail', () => {
    const rail = RULES.filter((rule) => !rule.media && selectorsOf(rule.selector).includes(RAIL))
    expect(rail).toHaveLength(1)
    const props = declared(rail[0])
    expect(props['margin-inline']).toBe('0')
    expect(props['padding-inline']).toBeDefined()
    expect(props['padding-inline']).not.toMatch(/vw/)
    // No rule under the rail puts a viewport width back.
    for (const rule of RULES.filter((item) => selectorsOf(item.selector).includes(RAIL))) {
      expect(rule.body, rule.media ?? 'top level').not.toMatch(/vw/)
    }
  })

  it('sets the rail class the selector names on the root element', () => {
    expect(read('src/App.tsx')).toMatch(/root\.classList\.toggle\('app-shell-rail', shellRail\)/)
  })
})
