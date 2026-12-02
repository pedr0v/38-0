// Build data-sources/<chunk>/editions.json and clubs.json of the six league chunks from the research
// files of 18 Nov 2026 (europe.json, americas.json), committed in data-sources/research/:
//
//   node scripts/build-league-editions.mjs                     write the twelve files
//   node scripts/build-league-editions.mjs --check             compare with the committed files
//   node scripts/build-league-editions.mjs --research=<dir>    read the research from another directory
//
// Nothing here is guessed. Champions, runners-up, club counts, source pages and the English Wikipedia
// club-season articles come from the research; a club-season the research found no article for keeps
// `article: null` with the reason. Club names, slugs and aliases are the hand-written table below.
// Short names and colours are copied from a squad the game already has, or stay null.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { loadGameSquads, nameKey, NATIONAL_CHUNKS, slugify } from './gameSquads.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
export const RESEARCH_DIR = join(ROOT, 'data-sources', 'research')

// Which year a squad id carries. Every plan repeats it at the top, because the titles and the
// curiosities are written from the plan and the id year is not always the year of the title.
export const SQUAD_YEAR = {
  id: 'the year the season ends, not the year in the edition label',
  example: 'Argentina, 1997 Apertura (season 1997–98): 1998-river-plate. 1996 Apertura and 1997 Clausura (season 1996–97) are one squad: 1997-river-plate.',
  namedByAnotherYear: 'a club-season whose `year` is not the `year` of its edition: a tournament played in the first half of a two-year season (Apertura, Inicial, Invierno)',
  texts: 'a title or a curiosity gives the tournament the year of its own name (Apertura 1997), never the id year; see "Which year the player reads" in data-sources/README.md',
}

// Rating tier of a club: league titles inside the researched span. A documented rule, not an opinion;
// a hand-edited tier survives a rebuild when clubs.json marks it `grounding.tier: "manual"`.
export const TIER_RULE = 'S: 10 or more league titles in the researched span; A: 3 to 9; B: 1 or 2; C: none (runner-up only)'
export const tierFor = titles => (titles >= 10 ? 'S' : titles >= 3 ? 'A' : titles >= 1 ? 'B' : 'C')

