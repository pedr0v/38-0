// Which competitions this client offers now. The rules and the list live in
// supabase/functions/_shared/competitionLaunch.ts, shared with the server:
//
// 1. the date, on the website: a league of engine v8 opens when engine v8 is live (the start of
//    season 7), on the server clock, with no deploy;
// 2. the store binary: a store app offers it only from the binary that declares it, and that
//    binary offers it whatever the date (no binary sent to a store holds a future-dated gate).
//
// Every surface that offers a competition asks here: the solo cards (src/soloCompetitions.ts), the
// start of a game and a challenge link (competitionAccess in src/entitlements.ts), the multiplayer
// lobby and the Passport pages (src/screens/Multiplayer.tsx). What a player already owns (a trophy,
// a finished room, a saved game) is never hidden. A screen that must change at the moment itself
// also calls useCompetitionLaunch (src/useCompetitionLaunch.ts).

import { leaguePlaysOnEngineVersion, storeAppShowsLeague, storeBinaryDeclaresLeague } from '../supabase/functions/_shared/competitionLaunch'
import { activeEngineVersion } from './engineSchedule'
import { L } from './i18n'
import { isNativeApp, nativePlatform } from './native'
import { nativeBinaryVersion } from './nativeBinary'
import { serverNow } from './serverClock'

/** The league is offered now, on this client. A room competition has the id of its league. */
export function leagueIsLive(league: string, now: number = serverNow()): boolean {
  // The store-screenshot build is a website dressed as the app of the binary being submitted.
  const platform = isNativeApp() ? nativePlatform() : 'web'
  // The binary that declares the league has it switched on: the date is the website's rule.
  if (storeBinaryDeclaresLeague(league, platform, nativeBinaryVersion())) return true
  if (!leaguePlaysOnEngineVersion(league, activeEngineVersion(now))) return false
  return storeAppShowsLeague(league, platform, nativeBinaryVersion())
}

/** The league is past its date and only this store binary keeps it closed: the app needs an update. */
export function leagueNeedsAppUpdate(league: string, now: number = serverNow()): boolean {
  return leaguePlaysOnEngineVersion(league, activeEngineVersion(now)) && !leagueIsLive(league, now)
}

/**
 * What a player reads when a game of this league does not start because of the launch rules (a
 * challenge link, a remembered choice): the competition has not opened yet, or this store binary is
 * older than the one that declares it. Null when the league is live here.
 */
export function leagueClosedNotice(league: string, now: number = serverNow()): string | null {
  if (leagueIsLive(league, now)) return null
  if (leagueNeedsAppUpdate(league, now)) {
    return L(
      'Esta competição precisa da versão mais recente do app. Atualize o aplicativo na loja e tente novamente.',
      'This competition requires the latest app version. Update the app in the store and try again.',
      'Esta competición requiere la versión más reciente de la app. Actualiza la aplicación en la tienda e inténtalo de nuevo.',
    )
  }
  return L('Esta competição ainda não abriu.', 'This competition has not opened yet.', 'Esta competición todavía no abrió.')
}
