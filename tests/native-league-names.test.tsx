// @vitest-environment jsdom
//
// The leagues and national cups of the new pools (Liga MX, MLS, Argentina, and the cups of Germany,
// Italy and France) in the native competition names of NATIVE_COMPETITION_NAMES.md.
//
// The sweep below is differential and needs no git: it builds the catalog twice, once whole and once
// with only the aliases of `baselineAliases` (the ones that existed before the sweep), and runs both
// over every string of src in the three languages. The strings they render differently are the ones
// the aliases under review rename, and the fixture holds the rendering somebody read for each of
// them. A new alias, a new rule or a new squad text that changes that set fails the test. After
// reading the new renderings, rewrite the fixture and commit its diff:
//
//   UPDATE_NATIVE_NAMES_SWEEP=1 npx vitest run tests/native-league-names.test.tsx
import './dom-setup'
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { cleanup, render } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { competitionRules, competitionTextFor, genericCompetitionText } from '../src/competitionBranding'
import type { Player } from '../src/data/types'
import { jsonStrings, sourceStrings, SRC } from './source-strings'

type Lang = 'pt' | 'en' | 'es'
type Rendering = Record<Lang, string>
const LANGS: Lang[] = ['pt', 'en', 'es']
const FIXTURE = join(__dirname, 'fixtures', 'native-league-names-sweep.json')
const fixture = JSON.parse(readFileSync(FIXTURE, 'utf8')) as { baselineAliases: string[]; strings: Record<string, Rendering> }

afterEach(() => { cleanup(); vi.unstubAllEnvs(); vi.resetModules() })

const rendering = (text: string): Rendering => ({ pt: genericCompetitionText(text, 'pt'), en: genericCompetitionText(text, 'en'), es: genericCompetitionText(text, 'es') })

// [the official names, Portuguese, English, Spanish]
const NAMES: [string[], string, string, string][] = [
  [['Liga MX'], 'Liga Mexicana', 'Mexican League', 'Liga Mexicana'],
  [['MLS', 'Major League Soccer'], 'Liga Norte-Americana', 'North American League', 'Liga Norteamericana'],
  [['Liga Profesional de Fútbol', 'Liga Profesional de Futbol', 'Liga Profesional de fútbol', 'Liga Profesional de Argentina', 'Liga Profesional Argentina', 'Liga Profesional argentina', 'Liga Profesional', 'Superliga Argentina', 'Argentine Superliga'], 'Liga Argentina', 'Argentine League', 'Liga Argentina'],
  [['DFB-Pokal', 'DFB Pokal'], 'Taça da Alemanha', 'German Knockout Cup', 'Copa Alemana'],
  [['DFL-Supercup', 'DFB-Supercup', 'DFL Supercup'], 'Supertaça Alemã', 'German Super Trophy', 'Supertrofeo Alemán'],
  [['Coppa Italia', 'Copa Italia'], 'Taça da Itália', 'Italian Knockout Cup', 'Copa Italiana'],
  [['Supercoppa Italiana', 'Supercoppa'], 'Supertaça Italiana', 'Italian Super Trophy', 'Supertrofeo Italiano'],
  [['Coupe de France'], 'Taça da França', 'French Knockout Cup', 'Copa Francesa'],
  [['Coupe de la Ligue'], 'Taça da Liga Francesa', 'French League Trophy', 'Trofeo de la Liga Francesa'],
  [['Trophée des Champions', 'Trophee des Champions'], 'Supertaça Francesa', 'French Super Trophy', 'Supertrofeo Francés'],
  [['MLS Cup'], 'Taça da Liga Norte-Americana', 'North American League Trophy', 'Copa de la Liga Norteamericana'],
  [['MLS Cups'], 'Taças da Liga Norte-Americana', 'North American League Trophies', 'Copas de la Liga Norteamericana'],
  [['Lamar Hunt U.S. Open Cup', 'U.S. Open Cup', 'US Open Cup'], 'Taça dos Estados Unidos', 'US Knockout Cup', 'Copa Estadounidense'],
  [["Supporters' Shield", 'Supporters’ Shield'], 'Taça da Temporada Regular Norte-Americana', 'North American Regular Season Trophy', 'Copa de la Temporada Regular Norteamericana'],
  [['Leagues Cup'], 'Taça das Ligas Norte-Americanas', 'North American Leagues Trophy', 'Copa de las Ligas Norteamericanas'],
  [['Campeones Cup'], 'Supertaça Norte-Americana', 'North American Super Trophy', 'Supertrofeo Norteamericano'],
  [['Canadian Championship', 'Campeonato Canadense', 'Campeonato Canadiense'], 'Taça do Canadá', 'Canadian Knockout Cup', 'Copa Canadiense'],
  [['CONCACAF Champions League', 'CONCACAF Champions Cup', 'Concacaf Champions Cup', 'Liga dos Campeões da Concacaf', 'Copa dos Campeões da Concacaf', 'Liga de Campeones de la Concacaf', 'Copa de Campeones de la Concacaf'], 'Copa Continental Norte-Americana', 'North American Continental Cup', 'Copa Continental Norteamericana'],
  [['North American SuperLiga', 'SuperLiga Norte-Americana', 'SuperLiga Norteamericana'], 'Taça das Ligas Norte-Americanas', 'North American Leagues Trophy', 'Copa de las Ligas Norteamericanas'],
  [['Copa MX', 'Copa México', 'Copa Mexico'], 'Taça do México', 'Mexican Knockout Cup', 'Copa Mexicana'],
  [['Campeón de Campeones', 'Campeon de Campeones'], 'Supertaça Mexicana', 'Mexican Super Trophy', 'Supertrofeo Mexicano'],
  [['Copa Argentina'], 'Taça da Argentina', 'Argentine Knockout Cup', 'Copa Nacional Argentina'],
  [['Copa de la Liga Profesional'], 'Taça da Liga Argentina', 'Argentine League Trophy', 'Trofeo de la Liga Argentina'],
  [['Trofeo de Campeones'], 'Supertaça da Liga Argentina', 'Argentine League Super Trophy', 'Supertrofeo de la Liga Argentina'],
  [['Supercopa Argentina'], 'Supertaça Argentina', 'Argentine Super Trophy', 'Supertrofeo Argentino'],
]

