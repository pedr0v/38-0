import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../src/lib/supabase', () => ({ getSupabase: vi.fn() }))

import { setLang } from '../src/i18n'
import { getSupabase } from '../src/lib/supabase'
import {
  fetchMultiplayerSeriesTable,
  MULTIPLAYER_SERIES_SPOTS,
  multiplayerSeriesBoardLabel,
  multiplayerSeriesLabel,
  multiplayerSeriesMovementLabel,
  multiplayerSeriesOrNull,
  multiplayerSeriesPlaceLabel,
  multiplayerSeriesPositionLabel,
  multiplayerSeasonLastDay,
  multiplayerSeasonTurnoverNote,
  multiplayerSeriesStanding,
  multiplayerSeriesStatusKind,
  multiplayerSeriesStatusLabel,
  multiplayerSeriesStatusLine,
  multiplayerSeriesZeroPointsRule,
  multiplayerSeriesZoneLabel,
  multiplayerSeriesZoneLine,
  multiplayerSeriesZoneRule,
  parseMultiplayerSeriesTable,
  splitMultiplayerSeriesRows,
  type MultiplayerSeriesStanding,
  type MultiplayerSeriesTable,
} from '../src/multiplayerSeries'

const mockedGetSupabase = vi.mocked(getSupabase)
const userKey = 'a'.repeat(64)

function seriesRow(position: number, over: Record<string, unknown> = {}) {
  return {
    position,
    user_id: `user-${position}`,
    user_key: null,
    display_name: `Jogador ${position}`,
    is_member: false,
    total_points: 1_000 - position * 10,
    rooms_played: 10,
    titles: 0,
    zone: null,
    movement: 'seeded',
    is_caller: false,
    ...over,
  }
}

/** A divisão with the G4 on top and the Z4 at the bottom. The caller takes one position. */
function zonedRows(size: number, callerPosition: number | null, callerPoints?: number) {
  return Array.from({ length: size }, (_, index) => {
    const position = index + 1
    return seriesRow(position, {
      zone: position <= 4 ? 'promotion' : position > size - 4 ? 'relegation' : null,
      ...(position === callerPosition
        ? { user_id: 'me', display_name: 'Meu Nick', is_caller: true, ...(callerPoints === undefined ? {} : { total_points: callerPoints }) }
        : {}),
    })
  })
}

function seriesPayload(over: Record<string, unknown> = {}) {
  return {
    ready: true,
    season_key: '2026-09-27',
    season_number: 4,
    season_ends_at: '2026-10-19T03:00:00+00:00',
    series: 'B',
    size: 30,
    promotion_spots: 4,
    relegation_spots: 4,
    caller: null,
    rows: [],
    ...over,
  }
}

function parsed(over: Record<string, unknown> = {}): MultiplayerSeriesTable {
  const table = parseMultiplayerSeriesTable(seriesPayload(over))
  if (!table) throw new Error('the payload did not parse')
  return table
}

function standing(over: Partial<MultiplayerSeriesStanding> = {}): MultiplayerSeriesStanding {
  return {
    series: 'B',
    position: 12,
    size: 30,
    zone: null,
    movement: null,
    previousSeries: null,
    seasonNumber: 4,
    totalPoints: 10,
    pointsToPromotion: null,
    ...over,
  }
}

beforeEach(() => {
  setLang('pt')
  vi.clearAllMocks()
})

afterEach(() => {
  setLang('pt')
})

