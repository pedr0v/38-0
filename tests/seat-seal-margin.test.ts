// @vitest-environment jsdom
import './dom-setup'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { playerFrameClasses } from '../src/components/playerFrameClasses'
import {
  MULTIPLAYER_BLACK_2026_FRAME_KEY,
  MULTIPLAYER_MEMBER_FRAME_KEY,
  MULTIPLAYER_PATRON_FRAME_KEYS,
  isMultiplayerPatronFrameKey,
  multiplayerFrameClass,
} from '../src/multiplayerMedals'
import { PATRON_SEASON_FRAME_SETS } from '../src/patronSeasonFrames'

// The seal of a framed room seat (.player-seat-frame-icon) sits in the seat's top right corner. The
// name beside it must stop 4px before it in every frame and at every width the stylesheets resize the
// seat, and the badge row under it (MEMBRO, ADMIN, HOST) keeps its width unless a plaque hangs there.

afterEach(() => { document.body.innerHTML = '' })

// CSS readers, as in series-s5-frames.test.tsx: the rules of a stylesheet (a rule inside @media keeps
// the query), the selectors of a comma list and the declarations of a rule body.
interface CssRule { media: string | null; selector: string; body: string; keyframes: boolean }

function parseRules(source: string): CssRule[] {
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

// Splits on the commas between selectors, not on those inside :is(...) or :not(...).
function selectorsOf(selector: string): string[] {
  const parts: string[] = []
  let depth = 0
  let start = 0
  for (let i = 0; i < selector.length; i++) {
    if (selector[i] === '(') depth++
    else if (selector[i] === ')') depth--
    else if (selector[i] === ',' && depth === 0) {
      parts.push(selector.slice(start, i).trim())
      start = i + 1
    }
  }
  parts.push(selector.slice(start).trim())
  return parts.map((part) => part.replace(/\s+/g, ' '))
}

const declarations = (body: string) => body.split(/;(?![^(]*\))/).map((part) => part.trim()).filter(Boolean).map((part) => {
  const colon = part.indexOf(':')
  return { property: part.slice(0, colon).trim(), value: part.slice(colon + 1).trim().replace(/\s+/g, ' ') }
})

// main.tsx loads index.css; Multiplayer.tsx loads GameEditorial.css after it, so an equal selector of
// GameEditorial.css wins.
const INDEX = parseRules(readFileSync(resolve(__dirname, '../src/index.css'), 'utf8'))
const EDITORIAL = parseRules(readFileSync(resolve(__dirname, '../src/screens/GameEditorial.css'), 'utf8'))
const SHEETS = [INDEX, EDITORIAL]

type Specificity = [number, number, number]
const compareSpecificity = (a: Specificity, b: Specificity) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]
const IDENT = /^-?[_a-zA-Z][-_a-zA-Z0-9]*/

function closingParen(text: string, open: number): number {
  for (let i = open, depth = 0; i < text.length; i++) {
    if (text[i] === '(') depth++
    else if (text[i] === ')' && --depth === 0) return i
  }
  return text.length
}

