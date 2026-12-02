// Identity overlay of catalog revision D (src/data/v8-sudamericana-expansion/identity.json), written by
// scripts/sudamericana-expansion-identity.mjs from the reviewed delta of the expansion
// (data-sources/homonyms/sudamericana-activation.json and .md) over A's map. It checks the decided pairs
// on the real draft predicate (unmocked, with revision D), that the overlay keeps every person A
// already split, and that A, B, C and v7 draft exactly as they would without it.
import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { loadGameSquads } from '../scripts/gameSquads.mjs'
import { renderSudamericanaExpansionIdentity, SUDAMERICANA_EXPANSION_IDENTITY_FILE } from '../scripts/sudamericana-expansion-identity.mjs'
import { getPool, loadPool } from '../src/data/squads'
import type { Squad } from '../src/data/types'
import {
  BUNDESLIGA_HISTORY_CATALOG_REVISION as C,
  LEGACY_CATALOG_REVISION as A,
  POSITION_CATALOG_REVISION as B,
  SUDAMERICANA_EXPANSION_CATALOG_REVISION as D,
} from '../supabase/functions/_shared/catalogRevision'

type Draft = typeof import('../src/engine/draft')
type Identity = { name: string; squadId: string }
type Groups = Record<string, string[][]>
type Aliases = Record<string, Record<string, Identity>>

const ROOT = new URL('..', import.meta.url).pathname
const read = <T>(path: string): T => JSON.parse(readFileSync(new URL(`../${path}`, import.meta.url), 'utf8'))
const norm = (name: string) => name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim()
const overlay = read<{ groups: Groups; aliases: Aliases }>(SUDAMERICANA_EXPANSION_IDENTITY_FILE)
const aGroups = read<Groups>('src/data/v8-legacy/homonyms.json')
const sharedAliases = read<Aliases>('src/data/playerAliases.json')
const additions = read<Squad[]>('src/data/v8-sudamericana-expansion/sudamericana.json')
const legacyCopies = ['argentina', 'bundesliga', 'ligamx', 'ligue1', 'mls', 'seriea'].flatMap((league) => read<Squad[]>(`src/data/v8-legacy/${league}.json`))
// Every copy of every squad: the live chunks with the inline Champions, A's frozen copies of the six
// position leagues, and D's additions.
const catalog: Squad[] = [
  ...loadGameSquads(ROOT).map(({ squad }: { squad: Squad }) => squad),
  ...legacyCopies,
  ...additions,
]
const copies = new Map<string, Squad[]>()
for (const squad of catalog) copies.set(squad.id, [...(copies.get(squad.id) ?? []), squad])

function p(squadId: string, name: string): Identity {
  const found = (copies.get(squadId) ?? []).some((squad) => squad.players.some((player) => player.name === name))
  expect(found, `${squadId}: ${name}`).toBe(true)
  return { name, squadId }
}

// [candidate, existing, same person under D].
type Case = [Identity, Identity, boolean]
const same = (a: Identity, b: Identity): Case => [a, b, true]
const apart = (a: Identity, b: Identity): Case => [a, b, false]