describe('multiplayer divisão table parser', () => {
  it('reads the whole contract and keeps only valid user keys', () => {
    const table = parsed({
      caller: { series: 'B', position: 3, total_points: 970, zone: 'promotion', movement: 'seeded', previous_series: null },
      rows: [
        seriesRow(1, { user_key: userKey, is_member: true, zone: 'promotion' }),
        seriesRow(2, { user_key: 'not-a-key', zone: 'promotion', movement: 'promoted' }),
        seriesRow(3, { user_id: 'me', is_caller: true, zone: 'promotion' }),
      ],
    })

    expect(table).toMatchObject({
      ready: true,
      seasonKey: '2026-09-27',
      seasonNumber: 4,
      seasonEndsAt: '2026-10-19T03:00:00+00:00',
      series: 'B',
      size: 30,
      promotionSpots: 4,
      relegationSpots: 4,
      caller: { series: 'B', position: 3, totalPoints: 970, zone: 'promotion', movement: 'seeded', previousSeries: null },
    })
    expect(table.rows[0]).toEqual({
      position: 1,
      userId: 'user-1',
      userKey,
      displayName: 'Jogador 1',
      isMember: true,
      isPatron: false,
      equippedFrameKey: null,
      equippedMedalKey: null,
      totalPoints: 990,
      roomsPlayed: 10,
      titles: 0,
      zone: 'promotion',
      movement: 'seeded',
      isCaller: false,
    })
    expect(table.rows[1]).toMatchObject({ userKey: null, movement: 'promoted' })
    expect(table.rows[2]).toMatchObject({ userId: 'me', isCaller: true })
  })

  it.each([
    ['null', null],
    ['a string', 'Série A'],
    ['a number', 4],
    ['an array', [seriesPayload()]],
    ['an object without a divisão', { ready: true, rows: [] }],
    ['an unknown divisão', seriesPayload({ series: 'E' })],
    ['a lower-case divisão', seriesPayload({ series: 'b' })],
  ])('returns null for %s', (_label, value) => {
    expect(parseMultiplayerSeriesTable(value)).toBeNull()
  })

  it('reads the frame, the displayed medal and the Patrono flag of migration 0130', () => {
    const table = parsed({
      rows: [
        seriesRow(1, { is_member: true, is_patron: true, equipped_frame_key: 'patron_aurora', equipped_medal_key: 'v3_champion' }),
        seriesRow(2, { is_member: true, equipped_frame_key: 'member', equipped_medal_key: '' }),
        seriesRow(3),
      ],
    })
    expect(table.rows.map((row) => [row.isPatron, row.equippedFrameKey, row.equippedMedalKey])).toEqual([
      [true, 'patron_aurora', 'v3_champion'],
      [false, 'member', null],
      [false, null, null],
    ])
  })

  it('drops broken rows, sorts by position, and nulls unknown values', () => {
    const table = parsed({
      rows: [
        seriesRow(3, { total_points: '120', zone: 'promo', movement: 'moved' }),
        'not a row',
        null,
        seriesRow(0),
        { ...seriesRow(5), position: undefined },
        { ...seriesRow(6), user_id: '' },
        seriesRow(1, { total_points: 'abc', rooms_played: null, display_name: '   ' }),
        seriesRow(2, { position: '2' }),
      ],
    })

    expect(table.rows.map((row) => row.position)).toEqual([1, 2, 3])
    expect(table.rows[0]).toMatchObject({ totalPoints: 0, roomsPlayed: 0, displayName: '38-0' })
    expect(table.rows[2]).toMatchObject({ totalPoints: 120, zone: null, movement: null })
  })

  it('keeps no rows and no caller before the draw', () => {
    const payload = {
      caller: { series: 'B', position: 1, total_points: 10, zone: 'promotion', movement: 'seeded', previous_series: null },
      rows: [seriesRow(1)],
    }

    expect(parsed({ ...payload, ready: false })).toMatchObject({ ready: false, rows: [], caller: null })
    expect(parsed({ ...payload, ready: 'true' })).toMatchObject({ ready: false, rows: [], caller: null })
    expect(parsed({ ...payload, ready: undefined })).toMatchObject({ ready: false, rows: [], caller: null })
  })

  it('removes a zone that the divisão cannot have', () => {
    const top = parsed({
      series: 'A',
      promotion_spots: 0,
      caller: { series: 'A', position: 1, total_points: 10, zone: 'promotion', movement: 'seeded', previous_series: null },
      rows: [seriesRow(1, { zone: 'promotion' }), seriesRow(2, { zone: 'relegation' })],
    })
    const bottom = parsed({ series: 'D', relegation_spots: 0, rows: [seriesRow(1, { zone: 'relegation' })] })

    expect(top.caller?.zone).toBeNull()
    expect(top.rows.map((row) => row.zone)).toEqual([null, 'relegation'])
    expect(bottom.rows[0].zone).toBeNull()
  })

  it('never puts a caller without a position in a zone', () => {
    const table = parsed({
      series: 'D',
      caller: { series: 'D', position: null, total_points: 0, zone: 'promotion', movement: null, previous_series: null },
    })

    expect(table.caller).toEqual({
      series: 'D',
      position: null,
      totalPoints: 0,
      zone: null,
      movement: null,
      previousSeries: null,
    })
  })

  it('keeps the size at least as large as every position', () => {
    expect(parsed({ size: '30', rows: [seriesRow(1)] }).size).toBe(30)
    expect(parsed({ size: undefined, rows: [seriesRow(1), seriesRow(31)] }).size).toBe(31)
    expect(parsed({ size: -4, rows: [] }).size).toBe(0)
  })
})

