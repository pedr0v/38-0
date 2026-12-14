// The small controls of the sheets take a 44×44px thumb on a phone without changing their look:
// the touch area grows around each one (::after) and the control itself keeps its box.
import { describe, expect, it } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { declared, parseRules, selectorsOf, type CssRule } from './css-rules'

const SRC = resolve(__dirname, '..', 'src')
const INDEX = parseRules(readFileSync(join(SRC, 'index.css'), 'utf8')).filter((rule) => !rule.keyframes)
const PHONE = '@media (max-width: 640px)'

// The controls the visual sweep measured under 24px at 360 and 390px.
const CONTROLS = [
  '.close-paper', // FECHAR of the free draft and the campaign ticket: 60×23
  '.multiplayer-gift-actions .link-btn', // "cancelar" of the gift: 50×22
  '.account-drawer .link-btn.account-foot-signout', // "Sair" of the account sheet: 22×44
  '.mpl-sheet .mpl-create-as .mpl-inline-link', // "trocar nick" of CRIAR SALA: 86×17
  '.mpl-sheet .mpl-explainer .daily-ranking-help summary', // "como funciona a competição?": 16 tall
  '.chat-head-actions .chat-filter-toggle', // the profanity filter of the room chat: 22 tall
]

// The competition help is a <details>: its first paragraph sits 6px under the summary once open, so
// the summary grows its touch area only while the help is closed (a 44px area would take the top
// 8px of that paragraph, and a tap there would close the help).
const HELP = '.mpl-sheet .mpl-explainer .daily-ranking-help summary'
const HELP_CLOSED = '.mpl-sheet .mpl-explainer .daily-ranking-help:not([open]) summary'
const afterOf = (control: string) => `${control === HELP ? HELP_CLOSED : control}::after`

function rulesFor(selector: string, media: string | null): CssRule[] {
  return INDEX.filter((rule) => rule.media === media && selectorsOf(rule.selector).includes(selector))
}

function cssFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return cssFiles(path)
    return entry.name.endsWith('.css') ? [path] : []
  })
}

