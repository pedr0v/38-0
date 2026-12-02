import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { JSDOM } from 'jsdom'
import { describe, expect, it } from 'vitest'
import type { Plugin } from 'vite'
import { scheduledDailyDuelNames } from '../src/dailyDuelNames'
import {
  buildDailyDuelNamesTable,
  dailyDuelMainDays,
  dailyDuelNamesTableWindow,
} from '../src/dailyDuelNamesTableBuild'
import { DAILY_DUEL_CUTOVER_DAY_INDEX, dailyDuelDayIndexForDate } from '../src/data/dailyDuels'
import { challengeDayIndex, dailyChallengeFor } from '../src/engine/daily'
import {
  DAILY_TITLE_FONT_FAMILY,
  DAILY_TITLE_FONT_PRELOAD_MARKER,
  DAILY_TITLE_LATE_FONT,
  DAILY_TITLE_LATE_FONT_LINK,
  dailyTitleFontFiles,
  dailyTitleFontPreloadScript,
  dailyTitleLateFontWindows,
  fontFileFor,
  parseFontFaces,
  parseUnicodeRange,
  withDailyTitleFontPreload,
} from '../vite.daily-duel-font'
import { dailyDuelNamesTable } from '../vite.daily-duel-names'

const ROOT = resolve(__dirname, '..')
const HOUR = 3_600_000
// A build made on 2026-11-18, mid-afternoon in Brasília.
const BUILD_NOW = Date.UTC(2026, 10, 18, 18, 30, 0)
const ANTON_LATIN = '/fonts/anton-latin.woff2'
const INDEX_HTML = readFileSync(resolve(ROOT, 'index.html'), 'utf8')
const FACES = parseFontFaces(readFileSync(resolve(ROOT, 'public/fonts/38zero-fonts.css'), 'utf8'))

const needsLateFont = (...names: string[]) => dailyTitleFontFiles(FACES, names).has(DAILY_TITLE_LATE_FONT)

describe('daily title font: what the stylesheet says', () => {
  it('reads every form of a unicode-range', () => {
    expect(parseUnicodeRange('U+0000-00FF, U+0131,U+0152-0153 , u+2c60-2c7f')).toEqual([
      [0x0000, 0x00ff], [0x0131, 0x0131], [0x0152, 0x0153], [0x2c60, 0x2c7f],
    ])
    expect(parseUnicodeRange('U+4??, U+1F1E6-1F1FF')).toEqual([[0x400, 0x4ff], [0x1f1e6, 0x1f1ff]])
    expect(() => parseUnicodeRange('U+00FF, latin')).toThrow('cannot read "latin"')
  })

  it('finds the two Anton files of the site, with the ranges the stylesheet declares', () => {
    const anton = FACES.filter((face) => face.family === DAILY_TITLE_FONT_FAMILY)
    // Declared in this order: the browser checks the last one first.
    expect(anton.map((face) => face.src)).toEqual([ANTON_LATIN, DAILY_TITLE_LATE_FONT])
    for (const face of anton) expect(existsSync(resolve(ROOT, `public${face.src}`)), face.src).toBe(true)
    // The two ends of what each one declares.
    expect(anton[0].ranges?.[0]).toEqual([0x0000, 0x00ff])
    expect(anton[0].ranges?.at(-1)).toEqual([0xfffd, 0xfffd])
    expect(anton[1].ranges?.[0]).toEqual([0x0100, 0x02ba])
    expect(anton[1].ranges?.at(-1)).toEqual([0xa720, 0xa7ff])
    // index.html preloads the first on every load; the second is the one a title may bring.
    expect(INDEX_HTML).toContain(`<link rel="preload" href="${ANTON_LATIN}" as="font"`)
    expect(INDEX_HTML).not.toContain(DAILY_TITLE_LATE_FONT)
    // A stylesheet without ranges: one file draws everything.
    expect(fontFileFor(parseFontFaces("@font-face { font-family: Solo; src: url(/solo.woff2) format('woff2'); }"), 'Solo', 0x158)).toBe('/solo.woff2')
  })

  it('gives each code point the file the browser asks for', () => {
    const file = (character: string) => fontFileFor(FACES, DAILY_TITLE_FONT_FAMILY, character.codePointAt(0)!)
    expect(file('A')).toBe(ANTON_LATIN)
    expect(file('Ý')).toBe(ANTON_LATIN)
    expect(file('×')).toBe(ANTON_LATIN)
    expect(file('ÿ')).toBe(ANTON_LATIN) // U+00FF, the last code point of the first block
    expect(file('Ā')).toBe(DAILY_TITLE_LATE_FONT) // U+0100, the first one outside it
    expect(file('Ř')).toBe(DAILY_TITLE_LATE_FONT)
    expect(file('\u02bb')).toBe(ANTON_LATIN) // the ʻokina: anton-latin lists it, and the second file skips it
    // Both files declare "Œ" (U+0152), the dotless "ı" (U+0131) and the combining diaeresis: the
    // last rule declared is checked first, so Chrome asks for the second file (measured).
    expect(file('Œ')).toBe(DAILY_TITLE_LATE_FONT)
    expect(file('ı')).toBe(DAILY_TITLE_LATE_FONT)
    expect(file('\u0308')).toBe(DAILY_TITLE_LATE_FONT)
    // No Anton file has a flag or a Cyrillic letter: the fallback draws it, and no file is asked for.
    expect(file('🇧🇷')).toBeNull()
    expect(file('Я')).toBeNull()
    expect(fontFileFor(FACES, 'Another Family', 0x41)).toBeNull()
  })
})

