// The CSS cascade of index.css for one element, for the stylesheet tests: among the rules that set
// one of the properties and match the element (or its ::before/::after), the highest specificity
// wins, then the later rule. jsdom matches the selectors. A @media rule counts only when it is the
// reduced-motion query and reduced motion is on; any other @media rule that would reach the element
// fails the lookup, so a screen-size rule can never hide from a test.
import { declarations, selectorsOf, type CssRule } from './css-rules'

export type Specificity = [number, number, number]
export interface CascadeWinner { property: string; value: string; selector: string; specificity: Specificity }

export const compareSpecificity = (a: Specificity, b: Specificity) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]
const IDENT = /^-?[_a-zA-Z][-_a-zA-Z0-9]*/
const REDUCED_MOTION = /prefers-reduced-motion:\s*reduce/

function closingParen(text: string, open: number): number {
  for (let i = open, depth = 0; i < text.length; i++) {
    if (text[i] === '(') depth++
    else if (text[i] === ')' && --depth === 0) return i
  }
  return text.length
}

/** The specificity of one selector: :is(), :not() and :has() count as their most specific argument. */
export function specificity(selector: string): Specificity {
  const total: Specificity = [0, 0, 0]
  for (let i = 0; i < selector.length;) {
    const rest = selector.slice(i)
    const name = (from: number) => IDENT.exec(rest.slice(from))?.[0] ?? ''
    if (rest.startsWith('::')) { total[2]++; i += 2 + name(2).length }
    else if (rest[0] === '#') { total[0]++; i += 1 + name(1).length }
    else if (rest[0] === '.') { total[1]++; i += 1 + name(1).length }
    else if (rest[0] === '[') { total[1]++; i = selector.indexOf(']', i) + 1 }
    else if (rest[0] === ':') {
      const pseudo = name(1)
      i += 1 + pseudo.length
      let args: string | null = null
      if (selector[i] === '(') {
        const close = closingParen(selector, i)
        args = selector.slice(i + 1, close)
        i = close + 1
      }
      if (pseudo === 'where') continue
      if (args !== null && ['is', 'not', 'has'].includes(pseudo)) {
        selectorsOf(args).map(specificity).sort(compareSpecificity).at(-1)!.forEach((count, k) => { total[k] += count })
      } else total[1]++
    } else if (name(0)) { total[2]++; i += name(0).length }
    else i++
  }
  return total
}

export interface CascadeOptions { reduced?: boolean; pseudo?: 'before' | 'after' }

/** The declaration of one of the properties that wins on the element, or null. */
export function cascade(rules: CssRule[], element: Element, properties: string[], { reduced = false, pseudo }: CascadeOptions = {}): CascadeWinner | null {
  let winner: CascadeWinner | null = null
  for (const rule of rules) {
    if (rule.keyframes || rule.selector.startsWith('@')) continue
    const found = declarations(rule.body).filter(({ property }) => properties.includes(property)).at(-1)
    if (!found) continue
    for (const selector of selectorsOf(rule.selector)) {
      const target = pseudo
        ? selector.endsWith(`::${pseudo}`) ? selector.slice(0, -pseudo.length - 2) : null
        : selector.includes('::') ? null : selector
      if (target === null || !element.matches(target)) continue
      if (rule.media && !REDUCED_MOTION.test(rule.media)) throw new Error(`${rule.media} sets ${found.property} on ${selector}`)
      if (found.value.includes('!important')) throw new Error(`!important ${found.property} on ${selector}`)
      if (rule.media && !reduced) continue
      const candidate = { ...found, selector, specificity: specificity(selector) }
      if (!winner || compareSpecificity(candidate.specificity, winner.specificity) >= 0) winner = candidate
    }
  }
  return winner
}

/** The winning animation of the element or one of its pseudo-elements; 'none' when no rule sets one. */
export const animationOf = (rules: CssRule[], element: Element, options: CascadeOptions = {}) =>
  cascade(rules, element, ['animation'], options)?.value ?? 'none'
