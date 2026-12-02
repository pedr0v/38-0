import { DAILY_DUEL_CALENDAR } from './dailyDuelCalendar'
import type { Mode } from '../engine/sim'
import type { League, Player, Squad } from './types'
import { FORMATIONS } from '../engine/formations'
import { mulberry32, shuffle } from '../engine/rng'

/*
 * Add owner-curated duels here. Dates are America/Sao_Paulo calendar days; the
 * existing Daily rollover opens that day at 03:00 UTC (midnight in Sao Paulo).
 * Player names are exact, case-sensitive matches from the named squad JSON.
 *
 * Example:
 * {
 *   date: '2026-07-20',
 *   pool: 'champions',
 *   A: { squadId: '2011-barcelona', playerName: 'Lionel Messi', pos: ['CA'] },
 *   B: { squadId: '2017-real-madrid', playerName: 'Cristiano Ronaldo', pos: ['CA'] },
 * },
 */

export type DailyDuelSide = 'A' | 'B'
export type DailyDuelSource = 'schedule' | 'fallback'
export type DailyDuelSlot = 'main' | 'extra'

export interface DailyDuelPlayerRef {
  squadId: string
  /** Optional flag/crest emoji shown beside the player on the daily hero (e.g. '🇦🇷'). */
  flag?: string
  playerName: string
  /** Hand-set overall for this side. Overrides the equalized value; the two sides may differ. */
  overall?: number
  /**
   * The player's positions, mirrored from the squad data.
   *
   * Only needed so a curated day can draw from all nine shapes: the formation is decided before any
   * squad JSON is loaded, so without this hint the draw cannot tell a winger from a centre-back and
   * has to play safe. tests/dailyDuels asserts every value here matches the real squad, so it can
   * never drift into a lie — and omitting it simply falls back to the four full-coverage shapes.
   */
  pos?: readonly string[]
}

interface DailyDuelScheduleEntryBase {
  date: string
  pool: League
  mode?: Mode
  /** Optional fixed OVR used by both duel players unless a side has its own hand-set overall. */
  equalizedOverall?: number
}

type DailyDuelPlayerRefWithOverall = DailyDuelPlayerRef & { overall: number }
type DailyDuelPlayerRefWithoutOverall = DailyDuelPlayerRef & { overall?: never }

export type DailyDuelScheduleEntry = DailyDuelScheduleEntryBase & (
  | { A: DailyDuelPlayerRefWithOverall; B: DailyDuelPlayerRefWithOverall }
  | { A: DailyDuelPlayerRefWithoutOverall; B: DailyDuelPlayerRefWithoutOverall }
)

export const DAILY_DUEL_SCHEDULE = [
  {
    date: '2026-07-17',
    pool: 'wc2026',
    A: { squadId: '2026-argentina', playerName: 'Emiliano Martínez', flag: '🇦🇷', pos: ['GOL'] },
    B: { squadId: '2026-spain', playerName: 'Unai Simón', flag: '🇪🇸', pos: ['GOL'] },
  },
  {
    date: '2026-07-18',
    pool: 'wc2026',
    A: { squadId: '2026-argentina', playerName: 'Enzo Fernández', flag: '🇦🇷', pos: ['VOL', 'MEI'] },
    B: { squadId: '2026-spain', playerName: 'Rodri', flag: '🇪🇸', pos: ['VOL'] },
  },
  {
    date: '2026-07-19',
    pool: 'wc2026',
    A: { squadId: '2026-argentina', playerName: 'Lionel Messi', flag: '🇦🇷', pos: ['MEI', 'PD'] },
    B: { squadId: '2026-spain', playerName: 'Lamine Yamal', flag: '🇪🇸', pos: ['PD'] },
  },
  {
    date: '2026-07-21',
    pool: 'selecoes',
    A: { squadId: '1986-argentina', playerName: 'Diego Maradona', flag: '🇦🇷', pos: ['MEI', 'CA'] },
    B: { squadId: '1970-brazil', playerName: 'Pelé', flag: '🇧🇷', pos: ['MEI', 'CA'] },
  },
  {
    date: '2026-07-22',
    pool: 'libertadores',
    A: { squadId: '2005-sao-paulo-lib', playerName: 'Amoroso', pos: ['CA'] },
    B: { squadId: '2005-athletico-pr-lib-vice', playerName: 'Aloísio Chulapa', pos: ['CA'] },
    equalizedOverall: 86,
  },
  {
    date: '2026-07-30',
    pool: 'euro',
    A: { squadId: '2004-greece', playerName: 'Theodoros Zagorakis', pos: ['MEI'] },
    B: { squadId: '1992-denmark', playerName: 'Henrik Larsen', pos: ['MEI'] },
  },
  // Mirrors the real Juventude vs Atletico-MG fixture played this day. The 1999 Juventude squad is
  // that year's Copa do Brasil winner, matching the seeded format; raw OVRs 76 vs 87 play at 82 vs 86.
  {
    date: '2026-08-04',
    pool: 'brasileirao',
    A: { squadId: '1999-juventude', playerName: 'Capone', overall: 82, pos: ['ZAG'] },
    B: { squadId: '1999-atletico-mg-vice', playerName: 'Marques', overall: 86, pos: ['PE', 'CA'] },
  },
  // ANTES DE INSERIR UM DIA NOVO, leia a TRAVA DE HISTÓRICO em DAILY_DUEL_EXTRA_SCHEDULE. Resumo:
  // inserir dentro do ciclo corrente reescreve o duelo extra de dias já jogados, a menos que esses
  // dias estejam travados como entrada curada. Hoje 05/08 está travado; qualquer dia anterior ao
  // último já jogado precisa do mesmo tratamento antes de você inserir por cima.
  //
  // Copa do Brasil, oitavas de volta: Corinthians x Internacional na Neo Química. O 2005 pelo lado
  // torto — o volante do Inter contra o goleiro do Corinthians. Assimétrico de propósito: um lado
  // tem o gol travado em 84, o outro o meio. Tinga é 83 e Fábio Costa 85, então igualar quase não
  // distorce nada. A curiosidade dos dois elencos já conta a história da Máfia do Apito.
  {
    date: '2026-08-06',
    pool: 'brasileirao',
    A: { squadId: '2005-internacional-vice', playerName: 'Tinga' , pos: ['MEI', 'VOL', 'LE'] },
    B: { squadId: '2005-corinthians', playerName: 'Fábio Costa' , pos: ['GOL'] },
    equalizedOverall: 84,
  },
  // Premier League: City x Arsenal. Tira o Ederson, que já aparecia em outro duelo do City na mesma
  // semana.
  {
    date: '2026-08-07',
    pool: 'english',
    A: { squadId: '2023-man-city', playerName: 'Kevin De Bruyne' , pos: ['MEI'] },
    B: { squadId: '2023-arsenal', playerName: 'Martin Odegaard' , pos: ['MEI'] },
    equalizedOverall: 88,
  },
  // Final da Champions de 1994, Milan 4-0 Barcelona. Maldini é o melhor do elenco e jogou a final;
  // Costacurta cumpria suspensão e ficou de fora dela.
  {
    date: '2026-08-08',
    pool: 'champions',
    A: { squadId: '1994-milan', playerName: 'Paolo Maldini' , pos: ['LE', 'ZAG'] },
    B: { squadId: '1994-barcelona', playerName: 'Ronald Koeman' , pos: ['ZAG', 'VOL'] },
    equalizedOverall: 90,
  },
  // Final da Euro 96, Alemanha 2-1 República Tcheca: exatamente os dois que marcaram. Berger de
  // pênalti, e Bierhoff com o gol de ouro que decidiu — o primeiro golden goal a fechar uma final.
  {
    date: '2026-08-09',
    pool: 'euro',
    A: { squadId: '1996-germany', playerName: 'Oliver Bierhoff' , pos: ['CA'] },
    B: { squadId: '1996-czech-republic', playerName: 'Patrik Berger' , pos: ['PD', 'PE'] },
    equalizedOverall: 76,
  },
  // Libertadores, oitavas de ida: Cruzeiro x Flamengo no Mineirão, o único duelo brasileiro da
  // fase. Elencos atuais, dois centroavantes, 83 contra 84 — equilíbrio natural, sem igualar.
  {
    date: '2026-08-12',
    pool: 'brasileirao2026',
    A: { squadId: '2026-cruzeiro', playerName: 'Kaio Jorge', pos: ['CA'] },
    B: { squadId: '2026-flamengo', playerName: 'Pedro', pos: ['CA'] },
  },
  // Sudamericana, oitavas: Vasco x Olimpia em São Januário. Os dois clubes entram com o elenco que
  // de fato levantou a Libertadores.
  {
    date: '2026-08-13',
    pool: 'libertadores',
    A: { squadId: '1998-vasco-lib', playerName: 'Juninho Pernambucano', pos: ['MEI'] },
    B: { squadId: '2002-olimpia-lib', playerName: 'Sergio Orteman', pos: ['MEI'] },
    equalizedOverall: 85,
  },
  // Brasileirão rodada 23: Corinthians x Cruzeiro na Neo Química. Dois ídolos absolutos.
  {
    date: '2026-08-16',
    pool: 'brasileirao',
    A: { squadId: '2012-corinthians-lib', playerName: 'Cássio', pos: ['GOL'] },
    B: { squadId: '2003-cruzeiro', playerName: 'Alex', pos: ['MEI'] },
    equalizedOverall: 90,
  },
  // Sudamericana, oitavas, volta: Botafogo x Cienciano no Nilton Santos. Campeão da Libertadores de
  // 2024 contra o campeão da Sudamericana de 2003.
  {
    date: '2026-08-20',
    pool: 'libertadores',
    A: { squadId: '2024-botafogo', playerName: 'Luiz Henrique', pos: ['PD'] },
    B: { squadId: '2003-cienciano-lib', playerName: 'Óscar Ibáñez', pos: ['GOL'] },
    equalizedOverall: 84,
  },
  // BA-VI no Barradão, rodada 24. A maior rivalidade do Nordeste com os dois elencos históricos.
  {
    date: '2026-08-23',
    pool: 'brasileirao',
    A: { squadId: '1993-vitoria-vice', playerName: 'Dida', pos: ['GOL'] },
    B: { squadId: '1988-bahia', playerName: 'Bobô', pos: ['MEI', 'CA'] },
    equalizedOverall: 82,
  },
] as const satisfies readonly DailyDuelScheduleEntry[]

