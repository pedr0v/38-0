// @vitest-environment jsdom
import './dom-setup'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../src/lib/supabase', () => ({ getSupabase: vi.fn() }))

import { setLang } from '../src/i18n'
import { getSupabase } from '../src/lib/supabase'
import {
  defaultPassMarks,
  defaultPassProgressMarks,
  fetchMultiplayerPass,
  PASS_FIRST_SEASON,
  passBonusLabel,
  passBonusStepsText,
  passCurrentMark,
  passFrameKey,
  passLevelLabel,
  passLevelProgress,
  passMarkAt,
  passMilesLabel,
  passNextMark,
  passProgressInLevel,
  passRuleLines,
  passStartsAtMs,
  passTierLabel,
  passTrailLegs,
  shapeMultiplayerPass,
} from '../src/multiplayerPass'
import {
  PASS_MARKS,
  PASS_MAX_LEVEL,
  PASS_PROGRESS_LEGS,
  PASS_REQUIRED_FAMILIES,
  PASS_RULES,
  PASS_TOP_LEVEL,
  passBonus,
  passLevel,
  passLevelMiles,
  passProgressLevel,
  passProgressLevelMiles,
  passTier,
} from '../supabase/functions/_shared/multiplayerPassMiles'
import { passNextMarkLine } from '../src/multiplayerPassLabels'
import { PASS_MILES_NOTICE, passMilesNoticeReceipt, passMilesNoticeText } from '../src/passMilesNotice'
import { ACTIVE_PASS_ANSWER, INACTIVE_PASS_ANSWER, LEVELS_RULES, levelsPassAnswer } from './pass-fixtures'

const RULES_0225 = ACTIVE_PASS_ANSWER.rules

const mockedGetSupabase = vi.mocked(getSupabase)

beforeEach(() => {
  setLang('pt')
  vi.clearAllMocks()
})

