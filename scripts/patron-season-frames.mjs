// Palettes of the Patrono season frames, from src/data/patronSeasonFrames.json.
//
// Every season frame wears the same art (src/index.css, the block "Patrono season frames"): a cloth
// of its pattern kind (stripes, sash, hoops) inside a two-tone collar trim, with the season number
// on the seal. What changes from frame to frame is its palette: the --ps-* custom properties this
// script writes, one rule per frame, between the two GENERATED markers of index.css.
//
//   node scripts/patron-season-frames.mjs            prints the generated rules
//   node scripts/patron-season-frames.mjs --write    rewrites them in src/index.css
//   node scripts/patron-season-frames.mjs --check    exits 1 when a palette misses a contrast floor
//   node scripts/patron-season-frames.mjs --sql 8    prints the rows of season 8 for its migration
//
// A new season: add its set to the JSON, run --check, then --write, and add the --sql rows to the
// season's migration (docs/patron-season-frames.md lists every step). tests/patron-season-frames.test.tsx
// compares the stylesheet and the migrations with this script.
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
export const DATA_PATH = resolve(ROOT, 'src/data/patronSeasonFrames.json')
export const CSS_PATH = resolve(ROOT, 'src/index.css')

export const START = '/* GENERATED: Patrono season frame palettes (scripts/patron-season-frames.mjs). Do not edit by hand. */'
export const END = '/* END GENERATED: Patrono season frame palettes. */'

export const PATTERNS = ['stripes', 'sash', 'hoops']

// The custom property of each colour of the data, in the order the rule lists them.
export const COLOUR_PROPERTIES = [
  ['cloth', '--ps-cloth'],
  ['cloth2', '--ps-cloth-2'],
  ['piping', '--ps-piping'],
  ['trim', '--ps-trim'],
  ['trim2', '--ps-trim-2'],
  ['ink', '--ps-ink'],
  ['soft', '--ps-soft'],
  ['name', '--ps-name'],
  ['ok', '--ps-ok'],
  ['seal', '--ps-seal'],
  ['sealInk', '--ps-seal-ink'],
  ['inkLight', '--ps-ink-light'],
  ['inkDark', '--ps-ink-dark'],
]

// The papers of the free cards (index.css :root and the dark theme).
export const PAPER = { light: '#faf3e3', dark: '#221e15' }

export function readData(path = DATA_PATH) {
  return JSON.parse(readFileSync(path, 'utf8'))
}

export const frameKey = (season, slug) => `patron_s${season}_${slug}`
export const frameClass = (season, slug) => `is-patron-s${season}-${slug}-frame`

/** Every frame of every season, with its key and its place in the set. */
export function frames(data) {
  return data.seasons.flatMap((set) => set.frames.map((frame, index) => ({
    ...frame, season: set.season, position: index + 1, key: frameKey(set.season, frame.slug),
  })))
}