// :where() counts nothing; :is(), :not() and :has() count as their most specific argument.
function specificity(selector: string): Specificity {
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

// A media query at a viewport width: false as soon as one width feature fails, true when every
// feature is a width that holds, null when it also names a feature these tests do not model (height,
// hover, reduced motion).
function mediaAt(media: string, width: number): boolean | null {
  const query = media.replace(/^@media/, '').trim()
  if (query.includes(',')) return null
  let known = true
  for (const part of query.split(/\s+and\s+/).map((p) => p.trim())) {
    const feature = /^\(\s*(min|max)-width\s*:\s*(\d+(?:\.\d+)?)px\s*\)$/.exec(part)
    if (!feature) {
      if (part !== 'screen' && part !== 'all') known = false
      continue
    }
    const px = Number(feature[2])
    if (feature[1] === 'max' ? width > px : width < px) return false
  }
  return known ? true : null
}

// Every width the stylesheets resize something at, from both sides of each breakpoint, and the
// phone and desktop widths of the QA.
const WIDTHS = [...new Set([320, 360, 390, 1440, 1920, ...SHEETS.flat().flatMap((rule) => rule.media
  ? [...rule.media.matchAll(/(min|max)-width\s*:\s*(\d+)px/g)].flatMap(([, kind, px]) => kind === 'max' ? [Number(px), Number(px) + 1] : [Number(px) - 1, Number(px)])
  : [])])].sort((a, b) => a - b)

// The rules of the sheets in cascade order, parsed once.
interface ParsedRule { order: number; media: string | null; selectors: string[]; declarations: { property: string; value: string }[] }
const parsedSheets = new WeakMap<CssRule[][], ParsedRule[]>()
function parsed(sheets: CssRule[][]): ParsedRule[] {
  let list = parsedSheets.get(sheets)
  if (!list) {
    list = sheets.flat().map((rule, order) => ({ order, rule }))
      .filter(({ rule }) => !rule.keyframes && !rule.selector.startsWith('@'))
      .map(({ order, rule }) => ({ order, media: rule.media, selectors: selectorsOf(rule.selector), declarations: declarations(rule.body) }))
    parsedSheets.set(sheets, list)
  }
  return list
}

// The rules that set one of the given properties, in cascade order. A lookup reads a handful of
// properties and most rules set none of them, so `declared` visits only the rules that can answer it.
interface PropertyIndex { single: Map<string, ParsedRule[]>; lists: Map<string, ParsedRule[]> }
const rulesByProperty = new WeakMap<ParsedRule[], PropertyIndex>()
function rulesSetting(sheets: CssRule[][], properties: readonly string[]): ParsedRule[] {
  const list = parsed(sheets)
  let index = rulesByProperty.get(list)
  if (!index) {
    index = { single: new Map(), lists: new Map() }
    for (const rule of list) {
      for (const property of new Set(rule.declarations.map((declaration) => declaration.property))) {
        const rules = index.single.get(property)
        if (rules) rules.push(rule)
        else index.single.set(property, [rule])
      }
    }
    rulesByProperty.set(list, index)
  }
  const { single, lists } = index
  const key = properties.join('|')
  let rules = lists.get(key)
  if (!rules) {
    rules = [...new Set(properties.flatMap((property) => single.get(property) ?? []))].sort((a, b) => a.order - b.order)
    lists.set(key, rules)
  }
  return rules
}

// The classes the last compound of a selector requires, outside :not() and the like: a cheap filter
// before element.matches().
const requiredClasses = new Map<string, string[]>()
function classesOfSubject(selector: string): string[] {
  let classes = requiredClasses.get(selector)
  if (!classes) {
    let start = 0
    for (let i = selector.length - 1, depth = 0; i >= 0; i--) {
      if (selector[i] === ')') depth++
      else if (selector[i] === '(') depth--
      else if (depth === 0 && ' >+~'.includes(selector[i])) { start = i + 1; break }
    }
    let outside = ''
    for (let i = start, depth = 0; i < selector.length; i++) {
      if (selector[i] === '(') depth++
      else if (selector[i] === ')') depth--
      else if (depth === 0) outside += selector[i]
    }
    classes = [...outside.matchAll(/\.(-?[_a-zA-Z][-_a-zA-Z0-9]*)/g)].map((match) => match[1])
    requiredClasses.set(selector, classes)
  }
  return classes
}

interface Declared { property: string; value: string; selector: string; media: string | null; specificity: Specificity }

// The declarations of the given properties that reach an element (or its ::after), in cascade order.
// The last of them in a rule is the one the rule sets.
function declared(element: Element, properties: readonly string[], sheets: CssRule[][] = SHEETS, pseudo?: 'after'): Declared[] {
  const found: Declared[] = []
  for (const rule of rulesSetting(sheets, properties)) {
    const last = rule.declarations.filter(({ property }) => properties.includes(property)).at(-1)
    if (!last) continue
    for (const selector of rule.selectors) {
      const target = pseudo
        ? selector.endsWith(`::${pseudo}`) ? selector.slice(0, -pseudo.length - 2) : null
        : selector.includes('::') ? null : selector
      if (target === null || !classesOfSubject(target).every((name) => element.classList.contains(name))) continue
      if (!element.matches(target)) continue
      if (last.value.includes('!important')) throw new Error(`!important ${last.property} on ${selector}`)
      found.push({ ...last, selector, media: rule.media, specificity: specificity(selector) })
    }
  }
  return found
}

// The winner at a width: the highest specificity, then the later rule.
function winnerAt(list: Declared[], width: number): Declared | null {
  let winner: Declared | null = null
  for (const candidate of list) {
    if (candidate.media !== null) {
      const on = mediaAt(candidate.media, width)
      if (on === null) throw new Error(`${candidate.media} sets ${candidate.property} on ${candidate.selector}`)
      if (!on) continue
    }
    if (!winner || compareSpecificity(candidate.specificity, winner.specificity) >= 0) winner = candidate
  }
  return winner
}

function px(value: string): number {
  if (value === '0') return 0
  const length = /^(-?\d+(?:\.\d+)?)px$/.exec(value)
  if (!length) throw new Error(`not a px length: ${value}`)
  return Number(length[1])
}

// The right side of a box: from the shorthand (top right bottom left), the inline pair (start end:
// the end is the right of a left-to-right page) or the longhand.
const RIGHT = {
  padding: ['padding', 'padding-right', 'padding-inline', 'padding-inline-end'],
  margin: ['margin', 'margin-right', 'margin-inline', 'margin-inline-end'],
} as const
function rightOf(winner: Declared | null): number {
  if (!winner) return 0
  const sides = winner.value.split(' ')
  return px(['padding', 'margin', 'padding-inline', 'margin-inline'].includes(winner.property) ? sides[1] ?? sides[0] : sides[0])
}

interface SeatState { status: 'confirmed' | 'drafting'; member: boolean }
const MEMBER: SeatState = { status: 'confirmed', member: true }
const FREE: SeatState = { status: 'confirmed', member: false }
const FREE_DRAFTING: SeatState = { status: 'drafting', member: false }

// The room states the seat list shows in, as Multiplayer.tsx renders the panel ("Na sala"): the waiting
// room (lobby) nests it in its layout; the draft and the room in play (ready, live, finished: .is-playing)
// put it right under the screen.
type Room = 'waiting' | 'draft' | 'playing'
const ROOMS: Room[] = ['waiting', 'draft', 'playing']
const roomShell = (room: Room, panel: string) => room === 'waiting'
  ? `<div class="multiplayer-screen room-edition is-waiting"><div class="room-waiting-layout"><div class="room-waiting-main">${panel}</div></div></div>`
  : `<div class="multiplayer-screen room-edition${room === 'playing' ? ' is-playing' : ''}">${panel}</div>`

// A seat as Multiplayer.tsx builds it (seatClassName and seatContent): the crest, the seal, the name
// with the flourish and the badge row, and the status line.
function roomSeat(frameKey: string | null, { status, member }: SeatState, name = 'Grêmio Foot-Ball Porto Alegrense', room: Room = 'waiting') {
  const patron = frameKey !== null && isMultiplayerPatronFrameKey(frameKey)
  const medalFrame = frameKey !== null && frameKey !== MULTIPLAYER_MEMBER_FRAME_KEY && !patron
  const seatClass = `player-seat ${status} ${member ? 'is-member' : ''} ${playerFrameClasses(frameKey, { isMember: member, isPatron: patron })} ${medalFrame ? 'has-equipped-medal-frame' : ''}`
  document.body.innerHTML = roomShell(room, `<section class="paper-panel player-list-panel"><div class="player-grid">
    <div class="${seatClass.replace(/\s+/g, ' ').trim()}">
      <span class="seat-num">C</span>
      ${frameKey ? '<span class="player-seat-frame-icon" role="img">★</span>' : ''}
      <strong class="seat-player-name"><span><span class="team-name-label seat-name-label ${member ? 'is-member' : ''}">
        <span class="seat-name-line"><span class="team-name-copy" lang="pt-BR">${name}</span>${member ? '<span class="member-flourish">✦</span>' : ''}</span>
        <span class="seat-badge-row">${member ? '<span class="member-badge">MEMBRO</span>' : ''}<span class="host-badge">HOST</span></span>
      </span></span></strong>
      <small class="seat-status">confirmado</small>
    </div>
  </div></section>`)
  return {
    seat: document.querySelector('.player-seat')!,
    icon: document.querySelector('.player-seat-frame-icon'),
    name: document.querySelector('.seat-player-name')!,
    copy: document.querySelector('.team-name-copy')!,
    badges: document.querySelector('.seat-badge-row')!,
  }
}

// The frames that hang a plaque under the seat seal: `.player-seat.<frame> .player-seat-frame-icon::after`
// with a text in index.css.
const SEAT_PLAQUE_FRAMES = new Set(INDEX.filter((rule) => !rule.keyframes && declarations(rule.body)
  .some(({ property, value }) => property === 'content' && !['none', 'normal', '""'].includes(value)))
  .flatMap((rule) => selectorsOf(rule.selector))
  .map((selector) => /^\.player-seat\.([-\w]+) \.player-seat-frame-icon::after$/.exec(selector)?.[1])
  .filter((frame): frame is string => frame !== undefined))

// The letters of the seat plaques (FDS BLACK, BLACK, T5, S5, T6, S6), as wide as the app's own fonts draw them
// (public/fonts/anton-latin.woff2, courier-prime-700-latin.woff2), in font units of 2048 per em.
// Chromium and WebKit measure the same widths, with no kerning between these letters.
const ADVANCE: Record<string, Record<string, number>> = {
  Anton: { A: 994, B: 980, C: 971, D: 1010, F: 817, K: 967, L: 814, S: 945, T: 810, 5: 1012, 6: 1012 },
  'Courier Prime': { S: 1228, T: 1228, 5: 1228, 6: 1228 },
}

// The border box width of the plaque a seal hangs (its ::after) at each width, or null without one:
// the widest line of its text, with the letter spacing after every letter, plus its padding and
// border on both sides. The plaque is centred under the seal.
function plaqueWidths(icon: Element, sheets: CssRule[][]): (width: number) => number | null {
  const lists = new Map<string, Declared[]>()
  const winner = (width: number, ...properties: string[]) => {
    const key = properties.join()
    if (!lists.has(key)) lists.set(key, declared(icon, properties, sheets, 'after'))
    return winnerAt(lists.get(key)!, width)
  }
  return (width) => {
    const content = winner(width, 'content')?.value
    if (content === undefined || ['none', 'normal', '""'].includes(content)) return null
    if (winner(width, 'left')?.value !== '50%' || !/^translate\(-50%,/.test(winner(width, 'transform')?.value ?? '')) throw new Error('the plaque is not centred under the seal')
    const font = (declaration: Declared) => /(\d+(?:\.\d+)?)px(?:\/\S+)?\s+(.+)$/.exec(declaration.value)!
    const size = winner(width, 'font', 'font-size')!
    const fontSize = size.property === 'font' ? Number(font(size)[1]) : px(size.value)
    const family = winner(width, 'font', 'font-family')!
    const name = (family.property === 'font' ? font(family)[2] : family.value).split(',')[0].trim().replace(/^['"]|['"]$/g, '')
    const advances = ADVANCE[name]
    if (!advances) throw new Error(`no letter widths for the plaque font ${name}`)
    const spacing = winner(width, 'letter-spacing')?.value ?? 'normal'
    const letterSpacing = spacing === 'normal' ? 0 : spacing.endsWith('em') ? parseFloat(spacing) * fontSize : px(spacing)
    // "FDS\A BLACK" / "": the text before the alt text, one line per \A.
    const lines = /^"([^"]*)"/.exec(content)![1].split(/\\A ?/i)
    const text = Math.max(...lines.map((line) => [...line].reduce((sum, letter) => {
      if (advances[letter] === undefined) throw new Error(`no width for "${letter}" in ${name}`)
      return sum + advances[letter] / 2048 * fontSize + letterSpacing
    }, 0)))
    // padding: top right bottom left; border: its width.
    const padding = winner(width, 'padding', 'padding-left', 'padding-right', 'padding-inline')!
    const border = winner(width, 'border', 'border-width', 'border-left', 'border-right', 'border-inline')!
    if (padding.property !== 'padding' || border.property !== 'border') throw new Error(`${padding.property} and ${border.property} are not modelled`)
    const sides = padding.value.split(' ').map(px)
    return text + (sides[1] ?? sides[0]) + (sides[3] ?? sides[1] ?? sides[0]) + 2 * px(border.value.split(' ').find((value) => /px$/.test(value))!)
  }
}

// The right side of a seat at every width: the seat padding, the margins of the name and of the badge
// row, how far in the seal reaches (its right offset plus its width), whether a plaque hangs under it
// and how far in that plaque reaches (from the seal's centre, half its width).
function seatSides(frameKey: string | null, state: SeatState, { sheets = SHEETS, extraClass, room }: { sheets?: CssRule[][]; extraClass?: string; room?: Room } = {}) {
  const { seat, icon, name, badges } = roomSeat(frameKey, state, undefined, room)
  if (extraClass) seat.classList.add(extraClass)
  const padding = declared(seat, RIGHT.padding, sheets)
  const nameMargin = declared(name, RIGHT.margin, sheets)
  const badgeMargin = declared(badges, RIGHT.margin, sheets)
  const sealRight = icon ? declared(icon, ['right'], sheets) : []
  const sealWidth = icon ? declared(icon, ['width'], sheets) : []
  const plaque = icon ? plaqueWidths(icon, sheets) : () => null
  return WIDTHS.map((width) => {
    const right = icon ? px(winnerAt(sealRight, width)!.value) : 0
    const size = icon ? px(winnerAt(sealWidth, width)!.value) : 0
    const plaqueWidth = plaque(width)
    return {
      width,
      padding: rightOf(winnerAt(padding, width)),
      name: rightOf(winnerAt(nameMargin, width)),
      badges: rightOf(winnerAt(badgeMargin, width)),
      reach: right + size,
      plaque: plaqueWidth !== null,
      plaqueReach: plaqueWidth === null ? 0 : right + size / 2 + plaqueWidth / 2,
    }
  })
}

// Every frame a seat can wear: the families and tiers of the qa-visual frame gallery
// (scripts/qa-visual.mjs), with the fifth Arena and passport seasons, the Black 26 campaign frame
// and the Passport miles frames of Seasons 7 and 8.
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i)
const ZONE = { a: 'g4', b: 'g4', c: 'g6', d: 'g8' } as const
const FRAME_KEYS: string[] = [
  ...['champion', 'runner_up', 'third_place', 'fourth_place', 'fifth_place', 'top_10', 'top_100', 'participant'].map((tier) => `v3_${tier}`),
  ...range(1, 5).flatMap((season) => ['champion', 'runner_up', 'third_place'].map((place) => `arena_${place}_s${season}_a1`)),
  ...range(1, 5).flatMap((season) => ['champion', 'runner_up', 'third_place', 'fourth_place', 'fifth_place', 'top_10'].map((tier) => `arena_season_s${season}_${tier}`)),
  ...range(1, 5).flatMap((season) => ['champion', 'runner_up', 'third_place', 'fourth_place', 'fifth_place', 'top_10', 'top_25', 'top_50', 'top_100', 'participant']
    .map((tier) => `passport_s${season}_${tier}`)),
  'preseason_champion',
  'weekend_champion',
  ...range(1, 9).flatMap((edition) => ['champion', 'participant'].map((tier) => `weekend_${String(edition).padStart(3, '0')}_${tier}`)),
  ...[4, 5, 6].flatMap((season) => (['a', 'b', 'c', 'd'] as const).flatMap((letter) => ['champion', 'runner_up', ZONE[letter], 'participant', 'relegated']
    .filter((tier) => !(letter === 'd' && tier === 'relegated'))
    .map((tier) => `series_s${season}_${letter}_${tier}`))),
  MULTIPLAYER_BLACK_2026_FRAME_KEY,
  ...PATRON_SEASON_FRAME_SETS.flatMap((set) => set.frames.map((frame) => frame.key)),
  ...[7, 8].flatMap((season) => ['bronze', 'silver', 'gold'].map((metal) => `pass_s${season}_${metal}`)),
]
// A member or Patrono frame is worn only by a member; a medal frame also by a free player.
const SEATS: [string, SeatState][] = [
  [MULTIPLAYER_MEMBER_FRAME_KEY, MEMBER],
  ...MULTIPLAYER_PATRON_FRAME_KEYS.map((key): [string, SeatState] => [key, MEMBER]),
  ...FRAME_KEYS.flatMap((key) => [MEMBER, FREE, FREE_DRAFTING].map((state): [string, SeatState] => [key, state])),
]
const ECLIPSE = MULTIPLAYER_PATRON_FRAME_KEYS.find((key) => multiplayerFrameClass(key).includes('eclipse'))
const label = (key: string, state: SeatState) => `${key} ${state.member ? 'member' : 'free'} ${state.status}`

describe('room seat: the name stops before the seal', () => {
  it('covers every frame family, at the widths of the QA and on both sides of every breakpoint', () => {
    expect(WIDTHS).toEqual(expect.arrayContaining([360, 390, 700, 701, 1440]))
    const family = (key: string) => multiplayerFrameClass(key).split(' ').find((name) => name !== 'is-art-frame')
    expect(new Set(FRAME_KEYS.map(family))).toEqual(new Set([
      'is-champion-frame', 'is-runner-up-frame', 'is-third-place-frame', 'is-fourth-place-frame', 'is-fifth-place-frame', 'is-top-10-frame', 'is-top-100-frame',
      'is-participant-frame', 'is-arena-placement-frame', 'is-arena-season-frame', 'is-passport-season-frame', 'is-preseason-champion-frame',
      'is-weekend-champion-frame', 'is-weekend-edition-frame', 'is-series-frame', 'is-black-2026-frame', 'is-patron-season-frame',
    ]))
    expect(SEATS).toHaveLength(1 + 6 + FRAME_KEYS.length * 3)
  })

  it('keeps 4px between the name and the seal of every framed seat, and the plaque under it, at every width, in every room state', () => {
    const failures: string[] = []
    for (const room of ROOMS) for (const [key, state] of SEATS) {
      for (const side of seatSides(key, state, { room })) {
        const where = `${label(key, state)} ${room} @${side.width}`
        // The seal sits 7px in from the padding edge and is 24px wide. The round corners of Eclipse take
        // it 3px further out. A plaque wider than the seal (FDS BLACK, BLACK) reaches further in.
        if (side.reach !== (key === ECLIPSE ? 28 : 31)) failures.push(`${where}: the seal reaches ${side.reach}px`)
        const stop = Math.max(side.reach, side.plaqueReach)
        if (side.padding + side.name < stop + 4) failures.push(`${where}: ${side.padding} + ${side.name} < ${+stop.toFixed(2)} + 4`)
        // No margin where the padding alone already clears the seal (Prisma keeps 40px and Eclipse 32px).
        if (side.padding >= stop + 4 && side.name !== 0) failures.push(`${where}: margin ${side.name} beside a ${side.padding}px padding`)
      }
    }
    expect(failures).toEqual([])
  })

  it('sizes every seat plaque as Chromium and WebKit draw it, in every UI language', () => {
    // The border box of each plaque in a room seat, measured in both engines (the same to 1/64px) with
    // the UI in pt, en and es. Only FDS BLACK and BLACK are wider than the 24px seal.
    const MEASURED: [string, Record<string, number>][] = [
      ['weekend_009_champion', { 'pt-BR': 28.47, en: 28.47, es: 28.47 }],
      [MULTIPLAYER_BLACK_2026_FRAME_KEY, { 'pt-BR': 31.67, en: 31.67, es: 31.67 }],
      ['series_s5_a_champion', { 'pt-BR': 18.41, en: 18.94, es: 18.41 }],
      ['series_s6_a_champion', { 'pt-BR': 18.41, en: 18.94, es: 18.41 }],
      ['arena_season_s5_champion', { 'pt-BR': 18.56, en: 18.56, es: 18.56 }],
    ]
    try {
      for (const [key, widths] of MEASURED) {
        for (const [lang, measured] of Object.entries(widths)) {
          document.documentElement.lang = lang
          const { icon } = roomSeat(key, MEMBER)
          for (const width of [360, 1440]) expect(plaqueWidths(icon!, SHEETS)(width), `${key} ${lang} @${width}`).toBeCloseTo(measured, 1)
        }
      }
    } finally {
      document.documentElement.removeAttribute('lang')
    }
    // Every frame that hangs a plaque under the seat seal is measured above.
    expect(new Set(MEASURED.map(([key]) => multiplayerFrameClass(key).split(' ').find((name) => SEAT_PLAQUE_FRAMES.has(name))))).toEqual(SEAT_PLAQUE_FRAMES)
  })

  it('gives the badge row its width back below the seal, and keeps the margin under a plaque', () => {
    const failures: string[] = []
    const plaques = new Set<string>()
    for (const [key, state] of SEATS) {
      for (const side of seatSides(key, state)) {
        const where = `${label(key, state)} @${side.width}`
        if (side.plaque) plaques.add(key)
        // The name of a Patrono seat has a plate, and the badge row ends inside it.
        if (isMultiplayerPatronFrameKey(key)) {
          if (side.badges !== 0) failures.push(`${where}: the badge row runs ${-side.badges}px past the plate`)
          continue
        }
        // Below the seal the badge row ends where it ended before the name took a margin: at the padding.
        if (!side.plaque && side.name + side.badges !== 0) failures.push(`${where}: the badge row keeps ${side.name + side.badges}px`)
        // A plaque hangs beside the second line: the badge row stays as far from it as the name.
        if (side.plaque && side.badges !== 0) failures.push(`${where}: the badge row takes ${-side.badges}px back under the plaque`)
      }
    }
    expect(failures).toEqual([])
    // The Season 5 and Season 6 division frames hang the T5 and the T6 plaque.
    expect([...plaques]).toEqual(expect.arrayContaining(FRAME_KEYS.filter((key) => /^series_s[56]_/.test(key))))
  })

  it('leaves a seat without a frame as it was', () => {
    for (const state of [MEMBER, FREE, FREE_DRAFTING]) {
      for (const side of seatSides(null, state)) {
        expect(side.name, `${state.status} @${side.width}`).toBe(0)
        expect(side.badges, `${state.status} @${side.width}`).toBe(0)
      }
    }
  })

  it('lets a frame that sets a larger name margin of its own keep it, though GameEditorial.css loads later', () => {
    // A plaque wider than the seal needs more room (Black 26: 9px, 17px up to 700px). Its rule in
    // index.css is as specific as `.room-edition .player-seat.has-equipped-frame .seat-player-name`
    // would be; the generic rule sits in :where(), so the frame's own margin still wins.
    const own = parseRules(`
      .player-seat.is-black-2026-frame .player-seat-frame-icon::after{content:"BLACK";position:absolute;top:100%}
      .room-edition .player-seat.is-black-2026-frame .seat-player-name{margin-right:9px}
      @media(max-width:700px){.room-edition .player-seat.is-black-2026-frame .seat-player-name{margin-right:17px}}`)
    const generic = EDITORIAL.filter((rule) => selectorsOf(rule.selector).some((selector) => selector.endsWith(' .seat-player-name'))
      && declarations(rule.body).some(({ property }) => property === 'margin-right'))
    expect(generic).toHaveLength(2)
    for (const rule of generic) {
      expect(compareSpecificity(specificity(rule.selector), specificity('.room-edition .player-seat.is-black-2026-frame .seat-player-name'))).toBeLessThan(0)
    }
    // The frame class on a medal frame seat, with the frame's rules after the rest of index.css.
    for (const side of seatSides('v3_participant', MEMBER, { sheets: [[...INDEX, ...own], EDITORIAL], extraClass: 'is-black-2026-frame' })) {
      expect(side.name, `@${side.width}`).toBe(side.width <= 700 ? 17 : 9)
      expect(side.padding + side.name, `@${side.width}`).toBe(side.width <= 700 ? 22 + 17 : 30 + 9)
      expect(side.plaque, `@${side.width}`).toBe(true)
      expect(side.badges, `@${side.width}`).toBe(0)
    }
  })

  it('keeps the margin on the badge row of every frame that hangs a plaque under the seat seal', () => {
    expect([...SEAT_PLAQUE_FRAMES]).toContain('is-series-s5-frame')
    expect([...SEAT_PLAQUE_FRAMES]).toContain('is-series-s6-frame')
    // The frames the badge row rule leaves out, at each width.
    const reclaims = EDITORIAL.filter((rule) => selectorsOf(rule.selector).some((selector) => selector.endsWith(' .seat-badge-row'))
      && declarations(rule.body).some(({ property, value }) => property === 'margin-right' && value.startsWith('-')))
    expect(reclaims.map((rule) => rule.media?.replace(/\s+/g, '') ?? null)).toEqual([null, '@media(max-width:700px)'])
    for (const rule of reclaims) {
      const excluded = /:not\(([^)]*)\)/.exec(rule.selector)![1].split(',').map((name) => name.trim().replace(/^\./, ''))
      for (const frame of SEAT_PLAQUE_FRAMES) expect(excluded, rule.media ?? 'wide').toContain(frame)
    }
  })
})

