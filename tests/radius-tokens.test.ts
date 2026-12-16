// The corner scale: every dialog and sheet uses --radius-md, a button --radius-sm (or a pill), and
// a short landscape window never pushes a popup's top out of reach.
import { describe, expect, it } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { declarations, declared, parseRules, selectorsOf, unwrapSupports, type CssRule } from './css-rules'

const read = (path: string) => readFileSync(resolve(__dirname, '..', path), 'utf8')
const rulesOf = (path: string) => parseRules(read(path)).filter((rule) => !rule.keyframes)

const INDEX = rulesOf('src/index.css')
const SHEET = rulesOf('src/components/OverlaySheet.css')
const DESK = rulesOf('src/components/career/CareerSeasonDesk.css')
// The first-paint shell (HomeFirstPaintShell) draws .btn before the async app stylesheet lands.
const CRITICAL = parseRules(/<style id="critical-shell-css">([\s\S]*?)<\/style>/.exec(read('index.html'))![1]).filter((rule) => !rule.keyframes)

/** The last rule (outside any @media unless one is given) whose selector list holds `selector`. */
function find(rules: CssRule[], selector: string, media: string | null = null): Record<string, string> {
  const found = rules.filter((rule) => rule.media === media && selectorsOf(rule.selector).includes(selector))
  expect(found.length, `no rule for ${selector} (${media ?? 'no media'})`).toBeGreaterThan(0)
  return Object.assign({}, ...found.map(declared))
}

/**
 * The lines of a CSS text holding a square `border-radius` (every length zero, `!important` or not)
 * with no comment on that line or ending the line above. Each declaration counts, whatever else
 * shares its line, with or without a closing `;`. Text inside comments is ignored.
 */
function silentSquareCorners(source: string): number[] {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ' '))
  const lines = source.split('\n')
  const silent: number[] = []
  for (const match of code.matchAll(/(?<![-\w])border-radius\s*:\s*([^;{}]*)/g)) {
    const value = match[1].replace(/!important/, '').trim()
    if (!value || !value.split(/[\s/]+/).every((part) => /^0(px|rem|em|%)?$/.test(part))) continue
    const line = code.slice(0, match.index).split('\n').length
    if (lines[line - 1].includes('/*') || /\*\/\s*$/.test(lines[line - 2] ?? '')) continue
    silent.push(line)
  }
  return silent
}

/**
 * The plain rules of a CSS text: the blocks of `@supports`, `@layer` and `@container` opened (their
 * rules read as if the block were not there; `@media` keeps its query) and nested rules taken out of
 * their parent, `&` read as the parent and a selector with no `&` as a descendant of it.
 */
function flatRules(css: string): CssRule[] {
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

/** How many corner declarations a CSS text writes, wherever they sit. Text inside comments is ignored. */
const cornersWritten = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '').match(/(?<![-\w])border(-[a-z]+)*-radius\s*:/g)?.length ?? 0

const MOBILE = '@media (max-width: 640px)'
const DESKTOP = '@media (min-width: 641px)'