const hexToRgb = (hex) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255)
const linear = (value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)
export const luminance = (hex) => {
  const [r, g, b] = hexToRgb(hex).map(linear)
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
export const contrast = (a, b) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

// The pairs every palette must keep legible, with the WCAG floor of each: the text of a member's
// cloth on every colour of the cloth (the pattern runs under the name; only the sash draws the
// piping), the seat seal, and the label of a free card on the paper of both themes.
export const CONTRAST_PAIRS = [
  ['ink', 'cloth', 4.5], ['ink', 'cloth2', 4.5], ['ink', 'piping', 4.5, 'sash'],
  ['soft', 'cloth', 4.5], ['soft', 'cloth2', 4.5],
  ['name', 'cloth', 4.5], ['name', 'cloth2', 4.5],
  ['ok', 'cloth', 4.5], ['ok', 'cloth2', 4.5],
  ['sealInk', 'seal', 4.5],
  ['inkLight', PAPER.light, 4.5], ['inkDark', PAPER.dark, 4.5],
]

/** The pairs of a frame that miss their floor: [] when the palette is legible. */
export function contrastFailures(frame) {
  const colour = (name) => (name.startsWith('#') ? name : frame.colors[name])
  return CONTRAST_PAIRS
    .filter(([, , , pattern]) => !pattern || pattern === frame.pattern)
    .map(([text, back, floor]) => ({ text, back, floor, ratio: contrast(colour(text), colour(back)) }))
    .filter(({ ratio, floor }) => ratio < floor)
}

/** Data errors: unknown pattern, missing colour, bad key, duplicate slug or season. */
export function dataErrors(data) {
  const errors = []
  const seasons = new Set()
  for (const set of data.seasons) {
    if (!Number.isInteger(set.season) || set.season < 7) errors.push(`season ${set.season}: a set starts at season 7`)
    if (seasons.has(set.season)) errors.push(`season ${set.season} twice`)
    seasons.add(set.season)
    const slugs = new Set()
    for (const frame of set.frames) {
      const where = frameKey(set.season, frame.slug)
      if (!/^[a-z0-9]+$/.test(frame.slug)) errors.push(`${where}: the slug is lowercase letters and digits`)
      if (!/^patron_s[1-9][0-9]*_[a-z0-9]+$/.test(where) || where.length > 64) errors.push(`${where}: not a medal key`)
      if (slugs.has(frame.slug)) errors.push(`${where}: slug twice`)
      slugs.add(frame.slug)
      if (!PATTERNS.includes(frame.pattern)) errors.push(`${where}: unknown pattern ${frame.pattern}`)
      for (const [name] of COLOUR_PROPERTIES) {
        if (!/^#[0-9a-f]{6}$/.test(frame.colors?.[name] ?? '')) errors.push(`${where}: colour ${name} must be #rrggbb`)
      }
      for (const field of ['name', 'description']) {
        for (const lang of ['pt', 'en', 'es']) if (!frame[field]?.[lang]) errors.push(`${where}: ${field}.${lang} is missing`)
      }
      if (!frame.glyph) errors.push(`${where}: glyph is missing`)
    }
  }
  return errors
}

/** The palette rule of one frame. */
export function paletteRule(frame) {
  const name = frameClass(frame.season, frame.slug)
  const selectors = [
    `.${name}`,
    `.player-actions-profile-frame.has-equipped-frame.${name}`,
    `.multiplayer-medal.${name}`,
    `.multiplayer-medal.is-member-tuned.${name}`,
  ]
  const declarations = COLOUR_PROPERTIES.map(([field, property]) => `${property}:${frame.colors[field]}`).join(';')
  return `/* ${frame.key}: ${frame.name.pt} (${frame.pattern}) */\n${selectors.join(',\n')}{${declarations}}`
}

/** The whole generated region, markers included. */
export function generatedCss(data) {
  return [START, ...frames(data).map(paletteRule), END].join('\n')
}

/** The stylesheet with its generated region replaced. */
export function withGeneratedCss(css, data) {
  const from = css.indexOf(START)
  const to = css.indexOf(END)
  if (from < 0 || to < from) throw new Error('The GENERATED markers of the Patrono season frames are missing in src/index.css')
  return css.slice(0, from) + generatedCss(data) + css.slice(to + END.length)
}

const sqlText = (text) => `'${text.replaceAll("'", "''")}'`

/** The rows of one season for public.patron_season_frames (its migration inserts them). */
export function seasonSql(data, season) {
  const set = data.seasons.find((item) => item.season === season)
  if (!set) throw new Error(`No set for season ${season} in ${DATA_PATH}`)
  const rows = set.frames.map((frame, index) => `  (${sqlText(frameKey(season, frame.slug))}, ${season}, ${index + 1})`)
  return `insert into public.patron_season_frames (medal_key, season_number, position) values\n${rows.join(',\n')}\non conflict (medal_key) do nothing;`
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  const data = readData()
  const errors = dataErrors(data)
  if (errors.length) {
    console.error(errors.join('\n'))
    process.exit(1)
  }
  const failures = frames(data).flatMap((frame) => contrastFailures(frame)
    .map(({ text, back, floor, ratio }) => `${frame.key}: ${text} on ${back} is ${ratio.toFixed(2)}:1, under ${floor}:1`))
  if (args.includes('--check')) {
    if (failures.length) {
      console.error(failures.join('\n'))
      process.exit(1)
    }
    console.log(`${frames(data).length} frames, every palette legible.`)
  } else if (args.includes('--sql')) {
    const season = Number(args[args.indexOf('--sql') + 1])
    console.log(seasonSql(data, season))
  } else if (args.includes('--write')) {
    if (failures.length) {
      console.error(failures.join('\n'))
      process.exit(1)
    }
    writeFileSync(CSS_PATH, withGeneratedCss(readFileSync(CSS_PATH, 'utf8'), data))
    console.log(`Wrote the palettes of ${frames(data).length} frames into src/index.css.`)
  } else {
    console.log(generatedCss(data))
  }
}
