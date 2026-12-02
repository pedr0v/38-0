import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { CLUBS, UFS, clubById, normalizeClubText, searchClubs } from '../src/data/clubs'

const ids = (query: string, limit?: number) => searchClubs(query, limit).map((club) => club.id)

describe('club list', () => {
  it('has unique kebab-case ids', () => {
    const all = CLUBS.map((club) => club.id)
    expect(new Set(all).size).toBe(all.length)
    for (const id of all) expect(id).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/)
    // The database check accepts the same format, up to 40 characters.
    for (const id of all) expect(id.length).toBeLessThanOrEqual(40)
  })

  it('has unique names, also without accents', () => {
    const names = CLUBS.map((club) => normalizeClubText(club.name))
    expect(new Set(names).size).toBe(names.length)
  })

  it('covers every UF and is sorted by name', () => {
    expect(new Set(CLUBS.map((club) => club.state))).toEqual(new Set(UFS))
    expect(UFS).toHaveLength(27)
    const sorted = [...CLUBS].sort((a, b) => normalizeClubText(a.name).localeCompare(normalizeClubText(b.name)))
    expect(CLUBS.map((club) => club.id)).toEqual(sorted.map((club) => club.id))
  })

  it('has the 20 Série A and 20 Série B clubs of 2026', () => {
    expect(CLUBS.filter((club) => club.tier === 'A')).toHaveLength(20)
    expect(CLUBS.filter((club) => club.tier === 'B')).toHaveLength(20)
    const dir = resolve(__dirname, '../src/data/squads/brasileirao2026')
    const squadClubs = readdirSync(dir)
      .filter((file) => file.endsWith('.json'))
      .map((file) => (JSON.parse(readFileSync(resolve(dir, file), 'utf8')) as { club: string }).club)
    expect(squadClubs).toHaveLength(20)
    for (const name of squadClubs) {
      const club = CLUBS.find((row) => row.name === name)
      expect(club?.tier, name).toBe('A')
    }
  })

  it('keeps the ids that other features depend on', () => {
    for (const id of ['flamengo', 'atletico-mg', 'athletico-pr', 'atletico-go', 'remo', 'sao-caetano']) {
      expect(clubById(id)?.id).toBe(id)
    }
    expect(clubById('nao-existe')).toBeNull()
    expect(clubById(null)).toBeNull()
  })
})

describe('searchClubs', () => {
  it('ignores accents and case', () => {
    expect(ids('sao paulo')[0]).toBe('sao-paulo')
    expect(ids('SÃO PAULO')[0]).toBe('sao-paulo')
    expect(ids('sao')[0]).toBe('sao-paulo')
    expect(ids('gremio')[0]).toBe('gremio')
    expect(ids('sao caetano')).toContain('sao-caetano')
  })

  it('tells the Atléticos apart', () => {
    expect(ids('atletico mg')[0]).toBe('atletico-mg')
    expect(ids('Atlético-MG')[0]).toBe('atletico-mg')
    expect(ids('athletico')[0]).toBe('athletico-pr')
    expect(ids('atletico go')[0]).toBe('atletico-go')
    const atleticos = ids('atletico')
    expect(atleticos.slice(0, 2)).toEqual(['atletico-mg', 'atletico-go'])
  })

  it('matches a short name and a UF word', () => {
    expect(ids('inter')[0]).toBe('internacional')
    expect(ids('vasco')[0]).toBe('vasco')
    expect(ids('america rn')[0]).toBe('america-rn')
    expect(ids('botafogo pb')[0]).toBe('botafogo-pb')
  })

  it('returns nothing for an empty or unknown query and honors the limit', () => {
    expect(ids('')).toEqual([])
    expect(ids('   ')).toEqual([])
    expect(ids('zzzzzz')).toEqual([])
    expect(ids('s', 5)).toHaveLength(5)
    expect(ids('s').length).toBeLessThanOrEqual(8)
  })
})
