import { afterEach, describe, expect, it } from 'vitest'
import { genericCompetitionText } from '../src/competitionBranding'
import { createLocalizedTextRef, displayText, getLang, L, LANGS, registerDisplayTextTransform, registerLocalizedTextRefResolver, setLang, tr } from '../src/i18n'
import { competitionBlurb, competitionName, MODE_CONFIG, type League, type Mode } from '../src/engine/sim'
import { seasonFixtureCompetition, seasonFixtureDisplayLabel } from '../src/engine/season'
import { multiplayerCompetitionLabel, type MultiplayerCompetition } from '../src/multiplayer'

const originalLang = getLang()
let restore: (() => void) | undefined
afterEach(() => { restore?.(); restore = undefined; setLang(originalLang) })

const competitions: [League, Mode, MultiplayerCompetition, string, string, string][] = [
  ['wc2026', 'worldcup', 'worldcup2026', 'Copa das Seleções', 'Nations Cup', 'Copa de Selecciones'],
  ['brasileirao2026', 'roundRobin', 'brasileirao2026', 'Liga Brasileira', 'Brazilian League', 'Liga Brasileña'],
  ['brasileirao', 'copadobrasil', 'copadobrasil', 'Taça do Brasil', 'Brazilian Knockout Cup', 'Copa Brasileña'],
  ['english', 'roundRobin', 'english', 'Liga Inglesa', 'English League', 'Liga Inglesa'],
  ['libertadores', 'libertadores', 'libertadores', 'Copa Continental', 'Continental Cup', 'Copa Continental'],
  ['champions', 'champions', 'champions', 'Liga Continental', 'Continental League', 'Liga Continental'],
  ['euro', 'euro', 'euro', 'Copa Europeia', 'European Nations Cup', 'Copa Europea'],
  ['copaamerica', 'copaamerica', 'copaamerica', 'Copa das Américas', 'Americas Nations Cup', 'Copa de las Américas'],
  ['clubworldcup', 'clubworldcup', 'clubworldcup', 'Copa Global de Clubes', 'Global Club Cup', 'Copa Global de Clubes'],
]

