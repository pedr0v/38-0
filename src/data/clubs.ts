// Brazilian clubs for the favorite club ("time do coração") picker.
//
// The list covers the 2026 Série A, B, C and D clubs and the first division of every state
// championship in 2026. Each club appears once, at its highest tier.
// This list is hand-written. Série A and Série B follow the official 2026 lists. Série C, Série D
// and the state rosters are a best effort: tier 'state' marks a club without a confirmed 2026
// national tier. Review the list by hand before the club ranking goes live.
//
// Club ids are stable kebab-case keys. The database stores them in profiles.favorite_club.
// Never rename an id: rename the display name instead.

export type ClubTier = 'A' | 'B' | 'C' | 'D' | 'state'

export type UF =
  | 'AC' | 'AL' | 'AM' | 'AP' | 'BA' | 'CE' | 'DF' | 'ES' | 'GO' | 'MA' | 'MG' | 'MS' | 'MT' | 'PA'
  | 'PB' | 'PE' | 'PI' | 'PR' | 'RJ' | 'RN' | 'RO' | 'RR' | 'RS' | 'SC' | 'SE' | 'SP' | 'TO'

export interface Club {
  id: string
  name: string
  shortName: string
  state: UF
  tier: ClubTier
}

export const UFS: readonly UF[] = [
  'AC', 'AL', 'AM', 'AP', 'BA', 'CE', 'DF', 'ES', 'GO', 'MA', 'MG', 'MS', 'MT', 'PA',
  'PB', 'PE', 'PI', 'PR', 'RJ', 'RN', 'RO', 'RR', 'RS', 'SC', 'SE', 'SP', 'TO',
]