// The displayed medal of a Patrono seat (.player-frame-medal-seal) used to sit in the bottom right corner,
// over the end of the status line: "RECONECTANDO..." lost up to 28px at 320px.
describe('room seat: the displayed medal stays off the status line', () => {
  const RING = 2
  const displayedMedal = (key: string, room: Room) => {
    const parts = roomSeat(key, MEMBER, undefined, room)
    parts.icon!.insertAdjacentHTML('afterend', '<span class="player-frame-medal-seal is-seat" role="img">🏆</span>')
    return { ...parts, medal: document.querySelector('.player-frame-medal-seal')! }
  }

  it('hangs under the frame icon, in the strip the name leaves free, at every width, in every room state', () => {
    const failures: string[] = []
    for (const room of ROOMS) for (const key of MULTIPLAYER_PATRON_FRAME_KEYS) {
      const { icon, medal } = displayedMedal(key, room)
      const lists = new Map([icon!, medal].map((element) => [element, new Map(['top', 'right', 'bottom', 'width', 'height']
        .map((property) => [property, declared(element, [property])]))]))
      const value = (element: Element, property: string, width: number) => winnerAt(lists.get(element)!.get(property)!, width)?.value ?? 'auto'
      for (const side of seatSides(key, MEMBER, { room })) {
        const where = `${key} ${room} @${side.width}`
        const [top, bottom] = [value(medal, 'top', side.width), value(medal, 'bottom', side.width)]
        if (top === 'auto' || bottom !== 'auto') { failures.push(`${where}: top ${top}, bottom ${bottom}`); continue }
        const iconEnd = px(value(icon!, 'top', side.width)) + px(value(icon!, 'height', side.width))
        if (px(top) < iconEnd + RING) failures.push(`${where}: starts at ${top}, over the icon that ends at ${iconEnd}px`)
        const reach = px(value(medal, 'right', side.width)) + px(value(medal, 'width', side.width)) + RING
        if (side.padding + side.name < reach) failures.push(`${where}: ${side.padding} + ${side.name} < ${reach}`)
      }
    }
    expect(failures).toEqual([])
  })

  // The badge does not wrap, so a name column narrower than PATRONO would let it reach the medal.
  it('gives the PATRONO badge the room it takes on a phone', () => {
    for (const key of MULTIPLAYER_PATRON_FRAME_KEYS) {
      const { seat } = displayedMedal(key, 'waiting')
      const display = declared(seat, ['display'])
      expect([320, 389, 390].map((width) => winnerAt(display, width)?.value), key).toEqual(['flex', 'flex', 'grid'])
    }
    const { seat } = displayedMedal('patron_aurora', 'waiting')
    expect(winnerAt(declared(seat, ['gap', 'column-gap']), 390)).toMatchObject({ property: 'column-gap', value: '5px' })
  })
})