describe('daily title font: which names need the second file', () => {
  it('needs it for Oldřich Nejedlý, and not for a name of ASCII or Latin-1 letters', () => {
    expect(needsLateFont('Oldřich Nejedlý')).toBe(true)
    expect(needsLateFont('Giuseppe Meazza', 'Oldřich Nejedlý')).toBe(true)
    expect(needsLateFont('Mirsad Fazlagić')).toBe(true)

    expect(needsLateFont('Giuseppe Meazza')).toBe(false)
    expect(needsLateFont('Nemanja Vidic', 'Steven Gerrard')).toBe(false)
    // Latin-1: accents, ø, ß.
    expect(needsLateFont('Julián Álvarez', 'Vítor Baía', 'Alexander Sørloth', 'Lucas Paquetá', 'Leão', 'Pak Doo-ik')).toBe(false)
    expect(needsLateFont('Jürgen Klinsmann', 'Thomas Häßler')).toBe(false)
    expect([...dailyTitleFontFiles(FACES, ['Giuseppe Meazza'])]).toEqual([ANTON_LATIN])
    expect([...dailyTitleFontFiles(FACES, ['Oldřich Nejedlý'])].sort()).toEqual([DAILY_TITLE_LATE_FONT, ANTON_LATIN])
  })

  it('looks at the capitals the title is drawn in', () => {
    // The Home title is `.daily-comp`, drawn in capitals.
    const dailyComp = /\.daily-comp \{([^}]*)\}/.exec(readFileSync(resolve(ROOT, 'src/index.css'), 'utf8'))?.[1] ?? ''
    expect(dailyComp).toContain("font-family: 'Anton', sans-serif")
    expect(dailyComp).toContain('text-transform: uppercase')
    const homeCss = readFileSync(resolve(ROOT, 'src/screens/Home.css'), 'utf8')
    for (const [, rule] of homeCss.matchAll(/\.daily-comp[^{]*\{([^}]*)\}/g)) {
      expect(rule).not.toContain('text-transform')
      expect(rule).not.toContain('font-family')
    }

    // "ÿ" is the last letter of anton-latin; the "Ÿ" it is drawn as (U+0178) is in the second file.
    expect(needsLateFont('Loÿs')).toBe(true)
    // And "ſ" (U+017F) and "ı" are in the second file, but they are drawn as a plain "S" and "I".
    expect(needsLateFont('Meſſi')).toBe(false)
    expect(needsLateFont('Arda Kıvanç')).toBe(false)
    // A letter of both files goes to the second one.
    expect(needsLateFont('Bœuf')).toBe(true)
  })

  it('does not ask for the file for a letter no Anton file has', () => {
    // A scheduled duel has a flag at the outer end of each name.
    expect(needsLateFont('🇧🇷 Pelé', 'Diego Maradona 🇦🇷')).toBe(false)
    expect(needsLateFont('Лев Яшин')).toBe(false)
    expect(needsLateFont('🇨🇿 Oldřich Nejedlý')).toBe(true)
  })
})