// Sorted by name (accent-insensitive).
export const CLUBS: readonly Club[] = [
  { id: 'quatro-de-julho', name: '4 de Julho', shortName: '4 de Julho', state: 'PI', tier: 'state' },
  { id: 'abc', name: 'ABC', shortName: 'ABC', state: 'RN', tier: 'state' },
  { id: 'abecat', name: 'ABECAT', shortName: 'ABECAT', state: 'GO', tier: 'state' },
  { id: 'afogados', name: 'Afogados da Ingazeira', shortName: 'Afogados', state: 'PE', tier: 'state' },
  { id: 'agua-santa', name: 'Água Santa', shortName: 'Água Santa', state: 'SP', tier: 'D' },
  { id: 'aguia-de-maraba', name: 'Águia de Marabá', shortName: 'Águia de Marabá', state: 'PA', tier: 'D' },
  { id: 'aguia-negra', name: 'Águia Negra', shortName: 'Águia Negra', state: 'MS', tier: 'state' },
  { id: 'aimore', name: 'Aimoré', shortName: 'Aimoré', state: 'RS', tier: 'state' },
  { id: 'altos', name: 'Altos', shortName: 'Altos', state: 'PI', tier: 'D' },
  { id: 'amazonas', name: 'Amazonas', shortName: 'Amazonas', state: 'AM', tier: 'C' },
  { id: 'america-se', name: 'América de Propriá', shortName: 'América de Propriá', state: 'SE', tier: 'state' },
  { id: 'america-mg', name: 'América Mineiro', shortName: 'América-MG', state: 'MG', tier: 'B' },
  { id: 'america-rj', name: 'America-RJ', shortName: 'America-RJ', state: 'RJ', tier: 'state' },
  { id: 'america-rn', name: 'América-RN', shortName: 'América-RN', state: 'RN', tier: 'D' },
  { id: 'americano', name: 'Americano', shortName: 'Americano', state: 'RJ', tier: 'state' },
  { id: 'anapolis', name: 'Anápolis', shortName: 'Anápolis', state: 'GO', tier: 'C' },
  { id: 'andira', name: 'Andirá', shortName: 'Andirá', state: 'AC', tier: 'state' },
  { id: 'andraus', name: 'Andraus', shortName: 'Andraus', state: 'PR', tier: 'state' },
  { id: 'aparecidense', name: 'Aparecidense', shortName: 'Aparecidense', state: 'GO', tier: 'D' },
  { id: 'aquidauanense', name: 'Aquidauanense', shortName: 'Aquidauanense', state: 'MS', tier: 'state' },
  { id: 'araguaina', name: 'Araguaína', shortName: 'Araguaína', state: 'TO', tier: 'state' },
  { id: 'asa', name: 'ASA', shortName: 'ASA', state: 'AL', tier: 'D' },
  { id: 'assu', name: 'Assu', shortName: 'Assu', state: 'RN', tier: 'state' },
  { id: 'athletic', name: 'Athletic Club', shortName: 'Athletic-MG', state: 'MG', tier: 'B' },
  { id: 'athletico-pr', name: 'Athletico Paranaense', shortName: 'Athletico-PR', state: 'PR', tier: 'A' },
  { id: 'atletico-cajazeirense', name: 'Atlético Cajazeirense', shortName: 'Atlético Cajazeirense', state: 'PB', tier: 'state' },
  { id: 'atletico-cearense', name: 'Atlético Cearense', shortName: 'Atlético Cearense', state: 'CE', tier: 'state' },
  { id: 'atletico-de-alagoinhas', name: 'Atlético de Alagoinhas', shortName: 'Atlético de Alagoinhas', state: 'BA', tier: 'D' },
  { id: 'atletico-go', name: 'Atlético Goianiense', shortName: 'Atlético-GO', state: 'GO', tier: 'B' },
  { id: 'atletico-mg', name: 'Atlético Mineiro', shortName: 'Atlético-MG', state: 'MG', tier: 'A' },
  { id: 'atletico-roraima', name: 'Atlético Roraima', shortName: 'Atlético Roraima', state: 'RR', tier: 'state' },
  { id: 'audax-rio', name: 'Audax Rio', shortName: 'Audax Rio', state: 'RJ', tier: 'state' },
  { id: 'auto-esporte', name: 'Auto Esporte', shortName: 'Auto Esporte', state: 'PB', tier: 'state' },
  { id: 'avai', name: 'Avaí', shortName: 'Avaí', state: 'SC', tier: 'B' },
  { id: 'avenida', name: 'Avenida', shortName: 'Avenida', state: 'RS', tier: 'state' },
  { id: 'azuriz', name: 'Azuriz', shortName: 'Azuriz', state: 'PR', tier: 'D' },
  { id: 'bahia', name: 'Bahia', shortName: 'Bahia', state: 'BA', tier: 'A' },
  { id: 'bahia-de-feira', name: 'Bahia de Feira', shortName: 'Bahia de Feira', state: 'BA', tier: 'state' },
  { id: 'bangu', name: 'Bangu', shortName: 'Bangu', state: 'RJ', tier: 'state' },
  { id: 'baraunas', name: 'Baraúnas', shortName: 'Baraúnas', state: 'RN', tier: 'state' },
  { id: 'barbalha', name: 'Barbalha', shortName: 'Barbalha', state: 'CE', tier: 'state' },
  { id: 'barcelona-de-ilheus', name: 'Barcelona de Ilhéus', shortName: 'Barcelona de Ilhéus', state: 'BA', tier: 'state' },
  { id: 'barcelona-ro', name: 'Barcelona-RO', shortName: 'Barcelona-RO', state: 'RO', tier: 'state' },
  { id: 'bare', name: 'Baré', shortName: 'Baré', state: 'RR', tier: 'state' },
  { id: 'barra', name: 'Barra', shortName: 'Barra', state: 'SC', tier: 'C' },
  { id: 'betim', name: 'Betim', shortName: 'Betim', state: 'MG', tier: 'state' },
  { id: 'boa-esporte', name: 'Boa Esporte', shortName: 'Boa Esporte', state: 'MG', tier: 'state' },
  { id: 'boavista', name: 'Boavista', shortName: 'Boavista', state: 'RJ', tier: 'state' },
  { id: 'boca-junior', name: 'Boca Júnior', shortName: 'Boca Júnior', state: 'SE', tier: 'state' },
  { id: 'botafogo', name: 'Botafogo', shortName: 'Botafogo', state: 'RJ', tier: 'A' },
  { id: 'botafogo-pb', name: 'Botafogo-PB', shortName: 'Botafogo-PB', state: 'PB', tier: 'C' },
  { id: 'botafogo-sp', name: 'Botafogo-SP', shortName: 'Botafogo-SP', state: 'SP', tier: 'B' },
  { id: 'bragantino-pa', name: 'Bragantino-PA', shortName: 'Bragantino-PA', state: 'PA', tier: 'state' },
  { id: 'brasil-de-pelotas', name: 'Brasil de Pelotas', shortName: 'Brasil de Pelotas', state: 'RS', tier: 'D' },
  { id: 'brasilia', name: 'Brasília', shortName: 'Brasília', state: 'DF', tier: 'state' },
  { id: 'brasiliense', name: 'Brasiliense', shortName: 'Brasiliense', state: 'DF', tier: 'D' },
  { id: 'brusque', name: 'Brusque', shortName: 'Brusque', state: 'SC', tier: 'C' },
  { id: 'cabofriense', name: 'Cabofriense', shortName: 'Cabofriense', state: 'RJ', tier: 'state' },
  { id: 'caldense', name: 'Caldense', shortName: 'Caldense', state: 'MG', tier: 'state' },
  { id: 'camboriu', name: 'Camboriú', shortName: 'Camboriú', state: 'SC', tier: 'state' },
  { id: 'cameta', name: 'Cametá', shortName: 'Cametá', state: 'PA', tier: 'state' },
  { id: 'campinense', name: 'Campinense', shortName: 'Campinense', state: 'PB', tier: 'D' },
  { id: 'capital-df', name: 'Capital-DF', shortName: 'Capital-DF', state: 'DF', tier: 'D' },
  { id: 'capital-to', name: 'Capital-TO', shortName: 'Capital-TO', state: 'TO', tier: 'state' },
  { id: 'capitao-poco', name: 'Capitão Poço', shortName: 'Capitão Poço', state: 'PA', tier: 'state' },
  { id: 'capivariano', name: 'Capivariano', shortName: 'Capivariano', state: 'SP', tier: 'state' },
  { id: 'capixaba', name: 'Capixaba', shortName: 'Capixaba', state: 'ES', tier: 'state' },
  { id: 'caravaggio', name: 'Caravaggio', shortName: 'Caravaggio', state: 'SC', tier: 'state' },
  { id: 'carlos-renaux', name: 'Carlos Renaux', shortName: 'Carlos Renaux', state: 'SC', tier: 'state' },
  { id: 'castanhal', name: 'Castanhal', shortName: 'Castanhal', state: 'PA', tier: 'state' },
  { id: 'caucaia', name: 'Caucaia', shortName: 'Caucaia', state: 'CE', tier: 'state' },
  { id: 'caxias', name: 'Caxias', shortName: 'Caxias', state: 'RS', tier: 'C' },
  { id: 'ceara', name: 'Ceará', shortName: 'Ceará', state: 'CE', tier: 'B' },
  { id: 'ceilandia', name: 'Ceilândia', shortName: 'Ceilândia', state: 'DF', tier: 'state' },
  { id: 'central', name: 'Central', shortName: 'Central', state: 'PE', tier: 'D' },
  { id: 'centro-oeste', name: 'Centro-Oeste', shortName: 'Centro-Oeste', state: 'GO', tier: 'state' },
  { id: 'chapecoense', name: 'Chapecoense', shortName: 'Chape', state: 'SC', tier: 'A' },
  { id: 'cianorte', name: 'Cianorte', shortName: 'Cianorte', state: 'PR', tier: 'D' },
  { id: 'colo-colo', name: 'Colo Colo', shortName: 'Colo Colo', state: 'BA', tier: 'state' },
  { id: 'comercial-ms', name: 'Comercial-MS', shortName: 'Comercial-MS', state: 'MS', tier: 'state' },
  { id: 'comercial-sp', name: 'Comercial-SP', shortName: 'Comercial-SP', state: 'SP', tier: 'state' },
  { id: 'concordia', name: 'Concórdia', shortName: 'Concórdia', state: 'SC', tier: 'state' },
  { id: 'confianca', name: 'Confiança', shortName: 'Confiança', state: 'SE', tier: 'C' },
  { id: 'cordino', name: 'Cordino', shortName: 'Cordino', state: 'MA', tier: 'state' },
  { id: 'corinthians', name: 'Corinthians', shortName: 'Corinthians', state: 'SP', tier: 'A' },
  { id: 'corisabba', name: 'Corisabbá', shortName: 'Corisabbá', state: 'PI', tier: 'state' },
  { id: 'coritiba', name: 'Coritiba', shortName: 'Coritiba', state: 'PR', tier: 'A' },
  { id: 'corumbaense', name: 'Corumbaense', shortName: 'Corumbaense', state: 'MS', tier: 'state' },
  { id: 'coruripe', name: 'Coruripe', shortName: 'Coruripe', state: 'AL', tier: 'state' },
  { id: 'costa-rica-ms', name: 'Costa Rica-MS', shortName: 'Costa Rica-MS', state: 'MS', tier: 'state' },
  { id: 'crac', name: 'CRAC', shortName: 'CRAC', state: 'GO', tier: 'state' },
  { id: 'crb', name: 'CRB', shortName: 'CRB', state: 'AL', tier: 'B' },
  { id: 'criciuma', name: 'Criciúma', shortName: 'Criciúma', state: 'SC', tier: 'B' },
  { id: 'cruzeiro', name: 'Cruzeiro', shortName: 'Cruzeiro', state: 'MG', tier: 'A' },
  { id: 'cruzeiro-al', name: 'Cruzeiro de Arapiraca', shortName: 'Cruzeiro de Arapiraca', state: 'AL', tier: 'state' },
  { id: 'csa', name: 'CSA', shortName: 'CSA', state: 'AL', tier: 'state' },
  { id: 'cse', name: 'CSE', shortName: 'CSE', state: 'AL', tier: 'state' },
  { id: 'csp', name: 'CSP', shortName: 'CSP', state: 'PB', tier: 'state' },
  { id: 'cuiaba', name: 'Cuiabá', shortName: 'Cuiabá', state: 'MT', tier: 'B' },
  { id: 'democrata-gv', name: 'Democrata-GV', shortName: 'Democrata-GV', state: 'MG', tier: 'D' },
  { id: 'desportiva', name: 'Desportiva Ferroviária', shortName: 'Desportiva', state: 'ES', tier: 'D' },
  { id: 'dom-bosco', name: 'Dom Bosco', shortName: 'Dom Bosco', state: 'MT', tier: 'state' },
  { id: 'dorense', name: 'Dorense', shortName: 'Dorense', state: 'SE', tier: 'state' },
  { id: 'dourados', name: 'Dourados', shortName: 'Dourados', state: 'MS', tier: 'state' },
  { id: 'esportivo', name: 'Esportivo', shortName: 'Esportivo', state: 'RS', tier: 'state' },
  { id: 'falcon', name: 'Falcon', shortName: 'Falcon', state: 'SE', tier: 'state' },
  { id: 'fast-clube', name: 'Fast Clube', shortName: 'Fast Clube', state: 'AM', tier: 'state' },
  { id: 'cascavel', name: 'FC Cascavel', shortName: 'Cascavel', state: 'PR', tier: 'D' },
  { id: 'ferroviaria', name: 'Ferroviária', shortName: 'Ferroviária', state: 'SP', tier: 'C' },
  { id: 'ferroviario', name: 'Ferroviário', shortName: 'Ferroviário', state: 'CE', tier: 'D' },
  { id: 'figueirense', name: 'Figueirense', shortName: 'Figueirense', state: 'SC', tier: 'C' },
  { id: 'flamengo', name: 'Flamengo', shortName: 'Flamengo', state: 'RJ', tier: 'A' },
  { id: 'floresta', name: 'Floresta', shortName: 'Floresta', state: 'CE', tier: 'C' },
  { id: 'fluminense', name: 'Fluminense', shortName: 'Fluminense', state: 'RJ', tier: 'A' },
  { id: 'fluminense-de-feira', name: 'Fluminense de Feira', shortName: 'Fluminense de Feira', state: 'BA', tier: 'state' },
  { id: 'fluminense-pi', name: 'Fluminense-PI', shortName: 'Fluminense-PI', state: 'PI', tier: 'state' },
  { id: 'forca-e-luz', name: 'Força e Luz', shortName: 'Força e Luz', state: 'RN', tier: 'state' },
  { id: 'fortaleza', name: 'Fortaleza', shortName: 'Fortaleza', state: 'CE', tier: 'B' },
  { id: 'foz-do-iguacu', name: 'Foz do Iguaçu', shortName: 'Foz do Iguaçu', state: 'PR', tier: 'state' },
  { id: 'frei-paulistano', name: 'Frei Paulistano', shortName: 'Frei Paulistano', state: 'SE', tier: 'state' },
  { id: 'friburguense', name: 'Friburguense', shortName: 'Friburguense', state: 'RJ', tier: 'state' },
  { id: 'galicia', name: 'Galícia', shortName: 'Galícia', state: 'BA', tier: 'state' },
  { id: 'galo-maringa', name: 'Galo Maringá', shortName: 'Galo Maringá', state: 'PR', tier: 'state' },
  { id: 'galvez', name: 'Galvez', shortName: 'Galvez', state: 'AC', tier: 'state' },
  { id: 'gama', name: 'Gama', shortName: 'Gama', state: 'DF', tier: 'D' },
  { id: 'gas', name: 'GAS', shortName: 'GAS', state: 'RR', tier: 'D' },
  { id: 'genus', name: 'Genus', shortName: 'Genus', state: 'RO', tier: 'state' },
  { id: 'globo', name: 'Globo', shortName: 'Globo', state: 'RN', tier: 'state' },
  { id: 'goiania', name: 'Goiânia', shortName: 'Goiânia', state: 'GO', tier: 'state' },
  { id: 'goias', name: 'Goiás', shortName: 'Goiás', state: 'GO', tier: 'B' },
  { id: 'goiatuba', name: 'Goiatuba', shortName: 'Goiatuba', state: 'GO', tier: 'D' },
  { id: 'gremio', name: 'Grêmio', shortName: 'Grêmio', state: 'RS', tier: 'A' },
  { id: 'gremio-anapolis', name: 'Grêmio Anápolis', shortName: 'Grêmio Anápolis', state: 'GO', tier: 'state' },
  { id: 'guapore', name: 'Guaporé', shortName: 'Guaporé', state: 'RO', tier: 'D' },
  { id: 'guarai', name: 'Guaraí', shortName: 'Guaraí', state: 'TO', tier: 'state' },
  { id: 'guarani', name: 'Guarani', shortName: 'Guarani', state: 'SP', tier: 'C' },
  { id: 'guarany-de-bage', name: 'Guarany de Bagé', shortName: 'Guarany de Bagé', state: 'RS', tier: 'D' },
  { id: 'guarany-de-sobral', name: 'Guarany de Sobral', shortName: 'Guarany de Sobral', state: 'CE', tier: 'state' },
  { id: 'gurupi', name: 'Gurupi', shortName: 'Gurupi', state: 'TO', tier: 'state' },
  { id: 'hercilio-luz', name: 'Hercílio Luz', shortName: 'Hercílio Luz', state: 'SC', tier: 'state' },
  { id: 'horizonte', name: 'Horizonte', shortName: 'Horizonte', state: 'CE', tier: 'state' },
  { id: 'humaita', name: 'Humaitá', shortName: 'Humaitá', state: 'AC', tier: 'state' },
  { id: 'iape', name: 'IAPE', shortName: 'IAPE', state: 'MA', tier: 'state' },
  { id: 'ibis', name: 'Íbis', shortName: 'Íbis', state: 'PE', tier: 'state' },
  { id: 'icasa', name: 'Icasa', shortName: 'Icasa', state: 'CE', tier: 'state' },
  { id: 'iguatu', name: 'Iguatu', shortName: 'Iguatu', state: 'CE', tier: 'D' },
  { id: 'imperatriz', name: 'Imperatriz', shortName: 'Imperatriz', state: 'MA', tier: 'state' },
  { id: 'independencia', name: 'Independência', shortName: 'Independência', state: 'AC', tier: 'state' },
  { id: 'independente-ap', name: 'Independente-AP', shortName: 'Independente-AP', state: 'AP', tier: 'state' },
  { id: 'inhumas', name: 'Inhumas', shortName: 'Inhumas', state: 'GO', tier: 'state' },
  { id: 'inter-de-lages', name: 'Inter de Lages', shortName: 'Inter de Lages', state: 'SC', tier: 'state' },
  { id: 'inter-de-limeira', name: 'Inter de Limeira', shortName: 'Inter de Limeira', state: 'SP', tier: 'C' },
  { id: 'inter-de-santa-maria', name: 'Inter de Santa Maria', shortName: 'Inter de Santa Maria', state: 'RS', tier: 'state' },
  { id: 'internacional', name: 'Internacional', shortName: 'Inter', state: 'RS', tier: 'A' },
  { id: 'interporto', name: 'Interporto', shortName: 'Interporto', state: 'TO', tier: 'state' },
  { id: 'ipatinga', name: 'Ipatinga', shortName: 'Ipatinga', state: 'MG', tier: 'state' },
  { id: 'ipora', name: 'Iporá', shortName: 'Iporá', state: 'GO', tier: 'state' },
  { id: 'iranduba', name: 'Iranduba', shortName: 'Iranduba', state: 'AM', tier: 'state' },
  { id: 'itabaiana', name: 'Itabaiana', shortName: 'Itabaiana', state: 'SE', tier: 'C' },
  { id: 'itabirito', name: 'Itabirito', shortName: 'Itabirito', state: 'MG', tier: 'state' },
  { id: 'ituano', name: 'Ituano', shortName: 'Ituano', state: 'SP', tier: 'state' },
  { id: 'ivinhema', name: 'Ivinhema', shortName: 'Ivinhema', state: 'MS', tier: 'state' },
  { id: 'jacuipense', name: 'Jacuipense', shortName: 'Jacuipense', state: 'BA', tier: 'D' },
  { id: 'jaguar', name: 'Jaguar', shortName: 'Jaguar', state: 'PE', tier: 'state' },
  { id: 'jaguare', name: 'Jaguaré', shortName: 'Jaguaré', state: 'ES', tier: 'state' },
  { id: 'jataiense', name: 'Jataiense', shortName: 'Jataiense', state: 'GO', tier: 'state' },
  { id: 'jequie', name: 'Jequié', shortName: 'Jequié', state: 'BA', tier: 'state' },
  { id: 'ji-parana', name: 'Ji-Paraná', shortName: 'Ji-Paraná', state: 'RO', tier: 'state' },
  { id: 'joinville', name: 'Joinville', shortName: 'Joinville', state: 'SC', tier: 'D' },
  { id: 'juazeirense', name: 'Juazeirense', shortName: 'Juazeirense', state: 'BA', tier: 'D' },
  { id: 'juazeiro', name: 'Juazeiro', shortName: 'Juazeiro', state: 'BA', tier: 'state' },
  { id: 'juventude', name: 'Juventude', shortName: 'Juventude', state: 'RS', tier: 'B' },
  { id: 'juventude-samas', name: 'Juventude Samas', shortName: 'Juventude Samas', state: 'MA', tier: 'state' },
  { id: 'juventus-sp', name: 'Juventus-SP', shortName: 'Juventus-SP', state: 'SP', tier: 'state' },
  { id: 'lagarto', name: 'Lagarto', shortName: 'Lagarto', state: 'SE', tier: 'state' },
  { id: 'laguna', name: 'Laguna', shortName: 'Laguna', state: 'RN', tier: 'state' },
  { id: 'linense', name: 'Linense', shortName: 'Linense', state: 'SP', tier: 'state' },
  { id: 'londrina', name: 'Londrina', shortName: 'Londrina', state: 'PR', tier: 'B' },
  { id: 'luverdense', name: 'Luverdense', shortName: 'Luverdense', state: 'MT', tier: 'state' },
  { id: 'luziania', name: 'Luziânia', shortName: 'Luziânia', state: 'GO', tier: 'state' },
  { id: 'macae', name: 'Macaé', shortName: 'Macaé', state: 'RJ', tier: 'state' },
  { id: 'macapa', name: 'Macapá', shortName: 'Macapá', state: 'AP', tier: 'state' },
  { id: 'madureira', name: 'Madureira', shortName: 'Madureira', state: 'RJ', tier: 'D' },
  { id: 'maguary', name: 'Maguary', shortName: 'Maguary', state: 'PE', tier: 'state' },
  { id: 'manauara', name: 'Manauara', shortName: 'Manauara', state: 'AM', tier: 'state' },
  { id: 'manaus', name: 'Manaus', shortName: 'Manaus', state: 'AM', tier: 'D' },
  { id: 'maracana', name: 'Maracanã', shortName: 'Maracanã', state: 'CE', tier: 'D' },
  { id: 'maranhao', name: 'Maranhão', shortName: 'Maranhão', state: 'MA', tier: 'C' },
  { id: 'marcilio-dias', name: 'Marcílio Dias', shortName: 'Marcílio Dias', state: 'SC', tier: 'D' },
  { id: 'marica', name: 'Maricá', shortName: 'Maricá', state: 'RJ', tier: 'D' },
  { id: 'marilia', name: 'Marília', shortName: 'Marília', state: 'SP', tier: 'state' },
  { id: 'maringa', name: 'Maringá', shortName: 'Maringá', state: 'PR', tier: 'C' },
  { id: 'maruinense', name: 'Maruinense', shortName: 'Maruinense', state: 'SE', tier: 'state' },
  { id: 'metropolitano', name: 'Metropolitano', shortName: 'Metropolitano', state: 'SC', tier: 'state' },
  { id: 'mirassol', name: 'Mirassol', shortName: 'Mirassol', state: 'SP', tier: 'A' },
  { id: 'mixto', name: 'Mixto', shortName: 'Mixto', state: 'MT', tier: 'D' },
  { id: 'monsoon', name: 'Monsoon', shortName: 'Monsoon', state: 'RS', tier: 'state' },
  { id: 'monte-azul', name: 'Monte Azul', shortName: 'Monte Azul', state: 'SP', tier: 'state' },
  { id: 'monte-roraima', name: 'Monte Roraima', shortName: 'Monte Roraima', state: 'RR', tier: 'state' },
  { id: 'moto-club', name: 'Moto Club', shortName: 'Moto Club', state: 'MA', tier: 'D' },
  { id: 'murici', name: 'Murici', shortName: 'Murici', state: 'AL', tier: 'state' },
  { id: 'nacional-am', name: 'Nacional-AM', shortName: 'Nacional-AM', state: 'AM', tier: 'D' },
  { id: 'nacional-de-patos', name: 'Nacional de Patos', shortName: 'Nacional de Patos', state: 'PB', tier: 'state' },
  { id: 'nautico', name: 'Náutico', shortName: 'Náutico', state: 'PE', tier: 'B' },
  { id: 'nautico-rr', name: 'Náutico-RR', shortName: 'Náutico-RR', state: 'RR', tier: 'state' },
  { id: 'noroeste', name: 'Noroeste', shortName: 'Noroeste', state: 'SP', tier: 'state' },
  { id: 'north', name: 'North', shortName: 'North', state: 'MG', tier: 'state' },
  { id: 'nova-iguacu', name: 'Nova Iguaçu', shortName: 'Nova Iguaçu', state: 'RJ', tier: 'D' },
  { id: 'nova-mutum', name: 'Nova Mutum', shortName: 'Nova Mutum', state: 'MT', tier: 'state' },
  { id: 'nova-venecia', name: 'Nova Venécia', shortName: 'Nova Venécia', state: 'ES', tier: 'state' },
  { id: 'novo-hamburgo', name: 'Novo Hamburgo', shortName: 'Novo Hamburgo', state: 'RS', tier: 'state' },
  { id: 'novoperario', name: 'Novoperário', shortName: 'Novoperário', state: 'MS', tier: 'state' },
  { id: 'novorizontino', name: 'Novorizontino', shortName: 'Novorizontino', state: 'SP', tier: 'B' },
  { id: 'oeirense', name: 'Oeirense', shortName: 'Oeirense', state: 'PI', tier: 'state' },
  { id: 'oeste', name: 'Oeste', shortName: 'Oeste', state: 'SP', tier: 'state' },
  { id: 'olaria', name: 'Olaria', shortName: 'Olaria', state: 'RJ', tier: 'state' },
  { id: 'operario-pr', name: 'Operário Ferroviário', shortName: 'Operário-PR', state: 'PR', tier: 'B' },
  { id: 'operario-ms', name: 'Operário-MS', shortName: 'Operário-MS', state: 'MS', tier: 'D' },
  { id: 'operario-vg', name: 'Operário Várzea-Grandense', shortName: 'Operário-MT', state: 'MT', tier: 'D' },
  { id: 'oratorio', name: 'Oratório', shortName: 'Oratório', state: 'AP', tier: 'state' },
  { id: 'pacajus', name: 'Pacajus', shortName: 'Pacajus', state: 'CE', tier: 'state' },
  { id: 'palmas', name: 'Palmas', shortName: 'Palmas', state: 'TO', tier: 'state' },
  { id: 'palmeiras', name: 'Palmeiras', shortName: 'Palmeiras', state: 'SP', tier: 'A' },
  { id: 'pantanal', name: 'Pantanal', shortName: 'Pantanal', state: 'MS', tier: 'state' },
  { id: 'parana', name: 'Paraná Clube', shortName: 'Paraná', state: 'PR', tier: 'state' },
  { id: 'paranavai', name: 'Paranavaí', shortName: 'Paranavaí', state: 'PR', tier: 'state' },
  { id: 'paranoa', name: 'Paranoá', shortName: 'Paranoá', state: 'DF', tier: 'state' },
  { id: 'parintins', name: 'Parintins', shortName: 'Parintins', state: 'AM', tier: 'state' },
  { id: 'parnahyba', name: 'Parnahyba', shortName: 'Parnahyba', state: 'PI', tier: 'D' },
  { id: 'patrocinense', name: 'Patrocinense', shortName: 'Patrocinense', state: 'MG', tier: 'state' },
  { id: 'paulista', name: 'Paulista', shortName: 'Paulista', state: 'SP', tier: 'state' },
  { id: 'paysandu', name: 'Paysandu', shortName: 'Paysandu', state: 'PA', tier: 'C' },
  { id: 'pelotas', name: 'Pelotas', shortName: 'Pelotas', state: 'RS', tier: 'state' },
  { id: 'penedense', name: 'Penedense', shortName: 'Penedense', state: 'AL', tier: 'state' },
  { id: 'petrolina', name: 'Petrolina', shortName: 'Petrolina', state: 'PE', tier: 'state' },
  { id: 'piaui', name: 'Piauí', shortName: 'Piauí', state: 'PI', tier: 'state' },
  { id: 'pinheiro', name: 'Pinheiro', shortName: 'Pinheiro', state: 'MA', tier: 'state' },
  { id: 'ponte-preta', name: 'Ponte Preta', shortName: 'Ponte Preta', state: 'SP', tier: 'B' },
  { id: 'porto-ba', name: 'Porto-BA', shortName: 'Porto-BA', state: 'BA', tier: 'state' },
  { id: 'porto-velho', name: 'Porto Velho', shortName: 'Porto Velho', state: 'RO', tier: 'D' },
  { id: 'porto-vitoria', name: 'Porto Vitória', shortName: 'Porto Vitória', state: 'ES', tier: 'state' },
  { id: 'portuguesa', name: 'Portuguesa', shortName: 'Portuguesa', state: 'SP', tier: 'D' },
  { id: 'portuguesa-rj', name: 'Portuguesa-RJ', shortName: 'Portuguesa-RJ', state: 'RJ', tier: 'D' },
  { id: 'portuguesa-santista', name: 'Portuguesa Santista', shortName: 'Portuguesa Santista', state: 'SP', tier: 'state' },
  { id: 'potiguar', name: 'Potiguar de Mossoró', shortName: 'Potiguar', state: 'RN', tier: 'state' },
  { id: 'pouso-alegre', name: 'Pouso Alegre', shortName: 'Pouso Alegre', state: 'MG', tier: 'D' },
  { id: 'primavera-mt', name: 'Primavera-MT', shortName: 'Primavera-MT', state: 'MT', tier: 'state' },
  { id: 'primavera-sp', name: 'Primavera-SP', shortName: 'Primavera-SP', state: 'SP', tier: 'state' },
  { id: 'princesa-do-solimoes', name: 'Princesa do Solimões', shortName: 'Princesa do Solimões', state: 'AM', tier: 'state' },
  { id: 'progresso', name: 'Progresso', shortName: 'Progresso', state: 'RR', tier: 'state' },
  { id: 'pstc', name: 'PSTC', shortName: 'PSTC', state: 'PR', tier: 'state' },
  { id: 'real-ariquemes', name: 'Real Ariquemes', shortName: 'Real Ariquemes', state: 'RO', tier: 'state' },
  { id: 'real-brasilia', name: 'Real Brasília', shortName: 'Real Brasília', state: 'DF', tier: 'state' },
  { id: 'real-noroeste', name: 'Real Noroeste', shortName: 'Real Noroeste', state: 'ES', tier: 'state' },
  { id: 'bragantino', name: 'Red Bull Bragantino', shortName: 'Bragantino', state: 'SP', tier: 'A' },
  { id: 'remo', name: 'Remo', shortName: 'Remo', state: 'PA', tier: 'A' },
  { id: 'resende', name: 'Resende', shortName: 'Resende', state: 'RJ', tier: 'state' },
  { id: 'retro', name: 'Retrô', shortName: 'Retrô', state: 'PE', tier: 'state' },
  { id: 'rio-branco-ac', name: 'Rio Branco-AC', shortName: 'Rio Branco-AC', state: 'AC', tier: 'D' },
  { id: 'rio-branco-es', name: 'Rio Branco-ES', shortName: 'Rio Branco-ES', state: 'ES', tier: 'D' },
  { id: 'rio-branco-pr', name: 'Rio Branco-PR', shortName: 'Rio Branco-PR', state: 'PR', tier: 'state' },
  { id: 'rio-branco-vn', name: 'Rio Branco VN', shortName: 'Rio Branco VN', state: 'ES', tier: 'state' },
  { id: 'rio-claro', name: 'Rio Claro', shortName: 'Rio Claro', state: 'SP', tier: 'state' },
  { id: 'rio-negro-rr', name: 'Rio Negro-RR', shortName: 'Rio Negro-RR', state: 'RR', tier: 'state' },
  { id: 'river', name: 'River', shortName: 'River', state: 'PI', tier: 'D' },
  { id: 'rondoniense', name: 'Rondoniense', shortName: 'Rondoniense', state: 'RO', tier: 'state' },
  { id: 'salgueiro', name: 'Salgueiro', shortName: 'Salgueiro', state: 'PE', tier: 'state' },
  { id: 'samambaia', name: 'Samambaia', shortName: 'Samambaia', state: 'DF', tier: 'state' },
  { id: 'sampaio-correa', name: 'Sampaio Corrêa', shortName: 'Sampaio Corrêa', state: 'MA', tier: 'D' },
  { id: 'sampaio-correa-rj', name: 'Sampaio Corrêa-RJ', shortName: 'Sampaio Corrêa-RJ', state: 'RJ', tier: 'state' },
  { id: 'santa-cruz', name: 'Santa Cruz', shortName: 'Santa Cruz', state: 'PE', tier: 'C' },
  { id: 'santa-cruz-ac', name: 'Santa Cruz-AC', shortName: 'Santa Cruz-AC', state: 'AC', tier: 'state' },
  { id: 'santa-cruz-rn', name: 'Santa Cruz de Natal', shortName: 'Santa Cruz de Natal', state: 'RN', tier: 'state' },
  { id: 'santa-rosa', name: 'Santa Rosa', shortName: 'Santa Rosa', state: 'PA', tier: 'state' },
  { id: 'santana', name: 'Santana', shortName: 'Santana', state: 'AP', tier: 'state' },
  { id: 'santo-andre', name: 'Santo André', shortName: 'Santo André', state: 'SP', tier: 'state' },
  { id: 'santos', name: 'Santos', shortName: 'Santos', state: 'SP', tier: 'A' },
  { id: 'santos-ap', name: 'Santos-AP', shortName: 'Santos-AP', state: 'AP', tier: 'state' },
  { id: 'sao-bento', name: 'São Bento', shortName: 'São Bento', state: 'SP', tier: 'state' },
  { id: 'sao-bernardo', name: 'São Bernardo', shortName: 'São Bernardo', state: 'SP', tier: 'B' },
  { id: 'sao-caetano', name: 'São Caetano', shortName: 'São Caetano', state: 'SP', tier: 'state' },
  { id: 'sao-francisco-ac', name: 'São Francisco-AC', shortName: 'São Francisco-AC', state: 'AC', tier: 'state' },
  { id: 'sao-jose-rs', name: 'São José-RS', shortName: 'São José-RS', state: 'RS', tier: 'D' },
  { id: 'sao-joseense', name: 'São Joseense', shortName: 'São Joseense', state: 'PR', tier: 'state' },
  { id: 'sao-luiz', name: 'São Luiz', shortName: 'São Luiz', state: 'RS', tier: 'state' },
  { id: 'sao-paulo', name: 'São Paulo', shortName: 'São Paulo', state: 'SP', tier: 'A' },
  { id: 'sao-paulo-crystal', name: 'São Paulo Crystal', shortName: 'São Paulo Crystal', state: 'PB', tier: 'state' },
  { id: 'sao-raimundo-am', name: 'São Raimundo-AM', shortName: 'São Raimundo-AM', state: 'AM', tier: 'state' },
  { id: 'sao-raimundo-pa', name: 'São Raimundo-PA', shortName: 'São Raimundo-PA', state: 'PA', tier: 'state' },
  { id: 'sao-raimundo-rr', name: 'São Raimundo-RR', shortName: 'São Raimundo-RR', state: 'RR', tier: 'state' },
  { id: 'sergipe', name: 'Sergipe', shortName: 'Sergipe', state: 'SE', tier: 'D' },
  { id: 'serra', name: 'Serra', shortName: 'Serra', state: 'ES', tier: 'state' },
  { id: 'serra-branca', name: 'Serra Branca', shortName: 'Serra Branca', state: 'PB', tier: 'state' },
  { id: 'sertaozinho', name: 'Sertãozinho', shortName: 'Sertãozinho', state: 'SP', tier: 'state' },
  { id: 'sinop', name: 'Sinop', shortName: 'Sinop', state: 'MT', tier: 'state' },
  { id: 'sobradinho', name: 'Sobradinho', shortName: 'Sobradinho', state: 'DF', tier: 'state' },
  { id: 'sousa', name: 'Sousa', shortName: 'Sousa', state: 'PB', tier: 'D' },
  { id: 'sport', name: 'Sport', shortName: 'Sport', state: 'PE', tier: 'B' },
  { id: 'taruma', name: 'Tarumã', shortName: 'Tarumã', state: 'AM', tier: 'state' },
  { id: 'taubate', name: 'Taubaté', shortName: 'Taubaté', state: 'SP', tier: 'state' },
  { id: 'tirol', name: 'Tirol', shortName: 'Tirol', state: 'CE', tier: 'state' },
  { id: 'tocantinopolis', name: 'Tocantinópolis', shortName: 'Tocantinópolis', state: 'TO', tier: 'D' },
  { id: 'tombense', name: 'Tombense', shortName: 'Tombense', state: 'MG', tier: 'state' },
  { id: 'trem', name: 'Trem', shortName: 'Trem', state: 'AP', tier: 'D' },
  { id: 'treze', name: 'Treze', shortName: 'Treze', state: 'PB', tier: 'D' },
  { id: 'tuna-luso', name: 'Tuna Luso', shortName: 'Tuna Luso', state: 'PA', tier: 'D' },
  { id: 'tuntum', name: 'Tuntum', shortName: 'Tuntum', state: 'MA', tier: 'state' },
  { id: 'tupi', name: 'Tupi', shortName: 'Tupi', state: 'MG', tier: 'state' },
  { id: 'uberaba', name: 'Uberaba', shortName: 'Uberaba', state: 'MG', tier: 'state' },
  { id: 'uberlandia', name: 'Uberlândia', shortName: 'Uberlândia', state: 'MG', tier: 'D' },
  { id: 'uniao-cacoalense', name: 'União Cacoalense', shortName: 'União Cacoalense', state: 'RO', tier: 'state' },
  { id: 'uniao-rondonopolis', name: 'União Rondonópolis', shortName: 'União Rondonópolis', state: 'MT', tier: 'state' },
  { id: 'urt', name: 'URT', shortName: 'URT', state: 'MG', tier: 'state' },
  { id: 'vasco-ac', name: 'Vasco-AC', shortName: 'Vasco-AC', state: 'AC', tier: 'state' },
  { id: 'vasco', name: 'Vasco da Gama', shortName: 'Vasco', state: 'RJ', tier: 'A' },
  { id: 'velo-clube', name: 'Velo Clube', shortName: 'Velo Clube', state: 'SP', tier: 'D' },
  { id: 'viana', name: 'Viana', shortName: 'Viana', state: 'MA', tier: 'state' },
  { id: 'vila-nova', name: 'Vila Nova', shortName: 'Vila Nova', state: 'GO', tier: 'B' },
  { id: 'vilavelhense', name: 'Vilavelhense', shortName: 'Vilavelhense', state: 'ES', tier: 'state' },
  { id: 'villa-nova-mg', name: 'Villa Nova-MG', shortName: 'Villa Nova-MG', state: 'MG', tier: 'state' },
  { id: 'vitoria', name: 'Vitória', shortName: 'Vitória', state: 'BA', tier: 'A' },
  { id: 'vitoria-da-conquista', name: 'Vitória da Conquista', shortName: 'Vitória da Conquista', state: 'BA', tier: 'state' },
  { id: 'vitoria-das-tabocas', name: 'Vitória das Tabocas', shortName: 'Vitória das Tabocas', state: 'PE', tier: 'state' },
  { id: 'vitoria-es', name: 'Vitória-ES', shortName: 'Vitória-ES', state: 'ES', tier: 'state' },
  { id: 'volta-redonda', name: 'Volta Redonda', shortName: 'Volta Redonda', state: 'RJ', tier: 'C' },
  { id: 'votuporanguense', name: 'Votuporanguense', shortName: 'Votuporanguense', state: 'SP', tier: 'state' },
  { id: 'xv-de-piracicaba', name: 'XV de Piracicaba', shortName: 'XV de Piracicaba', state: 'SP', tier: 'state' },
  { id: 'ypiranga-ap', name: 'Ypiranga-AP', shortName: 'Ypiranga-AP', state: 'AP', tier: 'state' },
  { id: 'ypiranga-ba', name: 'Ypiranga-BA', shortName: 'Ypiranga-BA', state: 'BA', tier: 'state' },
  { id: 'ypiranga-rs', name: 'Ypiranga-RS', shortName: 'Ypiranga-RS', state: 'RS', tier: 'C' },
];

