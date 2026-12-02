type Language = 'pt' | 'en' | 'es'
type Names = Record<Language, string>
type Rule = { aliases: string[]; names: Names; caseSensitive?: boolean }

// These names affect display text only. Keep competition IDs and stored match labels unchanged.
export const competitionRules: Rule[] = [
  { aliases: ['FIFA Club World Championship', 'FIFA Club World Cup', 'Club World Cup', 'Copa do Mundo de Clubes', 'Copa Mundial de Clubes', 'Mundial de Clubes'], names: { pt: 'Copa Global de Clubes', en: 'Global Club Cup', es: 'Copa Global de Clubes' } },
  { aliases: ['Copas do Mundo', 'World Cups', 'Copas del Mundo', 'Mundiales'], names: { pt: 'Copas das Seleções', en: 'Nations Cups', es: 'Copas de Selecciones' } },
  { aliases: ['FIFA World Cup', 'Copa do Mundo', 'World Cup', 'Copa del Mundo', 'Copa Mundial', 'Mundial'], names: { pt: 'Copa das Seleções', en: 'Nations Cup', es: 'Copa de Selecciones' } },
  { aliases: ['Copa de 2026', 'Copa 2026'], names: { pt: 'Copa das Seleções 2026', en: 'Nations Cup 2026', es: 'Copa de Selecciones 2026' } },
  { aliases: ['Brasileirão Clássico', 'Classic Brasileirão', 'Brasileirão Clásico'], names: { pt: 'Liga Brasileira Clássica', en: 'Classic Brazilian League', es: 'Liga Brasileña Clásica' } },
  { aliases: ['Campeonato Brasileiro', 'Brazilian Championship', 'Brasileirão', 'Brasileirao'], names: { pt: 'Liga Brasileira', en: 'Brazilian League', es: 'Liga Brasileña' } },
  { aliases: ['Copa do Brasil', 'Copa de Brasil', 'Brazilian Cup'], names: { pt: 'Taça do Brasil', en: 'Brazilian Knockout Cup', es: 'Copa Brasileña' } },
  { aliases: ['English Premier League', 'Premier League', 'Premiership'], names: { pt: 'Liga Inglesa', en: 'English League', es: 'Liga Inglesa' } },
  { aliases: ['Emirates FA Cup', 'FA Cup'], names: { pt: 'Taça da Inglaterra', en: 'English Knockout Cup', es: 'Copa Inglesa' } },
  { aliases: ['CONMEBOL Libertadores', 'Copa Libertadores', 'Libertadores'], names: { pt: 'Copa Continental', en: 'Continental Cup', es: 'Copa Continental' } },
  { aliases: ['UEFA Champions League', 'Champions League', 'European Cup', 'Copa dos Campeões', 'Liga dos Campeões', 'Copa de Europa'], names: { pt: 'Liga Continental', en: 'Continental League', es: 'Liga Continental' } },
  { aliases: ['Champions'], caseSensitive: true, names: { pt: 'Liga Continental', en: 'Continental League', es: 'Liga Continental' } },
  { aliases: ['UEFA Europa League', 'Europa League', 'UEFA Cup', 'Copa da UEFA', 'Copa de la UEFA', 'Copa UEFA'], names: { pt: 'Taça Europeia', en: 'European Trophy', es: 'Trofeo Europeo' } },
  { aliases: ["European Cup Winners’ Cup", "European Cup Winners' Cup", "Cup Winners' Cup", 'Recopa Europeia', 'Recopa de Europa'], names: { pt: 'Taça dos Vencedores', en: 'Winners Trophy', es: 'Trofeo de Ganadores' } },
  { aliases: ['UEFA Europa Conference League', 'UEFA Conference League', 'Europa Conference League', 'Conference League'], names: { pt: 'Liga Europeia de Clubes', en: 'European Club League', es: 'Liga Europea de Clubes' } },
  { aliases: ['UEFA European Championship', 'European Championship', 'Campeonato Europeu', 'UEFA Euro', 'Eurocopa'], names: { pt: 'Copa Europeia', en: 'European Nations Cup', es: 'Copa Europea' } },
  { aliases: ['Euro', 'EURO'], caseSensitive: true, names: { pt: 'Copa Europeia', en: 'European Nations Cup', es: 'Copa Europea' } },
  { aliases: ['CONMEBOL Copa América', 'Copa América', 'Copa America', 'Campeonato Sul-Americano', 'South American Championship', 'Campeonato Sudamericano'], names: { pt: 'Copa das Américas', en: 'Americas Nations Cup', es: 'Copa de las Américas' } },
  { aliases: ['Copa Sul-Americana', 'Copa Sudamericana', 'Sudamericana'], names: { pt: 'Taça Continental', en: 'Continental Trophy', es: 'Trofeo Continental' } },
  { aliases: ['FIFA Intercontinental Cup', 'Intercontinental Cup', 'Copa Intercontinental', 'Taça Intercontinental'], names: { pt: 'Taça Global', en: 'Global Trophy', es: 'Trofeo Global' } },
  { aliases: ['UEFA Super Cup', 'European Super Cup', 'Supercopa da UEFA'], names: { pt: 'Supertaça Europeia', en: 'European Super Trophy', es: 'Supertrofeo Europeo' } },
  { aliases: ['Recopa Sudamericana', 'Recopa Sul-Americana'], names: { pt: 'Supertaça Continental', en: 'Continental Super Trophy', es: 'Supertrofeo Continental' } },
  { aliases: ['FIFA Confederations Cup', 'Confederations Cup', 'Copa das Confederações', 'Copa Confederaciones'], names: { pt: 'Taça das Seleções', en: 'Nations Trophy', es: 'Trofeo de Selecciones' } },
  { aliases: ['UEFA Nations League', 'Nations League', 'Liga das Nações', 'Liga de las Naciones'], names: { pt: 'Liga das Seleções', en: 'National Teams League', es: 'Liga de Selecciones' } },
  { aliases: ['African Cup of Nations', 'Africa Cup of Nations', 'Copa Africana de Nações', 'Copa Africana de Naciones', 'AFCON'], names: { pt: 'Copa das Seleções Africanas', en: 'African Nations Tournament', es: 'Copa de Selecciones Africanas' } },
  { aliases: ['AFC Asian Cup', 'Asian Cup', 'Copa da Ásia', 'Copa Asiática'], names: { pt: 'Copa das Seleções Asiáticas', en: 'Asian Nations Tournament', es: 'Copa de Selecciones Asiáticas' } },
  { aliases: ['CONCACAF Gold Cup', 'Gold Cup', 'Copa Ouro', 'Copa Oro'], names: { pt: 'Taça das Américas', en: 'Americas Nations Trophy', es: 'Trofeo de las Américas' } },
  { aliases: ['Carabao Cup', 'EFL Cup', 'League Cup', 'Copa da Liga Inglesa'], names: { pt: 'Taça da Liga Inglesa', en: 'English League Trophy', es: 'Trofeo de la Liga Inglesa' } },
  { aliases: ['FA Community Shield', 'Community Shield', 'Charity Shield'], names: { pt: 'Supertaça Inglesa', en: 'English Super Trophy', es: 'Supertrofeo Inglés' } },
  { aliases: ['Copa del Rey', 'Copa do Rei'], names: { pt: 'Taça da Espanha', en: 'Spanish Knockout Cup', es: 'Copa Española' } },
  { aliases: ['Taça Brasil', 'Torneio Roberto Gomes Pedrosa', 'Robertão', 'Copa União'], names: { pt: 'Torneio Nacional', en: 'National Tournament', es: 'Torneo Nacional' } },
  // Spanish writes the article plus the common noun the same way ("la liga", "la Liga", "LA LIGA"),
  // and the game has leagues of its own. Only the exact spellings of the name are the competition.
  { aliases: ['La Liga', 'LaLiga', 'LALIGA'], caseSensitive: true, names: { pt: 'Liga Espanhola', en: 'Spanish League', es: 'Liga Española' } },
  { aliases: ['Bundesliga'], names: { pt: 'Liga Alemã', en: 'German League', es: 'Liga Alemana' } },
  { aliases: ['Serie A'], names: { pt: 'Liga Italiana', en: 'Italian League', es: 'Liga Italiana' } },
  { aliases: ['Ligue 1'], names: { pt: 'Liga Francesa', en: 'French League', es: 'Liga Francesa' } },
  { aliases: ['Liga MX'], names: { pt: 'Liga Mexicana', en: 'Mexican League', es: 'Liga Mexicana' } },
  { aliases: ['Major League Soccer'], names: { pt: 'Liga Norte-Americana', en: 'North American League', es: 'Liga Norteamericana' } },
  // An acronym is the competition only in capitals.
  { aliases: ['MLS'], caseSensitive: true, names: { pt: 'Liga Norte-Americana', en: 'North American League', es: 'Liga Norteamericana' } },
  // Spanish also writes "la primera liga profesional de fútbol", and other countries name their league
  // "Liga Profesional Saudí" or "Superliga": only these spellings are the Argentine league. "Apertura",
  // "Clausura" and "Primera División" are ordinary words and stay out of the catalog.
  { aliases: ['Liga Profesional de Fútbol', 'Liga Profesional de Futbol', 'Liga Profesional de fútbol', 'Liga Profesional de futbol', 'Liga Profesional de Argentina', 'Liga Profesional Argentina', 'Liga Profesional argentina', 'Liga Profesional'], caseSensitive: true, names: { pt: 'Liga Argentina', en: 'Argentine League', es: 'Liga Argentina' } },
  { aliases: ['Superliga Argentina', 'Argentine Superliga'], names: { pt: 'Liga Argentina', en: 'Argentine League', es: 'Liga Argentina' } },
  { aliases: ['DFB-Pokal', 'DFB Pokal'], names: { pt: 'Taça da Alemanha', en: 'German Knockout Cup', es: 'Copa Alemana' } },
  { aliases: ['DFL-Supercup', 'DFB-Supercup', 'DFL Supercup', 'DFB Supercup'], names: { pt: 'Supertaça Alemã', en: 'German Super Trophy', es: 'Supertrofeo Alemán' } },
  { aliases: ['Coppa Italia', 'Copa Italia'], names: { pt: 'Taça da Itália', en: 'Italian Knockout Cup', es: 'Copa Italiana' } },
  { aliases: ['Supercoppa Italiana', 'Supercoppa'], names: { pt: 'Supertaça Italiana', en: 'Italian Super Trophy', es: 'Supertrofeo Italiano' } },
  { aliases: ['Coupe de France'], names: { pt: 'Taça da França', en: 'French Knockout Cup', es: 'Copa Francesa' } },
  { aliases: ['Coupe de la Ligue'], names: { pt: 'Taça da Liga Francesa', en: 'French League Trophy', es: 'Trofeo de la Liga Francesa' } },
  { aliases: ['Trophée des Champions', 'Trophee des Champions'], names: { pt: 'Supertaça Francesa', en: 'French Super Trophy', es: 'Supertrofeo Francés' } },
  { aliases: ['MLS Cup'], names: { pt: 'Taça da Liga Norte-Americana', en: 'North American League Trophy', es: 'Copa de la Liga Norteamericana' } },
  // The plural is its own name: without it "two MLS Cups" would be the league plus "Cups".
  { aliases: ['MLS Cups'], names: { pt: 'Taças da Liga Norte-Americana', en: 'North American League Trophies', es: 'Copas de la Liga Norteamericana' } },
  { aliases: ['Lamar Hunt U.S. Open Cup', 'Lamar Hunt US Open Cup', 'U.S. Open Cup', 'US Open Cup'], names: { pt: 'Taça dos Estados Unidos', en: 'US Knockout Cup', es: 'Copa Estadounidense' } },
  { aliases: ["Supporters' Shield", 'Supporters’ Shield', 'Supporters Shield'], names: { pt: 'Taça da Temporada Regular Norte-Americana', en: 'North American Regular Season Trophy', es: 'Copa de la Temporada Regular Norteamericana' } },
  { aliases: ['Leagues Cup'], names: { pt: 'Taça das Ligas Norte-Americanas', en: 'North American Leagues Trophy', es: 'Copa de las Ligas Norteamericanas' } },
  { aliases: ['Campeones Cup'], names: { pt: 'Supertaça Norte-Americana', en: 'North American Super Trophy', es: 'Supertrofeo Norteamericano' } },
  // The tournament of the MLS and Liga MX clubs of 2007 to 2010, the forerunner of the Leagues Cup:
  // the same generic name. "SuperLiga" alone is no alias, as "Superliga" is the league of other countries.
  { aliases: ['North American SuperLiga', 'SuperLiga Norte-Americana', 'SuperLiga Norteamericana'], names: { pt: 'Taça das Ligas Norte-Americanas', en: 'North American Leagues Trophy', es: 'Copa de las Ligas Norteamericanas' } },
  // "O campeonato canadense" and "the Canadian championship" are ordinary words for any title of
  // the country: only the capitalised name is the cup.
  { aliases: ['Canadian Championship', 'Campeonato Canadense', 'Campeonato Canadiense'], caseSensitive: true, names: { pt: 'Taça do Canadá', en: 'Canadian Knockout Cup', es: 'Copa Canadiense' } },
  // The continental cup of the North American clubs, under its two names (Champions League until
  // 2023, Champions Cup since). Longer than "Champions League" and "Liga dos Campeões", so it wins.
  { aliases: ['CONCACAF Champions League', 'CONCACAF Champions Cup', 'Liga dos Campeões da CONCACAF', 'Copa dos Campeões da CONCACAF', 'Liga de Campeones de la CONCACAF', 'Copa de Campeones de la CONCACAF'], names: { pt: 'Copa Continental Norte-Americana', en: 'North American Continental Cup', es: 'Copa Continental Norteamericana' } },
  // "Copa México" was the name of the cup until 1997; "Copa MX" is the one of its return in 2012.
  { aliases: ['Copa MX', 'Copa México', 'Copa Mexico'], names: { pt: 'Taça do México', en: 'Mexican Knockout Cup', es: 'Copa Mexicana' } },
  // "El campeón de campeones" and "el trofeo de campeones" are ordinary Spanish praise.
  { aliases: ['Campeón de Campeones', 'Campeon de Campeones'], caseSensitive: true, names: { pt: 'Supertaça Mexicana', en: 'Mexican Super Trophy', es: 'Supertrofeo Mexicano' } },
  // The Spanish pattern of a national cup ("Copa Inglesa") would repeat the official name here.
  { aliases: ['Copa Argentina'], names: { pt: 'Taça da Argentina', en: 'Argentine Knockout Cup', es: 'Copa Nacional Argentina' } },
  { aliases: ['Copa de la Liga Profesional'], caseSensitive: true, names: { pt: 'Taça da Liga Argentina', en: 'Argentine League Trophy', es: 'Trofeo de la Liga Argentina' } },
  { aliases: ['Trofeo de Campeones'], caseSensitive: true, names: { pt: 'Supertaça da Liga Argentina', en: 'Argentine League Super Trophy', es: 'Supertrofeo de la Liga Argentina' } },
  { aliases: ['Supercopa Argentina'], names: { pt: 'Supertaça Argentina', en: 'Argentine Super Trophy', es: 'Supertrofeo Argentino' } },
  ...(['A', 'B', 'C', 'D'] as const).map((division, index) => ({
    aliases: [`Série ${division}`],
    names: { pt: `${index + 1}ª Divisão`, en: `Division ${index + 1}`, es: `${index + 1}ª División` },
  })),
  { aliases: ['EFL Championship', 'Championship'], caseSensitive: true, names: { pt: '2ª Divisão Inglesa', en: 'English Division 2', es: '2ª División Inglesa' } },
  { aliases: ['EFL League One', 'League One'], names: { pt: '3ª Divisão Inglesa', en: 'English Division 3', es: '3ª División Inglesa' } },
  { aliases: ['EFL League Two', 'League Two'], names: { pt: '4ª Divisão Inglesa', en: 'English Division 4', es: '4ª División Inglesa' } },
  { aliases: ['Glória Eterna', 'Gloria Eterna'], names: { pt: 'taça continental', en: 'continental trophy', es: 'copa continental' } },
  { aliases: ['FIFA'], names: { pt: 'federação internacional', en: 'international federation', es: 'federación internacional' } },
  { aliases: ['UEFA'], names: { pt: 'federação europeia', en: 'European federation', es: 'federación europea' } },
  { aliases: ['CONMEBOL'], names: { pt: 'federação sul-americana', en: 'South American federation', es: 'federación sudamericana' } },
  { aliases: ['CBF'], names: { pt: 'federação brasileira', en: 'Brazilian federation', es: 'federación brasileña' } },
]

