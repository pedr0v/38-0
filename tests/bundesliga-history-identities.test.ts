// Identity overlay of catalog revision C (src/data/v8-bundesliga-history/identity.json), reviewed in
// data-sources/bundesliga/history-identity-audit.md ("Mapa da revisão C"). It checks the decided
// pairs on the real draft predicate, that the overlay keeps every person B already split, and that A
// and B draft exactly as they would with an empty overlay.
import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { loadGameSquads } from '../scripts/gameSquads.mjs'
import { getPool, loadPool } from '../src/data/squads'
import type { Squad } from '../src/data/types'
import {
  BUNDESLIGA_HISTORY_CATALOG_REVISION as C,
  LEGACY_CATALOG_REVISION as A,
  POSITION_CATALOG_REVISION as B,
} from '../supabase/functions/_shared/catalogRevision'

type Draft = typeof import('../src/engine/draft')
type Identity = { name: string; squadId: string }
type Groups = Record<string, string[][]>
type Aliases = Record<string, Record<string, Identity>>

const read = <T>(path: string): T => JSON.parse(readFileSync(new URL(`../${path}`, import.meta.url), 'utf8'))
const norm = (name: string) => name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim()
const overlay = read<{ groups: Groups; aliases: Aliases }>('src/data/v8-bundesliga-history/identity.json')
const bGroups = read<Groups>('src/data/homonyms.json')
const bAliases = read<Aliases>('src/data/playerAliases.json')
const staged = read<Squad[]>('src/data/v8-bundesliga-history/bundesliga.json')
// Every copy of every squad: the live chunks with the inline Champions, plus C's German history.
const catalog: Squad[] = [
  ...loadGameSquads(new URL('..', import.meta.url).pathname).map(({ squad }: { squad: Squad }) => squad),
  ...staged,
]
const copies = new Map<string, Squad[]>()
for (const squad of catalog) copies.set(squad.id, [...(copies.get(squad.id) ?? []), squad])

function p(squadId: string, name: string): Identity {
  const found = (copies.get(squadId) ?? []).some((squad) => squad.players.some((player) => player.name === name))
  expect(found, `${squadId}: ${name}`).toBe(true)
  return { name, squadId }
}

// [candidate, existing, same person under C, true when B answers the opposite (a C-only decision)].
type Case = [Identity, Identity, boolean, boolean]
const same = (a: Identity, b: Identity, cOnly = false): Case => [a, b, true, cOnly]
const apart = (a: Identity, b: Identity, cOnly = false): Case => [a, b, false, cOnly]

