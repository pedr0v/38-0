import { readdirSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import homonymsJson from '../src/data/homonyms.json'
import aliasesJson from '../src/data/playerAliases.json'
import { canSign, samePersonInDraft } from '../src/engine/draft'
import type { Player, Squad } from '../src/data/types'
import type { RosterPlayer } from '../src/engine/roster'
import { SQUADS as SQUADS_CHAMPIONS } from '../src/data/squadsData.champions'
import { loadDir, POOLS } from './harness'

const norm = (name: string) => name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim()
const homonyms = homonymsJson as Record<string, string[][]>
const aliases = aliasesJson as Record<string, Record<string, { name: string; squadId: string }>>

// Every squad the game can draft from, by id: every chunk under src/data/squads (a new league is a
// new chunk) and the Champions pool, which holds the champions module.
const CHUNKS = readdirSync(new URL('../src/data/squads', import.meta.url), { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
const squads = new Map<string, Squad>()
// One id can have two copies, the Premier League squad and the Champions one (2019-liverpool,
// 2026-arsenal...), and they may spell a player differently: an id names every copy.
const copies = new Map<string, Squad[]>()
const addCopy = (squad: Squad) => copies.set(squad.id, [...(copies.get(squad.id) ?? []), squad])
for (const chunk of CHUNKS) {
  for (const squad of loadDir(chunk)) {
    if (!squads.has(squad.id)) squads.set(squad.id, squad)
    addCopy(squad)
  }
}
for (const squad of SQUADS_CHAMPIONS) addCopy(squad)
for (const squad of POOLS.champions()) if (!squads.has(squad.id)) squads.set(squad.id, squad)
const hasPlayer = (squadId: string, name: string) =>
  (copies.get(squadId) ?? []).some((squad) => squad.players.some((player) => norm(player.name) === name))

const find = (squadId: string, name: string): { squad: Squad; player: Player } => {
  const all = copies.get(squadId) ?? []
  expect(all.length, squadId).toBeGreaterThan(0)
  const squad = all.find((copy) => copy.players.some((candidate) => norm(candidate.name) === norm(name)))
  expect(squad, `${name} in ${squadId}`).toBeDefined()
  return { squad: squad!, player: squad!.players.find((candidate) => norm(candidate.name) === norm(name))! }
}
const rosterPlayer = ({ squad, player }: { squad: Squad; player: Player }): RosterPlayer => ({
  name: player.name, pos: player.pos, overall: player.overall, club: squad.club, year: squad.year, squadId: squad.id,
  legacy: player.facts.legado, yellowCards: 0, suspendedGames: 0, injuredGames: 0, fatigue: 0,
})
// Whether the draft lets one XI hold both players, asked in both orders.
const canShareAnXi = (a: { squad: Squad; player: Player }, b: { squad: Squad; player: Player }) => {
  const forward = canSign({ roster: [rosterPlayer(a)] }, b.player, b.squad.id)
  expect(canSign({ roster: [rosterPlayer(b)] }, a.player, a.squad.id)).toBe(forward)
  return forward
}

// The squads of phase 1 of the new leagues (Libertadores runners-up, Corinthians 2025, Premier
// League 2025 and 2026): every namesake of a homonym key had to join the group of the right person.
const PHASE_1_SQUADS = [
  '1962-penarol-lib', '1965-penarol-lib', '1968-palmeiras-lib-vice', '1974-sao-paulo-lib-vice', '1977-cruzeiro-lib-vice',
  '1980-internacional-lib-vice', '1984-gremio-lib-vice', '1994-sao-paulo-lib-vice', '2000-palmeiras-lib-vice',
  '2002-sao-caetano-lib-vice', '2007-gremio-lib-vice', '2008-fluminense-lib-vice', '2009-cruzeiro-lib-vice',
  '2020-santos-lib-vice', '2022-athletico-pr-lib-vice', '2024-atletico-mg-lib-vice', '2025-corinthians-cdb', '2025-arsenal',
]

describe('homonym map', () => {
  it('names only squads that exist, each with a player of that name, and puts a squad in one group of a name', () => {
    for (const [name, groups] of Object.entries(homonyms)) {
      const seen = new Set<string>()
      for (const squadId of groups.flat()) {
        expect(seen.has(squadId), `${squadId} is in two groups of "${name}"`).toBe(false)
        seen.add(squadId)
        expect(copies.has(squadId), `${squadId} ("${name}")`).toBe(true)
        expect(hasPlayer(squadId, name), `"${name}" in ${squadId}`).toBe(true)
      }
    }
  })

  it('lists every namesake of the phase 1 squads in a group (or names the person by an alias)', () => {
    const unlisted: string[] = []
    for (const squadId of PHASE_1_SQUADS) {
      for (const player of squads.get(squadId)!.players) {
        if (aliases[squadId] && Object.hasOwn(aliases[squadId], norm(player.name))) continue
        const groups = homonyms[norm(player.name)]
        if (groups && !groups.some((group) => group.includes(squadId))) unlisted.push(`${player.name} (${squadId})`)
      }
    }
    expect(unlisted).toEqual([])
  })

  it('keeps one person one person: Pedro Rocha of Peñarol and São Paulo, Jorginho of Arsenal and Flamengo', () => {
    expect(canShareAnXi(find('1962-penarol-lib', 'Pedro Rocha'), find('1974-sao-paulo-lib-vice', 'Pedro Rocha'))).toBe(false)
    expect(canShareAnXi(find('1965-penarol-lib', 'Pedro Rocha'), find('1977-sao-paulo', 'Pedro Rocha'))).toBe(false)
    expect(canShareAnXi(find('2025-arsenal', 'Jorginho'), find('2025-flamengo', 'Jorginho'))).toBe(false)
    expect(canShareAnXi(find('2000-palmeiras-lib-vice', 'Marcos'), find('1999-palmeiras-lib', 'Marcos'))).toBe(false)
  })

  it('lets two people of one name share an XI: the two Vitinhos, the two Zé Carlos of Cruzeiro', () => {
    expect(canShareAnXi(find('2022-athletico-pr-lib-vice', 'Vitinho'), find('2025-corinthians-cdb', 'Vitinho'))).toBe(true)
    expect(canShareAnXi(find('1977-cruzeiro-lib-vice', 'Zé Carlos'), find('2009-cruzeiro-lib-vice', 'Zé Carlos'))).toBe(true)
    expect(canShareAnXi(find('2025-arsenal', 'Jorginho'), find('2000-vasco', 'Jorginho'))).toBe(true)
  })
})

describe('homonym research of the activation', () => {
  it('joins the groups that were one person split in two: Vítor, Rogério, Zé Carlos', () => {
    expect(canShareAnXi(find('1994-sao-paulo-lib-vice', 'Vitor'), find('1998-cruzeiro-vice', 'Vitor'))).toBe(false)
    expect(canShareAnXi(find('1997-cruzeiro-lib', 'Vitor'), find('1998-vasco-lib', 'Vitor'))).toBe(false)
    expect(canShareAnXi(find('2000-palmeiras-lib-vice', 'Rogério'), find('2002-corinthians-vice', 'Rogério'))).toBe(false)
    expect(canShareAnXi(find('1977-cruzeiro-lib-vice', 'Zé Carlos'), find('1978-guarani', 'Zé Carlos'))).toBe(false)
    // The other people of those names stay apart.
    expect(canShareAnXi(find('1998-cruzeiro-vice', 'Vitor'), find('1976-cruzeiro-lib', 'Vitor'))).toBe(true)
    expect(canShareAnXi(find('2002-corinthians-vice', 'Rogério'), find('1987-sport', 'Rogério'))).toBe(true)
    expect(canShareAnXi(find('1978-guarani', 'Zé Carlos'), find('2009-cruzeiro-lib-vice', 'Zé Carlos'))).toBe(true)
  })

  it('puts the older squads in the group of their person', () => {
    expect(canShareAnXi(find('1997-cruzeiro-lib', 'Fabinho'), find('1992-flamengo', 'Fabinho'))).toBe(false)
    expect(canShareAnXi(find('1997-cruzeiro-lib', 'Fabinho'), find('1998-cruzeiro-vice', 'Fabinho'))).toBe(true)
    expect(canShareAnXi(find('2007-fluminense-cdb', 'Roger'), find('1995-gremio-lib', 'Roger'))).toBe(false)
    expect(canShareAnXi(find('2007-fluminense-cdb', 'Roger'), find('2010-cruzeiro-vice', 'Roger'))).toBe(true)
    expect(canShareAnXi(find('2016-gremio-cdb', 'Douglas'), find('2012-corinthians-lib', 'Douglas'))).toBe(false)
    expect(canShareAnXi(find('2016-gremio-cdb', 'Douglas'), find('2007-gremio-lib-vice', 'Douglas'))).toBe(true)
    expect(canShareAnXi(find('2023-arsenal', 'Jorginho'), find('2026-flamengo', 'Jorginho'))).toBe(false)
    expect(canShareAnXi(find('2002-brazil', 'Junior'), find('2000-palmeiras-lib-vice', 'Junior'))).toBe(false)
    expect(canShareAnXi(find('2002-brazil', 'Junior'), find('1982-brazil', 'Junior'))).toBe(true)
  })

  it('splits the new names by person and keeps the doubtful squads blocked against every namesake', () => {
    expect(canShareAnXi(find('1983-gremio-lib', 'Casemiro'), find('2026-brazil', 'Casemiro'))).toBe(true)
    expect(canShareAnXi(find('2025-athletico-pr-b', 'Falcão'), find('1982-brazil', 'Falcão'))).toBe(true)
    expect(canShareAnXi(find('1984-roma', 'Falcao'), find('1982-brazil', 'Falcão'))).toBe(false)
    // Fábio da Silva left Nantes for Grêmio in 2023: the Grêmio right-back is the United full-back.
    expect(canShareAnXi(find('2023-gremio-vice', 'Fábio'), find('2011-man-united', 'Fabio'))).toBe(false)
    expect(canShareAnXi(find('2023-gremio-vice', 'Fábio'), find('2009-cruzeiro-lib-vice', 'Fábio'))).toBe(true)
    // The Grêmio China was on loan at Vasco in 1984.
    expect(canShareAnXi(find('1984-vasco-vice', 'China'), find('1983-gremio-lib', 'China'))).toBe(false)
    expect(canShareAnXi(find('1993-vitoria-vice', 'China'), find('1983-gremio-lib', 'China'))).toBe(true)
    // Unidentified: the Aílton of Grêmio 1997 is in no group, so he conflicts with every Aílton.
    expect(canShareAnXi(find('1997-gremio-cdb', 'Ailton'), find('1996-gremio', 'Ailton'))).toBe(false)
    expect(canShareAnXi(find('1997-gremio-cdb', 'Ailton'), find('1997-cruzeiro-lib', 'Aílton'))).toBe(false)
    expect(canShareAnXi(find('1996-gremio', 'Ailton'), find('1997-cruzeiro-lib', 'Aílton'))).toBe(true)
  })
})

// The chunks of the season 7 leagues brought 138 namesakes of homonym keys outside every group, each
// blocked against every player of the name. data-sources/homonyms/season7-2026-11.md has the sources.
const SEASON_7_CHUNKS = ['argentina', 'bundesliga', 'ligamx', 'ligue1', 'mls', 'seriea', 'sudamericana']

describe('homonyms of the season 7 leagues', () => {
  it('lists every namesake of the season 7 chunks in a group (or names the person by an alias)', () => {
    const unlisted: string[] = []
    for (const chunk of SEASON_7_CHUNKS) {
      for (const squad of loadDir(chunk)) {
        for (const player of squad.players) {
          if (aliases[squad.id] && Object.hasOwn(aliases[squad.id], norm(player.name))) continue
          const groups = homonyms[norm(player.name)]
          if (groups && !groups.some((group) => group.includes(squad.id))) unlisted.push(`${player.name} (${squad.id})`)
        }
      }
    }
    expect(unlisted).toEqual([])
  })

  it('puts each of them with the same person elsewhere', () => {
    expect(canShareAnXi(find('2019-paris-saint-germain', 'Marquinhos'), find('2026-brazil', 'Marquinhos'))).toBe(false)
    // Corinthians 2012 is where the PSG captain came from (Libertadores 2012, then Roma and PSG).
    expect(canShareAnXi(find('2012-corinthians-lib', 'Marquinhos'), find('2019-paris-saint-germain', 'Marquinhos'))).toBe(false)
    expect(canShareAnXi(find('2017-monaco', 'Fabinho'), find('2019-liverpool', 'Fabinho'))).toBe(false)
    expect(canShareAnXi(find('2020-juventus', 'Danilo'), find('2025-flamengo', 'Danilo'))).toBe(false)
    expect(canShareAnXi(find('2009-inter-milan', 'Maicon'), find('2003-cruzeiro', 'Maicon'))).toBe(false)
    expect(canShareAnXi(find('2012-sao-paulo-sula', 'Maicon'), find('2017-gremio-lib', 'Maicon'))).toBe(false)
    expect(canShareAnXi(find('2013-paris-saint-germain', 'Alex'), find('2002-santos', 'Alex'))).toBe(false)
    expect(canShareAnXi(find('2018-napoli', 'Allan'), find('2011-vasco-vice', 'Allan'))).toBe(false)
    expect(canShareAnXi(find('2016-lyon', 'Rafael'), find('2011-man-united', 'Rafael'))).toBe(false)
    expect(canShareAnXi(find('2016-napoli', 'Gabriel'), find('2026-vitoria', 'Gabriel'))).toBe(false)
    expect(canShareAnXi(find('2021-red-bull-bragantino-sula', 'Júlio César'), find('2011-corinthians', 'Júlio César'))).toBe(false)
    expect(canShareAnXi(find('2022-sao-paulo-sula', 'Rafinha'), find('2019-flamengo', 'Rafinha'))).toBe(false)
    expect(canShareAnXi(find('2008-inter-milan', 'César'), find('2000-sao-caetano-vice', 'César'))).toBe(false)
    expect(canShareAnXi(find('1998-boca-juniors', 'Sergio Martínez'), find('copaamerica-1995-uruguay', 'Sergio Martínez'))).toBe(false)
    // Other copies of the same person outside the groups came in with them.
    expect(canShareAnXi(find('2022-marseille', 'Gerson'), find('2026-cruzeiro', 'Gerson'))).toBe(false)
    expect(canShareAnXi(find('2008-werder-bremen', 'Carlos Alberto'), find('2009-vasco-b', 'Carlos Alberto'))).toBe(false)
    // The Zé Roberto Flamengo borrowed from Schalke in 2009 was not in Schalke's 2009–10 squad, so
    // the 2010 Schalke squad no longer lists him; Bayern's Zé Roberto stays the Palmeiras veteran.
    expect(canShareAnXi(find('2009-bayern-munich', 'Zé Roberto'), find('2016-palmeiras', 'Zé Roberto'))).toBe(false)
  })

  it('lets the other people of those names share an XI with them', () => {
    expect(canShareAnXi(find('2019-paris-saint-germain', 'Marquinhos'), find('1997-palmeiras-vice', 'Marquinhos'))).toBe(true)
    expect(canShareAnXi(find('2017-monaco', 'Fabinho'), find('1997-cruzeiro-lib', 'Fabinho'))).toBe(true)
    expect(canShareAnXi(find('2016-chapecoense-sula', 'Danilo'), find('2021-palmeiras-lib', 'Danilo'))).toBe(true)
    expect(canShareAnXi(find('2009-inter-milan', 'Maicon'), find('2017-gremio-lib', 'Maicon'))).toBe(true)
    expect(canShareAnXi(find('2009-inter-milan', 'Júlio César'), find('2012-corinthians-lib', 'Júlio César'))).toBe(true)
    expect(canShareAnXi(find('2016-lyon', 'Rafael'), find('2011-santos-lib', 'Rafael'))).toBe(true)
    expect(canShareAnXi(find('2011-lille', 'Emerson'), find('2017-roma', 'Emerson'))).toBe(true)
    expect(canShareAnXi(find('2018-napoli', 'Allan'), find('2025-flamengo', 'Allan'))).toBe(true)
    expect(canShareAnXi(find('2021-paris-saint-germain', 'Rafinha'), find('2019-bayern-munich', 'Rafinha'))).toBe(true)
    expect(canShareAnXi(find('2005-pumas-unam-sula', 'Aílton'), find('2002-sao-caetano-lib-vice', 'Aílton'))).toBe(true)
    // The Aílton of Grêmio 1997 is still unidentified: blocked against the Pumas one too.
    expect(canShareAnXi(find('2005-pumas-unam-sula', 'Aílton'), find('1997-gremio-cdb', 'Ailton'))).toBe(false)
  })
})

// Palmeiras, champions of the 2026 Libertadores, and Estudiantes de La Plata, the runners-up, joined
// the game after the final of 28/11/2026.
describe('homonyms of the 2026 Libertadores finalists', () => {
  const FINALISTS = ['2026-palmeiras-lib', '2026-estudiantes-de-la-plata-lib']

  it('lists every namesake of the two squads in a group (or names the person by an alias)', () => {
    const unlisted: string[] = []
    for (const squadId of FINALISTS) {
      for (const player of squads.get(squadId)!.players) {
        if (aliases[squadId] && Object.hasOwn(aliases[squadId], norm(player.name))) continue
        const groups = homonyms[norm(player.name)]
        if (groups && !groups.some((group) => group.includes(squadId))) unlisted.push(`${player.name} (${squadId})`)
      }
    }
    expect(unlisted).toEqual([])
  })

  it('puts the Palmeiras players with the same person in the older Palmeiras squads', () => {
    const lib = (name: string) => find('2026-palmeiras-lib', name)
    expect(canShareAnXi(lib('Murilo'), find('2023-palmeiras', 'Murilo'))).toBe(false)
    expect(canShareAnXi(lib('Maurício'), find('2025-palmeiras-vice', 'Maurício'))).toBe(false)
    expect(canShareAnXi(lib('Maurício'), find('2022-internacional-vice', 'Mauricio'))).toBe(false)
    expect(canShareAnXi(lib('Emiliano Martínez'), find('2026-uruguay', 'Emiliano Martinez'))).toBe(false)
    expect(canShareAnXi(lib('Paulinho'), find('2024-atletico-mg-lib-vice', 'Paulinho'))).toBe(false)
    expect(canShareAnXi(lib('Allan'), find('2025-palmeiras-vice', 'Allan'))).toBe(false)
    expect(canShareAnXi(lib('Gustavo Gómez'), find('2021-palmeiras-lib', 'Gustavo Gómez'))).toBe(false)
  })

  it('lets them share an XI with the other people of those names', () => {
    const lib = (name: string) => find('2026-palmeiras-lib', name)
    expect(canShareAnXi(lib('Murilo'), find('1995-gremio-lib', 'Murilo'))).toBe(true)
    expect(canShareAnXi(lib('Maurício'), find('1998-corinthians', 'Maurício'))).toBe(true)
    expect(canShareAnXi(lib('Emiliano Martínez'), find('2022-argentina', 'Emiliano Martínez'))).toBe(true)
    expect(canShareAnXi(lib('Paulinho'), find('2012-corinthians-lib', 'Paulinho'))).toBe(true)
    expect(canShareAnXi(lib('Allan'), find('2021-atletico-mg', 'Allan'))).toBe(true)
    expect(canShareAnXi(lib('Allan'), find('2018-napoli', 'Allan'))).toBe(true)
  })

  // Carlos Miguel, the goalkeeper of Palmeiras (born 1998), and Carlos Miguel, the midfielder of the
  // Grêmio of 1994 to 1997 (born 1972), are two people.
  it('splits the two Carlos Miguel: the goalkeeper of Palmeiras and the midfielder of Grêmio', () => {
    const keeper = find('2026-palmeiras-lib', 'Carlos Miguel')
    expect(canShareAnXi(keeper, find('2025-palmeiras-vice', 'Carlos Miguel'))).toBe(false)
    expect(canShareAnXi(keeper, find('2026-palmeiras', 'Carlos Miguel'))).toBe(false)
    expect(canShareAnXi(find('1995-gremio-lib', 'Carlos Miguel'), find('1997-gremio-cdb', 'Carlos Miguel'))).toBe(false)
    for (const squadId of ['1994-gremio-cdb', '1995-gremio-lib', '1996-gremio', '1997-gremio-cdb']) {
      expect(canShareAnXi(keeper, find(squadId, 'Carlos Miguel')), squadId).toBe(true)
      expect(canShareAnXi(find('2025-palmeiras-vice', 'Carlos Miguel'), find(squadId, 'Carlos Miguel')), squadId).toBe(true)
    }
  })

  // The squads of 2024 and 2025 call him Flaco López; every other squad, José Manuel López.
  it('links the two spellings of José Manuel López', () => {
    for (const squadId of ['2024-palmeiras-vice', '2025-palmeiras-vice']) {
      const flaco = find(squadId, 'Flaco López')
      for (const other of ['2022-palmeiras', '2023-palmeiras', '2026-palmeiras', '2026-palmeiras-lib', '2026-argentina-wc', '2026-argentina']) {
        expect(canShareAnXi(flaco, find(other, 'José Manuel López')), `${squadId} x ${other}`).toBe(false)
      }
    }
    expect(canShareAnXi(find('2024-palmeiras-vice', 'Flaco López'), find('2025-palmeiras-vice', 'Flaco López'))).toBe(false)
    expect(canShareAnXi(find('2026-palmeiras-lib', 'José Manuel López'), find('2023-palmeiras', 'José Manuel López'))).toBe(false)
  })

  it('writes Luiz Benedetti the same way in the two Palmeiras squads of 2026', () => {
    expect(canShareAnXi(find('2026-palmeiras-lib', 'Luiz Benedetti'), find('2026-palmeiras', 'Luiz Benedetti'))).toBe(false)
    for (const squad of copies.values()) {
      for (const copy of squad) expect(copy.players.map((player) => player.name), copy.id).not.toContain('Luis Benedetti')
    }
  })

  it('keeps the Estudiantes players one person with their other squads', () => {
    const est = (name: string) => find('2026-estudiantes-de-la-plata-lib', name)
    expect(canShareAnXi(est('Marcos Rojo'), find('2009-estudiantes-de-la-plata-lib', 'Marcos Rojo'))).toBe(false)
    expect(canShareAnXi(est('Marcos Rojo'), find('2023-boca-juniors-lib', 'Marcos Rojo'))).toBe(false)
    expect(canShareAnXi(est('José Sosa'), find('2008-bayern-munich', 'José Sosa'))).toBe(false)
    expect(canShareAnXi(est('Guido Carrillo'), find('2025-estudiantes-de-la-plata', 'Guido Carrillo'))).toBe(false)
    expect(canShareAnXi(est('Leandro González Pírez'), find('2013-river-plate', 'Leandro González Pirez'))).toBe(false)
    // The two Palacios of the squad are two people.
    expect(canShareAnXi(est('Tomás Palacios'), est('Tiago Palacios'))).toBe(true)
  })
})

describe('player aliases', () => {
  it('points every alias at a player that exists, from a player that exists', () => {
    for (const [squadId, names] of Object.entries(aliases)) {
      for (const [name, target] of Object.entries(names)) {
        expect(hasPlayer(squadId, name), `${name} in ${squadId}`).toBe(true)
        expect(hasPlayer(target.squadId, norm(target.name)), `${target.name} in ${target.squadId}`).toBe(true)
        expect(norm(target.name)).not.toBe(name)
        // The target is the person itself, not another alias, and a grouped name lists its squad.
        expect(aliases[target.squadId]?.[norm(target.name)], `${target.name} in ${target.squadId}`).toBeUndefined()
        const groups = homonyms[norm(target.name)]
        if (groups) expect(groups.some((group) => group.includes(target.squadId)), `${target.name} in ${target.squadId}`).toBe(true)
      }
    }
  })

  it('treats Danilo Santos of Brazil 2026 as the Danilo of Botafogo and Palmeiras', () => {
    const midfielder = find('2026-brazil', 'Danilo Santos')
    expect(canShareAnXi(midfielder, find('2026-botafogo', 'Danilo'))).toBe(false)
    expect(canShareAnXi(midfielder, find('2022-palmeiras', 'Danilo'))).toBe(false)
    // The defender is somebody else: Flamengo's Danilo, also in the Brazil squad.
    expect(canShareAnXi(midfielder, find('2026-flamengo', 'Danilo'))).toBe(true)
    expect(canShareAnXi(midfielder, find('2026-brazil', 'Danilo'))).toBe(true)
  })

  // From engine v8 the Argentine league champions play the Libertadores pool with the Libertadores
  // chunk and the Brazilian squads: a footballer in two of its squads stays one person in the draft.
  it('keeps one person one person in the Libertadores pool of the Argentine league champions', () => {
    expect(canShareAnXi(find('1999-boca-juniors', 'Juan Román Riquelme'), find('2000-boca-juniors-lib', 'Juan Román Riquelme'))).toBe(false)
    expect(canShareAnXi(find('1999-boca-juniors', 'Christian Traverso'), find('2000-boca-juniors-lib', 'Cristian Traverso'))).toBe(false)
    expect(canShareAnXi(find('2002-river-plate', "Andres D'Alessandro"), find('2010-internacional-lib', "D'Alessandro"))).toBe(false)
    expect(canShareAnXi(find('2002-river-plate', "Andres D'Alessandro"), find('2020-internacional-vice', "D'Alessandro"))).toBe(false)
    expect(canShareAnXi(find('2015-boca-juniors', 'Jonathan Calleri'), find('2023-sao-paulo-cdb', 'Calleri'))).toBe(false)
    expect(canShareAnXi(find('2019-racing-club', 'Jonatan Cristaldo'), find('2015-palmeiras-cdb', 'Cristaldo'))).toBe(false)
    expect(canShareAnXi(find('2015-boca-juniors', 'Carlos Tevez'), find('2005-corinthians', 'Tevez'))).toBe(false)
    expect(canShareAnXi(find('1999-boca-juniors', 'Roberto Abbondanzieri'), find('2010-internacional-lib', 'Abbondanzieri'))).toBe(false)
    expect(canShareAnXi(find('2017-boca-juniors', 'Agustín Rossi'), find('2024-flamengo-cdb', 'Rossi'))).toBe(false)
    // Two people of one surname stay two: Franco Cristaldo of Boca and the Cristaldo of Palmeiras.
    expect(canShareAnXi(find('2015-boca-juniors', 'Franco Cristaldo'), find('2015-palmeiras-cdb', 'Cristaldo'))).toBe(true)
  })

  it('keeps the defender Danilo of Brazil 2026 with Flamengo and apart from the midfielder', () => {
    const defender = find('2026-brazil', 'Danilo')
    expect(canShareAnXi(defender, find('2026-flamengo', 'Danilo'))).toBe(false)
    expect(canShareAnXi(defender, find('2025-flamengo', 'Danilo'))).toBe(false)
    expect(canShareAnXi(defender, find('2026-botafogo', 'Danilo'))).toBe(true)
    expect(canShareAnXi(defender, find('2022-palmeiras', 'Danilo'))).toBe(true)
  })

  it('makes every aliased player the person the alias names, in both pick orders', () => {
    for (const [squadId, names] of Object.entries(aliases)) {
      for (const [name, target] of Object.entries(names)) {
        const aliased = { name, squadId }
        expect(samePersonInDraft(aliased, target), `${name} (${squadId})`).toBe(true)
        expect(samePersonInDraft(target, aliased), `${name} (${squadId})`).toBe(true)
      }
    }
  })

  it('links the two spellings of one person: Raul Plassmann, Pablo Forlán, Andrew Robertson, Juan Mujica', () => {
    expect(canShareAnXi(find('1981-flamengo-lib', 'Raul'), find('1977-cruzeiro-lib-vice', 'Raul Plassmann'))).toBe(false)
    expect(canShareAnXi(find('1981-flamengo-lib', 'Raul'), find('copaamerica-1975-brazil', 'Raul Plassman'))).toBe(false)
    // Plain "Raul" stops meaning every Raul: Raúl of Spain is somebody else.
    expect(canShareAnXi(find('1981-flamengo-lib', 'Raul'), find('2000-spain', 'Raúl'))).toBe(true)
    expect(canShareAnXi(find('1974-sao-paulo-lib-vice', 'Forlán'), find('1966-penarol-lib', 'Pablo Forlán'))).toBe(false)
    expect(canShareAnXi(find('2020-liverpool', 'Andy Robertson'), find('2026-scotland', 'Andrew Robertson'))).toBe(false)
    expect(canShareAnXi(find('copaamerica-1967-uruguay', 'Juan Mugica'), find('1969-nacional-lib', 'Juan Mujica'))).toBe(false)
    expect(canShareAnXi(find('copaamerica-1975-brazil', 'Vanderlei Lázaro'), find('1976-cruzeiro-lib', 'Vanderlei'))).toBe(false)
    expect(canShareAnXi(find('copaamerica-1975-brazil', 'Vanderlei Lázaro'), find('2016-santos-vice', 'Vanderlei'))).toBe(true)
    expect(canShareAnXi(find('2026-norway', 'Martin Ødegaard'), find('2024-arsenal', 'Martin Odegaard'))).toBe(false)
  })

  it('moves an alias out of the groups of its spelling: Everton of Grêmio 2007, Paulo César of Grêmio 1982', () => {
    expect(canShareAnXi(find('2007-gremio-lib-vice', 'Everton'), find('2010-internacional-lib', 'Everton Costa'))).toBe(false)
    expect(canShareAnXi(find('2007-gremio-lib-vice', 'Everton'), find('2017-gremio-lib', 'Everton'))).toBe(true)
    expect(canShareAnXi(find('1982-gremio-vice', 'Paulo César'), find('1984-gremio-lib-vice', 'Paulo César Magalhães'))).toBe(false)
    expect(canShareAnXi(find('1982-gremio-vice', 'Paulo César'), find('1974-vasco', 'Paulo César'))).toBe(true)
  })

  // The leagues of season 7 brought more squads that write these people with the aliased spelling.
  it('links the same spellings in the squads of the season 7 leagues', () => {
    for (const squadId of ['2003-river-plate', '2017-river-plate', 'copaamerica-2004-argentina']) {
      expect(canShareAnXi(find(squadId, "Andres D'Alessandro"), find('2010-internacional-lib', "D'Alessandro")), squadId).toBe(false)
      expect(canShareAnXi(find(squadId, "Andres D'Alessandro"), find('2002-river-plate', "Andres D'Alessandro")), squadId).toBe(false)
    }
    expect(canShareAnXi(find('1998-boca-juniors', 'Christian Traverso'), find('2000-boca-juniors-lib', 'Cristian Traverso'))).toBe(false)
    expect(canShareAnXi(find('1998-boca-juniors', 'Christian Traverso'), find('1999-boca-juniors', 'Christian Traverso'))).toBe(false)
    for (const squadId of ['2022-sao-paulo-sula', '2026-sao-paulo']) {
      expect(canShareAnXi(find(squadId, 'Jonathan Calleri'), find('2023-sao-paulo-cdb', 'Calleri')), squadId).toBe(false)
      expect(canShareAnXi(find(squadId, 'Jonathan Calleri'), find('2015-boca-juniors', 'Jonathan Calleri')), squadId).toBe(false)
    }
    for (const squadId of ['2024-bayer-leverkusen', '2025-bayer-leverkusen']) {
      expect(canShareAnXi(find(squadId, 'Álex Grimaldo'), find('2026-spain', 'Alejandro Grimaldo')), squadId).toBe(false)
      expect(canShareAnXi(find(squadId, 'Álex Grimaldo'), find('2024-spain', 'Álex Grimaldo')), squadId).toBe(false)
    }
    // Gabriel Magalhães played at Lille before Arsenal; the goalkeeper Gabriel of Napoli 2016 is
    // somebody else (Gabriel Vasconcelos, in the group of Vitória 2026).
    expect(canShareAnXi(find('2019-lille', 'Gabriel'), find('2026-arsenal', 'Gabriel Magalhaes'))).toBe(false)
    expect(canShareAnXi(find('2019-lille', 'Gabriel'), find('2026-brazil', 'Gabriel Magalhães'))).toBe(false)
    expect(canShareAnXi(find('2016-napoli', 'Gabriel'), find('2026-arsenal', 'Gabriel Magalhaes'))).toBe(true)
  })

  // An alias moves its spelling to another name, so that spelling stops conflicting with every other
  // player who carries it without an alias. Each squad below writes one of these spellings without an
  // alias and was checked to be somebody else (club, years, position). A new squad with one of these
  // spellings fails here until someone decides: an alias (same person) or a line here (another one).
  it('lists the squads that write an aliased spelling without the alias', () => {
    const DIFFERENT_PEOPLE: Record<string, string[]> = {
      everton: [
        '1981-sao-paulo-vice', '2006-sport-b', '2008-sport-cdb', '2009-macae-d', '2010-cruzeiro-vice', '2013-botafogo-pb-d',
        '2017-flamengo-sula', '2017-gremio-lib', '2018-flamengo-vice', '2022-america-rn-d', '2026-chapecoense', '2026-flamengo',
        'copaamerica-2019-brazil', 'copaamerica-2021-brazil',
      ],
      gabriel: [
        '1991-bragantino-vice', '2004-santo-andre', '2007-fluminense-cdb', '2008-fluminense-lib-vice', '2009-sao-raimundo-pa-d',
        '2013-flamengo-cdb', '2015-palmeiras-cdb', '2016-napoli', '2017-corinthians', '2022-internacional-vice', '2024-mirassol-b',
        '2026-mirassol', '2026-vitoria',
      ],
      julinho: ['1997-sporting-cristal-lib', '2005-paulista', '2010-guarany-sobral-d', '2011-vasco-vice', '2013-juventude-d'],
      'paulo cesar': [
        '1974-vasco', '1979-vasco-vice', '1981-sao-paulo-vice', '1989-sao-paulo-vice', '1993-cruzeiro-cdb', '1998-cruzeiro-vice',
        '2004-santos', '2009-asa-c',
      ],
      raul: ['2000-spain', '2013-santa-cruz-c', '2017-csa-c', '2025-athletico-pr-b'],
    }
    const spellings = new Set(Object.values(aliases).flatMap((names) => Object.keys(names)))
    const found: Record<string, string[]> = {}
    for (const [squadId, all] of copies) {
      for (const squad of all) {
        for (const player of squad.players) {
          const name = norm(player.name)
          if (!spellings.has(name) || (aliases[squadId] && Object.hasOwn(aliases[squadId], name))) continue
          if (!(found[name] ??= []).includes(squadId)) found[name].push(squadId)
        }
      }
    }
    for (const list of Object.values(found)) list.sort()
    expect(found).toEqual(DIFFERENT_PEOPLE)
  })
})