describe('fetchMultiplayerSeriesTable', () => {
  it('calls the RPC with the divisão, the Série D limit, and the caller', async () => {
    const rpc = vi.fn(async () => ({ data: seriesPayload({ series: 'C' }), error: null }))
    mockedGetSupabase.mockResolvedValue({ rpc } as never)

    const result = await fetchMultiplayerSeriesTable('C', 'me')
    await fetchMultiplayerSeriesTable(null, null, 50)

    expect(rpc).toHaveBeenNthCalledWith(1, 'multiplayer_series_table', { p_series: 'C', p_limit: 30, caller: 'me' })
    expect(rpc).toHaveBeenNthCalledWith(2, 'multiplayer_series_table', { p_series: null, p_limit: 50, caller: null })
    expect(result.ok && result.table.series).toBe('C')
  })

  it('reports a missing cloud, an RPC error, and an invalid response', async () => {
    mockedGetSupabase.mockResolvedValueOnce(null as never)
    expect(await fetchMultiplayerSeriesTable('A', null)).toEqual({ ok: false, error: 'cloud-disabled' })

    mockedGetSupabase.mockResolvedValueOnce({
      rpc: vi.fn(async () => ({ data: null, error: { message: 'multiplayer-series-invalid' } })),
    } as never)
    expect(await fetchMultiplayerSeriesTable('A', null)).toEqual({ ok: false, error: 'multiplayer-series-invalid' })

    mockedGetSupabase.mockResolvedValueOnce({ rpc: vi.fn(async () => ({ data: 'garbage', error: null })) } as never)
    expect(await fetchMultiplayerSeriesTable('A', null)).toEqual({ ok: false, error: 'multiplayer-series-invalid-response' })
  })

  it('accepts a one-row array', async () => {
    mockedGetSupabase.mockResolvedValue({ rpc: vi.fn(async () => ({ data: [seriesPayload()], error: null })) } as never)

    const result = await fetchMultiplayerSeriesTable(null, 'me')

    expect(result.ok && result.table.series).toBe('B')
  })
})

describe('multiplayer divisão standing', () => {
  it('counts the points that pass the last G4 row', () => {
    const table = parsed({
      caller: { series: 'B', position: 12, total_points: 700, zone: null, movement: 'seeded', previous_series: null },
      rows: zonedRows(30, 12, 700),
    })

    // Row 4 has 960 points. Equal points keep row 4 above, so the caller needs one more.
    expect(multiplayerSeriesStanding(table)).toEqual({
      series: 'B',
      position: 12,
      size: 30,
      zone: null,
      movement: 'seeded',
      previousSeries: null,
      seasonNumber: 4,
      totalPoints: 700,
      pointsToPromotion: 261,
    })
  })

  it('gives no size and no G4 gap from the table of another divisão', () => {
    const table = parsed({
      series: 'A',
      size: 20,
      promotion_spots: 0,
      caller: { series: 'B', position: 12, total_points: 700, zone: null, movement: 'seeded', previous_series: null },
      rows: zonedRows(20, null),
    })

    expect(multiplayerSeriesStanding(table)).toMatchObject({ series: 'B', size: null, pointsToPromotion: null })
  })

  it('has no standing without a caller or before the draw', () => {
    expect(multiplayerSeriesStanding(parsed())).toBeNull()
    expect(multiplayerSeriesStanding(parsed({
      ready: false,
      caller: { series: 'B', position: 1, total_points: 0, zone: null, movement: null, previous_series: null },
    }))).toBeNull()
  })

  it('splits the Série D caller row outside the top rows', () => {
    const top = Array.from({ length: 30 }, (_, index) => seriesRow(index + 1))
    const caller = seriesRow(57, { user_id: 'me', is_caller: true })
    const seriesD = parsed({ series: 'D', size: 212, relegation_spots: 0, rows: [...top, caller] })
    const seriesC = parsed({ series: 'C', size: 40, rows: zonedRows(40, 35) })

    const splitD = splitMultiplayerSeriesRows(seriesD)
    const splitC = splitMultiplayerSeriesRows(seriesC)

    expect(splitD.rows).toHaveLength(30)
    expect(splitD.callerRow?.position).toBe(57)
    expect(splitC.rows).toHaveLength(40)
    expect(splitC.callerRow).toBeNull()
  })
})

