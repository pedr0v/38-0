import { describe, expect, it } from 'vitest'

import { SQUADS } from '../src/data/squadsData.brasileirao2026'
import type { LocalizedText } from '../src/data/types'
import { CLIENT_BUILD_ID } from '../src/clientBuild'
import { MULTIPLAYER_ROLLOUT_ENGINE_FINGERPRINTS } from '../src/engine/engineCompatibility'

const LANGS = ['pt', 'en', 'es'] as const
const POSITIONS = new Set(['CA', 'GOL', 'LD', 'LE', 'MEI', 'PD', 'PE', 'VOL', 'ZAG'])
const ROLES = new Set(['titular', 'rodizio', 'reserva'])

function normalizedName(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

function playerNames(squadId: string): Set<string> {
  const squad = SQUADS.find((candidate) => candidate.id === squadId)
  expect(squad, squadId).toBeDefined()
  return new Set(squad!.players.map((player) => normalizedName(player.name)))
}

function localizedValue(text: LocalizedText | undefined, lang: typeof LANGS[number]): string | undefined {
  return typeof text === 'string' ? text : text?.[lang]
}

describe('Brasileirão 2026 roster snapshot', () => {
  it('gates the coordinated client rollout and bridges deployed multiplayer fingerprints', () => {
    expect(CLIENT_BUILD_ID).toBe('2026-10-02.1')
    expect(MULTIPLAYER_ROLLOUT_ENGINE_FINGERPRINTS).toContain(
      '4b540e7aca360a0adfd549b6ff59c32ba83424c073504afc81457d65665536ce',
    )
  })

  it('keeps the August 22 pool complete, balanced and trilingual', () => {
    expect(SQUADS).toHaveLength(20)
    expect(SQUADS.reduce((total, squad) => total + squad.players.length, 0)).toBe(518)

    for (const squad of SQUADS) {
      expect(squad.players.length, squad.id).toBeGreaterThanOrEqual(25)
      expect(squad.players.length, squad.id).toBeLessThanOrEqual(26)
      expect(squad.players.filter((player) => player.facts.role === 'titular'), squad.id).toHaveLength(11)
      expect(squad.players.filter((player) => player.pos.includes('GOL')).length, squad.id).toBeGreaterThanOrEqual(2)

      const names = squad.players.map((player) => normalizedName(player.name))
      expect(new Set(names).size, `${squad.id} duplicate player`).toBe(names.length)

      for (const lang of LANGS) {
        expect(localizedValue(squad.curiosity, lang)?.trim(), `${squad.id} curiosity ${lang}`).toBeTruthy()
      }

      for (const player of squad.players) {
        expect(player.overall, `${squad.id} ${player.name}`).toBeGreaterThanOrEqual(64)
        expect(player.overall, `${squad.id} ${player.name}`).toBeLessThanOrEqual(86)
        expect(ROLES.has(player.facts.role), `${squad.id} ${player.name}`).toBe(true)
        expect(player.pos.every((position) => POSITIONS.has(position)), `${squad.id} ${player.name}`).toBe(true)
        for (const lang of LANGS) {
          expect(localizedValue(player.facts.legado, lang)?.trim(), `${squad.id} ${player.name} legado ${lang}`).toBeTruthy()
        }
      }
    }
  })

  it('places the principal August transfers at their current CBF clubs', () => {
    const moves = [
      ['Alexander Barboza', '2026-palmeiras', '2026-botafogo'],
      ['Jefferson Savarino', '2026-fluminense', '2026-botafogo'],
      ['Tiago Volpi', '2026-red-bull-bragantino', '2026-gremio'],
      ['Zé Ivaldo', '2026-remo', '2026-santos'],
      ['Cauly', '2026-sao-paulo', '2026-bahia'],
      ['Keiller', '2026-coritiba', '2026-internacional'],
      ['Matheus Cunha', '2026-internacional', '2026-cruzeiro'],
    ] as const

    for (const [name, destination, origin] of moves) {
      expect(playerNames(destination), `${name} destination`).toContain(normalizedName(name))
      expect(playerNames(origin), `${name} origin`).not.toContain(normalizedName(name))
    }
  })

  it('retains the published Arthur Melo duel without treating him as current', () => {
    const gremio = SQUADS.find((candidate) => candidate.id === '2026-gremio')!
    const arthur = gremio.players.find((player) => player.name === 'Arthur Melo')

    expect(arthur).toMatchObject({ pos: ['VOL'], overall: 76, facts: { role: 'reserva' } })
    expect(localizedValue(arthur!.facts.legado, 'pt')).toContain('duelo histórico')
  })
})
