// @vitest-environment jsdom
// The fields of the PIX and card checkout and of the account form draw the app's keyboard ring.
//
// They cleared the browser's outline and drew a translucent green halo in its place, which no theme
// showed at 3:1 (WCAG 1.4.11). They now draw `--focus-ring` around the box, and an invalid field
// keeps its red border inside that ring. An outline takes no space, so no field moves.
// jsdom has no :focus-visible, so this runs the cascade of the rules on the markup of the fields;
// the pixels are in the PR.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { contrastRatio, createCssResolver, specificity } from './css-computed'
import { declarations, parseRules, selectorsOf } from './css-rules'

const read = (path: string) => readFileSync(resolve(__dirname, '..', path), 'utf8')
const INDEX = read('src/index.css')
const ACCOUNT = read('src/components/AccountModal.css')
const PIX = read('src/components/WooviPixCheckout.css')
const SHEETS = [INDEX, ACCOUNT, PIX]
const RULES = SHEETS.flatMap((sheet) => parseRules(sheet)).filter((rule) => !rule.media && !rule.selector.startsWith('@'))

const FOCUS = /:focus(?:-visible)?(?![\w-])/g
const LONGHANDS: Record<string, (value: string) => Record<string, string>> = {
  outline: (value) => {
    const [width, style, ...color] = value === 'none' || value === '0' ? ['0px', 'none'] : value.split(/\s+/)
    return { 'outline-width': width, 'outline-style': style, 'outline-color': color.join(' ') }
  },
  border: (value) => ({ 'border-color': value.split(/\s+/).slice(2).join(' ') }),
}