describe('radius tokens', () => {
  it('defines the scale on :root', () => {
    const root = find(INDEX, ':root')
    expect(root['--radius-sm']).toBe('4px')
    expect(root['--radius-md']).toBe('8px')
    expect(root['--radius-lg']).toBe('12px')
    expect(root['--radius-pill']).toBe('999px')
  })

  it('gives every club notice and the lifetime offer the same corner', () => {
    // The launch, trial, Black Friday, weekend and account notices all add .app-launch-dialog to
    // .lifetime-dialog: both must land on the same token.
    expect(find(INDEX, '.lifetime-dialog')['border-radius']).toBe('var(--radius-md)')
    expect(find(INDEX, '.app-launch-dialog')['border-radius']).toBe('var(--radius-md)')
    expect(find(INDEX, '.app-launch-masthead button')['border-radius']).toBe('var(--radius-sm)')
  })

  it('rounds the in-page dialogs with the same token', () => {
    for (const panel of ['.choice-box', '.nag-box', '.midseason-box', '.callup-box', '.player-actions-sheet', '.rating-suggestion-dialog', '.support-modal']) {
      expect(find(INDEX, panel)['border-radius'], panel).toBe('var(--radius-md)')
    }
    expect(find(DESK, '.career-desk-modal')['border-radius']).toBe('var(--radius-md)')
    expect(find(DESK, '.overlay-sheet-panel.season-sheet:has(.career-desk-modal)', DESKTOP)['border-radius']).toBe('var(--radius-md)')
  })

  it('rounds the overlay sheet as a modal, a popover and a bottom sheet', () => {
    expect(find(SHEET, '.overlay-sheet-panel')['border-radius']).toBe('var(--radius-md)')
    expect(find(SHEET, '.overlay-sheet--popover .overlay-sheet-panel', DESKTOP)['border-radius']).toBe('var(--radius-md)')
    expect(find(SHEET, '.overlay-sheet--modal .overlay-sheet-panel', MOBILE)['border-radius']).toBe('var(--radius-md) var(--radius-md) 0 0')
    // Flush with the window edges: no free corner to round.
    expect(find(SHEET, '.overlay-sheet--drawer .overlay-sheet-panel')['border-radius']).toBe('0')
    expect(find(SHEET, '.overlay-sheet--full .overlay-sheet-panel', MOBILE)['border-radius']).toBe('0')
  })

  it('leaves no dialog or sheet on a corner outside the scale', () => {
    const files = ['src/index.css', 'src/components/OverlaySheet.css', 'src/components/career/CareerSeasonDesk.css']
    const offScale: string[] = []
    for (const file of files) {
      for (const rule of rulesOf(file)) {
        const radius = declared(rule)['border-radius']
        if (!radius || radius.includes('var(--radius-') || radius === '0' || radius === '50%' || radius === 'inherit') continue
        if (selectorsOf(rule.selector).some((selector) => /(dialog|-sheet|-modal|-box)$/.test(selector) && !/grip|handle/.test(selector))) {
          offScale.push(`${file}: ${rule.selector} ${radius}`)
        }
      }
    }
    expect(offScale).toEqual([])
  })

  it('uses the small token on the primary and secondary buttons', () => {
    expect(find(INDEX, '.btn')['border-radius']).toBe('var(--radius-sm)')
    expect(find(rulesOf('src/components/appShell/AppKit.css'), '.app-btn')['border-radius']).toBe('var(--radius-sm)')
    expect(find(rulesOf('src/components/MultiplayerLobbyFrame.css'), '.mpl-btn')['border-radius']).toBe('var(--radius-sm)')
    expect(find(rulesOf('src/components/career/CareerControls.css'), '.career-action-group > .btn.mini')['border-radius']).toBe('var(--radius-sm)')
    expect(find(DESK, '.career-desk-close')['border-radius']).toBe('var(--radius-sm)')
    expect(find(DESK, '.career-press-choice')['border-radius']).toBe('var(--radius-md)')
  })

  it('paints the first-paint buttons with the same corner as the app stylesheet', () => {
    // index.html repeats .btn with the same values; without the token the Home shell paints square
    // buttons that round once the async stylesheet applies.
    expect(find(CRITICAL, ':root')['--radius-sm']).toBe(find(INDEX, ':root')['--radius-sm'])
    expect(find(CRITICAL, '.btn')).toEqual(find(INDEX, '.btn'))
  })

  it('rounds the fields, the room settings row and the result dialog left square outside the Career', () => {
    const sm = 'var(--radius-sm)'
    expect(find(INDEX, '.account-field input')['border-radius']).toBe(sm)
    expect(find(INDEX, '.multiplayer-profile-editor input')['border-radius']).toBe(sm)
    // The address field draws its own frame: the frame takes the corner and clips it, and the input
    // inside stays square, or its corners notch the tinted /multi/user/ band.
    const slug = find(INDEX, '.multiplayer-profile-slug-field')
    expect(slug['border-radius']).toBe(sm)
    expect(slug.overflow).toBe('hidden')
    expect(find(INDEX, '.multiplayer-profile-slug-field > input')['border-radius']).toBe('0')
    expect(find(rulesOf('src/screens/FreeDraft.css'), '.free-draft .fd-field input')['border-radius']).toBe(sm)
    expect(find(rulesOf('src/components/FreeDraftEntry.css'), '.free-draft-entry .fde-field select')['border-radius']).toBe(sm)
    expect(find(rulesOf('src/components/WooviPixCheckout.css'), '.woovi-pix-field input')['border-radius']).toBe(sm)
    expect(find(rulesOf('src/screens/MultiplayerShell.css'), '.app.app-shell-on .room-shell-settings')['border-radius']).toBe(sm)
    expect(find(rulesOf('src/screens/GameEditorial.css'), '.final-paper.campaign-edition')['border-radius']).toBe('var(--radius-md)')
  })

  it('rounds the club editor controls and the live ticker box, and keeps the club entries square', () => {
    const sm = 'var(--radius-sm)'
    const editor = rulesOf('src/components/ClubCustomizer.css')
    expect(find(editor, '.club-controls input')['border-radius']).toBe(sm)
    expect(find(editor, '.club-controls textarea')['border-radius']).toBe(sm)
    expect(find(editor, '.club-customizer .club-options>button')['border-radius']).toBe(sm)
    expect(find(editor, '.club-savebar .btn')['border-radius']).toBe(sm)
    // The section tabs (sticky on a phone, hidden on a wide screen) are plain controls too.
    expect(find(editor, '.club-section-tabs button')['border-radius']).toBe(sm)
    // The label draws the frame of the initials; a fully rounded input would notch its divider.
    expect(find(editor, '#club-crest>label')['border-radius']).toBe(sm)
    expect(find(editor, '#club-crest>label input')['border-radius']).toBe(`0 calc(${sm} - 2px) calc(${sm} - 2px) 0`)
    expect(find(INDEX, '.live-ticker')['border-radius']).toBe(sm)
    // In the room, the frame around the ticker draws its box: both round, or the corners show a notch.
    const room = rulesOf('src/screens/GameEditorial.css')
    expect(find(room, '.room-other-matches')['border-radius']).toBe(sm)
    expect(find(room, '.room-other-matches .live-ticker')['border-radius']).toBe(`0 0 calc(${sm} - 2px) calc(${sm} - 2px)`)
    // Under the heading's top corners the frame is filled with its border colour, the heading's own ink,
    // so the corners don't leave a 1px seam of page background against the frame's inner curve. Only the
    // top 14px of the frame (border + 12px): the shortest heading (16px type, 6px padding) is taller,
    // and the list's bottom corners keep the page behind them as before.
    const frame = find(room, '.room-other-matches')
    const ink = frame.border.replace(/^2px solid /, '')
    expect(find(room, '.room-other-matches h3').background).toBe(ink)
    expect(frame.background).toBe(`linear-gradient(${ink} 0 14px, transparent 0) border-box no-repeat`)
    // No other rule of the editor, in any media query, squares one of these controls again.
    const squared = editor.filter((rule) => /^0(px)?$/.test(declared(rule)['border-radius'] ?? ''))
    expect(squared.map((rule) => rule.selector)).toEqual([])
    // Stadium banner and tifo: decoration, square on purpose.
    const identity = rulesOf('src/components/ClubIdentity.css')
    expect(find(identity, '.club-entry.is-banner')['border-radius']).toBe('0')
    expect(find(identity, '.club-entry.is-tifo')['border-radius']).toBe('0')
  })

  it('says why next to every square corner left on purpose', () => {
    // A square corner that stays (a full-screen sheet, a row clipped by a rounded parent, a frame cut
    // by clip-path) carries a comment on the line above it or on its own line.
    const files = [
      'src/index.css',
      'src/screens/MultiplayerRail.css',
      'src/screens/MultiplayerShell.css',
      'src/screens/FreeDraft.css',
      'src/screens/GameEditorial.css',
      'src/components/FreeDraftEntry.css',
      'src/components/DraftAlbum.css',
      'src/components/StickerCard.css',
      'src/components/WooviPixCheckout.css',
      'src/components/appShell/ProfileHubPhone.css',
      'src/components/appShell/AppKit.css',
      'src/components/OverlaySheet.css',
      'src/screens/AdminDashboard.css',
    ]
    expect(files.flatMap((file) => silentSquareCorners(read(file)).map((line) => `${file}:${line}`))).toEqual([])
  })

  it('finds a silent square corner per declaration, not per line', () => {
    const css = [
      '.a{border-radius:0px}', // 1: 0px, last declaration with no ;
      '.b{',
      '  color:red;border-radius:0 0 0 0;padding:0', // 3: compact line, four zeros
      '}',
      '.c{border-radius: 0 !important;}', // 5
      '/* Flush with the edge. */',
      '.d{border-radius:0}', // 7: commented above
      '.e{margin:0;border-radius:0; /* clipped by the parent */}', // 8: commented on its line
      '.f{border-radius:0 4px}', // 9: not square
      '/* .g{border-radius:0} */', // 10: inside a comment
      '.h{border-top-left-radius:0}', // 11: another property
      '.i{',
      '  border-radius:', // 13: the value on the next line
      '    0;',
      '}',
      '/* Square before the token pass:',
      '   border-radius: 0; */ .j{color:red}', // 17: inside a comment, with no /* on its line
      '.k{border-radius:0}', // 18: a real one right after the comment
    ].join('\n')
    expect(silentSquareCorners(css)).toEqual([1, 3, 5, 13, 18])
  })

  it('centres the call-up popup without pushing its top out of a short window', () => {
    const overlay = find(INDEX, '.callup-overlay')
    expect(overlay['align-items']).toBeUndefined()
    expect(find(INDEX, '.callup-overlay > *')['margin-block']).toBe('auto')
  })
})