const CASES: Record<string, Case[]> = {
  // The review of #352: the naive projection (a new group per person) let these play twice.
  'the four people of the #352 review, one person each': [
    same(p('2026-atletico-mg-sula', 'Dudu'), p('2026-atletico-mg', 'Dudu')),
    same(p('2026-atletico-mg-sula', 'Dudu'), p('2025-atletico-mg-sula', 'Dudu')),
    apart(p('2026-atletico-mg-sula', 'Dudu'), p('2022-atletico-goianiense-sula', 'Dudu')),
    apart(p('2022-atletico-goianiense-sula', 'Dudu'), p('2016-palmeiras', 'Dudu')),
    same(p('2013-sao-paulo-sula', 'Wellington'), p('2012-sao-paulo-sula', 'Wellington')),
    same(p('2013-sao-paulo-sula', 'Wellington'), p('2018-athletico-pr-sula', 'Wellington')),
    apart(p('2013-sao-paulo-sula', 'Wellington'), p('2004-internacional-sula', 'Wellington')),
    same(p('2019-atletico-mg-sula', 'Luan'), p('2013-atletico-mg-lib', 'Luan')),
    apart(p('2019-atletico-mg-sula', 'Luan'), p('2010-palmeiras-sula', 'Luan')),
    same(p('2006-athletico-pr-sula', 'Fabrício'), p('2005-athletico-pr-lib-vice', 'Fabrício')),
    apart(p('2006-athletico-pr-sula', 'Fabrício'), p('2010-palmeiras-sula', 'Fabrício')),
    same(p('2013-sao-paulo-sula', 'Fabrício'), p('2009-cruzeiro-lib-vice', 'Fabrício')),
  ],
  'Jádson, Marlon, Pedrinho, Douglas, Cássio': [
    same(p('2013-sao-paulo-sula', 'Jádson'), p('2012-sao-paulo-sula', 'Jadson')),
    same(p('2019-corinthians-sula', 'Jádson'), p('2017-corinthians', 'Jadson')),
    apart(p('2013-sao-paulo-sula', 'Jádson'), p('2018-fluminense-sula', 'Jádson')),
    apart(p('2012-sao-paulo-sula', 'Jadson'), p('2020-bahia-sula', 'Jádson')),
    same(p('2018-fluminense-sula', 'Jádson'), p('2020-bahia-sula', 'Jádson')),
    same(p('2018-fluminense-sula', 'Marlon'), p('2024-cruzeiro-sula', 'Marlon')),
    apart(p('2018-fluminense-sula', 'Marlon'), p('2023-america-mg-sula', 'Marlon')),
    same(p('2023-america-mg-sula', 'Pedrinho'), p('2021-red-bull-bragantino-sula', 'Pedrinho')),
    apart(p('2023-america-mg-sula', 'Pedrinho'), p('2021-athletico-pr-sula', 'Pedrinho')),
    same(p('2013-sao-paulo-sula', 'Douglas'), p('2012-sao-paulo-sula', 'Douglas')),
    same(p('2013-sao-paulo-sula', 'Douglas'), p('2010-goias-sula', 'Douglas')),
    apart(p('2013-sao-paulo-sula', 'Douglas'), p('2011-vasco-da-gama-sula', 'Douglas')),
    apart(p('2021-red-bull-bragantino-sula', 'Júlio César'), p('2018-fluminense-sula', 'Júlio César')),
    same(p('2019-corinthians-sula', 'Cássio'), p('2024-cruzeiro-sula', 'Cássio')),
  ],
  'namesakes inside one staged squad or club (distinct Transfermarkt/oGol ids)': [
    apart(p('2009-cerro-porteno-sula', 'Jorge Daniel Núñez'), p('2009-cerro-porteno-sula', 'Jorge Martín Núñez')),
    apart(p('2021-penarol-sula', 'Agustín Álvarez Martínez'), p('2021-penarol-sula', 'Agustín Álvarez Wallace')),
    apart(p('2007-millonarios-sula', 'Carlos Palacios'), p('2026-boca-juniors-sula', 'Carlos Palacios')),
    apart(p('2007-millonarios-sula', 'Gonzalo Martínez'), p('2015-river-plate-sula', 'Gonzalo Martínez')),
  ],
  // The lead's gate on #358: TM 333760 is Estudiantes 2023 and Monterrey 2025; Toluca 2023 is TM
  // 854360, another person; River Plate (URU) 2009 is TM 74265.
  'Jorge Rodríguez: Estudiantes 2023 and Monterrey 2025 are one person, Toluca and River (URU) others': [
    same(p('2023-estudiantes-de-la-plata-sula', 'Jorge Rodríguez'), p('2025-monterrey', 'Jorge Rodríguez')),
    apart(p('2023-estudiantes-de-la-plata-sula', 'Jorge Rodríguez'), p('2023-toluca', 'Jorge Rodríguez')),
    apart(p('2025-monterrey', 'Jorge Rodríguez'), p('2023-toluca', 'Jorge Rodríguez')),
    apart(p('2009-river-plate-uru-sula', 'Jorge Rodríguez'), p('2023-estudiantes-de-la-plata-sula', 'Jorge Rodríguez')),
    apart(p('2009-river-plate-uru-sula', 'Jorge Rodríguez'), p('2023-toluca', 'Jorge Rodríguez')),
  ],
  'one person written in two ways (aliases of the pool)': [
    same(p('1999-talleres-de-cordoba-conmebol', 'Sebastian Flores'), p('1998-rosario-central-conmebol', 'Sebastián Flores Coronel')),
    same(p('1999-talleres-de-cordoba-conmebol', 'Astudillo'), p('2002-san-lorenzo-de-almagro-lib', 'Rodrigo Astudillo')),
    same(p('2005-universidad-catolica-sula', 'Darío Conca'), p('2009-fluminense-sula', 'Conca')),
    same(p('2010-ldu-quito-sula', 'Juan Salgueiro'), p('2008-estudiantes-de-la-plata-sula', 'Juan Manuel Salgueiro')),
    same(p('2015-river-plate-sula', 'Éder Balanta'), p('2014-river-plate-lib', 'Éder Álvarez Balanta')),
    same(p('2010-ldu-quito-sula', 'Miler Bolaños'), p('2009-ldu-quito-lib', 'Miller Bolaños')),
    same(p('2017-junior-sula', 'Rafael Pérez'), p('2018-junior-sula', 'Rafa Pérez')),
    // The natural spelling already reaches the pool copy (no alias needed).
    same(p('2010-ldu-quito-sula', 'Hernán Barcos'), p('2011-ldu-quito-sula', 'Hernán Barcos')),
    same(p('2013-sao-paulo-sula', 'Ganso'), p('2012-sao-paulo-sula', 'Ganso')),
  ],
  'unplaced: still the same as every namesake (the safe side)': [
    same(p('2003-sao-paulo-sula', 'Souza'), p('2014-sao-paulo-sula', 'Souza')),
    same(p('2003-sao-paulo-sula', 'Souza'), p('2008-gremio-vice', 'Souza')),
  ],
}
const ALL_CASES = Object.values(CASES).flat()
const pairKey = (a: Identity, b: Identity) => `${a.squadId}:${a.name} | ${b.squadId}:${b.name}`