const escapePattern = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+')
const spanishSentenceStart = /(?:^|[.!?…:;·•|—–\n])[\s¡¿(«“"']*$/u
const articles: Record<string, string> = { do: 'da', no: 'na', ao: 'à', pelo: 'pela', o: 'a', an: 'a', del: 'de la', al: 'a la', el: 'la' }

// The display transform of a set of rules. The apps use the whole catalog; the sweep of
// tests/native-league-names.test.ts compares it with the catalog minus the aliases under review.
export function competitionTextFor(rules: Rule[]): (text: string, lang: Language) => string {
  const aliases = rules.flatMap((rule) => rule.aliases.map((alias) => ({ alias, ...rule })))
    .sort((a, b) => b.alias.length - a.alias.length)
  const pattern = new RegExp(`(?:https?:\\/\\/|mailto:)\\S+|(?<!\\S)/\\S+|(?<![\\p{L}\\p{N}_])(?:${aliases.map(({ alias }) => escapePattern(alias)).join('|')})(?![\\p{L}\\p{N}_])`, 'giu')
  const byAlias = new Map(aliases.map((rule) => [rule.alias.toLowerCase(), rule]))
  const feminineNames = {
    pt: rules.map((rule) => rule.names.pt).filter((name) => /^(?:Copa|Liga|Taça|Supertaça|federação)\b/.test(name)),
    es: rules.map((rule) => rule.names.es).filter((name) => /^(?:Copa|Liga|federación)\b/.test(name)),
  }
  // English names that open with a consonant sound: "an MLS spell" becomes "a North American League
  // spell". The other way round stays as written, because Portuguese text shown in English has an
  // "a" of its own ("venceu a Premier League").
  const consonantNames = rules.map((rule) => rule.names.en).filter((name) => /^(?:[^aeiou]|eu|u)/i.test(name))
  const articlePatterns = {
    pt: new RegExp(`\\b(do|no|ao|pelo|o) (?=(?:${feminineNames.pt.map(escapePattern).join('|')}))`, 'giu'),
    en: new RegExp(`\\b(an) (?=(?:${consonantNames.map(escapePattern).join('|')}))`, 'giu'),
    es: new RegExp(`\\b(del|al|el) (?=(?:${feminineNames.es.map(escapePattern).join('|')}))`, 'giu'),
  }
  // "La Liga MX" and "La Liga Profesional" are the article plus a longer name of the catalog.
  const longerLeagueName = new RegExp(`^(?:${aliases.filter(({ alias }) => alias.startsWith('Liga ')).map(({ alias }) => escapePattern(alias.slice(4))).join('|')})(?![\\p{L}\\p{N}_])`, 'u')

  // The generic name of one catalog match, or null when the words are not a competition there.
  function competitionName(rule: Rule, match: string, offset: number, text: string, lang: Language): string | null {
    if (rule.caseSensitive && !rule.aliases.includes(match)) return null
    const before = text.slice(0, offset)
    const after = text.slice(offset + match.length)
    // "World Champions", "Champions!" and "Campeones Mundiales" describe winners,
    // not competitions. Likewise, keep the adjective in "futebol mundial" intact.
    if (match === 'Champions' && (/\b(?:World|European|English|Brazilian)\s+$/i.test(before) || /^(?:!|\s+of\b)/.test(after))) return null
    if (/^mundial(?:es)?$/i.test(match) && (/\b(?:campe[aã]o|campeã|campe[oó]n|campeona|campeones|subcampeones|f[uú]tbol|futebol|ranking)\s+$/i.test(before) || match === 'mundial')) return null
    // A Spanish sentence that opens with "La Liga" is the capitalised article plus the noun
    // ("La Liga del Fin de Semana está cerrada."), so the name only counts after other words.
    if (lang === 'es' && match === 'La Liga' && spanishSentenceStart.test(before)) return null
    if (match === 'La Liga' && longerLeagueName.test(after)) return null
    // "Liga Profesional Saudí" and "Liga Profesional de Irán" are the leagues of other countries.
    if (match === 'Liga Profesional' && /^\s+(?:de\s+)?\p{Lu}/u.test(after)) return null
    const name = rule.names[lang]
    const acronym = /^[A-Z]{2,8}$/.test(match) && rule.aliases.includes(match)
    return !acronym && match === match.toUpperCase() ? name.toUpperCase() : name
  }

  return (text, lang) => {
    // L() also selects URLs. Preserve paths, query values, and external destinations.
    if (/^(?:https?:|mailto:|\/|#|\?)\S*$/i.test(text)) return text
    let renamed = ''
    let copied = 0
    pattern.lastIndex = 0
    for (let found = pattern.exec(text); found; found = pattern.exec(text)) {
      const [match] = found
      // No rule: a URL or a path inside the text, which stays as it is.
      const rule = byAlias.get(match.replace(/\s+/g, ' ').toLowerCase())
      const name = rule ? competitionName(rule, match, found.index, text, lang) : match
      // Words that are not a competition here must not hide one that starts inside them:
      // "la Liga de las Naciones" is the article plus "Liga de las Naciones".
      if (name === null) { pattern.lastIndex = found.index + 1; continue }
      renamed += text.slice(copied, found.index) + name
      copied = found.index + match.length
    }
    renamed += text.slice(copied)
    return renamed.replace(articlePatterns[lang], (match, article: string) => {
      const replacement = articles[article.toLowerCase()]
      if (article === article.toUpperCase()) return replacement.toUpperCase() + ' '
      if (article[0] === article[0].toUpperCase()) return replacement[0].toUpperCase() + replacement.slice(1) + ' '
      return match.replace(article, replacement)
    })
  }
}

export const genericCompetitionText = competitionTextFor(competitionRules)