describe('daily title font: the days of a build', () => {
  it('lists the main duel of each day with the instants it opens and closes', async () => {
    const { from, days } = dailyDuelNamesTableWindow(BUILD_NOW)
    const table = await buildDailyDuelNamesTable(from, days)
    const mainDays = dailyDuelMainDays(table)

    expect(mainDays.map((day) => day.dayIndex)).toEqual(Array.from({ length: days }, (_, offset) => from + offset))
    mainDays.forEach((day, offset) => {
      expect(day.names).toEqual(table.main[offset])
      // The engine's clock: the day is the Daily from its first millisecond to the last one.
      expect(challengeDayIndex(day.opensAt)).toBe(day.dayIndex)
      expect(challengeDayIndex(day.opensAt - 1)).toBe(day.dayIndex - 1)
      expect(challengeDayIndex(day.closesAt - 1)).toBe(day.dayIndex)
      expect(challengeDayIndex(day.closesAt)).toBe(day.dayIndex + 1)
    })
    expect(new Date(mainDays[0].opensAt).toISOString()).toBe('2026-11-17T03:00:00.000Z')
  })

  it('takes the names of a scheduled duel from its plan, and has no day without a duel', async () => {
    // 2026-10-02 to 2026-10-05 are scheduled duels: the table has no entry, the Home reads the plan.
    const scheduledFrom = dailyDuelDayIndexForDate('2026-10-02')
    const scheduled = dailyDuelMainDays(await buildDailyDuelNamesTable(scheduledFrom, 4))
    expect(scheduled).toHaveLength(4)
    for (const day of scheduled) {
      const names = scheduledDailyDuelNames(dailyChallengeFor('br', day.dayIndex))!
      expect(day.names).toEqual([names.A, names.B])
    }
    // Before the Duel cutover the title was the name of the competition.
    expect(dailyDuelMainDays(await buildDailyDuelNamesTable(DAILY_DUEL_CUTOVER_DAY_INDEX - 2, 2))).toEqual([])
    // A day the table left out (its pool failed) is left out.
    expect(dailyDuelMainDays({ from: challengeDayIndex(BUILD_NOW), main: [null, ['A', 'B']], extra: [null, null] }).map((day) => day.names)).toEqual([['A', 'B']])
  })

  it('needs the second file on 2026-12-08 and not on 2026-12-07', async () => {
    const { from, days } = dailyDuelNamesTableWindow(BUILD_NOW)
    const mainDays = dailyDuelMainDays(await buildDailyDuelNamesTable(from, days))
    const day = (date: string) => mainDays.find((entry) => entry.dayIndex === dailyDuelDayIndexForDate(date))!
    // The duels of the two days, as the squads have them today.
    expect(day('2026-12-08').names).toEqual(['Giuseppe Meazza', 'Oldřich Nejedlý'])
    expect(day('2026-12-07').names).toEqual(['Nemanja Vidic', 'Steven Gerrard'])

    const windows = dailyTitleLateFontWindows(FACES, mainDays)
    expect(windows).toContainEqual([day('2026-12-08').opensAt, day('2026-12-08').closesAt])
    expect(windows).not.toContainEqual([day('2026-12-07').opensAt, day('2026-12-07').closesAt])
    // Seen from the other side, without the stylesheet: the days whose capitals have a letter past
    // Latin-1. (Good enough for these names; the ranges above are what decides.)
    const pastLatin1 = mainDays.filter((entry) => /[\u0100-\uffff]/.test(entry.names.join(' × ').toUpperCase()))
    expect(windows).toEqual(pastLatin1.map((entry) => [entry.opensAt, entry.closesAt]))
    expect(windows.length).toBeLessThan(mainDays.length / 10)
  })
})

