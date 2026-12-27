// The computed colours of an element under the app's stylesheets, for stylesheet tests that need a
// colour: the glyph colour of a medal disc, the disc behind it. jsdom matches the selectors, but its
// getComputedStyle neither substitutes var() nor expands `background: var(--x)`, so it cannot read
// a frame colour. This resolves the cascade (importance, specificity, then order), inheritance,
// custom properties and var() for `color`, `-webkit-text-fill-color` and the background (colour
// and gradient layers) of an element, and of a ::before that fills it from behind its text.
// An @media rule counts by viewport width, reduced motion and hover, and by height when the test
// gives one. Any other media feature fails the lookup, so a rule can never hide from a test.

export interface Rgba { r: number; g: number; b: number; a: number }
export interface CssEnvironment { width: number; height?: number; reducedMotion?: boolean; hover?: boolean }
type Specificity = [number, number, number]
interface Declaration { property: string; value: string; important: boolean }
interface StyleRule { selectors: string[]; declarations: Declaration[]; media: string[]; order: number }
interface Candidate extends Declaration { specificity: Specificity; order: number; index: number }
interface Registered { inherits: boolean; initial: string | null }

const BLACK: Rgba = { r: 0, g: 0, b: 0, a: 1 }
const TRANSPARENT: Rgba = { r: 0, g: 0, b: 0, a: 0 }
const NAMED: Record<string, Rgba> = {
  black: BLACK,
  white: { r: 255, g: 255, b: 255, a: 1 },
  transparent: TRANSPARENT,
  red: { r: 255, g: 0, b: 0, a: 1 },
  gold: { r: 255, g: 215, b: 0, a: 1 },
}
const PSEUDO_ELEMENT = /::|:(?:before|after|first-line|first-letter)\b/
const INHERITED_KEYWORDS = new Set(['inherit', 'unset'])

// ---- Parsing --------------------------------------------------------------------------------

/** Index of the character that closes the bracket opened at `open`, skipping quoted strings. */
function closing(text: string, open: number): number {
  const pairs: Record<string, string> = { '(': ')', '[': ']', '{': '}' }
  const stack: string[] = []
  for (let i = open; i < text.length; i++) {
    const char = text[i]
    if (char === '"' || char === "'") {
      i = text.indexOf(char, i + 1)
      if (i === -1) return text.length
    } else if (pairs[char]) stack.push(pairs[char])
    else if (char === stack.at(-1)) {
      stack.pop()
      if (stack.length === 0) return i
    }
  }
  return text.length
}

/** Splits on a separator outside brackets and strings. */
export function splitTopLevel(text: string, separator: string | RegExp): string[] {
  const parts: string[] = []
  let start = 0
  for (let i = 0; i < text.length; i++) {
    const char = text[i]
    if (char === '"' || char === "'") {
      const end = text.indexOf(char, i + 1)
      i = end === -1 ? text.length : end
    } else if (char === '(' || char === '[') i = closing(text, i)
    else if (typeof separator === 'string' ? char === separator : separator.test(char)) {
      parts.push(text.slice(start, i))
      start = i + 1
    }
  }
  parts.push(text.slice(start))
  return parts.map((part) => part.trim()).filter(Boolean)
}

function parseDeclarations(body: string): Declaration[] {
  return splitTopLevel(body, ';').flatMap((part) => {
    const colon = part.indexOf(':')
    if (colon === -1) return []
    let value = part.slice(colon + 1).trim()
    const important = /!\s*important$/i.test(value)
    if (important) value = value.replace(/!\s*important$/i, '').trim()
    return [{ property: part.slice(0, colon).trim(), value, important }]
  })
}