// The extra slot has its own owner-curated schedule. It opens at 15:00 UTC on the named
// Sao Paulo calendar day and remains submittable until the following day's 15:00 UTC rollover.
export const DAILY_DUEL_EXTRA_SCHEDULE = [
  {
    date: '2026-07-18',
    pool: 'wc2026',
    A: { squadId: '2026-england', playerName: 'Jude Bellingham', flag: '🇬🇧', pos: ['MEI'] },
    B: { squadId: '2026-france', playerName: 'Kylian Mbappé', flag: '🇫🇷', pos: ['CA', 'PE'] },
  },
  {
    date: '2026-07-19',
    pool: 'champions',
    A: { squadId: '2011-barcelona', playerName: 'Lionel Messi', flag: '🇦🇷', pos: ['PD', 'MEI', 'CA'] },
    B: { squadId: '2017-real-madrid', playerName: 'Cristiano Ronaldo', flag: '🇵🇹', pos: ['PD', 'PE', 'CA'] },
    equalizedOverall: 96,
  },
  {
    date: '2026-07-21',
    pool: 'brasileirao',
    A: { squadId: '2016-santos-vice', playerName: 'Gabigol', pos: ['CA', 'PD'] },
    B: { squadId: '2022-flamengo-lib', playerName: 'Pedro', pos: ['CA'] },
  },
  {
    date: '2026-07-31',
    pool: 'euro',
    A: { squadId: '2004-greece', playerName: 'Angelos Charisteas', pos: ['CA'] },
    B: { squadId: '1992-denmark', playerName: 'Brian Laudrup', pos: ['PE'] },
  },
  {
    date: '2026-08-01',
    pool: 'euro',
    A: { squadId: '2004-greece', playerName: 'Antonios Nikopolidis', pos: ['GOL'] },
    B: { squadId: '1992-denmark', playerName: 'Peter Schmeichel', pos: ['GOL'] },
    equalizedOverall: 85,
  },
  // TRAVA DE HISTÓRICO — não remova, e não altere os valores.
  //
  // O deck do slot extra é derangeado contra os pools do MAIN do mesmo ciclo de 8 dias, e as
  // "calendar days" desse ciclo pulam dias agendados. Ou seja: qualquer inserção dentro do ciclo
  // corrente — no main OU no extra — muda quais dias o ciclo cobre e reescreve o duelo extra de
  // dias JÁ JOGADOS. O ciclo 0 começa em 05/08 e a âncora é fixa, então esperar não resolve.
  //
  // A saída é esta: 05/08 vira um dia curado com exatamente o duelo que já estava no ar
  // (wc2026, Álvarez x Davies, 81.5). Curado, ele é servido pela agenda e não lê mais o deck —
  // fica imune a tudo que for inserido depois. Foi assim que os duelos de 06, 08 e 12/08 puderam
  // entrar sem forjar replay de ninguém.
  {
    date: '2026-08-05',
    pool: 'wc2026',
    A: { squadId: '2026-mexico', playerName: 'Edson Alvarez', pos: ['VOL'] },
    B: { squadId: '2026-canada', playerName: 'Alphonso Davies', pos: ['LE', 'PE'] },
    equalizedOverall: 81.5,
  },
  // O outro lado do mesmo jogo, ao meio-dia: o artilheiro e craque do campeonato de 2005 contra o 9
  // que levou o Inter a três pontos do título — e à Libertadores no ano seguinte.
  {
    date: '2026-08-06',
    pool: 'brasileirao',
    A: { squadId: '2005-corinthians', playerName: 'Tevez' , pos: ['CA', 'PD'] },
    B: { squadId: '2005-internacional-vice', playerName: 'Fernandão' , pos: ['CA'] },
    equalizedOverall: 88,
  },
  // Grenal. Os dois nomes de referência de cada lado, no lugar de um lateral e um centroavante que
  // já haviam saído numa rodada recente.
  {
    date: '2026-08-07',
    pool: 'brasileirao2026',
    A: { squadId: '2026-gremio', playerName: 'Arthur Melo' , pos: ['VOL'] },
    B: { squadId: '2026-internacional', playerName: 'Alan Patrick' , pos: ['MEI'] },
    equalizedOverall: 75,
  },
  // Clássico Vovô, o mais antigo do Rio (1905): Botafogo x Fluminense no Engenhão, rodada 22.
  // Túlio e Romerito são 90 de origem — nada a igualar.
  {
    date: '2026-08-08',
    pool: 'brasileirao',
    A: { squadId: '1995-botafogo', playerName: 'Túlio', pos: ['CA', 'PD'] },
    B: { squadId: '1984-fluminense', playerName: 'Romerito', pos: ['MEI', 'PD'] },
  },
  // Libertadores, oitavas de ida: Cruzeiro x Flamengo no Mineirão, o único duelo brasileiro da
  // fase. O homem que ganhou o Brasileirão pelo Cruzeiro e a Libertadores pelo Flamengo, contra
  // ele mesmo.
  {
    date: '2026-08-12',
    pool: 'brasileirao',
    A: { squadId: '2014-cruzeiro', playerName: 'Everton Ribeiro', pos: ['MEI', 'PD'] },
    B: { squadId: '2022-flamengo-lib', playerName: 'Everton Ribeiro', pos: ['MEI', 'PD'] },
    equalizedOverall: 86,
  },
  // Ver o aviso sobre ciclos no DAILY_DUEL_SCHEDULE: nada no MAIN dentro do ciclo corrente.
  //
  // Brasileirão rodada 23: Fluminense x Palmeiras no Maracanã. 90 contra 89, sem igualar.
  {
    date: '2026-08-15',
    pool: 'brasileirao',
    A: { squadId: '2012-fluminense', playerName: 'Fred', pos: ['CA'] },
    B: { squadId: '2016-palmeiras', playerName: 'Gabriel Jesus', pos: ['CA', 'PE'] },
  },
  // Community Shield: Arsenal x Manchester City. Invencíveis contra a era do tri.
  {
    date: '2026-08-16',
    pool: 'english',
    A: { squadId: '2004-arsenal', playerName: 'Thierry Henry', pos: ['CA', 'PE'] },
    B: { squadId: '2023-man-city', playerName: 'Erling Haaland', pos: ['CA'] },
    equalizedOverall: 91,
  },
  // Libertadores, oitavas, volta: Flamengo x Cruzeiro no Maracanã. Cada clube com o elenco que
  // levantou a Libertadores de verdade — e Zico é o Zico.
  {
    date: '2026-08-19',
    pool: 'libertadores',
    A: { squadId: '1981-flamengo-lib', playerName: 'Zico', pos: ['MEI'] },
    B: { squadId: '1997-cruzeiro-lib', playerName: 'Marcelo Ramos', pos: ['CA'] },
    equalizedOverall: 88,
  },
  // Abertura da Premier League 2026/27: Arsenal x Coventry, que entra com o elenco da FA Cup de 1987.
  {
    date: '2026-08-21',
    pool: 'english',
    A: { squadId: '2024-arsenal', playerName: 'Bukayo Saka', pos: ['PD', 'PE'] },
    B: { squadId: '1987-coventry', playerName: 'Cyrille Regis', pos: ['CA'] },
    equalizedOverall: 84,
  },
  // Supercopa da Alemanha: Dortmund x Bayern. Os dois elencos são os finalistas de Wembley 2013 —
  // e Lewandowski estava do lado do Dortmund.
  {
    date: '2026-08-22',
    pool: 'champions',
    A: { squadId: '2013-borussia-dortmund', playerName: 'Robert Lewandowski', pos: ['CA'] },
    B: { squadId: '2013-bayern-munich', playerName: 'Arjen Robben', pos: ['PD', 'PE'] },
    equalizedOverall: 90,
  },
  // Primeira rodada da Premier League: Newcastle x Liverpool em St James' Park. Shearer só chegaria
  // em julho de 1996, então o 9 dos entertainers é Les Ferdinand.
  {
    date: '2026-08-23',
    pool: 'english',
    A: { squadId: '1996-newcastle', playerName: 'Les Ferdinand', pos: ['CA'] },
    B: { squadId: '2020-liverpool', playerName: 'Mohamed Salah', pos: ['PD'] },
    equalizedOverall: 85,
  },
  // Fecha a rodada de abertura inglesa: Fulham x Chelsea, o dérbi do oeste de Londres.
  {
    date: '2026-08-24',
    pool: 'english',
    A: { squadId: '2010-fulham', playerName: 'Bobby Zamora', pos: ['CA'] },
    B: { squadId: '2005-chelsea', playerName: 'Frank Lampard', pos: ['MEI'] },
    equalizedOverall: 86,
  },
] as const satisfies readonly DailyDuelScheduleEntry[]

