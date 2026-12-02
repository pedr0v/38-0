import type { DailyDuelScheduleEntry, DailyDuelSlot } from './dailyDuels'

// Calendar entries replace these dates without shifting the historical fallback queue.
export const DAILY_DUEL_CALENDAR = [
  {
    date: "2026-10-02", slot: "main", pool: "euro", mode: "euro",
    A: {"squadId": "2000-france", "playerName": "Zinedine Zidane", "pos": ["MEI"]},
    B: {"squadId": "2000-italy", "playerName": "Fabio Cannavaro", "pos": ["ZAG"]},
  },
  {
    date: "2026-10-02", slot: "extra", pool: "brasileirao", mode: "knockout2002",
    A: {"squadId": "1991-sao-paulo", "playerName": "Raí", "pos": ["MEI"]},
    B: {"squadId": "2002-santos", "playerName": "Robinho", "pos": ["CA", "PE"]},
  },
  {
    date: "2026-10-03", slot: "main", pool: "selecoes", mode: "worldcup",
    A: {"squadId": "2018-croatia", "playerName": "Luka Modrić", "pos": ["MEI", "VOL"]},
    B: {"squadId": "1966-england", "playerName": "Bobby Charlton", "pos": ["MEI"]},
  },
  {
    date: "2026-10-03", slot: "extra", pool: "euro", mode: "euro",
    A: {"squadId": "2012-spain", "playerName": "Andrés Iniesta", "pos": ["MEI"]},
    B: {"squadId": "2004-czech-republic", "playerName": "Pavel Nedvěd", "pos": ["PE"]},
  },
  {
    date: "2026-10-04", slot: "main", pool: "wc2026", mode: "worldcup",
    A: {"squadId": "2026-portugal", "playerName": "Cristiano Ronaldo", "pos": ["CA"]},
    B: {"squadId": "2026-norway", "playerName": "Erling Haaland", "pos": ["CA"]},
  },
  {
    date: "2026-10-04", slot: "extra", pool: "euro", mode: "euro",
    A: {"squadId": "2004-greece", "playerName": "Theodoros Zagorakis", "pos": ["MEI"]},
    B: {"squadId": "1996-germany", "playerName": "Matthias Sammer", "pos": ["ZAG", "VOL"]},
  },
  {
    date: "2026-10-05", slot: "main", pool: "selecoes", mode: "worldcup",
    A: {"squadId": "1998-france", "playerName": "Zinedine Zidane", "pos": ["MEI"]},
    B: {"squadId": "belgium-2018", "playerName": "Eden Hazard", "pos": ["PE", "MEI"]},
  },
  {
    date: "2026-10-05", slot: "extra", pool: "euro", mode: "euro",
    A: {"squadId": "2020-italy", "playerName": "Gianluigi Donnarumma", "pos": ["GOL"]},
    B: {"squadId": "2008-turkey", "playerName": "Nihat Kahveci", "pos": ["CA"]},
  },
  {
    date: "2026-10-06", slot: "main", pool: "euro", mode: "euro",
    A: {"squadId": "2016-croatia", "playerName": "Luka Modrić", "pos": ["MEI"]},
    B: {"squadId": "2012-spain", "playerName": "Xavi", "pos": ["MEI"]},
  },
  {
    date: "2026-10-06", slot: "extra", pool: "wc2026", mode: "worldcup",
    A: {"squadId": "2026-england", "playerName": "Harry Kane", "pos": ["CA"]},
    B: {"squadId": "2026-czechia", "playerName": "Patrik Schick", "pos": ["CA"]},
  },
  {
    date: "2026-10-07", slot: "main", pool: "brasileirao", mode: "roundRobin",
    A: {"squadId": "1995-botafogo", "playerName": "Túlio", "pos": ["CA", "PD"]},
    B: {"squadId": "1997-vasco", "playerName": "Edmundo", "pos": ["CA"]},
  },
  {
    date: "2026-10-07", slot: "extra", pool: "brasileirao2026", mode: "roundRobin",
    A: {"squadId": "2026-cruzeiro", "playerName": "Kaio Jorge", "pos": ["CA"]},
    B: {"squadId": "2026-sao-paulo", "playerName": "Artur", "pos": ["PD"]},
  },
  {
    date: "2026-10-08", slot: "main", pool: "brasileirao", mode: "roundRobin",
    A: {"squadId": "2011-santos-lib", "playerName": "Neymar", "pos": ["PE", "CA"]},
    B: {"squadId": "1981-flamengo-lib", "playerName": "Zico", "pos": ["MEI"]},
  },
  {
    date: "2026-10-08", slot: "extra", pool: "brasileirao", mode: "roundRobin",
    A: {"squadId": "1993-palmeiras", "playerName": "César Sampaio", "pos": ["VOL"]},
    B: {"squadId": "1988-bahia", "playerName": "Bobô", "pos": ["MEI", "CA"]},
  },
  {
    date: "2026-10-09", slot: "main", pool: "english", mode: "roundRobin",
    A: {"squadId": "1980-west-ham", "playerName": "Trevor Brooking", "pos": ["MEI"]},
    B: {"squadId": "1976-qpr", "playerName": "Stan Bowles", "pos": ["MEI", "CA"]},
  },
  {
    date: "2026-10-09", slot: "extra", pool: "selecoes", mode: "worldcup",
    A: {"squadId": "2006-france", "playerName": "Zinedine Zidane", "pos": ["MEI"]},
    B: {"squadId": "2006-italy", "playerName": "Marco Materazzi", "pos": ["ZAG"]},
  },
  {
    date: "2026-10-10", slot: "main", pool: "english", mode: "roundRobin",
    A: {"squadId": "2008-man-united", "playerName": "Cristiano Ronaldo", "pos": ["PD", "PE", "CA"]},
    B: {"squadId": "2019-tottenham", "playerName": "Harry Kane", "pos": ["CA"]},
  },
  {
    date: "2026-10-10", slot: "extra", pool: "brasileirao", mode: "knockout2002",
    A: {"squadId": "1983-gremio-lib", "playerName": "Renato Gaúcho", "pos": ["PD", "CA"]},
    B: {"squadId": "1979-internacional", "playerName": "Falcão", "pos": ["MEI", "VOL"]},
  },
  {
    date: "2026-10-11", slot: "main", pool: "brasileirao", mode: "roundRobin",
    A: {"squadId": "2019-flamengo", "playerName": "Arrascaeta", "pos": ["MEI"]},
    B: {"squadId": "2012-fluminense", "playerName": "Fred", "pos": ["CA"]},
  },
  {
    date: "2026-10-11", slot: "extra", pool: "brasileirao2026", mode: "roundRobin",
    A: {"squadId": "2026-palmeiras", "playerName": "Vitor Roque", "pos": ["CA"]},
    B: {"squadId": "2026-corinthians", "playerName": "Yuri Alberto", "pos": ["CA"]},
  },
  {
    date: "2026-10-12", slot: "main", pool: "brasileirao2026", mode: "roundRobin",
    A: {"squadId": "2026-red-bull-bragantino", "playerName": "Isidro Pitta", "pos": ["CA"]},
    B: {"squadId": "2026-cruzeiro", "playerName": "Gerson", "pos": ["VOL", "MEI"]},
  },
  {
    date: "2026-10-12", slot: "extra", pool: "brasileirao", mode: "roundRobin",
    A: {"squadId": "1985-coritiba", "playerName": "Lela", "pos": ["PD"]},
    B: {"squadId": "1995-botafogo", "playerName": "Donizete", "pos": ["CA", "PE"]},
  },
  {
    date: "2026-10-13", slot: "main", pool: "champions", mode: "champions",
    A: {"squadId": "2016-atletico-madrid", "playerName": "Antoine Griezmann", "pos": ["CA", "MEI"]},
    B: {"squadId": "2008-man-united", "playerName": "Wayne Rooney", "pos": ["CA", "MEI"]},
  },
  {
    date: "2026-10-13", slot: "extra", pool: "champions", mode: "champions",
    A: {"squadId": "2000-galatasaray", "playerName": "Gheorghe Hagi", "pos": ["MEI"]},
    B: {"squadId": "2011-barcelona", "playerName": "Lionel Messi", "pos": ["PD", "MEI", "CA"]},
  },
  {
    date: "2026-10-14", slot: "main", pool: "libertadores", mode: "libertadores",
    A: {"squadId": "2023-fluminense-lib", "playerName": "Germán Cano", "pos": ["CA"]},
    B: {"squadId": "2021-palmeiras-lib", "playerName": "Raphael Veiga", "pos": ["MEI"]},
  },
  {
    date: "2026-10-14", slot: "extra", pool: "champions", mode: "champions",
    A: {"squadId": "2023-man-city", "playerName": "Erling Haaland", "pos": ["CA"]},
    B: {"squadId": "2025-paris-saint-germain", "playerName": "Ousmane Dembele", "pos": ["CA"]},
  },
  {
    date: "2026-10-15", slot: "main", pool: "libertadores", mode: "libertadores",
    A: {"squadId": "2009-estudiantes-de-la-plata-lib", "playerName": "Juan Sebastian Veron", "pos": ["MEI"]},
    B: {"squadId": "1981-flamengo-lib", "playerName": "Zico", "pos": ["MEI"]},
  },
  {
    date: "2026-10-15", slot: "extra", pool: "champions", mode: "champions",
    A: {"squadId": "1962-benfica", "playerName": "Eusebio", "pos": ["CA", "PD"]},
    B: {"squadId": "1967-celtic", "playerName": "Jimmy Johnstone", "pos": ["PD"]},
  },
  {
    date: "2026-10-16", slot: "main", pool: "brasileirao2026", mode: "roundRobin",
    A: {"squadId": "2026-mirassol", "playerName": "Negueba", "pos": ["PD"]},
    B: {"squadId": "2026-internacional", "playerName": "Alexandro Bernabei", "pos": ["LE"]},
  },
  {
    date: "2026-10-16", slot: "extra", pool: "brasileirao", mode: "copadobrasil",
    A: {"squadId": "2008-sport-cdb", "playerName": "Magrão", "pos": ["GOL"]},
    B: {"squadId": "2018-fortaleza-b", "playerName": "Gustavo", "pos": ["CA"]},
  },
  {
    date: "2026-10-17", slot: "main", pool: "brasileirao2026", mode: "roundRobin",
    A: {"squadId": "2026-sao-paulo", "playerName": "Ferreirinha", "pos": ["PE"]},
    B: {"squadId": "2026-vasco-da-gama", "playerName": "Léo Jardim", "pos": ["GOL"]},
  },
  {
    date: "2026-10-17", slot: "extra", pool: "english", mode: "roundRobin",
    A: {"squadId": "1996-newcastle", "playerName": "Les Ferdinand", "pos": ["CA"]},
    B: {"squadId": "1982-aston-villa", "playerName": "Peter Withe", "pos": ["CA"]},
  },
] as const satisfies readonly (DailyDuelScheduleEntry & { slot: DailyDuelSlot })[]
