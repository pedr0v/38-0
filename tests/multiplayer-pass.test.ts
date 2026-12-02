// @vitest-environment jsdom
import './dom-setup'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../src/lib/supabase', () => ({ getSupabase: vi.fn() }))

import { setLang } from '../src/i18n'
import { getSupabase } from '../src/lib/supabase'
import {
  defaultPassMarks,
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
  passRuleLines,
  passStartsAtMs,
  passTierLabel,
  passTrailLegs,
  shapeMultiplayerPass,
} from '../src/multiplayerPass'
import {
  PASS_MARKS,
  PASS_MAX_LEVEL,
  PASS_REQUIRED_FAMILIES,
  PASS_RULES,
  passBonus,
  passLevel,
  passLevelMiles,
  passTier,
} from '../supabase/functions/_shared/multiplayerPassMiles'
import { ACTIVE_PASS_ANSWER, INACTIVE_PASS_ANSWER } from './pass-fixtures'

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
