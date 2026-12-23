// @vitest-environment jsdom
//
// The two prints of the headline card (buildHeadlineCard in src/share.ts). Every player gets the
// standard print: 1080×1350 with the site bar at the bottom. A Patrono gets the same sheet at twice
// the pixels and without the bar. The standard print is pinned call for call: a free or Membro
// account must keep exactly the card it had before the Patrono print existed.
import { createHash } from 'node:crypto'
import { afterEach, describe, expect, it } from 'vitest'
import {
  buildHeadlineCard,
  cardFooterText,
  HEADLINE_CARD_HEIGHT,
  HEADLINE_CARD_WIDTH,
  PATRON_CARD_SCALE,
  type HeadlineCard,
  type HeadlineCardPrint,
} from '../src/share'
import { LANGS, setLang } from '../src/i18n'
import { headlineCardTextWidth, recordHeadlineCardCanvas, type HeadlineCardDraw } from './headline-card-canvas'

const W = HEADLINE_CARD_WIDTH
const H = HEADLINE_CARD_HEIGHT
const BAR_HEIGHT = 104
const MARGIN = 20
const LINEUP_HEADER = { pt: 'A ESCALAÇÃO', en: 'THE LINEUP', es: 'LA ALINEACIÓN' }

const xi = [
  ['Peter Shilton', 'Nottingham Forest 1979', 88], ['Glen Johnson', 'Portsmouth 2008', 79], ['Paul McGrath', 'Aston Villa 1993', 86],
  ['Bobby Moncur', 'Newcastle United 1969', 76], ['Graeme Le Saux', 'Blackburn Rovers 1994', 80], ['Steven Gerrard', 'Liverpool 2001', 84],
  ['Eberechi Eze', 'Crystal Palace 2025', 82], ['John Barnes', 'Liverpool 1990', 87], ['Leroy Sane', 'Manchester City 2018', 85],
  ['Jackie Milburn', 'Newcastle United 1955', 84], ['Thierry Henry', 'Arsenal 2000', 91],
].map(([name, meta, ovr]) => ({ name: name as string, meta: meta as string, ovr: ovr as number }))

// A title run with its short challenge link: the bar of the standard print prints the link.
const title: HeadlineCard = {
  brand: '38',
  stamp: '★ CAMPEÃO ★',
  headline: 'É CAMPEÃO!',
  tone: 'good',
  team: 'TEST XI',
  comp: 'Premier League',
  blurb: 'Levantou a taça e entrou pra história.',
  rec: '29-6-3',
  pts: '93',
  gd: '+61',
  resultIcon: '🏆',
  resultLabel: 'Campeão',
  note: 'Bateu Arsenal 2004 na final',
  highlight: { name: 'Thierry Henry', detail: '31 gols' },
  xi,
  linkId: 'x7k2m9p',
}

// A long season with its retrospective: the tallest card, whose lineup rows the sheet squeezes.
const retrospective: HeadlineCard = {
  ...title,
  stamp: 'EDIÇÃO EXTRA',
  headline: '2 DE 4 TAÇAS',
  comp: 'Temporada Brasileira',
  resultIcon: '2/4',
  resultLabel: 'Taças',
  note: undefined,
  linkId: undefined,
  dailyTag: undefined,
  seasonSummaries: [
    { key: 'league', name: 'Brasileirão', status: 'Campeão', trophy: true, w: 26, d: 8, l: 4, gf: 77, ga: 30 },
    { key: 'cup', name: 'Copa do Brasil', status: 'Semifinal', trophy: false, w: 6, d: 2, l: 2, gf: 15, ga: 9 },
    { key: 'continental', name: 'Libertadores', status: 'Campeão', trophy: true, w: 10, d: 1, l: 2, gf: 28, ga: 11 },
    { key: 'state', name: 'Estadual', status: 'Vice · Final', trophy: false, w: 6, d: 1, l: 1, gf: 14, ga: 6 },
  ] as HeadlineCard['seasonSummaries'],
  seasonTrophyLabel: '2/4 taças',
  seasonNote: 'Convocação da Copa: você treinou Brasil e voltou ao clube.',
}

interface Drawn {
  size: { width: number; height: number }
  draws: HeadlineCardDraw[]
  texts: string[]
}

