// Which competitions each tier opens now, for the texts that sell the tiers: the offers of
// src/membershipCopy.ts and the perk lists and the comparison table of src/membershipPerks.ts.
//
// The lists follow the rules, with their dates, so a text is true on the day it is read:
// - solo play: competitionAccess (src/entitlements.ts). From the start of season 7 the Libertadores
//   is a member cup, with the Copa Sudamericana and the Eurocopa;
// - rooms: the member list of createRoom (multiplayerCompetitionRequiresMemberToCreate) and the
//   launch lock on the creation of a room (src/multiplayerCreateLock.ts). During season 7 only a
//   Patrono creates a room of the Copa Sudamericana and of the six new leagues. The Libertadores is
//   not one of them: a member creates its rooms in every season, so the membership names it.
import {
  isAmericasLeagueMultiplayerCompetition,
} from '../supabase/functions/_shared/multiplayerAmericasLeagues'
import { isEuropeanLeagueMultiplayerCompetition } from '../supabase/functions/_shared/multiplayerEuropeanLeagues'
import { leagueIsLive } from './competitionLaunch'
import { competitionAccess, libertadoresIsMemberCup } from './entitlements'
import { L } from './i18n'
import { listText } from './listText'
import { multiplayerCompetitionLabel, type MultiplayerCompetition } from './multiplayer'
import { patronLockedMultiplayerCompetitions } from './multiplayerCreateLock'
import { serverNow } from './serverClock'
import { soloCompetitions } from './soloCompetitions'

/**
 * The membership CTA surface of the solo Libertadores lock: the card of the Home, the start of a
 * new campaign and "play again" at the end of one. It opens the in-place member offer and is the
 * `source` of the click in `membership_cta_events`.
 */
export const SOLO_LIBERTADORES_UPSELL_SURFACE = 'solo_libertadores'

/** The new rule of the cups is on: the Libertadores is a member cup in solo play (server clock). */
export function memberCupsRuleIsOn(): boolean {
  return libertadoresIsMemberCup(serverNow())
}

/**
 * The cups only a member starts in solo play now, by the names of their Home cards and in the order
 * of the Home grid. The two full Seasons are a benefit of their own and are not in the list.
 */
export function soloMemberCupNames(): string[] {
  // competitionAccess takes the device clock and moves it to the server clock itself.
  const deviceNow = Date.now()
  return soloCompetitions()
    .filter((entry) => entry.mode !== 'season' && competitionAccess(entry.league, entry.mode, false, deviceNow).requiresMembership)
    .map((entry) => entry.name)
}

/**
 * The room competitions a membership lets a player create, as the offers name them. No launch lock
 * holds any of them (tests/multiplayer-create-lock.test.ts): a member creates each one now.
 */
export function memberRoomCompetitionsText(): string {
  return L(
    'Champions, Libertadores, Euro, Mundial de Clubes e Copa América',
    'Champions, Libertadores, Euro, Club World Cup and Copa América',
    'Champions, Libertadores, Euro, Mundial de Clubes y Copa América',
  )
}

/** The short form of the list above, for the cell of the comparison table. */
export function memberRoomCompetitionsShortText(): string {
  return L('+ Champions, Libertadores…', '+ Champions, Libertadores…', '+ Champions, Libertadores…')
}

const isLeagueRoom = (competition: MultiplayerCompetition): boolean =>
  isEuropeanLeagueMultiplayerCompetition(competition) || isAmericasLeagueMultiplayerCompetition(competition)

/**
 * The rooms only a Patrono creates now, among the ones this client offers: the cups by name and the
 * league rooms by their number ("Copa Sul-Americana e as 6 ligas novas"). Empty
 * when no lock is on, or when none of the locked competitions is open here.
 */
export function patronLaunchRoomsText(): string {
  const locked = patronLockedMultiplayerCompetitions().filter((competition) => leagueIsLive(competition))
  const leagues = locked.filter(isLeagueRoom).length
  const names = locked.filter((competition) => !isLeagueRoom(competition)).map(multiplayerCompetitionLabel)
  if (leagues === 1) names.push(...locked.filter(isLeagueRoom).map(multiplayerCompetitionLabel))
  if (leagues > 1) names.push(L(`as ${leagues} ligas novas`, `the ${leagues} new leagues`, `las ${leagues} ligas nuevas`))
  return listText(names)
}
