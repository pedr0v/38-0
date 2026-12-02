import type { League, Mode } from './engine/sim'
import { fmtNum, L } from './i18n'
import { listText } from './listText'
import { memberRoomCompetitionsText, SOLO_LIBERTADORES_UPSELL_SURFACE, soloMemberCupNames } from './membershipCompetitions'
import type { MemberComparisonId } from './membershipPerks'
import type { MultiplayerCompetition } from './multiplayer'
import type { MultiplayerCreateTier } from '../supabase/functions/_shared/multiplayerCreateLock'

export function privateRoomInviteCopy(): string {
  return L(
    'Só quem cria a sala precisa ser membro. Seus amigos entram grátis pelo convite.',
    'Only the host needs a membership. Your friends join free with the invite.',
    'Solo quien crea la sala necesita ser miembro. Tus amigos entran gratis con la invitación.',
  )
}

export function membershipBenefitsCopy(): string {
  return L(
    'Zero anúncios, salas privadas com amigos, duas tentativas extras na Arena e uma no Desafio do Dia e borda de membro.',
    'Zero ads, private rooms with friends, two extra attempts in the Arena and one in the Daily Challenge, and a member frame.',
    'Cero anuncios, salas privadas con amigos, dos intentos extra en la Arena y uno en el Desafío del Día, y marco de miembro.',
  )
}

export type OfferVariantKey =
  | 'default'
  | 'multiplayer_competitions'
  | 'private_room'
  | 'daily_retry'
  | 'no_ads'
  | 'all_seasons'
  | 'member_cups'
  | 'rating_suggestion'

/** The top of the membership page. It tells the player why the page opened. */
export interface OfferVariant {
  /** A stable id. Analytics sends it as `offer_variant`. */
  key: OfferVariantKey
  /** The first line of the headline. */
  headline: string
  /** The last line of the headline. It completes the sentence, and the page paints it green. */
  accent: string
  /** The paragraph under the headline. */
  sub: string
}

// Each membership CTA sends a surface: the reason for the click. This map lists the contextual
// surfaces: a click on a locked feature. Each one opens the in-place offer with the headline of its
// variant. A generic surface (the header, the menu, the member band) is not in the map: it opens
// the membership page with the default offer. The Season Daily upsell ('daily') opens only for a
// members-only Season, so it gets the seasons offer and not the second-attempt offer. The automatic
// offer at the end of a free Daily Challenge run ('daily_retry_auto') has its own surface, so
// analytics can tell it from a click on the final-paper CTA ('daily_retry'). "Jogar de novo", the
// main action of that paper in the v2 arm of the test of this offer (src/memberOffer.ts), sends
// 'daily_retry_click'.
const OFFER_VARIANT_BY_SURFACE: ReadonlyMap<string, OfferVariantKey> = new Map([
  ['multiplayer_champions', 'multiplayer_competitions'],
  ['multiplayer_libertadores', 'multiplayer_competitions'],
  ['multiplayer_euro', 'multiplayer_competitions'],
  ['multiplayer_clubworldcup', 'multiplayer_competitions'],
  ['multiplayer_copaamerica', 'multiplayer_competitions'],
  ['multiplayer_private_room', 'private_room'],
  ['daily_retry', 'daily_retry'],
  ['daily_retry_auto', 'daily_retry'],
  ['daily_retry_click', 'daily_retry'],
  ['daily_retry_home', 'daily_retry'],
  ['ad_slot', 'no_ads'],
  ['filled_ad', 'no_ads'],
  ['daily', 'all_seasons'],
  ['draft', 'all_seasons'],
  ['squad_bank', 'all_seasons'],
  ['home_locked_mode', 'all_seasons'],
  [SOLO_LIBERTADORES_UPSELL_SURFACE, 'member_cups'],
  ['title_win', 'all_seasons'],
  ['multiplayer_rating_suggestion', 'rating_suggestion'],
])

/**
 * True when a membership CTA opens the in-place offer (a modal on desktop, a bottom sheet on
 * mobile): a contextual surface of the map above, clicked by a free player. A generic surface, an
 * unknown surface, a call without a surface, a member (the page sells the Patrono tier) and a CTA
 * on the membership page itself open the membership page.
 */
export function memberOfferOpens(
  surface: string | null | undefined,
  context: { paid: boolean; onMembershipPage: boolean },
): surface is string {
  return typeof surface === 'string' && OFFER_VARIANT_BY_SURFACE.has(surface)
    && !context.paid && !context.onMembershipPage
}

/** True for a surface that opens the second-attempt offer of the Daily Challenge. */
export function isDailyRetryOfferSurface(surface: string | null | undefined): boolean {
  return typeof surface === 'string' && OFFER_VARIANT_BY_SURFACE.get(surface) === 'daily_retry'
}