async function draw(card: HeadlineCard, print?: HeadlineCardPrint, antonWidths?: Record<string, number>): Promise<Drawn> {
  const canvas = recordHeadlineCardCanvas({ draws: true, exportAfterMs: 0, fontWidths: true, antonWidths })
  try {
    await (print ? buildHeadlineCard(card, print) : buildHeadlineCard(card))
    return { size: canvas.sizes[0]!, draws: canvas.draws[0]!, texts: canvas.cards[0]! }
  } finally {
    canvas.restore()
  }
}

const digest = (draws: HeadlineCardDraw[]) => createHash('sha256').update(JSON.stringify(draws)).digest('hex')
const calls = (drawn: Drawn, method: string) => drawn.draws.filter((call) => call[0] === method)
const rects = (drawn: Drawn, method: 'fillRect' | 'strokeRect') => calls(drawn, method).map((call) => call[1] as number[])
const textIndex = (drawn: Drawn, text: string) => drawn.draws.findIndex((call) => call[0] === 'fillText' && call[1][0] === text)

// The lineup: where its last row ends (the rule under the row) and the step between two rows.
function lineup(drawn: Drawn, header: string) {
  const rules = drawn.draws.slice(textIndex(drawn, header)).filter((call) => call[0] === 'fillRect' && call[1][3] === 1).map((call) => call[1][1] as number)
  const rows = [...new Set(rules)]
  return { rows: rows.length, step: rows[1]! - rows[0]!, bottom: Math.max(...rules) + 2 }
}

afterEach(() => setLang('pt'))

describe('standard print of the headline card', () => {
  // The digest of the title run is of the card as it was drawn before the Patrono print existed
  // (origin/main at eac342ec); the one of the long season, of the card whose texts stopped touching.
  // A change meant for the Patrono print must never move them. A deliberate change of the card of
  // every player does: then draw the card again and write the new digests here.
  it.each([
    ['a title run with its challenge link', title, 15_284, 'd06d338489b827d8c6e18aa2b4525de4bef892e2fc1242b181336468e188db54'],
    ['a long season with its retrospective', retrospective, 15_300, 'ec55065c1b498a89af88711e7fe8883150f56b2da3cbee0b66392c8e2ffd25d4'],
  ] as const)('draws %s call for call as before', async (_name, card, count, expected) => {
    setLang('pt')
    const standard = await draw(card)
    expect(standard.size).toEqual({ width: 1080, height: 1350 })
    expect(standard.draws).toHaveLength(count)
    expect(digest(standard.draws)).toBe(expected)
    // Asking for the standard print by name is the same card.
    expect((await draw(card, { patron: false })).draws).toEqual(standard.draws)
  })

  it('draws in pixels, with the site bar and the sheet closing above it', async () => {
    const standard = await draw(title)
    expect(calls(standard, 'scale')).toEqual([])
    expect(rects(standard, 'fillRect')).toContainEqual([0, H - BAR_HEIGHT, W, BAR_HEIGHT])
    expect(rects(standard, 'strokeRect')[0]).toEqual([MARGIN, MARGIN, W - 2 * MARGIN, H - BAR_HEIGHT - 14 - MARGIN])
    expect(standard.texts.join('')).toContain(cardFooterText(title.linkId))
  })
})