export interface DailyDuelRivalry {
  A: string
  B: string
}

// Era-specific squad ids make every fallback reproducible even when a pool contains many
// historical versions of the same club or country. Keep 3–4 canonical pairings per pool.
export const DAILY_DUEL_RIVALRIES: Record<League, readonly DailyDuelRivalry[]> = {
  brasileirao: [
    { A: '2025-flamengo', B: '2025-palmeiras-vice' },
    { A: '1992-flamengo', B: '1997-vasco' },
    { A: '1993-palmeiras', B: '1990-corinthians' },
    { A: '1983-gremio-lib', B: '1976-internacional' },
  ],
  brasileirao2026: [
    { A: '2026-flamengo', B: '2026-palmeiras' },
    { A: '2026-corinthians', B: '2026-sao-paulo' },
    { A: '2026-gremio', B: '2026-internacional' },
    { A: '2026-atletico-mg', B: '2026-cruzeiro' },
  ],
  english: [
    { A: '2024-man-city', B: '2024-man-united' },
    { A: '2019-liverpool', B: '2019-man-city' },
    { A: '2024-arsenal', B: '2024-man-city' },
    { A: '2019-arsenal', B: '2019-tottenham' },
  ],
  selecoes: [
    { A: '1970-brazil', B: '1986-argentina' },
    { A: '2010-spain', B: '2006-france' },
    { A: '1966-england', B: '1990-west-germany' },
    { A: '1974-netherlands', B: '1974-west-germany' },
  ],
  wc2026: [
    { A: '2026-brazil', B: '2026-argentina' },
    { A: '2026-portugal', B: '2026-spain' },
    { A: '2026-germany', B: '2026-netherlands' },
    { A: '2026-england', B: '2026-scotland' },
  ],
  euro: [],
  copaamerica: [],
  clubworldcup: [],
  bundesliga: [],
  seriea: [],
  ligue1: [],
  mls: [],
  ligamx: [],
  argentina: [],
  sudamericana: [],
  libertadores: [
    { A: '2007-boca-juniors-lib', B: '2018-river-plate-lib' },
    { A: '1960-penarol-lib', B: '1988-nacional-lib' },
    { A: '1964-independiente-lib', B: '1967-racing-club-lib' },
    { A: '1991-colo-colo-lib', B: '2011-universidad-de-chile-lib' },
  ],
  champions: [
    { A: '2011-barcelona', B: '2017-real-madrid' },
    { A: '2013-bayern-munich', B: '2013-borussia-dortmund' },
    { A: '2008-man-united', B: '2008-chelsea' },
    { A: '2005-milan', B: '2005-liverpool' },
  ],
}