/** The style rules of a stylesheet, with the @media conditions around each one. */
function parseStylesheet(source: string, firstOrder: number, registered: Map<string, Registered>): StyleRule[] {
  const text = source.replace(/\/\*[\s\S]*?\*\//g, '')
  const rules: StyleRule[] = []
  let order = firstOrder
  const walk = (from: number, to: number, media: string[]) => {
    let i = from
    while (i < to) {
      let open = -1
      let statementEnd = -1
      for (let j = i; j < to; j++) {
        const char = text[j]
        if (char === '"' || char === "'") {
          const end = text.indexOf(char, j + 1)
          j = end === -1 ? to : end
        } else if (char === '(' || char === '[') j = closing(text, j)
        else if (char === ';') { statementEnd = j; break }
        else if (char === '{') { open = j; break }
      }
      if (open === -1) {
        i = statementEnd === -1 ? to : statementEnd + 1
        continue
      }
      const close = closing(text, open)
      const head = text.slice(i, open).trim()
      const body = text.slice(open + 1, close)
      if (head.startsWith('@media')) walk(open + 1, close, [...media, head.slice('@media'.length).trim()])
      else if (head.startsWith('@property')) {
        const descriptors = Object.fromEntries(parseDeclarations(body).map(({ property, value }) => [property, value]))
        registered.set(head.slice('@property'.length).trim(), { inherits: descriptors.inherits !== 'false', initial: descriptors['initial-value'] ?? null })
      } else if (head.startsWith('@')) {
        if (!/^@(keyframes|font-face)\b/.test(head)) throw new Error(`css-computed: unsupported at-rule ${head}`)
      } else rules.push({ selectors: splitTopLevel(head, ','), declarations: parseDeclarations(body), media, order: order++ })
      i = close + 1
    }
  }
  walk(0, text.length, [])
  return rules
}

// ---- Selectors ------------------------------------------------------------------------------

const IDENT = /^-?[_a-zA-Z][-_a-zA-Z0-9]*/
const compare = (a: Specificity, b: Specificity) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]

/** The specificity of one selector: :is(), :not() and :has() count as their most specific argument. */
export function specificity(selector: string): Specificity {
  const total: Specificity = [0, 0, 0]
  for (let i = 0; i < selector.length;) {
    const rest = selector.slice(i)
    const name = (from: number) => IDENT.exec(rest.slice(from))?.[0] ?? ''
    if (rest.startsWith('::')) { total[2]++; i += 2 + name(2).length }
    else if (rest[0] === '#') { total[0]++; i += 1 + name(1).length }
    else if (rest[0] === '.') { total[1]++; i += 1 + name(1).length }
    else if (rest[0] === '[') { total[1]++; i = closing(selector, i) + 1 }
    else if (rest[0] === ':') {
      const pseudo = name(1)
      i += 1 + pseudo.length
      let args: string | null = null
      if (selector[i] === '(') {
        const close = closing(selector, i)
        args = selector.slice(i + 1, close)
        i = close + 1
      }
      if (pseudo === 'where') continue
      if (args !== null && ['is', 'not', 'has'].includes(pseudo)) {
        splitTopLevel(args, ',').map(specificity).sort(compare).at(-1)!.forEach((count, k) => { total[k] += count })
      } else if (['before', 'after', 'first-line', 'first-letter'].includes(pseudo)) total[2]++
      else total[1]++
    } else if (name(0)) { total[2]++; i += name(0).length }
    else i++
  }
  return total
}

/** A class (or tag) that every element matching the selector carries, to skip most rules fast. */
function selectorKey(selector: string): string | null {
  const compounds = splitTopLevel(selector, /[\s>+~]/)
  const last = compounds.at(-1) ?? ''
  let depthFree = ''
  for (let i = 0; i < last.length; i++) {
    if (last[i] === '(' || last[i] === '[') i = closing(last, i)
    else depthFree += last[i]
  }
  const className = /\.(-?[_a-zA-Z][-_a-zA-Z0-9]*)/.exec(depthFree)?.[1]
  if (className) return `.${className}`
  const tag = /^([a-zA-Z][a-zA-Z0-9-]*)/.exec(depthFree)?.[1]
  return tag ? tag.toLowerCase() : null
}