// After the draft the seat list kept a box up to 700px (12px padding, 2px border), and up to 640px
// index.css takes 24px off the right of the room's panels (.multiplayer-screen > .paper-panel), so at
// 360px a seat was 124px wide against 150px in the waiting room. With the 13px margin before the seal
// the name had 35-43px there, and words that fit before broke without a hyphen (QA t_c7b4b1de:
// "Craque1/0" at 390px, "Footbal/l" at 360px). The seats now take the waiting room's width in every
// room state.
describe('room seat: a seat is as wide in the draft and in a room in play as in the waiting room', () => {
  const SIDE = {
    'margin-left': ['margin', 'margin-left', 'margin-inline', 'margin-inline-start'],
    'margin-right': ['margin', 'margin-right', 'margin-inline', 'margin-inline-end'],
    'border-left': ['border', 'border-width', 'border-left', 'border-left-width', 'border-inline', 'border-inline-width', 'border-inline-start', 'border-inline-start-width'],
    'border-right': ['border', 'border-width', 'border-right', 'border-right-width', 'border-inline', 'border-inline-width', 'border-inline-end', 'border-inline-end-width'],
    'padding-left': ['padding', 'padding-left', 'padding-inline', 'padding-inline-start'],
    'padding-right': ['padding', 'padding-right', 'padding-inline', 'padding-inline-end'],
  } as const
  type Side = keyof typeof SIDE

  // One side of a box from the declaration that wins it: a shorthand of 1-4 sides (top right bottom left),
  // an inline pair (start end) or a longhand. A border shorthand gives its width, or 0 when it has none.
  function sideOf(winner: Declared | null, side: Side): number {
    if (!winner) return 0
    const values = winner.value.split(' ')
    const left = side.endsWith('left')
    if (/^border(-(left|right|inline(-start|-end)?))?$/.test(winner.property)) {
      if (values.includes('none') || values.includes('hidden')) return 0
      const length = values.find((value) => value === '0' || /^\d+(\.\d+)?px$/.test(value))
      if (length === undefined) throw new Error(`no border width in ${winner.property}: ${winner.value} (${winner.selector})`)
      return px(length)
    }
    const value = ['margin', 'padding', 'border-width'].includes(winner.property)
      ? left ? values[3] ?? values[1] ?? values[0] : values[1] ?? values[0]
      : /-inline(-width)?$/.test(winner.property) ? left ? values[0] : values[1] ?? values[0] : values[0]
    return value === 'auto' ? 0 : px(value)
  }

  // The widest border box max-width allows in a container of a given width: none, px, % or
  // calc(100% - Npx).
  function maxWidthOf(winner: Declared | null, container: number): number {
    if (!winner || winner.value === 'none') return Infinity
    const percent = /^(\d+(?:\.\d+)?)%$/.exec(winner.value)
    if (percent) return container * Number(percent[1]) / 100
    const calc = /^calc\(100% - (\d+(?:\.\d+)?)px\)$/.exec(winner.value)
    if (calc) return container - Number(calc[1])
    return px(winner.value)
  }

  // The width of the seat grid in a screen whose content box is `screen` px wide: the blocks between the
  // screen and the grid (the panel and, in the waiting room, its layout), each as wide as its container
  // allows, less its borders and padding.
  function gridWidth(room: Room, width: number, screen: number) {
    roomSeat(null, FREE, undefined, room)
    const grid = document.querySelector('.player-grid')!
    const blocks: Element[] = []
    for (let node: Element | null = grid; node && !node.classList.contains('multiplayer-screen'); node = node.parentElement) blocks.unshift(node)
    let content = screen
    const boxes = blocks.map((block) => {
      const sides = Object.fromEntries((Object.keys(SIDE) as Side[]).map((side) => [side, sideOf(winnerAt(declared(block, SIDE[side]), width), side)])) as Record<Side, number>
      const widthValue = winnerAt(declared(block, ['width']), width)?.value
      if (widthValue !== undefined && widthValue !== '100%' && widthValue !== 'auto') throw new Error(`width ${widthValue} on ${block.className}`)
      const outer = Math.min(content - sides['margin-left'] - sides['margin-right'], maxWidthOf(winnerAt(declared(block, ['max-width']), width), content))
      content = outer - sides['border-left'] - sides['border-right'] - sides['padding-left'] - sides['padding-right']
      return { block: block.className, outer, ...sides }
    })
    return { width: content, boxes }
  }

  const PHONE_WIDTHS = WIDTHS.filter((width) => width <= 700)

  it('gives the seat grid of the draft and of a room in play the width it has in the waiting room, up to 700px', () => {
    expect(PHONE_WIDTHS).toEqual(expect.arrayContaining([360, 390, 640, 641, 700]))
    const failures: string[] = []
    for (const width of PHONE_WIDTHS) {
      // The screen's content box on a phone: 12px of app padding and 12px of screen padding on each
      // side (312px at 360px). Any width gives the same comparison.
      const screen = width - 48
      const waiting = gridWidth('waiting', width, screen)
      expect(waiting.width, `waiting @${width}`).toBe(screen)
      for (const room of ['draft', 'playing'] as const) {
        const grid = gridWidth(room, width, screen)
        const [panel] = grid.boxes
        if (grid.width !== waiting.width) failures.push(`${room} @${width}: the seat grid is ${grid.width}px, ${waiting.width}px in the waiting room (panel ${panel.outer}px, border ${panel['border-left']}+${panel['border-right']}, padding ${panel['padding-left']}+${panel['padding-right']})`)
      }
    }
    expect(failures).toEqual([])
  })

  it('keeps the box of the seat list of a room in play above 700px', () => {
    for (const width of WIDTHS.filter((w) => w > 700)) {
      for (const room of ['draft', 'playing'] as const) {
        const [panel] = gridWidth(room, width, 1000).boxes
        expect(panel.block, `${room} @${width}`).toContain('player-list-panel')
        expect(panel['border-left'] > 0 && panel['padding-left'] > 0 && panel['padding-right'] > 0, `${room} @${width}: ${JSON.stringify(panel)}`).toBe(true)
      }
    }
  })

  it('lets no rule of the room state reach a seat, so a seat is laid out alike in every room state', () => {
    // Rules that tell the room states apart: their state class, the waiting room's layout, or the
    // screen's direct children (the gutter of the room's panels).
    const roomRules = parsed(SHEETS).flatMap((rule) => rule.selectors.map((selector) => ({ selector, media: rule.media })))
      .filter(({ selector }) => /\.is-waiting|\.is-playing|\.room-waiting-|\.multiplayer-screen\s*>/.test(selector))
      .map(({ selector, media }) => ({ media, selector: selector.replace(/::?(before|after)$/, '') }))
    expect(roomRules.length).toBeGreaterThan(20)
    const reached = new Set<string>()
    for (const room of ROOMS) {
      for (const [key, state] of [...SEATS, [null, MEMBER] as [null, SeatState]]) {
        const { seat } = roomSeat(key, state, undefined, room)
        for (const element of [seat, ...seat.querySelectorAll('*')]) {
          for (const { selector, media } of roomRules) {
            if (!classesOfSubject(selector).every((name) => element.classList.contains(name))) continue
            if (element.matches(selector)) reached.add(`${selector}${media ? ` (${media})` : ''} on ${element.className.split(' ')[0]}`)
          }
        }
      }
    }
    expect([...reached]).toEqual([])
  })
})