// Rotation v2 keeps the familiar headline matchups and expands each pool to a thirty-rivalry deck.
// Era-specific ids keep the deck stable even as new editions are added to the underlying pools.
export const DAILY_DUEL_RIVALRIES_V2: Record<League, readonly DailyDuelRivalry[]> = {
  brasileirao: [
    { A: '2025-flamengo', B: '2025-palmeiras-vice' },
    { A: '1992-flamengo', B: '1997-vasco' },
    { A: '1993-palmeiras', B: '1990-corinthians' },
    { A: '1983-gremio-lib', B: '1976-internacional' },
    { A: '1984-fluminense', B: '1984-vasco-vice' },
    { A: '2002-santos', B: '2002-corinthians-vice' },
    { A: '2010-fluminense', B: '2010-cruzeiro-vice' },
    { A: '2015-corinthians', B: '2015-atletico-mg-vice' },
    { A: '2019-flamengo', B: '2019-santos-vice' },
    { A: '2024-botafogo', B: '2024-palmeiras-vice' },
    { A: '1971-atletico-mg', B: '1971-sao-paulo-vice' },
    { A: '1972-palmeiras', B: '1972-botafogo-vice' },
    { A: '1973-palmeiras', B: '1973-sao-paulo-vice' },
    { A: '1974-vasco', B: '1974-cruzeiro-vice' },
    { A: '1975-internacional', B: '1975-cruzeiro-vice' },
    { A: '1976-internacional', B: '1976-corinthians-vice' },
    { A: '1977-sao-paulo', B: '1977-atletico-mg-vice' },
    { A: '1978-guarani', B: '1978-palmeiras-vice' },
    { A: '1979-internacional', B: '1979-vasco-vice' },
    { A: '1980-flamengo', B: '1980-atletico-mg-vice' },
    { A: '1981-gremio', B: '1981-sao-paulo-vice' },
    { A: '1982-flamengo', B: '1982-gremio-vice' },
    { A: '1983-flamengo', B: '1983-santos-vice' },
    { A: '1985-coritiba', B: '1985-bangu-vice' },
    { A: '1986-sao-paulo', B: '1986-guarani-vice' },
    { A: '1988-bahia', B: '1988-internacional-vice' },
    { A: '1989-vasco', B: '1989-sao-paulo-vice' },
    { A: '1991-sao-paulo', B: '1991-bragantino-vice' },
    { A: '1994-palmeiras', B: '1994-corinthians-vice' },
    { A: '1996-gremio', B: '1996-portuguesa-vice' },
  ],
  brasileirao2026: [
    { A: '2026-flamengo', B: '2026-palmeiras' },
    { A: '2026-corinthians', B: '2026-sao-paulo' },
    { A: '2026-gremio', B: '2026-internacional' },
    { A: '2026-atletico-mg', B: '2026-cruzeiro' },
    { A: '2026-flamengo', B: '2026-fluminense' },
    { A: '2026-corinthians', B: '2026-palmeiras' },
    { A: '2026-santos', B: '2026-sao-paulo' },
    { A: '2026-vasco-da-gama', B: '2026-botafogo' },
    { A: '2026-bahia', B: '2026-vitoria' },
    { A: '2026-athletico-pr', B: '2026-coritiba' },
    { A: '2026-flamengo', B: '2026-vasco-da-gama' },
    { A: '2026-flamengo', B: '2026-botafogo' },
    { A: '2026-fluminense', B: '2026-vasco-da-gama' },
    { A: '2026-fluminense', B: '2026-botafogo' },
    { A: '2026-santos', B: '2026-corinthians' },
    { A: '2026-santos', B: '2026-palmeiras' },
    { A: '2026-sao-paulo', B: '2026-palmeiras' },
    { A: '2026-atletico-mg', B: '2026-flamengo' },
    { A: '2026-cruzeiro', B: '2026-flamengo' },
    { A: '2026-botafogo', B: '2026-palmeiras' },
    { A: '2026-gremio', B: '2026-corinthians' },
    { A: '2026-internacional', B: '2026-corinthians' },
    { A: '2026-vasco-da-gama', B: '2026-corinthians' },
    { A: '2026-corinthians', B: '2026-flamengo' },
    { A: '2026-palmeiras', B: '2026-cruzeiro' },
    { A: '2026-sao-paulo', B: '2026-cruzeiro' },
    { A: '2026-gremio', B: '2026-flamengo' },
    { A: '2026-internacional', B: '2026-flamengo' },
    { A: '2026-vasco-da-gama', B: '2026-palmeiras' },
    { A: '2026-athletico-pr', B: '2026-flamengo' },
  ],
  english: [
    { A: '2024-man-city', B: '2024-man-united' },
    { A: '2019-liverpool', B: '2019-man-city' },
    { A: '2024-arsenal', B: '2024-man-city' },
    { A: '2019-arsenal', B: '2019-tottenham' },
    { A: '2004-arsenal', B: '2004-chelsea' },
    { A: '2008-man-united', B: '2008-chelsea' },
    { A: '1999-man-united', B: '1999-arsenal' },
    { A: '1989-arsenal', B: '1989-liverpool' },
    { A: '2016-leicester', B: '2016-arsenal' },
    { A: '1995-blackburn', B: '1995-man-united' },
    { A: '2023-man-city', B: '2023-arsenal' },
    { A: '2022-man-city', B: '2022-liverpool' },
    { A: '2021-chelsea', B: '2021-man-city' },
    { A: '2020-liverpool', B: '2020-man-city' },
    { A: '2019-liverpool', B: '2019-tottenham' },
    { A: '2018-man-city', B: '2018-man-united' },
    { A: '2017-chelsea', B: '2017-tottenham' },
    { A: '2014-man-city', B: '2014-liverpool' },
    { A: '2013-man-united', B: '2013-man-city' },
    { A: '2012-man-city', B: '2012-man-united' },
    { A: '2010-chelsea', B: '2010-man-united' },
    { A: '2009-man-united', B: '2009-liverpool' },
    { A: '2007-man-united', B: '2007-chelsea' },
    { A: '2006-chelsea', B: '2006-man-united' },
    { A: '2005-liverpool', B: '2005-chelsea' },
    { A: '2004-arsenal', B: '2004-man-united' },
    { A: '2003-man-united', B: '2003-arsenal' },
    { A: '2002-arsenal', B: '2002-liverpool' },
    { A: '1998-arsenal', B: '1998-man-united' },
    { A: '1996-man-united', B: '1996-newcastle' },
  ],
  selecoes: [
    { A: '1970-brazil', B: '1986-argentina' },
    { A: '2010-spain', B: '2006-france' },
    { A: '1966-england', B: '1990-west-germany' },
    { A: '1974-netherlands', B: '1974-west-germany' },
    { A: '1950-uruguay', B: '1950-brazil' },
    { A: '1954-west-germany', B: '1954-hungary' },
    { A: '1982-italy', B: '1982-brazil' },
    { A: '1994-brazil', B: '1994-italy' },
    { A: '1998-france', B: '1998-brazil' },
    { A: '2022-argentina', B: '2022-france' },
    { A: '1930-uruguay', B: '1930-argentina' },
    { A: '1934-italy', B: '1934-czechoslovakia' },
    { A: '1938-italy', B: '1938-hungary' },
    { A: '1958-brazil', B: '1958-sweden' },
    { A: '1962-brazil', B: '1962-czechoslovakia' },
    { A: '1966-england', B: '1966-west-germany' },
    { A: '1970-brazil', B: '1970-italy' },
    { A: '1978-argentina', B: '1978-netherlands' },
    { A: '1986-argentina', B: '1986-west-germany' },
    { A: '1990-west-germany', B: '1990-argentina' },
    { A: '2002-brazil', B: '2002-germany' },
    { A: '2006-italy', B: '2006-france' },
    { A: '2010-spain', B: '2010-netherlands' },
    { A: '2014-germany', B: '2014-argentina' },
    { A: '2018-france', B: '2018-croatia' },
    { A: '1966-portugal', B: 'north-korea-1966' },
    { A: '1970-brazil', B: '1970-england' },
    { A: '1990-argentina', B: 'italy-1990' },
    { A: 'uruguay-2010', B: 'ghana-2010' },
    { A: '2022-argentina', B: 'saudi-arabia-2022' },
  ],
  wc2026: [
    { A: '2026-brazil', B: '2026-argentina' },
    { A: '2026-portugal', B: '2026-spain' },
    { A: '2026-germany', B: '2026-netherlands' },
    { A: '2026-england', B: '2026-scotland' },
    { A: '2026-argentina', B: '2026-uruguay' },
    { A: '2026-brazil', B: '2026-colombia' },
    { A: '2026-england', B: '2026-france' },
    { A: '2026-mexico', B: '2026-united-states' },
    { A: '2026-japan', B: '2026-south-korea' },
    { A: '2026-morocco', B: '2026-spain' },
    { A: '2026-argentina', B: '2026-france' },
    { A: '2026-brazil', B: '2026-france' },
    { A: '2026-brazil', B: '2026-germany' },
    { A: '2026-brazil', B: '2026-uruguay' },
    { A: '2026-argentina', B: '2026-colombia' },
    { A: '2026-uruguay', B: '2026-colombia' },
    { A: '2026-france', B: '2026-germany' },
    { A: '2026-france', B: '2026-spain' },
    { A: '2026-france', B: '2026-portugal' },
    { A: '2026-germany', B: '2026-england' },
    { A: '2026-germany', B: '2026-spain' },
    { A: '2026-england', B: '2026-portugal' },
    { A: '2026-belgium', B: '2026-netherlands' },
    { A: '2026-croatia', B: '2026-france' },
    { A: '2026-canada', B: '2026-united-states' },
    { A: '2026-mexico', B: '2026-canada' },
    { A: '2026-japan', B: '2026-australia' },
    { A: '2026-south-korea', B: '2026-australia' },
    { A: '2026-iran', B: '2026-iraq' },
    { A: '2026-sweden', B: '2026-norway' },
  ],
  euro: [
    { A: '2004-greece', B: '1992-denmark' },
    { A: '1988-netherlands', B: '1988-soviet-union' },
    { A: '2000-france', B: '2000-italy' },
    { A: '2008-spain', B: '2008-germany' },
    { A: '2012-spain', B: '2012-italy' },
    { A: '1996-germany', B: '1996-czech-republic' },
    { A: '2020-italy', B: '2020-england' },
    { A: '2024-spain', B: '2024-england' },
    { A: '1984-france', B: '1984-spain' },
    { A: '1976-czechoslovakia', B: '1976-west-germany' },
    { A: '1960-soviet-union', B: '1960-yugoslavia' },
    { A: '1964-spain', B: '1964-soviet-union' },
    { A: '1968-italy', B: '1968-yugoslavia' },
    { A: '1972-west-germany', B: '1972-soviet-union' },
    { A: '1980-west-germany', B: '1980-belgium' },
    { A: '1992-denmark', B: '1992-germany' },
    { A: '2004-greece', B: '2004-portugal' },
    { A: '2016-portugal', B: '2016-france' },
    { A: '1976-netherlands', B: '1976-czechoslovakia' },
    { A: '1984-france', B: '1984-portugal' },
    { A: '1988-west-germany', B: '1988-netherlands' },
    { A: '1996-england', B: '1996-germany' },
    { A: '2000-portugal', B: '2000-france' },
    { A: '2004-portugal', B: '2004-england' },
    { A: '2008-turkey', B: '2008-germany' },
    { A: '2012-germany', B: '2012-italy' },
    { A: '2016-wales', B: '2016-belgium' },
    { A: '2020-spain', B: '2020-italy' },
    { A: '2024-germany', B: '2024-spain' },
    { A: '2024-france', B: '2024-spain' },
  ],
  copaamerica: [],
  clubworldcup: [],
  bundesliga: [],
  seriea: [],
  ligue1: [],
  mls: [],
  ligamx: [],
  argentina: [],
  sudamericana: [],
  libertadores: [
    { A: '2007-boca-juniors-lib', B: '2018-river-plate-lib' },
    { A: '1960-penarol-lib', B: '1988-nacional-lib' },
    { A: '1964-independiente-lib', B: '1967-racing-club-lib' },
    { A: '1991-colo-colo-lib', B: '2011-universidad-de-chile-lib' },
    { A: '2018-boca-juniors-lib', B: '2018-river-plate-lib' },
    { A: '1966-penarol-lib', B: '1966-river-plate-lib' },
    { A: '1971-nacional-lib', B: '1971-estudiantes-de-la-plata-lib' },
    { A: '1986-river-plate-lib', B: '1986-america-de-cali-lib' },
    { A: '2004-once-caldas-lib', B: '2004-boca-juniors-lib' },
    { A: '2016-atletico-nacional-lib', B: '2016-independiente-del-valle-lib' },
    { A: '1960-penarol-lib', B: '1960-olimpia-lib' },
    { A: '1964-independiente-lib', B: '1964-nacional-lib' },
    { A: '1972-independiente-lib', B: '1972-universitario-de-deportes-lib' },
    { A: '1975-independiente-lib', B: '1975-union-espanola-lib' },
    { A: '1978-boca-juniors-lib', B: '1978-deportivo-cali-lib' },
    { A: '1979-olimpia-lib', B: '1979-boca-juniors-lib' },
    { A: '1981-flamengo-lib', B: '1981-cobreloa-lib' },
    { A: '1985-argentinos-juniors-lib', B: '1985-america-de-cali-lib' },
    { A: '1987-penarol-lib', B: '1987-america-de-cali-lib' },
    { A: '1988-nacional-lib', B: '1988-newell-s-old-boys-lib' },
    { A: '1993-sao-paulo-lib', B: '1993-universidad-catolica-lib' },
    { A: '1994-velez-sarsfield-lib', B: '1993-sao-paulo-lib' },
    { A: '1999-palmeiras-lib', B: '1999-deportivo-cali-lib' },
    { A: '2009-estudiantes-de-la-plata-lib', B: '2010-cruzeiro-vice' },
    { A: '2011-santos-lib', B: '2011-penarol-lib' },
    { A: '2012-corinthians-lib', B: '2012-boca-juniors-lib' },
    { A: '2014-san-lorenzo-lib', B: '2014-nacional-par-lib' },
    { A: '2021-palmeiras-lib', B: '2021-flamengo-vice' },
    { A: '2023-fluminense-lib', B: '2023-boca-juniors-lib' },
    { A: '2019-flamengo', B: '2018-river-plate-lib' },
  ],
  champions: [
    { A: '2011-barcelona', B: '2017-real-madrid' },
    { A: '2013-bayern-munich', B: '2013-borussia-dortmund' },
    { A: '2008-man-united', B: '2008-chelsea' },
    { A: '2005-milan', B: '2005-liverpool' },
    { A: '1999-man-united', B: '1999-bayern-munich' },
    { A: '2006-barcelona', B: '2006-arsenal' },
    { A: '2010-inter-milan', B: '2010-bayern-munich' },
    { A: '2012-chelsea', B: '2012-bayern-munich' },
    { A: '2014-real-madrid', B: '2014-atletico-madrid' },
    { A: '2020-bayern-munich', B: '2020-paris-saint-germain' },
    { A: '1960-real-madrid', B: '1960-eintracht-frankfurt' },
    { A: '1961-benfica', B: '1961-barcelona' },
    { A: '1962-benfica', B: '1962-real-madrid' },
    { A: '1967-celtic', B: '1967-inter-milan' },
    { A: '1968-man-united', B: '1968-benfica' },
    { A: '1974-bayern-munich', B: '1974-atletico-madrid' },
    { A: '1977-liverpool', B: '1977-borussia-monchengladbach' },
    { A: '1984-liverpool', B: '1984-roma' },
    { A: '1986-steaua-bucuresti', B: '1986-barcelona' },
    { A: '1989-milan', B: '1989-steaua-bucuresti' },
    { A: '1991-red-star-belgrade', B: '1991-marseille' },
    { A: '1992-barcelona', B: '1992-sampdoria' },
    { A: '1994-milan', B: '1994-barcelona' },
    { A: '1995-ajax', B: '1995-milan' },
    { A: '1997-borussia-dortmund', B: '1997-juventus' },
    { A: '2002-real-madrid', B: '2002-bayer-leverkusen' },
    { A: '2004-porto', B: '2004-monaco' },
    { A: '2009-barcelona', B: '2009-man-united' },
    { A: '2019-liverpool', B: '2019-tottenham' },
    { A: '2023-man-city', B: '2023-inter-milan' },
  ],
}

