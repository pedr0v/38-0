import { entranceLabels, entranceSectionLabel } from './clubEntrance'
import { clubTitle } from './clubTitle'
import { fmtNum, L } from './i18n'
import { listText } from './listText'
import {
  memberCupsRuleIsOn,
  memberRoomCompetitionsShortText,
  memberRoomCompetitionsText,
  patronLaunchRoomsText,
  soloMemberCupNames,
} from './membershipCompetitions'
import { MULTIPLAYER_DAILY_ATTEMPT_LIMIT, MULTIPLAYER_DAILY_MEMBER_ATTEMPT_LIMIT } from './multiplayerDaily'
import { MULTIPLAYER_LEAGUE_MEMBERS_PER_LEAGUE } from './multiplayerLeagues'
import { MULTIPLAYER_PATRON_FRAMES, multiplayerPatronFrameLabel } from './multiplayerMedals'
import { patronMonthlyGiftOn } from './patronGift'
import { latestPatronSeasonFrameSet } from './patronSeasonFrames'
import { weekendChampionPix } from './weekendLeague'
import { weekendLeagueName } from './weekendLeagueName'

// One perk list per tier. The Membro card, the Patrono card and the account modal read this file.
// Never restate a perk in a screen: change the text here and every surface follows.

export interface MembershipPerk {
  id: string
  text: string
}

export function memberPerks(): MembershipPerk[] {
  return [
    // The app calls a draft re-roll a "sorteio" everywhere. Keep that one term here too.
    { id: 'reroll', text: L('+1 sorteio em todo draft', '+1 re-roll in every draft', '+1 sorteo en cada draft') },
    { id: 'ads', text: L('Zero anúncios, do sorteio ao apito final', 'Zero ads, from the draft to the final whistle', 'Cero anuncios, del sorteo al pitazo final') },
    { id: 'daily', text: L('2 chances no Desafio do Dia', '2 Daily Challenge attempts', '2 intentos en el Desafío del Día') },
    { id: 'frames', text: L('Molduras de membro no multiplayer', 'Member frames in multiplayer', 'Marcos de miembro en multijugador') },
    { id: 'themes', text: L('Temas de perfil Gold, Neon e Aurora', 'Gold, Neon and Aurora profile themes', 'Temas de perfil Gold, Neon y Aurora') },
    { id: 'competitions', text: L('Competições de membro na Arena', 'Member competitions in the Arena', 'Competiciones de miembro en la Arena') },
    // From the start of season 7 the Libertadores is a member cup in solo play, with the Copa
    // Sudamericana and the Eurocopa (competitionAccess in src/entitlements.ts).
    ...(memberCupsRuleIsOn() ? [{ id: 'cups', text: `${listText(soloMemberCupNames())} ${L('pra jogar sozinho', 'in solo play', 'para jugar solo')}` }] : []),
    { id: 'rooms', text: L('Salas privadas; os amigos entram grátis', 'Private rooms; friends join free', 'Salas privadas; los amigos entran gratis') },
  ]
}

/** The member offer in one short line, for the menu and other tight spaces. */
export function memberPerksShortLine(): string {
  return L(
    '2 desafios/dia · sala privada · zero anúncios',
    '2 challenges/day · private rooms · zero ads',
    '2 desafíos/día · sala privada · cero anuncios',
  )
}

/** One headline perk of the membership page: a short title and one line of detail. */
export interface MemberHighlight {
  id: 'ads' | 'daily' | 'rooms' | 'competitions' | 'seasons' | 'reroll'
  title: string
  detail: string
}

