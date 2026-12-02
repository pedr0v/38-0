// The Home draws the title of the Daily card in Anton, which the site serves in two files: the
// document preloads anton-latin, and the browser asks for anton-latin-ext only when it draws a
// letter of its range (the "Ř" of Oldřich Nejedlý). Until that file lands the letter comes out in
// the fallback font, which is wider, and the title can take one line more.
//
// So the build writes into the document a script that preloads the second file on the days whose
// title needs it, and nothing on the other days. Which days those are is read from the font
// stylesheet itself, the way the browser reads it.

/** One `@font-face` rule: its family, its file and the code points it is declared for. */
export type FontFaceRule = {
  family: string
  src: string
  /** Inclusive code point intervals; null when the rule has no `unicode-range` (every code point). */
  ranges: readonly (readonly [number, number])[] | null
}

/** A `unicode-range` value as code point intervals: `U+26`, `U+0-7F`, `U+4??`. */
export function parseUnicodeRange(value: string): [number, number][] {
  return value.split(',').map((part) => {
    const token = part.trim()
    const single = /^U\+([0-9A-F]{1,6})$/i.exec(token)
    if (single) return [parseInt(single[1], 16), parseInt(single[1], 16)]
    const interval = /^U\+([0-9A-F]{1,6})-([0-9A-F]{1,6})$/i.exec(token)
    if (interval) return [parseInt(interval[1], 16), parseInt(interval[2], 16)]
    const wildcard = /^U\+([0-9A-F]{0,5}\?{1,6})$/i.exec(token)
    if (wildcard && wildcard[1].length <= 6) {
      return [parseInt(wildcard[1].replaceAll('?', '0'), 16), parseInt(wildcard[1].replaceAll('?', 'F'), 16)]
    }
    throw new Error(`unicode-range: cannot read "${token}"`)
  })
}

/** The `@font-face` rules of a stylesheet, in the order it declares them. */
export function parseFontFaces(css: string): FontFaceRule[] {
  return Array.from(css.matchAll(/@font-face\s*\{([^}]*)\}/g), ([, body]) => {
    const descriptor = (name: string) => new RegExp(`(?:^|;)\\s*${name}\\s*:\\s*([^;]+)`, 'i').exec(body)?.[1].trim()
    const family = descriptor('font-family')?.replace(/^(['"])(.*)\1$/, '$2')
    const src = /url\(\s*(['"]?)([^'")]+)\1\s*\)/.exec(descriptor('src') ?? '')?.[2]
    if (!family || !src) throw new Error(`@font-face: no family or no file in "${body.trim()}"`)
    const range = descriptor('unicode-range')
    return { family, src, ranges: range ? parseUnicodeRange(range) : null }
  })
}

/**
 * The file the browser asks for to draw one code point in a family: the one of the last declared
 * rule that has the code point (CSS Fonts 4, 4.5: rules of one family are checked in the reverse of
 * the order they were defined). Null when no rule of the family has it: the fallback font draws it.
 */
export function fontFileFor(faces: readonly FontFaceRule[], family: string, codePoint: number): string | null {
  for (let index = faces.length - 1; index >= 0; index--) {
    const face = faces[index]
    if (face.family !== family) continue
    if (!face.ranges || face.ranges.some(([from, to]) => codePoint >= from && codePoint <= to)) return face.src
  }
  return null
}

export const DAILY_TITLE_FONT_FAMILY = 'Anton'
/** The Anton file the document does not preload: the one a title may need on top of anton-latin. */
export const DAILY_TITLE_LATE_FONT = '/fonts/anton-latin-ext.woff2'

/**
 * The font files the browser asks for to draw a Daily title with these names. The Home draws the
 * title in capitals (`.daily-comp`: `text-transform: uppercase`), so the capitals are what counts:
 * "ÿ" is in anton-latin, the "Ÿ" it is drawn as is not.
 */
export function dailyTitleFontFiles(faces: readonly FontFaceRule[], names: readonly string[]): Set<string> {
  const files = new Set<string>()
  for (const name of names) {
    for (const character of name.toUpperCase()) {
      const file = fontFileFor(faces, DAILY_TITLE_FONT_FAMILY, character.codePointAt(0)!)
      if (file) files.add(file)
    }
  }
  return files
}

/** A day of the main slot: its two names and the instants between which it is the Daily of the day. */
export type DailyTitleDay = { opensAt: number; closesAt: number; names: readonly string[] }

/** When, in the days the build knows, the Home shows a title that needs the late font file. */
export function dailyTitleLateFontWindows(faces: readonly FontFaceRule[], days: readonly DailyTitleDay[]): [number, number][] {
  return days
    .filter((day) => dailyTitleFontFiles(faces, day.names).has(DAILY_TITLE_LATE_FONT))
    .map((day) => [day.opensAt, day.closesAt])
}

/** Written like the font preloads of index.html, which this one joins. */
export const DAILY_TITLE_LATE_FONT_LINK = `<link rel="preload" href="${DAILY_TITLE_LATE_FONT}" as="font" type="font/woff2" crossorigin />`

/**
 * The script of the document: inside one of the windows, and only where the Home is the first
 * screen, it adds the preload. It runs while the head is parsed, long before the app mounts and
 * draws the title. Nothing at all when no day of the build needs the file.
 */
export function dailyTitleFontPreloadScript(windows: readonly (readonly [number, number])[]): string {
  if (!windows.length) return ''
  return '<script>(function(){'
    + "var p=location.pathname.replace(/\\/+$/,''),n=Date.now(),"
    + `w=${JSON.stringify(windows)},i=0;`
    + "if(p&&p!='/index.html')return;"
    + 'for(;i<w.length;i++)if(n>=w[i][0]&&n<w[i][1]){'
    + `document.head.insertAdjacentHTML('beforeend','${DAILY_TITLE_LATE_FONT_LINK}');`
    + 'break}'
    + '})()</script>'
}

/** Where index.html wants the script: after its own font preloads, before the first stylesheet. */
export const DAILY_TITLE_FONT_PRELOAD_MARKER = '<!-- daily-duel-font-preload: vite.daily-duel-font.ts -->'

export function withDailyTitleFontPreload(html: string, windows: readonly (readonly [number, number])[]): string {
  if (!html.includes(DAILY_TITLE_FONT_PRELOAD_MARKER)) {
    throw new Error(`index.html has no "${DAILY_TITLE_FONT_PRELOAD_MARKER}" marker: the Daily title font preload has nowhere to go`)
  }
  return html.replace(DAILY_TITLE_FONT_PRELOAD_MARKER, () => dailyTitleFontPreloadScript(windows))
}