// ---- Media ----------------------------------------------------------------------------------

function mediaMatches(query: string, env: CssEnvironment): boolean {
  return query.split(',').some((alternative) => alternative.split(/\band\b/).every((part) => {
    const feature = part.trim().replace(/^\(|\)$/g, '').trim()
    if (feature === 'screen' || feature === 'all') return true
    const [name, raw] = feature.split(':').map((piece) => piece.trim())
    if (name === 'max-width') return env.width <= parseFloat(raw)
    if (name === 'min-width') return env.width >= parseFloat(raw)
    if (name === 'max-height' && env.height !== undefined) return env.height <= parseFloat(raw)
    if (name === 'prefers-reduced-motion') return (raw === 'reduce') === (env.reducedMotion ?? false)
    if (name === 'hover') return (raw === 'hover') === (env.hover ?? false)
    throw new Error(`css-computed: unsupported @media ${query}`)
  }))
}

// ---- Colours --------------------------------------------------------------------------------

function parseNumber(token: string, scale: number): number {
  return token.endsWith('%') ? (parseFloat(token) / 100) * scale : parseFloat(token)
}

/** A colour value, or null when the text is not a single colour. */
export function parseColor(value: string, current: Rgba): Rgba | null {
  const text = value.trim().toLowerCase()
  if (text === 'currentcolor') return current
  if (NAMED[text]) return NAMED[text]
  const hex = /^#([0-9a-f]{3,8})$/.exec(text)?.[1]
  if (hex) {
    const full = hex.length <= 4 ? [...hex].map((digit) => digit + digit).join('') : hex
    if (![6, 8].includes(full.length)) return null
    const channel = (k: number) => parseInt(full.slice(k, k + 2), 16)
    return { r: channel(0), g: channel(2), b: channel(4), a: full.length === 8 ? channel(6) / 255 : 1 }
  }
  const fn = /^(rgba?|color-mix)\((.*)\)$/.exec(text)
  if (!fn) return null
  if (fn[1] === 'color-mix') {
    const [space, first, second] = splitTopLevel(fn[2], ',')
    if (space !== 'in srgb' || !first || !second) return null
    const part = (stop: string) => {
      const percent = /\s(\d+(?:\.\d+)?)%$/.exec(stop)
      return { color: parseColor(percent ? stop.slice(0, percent.index) : stop, current), weight: percent ? parseFloat(percent[1]) / 100 : null }
    }
    const [a, b] = [part(first), part(second)]
    if (!a.color || !b.color) return null
    const wa = a.weight ?? (b.weight === null ? 0.5 : 1 - b.weight)
    const wb = b.weight ?? 1 - wa
    return mix(a.color, b.color, wb / (wa + wb), Math.min(1, wa + wb))
  }
  const parts = fn[2].split(/[\s,/]+/).filter(Boolean)
  if (parts.length < 3) return null
  return {
    r: parseNumber(parts[0], 255),
    g: parseNumber(parts[1], 255),
    b: parseNumber(parts[2], 255),
    a: parts[3] === undefined ? 1 : parseNumber(parts[3], 1),
  }
}

/** Interpolation from `a` to `b` in premultiplied sRGB, as gradients and color-mix() do. */
function mix(a: Rgba, b: Rgba, t: number, alphaScale = 1): Rgba {
  const alpha = a.a + (b.a - a.a) * t
  if (alpha === 0) return TRANSPARENT
  const channel = (k: 'r' | 'g' | 'b') => (a[k] * a.a + (b[k] * b.a - a[k] * a.a) * t) / alpha
  return { r: channel('r'), g: channel('g'), b: channel('b'), a: alpha * alphaScale }
}

/** `top` painted over `bottom`. */
export function over(top: Rgba, bottom: Rgba): Rgba {
  const a = top.a + bottom.a * (1 - top.a)
  if (a === 0) return TRANSPARENT
  const channel = (k: 'r' | 'g' | 'b') => (top[k] * top.a + bottom[k] * bottom.a * (1 - top.a)) / a
  return { r: channel('r'), g: channel('g'), b: channel('b'), a }
}