/** The three rows of `memberComparison()` the in-place offer lists under each headline. */
export const OFFER_GAINS: Readonly<Record<OfferVariantKey, readonly MemberComparisonId[]>> = {
  default: ['daily', 'rooms', 'ads'],
  multiplayer_competitions: ['competitions', 'rooms', 'ads'],
  private_room: ['competitions', 'daily', 'ads'],
  daily_retry: ['daily', 'arena', 'ads'],
  no_ads: ['ads', 'daily', 'draft'],
  all_seasons: ['seasons', 'draft', 'ads'],
  member_cups: ['cups', 'seasons', 'ads'],
  rating_suggestion: ['draft', 'daily', 'ads'],
}

/**
 * The membership CTA surface of a solo competition a free player cannot start. The Libertadores has
 * its own, so its lock is told apart from the other member modes of the Home.
 */
export function soloCompetitionUpsellSurface(league: League, mode: Mode): string {
  return league === 'libertadores' || mode === 'libertadores' ? SOLO_LIBERTADORES_UPSELL_SURFACE : 'home_locked_mode'
}

/** The membership CTA surface for the private-room lock. */
export const MULTIPLAYER_PRIVATE_ROOM_UPSELL_SURFACE = 'multiplayer_private_room'

/**
 * The membership CTA surface for a room competition that only a member can host. The offer page
 * reads it to name the locked competitions. It matches the surfaces of the Multiplayer lobby.
 */
export function multiplayerCompetitionUpsellSurface(competition: MultiplayerCompetition): string {
  if (competition === 'libertadores') return 'multiplayer_libertadores'
  if (competition === 'euro') return 'multiplayer_euro'
  if (competition === 'copaamerica') return 'multiplayer_copaamerica'
  if (competition === 'clubworldcup') return 'multiplayer_clubworldcup'
  // The competitions of season 7. Not in OFFER_VARIANT_BY_SURFACE on purpose: no in-place member
  // offer names them. While only a Patrono creates their rooms the lock sends the Patrono surface
  // below instead.
  if (competition === 'bundesliga') return 'multiplayer_bundesliga'
  if (competition === 'seriea') return 'multiplayer_seriea'
  if (competition === 'ligue1') return 'multiplayer_ligue1'
  if (competition === 'ligamx') return 'multiplayer_ligamx'
  if (competition === 'argentina') return 'multiplayer_argentina'
  if (competition === 'mls') return 'multiplayer_mls'
  if (competition === 'sudamericana') return 'multiplayer_sudamericana'
  return 'multiplayer_champions'
}

/**
 * The membership CTA surface of a room competition while only a Patrono creates its rooms
 * (src/multiplayerCreateLock.ts): `patron_multiplayer_<competition>`, a call for the Patrono tier
 * (`isPatronCallSurface` in patronOffer.ts). The click opens the membership page with its Patrono
 * section open and in view, for a free player and for a member alike: a member who lands on the top
 * of that page reads "you are a member" and finds no plan. It is never the in-place member offer,
 * which sells the membership: that does not create the room while the lock lasts.
 */
export function multiplayerCompetitionPatronUpsellSurface(competition: MultiplayerCompetition): string {
  return `patron_${multiplayerCompetitionUpsellSurface(competition)}`
}

/**
 * The membership CTA surface of a locked room competition, by the tier the player lacks
 * (multiplayerCreateMissingTier, multiplayerCreatePerkTier): the lock of the lobby, a chip of the
 * Home and a page of the Passport send the same surface for the same lock.
 */
export function multiplayerCreateUpsellSurface(competition: MultiplayerCompetition, tier: MultiplayerCreateTier): string {
  return tier === 'patron' ? multiplayerCompetitionPatronUpsellSurface(competition) : multiplayerCompetitionUpsellSurface(competition)
}

/**
 * The offer copy for the CTA surface that opened the membership page. The function reads the
 * active language, so call it during render. The copy names no price and no payment method,
 * because the native app shows it too (App Store guideline 3.1.1).
 */