// Every stylesheet of src/: neighbouring cards and buttons had corners written by hand (2 to 22px)
// and rounded differently. A value equal to a token is the token; a value
// off the scale took the token its neighbours of the same kind use (a top-level card --radius-lg, an
// inner card or a popup --radius-md, a button, a field or a tag --radius-sm; the Career fields
// --radius-md, like the Career fields already on the scale). A corner of half the height of its box is
// --radius-pill. What stays by hand is listed with why.
describe('radius tokens · no hand-written corner in any stylesheet', () => {
  // Read from the folder, so a new stylesheet is under the check from its first day.
  const SHEETS = readdirSync(resolve(__dirname, '../src'), { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.css'))
    .map((file) => `src/${file.replaceAll('\\', '/')}`)
    .sort()
  const KEPT: Record<string, string> = {
    '.tie-row .tie-team-line': 'a thin row highlight inside the tie box, not a card',
    '.forma-cell': 'a drawn bar of the form chart',
    '.admin-chart-legend i': 'a 9px colour swatch of a chart legend',
    '.admin-method-label i': 'a 9px colour swatch of a chart legend',
    '.club-entry': 'the club entry is a drawn scene of the club, each kind with its own shape',
    '.club-entry.is-flare .club-entry-fx': 'the area that clips the smoke of the club entry',
    '.club-entry.is-fireworks .club-entry-fx i': 'a 4px spark of the club entry',
    '.club-entry.is-confetti .club-entry-fx': 'the area that clips the confetti of the club entry',
    '.club-entry.is-confetti .club-entry-fx i': 'a 7px paper bit of the club entry',
    '.club-entry.is-tifo .club-entry-copy': 'the name plate laid on the mosaic of the club entry',
  }
  /**
   * Passport, arena, patron, season and series frames, and the art drawn in them, keep their shapes.
   * A frame is a frame modifier on the player seat, the profile avatar or the medal (`is-champion-frame`,
   * `is-patron-frame-aurora`...) or one of the parts listed here. Other classes named after frames
   * (the frame editor, the patron preview, the ranking mark, the legal page frame...) are plain UI.
   */
  const FRAME_MODIFIER = /^is-(?:[a-z0-9]+-)*frame$|^is-patron-frame-(?:aurora|brasa|eclipse|mare|prisma|relva)$/
  const FRAME_PARTS = ['player-actions-profile-frame', 'player-seat-frame-icon', 'player-actions-frame-medal']
  /** Drawn inside a frame only when a frame modifier sits on an ancestor of the selector. */
  const FRAME_ART = ['multiplayer-medal-icon']
  /** The compounds of a complex selector, split at its top-level combinators. */
  const compoundsOf = (selector: string) => {
    const compounds: string[] = []
    let depth = 0
    let start = 0
    for (let i = 0; i <= selector.length; i++) {
      const char = selector[i]
      if (char === '(' || char === '[') depth++
      else if (char === ')' || char === ']') depth--
      else if (i === selector.length || (depth === 0 && /[\s>+~]/.test(char))) {
        if (i > start) compounds.push(selector.slice(start, i))
        start = i + 1
      }
    }
    return compounds
  }
  /** The selectors of a list, split at its top-level commas. */
  const alternativesOf = (list: string) => {
    const alternatives: string[] = []
    let depth = 0
    let start = 0
    for (let i = 0; i <= list.length; i++) {
      const char = list[i]
      if (char === '(' || char === '[') depth++
      else if (char === ')' || char === ']') depth--
      else if (i === list.length || (depth === 0 && char === ',')) {
        alternatives.push(list.slice(start, i).trim())
        start = i + 1
      }
    }
    return alternatives
  }
  /**
   * The parts of a compound: its own classes, and the selector lists of its `:is()` and `:where()`.
   * `:not()`, `:has()` and every other function add nothing the element is sure to carry.
   */
  const partsOf = (compound: string) => {
    const classes: string[] = []
    const lists: string[] = []
    for (let i = 0; i < compound.length; i++) {
      if (compound[i] === '[') {
        while (i < compound.length && compound[i] !== ']') i++
      } else if (compound[i] === '.') {
        const name = /^[\w-]+/.exec(compound.slice(i + 1))?.[0] ?? ''
        classes.push(name)
        i += name.length
      } else if (compound[i] === ':') {
        const pseudo = /^:{1,2}([\w-]+)/.exec(compound.slice(i))!
        i += pseudo[0].length
        if (compound[i] !== '(') { i--; continue }
        let depth = 0
        const open = i
        for (; i < compound.length; i++) {
          if (compound[i] === '(') depth++
          else if (compound[i] === ')' && --depth === 0) break
        }
        if (pseudo[1] === 'is' || pseudo[1] === 'where') lists.push(compound.slice(open + 1, i))
      }
    }
    return { classes, lists }
  }
  /**
   * Whether the element a compound styles surely carries a class that passes `test`: one of its own, or
   * one that the element each selector of an `:is()` or `:where()` in it styles carries.
   */
  const carries = (compound: string, test: (name: string) => boolean): boolean => {
    const { classes, lists } = partsOf(compound)
    return classes.some(test) || lists.some((list) => alternativesOf(list).every((alternative) => carries(compoundsOf(alternative).at(-1) ?? '', test)))
  }
  /** The classes named in a selector's subject (its last compound) and in the subjects of its `:is()` lists. */
  const subjectClasses = (selector: string): string[] => {
    const { classes, lists } = partsOf(compoundsOf(selector).at(-1) ?? '')
    return [...classes, ...lists.flatMap((list) => alternativesOf(list).flatMap(subjectClasses))]
  }
  const isModifier = (name: string) => FRAME_MODIFIER.test(name)
  const isFrame = (selector: string) => {
    const subject = compoundsOf(selector).at(-1) ?? ''
    const inFrame = compoundsOf(selector).some((compound) => carries(compound, isModifier))
    return carries(subject, (name) => isModifier(name) || FRAME_PARTS.includes(name) || (inFrame && FRAME_ART.includes(name)))
  }
  /**
   * A token, a token less the border around it (the corner inside that border), a circle, a square or an
   * inherited corner: no length written by hand.
   */
  const scaled = (value: string) => value
    .replace(/calc\(var\(--radius-(sm|md|lg)\) - [1-4]px\)/g, '')
    .replace(/var\(--radius-(sm|md|lg|pill)\)/g, '')
    .split(/\s+/)
    .every((part) => ['', '50%', '0', 'inherit'].includes(part))
  const radiiOf = (css: string) => flatRules(css)
    .flatMap((rule) => declarations(rule.body)
      .filter(({ property }) => /^border(-[a-z]+)*-radius$/.test(property))
      .map(({ value }) => ({ selectors: selectorsOf(rule.selector), media: rule.media, value })))
  const radii = (file: string) => radiiOf(read(file))
  /** The hand-written corners of a CSS text that are neither a frame nor a kept exception. */
  const looseIn = (css: string) => radiiOf(css)
    .filter(({ value }) => !scaled(value))
    .filter(({ selectors }) => !selectors.every((selector) => isFrame(selector) || selector in KEPT))

  it.each(SHEETS)('leaves no hand-written corner outside the kept list in %s', (file) => {
    expect(looseIn(read(file))).toEqual([])
    // Every corner written in the sheet is one the check above read.
    expect(radiiOf(read(file))).toHaveLength(cornersWritten(read(file)))
  })

  it('reads the corners inside @layer, @container and nested rules', () => {
    for (const css of [
      '@layer base{.zz{border-radius:6px}}',
      '@layer base, app; @layer app{.zz{border-radius:6px}}',
      '@container (min-width: 1px){.zz{border-radius:6px}}',
      '@layer base{@container card (min-width: 1px){@media (min-width: 641px){.zz{border-radius:6px}}}}',
      '.zz{color:red; .yy{border-radius:6px}}',
      '.zz{color:red; &:hover{border-radius:6px}}',
      '.zz{@media (min-width: 641px){.yy{border-radius:6px}}}',
    ]) {
      expect(looseIn(css), css).toHaveLength(1)
      expect(radiiOf(css), css).toHaveLength(cornersWritten(css))
    }
    // A corner the readers above cannot place still shows in the count.
    expect(cornersWritten('.zz{@media (min-width: 641px){border-radius:6px}}')).toBe(1)
    expect(radiiOf('.zz{@media (min-width: 641px){border-radius:6px}}')).toHaveLength(0)
    // Nested selectors keep their parent: a frame part nested in a frame stays exempt, a control does not.
    expect(looseIn('.player-seat.is-champion-frame{ .player-seat-frame-icon{border-radius:2px} }')).toEqual([])
    expect(looseIn('.player-seat.is-champion-frame{ & + .btn{border-radius:6px} }')).toHaveLength(1)
  })

  it('defines the radius tokens only on the plain :root of index.css and of the first-paint CSS', () => {
    const html = read('index.html')
    const critical = html.slice(html.indexOf('>', html.indexOf('<style id="critical-shell-css"')) + 1, html.indexOf('</style>'))
    const definitions = (file: string, css: string) => flatRules(css)
      .filter((rule) => declarations(rule.body).some(({ property }) => property.startsWith('--radius-')))
      .map((rule) => `${file} ${rule.media ?? ''} ${rule.selector}`.replace(/\s+/g, ' '))
    expect([...SHEETS.flatMap((file) => definitions(file, read(file))), ...definitions('index.html', critical)])
      .toEqual(['src/index.css :root', 'index.html :root'])
    for (const css of ['.x{--radius-sm:6px}', '@media (min-width: 9999px){:root{--radius-md:6px}}', '@layer base{:root{--radius-md:6px}}', '.x{ .y{--radius-sm:6px} }']) {
      expect(definitions('src/x.css', css), css).toHaveLength(1)
    }
  })

  it('reads every stylesheet of src/', () => {
    for (const file of ['src/index.css', 'src/components/appShell/AppShell.css', 'src/components/onboarding/Onboarding.css', 'src/screens/PassportApp.css']) {
      expect(SHEETS).toContain(file)
    }
    for (const value of ['4px', '6px', '8px', '12px', '999px', '0.5rem', '8px 8px 0 0', 'calc(var(--radius-sm) + 2px)']) {
      expect(looseIn(`.app-card{border-radius:${value}}`), value).toHaveLength(1)
    }
  })

  it('holds in the first-paint CSS of index.html, which has the tokens before any stylesheet loads', () => {
    const html = readFileSync(resolve(__dirname, '../index.html'), 'utf8')
    const critical = html.slice(html.indexOf('>', html.indexOf('<style id="critical-shell-css"')) + 1, html.indexOf('</style>'))
    expect(looseIn(critical)).toEqual([])
    // The tokens of the plain :root, not the last definition in the text: a redefinition inside a media
    // query must not hide a different value on :root.
    const tokens = (css: string) => find(parseRules(css), ':root')
    const here = tokens(critical)
    const used = new Set([...critical.matchAll(/var\((--radius-[a-z]+)\)/g)].map((match) => match[1]))
    expect(used.size).toBeGreaterThan(2)
    for (const name of used) expect(here[name], name).toBe(tokens(read('src/index.css'))[name])
    const shadowed = ':root{--radius-md: 6px}\n@media (min-width: 9999px) { :root { --radius-md: 8px; } }'
    expect(tokens(shadowed)['--radius-md']).toBe('6px')
  })

  it('keeps every listed exception in use', () => {
    const used = new Set(SHEETS.flatMap((file) => radii(file).filter(({ value }) => !scaled(value)).flatMap(({ selectors }) => selectors)))
    for (const selector of Object.keys(KEPT)) expect(used, selector).toContain(selector)
  })

  it('exempts the frames and their art, not the controls named after frames', () => {
    const frames = [
      '.player-seat.is-patron-frame-aurora{border-radius:22px 6px 22px 6px}',
      '.multiplayer-medal.is-passport-season-frame{border-radius:16px}',
      ':is(.player-seat,.multiplayer-medal):not(.is-patron-frame):not(.is-member-frame).is-champion-frame{border-radius:18px 4px}',
      '.multiplayer-profile-avatar.player-actions-profile-frame{border-radius:24px 4px}',
      '.player-seat.is-black-2026-frame .player-seat-frame-icon::after{border-radius:2px}',
      '.multiplayer-medal.is-series-s5-frame .multiplayer-medal-icon::after{border-radius:3px}',
      // Every selector of the :is() styles a frame.
      '.player-seat:is(.is-champion-frame, .is-runner-up-frame)::before{border-radius:18px 4px}',
      '.player-seat:where(.x .is-top-10-frame, .is-participant-frame){border-radius:18px 4px}',
    ]
    expect(looseIn(frames.join('\n'))).toEqual([])
    const controls = [
      '.patron-frame-preview button{border-radius:6px}',
      '.patron-frame-preview{border-radius:6px}',
      '.multiplayer-profile-frame-editor .btn{border-radius:6px}',
      '.ranking-frame-mark{border-radius:3px}',
      '.player-seat.is-member-frame-option{border-radius:6px}',
      '.player-seat:not(.is-champion-frame){border-radius:6px}',
      '.player-actions-profile-frame button{border-radius:6px}',
      '.multiplayer-medal-icon{border-radius:6px}',
      // One frame in the list does not exempt a control listed with it.
      '.player-seat.is-champion-frame, .patron-frame-preview .btn{border-radius:6px}',
      // A frame named only inside :has(), a nested :not() or an :is() the element may skip.
      '.btn:has(.is-champion-frame){border-radius:6px}',
      '.btn:not(:is(.is-champion-frame)){border-radius:6px}',
      '.btn:is(.x .is-champion-frame, .y){border-radius:6px}',
      '.btn:is(.is-champion-frame .x){border-radius:6px}',
      '.btn:where(.is-champion-frame, .y){border-radius:6px}',
    ]
    for (const rule of controls) expect(looseIn(rule), rule).toHaveLength(1)
  })

  it('keeps every frame part and art class in use', () => {
    const used = new Set(SHEETS.flatMap((file) => radii(file).filter(({ value }) => !scaled(value)).flatMap(({ selectors }) => selectors.flatMap(subjectClasses))))
    for (const name of [...FRAME_PARTS, ...FRAME_ART]) expect(used, name).toContain(name)
  })

  it('gives the Career cards, fields and tags the corner of their neighbours', () => {
    const draft = rulesOf('src/screens/CareerDraft.css')
    const hub = rulesOf('src/screens/CareerHub.css')
    for (const card of ['.career-draft-bars', '.career-draft-card', '.career-draft-done-box', '.career-draft-roster']) {
      expect(find(draft, card)['border-radius'], card).toBe('var(--radius-lg)')
    }
    expect(find(DESK, '.career-desk')['border-radius']).toBe('var(--radius-lg)')
    expect(find(DESK, '.career-desk-kpi')['border-radius']).toBe('var(--radius-md)')
    expect(find(DESK, '.career-desk-item')['border-radius']).toBe('var(--radius-md)')
    for (const field of ['.career-create input', '.career-bid-form input', '.career-tactics-grid select']) {
      expect(find(hub, field)['border-radius'], field).toBe('var(--radius-md)')
    }
    expect(find(DESK, '.career-desk-bid-form input')['border-radius']).toBe('var(--radius-md)')
    expect(find(DESK, '.career-desk-form-grid select')['border-radius']).toBe('var(--radius-md)')
    expect(find(draft, '.career-draft-pos')['border-radius']).toBe('var(--radius-sm)')
    expect(find(draft, '.career-draft-chip')['border-radius']).toBe('var(--radius-sm)')
    expect(find(hub, '.career-news-tag')['border-radius']).toBe('var(--radius-sm)')
  })

  it('gives the app shell buttons, fields and tags the small corner, and its cards the medium one', () => {
    const corner = (file: string, selector: string) => find(rulesOf(file), selector)['border-radius']
    for (const [file, selector] of [
      ['src/components/BackendUnavailableBar.css', '.backend-unavailable-retry'],
      ['src/components/appShell/AppOfflineBar.css', 'html.app-shell .app-offline-retry'],
      ['src/components/appShell/AppShell.css', ".app-seg [role='tab']"],
      ['src/components/appShell/AppKit.css', '.app-mark'],
      ['src/components/appShell/ProfileHubPhone.css', '.perfil-miniseg'],
      ['src/components/PassportAchievements.css', '.achievement-action'],
      ['src/screens/HomeJogar.css', '.jogar-code-form input'],
      ['src/screens/HomeJogar.css', '.jogar-hero-status'],
      ['src/screens/HomeJogarDesk.css', '.app.app-shell-rail .jogar-continue'],
      ['src/screens/PassportApp.css', '.pass-card-step'],
      ['src/screens/PassportApp.css', '.pass-screen .passport-unlock'],
    ]) expect(corner(file, selector), selector).toBe('var(--radius-sm)')
    for (const [file, selector] of [
      ['src/components/MatchPitch3D.css', '.match-pitch-3d'],
      ['src/components/onboarding/Onboarding.css', '.onb-seat'],
      ['src/screens/HomeJogarDesk.css', '.app.app-shell-rail .jogar-comp-card'],
      ['src/screens/MultiplayerLobbyDesk.css', 'html.app-shell-rail .mpl-comps.is-desk-grid .mpl-comp'],
      ['src/screens/PassportApp.css', '.pass-stamp-open'],
    ]) expect(corner(file, selector), selector).toBe('var(--radius-md)')
  })

  it('gives the admin analytics cards, controls and tooltip the scale', () => {
    const admin = rulesOf('src/screens/AdminDashboard.css')
    expect(find(admin, '.admin-analytics-stat')['border-radius']).toBe('var(--radius-lg)')
    expect(find(admin, '.admin-analytics-filters')['border-radius']).toBe('var(--radius-lg)')
    expect(find(admin, '.admin-analytics-filters input')['border-radius']).toBe('var(--radius-sm)')
    expect(find(admin, '.admin-apply-filter')['border-radius']).toBe('var(--radius-sm)')
    expect(find(admin, '.admin-chart-tooltip')['border-radius']).toBe('var(--radius-md)')
    // The referral form is the other admin screen with fields: the same corner as the filters.
    const referrals = rulesOf('src/components/AdminReferrals.css')
    expect(find(referrals, '.admin-referral-form input')['border-radius']).toBe('var(--radius-sm)')
    expect(find(referrals, '.admin-referral-form select')['border-radius']).toBe('var(--radius-sm)')
    expect(looseIn(read('src/components/AdminReferrals.css'))).toEqual([])
  })
})
