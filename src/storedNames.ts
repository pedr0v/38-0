import type { TeamInfo } from './engine/team'
import { L, teamLabel, teamLabelLocalized } from './i18n'

// The engine stores the name of an opponent and the notices of a match in the language the match
// was played in, and saves keep them. The screens read the stored text in any of the three
// languages and write it again in the current one.

// The nations of NATION_NAMES (src/i18n.ts, an input of the engine fingerprint, does not export it).
const NATIONS = [
  'Algeria', 'Argentina', 'Australia', 'Austria', 'Belgium', 'Bosnia and Herzegovina', 'Brazil', 'Bulgaria',
  'Cameroon', 'Canada', 'Cape Verde', 'Chile', 'Colombia', 'Costa Rica', 'Croatia', 'Curacao', 'Czechia',
  'Czechoslovakia', 'DR Congo', 'Denmark', 'Ecuador', 'Egypt', 'England', 'France', 'Germany', 'Ghana', 'Haiti',
  'Hungary', 'Iceland', 'Iran', 'Iraq', 'Italy', 'Ivory Coast', 'Japan', 'Jordan', 'Mexico', 'Morocco',
  'Netherlands', 'New Zealand', 'Nigeria', 'North Korea', 'Northern Ireland', 'Norway', 'Panama', 'Paraguay',
  'Peru', 'Poland', 'Portugal', 'Qatar', 'Republic of Ireland', 'Romania', 'Saudi Arabia', 'Scotland', 'Senegal',
  'South Africa', 'South Korea', 'Soviet Union', 'Spain', 'Sweden', 'Switzerland', 'Tunisia', 'Turkey', 'Ukraine',
  'United States', 'Uruguay', 'Uzbekistan', 'Wales', 'West Germany', 'Yugoslavia',
]
const NATION_BY_NAME = new Map(
  NATIONS.flatMap((nation) => Object.values(teamLabelLocalized(nation, 2026)).map((name) => [name, nation] as const)),
)

/** The name of a team in the current language: a nation is translated, a club and the player's own team are not. */
export function teamDisplayName(team: Pick<TeamInfo, 'name' | 'isUser'>): string {
  if (team.isUser) return team.name
  const [, name, year] = /^(.*?)(?: (\d{4}))?$/.exec(team.name) ?? []
  const nation = NATION_BY_NAME.get(name)
  return nation ? teamLabel(nation, year ? Number(year) : 2026) : team.name
}

// Every notice a match can store, as [pt, en, es]: {a} and {b} are players, {n} is a number.
const NOTICES: readonly (readonly [string, string, string])[] = [
  // Penalties (engine/penalties.ts)
  ['PÊNALTI! {a} ajeita a bola...', 'PENALTY! {a} places the ball...', '¡PENAL! {a} acomoda la pelota...'],
  ['{a} bate... GOOOOOL!', '{a} steps up... GOOOAL!', '{a} le pega... ¡GOOOOL!'],
  ['{a} bate... PERDEEEU!', '{a} steps up... MISSES!', '{a} le pega... ¡FALLÓ!'],
  ['PÊNALTI CONTRA! {a} vai pra bola...', 'PENALTY AGAINST! {a} steps up...', '¡PENAL EN CONTRA! {a} va al balón...'],
  ['{a} bate... gol deles.', '{a} strikes... they score.', '{a} remata... gol de ellos.'],
  ['{a} bate... {b} DEFENDE!', '{a} strikes... {b} SAVES!', '{a} remata... ¡{b} ATAJA!'],
  ['{a} bate... PRA FORA!', '{a} strikes... WIDE!', '{a} remata... ¡AFUERA!'],
  // Cards, injuries and returns of a manager match (engine/roster.ts)
  ['{a} cumpriu a suspensão e está de volta', '{a} has served the suspension and is back', '{a} cumplió la suspensión y está de vuelta'],
  ['{a} se recuperou — à disposição, mas sem ritmo (⚡50)', '{a} is fit again — available, but short of match sharpness (⚡50)', '{a} se recuperó — disponible, pero sin ritmo de juego (⚡50)'],
  ['{a} amarelado — é o 3º, tá suspenso do próximo jogo', '{a} booked — his 3rd, suspended for the next game', '{a} amonestado — es la 3ª, queda suspendido para el próximo partido'],
  ['{a} amarelado ({n}/3)', '{a} booked ({n}/3)', '{a} amonestado ({n}/3)'],
  ['{a} EXPULSO! Suspensão automática de 1 jogo — e o time termina com um a menos', '{a} SENT OFF! Automatic one-game ban — and the team finishes a man down', '{a} EXPULSADO! Suspensión automática de 1 partido — y el equipo termina con uno menos'],
  ['{a} EXPULSO por agressão — um a menos agora, e o STJD aplicou {n} jogos de gancho', '{a} SENT OFF for violent conduct — a man down now, and the panel handed him a {n}-game ban', '{a} EXPULSADO por agresión — uno menos ahora, y el tribunal le impuso {n} partidos de sanción'],
  ['{a} sentiu e saiu de maca (1 jogo de DM)', '{a} pulled up and went off injured (1 game out)', '{a} se resintió y salió en camilla (1 partido de baja)'],
  ['{a} sentiu e saiu de maca ({n} jogos de DM)', '{a} pulled up and went off injured ({n} games out)', '{a} se resintió y salió en camilla ({n} partidos de baja)'],
  ['{a} sentiu e saiu de maca — entra {b} (1 jogo de DM)', '{a} pulled up and went off injured — {b} comes on (1 game out)', '{a} se resintió y salió en camilla — entra {b} (1 partido de baja)'],
  ['{a} sentiu e saiu de maca — entra {b} ({n} jogos de DM)', '{a} pulled up and went off injured — {b} comes on ({n} games out)', '{a} se resintió y salió en camilla — entra {b} ({n} partidos de baja)'],
  // The arrest of Bruno (engine/season.ts; a manager match stores it in Portuguese only)
  ['INACREDITÁVEL: a polícia entra em campo e leva o goleiro Bruno PRESO em pleno jogo. Fora da temporada.', 'UNBELIEVABLE: the police walk onto the pitch and ARREST goalkeeper Bruno mid-match. Out for the season.', 'INCREÍBLE: la policía entra a la cancha y se lleva al portero Bruno DETENIDO a media cancha. Fuera de la temporada.'],
  ['Entra Marcelo Lomba no gol — e fica com a camisa 1 pelo resto da campanha.', 'Marcelo Lomba comes on in goal — and keeps the number 1 shirt for the rest of the campaign.', 'Entra Marcelo Lomba al arco — y se queda con el dorsal 1 por el resto de la campaña.'],
  ['Marcelo Lomba chega como contratação de emergência e entra pro elenco.', 'Marcelo Lomba arrives as an emergency signing and joins the squad.', 'Marcelo Lomba llega como fichaje de emergencia y se suma a la plantilla.'],
]
const NOTICE_PATTERNS = NOTICES.map((notice) => notice.map((text) => new RegExp(
  `^${text.replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace(/\{([abn])\}/g, (_, key) => key === 'n' ? '(?<n>\\d+)' : `(?<${key}>.+?)`)}$`,
)))

/** The text of a match notice in the current language. A text it does not know is shown as it was stored. */
export function noticeDisplayText(text: string): string {
  for (const [index, patterns] of NOTICE_PATTERNS.entries()) {
    const found = patterns.map((pattern) => pattern.exec(text)).find(Boolean)
    if (found) return L(...NOTICES[index]).replace(/\{([abn])\}/g, (_, key: string) => found.groups![key])
  }
  return text
}