// The answer of public.multiplayer_pass_status() (migration 0225) in the shape the screens read.
describe('Passport miles: the answer of the server', () => {
  it('reads an active season field by field', () => {
    const pass = shapeMultiplayerPass(ACTIVE_PASS_ANSWER)!
    expect(pass).toEqual({
      active: true,
      startsAt: '2026-11-30T03:00:00+00:00',
      seasonKey: '2026-11-30',
      seasonNumber: 7,
      seasonEndsAt: '2026-12-21T03:00:00+00:00',
      rules: { ...PASS_RULES },
      maxLevel: 30,
      marks: [
        { level: 10, miles: 200, bonus: '1.02', tier: 'viajante' },
        { level: 20, miles: 600, bonus: '1.05', tier: 'explorador' },
        { level: 30, miles: 1200, bonus: '1.10', tier: 'embaixador' },
      ],
      requiredCompetitions: [...PASS_REQUIRED_FAMILIES],
      miles: 440,
      level: 16,
      levelMiles: 440,
      nextLevelMiles: 480,
      // A server before 0265 sends no levels after 30: the Passport stops at 30, as before.
      topLevel: 30,
      progressMarks: [],
      progressLevel: 16,
      progressLevelMiles: 440,
      progressNextLevelMiles: 480,
      bonus: '1.02',
      week: 1,
      weeks: 3,
      weekEndsAt: '2026-12-07T03:00:00+00:00',
      weekMiles: 390,
      weekGoalReached: true,
      rooms: 9,
      smallRooms: 0,
      competitions: 6,
      requiredPlayed: 5,
      allCompetitions: false,
      sources: { rooms: 90, days: 30, competitions: 240, styles: 30, complete: 0, weeks: 50, smallRooms: 0 },
    })
    // The marks of the server are the ones this bundle was built with.
    expect(pass.marks).toEqual(defaultPassMarks())
    // PostgREST may wrap the jsonb in a one-row array.
    expect(shapeMultiplayerPass([ACTIVE_PASS_ANSWER])).toEqual(pass)
  })

  it('reads a season before the miles as inactive, with the rule and zeros', () => {
    const pass = shapeMultiplayerPass(INACTIVE_PASS_ANSWER)!
    expect(pass.active).toBe(false)
    expect([pass.seasonNumber, pass.startsAt]).toEqual([6, '2026-11-30T03:00:00+00:00'])
    expect(pass.rules).toEqual({ ...PASS_RULES })
    expect([pass.miles, pass.level, pass.levelMiles, pass.nextLevelMiles, pass.bonus]).toEqual([0, 0, 0, 20, '1'])
    expect([pass.weekMiles, pass.weekGoalReached, pass.requiredPlayed, pass.allCompetitions]).toEqual([0, false, 0, false])
    expect(pass.sources).toEqual({ rooms: 0, days: 0, competitions: 0, styles: 0, complete: 0, weeks: 0, smallRooms: 0 })
  })

  it('takes a number the server changed and keeps the bundle number for one it does not send', () => {
    const pass = shapeMultiplayerPass({
      active: true,
      rules: { competition_miles: 55, complete_miles: '222', marks: [{ level: 30, miles: 900, bonus: '1.1' }, { level: 12, miles: 240, bonus: 1.03 }] },
      required_competitions: ['english', 'euro', 7],
      miles: '700', level: 31, required_played: 9, bonus: 1.03,
    })!
    expect(pass.rules).toEqual({ ...PASS_RULES, competitionMiles: 55, completeMiles: 222 })
    // Sorted by level; the tier of a level comes from the bundle.
    expect(pass.marks).toEqual([
      { level: 12, miles: 240, bonus: '1.03', tier: 'viajante' },
      { level: 30, miles: 900, bonus: '1.10', tier: 'embaixador' },
    ])
    expect(pass.requiredCompetitions).toEqual(['english', 'euro'])
    // A level past the last one is the last one, and the played count never passes the list.
    expect([pass.miles, pass.level, pass.nextLevelMiles, pass.requiredPlayed, pass.bonus]).toEqual([700, 30, null, 2, '1.03'])
  })

  it('refuses what is not an object and survives junk inside one', () => {
    for (const junk of [null, undefined, 'x', 7, [], [null]]) expect(shapeMultiplayerPass(junk)).toBeNull()
    const pass = shapeMultiplayerPass({ active: 'yes', rules: 'x', miles: -4, level: 'abc', sources: [], week: 0, weeks: 0 })!
    expect([pass.active, pass.miles, pass.level, pass.week, pass.weeks]).toEqual([false, 0, 0, 1, 1])
    expect(pass.rules).toEqual({ ...PASS_RULES })
    expect(pass.marks).toEqual(defaultPassMarks())
    expect(pass.requiredCompetitions).toEqual([...PASS_REQUIRED_FAMILIES])
  })

  it('fetches through the RPC and reports a server without the function as a failed read', async () => {
    const rpc = vi.fn(async () => ({ data: ACTIVE_PASS_ANSWER, error: null }))
    mockedGetSupabase.mockResolvedValue({ rpc } as never)
    const ok = await fetchMultiplayerPass()
    expect(rpc).toHaveBeenCalledWith('multiplayer_pass_status')
    expect(ok.ok && ok.pass.level).toBe(16)

    mockedGetSupabase.mockResolvedValue({ rpc: async () => ({ data: null, error: { message: 'PGRST202' } }) } as never)
    expect(await fetchMultiplayerPass()).toEqual({ ok: false, pass: null, error: 'PGRST202' })
    mockedGetSupabase.mockResolvedValue({ rpc: async () => ({ data: null, error: null }) } as never)
    expect(await fetchMultiplayerPass()).toEqual({ ok: false, pass: null, error: 'invalid-pass-status' })
    mockedGetSupabase.mockResolvedValue(null as never)
    expect(await fetchMultiplayerPass()).toEqual({ ok: false, pass: null, error: 'cloud-disabled' })
  })
})