describe('Patrono print of the headline card', () => {
  it('has twice the pixels of the standard print, in the same proportion', async () => {
    const patron = await draw(title, { patron: true })
    expect(PATRON_CARD_SCALE).toBe(2)
    expect(patron.size).toEqual({ width: 2160, height: 2700 })
    expect(patron.size.width / patron.size.height).toBe(W / H)
    // The drawing itself is scaled, once, before anything is drawn: nothing is enlarged afterwards.
    expect(patron.draws[0]!.slice(0, 2)).toEqual(['scale', [2, 2]])
    expect(calls(patron, 'scale')).toHaveLength(1)
  })

  it.each(LANGS)('leaves the site bar out and keeps every other text of the card (%s)', async (lang) => {
    setLang(lang)
    for (const card of [title, { ...title, linkId: undefined }, { ...title, dailyTag: 'DESAFIO DO DIA #25' }, retrospective]) {
      const standard = await draw(card)
      const patron = await draw(card, { patron: true })
      const bar = [...cardFooterText(card.linkId)]
      // The standard print draws the bar first, one character at a time.
      expect(standard.texts.slice(0, bar.length)).toEqual(bar)
      expect(patron.texts).toEqual(standard.texts.slice(bar.length))
      expect(patron.texts.join('')).not.toContain(cardFooterText(card.linkId))
      expect(patron.texts.join('')).not.toMatch(/38ZERO\.COM\.BR|38NIL\.FUN|\/D\//)
      expect(rects(patron, 'fillRect')).not.toContainEqual([0, H - BAR_HEIGHT, W, BAR_HEIGHT])
    }
  })

  it('closes the sheet at the bottom margin and draws everything above the lineup as the standard print', async () => {
    const standard = await draw(title)
    const patron = await draw(title, { patron: true })
    expect(rects(patron, 'strokeRect').slice(0, 2)).toEqual([
      [MARGIN, MARGIN, W - 2 * MARGIN, H - 2 * MARGIN],
      [MARGIN + 6, MARGIN + 6, W - 2 * MARGIN - 12, H - 2 * MARGIN - 12],
    ])
    // From the masthead down to the lineup header, both prints make the same calls.
    const body = (drawn: Drawn) => drawn.draws.slice(
      drawn.draws.findIndex((call) => call[0] === 'strokeRect') + 2,
      textIndex(drawn, LINEUP_HEADER.pt) + 1,
    )
    expect(body(patron).length).toBeGreaterThan(30)
    expect(body(patron)).toEqual(body(standard))
  })

  it('gives the height of the bar to the lineup rows, so no empty band takes its place', async () => {
    const standard = await draw(title)
    const patron = await draw(title, { patron: true })
    const standardSheetBottom = H - BAR_HEIGHT - 14
    const patronSheetBottom = H - MARGIN
    const before = lineup(standard, LINEUP_HEADER.pt)
    const after = lineup(patron, LINEUP_HEADER.pt)
    expect(before).toMatchObject({ rows: 6, step: 40 })
    expect(after.rows).toBe(6)
    expect(after.step).toBeGreaterThan(before.step)
    // The paper left under the lineup is what the standard print leaves, give or take the pixels
    // six rows cannot share evenly.
    const emptier = (patronSheetBottom - after.bottom) - (standardSheetBottom - before.bottom)
    expect(emptier).toBeGreaterThanOrEqual(0)
    expect(emptier).toBeLessThan(after.rows)
  })

  it('keeps the lineup of the tallest card inside the sheet', async () => {
    const standard = await draw(retrospective)
    const patron = await draw(retrospective, { patron: true })
    const before = lineup(standard, LINEUP_HEADER.pt)
    const after = lineup(patron, LINEUP_HEADER.pt)
    expect(before.step).toBeLessThan(40)
    expect(after.step).toBeGreaterThanOrEqual(before.step)
    expect(after.bottom).toBeLessThanOrEqual(H - MARGIN - 16)
  })
})

describe('texts of the headline card that must not touch', () => {
  // How far the glyphs reach from the baseline, as a share of the font size, measured in Chrome.
  const DESCENDER = 0.127
  const CEDILLA = 0.31
  const COURIER_ASCENT = 0.8
  const ITALIC_ASCENT = 0.853

  const ACUTE_ASCENT = 1.101
  const DIGIT_ASCENT = 0.87

  const textAt = (drawn: Drawn, text: string) => {
    const call = drawn.draws[textIndex(drawn, text)]!
    return { x: call[1][1] as number, y: call[1][2] as number, size: Number(/([\d.]+)px/.exec(call[2])![1]) }
  }
  // Every text drawn between two others.
  const textsBetween = (drawn: Drawn, from: string, to: string) => {
    const texts = calls(drawn, 'fillText').map((call) => call[1][0] as string)
    return texts.slice(texts.indexOf(from) + 1, texts.indexOf(to))
  }

  it.each([
    ['pt', 'Eliminado · semifinal', ['Eliminado -', 'semifinal']],
    ['en', 'Eliminated · semi-final', ['Eliminated -', 'semi-final']],
    ['es', 'Eliminado · semifinal', ['Eliminado -', 'semifinal']],
  ] as const)('keeps a result of two lines off the numbers of the retrospective (%s)', async (lang, status, lines) => {
    setLang(lang)
    const [league, cup, ...others] = retrospective.seasonSummaries!
    const drawn = await draw({ ...retrospective, seasonSummaries: [league, { ...cup, status }, ...others] })
    const second = textAt(drawn, lines[1])
    const numbers = textAt(drawn, '6-2-2 · 15×9')
    expect(second.y - textAt(drawn, lines[0]).y).toBe(34)
    expect(numbers.y - numbers.size * COURIER_ASCENT).toBeGreaterThan(second.y + second.size * DESCENDER + 4)
    // The other columns follow, so names, results and numbers stay on one line across the block.
    expect(textAt(drawn, '26-8-4 · 77×30').y).toBe(numbers.y)
  })

  it.each(['3 TAÇAS!', '1 TAÇA!', 'TEMPORADA SEM TAÇA', 'INVICTO... E SEM TAÇA'])('keeps the cedilla of "%s" off the subtitle', async (headline) => {
    const drawn = await draw({ ...retrospective, headline })
    const title = textAt(drawn, headline)
    const next = drawn.draws.slice(textIndex(drawn, headline) + 1).find((call) => call[0] === 'fillText')!
    const subtitle = textAt(drawn, next[1][0] as string)
    expect(next[1][0]).toContain('TEST XI')
    expect(subtitle.y - subtitle.size * ITALIC_ASCENT).toBeGreaterThan(title.y + title.size * CEDILLA + 4)
  })

  it('gives the lineup the same rows under a headline with a cedilla', async () => {
    const plain = lineup(await draw({ ...retrospective, headline: '3 TÍTULOS!' }), LINEUP_HEADER.pt)
    expect(lineup(await draw({ ...retrospective, headline: '3 TAÇAS!' }), LINEUP_HEADER.pt).step).toBe(plain.step)
  })

  it.each([
    ['pt', 'Eliminado na fase de liga'],
    ['en', 'Eliminated in the league phase'],
    ['es', 'Eliminado en la fase de liga'],
    ['en', 'Eliminated · Round of 16'],
  ] as const)('draws every word of a result inside its column (%s, %s)', async (lang, status) => {
    setLang(lang)
    const [league, cup, ...others] = retrospective.seasonSummaries!
    const drawn = await draw({ ...retrospective, seasonSummaries: [league, { ...cup, status }, ...others] })
    const lines = textsBetween(drawn, 'COPA DO BRASIL', '6-2-2 · 15×9')
    expect(lines).toHaveLength(2)
    expect(lines.join(' ')).toBe(status.replace('·', '-'))
    for (const line of lines) {
      const { size } = textAt(drawn, line)
      expect(size).toBeGreaterThanOrEqual(24)
      expect(headlineCardTextWidth(line, `${size}px Anton`)).toBeLessThanOrEqual((W - 2 * 66) / 4 - 28)
    }
  })

  it('ends a result in an ellipsis only when no size fits it whole', async () => {
    const [league, cup, ...others] = retrospective.seasonSummaries!
    const status = 'Eliminado na fase de liga por saldo de gols'
    const drawn = await draw({ ...retrospective, seasonSummaries: [league, { ...cup, status }, ...others] })
    const lines = textsBetween(drawn, 'COPA DO BRASIL', '6-2-2 · 15×9')
    expect(lines).toHaveLength(2)
    expect(lines[1]).toMatch(/\S…$/)
    expect(status.startsWith(lines.join(' ').slice(0, -1))).toBe(true)
  })

  it('never leaves half an emoji before the ellipsis', async () => {
    const [league, cup, ...others] = retrospective.seasonSummaries!
    const drawn = await draw({ ...retrospective, seasonSummaries: [league, { ...cup, status: '🏆'.repeat(30) }, ...others] })
    const [line] = textsBetween(drawn, 'COPA DO BRASIL', '6-2-2 · 15×9')
    expect(line).toMatch(/^🏆+…$/u)
  })

  // Where the lowest corner of the rotated stamp ends.
  const stampBottom = (drawn: Drawn) => {
    const [, , width, height] = rects(drawn, 'strokeRect').find(([x]) => x! < 0)!
    const [, y] = calls(drawn, 'translate')[0]![1] as number[]
    const [angle] = calls(drawn, 'rotate')[0]![1] as number[]
    return y! + height! / 2 + 2.5 + (width! / 2) * Math.sin(Math.abs(angle!))
  }

  it.each([
    ['2 TÍTULOS!', 'EDICIÓN EXTRA'],
    ['3 TÍTULOS!', 'EXTRA!'],
    ['4 TÍTULOS!', '★ CAMPEÓN ★'],
    ['¡CAMPEÓN!', '★ CAMPEÓN ★'],
    ['PERDIÓ LA FINAL', 'FIN DEL CAMINO'],
  ])('keeps the accent of "%s" off the stamp "%s"', async (headline, stamp) => {
    setLang('es')
    const drawn = await draw({ ...retrospective, headline, stamp })
    const title = textAt(drawn, headline)
    expect(title.y - title.size * ACUTE_ASCENT).toBeGreaterThan(stampBottom(drawn))
    // The lineup keeps the rows it has under a headline without an accent.
    const plain = lineup(await draw({ ...retrospective, headline: '2 TROPHIES!', stamp }), LINEUP_HEADER.es)
    expect(lineup(drawn, LINEUP_HEADER.es).step).toBe(plain.step)
  })

  it.each([
    ['diaeresis', 'Ana Ülo won it', 1.053],
    ['ring', 'Ünal Åse won it', 1.229],
    ['ring as a character of its own', 'Ünal A\u030Ase won it', 1.229],
    ['double acute', 'Ana Őze won it', 1.173],
    ['caron', 'Petr Čech won it', 1.101],
    ['two marks on one letter', 'Ana Ǘlo won it', 1.248],
  ])('keeps the accent of a player name off the stamp (%s)', async (_mark, headline, ascent) => {
    setLang('en')
    const stamp = 'END OF THE ROAD'
    const drawn = await draw({ ...retrospective, headline, stamp })
    const title = textAt(drawn, headline)
    expect(title.y - title.size * ascent).toBeGreaterThan(stampBottom(drawn))
    const plain = lineup(await draw({ ...retrospective, headline: 'Jo Elo won it', stamp }), LINEUP_HEADER.en)
    expect(lineup(drawn, LINEUP_HEADER.en).step).toBe(plain.step)
  })

  // The width of each letter of the headlines and stamps below, as a share of the font size, measured in
  // Chrome. The dotless "ı" is given the width of the "i": the same headline without its dots.
  const LETTER_WIDTHS: Record<string, number> = {
    ' ': 0.234, 0: 0.494, 1: 0.331, 2: 0.494, 3: 0.494, 4: 0.494, 6: 0.494, 7: 0.494, 8: 0.494, 9: 0.494, 'º': 0.397,
    A: 0.485, B: 0.479, C: 0.474, D: 0.493, E: 0.412, F: 0.399, G: 0.488, H: 0.499, I: 0.227, L: 0.397, N: 0.498, O: 0.486, Ó: 0.486,
    R: 0.477, S: 0.461, T: 0.396, V: 0.469, X: 0.484, Y: 0.446,
    a: 0.483, b: 0.497, d: 0.498, e: 0.488, f: 0.28, g: 0.504, h: 0.505, i: 0.243, ı: 0.243, j: 0.263, k: 0.491, l: 0.248, m: 0.758,
    n: 0.499, o: 0.497, p: 0.501, r: 0.347, s: 0.475, t: 0.305, u: 0.499, v: 0.461, w: 0.696, z: 0.386,
  }
  const DOT_ASCENT = 0.923

  // How far each dot of the headline that is under the stamp stays below the lower edge of the stamp.
  const dotGaps = (drawn: Drawn, headline: string) => {
    const title = textAt(drawn, headline)
    const [, , width, height] = rects(drawn, 'strokeRect').find(([x]) => x! < 0)!
    const [stampX, stampY] = calls(drawn, 'translate')[0]![1] as number[]
    const tilt = Math.abs(calls(drawn, 'rotate')[0]![1][0] as number)
    const widthOf = (text: string) => [...text].reduce((sum, letter) => sum + LETTER_WIDTHS[letter]!, 0) * title.size
    return [...headline].flatMap((letter, i, letters) => {
      if (letter !== 'i' && letter !== 'j') return []
      const x = title.x - widthOf(headline) / 2 + widthOf(letters.slice(0, i).join(''))
      if (x + 0.21 * title.size < stampX! - width! / 2 || x > stampX! + width! / 2) return []
      const edge = stampY! + (height! / 2 + 2.5) / Math.cos(tilt) - (x - stampX!) * Math.tan(tilt)
      return [title.y - title.size * DOT_ASCENT - edge]
    })
  }

  it.each([
    ['es', 'Terminaste 2º', 'EDICIÓN EXTRA'],
    ['en', 'Campaign over', 'END OF THE ROAD'],
    ['en', 'You finished 2nd', 'EXTRA EDITION'],
    ['en', 'Bahia won it', 'END OF THE ROAD'],
    ['en', 'Coritiba won it', 'END OF THE ROAD'],
    ['en', 'Algeria won it', 'END OF THE ROAD'],
    ['en', 'Austria won it', 'END OF THE ROAD'],
    ['en', 'Brazil won it', 'END OF THE ROAD'],
    ['en', 'Croatia won it', 'END OF THE ROAD'],
    ['en', 'Benjo won it', 'END OF THE ROAD'],
    ['en', 'Emi7 won it', 'END OF THE ROAD'],
    ['en', 'Colombia won it', 'END OF THE ROAD'],
  ] as const)('keeps the dots of a headline off the stamp (%s, %s)', async (lang, headline, stamp) => {
    setLang(lang)
    const drawn = await draw({ ...retrospective, headline, stamp }, undefined, LETTER_WIDTHS)
    const gaps = dotGaps(drawn, headline)
    expect(gaps.length).toBeGreaterThan(0)
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(2)
    // Only the size of the headline changes: every other call is the one of the headline without dots.
    const dotless = headline.replace(/i/g, 'ı').replace(/j/g, 'ı')
    const plain = await draw({ ...retrospective, headline: dotless, stamp }, undefined, { ...LETTER_WIDTHS, ı: headline.includes('j') ? LETTER_WIDTHS.j! : LETTER_WIDTHS.i! })
    const others = (card: Drawn, text: string) => digest(card.draws.filter((_, i) => i !== textIndex(card, text)))
    expect(others(drawn, headline)).toBe(others(plain, dotless))
    expect(textAt(drawn, headline).y).toBe(textAt(plain, dotless).y)
    expect(textAt(drawn, headline).size).toBeLessThan(textAt(plain, dotless).size)
  })

  it.each([
    ['es', 'the dot is left of the stamp', 'Terminaste 22º', 'EDICIÓN EXTRA', 154],
    ['en', 'the letters are small', 'Aston Villa 1981 won it', 'END OF THE ROAD', 106],
    ['en', 'the stamp is higher over the dots', 'Lille 2019 won it', 'END OF THE ROAD', 148],
  ] as const)('keeps the size of a headline whose dots are clear of the stamp (%s, %s)', async (lang, _why, headline, stamp, size) => {
    setLang(lang)
    const drawn = await draw({ ...retrospective, headline, stamp }, undefined, LETTER_WIDTHS)
    expect(textAt(drawn, headline).size).toBe(size)
  })

  it('does not take a cedilla under the stamp for an accent', async () => {
    const drawn = await draw({ ...retrospective, headline: '1 TAÇA!' })
    expect(textAt(drawn, '1 TAÇA!').size).toBe(132)
  })

  it.each([
    ['pt', 'Retrospectiva completa: 2 de 4 taças no calendário longo.'],
    ['en', 'Full retrospective: 2 of 4 trophies in the long calendar.'],
    ['es', 'Retrospectiva completa: 2 de 4 títulos en el calendario largo.'],
  ] as const)('keeps the subtitle of a team with a long name on one line (%s)', async (lang, blurb) => {
    setLang(lang)
    const team = 'ASSOCIAÇÃO ATLÉTICA VILA'
    const drawn = await draw({ ...retrospective, team, blurb })
    expect(drawn.texts).toContain(`${team} · ${blurb}`)
    const short = lineup(await draw({ ...retrospective, blurb }), LINEUP_HEADER[lang])
    expect(lineup(drawn, LINEUP_HEADER[lang]).step).toBe(short.step)
  })

  it('keeps the ratings of the lineup apart under a subtitle of more than one line', async () => {
    const blurb = 'Retrospectiva completa: 2 de 4 taças no calendário longo, com a Copa do Mundo no meio.'
    const drawn = await draw({ ...retrospective, team: 'ASSOCIAÇÃO ATLÉTICA VILA', blurb })
    expect(drawn.texts).not.toContain(`ASSOCIAÇÃO ATLÉTICA VILA · ${blurb}`)
    const { step } = lineup(drawn, LINEUP_HEADER.pt)
    const { size } = textAt(drawn, '88')
    expect(step - size * DIGIT_ASCENT).toBeGreaterThanOrEqual(4)
  })
})