describe('multiplayer divisão labels', () => {
  it.each([
    ['pt', 'Série A', 'Divisões', 'G4', 'Z6'],
    ['en', 'Division 1', 'Divisions', 'promotion zone', 'relegation zone'],
    ['es', 'División 1', 'Divisiones', 'zona de ascenso', 'zona de descenso'],
  ] as const)('names divisões and zones in %s', (lang, label, board, promotion, relegation) => {
    setLang(lang)

    expect(multiplayerSeriesLabel('A')).toBe(label)
    expect(multiplayerSeriesBoardLabel()).toBe(board)
    expect(multiplayerSeriesZoneLabel('promotion', 'B')).toBe(promotion)
    expect(multiplayerSeriesZoneLabel('relegation', 'B')).toBe(relegation)
  })

  it('names each zone with the spots of its divisão', () => {
    expect(['A', 'B', 'C'].map((series) => multiplayerSeriesZoneLabel('relegation', series as 'A'))).toEqual(['Z4', 'Z6', 'Z8'])
    expect(['B', 'C', 'D'].map((series) => multiplayerSeriesZoneLabel('promotion', series as 'B'))).toEqual(['G4', 'G6', 'G8'])
    // Every série keeps its size: the spots that go down equal the spots that come up.
    expect(MULTIPLAYER_SERIES_SPOTS.A.relegation).toBe(MULTIPLAYER_SERIES_SPOTS.B.promotion)
    expect(MULTIPLAYER_SERIES_SPOTS.B.relegation).toBe(MULTIPLAYER_SERIES_SPOTS.C.promotion)
    expect(MULTIPLAYER_SERIES_SPOTS.C.relegation).toBe(MULTIPLAYER_SERIES_SPOTS.D.promotion)
  })

  it('keeps the spots identical to multiplayer_series_rules()', () => {
    const migrations = readdirSync(resolve(__dirname, '../supabase/migrations')).filter((name) => name.endsWith('.sql')).sort()
    const latest = migrations
      .map((name) => readFileSync(resolve(__dirname, '../supabase/migrations', name), 'utf8'))
      .filter((sql) => sql.includes('function public.multiplayer_series_rules()'))
      .at(-1) ?? ''
    for (const series of ['A', 'B', 'C', 'D'] as const) {
      const { promotion, relegation } = MULTIPLAYER_SERIES_SPOTS[series]
      expect(latest).toMatch(new RegExp(`\\('${series}'::text, \\d, [^,]+, ${promotion}, ${relegation}\\)`))
    }
  })

  it('names Série D as the fourth division in English and Spanish', () => {
    setLang('en')
    expect(multiplayerSeriesLabel('D')).toBe('Division 4')
    setLang('es')
    expect(multiplayerSeriesLabel('D')).toBe('División 4')
  })

  it('writes the legend only for the zones the divisão has', () => {
    expect(multiplayerSeriesZoneRule('promotion', 'B')).toBe('G4: sobe pra Série A')
    expect(multiplayerSeriesZoneRule('relegation', 'B')).toBe('Z6: cai pra Série C')
    expect(multiplayerSeriesZoneRule('promotion', 'D', 9)).toBe('G8: sobe pra Série C (+9 vagas de quem zerou na Série C)')
    expect(multiplayerSeriesZoneRule('promotion', 'C', 1)).toBe('G6: sobe pra Série B (+1 vaga de quem zerou na Série B)')
    expect(multiplayerSeriesZoneRule('promotion', 'A')).toBeNull()
    expect(multiplayerSeriesZoneRule('relegation', 'D')).toBeNull()
    expect(multiplayerSeriesZeroPointsRule('A')).toBe('Sem pontos no fim: cai pra Série B')
    expect(multiplayerSeriesZeroPointsRule('D')).toBeNull()
    setLang('en')
    expect(multiplayerSeriesZoneRule('promotion', 'D', 2)).toBe('Promotion zone: up to Division 3 (+2 spots from players without points in Division 3)')
    expect(multiplayerSeriesZeroPointsRule('C')).toBe('No points at the end: down to Division 4')
  })

  it('writes the movement chip', () => {
    expect(multiplayerSeriesMovementLabel(standing({ movement: 'promoted', previousSeries: 'C' }))).toBe('subiu da Série C')
    expect(multiplayerSeriesMovementLabel(standing({ movement: 'relegated', previousSeries: 'A' }))).toBe('caiu da Série A')
    expect(multiplayerSeriesMovementLabel(standing({ movement: 'seeded' }))).toBe('série sorteada pela Temporada 3')
    expect(multiplayerSeriesMovementLabel(standing({ movement: 'seeded', seasonNumber: null }))).toBe('série sorteada')
    expect(multiplayerSeriesMovementLabel(standing({ movement: 'stayed' }))).toBe('se manteve na Série B')
    expect(multiplayerSeriesMovementLabel(standing({ movement: null }))).toBeNull()
    // Each draw moves a player one divisão, so a missing previous divisão comes from the rule.
    expect(multiplayerSeriesMovementLabel(standing({ movement: 'relegated', previousSeries: null }))).toBe('caiu da Série A')

    setLang('en')
    expect(multiplayerSeriesMovementLabel(standing({ movement: 'promoted', previousSeries: 'C' }))).toBe('up from Division 3')
    expect(multiplayerSeriesMovementLabel(standing({ movement: 'seeded' }))).toBe('seeded from Season 3')
    setLang('es')
    expect(multiplayerSeriesMovementLabel(standing({ movement: 'relegated', previousSeries: 'A' }))).toBe('bajó de la División 1')
  })

  it('writes the place of the caller', () => {
    expect(multiplayerSeriesPlaceLabel(standing())).toBe('Você está na Série B · 12º de 30')
    expect(multiplayerSeriesPlaceLabel(standing({ size: null }))).toBe('Você está na Série B · 12º')
    expect(multiplayerSeriesPlaceLabel(standing({ series: 'D', position: null, size: null }))).toBe('Você está na Série D')

    setLang('en')
    expect(multiplayerSeriesPlaceLabel(standing({ position: 12 }))).toBe('You are in Division 2 · 12th of 30')
    expect(multiplayerSeriesPlaceLabel(standing({ position: 1 }))).toBe('You are in Division 2 · 1st of 30')
    setLang('es')
    expect(multiplayerSeriesPlaceLabel(standing({ position: 3 }))).toBe('Estás en la División 2 · 3º de 30')
  })

  it('writes the zone line of the status card', () => {
    expect(multiplayerSeriesZoneLine(standing({ zone: 'promotion', position: 3 }))).toBe('G4: hoje você sobe pra Série A')
    expect(multiplayerSeriesZoneLine(standing({ zone: 'relegation', position: 28 }))).toBe('Z6: hoje você cai pra Série C')
    expect(multiplayerSeriesZoneLine(standing({ zone: 'relegation', position: 3, totalPoints: 0 }))).toBe('Sem pontos: hoje você cai pra Série C')
    expect(multiplayerSeriesZoneLine(standing({ series: 'C', pointsToPromotion: 5 }))).toBe('Faltam 5 pts pro G6')
    expect(multiplayerSeriesZoneLine(standing({ pointsToPromotion: 261 }))).toBe('Faltam 261 pts pro G4')
    expect(multiplayerSeriesZoneLine(standing({ pointsToPromotion: 1 }))).toBe('Falta 1 pt pro G4')
    expect(multiplayerSeriesZoneLine(standing({ series: 'A', position: 8 }))).toBe('Hoje você fica na Série A')
    expect(multiplayerSeriesZoneLine(standing())).toBeNull()
    expect(multiplayerSeriesZoneLine(standing({ series: 'D', position: null }))).toBeNull()

    setLang('en')
    expect(multiplayerSeriesZoneLine(standing({ zone: 'promotion', position: 3 }))).toBe('Promotion zone: today you go up to Division 1')
    expect(multiplayerSeriesZoneLine(standing({ pointsToPromotion: 12 }))).toBe('12 pts to reach the promotion zone')
    setLang('es')
    expect(multiplayerSeriesZoneLine(standing({ zone: 'relegation', position: 28 }))).toBe('Zona de descenso: hoy bajas a la División 3')
  })

  it('prints the last day of play as a Brasília date', () => {
    // Season 4 ends at 00:00 on 19/10 in Brasília, so 18/10 is its last day.
    expect(multiplayerSeasonLastDay('2026-10-19T03:00:00+00:00')).toBe('18/10')
    expect(multiplayerSeasonLastDay('2026-10-19T03:00:01Z')).toBe('19/10')
    expect(multiplayerSeasonLastDay('2026-10-19T03:00:00Z', 'short')).toBe('18 de out.')
    expect(multiplayerSeasonLastDay('not a date')).toBeNull()
    expect(multiplayerSeasonLastDay(null)).toBeNull()
    setLang('en')
    expect(multiplayerSeasonLastDay('2026-10-19T03:00:00+00:00')).toBe('10/18')
  })

  it('announces the next season only on the last day of play', () => {
    const end = '2026-10-19T03:00:00Z'
    expect(multiplayerSeasonTurnoverNote(end, 4, Date.parse('2026-10-18T03:00:00Z'))).toBe('a Temporada 5 começa amanhã')
    expect(multiplayerSeasonTurnoverNote(end, 4, Date.parse('2026-10-19T02:59:00Z'))).toBe('a Temporada 5 começa amanhã')
    expect(multiplayerSeasonTurnoverNote(end, null, Date.parse('2026-10-18T15:00:00Z'))).toBe('a nova temporada começa amanhã')
    expect(multiplayerSeasonTurnoverNote(end, 4, Date.parse('2026-10-18T02:59:00Z'))).toBeNull()
    expect(multiplayerSeasonTurnoverNote(end, 4, Date.parse('2026-10-19T03:00:00Z'))).toBeNull()
    expect(multiplayerSeasonTurnoverNote(null, 4, Date.parse('2026-10-18T15:00:00Z'))).toBeNull()
    setLang('en')
    expect(multiplayerSeasonTurnoverNote(end, 4, Date.parse('2026-10-18T15:00:00Z'))).toBe('Season 5 starts tomorrow')
  })
})