/** The six headline perks of the membership page, in the order of the page grid. */
export function memberHighlights(): MemberHighlight[] {
  return [
    { id: 'ads', title: L('Zero anúncios', 'Zero ads', 'Cero anuncios'), detail: L('Do sorteio ao apito final.', 'From the draft to the final whistle.', 'Del sorteo al pitazo final.') },
    { id: 'daily', title: L('2× Desafio do Dia', '2× Daily Challenge', '2× Desafío del Día'), detail: L('E +2 tentativas na Arena.', 'Plus +2 Arena attempts.', 'Y +2 intentos en la Arena.') },
    { id: 'rooms', title: L('Sala privada', 'Private rooms', 'Sala privada'), detail: L('Amigos entram grátis pelo convite.', 'Friends join free with the invite.', 'Tus amigos entran gratis con la invitación.') },
    // "Every" is not true while a launch lock leaves some rooms to the Patrono (season 7).
    {
      id: 'competitions',
      title: patronLaunchRoomsText()
        ? L('Mais competições nas salas', 'More competitions in your rooms', 'Más competiciones en las salas')
        : L('Todas as competições nas salas', 'Every competition in your rooms', 'Todas las competiciones en las salas'),
      detail: `${memberRoomCompetitionsText()}.`,
    },
    { id: 'seasons', title: L('Temporadas completas', 'Full seasons', 'Temporadas completas'), detail: L('Brasileira e Inglesa, do primeiro ao último jogo.', 'Brazilian and English, from the first match to the last.', 'Brasileña e Inglesa, del primer al último partido.') },
    { id: 'reroll', title: L('+1 sorteio', '+1 re-roll', '+1 sorteo'), detail: L('Em todo draft.', 'In every draft.', 'En cada draft.') },
  ]
}

export type MemberComparisonId = 'daily' | 'arena' | 'rooms' | 'competitions' | 'cups' | 'seasons' | 'draft' | 'profile' | 'ads'

/** One row of the free-versus-member table. */
export interface MemberComparisonRow {
  id: MemberComparisonId
  feature: string
  free: string
  member: string
}

/**
 * The free-versus-member table. The membership page prints every row; the in-place offer picks
 * three rows. The server enforces each limit; the numbers come from the same constants. Every cell
 * goes through L(), because the native build renames the competitions inside L().
 *
 * The row of the solo cups follows the rule of season 7 by its date (src/membershipCompetitions.ts):
 * it is there from the moment the Libertadores is a member cup.
 */
export function memberComparison(): MemberComparisonRow[] {
  return [
    { id: 'daily', feature: L('Desafio do Dia', 'Daily Challenge', 'Desafío del Día'), free: L('1 tentativa', '1 attempt', '1 intento'), member: L('2 tentativas', '2 attempts', '2 intentos') },
    { id: 'arena', feature: L('Arena', 'Arena', 'Arena'), free: L(`${MULTIPLAYER_DAILY_ATTEMPT_LIMIT} por dia`, `${MULTIPLAYER_DAILY_ATTEMPT_LIMIT} a day`, `${MULTIPLAYER_DAILY_ATTEMPT_LIMIT} al día`), member: L(`${MULTIPLAYER_DAILY_MEMBER_ATTEMPT_LIMIT} por dia`, `${MULTIPLAYER_DAILY_MEMBER_ATTEMPT_LIMIT} a day`, `${MULTIPLAYER_DAILY_MEMBER_ATTEMPT_LIMIT} al día`) },
    { id: 'rooms', feature: L('Multiplayer', 'Multiplayer', 'Multijugador'), free: L('salas públicas', 'public rooms', 'salas públicas'), member: L('+ salas privadas', '+ private rooms', '+ salas privadas') },
    { id: 'competitions', feature: L('Salas que você cria', 'Rooms you host', 'Salas que creas'), free: L('Copa do Mundo, Brasileirão, Premier League', 'World Cup, Brasileirão, Premier League', 'Mundial, Brasileirão, Premier League'), member: memberRoomCompetitionsShortText() },
    ...(memberCupsRuleIsOn() ? [{
      id: 'cups' as const,
      feature: L('Copas pra jogar sozinho', 'Solo cups', 'Copas para jugar solo'),
      free: L('Copa do Mundo, Champions League, Copa do Brasil…', 'World Cup, Champions League, Copa do Brasil…', 'Copa del Mundo, Champions League, Copa do Brasil…'),
      member: `+ ${soloMemberCupNames().join(', ')}`,
    }] : []),
    { id: 'seasons', feature: L('Temporadas completas', 'Full seasons', 'Temporadas completas'), free: L('—', '—', '—'), member: L('Brasileira e Inglesa', 'Brazilian and English', 'Brasileña e Inglesa') },
    { id: 'draft', feature: L('Draft', 'Draft', 'Draft'), free: L('sorteio padrão', 'standard re-rolls', 'sorteo estándar'), member: L('+1 sorteio', '+1 re-roll', '+1 sorteo') },
    { id: 'profile', feature: L('Perfil', 'Profile', 'Perfil'), free: L('padrão', 'standard', 'estándar'), member: L('moldura e temas de membro', 'member frame and themes', 'marco y temas de miembro') },
    { id: 'ads', feature: L('Anúncios', 'Ads', 'Anuncios'), free: L('sim', 'yes', 'sí'), member: L('zero', 'none', 'cero') },
  ]
}

