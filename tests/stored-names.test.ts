// The engine stores team names and match notices in the language a match was played in, and a save
// keeps them. src/storedNames.ts reads them in any language and writes them in the current one.
import { afterEach, describe, expect, it } from 'vitest'
import { FORMATIONS } from '../src/engine/formations'
import { simulatePenaltyIncidents } from '../src/engine/penalties'
import { mulberry32 } from '../src/engine/rng'
import { autoPickLineup, generateMatchIncidents, type RosterPlayer } from '../src/engine/roster'
import { squadToTeam, xiEntries } from '../src/engine/team'
import { getLang, LANGS, NATION_NAMES, setLang, teamLabelLocalized, type Lang } from '../src/i18n'
import { noticeDisplayText, teamDisplayName } from '../src/storedNames'
import { playLeaguePhaseRound, POOLS, startSeason } from './harness'

const original = getLang()
afterEach(() => setLang(original))

function inLang<T>(lang: Lang, read: () => T): T {
  setLang(lang)
  return read()
}

/** Reads what `store` makes in each language, in each language, against what is native to it. */
function expectToFollow(store: () => string[], show: (stored: string) => string) {
  const stored = LANGS.map((lang) => inLang(lang, store))
  for (const [index, lang] of LANGS.entries()) {
    for (const texts of stored) expect(inLang(lang, () => texts.map(show))).toEqual(stored[index])
  }
  return stored
}

const NATIONAL_POOLS = ['selecoes', 'wc2026', 'euro', 'copaamerica']

describe('stored team names', () => {
  it.each(NATIONAL_POOLS)('every nation of %s follows the language', (pool) => {
    const squads = POOLS[pool]()
    const [pt, en, es] = expectToFollow(
      () => squads.map((squad) => squadToTeam(squad).name),
      (name) => teamDisplayName({ name, isUser: false }),
    )
    expect(pt).not.toEqual(en)
    expect(es).not.toEqual(en)
  })

  it.each(NATIONAL_POOLS)('every nation of %s has a name in Portuguese and Spanish', (pool) => {
    const nations = new Set(POOLS[pool]().map((squad) => squad.club))
    expect([...nations].filter((nation) => !Object.hasOwn(NATION_NAMES, nation))).toEqual([])
  })

  it('no two nations share a name, in one language or across them', () => {
    const owners = new Map<string, Set<string>>()
    for (const nation of Object.keys(NATION_NAMES)) {
      for (const name of Object.values(teamLabelLocalized(nation, 2026))) owners.set(name, (owners.get(name) ?? new Set()).add(nation))
    }
    expect([...owners].filter(([, nations]) => nations.size > 1).map(([name, nations]) => [name, ...nations])).toEqual([])
  })

  it('translates the nations a save kept in English because they had no translation', () => {
    const saved = [
      'Czech Republic 1996', 'FR Yugoslavia 2000', 'Georgia 2024', 'Greece 2004', 'Russia 2008', 'Slovakia 2016',
      'Slovenia 2024', 'Bolivia 1963', 'Honduras 2001', 'Venezuela 2011',
    ]
    const [pt, en, es] = LANGS.map((lang) => inLang(lang, () => saved.map((name) => teamDisplayName({ name, isUser: false }))))
    expect(pt).toEqual([
      'República Tcheca 1996', 'RF Iugoslávia 2000', 'Geórgia 2024', 'Grécia 2004', 'Rússia 2008', 'Eslováquia 2016',
      'Eslovênia 2024', 'Bolívia 1963', 'Honduras 2001', 'Venezuela 2011',
    ])
    expect(en).toEqual(saved)
    expect(es).toEqual([
      'República Checa 1996', 'RF Yugoslavia 2000', 'Georgia 2024', 'Grecia 2004', 'Rusia 2008', 'Eslovaquia 2016',
      'Eslovenia 2024', 'Bolivia 1963', 'Honduras 2001', 'Venezuela 2011',
    ])
  })

  it('keeps every club as it is', () => {
    const clubs = Object.entries(POOLS).filter(([pool]) => !NATIONAL_POOLS.includes(pool))
      .flatMap(([, squads]) => squads().map((squad) => squadToTeam(squad).name))
    expect(clubs.length).toBeGreaterThan(500)
    for (const lang of LANGS) expect(inLang(lang, () => clubs.map((name) => teamDisplayName({ name, isUser: false })))).toEqual(clubs)
  })

  it('keeps the name the player gave the team, even the name of a nation', () => {
    for (const lang of LANGS) {
      for (const name of ['Brasil', 'Alemanha 1974', 'TEST XI']) {
        expect(inLang(lang, () => teamDisplayName({ name, isUser: true }))).toBe(name)
      }
    }
    expect(inLang('en', () => teamDisplayName({ name: 'Alemanha 1974', isUser: false }))).toBe('Germany 1974')
  })
})

