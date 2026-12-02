// The squad pages of the English site: which game pools each page shows and the text around the
// data. The squad names, titles, trivia and players come from src/data/squads/<pool>/*.json; nothing
// here states a football fact that the data does not hold.
//
// Placeholders filled by scripts/site-content.mjs:
//   {{squads:a+b}}   number of squads in the pools      {{players:a+b}}  number of players
//   {{years:a+b}}    first–last year                    {{type:pool:titleType}}  squads of one type
//   {{typeyears:pool:titleType}}  first–last year of the squads of one type
//   {{collection:squads|firstYear|lastYear}}  SQUAD_COLLECTION of src/data/poolStats.ts

export const SQUAD_PAGES = [
  {
    slug: 'world-cup-squads',
    pools: ['selecoes'],
    play: 'world-cup',
    navLabel: 'World Cup classics',
    title: 'World Cup Squads: {{squads:selecoes}} Legendary National Teams | 38-0',
    description: 'The {{squads:selecoes}} historic World Cup squads of 38-0, from {{years:selecoes}}: every champion and runner-up, the icons and the dark horses, with the story of each team.',
    h1: 'World Cup squads',
    lede: 'The {{squads:selecoes}} national teams of the Classic World Cup, from {{years:selecoes}}, with the story and the stars of each one.',
    intro: [
      'The Classic World Cup of 38-0 is drafted from <strong>{{squads:selecoes}} national teams and {{players:selecoes}} players</strong>. Each team is the real squad of one tournament. All {{type:selecoes:wcwinner}} world champions from {{years:selecoes}} are here, next to the {{type:selecoes:wcrunnerup}} sides they beat in the final. The rest of the pool is made of teams that never lifted the trophy but are remembered anyway: semi-finalists, quarter-finalists and a few sides that went home early and still left a mark.',
      'In the game you sign one player from each squad the draw offers, so a team can pair Pelé with Franz Beckenbauer and Johan Cruyff. The same squads are your opponents in a 48-team tournament with the format of 2026, described in the <a href="/competitions#world-cup">competitions guide</a>.',
      'The teams are listed by decade. Under each one you will find the note the game shows about that squad and its five highest-rated players.',
    ],
    group: 'decade',
  },
  {
    slug: 'world-cup-2026-squads',
    pools: ['wc2026'],
    play: 'world-cup-2026',
    navLabel: 'World Cup 2026',
    title: 'World Cup 2026 Squads: All 48 Nations | 38-0',
    description: 'The 48 national teams of the 2026 World Cup as they are in 38-0, each with its story and its key players. Draft a XI from them and play the tournament.',
    h1: 'World Cup 2026 squads',
    lede: 'The 48 nations of the 2026 World Cup, with the story of each team on the way to the tournament and its key players.',
    intro: [
      'The 2026 World Cup is the first with 48 teams, and 38-0 has all of them: <strong>{{squads:wc2026}} squads and {{players:wc2026}} players</strong>. This edition of the World Cup mode is drafted only from these teams, so the XI you build is a selection of the present, not of history.',
      'The tournament follows the real format: twelve groups of four, a round of 32 and single-match knockouts to the final. The <a href="/competitions#world-cup">competitions guide</a> has the details, and the <a href="/world-cup-squads">Classic World Cup squads</a> are on their own page.',
      'The nations are in alphabetical order. The note under each one is the text the game shows about that team.',
    ],
    group: 'alphabetical',
    hideTitle: true,
  },
  {
    slug: 'brasileirao-squads',
    pools: ['brasileirao', 'brasileirao2026'],
    play: 'brasileirao',
    navLabel: 'Brasileirão',
    title: 'Brasileirão Squads: {{squads:brasileirao}} Historic Brazilian Teams | 38-0',
    description: 'The historic Brazilian squads of 38-0, from {{years:brasileirao}}: league champions and runners-up, Copa Libertadores and Copa do Brasil winners, with the story of each team.',
    h1: 'Brasileirão squads',
    lede: 'The Brazilian clubs of 38-0: {{squads:brasileirao}} historic squads from {{years:brasileirao}} and the {{squads:brasileirao2026}} clubs of the 2026 season.',
    intro: [
      'The Classic Brasileirão is drafted from <strong>{{squads:brasileirao}} squads and {{players:brasileirao}} players</strong>. The pool has the champion and the runner-up of every Brazilian league season from {{typeyears:brasileirao:brasileirao}}, together with the Brazilian clubs that won the Copa Libertadores or the Copa do Brasil. That covers Pelé\'s Santos, Zico\'s Flamengo, the São Paulo of Telê Santana and the champions of the round-robin era.',
      'The same pool feeds three formats (Pontos Corridos, Mata-Mata and Copa do Brasil) and joins the continental sides in the Copa Libertadores. The <a href="/competitions#brasileirao">competitions guide</a> explains each format.',
      'The squads are listed by decade. The 2020s also include the {{squads:brasileirao2026}} clubs of Brasileirão 2026, the edition of the game played with the players of the current season.',
    ],
    group: 'decade',
  },
  {
    slug: 'premier-league-squads',
    pools: ['english'],
    play: 'premier-league',
    navLabel: 'Premier League',
    title: 'Premier League Squads: {{squads:english}} Historic English Teams | 38-0',
    description: 'The {{squads:english}} historic English squads of 38-0, from {{years:english}}: league champions and runners-up, FA Cup winners and European finalists, with the story of each.',
    h1: 'Premier League squads',
    lede: 'The English clubs of 38-0: {{squads:english}} squads from {{years:english}}, from the First Division champions to the Premier League era.',
    intro: [
      'The Premier League and FA Cup modes are drafted from <strong>{{squads:english}} squads and {{players:english}} players</strong>. The pool has English league champions and runners-up, FA Cup winners and the clubs that reached European finals, from {{years:english}}. It runs from the First Division sides of the 1950s to the champions of the Premier League era, Arsenal\'s unbeaten team of 2004 included.',
      'In the league mode twenty of these squads play 38 rounds, home and away. In the FA Cup they are the giants that enter in the third round, after the <a href="/cup-underdog-squads">lower-division sides</a>. The <a href="/competitions#premier-league">competitions guide</a> explains both.',
      'The squads are listed by decade, with the note the game shows about each one and its five highest-rated players.',
    ],
    group: 'decade',
  },
  {
    slug: 'libertadores-squads',
    pools: ['libertadores'],
    play: 'libertadores',
    navLabel: 'Copa Libertadores',
    title: 'Copa Libertadores Squads: {{squads:libertadores}} South American Teams | 38-0',
    description: 'The {{squads:libertadores}} South American squads of the Copa Libertadores mode of 38-0, from {{years:libertadores}}, with the story of each campaign and its key players.',
    h1: 'Copa Libertadores squads',
    lede: 'The South American clubs of the Libertadores mode: {{squads:libertadores}} squads from {{years:libertadores}}, with the story of each campaign.',
    intro: [
      'The Copa Libertadores mode adds <strong>{{squads:libertadores}} continental squads and {{players:libertadores}} players</strong> to the <a href="/brasileirao-squads">Brazilian pool</a>. They are the clubs of the great Libertadores campaigns from {{years:libertadores}}, from Peñarol and Independiente to Boca Juniors and River Plate, along with Copa Sudamericana sides.',
      'It is the hardest draft in the game: only one of your eleven draws comes from the strongest squads. The tournament has 32 clubs, eight groups and two-legged knockouts up to a single-match final, as the <a href="/competitions#libertadores">competitions guide</a> explains.',
      'The squads are listed by decade, with the note the game shows about each campaign and its five highest-rated players.',
    ],
    group: 'decade',
  },
  {
    slug: 'euro-squads',
    pools: ['euro'],
    play: 'euro',
    navLabel: 'UEFA Euro',
    title: 'Euro Squads: {{squads:euro}} European Championship Teams | 38-0',
    description: 'The {{squads:euro}} European Championship squads of 38-0, from {{years:euro}}: every champion and runner-up plus historic campaigns, with the key players of each team.',
    h1: 'Euro squads',
    lede: 'The national teams of the UEFA Euro mode: {{squads:euro}} squads from {{years:euro}}, champions, runners-up and historic campaigns.',
    intro: [
      'The UEFA Euro mode is drafted from <strong>{{squads:euro}} squads and {{players:euro}} players</strong>. The pool has the {{type:euro:eurowinner}} European champions from {{years:euro}}, the {{type:euro:eurorunnerup}} runners-up and other campaigns of the tournament\'s history.',
      'The tournament uses the format of 2024, with 24 teams in six groups and single-match knockouts, as the <a href="/competitions#euro">competitions guide</a> explains.',
      'The squads are listed by decade, with the note the game shows about each one and its five highest-rated players.',
    ],
    group: 'decade',
  },
  {
    slug: 'cup-underdog-squads',
    pools: ['cup', 'englishcup'],
    play: 'fa-cup',
    navLabel: 'Cup underdogs',
    title: 'Cup Underdogs: {{squads:cup+englishcup}} Lower-Division Squads | 38-0',
    description: 'The {{squads:cup+englishcup}} lower-division squads of the Copa do Brasil and FA Cup modes of 38-0: Série B, C and D champions and English sides from the Championship to non-league.',
    h1: 'Cup underdogs',
    lede: 'The lower-division squads that fill the early rounds of the Copa do Brasil and the FA Cup: {{squads:cup+englishcup}} teams from Brazil and England.',
    intro: [
      'A cup needs underdogs. In 38-0 the early rounds of the two domestic cups are played against <strong>{{squads:cup+englishcup}} lower-division squads</strong>, and they can also come out of your own draw, because cup drafts hand you more minnows than league drafts.',
      'The Copa do Brasil adds {{squads:cup}} Brazilian squads from Série B, Série C and Série D ({{years:cup}}) to the <a href="/brasileirao-squads">Brasileirão pool</a>. The FA Cup adds {{squads:englishcup}} English squads from the Championship, League One, League Two and non-league football ({{years:englishcup}}) to the <a href="/premier-league-squads">English pool</a>. The <a href="/competitions#copa-do-brasil">competitions guide</a> shows where they enter each cup.',
      'The squads are grouped by country and division, with the note the game shows about each one.',
    ],
    group: 'sections',
    sections: [
      { id: 'serie-b', title: 'Brazil: Série B', pool: 'cup', types: ['serieb'] },
      { id: 'serie-c', title: 'Brazil: Série C', pool: 'cup', types: ['seriec'] },
      { id: 'serie-d', title: 'Brazil: Série D', pool: 'cup', types: ['seried'] },
      { id: 'championship', title: 'England: Championship', pool: 'englishcup', types: ['championship'] },
      { id: 'league-one', title: 'England: League One', pool: 'englishcup', types: ['leagueone'] },
      { id: 'league-two', title: 'England: League Two', pool: 'englishcup', types: ['leaguetwo'] },
      { id: 'non-league', title: 'England: non-league', pool: 'englishcup', types: ['nonleague'] },
    ],
  },
]

