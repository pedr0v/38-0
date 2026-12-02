# Brasileirão 2026 Squad Pool Verification Report

## Update: 2026-08-22

This update replaces the July roster snapshot with the current CBF registrations.
The snapshot uses the table and registrations available on August 22, 2026.

### Current Sources

- The [CBF Série A athlete registry](https://www.cbf.com.br/futebol-brasileiro/atletas/campeonato-brasileiro/serie-a) supplied current club registrations.
- The CBF registry API supplied 746 sanitized athlete records for competition `1260611`.
- The [CBF Série A table](https://www.cbf.com.br/futebol-brasileiro/tabelas/campeonato-brasileiro/serie-a) supplied standings, matches played, and leading scorers.
- The ten CBF round 23 lineup pages identified recent matchday players.
- The [Fluminense versus Palmeiras lineup](https://www.cbf.com.br/futebol-brasileiro/jogos/campeonato-brasileiro/serie-a/2026/fluminense-x-palmeiras/832110?view=escalacao) is one primary-source example.
- Transfermarkt squad pages supplied position and market-value context only.
- The Transfermarkt season path uses `saison_id/2025` for the calendar-year 2026 squads.

The process discarded CPF and all other personal registry fields.
The JSON files store only public football names, positions, roles, and ratings.

### Selection Rules

1. The CBF current-club field controls eligibility.
2. A recent round 23 matchday appearance increases selection priority.
3. Transfermarkt supplies a position when the CBF registry does not show one.
4. Each game squad contains 25 or 26 players.
5. Each game squad contains exactly 11 starters.
6. The remaining players use rotation and reserve roles.
7. Position quotas keep each squad usable in the game formations.

Arthur Melo is the only eligibility exception.
The pool retains him as a reserve to preserve the Daily Duel published on August 7.
His player note identifies this history lock.

### OVR Rules

- Team targets combine current table position and current squad quality.
- Player ratings use role, recent matchday presence, and log-scaled market value.
- Current CBF leading scorers receive explicit form adjustments.
- The rating range remains 64 through 86.
- Matching World Cup 2026 players cannot exceed their national-pool rating.
- Neymar remains 83, and Vitor Roque remains the 86 pool ceiling.
- Pedro rises to 85 after reaching 14 league goals.
- Kevin Viveros rises to 83 after also reaching 14 league goals.

The CBF table listed these leading scorers at the snapshot:

- Kevin Viveros and Pedro: 14 goals.
- Carlos Vinícius: 10 goals.
- John Kennedy: 9 goals.
- Breno Lopes and Gabriel Barbosa: 8 goals.
- Luciano Juba, Arthur Cabral, Danilo, and Jonathan Calleri: 7 goals.

### Principal Registration Changes

- Alexander Barboza moves from Botafogo to Palmeiras.
- Jefferson Savarino moves from Botafogo to Fluminense.
- Tiago Volpi moves from Grêmio to Red Bull Bragantino.
- Zé Ivaldo moves from Santos to Remo.
- Cauly and Iago move from Bahia to São Paulo.
- Keiller moves from Internacional to Coritiba.
- Matheus Cunha moves from Cruzeiro to Internacional.
- Raphael Veiga leaves the Palmeiras game squad after his Club América registration.

### Updated Pool Summary

| Club | Players | Added / removed | Overall range | XI average |
| --- | ---: | ---: | ---: | ---: |
| Athletico Paranaense | 26 | +3 / -3 | 67-83 | 77.5 |
| Atlético Mineiro | 26 | +5 / -5 | 66-79 | 75.7 |
| Bahia | 26 | +9 / -9 | 67-80 | 77.1 |
| Botafogo | 26 | +14 / -14 | 68-80 | 77.5 |
| Chapecoense | 26 | +14 / -14 | 64-70 | 67.2 |
| Corinthians | 26 | +4 / -4 | 69-82 | 78.1 |
| Coritiba | 25 | +7 / -7 | 65-78 | 73.2 |
| Cruzeiro | 26 | +8 / -7 | 69-83 | 79.4 |
| Flamengo | 26 | +1 / -1 | 71-85 | 81.2 |
| Fluminense | 26 | +2 / -2 | 69-82 | 78.6 |
| Grêmio | 26 | +12 / -12 | 66-80 | 75.7 |
| Internacional | 26 | +10 / -10 | 65-77 | 74.5 |
| Mirassol | 26 | +10 / -10 | 64-71 | 69.8 |
| Palmeiras | 26 | +5 / -5 | 70-86 | 80.4 |
| Red Bull Bragantino | 26 | +4 / -3 | 64-75 | 74.5 |
| Remo | 26 | +11 / -11 | 64-72 | 69.9 |
| Santos | 25 | +6 / -7 | 66-83 | 76.8 |
| São Paulo | 26 | +8 / -8 | 66-78 | 75.4 |
| Vasco da Gama | 26 | +10 / -10 | 64-75 | 74.7 |
| Vitória | 26 | +9 / -9 | 65-74 | 72.9 |

The pool now contains 20 squads and 518 players.
All curiosity and player-note fields remain available in Portuguese, English, and Spanish.

---

## Archived snapshot: 2026-07-09

Verification pass completed on 2026-07-09 under the requested file fence: `src/data/squads/brasileirao2026/` only.

## Club-List Verdict

VERDICT: the 20-club list is correct for the 2026 Série A field. No club replacement is recommended.

Transfermarkt's Série A 2026 competition page lists 20 teams and the same field present in this directory: Palmeiras, Flamengo, Cruzeiro, Corinthians, Botafogo, Fluminense, Bahia, Grêmio, Vasco da Gama, Santos, Red Bull Bragantino, Atlético Mineiro, São Paulo, Internacional, Athletico Paranaense, Vitória, Coritiba, Mirassol, Remo and Chapecoense.

The promoted/relegated cross-check matches the pool:

- Promoted from 2025 Série B: Coritiba, Athletico Paranaense, Chapecoense, Remo.
- Relegated from 2025 Série A: Ceará, Fortaleza, Juventude, Sport.

Primary club-list source: https://www.transfermarkt.us/campeonato-brasileiro-serie-a/startseite/wettbewerb/BRA1/saison_id/2025
Cross-reference: https://www.ogol.com.br/competicao/brasileirao

## Sources Used

- Transfermarkt Série A 2026 competition page for the official 20-club field, market-value calibration, table positions, top scorers and league context.
- Transfermarkt 2026 club squad pages for the seven low-confidence clubs and the three random spot-check clubs.
- oGol Brasileirão 2026 competition page as cross-reference for the 2026 competition field, fixtures and live standings context.
- ge.globo was reserved as the intended tiebreaker source class. No club-list conflict or Transfermarkt/oGol roster conflict required a ge override in this pass, so no ge source was used for an override.

## Low-Confidence Clubs Deep Verification

### Red Bull Bragantino

Outcome: FIXED. The old pool contained multiple 2025/early-window names no longer on Transfermarkt's 2026 squad page, and it missed several current core additions.

Corrections made:

- Added: Tiago Volpi, Pedro Henrique, Gustavo Marques, Alix, Vanderlan, Fabinho, Ignacio Sosa, Eric Ramires, Gustavo Neves, Rodriguinho, Vinicinho, Lucas Barbosa, Fernando.
- Removed: Lucão, Luan Cândido, Ignacio Laquintana, Thiago Borbas, Douglas Mendes, Lucas Cunha, Jadsom, Raul, Lincoln, Gustavinho.
- Renamed/normalized: Eduardo Santos to Eduardo, Andrés Hurtado to José Andrés Hurtado, José María Herrera to José Herrera.
- Ratings: after recalibration, the upper band is 72-74, with Rodriguinho/Lucas Barbosa/Juninho Capixaba at 74 and Isidro Pitta capped at 72 by his `wc2026` rating.

Source basis: Transfermarkt 2026 squad page and arrivals/departures sections list Vanderlan, Rodriguinho, Ignacio Sosa, José Herrera and Alix as arrivals, and Jhon Jhon, Luan Cândido, Thiago Borbas, Lucão and Ignacio Laquintana among departures.

Remaining uncertainty: the full registered squad is 35+ players, so youth/depth names such as Fabrício, Fernando Costa, Cauê Nascimento, João Neto and Gabriel Novaes were not all carried into the 25-player game pool.

### São Paulo

Outcome: FIXED. The previous pool kept several names not present on the current Transfermarkt 2026 squad page and missed the newer 2026 core.

Corrections made:

- Added: Matheus Dória, Wendell, João Moreira, Lucas Ramon, Marcos Antônio, Danielzinho, Cauly, Lucca, Artur, Ryan Francisco.
- Removed: Jandrei, Nahuel Ferraresi, Patryck, Cédric Soares, Alisson, Oscar, Ferreira.
- Kept but recalibrated: Rafael, Alan Franco, Sabino, Rafael Tolói, Robert Arboleda, Enzo Díaz, Maik, Pablo Maia, Damián Bobadilla, Lucas Moura, Gonzalo Tapia, André Silva, Calleri, Luciano.
- Ratings: after recalibration, Marcos Antônio leads at 78, Artur is 77, Pablo Maia is 76 and Damián Bobadilla is capped at 75 by his `wc2026` rating.

Source basis: Transfermarkt 2026 squad page lists Marcos Antônio, Artur, Cauly, Enzo Díaz and Gonzalo Tapia among key arrivals, and lists Lucas Ferreira, Rodrigo Nestor, Rodriguinho, Henrique Carmo and Matheus Alves among departures.

Remaining uncertainty: São Paulo's squad page includes many U20/depth players; the file keeps a 26-player senior/core cut rather than every registered player.

### Vitória

Outcome: FIXED. The previous pool missed many 2026 arrivals and retained departed or omitted names.

Corrections made:

- Added: Gabriel, Riccieli, Cacá, Edu Ribeiro, Luan Cândido, Ramon, Jamerson, Fabiano, Nathan Mendes, Walace, Renê, Lucas Braga, Marinho, Renato Kayzer.
- Removed: Thiago Couto, Zé Marcos, Edu, PK, Patric Calmon, Raul Cáceres, Ronald, Willian Oliveira, Janderson, Kike Saverio, Osvaldo.
- Kept/current: Lucas Arcanjo, Camutanga, Neris, Claudinho, Baralhas, Rúben Ismael, Matheuzinho, Aitor Cantalapiedra, Emmanuel Martínez, Diego Tarzia, Erick, Renzo López.
- Ratings: capped at 72 after recalibration, reflecting Vitória's mid-table campaign band; Luan Cândido, Walace, Baralhas, Matheuzinho and Lucas Arcanjo are the main high-end players.

Source basis: Transfermarkt 2026 squad page lists Luan Cândido, Diego Tarzia, Ramon, Riccieli and Aitor Cantalapiedra among arrivals, and Alisson Santos, Pepê, Romarinho, Gustavo Silva and Janderson among departures.

Remaining uncertainty: older current depth players such as Osvaldo and low-market depth such as Kike Saverio were omitted to preserve the 26-player pool limit.

### Coritiba

Outcome: FIXED. The previous pool mixed the promoted 2025 core with players who had moved on and missed the current attacking contributors.

Corrections made:

- Added: Pedro Rangel, Jacy, Tiago Cóser, Rodrigo Moledo, João Almeida, Felipe Guimarães, Vini Paulista, Fernando Sobral, Gustavo, Keno, Fabinho, Iury Castilho, Rodrigo Rodrigues.
- Removed: Benassi, Thalisson Gabriel, Henrique, Jamerson, Rodrigo Gelado, Natanael, Thiago Santos, Matheus Frizzo, Robson, Dellatorre, Alejandro Ararat.
- Kept/current: Pedro Morisco, Maicon, Bruno Melo, Tinga, Wallisson, Willian Oliveira, Sebastián Gómez, Josué Pesqueira, Joaquín Lavega, Pedro Rocha, Lucas Ronier, Breno Lopes.
- Positions: Thiago Santos was removed rather than kept as VOL because Transfermarkt has the current Coritiba defensive group without that midfield role; Bruno Melo stays LE/ZAG.
- Ratings: Breno Lopes is now 73, with Josué, Lucas Ronier, Pedro Morisco and Lavega at 72 to reflect Coritiba's solid current table position without pushing a promoted side above the domestic calibration band.

Source basis: Transfermarkt 2026 squad page lists Joaquín Lavega, Breno Lopes, Fernando Sobral, Pedro Rocha and Fabinho among arrivals, and Carlos de Pena, Bruno Viana, Jean Pedroso, Clayson and David da Hora among departures. Transfermarkt also lists Breno Lopes among the league's top scorers.

Remaining uncertainty: Coritiba's page had some table-position noise in the club page section, so rating sanity used the Série A competition table as the stronger source.

### Mirassol

Outcome: FIXED. The previous pool had several departed or absent names and missed current high-value starters.

Corrections made:

- Added: Georgemy, Willian Machado, Lucas Oliveira, Rodrigues, Victor Luís, Igor Formiga, Gabriel Pires, Denilson, Shaylon, Eduardo, Chico Kim, Alesson, Everton Galdino, Edson Carioca, Nathan Fogaça, André Luis, Tiquinho Soares.
- Removed: Luiz Otávio, Chico as a center-back, Lucas Gazal, Warley, Lucas Ramon, Danielzinho, Lucas Mugni, Gabriel, Fernandinho, Iury Castilho, Dellatorre, Cristian Renato, Rafael Silva.
- Kept/current: Walter, Alex Muralha, João Victor, Reinaldo, Daniel Borges, Neto Moura, José Aldo, Negueba, Antonio Galeano.
- Positions: Chico Kim is MEI, not ZAG; Negueba is PD, not PE; Igor Formiga replaces Lucas Ramon as the main LD.
- Ratings: capped at 71 after recalibration because Mirassol is in the relegation zone, but Igor Formiga and Galeano still sit above the previous low-confidence baseline.

Source basis: Transfermarkt 2026 squad page lists the current squad and notes Antonio Galeano, Denilson, Willian Machado, Shaylon and André Luis among top arrivals, while Jemmes, Cristian Renato, Roni, Renato Marques and Danielzinho are listed among top departures.

Remaining uncertainty: Mirassol has several older or low-market attackers; the final 26-player cut favors current value and role balance over exhaustive registration.

### Remo

Outcome: FIXED. The previous pool was the most outdated: several current starters were absent, several listed players had left, and Rafael Monti was assigned the wrong position.

Corrections made:

- Added: Ivan, Tchamba, Kayky Almeida, Thalisson, Léo Andrade, Mayk, João Lucas, Matheus Alexandre, Leonel Picco, Patrick de Paula, Zé Welison, Zé Ricardo, Vitor Bueno, Jajá, Alef Manga, Yago Pikachu, Gabriel Taliari.
- Removed: Léo Lang, Rafael Monti as ZAG, Reynaldo, Raimar, Diogo Batista, Víctor Cantillo, Sousa, Marco Antônio, Nicolás Ferreira, Ytalo, Pedro Rocha.
- Kept/current: Marcelo Rangel, Marllon, Braian Cufré, Marcelinho, Panagiotis Tachtsidis, Franco Catarozzi, Diego Hernández, Carlinhos.
- Positions: Rafael Monti corrected to CA instead of ZAG; João Pedro was omitted because Transfermarkt lists him as a center-forward and the 26-player cut already had stronger forward options.
- Ratings: Patrick de Paula is 71, Leonel Picco and Gabriel Taliari are 70, with the squad otherwise held in a 66-71 relegation-battle band.

Source basis: Transfermarkt 2026 squad page lists Patrick de Paula, Leonel Picco, Nathan, Gabriel Taliari and Braian Cufré among arrivals, and Caio Vinicius, Pedro Rocha, Reynaldo, Marrony and Matheus Davó among departures.

Remaining uncertainty: Remo's squad is large and volatile; current depth names such as Ygor Vinhas, David Braga, Freitas, Patrick, Giovanni Pavani, Jáderson, João Pedro, Gabriel Poveda and Eduardo Melo remain omitted from the game pool.

### Chapecoense

Outcome: FIXED. The previous pool retained many 2025 names and had Walter Clar in the wrong defensive role.

Corrections made:

- Added: Anderson, Doma, João Paulo, Victor Caetano, Rafael Thyere, Marcos Vinícius, Everton, Camilo, Higor Meritão, Bruno Matias, Robert Santos, Jean Carlos, Ênio, Italo Vargas, Rubens, Neto Pessoa, João Bom.
- Removed: Matheus Cavichioli, Walter Clar as ZAG, Eduardo Doma, Jhonnathan, Kevin, Marcelinho, Mailton, Auremir, Foguinho, Rafael Carvalheira, Gabriel Falcão, Jonathan Palacios as PE, Mário Sérgio, Marcelo Ryan, Jenison.
- Kept/current: Léo Vieira, Bruno Leonardo, Mancha, Walter Clar, Carvalheira, Marcinho, Perotti, Yannick Bolasie, Jonathan Palacios.
- Positions: Walter Clar corrected to LE; Jonathan Palacios corrected to CA; Bolasie set to CA in line with the current squad page.
- Ratings: capped at 68 after recalibration because Transfermarkt's live Série A table has Chapecoense last and the club has the lowest squad market value in the league.

Source basis: Transfermarkt 2026 squad page lists Camilo, Robert Santos, Higor Meritão, Ênio and João Paulo among arrivals, and Mário Sérgio, Marcinho, Gabriel Inocêncio, Eduardo Person and Thomás among departures. The same competition page places Chapecoense 20th in the live table.

Remaining uncertainty: the Transfermarkt page showed a current Marcinho entry and also a top-departure line for Marcinho; the file keeps one low-rated PD Marcinho but marks that role as reserve-level uncertainty.

## Random High-Confidence Spot Checks

Randomly selected clubs: Grêmio, Athletico Paranaense, Internacional.

The random sample did not validate the previous agent's high-confidence baseline. All three sampled files had clear current-roster drift, so they were fixed under the request's "unless clearly wrong" clause.

### Grêmio

Outcome: CONTROL FIXED.

Corrections made:

- Added/currentized: Marlon, João Lucas, Arthur Melo, Dodi, Cristian Olivera, Martin Braithwaite.
- Removed: Weverton, Caio Paulista, Felipe Carballo, Tetê.
- Kept/current: Gabriel Grando, Tiago Volpi, Wagner Leonardo, Erick Noriega, Gustavo Martins, Fabián Balbuena, Rodrigo Ely, Lucas Esteves, João Pedro, Marcos Rocha, Villasanti, Cuéllar, Franco Cristaldo, Miguel Monsalve, Riquelme, Francis Amuzu, Alexander Aravena, Cristian Pavón, Carlos Vinícius, André Henrique.
- Ratings: Carlos Vinícius now leads at 78, with Villasanti and Francis Amuzu at 77 and the defensive/core midfield group held in the 69-76 band.

Source basis: Transfermarkt 2026 Grêmio squad page lists Marlon, Arthur Melo, Carlos Vinícius, Fabián Balbuena and Willian among top arrivals, and lists Alysson, Matías Arezo, Igor Serrote, Felipe Carballo and Ronald among departures.

Remaining uncertainty: the Grêmio page had some duplicated/loan-status ambiguity for players still displayed in the squad grid but also shown in departures; the file keeps a 26-player core cut and excludes the clearest departure conflicts.

### Athletico Paranaense

Outcome: CONTROL FIXED.

Corrections made:

- Added/currentized: Arthur Dias, Léo, Léo Derik, Gilberto, Gilberto Junior, João Cruz, Felipinho, Jádson, Dudu, Chiqueti, Isaac, Bruninho, Leozinho, Jorge Rivaldo, Renan Peixoto.
- Removed: Léo Linck, Kaique Rocha, Thiago Heleno, Fernando, Léo Godoy, Fernandinho, Erick, Nikão, Tomás Cuello, Maksym Voronov, Gonzalo Mastriani, Pablo.
- Kept/current: Mycael, Santos, Carlos Terán, Juan Felipe Aguirre, Lucas Esquivel, Gastón Benavídez, Juan Portilla, Bruno Zapelli, Alejandro García, Stiven Mendoza, Kevin Viveros.
- Ratings: Kevin Viveros is 80 as the league-leading scorer, with Lucas Esquivel and Bruninho at 78 and the promoted-club core calibrated to a current top-four/top-five campaign.

Source basis: Transfermarkt 2026 Athletico squad page lists Kevin Viveros, Juan Portilla and Gastón Benavídez among arrivals, lists Leonardo Godoy among departures, and lists Kevin Viveros as the club/league top scorer.

Remaining uncertainty: some lower-market depth was omitted to stay inside the 26-player game-pool limit.

### Internacional

Outcome: CONTROL FIXED.

Corrections made:

- Added/currentized: Keiller, Juninho, Clayton, Bruno Gomes, Ronaldo, Richard, Paulinho Paula, Yago Noal, Vitinho, Bruno Tabata.
- Removed: Ivan, Vitão, Renê, Fernando, Wesley, Wanderson, Ricardo Mathias, Lucca.
- Kept/current: Anthoni, Sergio Rochet, Gabriel Mercado, Félix Torres, Victor Gabriel, Alexandro Bernabei, Braian Aguirre, Alan Benítez, Rodrigo Villagra, Thiago Maia, Alan Rodríguez, Bruno Henrique, Alan Patrick, Johan Carbonero, Gustavo Prado, Rafael Borré.
- Ratings: capped at 76 after recalibration because Internacional sits in the lower half/relegation-adjacent table band despite a still valuable squad.

Source basis: Transfermarkt 2026 Internacional squad page lists Victor Gabriel, Alan Rodríguez, Johan Carbonero, Rodrigo Villagra and Alerrandro among arrivals, and Gabriel Carvalho, Vitão, Ricardo Mathias, Wesley and Alemão among departures.

Remaining uncertainty: Alerrandro is a current arrival on Transfermarkt, but the 26-player cut kept Rafael Borré as the only center-forward because role balance and existing pool size were tighter than a full registration mirror.

## Remaining Ten Deep Verification

Remaining set confirmed from this report before starting: Flamengo, Palmeiras, Botafogo, Corinthians, Cruzeiro, Fluminense, Santos, Vasco da Gama, Bahia and Atlético Mineiro.

### Flamengo

Outcome: VERIFIED.

Corrections made: none. The existing 26-player file already matched the current senior/core cut.

Verified current core: Agustín Rossi, Andrew, Dyogo Alves, Léo Ortiz, Vitão, Léo Pereira, Danilo, Ayrton Lucas, Alex Sandro, Emerson Royal, Guillermo Varela, Erick Pulgar, Jorginho, Evertton Araújo, Nicolás de la Cruz, Saúl Ñíguez, Lucas Paquetá, Giorgian de Arrascaeta, Jorge Carrascal, Samuel Lino, Everton, Gonzalo Plata, Luiz Araújo, Pedro, Wallace Yan and Bruno Henrique.

Source basis: Transfermarkt 2026 Flamengo squad page lists Lucas Paquetá, Samuel Lino, Jorge Carrascal, Vitão and Emerson Royal among the top arrivals and Wesley, Gerson, Carlos Alcaraz, Lorran and Matheus Gonçalves among departures. oGol's Flamengo 2026 page cross-checks the same high-use core and lists Pedro, Lucas Paquetá, Arrascaeta, Bruno Henrique and Samuel Lino among the main scorers.

Remaining uncertainty: Transfermarkt carries João Souza and oGol carries a much broader youth/reserve group; both were omitted because the game pool remains capped at 26 players.

### Palmeiras

Outcome: FIXED.

Corrections made:

- Added/currentized: Marcelo Lomba, Aranha, Luis Benedetti, Jhon Arias, Felipe Anderson, Bruno Rodrigues.
- Removed: Weverton, Micael, Aníbal Moreno, Facundo Torres.
- Kept/current: Carlos Miguel, Murilo, Bruno Fuchs, Gustavo Gómez, Joaquín Piquerez, Jefté, Agustín Giay, Khellven, Emiliano Martínez, Marlon Freitas, Lucas Evangelista, Andreas Pereira, Mauricio, Raphael Veiga, Paulinho, Ramón Sosa, Allan, Vitor Roque, José Manuel López, Luighi.
- Ratings: Vitor Roque remains the pool ceiling at 86; José Manuel López is capped at 78 by his `wc2026` rating, and Jhon Arias lands at 80 as a high-impact wide/attacking midfielder.

Source basis: Transfermarkt's 2026 Palmeiras page lists Andreas Pereira, Ramón Sosa, Marlon Freitas, Khellven and Jefté among top arrivals and lists Estêvão, Richard Ríos and Facundo Torres among departures. oGol's Palmeiras 2026 page cross-checks Carlos Miguel, Khellven, Bruno Fuchs, Giay, Gustavo Gómez, Piquerez, Marlon Freitas, Andreas Pereira, Mauricio, Raphael Veiga, Paulinho, Vitor Roque, Flaco López, Ramón Sosa and Jhon Arias. Transfermarkt did not show Arias on the captured squad grid, but oGol plus current news/source search supported keeping him in the 26-player cut.

Remaining uncertainty: Alexander Barboza appeared on oGol's Palmeiras page but remained on Transfermarkt's Botafogo page; because the sources conflicted and the existing Botafogo/source context still supported Botafogo, he was kept with Botafogo.

### Botafogo

Outcome: FIXED.

Corrections made:

- Added/currentized: David Ricardo, Lucas Halter, Jefferson Savarino, Jeffinho.
- Removed: Ythallo, Marçal.
- Kept/current: Léo Linck, Neto, Cristhian Loor, Alexander Barboza, Kaio, Bastos, Alex Telles, Vitinho, Mateo Ponte, Danilo, Newton, Allan, Álvaro Montoro, Santiago Rodríguez, Jordan Barrera, Matheus Martins, Artur, Nathan Fernandes, Lucas Villalba, Joaquín Correa, Arthur Cabral, Chris Ramos.
- Ratings: Danilo remains the top Botafogo player at 80 after the `wc2026` cap, with Arthur Cabral, Álvaro Montoro, Jefferson Savarino, Vitinho and Artur defining the upper band.

Source basis: Transfermarkt's 2026 Botafogo page lists David Ricardo, Lucas Halter, Jefferson Savarino, Jeffinho, Diego Hernández and Matheus Nascimento on the current squad grid, with Danilo, Arthur Cabral, Cuiabano and Álvaro Montoro among top arrivals. oGol was used as a cross-check for the competition/team context; no ge override was required.

Remaining uncertainty: lower-depth names Raul, Diego Hernández, Matheus Nascimento, Kadir Barría and Kauan Lindes were omitted to stay within the 26-player game pool.

### Corinthians

Outcome: VERIFIED.

Corrections made: none. The existing 26-player file already matched the current core cut and all listed players are present on Transfermarkt's current squad page.

Verified current core: Hugo Souza, Matheus Donelli, Felipe Longo, Tchoca, André Ramalho, Gustavo Henrique, Gabriel Paulista, Matheus Bidu, Hugo, Matheuzinho, Pedro Milans, Raniele, Allan, Charles, Breno Bidon, André, Matheus Pereira, Rodrigo Garro, Jesse Lingard, Kayke, Kaio César, Dieguinho, Yuri Alberto, Memphis Depay, Gui Negão and Pedro Raul.

Source basis: Transfermarkt's 2026 Corinthians page lists Kaio César, Allan, Jesse Lingard, Pedro Milans and Vitinho among arrivals, and lists Giovane, Ryan, Guilherme Biro, José Martínez and Igor Coronado among departures. oGol's Corinthians page cross-checks the same main core, with Rodrigo Garro, Yuri Alberto, André, Breno Bidon, Matheus Bidu, Matheuzinho, Kaio César and Dieguinho appearing in squad/stat sections.

Remaining uncertainty: low-market or depth current players such as Kauê, Renato Santos, Fabrizio Angileri, Alex Santana, André Carrillo, Bahia, Zakaria Labyad and Vitinho were omitted from the 26-player cut.

### Cruzeiro

Outcome: VERIFIED.

Corrections made: none. The existing 25-player file already matched the current senior/core cut.

Verified current core: Matheus Cunha, Cássio, Otávio Costa, Fabrício Bruno, João Marcelo, Jonathan Jesus, Lucas Villalba, Kaiki, Kauã Prates, William, Fagner, Walace, Lucas Romero, Lucas Silva, Gerson, Christian, Matheus Henrique, Matheus Pereira, Luis Sinisterra, Wanderson, Keny Arroyo, Marquinhos, Kaio Jorge, Néiser Villarreal and Chico da Costa.

Source basis: Transfermarkt's 2026 Cruzeiro page lists Gerson, Luis Sinisterra, Keny Arroyo, Marquinhos and Néiser Villarreal among arrivals, and Marlon, Gabriel Barbosa, Zé Ivaldo, Lautaro Díaz and Tevis among departures. oGol competition/team context was used as cross-check; no roster conflict required a ge override.

Remaining uncertainty: several U20/depth names on Transfermarkt, including Bruno Alves, Kauã Moraes, Murilo Rhikman, Ryan Guilherme, Ian Luccas, Vitinho, Japa and Jhosefer, remain omitted to preserve the core game pool.

### Fluminense

Outcome: VERIFIED.

Corrections made: none. The existing 26-player file already matched the current senior/core cut.

Verified current core: Vitor Eudes, Marcelo Pitaluga, Fábio, Juan Pablo Freytes, Julián Millán, Jemmes, Ignácio, Igor Rabello, Guilherme Arana, Renê, Guga, Samuel Xavier, Martinelli, Facundo Bernal, Otávio, Hércules, Nonato, Jefferson Savarino, Luciano Acosta, David Terans, Agustín Canobbio, Yeferson Soteldo, Kevin Serna, John Kennedy, Rodrigo Castillo and Germán Cano.

Source basis: Transfermarkt's 2026 Fluminense page lists Jefferson Savarino, Rodrigo Castillo, Guilherme Arana, Luciano Acosta and Santiago Moreno among arrivals, and Jhon Arias, Isaque, Rubén Lezcano, Calegari and Santiago Moreno among departures. oGol cross-checks Fluminense's current 2026 competition/team context.

Remaining uncertainty: Davi Schuindt, Julio Fidelis, Alisson, Ganso, Matheus Reis, Riquelme and other youth/depth players remain outside the 26-player cut.

### Santos

Outcome: FIXED.

Corrections made:

- Added/currentized: João Paulo, Lucas Veríssimo, Vinicius Lira, Christian Oliva, Gabriel Menino, Miguelito, Thaciano, Robinho Junior, Rony, Gabriel Barbosa.
- Removed: Souza, João Basso, JP Chermont, Tiquinho Soares.
- Kept/current: Gabriel Brazão, Diógenes, Adonis Frías, Zé Ivaldo, Alexis Duarte, Luan Peres, Gonzalo Escobar, Igor Vinícius, Mayke, Willian Arão, Gabriel Bontempo, Zé Rafael, Neymar, Álvaro Barreal, Benjamín Rollheiser, Lautaro Díaz.
- Ratings: Neymar remains the ceiling at 83 despite Santos' lower-table campaign, with Gabriel Brazão at 79 and Rollheiser/Gabriel Menino/Barreal in the 75-76 band.

Source basis: Transfermarkt's 2026 Santos page lists Álvaro Barreal, Gabriel Menino, Rony and Lucas Veríssimo among top arrivals and shows Gabriel Barbosa and Lautaro Díaz arriving from Cruzeiro. It also no longer carries Souza, JP Chermont, João Basso or Tiquinho Soares on the current squad page. oGol team/competition context was used as cross-check.

Remaining uncertainty: Santos has one of the largest current squad grids in the league; João Ananias, Alex, João Alencar, Gustavinho, Moisés, Gustavo Caballero, Mateus Xavier, Billal Brahimi and Enzo Boer were omitted from the 26-player game cut.

### Vasco da Gama

Outcome: FIXED.

Corrections made:

- Added/currentized: Riquelme, Jair, Philippe Coutinho, Benjamín Garré, GB.
- Removed: Cuiabano, Tchê Tchê, David, Claudio Spinelli.
- Kept/current: Léo Jardim, Daniel Fuzato, Pablo, Robert Renan, Carlos Cuesta, Alan Saldivia, Lucas Freitas, Lucas Piton, Paulo Henrique, Puma Rodríguez, Cauan Barros, Thiago Mendes, Mateus Carvalho, Hugo Moura, JP, Matheus França, Johan Rojas, Nuno Moreira, Andrés Gómez, Marino Hinestroza, Brenner.
- Positions: Nuno Moreira and Johan Rojas are PE; Andrés Gómez, Marino Hinestroza and Benjamín Garré are PD. The curiosity text was updated to replace departed/omitted Cuiabano with Lucas Piton.

Source basis: Transfermarkt's 2026 Vasco page lists Matheus França, Robert Renan, Carlos Cuesta, Marino Hinestroza and Andrés Gómez among top arrivals and Rayan, Luiz Gustavo, João Victor, Clayton and Juan Sforza among departures. oGol was used as the competition/team cross-check.

Remaining uncertainty: Victor Luís, Paulinho, Lucas Eduardo, Guilherme Estrella, Adson and low-depth center-back Lyncon were omitted to stay within 26 players.

### Bahia

Outcome: FIXED.

Corrections made:

- Added/currentized: Marcos Victor, Rezende, Cauly, Kayky.
- Removed: Léo Vieira, Mateo Sanabria, Ademir, Dell.
- Kept/current: João Paulo, Ronaldo, Santiago Ramos Mingo, Gabriel Xavier, Kanu, David Duarte, Luiz Gustavo, Luciano Juba, Iago, Gilberto, Román Gómez, Caio Alexandre, Nicolás Acevedo, Erick, Jean Lucas, Rodrigo Nestor, Everton Ribeiro, Erick Pulga, Ruan Pablo, Michel Araújo, Cristian Olivera, Willian José.
- Ratings: Luciano Juba and Jean Lucas lead at 80, with Santiago Ramos Mingo at 79 and Bahia's upper band calibrated to a top-six/top-seven campaign.

Source basis: Transfermarkt's 2026 Bahia page lists Rodrigo Nestor, Kayky, Cristian Olivera, Luiz Gustavo and Mateo Sanabria among arrivals and Luciano Rodríguez, Marcos Felipe, Tiago, Rafael Ratão and Santiago Arias among departures. oGol cross-checks Bahia's 2026 competition/team context.

Remaining uncertainty: Bahia's current squad grid is 33 players; Matheus Bahia, Zé Guilherme, Miqueias, Jota, Tiago, Mateo Sanabria and Ademir were left outside the final 26-player cut.

### Atlético Mineiro

Outcome: FIXED.

Corrections made:

- Added/currentized: Maycon, Reinier, Dudu, Bernard.
- Removed: Hulk, Rony.
- Kept/current: Everson, Pedro Cobra, Gabriel Delfim, Lyanco, Ruan, Léo Duarte, Iván Román, Júnior Alonso, Renan Lodi, Kauã Pascini, Natanael, Ángelo Preciado, Alexsander, Tomás Pérez, Patrick, Victor Hugo, Alan Franco, Gustavo Scarpa, Igor Gomes, Tomás Cuello, Alan Minda, Mateo Cassierra.
- Ratings: Renan Lodi remains the ceiling at 79; the squad is capped below the Flamengo/Palmeiras/Cruzeiro elite band because Atlético-MG sits in the mid-table band.

Source basis: Transfermarkt's 2026 Atlético-MG page lists Renan Lodi, Mateo Cassierra, Alan Minda, Alexsander and Ángelo Preciado among arrivals, and Rubens, Guilherme Arana, Gabriel Menino, Rony and Brahian Palacios among departures. oGol team/competition context was used as cross-check.

Remaining uncertainty: Hulk still appears in Transfermarkt's season assist table but not in the current squad grid captured for the roster pass, so he was removed from the game pool rather than kept as a current player.

## Rating Recalibration

Recalibration completed after the roster verification pass under the same file fence: `src/data/squads/brasileirao2026/` only.

Mapping rule used:

- Baseline monotonic rescale: `new overall = old overall - 4`, moving the old 68-90 pool into a 64-86 pool while preserving the prior rating order and club hierarchy as the default rule.
- Consistency cap: when the same current Brazilian-club player appears in `src/data/squads/wc2026`, the Brasileirão rating was capped at that `wc2026` rating. Effective downward caps were applied to Lucas Paquetá, José Manuel López, Giorgian de Arrascaeta, Danilo (Botafogo), Jhon Arias, Joaquín Piquerez, Ramón Sosa, Jorge Carrascal, Juan Portilla, Damián Bobadilla, Isidro Pitta, Andrés Gómez and Agustín Canobbio.
- Hand adjustment: Neymar was raised from the linear 82 to 83 because the request explicitly placed him in the 83-85 domestic-star class, and 83 remains below his `wc2026` rating of 84.

## Updated Counts And Rating Ranges

| Club | Players | Overall range | XI average | Verification outcome |
| --- | ---: | ---: | ---: | --- |
| Athletico Paranaense | 26 | 69-80 | 75.7 | CONTROL FIXED |
| Atlético Mineiro | 26 | 65-79 | 74.5 | FIXED |
| Bahia | 26 | 66-80 | 76.5 | FIXED |
| Botafogo | 26 | 65-80 | 76.5 | FIXED |
| Chapecoense | 26 | 64-68 | 66.8 | FIXED |
| Corinthians | 26 | 66-82 | 77.9 | VERIFIED |
| Coritiba | 25 | 66-73 | 71.0 | FIXED |
| Cruzeiro | 25 | 64-83 | 78.0 | VERIFIED |
| Flamengo | 26 | 65-84 | 79.5 | VERIFIED |
| Fluminense | 26 | 65-82 | 77.1 | VERIFIED |
| Grêmio | 26 | 69-78 | 76.0 | CONTROL FIXED |
| Internacional | 26 | 66-76 | 74.5 | CONTROL FIXED |
| Mirassol | 26 | 65-71 | 69.5 | FIXED |
| Palmeiras | 26 | 65-86 | 79.6 | FIXED |
| Red Bull Bragantino | 25 | 68-75 | 73.2 | FIXED |
| Remo | 26 | 66-71 | 69.1 | FIXED |
| Santos | 26 | 65-83 | 75.1 | FIXED |
| São Paulo | 26 | 68-78 | 74.7 | FIXED |
| Vasco da Gama | 26 | 64-78 | 75.5 | FIXED |
| Vitória | 26 | 66-72 | 71.2 | FIXED |

XI-average range: 66.8-79.6.

## Final Pool Stats

- Total files: 20.
- Total players: 517.
- Overall range: 64-86.
- Top 15 overall:
  - 86 Vitor Roque, Palmeiras, CA.
  - 84 Pedro, Flamengo, CA.
  - 83 Gerson, Cruzeiro, VOL/MEI.
  - 83 Kaio Jorge, Cruzeiro, CA.
  - 83 Lucas Paquetá, Flamengo, MEI.
  - 83 Samuel Lino, Flamengo, PE.
  - 83 Neymar, Santos, MEI.
  - 82 Breno Bidon, Corinthians, VOL/MEI.
  - 82 Yuri Alberto, Corinthians, CA.
  - 82 Giorgian de Arrascaeta, Flamengo, MEI.
  - 82 Martinelli, Fluminense, VOL.
  - 82 Andreas Pereira, Palmeiras, MEI.
  - 81 Matheus Pereira, Cruzeiro, MEI.
  - 81 Hércules, Fluminense, VOL/MEI.
  - 80 Kevin Viveros, Athletico Paranaense, CA.

## Validation

Local validation was run with `node -e` against `src/data/squads/wc2026/2026-brazil.json`.

Command output:

```text
OK 20 files 517 players
overall range 64-86
XI average range 66.8-79.6
TOP15
86 Vitor Roque (Palmeiras, CA)
84 Pedro (Flamengo, CA)
83 Gerson (Cruzeiro, VOL/MEI)
83 Kaio Jorge (Cruzeiro, CA)
83 Lucas Paquetá (Flamengo, MEI)
83 Samuel Lino (Flamengo, PE)
83 Neymar (Santos, MEI)
82 Breno Bidon (Corinthians, VOL/MEI)
82 Yuri Alberto (Corinthians, CA)
82 Giorgian de Arrascaeta (Flamengo, MEI)
82 Martinelli (Fluminense, VOL)
82 Andreas Pereira (Palmeiras, MEI)
81 Matheus Pereira (Cruzeiro, MEI)
81 Hércules (Fluminense, VOL/MEI)
80 Kevin Viveros (Athletico Paranaense, CA)
```

- All JSON files parsed.
- Top-level keys match `src/data/squads/wc2026/2026-brazil.json`.
- Player keys match the `wc2026` player schema.
- Positions are limited to `CA`, `GOL`, `LD`, `LE`, `MEI`, `PD`, `PE`, `VOL`, `ZAG`.
- Localized `curiosity` and `facts.legado` remain present for `pt`, `en`, `es`.
- Squads remain in the 22-26 player window.
- The effective `wc2026` consistency caps are respected.