describe('the leagues and national cups of the new pools', () => {
  it('have one generic name in each language, which the transform leaves alone', () => {
    for (const [officials, ...names] of NAMES) {
      for (const [index, lang] of LANGS.entries()) {
        for (const official of officials) {
          expect(genericCompetitionText(official, lang), `${official} [${lang}]`).toBe(names[index])
          expect(genericCompetitionText(`(${official})`, lang), `${official} [${lang}]`).toBe(`(${names[index]})`)
        }
        // A generic name holds no official one, in any language of the text around it.
        for (const name of names) expect(genericCompetitionText(name, lang), `${name} [${lang}]`).toBe(name)
      }
    }
  })

  it('matches the longer name first', () => {
    // "MLS Cup" is not the league plus "Cup", and "Leagues Cup" is not the English "League Cup".
    expect(genericCompetitionText('MLS Cup', 'pt')).toBe('Taça da Liga Norte-Americana')
    expect(genericCompetitionText('MLS Cup winner in the MLS', 'en')).toBe('North American League Trophy winner in the North American League')
    expect(genericCompetitionText('campeón de la MLS Cup y de la Leagues Cup', 'es')).toBe('campeón de la Copa de la Liga Norteamericana y de la Copa de las Ligas Norteamericanas')
    expect(genericCompetitionText('League Cup and Leagues Cup', 'en')).toBe('English League Trophy and North American Leagues Trophy')
    expect(genericCompetitionText('Lamar Hunt U.S. Open Cup', 'en')).toBe('US Knockout Cup')
    // The plural of the trophy is not the league plus "Cups".
    expect(genericCompetitionText('back-to-back MLS Cups', 'en')).toBe('back-to-back North American League Trophies')
    expect(genericCompetitionText('duas MLS Cups seguidas', 'pt')).toBe('duas Taças da Liga Norte-Americana seguidas')
    expect(genericCompetitionText('dos MLS Cups seguidas', 'es')).toBe('dos Copas de la Liga Norteamericana seguidas')
    // The North American continental cup is not "CONCACAF" plus the European one.
    expect(genericCompetitionText('the CONCACAF Champions League final and the Champions League final', 'en')).toBe('the North American Continental Cup final and the Continental League final')
    expect(genericCompetitionText('a final da Liga dos Campeões da Concacaf e a da Liga dos Campeões', 'pt')).toBe('a final da Copa Continental Norte-Americana e a da Liga Continental')
    expect(genericCompetitionText('la final de la Copa de Campeones de la Concacaf', 'es')).toBe('la final de la Copa Continental Norteamericana')
    expect(genericCompetitionText('Copa MX y Liga MX', 'es')).toBe('Copa Mexicana y Liga Mexicana')
    // The cup of Mexico under its older name, with the article of each language.
    expect(genericCompetitionText('ganhou a Copa México', 'pt')).toBe('ganhou a Taça do México')
    expect(genericCompetitionText('runners-up in the Copa México', 'en')).toBe('runners-up in the Mexican Knockout Cup')
    expect(genericCompetitionText('finalista de la Copa México', 'es')).toBe('finalista de la Copa Mexicana')
    // The tournament of the MLS and Liga MX clubs is named with its region: "SuperLiga" alone is
    // the league of other countries and stays as written.
    expect(genericCompetitionText('the 2010 North American SuperLiga title', 'en')).toBe('the 2010 North American Leagues Trophy title')
    expect(genericCompetitionText('o título da SuperLiga Norte-Americana de 2010', 'pt')).toBe('o título da Taça das Ligas Norte-Americanas de 2010')
    expect(genericCompetitionText('el título de la SuperLiga Norteamericana 2010', 'es')).toBe('el título de la Copa de las Ligas Norteamericanas 2010')
    for (const lang of LANGS) expect(genericCompetitionText('SuperLiga 2010', lang)).toBe('SuperLiga 2010')
    // The French super cup is not the "Champions" of the continental league.
    expect(genericCompetitionText('Trophée des Champions e Champions', 'pt')).toBe('Supertaça Francesa e Liga Continental')
    // Argentina: the league cup, the two super cups and the league share their words.
    expect(genericCompetitionText('Copa de la Liga Profesional', 'es')).toBe('Trofeo de la Liga Argentina')
    expect(genericCompetitionText('Copa de la Liga Profesional y Liga Profesional de Fútbol', 'pt')).toBe('Taça da Liga Argentina y Liga Argentina')
    expect(genericCompetitionText('Supercopa Argentina, Copa Argentina, Trofeo de Campeones', 'en')).toBe('Argentine Super Trophy, Argentine Knockout Cup, Argentine League Super Trophy')
    expect(genericCompetitionText('Supercoppa Italiana e Coppa Italia', 'pt')).toBe('Supertaça Italiana e Taça da Itália')
    // "La Liga MX" and "La Liga Profesional" are the article plus the league, not the Spanish one.
    for (const lang of LANGS) {
      expect(genericCompetitionText('figura de La Liga MX', lang)).toBe(`figura de La ${genericCompetitionText('Liga MX', lang)}`)
      expect(genericCompetitionText('goleador de La Liga Profesional 2024', lang)).toBe(`goleador de La ${genericCompetitionText('Liga Profesional', lang)} 2024`)
      expect(genericCompetitionText('La Liga MX arranca el viernes', lang)).toBe(`La ${genericCompetitionText('Liga MX', lang)} arranca el viernes`)
    }
    expect(genericCompetitionText('de La Liga a la Liga MX', 'es')).toBe('de Liga Española a la Liga Mexicana')
  })

  it('reads an acronym only in capitals', () => {
    for (const lang of LANGS) {
      for (const text of ['mls', 'Mls', '250 mls de água', 'file.mls', 'MLSPA', 'XMLS']) expect(genericCompetitionText(text, lang), text).toBe(text)
    }
    expect(genericCompetitionText('MLS', 'pt')).toBe('Liga Norte-Americana')
    expect(genericCompetitionText('(MLS)', 'es')).toBe('(Liga Norteamericana)')
    expect(genericCompetitionText('MLS-based', 'en')).toBe('North American League-based')
    expect(genericCompetitionText('major league soccer', 'en')).toBe('North American League')
    expect(genericCompetitionText('LIGA MX', 'es')).toBe('LIGA MEXICANA')
    expect(genericCompetitionText('MLS CUP', 'pt')).toBe('TAÇA DA LIGA NORTE-AMERICANA')
  })

  it('leaves the ordinary words of the Argentine and Mexican seasons alone', () => {
    const ordinary = [
      // Tournament halves and the division: common words, never aliases.
      'Apertura', 'Clausura', 'Primera División', 'APERTURA', 'Torneo Apertura 2025', 'campeón del Apertura 2024 y del Clausura 2025',
      'el Apertura', 'el Clausura', 'del Apertura', 'al Clausura', 'Primera División de Argentina', 'ascenso a la Primera División',
      // Spanish prose that spells the same words as a name.
      'la primera liga profesional de fútbol de Estados Unidos', 'una liga profesional', 'levantó el trofeo de campeones',
      'el campeón de campeones', 'Campeón de campeones en 2011', 'copa de la liga profesional',
      // The leagues of other countries.
      'Superliga', 'superliga', 'la Superliga danesa', 'Superliga Dinamarquesa', 'Superliga Chinesa', 'Liga Profesional Saudí',
      'Liga Profesional de Irán', 'Liga Profesional Boliviana',
      // A title of Canada in ordinary words: only the capitalised name is the cup.
      'o campeonato canadense', 'the Canadian championship', 'el campeonato canadiense', 'canadian championship',
    ]
    for (const lang of LANGS) for (const text of ordinary) expect(genericCompetitionText(text, lang), `${text} [${lang}]`).toBe(text)
    // The card of the Weekend League says when it opens ("Apertura") in Spanish.
    expect(sourceStrings(/Apertura/).has('Apertura')).toBe(true)
    // The Argentine league, in the spellings that are its name.
    expect(genericCompetitionText('goleador de la Liga Profesional con River', 'es')).toBe('goleador de la Liga Argentina con River')
    expect(genericCompetitionText('campeón de la Liga Profesional 2024.', 'es')).toBe('campeón de la Liga Argentina 2024.')
    expect(genericCompetitionText('artilheiro da Liga Profesional', 'pt')).toBe('artilheiro da Liga Argentina')
    expect(genericCompetitionText('the Liga Profesional title', 'en')).toBe('the Argentine League title')
    expect(genericCompetitionText('bicampeón de la Superliga Argentina', 'es')).toBe('bicampeón de la Liga Argentina')
    expect(genericCompetitionText('el Trofeo de Campeones 2023', 'es')).toBe('el Supertrofeo de la Liga Argentina 2023')
  })

  it('agrees the article with the generic name', () => {
    // Portuguese and Spanish: a masculine article before a name that turns feminine.
    expect(genericCompetitionText('o MLS, do MLS, no MLS, ao MLS, pelo MLS', 'pt'))
      .toBe('a Liga Norte-Americana, da Liga Norte-Americana, na Liga Norte-Americana, à Liga Norte-Americana, pela Liga Norte-Americana')
    expect(genericCompetitionText('campeão do DFB-Pokal e do Trophée des Champions', 'pt')).toBe('campeão da Taça da Alemanha e da Supertaça Francesa')
    expect(genericCompetitionText('O U.S. Open Cup', 'pt')).toBe('A Taça dos Estados Unidos')
    expect(genericCompetitionText('la MLS, de la MLS, el MLS, del MLS, al MLS', 'es'))
      .toBe('la Liga Norteamericana, de la Liga Norteamericana, la Liga Norteamericana, de la Liga Norteamericana, a la Liga Norteamericana')
    expect(genericCompetitionText('ganó el DFB-Pokal y el U.S. Open Cup', 'es')).toBe('ganó la Copa Alemana y la Copa Estadounidense')
    expect(genericCompetitionText('El Supporters’ Shield', 'es')).toBe('La Copa de la Temporada Regular Norteamericana')
    expect(genericCompetitionText('ganharam o Campeonato Canadense', 'pt')).toBe('ganharam a Taça do Canadá')
    expect(genericCompetitionText('ganaron el Campeonato Canadiense', 'es')).toBe('ganaron la Copa Canadiense')
    expect(genericCompetitionText('won the Canadian Championship', 'en')).toBe('won the Canadian Knockout Cup')
    // A name that stays masculine in Spanish keeps its article, as does a word outside the catalog.
    expect(genericCompetitionText('el Trophée des Champions y el Apertura', 'es')).toBe('el Supertrofeo Francés y el Apertura')
    expect(genericCompetitionText('con el Colorado Rapids en la MLS', 'es')).toBe('con el Colorado Rapids en la Liga Norteamericana')
    // English: "an MLS" was written for the sound of the acronym.
    expect(genericCompetitionText('with an MLS spell', 'en')).toBe('with a North American League spell')
    expect(genericCompetitionText('An MLS Cup winner', 'en')).toBe('A North American League Trophy winner')
    expect(genericCompetitionText('an FA Cup winner', 'en')).toBe('an English Knockout Cup winner')
    // The other languages have no English article to mend.
    expect(genericCompetitionText('with an MLS spell', 'pt')).toBe('with an Liga Norte-Americana spell')
  })
})

