import { describe, expect, it } from 'vitest'
import { shapeMultiplayerMedal } from '../src/multiplayerMedals'
import { scalarText } from '../src/scalarText'

describe('scalarText', () => {
  it('writes strings, numbers, booleans and bigints as String() does', () => {
    expect(scalarText('Liga')).toBe('Liga')
    expect(scalarText('')).toBe('')
    expect(scalarText(7)).toBe('7')
    expect(scalarText(0)).toBe('0')
    expect(scalarText(Number.NaN)).toBe('NaN')
    expect(scalarText(false)).toBe('false')
    expect(scalarText(12n)).toBe('12')
  })

  it('reads anything that is not a scalar as absent', () => {
    expect(scalarText(null)).toBeNull()
    expect(scalarText(undefined)).toBeNull()
    expect(scalarText({ pt: 'Liga' })).toBeNull()
    expect(scalarText(['a', 'b'])).toBeNull()
    expect(scalarText(Symbol('x'))).toBeNull()
    expect(scalarText(() => 'x')).toBeNull()
  })
})

describe('shapeMultiplayerMedal', () => {
  const row = {
    id: 'medal-1',
    medal_key: 'v3_champion',
    season_key: '2026-08-06',
    source_season_number: null,
    final_rank: 1,
    awarded_at: '2026-08-06T03:00:00Z',
    equipped: true,
  }

  it('keeps the text and the numbers the server sends', () => {
    expect(shapeMultiplayerMedal(row)).toEqual({
      id: 'medal-1',
      medalKey: 'v3_champion',
      seasonKey: '2026-08-06',
      sourceSeasonNumber: null,
      finalRank: 1,
      awardedAt: '2026-08-06T03:00:00Z',
      equipped: true,
    })
    expect(shapeMultiplayerMedal({ ...row, id: 42 })).toMatchObject({ id: '42' })
  })

  it('falls back for a field of the wrong shape instead of writing "[object Object]"', () => {
    expect(shapeMultiplayerMedal({ ...row, id: {}, medal_key: { key: 'x' }, season_key: [], awarded_at: {} })).toMatchObject({
      id: '',
      medalKey: 'unknown',
      seasonKey: '',
      awardedAt: '',
    })
  })
})