/** WCAG 2 contrast ratio of two opaque colours. */
export function contrastRatio(a: Rgba, b: Rgba): number {
  const luminance = ({ r, g, b: blue }: Rgba) => {
    const channel = (value: number) => {
      const c = value / 255
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
    }
    return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(blue)
  }
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (high + 0.05) / (low + 0.05)
}

/** CIE76 colour distance of two #rrggbb colours, in CIELAB under D65. */
export function deltaE76(first: string, second: string): number {
  const lab = (colour: string) => {
    const [r, g, b] = [1, 3, 5].map((i) => {
      const c = parseInt(colour.slice(i, i + 2), 16) / 255
      return c > 0.04045 ? ((c + 0.055) / 1.055) ** 2.4 : c / 12.92
    })
    const f = (t: number) => t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116
    const x = f((0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047)
    const y = f(0.2126 * r + 0.7152 * g + 0.0722 * b)
    const z = f((0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883)
    return [116 * y - 16, 500 * (x - y), 200 * (y - z)]
  }
  const [p, q] = [lab(first), lab(second)]
  return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2])
}

export const hex = ({ r, g, b, a }: Rgba) => `#${[r, g, b].map((c) => Math.round(c).toString(16).padStart(2, '0')).join('')}${a < 1 ? Math.round(a * 255).toString(16).padStart(2, '0') : ''}`

// ---- Gradients ------------------------------------------------------------------------------

interface Stop { color: Rgba; at: number | null }

function parseStops(args: string[], current: Rgba): Stop[] {
  const stops: Stop[] = []
  for (const arg of args) {
    const tokens = splitTopLevel(arg, /\s/)
    const color = parseColor(tokens[0], current)
    if (!color) throw new Error(`css-computed: unsupported colour stop ${arg}`)
    const positions = tokens.slice(1).map((token) => {
      if (!token.endsWith('%')) throw new Error(`css-computed: unsupported stop position ${arg}`)
      return parseFloat(token) / 100
    })
    if (positions.length === 0) stops.push({ color, at: null })
    for (const at of positions) stops.push({ color, at })
  }
  // CSS Images: the first stop defaults to 0, the last to 1, positions never go back, and the stops
  // without one share the room between their neighbours.
  if (stops[0].at === null) stops[0].at = 0
  if (stops.at(-1)!.at === null) stops.at(-1)!.at = 1
  let highest = 0
  for (const stop of stops) if (stop.at !== null) stop.at = highest = Math.max(highest, stop.at)
  for (let i = 0; i < stops.length; i++) {
    if (stops[i].at !== null) continue
    let j = i
    while (stops[j].at === null) j++
    const [from, to] = [stops[i - 1].at!, stops[j].at!]
    for (let k = i; k < j; k++) stops[k].at = from + ((to - from) * (k - i + 1)) / (j - i + 1)
  }
  return stops
}

function colorAt(stops: Stop[], t: number): Rgba {
  if (t <= stops[0].at!) return stops[0].color
  for (let i = 1; i < stops.length; i++) {
    const [a, b] = [stops[i - 1], stops[i]]
    if (t <= b.at!) return b.at === a.at ? b.color : mix(a.color, b.color, (t - a.at!) / (b.at! - a.at!))
  }
  return stops.at(-1)!.color
}

const isStop = (arg: string, current: Rgba) => parseColor(splitTopLevel(arg, /\s/)[0], current) !== null