export function offerVariantFor(surface: string | null | undefined): OfferVariant {
  const key = (surface && OFFER_VARIANT_BY_SURFACE.get(surface)) || 'default'
  switch (key) {
    case 'multiplayer_competitions':
      return {
        key,
        headline: memberRoomCompetitionsText(),
        accent: L('liberadas nas salas.', 'unlocked in your rooms.', 'liberadas en las salas.'),
        sub: privateRoomInviteCopy(),
      }
    case 'private_room':
      return {
        key,
        headline: L('Sala privada', 'A private room', 'Sala privada'),
        accent: L('só com quem você chamar.', 'only for the friends you invite.', 'solo con quien tú invites.'),
        sub: privateRoomInviteCopy(),
      }
    case 'daily_retry':
      return {
        key,
        headline: L('Segunda tentativa no Desafio do Dia.', 'A second Daily Challenge attempt.', 'Segundo intento en el Desafío del Día.'),
        accent: L('Hoje.', 'Today.', 'Hoy.'),
        sub: L(
          'Membro joga o Desafio do Dia 2 vezes. A primeira não encaixou? Monta outro time e tenta de novo. De quebra: zero anúncios, sala privada e +1 sorteio em todo draft.',
          'Members play the Daily Challenge twice. First run did not work out? Build another team and try again. Plus: zero ads, private rooms and +1 re-roll in every draft.',
          'Los miembros juegan el Desafío del Día 2 veces. ¿El primero no salió bien? Arma otro equipo y vuelve a intentarlo. Y además: cero anuncios, sala privada y +1 sorteo en cada draft.',
        ),
      }
    case 'no_ads':
      return {
        key,
        headline: L('Zero anúncios.', 'Zero ads.', 'Cero anuncios.'),
        accent: L('Só jogo.', 'Just the game.', 'Solo juego.'),
        sub: L(
          'Nenhum anúncio do sorteio ao apito final. E ainda +1 sorteio em todo draft e 2 chances no Desafio do Dia.',
          'No ads from the draft to the final whistle. Plus +1 re-roll in every draft and 2 Daily Challenge attempts.',
          'Ningún anuncio del sorteo al pitazo final. Y además +1 sorteo en cada draft y 2 intentos en el Desafío del Día.',
        ),
      }
    case 'all_seasons':
      return {
        key,
        headline: L('Todas as temporadas e elencos', 'Every season and every squad', 'Todas las temporadas y plantillas'),
        accent: L('liberados.', 'unlocked.', 'liberadas.'),
        sub: L(
          'Temporada Brasileira, Temporada Inglesa, Euro e o Banco de Elencos com todos os times. E +1 sorteio em todo draft.',
          'Brazilian Season, English Season, the Euro and the Squad Bank with every team. Plus +1 re-roll in every draft.',
          'Temporada Brasileña, Temporada Inglesa, la Euro y el Banco de Plantillas con todos los equipos. Y +1 sorteo en cada draft.',
        ),
      }
    case 'member_cups':
      return {
        key,
        // The cups a member starts in solo play now: Libertadores, Copa Sudamericana and Eurocopa.
        headline: listText(soloMemberCupNames()),
        accent: L('liberadas pra jogar sozinho.', 'unlocked for solo play.', 'liberadas para jugar solo.'),
        sub: L(
          'As copas de Membro, do sorteio à final. De quebra: zero anúncios, 2 chances no Desafio do Dia e +1 sorteio em todo draft.',
          'The member cups, from the draft to the final. Plus: zero ads, 2 Daily Challenge attempts and +1 re-roll in every draft.',
          'Las copas de Miembro, del sorteo a la final. Y además: cero anuncios, 2 intentos en el Desafío del Día y +1 sorteo en cada draft.',
        ),
      }
    case 'rating_suggestion':
      return {
        key,
        headline: L('Nota injusta?', 'Rating looks wrong?', '¿Nota injusta?'),
        accent: L('Manda a sua.', 'Send yours.', 'Manda la tuya.'),
        sub: L(
          'Membro sugere a nota dos craques direto do draft. De quebra: zero anúncios, 2 chances no Desafio do Dia e +1 sorteio em todo draft.',
          'Members suggest player ratings right from the draft. Plus: zero ads, 2 Daily Challenge attempts and +1 re-roll in every draft.',
          'Los miembros sugieren la nota de los cracks desde el draft. Y además: cero anuncios, 2 intentos en el Desafío del Día y +1 sorteo en cada draft.',
        ),
      }
    default:
      return {
        key: 'default',
        headline: L('Mais jogo.', 'More game.', 'Más juego.'),
        accent: L('Zero anúncios.', 'Zero ads.', 'Cero anuncios.'),
        sub: L(
          'Joga sem interrupções. Ganha duas tentativas a mais na Arena e uma no Desafio do Dia, cria salas privadas pra jogar com os amigos e entra com a borda de membro.',
          'Play without interruptions. Get two extra attempts in the Arena and one in the Daily Challenge, host private rooms with friends and stand out with your member frame.',
          'Juega sin interrupciones. Gana dos intentos extra en la Arena y uno en el Desafío del Día, crea salas privadas con amigos y destaca con tu marco de miembro.',
        ),
      }
  }
}

/** The line under a second-attempt call of the Daily Challenge: the Home and the final paper. */
export function dailyRetryCallCopy(): string {
  return L(
    'Membro joga o desafio de novo hoje, com outro time.',
    'Members play the challenge again today, with another team.',
    'Los miembros juegan el desafío otra vez hoy, con otro equipo.',
  )
}

