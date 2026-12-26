// Small CSS readers for the stylesheet tests: the rules of a slice of index.css, the selectors or
// layers of a comma list, and the declarations of a rule body.

export interface CssRule { media: string | null; selector: string; body: string; keyframes: boolean }

/** The rules of a CSS text, comments removed. Rules inside @media keep the media query. */
export function parseRules(source: string): CssRule[] {
  const text = source.replace(/\/\*[\s\S]*?\*\//g, '')
  const rules: CssRule[] = []
  const walk = (from: number, to: number, media: string | null) => {
    let i = from
    while (i < to) {
      const open = text.indexOf('{', i)
      if (open === -1 || open >= to) return
      const head = text.slice(i, open).trim()
      let depth = 1
      let close = open + 1
      while (depth > 0) {
        if (text[close] === '{') depth++
        else if (text[close] === '}') depth--
        close++
      }
      if (head.startsWith('@media')) walk(open + 1, close - 1, head)
      else rules.push({ media, selector: head, body: text.slice(open + 1, close - 1), keyframes: head.startsWith('@keyframes') })
      i = close
    }
  }
  walk(0, text.length, null)
  return rules
}

/** Splits a comma list on its top-level commas, not on those inside parentheses. */
export function splitTopLevel(list: string): string[] {
  const parts: string[] = []
  let depth = 0
  let start = 0
  for (let i = 0; i < list.length; i++) {
    if (list[i] === '(') depth++
    else if (list[i] === ')') depth--
    else if (list[i] === ',' && depth === 0) {
      parts.push(list.slice(start, i).trim())
      start = i + 1
    }
  }
  parts.push(list.slice(start).trim())
  return parts.map((part) => part.replace(/\s+/g, ' '))
}

/** The selectors of a rule, one per comma at the top level. */
export const selectorsOf = (selector: string): string[] => splitTopLevel(selector)

/** The declarations of a rule body, in order. */
export const declarations = (body: string) => body.split(/;(?![^(]*\))/).map((part) => part.trim()).filter(Boolean).map((part) => {
  const colon = part.indexOf(':')
  return { property: part.slice(0, colon).trim(), value: part.slice(colon + 1).trim().replace(/\s+/g, ' ') }
})

/** The declarations of a rule, by property. */
export const declared = (rule: CssRule): Record<string, string> => Object.fromEntries(declarations(rule.body).map(({ property, value }) => [property, value]))

/** The steps of a @keyframes rule ('from', '0%', '24%,100%'...), each with its declarations. */
export const keyframeSteps = (rule: CssRule): Record<string, Record<string, string>> => Object.fromEntries(
  [...rule.body.matchAll(/([^{}]+)\{([^}]*)\}/g)].map(([, step, body]) => [step.trim(), Object.fromEntries(declarations(body).map(({ property, value }) => [property, value]))]),
)

/**
 * The rules of the `@supports` blocks of a CSS text, as plain rules: the resolver of the tests
 * (css-computed.ts) reads no `@supports`, and every browser of the shell supports what they ask.
 */
export function unwrapSupports(css: string): string {
  let out = css
  for (let at = out.indexOf('@supports'); at !== -1; at = out.indexOf('@supports')) {
    const open = out.indexOf('{', at)
    let depth = 1
    let close = open + 1
    for (; close < out.length && depth > 0; close++) {
      if (out[close] === '{') depth++
      else if (out[close] === '}') depth--
    }
    out = out.slice(0, at) + out.slice(open + 1, close - 1) + out.slice(close)
  }
  return out
}

/**
 * The plain rules of a CSS text: the blocks of `@supports`, `@layer` and `@container` opened (their
 * rules read as if the block were not there; `@media` keeps its query) and nested rules taken out of
 * their parent, `&` read as the parent and a selector with no `&` as a descendant of it.
 */
export function flatRules(css: string): CssRule[] {
  let text = unwrapSupports(css.replace(/\/\*[\s\S]*?\*\//g, ''))
  // `@layer a, b;` only orders the layers.
  text = text.replace(/@layer[^{};]*;/g, '')
  for (let at = text.search(/@(layer|container)\b/); at !== -1; at = text.search(/@(layer|container)\b/)) {
    const open = text.indexOf('{', at)
    let depth = 1
    let close = open + 1
    for (; close < text.length && depth > 0; close++) {
      if (text[close] === '{') depth++
      else if (text[close] === '}') depth--
    }
    text = text.slice(0, at) + text.slice(open + 1, close - 1) + text.slice(close)
  }
  const flat: CssRule[] = []
  const take = (rules: CssRule[], parent: string | null, parentMedia: string | null) => {
    for (const rule of rules) {
      if (rule.keyframes) continue
      const selector = parent === null ? rule.selector : selectorsOf(rule.selector)
        .map((nested) => nested.includes('&') ? nested.replaceAll('&', `:is(${parent})`) : `:is(${parent}) ${nested}`)
        .join(', ')
      const media = [parentMedia, rule.media].filter(Boolean).join(' ') || null
      // The rule's own declarations, and its nested rules apart.
      let own = ''
      let nested = ''
      let depth = 0
      let start = 0
      for (let i = 0; i < rule.body.length; i++) {
        const char = rule.body[i]
        if (char === '{') {
          if (depth === 0) {
            const head = Math.max(rule.body.lastIndexOf(';', i), rule.body.lastIndexOf('}', i)) + 1
            own += rule.body.slice(start, Math.max(head, start))
            start = Math.max(head, start)
          }
          depth++
        } else if (char === '}' && --depth === 0) {
          nested += rule.body.slice(start, i + 1)
          start = i + 1
        }
      }
      own += rule.body.slice(start)
      flat.push({ ...rule, selector, media, body: own })
      if (nested) take(parseRules(nested), selector, media)
    }
  }
  take(parseRules(text), null, null)
  return flat
}