const TIER_RANK: Record<ClubTier, number> = { A: 0, B: 1, C: 2, D: 3, state: 4 }

// Lower case, no accents, and punctuation as spaces: "Atlético-MG" becomes "atletico mg".
export function normalizeClubText(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

interface ClubSearchEntry {
  club: Club
  name: string
  shortName: string
  words: string[]
}

const SEARCH_INDEX: ClubSearchEntry[] = CLUBS.map((club) => {
  const name = normalizeClubText(club.name)
  const shortName = normalizeClubText(club.shortName)
  const words = Array.from(new Set(`${name} ${shortName} ${club.state.toLowerCase()}`.split(' ')))
  return { club, name, shortName, words }
})

const CLUB_BY_ID = new Map(CLUBS.map((club) => [club.id, club]))

export function clubById(id: string | null | undefined): Club | null {
  return id ? CLUB_BY_ID.get(id) ?? null : null
}

// Returns the clubs that match the query, best match first.
// Each query word must start a word of the club name, the short name or the UF.
// A name that starts with the full query ranks first. Then the higher tier ranks first.
export function searchClubs(query: string, limit = 8): Club[] {
  const needle = normalizeClubText(query)
  if (!needle) return []
  const tokens = needle.split(' ')
  const matches: { club: Club; score: number }[] = []
  for (const entry of SEARCH_INDEX) {
    if (!tokens.every((token) => entry.words.some((word) => word.startsWith(token)))) continue
    const exact = entry.name === needle || entry.shortName === needle
    const prefix = entry.name.startsWith(needle) || entry.shortName.startsWith(needle)
    matches.push({ club: entry.club, score: exact ? 0 : prefix ? 1 : 2 })
  }
  matches.sort((a, b) =>
    a.score - b.score ||
    TIER_RANK[a.club.tier] - TIER_RANK[b.club.tier] ||
    a.club.name.localeCompare(b.club.name, 'pt-BR'))
  return matches.slice(0, limit).map((match) => match.club)
}