export const DAILY_DUEL_POOLS = [
  'brasileirao',
  'brasileirao2026',
  'english',
  'selecoes',
  'wc2026',
  'libertadores',
  'champions',
] as const satisfies readonly League[]

export const DAILY_DUEL_POOLS_V2 = [
  'brasileirao',
  'brasileirao2026',
  'english',
  'selecoes',
  'wc2026',
  'libertadores',
  'champions',
  'euro',
] as const satisfies readonly League[]

const DAY_MS = 24 * 3_600_000
const ROLLOVER_MS = 3 * 3_600_000
const EXTRA_ROLLOVER_MS = 15 * 3_600_000
export const DAILY_DUEL_CUTOVER_DATE = '2026-07-17'
export const DAILY_DUEL_EXTRA_FIRST_DATE = '2026-07-18'

export function dailyDuelDayIndexForDate(date: string): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error(`Invalid Daily Duel date: ${date}`)
  const opening = Date.parse(`${date}T03:00:00.000Z`)
  if (!Number.isFinite(opening)) throw new Error(`Invalid Daily Duel date: ${date}`)
  const dayIndex = Math.floor((opening - ROLLOVER_MS) / DAY_MS)
  if (dailyDuelDateForDayIndex(dayIndex) !== date) throw new Error(`Invalid Daily Duel date: ${date}`)
  return dayIndex
}

export function dailyDuelDateForDayIndex(dayIndex: number): string {
  return new Date(dayIndex * DAY_MS + ROLLOVER_MS).toISOString().slice(0, 10)
}

export function dailyDuelExtraDayIndexForDate(date: string): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error(`Invalid extra Daily Duel date: ${date}`)
  const opening = Date.parse(`${date}T15:00:00.000Z`)
  if (!Number.isFinite(opening)) throw new Error(`Invalid extra Daily Duel date: ${date}`)
  const dayIndex = Math.floor((opening - EXTRA_ROLLOVER_MS) / DAY_MS)
  if (dailyDuelExtraDateForDayIndex(dayIndex) !== date) throw new Error(`Invalid extra Daily Duel date: ${date}`)
  return dayIndex
}

export function dailyDuelExtraDateForDayIndex(dayIndex: number): string {
  return new Date(dayIndex * DAY_MS + EXTRA_ROLLOVER_MS).toISOString().slice(0, 10)
}

export const DAILY_DUEL_CUTOVER_DAY_INDEX = dailyDuelDayIndexForDate(DAILY_DUEL_CUTOVER_DATE)
export const DAILY_DUEL_EXTRA_FIRST_DAY_INDEX = dailyDuelExtraDayIndexForDate(DAILY_DUEL_EXTRA_FIRST_DATE)

// Rotation v2 (owner, 03/08): the v1 modulo rotation only had 28 distinct fallback duels
// per slot and the extra slot was the main rotation shifted by 17 days, so players saw the
// same two stars roughly every two weeks. Everything before this day keeps the v1 output —
// archived replays hash against it.
export const DUEL_ROTATION_V2_DAY_INDEX = dailyDuelDayIndexForDate('2026-08-04')

// Rotation v2 burned whatever a scheduled day displaced. From here each slot behaves like its own
// queue: a curated day inserts itself and postpones only what that slot owed. Gated one day later
// because both 2026-08-04 duels were already live or previewed when this shipped.
export const DUEL_QUEUE_DAY_INDEX = dailyDuelDayIndexForDate('2026-08-05')

export function scheduledDailyDuelForDay(dayIndex: number): DailyDuelScheduleEntry | undefined {
  const date = dailyDuelDateForDayIndex(dayIndex)
  return DAILY_DUEL_CALENDAR.find((entry) => entry.date === date && entry.slot === 'main')
    ?? DAILY_DUEL_SCHEDULE.find((entry) => entry.date === date)
}

export function scheduledDailyExtraDuelForDay(dayIndex: number): DailyDuelScheduleEntry | undefined {
  const date = dailyDuelExtraDateForDayIndex(dayIndex)
  return DAILY_DUEL_CALENDAR.find((entry) => entry.date === date && entry.slot === 'extra')
    ?? DAILY_DUEL_EXTRA_SCHEDULE.find((entry) => entry.date === date)
}

// Queue reconstruction must ignore calendar replacements, including future dates in a cycle.
function legacyScheduledDuel(dayIndex: number, slot: DailyDuelSlot): DailyDuelScheduleEntry | undefined {
  const date = dailyDuelDateForDayIndex(dayIndex)
  return (slot === 'main' ? DAILY_DUEL_SCHEDULE : DAILY_DUEL_EXTRA_SCHEDULE).find((entry) => entry.date === date)
}

function positiveModulo(value: number, divisor: number): number {
  return ((value % divisor) + divisor) % divisor
}

function rotationHash(...parts: readonly (string | number)[]): number {
  let hash = 0x811c9dc5
  for (const part of parts) {
    const text = String(part)
    for (let index = 0; index < text.length; index++) {
      hash ^= text.charCodeAt(index)
      hash = Math.imul(hash, 0x01000193)
    }
    hash ^= 0xff
    hash = Math.imul(hash, 0x01000193)
  }
  return hash >>> 0
}

const V2_POOL_CYCLE_LENGTH = DAILY_DUEL_POOLS_V2.length

// Resolved once at module load, not per call. This runs on every duel resolution, and the naive
// version re-parsed every schedule date each time — Date.parse plus a formatted round-trip per
// entry. Invisible with one curated day, but it is O(entries) on a hot path and the schedule only
// grows; a month of curation already made it the slowest thing in the rotation.
const POST_V2_SCHEDULED_DAY_INDEXES: Readonly<Record<DailyDuelSlot, readonly number[]>> = {
  main: DAILY_DUEL_SCHEDULE
    .map((entry) => dailyDuelDayIndexForDate(entry.date))
    .filter((dayIndex) => dayIndex >= DUEL_ROTATION_V2_DAY_INDEX)
    .sort((a, b) => a - b),
  extra: DAILY_DUEL_EXTRA_SCHEDULE
    .map((entry) => dailyDuelExtraDayIndexForDate(entry.date))
    .filter((dayIndex) => dayIndex >= DUEL_ROTATION_V2_DAY_INDEX)
    .sort((a, b) => a - b),
}