describe('competition display branding', () => {
  it('keeps the website and server text unchanged without the native transform', () => {
    setLang('pt')
    expect(competitionName('selecoes', 'worldcup')).toBe('Copa do Mundo Clássica')
    expect(multiplayerCompetitionLabel('champions')).toBe('Champions League')
    expect(tr('Brasileirão 2009')).toBe('Brasileirão 2009')
  })

  for (const [index, lang] of LANGS.entries()) {
    it(`covers solo, multiplayer and historical text in ${lang}`, () => {
      restore = registerDisplayTextTransform(genericCompetitionText)
      setLang(lang)
      for (const [league, mode, multiplayer, ...names] of competitions) {
        expect(competitionName(league, mode)).toContain(names[index])
        expect(multiplayerCompetitionLabel(multiplayer)).toContain(names[index])
        expect(competitionBlurb(league, mode)).not.toMatch(/World Cup|Copa do Mundo|Brasileirão|Premier League|FA Cup|Libertadores|Champions|UEFA|FIFA/)
      }
      expect(competitionName('english', 'facup')).toBe(['Taça da Inglaterra', 'English Knockout Cup', 'Copa Inglesa'][index])
      expect(competitionName('selecoes', 'worldcup')).toBe(['Copa das Seleções Clássica', 'Classic Nations Cup', 'Copa de Selecciones Clásica'][index])
      expect(tr({ pt: 'Campeão da Copa do Mundo', en: 'World Cup winner', es: 'Campeón de la Copa del Mundo' }))
        .toContain(['Copa das Seleções', 'Nations Cup', 'Copa de Selecciones'][index])
    })
  }

  // The leagues and cups that have no mode of their own yet: squad texts name them.
  const squadTextNames: [{ pt: string; en: string; es: string }, string, string, string][] = [
    [{ pt: 'revelação da Liga MX', en: 'a Liga MX breakout', es: 'revelación de la Liga MX' }, 'revelação da Liga Mexicana', 'a Mexican League breakout', 'revelación de la Liga Mexicana'],
    [{ pt: 'com passagem pela MLS', en: 'with an MLS spell', es: 'con paso por la MLS' }, 'com passagem pela Liga Norte-Americana', 'with a North American League spell', 'con paso por la Liga Norteamericana'],
    [{ pt: 'astro da Major League Soccer', en: 'Major League Soccer star', es: 'estrella de la Major League Soccer' }, 'astro da Liga Norte-Americana', 'North American League star', 'estrella de la Liga Norteamericana'],
    [{ pt: 'campeão da Liga Profesional', en: 'Liga Profesional winner', es: 'campeón de la Liga Profesional de Fútbol' }, 'campeão da Liga Argentina', 'Argentine League winner', 'campeón de la Liga Argentina'],
    [{ pt: 'campeão do DFB-Pokal', en: 'DFB-Pokal winner', es: 'campeón del DFB-Pokal' }, 'campeão da Taça da Alemanha', 'German Knockout Cup winner', 'campeón de la Copa Alemana'],
    [{ pt: 'campeão da Coppa Italia', en: 'Coppa Italia winner', es: 'campeón de la Coppa Italia' }, 'campeão da Taça da Itália', 'Italian Knockout Cup winner', 'campeón de la Copa Italiana'],
    [{ pt: 'campeão da Coupe de France', en: 'Coupe de France winner', es: 'campeón de la Coupe de France' }, 'campeão da Taça da França', 'French Knockout Cup winner', 'campeón de la Copa Francesa'],
    [{ pt: 'campeão da MLS Cup', en: 'MLS Cup winner', es: 'campeón de la MLS Cup' }, 'campeão da Taça da Liga Norte-Americana', 'North American League Trophy winner', 'campeón de la Copa de la Liga Norteamericana'],
    [{ pt: 'campeão da U.S. Open Cup', en: 'US Open Cup winner', es: 'campeón de la U.S. Open Cup' }, 'campeão da Taça dos Estados Unidos', 'US Knockout Cup winner', 'campeón de la Copa Estadounidense'],
    [{ pt: 'campeão da Copa MX', en: 'Copa MX winner', es: 'campeón de la Copa MX' }, 'campeão da Taça do México', 'Mexican Knockout Cup winner', 'campeón de la Copa Mexicana'],
    [{ pt: 'campeão da Copa Argentina', en: 'Copa Argentina winner', es: 'campeón de la Copa Argentina' }, 'campeão da Taça da Argentina', 'Argentine Knockout Cup winner', 'campeón de la Copa Nacional Argentina'],
  ]

  for (const [index, lang] of LANGS.entries()) {
    it(`names the leagues and national cups of squad text in ${lang}, only with the native transform`, () => {
      setLang(lang)
      for (const [text] of squadTextNames) expect(tr(text)).toBe(text[lang])
      restore = registerDisplayTextTransform(genericCompetitionText)
      for (const [text, ...names] of squadTextNames) {
        expect(tr(text)).toBe(names[index])
        expect(displayText(names[index])).toBe(names[index])
      }
    })
  }

  it('transforms lazy squad translations at read time without changing their data or references', () => {
    restore = registerDisplayTextTransform(genericCompetitionText)
    const source = { pt: 'Copa do Mundo 1970', en: '1970 World Cup', es: 'Copa del Mundo 1970' }
    const original = { ...source }
    const ref = createLocalizedTextRef('selecoes/1970-brazil/title')
    const unregister = registerLocalizedTextRefResolver((_ref, lang) => source[lang])
    try {
      setLang('pt'); expect(tr(ref)).toBe('Copa das Seleções 1970')
      setLang('en'); expect(tr(ref)).toBe('1970 Nations Cup')
      setLang('es'); expect(tr(ref)).toBe('Copa de Selecciones 1970')
      expect(source).toEqual(original)
    } finally { unregister() }
  })

  it('displays old saved labels with generic names while keeping classification and IDs intact', () => {
    restore = registerDisplayTextTransform(genericCompetitionText)
    setLang('pt')
    const raw = 'Copa do Mundo · grupos · 1ª rodada'
    expect(seasonFixtureDisplayLabel(raw, 'brasileirao')).toBe('Copa das Seleções · grupos · 1ª rodada')
    expect(seasonFixtureCompetition(raw, 'brasileirao')).toBe('worldCup')
    expect(MODE_CONFIG.worldcup.label).toBe('Copa do Mundo')
    expect(displayText('Champions League · 2026')).toBe('Liga Continental · 2026')
  })

  it('keeps football achievements, player names and links readable', () => {
    for (const text of ['World Champions', 'Champions!', 'CHAMPIONS!', 'the greatest champions of the Americas', 'Champions of England', 'Campeones Mundiales de 1970', 'Campeã Mundial de 1930', 'ranking mundial', 'Flamengo', 'Manchester United', 'Cristiano Ronaldo']) {
      expect(genericCompetitionText(text, 'en')).toBe(text)
    }
    const url = 'https://38zero.com.br/?play=libertadores&competition=champions'
    expect(genericCompetitionText(`Libertadores: ${url}`, 'pt')).toBe(`Copa Continental: ${url}`)
    restore = registerDisplayTextTransform(genericCompetitionText)
    setLang('en')
    expect(L('/draft-brasileirao', '/brasileirao-draft')).toBe('/brasileirao-draft')
    expect(genericCompetitionText('#38zero World Cup', 'en')).toBe('#38zero Nations Cup')
    expect(genericCompetitionText('Read /draft-libertadores and https://38zero.com.br/Champions', 'en'))
      .toBe('Read /draft-libertadores and https://38zero.com.br/Champions')
  })

  it('handles longer competition names first and remains stable when formatted twice', () => {
    for (const lang of LANGS) {
      const text = genericCompetitionText('FIFA Club World Cup / UEFA Champions League / UEFA Europa League / FIFA World Cup', lang)
      expect(text).not.toMatch(/FIFA|UEFA|World Cup|Champions|Europa League/)
      expect(genericCompetitionText(text, lang)).toBe(text)
    }
    expect(genericCompetitionText('MLS Cup / MLS / Copa de la Liga Profesional / Liga Profesional / Trophée des Champions / Champions', 'pt'))
      .toBe('Taça da Liga Norte-Americana / Liga Norte-Americana / Taça da Liga Argentina / Liga Argentina / Supertaça Francesa / Liga Continental')
    expect(genericCompetitionText('1970 WORLD CUP', 'en')).toBe('1970 NATIONS CUP')
    expect(genericCompetitionText('World Cup-winning squad', 'en')).toBe('Nations Cup-winning squad')
    expect(genericCompetitionText('Copa do Mundo/Brasileirão', 'pt')).toBe('Copa das Seleções/Liga Brasileira')
    expect(genericCompetitionText('inscrições da CBF', 'pt')).toBe('inscrições da federação brasileira')
    expect(genericCompetitionText('Brasileirão Clássico', 'pt')).toBe('Liga Brasileira Clássica')
    expect(genericCompetitionText('O Brasileirão é o campeonato do Brasileirão; jogue no Mundial.', 'pt'))
      .toBe('A Liga Brasileira é o campeonato da Liga Brasileira; jogue na Copa das Seleções.')
    expect(genericCompetitionText('El Mundial y los campeones del Brasileirão', 'es'))
      .toBe('La Copa de Selecciones y los campeones de la Liga Brasileña')
  })
})