/** The six animated frames, named exactly as the player sees them on the player page. */
export function patronFrameNames(): string {
  return MULTIPLAYER_PATRON_FRAMES.map((frame) => multiplayerPatronFrameLabel(frame.key)).join(', ')
}

/**
 * The season frames line: how many frames the newest set has and its season, from the data of the
 * sets (src/data/patronSeasonFrames.json). Null while no set exists.
 */
function seasonFramesPerk(): MembershipPerk | null {
  const set = latestPatronSeasonFrameSet()
  if (!set) return null
  const count = set.frames.length
  return {
    id: 'season-frames',
    text: L(
      `Molduras exclusivas de cada temporada, pra colecionar: ${count} novas na temporada ${set.season}`,
      `Exclusive frames every season, to collect: ${count} new in season ${set.season}`,
      `Marcos exclusivos de cada temporada, para coleccionar: ${count} nuevos en la temporada ${set.season}`,
    ),
  }
}

/**
 * The Patrono card and the Patrono's own list in the account modal. What a player wears and shows
 * comes first: crest, kit, stadium and entrance. The private league follows them: only a Patrono
 * creates one, and its size comes from the league limits. Then come the career statistics screen
 * and the Daily streak shield. The Weekend League line exists only
 * where the Pix does: `weekendChampionPix` answers null inside the store apps. It names no amount, because the
 * Pix changes with the edition and with the tier of the champion. The monthly gift line is a website
 * line too (`patronMonthlyGiftOn`): the apps show no gift.
 */