describe('touch targets of the sheets on a phone', () => {
  it.each(CONTROLS)('grows the touch area of %s to 44×44px around the control', (selector) => {
    const after = rulesFor(afterOf(selector), PHONE)
    expect(after.length, afterOf(selector)).toBe(1)
    expect(declared(after[0])).toEqual({
      content: "''",
      position: 'absolute',
      top: '50%',
      left: '50%',
      width: 'max(100%, 44px)',
      height: 'max(100%, 44px)',
      transform: 'translate(-50%, -50%)',
    })
  })

  it.each(CONTROLS)('keeps the box of %s: the phone rule only anchors the touch area', (selector) => {
    const own = rulesFor(selector, PHONE)
    expect(own.length, selector).toBe(1)
    expect(declared(own[0])).toEqual({ position: 'relative' })
  })

  it('adds no touch area on a desktop', () => {
    for (const selector of CONTROLS) {
      const outside = INDEX.filter((rule) => rule.media !== PHONE && selectorsOf(rule.selector).includes(afterOf(selector)))
      expect(outside, selector).toEqual([])
    }
  })

  it('grows no touch area on the auto start and auto ready toggles, which share the filter class', () => {
    // Multiplayer.tsx renders them as `chat-filter-toggle multiplayer-auto-ready-toggle` right under
    // the speed chips of the ready panel: a 44px area there would take the bottom of the chips.
    // Only a selector that needs the chat head may give the filter class a touch area.
    const grown: string[] = []
    for (const file of cssFiles(SRC)) {
      for (const rule of parseRules(readFileSync(file, 'utf8'))) {
        if (rule.keyframes) continue
        for (const selector of selectorsOf(rule.selector)) {
          if (!/::(after|before)$/.test(selector)) continue
          const target = selector.replace(/::(after|before)$/, '')
          if (/\.multiplayer-auto-ready-toggle(?![\w-])/.test(target)) grown.push(`${file}: ${selector}`)
          else if (/\.chat-filter-toggle(?![\w-])/.test(target) && !/\.chat-head-actions(?![\w-])/.test(target)) {
            grown.push(`${file}: ${selector}`)
          }
        }
      }
    }
    expect(grown).toEqual([])
    const anchored = INDEX.filter((rule) => rule.media === PHONE && selectorsOf(rule.selector).some((selector) =>
      /\.chat-filter-toggle(?![\w-])/.test(selector) && !/\.chat-head-actions(?![\w-])/.test(selector)))
    expect(anchored.map((rule) => rule.selector)).toEqual([])
  })

  it('grows the competition help summary only while the help is closed, so its first paragraph keeps its taps', () => {
    // Any ::after on the summary of the help in the CRIAR SALA sheet must need the closed help.
    const grown: string[] = []
    for (const file of cssFiles(SRC)) {
      for (const rule of parseRules(readFileSync(file, 'utf8'))) {
        if (rule.keyframes) continue
        for (const selector of selectorsOf(rule.selector)) {
          if (!/\.mpl-(sheet|explainer)(?![\w-])/.test(selector)) continue
          if (!/\.daily-ranking-help(:not\(\[open\]\))?\s+summary::(after|before)$/.test(selector)) continue
          if (!/\.daily-ranking-help:not\(\[open\]\)\s+summary::/.test(selector)) grown.push(`${file}: ${selector}`)
        }
      }
    }
    expect(grown).toEqual([])
    // The summary itself keeps one anchor, open or closed: no box, paint or layer change on opening.
    const anchors = INDEX.filter((rule) => selectorsOf(rule.selector).some((selector) => selector.startsWith(HELP_CLOSED)))
    expect(anchors.map((rule) => selectorsOf(rule.selector).filter((selector) => selector.startsWith(HELP_CLOSED)))).toEqual([[`${HELP_CLOSED}::after`]])
    expect(rulesFor(HELP, PHONE).map(declared)).toEqual([{ position: 'relative' }])
  })

  it('keeps 14px between the open competition help summary and its first paragraph, on a phone only', () => {
    // The touch adjustment of the browser took a tap on the top ~4px of the paragraph, 6px under the
    // summary, to the summary, and closed the help. 12px or more keeps that tap on the paragraph.
    const FIRST_PARAGRAPH = '.mpl-sheet .mpl-explainer .daily-ranking-help[open] summary + p'
    const phone = rulesFor(FIRST_PARAGRAPH, PHONE)
    expect(phone.map(declared)).toEqual([{ 'margin-top': '14px' }])
    const outside = INDEX.filter((rule) => rule.media !== PHONE && selectorsOf(rule.selector).includes(FIRST_PARAGRAPH))
    expect(outside).toEqual([])
  })

  it('leaves no other rule to move or clip these controls out of their own box', () => {
    // A control taken out of the flow (absolute, fixed, sticky) would lose its place, and one with
    // its own ::after would lose that drawing. None of the controls has either anywhere else.
    const classes = ['close-paper', 'link-btn.account-foot-signout', 'mpl-inline-link', 'chat-filter-toggle']
    const ownClass = (selector: string) => {
      const last = selector.split(' ').pop()!
      return classes.some((name) => new RegExp(`\\.${name.replace('.', '\\.')}(?![\\w-])`).test(last))
    }
    const ours = new Set(CONTROLS.flatMap((control) => [control, afterOf(control)]))
    const clash: string[] = []
    for (const file of cssFiles(SRC)) {
      for (const rule of parseRules(readFileSync(file, 'utf8'))) {
        if (rule.keyframes) continue
        for (const selector of selectorsOf(rule.selector)) {
          if (ours.has(selector) && rule.media === PHONE && file.endsWith('index.css')) continue
          const mine = ownClass(selector) || CONTROLS.some((control) => selector === control || selector.startsWith(`${control}::`))
          if (!mine) continue
          const position = declared(rule).position
          if (/::(after|before)$/.test(selector)) clash.push(`${file}: ${selector}`)
          else if (position && position !== 'relative') clash.push(`${file}: ${selector} position ${position}`)
        }
      }
    }
    expect(clash).toEqual([])
  })
})