function scheduledDaysBefore(dayIndex: number, slot: DailyDuelSlot): number {
  const scheduled = POST_V2_SCHEDULED_DAY_INDEXES[slot]
  // Sorted ascending, so the first entry not before dayIndex ends the count.
  let count = 0
  while (count < scheduled.length && scheduled[count] < dayIndex) count++
  return count
}

function v2QueueIndexForDay(dayIndex: number, slot: DailyDuelSlot): number {
  const calendarIndex = dayIndex - DUEL_ROTATION_V2_DAY_INDEX
  if (dayIndex < DUEL_QUEUE_DAY_INDEX) return calendarIndex
  return calendarIndex - scheduledDaysBefore(dayIndex, slot)
}

export function duelQueueIndexForDay(dayIndex: number, slot: DailyDuelSlot): number {
  return v2QueueIndexForDay(dayIndex, slot)
}

function v2PoolCycleForQueueIndex(queueIndex: number): number {
  return Math.floor(queueIndex / V2_POOL_CYCLE_LENGTH)
}

function unrepairedV2PoolDeck(slot: DailyDuelSlot, cycle: number): League[] {
  return shuffle([...DAILY_DUEL_POOLS_V2], mulberry32(rotationHash(slot, 'pool', cycle)))
}

function repairV2PoolBoundary(
  deck: League[],
  previous: readonly League[],
  sameDay?: readonly League[],
): League[] {
  // Only the first two positions can land less than three days after a pool's prior-cycle use.
  // Keep the final two untouched so the next cycle can compare against this deck's derived raw tail
  // without recursion. With eight distinct pools, the bounded candidate range always has room for
  // a swap that also preserves the extra deck's same-day derangement; tests cover 5000 cycles.
  for (let index = 0; index < 2; index++) {
    const conflicts = index === 0
      ? [previous[previous.length - 2], previous[previous.length - 1]]
      : [previous[previous.length - 1]]
    if (!conflicts.includes(deck[index])) continue
    for (let swapIndex = index + 1; swapIndex < deck.length - 2; swapIndex++) {
      if (conflicts.includes(deck[swapIndex])) continue
      if (sameDay && (deck[swapIndex] === sameDay[index] || deck[index] === sameDay[swapIndex])) {
        continue
      }
      ;[deck[index], deck[swapIndex]] = [deck[swapIndex], deck[index]]
      break
    }
  }
  return deck
}

function boundaryRepairedV2PoolDeck(slot: DailyDuelSlot, cycle: number): League[] {
  const deck = unrepairedV2PoolDeck(slot, cycle)
  // Compare only with the previous cycle's raw shuffle. The repair never touches its final two
  // positions, so they are also the previous returned tail and no historical recursion is needed.
  const previous = unrepairedV2PoolDeck(slot, cycle - 1)
  return repairV2PoolBoundary(deck, previous)
}

function calendarDayForV2QueueIndex(queueIndex: number, slot: DailyDuelSlot): number {
  // Starting from the no-insertion calendar position means this advances only once per insertion;
  // it never walks the elapsed history between the rotation gate and a far-future queue index.
  let dayIndex = DUEL_ROTATION_V2_DAY_INDEX + queueIndex
  while (
    (dayIndex >= DUEL_ROTATION_V2_DAY_INDEX && (
      legacyScheduledDuel(dayIndex, slot)
    ) !== undefined)
    || v2QueueIndexForDay(dayIndex, slot) < queueIndex
  ) {
    dayIndex++
  }
  return dayIndex
}

function calendarDaysForExtraCycle(cycle: number): number[] {
  return DAILY_DUEL_POOLS_V2.map((_, offset) => {
    const extraQueueIndex = cycle * V2_POOL_CYCLE_LENGTH + offset
    return calendarDayForV2QueueIndex(extraQueueIndex, 'extra')
  })
}

function effectiveMainPoolsForExtraCycle(cycle: number): League[] {
  return calendarDaysForExtraCycle(cycle).map((dayIndex) => {
    const scheduled = legacyScheduledDuel(dayIndex, 'main')
    if (scheduled) return scheduled.pool
    const mainQueueIndex = v2QueueIndexForDay(dayIndex, 'main')
    const mainCycle = v2PoolCycleForQueueIndex(mainQueueIndex)
    const mainOffset = mainQueueIndex - mainCycle * V2_POOL_CYCLE_LENGTH
    // This path reads only the main slot's boundary-repaired deck. It never asks for an extra deck,
    // so reconstructing an extra cycle from these effective calendar-day pools cannot recurse.
    return boundaryRepairedV2PoolDeck('main', mainCycle)[mainOffset]
  })
}

function derangeV2PoolDeck(
  deck: League[],
  main: readonly League[],
  protectedOffsets: ReadonlySet<number> = new Set(),
): League[] {
  // The extra deck contains all eight distinct pools, with one forbidden main pool per position.
  // A swap satisfying these two comparisons clears both positions; the test suite proves the
  // bounded scan always finds one across a long run without adding an import/runtime throw path.
  for (let index = 0; index < deck.length; index++) {
    if (deck[index] !== main[index]) continue
    for (let step = 1; step < deck.length; step++) {
      const swapIndex = (index + step) % deck.length
      if (protectedOffsets.has(index) || protectedOffsets.has(swapIndex)) continue
      if (deck[swapIndex] === main[index] || deck[index] === main[swapIndex]) continue
      ;[deck[index], deck[swapIndex]] = [deck[swapIndex], deck[index]]
      break
    }
  }
  return deck
}

function legacyV2ExtraPoolDeck(cycle: number): League[] {
  // Preserve the pre-queue extra deck as the repair baseline. In particular, cycle zero position
  // zero is the already-live 2026-08-04 duel and must not move while future collisions are repaired.
  const main = boundaryRepairedV2PoolDeck('main', cycle)
  const deck = derangeV2PoolDeck(unrepairedV2PoolDeck('extra', cycle), main)
  const previousMain = boundaryRepairedV2PoolDeck('main', cycle - 1)
  const previous = derangeV2PoolDeck(unrepairedV2PoolDeck('extra', cycle - 1), previousMain)
  return repairV2PoolBoundary(deck, previous, main)
}

function calendarDerangedV2ExtraPoolDeck(cycle: number, main: readonly League[]): League[] {
  const protectedOffsets = new Set<number>()
  for (const [offset, dayIndex] of calendarDaysForExtraCycle(cycle).entries()) {
    if (dayIndex < DUEL_QUEUE_DAY_INDEX) protectedOffsets.add(offset)
  }
  return derangeV2PoolDeck(legacyV2ExtraPoolDeck(cycle), main, protectedOffsets)
}

function v2PoolDeck(slot: DailyDuelSlot, cycle: number): League[] {
  if (slot === 'main') return boundaryRepairedV2PoolDeck('main', cycle)

  const main = effectiveMainPoolsForExtraCycle(cycle)
  const deck = calendarDerangedV2ExtraPoolDeck(cycle, main)
  // Repair against the previous calendar-deranged deck. The boundary pass never changes its tail,
  // so rebuilding one adjacent cycle is sufficient and cost never grows with elapsed calendar time.
  const previous = cycle <= 0
    ? legacyV2ExtraPoolDeck(cycle - 1)
    : calendarDerangedV2ExtraPoolDeck(cycle - 1, effectiveMainPoolsForExtraCycle(cycle - 1))
  return repairV2PoolBoundary(deck, previous, main)
}

function v2PoolForDay(dayIndex: number, slot: DailyDuelSlot): League {
  const queueIndex = v2QueueIndexForDay(dayIndex, slot)
  const cycle = v2PoolCycleForQueueIndex(queueIndex)
  const offset = queueIndex - cycle * V2_POOL_CYCLE_LENGTH
  return v2PoolDeck(slot, cycle)[offset]
}

function v2RivalryDeck(pool: League): DailyDuelRivalry[] {
  return shuffle(
    [...DAILY_DUEL_RIVALRIES_V2[pool]],
    mulberry32(rotationHash(pool, 'rivalry')),
  )
}

function v2RivalryForDay(dayIndex: number, pool: League, slot: DailyDuelSlot): DailyDuelRivalry {
  const cycle = v2PoolCycleForQueueIndex(v2QueueIndexForDay(dayIndex, slot))
  const deck = v2RivalryDeck(pool)
  const offset = Math.floor(deck.length / 2)
  // A pool has one fixed sequence shared by both slots. Extra is exactly `offset` pool cycles ahead,
  // so every pairing's two cross-slot uses are exactly `offset` cycles apart (15 cycles for the
  // current 30-pair lists); the per-day star selector still varies the visible player matchup.
  const sequenceIndex = cycle + (slot === 'extra' ? offset : 0)
  return deck[positiveModulo(sequenceIndex, deck.length)]
}

export function dailyDuelPoolForDay(dayIndex: number): League {
  const scheduled = scheduledDailyDuelForDay(dayIndex)
  if (scheduled) return scheduled.pool
  if (dayIndex >= DUEL_ROTATION_V2_DAY_INDEX) return v2PoolForDay(dayIndex, 'main')
  return DAILY_DUEL_POOLS[positiveModulo(dayIndex - DAILY_DUEL_CUTOVER_DAY_INDEX, DAILY_DUEL_POOLS.length)]
}