describe('divisão status', () => {
  const base = {
    series: 'B' as const, position: 3, size: 30, zone: null, movement: null, previousSeries: null,
    seasonNumber: 4, totalPoints: 10, pointsToPromotion: 12,
  }

  it('names the title, the zones and mid-table', () => {
    setLang('pt')
    expect(multiplayerSeriesStatusKind({ ...base, position: 1, zone: 'promotion' })).toBe('title')
    expect(multiplayerSeriesStatusKind({ ...base, zone: 'promotion' })).toBe('promotion')
    expect(multiplayerSeriesStatusKind({ ...base, position: 28, zone: 'relegation' })).toBe('relegation')
    expect(multiplayerSeriesStatusKind(base)).toBe('safe')
    expect(multiplayerSeriesStatusKind({ ...base, position: null })).toBeNull()
    // A leader without points has no title: the zero-points rule sends them down.
    expect(multiplayerSeriesStatusKind({ ...base, position: 1, zone: 'relegation', totalPoints: 0 })).toBe('relegation')
    expect(multiplayerSeriesStatusLabel('relegation')).toBe('▼ Descenso')
    expect(multiplayerSeriesPositionLabel(base)).toBe('3º de 30')
  })

  it('gives the leader the title line and the others the zone line', () => {
    setLang('pt')
    expect(multiplayerSeriesStatusLine({ ...base, series: 'A', position: 1, pointsToPromotion: null }))
      .toBe('Hoje o título da Série A é seu')
    expect(multiplayerSeriesStatusLine({ ...base, position: 1, zone: 'promotion' }))
      .toBe('Hoje o título da Série B é seu · G4: hoje você sobe pra Série A')
    expect(multiplayerSeriesStatusLine(base)).toBe('Faltam 12 pts pro G4')
    expect(multiplayerSeriesOrNull('C')).toBe('C')
    expect(multiplayerSeriesOrNull('E')).toBeNull()
  })
})