describe('Passport miles: levels, marks and labels', () => {
  it('starts with season 7, from the season calendar', () => {
    expect(PASS_FIRST_SEASON).toBe(7)
    expect(passStartsAtMs()).toBe(Date.parse('2026-11-30T03:00:00.000Z'))
  })

  it('costs 20 miles a level up to 10, 40 up to 20 and 60 up to 30', () => {
    expect([passLevel(0), passLevel(19), passLevel(20), passLevel(199), passLevel(200), passLevel(239), passLevel(240)]).toEqual([0, 0, 1, 9, 10, 10, 11])
    expect([passLevel(599), passLevel(600), passLevel(659), passLevel(660), passLevel(1199), passLevel(1200), passLevel(99_999)]).toEqual([19, 20, 20, 21, 29, 30, 30])
    for (let level = 0; level <= PASS_MAX_LEVEL; level++) {
      expect(passLevel(passLevelMiles(level)), String(level)).toBe(level)
      if (level > 0) expect(passLevel(passLevelMiles(level) - 1), String(level)).toBe(level - 1)
    }
    expect(PASS_MARKS.map((mark) => [mark.level, passLevelMiles(mark.level), mark.bonus, mark.tier])).toEqual([
      [10, 200, '1.02', 'viajante'], [20, 600, '1.05', 'explorador'], [30, 1200, '1.10', 'embaixador'],
    ])
    expect([passBonus(9), passBonus(10), passBonus(19), passBonus(20), passBonus(29), passBonus(30)]).toEqual(['1', '1.02', '1.02', '1.05', '1.05', '1.10'])
    expect([passTier(9), passTier(10), passTier(20), passTier(30)]).toEqual([null, 'viajante', 'explorador', 'embaixador'])
  })

  it('pays a new competition more than a new style, and the seal more than both', () => {
    // The owner's request: playing every competition has to pay.
    expect(PASS_RULES.competitionMiles).toBeGreaterThan(PASS_RULES.styleMiles)
    expect(PASS_RULES.competitionMiles).toBeGreaterThanOrEqual(4 * PASS_RULES.roomMiles)
    expect(PASS_RULES.completeMiles).toBeGreaterThan(PASS_RULES.competitionMiles)
    expect(PASS_REQUIRED_FAMILIES).toHaveLength(12)
  })

  it('finds the mark held, the next one and the progress inside a level', () => {
    const pass = shapeMultiplayerPass(ACTIVE_PASS_ANSWER)!
    expect(passCurrentMark(pass)?.level).toBe(10)
    expect(passNextMark(pass)?.level).toBe(20)
    expect([passMarkAt(pass, 20)?.bonus, passMarkAt(pass, 21)]).toEqual(['1.05', null])
    expect(passCurrentMark({ level: 9, marks: pass.marks })).toBeNull()
    expect(passNextMark({ level: 30, marks: pass.marks })).toBeNull()
    expect(passLevelProgress(pass)).toEqual({ into: 0, span: 40, left: 40, share: 0 })
    expect(passLevelProgress({ miles: 470, levelMiles: 440, nextLevelMiles: 480 })).toEqual({ into: 30, span: 40, left: 10, share: 75 })
    // Miles outside the level (a stale answer) never leave the bar.
    expect(passLevelProgress({ miles: 900, levelMiles: 440, nextLevelMiles: 480 })).toEqual({ into: 40, span: 40, left: 0, share: 100 })
    expect(passLevelProgress({ miles: 10, levelMiles: 440, nextLevelMiles: 480 })).toEqual({ into: 0, span: 40, left: 40, share: 0 })
    expect(passLevelProgress({ miles: 1500, levelMiles: 1200, nextLevelMiles: null })).toEqual({ into: 0, span: 0, left: 0, share: 100 })
  })

  it('cuts the trail into one leg for each mark, with the levels the player has covered in it', () => {
    const marks = defaultPassMarks()
    const legs = (level: number) => passTrailLegs(marks, level).map(({ from, steps, done, reached }) => [from, steps, done, reached])
    expect(passTrailLegs(marks, 16).map((leg) => leg.mark)).toEqual(marks)
    // No level yet, inside the first leg, on a mark, inside the second leg, at the top and past it.
    expect(legs(0)).toEqual([[1, 10, 0, false], [11, 10, 0, false], [21, 10, 0, false]])
    expect(legs(3)).toEqual([[1, 10, 3, false], [11, 10, 0, false], [21, 10, 0, false]])
    expect(legs(10)).toEqual([[1, 10, 10, true], [11, 10, 0, false], [21, 10, 0, false]])
    expect(legs(16)).toEqual([[1, 10, 10, true], [11, 10, 6, false], [21, 10, 0, false]])
    expect(legs(30)).toEqual([[1, 10, 10, true], [11, 10, 10, true], [21, 10, 10, true]])
    expect(legs(45)).toEqual([[1, 10, 10, true], [11, 10, 10, true], [21, 10, 10, true]])
    // Marks the server moved: legs of other lengths, and never a leg of no level.
    const moved = [{ ...marks[0], level: 5 }, { ...marks[1], level: 5 }, { ...marks[2], level: 12 }]
    expect(passTrailLegs(moved, 7).map(({ from, steps, done, reached }) => [from, steps, done, reached])).toEqual([[1, 5, 5, true], [6, 1, 1, true], [6, 7, 2, false]])
    expect(passTrailLegs([], 7)).toEqual([])
  })

  it('names the frame of each mark as the closure awards it', () => {
    expect([passFrameKey(7, 9), passFrameKey(7, 10), passFrameKey(7, 19), passFrameKey(7, 20), passFrameKey(8, 29), passFrameKey(8, 30)])
      .toEqual([null, 'pass_s7_bronze', 'pass_s7_bronze', 'pass_s7_silver', 'pass_s8_silver', 'pass_s8_gold'])
  })

  it.each([
    ['pt', 'Nível 12', '1 milha', '1.240 milhas', '×1,05', ['Viajante', 'Explorador', 'Embaixador'], 'nível 10 ×1,02, nível 20 ×1,05 e nível 30 ×1,10'],
    ['en', 'Level 12', '1 mile', '1,240 miles', '×1.05', ['Traveler', 'Explorer', 'Ambassador'], 'level 10 ×1.02, level 20 ×1.05 and level 30 ×1.10'],
    ['es', 'Nivel 12', '1 milla', '1,240 millas', '×1,05', ['Viajero', 'Explorador', 'Embajador'], 'nivel 10 ×1,02, nivel 20 ×1,05 y nivel 30 ×1,10'],
  ] as const)('writes the labels in %s', (lang, level, mile, miles, bonus, tiers, steps) => {
    setLang(lang)
    expect([passLevelLabel(12), passMilesLabel(1), passMilesLabel(1240), passBonusLabel('1.05'), passBonusLabel('1')]).toEqual([level, mile, miles, bonus, ''])
    expect([passTierLabel('viajante'), passTierLabel('explorador'), passTierLabel('embaixador')]).toEqual([...tiers])
    expect(passBonusStepsText()).toBe(steps)
  })

  it('lists the rule in the order a player meets it, in the three languages', () => {
    const ids = ['room', 'day', 'competition', 'style', 'complete', 'week', 'small']
    const miles = ['+10', '+10', '+40', '+10', '+150', '+50', '+3']
    for (const lang of ['pt', 'en', 'es'] as const) {
      setLang(lang)
      const lines = passRuleLines(PASS_RULES)
      expect(lines.map((line) => line.id), lang).toEqual(ids)
      expect(lines.map((line) => line.miles), lang).toEqual(miles)
      for (const line of lines) expect(line.label.length, `${lang} ${line.id}`).toBeGreaterThan(10)
    }
    setLang('pt')
    expect(passRuleLines(PASS_RULES).map((line) => line.label)).toEqual([
      'cada sala válida (4 ou mais humanos)',
      'a primeira sala válida do dia',
      'competição nova: a primeira sala da temporada em cada competição',
      'estilo novo numa competição já jogada (Normal, Enciclopédia, Estrelas)',
      'Passaporte completo: jogue as 12 competições da lista',
      'meta da semana: junte 100 milhas de segunda a domingo',
      'sala com 2 ou 3 humanos, até 10 por temporada (sem carimbo e sem ponto)',
    ])
    // The numbers of the server reach the text.
    const changed = passRuleLines({ ...PASS_RULES, weekGoal: 120, weekBonus: 70, smallRoomCap: 5 }, 11)
    expect(changed.map((line) => line.label).filter((label) => /120|11 comp|até 5/.test(label))).toHaveLength(3)
    expect(changed[5].miles).toBe('+70')
  })
})