/** The colour of a gradient at the centre of a square box: where a centred glyph sits. */
export function gradientCentre(image: string, current: Rgba): Rgba {
  const open = image.indexOf('(')
  const name = image.slice(0, open).trim()
  const args = splitTopLevel(image.slice(open + 1, closing(image, open)), ',')
  if (name === 'linear-gradient') {
    // The centre of the box is the middle of the gradient line, whatever the angle.
    return colorAt(parseStops(isStop(args[0], current) ? args : args.slice(1), current), 0.5)
  }
  if (name === 'radial-gradient') {
    const config = isStop(args[0], current) ? '' : args[0]
    const stops = parseStops(config ? args.slice(1) : args, current)
    const [shape, position] = config.split(/\s*\bat\b\s*/)
    const point = (position ?? '50% 50%').split(/\s+/).map((token) => ({ left: 0, top: 0, center: 0.5, right: 1, bottom: 1 } as Record<string, number>)[token] ?? parseFloat(token) / 100)
    const [x, y] = [point[0], point[1] ?? 0.5]
    const distance = Math.hypot(0.5 - x, 0.5 - y)
    if (distance === 0) return stops[0].color
    if (!/^(circle(\s+farthest-corner)?)?$/.test(shape.trim())) throw new Error(`css-computed: unsupported radial gradient ${config}`)
    const radius = Math.max(...[[0, 0], [1, 0], [0, 1], [1, 1]].map(([cx, cy]) => Math.hypot(cx - x, cy - y)))
    return colorAt(stops, distance / radius)
  }
  throw new Error(`css-computed: unsupported background image ${name}`)
}

// ---- Resolver -------------------------------------------------------------------------------

export interface Background { color: Rgba; images: string[] }
/** An element, or its ::before: the box that paints a disc from behind its glyph. */
interface Box { element: Element; pseudo: '' | 'before' }
interface Entry { rule: StyleRule; selector: string; base: string }
const BEFORE = /::?before$/

interface RuleIndex { byKey: Map<string, readonly Entry[]>; unkeyed: readonly Entry[] }
interface ParsedStylesheets { sources: readonly string[]; registered: Map<string, Registered>; indexes: { '': RuleIndex; before: RuleIndex } }

/** The rules of a list of stylesheets, indexed by a class or tag of their subject. */
function parseStylesheets(stylesheets: readonly string[]): ParsedStylesheets {
  const registered = new Map<string, Registered>()
  const rules: StyleRule[] = []
  for (const sheet of stylesheets) rules.push(...parseStylesheet(sheet, rules.length, registered))
  // Index the rules by a class or tag of their subject, so an element only tries the rules that
  // can match it. ::before rules go to their own index; other pseudo-elements paint no disc.
  const indexes = { '': { byKey: new Map<string, Entry[]>(), unkeyed: [] as Entry[] }, before: { byKey: new Map<string, Entry[]>(), unkeyed: [] as Entry[] } }
  for (const rule of rules) {
    for (const selector of rule.selectors) {
      const before = BEFORE.exec(selector)
      if (!before && PSEUDO_ELEMENT.test(selector)) continue
      const base = before ? selector.slice(0, before.index) || '*' : selector
      if (PSEUDO_ELEMENT.test(base)) continue
      const index = indexes[before ? 'before' : '']
      const key = selectorKey(base)
      if (key === null) index.unkeyed.push({ rule, selector, base })
      else index.byKey.set(key, [...(index.byKey.get(key) ?? []), { rule, selector, base }])
    }
  }
  // The result is shared by every resolver of these stylesheets: nothing may write to it.
  for (const rule of rules) {
    rule.declarations.forEach(Object.freeze)
    Object.freeze(rule.declarations)
    Object.freeze(rule.selectors)
    Object.freeze(rule.media)
    Object.freeze(rule)
  }
  for (const index of Object.values(indexes)) {
    for (const entries of [index.unkeyed, ...index.byKey.values()]) {
      entries.forEach(Object.freeze)
      Object.freeze(entries)
    }
  }
  return { sources: [...stylesheets], registered, indexes }
}

// Parsing index.css takes longer than most tests that read it, and a file asks for a resolver at
// every width it checks. The parse depends on the text of the stylesheets alone (the width and the
// other media features are read when an element is resolved), so it is done once per list of texts.
const parsedStylesheets = new Map<string, ParsedStylesheets>()