export function patronPerks(): MembershipPerk[] {
  const legend = clubTitle('legend')
  const founder = clubTitle('founder')
  // Every entrance by the name the profile customizer prints; "none" comes first there.
  const entrances = entranceLabels().slice(1).map((name) => name.toLowerCase())
  const entranceCount = fmtNum(entrances.length)
  const firstEntrances = entrances.slice(0, -1).join(', ')
  const lastEntrance = entrances[entrances.length - 1]
  const league = weekendLeagueName()
  const launchRooms = patronLaunchRoomsText()
  const leagueSeats = fmtNum(MULTIPLAYER_LEAGUE_MEMBERS_PER_LEAGUE)
  const seasonFrames = seasonFramesPerk()
  return [
    { id: 'all-member', text: L('Tudo que o Membro tem', 'Everything the Member gets', 'Todo lo que tiene el Miembro') },
    { id: 'crest', text: L('Escudo e cores do seu clube na sala, no placar e no perfil', 'Your club crest and colors in rooms, on scoreboards and on your profile', 'Escudo y colores de tu club en la sala, el marcador y el perfil') },
    { id: 'kits', text: L('Uniforme do clube: modelo da camisa e cores à sua escolha', 'Club kit: pick the shirt design and its colors', 'Uniforme del club: elige el modelo de la camiseta y sus colores') },
    { id: 'stadium', text: L('Estádio próprio: nome e gramado na transmissão quando você é o mandante', 'Your own stadium: its name and pitch in the broadcast when you play at home', 'Estadio propio: nombre y césped en la transmisión cuando juegas de local') },
    { id: 'entrance', text: `${entranceSectionLabel()}, ${L(`${entranceCount} à escolha: ${firstEntrances} ou ${lastEntrance}`, `${entranceCount} to choose from: ${firstEntrances} or ${lastEntrance}`, `${entranceCount} para elegir: ${firstEntrances} o ${lastEntrance}`)}` },
    { id: 'leagues', text: L(`Liga privada de ${leagueSeats} vagas: você cria, os amigos entram grátis`, `A private league with ${leagueSeats} spots: you create it, friends join free`, `Liga privada de ${leagueSeats} lugares: tú la creas, los amigos entran gratis`) },
    { id: 'career-stats', text: L('Estatísticas de carreira: aproveitamento por competição, melhores drafts, títulos e confrontos', 'Career stats: points won per competition, best drafts, titles and head-to-heads', 'Estadísticas de carrera: rendimiento por competición, mejores drafts, títulos y enfrentamientos') },
    { id: 'daily-archive', text: L('Arquivo de Desafios: jogue qualquer Desafio do Dia antigo, sem ranking', 'Challenge archive: play any past Daily Challenge, no ranking', 'Archivo de Desafíos: juega cualquier Desafío del Día anterior, sin ranking') },
    { id: 'daily-rematch', text: L('Revanche com um amigo: desafie um amigo no draft do seu Desafio do Dia, com o resultado só entre vocês', 'Rematch with a friend: challenge a friend on your Daily Challenge draft, with the result between the two of you', 'Revancha con un amigo: reta a un amigo en el draft de tu Desafío del Día, con el resultado solo entre ustedes') },
    { id: 'free-draft', text: L('Draft livre (treino): monte qualquer time, sem sorteio, e simule', 'Free draft (practice): build any team, no draw, and simulate', 'Draft libre (práctica): arma cualquier equipo, sin sorteo, y simula') },
    { id: 'streak-shield', text: L('Proteção da sequência: 1 dia por semana sem perder a sequência do Desafio do Dia', 'Streak shield: miss 1 day a week and keep your Daily Challenge streak', 'Protección de racha: 1 día por semana sin perder tu racha del Desafío del Día') },
    { id: 'patron-frames', text: L(`6 molduras animadas exclusivas: ${patronFrameNames()}`, `6 exclusive animated frames: ${patronFrameNames()}`, `6 marcos animados exclusivos: ${patronFrameNames()}`) },
    // The season frames stay with the account after the Patrono ends, so they follow the animated six.
    ...(seasonFrames ? [seasonFrames] : []),
    { id: 'free-loadout', text: L('Moldura livre + medalha livre no perfil', 'Free frame + free medal on your profile', 'Marco libre + medalla libre en el perfil') },
    { id: 'badge', text: L('Selo PATRONO ao lado do seu nick', 'PATRON badge next to your nickname', 'Sello PATRONO junto a tu nick') },
    { id: 'titles', text: L(`Títulos ${legend} e ${founder} no seu card`, `${legend} and ${founder} titles on your card`, `Títulos ${legend} y ${founder} en tu tarjeta`) },
    // Free time for a friend, once per calendar month (migration 0219). Website only: one switch keeps it out of the apps.
    ...(patronMonthlyGiftOn() ? [{ id: 'monthly-gift', text: L('Todo mês, 1 mês de Membro pra presentear um amigo', 'Every month, 1 month of Member to gift a friend', 'Cada mes, 1 mes de Miembro para regalar a un amigo') }] : []),
    { id: 'hd-card', text: L('Card da campanha em alta qualidade e sem marca d\'água, pra compartilhar', 'Campaign card in high quality with no watermark, ready to share', 'Tarjeta de la campaña en alta calidad y sin marca de agua, para compartir') },
    ...(weekendChampionPix(null) == null ? [] : [{ id: 'weekend-pix', text: L(`Prêmio em Pix na ${league}`, `Pix prize in the ${league}`, `Premio por Pix en la ${league}`) }]),
    // The launch rule of a season: while it lasts, only a Patrono creates the rooms of the
    // competitions that arrive with it (src/multiplayerCreateLock.ts). No line outside that time.
    ...(launchRooms ? [{ id: 'launch-rooms', text: L(`Criar salas nesta temporada: ${launchRooms}`, `Host this season's rooms: ${launchRooms}`, `Crear salas esta temporada: ${launchRooms}`) }] : []),
  ]
}

/**
 * The honest paragraph about money. The owner wrote the direction: the membership alone does not
 * pay the bill, the Patrono tier covers the rest, and it buys identity, not power.
 */
export function membershipCostCopy(): string {
  return L(
    'O 38-0 é um projeto independente. A mensalidade de Membro paga boa parte do jogo, mas não fecha a conta dos servidores, do multiplayer e do Desafio do Dia. O Patrono existe pra cobrir essa diferença — e leva de volta identidade, não vantagem: escudo e estádio do seu clube, entrada na sala, molduras animadas e o selo PATRONO.',
    '38-0 is an independent project. The Member fee pays for a good part of the game, but it does not cover the servers, the multiplayer and the Daily Challenge. The Patron tier exists to close that gap — and it gives back identity, not advantage: your club crest and stadium, a room entrance, animated frames and the PATRON badge.',
    '38-0 es un proyecto independiente. La cuota de Miembro paga buena parte del juego, pero no cubre los servidores, el multijugador y el Desafío del Día. El Patrono existe para cerrar esa diferencia — y recibe identidad, no ventaja: escudo y estadio de tu club, entrada a la sala, marcos animados y el sello PATRONO.',
  )
}
