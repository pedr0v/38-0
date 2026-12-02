// Palette of a Weekend League (Liga FDS) edition frame: the FDS #1 artwork in another hue.
//
// Every regular edition wears the art of FDS #1 (stadium floodlights for the champion, pitch lines
// for the participant) in its own hue. This script reads the FDS #1 rules from src/index.css and
// prints the same rules for another edition, with the hue of every colour (CSS and inline SVG)
// turned. Each colour keeps its saturation and its relative luminance (WCAG), so every text of the
// new frame reads against its background exactly as on FDS #1, whatever the hue: a green or an
// orange of the same HSL lightness as a blue is much brighter, and would wash out the night sky of
// the champion art and the text on it.
//
//   node scripts/weekend-edition-palette.mjs 005 170            the palette rules of FDS #5
//   node scripts/weekend-edition-palette.mjs 005 170 --seals    its seat seal rules
//   node scripts/weekend-edition-palette.mjs edition 0 --saturation=0.14
//                                  the default palette, for an edition without one of its own
//
// A new edition: pick a hue turn (FDS #1 is at 206 degrees), paste both outputs next to the other
// editions in src/index.css and add the edition to EDITION_HUE_TURNS in
// tests/weekend-edition-palette.test.tsx, which checks the stylesheet against this script.
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const linear = (value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)
export const luminance = ([r, g, b]) => 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b)

function toHsl([r, g, b]) {
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const lightness = (max + min) / 2
  if (max === min) return [0, 0, lightness]
  const range = max - min
  const hue = max === r ? ((g - b) / range + 6) % 6 : max === g ? (b - r) / range + 2 : (r - g) / range + 4
  return [hue * 60, range / (1 - Math.abs(2 * lightness - 1)), lightness]
}

function toRgb(hue, saturation, lightness) {
  const chroma = (1 - Math.abs(2 * lightness - 1)) * saturation
  const second = chroma * (1 - Math.abs(((hue / 60) % 2) - 1))
  const base = lightness - chroma / 2
  const [r, g, b] = hue < 60 ? [chroma, second, 0] : hue < 120 ? [second, chroma, 0] : hue < 180 ? [0, chroma, second]
    : hue < 240 ? [0, second, chroma] : hue < 300 ? [second, 0, chroma] : [chroma, 0, second]
  return [r + base, g + base, b + base]
}

export const hexToRgb = (hex) => [0, 2, 4].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255)

const gamma = (value) => (value <= 0.0031308 ? value * 12.92 : 1.055 * value ** (1 / 2.4) - 0.055)

// Turns the hue of rrggbb (or rrggbbaa: the alpha stays) in HSL and scales its saturation. Then it
// gives the colour back the relative luminance it had, in linear light: a colour that came out
// brighter is dimmed (mixed with black), one that came out darker is mixed with white.
export function turnHex(hex, degrees, saturation = 1) {
  const rgb = hexToRgb(hex)
  const [hue, sat, lightness] = toHsl(rgb)
  const target = luminance(rgb)
  const turned = toRgb((((hue + degrees) % 360) + 360) % 360, sat * saturation, lightness).map(linear)
  const now = 0.2126 * turned[0] + 0.7152 * turned[1] + 0.0722 * turned[2]
  const white = now < target ? (target - now) / (1 - now) : 0
  const black = now > target ? target / now : 1
  return turned.map((value) => Math.round(gamma((value * (1 - white) + white) * black) * 255).toString(16).padStart(2, '0')).join('') + hex.slice(6)
}

// A colour is #rrggbb or #rrggbbaa in the CSS, and %23rrggbb inside the inline SVG. The SVG also
// holds url(#id) references (%23sky, %23light...), which are not six hex digits.
export const COLOUR = /(#|%23)([0-9a-f]{8}|[0-9a-f]{6})(?![0-9a-f])/gi
export function turnColours(css, degrees, saturation = 1) {
  return css.replace(COLOUR, (_, mark, hex) => mark + turnHex(hex.toLowerCase(), degrees, saturation))
}

const FIRST = '001'

function rule(css, selectorStart) {
  const from = css.indexOf(selectorStart)
  if (from < 0) throw new Error(`Rule not found: ${selectorStart}`)
  return css.slice(from, css.indexOf('}', from) + 1)
}

const forEdition = (rules, edition, degrees, saturation) => rules
  .map((block) => turnColours(block, degrees, saturation).replaceAll(`is-weekend-${FIRST}-`, `is-weekend-${edition}-`))
  .join('\n')

// The champion and the participant palette rules. `edition` is the three digits of the class
// (is-weekend-005-champion-frame), or "edition" for the default rules of every edition frame
// (is-weekend-edition-champion-frame).
export function weekendEditionPalette(css, edition, degrees, saturation = 1) {
  return forEdition(['champion', 'participant'].map((tier) => rule(css, `.is-weekend-${FIRST}-${tier}-frame,\n`)), edition, degrees, saturation)
}

// The seat seal rules (the champion's also paint the medal disc of a member's card).
export function weekendEditionSeals(css, edition, degrees, saturation = 1) {
  return forEdition([
    rule(css, `:where(.multiplayer-medal.is-weekend-${FIRST}-champion-frame.is-member-tuned) .multiplayer-medal-icon,`),
    rule(css, `.is-weekend-${FIRST}-participant-frame .player-seat-frame-icon{`),
  ], edition, degrees, saturation)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [edition, degrees] = process.argv.slice(2)
  const saturation = Number(process.argv.find((arg) => arg.startsWith('--saturation='))?.split('=')[1] ?? 1)
  if (!edition || degrees === undefined || !Number.isFinite(Number(degrees)) || !Number.isFinite(saturation)) {
    console.error('Usage: node scripts/weekend-edition-palette.mjs <edition, e.g. 005> <hue turn in degrees> [--seals] [--saturation=0..1]')
    process.exit(1)
  }
  const css = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../src/index.css'), 'utf8')
  console.log((process.argv.includes('--seals') ? weekendEditionSeals : weekendEditionPalette)(css, edition, Number(degrees), saturation))
}