// Migration 0265: the Passport goes on past level 30 with the miles the player already has. Those
// levels are progress only: `level` (the season's) stops at 30, `progressLevel` goes to 60.
describe('Passport miles: the levels after 30', () => {
  it('costs 120 miles a level up to 40, 200 up to 50 and 300 up to 60, and stops there', () => {
    const at = (miles: number) => passProgressLevel(miles)
    // Up to 30 it is the level of the season.
    for (let miles = 0; miles <= 1300; miles++) expect(Math.min(at(miles), 30), String(miles)).toBe(passLevel(miles))
    expect([at(1199), at(1200), at(1201), at(1319), at(1320)]).toEqual([29, 30, 30, 30, 31])
    expect([at(2399), at(2400), at(2401), at(2599), at(2600)]).toEqual([39, 40, 40, 40, 41])
    expect([at(4399), at(4400), at(4401), at(4699), at(4700)]).toEqual([49, 50, 50, 50, 51])
    expect([at(7399), at(7400), at(7401), at(99_999)]).toEqual([59, 60, 60, 60])
    expect([at(-5), at(Number.NaN), at(Number.POSITIVE_INFINITY)]).toEqual([0, 0, 0])
    // The inverse, level by level, and the clamp.
    for (let level = 0; level <= PASS_TOP_LEVEL; level++) {
      expect(at(passProgressLevelMiles(level)), String(level)).toBe(level)
      if (level > 0) expect(at(passProgressLevelMiles(level) - 1), String(level)).toBe(level - 1)
    }
    expect([passProgressLevelMiles(-1), passProgressLevelMiles(30), passProgressLevelMiles(31), passProgressLevelMiles(61)]).toEqual([0, 1200, 1320, 7400])
    // Each leg costs more per level than the one before it, from the 60 of levels 21 to 30.
    const costs = [60, ...PASS_PROGRESS_LEGS.map((leg) => leg.cost)]
    for (let index = 1; index < costs.length; index++) expect(costs[index]).toBeGreaterThan(costs[index - 1])
    // The level of the season, the bonus and the tier never move past 30.
    expect([passLevel(9_000), passBonus(passLevel(9_000)), passTier(passLevel(9_000))]).toEqual([30, '1.10', 'embaixador'])
  })

  it('reads the levels of a 0265 server and keeps every other field as the 0225 answer gives it', () => {
    const top = shapeMultiplayerPass(levelsPassAnswer(2235))!
    const old = shapeMultiplayerPass({ ...ACTIVE_PASS_ANSWER, miles: 2235, level: 30, level_miles: 1200, next_level_miles: null, bonus: 1.1 })!
    expect([top.level, top.levelMiles, top.nextLevelMiles, top.bonus, top.maxLevel]).toEqual([30, 1200, null, '1.10', 30])
    expect([top.topLevel, top.progressLevel, top.progressLevelMiles, top.progressNextLevelMiles]).toEqual([60, 38, 2160, 2280])
    expect(top.progressMarks).toEqual(defaultPassProgressMarks())
    expect(top.progressMarks).toEqual([{ level: 40, miles: 2400 }, { level: 50, miles: 4400 }, { level: 60, miles: 7400 }])
    // An old server: the same player stops at 30, with nothing after it.
    expect([old.topLevel, old.progressMarks, old.progressLevel, old.progressNextLevelMiles]).toEqual([30, [], 30, null])
    const strip = (pass: object) => {
      const copy: Record<string, unknown> = { ...pass }
      for (const key of ['topLevel', 'progressMarks', 'progressLevel', 'progressLevelMiles', 'progressNextLevelMiles']) delete copy[key]
      return copy
    }
    expect(strip(top)).toEqual(strip(old))
  })

  it.each([
    [0, 0, 0, 20],
    [1199, 29, 1140, 1200],
    [1200, 30, 1200, 1320],
    [1201, 30, 1200, 1320],
    [2399, 39, 2280, 2400],
    [2400, 40, 2400, 2600],
    [4400, 50, 4400, 4700],
    [7399, 59, 7100, 7400],
    [7400, 60, 7400, null],
    [9000, 60, 7400, null],
  ] as const)('places %i miles at level %i of the Passport', (miles, level, start, next) => {
    const pass = shapeMultiplayerPass(levelsPassAnswer(miles))!
    expect([pass.progressLevel, pass.progressLevelMiles, pass.progressNextLevelMiles]).toEqual([level, start, next])
    expect(pass.level).toBe(Math.min(level, 30))
    const progress = passProgressInLevel(pass)
    if (next === null) expect(progress).toEqual({ into: 0, span: 0, left: 0, share: 100 })
    else expect(progress.left).toBe(next - miles)
  })

  // Levels of 200 and 300 miles: 1 mile short rounds to 100 (99.5 and 99.7), so the bar is held
  // at 99 until no mile is left. On the mark the bar starts again, and the top level is full.
  it.each([
    [4399, 49, { into: 199, span: 200, left: 1, share: 99 }],
    [4400, 50, { into: 0, span: 300, left: 300, share: 0 }],
    [4402, 50, { into: 2, span: 300, left: 298, share: 1 }],
    [7399, 59, { into: 299, span: 300, left: 1, share: 99 }],
    [7400, 60, { into: 0, span: 0, left: 0, share: 100 }],
  ] as const)('fills the bar only when no mile is left, at %i miles', (miles, level, progress) => {
    const pass = shapeMultiplayerPass(levelsPassAnswer(miles))!
    expect(pass.progressLevel).toBe(level)
    expect(passProgressInLevel(pass)).toEqual(progress)
  })

  it('keeps the ordinary rounding of the bar under the last mile', () => {
    // Levels of 40 (before 30): 39 of 40 is 97.5, rounded to 98 as before.
    expect(passLevelProgress({ miles: 479, levelMiles: 440, nextLevelMiles: 480 }).share).toBe(98)
    expect(passLevelProgress({ miles: 480, levelMiles: 440, nextLevelMiles: 480 })).toEqual({ into: 40, span: 40, left: 0, share: 100 })
    // 1 mile of 1,000 left: 99.9 is still short of full; 1 of 1,000 in is 0.1, rounded to 0.
    expect(passLevelProgress({ miles: 1999, levelMiles: 1000, nextLevelMiles: 2000 })).toEqual({ into: 999, span: 1000, left: 1, share: 99 })
    expect(passLevelProgress({ miles: 1001, levelMiles: 1000, nextLevelMiles: 2000 }).share).toBe(0)
  })

  it('clamps what a server sends out of line', () => {
    // A level above the top, a level under the one of the season and marks out of range.
    const odd = shapeMultiplayerPass(levelsPassAnswer(9000, {
      progress_level: 75,
      rules: { ...LEVELS_RULES, progress_marks: [{ level: 70, miles: 9000 }, { level: 20, miles: 600 }, { level: 50, miles: '4400' }, 'x'] },
    }))!
    expect([odd.progressLevel, odd.progressNextLevelMiles]).toEqual([60, null])
    expect(odd.progressMarks).toEqual([{ level: 50, miles: 4400 }])
    const under = shapeMultiplayerPass(levelsPassAnswer(1500, { progress_level: 2 }))!
    expect(under.progressLevel).toBe(30)
    // A top level under the season's is the season's: nothing after 30.
    const low = shapeMultiplayerPass(levelsPassAnswer(1500, { rules: { ...LEVELS_RULES, progress_max_level: 12 } }))!
    expect([low.topLevel, low.progressLevel, low.progressMarks, low.progressNextLevelMiles]).toEqual([30, 30, [], null])
    // The keys without the rule that says how far they go: the Passport stops at 30.
    const noRule = shapeMultiplayerPass(levelsPassAnswer(2500, { rules: RULES_0225 }))!
    expect([noRule.topLevel, noRule.progressLevel, noRule.progressNextLevelMiles]).toEqual([30, 30, null])
  })

  it.each([
    ['pt', 'Faltam 165 milhas para o nível 40', 'Faltam 360 milhas para o nível 20 (×1,05)'],
    ['en', '165 miles to level 40', '360 miles to level 20 (×1.05)'],
    ['es', 'Faltan 165 millas para el nivel 40', 'Faltan 360 millas para el nivel 20 (×1,05)'],
  ] as const)('says the next mark after 30 without a bonus, in %s', (lang, beyond, before) => {
    setLang(lang)
    expect(passNextMarkLine(shapeMultiplayerPass(levelsPassAnswer(2235))!)).toBe(beyond)
    expect(passNextMarkLine(shapeMultiplayerPass(levelsPassAnswer(240))!)).toBe(before)
    // At the top and with an old server at 30 there is no next mark.
    expect(passNextMarkLine(shapeMultiplayerPass(levelsPassAnswer(7400))!)).toBeNull()
    expect(passNextMarkLine(shapeMultiplayerPass({ ...ACTIVE_PASS_ANSWER, miles: 2235, level: 30, next_level_miles: null })!)).toBeNull()
  })

  it('cuts the levels after 30 into legs that start at 31', () => {
    const legs = (level: number) => passTrailLegs(defaultPassProgressMarks(), level, 30).map(({ from, steps, done, reached }) => [from, steps, done, reached])
    expect(legs(16)).toEqual([[31, 10, 0, false], [41, 10, 0, false], [51, 10, 0, false]])
    expect(legs(38)).toEqual([[31, 10, 8, false], [41, 10, 0, false], [51, 10, 0, false]])
    expect(legs(60)).toEqual([[31, 10, 10, true], [41, 10, 10, true], [51, 10, 10, true]])
  })

  it('keeps the notice of the miles as it was delivered: 30 levels, same id', () => {
    // PASS_MAX_LEVEL feeds the notice of season 7 (src/passMilesNotice.ts). It stays the level of
    // the season, so the text a player already read does not change and its receipt still matches:
    // the notice does not open again.
    expect(PASS_MAX_LEVEL).toBe(30)
    expect(PASS_TOP_LEVEL).toBe(60)
    expect(PASS_MILES_NOTICE).toBe('pass-miles-2026-11')
    expect(passMilesNoticeReceipt('user-1')).toBe('pass-miles-2026-11:user-1')
    expect(passMilesNoticeText().body).toContain('sobem seu Passaporte por 30 níveis')
  })
})