// The hub page. `featured` names one squad of each page; its note is quoted from the data.
export const SQUAD_HUB = {
  slug: 'historic-squads',
  title: 'Historic Football Squads: The Teams You Can Draft | 38-0',
  description: 'A guide to the {{collection:squads}} historic squads of 38-0, from {{collection:firstYear}} to {{collection:lastYear}}: World Cup teams, Brasileirão and Premier League champions, Libertadores and Euro sides.',
  h1: 'Historic squads',
  lede: 'Every draft in 38-0 comes out of real teams from football history. This is the guide to the collection: {{collection:squads}} squads from {{collection:firstYear}} to {{collection:lastYear}}.',
  intro: [
    'A squad in 38-0 is one team in one year: Brazil 1970, Arsenal 2004, Boca Juniors 2007. Each has the players of that season with a rating for that season, a title and a note about what the team did. The whole collection has <strong>{{collection:squads}} squads from {{collection:firstYear}} to {{collection:lastYear}}</strong>, split into pools, and each competition is drafted from its own pool.',
    'When the draw offers a squad, you sign one player from it. The squads you do not draw are the opponents. Knowing them is an advantage, and in Encyclopedia mode, where the ratings are hidden, it is the only one. The pages below list the squads of each pool with the note the game shows about each and its highest-rated players. The <a href="/how-to-play#draft">how to play guide</a> explains the draft itself.',
  ],
  featured: {
    'world-cup-squads': '1970-brazil',
    'world-cup-2026-squads': '2026-argentina',
    'brasileirao-squads': '2019-flamengo',
    'premier-league-squads': '2004-arsenal',
    'libertadores-squads': '2007-boca-juniors-lib',
    'euro-squads': '2004-greece',
    'cup-underdog-squads': '2006-reading',
  },
  blurbs: {
    'world-cup-squads': 'The {{squads:selecoes}} national teams of the Classic World Cup, {{years:selecoes}}: every champion, every runner-up and the sides that are remembered without a trophy.',
    'world-cup-2026-squads': 'The {{squads:wc2026}} nations of the 2026 World Cup, for the edition of the World Cup mode played with the squads of the present.',
    'brasileirao-squads': '{{squads:brasileirao}} Brazilian squads from {{years:brasileirao}}, league champions and runners-up and the winners of the Copa Libertadores and the Copa do Brasil, plus the {{squads:brasileirao2026}} clubs of 2026.',
    'premier-league-squads': '{{squads:english}} English squads from {{years:english}}: league champions and runners-up, FA Cup winners and European finalists.',
    'libertadores-squads': '{{squads:libertadores}} South American squads from {{years:libertadores}}, the clubs of the great Copa Libertadores campaigns.',
    'euro-squads': '{{squads:euro}} European Championship squads from {{years:euro}}: champions, runners-up and historic campaigns.',
    'cup-underdog-squads': '{{squads:cup+englishcup}} lower-division squads from Brazil and England, the early-round opponents of the Copa do Brasil and the FA Cup.',
  },
  outro: [
    'Three more pools are in the game without a page here yet. The Champions League is drafted from the English squads plus European Cup and Champions League finalists since 1956, UEFA Cup and Europa League winners and historic guests. The Copa América has {{squads:copaamerica}} squads of the tournament from {{years:copaamerica}}, along with World Cup squads of the same nations. The Club World Cup is drafted from world-title campaigns: the finalists of the Intercontinental Cup from 1960 onwards, of the FIFA Club World Cup and of the FIFA Intercontinental Cup, together with a few Club World Cup campaigns that stopped before the final.',
    'Found something wrong in a squad? The <a href="/contact#squads">contact page</a> explains how to send a correction.',
  ],
}