let draft: Draft
let pool: Squad[]
const poolIds = () => new Set(pool.map((squad) => squad.id))

beforeAll(async () => {
  draft = await import('../src/engine/draft')
  await loadPool('sudamericana', false, 8, D)
  pool = getPool('sudamericana', false, 8, D)
})

afterAll(() => {
  vi.doUnmock('../src/data/v8-sudamericana-expansion/identity.json')
  vi.resetModules()
})

async function draftWithEmptyOverlay(): Promise<Draft> {
  vi.resetModules()
  vi.doMock('../src/data/v8-sudamericana-expansion/identity.json', () => ({ default: { groups: {}, aliases: {} } }))
  try {
    return await import('../src/engine/draft')
  } finally {
    vi.doUnmock('../src/data/v8-sudamericana-expansion/identity.json')
  }
}

// Every ordered pair of a pool whose canonical key can match under A or D: same written key, or one
// side redirected onto the other's key by a shared alias or an alias of the overlay.
function pairsOf(squads: readonly Squad[]): [Identity, Identity][] {
  const buckets = new Map<string, Identity[]>()
  for (const squad of squads) {
    for (const { name } of squad.players) {
      const key = norm(name)
      const keys = new Set([key])
      for (const aliases of [sharedAliases, overlay.aliases]) {
        const target = Object.hasOwn(aliases, squad.id) && Object.hasOwn(aliases[squad.id], key) ? aliases[squad.id][key] : null
        if (target) keys.add(norm(target.name))
      }
      for (const k of keys) buckets.set(k, [...(buckets.get(k) ?? []), { name, squadId: squad.id }])
    }
  }
  const seen = new Set<string>()
  const pairs: [Identity, Identity][] = []
  for (const players of buckets.values()) {
    for (const a of players) {
      for (const b of players) {
        if (a.squadId === b.squadId && a.name === b.name) continue
        const key = pairKey(a, b)
        if (seen.has(key)) continue
        seen.add(key)
        pairs.push([a, b])
      }
    }
  }
  return pairs
}