function parsedOnce(stylesheets: readonly string[]): ParsedStylesheets {
  const key = stylesheets.join('\u0000')
  const known = parsedStylesheets.get(key)
  if (known && known.sources.length === stylesheets.length && known.sources.every((source, at) => source === stylesheets[at])) return known
  const parsed = parseStylesheets(stylesheets)
  parsedStylesheets.set(key, parsed)
  return parsed
}

export function createCssResolver(stylesheets: string[], env: CssEnvironment) {
  const { registered, indexes } = parsedOnce(stylesheets)

  const caches = new Map<string, WeakMap<Element, Map<string, unknown>>>()
  /** A per-box memo: `name` picks the cache, `key` the entry inside it. */
  function memo<T>(name: string, box: Box, key: string, compute: () => T): T {
    const cache = caches.get(name) ?? new WeakMap<Element, Map<string, unknown>>()
    caches.set(name, cache)
    const entries = cache.get(box.element) ?? new Map<string, unknown>()
    cache.set(box.element, entries)
    const id = `${box.pseudo}|${key}`
    if (!entries.has(id)) entries.set(id, compute())
    return entries.get(id) as T
  }
  const parentOf = (box: Box): Box | null => (box.pseudo
    ? { element: box.element, pseudo: '' }
    : box.element.parentElement ? { element: box.element.parentElement, pseudo: '' } : null)
  const describe = (box: Box) => `<${box.element.tagName.toLowerCase()} class="${box.element.className}">${box.pseudo ? '::before' : ''}`

  const beats = (a: Candidate, b: Candidate) => (a.important !== b.important
    ? a.important
    : compare(a.specificity, b.specificity) !== 0
      ? compare(a.specificity, b.specificity) > 0
      : a.order !== b.order ? a.order > b.order : a.index > b.index)

  /** The winning declaration of every property on the box. */
  function winners(box: Box): Map<string, Candidate> {
    return memo('winners', box, '', () => {
      const { element } = box
      const index = indexes[box.pseudo]
      const keys = [element.tagName.toLowerCase(), ...[...element.classList].map((name) => `.${name}`)]
      const tried = [...index.unkeyed, ...keys.flatMap((key) => index.byKey.get(key) ?? [])]
      const matched = new Map<StyleRule, Specificity>()
      for (const { rule, selector, base } of tried) {
        let matches: boolean
        try { matches = element.matches(base) } catch { throw new Error(`css-computed: jsdom cannot match ${selector}`) }
        if (!matches) continue
        const own = specificity(selector)
        const best = matched.get(rule)
        if (!best || compare(own, best) > 0) matched.set(rule, own)
      }
      const result = new Map<string, Candidate>()
      const offer = (candidate: Candidate) => {
        const current = result.get(candidate.property)
        if (!current || beats(candidate, current)) result.set(candidate.property, candidate)
      }
      for (const [rule, ruleSpecificity] of matched) {
        if (!rule.media.every((query) => mediaMatches(query, env))) continue
        rule.declarations.forEach((declaration, at) => offer({ ...declaration, specificity: ruleSpecificity, order: rule.order, index: at }))
      }
      if (!box.pseudo) parseDeclarations(element.getAttribute('style') ?? '').forEach((declaration, at) => offer({ ...declaration, specificity: [1_000, 0, 0], order: Infinity, index: at }))
      return result
    })
  }

  /** The computed value of a custom property on the box, or null when it is invalid or unset. */
  function custom(box: Box, name: string, resolving: Set<string> = new Set()): string | null {
    const compute = () => {
      const parent = parentOf(box)
      const registration = registered.get(name)
      const inherited = () => (registration && !registration.inherits
        ? registration.initial
        : parent ? custom(parent, name) : registration?.initial ?? null)
      const declared = winners(box).get(name)
      if (!declared) return inherited()
      if (resolving.has(name)) return null
      if (INHERITED_KEYWORDS.has(declared.value)) return inherited()
      if (declared.value === 'initial') return registration?.initial ?? null
      return substitute(box, declared.value, new Set([...resolving, name]))
    }
    // Only a lookup outside a var() chain is final: inside one, a cycle can still void it.
    return resolving.size ? compute() : memo('custom', box, name, compute)
  }

  /** The value with every var() replaced, or null when a reference has no value and no fallback. */
  function substitute(box: Box, value: string, resolving: Set<string> = new Set()): string | null {
    let result = ''
    let from = 0
    for (let at = value.indexOf('var(', from); at !== -1; at = value.indexOf('var(', from)) {
      const close = closing(value, at + 3)
      const inner = value.slice(at + 4, close)
      const comma = splitTopLevel(inner, ',').length > 1 ? inner.indexOf(',', inner.indexOf('--')) : -1
      const name = (comma === -1 ? inner : inner.slice(0, comma)).trim()
      let replacement = custom(box, name, resolving)
      if (replacement === null && comma !== -1) replacement = substitute(box, inner.slice(comma + 1).trim(), resolving)
      if (replacement === null) return null
      result += value.slice(from, at) + replacement
      from = close + 1
    }
    return result + value.slice(from)
  }

  /** The computed `color` of the box. */
  function color(box: Box): Rgba {
    return memo('color', box, '', () => {
      const parent = parentOf(box)
      const inherited = parent ? color(parent) : BLACK
      const declared = winners(box).get('color')
      const value = declared ? substitute(box, declared.value) : null
      if (value === null || INHERITED_KEYWORDS.has(value.trim())) return inherited
      return value.trim() === 'initial' ? BLACK : parseColor(value, inherited) ?? fail(box, 'color', value)
    })
  }

  /** The colour that paints the text of the box: -webkit-text-fill-color, else `color`. */
  function textColor(box: Box): Rgba {
    const fill = (node: Box): Rgba | 'currentcolor' => {
      const declared = winners(node).get('-webkit-text-fill-color')
      const value = declared ? substitute(node, declared.value) : null
      const parent = parentOf(node)
      if (value === null || INHERITED_KEYWORDS.has(value.trim())) return parent ? fill(parent) : 'currentcolor'
      if (['initial', 'currentcolor'].includes(value.trim().toLowerCase())) return 'currentcolor'
      return parseColor(value, color(node)) ?? fail(node, '-webkit-text-fill-color', value)
    }
    const paint = fill(box)
    return paint === 'currentcolor' ? color(box) : paint
  }

  /** The background colour and the image layers (top first) of the box. */
  function background(box: Box): Background {
    const all = winners(box)
    const pick = (a?: Candidate, b?: Candidate) => (!a ? b : !b ? a : beats(a, b) ? a : b)
    const colorSource = pick(all.get('background'), all.get('background-color'))
    const imageSource = pick(all.get('background'), all.get('background-image'))
    const current = color(box)
    const resolved = (source?: Candidate) => (source ? substitute(box, source.value) : null)
    let fill = TRANSPARENT
    let images: string[] = []
    const colorValue = resolved(colorSource)
    if (colorValue !== null && colorSource) {
      const parent = parentOf(box)
      if (INHERITED_KEYWORDS.has(colorValue)) fill = parent ? background(parent).color : TRANSPARENT
      else if (colorSource.property === 'background-color') fill = parseColor(colorValue, current) ?? fail(box, 'background-color', colorValue)
      else {
        const lastLayer = splitTopLevel(colorValue, ',').at(-1) ?? ''
        const tokens = splitTopLevel(lastLayer, /\s/)
        const unknown = tokens.find((token) => /^(hsla?|hwb|lab|lch|oklab|oklch|color|light-dark)\(/.test(token))
        if (unknown) fail(box, 'background', unknown)
        fill = tokens.map((token) => parseColor(token, current)).find(Boolean) ?? TRANSPARENT
      }
    }
    const imageValue = resolved(imageSource)
    if (imageValue !== null && imageSource) {
      images = splitTopLevel(imageValue, ',')
        .map((layer) => splitTopLevel(layer, /\s/).find((token) => /^(repeating-)?(linear|radial|conic)-gradient\(|^url\(/.test(token)))
        .filter((layer): layer is string => Boolean(layer))
    }
    return { color: fill, images }
  }

  /** The paint of a box: its background colour under its gradients, read at the centre. */
  function paint(box: Box): Rgba {
    const { color: fill, images } = background(box)
    const current = color(box)
    return [...images].reverse().reduce((under, image) => over(gradientCentre(image, current), under), fill)
  }

  /** The ::before of the element when it fills the element from behind the text (a seal drawn on a
   * pseudo-element), else null. */
  function backdrop(element: Element): Box | null {
    const box: Box = { element, pseudo: 'before' }
    const all = winners(box)
    const value = (property: string) => {
      const declared = all.get(property)
      return declared ? substitute(box, declared.value)?.trim() ?? null : null
    }
    const content = value('content')
    if (content === null || content === 'none' || content === 'normal') return null
    if (!/^(absolute|fixed)$/.test(value('position') ?? '')) return null
    const zero = (text: string | null) => text !== null && /^0(px|%)?$/.test(text)
    const inset = value('inset')?.split(/\s+/)
    const fills = inset ? inset.every(zero) : ['top', 'right', 'bottom', 'left'].every((side) => zero(value(side)))
    return fills && parseFloat(value('z-index') ?? '0') < 0 ? box : null
  }

  /** The colour behind a glyph centred in the element: its own paint, and a ::before that fills it
   * from behind the text. Inside its own stacking context that ::before paints over the element's
   * background, else under it. */
  function discPaint(element: Element): Rgba {
    const own = paint({ element, pseudo: '' })
    const under = backdrop(element)
    if (!under) return own
    const all = winners({ element, pseudo: '' })
    const isolated = all.get('isolation')?.value.trim() === 'isolate'
      || (/^(relative|absolute|fixed|sticky)$/.test(all.get('position')?.value.trim() ?? '') && /^-?\d+$/.test(all.get('z-index')?.value.trim() ?? ''))
    return isolated ? over(paint(under), own) : over(own, paint(under))
  }

  function fail(box: Box, property: string, value: string): never {
    throw new Error(`css-computed: cannot read ${property}: ${value} on ${describe(box)}`)
  }

  const element = (node: Element): Box => ({ element: node, pseudo: '' })
  return {
    winners: (node: Element) => winners(element(node)),
    color: (node: Element) => color(element(node)),
    textColor: (node: Element) => textColor(element(node)),
    background: (node: Element) => background(element(node)),
    discPaint,
  }
}

export type CssResolver = ReturnType<typeof createCssResolver>

/** The contrast of a text on what shows behind it. An opacity fades its element and everything in it as one layer. A `surface` is what shows behind `from`. */
export function textContrast(css: CssResolver, text: Element, surface?: Rgba, from = text): number {
  let ink = css.textColor(text)
  let ground: Rgba = { r: 0, g: 0, b: 0, a: 0 }
  for (let node: Element | null = text; node; node = node.parentElement) {
    // The paper of a member frame is a gradient layer inside its border.
    const own = node.matches('.player-actions-profile-frame:not(.is-patron-frame)') ? css.discPaint(node) : css.background(node).color
    const opacity = Number(css.winners(node).get('opacity')?.value ?? 1)
    const layer = (top: Rgba) => {
      const painted = over(top, own)
      return { ...painted, a: painted.a * opacity }
    }
    ink = layer(ink)
    ground = layer(ground)
    if (surface && node === from) {
      ink = over(ink, surface)
      ground = over(ground, surface)
    }
  }
  const page = css.discPaint(document.documentElement)
  return contrastRatio(over(ink, page), over(ground, page))
}