// A fixed, non-zero offset keeps the extra fallback on the same pool/rivalry rotations without
// ever duplicating the main fallback for the same unscheduled day.
const DAILY_DUEL_EXTRA_POOL_SALT = 3
const DAILY_DUEL_EXTRA_RIVALRY_SALT = 1

export function dailyExtraDuelPoolForDay(dayIndex: number): League {
  const scheduled = scheduledDailyExtraDuelForDay(dayIndex)
  if (scheduled) return scheduled.pool
  if (dayIndex >= DUEL_ROTATION_V2_DAY_INDEX) return v2PoolForDay(dayIndex, 'extra')
  return DAILY_DUEL_POOLS[positiveModulo(
    dayIndex - DAILY_DUEL_CUTOVER_DAY_INDEX + DAILY_DUEL_EXTRA_POOL_SALT,
    DAILY_DUEL_POOLS.length,
  )]
}

export interface DailyDuelPlan {
  dayIndex: number
  pool: League
  source: DailyDuelSource
  scheduled?: DailyDuelScheduleEntry
  rivalry?: DailyDuelRivalry
}

/** Whether both sides enter at the same overall. Known from the plan alone: the fallback
 *  rotation always equalizes, and a scheduled entry declares its own per-side overalls. */
export function dailyDuelPlanIsEqualized(plan: DailyDuelPlan): boolean {
  const scheduled = plan.scheduled
  if (!scheduled) return true

  const overallA = scheduled.A.overall
  const overallB = scheduled.B.overall
  if ((overallA === undefined) !== (overallB === undefined)) {
    throw new Error(
      `Daily Duel ${scheduled.pool}: scheduled ${scheduled.date} must set per-side overall on both sides or neither`,
    )
  }
  return overallA === undefined || overallA === overallB
}

// This lightweight plan belongs in the day config. Fallback players are resolved only after the
// selected pool is loaded, keeping squad payloads out of the initial Daily/engine logic bundle.
export function dailyDuelPlanForDay(dayIndex: number): DailyDuelPlan {
  const scheduled = scheduledDailyDuelForDay(dayIndex)
  if (scheduled) return { dayIndex, pool: scheduled.pool, source: 'schedule', scheduled }
  const pool = dailyDuelPoolForDay(dayIndex)
  return { dayIndex, pool, source: 'fallback', rivalry: dailyDuelRivalryForDay(dayIndex, pool) }
}

export function dailyExtraDuelPlanForDay(dayIndex: number): DailyDuelPlan {
  const scheduled = scheduledDailyExtraDuelForDay(dayIndex)
  if (scheduled) return { dayIndex, pool: scheduled.pool, source: 'schedule', scheduled }
  const pool = dailyExtraDuelPoolForDay(dayIndex)
  return { dayIndex, pool, source: 'fallback', rivalry: dailyExtraDuelRivalryForDay(dayIndex, pool) }
}

export function dailyDuelRivalryForDay(dayIndex: number, pool: League): DailyDuelRivalry {
  if (dayIndex >= DUEL_ROTATION_V2_DAY_INDEX) return v2RivalryForDay(dayIndex, pool, 'main')
  const rivalries = DAILY_DUEL_RIVALRIES[pool]
  return rivalries[positiveModulo(dayIndex, rivalries.length)]
}

export function dailyExtraDuelRivalryForDay(dayIndex: number, pool: League): DailyDuelRivalry {
  if (dayIndex >= DUEL_ROTATION_V2_DAY_INDEX) return v2RivalryForDay(dayIndex, pool, 'extra')
  const rivalries = DAILY_DUEL_RIVALRIES[pool]
  return rivalries[positiveModulo(dayIndex + DAILY_DUEL_EXTRA_RIVALRY_SALT, rivalries.length)]
}

export interface DailyDuelPlayer extends DailyDuelPlayerRef {
  originalOverall: number
  overall: number
}

export interface DailyDuel {
  dayIndex: number
  pool: League
  source: DailyDuelSource
  equalizedOverall: number
  /** False only when a hand-authored entry gave the sides different ratings. */
  equalized: boolean
  A: DailyDuelPlayer
  B: DailyDuelPlayer
}

function squadById(squads: readonly Squad[], squadId: string, pool: League): Squad {
  const squad = squads.find((candidate) => candidate.id === squadId)
  if (!squad) throw new Error(`Daily Duel ${pool}: unknown squad ${squadId}`)
  return squad
}

function playerByName(squad: Squad, playerName: string, pool: League): Player {
  const player = squad.players.find((candidate) => candidate.name === playerName)
  if (!player) throw new Error(`Daily Duel ${pool}: unknown player ${playerName} in ${squad.id}`)
  return player
}

function handSetOverall(ref: DailyDuelPlayerRef, side: DailyDuelSide, pool: League): number | undefined {
  const overall = ref.overall
  if (overall === undefined) return undefined
  if (overall < 40 || overall > 99 || !Number.isInteger(overall * 2)) {
    throw new Error(
      `Daily Duel ${pool}: invalid ${side} overall ${overall} for ${ref.playerName} in ${ref.squadId}; expected 40..99 in 0.5 increments`,
    )
  }
  return overall
}

function lexicalCompare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

// A fallback "star" is one of a squad's five highest-OVR players. Exact binary name ordering keeps
// candidate construction deterministic in browsers and Deno.
function starPairCandidates(
  squadA: Squad,
  squadB: Squad,
  allowedPositions?: ReadonlySet<string>,
): { A: Player; B: Player }[] {
  const fits = (player: Player) => !allowedPositions
    || player.pos.some((position) => allowedPositions.has(position))
  const stars = (squad: Squad) => {
    const ranked = [...squad.players]
      .filter(fits)
      .sort((a, b) => b.overall - a.overall || lexicalCompare(a.name, b.name))
    // Normally the five best. When a shape has no slot for the squad's best players — a 5-4-1 day
    // for a side whose top five are all wingers — widening past five is what keeps a legal pair
    // available at all. Every squad has keepers, centre-backs and strikers, and all nine shapes
    // have room for those, so this can never come back empty.
    return ranked.slice(0, Math.max(5, ranked.length >= 5 ? 5 : ranked.length))
  }
  return stars(squadA).flatMap((A) => stars(squadB).map((B) => ({ A, B })))
}

// The legacy selector prefers the closest ratings, then the strongest average, then player names.
function closestStarPair(
  squadA: Squad,
  squadB: Squad,
  allowedPositions?: ReadonlySet<string>,
): [Player, Player] {
  const candidates = starPairCandidates(squadA, squadB, allowedPositions)
  candidates.sort((left, right) => {
    const difference = Math.abs(left.A.overall - left.B.overall) - Math.abs(right.A.overall - right.B.overall)
    if (difference !== 0) return difference
    const strength = (right.A.overall + right.B.overall) - (left.A.overall + left.B.overall)
    if (strength !== 0) return strength
    return lexicalCompare(left.A.name, right.A.name) || lexicalCompare(left.B.name, right.B.name)
  })
  const winner = candidates[0]
  if (!winner) throw new Error(`Daily Duel: rivalry squads must contain players (${squadA.id}, ${squadB.id})`)
  return [winner.A, winner.B]
}

// For new fallback days, keep the strongest available star matchup inside the rating cap. The
// legacy closest-pair sorter remains the deterministic degradation path when no pair fits the cap.
function strongestStarPairWithinGap(squadA: Squad, squadB: Squad, maxGap: number): [Player, Player] {
  const candidates = starPairCandidates(squadA, squadB)
    .filter(({ A, B }) => Math.abs(A.overall - B.overall) <= maxGap)
  if (candidates.length === 0) return closestStarPair(squadA, squadB)
  candidates.sort((left, right) => {
    const strength = (right.A.overall + right.B.overall) - (left.A.overall + left.B.overall)
    if (strength !== 0) return strength
    const difference = Math.abs(left.A.overall - left.B.overall) - Math.abs(right.A.overall - right.B.overall)
    if (difference !== 0) return difference
    return lexicalCompare(left.A.name, right.A.name) || lexicalCompare(left.B.name, right.B.name)
  })
  const winner = candidates[0]
  return [winner.A, winner.B]
}