// Club identity per league. Key = the label the research uses (for the Americas, the club article
// title that groups its labels). `name` is the name the squads carry: the name the game already
// uses for that club when it has one, else the research label. `aliases` are other names of the
// same club, used to find it in the game data: they must not be the name of another club.
// `was` maps a label of a past era to the name of that time, kept on those club-seasons.
const CLUBS = {
  bundesliga: {
    '1. FC Köln': { aliases: ['FC Köln', 'Köln', 'Cologne'] },
    'Meidericher SV': { name: 'MSV Duisburg', aliases: ['Duisburg'], was: { 'Meidericher SV': 'Meidericher SV' } },
    'Werder Bremen': { aliases: ['SV Werder Bremen'] },
    'TSV 1860 Munich': { aliases: ['1860 Munich', '1860 München'] },
    'Borussia Dortmund': { aliases: ['Dortmund', 'BVB'] },
    'Eintracht Braunschweig': { aliases: ['Braunschweig'] },
    '1. FC Nürnberg': { aliases: ['FC Nürnberg', 'Nürnberg', 'Nuremberg'] },
    'Bayern Munich': { aliases: ['FC Bayern Munich', 'Bayern München', 'FC Bayern München'] },
    'Alemannia Aachen': { aliases: ['Aachen'] },
    'Borussia Mönchengladbach': { aliases: ['Mönchengladbach', 'Gladbach'] },
    'Schalke 04': { aliases: ['FC Schalke 04', 'Schalke'] },
    'Hertha BSC': { aliases: ['Hertha Berlin'] },
    'Hamburger SV': { aliases: ['Hamburg', 'HSV'] },
    'VfB Stuttgart': { aliases: ['Stuttgart'] },
    '1. FC Kaiserslautern': { aliases: ['FC Kaiserslautern', 'Kaiserslautern'] },
    'Bayer Leverkusen': { aliases: ['Bayer 04 Leverkusen', 'Leverkusen'] },
    'VfL Wolfsburg': { aliases: ['Wolfsburg'] },
    'RB Leipzig': { aliases: ['RasenBallsport Leipzig', 'Leipzig'] },
  },
  seriea: {
    Fiorentina: { aliases: ['ACF Fiorentina', 'AC Fiorentina'] },
    Milan: { aliases: ['AC Milan', 'A.C. Milan'] },
    Juventus: { aliases: ['Juventus FC'] },
    Internazionale: { name: 'Inter Milan', aliases: ['Internazionale', 'Inter', 'FC Internazionale Milano'] },
    Bologna: { aliases: ['Bologna FC 1909', 'Bologna FC'] },
    Napoli: { aliases: ['SSC Napoli', 'S.S.C. Napoli'] },
    Cagliari: { aliases: ['Cagliari Calcio'] },
    Torino: { aliases: ['Torino FC', 'AC Torino', 'Torino Calcio'] },
    Lazio: { aliases: ['SS Lazio', 'S.S. Lazio'] },
    Vicenza: { aliases: ['LR Vicenza', 'Lanerossi Vicenza'] },
    Perugia: { aliases: ['AC Perugia', 'AC Perugia Calcio'] },
    Roma: { aliases: ['AS Roma', 'A.S. Roma'] },
    'Hellas Verona': { aliases: ['Hellas Verona FC', 'Verona'] },
    Sampdoria: { aliases: ['UC Sampdoria', 'U.C. Sampdoria'] },
    Parma: { aliases: ['Parma AC', 'Parma Calcio 1913'] },
  },
  ligue1: {
    Nice: { aliases: ['OGC Nice'] },
    Lens: { aliases: ['RC Lens'] },
    'Saint-Étienne': { aliases: ['AS Saint-Étienne', 'St Etienne'] },
    Reims: { aliases: ['Stade de Reims'] },
    'Nîmes': { aliases: ['Nîmes Olympique'] },
    Monaco: { aliases: ['AS Monaco', 'AS Monaco FC'] },
    'RC Paris': { aliases: ['Racing Club de France', 'Racing Club de France Football', 'Racing Paris'] },
    Nantes: { aliases: ['FC Nantes', 'FC Nantes Atlantique'] },
    Bordeaux: { aliases: ['FC Girondins de Bordeaux', 'Girondins de Bordeaux'] },
    Marseille: { aliases: ['Olympique de Marseille'] },
    Strasbourg: { aliases: ['RC Strasbourg', 'RC Strasbourg Alsace'] },
    Sochaux: { aliases: ['FC Sochaux-Montbéliard'] },
    'Paris Saint-Germain': { aliases: ['Paris Saint-Germain FC', 'PSG'] },
    Lyon: { aliases: ['Olympique Lyonnais'] },
    Auxerre: { aliases: ['AJ Auxerre'] },
    Metz: { aliases: ['FC Metz'] },
    Lille: { aliases: ['Lille OSC', 'LOSC Lille'] },
    Montpellier: { aliases: ['Montpellier HSC'] },
  },
  ligamx: {
    'Club América': { name: 'América', aliases: ['Club América'] },
    'Toluca FC': { name: 'Toluca', aliases: ['Toluca FC', 'Deportivo Toluca'] },
    'Cruz Azul': {},
    'Club León': { name: 'León', aliases: ['Club León'] },
    'Atlético Español F.C.': { name: 'Atlético Español', aliases: [] },
    'Leones Negros UdeG': { aliases: ['Universidad de Guadalajara', 'Leones Negros'] },
    'Pumas UNAM': { aliases: ['UNAM', 'Club Universidad Nacional'] },
    'Tigres UANL': { aliases: ['UANL'] },
    'Atlante F.C.': { name: 'Atlante', aliases: ['Atlante FC'] },
    'Club Puebla': { name: 'Puebla', aliases: ['Club Puebla', 'Puebla FC'] },
    'C.D. Guadalajara': { name: 'Guadalajara', aliases: ['C.D. Guadalajara', 'Chivas', 'Chivas Guadalajara'] },
    'Club Jaiba Brava': { name: 'Tampico Madero', aliases: ['Tampico Madero FC'] },
    'C.F. Monterrey': { name: 'Monterrey', aliases: ['C.F. Monterrey', 'CF Monterrey'] },
    'Tecos F.C.': { name: 'Tecos', aliases: ['Tecos FC', 'Tecos UAG', 'Estudiantes Tecos'] },
    'Santos Laguna': {},
    'Club Necaxa': { name: 'Necaxa', aliases: ['Club Necaxa'] },
    'Atlético Celaya': { aliases: ['Celaya'] },
    'Toros Neza': {},
    'Atlas F.C.': { name: 'Atlas', aliases: ['Atlas FC'] },
    'C.F. Pachuca': { name: 'Pachuca', aliases: ['C.F. Pachuca', 'CF Pachuca'] },
    'Atlético Morelia': { name: 'Morelia', aliases: ['Monarcas Morelia', 'Atlético Morelia'] },
    'San Luis F.C.': { name: 'San Luis', aliases: ['San Luis FC'] },
    'Club Tijuana': { name: 'Tijuana', aliases: ['Club Tijuana', 'Xolos'] },
    'Querétaro F.C.': { name: 'Querétaro', aliases: ['Querétaro FC'] },
  },
  mls: {
    'D.C. United': { aliases: ['DC United'] },
    'LA Galaxy': { aliases: ['Los Angeles Galaxy'], was: { 'Los Angeles Galaxy': 'Los Angeles Galaxy' } },
    'Colorado Rapids': {},
    'Chicago Fire FC': { name: 'Chicago Fire', aliases: ['Chicago Fire FC'] },
    'Sporting Kansas City': { aliases: ['Kansas City Wizards', 'Sporting KC'], was: { 'Kansas City Wizards': 'Kansas City Wizards' } },
    'San Jose Earthquakes': {},
    'New England Revolution': {},
    'Houston Dynamo FC': { name: 'Houston Dynamo', aliases: ['Houston Dynamo FC'] },
    'Columbus Crew': { aliases: ['Columbus Crew SC'], was: { 'Columbus Crew SC': 'Columbus Crew SC' } },
    'New York Red Bulls': {},
    'Real Salt Lake': {},
    'FC Dallas': {},
    'Portland Timbers': {},
    'Seattle Sounders FC': { aliases: ['Seattle Sounders'] },
    'Toronto FC': {},
    'Atlanta United FC': { aliases: ['Atlanta United'] },
    'New York City FC': { aliases: ['NYCFC'] },
    'Los Angeles FC': { aliases: ['LAFC'] },
    'Philadelphia Union': {},
    'Inter Miami CF': { aliases: ['Inter Miami'] },
    'Vancouver Whitecaps FC': { aliases: ['Vancouver Whitecaps'] },
  },
  argentina: {
    'Estudiantes de La Plata': { aliases: ['Estudiantes (LP)', 'Estudiantes LP'] },
    'Racing Club de Avellaneda': { name: 'Racing Club', aliases: ['Racing Club de Avellaneda'] },
    'Club Atlético Independiente': { name: 'Independiente', aliases: ['Club Atlético Independiente'] },
    'San Lorenzo de Almagro': { name: 'San Lorenzo', aliases: ['San Lorenzo de Almagro'] },
    'Club Atlético Vélez Sarsfield': { name: 'Vélez Sarsfield', aliases: ['Club Atlético Vélez Sarsfield', 'Vélez'] },
    'Club Atlético River Plate': { name: 'River Plate', aliases: ['Club Atlético River Plate'] },
    'Chacarita Juniors': {},
    'Boca Juniors': { aliases: ['Club Atlético Boca Juniors'] },
    'Rosario Central': {},
    'Club Atlético Huracán': { name: 'Huracán', aliases: ['Club Atlético Huracán'] },
    "Newell's Old Boys": { aliases: ['Newells Old Boys'] },
    'Talleres de Córdoba': { aliases: ['Talleres (C)', 'Club Atlético Talleres'] },
    'Quilmes Atlético Club': { name: 'Quilmes', aliases: ['Quilmes Atlético Club'] },
    'Unión de Santa Fe': { aliases: ['Club Atlético Unión'] },
    'Argentinos Juniors': {},
    'Racing de Córdoba': { aliases: ['Racing (C)'] },
    'Ferro Carril Oeste': { aliases: ['Ferro'] },
    'Club de Gimnasia y Esgrima La Plata': { name: 'Gimnasia y Esgrima La Plata', aliases: ['Gimnasia y Esgrima (LP)', 'Gimnasia La Plata', 'Club de Gimnasia y Esgrima La Plata'] },
    'Club Atlético Colón': { name: 'Colón', aliases: ['Club Atlético Colón', 'Colón de Santa Fe'] },
    'Club Atlético Lanús': { name: 'Lanús', aliases: ['Club Atlético Lanús'] },
    'Club Atlético Banfield': { name: 'Banfield', aliases: ['Club Atlético Banfield'] },
    'Club Atlético Tigre': { name: 'Tigre', aliases: ['Club Atlético Tigre'] },
    'Arsenal de Sarandí': { aliases: ['Arsenal Fútbol Club'] },
    'Godoy Cruz Antonio Tomba': { name: 'Godoy Cruz', aliases: ['Godoy Cruz Antonio Tomba'] },
    'Defensa y Justicia': {},
    'Club Atlético Platense': { name: 'Platense', aliases: ['Club Atlético Platense'] },
    'Club Atlético Belgrano': { name: 'Belgrano', aliases: ['Club Atlético Belgrano', 'Belgrano de Córdoba'] },
  },
}