describe('stored match notices', () => {
  it('penalties of both sides follow the language, with the names of the players untouched', () => {
    const [ours, theirs] = POOLS.brasileirao().slice(0, 2).map((squad) => xiEntries(squad))
    // A penalty against a side with no keeper is never saved: it goes wide.
    const noKeeper = ours.filter((player) => player.pos !== 'GOL')
    const [pt] = expectToFollow(() => {
      const rng = mulberry32(9)
      return Array.from({ length: 800 }, (_, match) => {
        const xi = match % 2 ? ours : noKeeper
        return simulatePenaltyIncidents([
          { team: 'user', xi, opponentXI: theirs }, { team: 'opp', xi: theirs, opponentXI: xi },
        ], 0, 90, rng).incidents.map((notice) => notice.text)
      }).flat()
    }, noticeDisplayText)
    for (const kind of [/^PÊNALTI!/, /GOOOOOL!$/, /PERDEEEU!$/, /^PÊNALTI CONTRA!/, /gol deles\.$/, /DEFENDE!$/, /PRA FORA!$/]) {
      expect(pt.some((text) => kind.test(text)), String(kind)).toBe(true)
    }
  })

  it('cards, injuries and returns of a manager match follow the language', () => {
    const squads = POOLS.brasileirao().slice(0, 2)
    const formation = FORMATIONS.find((option) => option.id === '4-3-3')!
    const [pt] = expectToFollow(() => {
      const rng = mulberry32(4)
      return Array.from({ length: 300 }, (_, match) => {
        const roster: RosterPlayer[] = squads.flatMap((squad) => squad.players.slice(0, 13).map((player) => ({
          name: player.name, pos: [...player.pos], overall: player.overall, club: squad.club, year: squad.year,
          squadId: squad.id, yellowCards: match % 3, suspendedGames: 0, injuredGames: 0, fatigue: 60,
        })))
        const lineup = autoPickLineup(roster, formation)
        const [suspended, injured] = roster.map((_, index) => index).filter((index) => !lineup.includes(index))
        roster[suspended].suspendedGames = 1
        roster[injured].injuredGames = 1
        return generateMatchIncidents(roster, lineup, rng, { narrateSubs: match % 2 === 0 }).map((notice) => notice.text)
      }).flat()
    }, noticeDisplayText)
    for (const kind of [
      /cumpriu a suspensão/, /se recuperou/, /é o 3º/, /amarelado \(1\/3\)$/, /Suspensão automática/, /jogos de gancho$/,
      /maca \(1 jogo de DM\)$/, /maca \(\d jogos de DM\)$/, /entra .+ \(1 jogo de DM\)$/, /entra .+ \(\d jogos de DM\)$/,
    ]) expect(pt.some((text) => kind.test(text)), String(kind)).toBe(true)
  })

  it('the arrest of Bruno, which a manager match stores in Portuguese only, follows the language', () => {
    const flamengo = POOLS.brasileirao().find((squad) => squad.id === '2009-flamengo')!
    const roster = (): RosterPlayer[] => flamengo.players.map((player) => ({
      name: player.name, pos: [...player.pos], overall: player.name === 'Bruno' ? 99 : player.overall,
      club: flamengo.club, year: flamengo.year, squadId: flamengo.id,
      yellowCards: 0, suspendedGames: 0, injuredGames: 0, fatigue: 0,
    }))
    const formation = FORMATIONS.find((option) => option.id === '4-3-3')!
    const arrest = (seed: number) => {
      const players = roster()
      return generateMatchIncidents(players, autoPickLineup(players, formation), mulberry32(seed)).find((notice) => notice.icon === '🚔')?.text
    }
    const seed = Array.from({ length: 200 }, (_, index) => index).find((index) => arrest(index))!
    const shown = LANGS.map((lang) => inLang(lang, () => noticeDisplayText(arrest(seed)!)))
    expect(shown[LANGS.indexOf('pt')]).toMatch(/^INACREDITÁVEL: a polícia/)
    expect(shown[LANGS.indexOf('en')]).toMatch(/^UNBELIEVABLE: the police/)
    expect(shown[LANGS.indexOf('es')]).toMatch(/^INCREÍBLE: la policía/)
  })

  it('the arrest of Bruno in a match without a manager, and the keeper who comes on, follow the language', () => {
    const [pt] = expectToFollow(() => {
      const { s, rng } = startSeason('roundRobin', 'brasileirao', POOLS.brasileirao(), 1, 0)!
      s.xiByTeam[s.userIndex].find((player) => player.pos === 'GOL')!.name = 'Bruno'
      while (s.phase === 'league' && !s.brunoArrested) playLeaguePhaseRound(s, rng)
      return s.history.at(-1)!.incidents!.filter((notice) => ['🚔', '🧤'].includes(notice.icon)).map((notice) => notice.text)
    }, noticeDisplayText)
    expect(pt).toEqual([expect.stringMatching(/^INACREDITÁVEL: a polícia/), expect.stringMatching(/^Entra Marcelo Lomba no gol/)])
  })

  it('shows a text it does not know as it was stored', () => {
    expect(inLang('en', () => noticeDisplayText('Lesão'))).toBe('Lesão')
  })
})