function v2StarPairWithinGap(
  squadA: Squad,
  squadB: Squad,
  maxGap: number,
  pool: League,
  slot: DailyDuelSlot,
  queueDayIndex: number,
  allowedPositions?: ReadonlySet<string>,
): [Player, Player] {
  const candidates = starPairCandidates(squadA, squadB, allowedPositions)
    .filter(({ A, B }) => Math.abs(A.overall - B.overall) <= maxGap)
  if (candidates.length === 0) return closestStarPair(squadA, squadB, allowedPositions)
  candidates.sort((left, right) => {
    const strength = (right.A.overall + right.B.overall) - (left.A.overall + left.B.overall)
    if (strength !== 0) return strength
    const difference = Math.abs(left.A.overall - left.B.overall) - Math.abs(right.A.overall - right.B.overall)
    if (difference !== 0) return difference
    return lexicalCompare(left.A.name, right.A.name) || lexicalCompare(left.B.name, right.B.name)
  })
  // The selector varies repeated rivalries among their four strongest legal star pairs. Every
  // candidate still obeys the same OVR cap, so the extra variety does not make the duel less fair.
  const candidateCount = Math.min(4, candidates.length)
  const winner = candidates[rotationHash(pool, slot, queueDayIndex) % candidateCount]
  return [winner.A, winner.B]
}

function resolvedDuel(
  dayIndex: number,
  pool: League,
  source: DailyDuelSource,
  A: DailyDuelPlayerRef,
  B: DailyDuelPlayerRef,
  squads: readonly Squad[],
  equalizedOverallOverride?: number,
): DailyDuel {
  if (A.squadId === B.squadId) throw new Error(`Daily Duel ${pool}: both sides use ${A.squadId}`)
  const squadA = squadById(squads, A.squadId, pool)
  const squadB = squadById(squads, B.squadId, pool)
  const playerA = playerByName(squadA, A.playerName, pool)
  const playerB = playerByName(squadB, B.playerName, pool)
  const equalizedOverall = equalizedOverallOverride ?? (playerA.overall + playerB.overall) / 2
  const overallA = handSetOverall(A, 'A', pool) ?? equalizedOverall
  const overallB = handSetOverall(B, 'B', pool) ?? equalizedOverall
  return {
    dayIndex,
    pool,
    source,
    equalizedOverall,
    equalized: overallA === overallB,
    A: { ...A, originalOverall: playerA.overall, overall: overallA },
    B: { ...B, originalOverall: playerB.overall, overall: overallB },
  }
}

export function fallbackDailyDuelForPool(
  dayIndex: number,
  pool: League,
  squads: readonly Squad[],
): DailyDuel {
  const rivalry = dailyDuelRivalryForDay(dayIndex, pool)
  return fallbackDuelForPool(dayIndex, pool, squads, rivalry, 'main')
}

const FALLBACK_STAR_PAIR_GAP_GATE_DAY_INDEX = dailyDuelDayIndexForDate('2026-07-21')
const FALLBACK_STAR_PAIR_MAX_GAP = 3

// Widened Duel formations (owner, 05/08). Before this the Duel only ever drew three shapes, because
// the config is fixed before the pair is resolved and a winger needs a PD/PE slot. From here the
// dependency is inverted: a FALLBACK day draws from all nine shapes and the star pair is chosen
// among players that shape can actually field. A curated day keeps the four full-coverage shapes,
// since the owner named the two players by hand and they must fit whatever comes out.
export const DAILY_DUEL_FORMATION_V2_DAY_INDEX = dailyDuelDayIndexForDate('2026-08-06')

const ALL_DUEL_FORMATION_IDS = [
  '4-3-3', '4-4-2', '4-2-3-1', '3-5-2', '4-2-4', '4-3-2-1', '5-3-2', '5-4-1', '3-4-3',
] as const
const FULL_COVERAGE_FORMATION_IDS = ['4-3-3', '4-2-3-1', '4-2-4', '3-4-3'] as const

const FORMATION_POSITIONS: Record<string, ReadonlySet<string>> = Object.fromEntries(
  FORMATIONS.map((formation) => [formation.id, new Set(formation.slots.map((slot) => slot.pos))]),
)

export function dailyDuelFormationPositions(formationId: string): ReadonlySet<string> | undefined {
  return FORMATION_POSITIONS[formationId]
}

/**
 * The shape a Duel day is played in, drawn from its own seed rather than the challenge stream so
 * the pair selector can read it without recomputing the challenge.
 */
export function dailyDuelFormationForDay(
  dayIndex: number,
  pool: League,
  slot: DailyDuelSlot,
  curated: boolean,
  curatedPositions?: readonly string[],
): string {
  const hash = rotationHash('formation', pool, slot, dayIndex)
  // A fallback day draws from everything: the star pair is picked afterwards, from players the
  // shape can field. A curated day has its two players fixed, so the wide draw only stands if both
  // fit — otherwise it lands on a full-coverage shape, using the SAME hash so the choice stays
  // deterministic and one shape's loss is another's gain rather than a re-roll.
  if (!curated) return ALL_DUEL_FORMATION_IDS[hash % ALL_DUEL_FORMATION_IDS.length]

  const wide = ALL_DUEL_FORMATION_IDS[hash % ALL_DUEL_FORMATION_IDS.length]
  const slots = FORMATION_POSITIONS[wide]
  const fits = curatedPositions !== undefined
    && curatedPositions.length > 0
    && slots !== undefined
    && curatedPositions.every((position) => slots.has(position))
  // No hint recorded means we cannot prove the pair fits, and guessing wrong would leave a player
  // with nowhere to stand — so an unannotated entry stays on the safe four.
  if (fits) return wide
  return FULL_COVERAGE_FORMATION_IDS[hash % FULL_COVERAGE_FORMATION_IDS.length]
}

/** Every position the day's curated pair occupies, or undefined when the day is a fallback. */
export function curatedDuelPositionsForDay(
  dayIndex: number,
  slot: DailyDuelSlot,
): readonly string[] | undefined {
  const entry = slot === 'extra'
    ? scheduledDailyExtraDuelForDay(dayIndex)
    : scheduledDailyDuelForDay(dayIndex)
  if (!entry) return undefined
  const positions = [...(entry.A.pos ?? []), ...(entry.B.pos ?? [])]
  // Both sides must be annotated, or the answer is not trustworthy.
  return entry.A.pos && entry.B.pos ? [...new Set(positions)] : undefined
}

function duelFormationPositionsForDay(
  dayIndex: number,
  pool: League,
  slot: DailyDuelSlot,
): ReadonlySet<string> | undefined {
  if (dayIndex < DAILY_DUEL_FORMATION_V2_DAY_INDEX) return undefined
  return FORMATION_POSITIONS[dailyDuelFormationForDay(dayIndex, pool, slot, false)]
}

function fallbackDuelForPool(
  dayIndex: number,
  pool: League,
  squads: readonly Squad[],
  rivalry: DailyDuelRivalry,
  slot: DailyDuelSlot,
): DailyDuel {
  const squadA = squadById(squads, rivalry.A, pool)
  const squadB = squadById(squads, rivalry.B, pool)
  // Keep every earlier day on the exact legacy selector: changing a live day's players mid-window
  // would fork clients from replay verification. The capped selector starts at 2026-07-21 only.
  const [playerA, playerB] = dayIndex >= DUEL_ROTATION_V2_DAY_INDEX
    ? v2StarPairWithinGap(
      squadA,
      squadB,
      FALLBACK_STAR_PAIR_MAX_GAP,
      pool,
      slot,
      DUEL_ROTATION_V2_DAY_INDEX + v2QueueIndexForDay(dayIndex, slot),
      duelFormationPositionsForDay(dayIndex, pool, slot),
    )
    : dayIndex >= FALLBACK_STAR_PAIR_GAP_GATE_DAY_INDEX
      ? strongestStarPairWithinGap(squadA, squadB, FALLBACK_STAR_PAIR_MAX_GAP)
      : closestStarPair(squadA, squadB)
  return resolvedDuel(
    dayIndex,
    pool,
    'fallback',
    { squadId: squadA.id, playerName: playerA.name },
    { squadId: squadB.id, playerName: playerB.name },
    squads,
  )
}

export function fallbackDailyExtraDuelForPool(
  dayIndex: number,
  pool: League,
  squads: readonly Squad[],
): DailyDuel {
  return fallbackDuelForPool(dayIndex, pool, squads, dailyExtraDuelRivalryForDay(dayIndex, pool), 'extra')
}

export function resolveDailyDuel(dayIndex: number, squads: readonly Squad[]): DailyDuel {
  const scheduled = scheduledDailyDuelForDay(dayIndex)
  if (scheduled) {
    return resolvedDuel(
      dayIndex,
      scheduled.pool,
      'schedule',
      scheduled.A,
      scheduled.B,
      squads,
      scheduled.equalizedOverall,
    )
  }
  const pool = dailyDuelPoolForDay(dayIndex)
  return fallbackDailyDuelForPool(dayIndex, pool, squads)
}

export function resolveDailyExtraDuel(dayIndex: number, squads: readonly Squad[]): DailyDuel {
  const scheduled = scheduledDailyExtraDuelForDay(dayIndex)
  if (scheduled) {
    return resolvedDuel(
      dayIndex,
      scheduled.pool,
      'schedule',
      scheduled.A,
      scheduled.B,
      squads,
      scheduled.equalizedOverall,
    )
  }
  const pool = dailyExtraDuelPoolForDay(dayIndex)
  return fallbackDailyExtraDuelForPool(dayIndex, pool, squads)
}