const CASES: Record<string, Case[]> = {
  'Schumacher: Harald is the active Harald, Anton is another person': [
    same(p('1978-1-fc-koln', 'Harald Schumacher'), p('1982-west-germany', 'Harald Schumacher')),
    same(p('1996-borussia-dortmund', 'Harald Schumacher'), p('1980-west-germany', 'Harald Schumacher')),
    same(p('1982-1-fc-koln', 'Harald Schumacher'), p('1986-west-germany', 'Harald Schumacher')),
    same(p('1964-1-fc-koln', 'Anton Schumacher'), p('1965-1-fc-koln', 'Anton Schumacher')),
    apart(p('1964-1-fc-koln', 'Anton Schumacher'), p('1982-1-fc-koln', 'Harald Schumacher')),
    apart(p('1965-1-fc-koln', 'Anton Schumacher'), p('1982-west-germany', 'Harald Schumacher')),
  ],
  'namesakes inside the batch (distinct TM ids)': [
    apart(p('1982-1-fc-koln', 'Frank Hartmann'), p('1986-bayern-munich', 'Frank Hartmann'), true),
    apart(p('1968-1-fc-nurnberg', 'Heinz Müller'), p('2011-mainz-05', 'Heinz Müller'), true),
    apart(p('2000-spvgg-unterhaching', 'Matthias Zimmermann'), p('2012-borussia-monchengladbach', 'Matthias Zimmermann'), true),
  ],
  'reviewed links to B groups': [
    same(p('1993-bayern-munich', 'Jorginho'), p('2000-vasco', 'Jorginho')),
    same(p('1994-bayern-munich', 'Jorginho'), p('1994-brazil', 'Jorginho')),
    apart(p('1993-bayern-munich', 'Jorginho'), p('2019-chelsea', 'Jorginho'), true),
    same(p('1995-borussia-dortmund', 'Júlio César'), p('1993-juventus', 'Julio Cesar')),
    apart(p('1996-borussia-dortmund', 'Júlio César'), p('2010-inter-milan', 'Julio Cesar'), true),
    apart(p('1993-juventus', 'Julio Cesar'), p('2011-corinthians', 'Júlio César'), true),
    same(p('2009-tsg-hoffenheim', 'Fabrício'), p('2009-flamengo', 'Fabrício')),
    apart(p('2009-tsg-hoffenheim', 'Fabrício'), p('2009-cruzeiro-lib-vice', 'Fabrício'), true),
    same(p('2009-tsg-hoffenheim', 'Carlos Eduardo'), p('2007-gremio-lib-vice', 'Carlos Eduardo')),
    same(p('2009-tsg-hoffenheim', 'Carlos Eduardo'), p('2013-flamengo-cdb', 'Carlos Eduardo')),
    apart(p('2009-tsg-hoffenheim', 'Carlos Eduardo'), p('2009-fluminense-sula', 'Carlos Eduardo'), true),
    same(p('2005-bayern-munich', 'Lúcio'), p('2002-brazil', 'Lúcio')),
    apart(p('2006-bayern-munich', 'Lúcio'), p('2007-gremio-lib-vice', 'Lúcio'), true),
    same(p('1999-bayer-leverkusen', 'Zé Roberto'), p('1998-brazil', 'Zé Roberto')),
    same(p('2006-bayern-munich', 'Zé Roberto'), p('2008-bayern-munich', 'Zé Roberto')),
    apart(p('2003-bayern-munich', 'Zé Roberto'), p('2009-flamengo', 'Zé Roberto'), true),
    same(p('2007-schalke-04', 'Rafinha'), p('2019-flamengo', 'Rafinha')),
    same(p('2014-bayern-munich', 'Rafinha'), p('2015-bayern-munich', 'Rafinha')),
    apart(p('2014-bayern-munich', 'Rafinha'), p('2012-fluminense', 'Rafinha'), true),
    same(p('1999-bayer-leverkusen', 'Emerson'), p('1996-gremio', 'Emerson')),
    apart(p('2000-bayer-leverkusen', 'Emerson'), p('2019-chelsea', 'Emerson'), true),
    // Aílton (TM 516) fits no B group: he stays out of the groups and blocks every Aílton.
    same(p('2004-werder-bremen', 'Aílton'), p('1996-gremio', 'Ailton')),
    same(p('2006-hamburger-sv', 'Aílton'), p('2005-pumas-unam-sula', 'Aílton')),
  ],
  'one person written in two ways': [
    same(p('2005-schalke-04', 'Hamit Altintop'), p('2008-bayern-munich', 'Hamit Altıntop'), true),
    same(p('2007-schalke-04', 'Hamit Altintop'), p('2008-turkey', 'Hamit Altıntop'), true),
    same(p('2007-schalke-04', 'Halil Altintop'), p('2010-schalke-04', 'Halil Altıntop'), true),
    same(p('2015-fc-augsburg', 'Halil Altintop'), p('2010-schalke-04', 'Halil Altıntop'), true),
    same(p('2014-bayern-munich', 'Thiago Alcántara'), p('2015-bayern-munich', 'Thiago'), true),
    same(p('2020-bayern-munich', 'Thiago Alcantara'), p('2019-bayern-munich', 'Thiago'), true),
    same(p('2016-spain', 'Thiago'), p('2014-bayern-munich', 'Thiago Alcántara'), true),
    same(p('2017-bayern-munich', 'Thiago'), p('2018-bayern-munich', 'Thiago')),
    same(p('1959-eintracht-frankfurt', 'Richard Kreß'), p('1960-eintracht-frankfurt', 'Richard Kress'), true),
    same(p('1995-borussia-dortmund', 'Karl-Heinz Riedle'), p('1997-borussia-dortmund', 'Karlheinz Riedle'), true),
    same(p('1988-werder-bremen', 'Karl-Heinz Riedle'), p('1990-west-germany', 'Karl-Heinz Riedle')),
    same(p('1976-borussia-monchengladbach', 'Frank Schäffer'), p('1975-borussia-monchengladbach', 'Frank Schafer'), true),
    same(p('1978-borussia-monchengladbach', 'Frank Schäffer'), p('1979-borussia-monchengladbach', 'Frank Schaffer')),
    same(p('1976-borussia-monchengladbach', "Karl Del'Haye"), p('1977-borussia-monchengladbach', "Calle Del'Haye"), true),
    same(p('1981-bayern-munich', "Karl Del'Haye"), p('1975-borussia-monchengladbach', "Calle Del'Haye"), true),
    same(p('1972-bayern-munich', 'Uli Hoeneß'), p('1975-bayern-munich', 'Uli Hoeness'), true),
    same(p('1985-bayern-munich', 'Dieter Hoeneß'), p('1982-bayern-munich', 'Dieter Hoeness'), true),
    same(p('1988-bayern-munich', 'Hansi Flick'), p('1987-bayern-munich', 'Hans-Dieter Flick'), true),
    same(p('1973-bayern-munich', 'Willi Hoffmann'), p('1974-bayern-munich', 'Wilhelm Hoffmann'), true),
    same(p('1969-bayern-munich', 'Georg Schwarzenbeck'), p('1976-bayern-munich', 'Hans-Georg Schwarzenbeck'), true),
    same(p('1985-bayern-munich', 'Søren Lerby'), p('1988-psv-eindhoven', 'Soren Lerby'), true),
    same(p('2007-schalke-04', 'Peter Løvenkrands'), p('2010-newcastle-united', 'Peter Lovenkrands'), true),
    same(p('2009-tsg-hoffenheim', 'Pascal Groß'), p('2026-germany', 'Pascal Gross'), true),
    same(p('1991-1-fc-kaiserslautern', 'Bjarne Goldbaek'), p('denmark-1998', 'Bjarne Goldbæk'), true),
    same(p('1903-vfb-leipzig', 'Adalbert Friedrich'), p('1913-vfb-leipzig', 'Adalbert Friedrich')),
  ],
  'different people with close names': [
    apart(p('1985-bayern-munich', 'Michael Rummenigge'), p('1981-bayern-munich', 'Karl-Heinz Rummenigge')),
    apart(p('1986-bayern-munich', 'Michael Rummenigge'), p('1982-bayern-munich', 'Karl-Heinz Rummenigge')),
    apart(p('2001-schalke-04', 'Andreas Möller'), p('1997-schalke-04', 'Andreas Muller')),
    apart(p('2007-schalke-04', 'Hamit Altintop'), p('2007-schalke-04', 'Halil Altintop')),
    apart(p('2008-bayern-munich', 'Hamit Altıntop'), p('2015-fc-augsburg', 'Halil Altintop')),
    apart(p('2017-flamengo-sula', 'Thiago'), p('2015-bayern-munich', 'Thiago'), true),
    apart(p('2017-flamengo-sula', 'Thiago'), p('2014-bayern-munich', 'Thiago Alcántara')),
    apart(p('1978-borussia-monchengladbach', 'Winfried Schäfer'), p('1975-borussia-monchengladbach', 'Frank Schafer')),
    apart(p('1978-borussia-monchengladbach', 'Winfried Schäfer'), p('1976-borussia-monchengladbach', 'Frank Schäffer')),
    apart(p('1992-vfb-stuttgart', 'Fritz Walter'), p('1954-west-germany', 'Fritz Walter'), true),
    apart(p('1998-1-fc-kaiserslautern', 'Lajos Szűcs'), p('1972-hungary', 'Lajos Szűcs'), true),
    apart(p('1998-1-fc-kaiserslautern', 'Ratinho'), p('1973-sao-paulo-vice', 'Ratinho'), true),
  ],
}
const ALL_CASES = Object.values(CASES).flat()