describe('daily title font: the document', () => {
  // The script the build wrote, run in a document of its own at one instant and one address.
  function latePreloads(html: string, at: string | number, path = '/'): Element[] {
    const script = Array.from(html.matchAll(/<script>[\s\S]*?<\/script>/g), ([tag]) => tag).filter((tag) => tag.includes(DAILY_TITLE_LATE_FONT))
    expect(script).toHaveLength(1)
    const nowMs = typeof at === 'number' ? at : Date.parse(at)
    const dom = new JSDOM(`<!doctype html><html><head><meta charset="UTF-8" />${script[0]}</head><body></body></html>`, {
      url: `https://38zero.com.br${path}`,
      runScripts: 'dangerously',
      beforeParse(window: { Date: DateConstructor }) {
        window.Date.now = () => nowMs
      },
    })
    return Array.from(dom.window.document.head.querySelectorAll(`link[href="${DAILY_TITLE_LATE_FONT}"]`))
  }

  async function builtIndexHtml(now: number): Promise<string> {
    const made = dailyDuelNamesTable(() => now) as Plugin
    ;(made.configResolved as (config: { root: string }) => void)({ root: ROOT })
    const hook = made.transformIndexHtml as { order: string; handler: (html: string) => Promise<string> }
    expect(hook.order).toBe('pre')
    return hook.handler(INDEX_HTML)
  }

  it('has the marker after its font preloads and before its first stylesheet', () => {
    const marker = INDEX_HTML.indexOf(DAILY_TITLE_FONT_PRELOAD_MARKER)
    expect(marker).toBeGreaterThan(-1)
    expect(INDEX_HTML.indexOf(DAILY_TITLE_FONT_PRELOAD_MARKER, marker + 1)).toBe(-1)
    // A script waits for the stylesheets before it: the preload must not wait for any.
    expect(marker).toBeLessThan(INDEX_HTML.search(/<link[^>]*rel="stylesheet"/))
    expect(marker).toBeLessThan(INDEX_HTML.indexOf('<style'))
    expect(marker).toBeGreaterThan(INDEX_HTML.lastIndexOf('<link rel="preload"'))
    expect(marker).toBeLessThan(INDEX_HTML.indexOf('</head>'))
  })

  it('preloads the second file on 2026-12-08 and not on 2026-12-07', async () => {
    const html = await builtIndexHtml(BUILD_NOW)
    expect(html).not.toContain(DAILY_TITLE_FONT_PRELOAD_MARKER)
    // The script took the place of the marker, and nothing else of the document changed.
    const [before, after] = INDEX_HTML.split(DAILY_TITLE_FONT_PRELOAD_MARKER)
    expect(html.startsWith(before)).toBe(true)
    expect(html.endsWith(after)).toBe(true)
    expect(html.slice(before.length, html.length - after.length)).toMatch(/^<script>.*<\/script>$/)

    // 2026-12-08, 15:00 in Brasília: Giuseppe Meazza × Oldřich Nejedlý.
    const links = latePreloads(html, '2026-12-08T15:00:00-03:00')
    expect(links).toHaveLength(1)
    expect(links[0].outerHTML).toBe(`<link rel="preload" href="${DAILY_TITLE_LATE_FONT}" as="font" type="font/woff2" crossorigin="">`)
    // The same tag as the font preloads of the document.
    expect(DAILY_TITLE_LATE_FONT_LINK).toBe(
      `<link rel="preload" href="${ANTON_LATIN}" as="font" type="font/woff2" crossorigin />`.replace(ANTON_LATIN, DAILY_TITLE_LATE_FONT),
    )
    expect(INDEX_HTML).toContain(`<link rel="preload" href="${ANTON_LATIN}" as="font" type="font/woff2" crossorigin />`)

    // 2026-12-07, the same hour: Nemanja Vidic × Steven Gerrard.
    expect(latePreloads(html, '2026-12-07T15:00:00-03:00')).toHaveLength(0)
    // The day runs from 03:00 UTC to 03:00 UTC, like the Daily.
    expect(latePreloads(html, '2026-12-08T02:59:59.999Z')).toHaveLength(0)
    expect(latePreloads(html, '2026-12-08T03:00:00.000Z')).toHaveLength(1)
    expect(latePreloads(html, '2026-12-09T02:59:59.999Z')).toHaveLength(1)
    expect(latePreloads(html, '2026-12-09T03:00:00.000Z')).toHaveLength(0)
    // Every other day of the build: only the days whose title needs the file.
    const { from, days } = dailyDuelNamesTableWindow(BUILD_NOW)
    for (const day of dailyDuelMainDays(await buildDailyDuelNamesTable(from, days))) {
      expect(latePreloads(html, day.opensAt + 12 * HOUR), `day ${day.dayIndex}: ${day.names.join(' × ')}`)
        .toHaveLength(needsLateFont(...day.names) ? 1 : 0)
    }
    // Past the days the build knows: nothing.
    expect(latePreloads(html, BUILD_NOW + 90 * 24 * HOUR)).toHaveLength(0)
  })

  it('preloads only where the Home is the first screen', async () => {
    const html = await builtIndexHtml(BUILD_NOW)
    const at = '2026-12-08T15:00:00-03:00'
    expect(latePreloads(html, at, '/')).toHaveLength(1)
    expect(latePreloads(html, at, '/?play=worldcup')).toHaveLength(1)
    expect(latePreloads(html, at, '/index.html')).toHaveLength(1)
    for (const path of ['/ranking', '/multi', '/multi/ABCD', '/passaporte', '/d/abc123', '/assinatura/']) {
      expect(latePreloads(html, at, path), path).toHaveLength(0)
    }
  })

  it('writes nothing when no day of the build needs the file', () => {
    expect(dailyTitleFontPreloadScript([])).toBe('')
    expect(withDailyTitleFontPreload(INDEX_HTML, [])).toBe(INDEX_HTML.replace(DAILY_TITLE_FONT_PRELOAD_MARKER, ''))
    expect(withDailyTitleFontPreload(INDEX_HTML, [])).not.toContain(DAILY_TITLE_LATE_FONT)
    expect(dailyTitleLateFontWindows(FACES, [{ opensAt: 1, closesAt: 2, names: ['Nemanja Vidic', 'Steven Gerrard'] }])).toEqual([])
  })

  it('stops the build when the document has lost the marker', () => {
    expect(() => withDailyTitleFontPreload('<html><head></head></html>', [[1, 2]])).toThrow('daily-duel-font-preload')
  })
})