// Every string of the squad files: titles, curiosities, club names, player names and legacy lines.
function squadStrings(): Map<string, string> {
  const root = join(SRC, 'data', 'squads')
  const found = new Map<string, string>()
  for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) continue
    const file = join(entry.parentPath, entry.name)
    jsonStrings(JSON.parse(readFileSync(file, 'utf8')), (text) => { if (!found.has(text)) found.set(text, file.slice(root.length + 1)) })
  }
  return found
}

// The official names of the new rules that no squad text may show in the apps.
const OFFICIAL = /(?<![\p{L}\p{N}_])(?:MLS|Major League Soccer|Liga MX|Copa MX|Supporters['’]? Shield|U\.?S\.? Open Cup|Leagues Cup|Campeones Cup|North American SuperLiga|SuperLiga Norte-?[Aa]mericana|Copa M[eé]xico|Canadian Championship|Campeonato Canad(?:ense|iense)|C(?:ONCACAF|oncacaf) Champions (?:League|Cup)|(?:Liga|Copa) d(?:os|e) Campe(?:ões|ones) d(?:a|e la) C(?:ONCACAF|oncacaf)|DFB[- ]Pokal|DF[BL][- ]Supercup|Coppa Italia|Supercoppa|Coupe de France|Coupe de la Ligue|Troph[ée]e des Champions|Superliga Argentina|Supercopa Argentina|(?<!Nacional )Copa Argentina)(?![\p{L}\p{N}_])/u
const LEAK = /(?<![\p{L}\p{N}_])(?:MLS|Major League Soccer|Liga MX)(?![\p{L}\p{N}_])/u

describe('the squad data in the apps', () => {
  const squads = squadStrings()

  it('reads every squad file, with the lines that name the two leagues', () => {
    expect(squads.size).toBeGreaterThan(20_000)
    const named = [...squads.keys()].filter((text) => LEAK.test(text))
    // 33 legacy lines of the 2026 field and 3 of the Brazilian pool say "MLS"; 3 say "Liga MX".
    expect(named.filter((text) => /MLS/.test(text)).length).toBeGreaterThanOrEqual(36)
    expect(named.filter((text) => /Liga MX/.test(text)).length).toBeGreaterThanOrEqual(3)
  })

  it('shows none of the official names of the new rules, in any language', () => {
    const shown: string[] = []
    for (const [text, file] of squads) {
      for (const lang of LANGS) {
        const native = genericCompetitionText(text, lang)
        if (OFFICIAL.test(native)) shown.push(`${file} [${lang}] ${text} => ${native}`)
      }
    }
    expect(shown).toEqual([])
  })

  it('renames the real lines of the squads, with the article of each language', () => {
    const lines: [Lang, string, string][] = [
      ['pt', 'volante colombiano chegou da MLS para compor o meio', 'volante colombiano chegou da Liga Norte-Americana para compor o meio'],
      ['pt', 'zagueiro canhoto, opção na defesa antes de ir à MLS', 'zagueiro canhoto, opção na defesa antes de ir à Liga Norte-Americana'],
      ['pt', 'zagueiro jovem que estreou na MLS pelo Colorado Rapids', 'zagueiro jovem que estreou na Liga Norte-Americana pelo Colorado Rapids'],
      ['pt', 'Meio-campista experiente, com passagem pela MLS e Eredivisie.', 'Meio-campista experiente, com passagem pela Liga Norte-Americana e Eredivisie.'],
      ['pt', 'Lateral-direito com passagem pelo futebol europeu e MLS.', 'Lateral-direito com passagem pelo futebol europeu e Liga Norte-Americana.'],
      ['pt', 'Jovem artilheiro do Guadalajara, a Hormiga, revelacao da Liga MX.', 'Jovem artilheiro do Guadalajara, a Hormiga, revelacao da Liga Mexicana.'],
      ['pt', "Zagueiro do Philadelphia Union, campeao da Supporters' Shield 2025.", 'Zagueiro do Philadelphia Union, campeao da Taça da Temporada Regular Norte-Americana 2025.'],
      ['en', 'experienced centre-back with an MLS spell', 'experienced centre-back with a North American League spell'],
      ['en', 'fast MLS winger, a pace option in attack', 'fast North American League winger, a pace option in attack'],
      ['en', 'Young defender in the MLS.', 'Young defender in the North American League.'],
      ['en', 'Experienced goalkeeper, MLS champion with the Columbus Crew.', 'Experienced goalkeeper, North American League champion with the Columbus Crew.'],
      ['en', 'Young Guadalajara goalscorer La Hormiga, a Liga MX breakout.', 'Young Guadalajara goalscorer La Hormiga, a Mexican League breakout.'],
      ['en', "Philadelphia Union centre-back, 2025 Supporters' Shield winner.", 'Philadelphia Union centre-back, 2025 North American Regular Season Trophy winner.'],
      ['es', 'central joven que debutó en la MLS con el Colorado Rapids', 'central joven que debutó en la Liga Norteamericana con el Colorado Rapids'],
      ['es', 'Lateral derecho con paso por el fútbol europeo y la MLS.', 'Lateral derecho con paso por el fútbol europeo y la Liga Norteamericana.'],
      ['es', 'Portero experimentado, campeón de la MLS con el Columbus Crew.', 'Portero experimentado, campeón de la Liga Norteamericana con el Columbus Crew.'],
      ['es', 'Joven goleador del Guadalajara, La Hormiga, revelacion de la Liga MX.', 'Joven goleador del Guadalajara, La Hormiga, revelacion de la Liga Mexicana.'],
      ['es', "Central del Philadelphia Union, campeon de la Supporters' Shield 2025.", 'Central del Philadelphia Union, campeon de la Copa de la Temporada Regular Norteamericana 2025.'],
      // The titles of the MLS pool.
      ['pt', 'Vice da MLS 2025', 'Vice da Liga Norte-Americana 2025'],
      ['en', 'MLS 2025 runners-up', 'North American League 2025 runners-up'],
      ['es', 'Subcampeón de la MLS 2025', 'Subcampeón de la Liga Norteamericana 2025'],
      // The titles of the Liga MX pool, and the curiosities of the two new pools that name a cup.
      ['pt', 'Vice da Liga MX Apertura 2025', 'Vice da Liga Mexicana Apertura 2025'],
      ['en', 'Liga MX Apertura 2025 runners-up', 'Mexican League Apertura 2025 runners-up'],
      ['es', 'Subcampeón de la Liga MX Apertura 2025', 'Subcampeón de la Liga Mexicana Apertura 2025'],
    ]
    const endings: [Lang, string, string, string][] = [
      ['pt', '1997-toros-neza', 'O time também foi finalista da Copa México.', 'O time também foi finalista da Taça do México.'],
      ['en', '2011-morelia', 'Their 2010–11 also included the 2010 North American SuperLiga title.', 'Their 2010–11 also included the 2010 North American Leagues Trophy title.'],
      ['es', '2024-tigres-uanl', 'con dos títulos, Campeón de Campeones y Campeones Cup, y terminó', 'con dos títulos, Supertrofeo Mexicano y Supertrofeo Norteamericano, y terminó'],
      ['es', '2025-huracan', 'Su Copa Sudamericana terminó en octavos, ante Once Caldas.', 'Su Trofeo Continental terminó en octavos, ante Once Caldas.'],
      ['es', '2025-racing-club', 'fue campeón de Recopa Sudamericana ante Botafogo', 'fue campeón de Supertrofeo Continental ante Botafogo'],
      ['es', '2026-boca-juniors', 'fue además finalista de Copa Sudamericana y de Copa Argentina.', 'fue además finalista de Trofeo Continental y de Copa Nacional Argentina.'],
      ['pt', '2025-estudiantes-de-la-plata', 'que uma semana depois ganhou o Trofeo de Campeones.', 'que uma semana depois ganhou a Supertaça da Liga Argentina.'],
    ]
    for (const [lang, id, text, native] of endings) {
      const curiosity = [...squads.keys()].filter((line) => line.includes(text))
      expect(curiosity, `${id}: ${text}`).toHaveLength(1)
      expect(genericCompetitionText(curiosity[0], lang), id).toContain(native)
      // A Spanish name that turns masculine has no feminine article left before it.
      expect(genericCompetitionText(curiosity[0], lang), id).not.toMatch(/(?<![\p{L}])(?:la|una) (?:Super)?[Tt]rofeo/u)
    }
    for (const [lang, text, native] of lines) {
      expect(squads.has(text), text).toBe(true)
      expect(genericCompetitionText(text, lang)).toBe(native)
    }
  })
})

describe('the differential sweep of the aliases under review', () => {
  const reviewed = new Set(fixture.baselineAliases)
  const baseline = competitionTextFor(competitionRules
    .map((rule) => ({ ...rule, aliases: rule.aliases.filter((alias) => reviewed.has(alias)) }))
    .filter((rule) => rule.aliases.length > 0))
  const swept = sourceStrings()
  const affected: Record<string, Rendering> = {}
  for (const text of [...swept.keys()].sort()) {
    if (LANGS.some((lang) => baseline(text, lang) !== genericCompetitionText(text, lang))) affected[text] = rendering(text)
  }
  if (process.env.UPDATE_NATIVE_NAMES_SWEEP) writeFileSync(FIXTURE, `${JSON.stringify({ baselineAliases: fixture.baselineAliases, strings: affected }, null, 2)}\n`)
  const stored = process.env.UPDATE_NATIVE_NAMES_SWEEP ? affected : fixture.strings

  it('keeps every alias the catalog had before the sweep', () => {
    const catalog = new Set(competitionRules.flatMap((rule) => rule.aliases))
    expect(fixture.baselineAliases.filter((alias) => !catalog.has(alias))).toEqual([])
    expect(new Set(fixture.baselineAliases).size).toBe(fixture.baselineAliases.length)
    // The aliases under review are the ones of this file, not a typo in the baseline.
    expect([...catalog].filter((alias) => !reviewed.has(alias))).toEqual(expect.arrayContaining(['MLS', 'Liga MX', 'Liga Profesional', 'DFB-Pokal', 'MLS Cup']))
  })

  it('reads the strings of src', () => {
    expect(swept.size).toBeGreaterThan(30_000)
    expect(swept.get('zagueiro experiente com passagem pela MLS')).toBe(join('data', 'squads', 'wc2026', '2026-ecuador.json'))
  })

  it('renames only the source strings somebody reviewed, and renders them as reviewed', () => {
    const where = (text: string) => `${swept.get(text)}: ${text}`
    // A string here is renamed by an alias under review and is not in the fixture yet.
    expect(Object.keys(affected).filter((text) => !(text in stored)).map(where)).toEqual([])
    // A string here is in the fixture and no alias under review renames it any more.
    expect(Object.keys(stored).filter((text) => !(text in affected))).toEqual([])
    for (const [text, native] of Object.entries(affected)) expect(native, where(text)).toEqual(stored[text])
  })

  it('holds the 413 lines of today: the two leagues, the regular-season trophy, the European cups, the MLS, Liga MX and Argentine pools and their rooms', () => {
    const texts = Object.keys(stored)
    // 36 lines of before say "MLS"; the MLS pool adds 193 (titles and curiosities of its 43 squads, in
    // three languages), and the name of the competition itself, "MLS", is one more. The format line
    // of the MLS room in the lobby adds 3 (three languages).
    expect(texts.filter((text) => /MLS/.test(text))).toHaveLength(233)
    // 3 lines of before, the 45 titles of the Liga MX pool that say "Liga MX" (the tournaments from
    // Apertura 2012 on, in three languages) and the name of the competition itself, "Liga MX". The
    // format line of the Liga MX room in the lobby adds 3 (three languages).
    expect(texts.filter((text) => /Liga MX/.test(text))).toHaveLength(52)
    // 3 lines of before and 30 curiosities of the MLS pool.
    expect(texts.filter((text) => /Supporters' Shield/.test(text))).toHaveLength(33)
    // 83 lines of the Bundesliga, Serie A and Ligue 1 squads (the national cups, league cups and
    // super cups of Germany, Italy and France) and 6 curiosities of the MLS pool that name only the
    // U.S. Open Cup. Then 18 curiosities of the Liga MX pool (Copa México, Copa MX, Campeón de
    // Campeones and Campeones Cup, the North American SuperLiga, the CONCACAF Champions League) and
    // 18 of the Argentine pool (Copa Argentina, Trofeo de Campeones).
    expect(texts.filter((text) => !/MLS|Liga MX|Supporters' Shield/.test(text))).toHaveLength(125)
    // 42 lines of before the pools, 83 of the three European leagues, 200 of the MLS, 64 of Liga MX
    // (63 of its squads and the name of the competition), 18 of Argentina, and the 6 format lines of
    // the Liga MX and MLS rooms in the lobby.
    expect(texts).toHaveLength(413)
    for (const native of Object.values(stored)) for (const lang of LANGS) expect(native[lang]).not.toMatch(OFFICIAL)
  })
})

// The Italian league is "Serie A"; the Brazilian first division, which the apps call "1ª Divisão",
// is "Série A", also in the Spanish texts of the game. Spanish prose writes both without the accent,
// so a Spanish line about Brazil that drops it would turn Italian: this sweep is where that shows.
describe('"Serie A" and "Série A" in the native names', () => {
  const swept = sourceStrings(/(?<![\p{L}\p{N}_])s[eé]rie\s+a(?![\p{L}\p{N}_])/iu)
  const italian = /Liga Italiana|Italian League/g
  const brazilian = /1ª Divisão|Division 1|1ª División/g
  const count = (text: string, pattern: RegExp) => text.match(pattern)?.length ?? 0

  it('finds both spellings in src, and no other', () => {
    const spellings = new Set([...swept.keys()].flatMap((text) => text.match(/(?<![\p{L}\p{N}_])s[eé]rie\s+a(?![\p{L}\p{N}_])/giu) ?? []))
    expect([...spellings].sort()).toEqual(['Serie A', 'Série A'])
    expect([...swept.keys()].filter((text) => text.includes('Serie A')).length).toBeGreaterThanOrEqual(9)
    expect([...swept.keys()].filter((text) => text.includes('Série A')).length).toBeGreaterThanOrEqual(23)
  })

  it('renames "Serie A" to the Italian league and "Série A" to the first division, never one as the other', () => {
    for (const [text, file] of swept) {
      for (const lang of LANGS) {
        const shown = genericCompetitionText(text, lang)
        expect(shown, `${file} [${lang}] ${text}`).not.toMatch(/S[eé]rie A(?![\p{L}\p{N}_])/u)
        expect(count(shown, italian), `${file} [${lang}] ${text} => ${shown}`).toBe(count(text, /Serie A/g))
        expect(count(shown, brazilian), `${file} [${lang}] ${text} => ${shown}`).toBe(count(text, /Série A/g))
      }
    }
  })

  it('keeps the unaccented spelling out of the Brazilian pools and of the screens', () => {
    // The lines are about Italy: in the national-team pools (the 1994 final, Palermo, Napoli and
    // three more), in the squads of the three European leagues, and in the files that name the
    // Italian league as a competition of the game.
    const files = [...swept].filter(([text]) => text.includes('Serie A')).map(([, file]) => file)
    const italianLeagueFiles = new Set(['engine/leagues.ts', 'multiplayer.ts', 'screens/Multiplayer.tsx', 'soloCompetitions.ts', 'data/v8-legacy/seriea.json'].map((file) => join(...file.split('/'))))
    expect([...new Set(files.filter((file) => !/^data[\\/]squads[\\/](?:selecoes|wc2026|bundesliga|seriea|ligue1)[\\/]/.test(file) && !italianLeagueFiles.has(file)))]).toEqual([])
    expect(genericCompetitionText('Elegido mejor jugador de la Serie A en el título del Napoli, motor del mediocampo.', 'es'))
      .toBe('Elegido mejor jugador de la Liga Italiana en el título del Napoli, motor del mediocampo.')
    expect(genericCompetitionText('Lateral-esquerdo destaque, com passagem na Serie A.', 'pt')).toBe('Lateral-esquerdo destaque, com passagem na Liga Italiana.')
    expect(genericCompetitionText('Standout left-back, with a spell in Serie A.', 'en')).toBe('Standout left-back, with a spell in Italian League.')
    expect(genericCompetitionText('El Timbu aseguró el ascenso a la Série A con una campaña consistente, impulsado por los goles de Kieza en la segunda vuelta.', 'es'))
      .toBe('El Timbu aseguró el ascenso a la 1ª División con una campaña consistente, impulsado por los goles de Kieza en la segunda vuelta.')
    expect(genericCompetitionText('lateral-esquerdo da defesa do acesso à Série A', 'pt')).toBe('lateral-esquerdo da defesa do acesso à 1ª Divisão')
    expect(genericCompetitionText('the Série A giants only pile in at the 5th phase', 'en')).toBe('the Division 1 giants only pile in at the 5th phase')
    // The trap the sweep watches for: Spanish about Brazil without the accent reads as Italy.
    expect(genericCompetitionText('el ascenso a la Serie A de 2007', 'es')).toBe('el ascenso a la Liga Italiana de 2007')
  })
})

// One module graph per mode, booted the way main.tsx does: the build flag, then
// src/nativeCompetitionBranding, then the component.
describe.each([['app', true], ['website', false]] as const)('the legacy line of a sticker on the %s', (_name, native) => {
  const squad = (pool: string, id: string) => JSON.parse(readFileSync(join(SRC, 'data', 'squads', pool, `${id}.json`), 'utf8')) as { players: Player[] }
  const player = (pool: string, id: string, name: string) => squad(pool, id).players.find((entry) => entry.name === name)!

  async function sticker(lang: Lang, who: Player) {
    vi.resetModules()
    vi.stubEnv('VITE_NATIVE_APP', native ? '1' : '')
    await import('../src/nativeCompetitionBranding')
    const [{ isNativeExperience }, i18n, { StickerCard }] = await Promise.all([import('../src/native'), import('../src/i18n'), import('../src/components/StickerCard')])
    expect(isNativeExperience()).toBe(native)
    i18n.setLang(lang)
    const { container } = render(createElement(StickerCard, { player: who, hidden: false, disabled: false, onClick: () => {} }))
    const button = container.querySelector('button.sticker')!
    return { line: container.querySelector('.sticker-legacy')!.textContent, title: button.getAttribute('title'), text: container.textContent ?? '' }
  }

  it('names the league of each language through tr()', async () => {
    const arreaga = player('wc2026', '2026-ecuador', 'Xavier Arreaga')
    const lines: Record<Lang, [string, string]> = {
      pt: ['zagueiro experiente com passagem pela MLS', 'zagueiro experiente com passagem pela Liga Norte-Americana'],
      en: ['experienced centre-back with an MLS spell', 'experienced centre-back with a North American League spell'],
      es: ['central experimentado con paso por la MLS', 'central experimentado con paso por la Liga Norteamericana'],
    }
    for (const lang of LANGS) {
      const shown = await sticker(lang, arreaga)
      expect(shown.line).toBe(lines[lang][native ? 1 : 0])
      expect(shown.title).toBe(shown.line)
      expect(LEAK.test(shown.text)).toBe(!native)
      cleanup()
    }
  })

  it('renames a legacy line that has one language only', async () => {
    const atuesta = player('brasileirao', '2022-palmeiras', 'Atuesta')
    expect(atuesta.facts.legado).toBe('volante colombiano chegou da MLS para compor o meio')
    const shown = await sticker('pt', atuesta)
    expect(shown.line).toBe(native ? 'volante colombiano chegou da Liga Norte-Americana para compor o meio' : 'volante colombiano chegou da MLS para compor o meio')
    expect(shown.title).toBe(shown.line)
  })
})