const pairKey = (a: Identity, b: Identity) => `${a.squadId}:${a.name} | ${b.squadId}:${b.name}`

// The decisions that change a pair of C's own pool (the others name a squad outside the Bundesliga).
const POOL_FLIPS = (() => {
  const unordered: [Identity, Identity][] = [
    [{ squadId: '1982-1-fc-koln', name: 'Frank Hartmann' }, { squadId: '1986-bayern-munich', name: 'Frank Hartmann' }],
    [{ squadId: '1968-1-fc-nurnberg', name: 'Heinz Müller' }, { squadId: '2011-mainz-05', name: 'Heinz Müller' }],
    [{ squadId: '2000-spvgg-unterhaching', name: 'Matthias Zimmermann' }, { squadId: '2012-borussia-monchengladbach', name: 'Matthias Zimmermann' }],
  ]
  for (const from of ['2005-schalke-04', '2007-schalke-04']) {
    for (const to of ['2008-bayern-munich', '2009-bayern-munich']) {
      unordered.push([{ squadId: from, name: 'Hamit Altintop' }, { squadId: to, name: 'Hamit Altıntop' }])
    }
  }
  for (const from of ['2007-schalke-04', '2015-fc-augsburg']) {
    unordered.push([{ squadId: from, name: 'Halil Altintop' }, { squadId: '2010-schalke-04', name: 'Halil Altıntop' }])
  }
  for (const year of [2015, 2016, 2017, 2018, 2019]) {
    const thiago = { squadId: `${year}-bayern-munich`, name: 'Thiago' }
    unordered.push([thiago, { squadId: '2014-bayern-munich', name: 'Thiago Alcántara' }])
    unordered.push([thiago, { squadId: '2020-bayern-munich', name: 'Thiago Alcantara' }])
  }
  return new Set(unordered.flatMap(([a, b]) => [pairKey(a, b), pairKey(b, a)]))
})()