/** The second-attempt offer of the v2 arm: the same fields, and the line with the player's score. */
export interface DailyRetryOfferV2 extends OfferVariant {
  /** "Você fez N pontos. Dá pra fazer melhor." Null where the screen has no finished run. */
  score: string | null
}

/**
 * The second-attempt offer in the v2 arm of its test (`daily_retry_offer_v2`, src/memberOffer.ts).
 * The headline asks what the player wants, and the paragraph states the rule as it is: a member
 * plays the Daily Challenge twice a day. `points` are the points of the run that just ended (3 for
 * a win, 1 for a draw), when the offer opens over one. Like every offer copy, it names no price.
 */
export function dailyRetryOfferV2Copy(points?: number | null): DailyRetryOfferV2 {
  const n = typeof points === 'number' && Number.isFinite(points) ? points : null
  return {
    key: 'daily_retry',
    headline: L('Quer tentar o Desafio de hoje', "Want to try today's Challenge", '¿Quieres intentar el Desafío de hoy'),
    accent: L('de novo?', 'again?', 'otra vez?'),
    score: n === null
      ? null
      : L(
          `Você fez ${n} ${n === 1 ? 'ponto' : 'pontos'}. Dá pra fazer melhor.`,
          `You scored ${n} ${n === 1 ? 'point' : 'points'}. You can do better.`,
          `Hiciste ${n} ${n === 1 ? 'punto' : 'puntos'}. Puedes hacerlo mejor.`,
        ),
    sub: L(
      'Membro joga o Desafio do Dia 2 vezes por dia, com zero anúncios e sala privada.',
      'Members play the Daily Challenge twice a day, with zero ads and private rooms.',
      'Los miembros juegan el Desafío del Día 2 veces al día, con cero anuncios y sala privada.',
    ),
  }
}

/** The display size of an offer headline. The longer the text, the smaller the type. */
export function offerHeadlineSize(offer: OfferVariant): 'xl' | 'l' | 'm' {
  const length = offer.headline.length + offer.accent.length
  return length <= 26 ? 'xl' : length <= 48 ? 'l' : 'm'
}

/** The social-proof line. `count` comes from `public_member_count()`. */
export function memberCountCopy(count: number): string {
  const n = fmtNum(count)
  return count === 1
    ? L(`${n} membro no clube`, `${n} member in the club`, `${n} miembro en el club`)
    : L(`${n} membros no clube`, `${n} members in the club`, `${n} miembros en el club`)
}

/** The price reference that replaces the lifetime band while no promo is open. It has no button. */
export function lifetimeAnchorCopy(price: string): string {
  return L(`Vitalício: ${price}, paga uma vez`, `Lifetime: ${price}, pay once`, `Vitalicio: ${price}, pagas una vez`)
}

/**
 * Inside the apps, the line for a subscription made on the website. It only states why the plan
 * does not change here. It names no place to change it: no browser, no site, no account page and no
 * link, because pointing at a purchase outside the store is steering (App Store guidelines 3.1.1 and
 * 3.1.3, Google Play payments policy). Text decided by the lead on t_1d068815; it replaces the
 * t_ef74ae7d text, which sent the player to the browser.
 */
export function outsideAppSubscriptionCopy(): string {
  return L(
    'Sua assinatura foi feita fora do app, então o plano não pode ser mudado por aqui.',
    "Your subscription was made outside the app, so its plan can't be changed here.",
    'Tu suscripción se hizo fuera de la app, así que el plan no se puede cambiar aquí.',
  )
}

/**
 * The surfaces of the calls for the Patrono tier a member reads outside the plans page: the account
 * drawer and "Minha assinatura". Neither sells nor prints a price; both open the plans page, and a
 * surface that starts with `patron_` lands there on the Patrono section, the one place that sells it.
 */
export const PATRON_ACCOUNT_DRAWER_SURFACE = 'patron_account_drawer'
export const PATRON_SUBSCRIPTION_PAGE_SURFACE = 'patron_subscription_page'

/** What the Patrono tier adds, in one line with no price: the apps may show it too. */
export function patronCallCopy(): string {
  return L(
    'Escudo e estádio do seu clube, entrada na sala, molduras animadas e o selo PATRONO.',
    'Your club crest and stadium, a room entrance, animated frames and the PATRON badge.',
    'Escudo y estadio de tu club, entrada a la sala, marcos animados y el sello PATRONO.',
  )
}

/** The button under that line: it leads to the Patrono card of the plans page. */
export function seePatronLabel(): string {
  return L('Ver o Patrono →', 'See Patron →', 'Ver el Patrono →')
}

/** The reduced Patrono prices of a lifetime member (`patron-*-lifetime-member`), without a number. */
export function lifetimeMemberPatronCopy(): string {
  return L('Membro vitalício paga menos no Patrono.', 'A lifetime member pays less for Patron.', 'Un miembro vitalicio paga menos por el Patrono.')
}