describe('revision D identities (Sudamericana expansion)', () => {
  // Skipped in the public repository: it reads the private source corpus (data-sources/ or data-staging/).
  it.skip('is the reviewed delta over A, as the script writes it', () => {
    expect(readFileSync(new URL(`../${SUDAMERICANA_EXPANSION_IDENTITY_FILE}`, import.meta.url), 'utf8')).toBe(renderSudamericanaExpansionIdentity(ROOT))
    expect(pool).toHaveLength(117)
  })

  for (const [title, cases] of Object.entries(CASES)) {
    it(`decides ${title} in both pick orders`, () => {
      for (const [a, b, expected] of cases) {
        expect(draft.samePersonInDraft(a, b, 8, D), pairKey(a, b)).toBe(expected)
        expect(draft.samePersonInDraft(b, a, 8, D), pairKey(b, a)).toBe(expected)
      }
    })
  }

  it('never splits a person of A and only adds squads that write the name', () => {
    for (const [key, groups] of Object.entries(overlay.groups)) {
      const members = groups.flat()
      expect(new Set(members).size, `${key}: a squad in two groups`).toBe(members.length)
      const base = Object.hasOwn(aGroups, key) ? aGroups[key] : []
      const hosts = base.map((group) => groups.findIndex((candidate) => group.every((id) => candidate.includes(id))))
      hosts.forEach((host, i) => expect(host, `${key}: A group ${i} is split`).toBeGreaterThanOrEqual(0))
      expect(new Set(hosts).size, `${key}: two A groups merged`).toBe(hosts.length)
      for (const id of members) {
        const written = (copies.get(id) ?? []).some((squad) => squad.players.some(({ name }) => norm(name) === key))
        expect(written, `${key}: ${id} has no player of that name`).toBe(true)
      }
    }
  })

  // An alias only matters if it reaches a copy of the same person inside D's pool (Salgueiro and
  // Balanta point at squads of the libertadores chunk): D's pool is pinned in
  // tests/sudamericana-expansion-catalog.test.ts.
  it('aliases a staged spelling onto a real entry of D\'s pool, never onto another alias', () => {
    expect(Object.values(overlay.aliases).reduce((n, names) => n + Object.keys(names).length, 0)).toBe(7)
    for (const [squadId, names] of Object.entries(overlay.aliases)) {
      expect(additions.some((squad) => squad.id === squadId), squadId).toBe(true)
      for (const [key, target] of Object.entries(names)) {
        const written = (copies.get(squadId) ?? []).some((squad) => squad.players.some(({ name }) => norm(name) === key))
        expect(written, `${squadId}: ${key}`).toBe(true)
        p(target.squadId, target.name)
        // The alias reaches a copy of D's pool: its target, or a pool squad writing the target's name.
        expect(poolIds().has(squadId), `${squadId} in D's pool`).toBe(true)
        const reached = pool.some((squad) => squad.id !== squadId && squad.players.some(({ name }) => norm(name) === norm(target.name)))
        expect(reached, `${squadId}: ${key} -> ${target.squadId} reaches no squad of D's pool`).toBe(true)
        expect(norm(target.name)).not.toBe(key)
        expect(Object.hasOwn(overlay.aliases[target.squadId] ?? {}, norm(target.name)), `${target.squadId}: chained alias`).toBe(false)
        expect(Object.hasOwn(sharedAliases[target.squadId] ?? {}, norm(target.name)), `${target.squadId}: chained alias`).toBe(false)
      }
    }
  })

  it('keeps A, B, C and v7 as they are with or without the overlay; an empty overlay is A', async () => {
    const pairs = pairsOf(catalog.filter((squad, at, all) => all.findIndex((other) => other.id === squad.id) === at))
    expect(pairs.length).toBeGreaterThan(100_000)
    const answers = (module: Draft, engineVersion: number, revision?: string) => pairs.map(([a, b]) => module.samePersonInDraft(a, b, engineVersion, revision))
    const empty = await draftWithEmptyOverlay()
    for (const [engineVersion, revision] of [[8, A], [8, B], [8, C], [8, undefined], [7, undefined]] as const) {
      expect(answers(draft, engineVersion, revision), `${engineVersion} ${revision}`).toEqual(answers(empty, engineVersion, revision))
    }
    expect(answers(empty, 8, D)).toEqual(answers(draft, 8, A))
  }, 120_000)

  it('changes, inside D\'s pool, only pairs with a staged squad or with the reviewed Jorge Rodríguez', async () => {
    const pairs = pairsOf(pool)
    const staged = new Set(additions.map((squad) => squad.id))
    const flipped = pairs.filter(([a, b]) => draft.samePersonInDraft(a, b, 8, D) !== draft.samePersonInDraft(a, b, 8, A))
    expect(flipped.length).toBeGreaterThan(0)
    for (const [a, b] of flipped) {
      expect(staged.has(a.squadId) || staged.has(b.squadId), pairKey(a, b)).toBe(true)
    }
    // A pair of two of A's 48 finalists is answered as A answers it.
    const published = pairs.filter(([a, b]) => !staged.has(a.squadId) && !staged.has(b.squadId))
    expect(published.length).toBeGreaterThan(100)
    for (const [a, b] of published) expect(draft.samePersonInDraft(a, b, 8, D), pairKey(a, b)).toBe(draft.samePersonInDraft(a, b, 8, A))
  })

  it('red check: without the overlay the reviewed decisions go back to A', async () => {
    const empty = await draftWithEmptyOverlay()
    const back = ALL_CASES.filter(([a, b, expected]) => empty.samePersonInDraft(a, b, 8, D) !== expected)
    // Dudu, Wellington, Luan and Fabrício (one person each) are blocked by A too only when their
    // published copy and the staged one share no group: A leaves the staged copy out of every group.
    expect(back.length).toBeGreaterThanOrEqual(10)
    expect(back.map(([a, b]) => pairKey(a, b))).toContain(pairKey(p('2023-estudiantes-de-la-plata-sula', 'Jorge Rodríguez'), p('2023-toluca', 'Jorge Rodríguez')))
    for (const [a, b, expected] of ALL_CASES) expect(draft.samePersonInDraft(a, b, 8, D), pairKey(a, b)).toBe(expected)
  })
})