let draft: Draft
let pool: Squad[]

beforeAll(async () => {
  draft = await import('../src/engine/draft')
  await loadPool('bundesliga', false, 8, C)
  pool = getPool('bundesliga', false, 8, C)
})

afterAll(() => {
  vi.doUnmock('../src/data/v8-bundesliga-history/identity.json')
  vi.resetModules()
})

async function draftWithEmptyOverlay(): Promise<Draft> {
  vi.resetModules()
  vi.doMock('../src/data/v8-bundesliga-history/identity.json', () => ({ default: { groups: {}, aliases: {} } }))
  try {
    return await import('../src/engine/draft')
  } finally {
    vi.doUnmock('../src/data/v8-bundesliga-history/identity.json')
  }
}

// Every ordered pair of C's pool whose canonical key can match under A, B or C: same written key, or
// one side redirected onto the other's key by an alias of B or of the overlay.
function poolPairs(): [Identity, Identity][] {
  const buckets = new Map<string, Identity[]>()
  for (const squad of pool) {
    for (const { name } of squad.players) {
      const key = norm(name)
      const keys = new Set([key])
      for (const aliases of [bAliases, overlay.aliases]) {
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

describe('revision C identities (German history)', () => {
  it('reads the pool of C: B Bundesliga, the reused Champions squads and the 89 additions', () => {
    expect(staged).toHaveLength(89)
    expect(pool).toHaveLength(130)
    expect(new Set(pool.map((squad) => squad.id)).size).toBe(130)
    for (const squad of staged) expect(pool.some((entry) => entry.id === squad.id), squad.id).toBe(true)
  })

  for (const [title, cases] of Object.entries(CASES)) {
    it(`decides ${title} in both pick orders`, () => {
      for (const [a, b, expected] of cases) {
        expect(draft.samePersonInDraft(a, b, 8, C), pairKey(a, b)).toBe(expected)
        expect(draft.samePersonInDraft(b, a, 8, C), pairKey(b, a)).toBe(expected)
      }
    })
  }

  it('marks exactly the decisions B answers the other way', () => {
    for (const [a, b, expected, cOnly] of ALL_CASES) {
      expect(draft.samePersonInDraft(a, b, 8, B), pairKey(a, b)).toBe(cOnly ? !expected : expected)
      expect(draft.samePersonInDraft(b, a, 8, B), pairKey(b, a)).toBe(cOnly ? !expected : expected)
    }
  })

  it('never splits a person of B and only adds squads that write the name', () => {
    for (const [key, groups] of Object.entries(overlay.groups)) {
      const members = groups.flat()
      expect(new Set(members).size, `${key}: a squad in two groups`).toBe(members.length)
      const base = Object.hasOwn(bGroups, key) ? bGroups[key] : []
      const hosts = base.map((group) => groups.findIndex((candidate) => group.every((id) => candidate.includes(id))))
      hosts.forEach((host, i) => expect(host, `${key}: B group ${i} is split`).toBeGreaterThanOrEqual(0))
      expect(new Set(hosts).size, `${key}: two B groups merged`).toBe(hosts.length)
      for (const id of members.filter((member) => !base.flat().includes(member))) {
        const written = (copies.get(id) ?? []).some((squad) => squad.players.some(({ name }) => norm(name) === key))
        expect(written, `${key}: ${id} has no player of that name`).toBe(true)
      }
    }
  })

  it('aliases a spelling of a real squad onto a real entry, and leaves no copy of that spelling behind', () => {
    const leftAlone: Record<string, string[]> = { thiago: ['2017-flamengo-sula'] }
    for (const [squadId, names] of Object.entries(overlay.aliases)) {
      for (const [key, target] of Object.entries(names)) {
        const written = (copies.get(squadId) ?? []).some((squad) => squad.players.some(({ name }) => norm(name) === key))
        expect(written, `${squadId}: ${key}`).toBe(true)
        p(target.squadId, target.name)
        const targetKey = norm(target.name)
        expect(targetKey).not.toBe(key)
        expect(Object.hasOwn(overlay.aliases[target.squadId] ?? {}, targetKey), `${target.squadId}: chained alias`).toBe(false)
        expect(Object.hasOwn(overlay.groups, targetKey) || Object.hasOwn(bGroups, targetKey), `${targetKey} is grouped`).toBe(false)
        for (const squad of catalog) {
          if (!squad.players.some(({ name }) => norm(name) === key)) continue
          const aliased = Object.hasOwn(overlay.aliases[squad.id] ?? {}, key) || Object.hasOwn(bAliases[squad.id] ?? {}, key)
          expect(aliased || (leftAlone[key] ?? []).includes(squad.id), `${squad.id} writes ${key} without the alias`).toBe(true)
        }
      }
    }
  })

  it('keeps A and B as they are with an empty overlay; C differs from B only on the decided pool pairs', async () => {
    const pairs = poolPairs()
    expect(pairs.length).toBeGreaterThan(5000)
    const answers = (module: Draft, revision: string) => pairs.map(([a, b]) => module.samePersonInDraft(a, b, 8, revision))
    const withOverlay = { a: answers(draft, A), b: answers(draft, B), c: answers(draft, C) }

    const empty = await draftWithEmptyOverlay()
    const without = { a: answers(empty, A), b: answers(empty, B), c: answers(empty, C) }
    expect(withOverlay.a).toEqual(without.a)
    expect(withOverlay.b).toEqual(without.b)
    // An empty overlay is B itself.
    expect(without.c).toEqual(withOverlay.b)

    const flipped = pairs.filter((_, i) => withOverlay.c[i] !== withOverlay.b[i]).map(([a, b]) => pairKey(a, b))
    expect(new Set(flipped)).toEqual(POOL_FLIPS)
    expect(flipped).toHaveLength(POOL_FLIPS.size)
  })

  it('red check: without the overlay every C-only decision goes back to B', async () => {
    const empty = await draftWithEmptyOverlay()
    const cOnly = ALL_CASES.filter(([, , , flip]) => flip)
    expect(cOnly.length).toBeGreaterThanOrEqual(30)
    for (const [a, b, expected] of cOnly) {
      expect(empty.samePersonInDraft(a, b, 8, C), pairKey(a, b)).toBe(!expected)
      expect(empty.samePersonInDraft(b, a, 8, C), pairKey(b, a)).toBe(!expected)
    }
    // The real module still answers with the overlay.
    for (const [a, b, expected] of cOnly) expect(draft.samePersonInDraft(a, b, 8, C)).toBe(expected)
  })
})