const LEAGUES = {
  bundesliga: { competition: 'Bundesliga', country: 'Germany', research: 'europe.json', poolFromYear: 1991 },
  seriea: { competition: 'Serie A', country: 'Italy', research: 'europe.json', poolFromYear: 1991 },
  ligue1: { competition: 'Ligue 1', country: 'France', research: 'europe.json', poolFromYear: 1991 },
  mls: { competition: 'Major League Soccer', country: 'United States and Canada', research: 'americas.json', poolFromYear: 1996 },
  ligamx: { competition: 'Liga MX', country: 'Mexico', research: 'americas.json', poolFromYear: null },
  argentina: { competition: 'Primera División', country: 'Argentina', research: 'americas.json', poolFromYear: null },
}
export const LEAGUE_CHUNKS = Object.keys(LEAGUES)

const wikiUrl = title => `https://en.wikipedia.org/wiki/${encodeURIComponent(title.replace(/ /g, '_'))}`
const titleOfUrl = url => decodeURIComponent(url.replace(/^https:\/\/[a-z]+\.wikipedia\.org\/wiki\//, '')).replace(/_/g, ' ')
const lastYear = season => {
  const [first, second] = season.split(/[–-]/)
  if (!second) return Number(first)
  return second.length === 4 ? Number(second) : Number(first.slice(0, 2) + second) + (Number(second) < Number(first.slice(2)) ? 100 : 0)
}
const editionId = label => slugify(label.replace(/\s*\([^()]*\)\s*$/, ''))
// The research keys four Argentine coverage rows by a shorter tournament label.
const COVERAGE_LABEL = {
  '1990–91': '1990–91 (final between Apertura and Clausura winners)',
  '2012–13': '2012–13 Superfinal (season title)',
  '2025 Liga': '2025 Campeón de Liga (tabla anual)',
  '2026 Liga': '2026 Campeón de Liga (tabla anual)',
}
const NO_ARTICLE = 'no English Wikipedia club-season article found (research of 18 Nov 2026: every title with this season prefix was listed and matched by club name)'
const NO_SQUAD_NOTE = 'the research found no readable squad block in this article'

// Colour pairs of the Champions chunk that are placeholders of its generator, not club colours:
// each is carried by unrelated clubs (Bayer Leverkusen, Marseille and Schalke 04; Sampdoria,
// Ipswich Town and Anderlecht). They are never reused.
const PLACEHOLDER_COLORS = new Set(['#9b1c31/#f7f7f7', '#552583/#fdb927'])

// Colours and short name of a club the game already has.
function gameClubIndex(root) {
  const squads = loadGameSquads(root).filter(({ chunk }) => !NATIONAL_CHUNKS.has(chunk))
  const byName = new Map()
  for (const entry of squads) byName.set(nameKey(entry.squad.club), [...(byName.get(nameKey(entry.squad.club)) ?? []), entry])
  return { byName, shared: pair => PLACEHOLDER_COLORS.has(pair.toLowerCase()) }
}

function groundClub(club, game) {
  const found = [club.name, ...club.aliases].flatMap(name => game.byName.get(nameKey(name)) ?? [])
  if (!found.length) return { shortName: null, colors: null, grounding: { shortName: null, colors: null }, gameName: null, gameSlug: null }
  // The most recent squad of the club speaks for it; ties go to the lower id.
  const latest = [...found].sort((a, b) => b.squad.year - a.squad.year || (a.squad.id < b.squad.id ? -1 : 1))[0]
  const origin = `${latest.chunk}:${latest.squad.id}`
  const pair = `${latest.squad.colors.primary}/${latest.squad.colors.secondary}`
  const champions = found.find(entry => entry.chunk === 'champions')
  return {
    shortName: latest.squad.shortName,
    colors: game.shared(pair) ? null : latest.squad.colors,
    grounding: { shortName: origin, colors: game.shared(pair) ? `not reused: ${origin} carries ${pair}, a placeholder pair of the Champions chunk` : origin },
    gameName: latest.squad.club,
    // Champions ids are `<year>-<slug>`: the same slug makes the same club-year collide on purpose.
    gameSlug: champions ? champions.squad.id.replace(/^\d{4}-/, '') : null,
  }
}

function buildLeague(chunk, research, game, existingClubs) {
  const config = LEAGUES[chunk]
  const table = CLUBS[chunk]
  const european = config.research === 'europe.json'
  const data = research[config.research][chunk]
  const problems = []

  // Research label -> club table key.
  const keyOfLabel = new Map()
  if (european) for (const row of data.coverage.rows) keyOfLabel.set(row.club, row.club)
  else for (const row of data.coverage.clubSeasons) keyOfLabel.set(row.club, row.clubPage)
  const clubOf = label => {
    const tableKey = keyOfLabel.get(label)
    if (!tableKey || !table[tableKey]) { problems.push(`club without an identity entry: ${label}`); return null }
    return tableKey
  }

  const clubs = {}
  const slugOfKey = new Map()
  for (const [tableKey, entry] of Object.entries(table)) {
    const labels = [...keyOfLabel].filter(([, value]) => value === tableKey).map(([label]) => label)
    const name = entry.name ?? tableKey
    // A research label can be ambiguous ("Arsenal", "Racing"): it is kept as a source name, not as an alias.
    const aliases = [...new Set([...(entry.aliases ?? []), tableKey].filter(alias => alias !== name))]
    const grounded = groundClub({ name, aliases }, game)
    const slug = grounded.gameSlug ?? slugify(name)
    if (clubs[slug]) problems.push(`two clubs share the slug ${slug}`)
    slugOfKey.set(tableKey, slug)
    clubs[slug] = { slug, name, shortName: grounded.shortName, colors: grounded.colors, tier: null, titles: 0, runnerUps: 0,
      aliases, sourceNames: labels, ...(entry.was ? { formerNames: entry.was } : {}), grounding: { ...grounded.grounding, tier: 'rule' } }
  }

  const editions = []
  const seasonRow = european ? null : new Map(data.coverage.clubSeasons.map(row => [`${row.club}|${row.season}`, row]))
  const clubSeason = ({ label, season, kind, article, evidence, revid, reason, note }) => {
    const tableKey = clubOf(label)
    if (!tableKey) return null
    const slug = slugOfKey.get(tableKey)
    const was = table[tableKey].was?.[label]
    return { id: `${lastYear(season)}-${slug}`, year: lastYear(season), club: slug, ...(was ? { clubName: was } : {}), kind, season, lang: 'en',
      article: article ?? null, ...(article ? { evidence, researchRevid: revid ?? null } : { reason }), ...(note ? { note } : {}) }
  }

  if (european) {
    for (const season of data.seasons) {
      const rows = data.coverage.rows.filter(row => row.endYear === season.endYear)
      const clubSeasons = rows.map(row => clubSeason({
        label: row.club, season: row.season,
        kind: row.role === 'champion' ? 'champion' : row.role === 'runnerUp' ? 'runnerup' : 'stripped',
        article: row.exists ? row.title : null,
        evidence: (row.squadEvidence ?? []).map(entry => entry.type),
        revid: row.revid, reason: NO_ARTICLE,
        note: row.exists && !row.hasSquad ? NO_SQUAD_NOTE : row.role === 'revokedChampion' ? 'finished first, title revoked: outside the champion and runner-up pool' : undefined,
      })).filter(Boolean)
      editions.push({ id: season.season.replace('–', '-'), label: season.season, season: season.season, year: season.endYear,
        status: season.champion ? 'decided' : 'unassigned', champion: season.champion, runnerUp: season.runnerUp,
        ...(season.runnerUpClubs ? { runnerUpClubs: season.runnerUpClubs } : {}), clubs: season.clubs,
        source: { lang: 'en', title: season.seasonArticle, url: wikiUrl(season.seasonArticle), revid: season.seasonArticleRevid ?? null },
        ...(season.notes ? { notes: season.notes } : {}), clubSeasons })
    }
  } else {
    const mls = chunk === 'mls'
    const all = [...data.tournaments.map(row => ({ row, decided: true })), ...data.notDecided.map(row => ({ row, decided: false }))]
    for (const { row, decided } of all) {
      const label = mls ? String(row.year) : row.label
      const champion = mls ? row.mlsCupWinner : row.champion
      const runnerUp = mls ? row.mlsCupRunnerUp : row.runnerUp
      const season = mls ? String(row.year) : row.season
      const roleRows = data.coverage.rows.filter(entry => (COVERAGE_LABEL[entry.tournament] ?? entry.tournament) === label)
      const clubSeasons = !decided ? [] : [['champion', champion], ['runnerup', runnerUp]].map(([kind, club]) => {
        const role = roleRows.find(entry => entry.club === club && entry.role === (kind === 'champion' ? 'champion' : 'runnerUp'))
        const unique = seasonRow.get(`${club}|${season}`)
        if (!role || !unique) { problems.push(`${label}: no coverage row for ${club} (${kind})`); return null }
        const redirect = unique.titleRedirectsToNonSeasonPage
        return clubSeason({ label: club, season, kind, article: unique.enArticle,
          evidence: unique.squadMethod ? [unique.squadMethod.startsWith('template') ? 'template' : 'sectionTable'] : [],
          revid: null, reason: redirect ? `the season title redirects to "${redirect}", which is not a season article` : NO_ARTICLE,
          note: unique.enArticle && !unique.parseableSquad ? NO_SQUAD_NOTE : undefined })
      }).filter(Boolean)
      editions.push({ id: editionId(label), label, season, year: mls ? row.year : (row.endYear ?? row.year),
        status: decided ? 'decided' : 'undecided', champion: champion ?? null, runnerUp: runnerUp ?? null, clubs: row.clubs,
        ...(row.format ?? row.type ? { format: row.format ?? row.type } : {}),
        ...(mls ? { supportersShield: row.supportersShield } : {}),
        source: { lang: 'en', title: titleOfUrl(row.enSeasonPage), url: row.enSeasonPage, revid: null },
        ...(row.esTournamentPage ? { otherSources: [row.esTournamentPage] } : {}),
        ...(row.note || row.status ? { notes: [row.status, row.note].filter(Boolean).join(' ') } : {}), clubSeasons })
    }
  }

  // Two different seasons of one club can end in the same year (Argentina 2013–14 "Final" and 2014
  // "Transición"). The first in edition order keeps `<year>-<club>`; the next one adds its edition label.
  const seasonOfId = new Map()
  for (const edition of editions) {
    for (const entry of edition.clubSeasons) {
      const first = seasonOfId.get(entry.id)
      if (first === undefined) seasonOfId.set(entry.id, entry.season)
      else if (first !== entry.season) {
        entry.id = `${entry.id}-${slugify(edition.label.replace(String(edition.year), ''))}`
        if (seasonOfId.has(entry.id)) problems.push(`club-season id collision: ${entry.id}`)
        seasonOfId.set(entry.id, entry.season)
      }
    }
  }

  for (const edition of editions) {
    for (const entry of edition.clubSeasons) {
      if (entry.kind === 'champion') clubs[entry.club].titles++
      if (entry.kind === 'runnerup') clubs[entry.club].runnerUps++
    }
  }
  for (const club of Object.values(clubs)) {
    club.tier = tierFor(club.titles)
    const before = existingClubs?.clubs?.[club.slug]
    for (const field of ['shortName', 'colors', 'tier']) {
      if (before?.grounding?.[field] === 'manual') { club[field] = before[field]; club.grounding[field] = 'manual' }
    }
  }

  const decided = editions.filter(edition => edition.status === 'decided').length
  const expected = european ? { editions: data.seasonCount, decided: data.seasons.filter(season => season.champion).length }
    : { editions: data.tournaments.length + data.notDecided.length, decided: data.counts.championshipsDecided }
  if (editions.length !== expected.editions) problems.push(`editions: ${editions.length}, research: ${expected.editions}`)
  if (decided !== expected.decided) problems.push(`decided: ${decided}, research: ${expected.decided}`)
  const researchSeasons = european ? data.coverage.rows.length : data.coverage.rowTotals.rows
  const planned = editions.reduce((sum, edition) => sum + edition.clubSeasons.length, 0)
  const namedByAnotherYear = editions.reduce((sum, edition) => sum + edition.clubSeasons.filter(entry => entry.year !== edition.year).length, 0)
  if (planned !== researchSeasons) problems.push(`club-season roles: ${planned}, research coverage rows: ${researchSeasons}`)

  return {
    problems,
    summary: { editions: editions.length, decided, roles: planned, withArticle: editions.reduce((sum, edition) => sum + edition.clubSeasons.filter(entry => entry.article).length, 0), clubs: Object.keys(clubs).length },
    editions: {
      chunk, league: chunk, competition: config.competition, country: config.country,
      generatedBy: 'scripts/build-league-editions.mjs', research: `${config.research}, ${european ? research[config.research].meta.generatedOn : research[config.research].meta.asOf}`,
      listSource: european ? { title: data.source.listPage, url: data.source.url, revid: data.source.revid ?? null } : null,
      squadYear: { ...SQUAD_YEAR, clubSeasonRolesNamedByAnotherYear: namedByAnotherYear },
      // First season end year of the pool the owner asked for; the fetch script starts there by default.
      pool: { fromYear: config.poolFromYear },
      // Title type per kind. A kind that is not listed here (e.g. `stripped`) is planned by nobody.
      titleTypes: { champion: 'league', runnerup: 'league' },
      rating: { reference: 'english', leagueOffset: 0 },
      editions,
    },
    clubs: { chunk, tierRule: TIER_RULE, clubs },
  }
}

export function buildAll({ researchDir = RESEARCH_DIR, root = ROOT } = {}) {
  const research = Object.fromEntries(['europe.json', 'americas.json'].map(file => [file, JSON.parse(readFileSync(join(researchDir, file), 'utf8'))]))
  const game = gameClubIndex(root)
  return Object.fromEntries(LEAGUE_CHUNKS.map(chunk => {
    const clubsFile = join(root, 'data-sources', chunk, 'clubs.json')
    return [chunk, buildLeague(chunk, research, game, existsSync(clubsFile) ? JSON.parse(readFileSync(clubsFile, 'utf8')) : null)]
  }))
}

function main() {
  const args = process.argv.slice(2)
  const researchDir = args.find(arg => arg.startsWith('--research='))?.slice('--research='.length) || RESEARCH_DIR
  const check = args.includes('--check')
  if (args.some(arg => !arg.startsWith('--research=') && arg !== '--check')) {
    throw new Error('Usage: node scripts/build-league-editions.mjs [--check] [--research=<dir with europe.json and americas.json>]')
  }
  let failed = false
  for (const [chunk, built] of Object.entries(buildAll({ researchDir }))) {
    const { summary, problems } = built
    console.log(`${chunk}: ${summary.editions} editions (${summary.decided} decided), ${summary.roles} club-season roles, ${summary.withArticle} with an article, ${summary.clubs} clubs`)
    for (const problem of problems) { failed = true; console.error(`  MISMATCH ${chunk}: ${problem}`) }
    for (const file of ['editions', 'clubs']) {
      const path = join(ROOT, 'data-sources', chunk, `${file}.json`)
      const text = `${JSON.stringify(built[file], null, 2)}\n`
      if (check) {
        if (!existsSync(path) || readFileSync(path, 'utf8') !== text) { failed = true; console.error(`  DIFFERENT ${path}`) }
      } else {
        mkdirSync(dirname(path), { recursive: true })
        writeFileSync(path, text)
      }
    }
  }
  if (failed) process.exitCode = 1
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { main() } catch (error) { console.error(error.message); process.exitCode = 1 }
}