// With the 13px margin, two of the QA's names (t_7130f0ae) had a word wider than the name column at
// 360px, and it was cut anywhere: "Fluminens/e Football", "Associaçã/o Atlética". The name now
// hyphenates as Portuguese ("Flumi-/nense", "Associ-/ação"), and only such long words do.
describe('room seat: a word wider than the name column breaks with a hyphen', () => {
  const NAMES = ['Fluminense Football Club RJ', 'Associação Atlética Ponte Preta']
  const HYPHENATION: Record<string, string> = {
    '-webkit-hyphens': 'auto',
    hyphens: 'auto',
    'hyphenate-limit-chars': '10 4 4',
    // Safari before 27.3 has no hyphenate-limit-chars and reads these two.
    '-webkit-hyphenate-limit-before': '4',
    '-webkit-hyphenate-limit-after': '4',
    // A word with no hyphenation point (32 "W") still breaks anywhere. break-word would size the name
    // to the whole word, and it would run past the seal.
    'overflow-wrap': 'anywhere',
  }
  const PROPERTIES = Object.keys(HYPHENATION)

  // The values these inherited properties take on an element at a width: from its own rules, or else
  // from the closest ancestor that sets them.
  function inherited(element: Element): (width: number) => Record<string, string | null> {
    const chain: Map<string, Declared[]>[] = []
    for (let node: Element | null = element; node; node = node.parentElement) {
      chain.push(new Map(PROPERTIES.map((property) => [property, declared(node!, [property])])))
    }
    return (width) => Object.fromEntries(PROPERTIES.map((property) => {
      for (const own of chain) {
        const winner = winnerAt(own.get(property)!, width)
        if (winner) return [property, winner.value]
      }
      return [property, null]
    }))
  }

  const ALL_SEATS: [string | null, SeatState][] = [...SEATS, ...[MEMBER, FREE, FREE_DRAFTING].map((state): [null, SeatState] => [null, state])]

  it.each(NAMES)('hyphenates "%s" as Portuguese in every seat, framed or not, at 360px and every other width', (name) => {
    const failures: string[] = []
    for (const [key, state] of ALL_SEATS) {
      const { copy } = roomSeat(key, state, name)
      const where = label(key ?? 'no frame', state)
      // Portuguese in every UI language: the name carries its own lang (Multiplayer.tsx).
      if (copy.textContent !== name || copy.closest('[lang]')?.getAttribute('lang') !== 'pt-BR') failures.push(`${where}: name or lang`)
      const values = inherited(copy)
      for (const width of WIDTHS) {
        const got = values(width)
        for (const property of PROPERTIES) {
          if (got[property] !== HYPHENATION[property]) failures.push(`${where} @${width}: ${property} ${got[property]}`)
        }
      }
    }
    expect(WIDTHS).toContain(360)
    expect(failures).toEqual([])
  })

  it('lets only the words the QA saw cut at 360px break, and keeps the shorter ones whole', () => {
    const { copy } = roomSeat('arena_season_s4_champion', MEMBER, NAMES[0])
    const limits = inherited(copy)(360)
    const [shortest, before, after] = limits['hyphenate-limit-chars']!.split(' ').map(Number)
    const words = [...NAMES, 'Craque10'].flatMap((name) => name.split(' '))
    expect(words.filter((word) => [...word].length >= Math.max(shortest, before + after))).toEqual(['Fluminense', 'Associação'])
    // Safari before 27.3 keeps 4 letters on each side of the hyphen: no word under 8 letters breaks there
    // either.
    const safariShortest = Number(limits['-webkit-hyphenate-limit-before']) + Number(limits['-webkit-hyphenate-limit-after'])
    expect(words.filter((word) => [...word].length < safariShortest)).toEqual(['Club', 'RJ', 'Ponte', 'Preta'])
  })
})