/** The winning value of a property on a field, with or without the focus, as a browser cascades it. */
function styleOf(field: Element, focused: boolean, property: string): string | undefined {
  let won: { value: string; rank: number[] } | undefined
  for (const rule of RULES) for (const selector of selectorsOf(rule.selector)) {
    if (selector.includes('::') || /:focus-within|:has\(/.test(selector)) continue
    if ((!focused && selector.includes(':focus')) || !field.matches(selector.replace(FOCUS, ''))) continue
    const rank = specificity(selector)
    for (const declaration of declarations(rule.body)) {
      const value = (LONGHANDS[declaration.property]?.(declaration.value) ?? { [declaration.property]: declaration.value })[property]
      if (value === undefined) continue
      const diff = won ? rank[0] - won.rank[0] || rank[1] - won.rank[1] || rank[2] - won.rank[2] : 0
      if (diff >= 0) won = { value, rank }
    }
  }
  return won?.value
}

const FIELDS = `
  <div class="account-drawer"><div class="account-sheet">
    <label class="woovi-pix-field"><input data-field="checkout"></label>
    <label class="woovi-pix-field"><input data-field="checkout invalid" aria-invalid="true"></label>
    <label class="woovi-pix-code"><textarea data-field="pix code" readonly></textarea></label>
    <label class="account-field"><input data-field="nickname"></label>
    <label class="account-field"><input data-field="nickname invalid" aria-invalid="true"></label>
    <div class="club-picker"><label class="account-field club-picker-field"><input data-field="club"></label></div>
  </div></div>
  <div class="modal-box favorite-club-box">
    <div class="club-picker"><label class="account-field club-picker-field"><input data-field="club question"></label></div>
  </div>`

function mount(theme: 'light' | 'dark') {
  if (theme === 'dark') document.documentElement.dataset.theme = 'dark'
  document.body.innerHTML = FIELDS
  const css = createCssResolver(SHEETS, { width: 390 })
  const fields = [...document.querySelectorAll<HTMLElement>('[data-field]')]
  /** A CSS color, with the tokens of the theme, where the field sits. */
  const paint = (value: string) => {
    const probe = document.createElement('span')
    probe.setAttribute('style', `color: ${value}`)
    document.body.append(probe)
    const color = css.textColor(probe)
    probe.remove()
    return color
  }
  return { fields, paint }
}

afterEach(() => {
  delete document.documentElement.dataset.theme
  document.body.innerHTML = ''
})

describe.each(['light', 'dark'] as const)('the fields of the checkout and of the account, %s theme', (theme) => {
  it('draw the ring of the token when focused, at 3:1 or more on every paper, with no halo', () => {
    const { fields, paint } = mount(theme)
    expect(fields).toHaveLength(7)
    for (const field of fields) {
      const name = field.dataset.field
      expect(styleOf(field, true, 'outline-width'), name).toBe('3px')
      expect(styleOf(field, true, 'outline-style'), name).toBe('solid')
      expect(styleOf(field, true, 'outline-offset'), name).toBe('2px')
      expect(styleOf(field, true, 'box-shadow') ?? 'none', name).toBe('none')
      const ring = paint(styleOf(field, true, 'outline-color')!)
      for (const paper of ['--paper', '--paper-card']) {
        expect(contrastRatio(ring, paint(`var(${paper})`)), `${name} on ${paper}`).toBeGreaterThanOrEqual(3)
      }
      expect(styleOf(field, false, 'outline-style') ?? 'none', `${name} at rest`).toBe('none')
    }
  })

  it('keep the red border of an invalid field with and without the focus, at 3:1 or more', () => {
    const { fields, paint } = mount(theme)
    const invalid = fields.filter((field) => field.getAttribute('aria-invalid') === 'true')
    expect(invalid).toHaveLength(2)
    for (const field of invalid) {
      for (const focused of [false, true]) expect(styleOf(field, focused, 'border-color'), field.dataset.field).toBe('var(--red)')
      for (const paper of ['--paper', '--paper-card']) {
        expect(contrastRatio(paint('var(--red)'), paint(`var(${paper})`))).toBeGreaterThanOrEqual(3)
      }
    }
    for (const field of fields.filter((each) => !invalid.includes(each))) {
      for (const focused of [false, true]) expect(styleOf(field, focused, 'border-color'), field.dataset.field).not.toBe('var(--red)')
    }
  })
})

/** The rules inside the at-rules of a stylesheet (@media, @supports...), each with its condition. */
function conditional(sheet: string, inside = ''): { at: string; selector: string; body: string }[] {
  return parseRules(sheet).filter((rule) => !rule.keyframes).flatMap((rule) => {
    const at = [inside, rule.media].filter(Boolean).join(' ')
    if (rule.selector.startsWith('@')) return conditional(rule.body, `${at} ${rule.selector}`.trim())
    return at ? [{ at, selector: rule.selector, body: rule.body }] : []
  })
}

// The cascade above reads no at-rule, so a rule in one could take the ring away at some width only.
/** What the at-rules of a stylesheet change in the ring, the border or the shadow of the fields. */
function conditionalChanges(sheet: string, fields: Element[]): string[] {
  return conditional(sheet).flatMap(({ at, selector, body }) => {
    const changed = declarations(body).map(({ property }) => property)
      .filter((property) => /^(outline|border|box-shadow|all$)/.test(property) && !property.endsWith('radius'))
    const hit = selectorsOf(selector).some((each) => !each.includes('::')
      && fields.some((field) => field.matches(each.replace(/:focus-within/g, '').replace(FOCUS, '') || '*')))
    return hit ? changed.map((property) => `${at} { ${selector} { ${property} } }`) : []
  })
}

it('keep their ring, border and shadow out of every at-rule', () => {
  const { fields } = mount('light')
  expect(SHEETS.flatMap((sheet) => conditionalChanges(sheet, fields))).toEqual([])
  // The check sees such a rule, also in an at-rule inside another.
  const hidden = '.woovi-pix-field input:focus-visible { outline: none }'
  expect(conditionalChanges(`@media (max-width: 640px) { ${hidden} }`, fields)).toHaveLength(1)
  expect(conditionalChanges(`@supports (outline: none) { @media (hover: none) { ${hidden} } }`, fields)).toHaveLength(1)
})

it('opens the club list below the ring of its field', () => {
  const list = RULES.find((rule) => rule.selector === '.club-picker-list')!
  const top = declarations(list.body).find(({ property }) => property === 'top')!.value
  const gap = Number(/^calc\(100% \+ (\d+)px\)$/.exec(top)?.[1])
  // 3px of ring, 2px off the field.
  expect(gap).toBeGreaterThan(5)
})
